"""Pydantic-AI agent loop and its request-scoped read tools."""
from __future__ import annotations

import asyncio
import json
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any, TypeVar
from uuid import uuid4

if TYPE_CHECKING:
    from pydantic_ai import RunContext

from .agent_tools import (
    NO_STORY_LINES,
    TEXT_PROPOSAL_HEAD_LENGTH,
    _new_ulid,
    _paragraphs,
    _search_chunk_spans,
    check_draft,
    generate_chapter_summary,
    list_story_lines,
    propose_beat_add,
    propose_beat_merge,
    propose_beat_move,
    propose_beat_range,
    propose_beat_remove,
    propose_beat_split,
    propose_card_existence,
    propose_chapter_add,
    propose_chapter_merge,
    propose_chapter_move,
    propose_chapter_remove,
    propose_chapter_rename,
    propose_chapter_split,
    propose_description_change,
    propose_material_add,
    propose_material_edit,
    propose_plan_node_add,
    propose_plan_node_move,
    propose_plan_node_remove,
    propose_relation_add,
    propose_relation_remove,
    propose_text_change,
    propose_writing_rule,
    read_aliases_terms,
    read_card_versions,
    read_chapter,
    read_chapter_with_summary,
    read_context_list,
    read_material,
    read_plan_node,
    read_setting_card,
    read_timeline,
    read_writing_rules,
    resolve_at_alias,
    resolve_card_existence_payload,
    search_text,
)
from .change_set import (
    InvalidDerivedFromItem,
    InvalidTarget,
    append_item,
    derived_from_item,
    list_thread_items,
    validate_derived_from_item,
)
from .collab import load_history, save_round
from .projection import point_ranks
from .semantic_search import semantic_search
from .settings import configured_model as _configured_model
from .settings import reasoning_effort
from .storage import load_chapter_summary, load_work


@dataclass
class AgentDeps:
    work: dict[str, Any]
    now_time_id: str | None
    focus: dict[str, Any]
    package: str
    thread_id: str
    round_id: str
    summary_generator: Any | None = None
    tool_calls: list[dict[str, Any]] = field(default_factory=list)

    def call(self, name: str, arguments: dict[str, Any], result: dict[str, Any]) -> dict[str, Any]:
        self.tool_calls.append({"name": name, "arguments": arguments, "result": result})
        return result


_agent: Any | None = None


def _get_agent() -> Any:
    global _agent
    if _agent is None:
        from pydantic_ai import Agent, RunContext
        globals()["RunContext"] = RunContext
        _agent = Agent(defer_model_check=True, deps_type=AgentDeps, system_prompt=(
            "你是 NavelStar 写作协作助手。你可以使用 propose 工具把改动记进变更清单；"
            "清单里的东西要作者逐条采纳才会落进作品，不许声称已经修改作品（如‘我已经改好了’）。"
            "调用完 propose_* 后，必须给作者一两句可决定是否采纳的说明：说清本轮做了什么、为什么这样提、有没有不确定；不是复述工具参数。"
            "不许拿 propose_* 试参数——参数不确定先看工具说明或报错里列出的合法值。"
            "需要事实时使用工具，严格依据工具返回，不猜测不存在的内容。search_manuscript：按关键词或意思找正文，mode 会如实返回；read_card：按 id、时刻和 include 组合读取卡片；read_writing_rules：动笔之前先查全书写作守则，守则与作者这一轮的话冲突时以作者为准并说明；check_draft：作者手动要求检查草稿时使用；此刻之后的出场会标 after_now，不许当成已经发生的事；find_style_examples：找作者自己写过的同类场面当样子。semantic_search 会返回 mode；mode 不是 semantic 时，照实告诉作者实际使用的是哪一种，不许装作按意思找过。"
            "要知道有哪些章节，先调用 list_chapters；大范围请求也先列目录；search_manuscript 只做内容检索；任一工具返回 truncated=true 时，必须按返回提示继续翻页、提高 limit 或缩小范围，不能把当前页当成全书。"
            "动笔前先读要改之处的前后几段；按‘此刻’查一遍会出场的人和物；"
            "id 只写在工具参数里，对作者一律说名字；回答中说‘计划节点『沈砚入巡夜司』’，不要说‘n3’。"
            "看这一章对应的计划节点；理由写一句话。涉及事实、范围不明或上下文不足时必须调工具，"
            "但开场清单已经给出充分证据时可以不重复调用。"
            "动笔前看这一章相关的计划节点；写完在回答里说清这一处埋了什么 / 回收了什么；要记账就用 propose_plan_node 落到计划节点上。"
            "一章通常两三千字；写到接近这一章篇幅时收在让人想看下一章的地方。"
            "不硬查字数，不要因为字数拒绝提议。"
            "开放式或改法见仁见智的请求，先调 offer_directions 给 2–3 个方向，不要直接写全文。"
            "作者选定方向之后（这一轮开场里会写明选的是哪一个），照那个方向写，这时才提进清单。"
            "请求已经足够具体时不要给方向，直接提。"
            "不确定时明确说出不确定，不编造。"
        ))
        _register_tools(_agent)
    return _agent


def _register_tools(target: Any) -> None:
    """工具名显式写出来，不吃 pydantic-ai 拿函数名当工具名的默认值。

    这一套名字有三个读者，必须是同一套：`AgentDeps.call` 写进 `tool_call` 表的名字、
    `messages_json` 里 `ToolCallPart.tool_name`（回合卡的有序流从这里取）、以及
    `prd.md` §3 按名字写死的摘要句式表。默认值是函数名 `*_tool`，与前两者一比就差
    一个后缀，界面上每次调用都会掉进「未登记的工具」分支、后半句全空。
    """
    target.tool(offer_directions_tool, name="offer_directions")
    target.tool(search_manuscript_tool, name="search_manuscript")
    target.tool(list_chapters_tool, name="list_chapters")
    target.tool(list_story_lines_tool, name="list_story_lines")
    target.tool(read_timeline_tool, name="read_timeline")
    target.tool(read_chapter_tool, name="read_chapter")
    target.tool(read_card_tool, name="read_card")
    target.tool(read_plan_node_tool, name="read_plan_node")
    target.tool(read_material_tool, name="read_material")
    target.tool(read_context_list_tool, name="read_context_list")
    target.tool(read_writing_rules_tool, name="read_writing_rules")
    target.tool(check_draft_tool, name="check_draft")
    target.tool(find_style_examples_tool, name="find_style_examples")
    target.tool(propose_text_change_tool, name="propose_text_change")
    target.tool(propose_plan_node_tool, name="propose_plan_node")
    target.tool(propose_card_tool, name="propose_card")
    target.tool(propose_writing_rule_tool, name="propose_writing_rule")
    target.tool(propose_material_tool, name="propose_material")
    target.tool(propose_chapter_tool, name="propose_chapter")
    target.tool(propose_chapter_structure_tool, name="propose_chapter_structure")
    target.tool(propose_beat_tool, name="propose_beat")
    target.tool(propose_beat_structure_tool, name="propose_beat_structure")
    for tool, name in ((propose_time_point_tool, "propose_time_point"), (propose_relation_tool, "propose_relation")):
        target.tool(tool, name=name)


def offer_directions_tool(
    ctx: RunContext[AgentDeps], directions: list[dict[str, str]],
) -> dict[str, Any]:
    """给作者 2–3 个简短改写方向；每项必须有唯一 id 和一行 title，note 可空且用一两句说明改法；不写正文，也不创建变更清单条目。"""
    args = {"directions": directions}
    if not 2 <= len(directions) <= 3:
        result = {"error": "invalid_directions", "message": "方向数量必须是 2 到 3 个"}
    elif any(not direction.get("id") or not str(direction.get("title", "")).strip() for direction in directions):
        result = {"error": "invalid_directions", "message": "每个方向都必须提供唯一的 id 和非空 title；note 可空。成功示例：{id: 'd1', title: '…', note: '…'}"}
    elif len({direction.get("id") for direction in directions}) != len(directions):
        result = {"error": "invalid_directions", "message": "方向 id 不能重复；请给每个方向不同的 id，例如 d1、d2"}
    else:
        result = {"message": "已提供方向"}
    return ctx.deps.call("offer_directions", args, result)


