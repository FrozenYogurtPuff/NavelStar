"""设置里「用量」那一页（EXPORTUSE 第 2 节）：一个月里每本书、每个模型花了多少 token。

## 算哪些

花了钱的都算，一次模型调用（或一轮对话）记一「轮」：

| 哪一步 | 记在哪（每本书的 `collab.sqlite3`） | 时刻 |
|---|---|---|
| 对话 | `round_usage` + `round_model`；10-15 之前的旧轮没有这一行，从存下的消息推（`collab.round_token_usage`，同气泡底下那一行） | `round.created_at`（这一轮存下 = 结束） |
| 交接写正文 | `round_writer` | 那一轮的 `round.created_at` |
| 按人设改写 | `round_persona`（`sent=0` 没发出去，不算） | `round_persona.created_at` |
| 起标题 | `round_title` | `round_title.created_at` |
| 压缩 | 这一单起 `spend_record`（每一次问了模型都记）；之前只有换上的那一份记在 `thread_summary`（没有缓存写那一格） | `ended_at` / `created_at` |
| 全自动替身、整理层（章摘要、名字索引、全书地图、伏笔账） | 这一单起 `spend_record`；之前没记，补不了 | `ended_at` |

归档、删掉的对话、删掉的轮照算（库里那几行一直在）。书从书架上删了，那一本就不在了。

## 不知道不是 0

四样 token 每一格只加服务商回了的；有几轮没回，那一格另说「k 轮不知道」。四样一样都没回的那一轮是「没有记录」。

## 时刻按这台机器的本地日历

库里存的是 UTC（`collab._now()`）。哪一个月按这台机器现在的时区换算（`datetime.astimezone()`），月底那一轮归到它结束的那一天所在的月。

## 只读

每本书的协作库用 `mode=ro` 打开（`_open_readonly`）：不建表、不升级、不改修改时间；回滚日志模式下读者只在一条查询执行的那一下拿共享锁，查完就放，
正在写的书不被挡住（也设了等锁的上限，等不到就说这一本读不出来）。一本读不出来只那一本说，别的照样列（`book_usage` 抛 `UsageUnreadable`）。
"""
from __future__ import annotations

import sqlite3
from collections.abc import Iterable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass
from datetime import UTC, datetime, tzinfo
from pathlib import Path
from typing import Any
from urllib.parse import quote

KINDS = ("chat", "writer", "persona", "title", "compaction", "auto_step", "organizer")
TOKEN_FIELDS = ("inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens")
_ORGANIZER_KINDS = {"organizer_digest", "organizer_names", "organizer_map", "organizer_ledger"}


# 哪个时区的日历：`None` 是这台机器现在的时区（`astimezone()` 不给参数）。测试换它（同 `history.LOCAL_ZONE`）。
LOCAL_ZONE: tzinfo | None = None


class UsageUnreadable(Exception):
    """这一本的协作库读不出来（坏了、被占着等不到、版本太新）。"""


@dataclass
class Spend:
    kind: str
    model: str | None
    ended_at: str
    tokens: dict[str, int | None]


def month_of(ended_at: str) -> str | None:
    """库里那个 UTC 时刻在这台机器本地日历上是哪个月（`YYYY-MM`）。认不出的时刻 `None`（不算进任何一个月）。"""
    moment = _instant(ended_at)
    return None if moment is None else moment.astimezone(LOCAL_ZONE).strftime("%Y-%m")


def this_month() -> str:
    return datetime.now(UTC).astimezone(LOCAL_ZONE).strftime("%Y-%m")


@contextmanager
def _open_readonly(path: Path) -> Iterator[sqlite3.Connection]:
    """只读打开协作库：`mode=ro`，不建库（文件不在时 SQLite 报错，不会替它建一个空的）、不建表、不写回滚日志。"""
    uri = f"file:{quote(str(path), safe='/')}?mode=ro"
    try:
        conn = sqlite3.connect(uri, uri=True, timeout=2.0)
    except sqlite3.Error as error:
        raise UsageUnreadable(str(error)) from error
    try:
        conn.row_factory = sqlite3.Row
        yield conn
    finally:
        conn.close()


def _tables(conn: sqlite3.Connection) -> set[str]:
    return {str(row[0]) for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()}


