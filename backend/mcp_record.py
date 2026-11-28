"""外面的 AI 工具经 MCP 开的对话怎么记进协作库（作者 11-25 / 11-26；设计 docs/ai-decide/design-mcp.md 第三节 3.1、3.2，原则 P4）。

网页那一路一轮跑完存一次（`collab.save_round`）；外面那一路**边调边存**：`start_turn` 当场插一行 `round`，之后每一次工具调用当场插一行
`tool_call`、同时把这一轮的模型消息照到这一刻为止的调用重拼一遍写回 `messages_json`。所以网页随时读得到这一轮做到哪了，外面的工具中途断了
也不丢。

- **模型消息怎么拼**（`messages_json`）：同网页那一路存的形状——不含作者那句话（另存在 `round.user_message`），从模型的回复起：每一次调用是
  一条 `ModelResponse`（`ToolCallPart`）加一条 `ModelRequest`（`ToolReturnPart`，回包原样），最后 `end_turn` 同步进来的完整回复是一条 `ModelResponse`
  （`TextPart`）。网页回合卡、`read_earlier_rounds`、调试页照现在的路子读，不另写一套。`model_name` 写 `mcp:<客户端>`，看得出是外面那一路。
- **来源**：`thread_source` 一条对话一行（客户端自报的名字和版本，只拿来显示）。有这一行的就是外部对话：MCP 那一路只许接这种对话。
- **没开轮就调的**：记进 `mcp_refused`（没有对话可挂）。
"""
from __future__ import annotations

import json
import sqlite3
from collections.abc import Mapping, Sequence
from pathlib import Path
from typing import Any

from .collab import _connect, _now
from .storage import closed_after

MODEL_NAME_PREFIX = "mcp:"
NO_REPLY = "（外面的工具没留话）"


def messages_for(calls: Sequence[Mapping[str, Any]], reply: str | None, *, client: str | None) -> list[Any]:
    """这一轮到这一刻为止的模型消息（同 `save_round` 存的那一段：从模型的回复起，不含作者那句话）。`calls` 是 `{name, arguments, result, call_id}`。
    `reply`：`end_turn` 同步进来的完整回复；`None` = 还没收尾、不拼最后那一条。"""
    from pydantic_ai.messages import (
        ModelRequest,
        ModelResponse,
        TextPart,
        ToolCallPart,
        ToolReturnPart,
    )

    name = f"{MODEL_NAME_PREFIX}{client or 'unknown'}"
    messages: list[Any] = []
    for call in calls:
        call_id = str(call["call_id"])
        messages.append(ModelResponse(parts=[ToolCallPart(tool_name=str(call["name"]), args=dict(call["arguments"]), tool_call_id=call_id)],
                                      model_name=name))
        messages.append(ModelRequest(parts=[ToolReturnPart(tool_name=str(call["name"]), content=call["result"], tool_call_id=call_id)]))
    if reply is not None:
        messages.append(ModelResponse(parts=[TextPart(content=reply)], model_name=name))
    return messages


def _dump(messages: list[Any]) -> str:
    from pydantic_ai.messages import ModelMessagesTypeAdapter

    return ModelMessagesTypeAdapter.dump_json(messages, ensure_ascii=False).decode()


def thread_source(package: str | Path, thread_id: str) -> dict[str, Any] | None:
    """这条对话是不是外部对话（`thread_source` 有没有这一行）；是就交回那一行（`clientName`、`clientVersion`、`createdAt`）。书里还没有协作库：`None`。"""
    if not (Path(package).expanduser().resolve() / "collab.sqlite3").is_file():
        return None
    with closed_after(_connect(package)) as conn:
        row = conn.execute("SELECT client_name, client_version, created_at FROM thread_source WHERE thread_id=?", (thread_id,)).fetchone()
    if row is None:
        return None
    return {"clientName": row["client_name"], "clientVersion": row["client_version"], "createdAt": row["created_at"]}


