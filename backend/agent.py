"""Pydantic-AI agent loop and its request-scoped read tools."""
from __future__ import annotations

import asyncio
import json
from dataclasses import dataclass, field
from typing import TYPE_CHECKING, Any
from uuid import uuid4

if TYPE_CHECKING:
    from pydantic_ai import RunContext

from .agent_tools import (
    _paragraphs,
    check_draft,
    generate_chapter_summary,
    propose_beat_add,
    propose_beat_merge,
    propose_beat_move,
    propose_beat_range,
    propose_beat_remove,
    propose_beat_split,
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
    search_text,
)
from .change_set import (
    InvalidDerivedFromItem,
    InvalidTarget,
    derived_from_item,
    list_thread_items,
    validate_derived_from_item,
)
from .collab import load_history, save_round
from .projection import point_ranks
from .semantic_search import semantic_search
from .settings import configured_model as _configured_model
from .settings import reasoning_effort
from .storage import load_work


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
            "需要事实时使用工具，严格依据工具返回，不猜测不存在的内容。semantic_search：按意思找正文；read_appearances：查某张卡在哪几章出现过，返回每次出现及按故事时间标记的 first/latest；read_aliases_terms：写对白或称呼前，先查卡的别名和称谓规则；read_writing_rules：动笔之前先查全书写作守则，守则与作者这一轮的话冲突时以作者为准并说明；check_draft：作者手动要求检查草稿时使用；此刻之后的出场会标 after_now，不许当成已经发生的事；find_style_examples：找作者自己写过的同类场面当样子。semantic_search 会返回 mode；mode 不是 semantic 时，照实告诉作者实际使用的是哪一种，不许装作按意思找过。"
            "动笔前先读要改之处的前后几段；按‘此刻’查一遍会出场的人和物；"
            "id 只写在工具参数里，对作者一律说名字；回答中说‘计划节点『沈砚入巡夜司』’，不要说‘n3’。"
            "看这一章对应的计划节点；理由写一句话。涉及事实、范围不明或上下文不足时必须调工具，"
            "但开场清单已经给出充分证据时可以不重复调用。"
            "动笔前看这一章相关的计划节点；写完在回答里说清这一处埋了什么 / 回收了什么；要记账就用 propose_plan_node_* 落到计划节点上。"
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
    target.tool(search_text_tool, name="search_text")
    target.tool(read_timeline_tool, name="read_timeline")
    target.tool(read_chapter_tool, name="read_chapter")
    target.tool(read_setting_card_tool, name="read_setting_card")
    target.tool(read_plan_node_tool, name="read_plan_node")
    target.tool(read_material_tool, name="read_material")
    target.tool(read_card_versions_tool, name="read_card_versions")
    target.tool(read_context_list_tool, name="read_context_list")
    target.tool(read_writing_rules_tool, name="read_writing_rules")
    target.tool(check_draft_tool, name="check_draft")
    target.tool(semantic_search_tool, name="semantic_search")
    target.tool(read_appearances_tool, name="read_appearances")
    target.tool(read_aliases_terms_tool, name="read_aliases_terms")
    target.tool(find_style_examples_tool, name="find_style_examples")
    target.tool(propose_text_change_tool, name="propose_text_change")
    target.tool(propose_writing_rule_tool, name="propose_writing_rule")
    target.tool(propose_material_tool, name="propose_material")
    target.tool(propose_chapter_rename_tool, name="propose_chapter_rename")
    target.tool(propose_chapter_move_tool, name="propose_chapter_move")
    target.tool(propose_chapter_add_tool, name="propose_chapter_add")
    target.tool(propose_chapter_remove_tool, name="propose_chapter_remove")
    target.tool(propose_chapter_split_tool, name="propose_chapter_split")
    target.tool(propose_chapter_merge_tool, name="propose_chapter_merge")
    target.tool(propose_beat_add_tool, name="propose_beat_add")
    target.tool(propose_beat_remove_tool, name="propose_beat_remove")
    target.tool(propose_beat_split_tool, name="propose_beat_split")
    target.tool(propose_beat_merge_tool, name="propose_beat_merge")
    target.tool(propose_beat_move_tool, name="propose_beat_move")
    target.tool(propose_beat_range_tool, name="propose_beat_range")
    target.tool(propose_description_change_tool, name="propose_description_change")
    for tool, name in ((propose_time_point_tool, "propose_time_point"), (propose_card_existence_tool, "propose_card_existence"), (propose_plan_node_add_tool, "propose_plan_node_add"), (propose_plan_node_remove_tool, "propose_plan_node_remove"), (propose_plan_node_move_tool, "propose_plan_node_move"), (propose_relation_tool, "propose_relation")):
        target.tool(tool, name=name)


