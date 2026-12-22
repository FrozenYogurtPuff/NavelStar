"""自动备份到作者指定的另一个文件夹（EXP-BATCH46 第 1 条，单子 order-be-auto-backup；作者 12-08「按照你说的来吧」；BACKUP2 改成按内容比对）。

为什么要有：历史版本在书自己的文件夹里（`history._history_dir`），升级前的整份复制在运行文件夹的 `backups/`（`updater._backup_data`），
协作对话不进历史版本——作品文件夹被误删、盘坏了，书、历史、对话一起没。这里把每本书定期放到作者指定的另一个地方。

- **放到哪儿**：设置「作品文件夹」那一页的「备份文件夹」（`settings.backup_root`，这台电脑的全局设置 `backupRoot`，同作品文件夹那一格
  一处；不进书、不进作品包、不进导出）。空着就不备份。**不替作者建这个文件夹**（同作品文件夹的口径），不在就照实说「找不到」；里面每本书
  一个子文件夹是这里建的。
- **什么时候**（BACKUP2，作者 12-22「全部修改。」）：~~写入那一刻看一眼、离上一份满一小时才备~~——写 55 分钟收工，备份停在第一句；采纳提议、
  `/mcp` 的写入不经过那一处，一笔都不触发。现在**看内容有没有变，不看是哪条路写的**：`Watcher` 每 `TICK_SECONDS` 看一眼开着的那本书
  （和经 `?package=` 写过的书）的指纹（`fingerprint`：书和协作对话的全部内容，调试记录那几张除外），和最新那份备份记下的
  指纹（zip 的注释，`_note`）比。对不上就是「有没备到的」，这时：
  - 一直在写：离上一份满 `INTERVAL_SECONDS`（一小时）再备一份；
  - 停笔：最后一次改动过去 `IDLE_SECONDS`（10 分钟）没再动，补一份，不等满一小时；
  - 换书：换下来的那本补一份（下一次看的时候）；关程序：`flush`，有等待上限 `EXIT_WAIT_SECONDS`，备不完不挡程序关；
  - 打开书：上一次没备到就断了的（崩溃、断电），第一次看就补（不知道它是什么时候改的，当它早就停笔了）；
  - 从来没备过的书：第一次看就备。
  「最后一次改动」是看见指纹变了的那一刻（最多晚 `TICK_SECONDS`）；经 `app.history_write_guard` 的写入当场记一下（`Watcher.touch`）。
  没有改动就什么都不做：不读备份文件夹以外的东西、不出新文件、不改旧文件的修改时间。
- **不挡写入**：看指纹、打包都在后台线程里；指纹按文件大小和修改时间记着（`_digest`），没动过的库不重算。同一本书同一时间只跑一份
  （`_book_lock`）。备不成只记一行日志，过 `RETRY_SECONDS` 再试。
  「立即备份」（`POST /backups/run` → `backup_now`）不看间隔、不看有没有改动，书架上每一本都备一次。
- **备成什么**：一本书一个 zip，就是「导出作品包」（`package_transfer.export_package`，`BACKUP_CHOICE`），能被「导入作品包」原样导回去：
  书（work.sqlite3）、协作对话（collab.sqlite3，连同删掉还能拿回的那些）、整理器的索引。**不带历史版本**（备份自己就是一串按日期的版本）、
  **不带模型设置和密钥**（这个文件夹多半在网盘里）。调试页那几张记录表导出一律清空（`DEBUG_RECORD_TABLES`），备份也一样。
  zip 的注释（`_note`）里记备的时候的指纹——「上次备到哪儿」就记在备份自己身上，**不写进书**。
- **文件名**：`<子文件夹名>/<子文件夹名>-<年月日>.zip`。「年月日」按这台机器的本地日历（`history.LOCAL_ZONE`，同「当天第一次改动前」）。
  同一天的反复覆盖；先写 `<文件名>.tmp` 再换名（`settings._replace_retrying`：Windows 上杀毒、网盘占着那一下会失败），网盘不会同步到半个文件。
- **保留**（`prune`）：最近 7 天每天一份；更早的按本地日历的周（周一到周日）每周留最新那一份，留最近 8 周；更老的删。**只删认得的文件名**
  （`<子文件夹名>-<8 位数字>.zip`，和换名前没写完的 `….zip.tmp`），文件夹里别的东西一律不碰。
- **上次备份时间**：从子文件夹里最新一份 zip 的修改时间推出来（写完时把修改时间设成备份那一刻）。**晚于现在的不拿来算间隔**（时钟快过一次，
  ~~一直停到那一天~~），那几份文件不删。记它、读它都不碰书：不打「当天第一次改动前」的存档点、不走 `after_write`、不动 `work.sqlite3` 的 mtime。
- **测试**：`clock` 换成拨过的钟，`Watcher.tick` 直接调（不真等 30 秒），`wait_idle` 等后台那一份备完、`forget` 清掉内存里记着的东西。
  pytest / e2e 起的后端默认不设备份文件夹。
"""
from __future__ import annotations

