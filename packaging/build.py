"""拼解压即用版：前端产物 + 自带的 Python + 运行依赖 + 后端 + 启动器 → ``dist/NavelStar-<目标>-<版本>.zip``。

    python packaging/build.py --target windows-x64 --sign-key <私钥文件> --changelog <CHANGELOG.md>   # 拼一个正式包（出包脚本用）
    python packaging/build.py --target macos-arm64 --test-signing          # 拼一个测试包（冒烟、门槛用）
    python packaging/build.py --target all --test-signing                  # 三个都拼（前端只构建一次）
    python packaging/build.py --relock                                     # 改了 backend/requirements-runtime.txt 之后：重算三份锁文件
    python packaging/build.py --relock --target macos-arm64 --test-signing # 只重算这一份，然后接着拼

只要标准库 + ``uv`` + ``npm``。三个目标在任何一台机器上都能拼：依赖一律按目标平台装现成的 wheel
（``--python-platform`` / ``--python-version`` / ``--only-binary :all:``），不在本机编译。

解压后的布局（本地更新包自动升级那一单起，调研 ``docs/调研-本地更新包自动升级-20261027.md`` 第三节；清单和签名的格式在
``backend/release_manifest.py`` 头上）::

    NavelStar/
      NavelStar.bat | NavelStar.command   小启动脚本：看 versions/current 用哪个版本（按字节拷：bat 保 CRLF；command 在 zip 里是 0755）
      使用说明.txt
      update/                             空文件夹：以后把新版本的压缩包整个放进来，下次启动自动升级
      versions/current                    一行：现在用哪个版本
      versions/<版本>/
        runtime/python/                   自带的 CPython（版本和 sha256 写死在下面）
        app/backend/                      仓库 backend/，不带 tests、fixtures、__pycache__（内置技能 builtin_skills/ 跟着进来）
        app/web/                          前端 npm run build 的产物（不设 VITE_API_BASE）
        VERSION                           日期 + 短 sha
        CHANGELOG.md                      这一版的更新说明（``--changelog`` 给的那份，原样字节；正式包必有，测试包不给就没有）
        update-signing.pub                这个版本升级时认的公钥（正式包：仓库 packaging/update-signing.pub；测试包：这一次现生成的）
        MANIFEST.json  MANIFEST.sig       每个文件的大小、sha256、权限；对清单原样字节的 Ed25519 签名
      （data/、backups/ 不在包里：第一次运行时建 data/，升级时建 backups/）

**签名二选一，都不给就不拼**（CONTROL 10-27 定签）：
- ``--sign-key <私钥文件>``：正式包。私钥对不上仓库里的 ``packaging/update-signing.pub`` 就不拼。私钥只读进内存签一次，不打印、不写到别处。
- ``--test-signing [钥匙文件]``：测试包。现生成一把临时钥匙，公钥写进这一次的程序里、用它签；不给钥匙文件时私钥只在内存里，拼完就丢。
  给了钥匙文件：文件在就用它（同一把测试钥匙签的包之间能互相升级，冒烟拿它给改过版本的包重签）、不在就生成一把存进去。
  测试钥匙签的包，认正式公钥的版本不认；反过来也一样。

**更新说明在签名之前进包**（EXP-BATCH46 第 2 条，作者 12-08 批）：``--changelog <文件>`` 原样写成 ``versions/<版本>/CHANGELOG.md``，在写清单、签名之前，
所以它和程序本身一样在签过名的清单里（升级时逐文件核 sha256，被改过就不认这个包）。程序里设置的「关于」、升级提示的「看看改了什么」读的就是它
（``GET /app/changelog``）。~~先拼包、再写 CHANGELOG、再发布~~：那样说明只贴在 GitHub Release 上，包里没有。
- 正式包（``--sign-key``）**必须给**，没给、文件是空的、还留着「待填」都不拼；测试包（冒烟、门槛）可以不给。
- 自查（``check_zip``）核包里那份和给的逐字节相同。
"""
from __future__ import annotations

import argparse
import base64
import hashlib
import os
import re
import shutil
import stat
import subprocess
import sys
import tarfile
import time
import urllib.parse
import urllib.request
import zipfile
from dataclasses import dataclass, field
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[1]
if str(ROOT) not in sys.path:
    sys.path.insert(0, str(ROOT))  # 清单和签名和程序里共用一份（backend/release_manifest.py、backend/ed25519.py），只用标准库

from backend import ed25519
from backend import release_manifest as manifests

PACKAGING = ROOT / "packaging"
# 正式包认的公钥（CONTROL 10-27 生成；私钥只在作者的 Mac 上，不进仓库）。
OFFICIAL_KEY = PACKAGING / "update-signing.pub"
LOCKS = PACKAGING / "locks"
REQUIREMENTS = ROOT / "backend" / "requirements-runtime.txt"
# 内置技能（`backend/skills.py` 的 `builtin_skills_root`）：在 backend/ 底下，跟着 `stage_backend` 进包；`check_zip` 逐个文件核。
BUILTIN_SKILLS = ROOT / "backend" / "builtin_skills"
BUILD = ROOT / "build" / "portable"
CACHE = ROOT / "build" / "cache"
DIST = ROOT / "dist"
TOP = "NavelStar"

# Mac 上的依赖按这个最低系统版本挑 wheel；python-build-standalone 自己的下限也是 11.0（arm64）。
MACOS_DEPLOYMENT_TARGET = "11.0"


@dataclass(frozen=True)
class Runtime:
    url: str
    sha256: str
    kind: str  # "embed-zip"（Windows 官方 embeddable）| "pbs-tar"（python-build-standalone install_only）


