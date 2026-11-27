"""采纳那一刻后端的判定（设计 `docs/ai-decide/design-adopt-on-backend.md` 第二节 A）：这一条此刻能不能采纳、采纳要写什么。

判定留两份：卡上「能不能应用」要跟着作者打字即时变，前端那一份（`changeList.ts` 的 `assess`）只读、只管显示；这里是采纳那一刻的权威。
两份靠 `contracts/adopt-cases.json` 对拍（`cases` 那一段，期望值由前端现在的判定跑出来冻住，`test_adopt_contract.py` 逐条比）。**只比
`outcome` 和 `apply`**，卡面上摆的字不进这里。

`work` 是 `GET /work` 的形状（`storage.load_work`）。`apply` 是前端 `ChangeApply` 的 JSON（`{"to": "chapterRemove", "id": …}`），写书那一步
（`adopt.py` 的登记表）照它调领域函数。

一类一个函数，照前端那一支逐行移植，函数名后面注着前端是哪一个；判定里写着的每一种 `outcome` 在合同里都有用例（`test_adopt_contract.py`
的覆盖测试）。删章、删节拍前端只判「认不出 / 不在 / 能应用」三种，没有「原文已变」（CONTROL 11-02 核过）。
"""
from __future__ import annotations

from collections.abc import Callable, Mapping
from typing import Any, Literal

from . import (
    adopt_moves,
    adopt_rest5,
    adopt_structure,
    adopt_text,
    field_templates,
    rule_scopes,
    structural_change,
)
from .manuscript_structure import utf16_len
from .projection import field_value_at, version_at

Outcome = Literal["ready", "drifted", "missing", "ambiguous", "unrecognised"]
Verdict = dict[str, Any]
"""`{"outcome": …, "apply": ChangeApply 或 None}`：`ready` 带 `apply`；`drifted` 可带可不带（`card_category.add` 同名不给采纳时为 `None`）；别的是 `None`。"""


def _verdict(outcome: Outcome, apply: dict[str, Any] | None = None) -> Verdict:
    return {"outcome": outcome, "apply": apply if outcome in {"ready", "drifted"} else None}


def _str(source: Mapping[str, Any], key: str) -> str | None:
    """前端的 `str(source, key)`：是字符串才算，别的（缺、`null`、数字）都是 `None`。"""
    value = source.get(key)
    return value if isinstance(value, str) else None


def _opt_str(source: Mapping[str, Any], key: str) -> tuple[str | None] | None:
    """前端的 `optStr`：`null` 和字符串是一个值（装在一元组里），缺了或别的类型是 `None`。"""
    if key in source and source[key] is None:
        return (None,)
    value = source.get(key)
    return (value,) if isinstance(value, str) else None


def _exists(base: Mapping[str, Any]) -> bool:
    return base.get("exists") is True


def _rows(value: Any) -> list[Mapping[str, Any]]:
    """前端的 `rowsOf`：是列表就留下里面的对象，别的一律当空。"""
    return [row for row in value if isinstance(row, Mapping)] if isinstance(value, list) else []


def _find(rows: Any, item_id: str) -> Mapping[str, Any] | None:
    return next((row for row in _rows(rows) if row.get("id") == item_id), None)


def _beat(work: Mapping[str, Any], beat_id: str) -> Mapping[str, Any] | None:
    for chapter in _rows(work.get("chapters")):
        found = _find(chapter.get("beats"), beat_id)
        if found is not None:
            return found
    return None


# ---------------------------------------------------------------------------
# 稿子那一族的两类删除（前端 `assessRecordRemove`）：只看 payload 里那个 id 在不在。
# ---------------------------------------------------------------------------

def _record_remove(key: str, to: str, payload: Mapping[str, Any], found: Callable[[str], bool]) -> Verdict:
    target_id = _str(payload, key)
    if target_id is None or target_id == "":
        return _verdict("unrecognised")
    if not found(target_id):
        return _verdict("missing")
    return _verdict("ready", {"to": to, "id": target_id})


