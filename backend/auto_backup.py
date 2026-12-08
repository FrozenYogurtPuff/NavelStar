"""自动备份到作者指定的另一个文件夹（EXP-BATCH46 第 1 条，单子 order-be-auto-backup；作者 12-08「按照你说的来吧」）。

为什么要有：历史版本在书自己的文件夹里（`history._history_dir`），升级前的整份复制在运行文件夹的 `backups/`（`updater._backup_data`），
协作对话不进历史版本——作品文件夹被误删、盘坏了，书、历史、对话一起没。这里把每本书定期放到作者指定的另一个地方。

- **放到哪儿**：设置「作品文件夹」那一页的「备份文件夹」（`settings.backup_root`，这台电脑的全局设置 `backupRoot`，同作品文件夹那一格
  一处；不进书、不进作品包、不进导出）。空着就不备份。**不替作者建这个文件夹**（同作品文件夹的口径），不在就照实说「找不到」；里面每本书
  一个子文件夹是这里建的。
- **什么时候**：挂在「每小时自动保存」同一处（`app.history_write_guard` 里 `autosave.after_write` 旁边）。这本书有写入、离它上一份备份过了
  一小时（`INTERVAL_SECONDS`），就在后台线程里备一份；**不挡那一笔写入**：`after_write` 只看内存里的两张表，读设置、看文件夹、打包都在
  线程里，线程先等那一笔写完（`AFTER_WRITE_SECONDS`）。备不成只记一行日志，过 `RETRY_SECONDS` 以后的下一笔写入再试（不是每一笔都试：
  盘没插的时候不至于每敲一下就起一个线程、记一行）。同一本书同一时间只跑一份（`_book_lock`）。
  「立即备份」（`POST /backups/run` → `backup_now`）不看间隔、不看有没有写入，书架上每一本都备一次。
- **备成什么**：一本书一个 zip，就是「导出作品包」（`package_transfer.export_package`，`BACKUP_CHOICE`），能被「导入作品包」原样导回去：
  书（work.sqlite3）、协作对话（collab.sqlite3，连同删掉还能拿回的那些）、整理器的索引。**不带历史版本**（备份自己就是一串按日期的版本）、
  **不带模型设置和密钥**（这个文件夹多半在网盘里）。调试页那几张记录表导出一律清空（`DEBUG_RECORD_TABLES`），备份也一样。
- **文件名**：`<包名>/<包名>-<年月日>.zip`。包名是作品文件夹里那本书的文件夹名去掉 `.navelstar`（同一个作品文件夹里不会重名）；书名可以
  改、可以和别的书重名，不拿它当文件名——书架上看到的书名和包名不一样时，备份照旧在包名那个子文件夹里。「年月日」按这台机器的本地日历
  （`history.LOCAL_ZONE`，同「当天第一次改动前」）。同一天的反复覆盖；先写 `<文件名>.tmp` 再换名，网盘不会同步到半个文件。
- **保留**（`prune`）：最近 7 天每天一份；更早的按本地日历的周（周一到周日）每周留最新那一份，留最近 8 周；更老的删。**只删认得的文件名**
  （`<包名>-<8 位数字>.zip`，和换名前没写完的 `….zip.tmp`），文件夹里别的东西一律不碰。
- **上次备份时间**：不另记，从备份文件夹里这本书最新一份 zip 的修改时间推出来（`backup_status`；写完时把修改时间设成备份那一刻）。
  所以记它、读它都不碰书：不打「当天第一次改动前」的存档点、不再走 `after_write`、不动 `work.sqlite3` 的 mtime；换了备份文件夹，书架上
  说的就是新文件夹里的样子。
- **测试**：`clock` 换成拨过的钟、`wait_idle` 等后台那一份备完、`forget` 清掉内存里那两张表。pytest / e2e 起的后端默认不设备份文件夹。
"""
from __future__ import annotations

import errno
import logging
import os
import re
import shutil
import sqlite3
import threading
import time
from dataclasses import dataclass
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any

from .package_transfer import ExportChoice, export_package
from .storage import PACKAGE_SUFFIX, PackageError

_LOG = logging.getLogger(__name__)

INTERVAL_SECONDS = 3600.0
RETRY_SECONDS = 60.0
AFTER_WRITE_SECONDS = 1.0
DAILY_DAYS = 7
WEEKLY_WEEKS = 8
BACKUP_CHOICE = ExportChoice(collab=True, deleted_collab=True, history=False, index=True, model_settings=False)
clock = time.time

_LOCK = threading.Lock()
# 后台正在跑的那一个（按书）；下一次最早什么时候再看（按书，`clock` 的秒）。只在本进程里，重启从备份文件夹里重新推。
_PENDING: dict[str, threading.Thread] = {}
_NEXT_LOOK: dict[str, float] = {}
_BOOK_LOCKS: dict[str, threading.Lock] = {}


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


def _pattern(stem: str) -> re.Pattern[str]:
    return re.compile(rf"{re.escape(stem)}-(\d{{8}})\.zip")


def _dated(folder: Path, stem: str) -> list[tuple[date, Path]]:
    """这本书在它那个子文件夹里认得的那几份（按文件名上的日子），新的在前。文件夹不在就是空的。"""
    if not folder.is_dir():
        return []
    pattern = _pattern(stem)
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


