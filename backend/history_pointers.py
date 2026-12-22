"""长对话重发历史时，旧轮次的长读取结果换成「指针」（第 3 步，单子 order-fe-step3-history-pointers；作者 10-26 定 0–3 都做，
`docs/调研-分层索引替换上下文检索-20261025.md` 第六、七节）。

每一轮把这条对话之前所有轮次原样重发（`collab.load_history` → `agent.dispatch` 的 `message_history`）：前几轮 `read_chapter` 读回来的整章、
`search_manuscript` 的命中段，后面每一轮的每一次请求都要再带一遍。这里在重发的那一份上，把**旧轮次里长的读取结果**换成一个小 dict：写清这是
重放时省掉的、原来是什么、要再看怎么读。

**只改重发给模型的那一份**：`collab.load_history` 读出来、过完 `_clean_tool_history` 之后换；书里存的 `messages_json`、`tool_call` 表、过程
那一栏一个字都不动（`save_round` 存的是这一轮模型自己的回复起那几条，原样）。

**同一份历史每次换出来逐字节一样**（服务商的提示词缓存按「请求开头一模一样的那一段」算，真书那条对话命中 76%）：只看这一个回包自己的内容、
它那次调用的参数、它离现在第几轮——不看时间、不看计数器、不看书现在的正文。正文后来改了，指针照旧指原来那个位置，模型重读时自然读到新的。
所以第 N+1 轮请求的开头，到「第 N 轮时已经是指针的那几轮」为止，和第 N 轮逐字节一样；变的只是这一次刚满岁数的那一轮。

换哪些：
- 只换「旧轮次」：最近 `KEEP_RECENT_ROUNDS` 轮原样（0 = 历史里每一轮都换）；
- 只换读工具（`agent.READ_BUDGET_TOOLS`，登记处里只读的那几个，测试从登记处对这份名单）的 `tool-return`，提议的结果、`offer_directions` 不换；
- 只换长的：回包照发给模型的那样序列化（`model_response_str()`）超过 `POINTER_MIN_CHARS` 字的；
- 报错（`error`）、没找到（`found: false`）、没跑成的（`outcome` 不是 `success`）、内容不是 dict 的，原样留着；换出来不比原来短的也留着。

`retry-prompt`、AI 自己说的话、思考、作者的话、开场盘点都不动；`tool_call_id` 不动，`_clean_tool_history` 那一套配对规矩照样成立（只换
`content`，一个 part 不增不减）。换不了的（内容的形状认不出来、工具名不在读工具里）原样留着，不抛。

**交接写正文的回包**（`write_prose`，单子 order-be-writer-model 第 5 节）：写回来的那一段正文（`prose`，和提议里 `item.payload.text` 同一份）换成位置
（章、段号区间、字数、提议的 id，`_prose_pointer`），交接单（那一次调用的参数）原样留着。它不是读工具，不算读的预算；只要换出来比原来短就换，不看
`POINTER_MIN_CHARS`。

**瘦身**（单 33 第一步 ①，作者 11-10 批，方案原文 `orders/exp-batch13-plan.md`「单 33」①；`replay_round`，同一个入口在指针之后接着做）：
- 处理完的提议（已采纳、作者改过后采纳、放弃、被同组选择取代、已失效）：回包换成一行（`slim_line`：第几条、哪一类、改的是什么、结局、
  放弃的带作者理由原话、编号、「要看原文用 read_proposal_versions」），调用参数里的大块换成「N 字，已省」；
- 还在待定的不动，撤回回到待定的读的时候就是原样（只看现在的状态）；最近 `SLIM_KEEP_RECENT_ROUNDS` 轮里的一样都不动；
- 没成的那几次（`retry-prompt`、回包带 `error`、`outcome` 不是 success）：回包换成「第 k 次没成：为什么」，参数里的大块同上；
- `offer_directions`：作者选中的那个原样，没选的只留 id 和标题（选了哪个看 `round_quote` 的 direction）。
规矩同指针：只换 `content` / `args`，一个 part 不增不减，`tool_call_id` 不动；只看内容、现在的状态（`ReplayLedger`）、第几轮——同一份历史
每次换出来逐字节一样；状态一变，那一轮往后变一次。换出来不比原来短的原样留着。
"""
from __future__ import annotations