import errno
import hashlib
import json
import logging
import os
import re
import shutil
import sqlite3
import threading
import time
import zipfile
from collections.abc import Callable, Iterable
from contextlib import closing, suppress
from dataclasses import dataclass, field
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any
from urllib.parse import quote

from .package_transfer import DEBUG_RECORD_TABLES, ExportChoice, export_package
from .storage import DB_FILENAME, PACKAGE_SUFFIX, PackageError

_LOG = logging.getLogger(__name__)

TICK_SECONDS = 30.0
"""后台多久看一眼（`Watcher.run`）。「停笔 10 分钟」最多晚这么久才认出来。"""
IDLE_SECONDS = 600.0
"""最后一次改动过去多久没再动，就补一份（不等满一小时）。"""
INTERVAL_SECONDS = 3600.0
"""一直在写：离上一份满多久再备一份。"""
RETRY_SECONDS = 60.0
"""备不成以后多久再试（盘没插的时候不至于每看一眼就打一次包）。"""
EXIT_WAIT_SECONDS = 8.0
"""关程序时最多等补备份多久（`Watcher.finish_flush`）。12-22 量过（作者四本书的副本，这台 Mac，负载 8–10）：最大那本（两个库共 26 MB）
打一份包 0.73 秒、zip 8 MB，其余 0.01–0.35 秒；留十倍余量。便携版启动器停服务最多等 15 秒（`launcher.Service.stop`），这 8 秒在它里面；
Windows 关控制台窗口系统只给约 5 秒——那一条路上补不完的（进程被系统结束），下次打开书时补（见模块说明）。"""
RACY_NANOSECONDS = 2_000_000_000
"""修改时间离「现在」这么近的库，指纹不记（`_digest`）：同一个时间刻度里又写了一笔、大小也没变，按修改时间认不出来（exFAT 10 ms、FAT 2 秒）。"""
DAILY_DAYS = 7
WEEKLY_WEEKS = 8
BACKUP_CHOICE = ExportChoice(collab=True, deleted_collab=True, history=False, index=True, model_settings=False)
COLLAB_FILENAME = "collab.sqlite3"
NOTE_FORMAT = "navelstar-backup"
clock = time.time

# 指纹里不算的表：调试页那几张（备份里本来就清空，`DEBUG_RECORD_TABLES`）。
_UNHASHED = {COLLAB_FILENAME: frozenset(DEBUG_RECORD_TABLES)}

_LOCK = threading.Lock()
_PENDING: dict[str, threading.Thread] = {}
"""后台正在跑的那一份（按书）。整个进程一份：同一本书同一时间只跑一份。"""
_BOOK_LOCKS: dict[str, threading.Lock] = {}
_RETRY_AT: dict[str, float] = {}
"""备不成的书，最早什么时候再试（`clock` 的秒）。"""
_DIGESTS: dict[str, tuple[tuple[Any, ...], str]] = {}
_NOTES: dict[str, tuple[tuple[int, int], dict[str, Any] | None]] = {}


class BackupRefused(Exception):
    """「立即备份」做不了：没设备份文件夹 / 备份文件夹找不到。`detail` 是给作者看的那一句。"""

    def __init__(self, code: str, detail: str) -> None:
        super().__init__(code)
        self.code = code
        self.detail = detail


@dataclass(frozen=True)
class BookBackup:
    """「立即备份」里一本书的结果。`reason`：没备成时给作者看的那一句（不带书里的字）。"""

    name: str
    title: str
    ok: bool
    reason: str | None


def _key(package: str | Path) -> str:
    return str(Path(package).expanduser().resolve())


