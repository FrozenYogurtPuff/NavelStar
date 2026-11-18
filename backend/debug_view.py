"""调试页读的那三样（作者 11-15 开发者模式，单子 order-debug-mode 第 2、3 节）：这本书的对话、一条对话的轮次、一轮发给 AI 的全部内容。

**分段在这里做，前端只画**。一轮分七块（第 2 节）：概览、系统提示词（固定的那一段、不随轮变的 instructions、这一轮的 instructions 分开）、
工具、上下文（上下文清单按抬头分段 + 这一轮那一段里别的几块）、历史（重发的前几轮按轮分开，压过的标摘要）、这一轮（作者的话、模型每一步）、
原始数据。每一块带字数和按字估的 token（`context_length.estimate_tokens`）。

系统提示词、工具、历史只认发的那一刻记下的那一份（`round_request` 那几张，`request_record`）：没有那一行的旧轮照实说「记录之前」，**不拿现在的
代码补拼**。上下文、这一轮从原有的表读（`context_snapshot`、`messages_json`、`tool_call`……）。

**不回任何密钥**：整份回包出去之前把服务商 key 换成 `request_record.KEY_MASK`（新表存的时候已经换过；旧表里作者自己贴进去的也一样换掉）。只读，
没有协作库的书不建库。
"""
from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from typing import Any

from .collab import (
    SUMMARY_LEAD,
    CollaborationNotFound,
    _connect,
    _round_view,
    active_summary,
    list_managed_threads,
    title_request_view,
)
from .context_length import estimate_tokens
from .context_list import ENDED_HEADING, NOT_YET_HEADING, SEND_HEADINGS
from .request_record import KEY_MASK, NOT_SENT, RECORDED, known_keys, mask_keys
from .storage import closed_after

# 一轮发的那一份有没有记下（`recorded`）和给作者看的那一句（`recordNote`）。
RECORD_NOTES = {
    "recorded": None,
    "before": "这一轮在记录之前，只有上下文和消息",
    "not_sent": "这一轮没有向模型发出请求",
    "unrecorded": "这一轮发出了请求，但当时没有记下来",
}

# 上下文清单的段（抬头一字不差，同 `context_list.SEND_HEADINGS` / 前端 `contextList.ts`）。
CONTEXT_SECTIONS: tuple[tuple[str, str, str], ...] = (
    ("rule", "写作守则", SEND_HEADINGS["rule"]),
    ("selection", "正在写的位置", SEND_HEADINGS["selection"]),
    ("plan", "这一段的安排", SEND_HEADINGS["plan"]),
    ("text", "正文", SEND_HEADINGS["text"]),
    ("setting", "设定与关系", SEND_HEADINGS["setting"]),
    ("not_yet", "设定与关系 · 尚未发生", NOT_YET_HEADING),
    ("ended", "设定与关系 · 已不再成立", ENDED_HEADING),
    ("material", "参考资料", SEND_HEADINGS["material"]),
    ("note", "笔记", SEND_HEADINGS["note"]),
    ("passage", "选区邻近", SEND_HEADINGS["passage"]),
    ("beats", "节拍进度", SEND_HEADINGS["beats"]),
    ("cast", "此刻在场的人", SEND_HEADINGS["cast"]),
)
_HEADING_OF = {heading: (section_id, title) for section_id, title, heading in CONTEXT_SECTIONS}

# 这一轮那一段 instructions 的几块（`agent.dispatch` 的 `round_parts`）。
ROUND_PART_TITLES = {
    "title": "书名", "focus": "焦点", "lock": "锁定", "global_lock": "全局锁定", "write_on_draft": "起草即写",
    "recap": "前情提要", "context": "上下文清单", "forced_skills": "点名的技能", "direction": "选定的方向",
    "reroll": "继续抽卡", "approval": "交接单批准", "pending": "待批准的交接单", "outcomes": "提议结局",
}


def _sized(text: str, **extra: Any) -> dict[str, Any]:
    return {**extra, "text": text, "chars": len(text), "tokens": estimate_tokens(text)}


def _has_collab(package: str | Path) -> bool:
    return (Path(package).expanduser().resolve() / "collab.sqlite3").is_file()


def _masked(package: str | Path, value: Any) -> Any:
    return mask_keys(value, known_keys(package))


def context_sections(context_text: str) -> list[dict[str, Any]]:
    """上下文清单按抬头那一行分段（抬头一字不差、独占一行才算）；第一个抬头之前有字的，算一段「其他」。每段的字带着抬头。"""
    sections: list[dict[str, Any]] = []
    current: tuple[str, str] | None = None
    lines: list[str] = []

    def flush() -> None:
        text = "\n".join(lines).strip("\n")
        if text:
            section_id, title = current or ("other", "其他")
            sections.append(_sized(text, id=section_id, title=title))

    for line in context_text.split("\n"):
        if line in _HEADING_OF:
            flush()
            current, lines = _HEADING_OF[line], [line]
        else:
            lines.append(line)
    flush()
    return sections