def _tokens(row: sqlite3.Row) -> dict[str, int | None]:
    return {
        "inputTokens": row["input_tokens"],
        "outputTokens": row["output_tokens"],
        "cacheReadTokens": row["cache_read_tokens"],
        # `sqlite3.Row` 的 `in` 比的是值不是列名，只能看 `keys()`（`thread_summary` 没有缓存写那一列）。
        "cacheWriteTokens": row["cache_write_tokens"] if "cache_write_tokens" in row.keys() else None,  # noqa: SIM118
    }


def _nothing(tokens: dict[str, int | None]) -> bool:
    return all(tokens[name] is None for name in TOKEN_FIELDS)


def _chat(conn: sqlite3.Connection, tables: set[str], month: str) -> Iterable[Spend]:
    if "round" not in tables:
        return
    has_usage, has_model = "round_usage" in tables, "round_model" in tables
    usage_cols = ("u.requests AS requests, u.input_tokens, u.output_tokens, u.cache_read_tokens, u.cache_write_tokens"
                  if has_usage else "NULL AS requests, NULL AS input_tokens, NULL AS output_tokens, NULL AS cache_read_tokens, "
                                    "NULL AS cache_write_tokens")
    model_col = "m.model AS model" if has_model else "NULL AS model"
    joins = (" LEFT JOIN round_usage u ON u.round_id = r.id" if has_usage else "") + (
        " LEFT JOIN round_model m ON m.round_id = r.id" if has_model else "")
    rows = conn.execute(f"SELECT r.id, r.created_at, {usage_cols}, {model_col} FROM round r{joins}").fetchall()
    legacy: list[sqlite3.Row] = []
    for row in rows:
        if month_of(row["created_at"]) != month:
            continue
        if row["requests"] is None:
            legacy.append(row)
            continue
        if row["requests"] == 0:
            continue  # 没打服务商（批准交接单那一步是本地的）
        yield Spend("chat", row["model"], row["created_at"], _tokens(row))
    if legacy:
        yield from _legacy_chat(conn, legacy)


def _legacy_chat(conn: sqlite3.Connection, rows: list[sqlite3.Row]) -> Iterable[Spend]:
    """`round_usage` 之前的旧轮（10-15 以前）：只读这个月里的那几轮的存档，推用量和回包里说的模型名（同气泡底下那一行，不写回库）。"""
    from .collab import _decode_messages, responded_models, round_token_usage

    for row in rows:
        stored = conn.execute("SELECT messages_json FROM round WHERE id = ?", (row["id"],)).fetchone()
        try:
            messages = _decode_messages(stored["messages_json"]) if stored is not None else []
        except Exception:  # noqa: BLE001 - 存档读不出来：这一轮当没有记录
            messages = []
        usage = round_token_usage(messages)
        if messages and usage["requests"] == 0:
            continue
        names = responded_models(messages)
        yield Spend("chat", row["model"] or (names[0] if names else None), row["created_at"], {name: usage.get(name) for name in TOKEN_FIELDS})


def _writer(conn: sqlite3.Connection, tables: set[str], month: str) -> Iterable[Spend]:
    if not {"round_writer", "round"} <= tables:
        return
    for row in conn.execute(
        "SELECT w.model, w.calls, w.input_tokens, w.output_tokens, w.cache_read_tokens, w.cache_write_tokens, r.created_at "
        "FROM round_writer w JOIN round r ON r.id = w.round_id"
    ).fetchall():
        if row["calls"] and month_of(row["created_at"]) == month:
            yield Spend("writer", row["model"], row["created_at"], _tokens(row))


def _persona(conn: sqlite3.Connection, tables: set[str], month: str) -> Iterable[Spend]:
    if "round_persona" not in tables:
        return
    for row in conn.execute(
        "SELECT model, sent, status, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, created_at FROM round_persona"
    ).fetchall():
        if not row["sent"] or month_of(row["created_at"]) != month:
            continue
        tokens = _tokens(row)
        if row["status"] == "failed" and _nothing(tokens):
            continue  # 发出去就报错的那一次，服务商没算钱、也没回用量
        yield Spend("persona", row["model"], row["created_at"], tokens)


def _title(conn: sqlite3.Connection, tables: set[str], month: str) -> Iterable[Spend]:
    if "round_title" not in tables:
        return
    for row in conn.execute(
        "SELECT model, outcome, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, created_at FROM round_title"
    ).fetchall():
        if month_of(row["created_at"]) != month:
            continue
        tokens = _tokens(row)
        if row["outcome"] == "failed" and _nothing(tokens):
            continue
        yield Spend("title", row["model"], row["created_at"], tokens)