def offer_directions_tool(
    ctx: RunContext[AgentDeps], directions: list[dict[str, str]],
) -> dict[str, Any]:
    """给作者 2–3 个简短改写方向；不写正文，也不创建变更清单条目。"""
    args = {"directions": directions}
    if not 2 <= len(directions) <= 3:
        result = {"error": "invalid_directions", "message": "方向数量必须是 2 到 3 个"}
    elif len({direction.get("id") for direction in directions}) != len(directions):
        result = {"error": "invalid_directions", "message": "方向 id 不能重复"}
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

def semantic_search_tool(ctx: RunContext[AgentDeps], query: str, chapter_ids: list[str] | None = None, limit: int = 8) -> dict[str, Any]:
    """按意思搜索正文；索引过期时保留旧索引结果并标记 stale，不假装它包含最近改动。"""
    result = asyncio.run(semantic_search(ctx.deps.package, query, max(SEMANTIC_CORE_MIN_LIMIT, limit * SEMANTIC_CORE_LIMIT_MULTIPLIER)))
    semantic_hits = result.get("hits", [])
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
            mode, reason, semantic_hits = "keyword_fallback", ("语义索引已过期，改用关键词搜索" if stale else "语义索引不可用，改用关键词搜索"), [
                {"kind": "chapter", "id": hit["chapter_id"], "field": "text", "score": None, "excerpt": hit["paragraph"], "chapter_title": hit.get("chapter_title", "")}
                for hit in keyword.get("hits", [])
            ]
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
        paragraphs = _paragraphs(str(chapter.get("text", "")))
        paragraph_index = _hit_paragraph(hit, paragraphs)
        if paragraph_index is None:
            if stale and hit.get("field") == "text":
                hits.append({"chapter_id": chapter_id, "chapter_title": chapter.get("title", ""), "paragraph_start": None, "paragraph_end": None, "score": hit.get("score"), "excerpt": hit.get("excerpt", ""), "position": "changed"})
            continue
        indices = paragraph_index if isinstance(paragraph_index, list) else [paragraph_index]
        for index in indices:
            hits.append({"chapter_id": chapter_id, "chapter_title": chapter.get("title", ""), "paragraph_start": index, "paragraph_end": index + 1, "score": hit.get("score"), "excerpt": paragraphs[index]})
    filtered = {**result, "hits": hits[:max(0, limit)], "truncated": bool(result.get("truncated")) or len(hits) > max(0, limit)}
    return ctx.deps.call("semantic_search", {"query": query, "chapter_ids": chapter_ids, "limit": limit}, filtered)


def check_draft_tool(ctx: RunContext[AgentDeps], chapter_id: str, draft_text: str, at: str | None = None, card_ids: list[str] | None = None) -> dict[str, Any]:
    """写作前检查草稿中的出场时间与称谓风险；只读，不修改作品。"""
    result = check_draft(ctx.deps.work, chapter_id, draft_text, at, card_ids, ctx.deps.now_time_id)
    return ctx.deps.call("check_draft", {"chapter_id": chapter_id, "draft_text": draft_text, "at": at, "card_ids": card_ids}, result)


def read_writing_rules_tool(ctx: RunContext[AgentDeps], at: str | None = None) -> dict[str, Any]:
    """动笔之前读取全书写作守则；at 不参与筛选。"""
    result = read_writing_rules(ctx.deps.work, at)
    return ctx.deps.call("read_writing_rules", {"at": at}, result)


