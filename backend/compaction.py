"""长对话压缩（单 33 第二步 ③ 三条线 + ⑤ 压缩，作者 11-10 批；方案原文 `orders/exp-batch13-plan.md`「单 33」③⑤，合同 `contracts/long-chat-2.json`）。

- **三条线**（`lines_for`）：提示线 = 留给历史的空间（窗口 − 固定那一截）的 50%（不超过 8 万）；自动线 = 70%（不超过 12 万）；控制线 = 25%（不超过
  4 万）。拿来比的是能压的那几轮（`context_length.thread_length` 的 `tokens`），提示 / 自动压还要真能压掉几轮（作者 11-14，单子 order-compaction-fix）。
  ~~基数是整个窗口、比整份请求~~。测试里改常数调小；e2e 起后端时用 `NAVELSTAR_CHAT_LINES=提示,自动,控制`（token）。
- **什么时候压**（`start`）：一轮说完、这条对话过了自动线 → 后台压（`after_round`，作者看回答时做完，下一句不等）；全自动模式同一条路（前端在两步之间看
  `compaction.running` 等它）；一轮因为对话本身太长失败（`run_errors.THREAD_TOO_LONG`）→ 马上压（前端等它压完把那一句重发一次，只一次）；作者手动随时
  （正在回答时不行）。同一条对话同时只压一次（`_RUNNING`）；开压之前等这条对话正在跑的那一轮跑完（同 `agent._settle_previous_rounds` 那一类等法），
  压的期间作者又发了一句 → 这次不换。
- **切哪**（`choose_cut`）：只在压的那一下切，两次压之间新轮次照常往后接。从最新一轮往前，按瘦身后的大小（校准过）累加，再加一轮就超控制线时停；
  最新那一轮一定留，哪怕它一轮就超线。边界只落在两轮之间。再压：只在上一份摘要后面那几轮里切，摘要管的范围往后延。
- **摘要两块**：程序写的（`program_block`，不经 AI，每次从原始记录重算：被压的每一轮作者原话逐字、读过什么、提议现读、方向 / 交接单 / 全自动）；
  AI 归纳的（`_ai_block`，用这条对话最近那一轮的模型；再压时在上一份 AI 块后面补写新压进去的那几轮，不做「摘要的摘要」）。
- **校验**（不换的几种，`thread_compaction` 记下为什么，前端提示里说一句）：没明显变短（摘要比它替下的那一截的 `SHRINK_RATIO` 还长）、AI 块里的提议编号
  或章名对不上、生成失败 / 超时、这期间作者又发了一句。
- **存**：`collab.thread_summary`（messages_json 一个字不动），重发时 `collab.load_history_rounds` 换上它。撤回压缩 = 那一份 undone，下一轮又整段发。
  压进去的某一轮被删了 → 那一份作废（`collab._rounds_visibility_changed`）。
"""
from __future__ import annotations

import asyncio
import json
import math
import os
import re
import threading
import time
import uuid
from collections.abc import Callable, Mapping, Sequence
from pathlib import Path
from typing import Any

from . import spend
from .collab import (
    _connect,
    _now,
    _package_key,
    active_summary,
    load_history_rounds,
    running_rounds,
    summary_text,
)
from .context_length import (
    RequestSize,
    calibration,
    context_window,
    estimate_messages,
    estimate_tokens,
    history_budget,
)
from .history_pointers import ItemState, item_line
from .storage import closed_after

PROMPT_RATIO, PROMPT_CAP = 0.5, 80_000
AUTO_RATIO, AUTO_CAP = 0.7, 120_000
CONTROL_RATIO, CONTROL_CAP = 0.25, 40_000
LINES_ENV = "NAVELSTAR_CHAT_LINES"
# 摘要（程序块 + AI 块，按字估）比它替下的那一截（那几轮瘦身后的大小 + 上一份摘要）的这个比例还长 → 没明显变短，不换。
SHRINK_RATIO = 0.6
# 开压之前最多等这条对话正在跑的那一轮多久（秒）；等不到这次就不压。
SETTLE_SECONDS = 120.0
# AI 那一块最多等多久（秒）。
AI_TIMEOUT_SECONDS = 300.0
# 作者原话长过这么多字（贴了大段正文）：程序块里只留开头、结尾，写明原话多少字、要看读第几轮。
AUTHOR_WORDS_MAX = 600
AUTHOR_HEAD, AUTHOR_TAIL = 300, 150
# 喂给 AI 那一块的记录里，一个工具回包最多留多少字。
TRANSCRIPT_RESULT_CHARS = 300
# `read_earlier_rounds` 一次最多读几轮、AI 的话每一轮最多多少字。
EARLIER_MAX_ROUNDS = 5
EARLIER_TEXT_CHARS = 6_000
OUTCOMES = ("replaced", "nothing", "not_shorter", "mismatch", "failed", "interrupted")
# 压不了（`choose_cut` 回 0：最新一轮一定留、前面几轮加起来还没到控制线，或者只有一轮）时记下、前端照原样说的那一句（作者 11-14，单子
# order-compaction-fix 第 6 条）。~~「对话较短，暂无可压缩的轮次。」~~：固定那一截大时作者明明觉得很长，「较短」不是实话。
NOTHING_TO_COMPRESS = "暂无可压缩的轮次：之前的对话内容还不多。"
REASONS = ("auto", "manual", "too_long")