def _round_numbers(conn: sqlite3.Connection, thread_id: str) -> tuple[list[sqlite3.Row], dict[str, int]]:
    """这条对话全部轮次（含已删除的，按先后），和显示中的轮次的号（从 1 数，同协作栏、同压缩摘要的「第几轮」）。"""
    rows = conn.execute(
        "SELECT id, created_at, user_message, messages_json, focus_json, deleted_at FROM round WHERE thread_id=? ORDER BY created_at, rowid",
        (thread_id,),
    ).fetchall()
    numbers: dict[str, int] = {}
    for row in rows:
        if row["deleted_at"] is None:
            numbers[str(row["id"])] = len(numbers) + 1
    return rows, numbers


def _record_state(row: sqlite3.Row | None) -> str:
    if row is None:
        return "before"
    return {NOT_SENT: "not_sent", RECORDED: "recorded"}.get(int(row["sent"]), "unrecorded")


def debug_threads(package: str | Path) -> dict[str, Any]:
    """这本书的全部对话（显示中、已归档、已删除，最近说过的在前，同「协作对话管理」），加这本书一共几条对话、几轮、几轮记下了发出去的那一份。"""
    from .data_migration import app_version

    threads = list_managed_threads(package)
    rounds = recorded = 0
    if _has_collab(package):
        with closed_after(_connect(package)) as conn:
            rounds = int(conn.execute("SELECT COUNT(*) FROM round").fetchone()[0])
            recorded = int(conn.execute("SELECT COUNT(*) FROM round_request WHERE sent=?", (RECORDED,)).fetchone()[0])
    info = {"version": app_version(), "book": Path(package).name, "threadCount": len(threads), "roundCount": rounds,
            "recordedRoundCount": recorded}
    return _masked(package, {"info": info, "threads": threads})


def debug_rounds(package: str | Path, thread_id: str) -> dict[str, Any]:
    """一条对话的轮次（含已删除的，按先后）：第几轮、时间、作者那句话（截前 80 字）、怎么结束的、压进摘要了没有、发出去的那一份记下了没有。
    没有这条对话抛 `CollaborationNotFound`。"""
    if not _has_collab(package):
        raise CollaborationNotFound(thread_id)
    with closed_after(_connect(package)) as conn:
        thread = conn.execute("SELECT id, status FROM thread WHERE id=?", (thread_id,)).fetchone()
        if thread is None:
            raise CollaborationNotFound(thread_id)
        rows, numbers = _round_numbers(conn, thread_id)
        summary = active_summary(conn, thread_id)
        covered = set(json.loads(summary["covered_json"])) if summary is not None else set()
        out = []
        for row in rows:
            round_id = str(row["id"])
            ended = conn.execute("SELECT ended FROM round_end WHERE round_id=?", (round_id,)).fetchone()
            record = conn.execute("SELECT sent FROM round_request WHERE round_id=?", (round_id,)).fetchone()
            state = _record_state(record)
            message = str(row["user_message"])
            out.append({
                "roundId": round_id, "number": numbers.get(round_id), "createdAt": row["created_at"],
                "userMessage": message if len(message) <= 80 else message[:80] + "…",
                "ended": None if ended is None else ended["ended"],
                "deleted": row["deleted_at"] is not None or thread["status"] == "deleted",
                "compressed": round_id in covered,
                "recorded": state, "recordNote": RECORD_NOTES[state],
            })
    return _masked(package, {"threadId": thread_id, "status": thread["status"], "rounds": out})


def _part_view(part: dict[str, Any]) -> dict[str, Any]:
    """消息里的一块，调试页要的那几格：种类、字（用户的话、回复、思考、工具回包）、工具名、参数、调用 id。"""
    kind = str(part.get("part_kind", ""))
    view: dict[str, Any] = {"kind": kind}
    content = part.get("content")
    if content is not None:
        view["content"] = content
    for source, target in (("tool_name", "toolName"), ("args", "args"), ("tool_call_id", "callId")):
        if part.get(source) is not None:
            view[target] = part[source]
    text = content if isinstance(content, str) else json.dumps(content, ensure_ascii=False) if content is not None else ""
    args = part.get("args")
    text += args if isinstance(args, str) else json.dumps(args, ensure_ascii=False) if args is not None else ""
    view["chars"], view["tokens"] = len(text), estimate_tokens(text)
    return view


def _message_view(message: dict[str, Any]) -> dict[str, Any]:
    parts = [_part_view(part) for part in message.get("parts", []) if isinstance(part, dict)]
    return {"kind": message.get("kind"), "parts": parts, "chars": sum(one["chars"] for one in parts),
            "tokens": sum(one["tokens"] for one in parts)}