def _hit_paragraph(hit: dict[str, Any], paragraphs: list[str]) -> int | list[int] | None:
    if hit.get("field") != "text":
        return None
    indexed = hit.get("paragraph_start")
    if isinstance(indexed, int) and 0 <= indexed < len(paragraphs):
        return indexed
    prefix = str(hit.get("excerpt", "")).rstrip("…")
    matches = [i for i, paragraph in enumerate(paragraphs) if paragraph.startswith(prefix)]
    return matches[0] if len(matches) == 1 else matches or None


SEMANTIC_CORE_MIN_LIMIT = 20
SEMANTIC_CORE_LIMIT_MULTIPLIER = 5

def _semantic_search_result(ctx: RunContext[AgentDeps], query: str, chapter_ids: list[str] | None = None, limit: int = 8) -> dict[str, Any]:
    """按意思搜索正文；索引过期时保留旧索引结果并标记 stale，不假装它包含最近改动。"""
    result = asyncio.run(semantic_search(ctx.deps.package, query, max(SEMANTIC_CORE_MIN_LIMIT, limit * SEMANTIC_CORE_LIMIT_MULTIPLIER)))
    semantic_hits = result.get("hits", [])
    source_truncated = bool(result.get("truncated"))
    fallback_total: int | None = None
    fallback_remaining: int | None = None
    stale = bool(result.get("stale"))
    if result.get("available") and not stale:
        mode, reason = "semantic", ("没有和这句话意思相近的内容" if not semantic_hits else "使用新鲜的语义索引")
    elif result.get("available") and semantic_hits and stale:
        mode, reason = "stale", "索引过期，以下结果来自旧索引；不许当成最近改动的完整结果"
    else:
        keyword = search_text(ctx.deps.work, query, ctx.deps.now_time_id, chapter_ids, package=ctx.deps.package, thread_id=ctx.deps.thread_id, limit=limit)
        if not query or not keyword.get("found"):
            mode, reason, semantic_hits = "unavailable", "语义索引不可用，关键词搜索也没有命中", []
        else:
            mode = "keyword_fallback"
            reason = "语义索引已过期，改用关键词搜索" if stale else "语义索引不可用，改用关键词搜索"
            semantic_hits = [
                {"kind": "chapter", "id": hit["chapter_id"], "field": "text", "score": None, "excerpt": hit["paragraph"], "chapter_title": hit.get("chapter_title", "")}
                for hit in keyword.get("hits", [])
            ]
            fallback_total = int(keyword.get("total", len(semantic_hits)))
            fallback_remaining = int(keyword.get("remaining", max(0, fallback_total - len(semantic_hits))))
            source_truncated = bool(keyword.get("truncated"))
    result = {**result, "mode": mode, "reason": reason, "hits": semantic_hits}
    allowed = set(chapter_ids) if chapter_ids is not None else None
    chapters = {str(ch.get("id")): ch for ch in ctx.deps.work.get("chapters", [])}
    hits: list[dict[str, Any]] = []
    for hit in result.get("hits", []):
        if hit.get("kind") != "chapter":
            continue
        chapter_id = str(hit.get("id"))
        if allowed is not None and chapter_id not in allowed:
            continue
        chapter = chapters.get(chapter_id)
        if chapter is None:
            continue
        text = str(chapter.get("text", ""))
        paragraphs = _paragraphs(text)
        spans = _search_chunk_spans(text)
        paragraph_index = _hit_paragraph(hit, paragraphs)
        if paragraph_index is None:
            if stale and hit.get("field") == "text":
                hits.append({"chapter_id": chapter_id, "chapter_title": chapter.get("title", ""), "paragraph_start": None, "paragraph_end": None, "score": hit.get("score"), "excerpt": hit.get("excerpt", ""), "position": "changed"})
            continue
        indices = paragraph_index if isinstance(paragraph_index, list) else [paragraph_index]
        for index in indices:
            start, end = spans[index]
            hits.append({"chapter_id": chapter_id, "chapter_title": chapter.get("title", ""), "paragraph_start": start, "paragraph_end": end, "score": hit.get("score"), "excerpt": paragraphs[index]})
    selected = hits[:max(0, limit)]
    if fallback_total is not None and fallback_remaining is not None:
        total = fallback_total
        remaining = fallback_remaining
        remaining_exact = True
    else:
        known_remaining = max(0, len(hits) - len(selected))
        remaining = max(1, known_remaining) if source_truncated else known_remaining
        total = len(selected) + remaining
        remaining_exact = not source_truncated
    return {
        **result,
        "hits": selected,
        "total": total,
        "remaining": remaining,
        "remaining_exact": remaining_exact,
        "truncated": remaining > 0,
    }


def check_draft_tool(ctx: RunContext[AgentDeps], chapter_id: str, draft_text: str, at: str | None = None, card_ids: list[str] | None = None) -> dict[str, Any]:
    """写作前检查草稿中的出场时间与称谓风险；只读，不修改作品。"""
    result = check_draft(ctx.deps.work, chapter_id, draft_text, at, card_ids, ctx.deps.now_time_id)
    return ctx.deps.call("check_draft", {"chapter_id": chapter_id, "draft_text": draft_text, "at": at, "card_ids": card_ids}, result)


def read_writing_rules_tool(ctx: RunContext[AgentDeps], at: str | None = None) -> dict[str, Any]:
    """动笔之前读取全书写作守则；at 不参与筛选。"""
    result = read_writing_rules(ctx.deps.work, at)
    return ctx.deps.call("read_writing_rules", {"at": at}, result)


def _read_appearances_result(ctx: RunContext[AgentDeps], card_id_or_title: str, at: str | None = None) -> dict[str, Any]:
    """按故事时间列出设定卡的每次出场；每条带 status（before_now / after_now）。此刻之后会标 after_now，不许当成已经发生的事来用。"""
    at = resolve_at_alias(ctx.deps.now_time_id if at is None else at, ctx.deps.now_time_id)
    card = next((c for c in ctx.deps.work.get("concepts", []) if str(c.get("id")) == card_id_or_title or str(c.get("title", "")) == card_id_or_title), None)
    if card is None:
        return {"found": False, "reason": "找不到这张设定卡"}
    terms = [str(card.get("title", ""))] + [str(x) for x in card.get("aliases", [])]
    selected_time = None if at == "origin" else at
    ranks = point_ranks(ctx.deps.work)
    selected_rank = -1 if selected_time is None else ranks.get(str(selected_time), -1)
    hits: list[dict[str, Any]] = []
    chapter_ranks = {str(node.get("id")): ranks.get(str(node.get("id")), -1) for node in ctx.deps.work.get("timeNodes", [])}
    for chapter in ctx.deps.work.get("chapters", []):
        chapter_time = chapter.get("timePointId", chapter.get("time_point_id"))
        chapter_rank = -1 if chapter_time is None else chapter_ranks.get(str(chapter_time), -1)
        status = "after_now" if chapter_rank > selected_rank else "before_now"
        text = str(chapter.get("text", ""))
        for term in terms:
            if not term:
                continue
            start = 0
            occurrence = 0
            while True:
                pos = text.find(term, start)
                if pos < 0:
                    break
                occurrence += 1
                hit_key = (str(chapter.get("id")), pos)
                if not any((existing["chapter_id"], existing["position"]) == hit_key for existing in hits):
                    hits.append({"chapter_id": str(chapter.get("id")), "chapter_title": chapter.get("title", ""), "position": pos, "occurrence": occurrence, "term": term, "status": status, "excerpt": text[max(0, pos-40):pos+len(term)+40]})
                start = pos + len(term)
    chapter_order = {str(c.get("id")): i for i, c in enumerate(sorted(ctx.deps.work.get("chapters", []), key=lambda c: -1 if c.get("timePointId", c.get("time_point_id")) is None else ranks.get(str(c.get("timePointId", c.get("time_point_id"))), -1))) }
    hits.sort(key=lambda hit: (chapter_order.get(hit["chapter_id"], 0), hit["position"]))
    before_hits = [hit for hit in hits if hit["status"] == "before_now"]
    if before_hits:
        before_hits[0]["first"] = True
        before_hits[-1]["latest"] = True
    return {"found": bool(hits), "card_id": str(card.get("id")), "title": card.get("title", ""), "hits": hits}