_RUNNING: set[tuple[str, str]] = set()
_RUNNING_LOCK = threading.Lock()
_UUID = re.compile(r"\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b")
_CHAPTER = re.compile(r"章「([^」]+)」")

SUMMARY_INSTRUCTIONS = (
    "你在整理一条长对话的前面几轮，给以后接着这条对话的你自己看。只写下面五样，每一条注明是第几轮：\n"
    "1. 作者定下的要求和偏好；\n2. 商量定的结论、否掉的方案和为什么；\n3. 正在做的事做到哪了、下一步；\n4. 你问了作者、作者还没答的问题；\n"
    "5. 对书的判断：只记「第几轮谈过什么」，不当成事实。\n"
    "规矩：拿不准的写「不确定」；不复述正文、不抄设定原文；提到提议用它的编号（记录里给的那一串），提到章节写成 章「章名」；不写这五样以外的东西。"
)


def lines_for(space: int) -> dict[str, int]:
    """三条线（token）：`{prompt, auto, control}`。`NAVELSTAR_CHAT_LINES` 给了（三个整数，逗号隔开）就用它。

    基数是窗口里**留给历史的空间**（窗口 − 固定那一截，`context_length.history_budget`；作者 11-14，单子 order-compaction-fix），比的是能压的
    那几轮（`thread_length` 的 `tokens`）。~~基数是整个窗口、比的是整份请求~~：固定那一截压缩动不了，算进去就会提示一个压不了的按钮。"""
    override = os.getenv(LINES_ENV)
    if override:
        try:
            prompt, auto, control = (int(one) for one in override.split(","))
            return {"prompt": prompt, "auto": auto, "control": control}
        except ValueError:
            pass
    return {"prompt": min(int(space * PROMPT_RATIO), PROMPT_CAP), "auto": min(int(space * AUTO_RATIO), AUTO_CAP),
            "control": min(int(space * CONTROL_RATIO), CONTROL_CAP)}


def choose_cut(sizes: Sequence[int], control: int) -> int:
    """从最新一轮往前按大小累加，再加一轮就超控制线时停；最新那一轮一定留。回前面压掉几轮（0 = 不压）。"""
    if not sizes:
        return 0
    total, keep = sizes[-1], 1
    for size in reversed(sizes[:-1]):
        if total + size > control:
            break
        total += size
        keep += 1
    return len(sizes) - keep


def _key(package: str | Path, thread_id: str) -> tuple[str, str]:
    return (_package_key(package), thread_id)


def is_running(package: str | Path, thread_id: str) -> bool:
    with _RUNNING_LOCK:
        return _key(package, thread_id) in _RUNNING


def _visible(conn: Any, thread_id: str) -> list[Any]:
    return list(conn.execute(
        "SELECT id, created_at, user_message, messages_json FROM round WHERE thread_id=? AND deleted_at IS NULL ORDER BY created_at, rowid",
        (thread_id,),
    ).fetchall())


def _record(package: str | Path, thread_id: str, outcome: str, reason: str, detail: str | None) -> dict[str, Any]:
    at = _now()
    with closed_after(_connect(package)) as conn:
        # 成了一次（不论哪一路）：自动压缩连着失败的次数清零（AITRUST 第 4 条）。别的结局不动那两格，由 `note_auto_failure` 记。
        reset = ", auto_failures=0, auto_failed_tokens=NULL" if outcome == "replaced" else ""
        conn.execute(
            "INSERT INTO thread_compaction(thread_id,outcome,reason,detail,at) VALUES(?,?,?,?,?) "
            "ON CONFLICT(thread_id) DO UPDATE SET outcome=excluded.outcome, reason=excluded.reason, detail=excluded.detail, at=excluded.at"
            + reset,
            (thread_id, outcome, reason, detail, at),
        )
        conn.commit()
    return {"outcome": outcome, "reason": reason, "detail": detail, "at": at}


