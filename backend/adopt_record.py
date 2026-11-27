"""采纳那一刻后端拼的采纳记录（设计 `docs/ai-decide/design-adopt-on-backend.md` 2.1 `records`、第七节）。

记录要和前端 `applicationOf`（`changeList.ts`）会拼出来的**逐字一样**：过渡期任何一边都撤得了任何一条记录。两份靠
`contracts/adopt-cases.json` 的 `records` 那一段对拍（`test_adopt_contract.py`）。记录的形状本身由 `contracts/change-applications.json`
钉着，`change_set.update_status` 照旧逐类再核一遍。

`before` / `after` 是写之前、写之后那一份作品（`GET /work` 的形状）；第 1 批那七类删除用不上它们，只认墓碑。`receipt` 是写那一步交回的
`{"createdId", "tombstoneId"}`（同前端 `ApplyEcho` 那一份）。
"""
from __future__ import annotations

from collections.abc import Callable, Mapping
from typing import Any


def _removed(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
             receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    """带墓碑的五类删除 + 删概念卡（前端 `applicationOf` 的 `chapterRemove` … `conceptRemove` 那一段）。墓碑 id 没拿到就记不下来。"""
    tombstone_id = receipt.get("tombstoneId")
    if tombstone_id is None:
        return None
    return {"kind": apply["to"], "targetId": apply["id"], "tombstoneId": tombstone_id}


def _ref_removed(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                 receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    """删一段对应正文（前端 `planNodeRefRemove` 那一支）：认的是那一段的 id。"""
    tombstone_id = receipt.get("tombstoneId")
    if tombstone_id is None:
        return None
    return {"kind": "planNodeRefRemove", "targetId": apply["refId"], "tombstoneId": tombstone_id}


def _time_point_added(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                      receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    node_id = receipt.get("createdId") if receipt.get("createdId") is not None else apply.get("id")
    if node_id is None:
        return None
    return {
        "kind": "timePointAdd",
        "timeNodeId": node_id,
        "parentId": apply["parentId"],
        "afterId": apply["afterId"],
        "title": apply["title"],
        "description": apply["description"],
    }


def _time_folder_added(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                       receipt: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "kind": "timeFolderAdd",
        "folderId": apply["folderId"],
        "parentId": apply["parentId"],
        "afterId": apply["afterId"],
        "title": apply["title"],
        "description": apply["description"],
    }


def _plan_node_added(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                     receipt: Mapping[str, Any]) -> dict[str, Any]:
    node_id = receipt.get("createdId") if receipt.get("createdId") is not None else apply["id"]
    return {
        "kind": "planNodeAdd",
        "planNodeId": node_id,
        "lineId": apply["lineId"],
        "parentId": apply["parentId"],
        "afterId": apply["afterId"],
        "title": apply["title"],
        "body": apply["body"],
    }


def _plan_node_ref_added(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                         receipt: Mapping[str, Any]) -> dict[str, Any]:
    span = apply["span"]
    return {
        "kind": "planNodeRefAdd",
        "nodeId": apply["nodeId"],
        "refId": apply["refId"],
        "fromChapterId": span["from"]["chapterId"],
        "fromBeatId": span["from"]["beatId"],
        "toChapterId": span["to"]["chapterId"],
        "toBeatId": span["to"]["beatId"],
        "timePointId": apply["timePointId"],
    }


def _chapter_added(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                   receipt: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "kind": "chapterAdd",
        "chapterId": apply["chapterId"],
        "volumeId": apply["volumeId"],
        "afterId": apply["afterId"],
        "title": apply["title"],
        "text": apply["text"],
        "outline": apply["outline"],
    }


def _beat_added(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                receipt: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "kind": "beatAdd",
        "beatId": apply["beatId"],
        "chapterId": apply["chapterId"],
        "afterId": apply["afterId"],
        "title": apply["title"],
        "rangeStart": apply["rangeStart"],
        "rangeEnd": apply["rangeEnd"],
        "color": apply["color"],
        "tailFollowing": apply["tailFollowing"],
    }


def _volume_added(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                  receipt: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "kind": "volumeAdd",
        "volumeId": apply["volumeId"],
        "afterId": apply["afterId"],
        "title": apply["title"],
        "outline": apply["outline"],
    }


def _story_line_added(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                      receipt: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "kind": "storyLineAdd",
        "lineId": apply["id"],
        "afterId": apply["afterId"],
        "title": apply["title"],
        "color": apply["color"],
    }


def _relation_added(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                    receipt: Mapping[str, Any]) -> dict[str, Any]:
    rel_id = receipt.get("createdId") if receipt.get("createdId") is not None else apply["id"]
    return {
        "kind": "relationAdd",
        "relationId": rel_id,
        "aId": apply["aId"],
        "bId": apply["bId"],
        "type": apply["type"],
        "value": apply["value"],
        "directed": apply["directed"],
        "description": apply["description"],
    }


def _card_added(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                receipt: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "kind": "cardAdd",
        "cardKind": apply["cardKind"],
        "cardId": apply["cardId"],
        "cardType": apply["cardType"],
        "title": apply["title"],
        "description": apply["description"],
        "existsFrom": apply["existsFrom"],
        "existsUntil": apply["existsUntil"],
        "afterId": apply["afterId"],
    }


def _card_category_added(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                         receipt: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "kind": "cardCategoryAdd",
        "categoryId": apply["id"],
        "cardKind": apply["cardKind"],
        "afterId": apply["afterId"],
        "name": apply["name"],
    }


def _material_added(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                    receipt: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "kind": "materialAdd",
        "materialId": apply["materialId"],
        "afterId": apply["afterId"],
        "title": apply["title"],
        "body": apply["body"],
        "useWhen": apply["useWhen"],
    }


def _writing_rule_added(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                        receipt: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "kind": "writingRuleAdd",
        "ruleId": apply["ruleId"],
        "text": apply["text"],
        "scope": list(apply["scope"]),
    }


def _note_added(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                receipt: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "kind": "noteAdd",
        "noteId": apply["noteId"],
        "folderId": apply["folderId"],
        "body": apply["body"],
    }


def _note_folder_added(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                       receipt: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "kind": "noteFolderAdd",
        "folderId": apply["folderId"],
        "title": apply["title"],
        "parentId": apply["parentId"],
    }


# ---------------------------------------------------------------------------
# 第 3 批：整格改字二十类（前端 `applicationOf` 那二十支）。`before` 是写之前那一份书：记录里的 `before` 就是被盖掉的那一份（写那一笔
# 带底稿，对不上就没写，见 `adopt_cells`）。
# ---------------------------------------------------------------------------

def _rows(value: Any) -> list[Mapping[str, Any]]:
    return [row for row in value if isinstance(row, Mapping)] if isinstance(value, list) else []


def _find(rows: Any, item_id: Any) -> Mapping[str, Any] | None:
    return next((row for row in _rows(rows) if row.get("id") == item_id), None)


def _card(work: Mapping[str, Any], card_kind: Any, card_id: Any) -> Mapping[str, Any] | None:
    return _find(work.get("concepts" if card_kind == "concept" else "relations"), card_id)


def _pick(row: Mapping[str, Any], keys: Any) -> dict[str, Any]:
    """前端 `pick`：取那几格（那一格没有就不放，同 JSON 丢掉 `undefined`）。"""
    return {str(key): row[str(key)] for key in keys if str(key) in row}


def _node_recorded(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                   receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    node = _find(before.get("nodes"), apply["nodeId"])
    return None if node is None else {"kind": "node", "nodeId": apply["nodeId"], "before": node.get("body"), "after": apply["body"]}


def _card_recorded(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                   receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    """改某一刻的描述：记那一刻原来有没有自己那一版（撤回照它：没有就删掉这一笔立的那一版）。"""
    card = _card(before, apply["cardKind"], apply["id"])
    if card is None:
        return None
    at = apply.get("at")
    snapshots = card.get("snapshots") or {}
    own = card.get("description") if at is None else snapshots.get(at)
    had_own = at is None or at in snapshots
    return {
        "kind": "card", "cardKind": apply["cardKind"], "cardId": apply["id"], "at": at,
        "hadOwnVersion": had_own, "before": own if had_own else None, "after": apply["description"],
    }


def _time_point_edited(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                       receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    node = _find(before.get("timeNodes"), apply["id"])
    if node is None:
        return None
    return {"kind": "timePointEdit", "timeNodeId": apply["id"], "before": _pick(node, apply["patch"]), "after": dict(apply["patch"])}


def _card_existence_set(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                        receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    card = _card(before, apply["cardKind"], apply["id"])
    if card is None:
        return None
    return {"kind": "cardExistence", "cardKind": apply["cardKind"], "cardId": apply["id"],
            "before": _pick(card, apply["patch"]), "after": dict(apply["patch"])}


def _empty_value(field_type: Any) -> Any:
    """前端 `emptyValue`：任意值 `""`、单选 `null`、多选 `[]`。"""
    return "" if field_type == "text" else [] if field_type == "multi" else None


def _plan_node_fields_set(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                          receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    """改节点几格：字段值那几格记按下采纳那一刻节点上的值，那一格没填记那一类的空值（撤回写回它就是清掉）。"""
    node = _find(before.get("nodes"), apply["id"])
    if node is None:
        return None
    patch = dict(apply["patch"])
    now = {"title": node.get("title"), "timePointId": node.get("timePointId")}
    was: dict[str, Any] = {key: now[key] for key in patch if key in ("title", "timePointId")}
    values = patch.get("values")
    if isinstance(values, Mapping):
        line = _find(before.get("lines"), node.get("lineId"))
        template = _rows(line.get("fields")) if line is not None else []
        held = node.get("fieldValues") or {}
        values_before: dict[str, Any] = {}
        for field_id in values:
            if field_id in held:
                values_before[field_id] = held[field_id]
                continue
            field = next((one for one in template if one.get("id") == field_id), None)
            values_before[field_id] = None if field is None else _empty_value(field.get("type"))
        was["values"] = values_before
    return {"kind": "planNodeFields", "planNodeId": apply["id"], "before": was, "after": patch}


def _chapter_renamed(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                     receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    chapter = _find(before.get("chapters"), apply["chapterId"])
    if chapter is None:
        return None
    return {"kind": "chapterRename", "chapterId": apply["chapterId"], "before": {"title": chapter.get("title")}, "after": {"title": apply["title"]}}


def _material_edited(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                     receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    material = _find(before.get("materials"), apply["materialId"])
    if material is None:
        return None
    return {"kind": "materialEdit", "materialId": apply["materialId"], "before": _pick(material, apply["patch"]), "after": dict(apply["patch"])}


def _card_fields_of(card: Mapping[str, Any]) -> dict[str, Any]:
    """前端 `cardFieldsOfCard`：卡上 `card.fields` 改得动的那八格（分类在卡上叫 `type`、记录里叫 `cardType`；那种卡没有的格给空值）。"""
    relation = "aId" in card
    return {
        "cardType": card.get("type"),
        "value": card.get("value") if relation else "",
        "description": card.get("description"),
        "title": "" if relation else card.get("title"),
        "aliases": list(card.get("aliases") or []),
        "aId": card.get("aId") if relation else "",
        "bId": card.get("bId") if relation else "",
        "directed": card.get("directed") if relation else False,
    }


def _card_fields_set(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                     receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    card = _card(before, apply["cardKind"], apply["id"])
    if card is None:
        return None
    patch = dict(apply["patch"])
    now = _card_fields_of(card)
    return {
        "kind": "cardFields", "cardKind": apply["cardKind"], "cardId": apply["id"],
        "before": {key: (list(now[key]) if isinstance(now[key], list) else now[key]) for key in patch},
        "after": {key: (list(value) if isinstance(value, list) else value) for key, value in patch.items()},
    }


def _card_field_values_set(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                           receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    """改字段值：每一格记按下那一刻、在 `at` 那一刻有没有自己的一行；有记那一行，没有记那一刻解析出来的值（卡上说得出「采纳之前是什么」）。"""
    from .projection import INITIAL_VALUE_KEY, field_value_at

    card = _card(before, apply["cardKind"], apply["id"])
    if card is None:
        return None
    at = apply.get("at")
    key = at if at is not None else INITIAL_VALUE_KEY
    history = card.get("fieldValues") or {}
    had_own: dict[str, bool] = {}
    was: dict[str, Any] = {}
    for field_id in apply["values"]:
        rows = history.get(field_id) or {}
        own = key in rows
        had_own[field_id] = own
        if own:
            was[field_id] = rows[key]
            continue
        written, value, _ = field_value_at({"timeNodes": before.get("timeNodes") or []}, card, str(field_id), at)
        was[field_id] = value if written else None
    return {"kind": "cardFieldValues", "cardKind": apply["cardKind"], "cardId": apply["id"], "at": at,
            "hadOwnValues": had_own, "before": was, "after": dict(apply["values"])}


def _writing_rule_edited(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                         receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    rule = _find(before.get("writingRules"), apply["ruleId"])
    if rule is None:
        return None
    key = next(iter(apply["patch"]))
    held = rule.get(key)
    return {"kind": "writingRuleEdit", "ruleId": rule.get("id"), "before": {key: list(held) if isinstance(held, list) else held},
            "after": dict(apply["patch"]), "updatedAt": rule.get("updatedAt")}


def _work_titled(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                 receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    title = before.get("title")
    return None if title is None else {"kind": "workTitle", "before": title, "after": apply["title"]}


def _note_edited(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                 receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    note = _find(before.get("notes"), apply["noteId"])
    if note is None:
        return None
    return {"kind": "noteEdit", "noteId": note.get("id"), "before": {"body": note.get("body")}, "after": {"body": apply["body"]},
            "updatedAt": note.get("updatedAt")}


def _note_folder_renamed(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                         receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    folder = _find(before.get("noteFolders"), apply["folderId"])
    if folder is None:
        return None
    return {"kind": "noteFolderRename", "folderId": folder.get("id"), "before": {"title": folder.get("title")}, "after": {"title": apply["title"]}}


def _ref_cells(span: Any, time_point_id: Any) -> dict[str, Any]:
    """前端 `refCells`：起止两头的章 / 节拍 + 对应时间，五格。"""
    start = span.get("from") if isinstance(span, Mapping) else None
    end = span.get("to") if isinstance(span, Mapping) else None
    start = start if isinstance(start, Mapping) else {}
    end = end if isinstance(end, Mapping) else {}
    return {"fromChapterId": start.get("chapterId"), "fromBeatId": start.get("beatId"), "toChapterId": end.get("chapterId"),
            "toBeatId": end.get("beatId"), "timePointId": time_point_id}


def _plan_node_ref_updated(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                           receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    node = _find(before.get("nodes"), apply["nodeId"])
    ref = None if node is None else _find(node.get("textRefs"), apply["refId"])
    if ref is None:
        return None
    return {"kind": "planNodeRefUpdate", "nodeId": apply["nodeId"], "refId": apply["refId"],
            "before": _ref_cells(ref, ref.get("timePointId")), "after": _ref_cells(apply["span"], apply.get("timePointId"))}


def _chapter_outlined(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                      receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    chapter = _find(before.get("chapters"), apply["chapterId"])
    return None if chapter is None else {"kind": "chapterOutline", "chapterId": apply["chapterId"], "before": chapter.get("outline"),
                                         "after": apply["outline"]}


def _volume_outlined(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                     receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    volume = _find(before.get("volumes"), apply["volumeId"])
    return None if volume is None else {"kind": "volumeOutline", "volumeId": apply["volumeId"], "before": volume.get("outline"),
                                        "after": apply["outline"]}


def _story_line_renamed(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                        receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    line = _find(before.get("lines"), apply["id"])
    return None if line is None else {"kind": "storyLineRename", "lineId": apply["id"], "before": {"title": line.get("title")},
                                      "after": {"title": apply["title"]}}


def _volume_renamed(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                    receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    volume = _find(before.get("volumes"), apply["volumeId"])
    return None if volume is None else {"kind": "volumeRename", "volumeId": apply["volumeId"], "before": {"title": volume.get("title")},
                                        "after": {"title": apply["title"]}}


def _beat_fields_set(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                     receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    beat = next((one for chapter in _rows(before.get("chapters")) for one in _rows(chapter.get("beats")) if one.get("id") == apply["beatId"]), None)
    patch = dict(apply["patch"])
    if beat is None or not patch:
        return None
    key = next(iter(patch))
    return {"kind": "beatFields", "beatId": beat.get("id"), "before": {key: beat.get(key)}, "after": patch}


def _card_category_renamed(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                           receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    category = _find(before.get("cardCategories"), apply["id"])
    return None if category is None else {"kind": "cardCategoryRename", "categoryId": apply["id"], "before": {"name": category.get("name")},
                                          "after": {"name": apply["name"]}}


def _text_record(apply: Mapping[str, Any], before: Mapping[str, Any]) -> dict[str, Any] | None:
    from .adopt_text import record

    return record(apply, before)


RECORDERS: dict[str, Callable[[Mapping[str, Any], Mapping[str, Any], Mapping[str, Any], Mapping[str, Any]], dict[str, Any] | None]] = {
    "chapterRemove": _removed,
    "beatRemove": _removed,
    "timePointRemove": _removed,
    "planNodeRemove": _removed,
    "relationRemove": _removed,
    "conceptRemove": _removed,
    "planNodeRefRemove": _ref_removed,
    "timePointAdd": _time_point_added,
    "timeFolderAdd": _time_folder_added,
    "planNodeAdd": _plan_node_added,
    "planNodeRefAdd": _plan_node_ref_added,
    "chapterAdd": _chapter_added,
    "beatAdd": _beat_added,
    "volumeAdd": _volume_added,
    "storyLineAdd": _story_line_added,
    "relationAdd": _relation_added,
    "cardAdd": _card_added,
    "cardCategoryAdd": _card_category_added,
    "materialAdd": _material_added,
    "writingRuleAdd": _writing_rule_added,
    "noteAdd": _note_added,
    "noteFolderAdd": _note_folder_added,
    "node": _node_recorded,
    "card": _card_recorded,
    "timePointEdit": _time_point_edited,
    "cardExistence": _card_existence_set,
    "planNodeFields": _plan_node_fields_set,
    "chapterRename": _chapter_renamed,
    "materialEdit": _material_edited,
    "cardFields": _card_fields_set,
    "cardFieldValues": _card_field_values_set,
    "writingRuleEdit": _writing_rule_edited,
    "workTitle": _work_titled,
    "noteEdit": _note_edited,
    "noteFolderRename": _note_folder_renamed,
    "planNodeRefUpdate": _plan_node_ref_updated,
    "chapterOutline": _chapter_outlined,
    "volumeOutline": _volume_outlined,
    "storyLineRename": _story_line_renamed,
    "volumeRename": _volume_renamed,
    "beatFields": _beat_fields_set,
    "cardCategoryRename": _card_category_renamed,
    # 第 4 批正文两类（单子 order-adopt-b4）：同前端 `applicationOf` 的 `chapter` 那一支，拼法在 `adopt_text.record`。
    "chapter": lambda apply, before, after, receipt: _text_record(apply, before),
}
"""按 `apply.to` 分：已经搬到后端的那几类会交出来的写法。"""


def _extra_recorders() -> None:
    """第 5 批（order-adopt-b5）二十一类与第 6 批（order-adopt-b6）拆合四类的记录拼法在各自模块里。晚一点再 import，避免模块间绕圈。"""
    from . import adopt_moves, adopt_rest5, adopt_structure

    for module in (adopt_moves, adopt_rest5, adopt_structure):
        RECORDERS.update(module.RECORDERS)


_extra_recorders()


def application_of(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                   receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    """这一笔采纳的记录；记不下来是 `None`（同前端：照样记 `adopted`、不带记录，撤回时就是「已经修改，无法撤回」）。"""
    one = RECORDERS.get(str(apply.get("to")))
    return None if one is None else one(apply, before, after, receipt)
