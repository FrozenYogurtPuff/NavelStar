"""撤回那一刻后端的判定（设计 `docs/ai-decide/design-adopt-on-backend.md` 第七节）：这一条已采纳的提议现在撤不撤得回。**不写任何东西。**

一律「严格没变」才撤：采纳之后那一处动过一点就是 `modified`（「已经修改，无法撤回」），不做部分复原。不是已采纳、没有采纳记录、记录读不懂、
墓碑对不上，都一样是 `modified`（同前端 `assessUndo`）。

第 1 批那七类带墓碑的删除，判的是现有的 `tombstone.validate`：对着这一本书的作品库，问墓碑里那几行原样放回去还放不放得下（id 空着、上级
还在、兄弟次序没变……）。真撤的那一步（`tombstone.restore_tombstone`）在自己的事务里再判一遍——两道，后面那道是准的。

前端那一份（`assessUndo`，摆「撤回」还是「已经修改，无法撤回」）和这一份靠 `contracts/adopt-cases.json` 的 `undo` 那一段对拍：后端测试拿用例
里的 `now`（`GET /work` 的形状）建一本临时书再判（`test_adopt_contract.py`）。
"""
from __future__ import annotations

import sqlite3
from collections.abc import Mapping
from typing import Any

from . import (  # noqa: F401
    adopt_judge,
    adopt_moves,
    adopt_record,
    adopt_rest5,
    adopt_structure,
    card_categories,
    cards,
    storage,
)
from . import tombstone as tombstone_module
from .aggregate import aggregate_assembler
from .change_set import ChangeApplicationError, _validate_application

TOMBSTONE_UNDO_KINDS: dict[str, str] = {
    "chapterRemove": "chapter.remove",
    "beatRemove": "beat.remove",
    "timePointRemove": "time.point.remove",
    "planNodeRemove": "plan.node.remove",
    "relationRemove": "relation.remove",
    "conceptRemove": "card.remove",
    "planNodeRefRemove": "plan.node.ref.remove",
}
"""采纳记录的类 → 提议类：撤回走墓碑的那几类。"""

ADD_UNDO_KINDS: dict[str, str] = {
    "timePointAdd": "time.point.add",
    "timeFolderAdd": "time.folder.add",
    "planNodeAdd": "plan.node.add",
    "planNodeRefAdd": "plan.node.ref.add",
    "chapterAdd": "chapter.add",
    "beatAdd": "beat.add",
    "volumeAdd": "volume.add",
    "storyLineAdd": "story_line.add",
    "relationAdd": "relation.add",
    "cardAdd": "card.add",
    "cardCategoryAdd": "card_category.add",
    "materialAdd": "material.add",
    "writingRuleAdd": "writing.rule.add",
    "noteAdd": "note.add",
    "noteFolderAdd": "note.folder.add",
}
"""采纳记录的类 → 提议类：撤回走不带墓碑删除的十五类新增（第 2 批）。"""

CHANGE_UNDO_KINDS: dict[str, str] = {
    "node": "plan.node.body",
    "card": "card.description",
    "timePointEdit": "time.point.rename",
    "cardExistence": "card.existence",
    "chapterRename": "chapter.rename",
    "materialEdit": "material.edit",
    "cardFields": "card.fields",
    "cardFieldValues": "card.field_values",
    "writingRuleEdit": "writing.rule.edit",
    "workTitle": "work.title",
    "noteEdit": "note.edit",
    "noteFolderRename": "note.folder.rename",
    "beatFields": "beat.fields",
    "chapterOutline": "chapter.outline",
    "volumeOutline": "volume.outline",
    "storyLineRename": "story_line.rename",
    "cardCategoryRename": "card_category.rename",
    "volumeRename": "volume.rename",
    "planNodeRefUpdate": "plan.node.ref.update",
    "planNodeFields": "plan.node.fields",
}
"""采纳记录的类 → 提议类：撤回是「写回采纳之前那一份」的二十类整格改字（第 3 批）。"""

UNDO_KINDS: dict[str, str] = {**TOMBSTONE_UNDO_KINDS, **ADD_UNDO_KINDS, **CHANGE_UNDO_KINDS}
"""一种采纳记录只对一类提议的那几种：记录类 → 提议类。"""

TEXT_UNDO_KINDS: dict[str, tuple[str, ...]] = {"chapter": ("text.replace", "text.insert")}
"""正文两类（第 4 批，单子 order-adopt-b4）共用一种记录（`chapter`，同前端 `applicationOf`），撤回是「找前文 + 改后 + 后文、换回改前」（`adopt_text.assess_undo`）。"""

