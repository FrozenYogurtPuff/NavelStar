"""第 3 批「整格改字」二十类怎么写（单子 order-adopt-b3）：采纳和撤回共用这一份。

采纳写的是 `apply`（判定交出来的写法），撤回写的是 `adopt_undo` 交出来的那一份（大多同一种 `to`，写回 `before`）。每一类调一个现成的领域函数
（HTTP 那几条整格保存走的同一个），一笔写完；`card.fields` 那几格和描述合在一个事务里（`cards.update_card_cells`）。

**写的那一笔带底稿**（BASECHECK，CONTROL 11-25 认的）：判定读的那一份书（`work`）里那几格现在是什么，就拿它当底稿交给领域函数，写事务里一比。
判定读书和写之间作者那边的保存可能刚好落库（作者的保存不走采纳锁），对不上领域函数抛 `base_check.BaseChanged`、一个字不写，调用方照它回
「按下之后这一处又被改过了」（作者那一路）/ `needs_author`（AI、替身那一路）/「已经修改，无法撤回」（撤回）。这样采纳记录里的 `before`
也一定就是被盖掉的那一份。
"""
from __future__ import annotations

from collections.abc import Callable, Mapping
from typing import Any, Literal, cast

from .projection import INITIAL_VALUE_KEY


def _kind(value: Any) -> Literal["concept", "relation"]:
    """`apply.cardKind`：判定只交出这两种。"""
    if value not in ("concept", "relation"):
        raise ValueError(f"card kind: {value!r}")
    return cast(Literal["concept", "relation"], value)


def _rows(value: Any) -> list[Mapping[str, Any]]:
    return [row for row in value if isinstance(row, Mapping)] if isinstance(value, list) else []


def _find(rows: Any, item_id: str) -> Mapping[str, Any]:
    """判定已经核过它在；这里找不到就是程序错（`KeyError` → 调用方当写失败）。"""
    found = next((row for row in _rows(rows) if row.get("id") == item_id), None)
    if found is None:
        raise KeyError(item_id)
    return found


def _card(work: Mapping[str, Any], card_kind: str, card_id: str) -> Mapping[str, Any]:
    return _find(work.get("concepts" if card_kind == "concept" else "relations"), card_id)


def _beat(work: Mapping[str, Any], beat_id: str) -> Mapping[str, Any]:
    for chapter in _rows(work.get("chapters")):
        found = next((row for row in _rows(chapter.get("beats")) if row.get("id") == beat_id), None)
        if found is not None:
            return found
    raise KeyError(beat_id)


def _pick(row: Mapping[str, Any], keys: Any) -> dict[str, Any]:
    return {str(key): row.get(str(key)) for key in keys}


# ---------------------------------------------------------------------------
# 每一种 `to` 一个写法：(package, apply, work)
# ---------------------------------------------------------------------------