@dataclass(frozen=True)
class Target:
    name: str
    system: str  # "windows" | "macos"：启动器和使用说明从 packaging/<system>/ 拷
    python_platform: str  # uv 的 --python-platform
    python_version: str  # 自带运行时的确切版本，锁文件也按它算
    runtime: Runtime
    site_packages: str  # 相对 runtime/python/
    python_exe: str  # 相对运行文件夹
    launcher: str


# Windows：3.11.9 是 3.11 最后一个带 Windows 二进制的版本（之后只出源码的安全修复）。
# sha256 是 2026-09-29 下载后算的，md5 与 python.org 发布页公布的 6d9aa08531d48fcc261ba667e2df17c4 一致。
# Mac：python-build-standalone 20260924，install_only 的 stripped 版（只去调试符号；uv 自己装的也是这一种），
# sha256 取自那次发布的 SHA256SUMS。
TARGETS: dict[str, Target] = {
    "windows-x64": Target(
        name="windows-x64",
        system="windows",
        python_platform="x86_64-pc-windows-msvc",
        python_version="3.11.9",
        runtime=Runtime(
            url="https://www.python.org/ftp/python/3.11.9/python-3.11.9-embed-amd64.zip",
            sha256="009d6bf7e3b2ddca3d784fa09f90fe54336d5b60f0e0f305c37f400bf83cfd3b",
            kind="embed-zip",
        ),
        site_packages="Lib/site-packages",
        python_exe="runtime/python/python.exe",
        launcher="NavelStar.bat",
    ),
    "macos-arm64": Target(
        name="macos-arm64",
        system="macos",
        python_platform="aarch64-apple-darwin",
        python_version="3.11.16",
        runtime=Runtime(
            url="https://github.com/astral-sh/python-build-standalone/releases/download/20260924/"
            "cpython-3.11.16%2B20260924-aarch64-apple-darwin-install_only_stripped.tar.gz",
            sha256="e1d745b07b6acc0641dbb3237d3c5953deeeed182141bab2242684076fd86547",
            kind="pbs-tar",
        ),
        site_packages="lib/python3.11/site-packages",
        python_exe="runtime/python/bin/python3",
        launcher="NavelStar.command",
    ),
    "macos-x64": Target(
        name="macos-x64",
        system="macos",
        python_platform="x86_64-apple-darwin",
        python_version="3.11.16",
        runtime=Runtime(
            url="https://github.com/astral-sh/python-build-standalone/releases/download/20260924/"
            "cpython-3.11.16%2B20260924-x86_64-apple-darwin-install_only_stripped.tar.gz",
            sha256="47d7e9f51487ecc328eea0c83206ff2e49dbf7200ac27732e74b92c997995310",
            kind="pbs-tar",
        ),
        site_packages="lib/python3.11/site-packages",
        python_exe="runtime/python/bin/python3",
        launcher="NavelStar.command",
    ),
}

# 拷后端时不带的：测试、测试用的样本、各种缓存。
BACKEND_SKIP_DIRS = {"tests", "fixtures", "__pycache__", ".mypy_cache", ".pytest_cache", ".ruff_cache"}
SKIP_FILES = {".DS_Store", "Thumbs.db"}


class BuildError(RuntimeError):
    pass


def log(message: str) -> None:
    print(f"[build] {message}", flush=True)


def run(cmd: list[str], *, cwd: Path = ROOT, env: dict[str, str] | None = None) -> None:
    log("$ " + " ".join(cmd))
    result = subprocess.run(cmd, cwd=cwd, env=env, check=False)
    if result.returncode != 0:
        raise BuildError(f"命令失败（退出码 {result.returncode}）：{' '.join(cmd)}")


def tool(name: str) -> str:
    found = shutil.which(name)
    if found is None:
        raise BuildError(f"找不到 {name}：先装上它（uv：https://docs.astral.sh/uv/）")
    return found


# --------------------------------------------------------------------------- 版本


def commit_time() -> str:
    """那一笔的提交时间（严格 ISO 8601、带时区），清单里比新旧用它。"""
    return subprocess.run(
        ["git", "log", "-1", "--format=%cI"], cwd=ROOT, check=True, capture_output=True, text=True
    ).stdout.strip()


def version() -> str:
    """日期 + 短 sha，例如 ``20260929-b368a43``。日期取那一笔的提交日期（同一个 sha 拼几次都一样）；
    已跟踪的文件有没提交的改动时加 ``-dirty``。"""
    def git(*args: str) -> str:
        return subprocess.run(["git", *args], cwd=ROOT, check=True, capture_output=True, text=True).stdout.strip()

    date = git("log", "-1", "--format=%cd", "--date=format:%Y%m%d")
    sha = git("rev-parse", "--short=7", "HEAD")
    dirty = bool(git("status", "--porcelain", "--untracked-files=no"))
    return f"{date}-{sha}" + ("-dirty" if dirty else "")


# --------------------------------------------------------------------------- 锁文件


def lock_path(target: Target) -> Path:
    return LOCKS / f"{target.name}.txt"


def lock_banner(target: Target) -> str:
    return f"# {target.name} · CPython {target.python_version} · {target.python_platform}"


def uv_env(target: Target) -> dict[str, str]:
    env = os.environ.copy()
    if target.system == "macos":
        env["MACOSX_DEPLOYMENT_TARGET"] = MACOS_DEPLOYMENT_TARGET
    return env