def find_style_examples_tool(ctx: RunContext[AgentDeps], query: str, viewpoint_card_id: str | None = None, limit: int = 3) -> dict[str, Any]:
    """只返回正文段落；设定卡视角筛选不足时少给，不拿设定说明凑数。"""
    result = asyncio.run(semantic_search(ctx.deps.package, query, max(SEMANTIC_CORE_MIN_LIMIT, limit * SEMANTIC_CORE_LIMIT_MULTIPLIER)))
    mode = "stale" if result.get("stale") and result.get("available") else ("semantic" if result.get("available") else "unavailable")
    semantic_reason = "没有和这句话意思相近的内容" if mode == "semantic" and not result.get("hits") else None
    hits: list[dict[str, Any]] = []
    cards = {str(c.get("id")): c for c in ctx.deps.work.get("concepts", [])}
    card = cards.get(str(viewpoint_card_id)) if viewpoint_card_id else None
    terms = ([str(card.get("title", ""))] + [str(x) for x in card.get("aliases", [])]) if card else []
    for hit in result.get("hits", []):
        if hit.get("kind") != "chapter":
            continue
        chapter = next((c for c in ctx.deps.work.get("chapters", []) if str(c.get("id")) == str(hit.get("id"))), None)
        if chapter is None:
            continue
        text = str(chapter.get("text", ""))
        paragraphs = _paragraphs(text)
        spans = _search_chunk_spans(text)
        paragraph_index = _hit_paragraph(hit, paragraphs)
        if paragraph_index is None:
            if mode == "stale" and hit.get("field") == "text":
                excerpt = str(hit.get("excerpt", ""))
                if not terms or any(term and term in excerpt for term in terms):
                    hits.append({"chapter_id": str(hit["id"]), "chapter_title": chapter.get("title", ""), "paragraph_start": None, "paragraph_end": None, "score": hit.get("score"), "excerpt": excerpt, "position": "changed"})
            continue
        indices = paragraph_index if isinstance(paragraph_index, list) else [paragraph_index]
        for index in indices:
            if terms and not any(term and term in paragraphs[index] for term in terms):
                continue
            start, end = spans[index]
            hits.append({"chapter_id": str(hit["id"]), "chapter_title": chapter.get("title", ""), "paragraph_start": start, "paragraph_end": end, "score": hit.get("score"), "excerpt": paragraphs[index]})
    if mode == "unavailable":
        hits = []
    output = {"found": bool(hits), "mode": mode, "hits": hits[:limit], "reason": semantic_reason or result.get("reason") or ("索引过期，以下结果来自旧索引" if mode == "stale" else ("按意思搜索不可用" if mode == "unavailable" else "使用语义索引"))}
    return ctx.deps.call("find_style_examples", {"query": query, "viewpoint_card_id": viewpoint_card_id, "limit": limit}, output)


def read_timeline_tool(
    ctx: RunContext[AgentDeps], at: str | None = None,
) -> dict[str, Any]:
    """列出完整时间轴，或读取一个时间点的聚合详情；\"now\" 表示此刻，没有此刻时等价于 \"origin\"。记录到本轮的 at 是解析后的稳定时刻 id，不会记录字面 \"now\"。"""
    at = resolve_at_alias(at, ctx.deps.now_time_id)
    args = {"at": at}
    return ctx.deps.call(
        "read_timeline", args,
        read_timeline(ctx.deps.work, at, ctx.deps.now_time_id),
    )




async def read_chapter_tool(ctx: RunContext[AgentDeps], chapter_id: str, paragraph_start: int | None = None, paragraph_end: int | None = None) -> dict[str, Any]:
    """读取章节段落并按需附上只给模型看的摘要。一个换行就是一段（空行不算一段）；paragraph_start / paragraph_end 是 0 起的半开区间，paragraphs[i] 是第 paragraph_start+i+1 段，total 是全章段数。propose_text_change 的 after_paragraph / from_paragraph / to_paragraph 用的就是这套段号（1 起）。"""
    if paragraph_start is None and paragraph_end is None:
        paragraph_range = None
    else:
        start = paragraph_start or 0
        end = paragraph_end if paragraph_end is not None else start + 100
        paragraph_range = (start, end)
    args = {"chapter_id": chapter_id, "paragraph_start": paragraph_start, "paragraph_end": paragraph_end}
    if ctx.deps.summary_generator is None:
        result = read_chapter(
            ctx.deps.work, chapter_id, ctx.deps.now_time_id, paragraph_range,
            package=ctx.deps.package, thread_id=ctx.deps.thread_id,
        )
    else:
        result = await read_chapter_with_summary(
            ctx.deps.work, chapter_id, ctx.deps.now_time_id, package=ctx.deps.package,
            summary_generator=ctx.deps.summary_generator, paragraph_range=paragraph_range,
            thread_id=ctx.deps.thread_id,
        )
    return ctx.deps.call("read_chapter", args, result)






def read_context_list_tool(ctx: RunContext[AgentDeps], chapter_id: str, beat_id: str | None = None, selection: str | None = None, at: str | None = None) -> dict[str, Any]:
    """按焦点和此刻重算本轮上下文清单。优先用开场清单里的 id；给不出 id 时才用标题，重名会被打回来。"""
    at = resolve_at_alias(at, ctx.deps.now_time_id)
    args = {"chapter_id": chapter_id, "beat_id": beat_id, "selection": selection, "at": at}
    return ctx.deps.call("read_context_list", args, read_context_list(ctx.deps.work, chapter_id, beat_id, selection, at, ctx.deps.now_time_id))


def read_plan_node_tool(ctx: RunContext[AgentDeps], title_or_id: str) -> dict[str, Any]:
    """读取计划节点；message 会说明它是否已写进正文，以及节点时刻在当前写到的位置之前还是之后。没写进正文的仍只是计划，不代表既成事实。优先用 id；给不出 id 时才用精确标题，重名会被打回来。"""
    args = {"title_or_id": title_or_id}
    return ctx.deps.call("read_plan_node", args, read_plan_node(ctx.deps.work, title_or_id, ctx.deps.now_time_id, package=ctx.deps.package, thread_id=ctx.deps.thread_id))


def read_material_tool(ctx: RunContext[AgentDeps], title_or_id: str) -> dict[str, Any]:
    """读取一份参考资料的正文与使用提示。参考资料是不随故事时间变化的写作参考；随时间变化的人物、地点、物件、势力和关系是设定卡。优先用 id；给不出 id 时才用精确标题，重名会被打回来。"""
    args = {"title_or_id": title_or_id}
    return ctx.deps.call("read_material", args, read_material(ctx.deps.work, title_or_id, ctx.deps.now_time_id))



def propose_writing_rule_tool(ctx: RunContext[AgentDeps], text: str, rationale: str) -> dict[str, Any]:
    """提议新增全书写作守则；只写入变更清单，不修改作品。"""
    args = {"text": text, "rationale": rationale}
    return ctx.deps.call("propose_writing_rule", args, propose_writing_rule(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, text, rationale))


def _proposal_error(exc: InvalidTarget) -> dict[str, str]:
    return {"error": "invalid_target", "message": str(exc)}


_HEAD = TEXT_PROPOSAL_HEAD_LENGTH

