"""更新包的清单和签名：拼包时写、程序升级前核（调研 `docs/调研-本地更新包自动升级-20261027.md` 第三、五、九节；单子 order-fe-auto-update）。

拼包（`packaging/build.py`）和程序里的升级（`backend/updater.py`）共用这一份，两头对清单长什么样、怎么算「这个包能用」只有一种说法。
只用标准库：包里自带的运行时不多装东西。

解压后的布局（zip 里顶层一个 ``NavelStar/``）::

    NavelStar/
      NavelStar.bat | NavelStar.command     小启动脚本（清单里的 ``outside``）
      使用说明.txt                           （同上）
      update/                               空文件夹：作者把新包放这里
      versions/current                      一行：现在用哪个版本
      versions/<版本>/
        runtime/  app/  VERSION             程序本身（清单里的 ``files``，路径相对这个文件夹）
        CHANGELOG.md                        这一版的更新说明（正式包必有，测试包没有；也在 ``files`` 里，跟着一起签）
        update-signing.pub                  这个版本认的公钥清单（一行一把，十六进制），也在 ``files`` 里
        MANIFEST.json  MANIFEST.sig         清单、对清单原样字节的 Ed25519 签名（十六进制一行）

清单（``MANIFEST.json``，``format`` 1）::

    {"format": 1, "target": "macos-arm64", "version": "20261027-abcdef1", "commitTime": "2026-10-27T10:00:00+08:00",
     "files": [{"path": "runtime/python/bin/python3", "size": 10, "sha256": "…", "mode": 493, "link": "python3.11"}, …],
     "outside": [{"path": "NavelStar.command", …}, {"path": "使用说明.txt", …}]}

- ``mode`` 是权限位（0o755 = 493、0o644 = 420）；``link`` 只有符号链接有，``size`` / ``sha256`` 算的是链接目标那一串字（zip 里存的就是它）。
- 比新旧用 ``commitTime``（那一笔的提交时间），不用版本名：版本名里的日期只到天。
"""
from __future__ import annotations

import hashlib
import json
import stat
import zipfile
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path, PurePosixPath

from . import ed25519

FORMAT = 1
TOP = "NavelStar"
VERSIONS = "versions"
CURRENT = "current"
UPDATE = "update"
MANIFEST_NAME = "MANIFEST.json"
SIGNATURE_NAME = "MANIFEST.sig"
KEYS_NAME = "update-signing.pub"
VERSION_NAME = "VERSION"
CHANGELOG_NAME = "CHANGELOG.md"
"""这一版的更新说明（EXP-BATCH46 第 2 条，作者 12-08 批）：出包时在签名之前写进版本文件夹（``build.py --changelog``），程序里「关于」那一页、
升级提示的「看看改了什么」读的就是它（``data_migration.app_changelog``）。"""

# 平台名 → 作者看得懂的说法（「没用上」那一句里用）。
TARGET_WORDS = {
    "windows-x64": "Windows",
    "macos-arm64": "Mac（苹果芯片）",
    "macos-x64": "Mac（Intel 芯片）",
}


class PackageRejected(Exception):
    """这个包不用。``str(exc)`` 是给作者看的那一句（写进 ``update/没用上/<包名>.txt``）。"""


class ManifestError(ValueError):
    """清单本身的形状不对（拼包时是 bug，升级时当包不合格）。"""


@dataclass(frozen=True)
class Entry:
    path: str
    size: int
    sha256: str
    mode: int
    link: str | None = None

    def as_json(self) -> dict[str, object]:
        out: dict[str, object] = {"path": self.path, "size": self.size, "sha256": self.sha256, "mode": self.mode}
        if self.link is not None:
            out["link"] = self.link
        return out


@dataclass(frozen=True)
class Manifest:
    target: str
    version: str
    commit_time: str
    files: tuple[Entry, ...]
    outside: tuple[Entry, ...]
    format: int = FORMAT
    extra: dict[str, object] = field(default_factory=dict, compare=False)

    @property
    def committed_at(self) -> datetime:
        return parse_time(self.commit_time)

    def as_json(self) -> dict[str, object]:
        return {
            "format": self.format, "target": self.target, "version": self.version, "commitTime": self.commit_time,
            "files": [entry.as_json() for entry in self.files], "outside": [entry.as_json() for entry in self.outside],
        }


