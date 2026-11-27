"""采纳搬到后端第 5 批（单子 order-adopt-b5）：设置 2 类（story_line.settings、card_category.settings）+ 不带墓碑（第 5 批改走墓碑，CONTROL 11-27 定 ①）的删除 8 类：writing.rule.remove、material.remove、note.remove、note.folder.remove、story_line.remove、card_category.remove、volume.remove、time.folder.dissolve。

接进采纳那一套的口子（`adopt.py` / `adopt_judge.py` / `adopt_record.py` / `adopt_undo.py` / `agent.py` 照这几张表合进去，这里只管填）：

- `JUDGES`：提议类 → `judge(item, work) -> Verdict`（同 `adopt_judge` 的形状，照前端 `changeList.ts` 那一份，`contracts/adopt-cases.json` 的 `cases` 逐条比）；
- `OUTCOMES`：提议类 → 那个判定会写出的 outcome（覆盖测试：每一种在合同里都有一条）；
- `WRITES`：提议类 → `write(package, apply, work, confirmed) -> Receipt`：拿判定读的那一份书（`work`）当底稿，写事务里对不上抛 `base_check.BaseChanged`；
  要作者确认而没被 `confirmed`（`adopt_confirm.Confirmed`）盖住抛 `adopt_confirm.NeedsConfirm`；整组先后在写事务里现拼。Receipt 至少有 `createdId` / `tombstoneId`，
  记录要的别的东西也放这里（挪时间点对调了哪几张卡、换模板清掉了哪些值……）；
- `RECORDERS`：`apply.to` → `record(apply, before, after, receipt) -> 采纳记录`（`contracts/adopt-cases.json` 的 `records`）；
- `UNDO_KINDS`：采纳记录的类 → 提议类；`assess_undo(item, application, conn, tombstone, work) -> {"outcome", "apply", ...}`（同 `adopt_undo.assess` 的形状，
  合同 `undo` 那一段逐条比）；`UNDO_WRITES`：撤回 `apply.to` → `execute(package, apply, work) -> None`；
- `TARGET_NOUNS`：提议类 → 「…已经不在了」前面那半句；`adopted_line(kind, title, item, work) -> str | None`：回给模型的那一句（不归这里的回 `None`）。

这一份怎么做：

- **判定**逐行照前端那几支（`assessWritingRuleRemove`、`assessOwnerRemove`、`assessNoteRemove`、`assessNoteFolderRemove`、`assessCardCategoryRemove`、
  `assessTimeFolderDissolve`、`assessStoryLineSettings`、`assessCardCategorySettings`），不改语义（删资料的「里面几样」恒为 0、解散分组不看空不空，照旧）。
- **八类删除走墓碑**（CONTROL 11-27 定 ①，同第 1 批）：写那一笔一个写事务——先核判定读的那一份还是那样（还在、删线 / 删分类 / 删笔记文件夹 / 删卷**这一刻仍是空的**、
  解散的分组里**至少还有一个**，同今天记录的要求；删笔记另比正文），不是就 `BaseChanged`、一个字不写；再调领域函数的事务内层（`tombstone=True`）、提交以后存墓碑。
  记录 `{kind, targetId, tombstoneId}`（记录的类名照旧），撤回放回墓碑（`restoreRemoved`，`adopt._execute_undo` 那一支）。~~照记录重建~~的老记录照旧认、照旧撤：
  后端用建行的那几个函数建回来（`*Restore` 那几种写法；样例书那种不是 ULID 的 id 照旧建不回，所以新记录不走它）。
- **两类设置**：写那一笔一个写事务，拿判定读的那一份模板 / 描述当底稿（HTTP 那一条照旧不收模板的底稿）；照**这一刻的书**会清值而作者没认（`confirmed.drop_values`）
  抛 `NeedsConfirm`。清掉了哪些值在写事务里前后一比（`_node_values_dropped` / `_card_values_dropped`，同前端 `nodeValuesDropped` / `cardValuesDropped`）交进
  Receipt，记录的 `droppedValues` 就是它。撤回**一个事务**：模板 + 描述 + 清掉的值一起写回；CONTROL 11-27 定 ③：挂到别的线上的节点、换到别的分类的卡上
  被清掉的那几格也写回（只在那一格还是采纳留下的样子时），不经节点值 / 卡值路由的模板校验。
"""
from __future__ import annotations

import json
import sqlite3
from collections.abc import Callable, Iterable, Mapping, Sequence
from typing import Any

from . import field_templates, tombstone_more
from .adopt_confirm import Confirmed, NeedsConfirm
from .base_check import BaseChanged
from .projection import INITIAL_VALUE_KEY

Verdict = dict[str, Any]
Receipt = dict[str, Any]
Write = Callable[[str, Mapping[str, Any], Mapping[str, Any], Confirmed], Receipt]


# ---------------------------------------------------------------------------
# 小帮手（同 `adopt_judge` 那几个；不 import 它：`adopt_judge` 抬头就 import 这里，倒过来 import 会绕圈）
# ---------------------------------------------------------------------------

def _verdict(outcome: str, apply: dict[str, Any] | None = None) -> Verdict:
    return {"outcome": outcome, "apply": apply if outcome in {"ready", "drifted"} else None}


def _str(source: Any, key: str) -> str | None:
    """前端的 `str(source, key)`：是字符串才算，别的（缺、`null`、数字）都是 `None`。"""
    value = source.get(key) if isinstance(source, Mapping) else None
    return value if isinstance(value, str) else None


def _exists(base: Any) -> bool:
    return isinstance(base, Mapping) and base.get("exists") is True


def _rows(value: Any) -> list[Mapping[str, Any]]:
    return [row for row in value if isinstance(row, Mapping)] if isinstance(value, list) else []


def _find(rows: Any, item_id: Any) -> Mapping[str, Any] | None:
    return next((row for row in _rows(rows) if row.get("id") == item_id), None)


def _template_side(value: Any) -> list[dict[str, Any]] | None:
    from .adopt_judge import _template_side as side

    return side(value)


def _same_template(a: Any, b: Any) -> bool:
    """前端 `sameTemplate`：逐字段、逐选项一样（id、名字、类型、选项 id 和文字、先后）。"""
    left, right = _rows(a), _rows(b)
    if len(left) != len(right):
        return False
    for one, other in zip(left, right, strict=True):
        if one.get("id") != other.get("id") or one.get("name") != other.get("name") or one.get("type") != other.get("type"):
            return False
        mine, theirs = _rows(one.get("options")), _rows(other.get("options"))
        if len(mine) != len(theirs) or any(x.get("id") != y.get("id") or x.get("label") != y.get("label") for x, y in zip(mine, theirs, strict=True)):
            return False
    return True


def _is_empty_value(value: Any) -> bool:
    return value is None or value == "" or (isinstance(value, list) and len(value) == 0)


def _same_value(a: Any, b: Any) -> bool:
    from .adopt_judge import _same_value as same

    return same(a, b)


def _value_ok(field: Mapping[str, Any], value: Any) -> bool:
    from .adopt_judge import _value_ok as ok

    return ok(field, value)


def _copy_value(value: Any) -> Any:
    return list(value) if isinstance(value, list) else value


def _copy_field(field: Mapping[str, Any]) -> dict[str, Any]:
    """前端 `copyField`：记录里那一份不和作品里那一份共用对象，选项那一层也抄。"""
    return {"id": field.get("id"), "name": field.get("name"), "type": field.get("type"),
            "options": [{"id": one.get("id"), "label": one.get("label")} for one in _rows(field.get("options"))]}


def _changed(what: str) -> BaseChanged:
    """判定读的那一份和写事务里这一刻的对不上（作者的保存不走采纳锁，真会插进这一下）：一个字不写。"""
    return BaseChanged([what], {})


def _bump(conn: sqlite3.Connection) -> None:
    conn.execute("UPDATE work SET revision=revision+1 WHERE id=1")


# ---------------------------------------------------------------------------
# 判定：照前端那几支逐行移植（函数名后面注着前端是哪一个）
# ---------------------------------------------------------------------------