# 每个带 action 的 propose 工具：合法 action 与各自要填的参数。工具说明和「action 无效」
# 的报错都从这一张出，不各写一份。作者 09-24 那一轮，模型为写章纲拿 propose_chapter 试了
# edit / update / set_outline / edit_outline，每次只回「章 action 无效」，不知道哪样才对。
# 说明文字里不用全角括号：报错里是「action（参数）」一段一段列的。
PROPOSE_ACTIONS: dict[str, tuple[str, dict[str, str]]] = {
    "propose_chapter": ("章", {
        "add": "要填 title；不给 id；volume_id、after_id 定落点，after_id 为空排在卷首；text、outline 可选，只在 add 时用",
        "rename": "要填 id、title",
        "move": "要填 id；volume_id、after_id 定落点，after_id 为空排在卷首",
        "remove": "要填 id",
    }),
    "propose_chapter_structure": ("章结构", {
        "split": "ids 只放要拆的那一章；要填 split_at_text、new_title，split_at_text 是正文里恰好出现一次、从段首开始的原文，新章从这里起",
        "merge": "ids 放至少两个相邻的章、按先后排；要填 keep_id，是 ids 里留下的那一章",
    }),
    "propose_beat": ("节拍", {
        "add": "要填 chapter_id、title；不给 id；after_id 为空排在最前；range_text、color、tail_following 可选",
        "move": "要填 id；after_id 为空排在最前",
        "set_range": "要填 id、range_text；range_text 是正文里恰好出现一次、从段首到段尾的原文，给 null 清掉范围",
        "remove": "要填 id",
    }),
    "propose_beat_structure": ("节拍结构", {
        "split": "ids 只放要拆的那一个节拍；要填 split_at_text、new_title，split_at_text 是正文里恰好出现一次、从段首开始的原文",
        "merge": "ids 放至少两个相邻的节拍、按先后排；要填 keep_id，是 ids 里留下的那一个",
    }),
    "propose_plan_node": ("计划节点", {
        "add": "要填 line_id、title、body；line_id 是故事线 id，不是章 id，先用 list_story_lines 查；不给 id；parent_id、after_id 定落点，after_id 为空排在同级最前",
        "edit_body": "要填 id、body",
        "move": "要填 id；after_id 为空排在同级最前",
        "remove": "要填 id",
    }),
    "propose_time_point": ("时刻", {
        "add": "要填 title；不给 id；parent_id、after_id 定落点，after_id 为空排在最前；description 可选",
        "move": "要填 id；parent_id、after_id 定落点",
        "edit": "要填 id，title、description 至少给一个",
        "remove": "要填 id",
    }),
    "propose_card": ("卡片", {
        "add": "要填 title、card_type；card_type 是自由文本，如人物、地点；不给 id；description、exists_from、exists_until 可选",
        "set_description": "要填 id、at、description；at 写 now、origin 或时间点 id",
        "set_existence": "要填 id、at；exists_from、exists_until 至少改一端，不改的那端写 unchanged",
    }),
    "propose_material": ("参考资料", {
        "add": "要填 title、body、use_when；不给 id；after_id 为空放在最前",
        "edit": "要填 id；body、use_when 至少给一个",
    }),
    "propose_relation": ("关系", {
        "add": "要填 a_id、b_id、relation_type、description；a_id、b_id 是两张概念卡的 id；不给 id；directed 可选",
        "remove": "要填 id，是关系 id，不用 a_id、b_id 推断",
    }),
    "propose_text_change": ("正文", {
        "insert_after": f"要填 after_paragraph、head、new_text；after_paragraph 为 0 表示插在最前，head 是第 after_paragraph 段开头 {_HEAD} 个字，为 0 时给空串",
        "replace_range": f"要填 from_paragraph、to_paragraph、head、new_text；段号 1 起、含两端，head 是第 from_paragraph 段开头 {_HEAD} 个字",
        "delete_range": f"要填 from_paragraph、to_paragraph、head；head 是第 from_paragraph 段开头 {_HEAD} 个字",
        "replace_exact": "要填 exact_text、new_text；exact_text 是正文里恰好出现一次的原文",
    }),
}


def _invalid_action(tool: str, action: str) -> InvalidTarget:
    family, actions = PROPOSE_ACTIONS[tool]
    listed = "；".join(f"{name}（{need}）" for name, need in actions.items())
    return InvalidTarget(
        f"{family} action 无效：「{action}」不认识。合法的 action 只有这几种，括号里是各自要填的参数：{listed}"
    )


_Tool = TypeVar("_Tool", bound=Callable[..., Any])


def _lists_actions(tool: str) -> Callable[[_Tool], _Tool]:
    """Append the legal actions to the docstring pydantic-ai sends as the tool description."""
    def decorate(function: _Tool) -> _Tool:
        _family, actions = PROPOSE_ACTIONS[tool]
        lines = "\n".join(f"- {name}：{need}" for name, need in actions.items())
        function.__doc__ = f"{function.__doc__}\n\naction 只能是下面几种，参数不确定先看这里：\n{lines}"
        return function
    return decorate


@_lists_actions("propose_chapter")
def propose_chapter_tool(
    ctx: RunContext[AgentDeps], action: str, id: str | None, volume_id: str | None,
    after_id: str | None, title: str | None, text: str | None, outline: str | None,
    rationale: str,
) -> dict[str, Any]:
    """新增、改名、移动或删除章节；id 与落点均显式传入。text、outline 只在 add 新增章节时用。"""
    args = {"action": action, "id": id, "volume_id": volume_id, "after_id": after_id, "title": title, "text": text, "outline": outline, "rationale": rationale}
    try:
        if action not in PROPOSE_ACTIONS["propose_chapter"][1]:
            raise _invalid_action("propose_chapter", action)
        # Empty strings are how a model leaves a nullable slot alone; only real content is a request.
        if action != "add" and outline:
            raise InvalidTarget("outline 只在 add 新增章节时用；已有章节的章纲目前提不了，照实告诉作者")
        if action != "add" and text:
            raise InvalidTarget("text 只在 add 新增章节时用；改已有章节的正文用 propose_text_change")
        if action == "add":
            if id is not None:
                raise InvalidTarget("新增章节不接受 id")
            if title is None:
                raise InvalidTarget("新增章节必须提供 title")
            result = propose_chapter_add(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, volume_id, after_id, title, text or "", outline or "", rationale)
        elif action == "rename":
            if id is None:
                raise InvalidTarget("改名章节必须提供 id")
            if title is None:
                raise InvalidTarget("改名章节必须提供 title")
            result = propose_chapter_rename(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, title, rationale)
        elif action == "move":
            if id is None:
                raise InvalidTarget("移动章节必须提供 id")
            result = propose_chapter_move(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, volume_id, after_id, rationale)
        elif action == "remove":
            if id is None:
                raise InvalidTarget("删除章节必须提供 id")
            result = propose_chapter_remove(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, rationale)
        else:
            raise _invalid_action("propose_chapter", action)
    except InvalidTarget as exc:
        result = _proposal_error(exc)
    return ctx.deps.call("propose_chapter", args, result)


@_lists_actions("propose_chapter_structure")
def propose_chapter_structure_tool(
    ctx: RunContext[AgentDeps], action: str, ids: list[str], split_at_text: str | None,
    new_title: str | None, keep_id: str | None, rationale: str,
) -> dict[str, Any]:
    """按唯一原文拆章，或合并相邻章节；拆合独立于章节日常编辑。"""
    args = {"action": action, "ids": ids, "split_at_text": split_at_text, "new_title": new_title, "keep_id": keep_id, "rationale": rationale}
    try:
        if action == "split":
            if len(ids) != 1 or split_at_text is None or new_title is None:
                raise InvalidTarget("拆章必须提供一个 id、split_at_text 和 new_title")
            result = propose_chapter_split(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, ids[0], split_at_text, new_title, rationale)
        elif action == "merge":
            if len(ids) < 2 or keep_id is None:
                raise InvalidTarget("合章必须提供至少两个 ids 和 keep_id")
            result = propose_chapter_merge(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, ids, keep_id, rationale)
        else:
            raise _invalid_action("propose_chapter_structure", action)
    except InvalidTarget as exc:
        result = _proposal_error(exc)
    return ctx.deps.call("propose_chapter_structure", args, result)