import json
import re
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from typing import Any

# 最近几轮原样留着。0 = 历史里每一轮都换（这一轮自己读回来的不经过 `load_history`，照样是全文）。CONTROL 10-26 看了 0 / 1 / 2 量出来的数定 0：
# 前缀断的地方和改前一样（第 N 轮作者那句话）、两档缓存价折成钱都最省、Claude 那两条路的显式断点缓存照旧读得到；代价是上一轮读过的原文要
# 照指针重读。~~先写 1~~（第 3 步交活时照单子写的）。
KEEP_RECENT_ROUNDS = 0
# 读过的技能（`read_skill`，AITRUST 第 1 条，作者 12-22「全部修改。」）单独对待：~~和读章一样下一轮就只剩一行指针~~——系统提示却说「读过的技能不用
# 重读」，AI 照着做就是凭一行指针「照技能做」。现在同一个技能（名字 + path）只留最近一次读的那份全文，更早的换指针；全部留着的技能正文加起来不超过
# `SKILL_KEEP_CHARS` 字，超了从最早读的那份起换成指针。压缩掉的轮次照旧没有（不在重发的轮次里）。读章、读卡那些照旧是 `KEEP_RECENT_ROUNDS`。
# 上限 2 万字：一个技能 3–7 千字（内置那 22 个），单份读回来最多 2 万字（`skills.READ_LIMIT`），一轮最多点名 3 个（`FORCED_SKILLS_LIMIT`）；
# 量出来的数见 AITRUST 报告第 1 节。
SKILL_TOOL = "read_skill"
SKILL_KEEP_CHARS = 20_000
# 回包照发给模型的那样序列化之后超过这么多字才换（单子：先写 800 字）。短的回包（提议的结果、报错、列表）原样留着。
POINTER_MIN_CHARS = 800
# 指针里给模型看的那一句。系统提示里另有一句同样意思的话（`agent._get_agent` 那一段，「前几轮读过的长内容」那一句）。
POINTER_NOTE = "这是前面几轮读过的内容，重发时这里只留位置；要用原文请照位置重读，别凭记忆引用。"
POINTER_KEY = "pointer"


def _places(hits: Any, title_key: str) -> list[dict[str, Any]] | None:
    """命中处按章归拢（章按第一次出现的先后），每处只留段号和 `read_from` / `read_to`，不带原文。认不出来就是 `None`。"""
    if not isinstance(hits, list):
        return None
    chapters: dict[str, dict[str, Any]] = {}
    for hit in hits:
        if not isinstance(hit, Mapping) or not isinstance(hit.get("chapter_id"), str):
            return None
        chapter = chapters.setdefault(hit["chapter_id"], {"chapter_id": hit["chapter_id"], "chapter_title": hit.get(title_key), "places": []})
        chapter["places"].append({key: hit.get(key) for key in ("paragraph_no", "read_from", "read_to")})
    return list(chapters.values())


def _read_chapter(result: Mapping[str, Any], _: Mapping[str, Any]) -> dict[str, Any] | None:
    """章 id、章名、段的区间（`paragraph_start` / `paragraph_end` 原样填回 `read_chapter` 就读到原来那几段）、全章段数。

    章号不在：`read_chapter` 的回包里本来就没有，现查书里第几章就是看书现在的样子（`chapter_index` 那一格会随作者挪章变）。"""
    paragraphs = result.get("paragraphs")
    if not isinstance(result.get("chapter_id"), str) or not isinstance(paragraphs, list):
        return None
    span = result.get("paragraph_range")
    if isinstance(span, Mapping):
        start, end = span.get("start"), span.get("end")
    else:
        # 没给区间：从头读起，回来几段就是读到第几段之前。
        start, end = 0, len(paragraphs)
    if not isinstance(start, int) or not isinstance(end, int):
        return None
    return {"chapter_id": result["chapter_id"], "chapter_title": result.get("chapter_title"),
            "paragraph_start": start, "paragraph_end": end, "total": result.get("total")}


