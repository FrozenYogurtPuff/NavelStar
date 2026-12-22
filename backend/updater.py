"""本地更新包自动升级（作者 10-27：「以后的新版本中支持自动读取新包更新。添加一个update空文件夹。用户可以自行放入更新的包（需要你检查
是否有效），有效则在启动脚本程序时进行检测与自动升级。注意请保留备份文件，一旦升级失败则回退到旧版本。」；调研
``docs/调研-本地更新包自动升级-20261027.md`` 第四、五节；单子 order-fe-auto-update）。

布局见 ``backend/release_manifest.py`` 头上：``NavelStar/versions/<版本>/`` 一个版本一个文件夹，``versions/current`` 写着用哪一个，
小启动脚本照它起启动器（``backend/launcher.py``）。启动器起服务**之前**先调 ``before_start``：

1. 要不要升级：已经开着一个 NavelStar 时启动器根本不走到这里（``launcher.live_instance``）；``update/`` 里没有 ``NavelStar-*.zip`` 就照常启动。
   升级、新版本第一次真启动（到服务答话为止）、退回，同一时间只许一个窗口做（``claim`` / ``release``，``versions/.busy`` 里写着 pid）：
   作者等不及又双击了一次，第二个窗口说一句就退出，不跟着升级、不在新版本起着的时候退回。
2. 核包，一个文件都不解压（``release_manifest.inspect_zip``：zip、顶层、路径安全、清单、签名、平台、比现在的新、文件一个不多一个不少、
   每个文件的 sha256），再看磁盘够不够。不合格的挪到 ``update/没用上/``，旁边一个同名 ``.txt`` 写为什么；几个都合格只用最新的，其余挪过去、写「有更新的包」。
3. 解压到 ``versions/.incoming-<新版本>/``，逐个文件再核 sha256、恢复可执行位和符号链接；第 4、5 步也在这个临时名字下做，都过了才改名成
   ``versions/<新版本>/``（中间被关掉、断电，留下的只有 ``.incoming-*``，下次启动清掉、从头再来）。
4. 试跑：用新版本的 Python、一个空的临时 data（``update/.trial-home/``）起一次服务、不开浏览器，等它答话、页面打得开，再关掉。不碰作者的 data。
5. 备份 data：整份复制到 ``backups/data-<旧版本>-<时间>/``，不带 ``tmp/``、``logs/``、``.running.json``；复制完核文件数和大小。
6. 换过去：先写「正在试」（``versions/trying``：第一行旧版本，后面几行 ``to=`` / ``backup=`` / ``package=`` / ``at=``），再把 ``versions/current``
   换成新版本（先写临时文件再改名）；新包里的启动脚本、使用说明和现在的不一样就换掉（旧的那两份留在 ``versions/trying-outside/``），然后以 75 退出。
7. 新版本第一次真启动：服务答话了，启动器调 ``confirm``：清掉「正在试」、记成升级成功、删掉用过的包，再把旧的版本文件夹、data 备份删到只剩该留的。
8. 回退：
   - 第 3、4、5 步失败：不换，删掉解了一半的文件夹，包挪进 ``没用上/``，照常启动旧版本（还是旧版本在跑，它自己收拾）；
   - 第 7 步失败（新版本起不来、答话之前就退了），或者下次启动看到「正在试」还在（试到一半被关掉、断电）：**小启动脚本**用旧版本带 ``--rollback``
     起一次（``rollback``）：current 改回旧版本、data 用第 5 步那一份放回去（原来那份改名留在 ``backups/`` 里）、启动脚本和使用说明换回旧的、
     包挪进 ``没用上/``，以 75 退出再起旧版本。新版本坏了不能指望它自己收拾，所以这一段由旧版本的代码做；新版本那一侧只在它还跑得起来时
     多写一句为什么（``versions/trying.failed``）。
9. 留多少：``versions/`` 里除了现在用的，再留最近一个；``backups/`` 里 ``data-*`` 留最近两份。回退时改名留下的那份（``failed-data-*``）不删。
10. 记下来：每一次都记进 ``data/logs/update.log``；启动窗口里写一行；最近一次的结果存在 ``data/update-result.json``（升级成功 / 没成功已回到旧版本 /
    包没用上，从哪个版本到哪个版本、为什么、作者看过没有），页面读它提示一次（``GET /update/status``、``POST /update/seen``）。

开发时（仓库里直接跑）、老布局（还没有 ``versions/`` 的包）：启动器的代码不在 ``<运行文件夹>/versions/<版本>/`` 里，这里什么都不做。
"""
from __future__ import annotations

import json
import logging
import os
import shutil
import signal
import subprocess
import sys
import time
import urllib.error
import urllib.request
import zipfile
from collections.abc import Callable
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from . import release_manifest as manifests

LOG = logging.getLogger("navelstar.updater")