def _split_lead(text: str) -> tuple[str | None, str | None]:
    """历史第一段作者那句话前面那一块（`collab._history_rounds` 的 `lead`）：开场盘点，压过的后面接着摘要（`SUMMARY_LEAD` 起）。"""
    at = text.find(SUMMARY_LEAD)
    if at < 0:
        return text, None
    return text[:at].strip("\n") or None, text[at:]


def _history_view(conn: sqlite3.Connection, record: sqlite3.Row, numbers: dict[str, int],
                  messages: dict[str, Any]) -> dict[str, Any]:
    """重发的历史（`round_request.history_json`）按轮分开。第一段作者那句话前面那一块拆成开场盘点、压缩摘要两块单列；摘要给程序写的、模型归纳的
    两块原文（`thread_summary` 那一行）和压进去的是第几到第几轮。"""
    groups = json.loads(record["history_json"])
    rounds: list[dict[str, Any]] = []
    opening = summary_sent = None
    for index, group in enumerate(groups):
        views = [_message_view(messages[digest]) for digest in group.get("messages", []) if digest in messages]
        if index == 0 and views:
            first = views[0]
            users = [part for part in first["parts"] if part["kind"] == "user-prompt" and isinstance(part.get("content"), str)]
            if len(users) >= 2:
                lead = users[0]
                opening, summary_sent = _split_lead(lead["content"])
                lead["lead"] = True
        round_id = group.get("roundId")
        rounds.append({"roundId": round_id, "number": numbers.get(round_id) if isinstance(round_id, str) else None, "messages": views,
                       "chars": sum(one["chars"] for one in views), "tokens": sum(one["tokens"] for one in views)})
    summary = None
    if record["summary_id"] is not None:
        row = conn.execute("SELECT * FROM thread_summary WHERE id=?", (record["summary_id"],)).fetchone()
        if row is not None:
            summary = {"summaryId": row["id"], "firstRound": row["first_round"], "lastRound": row["last_round"],
                       "coveredRoundIds": json.loads(row["covered_json"]),
                       "programBlock": _sized(str(row["program_block"])), "aiBlock": _sized(str(row["ai_block"])),
                       "sent": None if summary_sent is None else _sized(summary_sent)}
    return {"opening": None if opening is None else _sized(opening), "summary": summary, "rounds": rounds,
            "chars": sum(one["chars"] for one in rounds), "tokens": sum(one["tokens"] for one in rounds)}


def _tool_view(tool: dict[str, Any]) -> dict[str, Any]:
    text = f"{tool.get('name', '')}{tool.get('description', '')}{json.dumps(tool.get('parameters'), ensure_ascii=False)}"
    return {**tool, "chars": len(text), "tokens": estimate_tokens(text)}


