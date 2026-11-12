"""写作中每小时自动存一份（单 31 第一步 ④，作者 11-10 批；source `hourly`，间隔 `history.AUTOSAVE_INTERVAL_SECONDS`）。

- **什么时候**：每一笔写入（`app.history_write_guard` 放行的那几种）之后看一眼：离上一份存档（不论哪一种：当天第一次改动前、手动、采纳前……）
  过了一小时，就存一份 `hourly`。**那一段时间里没改就不存**：没有写入就不会走到这里。
- **不挡作者打字**：不在那一笔 PUT 里同步存——另起一个线程，等那一笔写完（`AFTER_WRITE_SECONDS`）再 `VACUUM INTO`；同一本书同时只有一个在等。
  存不成（撞上写锁、盘满了）只记一行日志，等下一笔写入再试。
- **稀疏**：`hourly` 归自动那一类（`history.AUTOMATIC_SOURCES`），照 `_cleanup` 越老越稀，不当手动。
- **测试**：`clock` 换成拨过的钟、`wait_idle` 等后台那一个存完。
"""
from __future__ import annotations

import logging
import sqlite3
import threading
import time
from datetime import datetime
from pathlib import Path

_LOG = logging.getLogger(__name__)
AFTER_WRITE_SECONDS = 1.0
LABEL = "每小时自动保存"
clock = time.time
_LOCK = threading.Lock()
_PENDING: dict[str, threading.Thread] = {}


def _latest_at(package: str | Path) -> float | None:
    from .history import _index

    conn = _index(package)
    try:
        row = conn.execute("SELECT MAX(created_at) FROM version").fetchone()
    finally:
        conn.close()
    if row is None or row[0] is None:
        return None
    return datetime.fromisoformat(str(row[0])).timestamp()


def after_write(package: str | Path) -> None:
    """一笔写入之后：该存了就在后台存一份 `hourly`（见模块说明）。读不出上一份的时间就这一次不存。"""
    from .history import AUTOSAVE_INTERVAL_SECONDS

    key = str(Path(package).expanduser().resolve())
    with _LOCK:
        if key in _PENDING:
            return
    try:
        latest = _latest_at(package)
    except (OSError, sqlite3.DatabaseError, ValueError):
        return
    if latest is not None and clock() - latest < AUTOSAVE_INTERVAL_SECONDS:
        return
    with _LOCK:
        if key in _PENDING:
            return
        worker = threading.Thread(target=_save, args=(str(package), key), daemon=True, name=f"autosave-{Path(key).name}")
        _PENDING[key] = worker
    worker.start()


def _save(package: str, key: str) -> None:
    from .history import HOURLY_SOURCE, create_version

    try:
        time.sleep(AFTER_WRITE_SECONDS)
        create_version(package, source=HOURLY_SOURCE, label=LABEL)
    except (OSError, sqlite3.DatabaseError, ValueError) as error:
        _LOG.warning("hourly autosave skipped for package=%s reason=%s", Path(package).name, type(error).__name__)
    finally:
        with _LOCK:
            _PENDING.pop(key, None)


def wait_idle(timeout: float = 30.0) -> bool:
    """等后台那几个存完（测试用）。"""
    deadline = time.monotonic() + timeout
    while True:
        with _LOCK:
            workers = list(_PENDING.values())
        if not workers:
            return True
        if time.monotonic() >= deadline:
            return False
        workers[0].join(timeout=0.05)