RESTART = 75  # 换了版本：小启动脚本重新读 current 再起一次
TRIAL_TIMEOUT = 300.0  # 试跑等它答话：Windows 上杀毒软件会先把新解出来的 python.exe 扫一遍，给宽一点
TRIAL_STOP_TIMEOUT = 30.0
DISK_MARGIN = 200 * 1024 * 1024  # 解压、备份之外再留 200 MB
KEEP_OTHER_VERSIONS = 1
KEEP_BACKUPS = 2
UNUSED = "没用上"
TRYING = "trying"
TRYING_STARTED = "trying.started"
TRYING_FAILED = "trying.failed"
TRYING_OUTSIDE = "trying-outside"
RESULT_FILE = "update-result.json"
LOG_FILE = "update.log"
BACKUP_SKIP = {"tmp", "logs", ".running.json"}


# --------------------------------------------------------------------------- 布局


def this_version() -> Path:
    """这份代码所在的版本文件夹：``versions/<版本>/app/backend/updater.py`` 往上三层（测试里换成摆好的那个版本）。"""
    return Path(__file__).resolve().parents[2]


@dataclass(frozen=True)
class Layout:
    """新布局下的一次启动：运行文件夹、正在跑的这个版本。"""

    home: Path
    running: Path  # versions/<现在跑的版本>

    @property
    def versions(self) -> Path:
        return self.home / manifests.VERSIONS

    @property
    def update(self) -> Path:
        return self.home / manifests.UPDATE

    @property
    def data(self) -> Path:
        return self.home / "data"

    @property
    def backups(self) -> Path:
        return self.home / "backups"

    @property
    def version(self) -> str:
        return self.running.name

    @property
    def trying(self) -> Path:
        return self.versions / TRYING

    @classmethod
    def of(cls, home: Path, running: Path | None = None) -> Layout | None:
        """``running`` 缺省是这份代码所在的版本文件夹（``versions/<版本>/app/backend/updater.py`` 往上三层）。不在
        ``<home>/versions/`` 下（开发时、老布局）就是 ``None``。"""
        home = home.resolve()
        running = (running or this_version()).resolve()
        if running.parent != (home / manifests.VERSIONS).resolve() or not (running / manifests.MANIFEST_NAME).is_file():
            return None
        return cls(home, running)

    def manifest(self) -> manifests.Manifest | None:
        try:
            return manifests.parse((self.running / manifests.MANIFEST_NAME).read_bytes())
        except (OSError, manifests.ManifestError):
            return None

    def keys(self) -> list[bytes]:
        try:
            return manifests.read_keys((self.running / manifests.KEYS_NAME).read_text(encoding="utf-8"))
        except OSError:
            return []


# --------------------------------------------------------------------------- 记下来


def _now() -> datetime:
    return datetime.now(UTC)


def _stamp() -> str:
    """备份文件夹名里的时间：作者那台电脑的本地时间（看得懂是哪一次）。"""
    return datetime.now(UTC).astimezone().strftime("%Y%m%d-%H%M%S")


def note(home: Path, line: str) -> None:
    """记进 ``data/logs/update.log``（每一次都记），也进程序的日志。"""
    LOG.info(line)
    path = home / "data" / "logs" / LOG_FILE
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        with path.open("a", encoding="utf-8") as handle:
            handle.write(f"{_now().astimezone().isoformat(timespec='seconds')} {line}\n")
    except OSError:
        LOG.exception("could not write %s", path)


def result_path(data_dir: Path) -> Path:
    return data_dir / RESULT_FILE


def write_result(home: Path, kind: str, *, from_version: str | None, to_version: str | None, reason: str | None) -> None:
    """最近一次的结果（页面提示一次用）：``kind`` 是 ``upgraded`` / ``rolled_back`` / ``unused``。"""
    record = {
        "kind": kind, "from": from_version, "to": to_version, "reason": reason,
        "at": _now().isoformat(timespec="seconds"), "seen": False,
    }
    path = result_path(home / "data")
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        _write_atomic(path, json.dumps(record, ensure_ascii=False).encode("utf-8"))
    except OSError:
        LOG.exception("could not write %s", path)


RESULT_KINDS = ("upgraded", "rolled_back", "unused")