@_lists_actions("propose_beat")
def propose_beat_tool(
    ctx: RunContext[AgentDeps], action: str, id: str | None, chapter_id: str | None,
    after_id: str | None, title: str | None, range_text: str | None, color: str | None,
    tail_following: bool | None, rationale: str,
) -> dict[str, Any]:
    """新增、移动、改范围或删除节拍；after_id 为空表示排在最前。"""
    args = {"action": action, "id": id, "chapter_id": chapter_id, "after_id": after_id, "title": title, "range_text": range_text, "color": color, "tail_following": tail_following, "rationale": rationale}
    try:
        if action == "add":
            if id is not None:
                raise InvalidTarget("新增节拍不接受 id")
            if chapter_id is None or title is None:
                raise InvalidTarget("新增节拍必须提供 chapter_id 和 title")
            result = propose_beat_add(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, chapter_id, after_id, title, range_text, color, bool(tail_following), rationale)
        elif action == "move":
            if id is None:
                raise InvalidTarget("移动节拍必须提供 id")
            result = propose_beat_move(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, after_id, rationale)
        elif action == "set_range":
            if id is None:
                raise InvalidTarget("修改节拍范围必须提供 id")
            result = propose_beat_range(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, range_text, rationale)
        elif action == "remove":
            if id is None:
                raise InvalidTarget("删除节拍必须提供 id")
            result = propose_beat_remove(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, rationale)
        else:
            raise _invalid_action("propose_beat", action)
    except InvalidTarget as exc:
        result = _proposal_error(exc)
    return ctx.deps.call("propose_beat", args, result)


@_lists_actions("propose_beat_structure")
def propose_beat_structure_tool(
    ctx: RunContext[AgentDeps], action: str, ids: list[str], split_at_text: str | None,
    new_title: str | None, keep_id: str | None, rationale: str,
) -> dict[str, Any]:
    """按唯一原文拆节拍，或合并相邻节拍。"""
    args = {"action": action, "ids": ids, "split_at_text": split_at_text, "new_title": new_title, "keep_id": keep_id, "rationale": rationale}
    try:
        if action == "split":
            if len(ids) != 1 or split_at_text is None or new_title is None:
                raise InvalidTarget("拆节拍必须提供一个 id、split_at_text 和 new_title")
            result = propose_beat_split(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, ids[0], split_at_text, new_title, rationale)
        elif action == "merge":
            if len(ids) < 2 or keep_id is None:
                raise InvalidTarget("合节拍必须提供至少两个 ids 和 keep_id")
            result = propose_beat_merge(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, ids, keep_id, rationale)
        else:
            raise _invalid_action("propose_beat_structure", action)
    except InvalidTarget as exc:
        result = _proposal_error(exc)
    return ctx.deps.call("propose_beat_structure", args, result)


def read_card_tool(
    ctx: RunContext[AgentDeps], id: str, at: str, include: list[str] | None = None,
    version_at_ids: list[str] | None = None,
) -> dict[str, Any]:
    """按 id 和显式时刻组合读取卡片的当前状态、版本、出场和称谓。"""
    includes = ["current"] if include is None else include
    allowed = {"current", "versions", "appearances", "aliases_terms"}
    result: dict[str, Any]
    if not set(includes) <= allowed:
        result = {"error": "invalid_target", "message": "read_card include 只能包含 current、versions、appearances、aliases_terms"}
    else:
        result = {}
        if "current" in includes:
            current = read_setting_card(ctx.deps.work, id, at, package=ctx.deps.package, thread_id=ctx.deps.thread_id)
            if "versions" not in includes:
                current.pop("versions", None)
            result.update(current)
        if "versions" in includes:
            result["versions"] = read_card_versions(ctx.deps.work, id, version_at_ids, ctx.deps.now_time_id).get("versions", [])
        if "appearances" in includes:
            result["appearances"] = _read_appearances_result(ctx, id, at)
        if "aliases_terms" in includes:
            result["aliases_terms"] = read_aliases_terms(ctx.deps.work, id, at, ctx.deps.now_time_id).get("terms", [])
    args = {"id": id, "at": at, "include": includes, "version_at_ids": version_at_ids}
    return ctx.deps.call("read_card", args, result)


CHAPTER_CATALOG_DEFAULT_LIMIT = 50
CHAPTER_CATALOG_MAX_LIMIT = 100


def _search_truncation_note(result: dict[str, Any], limit: int) -> tuple[int, bool, str]:
    raw_remaining = result.get("remaining")
    raw_total = result.get("total")
    returned = len(result.get("hits", []))
    if isinstance(raw_remaining, int) and not isinstance(raw_remaining, bool) and raw_remaining > 0:
        remaining = raw_remaining
        exact = result.get("remaining_exact") is not False
    elif isinstance(raw_total, int) and not isinstance(raw_total, bool) and raw_total > returned:
        remaining = raw_total - returned
        exact = True
    else:
        remaining = 1
        exact = False
    qualifier = "" if exact else "至少 "
    note = (
        f"还有 {qualifier}{remaining} 条命中未返回；可提高 limit（当前为 {limit}）或换关键词、"
        "缩小 chapter_ids 范围继续检索；不能把当前结果当成全书完整命中。"
    )
    return remaining, exact, note


def search_manuscript_tool(
    ctx: RunContext[AgentDeps], query: str, mode: str, chapter_ids: list[str] | None = None, limit: int = 8,
) -> dict[str, Any]:
    """以关键词或语义搜索正文；mode 必须明确；truncated 为真时按提示缩小范围继续查。"""
    args = {"query": query, "mode": mode, "chapter_ids": chapter_ids, "limit": limit}
    if mode == "keyword":
        result = {**search_text(ctx.deps.work, query, ctx.deps.now_time_id, chapter_ids, limit, package=ctx.deps.package, thread_id=ctx.deps.thread_id), "mode": "keyword"}
    elif mode == "semantic":
        result = _semantic_search_result(ctx, query, chapter_ids, limit)
    else:
        result = {"error": "invalid_target", "message": "搜索 mode 必须是 keyword 或 semantic"}
    if result.get("truncated") is True:
        remaining, exact, note = _search_truncation_note(result, limit)
        result = {
            **result,
            "remaining": remaining,
            "remaining_exact": exact,
            "truncation_note": note,
        }
    return ctx.deps.call("search_manuscript", args, result)


def list_chapters_tool(
    ctx: RunContext[AgentDeps], volume_id: str | None = None, offset: int = 0,
    limit: int = CHAPTER_CATALOG_DEFAULT_LIMIT,
) -> dict[str, Any]:
    """按卷序和章序分页列目录；每章含所在卷、字数、章纲标记，truncated 时照 pagination_note 翻页。"""
    args = {"volume_id": volume_id, "offset": offset, "limit": limit}
    if not isinstance(offset, int) or isinstance(offset, bool) or offset < 0:
        result: dict[str, Any] = {"error": "invalid_target", "message": "章节目录 offset 必须是非负整数"}
    elif not isinstance(limit, int) or isinstance(limit, bool) or not 1 <= limit <= CHAPTER_CATALOG_MAX_LIMIT:
        result = {
            "error": "invalid_target",
            "message": f"章节目录 limit 必须是 1 到 {CHAPTER_CATALOG_MAX_LIMIT} 的整数",
        }
    elif volume_id is not None and volume_id not in {
        str(volume.get("id")) for volume in ctx.deps.work.get("volumes", [])
    }:
        # 认不出的卷不回一页空目录：那会让模型以为「这一卷没有章」。说清楚认不出、怎么看全书。
        result = {
            "error": "invalid_target",
            "message": f"没有 id 为 {volume_id} 的卷；不传 volume_id 可以列全书目录。",
        }
    else:
        volumes = {
            str(volume.get("id")): volume
            for volume in ctx.deps.work.get("volumes", [])
        }

        def narrative_key(chapter: dict[str, Any]) -> tuple[int, int, str, int, str]:
            chapter_volume_id = str(chapter.get("volumeId"))
            volume = volumes.get(chapter_volume_id)
            if volume is None:
                return (1, 0, "", int(chapter.get("position", 0)), str(chapter.get("id")))
            return (
                0,
                int(volume.get("position", 0)),
                chapter_volume_id,
                int(chapter.get("position", 0)),
                str(chapter.get("id")),
            )

        chapters = [
            chapter
            for chapter in ctx.deps.work.get("chapters", [])
            if volume_id is None or str(chapter.get("volumeId")) == volume_id
        ]
        chapters.sort(key=narrative_key)
        selected = chapters[offset:offset + limit]
        items = []
        for chapter in selected:
            chapter_volume_id = chapter.get("volumeId")
            volume = volumes.get(str(chapter_volume_id))
            items.append({
                "id": str(chapter.get("id")),
                "title": str(chapter.get("title", "")),
                "volume_id": chapter_volume_id,
                "volume_title": str(volume.get("title", "")) if volume is not None else None,
                "position": chapter.get("position"),
                "word_count": chapter.get("wordCount"),
                "has_outline": bool(str(chapter.get("outline", "")).strip()),
            })
        total = len(chapters)
        consumed = offset + len(items)
        remaining = max(0, total - consumed)
        next_offset = consumed if remaining > 0 else None
        if next_offset is not None:
            pagination_note = (
                f"还有 {remaining} 章未返回；请用 offset={next_offset}、limit={limit} "
                "再调用 list_chapters。"
            )
        elif offset >= total > 0:
            pagination_note = f"没有更多章节；当前范围共 {total} 章。"
        else:
            pagination_note = f"已返回当前范围全部 {total} 章。"
        result = {
            "items": items,
            "total": total,
            "offset": offset,
            "limit": limit,
            "remaining": remaining,
            "next_offset": next_offset,
            "truncated": next_offset is not None,
            "pagination_note": pagination_note,
        }
    return ctx.deps.call("list_chapters", args, result)























