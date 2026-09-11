"""Story-time projection for tensed concept and relation cards."""
from __future__ import annotations

from collections.abc import Mapping
from typing import Any

Projection = dict[str, Any]


def _time_nodes(work: Mapping[str, Any]) -> list[Mapping[str, Any]]:
    nodes = list(work.get("timeNodes", work.get("time_nodes", [])))
    children: dict[str | None, list[Mapping[str, Any]]] = {}
    for node in nodes:
        children.setdefault(node.get("parentId", node.get("parent_id")), []).append(node)
    for siblings in children.values():
        siblings.sort(key=lambda item: (item.get("position", 0), item.get("id", "")))
    ordered: list[Mapping[str, Any]] = []
    seen: set[str] = set()

    def visit(parent: str | None) -> None:
        for node in children.get(parent, []):
            node_id = str(node["id"])
            if node_id in seen:
                continue
            seen.add(node_id)
            ordered.append(node)
            if node.get("kind") == "folder":
                visit(node_id)

    visit(None)
    # Match buildTimeOrder: disconnected nodes are retained in input order and
    # appended after reachable roots, rather than being silently dropped.
    for node in nodes:
        node_id = str(node["id"])
        if node_id in seen:
            continue
        seen.add(node_id)
        ordered.append(node)
        if node.get("kind") == "folder":
            visit(node_id)
    return ordered


def point_ranks(work: Mapping[str, Any]) -> dict[str, int]:
    """Return ranks for point nodes in timeline pre-order; folders have no rank."""
    return {
        str(node["id"]): rank
        for rank, node in enumerate(node for node in _time_nodes(work) if node.get("kind") == "point")
    }


def point_rank(work: Mapping[str, Any], time_id: str | None) -> float:
    """Rank ``None`` (初始) before every named point and unknown ids."""
    # Deleted-point references intentionally collapse to the initial rank; deletion cascades must clear them.
    if time_id is None:
        return float("-inf")
    return point_ranks(work).get(time_id, float("-inf"))


def _field(card: Mapping[str, Any], camel: str, snake: str, default: Any = None) -> Any:
    return card[camel] if camel in card else card.get(snake, default)


def standing_at(work: Mapping[str, Any], card: Mapping[str, Any], time_id: str | None) -> str:
    now = point_rank(work, time_id)
    start = _field(card, "existsFrom", "exists_from")
    until = _field(card, "existsUntil", "exists_until")
    if start is not None and now < point_rank(work, start):
        return "not-yet"
    if until is not None and now > point_rank(work, until):
        return "ended"
    return "active"


def version_at(work: Mapping[str, Any], card: Mapping[str, Any], time_id: str | None) -> dict[str, str | None]:
    """Select the latest usable snapshot, falling back to the initial description."""
    now = point_rank(work, time_id)
    ranks = point_ranks(work)
    snapshots = _field(card, "snapshots", "snapshots", {}) or {}
    candidates = [
        snapshot_id
        for snapshot_id in snapshots
        if snapshot_id in ranks
        and ranks[snapshot_id] <= now
        and standing_at(work, card, snapshot_id) == "active"
    ]
    latest = max(candidates, key=lambda snapshot_id: ranks[snapshot_id], default=None)
    if latest is None:
        return {"text": str(_field(card, "description", "description", "")), "as_of": None}
    return {"text": str(snapshots[latest]), "as_of": latest}


def project(work: Mapping[str, Any], card: Mapping[str, Any], time_id: str | None) -> Projection:
    state = standing_at(work, card, time_id)
    if state != "active":
        return {"state": state}
    version = version_at(work, card, time_id)
    return {"state": "active", "text": version["text"], "as_of": version["as_of"]}


