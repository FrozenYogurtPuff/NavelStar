"""改书之前那三样，一处写（NOWRITE，作者 12-25「你都改掉」）：当天第一次改动前那一份、今天写了多少字的起点、每小时自动保存那一眼。

调它的两处：
- `app.history_write_guard`：标着打点的写接口（`routes.common.takes_history_point`），写之前。
- `adopt._session_point`：采纳、撤回（`adopt_items` / `undo_item` / `undo_batch`），写之前、拿着采纳锁。作者点「应用」、聊天里 AI 采纳、
  全自动一步、`/mcp` 都走这里。~~每小时那一份只有守卫调~~：采纳那几条路不经过守卫，原来全靠「这一轮聊天」打点那一下顺带看一眼；
  聊天不再打点以后，一整天只靠 AI 采纳写书就没有每小时那一份了，所以收到这一处。

三样都是「打不成记一行日志、照样往下写」：不挡这一笔。
"""
from __future__ import annotations

import logging
import sqlite3
from pathlib import Path

from . import autosave, daily_words
from .history import ensure_session_snapshot

_LOG = logging.getLogger(__name__)


def before_book_write(package: str | Path) -> None:
    """要改书了：当天第一次就先存「当天第一次改动前」、记今天的起点；离上一份满一小时就在后台存一份（等这一笔写完再存，`autosave._save`）。"""
    try:
        ensure_session_snapshot(package)
    except (OSError, sqlite3.DatabaseError, ValueError) as exc:
        _LOG.warning("session history snapshot skipped for package=%s reason=%s", Path(package).name, type(exc).__name__)
    # 起点记在写之前（CHAPTERSTATE 第 2 节）：采纳 AI 的也算写的字。
    daily_words.ensure_today_quietly(package)
    autosave.after_write(package)
