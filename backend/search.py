"""Keyword search over the loaded work aggregate."""
from __future__ import annotations

from collections.abc import Mapping
from typing import Any

from .projection import point_ranks

MAX_SEARCH_RESULTS = 200
DEFAULT_SEARCH_LIMIT = 50
SEARCH_FIELDS = {
    "chapter": ("title", "text", "outline"),
    "volume": ("title", "outline"),
    "planNode": ("title", "body"),
    "concept": ("title", "description", "snapshot"),
    "relation": ("description", "snapshot"),
    "material": ("title", "useWhen", "body"),
}


def _excerpt(text: str, start: int, end: int) -> str:
    left = max(0, start - 30)
    right = min(len(text), end + 30)
    return ("…" if left else "") + text[left:right] + ("…" if right < len(text) else "")


def _hit(
    kind: str,
    item: Mapping[str, Any],
    title: str,
    path: str,
    field: str,
    text: str,
    query: str,
    time_point_id: str | None = None,
) -> dict[str, Any] | None:
    count = text.count(query)
    if not count:
        return None
    start = text.find(query)
    return {
        "kind": kind,
        "id": str(item["id"]),
        "title": title,
        "path": path,
        "field": field,
        "timePointId": time_point_id,
        "count": count,
        "excerpt": _excerpt(text, start, start + len(query)),
    }


def search_work(
    work: Mapping[str, Any], query: str, limit: int = DEFAULT_SEARCH_LIMIT
) -> dict[str, Any]:
    """Search author-facing fields in deterministic domain and field order."""
    if not query.strip():
        return {"query": query, "truncated": False, "hits": []}

    hits: list[dict[str, Any]] = []
    volumes = {str(volume["id"]): volume for volume in work.get("volumes", [])}

    def add(
        kind: str,
        item: Mapping[str, Any],
        title: str,
        path: str,
        field: str,
        text: str,
        time_point_id: str | None = None,
    ) -> None:
        hit = _hit(kind, item, title, path, field, text, query, time_point_id)
        if hit is not None:
            hits.append(hit)

    for chapter in work.get("chapters", []):
        volume = volumes.get(str(chapter.get("volumeId")))
        path = f"{volume['title']} / {chapter['title']}" if volume else ""
        for field in SEARCH_FIELDS["chapter"]:
            add(
                "chapter",
                chapter,
                str(chapter.get("title", "")),
                path,
                field,
                str(chapter.get(field, "")),
            )

    for volume in work.get("volumes", []):
        for field in SEARCH_FIELDS["volume"]:
            add(
                "volume",
                volume,
                str(volume.get("title", "")),
                "",
                field,
                str(volume.get(field, "")),
            )

    lines = {str(line["id"]): line for line in work.get("lines", [])}
    nodes = {str(node["id"]): node for node in work.get("nodes", [])}

    def plan_path(node: Mapping[str, Any]) -> str:
        parts: list[str] = []
        line = lines.get(str(node.get("lineId")))
        if line is not None:
            parts.append(str(line.get("title", "")))
        parents: list[str] = []
        parent_id = node.get("parentId")
        seen: set[str] = set()
        while parent_id is not None and str(parent_id) not in seen:
            seen.add(str(parent_id))
            parent = nodes.get(str(parent_id))
            if parent is None:
                break
            parents.append(str(parent.get("title", "")))
            parent_id = parent.get("parentId")
        parts.extend(reversed(parents))
        parts.append(str(node.get("title", "")))
        return " / ".join(part for part in parts if part) if len(parts) > 1 else ""

    for node in work.get("nodes", []):
        title = str(node.get("title", ""))
        for field in SEARCH_FIELDS["planNode"]:
            add(
                "planNode",
                node,
                title,
                plan_path(node),
                field,
                str(node.get(field, "")),
            )

    concepts = {str(concept["id"]): concept for concept in work.get("concepts", [])}
    ranks = point_ranks(work)
    for concept in work.get("concepts", []):
        title = str(concept.get("title", ""))
        for field in SEARCH_FIELDS["concept"][:2]:
            add("concept", concept, title, "", field, str(concept.get(field, "")))
        snapshots = concept.get("snapshots", {})
        for time_id in sorted(
            snapshots, key=lambda value: (ranks.get(value, float("inf")), str(value))
        ):
            add(
                "concept",
                concept,
                title,
                "",
                "snapshot",
                str(snapshots[time_id]),
                str(time_id),
            )

    for relation in work.get("relations", []):
        a = concepts.get(str(relation.get("aId")), {})
        b = concepts.get(str(relation.get("bId")), {})
        title = (
            f"{a.get('title', relation.get('aId', ''))}"
            f" ↔ {b.get('title', relation.get('bId', ''))}"
        )
        add(
            "relation",
            relation,
            title,
            "",
            "description",
            str(relation.get("description", "")),
        )
        snapshots = relation.get("snapshots", {})
        for time_id in sorted(
            snapshots, key=lambda value: (ranks.get(value, float("inf")), str(value))
        ):
            add(
                "relation",
                relation,
                title,
                "",
                "snapshot",
                str(snapshots[time_id]),
                str(time_id),
            )

    for material in work.get("materials", []):
        title = str(material.get("title", ""))
        for field in SEARCH_FIELDS["material"]:
            add(
                "material",
                material,
                title,
                "",
                field,
                str(material.get(field, "")),
            )

    return {"query": query, "truncated": len(hits) > limit, "hits": hits[:limit]}


def concept_mentions(work: Mapping[str, Any], concept: Mapping[str, Any]) -> int:
    """一张概念卡在正文里出场几处：名字和每个别名逐个在各章正文里找，按（章，位置）去重。

    同 `read_card` 的 appearances（`agent._read_appearances_result`）那一份的算法，数出来就是它回的 `total`（一共几处；~~它回的条数~~——单子
    order-be-tool-caps 起 `hits` 一页最多 30 处）：删卡那一句「正文里还有 N 处出场」（E 单，CONTROL 定）和 AI 读卡读到的对得上。
    """
    terms = [str(concept.get("title", ""))] + [str(alias) for alias in concept.get("aliases") or []]
    seen: set[tuple[str, int]] = set()
    for chapter in work.get("chapters", []):
        text = str(chapter.get("text", ""))
        for term in terms:
            if not term:
                continue
            start = 0
            while (pos := text.find(term, start)) >= 0:
                seen.add((str(chapter.get("id")), pos))
                start = pos + len(term)
    return len(seen)


__all__ = ["DEFAULT_SEARCH_LIMIT", "MAX_SEARCH_RESULTS", "concept_mentions", "search_work"]
