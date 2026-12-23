"""今天写了多少字（CHAPTERSTATE 第 2 节，作者 12-22「全部修改。」清单第 24 条）：写作页章字数旁边那个「今日 +1,234」。

**口径**：这本书今天正文净多了多少字——全书正文字数（同章字数那一把尺，不数空白，`manuscript_character_count`）减去今天的**起点**。删得比写得多
就是负数；今天还没改过这本书就没有起点，前端不显示。不设目标、不提醒、不画图（章节字数目标作者 09-18 回绝过）。

**起点**：本地日历上的每一天一个数（「今天」同历史版本那一把尺，`history.LOCAL_ZONE`，这台机器的时区）。

- **当天第一次改书之前**记下那一刻的全书字数（`ensure_today`）：挂在「当天第一次改动前」那个点旁边——写接口的中间件
  （`app.history_write_guard`）、采纳 / 撤回的入口（`adopt._session_point`）。所以过了零点，第一笔写之前那一刻就是新一天的起点，写作途中
  跨零点也对；那一天没改过就没有那一行。
- **不算写的字，只把起点跟着挪**（`not_writing`）：导入 TXT / Word、还原历史版本、全书替换（和它的撤销）。这几样前后全书差多少，起点就挪多少，
  今天的数不变。自己打的、采纳 AI 的、撤回 AI 的、删章拿回章都算（作者 12-22 单子原话：「自己打的、采纳 AI 的都算」）。

**存在哪**：书的文件夹里单独一个小库（`daily_words.sqlite3`），**不进 `work.sqlite3`**：那一份会被还原、进历史版本、进作品包——还原到上周那一份，
今天的起点不该跟着回到上周；导出给别人的书里也不该带着这台电脑上哪天写了多少。关掉重开、换一本再换回来、换浏览器读的都是这一份。导入作品包
整本换掉文件夹时它不带过去（`package_transfer` 只装那几样），下一笔写重新记起点，同一本新书。

**快**：起点一天记一次（要数一遍全书）；之后每一笔写只查一行在不在。前端拿起点和自己手上的全书字数现减，打字不问后端。
"""
from __future__ import annotations

import logging
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any

from .storage import closed_after, open_package
from .text_metrics import manuscript_character_count

FILENAME = "daily_words.sqlite3"
_LOG = logging.getLogger(__name__)


def _clock() -> datetime:
    """此刻（UTC）。测试换掉它来走过零点。"""
    return datetime.now(UTC)


def local_day(now: datetime | None = None) -> date:
    """这一刻在本地日历上是哪一天（同历史版本「当天第一次改动前」那一把尺：`history.LOCAL_ZONE`，测试里钉住）。"""
    from . import history  # 不放顶上：`history` 还原那一路要用这里的 `not_writing`

    return (now or _clock()).astimezone(history.LOCAL_ZONE).date()


def _store(package: str | Path) -> sqlite3.Connection:
    conn = sqlite3.connect(Path(package).expanduser().resolve() / FILENAME, timeout=5)
    conn.execute(
        "CREATE TABLE IF NOT EXISTS day_words (day TEXT PRIMARY KEY, baseline INTEGER NOT NULL)"
    )
    return conn


def book_total(package: str | Path) -> int:
    """全书正文字数（同书架、章字数：不数空白）。"""
    with open_package(package) as conn:
        return sum(manuscript_character_count(str(row[0])) for row in conn.execute("SELECT text FROM chapter"))


def _has_store(package: str | Path) -> bool:
    return (Path(package).expanduser().resolve() / FILENAME).is_file()


def baseline(package: str | Path, now: datetime | None = None) -> int | None:
    """今天的起点；今天还没改过这本书是 `None`。只读：还没有那个小库就不建。"""
    if not _has_store(package):
        return None
    with closed_after(_store(package)) as conn:
        row = conn.execute("SELECT baseline FROM day_words WHERE day = ?", (local_day(now).isoformat(),)).fetchone()
    return None if row is None else int(row[0])


def ensure_today(package: str | Path, now: datetime | None = None) -> None:
    """今天还没有起点就记下这一刻的全书字数（当天第一次改书之前调）。已经有了只查一行。"""
    day = local_day(now).isoformat()
    with closed_after(_store(package)) as conn:
        if conn.execute("SELECT 1 FROM day_words WHERE day = ?", (day,)).fetchone() is not None:
            return
        total = book_total(package)
        with conn:
            conn.execute("INSERT OR IGNORE INTO day_words(day, baseline) VALUES (?, ?)", (day, total))


def ensure_today_quietly(package: str | Path) -> None:
    """同 `ensure_today`，记不成只记一行日志、照样往下写（同「当天第一次改动前」那个点：打不成不挡作者这一笔）。"""
    try:
        ensure_today(package)
    except (OSError, sqlite3.DatabaseError, ValueError) as exc:
        _LOG.warning("daily words baseline skipped for package=%s reason=%s", Path(package).name, type(exc).__name__)


def shift(package: str | Path, delta: int, now: datetime | None = None) -> None:
    """起点挪 `delta`（不算写的那几样前后全书差的字数）。今天还没有起点就先记一个，再挪。"""
    if delta == 0:
        return
    ensure_today(package, now)
    with closed_after(_store(package)) as conn, conn:
        conn.execute("UPDATE day_words SET baseline = baseline + ? WHERE day = ?", (delta, local_day(now).isoformat()))


@contextmanager
def not_writing(package: str | Path) -> Iterator[None]:
    """包住一样不算写的字的改动（导入、还原、全书替换）：前后全书差多少，起点挪多少。改动本身抛错就什么都不挪。

    数前后字数、挪起点任一步出错只记日志：今天的数会偏，书照样改成。"""
    try:
        before: int | None = book_total(package)
        ensure_today(package)
    except (OSError, sqlite3.DatabaseError, ValueError) as exc:
        _LOG.warning("daily words shift skipped for package=%s reason=%s", Path(package).name, type(exc).__name__)
        before = None
    yield
    if before is None:
        return
    try:
        shift(package, book_total(package) - before)
    except (OSError, sqlite3.DatabaseError, ValueError) as exc:
        _LOG.warning("daily words shift skipped for package=%s reason=%s", Path(package).name, type(exc).__name__)


def today(package: str | Path, now: datetime | None = None) -> dict[str, Any]:
    """`GET /today-words`：今天是哪一天（本地日历）、起点（没改过是 `null`）、此刻后端存下的全书字数。

    前端拿 `baseline` 和自己手上的全书字数（含还没存下去的草稿）现减；`total` 给测试和外面读的人对照。"""
    return {"day": local_day(now).isoformat(), "baseline": baseline(package, now), "total": book_total(package)}