# 自动压缩失败以后（AITRUST 第 4 条，作者 12-22「全部修改。」）：~~过了自动线、压缩失败，下一轮收尾又起一次~~——实测 7 轮发了 6 次，每次都花钱。
# 现在：同一段内容失败过就不再自动压；能压的那几轮又长了一截（`AUTO_RETRY_GROWTH` 条控制线：新压进去的至少有压完要留下的那一截那么长，摘要才有新东西
# 可写，同一段再压一次大概率同样失败）再试一次；连续 `AUTO_FAILURES_TO_STOP` 次失败就停，等作者手动点「压缩」。作者看得见的照旧是最近那一次的
# 「压缩未完成：…」（`state` 的 `last`，后面不再自动压，它就一直在）。成功一次就清零（`_record`）。记在协作库里，重启程序不清零。作者手动压、对话
# 太长那一路（too_long）不受限制，它们的失败也不算进来。
AUTO_FAILED_OUTCOMES = frozenset({"failed", "not_shorter", "mismatch"})
AUTO_FAILURES_TO_STOP = 2
AUTO_RETRY_GROWTH = 1.0


def _auto_failures(package: str | Path, thread_id: str) -> tuple[int, int | None]:
    with closed_after(_connect(package)) as conn:
        row = conn.execute("SELECT auto_failures, auto_failed_tokens FROM thread_compaction WHERE thread_id=?", (thread_id,)).fetchone()
    if row is None:
        return 0, None
    return int(row[0] or 0), None if row[1] is None else int(row[1])


def note_auto_failure(package: str | Path, thread_id: str, tokens: int) -> None:
    """自动那一路压失败了（`AUTO_FAILED_OUTCOMES`）：连着失败的次数加一，记下这时能压的那几轮多长。"""
    with closed_after(_connect(package)) as conn:
        conn.execute("UPDATE thread_compaction SET auto_failures=auto_failures+1, auto_failed_tokens=? WHERE thread_id=?", (tokens, thread_id))
        conn.commit()


def auto_allowed(package: str | Path, thread_id: str, length: Mapping[str, Any]) -> bool:
    """这一次还能不能自动压（`worth_auto` 之外的那一道）：没失败过照旧；失败过一次，能压的那几轮比那时多出 `AUTO_RETRY_GROWTH` 条控制线才再试；
    连着失败 `AUTO_FAILURES_TO_STOP` 次就不再自动压。"""
    failures, at_tokens = _auto_failures(package, thread_id)
    if failures == 0:
        return True
    if failures >= AUTO_FAILURES_TO_STOP:
        return False
    grown = int(length["tokens"]) - int(at_tokens or 0)
    return grown >= AUTO_RETRY_GROWTH * int(length["lines"]["control"])


# —— 程序写的那一块 ——

def _author_words(number: int, words: str) -> str:
    if len(words) <= AUTHOR_WORDS_MAX:
        return words
    return f"{words[:AUTHOR_HEAD]}……{words[-AUTHOR_TAIL:]}（原话 {len(words)} 字，要看全文用 read_earlier_rounds 读第 {number} 轮）"


def _compact_args(args: Any) -> str:
    if not isinstance(args, Mapping):
        return ""
    shown = []
    for key, value in args.items():
        if isinstance(value, (bool, int, float)) or (isinstance(value, str) and len(value) <= 40):
            shown.append(f"{key}={value}")
    return "，".join(shown)


