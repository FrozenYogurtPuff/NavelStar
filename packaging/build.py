"""拼解压即用版：前端产物 + 自带的 Python + 运行依赖 + 后端 + 启动器 → ``dist/NavelStar-<目标>-<版本>.zip``。

    python packaging/build.py --target windows-x64            # 拼一个
    python packaging/build.py --target all                    # 三个都拼（前端只构建一次）
    python packaging/build.py --relock                        # 改了 backend/requirements-runtime.txt 之后：重算三份锁文件
    python packaging/build.py --relock --target macos-arm64   # 只重算这一份，然后接着拼

只要标准库 + ``uv`` + ``npm``。三个目标在任何一台机器上都能拼：依赖一律按目标平台装现成的 wheel
（``--python-platform`` / ``--python-version`` / ``--only-binary :all:``），不在本机编译。

解压后的布局、启动命令、要保的可执行权限，以 B1 的约定为准（``backend/launcher.py`` 头上、``packaging/<系统>/``）：

    NavelStar/
      NavelStar.bat | NavelStar.command   启动器（按字节拷：bat 保 CRLF；command 在 zip 里是 0755）
      使用说明.txt
      VERSION                             日期 + 短 sha
      runtime/python/                     自带的 CPython（版本和 sha256 写死在下面）
      app/backend/                        仓库 backend/，不带 tests、fixtures、__pycache__（内置技能 builtin_skills/ 跟着进来）
      app/web/                            前端 npm run build 的产物（不设 VITE_API_BASE）
      （data/ 不在包里：第一次运行时建）
"""
from __future__ import annotations

import argparse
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
from dataclasses import dataclass
from pathlib import Path, PurePosixPath

ROOT = Path(__file__).resolve().parents[1]
PACKAGING = ROOT / "packaging"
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


# --------------------------------------------------------------------------- 下载运行时


FETCH_ATTEMPTS = 3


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
    """拼好的运行文件夹，以及 zip 里要用的权限：tar 里带出来的（含符号链接）原样用。"""

    root: Path
    modes: dict[str, int]  # 相对 root 的 posix 路径 → st_mode（含 S_IFLNK / S_IFREG）
    links: dict[str, str]  # 相对 root 的 posix 路径 → 链接目标


def build_web(npm_ci: bool) -> Path:
    frontend = ROOT / "frontend"
    npm = tool("npm")
    env = os.environ.copy()
    env.pop("VITE_API_BASE", None)  # 同源出界面：前端走相对的 /api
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
    python_dir = runtime_dir / "python"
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
            rel = PurePosixPath("runtime") / member.name.rstrip("/")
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


def stage(target: Target, web_dist: Path, build_version: str) -> Staged:
    folder = BUILD / target.name
    shutil.rmtree(folder, ignore_errors=True)
    root = folder / TOP
    root.mkdir(parents=True)
    staged = Staged(root=root, modes={}, links={})

    archive = fetch(target.runtime)
    unpack_runtime(target, archive, root / "runtime", staged)
    install_dependencies(target, root / "runtime" / "python" / target.site_packages)

    stage_backend(root / "app" / "backend")
    shutil.copytree(web_dist, root / "app" / "web", ignore=shutil.ignore_patterns(*SKIP_FILES))

    source = PACKAGING / target.system
    for name in (target.launcher, "使用说明.txt"):
        shutil.copyfile(source / name, root / name)  # 按字节拷：bat 保 CRLF、说明保 BOM
    staged.modes[target.launcher] = stat.S_IFREG | 0o755
    if target.system == "macos":
        (root / target.launcher).chmod(0o755)

    (root / "VERSION").write_text(build_version + "\n", encoding="utf-8", newline="\n")
    if (root / "data").exists():
        raise BuildError("包里不许带 data/")
    return staged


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