def read_result(data_dir: Path) -> dict[str, Any] | None:
    """``data/update-result.json``：认不出（没有、坏了、kind 不认得）就是 ``None``。"""
    try:
        record = json.loads(result_path(data_dir).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    if not isinstance(record, dict) or record.get("kind") not in RESULT_KINDS:
        return None
    text = lambda key: record.get(key) if isinstance(record.get(key), str) else None
    return {
        "kind": record["kind"], "from": text("from"), "to": text("to"), "reason": text("reason"),
        "at": text("at"), "seen": record.get("seen") is True,
    }


def mark_seen(data_dir: Path) -> bool:
    """作者在页面上关掉了那一条提示：记成看过了。没有结果就什么都不写（开发时的 data 一个字都不动）。"""
    path = result_path(data_dir)
    try:
        record = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return False
    if not isinstance(record, dict):
        return False
    if record.get("seen") is not True:
        record["seen"] = True
        _write_atomic(path, json.dumps(record, ensure_ascii=False).encode("utf-8"))
    return True


# --------------------------------------------------------------------------- 小工具


def _write_atomic(path: Path, data: bytes) -> None:
    """先写临时文件再改名：断电时要么是旧的、要么是新的，不会是半个。"""
    temporary = path.with_name(f".{path.name}.tmp")
    with temporary.open("wb") as handle:
        handle.write(data)
        handle.flush()
        os.fsync(handle.fileno())
    replace_file(temporary, path)


FILE_REPLACE_ATTEMPTS = 10
FILE_REPLACE_RETRY_SECONDS = 0.05


def replace_file(source: Path, target: Path) -> None:
    """``os.replace`` 一个文件；Windows 上目标正被别人开着（杀毒、网盘、作者开着的记事本）会 PermissionError，通常一眨眼就放开：
    隔 50ms 再试，共 10 次，还不行才抛（同 `settings._replace_retrying`；这里不 import settings：启动器在导入 app 之前就用它，
    BACKUP2 第 3 条「同类写法全仓库再找一遍」）。"""
    for attempt in range(1, FILE_REPLACE_ATTEMPTS + 1):
        try:
            os.replace(source, target)
            return
        except PermissionError:
            if attempt == FILE_REPLACE_ATTEMPTS:
                raise
            time.sleep(FILE_REPLACE_RETRY_SECONDS)


def _line_end() -> str:
    # Windows 的启动脚本用 `set /p` 读 current、trying 的第一行：按 CRLF 写。
    return "\r\n" if sys.platform == "win32" else "\n"


def write_current(layout: Layout, version: str) -> None:
    _write_atomic(layout.versions / manifests.CURRENT, (version + _line_end()).encode("utf-8"))


def _remove(path: Path) -> None:
    if path.is_symlink() or path.is_file():
        path.unlink(missing_ok=True)
    elif path.is_dir():
        shutil.rmtree(path, ignore_errors=True)


def _move_unused(layout: Layout, package: Path, reason: str) -> None:
    """不用的包挪到 ``update/没用上/``，旁边一个同名 ``.txt`` 写为什么（重名就加时间）。"""
    folder = layout.update / UNUSED
    folder.mkdir(parents=True, exist_ok=True)
    target = folder / package.name
    if target.exists():
        target = folder / f"{package.stem}-{_stamp()}{package.suffix}"
    try:
        if package.exists():
            shutil.move(str(package), str(target))
        target.with_suffix(".txt").write_text(f"{reason}\n", encoding="utf-8-sig")
    except OSError:
        LOG.exception("could not move %s aside", package)


def _tree_stats(root: Path, skip_top: set[str] | None = None) -> tuple[int, int]:
    """文件数、总大小（符号链接按一个文件、不跟进去）。``skip_top``：顶层不算的那几样。"""
    count = size = 0
    for entry in root.iterdir() if root.is_dir() else []:
        if skip_top and entry.name in skip_top:
            continue
        if entry.is_symlink() or entry.is_file():
            count += 1
            size += entry.lstat().st_size
        elif entry.is_dir():
            sub_count, sub_size = _tree_stats(entry)
            count += sub_count
            size += sub_size
    return count, size


def _clean_env() -> dict[str, str]:
    """起新版本时的环境：去掉会改 Python 行为、把书和设置引到别处的变量。"""
    return {
        key: value for key, value in os.environ.items()
        if not key.upper().startswith(("NAVELSTAR_", "PYTHON", "VIRTUAL_ENV", "CONDA", "__PYVENV"))
    }


def version_python(version_dir: Path) -> Path:
    """那个版本自带的 Python（测试里换成跑测试的这一个）。"""
    if sys.platform == "win32":
        return version_dir / "runtime" / "python" / "python.exe"
    return version_dir / "runtime" / "python" / "bin" / "python3"


# --------------------------------------------------------------------------- 「正在试」那一笔


@dataclass(frozen=True)
class Trying:
    from_version: str
    to_version: str
    backup: str  # 相对运行文件夹
    package: str  # update/ 里那个包的名字
    at: str

    def text(self) -> str:
        end = _line_end()
        return end.join(
            [self.from_version, f"to={self.to_version}", f"backup={self.backup}", f"package={self.package}", f"at={self.at}"]
        ) + end


def read_trying(layout: Layout) -> Trying | None:
    try:
        lines = [line.strip() for line in layout.trying.read_text(encoding="utf-8").splitlines()]
    except OSError:
        return None
    if not lines or not lines[0]:
        return None
    fields = dict(line.split("=", 1) for line in lines[1:] if "=" in line)
    return Trying(lines[0], fields.get("to", ""), fields.get("backup", ""), fields.get("package", ""), fields.get("at", ""))


def trial_pending(home: Path, running: Path | None = None) -> bool:
    """这一次是新版本第一次真启动（「正在试」还在、跑的就是新版本）：启动失败时别等回车，小启动脚本马上要回退。"""
    layout = Layout.of(home, running)
    if layout is None:
        return False
    trying = read_trying(layout)
    return trying is not None and trying.to_version == layout.version


def note_trial_failure(home: Path, reason: str, running: Path | None = None) -> None:
    """新版本第一次真启动没起来：还跑得到这里，就把为什么写下来，旧版本回退时说给作者。"""
    layout = Layout.of(home, running)
    if layout is None:
        return
    try:
        (layout.versions / TRYING_FAILED).write_text(reason + "\n", encoding="utf-8")
    except OSError:
        LOG.exception("could not write %s", TRYING_FAILED)


def _clear_trying(layout: Layout) -> None:
    for name in (TRYING, TRYING_STARTED, TRYING_FAILED):
        (layout.versions / name).unlink(missing_ok=True)
    _remove(layout.versions / TRYING_OUTSIDE)


# --------------------------------------------------------------------------- 「正在升级 / 正在试 / 正在退回」那把锁

BUSY = ".busy"
BUSY_STALE = 3600.0  # 拿锁的 pid 被系统重新用掉了也不至于永远锁着：一个钟头以前的锁当陈旧的
BUSY_SETTLE = 5.0  # 刚建出来、pid 还没写进去的那一瞬


def pid_alive(pid: int) -> bool:
    if pid <= 0:
        return False
    if sys.platform == "win32":
        import ctypes

        kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
        handle = kernel32.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
        if not handle:
            return False
        code = ctypes.c_ulong()
        ok = kernel32.GetExitCodeProcess(handle, ctypes.byref(code))
        kernel32.CloseHandle(handle)
        return bool(ok) and code.value == 259  # STILL_ACTIVE
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def _busy_holder(path: Path) -> int | None:
    """``versions/.busy`` 里拿锁的那个 pid；锁已经陈旧（那个进程不在了、放了太久）是 ``None``。"""
    try:
        age = time.time() - path.stat().st_mtime
        text = path.read_text(encoding="ascii").strip()
    except OSError:
        return None
    if age > BUSY_STALE:
        return None
    if not text.isdigit():
        return -1 if age < BUSY_SETTLE else None  # 别人刚建出来、还没写进 pid
    pid = int(text)
    return pid if pid_alive(pid) else None


def claim(home: Path, running: Path | None = None) -> bool:
    """升级、新版本第一次真启动（到服务答话为止）、退回，这三件事同一时间只许一个窗口做（``versions/.busy`` 里写着 pid）：
    作者等不及又双击了一次，第二个窗口不许跟着升级、不许在新版本起着的时候退回。别的还活着的进程拿着就回 ``False``。
    开发时、老布局什么都不做；锁文件建不出来（权限之类）照常启动——没有这把锁不比以前差。"""
    layout = Layout.of(home, running)
    if layout is None:
        return True
    path = layout.versions / BUSY
    for _attempt in range(3):
        try:
            fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY)
        except FileExistsError:
            holder = _busy_holder(path)
            if holder == os.getpid():
                return True
            if holder is not None:
                return False
            path.unlink(missing_ok=True)
            continue
        except OSError:
            LOG.exception("could not create %s", path)
            return True
        with os.fdopen(fd, "w", encoding="ascii") as handle:
            handle.write(f"{os.getpid()}\n")
        return True
    return False