def _search_manuscript(result: Mapping[str, Any], args: Mapping[str, Any]) -> dict[str, Any] | None:
    places = _places(result.get("hits"), "chapter_title")
    if places is None:
        return None
    return {"query": args.get("query"), **({"chapter_ids": args["chapter_ids"]} if args.get("chapter_ids") else {}),
            "total": result.get("total"), "truncated": result.get("truncated"), "chapters": places}


def _find_style_examples(result: Mapping[str, Any], args: Mapping[str, Any]) -> dict[str, Any] | None:
    places = _places(result.get("hits"), "chapter_title")
    if places is None:
        return None
    asked = {key: args[key] for key in ("name", "viewpoint_card_id", "keywords") if args.get(key)}
    return {**asked, "kind": result.get("kind"), "chapters": places}


def _lookup_name(result: Mapping[str, Any], args: Mapping[str, Any]) -> dict[str, Any] | None:
    name = result.get("name")
    places = _places(result.get("occurrences"), "title")
    if not isinstance(name, Mapping) or places is None:
        return None
    return {"query": args.get("name"), "name_id": name.get("id"), "canonical": name.get("canonical"),
            "count": result.get("count"), "truncated": result.get("truncated"), "chapters": places}


def _id_and_title(result: Mapping[str, Any], args: Mapping[str, Any]) -> dict[str, Any] | None:
    """`read_card` / `read_plan_node` / `read_material` / `read_note`（读一条的那种）：id 和标题。不填参数列全部笔记的那种没有 id，走兜底。"""
    if not isinstance(result.get("id"), str):
        return _fallback(result, args)
    return {"id": result["id"], "title": result.get("title")}


def _read_chapter_index(result: Mapping[str, Any], _: Mapping[str, Any]) -> dict[str, Any] | None:
    chapters = result.get("chapters")
    if not isinstance(chapters, list) or not all(isinstance(one, Mapping) and isinstance(one.get("chapter_id"), str) for one in chapters):
        return None
    return {"from_chapter": result.get("from_chapter"), "to_chapter": result.get("to_chapter"),
            "chapter_ids": [one["chapter_id"] for one in chapters]}


# 按工具分的那几种。别的读工具（登记处新加的也一样，be 的 2b 在加 `read_open_threads` / `read_book_map`）走 `_fallback`。
POINTER_SHAPES: dict[str, Callable[[Mapping[str, Any], Mapping[str, Any]], dict[str, Any] | None]] = {
    "read_chapter": _read_chapter,
    "search_manuscript": _search_manuscript,
    "find_style_examples": _find_style_examples,
    "lookup_name": _lookup_name,
    "read_card": _id_and_title,
    "read_plan_node": _id_and_title,
    "read_material": _id_and_title,
    "read_note": _id_and_title,
    "read_chapter_index": _read_chapter_index,
}


def _fallback(_: Mapping[str, Any], args: Mapping[str, Any]) -> dict[str, Any]:
    """通用兜底：工具名、参数（加上 `original_chars` 是单子说的「原来多少字」）。"""
    return {"arguments": dict(args)}


def pointer_for(tool_name: str, content: Any, args: Mapping[str, Any], original_chars: int) -> dict[str, Any] | None:
    """这一个回包的指针；换不了是 `None`（原样留着）。只读 `content` 和 `args`，同样的输入每次给同样的 dict（键的先后也一样）。"""
    if not isinstance(content, Mapping) or "error" in content or content.get("found") is False:
        return None
    shape = POINTER_SHAPES.get(tool_name, _fallback)
    try:
        fields = shape(content, args)
    except (TypeError, ValueError, KeyError, AttributeError):
        fields = None
    if fields is None:
        return None
    return {POINTER_KEY: POINTER_NOTE, "tool": tool_name, **fields, "original_chars": original_chars}


# 交接写正文那一次的回包（作者 10-26，`agent.write_prose_tool`）：写回来的那一段只留位置。
PROSE_TOOL = "write_prose"
PROSE_POINTER_NOTE = (
    "这是前几轮交给正文模型写的那一段，重发时正文只留位置：作者采纳了的照位置用 read_chapter 读（paragraph_start / paragraph_end），"
    "还没采纳的在变更清单里（item_id）。别凭记忆引用原文。"
)
PROSE_SHRUNK = "（正文见 prose 那一格的位置）"