BATCH5_UNDO_KINDS: dict[str, str] = {**adopt_moves.UNDO_KINDS, **adopt_rest5.UNDO_KINDS}
"""第 5 批（单子 order-adopt-b5）二十一类：采纳记录的类 → 提议类，判法在各自模块的 `assess_undo`。"""

BATCH6_UNDO_KINDS: dict[str, str] = dict(adopt_structure.UNDO_KINDS)
"""第 6 批（单子 order-adopt-b6）拆合四类：采纳记录的类 → 提议类，判法在 `adopt_structure.assess_undo`。"""

UNDO_PROPOSAL_KINDS: dict[str, tuple[str, ...]] = {
    **{kind: (proposal,) for kind, proposal in UNDO_KINDS.items()}, **TEXT_UNDO_KINDS,
    **{kind: (proposal,) for kind, proposal in BATCH5_UNDO_KINDS.items()},
    **{kind: (proposal,) for kind, proposal in BATCH6_UNDO_KINDS.items()},
}
"""所有已搬到后端撤回的采纳记录类 → 提议类（一种记录对得上几类的列全）。覆盖测试照它核：并起来正好是后端登记表的键。"""

MODIFIED: dict[str, Any] = {"outcome": "modified", "apply": None}


def _modified(plain: str | None = None, reasons: list[str] | None = None) -> dict[str, Any]:
    return {"outcome": "modified", "apply": None, "reasons": reasons or [], "plain": plain}


def _revertible(apply: dict[str, Any]) -> dict[str, Any]:
    return {"outcome": "revertible", "apply": apply, "reasons": [], "plain": None}


def _rows(value: Any) -> list[Mapping[str, Any]]:
    return [row for row in value if isinstance(row, Mapping)] if isinstance(value, list) else []


def _find(rows: Any, item_id: str) -> Mapping[str, Any] | None:
    return next((row for row in _rows(rows) if row.get("id") == item_id), None)


def _fold_spaces(text: str) -> str:
    return " ".join(text.split())


def _is_empty_value(value: Any) -> bool:
    return value is None or value == "" or (isinstance(value, list) and len(value) == 0)


def _same_value(a: Any, b: Any) -> bool:
    if _is_empty_value(a) and _is_empty_value(b):
        return True
    if isinstance(a, list) and isinstance(b, list):
        return len(a) == len(b) and all(x == y for x, y in zip(a, b, strict=True))
    return bool(a == b)


def _same_template(a: Any, b: Any) -> bool:
    a_rows, b_rows = _rows(a), _rows(b)
    if len(a_rows) != len(b_rows):
        return False
    for left, right in zip(a_rows, b_rows, strict=True):
        if left.get("id") != right.get("id") or left.get("name") != right.get("name") or left.get("type") != right.get("type"):
            return False
        l_opts, r_opts = _rows(left.get("options")), _rows(right.get("options"))
        if len(l_opts) != len(r_opts):
            return False
        if any(lo.get("id") != ro.get("id") or lo.get("label") != ro.get("label") for lo, ro in zip(l_opts, r_opts, strict=True)):
            return False
    return True


def _new_card_values_untouched(card: Mapping[str, Any], payload: Any) -> bool:
    proposed = (adopt_judge._field_values_side(payload.get("values")) if isinstance(payload, Mapping) and "values" in payload else None) or {}
    history = card.get("fieldValues")
    hist_map = history if isinstance(history, Mapping) else {}
    for rows in hist_map.values():
        if isinstance(rows, Mapping) and any(at != "" for at in rows):
            return False
    field_ids = set(hist_map) | set(proposed)
    for field_id in field_ids:
        slot = hist_map.get(field_id)
        now_val = slot.get("") if isinstance(slot, Mapping) else None
        if not _same_value(now_val, proposed.get(field_id)):
            return False
    return True


def _new_values_untouched(values: Any, payload: Any) -> bool:
    proposed = (adopt_judge._field_values_side(payload.get("values")) if isinstance(payload, Mapping) and "values" in payload else None) or {}
    now_map = values if isinstance(values, Mapping) else {}
    field_ids = set(now_map) | set(proposed)
    return all(_same_value(now_map.get(field_id), proposed.get(field_id)) for field_id in field_ids)


def _folder_holds(notes: int, folders: int) -> str:
    parts = [one for one in (f"{notes} 条笔记" if notes > 0 else "", f"{folders} 个子文件夹" if folders > 0 else "") if one]
    return "、".join(parts)