def relock(target: Target) -> None:
    """由 requirements-runtime.txt 按目标平台和 Python 版本算一份带 hash 的锁文件。已有的锁文件当偏好：
    没改的包不会顺手升级。"""
    LOCKS.mkdir(parents=True, exist_ok=True)
    out = lock_path(target)
    run(
        [
            tool("uv"), "pip", "compile", str(REQUIREMENTS.relative_to(ROOT)),
            "--python-platform", target.python_platform,
            "--python-version", target.python_version,
            "--only-binary", ":all:",
            "--generate-hashes",
            "--no-annotate",
            "--custom-compile-command", f"python packaging/build.py --relock --target {target.name}",
            "--output-file", str(out.relative_to(ROOT)),
        ],
        env=uv_env(target),
    )
    # uv 每次整份重写；第一行记下目标和 Python 版本，拼包时对得上才用（check_lock）。
    body = out.read_text(encoding="utf-8")
    out.write_text(lock_banner(target) + "\n" + body, encoding="utf-8", newline="\n")
    log(f"锁文件 {out.relative_to(ROOT)} 已更新")


def _normalize(name: str) -> str:
    return re.sub(r"[-_.]+", "-", name).lower()


def pinned(lines: list[str]) -> dict[str, str]:
    pins: dict[str, str] = {}
    for line in lines:
        match = re.match(r"^([A-Za-z0-9][A-Za-z0-9._-]*)(\[[^\]]*\])?==([^\s;\\]+)", line.strip())
        if match:
            pins[_normalize(match.group(1))] = match.group(3)
    return pins


def check_lock(target: Target) -> list[str]:
    """锁文件还对得上吗：目标和 Python 版本没变，requirements-runtime.txt 里钉的每个包都以同一个版本在锁里。
    对不上就返回问题清单（空 = 对得上）。"""
    path = lock_path(target)
    if not path.is_file():
        return [f"没有锁文件 {path.relative_to(ROOT)}"]
    lines = path.read_text(encoding="utf-8").splitlines()
    problems = []
    if not lines or lines[0] != lock_banner(target):
        problems.append(f"锁文件第一行应是「{lock_banner(target)}」（目标或 Python 版本变了）")
    locked = pinned(lines)
    wanted = pinned(REQUIREMENTS.read_text(encoding="utf-8").splitlines())
    for name, ver in sorted(wanted.items()):
        if locked.get(name) != ver:
            problems.append(f"{name}=={ver} 在锁文件里是 {locked.get(name, '（没有）')}")
    return problems


# --------------------------------------------------------------------------- 签名


@dataclass(frozen=True)
class Signing:
    """这一次拼包用哪把钥匙签、程序里写进哪几把公钥（``update-signing.pub`` 的内容）。私钥只在这个对象里。"""

    secret: bytes = field(repr=False)
    keys_text: str
    kind: str  # "正式" | "测试"

    @property
    def public(self) -> bytes:
        return ed25519.public_key(self.secret)


_PKCS8_ED25519_PREFIX = bytes.fromhex("302e020100300506032b657004220420")


def read_secret(raw: bytes) -> bytes:
    """私钥文件认这几种写法：32 字节原样、64 字节（种子 + 公钥，NaCl 那种）、它们的十六进制、PKCS#8 PEM（openssl / cryptography 存的）。
    认不出就抛 BuildError——只说格式不对，不把文件内容带出来。"""
    text = raw.decode("ascii", errors="ignore").strip()
    if text.startswith("-----BEGIN PRIVATE KEY-----"):
        body = "".join(line for line in text.splitlines() if not line.startswith("-----"))
        try:
            der = base64.b64decode(body, validate=True)
        except ValueError as exc:
            raise BuildError("私钥文件是 PEM，可里面的 base64 读不出来") from exc
        if len(der) == 48 and der.startswith(_PKCS8_ED25519_PREFIX):
            return der[16:]
        raise BuildError("私钥文件是 PEM，可不是 Ed25519 的 PKCS#8")
    compact = "".join(text.split())
    if len(compact) in (64, 128) and re.fullmatch(r"[0-9a-fA-F]+", compact):
        raw = bytes.fromhex(compact)
    if len(raw) == 64 and ed25519.public_key(raw[:32]) == raw[32:]:
        return raw[:32]
    if len(raw) == 32:
        return raw
    raise BuildError("认不出私钥文件的格式（要 32 字节的 Ed25519 私钥：原样、十六进制或者 PKCS#8 PEM）")


def official_keys_text() -> str:
    keys = manifests.read_keys(OFFICIAL_KEY.read_text(encoding="utf-8"))
    if len(keys) != 1:
        raise BuildError(f"{OFFICIAL_KEY.relative_to(ROOT)} 里要恰好一把公钥，现在是 {len(keys)} 把")
    return f"# NavelStar 正式包认的公钥（{OFFICIAL_KEY.relative_to(ROOT).as_posix()}）\n{keys[0].hex()}\n"


def official_signing(key_file: Path) -> Signing:
    try:
        secret = read_secret(key_file.read_bytes())
    except OSError as exc:
        raise BuildError(f"读不了私钥文件 {key_file}：{exc.strerror}") from exc
    keys_text = official_keys_text()
    if ed25519.public_key(secret) not in manifests.read_keys(keys_text):
        raise BuildError(f"这把私钥对不上 {OFFICIAL_KEY.relative_to(ROOT)} 里的公钥：不拼（拿错钥匙签出来的包，作者的程序不认）")
    return Signing(secret, keys_text, "正式")