def read_appearances_tool(ctx: RunContext[AgentDeps], card_id_or_title: str, at: str | None = None) -> dict[str, Any]:
    """按故事时间列出设定卡的每次出场；每条带 status（before_now / after_now）。此刻之后会标 after_now，不许当成已经发生的事来用。"""
    at = resolve_at_alias(ctx.deps.now_time_id if at is None else at, ctx.deps.now_time_id)
    card = next((c for c in ctx.deps.work.get("concepts", []) if str(c.get("id")) == card_id_or_title or str(c.get("title", "")) == card_id_or_title), None)
    if card is None:
        return ctx.deps.call("read_appearances", {"card_id_or_title": card_id_or_title, "at": at}, {"found": False, "reason": "找不到这张设定卡"})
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
    return ctx.deps.call("read_appearances", {"card_id_or_title": card_id_or_title, "at": at}, {"found": bool(hits), "card_id": str(card.get("id")), "title": card.get("title", ""), "hits": hits})


def read_aliases_terms_tool(ctx: RunContext[AgentDeps], card_id_or_title: str, at: str | None = None) -> dict[str, Any]:
    """写对白或称呼之前，查询卡的别名与正反向称谓规则。"""
    return ctx.deps.call("read_aliases_terms", {"card_id_or_title": card_id_or_title, "at": at}, read_aliases_terms(ctx.deps.work, card_id_or_title, at, ctx.deps.now_time_id))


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
        paragraphs = _paragraphs(str(chapter.get("text", "")))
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
            hits.append({"chapter_id": str(hit["id"]), "chapter_title": chapter.get("title", ""), "paragraph_start": index, "paragraph_end": index + 1, "score": hit.get("score"), "excerpt": paragraphs[index]})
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


def search_text_tool(ctx: RunContext[AgentDeps], keyword: str, chapter_ids: list[str] | None = None) -> dict[str, Any]:
    """搜索正文中的关键词，返回当前故事时间、命中段落和是否截断；每条命中都带章节 id，拿到之后后续调用一律用 id。"""
    args = {"keyword": keyword, "chapter_ids": chapter_ids}
    return ctx.deps.call("search_text", args, search_text(ctx.deps.work, keyword, ctx.deps.now_time_id, chapter_ids, package=ctx.deps.package, thread_id=ctx.deps.thread_id))


async def read_chapter_tool(ctx: RunContext[AgentDeps], chapter_id: str, paragraph_start: int | None = None, paragraph_end: int | None = None) -> dict[str, Any]:
    """读取章节段落并按需附上只给模型看的摘要。"""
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


def read_setting_card_tool(ctx: RunContext[AgentDeps], title_or_id: str) -> dict[str, Any]:
    """读取按当前故事时间投影后的设定卡，返回存在区间与各时刻版本。优先用 id；给不出 id 时才用精确标题，重名会被打回来。"""
    args = {"title_or_id": title_or_id}
    return ctx.deps.call("read_setting_card", args, read_setting_card(ctx.deps.work, title_or_id, ctx.deps.now_time_id, package=ctx.deps.package, thread_id=ctx.deps.thread_id))


def read_card_versions_tool(ctx: RunContext[AgentDeps], title_or_id: str, at_ids: list[str] | None = None) -> dict[str, Any]:
    """读取一张卡在若干时刻的多版本。优先用 id；给不出 id 时才用精确标题，重名会被打回来。"""
    resolved_at_ids = None if at_ids is None else [resolve_at_alias(value, ctx.deps.now_time_id) for value in at_ids]
    args = {"title_or_id": title_or_id, "at_ids": resolved_at_ids}
    return ctx.deps.call("read_card_versions", args, read_card_versions(ctx.deps.work, title_or_id, at_ids, ctx.deps.now_time_id))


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
    """读取资料卡的正文与使用提示，资料卡不随时间变化。优先用 id；给不出 id 时才用精确标题，重名会被打回来。"""
    args = {"title_or_id": title_or_id}
    return ctx.deps.call("read_material", args, read_material(ctx.deps.work, title_or_id, ctx.deps.now_time_id))