def release(home: Path, running: Path | None = None) -> None:
    """放掉自己拿着的那把锁（不是自己的不动）；调几次都行。"""
    layout = Layout.of(home, running)
    if layout is None:
        return
    path = layout.versions / BUSY
    try:
        if path.read_text(encoding="ascii").strip() == str(os.getpid()):
            path.unlink(missing_ok=True)
    except OSError:
        pass


# --------------------------------------------------------------------------- 启动前


Say = Callable[[str], None]


def _say_nothing(_line: str) -> None:
    return None


def before_start(home: Path, *, say: Say = _say_nothing, running: Path | None = None) -> int | None:
    """启动器起服务之前调。回 ``RESTART``：换到了新版本，启动器以 75 退出；回 ``None``：照常起服务。
    这里出了意外不能挡住启动：记下来、照常起旧版本。"""
    layout = Layout.of(home, running)
    if layout is None:
        return None
    try:
        return _before_start(layout, say)
    except Exception as exc:
        LOG.exception("update check failed")
        note(layout.home, f"升级检查出了意外，照常启动 {layout.version}：{type(exc).__name__}: {exc}")
        return None


def _before_start(layout: Layout, say: Say) -> int | None:
    _clean_leftovers(layout)
    trying = read_trying(layout)
    if trying is not None:
        if trying.to_version == layout.version:
            return None  # 新版本第一次真启动：服务答话了由 confirm 收尾
        # 跑的不是新版本（换到一半就断了：「正在试」写下了，current 还没改）：这一次升级当没发生过，包还在 update/ 里，下面重新来。
        note(layout.home, f"上一次换到 {trying.to_version} 没换完（current 还是 {layout.version}），清掉重来")
        if trying.to_version and trying.to_version != layout.version:
            _remove(layout.versions / trying.to_version)
        _clear_trying(layout)
    packages = sorted(path for path in layout.update.glob("NavelStar-*.zip") if path.is_file()) if layout.update.is_dir() else []
    if not packages:
        return None
    current = layout.manifest()
    if current is None:
        note(layout.home, f"现在这个版本（{layout.version}）的清单读不出来，不升级")
        return None
    chosen = _choose(layout, packages, current)
    if chosen is None:
        return None
    package, inspection = chosen
    return _upgrade(layout, package, inspection, current, say)