def open_round(package: str | Path, *, thread_id: str, round_id: str, focus: Mapping[str, Any], user_message: str,
               opening_text: str | None, mode: str, client_name: str | None, client_version: str | None) -> None:
    """`start_turn` 开一轮：对话还没有就建（开场盘点只在建的那一次写，同 `save_round`）、记来源；插这一轮（模型消息先空着）、这一轮的模式。一个事务。"""
    now = _now()
    focus_json = json.dumps(dict(focus), ensure_ascii=False, sort_keys=True)
    with closed_after(_connect(package)) as conn:
        conn.execute(
            "INSERT INTO thread(id,focus_json,created_at,updated_at,opening_text) VALUES(?,?,?,?,?) "
            "ON CONFLICT(id) DO UPDATE SET updated_at=excluded.updated_at",
            (thread_id, focus_json, now, now, opening_text),
        )
        conn.execute(
            "INSERT OR IGNORE INTO thread_source(thread_id,client_name,client_version,created_at) VALUES(?,?,?,?)",
            (thread_id, client_name, client_version, now),
        )
        conn.execute(
            "INSERT INTO round(id,thread_id,created_at,user_message,messages_json,focus_json) VALUES(?,?,?,?,?,?)",
            (round_id, thread_id, now, user_message, "[]", json.dumps(dict(focus), ensure_ascii=False)),
        )
        conn.execute("INSERT INTO context_snapshot(round_id,context_text) VALUES(?,?)", (round_id, ""))
        conn.execute("INSERT INTO round_mode(round_id, mode) VALUES(?, ?)", (round_id, mode))
        conn.commit()


def record_call(package: str | Path, *, thread_id: str, round_id: str, call: Mapping[str, Any], messages: list[Any]) -> None:
    """一次工具调用当场记下：插一行 `tool_call`，这一轮的模型消息换成到这一刻为止的那一份（`messages_for`），对话的更新时间跟着走。一个事务。"""
    with closed_after(_connect(package)) as conn:
        conn.execute(
            "INSERT INTO tool_call(round_id,tool_name,arguments_json,result_json) VALUES(?,?,?,?)",
            (round_id, str(call["name"]), json.dumps(call["arguments"], ensure_ascii=False), json.dumps(call["result"], ensure_ascii=False)),
        )
        conn.execute("UPDATE round SET messages_json=? WHERE id=?", (_dump(messages), round_id))
        conn.execute("UPDATE thread SET updated_at=? WHERE id=?", (_now(), thread_id))
        conn.commit()


def close_round(package: str | Path, *, round_id: str, messages: list[Any], touch_thread: bool = False) -> None:
    """一轮收尾：模型消息换成最后那一份（带 `end_turn` 同步进来的完整回复，没调 `end_turn` 就是 `NO_REPLY`）。
    `touch_thread=True`（显式调 `end_turn` 写入回复时）同步更新所属对话 `updated_at`；30 分钟空闲自动关闭或被新一轮顶掉时为 `False`，不顶起旧对话。
    这一轮已经不在了（作者删了）就什么都不做。"""
    try:
        with closed_after(_connect(package)) as conn:
            cursor = conn.execute("UPDATE round SET messages_json=? WHERE id=?", (_dump(messages), round_id))
            if touch_thread and cursor.rowcount:
                conn.execute(
                    "UPDATE thread SET updated_at=? WHERE id=(SELECT thread_id FROM round WHERE id=?)",
                    (_now(), round_id),
                )
            conn.commit()
    except sqlite3.Error:
        # 书被切走、挪走：这一轮照它最后一次调用时记下的那一份留着。
        return


def record_refused(package: str | Path, *, tool_name: str, arguments: Mapping[str, Any], why: str, client_name: str | None) -> None:
    """没开轮就调的那一次（没带 `turn`、带了认不得的）：记进 `mcp_refused`。"""
    with closed_after(_connect(package)) as conn:
        conn.execute(
            "INSERT INTO mcp_refused(at,tool_name,arguments_json,why,client_name) VALUES(?,?,?,?,?)",
            (_now(), tool_name, json.dumps(dict(arguments), ensure_ascii=False, default=str), why, client_name),
        )
        conn.commit()


def refused_calls(package: str | Path, limit: int = 50) -> list[dict[str, Any]]:
    """`mcp_refused` 最近的几条（新的在前）。"""
    if not (Path(package).expanduser().resolve() / "collab.sqlite3").is_file():
        return []
    with closed_after(_connect(package)) as conn:
        rows = conn.execute("SELECT at, tool_name, arguments_json, why, client_name FROM mcp_refused ORDER BY id DESC LIMIT ?", (limit,)).fetchall()
    return [{"at": row["at"], "toolName": row["tool_name"], "arguments": json.loads(row["arguments_json"]), "why": row["why"],
             "clientName": row["client_name"]} for row in rows]