def _prose_pointer(content: Any) -> dict[str, Any] | None:
    """`write_prose` 回包换成指针的样子：`prose` 换成 `{pointer, chapter_id, paragraph_start, paragraph_end, chars, item_id}`（段号 0 起、左闭右开，
    同 `read_chapter`：采纳以后这一段在书里的位置），`item.payload.text`（同一份正文）换成一句话。只看回包自己的内容；认不出来是 `None`。"""
    from .agent_tools import _addressable_paragraphs

    if not isinstance(content, Mapping) or "error" in content or not isinstance(content.get("prose"), str):
        return None
    item = content.get("item")
    if not isinstance(item, Mapping):
        return None
    prose = content["prose"]
    raw_target, raw_payload = item.get("target"), item.get("payload")
    target: Mapping[str, Any] = raw_target if isinstance(raw_target, Mapping) else {}
    payload: Mapping[str, Any] = raw_payload if isinstance(raw_payload, Mapping) else {}
    kind = item.get("kind")
    if kind == "text.insert" and isinstance(target.get("after_paragraph"), int):
        chapter_id, start = target.get("chapter_id"), target["after_paragraph"]
    elif kind == "text.replace" and isinstance(target.get("replace_from"), int):
        chapter_id, start = target.get("chapter_id"), target["replace_from"] - 1
    elif kind == "chapter.add":
        chapter_id, start = payload.get("chapterId"), 0
    else:
        return None
    if not isinstance(chapter_id, str):
        return None
    place = {POINTER_KEY: PROSE_POINTER_NOTE, "chapter_id": chapter_id, "paragraph_start": start,
             "paragraph_end": start + len(_addressable_paragraphs(prose)), "chars": len(prose), "item_id": item.get("id")}
    shrunk: dict[str, Any] = {**content, "prose": place}
    if payload.get("text") == prose:
        shrunk["item"] = {**item, "payload": {**payload, "text": PROSE_SHRUNK}}
    return shrunk


def _read_tools() -> frozenset[str]:
    # 名单在 `agent` 里（登记处那一份，读预算也用它）；`agent` 自己 import 了 `collab`，所以这里用到时才拿。
    from .agent import READ_BUDGET_TOOLS

    return READ_BUDGET_TOOLS


def skill_reads_to_keep(rounds: Sequence[Sequence[Any]]) -> frozenset[str]:
    """重发的这几轮里，哪几次 `read_skill` 的回包留全文（`tool_call_id`）：从最近一轮往前看，同一个技能（名字 + path）只留最近一次读成的那份，
    留着的加起来不超过 `SKILL_KEEP_CHARS`（照发给模型的那样数字）：放不下的那一份换指针，再往前看，更早的里头还放得下的（短的）照留（CONTROL 12-23 返修第 2 条：~~放不下的连同更早的都换指针~~ 是说明写错了，做法一直是这样）。只看这几轮自己的内容：同一份历史每次一样。"""
    from pydantic_ai.messages import ModelRequest, ToolCallPart, ToolReturnPart

    keep: list[str] = []
    seen: set[tuple[str, str]] = set()
    used = 0
    for messages in reversed(rounds):
        args_of: dict[str, dict[str, Any]] = {}
        for message in messages:
            for part in getattr(message, "parts", []):
                if isinstance(part, ToolCallPart) and part.tool_name == SKILL_TOOL:
                    try:
                        args_of[part.tool_call_id] = part.args_as_dict()
                    except (TypeError, ValueError):
                        continue
        returns = [part for message in messages if isinstance(message, ModelRequest) for part in message.parts
                   if isinstance(part, ToolReturnPart) and part.tool_name == SKILL_TOOL]
        for part in reversed(returns):
            content = part.content
            if getattr(part, "outcome", "success") != "success" or not isinstance(content, Mapping) or content.get("found") is not True:
                continue
            args = args_of.get(part.tool_call_id, {})
            key = (str(content.get("name") or args.get("skill") or ""), str(args.get("path") or ""))
            if key in seen:
                continue
            seen.add(key)
            try:
                size = len(part.model_response_str())
            except (TypeError, ValueError):
                continue
            if used + size > SKILL_KEEP_CHARS:
                continue
            used += size
            keep.append(part.tool_call_id)
    return frozenset(keep)


