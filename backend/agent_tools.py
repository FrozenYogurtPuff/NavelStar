"""Pure, read-only tools for the first agent-tool batch.

These functions accept an already-loaded ``Work`` mapping.  They deliberately
have no package or database side effects; the agent loop will supply a flushed
aggregate in a later wave.
"""
from __future__ import annotations

from collections.abc import Mapping, Sequence
from typing import Any

from .projection import project


def _now(now_time_id: str | None) -> dict[str, str | None]:
    return {"now_time_id": now_time_id, "此刻时间点": now_time_id}


def _not_found(message: str, now_time_id: str | None) -> dict[str, Any]:
    return {**_now(now_time_id), "found": False, "message": f"查不到：{message}"}


def _items(work: Mapping[str, Any], key: str) -> list[Mapping[str, Any]]:
    return list(work.get(key, []))


def search_text(
    work: Mapping[str, Any], keyword: str, now_time_id: str | None, chapter_ids: Sequence[str] | None = None
) -> dict[str, Any]:
    """Find keyword-containing paragraphs, optionally limited to chapters."""
    allowed = set(chapter_ids) if chapter_ids is not None else None
    hits: list[dict[str, Any]] = []
    for chapter in _items(work, "chapters"):
        chapter_id = str(chapter["id"])
        if allowed is not None and chapter_id not in allowed:
            continue
        text = str(chapter.get("text", ""))
        for paragraph in text.split("\n\n"):
            if keyword and keyword in paragraph:
                hits.append({
                    "chapter_id": chapter_id,
                    "chapter_title": chapter.get("title", ""),
                    "beat": _beat_for_paragraph(chapter, paragraph),
                    "paragraph": paragraph,
                })
    if not hits:
        return _not_found(f"正文关键词「{keyword}」", now_time_id)
    return {**_now(now_time_id), "found": True, "keyword": keyword, "hits": hits}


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
    chapter = next((item for item in _items(work, "chapters") if item.get("id") == chapter_id), None)
    if chapter is None:
        return _not_found(f"章节「{chapter_id}」", now_time_id)
    paragraphs = str(chapter.get("text", "")).split("\n\n") if chapter.get("text", "") else []
    if paragraph_range is None:
        selected = paragraphs
        range_value = None
    else:
        start, end = paragraph_range
        if start < 0 or end < start:
            return _not_found(f"章节「{chapter_id}」的段落区间", now_time_id)
        selected = paragraphs[start:end]
        range_value = {"start": start, "end": end}
    return {
        **_now(now_time_id), "found": True, "chapter_id": chapter_id,
        "chapter_title": chapter.get("title", ""), "paragraph_range": range_value,
        "paragraphs": selected,
    }


def _cards(work: Mapping[str, Any]) -> list[tuple[str, Mapping[str, Any]]]:
    return [(kind, card) for kind in ("concept", "relation") for card in _items(work, f"{kind}s")]


def read_setting_card(
    work: Mapping[str, Any], title_or_id: str, now_time_id: str | None,
) -> dict[str, Any]:
    match = next(
        ((kind, card) for kind, card in _cards(work)
         if card.get("id") == title_or_id or card.get("title") == title_or_id), None
    )
    if match is None:
        return _not_found(f"设定卡「{title_or_id}」", now_time_id)
    kind, card = match
    projected = project(work, card, now_time_id)
    result: dict[str, Any] = {**_now(now_time_id), "found": True, "id": card["id"], "kind": kind,
                               "title": card.get("title", card.get("type", "")), "state": projected["state"]}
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
    node = next((item for item in _items(work, "nodes")
                 if item.get("id") == id_or_keyword or id_or_keyword in str(item.get("title", ""))), None)
    if node is None:
        return _not_found(f"计划节点「{id_or_keyword}」", now_time_id)
    return {**_now(now_time_id), "found": True, "id": node["id"], "title": node.get("title", ""),
            "body": node.get("body", ""), "time_point_id": node.get("timePointId", node.get("time_point_id")),
            "message": "尚未在正文中发生的安排"}


def read_material(
    work: Mapping[str, Any], id_or_keyword: str, now_time_id: str | None,
) -> dict[str, Any]:
    material = next((item for item in _items(work, "materials")
                     if item.get("id") == id_or_keyword or id_or_keyword in str(item.get("title", ""))), None)
    if material is None:
        return _not_found(f"资料卡「{id_or_keyword}」", now_time_id)
    return {**_now(now_time_id), "found": True, "id": material["id"], "title": material.get("title", ""),
            "body": material.get("body", ""), "use_when": material.get("useWhen", material.get("use_when", ""))}


# Chinese names mirror the product-facing tool names; English names remain
# convenient for Python callers and the future agent registration layer.
搜正文 = search_text
读一章 = read_chapter
读设定卡 = read_setting_card
读计划节点 = read_plan_node
读资料卡 = read_material
