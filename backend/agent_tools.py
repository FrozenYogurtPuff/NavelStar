"""Pure, read-only tools for the first agent-tool batch.

These functions accept an already-loaded ``Work`` mapping.  They deliberately
have no package or database side effects; the agent loop will supply a flushed
aggregate in a later wave.
"""
from __future__ import annotations

import copy
import random
import re
import threading
from collections import Counter
from collections.abc import Callable, Collection, Mapping, Sequence
from pathlib import Path
from secrets import token_bytes
from time import time
from typing import Any, NamedTuple, cast

from . import field_templates, fulltext_index
from .card_categories import templated_on_create, templated_on_retype
from .change_set import (
    CARD_FIELD_KEYS,
    PLAN_NODE_FIELD_KEYS,
    STORY_LINE_SETTING_KEYS,
    TEXT_REF_KINDS,
    InvalidTarget,
    append_item,
    card_field_value_ok,
    card_field_values_base,
    concept_remove_base,
    family_items,
    first_pending_after,
    joining_family,
    list_items,
    list_items_of_kinds,
    list_pending_thread_items,
    plan_node_place,
    proposal_base,
    relation_add_fields,
    requested_version_of,
    resolve_target,
)
from .change_transform import TransformSkip, transform
from .context_list import StoryTimes, apply_ticks, build_context_list
from .locks import (
    ORIGIN_VERSION,
    LockState,
    ambiguous_anchor_note,
    item_lock_message,
    proposal_lock_message,
    unmapped_text_lock_message,
)
from .manuscript import DuplicateIdError
from .manuscript_structure import (
    StructureRuleError,
    capture_beat_structure,
    capture_chapter_structure,
    chapter_merge_plan,
    plan_beat_merge,
    plan_beat_split,
    plan_chapter_split,
    utf16_len,
)
from .projection import (
    INITIAL_VALUE_KEY,
    _time_nodes,
    field_values_at,
    point_rank,
    point_ranks,
    project,
    standing_at,
    version_at,
)
from .rule_scopes import (
    RuleScopeError,
    normalize_scope,
    rule_head,
    rule_is_ticked,
    rule_scope,
    scope_label,
)
from .skills import writing_rules_skill
from .storage import (
    NotFoundError,
    PackageError,
    connect,
    load_work,
    load_writing_rules,
    normalize_chapter_title,
    open_package,
)
from .story_position import UNTIMED_TITLE, StoryClock, point_status
from .structural_change import merge as merge_structural
from .text_metrics import is_blank_char, is_blank_line


def _new_ulid() -> str:
    alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
    value = (int(time() * 1000) << 80) | int.from_bytes(token_bytes(10), "big")
    return "".join(alphabet[(value >> shift) & 31] for shift in range(125, -1, -5))


def resolve_at_alias(at: str | None, now_time_id: str | None) -> str | None:
    """Resolve the proposal-time ``now`` alias without changing other values."""
    if at == "now":
        return now_time_id if now_time_id is not None else "origin"
    return at


def _time_shape(work: Mapping[str, Any], time_id: str | None) -> dict[str, Any]:
    if time_id is None:
        return {"id": "origin", "title": "初始", "order": 0}
    nodes = [node for node in _time_nodes(work) if node.get("kind") == "point"]
    ranks = point_ranks(work)
    node = next((node for node in nodes if node.get("id") == time_id), None)
    if node is None:
        return {"id": time_id, "title": "⚠ 查不到这个时间点", "order": None}
    return {"id": time_id, "title": str(node.get("title", "")), "order": ranks[time_id] + 1}


def _now(work: Mapping[str, Any], now_time_id: str | None) -> dict[str, Any]:
    return {"now": _time_shape(work, now_time_id)}


def _story_time_shape(work: Mapping[str, Any], time_id: str | None) -> dict[str, Any]:
    """一章、一条引用推出来的故事时间（`story_position`，同此刻那一套推法）：推不出来说「未标注」，~~「初始」~~——「初始」是故事开始之前那一刻，
    推不出来不等于在那一刻（单子 order-be-no-spoilers，EXP-BATCH4 单 15 · I1）。"""
    if time_id is None:
        return {"id": None, "title": UNTIMED_TITLE, "order": None}
    return _time_shape(work, time_id)


def _ref_story_time(times: StoryTimes, ref: Mapping[str, Any]) -> str | None:
    """一条引用的故事时间：引用自己钉了时间点就是它（那一套推法里最先看的就是计划引用），没钉就照那一套推它开头那一处（节拍或章）。"""
    own = _time_id(ref, "timePointId", "time_point_id")
    if own is not None:
        return own
    start = ref.get("from", ref.get("from_"))
    if not isinstance(start, Mapping):
        return None
    chapter_id = _time_id(start, "chapterId", "chapter_id")
    if chapter_id is None:
        return None
    value = times.at({"chapterId": chapter_id, "beatId": _time_id(start, "beatId", "beat_id")})["id"]
    return None if value is None else str(value)


def _time_id(value: Mapping[str, Any], *keys: str) -> str | None:
    for key in keys:
        if key in value:
            raw = value[key]
            return None if raw is None else str(raw)
    return None


def _text_ref_chapter_id(ref: Mapping[str, Any], side: str) -> str | None:
    endpoint = ref.get(side, ref.get("from_" if side == "from" else "to"))
    if not isinstance(endpoint, Mapping):
        return None
    return _time_id(endpoint, "chapterId", "chapter_id")


def _plan_node_message(
    work: Mapping[str, Any], node: Mapping[str, Any], now_time_id: str | None, clock: StoryClock | None = None,
) -> str:
    refs = node.get("textRefs", node.get("text_refs", [])) or []
    if refs:
        referenced_ids = {
            chapter_id
            for ref in refs
            if isinstance(ref, Mapping)
            for chapter_id in (
                _text_ref_chapter_id(ref, "from"),
                _text_ref_chapter_id(ref, "to"),
            )
            if chapter_id is not None
        }
        chapters = _items(work, "chapters")
        # 写进的那几章按此刻分两半（单子 order-be-no-spoilers）：故事时间（同此刻那一套推法）在此刻之后的那几章，正文里写了也还没发生。
        # ~~一律「已经写进正文」~~：此刻 t3 时，挂在 t4、t5 的对质、认纸也被说成已经写进、已经发生。
        clock = clock if clock is not None else StoryClock(work)
        now_rank = clock.rank(now_time_id)
        titles: list[str] = []
        later: list[str] = []
        for chapter in chapters:
            if chapter.get("id") not in referenced_ids:
                continue
            title = str(chapter.get("title") or chapter.get("id"))
            (later if clock.rank(clock.time_of(str(chapter.get("id")))) > now_rank else titles).append(title)
        existing_ids = {chapter.get("id") for chapter in chapters}
        if referenced_ids - existing_ids:
            titles.append("已删除的章")
        written = f"已经写进正文：{'、'.join(dict.fromkeys(titles))}" if titles else ""
        if not later:
            return written
        after = f"此刻之后的章里写到：{'、'.join(dict.fromkeys(later))}（那几章在此刻之后，正文里写了也还没发生，不当成已经发生的事）"
        return f"{written}；{after}" if written else after

    node_time_id = _time_id(node, "timePointId", "time_point_id")
    if node_time_id is None:
        return "还没写进正文，也还没对上时间点：这是计划里的安排"
    point_ids = point_ranks(work)
    if node_time_id not in point_ids:
        return "还没写进正文；它原来对应的时间点已经删掉了"

    node_time = _time_shape(work, node_time_id)
    now = _time_shape(work, now_time_id)
    if point_rank(work, node_time_id) > point_rank(work, now_time_id):
        return f"在{node_time['title']}，比当前写到的{now['title']}晚：正文里还没发生"
    return f"在{node_time['title']}，当前已经写到{now['title']}，但正文里还没写到它"


def _time_count(work: Mapping[str, Any], time_id: str | None) -> dict[str, int]:
    cards_appear = cards_end = versions = 0
    for kind in ("concepts", "relations"):
        for card in _items(work, kind):
            if _time_id(card, "existsFrom", "exists_from") == time_id and time_id is not None:
                cards_appear += 1
            if _time_id(card, "existsUntil", "exists_until") == time_id and time_id is not None:
                cards_end += 1
            snapshots = card.get("snapshots", {}) or {}
            versions += sum(1 for snapshot_id in snapshots if snapshot_id == time_id)
    plan_nodes = sum(
        1 for node in _items(work, "nodes")
        if _time_id(node, "timePointId", "time_point_id") == time_id and time_id is not None
    )
    chapters = sum(
        1 for chapter in _items(work, "chapters")
        if _time_id(chapter, "timePointId", "time_point_id") == time_id and time_id is not None
    )
    return {
        "cards_appear": cards_appear,
        "cards_end": cards_end,
        "versions": versions,
        "plan_nodes": plan_nodes,
        "chapters": chapters,
    }


def _time_items(work: Mapping[str, Any], time_id: str | None) -> dict[str, list[dict[str, Any]]]:
    groups = {
        "chapters": [{"id": item.get("id"), "title": item.get("title", "")}
                     for item in _items(work, "chapters")
                     if _time_id(item, "timePointId", "time_point_id") == time_id],
        "card_changes": [],
        "plan_nodes": [{"id": item.get("id"), "title": item.get("title", "")}
                       for item in _items(work, "nodes")
                       if _time_id(item, "timePointId", "time_point_id") == time_id],
    }
    for kind in ("concepts", "relations"):
        card_kind = kind[:-1]
        for card in _items(work, kind):
            title = _card_title(work, card_kind, card)
            if _time_id(card, "existsFrom", "exists_from") == time_id:
                groups["card_changes"].append({"id": card.get("id"), "kind": card_kind,
                                                "title": title, "change": "出现"})
            if _time_id(card, "existsUntil", "exists_until") == time_id:
                groups["card_changes"].append({"id": card.get("id"), "kind": card_kind,
                                                "title": title, "change": "消失"})
            if time_id in (card.get("snapshots", {}) or {}):
                groups["card_changes"].append({"id": card.get("id"), "kind": card_kind,
                                                "title": title, "change": "改版"})
    return {key: values[:CATALOG_LIMIT] for key, values in groups.items()}


def _time_shape_from(work: Mapping[str, Any], value: Mapping[str, Any], *keys: str) -> dict[str, Any]:
    return _time_shape(work, _time_id(value, *keys))


def _excerpt(value: Any, limit: int = 240) -> tuple[str, bool]:
    text = str(value)
    return text[:limit], len(text) > limit


def _card_title(work: Mapping[str, Any], kind: str, card: Mapping[str, Any]) -> str:
    """概念卡是卡名；关系卡是「沈砚 →怀疑→ 程录事」——箭头中间是线上的字（`value`），没写字就一个箭头（同 `context_list`）。"""
    if kind == "concept":
        return str(card.get("title", ""))
    concepts = {item.get("id"): item.get("title", "") for item in _items(work, "concepts")}
    marker = "→" if card.get("directed") else "—"
    value = str(card.get("value", ""))
    line = f"{marker}{value}{marker}" if value else marker
    return f"{concepts.get(card.get('aId'), '已失效的概念')} {line} {concepts.get(card.get('bId'), '已失效的概念')}"


def read_timeline(
    work: Mapping[str, Any], at: str | None = None, now_time_id: str | None = None,
    package: str | None = None, thread_id: str | None = None,
) -> dict[str, Any]:
    """列出故事时间轴，或返回某一时刻的卡片、计划节点和章节详情。

    叠上这条对话里待定的提议（`_merged_work`）：新时间点按落点摆进那一层、标着待定（单子 fe-tp-chain 口径第 6 条）。~~只读书里那一份~~：
    模型提完 T、接着要把 t1 排在 T 后面，读回来的时间轴上没有 T，只能凭记忆填 id。
    """
    work, view = _merged_work(work, package, thread_id)
    nodes = _time_nodes(work)
    if at is not None:
        at = resolve_at_alias(at, now_time_id)
        at_id = None if at == "origin" else at
        if at != "origin" and _time_shape(work, at_id)["order"] is None:
            return {**_now(work, now_time_id), "found": False, "message": "查不到：时间轴上的时间点", "at": _time_shape(work, at_id)}
        cards: list[dict[str, Any]] = []
        for kind in ("concepts", "relations"):
            card_kind = kind[:-1]
            for card in _items(work, kind):
                if standing_at(work, card, at_id) == "active":
                    cards.append({"id": card["id"], "kind": card_kind, "title": _card_title(work, card_kind, card)})
        plan_nodes = [
            {"id": node["id"], "title": node.get("title", "")}
            for node in _items(work, "nodes")
            if _time_id(node, "timePointId", "time_point_id") == at_id
        ]
        chapters = [
            {"id": chapter["id"], "title": chapter.get("title", "")}
            for chapter in _items(work, "chapters")
            if _time_id(chapter, "timePointId", "time_point_id") == at_id
        ]
        lists = {"cards": cards, "plan_nodes": plan_nodes, "chapters": chapters}
        result: dict[str, Any] = {**_now(work, now_time_id), "found": True,
                                  "at": {**_time_shape(work, at_id), **LockState(work).mark("time_point", at_id)}}
        point = next((node for node in nodes if node.get("id") == at_id), None)
        removal = _removal_marks(nodes).get(str(at_id))
        if point is not None and removal is not None:
            result["at"].update({key: removal[key] for key in ("pending_removal", "removal_list_position")})
            root = next((node for node in nodes if str(node.get("id")) == removal["removal_root"]), {})
            number = removal["removal_list_position"]
            result["message"] = (
                f"这是清单第 {number} 条提议要删掉的时间点，作者还没采纳（待删除）：它现在还在时间轴上。"
                if removal["removal_root"] == str(at_id) else
                f"它所在的分组「{root.get('title', '')}」是清单第 {number} 条提议要删掉的（连同里面的一起删），作者还没采纳（待删除）："
                "它现在还在时间轴上。"
            )
        if point is not None and point.get("pending"):
            result["at"].update(_pending_marks(point))
            result["message"] = (f"这是清单第 {point.get('list_position')} 条提议的新时间点，作者还没采纳（待定）：设定卡的出场、退场和改版、计划节点的时间、"
                                 "对应正文的时间还不能挂到它上面，要等作者采纳之后。")
        if view["merged"]:
            result["view"] = view
        for name, values in lists.items():
            selected, total, _, _ = _bounded(values)
            result[name] = selected
            result[f"{name}_total"] = total
            result[f"{name}_note"] = _bounded_note(total, len(selected))
        return result
    entries: list[dict[str, Any]] = []
    removals = _removal_marks(nodes)
    # 锁定（作者 10-21）：锁着的时间点、分组带上「定版，只读」。
    locks = LockState(work)
    for node in nodes:
        node_id = str(node["id"])
        shape = _time_shape(work, node_id) if node.get("kind") == "point" else None
        items = _time_items(work, node_id)
        parent_id = node.get("parentId", node.get("parent_id"))
        parent = next((item for item in nodes if item.get("id") == parent_id), None)
        entry: dict[str, Any] = {
            "id": node_id, "kind": node.get("kind"), "title": node.get("title", ""),
            "parent_id": parent_id,
            "parent_title": parent.get("title", "") if parent is not None else None,
            "time": shape, "counts": _time_count(work, node_id), "items": items, **_pending_marks(node),
            **_removal_fields(removals, node), **locks.mark("time_point", node_id),
        }
        counts = entry["counts"]
        item_totals = {
            "chapters": counts["chapters"],
            "plan_nodes": counts["plan_nodes"],
            "card_changes": counts["cards_appear"] + counts["cards_end"] + counts["versions"],
        }
        truncated = [name for name, values in items.items()
                     if item_totals[name] > CATALOG_LIMIT]
        if truncated:
            entry["items_note"] = "；".join(
                f"{name} 共 {item_totals[name]} 项，仅显示前 {CATALOG_LIMIT} 项，已截断"
                for name in truncated
            )
        entries.append(entry)
    listing: dict[str, Any] = {**_now(work, now_time_id), "found": True, "timeline": entries}
    if view["merged"]:
        listing["view"] = view
    return listing


# Keep catalogs compact enough for an agent context while reporting exact totals.
CATALOG_LIMIT = 20


def _catalog_entry(kind: str, item: Mapping[str, Any], work: Mapping[str, Any]) -> dict[str, Any]:
    if kind in {"concept", "relation"}:
        title = _card_title(work, kind, item) if kind == "relation" else item.get("title", "")
        return {"id": item.get("id"), "kind": kind, "title": title}
    return {"id": item.get("id"), "title": item.get("title", "")}


def _catalog(
    work: Mapping[str, Any], kinds: Sequence[str], query: str,
    keep: Callable[[str, Mapping[str, Any]], bool] | None = None,
) -> tuple[list[dict[str, Any]], int, int, bool]:
    """`keep`：只列它说留的（设定卡：读的那一刻已经登场的，单子 order-be-no-spoilers）；不给全列。"""
    all_items: list[dict[str, Any]] = []
    for kind in kinds:
        key = {"concept": "concepts", "relation": "relations"}.get(kind, kind)
        all_items.extend(_catalog_entry(kind, item, work) for item in _items(work, key) if keep is None or keep(kind, item))
    matches = [item for item in all_items
               if query and (query in str(item.get("id", "")) or query in str(item.get("title", "")))]
    selected = matches or all_items
    return selected[:CATALOG_LIMIT], len(all_items), len(matches), len(selected) > CATALOG_LIMIT


def _catalog_note(total: int, query: str, matched: int, truncated: bool) -> str:
    if matched:
        note = f"共 {total} 项，其中 {matched} 项与「{query}」相关"
    else:
        note = f"共 {total} 项"
    return note + (f"，仅显示前 {CATALOG_LIMIT} 项，已截断" if truncated else "")


def _not_found(
    message: str, work: Mapping[str, Any], now_time_id: str | None,
    catalog_kinds: Sequence[str] = (), query: str = "",
    keep: Callable[[str, Mapping[str, Any]], bool] | None = None, hidden_note: str = "",
) -> dict[str, Any]:
    """`keep` / `hidden_note`：候选只列 `keep` 留下的；被它拿掉的有几个、和查的字相关的有几个，照 `hidden_note`（带 `{count}`）说一句。"""
    result = {**_now(work, now_time_id), "found": False, "message": f"查不到：{message}"}
    if catalog_kinds:
        candidates, total, matched, truncated = _catalog(work, catalog_kinds, query, keep)
        result["candidates"] = candidates
        result["candidates_total"] = total
        result["candidates_note"] = _catalog_note(total, query, matched, truncated)
        if matched:
            result["candidates_matched"] = matched
        if keep is not None and hidden_note:
            _, every, every_matched, _ = _catalog(work, catalog_kinds, query)
            hidden = (every_matched - matched) if every_matched else (every - total)
            if hidden > 0:
                result["candidates_hidden_note"] = hidden_note.format(count=hidden)
    return result


def _items(work: Mapping[str, Any], key: str) -> list[Mapping[str, Any]]:
    return list(work.get(key, []))


def _time_siblings(nodes: Sequence[dict[str, Any]], parent_id: Any) -> list[dict[str, Any]]:
    """时间轴上同一层（同一个分组、或最上层）的那几个，按先后排。"""
    return sorted((n for n in nodes if n.get("parentId", n.get("parent_id")) == parent_id),
                  key=lambda n: (n.get("position", 0), str(n.get("id", ""))))


def _plan_subtree(nodes: Sequence[Mapping[str, Any]], root_id: str) -> set[str]:
    """这个节点连同它下面一层层的节点（挪的、删的都是整棵子树）。"""
    subtree = {root_id}
    grown = True
    while grown:
        grown = False
        for node in nodes:
            if node.get("parentId") in subtree and str(node.get("id")) not in subtree:
                subtree.add(str(node.get("id")))
                grown = True
    return subtree


def _plan_node_fields_ok(cells: Mapping[str, Any]) -> bool:
    """改计划节点那几格的新值：标题是去掉首尾空白后不空的字符串，时间点是字符串或 null（清掉），字段值（C2 B 步）是不空的
    `{字段 id: 值}`。"""
    return (
        ("title" not in cells or (isinstance(cells["title"], str) and bool(cells["title"].strip())))
        and ("timePointId" not in cells or cells["timePointId"] is None or isinstance(cells["timePointId"], str))
        and ("values" not in cells or (isinstance(cells["values"], Mapping) and bool(cells["values"])))
    )


def _merge_structural_into_work(work: dict[str, Any], item: Mapping[str, Any]) -> dict[str, Any] | TransformSkip:
    kind = str(item["kind"])
    target = item["target"]
    payload = item["payload"]
    if kind == "card.add":
        # 分类可空（作者 10-06 第 4 条）：空串 = 未分类，照样是一张卡。
        card_id = target.get("id") or payload.get("id")
        if not isinstance(card_id, str) or not payload.get("title") or not isinstance(payload.get("type"), str):
            return TransformSkip("unrecognised")
        values = payload.get("values") or {}
        if not isinstance(values, Mapping):
            return TransformSkip("unrecognised")
        work.setdefault("concepts", []).append({
            "id": card_id, "title": payload["title"], "type": payload["type"],
            "description": payload.get("description", ""), "existsFrom": payload.get("exists_from"),
            "existsUntil": payload.get("exists_until"), "aliases": [], "snapshots": {},
            "fieldValues": {str(field_id): {INITIAL_VALUE_KEY: value} for field_id, value in values.items()},
        })
        return work
    if kind == "card.field_values":
        # 从某一刻起改几格（C2）：叠到那张卡的 `fieldValues` 上，`read_card` 按那一刻读回来就是提过之后的样子。
        family = "concepts" if target.get("kind") == "concept" else "relations"
        card = next((c for c in work.get(family, []) if c.get("id") == target.get("id")), None)
        if card is None or card.get("removed") is True:
            return TransformSkip("missing")
        at, values = payload.get("at"), payload.get("values")
        if not (at is None or isinstance(at, str)) or not isinstance(values, Mapping) or not values:
            return TransformSkip("unrecognised")
        history = card.setdefault("fieldValues", {})
        for field_id, value in values.items():
            history.setdefault(str(field_id), {})[at or INITIAL_VALUE_KEY] = value
        return work
    if kind == "card.fields":
        family = "concepts" if target.get("kind") == "concept" else "relations"
        card = next((c for c in work.get(family, []) if c.get("id") == target.get("id")), None)
        if card is None:
            return TransformSkip("missing")
        # 每一格照它的形状认（E 单起别名是数组、方向是真假值，`card_field_value_ok`）。
        if not all(card_field_value_ok(key, payload[key]) for key in CARD_FIELD_KEYS if key in payload):
            return TransformSkip("unrecognised")
        for key, field in CARD_FIELD_KEYS.items():
            if key in payload:
                card[field] = payload[key]
        return work
    if kind == "time.point.add":
        if "after_id" not in target or not isinstance(payload.get("title"), str) or not payload.get("title"):
            return TransformSkip("unrecognised")
        # 落点得在：上级是一个分组、前一个在同一层（同 `plan.node.add` 那一段）。~~落不上也照样摆、position 一律 0、不带 kind~~：
        # read_timeline 读回来它排在那一层最前、`time` 一格是空的（不带 kind 就不当时间点）；前一个被拒绝了它也还摆着（单子 fe-tp-chain）。
        parent_id, after_id = target.get("parent_id"), target.get("after_id")
        live = [n for n in work.get("timeNodes", []) if n.get("removed") is not True]
        if parent_id is not None and not any(n.get("id") == parent_id and n.get("kind") == "folder" for n in live):
            return TransformSkip("missing")
        siblings = _time_siblings(live, parent_id)
        if after_id is not None and not any(n.get("id") == after_id for n in siblings):
            return TransformSkip("missing")
        node = {"id": payload.get("id", item["id"]), "kind": "point", "title": payload["title"], "description": payload.get("description", ""),
                "parentId": parent_id, "pending": True, "list_position": int(item["position"]) + 1}
        siblings.insert(next((index + 1 for index, n in enumerate(siblings) if n.get("id") == after_id), 0), node)
        for position, sibling in enumerate(siblings): sibling["position"] = position
        work.setdefault("timeNodes", []).append(node)
        return work
    if kind in {"time.point.rename", "time.point.move", "time.point.remove"}:
        time_node = next((n for n in work.get("timeNodes", []) if n.get("id") == target.get("id")), None)
        if time_node is None or time_node.get("removed") is True: return TransformSkip("missing")
        before = {"title": time_node.get("title", ""), "description": time_node.get("description", ""), "parent_id": time_node.get("parentId"), "after_id": None}
        merged = merge_structural(kind, target, payload, before)
        if "skip" in merged: return TransformSkip(str(merged["skip"]))
        if kind == "time.point.rename": time_node.update({k: v for k, v in merged.items() if k in {"title", "description"}})
        elif kind == "time.point.move":
            # 挪到新的那一层、排在 after_id 后面，两层各自重排先后。~~只改 parentId、另记一格没人读的 after_id~~：read_timeline 读叠加
            # 视图之后（单子 fe-tp-chain），它会按旧的 position 摆进新的那一层，次序是错的。落点不在了照旧摆着（同改之前）。
            live = [n for n in work.get("timeNodes", []) if n.get("removed") is not True and n is not time_node]
            new_parent, new_after = merged.get("parent_id"), merged.get("after_id")
            for position, sibling in enumerate(_time_siblings(live, time_node.get("parentId"))): sibling["position"] = position
            siblings = _time_siblings(live, new_parent)
            siblings.insert(next((index + 1 for index, n in enumerate(siblings) if n.get("id") == new_after), 0), time_node)
            time_node["parentId"] = new_parent
            for position, sibling in enumerate(siblings): sibling["position"] = position
        else:
            # 待定的删除记下是清单第几条（单子 fe-tp-validate）：read_timeline 拿它标「待删除」，连同分组里面的（`_removal_marks`）。
            time_node["removed"] = True
            time_node["removal_list_position"] = int(item["position"]) + 1
        return work
    if kind == "story_line.add":
        # 待定的新故事线（C1 1.2 口径第 6 条）：摆进 `lines`、标着待定，挂在它上面的待定节点接着叠得上去。
        if not isinstance(payload.get("id"), str) or not isinstance(payload.get("title"), str) or not payload["title"]:
            return TransformSkip("unrecognised")
        lines = sorted(work.get("lines", []), key=lambda line: int(line.get("position", 0)))
        after_id = target.get("after_id")
        if after_id is not None and not any(line.get("id") == after_id for line in lines):
            return TransformSkip("missing")
        # 作用描述、节点模板（C2 B 步）：同一轮里挂在这条线上的待定节点按它的模板读值；老提议没有这两格。
        lines.insert(next((index + 1 for index, line in enumerate(lines) if line.get("id") == after_id), 0),
                     {"id": payload["id"], "title": payload["title"], "color": payload.get("color", ""),
                      "description": payload.get("description", ""), "fields": list(payload.get("fields") or []),
                      "pending": True, "list_position": int(item["position"]) + 1})
        for position, line in enumerate(lines):
            line["position"] = position
        work["lines"] = lines
        return work
    if kind == "plan.node.add":
        if not isinstance(payload.get("id"), str) or not isinstance(payload.get("title"), str) or not payload["title"]:
            return TransformSkip("unrecognised")
        # 落点得在：线、上级（同一条线上）、前一个兄弟（同一层）。~~落不上也照样摆~~：前一个被拒绝了，它就被排到那一层最前，
        # 上级被拒绝了，它就成了一个挂在空 id 底下的孤儿——模型读回来会以为它还在。落不上的不摆（只往下游传：它依赖的照旧摆着）。
        line_id, parent_id, after_id = target.get("line_id"), target.get("parent_id"), target.get("after_id")
        placed = {n.get("id"): n for n in work.get("nodes", [])}
        if not any(line.get("id") == line_id for line in work.get("lines", [])):
            return TransformSkip("missing")
        if parent_id is not None and (parent_id not in placed or placed[parent_id].get("lineId") != line_id):
            return TransformSkip("missing")
        siblings = [n for n in work.get("nodes", []) if n.get("lineId") == line_id and n.get("parentId") == parent_id]
        if after_id is not None and not any(n.get("id") == after_id for n in siblings):
            return TransformSkip("missing")
        position = next((n.get("position", 0) + 1 for n in siblings if n.get("id") == after_id), 0)
        for node in siblings:
            if node.get("position", 0) >= position:
                node["position"] = node.get("position", 0) + 1
        work.setdefault("nodes", []).append({"id": payload["id"], "lineId": line_id, "parentId": parent_id, "position": position, "title": payload["title"], "body": payload.get("body", ""), "textRefs": [], "timePointId": None, "fieldValues": dict(payload.get("values") or {}), "pending": True, "list_position": int(item["position"]) + 1})
        return work
    if kind == "plan.node.remove":
        root = next((n for n in work.get("nodes", []) if n.get("id") == target.get("id")), cast(dict[str, Any] | None, None))
        if root is None: return TransformSkip("missing")
        doomed = {str(root.get("id"))}; changed = True
        while changed:
            changed = False
            for node in work.get("nodes", []):
                if str(node.get("parentId")) in doomed and str(node.get("id")) not in doomed:
                    doomed.add(str(node.get("id"))); changed = True
        for node in work.get("nodes", []):
            if str(node.get("id")) in doomed: node["removed"] = True
        # 待定的删除记下是清单第几条（单子 fe-deferred-batch 第 1 条，同时间点那一段）：读的那几个工具拿它标「待删除」，连同子树（`_removal_marks`）。
        root["removal_list_position"] = int(item["position"]) + 1
        return work
    if kind == "plan.node.move":
        # 连同整棵子树挪到 payload 那三格（同 `plan.move_plan_node`）；迁移之前记的老提议只有 `after_id`：同一条线、同一个上级底下换先后。
        nodes: list[dict[str, Any]] = work.get("nodes", [])
        moved_node = next((n for n in nodes if n.get("id") == target.get("id") and n.get("removed") is not True), None)
        if moved_node is None: return TransformSkip("missing")
        line_id, parent_id = (payload.get("line_id"), payload.get("parent_id")) if "line_id" in payload else (moved_node.get("lineId"), moved_node.get("parentId"))
        after_id = payload.get("after_id")
        if not isinstance(line_id, str) or not all(value is None or isinstance(value, str) for value in (parent_id, after_id)):
            return TransformSkip("unrecognised")
        subtree = _plan_subtree(nodes, str(moved_node["id"]))
        live = [n for n in nodes if n.get("removed") is not True]
        if not any(line.get("id") == line_id for line in work.get("lines", [])) or parent_id in subtree:
            return TransformSkip("missing")
        if parent_id is not None and not any(n.get("id") == parent_id and n.get("lineId") == line_id for n in live):
            return TransformSkip("missing")

        def group(group_line: Any, group_parent: Any) -> list[dict[str, Any]]:
            return sorted((n for n in live if n.get("lineId") == group_line and n.get("parentId") == group_parent and n is not moved_node), key=lambda n: n.get("position", 0))

        siblings = group(line_id, parent_id)
        if after_id is not None and not any(n.get("id") == after_id for n in siblings): return TransformSkip("missing")
        old_group = group(moved_node.get("lineId"), moved_node.get("parentId"))
        if moved_node.get("lineId") != line_id:
            for node in nodes:
                if str(node.get("id")) in subtree: node["lineId"] = line_id
        moved_node["parentId"] = parent_id
        for position, sibling in enumerate(old_group): sibling["position"] = position
        siblings.insert(next((index + 1 for index, n in enumerate(siblings) if n.get("id") == after_id), 0), moved_node)
        for position, sibling in enumerate(siblings): sibling["position"] = position
        return work
    if kind == "plan.node.fields":
        holder = next((n for n in work.get("nodes", []) if n.get("id") == target.get("id") and n.get("removed") is not True), None)
        if holder is None: return TransformSkip("missing")
        if not payload or not set(payload) <= set(PLAN_NODE_FIELD_KEYS) or not _plan_node_fields_ok(payload):
            return TransformSkip("unrecognised")
        for key, field in PLAN_NODE_FIELD_KEYS.items():
            if key == "values" and key in payload:
                # 只改给了的那几格（空值 = 清掉那一格），别的格子原样（同 `plan.update_plan_node`）。
                holder["fieldValues"] = field_templates.merge_values(holder.get("fieldValues") or {}, payload["values"])
            elif key in payload: holder[field] = payload[key]
        return work
    if kind == "story_line.settings":
        # 改作用描述 / 节点模板（C2 B 步）：叠到那条线上，list_story_lines、read_plan_node 读回来就是提过之后的样子。换模板时节点上被清掉
        # 的那几格这里不动：读的时候只按模板里的字段列，删掉的字段自然不出现。
        line = next((one for one in work.get("lines", []) if one.get("id") == target.get("id")), None)
        if line is None: return TransformSkip("missing")
        if not payload or not set(payload) <= STORY_LINE_SETTING_KEYS:
            return TransformSkip("unrecognised")
        if "description" in payload: line["description"] = payload["description"]
        if "fields" in payload: line["fields"] = list(payload["fields"])
        return work
    if kind == "relation.add":
        if not isinstance(payload.get("id"), str) or not isinstance(payload.get("type"), str):
            return TransformSkip("unrecognised")
        card_type, value = relation_add_fields(payload)
        values = payload.get("values") or {}
        if not isinstance(values, Mapping):
            return TransformSkip("unrecognised")
        # 字段值（C2 追加：关系卡新建也能带）：最初那一份，同 `card.add`。
        work.setdefault("relations", []).append({"id": payload["id"], "aId": target.get("a_id"), "bId": target.get("b_id"), "type": card_type, "value": value, "directed": bool(payload.get("directed", False)), "description": payload.get("description", ""), "snapshots": {}, "existsFrom": None, "existsUntil": None, "fieldValues": {str(field_id): {INITIAL_VALUE_KEY: field_value} for field_id, field_value in values.items()}})
        return work
    if kind == "relation.remove":
        relation = next((r for r in work.get("relations", []) if r.get("id") == target.get("id")), None)
        if relation is None: return TransformSkip("missing")
        relation["removed"] = True
        return work
    if kind == "card.remove":
        # 删概念卡（E 单）：外键会连带删掉它两端的关系卡，叠上去以后那几张也标成删了。
        concept = next((c for c in work.get("concepts", []) if c.get("id") == target.get("id")), None)
        if concept is None or concept.get("removed") is True:
            return TransformSkip("missing")
        concept["removed"] = True
        for relation in work.get("relations", []):
            if target.get("id") in (relation.get("aId"), relation.get("bId")):
                relation["removed"] = True
        return work
    if kind in TEXT_REF_KINDS:
        # 对应正文：叠到那个节点的 `textRefs` 上，`read_plan_node` 读回来就是这一轮提过之后的样子。
        holder = next((n for n in work.get("nodes", []) if n.get("id") == target.get("node_id")), None)
        if holder is None or holder.get("removed") is True: return TransformSkip("missing")
        refs: list[dict[str, Any]] = holder.setdefault("textRefs", [])
        if kind == "plan.node.ref.add":
            if not isinstance(payload.get("id"), str) or not isinstance(payload.get("from_chapter_id"), str) or not isinstance(payload.get("to_chapter_id"), str):
                return TransformSkip("unrecognised")
            refs.append({"id": payload["id"], "position": len(refs), "from": {"chapterId": payload["from_chapter_id"], "beatId": payload.get("from_beat_id")}, "to": {"chapterId": payload["to_chapter_id"], "beatId": payload.get("to_beat_id")}, "timePointId": payload.get("time_point_id")})
            return work
        ref = next((r for r in refs if r.get("id") == target.get("ref_id")), None)
        if ref is None: return TransformSkip("missing")
        if kind == "plan.node.ref.remove":
            refs.remove(ref)
            return work
        if not isinstance(payload.get("from_chapter_id"), str) or not isinstance(payload.get("to_chapter_id"), str):
            return TransformSkip("unrecognised")
        ref.update({"from": {"chapterId": payload["from_chapter_id"], "beatId": payload.get("from_beat_id")}, "to": {"chapterId": payload["to_chapter_id"], "beatId": payload.get("to_beat_id")}, "timePointId": payload.get("time_point_id")})
        return work
    return work


# 说段号的正文提议（`propose_text_change` 的 insert_after / replace_range / delete_range）：target 上的那几格，同前端 `paragraphTargets`。
PARAGRAPH_FORMS = (("after", "after_paragraph", "after_paragraph"), ("replace", "replace_from", "replace_to"),
                   ("delete", "delete_from", "delete_to"))

ParagraphOrigins = list[tuple[int, int]]
"""叠完的这一章每一段在原书里的位置（锁按原书量，节拍的 range 是原书的位置）。按两倍记：原书第 i 段是 `(2i, 2i)`，插在原书第 g、g+1
段之间的新段是 `(2g+1, 2g+1)`，换掉原书第 a–b 段换进来的是 `(2a, 2b)`；`[lo, hi]` 碰到的原书段是 `lo // 2` 到 `(hi + 1) // 2`
（插在两段之间的前后两段都算碰到，同 `locks._text_spans`）。"""


def _paragraph_forms(target: Mapping[str, Any]) -> list[tuple[str, int, int]]:
    """target 上出现过的段号写法：`(after, n, n)` / `(replace, a, b)` / `(delete, a, b)`。同前端 `paragraphTargets`：两格都是整数才算
    （`True` 不算）；只有一种才走段号那一路，两种以上同前端 `paragraphTarget` 回 `null`，照老路（锚点）。"""
    def number(key: str) -> int | None:
        value = target.get(key)
        return value if isinstance(value, int) and not isinstance(value, bool) else None
    found: list[tuple[str, int, int]] = []
    for form, low_key, high_key in PARAGRAPH_FORMS:
        low, high = number(low_key), number(high_key)
        if low is not None and high is not None:
            found.append((form, low, high))
    return found


def _paragraph_words(low: int, high: int) -> str:
    return f"第 {low} 段" if low == high else f"第 {low}–{high} 段"


def _land_paragraphs(current: str, form: str, low: int, high: int, head: Any, proposed: str) -> tuple[str | None, str]:
    """按段号把一条提议叠到 `current` 上：叠得上回 `(叠完的正文, "")`，叠不上回 `(None, 为什么)`。

    同前端采纳那一条路（`changeList.ts` 的 `landParagraphs` + `paragraphReplacement`），作者按先后采纳以后章里是什么，AI 这里看到的就是
    什么：插在第 N 段后面，落点是第 N 段末尾、换行补在前面（`after_paragraph: 0` 落在全章最前、换行补在后面）；换掉 / 删掉第 a–b 段按段号
    切，删掉连着一处接缝一起删（`_deleted_span`）。段号越界、`head` 对不上（按码点比那一段开头 `len(head)` 个字；`head` 缺了、空着都算对不上，
    插在最前那一支除外）不截断、不猜，同前端那一档「原文已变」。"""
    ranges = _paragraph_ranges(current)
    count = len(ranges)
    if form == "after":
        if low == 0:
            start = end = 0
        else:
            if not 1 <= low <= count:
                return None, f"这一条要插在第 {low} 段后面，可叠到它的时候这一章只有 {count} 段，没叠上"
            start = end = ranges[low - 1][1]
            if not _head_fits(current[ranges[low - 1][0]:start], head):
                return None, _head_words(current[ranges[low - 1][0]:start], low, head)
    else:
        if low > high or not 1 <= low <= count or not 1 <= high <= count:
            return None, f"这一条要动{_paragraph_words(low, high)}，可叠到它的时候这一章只有 {count} 段，没叠上"
        start, end = ranges[low - 1][0], ranges[high - 1][1]
        if not _head_fits(current[start:ranges[low - 1][1]], head):
            return None, _head_words(current[start:ranges[low - 1][1]], low, head)
        if form == "delete":
            start, end = _deleted_span(current, ranges, low, high)
    if form == "delete":
        replacement = ""
    elif form == "replace":
        replacement = proposed
    else:
        replacement = f"{proposed}\n" if low == 0 else f"\n{proposed}"
    return current[:start] + replacement + current[end:], ""


def _deleted_span(current: str, ranges: list[tuple[int, int]], low: int, high: int) -> tuple[int, int]:
    """删第 low–high 段删掉的那一截 `[起, 止)`：连着一处接缝一起删，同前端 `changeList.ts` 的 `deletedSpan`（DELBLANK，作者 11-19「看这一章
    原来的样子」）。后面还有段：删到第 high+1 段开头；第 high 段是最后一段、前面还有段：从第 low−1 段末尾删起，章尾原来有的照留；整章删光：
    连着后面一个换行。~~只连着后面那一个换行一起删~~：段间空一行的章删中间一段留两个空行、删第一段章首留空行、删最后一段章尾留空行。"""
    if high < len(ranges):
        return ranges[low - 1][0], ranges[high][0]
    if low > 1:
        return ranges[low - 2][1], ranges[high - 1][1]
    end = ranges[high - 1][1]
    return ranges[low - 1][0], end + 1 if current[end:end + 1] == "\n" else end


def _head_fits(paragraph: str, head: Any) -> bool:
    return isinstance(head, str) and head != "" and paragraph[:len(head)] == head


def _head_words(paragraph: str, number: int, head: Any) -> str:
    if not isinstance(head, str) or head == "":
        return f"这一条没带第 {number} 段的开头（head），核不了，没叠上"
    return f"第 {number} 段现在开头是『{paragraph[:len(head)]}』，和这一条记下时的『{head}』对不上（原文改过了），没叠上"


def _moved_origins(origins: ParagraphOrigins, before: str, after: str, form: str, low: int, high: int) -> ParagraphOrigins | None:
    """按段号叠完一条以后，这一章每一段在原书里的位置（`ParagraphOrigins`）。前后没动的那几段对不上原样（不该出现）就回 `None`：换算不出来。"""
    old, new = _addressable_paragraphs(before), _addressable_paragraphs(after)
    begin, stop = (low, low) if form == "after" else (low - 1, high)
    added = len(new) - (len(old) - (stop - begin))
    if added < 0 or new[:begin] != old[:begin] or new[begin + added:] != old[stop:] or len(origins) != len(old):
        return None
    if stop > begin:
        spot = (origins[begin][0], origins[stop - 1][1])
    else:
        left = origins[begin - 1][1] if begin >= 1 else 0
        right = origins[begin][0] if begin < len(origins) else left - left % 2 + 2
        spot = (left + 1 - left % 2, right - 1 + right % 2)
    return [*origins[:begin], *([spot] * added), *origins[stop:]]


def book_lock_target(
    book_text: str, origins: Mapping[str, ParagraphOrigins | None], target: Mapping[str, Any],
) -> tuple[Mapping[str, Any], bool]:
    """说段号的正文提议记进清单之前量锁用的那一份 target：段号是叠完那一份的（AI 在 read_chapter 里看到的），锁按原书量，所以换算回原书的段
    （`origins` 是 `_merged_work_and_origins` 交回的那张表，`book_text` 是这一章在书里的正文）。交回 `(量锁的 target, 换算不出来)`：

    - 这一章没叠过正文（不在表里）、或者 target 不是说段号的 → 原样交回；
    - 换算得出 → `{chapter_id, replace_from, replace_to}`：碰到的原书那几段（插在两段之间的前后两段都算碰到，同 `locks._text_spans`）；
    - 这一章叠过老写法的提议（抄原文当锚点），换算不出来 → `(target, True)`：`locks.check_proposal` 按碰到这一章每一拍锁着的节拍算。"""
    chapter_id = target.get("chapter_id")
    forms = _paragraph_forms(target)
    if chapter_id not in origins or len(forms) != 1:
        return target, False
    chapter_origins = origins[str(chapter_id)]
    if chapter_origins is None:
        return target, True
    form, low, high = forms[0]
    if form == "after":
        touched = [chapter_origins[number - 1] for number in (low, low + 1) if 1 <= number <= len(chapter_origins)]
    else:
        touched = chapter_origins[low - 1:high]
    if not touched:
        return {"chapter_id": chapter_id, "after_paragraph": 0}, False
    count = len(_paragraph_ranges(book_text))
    first, last = max(1, min(one[0] for one in touched) // 2), min(count, (max(one[1] for one in touched) + 1) // 2)
    if first > last:
        return {"chapter_id": chapter_id, "after_paragraph": 0}, False
    return {"chapter_id": chapter_id, "replace_from": first, "replace_to": last}, False


def _chapter_origins(origins: Mapping[str, ParagraphOrigins | None], chapter_id: str, book_text: str) -> ParagraphOrigins | None:
    """这一章每一段在原书里的位置：叠过正文的照 `_merged_work_and_origins` 那张表（换算不出来是 `None`），没叠过的就是原书自己那几段。"""
    if chapter_id in origins:
        return origins[chapter_id]
    return [(2 * number, 2 * number) for number in range(1, len(_paragraph_ranges(book_text)) + 1)]


def _book_span(origins: ParagraphOrigins, target: Mapping[str, Any]) -> tuple[int, int] | None:
    """说段号的正文提议碰到原书的哪里，按两倍记（同 `ParagraphOrigins`）：插进去的是那条缝（插在原书第 g、g+1 段之间是 `2g+1`，算法同
    `_moved_origins` 叠完的那一格），换掉 / 删掉的是那几段在原书里的位置。`origins` 是这一条记下（或要记）那一刻 AI 看到的那一份的。
    不是说段号的（老写法抄原文当锚点）、段号越界：`None`。"""
    forms = _paragraph_forms(target)
    if len(forms) != 1:
        return None
    form, low, high = forms[0]
    if form == "after":
        if not 0 <= low <= len(origins):
            return None
        left = origins[low - 1][1] if low >= 1 else 0
        right = origins[low][0] if low < len(origins) else left - left % 2 + 2
        return left + 1 - left % 2, right - 1 + right % 2
    touched = origins[low - 1:high] if 1 <= low <= high <= len(origins) else []
    return (min(one[0] for one in touched), max(one[1] for one in touched)) if touched else None


class VersionView(NamedTuple):
    """同一家的一版正文提议记下那一刻 AI 看到的那一章：正文，和每一段在原书里的位置（换算不出来是 `None`）。"""
    text: str
    origins: ParagraphOrigins | None


def family_text_views(
    work: Mapping[str, Any], package: str, thread_id: str, family: Sequence[Mapping[str, Any]],
) -> dict[str, VersionView]:
    """同一家（`change_set.family_items`，按第几版排）每一版说段号的正文提议记下那一刻 AI 看到的那一章，按 id；还原不出来的、已采纳的不在里面。

    10-29 起（单子 order-be-version-book-coords）同一家的新一版记下时就对回了「不叠这一家」的那一份（`family_free_target`）：先试它——
    叠着排在它前面、还待处理的那几条，同一家的不叠（`until_item_id` + `without`，定下来了的照记在它后面的第一条待处理的切，
    `change_set.first_pending_after`）。对不上的是那以前记下的旧数据：后出的一版常常是对着叠上去的前一版写的（叠加同一家只叠最新那一版），
    再试叠着同一家的那一份，还对不上就从近到远试同一家前几版落上去以后的样子（前一版后来被拒了，照现在的待处理清单还原就没有它了），挑对得上的
    那一份。都对不上（原文后来改过了）就不在回包里。已采纳的已经在书里，再叠一遍会叠两次，不还原。"""
    views: dict[str, VersionView] = {}
    landed: list[tuple[str, VersionView]] = []
    members = {str(one["id"]) for one in family}
    for item in family:
        target = item["target"]
        forms = _paragraph_forms(target)
        if not str(item["kind"]).startswith("text.") or len(forms) != 1 or item["status"] == "adopted":
            continue
        chapter_id = str(target.get("chapter_id"))
        book = next((one for one in _items(work, "chapters") if one.get("id") == chapter_id), None)
        if book is None:
            continue
        until = str(item["id"]) if item["status"] == "pending" else first_pending_after(package, thread_id, str(item["id"]))
        tried: list[VersionView] = []
        for without in (members, ()):
            merged, _, origins = _merged_work_and_origins(work, package, thread_id, until_item_id=until, without=without)
            seen = next((one for one in _items(merged, "chapters") if one.get("id") == chapter_id), None)
            tried.append(VersionView(str((seen or {}).get("text", "")), _chapter_origins(origins, chapter_id, str(book.get("text", "")))))
        form, low, high = forms[0]
        for view in [*tried, *(view for chapter, view in reversed(landed) if chapter == chapter_id)]:
            after, _ = _land_paragraphs(view.text, form, low, high, target.get("head"), str(item["payload"].get("text", "")))
            if after is not None:
                views[str(item["id"])] = view
                moved = None if view.origins is None else _moved_origins(view.origins, view.text, after, form, low, high)
                landed.append((chapter_id, VersionView(after, moved)))
                break
    return views


FAMILY_FREE_NOTE = "；这是同一处的新版本，记下时位置对回了书里原来那几段（read_chapter 里照旧叠着最新那一版）"
"""同一家的新一版换算过位置时，记成了那一句后面接的这一句（单子 order-be-version-book-coords）。"""


def family_free_target(
    work: Mapping[str, Any], package: str, thread_id: str, current_text: str, kind: str, target: Mapping[str, Any],
) -> tuple[str, dict[str, Any], dict[str, ParagraphOrigins | None]] | None:
    """同一家的新一版（作者点「继续抽卡」的那一轮、或者 AI 给了 `version_of`，`change_set.joining_family`）记下之前，把 AI 给的段号、`head`
    换算到「不叠这一家」的那一份上（书 + 别家待定提议；单子 order-be-version-book-coords，CONTROL 10-29 定）。

    为什么：read_chapter 叠着这一家最新的那一版，AI 照它给段号——换段那一类换掉的是前一版换进去的那一段、`head` 是前一版的开头。照原样记，
    作者挑这一版时书里那一处还是原文，落不进去（叠加那一侧当 drifted 跳过，前端采纳那一道是「原文已变」）。换算以后同一家每一版都是「把书里
    原来那几段换成 X」，互相并列，挑哪一版都落得进；read_chapter 照旧叠最新那一版（这里只改记下的那一份）。

    怎么算：`current_text` 是 AI 看到的那一章（叠着这一家），和不叠这一家的那一份逐段比，掐掉头尾一样的段，中间那一块就是这一家叠进去的
    （一家只叠最新那一版，就这一块）。那一块外面的段号照挪；落在那一块里面的，换掉 / 删掉的对回原来那一块的头和尾，插进去的插在原来那一块
    后面。这一家原来是插进去的（不叠它时那一块是空的）、新一版换掉的又只是它插进去的那几段：书里就是插在那里，记成插入（kind 跟着换成
    `text.insert`）；删的只是它插进去的那几段，书里没有可删的，不换算。`head` 取那一份上那一段的开头。

    交回（kind，换算过的 target，那一份的 `ParagraphOrigins` 表——量锁、核同一处用它），不用换算（不是哪一家的新一版、这一章不叠这一家时
    一样、不是说段号的老写法）是 `None`，照原样记。"""
    parent = joining_family()
    forms = _paragraph_forms(target)
    if parent is None or len(forms) != 1:
        return None
    family = family_items(package, thread_id, parent)
    if not family:
        return None
    chapter_id = str(target.get("chapter_id"))
    merged, _, origins = _merged_work_and_origins(work, package, thread_id, without={str(one["id"]) for one in family})
    free_chapter = next((one for one in _items(merged, "chapters") if one.get("id") == chapter_id), None)
    cur, free = _addressable_paragraphs(current_text), _addressable_paragraphs(str((free_chapter or {}).get("text", "")))
    if cur == free:
        return None
    same = min(len(cur), len(free))
    prefix = next((at for at in range(same) if cur[at] != free[at]), same)
    suffix = next((at for at in range(same - prefix) if cur[-1 - at] != free[-1 - at]), same - prefix)
    cur_end, free_end = len(cur) - suffix, len(free) - suffix
    form, low, high = forms[0]

    def opening(number: int) -> str:
        return free[number - 1][:TEXT_PROPOSAL_HEAD_LENGTH] if number else ""

    if form == "after":
        after = low if low <= prefix else max(low - cur_end, 0) + free_end
        moved: dict[str, Any] = {"after_paragraph": after, "head": opening(after)}
        kind = "text.insert"
    else:
        start = low if low <= prefix else (low - cur_end + free_end if low > cur_end else prefix + 1)
        end = high if high <= prefix else (high - cur_end + free_end if high > cur_end else free_end)
        if start > end and form == "delete":
            return None
        if start > end:
            moved, kind = {"after_paragraph": prefix, "head": opening(prefix)}, "text.insert"
        else:
            keys = ("replace_from", "replace_to") if form == "replace" else ("delete_from", "delete_to")
            # 原文那一格跟着 `head` 换到同一份上（`PARAGRAPH_TEXTS`）：记的是书里原来那几段，挑哪一版都拿它比。
            moved = {keys[0]: start, keys[1]: end, "head": opening(start), PARAGRAPH_TEXTS: free[start - 1:end]}
    return kind, {"chapter_id": target.get("chapter_id"), "anchor": target.get("anchor", ""), **moved}, origins


VERSION_OF_OTHER_SPOT = (
    "version_of 指的那一家动的不是这一章的这几段，没记：同一处的新版本要动同一个位置。read_chapter 里叠着的是这一家最新的那一版，新版本和它并列——"
    "那一版是插进去的，就插在同一个地方；那一版是换掉几段的，就换掉叠着的那几段。各版原来动的是哪几段，用 read_proposal_versions 看。"
)


def version_spot_refusal(
    work: Mapping[str, Any], package: str, thread_id: str, version_of: str, kind: str, target: Mapping[str, Any],
    origins: Mapping[str, ParagraphOrigins | None],
) -> str | None:
    """AI 给了 `version_of` 的正文提议（单子 order-be-ai-sees-versions）和那一家是不是同一处：不是回那一句（`VERSION_OF_OTHER_SPOT`），是 `None`。

    段号是各自记下那一刻 AI 看到的那一份给的（叠着那时候还没采纳的提议，同一家只叠最新那一版），直接比段号，中间叠进来别的一段就对不上了：
    换算回原书再比（`_book_span`；那几版记下那一刻的样子见 `family_text_views`），碰到的原书位置和这一家同一种改动的其中一版重叠就算同一处。
    这一家一版都还原不出来、要记的这一条换算不出来（老写法抄原文、这一章叠过老写法的提议）的，这里不拦，只核同一章；不在这条对话里、kind
    不一样、章不一样的也不在这里说——`change_set._derived_for` 记之前一样一样核、回那几句。`origins` 是要记的这一条看到的那一份的。"""
    family = family_items(package, thread_id, version_of)
    chapter_id = str(target.get("chapter_id"))
    if family is None:
        return None
    chapter = next((one for one in _items(work, "chapters") if one.get("id") == chapter_id), None)
    current = _chapter_origins(origins, chapter_id, str((chapter or {}).get("text", "")))
    span = None if current is None else _book_span(current, target)
    if span is None:
        return None
    views = family_text_views(work, package, thread_id, family)
    spans = [
        member_span for member in family
        if member["kind"] == kind and member["target"].get("chapter_id") == chapter_id
        and (view := views.get(str(member["id"]))) is not None and view.origins is not None
        and (member_span := _book_span(view.origins, member["target"])) is not None
    ]
    if not spans or any(low <= span[1] and span[0] <= high for low, high in spans):
        return None
    return VERSION_OF_OTHER_SPOT


VERSION_PARAGRAPH_CLIP = 160
"""`read_proposal_versions` 里正文那几版「改动前后那几段」每一段最多给多少字（全文在 `new_text` 里，这里只要看得出改的是哪几段、改成什么样）。"""
VERSION_PARAGRAPH_LIMIT = 8
"""「改动前后那几段」一边最多列几段，多的说一句还有几段。"""


def _version_lines(paragraphs: Sequence[str], first: int) -> list[str]:
    lines = [mark_paragraph(first + at, _clip_head(one, VERSION_PARAGRAPH_CLIP)) for at, one in enumerate(paragraphs[:VERSION_PARAGRAPH_LIMIT])]
    if len(paragraphs) > VERSION_PARAGRAPH_LIMIT:
        lines.append(f"（后面还有 {len(paragraphs) - VERSION_PARAGRAPH_LIMIT} 段没列）")
    return lines


VERSION_STALE_NOTE = "这一版记下以后书里那一处改过了，对不上书里现在哪几段；内容见 new_text"
VERSION_UNMAPPED_NOTE = "这一章叠过抄原文写法的提议，换算不出这一版动的是书里哪几段；内容见 new_text"


def version_text_changes(work: Mapping[str, Any], item: Mapping[str, Any], view: VersionView | None) -> dict[str, Any]:
    """一版正文提议和书里比改了什么（`read_proposal_versions`）：交回 `{where, before, after}`——书里那几段、这一版单独落到书里以后那几段，
    行首标书里的段号（`[N] `，写法同 read_chapter）；插进去的连前后各一段一起给，看得出插在哪。

    段号是这一版记下那一刻 AI 看到的那一份给的（`view`，`family_text_views` 还原的）——同一家后出的一版常常是对着叠上去的前一版写的（换掉的是
    前一版换进去的字），照那一份比，「改动前」就成了前一版的字。所以换算回原书的段（`_book_span`）再比：碰到的只是别的待定提议插进来的段（书里
    还没有）就当插在那条缝里。书里没了这一章、还原不出来（原文后来改过了）、换算不出来（这一章叠过老写法的提议）：`{note}` 说为什么。老写法
    （抄原文当锚点，锚点本来就是书里的字）：`before` 是那段原文，`after` 是新写的。"""
    target, payload = item["target"], item["payload"]
    chapter_id = str(target.get("chapter_id"))
    book = next((one for one in _items(work, "chapters") if one.get("id") == chapter_id), None)
    if book is None:
        return {"note": "这一章已经不在书里了"}
    book_text, proposed = str(book.get("text", "")), str(payload.get("text", ""))
    forms = _paragraph_forms(target)
    if len(forms) != 1:
        anchor = str(target.get("anchor") or "")
        if not anchor:
            return {"note": "这一条的位置写法认不出来"}
        return {"where": f"换掉原文「{_clip_head(anchor, TEXT_PROPOSAL_HEAD_LENGTH)}」",
                "before": [_clip_head(anchor, VERSION_PARAGRAPH_CLIP)], "after": [_clip_head(proposed, VERSION_PARAGRAPH_CLIP)]}
    form = forms[0][0]
    if view is None:
        return {"note": VERSION_STALE_NOTE}
    span = None if view.origins is None else _book_span(view.origins, target)
    if span is None:
        return {"note": VERSION_UNMAPPED_NOTE}
    first, last = (span[0] + 1) // 2, span[1] // 2
    old = _addressable_paragraphs(book_text)
    if form == "delete" and first > last:
        return {"note": "这一版删的是这条对话里别的待定提议插进来的段，书里还没有"}
    if form == "after" or first > last:
        # 插进去的、或者换掉的只是别的待定提议插进来的段（书里还没有）：书里就是插在那条缝里（原书第 gap 段后面）。
        gap = span[0] // 2
        landed_book, _ = _land_paragraphs(book_text, "after", gap, gap, old[gap - 1][:TEXT_PROPOSAL_HEAD_LENGTH] if gap else "", proposed)
        new = _addressable_paragraphs(landed_book or book_text)
        added, start = len(new) - len(old), max(gap, 1)
        before, after = old[start - 1:gap + 1], new[start - 1:gap + 1 + added]
        where = f"插在书里第 {gap} 段后面" if gap else "插在这一章最前面"
    else:
        landed_book, _ = _land_paragraphs(book_text, form, first, last, old[first - 1][:TEXT_PROPOSAL_HEAD_LENGTH], proposed)
        new = _addressable_paragraphs(landed_book or book_text)
        added, start = len(new) - (len(old) - (last - first + 1)), first
        before, after = old[first - 1:last], new[first - 1:first - 1 + added]
        where = f"{'删掉' if form == 'delete' else '换掉'}书里{_paragraph_words(first, last)}"
    return {"where": where, "before": _version_lines(before, start), "after": _version_lines(after, start)}


def paragraph_drift(work: Mapping[str, Any], package: str, thread_id: str, item: Mapping[str, Any]) -> bool | None:
    """记了原文那一格（`PARAGRAPH_TEXTS`）的「替换 / 删除第 N–M 段」，此刻采纳的话那几段还是不是记下时那几段：变了 `True`（作者在提议之后改过），
    一字不差 `False`，判不了 `None`（没那一格的老条目、插入、锚点、这一章没了、换算不出来、排在它前面同一章还有叠不上的待定提议）。

    坐标同它记下那一刻：叠着这条对话里排在它前面的待定提议（`until_item_id`；同一处几个候选的不叠，同一家新一版本来就记在不叠这一家的那一份上）
    ——按先后采纳时它落在那一份上。全自动替身的待处理清单用它（`auto_step.pending_proposals`，作者 11-03 定 D-1）。"""
    raw = item.get("target")
    target: Mapping[str, Any] = raw if isinstance(raw, Mapping) else {}
    texts = target.get(PARAGRAPH_TEXTS)
    forms = _paragraph_forms(target)
    if item.get("kind") != "text.replace" or not isinstance(texts, list) or len(forms) != 1 or forms[0][0] == "after":
        return None
    chapter_id = target.get("chapter_id")
    merged, view, origins = _merged_work_and_origins(work, package, thread_id, until_item_id=str(item.get("id")))
    if chapter_id in origins and origins[chapter_id] is None:
        return None
    pending = list_pending_thread_items(package, thread_id)
    cut = next((at for at, one in enumerate(pending) if one["id"] == item.get("id")), len(pending))
    earlier = {str(one["id"]) for one in pending[:cut]
               if str(one["kind"]).startswith("text.") and one["target"].get("chapter_id") == chapter_id}
    if any(str(one["item_id"]) in earlier for one in view["skipped"]):
        return None
    chapter = next((one for one in _items(merged, "chapters") if one.get("id") == chapter_id), None)
    if chapter is None:
        return None
    _, first, last = forms[0]
    return _addressable_paragraphs(str(chapter.get("text", "")))[first - 1:last] != list(texts)


def thread_item_lock_message(work: Mapping[str, Any], package: str, thread_id: str, item: Mapping[str, Any]) -> str | None:
    """清单上已经记下的一条（AI 采纳 / 拒绝它时、自动模式列待处理那一张表）：它动到的东西现在锁着吗。`work` 是现读的书。

    说段号的正文提议，段号是记下那一刻 AI 看到的那一份（叠着这条对话里排在它前面的待定提议）：换算回书里的段再量（`book_lock_target`），
    换算不出来照 `locks.unmapped_text_lock_message`（单子 order-be-chained-paragraph-ui 第 3 条）。别的同 `locks.item_lock_message`。"""
    raw_target, raw_payload = item.get("target"), item.get("payload")
    target: Mapping[str, Any] = raw_target if isinstance(raw_target, Mapping) else {}
    kind = str(item.get("kind"))
    if not work.get("locks") or kind not in {"text.insert", "text.replace"} or len(_paragraph_forms(target)) != 1:
        return item_lock_message(work, item)
    _, _, origins = _merged_work_and_origins(work, package, thread_id, until_item_id=str(item.get("id")))
    chapter = next((one for one in _items(work, "chapters") if one.get("id") == target.get("chapter_id")), None)
    lock_target, unmapped = book_lock_target(str((chapter or {}).get("text", "")), origins, target)
    if unmapped:
        return unmapped_text_lock_message(work, str(target.get("chapter_id")))
    return proposal_lock_message(work, kind, lock_target, raw_payload if isinstance(raw_payload, Mapping) else {})


def _land_paragraph_item(current: str, form: tuple[str, int, int], target: Mapping[str, Any],
                         payload: Mapping[str, Any]) -> tuple[str | TransformSkip, str | None]:
    proposed = payload.get("text")
    if not isinstance(proposed, str):
        return TransformSkip("unrecognised"), "这一条的 text 不是文本，形状不认识"
    landed, why = _land_paragraphs(current, *form, target.get("head"), proposed)
    return (TransformSkip("drifted"), why) if landed is None else (landed, None)


def _merged_work(
    work: Mapping[str, Any], package: str | None, thread_id: str | None,
) -> tuple[dict[str, Any], dict[str, Any]]:
    result, view, _ = _merged_work_and_origins(work, package, thread_id)
    return result, view


def _merged_work_and_origins(
    work: Mapping[str, Any], package: str | None, thread_id: str | None, *, until_item_id: str | None = None,
    without: Collection[str] = (),
) -> tuple[dict[str, Any], dict[str, Any], dict[str, ParagraphOrigins | None]]:
    """叠上这条对话里待定的提议（同一处有几个候选的不叠）。另交回叠过正文的那几章每一段在原书里的位置（`ParagraphOrigins`；没叠过的章不在表里，
    叠过老写法的提议、换算不出来的是 `None`），给 `book_lock_target` 用。

    `until_item_id`：只叠清单上排在这一条前面的（不含它自己）——这一条记下那一刻 AI 看到的样子，它的段号就是对着这一份给的。
    `without`：这几条不叠（先按 `until_item_id` 切，再拿掉）——同一家的新一版记下时要对着「不叠这一家」的那一份（`family_free_target`）。"""
    result = copy.deepcopy(dict(work))
    view: dict[str, Any] = {"merged": False, "applied": [], "skipped": []}
    origins: dict[str, ParagraphOrigins | None] = {}
    if package is None or thread_id is None:
        return result, view, origins
    items = list_pending_thread_items(package, thread_id)
    scope = items
    if until_item_id is not None:
        cut = next((at for at, item in enumerate(items) if item["id"] == until_item_id), len(items))
        scope = items[:cut]
    if without:
        items = [item for item in items if item["id"] not in without]
        scope = [item for item in scope if item["id"] not in without]
    # 同一家几版（继续抽卡出来的，作者 10-28 起几版并行、不再自动拒前一版）只叠最新那一版待处理的：全叠就是同一处插两遍、换两遍。
    # 给了 `until_item_id` 时只在排在它前面的那几条里挑——那一刻 AI 看到的就是那一版。
    newest: dict[str, dict[str, Any]] = {}
    for item in scope:
        root = str(item["versionRootId"])
        if root not in newest or int(item["versionNumber"]) > int(newest[root]["versionNumber"]):
            newest[root] = item
    # 同一处有几个候选的不叠（没法替作者选）。同一家几版算一个候选：组里按「几家」数，不按几条。
    groups: dict[str, set[str]] = {}
    for item in items:
        groups.setdefault(str(item["variantGroup"]), set()).add(str(item["versionRootId"]))
    scoped = {item["id"] for item in scope}
    usable = [item for item in scope
              if newest[str(item["versionRootId"])] is item and len(groups[str(item["variantGroup"])]) == 1]
    for item in items:
        group = groups[str(item["variantGroup"])]
        if len(group) > 1:
            view["skipped"].append({"item_id": item["id"], "position": item["position"],
                                    "kind": item["kind"], "reason": "variants",
                                    "detail": f"这一处有 {len(group)} 个候选，没法替作者选"})
        elif item["id"] in scoped and newest[str(item["versionRootId"])]["id"] != item["id"]:
            latest = newest[str(item["versionRootId"])]
            view["skipped"].append({"item_id": item["id"], "position": item["position"],
                                    "kind": item["kind"], "reason": "older_version",
                                    "detail": f"这是同一处的版本 {item['versionNumber']}，叠的是最新那一版（版本 {latest['versionNumber']}），作者会挑一版"})
    for item in usable:
        target = item["target"]
        current: str | None = None
        outcome: str | TransformSkip | None = None
        skip_detail: str | None = None
        kind = item["kind"]
        supported = {"text.replace", "text.insert", "plan.node.body", "card.add", "card.description", "card.fields", "card.field_values", "time.point.add", "time.point.move", "time.point.rename", "time.point.remove", "card.existence", "story_line.add", "story_line.settings", "plan.node.add", "plan.node.remove", "plan.node.move", "plan.node.fields", "relation.add", "relation.remove", "card.remove", *TEXT_REF_KINDS}
        if kind not in supported:
            outcome = TransformSkip("unrecognised")
            skip_detail = f"这条提议的 kind（{kind}）我不认识"
        elif kind.startswith("text."):
            chapter = next((c for c in result.get("chapters", []) if c.get("id") == target.get("chapter_id")), None)
            if chapter is not None:
                current = str(chapter.get("text", ""))
            else:
                skip_detail = f"这一条要改的章节（{target.get('chapter_id')}）在当前作品里找不到"
        elif kind == "plan.node.body":
            node = next((n for n in result.get("nodes", []) if n.get("id") == target.get("id", target.get("node_id"))), None)
            if node is not None:
                current = str(node.get("body", ""))
            else:
                skip_detail = f"这一条要改的计划节点（{target.get('id', target.get('node_id'))}）在当前作品里找不到"
        elif kind == "card.add":
            card = None
            current = ""
        elif kind == "card.description":
            card_id = target.get("id")
            concept = next((c for c in result.get("concepts", []) if c.get("id") == card_id), None)
            relation = next((c for c in result.get("relations", []) if c.get("id") == card_id), None)
            if concept is not None and relation is not None:
                outcome = TransformSkip("ambiguous")
                skip_detail = "这个 id 在概念卡和关系卡里都存在，不敢替你选"
                card = None
            elif concept is None and relation is None:
                outcome = TransformSkip("missing")
                skip_detail = "已知的卡片里查不到这个 id"
                card = None
            else:
                actual_kind = "concept" if concept is not None else "relation"
                if target.get("kind") != actual_kind:
                    outcome = TransformSkip("unrecognised")
                    label = "概念卡" if actual_kind == "concept" else "关系卡"
                    skip_detail = f"target.kind 与 id 不一致：{card_id} 是{label}，但你传的是 {target.get('kind')}"
                    card = None
                else:
                    card = concept if concept is not None else relation
                    assert card is not None
                    current = str(card.get("description", ""))
        if kind in supported and kind in {"card.add", "card.fields", "card.field_values", "time.point.add", "time.point.move", "time.point.rename", "time.point.remove", "card.existence", "story_line.add", "story_line.settings", "plan.node.add", "plan.node.remove", "plan.node.move", "plan.node.fields", "relation.add", "relation.remove", "card.remove", *TEXT_REF_KINDS}:
            structural = _merge_structural_into_work(result, item)
            if isinstance(structural, TransformSkip):
                outcome = structural
            else:
                result = structural
                outcome = "__structural_applied__"
        forms = _paragraph_forms(target) if kind in {"text.insert", "text.replace"} else []
        if kind in supported and outcome is None:
            if current is None:
                outcome = TransformSkip("missing")
            elif len(forms) == 1:
                # 说段号的那一路排在前面（同前端 `assessText`）；认不得的（老写法、几种段号写法一起来）照旧交给 `transform`。
                outcome, skip_detail = _land_paragraph_item(current, forms[0], target, item["payload"])
            else:
                outcome = transform(kind, target, item["payload"], current)
        if isinstance(outcome, TransformSkip):
            view["skipped"].append({"item_id": item["id"], "position": item["position"],
                                    "kind": kind, "reason": outcome.reason,
                                    "detail": skip_detail or _skip_detail(kind, outcome.reason, target, item["payload"], current)})
            continue
        if outcome == "__structural_applied__":
            view["applied"].append({"item_id": item["id"], "position": item["position"], "kind": kind, "summary": f"已叠加第 {item['position'] + 1} 条提议"})
            continue
        if kind.startswith("text.") and chapter is not None:
            chapter_key = str(chapter.get("id"))
            before = origins.get(chapter_key, [(2 * number, 2 * number) for number in range(1, len(_paragraph_ranges(str(current))) + 1)])
            # 老写法（抄原文当锚点、追加在章末）改过的这一章，叠完的段号换算不回原书。
            origins[chapter_key] = None if before is None or len(forms) != 1 else _moved_origins(before, str(current), str(outcome), *forms[0])
            chapter["text"] = outcome
        elif kind == "plan.node.body" and node is not None:
            node["body"] = outcome
        elif kind == "card.description" and card is not None:
            card["description"] = outcome
        view["applied"].append({"item_id": item["id"], "position": item["position"],
                                "kind": kind, "summary": f"已叠加第 {item['position'] + 1} 条提议"})
    view["merged"] = bool(items)
    return result, view, origins


def _skip_detail(kind: str, reason: str, target: Mapping[str, Any],
                 payload: Mapping[str, Any], current: str | None) -> str:
    if kind.startswith("text."):
        if kind == "text.replace" and not isinstance(target.get("anchor"), str):
            return "这一条的 anchor 或 text 不是文本，形状不认识"
        if kind == "text.replace" and target.get("anchor") == "":
            return "这一条没说要改哪一句（anchor 是空的）"
        if kind == "text.replace" and not isinstance(payload.get("text"), str):
            return "这一条的 anchor 或 text 不是文本，形状不认识"
        if kind == "text.insert" and not isinstance(payload.get("text"), str):
            return "这一条的 text 或 chapter_id 不是文本，形状不认识"
        if reason == "ambiguous":
            return "这一句在当前内容里不止一处，不敢替你挑"
        if reason == "missing":
            return "要改的那一句，叠到这里的时候已经找不到了"
    if kind in {"plan.node.body", "card.description"} and reason == "unrecognised":
        return "这一条的 payload 里没有 description，形状不认识"
    if kind in {"story_line.add", "plan.node.add"} and reason == "missing":
        return "它挂的线、上级或排在它前面的那一个不在了（被拒绝、被替代、撤回，或者本来就采纳不了），这一条采纳不了"
    if kind == "time.point.add" and reason == "missing":
        return "它放进的分组或排在它前面的那一个不在了（被拒绝、被替代、撤回，或者本来就采纳不了），这一条采纳不了"
    return f"无法把这条提议叠到当前内容上：{reason}"


MAX_SEARCH_HITS = 100
MAX_CHAPTER_PARAGRAPHS = 100
# 关键词命中那一扇窗（命中那一段 + 前后各一段）合起来的字数上限；命中那一段本身不截（作者 10-26 定的第 0 步）。
SEARCH_WINDOW_CHARS = 600
# ~~`SEMANTIC_BLOCK_CHARS`（语义索引一块正文的字数上限）~~：第 2f 步删了嵌入模型（作者 10-26），块切法跟着删；关键词按段切（上面那一套）留着。


def search_text(
    work: Mapping[str, Any], keyword: str, now_time_id: str | None, chapter_ids: Sequence[str] | None = None,
    limit: int = MAX_SEARCH_HITS, package: str | None = None, thread_id: str | None = None,
) -> dict[str, Any]:
    """Find paragraphs that contain every whitespace-separated word of `keyword`, optionally limited to chapters.

    A paragraph is what `read_chapter` numbers (one newline); a hit is that paragraph and one
    neighbour on each side (`_search_window`). ~~Blank-line chunks~~: the author's books mostly
    have no blank line, so a chunk was a whole chapter and eight hits could be 40 000 characters.

    第 2c 步（作者 10-26 定删掉语义索引，关键词搜索换成全文检索）：~~每次在 Python 里逐段 `keyword in paragraph`~~，现在走
    `fulltext_index`（`derived/fulltext.sqlite3`，FTS5 trigram，搜之前按章哈希补）。
    - 空格（半角、全角都算）隔开几个词：同一段里都要有才算一条。
    - 有三个字以上的词：它们当短语 MATCH，按 bm25 排（越相关越前，同分按书序）；只有不到三个字的词：逐段比字面，按书序。
    - FTS5 / trigram 用不了：退回原来的逐段子串（`_substring_matches`），按书序，`mode` 说 `substring`、`fallback_reason` 说为什么。
    命中、段号、`read_from` / `read_to`、那一扇窗都和原来一样；`total` 是全部命中数，`hits` 是排在前面的 `limit` 条。
    """
    work, view = _merged_work(work, package, thread_id)
    terms = keyword.split()
    allowed = set(chapter_ids) if chapter_ids is not None else None
    selected_limit = max(0, limit)
    chapters = _items(work, "chapters")
    by_id = {str(chapter["id"]): chapter for chapter in chapters}
    order = {chapter_id: index for index, chapter_id in enumerate(by_id)}
    mode, fallback_reason = "fulltext", None
    matches: list[tuple[str, int, float | None]] = []
    if terms:
        try:
            found, _ = fulltext_index.search(package, [(chapter_id, str(chapter.get("text", ""))) for chapter_id, chapter in by_id.items()], terms)
            matches = [(match.chapter_id, match.paragraph_no, match.rank) for match in found]
        except fulltext_index.Unavailable as error:
            mode, fallback_reason = "substring", str(error)
            matches = _substring_matches(by_id, terms)
    if allowed is not None:
        matches = [match for match in matches if match[0] in allowed]
    relevance = mode == "fulltext" and any(len(term) >= fulltext_index.MIN_MATCH_CHARS for term in terms)
    if relevance:
        matches.sort(key=lambda match: (match[2] if match[2] is not None else 0.0, order[match[0]], match[1]))
    else:
        matches.sort(key=lambda match: (order[match[0]], match[1]))
    shape: dict[str, Any] = {"mode": mode, "order": "relevance" if relevance else "book", "terms": terms}
    if fallback_reason is not None:
        shape["fallback_reason"] = fallback_reason
    total = len(matches)
    hits: list[dict[str, Any]] = []
    split: dict[str, tuple[list[str], list[tuple[int, int]]]] = {}
    clock = StoryClock(work)
    for chapter_id, number, _ in matches[:selected_limit]:
        chapter = by_id[chapter_id]
        if chapter_id not in split:
            text = str(chapter.get("text", ""))
            split[chapter_id] = (_addressable_paragraphs(text), _paragraph_spans(text))
        paragraphs, spans = split[chapter_id]
        index = number - 1
        hits.append({
            "chapter_id": chapter_id,
            "chapter_title": chapter.get("title", ""),
            # 这一章的故事时间同此刻那一套推法（单子 order-be-no-spoilers）：~~只看章自己钉的、没钉就是「初始」~~。
            "time": _story_time_shape(work, clock.time_of(chapter_id)),
            "beat": _beat_for_span(chapter, spans[index]),
            "paragraph_no": number,
            "read_from": max(0, index - 1),
            "read_to": min(len(paragraphs), index + 2),
            **_search_window(paragraphs, index),
        })
    if total == 0:
        result = _not_found(f"正文关键词「{keyword}」", work, now_time_id,
                            ("chapters",), keyword)
        result.update(shape)
        result["view"] = view
        return result
    remaining = total - len(hits)
    return {**_now(work, now_time_id), "found": True, "keyword": keyword, **shape,
            "hits": hits, "total": total, "remaining": remaining,
            "truncated": remaining > 0, "view": view}


def _substring_matches(chapters: Mapping[str, Mapping[str, Any]], terms: Sequence[str]) -> list[tuple[str, int, float | None]]:
    """全文索引用不了时的退路：原来那一套，逐章逐段比字面，`terms` 每一个都在同一段里才算（书序，没有相关度）。"""
    matches: list[tuple[str, int, float | None]] = []
    for chapter_id, chapter in chapters.items():
        for index, paragraph in enumerate(_addressable_paragraphs(str(chapter.get("text", "")))):
            if all(term in paragraph for term in terms):
                matches.append((chapter_id, index + 1, None))
    return matches


def _search_window(paragraphs: Sequence[str], index: int) -> dict[str, str]:
    """命中那一段原样，前后各一段；三段合起来超过 SEARCH_WINDOW_CHARS 时截前后那两段，留靠近命中那一头，截掉的地方写「…」。

    前后没有那一段时是空串；有、但一个字都放不下时只剩「…」，好让模型知道 read_from / read_to 里还有它。
    """
    paragraph = paragraphs[index]
    before = paragraphs[index - 1] if index > 0 else ""
    after = paragraphs[index + 1] if index + 1 < len(paragraphs) else ""
    room = max(0, SEARCH_WINDOW_CHARS - len(paragraph))
    if len(before) + len(after) > room:
        if len(before) <= room // 2:
            after = _clip_head(after, room - len(before))
        elif len(after) <= room - room // 2:
            before = _clip_tail(before, room - len(after))
        else:
            before, after = _clip_tail(before, room // 2), _clip_head(after, room - room // 2)
    return {"before": before, "paragraph": paragraph, "after": after}


def _clip_tail(text: str, room: int) -> str:
    """留结尾（挨着下一段那头）。"""
    return text if len(text) <= room else "…" + text[len(text) - max(0, room - 1):]


def _clip_head(text: str, room: int) -> str:
    """留开头（挨着上一段那头）。"""
    return text if len(text) <= room else text[:max(0, room - 1)] + "…"


_PARAGRAPH_BREAK = re.compile(r"\n(?:[\t ]*\n)*")


def _paragraph_ranges(text: str) -> list[tuple[int, int]]:
    """每一段在 `text` 里的 [起, 止)（按码点）：一个换行一段，空行（含只有空格、制表符的行）算进分隔。同前端 `manuscriptParagraphRanges`
    （同一个正则、一样跳过空段），采纳正文提议按段号落点用的就是那一份；`_addressable_paragraphs`（read_chapter 的段号）建在这一份上。"""
    ranges: list[tuple[int, int]] = []
    start = 0
    for match in _PARAGRAPH_BREAK.finditer(text):
        if match.start() > start:
            ranges.append((start, match.start()))
        start = match.end()
    if start < len(text):
        ranges.append((start, len(text)))
    return ranges


def _addressable_paragraphs(text: str) -> list[str]:
    return [text[start:end] for start, end in _paragraph_ranges(text)]


# 交给模型的正文每一段行首的段号标记（作者 10-27「现在文章标注的段落数和实际上高亮的对不上」；单子 order-be-paragraph-markers）：AI 不用自己数第几段
# （真书上数错过 8–11 段）。写法是 `[N] `（方括号、阿拉伯数字、一个空格）；~~【N】~~ 不用：书里论坛帖那种写法满是【】。开场材料（前端
# `contextList.ts` 的 `numberedText`）、read_chapter、read_context_list、交给正文模型的前后文都用这一份；前后端对拍 `contracts/context-list-golden.json`
# 的 `markerCases`。标记不是正文：`head` 带着它先摘掉再比（`without_marker`），`new_text` / 正文模型写回来的哪一行以它开头就退回（`marked_lines`）。
PARAGRAPH_MARKER = re.compile(r"^\[(\d+)\] ")


def mark_paragraph(number: int, text: str) -> str:
    """一段正文前面标上它的段号（1 起，那一章里的真段号）。"""
    return f"[{number}] {text}"


def numbered_text(text: str, first: int = 1) -> str:
    """一截正文（一整章，或一章的结尾几段）每一段行首标上段号：`first` 是这一截第一段在那一章里的段号。分段同 `_paragraph_ranges`
    （一个换行一段，空行不算一段）；段与段之间的换行、空行原样留着。"""
    out: list[str] = []
    at = 0
    for index, (start, end) in enumerate(_paragraph_ranges(text)):
        out.append(text[at:start])
        out.append(mark_paragraph(first + index, text[start:end]))
        at = end
    out.append(text[at:])
    return "".join(out)


def without_marker(text: str) -> str:
    """开头带着段号标记（`[N] `）的摘掉（`head` 照 read_chapter 那一条原样抄时会带上）。"""
    return PARAGRAPH_MARKER.sub("", text, count=1)


def marked_lines(text: str) -> list[int]:
    """以段号标记开头的那几行（1 起的行号）：写回来的正文里不许有——那是给 AI 认位置的，不是正文。"""
    return [number for number, line in enumerate(text.split("\n"), start=1) if PARAGRAPH_MARKER.match(line.strip())]


# ~~`_paragraph_blocks`（语义索引的正文块，第 0 步加的约 400 字一块）~~：第 2f 步删了，只有语义索引用它。


def _paragraph_spans(text: str) -> list[tuple[int, int]]:
    """UTF-16 [start, end) of each paragraph, numbered the way `read_chapter` shows them."""
    spans: list[tuple[int, int]] = []
    offset = 0
    for piece in re.split(r"(\n(?:[\t ]*\n)*)", text):
        size = utf16_len(piece)
        if piece and not piece.startswith("\n"):
            spans.append((offset, offset + size))
        offset += size
    return spans


def _paragraph_runs(numbers: list[int]) -> str:
    """[2, 3, 5] → 「第 2–3 段、第 5 段」。"""
    runs: list[list[int]] = []
    for number in numbers:
        if runs and number == runs[-1][-1] + 1:
            runs[-1].append(number)
        else:
            runs.append([number])
    return "、".join(f"第 {run[0]} 段" if len(run) == 1 else f"第 {run[0]}–{run[-1]} 段" for run in runs)


BeatSpan = tuple[str, Mapping[str, Any] | None]


def _beat_owners(text: str, beats: Sequence[BeatSpan]) -> list[tuple[str, ...]]:
    """Titles of the beats covering each paragraph, paragraph numbers as read_chapter shows them."""
    return [
        tuple(title for title, rng in beats if rng and rng["start"] < end and rng["end"] > start)
        for start, end in _paragraph_spans(text)
    ]


def _beat_gaps(owners: list[tuple[str, ...]], fresh: frozenset[int] = frozenset()) -> str | None:
    """节拍之间还空着、或者重叠的段落，一句人话；从章首到章尾铺满、互不重叠时是 None。`fresh` 那几段（还没采纳的提议写的）不算空着。"""
    parts: list[str] = []
    empty = [number for number, titles in enumerate(owners, start=1) if not titles and number not in fresh]
    if empty:
        parts.append(f"{_paragraph_runs(empty)}还空着，没有归进任何节拍")
    shared: dict[tuple[str, ...], list[int]] = {}
    for number, titles in enumerate(owners, start=1):
        if len(titles) > 1:
            shared.setdefault(titles, []).append(number)
    for titles, numbers in shared.items():
        parts.append(f"{_paragraph_runs(numbers)}同时在{''.join(f'「{title}」' for title in titles)}里")
    return "；".join(parts) + "。" if parts else None


def _beat_coverage(chapter: Mapping[str, Any]) -> str | None:
    """read_chapter 的 beat_coverage：已有节拍盖到哪几段、还空着哪几段。没有标了范围的节拍时是 None。"""
    beats = [(str(beat.get("title", "")), beat.get("range")) for beat in chapter.get("beats", [])]
    owners = _beat_owners(str(chapter.get("text", "")), beats)
    covered = [number for number, titles in enumerate(owners, start=1) if titles]
    if not covered:
        return None
    gaps = _beat_gaps(owners)
    return f"已有节拍盖到{_paragraph_runs(covered)}；{gaps}" if gaps else f"已有节拍盖到{_paragraph_runs(covered)}，没有空着的段落。"


BEATS_ON_BOOK_NOTE = "（beats 里的 range 是书里的位置，这条对话里还没采纳的提议没算进去。）"
UNMAPPED_BEATS_NOTE = ("这一章叠着还没采纳、抄原文当锚点改的提议，段落怎么挪的说不清：下面按书里的段号说（和上面 paragraphs 的段号对不上，"
                       "还没采纳的提议没算进去）。")


def _overlaid_beat_coverage(book_chapter: Mapping[str, Any], origins: ParagraphOrigins | None) -> str | None:
    """这一章叠着这条对话里还没采纳的正文提议时的 beat_coverage（单子 order-be-chained-paragraph-ui 第 3 条：不把错的段号当成对的给 AI 看）。

    节拍是书里的（range 是书里的位置）：拿它去量叠完的正文，插入点以后的段号全错位。新插进来的段归哪一拍，要等作者采纳时前端重排节拍才定
    （`manuscript.ts` 的 `remapBeatRangesAfterTextChange`），这里不猜。所以先按书量（`_beat_owners`），再换算：
    - 换算得出（`origins`）：书里的每一段照它在叠完这一份里的段号说（同 paragraphs），还没采纳的提议写的那几段单说一句；
    - 换算不出来（叠过老写法的提议）：照书里的段号说，写明对不上。"""
    beats = [(str(beat.get("title", "")), beat.get("range")) for beat in book_chapter.get("beats", [])]
    owners = _beat_owners(str(book_chapter.get("text", "")), beats)
    if not any(owners):
        return None
    if origins is None:
        covered = [number for number, titles in enumerate(owners, start=1) if titles]
        gaps = _beat_gaps(owners)
        body = f"已有节拍盖到{_paragraph_runs(covered)}；{gaps}" if gaps else f"已有节拍盖到{_paragraph_runs(covered)}，没有空着的段落。"
        return f"{UNMAPPED_BEATS_NOTE}{body}{BEATS_ON_BOOK_NOTE}"
    # 原书第 i 段是 `(2i, 2i)`；别的（插进来的、换进来的）是还没采纳的提议写的。
    merged: list[tuple[str, ...] | None] = [
        owners[low // 2 - 1] if low == high and low % 2 == 0 and 1 <= low // 2 <= len(owners) else None for low, high in origins
    ]
    covered = [number for number, titles in enumerate(merged, start=1) if titles]
    fresh = [number for number, titles in enumerate(merged, start=1) if titles is None]
    parts = [f"已有节拍盖到{_paragraph_runs(covered)}" if covered else "书里节拍盖到的那几段都被这条对话里还没采纳的提议换掉了"]
    gaps = _beat_gaps([titles or () for titles in merged], frozenset(fresh))
    if gaps:
        parts.append(gaps.removesuffix("。"))
    if fresh:
        parts.append(f"{_paragraph_runs(fresh)}是这条对话里还没采纳的提议写的，归进哪一个节拍要等作者采纳时才定")
    return "；".join(parts) + "。" + BEATS_ON_BOOK_NOTE


def _round_beats(package: str, round_id: str, chapter: Mapping[str, Any]) -> list[BeatSpan]:
    """这一章已有的节拍，叠上本轮清单里对它提的新增、改范围、删除。"""
    beats: dict[str, BeatSpan] = {
        str(beat["id"]): (str(beat.get("title", "")), beat.get("range")) for beat in chapter.get("beats", [])
    }
    for item in list_items(package, round_id, status="pending"):
        payload = item["payload"]
        beat_id = str(payload.get("beatId"))
        rng = None if payload.get("rangeStart") is None else {"start": payload["rangeStart"], "end": payload["rangeEnd"]}
        if item["kind"] == "beat.add" and payload.get("chapterId") == chapter["id"]:
            beats[beat_id] = (str(payload.get("title", "")), rng)
        elif item["kind"] == "beat.range" and beat_id in beats:
            beats[beat_id] = (beats[beat_id][0], rng)
        elif item["kind"] == "beat.remove":
            beats.pop(beat_id, None)
    return list(beats.values())


def _recorded_beat(item: Mapping[str, Any], package: str, round_id: str, chapter: Mapping[str, Any]) -> dict[str, Any]:
    """提了节拍范围之后的回话：这一章要是还有空着或重叠的段落，加一句提醒，让模型自己补。"""
    message = f"已记入清单第 {item['position'] + 1} 条"
    beats = _round_beats(package, round_id, chapter)
    # 一个标了范围的节拍都没有时不谈铺没铺满：那是还没开始划，不是划出了空隙。
    gaps = _beat_gaps(_beat_owners(str(chapter.get("text", "")), beats)) if any(rng for _, rng in beats) else None
    if gaps:
        message += f"。提醒：连同这一章已有的节拍和本轮已经提的，{gaps}"
    return {"message": message, "item": item}


def _beat_for_span(chapter: Mapping[str, Any], span: tuple[int, int]) -> dict[str, Any] | None:
    """盖住这一段（`_paragraph_spans` 给的 UTF-16 区间，和节拍的 range 同一套）的第一个节拍。

    ~~拿段落原文 `text.find` 找位置~~：按段切以后「「是。」」这样的短段一章里常有好几处，找到的总是第一处。
    """
    start, end = span
    for beat in chapter.get("beats", []):
        rng = beat.get("range")
        if rng and start < rng.get("end", 0) and end > rng.get("start", 0):
            return {"id": beat.get("id"), "title": beat.get("title", "")}
    return None


def _beat_shape(beat: Mapping[str, Any]) -> dict[str, Any]:
    return {"id": beat.get("id"), "title": beat.get("title", ""), "range": beat.get("range"),
            "color": beat.get("color"), "tail_following": beat.get("tailFollowing", beat.get("tail_following", False))}


def _bounded(values: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], int, int, bool]:
    total = len(values)
    selected = values[:CATALOG_LIMIT]
    return selected, total, len(selected), total > CATALOG_LIMIT


def _bounded_note(total: int, selected: int) -> str:
    if total > selected:
        return f"共 {total} 项，仅显示前 {CATALOG_LIMIT} 项，已截断"
    return f"共 {total} 项，全部列出"


def read_chapter(
    work: Mapping[str, Any], chapter_id: str, now_time_id: str | None,
    paragraph_range: tuple[int, int] | None = None, package: str | None = None, thread_id: str | None = None,
    seen: SeenParagraphs | None = None,
) -> dict[str, Any]:
    """Read a chapter by id, or by exact title when no id is available.

    `seen`：这一轮 AI 读到的那一份（`AgentDeps.seen`）：交回去的那几段记进去，记提议时拿它比现在的（作者 11-03 定 D-1）。"""
    book = work
    work, view, origins = _merged_work_and_origins(work, package, thread_id)
    chapters = _items(work, "chapters")
    chapter = next((item for item in chapters if item.get("id") == chapter_id), None)
    if chapter is None:
        matches = [item for item in chapters if item.get("title") == chapter_id]
        if len(matches) > 1:
            return _ambiguous(
                f"章节「{chapter_id}」",
                [{"id": item.get("id"), "title": item.get("title", "")} for item in matches],
                work, now_time_id, view,
            )
        chapter = matches[0] if matches else None
    if chapter is None:
        pending = pending_add(package, "chapter", chapter_id, by_title=True) if package is not None else None
        if pending is not None:
            return {**_now(work, now_time_id), "found": False, "message": pending_read_message(pending, "chapter"), "view": view}
        result = _not_found(f"章节「{chapter_id}」", work, now_time_id,
                            ("chapters",), chapter_id)
        result["view"] = view
        return result
    resolved_chapter_id = str(chapter.get("id"))
    referenced: dict[str, dict[str, Any]] = {}
    for node in _items(work, "nodes"):
        for ref in node.get("textRefs", node.get("text_refs", [])):
            for endpoint in (ref.get("from"), ref.get("to"), ref.get("from_"), ref.get("to_")):
                if isinstance(endpoint, Mapping) and endpoint.get("chapterId", endpoint.get("chapter_id")) == resolved_chapter_id:
                    referenced[str(node.get("id"))] = {"id": node.get("id"), "title": node.get("title", "")}
    referenced_list, referenced_total, _, _ = _bounded(list(referenced.values()))
    # Numbered the way propose_text_change addresses paragraphs, not by search chunks.
    paragraphs = _addressable_paragraphs(str(chapter.get("text", "")))
    if paragraph_range is None:
        truncated = len(paragraphs) > MAX_CHAPTER_PARAGRAPHS
        selected = paragraphs[:MAX_CHAPTER_PARAGRAPHS]
        range_value = None
    else:
        start, requested_end = paragraph_range
        if start < 0 or requested_end < start or start > len(paragraphs):
            actual = len(paragraphs)
            return {
                **_not_found(f"章节「{chapter_id}」的段落区间", work, now_time_id),
                "paragraphs_total": actual,
                "paragraphs_note": f"这一章实际有 {actual} 段，合法范围是 0..{actual}",
            }
        end = min(requested_end, len(paragraphs))
        selected = paragraphs[start:end]
        truncated = len(selected) > MAX_CHAPTER_PARAGRAPHS
        selected = selected[:MAX_CHAPTER_PARAGRAPHS]
        range_value = {"start": start, "end": start + len(selected)}
    if seen is not None:
        first = (range_value or {"start": 0})["start"]
        seen.read(resolved_chapter_id, paragraphs, first, first + len(selected))
    # 锁定（作者 10-21）：章、节拍锁着的带上「定版，只读」；没锁的一个字不加。
    locks = LockState(work)
    coverage = _beat_coverage(chapter)
    if resolved_chapter_id in origins:
        # 这一章叠着还没采纳的正文提议：节拍按书量、换算到叠完那一份的段号（`_overlaid_beat_coverage`），不拿书里的 range 量叠完的正文。
        book_chapter = next((item for item in _items(book, "chapters") if item.get("id") == resolved_chapter_id), None)
        coverage = None if book_chapter is None else _overlaid_beat_coverage(book_chapter, origins[resolved_chapter_id])
    return {
        **_now(work, now_time_id), "found": True, "chapter_id": resolved_chapter_id,
        "chapter_title": chapter.get("title", ""),
        **locks.mark("chapter", resolved_chapter_id),
        "outline": str(chapter.get("outline", "")),
        # 同此刻那一套推法（单子 order-be-no-spoilers）：~~只看章自己钉的、没钉就是「初始」~~。
        "time": _story_time_shape(work, StoryClock(work).time_of(resolved_chapter_id)),
        # 每一条行首带它的真段号（`mark_paragraph`，算上 `paragraph_range` 的起点；叠着待定提议时是叠完那一份的）：AI 照它说段号，不自己数。
        "paragraph_range": range_value, "total": len(paragraphs),
        "paragraphs": [mark_paragraph((range_value or {"start": 0})["start"] + index + 1, text) for index, text in enumerate(selected)],
        "beats": [{**_beat_shape(beat), **locks.mark("beat", beat.get("id"))} for beat in chapter.get("beats", [])],
        "beat_coverage": coverage, "truncated": truncated,
        "referenced_by_plan_nodes": referenced_list,
        "referenced_by_plan_nodes_total": referenced_total,
        "referenced_by_plan_nodes_note": _bounded_note(referenced_total, len(referenced_list)), "view": view,
    }


def _cards(work: Mapping[str, Any]) -> list[tuple[str, Mapping[str, Any]]]:
    return [(kind, card) for kind in ("concept", "relation") for card in _items(work, f"{kind}s")]


def _ambiguous(
    label: str, candidates: list[dict[str, Any]], work: Mapping[str, Any], now_time_id: str | None,
    view: dict[str, Any] | None = None,
) -> dict[str, Any]:
    result: dict[str, Any] = {
        **_now(work, now_time_id),
        "found": False,
        "ambiguous": True,
        "message": f"有多条同名：{label}，请改用 id",
        "candidates": candidates,
    }
    if view is not None:
        result["view"] = view
    return result


def _rule_options(rule_scopes: Sequence[str] | None) -> dict[str, Any] | None:
    return None if rule_scopes is None else {"ruleScopes": list(rule_scopes)}


def _tool_context_list_shape(result: dict[str, Any], work: Mapping[str, Any]) -> dict[str, Any]:
    """Expose only identifiers that the registered read tools can consume.

    只列一行的守则（``detail.brief``，这一轮开场里对不上这一页的那几条）：正文那几格换成开头（``rule_scopes.rule_head``），和发出去的开场
    清单一个样——全文等写到那一类内容时随工具返回附上。
    """
    normalized = copy.deepcopy(result)
    for section in normalized.get("sections", []):
        for entry in section.get("entries", []):
            detail = entry.get("detail", {})
            if detail.get("kind") == "rule" and detail.get("brief"):
                head = rule_head(str(detail.get("text", "")))
                detail["text"] = entry["title"] = entry["sendTitle"] = head
            # 章的正文每段行首标上它在那一章里的段号（同开场材料，`numbered_text`；单子 order-be-paragraph-markers）。
            if detail.get("kind") == "chapter":
                detail["text"] = numbered_text(str(detail.get("text", "")), int(detail.get("firstParagraph", 1)))
    chapter_titles = {str(item.get("id")): str(item.get("title", "")) for item in _items(work, "chapters")}
    card_titles = {
        str(card.get("id")): _card_title(work, kind, card)
        for kind, card in _cards(work)
    }
    time_titles = {str(item.get("id")): str(item.get("title", "")) for item in _time_nodes(work)}
    focus = normalized.get("focus", {})
    chapter_id = focus.get("chapterId")
    if chapter_id is not None:
        focus["chapterTitle"] = chapter_titles.get(str(chapter_id), "")
    tool_id_keys = {
        "card": "cardId",
        "chapter": "chapterId",
        "material": "materialId",
        "plan": "nodeId",
    }
    # Outline owners have ids, but read_chapter returns正文而不是纲目；保留它会
    # 诱导模型把纲目 owner id 当成可读取的正文 id，因此 outline 必须没有 entry id。
    for section in normalized.get("sections", []):
        for entry in section.get("entries", []):
            detail = entry.get("detail", {})
            tool_id_key = tool_id_keys.get(detail.get("kind"))
            if tool_id_key is None:
                entry.pop("id", None)
            else:
                entry["id"] = detail[tool_id_key]
            detail_chapter_id = detail.get("chapterId")
            if detail_chapter_id is not None:
                detail["chapterTitle"] = chapter_titles.get(str(detail_chapter_id), "")
            detail_card_id = detail.get("cardId")
            if detail_card_id is not None:
                detail["cardTitle"] = card_titles.get(str(detail_card_id), "")
            detail_material_id = detail.get("materialId")
            if detail_material_id is not None:
                detail["materialTitle"] = entry.get("sendTitle", entry.get("title", ""))
            versions = detail.get("versions", [])
            for version in versions:
                if version.get("at") is not None:
                    version["atTitle"] = time_titles.get(str(version["at"]), "")
                if version.get("asOf") is not None:
                    version["asOfTitle"] = time_titles.get(str(version["asOf"]), "")
    return normalized


# 照作者这一轮勾没勾改清单的那一个函数挪到了 `context_list.apply_ticks`（BINT：交接包现算的那一份也要用，别写两份）。


def read_context_list(
    work: Mapping[str, Any], chapter_id: str | None, beat_id: str | None = None,
    selection: str | None = None, at: str | None = None,
    now_time_id: str | None = None, *, package: str | None = None, rule_scopes: Sequence[str] | None = None,
    included_rule_ids: Collection[str] | None = None, context_included: Mapping[str, bool] | None = None,
) -> dict[str, Any]:
    """按焦点和此刻重算本轮上下文清单；word budget 与 cap 由宿主控制。

    ``rule_scopes``：这一轮开场带全文的那几档守则（``forwardedProps.ruleScopes``，作者在哪一页）。和开场一样：对不上的守则只给开头
    （``_tool_context_list_shape``）；不给是每一条都给全文。

    ``included_rule_ids`` / ``context_included``：作者这一轮在上下文里勾没勾（``forwardedProps.includedRuleIds`` / ``contextIncluded``）：
    ``included`` 照它报（``context_list.apply_ticks``）；不给是照后端自己算的。

    ``chapter_id`` 为 ``None`` 是整本书（书里还没有章时协作钉在整本书上，2026-10-01）：跟着「这一章」走的那几段空着，
    守则、设定、资料照常（``build_context_list``）。给了章 id（或准确的章名，同 ``read_chapter`` 的认法）却认不出，
    照 ``read_chapter`` 那样答「查不到」，~~照旧算一份、当前选区写「未知章节」~~——那是编出来的一章；章名从前也认不出，
    参数说明却一直说「给不出 id 时可以给准确的章名」。书里一章都没有时那一句换成 ``NO_CHAPTERS_MESSAGE``。
    """
    if chapter_id is not None:
        chapters = _items(work, "chapters")
        if not any(item.get("id") == chapter_id for item in chapters):
            matches = [item for item in chapters if item.get("title") == chapter_id]
            if len(matches) > 1:
                return _ambiguous(
                    f"章节「{chapter_id}」",
                    [{"id": item.get("id"), "title": item.get("title", "")} for item in matches],
                    work, now_time_id,
                )
            if not matches:
                # 还没采纳的新章（按 id 或提议里写的章名认）：说清它在清单里；空书时也先说它，再轮到「书里还没有章」。
                pending = pending_add(package, "chapter", chapter_id, by_title=True) if package is not None else None
                if pending is not None:
                    return {**_now(work, now_time_id), "found": False, "message": pending_read_message(pending, "chapter")}
                result = _not_found(f"章节「{chapter_id}」", work, now_time_id, ("chapters",), chapter_id)
                if not chapters:
                    result["message"] = NO_CHAPTERS_MESSAGE
                return result
            chapter_id = str(matches[0].get("id"))
    omitted_at = at is None
    if omitted_at:
        at = now_time_id or "origin"
    at = resolve_at_alias(at, now_time_id)
    if at != "origin" and _time_shape(work, at)["order"] is None:
        if not omitted_at:
            return {**_now(work, now_time_id), "found": False, "message": "查不到：时间轴上的时间点"}
        focus: dict[str, Any] = {"at": {"chapterId": chapter_id, "beatId": beat_id}}
        if selection is not None:
            focus["selection"] = selection
        result = _tool_context_list_shape(
            apply_ticks(build_context_list(work, focus, None, _rule_options(rule_scopes)), included_rule_ids, context_included), work,
        )
        result["now"] = _time_shape(work, now_time_id)
        result["at"] = _time_shape(work, None)
        return result
    final_focus: dict[str, Any] = {"at": {"chapterId": chapter_id, "beatId": beat_id}}
    if selection is not None:
        final_focus["selection"] = selection
    shaped = _tool_context_list_shape(
        apply_ticks(build_context_list(work, final_focus, None if at == "origin" else at, _rule_options(rule_scopes)),
                    included_rule_ids, context_included),
        work,
    )
    # 清单照读的那一刻算（`build_context_list` 的 now 那一格就是它）；回给模型的 now 是真的此刻、at 是读的那一刻（单子 order-be-no-spoilers，
    # 同 read_timeline / read_card）。~~按 at 读别的时刻时把那一刻报成此刻~~。
    shaped["now"] = _time_shape(work, now_time_id)
    shaped["at"] = _time_shape(work, None if at == "origin" else at)
    return shaped


def read_card_versions(
    work: Mapping[str, Any], title_or_id: str, at_ids: list[str] | None = None,
    now_time_id: str | None = None,
) -> dict[str, Any]:
    """读取一张设定卡在指定时刻的多版本及其三态投影。

    每一版、`field_changes` 的每一处带 `status`：和此刻比（`story_position.point_status`，单子 order-be-versions-now，EXP-BATCH10 单 28 · R9）——
    `before_now` / `now` / `after_now`，初始那一份算此刻之前，此刻空着 `now_unset`。~~只有 `at {id, title, order}`~~：作者给后面的时刻写了设定，
    模型分不出哪一版是现在，拿最后那一版当现状写。"""
    matches = [(kind, card) for kind, card in _cards(work) if card.get("id") == title_or_id]
    if not matches:
        matches = [(kind, card) for kind, card in _cards(work) if card.get("title") == title_or_id]
    if len(matches) != 1:
        return {"found": False, "message": f"设定卡「{title_or_id}」不存在或不唯一"}
    kind, card = matches[0]
    snapshots = card.get("snapshots", {}) or {}
    ids = at_ids if at_ids is not None else list(snapshots)
    nodes = {n.get("id"): n for n in _time_nodes(work) if n.get("kind") == "point"}
    resolved_ids = [resolve_at_alias(time_id, now_time_id) for time_id in ids]
    for time_id in resolved_ids:
        if time_id == "origin":
            continue
        if time_id not in nodes:
            return {"found": False, "message": f"查不到：时间轴上的时间点 {time_id}"}
    locks = LockState(work)
    ranks = point_ranks(work)
    versions = []
    for time_id in resolved_ids:
        time_shape = _time_shape(work, None if time_id == "origin" else time_id)
        projection = project(work, card, None if time_id == "origin" else time_id)
        projection["as_of_title"] = _time_shape(work, projection.get("as_of"))["title"]
        versions.append({
            "at": time_shape, "status": point_status(ranks, None if time_id == "origin" else time_id, now_time_id), "projection": projection,
            "fields": card_fields_for_reader(work, kind, card, None if time_id == "origin" else time_id),
            **locks.mark("card_version", card.get("id"), ORIGIN_VERSION if time_id == "origin" else str(time_id)),
        })
    return {
        "found": True, "kind": kind, "id": card.get("id"), "title": card.get("title", ""),
        **locks.mark("card", card.get("id")), "versions": versions,
        "field_changes": card_field_changes(work, kind, card, now_time_id),
    }


def card_field_changes(
    work: Mapping[str, Any], kind: str, card: Mapping[str, Any], now_time_id: str | None = None,
) -> list[dict[str, Any]]:
    """字段值在各时间点的变化（`read_card` 的 `include=versions`，C2）：最初那一份在前，再按时间轴先后，每一处只列在那一刻写过的
    那几格（字段名 → 值的文字；空值 = 从这一刻起清掉）。只看它现在分类里的字段；删掉的时间点上的认不出，跳过。
    每一处带 `status`，同各版那一格（`point_status`）：最初那一份算此刻之前。"""
    fields = card_category_fields(work, kind, str(card.get("type", "")))
    history = card.get("fieldValues") or {}
    ranks = point_ranks(work)
    keys: set[str] = set()
    for field in fields:
        keys |= {key for key in (history.get(str(field["id"])) or {}) if key == INITIAL_VALUE_KEY or key in ranks}
    changes = []
    for key in sorted(keys, key=lambda key: -1 if key == INITIAL_VALUE_KEY else ranks[key]):
        written = {
            str(field["name"]): field_templates.value_text(field, (history.get(str(field["id"])) or {})[key])
            for field in fields if key in (history.get(str(field["id"])) or {})
        }
        at_id = None if key == INITIAL_VALUE_KEY else key
        changes.append({"at": _time_shape(work, at_id), "status": point_status(ranks, at_id, now_time_id), "fields": written})
    return changes


def read_aliases_terms(work: Mapping[str, Any], card_id_or_title: str, at: str | None = None, now_time_id: str | None = None) -> dict[str, Any]:
    """查设定卡的别名（`read_card` 的 `include` 里 `aliases_terms` 那一样；键名照旧，存下来的老对话重放时那一次调用还认得）。

    ~~称谓规则和涉及这张卡的反向称谓~~：作者 10-06「彻底删除称谓字段」，回包里不再有 `terms`。
    """
    cards = [("concept", c) for c in _items(work, "concepts")] + [("relation", c) for c in _items(work, "relations")]
    matches = [(kind, c) for kind, c in cards if str(c.get("id")) == card_id_or_title or str(c.get("title", "")) == card_id_or_title or card_id_or_title in [str(x) for x in c.get("aliases", [])]]
    if not matches:
        return {**_now(work, now_time_id), "found": False, "reason": "找不到这张设定卡"}
    _kind, card = matches[0]
    at_id = resolve_at_alias(at, now_time_id) if at is not None else now_time_id
    state = project(work, card, None if at_id in (None, "origin") else at_id)["state"]
    result = {**_now(work, now_time_id), "found": True, "card_id": card.get("id"), "title": card.get("title", ""), "kind": _kind, "aliases": card.get("aliases", []), "state": state}
    if state == "not-yet": result["message"] = "此刻尚未出现"
    elif state == "ended": result["message"] = "此刻已经结束"
    return result

def check_draft(work: Mapping[str, Any], chapter_id: str, draft_text: str, at: str | None = None, card_ids: list[str] | None = None, now_time_id: str | None = None, *, package: str | None = None) -> dict[str, Any]:
    """写作前只读自检：草稿里写到了这一刻还没登场 / 已经退场的人和物。证据位置使用 Python 字符偏移。

    ~~称谓对不对（`address_mismatch`）~~：作者 10-06 删了称谓字段，这一项检查一起去掉（作者定的第 1 条）。
    """
    chapter = next((c for c in _items(work, "chapters") if str(c.get("id")) == chapter_id), None)
    if chapter is None:
        pending = pending_add(package, "chapter", chapter_id) if package is not None else None
        if pending is not None:
            return {"found": False, "reason": pending_read_message(pending, "chapter", "没法按它检查草稿")}
        return {"found": False, "reason": f"找不到章「{chapter_id}」"}
    effective_at = at if at is not None else (chapter.get("timePointId") or now_time_id)
    selected = set(card_ids or [])
    issues = []
    for card in _items(work, "concepts"):
        cid, title = str(card.get("id")), str(card.get("title", ""))
        if selected and cid not in selected: continue
        terms = [title] + [str(x) for x in card.get("aliases", [])]
        hit = next(((term, draft_text.find(term)) for term in terms if term and draft_text.find(term) >= 0), None)
        if not hit: continue
        state = project(work, card, None if effective_at in (None, "origin") else str(effective_at))["state"]
        kind = "not_yet_present" if state == "not-yet" else "already_gone" if state == "ended" else None
        if kind:
            term, pos = hit
            issues.append({"kind": kind, "target": {"id": cid, "name": title}, "message": "此刻尚未登场" if kind == "not_yet_present" else "此刻已经退场", "evidence": {"text": term, "start": pos, "end": pos + len(term)}})
    return {"chapter_id": chapter_id, "at": effective_at, "issues": issues}

# 作者这一轮在上下文里勾没勾这一条（单子 order-be-unticked-rules，`contracts/context-ticks.json` 的 `readRules`）：read_writing_rules 每条多的那一格。
WRITING_RULE_INCLUDED = "included"


def read_writing_rules(work: Mapping[str, Any], at: str | None = None,
                       included_rule_ids: Collection[str] | None = None) -> dict[str, Any]:
    """读取全书的写作守则：启用的在 ``rules``，停用的在 ``disabled``；at 只为工具合同保留，不参与筛选。

    ``rules`` 从技能注册表的写作守则那一项取（``skills.writing_rules_skill``），和 ``read_skill`` 读「写作守则」、上下文清单里
    「写作守则」那一段是同一份——那两处是给模型照着写的，只带启用的。

    ``disabled``（F 单，作者 10-15）：~~只回启用的~~，AI 看不见停用的那几条，「启用一条停用的」无从谈起。停用的另列一段，同样的形状、
    ``enabled`` 是假，按 ``created_at, id``（同书里的先后）。``version`` 照旧只看启用的那几条。

    ``scope`` / ``scope_label``（作者 10-21 使用意见第 8 条，``rule_scopes``）：每条的适用范围，四档的键（空 = 全部）和对作者说的那几个字。

    ``included``（单子 order-be-unticked-rules，CONTROL 11-06 定）：照旧回全部启用的（管守则用的，要看得见全部），每条带作者这一轮在上下文里勾没勾
    （``includedRuleIds``，``rule_is_ticked``；不带那一格的老请求一律真）；停用的不进开场清单，一律假。
    """
    def shaped(rule: Mapping[str, Any], enabled: bool) -> dict[str, Any]:
        scope = rule_scope(rule)
        return {"id": str(rule.get("id")), "text": str(rule.get("text", "")), "enabled": enabled,
                "source": rule.get("sourceChangeItemId"), "updated_at": rule.get("updatedAt"),
                "scope": scope, "scope_label": scope_label(scope),
                WRITING_RULE_INCLUDED: enabled and rule_is_ticked(rule, included_rule_ids)}

    every = list(work.get("writingRules", []) or [])
    rules = [shaped(rule, True) for rule in writing_rules_skill(every).rules]
    disabled = [
        shaped(rule, False)
        for rule in sorted((rule for rule in every if not rule.get("enabled")), key=lambda rule: (str(rule.get("createdAt") or ""), str(rule.get("id"))))
    ]
    return {"rules": rules, "disabled": disabled, "at": at, "version": max((r.get("updated_at") or "" for r in rules), default=None)}

_SAME_AS_AT: Any = object()


def read_setting_card(
    work: Mapping[str, Any], title_or_id: str, at_time_id: str | None,
    package: str | None = None, thread_id: str | None = None, *, now_time_id: Any = _SAME_AS_AT,
) -> dict[str, Any]:
    """Read one concept or relation as projected at the requested story time.

    单子 order-be-no-spoilers（EXP-BATCH4 单 15 · I3）：`at_time_id` 是读的那一刻，`now_time_id` 是真的此刻（不给就当读的就是此刻）。
    - 回包 `now` 是真的此刻、`at` 是读的那一刻（同 `read_timeline`）；~~读别的时刻时把那一刻报成「此刻」~~。读的那一刻在此刻之后，`message` 说一句
      那时的样子正文里还没发生。
    - 概念卡的 `relations` 只列读的那一刻已经有的（还没开始的不列、说一句有几条；每条带 `state`）；找不到时的候选也只列那一刻已经登场的卡。
      ~~关系不按时刻、候选全列~~：此刻 t1 读沈砚，t3 才有的「怀疑」、t1 还没登场的程录事都给了模型。理由见报告：读卡就是读那一刻的样子，要看以后的
      按以后的时刻读（`at`）；只是不列、不瞒有几条，免得模型以为没有、又提一张一样的卡。
    """
    now_id = at_time_id if now_time_id is _SAME_AS_AT else now_time_id

    def label(kind: str, card: Mapping[str, Any]) -> str:
        return _card_title(work, kind, card)

    work, view = _merged_work(work, package, thread_id)
    cards = _cards(work)
    matches = [(kind, card) for kind, card in cards if card.get("id") == title_or_id]
    if not matches:
        matches = [(kind, card) for kind, card in cards if label(kind, card) == title_or_id]
    if len(matches) > 1:
        ambiguous = _ambiguous(
            f"设定卡「{title_or_id}」",
            [{"id": card["id"], "kind": kind, "title": label(kind, card), "state": standing_at(work, card, at_time_id)}
             for kind, card in matches],
            work,
            now_id,
            view,
        )
        return {**ambiguous, "at": _time_shape(work, at_time_id)}
    at_shape = _time_shape(work, at_time_id)
    if not matches:
        missing_result = _not_found(f"设定卡「{title_or_id}」", work, now_id,
                                    ("concept", "relation"), title_or_id,
                                    keep=lambda _kind, item: standing_at(work, item, at_time_id) != "not-yet",
                                    hidden_note=f"另有 {{count}} 张卡在「{at_shape['title']}」还没登场，没列；要看就按它登场之后的时间点读（at）")
        missing_result["at"] = at_shape
        missing_result["view"] = view
        return missing_result
    match = matches[0]
    kind, card = match
    projected = project(work, card, at_time_id)
    written = version_at(work, card, at_time_id)
    title = label(kind, card)
    exists_from = _time_shape_from(work, card, "existsFrom", "exists_from")
    exists_until = _time_shape_from(work, card, "existsUntil", "exists_until")
    initial_excerpt, initial_truncated = _excerpt(card.get("description", ""))
    versions: list[dict[str, Any]] = [{"at": _time_shape(work, None), "excerpt": initial_excerpt,
                                        "excerpt_truncated": initial_truncated}]
    for snapshot_id, snapshot in (card.get("snapshots", {}) or {}).items():
        excerpt, truncated = _excerpt(snapshot)
        versions.append({"at": _time_shape(work, str(snapshot_id)), "excerpt": excerpt,
                         "excerpt_truncated": truncated})
    # 锁定（作者 10-21）：整张卡锁着的带上「定版，只读」。各版的标记在 `read_card_versions` 里：`read_card` 只有 include 了 versions
    # 才回各版，回的是那一份（这里的 versions 在 `read_card` 里要么拿掉、要么被它换掉）。
    result: dict[str, Any] = {**_now(work, now_id), "at": at_shape, "found": True, "id": card["id"], "kind": kind,
                               "title": title, **LockState(work).mark("card", card["id"]),
                               "card_type": card.get("type", ""), "state": projected["state"],
                               "exists_from": exists_from, "exists_until": exists_until,
                               "written_at": _time_shape(work, written["as_of"]),
                               "text": written["text"], "versions": versions,
                               # 那一刻的字段值（C2）：字段名 → 值的文字，每个字段各自取那一刻之前（含）最近的一次。
                               "fields": card_fields_for_reader(work, kind, card, at_time_id)}
    # 读的就是此刻：照旧说「此刻」；读的是别的时刻：说那一刻，~~也说「此刻」~~。
    moment = "此刻" if at_time_id == now_id else f"「{at_shape['title']}」"
    notes: list[str] = []
    if projected["state"] == "not-yet":
        notes.append(f"{moment}尚未出现；它在 {exists_from['title']} 出现")
    elif projected["state"] == "ended":
        notes.append(f"{moment}已经结束")
    if point_rank(work, at_time_id) > point_rank(work, now_id):
        notes.append(f"这是按「{at_shape['title']}」读的，在此刻「{_time_shape(work, now_id)['title']}」之后：那时的样子正文里还没发生，不当成已经发生的事")
    if notes:
        result["message"] = "；".join(notes)
    if kind == "relation":
        result["value"] = card.get("value", "")
        result["aId"] = card.get("aId", card.get("a_id"))
        result["bId"] = card.get("bId", card.get("b_id"))
        concepts = {item.get("id"): item.get("title", "") for item in _items(work, "concepts")}
        result["a_title"] = concepts.get(result["aId"], "已失效的概念")
        result["b_title"] = concepts.get(result["bId"], "已失效的概念")
    else:
        related = []
        later = 0
        for relation in _items(work, "relations"):
            if card.get("id") in (relation.get("aId", relation.get("a_id")), relation.get("bId", relation.get("b_id"))):
                state = standing_at(work, relation, at_time_id)
                if state == "not-yet":
                    later += 1
                    continue
                related.append({"id": relation.get("id"), "title": _card_title(work, "relation", relation), "state": state})
        related, total, _, _ = _bounded(related)
        result["relations"] = related
        result["relations_total"] = total
        result["relations_note"] = _bounded_note(total, len(related))
        if later:
            result["relations_later_note"] = f"另有 {later} 条关系在「{at_shape['title']}」还没有，没列；要看就按它开始之后的时间点读（at）"
    result["view"] = view
    return result


def _plan_node_time(work: Mapping[str, Any], node: Mapping[str, Any]) -> dict[str, str | None]:
    """节点挂在哪个时间点上：id 和名字；没挂就两格都是 null，挂的那个时间点已经删了名字是 null（`message` 那一句说清）。

    ~~`time_point_id` 是一整个时间点形状（没挂时说成「初始」）~~：作者 10-07 起模型要能提议改时间（`propose_plan_node` 的
    set_time），得看得见现在挂的是哪一个、和 `read_timeline` 给的 id 对得上。
    """
    time_id = _time_id(node, "timePointId", "time_point_id")
    point = next((item for item in _time_nodes(work) if item.get("id") == time_id and item.get("kind") == "point"), None)
    return {"time_point_id": time_id, "time_point_title": str(point.get("title", "")) if point is not None else None}


def read_plan_node(
    work: Mapping[str, Any], title_or_id: str, now_time_id: str | None,
    package: str | None = None, thread_id: str | None = None,
) -> dict[str, Any]:
    """Read a plan node by exact id or exact title as a future arrangement."""
    work, view = _merged_work(work, package, thread_id)
    nodes = _items(work, "nodes")
    matches = [item for item in nodes if item.get("id") == title_or_id]
    if not matches:
        matches = [item for item in nodes if item.get("title") == title_or_id]
    if len(matches) > 1:
        clock = StoryClock(work)
        return _ambiguous(
            f"计划节点「{title_or_id}」",
            [{"id": item["id"], "title": item.get("title", ""), **_plan_node_time(work, item),
              "message": _plan_node_message(work, item, now_time_id, clock)} for item in matches],
            work,
            now_time_id,
            view,
        )
    if not matches:
        result = _not_found(f"计划节点「{title_or_id}」", work, now_time_id,
                            ("nodes",), title_or_id)
        result["view"] = view
        return result
    node = matches[0]
    lines = {item.get("id"): item for item in _items(work, "lines")}
    parents = {item.get("id"): item for item in nodes}
    refs = []
    chapters = {str(item.get("id")): item for item in _items(work, "chapters")}
    # 每条引用的故事时间同此刻那一套推法（单子 order-be-no-spoilers）；~~只看引用自己钉的、没钉就是「初始」~~。
    story_times = StoryTimes(work)
    for ref in node.get("textRefs", node.get("text_refs", [])):
        shaped_ref = copy.deepcopy(ref)
        for endpoint_key in ("from", "to", "from_", "to_"):
            endpoint = shaped_ref.get(endpoint_key)
            if not isinstance(endpoint, dict):
                continue
            chapter = chapters.get(str(endpoint.get("chapterId", endpoint.get("chapter_id"))))
            endpoint["chapterTitle"] = chapter.get("title", "") if chapter is not None else ""
            beat_id = endpoint.get("beatId", endpoint.get("beat_id"))
            beat = next(
                (item for item in (chapter or {}).get("beats", []) if item.get("id") == beat_id),
                None,
            )
            if beat_id is not None:
                endpoint["beatTitle"] = beat.get("title", "") if beat is not None else ""
        refs.append({**shaped_ref, "time_point": _story_time_shape(work, _ref_story_time(story_times, ref))})
    parent_id = node.get("parentId", node.get("parent_id"))
    children = sorted(
        (item for item in nodes if item.get("parentId", item.get("parent_id")) == node["id"]),
        key=lambda item: item.get("position", 0),
    )
    removals = _removal_marks(nodes)
    child_entries, children_total, _, _ = _bounded([
        {"id": item.get("id"), "title": item.get("title", ""), **_pending_marks(item), **_removal_fields(removals, item)}
        for item in children
    ])
    message = _plan_node_message(work, node, now_time_id)
    if node.get("pending"):
        # 这条对话里待定的新节点（C1 1.2）：说清它还在清单里，模型别当它已经在书里了，也别再提一遍。
        message = f"这是清单第 {node.get('list_position')} 条提议的新节点，作者还没采纳（待定）；{message}"
    removal = removals.get(str(node["id"]))
    if removal is not None:
        # 有待定的删除（单子 fe-deferred-batch 第 1 条）：它自己要删、还是所在的上级要删（连同下面的），两种说法。
        number = removal["removal_list_position"]
        root = parents.get(removal["removal_root"], {})
        message = (
            f"这是清单第 {number} 条提议要删掉的计划节点（连同它下面的节点），作者还没采纳（待删除）：它现在还在书里；{message}"
            if removal["removal_root"] == str(node["id"]) else
            f"它所在的上级「{root.get('title', '')}」是清单第 {number} 条提议要删掉的（连同下面的节点一起删），作者还没采纳（待删除）："
            f"它现在还在书里；{message}"
        )
    line = lines.get(node.get("lineId", node.get("line_id")))
    return {**_now(work, now_time_id), "found": True, "id": node["id"], "title": node.get("title", ""),
            **LockState(work).mark("plan_node", node["id"]),
            "body": node.get("body", ""), **_plan_node_time(work, node), **_pending_marks(node), **_removal_fields(removals, node),
            # 字段值（C2 B 步）：按所在那条线的节点模板，字段名 → 值的文字（任意值原样、单选是选项文字或 null、多选是选项文字的数组）。
            "fields": plan_node_fields_for_reader(line, node),
            "story_line": _line_for_reader(line) if line is not None else None,
            "parent": ({"id": parents[parent_id].get("id"), "title": parents[parent_id].get("title", ""),
                        **_pending_marks(parents[parent_id]), **_removal_fields(removals, parents[parent_id])}
                       if parent_id is not None and parent_id in parents else None),
            "children": child_entries, "children_total": children_total,
            "children_note": _bounded_note(children_total, len(child_entries)),
            "text_refs": refs, "message": message, "view": view}


# ~~「照实告诉作者：在计划页左边点〔新建故事线〕建一条，再让你提。」~~：模型自己就能 propose_story_line add（总览里也这么教），
# 10-09 那一轮 list_story_lines 回了旧的这句，模型就停下来叫作者去点（C1 派单 1.3）。~~「作者采纳之后再往上挂计划节点」~~：
# 1.2 起同一轮里就能往待定的新线上挂（`PlanLandings`）。
NO_STORY_LINES = (
    "这本书还没有故事线，计划节点得挂在故事线上。先用 propose_story_line（action=add）提议新建一条故事线，"
    "同一轮里就可以接着用 propose_plan_node（action=add）把节点挂到它上面，用它回包里的 id。"
)

# 书里一章都没有时，要一章做目标的那几个工具（读一章、改正文、章纲、节拍、拆合章……）回的那一句（2026-10-01：空书也能协作）。
# 照 NO_STORY_LINES 的样子：说清现在为什么做不了、能做什么，不让模型以为是自己的 id 写错了、回头再去猜一个。
NO_CHAPTERS_MESSAGE = (
    "这本书还没有任何章，没有可以读或改的正文。要动正文，先用 propose_chapter（action=add）提议新建一章，"
    "作者采纳之后才有章；卷、设定卡、计划、参考资料、写作守则、书名不依赖章，照常可以提。"
)


def _line_for_reader(line: Mapping[str, Any]) -> dict[str, Any]:
    """给模型看的一条线：id、名字、颜色、先后、作用描述、节点模板（字段名、类型、选项文字，不给 id，C2 B 步），待定的标着待定。"""
    shaped = {key: value for key, value in line.items() if key != "fields"}
    shaped["description"] = str(line.get("description", ""))
    shaped["template"] = [field_templates.field_for_reader(field) for field in line.get("fields") or []]
    return shaped


def plan_node_fields_for_reader(line: Mapping[str, Any] | None, node: Mapping[str, Any]) -> dict[str, Any]:
    """节点的字段值，给模型看的：按它所在那条线的节点模板，字段名 → 值的文字。只列模板里的字段；线没有模板是空对象。"""
    fields = list((line or {}).get("fields") or [])
    return field_templates.values_to_names(fields, node.get("fieldValues") or {})


def _removal_marks(nodes: Sequence[Mapping[str, Any]]) -> dict[str, dict[str, Any]]:
    """叠加视图里有待定删除（`time.point.remove` / `plan.node.remove`）的那一条，连同它底下的每一条：标「待删除」、是清单第几条提议删的
    （时间点是单子 fe-tp-validate，计划节点是 fe-deferred-batch 第 1 条；形状是 CONTROL 10-10 更正定的）。~~只打一个没人读的
    `removed`~~：读的工具照常列出来，读的人看不出它要没了。

    按**读的那一刻**的树往上找最近的那一个带清单号的（它自己或哪一层上级）：底下的跟着带它那一条的号，待定的挪动挪进去的也算。
    认的是 `removal_list_position`、不是 `removed`：计划节点那一族叠的时候整棵子树都打 `removed`，号只记在被删的那一个上。
    不复用 `pending` / `list_position`：那两格说的是「待定的新添」。两族各自一张表、各自调，id 不串。
    """
    by_id = {str(node.get("id")): node for node in nodes}
    marks: dict[str, dict[str, Any]] = {}
    for node in nodes:
        at: Mapping[str, Any] | None = node
        seen: set[str] = set()
        while at is not None and str(at.get("id")) not in seen:
            seen.add(str(at.get("id")))
            if at.get("removed") is True and at.get("removal_list_position") is not None:
                marks[str(node.get("id"))] = {"pending_removal": True, "removal_list_position": at.get("removal_list_position"),
                                              "removal_root": str(at.get("id"))}
                break
            parent = at.get("parentId", at.get("parent_id"))
            at = by_id.get(str(parent)) if parent is not None else None
    return marks


def _removal_fields(marks: Mapping[str, Mapping[str, Any]], row: Mapping[str, Any]) -> dict[str, Any]:
    """读的工具回包里那两格（`pending_removal`、`removal_list_position`）；没有待定删除的什么都不加。"""
    mark = marks.get(str(row.get("id")))
    return {} if mark is None else {"pending_removal": True, "removal_list_position": mark["removal_list_position"]}


def _pending_marks(row: Mapping[str, Any]) -> dict[str, Any]:
    """叠加视图里这条对话待定的那几样（`_merge_structural_into_work`）：标着待定、清单第几条；书里的什么都不加。"""
    return {"pending": True, "list_position": row.get("list_position")} if row.get("pending") else {}


def list_story_lines(work: Mapping[str, Any], package: str | None = None, thread_id: str | None = None) -> dict[str, Any]:
    """Story lines in plan order, with how many plan nodes hang on each and the top-level ones in order.

    叠上这条对话里待定的新故事线、新节点（C1 1.2 口径第 6 条），标着待定：模型提完一层，读回来就看得到整条线上排成什么样。
    ~~只有几个节点的数~~：线的最上层是哪几个、什么次序，原来哪个读工具都读不到，只能挨个 read_plan_node 猜。
    """
    work, view = _merged_work(work, package, thread_id)
    lines = sorted(_items(work, "lines"), key=lambda line: int(line.get("position", 0)))
    nodes = _items(work, "nodes")
    counts = Counter(str(node.get("lineId", node.get("line_id"))) for node in nodes)
    children = Counter(str(node.get("parentId", node.get("parent_id"))) for node in nodes)
    removals = _removal_marks(nodes)
    locks = LockState(work)
    entries = []
    for line in lines:
        top = sorted((node for node in nodes if node.get("lineId", node.get("line_id")) == line.get("id")
                      and node.get("parentId", node.get("parent_id")) is None),
                     key=lambda node: int(node.get("position", 0)))
        # 线有节点模板时，最上层每个节点带上它的字段值（一眼看得出方向、作用排成什么样）；没模板的线不带这一格。
        top_entries, top_total, shown, _ = _bounded([
            {"id": node.get("id"), "title": node.get("title", ""), "children_total": children[str(node.get("id"))],
             **locks.mark("plan_node", node.get("id")),
             **({"fields": plan_node_fields_for_reader(line, node)} if line.get("fields") else {}),
             **_pending_marks(node), **_removal_fields(removals, node)} for node in top
        ])
        # 作用描述、节点模板（C2 B 步）：模型往这条线上挂节点、填字段值之前看一眼，字段名和选项文字照抄。
        entries.append({"id": line.get("id"), "title": line.get("title", ""), **locks.mark("story_line", line.get("id")),
                        "description": str(line.get("description", "")),
                        "template": [field_templates.field_for_reader(field) for field in line.get("fields") or []],
                        "plan_node_count": counts[str(line.get("id"))],
                        **_pending_marks(line), "top_nodes": top_entries, "top_nodes_total": top_total,
                        "top_nodes_note": _bounded_note(top_total, shown)})
    result: dict[str, Any] = {"lines": entries, "total": len(entries)}
    if not entries:
        result["message"] = NO_STORY_LINES
    if view["merged"]:
        result["view"] = view
    return result


def card_category_template(work: Mapping[str, Any], kind: str, name: str) -> str:
    """这一类里叫 `name` 的分类的正文模板；没有这个分类、或它没写模板，都是空串。"""
    if not name:
        return ""
    return next(
        (str(item.get("template", "")) for item in _items(work, "cardCategories") if item.get("kind") == kind and item.get("name") == name),
        "",
    )


def card_category_fields(work: Mapping[str, Any], kind: str, name: str) -> list[dict[str, Any]]:
    """这一类里叫 `name` 的分类的字段表；未分类、没有这个分类、没写字段都是空表。"""
    if not name:
        return []
    return next(
        (list(item.get("fields") or []) for item in _items(work, "cardCategories") if item.get("kind") == kind and item.get("name") == name),
        [],
    )


def card_named_values(work: Mapping[str, Any], kind: str, card_type: str, named: Mapping[str, Any]) -> dict[str, Any]:
    """AI 给的「字段名 → 值」按这张卡分类的字段表换成「字段 id → 值」（存 id）；对不上回 `InvalidTarget`，消息里逐字列出字段和合法选项。"""
    fields = card_category_fields(work, kind, card_type)
    owner = f"分类「{card_type}」" if card_type else "未分类的卡"
    if not fields:
        raise InvalidTarget(
            f"{owner}没有字段，填不了字段值。分类的字段由作者在分类设置里加，或者用 propose_card_category 的 set_fields 提；list_card_categories 能看到各分类有哪些字段"
        )
    try:
        return field_templates.values_from_names(fields, named, owner=owner)
    except field_templates.NamedValuesError as exc:
        raise InvalidTarget(str(exc)) from exc


def card_fields_for_reader(work: Mapping[str, Any], kind: str, card: Mapping[str, Any], time_id: str | None) -> dict[str, Any]:
    """这张卡在 `time_id` 那一刻的字段值，给模型看的：字段名 → 值的文字（任意值原样、单选是选项文字或 null、多选是选项文字的数组）。
    只列它现在分类里的字段；没字段的分类是空对象。"""
    fields = card_category_fields(work, kind, str(card.get("type", "")))
    return field_templates.values_to_names(fields, field_values_at(work, card, fields, time_id))


def list_card_categories(work: Mapping[str, Any]) -> dict[str, Any]:
    """设定卡的分类清单（作者 10-06）：概念、关系两类各自的分类——名字、描述、正文模板全文、字段表（名字、类型、选项文字，C2）、
    用它的卡数、在不在清单里（`declared`）——外加各有几张「未分类」。写卡、换分类、填字段值之前看一眼有哪些分类、各自的模板和字段。

    清单自动跟着卡走（卡上用到的名字后端都补进了清单），所以 `declared` 平时都是真；万一有卡上写着、清单里没有的名字，照实列在
    那一类最后，`declared` 为假、模板空。
    """
    result: dict[str, Any] = {}
    for kind, key in (("concept", "concepts"), ("relation", "relations")):
        counts = Counter(str(card.get("type", "")) for card in _items(work, key))
        listed = [item for item in _items(work, "cardCategories") if item.get("kind") == kind]
        listed.sort(key=lambda item: int(item.get("position", 0)))
        categories = [
            {
                # 分类 id（作者 10-14 分类工具）：propose_card_category 的 rename / move / remove / set_* 指它。
                "id": item.get("id"),
                "name": item.get("name", ""), "description": item.get("description", ""), "template": item.get("template", ""),
                "fields": [field_templates.field_for_reader(field) for field in item.get("fields") or []],
                "card_count": counts.get(str(item.get("name", "")), 0), "declared": True,
            }
            for item in listed
        ]
        names = {str(item.get("name", "")) for item in listed}
        categories += [
            {"id": None, "name": name, "description": "", "template": "", "fields": [], "card_count": counts[name], "declared": False}
            for name in sorted(set(counts) - names - {""})
        ]
        result[kind] = {"categories": categories, "uncategorized": counts.get("", 0)}
    return result


def read_material(
    work: Mapping[str, Any], title_or_id: str, now_time_id: str | None,
) -> dict[str, Any]:
    """Read a reference material card by exact id or exact title."""
    materials = _items(work, "materials")
    matches = [item for item in materials if item.get("id") == title_or_id]
    if not matches:
        matches = [item for item in materials if item.get("title") == title_or_id]
    if len(matches) > 1:
        return _ambiguous(
            f"参考资料「{title_or_id}」",
            [{"id": item["id"], "title": item.get("title", ""),
              "use_when": item.get("useWhen", item.get("use_when", ""))} for item in matches],
            work,
            now_time_id,
        )
    if not matches:
        return _not_found(f"参考资料「{title_or_id}」", work, now_time_id,
                          ("materials",), title_or_id)
    material = matches[0]
    return {**_now(work, now_time_id), "found": True, "id": material["id"], "title": material.get("title", ""),
            **LockState(work).mark("material", material["id"]),
            "body": material.get("body", ""), "use_when": material.get("useWhen", material.get("use_when", "")),
            "time_behavior": "不随时间变化"}


UNTITLED_NOTE = "新笔记"


def note_title(body: str) -> str:
    """笔记的标题：正文第一行不空的那一行（去掉两头空白）；一行字都没有是「新笔记」。

    笔记没有单独的标题（作者 2026-09-29：「类似草稿本，参考 Apple Notes」），前端照同一条规矩算（`model.ts` 的 `noteTitle`），
    `test_read_note.py` 拿同几个例子钉着两边。
    """
    return next((line.strip() for line in body.split("\n") if line.strip()), UNTITLED_NOTE)


def _note_folder_paths(work: Mapping[str, Any]) -> dict[str, str]:
    """每个笔记文件夹从最外层起的路径，「旧稿 / 第一卷」。父链断了（不该有）就停在断的那一层。"""
    folders = {str(folder["id"]): folder for folder in _items(work, "noteFolders")}
    paths: dict[str, str] = {}
    for folder_id in folders:
        names: list[str] = []
        seen: set[str] = set()
        at: str | None = folder_id
        while at is not None and at in folders and at not in seen:
            seen.add(at)
            names.append(str(folders[at].get("title", "")))
            parent = folders[at].get("parentId", folders[at].get("parent_id"))
            at = None if parent is None else str(parent)
        paths[folder_id] = " / ".join(reversed(names))
    return paths


def read_note(
    work: Mapping[str, Any], title_or_id: str | None, now_time_id: str | None,
) -> dict[str, Any]:
    """读作者的一条笔记（按 id，或按标题 = 正文第一行）；不给就列出全部笔记和文件夹。

    笔记是作者的草稿本：随手记的想法、待办、摘抄，不是设定也不是正文。和参考资料一样不随故事时间变化。列出来的先后同作者在笔记里
    看到的：最后改过的在前（`storage._load_notes`）。查不到、重名都不抛，回一句人话和候选（同 `read_material`）。
    """
    notes = _items(work, "notes")
    paths = _note_folder_paths(work)

    def folder_of(note: Mapping[str, Any]) -> str | None:
        folder_id = note.get("folderId", note.get("folder_id"))
        return None if folder_id is None else paths.get(str(folder_id))

    def entry(note: Mapping[str, Any]) -> dict[str, Any]:
        return {"id": note["id"], "title": note_title(str(note.get("body", ""))), "folder": folder_of(note)}

    if title_or_id is None or not title_or_id.strip():
        listed, total, shown, _ = _bounded([entry(note) for note in notes])
        folders = [{"id": folder["id"], "path": paths.get(str(folder["id"]), "")} for folder in _items(work, "noteFolders")]
        folder_list, folder_total, folder_shown, _ = _bounded(folders)
        return {**_now(work, now_time_id), "found": True,
                "notes": listed, "notes_total": total, "notes_note": _bounded_note(total, shown),
                "folders": folder_list, "folders_total": folder_total, "folders_note": _bounded_note(folder_total, folder_shown)}
    wanted = title_or_id.strip()
    matches = [note for note in notes if note.get("id") == wanted]
    if not matches:
        matches = [note for note in notes if note_title(str(note.get("body", ""))) == wanted]
    if len(matches) > 1:
        return _ambiguous(f"笔记「{wanted}」", [entry(note) for note in matches], work, now_time_id)
    if not matches:
        everything = [entry(note) for note in notes]
        related = [one for one in everything if wanted in one["title"] or wanted in str(one["id"])]
        candidates, total, shown, _ = _bounded(related or everything)
        return {**_now(work, now_time_id), "found": False,
                "message": f"查不到：笔记「{wanted}」" + ("；这本书还没有笔记" if not notes else "；按 id 或标题（正文第一行）再试，下面是候选"),
                "candidates": candidates,
                "candidates_note": (f"共 {len(notes)} 条笔记，其中 {len(related)} 条与「{wanted}」相关" if related
                                    else _bounded_note(total, shown))}
    note = matches[0]
    return {**_now(work, now_time_id), "found": True, "id": note["id"], "title": note_title(str(note.get("body", ""))),
            "body": note.get("body", ""), "folder": folder_of(note),
            "updated_at": note.get("updatedAt", note.get("updated_at")), "time_behavior": "不随时间变化"}



# 提议里引用了「清单里还没采纳的新卷 / 新章」（作者 10-05：书里 0 卷 0 章，AI 上一轮提了 `volume.add`，接着想往这一卷里加章、改它的卷纲）。
# ~~照旧回「找不到目标卷」「找不到这一卷…卷 id 在 list_chapters 回包里」~~：模型去翻目录也找不到，只会绕弯或换一个 id 乱猜。按 id 找卷 / 章、
# 找不到的那一刻先看清单：是一条还没采纳（`pending`）的「新建一卷 / 新添一章」（payload 里的 `volumeId` / `chapterId`），就说清它在清单第几条、
# 下一步怎么做。被拒了、被替换了、过期了、撤回了的不算（它们都不是 `pending`），照旧回原来那句「找不到」。**不做链式提议**：这里只改回话。
# 笔记、笔记文件夹（G 单，10-15）同一个口径：把笔记放进 / 挪进这一轮刚提议、还没采纳的新文件夹，改、挪、删刚提议的新笔记，都回「先请作者
# 采纳那一条」，不做链式提议。
# 参考资料、节拍、时间轴分组（H 单，10-15）也是：改 / 挪 / 删刚提议的新资料、排在它后面，改刚提议的新节拍的标题 / 颜色 / 接着写，把东西放进
# 刚提议的新分组、排在它后面、解散它，都回「先请作者采纳那一条」。
# 写作守则（F 单，10-15）也是：改、停用 / 启用、删这一轮刚提议的新守则，回「先请作者采纳那一条」。
_PENDING_ADDS: dict[str, tuple[str, str]] = {
    "volume": ("volume.add", "volumeId"), "chapter": ("chapter.add", "chapterId"), "plan_node": ("plan.node.add", "id"),
    "time_point": ("time.point.add", "id"), "note": ("note.add", "noteId"), "note_folder": ("note.folder.add", "folderId"),
    "material": ("material.add", "materialId"), "beat": ("beat.add", "beatId"), "time_folder": ("time.folder.add", "folderId"),
    "writing_rule": ("writing.rule.add", "ruleId"),
}


def pending_add(package: str, kind: str, target_id: str | None, *, by_title: bool = False) -> dict[str, Any] | None:
    """`target_id` 是不是清单里还没采纳的那一条「新建一卷」（`kind="volume"`）/「新添一章」（`kind="chapter"`）。是就回那一条。

    `by_title`：读的那几个工具也认准确的章名（`read_chapter` / `read_context_list` 的参数说明「给不出 id 时可以给准确的章名」），
    这时提议里写的名字也算。"""
    if not target_id:
        return None
    # 这本书连协作库都还没有：一条清单都没有，自然没有「还没采纳」的。**也不为查这一下建库**——`list_items` 打开时会顺手建目录和库，
    # 读的那几个工具查一下就在一个不存在的路径上生出一个 `collab.sqlite3`（测试里 `package="unused"` 时就在仓库里生过一个）。
    if not (Path(package).expanduser() / "collab.sqlite3").exists():
        return None
    add_kind, key = _PENDING_ADDS[kind]
    return next((item for item in list_items(package, status="pending")
                 if item.get("kind") == add_kind and (
                     (item.get("payload") or {}).get(key) == target_id
                     or (by_title and (item.get("payload") or {}).get("title") == target_id))), None)


def pending_add_message(item: Mapping[str, Any], kind: str) -> str:
    """那一句人话：它在清单第几条、作者还没采纳所以现在拿它当不了目标、下一步怎么做。"""
    number = int(item.get("position", 0)) + 1
    title = str((item.get("payload") or {}).get("title") or "未命名")
    if kind == "volume":
        return (f"这一卷是清单第 {number} 条「新建一卷：{title}」，作者还没采纳，书里还没有它，现在不能往里加章、挪章，也不能改它的卷纲、"
                "排在它后面。新卷的卷纲直接写在 propose_volume add 的 outline 里；要拿它当目标，先请作者采纳那一条。")
    if kind == "time_point":
        # 单子 fe-tp-chain 口径第 2 条：除了「新时间点排在它后面」，别处一律只认书里的时间点。
        return (f"这个时间点是清单第 {number} 条「新增时间点：{title}」，是这一轮刚提议的，作者还没采纳，时间轴上还没有它，"
                "要等作者采纳之后才能用：挪它、改它、删它，把设定卡的出场、退场和改版、计划节点的时间、对应正文的时间挂到它上面，都要等。"
                "同一轮里只有新时间点可以排在它后面（propose_time_point add 的 after_id 填它）。")
    if kind == "plan_node":
        return (f"这个计划节点是清单第 {number} 条「新增计划节点：{title}」，作者还没采纳，书里还没有它：要等作者采纳之后才能挪它、"
                "改它的标题和时间，也才能把别的节点挪到它下面、排在它后面。新节点要挂在哪儿、叫什么，直接写在 propose_plan_node add 里。")
    if kind == "note_folder":
        return (f"这个文件夹是清单第 {number} 条「新建笔记文件夹：{title}」，作者还没采纳，书里还没有它：现在不能把笔记放进去、挪进去，"
                "不能把别的文件夹挪到它下面，也不能给它改名、挪它、删它。新文件夹叫什么、挂在哪儿，直接写在 propose_note add_folder 里；"
                "要拿它当目标，先请作者采纳那一条。")
    if kind == "note":
        body = str((item.get("payload") or {}).get("body") or "")
        return (f"这条笔记是清单第 {number} 条「新建笔记：{note_title(body)}」，作者还没采纳，书里还没有它：现在不能改它的正文、挪它、删它。"
                "新笔记的正文、放进哪个文件夹，直接写在 propose_note add 里；要拿它当目标，先请作者采纳那一条。")
    if kind == "material":
        return (f"这份参考资料是清单第 {number} 条「新增参考资料：{title}」，作者还没采纳，书里还没有它：现在不能改它、挪它、删它，"
                "也不能把别的资料排在它后面。新资料的标题、正文、使用提示、排在哪儿，直接写在 propose_material add 里；要拿它当目标，先请作者采纳那一条。")
    if kind == "beat":
        return (f"这个节拍是清单第 {number} 条「新增节拍：{title}」，作者还没采纳，书里还没有它：现在不能改它的标题、颜色、接着写。"
                "新节拍的标题、颜色、接着写直接写在 propose_beat add 里；要拿它当目标，先请作者采纳那一条。")
    if kind == "time_folder":
        return (f"这个分组是清单第 {number} 条「新建分组：{title}」，作者还没采纳，时间轴上还没有它：现在不能把时间点或分组放进去、排在它后面，"
                "也不能挪它、改它、删它、解散它。新分组叫什么、放在哪儿，直接写在 propose_time_point add_folder 里；要拿它当目标，先请作者采纳那一条。")
    if kind == "writing_rule":
        text = " ".join(str((item.get("payload") or {}).get("text") or "").split())
        return (f"这条守则是清单第 {number} 条「新增写作守则：{text[:24]}」，作者还没采纳，书里还没有它：现在不能改它的正文、停用它、删它。"
                "新守则怎么写，直接写在 propose_writing_rule add 的 text 里；要拿它当目标，先请作者采纳那一条。")
    return (f"这一章是清单第 {number} 条「新添一章：{title}」，作者还没采纳，书里还没有它，现在不能改它的正文、章纲、章名，也不能往里加节拍、"
            "排在它后面。新章的章纲、正文直接写在 propose_chapter add 的 outline、text 里；要拿它当目标，先请作者采纳那一条。")


def pending_read_message(item: Mapping[str, Any], kind: str, cannot: str = "读不到") -> str:
    """读的那几个工具碰到还没采纳的新章 / 新卷时那一句（CONTROL 10-05：AI 刚提了新章，下一步最常做的就是 `read_chapter` 去看它；回
    「找不到」它会以为没提成、再提一遍，清单里多一条重复的）。所以要说清：它在清单里、作者还没采纳、内容就是你提的那一条、不用再提。"""
    number = int(item.get("position", 0)) + 1
    title = str((item.get("payload") or {}).get("title") or "未命名")
    if kind == "volume":
        return (f"这一卷是清单第 {number} 条「新建一卷：{title}」，作者还没采纳，书里还没有它，{cannot}；"
                "它的卷纲就是你提的那一条里写的，不用再提一遍。往这一卷加章要等作者采纳。")
    return (f"这一章是清单第 {number} 条「新添一章：{title}」，作者还没采纳，书里还没有它，{cannot}；"
            "它的章纲、正文就是你提的那一条里写的，不用再提一遍。")


def _raise_if_pending(package: str, kind: str, *target_ids: str | None) -> None:
    """这几个 id 里有还没采纳的新卷 / 新章，就回那一句人话（`InvalidTarget`）；都不是就什么都不做，调用处接着回原来那句「找不到」。"""
    for target_id in target_ids:
        item = pending_add(package, kind, target_id)
        if item is not None:
            raise InvalidTarget(pending_add_message(item, kind))


def _chapter(package: str, chapter_id: str) -> dict[str, Any]:
    work = load_work(package)
    chapter = next((c for c in work.get("chapters", []) if c.get("id") == chapter_id), None)
    if chapter is None:
        _raise_if_pending(package, "chapter", chapter_id)
        raise InvalidTarget(f"找不到章节「{chapter_id}」")
    return chapter

def _chapter_siblings(work: Mapping[str, Any], volume_id: str | None) -> list[str]:
    return [c["id"] for c in work.get("chapters", []) if c.get("volumeId") == volume_id]

def propose_chapter_rename(package: str, thread_id: str, round_id: str, chapter_id: str, title: str, rationale: str) -> dict[str, Any]:
    chapter = _chapter(package, chapter_id)
    normalized = normalize_chapter_title(title)
    if not normalized or normalize_chapter_title(normalized) != normalized or normalized == chapter.get("title"):
        raise InvalidTarget("章标题无效或没有改动")
    item = append_item(package, thread_id=thread_id, round_id=round_id, kind="chapter.rename", target={"chapterId": chapter_id}, payload={"chapterId": chapter_id, "title": normalized}, rationale=rationale, base={"title": chapter.get("title", "")})
    return {"message": f"已记入清单第 {item['position'] + 1} 条", "item": item}

def chapter_add_title(package: str, volume_id: str | None, after_id: str | None, title: str) -> str:
    """新增一章记进清单之前那几道核对（卷在不在、落点在不在那一卷、章名规范化之后还剩不剩字），过了交回规范化的章名，不过抛 `InvalidTarget`。
    `propose_chapter_add` 和 `write_prose` 的新一章（调正文模型之前先核，不白花钱）共用这一份。"""
    work = load_work(package)
    if volume_id is not None and not any(v.get("id") == volume_id for v in work.get("volumes", [])):
        _raise_if_pending(package, "volume", volume_id)
        raise InvalidTarget("找不到目标卷")
    siblings = _chapter_siblings(work, volume_id)
    if after_id is not None and after_id not in siblings:
        _raise_if_pending(package, "chapter", after_id)
        raise InvalidTarget("落点不在目标卷")
    normalized = normalize_chapter_title(title)
    if not normalized or normalize_chapter_title(normalized) != normalized:
        # 空书上建第一章，模型最常给的就是「第一章」——号剥掉之后是空的。光说「无效」它只会再试一个同样的（2026-10-01）。
        raise InvalidTarget("章标题无效：章名里不写「第X章」这种号（号按位置自动排），只写名字，如「夜巡」")
    return normalized


def marked_prose_message(text: str, what: str, then: str = "去掉标记再提。") -> str | None:
    """写回来的正文里有以段号标记（`[N] `）开头的行：回那一句（哪几行、为什么、`then` 怎么办）；没有是 `None`（单子 order-be-paragraph-markers：
    标记不许漏进书里）。"""
    lines = marked_lines(text)
    if not lines:
        return None
    where = "、".join(f"第 {number} 行" for number in lines[:5]) + ("……" if len(lines) > 5 else "")
    return f"{what}里{where}开头是段号标记（[N] ）：那是给 AI 认位置的，不是正文。{then}"


def propose_chapter_add(package: str, thread_id: str, round_id: str, volume_id: str | None, after_id: str | None, title: str, text: str = "", outline: str = "", rationale: str = "") -> dict[str, Any]:
    """新增一章记进清单。正文一段一行、空行去掉（`paragraph_prose`，作者 11-19：新的一章不看别的章，照导入的口径），段号标记那一道照 AI 写的原样报
    行号；大纲不动。"""
    marked = marked_prose_message(text, "新一章的正文")
    if marked is not None:
        raise InvalidTarget(marked)
    normalized = chapter_add_title(package, volume_id, after_id, title)
    prose = paragraph_prose(text, 1)
    chapter_id = _new_ulid()
    payload = {"chapterId": chapter_id, "volumeId": volume_id, "afterId": after_id, "title": normalized, "text": prose, "outline": outline}
    item = append_item(package, thread_id=thread_id, round_id=round_id, kind="chapter.add", target={"volumeId": volume_id, "afterId": after_id}, payload=payload, rationale=rationale, base={})
    note = "" if prose == _unified_breaks(text) else NEW_CHAPTER_PLAIN_NOTE
    return {"message": f"已记入清单第 {item['position'] + 1} 条{note}", "item": item}


def _split_error(exc: Exception) -> InvalidTarget:
    names = {
        "offset_out_of_range": "拆分位置必须在正文内部",
        "beat_crosses_offset": "有节拍跨过拆分位置",
        "not_paragraph_start": "拆分位置必须在段落开头",
        "no_range": "节拍没有正文范围",
        "title_blank": "新标题不能为空",
        "title_unstable": "新章标题规范化后不稳定",
        "invalid_id": "新条目 id 无效",
    }
    return InvalidTarget(names.get(str(exc), f"不能拆分：{exc}"))


def _merge_error(exc: Exception) -> InvalidTarget:
    names = {
        "too_few": "至少要两个才能合并",
        "duplicate_ids": "合并的对象不能重复",
        "not_same_group": "要合并的章必须在同一卷里",
        "not_same_chapter": "要合并的节拍必须在同一章里",
        "not_adjacent_in_order": "要合并的必须相邻，并按先后顺序给出",
        "keep_not_in_group": "保留的那一个必须在要合并的里面",
        "missing_range": "每个节拍都要有正文范围",
        "ranges_not_ascending": "节拍的正文范围必须按先后递增",
        "range_overlap": "合并后的范围和别的节拍重叠",
        "no such chapter": "有章不存在",
        "no such beat": "有节拍不存在",
    }
    return InvalidTarget(names.get(str(exc), f"不能合并：{exc}"))


def propose_chapter_split(package: str, thread_id: str, round_id: str, chapter_id: str, at_text: str, new_title: str, rationale: str) -> dict[str, Any]:
    chapter = _chapter(package, chapter_id)
    text = str(chapter.get("text", ""))
    if not at_text or text.count(at_text) != 1:
        raise InvalidTarget("拆分文字必须在章节正文中恰好出现一次")
    offset = utf16_len(text[:text.index(at_text)])
    new_id = _new_ulid()
    conn = connect(package)
    try:
        before = capture_chapter_structure(conn, [chapter_id])
        after = plan_chapter_split(before, offset, new_id, new_title)
    except (StructureRuleError, DuplicateIdError) as exc:
        raise _split_error(exc) from None
    finally:
        conn.close()
    payload = {"chapterId": chapter_id, "newChapterId": new_id, "offset": offset, "newTitle": after["chapters"][1]["title"], "preview": {"before": before, "after": after}}
    item = append_item(package, thread_id=thread_id, round_id=round_id, kind="chapter.split", target={"chapterId": chapter_id}, payload=payload, rationale=rationale, base=before)
    return {"message": f"已记入清单第 {item['position'] + 1} 条", "item": item}


def propose_beat_split(package: str, thread_id: str, round_id: str, beat_id: str, at_text: str, new_title: str, rationale: str) -> dict[str, Any]:
    chapter, _beat_row = _beat(package, beat_id)
    text = str(chapter.get("text", ""))
    if not at_text or text.count(at_text) != 1:
        raise InvalidTarget("拆分文字必须在章节正文中恰好出现一次")
    offset = utf16_len(text[:text.index(at_text)])
    new_id = _new_ulid()
    conn = connect(package)
    try:
        before = capture_beat_structure(conn, str(chapter["id"]), [beat_id])
        after = plan_beat_split(before, beat_id, text, offset, new_id, new_title)
    except (StructureRuleError, DuplicateIdError) as exc:
        raise _split_error(exc) from None
    finally:
        conn.close()
    payload = {"beatId": beat_id, "newBeatId": new_id, "offset": offset, "newTitle": next(beat["title"] for beat in after["beats"] if beat["id"] == new_id), "preview": {"before": before, "after": after}}
    item = append_item(package, thread_id=thread_id, round_id=round_id, kind="beat.split", target={"beatId": beat_id}, payload=payload, rationale=rationale, base=before)
    return {"message": f"已记入清单第 {item['position'] + 1} 条", "item": item}


def propose_chapter_merge(package: str, thread_id: str, round_id: str, chapter_ids: list[str], keep_chapter_id: str, rationale: str) -> dict[str, Any]:
    existing = {str(chapter.get("id")) for chapter in load_work(package).get("chapters", [])}
    _raise_if_pending(package, "chapter", *[chapter_id for chapter_id in chapter_ids if chapter_id not in existing])
    conn = connect(package)
    try:
        before = capture_chapter_structure(conn, chapter_ids)
        planned = chapter_merge_plan(before, chapter_ids, keep_chapter_id)
    except (StructureRuleError, NotFoundError) as exc:
        raise _merge_error(exc) from None
    finally:
        conn.close()
    # 预览多一格会去掉的钉的时间点（EXP-BATCH4 P3，卡上写明去掉哪一个；合同 contracts/structure-ops.json）。这一格出现之前记下的老提议没有它。
    payload = {"chapterIds": chapter_ids, "keepChapterId": keep_chapter_id,
               "preview": {"before": before, "after": planned["after"], "droppedTimePoints": planned["droppedTimePoints"]}}
    item = append_item(package, thread_id=thread_id, round_id=round_id, kind="chapter.merge", target={"chapterIds": chapter_ids}, payload=payload, rationale=rationale, base=before)
    return {"message": f"已记入清单第 {item['position'] + 1} 条", "item": item}


def propose_beat_merge(package: str, thread_id: str, round_id: str, beat_ids: list[str], keep_beat_id: str, rationale: str) -> dict[str, Any]:
    if not beat_ids:
        raise InvalidTarget("至少要两个才能合并")
    conn = connect(package)
    try:
        first = conn.execute("SELECT chapter_id FROM beat WHERE id=?", (beat_ids[0],)).fetchone()
        if first is None:
            raise NotFoundError("no such beat")
        before = capture_beat_structure(conn, str(first[0]), beat_ids)
        after = plan_beat_merge(before, beat_ids, keep_beat_id)
    except (StructureRuleError, NotFoundError) as exc:
        raise _merge_error(exc) from None
    finally:
        conn.close()
    payload = {"beatIds": beat_ids, "keepBeatId": keep_beat_id, "preview": {"before": before, "after": after}}
    item = append_item(package, thread_id=thread_id, round_id=round_id, kind="beat.merge", target={"beatIds": beat_ids}, payload=payload, rationale=rationale, base=before)
    return {"message": f"已记入清单第 {item['position'] + 1} 条", "item": item}


def propose_chapter_remove(package: str, thread_id: str, round_id: str, chapter_id: str, rationale: str) -> dict[str, Any]:
    chapter = _chapter(package, chapter_id)
    payload = {"chapterId": chapter_id}
    item = append_item(package, thread_id=thread_id, round_id=round_id, kind="chapter.remove", target={"chapterId": chapter_id}, payload=payload, rationale=rationale, base={"title": chapter.get("title", ""), "volumeId": chapter.get("volumeId")})
    return {"message": f"已记入清单第 {item['position'] + 1} 条", "item": item}


def propose_beat_remove(package: str, thread_id: str, round_id: str, beat_id: str, rationale: str) -> dict[str, Any]:
    chapter, beat = _beat(package, beat_id)
    payload = {"beatId": beat_id}
    item = append_item(package, thread_id=thread_id, round_id=round_id, kind="beat.remove", target={"beatId": beat_id}, payload=payload, rationale=rationale, base={"chapterId": chapter["id"], "title": beat.get("title", "")})
    if not beat.get("range"):
        return {"message": f"已记入清单第 {item['position'] + 1} 条", "item": item}
    return _recorded_beat(item, package, round_id, chapter)


def propose_chapter_move(package: str, thread_id: str, round_id: str, chapter_id: str, volume_id: str | None, after_id: str | None, rationale: str) -> dict[str, Any]:
    work = load_work(package)
    chapter = _chapter(package, chapter_id)
    if volume_id is not None and not any(v.get("id") == volume_id for v in work.get("volumes", [])):
        _raise_if_pending(package, "volume", volume_id)
        raise InvalidTarget("找不到目标卷")
    siblings = _chapter_siblings(work, volume_id)
    if after_id is not None and (after_id not in siblings or after_id == chapter_id):
        _raise_if_pending(package, "chapter", after_id)
        raise InvalidTarget("落点不在目标卷")
    old = _chapter_siblings(work, chapter.get("volumeId"))
    dest = [x for x in siblings if x != chapter_id]
    index = 0 if after_id is None else dest.index(after_id) + 1
    dest.insert(index, chapter_id)
    if chapter.get("volumeId") == volume_id and dest == old:
        raise InvalidTarget("挪完顺序没有变化")
    payload = {"chapterId": chapter_id, "volumeId": volume_id, "afterId": after_id}
    item = append_item(package, thread_id=thread_id, round_id=round_id, kind="chapter.move", target={"chapterId": chapter_id}, payload=payload, rationale=rationale, base={"volumeId": chapter.get("volumeId"), "siblings": old})
    return {"message": f"已记入清单第 {item['position'] + 1} 条", "item": item}

def _beat(package: str, beat_id: str) -> tuple[dict[str, Any], dict[str, Any]]:
    work = load_work(package)
    for chapter in work.get("chapters", []):
        for beat in chapter.get("beats", []):
            if beat.get("id") == beat_id:
                return chapter, beat
    raise InvalidTarget(f"找不到节拍「{beat_id}」")

def propose_beat_move(package: str, thread_id: str, round_id: str, beat_id: str, after_id: str | None, rationale: str) -> dict[str, Any]:
    chapter, _beat_row = _beat(package, beat_id)
    # 界面上节拍按正文范围起点排（作者 09-27「永远按照正文中的顺序显示」）：有范围的挪了 position
    # 什么都不变，提了、采纳了都白费。
    if _beat_row.get("range"):
        raise InvalidTarget("这个节拍标了正文范围，先后按它在正文里的位置排，挪动不会改变先后；要调先后，用 set_range 改它的范围。")
    beats = chapter.get("beats", [])
    ids = [b["id"] for b in beats]
    if after_id is not None and (after_id not in ids or after_id == beat_id):
        raise InvalidTarget("落点不在本章或就是当前节拍")
    before = ids[:]
    dest = [x for x in ids if x != beat_id]
    dest.insert(0 if after_id is None else dest.index(after_id) + 1, beat_id)
    if dest == before:
        raise InvalidTarget("挪完顺序没有变化")
    payload = {"beatId": beat_id, "chapterId": chapter["id"], "afterId": after_id}
    item = append_item(package, thread_id=thread_id, round_id=round_id, kind="beat.move", target={"beatId": beat_id}, payload=payload, rationale=rationale, base={"chapterId": chapter["id"], "siblings": before})
    return {"message": f"已记入清单第 {item['position'] + 1} 条", "item": item}


# 节拍的 range_text 按「段」认（作者 11-14「修你说的划节拍的问题」，单子 order-beat-range-paragraphs）：~~逐字 `text.find(range_text)`~~——正文段与段
# 之间存的可能是空行，也可能是一个换行，read_chapter 交出去的段落看不出是哪一种；AI 用一个换行拼了两段，就被拒「恰好出现一次」，要重写一次才过
# （TOOLSLIM 真模型瘦身前、后两遍都撞）。add、set_range 两处都用这一个。
# - 切段同 `_paragraph_ranges`（read_chapter 的段号就建在它上面）：一个换行一段，只有空格、制表符的行算进分隔；一行里段首段尾的空格（含全角空格）
#   算这一段的字，比的时候一字不差，不去空白。range_text 照同一套切，再丢掉只有空白的段（含全角空格），所以开头结尾多带的换行、段与段之间隔几个
#   换行都不要紧。正文那一边只有全角空格的行切段时算一段（分隔只认空格、制表符），比的时候也一样跳过：range_text 抄没抄那一行都认，范围照真实
#   起止把它算进去。
# - 在正文的段序列里找连续的这几段：中间几段整段相等，第一段对得上那一段的结尾、最后一段对得上那一段的开头（只有一段时对得上某一段里的一截）。
#   只抄了半段的也算「找到」，这样才好照旧报「从段首开始」/「到段尾结束」；顺序同原来：先判出现次数，再判段首段尾。
# - 范围按正文里的真实起止算（UTF-16，同 `utf16_len`）：起点 = 第一段段首，终点 = 最后一段段尾，段与段之间正文里隔几个换行就算进几个。
def _beat_range_span(text: str, range_text: str) -> tuple[int, int]:
    """range_text 在这一章正文 `text` 里覆盖的 UTF-16 [起, 止)；找不到、不止一处、不从段首起、不到段尾止都抛 InvalidTarget。"""
    wanted = [piece for piece in _addressable_paragraphs(range_text) if piece.strip()]
    ranges = [(start, end) for start, end in _paragraph_ranges(text) if text[start:end].strip()]
    paragraphs = [text[start:end] for start, end in ranges]
    hits: list[tuple[int, int]] = []
    if len(wanted) == 1:
        piece = wanted[0]
        for start, end in ranges:
            at = text.find(piece, start, end)
            while at >= 0:
                hits.append((at, at + len(piece)))
                at = text.find(piece, at + 1, end)
    elif wanted:
        head, middle, tail = wanted[0], wanted[1:-1], wanted[-1]
        for index in range(len(ranges) - len(wanted) + 1):
            run = paragraphs[index:index + len(wanted)]
            if run[0].endswith(head) and run[1:-1] == middle and run[-1].startswith(tail):
                hits.append((ranges[index][1] - len(head), ranges[index + len(wanted) - 1][0] + len(tail)))
    if len(hits) != 1:
        raise InvalidTarget("范围必须在正文中恰好出现一次")
    first, last = hits[0]
    if all(first != start for start, _ in ranges):
        raise InvalidTarget("范围必须从段首开始")
    if all(last != end for _, end in ranges):
        raise InvalidTarget("范围必须到段尾结束")
    start = utf16_len(text[:first])
    return start, start + utf16_len(text[first:last])


def propose_beat_range(package: str, thread_id: str, round_id: str, beat_id: str, range_text: str | None, rationale: str) -> dict[str, Any]:
    chapter, beat = _beat(package, beat_id)
    current = beat.get("range")
    start = end = None
    if range_text is not None:
        start, end = _beat_range_span(str(chapter.get("text", "")), range_text)
        for other in chapter.get("beats", []):
            rng = other.get("range")
            if other["id"] != beat_id and rng and start < rng.get("end", 0) and end > rng.get("start", 0): raise InvalidTarget("范围与现有节拍重叠")
    old = (current or {})
    if old.get("start") == start and old.get("end") == end: raise InvalidTarget("范围没有变化")
    payload = {"beatId": beat_id, "rangeStart": start, "rangeEnd": end}
    base = {"chapterId": chapter["id"], "rangeStart": old.get("start"), "rangeEnd": old.get("end")}
    item = append_item(package, thread_id=thread_id, round_id=round_id, kind="beat.range", target={"beatId": beat_id}, payload=payload, rationale=rationale, base=base)
    return _recorded_beat(item, package, round_id, chapter)


# 节拍改标题 / 颜色 / 接着写（H 单，作者 10-15）：作者界面上 `BeatPatch` 能改的那三格，一条只改一格，记成 `beat.fields`（payload 的
# before / after 是同一格，照 `plan.node.fields`）。采纳 = 前端 `PATCH /beats/{id}` 写那一格，撤回 = 写回 before。
#
# 接着写（`tailFollowing`：作者接着往下写的正文自动算进这一拍）**只对这一章最后一个有范围的节拍开「真」**：作者界面只在拖范围、清范围时把它
# 关掉（`VariantAWrite` 的 `onBeatRangesCommit` / `onBeatRangeRemove`），后端 PATCH 不核，所以照 add 那一格的说明定这一条。关（「假」）不限。
# 「最后一个」按正文先后（范围起点最靠后的那一个，节拍在界面上就是这么排的）。
BEAT_FIELD_CELLS = ("title", "color", "tailFollowing")


def _beat_for_fields(package: str, beat_id: str) -> tuple[dict[str, Any], dict[str, Any]]:
    try:
        return _beat(package, beat_id)
    except InvalidTarget:
        _raise_if_pending(package, "beat", beat_id)
        raise


def propose_beat_fields(package: str, thread_id: str, round_id: str, beat_id: str, cell: str, value: Any, rationale: str) -> dict[str, Any]:
    """改一个节拍的一格（`cell` 是 `BEAT_FIELD_CELLS` 之一）。改完和现在一样就拒。"""
    if cell not in BEAT_FIELD_CELLS:
        raise InvalidTarget(f"节拍没有「{cell}」这一格")
    chapter, beat = _beat_for_fields(package, beat_id)
    if cell == "title":
        value = str(value).strip()
        if not value:
            raise InvalidTarget("节拍标题不能为空：title 写改完之后的整个标题")
        if value == beat.get("title"):
            raise InvalidTarget(f"节拍「{beat.get('title', '')}」的标题已经是这样了，没有改动")
    elif cell == "color":
        if not isinstance(value, str) or not _HEX_COLOR.fullmatch(value):
            raise InvalidTarget("颜色格式无效：color 写成 #RRGGBB，如 #d4679a")
        if value.lower() == str(beat.get("color", "")).lower():
            raise InvalidTarget(f"节拍「{beat.get('title', '')}」已经是这个颜色了，没有改动")
    else:
        value = bool(value)
        if value == bool(beat.get("tailFollowing")):
            raise InvalidTarget(
                f"节拍「{beat.get('title', '')}」已经" + ("开着" if value else "关着") + "接着写了，没有改动"
            )
        if value:
            ranged = [one for one in chapter.get("beats", []) if one.get("range")]
            if not ranged:
                raise InvalidTarget("接着写只对这一章最后一个有范围的节拍开放：这一章还没有定了范围的节拍，先用 set_range 给它定范围")
            last = max(ranged, key=lambda one: int(one["range"].get("start", 0)))
            if last.get("id") != beat_id:
                raise InvalidTarget(
                    f"接着写只对这一章最后一个有范围的节拍开放（作者接着往下写的正文接在它后面）：这一章最后一个有范围的是「{last.get('title', '')}」，"
                    f"不是「{beat.get('title', '')}」"
                )
    before = {cell: beat.get(cell) if cell != "tailFollowing" else bool(beat.get(cell))}
    item = append_item(
        package, thread_id=thread_id, round_id=round_id, kind="beat.fields", target={"beatId": beat_id},
        payload={"beatId": beat_id, "before": before, "after": {cell: value}}, rationale=rationale,
        base={"chapterId": chapter["id"], "before": before},
    )
    return {"message": f"已记入清单第 {item['position'] + 1} 条", "item": item}

def propose_material_add(
    package: str, thread_id: str, round_id: str, title: str, body: str,
    use_when: str, after_id: str | None, rationale: str,
) -> dict[str, Any]:
    """只暂存新参考资料；采纳时使用这里铸好的 id，不由前端重铸。"""
    if not title.strip():
        raise InvalidTarget("参考资料标题不能为空")
    work = load_work(package)
    if after_id is not None and not any(item.get("id") == after_id for item in _items(work, "materials")):
        _raise_if_pending(package, "material", after_id)
        raise InvalidTarget("找不到指定的前一份参考资料")
    material_id = _new_ulid()
    payload = {"materialId": material_id, "title": title, "body": body, "useWhen": use_when, "afterId": after_id}
    item = append_item(
        package, thread_id=thread_id, round_id=round_id, kind="material.add",
        target={"materialId": material_id}, payload=payload, rationale=rationale,
        base={"exists": False, "materialId": material_id},
    )
    return {"message": f"已记入清单第 {item['position'] + 1} 条", "item": item}


# ---------------------------------------------------------------------------
# 参考资料改标题 / 挪 / 删（H 单，作者 10-15：「建议做的全做」）。~~edit 只改正文和使用提示，没有挪、没有删~~：作者界面上 `MaterialPatch`
# 能改标题，有 `PUT /materials/order`、`DELETE /materials/{id}`，现在 AI 都能提，照卷那几样（`propose_volume`）：只记进清单，作者点「应用」时
# 前端照作者界面那几条路写，再把采纳记录交给 `change_set.update_status` 逐格核。
#
# - 提议那一刻就拒（`InvalidTarget`）：资料查不到（是这条对话里刚提议、还没采纳的新资料时说清先采纳那一条，`_raise_if_pending`）；标题空；
#   改完和现在一样；挪的时候 after_id 是它自己、找不到，或者挪完顺序不变。
# - **删的撤回 = `POST /materials` 照记录建回来**（同 id、四格、同位置）。那条路只收 ULID（`materials._require_id`）：样例书自带的那两份
#   （`m1` / `m2`）删了就建不回同一个 id，撤回放不回原样——**这种 id 的资料不提议删**，说清让作者自己删（报告里写了另一条路：放宽建资料的 id）。
# ---------------------------------------------------------------------------

_ULID_ID = re.compile(r"[0-9A-HJKMNP-TV-Z]{26}")


def _material_in_book(package: str, work: Mapping[str, Any], material_id: str, slot: str = "id") -> Mapping[str, Any]:
    material = _find(_items(work, "materials"), material_id)
    if material is None:
        _raise_if_pending(package, "material", material_id)
        if slot == "after_id":
            raise InvalidTarget(f"找不到要排在它后面的参考资料「{material_id}」，用 read_material 查")
        raise InvalidTarget(f"找不到参考资料「{material_id}」")
    return material


def _material_ids(work: Mapping[str, Any]) -> list[str]:
    """全书参考资料按位置排的 id（同库里 `ORDER BY position, id`）。"""
    return [str(row["id"]) for row in sorted(_items(work, "materials"), key=lambda row: (int(row.get("position", 0)), str(row.get("id"))))]


def propose_material_edit(
    package: str, thread_id: str, round_id: str, id: str, body: str | None, use_when: str | None, rationale: str,
    *, title: str | None = None,
) -> dict[str, Any]:
    """改标题、正文、使用提示里给了的那几格（H 单起多一格标题）。`before` 记提议那一刻**三格的现值**（卡上「只比要改的那几格」从这里取），
    `after` 只含给了的那几格；给了的几格全都和现在一样就拒。"""
    if title is None and body is None and use_when is None:
        raise InvalidTarget("至少要改标题、正文或使用提示")
    if title is not None and not title.strip():
        raise InvalidTarget("参考资料标题不能为空")
    work = load_work(package)
    material = _material_in_book(package, work, id)
    before = {
        "title": str(material.get("title", "")), "body": material.get("body", ""),
        "useWhen": material.get("useWhen", material.get("use_when", "")),
    }
    after = {
        key: value for key, value in (("title", None if title is None else title.strip()), ("body", body), ("useWhen", use_when))
        if value is not None
    }
    if all(before[key] == value for key, value in after.items()):
        raise InvalidTarget("改完和现在一字不差，没有改动")
    fields = tuple(sorted(after))
    item = append_item(package, thread_id=thread_id, round_id=round_id, kind="material.edit", target={"materialId": id, "fields": fields}, payload={"materialId": id, "before": before, "after": after}, rationale=rationale, base={"materialId": id, "before": before})
    return {"message": f"已记入清单第 {item['position'] + 1} 条", "item": item}


def propose_material_move(package: str, thread_id: str, round_id: str, id: str, after_id: str | None, rationale: str) -> dict[str, Any]:
    """挪到哪份后面（`None` = 最前），照 `propose_volume` 的 move。base 记提议那一刻全书的先后（卡上画「从哪到哪」用）。"""
    work = load_work(package)
    _material_in_book(package, work, id)
    if after_id == id:
        raise InvalidTarget("参考资料不能排在自己后面")
    if after_id is not None:
        _material_in_book(package, work, after_id, "after_id")
    ids = _material_ids(work)
    if _order_after(ids, id, after_id) == ids:
        raise InvalidTarget("挪完顺序没有变化")
    item = append_item(
        package, thread_id=thread_id, round_id=round_id, kind="material.move", target={"materialId": id},
        payload={"materialId": id, "afterId": after_id}, rationale=rationale, base={"exists": True, "siblings": ids},
    )
    return {"message": f"已记入清单第 {item['position'] + 1} 条", "item": item}


def propose_material_remove(package: str, thread_id: str, round_id: str, id: str, rationale: str) -> dict[str, Any]:
    """删一份。base 记删之前的四格和它排第几（照 `volume.remove`）：卡上画删了什么；撤回照采纳记录那一份一样不少地建回来。"""
    work = load_work(package)
    material = _material_in_book(package, work, id)
    title = str(material.get("title", ""))
    if not _ULID_ID.fullmatch(id):
        raise InvalidTarget(
            f"参考资料「{title}」是样例书自带的，删掉之后撤回建不回同一份（id 是老格式），放不回原样，所以不提议删它；"
            "作者要删，可以在参考资料页自己删"
        )
    base = {
        "exists": True, "title": title, "body": str(material.get("body", "")),
        "useWhen": str(material.get("useWhen", material.get("use_when", ""))), "position": _material_ids(work).index(id),
    }
    item = append_item(
        package, thread_id=thread_id, round_id=round_id, kind="material.remove", target={"materialId": id},
        payload={"materialId": id}, rationale=rationale, base=base,
    )
    return {"message": f"已记入清单第 {item['position'] + 1} 条", "item": item}


# ---------------------------------------------------------------------------
# 笔记、笔记文件夹（G 单，作者 10-15：「建议做的全做」）。~~AI 只能读笔记（`read_note`），一个写笔记的提议工具都没有~~：作者界面上
# 能做的八样（笔记新建 / 改正文 / 挪 / 删，文件夹新建 / 改名 / 挪 / 删）现在 AI 都能提，照参考资料那几个：只记进清单，作者点「应用」时前端
# 照作者界面那几条路写进笔记（`POST /notes` …），再把采纳记录交给 `change_set.update_status` 逐格核。
#
# - 提议那一刻就拒（`InvalidTarget`）：笔记 / 文件夹查不到；`folder_id` / `parent_id` 指的文件夹书里没有（是这一轮刚提议、还没采纳的新
#   文件夹时说清先采纳那一条，`_raise_if_pending`）；正文 / 名字为空；改完和现在一样；文件夹挪进它自己或它下面的文件夹；删非空文件夹。
# - **删文件夹只对空文件夹开放**（CONTROL 定，同「删线只对没有节点的空线开放」）：作者界面上删文件夹会连里面的笔记、子文件夹一起删
#   （`notes.delete_note_folder`），AI 提的删一个，作者看到的就是一个，撤回照同 id、同名字、同上级建回来，不用连带放回一整棵。
# ---------------------------------------------------------------------------


def _note_in_book(package: str, work: Mapping[str, Any], note_id: str) -> Mapping[str, Any]:
    note = _find(_items(work, "notes"), note_id)
    if note is None:
        _raise_if_pending(package, "note", note_id)
        raise InvalidTarget(f"找不到笔记「{note_id}」，用 read_note 不填参数看有哪些笔记")
    return note


def _note_folder_in_book(package: str, work: Mapping[str, Any], folder_id: str) -> Mapping[str, Any]:
    folder = _find(_items(work, "noteFolders"), folder_id)
    if folder is None:
        _raise_if_pending(package, "note_folder", folder_id)
        raise InvalidTarget(f"找不到文件夹「{folder_id}」，用 read_note 不填参数看有哪些文件夹（id、路径）")
    return folder


def _note_folder_subtree(work: Mapping[str, Any], folder_id: str) -> set[str]:
    """这个文件夹和它下面所有的文件夹（同 `notes._folder_subtree`，只是对着读出来的 work 算）。"""
    children: dict[str | None, list[str]] = {}
    for folder in _items(work, "noteFolders"):
        parent = folder.get("parentId")
        children.setdefault(None if parent is None else str(parent), []).append(str(folder["id"]))
    inside: set[str] = set()
    pending = [folder_id]
    while pending:
        current = pending.pop()
        if current not in inside:
            inside.add(current)
            pending.extend(children.get(current, []))
    return inside


def _note_recorded(item: Mapping[str, Any]) -> dict[str, Any]:
    return {"message": f"已记入清单第 {item['position'] + 1} 条", "item": item}


def propose_note_add(package: str, thread_id: str, round_id: str, body: str, folder_id: str | None, rationale: str) -> dict[str, Any]:
    """新建一条笔记：id 在这里铸好（同参考资料），采纳时前端照它建，不另铸。"""
    if not body.strip():
        raise InvalidTarget("笔记正文不能为空：正文第一行就是标题")
    work = load_work(package)
    if folder_id is not None:
        _note_folder_in_book(package, work, folder_id)
    note_id = _new_ulid()
    item = append_item(
        package, thread_id=thread_id, round_id=round_id, kind="note.add", target={"noteId": note_id},
        payload={"noteId": note_id, "body": body, "folderId": folder_id}, rationale=rationale,
        base={"exists": False, "noteId": note_id},
    )
    return _note_recorded(item)


def propose_note_edit(package: str, thread_id: str, round_id: str, id: str, body: str, rationale: str) -> dict[str, Any]:
    """整段改正文。撤回 = 把原文 PATCH 回去，**连最后修改时间**（采纳记录里那一格 `updatedAt`）：笔记按它排，~~最后修改时间是「现在」~~
    它就跳到最前面，不是原样（G 单 e2e 逐字段比出来的）。"""
    if not body.strip():
        raise InvalidTarget("笔记正文不能为空；要删掉这条笔记用 remove")
    work = load_work(package)
    note = _note_in_book(package, work, id)
    before = {"body": str(note.get("body", ""))}
    if body == before["body"]:
        raise InvalidTarget("改完的正文和现在一字不差，没有改动")
    item = append_item(
        package, thread_id=thread_id, round_id=round_id, kind="note.edit", target={"noteId": id},
        payload={"noteId": id, "before": before, "after": {"body": body}}, rationale=rationale,
        base={"noteId": id, "before": before},
    )
    return _note_recorded(item)


def propose_note_move(package: str, thread_id: str, round_id: str, id: str, folder_id: str | None, rationale: str) -> dict[str, Any]:
    """挪进哪个文件夹（`None` = 最外层）。base 记它当时在哪个文件夹，卡上画「从哪到哪」用。"""
    work = load_work(package)
    note = _note_in_book(package, work, id)
    if folder_id is not None:
        _note_folder_in_book(package, work, folder_id)
    current = note.get("folderId")
    if folder_id == current:
        raise InvalidTarget("这条笔记已经在最外层了，挪完没有变化" if folder_id is None else "这条笔记已经在这个文件夹里了，挪完没有变化")
    item = append_item(
        package, thread_id=thread_id, round_id=round_id, kind="note.move", target={"noteId": id},
        payload={"noteId": id, "folderId": folder_id}, rationale=rationale,
        base={"exists": True, "noteId": id, "folderId": current},
    )
    return _note_recorded(item)


def propose_note_remove(package: str, thread_id: str, round_id: str, id: str, rationale: str) -> dict[str, Any]:
    """删一条笔记。base 记下删之前的整张（正文、文件夹、两个时间）：卡上画删了什么；撤回照采纳记录里那一份一样不少地放回。"""
    work = load_work(package)
    note = _note_in_book(package, work, id)
    base = {
        "exists": True, "noteId": id, "body": str(note.get("body", "")), "folderId": note.get("folderId"),
        "createdAt": note.get("createdAt"), "updatedAt": note.get("updatedAt"),
    }
    item = append_item(
        package, thread_id=thread_id, round_id=round_id, kind="note.remove", target={"noteId": id},
        payload={}, rationale=rationale, base=base,
    )
    return _note_recorded(item)


def propose_note_folder_add(package: str, thread_id: str, round_id: str, title: str, parent_id: str | None, rationale: str) -> dict[str, Any]:
    """新建一个文件夹（`parent_id` 为 `None` 放在最外层）：id 在这里铸好。"""
    if not title.strip():
        raise InvalidTarget("文件夹名字不能为空")
    work = load_work(package)
    if parent_id is not None:
        _note_folder_in_book(package, work, parent_id)
    folder_id = _new_ulid()
    item = append_item(
        package, thread_id=thread_id, round_id=round_id, kind="note.folder.add", target={"folderId": folder_id},
        payload={"folderId": folder_id, "title": title.strip(), "parentId": parent_id}, rationale=rationale,
        base={"exists": False, "folderId": folder_id},
    )
    return _note_recorded(item)


def propose_note_folder_rename(package: str, thread_id: str, round_id: str, id: str, title: str, rationale: str) -> dict[str, Any]:
    if not title.strip():
        raise InvalidTarget("文件夹名字不能为空")
    work = load_work(package)
    folder = _note_folder_in_book(package, work, id)
    before = {"title": str(folder.get("title", ""))}
    if title.strip() == before["title"]:
        raise InvalidTarget("文件夹名字没有变化")
    item = append_item(
        package, thread_id=thread_id, round_id=round_id, kind="note.folder.rename", target={"folderId": id},
        payload={"folderId": id, "before": before, "after": {"title": title.strip()}}, rationale=rationale,
        base={"folderId": id, "before": before},
    )
    return _note_recorded(item)


def propose_note_folder_move(package: str, thread_id: str, round_id: str, id: str, parent_id: str | None, rationale: str) -> dict[str, Any]:
    """把文件夹挂到哪个文件夹下（`None` = 最外层）。不能挪进它自己或它下面的文件夹（同作者界面那一道，`notes.move_note_folder`）。"""
    work = load_work(package)
    folder = _note_folder_in_book(package, work, id)
    if parent_id is not None:
        _note_folder_in_book(package, work, parent_id)
        if parent_id in _note_folder_subtree(work, id):
            raise InvalidTarget("文件夹不能挪进它自己，也不能挪进它下面的文件夹")
    current = folder.get("parentId")
    if parent_id == current:
        raise InvalidTarget("这个文件夹已经在最外层了，挪完没有变化" if parent_id is None else "这个文件夹已经挂在那个文件夹下了，挪完没有变化")
    item = append_item(
        package, thread_id=thread_id, round_id=round_id, kind="note.folder.move", target={"folderId": id},
        payload={"folderId": id, "parentId": parent_id}, rationale=rationale,
        base={"exists": True, "folderId": id, "parentId": current},
    )
    return _note_recorded(item)


def propose_note_folder_remove(package: str, thread_id: str, round_id: str, id: str, rationale: str) -> dict[str, Any]:
    """删一个**空**文件夹（CONTROL 定）。里面还有笔记或子文件夹就拒，说清各有几个、先挪走或删掉。"""
    work = load_work(package)
    folder = _note_folder_in_book(package, work, id)
    notes = sum(1 for note in _items(work, "notes") if note.get("folderId") == id)
    subfolders = sum(1 for other in _items(work, "noteFolders") if other.get("parentId") == id)
    if notes or subfolders:
        raise InvalidTarget(
            f"这个文件夹里还有 {notes} 条笔记、{subfolders} 个子文件夹，删文件夹只对空文件夹开放。"
            "先用 propose_note 的 move / remove 把里面的笔记挪走或删掉，用 move_folder / remove_folder 把子文件夹挪走或删掉，"
            "作者采纳之后再删这个文件夹"
        )
    item = append_item(
        package, thread_id=thread_id, round_id=round_id, kind="note.folder.remove", target={"folderId": id},
        payload={}, rationale=rationale,
        base={"exists": True, "folderId": id, "title": str(folder.get("title", "")), "parentId": folder.get("parentId")},
    )
    return _note_recorded(item)


# 提议新建故事线没给颜色时，按现有线的条数轮流取。第一个是界面上新建线的默认色。
STORY_LINE_COLORS = ["#5b8def", "#b45309", "#0f766e", "#7c3aed", "#be123c", "#15803d"]
_HEX_COLOR = re.compile(r"#[0-9a-fA-F]{6}")


def _ordered(work: Mapping[str, Any], key: str) -> list[Mapping[str, Any]]:
    return sorted(_items(work, key), key=lambda row: int(row.get("position", 0)))


def _order_after(ids: list[str], moving: str, after_id: str | None) -> list[str]:
    rest = [item for item in ids if item != moving]
    rest.insert(0 if after_id is None else rest.index(after_id) + 1, moving)
    return rest


def _find(rows: list[Mapping[str, Any]], row_id: str | None) -> Mapping[str, Any] | None:
    return next((row for row in rows if row.get("id") == row_id), None)


def _line_template(spec: Any, existing: Sequence[Mapping[str, Any]] = ()) -> list[dict[str, Any]]:
    """AI 给的模板（预设名或字段表）铸成存库的字段表；不合规矩回 `InvalidTarget`（`field_templates.template_from_names` 那一句）。"""
    try:
        return field_templates.template_from_names(spec, existing)
    except field_templates.NamedValuesError as exc:
        raise InvalidTarget(str(exc)) from exc


def propose_story_line(
    package: str, thread_id: str, round_id: str, action: str, id: str | None,
    title: str | None, color: str | None, after_id: str | None, rationale: str,
    description: str | None = None, template: Any = None,
) -> dict[str, Any]:
    """Add, rename, reorder or remove a story line; removing one is only for an empty line.

    C2 B 步：add 可以带作用描述（`description`）和节点模板（`template`：预设名，或字段表 `[{name, type, options}]`，铸好 id 记进
    payload 的 `fields`）；`set_template` / `set_description` 改已有线的模板 / 作用描述，记成 `story_line.settings`。换模板要清掉节点上的
    值时，base 的 `impact` 记清掉几处，回话里说清。
    """
    work = load_work(package)
    lines = _ordered(work, "lines")
    ids = [str(line["id"]) for line in lines]
    impact_note = ""
    if action == "add":
        if id is not None:
            raise InvalidTarget("新增故事线不接受 id")
        if title is None or not title.strip():
            raise InvalidTarget("故事线标题不能为空")
        if after_id is not None and after_id not in ids:
            raise InvalidTarget(f"找不到要排在它后面的故事线「{after_id}」，用 list_story_lines 查")
        if color is not None and not _HEX_COLOR.fullmatch(color):
            raise InvalidTarget("color 要写成 #RRGGBB，如 #5b8def；不给就按调色板轮流分配")
        chosen = color if color is not None else STORY_LINE_COLORS[len(lines) % len(STORY_LINE_COLORS)]
        kind, target = "story_line.add", {"after_id": after_id}
        payload: dict[str, Any] = {
            "id": _new_ulid(), "title": title.strip(), "color": chosen,
            # 作用描述、节点模板（C2 B 步）：新记的总带这两格（空也带）。
            "description": (description or "").strip(), "fields": _line_template(template) if template is not None else [],
        }
        base: dict[str, Any] = {"siblings": ids}
    else:
        line = _find(lines, id)
        if id is None or line is None:
            raise InvalidTarget(f"找不到这条故事线「{id}」，用 list_story_lines 查")
        target = {"id": id}
        if action == "rename":
            if title is None or not title.strip():
                raise InvalidTarget("故事线标题不能为空")
            if title.strip() == line.get("title"):
                raise InvalidTarget("故事线标题没有变化")
            kind, payload, base = "story_line.rename", {"title": title.strip()}, {"exists": True, "title": line.get("title", "")}
        elif action == "move":
            if after_id == id:
                raise InvalidTarget("故事线不能排在自己后面")
            if after_id is not None and after_id not in ids:
                raise InvalidTarget(f"找不到要排在它后面的故事线「{after_id}」，用 list_story_lines 查")
            if _order_after(ids, id, after_id) == ids:
                raise InvalidTarget("挪完顺序没有变化")
            kind, payload, base = "story_line.move", {"after_id": after_id}, {"siblings": ids}
        elif action == "remove":
            nodes = sum(1 for node in _items(work, "nodes") if node.get("lineId", node.get("line_id")) == id)
            if nodes:
                raise InvalidTarget(
                    f"这条故事线下面还挂着 {nodes} 个计划节点，删线会连它们一起删掉。"
                    "先用 propose_plan_node 的 remove 删掉这些节点（或请作者挪到别的线上），再删线"
                )
            kind, payload = "story_line.remove", {}
            base = {
                "exists": True, "title": line.get("title", ""), "color": line.get("color", ""), "position": int(line.get("position", 0)),
                # 撤回照原样建回来，连作用描述、节点模板（C2 B 步）。
                "description": line.get("description", ""), "fields": list(line.get("fields") or []),
            }
        elif action in {"set_template", "set_description"}:
            current = list(line.get("fields") or [])
            settings_base = {"exists": True, "title": line.get("title", ""), "description": line.get("description", ""), "fields": current}
            if action == "set_description":
                if description is None:
                    raise InvalidTarget("set_description 要给 description：这条线管什么，整段替换；给空串是清掉")
                if description.strip() == line.get("description", ""):
                    raise InvalidTarget("作用描述没有变化")
                kind, payload, base = "story_line.settings", {"description": description.strip()}, settings_base
            else:
                if template is None:
                    raise InvalidTarget(
                        "set_template 要给 template：预设名（"
                        f"{' / '.join(str(preset['name']) for preset in field_templates.PRESETS)}），或者整份字段表 [{{name, type, options}}]；"
                        "给空数组 [] 是去掉模板"
                    )
                fields = _line_template(template, current)
                if fields == current:
                    raise InvalidTarget("节点模板没有变化（同名同类型的字段、同样的选项文字原样沿用）")
                holders = [
                    (str(node.get("id")), node.get("fieldValues") or {})
                    for node in _items(work, "nodes") if node.get("fieldValues")
                ]
                impact = field_templates.values_impact(current, fields, holders)
                kind, payload, base = "story_line.settings", {"fields": fields}, {**settings_base, "impact": impact}
                if impact["nodes"]:
                    # 删掉有值的字段 / 选项：提议里带着这个数（base.impact），回话里说清，模型要照这一句告诉作者。
                    impact_note = (
                        f"。采纳后会清掉 {impact['nodes']} 个节点上的值（{field_templates.impact_words(impact)}）：删掉的字段、选项上的值"
                        "跟着清掉，要向作者说清"
                    )
        else:
            raise InvalidTarget(f"故事线 action「{action}」不认识")
    item = append_item(package, thread_id=thread_id, round_id=round_id, kind=kind, target=target, payload=payload, rationale=rationale, base=base)
    message = f"已记入清单第 {item['position'] + 1} 条" + impact_note
    if kind == "story_line.add":
        # 新线的 id 说出来：同一轮里接着往它上面挂节点要用（C1 1.2）。
        message += f"。新故事线的 id 是 {payload['id']}：同一轮里可以接着用 propose_plan_node add 把节点挂到它上面（line_id 填它）"
        if payload["fields"]:
            # 节点模板说出来（C2 B 步）：挂上去的节点的 fields 要照这些字段名、选项文字填。
            message += f"，节点的 fields 照它的模板填：{field_templates.describe_fields(payload['fields'])}"
    return {"message": message, "item": item}


_CARD_KIND_WORDS = {"concept": "概念卡", "relation": "关系卡"}


def _card_impact_words(impact: Mapping[str, Any]) -> str:
    """改分类字段表要清掉的值说成一句：「「身份」3 张卡、「阵营」的选项「北衙」1 张卡」。没有影响是空串。"""
    parts = [f"「{item['name']}」{item['cards']} 张卡" for item in impact.get("fields", [])]
    parts += [f"「{item['fieldName']}」的选项「{item['label']}」{item['cards']} 张卡" for item in impact.get("options", [])]
    return "、".join(parts)


def propose_card_category(
    package: str, thread_id: str, round_id: str, action: str, kind: str | None, id: str | None,
    name: str | None, after_id: str | None, rationale: str,
    description: str | None = None, template: str | None = None, fields: Any = None,
) -> dict[str, Any]:
    """Add, rename, reorder or remove a card category, or change its description, body template or field list (author 10-14).

    同 `propose_story_line` 那一套：只记进清单，作者点「应用」才写进作品（前端照采纳记录调 `/card-categories`）。概念卡、关系卡两类分类
    都管（`kind`，新建时给；别的动作从分类 id 认）。删分类**只对一张卡都没用的分类开放**（CONTROL 定，同删线只对空线开放）。改字段表
    （`set_fields`）照故事线换模板的规矩：同名同类型的字段、同样文字的选项原样沿用 id（值不丢），别的算删了重建；删掉的字段 / 选项上
    已经填了的值跟着清掉，base 的 `impact` 记清掉几张卡（`card_categories.fields_impact`），回话里说清。
    """
    from .card_categories import fields_impact

    work = load_work(package)
    every = _items(work, "cardCategories")
    impact_note = ""
    target: dict[str, Any]
    payload: dict[str, Any]
    base: dict[str, Any]
    if action == "add":
        if id is not None:
            raise InvalidTarget("新建分类不接受 id")
        if kind not in _CARD_KIND_WORDS:
            raise InvalidTarget("新建分类要给 kind：concept（概念卡的分类）或 relation（关系卡的分类）")
        if name is None or not name.strip():
            raise InvalidTarget("分类名不能为空")
        siblings = sorted((row for row in every if row.get("kind") == kind), key=lambda row: int(row.get("position", 0)))
        ids = [str(row["id"]) for row in siblings]
        if any(str(row.get("name", "")) == name.strip() for row in siblings):
            raise InvalidTarget(f"{_CARD_KIND_WORDS[kind]}里已经有「{name.strip()}」这个分类了，用 list_card_categories 查")
        if after_id is not None and after_id not in ids:
            raise InvalidTarget(f"找不到要排在它后面的分类「{after_id}」（要是同一类的分类），用 list_card_categories 查")
        target = {"card_kind": kind, "after_id": after_id}
        payload = {
            "id": _new_ulid(), "name": name.strip(), "description": (description or "").strip(),
            # 正文模板原样（新建卡时正文照它填），只去掉首尾空白行。
            "template": (template or "").strip("\n"), "fields": _line_template(fields) if fields is not None else [],
        }
        item_kind, base = "card_category.add", {"siblings": ids}
    else:
        category = _find(list(every), id)
        if id is None or category is None:
            raise InvalidTarget(f"找不到这个分类「{id}」，用 list_card_categories 查（要的是分类的 id）")
        card_kind = str(category.get("kind"))
        if kind is not None and kind != card_kind:
            raise InvalidTarget(f"这个分类是{_CARD_KIND_WORDS.get(card_kind, card_kind)}的分类，kind 不用给或者给 {card_kind}")
        siblings = sorted((row for row in every if row.get("kind") == card_kind), key=lambda row: int(row.get("position", 0)))
        ids = [str(row["id"]) for row in siblings]
        cards = [card for card in _items(work, "concepts" if card_kind == "concept" else "relations")
                 if str(card.get("type", "")) == str(category.get("name", ""))]
        target = {"id": id, "card_kind": card_kind}
        current = {
            "exists": True, "name": category.get("name", ""), "description": category.get("description", ""),
            "template": category.get("template", ""), "fields": list(category.get("fields") or []),
        }
        if action == "rename":
            if name is None or not name.strip():
                raise InvalidTarget("分类名不能为空")
            if name.strip() == category.get("name"):
                raise InvalidTarget("分类名没有变化")
            if any(str(row.get("name", "")) == name.strip() for row in siblings if row.get("id") != id):
                raise InvalidTarget(f"{_CARD_KIND_WORDS.get(card_kind, card_kind)}里已经有「{name.strip()}」这个分类了")
            # 改名一起改：这一类里用旧名的卡跟着换成新名（`card_categories.update_category`），卡数记进 base，卡面说得出。
            item_kind, payload, base = "card_category.rename", {"name": name.strip()}, {"exists": True, "name": category.get("name", ""), "cards": len(cards)}
        elif action == "move":
            if after_id == id:
                raise InvalidTarget("分类不能排在自己后面")
            if after_id is not None and after_id not in ids:
                raise InvalidTarget(f"找不到要排在它后面的分类「{after_id}」（要是同一类的分类），用 list_card_categories 查")
            if _order_after(ids, id, after_id) == ids:
                raise InvalidTarget("挪完顺序没有变化")
            # 名字记进 base：历史里「应用变更前 · 分类「…」」、卡面说得出是哪个分类。
            item_kind, payload, base = "card_category.move", {"after_id": after_id}, {"siblings": ids, "name": category.get("name", "")}
        elif action == "remove":
            if cards:
                raise InvalidTarget(
                    f"还有 {len(cards)} 张卡在用「{category.get('name', '')}」这个分类，删分类会把它们都变成未分类。"
                    "先用 propose_card（概念卡）/ propose_relation（关系卡）的 set_type 把这些卡换到别的分类，再删"
                )
            # 撤回照原样建回来：名字、描述、正文模板、字段表、原来排第几。
            item_kind, payload, base = "card_category.remove", {}, {**current, "position": int(category.get("position", 0))}
        elif action == "set_description":
            if description is None:
                raise InvalidTarget("set_description 要给 description：这个分类是什么、收哪些卡，整段替换；给空串是清掉")
            if description.strip() == category.get("description", ""):
                raise InvalidTarget("分类描述没有变化")
            item_kind, payload, base = "card_category.settings", {"description": description.strip()}, current
        elif action == "set_template":
            if template is None:
                raise InvalidTarget("set_template 要给 template：新建这一类卡时正文先填成的那一段字，整段替换；给空串是去掉模板")
            if template.strip("\n") == category.get("template", ""):
                raise InvalidTarget("正文模板没有变化")
            item_kind, payload, base = "card_category.settings", {"template": template.strip("\n")}, current
        elif action == "set_fields":
            if fields is None:
                raise InvalidTarget(
                    "set_fields 要给 fields：整份字段表 [{name, type, options}]；同名同类型的字段、同样文字的选项原样沿用（值不丢），"
                    "给 [] 是去掉全部字段"
                )
            new_fields = _line_template(fields, current["fields"])
            if new_fields == current["fields"]:
                raise InvalidTarget("字段表没有变化（同名同类型的字段、同样的选项文字原样沿用）")
            try:
                impact = fields_impact(package, str(id), new_fields)
            except PackageError as exc:
                # 换了字段类型（不许）之类：照后端那一句说。
                raise InvalidTarget(f"字段表不合规矩：{exc}") from exc
            item_kind, payload, base = "card_category.settings", {"fields": new_fields}, {**current, "impact": impact}
            if impact["cards"]:
                # 删掉有值的字段 / 选项：提议里带着这个数（base.impact），回话里说清，模型要照这一句告诉作者。
                impact_note = (
                    f"。采纳后会清掉 {impact['cards']} 张卡上的值（{_card_impact_words(impact)}）：删掉的字段、选项上的值"
                    "跟着清掉，各时间点的也一起，要向作者说清"
                )
        else:
            raise InvalidTarget(f"分类 action「{action}」不认识")
    item = append_item(package, thread_id=thread_id, round_id=round_id, kind=item_kind, target=target, payload=payload, rationale=rationale, base=base)
    message = f"已记入清单第 {item['position'] + 1} 条" + impact_note
    if item_kind == "card_category.add":
        # 新分类的 id 说出来：同一轮里接着建卡、换分类时卡上写的是分类名，改它的设置要这个 id。
        message += f"。新分类的 id 是 {payload['id']}；卡上写分类名「{payload['name']}」就是它"
    return {"message": message, "item": item}


def propose_volume(
    package: str, thread_id: str, round_id: str, action: str, id: str | None,
    title: str | None, outline: str | None, after_id: str | None, rationale: str,
) -> dict[str, Any]:
    """Add, rename, reorder or remove a volume; removing one is only for an empty volume."""
    work = load_work(package)
    volumes = _ordered(work, "volumes")
    ids = [str(volume["id"]) for volume in volumes]
    if action == "add":
        if id is not None:
            raise InvalidTarget("新增卷不接受 id")
        if title is None or not title.strip():
            raise InvalidTarget("卷名不能为空")
        if after_id is not None and after_id not in ids:
            _raise_if_pending(package, "volume", after_id)
            raise InvalidTarget(f"找不到要排在它后面的卷「{after_id}」，卷 id 在 list_chapters 回包的 volumes 里")
        volume_id = _new_ulid()
        kind, target = "volume.add", {"afterId": after_id}
        payload: dict[str, Any] = {"volumeId": volume_id, "afterId": after_id, "title": title.strip(), "outline": outline or ""}
        base: dict[str, Any] = {"siblings": ids}
    else:
        volume = _find(volumes, id)
        if id is None or volume is None:
            _raise_if_pending(package, "volume", id)
            raise InvalidTarget(f"找不到这一卷「{id}」，卷 id 在 list_chapters 回包的 volumes 里")
        target = {"volumeId": id}
        if action == "rename":
            if title is None or not title.strip():
                raise InvalidTarget("卷名不能为空")
            if title.strip() == volume.get("title"):
                raise InvalidTarget("卷名没有变化")
            kind, payload, base = "volume.rename", {"volumeId": id, "title": title.strip()}, {"exists": True, "title": volume.get("title", "")}
        elif action == "move":
            if after_id == id:
                raise InvalidTarget("卷不能排在自己后面")
            if after_id is not None and after_id not in ids:
                _raise_if_pending(package, "volume", after_id)
                raise InvalidTarget(f"找不到要排在它后面的卷「{after_id}」，卷 id 在 list_chapters 回包的 volumes 里")
            if _order_after(ids, id, after_id) == ids:
                raise InvalidTarget("挪完顺序没有变化")
            kind, payload, base = "volume.move", {"volumeId": id, "afterId": after_id}, {"siblings": ids}
        elif action == "remove":
            chapters = sum(1 for chapter in _items(work, "chapters") if chapter.get("volumeId") == id)
            if chapters:
                raise InvalidTarget(f"这一卷里还有 {chapters} 章，删卷之前先用 propose_chapter 的 move 把这些章挪出去")
            kind, payload = "volume.remove", {"volumeId": id}
            base = {"exists": True, "title": volume.get("title", ""), "outline": volume.get("outline", ""), "position": int(volume.get("position", 0))}
        else:
            raise InvalidTarget(f"卷 action「{action}」不认识")
    item = append_item(package, thread_id=thread_id, round_id=round_id, kind=kind, target=target, payload=payload, rationale=rationale, base=base)
    return {"message": f"已记入清单第 {item['position'] + 1} 条", "item": item}


# scope -> (work collection, 名字, change kind, target key)
OUTLINE_SCOPES: dict[str, tuple[str, str, str, str]] = {
    "chapter": ("chapters", "章", "chapter.outline", "chapter_id"),
    "volume": ("volumes", "卷", "volume.outline", "volume_id"),
}


def propose_outline(
    package: str, thread_id: str, round_id: str, scope: str, id: str, outline: str, rationale: str,
) -> dict[str, Any]:
    """Replace an existing chapter's or volume's outline; adding a chapter carries its own."""
    if scope not in OUTLINE_SCOPES:
        raise InvalidTarget(f"scope 只能是 chapter（改章纲）或 volume（改卷纲），「{scope}」不认识")
    work = load_work(package)
    collection, label, kind, target_key = OUTLINE_SCOPES[scope]
    owner = next((row for row in _items(work, collection) if row.get("id") == id), None)
    if owner is None:
        # 还没采纳的新卷 / 新章：scope 写对写错都先说它（写错了 scope 的，那一句也说清了它是卷还是章）。
        _raise_if_pending(package, scope, id)
        _raise_if_pending(package, "volume" if scope == "chapter" else "chapter", id)
        other = "volume" if scope == "chapter" else "chapter"
        other_collection, other_label, _, _ = OUTLINE_SCOPES[other]
        if any(row.get("id") == id for row in _items(work, other_collection)):
            raise InvalidTarget(f"「{id}」是{other_label}不是{label}：改{other_label}纲 scope 要写 {other}")
        raise InvalidTarget(f"找不到这一{label}「{id}」：章 id 和卷 id 都在 list_chapters 的回包里（卷在 volumes 里）")
    if outline == str(owner.get("outline", "")):
        raise InvalidTarget(f"{label}纲没有变化")
    target = {target_key: id}
    item = append_item(
        package, thread_id=thread_id, round_id=round_id, kind=kind, target=target,
        payload={"outline": outline}, rationale=rationale, base=proposal_base(package, kind, target),
    )
    return {"message": f"已记入清单第 {item['position'] + 1} 条", "item": item}


def propose_writing_rule(
    package: str, thread_id: str, round_id: str, text: str, rationale: str, scope: Sequence[str] | None = None,
) -> dict[str, Any]:
    """提议新增写作守则，只写入变更清单，不修改作品。`scope`：适用范围（`rule_scopes`），不给 / 空 = 全部——全部时 payload 里不带这一格
    （和加这一格之前的提议一个样）。"""
    normalized = " ".join(text.split())
    if not normalized:
        return {"error": "invalid_target", "reason": "守则正文不能为空"}
    picked = _rule_scope_arg(scope)
    rule_id = _new_ulid()
    payload: dict[str, Any] = {"ruleId": rule_id, "text": text, **({"scope": picked} if picked else {})}
    item = append_item(package, thread_id=thread_id, round_id=round_id, kind="writing.rule.add", target={"ruleId": rule_id, "text": normalized}, payload=payload, rationale=rationale, base={"exists": False, "ruleId": rule_id})
    return {"message": f"已记入清单第 {item['position'] + 1} 条", "item": item}


# ---------------------------------------------------------------------------
# 写作守则改字 / 停用启用 / 删，改书名（F 单，作者 10-15：「建议做的全做」）。~~AI 只能加一条守则，改不了书名~~：作者那一侧有
# `PATCH /writing-rules/{id}`（正文、启用）、`DELETE /writing-rules/{id}`、`PATCH /work`（书名），现在 AI 都能提，照参考资料那几样：只记进
# 清单，作者点「应用」时前端照作者界面那几条路写，再把采纳记录交给 `change_set.update_status` 逐格核。
#
# - 走稿子那一族（record 形状）：普通的 `append_item`、自己写 base、键一律驼峰；不进结构族那几样。
# - 提议那一刻就拒（`InvalidTarget`）：守则找不到（是这条对话里刚提议、还没采纳的新守则时说清先采纳那一条，`_raise_if_pending`）；改的正文
#   空、改完和现在一样（空白折叠后比）；停用 / 启用已经是那个状态；书名空、和现在一样。
# - 存的字和库里一个样：改的正文、新书名都 strip 过（同 `writing_rules._text` 存进库的样子），前端撤回时拿 `after` 和现在的比相等。
# - **删的撤回 = `POST /writing-rules` 照记录建回来**（同 id、正文、启用、createdAt、updatedAt、sourceChangeItemId；守则按 `created_at, id`
#   排，时刻放回去位置就回去了）。建守则那条路收任何 id，样例书、导入来的守则都放得回去，所以不像参考资料那样挑 id。
# ---------------------------------------------------------------------------


def _rule_scope_arg(scope: Sequence[str] | None) -> list[str]:
    """AI 给的适用范围：四档的键（`rule_scopes`），不认识的拒（`InvalidTarget`，说清四档是哪几个）。"""
    try:
        return normalize_scope(scope)
    except RuleScopeError as exc:
        raise InvalidTarget(str(exc)) from exc


def _rule_head(text: str) -> str:
    """守则在回话里的叫法：正文头 24 个字（空白压成一个，同 `_proposal_target_name`）。"""
    flat = " ".join(text.split())
    return flat if len(flat) <= 24 else flat[:24] + "…"


def _rule_in_book(package: str, rule_id: str) -> Mapping[str, Any]:
    rule = next((row for row in load_writing_rules(package) if row.get("id") == rule_id), None)
    if rule is None:
        _raise_if_pending(package, "writing_rule", rule_id)
        raise InvalidTarget(f"找不到写作守则「{rule_id}」：守则 id 用 read_writing_rules 查，启用的在 rules 里、停用的在 disabled 里")
    return rule


def _rule_base(rule: Mapping[str, Any]) -> dict[str, Any]:
    return {"exists": True, "text": str(rule.get("text", "")), "enabled": bool(rule.get("enabled"))}


def propose_writing_rule_edit(package: str, thread_id: str, round_id: str, rule_id: str, text: str, rationale: str) -> dict[str, Any]:
    """改一条守则的正文（整条替换）。payload 的 before / after 恰好一格 `text`；base 记提议那一刻的正文和启用。"""
    cleaned = text.strip()
    if not cleaned:
        raise InvalidTarget("守则正文不能为空：text 写改完之后的整条守则")
    rule = _rule_in_book(package, rule_id)
    current = str(rule.get("text", ""))
    if " ".join(cleaned.split()) == " ".join(current.split()):
        raise InvalidTarget(f"守则「{_rule_head(current)}」改完和现在一样（空白不算），没有改动")
    item = append_item(
        package, thread_id=thread_id, round_id=round_id, kind="writing.rule.edit", target={"ruleId": rule_id},
        payload={"ruleId": rule_id, "before": {"text": current}, "after": {"text": cleaned}}, rationale=rationale,
        base=_rule_base(rule),
    )
    return {"message": f"已记入清单第 {item['position'] + 1} 条", "item": item}


def propose_writing_rule_set_enabled(
    package: str, thread_id: str, round_id: str, rule_id: str, enabled: bool, rationale: str,
) -> dict[str, Any]:
    """停用 / 启用一条守则。payload 的 before / after 恰好一格 `enabled`；已经是那个状态就拒。"""
    rule = _rule_in_book(package, rule_id)
    current = bool(rule.get("enabled"))
    if current == enabled:
        state = "启用" if enabled else "停用"
        raise InvalidTarget(f"守则「{_rule_head(str(rule.get('text', '')))}」已经是{state}的，没有改动")
    item = append_item(
        package, thread_id=thread_id, round_id=round_id, kind="writing.rule.edit", target={"ruleId": rule_id},
        payload={"ruleId": rule_id, "before": {"enabled": current}, "after": {"enabled": enabled}}, rationale=rationale,
        base=_rule_base(rule),
    )
    return {"message": f"已记入清单第 {item['position'] + 1} 条", "item": item}


def propose_writing_rule_set_scope(
    package: str, thread_id: str, round_id: str, rule_id: str, scope: Sequence[str], rationale: str,
) -> dict[str, Any]:
    """改一条守则的适用范围（整份替换，空 = 全部）。payload 的 before / after 恰好一格 `scope`；和现在一样就拒。"""
    picked = _rule_scope_arg(scope)
    rule = _rule_in_book(package, rule_id)
    current = rule_scope(rule)
    if current == picked:
        raise InvalidTarget(f"守则「{_rule_head(str(rule.get('text', '')))}」的适用范围已经是「{scope_label(current)}」，没有改动")
    item = append_item(
        package, thread_id=thread_id, round_id=round_id, kind="writing.rule.edit", target={"ruleId": rule_id},
        payload={"ruleId": rule_id, "before": {"scope": current}, "after": {"scope": picked}}, rationale=rationale,
        base={**_rule_base(rule), "scope": current},
    )
    return {"message": f"已记入清单第 {item['position'] + 1} 条", "item": item}


def propose_writing_rule_remove(package: str, thread_id: str, round_id: str, rule_id: str, rationale: str) -> dict[str, Any]:
    """删一条守则。base 记删之前的样子（正文、启用、两个时刻、来自哪一条提议、适用范围）：卡上画删了什么；撤回照采纳记录那一份一样不少地建回来。"""
    rule = _rule_in_book(package, rule_id)
    base = {
        **_rule_base(rule), "createdAt": rule.get("createdAt"), "updatedAt": rule.get("updatedAt"),
        "sourceChangeItemId": rule.get("sourceChangeItemId"), "scope": rule_scope(rule),
    }
    item = append_item(
        package, thread_id=thread_id, round_id=round_id, kind="writing.rule.remove", target={"ruleId": rule_id},
        payload={"ruleId": rule_id}, rationale=rationale, base=base,
    )
    return {"message": f"已记入清单第 {item['position'] + 1} 条", "item": item}


def _work_title(package: str) -> str:
    with open_package(package) as conn:
        row = conn.execute("SELECT title FROM work WHERE id=1").fetchone()
    if row is None:
        raise PackageError("package has no work record")
    return str(row[0])


def propose_work_title(package: str, thread_id: str, round_id: str, title: str, rationale: str) -> dict[str, Any]:
    """改书名。全书只有一个书名，target 是空的（几个书名提议互为候选）；base 记提议那一刻的书名，卡上画「书名：旧 → 新」。"""
    cleaned = title.strip()
    if not cleaned:
        raise InvalidTarget("书名不能为空：title 写改完之后的整个书名")
    current = _work_title(package)
    if cleaned == current:
        raise InvalidTarget(f"书名已经是「{current}」了，没有改动")
    item = append_item(
        package, thread_id=thread_id, round_id=round_id, kind="work.title", target={},
        payload={"title": cleaned}, rationale=rationale, base={"exists": True, "title": current},
    )
    return {"message": f"已记入清单第 {item['position'] + 1} 条：书名「{current}」改成「{cleaned}」", "item": item}

TEXT_PROPOSAL_HEAD_LENGTH = 12
PARAGRAPH_TEXTS = "paragraph_texts"
"""替换 / 删除第 N–M 段的提议，`target` 里那一格：第 N 到 M 段每一段的整段原文（不带段号标记），和 `head`、段号同一套坐标（作者 11-03 定 D-1，
形状见 `contracts/no-overwrite.json` 的 `paragraphTexts`）。`head` 留着：老前端、老条目还认它。"""


def head_matches(head: str, current: str) -> bool:
    """`head` 和那一段现在开头的 `TEXT_PROPOSAL_HEAD_LENGTH` 个字（`current`）对不对得上。照 read_chapter 那一条原样抄的 head 会带着行首的段号标记
    （`[76] …`，单子 order-be-paragraph-markers）：摘掉再比。带着标记抄满 12 个字时，标记占了几个字、剩下的不到 12 个：那一段以它开头就算对上（采纳时
    前端也是按开头比，`headFits`）。段号核对（`_paragraph_address_target`）和正文模型那一路找段（`writer.placed_on_book`）用的是这一份。"""
    marked = PARAGRAPH_MARKER.match(head) is not None
    head = without_marker(head)
    return head == current or (marked and head != "" and current.startswith(head))


class SeenParagraphs:
    """这一轮 AI 读到的每一章（`AgentDeps.seen`，作者 11-03 定 D-1，H1 第 (b) 条）：按 read_chapter 给它的段号（叠着这条对话里还没采纳的提议），
    每一段它看到的是什么字，没看到的那一段是 `None`。

    记「替换 / 删除第 N–M 段」之前拿它比现在的那几段（`propose_text_change`）：~~只核第 N 段开头~~——一轮跑着时作者接着写同一章，AI 照它读到的
    旧稿改写，开头没动就记进去了，采纳时盖掉作者刚写的。对不上就退回、给这几段现在的全文（`stale_span_refusal`）。

    - 只记这一轮。~~这一轮没读过这一章的不比（照旧只核 `head`）~~：AI 凭上一轮读到的稿子提，两轮之间作者改了段尾，照样记进去，原文那一格记的是
      作者的新字，采纳时比不出（H1 报告「留下的口子」第 1 条）。现在这一轮没读到那几段的也退回、给现在的全文（CONTROL 11-03 定：不跨轮存，最多多
      一来回）。
    - 按段号比，不按「看过这几个字」比：AI 的改写是对着它看到的第 N 段写的，作者在前面插了一段，现在的第 N 段就是另一段字。
    - AI 自己记下一条（`wrote`），它知道叠完是什么样，照样挪；说不清叠完是什么样的（抄原文的老写法、正文模型写的那一段）这一章一段都不算看过
      （`forget`），下一次照它提的就先退回、给全文。
    - read_chapter 在事件循环上调、提议工具在线程里调：拿锁。"""

    def __init__(self) -> None:
        self._chapters: dict[str, list[str | None]] = {}
        self._lock = threading.Lock()

    def read(self, chapter_id: str, paragraphs: Sequence[str], start: int, end: int) -> None:
        """AI 读到了 `paragraphs`（这一章此刻的全部段落）里下标 [start, end) 那几段。之前读到的、到现在同一个段号上一个字没变的照旧算看过。"""
        with self._lock:
            old = self._chapters.get(chapter_id)
            self._chapters[chapter_id] = [
                text if start <= at < end or (old is not None and at < len(old) and old[at] == text) else None
                for at, text in enumerate(paragraphs)
            ]

    def shown(self, chapter_id: str, paragraphs: Sequence[str], first: int, last: int) -> None:
        """退回那一句把第 first–last 段（1 起）现在的全文给了 AI：这几段算看过（这一轮没读过这一章的，从这几段记起）。
        ~~这一轮没读过这一章的不记（同 `stale`，不比）~~。"""
        self.read(chapter_id, paragraphs, first - 1, last)

    def stale(self, chapter_id: str, paragraphs: Sequence[str], first: int, last: int) -> str | None:
        """第 first–last 段（1 起）AI 这一轮读到的和现在的比：都一样 `None`；有一段读到的和现在的不一样 `"changed"`；有一段没读到（这一轮没读过
        这一章、读的那一截没盖到、出了它读到的那一份）`"unread"`。~~这一轮没读过这一章：`False`，不比~~。"""
        with self._lock:
            view = self._chapters.get(chapter_id, [])
            pairs = [(view[at] if at < len(view) else None, paragraphs[at] if at < len(paragraphs) else None) for at in range(first - 1, last)]
        if any(old is not None and old != now for old, now in pairs):
            return "changed"
        return "unread" if any(old is None for old, _ in pairs) else None

    def wrote(self, chapter_id: str, form: str, low: int, high: int, new_paragraphs: Sequence[str]) -> None:
        """AI 自己记下了一条按段号的（`form` 同 `_paragraph_forms`，段号是它给的那一套）：叠完以后它看到的就是挪过的那一份。"""
        with self._lock:
            view = self._chapters.get(chapter_id)
            if view is None:
                return
            added: list[str | None] = list(new_paragraphs)
            if form == "after":
                self._chapters[chapter_id] = [*view[:low], *added, *view[low:]]
            elif form == "replace":
                self._chapters[chapter_id] = [*view[:low - 1], *added, *view[high:]]
            else:
                self._chapters[chapter_id] = [*view[:low - 1], *view[high:]]

    def forget(self, chapter_id: str) -> None:
        """这一章叠完是什么样说不清了：一段都不算看过，同这一轮没读过（~~这一轮没读过的照旧不比~~）。"""
        with self._lock:
            self._chapters.pop(chapter_id, None)


def _span_lines(paragraphs: Sequence[str], first: int, last: int) -> str:
    """第 first–last 段（1 起）现在的全文，一段一行、行首标段号（同 read_chapter）。"""
    return "\n".join(mark_paragraph(number, paragraphs[number - 1]) for number in range(first, min(last, len(paragraphs)) + 1))


STALE_SPAN = (
    "{span}在你读过之后改过了（作者这一轮里接着写了，或者别的对话里的提议写进了作品），没记。这几段现在是：\n{text}\n"
    "照现在的这几段重写再提一次（段号、head 照上面的）；删的话先看一眼还删不删。"
)
"""记「替换 / 删除第 N–M 段」时，AI 读到的那几段和现在的不一样（`SeenParagraphs.stale`）：给现在的全文，不只给开头让它照抄（作者 11-03 定 D-1）。
括号里那半句（单子 order-dual-run，作者 11-16「不同对话可以同时回答」）：改的不一定是作者，也可能是别的对话那一轮采纳了、作者在卡上点了「应用」；
~~只说「作者这一轮里接着写了」~~——模型会照它跟作者说「你刚改了这一段」。"""

UNREAD_SPAN = (
    "{span}这一轮你还没读过（上一轮之后作者或者别的对话可能改过），没记。这几段现在是：\n{text}\n"
    "照现在的这几段重写再提一次（段号、head 照上面的）；删的话先看一眼还删不删。"
)
"""同 `STALE_SPAN`，那几段这一轮 AI 没读到（`SeenParagraphs.stale` 回 `"unread"`，CONTROL 11-03 堵 H1 口子 1）：不说「改过了」，它可能没改。"""


def stale_span_refusal(
    seen: SeenParagraphs, chapter_id: str, paragraphs: Sequence[str], target: Mapping[str, Any],
) -> dict[str, str] | None:
    """`target`（段号是 AI 给的那一套）要换掉 / 删掉的那几段，AI 读到的和现在的（`paragraphs`）不一样、或者这一轮没读到：回退回那一格，这几段
    算看过了（照退回重提就记得进去）。一样、插入那一种：`None`。~~这一轮没读过这一章：`None`~~。"""
    forms = _paragraph_forms(target)
    if len(forms) != 1 or forms[0][0] == "after":
        return None
    _, first, last = forms[0]
    why = seen.stale(chapter_id, paragraphs, first, last)
    if why is None:
        return None
    seen.shown(chapter_id, paragraphs, first, last)
    refusal = STALE_SPAN if why == "changed" else UNREAD_SPAN
    return {"error": "invalid_target",
            "message": refusal.format(span=_paragraph_words(first, last), text=_span_lines(paragraphs, first, last))}


def _paragraph_address_target(
    paragraphs: list[str], *, after_paragraph: int | None,
    replace_from: int | None, replace_to: int | None,
    delete_from: int | None, delete_to: int | None, head: str | None,
    shown: Callable[[int, int], None] | None = None,
) -> tuple[str, dict[str, Any]] | dict[str, str] | None:
    actions = (
        after_paragraph is not None,
        replace_from is not None or replace_to is not None,
        delete_from is not None or delete_to is not None,
    )
    if sum(actions) == 0:
        return None
    if sum(actions) != 1 or head is None:
        return {"error": "invalid_target", "message": "段落定位只能写一种动作，并且必须带 head"}
    # 照 read_chapter 那一条原样抄的 head 会带着行首的段号标记：摘掉再比（`head_matches`）、记下的也是摘掉以后的。
    given = head
    head = without_marker(head)

    count = len(paragraphs)
    if after_paragraph is not None:
        if not 0 <= after_paragraph <= count:
            return {"error": "invalid_target", "message": f"这一章只有 {count} 段，先重读这一章"}
        paragraph_number = last = after_paragraph
        target = {"after_paragraph": after_paragraph, "head": head}
        kind = "text.insert"
    else:
        start = replace_from if replace_from is not None else delete_from
        end = replace_to if replace_to is not None else delete_to
        if start is not None and end is not None and start > end:
            return {"error": "invalid_target", "message": "这一章的段落范围倒置了，先重读这一章"}
        if start is None or end is None or start < 1 or end > count:
            return {"error": "invalid_target", "message": f"这一章只有 {count} 段，先重读这一章"}
        paragraph_number, last = start, end
        # 第 N–M 段每一段的原文（`PARAGRAPH_TEXTS`，作者 11-03 定 D-1）：~~只记 `head`~~——作者事后改了 N–M 里的字、在中间插了一段，采纳照样
        # 「能应用」，作者的字没了。这几段就是 AI 读到、要换掉 / 删掉的那几段，坐标同 `head`。
        if replace_from is not None:
            target = {"replace_from": start, "replace_to": end, "head": head, PARAGRAPH_TEXTS: paragraphs[start - 1:end]}
        else:
            target = {"delete_from": start, "delete_to": end, "head": head, PARAGRAPH_TEXTS: paragraphs[start - 1:end]}
        kind = "text.replace"

    current_head = "" if paragraph_number == 0 else paragraphs[paragraph_number - 1][:TEXT_PROPOSAL_HEAD_LENGTH]
    if not head_matches(given, current_head):
        message = f"第 {paragraph_number} 段现在开头是『{current_head}』，和你给的『{head}』不一样"
        if paragraph_number == 0:
            return {"error": "invalid_target", "message": f"{message}，先重读这一章"}
        # 段号挪了（作者在前面插了一段……）也给这几段现在的全文（作者 11-03 定 D-1）：~~只说现在的开头~~——AI 照抄那个开头再提一次，旧稿的改写就
        # 记到另一段字上了。开头那半句不动：`writer.author_reason` 照它认。
        if shown is not None:
            shown(paragraph_number, last)
        return {"error": "invalid_target", "message": (
            f"{message}，没记。{_paragraph_words(paragraph_number, last)}现在是：\n{_span_lines(paragraphs, paragraph_number, last)}\n"
            "照现在的这几段重写再提一次（段号、head 照上面的），或者先重读这一章"
        )}
    return kind, target


def _text_chapter(work: Mapping[str, Any], package: str, chapter_id: str) -> Mapping[str, Any]:
    chapter = next((c for c in _items(work, "chapters") if c.get("id") == chapter_id), None)
    if chapter is None:
        _raise_if_pending(package, "chapter", chapter_id)
        raise InvalidTarget(f"找不到章节「{chapter_id}」")
    return chapter


def _merged_chapter_text(
    work: Mapping[str, Any], package: str, thread_id: str, chapter_id: str,
) -> tuple[str, dict[str, ParagraphOrigins | None]]:
    """这一章叠上这条对话里还没采纳的提议以后的正文（read_chapter 给 AI 的那一份），和 `book_lock_target` 要的那张表。"""
    merged, _, origins = _merged_work_and_origins(work, package, thread_id)
    chapter = next((one for one in _items(merged, "chapters") if one.get("id") == chapter_id), None)
    return str((chapter or {}).get("text", "")), origins


class TextAddress(NamedTuple):
    """`text_address` 核过的一处：要记的那一条（`kind`、`target`），和量锁用的那一份（`book_lock_target`）。"""
    kind: str
    target: dict[str, Any]
    lock_target: Mapping[str, Any]
    lock_unmapped: bool


def text_address(
    package: str, thread_id: str, chapter_id: str, *, after_paragraph: int | None = None,
    replace_from: int | None = None, replace_to: int | None = None, head: str | None = None,
) -> TextAddress | dict[str, str]:
    """按段号写正文（插在第几段后面 / 换掉第几到第几段）记进清单之前那一道核对：章在不在（不在抛 `InvalidTarget`）、段号和 `head` 对不对，
    对得上交回 `TextAddress`（同 `propose_text_change` 要记的那一条），对不上交回报错那一格（同 `propose_text_change` 回的那一句）。
    段号同 `propose_text_change`，核的是叠着这条对话里还没采纳的提议的那一份。
    `write_prose` 调正文模型之前先核这一道，不白花钱；真记的时候 `propose_text_change` 照样再核一遍。正文模型那一路对不上的不退回：
    `writer.placed_on_book` 先对着现在的书放好（单子 order-be-writer-auto-resolve），放好的那一份再过这一道。"""
    work = load_work(package)
    chapter = _text_chapter(work, package, chapter_id)
    merged_text, origins = _merged_chapter_text(work, package, thread_id, chapter_id)
    addressed = _paragraph_address_target(
        _addressable_paragraphs(merged_text),
        after_paragraph=after_paragraph, replace_from=replace_from, replace_to=replace_to,
        delete_from=None, delete_to=None, head=head,
    )
    if addressed is None:
        return {"error": "invalid_target", "message": "段落定位只能写一种动作，并且必须带 head"}
    if isinstance(addressed, dict):
        return addressed
    kind, paragraph_target = addressed
    target = {"chapter_id": chapter_id, "anchor": "", **paragraph_target}
    lock_target, unmapped = book_lock_target(str(chapter.get("text", "")), origins, target)
    return TextAddress(kind, target, lock_target, unmapped)


# ---------------------------------------------------------------------------
# AI 写进正文的字：段与段之间照这一章的样子排（作者 11-19，单子 order-ai-text-noblank）
# ---------------------------------------------------------------------------
# 作者 11-19：导入以后段与段之间不留空行，改由文本设置里「段落间显示空行」显示；AI 提议写进正文的字「两处都去掉」。改老书里本来就有空行的那几段，
# 作者选「看这一章原来的样子」（~~一律去掉~~）：这一章段间本来有空行，AI 写进去的也照这一章排（段间正好一个空行、插在段间的前后也空一行，逐字对照
# 不出现「删了换行」）；没空行的章和新的一章才去掉。一章里始终是一种样子。
# 在收提议那一刻排好（`propose_text_change`、`propose_chapter_add`，正文模型那一路 `writer.record_prose` 也走这两个），存进清单的就是排好的那一份：
# 卡上的预览和逐字对照、live、前端采纳落点、采纳记录、叠着待定提议的 read_chapter 都读它。已经记下、还没采纳的老提议不动（同「已有的书不动」）。

PROSE_SPACED_NOTE = "；段与段之间照这一章的样子空一行（这一章段间有空行）"
PROSE_PLAIN_NOTE = "；段与段之间的空行去掉了（这一章一段一行，不空行）"
NEW_CHAPTER_PLAIN_NOTE = "；段与段之间的空行去掉了（新的一章一段一行）"
"""排过以后和 AI 写的不一样时，「已记入清单第 N 条」后面接的那半句：AI 下一次照自己写的抄原文、数段号时心里有数。"""

EMPTY_PROSE = "new_text 去掉空行以后是空的，没记：插入、替换要给正文；要删掉这几段用 delete_range"
BLANK_LEFT = "这样换完会在书里留下空行（换掉的是整段，前后都还有别的段），没记：要删掉整段用 delete_range"
"""排过以后插进去 / 换进去的是空的（插个空串、整段换成空串都会在书里留下一个空行），退回的那两句。"""


def _unified_breaks(text: str) -> str:
    return text.replace("\r\n", "\n").replace("\r", "\n")


def chapter_spaced(text: str) -> bool:
    """这一章是不是「段间空行」的样子（作者 11-19 选「看这一章原来的样子」）：数相邻两段之间的接缝——两行有字的行中间夹着几行空行（空行同
    `text_metrics.is_blank_line`，只有全角空格、不换行空格的行也算）。空了行的接缝比没空的多才算；一样多、没有接缝（空章、只有一段）都算不空行。
    只看这一章此刻在书里的正文；已经混着的章按这一条落一边。"""
    spaced = plain = 0
    gap: int | None = None
    for line in _unified_breaks(text).split("\n"):
        if is_blank_line(line):
            if gap is not None:
                gap += 1
            continue
        if gap is not None:
            spaced, plain = (spaced + 1, plain) if gap else (spaced, plain + 1)
        gap = 0
    return spaced > plain


def _breaks_before(text: str, at: int) -> int | None:
    """`text[:at]` 末尾连着的那一串空白里有几个换行；再往前一个字都没有了（到了章首）是 `None`。"""
    start = at
    while start > 0 and is_blank_char(text[start - 1]):
        start -= 1
    return None if start == 0 else text[start:at].count("\n")


def _breaks_after(text: str, at: int) -> int | None:
    """`text[at:]` 开头连着的那一串空白里有几个换行；再往后一个字都没有了（到了章尾）是 `None`。"""
    end = at
    while end < len(text) and is_blank_char(text[end]):
        end += 1
    return None if end == len(text) else text[at:end].count("\n")


def paragraph_prose(text: str, gap: int, *, lead: int = 0, tail: int = 0) -> str:
    """按段落写进去的那一截（插在第 N 段后 / 换掉第 N–M 段 / 新的一章）：空行整行去掉，有字的行原样（行首行尾不动），段与段之间 `gap` 个换行
    （2 是空一行，1 是一段一行）；头上补 `lead` 个、尾上补 `tail` 个换行（插在段间那一块和前后两段之间的接缝，落点自己已经补的那一个不算）。一行字
    都没有交回空串。"""
    kept = [line for line in _unified_breaks(text).split("\n") if not is_blank_line(line)]
    return "\n" * lead + ("\n" * gap).join(kept) + "\n" * tail if kept else ""


def edge_prose(text: str, gap: int, before: int | None, after: int | None) -> str:
    """落在任意位置的那一截（抄原文换掉的 replace_exact、不带段号追加在章末的插入）：可以落在一段中间，头尾的换行是分段用的，不能一刀切。
    `before` / `after` 是落点前后书里已经连着几个换行（`_breaks_before` / `_breaks_after`，`None` 是那一头到了章首 / 章尾）。

    - 没有换行：原样（换几个字、补半句，跟分段无关）；
    - 空行整行去掉，有字的行原样，段与段之间 `gap` 个换行；
    - 头上（尾上）写了换行：那一头的接缝凑够 `gap` 个——书里已经有的算进去，到了章首 / 章尾就不要。把段中间的「他」换成「\\n\\n他」是要从这里另起
      一段：不空行的章里进书是一个换行，空行的章里是一个空行；~~头尾的换行全去掉~~（分段跟着没了）；
    - 一行字都没有、只写了换行：两头都有字时凑一个接缝，不然交回空串。"""
    unified = _unified_breaks(text)
    if "\n" not in unified:
        return text
    lines = unified.split("\n")
    kept = [line for line in lines if not is_blank_line(line)]
    if not kept:
        return "" if before is None or after is None else "\n" * max(gap - before - after, 0)
    lead = max(gap - before, 0) if is_blank_line(lines[0]) and before is not None else 0
    tail = max(gap - after, 0) if is_blank_line(lines[-1]) and after is not None else 0
    return "\n" * lead + ("\n" * gap).join(kept) + "\n" * tail


def _anchor_by_lines(text: str, exact: str) -> str | None:
    """抄的原文跨了几段、和书里只差在段与段之间隔了几个空行（AI 照它自己那次写的、带空行的字抄，书里已经排成一段一行；或者反过来，老书段间有空行、
    它抄的时候漏了）：按段再找一遍，交回书里那一截原文；找不到、不止一处是 `None`。同划节拍范围那一道（`_beat_range_span`，作者 11-14）：两边都按行切、
    丢掉空行，在书里有字的那几行里找连续这几行——中间几行整行相等，第一行对得上书里那一行的行尾，最后一行对得上行首；恰好一处才认。"""
    wanted = [line for line in _unified_breaks(exact).split("\n") if not is_blank_line(line)]
    if len(wanted) < 2:
        return None
    spans: list[tuple[int, int]] = []
    at = 0
    for line in text.split("\n"):
        if not is_blank_line(line):
            spans.append((at, at + len(line)))
        at += len(line) + 1
    rows = [text[start:end] for start, end in spans]
    count = len(wanted)
    hits = [
        (spans[index][1] - len(wanted[0]), spans[index + count - 1][0] + len(wanted[-1]))
        for index in range(len(rows) - count + 1)
        if rows[index].endswith(wanted[0]) and rows[index + 1:index + count - 1] == wanted[1:-1]
        and rows[index + count - 1].startswith(wanted[-1])
    ]
    if len(hits) != 1:
        return None
    found = text[hits[0][0]:hits[0][1]]
    return found if text.count(found) == 1 else None


def _exact_anchor(text: str, exact: str) -> tuple[str, int]:
    """replace_exact 的 `exact_text` 在书里认哪一段，交回（锚点，书里出现几次）。原样恰好一处就是它；不是的话，照 read_chapter 连行首的
    段号标记（`[N] `）一起抄进来的（抄了好几段时一段一行、每行一个），每一行摘掉开头那一个再找（单子 order-be-small-bundle-1028，同
    `head` 那一道 `without_marker`）。原样先找：书里本来就有以 `[3] ` 开头的行、AI 照原文抄的时候，先摘再找会只换掉后半截、把 `[3] `
    留在书里。两样都一处没有的，再按段找（`_anchor_by_lines`：只差在段间空行，单子 order-ai-text-noblank），恰好一处就记书里那一截。
    都不是恰好一处的，照摘过的那一份（有的话）说「没有 / 不止一次」。记下来的锚点就是找到的那一份（书里的原文，前端采纳照它数）。"""
    lines = exact.split("\n")
    candidates = [exact]
    if any(PARAGRAPH_MARKER.match(line) for line in lines):
        stripped = "\n".join(without_marker(line) for line in lines)
        if stripped:
            candidates.append(stripped)
    counted = [(one, text.count(one)) for one in candidates]
    if all(occurrences == 0 for _, occurrences in counted):
        found = next((one for one in (_anchor_by_lines(text, candidate) for candidate in candidates) if one is not None), None)
        if found is not None:
            return found, 1
    return next((pair for pair in counted if pair[1] == 1), counted[-1])


def propose_text_change(
    package: str, thread_id: str, round_id: str, chapter_id: str,
    anchored_text: str = "", new_text: str = "", rationale: str = "",
    now_time_id: str | None = None, *, after_paragraph: int | None = None,
    replace_from: int | None = None, replace_to: int | None = None,
    delete_from: int | None = None, delete_to: int | None = None,
    head: str | None = None, seen: SeenParagraphs | None = None,
) -> dict[str, Any]:
    """Validate and append a manuscript proposal with its draft-check result.

    段号核的是 AI 在 read_chapter 里看到的那一份：叠着这条对话里还没采纳的提议（分几块写一章，后一块的段号对着前一块叠完的样子，作者按先后
    采纳就落在同一个地方）；锁按原书量，段号换算回原书再量（`book_lock_target`）。老写法（抄原文当锚点）照旧数原书。

    `new_text` 里有以段号标记（`[N] `）开头的行：退回（`marked_prose_message`），标记不许漏进书里。老写法的锚点（replace_exact 的
    `exact_text`）连标记一起抄的，摘掉再找（`_exact_anchor`）。

    `seen`：这一轮 AI 读到的那一份（对话模型那一路给，`AgentDeps.seen`；正文模型那一路、直接调的不给，不比）。替换 / 删除第 N–M 段时 AI 读到的那几段
    和现在的不一样、或者这一轮没读到（CONTROL 11-03 堵 H1 口子 1），退回、给现在的全文（`stale_span_refusal`，作者 11-03 定 D-1）；记成了照它记下的
    那一条挪（`SeenParagraphs.wrote`）。

    `new_text` 记之前照这一章的样子排好（作者 11-19，单子 order-ai-text-noblank）：这一章段间有空行（`chapter_spaced`）就段间空一行、插在段间的前后
    也空一行，没有就一段一行、空行去掉；按段号的走 `paragraph_prose`，抄原文的、不带段号追加的走 `edge_prose`。往下（草稿检查、`seen.wrote`、存进清单）
    都用排好的这一份；段号标记那一道照 AI 写的原样报行号。排完插进去 / 换进去的是空的，退回（`EMPTY_PROSE` / `BLANK_LEFT`）。"""
    marked = marked_prose_message(new_text, "new_text ")
    if marked is not None:
        return {"error": "invalid_target", "message": marked}
    written = _unified_breaks(new_text)
    work = load_work(package)
    chapter = _text_chapter(work, package, chapter_id)
    book_text = str(chapter.get("text", ""))
    gap = 2 if chapter_spaced(book_text) else 1
    target = {"chapter_id": chapter_id, "anchor": anchored_text}
    merged_text, origins = _merged_chapter_text(work, package, thread_id, chapter_id)
    paragraphs = _addressable_paragraphs(merged_text)
    addressed = _paragraph_address_target(
        paragraphs,
        after_paragraph=after_paragraph, replace_from=replace_from, replace_to=replace_to,
        delete_from=delete_from, delete_to=delete_to, head=head,
        shown=None if seen is None else (lambda first, last: seen.shown(chapter_id, paragraphs, first, last)),
    )
    if isinstance(addressed, dict):
        return addressed
    if addressed is None:
        kind = "text.replace" if anchored_text else "text.insert"
        if anchored_text:
            anchored_text, occurrences = _exact_anchor(str(chapter.get("text", "")), anchored_text)
            if occurrences == 0:
                return {"error": "invalid_target", "message": "当前正文里没有这段原文，先重读这一章"}
            if occurrences > 1:
                # 不止一处照旧不收（要 AI 给只有一处的一句），量锁是每一处各量（EXP-BATCH4 单 19 · P4，CONTROL 11-07）：
                # - 每一处都锁着：回锁的那一句，同锚点唯一时——走的就是 `append_item` 记之前那一道 `check_proposal`（只读锁定、锁，抛 `LockedTarget`）；
                # - 一部分锁着：退回那句话后面说哪几处锁着、别挑（`ambiguous_anchor_note`）。~~只说「出现了不止一次」~~：AI 重读以后挑到锁着的那一处，
                #   再挨一次退回。
                # 同 `change_set.append_item`：记的那一刻从模块上取，和它是同一个函数。
                from .locks import check_proposal

                ambiguous = {**target, "anchor": anchored_text}
                check_proposal(package, kind, ambiguous, {"text": new_text})
                note = ambiguous_anchor_note(work, kind, ambiguous)
                return {"error": "invalid_target", "message": "当前正文里这段原文出现了不止一次，先重读这一章" + ("" if note is None else f"。{note}")}
            start = book_text.index(anchored_text)
            before, after = _breaks_before(book_text, start), _breaks_after(book_text, start + len(anchored_text))
            new_text = edge_prose(new_text, gap, before, after)
            if new_text == "" and before and after:
                return {"error": "invalid_target", "message": BLANK_LEFT}
            target["anchor"] = anchored_text
        else:
            # 不带段号的插入：追加在章末（前端 `text.insert` 那一支，`current + text`）。
            new_text = edge_prose(new_text, gap, _breaks_before(book_text, len(book_text)), None)
    else:
        kind, paragraph_target = addressed
        stale = None if seen is None else stale_span_refusal(seen, chapter_id, paragraphs, paragraph_target)
        if stale is not None:
            return stale
        target.update(paragraph_target)
    # 同一家的新一版（单子 order-be-version-book-coords）：段号、head 是对着叠着这一家最新那一版的那一份给的，记下的换算到不叠这一家的那一份上，
    # 挑哪一版都落得进书；量锁、核同一处跟着用那一份。
    moved = None if addressed is None else family_free_target(work, package, thread_id, merged_text, kind, target)
    shifted = moved is not None and (moved[0], moved[1]) != (kind, target)
    if moved is not None:
        kind, target, origins = moved
    if addressed is not None:
        # 按段号的排在换算以后：同一家的新一版换掉的是前一版插进去的那几段时，记下的会换成插入（`family_free_target`），头上那个换行要跟着补。
        form, low, _ = _paragraph_forms(target)[0]
        if form != "delete":
            landing = _family_free_text(work, package, thread_id, chapter_id) if shifted else merged_text
            new_text = _paragraph_landing_prose(new_text, gap, landing, form, low)
            if new_text == "":
                return {"error": "invalid_target", "message": EMPTY_PROSE}

    checked = check_draft(work, chapter_id, new_text, now_time_id=now_time_id)
    # Defensive only: the chapter lookup above already rejected this case.
    if checked.get("found") is False:
        raise InvalidTarget(str(checked.get("reason", "草稿检查失败")))
    issues = checked["issues"]
    lock_target, unmapped = book_lock_target(str(chapter.get("text", "")), origins, target)
    # 给了 `version_of`（单子 order-be-ai-sees-versions）：同一处按原书的段核（段号是叠着待定提议的那一份的）；别的几样记的时候 `append_item` 核。
    wanted = requested_version_of()
    refused = None if wanted is None else version_spot_refusal(work, package, thread_id, wanted, kind, target, origins)
    if refused is not None:
        return {"error": "invalid_target", "message": refused}
    item = append_item(
        package, thread_id=thread_id, round_id=round_id, kind=kind, target=target,
        payload={"text": new_text, "draftIssues": issues}, rationale=rationale,
        base=proposal_base(package, kind, {"chapter_id": chapter_id}),
        lock_target=lock_target, lock_unmapped=unmapped,
    )
    if seen is not None:
        # AI 看到的那一章跟着它自己这一条挪（段号是它给的那一套，`addressed` 换算之前的）；抄原文的老写法说不清挪到哪，这一章算没看过。
        forms = [] if addressed is None else _paragraph_forms(addressed[1])
        if len(forms) == 1:
            seen.wrote(chapter_id, *forms[0], _addressable_paragraphs(new_text))
        else:
            seen.forget(chapter_id)
    shaped = "" if new_text == written else (PROSE_SPACED_NOTE if gap == 2 else PROSE_PLAIN_NOTE)
    return {
        "message": f"已记入清单第 {item['position'] + 1} 条{FAMILY_FREE_NOTE if shifted else ''}{shaped}",
        "draftIssues": issues,
        "item": item,
    }


def _paragraph_landing_prose(text: str, gap: int, current: str, form: str, low: int) -> str:
    """按段号那一路排好的 `new_text`（`paragraph_prose`）。`current` 是段号对着的那一份（叠着待定提议；同一家的新一版是不叠这一家的那一份）。
    落点自己会补一个换行（`_land_paragraphs` / 前端 `paragraphReplacement`：插在第 N 段后是「\\n + 字」，插在最前是「字 + \\n」），换掉第 N–M 段的
    接缝在那一截外面、不动；插进去的那一块和前后两段之间凑够 `gap` 个换行，书里已经有的算进去，后面没有段了就不补。"""
    if form == "replace":
        return paragraph_prose(text, gap)
    if low == 0:
        following = _breaks_after(current, 0)
        return paragraph_prose(text, gap, tail=0 if following is None else max(gap - 1 - following, 0))
    following = _breaks_after(current, _paragraph_ranges(current)[low - 1][1])
    return paragraph_prose(text, gap, lead=gap - 1, tail=0 if following is None else max(gap - following, 0))


def _family_free_text(work: Mapping[str, Any], package: str, thread_id: str, chapter_id: str) -> str:
    """不叠这一家（同一家的新一版要并到的那一家，`change_set.joining_family`）的那一份里这一章的正文：换算过的段号对着它（同 `family_free_target`）。"""
    parent = joining_family()
    family = family_items(package, thread_id, parent) if parent is not None else None
    merged, _, _ = _merged_work_and_origins(work, package, thread_id, without={str(one["id"]) for one in family or ()})
    chapter = next((one for one in _items(merged, "chapters") if one.get("id") == chapter_id), None)
    return str((chapter or {}).get("text", ""))


def _append_structural(package: str, thread_id: str, round_id: str, kind: str, target: dict[str, Any], payload: dict[str, Any], rationale: str) -> dict[str, Any]:
    item = append_item(package, thread_id=thread_id, round_id=round_id, kind=kind, target=target, payload=payload, rationale=rationale, base=proposal_base(package, kind, target))
    return {"message": f"已记入清单第 {item['position'] + 1} 条", "item": item}


# 节拍调色板：和前端 `manuscript.ts` 的 DEFAULT_BEAT_COLORS 同一套、同一顺序（作者手动加节拍按下标轮用它）。
BEAT_PALETTE: tuple[str, ...] = (
    "#5b8def", "#3cb371", "#d49a18", "#d4679a", "#8a7ce6", "#2aa8a0", "#e07a4c", "#6b9e3a",
)
# 产品里是真随机；测试把它换成定住的随机源。
_beat_color_random: Any = random.Random()


def _pick_beat_color(package: str, round_id: str, chapter: Mapping[str, Any]) -> str:
    """模型没给颜色时随机挑一个（作者 09-28：「继续随机颜色」）。

    先避开这一章已有节拍和本轮已提的同章节拍用过的颜色；8 色都用过了，只避开本轮这一章上一条的颜色。
    """
    used = {str(beat.get("color", "")).lower() for beat in chapter.get("beats", [])}
    previous: str | None = None
    for item in list_items(package, round_id, status="pending"):
        payload = item["payload"]
        if item["kind"] == "beat.add" and payload.get("chapterId") == chapter["id"]:
            previous = str(payload.get("color", "")).lower()
            used.add(previous)
    fresh = [color for color in BEAT_PALETTE if color not in used]
    return str(_beat_color_random.choice(fresh or [color for color in BEAT_PALETTE if color != previous]))


def propose_beat_add(package: str, thread_id: str, round_id: str, chapter_id: str, after_id: str | None, title: str, range_text: str | None = None, color: str | None = None, tail_following: bool = False, rationale: str = "") -> dict[str, Any]:
    chapter = _chapter(package, chapter_id)
    beats = chapter.get("beats", [])
    if after_id is not None and not any(b.get("id") == after_id for b in beats):
        raise InvalidTarget("落点不在本章")
    if not title.strip():
        raise InvalidTarget("节拍标题不能为空")
    if color is None:
        color = _pick_beat_color(package, round_id, chapter)
    if not re.fullmatch(r"#[0-9a-fA-F]{6}", color):
        raise InvalidTarget("颜色格式无效")
    start = end = None
    if range_text is not None:
        start, end = _beat_range_span(str(chapter.get("text", "")), range_text)
        for beat in beats:
            rng = beat.get("range")
            if rng and start < rng.get("end", 0) and end > rng.get("start", 0):
                raise InvalidTarget("范围与现有节拍重叠")
    beat_id = _new_ulid()
    payload = {"beatId": beat_id, "chapterId": chapter_id, "afterId": after_id, "title": title, "rangeStart": start, "rangeEnd": end, "color": color, "tailFollowing": tail_following}
    item = append_item(package, thread_id=thread_id, round_id=round_id, kind="beat.add", target={"chapterId": chapter_id, "afterId": after_id}, payload=payload, rationale=rationale, base={})
    if range_text is None:
        return {"message": f"已记入清单第 {item['position'] + 1} 条", "item": item}
    return _recorded_beat(item, package, round_id, chapter)


# ---------------------------------------------------------------------------
# 一轮里排得出一串新时间点（单子 fe-tp-chain：C1 1.2 那一套原样套到时间点上）：新时间点的 `after_id` 认「书里 + **这条对话里**还待定的
# 新时间点」。~~一概不核~~：parent_id 填书里的时间点、填不存在的 id、after_id 填别一层的，全都「已记入清单」，要到作者点应用才发现落不下去；
# 填这一轮刚提的新时间点也一样记进去，作者那一侧却判它「目标已经找不到」。
#
# 时间轴上只有分组能挂下级（`timeline._validate_parent`），`time.point.add` 采纳后一律是一个时间点（CONTROL 10-10 更正，定 A）：所以
# `parent_id` 只认书里的分组，待定的新时间点只能当 `after_id`；依赖只沿 `after_id` 往上找。~~parent_id 也认待定的新时间点~~：它采纳后
# 是时间点，下级挂不上去。
#
# 只往下游传（作者 10-10「共进退」）：同 `PlanLandings`。只有 `propose_time_point add` 认待定的；挪、改名、删的目标和落点，设定卡的出场、退场和改版、
# 计划节点的时间、对应正文的时间照旧只认书里（`_raise_if_pending(package, "time_point", …)`）。
# ---------------------------------------------------------------------------
class _TimeSpot:
    """书里的一个时间点 / 分组（`kind` 是 point / folder），或这条对话里待定还采纳得了的一个新时间点（`item` 是那一条，书里的是 None）。"""

    def __init__(self, kind: str, id: str, title: str, parent_id: str | None, item: Mapping[str, Any] | None = None) -> None:
        self.kind, self.id, self.title, self.parent_id, self.item = kind, id, title, parent_id, item

    def label(self) -> str:
        return f"「{self.title}」" if self.item is None else f"清单第 {int(self.item['position']) + 1} 条「新时间点：{self.title}」"


class TimeLandings:
    """新时间点能落的地方：书里的时间轴 + 这条对话里待定的新时间点（`spots`）；另记采纳不了的（`broken`）、这条对话里已经关掉的
    （`closed`）、别的对话里待定的（`elsewhere`），落点错的时候说得清是哪一种（照 `PlanLandings`）。"""

    def __init__(self, package: str, thread_id: str, work: Mapping[str, Any] | None = None) -> None:
        work = load_work(package) if work is None else work
        self.book = _items(work, "timeNodes")
        self.spots: dict[str, _TimeSpot] = {}
        for node in self.book:
            self.spots[str(node.get("id"))] = _TimeSpot(
                str(node.get("kind")), str(node.get("id")), str(node.get("title", "")), node.get("parentId", node.get("parent_id")),
            )
        self.broken: dict[str, tuple[Mapping[str, Any], str]] = {}
        self.closed: dict[str, Mapping[str, Any]] = {}
        self.elsewhere: dict[str, Mapping[str, Any]] = {}
        if not (Path(package).expanduser() / "collab.sqlite3").exists():
            return
        # 按提议先后：前一个一定提在它前面（id 是提的那一刻铸的），走到它时前一个已经分好类了。
        for item in list_items_of_kinds(package, ("time.point.add",)):
            payload, target = item.get("payload") or {}, item.get("target") or {}
            spot_id = payload.get("id")
            if not isinstance(spot_id, str) or spot_id in self.spots:
                continue
            if item.get("threadId") != thread_id:
                if item.get("status") == "pending":
                    self.elsewhere.setdefault(spot_id, item)
                continue
            if item.get("status") in _CLOSED_WORDS:
                self.closed[spot_id] = item
                continue
            if item.get("status") != "pending":
                continue
            parent_id, after_id = target.get("parent_id"), target.get("after_id")
            why = self._why_broken(parent_id, after_id)
            if why is None:
                self.spots[spot_id] = _TimeSpot("point", spot_id, str(payload.get("title", "")), parent_id, item)
            else:
                self.broken[spot_id] = (item, why)

    def _title(self, spot_id: str) -> str:
        item = self.closed.get(spot_id) or self.broken.get(spot_id, ({}, ""))[0]
        return str((item.get("payload") or {}).get("title") or spot_id)

    def _why_broken(self, parent_id: Any, after_id: Any) -> str | None:
        """一条待定的新时间点为什么采纳不了：它放进的分组、排在它前面的那一个哪一个出了事；都在就是 None。"""
        if parent_id is not None:
            parent = self.spots.get(str(parent_id))
            if parent is None:
                return f"放进的分组「{parent_id}」不在了"
            if parent.kind != "folder":
                return f"放进的「{parent.title}」是时间点，不是分组"
        if after_id is None:
            return None
        after = self.spots.get(str(after_id))
        if after is None:
            dep = str(after_id)
            if dep in self.closed:
                return f"排在{_CLOSED_WORDS[str(self.closed[dep].get('status'))]}的「{self._title(dep)}」后面"
            if dep in self.broken:
                return f"排在采纳不了的「{self._title(dep)}」后面"
            return f"排在后面的那一个「{dep}」不在了"
        if after.parent_id != parent_id:
            return f"排在后面的那一个「{after.title}」已经不在同一层"
        return None

    def _where(self, parent_id: Any) -> str:
        if parent_id is None:
            return "时间轴最上层"
        parent = self.spots.get(str(parent_id))
        return f"分组「{parent.title if parent is not None else parent_id}」里"

    def _problem(self, slot: str, spot_id: str) -> str:
        """`slot` 填的 `spot_id` 不是一个能落的地方：它到底是什么。"""
        doing = {"parent_id": "放进它里面", "after_id": "排到它后面"}[slot]
        spot = self.spots.get(spot_id)
        if spot is not None:
            # 只有 parent_id 会走到这里：它是一个时间点（书里的、或这一轮刚提议的），不是分组。
            layer = "parent_id 不填（它在时间轴最上层）" if spot.parent_id is None else (
                f"parent_id 填它所在的分组「{self.spots[str(spot.parent_id)].title}」（{spot.parent_id}）")
            if spot.item is None:
                return (f"parent_id 填的「{spot.title}」是时间点：时间点底下不能再挂时间点，parent_id 要填分组。"
                        f"要排在它后面，after_id 填 {spot_id}，{layer}。")
            return (f"parent_id 填的是{spot.label()}：那是这一轮刚提议的新时间点，采纳后也是时间点，不能当分组。"
                    f"要排在它后面，after_id 填 {spot_id}，{layer}。")
        if spot_id in self.broken:
            item, why = self.broken[spot_id]
            return (f"{slot} 填的是清单第 {int(item['position']) + 1} 条「新时间点：{self._title(spot_id)}」，它{why}，"
                    f"自己也采纳不了，不能再{doing}。")
        if spot_id in self.closed:
            item = self.closed[spot_id]
            return (f"{slot} 填的是清单第 {int(item['position']) + 1} 条「新时间点：{self._title(spot_id)}」，"
                    f"那一条{_CLOSED_WORDS[str(item.get('status'))]}，不能再{doing}。")
        if spot_id in self.elsewhere:
            item = self.elsewhere[spot_id]
            return (f"{slot} 填的「{(item.get('payload') or {}).get('title', spot_id)}」是别的对话里提议的新时间点，还没采纳，"
                    f"这条对话里不能{doing}。")
        wanted = "分组" if slot == "parent_id" else "时间点或分组"
        return (f"{slot} 填的「{spot_id}」：书里的时间轴上没有这个{wanted}，这条对话里也没有提议过它。先用 read_timeline 查"
                "（kind 是 folder 的是分组；这条对话里刚提议、还没采纳的新时间点也查得到，标着待定）。")

    def _subtree(self, root_id: str) -> set[str]:
        """书里这个分组连同它里面一层层的（时间点自己就是它自己）。挪一个分组是连同里面的一起挪。"""
        subtree, grown = {root_id}, True
        while grown:
            grown = False
            for node in self.book:
                node_id = str(node.get("id"))
                if node.get("parentId", node.get("parent_id")) in subtree and node_id not in subtree:
                    subtree.add(node_id)
                    grown = True
        return subtree

    def _previous(self, node_id: str) -> str | None:
        """书里同一层排在它前面的那一个（同 `proposal_base` 的 `time.point.move`）；它排最前就是 None。"""
        node = self.spots[node_id]
        siblings = _time_siblings([dict(item) for item in self.book], node.parent_id)
        index = next(index for index, item in enumerate(siblings) if item.get("id") == node_id)
        return str(siblings[index - 1].get("id")) if index > 0 else None

    def check_move(self, node_id: str, parent_id: str | None, after_id: str | None) -> None:
        """挪一个书里的时间点 / 分组（分组连同里面的）到 (parent_id, after_id) 成不成立（单子 fe-tp-validate）。落点只认书里的：
        这一轮待定的新时间点在调用处先拦下（`_raise_if_pending`），走到这里的都不是待定的。"""
        node = self.spots[node_id]
        if parent_id is not None:
            parent = self.spots.get(parent_id)
            if parent is None or parent.kind != "folder":
                raise InvalidTarget(self._problem("parent_id", parent_id))
            if parent_id in self._subtree(node_id):
                whose = "它自己" if parent_id == node_id else f"它里面的「{parent.title}」"
                raise InvalidTarget(f"不能把分组「{node.title}」挪进{whose}里：分组连同里面的一起挪，上级不能是它自己或它里面的分组。")
        if after_id is not None:
            if after_id == node_id:
                raise InvalidTarget(f"「{node.title}」不能排在它自己后面：after_id 填挪过去那一层里排在前面的那一个；排最前就不填。")
            after = self.spots.get(after_id)
            if after is None:
                raise InvalidTarget(self._problem("after_id", after_id))
            if after.parent_id != parent_id:
                raise InvalidTarget(
                    f"after_id 填的{after.label()}在{self._where(after.parent_id)}，「{node.title}」却要挪到{self._where(parent_id)}："
                    "after_id 要填挪过去那一层里排在前面的那一个（时间点或分组）；排最前就不填。"
                )
        if (parent_id, after_id) == (node.parent_id, self._previous(node_id)):
            raise InvalidTarget(f"「{node.title}」挪完和现在的位置一模一样，没有要改的。")

    def check(self, parent_id: str | None, after_id: str | None) -> None:
        """新时间点落在 (parent_id, after_id) 成不成立；不成立就说清是哪一格、它是什么（`InvalidTarget`）。"""
        if parent_id is not None:
            parent = self.spots.get(parent_id)
            if parent is None or parent.kind != "folder":
                raise InvalidTarget(self._problem("parent_id", parent_id))
        if after_id is None:
            return
        after = self.spots.get(after_id)
        if after is None:
            raise InvalidTarget(self._problem("after_id", after_id))
        if after.parent_id != parent_id:
            raise InvalidTarget(
                f"after_id 填的{after.label()}在{self._where(after.parent_id)}，新时间点却要放在{self._where(parent_id)}："
                "after_id 要填同一层里排在前面的那一个（时间点或分组）；不填就排在那一层最前。"
            )


def propose_time_point_add(package: str, thread_id: str, round_id: str, parent_id: str | None, after_id: str | None, title: str, description: str | None, rationale: str) -> dict[str, Any]:
    # 落点在提议之前核（`TimeLandings`）：after_id 可以是这条对话里待定的新时间点（单子 fe-tp-chain）。这一轮刚提议的新分组（H 单）不认：
    # 放进它、排在它后面都要等作者采纳（不做链）。
    _raise_if_pending(package, "time_folder", parent_id, after_id)
    TimeLandings(package, thread_id).check(parent_id, after_id)
    point_id = _new_ulid()
    result = _append_structural(package, thread_id, round_id, "time.point.add", {"parent_id": parent_id, "after_id": after_id}, {"id": point_id, "title": title, "description": description or ""}, rationale)
    result["message"] += (f"。新时间点的 id 是 {point_id}：同一轮里可以接着把同一层的下一个新时间点排在它后面（after_id 填它，"
                          "parent_id 和它一样）；挂设定卡的出场、退场和改版、计划节点的时间要等作者采纳之后")
    return result


# 挪、改名、删**提之前就核**（单子 fe-tp-validate；规矩同计划节点那一段「提之前就核」：采纳不了的提议不许进清单）。~~照收不误~~：
# 目标不在、落点不对、挪完没变、改完没变，模型拿到「已记入」，作者那边是一张点不动的卡。核的是书里现在的样子；指到这一轮刚提议的新时间点
# 先说要等作者采纳（`_raise_if_pending`，单子 fe-tp-chain 口径第 2 条）。
def _time_node_in_book(package: str, work: Mapping[str, Any], node_id: str) -> Mapping[str, Any]:
    node = next((item for item in _items(work, "timeNodes") if item.get("id") == node_id), None)
    if node is not None:
        return node
    _raise_if_pending(package, "time_point", node_id)
    # 这一轮刚提议的新分组（H 单）同样要等作者采纳。
    _raise_if_pending(package, "time_folder", node_id)
    raise InvalidTarget(f"时间轴上没有这个时间点 / 分组：id 填的「{node_id}」，先用 read_timeline 查。")


def propose_time_point_move(package: str, thread_id: str, round_id: str, id: str, parent_id: str | None, after_id: str | None, rationale: str) -> dict[str, Any]:
    # 挪的目标和落点只认书里：指到这一轮刚提议的新时间点，说清要等作者采纳（单子 fe-tp-chain 口径第 2 条）。
    _raise_if_pending(package, "time_point", id, parent_id, after_id)
    _raise_if_pending(package, "time_folder", id, parent_id, after_id)
    work = load_work(package)
    _time_node_in_book(package, work, id)
    TimeLandings(package, thread_id, work).check_move(id, parent_id, after_id)
    return _append_structural(package, thread_id, round_id, "time.point.move", {"id": id}, {"parent_id": parent_id, "after_id": after_id}, rationale)


def propose_time_point_rename(package: str, thread_id: str, round_id: str, id: str, title: str | None, description: str | None, rationale: str) -> dict[str, Any]:
    """改名字或说明，记成 `time.point.rename`；名字去掉首尾空白（同计划节点的 set_title）。"""
    if title is None and description is None: raise InvalidTarget("这一次调用什么都没改，是不是漏填了")
    _raise_if_pending(package, "time_point", id)
    node = _time_node_in_book(package, load_work(package), id)
    what = "分组" if node.get("kind") == "folder" else "时间点"
    cleaned = None if title is None else title.strip()
    if cleaned == "":
        raise InvalidTarget("名字不能是空的：title 写改完之后的整个名字；不改名就不填。")
    if (cleaned is None or cleaned == node.get("title")) and (description is None or description == node.get("description", "")):
        raise InvalidTarget(f"{what}「{node.get('title', '')}」改完和现在一样（名字、说明都已经是这样了），没有要改的。")
    return _append_structural(package, thread_id, round_id, "time.point.rename", {"id": id}, {k: v for k, v in (("title", cleaned), ("description", description)) if v is not None}, rationale)


def propose_time_point_remove(package: str, thread_id: str, round_id: str, id: str, rationale: str) -> dict[str, Any]:
    _raise_if_pending(package, "time_point", id)
    _time_node_in_book(package, load_work(package), id)
    return _append_structural(package, thread_id, round_id, "time.point.remove", {"id": id}, {}, rationale)


# ---------------------------------------------------------------------------
# 时间轴新建分组 / 解散分组（H 单，作者 10-15）。作者界面上 `POST /time-nodes`（`kind=folder`）能建分组、`POST /time-nodes/{id}/dissolve`
# 能解散（只拿掉分组、里面的接到它原来的位置，`timeline.dissolve_folder`）；~~AI 只能建时间点~~，现在这两样也能提。删分组照旧走 remove。
#
# - **走稿子那一族（record 形状），不走结构族**（设计改过一处）：普通的 `append_item`、自己写 base、键一律驼峰；~~`_append_structural` +
#   `proposal_base`~~、不进 `_merged_work` 那几张集合、不进 read_timeline「待定也画进去」的投影。
# - 新分组的 parent_id / after_id **不认**这条对话里待定的新时间点、新分组（不做链）：指着它说清先请作者采纳那一条。
# - 解散只对分组、只对**非空**分组：空分组拿掉什么都不接出来，那是删，说清用 remove。
# - 撤回解散 = 前端 `POST /time-nodes/{id}/regroup`（`timeline.regroup_folder`，一个事务把分组照原 id、名字、说明、位置建回来，再把原来的
#   孩子按原先后挪回去），采纳记录里记的就是它要的那几格。
# ---------------------------------------------------------------------------


def propose_time_folder_add(
    package: str, thread_id: str, round_id: str, parent_id: str | None, after_id: str | None, title: str, description: str | None, rationale: str,
) -> dict[str, Any]:
    """新建一个分组：id 在这里铸好（同新时间点），采纳时前端照它建（`POST /time-nodes` 带 `kind: "folder"`）。"""
    cleaned = title.strip()
    if not cleaned:
        raise InvalidTarget("分组名字不能为空")
    _raise_if_pending(package, "time_point", parent_id, after_id)
    _raise_if_pending(package, "time_folder", parent_id, after_id)
    nodes = [dict(node) for node in _items(load_work(package), "timeNodes")]
    by_id = {str(node.get("id")): node for node in nodes}
    if parent_id is not None:
        parent = by_id.get(parent_id)
        if parent is None:
            raise InvalidTarget(f"parent_id 填的「{parent_id}」：时间轴上没有这个分组，先用 read_timeline 查（kind 是 folder 的是分组）。")
        if parent.get("kind") != "folder":
            raise InvalidTarget(f"parent_id 填的「{parent.get('title', '')}」是时间点，不是分组：新分组只能放进分组里，或者不填放在最上层。")
    siblings = [str(node.get("id")) for node in _time_siblings(nodes, parent_id)]
    if after_id is not None and after_id not in siblings:
        after = by_id.get(after_id)
        if after is None:
            raise InvalidTarget(f"after_id 填的「{after_id}」：时间轴上没有这个时间点或分组，先用 read_timeline 查。")
        raise InvalidTarget(
            f"after_id 填的「{after.get('title', '')}」不在新分组要放的那一层：after_id 要填同一层里排在前面的那一个；不填就排在那一层最前。"
        )
    folder_id = _new_ulid()
    item = append_item(
        package, thread_id=thread_id, round_id=round_id, kind="time.folder.add",
        target={"parentId": parent_id, "afterId": after_id},
        payload={"folderId": folder_id, "parentId": parent_id, "afterId": after_id, "title": cleaned, "description": description or ""},
        rationale=rationale, base={"exists": False, "folderId": folder_id, "siblings": siblings},
    )
    return {"message": f"已记入清单第 {item['position'] + 1} 条", "item": item}


def propose_time_folder_dissolve(package: str, thread_id: str, round_id: str, id: str, rationale: str) -> dict[str, Any]:
    """解散一个分组。base 记解散之前的样子（名字、说明、在哪一层第几个、里面按先后的孩子）：卡上画「拿掉分组、里面几样接出来」，撤回照它放回。"""
    work = load_work(package)
    folder = _time_node_in_book(package, work, id)  # 找不到时先看是不是这一轮刚提议的新时间点 / 新分组
    if folder.get("kind") != "folder":
        raise InvalidTarget(f"「{folder.get('title', '')}」是时间点，不是分组：dissolve 只对分组；要删时间点用 remove。")
    nodes = [dict(node) for node in _items(work, "timeNodes")]
    children = _time_siblings(nodes, id)
    if not children:
        raise InvalidTarget(f"分组「{folder.get('title', '')}」是空的，解散了没有东西接出来：空分组用 remove 删掉。")
    parent_id = folder.get("parentId", folder.get("parent_id"))
    position = [str(node.get("id")) for node in _time_siblings(nodes, parent_id)].index(id)
    base = {
        "exists": True, "title": str(folder.get("title", "")), "description": str(folder.get("description", "")),
        "parentId": parent_id, "position": position,
        "childIds": [str(child.get("id")) for child in children],
        "children": [{"id": str(child.get("id")), "title": str(child.get("title", ""))} for child in children],
    }
    item = append_item(
        package, thread_id=thread_id, round_id=round_id, kind="time.folder.dissolve", target={"folderId": id},
        payload={"folderId": id}, rationale=rationale, base=base,
    )
    return {"message": f"已记入清单第 {item['position'] + 1} 条", "item": item}


def resolve_card_existence_payload(
    package: str,
    exists_from: str | None,
    exists_until: str | None,
    now_time_id: str | None = None,
    *,
    reject_unchanged: bool = False,
) -> dict[str, Any]:
    """Normalize and validate the two existence bounds for card proposals.

    ``unchanged`` is meaningful only when editing an existing card.  New cards
    have no old value to retain, so callers can opt into rejecting it.
    """
    if reject_unchanged and (exists_from == "unchanged" or exists_until == "unchanged"):
        raise InvalidTarget(
            "新建设定卡没有旧值；exists_from/exists_until 不能写 unchanged，"
            "要么给真实时间点 id，要么不填"
        )
    resolved_from = resolve_at_alias(exists_from, now_time_id)
    resolved_until = resolve_at_alias(exists_until, now_time_id)
    if resolved_from == "forever":
        raise InvalidTarget('在场区间起点要清掉请写 "origin"；"forever" 只用于终点')
    if resolved_until == "origin":
        raise InvalidTarget('在场区间终点要清掉请写 "forever"；"origin" 只用于起点')
    nodes = {node.get("id") for node in _time_nodes(load_work(package)) if node.get("kind") == "point"}
    for name, value in (("exists_from", resolved_from), ("exists_until", resolved_until)):
        if value is None or value == "unchanged" or (name == "exists_from" and value == "origin") or (name == "exists_until" and value == "forever"):
            continue
        if value not in nodes:
            # 指到这一轮刚提议的新时间点：说清它还没采纳（单子 fe-tp-chain 口径第 2 条），~~一律「必须是真实时间点 id」~~。
            _raise_if_pending(package, "time_point", value)
            raise InvalidTarget(f"查不到在场区间的时间点 {value}：{name} 必须是真实时间点 id")
    payload: dict[str, Any] = {}
    if exists_from is not None and exists_from != "unchanged":
        payload["exists_from"] = None if resolved_from == "origin" else resolved_from
    if exists_until is not None and exists_until != "unchanged":
        payload["exists_until"] = None if resolved_until == "forever" else resolved_until
    return payload


def propose_card_existence(
    package: str, thread_id: str, round_id: str, id: str,
    exists_from: str | None, exists_until: str | None, rationale: str,
    now_time_id: str | None = None,
) -> dict[str, Any]:
    if exists_from is None and exists_until is None:
        raise InvalidTarget("这一次调用什么都没改，是不是漏填了")
    payload = resolve_card_existence_payload(package, exists_from, exists_until, now_time_id)
    # 改完和现在一模一样：拒，不存（CONTROL 10-15，E 单附带）。作者截图里那张「待处理 · 设定卡 · 修改 · 豆包」空卡——理由写「使其从初始一直
    # 常驻在场」，豆包本来就一直在场——就是这一种。只改一头、另一头没给的照旧收：没给的那头不算进来。
    work = load_work(package)
    kind, card = resolve_target(work, id)
    if kind == "plan.node":
        raise InvalidTarget("这个 id 是计划节点，不是设定卡；改计划节点用 propose_plan_node")
    now = {"exists_from": card.get("existsFrom"), "exists_until": card.get("existsUntil")}
    if all(payload[key] == now[key] for key in payload):
        start = f"登场「{_time_shape(work, now['exists_from'])['title']}」" if now["exists_from"] else "一开始就在"
        end = f"退场「{_time_shape(work, now['exists_until'])['title']}」" if now["exists_until"] else "一直都在"
        raise InvalidTarget(f"这张卡本来就是这样（{start}、{end}），不用提")
    return _append_structural(
        package, thread_id, round_id, "card.existence", {"id": id}, payload, rationale,
    )


# ---------------------------------------------------------------------------
# 一轮里搭得出多层计划（C1 1.2，作者 10-10「全部修」）：新计划节点的落点认「书里 + **这条对话里**还待定的新故事线 / 新节点」。
# ~~只认书里~~：模型提了新线 L、新节点 A，接着往 L 上挂、往 A 底下挂、排在 A 后面，一律 `invalid_target`，回话还说成「line_id 要填
# 故事线 id，不是章 id」——规划一卷要十几轮。
#
# 只往下游传（作者 10-10「拒绝了 A，那么 B、C 也同时失效；拒绝了 C，不代表拒绝 A、B」）：待定的那一条，它挂的线、上级、前一个兄弟
# 有一条被拒绝 / 被替代 / 过期 / 撤回了（或采纳之后又从书里没了），它就采纳不了（`broken`），再往下挂在它上面、排在它后面的跟着
# 采纳不了；它依赖的上游一条都不动。状态不自动改，作者可以自己拒绝它。
#
# 只有 `propose_plan_node add` 认待定的；挪动、改字段、对应正文的目标和落点照旧只认书里（`_plan_node_in_book`）。
# ---------------------------------------------------------------------------
_PLAN_ADD_KINDS = ("story_line.add", "plan.node.add")
_CLOSED_WORDS = {"rejected": "已拒绝", "superseded": "已被替代", "stale": "已过期", "reverted": "已撤回"}


class _PlanSpot:
    """书里的、或这条对话里待定还采纳得了的一条故事线（`line`）/ 一个计划节点（`node`）。`item` 是待定的那一条，书里的是 None。"""

    def __init__(self, kind: str, id: str, title: str, line_id: str | None = None, parent_id: str | None = None,
                 item: Mapping[str, Any] | None = None, fields: Sequence[Mapping[str, Any]] = ()) -> None:
        self.kind, self.id, self.title, self.line_id, self.parent_id, self.item = kind, id, title, line_id, parent_id, item
        # 线的节点模板（C2 B 步）：书里的线是它现在的模板，待定的新线是那一条提议里套好的模板——挂在它上面的新节点按它校验字段值。
        self.fields = list(fields)

    def label(self) -> str:
        what = "新故事线" if self.kind == "line" else "新计划节点"
        return f"「{self.title}」" if self.item is None else f"清单第 {int(self.item['position']) + 1} 条「{what}：{self.title}」"


class PlanLandings:
    """新计划节点能挂的地方：书里的 + 这条对话里待定的（`spots`）；另记采纳不了的（`broken`）、这条对话里已经关掉的（`closed`）、
    别的对话里待定的（`elsewhere`），落点错的时候说得清是哪一种。"""

    def __init__(self, package: str, thread_id: str, work: Mapping[str, Any] | None = None) -> None:
        work = load_work(package) if work is None else work
        self.chapters = {str(chapter.get("id")) for chapter in _items(work, "chapters")}
        self.spots: dict[str, _PlanSpot] = {}
        for line in _items(work, "lines"):
            self.spots[str(line.get("id"))] = _PlanSpot("line", str(line.get("id")), str(line.get("title", "")), fields=line.get("fields") or [])
        for node in _items(work, "nodes"):
            self.spots[str(node.get("id"))] = _PlanSpot(
                "node", str(node.get("id")), str(node.get("title", "")),
                node.get("lineId", node.get("line_id")), node.get("parentId", node.get("parent_id")),
            )
        self.broken: dict[str, tuple[Mapping[str, Any], str]] = {}
        self.closed: dict[str, Mapping[str, Any]] = {}
        self.elsewhere: dict[str, Mapping[str, Any]] = {}
        # 没有协作库就没有清单（`pending_add` 那一段：也不为查这一下建库）。
        if not (Path(package).expanduser() / "collab.sqlite3").exists():
            return
        # 按提议先后：一条的依赖一定提在它前面（id 是提的那一刻铸的），走到它时依赖已经分好类了。
        for item in list_items_of_kinds(package, _PLAN_ADD_KINDS):
            payload, target = item.get("payload") or {}, item.get("target") or {}
            spot_id = payload.get("id")
            if not isinstance(spot_id, str) or spot_id in self.spots:
                continue
            if item.get("threadId") != thread_id:
                if item.get("status") == "pending":
                    self.elsewhere.setdefault(spot_id, item)
                continue
            if item.get("status") in _CLOSED_WORDS:
                self.closed[spot_id] = item
                continue
            if item.get("status") != "pending":
                continue
            title = str(payload.get("title", ""))
            if item.get("kind") == "story_line.add":
                self.spots[spot_id] = _PlanSpot("line", spot_id, title, item=item, fields=payload.get("fields") or [])
                continue
            line_id, parent_id = target.get("line_id"), target.get("parent_id")
            why = self._why_broken(line_id, parent_id, target.get("after_id"))
            if why is None:
                self.spots[spot_id] = _PlanSpot("node", spot_id, title, line_id, parent_id, item)
            else:
                self.broken[spot_id] = (item, why)

    def _title(self, spot_id: str) -> str:
        item = self.closed.get(spot_id) or self.broken.get(spot_id, ({}, ""))[0]
        return str((item.get("payload") or {}).get("title") or spot_id)

    def _why_broken(self, line_id: Any, parent_id: Any, after_id: Any) -> str | None:
        """一条待定的新节点为什么采纳不了：它挂的线、上级、前一个兄弟哪一个出了事；都在就是 None。"""
        for dep, slot in ((line_id, "line"), (parent_id, "parent"), (after_id, "after")):
            if dep is None:
                continue
            dep = str(dep)
            spot = self.spots.get(dep)
            if spot is not None and spot.kind == ("line" if slot == "line" else "node"):
                continue
            if dep in self.closed:
                state = _CLOSED_WORDS[str(self.closed[dep].get("status"))]
            elif dep in self.broken:
                state = "采纳不了"
            else:
                return {"line": f"所在的故事线「{dep}」不在了", "parent": f"挂的上级「{dep}」不在了",
                        "after": f"排在后面的那一个「{dep}」不在了"}[slot]
            title = self._title(dep)
            return {"line": f"所在的新故事线「{title}」{state}", "parent": f"挂在{state}的「{title}」底下",
                    "after": f"排在{state}的「{title}」后面"}[slot]
        if parent_id is not None and self.spots[str(parent_id)].line_id != line_id:
            return f"挂的上级「{self.spots[str(parent_id)].title}」已经不在这条线上"
        if after_id is not None:
            after = self.spots[str(after_id)]
            if after.line_id != line_id or after.parent_id != parent_id:
                return f"排在后面的那一个「{after.title}」已经不在同一层"
        return None

    def has_lines(self) -> bool:
        return any(spot.kind == "line" for spot in self.spots.values())

    def _where(self, line_id: Any, parent_id: Any) -> str:
        if parent_id is not None:
            return f"「{self.spots[str(parent_id)].title}」底下"
        line = self.spots.get(str(line_id))
        return f"故事线「{line.title if line is not None else line_id}」的最上层"

    def _problem(self, slot: str, spot_id: str) -> str:
        """`slot` 填的 `spot_id` 不是一个能挂的地方：它到底是什么。"""
        wanted = "故事线" if slot == "line_id" else "计划节点"
        doing = {"line_id": "挂到它上面", "parent_id": "挂到它底下", "after_id": "排到它后面"}[slot]
        spot = self.spots.get(spot_id)
        if spot is not None and spot.kind == "line":
            return (f"{slot} 要填计划节点 id；{spot.label()}是故事线。挂在一条线的最上层不填 parent_id，line_id 填它；"
                    "after_id 填同一层里排在前面的那个计划节点。")
        if spot is not None:
            return (f"line_id 要填故事线 id；{spot.label()}是计划节点。挂在它底下要填 parent_id，line_id 填它所在的那条线"
                    f"「{self.spots[str(spot.line_id)].title}」（{spot.line_id}）。")
        if spot_id in self.broken:
            item, why = self.broken[spot_id]
            return (f"{slot} 填的是清单第 {int(item['position']) + 1} 条「新计划节点：{self._title(spot_id)}」，它{why}，"
                    f"自己也采纳不了，不能再{doing}。")
        if spot_id in self.closed:
            item = self.closed[spot_id]
            what = "新故事线" if item.get("kind") == "story_line.add" else "新计划节点"
            return (f"{slot} 填的是清单第 {int(item['position']) + 1} 条「{what}：{self._title(spot_id)}」，"
                    f"那一条{_CLOSED_WORDS[str(item.get('status'))]}，不能再{doing}。")
        if spot_id in self.elsewhere:
            item = self.elsewhere[spot_id]
            what = "新故事线" if item.get("kind") == "story_line.add" else "新计划节点"
            return (f"{slot} 填的「{(item.get('payload') or {}).get('title', spot_id)}」是别的对话里提议的{what}，还没采纳，"
                    f"这条对话里不能{doing}。")
        if slot == "line_id" and spot_id in self.chapters:
            return f"line_id 填的「{spot_id}」是章 id，不是故事线 id。先用 list_story_lines 查故事线 id 再提。"
        look = "list_story_lines" if slot == "line_id" else "read_plan_node"
        return (f"{slot} 填的「{spot_id}」：书里没有这个{wanted}，这条对话里也没有提议过它。先用 {look} 查"
                "（这条对话里刚提议、还没采纳的也查得到，标着待定）。")

    def check(self, line_id: str, parent_id: str | None, after_id: str | None) -> None:
        """新节点落在 (line_id, parent_id, after_id) 成不成立；不成立就照 C1 1.2 口径第 2 条说清是哪一格、它是什么（`InvalidTarget`）。"""
        line = self.spots.get(line_id)
        if line is None or line.kind != "line":
            raise InvalidTarget(self._problem("line_id", line_id))
        for slot, spot_id in (("parent_id", parent_id), ("after_id", after_id)):
            if spot_id is None:
                continue
            spot = self.spots.get(spot_id)
            if spot is None or spot.kind != "node":
                raise InvalidTarget(self._problem(slot, spot_id))
        if parent_id is not None and self.spots[parent_id].line_id != line_id:
            parent = self.spots[parent_id]
            raise InvalidTarget(
                f"parent_id 填的{parent.label()}在故事线「{self.spots[str(parent.line_id)].title}」（{parent.line_id}）上，"
                f"line_id 填的却是「{line.title}」：子节点要和上级在同一条线上，line_id 填 {parent.line_id}。"
            )
        if after_id is not None:
            after = self.spots[after_id]
            if after.line_id != line_id or after.parent_id != parent_id:
                raise InvalidTarget(
                    f"after_id 填的{after.label()}在{self._where(after.line_id, after.parent_id)}，新节点却要挂在"
                    f"{self._where(line_id, parent_id)}：after_id 要填同一个上级底下排在前面的那个兄弟；不填就排在那一层最前。"
                )


def line_named_values(line_title: str, fields: Sequence[Mapping[str, Any]], named: Mapping[str, Any]) -> dict[str, Any]:
    """AI 给的「字段名 → 值」按一条线的节点模板换成「字段 id → 值」（存 id，C2 B 步）；对不上回 `InvalidTarget`，消息里逐字列出这条线
    的字段和合法选项（同 `card_named_values`）。"""
    owner = f"故事线「{line_title}」"
    if not fields:
        raise InvalidTarget(
            f"{owner}没有节点模板，填不了字段值。要填先用 propose_story_line 的 set_template 给它设一个模板（作者采纳后才生效），"
            "或者这一次不填 fields；list_story_lines 能看到各条线的模板"
        )
    try:
        return field_templates.values_from_names(fields, named, owner=owner)
    except field_templates.NamedValuesError as exc:
        raise InvalidTarget(str(exc)) from exc


def propose_plan_node_add(
    package: str, thread_id: str, round_id: str, line_id: str, parent_id: str | None, after_id: str | None, title: str, body: str,
    rationale: str, fields: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    # Check the landing before the proposal exists: a chapter id passed as
    # `line_id` used to become a card that could never be placed (author
    # 2026-09-22: "判断下是工具问题还是LLM生成错误但是我们没有reject").  The landing
    # may be this thread's still-pending new line / node (C1 1.2, `PlanLandings`).
    landings = PlanLandings(package, thread_id)
    landings.check(line_id, parent_id, after_id)
    node_id = _new_ulid()
    payload: dict[str, Any] = {"id": node_id, "title": title, "body": body}
    if fields:
        # 字段值（C2 B 步）：按那条线的节点模板校验、换成 id 存；挂在待定新线上的，按那一条提议里套好的模板（`_PlanSpot.fields`）。
        line = landings.spots[line_id]
        values = {key: value for key, value in line_named_values(line.title, line.fields, fields).items() if not field_templates.is_empty(value)}
        if values:
            payload["values"] = values
    result = _append_structural(package, thread_id, round_id, "plan.node.add", {"line_id": line_id, "parent_id": parent_id, "after_id": after_id}, payload, rationale)
    result["message"] += (f"。新节点的 id 是 {node_id}：同一轮里可以接着把子节点挂到它下面（parent_id 填它），"
                          "或把同一层的下一个排在它后面（after_id 填它）")
    return result


def propose_plan_node_remove(package: str, thread_id: str, round_id: str, id: str, rationale: str) -> dict[str, Any]:
    # 删之前核目标在不在（单子 fe-deferred-batch 第 2 条；同下面「提之前就核」那一段的规矩）。~~直接记~~：删一个书里没有的节点也
    # 「已记入清单」，作者那边是一张点不动的卡。指到这一轮刚提议的新节点照旧说要等作者采纳（`_raise_if_pending`）。
    if not any(node.get("id") == id for node in _items(load_work(package), "nodes")):
        _raise_if_pending(package, "plan_node", id)
        raise InvalidTarget(f"找不到计划节点 {id}：id 要填书里计划节点的 id，先用 read_plan_node / list_story_lines 查。")
    return _append_structural(package, thread_id, round_id, "plan.node.remove", {"id": id}, {}, rationale)


# ---------------------------------------------------------------------------
# 调整故事线大纲（作者 10-07：「AI 可以提议调整故事线大纲」）：挪动（同层换先后 / 缩进 / 提级 / 挪到指定的线、上级、位置）、
# 改标题、改时间。
#
# 四种挪动记成同一种提议 `plan.node.move`，落点在**记提议那一刻**就算成具体的 `{line_id, parent_id, after_id}`——indent /
# outdent 只是给模型的方便写法，记下来和 relocate 一样；挪的是整棵子树（同作者手动拖，`plan.move_plan_node`）。改标题、改时间
# 记成 `plan.node.fields`，一条只改一格。
#
# **提之前就核**（同 `propose_plan_node_add` 那一段的理由：采纳不了的提议不许进清单）。核的是书里现在的样子：采纳落在书上，
# 不落在这一轮别的提议上；节点、上级、前一个兄弟是这一轮刚提议新增的，说清要等作者采纳（`pending_add`）。每一种错一句模型
# 照着改得了的话，清单里一条都不记。
# ---------------------------------------------------------------------------


def _plan_node_group(work: Mapping[str, Any], line_id: Any, parent_id: Any) -> list[Mapping[str, Any]]:
    """一组兄弟，照库里的先后（`ORDER BY position, id`）。"""
    return sorted(
        (node for node in _items(work, "nodes") if node.get("lineId") == line_id and node.get("parentId") == parent_id),
        key=lambda node: (int(node.get("position", 0)), str(node.get("id"))),
    )


def _plan_node_in_book(package: str, work: Mapping[str, Any], node_id: str, param: str) -> Mapping[str, Any]:
    node = next((item for item in _items(work, "nodes") if item.get("id") == node_id), None)
    if node is not None:
        return node
    _raise_if_pending(package, "plan_node", node_id)
    raise InvalidTarget(f"找不到计划节点 {node_id}：{param} 要填计划节点的 id，先用 read_plan_node 查。")


def _line_title(work: Mapping[str, Any], line_id: Any) -> str:
    line = next((item for item in _items(work, "lines") if item.get("id") == line_id), None)
    return str(line.get("title", "")) if line is not None else str(line_id)


def _layer_words(work: Mapping[str, Any], line_id: Any, parent_id: Any) -> str:
    """「故事线「主线」最上层」「故事线「主线」上「沈砚入巡夜司」底下」：一组兄弟在哪一层（跨线挪的时候线名要说出来）。"""
    line = f"故事线「{_line_title(work, line_id)}」"
    if parent_id is None:
        return f"{line}最上层"
    parent = next((item for item in _items(work, "nodes") if item.get("id") == parent_id), {})
    return f"{line}上「{parent.get('title', parent_id)}」底下"


def _plan_node_landing(
    package: str, work: Mapping[str, Any], node: Mapping[str, Any], line_id: str, parent_id: str | None, after_id: str | None,
) -> dict[str, Any]:
    """落得下吗：线在、上级在那条线上且不是它自己或它下面的节点、前一个兄弟是新上级底下的、挪完和现在不一样。落得下就回那三格。"""
    title = node.get("title", "")
    if not any(line.get("id") == line_id for line in _items(work, "lines")):
        raise InvalidTarget(f"找不到故事线 {line_id}：line_id 要填故事线 id，不是章 id，先用 list_story_lines 查。")
    if parent_id is not None:
        parent = _plan_node_in_book(package, work, parent_id, "parent_id")
        # 先认「挪进自己的子树」：那一种连换线也一样不成立，说它比说「不在这条线上」准（同 `plan.move_plan_node`）。
        if parent_id in _plan_subtree(_items(work, "nodes"), str(node["id"])):
            whose = "它自己" if parent_id == node["id"] else f"它下面的「{parent.get('title', '')}」"
            raise InvalidTarget(f"不能把「{title}」挪到{whose}底下：挪的是整棵子树，上级不能是它自己或它下面的节点。")
        if parent.get("lineId") != line_id:
            raise InvalidTarget(
                f"「{parent.get('title', '')}」在故事线「{_line_title(work, parent.get('lineId'))}」上，不在「{_line_title(work, line_id)}」上："
                "parent_id 要是 line_id 那条线上的节点；挂在那条线的最上层就不填。"
            )
    if after_id is not None:
        if after_id == node["id"]:
            raise InvalidTarget(f"「{title}」不能排在它自己后面：after_id 填新位置前面那一个兄弟；排第一个就不填。")
        after = _plan_node_in_book(package, work, after_id, "after_id")
        if after.get("lineId") != line_id or after.get("parentId") != parent_id:
            raise InvalidTarget(
                f"「{after.get('title', '')}」不在{_layer_words(work, line_id, parent_id)}：after_id 要是新位置那一层里的节点"
                "（排在它后面）；排第一个就不填。"
            )
    landing = {"line_id": line_id, "parent_id": parent_id, "after_id": after_id}
    if landing == plan_node_place(work, node["id"]):
        raise InvalidTarget(f"「{title}」挪完和现在的位置一模一样，没有要改的。")
    return landing


def _record_plan_node_move(
    package: str, thread_id: str, round_id: str, work: Mapping[str, Any], node: Mapping[str, Any], landing: Mapping[str, Any], rationale: str,
) -> dict[str, Any]:
    """记成 `plan.node.move`；回话里用名字说清算出来的落点（indent / outdent 是后端算的，模型要照这一句向作者说）。"""
    result = _append_structural(package, thread_id, round_id, "plan.node.move", {"id": node["id"]}, dict(landing), rationale)
    after = next((item for item in _items(work, "nodes") if item.get("id") == landing["after_id"]), None)
    order = "排第一个" if after is None else f"排在「{after.get('title', '')}」后面"
    children = len(_plan_subtree(_items(work, "nodes"), str(node["id"]))) - 1
    carried = f"（连同 {children} 个子节点）" if children else ""
    result["message"] += f"：「{node.get('title', '')}」{carried}将挪到{_layer_words(work, landing['line_id'], landing['parent_id'])}，{order}"
    return result


def propose_plan_node_move(package: str, thread_id: str, round_id: str, id: str, after_id: str | None, rationale: str) -> dict[str, Any]:
    """同一层里换先后（排在 after_id 后面，null 排第一个）。"""
    work = load_work(package)
    node = _plan_node_in_book(package, work, id, "id")
    landing = _plan_node_landing(package, work, node, str(node.get("lineId")), node.get("parentId"), after_id)
    return _record_plan_node_move(package, thread_id, round_id, work, node, landing, rationale)


def propose_plan_node_indent(package: str, thread_id: str, round_id: str, id: str, rationale: str) -> dict[str, Any]:
    """缩进（Workflowy 的 Tab）：变成它前一个兄弟的最后一个子节点。"""
    work = load_work(package)
    node = _plan_node_in_book(package, work, id, "id")
    siblings = _plan_node_group(work, node.get("lineId"), node.get("parentId"))
    index = next(index for index, sibling in enumerate(siblings) if sibling.get("id") == id)
    if index == 0:
        raise InvalidTarget(
            f"「{node.get('title', '')}」已经是{_layer_words(work, node.get('lineId'), node.get('parentId'))}的第一个，前面没有兄弟，缩进不了："
            "缩进是变成前一个兄弟的最后一个子节点。要挂到别的节点底下用 relocate。"
        )
    previous = siblings[index - 1]
    children = _plan_node_group(work, node.get("lineId"), previous.get("id"))
    landing = _plan_node_landing(
        package, work, node, str(node.get("lineId")), str(previous.get("id")), str(children[-1].get("id")) if children else None,
    )
    return _record_plan_node_move(package, thread_id, round_id, work, node, landing, rationale)


def propose_plan_node_outdent(package: str, thread_id: str, round_id: str, id: str, rationale: str) -> dict[str, Any]:
    """提级（Workflowy 的 Shift+Tab）：变成它上级的下一个兄弟，排在上级紧后面。"""
    work = load_work(package)
    node = _plan_node_in_book(package, work, id, "id")
    parent_id = node.get("parentId")
    if parent_id is None:
        raise InvalidTarget(
            f"「{node.get('title', '')}」已经在故事线「{_line_title(work, node.get('lineId'))}」的最上层，提级不了。要挪到别的线用 relocate。"
        )
    parent = _plan_node_in_book(package, work, str(parent_id), "id")
    landing = _plan_node_landing(package, work, node, str(node.get("lineId")), parent.get("parentId"), str(parent_id))
    return _record_plan_node_move(package, thread_id, round_id, work, node, landing, rationale)


def propose_plan_node_relocate(
    package: str, thread_id: str, round_id: str, id: str, line_id: str, parent_id: str | None, after_id: str | None, rationale: str,
) -> dict[str, Any]:
    """挪到指定位置：哪条线、哪个上级底下（null = 那条线的最上层）、排在哪个兄弟后面（null = 排第一个）。跨线、跨层都用它。"""
    work = load_work(package)
    node = _plan_node_in_book(package, work, id, "id")
    landing = _plan_node_landing(package, work, node, line_id, parent_id, after_id)
    return _record_plan_node_move(package, thread_id, round_id, work, node, landing, rationale)


def propose_plan_node_set_title(package: str, thread_id: str, round_id: str, id: str, title: str, rationale: str) -> dict[str, Any]:
    """改标题，记成 `plan.node.fields` 的 `title`（去掉首尾空白）。"""
    node = _plan_node_in_book(package, load_work(package), id, "id")
    cleaned = title.strip()
    if not cleaned:
        raise InvalidTarget("标题不能是空的：title 写改完之后的整个标题。")
    if cleaned == node.get("title"):
        raise InvalidTarget(f"计划节点「{cleaned}」的标题已经是这个了，没有要改的。")
    return _append_structural(package, thread_id, round_id, "plan.node.fields", {"id": id}, {"title": cleaned}, rationale)


def propose_plan_node_set_fields(package: str, thread_id: str, round_id: str, id: str, fields: Mapping[str, Any], rationale: str) -> dict[str, Any]:
    """改已有节点的几格字段值（C2 B 步），记成 `plan.node.fields` 的 `values`：只给要改的那几格，null / 空串 = 清掉。按节点所在那条线
    **书里现在的**节点模板校验（同挪动、改标题：目标只认书里）；那几格已经是这些值，没有要改的，拒。"""
    work = load_work(package)
    node = _plan_node_in_book(package, work, id, "id")
    if not fields:
        raise InvalidTarget("set_fields 要给 fields：字段名 → 值，只给要改的那几格；给 null 或空串是清掉那一格")
    line = next((item for item in _items(work, "lines") if item.get("id") == node.get("lineId")), {})
    values = line_named_values(str(line.get("title", "")), list(line.get("fields") or []), fields)
    current = node.get("fieldValues") or {}
    if all(
        field_templates.is_empty(value) and field_templates.is_empty(current.get(field_id)) or value == current.get(field_id)
        for field_id, value in values.items()
    ):
        raise InvalidTarget(f"计划节点「{node.get('title', '')}」的这几格已经是这些值，没有要改的。")
    return _append_structural(package, thread_id, round_id, "plan.node.fields", {"id": id}, {"values": values}, rationale)


def propose_plan_node_set_time(package: str, thread_id: str, round_id: str, id: str, time_point_id: str | None, rationale: str) -> dict[str, Any]:
    """改挂的时间点，记成 `plan.node.fields` 的 `timePointId`；null = 清掉。时间点得在时间轴上、是时间点不是文件夹（同 `update_plan_node`）。"""
    work = load_work(package)
    node = _plan_node_in_book(package, work, id, "id")
    title = node.get("title", "")
    current = node.get("timePointId")
    if time_point_id is not None:
        point = next((item for item in _items(work, "timeNodes") if item.get("id") == time_point_id), None)
        if point is None:
            # ~~不管是不是，一律补一句「这一轮刚提议新增的时间点…要等作者采纳之后才能挂」~~：真是这一轮刚提的，就说清是清单第几条
            # （单子 fe-tp-chain 口径第 2 条）；书里没有、也没提过的，那一句是猜的，不说。
            _raise_if_pending(package, "time_point", time_point_id)
            raise InvalidTarget(
                f"找不到时间点 {time_point_id}：time_point_id 要填时间轴上的时间点 id，先用 read_timeline 查；要清掉就不填。"
            )
        if point.get("kind") != "point":
            raise InvalidTarget(f"「{point.get('title', '')}」是时间轴上的文件夹，不是时间点：要挂在文件夹里的某一个时间点上。")
    if time_point_id == current:
        if current is None:
            raise InvalidTarget(f"计划节点「{title}」现在就没有挂时间点，没有要清的。")
        raise InvalidTarget(f"计划节点「{title}」现在就挂在「{_time_shape(work, current)['title']}」上，没有要改的。")
    return _append_structural(package, thread_id, round_id, "plan.node.fields", {"id": id}, {"timePointId": time_point_id}, rationale)


def propose_relation_add(
    package: str, thread_id: str, round_id: str, a_id: str, b_id: str, card_type: str, value: str, description: str, rationale: str,
    directed: bool = False, fields: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """新增关系：分类（卡上的小标签，可空）和值（线上的字，可空）分开两格；`value` 那一格总记（空也记），见 `relation_add_fields`。

    正文空、分类有模板：正文 = 模板（套模板规矩，`card_categories.templated_on_create`）。

    `fields`（C2 追加，同 `propose_card` add）：这个关系分类的字段值（字段名 → 值），按分类的字段表换成 id 记进 payload 的 `values`
    （最初那一份，可省）；对不上回话逐字列出字段和合法选项。
    """
    work = load_work(package)
    template = card_category_template(work, "relation", card_type)
    payload: dict[str, Any] = {"id": _new_ulid(), "type": card_type, "value": value, "directed": directed, "description": templated_on_create(template, description)}
    if fields:
        values = {key: field_value for key, field_value in card_named_values(work, "relation", card_type, fields).items() if not field_templates.is_empty(field_value)}
        if values:
            payload["values"] = values
    return _append_structural(package, thread_id, round_id, "relation.add", {"a_id": a_id, "b_id": b_id}, payload, rationale)


def propose_card_type(package: str, thread_id: str, round_id: str, id: str, card_type: str, rationale: str) -> dict[str, Any]:
    """换一张设定卡（概念卡或关系卡）的分类，记成「改几格字段」（`card.fields`）的 `cardType`。

    按套模板规矩把正文一起套好（`card_categories.templated_on_retype`）：卡的「最初那一份」正文为空、或逐字还是旧分类的模板，
    换成新分类的模板，放进同一条提议的 `description`；新分类没有模板、或正文改过，正文不动、提议里没有这一格。
    """
    work = load_work(package)
    kind, card = resolve_target(work, id)
    if kind == "plan.node":
        raise InvalidTarget("这个 id 是计划节点，不是设定卡；改计划节点用 propose_plan_node")
    old = str(card.get("type", ""))
    if card_type == old:
        raise InvalidTarget(f"这张卡的分类已经是「{old or '未分类'}」，没有要改的")
    payload: dict[str, Any] = {"cardType": card_type}
    description = templated_on_retype(
        card_category_template(work, kind, old), card_category_template(work, kind, card_type), str(card.get("description", "")),
    )
    if description is not None:
        payload["description"] = description
    return _append_structural(package, thread_id, round_id, "card.fields", {"kind": kind, "id": id}, payload, rationale)


def propose_relation_value(package: str, thread_id: str, round_id: str, id: str, value: str, rationale: str) -> dict[str, Any]:
    """改关系线上的字（「怀疑」→「猜忌」），记成「改几格字段」（`card.fields`）的 `value`。不套模板（模板跟分类走）。"""
    relation = next((item for item in _items(load_work(package), "relations") if item.get("id") == id), None)
    if relation is None:
        raise InvalidTarget(f"查不到关系卡 {id}：id 要填关系卡的 id，不用两端的概念卡代替")
    if value == str(relation.get("value", "")):
        raise InvalidTarget(f"这条关系线上已经是「{value}」，没有要改的")
    return _append_structural(package, thread_id, round_id, "card.fields", {"kind": "relation", "id": id}, {"value": value}, rationale)


def propose_card_field_values(
    package: str, thread_id: str, round_id: str, id: str, at: str, fields: Mapping[str, Any], rationale: str,
) -> dict[str, Any]:
    """从某一刻起改一张设定卡（概念卡或关系卡）的几格字段值（`propose_card` 的 set_fields，C2），记成 `card.field_values`。

    `at` 已经把 "now" 换成此刻：`"origin"` = 最初那一份，否则是时间点 id。`fields` 是「字段名 → 值」，只给要改的那几格；给 null / 空串
    = 从这一刻起清掉。按卡**现在的分类**的字段表换成 id 存（不认识的字段名、选项外的值拒，回话逐字列出字段和合法选项）。base 记那一刻
    每一格原来的值和有没有自己的一行（`change_set.card_field_values_base`）。那几格那一刻已经都是这些值：没有要改的，拒。
    """
    work = load_work(package)
    kind, card = resolve_target(work, id)
    if kind == "plan.node":
        raise InvalidTarget("这个 id 是计划节点，不是设定卡；改计划节点用 propose_plan_node")
    if not fields:
        raise InvalidTarget("set_fields 要给 fields：字段名 → 值，只给要改的那几格；给 null 或空串是从这一刻起清掉")
    at_id = None if at == "origin" else at
    if at_id is not None and not any(item.get("id") == at_id and item.get("kind") == "point" for item in work.get("timeNodes", [])):
        _raise_if_pending(package, "time_point", at_id)
        raise InvalidTarget(f"查不到要写入的时间点：{at_id}")
    values = card_named_values(work, kind, str(card.get("type", "")), fields)
    base = card_field_values_base(work, kind, card, at_id, list(values))
    unchanged = all(
        field_templates.is_empty(value) and field_templates.is_empty(base["values"][field_id]) or value == base["values"][field_id]
        for field_id, value in values.items()
    )
    if unchanged:
        raise InvalidTarget("这几格在那一刻已经是这些值，没有要改的")
    item = append_item(
        package, thread_id=thread_id, round_id=round_id, kind="card.field_values", target={"kind": kind, "id": id},
        payload={"at": at_id, "values": values}, rationale=rationale, base=base,
    )
    return {"message": f"已记入清单第 {item['position'] + 1} 条", "item": item}


def propose_relation_remove(package: str, thread_id: str, round_id: str, id: str, rationale: str) -> dict[str, Any]:
    return _append_structural(package, thread_id, round_id, "relation.remove", {"id": id}, {}, rationale)


# ---------------------------------------------------------------------------
# 概念卡改名 / 别名 / 删卡，关系卡改两端 / 方向 / 别名（E 单，作者 10-15「建议做的全做」）。
#
# 改名、别名、两端、方向记成「改几格字段」（`card.fields`，同换分类、改关系线上的字）的 `title` / `aliases` / `aId`+`bId` / `directed`；
# 删概念卡是新的一类 `card.remove`（带墓碑，撤回连同连带删掉的关系卡整套放回）。改完和现在一模一样的一律拒，不存（CONTROL 10-15）。
# ---------------------------------------------------------------------------
def _card_in_book(work: Mapping[str, Any], id: str) -> tuple[str, dict[str, Any]]:
    kind, card = resolve_target(work, id)
    if kind == "plan.node":
        raise InvalidTarget("这个 id 是计划节点，不是设定卡；改计划节点用 propose_plan_node")
    return kind, card


def _relation_in_book(work: Mapping[str, Any], id: str) -> dict[str, Any]:
    relation = next((item for item in _items(work, "relations") if item.get("id") == id), None)
    if relation is None:
        raise InvalidTarget(f"查不到关系卡 {id}：id 要填关系卡的 id，不用两端的概念卡代替")
    return dict(relation)


def _concept_title(work: Mapping[str, Any], id: Any) -> str:
    return str(next((item.get("title", "") for item in _items(work, "concepts") if item.get("id") == id), ""))


def propose_card_rename(package: str, thread_id: str, round_id: str, id: str, title: str, rationale: str) -> dict[str, Any]:
    """概念卡改名。正文里提到这张卡靠 id 不靠名字，只改卡。旧名**不**自动进别名：作者界面改名时也不放（回包说一句，要留就另提别名）。"""
    work = load_work(package)
    kind, card = _card_in_book(work, id)
    if kind != "concept":
        raise InvalidTarget("改名只对概念卡：关系卡没有名字，改关系线上的字用 propose_relation 的 set_value")
    new = title.strip()
    if not new:
        raise InvalidTarget("改名要给 title：新名字")
    old = str(card.get("title", ""))
    if new == old:
        raise InvalidTarget(f"这张卡本来就叫「{old}」，不用提")
    result = _append_structural(package, thread_id, round_id, "card.fields", {"kind": "concept", "id": id}, {"title": new}, rationale)
    result["message"] += f"。旧名「{old}」不会自动进别名，要留着当别名另提 set_aliases"
    return result


def propose_card_aliases(
    package: str, thread_id: str, round_id: str, id: str, aliases: Sequence[str], rationale: str, *, relation_only: bool = False,
) -> dict[str, Any]:
    """整份换一张卡（概念卡或关系卡）的别名：去首尾空白、去空的、去重（同作者界面写别名时那一套），`[]` 是清空。"""
    work = load_work(package)
    kind, card = _card_in_book(work, id)
    if relation_only and kind != "relation":
        raise InvalidTarget("propose_relation 的 set_aliases 只改关系卡；概念卡的别名用 propose_card 的 set_aliases")
    cleaned = list(dict.fromkeys(alias.strip() for alias in aliases if alias.strip()))
    now = [str(alias) for alias in card.get("aliases") or []]
    if cleaned == now:
        raise InvalidTarget(f"这张卡的别名本来就是这样（{'、'.join(now) or '没有别名'}），不用提")
    return _append_structural(package, thread_id, round_id, "card.fields", {"kind": kind, "id": id}, {"aliases": cleaned}, rationale)


def propose_card_remove(package: str, thread_id: str, round_id: str, id: str, rationale: str) -> dict[str, Any]:
    """删概念卡（`card.remove`）。外键会连带删掉它两端的所有关系卡；有正文出场的照作者界面一样能删（删卡不改正文）。回包说清连带删几张、
    各是哪几张（写名字）、正文里还有几处出场，让 AI 照实告诉作者（CONTROL 定）。"""
    work = load_work(package)
    kind, _ = _card_in_book(work, id)
    if kind != "concept":
        raise InvalidTarget("这是关系卡：删关系卡用 propose_relation 的 remove")
    base = concept_remove_base(work, id)
    item = append_item(
        package, thread_id=thread_id, round_id=round_id, kind="card.remove", target={"kind": "concept", "id": id},
        payload={}, rationale=rationale, base=base,
    )
    said = [f"已记入清单第 {item['position'] + 1} 条"]
    relations = base["relations"]
    if relations:
        names = "、".join(
            f"「{one['aTitle']} — {one['bTitle']}{'：' + one['value'] if one['value'] else ''}」" for one in relations
        )
        said.append(f"采纳后会连带删掉 {len(relations)} 张关系卡（{names}）")
    if base["mentions"]:
        said.append(f"正文里还有 {base['mentions']} 处出场（名字、别名），删卡不改正文")
    return {"message": "；".join(said) + ("。要照实告诉作者" if len(said) > 1 else ""), "item": item}


def propose_relation_ends(package: str, thread_id: str, round_id: str, id: str, a_id: str, b_id: str, rationale: str) -> dict[str, Any]:
    """改一张关系卡两端是哪两张概念卡，两端总一起记（`aId` / `bId`）。两端都要是书里已有的概念卡、不能是同一张（同作者界面那一侧，
    `cards._update_card_fields` 也这么核）。"""
    work = load_work(package)
    relation = _relation_in_book(work, id)
    concepts = {str(item.get("id")) for item in _items(work, "concepts")}
    for end in (a_id, b_id):
        if end not in concepts:
            pending = next(
                (item for item in list_items_of_kinds(package, ("card.add",))
                 if item.get("status") == "pending" and (item.get("payload") or {}).get("id") == end),
                None,
            ) if (Path(package).expanduser() / "collab.sqlite3").exists() else None
            if pending is not None:
                raise InvalidTarget(
                    f"{end} 是清单第 {int(pending['position']) + 1} 条还没采纳的新卡「{(pending.get('payload') or {}).get('title', '')}」："
                    "要等作者采纳之后才能当关系的一端"
                )
            raise InvalidTarget(f"查不到概念卡 {end}：a_id、b_id 要填书里已有的概念卡 id")
    if a_id == b_id:
        raise InvalidTarget("关系两端不能是同一张概念卡")
    if (a_id, b_id) == (relation.get("aId"), relation.get("bId")):
        raise InvalidTarget(
            f"这条关系两端本来就是「{_concept_title(work, a_id)}」和「{_concept_title(work, b_id)}」，不用提"
        )
    return _append_structural(package, thread_id, round_id, "card.fields", {"kind": "relation", "id": id}, {"aId": a_id, "bId": b_id}, rationale)


def propose_relation_directed(
    package: str, thread_id: str, round_id: str, id: str, directed: bool, start_id: str | None, rationale: str,
) -> dict[str, Any]:
    """改关系有没有方向、谁指向谁。有方向就是从 a 端指向 b 端；`start_id`（起点）是现在的 b 端时两端对调，连 `aId` / `bId` 一起记。"""
    work = load_work(package)
    relation = _relation_in_book(work, id)
    a, b = relation.get("aId"), relation.get("bId")
    payload: dict[str, Any] = {"directed": directed}
    if start_id is not None:
        if not directed:
            raise InvalidTarget("改成没有方向时不用给 a_id（起点）")
        if start_id not in (a, b):
            raise InvalidTarget(f"a_id（起点）要是这条关系现在的一端：「{_concept_title(work, a)}」或「{_concept_title(work, b)}」")
        if start_id == b:
            payload.update({"aId": b, "bId": a})
    if payload == {"directed": bool(relation.get("directed", False))}:
        now = f"从「{_concept_title(work, a)}」指向「{_concept_title(work, b)}」" if relation.get("directed") else "没有方向"
        raise InvalidTarget(f"这条关系本来就是{now}，不用提")
    return _append_structural(package, thread_id, round_id, "card.fields", {"kind": "relation", "id": id}, payload, rationale)


# ---------------------------------------------------------------------------
# 对应正文：计划节点落在书稿哪里（作者 10-05：「要加上」——AI 能给计划节点加、改、删对应正文）。
#
# 一段对应正文是「从哪一章（哪个节拍）到哪一章（哪个节拍）」，可以带一个对应时间。和 `propose_plan_node` 的
# edit_body 是两回事：那个改的是节点自己的说明。三类提议 `plan.node.ref.add` / `.update` / `.remove`。
#
# **提之前就核落点**（同 `propose_plan_node_add` 那一段的理由：落点不对的提议采纳不了，又占着清单）。只有落点错
# 才是模型的错，回人话、说清去哪儿查；书被锁、版本更新之类照原样往上抛（`load_work` 抛的不是 `InvalidTarget`）。
# ---------------------------------------------------------------------------



def _beat_text_key(beat: Mapping[str, Any]) -> tuple[int, int, int]:
    """章里节拍的先后：同前端 `model.ts` 的 `beatsInTextOrder`——定了范围的按正文位置，没定的排在后面按序号。"""
    span = beat.get("range")
    start = span.get("start") if isinstance(span, Mapping) else None
    return (0, int(start), int(beat.get("position", 0))) if isinstance(start, int) else (1, 0, int(beat.get("position", 0)))


def _text_ref_slots(work: Mapping[str, Any]) -> dict[str, tuple[int, int]]:
    """全书里每个落点占哪几格（整章 = 这一章连同它的节拍；节拍一格）。

    排法同前端 `model.ts` 的 `buildNarrativeOrder`：卷按卷序、卷里按章序，不在任何卷里的章排在所有卷之后；章里节拍按
    正文先后。两边说的「先后」必须是同一套——前端照它画对应正文、算「这一处覆盖哪几章」。
    """
    volumes = sorted(_items(work, "volumes"), key=lambda volume: volume.get("position", 0))
    known = {volume.get("id") for volume in volumes}
    chapters = sorted(_items(work, "chapters"), key=lambda chapter: chapter.get("position", 0))
    ordered = [chapter for volume in volumes for chapter in chapters if chapter.get("volumeId") == volume.get("id")]
    ordered += [chapter for chapter in chapters if chapter.get("volumeId") not in known]
    slots: dict[str, tuple[int, int]] = {}
    slot = 0
    for chapter in ordered:
        start = slot
        slot += 1
        for beat in sorted(chapter.get("beats", []), key=_beat_text_key):
            slots[f"{chapter.get('id')}:{beat.get('id')}"] = (slot, slot)
            slot += 1
        slots[str(chapter.get("id"))] = (start, slot - 1)
    return slots


def _text_ref_point_label(work: Mapping[str, Any], chapter_id: str, beat_id: str | None) -> str:
    """「〈青绫纸〉」「〈青绫纸〉的节拍〈未拆的信〉」：报错里认得出是哪一处。"""
    chapter = next((item for item in _items(work, "chapters") if item.get("id") == chapter_id), {})
    label = f"〈{chapter.get('title') or chapter_id}〉"
    if beat_id is None:
        return label
    beat: Mapping[str, Any] = next((item for item in chapter.get("beats", []) if item.get("id") == beat_id), {})
    return f"{label}的节拍〈{beat.get('title') or beat_id}〉"


def _text_ref_node(work: Mapping[str, Any], node_id: str) -> Mapping[str, Any]:
    node = next((item for item in _items(work, "nodes") if item.get("id") == node_id), None)
    if node is None:
        raise InvalidTarget(
            f"找不到计划节点 {node_id}：node_id 要填计划节点的 id，先用 read_plan_node 查。"
            "这一轮刚用 propose_plan_node 提议新增的节点还不在书里，要等作者采纳之后才能给它加对应正文。"
        )
    return node


def _text_ref_of(work: Mapping[str, Any], node: Mapping[str, Any], ref_id: str) -> Mapping[str, Any]:
    ref = next((item for item in node.get("textRefs", []) if item.get("id") == ref_id), None)
    if ref is not None:
        return ref
    owner = next(
        (item for item in _items(work, "nodes") for one in item.get("textRefs", []) if one.get("id") == ref_id), None,
    )
    if owner is not None:
        raise InvalidTarget(
            f"对应正文 {ref_id} 挂在计划节点「{owner.get('title', '')}」上，不是「{node.get('title', '')}」的："
            "node_id 和 ref_id 要对得上，先用 read_plan_node 读这个节点，从回包的 text_refs 里取 id。"
        )
    raise InvalidTarget(
        f"计划节点「{node.get('title', '')}」没有对应正文 {ref_id}：ref_id 从 read_plan_node 回包的 text_refs 里取。"
    )


def _text_ref_landing(
    work: Mapping[str, Any], from_chapter_id: str, from_beat_id: str | None,
    to_chapter_id: str, to_beat_id: str | None, time_point_id: str | None, *, package: str | None = None,
) -> dict[str, Any]:
    """起止和对应时间落得下吗：章在、节拍是那一章的、起点不晚于终点、时间点在且不是文件夹。落得下就回提议要记的那五格。"""
    chapters = {str(item.get("id")): item for item in _items(work, "chapters")}
    for side, chapter_id, beat_id in (("起点", from_chapter_id, from_beat_id), ("终点", to_chapter_id, to_beat_id)):
        chapter = chapters.get(chapter_id)
        if chapter is None:
            if package is not None:
                _raise_if_pending(package, "chapter", chapter_id)
            raise InvalidTarget(f"{side}的章 {chapter_id} 不在书里：章 id 先用 list_chapters 查。")
        if beat_id is not None and not any(beat.get("id") == beat_id for beat in chapter.get("beats", [])):
            raise InvalidTarget(
                f"{side}的节拍 {beat_id} 不是〈{chapter.get('title') or chapter_id}〉这一章的节拍："
                "节拍 id 先用 read_chapter 读那一章查；整章就不填节拍。"
            )
    slots = _text_ref_slots(work)
    from_key = from_chapter_id if from_beat_id is None else f"{from_chapter_id}:{from_beat_id}"
    to_key = to_chapter_id if to_beat_id is None else f"{to_chapter_id}:{to_beat_id}"
    # 起点那一处的头不晚于终点那一处的尾：整章的终点盖到这一章最后一个节拍，「从这一章的某个节拍到这一章」照样成立。
    if slots[from_key][0] > slots[to_key][1]:
        raise InvalidTarget(
            f"起点{_text_ref_point_label(work, from_chapter_id, from_beat_id)}在终点"
            f"{_text_ref_point_label(work, to_chapter_id, to_beat_id)}后面：起点写在前、终点写在后，"
            "先后按书里的章序、同一章里按节拍先后；只对上一处就起点终点填同一个。"
        )
    if time_point_id is not None:
        point = next((item for item in _items(work, "timeNodes") if item.get("id") == time_point_id), None)
        if point is None:
            if package is not None:
                _raise_if_pending(package, "time_point", time_point_id)
            raise InvalidTarget(f"找不到时间点 {time_point_id}：先用 read_timeline 查；不挂对应时间就不填。")
        if point.get("kind") != "point":
            raise InvalidTarget(
                f"「{point.get('title', '')}」是时间轴上的文件夹，不是时间点：对应时间要挂在文件夹里的某一个时间点上。"
            )
    return {
        "from_chapter_id": from_chapter_id, "from_beat_id": from_beat_id,
        "to_chapter_id": to_chapter_id, "to_beat_id": to_beat_id, "time_point_id": time_point_id,
    }


def text_ref_cells(ref: Mapping[str, Any]) -> dict[str, Any]:
    """作品里一段对应正文（`from` / `to` / `timePointId`）摊成提议那五格。"""
    raw_start, raw_end = ref.get("from"), ref.get("to")
    start: Mapping[str, Any] = raw_start if isinstance(raw_start, Mapping) else {}
    end: Mapping[str, Any] = raw_end if isinstance(raw_end, Mapping) else {}
    return {
        "from_chapter_id": start.get("chapterId"), "from_beat_id": start.get("beatId"),
        "to_chapter_id": end.get("chapterId"), "to_beat_id": end.get("beatId"),
        "time_point_id": ref.get("timePointId"),
    }


def propose_text_ref_add(
    package: str, thread_id: str, round_id: str, node_id: str, from_chapter_id: str, from_beat_id: str | None,
    to_chapter_id: str, to_beat_id: str | None, time_point_id: str | None, rationale: str,
) -> dict[str, Any]:
    work = load_work(package)
    node = _text_ref_node(work, node_id)
    cells = _text_ref_landing(work, from_chapter_id, from_beat_id, to_chapter_id, to_beat_id, time_point_id, package=package)
    if any(text_ref_cells(ref) == cells for ref in node.get("textRefs", [])):
        raise InvalidTarget(f"计划节点「{node.get('title', '')}」已经有一段一模一样的对应正文，不用再加。")
    return _append_structural(
        package, thread_id, round_id, "plan.node.ref.add", {"node_id": node_id}, {"id": _new_ulid(), **cells}, rationale,
    )


def propose_text_ref_update(
    package: str, thread_id: str, round_id: str, node_id: str, ref_id: str, from_chapter_id: str,
    from_beat_id: str | None, to_chapter_id: str, to_beat_id: str | None, time_point_id: str | None, rationale: str,
) -> dict[str, Any]:
    work = load_work(package)
    node = _text_ref_node(work, node_id)
    ref = _text_ref_of(work, node, ref_id)
    cells = _text_ref_landing(work, from_chapter_id, from_beat_id, to_chapter_id, to_beat_id, time_point_id, package=package)
    if text_ref_cells(ref) == cells:
        raise InvalidTarget("这一处对应正文的起止和对应时间和现在一样，什么都没改。")
    return _append_structural(
        package, thread_id, round_id, "plan.node.ref.update", {"node_id": node_id, "ref_id": ref_id}, cells, rationale,
    )


def propose_text_ref_remove(package: str, thread_id: str, round_id: str, node_id: str, ref_id: str, rationale: str) -> dict[str, Any]:
    work = load_work(package)
    _text_ref_of(work, _text_ref_node(work, node_id), ref_id)
    return _append_structural(
        package, thread_id, round_id, "plan.node.ref.remove", {"node_id": node_id, "ref_id": ref_id}, {}, rationale,
    )


def propose_description_change(
    package: str, thread_id: str, round_id: str, target: Mapping[str, Any],
    new_description: str, rationale: str, at: str | None = None,
    now_time_id: str | None = None,
) -> dict[str, Any]:
    """Append a card or plan description proposal without changing work.

    The plan-node/card split is resolved from the target id; optional kind/type
    fields are only consistency checks.
    """
    work = load_work(package)
    actual_kind, _ = resolve_target(work, target.get("id"))
    clean_target = dict(target)
    supplied = clean_target.get("kind") if actual_kind != "plan.node" else clean_target.get("type")
    expected = actual_kind if actual_kind != "plan.node" else "plan.node"
    if supplied is not None and supplied != expected:
        raise InvalidTarget(f"target.kind 与 id 不一致：id 是 {actual_kind}，但你传的是 {supplied}")
    kind = "plan.node.body" if actual_kind == "plan.node" else "card.description"
    if actual_kind == "plan.node":
        clean_target["type"] = "plan.node"
    if kind == "card.description":
        clean_target["kind"] = actual_kind
        at = resolve_at_alias(at, now_time_id)
        if at is None:
            raise InvalidTarget(
                '请写明要改哪一刻：写 "now" 改你此刻停着的那一刻，写 "origin" 改初始描述，或者直接给时间点 id'
            )
        at_id = None if at == "origin" else at
        if at not in ("origin",) and not any(
            item.get("id") == at and item.get("kind") == "point"
            for item in work.get("timeNodes", [])
        ):
            _raise_if_pending(package, "time_point", at)
            raise InvalidTarget(f"查不到要写入的时间点：{at}")
        clean_target["at"] = at_id
    item = append_item(
        package, thread_id=thread_id, round_id=round_id, kind=kind, target=clean_target,
        payload={"description": new_description}, rationale=rationale,
        base=proposal_base(package, kind, clean_target),
    )
    if kind == "card.description":
        work = load_work(package)
        card_id = clean_target["id"]
        card = next(item for key in ("concepts", "relations") for item in work.get(key, [])
                    if item.get("id") == card_id)
        ranks = point_ranks(work)
        start_rank = -1 if clean_target["at"] is None else ranks[clean_target["at"]]
        later = sorted(snapshot_id for snapshot_id in (card.get("snapshots", {}) or {})
                       if snapshot_id in ranks and ranks[snapshot_id] > start_rank)
        until = later[0] if later else None
        item["effective_range"] = {"from": _time_shape(work, clean_target["at"]),
                                    "until": _time_shape(work, until) if until else None}
        item["covers"] = [str(node["id"]) for node in _time_nodes(work)
                           if node.get("kind") == "point" and point_rank(work, str(node["id"])) >= start_rank
                           and (until is None or point_rank(work, str(node["id"])) < ranks.get(until, float("inf")))]
    return {"message": f"已记入清单第 {item['position'] + 1} 条", "item": item}


# This module once carried a dead Chinese alias table; author-facing names now live only in
# frontend/src/agent/toolNames.ts, while the model and contract use English tool names.