def pointerize_round(messages: Sequence[Any], age: int, *, keep_recent: int | None = None,
                     keep_ids: frozenset[str] = frozenset()) -> list[Any]:
    """一轮（已经过完 `_clean_tool_history`）重发前换成指针。`age`：这一轮离现在第几轮，0 是历史里最近那一轮。

    `keep_recent` 不给就是 `KEEP_RECENT_ROUNDS`（用到时才读，量 0 / 1 / 2 时改那个常量）。`keep_ids`：留全文的那几次读（技能，
    `skill_reads_to_keep`）。"""
    from pydantic_ai.messages import ModelRequest, ToolCallPart, ToolReturnPart

    keep = KEEP_RECENT_ROUNDS if keep_recent is None else keep_recent
    if age < keep:
        return list(messages)
    tools = _read_tools()
    args_of: dict[str, dict[str, Any]] = {}
    for message in messages:
        for part in getattr(message, "parts", []):
            if isinstance(part, ToolCallPart):
                try:
                    args_of[part.tool_call_id] = part.args_as_dict()
                except (TypeError, ValueError):
                    continue
    replayed: list[Any] = []
    for message in messages:
        if not isinstance(message, ModelRequest):
            replayed.append(message)
            continue
        parts = [_pointer_part(part, tools, args_of) if isinstance(part, ToolReturnPart) and part.tool_call_id not in keep_ids else part
                 for part in message.parts]
        changed = any(new is not old for new, old in zip(parts, message.parts, strict=True))
        replayed.append(replace(message, parts=parts) if changed else message)
    return replayed


def _pointer_part(part: Any, tools: frozenset[str], args_of: Mapping[str, Mapping[str, Any]]) -> Any:
    if part.tool_name == PROSE_TOOL and getattr(part, "outcome", "success") == "success":
        prose = _prose_pointer(part.content)
        if prose is None:
            return part
        try:
            sent = part.model_response_str()
        except (TypeError, ValueError):
            return part
        shorter = replace(part, content=prose)
        return shorter if len(shorter.model_response_str()) < len(sent) else part
    if part.tool_name not in tools or getattr(part, "outcome", "success") != "success" or part.tool_call_id not in args_of:
        return part
    try:
        sent = part.model_response_str()
    except (TypeError, ValueError):
        return part
    if len(sent) <= POINTER_MIN_CHARS:
        return part
    pointer = pointer_for(part.tool_name, part.content, args_of[part.tool_call_id], len(sent))
    if pointer is None:
        return part
    shorter = replace(part, content=pointer)
    return shorter if len(shorter.model_response_str()) < len(sent) else part


# —— 瘦身（单 33 第一步 ①；规矩见模块说明「瘦身」那一段） ——

# 最近几轮一样都不动（方案原文 ①「最近 2 轮里的提议不动（作者刚放弃、接着『按我的理由再改一版』最常见）」；失败重试、方向同一条线）。
SLIM_KEEP_RECENT_ROUNDS = 2
# 调用参数里，序列化以后比这长的那一格换成「N 字，已省」；短的（action、id、标题……）原样留着，模型看得出当时调的是什么。
SLIM_ARG_MAX_CHARS = 40
SLIM_ARG_NOTE = "字，已省"
# 整格就是上面那种记号（`is_slim_mark`）：模型把历史里的「812 字，已省」照抄进新的调用时认它（单 33 第一步返修 b，EXP-BATCH20）。
_SLIM_MARK = re.compile(rf"\d+{re.escape(SLIM_ARG_NOTE)}")
SLIM_LINE_HEAD = "已处理的提议"
SLIM_LINE_TAIL = "要看原文用 read_proposal_versions"
# 处理完的（方案原文 ①）。`pending` 待定、`reverted`（旧数据：09-23 起撤回回到待定）不瘦。
SETTLED_STATUSES = frozenset({"adopted", "rejected", "superseded", "stale"})
DIRECTIONS_TOOL = "offer_directions"
# 「改的是什么」里名字、正文最多留几个字。
SLIM_LABEL_CHARS = 24
SLIM_WHY_CHARS = 80