def propose_writing_rule_tool(ctx: RunContext[AgentDeps], text: str, rationale: str) -> dict[str, Any]:
    """提议新增全书写作守则；只写入变更清单，不修改作品。"""
    args = {"text": text, "rationale": rationale}
    return ctx.deps.call("propose_writing_rule", args, propose_writing_rule(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, text, rationale))


def propose_chapter_rename_tool(ctx: RunContext[AgentDeps], chapter_id: str, title: str, rationale: str) -> dict[str, Any]:
    """作者要给已有章节换标题时使用；提供章节 id、新标题和理由。

    标题会先规范化；章节不存在、标题为空或标题没有实际变化时会被拒绝。
    """
    args = {"chapter_id": chapter_id, "title": title, "rationale": rationale}
    try:
        result = propose_chapter_rename(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, chapter_id, title, rationale)
    except InvalidTarget as exc:
        result = {"error": "invalid_target", "message": str(exc)}
    return ctx.deps.call("propose_chapter_rename", args, result)


def propose_chapter_split_tool(ctx: RunContext[AgentDeps], chapter_id: str, at_text: str, new_title: str, rationale: str) -> dict[str, Any]:
    """提议从正文中的唯一文字处拆出新章。"""
    args = {"chapter_id": chapter_id, "at_text": at_text, "new_title": new_title, "rationale": rationale}
    try:
        result = propose_chapter_split(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, chapter_id, at_text, new_title, rationale)
    except InvalidTarget as exc:
        result = {"error": "invalid_target", "message": str(exc)}
    return ctx.deps.call("propose_chapter_split", args, result)


def propose_beat_split_tool(ctx: RunContext[AgentDeps], beat_id: str, at_text: str, new_title: str, rationale: str) -> dict[str, Any]:
    """提议从正文中的唯一段首处拆出新节拍。"""
    args = {"beat_id": beat_id, "at_text": at_text, "new_title": new_title, "rationale": rationale}
    try:
        result = propose_beat_split(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, beat_id, at_text, new_title, rationale)
    except InvalidTarget as exc:
        result = {"error": "invalid_target", "message": str(exc)}
    return ctx.deps.call("propose_beat_split", args, result)


def propose_chapter_merge_tool(ctx: RunContext[AgentDeps], chapter_ids: list[str], keep_chapter_id: str, rationale: str) -> dict[str, Any]:
    """提议把相邻章节合并，并保留指定章节的身份。"""
    args = {"chapter_ids": chapter_ids, "keep_chapter_id": keep_chapter_id, "rationale": rationale}
    try:
        result = propose_chapter_merge(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, chapter_ids, keep_chapter_id, rationale)
    except InvalidTarget as exc:
        result = {"error": "invalid_target", "message": str(exc)}
    return ctx.deps.call("propose_chapter_merge", args, result)


def propose_beat_merge_tool(ctx: RunContext[AgentDeps], beat_ids: list[str], keep_beat_id: str, rationale: str) -> dict[str, Any]:
    """提议把相邻节拍合并，并保留指定节拍的身份。"""
    args = {"beat_ids": beat_ids, "keep_beat_id": keep_beat_id, "rationale": rationale}
    try:
        result = propose_beat_merge(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, beat_ids, keep_beat_id, rationale)
    except InvalidTarget as exc:
        result = {"error": "invalid_target", "message": str(exc)}
    return ctx.deps.call("propose_beat_merge", args, result)


def propose_chapter_remove_tool(ctx: RunContext[AgentDeps], chapter_id: str, rationale: str) -> dict[str, Any]:
    """提议删除章节；只写入变更清单，不修改作品。"""
    args = {"chapter_id": chapter_id, "rationale": rationale}
    try:
        result = propose_chapter_remove(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, chapter_id, rationale)
    except InvalidTarget as exc:
        result = {"error": "invalid_target", "message": str(exc)}
    return ctx.deps.call("propose_chapter_remove", args, result)


