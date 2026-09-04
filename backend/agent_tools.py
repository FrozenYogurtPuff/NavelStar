"""Pure, read-only tools for the first agent-tool batch.

These functions accept an already-loaded ``Work`` mapping.  They deliberately
have no package or database side effects; the agent loop will supply a flushed
aggregate in a later wave.
"""
from __future__ import annotations

import re
from collections.abc import Mapping, Sequence
from typing import Any

from .change_set import append_item, proposal_base
from .projection import project


def _now(work: Mapping[str, Any], now_time_id: str | None) -> dict[str, Any]:
    if now_time_id is None:
        title = "初始"
    else:
        title = next(
            (str(node.get("title", "未知时点")) for node in _items(work, "timeNodes")
             if node.get("id") == now_time_id and node.get("kind") == "point"),
            "未知时点",
        )
    return {"now_time_id": now_time_id, "now_time_title": title, "此刻": title}


def _not_found(message: str, work: Mapping[str, Any], now_time_id: str | None) -> dict[str, Any]:
    return {**_now(work, now_time_id), "found": False, "message": f"查不到：{message}"}


def _items(work: Mapping[str, Any], key: str) -> list[Mapping[str, Any]]:
    return list(work.get(key, []))


MAX_SEARCH_HITS = 100
MAX_CHAPTER_PARAGRAPHS = 100


def search_text(
    work: Mapping[str, Any], keyword: str, now_time_id: str | None, chapter_ids: Sequence[str] | None = None,
    limit: int = MAX_SEARCH_HITS,
) -> dict[str, Any]:
    """Find keyword-containing paragraphs, optionally limited to chapters."""
    allowed = set(chapter_ids) if chapter_ids is not None else None
    hits: list[dict[str, Any]] = []
    for chapter in _items(work, "chapters"):
        chapter_id = str(chapter["id"])
        if allowed is not None and chapter_id not in allowed:
            continue
        text = str(chapter.get("text", ""))
        for paragraph in _paragraphs(text):
            if keyword and keyword in paragraph:
                hits.append({
                    "chapter_id": chapter_id,
                    "chapter_title": chapter.get("title", ""),
                    "beat": _beat_for_paragraph(chapter, paragraph),
                    "paragraph": paragraph,
                })
                if len(hits) > max(0, limit):
                    break
        if len(hits) > max(0, limit):
            break
    if not hits:
        return _not_found(f"正文关键词「{keyword}」", work, now_time_id)
    truncated = len(hits) > limit
    return {**_now(work, now_time_id), "found": True, "keyword": keyword,
            "hits": hits[:max(0, limit)], "truncated": truncated}


def _paragraphs(text: str) -> list[str]:
    if not text:
        return []
    # Mirror manuscriptParagraphRanges: leading separators do not create an
    # addressable empty paragraph.
    return [part for part in re.split(r"\n(?:[\t ]*\n)+", text) if part]


def _beat_for_paragraph(chapter: Mapping[str, Any], paragraph: str) -> str | None:
    text = str(chapter.get("text", ""))
    start = text.find(paragraph)
    end = start + len(paragraph)
    for beat in chapter.get("beats", []):
        rng = beat.get("range")
        if rng and start < rng.get("end", 0) and end > rng.get("start", 0):
            return str(beat.get("title", beat.get("id")))
    return None


def read_chapter(
    work: Mapping[str, Any], chapter_id: str, now_time_id: str | None,
    paragraph_range: tuple[int, int] | None = None,
) -> dict[str, Any]:
    """Read a chapter, optionally returning a half-open paragraph range."""
    chapter = next((item for item in _items(work, "chapters") if item.get("id") == chapter_id), None)
    if chapter is None:
        return _not_found(f"章节「{chapter_id}」", work, now_time_id)
    paragraphs = _paragraphs(str(chapter.get("text", "")))
    if paragraph_range is None:
        truncated = len(paragraphs) > MAX_CHAPTER_PARAGRAPHS
        selected = paragraphs[:MAX_CHAPTER_PARAGRAPHS]
        range_value = None
    else:
        start, requested_end = paragraph_range
        if start < 0 or requested_end < start or start > len(paragraphs):
            return _not_found(f"章节「{chapter_id}」的段落区间", work, now_time_id)
        end = min(requested_end, len(paragraphs))
        selected = paragraphs[start:end]
        truncated = len(selected) > MAX_CHAPTER_PARAGRAPHS
        selected = selected[:MAX_CHAPTER_PARAGRAPHS]
        range_value = {"start": start, "end": start + len(selected)}
    return {
        **_now(work, now_time_id), "found": True, "chapter_id": chapter_id,
        "chapter_title": chapter.get("title", ""), "paragraph_range": range_value,
        "total": len(paragraphs), "paragraphs": selected, "truncated": truncated,
    }


def _cards(work: Mapping[str, Any]) -> list[tuple[str, Mapping[str, Any]]]:
    return [(kind, card) for kind in ("concept", "relation") for card in _items(work, f"{kind}s")]


def _ambiguous(
    label: str, candidates: list[dict[str, Any]], work: Mapping[str, Any], now_time_id: str | None,
) -> dict[str, Any]:
    return {
        **_now(work, now_time_id),
        "found": False,
        "ambiguous": True,
        "message": f"有多条同名：{label}，请改用 id",
        "candidates": candidates,
    }