@dataclass(frozen=True)
class ItemState:
    """一条提议现在的样子（`change_item` 那一行）：瘦不瘦、那一行写什么结局，只看它。"""

    status: str
    edited_by_author: bool = False
    outcome_note: str | None = None


@dataclass(frozen=True)
class ReplayLedger:
    """瘦身要读的现状，`collab.load_history` 每次按这条对话现读一份：`items` 是这条对话每条提议现在的状态（按 id），`directions` 是每次
    `offer_directions`（按 tool_call_id）作者点了哪个方向（「其他：我自己说」是 `None`；没点过的不在里面）。"""

    items: Mapping[str, ItemState] = field(default_factory=dict)
    directions: Mapping[str, str | None] = field(default_factory=dict)


def replay_round(messages: Sequence[Any], age: int, ledger: ReplayLedger | None = None, *,
                 keep_recent: int | None = None, keep_ids: frozenset[str] = frozenset()) -> list[Any]:
    """一轮（已经过完 `_clean_tool_history`）重发前的那一份：读工具的长回包换成指针（`pointerize_round`），再瘦身（`ledger` 给了才做，最近
    `SLIM_KEEP_RECENT_ROUNDS` 轮不做）。`collab.load_history` 只调这一个。"""
    pointed = pointerize_round(messages, age, keep_recent=keep_recent, keep_ids=keep_ids)
    if ledger is None or age < SLIM_KEEP_RECENT_ROUNDS:
        return pointed
    return _slim_round(pointed, ledger)


def _slim_round(messages: Sequence[Any], ledger: ReplayLedger) -> list[Any]:
    from pydantic_ai.messages import (
        ModelRequest,
        ModelResponse,
        RetryPromptPart,
        ToolCallPart,
        ToolReturnPart,
    )

    answers: dict[str, Any] = {}
    for message in messages:
        if isinstance(message, ModelRequest):
            for part in message.parts:
                if isinstance(part, (ToolReturnPart, RetryPromptPart)) and part.tool_call_id:
                    answers[part.tool_call_id] = part
    # 每一次调用怎么瘦（按调用的先后定，同样的输入每次一样）：("proposal", 那一行) / ("failed", 那一句) / ("directions", 选中的 id)。
    plan: dict[str, tuple[str, Any]] = {}
    failures: dict[str, int] = {}
    for message in messages:
        if not isinstance(message, ModelResponse):
            continue
        for call in message.parts:
            if not isinstance(call, ToolCallPart) or call.tool_call_id not in answers:
                continue
            answer = answers[call.tool_call_id]
            if _failed(answer):
                failures[call.tool_name] = failures.get(call.tool_name, 0) + 1
                plan[call.tool_call_id] = ("failed", f"第 {failures[call.tool_name]} 次没成：{_why(answer)}")
            elif call.tool_name.startswith("propose_") and isinstance(answer, ToolReturnPart):
                line = slim_line(answer.content, ledger)
                if line is not None:
                    plan[call.tool_call_id] = ("proposal", line)
            elif call.tool_name == DIRECTIONS_TOOL:
                plan[call.tool_call_id] = ("directions", ledger.directions.get(call.tool_call_id))
    if not plan:
        return list(messages)
    slimmed: list[Any] = []
    parts: list[Any]
    for message in messages:
        if isinstance(message, ModelResponse):
            parts = [_slim_call(part, plan[part.tool_call_id]) if isinstance(part, ToolCallPart) and part.tool_call_id in plan else part
                     for part in message.parts]
        elif isinstance(message, ModelRequest):
            parts = [_slim_answer(part, plan[part.tool_call_id])
                     if isinstance(part, (ToolReturnPart, RetryPromptPart)) and part.tool_call_id in plan else part
                     for part in message.parts]
        else:
            slimmed.append(message)
            continue
        changed = any(new is not old for new, old in zip(parts, message.parts, strict=True))
        slimmed.append(replace(message, parts=parts) if changed else message)
    return slimmed


def _failed(answer: Any) -> bool:
    from pydantic_ai.messages import RetryPromptPart

    if isinstance(answer, RetryPromptPart):
        return True
    if getattr(answer, "outcome", "success") != "success":
        return True
    content = getattr(answer, "content", None)
    return isinstance(content, Mapping) and bool(content.get("error"))