def _assess_add(item: Mapping[str, Any], application: Mapping[str, Any], work: Mapping[str, Any]) -> dict[str, Any]:
    kind = str(application["kind"])
    raw_payload = item.get("payload")
    payload: Mapping[str, Any] = raw_payload if isinstance(raw_payload, Mapping) else {}

    if kind == "timePointAdd":
        nid = str(application["timeNodeId"])
        node = _find(work.get("timeNodes"), nid)
        if (
            node is None
            or node.get("title") != application["title"]
            or node.get("description") != application["description"]
            or node.get("parentId") != application["parentId"]
        ):
            return _modified()
        attached = (
            any(one.get("parentId") == nid for one in _rows(work.get("timeNodes")))
            or any(
                one.get("timePointId") == nid or any(ref.get("timePointId") == nid for ref in _rows(one.get("textRefs")))
                for one in _rows(work.get("nodes"))
            )
            or any(one.get("timePointId") == nid for one in _rows(work.get("chapters")))
            or any(
                (isinstance(card.get("snapshots"), Mapping) and nid in card["snapshots"])
                or card.get("existsFrom") == nid
                or card.get("existsUntil") == nid
                for card in (*_rows(work.get("concepts")), *_rows(work.get("relations")))
            )
        )
        return _modified() if attached else _revertible({"to": "timePointRemove", "id": nid})

    if kind == "timeFolderAdd":
        fid = str(application["folderId"])
        folder = _find(work.get("timeNodes"), fid)
        if folder is None or folder.get("title") != application["title"]:
            return _modified()
        inside = sum(1 for one in _rows(work.get("timeNodes")) if one.get("parentId") == fid)
        if inside > 0:
            return _modified(f"这个分组里已经有 {inside} 个了，撤回要删掉这个分组、会把它们一起删掉，所以不能撤回")
        return _revertible({"to": "timePointRemove", "id": fid})

    if kind == "planNodeAdd":
        nid = str(application["planNodeId"])
        node = _find(work.get("nodes"), nid)
        if (
            node is None
            or node.get("title") != application["title"]
            or node.get("body") != application["body"]
            or node.get("lineId") != application["lineId"]
            or node.get("parentId") != application["parentId"]
            or node.get("timePointId") is not None
            or not _new_values_untouched(node.get("fieldValues"), payload)
        ):
            return _modified()
        attached = any(one.get("parentId") == nid for one in _rows(work.get("nodes"))) or len(_rows(node.get("textRefs"))) > 0
        return _modified() if attached else _revertible({"to": "planNodeRemove", "id": nid})

    if kind == "planNodeRefAdd":
        nid, rid = str(application["nodeId"]), str(application["refId"])
        node = _find(work.get("nodes"), nid)
        ref = None if node is None else _find(node.get("textRefs"), rid)
        if ref is None:
            return _modified()
        start, end = ref.get("from") or {}, ref.get("to") or {}
        same = (
            start.get("chapterId") == application["fromChapterId"]
            and start.get("beatId") == application["fromBeatId"]
            and end.get("chapterId") == application["toChapterId"]
            and end.get("beatId") == application["toBeatId"]
            and ref.get("timePointId") == application["timePointId"]
        )
        return _revertible({"to": "planNodeRefRemove", "nodeId": nid, "refId": rid}) if same else _modified()

    if kind == "chapterAdd":
        cid = str(application["chapterId"])
        chapter = _find(work.get("chapters"), cid)
        if (
            chapter is None
            or chapter.get("title") != application["title"]
            or chapter.get("volumeId") != application["volumeId"]
            or chapter.get("outline") != application["outline"]
            or chapter.get("timePointId") is not None
            or chapter.get("text") != application["text"]
        ):
            return _modified()
        attached = (
            len(_rows(chapter.get("beats"))) > 0
            or any(
                (ref.get("from") or {}).get("chapterId") == cid or (ref.get("to") or {}).get("chapterId") == cid
                for one in _rows(work.get("nodes"))
                for ref in _rows(one.get("textRefs"))
            )
        )
        return _modified() if attached else _revertible({"to": "chapterRemove", "id": cid})

    if kind == "beatAdd":
        bid = str(application["beatId"])
        holder: Mapping[str, Any] | None = None
        beat: Mapping[str, Any] | None = None
        for ch in _rows(work.get("chapters")):
            found = _find(ch.get("beats"), bid)
            if found is not None:
                holder, beat = ch, found
                break
        if holder is None or beat is None:
            return _modified()
        rng = beat.get("range")
        r_start = rng.get("start") if isinstance(rng, Mapping) else None
        r_end = rng.get("end") if isinstance(rng, Mapping) else None
        if (
            holder.get("id") != application["chapterId"]
            or beat.get("title") != application["title"]
            or r_start != application["rangeStart"]
            or r_end != application["rangeEnd"]
            or beat.get("color") != application["color"]
            or beat.get("tailFollowing") != application["tailFollowing"]
        ):
            return _modified()
        referenced = any(
            (ref.get("from") or {}).get("beatId") == bid or (ref.get("to") or {}).get("beatId") == bid
            for one in _rows(work.get("nodes"))
            for ref in _rows(one.get("textRefs"))
        )
        return _modified() if referenced else _revertible({"to": "beatRemove", "id": bid})

    if kind == "volumeAdd":
        vid = str(application["volumeId"])
        volume = _find(work.get("volumes"), vid)
        if volume is None or volume.get("title") != application["title"] or volume.get("outline") != application["outline"]:
            return _modified()
        chapters = sum(1 for ch in _rows(work.get("chapters")) if ch.get("volumeId") == vid)
        if chapters > 0:
            return _modified(f"这一卷里已经有 {chapters} 章了，撤回要删掉这一卷；先把章移到别的卷，才能撤回")
        return _revertible({"to": "volumeRemove", "volumeId": vid})

    if kind == "storyLineAdd":
        lid = str(application["lineId"])
        line = _find(work.get("lines"), lid)
        if line is None or line.get("title") != application["title"] or line.get("color") != application["color"]:
            return _modified()
        prop_desc = adopt_judge._str(payload, "description") or ""
        prop_fields = adopt_judge._template_side(payload.get("fields")) if "fields" in payload else []
        if (line.get("description") or "") != prop_desc or not _same_template(line.get("fields") or [], prop_fields or []):
            return _modified()
        nodes = sum(1 for node in _rows(work.get("nodes")) if node.get("lineId") == lid)
        if nodes > 0:
            return _modified(f"这条故事线下已经挂了 {nodes} 个计划节点，撤回要删掉这条线、会把它们一起删掉，所以不能撤回")
        return _revertible({"to": "storyLineRemove", "id": lid})

    if kind == "relationAdd":
        rid = str(application["relationId"])
        relation = _find(work.get("relations"), rid)
        if "value" not in application:
            rec_type, rec_value = "", application["type"]
        else:
            rec_type, rec_value = application["type"], application["value"]
        if (
            relation is None
            or relation.get("aId") != application["aId"]
            or relation.get("bId") != application["bId"]
            or relation.get("type") != rec_type
            or relation.get("value") != rec_value
            or relation.get("directed") != application["directed"]
            or relation.get("description") != application["description"]
            or bool(relation.get("snapshots"))
            or relation.get("existsFrom") is not None
            or relation.get("existsUntil") is not None
            or not _new_card_values_untouched(relation, payload)
        ):
            return _modified()
        return _revertible({"to": "relationRemove", "id": rid})

    if kind == "cardAdd":
        cid = str(application["cardId"])
        card = _find(work.get("concepts"), cid)
        if (
            card is None
            or card.get("title") != application["title"]
            or card.get("type") != application["cardType"]
            or card.get("description") != application["description"]
            or card.get("existsFrom") != application["existsFrom"]
            or card.get("existsUntil") != application["existsUntil"]
            or bool(card.get("snapshots"))
            or bool(card.get("aliases"))
            or not _new_card_values_untouched(card, payload)
        ):
            return _modified()
        attached = any(rel.get("aId") == cid or rel.get("bId") == cid for rel in _rows(work.get("relations")))
        return _modified() if attached else _revertible({"to": "cardRemove", "cardId": cid})

    if kind == "cardCategoryAdd":
        cat_id = str(application["categoryId"])
        cat = _find(work.get("cardCategories"), cat_id)
        if cat is None or cat.get("name") != application["name"]:
            return _modified()
        prop_desc = adopt_judge._str(payload, "description") or ""
        prop_tpl = adopt_judge._str(payload, "template") or ""
        prop_fields = adopt_judge._template_side(payload.get("fields")) if "fields" in payload else []
        if (
            cat.get("description") != prop_desc
            or cat.get("template") != prop_tpl
            or not _same_template(cat.get("fields") or [], prop_fields or [])
        ):
            return _modified()
        pool = work.get("concepts") if cat.get("kind") == "concept" else work.get("relations")
        count = sum(1 for card in _rows(pool) if card.get("type") == cat.get("name"))
        if count > 0:
            return _modified(f"这个分类已经有 {count} 张卡在用了，撤回要删掉这个分类、这几张卡会变成未分类，所以不能撤回")
        return _revertible({"to": "cardCategoryRemove", "id": cat_id})

    if kind == "materialAdd":
        mid = str(application["materialId"])
        card = _find(work.get("materials"), mid)
        if (
            card is None
            or card.get("title") != application["title"]
            or card.get("body") != application["body"]
            or card.get("useWhen") != application["useWhen"]
        ):
            return _modified()
        return _revertible({"to": "materialRemove", "materialId": mid})

    if kind == "writingRuleAdd":
        rid = str(application["ruleId"])
        rule = _find(work.get("writingRules"), rid)
        if rule is None or not rule.get("enabled"):
            return _modified()
        if _fold_spaces(str(rule.get("text", ""))) != _fold_spaces(str(application["text"])):
            return _modified()
        return _revertible({"to": "writingRuleRemove", "ruleId": rid})

    if kind == "noteAdd":
        nid = str(application["noteId"])
        note = _find(work.get("notes"), nid)
        if note is None or note.get("body") != application["body"]:
            return _modified()
        return _revertible({"to": "noteRemove", "noteId": nid})

    if kind == "noteFolderAdd":
        fid = str(application["folderId"])
        folder = _find(work.get("noteFolders"), fid)
        if folder is None or folder.get("title") != application["title"]:
            return _modified()
        in_notes = sum(1 for n in _rows(work.get("notes")) if n.get("folderId") == fid)
        in_folders = sum(1 for f in _rows(work.get("noteFolders")) if f.get("parentId") == fid)
        if in_notes > 0 or in_folders > 0:
            return _modified(f"这个文件夹里现在有 {_folder_holds(in_notes, in_folders)}，撤回会把它们一起删掉；先把里面的挪走，再来撤回")
        return _revertible({"to": "noteFolderRemove", "folderId": fid})

    return _modified()