def stem_of(package: str | Path) -> str:
    """备份用的名字：作品文件夹里那本书的文件夹名去掉 `.navelstar`。"""
    return Path(package).expanduser().resolve().name.removesuffix(PACKAGE_SUFFIX)


def _local_day(moment: float) -> date:
    from . import history

    return datetime.fromtimestamp(moment, UTC).astimezone(history.LOCAL_ZONE).date()


def _iso(moment: float) -> str:
    return datetime.fromtimestamp(moment, UTC).isoformat(timespec="seconds").replace("+00:00", "Z")


# —— 指纹：书和协作对话现在是什么样 ——


def _signature(path: Path) -> tuple[Any, ...] | None:
    """库文件（连同 `-wal`）的大小和修改时间；库不在是 ``None``。`-shm` 读也会动，不算。"""
    parts: list[Any] = []
    for one in (path, path.with_name(path.name + "-wal")):
        try:
            stat = one.stat()
        except FileNotFoundError:
            if one == path:
                return None
            parts.append(None)
            continue
        # 空的 `-wal`（只读着打开一下 SQLite 就会建出来、修改时间是那一刻）里什么都没有：当它不在。
        parts.append((stat.st_size, stat.st_mtime_ns) if one == path or stat.st_size else None)
    return tuple(parts)


def _open_for_reading(path: Path) -> sqlite3.Connection:
    """只读着打开一个库。WAL 的库没有 `-shm` 时只读打不开，退回普通连接（同导出 `_vacuum_into`），只读不写。"""
    if not path.is_file():
        raise sqlite3.OperationalError("unable to open database file")  # 普通连接会替它建一个空库：不许
    conn = sqlite3.connect(f"file:{quote(str(path), safe='/')}?mode=ro", uri=True)
    try:
        conn.execute("SELECT 1 FROM sqlite_master LIMIT 1").fetchall()
        return conn
    except sqlite3.OperationalError:
        conn.close()
        return sqlite3.connect(path)


def _compute_digest(path: Path, skip: frozenset[str]) -> str:
    hasher = hashlib.blake2b(digest_size=20)
    with closing(_open_for_reading(path)) as conn:
        conn.execute("BEGIN")
        try:
            tables = [str(row[0]) for row in conn.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
            )]
            for table in tables:
                if table in skip:
                    continue
                # 表名跟着每一行进摘要、不单独进：空表和没有这张表一样（协作库头一次被读到时才建出一串空表，那不是改动）。
                label = b"\x00" + table.encode("utf-8") + b"\x00"
                for row in conn.execute(f'SELECT * FROM "{table}"'):
                    hasher.update(label)
                    hasher.update(repr(row).encode("utf-8"))
        finally:
            conn.rollback()
    return hasher.hexdigest()


_EMPTY_DIGEST = hashlib.blake2b(digest_size=20).hexdigest()


def _digest(path: Path, skip: frozenset[str]) -> str:
    """一个库全部内容的摘要（`skip` 那几张表除外）。文件大小、修改时间都没变就用上次算的；刚写过的（`RACY_NANOSECONDS`）不记。"""
    if not path.is_file():
        return _EMPTY_DIGEST  # 同一张表都没有、只有空表的库：协作库头一次被读到才建出来，不算改动
    started = time.time_ns()
    before = _signature(path)
    cached = _DIGESTS.get(str(path))
    if before is not None and cached is not None and cached[0] == before:
        return cached[1]
    digest = _compute_digest(path, skip)
    after = _signature(path)
    recent = before is None or any(part is not None and part[1] >= started - RACY_NANOSECONDS for part in before)
    if after == before and not recent and before is not None:
        _DIGESTS[str(path)] = (before, digest)
    else:
        _DIGESTS.pop(str(path), None)
    return digest


def fingerprint(package: str | Path) -> str:
    """书（work.sqlite3）和协作对话（collab.sqlite3）现在的内容摘要。只读，不碰书。"""
    root = Path(package).expanduser().resolve()
    if not (root / DB_FILENAME).is_file():
        raise PackageError("no readable package database")
    parts = [f"{name}:{_digest(root / name, _UNHASHED.get(name, frozenset()))}" for name in (DB_FILENAME, COLLAB_FILENAME)]
    return hashlib.blake2b("|".join(parts).encode("utf-8"), digest_size=20).hexdigest()


# —— 备份文件夹里有什么 ——


def _pattern(stem: str) -> re.Pattern[str]:
    return re.compile(rf"{re.escape(stem)}-(\d{{8}})\.zip")


