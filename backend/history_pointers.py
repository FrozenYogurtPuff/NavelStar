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
"""
from __future__ import annotations

from collections.abc import Callable, Mapping, Sequence
from dataclasses import replace
from typing import Any

# 最近几轮原样留着。0 = 历史里每一轮都换（这一轮自己读回来的不经过 `load_history`，照样是全文）。CONTROL 10-26 看了 0 / 1 / 2 量出来的数定 0：
# 前缀断的地方和改前一样（第 N 轮作者那句话）、两档缓存价折成钱都最省、Claude 那两条路的显式断点缓存照旧读得到；代价是上一轮读过的原文要
# 照指针重读。~~先写 1~~（第 3 步交活时照单子写的）。
KEEP_RECENT_ROUNDS = 0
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


def pointerize_round(messages: Sequence[Any], age: int, *, keep_recent: int | None = None) -> list[Any]:
    """一轮（已经过完 `_clean_tool_history`）重发前换成指针。`age`：这一轮离现在第几轮，0 是历史里最近那一轮。

    `keep_recent` 不给就是 `KEEP_RECENT_ROUNDS`（用到时才读，量 0 / 1 / 2 时改那个常量）。"""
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
        parts = [_pointer_part(part, tools, args_of) if isinstance(part, ToolReturnPart) else part for part in message.parts]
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
