"""Persistence for agent collaboration records, outside the authoritative work DB."""
from __future__ import annotations

import json
import sqlite3
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .storage import closed_after


class InvalidCollaborationHistoryError(Exception):
    """Stored collaboration messages cannot be decoded by this build."""


def _now() -> str:
    return datetime.now(UTC).isoformat()


def _add_column(conn: sqlite3.Connection, table: str, column: str, definition: str) -> None:
    """旧书上补一列。**同时打开会撞**（10-05 8000：刚重启时 `/change-items`、`/change-sets` 两个请求同时第一次打开这本书，都看到「没这一
    列」、都去加，后加的那个 `duplicate column name`，各 500 一次）：看和加之间别人先加好了，就当它已经在——要的那一列在了，和自己加的一样。
    别的错照常往上抛。跨进程也成立（不靠进程里的锁）。"""
    if column in {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}:
        return
    try:
        conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")
    except sqlite3.OperationalError as exc:
        if "duplicate column name" not in str(exc).lower():
            raise


def _connect(package: str | Path) -> sqlite3.Connection:
    root = Path(package).expanduser().resolve()
    root.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(root / "collab.sqlite3")
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    # 只补已经有的表（新书的表由下面 `CREATE TABLE IF NOT EXISTS` 一次建全）。
    tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if "round" in tables:
        _add_column(conn, "round", "focus_json", "TEXT NOT NULL DEFAULT '{}'")
    # 第 2 版（2026-10-05）：`thread.opening_text`，这条对话第一轮那一份开场盘点（`agent.opening_inventory`）。打开旧书时补上这一格，
    # 旧对话这一格是空的——它们开始的时候没有盘点，照旧聊、不补（作者定的「只放开场那一份」）。只加一列、不动别的行，一个字不丢。
    if "thread" in tables:
        _add_column(conn, "thread", "opening_text", "TEXT")
    conn.execute("PRAGMA user_version = 2")
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS thread (
          id TEXT PRIMARY KEY, focus_json TEXT NOT NULL, created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL, opening_text TEXT
        );
        CREATE TABLE IF NOT EXISTS round (
          id TEXT PRIMARY KEY, thread_id TEXT NOT NULL REFERENCES thread(id),
          created_at TEXT NOT NULL, user_message TEXT NOT NULL,
          messages_json TEXT NOT NULL, focus_json TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS context_snapshot (
          id INTEGER PRIMARY KEY AUTOINCREMENT, round_id TEXT NOT NULL REFERENCES round(id),
          context_text TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS tool_call (
          id INTEGER PRIMARY KEY AUTOINCREMENT, round_id TEXT NOT NULL REFERENCES round(id),
          tool_name TEXT NOT NULL, arguments_json TEXT NOT NULL, result_json TEXT NOT NULL
        );
        """
    )
    conn.commit()
    return conn


def _decode_messages(messages_json: str) -> list[Any]:
    from pydantic_ai.messages import ModelMessagesTypeAdapter

    try:
        return list(ModelMessagesTypeAdapter.validate_json(messages_json))
    except ValueError as exc:
        raise InvalidCollaborationHistoryError(
            "协作历史无法读取；请保留作品包并联系支持人员"
        ) from exc


def _project_response(messages_json: str) -> tuple[list[dict[str, Any]], bool]:
    """Project stored model messages into one ordered, UI-safe segment stream."""
    try:
        messages = _decode_messages(messages_json)
    except InvalidCollaborationHistoryError:
        return [], True

    segments: list[dict[str, Any]] = []
    tool_returns: dict[str, Any] = {}
    for message in messages:
        for part in getattr(message, "parts", []):
            part_kind = getattr(part, "part_kind", None)
            if part_kind == "tool-return":
                call_id = getattr(part, "tool_call_id", None)
                if isinstance(call_id, str):
                    tool_returns[call_id] = getattr(part, "content", None)

    for message in messages:
        for part in getattr(message, "parts", []):
            part_kind = getattr(part, "part_kind", None)
            if part_kind == "thinking":
                content = getattr(part, "content", None)
                if isinstance(content, str):
                    segments.append({"kind": "thinking", "text": content})
            elif part_kind == "text":
                content = getattr(part, "content", None)
                if isinstance(content, str):
                    segments.append({"kind": "text", "text": content})
            elif part_kind == "tool-call":
                call_id = getattr(part, "tool_call_id", None)
                args: dict[str, Any] | None = getattr(part, "args", None)
                if isinstance(args, str):
                    try:
                        decoded = json.loads(args)
                    except (TypeError, ValueError):
                        decoded = None
                    args = decoded if isinstance(decoded, dict) else None
                elif not isinstance(args, dict):
                    args = None
                segments.append({
                    "kind": "tool",
                    "name": getattr(part, "tool_name", ""),
                    "args": args,
                    "result": tool_returns.get(call_id) if isinstance(call_id, str) else None,
                    "callId": call_id if isinstance(call_id, str) else None,
                })
    return segments, False


def _segments_projections(segments: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], str]:
    tools: list[dict[str, Any]] = []
    text_parts: list[str] = []
    for segment in segments:
        if segment.get("kind") == "text":
            text = segment.get("text")
            if isinstance(text, str):
                text_parts.append(text)
        elif segment.get("kind") == "tool":
            tools.append({
                "name": segment.get("name", ""),
                "args": segment.get("args"),
                "result": segment.get("result"),
            })
    return tools, "".join(text_parts)


def list_thread_summaries(package: str | Path) -> list[dict[str, Any]]:
    with closed_after(_connect(package)) as conn:
        rows = conn.execute("""
            SELECT t.id, t.focus_json, t.created_at, t.updated_at,
                   COUNT(r.id) AS round_count,
                   (SELECT user_message FROM round r2 WHERE r2.thread_id=t.id
                    ORDER BY r2.created_at, r2.rowid LIMIT 1) AS first_message
            FROM thread t LEFT JOIN round r ON r.thread_id=t.id
            GROUP BY t.id ORDER BY t.updated_at DESC, t.rowid DESC
        """).fetchall()
    return [{"threadId": row["id"], "focus": json.loads(row["focus_json"]),
             "createdAt": row["created_at"], "updatedAt": row["updated_at"],
             "roundCount": row["round_count"],
             "firstMessage": row["first_message"][:200] if row["first_message"] is not None else None}
            for row in rows]


def load_thread(package: str | Path, thread_id: str) -> dict[str, Any] | None:
    """Return the UI projection of one collaboration thread."""
    with closed_after(_connect(package)) as conn:
        thread = conn.execute(
            "SELECT id, focus_json FROM thread WHERE id=?", (thread_id,)
        ).fetchone()
        if thread is None:
            return None
        try:
            focus = json.loads(thread["focus_json"])
            if not isinstance(focus, dict):
                raise TypeError
            rounds = conn.execute(
                "SELECT id, created_at, user_message, messages_json, focus_json FROM round "
                "WHERE thread_id=? ORDER BY created_at, rowid", (thread_id,)
            ).fetchall()
            result: list[dict[str, Any]] = []
            for row in rounds:
                context = conn.execute(
                    "SELECT context_text FROM context_snapshot WHERE round_id=? "
                    "ORDER BY id DESC LIMIT 1", (row["id"],)
                ).fetchone()
                tool_rows = conn.execute(
                    "SELECT tool_name, arguments_json, result_json FROM tool_call "
                    "WHERE round_id=? ORDER BY id", (row["id"],)
                ).fetchall()
                table_tools: list[dict[str, Any]] = []
                for tool in tool_rows:
                    table_tools.append({
                        "name": tool["tool_name"],
                        "args": json.loads(tool["arguments_json"]),
                        "result": json.loads(tool["result_json"]),
                    })
                segments, assistant_text_unavailable = _project_response(row["messages_json"])
                if assistant_text_unavailable or (not segments and table_tools):
                    segments = [
                        {"kind": "tool", "name": tool["name"], "args": tool["args"],
                         "result": tool["result"], "callId": None}
                        for tool in table_tools
                    ]
                tools, assistant_text = _segments_projections(segments)
                result.append({
                    "id": row["id"],
                    "createdAt": row["created_at"],
                    "focus": json.loads(row["focus_json"]),
                    "userMessage": row["user_message"],
                    "contextText": context["context_text"] if context is not None else "",
                    "segments": segments,
                    "toolCalls": tools,
                    "assistantText": assistant_text,
                    "assistantTextUnavailable": assistant_text_unavailable,
                })
        except InvalidCollaborationHistoryError:
            raise
        except (TypeError, ValueError) as exc:
            raise InvalidCollaborationHistoryError(
                "协作历史无法读取；请保留作品包并联系支持人员"
            ) from exc
    return {"threadId": thread["id"], "focus": focus, "rounds": result}


def _clean_tool_history(messages: list[Any]) -> list[Any]:
    """Drop tool exchanges that are not complete and adjacent before replay.

    A partially persisted/cancelled stream can leave a ``tool-call`` without its
    matching return. OpenAI-compatible APIs also reject a return that precedes
    its call, a duplicate id, or a system/user part inserted before the returns.
    This last-mile guard keeps only one-to-one exchanges whose tool response is
    in the immediately following request and precedes every non-tool part there.
    """
    from pydantic_ai.messages import ModelRequest, ModelResponse

    response_kinds = {"tool-return", "retry-prompt"}
    calls: dict[str, list[tuple[int, int]]] = {}
    returns: dict[str, list[tuple[int, int]]] = {}
    for message_index, message in enumerate(messages):
        for part_index, part in enumerate(getattr(message, "parts", [])):
            call_id = getattr(part, "tool_call_id", None)
            if not isinstance(call_id, str):
                continue
            part_kind = getattr(part, "part_kind", None)
            if part_kind == "tool-call":
                calls.setdefault(call_id, []).append((message_index, part_index))
            elif part_kind in response_kinds:
                returns.setdefault(call_id, []).append((message_index, part_index))

    complete: set[str] = set()
    for call_id, call_positions in calls.items():
        return_positions = returns.get(call_id, [])
        if len(call_positions) != 1 or len(return_positions) != 1:
            continue
        call_message_index, _ = call_positions[0]
        return_message_index, return_part_index = return_positions[0]
        if return_message_index != call_message_index + 1:
            continue
        return_message = messages[return_message_index]
        if not isinstance(return_message, ModelRequest):
            continue
        preceding_parts = return_message.parts[:return_part_index]
        if any(getattr(part, "part_kind", None) not in response_kinds for part in preceding_parts):
            continue
        complete.add(call_id)

    cleaned: list[Any] = []
    guarded_kinds = {"tool-call", *response_kinds}
    for message in messages:
        original_parts = getattr(message, "parts", [])
        parts = [
            part for part in original_parts
            if not (
                getattr(part, "part_kind", None) in guarded_kinds
                and isinstance(getattr(part, "tool_call_id", None), str)
                and part.tool_call_id not in complete
            )
        ]
        if isinstance(message, (ModelRequest, ModelResponse)) and not parts:
            continue
        cleaned.append(replace(message, parts=parts) if len(parts) != len(original_parts) else message)
    return cleaned


def _restore_user_prompt(messages: list[Any], user_message: str, opening: str | None = None) -> list[Any]:
    """Put the persisted author turn back before its model response.

    AG-UI's ``result.new_messages()`` starts at the first model response, while
    the author message is stored in ``round.user_message``.  If replay starts
    with that response, AG-UI's server-owned ``ReinjectSystemPrompt`` prepends
    the system prompt to the following tool-return request, placing a ``system``
    message between an assistant tool call and its required ``tool`` messages.

    ``opening``：这条对话的开场盘点（只给第一轮）。它当时就在作者那句话前面、同一条请求里发出去的，这里放回同一个位置，好让以后
    每一轮发出去的开头和第一轮那一截逐字一样（`agent.dispatch` 那一段）。
    """
    from pydantic_ai.messages import ModelRequest, UserPromptPart

    first = messages[0] if messages else None
    if isinstance(first, ModelRequest) and any(
        isinstance(part, UserPromptPart) for part in first.parts
    ):
        if opening is None:
            return messages
        at, author = next((index, part) for index, part in enumerate(first.parts) if isinstance(part, UserPromptPart))
        lead = UserPromptPart(opening, timestamp=author.timestamp)
        return [replace(first, parts=[*first.parts[:at], lead, *first.parts[at:]]), *messages[1:]]
    timestamp = getattr(first, "timestamp", None)
    part = (
        UserPromptPart(user_message, timestamp=timestamp)
        if isinstance(timestamp, datetime)
        else UserPromptPart(user_message)
    )
    lead_parts = [] if opening is None else [
        UserPromptPart(opening, timestamp=timestamp) if isinstance(timestamp, datetime) else UserPromptPart(opening)
    ]
    request = ModelRequest(
        parts=[*lead_parts, part],
        timestamp=timestamp if isinstance(timestamp, datetime) else None,
        run_id=getattr(first, "run_id", None),
        conversation_id=getattr(first, "conversation_id", None),
    )
    return [request, *messages]


def thread_opening(package: str | Path, thread_id: str) -> tuple[bool, str | None]:
    """这条对话存下过没有、它的开场盘点是什么（旧对话、没有盘点的是 `None`）。没存下过的那一轮就是它的第一轮。"""
    with closed_after(_connect(package)) as conn:
        row = conn.execute("SELECT opening_text FROM thread WHERE id=?", (thread_id,)).fetchone()
    if row is None:
        return False, None
    return True, row["opening_text"]


def load_history(package: str | Path, thread_id: str) -> list[Any]:
    from pydantic_ai.messages import ModelMessagesTypeAdapter
    with closed_after(_connect(package)) as conn:
        rows = conn.execute(
            "SELECT user_message, messages_json FROM round WHERE thread_id=? ORDER BY created_at, rowid",
            (thread_id,),
        ).fetchall()
        thread = conn.execute("SELECT opening_text FROM thread WHERE id=?", (thread_id,)).fetchone()
    opening = None if thread is None else thread["opening_text"]
    messages: list[Any] = []
    try:
        for index, row in enumerate(rows):
            round_messages = list(ModelMessagesTypeAdapter.validate_json(row["messages_json"]))
            round_messages = _clean_tool_history(round_messages)
            # 开场盘点只放回第一轮：它当时就只在第一轮作者那句话前面。
            messages.extend(_restore_user_prompt(round_messages, str(row["user_message"]), opening if index == 0 else None))
    except ValueError as exc:
        raise InvalidCollaborationHistoryError(
            "协作历史无法读取；请保留作品包并联系支持人员"
        ) from exc
    return messages


def save_round(
    package: str | Path, *, thread_id: str, round_id: str, focus: dict[str, Any],
    user_message: str, context_text: str, messages: list[Any], tool_calls: list[dict[str, Any]],
    opening_text: str | None = None,
) -> None:
    """存一轮。`opening_text` 是这条对话的开场盘点：**只在建这条对话那一次写进去**，这条对话已经在了就不动它（`ON CONFLICT` 那一支只
    改 `updated_at`）——第一轮那一份就是它一直带着的那一份。"""
    from pydantic_ai.messages import ModelMessagesTypeAdapter
    message_json = ModelMessagesTypeAdapter.dump_json(messages, ensure_ascii=False).decode()
    now = _now()
    with closed_after(_connect(package)) as conn:
        focus_json = json.dumps(focus, ensure_ascii=False, sort_keys=True)
        conn.execute(
            "INSERT INTO thread(id,focus_json,created_at,updated_at,opening_text) VALUES(?,?,?,?,?) "
            "ON CONFLICT(id) DO UPDATE SET updated_at=excluded.updated_at",
            (thread_id, focus_json, now, now, opening_text),
        )
        conn.execute(
            "INSERT INTO round(id,thread_id,created_at,user_message,messages_json,focus_json) VALUES(?,?,?,?,?,?)",
            (round_id, thread_id, now, user_message, message_json,
             json.dumps(focus, ensure_ascii=False)),
        )
        conn.execute("INSERT INTO context_snapshot(round_id,context_text) VALUES(?,?)", (round_id, context_text))
        conn.executemany(
            "INSERT INTO tool_call(round_id,tool_name,arguments_json,result_json) VALUES(?,?,?,?)",
            [(round_id, item["name"], json.dumps(item["arguments"], ensure_ascii=False),
              json.dumps(item["result"], ensure_ascii=False)) for item in tool_calls],
        )
        conn.commit()