def _dated(folder: Path, stem: str | None = None) -> list[tuple[date, Path]]:
    """子文件夹里认得的那几份（按文件名上的日子），新的在前。文件名的前半截就是子文件夹的名字。文件夹不在就是空的。"""
    if not folder.is_dir():
        return []
    pattern = _pattern(stem if stem is not None else folder.name)
    found: list[tuple[date, Path]] = []
    for entry in folder.iterdir():
        match = pattern.fullmatch(entry.name)
        if match is None or not entry.is_file():
            continue
        digits = match.group(1)
        try:
            day = date(int(digits[:4]), int(digits[4:6]), int(digits[6:]))
        except ValueError:
            continue
        found.append((day, entry))
    return sorted(found, key=lambda one: (one[0], one[1].name), reverse=True)


def _note(path: Path) -> dict[str, Any] | None:
    """一份备份的注释（`_write_backup` 写的指纹）；升级前备的、读不出来的是 ``None``。按大小和修改时间记着。"""
    try:
        stat = path.stat()
    except OSError:
        return None
    marker = (stat.st_size, stat.st_mtime_ns)
    cached = _NOTES.get(str(path))
    if cached is not None and cached[0] == marker:
        return cached[1]
    note: dict[str, Any] | None = None
    try:
        with zipfile.ZipFile(path) as archive:
            raw = json.loads(archive.comment.decode("utf-8")) if archive.comment else None
        if isinstance(raw, dict) and raw.get("format") == NOTE_FORMAT:
            note = raw
    except (OSError, zipfile.BadZipFile, UnicodeDecodeError, json.JSONDecodeError):
        note = None
    _NOTES[str(path)] = (marker, note)
    return note


@dataclass(frozen=True)
class _Latest:
    """一本书在它子文件夹里最新的那一份：修改时间（晚于现在的不算，都晚于现在是 ``None``）、记下的指纹（升级前备的是 ``None``）。"""

    at: float | None
    shown_at: float
    fingerprint: str | None


def _latest(folder: Path, now: float) -> _Latest | None:
    dated = _dated(folder)
    if not dated:
        return None
    stamped: list[tuple[float, Path]] = []
    for _, path in dated:
        with suppress(OSError):
            stamped.append((path.stat().st_mtime, path))
    if not stamped:
        return None
    current = [one for one in stamped if one[0] <= now]
    chosen = max(current) if current else max(stamped)
    note = _note(chosen[1])
    return _Latest(
        at=chosen[0] if current else None,
        shown_at=chosen[0],
        fingerprint=str(note["fingerprint"]) if note is not None and isinstance(note.get("fingerprint"), str) else None,
    )


def _folder_for(root: Path, package: str | Path, *, claim: bool, today: date | None = None) -> Path | None:
    """这本书的备份放在哪个子文件夹：`<包名>`。"""
    del claim, today
    return root / stem_of(package)


def last_backup_at(root: Path, package: str | Path) -> float | None:
    """这本书上一份备份是什么时候（它子文件夹里最新一份 zip 的修改时间，晚于现在的不算），没有就是 ``None``。"""
    folder = _folder_for(root, package, claim=False)
    latest = _latest(folder, clock()) if folder is not None else None
    return latest.at if latest is not None else None


def backup_status(package: str | Path, root: Path | None = None, *, root_exists: bool | None = None) -> dict[str, Any]:
    """书架上那一行要的（`GET /packages` 的 `details[].backup`）：

    - ``off``：没设备份文件夹（书架上不画这一行）；
    - ``missing``：设了但找不到（盘没插、路径没了）；
    - ``never``：还没备份过；
    - ``done``：``at`` 是上一份的时间（UTC，`Z` 结尾）。

    只看备份文件夹，不碰书。``root`` / ``root_exists`` 给书单那一圈用：一次读设置、看一次文件夹。
    """
    if root is None:
        from .settings import backup_root

        root = backup_root()
        if root is None:
            return {"state": "off", "at": None}
    if root_exists is None:
        root_exists = root.is_dir()
    if not root_exists:
        return {"state": "missing", "at": None}
    try:
        folder = _folder_for(root, package, claim=False)
        latest = _latest(folder, clock()) if folder is not None else None
    except OSError:
        return {"state": "missing", "at": None}
    if latest is None:
        return {"state": "never", "at": None}
    return {"state": "done", "at": _iso(latest.shown_at)}