def propose_beat_remove_tool(ctx: RunContext[AgentDeps], beat_id: str, rationale: str) -> dict[str, Any]:
    """提议删除节拍；只写入变更清单，不修改作品。"""
    args = {"beat_id": beat_id, "rationale": rationale}
    try:
        result = propose_beat_remove(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, beat_id, rationale)
    except InvalidTarget as exc:
        result = {"error": "invalid_target", "message": str(exc)}
    return ctx.deps.call("propose_beat_remove", args, result)


def propose_chapter_add_tool(ctx: RunContext[AgentDeps], volume_id: str | None, after_id: str | None, title: str, text: str = "", outline: str = "", rationale: str = "") -> dict[str, Any]:
    """提议新章；用于已有卷或卷外组的新增章节，标题会规整并预铸 id，落点不存在或标题无效时拒绝。"""
    args = {"volume_id": volume_id, "after_id": after_id, "title": title, "text": text, "outline": outline, "rationale": rationale}
    try:
        result = propose_chapter_add(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, volume_id, after_id, title, text, outline, rationale)
    except InvalidTarget as exc:
        result = {"error": "invalid_target", "message": str(exc)}
    return ctx.deps.call("propose_chapter_add", args, result)


def propose_beat_add_tool(ctx: RunContext[AgentDeps], chapter_id: str, after_id: str | None, title: str, range_text: str | None = None, color: str | None = None, tail_following: bool = False, rationale: str = "") -> dict[str, Any]:
    """提议在章节中新增节拍；用于明确节拍标题与可选正文范围，空标题、坏落点、坏颜色或未按段对齐的范围会拒绝。"""
    args = {"chapter_id": chapter_id, "after_id": after_id, "title": title, "range_text": range_text, "color": color, "tail_following": tail_following, "rationale": rationale}
    try:
        result = propose_beat_add(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, chapter_id, after_id, title, range_text, color, tail_following, rationale)
    except InvalidTarget as exc:
        result = {"error": "invalid_target", "message": str(exc)}
    return ctx.deps.call("propose_beat_add", args, result)


def propose_beat_move_tool(ctx: RunContext[AgentDeps], beat_id: str, after_id: str | None, rationale: str) -> dict[str, Any]:
    """提议调整同一章节内节拍顺序；after_id 为 null 表示置于最前。节拍或落点不存在、跨章、自己落自己或顺序不变时拒绝。"""
    args = {"beat_id": beat_id, "after_id": after_id, "rationale": rationale}
    try: result = propose_beat_move(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, beat_id, after_id, rationale)
    except InvalidTarget as exc: result = {"error": "invalid_target", "message": str(exc)}
    return ctx.deps.call("propose_beat_move", args, result)

def propose_beat_range_tool(ctx: RunContext[AgentDeps], beat_id: str, range_text: str | None, rationale: str) -> dict[str, Any]:
    """提议修改节拍正文范围；range_text 为 null 表示清除范围。节拍不存在、文本不唯一、未按段首段尾对齐、重叠或范围不变时拒绝。"""
    args = {"beat_id": beat_id, "range_text": range_text, "rationale": rationale}
    try: result = propose_beat_range(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, beat_id, range_text, rationale)
    except InvalidTarget as exc: result = {"error": "invalid_target", "message": str(exc)}
    return ctx.deps.call("propose_beat_range", args, result)

def propose_chapter_move_tool(ctx: RunContext[AgentDeps], chapter_id: str, volume_id: str | None, after_id: str | None, rationale: str) -> dict[str, Any]:
    """作者要调整章节顺序或换卷时使用；给章节 id、目标卷和锚点。

    volume_id 为 null 表示卷外章节组，after_id 为 null 表示排在目标组最前；目标卷或锚点不存在、或位置没有变化时会被拒绝。
    """
    args = {"chapter_id": chapter_id, "volume_id": volume_id, "after_id": after_id, "rationale": rationale}
    try:
        result = propose_chapter_move(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, chapter_id, volume_id, after_id, rationale)
    except InvalidTarget as exc:
        result = {"error": "invalid_target", "message": str(exc)}
    return ctx.deps.call("propose_chapter_move", args, result)