def program_block(package: str | Path, thread_id: str, covered: Sequence[str]) -> str:
    """程序写的那一块：被压的每一轮（`covered`，按先后，第 1 轮起）作者原话逐字、读过什么、提议（现读清单里的记录）、方向 / 交接单 / 全自动。
    不经 AI；只看库里存的，同样的记录每次一样。"""
    from .agent import READ_BUDGET_TOOLS

    number = {round_id: index + 1 for index, round_id in enumerate(covered)}
    marks = ",".join("?" for _ in covered)
    with closed_after(_connect(package)) as conn:
        words = {str(row["id"]): str(row["user_message"]) for row in conn.execute(
            f"SELECT id, user_message FROM round WHERE id IN ({marks})", tuple(covered))}
        reads: dict[str, list[str]] = {}
        for row in conn.execute(f"SELECT round_id, tool_name, arguments_json FROM tool_call WHERE round_id IN ({marks}) ORDER BY id",
                                tuple(covered)):
            if row["tool_name"] in READ_BUDGET_TOOLS:
                try:
                    args = json.loads(row["arguments_json"])
                except ValueError:
                    args = {}
                reads.setdefault(str(row["round_id"]), []).append(f"{row['tool_name']}（{_compact_args(args)}）")
        tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        items: dict[str, list[str]] = {}
        if {"change_item", "change_set"} <= tables:
            for row in conn.execute(
                f"SELECT s.round_id, i.id, i.kind, i.position, i.target_json, i.payload_json, i.base_json, i.status, i.edited_by_author, "
                f"i.outcome_note FROM change_item i JOIN change_set s ON s.id=i.set_id WHERE s.round_id IN ({marks}) "
                f"ORDER BY s.created_at, i.position", tuple(covered),
            ):
                view = {"id": str(row["id"]), "kind": str(row["kind"]), "position": int(row["position"]),
                        "target": json.loads(row["target_json"]), "payload": json.loads(row["payload_json"]), "base": json.loads(row["base_json"])}
                state = ItemState(str(row["status"]), bool(row["edited_by_author"]), row["outcome_note"])
                items.setdefault(str(row["round_id"]), []).append(item_line(view, state, head=f"第 {number[str(row['round_id'])]} 轮的提议"))
        directions = [(str(row["round_id"]), str(row["label"]), row["choice"]) for row in conn.execute(
            f"SELECT round_id, label, choice FROM round_quote WHERE kind='direction' AND round_id IN ({marks})", tuple(covered))]
        handoffs = [(str(row["created_round_id"]), str(row["id"]), str(row["status"])) for row in conn.execute(
            f"SELECT id, created_round_id, status FROM handoff WHERE created_round_id IN ({marks}) ORDER BY rowid", tuple(covered))]
        autos = sorted(number[str(row["round_id"])] for row in conn.execute(
            f"SELECT round_id FROM round_auto WHERE round_id IN ({marks})", tuple(covered)))
    lines = ["一、作者原话（逐字）"]
    lines += [f"第 {number[one]} 轮：{_author_words(number[one], words.get(one, ''))}" for one in covered]
    lines.append("二、读过什么（书可能改过，要用就重读）")
    lines += [f"第 {number[one]} 轮：" + "；".join(reads[one]) for one in covered if one in reads] or ["（没读）"]
    lines.append("三、提议（现读清单里的记录）")
    lines += [line for one in covered for line in items.get(one, [])] or ["（没提）"]
    lines.append("四、方向、交接单、全自动")
    rest = [f"第 {number[round_id]} 轮：作者照方向「{label}」接着说" + ("" if choice else "（选的是「其他：我自己说」）")
            for round_id, label, choice in sorted(directions, key=lambda one: number[one[0]])]
    rest += [f"交接单 {handoff_id}：第 {number[round_id]} 轮起草，现在是 {status}" for round_id, handoff_id, status in handoffs]
    if autos:
        rest.append("全自动替作者发的：第 " + "、".join(str(one) for one in autos) + " 轮")
    lines += rest or ["（没有）"]
    return "\n".join(lines)


# —— AI 归纳的那一块 ——

def _transcript(rounds: Sequence[Sequence[Any]], numbers: Sequence[int]) -> str:
    """喂给 AI 的那几轮（瘦身、指针之后的重发那一份），写成纯文字：作者的话、AI 的话、调了什么工具（参数、回包开头几百字）。"""
    out: list[str] = []
    for number, messages in zip(numbers, rounds, strict=True):
        out.append(f"—— 第 {number} 轮 ——")
        for message in messages:
            for part in getattr(message, "parts", ()):
                kind = getattr(part, "part_kind", None)
                if kind == "user-prompt" and isinstance(part.content, str):
                    if not part.content.startswith(("开场盘点（", "压缩摘要（")):
                        out.append(f"作者：{part.content}")
                elif kind == "text":
                    out.append(f"AI：{part.content}")
                elif kind == "tool-call":
                    out.append(f"（调用 {part.tool_name}：{part.args_as_json_str()[:TRANSCRIPT_RESULT_CHARS]}）")
                elif kind == "tool-return":
                    out.append(f"（{part.tool_name} 回：{part.model_response_str()[:TRANSCRIPT_RESULT_CHARS]}）")
                elif kind == "retry-prompt":
                    out.append("（那一次调用没成，模型改了重来）")
    return "\n".join(out)


