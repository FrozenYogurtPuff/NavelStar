"""升级那几份测试共用的小假包（单子 order-fe-auto-update）：一个版本文件夹只有几个文件，「程序」是一个小 ``backend.launcher``——起一个只回一页 html
的服务、写 ``data/.running.json``，收到 SIGTERM 就停；版本文件夹里有 ``app/backend/FAIL`` 时一起来就退出（拿来做「新版本起不来」）。

真的签名（``backend.release_manifest`` + 测试钥匙），真的 zip（同拼包的写法：Unix 权限位、符号链接按链接存）。
"""
from __future__ import annotations

import io
import os
import stat
import zipfile
from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path

from backend import ed25519
from backend import release_manifest as manifests

TARGET = "macos-arm64"
TEST_SECRET = bytes(range(32))
OTHER_SECRET = bytes(range(1, 33))

FAKE_LAUNCHER = '''\
import argparse, http.server, json, os, signal, sys, threading
from pathlib import Path

parser = argparse.ArgumentParser()
parser.add_argument("--home", type=Path, required=True)
parser.add_argument("--no-browser", action="store_true")
parser.add_argument("--web-dir")
parser.add_argument("--rollback", action="store_true")
args = parser.parse_args()
if (Path(__file__).resolve().parent / "FAIL").exists():
    print("fake launcher: told to fail", flush=True)
    sys.exit(3)


class Page(http.server.BaseHTTPRequestHandler):
    def do_GET(self):
        body = b"<!doctype html><html><body>fake NavelStar</body></html>"
        self.send_response(200)
        self.send_header("Content-Type", "text/html")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def log_message(self, *_):
        pass


server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), Page)
data = args.home / "data"
data.mkdir(parents=True, exist_ok=True)
url = f"http://127.0.0.1:{server.server_address[1]}/"
(data / ".running.json").write_text(json.dumps({"pid": os.getpid(), "url": url, "port": server.server_address[1]}))
signal.signal(signal.SIGTERM, lambda *_: threading.Thread(target=server.shutdown).start())
server.serve_forever()
'''


def keys_text(*secrets: bytes) -> str:
    return "# 测试钥匙\n" + "".join(ed25519.public_key(secret).hex() + "\n" for secret in secrets)


@dataclass
class Spec:
    """一个假版本：版本名、提交时间、平台、认哪几把钥匙；``files`` 是版本文件夹里的文件（相对路径 → 字节）。"""

    version: str
    commit_time: str
    target: str = TARGET
    keys: str = field(default_factory=lambda: keys_text(TEST_SECRET))
    fail: bool = False
    files: dict[str, bytes] = field(default_factory=dict)
    links: dict[str, str] = field(default_factory=dict)
    executables: set[str] = field(default_factory=set)
    launcher_script: bytes = b"#!/bin/bash\necho fake launcher script\n"
    guide: bytes = "使用说明（假的）\n".encode()

    def __post_init__(self) -> None:
        base = {
            "app/backend/__init__.py": b"",
            "app/backend/launcher.py": FAKE_LAUNCHER.encode(),
            "app/web/index.html": b"<!doctype html><html></html>",
            "runtime/python/bin/python3.11": b"\xcf\xfa\xed\xfe fake python",
            manifests.VERSION_NAME: f"{self.version}\n".encode(),
            manifests.KEYS_NAME: self.keys.encode(),
        }
        if self.fail:
            base["app/backend/FAIL"] = b"1"
        self.files = {**base, **self.files}
        self.links = {"runtime/python/bin/python3": "python3.11", **self.links}
        self.executables = {"runtime/python/bin/python3.11", *self.executables}

    def entries(self) -> list[manifests.Entry]:
        out = []
        for path, data in sorted(self.files.items()):
            mode = 0o755 if path in self.executables else 0o644
            out.append(manifests.Entry(path, len(data), manifests.sha256_bytes(data), mode))
        for path, link in sorted(self.links.items()):
            raw = link.encode()
            out.append(manifests.Entry(path, len(raw), manifests.sha256_bytes(raw), 0o777, link))
        return out

    def outside(self) -> list[manifests.Entry]:
        return [
            manifests.Entry("NavelStar.command", len(self.launcher_script), manifests.sha256_bytes(self.launcher_script), 0o755),
            manifests.Entry("使用说明.txt", len(self.guide), manifests.sha256_bytes(self.guide), 0o644),
        ]

    def manifest(self) -> manifests.Manifest:
        return manifests.Manifest(self.target, self.version, self.commit_time, tuple(self.entries()), tuple(self.outside()))