def _clean_leftovers(layout: Layout) -> None:
    """上一次升级到一半被打断留下的：解了一半的版本文件夹、试跑用的临时运行文件夹。"""
    for leftover in layout.versions.glob(".incoming-*"):
        _remove(leftover)
    _remove(layout.update / ".trial-home")


def _choose(layout: Layout, packages: list[Path], current: manifests.Manifest) -> tuple[Path, manifests.Inspection] | None:
    """核每一个包；不合格的挪走、写为什么。几个都合格只留最新的，其余挪走、写「有更新的包」。"""
    good: list[tuple[Path, manifests.Inspection]] = []
    rejected: list[tuple[Path, str]] = []
    for package in packages:
        try:
            inspection = manifests.inspect_zip(
                package, keys=layout.keys(), target=current.target, newer_than=current.committed_at
            )
        except manifests.PackageRejected as exc:
            rejected.append((package, str(exc)))
            continue
        good.append((package, inspection))
    for package, reason in rejected:
        _move_unused(layout, package, reason)
        note(layout.home, f"没用上 {package.name}：{reason}")
    if not good:
        package, reason = rejected[-1]
        more = f"（另外还有 {len(rejected) - 1} 个，原因写在 update/{UNUSED}/ 里）" if len(rejected) > 1 else ""
        write_result(layout.home, "unused", from_version=layout.version, to_version=None, reason=f"{package.name}：{reason}{more}")
        return None
    good.sort(key=lambda item: item[1].manifest.committed_at)
    newest = good[-1]
    for package, inspection in good[:-1]:
        reason = f"有更新的包：{newest[0].name}（{newest[1].manifest.version}），这个（{inspection.manifest.version}）不用"
        _move_unused(layout, package, reason)
        note(layout.home, f"没用上 {package.name}：{reason}")
    return newest


def _upgrade(layout: Layout, package: Path, inspection: manifests.Inspection, current: manifests.Manifest, say: Say) -> int | None:
    new_version = inspection.manifest.version
    old_version = layout.version

    def give_up(reason: str, cleanup: list[Path]) -> None:
        for leftover in cleanup:
            _remove(leftover)
        _move_unused(layout, package, reason)
        note(layout.home, f"没换到 {new_version}，照常启动 {old_version}：{reason}")
        write_result(layout.home, "unused", from_version=old_version, to_version=new_version, reason=f"{package.name}：{reason}")
        say(f"update 文件夹里的包没用上（{reason}），照常启动 {old_version}")

    data_count, data_size = _tree_stats(layout.data, BACKUP_SKIP)
    needed = inspection.unpacked + data_size + DISK_MARGIN
    free = shutil.disk_usage(layout.home).free
    if free < needed:
        give_up(f"磁盘空间不够：解压新版本、备份书和设置一共要 {needed // 1_000_000} MB，只剩 {free // 1_000_000} MB", [])
        return None

    say(f"发现新版本 {new_version}（现在是 {old_version}），正在检查、准备……")
    note(layout.home, f"开始升级：{old_version} → {new_version}（{package.name}）")
    incoming = layout.versions / f".incoming-{new_version}"
    target = layout.versions / new_version
    try:
        _extract(package, inspection, incoming)
    except (OSError, zipfile.BadZipFile, manifests.PackageRejected) as exc:
        give_up(f"解压出来核不过：{exc}", [incoming])
        return None
    # 试跑、备份都在临时名字下做：这中间被关掉、断电，留下的只有 .incoming-*（下次启动清掉、从头再来），
    # versions/ 里不会多出一个没试过的版本（current 坏了时小启动脚本挑「最新的合格版本」，不能挑到它）。
    trial_problem = trial_run(layout, incoming)
    if trial_problem is not None:
        give_up(f"新版本试跑没起来：{trial_problem}", [incoming])
        return None

    backup = layout.backups / f"data-{old_version}-{_stamp()}"
    try:
        _backup_data(layout.data, backup, data_count, data_size)
    except OSError as exc:
        give_up(f"备份书和设置没成功：{exc}", [incoming, backup])
        return None

    try:
        if target.exists():
            _remove(target)  # 同名的残留（上一次没换成的）：不是现在跑的这一个才会走到这里
        _replace_dir(incoming, target)
    except OSError as exc:
        give_up(f"解压出来的文件夹没能放到位：{exc}", [incoming, target, backup])
        return None

    trying = Trying(old_version, new_version, backup.relative_to(layout.home).as_posix(), package.name,
                    _now().isoformat(timespec="seconds"))
    _write_atomic(layout.trying, trying.text().encode("utf-8"))
    (layout.versions / TRYING_STARTED).unlink(missing_ok=True)
    (layout.versions / TRYING_FAILED).unlink(missing_ok=True)
    write_current(layout, new_version)
    try:
        _swap_outside(layout, package, inspection)
    except (OSError, zipfile.BadZipFile, manifests.PackageRejected) as exc:
        # 换不了启动脚本、使用说明不挡升级：旧的那两份照样能起新版本（布局没变），下一次升级再换。
        note(layout.home, f"启动脚本、使用说明没换成（照旧用现在的）：{exc}")
    note(layout.home, f"换到 {new_version}（旧版本 {old_version} 留着，书和设置备份在 {trying.backup}），重新启动")
    say(f"已经换到新版本 {new_version}，书和设置备份在 {trying.backup}，正在重新启动……")
    return RESTART