def _choice_of(package: str | Path, thread_id: str) -> dict[str, Any] | None:
    """这条对话最近那一轮用的模型（`round_model`），拼成 `agent.configured_model` 认的 choice；没记过是 `None`（照全局设置）。"""
    with closed_after(_connect(package)) as conn:
        row = conn.execute(
            "SELECT m.profile_id, m.model, m.reasoning_effort FROM round r JOIN round_model m ON m.round_id=r.id "
            "WHERE r.thread_id=? AND r.deleted_at IS NULL ORDER BY r.created_at DESC, r.rowid DESC LIMIT 1", (thread_id,),
        ).fetchone()
    if row is None or not row["profile_id"] or not row["model"]:
        return None
    return {"model": f"{row['profile_id']}:{row['model']}", "reasoningEffort": row["reasoning_effort"]}


def summary_model(choice: dict[str, Any] | None) -> Any:
    """AI 那一块用的模型：这条对话最近那一轮的那一个（`_choice_of`），照 `agent.configured_model` 建（测试、e2e 换掉 `agent.configured_model` 也换得到）。"""
    from . import agent as agent_module

    return agent_module.configured_model(choice)


async def _ai_block(package: str | Path, thread_id: str, rounds: Sequence[Sequence[Any]], numbers: Sequence[int],
                    previous: str | None) -> tuple[str, dict[str, Any], str | None]:
    """这条对话的模型归纳新压进去的那几轮：回（这一块的字，用量，模型名）。`previous` 是上一份 AI 块：在它后面补写，不改写它。"""
    from pydantic_ai import Agent

    choice = _choice_of(package, thread_id)
    model = summary_model(choice)
    if model is None:
        raise RuntimeError("没有能用的模型")
    first, last = numbers[0], numbers[-1]
    ask = [f"下面是这条对话第 {first}–{last} 轮的记录。"]
    if previous:
        ask.append(f"前面第 1–{first - 1} 轮已经整理过（下面「上一份」），这一次只补写第 {first}–{last} 轮的，不重复、不改写上一份。\n上一份：\n{previous}")
    ask.append(_transcript(rounds, numbers))
    result = await asyncio.wait_for(Agent(model, instructions=SUMMARY_INSTRUCTIONS).run("\n\n".join(ask)), AI_TIMEOUT_SECONDS)
    # 用量（EXPORTUSE）：问了模型就记一行，换不换得上（太长、对不上书、中途改了）都花了钱。`thread_summary` 那几格照旧（只有换上的那一份有）。
    profile_id = str(choice["model"]).split(":", 1)[0] if choice is not None and ":" in str(choice.get("model") or "") else None
    await asyncio.to_thread(spend.record, package, "compaction", spend.model_name_of(model), result.all_messages(), profile_id=profile_id)
    usage = result.usage
    reported = bool(usage.input_tokens or usage.output_tokens)
    text = str(result.output).strip()
    combined = f"{previous}\n{text}" if previous else text
    return combined, {
        "inputTokens": int(usage.input_tokens) if reported else None,
        "outputTokens": int(usage.output_tokens) if reported else None,
        "cacheReadTokens": int(usage.cache_read_tokens or 0) if reported else None,
    }, str(getattr(model, "model_name", "") or "") or None


def _mismatches(package: str | Path, thread_id: str, text: str) -> list[str]:
    """AI 那一块里对不上书的：提议编号不是这条对话的、章名书里没有的（`章「…」`）。"""
    from .storage import load_work

    found: list[str] = []
    with closed_after(_connect(package)) as conn:
        tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        known = set()
        if {"change_item", "change_set"} <= tables:
            known = {str(row[0]) for row in conn.execute(
                "SELECT i.id FROM change_item i JOIN change_set s ON s.id=i.set_id WHERE s.thread_id=?", (thread_id,))}
    found += [f"编号 {one}" for one in sorted(set(_UUID.findall(text)) - known)]
    titles = set(_CHAPTER.findall(text))
    if titles:
        chapters = {str(one.get("title") or "") for one in load_work(package).get("chapters", [])}
        found += [f"章「{one}」" for one in sorted(titles - chapters)]
    return found


# —— 压 ——

def _failure_sentence(error: BaseException) -> str:
    from .run_errors import RUN_ERROR_SENTENCES, run_error_code

    code = run_error_code(error) if isinstance(error, Exception) else None
    if isinstance(error, asyncio.TimeoutError):
        return "模型响应超时。"
    return RUN_ERROR_SENTENCES.get(code or "", "模型返回错误。")