def propose_material_tool(
    ctx: RunContext[AgentDeps], action: str, id: str | None, title: str | None,
    body: str | None, use_when: str | None, after_id: str | None, rationale: str,
) -> dict[str, Any]:
    """新增或编辑资料卡；after_id 为空表示放在最前。"""
    args = {"action": action, "id": id, "title": title, "body": body, "use_when": use_when, "after_id": after_id, "rationale": rationale}
    try:
        if action == "add":
            if id is not None:
                raise InvalidTarget("新增资料卡不接受 id")
            if title is None or body is None or use_when is None:
                raise InvalidTarget("新增资料卡需要 title、body、use_when")
            result = propose_material_add(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, title, body, use_when, after_id, rationale)
        elif action == "edit":
            if id is None:
                raise InvalidTarget("编辑资料卡必须提供 id")
            result = propose_material_edit(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, body, use_when, rationale)
        else:
            raise InvalidTarget("资料卡 action 必须是 add 或 edit")
    except InvalidTarget as exc:
        result = {"error": "invalid_target", "message": str(exc)}
    return ctx.deps.call("propose_material", args, result)


def propose_material_add_tool(
    ctx: RunContext[AgentDeps], title: str, body: str, use_when: str,
    after_id: str | None = None, rationale: str = "",
) -> dict[str, Any]:
    """作者要新添一张资料卡时使用。只写入变更清单，不修改作品。"""
    args = {"title": title, "body": body, "use_when": use_when, "after_id": after_id, "rationale": rationale}
    try:
        result = propose_material_add(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, title, body, use_when, after_id, rationale)
    except InvalidTarget as exc:
        result = {"error": "invalid_target", "message": str(exc)}
    return ctx.deps.call("propose_material", args, result)


def propose_material_edit_tool(ctx: RunContext[AgentDeps], id: str, body: str | None = None, use_when: str | None = None, rationale: str = "") -> dict[str, Any]:
    """作者要改某张资料卡的正文或使用提示时使用；只写入变更清单，不修改作品。"""
    args = {"id": id, "body": body, "use_when": use_when, "rationale": rationale}
    try:
        result = propose_material_edit(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, body, use_when, rationale)
    except InvalidTarget as exc:
        result = {"error": "invalid_target", "message": str(exc)}
    return ctx.deps.call("propose_material", args, result)


def propose_text_change_tool(
    ctx: RunContext[AgentDeps], chapter_id: str, anchored_text: str, new_text: str, rationale: str,
    after_paragraph: int | None = None,
    replace_from: int | None = None, replace_to: int | None = None,
    delete_from: int | None = None, delete_to: int | None = None,
    head: str | None = None,
) -> dict[str, Any]:
    """提议一段正文改动；只写入变更清单，不修改作品。"""
    args = {
        "chapter_id": chapter_id, "anchored_text": anchored_text,
        "new_text": new_text, "rationale": rationale,
        "after_paragraph": after_paragraph, "replace_from": replace_from,
        "replace_to": replace_to, "delete_from": delete_from,
        "delete_to": delete_to, "head": head,
    }
    try:
        result = propose_text_change(
            ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id,
            chapter_id, anchored_text, new_text, rationale, ctx.deps.now_time_id,
            after_paragraph=after_paragraph, replace_from=replace_from,
            replace_to=replace_to, delete_from=delete_from, delete_to=delete_to,
            head=head,
        )
    except InvalidTarget as exc:
        result = {"error": "invalid_target", "message": str(exc)}
    return ctx.deps.call("propose_text_change", args, result)