def parse_time(value: str) -> datetime:
    moment = datetime.fromisoformat(value)
    if moment.tzinfo is None:
        raise ManifestError(f"commitTime 没有时区：{value}")
    return moment


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def sha256_file(path: Path) -> str:
    digest = hashlib.sha256()
    with path.open("rb") as handle:
        for chunk in iter(lambda: handle.read(1 << 20), b""):
            digest.update(chunk)
    return digest.hexdigest()


def entry_for(path: Path, relative: str, mode: int, link: str | None = None) -> Entry:
    """拼包时给一个文件记一笔：``link`` 不是 ``None`` 就是符号链接，大小和 sha256 算链接目标那一串字。"""
    if link is not None:
        raw = link.encode("utf-8")
        return Entry(relative, len(raw), sha256_bytes(raw), 0o777, link)
    return Entry(relative, path.stat().st_size, sha256_file(path), mode & 0o777)


def dumps(manifest: Manifest) -> bytes:
    """清单原样的字节（签的就是它）：键排好、UTF-8、缩进一格、末尾一个换行。拼一次就固定了，升级时不重排、不重写。"""
    return (json.dumps(manifest.as_json(), ensure_ascii=False, indent=1, sort_keys=True) + "\n").encode("utf-8")


def _entry(raw: object, where: str) -> Entry:
    if not isinstance(raw, dict):
        raise ManifestError(f"{where} 里有一项不是对象")
    path, size, digest, mode, link = raw.get("path"), raw.get("size"), raw.get("sha256"), raw.get("mode"), raw.get("link")
    if not isinstance(path, str) or not path or not isinstance(size, int) or size < 0:
        raise ManifestError(f"{where} 里有一项的 path / size 不对：{raw}")
    if not isinstance(digest, str) or len(digest) != 64 or not isinstance(mode, int) or not 0 <= mode <= 0o777:
        raise ManifestError(f"{where} 里 {path} 的 sha256 / mode 不对")
    if link is not None and (not isinstance(link, str) or not link):
        raise ManifestError(f"{where} 里 {path} 的 link 不对")
    return Entry(path, size, digest.lower(), mode, link)


def parse(data: bytes) -> Manifest:
    try:
        raw = json.loads(data.decode("utf-8"))
    except (UnicodeDecodeError, ValueError) as exc:
        raise ManifestError(f"清单不是 JSON：{exc}") from exc
    if not isinstance(raw, dict):
        raise ManifestError("清单不是一个对象")
    if raw.get("format") != FORMAT:
        raise ManifestError(f"清单的格式是 {raw.get('format')!r}，这个版本只认 {FORMAT}")
    target, version, commit_time = raw.get("target"), raw.get("version"), raw.get("commitTime")
    if not isinstance(target, str) or not isinstance(version, str) or not isinstance(commit_time, str):
        raise ManifestError("清单缺 target / version / commitTime")
    parse_time(commit_time)
    files, outside = raw.get("files"), raw.get("outside")
    if not isinstance(files, list) or not isinstance(outside, list):
        raise ManifestError("清单缺 files / outside")
    return Manifest(target, version, commit_time, tuple(_entry(one, "files") for one in files),
                    tuple(_entry(one, "outside") for one in outside))


# --------------------------------------------------------------------------- 签名


def signature_text(signature: bytes) -> bytes:
    return (signature.hex() + "\n").encode("ascii")


def sign(secret: bytes, manifest_bytes: bytes) -> bytes:
    """对清单原样的字节签名，回 ``MANIFEST.sig`` 的内容（十六进制一行）。"""
    return signature_text(ed25519.sign(secret, manifest_bytes))


def read_keys(text: str) -> list[bytes]:
    """公钥清单：一行一把（64 个十六进制字），``#`` 起头的是注释，空行不算。认不出的行跳过（不能因为一行写坏就整份不认）。"""
    keys: list[bytes] = []
    for line in text.splitlines():
        line = line.split("#", 1)[0].strip()
        if len(line) == 64:
            try:
                keys.append(bytes.fromhex(line))
            except ValueError:
                continue
    return keys


def verify_signature(manifest_bytes: bytes, signature: bytes, keys: Iterable[bytes]) -> bool:
    try:
        raw = bytes.fromhex(signature.decode("ascii").strip())
    except (UnicodeDecodeError, ValueError):
        return False
    return any(ed25519.verify(key, manifest_bytes, raw) for key in keys)