def _node_body(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> None:
    from .plan import update_plan_node

    node = _find(work.get("nodes"), str(apply["nodeId"]))
    update_plan_node(package, str(apply["nodeId"]), {"body": apply["body"]}, {"body": node.get("body")})


def _card_text(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> None:
    from .cards import write_card_text

    card = _card(work, str(apply["cardKind"]), str(apply["id"]))
    at = apply.get("at")
    held = card.get("description") if at is None else (card.get("snapshots") or {}).get(str(at))
    write_card_text(package, apply["cardKind"], str(apply["id"]), time_point_id=at, text=str(apply["description"]), base={"text": held})


def _card_snapshot_remove(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> None:
    """撤回「改某一刻的描述」、那一刻原来没有自己那一版：删掉那一刻那一版（不带墓碑），回到接着用前面那一版。"""
    from .cards import delete_card_snapshot

    delete_card_snapshot(package, apply["cardKind"], str(apply["id"]), str(apply["at"]), tombstone=False)


def _time_point_edit(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> None:
    from .timeline import update_time_node

    patch = dict(apply["patch"])
    node = _find(work.get("timeNodes"), str(apply["id"]))
    update_time_node(package, str(apply["id"]), title=patch.get("title"), description=patch.get("description"), base=_pick(node, patch))


def _card_existence(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> None:
    from .cards import set_card_existence

    patch = dict(apply["patch"])
    card = _card(work, str(apply["cardKind"]), str(apply["id"]))
    set_card_existence(package, apply["cardKind"], str(apply["id"]), patch, _pick(card, patch))


def _chapter_rename(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> None:
    from .manuscript import update_chapter

    chapter = _find(work.get("chapters"), str(apply["chapterId"]))
    update_chapter(package, str(apply["chapterId"]), {"title": apply["title"]}, {"title": chapter.get("title")})


def _material_edit(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> None:
    from .materials import update_material

    patch = dict(apply["patch"])
    material = _find(work.get("materials"), str(apply["materialId"]))
    update_material(package, str(apply["materialId"]), patch, _pick(material, patch))


_CARD_COLUMNS = {"cardType": "type", "title": "title", "aliases": "aliases", "value": "value", "aId": "aId", "bId": "bId", "directed": "directed"}
"""`card.fields` 的格名 → 领域函数（`PATCH /concepts`、`/relations`）收的键：只有分类叫法不一样。"""


def _card_fields(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> None:
    from .cards import update_card_cells

    card_kind, card_id = _kind(apply["cardKind"]), str(apply["id"])
    patch = dict(apply["patch"])
    card = _card(work, card_kind, card_id)
    changes = {_CARD_COLUMNS[key]: (list(value) if isinstance(value, list) else value) for key, value in patch.items() if key != "description"}
    base = {_CARD_COLUMNS[key]: (list(card.get(_CARD_COLUMNS[key]) or []) if key == "aliases" else card.get(_CARD_COLUMNS[key]))
            for key in patch if key != "description"}
    text = patch.get("description")
    update_card_cells(
        package, card_kind, card_id, changes, None if text is None else str(text),
        base=base or None, text_base=None if text is None else {"text": card.get("description")},
    )


def _own_rows_base(card: Mapping[str, Any], at: str | None, field_ids: list[str]) -> dict[str, Any]:
    """字段值那一笔的底稿（`cards._verify_field_values_base` 收的形状）：那一刻原来有自己那一行的记它的值，没有的记进 `unset`。"""
    key = at if at is not None else INITIAL_VALUE_KEY
    history = card.get("fieldValues") or {}
    values: dict[str, Any] = {}
    unset: list[str] = []
    for field_id in field_ids:
        rows = history.get(field_id) or {}
        if key in rows:
            values[field_id] = rows[key]
        else:
            unset.append(field_id)
    return {"values": values, "unset": unset}


def _card_field_values(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> None:
    from .cards import write_card_field_values

    card_kind, card_id, at = _kind(apply["cardKind"]), str(apply["id"]), apply.get("at")
    values = dict(apply["values"])
    base = _own_rows_base(_card(work, card_kind, card_id), at, list(values))
    write_card_field_values(package, card_kind, card_id, time_point_id=at, values=values, base=base)


def _card_field_values_restore(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> None:
    """撤回「改字段值」：原来有自己那一行的写回（`write`），原来没有的撤掉这一笔立的那一行（`unset`），一笔。"""
    from .cards import write_card_field_values

    card_kind, card_id, at = _kind(apply["cardKind"]), str(apply["id"]), apply.get("at")
    write, unset = dict(apply["write"]), [str(one) for one in apply["unset"]]
    base = _own_rows_base(_card(work, card_kind, card_id), at, [*write, *unset])
    write_card_field_values(package, card_kind, card_id, time_point_id=at, values=write, unset=unset, base=base)


def _writing_rule_edit(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> None:
    """改守则一格。撤回那一份带 `updatedAt`（采纳之前那一刻）：连最后修改时间一起写回（`update_writing_rule` 收它，不比底稿）。"""
    from .writing_rules import update_writing_rule

    patch = dict(apply["patch"])
    rule = _find(work.get("writingRules"), str(apply["ruleId"]))
    base = _pick(rule, patch)
    changes = {**patch, **({} if apply.get("updatedAt") is None else {"updatedAt": apply["updatedAt"]})}
    update_writing_rule(package, str(apply["ruleId"]), changes, base)


def _work_title(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> None:
    from .materials import update_work_title

    update_work_title(package, str(apply["title"]), {"title": work.get("title")})


def _note_edit(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> None:
    from .notes import update_note

    note = _find(work.get("notes"), str(apply["noteId"]))
    changes = {"body": apply["body"], **({} if apply.get("updatedAt") is None else {"updatedAt": apply["updatedAt"]})}
    update_note(package, str(apply["noteId"]), changes, {"body": note.get("body")})


def _note_folder_rename(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> None:
    from .notes import rename_note_folder

    folder = _find(work.get("noteFolders"), str(apply["folderId"]))
    rename_note_folder(package, str(apply["folderId"]), {"title": apply["title"]}, {"title": folder.get("title")})


def _beat_fields(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> None:
    from .manuscript import update_beat

    patch = dict(apply["patch"])
    update_beat(package, str(apply["beatId"]), patch, _pick(_beat(work, str(apply["beatId"])), patch))


def _chapter_outline(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> None:
    from .manuscript import save_outline

    chapter = _find(work.get("chapters"), str(apply["chapterId"]))
    save_outline(package, "chapter", str(apply["chapterId"]), str(apply["outline"]), {"text": chapter.get("outline")})


def _volume_outline(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> None:
    from .manuscript import save_outline

    volume = _find(work.get("volumes"), str(apply["volumeId"]))
    save_outline(package, "volume", str(apply["volumeId"]), str(apply["outline"]), {"text": volume.get("outline")})


def _story_line_rename(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> None:
    from .plan import update_story_line

    line = _find(work.get("lines"), str(apply["id"]))
    update_story_line(package, str(apply["id"]), {"title": apply["title"]}, {"title": line.get("title")})


def _volume_rename(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> None:
    from .manuscript import update_volume

    volume = _find(work.get("volumes"), str(apply["volumeId"]))
    update_volume(package, str(apply["volumeId"]), str(apply["title"]), {"title": volume.get("title")})


def _card_category_rename(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> None:
    """改分类名：同一类里用旧名的卡在同一个事务里一起改名（`update_category`）。"""
    from .card_categories import update_category

    category = _find(work.get("cardCategories"), str(apply["id"]))
    update_category(package, str(apply["id"]), {"name": apply["name"]}, {"name": category.get("name")})


def _plan_node_ref_update(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> None:
    from .plan import update_text_ref

    node = _find(work.get("nodes"), str(apply["nodeId"]))
    ref = _find(node.get("textRefs"), str(apply["refId"]))
    span = apply["span"]

    def point(one: Any) -> dict[str, Any]:
        one = one if isinstance(one, Mapping) else {}
        return {"chapterId": one.get("chapterId"), "beatId": one.get("beatId")}

    data = {"from": point(span["from"]), "to": point(span["to"]), "timePointId": apply.get("timePointId")}
    base = {"from": point(ref.get("from")), "to": point(ref.get("to")), "timePointId": ref.get("timePointId")}
    update_text_ref(package, str(apply["refId"]), data, base)


def _plan_node_fields(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> None:
    """改节点的标题 / 对应时间 / 字段值：前端分两笔（字段值一笔、另外两格一笔），这里 `update_plan_node` 一笔收齐。"""
    from .plan import update_plan_node

    node = _find(work.get("nodes"), str(apply["id"]))
    patch = dict(apply["patch"])
    data: dict[str, Any] = {key: value for key, value in patch.items() if key in ("title", "timePointId")}
    base: dict[str, Any] = {key: node.get(key) for key in data}
    values = patch.get("values")
    if isinstance(values, Mapping):
        data["fieldValues"] = dict(values)
        held = node.get("fieldValues") or {}
        base["fieldValues"] = {str(field_id): held.get(str(field_id)) for field_id in values}
    update_plan_node(package, str(apply["id"]), data, base)


CELL_WRITERS: dict[str, Callable[[str, Mapping[str, Any], Mapping[str, Any]], None]] = {
    "node": _node_body,
    "card": _card_text,
    "cardSnapshotRemove": _card_snapshot_remove,
    "timePointEdit": _time_point_edit,
    "cardExistence": _card_existence,
    "chapterRename": _chapter_rename,
    "materialEdit": _material_edit,
    "cardFields": _card_fields,
    "cardFieldValues": _card_field_values,
    "cardFieldValuesRestore": _card_field_values_restore,
    "writingRuleEdit": _writing_rule_edit,
    "workTitle": _work_title,
    "noteEdit": _note_edit,
    "noteFolderRename": _note_folder_rename,
    "beatFields": _beat_fields,
    "chapterOutline": _chapter_outline,
    "volumeOutline": _volume_outline,
    "storyLineRename": _story_line_rename,
    "volumeRename": _volume_rename,
    "cardCategoryRename": _card_category_rename,
    "planNodeRefUpdate": _plan_node_ref_update,
    "planNodeFields": _plan_node_fields,
}
"""按 `apply.to`：采纳交出来的二十种写法 + 撤回另有的两种（删某一刻那一版、写回字段值）。"""


def write(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> dict[str, Any]:
    """照 `apply.to` 写一笔，交回 `Receipt`（这一批不建东西、不留墓碑，两格都是 `None`）。"""
    CELL_WRITERS[str(apply["to"])](package, apply, work)
    return {"createdId": None, "tombstoneId": None}