def last_backup_at(root: Path, package: str | Path) -> float | None:
    """这本书上一份备份是什么时候（最新一份 zip 的修改时间），没有就是 ``None``。"""
    stem = stem_of(package)
    times = [path.stat().st_mtime for _, path in _dated(root / stem, stem)]
    return max(times) if times else None


def _iso(moment: float) -> str:
    return datetime.fromtimestamp(moment, UTC).isoformat(timespec="seconds").replace("+00:00", "Z")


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
        latest = last_backup_at(root, package)
    except OSError:
        return {"state": "missing", "at": None}
    if latest is None:
        return {"state": "never", "at": None}
    return {"state": "done", "at": _iso(latest)}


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


def _book_lock(package: str | Path) -> threading.Lock:
    key = _key(package)
    with _LOCK:
        lock = _BOOK_LOCKS.get(key)
        if lock is None:
            lock = _BOOK_LOCKS[key] = threading.Lock()
        return lock


def _write_backup(package: str | Path, root: Path) -> Path:
    """备一份（调用方拿着这本书的锁）。先导出到临时文件，再拷成 `.tmp`、落盘、改修改时间、换名，最后按保留那几档删。"""
    stem = stem_of(package)
    folder = root / stem
    folder.mkdir(exist_ok=True)
    now = clock()
    day = _local_day(now)
    final = folder / f"{stem}-{day:%Y%m%d}.zip"
    partial = folder / f"{final.name}.tmp"
    artifact = export_package(package, BACKUP_CHOICE)
    try:
        shutil.copyfile(artifact, partial)
        with open(partial, "rb") as handle:
            os.fsync(handle.fileno())
        os.utime(partial, (now, now))
        os.replace(partial, final)
    finally:
        artifact.unlink(missing_ok=True)
        partial.unlink(missing_ok=True)
    prune(folder, stem, day)
    return final


def after_write(package: str | Path) -> None:
    """一笔写入之后：该备了就在后台备一份（见模块说明）。

    先只看内存（这本书在备 / 还没到下一次该看的时候就回）；该看了才读一次设置，**备份文件夹在这一刻定下来交给线程**：没设就记下
    `RETRY_SECONDS` 以后再看、一个线程都不起（不用备份的人每一笔写入只多一次查表）。不让线程过一会儿自己去读设置：那时候设置可能已经
    换了一份（测试结束还原了设置目录，读到的就是运行文件夹里那一份），会把这本书备到不相干的地方去。
    """
    from .settings import backup_root

    key = _key(package)
    with _LOCK:
        if key in _PENDING or clock() < _NEXT_LOOK.get(key, float("-inf")):
            return
    try:
        root = backup_root()
    except (OSError, ValueError):
        root = None
    with _LOCK:
        if key in _PENDING:
            return
        if root is None:
            _NEXT_LOOK[key] = clock() + RETRY_SECONDS
            return
        worker = threading.Thread(target=_background, args=(key, root), daemon=True, name=f"backup-{Path(key).name}")
        _PENDING[key] = worker
    worker.start()


def _background(key: str, root: Path) -> None:
    next_look = clock() + RETRY_SECONDS
    try:
        time.sleep(AFTER_WRITE_SECONDS)
        lock = _book_lock(key)
        # 「立即备份」正在备这一本：不等它，下一笔写入再看（那时候它已经备完，间隔从它算）。
        if not lock.acquire(blocking=False):
            next_look = clock()
            return
        try:
            if not root.is_dir():
                _LOG.warning("backup skipped for package=%s reason=backup_root_missing", Path(key).name)
                return
            latest = last_backup_at(root, key)
            if latest is not None and clock() - latest < INTERVAL_SECONDS:
                next_look = latest + INTERVAL_SECONDS
                return
            _write_backup(key, root)
            next_look = clock() + INTERVAL_SECONDS
        finally:
            lock.release()
    except (OSError, sqlite3.Error, PackageError, ValueError) as error:
        _LOG.warning("backup skipped for package=%s reason=%s", Path(key).name, type(error).__name__)
    finally:
        with _LOCK:
            _PENDING.pop(key, None)
            _NEXT_LOOK[key] = next_look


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
    """不看间隔、不看有没有写入，马上备一份（后台正在备这一本就等它备完再备）。"""
    key = _key(package)
    with _book_lock(key):
        path = _write_backup(key, root)
    with _LOCK:
        _NEXT_LOOK[key] = clock() + INTERVAL_SECONDS
    return path


def backup_books(books: list[tuple[str, str, Path]], root: Path) -> list[BookBackup]:
    """书架上每一本各备一次（``(包名, 书名, 路径)``），一本没备成不耽误下一本。"""
    results: list[BookBackup] = []
    for name, title, path in books:
        try:
            backup_now(path, root)
        except (OSError, sqlite3.Error, PackageError, ValueError) as error:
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


def forget() -> None:
    """清掉内存里「下一次什么时候再看」（换了备份文件夹：新文件夹里是什么样，下一笔写入就去看）。"""
    with _LOCK:
        _NEXT_LOOK.clear()