def compact_now(package: str | Path, thread_id: str, reason: str, still_needed: Callable[[], bool] | None = None) -> dict[str, Any]:
    """压一次（同步；后台那一路在线程里调它）：回 `thread_compaction` 那一份（`{outcome, reason, detail, at}`）；这条对话已经在压是
    `{outcome: "busy"}`（不记）。`still_needed`（自动那一路给）：拿到「正在压」以后再问一次还要不要压，不要了回 `{outcome: "not_needed"}`（不记，
    只在后台线程里用，不进回包）。"""
    key = _key(package, thread_id)
    with _RUNNING_LOCK:
        if key in _RUNNING:
            return {"outcome": "busy", "reason": reason, "detail": None, "at": _now()}
        _RUNNING.add(key)
    try:
        if still_needed is not None and not still_needed():
            return {"outcome": "not_needed", "reason": reason, "detail": None, "at": _now()}
        return asyncio.run(_compact(package, thread_id, reason))
    finally:
        with _RUNNING_LOCK:
            _RUNNING.discard(key)


async def _compact(package: str | Path, thread_id: str, reason: str) -> dict[str, Any]:
    deadline = time.monotonic() + SETTLE_SECONDS
    while running_rounds(package, thread_id):
        if time.monotonic() >= deadline:
            return _record(package, thread_id, "interrupted", reason, "对话正在回复，未能压缩。")
        await asyncio.sleep(0.05)
    with closed_after(_connect(package)) as conn:
        snapshot = [str(row["id"]) for row in _visible(conn, thread_id)]
        active = active_summary(conn, thread_id)
    old_covered: list[str] = json.loads(active["covered_json"]) if active is not None else []
    if old_covered != snapshot[:len(old_covered)] or len(old_covered) >= len(snapshot):
        active, old_covered = None, []
    rounds = load_history_rounds(package, thread_id, with_summary=False)
    if len(rounds) != len(snapshot):
        return _record(package, thread_id, "interrupted", reason, "压缩期间对话有变动，未能压缩。")
    from .collab import first_request_size

    record = first_request_size(package, thread_id)
    factor = calibration(record)
    sizes = [math.ceil(factor * estimate_messages(one)) for one in rounds]
    lines = history_budget(_window(package, thread_id), record, factor)["lines"]
    cut = choose_cut(sizes[len(old_covered):], lines["control"])
    if cut == 0:
        return _record(package, thread_id, "nothing", reason, NOTHING_TO_COMPRESS)
    covered = snapshot[:len(old_covered) + cut]
    fresh = range(len(old_covered), len(covered))
    program = program_block(package, thread_id, covered)
    previous = str(active["ai_block"]) if active is not None else None
    try:
        ai, usage, model_name = await _ai_block(package, thread_id, [rounds[index] for index in fresh], [index + 1 for index in fresh],
                                                previous)
    except Exception as exc:  # noqa: BLE001 - 生成失败、超时都是「这次不换」，说人话记下
        return _record(package, thread_id, "failed", reason, _failure_sentence(exc))
    replaced = sum(sizes[:len(covered)]) if active is None else (
        math.ceil(factor * estimate_tokens(summary_text(1, len(old_covered), str(active["program_block"]), previous or "")))
        + sum(sizes[len(old_covered):len(covered)]))
    text = summary_text(1, len(covered), program, ai)
    if math.ceil(factor * estimate_tokens(text)) > SHRINK_RATIO * replaced:
        return _record(package, thread_id, "not_shorter", reason, "摘要没有明显缩短，已保留原对话。")
    wrong = _mismatches(package, thread_id, ai)
    if wrong:
        return _record(package, thread_id, "mismatch", reason, "摘要中有与作品不符的内容（" + "、".join(wrong[:5]) + "），已保留原对话。")
    with closed_after(_connect(package)) as conn:
        conn.execute("BEGIN IMMEDIATE")
        now_ids = [str(row["id"]) for row in _visible(conn, thread_id)]
        if now_ids != snapshot or running_rounds(package, thread_id):
            conn.rollback()
            return _record(package, thread_id, "interrupted", reason, "压缩期间有新消息，已保留原对话。")
        at = _now()
        conn.execute("UPDATE thread_summary SET status='replaced', status_at=? WHERE thread_id=? AND status='active'", (at, thread_id))
        conn.execute(
            "INSERT INTO thread_summary(id,thread_id,status,covered_json,first_round,last_round,program_block,ai_block,reason,model,"
            "input_tokens,output_tokens,cache_read_tokens,created_at) VALUES(?,?,'active',?,?,?,?,?,?,?,?,?,?,?)",
            (uuid.uuid4().hex, thread_id, json.dumps(covered), 1, len(covered), program, ai, reason, model_name,
             usage["inputTokens"], usage["outputTokens"], usage["cacheReadTokens"], at),
        )
        conn.commit()
    return _record(package, thread_id, "replaced", reason, None)