# ---------------------------------------------------------------------------
# 第 3 批：整格改字二十类（前端 `assessUndo` 那二十支，笔记那两支在 `undoNote` 里）
#
# 一律「这一笔写进去的那几格现在还是写进去时那个值」才撤，写回采纳之前那一份；有一格动过就是「已经修改，无法撤回」。有几类另有一句具体的为什么
# （`plain`，同前端那几句，`undo_check` 用）。
# ---------------------------------------------------------------------------

CHAPTER_WAS_UNNAMED = "这一章采纳之前没有名字，章名改不回「没有名字」，所以不能撤回"
WORK_WAS_UNNAMED = "这本书采纳之前还没有名字，书名改不回「没有名字」，所以不能撤回"
ENDS_GONE = "原来那两端里有一张概念卡已经不在了，两端改不回去，所以不能撤回"
DELETED_FIELD = "已删掉的字段"
_CATEGORY_KIND_WORD = {"concept": "概念分类", "relation": "关系分类"}


def _named(names: list[str]) -> str:
    return "、".join(f"「{name}」" for name in names)


def _field_values_touched(names: list[str]) -> str:
    return f"{_named(names)}采纳之后又改过，所以不能撤回"


def _field_values_homeless(names: list[str]) -> str:
    return f"{_named(names)}已经不在这张卡现在的分类里了（换了分类，或在分类设置里删掉了那一格、那个选项），写不回去，所以不能撤回"