def list_story_lines_tool(ctx: RunContext[AgentDeps]) -> dict[str, Any]:
    """列出全书的故事线：id、标题、各挂着几个计划节点。新增计划节点要的 line_id 从这里取，它不是章 id。"""
    return ctx.deps.call("list_story_lines", {}, list_story_lines(ctx.deps.work))


@_lists_actions("propose_material")
def propose_material_tool(
    ctx: RunContext[AgentDeps], action: str, id: str | None, title: str | None,
    body: str | None, use_when: str | None, after_id: str | None, rationale: str,
) -> dict[str, Any]:
    """新增或编辑参考资料。参考资料是不随故事时间变化的写作参考；随时间变化的人物、地点、物件、势力和关系是设定卡。设定卡用 propose_card。after_id 为空表示放在最前。"""
    args = {"action": action, "id": id, "title": title, "body": body, "use_when": use_when, "after_id": after_id, "rationale": rationale}
    try:
        if action == "add":
            if id is not None:
                raise InvalidTarget("新增参考资料不接受 id")
            if title is None or body is None or use_when is None:
                raise InvalidTarget("新增参考资料需要 title、body、use_when")
            result = propose_material_add(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, title, body, use_when, after_id, rationale)
        elif action == "edit":
            if id is None:
                raise InvalidTarget("编辑参考资料必须提供 id")
            result = propose_material_edit(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, body, use_when, rationale)
        else:
            raise _invalid_action("propose_material", action)
    except InvalidTarget as exc:
        result = {"error": "invalid_target", "message": str(exc)}
    return ctx.deps.call("propose_material", args, result)

@_lists_actions("propose_text_change")
def propose_text_change_tool(
    ctx: RunContext[AgentDeps], chapter_id: str, action: str, new_text: str,
    rationale: str, after_paragraph: int | None = None,
    from_paragraph: int | None = None, to_paragraph: int | None = None,
    head: str | None = None, exact_text: str | None = None,
) -> dict[str, Any]:
    """按 action 提议正文改动；落库 target 继续使用旧字段名。"""
    args = {
        "chapter_id": chapter_id, "action": action, "new_text": new_text,
        "rationale": rationale, "after_paragraph": after_paragraph,
        "from_paragraph": from_paragraph, "to_paragraph": to_paragraph,
        "head": head, "exact_text": exact_text,
    }
    try:
        if action not in PROPOSE_ACTIONS["propose_text_change"][1]:
            raise _invalid_action("propose_text_change", action)
        if action == "insert_after":
            anchored_text = ""
            result = propose_text_change(
                ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id,
                chapter_id, anchored_text, new_text, rationale,
                ctx.deps.now_time_id, after_paragraph=after_paragraph, head=head,
            )
        elif action == "replace_range":
            result = propose_text_change(
                ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id,
                chapter_id, "", new_text, rationale,
                ctx.deps.now_time_id, replace_from=from_paragraph, replace_to=to_paragraph, head=head,
            )
        elif action == "delete_range":
            result = propose_text_change(
                ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id,
                chapter_id, "", "", rationale,
                ctx.deps.now_time_id, delete_from=from_paragraph, delete_to=to_paragraph, head=head,
            )
        else:
            if not exact_text:
                raise InvalidTarget("replace_exact 必须提供 exact_text")
            result = propose_text_change(
                ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id,
                chapter_id, exact_text, new_text, rationale, ctx.deps.now_time_id,
            )
    except InvalidTarget as exc:
        result = {"error": "invalid_target", "message": str(exc)}
    return ctx.deps.call("propose_text_change", args, result)

@_lists_actions("propose_plan_node")
def propose_plan_node_tool(
    ctx: RunContext[AgentDeps], action: str, id: str | None, line_id: str | None,
    parent_id: str | None, after_id: str | None, title: str | None,
    body: str | None, rationale: str,
) -> dict[str, Any]:
    """新增、编辑正文、移动或删除计划节点；line_id 是 story line ID，不是 chapter ID，必须先读上下文；after_id 为空表示同级最前。"""
    args = {"action": action, "id": id, "line_id": line_id, "parent_id": parent_id, "after_id": after_id, "title": title, "body": body, "rationale": rationale}
    try:
        if action == "add":
            # Before asking for a line_id: a book with no story line cannot supply one.
            if not ctx.deps.work.get("lines"):
                raise InvalidTarget(NO_STORY_LINES)
            if id is not None or line_id is None or title is None or body is None:
                raise InvalidTarget("新增计划节点需要 line_id、title、body，且不接受 id")
            result = propose_plan_node_add(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, line_id, parent_id, after_id, title, body, rationale)
        elif action == "edit_body":
            if id is None or body is None:
                raise InvalidTarget("编辑计划节点必须提供 id 和 body")
            result = propose_description_change(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, {"id": id}, body, rationale, None, ctx.deps.now_time_id)
        elif action == "move":
            if id is None:
                raise InvalidTarget("移动计划节点必须提供 id")
            result = propose_plan_node_move(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, after_id, rationale)
        elif action == "remove":
            if id is None:
                raise InvalidTarget("删除计划节点必须提供 id")
            result = propose_plan_node_remove(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, rationale)
        else:
            raise _invalid_action("propose_plan_node", action)
    except InvalidTarget as exc:
        result = {"error": "invalid_target", "message": str(exc)}
    return ctx.deps.call("propose_plan_node", args, result)


@_lists_actions("propose_card")
def propose_card_tool(
    ctx: RunContext[AgentDeps], action: str, id: str | None, at: str | None,
    description: str | None, exists_from: str | None, exists_until: str | None,
    rationale: str, *, title: str | None = None, card_type: str | None = None,
) -> dict[str, Any]:
    """按显式时刻操作设定卡（按 id 反查）：只能用 set_description、set_existence 或 add。修改已有卡必须给字符串 id；add 用于正文出现尚不存在的人物、地点、物件、势力等卡，必须给 title 和自由文本 card_type，description/存在区间可选。先建卡，称谓/aliases 另行处理。"""
    resolved_at = resolve_at_alias(at, ctx.deps.now_time_id)
    resolved_from = resolve_at_alias(exists_from, ctx.deps.now_time_id) if exists_from not in (None, "unchanged", "forever") else exists_from
    resolved_until = resolve_at_alias(exists_until, ctx.deps.now_time_id) if exists_until not in (None, "unchanged", "forever") else exists_until
    args = {"action": action, "id": id, "at": resolved_at, "description": description, "exists_from": resolved_from, "exists_until": resolved_until, "title": title, "card_type": card_type, "rationale": rationale}
    try:
        if action not in PROPOSE_ACTIONS["propose_card"][1]:
            raise _invalid_action("propose_card", action)
        if action == "add":
            if not title:
                raise InvalidTarget("新建设定卡必须提供 title")
            if not card_type:
                raise InvalidTarget("新建设定卡必须提供 card_type")
            card_id = _new_ulid()
            existence = resolve_card_existence_payload(
                ctx.deps.package, exists_from, exists_until, ctx.deps.now_time_id,
                reject_unchanged=True,
            )
            payload = {
                "id": card_id,
                "title": title,
                "type": card_type,
                "description": description or "",
                "exists_from": existence.get("exists_from"),
                "exists_until": existence.get("exists_until"),
            }
            result = {"message": "已记入清单", "item": append_item(ctx.deps.package, thread_id=ctx.deps.thread_id, round_id=ctx.deps.round_id, kind="card.add", target={"kind": "concept", "id": card_id}, payload=payload, rationale=rationale, base={})}
        elif not id:
            raise InvalidTarget("卡片操作必须提供 id")
        elif resolved_at is None:
            raise InvalidTarget("卡片操作必须显式提供 at")
        elif action == "set_description":
            if description is None:
                raise InvalidTarget("设置卡片描述必须提供 description")
            result = propose_description_change(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, {"id": id}, description, rationale, resolved_at, ctx.deps.now_time_id)
        elif action == "set_existence":
            if exists_from == "unchanged" and exists_until == "unchanged":
                raise InvalidTarget("设置卡片存在性至少要改一端")
            result = propose_card_existence(
                ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id,
                None if resolved_from in (None, "unchanged") else resolved_from,
                None if resolved_until in (None, "unchanged") else resolved_until,
                rationale, ctx.deps.now_time_id,
            )
        else:
            raise _invalid_action("propose_card", action)
    except InvalidTarget as exc:
        result = {"error": "invalid_target", "message": str(exc)}
    return ctx.deps.call("propose_card", args, result)