def _why(answer: Any) -> str:
    """没成的那一次为什么：校验没过的是第一处错在哪、说了什么；回包带 error 的是那一句。最多 `SLIM_WHY_CHARS` 字。"""
    content = getattr(answer, "content", None)
    if isinstance(content, list) and content and isinstance(content[0], Mapping):
        first = content[0]
        place = ".".join(str(one) for one in first.get("loc", ()) if one is not None)
        text = f"{place} {first.get('msg', '')}".strip()
    elif isinstance(content, Mapping) and content.get("error"):
        text = str(content["error"])
    else:
        text = str(content or "")
    text = " ".join(text.split())
    return text if len(text) <= SLIM_WHY_CHARS else text[:SLIM_WHY_CHARS] + "…"


def _items_in(content: Any) -> list[Mapping[str, Any]]:
    """提议工具回包里记下的那几条（`{"item": …}` 或 `{"items": […]}`，同 `agent` 里每个 propose_* 的回包）；认不出来是空的。"""
    if not isinstance(content, Mapping):
        return []
    found: list[Any] = []
    if isinstance(content.get("item"), Mapping):
        found.append(content["item"])
    if isinstance(content.get("items"), list):
        found.extend(content["items"])
    return [one for one in found if isinstance(one, Mapping) and isinstance(one.get("id"), str) and isinstance(one.get("kind"), str)]


def slim_line(content: Any, ledger: ReplayLedger) -> str | None:
    """一次提议调用的回包瘦成的那一行（几条就几行）。里面有一条还没处理完（待定、撤回回到待定、对不上现在的记录）就是 `None`：整次调用原样留着。"""
    items = _items_in(content)
    if not items:
        return None
    lines: list[str] = []
    for item in items:
        state = ledger.items.get(str(item["id"]))
        if state is None or state.status not in SETTLED_STATUSES:
            return None
        lines.append(item_line(item, state))
    return "\n".join(lines)


def item_line(item: Mapping[str, Any], state: ItemState, *, head: str = SLIM_LINE_HEAD) -> str:
    """一条提议说成一行：`head`｜第几条｜哪一类｜改的是什么｜结局｜作者理由（有才有）｜编号｜要看原文用 read_proposal_versions。瘦身（`slim_line`）
    和压缩摘要的程序块（`compaction.program_block`）都用它。"""
    # 结局的说法和每轮附上的「提议结局」、`read_proposal_versions` 是同一份（`agent._outcome_of`）；`agent` 自己 import 了 `collab`，用到时才拿。
    from .agent import _outcome_of

    current = {**item, "status": state.status, "editedByAuthor": state.edited_by_author, "outcomeNote": state.outcome_note}
    outcome, reason = _outcome_of(current)
    fields = [head]
    if isinstance(item.get("position"), int):
        fields.append(f"第 {item['position'] + 1} 条")
    fields += [str(item["kind"]), _slim_label(item), outcome]
    if reason:
        fields.append(f"作者理由：{reason}")
    fields += [f"编号 {item['id']}", SLIM_LINE_TAIL]
    return "｜".join(field for field in fields if field)


def _clip(text: str) -> str:
    text = " ".join(text.split())
    return text if len(text) <= SLIM_LABEL_CHARS else text[:SLIM_LABEL_CHARS] + "…"


def _slim_label(item: Mapping[str, Any]) -> str:
    """改的是什么：只从这条提议自己记下的取（不查书现在的样子——书改了，这一行也不变）。名字（新的标题 / 名字，没有就原来的，再没有就正文、
    说明开头几个字），加上指向的那几个编号（章、段、卡……）。"""
    def mapping(key: str) -> Mapping[str, Any]:
        value = item.get(key)
        return value if isinstance(value, Mapping) else {}

    payload, base, target = mapping("payload"), mapping("base"), mapping("target")
    name = ""
    for source, keys in ((payload, ("title", "name")), (base, ("title", "name")), (base, ("text", "description", "body")),
                         (payload, ("text", "description", "body"))):
        found = next((source[key] for key in keys if isinstance(source.get(key), str) and source[key].strip()), None)
        if found is not None:
            name = _clip(found)
            break
    places = " ".join(f"{key}={value}" for key, value in target.items()
                      if isinstance(value, (str, int)) and not isinstance(value, bool) and len(str(value)) <= SLIM_ARG_MAX_CHARS)
    return " ".join(one for one in (name, f"（{places}）" if places else "") if one)