def propose_description_change_tool(
    ctx: RunContext[AgentDeps], target: dict[str, Any], new_description: str, rationale: str,
    at: str | None = None,
) -> dict[str, Any]:
    """提议设定卡或计划节点描述改动；只写入变更清单，不修改作品。

    ``target`` 只需包含 ``{"id": …}``；设定卡或计划节点由后端按 id 反查。
    设定卡必须明确写 ``at``：``"now"`` 表示此刻（没有此刻时等价于
    ``"origin"``），``"origin"`` 表示初始描述，或直接给时刻 id；计划节点
    不使用时刻。记录到本轮的 ``at`` 是解析后的稳定时刻 id，不会记录字面 ``"now"``。
    可选的 ``kind`` / ``type`` 仅用于一致性自查。目标形状错误会作为
    可见的工具结果返回并记入本轮，而不是让整轮在工具调用前失败。
    """
    at = resolve_at_alias(at, ctx.deps.now_time_id)
    args = {"target": target, "new_description": new_description, "rationale": rationale}
    if at is not None:
        args["at"] = at
    try:
        result = propose_description_change(
            ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id,
            target, new_description, rationale, at, ctx.deps.now_time_id,
        )
    except InvalidTarget as exc:
        result = {"error": "invalid_target", "message": str(exc)}
    return ctx.deps.call("propose_description_change", args, result)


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
            raise InvalidTarget("时刻 action 必须是 add、move、edit 或 remove")
    except InvalidTarget as exc:
        result = {"error": "invalid_target", "message": str(exc)}
    return ctx.deps.call("propose_time_point", args, result)


def propose_time_point_add_tool(ctx: RunContext[AgentDeps], parent_id: str | None, after_id: str | None, title: str, description: str | None = None, rationale: str = "") -> dict[str, Any]:
    """提议新增时刻；parent_id 缺省为顶层，after_id 缺省为最前，只写入变更清单，不修改作品。"""
    from .agent_tools import propose_time_point_add
    args = {
        "parent_id": parent_id, "after_id": after_id, "title": title,
        "description": description, "rationale": rationale,
    }
    return ctx.deps.call("propose_time_point", args, propose_time_point_add(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, parent_id, after_id, title, description, rationale))


def propose_time_point_move_tool(ctx: RunContext[AgentDeps], id: str, parent_id: str | None, after_id: str | None, rationale: str) -> dict[str, Any]:
    """提议移动时刻到指定父级和兄弟位置，只写入变更清单，不修改作品。"""
    from .agent_tools import propose_time_point_move
    args = {"id": id, "parent_id": parent_id, "after_id": after_id, "rationale": rationale}
    return ctx.deps.call("propose_time_point", args, propose_time_point_move(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, parent_id, after_id, rationale))


def propose_time_point_rename_tool(ctx: RunContext[AgentDeps], id: str, title: str | None = None, description: str | None = None, rationale: str = "") -> dict[str, Any]:
    """提议修改时刻标题或描述，只写入变更清单，不修改作品。

    标题和描述至少填写一项；填错会作为工具错误结果返回并记入本轮，模型可以据此重提，
    不会让整轮对话在工具调用处失败。
    """
    from .agent_tools import propose_time_point_rename
    args = {"id": id, "title": title, "description": description, "rationale": rationale}
    try:
        result = propose_time_point_rename(
            ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id,
            id, title, description, rationale,
        )
    except InvalidTarget as exc:
        result = {"error": "invalid_target", "message": str(exc)}
    return ctx.deps.call("propose_time_point", args, result)


def propose_time_point_remove_tool(ctx: RunContext[AgentDeps], id: str, rationale: str) -> dict[str, Any]:
    """提议删除时刻，只写入变更清单，不修改作品。"""
    from .agent_tools import propose_time_point_remove
    args = {"id": id, "rationale": rationale}
    return ctx.deps.call("propose_time_point", args, propose_time_point_remove(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, rationale))


