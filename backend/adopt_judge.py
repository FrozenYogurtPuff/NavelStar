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

from . import field_templates, rule_scopes, structural_change
from .manuscript_structure import utf16_len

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
}
"""每一类的判定函数里写着的那几种 `outcome`（对着上面的函数体点的；改了函数体要跟着改这里）。覆盖测试要合同里每一种都有用例
（`test_adopt_contract.py`）：删掉某一种的用例，那一条红。"""


def judge(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """这一条此刻判成什么。不在 `JUDGES` 里的类是 `unrecognised`（那一类还没搬到后端，不该走到这里）。"""
    one = JUDGES.get(str(item.get("kind")))
    return _verdict("unrecognised") if one is None else one(item, work)