def _owner_remove(owner_id: str | None, held: int | None, apply: Callable[[str], dict[str, Any]]) -> Verdict:
    """前端 `assessOwnerRemove`：id 空 → 认不出；不在 → 找不到；里面现在有东西 → drifted、不给采纳（`apply: null`）；空的 → 能采纳。"""
    if not owner_id:
        return _verdict("unrecognised")
    if held is None:
        return _verdict("missing")
    if held > 0:
        return _verdict("drifted")
    return _verdict("ready", apply(owner_id))


def judge_writing_rule_remove(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`writing.rule.remove`（前端 `assessWritingRuleRemove`）：守则不在 → 找不到；不比 base。"""
    rule_id = _str(item["payload"], "ruleId")
    if not rule_id:
        return _verdict("unrecognised")
    if _find(work.get("writingRules"), rule_id) is None:
        return _verdict("missing")
    return _verdict("ready", {"to": "writingRuleRemove", "ruleId": rule_id})


def judge_material_remove(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`material.remove`（前端 `assessMaterialRemove` → `assessOwnerRemove`）：参考资料底下没有挂着的东西，「里面几样」恒为 0。"""
    material_id = _str(item["payload"], "materialId")
    found = None if not material_id else _find(work.get("materials"), material_id)
    return _owner_remove(material_id, None if found is None else 0, lambda one: {"to": "materialRemove", "materialId": one})


def judge_note_remove(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`note.remove`（前端 `assessNoteRemove`）：作者在提议之后又改过正文 → drifted（带写法，照样能删）。"""
    note_id = _str(item["target"], "noteId")
    if not note_id:
        return _verdict("unrecognised")
    now = _find(work.get("notes"), note_id)
    if now is None:
        return _verdict("missing")
    was = _str(item["base"], "body")
    return _verdict("drifted" if was is not None and was != now.get("body") else "ready", {"to": "noteRemove", "noteId": note_id})


def judge_note_folder_remove(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`note.folder.remove`（前端 `assessNoteFolderRemove`）：里面直接放着笔记或子文件夹 → drifted、不给采纳（只删空文件夹）。"""
    folder_id = _str(item["target"], "folderId")
    if not folder_id:
        return _verdict("unrecognised")
    if _find(work.get("noteFolders"), folder_id) is None:
        return _verdict("missing")
    notes = sum(1 for note in _rows(work.get("notes")) if note.get("folderId") == folder_id)
    folders = sum(1 for one in _rows(work.get("noteFolders")) if one.get("parentId") == folder_id)
    if notes > 0 or folders > 0:
        return _verdict("drifted")
    return _verdict("ready", {"to": "noteFolderRemove", "folderId": folder_id})


def judge_story_line_remove(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`story_line.remove`（前端 `assessStoryLineRemove` → `assessOwnerRemove`）：线下挂着节点 → 不给采纳。"""
    line_id = _str(item["target"], "id")
    line = None if not line_id else _find(work.get("lines"), line_id)
    held = None if line is None else sum(1 for node in _rows(work.get("nodes")) if node.get("lineId") == line_id)
    return _owner_remove(line_id, held, lambda one: {"to": "storyLineRemove", "id": one})


def judge_volume_remove(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`volume.remove`（前端 `assessVolumeRemove` → `assessOwnerRemove`）：卷里有章 → 不给采纳。"""
    volume_id = _str(item["payload"], "volumeId")
    volume = None if not volume_id else _find(work.get("volumes"), volume_id)
    held = None if volume is None else sum(1 for chapter in _rows(work.get("chapters")) if chapter.get("volumeId") == volume_id)
    return _owner_remove(volume_id, held, lambda one: {"to": "volumeRemove", "volumeId": one})


def _cards_of_kind(work: Mapping[str, Any], card_kind: Any) -> list[Mapping[str, Any]]:
    return _rows(work.get("concepts" if card_kind == "concept" else "relations"))


def judge_card_category_remove(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`card_category.remove`（前端 `assessCardCategoryRemove`）：这一类里还有卡在用这个分类名 → 不给采纳；不比 base。"""
    category_id = _str(item["target"], "id")
    if not category_id:
        return _verdict("unrecognised")
    now = _find(work.get("cardCategories"), category_id)
    if now is None:
        return _verdict("missing")
    held = sum(1 for card in _cards_of_kind(work, now.get("kind")) if card.get("type") == now.get("name"))
    if held > 0:
        return _verdict("drifted")
    return _verdict("ready", {"to": "cardCategoryRemove", "id": category_id})


def judge_time_folder_dissolve(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`time.folder.dissolve`（前端 `assessTimeFolderDissolve`）：不在、不是分组 → 找不到。**不看里面空不空**（照旧；写那一刻另核至少一个）。"""
    folder_id = _str(item["payload"], "folderId")
    if not folder_id:
        return _verdict("unrecognised")
    now = _find(work.get("timeNodes"), folder_id)
    if now is None or now.get("kind") != "folder":
        return _verdict("missing")
    return _verdict("ready", {"to": "timeFolderDissolve", "folderId": folder_id})


def _line_settings_side(source: Any) -> dict[str, Any] | None:
    """前端 `lineSettingsSide`：键 ⊆ `{description, fields}`、描述是字、模板合 `templateSide`，至少一样。"""
    if not isinstance(source, Mapping):
        return None
    out: dict[str, Any] = {}
    for key, one in source.items():
        if key == "description" and isinstance(one, str):
            out["description"] = one
            continue
        if key != "fields":
            return None
        fields = _template_side(one)
        if fields is None:
            return None
        out["fields"] = fields
    return out or None


def _retyped(proposed: list[dict[str, Any]], current: list[Mapping[str, Any]]) -> bool:
    """新模板里有一格和现在同 id 却换了类型（后端 422，作者那一侧也不许改类型）。"""
    return any(one.get("id") == field["id"] and one.get("type") != field["type"] for field in proposed for one in current)


def judge_story_line_settings(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`story_line.settings`（前端 `assessStoryLineSettings`）：只比要改的那一样（描述比 `base.description`、模板 `sameTemplate` 比 `base.fields`）→ drifted
    照给采纳；线不在、提议那一刻就不在、同 id 换了类型 → 找不到。卡上「采纳后会清掉…」那一行不影响判定。"""
    target, payload, base = item["target"], item["payload"], item["base"]
    line_id = _str(target, "id")
    settings = _line_settings_side(payload)
    if not line_id or settings is None:
        return _verdict("unrecognised")
    line = _find(work.get("lines"), line_id)
    current_description = str((line or {}).get("description") or "")
    current_fields = _rows((line or {}).get("fields"))
    if not _exists(base) or line is None or _retyped(settings.get("fields") or [], current_fields):
        return _verdict("missing")
    drift = ("description" in settings and current_description != (_str(base, "description") or "")) or (
        "fields" in settings and not _same_template(current_fields, _template_side(base.get("fields")) or []))
    return _verdict("drifted" if drift else "ready", {"to": "storyLineSettings", "id": line_id, **settings})


def _category_settings_side(source: Any) -> dict[str, Any] | None:
    """前端 `categorySettingsSide`：恰好一个键，描述、正文模板是字，字段表合 `templateSide`。"""
    if not isinstance(source, Mapping) or len(source) != 1:
        return None
    key, one = next(iter(source.items()))
    if key in ("description", "template") and isinstance(one, str):
        return {key: one}
    if key != "fields":
        return None
    fields = _template_side(one)
    return None if fields is None else {"fields": fields}


def judge_card_category_settings(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`card_category.settings`（前端 `assessCardCategorySettings`）：描述 / 正文模板比 `base` 里那一格、字段表 `sameTemplate` 比 `base.fields` → drifted 照给
    采纳；分类不在、提议那一刻就不在、同 id 换了类型 → 找不到。"""
    target, payload, base = item["target"], item["payload"], item["base"]
    category_id = _str(target, "id")
    settings = _category_settings_side(payload)
    if not category_id or settings is None:
        return _verdict("unrecognised")
    found = _find(work.get("cardCategories"), category_id)
    category = found if _exists(base) else None
    text_key = "description" if "description" in settings else "template" if "template" in settings else None
    if text_key is not None:
        if category is None:
            return _verdict("missing")
        now = category.get(text_key)
        apply = {"to": "cardCategorySettings", "id": category_id, text_key: settings[text_key]}
        return _verdict("ready" if isinstance(now, str) and now == (_str(base, text_key) or "") else "drifted", apply)
    fields = settings["fields"]
    current = _rows((category or {}).get("fields"))
    if category is None or _retyped(fields, current):
        return _verdict("missing")
    drift = not _same_template(current, _template_side(base.get("fields")) or [])
    return _verdict("drifted" if drift else "ready", {"to": "cardCategorySettings", "id": category_id, "fields": fields})


JUDGES: dict[str, Callable[[Mapping[str, Any], Mapping[str, Any]], Verdict]] = {
    "writing.rule.remove": judge_writing_rule_remove,
    "material.remove": judge_material_remove,
    "note.remove": judge_note_remove,
    "note.folder.remove": judge_note_folder_remove,
    "story_line.remove": judge_story_line_remove,
    "card_category.remove": judge_card_category_remove,
    "volume.remove": judge_volume_remove,
    "time.folder.dissolve": judge_time_folder_dissolve,
    "story_line.settings": judge_story_line_settings,
    "card_category.settings": judge_card_category_settings,
}

_REMOVE = frozenset({"ready", "missing", "unrecognised"})
_HELD = frozenset({"ready", "drifted", "missing", "unrecognised"})
OUTCOMES: dict[str, frozenset[str]] = {
    "writing.rule.remove": _REMOVE, "material.remove": _REMOVE, "time.folder.dissolve": _REMOVE,
    "note.remove": _HELD, "note.folder.remove": _HELD, "story_line.remove": _HELD, "card_category.remove": _HELD, "volume.remove": _HELD,
    "story_line.settings": _HELD, "card_category.settings": _HELD,
}


# ---------------------------------------------------------------------------
# 换模板清掉了哪些值（同前端 `nodeValuesDropped` / `cardValuesDropped`）：写事务里拿这一刻的值算，记录的 `droppedValues` 就是它
# ---------------------------------------------------------------------------

def _node_values_dropped(holders: Iterable[tuple[str, Mapping[str, Any]]], old: Sequence[Mapping[str, Any]],
                         new: Sequence[Mapping[str, Any]]) -> dict[str, dict[str, Any]]:
    """节点模板从 `old` 换成 `new`，这几个节点上会被清掉 / 被改掉的那几格原来的值 `{节点 id: {字段 id: 原值}}`（多选去掉一项也算这一格变了，记原来那一整格）。
    规矩就是 `field_templates.dropped`（同前端 `droppedNodeValues`），这里只是前后一比。"""
    out: dict[str, dict[str, Any]] = {}
    for node_id, values in holders:
        kept = field_templates.dropped(old, new, values)
        cells = {str(field_id): _copy_value(value) for field_id, value in values.items()
                 if field_id not in kept or not _same_value(kept[field_id], value)}
        if cells:
            out[str(node_id)] = cells
    return out


def _card_values_dropped(cards: Iterable[Mapping[str, Any]], card_kind: str, old: Sequence[Mapping[str, Any]],
                         new: Sequence[Mapping[str, Any]]) -> list[dict[str, Any]]:
    """分类的字段表从 `old` 换成 `new`，这一类卡上会被清掉 / 被改掉的那几格原来的值，一格一项 `{cardKind, cardId, fieldId, timePointId, value}`：删掉的字段，
    它在每张卡、每一刻上的非空值都算；删掉的选项，单选值是它、或者多选值里有它的那几格（同 `card_categories._drop_values` 那一条规矩）。先后照卡、旧字段表、
    那一格的历史（同 `GET /work` 读出来的先后，前端那一份照它数）。"""
    kept = {str(field.get("id")): field for field in new}
    out: list[dict[str, Any]] = []
    for card in cards:
        history_of = card.get("fieldValues")
        histories: Mapping[str, Any] = history_of if isinstance(history_of, Mapping) else {}
        for field in old:
            history = histories.get(str(field.get("id")))
            if not isinstance(history, Mapping):
                continue
            after = kept.get(str(field.get("id")))
            gone = None if after is None else {
                str(option.get("id")) for option in _rows(field.get("options"))
                if not any(other.get("id") == option.get("id") for other in _rows(after.get("options")))
            }
            if gone is not None and not gone:
                continue
            for at, value in history.items():
                hit = (not _is_empty_value(value)) if gone is None else (
                    (isinstance(value, str) and value in gone) or (isinstance(value, list) and any(one in gone for one in value)))
                if hit:
                    out.append({"cardKind": card_kind, "cardId": card.get("id"), "fieldId": field.get("id"),
                                "timePointId": None if at == INITIAL_VALUE_KEY else at, "value": _copy_value(value)})
    return out


# ---------------------------------------------------------------------------
# 写：八类删除（墓碑）
# ---------------------------------------------------------------------------

def _still_there(conn: sqlite3.Connection, table: str, entity_id: str) -> None:
    if conn.execute(f"SELECT 1 FROM {table} WHERE id=?", (entity_id,)).fetchone() is None:
        raise _changed(table)


def _check_rule(conn: sqlite3.Connection, rule_id: str, work: Mapping[str, Any]) -> None:
    _still_there(conn, "writing_rule", rule_id)


def _check_material(conn: sqlite3.Connection, material_id: str, work: Mapping[str, Any]) -> None:
    _still_there(conn, "material", material_id)


def _check_note(conn: sqlite3.Connection, note_id: str, work: Mapping[str, Any]) -> None:
    """删笔记：判定比的就是正文（`base.body` 对现在那一份），写的那一刻正文还得是判定读的那一份——作者那一笔刚存上就删，删掉的是作者没看过的那一版。"""
    row = conn.execute("SELECT body FROM note WHERE id=?", (note_id,)).fetchone()
    judged = _find(work.get("notes"), note_id)
    if row is None or judged is None or row[0] != judged.get("body"):
        raise _changed("body")


def _check_note_folder(conn: sqlite3.Connection, folder_id: str, work: Mapping[str, Any]) -> None:
    """只删空文件夹：领域函数连里面的一起删（外键 CASCADE），这一刻里面有东西就不删。"""
    _still_there(conn, "note_folder", folder_id)
    held = conn.execute("SELECT 1 FROM note WHERE folder_id=? UNION ALL SELECT 1 FROM note_folder WHERE parent_id=? LIMIT 1",
                        (folder_id, folder_id)).fetchone()
    if held is not None:
        raise _changed("folders")


def _check_story_line(conn: sqlite3.Connection, line_id: str, work: Mapping[str, Any]) -> None:
    """只删空线：领域函数连线下的节点、对应正文一起删，这一刻挂上了节点就不删。"""
    _still_there(conn, "story_line", line_id)
    if conn.execute("SELECT 1 FROM plan_node WHERE line_id=? LIMIT 1", (line_id,)).fetchone() is not None:
        raise _changed("nodes")


def _check_category(conn: sqlite3.Connection, category_id: str, work: Mapping[str, Any]) -> None:
    """只删没有卡在用的分类：领域函数把用它的卡清成未分类，这一刻有卡用它就不删。"""
    from .card_categories import _kind

    row = conn.execute("SELECT kind, name FROM card_category WHERE id=?", (category_id,)).fetchone()
    if row is None:
        raise _changed("card_category")
    if conn.execute(f"SELECT 1 FROM {_kind(str(row[0]))} WHERE type=? LIMIT 1", (str(row[1]),)).fetchone() is not None:
        raise _changed("cards")


def _check_volume(conn: sqlite3.Connection, volume_id: str, work: Mapping[str, Any]) -> None:
    """只删空卷（领域函数自己也拒有章的卷，那一种是 422；这里先核，回「按下之后又被改过了」）。"""
    _still_there(conn, "volume", volume_id)
    if conn.execute("SELECT 1 FROM chapter WHERE volume_id=? LIMIT 1", (volume_id,)).fetchone() is not None:
        raise _changed("chapters")


def _check_time_folder(conn: sqlite3.Connection, folder_id: str, work: Mapping[str, Any]) -> None:
    """解散分组：还是分组、里面**至少还有一个**（同今天的记录要求：提议那一刻后端就拒空分组；作者后来掏空了，解散了没有东西接出来）。"""
    row = conn.execute("SELECT kind FROM time_node WHERE id=?", (folder_id,)).fetchone()
    if row is None or row[0] != "folder":
        raise _changed("time_node")
    if conn.execute("SELECT 1 FROM time_node WHERE parent_id=? LIMIT 1", (folder_id,)).fetchone() is None:
        raise _changed("children")


def _delete_rule(conn: sqlite3.Connection, rule_id: str) -> dict[str, Any] | None:
    from .writing_rules import _delete_writing_rule_conn

    return _delete_writing_rule_conn(conn, rule_id, tombstone=True)[1]


def _delete_material(conn: sqlite3.Connection, material_id: str) -> dict[str, Any] | None:
    from .materials import _delete_material_conn

    return _delete_material_conn(conn, material_id, tombstone=True)[1]


def _delete_note(conn: sqlite3.Connection, note_id: str) -> dict[str, Any] | None:
    from .notes import _delete_note_conn

    return _delete_note_conn(conn, note_id, tombstone=True)


def _delete_note_folder(conn: sqlite3.Connection, folder_id: str) -> dict[str, Any] | None:
    from .notes import _delete_note_folder_conn

    return _delete_note_folder_conn(conn, folder_id, tombstone=True)


def _delete_story_line(conn: sqlite3.Connection, line_id: str) -> dict[str, Any] | None:
    from .plan import _delete_story_line_conn

    return _delete_story_line_conn(conn, line_id, tombstone=True)[1]


def _delete_category(conn: sqlite3.Connection, category_id: str) -> dict[str, Any] | None:
    from .card_categories import _delete_category_conn

    return _delete_category_conn(conn, category_id, tombstone=True)[1]


def _delete_volume(conn: sqlite3.Connection, volume_id: str) -> dict[str, Any] | None:
    from .manuscript import _delete_volume_conn

    return _delete_volume_conn(conn, volume_id, tombstone=True)


def _dissolve_time_folder(conn: sqlite3.Connection, folder_id: str) -> dict[str, Any] | None:
    from .timeline import _dissolve_folder_conn

    return _dissolve_folder_conn(conn, folder_id, tombstone=True)


def _removing(tomb_kind: str, key: str, check: Callable[[sqlite3.Connection, str, Mapping[str, Any]], None],
              delete: Callable[[sqlite3.Connection, str], dict[str, Any] | None]) -> Write:
    """八类删除的写法：一个写事务里先核（`check`，对不上 `BaseChanged`）、再删（领域函数的事务内层，带墓碑），提交以后把墓碑存进协作库（两个文件，
    同领域函数自己那一套 `tombstone_more.attach`）。交回墓碑 id。"""
    def write(package: str, apply: Mapping[str, Any], work: Mapping[str, Any], confirmed: Confirmed) -> Receipt:
        from .plan import _write_package

        target_id = str(apply[key])
        with _write_package(package) as conn:
            check(conn, target_id, work)
            payload = delete(conn, target_id)
            _bump(conn)
        attached = tombstone_more.attach(package, {}, tomb_kind, target_id, payload)
        return {"createdId": None, "tombstoneId": attached.get("tombstoneId")}
    return write


# ---------------------------------------------------------------------------
# 写：两类设置
# ---------------------------------------------------------------------------

def _write_story_line_settings(package: str, apply: Mapping[str, Any], work: Mapping[str, Any], confirmed: Confirmed) -> Receipt:
    """改故事线的作用描述 / 节点模板，一个写事务：描述带判定读的那一份当底稿（BASECHECK），模板在事务里比判定读的那一份；照这一刻全书节点上的值算清掉
    哪些（`_node_values_dropped`），会清值而作者没认 → `NeedsConfirm`、一个字不写。"""
    from .plan import _node_values, _update_story_line_conn, _write_package

    line_id = str(apply["id"])
    judged = _find(work.get("lines"), line_id)
    if judged is None:
        raise KeyError(line_id)
    data: dict[str, Any] = {}
    base: dict[str, Any] | None = None
    if "description" in apply:
        data["description"] = str(apply["description"])
        base = {"description": str(judged.get("description") or "")}
    dropped: dict[str, dict[str, Any]] = {}
    with _write_package(package) as conn:
        row = conn.execute("SELECT fields FROM story_line WHERE id=?", (line_id,)).fetchone()
        if row is None:
            raise _changed("story_line")
        if "fields" in apply:
            old = field_templates.loads(row[0])
            if not _same_template(old, _rows(judged.get("fields"))):
                raise _changed("fields")
            new = [dict(field) for field in apply["fields"]]
            dropped = _node_values_dropped(_node_values(conn), old, new)
            if dropped and not confirmed.drop_values:
                raise NeedsConfirm()
            data["fields"] = new
            data["dropValues"] = bool(dropped)
        try:
            _update_story_line_conn(conn, line_id, data, base)
        except field_templates.FieldValuesWouldDropError as exc:
            raise NeedsConfirm() from exc
        _bump(conn)
    return {"createdId": None, "tombstoneId": None, "droppedValues": dropped}


def _write_card_category_settings(package: str, apply: Mapping[str, Any], work: Mapping[str, Any], confirmed: Confirmed) -> Receipt:
    """改分类的描述 / 正文模板 / 字段表（一条只改一样），一个写事务：描述、正文模板带判定读的那一份当底稿（BASECHECK），字段表在事务里比判定读的那一份；照
    这一刻这一类全部卡上各时间点的值算清掉哪些（`_card_values_dropped`），会清值而作者没认 → `NeedsConfirm`、一个字不写。"""
    from .card_categories import _kind, _update_category_conn
    from .cards import _load_cards
    from .plan import _write_package

    category_id = str(apply["id"])
    judged = _find(work.get("cardCategories"), category_id)
    if judged is None:
        raise KeyError(category_id)
    dropped: list[dict[str, Any]] = []
    with _write_package(package) as conn:
        row = conn.execute("SELECT kind, fields FROM card_category WHERE id=?", (category_id,)).fetchone()
        if row is None:
            raise _changed("card_category")
        base: dict[str, Any] | None = None
        if "fields" in apply:
            old = field_templates.loads(row[1])
            if not _same_template(old, _rows(judged.get("fields"))):
                raise _changed("fields")
            kind = _kind(str(row[0]))
            new = [dict(field) for field in apply["fields"]]
            dropped = _card_values_dropped(_rows(_load_cards(conn)["concepts" if kind == "concept" else "relations"]), kind, old, new)
            if dropped and not confirmed.drop_values:
                raise NeedsConfirm()
            changes: dict[str, Any] = {"fields": new, "dropValues": bool(dropped)}
        else:
            key = "description" if "description" in apply else "template"
            changes = {key: str(apply[key])}
            base = {key: judged.get(key)}
        try:
            _update_category_conn(conn, category_id, changes, base)
        except field_templates.FieldValuesWouldDropError as exc:
            raise NeedsConfirm() from exc
        _bump(conn)
    return {"createdId": None, "tombstoneId": None, "droppedValues": dropped}


WRITES: dict[str, Write] = {
    "writing.rule.remove": _removing("writingRuleRemove", "ruleId", _check_rule, _delete_rule),
    "material.remove": _removing("materialRemove", "materialId", _check_material, _delete_material),
    "note.remove": _removing("noteRemove", "noteId", _check_note, _delete_note),
    "note.folder.remove": _removing("noteFolderRemove", "folderId", _check_note_folder, _delete_note_folder),
    "story_line.remove": _removing("storyLineRemove", "id", _check_story_line, _delete_story_line),
    "card_category.remove": _removing("cardCategoryRemove", "id", _check_category, _delete_category),
    # 删卷带墓碑记成 `volumeDissolve`（`manuscript.delete_volume`）：空卷那一种拿回来就是把卷照原位建回（`tombstone_more` 那一支）。
    "volume.remove": _removing("volumeDissolve", "volumeId", _check_volume, _delete_volume),
    "time.folder.dissolve": _removing("timeFolderDissolve", "folderId", _check_time_folder, _dissolve_time_folder),
    "story_line.settings": _write_story_line_settings,
    "card_category.settings": _write_card_category_settings,
}


# ---------------------------------------------------------------------------
# 记录
# ---------------------------------------------------------------------------

REMOVED_TARGET_KEYS: dict[str, str] = {
    "writingRuleRemove": "ruleId", "materialRemove": "materialId", "noteRemove": "noteId", "noteFolderRemove": "folderId",
    "storyLineRemove": "id", "cardCategoryRemove": "id", "volumeRemove": "volumeId", "timeFolderDissolve": "folderId",
}
"""八类删除：`apply.to`（= 记录的类名，照旧）→ 删的那一样在 `apply` 里哪一格。"""


def _removed(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
             receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    """八类删除的记录：同第 1 批那七类（`adopt_record._removed`），墓碑 id 没拿到就记不下来。"""
    tombstone_id = receipt.get("tombstoneId")
    if tombstone_id is None:
        return None
    kind = str(apply["to"])
    return {"kind": kind, "targetId": apply[REMOVED_TARGET_KEYS[kind]], "tombstoneId": tombstone_id}


def _story_line_settings_recorded(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                                  receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    """前端 `applicationOf` 的 `storyLineSettings` 那一支：`before` 是判定读的那一份线上的那一样，`after` 原样是 payload；`droppedValues` 是写事务里算的那一份
    （Receipt），没有（合同那一段只给前端那种回包）照判定读的那一份全书节点现算——同一个算法（`_node_values_dropped`）。"""
    line = _find(before.get("lines"), apply.get("id"))
    if line is None:
        return None
    was: dict[str, Any] = {}
    will: dict[str, Any] = {}
    if "description" in apply:
        was["description"] = str(line.get("description") or "")
        will["description"] = apply["description"]
    if "fields" in apply:
        was["fields"] = [_copy_field(field) for field in _rows(line.get("fields"))]
        will["fields"] = [_copy_field(field) for field in _rows(apply["fields"])]
    if "droppedValues" in receipt:
        dropped: Any = receipt["droppedValues"]
    elif "fields" in apply:
        holders = ((str(node.get("id")), node.get("fieldValues") or {}) for node in _rows(before.get("nodes")))
        dropped = _node_values_dropped(holders, _rows(line.get("fields")), _rows(apply["fields"]))
    else:
        dropped = {}
    return {"kind": "storyLineSettings", "lineId": apply["id"], "before": was, "after": will, "droppedValues": dropped}


def _card_category_settings_recorded(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                                     receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    """前端 `applicationOf` 的 `cardCategorySettings` 那一支（同上）：`droppedValues` 是写事务里算的那一份，没有照判定读的那一份这一类全部卡现算。"""
    category = _find(before.get("cardCategories"), apply.get("id"))
    if category is None:
        return None
    was: dict[str, Any] = {}
    will: dict[str, Any] = {}
    for key in ("description", "template"):
        if key in apply:
            was[key] = category.get(key)
            will[key] = apply[key]
    if "fields" in apply:
        was["fields"] = [_copy_field(field) for field in _rows(category.get("fields"))]
        will["fields"] = [_copy_field(field) for field in _rows(apply["fields"])]
    if "droppedValues" in receipt:
        dropped: Any = receipt["droppedValues"]
    elif "fields" in apply:
        dropped = _card_values_dropped(_cards_of_kind(before, category.get("kind")), str(category.get("kind")),
                                       _rows(category.get("fields")), _rows(apply["fields"]))
    else:
        dropped = []
    return {"kind": "cardCategorySettings", "categoryId": apply["id"], "before": was, "after": will, "droppedValues": dropped}


RECORDERS: dict[str, Callable[[Mapping[str, Any], Mapping[str, Any], Mapping[str, Any], Mapping[str, Any]], dict[str, Any] | None]] = {
    **{kind: _removed for kind in REMOVED_TARGET_KEYS},
    "storyLineSettings": _story_line_settings_recorded,
    "cardCategorySettings": _card_category_settings_recorded,
}


# ---------------------------------------------------------------------------
# 撤回：判（同前端 `assessUndo` 那几支；墓碑形状照 `tombstone.validate`）
# ---------------------------------------------------------------------------

UNDO_KINDS: dict[str, str] = {
    "writingRuleRemove": "writing.rule.remove", "materialRemove": "material.remove", "noteRemove": "note.remove",
    "noteFolderRemove": "note.folder.remove", "storyLineRemove": "story_line.remove", "cardCategoryRemove": "card_category.remove",
    "volumeRemove": "volume.remove", "timeFolderDissolve": "time.folder.dissolve",
    "storyLineSettings": "story_line.settings", "cardCategorySettings": "card_category.settings",
}

TOMBSTONE_KINDS: dict[str, str] = {**{kind: kind for kind in REMOVED_TARGET_KEYS}, "volumeRemove": "volumeDissolve"}
"""记录类 → 墓碑的种类（同 `change_set.REMOVAL_TOMBSTONE_KINDS`）：删卷带墓碑记成 `volumeDissolve`。"""

NOTE_FOLDER_GONE = "原来那个文件夹已经不在了，放不回去"
TIME_FOLDER_REGROUP_MOVED = "原来分组里那几个后来挪过了，放不回原来的分组，所以不能撤回"
_CATEGORY_KIND_WORD = {"concept": "概念分类", "relation": "关系分类"}
_LINE_DESCRIPTION_LABEL, _LINE_TEMPLATE_LABEL = "作用描述", "节点模板"
_CATEGORY_LABELS = {"description": "描述", "template": "正文模板", "fields": "字段"}
"""撤回撤不回时那几句（同前端 `NOTE_FOLDER_GONE` / `TIME_FOLDER_REGROUP_MOVED` / `CATEGORY_UNDO_NAME_TAKEN` / `LINE_SETTINGS_TOUCHED` 那几样的叫法）。"""


def _modified(plain: str | None = None, reasons: list[str] | None = None) -> dict[str, Any]:
    return {"outcome": "modified", "apply": None, "reasons": reasons or [], "plain": plain}


def _revertible(apply: dict[str, Any]) -> dict[str, Any]:
    return {"outcome": "revertible", "apply": apply, "reasons": [], "plain": None}


def _named(names: list[str]) -> str:
    return "、".join(f"「{name}」" for name in names)


def _by_position(rows: Any) -> list[Mapping[str, Any]]:
    """前端 `byPosition`：按 `position`、同位置按 id。"""
    return sorted(_rows(rows), key=lambda row: (int(row.get("position") or 0), str(row.get("id") or "")))


def _category_group(work: Mapping[str, Any], card_kind: Any) -> list[Mapping[str, Any]]:
    """前端 `categoryGroup`：一类分类按清单的先后（`position`，同位置保持原来的先后）。"""
    return sorted((one for one in _rows(work.get("cardCategories")) if one.get("kind") == card_kind), key=lambda one: int(one.get("position") or 0))


def _assess_tombstone(item: Mapping[str, Any], application: Mapping[str, Any], conn: sqlite3.Connection,
                      tombstone: Mapping[str, Any] | None) -> dict[str, Any]:
    """墓碑形状（第 5 批起后端记的那一种）：同第 1 批那七类（`adopt_undo.assess`），墓碑对得上、`tombstone.validate` 照这一本书核得过才撤；真撤那一下
    （`restore_tombstone`）在自己的事务里再核一遍。"""
    from . import tombstone as tombstone_module

    kind = TOMBSTONE_KINDS[str(application["kind"])]
    if tombstone is None or tombstone.get("kind") != kind or tombstone.get("targetId") != application.get("targetId"):
        return _modified()
    reasons = tombstone_module.validate(conn, kind, dict(tombstone["payload"]))
    if reasons:
        return _modified(reasons=reasons)
    return _revertible({"to": "restoreRemoved", "itemId": item["id"]})


def _assess_rebuild(application: Mapping[str, Any], now: Mapping[str, Any]) -> dict[str, Any]:
    """照记录重建的老形状（前端老路记的）：同前端 `assessUndo` 那几支——id 还空着、那一格还插得进去才撤，照记录原样建回来。"""
    kind = str(application["kind"])
    if kind == "writingRuleRemove":
        if _find(now.get("writingRules"), application["ruleId"]) is not None:
            return _modified()
        return _revertible({
            "to": "writingRuleRestore", "ruleId": application["ruleId"], "text": application["text"], "enabled": application["enabled"],
            "createdAt": application["createdAt"], "updatedAt": application["updatedAt"],
            "sourceChangeItemId": application["sourceChangeItemId"], "scope": list(application.get("scope") or []),
        })
    if kind == "materialRemove":
        if _find(now.get("materials"), application["materialId"]) is not None or application["position"] > len(_rows(now.get("materials"))):
            return _modified()
        return _revertible({"to": "materialRestore", "materialId": application["materialId"], "position": application["position"],
                            "title": application["title"], "body": application["body"], "useWhen": application["useWhen"]})
    if kind == "noteRemove":
        if _find(now.get("notes"), application["noteId"]) is not None:
            return _modified()
        folder_id = application["folderId"]
        if folder_id is not None and _find(now.get("noteFolders"), folder_id) is None:
            return _modified(NOTE_FOLDER_GONE)
        return _revertible({"to": "noteRestore", "noteId": application["noteId"], "body": application["body"], "folderId": folder_id,
                            "createdAt": application["createdAt"], "updatedAt": application["updatedAt"]})
    if kind == "noteFolderRemove":
        if _find(now.get("noteFolders"), application["folderId"]) is not None:
            return _modified()
        parent_id = application["parentId"]
        if parent_id is not None and _find(now.get("noteFolders"), parent_id) is None:
            return _modified(NOTE_FOLDER_GONE)
        return _revertible({"to": "noteFolderAdd", "folderId": application["folderId"], "title": application["title"], "parentId": parent_id})
    if kind == "storyLineRemove":
        if _find(now.get("lines"), application["lineId"]) is not None or application["position"] > len(_rows(now.get("lines"))):
            return _modified()
        apply: dict[str, Any] = {"to": "storyLineRestore", "id": application["lineId"], "position": application["position"],
                                 "title": application["title"], "color": application["color"]}
        # 新形状连作用描述、节点模板一起建回来（C2 B 步）；老形状没有这两格就不带。
        if "description" in application:
            apply["description"] = application["description"]
        if "fields" in application:
            apply["fields"] = [_copy_field(field) for field in _rows(application["fields"])]
        return _revertible(apply)
    if kind == "cardCategoryRemove":
        if _find(now.get("cardCategories"), application["categoryId"]) is not None:
            return _modified()
        group = _category_group(now, application["cardKind"])
        if any(one.get("name") == application["name"] for one in group):
            word = _CATEGORY_KIND_WORD.get(str(application["cardKind"]), "分类")
            return _modified(f"{word}里现在已经有叫「{application['name']}」的了，同一类里分类名不能重，所以不能撤回")
        if application["position"] > len(group):
            return _modified()
        return _revertible({"to": "cardCategoryRestore", "id": application["categoryId"], "cardKind": application["cardKind"],
                            "position": application["position"], "name": application["name"], "description": application["description"],
                            "template": application["template"], "fields": [_copy_field(field) for field in _rows(application["fields"])]})
    if kind == "volumeRemove":
        if _find(now.get("volumes"), application["volumeId"]) is not None or application["position"] > len(_rows(now.get("volumes"))):
            return _modified()
        return _revertible({"to": "volumeRestore", "volumeId": application["volumeId"], "position": application["position"],
                            "title": application["title"], "outline": application["outline"]})
    if kind == "timeFolderDissolve":
        if _find(now.get("timeNodes"), application["folderId"]) is not None:
            return _modified()
        layer = [str(one.get("id")) for one in _by_position([row for row in _rows(now.get("timeNodes")) if row.get("parentId") == application["parentId"]])]
        position, children = int(application["position"]), list(application["childIds"])
        if layer[position:position + len(children)] != children:
            return _modified(TIME_FOLDER_REGROUP_MOVED)
        return _revertible({"to": "timeFolderRegroup", "folderId": application["folderId"], "parentId": application["parentId"],
                            "position": position, "title": application["title"], "description": application["description"],
                            "childIds": children})
    return _modified()


def _touched(what: list[str]) -> str:
    """前端 `LINE_SETTINGS_TOUCHED`：记录写下的那一样采纳之后又改过。"""
    return f"{'、'.join(what)}采纳之后又改过，所以不能撤回"


def _assess_line_settings(application: Mapping[str, Any], now: Mapping[str, Any]) -> dict[str, Any]:
    """前端 `undoLineSettings`：线在、记录写下的那一样现在还是 `after`，模板从 `after` 换回 `before` 不清掉节点上现在的值，才撤；写回 `before`，再把
    `droppedValues` 里那一格还是采纳留下的样子的写回去。~~只写还在这条线上的节点~~：CONTROL 11-27 定 ③，挂到别的线上的节点被清掉的那几格也写回（撤回就是
    放回采纳拿走的东西；库里本来就允许节点身上留着不属于它现在那条线的值，删线、挪节点都会留下），作者后来填过的那一格不动。前端那一份还跳过别的线上的
    节点（`node.lineId !== line.id`），合同里不放那一种（见生成脚本第 5 批那一段）。"""
    line = _find(now.get("lines"), application["lineId"])
    if line is None:
        return _modified()
    before, after = application["before"], application["after"]
    touched = ([_LINE_DESCRIPTION_LABEL] if "description" in after and str(line.get("description") or "") != after["description"] else []) + (
        [_LINE_TEMPLATE_LABEL] if "fields" in after and not _same_template(_rows(line.get("fields")), after["fields"]) else [])
    if touched:
        return _modified(_touched(touched))
    restore: dict[str, dict[str, Any]] = {}
    if "fields" in after and "fields" in before:
        back, forward = _rows(before["fields"]), _rows(after["fields"])
        losing = _node_values_dropped(((str(node.get("id")), node.get("fieldValues") or {}) for node in _rows(now.get("nodes"))), forward, back)
        lost = {field_id for cells in losing.values() for field_id in cells}
        if lost:
            names = [str(field.get("name")) for field in forward if field.get("id") in lost]
            return _modified(f"撤回会去掉{_named(names)}这几格，可节点上现在填着值，撤回会把这些值一起清掉，所以不能撤回")
        for node_id, cells in application["droppedValues"].items():
            node = _find(now.get("nodes"), node_id)
            if node is None:
                continue
            held = node.get("fieldValues") or {}
            write: dict[str, Any] = {}
            for field_id, original in cells.items():
                field = next((one for one in back if one.get("id") == field_id), None)
                if field is None or not _value_ok(field, original):
                    continue
                # 采纳留下的那一格长什么样：照同一条规矩（`field_templates.dropped`）把原来的值从 `before` 换到 `after`；删掉的字段 / 单选删掉的选项那一格没有了。
                left = field_templates.dropped(back, forward, {field_id: original}).get(field_id)
                if not _same_value(held.get(field_id), left):
                    continue
                write[field_id] = _copy_value(original)
            if write:
                restore[str(node_id)] = write
    apply: dict[str, Any] = {"to": "storyLineSettingsRestore", "id": line.get("id")}
    if "description" in before:
        apply["description"] = before["description"]
    if "fields" in before:
        apply["fields"] = [_copy_field(field) for field in _rows(before["fields"])]
    apply["restore"] = restore
    return _revertible(apply)


_MISSING = object()
"""那一格没有那一行（不是「有一行、值是空」）：卡上时间点那一行写空 = 从这一刻起清掉，没有那一行 = 接着用前面的值，两种不一样。"""


def _left_card_cell(field_id: str, at: str, value: Any, back: list[Mapping[str, Any]], forward: list[Mapping[str, Any]]) -> Any:
    """采纳把这一格（原来是 `value`）换成了什么样（前端 `droppedFieldValues` 那一条规矩，同 `card_categories._drop_values`）：删掉的字段那一行没了；删掉的选项，
    那一格因此空了的——最初那一份那一行没了、某个时间点那一行写成空值（单选 `None`、多选 `[]`）。没了回 `_MISSING`。"""
    after = next((one for one in forward if one.get("id") == field_id), None)
    if after is None:
        return _MISSING
    field = next((one for one in back if one.get("id") == field_id), None)
    gone = {str(option.get("id")) for option in _rows((field or {}).get("options"))
            if not any(other.get("id") == option.get("id") for other in _rows(after.get("options")))}
    if not gone:
        return value
    if isinstance(value, str) and value in gone:
        return _MISSING if at == INITIAL_VALUE_KEY else None
    if isinstance(value, list) and any(one in gone for one in value):
        kept = [one for one in value if one not in gone]
        if kept:
            return kept
        return _MISSING if at == INITIAL_VALUE_KEY else []
    return value


def _assess_category_settings(application: Mapping[str, Any], now: Mapping[str, Any]) -> dict[str, Any]:
    """前端 `undoCategorySettings`（同 `_assess_line_settings` 那一套）：分类在、记录写下的那一样现在还是 `after`，字段表换回 `before` 不清掉卡上现在的值，才撤；
    写回 `before`，再按「卡 + 哪一刻」一组把 `droppedValues` 里那一格还是采纳留下的样子的写回去。~~只写还在这个分类里的卡~~：CONTROL 11-27 定 ③，换到别的分类的
    卡上被清掉的那几格也写回（不经卡值路由按卡现在的分类校验），作者后来填过的那一格不动。"""
    category = _find(now.get("cardCategories"), application["categoryId"])
    if category is None:
        return _modified()
    before, after = application["before"], application["after"]
    touched = [_CATEGORY_LABELS[key] for key in ("description", "template") if key in after and category.get(key) != after[key]]
    if "fields" in after and not _same_template(_rows(category.get("fields")), after["fields"]):
        touched.append(_CATEGORY_LABELS["fields"])
    if touched:
        return _modified(_touched(touched))
    restore: list[dict[str, Any]] = []
    if "fields" in after and "fields" in before:
        back, forward = _rows(before["fields"]), _rows(after["fields"])
        kind = category.get("kind")
        cards = _cards_of_kind(now, kind)
        losing = _card_values_dropped(cards, str(kind), forward, back)
        if losing:
            lost = {one["fieldId"] for one in losing}
            names = [str(field.get("name")) for field in forward if field.get("id") in lost]
            return _modified(f"撤回会去掉{_named(names)}这几格，可卡上现在填着值，撤回会把这些值一起清掉，所以不能撤回")
        groups: dict[str, dict[str, Any]] = {}
        for drop in _rows(application["droppedValues"]):
            card = _find(cards, drop.get("cardId")) if drop.get("cardKind") == kind else None
            if card is None:
                continue
            field_id, value = str(drop.get("fieldId")), drop.get("value")
            field = next((one for one in back if one.get("id") == field_id), None)
            if field is None or not _value_ok(field, value):
                continue
            at = INITIAL_VALUE_KEY if drop.get("timePointId") is None else str(drop.get("timePointId"))
            left = _left_card_cell(field_id, at, value, back, forward)
            history_of = card.get("fieldValues")
            history = (history_of if isinstance(history_of, Mapping) else {}).get(field_id)
            rows = history if isinstance(history, Mapping) else {}
            current = rows.get(at, _MISSING)
            if left is _MISSING:
                if current is not _MISSING:
                    continue
            elif current is _MISSING or not _same_value(current, left):
                continue
            group = groups.setdefault(f"{drop.get('cardKind')}:{drop.get('cardId')}:{at}", {
                "cardKind": drop.get("cardKind"), "cardId": drop.get("cardId"), "timePointId": drop.get("timePointId"), "values": {},
            })
            group["values"][field_id] = _copy_value(value)
        restore = list(groups.values())
    apply: dict[str, Any] = {"to": "cardCategorySettingsRestore", "id": category.get("id")}
    for key in ("description", "template"):
        if key in before:
            apply[key] = before[key]
    if "fields" in before:
        apply["fields"] = [_copy_field(field) for field in _rows(before["fields"])]
    apply["restore"] = restore
    return _revertible(apply)


def assess_undo(
    item: Mapping[str, Any], application: Mapping[str, Any], conn: sqlite3.Connection, tombstone: Mapping[str, Any] | None, work: Mapping[str, Any],
) -> dict[str, Any]:
    """这一条已采纳的现在撤不撤得回（不写）。`application` 已经过 `change_set._validate_application`（墓碑形状、照记录重建的老形状、设置两类都认得）。"""
    kind = str(application["kind"])
    if "tombstoneId" in application:
        return _assess_tombstone(item, application, conn, tombstone)
    if kind == "storyLineSettings":
        return _assess_line_settings(application, work)
    if kind == "cardCategorySettings":
        return _assess_category_settings(application, work)
    return _assess_rebuild(application, work)


# ---------------------------------------------------------------------------
# 撤回：写（墓碑形状走 `adopt._execute_undo` 的 `restoreRemoved` 那一支；这里是老形状照记录重建、设置两类一个事务写回）
# ---------------------------------------------------------------------------

def _restore_writing_rule(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> None:
    from .writing_rules import create_writing_rule

    create_writing_rule(package, str(apply["text"]), rule_id=str(apply["ruleId"]), source_change_item_id=apply.get("sourceChangeItemId"),
                        enabled=bool(apply["enabled"]), created_at=str(apply["createdAt"]), updated_at=str(apply["updatedAt"]),
                        scope=[str(one) for one in apply.get("scope") or []])


def _restore_material(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> None:
    from .materials import create_material

    create_material(package, {"id": str(apply["materialId"]), "position": int(apply["position"]), "title": str(apply["title"]),
                              "body": str(apply["body"]), "useWhen": str(apply["useWhen"])})


def _restore_note(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> None:
    from .notes import create_note

    create_note(package, {"id": str(apply["noteId"]), "folderId": apply.get("folderId"), "body": str(apply["body"]),
                          "createdAt": apply.get("createdAt"), "updatedAt": apply.get("updatedAt")})


def _restore_note_folder(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> None:
    """撤回老形状的「删笔记文件夹」：建回一个空文件夹（判定保证删的时候是空的）。"""
    from .notes import create_note_folder

    create_note_folder(package, {"id": str(apply["folderId"]), "parentId": apply.get("parentId"), "title": str(apply["title"])})


def _restore_story_line(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> None:
    from .plan import create_story_line

    data: dict[str, Any] = {"id": str(apply["id"]), "position": int(apply["position"]), "title": str(apply["title"]), "color": str(apply["color"])}
    if "description" in apply:
        data["description"] = str(apply["description"])
    if "fields" in apply:
        data["fields"] = [dict(field) for field in apply["fields"]]
    create_story_line(package, data)


def _restore_volume(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> None:
    """撤回老形状的「删卷」：卷和卷纲一笔建回来（~~建卷 + 卷纲两笔~~，`create_volume` 收 outline）。"""
    from .manuscript import create_volume

    create_volume(package, {"id": str(apply["volumeId"]), "position": int(apply["position"]), "title": str(apply["title"]),
                            "outline": str(apply["outline"])})


def _restore_card_category(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> None:
    """撤回老形状的「删分类」：照原 id 建回来、一个事务插到第 `position` 格（`create_category` 的 `after_id`；~~建 + 整组排先后两笔~~，整组对不上
    不发也不报那一种跟着没了）。排在它前面的那一个照判撤回读的那一份这一类取（同前端 `categoryOrderWith`）。"""
    from .card_categories import create_category

    position = int(apply["position"])
    group = [one for one in _category_group(work, apply["cardKind"]) if one.get("id") != apply["id"]]
    after_id = None if position == 0 else str(group[position - 1].get("id"))
    create_category(package, str(apply["cardKind"]), str(apply["name"]), template=str(apply["template"]), description=str(apply["description"]),
                    fields=[dict(field) for field in apply["fields"]], category_id=str(apply["id"]), after_id=after_id)


def _regroup_time_folder(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> None:
    """撤回老形状的「解散分组」：`timeline.regroup_folder` 一个事务照原样放回，前提不成立（判撤回之后那几个又挪了）当「已经修改」。"""
    from .timeline import TimeNodeRegroupMismatch, regroup_folder

    try:
        regroup_folder(package, str(apply["folderId"]), parent_id=apply.get("parentId"), position=int(apply["position"]),
                       title=str(apply["title"]), description=str(apply["description"]), child_ids=[str(one) for one in apply["childIds"]])
    except TimeNodeRegroupMismatch as exc:
        raise _changed("timeNodes") from exc


def _restore_story_line_settings(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> None:
    """撤回「改故事线的设置」**一个事务**（~~模板、描述、每个节点各一笔，N+2 笔~~）：模板 / 描述写回 `before`（描述带判撤回读的那一份当底稿，模板在事务里比），
    再把 `restore` 里那几格写回节点（那一格这一刻还得是判撤回读的那一份，不然 `BaseChanged`）；直接写节点上存的那一份值，不经节点值路由按线的模板校验
    （CONTROL 11-27 定 ③：挂到别的线上的节点也写回）。"""
    from .plan import _dumps_values, _update_story_line_conn, _write_package

    line_id = str(apply["id"])
    judged = _find(work.get("lines"), line_id)
    if judged is None:
        raise KeyError(line_id)
    data: dict[str, Any] = {}
    base: dict[str, Any] | None = None
    if "description" in apply:
        data["description"] = str(apply["description"])
        base = {"description": str(judged.get("description") or "")}
    if "fields" in apply:
        data["fields"] = [dict(field) for field in apply["fields"]]
    with _write_package(package) as conn:
        row = conn.execute("SELECT fields FROM story_line WHERE id=?", (line_id,)).fetchone()
        if row is None:
            raise _changed("story_line")
        if "fields" in apply and not _same_template(field_templates.loads(row[0]), _rows(judged.get("fields"))):
            raise _changed("fields")
        if data:
            try:
                _update_story_line_conn(conn, line_id, data, base)
            except field_templates.FieldValuesWouldDropError as exc:
                # 判撤回之后作者在采纳加的那几格里填了值：换回去会清掉，不写。
                raise _changed("fields") from exc
        for node_id, cells in dict(apply["restore"]).items():
            stored = conn.execute("SELECT fields_json FROM plan_node WHERE id=?", (str(node_id),)).fetchone()
            if stored is None:
                raise _changed("nodes")
            held = field_templates.loads_values(stored[0])
            judged_node = _find(work.get("nodes"), node_id) or {}
            was = judged_node.get("fieldValues") or {}
            if any(not _same_value(held.get(field_id), was.get(field_id)) for field_id in cells):
                raise _changed("fieldValues")
            merged = {**held, **{str(field_id): _copy_value(value) for field_id, value in dict(cells).items()}}
            conn.execute("UPDATE plan_node SET fields_json=? WHERE id=?", (_dumps_values(merged), str(node_id)))
        _bump(conn)


def _restore_card_category_settings(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> None:
    """撤回「改分类的设置」**一个事务**（~~分类那一样、每组卡值各一笔，写不下时不报~~）：描述 / 正文模板 / 字段表写回 `before`（描述、模板带底稿，字段表在事务里比），
    再按「卡 + 哪一刻」把 `restore` 里那几格写回（那一格这一刻还得是判撤回读的那一份）；直接写卡上存的那一行，不按卡现在的分类校验（CONTROL 11-27 定 ③）。"""
    from .card_categories import _kind, _update_category_conn
    from .cards import _set_field_value
    from .plan import _write_package

    category_id = str(apply["id"])
    judged = _find(work.get("cardCategories"), category_id)
    if judged is None:
        raise KeyError(category_id)
    changes = {key: (str(apply[key]) if key != "fields" else [dict(field) for field in apply[key]])
               for key in ("description", "template", "fields") if key in apply}
    base = {key: judged.get(key) for key in ("description", "template") if key in apply} or None
    with _write_package(package) as conn:
        row = conn.execute("SELECT fields FROM card_category WHERE id=?", (category_id,)).fetchone()
        if row is None:
            raise _changed("card_category")
        if "fields" in apply and not _same_template(field_templates.loads(row[0]), _rows(judged.get("fields"))):
            raise _changed("fields")
        if changes:
            try:
                _update_category_conn(conn, category_id, changes, base)
            except field_templates.FieldValuesWouldDropError as exc:
                raise _changed("fields") from exc
        for group in _rows(apply["restore"]):
            kind = _kind(str(group.get("cardKind")))
            card_id = str(group.get("cardId"))
            if conn.execute(f"SELECT 1 FROM {kind} WHERE id=?", (card_id,)).fetchone() is None:
                raise _changed("cards")
            at = INITIAL_VALUE_KEY if group.get("timePointId") is None else str(group.get("timePointId"))
            judged_card = _find(work.get("concepts" if kind == "concept" else "relations"), card_id) or {}
            history_of = judged_card.get("fieldValues")
            histories: Mapping[str, Any] = history_of if isinstance(history_of, Mapping) else {}
            for field_id, value in dict(group.get("values") or {}).items():
                stored = conn.execute(
                    "SELECT value_json FROM card_field_value WHERE card_id=? AND card_kind=? AND field_id=? AND time_point_id=?",
                    (card_id, kind, str(field_id), at),
                ).fetchone()
                now = _MISSING if stored is None else json.loads(stored[0])
                rows = histories.get(str(field_id))
                was = rows[at] if isinstance(rows, Mapping) and at in rows else _MISSING
                if (now is _MISSING) != (was is _MISSING) or (now is not _MISSING and not _same_value(now, was)):
                    raise _changed("fieldValues")
                _set_field_value(conn, kind, card_id, str(field_id), at, _copy_value(value))
        _bump(conn)


UNDO_WRITES: dict[str, Callable[[str, Mapping[str, Any], Mapping[str, Any]], None]] = {
    "writingRuleRestore": _restore_writing_rule,
    "materialRestore": _restore_material,
    "noteRestore": _restore_note,
    "noteFolderAdd": _restore_note_folder,
    "storyLineRestore": _restore_story_line,
    "cardCategoryRestore": _restore_card_category,
    "volumeRestore": _restore_volume,
    "timeFolderRegroup": _regroup_time_folder,
    "storyLineSettingsRestore": _restore_story_line_settings,
    "cardCategorySettingsRestore": _restore_card_category_settings,
}
"""撤回 `apply.to` → 写法。墓碑形状的撤回（`restoreRemoved`）不在这里：`adopt._execute_undo` 那一支照 `_plan_undo` 读回的墓碑放回。~~`noteFolderRemove` /
`volumeRemove` 这几个名字~~是第 2 批撤回「新增」那几支的写法，不能占。"""


# ---------------------------------------------------------------------------
# 回给模型的那一句、「…已经不在了」前面那半句
# ---------------------------------------------------------------------------

TARGET_NOUNS: dict[str, str] = {
    "writing.rule.remove": "这条写作守则", "material.remove": "这份参考资料", "note.remove": "这条笔记", "note.folder.remove": "这个笔记文件夹",
    "story_line.remove": "这条故事线", "card_category.remove": "这个分类", "volume.remove": "这一卷", "time.folder.dissolve": "这个时间分组",
    "story_line.settings": "这条故事线或它节点模板里的那一格字段", "card_category.settings": "这个分类或它字段表里的那一格字段",
}

_REMOVED_WHAT: dict[str, str] = {
    "material.remove": "参考资料「{title}」", "note.remove": "笔记「{title}」", "note.folder.remove": "笔记文件夹「{title}」",
    "story_line.remove": "故事线「{title}」", "volume.remove": "卷「{title}」",
    # 这两类的名字本身已经带着叫法（`agent._proposal_target_name`：「写作守则「…」」「分类「…」」）。
    "writing.rule.remove": "{title}", "card_category.remove": "{title}",
}
_SETTINGS_WHAT: dict[str, str] = {"description": "作用描述", "fields": "节点模板"}
_CATEGORY_WHAT: dict[str, str] = {"description": "描述", "template": "正文模板", "fields": "字段表"}


def adopted_line(kind: str, title: str, item: Mapping[str, Any] | None, work: Mapping[str, Any] | None) -> str | None:
    """后端采纳成了回给模型的那一句（同 `agent._adopted_line` 那几句的说法：做了什么、能撤回）；不归这里的回 `None`。删除那几类另说一句历史里那一条删除
    拿得回（CONTROL 11-27 定 ①：AI 采纳的删除也留墓碑）。AI 那一路换模板会清值的写不下去（`needs_author`），能写成的就没清掉值，不说清值。"""
    if kind not in WRITES:
        return None
    payload = (item or {}).get("payload")
    payload = payload if isinstance(payload, Mapping) else {}
    if kind in _REMOVED_WHAT:
        return f"已采纳：删掉了{_REMOVED_WHAT[kind].format(title=title)}（能撤回）"
    if kind == "time.folder.dissolve":
        return f"已采纳：解散了时间分组「{title}」，里面的接到它原来的位置（能撤回）"
    if kind == "story_line.settings":
        what = "、".join(word for key, word in _SETTINGS_WHAT.items() if key in payload) or "设置"
        return f"已采纳：改了故事线「{title}」的{what}（能撤回）"
    what = next((word for key, word in _CATEGORY_WHAT.items() if key in payload), "设置")
    return f"已采纳：改了{title}的{what}（能撤回）"