def propose_card_existence_tool(ctx: RunContext[AgentDeps], id: str, exists_from: str | None = None, exists_until: str | None = None, rationale: str = "") -> dict[str, Any]:
    """提议设置卡片存在时间范围，只写入变更清单，不修改作品。

    只想改一头就只填那一头，另一头留空表示这次不动它。起点写 "origin" 表示打一开始就在，终点写 "forever" 表示一直到最后；"now" 表示作者此刻停着的时刻，没有此刻时等价于 "origin"。也可以直接给真实时刻 id。两头都留空是错误；"forever" 只能用于终点，"origin" 只能用于起点。记录到本轮的参数保留 origin/forever 字面，但 now 会先解析为稳定时刻 id。填错会作为工具错误结果返回并记入本轮，模型可以据此重提，不会让整轮对话在工具调用处失败。
    """
    from .agent_tools import propose_card_existence
    resolved_from = resolve_at_alias(exists_from, ctx.deps.now_time_id)
    resolved_until = resolve_at_alias(exists_until, ctx.deps.now_time_id)
    args = {
        "id": id,
        "exists_from": resolved_from if exists_from == "now" else exists_from,
        "exists_until": resolved_until if exists_until == "now" else exists_until,
        "rationale": rationale,
    }
    try:
        result = propose_card_existence(
            ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id,
            id, resolved_from, resolved_until, rationale, ctx.deps.now_time_id,
        )
    except InvalidTarget as exc:
        result = {"error": "invalid_target", "message": str(exc)}
    return ctx.deps.call("propose_card_existence", args, result)


def propose_plan_node_add_tool(ctx: RunContext[AgentDeps], line_id: str, parent_id: str | None, after_id: str | None, title: str, body: str, rationale: str) -> dict[str, Any]:
    """提议新增计划节点；只写入变更清单，不修改作品。"""
    args = {
        "line_id": line_id, "parent_id": parent_id, "after_id": after_id,
        "title": title, "body": body, "rationale": rationale,
    }
    return ctx.deps.call("propose_plan_node_add", args, propose_plan_node_add(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, line_id, parent_id, after_id, title, body, rationale))


def propose_plan_node_remove_tool(ctx: RunContext[AgentDeps], id: str, rationale: str) -> dict[str, Any]:
    """提议删除计划节点及其整棵子树；只写入变更清单，不修改作品。"""
    args = {"id": id, "rationale": rationale}
    return ctx.deps.call("propose_plan_node_remove", args, propose_plan_node_remove(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, rationale))


def propose_plan_node_move_tool(ctx: RunContext[AgentDeps], id: str, after_id: str | None, rationale: str) -> dict[str, Any]:
    """提议在同一父节点下移动计划节点；不改变父节点或故事线。"""
    args = {"id": id, "after_id": after_id, "rationale": rationale}
    return ctx.deps.call("propose_plan_node_move", args, propose_plan_node_move(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, after_id, rationale))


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
            raise InvalidTarget("关系 action 必须是 add 或 remove")
    except InvalidTarget as exc:
        result = {"error": "invalid_target", "message": str(exc)}
    return ctx.deps.call("propose_relation", args, result)


def propose_relation_add_tool(ctx: RunContext[AgentDeps], a_id: str, b_id: str, type: str, description: str, rationale: str, directed: bool = False) -> dict[str, Any]:
    """提议新增关系卡；两端必须是不同的概念卡 id。"""
    args = {
        "a_id": a_id, "b_id": b_id, "type": type, "description": description,
        "rationale": rationale, "directed": directed,
    }
    try:
        result = propose_relation_add(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, a_id, b_id, type, description, rationale, directed)
    except InvalidTarget as exc:
        result = {"error": "invalid_target", "message": str(exc)}
    return ctx.deps.call("propose_relation", args, result)


def propose_relation_remove_tool(ctx: RunContext[AgentDeps], id: str, rationale: str) -> dict[str, Any]:
    """提议删除关系卡；只写入变更清单，不修改作品。"""
    args = {"id": id, "rationale": rationale}
    return ctx.deps.call("propose_relation", args, propose_relation_remove(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, rationale))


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
        except ModelUnavailableError:
            from fastapi.responses import JSONResponse
            return JSONResponse(status_code=503, content={
                "error": "model_unavailable",
                "detail": "这本书指定的模型本机没有，去设置里选",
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
    instructions = "\n".join(filter(None, [
        focus_line,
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