def _window(package: str | Path, thread_id: str) -> dict[str, Any]:
    from .collab import round_model_of_latest

    used = round_model_of_latest(package, thread_id)
    return context_window(*(used or (None, None)))


def worth_auto(length: Mapping[str, Any]) -> bool:
    """后台自动压值不值得起（单子 order-compaction-fix 第 3、4 条）：能压的那几轮过了自动线，**而且**真能压掉几轮，**而且**窗口不是快被固定那一截
    占满（`tightWindow`）。~~只看过没过自动线~~：压不了的也起一次线程、记一次「nothing」。窗口快占满时三条线都几乎是 0，每一轮都会起一次 AI 摘要，
    问题在窗口不在对话——这时同提示一样不自动压，作者手动压、因为对话本身太长失败那一路（reason too_long）照旧。"""
    return bool(length["tokens"] >= length["lines"]["auto"] and length["compressibleRounds"] > 0 and length["tightWindow"] is None)


def start(package: str | Path, thread_id: str, reason: str) -> bool:
    """在后台压一次（一个线程，自己的事件循环）。这条对话已经在压就不另起，回 `False`。"""
    if is_running(package, thread_id):
        return False
    threading.Thread(target=compact_now, args=(str(package), thread_id, reason), daemon=True, name=f"compact-{thread_id}").start()
    return True


def after_round(package: str | Path, thread_id: str, last_request: RequestSize | None, selection: Mapping[str, Any] | None) -> None:
    """一轮说完（划掉在跑之后）：这条对话能压的那几轮过了自动线、又真能压掉几轮，就在后台压（细量、判、压都在那个线程里，不挡这一轮收尾）。

    先拿这一轮最后一次请求按字估的（`last_request`，内存里现成的）粗看一眼：它不是固定那一截的部分（`total − fixed`）比下一轮能压的那几轮只大不小，
    连自动线的一半都不到就不起线程、不读库。线的基数（留给历史的空间）这里按固定那一截的两倍扣——校准可能把固定那一截放大，扣多了线只会更低、
    只会多起线程，不会漏压。"""
    if last_request is None:
        return
    profile_id = selection.get("profileId") if selection else None
    model = selection.get("model") if selection else None
    limit = int(context_window(profile_id, model)["tokens"])
    if (last_request.total - last_request.fixed) * 2 < lines_for(max(0, limit - 2 * last_request.fixed))["auto"]:
        return

    def check() -> None:
        from .context_length import thread_length

        try:
            length = thread_length(package, thread_id)
        except Exception:  # noqa: BLE001 - 量不出来（对话刚删了之类）就不压
            return
        if worth_auto(length) and auto_allowed(package, thread_id, length):
            # 拿到「正在压」以后再量一次（LENFIX）：量完到真压之间别处刚压完（手动、太长那一路）的，这一次不再压。
            done = compact_now(package, thread_id, "auto", still_needed=lambda: worth_auto(thread_length(package, thread_id)))
            if done.get("outcome") in AUTO_FAILED_OUTCOMES:
                note_auto_failure(package, thread_id, int(length["tokens"]))

    if not is_running(package, thread_id):
        threading.Thread(target=check, daemon=True, name=f"compact-check-{thread_id}").start()


def wait_idle(package: str | Path, thread_id: str, timeout: float = 30.0) -> bool:
    """等这条对话的压缩（后台那一个）收完；测试、e2e 帮手用。等到了回 `True`。"""
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if not is_running(package, thread_id) and not any(
                one.name in (f"compact-{thread_id}", f"compact-check-{thread_id}") and one.is_alive() for one in threading.enumerate()):
            return True
        time.sleep(0.02)
    return False


def undo(package: str | Path, thread_id: str) -> bool:
    """撤回压缩：正在用的那一份改成 undone，下一轮又整段发。没有正在用的回 `False`。"""
    with closed_after(_connect(package)) as conn:
        changed = conn.execute("UPDATE thread_summary SET status='undone', status_at=? WHERE thread_id=? AND status='active'",
                               (_now(), thread_id)).rowcount
        conn.commit()
    return changed > 0