def _extract(package: Path, inspection: manifests.Inspection, incoming: Path) -> None:
    """把版本文件夹里的文件解到 ``incoming``：逐个写、逐个再核 sha256，权限位和符号链接照清单恢复（Python 自带的解压不管这两样）。"""
    _remove(incoming)
    incoming.mkdir(parents=True)
    root = incoming.resolve()
    with zipfile.ZipFile(package) as archive:
        for entry in inspection.manifest.files:
            destination = incoming / entry.path
            destination.parent.mkdir(parents=True, exist_ok=True)
            # 核包时已经拦过往外跳的路径和符号链接；这里再守一道：顺着已经解出来的链接走到外面去的，一个字都不写。
            if not destination.parent.resolve().is_relative_to(root):
                raise manifests.PackageRejected(f"{entry.path} 要写到版本文件夹外面去")
            data = archive.read(inspection.prefix + entry.path)
            if manifests.sha256_bytes(data) != entry.sha256:
                raise manifests.PackageRejected(f"{entry.path} 解出来和清单对不上")
            if entry.link is not None:
                if sys.platform == "win32":
                    raise manifests.PackageRejected(f"{entry.path} 是符号链接，Windows 的包里不该有")
                os.symlink(entry.link, destination)
                continue
            destination.write_bytes(data)
            if sys.platform != "win32":
                destination.chmod(entry.mode)
        for name in (manifests.MANIFEST_NAME, manifests.SIGNATURE_NAME):
            (incoming / name).write_bytes(archive.read(inspection.prefix + name))
    for entry in inspection.manifest.files:
        path = incoming / entry.path
        if entry.link is not None:
            if os.readlink(path) != entry.link:
                raise manifests.PackageRejected(f"{entry.path} 的符号链接没恢复对")
        elif manifests.sha256_file(path) != entry.sha256:
            raise manifests.PackageRejected(f"{entry.path} 写到磁盘上以后和清单对不上")


def _backup_data(data: Path, backup: Path, expected_count: int, expected_size: int) -> None:
    """整份复制 data（不带 tmp、logs、.running.json），复制完核文件数和大小。"""
    backup.parent.mkdir(parents=True, exist_ok=True)
    if data.is_dir():
        shutil.copytree(
            data, backup, symlinks=True,
            ignore=lambda folder, names: [name for name in names if Path(folder) == data and name in BACKUP_SKIP],
        )
    else:
        backup.mkdir(parents=True)
    count, size = _tree_stats(backup)
    if (count, size) != (expected_count, expected_size):
        raise OSError(f"备份里是 {count} 个文件、{size} 字节，data 里是 {expected_count} 个、{expected_size} 字节")


def _swap_outside(layout: Layout, package: Path, inspection: manifests.Inspection) -> None:
    """新包里的启动脚本、使用说明和现在的不一样就换掉；旧的两份留在 ``versions/trying-outside/``，回退时换回去。"""
    saved = layout.versions / TRYING_OUTSIDE
    _remove(saved)
    saved.mkdir(parents=True)
    with zipfile.ZipFile(package) as archive:
        for entry in inspection.manifest.outside:
            live = layout.home / entry.path
            data = archive.read(f"{manifests.TOP}/{entry.path}")
            if manifests.sha256_bytes(data) != entry.sha256:
                raise manifests.PackageRejected(f"{entry.path} 和清单对不上")
            if live.is_file() and manifests.sha256_file(live) == entry.sha256:
                continue
            if live.is_file():
                shutil.copy2(live, saved / entry.path)
            fresh = live.with_name(f".{live.name}.new")
            fresh.write_bytes(data)
            if sys.platform != "win32":
                fresh.chmod(entry.mode)
            replace_file(fresh, live)  # 换掉的是文件名指向的那一份：正在跑的启动脚本早把整段读进去了