@_lists_actions("propose_time_point")
def propose_time_point_tool(
    ctx: RunContext[AgentDeps], action: str, id: str | None, parent_id: str | None,
    after_id: str | None, title: str | None, description: str | None, rationale: str,
) -> dict[str, Any]:
    """新增、移动、编辑或删除时刻；时刻和位置必须显式传入，after_id 为空表示最前。"""
    args = {"action": action, "id": id, "parent_id": parent_id, "after_id": after_id, "title": title, "description": description, "rationale": rationale}
    try:
        if action == "add":
            if id is not None or title is None:
                raise InvalidTarget("新增时刻不接受 id 且必须提供 title")
            from .agent_tools import propose_time_point_add
            result = propose_time_point_add(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, parent_id, after_id, title, description, rationale)
        elif action == "move":
            if id is None:
                raise InvalidTarget("移动时刻必须提供 id")
            from .agent_tools import propose_time_point_move
            result = propose_time_point_move(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, parent_id, after_id, rationale)
        elif action == "edit":
            if id is None:
                raise InvalidTarget("编辑时刻必须提供 id")
            from .agent_tools import propose_time_point_rename
            result = propose_time_point_rename(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, title, description, rationale)
        elif action == "remove":
            if id is None:
                raise InvalidTarget("删除时刻必须提供 id")
            from .agent_tools import propose_time_point_remove
            result = propose_time_point_remove(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, rationale)
        else:
            raise _invalid_action("propose_time_point", action)
    except InvalidTarget as exc:
        result = {"error": "invalid_target", "message": str(exc)}
    return ctx.deps.call("propose_time_point", args, result)

@_lists_actions("propose_relation")
def propose_relation_tool(
    ctx: RunContext[AgentDeps], action: str, id: str | None, a_id: str | None,
    b_id: str | None, relation_type: str | None, description: str | None,
    directed: bool | None, rationale: str,
) -> dict[str, Any]:
    """新增或删除关系；删除只认关系 id，不用 a_id/b_id 推断。"""
    args = {"action": action, "id": id, "a_id": a_id, "b_id": b_id, "relation_type": relation_type, "description": description, "directed": directed, "rationale": rationale}
    try:
        if action == "add":
            if id is not None or a_id is None or b_id is None or relation_type is None or description is None:
                raise InvalidTarget("新增关系需要 a_id、b_id、relation_type、description，且不接受 id")
            result = propose_relation_add(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, a_id, b_id, relation_type, description, rationale, bool(directed))
        elif action == "remove":
            if id is None:
                raise InvalidTarget("删除关系必须提供 id")
            result = propose_relation_remove(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, rationale)
        else:
            raise _invalid_action("propose_relation", action)
    except InvalidTarget as exc:
        result = {"error": "invalid_target", "message": str(exc)}
    return ctx.deps.call("propose_relation", args, result)

def configured_model() -> Any | None:
    """Return the configured model object; absence is a normal disabled state."""
    return _configured_model()

def _derived_from_item_id(payload: dict[str, Any]) -> str | None:
    forwarded = payload.get("forwardedProps")
    if not isinstance(forwarded, dict) or "derivedFromItemId" not in forwarded:
        return None
    item_id = forwarded["derivedFromItemId"]
    if not isinstance(item_id, str) or not item_id:
        raise ValueError("forwardedProps.derivedFromItemId must be a non-empty string")
    return item_id

def _chosen_direction_id(payload: dict[str, Any]) -> str | None:
    forwarded = payload.get("forwardedProps")
    if not isinstance(forwarded, dict) or "chosenDirectionId" not in forwarded:
        return None
    direction_id = forwarded["chosenDirectionId"]
    if not isinstance(direction_id, str) or not direction_id:
        raise ValueError("forwardedProps.chosenDirectionId must be a non-empty string")
    return direction_id

def _context_text(payload: dict[str, Any]) -> str:
    forwarded = payload.get("forwardedProps")
    if isinstance(forwarded, dict) and isinstance(forwarded.get("contextText"), str):
        return str(forwarded["contextText"])
    # AG-UI state is deliberately not a fallback: adopting it would require
    # maintaining bidirectional STATE_SNAPSHOT/STATE_DELTA synchronization.
    return ""

def _proposal_target_name(work: dict[str, Any], item: dict[str, Any]) -> str:
    target = item["target"]
    payload = item["payload"]
    kind = str(item["kind"])
    if kind in {"chapter.add", "beat.add", "material.add", "plan.node.add", "time.point.add"}:
        return str(payload.get("title") or "未命名新增项")
    if kind == "writing.rule.add":
        return f"写作守则「{str(payload.get('text', ''))[:24]}」"

    concepts = {str(row.get("id")): str(row.get("title") or "未命名卡片")
                for row in work.get("concepts", [])}
    labels: dict[str, str] = {}
    for chapter in work.get("chapters", []):
        labels[str(chapter.get("id"))] = str(chapter.get("title") or "未命名章节")
        for beat in chapter.get("beats", []):
            labels[str(beat.get("id"))] = str(beat.get("title") or "未命名节拍")
    for section in ("nodes", "concepts", "materials", "timeNodes"):
        for row in work.get(section, []):
            labels[str(row.get("id"))] = str(row.get("title") or "目标名称未知")
    for relation in work.get("relations", []):
        left = concepts.get(str(relation.get("aId")), "未知卡片")
        right = concepts.get(str(relation.get("bId")), "未知卡片")
        labels[str(relation.get("id"))] = f"{left}—{right}"

    if kind == "relation.add":
        left = concepts.get(str(target.get("a_id")), "未知卡片")
        right = concepts.get(str(target.get("b_id")), "未知卡片")
        return f"{left}—{right}"
    if kind.startswith(("chapter.", "text.")):
        ids = target.get("chapterIds") or [target.get("chapter_id", target.get("chapterId", payload.get("chapterId")))]
    elif kind.startswith("beat."):
        ids = target.get("beatIds") or [target.get("beatId", payload.get("beatId"))]
    elif kind.startswith("material."):
        ids = [target.get("materialId", payload.get("materialId"))]
    else:
        ids = [target.get("id", payload.get("id"))]
    names = [labels[str(value)] for value in ids if value is not None and str(value) in labels]
    return "、".join(names) if names else "目标名称未知"

def _current_payload_text(payload: dict[str, Any]) -> str | None:
    for key in ("text", "description", "title", "body", "useWhen"):
        value = payload.get(key)
        if isinstance(value, str) and value:
            return value.replace("\n", " ")[:80]
    after = payload.get("after")
    if isinstance(after, dict):
        parts = [str(value).replace("\n", " ") for value in after.values()
                 if isinstance(value, str) and value]
        if parts:
            return "；".join(parts)[:80]
    return None

# About 1,500 Chinese characters fits roughly seven or eight short chapter summaries
# while leaving the model room for the current request and its answer.
CHAPTER_RECAP_BUDGET = 1500