# --------------------------------------------------------------------------- 核一个 zip（一个文件都不解压）


@dataclass(frozen=True)
class Inspection:
    """核过的包：清单（原样字节也留着，解压时一起写下去）、签名、版本文件夹在 zip 里的前缀、解压后多大。"""

    manifest: Manifest
    manifest_bytes: bytes
    signature: bytes
    prefix: str  # "NavelStar/versions/<版本>/"
    unpacked: int


def _unsafe(name: str) -> str | None:
    """zip 里这个名字安不安全：不许绝对路径、``..``、反斜杠、盘符；只许在 ``NavelStar/`` 下。"""
    if name.startswith(("/", "\\")) or "\\" in name or (len(name) > 1 and name[1] == ":"):
        return f"包里有绝对路径或者 Windows 路径写法：{name}"
    parts = PurePosixPath(name).parts
    if ".." in parts or "." in parts[:-1]:
        return f"包里有往外跳的路径（..）：{name}"
    if not parts or parts[0] != TOP:
        return f"包里有不在 {TOP}/ 下的东西：{name}"
    return None


def _link_escapes(path: str, link: str) -> bool:
    """版本文件夹里 ``path`` 这个符号链接指到 ``link``：绝对路径、Windows 写法、顺着 ``..`` 走出版本文件夹，都算往外指。"""
    if link.startswith(("/", "\\")) or "\\" in link or (len(link) > 1 and link[1] == ":"):
        return True
    depth = len(PurePosixPath(path).parts) - 1
    for part in PurePosixPath(link).parts:
        if part == "..":
            depth -= 1
            if depth < 0:
                return True
        elif part != ".":
            depth += 1
    return False


def is_symlink(info: zipfile.ZipInfo) -> bool:
    return stat.S_ISLNK(info.external_attr >> 16)