# --------------------------------------------------------------------------- 试跑


def trial_run(layout: Layout, version_dir: Path, timeout: float = TRIAL_TIMEOUT) -> str | None:
    """用新版本的 Python 起一次服务（空的临时 data、不开浏览器），等它答话、页面打得开，再关掉。成了回 ``None``，没成回为什么。"""
    trial_home = layout.update / ".trial-home"
    _remove(trial_home)
    trial_home.mkdir(parents=True)
    log_path = trial_home / "trial.log"
    env = _clean_env()
    env["PYTHONNOUSERSITE"] = "1"
    env["PYTHONPATH"] = str(version_dir / "app")  # Mac 的自带 Python 靠它找到程序；Windows 的 ._pth 本来就指着 app，多给一份不碍事
    command = [
        str(version_python(version_dir)), "-m", "backend.launcher", "--home", str(trial_home), "--no-browser",
        "--web-dir", str(version_dir / "app" / "web"),
    ]
    options: dict[str, Any] = {}
    if sys.platform == "win32":
        options["creationflags"] = subprocess.CREATE_NEW_PROCESS_GROUP  # type: ignore[attr-defined]
    else:
        options["start_new_session"] = True
    try:
        with log_path.open("wb") as log:
            process = subprocess.Popen(
                command, cwd=trial_home, env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT, **options
            )
    except OSError as exc:
        _remove(trial_home)
        return f"新版本的 Python 起不来：{exc}"
    try:
        problem = _wait_trial(process, trial_home, timeout)
    finally:
        _stop_trial(process)
    if problem is not None:
        tail = log_path.read_text(encoding="utf-8", errors="replace").strip().splitlines()[-5:] if log_path.exists() else []
        if tail:
            problem = f"{problem}（它最后说：{' / '.join(tail)}）"
    _remove(trial_home)
    return problem