def prune(folder: Path, stem: str, today: date) -> list[str]:
    """按保留那几档删（见模块说明），回删掉的文件名。只删认得的文件名。"""
    keep: set[Path] = set()
    weeks: list[tuple[int, int]] = []
    dated = _dated(folder, stem)
    for day, path in dated:
        if (today - day).days < DAILY_DAYS:
            keep.add(path)
            continue
        iso = day.isocalendar()
        week = (iso[0], iso[1])
        if week in weeks:
            continue
        weeks.append(week)
        if len(weeks) <= WEEKLY_WEEKS:
            keep.add(path)
    removed: list[str] = []
    for _, path in dated:
        if path not in keep:
            path.unlink(missing_ok=True)
            removed.append(path.name)
    # 上一次没写完就断了（进程被杀、盘满了）留下的半个：只有拿着这本书的锁时才会调到这里，这时候不会有别的在写。
    leftover = re.compile(rf"{re.escape(stem)}-\d{{8}}\.zip\.tmp")
    if folder.is_dir():
        for entry in folder.iterdir():
            if leftover.fullmatch(entry.name) and entry.is_file():
                entry.unlink(missing_ok=True)
                removed.append(entry.name)
    return removed


# —— 备一份 ——


def _book_lock(package: str | Path) -> threading.Lock:
    key = _key(package)
    with _LOCK:
        lock = _BOOK_LOCKS.get(key)
        if lock is None:
            lock = _BOOK_LOCKS[key] = threading.Lock()
        return lock


def _write_backup(package: str | Path, root: Path) -> Path:
    """备一份（调用方拿着这本书的锁）。先记下指纹、挑好子文件夹，再导出到临时文件、拷成 `.tmp`、写注释、落盘、改修改时间、换名，最后按保留那几档删。

    指纹在导出**之前**记：导出那一下作者又写了一笔，备份里可能已经有它，注释里记的还是之前的——下一次看会再备一份，宁可多备、不会漏。
    落盘用读写方式打开（Windows 上只读句柄 `os.fsync` 会报错）。
    """
    from .settings import _replace_retrying

    key = _key(package)
    noted = fingerprint(key)
    now = clock()
    day = _local_day(now)
    folder = _folder_for(root, key, claim=True, today=day)
    assert folder is not None
    stem = folder.name
    folder.mkdir(exist_ok=True)
    final = folder / f"{stem}-{day:%Y%m%d}.zip"
    partial = folder / f"{final.name}.tmp"
    artifact = export_package(key, BACKUP_CHOICE)
    try:
        shutil.copyfile(artifact, partial)
        note = {"format": NOTE_FORMAT, "version": 1, "fingerprint": noted}
        with zipfile.ZipFile(partial, "a") as archive:
            archive.comment = json.dumps(note, ensure_ascii=False).encode("utf-8")
        with open(partial, "r+b") as handle:
            os.fsync(handle.fileno())
        os.utime(partial, (now, now))
        _replace_retrying(partial, final)
    finally:
        artifact.unlink(missing_ok=True)
        partial.unlink(missing_ok=True)
    prune(folder, stem, day)
    with _LOCK:
        _RETRY_AT.pop(key, None)
    return final


def _reason(error: BaseException) -> str:
    """一本没备成的原因，给作者看（常见软件的说法；不带书里的字）。"""
    if isinstance(error, PackageError):
        return "这本书打不开。"
    if isinstance(error, PermissionError):
        return "没有写入备份文件夹的权限。"
    if isinstance(error, OSError) and error.errno == errno.ENOSPC:
        return "备份文件夹所在的磁盘空间不足。"
    if isinstance(error, OSError):
        return "写入备份文件夹失败。"
    return "读取这本书时出错。"


_FAILURES = (OSError, sqlite3.Error, PackageError, ValueError, zipfile.BadZipFile)


def _record_failure(key: str, error: BaseException) -> None:
    with _LOCK:
        _RETRY_AT[key] = clock() + RETRY_SECONDS