def judge_chapter_remove(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`chapter.remove`（前端 `assessChapterRemove`）。"""
    return _record_remove("chapterId", "chapterRemove", item["payload"],
                          lambda one: _find(work.get("chapters"), one) is not None)


def judge_beat_remove(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`beat.remove`（前端 `assessBeatRemove`）。"""
    return _record_remove("beatId", "beatRemove", item["payload"], lambda one: _beat(work, one) is not None)


# ---------------------------------------------------------------------------
# 结构族那三类删除（前端 `structuralMissing` / `structuralVerdict`）：叠加走 `structural_change.merge`，同前端 `mergeChange`。
# ---------------------------------------------------------------------------

def _structural(kind: str, item: Mapping[str, Any], current: Mapping[str, Any] | None, drift: Callable[[], bool],
                apply: dict[str, Any]) -> Verdict:
    target, payload, base = item["target"], item["payload"], item["base"]
    if not _exists(base) or current is None:
        merged = structural_change.merge(kind, target, payload, {})
        return _verdict("unrecognised" if "skip" in merged else "missing")
    merged = structural_change.merge(kind, target, payload, current)
    if "skip" in merged:
        return _verdict("unrecognised")
    return _verdict("drifted" if drift() else "ready", apply)


def judge_time_point_remove(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`time.point.remove`（前端 `assessTimePointRemove`）：漂移比标题。文件夹也是一条时刻，不按 kind 挑。"""
    node_id = _str(item["target"], "id")
    if node_id is None or node_id == "":
        return _verdict("unrecognised")
    now = _find(work.get("timeNodes"), node_id)
    return _structural("time.point.remove", item, now,
                       lambda: _str(item["base"], "title") != (now or {}).get("title"),
                       {"to": "timePointRemove", "id": node_id})


def judge_plan_node_remove(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`plan.node.remove`（前端 `assessPlanNodeRemove`）：漂移比标题。"""
    node_id = _str(item["target"], "id")
    if node_id is None or node_id == "":
        return _verdict("unrecognised")
    now = _find(work.get("nodes"), node_id)
    return _structural("plan.node.remove", item, now,
                       lambda: _str(item["base"], "title") != (now or {}).get("title"),
                       {"to": "planNodeRemove", "id": node_id})


def judge_relation_remove(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`relation.remove`（前端 `assessRelationRemove`）：分类、线上的字哪一样变了都算已变。

    `base` 里没有 `value` 那一格是迁移之前记下的老提议，那时的 `type` 就是线上的字：拿它比现在的 `value`，不比分类。"""
    relation_id = _str(item["target"], "id")
    if relation_id is None or relation_id == "":
        return _verdict("unrecognised")
    now = _find(work.get("relations"), relation_id)
    base = item["base"]

    def drifted() -> bool:
        current = now or {}
        if "value" not in base:
            return _str(base, "type") != current.get("value")
        return _str(base, "type") != current.get("type") or _str(base, "value") != current.get("value")

    return _structural("relation.remove", item, now, drifted, {"to": "relationRemove", "id": relation_id})


# ---------------------------------------------------------------------------
# 删概念卡（前端 `assessCardRemove`，走稿子那一族、不走结构族）。
# ---------------------------------------------------------------------------

def judge_card_remove(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`card.remove`：卡不在 → missing；名字和 base 不一样、或者连带删掉的关系卡和提议那一刻不是同几张 → drifted，照给采纳。"""
    target, base = item["target"], item["base"]
    card_id = _str(target, "id")
    if card_id is None or card_id == "" or ("kind" in target and target["kind"] != "concept"):
        return _verdict("unrecognised")
    now = _find(work.get("concepts"), card_id)
    if not _exists(base) or now is None:
        return _verdict("missing")
    ties = {row.get("id") for row in _rows(work.get("relations")) if card_id in (row.get("aId"), row.get("bId"))}
    listed = {_str(row, "id") for row in _rows(base.get("relations"))}
    cascade_moved = len(ties) != len(listed) or any(one is None or one not in ties for one in listed)
    drifted = _str(base, "title") != now.get("title") or cascade_moved
    return _verdict("drifted" if drifted else "ready", {"to": "conceptRemove", "id": card_id})


# ---------------------------------------------------------------------------
# 删一段对应正文（前端 `assessPlanNodeRefRemove`）。
# ---------------------------------------------------------------------------

def _ref_cells(source: Mapping[str, Any]) -> tuple[tuple[str, str | None, str, str | None], str | None] | None:
    """前端 `refCellsOf`：提议里那五格（蛇形）读成（起止，对应时间）。形状不对回 `None`。"""
    from_chapter, to_chapter = _str(source, "from_chapter_id"), _str(source, "to_chapter_id")
    from_beat, to_beat = _opt_str(source, "from_beat_id"), _opt_str(source, "to_beat_id")
    time_point = _opt_str(source, "time_point_id")
    if not from_chapter or not to_chapter or from_beat is None or to_beat is None or time_point is None:
        return None
    return (from_chapter, from_beat[0], to_chapter, to_beat[0]), time_point[0]


def _span_of(ref: Mapping[str, Any]) -> tuple[Any, Any, Any, Any]:
    start, end = ref.get("from") or {}, ref.get("to") or {}
    return start.get("chapterId"), start.get("beatId"), end.get("chapterId"), end.get("beatId")


def judge_plan_node_ref_remove(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`plan.node.ref.remove`：节点或那一段不在 → missing；那一段现在和提议那一刻不一样了 → drifted（删的还是这一段，照给采纳）。"""
    target = item["target"]
    node_id, ref_id = _str(target, "node_id"), _str(target, "ref_id")
    if not node_id or not ref_id:
        return _verdict("unrecognised")
    node = _find(work.get("nodes"), node_id)
    now = None if node is None else _find(node.get("textRefs"), ref_id)
    if now is None:
        return _verdict("missing")
    was = _ref_cells(item["base"])
    drifted = was is not None and (_span_of(now) != was[0] or now.get("timePointId") != was[1])
    return _verdict("drifted" if drifted else "ready", {"to": "planNodeRefRemove", "nodeId": node_id, "refId": ref_id})


def _beat_chapter(work: Mapping[str, Any], beat_id: str) -> str | None:
    for chapter in _rows(work.get("chapters")):
        if _find(chapter.get("beats"), beat_id) is not None:
            cid = chapter.get("id")
            return str(cid) if isinstance(cid, str) else None
    return None


def _is_field_value(value: Any) -> bool:
    return value is None or isinstance(value, str) or (isinstance(value, list) and all(isinstance(one, str) for one in value))


def _field_values_side(source: Any) -> dict[str, Any] | None:
    """前端 `fieldValuesSide`：非空字典，键非空字符串，值都是一格字段值的形状。"""
    if not isinstance(source, Mapping):
        return None
    out: dict[str, Any] = {}
    for field_id, one in source.items():
        if not isinstance(field_id, str) or field_id == "" or not _is_field_value(one):
            return None
        out[field_id] = list(one) if isinstance(one, list) else one
    return out if out else None


def _template_side(value: Any) -> list[dict[str, Any]] | None:
    """前端 `templateSide`：字段表形状核对（不查 ULID、保留原始 name / label）。"""
    if not isinstance(value, list):
        return None
    fields: list[dict[str, Any]] = []
    seen_ids: set[str] = set()
    seen_names: set[str] = set()
    allowed_keys = {"id", "name", "type", "options"}
    for one in value:
        if not isinstance(one, Mapping) or any(key not in allowed_keys for key in one):
            return None
        fid, name, ftype = one.get("id"), one.get("name"), one.get("type")
        if not isinstance(fid, str) or fid == "" or fid in seen_ids:
            return None
        if not isinstance(name, str) or field_templates.fold(name) == "" or field_templates.fold(name) in seen_names:
            return None
        if ftype not in ("text", "single", "multi"):
            return None
        raw_options = [] if "options" not in one or one["options"] is None and "options" not in one else one.get("options")
        if "options" not in one:
            raw_options = []
        if not isinstance(raw_options, list) or (ftype == "text" and len(raw_options) > 0):
            return None
        kept: list[dict[str, str]] = []
        opt_ids: set[str] = set()
        opt_labels: set[str] = set()
        for option in raw_options:
            if not isinstance(option, Mapping):
                return None
            oid, label = option.get("id"), option.get("label")
            if not isinstance(oid, str) or oid == "" or not isinstance(label, str):
                return None
            folded = field_templates.fold(label)
            if folded == "" or oid in opt_ids or folded in opt_labels:
                return None
            opt_ids.add(oid)
            opt_labels.add(folded)
            kept.append({"id": oid, "label": label})
        seen_ids.add(fid)
        seen_names.add(field_templates.fold(name))
        fields.append({"id": fid, "name": name, "type": ftype, "options": kept})
    return fields


def _value_ok(field: Mapping[str, Any], value: Any) -> bool:
    """前端 `valueProblem(field, value) === null`。"""
    ftype = field.get("type")
    opt_ids = [opt.get("id") for opt in _rows(field.get("options"))]
    if ftype == "text":
        return isinstance(value, str)
    if ftype == "single":
        return value is None or (isinstance(value, str) and value in opt_ids)
    if not isinstance(value, list) or len(set(value)) != len(value):
        return False
    return all(isinstance(item, str) and item in opt_ids for item in value)


def _values_land(values: Mapping[str, Any], fields: list[Mapping[str, Any]]) -> bool:
    """前端 `nodeValuesLand`：每一格都在模板里且值合法。"""
    by_id = {str(field.get("id")): field for field in fields}
    return all(field_id in by_id and _value_ok(by_id[field_id], value) for field_id, value in values.items())


def _category_fields(work: Mapping[str, Any], card_kind: str, card_type: str) -> list[Mapping[str, Any]]:
    if card_type == "":
        return []
    for cat in _rows(work.get("cardCategories")):
        if cat.get("kind") == card_kind and cat.get("name") == card_type:
            return _rows(cat.get("fields"))
    return []


def _is_scope_list(value: Any) -> bool:
    """前端 `isScopeList`：四档键的子集、无重复、按规范顺序。"""
    if not isinstance(value, list) or not all(isinstance(one, str) and one in rule_scopes.RULE_SCOPES for one in value):
        return False
    if len(set(value)) != len(value):
        return False
    return rule_scopes.normalize_scope(value) == value


def _endpoint_exists(end: str | None, work: Mapping[str, Any]) -> bool:
    return end is None or _find(work.get("timeNodes"), end) is not None


def _time_landing_exists(parent_id: str | None, after_id: str | None, work: Mapping[str, Any]) -> bool:
    if parent_id is not None:
        parent = _find(work.get("timeNodes"), parent_id)
        if parent is None or parent.get("kind") != "folder":
            return False
    if after_id is None:
        return True
    after = _find(work.get("timeNodes"), after_id)
    return after is not None and after.get("parentId") == parent_id


def _plan_landing_exists(line_id: str, parent_id: str | None, after_id: str | None, work: Mapping[str, Any]) -> bool:
    if _find(work.get("lines"), line_id) is None:
        return False
    if parent_id is not None and _find(work.get("nodes"), parent_id) is None:
        return False
    if after_id is None:
        return True
    after = _find(work.get("nodes"), after_id)
    return after is not None and after.get("lineId") == line_id and after.get("parentId") == parent_id


def _range_cells(source: Mapping[str, Any]) -> tuple[int | None, int | None] | None:
    start, end = source.get("rangeStart"), source.get("rangeEnd")
    if start is None and end is None:
        return None, None
    if type(start) is int and type(end) is int and start < end:
        return start, end
    return None


def _range_fits(text: Any, start: int, end: int) -> bool:
    return isinstance(text, str) and 0 <= start < end <= utf16_len(text)


def _overlaps_beats(chapter: Mapping[str, Any], start: int, end: int) -> bool:
    for other in _rows(chapter.get("beats")):
        rng = other.get("range")
        if isinstance(rng, Mapping):
            o_start, o_end = rng.get("start"), rng.get("end")
            if type(o_start) is int and type(o_end) is int and start < o_end and o_start < end:
                return True
    return False


def _ref_landing_exists(span: Mapping[str, Any], time_point_id: str | None, work: Mapping[str, Any]) -> bool:
    def point_fits(point: Mapping[str, Any]) -> bool:
        cid = point["chapterId"]
        bid = point["beatId"]
        if _find(work.get("chapters"), cid) is None:
            return False
        return not bid or _beat_chapter(work, bid) == cid

    return (
        point_fits(span["from"])
        and point_fits(span["to"])
        and (time_point_id is None or _find(work.get("timeNodes"), time_point_id) is not None)
    )


# ---------------------------------------------------------------------------
# 第 2 批：十五类新增（前端 `assess*Add`）
# ---------------------------------------------------------------------------

def judge_time_point_add(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`time.point.add`（前端 `assessTimePointAdd`）。"""
    target, payload = item["target"], item["payload"]
    title = _str(payload, "title")
    parent, after = _opt_str(target, "parent_id"), _opt_str(target, "after_id")
    if not title or parent is None or after is None:
        return _verdict("unrecognised")
    if not _time_landing_exists(parent[0], after[0], work):
        return _verdict("missing")
    raw_id = _str(payload, "id")
    desc = _str(payload, "description")
    return _verdict("ready", {
        "to": "timePointAdd",
        "id": raw_id if raw_id else None,
        "parentId": parent[0],
        "afterId": after[0],
        "title": title,
        "description": desc if desc is not None else "",
    })


def judge_time_folder_add(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`time.folder.add`（前端 `assessTimeFolderAdd`）。"""
    payload = item["payload"]
    folder_id = _str(payload, "folderId")
    title = _str(payload, "title")
    parent, after = _opt_str(payload, "parentId"), _opt_str(payload, "afterId")
    if not folder_id or title is None or not title.strip() or parent is None or after is None:
        return _verdict("unrecognised")
    if not _time_landing_exists(parent[0], after[0], work):
        return _verdict("missing")
    desc = _str(payload, "description")
    return _verdict("ready", {
        "to": "timeFolderAdd",
        "folderId": folder_id,
        "parentId": parent[0],
        "afterId": after[0],
        "title": title,
        "description": desc if desc is not None else "",
    })


def judge_plan_node_add(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`plan.node.add`（前端 `assessPlanNodeAdd`）。"""
    target, payload = item["target"], item["payload"]
    node_id = _str(payload, "id")
    title = _str(payload, "title")
    line_id = _str(target, "line_id")
    parent, after = _opt_str(target, "parent_id"), _opt_str(target, "after_id")
    if not node_id or not title or not line_id or parent is None or after is None:
        return _verdict("unrecognised")
    has_values = "values" in payload
    values = _field_values_side(payload["values"]) if has_values else {}
    if values is None:
        return _verdict("unrecognised")
    line = _find(work.get("lines"), line_id)
    template = _rows(line.get("fields")) if line is not None else []
    if not _plan_landing_exists(line_id, parent[0], after[0], work) or not _values_land(values, template):
        return _verdict("missing")
    body = _str(payload, "body")
    apply: dict[str, Any] = {
        "to": "planNodeAdd",
        "id": node_id,
        "lineId": line_id,
        "parentId": parent[0],
        "afterId": after[0],
        "title": title,
        "body": body if body is not None else "",
    }
    if has_values:
        apply["values"] = values
    return _verdict("ready", apply)


def judge_plan_node_ref_add(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`plan.node.ref.add`（前端 `assessPlanNodeRefAdd`）。"""
    target, payload = item["target"], item["payload"]
    node_id = _str(target, "node_id")
    ref_id = _str(payload, "id")
    cells = _ref_cells(payload)
    if not node_id or not ref_id or cells is None:
        return _verdict("unrecognised")
    (fc, fb, tc, tb), tp = cells
    span = {"from": {"chapterId": fc, "beatId": fb}, "to": {"chapterId": tc, "beatId": tb}}
    if _find(work.get("nodes"), node_id) is None or not _ref_landing_exists(span, tp, work):
        return _verdict("missing")
    return _verdict("ready", {"to": "planNodeRefAdd", "nodeId": node_id, "refId": ref_id, "span": span, "timePointId": tp})


def judge_chapter_add(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`chapter.add`（前端 `assessChapterAdd`）。"""
    payload = item["payload"]
    chapter_id = _str(payload, "chapterId")
    title = _str(payload, "title")
    text = _str(payload, "text")
    outline = _str(payload, "outline")
    volume = _opt_str(payload, "volumeId")
    after = _opt_str(payload, "afterId")
    if (
        not chapter_id or title is None or not title.strip()
        or text is None or outline is None or volume is None or after is None
    ):
        return _verdict("unrecognised")
    if volume[0] is not None and _find(work.get("volumes"), volume[0]) is None:
        return _verdict("missing")
    if after[0] is not None:
        landing = _find(work.get("chapters"), after[0])
        if landing is None or landing.get("volumeId") != volume[0]:
            return _verdict("missing")
    return _verdict("ready", {
        "to": "chapterAdd",
        "chapterId": chapter_id,
        "volumeId": volume[0],
        "afterId": after[0],
        "title": title,
        "text": text,
        "outline": outline,
    })


def judge_beat_add(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`beat.add`（前端 `assessBeatAdd`）：范围落不下或压到现有节拍时 `drifted` 且仍带 `apply`。"""
    payload = item["payload"]
    beat_id = _str(payload, "beatId")
    chapter_id = _str(payload, "chapterId")
    title = _str(payload, "title")
    color = _str(payload, "color")
    after = _opt_str(payload, "afterId")
    rng = _range_cells(payload)
    tail = payload.get("tailFollowing")
    if (
        not beat_id or not chapter_id or title is None or not title.strip()
        or color is None or after is None or rng is None or not isinstance(tail, bool)
    ):
        return _verdict("unrecognised")
    chapter = _find(work.get("chapters"), chapter_id)
    if chapter is None:
        return _verdict("missing")
    if after[0] is not None and _beat_chapter(work, after[0]) != chapter_id:
        return _verdict("missing")
    r_start, r_end = rng
    lands = (
        r_start is None or r_end is None
        or (_range_fits(chapter.get("text"), r_start, r_end) and not _overlaps_beats(chapter, r_start, r_end))
    )
    return _verdict("ready" if lands else "drifted", {
        "to": "beatAdd",
        "beatId": beat_id,
        "chapterId": chapter_id,
        "afterId": after[0],
        "title": title,
        "rangeStart": r_start,
        "rangeEnd": r_end,
        "color": color,
        "tailFollowing": tail,
    })


def judge_volume_add(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`volume.add`（前端 `assessVolumeAdd`）。"""
    payload = item["payload"]
    volume_id = _str(payload, "volumeId")
    title = _str(payload, "title")
    outline = _str(payload, "outline")
    after = _opt_str(payload, "afterId")
    if not volume_id or title is None or not title.strip() or outline is None or after is None:
        return _verdict("unrecognised")
    if after[0] is not None and _find(work.get("volumes"), after[0]) is None:
        return _verdict("missing")
    return _verdict("ready", {
        "to": "volumeAdd",
        "volumeId": volume_id,
        "afterId": after[0],
        "title": title,
        "outline": outline,
    })


def judge_story_line_add(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`story_line.add`（前端 `assessStoryLineAdd`）。"""
    target, payload = item["target"], item["payload"]
    line_id = _str(payload, "id")
    title = _str(payload, "title")
    color = _str(payload, "color")
    after = _opt_str(target, "after_id")
    if not line_id or title is None or not title.strip() or color is None or after is None:
        return _verdict("unrecognised")
    has_desc = "description" in payload
    has_fields = "fields" in payload
    desc = _str(payload, "description") if has_desc else ""
    fields = _template_side(payload["fields"]) if has_fields else []
    if desc is None or fields is None:
        return _verdict("unrecognised")
    if after[0] is not None and _find(work.get("lines"), after[0]) is None:
        return _verdict("missing")
    apply: dict[str, Any] = {
        "to": "storyLineAdd",
        "id": line_id,
        "afterId": after[0],
        "title": title,
        "color": color,
    }
    if has_desc:
        apply["description"] = desc
    if has_fields:
        apply["fields"] = fields
    return _verdict("ready", apply)


def judge_relation_add(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`relation.add`（前端 `assessRelationAdd`）。"""
    target, payload = item["target"], item["payload"]
    rel_id = _str(payload, "id")
    legacy = "value" not in payload
    rel_type = ("" if _str(payload, "type") is not None else None) if legacy else _str(payload, "type")
    value = _str(payload, "type") if legacy else _str(payload, "value")
    desc = _str(payload, "description")
    a_id, b_id = _str(target, "a_id"), _str(target, "b_id")
    if not rel_id or rel_type is None or value is None or desc is None or a_id is None or b_id is None or a_id == b_id:
        return _verdict("unrecognised")
    has_values = "values" in payload
    values = _field_values_side(payload["values"]) if has_values else {}
    if values is None:
        return _verdict("unrecognised")
    template = _category_fields(work, "relation", rel_type)
    if _find(work.get("concepts"), a_id) is None or _find(work.get("concepts"), b_id) is None or not _values_land(values, template):
        return _verdict("missing")
    apply: dict[str, Any] = {
        "to": "relationAdd",
        "id": rel_id,
        "aId": a_id,
        "bId": b_id,
        "type": rel_type,
        "value": value,
        "directed": bool(payload.get("directed")),
        "description": desc,
    }
    if has_values:
        apply["values"] = values
    return _verdict("ready", apply)


def judge_card_add(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`card.add`（前端 `assessCardAdd`）。"""
    target, payload = item["target"], item["payload"]
    card_kind = _str(target, "kind")
    card_id = _str(payload, "id")
    title = _str(payload, "title")
    card_type = _str(payload, "type")
    desc = _str(payload, "description")
    from_tp = _opt_str(payload, "exists_from")
    until_tp = _opt_str(payload, "exists_until")
    if (
        card_kind != "concept" or not card_id or title is None or not title.strip()
        or card_type is None or (card_type != "" and not card_type.strip())
        or desc is None or from_tp is None or until_tp is None
    ):
        return _verdict("unrecognised")
    has_values = "values" in payload
    values = _field_values_side(payload["values"]) if has_values else {}
    if values is None:
        return _verdict("unrecognised")
    template = _category_fields(work, "concept", card_type)
    if not _endpoint_exists(from_tp[0], work) or not _endpoint_exists(until_tp[0], work) or not _values_land(values, template):
        return _verdict("missing")
    apply: dict[str, Any] = {
        "to": "cardAdd",
        "cardKind": card_kind,
        "cardId": card_id,
        "cardType": card_type,
        "title": title,
        "description": desc,
        "existsFrom": from_tp[0],
        "existsUntil": until_tp[0],
        "afterId": None,
    }
    if has_values:
        apply["values"] = values
    return _verdict("ready", apply)


def judge_card_category_add(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`card_category.add`（前端 `assessCardCategoryAdd`）：同类已有同名 → `drifted` 且不带 `apply`。"""
    target, payload = item["target"], item["payload"]
    card_kind = _str(target, "card_kind")
    after = _opt_str(target, "after_id")
    cat_id = _str(payload, "id")
    name = _str(payload, "name")
    desc = _str(payload, "description")
    template = _str(payload, "template")
    fields = _template_side(payload.get("fields"))
    if (
        card_kind not in ("concept", "relation") or after is None or not cat_id
        or name is None or not name.strip() or desc is None or template is None or fields is None
    ):
        return _verdict("unrecognised")
    group = [cat for cat in _rows(work.get("cardCategories")) if cat.get("kind") == card_kind]
    if after[0] is not None and not any(cat.get("id") == after[0] for cat in group):
        return _verdict("missing")
    if any(cat.get("name") == name for cat in group):
        return _verdict("drifted", None)
    return _verdict("ready", {
        "to": "cardCategoryAdd",
        "id": cat_id,
        "cardKind": card_kind,
        "afterId": after[0],
        "name": name,
        "description": desc,
        "template": template,
        "fields": fields,
    })


def judge_material_add(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`material.add`（前端 `assessMaterialAdd`）。"""
    payload = item["payload"]
    material_id = _str(payload, "materialId")
    title = _str(payload, "title")
    body = _str(payload, "body")
    use_when = _str(payload, "useWhen")
    after = _opt_str(payload, "afterId")
    if (
        not material_id or title is None or not title.strip()
        or body is None or use_when is None or after is None
    ):
        return _verdict("unrecognised")
    if after[0] is not None and _find(work.get("materials"), after[0]) is None:
        return _verdict("missing")
    return _verdict("ready", {
        "to": "materialAdd",
        "materialId": material_id,
        "afterId": after[0],
        "title": title,
        "body": body,
        "useWhen": use_when,
    })


def judge_writing_rule_add(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`writing.rule.add`（前端 `assessWritingRuleAdd`）：只有 `unrecognised` 和 `ready`。"""
    payload = item["payload"]
    rule_id = _str(payload, "ruleId")
    text = _str(payload, "text")
    scope = [] if "scope" not in payload else (list(payload["scope"]) if _is_scope_list(payload["scope"]) else None)
    if not rule_id or text is None or not text.strip() or scope is None:
        return _verdict("unrecognised")
    return _verdict("ready", {
        "to": "writingRuleAdd",
        "ruleId": rule_id,
        "text": text,
        "scope": scope,
        "sourceItemId": str(item["id"]),
    })


def judge_note_add(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`note.add`（前端 `assessNoteAdd`）。"""
    payload = item["payload"]
    note_id = _str(payload, "noteId")
    body = _str(payload, "body")
    folder = _opt_str(payload, "folderId")
    if not note_id or body is None or not body.strip() or folder is None:
        return _verdict("unrecognised")
    if folder[0] is not None and _find(work.get("noteFolders"), folder[0]) is None:
        return _verdict("missing")
    return _verdict("ready", {"to": "noteAdd", "noteId": note_id, "folderId": folder[0], "body": body})


def judge_note_folder_add(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`note.folder.add`（前端 `assessNoteFolderAdd`）。"""
    payload = item["payload"]
    folder_id = _str(payload, "folderId")
    title = _str(payload, "title")
    parent = _opt_str(payload, "parentId")
    if not folder_id or title is None or not title.strip() or parent is None:
        return _verdict("unrecognised")
    if parent[0] is not None and _find(work.get("noteFolders"), parent[0]) is None:
        return _verdict("missing")
    return _verdict("ready", {"to": "noteFolderAdd", "folderId": folder_id, "title": title, "parentId": parent[0]})


# ---------------------------------------------------------------------------
# 第 3 批：整格改字二十类（单子 order-adopt-b3，前端 `assess*` 那几支逐行移植）
#
# 「原文已变」只比这一条要写的那几格（作者动过别的格不算），比的是提议那一刻记下的 `base`。AI / 替身那一路判成 `drifted` 一律不写（D-1，
# `adopt._writes`）。卡面上摆的字（detail、changedField）不搬。
# ---------------------------------------------------------------------------

def _same(a: Any, b: Any) -> bool:
    """前端的 `===`：同一种类型、同一个值（`None` 只等于 `None`；`True` 不等于 `1`）。"""
    if a is None or b is None:
        return a is None and b is None
    return type(a) is type(b) and bool(a == b)


def _same_value(a: Any, b: Any) -> bool:
    """前端 `sameValue`（`fieldTemplates.ts`）：空值之间不分，列表逐项比，别的照 `===`。"""
    def empty(value: Any) -> bool:
        return value is None or value == "" or (isinstance(value, list) and len(value) == 0)

    if empty(a) and empty(b):
        return True
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(_same(x, y) for x, y in zip(a, b, strict=True))
    return _same(a, b)


def _card_of(work: Mapping[str, Any], card_kind: str, card_id: str) -> Mapping[str, Any] | None:
    return _find(work.get("concepts" if card_kind == "concept" else "relations"), card_id)


def _card_text_at(work: Mapping[str, Any], card_kind: str, card_id: str, at: str | None) -> str | None:
    """前端 `cardTextAt`：`at` 是 `None` 读最初那一份描述，否则读那一刻在用的那一版（接着用前面的，`version_at`）。卡不在是 `None`。"""
    card = _card_of(work, card_kind, card_id)
    if card is None:
        return None
    if at is None:
        return str(card.get("description", ""))
    return str(version_at(work, card, at)["text"])


def _beat_of(work: Mapping[str, Any], beat_id: str) -> Mapping[str, Any] | None:
    for chapter in _rows(work.get("chapters")):
        found = _find(chapter.get("beats"), beat_id)
        if found is not None:
            return found
    return None


def judge_plan_node_body(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`plan.node.body`（前端 `assessNodeBody`）：节点不在 → missing；正文 ≠ base → drifted。"""
    target, payload, base = item["target"], item["payload"], item["base"]
    node_id, proposed = _str(target, "id"), _str(payload, "description")
    if not node_id or proposed is None:
        return _verdict("unrecognised")
    node = _find(work.get("nodes"), node_id)
    if not _exists(base) or node is None:
        return _verdict("missing")
    apply = {"to": "node", "nodeId": node_id, "body": proposed}
    return _verdict("ready" if _same(_str(base, "body"), node.get("body")) else "drifted", apply)


def judge_card_description(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`card.description`（前端 `assessCardDescription`）：认哪张卡只信 `base.kind` / `base.id`；改的是 `base.at` 那一刻那一版。"""
    payload, base = item["payload"], item["base"]
    card_kind, card_id, proposed = _str(base, "kind"), _str(base, "id"), _str(payload, "description")
    if card_kind not in ("concept", "relation") or not card_id or proposed is None:
        return _verdict("unrecognised")
    at = _str(base, "at")
    current = _card_text_at(work, card_kind, card_id, at)
    if not _exists(base) or current is None:
        return _verdict("missing")
    apply = {"to": "card", "cardKind": card_kind, "id": card_id, "at": at, "description": proposed}
    return _verdict("ready" if _same(_str(base, "description"), current) else "drifted", apply)


def judge_time_point_rename(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`time.point.rename`（前端 `assessTimePointRename`）：叠加走 `structural_change.merge`；只比给了的那几格。"""
    target, payload, base = item["target"], item["payload"], item["base"]
    node_id, title, description = _str(target, "id"), _str(payload, "title"), _str(payload, "description")
    if not node_id or (title is None and description is None) or title == "":
        return _verdict("unrecognised")
    now = _find(work.get("timeNodes"), node_id)
    patch: dict[str, Any] = {}
    if title is not None:
        patch["title"] = title
    if description is not None:
        patch["description"] = description

    def drifted() -> bool:
        current = now or {}
        if title is not None and not _same(_str(base, "title"), current.get("title")):
            return True
        return description is not None and not _same(_str(base, "description"), current.get("description"))

    # 不经 `_structural`：前端 `mergeTimePointRename` 只核上面那两条（都没给、空标题），payload 里多出来的键不管；后端 `structural_change.merge`
    # 那一支连多出来的键也拒（别处共用，不动它）。到这一步前端的 merge 不会再说「认不出」，照它直接判（合同「payload 多一格」那一条）。
    if not _exists(base) or now is None:
        return _verdict("missing")
    return _verdict("drifted" if drifted() else "ready", {"to": "timePointEdit", "id": node_id, "patch": patch})


def judge_card_existence(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`card.existence`（前端 `assessCardExistence`）：叠加走 merge；区间那两头指着已经不在的时刻 → missing；给了的那一头 ≠ base → drifted。"""
    payload, base = item["payload"], item["base"]
    card_kind, card_id = _str(base, "kind"), _str(base, "id")
    has_from, has_until = "exists_from" in payload, "exists_until" in payload
    start, end = _opt_str(payload, "exists_from"), _opt_str(payload, "exists_until")
    if (
        card_kind not in ("concept", "relation") or not card_id or (not has_from and not has_until)
        or (has_from and start is None) or (has_until and end is None)
    ):
        return _verdict("unrecognised")
    card = _card_of(work, card_kind, card_id)
    landed = _endpoint_exists(None if start is None else start[0], work) and _endpoint_exists(None if end is None else end[0], work)
    patch: dict[str, Any] = {}
    if has_from and start is not None:
        patch["existsFrom"] = start[0]
    if has_until and end is not None:
        patch["existsUntil"] = end[0]

    def held(key: str) -> str | None:
        value = base.get(key)
        return value if isinstance(value, str) else None

    def drifted() -> bool:
        current = card or {}
        if has_from and not _same(held("exists_from"), current.get("existsFrom")):
            return True
        return has_until and not _same(held("exists_until"), current.get("existsUntil"))

    current = None if card is None or not landed else {"exists_from": card.get("existsFrom"), "exists_until": card.get("existsUntil")}
    return _structural("card.existence", item, current, drifted, {"to": "cardExistence", "cardKind": card_kind, "id": card_id, "patch": patch})


def judge_chapter_rename(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`chapter.rename`（前端 `assessChapterRename`）：id 读 payload；这一族的 base 没有 `exists`，只看有没有 `title`。"""
    payload, base = item["payload"], item["base"]
    chapter_id, title = _str(payload, "chapterId"), _str(payload, "title")
    if not chapter_id or not title:
        return _verdict("unrecognised")
    was, now = _str(base, "title"), _find(work.get("chapters"), chapter_id)
    if was is None or now is None:
        return _verdict("missing")
    return _verdict("ready" if _same(was, now.get("title")) else "drifted", {"to": "chapterRename", "chapterId": chapter_id, "title": title})


def _material_side(source: Mapping[str, Any], key: str) -> dict[str, str] | None:
    """前端 `materialSide`：名字 / 什么时候用 / 正文那几格，别的键或不是字符串就是认不出。"""
    value = source.get(key)
    if not isinstance(value, Mapping):
        return None
    out: dict[str, str] = {}
    for name, one in value.items():
        if not isinstance(one, str) or name not in ("body", "useWhen", "title"):
            return None
        out[name] = one
    return out


def judge_material_edit(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`material.edit`（前端 `assessMaterialEdit`）：要改的那几格有一格 ≠ `base.before` 里那一格 → drifted。"""
    payload, base = item["payload"], item["base"]
    material_id, after = _str(payload, "materialId"), _material_side(payload, "after")
    if not material_id or not after or ("title" in after and after["title"].strip() == ""):
        return _verdict("unrecognised")
    was, now = _material_side(base, "before"), _find(work.get("materials"), material_id)
    if was is None or now is None:
        return _verdict("missing")
    moved = any(not _same(now.get(key), was.get(key)) for key in after)
    return _verdict("drifted" if moved else "ready", {"to": "materialEdit", "materialId": material_id, "patch": dict(after)})


CARD_FIELDS_KEYS = ("cardType", "value", "description", "title", "aliases", "aId", "bId", "directed")
_CARD_FIELDS_MAIN = ("cardType", "value", "title", "aliases", "aId", "directed")
_RELATION_ONLY_CARD_FIELDS = ("value", "aId", "bId", "directed")
_CONCEPT_ONLY_CARD_FIELDS = ("title",)


def _is_string_list(value: Any) -> bool:
    return isinstance(value, list) and all(isinstance(one, str) for one in value)


def _card_fields_side(source: Any) -> dict[str, Any] | None:
    """前端 `cardFieldsSide`：只认那八格；别名是字符串列表、方向是真假，别的是字符串。"""
    if not isinstance(source, Mapping):
        return None
    out: dict[str, Any] = {}
    for key, one in source.items():
        if key not in CARD_FIELDS_KEYS:
            return None
        ok = _is_string_list(one) if key == "aliases" else isinstance(one, bool) if key == "directed" else isinstance(one, str)
        if not ok:
            return None
        out[key] = list(one) if isinstance(one, list) else one
    return out or None


def _same_cell(a: Any, b: Any) -> bool:
    """前端 `sameCell`：有一边是列表就两边都得是字符串列表、逐项相等；别的照 `===`。"""
    if isinstance(a, list) or isinstance(b, list):
        return _is_string_list(a) and _is_string_list(b) and len(a) == len(b) and all(x == y for x, y in zip(a, b, strict=True))
    return _same(a, b)


def _card_fields_now(work: Mapping[str, Any], card_kind: str, card_id: str) -> dict[str, Any] | None:
    """前端 `cardFieldsNow`：卡现在那八格（概念卡没有的那几格是空的、关系卡的名字是空的）。"""
    card = _card_of(work, card_kind, card_id)
    if card is None:
        return None
    description = str(card.get("description", ""))
    aliases = list(card.get("aliases") or [])
    if card_kind == "relation":
        return {"cardType": card.get("type"), "value": card.get("value"), "description": description, "title": "",
                "aliases": aliases, "aId": card.get("aId"), "bId": card.get("bId"), "directed": card.get("directed")}
    return {"cardType": card.get("type"), "value": "", "description": description, "title": card.get("title"),
            "aliases": aliases, "aId": "", "bId": "", "directed": False}


def judge_card_fields(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`card.fields`（前端 `assessCardFields`）：认卡只信 base；改两端时两端那两张概念卡得都在；要改的那几格有一格 ≠ base → drifted。"""
    base = item["base"]
    card_kind, card_id, patch = _str(base, "kind"), _str(base, "id"), _card_fields_side(item["payload"])
    if card_kind not in ("concept", "relation") or not card_id or patch is None:
        return _verdict("unrecognised")
    banned = _RELATION_ONLY_CARD_FIELDS if card_kind == "concept" else _CONCEPT_ONLY_CARD_FIELDS
    fits = not any(key in patch for key in banned) and (("aId" in patch) == ("bId" in patch))
    if (
        not fits or not any(key in patch for key in _CARD_FIELDS_MAIN)
        or ("title" in patch and patch["title"].strip() == "")
        or ("aId" in patch and patch["aId"] == patch.get("bId"))
    ):
        return _verdict("unrecognised")
    now = _card_fields_now(work, card_kind, card_id)
    ends_land = "aId" not in patch or (
        _find(work.get("concepts"), patch["aId"]) is not None and _find(work.get("concepts"), patch.get("bId") or "") is not None
    )
    if not _exists(base) or now is None or not ends_land:
        return _verdict("missing")
    moved = any(not _same_cell(now[key], base.get(key)) for key in patch)
    return _verdict("drifted" if moved else "ready", {"to": "cardFields", "cardKind": card_kind, "id": card_id, "patch": patch})


def _in_template_order(field_ids: list[str], fields: list[Mapping[str, Any]]) -> list[str]:
    rank = {str(field.get("id")): index for index, field in enumerate(fields)}
    return sorted(field_ids, key=lambda one: rank.get(one, len(fields)))


def judge_card_field_values(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`card.field_values`（前端 `assessCardFieldValues`）：那一刻（`at`）在、那几格都在卡现在的分类里、值都合那一格才落得下；
    只比要改的那几格（现在的值 vs `base.values` 里那一格），空值之间不分。"""
    payload, base = item["payload"], item["base"]
    card_kind, card_id = _str(base, "kind"), _str(base, "id")
    at, values = _opt_str(payload, "at"), _field_values_side(payload.get("values"))
    if card_kind not in ("concept", "relation") or not card_id or at is None or values is None:
        return _verdict("unrecognised")
    card = _card_of(work, card_kind, card_id)
    fields = None if card is None else _category_fields(work, card_kind, str(card.get("type", "")))
    ids = _in_template_order(list(values), fields or [])
    now: dict[str, Any] | None = None
    if card is not None:
        now = {}
        for field_id in (card.get("fieldValues") or {}):
            written, value, _ = field_value_at(work, card, str(field_id), at[0])
            if written:
                now[str(field_id)] = value
    by_id = {str(field.get("id")): field for field in fields or []}
    landed = (
        _exists(base) and fields is not None and now is not None
        and (at[0] is None or _find(work.get("timeNodes"), at[0]) is not None)
        and all(field_id in by_id and _value_ok(by_id[field_id], values[field_id]) for field_id in ids)
    )
    if not landed or now is None:
        return _verdict("missing")
    raw_was = base.get("values")
    was: Mapping[str, Any] = raw_was if isinstance(raw_was, Mapping) else {}
    moved = any(
        not _same_value(now.get(field_id), was.get(field_id) if _is_field_value(was.get(field_id)) else None)
        for field_id in ids
    )
    apply = {"to": "cardFieldValues", "cardKind": card_kind, "id": card_id, "at": at[0], "values": values}
    return _verdict("drifted" if moved else "ready", apply)


def _writing_rule_edit_side(source: Mapping[str, Any], key: str) -> dict[str, Any] | None:
    """前端 `writingRuleEditSide`：一条只改一格——正文（不能空）、开关、适用范围。"""
    side = source.get(key)
    if not isinstance(side, Mapping) or len(side) != 1:
        return None
    name, value = next(iter(side.items()))
    if name == "text":
        return {"text": value} if isinstance(value, str) and value.strip() != "" else None
    if name == "enabled":
        return {"enabled": value} if isinstance(value, bool) else None
    if name == "scope":
        return {"scope": list(value)} if _is_scope_list(value) else None
    return None


def _fold_spaces(text: str) -> str:
    return " ".join(text.split())


def judge_writing_rule_edit(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`writing.rule.edit`（前端 `assessWritingRuleEdit`）：正文折空白比、适用范围逐项比、开关照 `===`；base 里没有那一格不算变。"""
    payload, base = item["payload"], item["base"]
    rule_id, after = _str(payload, "ruleId"), _writing_rule_edit_side(payload, "after")
    if not rule_id or after is None:
        return _verdict("unrecognised")
    now = _find(work.get("writingRules"), rule_id)
    if now is None:
        return _verdict("missing")
    key = next(iter(after))
    current, was = now.get(key), base.get(key)
    if key not in base:
        moved = False
    elif key == "text" and isinstance(was, str):
        moved = _fold_spaces(was) != _fold_spaces(str(now.get("text", "")))
    elif key == "scope":
        scope = list(now.get("scope") or [])
        moved = not (isinstance(was, list) and len(was) == len(scope) and all(_same(x, y) for x, y in zip(was, scope, strict=True)))
    else:
        moved = not _same(was, current)
    return _verdict("drifted" if moved else "ready", {"to": "writingRuleEdit", "ruleId": rule_id, "patch": after})


def judge_work_title(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`work.title`（前端 `assessWorkTitle`）。"""
    payload, base = item["payload"], item["base"]
    title = _str(payload, "title")
    if title is None or title.strip() == "":
        return _verdict("unrecognised")
    now = work.get("title")
    if not isinstance(now, str):
        return _verdict("missing")
    was = _str(base, "title")
    return _verdict("drifted" if was is not None and was != now else "ready", {"to": "workTitle", "title": title})


def _side_str(source: Mapping[str, Any], side: str, key: str) -> str | None:
    one = source.get(side)
    return _str(one, key) if isinstance(one, Mapping) else None


def judge_note_edit(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`note.edit`（前端 `assessNoteEdit`）。"""
    payload, base = item["payload"], item["base"]
    note_id, after = _str(payload, "noteId"), _side_str(payload, "after", "body")
    if not note_id or after is None or after.strip() == "":
        return _verdict("unrecognised")
    was, now = _side_str(base, "before", "body"), _find(work.get("notes"), note_id)
    if was is None or now is None:
        return _verdict("missing")
    return _verdict("drifted" if not _same(now.get("body"), was) else "ready", {"to": "noteEdit", "noteId": note_id, "body": after})


def judge_note_folder_rename(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`note.folder.rename`（前端 `assessNoteFolderRename`）：base 里没有旧名不算变。"""
    payload, base = item["payload"], item["base"]
    folder_id, after = _str(payload, "folderId"), _side_str(payload, "after", "title")
    if not folder_id or after is None or after.strip() == "":
        return _verdict("unrecognised")
    now = _find(work.get("noteFolders"), folder_id)
    if now is None:
        return _verdict("missing")
    was = _side_str(base, "before", "title")
    moved = was is not None and not _same(was, now.get("title"))
    return _verdict("drifted" if moved else "ready", {"to": "noteFolderRename", "folderId": folder_id, "title": after})


def _beat_fields_side(source: Mapping[str, Any], key: str) -> dict[str, Any] | None:
    """前端 `beatFieldsSide`：一条只改一格——名字、颜色（字符串）或跟着正文长（真假）。"""
    side = source.get(key)
    if not isinstance(side, Mapping) or len(side) != 1:
        return None
    name, value = next(iter(side.items()))
    if name in ("title", "color") and isinstance(value, str):
        return {name: value}
    if name == "tailFollowing" and isinstance(value, bool):
        return {"tailFollowing": value}
    return None


def judge_beat_fields(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`beat.fields`（前端 `assessBeatFields`）。"""
    payload, base = item["payload"], item["base"]
    beat_id, after = _str(payload, "beatId"), _beat_fields_side(payload, "after")
    if not beat_id or after is None or ("title" in after and after["title"].strip() == ""):
        return _verdict("unrecognised")
    key = next(iter(after))
    now, was = _beat_of(work, beat_id), _beat_fields_side(base, "before")
    if now is None or was is None:
        return _verdict("missing")
    moved = not _same(now.get(key), was.get(key))
    return _verdict("drifted" if moved else "ready", {"to": "beatFields", "beatId": beat_id, "patch": after})


def _judge_outline(scope: Literal["chapter", "volume"], item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`chapter.outline` / `volume.outline`（前端 `assessOutline`）。"""
    target, payload, base = item["target"], item["payload"], item["base"]
    owner_id = _str(target, "chapter_id" if scope == "chapter" else "volume_id")
    proposed, was = _str(payload, "outline"), _str(base, "outline")
    if not owner_id or proposed is None or was is None:
        return _verdict("unrecognised")
    owner = _find(work.get("chapters" if scope == "chapter" else "volumes"), owner_id)
    if owner is None:
        return _verdict("missing")
    apply = (
        {"to": "chapterOutline", "chapterId": owner_id, "outline": proposed}
        if scope == "chapter" else {"to": "volumeOutline", "volumeId": owner_id, "outline": proposed}
    )
    return _verdict("ready" if _same(owner.get("outline"), was) else "drifted", apply)


def judge_chapter_outline(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    return _judge_outline("chapter", item, work)


def judge_volume_outline(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    return _judge_outline("volume", item, work)


def _judge_owner_rename(item: Mapping[str, Any], owner_id: str | None, owner: Mapping[str, Any] | None,
                        apply: Callable[[str, str], dict[str, Any]]) -> Verdict:
    """前端 `assessOwnerRename`（改故事线名、改卷名）。"""
    title = _str(item["payload"], "title")
    if not owner_id or title is None or title.strip() == "":
        return _verdict("unrecognised")
    was = _str(item["base"], "title")
    now = None if owner is None else owner.get("title")
    if was is None or now is None:
        return _verdict("missing")
    return _verdict("ready" if _same(was, now) else "drifted", apply(owner_id, title))


def judge_story_line_rename(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    line_id = _str(item["target"], "id")
    return _judge_owner_rename(item, line_id, None if not line_id else _find(work.get("lines"), line_id),
                               lambda one, title: {"to": "storyLineRename", "id": one, "title": title})


def judge_volume_rename(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    volume_id = _str(item["payload"], "volumeId")
    return _judge_owner_rename(item, volume_id, None if not volume_id else _find(work.get("volumes"), volume_id),
                               lambda one, title: {"to": "volumeRename", "volumeId": one, "title": title})


def judge_card_category_rename(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`card_category.rename`（前端 `assessCardCategoryRename`）：同一类里已经有叫新名字的另一个分类 → drifted、不带写法（谁都不写）。"""
    target, payload, base = item["target"], item["payload"], item["base"]
    category_id, name = _str(target, "id"), _str(payload, "name")
    if not category_id or name is None or name.strip() == "":
        return _verdict("unrecognised")
    was, now = _str(base, "name"), _find(work.get("cardCategories"), category_id)
    if not _exists(base) or was is None or now is None:
        return _verdict("missing")
    taken = any(
        one.get("kind") == now.get("kind") and one.get("id") != category_id and one.get("name") == name
        for one in _rows(work.get("cardCategories"))
    )
    if taken:
        return _verdict("drifted")
    return _verdict("ready" if _same(was, now.get("name")) else "drifted", {"to": "cardCategoryRename", "id": category_id, "name": name})


def judge_plan_node_ref_update(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`plan.node.ref.update`（前端 `assessPlanNodeRefUpdate`）：那一段不在、新的落点（章 / 节拍 / 时间点）不在 → missing；
    那一段现在的范围或时间点 ≠ base → drifted。"""
    target = item["target"]
    node_id, ref_id, cells = _str(target, "node_id"), _str(target, "ref_id"), _ref_cells(item["payload"])
    if not node_id or not ref_id or cells is None:
        return _verdict("unrecognised")
    (from_chapter, from_beat, to_chapter, to_beat), time_point = cells
    span = {"from": {"chapterId": from_chapter, "beatId": from_beat}, "to": {"chapterId": to_chapter, "beatId": to_beat}}
    node = _find(work.get("nodes"), node_id)
    now = None if node is None else _find(node.get("textRefs"), ref_id)
    if now is None or not _ref_landing_exists(span, time_point, work):
        return _verdict("missing")
    was = _ref_cells(item["base"])
    drifted = was is not None and (_span_of(now) != was[0] or now.get("timePointId") != was[1])
    return _verdict("drifted" if drifted else "ready",
                    {"to": "planNodeRefUpdate", "nodeId": node_id, "refId": ref_id, "span": span, "timePointId": time_point})


def _plan_node_fields_side(source: Any) -> dict[str, Any] | None:
    """前端 `planNodeFieldsSide`：标题（字符串）、对应时间（`null` 或字符串）、字段值（`fieldValuesSide`）；别的键就是认不出。"""
    if not isinstance(source, Mapping):
        return None
    out: dict[str, Any] = {}
    for key, one in source.items():
        if key == "title" and isinstance(one, str):
            out["title"] = one
        elif key == "timePointId" and (one is None or isinstance(one, str)):
            out["timePointId"] = one
        elif key == "values":
            values = _field_values_side(one)
            if values is None:
                return None
            out["values"] = values
        else:
            return None
    return out or None


def judge_plan_node_fields(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`plan.node.fields`（前端 `assessPlanNodeFields`）：要改成的那个时间点不在、字段值不在节点所在那条线的模板里或不合那一格 → missing；
    标题 / 时间点逐格比，字段值只比要改的那几格（空值之间不分）→ drifted。"""
    target, base = item["target"], item["base"]
    node_id, patch = _str(target, "id"), _plan_node_fields_side(item["payload"])
    if not node_id or patch is None or ("title" in patch and patch["title"].strip() == ""):
        return _verdict("unrecognised")
    values = patch.get("values")
    cells = {key: one for key, one in patch.items() if key != "values"}
    now = _find(work.get("nodes"), node_id)
    line = None if now is None or not isinstance(now.get("lineId"), str) else _find(work.get("lines"), str(now.get("lineId")))
    template = _rows(line.get("fields")) if line is not None else []
    time_point = cells.get("timePointId")
    landed = (time_point is None or _find(work.get("timeNodes"), time_point) is not None) and (
        values is None or _values_land(values, template)
    )
    if not _exists(base) or now is None or not landed:
        return _verdict("missing")
    current = {"title": now.get("title"), "timePointId": now.get("timePointId")}
    moved = any(not _same(current[key], base.get(key)) for key in cells)
    if values is not None and not moved:
        now_values = now.get("fieldValues") or {}
        raw_was = base.get("values")
        was: Mapping[str, Any] = raw_was if isinstance(raw_was, Mapping) else {}
        moved = any(
            not _same_value(now_values.get(field_id), was.get(field_id) if _is_field_value(was.get(field_id)) else None)
            for field_id in values
        )
    return _verdict("drifted" if moved else "ready", {"to": "planNodeFields", "id": node_id, "patch": patch})


JUDGES: dict[str, Callable[[Mapping[str, Any], Mapping[str, Any]], Verdict]] = {
    "chapter.remove": judge_chapter_remove,
    "beat.remove": judge_beat_remove,
    "time.point.remove": judge_time_point_remove,
    "plan.node.remove": judge_plan_node_remove,
    "relation.remove": judge_relation_remove,
    "card.remove": judge_card_remove,
    "plan.node.ref.remove": judge_plan_node_ref_remove,
    "time.point.add": judge_time_point_add,
    "time.folder.add": judge_time_folder_add,
    "plan.node.add": judge_plan_node_add,
    "plan.node.ref.add": judge_plan_node_ref_add,
    "chapter.add": judge_chapter_add,
    "beat.add": judge_beat_add,
    "volume.add": judge_volume_add,
    "story_line.add": judge_story_line_add,
    "relation.add": judge_relation_add,
    "card.add": judge_card_add,
    "card_category.add": judge_card_category_add,
    "material.add": judge_material_add,
    "writing.rule.add": judge_writing_rule_add,
    "note.add": judge_note_add,
    "note.folder.add": judge_note_folder_add,
    "plan.node.body": judge_plan_node_body,
    "card.description": judge_card_description,
    "time.point.rename": judge_time_point_rename,
    "card.existence": judge_card_existence,
    "chapter.rename": judge_chapter_rename,
    "material.edit": judge_material_edit,
    "card.fields": judge_card_fields,
    "card.field_values": judge_card_field_values,
    "writing.rule.edit": judge_writing_rule_edit,
    "work.title": judge_work_title,
    "note.edit": judge_note_edit,
    "note.folder.rename": judge_note_folder_rename,
    "beat.fields": judge_beat_fields,
    "chapter.outline": judge_chapter_outline,
    "volume.outline": judge_volume_outline,
    "story_line.rename": judge_story_line_rename,
    "card_category.rename": judge_card_category_rename,
    "volume.rename": judge_volume_rename,
    "plan.node.ref.update": judge_plan_node_ref_update,
    "plan.node.fields": judge_plan_node_fields,
    # 第 4 批（单子 order-adopt-b4）：正文替换 / 插入，判定在 `adopt_text`（UTF-16 视图上照前端移植）。
    "text.replace": adopt_text.judge_text_replace,
    "text.insert": adopt_text.judge_text_insert,
}
"""已经搬到后端的那几类各自的判定。键必须等于 `adopt.ADOPT_KINDS` 的键（`test_adopt.py`）。"""


OUTCOMES: dict[str, frozenset[str]] = {
    "chapter.remove": frozenset({"unrecognised", "missing", "ready"}),
    "beat.remove": frozenset({"unrecognised", "missing", "ready"}),
    "time.point.remove": frozenset({"unrecognised", "missing", "drifted", "ready"}),
    "plan.node.remove": frozenset({"unrecognised", "missing", "drifted", "ready"}),
    "relation.remove": frozenset({"unrecognised", "missing", "drifted", "ready"}),
    "card.remove": frozenset({"unrecognised", "missing", "drifted", "ready"}),
    "plan.node.ref.remove": frozenset({"unrecognised", "missing", "drifted", "ready"}),
    "time.point.add": frozenset({"unrecognised", "missing", "ready"}),
    "time.folder.add": frozenset({"unrecognised", "missing", "ready"}),
    "plan.node.add": frozenset({"unrecognised", "missing", "ready"}),
    "plan.node.ref.add": frozenset({"unrecognised", "missing", "ready"}),
    "chapter.add": frozenset({"unrecognised", "missing", "ready"}),
    "beat.add": frozenset({"unrecognised", "missing", "drifted", "ready"}),
    "volume.add": frozenset({"unrecognised", "missing", "ready"}),
    "story_line.add": frozenset({"unrecognised", "missing", "ready"}),
    "relation.add": frozenset({"unrecognised", "missing", "ready"}),
    "card.add": frozenset({"unrecognised", "missing", "ready"}),
    "card_category.add": frozenset({"unrecognised", "missing", "drifted", "ready"}),
    "material.add": frozenset({"unrecognised", "missing", "ready"}),
    "writing.rule.add": frozenset({"unrecognised", "ready"}),
    "note.add": frozenset({"unrecognised", "missing", "ready"}),
    "note.folder.add": frozenset({"unrecognised", "missing", "ready"}),
    "plan.node.body": frozenset({"unrecognised", "missing", "drifted", "ready"}),
    "card.description": frozenset({"unrecognised", "missing", "drifted", "ready"}),
    "time.point.rename": frozenset({"unrecognised", "missing", "drifted", "ready"}),
    "card.existence": frozenset({"unrecognised", "missing", "drifted", "ready"}),
    "chapter.rename": frozenset({"unrecognised", "missing", "drifted", "ready"}),
    "material.edit": frozenset({"unrecognised", "missing", "drifted", "ready"}),
    "card.fields": frozenset({"unrecognised", "missing", "drifted", "ready"}),
    "card.field_values": frozenset({"unrecognised", "missing", "drifted", "ready"}),
    "writing.rule.edit": frozenset({"unrecognised", "missing", "drifted", "ready"}),
    "work.title": frozenset({"unrecognised", "missing", "drifted", "ready"}),
    "note.edit": frozenset({"unrecognised", "missing", "drifted", "ready"}),
    "note.folder.rename": frozenset({"unrecognised", "missing", "drifted", "ready"}),
    "beat.fields": frozenset({"unrecognised", "missing", "drifted", "ready"}),
    "chapter.outline": frozenset({"unrecognised", "missing", "drifted", "ready"}),
    "volume.outline": frozenset({"unrecognised", "missing", "drifted", "ready"}),
    "story_line.rename": frozenset({"unrecognised", "missing", "drifted", "ready"}),
    "card_category.rename": frozenset({"unrecognised", "missing", "drifted", "ready"}),
    "volume.rename": frozenset({"unrecognised", "missing", "drifted", "ready"}),
    "plan.node.ref.update": frozenset({"unrecognised", "missing", "drifted", "ready"}),
    "plan.node.fields": frozenset({"unrecognised", "missing", "drifted", "ready"}),
    **adopt_text.OUTCOMES,
}
"""每一类的判定函数里写着的那几种 `outcome`（对着上面的函数体点的；改了函数体要跟着改这里）。覆盖测试要合同里每一种都有用例
（`test_adopt_contract.py`）：删掉某一种的用例，那一条红。"""


# 第 5 批（order-adopt-b5）挪动 / 设置 / 删除二十一类、第 6 批（order-adopt-b6）拆合四类的判定在各自模块里（照前端 `changeList.ts` 那一份，合同逐条比）。
for _module in (adopt_moves, adopt_rest5, adopt_structure):
    JUDGES.update(_module.JUDGES)
    OUTCOMES.update(_module.OUTCOMES)


def judge(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """这一条此刻判成什么。不在 `JUDGES` 里的类是 `unrecognised`（那一类还没搬到后端，不该走到这里）。"""
    one = JUDGES.get(str(item.get("kind")))
    return _verdict("unrecognised") if one is None else one(item, work)