_LOCAL = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def _wait_trial(process: subprocess.Popen[bytes], trial_home: Path, timeout: float) -> str | None:
    running = trial_home / "data" / ".running.json"
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if process.poll() is not None:
            return f"还没答话就退出了（退出码 {process.returncode}）"
        try:
            record = json.loads(running.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            record = None
        url = record.get("url") if isinstance(record, dict) else None
        if isinstance(url, str):
            try:
                with _LOCAL.open(url, timeout=10) as response:
                    body = response.read(4096).decode("utf-8", errors="replace").lower()
                    if response.status == 200 and "<html" in body:
                        return None
                    return f"页面打不开（{response.status}）"
            except urllib.error.HTTPError as exc:
                return f"页面打不开（{exc.code}）"
            except (urllib.error.URLError, OSError):
                pass
        time.sleep(0.2)
    return f"{int(timeout)} 秒内没有答话"


def _stop_trial(process: subprocess.Popen[bytes]) -> None:
    if process.poll() is not None:
        return
    try:
        if sys.platform == "win32":
            process.send_signal(signal.CTRL_BREAK_EVENT)  # type: ignore[attr-defined]
        else:
            process.send_signal(signal.SIGTERM)
        process.wait(timeout=TRIAL_STOP_TIMEOUT)
    except (OSError, subprocess.TimeoutExpired):
        process.kill()
        process.wait(timeout=TRIAL_STOP_TIMEOUT)


# --------------------------------------------------------------------------- 第一次真启动以后


def confirm(home: Path, *, say: Say = _say_nothing, running: Path | None = None) -> None:
    """服务答话了：要是这是新版本第一次真启动，清掉「正在试」、记成升级成功、删掉用过的包，再删掉不用留的版本和备份。"""
    layout = Layout.of(home, running)
    if layout is None:
        return
    trying = read_trying(layout)
    if trying is None or trying.to_version != layout.version:
        return
    try:
        _clear_trying(layout)
        if trying.package:
            (layout.update / trying.package).unlink(missing_ok=True)
        note(layout.home, f"升级成功：{trying.from_version} → {trying.to_version}")
        write_result(layout.home, "upgraded", from_version=trying.from_version, to_version=trying.to_version, reason=None)
        say(f"已经升级到 {trying.to_version}（原来是 {trying.from_version}）")
        prune(layout)
    except Exception:
        LOG.exception("confirming the update failed")


def _committed(version_dir: Path) -> datetime | None:
    try:
        return manifests.parse((version_dir / manifests.MANIFEST_NAME).read_bytes()).committed_at
    except (OSError, manifests.ManifestError):
        return None


def prune(layout: Layout) -> None:
    """``versions/`` 里除了现在用的，再留最近一个；``backups/`` 里 ``data-*`` 留最近两份。"""
    others = [
        path for path in layout.versions.iterdir()
        if path.is_dir() and not path.name.startswith(".") and path.name != TRYING_OUTSIDE and path.resolve() != layout.running
    ] if layout.versions.is_dir() else []
    epoch = datetime.min.replace(tzinfo=UTC)
    others.sort(key=lambda path: (_committed(path) or epoch, path.name), reverse=True)
    for stale in others[KEEP_OTHER_VERSIONS:]:
        _remove(stale)
        note(layout.home, f"删掉更早的版本 {stale.name}")
    backups = sorted(
        (path for path in layout.backups.glob("data-*") if path.is_dir()), key=lambda path: path.stat().st_mtime, reverse=True
    ) if layout.backups.is_dir() else []
    for stale in backups[KEEP_BACKUPS:]:
        _remove(stale)
        note(layout.home, f"删掉更早的备份 {stale.name}")


# --------------------------------------------------------------------------- 回退（旧版本做）


def rollback(home: Path, *, say: Say = _say_nothing, running: Path | None = None) -> int:
    """小启动脚本发现新版本没起来（或者上一次试到一半被打断），用旧版本带 ``--rollback`` 起的这一次：current 改回旧版本、data 用备份放回去
    （原来那份改名留在 backups/）、启动脚本和使用说明换回旧的、包挪进 ``没用上/``、记下来，然后回 ``RESTART``。"""
    layout = Layout.of(home, running)
    if layout is None:
        return 1
    try:
        return _rollback(layout, say)
    except Exception as exc:
        LOG.exception("rollback failed")
        note(layout.home, f"退回旧版本没做完：{type(exc).__name__}: {exc}")
        say(f"退回旧版本没做完：{exc}。下次启动会再试一次；日志在 data/logs/{LOG_FILE}")
        return 1


def _rollback(layout: Layout, say: Say) -> int:
    trying = read_trying(layout)
    if trying is None:
        return RESTART  # 已经收拾过了：照常再起一次
    try:
        failed = (layout.versions / TRYING_FAILED).read_text(encoding="utf-8").strip()
    except OSError:
        failed = ""
    reason = (
        f"新版本 {trying.to_version} 起不来：{failed}" if failed
        else f"新版本 {trying.to_version} 没有起来（起来之前就退出了，或者试的时候被关掉、断电）"
    )
    write_current(layout, trying.from_version if trying.from_version else layout.version)
    restored = _restore_data(layout, trying)
    saved = layout.versions / TRYING_OUTSIDE
    if saved.is_dir():
        for kept in saved.iterdir():
            (_replace_dir if kept.is_dir() else replace_file)(kept, layout.home / kept.name)
    if trying.to_version and trying.to_version != layout.version:
        _remove(layout.versions / trying.to_version)
    if trying.package:
        _move_unused(layout, layout.update / trying.package, f"升级没成功，已经回到 {trying.from_version}：{reason}")
    _clear_trying(layout)
    note(layout.home, f"升级没成功，回到 {trying.from_version}：{reason}；{restored}")
    write_result(layout.home, "rolled_back", from_version=trying.from_version, to_version=trying.to_version, reason=reason)
    say(f"这次升级没成功，已经回到 {trying.from_version}：{reason}")
    return RESTART


RENAME_ATTEMPTS = 10


def _replace_dir(source: Path, target: Path) -> None:
    """改名挪一个文件夹。Windows 上里面有文件被别人开着（杀毒软件、索引刚扫到）就不让改名：等一会儿再试，最多十秒。"""
    for attempt in range(RENAME_ATTEMPTS):
        try:
            os.replace(source, target)
            return
        except PermissionError:
            if attempt == RENAME_ATTEMPTS - 1:
                raise
            time.sleep(1.0)


def _restore_data(layout: Layout, trying: Trying) -> str:
    """data 用升级前那一份放回去：先整份复制成 ``data.restoring``，再把现在的 data 改名挪进 backups/（不删），最后改名换上。"""
    backup = layout.home / trying.backup if trying.backup else None
    if backup is None or not backup.is_dir():
        return "没有找到升级前的备份，书和设置没动"
    staging = layout.home / "data.restoring"
    _remove(staging)
    shutil.copytree(backup, staging, symlinks=True)
    kept = layout.backups / f"failed-data-{trying.to_version}-{_stamp()}"
    if layout.data.exists():
        kept.parent.mkdir(parents=True, exist_ok=True)
        _replace_dir(layout.data, kept)
        logs = kept / "logs"
        if logs.is_dir():
            shutil.copytree(logs, staging / "logs", dirs_exist_ok=True)  # 日志接着记，不跟着回退
    _replace_dir(staging, layout.data)
    return f"书和设置换回了升级前的那一份（{trying.backup}），试新版本时的那一份留在 {kept.relative_to(layout.home).as_posix()}"