def _background(key: str, root: Path, done: Callable[[], None] | None = None) -> None:
    try:
        lock = _book_lock(key)
        # 「立即备份」正在备这一本：不等它，下一次看再说（那时候它已经备完，指纹对得上就不再备）。
        if not lock.acquire(blocking=False):
            return
        try:
            if not root.is_dir():
                _LOG.warning("backup skipped for package=%s reason=backup_root_missing", Path(key).name)
                return
            _write_backup(key, root)
        finally:
            lock.release()
    except _FAILURES as error:
        _LOG.warning("backup skipped for package=%s reason=%s", Path(key).name, type(error).__name__)
        _record_failure(key, error)
    finally:
        with _LOCK:
            _PENDING.pop(key, None)
        if done is not None:
            done()


def _start(key: str, root: Path, done: Callable[[], None] | None = None) -> bool:
    with _LOCK:
        if key in _PENDING:
            return False
        worker = threading.Thread(target=_background, args=(key, root, done), daemon=True, name=f"backup-{Path(key).name}")
        _PENDING[key] = worker
    worker.start()
    return True


# —— 什么时候备：看着开着的那本书 ——


@dataclass
class _Watch:
    package: Path
    seen: str | None = None
    changed_at: float = float("-inf")
    leaving: bool = False


@dataclass
class Watcher:
    """一个 app 一个（`app.state.backups`）：看着开着的那本书（和经 `?package=` 写过的书），该备了就在后台备（见模块说明）。

    `tick` 一次看一眼（生产里 `run` 每 `TICK_SECONDS` 调一次，测试里直接调）；`touch` 是一笔写入经过 `history_write_guard` 时记一下；
    `start_flush` / `finish_flush` 是关程序那一下。"""

    _watches: dict[str, _Watch] = field(default_factory=dict)
    _current: str | None = None
    _lock: threading.Lock = field(default_factory=threading.Lock)
    _flush: threading.Thread | None = None

    def touch(self, package: str | Path) -> None:
        key = _key(package)
        with self._lock:
            watch = self._watches.setdefault(key, _Watch(Path(key)))
            watch.changed_at = clock()
            watch.leaving = key != self._current and self._current is not None and watch.leaving

    def watched(self) -> list[str]:
        with self._lock:
            return sorted(self._watches)

    def _follow(self, current: str | Path | None) -> list[_Watch]:
        key = _key(current) if current is not None else None
        with self._lock:
            if key != self._current:
                # 换书：换下来的那本有没备到的就补（`leaving`），不等停笔、不等满一小时。
                if self._current is not None and self._current in self._watches:
                    self._watches[self._current].leaving = True
                self._current = key
            if key is not None:
                watch = self._watches.setdefault(key, _Watch(Path(key)))
                watch.leaving = False
            return list(self._watches.values())

    def tick(self, current: str | Path | None) -> None:
        """看一眼（`current` 是开着的那本，`app.state.default_package`）。备份文件夹在这一刻读定、交给后台线程。"""
        from .settings import backup_root

        watches = self._follow(current)
        try:
            root = backup_root()
        except (OSError, ValueError):
            root = None
        if root is None:
            return
        for watch in watches:
            self._look(watch, root)

    def _look(self, watch: _Watch, root: Path, *, now: float | None = None) -> None:
        key = _key(watch.package)
        with _LOCK:
            if key in _PENDING:
                return
        now = clock() if now is None else now
        try:
            current = fingerprint(key)
        except PackageError:
            with self._lock:
                self._watches.pop(key, None)  # 书没了（删了、挪了）：不再看它
            return
        except (OSError, sqlite3.Error) as error:
            _LOG.warning("backup look skipped for package=%s reason=%s", Path(key).name, type(error).__name__)
            return
        if watch.seen is not None and current != watch.seen:
            watch.changed_at = now
        watch.seen = current
        if not root.is_dir() or now < _RETRY_AT.get(key, float("-inf")):
            return
        try:
            folder = _folder_for(root, key, claim=False)
            latest = _latest(folder, now) if folder is not None else None
        except OSError:
            return
        if latest is not None and latest.fingerprint == current:
            if watch.leaving:
                with self._lock:
                    self._watches.pop(key, None)
            return
        due = (
            watch.leaving
            or latest is None
            or latest.at is None
            or now - watch.changed_at >= IDLE_SECONDS
            or now - latest.at >= INTERVAL_SECONDS
        )
        if due:
            _start(key, root)

    async def run(self, current: Callable[[], str | Path | None]) -> None:
        """跟着 lifespan 起停：一起来就看一眼（打开书时补上次没备到的），之后每 `TICK_SECONDS` 看一眼。看在线程里，不占事件循环。"""
        import asyncio

        while True:
            try:
                await asyncio.to_thread(self.tick, current())
            except Exception:  # noqa: BLE001 — 看一眼出错不能让它停下：下一次接着看
                _LOG.exception("backup watcher tick failed")
            await asyncio.sleep(TICK_SECONDS)

    def start_flush(self) -> None:
        """关程序那一下（uvicorn 要退出了，`events.on_server_exit`）：后台补备份，有没备到的每一本都补。只起一次。"""
        from .settings import backup_root

        with self._lock:
            if self._flush is not None:
                return
            for watch in self._watches.values():
                watch.leaving = True
            watches = list(self._watches.values())
            try:
                root = backup_root()
            except (OSError, ValueError):
                root = None
            self._flush = threading.Thread(target=self._flush_all, args=(watches, root), daemon=True, name="backup-flush")
            thread = self._flush
        thread.start()

    def _flush_all(self, watches: list[_Watch], root: Path | None) -> None:
        if root is None or not root.is_dir():
            return
        deadline = time.monotonic() + EXIT_WAIT_SECONDS
        for watch in watches:
            key = _key(watch.package)
            lock = _book_lock(key)
            if not lock.acquire(timeout=max(0.0, deadline - time.monotonic())):
                continue
            try:
                try:
                    current = fingerprint(key)
                    folder = _folder_for(root, key, claim=False)
                    latest = _latest(folder, clock()) if folder is not None else None
                    if latest is not None and latest.fingerprint == current:
                        continue
                    _write_backup(key, root)
                except _FAILURES as error:
                    _LOG.warning("backup on exit skipped for package=%s reason=%s", Path(key).name, type(error).__name__)
                    _record_failure(key, error)
            finally:
                lock.release()

    def finish_flush(self, timeout: float = EXIT_WAIT_SECONDS) -> bool:
        """lifespan 收尾时调：没起过就现在起，最多等 `timeout` 秒。交回备完了没有；没备完不挡程序关，下次打开书时补。"""
        self.start_flush()
        with self._lock:
            thread = self._flush
        if thread is None:
            return True
        thread.join(timeout)
        return not thread.is_alive()