def inspect_zip(path: Path, *, keys: Iterable[bytes], target: str | None = None,
                newer_than: datetime | None = None) -> Inspection:
    """照调研第五节的顺序核一个更新包，有一条不过就抛 ``PackageRejected``（那一句给作者看）。一个文件都不写到磁盘上：
    每个文件读出来、对着清单算 sha256（解压之后还会再核一遍）。

    ``target``：这台电脑的平台，``None`` = 不核（拼包自查时）。``newer_than``：现在这个版本的提交时间，``None`` = 不比。
    """
    try:
        archive = zipfile.ZipFile(path)
    except (zipfile.BadZipFile, OSError) as exc:
        raise PackageRejected(f"这不是一个完整的压缩包（可能没下载完）：{exc}") from exc
    with archive:
        infos = archive.infolist()
        for info in infos:
            problem = _unsafe(info.filename)
            if problem is not None:
                raise PackageRejected(problem)
            parts = PurePosixPath(info.filename).parts
            if len(parts) > 1 and parts[1] == "data":
                raise PackageRejected("包里带了 data 文件夹（书和设置）：这不是发布出来的新版本包")
        try:
            broken = archive.testzip()
        except (zipfile.BadZipFile, OSError, EOFError) as exc:
            raise PackageRejected(f"压缩包读不完整（可能没下载完）：{exc}") from exc
        if broken is not None:
            raise PackageRejected(f"压缩包里有文件坏了：{broken}")
        by_name = {info.filename: info for info in infos}
        current_name = f"{TOP}/{VERSIONS}/{CURRENT}"
        if current_name not in by_name:
            raise PackageRejected(f"不是 NavelStar 的新版本包：里面没有 {TOP}/{VERSIONS}/{CURRENT}（可能是不支持自动升级的旧版本）")
        version = archive.read(current_name).decode("utf-8", errors="replace").strip()
        prefix = f"{TOP}/{VERSIONS}/{version}/"
        if not version or "/" in version or version in (".", "..") or f"{prefix}{MANIFEST_NAME}" not in by_name:
            raise PackageRejected(f"包里 versions/current 写的是「{version}」，可没有对应的版本文件夹和清单")
        folders = {PurePosixPath(name).parts[2] for name in by_name
                   if name.startswith(f"{TOP}/{VERSIONS}/") and len(PurePosixPath(name).parts) > 3}
        if folders != {version}:
            raise PackageRejected(f"包里的版本文件夹不止一个：{sorted(folders)}")
        if f"{prefix}{SIGNATURE_NAME}" not in by_name:
            raise PackageRejected("包里没有签名（MANIFEST.sig）")
        manifest_bytes = archive.read(f"{prefix}{MANIFEST_NAME}")
        signature = archive.read(f"{prefix}{SIGNATURE_NAME}")
        try:
            manifest = parse(manifest_bytes)
        except ManifestError as exc:
            raise PackageRejected(f"包里的清单读不懂：{exc}") from exc
        if not verify_signature(manifest_bytes, signature, keys):
            raise PackageRejected("签名对不上：这个包不是这个程序认的那一方发的（或者被改过），不用")
        if manifest.version != version:
            raise PackageRejected(f"清单里的版本是 {manifest.version}，包里的文件夹是 {version}")
        if target is not None and manifest.target != target:
            raise PackageRejected(
                f"这是给 {TARGET_WORDS.get(manifest.target, manifest.target)} 的包，这台电脑要 "
                f"{TARGET_WORDS.get(target, target)} 的（{target}）"
            )
        if newer_than is not None:
            committed = manifest.committed_at
            if committed == newer_than:
                raise PackageRejected(f"这个包（{manifest.version}）和现在用的版本一样新，不用换")
            if committed < newer_than:
                raise PackageRejected(f"这个包（{manifest.version}）比现在用的版本旧：要退回旧版本请照使用说明手动换")
        expected: dict[str, Entry | None] = {
            current_name: None, f"{prefix}{MANIFEST_NAME}": None, f"{prefix}{SIGNATURE_NAME}": None,
        }
        links = {entry.path for entry in manifest.files if entry.link is not None}
        for entry in manifest.files:
            if _unsafe(f"{prefix}{entry.path}") is not None or entry.path in (MANIFEST_NAME, SIGNATURE_NAME):
                raise PackageRejected(f"清单里有不安全的路径：{entry.path}")
            if entry.link is not None and _link_escapes(entry.path, entry.link):
                raise PackageRejected(f"清单里有指到版本文件夹外面的符号链接：{entry.path} → {entry.link}")
            if any(parent.as_posix() in links for parent in PurePosixPath(entry.path).parents):
                raise PackageRejected(f"清单里有放在符号链接下面的文件（解压时会顺着链接写到别处）：{entry.path}")
            expected[f"{prefix}{entry.path}"] = entry
        for entry in manifest.outside:
            if "/" in entry.path or entry.path in ("", ".", ".."):
                raise PackageRejected(f"清单里版本文件夹外面那一项的路径不对：{entry.path}")
            expected[f"{TOP}/{entry.path}"] = entry
        present = {name for name, info in by_name.items() if not info.is_dir()}
        extra = sorted(present - set(expected))
        if extra:
            raise PackageRejected(f"包里多了清单上没有的文件（{len(extra)} 个），比如：{extra[0]}")
        missing = sorted(set(expected) - present)
        if missing:
            raise PackageRejected(f"包里少了清单上有的文件（{len(missing)} 个），比如：{missing[0]}")
        if archive.read(current_name).decode("utf-8", errors="replace").strip() != manifest.version:
            raise PackageRejected("versions/current 和清单里的版本对不上")
        if f"{prefix}{VERSION_NAME}" in by_name and archive.read(f"{prefix}{VERSION_NAME}").decode(
            "utf-8", errors="replace"
        ).strip() != manifest.version:
            raise PackageRejected("VERSION 和清单里的版本对不上")
        unpacked = 0
        for name, listed in expected.items():
            if listed is None:
                continue
            info = by_name[name]
            if (listed.link is not None) != is_symlink(info):
                raise PackageRejected(f"{name} 在清单里{'是' if listed.link else '不是'}符号链接，包里对不上")
            if info.file_size != listed.size:
                raise PackageRejected(f"文件和清单对不上（大小不一样，被改过或者坏了）：{name}")
            digest = hashlib.sha256()
            with archive.open(info) as source:
                for chunk in iter(lambda: source.read(1 << 20), b""):
                    digest.update(chunk)
            if digest.hexdigest() != listed.sha256:
                raise PackageRejected(f"文件和清单对不上（内容被改过或者坏了）：{name}")
            unpacked += listed.size
    return Inspection(manifest, manifest_bytes, signature, prefix, unpacked)
