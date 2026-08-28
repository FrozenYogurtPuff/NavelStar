"""Persistence for agent collaboration records, outside the authoritative work DB."""
from __future__ import annotations

import json
import sqlite3
from datetime import UTC, datetime
from pathlib import Path
from typing import Any


class ThreadFocusConflictError(Exception):
    """A client attempted to reuse a collaboration thread for another focus."""


class InvalidCollaborationHistoryError(Exception):
    """Stored collaboration messages cannot be decoded by this build."""


def _now() -> str:
    return datetime.now(UTC).isoformat()


def _connect(package: str | Path) -> sqlite3.Connection:
    root = Path(package).expanduser().resolve()
    root.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(root / "collab.sqlite3")
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    columns = {row[1] for row in conn.execute("PRAGMA table_info(round)")}
    if columns and "focus_json" not in columns:
        conn.execute("ALTER TABLE round ADD COLUMN focus_json TEXT NOT NULL DEFAULT '{}'")
    conn.execute("PRAGMA user_version = 1")
    conn.executescript(
        """
        CREATE TABLE IF NOT EXISTS thread (
          id TEXT PRIMARY KEY, focus_json TEXT NOT NULL, created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL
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


def validate_thread_focus(package: str | Path, thread_id: str, focus: dict[str, Any]) -> None:
    """Reject a changed focus before starting an expensive model run."""
    focus_json = json.dumps(focus, ensure_ascii=False, sort_keys=True)
    with _connect(package) as conn:
        existing = conn.execute("SELECT focus_json FROM thread WHERE id=?", (thread_id,)).fetchone()
    if existing is not None and existing[0] != focus_json:
        raise ThreadFocusConflictError("thread focus cannot change")


def _decode_messages(messages_json: str) -> list[Any]:
    from pydantic_ai.messages import ModelMessagesTypeAdapter

    try:
        return list(ModelMessagesTypeAdapter.validate_json(messages_json))
    except ValueError as exc:
        raise InvalidCollaborationHistoryError(
            "协作历史无法读取；请保留作品包并联系支持人员"
        ) from exc


def _assistant_text(messages_json: str) -> tuple[str, bool]:
    try:
        messages = _decode_messages(messages_json)
    except InvalidCollaborationHistoryError:
        return "", True
    parts: list[str] = []
    for message in messages:
        if message.__class__.__name__ != "ModelResponse":
            continue
        for part in getattr(message, "parts", []):
            if part.__class__.__name__ != "TextPart":
                continue
            content = getattr(part, "content", None)
            if isinstance(content, str):
                parts.append(content)
    return "".join(parts), False


def load_thread(package: str | Path, thread_id: str) -> dict[str, Any] | None:
    """Return the UI projection of one collaboration thread."""
    with _connect(package) as conn:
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
                "SELECT id, created_at, user_message, messages_json FROM round "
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
                tools: list[dict[str, Any]] = []
                for tool in tool_rows:
                    tools.append({
                        "name": tool["tool_name"],
                        "args": json.loads(tool["arguments_json"]),
                        "result": json.loads(tool["result_json"]),
                    })
                assistant_text, assistant_text_unavailable = _assistant_text(row["messages_json"])
                result.append({
                    "id": row["id"],
                    "createdAt": row["created_at"],
                    "userMessage": row["user_message"],
                    "contextText": context["context_text"] if context is not None else "",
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


def load_history(package: str | Path, thread_id: str) -> list[Any]:
    from pydantic_ai.messages import ModelMessagesTypeAdapter
    with _connect(package) as conn:
        rows = conn.execute(
            "SELECT messages_json FROM round WHERE thread_id=? ORDER BY created_at",
            (thread_id,),
        ).fetchall()
    messages: list[Any] = []
    try:
        for row in rows:
            messages.extend(ModelMessagesTypeAdapter.validate_json(row[0]))
    except ValueError as exc:
        raise InvalidCollaborationHistoryError(
            "协作历史无法读取；请保留作品包并联系支持人员"
        ) from exc
    return messages


def save_round(
    package: str | Path, *, thread_id: str, round_id: str, focus: dict[str, Any],
    user_message: str, context_text: str, messages: list[Any], tool_calls: list[dict[str, Any]],
) -> None:
    from pydantic_ai.messages import ModelMessagesTypeAdapter
    message_json = ModelMessagesTypeAdapter.dump_json(messages, ensure_ascii=False).decode()
    now = _now()
    with _connect(package) as conn:
        focus_json = json.dumps(focus, ensure_ascii=False, sort_keys=True)
        existing = conn.execute("SELECT focus_json FROM thread WHERE id=?", (thread_id,)).fetchone()
        if existing is not None and existing[0] != focus_json:
            # Defensive transaction-level guard for direct callers. The HTTP
            # path validates before dispatch so an answer is never streamed
            # before this rejection.
            raise ThreadFocusConflictError("thread focus cannot change")
        conn.execute(
            "INSERT INTO thread(id,focus_json,created_at,updated_at) VALUES(?,?,?,?) "
            "ON CONFLICT(id) DO UPDATE SET updated_at=excluded.updated_at",
            (thread_id, focus_json, now, now),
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