def check_zip(out: Path, target: Target, source_launcher: bytes) -> dict[str, int]:
    """打完再读一遍：顶层、启动器字节、可执行位、符号链接、不该进包的东西。有问题就抛 BuildError。"""
    problems: list[str] = []
    with zipfile.ZipFile(out) as zf:
        infos = {info.filename: info for info in zf.infolist()}
        files = [info for info in infos.values() if not info.is_dir()]

        def mode(name: str) -> int:
            return infos[name].external_attr >> 16

        stray = [name for name in infos if not name.startswith(f"{TOP}/")]
        if stray:
            problems.append(f"不在 {TOP}/ 下：{stray[:3]}")
        for name, info in infos.items():
            if not name.isascii() and not info.flag_bits & 0x800:
                problems.append(f"非 ASCII 的名字没标 UTF-8：{name}")
            parts = PurePosixPath(name).parts
            if len(parts) > 1 and parts[1] == "data":
                problems.append(f"包里带了 data/：{name}")
            # 自带运行时里的 __pycache__ 是它发布时预编译好的标准库，留着；我们自己拷的 app/ 里不许有。
            if len(parts) > 2 and parts[1] == "app" and ("__pycache__" in parts or "tests" in parts):
                problems.append(f"不该进包：{name}")
        for required in (
            f"{TOP}/{target.launcher}", f"{TOP}/使用说明.txt", f"{TOP}/VERSION",
            f"{TOP}/app/web/index.html", f"{TOP}/app/backend/launcher.py", f"{TOP}/{target.python_exe}",
        ):
            if required not in infos:
                problems.append(f"缺 {required}")
        for relative in builtin_skill_files():
            if f"{TOP}/app/backend/builtin_skills/{relative}" not in infos:
                problems.append(f"缺内置技能的文件 backend/builtin_skills/{relative}")
        launcher = f"{TOP}/{target.launcher}"
        if launcher in infos and zf.read(launcher) != source_launcher:
            problems.append(f"{target.launcher} 和 packaging/{target.system}/ 里的字节不一样")
        if target.system == "windows":
            if not any(PurePosixPath(n).parent == PurePosixPath(TOP, "runtime/python") and n.endswith("._pth")
                       for n in infos):
                problems.append("缺 runtime/python/python3xx._pth")
        else:
            if launcher in infos and not (stat.S_ISREG(mode(launcher)) and mode(launcher) & 0o777 == 0o755):
                problems.append(f"{target.launcher} 在 zip 里的权限是 {oct(mode(launcher))}，不是 0755 的普通文件")
            python = f"{TOP}/{target.python_exe}"
            seen: set[str] = set()
            while python in infos and stat.S_ISLNK(mode(python)) and python not in seen:
                seen.add(python)
                python = str(PurePosixPath(python).parent / zf.read(python).decode("utf-8"))
            if python not in infos or not stat.S_ISREG(mode(python)) or mode(python) & 0o111 != 0o111:
                problems.append(f"{target.python_exe} 最后指向的 {python} 不是可执行的普通文件")
            if any(info.create_system != 3 for info in infos.values()):
                problems.append("有条目的 create_system 不是 Unix：解压时权限位会被丢掉")
        unpacked = sum(info.file_size for info in files)
    if problems:
        raise BuildError(f"{out.name} 没通过自查：\n  " + "\n  ".join(problems))
    return {"files": len(files), "unpacked": unpacked}


# --------------------------------------------------------------------------- 主流程


def mb(size: int) -> str:
    return f"{size / 1_000_000:.1f} MB"


def build(target: Target, web_dist: Path, build_version: str) -> Path:
    problems = check_lock(target)
    if problems:
        raise BuildError(
            f"{target.name} 的锁文件和 backend/requirements-runtime.txt 对不上，先跑 "
            f"python packaging/build.py --relock --target {target.name}：\n  " + "\n  ".join(problems)
        )
    log(f"=== {target.name}（CPython {target.python_version}）")
    staged = stage(target, web_dist, build_version)
    out = DIST / f"NavelStar-{target.name}-{build_version}.zip"
    write_zip(staged, out)
    source_launcher = (PACKAGING / target.system / target.launcher).read_bytes()
    summary = check_zip(out, target, source_launcher)
    log(
        f"{out.relative_to(ROOT)}：zip {mb(out.stat().st_size)}，解压后 {mb(summary['unpacked'])}，"
        f"{summary['files']} 个文件，sha256 {sha256_of(out)}"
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
        build_version = version()
        web_dist = build_web(npm_ci=not args.no_npm_ci)
        for name in names:
            build(TARGETS[name], web_dist, build_version)
    except BuildError as exc:
        print(f"[build] 失败：{exc}", file=sys.stderr, flush=True)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