def is_slim_mark(text: str) -> bool:
    """这一格整格就是 `_short_args` 换上的记号（「812 字，已省」）：前后空白不算；照抄时顺手改了的也认——数字和「字」之间有没有空格、逗号是
    全角还是半角。正文里出现「已省」两个字（「这一段已省去细节」）不算。"""
    return bool(_SLIM_MARK.fullmatch("".join(text.split()).replace(",", "，")))


def slim_marks(value: Any, path: str = "") -> list[str]:
    """一份调用参数（模型发来的原样 JSON）里哪几格整格是记号（`is_slim_mark`），按先后回每一格的路径（`new_text`、`directions[0].note`）。
    嵌在 list / dict 里的也查：瘦身只换顶层那一格，但整格换掉的可能本来是一串 / 一组，模型照抄时会塞回里面去。"""
    if isinstance(value, str):
        return [path or "参数"] if is_slim_mark(value) else []
    if isinstance(value, Mapping):
        return [found for key, one in value.items() for found in slim_marks(one, f"{path}.{key}" if path else str(key))]
    if isinstance(value, (list, tuple)):
        return [found for index, one in enumerate(value) for found in slim_marks(one, f"{path}[{index}]")]
    return []


def _short_args(args: Mapping[str, Any]) -> dict[str, Any]:
    out: dict[str, Any] = {}
    for key, value in args.items():
        if value is None or isinstance(value, (bool, int, float)):
            out[key] = value
            continue
        sent = value if isinstance(value, str) else json.dumps(value, ensure_ascii=False, separators=(",", ":"))
        out[key] = value if len(sent) <= SLIM_ARG_MAX_CHARS else f"{len(sent)} {SLIM_ARG_NOTE}"
    return out


def _trimmed_directions(args: Mapping[str, Any], chosen: str | None) -> dict[str, Any] | None:
    directions = args.get("directions")
    if not isinstance(directions, list):
        return None
    kept: list[Any] = []
    for one in directions:
        if isinstance(one, Mapping) and one.get("id") != chosen:
            kept.append({key: one[key] for key in ("id", "title") if key in one})
        else:
            kept.append(one)
    return {**args, "directions": kept}


def _slim_call(part: Any, decision: tuple[str, Any]) -> Any:
    try:
        args = part.args_as_dict()
        sent = part.args_as_json_str()
    except (TypeError, ValueError):
        return part
    kind, value = decision
    shorter_args = _trimmed_directions(args, value) if kind == "directions" else _short_args(args)
    if shorter_args is None:
        return part
    shorter = replace(part, args=shorter_args)
    return shorter if len(shorter.args_as_json_str()) < len(sent) else part


def _slim_answer(part: Any, decision: tuple[str, Any]) -> Any:
    from pydantic_ai.messages import RetryPromptPart

    kind, value = decision
    if kind == "directions":
        return part  # 回包本来就只有一句「给了几个方向」，调用参数那边瘦。
    try:
        sent = part.model_response() if isinstance(part, RetryPromptPart) else part.model_response_str()
    except (TypeError, ValueError):
        return part
    if kind == "proposal" or isinstance(part, RetryPromptPart):
        shorter = replace(part, content=value)
    else:
        shorter = replace(part, content={"error": value})
    now = shorter.model_response() if isinstance(shorter, RetryPromptPart) else shorter.model_response_str()
    return shorter if len(now) < len(sent) else part


# 压缩摘要那一段的开头（单 33 第二步 ⑤）：重发时放在留下的第一轮作者那句话前面（同开场盘点，`collab.load_history_rounds`）。OpenAI 兼容那条路上
# 照它认出那一条、和紧跟着的作者那一条合成一条（`settings.opening_with_first_words`；有开场盘点时两样合成一段、开头是开场盘点那一行）。
SUMMARY_LEAD = "压缩摘要（系统附上的，不是作者的话）"