def _recorded(conn: sqlite3.Connection, tables: set[str], month: str) -> tuple[list[Spend], str | None]:
    """`spend_record` 里这个月的；顺带回这本书第一次记压缩的时刻（那之前的压缩从 `thread_summary` 算）。"""
    if "spend_record" not in tables:
        return [], None
    found: list[Spend] = []
    first_compaction: str | None = None
    for row in conn.execute(
        "SELECT kind, model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, ended_at FROM spend_record ORDER BY id"
    ).fetchall():
        if row["kind"] == "compaction" and first_compaction is None:
            first_compaction = row["ended_at"]
        if month_of(row["ended_at"]) != month:
            continue
        kind = "organizer" if row["kind"] in _ORGANIZER_KINDS else str(row["kind"])
        found.append(Spend(kind, row["model"], row["ended_at"], _tokens(row)))
    return found, first_compaction


def _older_compactions(conn: sqlite3.Connection, tables: set[str], month: str, cutover: str | None) -> Iterable[Spend]:
    """这一单之前的压缩：只有换上的那一份记在 `thread_summary`（模型那一块有字才是问过模型的）。开始记 `spend_record` 以后的不再从这里算。"""
    if "thread_summary" not in tables:
        return
    cut = _instant(cutover) if cutover is not None else None
    for row in conn.execute(
        "SELECT model, ai_block, input_tokens, output_tokens, cache_read_tokens, created_at FROM thread_summary"
    ).fetchall():
        if not row["model"] or not row["ai_block"] or month_of(row["created_at"]) != month:
            continue
        at = _instant(row["created_at"])
        if cut is not None and (at is None or at >= cut):
            continue
        yield Spend("compaction", row["model"], row["created_at"], _tokens(row))


def _instant(value: str) -> datetime | None:
    """库里的时刻（`2026-12-23T08:12:34.567890+00:00`，也认 `Z`）；不带时区、认不出的 `None`。"""
    try:
        moment = datetime.fromisoformat(value)
    except (TypeError, ValueError):
        return None
    return moment if moment.tzinfo is not None else None


def spends(package: str | Path, month: str) -> list[Spend]:
    """这本书这个月花的每一轮。协作库不在（还没开过对话、没整理过）是空的。"""
    path = Path(package).expanduser().resolve() / "collab.sqlite3"
    if not path.is_file():
        return []
    try:
        with _open_readonly(path) as conn:
            tables = _tables(conn)
            recorded, cutover = _recorded(conn, tables, month)
            return [
                *_chat(conn, tables, month),
                *_writer(conn, tables, month),
                *_persona(conn, tables, month),
                *_title(conn, tables, month),
                *_older_compactions(conn, tables, month, cutover),
                *recorded,
            ]
    except sqlite3.Error as error:
        raise UsageUnreadable(str(error)) from error


UNKNOWN_MODEL = ""


def summarize(found: Iterable[Spend]) -> list[dict[str, Any]]:
    """按模型合起来：每一格是「回了的加总」+「几轮不知道」；一轮四样都没回算「没有记录」。模型名不知道的归到空名那一行。"""
    rows: dict[str, dict[str, Any]] = {}
    for spend in found:
        model = spend.model or UNKNOWN_MODEL
        row = rows.setdefault(model, {
            "model": model,
            "rounds": 0,
            "unrecordedRounds": 0,
            **{name: {"total": 0, "unknownRounds": 0} for name in TOKEN_FIELDS},
            "kinds": {},
        })
        row["rounds"] += 1
        row["kinds"][spend.kind] = row["kinds"].get(spend.kind, 0) + 1
        if _nothing(spend.tokens):
            row["unrecordedRounds"] += 1
        for name in TOKEN_FIELDS:
            value = spend.tokens.get(name)
            if value is None:
                row[name]["unknownRounds"] += 1
            else:
                row[name]["total"] += int(value)
    return sorted(rows.values(), key=lambda row: (row["model"] == UNKNOWN_MODEL, -row["rounds"], row["model"]))


def book_usage(package: str | Path, month: str) -> list[dict[str, Any]]:
    return summarize(spends(package, month))


__all__ = ["KINDS", "TOKEN_FIELDS", "UsageUnreadable", "book_usage", "month_of", "spends", "summarize", "this_month"]