# —— 立即备份 ——


def checked_root() -> Path:
    """「立即备份」要的备份文件夹；没设、找不到就拒（`BackupRefused`）。"""
    from .settings import backup_root

    root = backup_root()
    if root is None:
        raise BackupRefused("backup_root_unset", "还没有设置备份文件夹。")
    resolved = root.resolve()
    if not resolved.is_dir():
        raise BackupRefused("backup_root_missing", f"备份文件夹 {resolved} 找不到。请确认磁盘已连接、路径没有变，或者换一个文件夹。")
    return resolved


def backup_now(package: str | Path, root: Path) -> Path:
    """不看间隔、不看有没有改动，马上备一份（后台正在备这一本就等它备完再备）。没备成过 `RETRY_SECONDS` 后台再试。"""
    key = _key(package)
    with _book_lock(key):
        try:
            return _write_backup(key, root)
        except _FAILURES as error:
            _record_failure(key, error)
            raise


def backup_books(books: list[tuple[str, str, Path]], root: Path) -> list[BookBackup]:
    """书架上每一本各备一次（``(包名, 书名, 路径)``），一本没备成不耽误下一本。"""
    results: list[BookBackup] = []
    for name, title, path in books:
        try:
            backup_now(path, root)
        except _FAILURES as error:
            _LOG.warning("backup now failed for package=%s reason=%s", name, type(error).__name__)
            results.append(BookBackup(name, title, False, _reason(error)))
        else:
            results.append(BookBackup(name, title, True, None))
    return results


def wait_idle(timeout: float = 30.0) -> bool:
    """等后台那几个备完（测试用）。"""
    deadline = time.monotonic() + timeout
    while True:
        with _LOCK:
            workers = list(_PENDING.values())
        if not workers:
            return True
        if time.monotonic() >= deadline:
            return False
        workers[0].join(timeout=0.05)


def forget(packages: Iterable[str | Path] = ()) -> None:
    """清掉内存里记着的（换了备份文件夹：新文件夹里是什么样，下一次看就照它；测试之间不串）。"""
    del packages
    with _LOCK:
        _RETRY_AT.clear()
        _NOTES.clear()
        _DIGESTS.clear()
