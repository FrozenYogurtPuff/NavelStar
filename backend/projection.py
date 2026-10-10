"""Story-time projection for tensed concept and relation cards."""
from __future__ import annotations

from collections.abc import Iterable, Mapping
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


def latest_version_key(
    work: Mapping[str, Any], card: Mapping[str, Any], time_id: str | None, keys: Iterable[str],
    ranks: Mapping[str, int] | None = None,
) -> str | None:
    """`keys`（写过东西的那几个时间点）里，按 `time_id` 那一刻读该用哪一个：那一刻之前（含）最近的、且卡在那一刻在场的；都没有回 None
    （用「最初那一份」）。

    **描述快照和字段值共用这一条**（作者 10-10，C2）：描述整段取一次（`version_at`），字段值每个字段各自取一次
    （`field_values_at`）——同一张卡同一刻，两样东西不会一个按这套判、一个按那套判。已经删掉的时间点（不在时间轴上）上的那一份
    认不出来，跳过（删时间点的级联本来就会清掉它们）。前端 `model.ts` 的 `latestVersionKey` 同一条规矩。
    """
    now = point_rank(work, time_id)
    ranked = point_ranks(work) if ranks is None else ranks
    candidates = [
        key for key in keys
        if key in ranked and ranked[key] <= now and standing_at(work, card, key) == "active"
    ]
    return max(candidates, key=lambda key: ranked[key], default=None)


def version_at(work: Mapping[str, Any], card: Mapping[str, Any], time_id: str | None) -> dict[str, str | None]:
    """Select the latest usable snapshot, falling back to the initial description."""
    snapshots = _field(card, "snapshots", "snapshots", {}) or {}
    latest = latest_version_key(work, card, time_id, snapshots)
    if latest is None:
        return {"text": str(_field(card, "description", "description", "")), "as_of": None}
    return {"text": str(snapshots[latest]), "as_of": latest}


INITIAL_VALUE_KEY = ""
"""`fieldValues[字段 id]` 里「最初那一份」的键（库里 `card_field_value.time_point_id` 也是空串）。"""


def field_value_at(
    work: Mapping[str, Any], card: Mapping[str, Any], field_id: str, time_id: str | None,
    ranks: Mapping[str, int] | None = None,
) -> tuple[bool, Any, str | None]:
    """一个字段在 `time_id` 那一刻的值：`(写过没有, 值, 从哪个时间点起)`。没写过回 `(False, None, None)`；只有最初那一份回它、时间点 None。"""
    history = (_field(card, "fieldValues", "field_values", {}) or {}).get(field_id) or {}
    latest = latest_version_key(work, card, time_id, (key for key in history if key != INITIAL_VALUE_KEY), ranks)
    if latest is not None:
        return True, history[latest], latest
    if INITIAL_VALUE_KEY in history:
        return True, history[INITIAL_VALUE_KEY], None
    return False, None, None


def field_values_at(
    work: Mapping[str, Any], card: Mapping[str, Any], fields: Iterable[Mapping[str, Any]], time_id: str | None,
) -> dict[str, Any]:
    """卡在 `time_id` 那一刻、`fields`（它分类里的字段表）每一格的值：**每个字段各自**取那一刻之前（含）最近的一次
    （`latest_version_key`，同描述快照），都没有就取最初那一份，再没有就是这一类的空值（任意值 `""`、单选 None、多选 `[]`）。"""
    ranks = point_ranks(work)
    result: dict[str, Any] = {}
    for field in fields:
        field_id = str(field["id"])
        written, value, _ = field_value_at(work, card, field_id, time_id, ranks)
        if written:
            result[field_id] = value
        else:
            result[field_id] = "" if field.get("type") == "text" else [] if field.get("type") == "multi" else None
    return result


def project(work: Mapping[str, Any], card: Mapping[str, Any], time_id: str | None) -> Projection:
    state = standing_at(work, card, time_id)
    if state != "active":
        return {"state": state}
    version = version_at(work, card, time_id)
    return {"state": "active", "text": version["text"], "as_of": version["as_of"]}