def state(package: str | Path, thread_id: str) -> dict[str, Any]:
    """给前端的：`{running, active, last}`。`active` 是正在用的那一份（管第几到第几轮、最后压进去的那一轮的 id——分隔线画在它后面、为什么压、
    用量、模型）或 `None`；`last` 是最近一次试的结果（`thread_compaction`）或 `None`。"""
    with closed_after(_connect(package)) as conn:
        row = active_summary(conn, thread_id)
        last = conn.execute("SELECT outcome, reason, detail, at FROM thread_compaction WHERE thread_id=?", (thread_id,)).fetchone()
    active = None
    if row is not None:
        covered = json.loads(row["covered_json"])
        active = {"summaryId": str(row["id"]), "firstRound": int(row["first_round"]), "lastRound": int(row["last_round"]),
                  "lastRoundId": str(covered[-1]), "reason": str(row["reason"]), "createdAt": str(row["created_at"]),
                  "model": row["model"], "inputTokens": row["input_tokens"], "outputTokens": row["output_tokens"],
                  "cacheReadTokens": row["cache_read_tokens"]}
    return {"running": is_running(package, thread_id), "active": active,
            "last": None if last is None else {key: last[key] for key in ("outcome", "reason", "detail", "at")}}


def summary_view(package: str | Path, thread_id: str) -> dict[str, Any] | None:
    """摘要只读能看（`GET /agent/threads/{id}/summary`）：正在用的那一份的两块、重发时那一段的全文、管第几到第几轮；没有是 `None`。"""
    with closed_after(_connect(package)) as conn:
        row = active_summary(conn, thread_id)
    if row is None:
        return None
    covered = json.loads(row["covered_json"])
    return {"summaryId": str(row["id"]), "firstRound": int(row["first_round"]), "lastRound": int(row["last_round"]),
            "lastRoundId": str(covered[-1]), "reason": str(row["reason"]), "createdAt": str(row["created_at"]), "model": row["model"],
            "inputTokens": row["input_tokens"], "outputTokens": row["output_tokens"], "cacheReadTokens": row["cache_read_tokens"],
            "programBlock": str(row["program_block"]), "aiBlock": str(row["ai_block"]),
            "text": summary_text(int(row["first_round"]), int(row["last_round"]), str(row["program_block"]), str(row["ai_block"]))}


def earlier_rounds(package: str | Path, thread_id: str, first: int, last: int) -> dict[str, Any]:
    """按轮号读这条对话前面的原话（`read_earlier_rounds`，只读）：显示中的轮次从 1 数，每一轮是作者的话、AI 的话、调了什么工具（名字和参数），
    存下的原样（不瘦身）。一次最多 `EARLIER_MAX_ROUNDS` 轮，AI 的话每一轮最多 `EARLIER_TEXT_CHARS` 字（截了的标 `truncated`）。"""
    from pydantic_ai.messages import ModelMessagesTypeAdapter

    with closed_after(_connect(package)) as conn:
        rows = _visible(conn, thread_id)
    total = len(rows)
    if first < 1 or last < first or first > total:
        return {"error": f"没有这几轮：这条对话现在一共 {total} 轮，轮号从 1 数。", "total_rounds": total}
    last = min(last, total, first + EARLIER_MAX_ROUNDS - 1)
    out: list[dict[str, Any]] = []
    truncated = False
    for number in range(first, last + 1):
        row = rows[number - 1]
        texts: list[str] = []
        tools: list[dict[str, Any]] = []
        for message in ModelMessagesTypeAdapter.validate_json(row["messages_json"]):
            for part in getattr(message, "parts", ()):
                if part.part_kind == "text":
                    texts.append(part.content)
                elif part.part_kind == "tool-call":
                    try:
                        args = part.args_as_dict()
                    except (TypeError, ValueError):  # 停在参数流到一半的那一次：参数不是一份完整的 JSON
                        args = {}
                    tools.append({"name": part.tool_name, "args": args})
        said = "\n".join(texts)
        if len(said) > EARLIER_TEXT_CHARS:
            said, truncated = said[:EARLIER_TEXT_CHARS], True
        out.append({"round": number, "author": str(row["user_message"]), "assistant": said, "tools": tools})
    return {"rounds": out, "total_rounds": total, "truncated": truncated or last < min(total, first + EARLIER_MAX_ROUNDS - 1)}