def install(home: Path, spec: Spec, *, current: bool = True) -> Path:
    """在运行文件夹里摆好一个已经装上的版本（解压出来的样子），``current`` 指向它；外面那两个文件也摆上。"""
    folder = home / manifests.VERSIONS / spec.version
    for path, data in spec.files.items():
        target = folder / path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        if path in spec.executables and os.name != "nt":
            target.chmod(0o755)
    if os.name != "nt":
        for path, link in spec.links.items():
            (folder / path).symlink_to(link)
    data = manifests.dumps(spec.manifest())
    (folder / manifests.MANIFEST_NAME).write_bytes(data)
    (folder / manifests.SIGNATURE_NAME).write_bytes(manifests.sign(TEST_SECRET, data))
    if current:
        (home / manifests.VERSIONS / manifests.CURRENT).write_text(spec.version + "\n", encoding="utf-8")
    (home / manifests.UPDATE).mkdir(parents=True, exist_ok=True)
    (home / "NavelStar.command").write_bytes(spec.launcher_script)
    (home / "使用说明.txt").write_bytes(spec.guide)
    return folder


Mutate = Callable[[dict[str, tuple[bytes, int]]], None]


def package(path: Path, spec: Spec, *, secret: bytes = TEST_SECRET, mutate: Mutate | None = None,
            manifest_bytes: bytes | None = None) -> Path:
    """拼一个假的新版本包（zip）。``mutate`` 在签完名之后改 zip 里的条目（名字 → (字节, Unix 模式)）：多一个、少一个、改一个……"""
    data = manifest_bytes if manifest_bytes is not None else manifests.dumps(spec.manifest())
    signature = manifests.sign(secret, data)
    top, prefix = manifests.TOP, f"{manifests.TOP}/{manifests.VERSIONS}/{spec.version}/"
    entries: dict[str, tuple[bytes, int]] = {
        f"{top}/{manifests.VERSIONS}/{manifests.CURRENT}": (f"{spec.version}\n".encode(), stat.S_IFREG | 0o644),
        f"{prefix}{manifests.MANIFEST_NAME}": (data, stat.S_IFREG | 0o644),
        f"{prefix}{manifests.SIGNATURE_NAME}": (signature, stat.S_IFREG | 0o644),
        f"{top}/NavelStar.command": (spec.launcher_script, stat.S_IFREG | 0o755),
        f"{top}/使用说明.txt": (spec.guide, stat.S_IFREG | 0o644),
    }
    for name, raw in spec.files.items():
        entries[prefix + name] = (raw, stat.S_IFREG | (0o755 if name in spec.executables else 0o644))
    for name, link in spec.links.items():
        entries[prefix + name] = (link.encode(), stat.S_IFLNK | 0o777)
    if mutate is not None:
        mutate(entries)
    path.parent.mkdir(parents=True, exist_ok=True)
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for directory in (f"{top}/", f"{top}/{manifests.UPDATE}/", f"{top}/{manifests.VERSIONS}/"):
            info = zipfile.ZipInfo(directory)
            info.create_system = 3
            info.external_attr = ((stat.S_IFDIR | 0o755) << 16) | 0x10
            archive.writestr(info, b"")
        for name, (raw, mode) in entries.items():
            info = zipfile.ZipInfo(name)
            info.create_system = 3
            info.external_attr = mode << 16
            archive.writestr(info, raw)
    path.write_bytes(buffer.getvalue())
    return path


def tree(root: Path) -> dict[str, bytes]:
    """一个文件夹里全部文件：相对路径 → 字节（比 data 放回去了没有）。"""
    return {
        path.relative_to(root).as_posix(): path.read_bytes()
        for path in sorted(root.rglob("*")) if path.is_file() and not path.is_symlink()
    } if root.is_dir() else {}