def test_signing(key_file: Path | None) -> Signing:
    """测试钥匙：给了文件且文件在就用它；给了文件不在就生成一把存进去（只给自己看，0600）；不给文件就只在内存里。"""
    if key_file is not None and key_file.is_file():
        secret = read_secret(key_file.read_bytes())
    else:
        secret = os.urandom(32)
        if key_file is not None:
            key_file.parent.mkdir(parents=True, exist_ok=True)
            key_file.write_text(secret.hex() + "\n", encoding="ascii")
            key_file.chmod(0o600)
    keys_text = f"# 测试拼包（--test-signing）的临时公钥：只认同一把测试钥匙签的包，正式包不认\n{ed25519.public_key(secret).hex()}\n"
    return Signing(secret, keys_text, "测试")


# --------------------------------------------------------------------------- 下载运行时


FETCH_ATTEMPTS = 3


def read_changelog(path: Path) -> bytes:
    """``--changelog`` 那份更新说明：读成原样的字节放进包里。读不到、不是 UTF-8、只有空白、还留着「待填」都不拼（同出包脚本 ``publish`` 那一道：
    「待填」是 ``changes`` 之后还没写完的样子）。"""
    try:
        raw = path.read_bytes()
    except OSError as exc:
        raise BuildError(f"读不到更新说明 {path}：{exc.strerror or exc}") from exc
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise BuildError(f"更新说明 {path} 不是 UTF-8") from exc
    if not text.strip():
        raise BuildError(f"更新说明 {path} 是空的")
    if "待填" in text:
        raise BuildError(f"更新说明 {path} 还留着「待填」")
    return raw


def fetch(runtime: Runtime) -> Path:
    """缓存里有 sha256 对得上的就用它；没有就下载。下载出错（OSError）和下下来 sha256 不对都算一次，合起来共
    FETCH_ATTEMPTS 次。sha256 不对的文件绝不用、绝不留：先下到 ``.part``，对得上才改名成缓存里的那个文件，
    对不上（或下到一半断了）就把 ``.part`` 删掉再下。写死的 sha256 只认它自己。"""
    CACHE.mkdir(parents=True, exist_ok=True)
    path = CACHE / urllib.parse.unquote(runtime.url.rsplit("/", 1)[1])
    if path.is_file() and sha256_of(path) == runtime.sha256:
        return path
    path.unlink(missing_ok=True)
    partial = path.with_suffix(path.suffix + ".part")
    failures: list[str] = []
    for attempt in range(1, FETCH_ATTEMPTS + 1):
        if attempt > 1:
            time.sleep(3)
        log(f"下载 {runtime.url}")
        try:
            with urllib.request.urlopen(runtime.url, timeout=60) as response, partial.open("wb") as out:
                shutil.copyfileobj(response, out)
        except OSError as exc:
            partial.unlink(missing_ok=True)
            log(f"下载失败（第 {attempt} 次）：{exc}")
            failures.append(f"第 {attempt} 次：下载失败：{exc}")
            continue
        actual = sha256_of(partial)
        if actual == runtime.sha256:
            partial.replace(path)
            return path
        size = partial.stat().st_size
        partial.unlink()
        log(f"sha256 不对（第 {attempt} 次）：算出来 {actual}，{size} 字节，不是写死的 {runtime.sha256}；已删掉")
        failures.append(f"第 {attempt} 次：sha256 是 {actual}（{size} 字节）")
    raise BuildError(
        f"下载不下来：{runtime.url} 试了 {FETCH_ATTEMPTS} 次，都没拿到 sha256 是 {runtime.sha256} 的文件：\n  "
        + "\n  ".join(failures)
    )