def _node_field_values_homeless(names: list[str]) -> str:
    return f"{_named(names)}已经不在这个节点那条线的节点模板里了（换了模板、删了那个选项，或节点挪到了别的线上），写不回去，所以不能撤回"


def _same(a: Any, b: Any) -> bool:
    return adopt_judge._same(a, b)


def _all_same(row: Mapping[str, Any], after: Mapping[str, Any]) -> bool:
    """前端 `Object.entries(after).every(([key, value]) => row[key] === value)`。"""
    return all(_same(row.get(key), value) for key, value in after.items())


def _card_of(work: Mapping[str, Any], card_kind: Any, card_id: Any) -> Mapping[str, Any] | None:
    return _find(work.get("concepts" if card_kind == "concept" else "relations"), str(card_id))


def _empty_value(field_type: Any) -> Any:
    return "" if field_type == "text" else [] if field_type == "multi" else None


def _assess_change(item: Mapping[str, Any], application: Mapping[str, Any], work: Mapping[str, Any]) -> dict[str, Any]:
    from .projection import INITIAL_VALUE_KEY
    from .storage import normalize_chapter_title

    kind = str(application["kind"])
    # 记录的形状 `parse_application` 核过（`change_set._validate_application`）：这二十类都有 `before` / `after`。
    after: Any = application["after"]
    before: Any = application["before"]

    if kind == "node":
        node = _find(work.get("nodes"), str(application["nodeId"]))
        if node is None or not _same(node.get("body"), after):
            return _modified()
        return _revertible({"to": "node", "nodeId": application["nodeId"], "body": before})

    if kind == "card":
        card = _card_of(work, application["cardKind"], application["cardId"])
        if card is None:
            return _modified()
        at = application.get("at")
        current = card.get("description") if at is None else (card.get("snapshots") or {}).get(at)
        if not _same(current, after):
            return _modified()
        if not application.get("hadOwnVersion") and at is not None:
            return _revertible({"to": "cardSnapshotRemove", "cardKind": application["cardKind"], "id": application["cardId"], "at": at})
        return _revertible({"to": "card", "cardKind": application["cardKind"], "id": application["cardId"], "at": at,
                            "description": "" if before is None else before})

    if kind == "timePointEdit":
        node = _find(work.get("timeNodes"), str(application["timeNodeId"]))
        if node is None or not _all_same(node, after):
            return _modified()
        return _revertible({"to": "timePointEdit", "id": application["timeNodeId"], "patch": dict(before)})

    if kind == "cardExistence":
        card = _card_of(work, application["cardKind"], application["cardId"])
        if card is None or not _all_same(card, after):
            return _modified()
        return _revertible({"to": "cardExistence", "cardKind": application["cardKind"], "id": application["cardId"], "patch": dict(before)})

    if kind == "planNodeFields":
        node = _find(work.get("nodes"), str(application["planNodeId"]))
        if node is None:
            return _modified()
        wrote = after.get("values")
        current = {"title": node.get("title"), "timePointId": node.get("timePointId")}
        unchanged = all(_same(current[key], value) for key, value in after.items() if key != "values")
        back = before.get("timePointId")
        if not unchanged or (back is not None and _find(work.get("timeNodes"), str(back)) is None):
            return _modified()
        if isinstance(wrote, Mapping):
            line = _find(work.get("lines"), str(node.get("lineId")))
            template = _rows(line.get("fields")) if line is not None else []
            ids = adopt_judge._in_template_order(list(wrote), template)
            every_field = [field for one in _rows(work.get("lines")) for field in _rows(one.get("fields"))]

            def name_of(field_id: str) -> str:
                return next((str(field.get("name")) for field in every_field if field.get("id") == field_id), DELETED_FIELD)

            held = node.get("fieldValues") or {}
            touched = [field_id for field_id in ids if not adopt_judge._same_value(held.get(field_id), wrote[field_id])]
            if touched:
                return _modified(_field_values_touched([name_of(one) for one in touched]))
            restore = before.get("values") or {}
            stranded: list[str] = []
            for field_id in ids:
                field = next((one for one in template if one.get("id") == field_id), None)
                value = restore.get(field_id)
                if field is None or not adopt_judge._value_ok(field, _empty_value(field.get("type")) if value is None else value):
                    stranded.append(field_id)
            if stranded:
                return _modified(_node_field_values_homeless([name_of(one) for one in stranded]))
        return _revertible({"to": "planNodeFields", "id": application["planNodeId"], "patch": dict(before)})

    if kind == "chapterRename":
        chapter = _find(work.get("chapters"), str(application["chapterId"]))
        if chapter is None or not _same(chapter.get("title"), after.get("title")):
            return _modified()
        if normalize_chapter_title(str(before.get("title") or "")) == "":
            return _modified(CHAPTER_WAS_UNNAMED)
        return _revertible({"to": "chapterRename", "chapterId": application["chapterId"], "title": before.get("title")})

    if kind == "materialEdit":
        material = _find(work.get("materials"), str(application["materialId"]))
        if material is None or not _all_same(material, after):
            return _modified()
        return _revertible({"to": "materialEdit", "materialId": application["materialId"], "patch": dict(before)})

    if kind == "cardFields":
        card = _card_of(work, application["cardKind"], application["cardId"])
        if card is None:
            return _modified()
        current = adopt_record._card_fields_of(card)
        if not all(adopt_judge._same_cell(current.get(key), value) for key, value in after.items()):
            return _modified()
        if "aId" in before and "bId" in before and not all(_find(work.get("concepts"), str(end)) is not None for end in (before["aId"], before["bId"])):
            return _modified(ENDS_GONE)
        return _revertible({"to": "cardFields", "cardKind": application["cardKind"], "id": application["cardId"],
                            "patch": {key: (list(value) if isinstance(value, list) else value) for key, value in before.items()}})

    if kind == "cardFieldValues":
        card = _card_of(work, application["cardKind"], application["cardId"])
        if card is None:
            return _modified()
        at = application.get("at")
        key = at if at is not None else INITIAL_VALUE_KEY
        fields = adopt_judge._category_fields(work, str(application["cardKind"]), str(card.get("type", "")))
        ids = adopt_judge._in_template_order(list(after), fields)

        def field_name(field_id: str) -> str:
            for category in _rows(work.get("cardCategories")):
                if category.get("kind") != application["cardKind"]:
                    continue
                found = next((field for field in _rows(category.get("fields")) if field.get("id") == field_id), None)
                if found is not None:
                    return str(found.get("name"))
            return field_id

        history = card.get("fieldValues") or {}
        touched = []
        for field_id in ids:
            rows = history.get(field_id) or {}
            if (key != INITIAL_VALUE_KEY and key not in rows) or not adopt_judge._same_value(rows.get(key), after[field_id]):
                touched.append(field_id)
        if touched:
            return _modified(_field_values_touched([field_name(one) for one in touched]))
        write: dict[str, Any] = {}
        unset: list[str] = []
        homeless: list[str] = []
        had_own = application.get("hadOwnValues") or {}
        for field_id in ids:
            field = next((one for one in fields if one.get("id") == field_id), None)
            if field is None:
                homeless.append(field_id)
            elif had_own.get(field_id):
                if adopt_judge._value_ok(field, before.get(field_id)):
                    write[field_id] = before.get(field_id)
                else:
                    homeless.append(field_id)
            elif at is None:
                write[field_id] = _empty_value(field.get("type"))
            else:
                unset.append(field_id)
        if homeless:
            return _modified(_field_values_homeless([field_name(one) for one in homeless]))
        return _revertible({"to": "cardFieldValuesRestore", "cardKind": application["cardKind"], "id": application["cardId"], "at": at,
                            "write": write, "unset": unset})

    if kind == "writingRuleEdit":
        rule = _find(work.get("writingRules"), str(application["ruleId"]))
        if rule is None:
            return _modified()
        if "text" in after:
            same = _fold_spaces(str(rule.get("text", ""))) == _fold_spaces(str(after["text"]))
        elif "scope" in after:
            scope = list(rule.get("scope") or [])
            wanted = after["scope"]
            same = isinstance(wanted, list) and len(scope) == len(wanted) and all(_same(x, y) for x, y in zip(scope, wanted, strict=True))
        else:
            same = _same(rule.get("enabled"), after.get("enabled"))
        if not same:
            return _modified()
        out: dict[str, Any] = {"to": "writingRuleEdit", "ruleId": rule.get("id"), "patch": dict(before)}
        if "updatedAt" in application:
            out["updatedAt"] = application["updatedAt"]
        return _revertible(out)

    if kind == "workTitle":
        title = work.get("title")
        if not isinstance(title, str) or not _same(title, after):
            return _modified()
        if str(before).strip() == "":
            return _modified(WORK_WAS_UNNAMED)
        return _revertible({"to": "workTitle", "title": before})

    if kind == "noteEdit":
        note = _find(work.get("notes"), str(application["noteId"]))
        if note is None or not _same(note.get("body"), after.get("body")):
            return _modified()
        out = {"to": "noteEdit", "noteId": note.get("id"), "body": before.get("body")}
        if "updatedAt" in application:
            out["updatedAt"] = application["updatedAt"]
        return _revertible(out)

    if kind == "noteFolderRename":
        folder = _find(work.get("noteFolders"), str(application["folderId"]))
        if folder is None or not _same(folder.get("title"), after.get("title")):
            return _modified()
        return _revertible({"to": "noteFolderRename", "folderId": folder.get("id"), "title": before.get("title")})

    if kind == "planNodeRefUpdate":
        node = _find(work.get("nodes"), str(application["nodeId"]))
        ref = None if node is None else _find(node.get("textRefs"), str(application["refId"]))
        if ref is None:
            return _modified()
        now = adopt_record._ref_cells(ref, ref.get("timePointId"))
        if not all(_same(now[key], after.get(key)) for key in now):
            return _modified()
        span = {"from": {"chapterId": before.get("fromChapterId"), "beatId": before.get("fromBeatId")},
                "to": {"chapterId": before.get("toChapterId"), "beatId": before.get("toBeatId")}}
        return _revertible({"to": "planNodeRefUpdate", "nodeId": application["nodeId"], "refId": application["refId"], "span": span,
                            "timePointId": before.get("timePointId")})

    if kind in ("chapterOutline", "volumeOutline"):
        owner_key = "chapterId" if kind == "chapterOutline" else "volumeId"
        owner = _find(work.get("chapters" if kind == "chapterOutline" else "volumes"), str(application[owner_key]))
        if owner is None or not _same(owner.get("outline"), after):
            return _modified()
        return _revertible({"to": kind, owner_key: application[owner_key], "outline": before})

    if kind == "storyLineRename":
        line = _find(work.get("lines"), str(application["lineId"]))
        if line is None or not _same(line.get("title"), after.get("title")):
            return _modified()
        return _revertible({"to": "storyLineRename", "id": line.get("id"), "title": before.get("title")})

    if kind == "volumeRename":
        volume = _find(work.get("volumes"), str(application["volumeId"]))
        if volume is None or not _same(volume.get("title"), after.get("title")):
            return _modified()
        return _revertible({"to": "volumeRename", "volumeId": volume.get("id"), "title": before.get("title")})

    if kind == "cardCategoryRename":
        category = _find(work.get("cardCategories"), str(application["categoryId"]))
        if category is None or not _same(category.get("name"), after.get("name")):
            return _modified()
        old_name = before.get("name")
        if any(one.get("kind") == category.get("kind") and one.get("id") != category.get("id") and one.get("name") == old_name
               for one in _rows(work.get("cardCategories"))):
            word = _CATEGORY_KIND_WORD.get(str(category.get("kind")), "分类")
            return _modified(f"{word}里现在已经有叫「{old_name}」的了，同一类里分类名不能重，所以不能撤回")
        return _revertible({"to": "cardCategoryRename", "id": category.get("id"), "name": old_name})

    if kind == "beatFields":
        beat = next((one for chapter in _rows(work.get("chapters")) for one in _rows(chapter.get("beats")) if one.get("id") == application["beatId"]), None)
        field = next(iter(after), None)
        if beat is None or field is None or not _same(beat.get(field), after[field]):
            return _modified()
        return _revertible({"to": "beatFields", "beatId": beat.get("id"), "patch": dict(before)})

    return _modified()