def debug_round(package: str | Path, round_id: str) -> dict[str, Any]:
    """一轮发给 AI 的全部内容，分好七块（模块说明）。没有这一轮抛 `CollaborationNotFound`。"""
    if not _has_collab(package):
        raise CollaborationNotFound(round_id)
    with closed_after(_connect(package)) as conn:
        row = conn.execute("SELECT * FROM round WHERE id=?", (round_id,)).fetchone()
        if row is None:
            raise CollaborationNotFound(round_id)
        thread_id = str(row["thread_id"])
        thread = conn.execute("SELECT status FROM thread WHERE id=?", (thread_id,)).fetchone()
        _, numbers = _round_numbers(conn, thread_id)
        view = _round_view(conn, row, thread_status=str(thread["status"]), include_deleted=True)
        first_request = conn.execute("SELECT * FROM round_first_request WHERE round_id=?", (round_id,)).fetchone()
        tool_rows = conn.execute("SELECT tool_name, arguments_json, result_json FROM tool_call WHERE round_id=? ORDER BY id",
                                 (round_id,)).fetchall()
        record = conn.execute("SELECT * FROM round_request WHERE round_id=?", (round_id,)).fetchone()
        # 起标题那一次（作者 11-18）：单独一段，不和主请求混在一起，用量也不算进 `overview.usage`。
        title_request = title_request_view(conn, round_id)
        state = _record_state(record)
        fixed = messages = None
        if state == "recorded":
            assert record is not None
            fixed = conn.execute("SELECT * FROM request_fixed WHERE hash=?", (record["fixed_hash"],)).fetchone()
            wanted = [digest for group in json.loads(record["history_json"]) for digest in group.get("messages", [])]
            wanted += json.loads(record["request_json"])
            messages = {}
            for digest in dict.fromkeys(wanted):
                found = conn.execute("SELECT message_json FROM request_message WHERE hash=?", (digest,)).fetchone()
                if found is not None:
                    messages[digest] = json.loads(found["message_json"])
            history = _history_view(conn, record, numbers, messages)
    context_text = str(view["contextText"])
    overview = {
        "createdAt": row["created_at"], "model": view["model"], "mode": view["mode"], "usage": view["usage"], "writer": view["writer"],
        "persona": view["persona"], "auto": view["auto"], "ended": view["ended"],
        "firstRequest": None if first_request is None else {
            "estimatedTokens": first_request["estimated_tokens"], "historyTokens": first_request["history_tokens"],
            "fixedTokens": first_request["fixed_tokens"], "inputTokens": first_request["input_tokens"],
            "outputTokens": first_request["output_tokens"]},
    }
    round_parts: list[dict[str, Any]] = []
    system_prompt = tools = history_out = request_messages = None
    if state == "recorded" and fixed is not None and messages is not None and record is not None:
        round_instructions = [str(one) for one in json.loads(record["round_instructions_json"])]
        parts = [one for one in json.loads(record["round_parts_json"]) if isinstance(one, dict)]
        # 拼回去要逐字是发出去的那一段才分（`agent.dispatch` 的 `round_text`）；对不上就整段一块。
        if parts and "\n".join(str(one.get("text", "")) for one in parts) in round_instructions:
            round_parts = [_sized(str(one.get("text", "")), id=one.get("id"), title=ROUND_PART_TITLES.get(str(one.get("id")), str(one.get("id"))))
                           for one in parts]
        system_prompt = {
            "fixed": [_sized(text) for text in json.loads(fixed["system_prompt_json"])],
            "instructions": [_sized(text) for text in json.loads(fixed["instructions_json"])],
            "roundInstructions": [_sized(text) for text in round_instructions],
        }
        tools = [_tool_view(tool) for tool in json.loads(fixed["tools_json"])]
        history_out = history
        request_messages = [_message_view(messages[digest]) for digest in json.loads(record["request_json"]) if digest in messages]
    context = {**_sized(context_text), "sections": context_sections(context_text),
               # 这一轮那一段 instructions 里上下文清单以外的几块（焦点、前情提要、点名的技能、方向……）；旧轮没有。
               "roundParts": [part for part in round_parts if part["id"] != "context"]}
    this_round = {
        "userMessage": view["userMessage"], "quote": view["quote"], "forcedSkills": view["forcedSkills"],
        # 这一轮第一次请求里作者那一条（发出去的样子：开场、引用都在里面）；旧轮没有。
        "request": request_messages,
        "segments": view["segments"], "assistantText": view["assistantText"], "writer": view["writer"],
        "proposals": [call for call in (_proposal(tool) for tool in tool_rows) if call is not None],
    }
    raw = {
        "round": {key: value for key, value in dict(row).items() if key != "messages_json"},
        "messages": json.loads(row["messages_json"]),
        "toolCalls": [{"name": tool["tool_name"], "arguments": json.loads(tool["arguments_json"]),
                       "result": json.loads(tool["result_json"])} for tool in tool_rows],
        "contextText": context_text,
        "request": None if record is None else {
            "sent": record["sent"], "fixedHash": record["fixed_hash"], "summaryId": record["summary_id"],
            "recordedAt": record["recorded_at"],
            "fixed": None if fixed is None else {"systemPrompts": json.loads(fixed["system_prompt_json"]),
                                                 "instructions": json.loads(fixed["instructions_json"]),
                                                 "tools": json.loads(fixed["tools_json"])},
            "roundInstructions": json.loads(record["round_instructions_json"]),
            "roundParts": json.loads(record["round_parts_json"]),
            "history": [{"roundId": group.get("roundId"), "messages": [(messages or {}).get(digest) for digest in group.get("messages", [])]}
                        for group in json.loads(record["history_json"])],
            "request": [(messages or {}).get(digest) for digest in json.loads(record["request_json"])],
        },
    }
    out = {
        "roundId": round_id, "threadId": thread_id, "number": numbers.get(round_id),
        "deleted": bool(view.get("deleted")), "recorded": state, "recordNote": RECORD_NOTES[state],
        "overview": overview, "systemPrompt": system_prompt, "tools": tools, "context": context,
        "history": history_out, "thisRound": this_round, "raw": raw, "titleRequest": title_request,
    }
    return _masked(package, out)


def _proposal(tool: sqlite3.Row) -> dict[str, Any] | None:
    """这一轮提进清单的一条（工具回包里带 `item` 的那几次）：哪个工具、哪一条（id、种类）、回包那一句。"""
    try:
        result = json.loads(tool["result_json"])
    except ValueError:
        return None
    item = result.get("item") if isinstance(result, dict) else None
    if not isinstance(item, dict):
        return None
    return {"tool": tool["tool_name"], "itemId": item.get("id"), "kind": item.get("kind"), "message": result.get("message")}


__all__ = ["KEY_MASK", "RECORD_NOTES", "context_sections", "debug_round", "debug_rounds", "debug_threads"]