def sha256_of(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


# --------------------------------------------------------------------------- 拼


@dataclass
class Staged:
    """拼好的运行文件夹（顶层 ``NavelStar/``），以及 zip 里要用的权限：tar 里带出来的（含符号链接）原样用。"""

    root: Path
    modes: dict[str, int]  # 相对 root 的 posix 路径 → st_mode（含 S_IFLNK / S_IFREG）
    links: dict[str, str]  # 相对 root 的 posix 路径 → 链接目标


def version_prefix(build_version: str) -> str:
    """版本文件夹相对 ``NavelStar/`` 的 posix 路径。"""
    return f"{manifests.VERSIONS}/{build_version}"


def build_web(npm_ci: bool, build_version: str) -> Path:
    frontend = ROOT / "frontend"
    npm = tool("npm")
    env = os.environ.copy()
    env.pop("VITE_API_BASE", None)  # 同源出界面：前端走相对的 /api
    # 页面自己知道是哪一版（单子 order-stale-page-cache）：和 `GET /app/version` 比，对不上就是浏览器给的旧页面，刷新一次。开发时不设。
    env["VITE_APP_VERSION"] = build_version
    if npm_ci:
        if (frontend / "node_modules").is_symlink():
            raise BuildError("frontend/node_modules 是软链（和别的检出共用）：npm ci 会把它清掉。加 --no-npm-ci")
        run([npm, "ci"], cwd=frontend, env=env)
    run([npm, "run", "build"], cwd=frontend, env=env)
    dist = frontend / "dist"
    if not (dist / "index.html").is_file():
        raise BuildError("npm run build 之后没有 frontend/dist/index.html")
    return dist


def copy_tree(src: Path, dst: Path, skip_dirs: set[str]) -> None:
    for entry in sorted(src.iterdir()):
        if entry.name in SKIP_FILES or entry.suffix in {".pyc", ".pyo"}:
            continue
        target = dst / entry.name
        if entry.is_dir():
            if entry.name in skip_dirs:
                continue
            target.mkdir(parents=True, exist_ok=True)
            copy_tree(entry, target, skip_dirs)
        else:
            shutil.copyfile(entry, target)  # 按字节拷


def stage_backend(app_backend: Path) -> None:
    """仓库 backend/ → 包里的 app/backend/：跳过测试、夹具、缓存，内置技能那个文件夹照原样跟着进来。"""
    app_backend.mkdir(parents=True)
    copy_tree(ROOT / "backend", app_backend, BACKEND_SKIP_DIRS)


def builtin_skill_files() -> list[str]:
    """包里必须有的内置技能文件，相对 ``backend/builtin_skills``（``/`` 分隔）。藏起来的（``.`` 开头）和 SKIP_FILES 不算：
    扫技能时它们本来就不认。"""
    if not BUILTIN_SKILLS.is_dir():
        return []
    return sorted(
        path.relative_to(BUILTIN_SKILLS).as_posix()
        for path in BUILTIN_SKILLS.rglob("*")
        if path.is_file() and path.name not in SKIP_FILES
        and not any(part.startswith(".") for part in path.relative_to(BUILTIN_SKILLS).parts)
    )


def unpack_runtime(target: Target, archive: Path, runtime_dir: Path, staged: Staged) -> None:
    """``runtime_dir`` 是版本文件夹下的 ``runtime/``；权限、符号链接按它相对 ``NavelStar/`` 的路径记。"""
    python_dir = runtime_dir / "python"
    base = PurePosixPath(runtime_dir.relative_to(staged.root).as_posix())
    if target.runtime.kind == "embed-zip":
        python_dir.mkdir(parents=True)
        with zipfile.ZipFile(archive) as zf:
            zf.extractall(python_dir)
        # python311._pth 按模板写（按字节，保 CRLF）：app 进 sys.path、import site 打开 site-packages。
        tag = "python" + "".join(target.python_version.split(".")[:2])
        for stale in python_dir.glob("python*._pth"):
            stale.unlink()
        template = (PACKAGING / "windows" / "python._pth.template").read_bytes()
        (python_dir / f"{tag}._pth").write_bytes(template.replace(b"python311.zip", f"{tag}.zip".encode()))
        if not (python_dir / f"{tag}.zip").is_file():
            raise BuildError(f"embeddable 包里没有 {tag}.zip：版本对不上")
    elif target.runtime.kind == "pbs-tar":
        runtime_dir.mkdir(parents=True)
        with tarfile.open(archive, "r:gz") as tf:
            members = tf.getmembers()
            tf.extractall(runtime_dir, filter="data")
        for member in members:
            rel = base / member.name.rstrip("/")
            key = rel.as_posix()
            if member.issym():
                staged.modes[key] = stat.S_IFLNK | 0o777
                staged.links[key] = member.linkname
            elif member.isfile():
                staged.modes[key] = stat.S_IFREG | (member.mode & 0o755)
        if not python_dir.is_dir():
            raise BuildError("python-build-standalone 包里没有 python/ 目录")
    else:  # pragma: no cover - 表里只有两种
        raise BuildError(f"不认识的运行时：{target.runtime.kind}")


def install_dependencies(target: Target, site_packages: Path) -> None:
    site_packages.mkdir(parents=True, exist_ok=True)
    run(
        [
            tool("uv"), "pip", "install",
            "--target", str(site_packages),
            "--python-platform", target.python_platform,
            "--python-version", target.python_version,
            "--only-binary", ":all:",
            "--require-hashes",
            "--no-deps",
            "--link-mode", "copy",
            "-r", str(lock_path(target)),
        ],
        env=uv_env(target),
    )
    # 依赖的命令行入口（uvicorn、openai……）是给装它的那台机器用的，用不上，还带着那台机器的路径。
    for scripts in ("bin", "Scripts"):
        shutil.rmtree(site_packages / scripts, ignore_errors=True)


def stage(
    target: Target, web_dist: Path, build_version: str, committed: str, signing: Signing, changelog: bytes | None = None,
) -> Staged:
    folder = BUILD / target.name
    shutil.rmtree(folder, ignore_errors=True)
    root = folder / TOP
    root.mkdir(parents=True)
    staged = Staged(root=root, modes={}, links={})
    version_dir = root / manifests.VERSIONS / build_version
    version_dir.mkdir(parents=True)

    archive = fetch(target.runtime)
    unpack_runtime(target, archive, version_dir / "runtime", staged)
    install_dependencies(target, version_dir / "runtime" / "python" / target.site_packages)

    stage_backend(version_dir / "app" / "backend")
    shutil.copytree(web_dist, version_dir / "app" / "web", ignore=shutil.ignore_patterns(*SKIP_FILES))
    (version_dir / manifests.VERSION_NAME).write_text(build_version + "\n", encoding="utf-8", newline="\n")
    (version_dir / manifests.KEYS_NAME).write_text(signing.keys_text, encoding="utf-8", newline="\n")
    # 更新说明：在下面 `write_manifest` 之前写，跟着一起进清单、一起签（EXP-BATCH46 第 2 条）。按字节写，不改换行、不加 BOM。
    if changelog is not None:
        (version_dir / manifests.CHANGELOG_NAME).write_bytes(changelog)

    source = PACKAGING / target.system
    for name in (target.launcher, "使用说明.txt"):
        shutil.copyfile(source / name, root / name)  # 按字节拷：bat 保 CRLF、说明保 BOM
    staged.modes[target.launcher] = stat.S_IFREG | 0o755
    if target.system == "macos":
        (root / target.launcher).chmod(0o755)
    (root / manifests.UPDATE).mkdir()
    # Windows 的启动脚本用 `set /p` 读这一行：按 CRLF 写，Mac 按 LF。
    newline = "\r\n" if target.system == "windows" else "\n"
    (root / manifests.VERSIONS / manifests.CURRENT).write_bytes((build_version + newline).encode("ascii"))

    for unwanted in ("data", "backups"):
        if (root / unwanted).exists():
            raise BuildError(f"包里不许带 {unwanted}/")
    write_manifest(staged, target, build_version, committed, signing)
    return staged


def write_manifest(staged: Staged, target: Target, build_version: str, committed: str, signing: Signing) -> None:
    """版本文件夹里每个文件（清单、签名自己除外）记一笔，外面那两个（启动脚本、使用说明）另记一份；签清单原样的字节。"""
    prefix = version_prefix(build_version)
    version_dir = staged.root / prefix
    files: list[manifests.Entry] = []
    for dirpath, dirnames, filenames in os.walk(version_dir):
        dirnames.sort()
        here = Path(dirpath)
        names = sorted(filenames) + sorted(name for name in dirnames if (here / name).is_symlink())
        for name in names:
            path = here / name
            in_version = path.relative_to(version_dir).as_posix()
            if in_version in (manifests.MANIFEST_NAME, manifests.SIGNATURE_NAME):
                continue
            key = f"{prefix}/{in_version}"
            link = staged.links.get(key) or (os.readlink(path) if path.is_symlink() else None)
            mode = staged.modes.get(key, stat.S_IFREG | 0o644)
            files.append(manifests.entry_for(path, in_version, stat.S_IMODE(mode), link))
    outside = [
        manifests.entry_for(staged.root / name, name, stat.S_IMODE(staged.modes.get(name, stat.S_IFREG | 0o644)))
        for name in (target.launcher, "使用说明.txt")
    ]
    manifest = manifests.Manifest(target.name, build_version, committed, tuple(files), tuple(outside))
    data = manifests.dumps(manifest)
    (version_dir / manifests.MANIFEST_NAME).write_bytes(data)
    (version_dir / manifests.SIGNATURE_NAME).write_bytes(manifests.sign(signing.secret, data))


# --------------------------------------------------------------------------- 打 zip


def write_zip(staged: Staged, out: Path) -> None:
    """顶层一个 NavelStar/；文件名 UTF-8（zipfile 遇到非 ASCII 名字自己打 0x800 标记）；
    权限写进 Unix 属性：tar 带出来的原样（含符号链接），启动器 0755，其余文件 0644、目录 0755——
    不看拼包那台机器的文件系统，在 Windows 上拼 Mac 包也是这些位。"""
    out.parent.mkdir(parents=True, exist_ok=True)
    tmp = out.with_suffix(".zip.part")
    tmp.unlink(missing_ok=True)
    with zipfile.ZipFile(tmp, "w", compression=zipfile.ZIP_DEFLATED, compresslevel=9) as zf:
        for dirpath, dirnames, filenames in os.walk(staged.root):
            dirnames.sort()
            here = Path(dirpath)
            rel_dir = here.relative_to(staged.root).as_posix()
            if rel_dir in staged.links:  # 指向目录的符号链接（os.walk 默认不跟进去）
                continue
            arc_dir = TOP if rel_dir == "." else f"{TOP}/{rel_dir}"
            info = zipfile.ZipInfo(arc_dir + "/", date_time=_mtime(here))
            info.create_system = 3
            info.external_attr = ((stat.S_IFDIR | 0o755) << 16) | 0x10
            zf.writestr(info, b"")
            names = sorted(filenames) + sorted(
                name for name in dirnames if (here / name).is_symlink()
            )
            for name in names:
                path = here / name
                rel = path.relative_to(staged.root).as_posix()
                info = zipfile.ZipInfo(f"{TOP}/{rel}", date_time=_mtime(path))
                info.create_system = 3
                if rel in staged.links or path.is_symlink():
                    link = staged.links.get(rel) or os.readlink(path)
                    info.external_attr = (stat.S_IFLNK | 0o777) << 16
                    info.compress_type = zipfile.ZIP_STORED
                    zf.writestr(info, link.encode("utf-8"))
                    continue
                mode = staged.modes.get(rel, stat.S_IFREG | 0o644)
                info.external_attr = mode << 16
                info.compress_type = zipfile.ZIP_DEFLATED
                info.file_size = path.stat().st_size  # 让 zipfile 自己判断要不要 zip64
                with path.open("rb") as src, zf.open(info, "w") as dst:
                    shutil.copyfileobj(src, dst, 1 << 20)
    tmp.replace(out)


def _mtime(path: Path) -> tuple[int, int, int, int, int, int]:
    moment = time.localtime(max(path.lstat().st_mtime, 315532800.0 + 86400))  # zip 的日期从 1980 年起
    return (moment.tm_year, moment.tm_mon, moment.tm_mday, moment.tm_hour, moment.tm_min, moment.tm_sec)


def check_zip(
    out: Path, target: Target, source_launcher: bytes, keys_text: str | None = None, changelog: bytes | None = None,
) -> dict[str, int]:
    """打完再读一遍：顶层、新布局该有的那几样、启动器字节、可执行位、符号链接、不该进包的东西；再照升级时核包那一套
    （``release_manifest.inspect_zip``）核一遍清单、签名、每个文件的 sha256——自己拼的包自己先过一遍，升级时才过得去。
    ``keys_text``：要求版本文件夹里那份公钥清单就是它（拼包时传这一次签名用的那一份）。
    ``changelog``：要求版本文件夹里有 ``CHANGELOG.md``、和它逐字节相同（拼包时传 ``--changelog`` 那一份；它在清单里，上面那一套顺带核了签名）。
    有问题就抛 BuildError。"""
    problems: list[str] = []
    with zipfile.ZipFile(out) as zf:
        infos = {info.filename: info for info in zf.infolist()}
        files = [info for info in infos.values() if not info.is_dir()]

        def mode(name: str) -> int:
            return infos[name].external_attr >> 16

        stray = [name for name in infos if not name.startswith(f"{TOP}/")]
        if stray:
            problems.append(f"不在 {TOP}/ 下：{stray[:3]}")
        current = f"{TOP}/{manifests.VERSIONS}/{manifests.CURRENT}"
        build_version = zf.read(current).decode("ascii", errors="replace").strip() if current in infos else ""
        if not build_version:
            problems.append(f"缺 {current}")
        version_root = f"{TOP}/{version_prefix(build_version)}"
        for name, info in infos.items():
            if not name.isascii() and not info.flag_bits & 0x800:
                problems.append(f"非 ASCII 的名字没标 UTF-8：{name}")
            parts = PurePosixPath(name).parts
            if len(parts) > 1 and parts[1] in ("data", "backups"):
                problems.append(f"包里带了 {parts[1]}/：{name}")
            # 自带运行时里的 __pycache__ 是它发布时预编译好的标准库，留着；我们自己拷的 app/ 里不许有。
            if len(parts) > 4 and parts[1] == manifests.VERSIONS and parts[3] == "app" and (
                "__pycache__" in parts or "tests" in parts
            ):
                problems.append(f"不该进包：{name}")
            if len(parts) > 2 and parts[1] == manifests.VERSIONS and parts[2] != manifests.CURRENT and parts[2] != build_version:
                problems.append(f"版本文件夹不止一个：{name}")
        if f"{TOP}/{manifests.UPDATE}/" not in infos:
            problems.append(f"缺空文件夹 {TOP}/{manifests.UPDATE}/")
        for required in (
            f"{TOP}/{target.launcher}", f"{TOP}/使用说明.txt", f"{version_root}/{manifests.VERSION_NAME}",
            f"{version_root}/app/web/index.html", f"{version_root}/app/backend/launcher.py",
            f"{version_root}/app/backend/updater.py", f"{version_root}/{target.python_exe}",
            # 书架上「打开示例书」造书用的种子（EXP-BATCH46 第 2 条，``storage.SEED_PATH``）：不在，那颗按钮在包里一点就 500。
            f"{version_root}/app/backend/seed/sample_work.json",
            # 书架上「打开示例书」CHAPTERSTATE 第 3 节起改用这一份（``sample_book.SAMPLE_BOOK_PATH``，书和那一条现成的协作对话）；命令行 ``--sample`` 照旧用上面那一份。
            f"{version_root}/app/backend/seed/sample_book.json",
            f"{version_root}/{manifests.MANIFEST_NAME}", f"{version_root}/{manifests.SIGNATURE_NAME}",
            f"{version_root}/{manifests.KEYS_NAME}",
        ):
            if required not in infos:
                problems.append(f"缺 {required}")
        for relative in builtin_skill_files():
            if f"{version_root}/app/backend/builtin_skills/{relative}" not in infos:
                problems.append(f"缺内置技能的文件 backend/builtin_skills/{relative}")
        launcher = f"{TOP}/{target.launcher}"
        if launcher in infos and zf.read(launcher) != source_launcher:
            problems.append(f"{target.launcher} 和 packaging/{target.system}/ 里的字节不一样")
        if target.system == "windows":
            runtime_python = PurePosixPath(version_root, "runtime/python")
            if not any(PurePosixPath(n).parent == runtime_python and n.endswith("._pth") for n in infos):
                problems.append(f"缺 {runtime_python}/python3xx._pth")
            if current in infos and not zf.read(current).endswith(b"\r\n"):
                problems.append("versions/current 不是 CRLF（Windows 的启动脚本用 set /p 读它）")
        else:
            if launcher in infos and not (stat.S_ISREG(mode(launcher)) and mode(launcher) & 0o777 == 0o755):
                problems.append(f"{target.launcher} 在 zip 里的权限是 {oct(mode(launcher))}，不是 0755 的普通文件")
            python = f"{version_root}/{target.python_exe}"
            seen: set[str] = set()
            while python in infos and stat.S_ISLNK(mode(python)) and python not in seen:
                seen.add(python)
                python = str(PurePosixPath(python).parent / zf.read(python).decode("utf-8"))
            if python not in infos or not stat.S_ISREG(mode(python)) or mode(python) & 0o111 != 0o111:
                problems.append(f"{target.python_exe} 最后指向的 {python} 不是可执行的普通文件")
            if any(info.create_system != 3 for info in infos.values()):
                problems.append("有条目的 create_system 不是 Unix：解压时权限位会被丢掉")
        keys_name = f"{version_root}/{manifests.KEYS_NAME}"
        written_keys = zf.read(keys_name).decode("utf-8", errors="replace") if keys_name in infos else ""
        if keys_text is not None and written_keys != keys_text:
            problems.append(f"{manifests.KEYS_NAME} 不是这一次签名用的那一份公钥清单")
        if changelog is not None:
            notes = f"{version_root}/{manifests.CHANGELOG_NAME}"
            if notes not in infos:
                problems.append(f"缺 {notes}（给了 --changelog）")
            elif zf.read(notes) != changelog:
                problems.append(f"{notes} 和 --changelog 给的那一份不一样")
        unpacked = sum(info.file_size for info in files)
    if not problems:
        try:
            inspection = manifests.inspect_zip(out, keys=manifests.read_keys(written_keys), target=target.name)
        except manifests.PackageRejected as exc:
            problems.append(f"照升级时核包那一套没核过：{exc}")
        else:
            if inspection.manifest.version != build_version:
                problems.append(f"清单里的版本是 {inspection.manifest.version}，versions/current 是 {build_version}")
    if problems:
        raise BuildError(f"{out.name} 没通过自查：\n  " + "\n  ".join(problems))
    return {"files": len(files), "unpacked": unpacked}


# --------------------------------------------------------------------------- 主流程


def mb(size: int) -> str:
    return f"{size / 1_000_000:.1f} MB"


def build(
    target: Target, web_dist: Path, build_version: str, committed: str, signing: Signing, changelog: bytes | None = None,
) -> Path:
    problems = check_lock(target)
    if problems:
        raise BuildError(
            f"{target.name} 的锁文件和 backend/requirements-runtime.txt 对不上，先跑 "
            f"python packaging/build.py --relock --target {target.name}：\n  " + "\n  ".join(problems)
        )
    log(f"=== {target.name}（CPython {target.python_version}）")
    staged = stage(target, web_dist, build_version, committed, signing, changelog)
    out = DIST / f"NavelStar-{target.name}-{build_version}.zip"
    write_zip(staged, out)
    source_launcher = (PACKAGING / target.system / target.launcher).read_bytes()
    summary = check_zip(out, target, source_launcher, signing.keys_text, changelog)
    shown = out.relative_to(ROOT) if out.is_relative_to(ROOT) else out  # 测试把 DIST 换到仓库外的临时目录
    log(
        f"{shown}：zip {mb(out.stat().st_size)}，解压后 {mb(summary['unpacked'])}，"
        f"{summary['files']} 个文件，sha256 {sha256_of(out)}；{signing.kind}签名，公钥 {signing.public.hex()}"
    )
    github_output = os.environ.get("GITHUB_OUTPUT")
    if github_output:
        with open(github_output, "a", encoding="utf-8") as handle:
            handle.write(f"zip={out}\n")
    return out


def main(argv: list[str] | None = None) -> int:
    # Windows 上输出接到管道时默认是 cp1252，打中文日志会崩。
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is not None:
            reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(description="拼 NavelStar 解压即用版")
    parser.add_argument(
        "--target", action="append", choices=[*TARGETS, "all"],
        help="要拼的目标，可重复；all = 三个都拼",
    )
    parser.add_argument("--relock", action="store_true", help="先按 requirements-runtime.txt 重算锁文件（不给 --target 就只重算三份、不拼）")
    parser.add_argument("--no-npm-ci", action="store_true", help="前端不重装依赖，直接 npm run build（node_modules 是软链时用）")
    signing = parser.add_mutually_exclusive_group()
    signing.add_argument("--sign-key", type=Path, help="正式包：用这个私钥文件签（要对得上 packaging/update-signing.pub）")
    signing.add_argument(
        "--test-signing", nargs="?", const="", default=None, metavar="钥匙文件",
        help="测试包：现生成一把临时钥匙签；给了钥匙文件就用它（不在就生成一把存进去），同一把签的测试包之间能互相升级",
    )
    parser.add_argument(
        "--changelog", type=Path, default=None, metavar="CHANGELOG.md",
        help="这一版的更新说明（Markdown），原样放进 versions/<版本>/CHANGELOG.md、在签名之前；正式包（--sign-key）必须给",
    )
    args = parser.parse_args(argv)

    chosen = args.target or []
    names = list(TARGETS) if "all" in chosen else list(dict.fromkeys(chosen))
    try:
        if args.relock:
            for name in names or list(TARGETS):
                relock(TARGETS[name])
        if not names:
            if not args.relock:
                parser.error("要给 --target（或者只 --relock）")
            return 0
        # 更新说明先读、先核（正式包没给就不拼）：在读私钥、构建前端、下载运行时之前就说，不让人等半天才听到。
        if args.changelog is not None:
            changelog: bytes | None = read_changelog(args.changelog)
        elif args.sign_key is not None:
            raise BuildError(
                "正式包要带这一版的更新说明：给 --changelog <CHANGELOG.md>（出包脚本给的是 <出包目录>/CHANGELOG.md）。"
                "说明在签名之前进包，拼完再往 zip 里塞，升级时核签名就不认这个包。"
            )
        else:
            changelog = None
        if args.sign_key is not None:
            chosen_signing = official_signing(args.sign_key)
        elif args.test_signing is not None:
            chosen_signing = test_signing(Path(args.test_signing) if args.test_signing else None)
        else:
            raise BuildError(
                "要说这一次怎么签：正式包给 --sign-key <私钥文件>（出包脚本用），测试包给 --test-signing（冒烟、门槛用）。"
                "不签的包，程序升级时不认。"
            )
        build_version = version()
        committed = commit_time()
        web_dist = build_web(npm_ci=not args.no_npm_ci, build_version=build_version)
        for name in names:
            build(TARGETS[name], web_dist, build_version, committed, chosen_signing, changelog)
    except BuildError as exc:
        print(f"[build] 失败：{exc}", file=sys.stderr, flush=True)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