def read_setting_card(
    work: Mapping[str, Any], title_or_id: str, now_time_id: str | None,
) -> dict[str, Any]:
    """Read one concept or relation as projected at the requested story time."""
    def label(kind: str, card: Mapping[str, Any]) -> str:
        if kind != "relation":
            return str(card.get("title", ""))
        concepts = {item.get("id"): item.get("title", "") for item in _items(work, "concepts")}
        marker = "→" if card.get("directed") else "—"
        return f"{concepts.get(card.get('aId'), '已失效的概念')} {marker}{card.get('type', '')}{marker} {concepts.get(card.get('bId'), '已失效的概念')}"

    cards = _cards(work)
    matches = [(kind, card) for kind, card in cards if card.get("id") == title_or_id]
    if not matches:
        matches = [(kind, card) for kind, card in cards if label(kind, card) == title_or_id]
    if len(matches) > 1:
        return _ambiguous(
            f"设定卡「{title_or_id}」",
            [{"id": card["id"], "kind": kind, "title": label(kind, card)} for kind, card in matches],
            work,
            now_time_id,
        )
    if not matches:
        return _not_found(f"设定卡「{title_or_id}」", work, now_time_id)
    match = matches[0]
    kind, card = match
    projected = project(work, card, now_time_id)
    title = card.get("title", card.get("type", ""))
    if kind == "relation":
        title = label(kind, card)
    result: dict[str, Any] = {**_now(work, now_time_id), "found": True, "id": card["id"], "kind": kind,
                               "title": title, "state": projected["state"]}
    if projected["state"] == "active":
        result.update({"text": projected["text"], "as_of": projected["as_of"]})
    elif projected["state"] == "not-yet":
        result["message"] = "此刻尚未出现"
    else:
        result["message"] = "此刻已经结束"
    return result


def read_plan_node(
    work: Mapping[str, Any], id_or_keyword: str, now_time_id: str | None,
) -> dict[str, Any]:
    """Read a plan node by exact id or exact title as a future arrangement."""
    nodes = _items(work, "nodes")
    matches = [item for item in nodes if item.get("id") == id_or_keyword]
    if not matches:
        matches = [item for item in nodes if item.get("title") == id_or_keyword]
    if len(matches) > 1:
        return _ambiguous(
            f"计划节点「{id_or_keyword}」",
            [{"id": item["id"], "title": item.get("title", ""),
              "time_point_id": item.get("timePointId", item.get("time_point_id")),
              "message": "尚未在正文中发生的安排"} for item in matches],
            work,
            now_time_id,
        )
    if not matches:
        return _not_found(f"计划节点「{id_or_keyword}」", work, now_time_id)
    node = matches[0]
    return {**_now(work, now_time_id), "found": True, "id": node["id"], "title": node.get("title", ""),
            "body": node.get("body", ""), "time_point_id": node.get("timePointId", node.get("time_point_id")),
            "message": "尚未在正文中发生的安排"}


def read_material(
    work: Mapping[str, Any], id_or_keyword: str, now_time_id: str | None,
) -> dict[str, Any]:
    """Read a reference material card by exact id or exact title."""
    materials = _items(work, "materials")
    matches = [item for item in materials if item.get("id") == id_or_keyword]
    if not matches:
        matches = [item for item in materials if item.get("title") == id_or_keyword]
    if len(matches) > 1:
        return _ambiguous(
            f"资料卡「{id_or_keyword}」",
            [{"id": item["id"], "title": item.get("title", ""),
              "use_when": item.get("useWhen", item.get("use_when", ""))} for item in matches],
            work,
            now_time_id,
        )
    if not matches:
        return _not_found(f"资料卡「{id_or_keyword}」", work, now_time_id)
    material = matches[0]
    return {**_now(work, now_time_id), "found": True, "id": material["id"], "title": material.get("title", ""),
            "body": material.get("body", ""), "use_when": material.get("useWhen", material.get("use_when", ""))}


def propose_text_change(
    package: str, thread_id: str, round_id: str, chapter_id: str,
    anchored_text: str, new_text: str, rationale: str,
) -> dict[str, Any]:
    """Append a manuscript proposal without changing work.sqlite3."""
    target = {"chapter_id": chapter_id, "anchor": anchored_text}
    kind = "text.replace" if anchored_text else "text.insert"
    item = append_item(
        package, thread_id=thread_id, round_id=round_id, kind=kind, target=target,
        payload={"text": new_text}, rationale=rationale,
        base=proposal_base(package, kind, {"chapter_id": chapter_id}),
    )
    return {"message": f"已记入清单第 {item['position'] + 1} 条", "item": item}


def propose_description_change(
    package: str, thread_id: str, round_id: str, target: Mapping[str, Any],
    new_description: str, rationale: str,
) -> dict[str, Any]:
    """Append a card or plan description proposal without changing work.

    The plan-node/card split remains based on ``type`` for the public tool
    contract; card targets are validated by ``proposal_base`` before either
    concept or relation data is read.
    """
    kind = "plan.node.body" if target.get("type") == "plan.node" else "card.description"
    clean_target = dict(target)
    item = append_item(
        package, thread_id=thread_id, round_id=round_id, kind=kind, target=clean_target,
        payload={"description": new_description}, rationale=rationale,
        base=proposal_base(package, kind, clean_target),
    )
    return {"message": f"已记入清单第 {item['position'] + 1} 条", "item": item}


# Chinese names mirror the product-facing tool names; English names remain
# convenient for Python callers and the future agent registration layer.
搜正文 = search_text
提议改一段正文 = propose_text_change
提议改一段描述 = propose_description_change
读一章 = read_chapter
读设定卡 = read_setting_card
读计划节点 = read_plan_node
读资料卡 = read_material