def parse_application(item: Mapping[str, Any]) -> dict[str, Any] | None:
    """这一条的采纳记录，读不懂（没有、形状不对）是 `None`。同 `update_status` 收记录时那一道核对（`_validate_application`）。"""
    application = item.get("application")
    if not isinstance(application, Mapping):
        return None
    try:
        return _validate_application(dict(application))
    except (ChangeApplicationError, ValueError, KeyError, TypeError):
        return None


def assess(
    item: Mapping[str, Any],
    conn: sqlite3.Connection,
    tombstone: Mapping[str, Any] | None,
    *,
    work: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """`{"outcome": "revertible" | "modified", "apply": …, "reasons": […], "plain": …}`。`conn` 是这一本书作品库的连接（只读就够），`tombstone` 是
    `tombstone.get` 读回来的那一份（读不到是 `None`）。`reasons` 是 `tombstone.validate` 的短语，给日志看，不进合同；`plain` 是新增撤回因级联非空等
    挡下时给人看的一句（`undo_check` / `undo_batch` 用，不进合同）。"""
    if item.get("status") != "adopted":
        return _modified()
    application = parse_application(item)
    if application is None:
        return _modified()
    kind = str(application["kind"])
    for module in (adopt_moves, adopt_rest5, adopt_structure):
        # 第 5 批二十一类 + 第 6 批拆合四类：判法在各自模块里（同前端 `assessUndo`，合同 `undo` 那一段逐条比）。
        if kind in module.UNDO_KINDS:
            current = work if work is not None else aggregate_assembler.assemble(conn, {})
            return module.assess_undo(item, application, conn, tombstone, current)
    if kind in TOMBSTONE_UNDO_KINDS:
        if tombstone is None or tombstone.get("kind") != kind or tombstone.get("targetId") != application.get("targetId"):
            return _modified()
        reasons = tombstone_module.validate(conn, kind, dict(tombstone["payload"]))
        if reasons:
            return _modified(reasons=reasons)
        return _revertible({"to": "restoreRemoved", "itemId": item["id"]})
    if kind in ADD_UNDO_KINDS:
        current = work if work is not None else aggregate_assembler.assemble(conn, {})
        return _assess_add(item, application, current)
    if kind in CHANGE_UNDO_KINDS:
        current = work if work is not None else aggregate_assembler.assemble(conn, {})
        return _assess_change(item, application, current)
    if kind in TEXT_UNDO_KINDS:
        from .adopt_text import assess_undo

        current = work if work is not None else aggregate_assembler.assemble(conn, {})
        apply = assess_undo(application, current)
        return _modified() if apply is None else _revertible(apply)
    return _modified()