def _chapter_recap(work: dict[str, Any], package: str, current_chapter_id: str) -> str | None:
    """Render model-only recap; stale summaries stay honest and never generate here."""
    chapters = sorted(
        work.get("chapters", []), key=lambda row: (int(row.get("position", 0)), str(row.get("id", "")))
    )
    current_index = next((index for index, row in enumerate(chapters) if str(row.get("id")) == current_chapter_id), None)
    if current_index is None or current_index == 0:
        return None

    selected: list[str] = []
    used = len("前情提要：")
    for chapter in reversed(chapters[:current_index]):
        chapter_id = str(chapter["id"])
        loaded = load_chapter_summary(package, chapter_id, int(chapter.get("version", 0)))
        if loaded is None or not loaded[0] or not loaded[1]:
            text = "这一章还没有摘要"
        else:
            text = loaded[0]
        line = f"{chapter.get('title') or '未命名章节'}：{text}"
        extra = len(line) + (1 if selected else 0)
        if selected and used + extra > CHAPTER_RECAP_BUDGET:
            break
        selected.append(line)
        used += extra
    if not selected:
        return None
    selected.reverse()
    return "前情提要：\n" + "\n".join(selected)


def _proposal_outcomes(work: dict[str, Any], package: str, thread_id: str) -> str | None:
    items = list_thread_items(package, thread_id, limit=20)
    if not items:
        return None
    lines: list[str] = []
    for item in items:
        status = item["status"]
        if status == "adopted":
            outcome = "作者改过后采纳" if item["editedByAuthor"] else "已采纳"
        elif status == "rejected":
            outcome = "放弃"
        elif status == "pending":
            outcome = "还在待定"
        elif status == "superseded":
            outcome = "已被同组选择取代"
        elif status == "reverted":
            # Legacy rows only: since 2026-09-23 an undo returns the item to
            # `pending` (author: "撤销后可以再应用"), so it reports as 还在待定.
            outcome = "采纳后已撤回"
        else:
            outcome = "已失效"
        fields = [f"第 {item['position'] + 1} 条", str(item["kind"]),
                  _proposal_target_name(work, item), outcome]
        if status == "adopted" and item["editedByAuthor"]:
            current = _current_payload_text(item["payload"])
            if current:
                fields.append(f"当前内容：{current}")
        if item.get("outcomeNote"):
            fields.append(f"作者理由：{item['outcomeNote']}")
        lines.append("｜".join(fields))
    return "这条对话最近的提议结局（最多 20 条，按创建顺序）：\n" + "\n".join(lines)

def _user_message(payload: dict[str, Any]) -> tuple[dict[str, Any], str]:
    messages = payload.get("messages")
    if not isinstance(messages, list):
        raise TypeError("messages must be a list")
    users = [item for item in messages if isinstance(item, dict) and item.get("role") == "user"]
    if not users:
        raise ValueError("a user message is required")
    latest = users[-1]
    content = latest.get("content", "")
    return latest, content if isinstance(content, str) else json.dumps(content, ensure_ascii=False)

def _summary_generator(model: Any) -> Any:
    async def generate(*, chapter_id: str, chapter_title: str, chapter_text: str) -> str:
        return await generate_chapter_summary(
            chapter_id=chapter_id, chapter_title=chapter_title, chapter_text=chapter_text, model=model,
        )

    return generate

async def dispatch(request: Any, package: str, *, thread_id: str, now_time_id: str | None,
                  focus: dict[str, Any]) -> Any:
    from pydantic_ai.ui.ag_ui import AGUIAdapter
    from starlette.requests import Request

    from .settings import ModelUnavailableError, reset_package, set_package
    package_token = set_package(package)
    try:
        try:
            model = configured_model()
        except ModelUnavailableError as exc:
            from fastapi.responses import JSONResponse
            return JSONResponse(status_code=503, content={
                "error": "model_unavailable",
                "detail": str(exc),
            })
    finally:
        reset_package(package_token)
    if not model:
        from fastapi.responses import JSONResponse
        return JSONResponse(status_code=503, content={
            "error": "model_not_configured",
            "detail": "未配置模型；请前往项目设置配置模型",
        })
    from fastapi import HTTPException
    body_reader = request.__getattribute__("body")
    raw_body = await body_reader()
    if not raw_body:
        raise HTTPException(status_code=400, detail="request body must be non-empty JSON")
    try:
        payload = json.loads(raw_body)
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise HTTPException(status_code=400, detail="request body must be valid JSON") from exc
    if not isinstance(payload, dict):
        raise HTTPException(status_code=422, detail="request body must be a JSON object")
    try:
        latest_user, user_message = _user_message(payload)
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    # The protocol normally resends the whole client-owned thread. It is not
    # authoritative here: only the newly submitted user message crosses into
    # the adapter; prior messages come exclusively from collab.sqlite3.
    filtered = dict(payload)
    filtered["messages"] = [latest_user]
    # Client-declared tools cannot complete through this server-owned-history
    # boundary, so do not advertise them to the model.
    filtered["tools"] = []
    context_text = _context_text(payload)
    forwarded_props = payload.get("forwardedProps")
    include_recap = isinstance(forwarded_props, dict) and forwarded_props.get("includeRecap") is True
    try:
        chosen_direction_id = _chosen_direction_id(payload)
        derived_item_id = validate_derived_from_item(
            package, thread_id, _derived_from_item_id(payload),
        )
    except InvalidDerivedFromItem as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    body = json.dumps(filtered, ensure_ascii=False).encode()
    sent = False

    async def receive() -> dict[str, Any]:
        nonlocal sent
        if not sent:
            sent = True
            return {"type": "http.request", "body": body, "more_body": False}
        await asyncio.sleep(3600)
        return {"type": "http.request", "body": b"", "more_body": False}

    filtered_request = Request(request.scope, receive)
    work = load_work(package)
    round_id = str(uuid4())
    deps = AgentDeps(
        work=work, now_time_id=now_time_id, focus=focus,
        package=package, thread_id=thread_id, round_id=round_id,
        summary_generator=_summary_generator(model),
    )
    history = load_history(package, thread_id)
    focus_line = f"当前焦点是{focus.get('kind', '未知类型')}，id 为 {focus.get('id', focus.get('chapterId', '未知'))}。"
    outcome_text = _proposal_outcomes(work, package, thread_id)
    recap_text = _chapter_recap(
        work, package, str(focus.get("id", focus.get("chapterId", "")))
    ) if include_recap else None
    instructions = "\n".join(filter(None, [
        focus_line,
        recap_text,
        f"本轮开场上下文清单（作者已确认，原文如下）：\n{context_text}" if context_text else None,
        f"作者这一轮选定的方向 id：{chosen_direction_id}" if chosen_direction_id else None,
        outcome_text,
    ]))
    round_saved = False

    def persist_round(messages: list[Any]) -> None:
        nonlocal round_saved
        save_round(package, thread_id=thread_id, round_id=round_id, focus=focus,
                   user_message=user_message, context_text=context_text,
                   messages=messages, tool_calls=deps.tool_calls)
        round_saved = True

    async def on_complete(result: Any) -> None:
        persist_round(list(result.new_messages()))

    model_settings = None
    effort = reasoning_effort(package)
    if effort:
        from typing import cast

        from pydantic_ai.models.openai import OpenAIChatModelSettings
        model_settings = OpenAIChatModelSettings(openai_reasoning_effort=cast(Any, effort))
    with derived_from_item(derived_item_id):
        response = await AGUIAdapter.dispatch_request(
            filtered_request, agent=_get_agent(), model=model, message_history=history, deps=deps,
            instructions=instructions, on_complete=on_complete, conversation_id=thread_id,
            model_settings=model_settings,
        )
    # Starlette's streaming response exposes the body iterator here; keep the
    # dependency-integration seam searchable for upgrades.
    original_body = getattr(response, "body_iterator", None)
    if original_body is None:
        return response

    async def scoped_body():
        try:
            with derived_from_item(derived_item_id):
                async for chunk in original_body:
                    yield chunk
        finally:
            if deps.tool_calls and not round_saved:
                persist_round([])

    response.body_iterator = scoped_body()  # type: ignore[attr-defined]
    return response
