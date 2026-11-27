"""采纳搬到后端第 5 批（单子 order-adopt-b5）：挪动 11 类：chapter.move、beat.move、volume.move、time.point.move、plan.node.move、material.move、note.move、note.folder.move、story_line.move、card_category.move、beat.range。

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

**判定照前端一支不差**（`assessChapterMove` / `assessBeatMove` / `assessOwnerMove` 那四类 / `assessTimePointMove` / `assessPlanNodeMove` / `assessNoteMove` /
`assessNoteFolderMove` / `assessBeatRange`），连前端那几处「宽」也照搬（单子 order-adopt-b5「不改判定的语义」）：章、节拍、卷、线、分类、资料六类不比 base，
永远不会 `drifted`；挪时间点不查「挪进自己的子树」「排在它自己后面」、挪笔记文件夹不查套圈——那几种写那一层拒（422 / 404），回「写进作品那一步没成」。
改节拍范围「压没压到别的节拍」跳过它自己（前端 `overlapsBeats` 的 `skip`；~~`adopt_judge._overlaps_beats`~~ 不跳过自己，这里另写一个）。

**写**：一类一个写事务（`_writing`：先拿写锁再读、写成了 revision 往前走一格），里面三步：
1. 底稿：判定读过的那几样在这一刻库里还是不是判定看到的那样（`_ADOPT_FACTS`：那一条在不在、落点那几样在不在、比 base 的那几类它自己现在在哪 / 现范围）。
   作者的保存不走采纳锁，判定和写之间落了库、改了这几样，`BaseChanged`、一个字不写；
2. 整组先后照**这一刻**库里那一份现拼（领域模块里那几个收 `conn` 的内层：`manuscript.move_chapter_after` / `move_beat_after` / `move_volume_after`、
   `plan.move_story_line_after` / `move_plan_node_in`、`materials.move_material_after`、`card_categories.move_category_after`、
   `timeline.move_time_node_after`、`notes.move_note_in` / `move_note_folder_in`、`manuscript.set_beat_range_in`），拿掉它、插在 `after_id` 后面
   （CONTROL 11-27 定：在写事务里现拼，**不**先另开连接读兄弟再整组写——作者在读和写之间换了别的兄弟的先后，那一组成员没变、整组校验挡不住，会被整个盖掉、
   不报错）。作者同时排过的先后因此留着，挪的那一个照样落在 `after_id` 后面；第 3 批附带发现「一起采纳里后端先删了同卷一章、老路挪同卷章 422」也跟着没了；
3. 写之前、写之后那几张表照 `GET /work` 的形状各读一份（`_snapshot`，只读记录要的那几格）放进 Receipt（`workBefore` / `workAfter`）：采纳那一路
   `adopt_record.application_of(apply, work, {}, receipt)` 的 `after` 是空的，记录照这两份拼（`before` 也用写事务里那一份：作者刚排过的先后才是被挪的那一刻，
   挪资料那一类的绑定还要 `after == 挪(before)` 逐个对得上）；合同里的 `records` 不带这两份，照用例给的 `before` / `after` 拼（前端 `applicationOf` 同一个口径）。

挪时间点会让卡的在场区间颠倒：作者那一路带着确认过的那几张（`confirmed.inverted`），照这一刻的书会颠倒的没被全盖住抛 `NeedsConfirm`（作者 `stale`、
卡上再问；AI / 替身 `needs_author`），盖住了就当场对调，对调了哪几张进 Receipt 的 `swapped`、记进采纳记录。撤回照记录里的 `swapped` 自己认（CONTROL 11-27 定 ②，
同前端 `TimeMoveHost` 的 `sameCards`）：挪回去会颠倒的正好是那几张就对调回去，不一样（多了、少了、老记录没有这一格却会颠倒）没有人可问，`BaseChanged`
（「已经修改，无法撤回」）。

**撤回**：判法照前端 `assessUndo` 那几支（D56「严格没变」才撤），写回走同一个内层、同样在事务里现拼；底稿是判撤回那一刻读的那几组（`_UNDO_FACTS`），对不上
`BaseChanged`。
"""
from __future__ import annotations

import sqlite3
from collections.abc import Callable, Iterable, Iterator, Mapping
from contextlib import contextmanager
from typing import Any

from .adopt_confirm import Confirmed, NeedsConfirm
from .base_check import BaseChanged

Verdict = dict[str, Any]
Receipt = dict[str, Any]
View = Mapping[str, Any]
"""`GET /work` 形状的一份书（判定读的整本，或写事务里 `_snapshot` 读的那几张表）。"""


# ---------------------------------------------------------------------------
# 小帮手（同前端 `str` / `optStr` / `idOrNull` / `exists` / `previousOf`）
# ---------------------------------------------------------------------------

def _verdict(outcome: str, apply: dict[str, Any] | None = None) -> Verdict:
    return {"outcome": outcome, "apply": apply if outcome in {"ready", "drifted"} else None}


def _str(source: Mapping[str, Any], key: str) -> str | None:
    value = source.get(key)
    return value if isinstance(value, str) else None


def _opt_str(source: Mapping[str, Any], key: str) -> tuple[str | None] | None:
    """前端的 `optStr` / `idOrNull`：`null` 和字符串是一个值（装在一元组里），缺了或别的类型是 `None`（形状不对）。"""
    if key in source and source[key] is None:
        return (None,)
    value = source.get(key)
    return (value,) if isinstance(value, str) else None


def _exists(base: Mapping[str, Any]) -> bool:
    return base.get("exists") is True


def _rows(value: Any) -> list[Mapping[str, Any]]:
    return [row for row in value if isinstance(row, Mapping)] if isinstance(value, list) else []


def _find(rows: Any, item_id: Any) -> Mapping[str, Any] | None:
    return next((row for row in _rows(rows) if row.get("id") == item_id), None)


def _by_position(rows: Iterable[Mapping[str, Any]]) -> list[Mapping[str, Any]]:
    """同前端 `[...rows].sort((a, b) => a.position - b.position)`。同一组里位置撞了（库里有唯一约束、到不了，合同用例里也没有）再按 id，同后端
    `ORDER BY position, id`：判定读的那一份书和写事务里读的那一份数组先后不一定一样，只按位置排、撞了的时候两份排出来会不一样，平白算成底稿变了。"""
    return sorted(rows, key=lambda row: (row.get("position", 0), str(row.get("id", ""))))


def _ids(rows: Iterable[Mapping[str, Any]]) -> list[str]:
    return [str(row.get("id")) for row in rows]


def _previous_of(order: list[str], item_id: str) -> str | None:
    """前端 `previousOf` / `afterIdInGroup`：排在它前面的那一个，它排第一或不在这一串里是 `None`。"""
    index = order.index(item_id) if item_id in order else -1
    return None if index <= 0 else order[index - 1]


def _utf16_len(text: str) -> int:
    return len(text.encode("utf-16-le")) // 2


def _time_siblings(view: View, parent_id: str | None) -> list[str]:
    """前端 `timeSiblings`：同一个上级底下那一组，按位置。"""
    return _ids(_by_position(row for row in _rows(view.get("timeNodes")) if row.get("parentId") == parent_id))


def _time_after_id(view: View, node_id: str) -> str | None:
    """前端 `afterIdOf`。"""
    node = _find(view.get("timeNodes"), node_id)
    return None if node is None else _previous_of(_time_siblings(view, node.get("parentId")), node_id)


def _time_landing(parent_id: str | None, after_id: str | None, view: View) -> bool:
    """前端 `landingExists`：上级是分组（或最外层），`after` 真在那一层。"""
    if parent_id is not None:
        parent = _find(view.get("timeNodes"), parent_id)
        if parent is None or parent.get("kind") != "folder":
            return False
    if after_id is None:
        return True
    after = _find(view.get("timeNodes"), after_id)
    return after is not None and after.get("parentId") == parent_id


def _plan_siblings(view: View, line_id: Any, parent_id: Any) -> list[str]:
    """前端 `planSiblings`：同一条线、同一个上级那一组，按位置。"""
    return _ids(_by_position(
        row for row in _rows(view.get("nodes")) if row.get("lineId") == line_id and row.get("parentId") == parent_id
    ))


def _plan_after_id(view: View, node_id: str) -> str | None:
    """前端 `planAfterIdOf`。"""
    node = _find(view.get("nodes"), node_id)
    return None if node is None else _previous_of(_plan_siblings(view, node.get("lineId"), node.get("parentId")), node_id)


def _plan_landing(node_id: str, line_id: str, parent_id: str | None, after_id: str | None, view: View) -> bool:
    """前端 `planMoveLandingExists`：线在、上级在那条线上、不排在它自己后面、`after` 在那一组。"""
    if _find(view.get("lines"), line_id) is None:
        return False
    if parent_id is not None:
        parent = _find(view.get("nodes"), parent_id)
        if parent is None or parent.get("lineId") != line_id:
            return False
    if after_id is None:
        return True
    if after_id == node_id:
        return False
    after = _find(view.get("nodes"), after_id)
    return after is not None and after.get("lineId") == line_id and after.get("parentId") == parent_id


def _under_node(parent_id: str, node_id: str, view: View) -> bool:
    """前端 `underNode`：`parent_id` 是它自己、或者挂在它底下（往上一层层问；树坏成圈也转得出来）。"""
    seen: set[str] = set()
    at: Any = parent_id
    while isinstance(at, str):
        if at == node_id:
            return True
        if at in seen:
            return False
        seen.add(at)
        row = _find(view.get("nodes"), at)
        at = None if row is None else row.get("parentId")
    return False


def _chapter_siblings(view: View, volume_id: Any) -> list[str]:
    """前端 `chapterSiblings`：严格按 `volumeId` 分的那一组，按位置。"""
    return _ids(_by_position(row for row in _rows(view.get("chapters")) if row.get("volumeId") == volume_id))


def _beat_home(view: View, beat_id: Any) -> tuple[Mapping[str, Any], Mapping[str, Any]] | None:
    """这个节拍在哪一章（前端 `beatNow` 的 `chapterId`）：（章，节拍）；查不到是 `None`。"""
    for chapter in _rows(view.get("chapters")):
        beat = _find(chapter.get("beats"), beat_id)
        if beat is not None:
            return chapter, beat
    return None


def _beat_order(view: View, chapter_id: Any) -> list[str] | None:
    chapter = _find(view.get("chapters"), chapter_id)
    return None if chapter is None else _ids(_by_position(_rows(chapter.get("beats"))))


def _range_of(beat: Mapping[str, Any]) -> tuple[int | None, int | None]:
    rng = beat.get("range")
    return (rng.get("start"), rng.get("end")) if isinstance(rng, Mapping) else (None, None)


def _category_group(view: View, kind: Any) -> list[str]:
    """前端 `categoryGroup`：这一类的分类，按位置。"""
    return _ids(_by_position(row for row in _rows(view.get("cardCategories")) if row.get("kind") == kind))


def _order_of(view: View, key: str) -> list[str]:
    return _ids(_by_position(_rows(view.get(key))))


# ---------------------------------------------------------------------------
# 判定（前端 `assess*` 那十一支）
# ---------------------------------------------------------------------------

def judge_chapter_move(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`chapter.move`（前端 `assessChapterMove`）：**不比 base**，只判落不落得下——章不在、卷不在（非空时）、`afterId` 是它自己或不在目标卷那一组 → missing。"""
    payload = item["payload"]
    chapter_id = _str(payload, "chapterId")
    volume, after = _opt_str(payload, "volumeId"), _opt_str(payload, "afterId")
    if not chapter_id or volume is None or after is None:
        return _verdict("unrecognised")
    if not _chapter_lands(work, chapter_id, volume[0], after[0]):
        return _verdict("missing")
    return _verdict("ready", {"to": "chapterMove", "chapterId": chapter_id, "volumeId": volume[0], "afterId": after[0]})


def _chapter_lands(view: View, chapter_id: str, volume_id: str | None, after_id: str | None) -> bool:
    if _find(view.get("chapters"), chapter_id) is None:
        return False
    if volume_id is not None and _find(view.get("volumes"), volume_id) is None:
        return False
    if after_id is None:
        return True
    after = _find(view.get("chapters"), after_id)
    return after_id != chapter_id and after is not None and after.get("volumeId") == volume_id


def judge_beat_move(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`beat.move`（前端 `assessBeatMove`）：不比 base。章不在、节拍不在或不在这一章、`afterId` 是它自己或不在本章 → missing。"""
    payload = item["payload"]
    beat_id, chapter_id = _str(payload, "beatId"), _str(payload, "chapterId")
    after = _opt_str(payload, "afterId")
    if not beat_id or not chapter_id or after is None:
        return _verdict("unrecognised")
    if not _beat_lands(work, chapter_id, beat_id, after[0]):
        return _verdict("missing")
    return _verdict("ready", {"to": "beatMove", "beatId": beat_id, "chapterId": chapter_id, "afterId": after[0]})


def _beat_lands(view: View, chapter_id: str, beat_id: str, after_id: str | None) -> bool:
    if _find(view.get("chapters"), chapter_id) is None:
        return False
    home = _beat_home(view, beat_id)
    if home is None or home[0].get("id") != chapter_id:
        return False
    if after_id is None:
        return True
    landing = _beat_home(view, after_id)
    return after_id != beat_id and landing is not None and landing[0].get("id") == chapter_id


def _owner_move(
    item_id: str | None, after: tuple[str | None] | None, here: Callable[[str], bool], landed: Callable[[str], bool],
    apply: Callable[[str, str | None], dict[str, Any]],
) -> Verdict:
    """前端 `assessOwnerMove`（卷、线、分类、资料四类）：那一条不在、落点是它自己或不在 → missing；不比 base。"""
    if not item_id or after is None:
        return _verdict("unrecognised")
    if not here(item_id) or (after[0] is not None and (after[0] == item_id or not landed(after[0]))):
        return _verdict("missing")
    return _verdict("ready", apply(item_id, after[0]))


def judge_volume_move(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`volume.move`（前端 `assessVolumeMove`）。"""
    payload = item["payload"]
    exists = lambda one: _find(work.get("volumes"), one) is not None
    return _owner_move(_str(payload, "volumeId"), _opt_str(payload, "afterId"), exists, exists,
                       lambda one, after: {"to": "volumeMove", "volumeId": one, "afterId": after})


def judge_story_line_move(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`story_line.move`（前端 `assessStoryLineMove`）：线是 `target.id`，落点是 `payload.after_id`。"""
    exists = lambda one: _find(work.get("lines"), one) is not None
    return _owner_move(_str(item["target"], "id"), _opt_str(item["payload"], "after_id"), exists, exists,
                       lambda one, after: {"to": "storyLineMove", "id": one, "afterId": after})


def judge_card_category_move(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`card_category.move`（前端 `assessCardCategoryMove`）：落点要在**这一类**里。"""
    category_id = _str(item["target"], "id")
    now = None if category_id is None else _find(work.get("cardCategories"), category_id)
    group = [] if now is None else _category_group(work, now.get("kind"))
    return _owner_move(category_id, _opt_str(item["payload"], "after_id"), lambda one: now is not None, lambda one: one in group,
                       lambda one, after: {"to": "cardCategoryMove", "id": one, "afterId": after})


def judge_material_move(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`material.move`（前端 `assessMaterialMove`）。"""
    payload = item["payload"]
    exists = lambda one: _find(work.get("materials"), one) is not None
    return _owner_move(_str(payload, "materialId"), _opt_str(payload, "afterId"), exists, exists,
                       lambda one, after: {"to": "materialMove", "materialId": one, "afterId": after})


def judge_time_point_move(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`time.point.move`（前端 `assessTimePointMove`）：节点不在、`base.exists` 不是真、落点没了 → missing；现在的上级、前一个和 base 不一样 → drifted（照给采纳）。
    不查挪进自己的子树、排在它自己后面（写那一层拒）。"""
    target, payload, base = item["target"], item["payload"], item["base"]
    node_id = _str(target, "id")
    parent, after = _opt_str(payload, "parent_id"), _opt_str(payload, "after_id")
    if not node_id or parent is None or after is None:
        return _verdict("unrecognised")
    now = _find(work.get("timeNodes"), node_id)
    if not _exists(base) or now is None or not _time_landing(parent[0], after[0], work):
        return _verdict("missing")
    drifted = _str(base, "parent_id") != now.get("parentId") or _str(base, "after_id") != _time_after_id(work, node_id)
    return _verdict("drifted" if drifted else "ready", {"to": "timePointMove", "id": node_id, "parentId": parent[0], "afterId": after[0]})


def _plan_move_intent(payload: Mapping[str, Any]) -> tuple[str | None, str | None, str | None] | None:
    """前端 `planMoveIntent`：有 `line_id` 这个键就是新形状（三格都要给，线不许是空串），没有就是老形状（只有 `after_id`，线和上级取它现在那一组，
    回 `(None, None, after)` 里前两格不算数）。形状不对 `None`。"""
    if "line_id" not in payload:
        after = _opt_str(payload, "after_id")
        return None if after is None else (None, None, after[0])
    line_id = _str(payload, "line_id")
    parent, after = _opt_str(payload, "parent_id"), _opt_str(payload, "after_id")
    if not line_id or parent is None or after is None:
        return None
    return line_id, parent[0], after[0]


def judge_plan_node_move(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`plan.node.move`（前端 `assessPlanNodeMove`）：节点不在、落点没了 → missing；落点那个上级现在挂在它自己底下 → drifted、不给采纳；现在的线（base 里有
    才比）、上级、前一个和 base 不一样 → drifted（照给采纳）。"""
    target, payload, base = item["target"], item["payload"], item["base"]
    node_id = _str(target, "id")
    intent = _plan_move_intent(payload)
    if not node_id or intent is None:
        return _verdict("unrecognised")
    now = _find(work.get("nodes"), node_id)
    if not _exists(base) or now is None:
        return _verdict("missing")
    legacy = "line_id" not in payload
    line_id = str(now.get("lineId")) if legacy else str(intent[0])
    parent_id = now.get("parentId") if legacy else intent[1]
    after_id = intent[2]
    if not _plan_landing(node_id, line_id, parent_id, after_id, work):
        return _verdict("missing")
    drifted = (
        ("line_id" in base and _str(base, "line_id") != now.get("lineId"))
        or _str(base, "parent_id") != now.get("parentId")
        or _str(base, "after_id") != _plan_after_id(work, node_id)
    )
    if parent_id is not None and _under_node(parent_id, node_id, work):
        return _verdict("drifted")
    return _verdict("drifted" if drifted else "ready",
                    {"to": "planNodeMove", "id": node_id, "lineId": line_id, "parentId": parent_id, "afterId": after_id})


def _folder_there(view: View, folder_id: str | None) -> bool:
    return folder_id is None or _find(view.get("noteFolders"), folder_id) is not None


def judge_note_move(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`note.move`（前端 `assessNoteMove`）：笔记不在、目标文件夹不在 → missing（不看 `base.exists`）；它现在不在 base 记的那个文件夹 → drifted。"""
    payload, base = item["payload"], item["base"]
    note_id = _str(payload, "noteId")
    to = _opt_str(payload, "folderId")
    if not note_id or to is None:
        return _verdict("unrecognised")
    now = _find(work.get("notes"), note_id)
    if now is None or not _folder_there(work, to[0]):
        return _verdict("missing")
    was = _opt_str(base, "folderId")
    drifted = was is not None and was[0] != now.get("folderId")
    return _verdict("drifted" if drifted else "ready", {"to": "noteMove", "noteId": note_id, "folderId": to[0]})


def judge_note_folder_move(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`note.folder.move`（前端 `assessNoteFolderMove`）：不查套圈（写那一层拒）。"""
    payload, base = item["payload"], item["base"]
    folder_id = _str(payload, "folderId")
    to = _opt_str(payload, "parentId")
    if not folder_id or to is None:
        return _verdict("unrecognised")
    now = _find(work.get("noteFolders"), folder_id)
    if now is None or not _folder_there(work, to[0]):
        return _verdict("missing")
    was = _opt_str(base, "parentId")
    drifted = was is not None and was[0] != now.get("parentId")
    return _verdict("drifted" if drifted else "ready", {"to": "noteFolderMove", "folderId": folder_id, "parentId": to[0]})


def _range_cells(source: Mapping[str, Any]) -> tuple[int | None, int | None] | None:
    """前端 `rangeCells`：两头都 null，或者都是整数且 start < end；别的形状 `None`。"""
    start, end = source.get("rangeStart"), source.get("rangeEnd")
    if start is None and end is None:
        return None, None
    if type(start) is int and type(end) is int and start < end:
        return start, end
    return None


def _overlaps_others(chapter: Mapping[str, Any], beat_id: str, start: int, end: int) -> bool:
    """前端 `overlapsBeats(work, siblings, skip = 它自己, …)`：半开区间、首尾相接不算，还没定范围的压不到；**跳过它自己**（~~`adopt_judge._overlaps_beats`~~ 不跳）。"""
    for other in _rows(chapter.get("beats")):
        if other.get("id") == beat_id:
            continue
        o_start, o_end = _range_of(other)
        if type(o_start) is int and type(o_end) is int and start < o_end and o_start < end:
            return True
    return False


def _range_fits(text: Any, start: int, end: int) -> bool:
    return isinstance(text, str) and 0 <= start < end <= _utf16_len(text)


def judge_beat_range(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`beat.range`（前端 `assessBeatRange`）：节拍不在 → missing；现范围 ≠ base（两头都比）→ drifted「已经变过 · 范围」；新范围非空却落不进这一章现在的正文、
    或者压到本章别的节拍 → drifted「原文已变」。两种 drifted 都照给采纳。"""
    payload, base = item["payload"], item["base"]
    beat_id = _str(payload, "beatId")
    wanted, was = _range_cells(payload), _range_cells(base)
    if not beat_id or wanted is None or was is None:
        return _verdict("unrecognised")
    home = _beat_home(work, beat_id)
    if home is None:
        return _verdict("missing")
    chapter, beat = home
    start, end = wanted
    lands = start is None or end is None or (_range_fits(chapter.get("text"), start, end) and not _overlaps_others(chapter, beat_id, start, end))
    drifted = _range_of(beat) != was or not lands
    return _verdict("drifted" if drifted else "ready", {"to": "beatRange", "beatId": beat_id, "rangeStart": start, "rangeEnd": end})


JUDGES: dict[str, Callable[[Mapping[str, Any], Mapping[str, Any]], Verdict]] = {
    "chapter.move": judge_chapter_move,
    "beat.move": judge_beat_move,
    "volume.move": judge_volume_move,
    "time.point.move": judge_time_point_move,
    "plan.node.move": judge_plan_node_move,
    "material.move": judge_material_move,
    "note.move": judge_note_move,
    "note.folder.move": judge_note_folder_move,
    "story_line.move": judge_story_line_move,
    "card_category.move": judge_card_category_move,
    "beat.range": judge_beat_range,
}

_NEVER_DRIFTS = frozenset({"ready", "missing", "unrecognised"})
_DRIFTS = frozenset({"ready", "drifted", "missing", "unrecognised"})
OUTCOMES: dict[str, frozenset[str]] = {
    "chapter.move": _NEVER_DRIFTS, "beat.move": _NEVER_DRIFTS, "volume.move": _NEVER_DRIFTS, "story_line.move": _NEVER_DRIFTS,
    "card_category.move": _NEVER_DRIFTS, "material.move": _NEVER_DRIFTS,
    "time.point.move": _DRIFTS, "plan.node.move": _DRIFTS, "note.move": _DRIFTS, "note.folder.move": _DRIFTS, "beat.range": _DRIFTS,
}
"""六类挪动（章、节拍、卷、线、分类、资料）前端不比 base，永远不会 `drifted`（单子 order-adopt-b5：照搬，不改判定的语义）。"""


# ---------------------------------------------------------------------------
# 写：一个写事务里比底稿、现拼整组、挪，前后各读一份那几张表
# ---------------------------------------------------------------------------

@contextmanager
def _writing(package: str) -> Iterator[sqlite3.Connection]:
    """一笔采纳 / 撤回一个写事务（`plan._write_package`：先拿写锁再读，里面抛什么都整笔回滚）；写成了 revision 往前走一格。"""
    from .plan import _bump, _write_package

    with _write_package(package) as conn:
        yield conn
        _bump(conn)


def _snapshot(conn: sqlite3.Connection, keys: Iterable[str]) -> dict[str, Any]:
    """写事务里照 `GET /work` 的形状读那几张表（只读判定、记录、底稿要的那几格）：底稿和判定读的那一份比、记录照它拼。"""
    out: dict[str, Any] = {}
    for key in keys:
        if key == "timeNodes":
            out[key] = [{"id": row["id"], "parentId": row["parent_id"], "position": row["position"], "kind": row["kind"]}
                        for row in conn.execute("SELECT id, parent_id, position, kind FROM time_node ORDER BY position, id")]
        elif key == "nodes":
            out[key] = [{"id": row["id"], "lineId": row["line_id"], "parentId": row["parent_id"], "position": row["position"]}
                        for row in conn.execute("SELECT id, line_id, parent_id, position FROM plan_node ORDER BY position, id")]
        elif key == "chapters":
            beats: dict[str, list[dict[str, Any]]] = {}
            for row in conn.execute("SELECT id, chapter_id, position, range_start, range_end FROM beat ORDER BY position, id"):
                rng = None if row["range_start"] is None or row["range_end"] is None else {"start": row["range_start"], "end": row["range_end"]}
                beats.setdefault(str(row["chapter_id"]), []).append({"id": row["id"], "position": row["position"], "range": rng})
            out[key] = [{"id": row["id"], "volumeId": row["volume_id"], "position": row["position"], "beats": beats.get(str(row["id"]), [])}
                        for row in conn.execute("SELECT id, volume_id, position FROM chapter ORDER BY position, id")]
        elif key in ("lines", "volumes", "materials"):
            table = {"lines": "story_line", "volumes": "volume", "materials": "material"}[key]
            out[key] = [{"id": row["id"], "position": row["position"]} for row in conn.execute(f"SELECT id, position FROM {table} ORDER BY position, id")]
        elif key == "cardCategories":
            out[key] = [{"id": row["id"], "kind": row["kind"], "position": row["position"]}
                        for row in conn.execute("SELECT id, kind, position FROM card_category ORDER BY position, id")]
        elif key == "notes":
            out[key] = [{"id": row["id"], "folderId": row["folder_id"]} for row in conn.execute("SELECT id, folder_id FROM note ORDER BY id")]
        elif key == "noteFolders":
            out[key] = [{"id": row["id"], "parentId": row["parent_id"]} for row in conn.execute("SELECT id, parent_id FROM note_folder ORDER BY id")]
        else:  # pragma: no cover — 下面那张表里写错了键
            raise KeyError(key)
    return out


def _gone(view: View, key: str, item_id: Any) -> bool:
    return _find(view.get(key), item_id) is None


# 底稿：判定读过的那几样（`apply` 照这一份书判下来的），写事务里这一刻的库照同一个函数再算一遍，不一样就是判定和写之间作者的保存改掉了它们。
# 只认判定真读过、而且能改变判定结局的那几样：六类不比 base 的挪动只看那一条和落点在不在——作者同时排过别的兄弟的先后不算（那一组照这一刻的先后现拼，
# 作者排的留着，CONTROL 11-27）；比 base 的那几类另加「它自己现在在哪」/「现范围」（判成 ready 还是 drifted 看的就是它）。

def _chapter_facts(view: View, apply: Mapping[str, Any]) -> Any:
    return _chapter_lands(view, str(apply["chapterId"]), apply["volumeId"], apply["afterId"])


def _beat_facts(view: View, apply: Mapping[str, Any]) -> Any:
    return _beat_lands(view, str(apply["chapterId"]), str(apply["beatId"]), apply["afterId"])


def _owner_facts(key: str, id_key: str) -> Callable[[View, Mapping[str, Any]], Any]:
    def facts(view: View, apply: Mapping[str, Any]) -> Any:
        item_id, after_id = apply[id_key], apply["afterId"]
        return not _gone(view, key, item_id) and (after_id is None or (after_id != item_id and not _gone(view, key, after_id)))
    return facts


def _category_facts(view: View, apply: Mapping[str, Any]) -> Any:
    now = _find(view.get("cardCategories"), apply["id"])
    after_id = apply["afterId"]
    return now is not None and (after_id is None or (after_id != apply["id"] and after_id in _category_group(view, now.get("kind"))))


def _time_facts(view: View, apply: Mapping[str, Any]) -> Any:
    node = _find(view.get("timeNodes"), apply["id"])
    if node is None:
        return None
    return node.get("parentId"), _time_after_id(view, str(apply["id"])), _time_landing(apply["parentId"], apply["afterId"], view)


def _plan_facts(view: View, apply: Mapping[str, Any]) -> Any:
    node_id = str(apply["id"])
    node = _find(view.get("nodes"), node_id)
    if node is None:
        return None
    parent_id = apply["parentId"]
    return (
        node.get("lineId"), node.get("parentId"), _plan_after_id(view, node_id),
        _plan_landing(node_id, str(apply["lineId"]), parent_id, apply["afterId"], view),
        parent_id is not None and _under_node(parent_id, node_id, view),
    )


def _note_facts(view: View, apply: Mapping[str, Any]) -> Any:
    note = _find(view.get("notes"), apply["noteId"])
    return None if note is None else (note.get("folderId"), _folder_there(view, apply["folderId"]))


def _note_folder_facts(view: View, apply: Mapping[str, Any]) -> Any:
    folder = _find(view.get("noteFolders"), apply["folderId"])
    return None if folder is None else (folder.get("parentId"), _folder_there(view, apply["parentId"]))


def _beat_range_facts(view: View, apply: Mapping[str, Any]) -> Any:
    home = _beat_home(view, apply["beatId"])
    return None if home is None else _range_of(home[1])


# 撤回的底稿：判撤回读过的那几组（「严格没变」比的就是它们）——写事务里这一刻和判撤回那一刻不一样，`BaseChanged`。

def _chapter_undo_facts(view: View, apply: Mapping[str, Any]) -> Any:
    chapter = _find(view.get("chapters"), apply["chapterId"])
    if chapter is None:
        return None
    return (chapter.get("volumeId"), _chapter_siblings(view, chapter.get("volumeId")), _chapter_siblings(view, apply["volumeId"]),
            _chapter_facts(view, apply))


def _beat_undo_facts(view: View, apply: Mapping[str, Any]) -> Any:
    return _beat_order(view, apply["chapterId"]), _beat_facts(view, apply)


def _order_undo_facts(key: str) -> Callable[[View, Mapping[str, Any]], Any]:
    return lambda view, apply: _order_of(view, key)


def _category_undo_facts(view: View, apply: Mapping[str, Any]) -> Any:
    now = _find(view.get("cardCategories"), apply["id"])
    return None if now is None else (now.get("kind"), _category_group(view, now.get("kind")))


def _time_undo_facts(view: View, apply: Mapping[str, Any]) -> Any:
    node = _find(view.get("timeNodes"), apply["id"])
    if node is None:
        return None
    return (node.get("parentId"), _time_siblings(view, node.get("parentId")), _time_siblings(view, apply["parentId"]),
            _time_landing(apply["parentId"], apply["afterId"], view))


_TABLES: dict[str, tuple[str, ...]] = {
    "chapterMove": ("chapters", "volumes"),
    "beatMove": ("chapters",),
    "volumeMove": ("volumes",),
    "storyLineMove": ("lines",),
    "cardCategoryMove": ("cardCategories",),
    "materialMove": ("materials",),
    "timePointMove": ("timeNodes",),
    "planNodeMove": ("nodes", "lines"),
    "noteMove": ("notes", "noteFolders"),
    "noteFolderMove": ("noteFolders",),
    "beatRange": ("chapters",),
}
"""每一种写法在写事务里读哪几张表（`_snapshot`）：底稿那几样、记录要的那几格都在里面。"""

_ADOPT_FACTS: dict[str, Callable[[View, Mapping[str, Any]], Any]] = {
    "chapterMove": _chapter_facts,
    "beatMove": _beat_facts,
    "volumeMove": _owner_facts("volumes", "volumeId"),
    "storyLineMove": _owner_facts("lines", "id"),
    "cardCategoryMove": _category_facts,
    "materialMove": _owner_facts("materials", "materialId"),
    "timePointMove": _time_facts,
    "planNodeMove": _plan_facts,
    "noteMove": _note_facts,
    "noteFolderMove": _note_folder_facts,
    "beatRange": _beat_range_facts,
}

_UNDO_FACTS: dict[str, Callable[[View, Mapping[str, Any]], Any]] = {
    "chapterMove": _chapter_undo_facts,
    "beatMove": _beat_undo_facts,
    "volumeMove": _order_undo_facts("volumes"),
    "storyLineMove": _order_undo_facts("lines"),
    "cardCategoryMove": _category_undo_facts,
    "materialMove": _order_undo_facts("materials"),
    "timePointMove": _time_undo_facts,
    "planNodeMove": _plan_facts,
    "noteMove": _note_facts,
    "noteFolderMove": _note_folder_facts,
    "beatRange": _beat_range_facts,
}


def _card_key(card: Mapping[str, Any]) -> tuple[str, str]:
    return str(card.get("kind")), str(card.get("id"))


def _move(conn: sqlite3.Connection, apply: Mapping[str, Any], confirm: frozenset[str], recorded: list[Mapping[str, Any]] | None) -> list[dict[str, str]]:
    """照 `apply.to` 调领域模块那个收 `conn` 的内层（整组照这一刻的库现拼）。挪时间点交回当场对调了的那几张卡，别的交回空的。

    `recorded`：撤回挪时间点时采纳记录里的 `swapped`（不是撤回、或者老记录没有那一格是 `None`）。"""
    to = str(apply["to"])
    if to == "chapterMove":
        from .manuscript import move_chapter_after

        move_chapter_after(conn, str(apply["chapterId"]), apply["volumeId"], apply["afterId"])
    elif to == "beatMove":
        from .manuscript import move_beat_after

        move_beat_after(conn, str(apply["chapterId"]), str(apply["beatId"]), apply["afterId"])
    elif to == "volumeMove":
        from .manuscript import move_volume_after

        move_volume_after(conn, str(apply["volumeId"]), apply["afterId"])
    elif to == "storyLineMove":
        from .plan import move_story_line_after

        move_story_line_after(conn, str(apply["id"]), apply["afterId"])
    elif to == "cardCategoryMove":
        from .card_categories import move_category_after

        move_category_after(conn, str(apply["id"]), apply["afterId"])
    elif to == "materialMove":
        from .materials import move_material_after

        move_material_after(conn, str(apply["materialId"]), apply["afterId"])
    elif to == "planNodeMove":
        from .plan import move_plan_node_in

        move_plan_node_in(conn, str(apply["id"]), str(apply["lineId"]), apply["parentId"], apply["afterId"])
    elif to == "noteMove":
        from .notes import move_note_in

        move_note_in(conn, str(apply["noteId"]), apply["folderId"])
    elif to == "noteFolderMove":
        from .notes import move_note_folder_in

        move_note_folder_in(conn, str(apply["folderId"]), apply["parentId"])
    elif to == "beatRange":
        from .manuscript import set_beat_range_in

        start, end = apply["rangeStart"], apply["rangeEnd"]
        set_beat_range_in(conn, str(apply["beatId"]), None if start is None or end is None else {"start": start, "end": end})
    elif to == "timePointMove":
        from .timeline import CardExistenceInverted, move_time_node_after

        try:
            swapped = move_time_node_after(conn, str(apply["id"]), parent_id=apply["parentId"], after_id=apply["afterId"], confirm_inverted=confirm)
        except CardExistenceInverted as exc:
            if recorded is not None or "swapped" in apply:
                # 撤回：会颠倒的不全是当初对调的那几张，没有人可问（同前端 `sameCards` 不成立那一种）。
                raise BaseChanged(["swapped"], {}) from exc
            raise NeedsConfirm() from exc
        if recorded is not None and swapped and {_card_key(one) for one in swapped} != {_card_key(one) for one in recorded}:
            # 撤回：会颠倒的比当初对调的那几张少（作者后来改过其中几张的区间）——前端那一下会再问作者（`sameCards` 要不多不少），这里问不了，不写。
            raise BaseChanged(["swapped"], {})
        return swapped
    else:
        raise ValueError(f"unsupported move apply: {to}")
    return []


def _write(package: str, apply: Mapping[str, Any], work: Mapping[str, Any], facts: Callable[[View, Mapping[str, Any]], Any],
           confirm: frozenset[str] = frozenset(), recorded: list[Mapping[str, Any]] | None = None) -> Receipt:
    to = str(apply["to"])
    with _writing(package) as conn:
        before = _snapshot(conn, _TABLES[to])
        if facts(before, apply) != facts(work, apply):
            raise BaseChanged([to], {})
        swapped = _move(conn, apply, confirm, recorded)
        after = _snapshot(conn, _TABLES[to])
    receipt: Receipt = {"createdId": None, "tombstoneId": None, "workBefore": before, "workAfter": after}
    if swapped:
        receipt["swapped"] = swapped
    return receipt


def _adopt_write(package: str, apply: Mapping[str, Any], work: Mapping[str, Any], confirmed: Confirmed) -> Receipt:
    """采纳那一笔：底稿 = 判定读过的那几样（`_ADOPT_FACTS`）；挪时间点带作者确认过会颠倒的那几张（AI / 替身那一路是空的）。"""
    return _write(package, apply, work, _ADOPT_FACTS[str(apply["to"])], confirmed.inverted)


def _undo_write(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> None:
    """撤回那一笔：底稿 = 判撤回读过的那几组（`_UNDO_FACTS`）；挪时间点照记录里的 `swapped` 认对调回去的那几张，作者在确认框另点了仍然挪则照 `confirmInverted`。"""
    if apply.get("to") == "timePointMove" and "confirmInverted" in apply:
        confirm = frozenset(str(one) for one in apply["confirmInverted"])
        _write(package, apply, work, _UNDO_FACTS["timePointMove"], confirm, None)
        return
    recorded = [one for one in apply.get("swapped") or [] if isinstance(one, Mapping)] if apply.get("to") == "timePointMove" else None
    confirm = frozenset(str(one.get("id")) for one in recorded or [])
    _write(package, apply, work, _UNDO_FACTS[str(apply["to"])], confirm, recorded)


WRITES: dict[str, Callable[[str, Mapping[str, Any], Mapping[str, Any], Confirmed], Receipt]] = {kind: _adopt_write for kind in JUDGES}

UNDO_WRITES: dict[str, Callable[[str, Mapping[str, Any], Mapping[str, Any]], None]] = {to: _undo_write for to in _TABLES}


# ---------------------------------------------------------------------------
# 记录（前端 `applicationOf` 那十一支）
# ---------------------------------------------------------------------------

def _sides(before: Mapping[str, Any], after: Mapping[str, Any], receipt: Mapping[str, Any]) -> tuple[View, View]:
    """写之前 / 之后那一份书：写那一步交回了写事务里读的那两份就用它们（采纳那一路 `after` 是空的），没有（合同用例）照给的 `before` / `after`。"""
    was, now = receipt.get("workBefore"), receipt.get("workAfter")
    return (was if isinstance(was, Mapping) else before), (now if isinstance(now, Mapping) else after)


def _time_point_moved(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any], receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    was, now = _sides(before, after, receipt)
    node = _find(was.get("timeNodes"), apply["id"])
    if node is None:
        return None
    record: dict[str, Any] = {
        "kind": "timePointMove",
        "timeNodeId": apply["id"],
        "before": {"parentId": node.get("parentId"), "siblings": _time_siblings(was, node.get("parentId"))},
        "after": {"parentId": apply["parentId"], "siblings": _time_siblings(now, apply["parentId"])},
    }
    swapped = [one for one in receipt.get("swapped") or [] if isinstance(one, Mapping)]
    if swapped:
        # 当场对调了的才带（合同：没对调的不带这一格），每一张只记 `{kind, id}`。
        record["swapped"] = [{"kind": one.get("kind"), "id": one.get("id")} for one in swapped]
    return record


def _plan_node_moved(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any], receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    was, _ = _sides(before, after, receipt)
    node = _find(was.get("nodes"), apply["id"])
    if node is None:
        return None
    return {
        "kind": "planNodeMove",
        "planNodeId": apply["id"],
        "before": {"lineId": node.get("lineId"), "parentId": node.get("parentId"), "afterId": _plan_after_id(was, str(apply["id"]))},
        "after": {"lineId": apply["lineId"], "parentId": apply["parentId"], "afterId": apply["afterId"]},
    }


def _note_moved(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any], receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    was, _ = _sides(before, after, receipt)
    note = _find(was.get("notes"), apply["noteId"])
    if note is None:
        return None
    return {"kind": "noteMove", "noteId": note.get("id"), "before": {"folderId": note.get("folderId")}, "after": {"folderId": apply["folderId"]}}


def _note_folder_moved(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any], receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    was, _ = _sides(before, after, receipt)
    folder = _find(was.get("noteFolders"), apply["folderId"])
    if folder is None:
        return None
    return {"kind": "noteFolderMove", "folderId": folder.get("id"), "before": {"parentId": folder.get("parentId")}, "after": {"parentId": apply["parentId"]}}


def _beat_ranged(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any], receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    was, _ = _sides(before, after, receipt)
    home = _beat_home(was, apply["beatId"])
    if home is None:
        return None
    start, end = _range_of(home[1])
    return {
        "kind": "beatRange",
        "beatId": apply["beatId"],
        "before": {"rangeStart": start, "rangeEnd": end},
        "after": {"rangeStart": apply["rangeStart"], "rangeEnd": apply["rangeEnd"]},
    }


def _chapter_moved(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any], receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    """写完以后目标那一组里没有它（这一笔根本没落下去）记不下来，同前端。"""
    was, now = _sides(before, after, receipt)
    chapter = _find(was.get("chapters"), apply["chapterId"])
    if chapter is None:
        return None
    landed = _chapter_siblings(now, apply["volumeId"])
    if apply["chapterId"] not in landed:
        return None
    return {
        "kind": "chapterMove",
        "chapterId": apply["chapterId"],
        "before": {"volumeId": chapter.get("volumeId"), "siblings": _chapter_siblings(was, chapter.get("volumeId"))},
        "after": {"volumeId": apply["volumeId"], "siblings": landed},
    }


def _beat_moved(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any], receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    was, now = _sides(before, after, receipt)
    old, new = _beat_order(was, apply["chapterId"]), _beat_order(now, apply["chapterId"])
    if old is None or new is None or apply["beatId"] not in old or apply["beatId"] not in new:
        return None
    return {"kind": "beatMove", "beatId": apply["beatId"], "chapterId": apply["chapterId"], "before": {"siblings": old}, "after": {"siblings": new}}


def _owner_moved(kind: str, key: str, id_key: str, record_key: str) -> Callable[..., dict[str, Any] | None]:
    """卷、线、资料三类：全书那一组写之前 / 之后的整串，两份都要有它。"""
    def record(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any], receipt: Mapping[str, Any]) -> dict[str, Any] | None:
        was, now = _sides(before, after, receipt)
        old, new = _order_of(was, key), _order_of(now, key)
        if apply[id_key] not in old or apply[id_key] not in new:
            return None
        return {"kind": kind, record_key: apply[id_key], "before": {"siblings": old}, "after": {"siblings": new}}
    return record


def _category_moved(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any], receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    was, now = _sides(before, after, receipt)
    category = _find(was.get("cardCategories"), apply["id"])
    if category is None:
        return None
    new = _category_group(now, category.get("kind"))
    if apply["id"] not in new:
        return None
    return {"kind": "cardCategoryMove", "categoryId": apply["id"], "before": {"siblings": _category_group(was, category.get("kind"))}, "after": {"siblings": new}}


RECORDERS: dict[str, Callable[[Mapping[str, Any], Mapping[str, Any], Mapping[str, Any], Mapping[str, Any]], dict[str, Any] | None]] = {
    "timePointMove": _time_point_moved,
    "planNodeMove": _plan_node_moved,
    "noteMove": _note_moved,
    "noteFolderMove": _note_folder_moved,
    "beatRange": _beat_ranged,
    "chapterMove": _chapter_moved,
    "beatMove": _beat_moved,
    "storyLineMove": _owner_moved("storyLineMove", "lines", "id", "lineId"),
    "volumeMove": _owner_moved("volumeMove", "volumes", "volumeId", "volumeId"),
    "materialMove": _owner_moved("materialMove", "materials", "materialId", "materialId"),
    "cardCategoryMove": _category_moved,
}


# ---------------------------------------------------------------------------
# 撤回（前端 `assessUndo` 那十一支、`undoOrder`、`undoNote` 那两支）
# ---------------------------------------------------------------------------

UNDO_KINDS: dict[str, str] = {
    "timePointMove": "time.point.move", "planNodeMove": "plan.node.move", "noteMove": "note.move", "noteFolderMove": "note.folder.move",
    "beatRange": "beat.range", "chapterMove": "chapter.move", "beatMove": "beat.move", "storyLineMove": "story_line.move",
    "volumeMove": "volume.move", "cardCategoryMove": "card_category.move", "materialMove": "material.move",
}

NOTE_FOLDER_GONE = "原来那个文件夹已经不在了，放不回去"
NOTE_FOLDER_LOOP = "原来的上级文件夹现在挂在它底下，挪回去会套成一个圈"
"""同前端 `changeList.ts` 的 `NOTE_FOLDER_GONE` / `NOTE_FOLDER_LOOP`（撤不回时给人看的那一句，不进合同）。"""


def _order_members_changed(what: str) -> str:
    """同前端 `ORDER_MEMBERS_CHANGED`。"""
    return f"{what}的数目和采纳那时不一样了，排不回原来的顺序，所以不能撤回"


def _modified(plain: str | None = None) -> dict[str, Any]:
    return {"outcome": "modified", "apply": None, "reasons": [], "plain": plain}


def _revertible(apply: dict[str, Any]) -> dict[str, Any]:
    return {"outcome": "revertible", "apply": apply, "reasons": [], "plain": None}


def _undo_order(item_id: str, before: list[str], after: list[str], now: list[str], what: str, apply: Callable[[str | None], dict[str, Any]]) -> dict[str, Any]:
    """前端 `undoOrder`：成员变过 → 说一句「数目不一样」；现在的先后 ≠ 写完那一份 → 撤不回；否则排回 `before` 上它前面那一个后面。"""
    if sorted(now) != sorted(after) or sorted(before) != sorted(after):
        return _modified(_order_members_changed(what))
    if now != after:
        return _modified()
    return _revertible(apply(_previous_of(before, item_id)))


def _undo_time_point_move(app: Mapping[str, Any], now: View) -> dict[str, Any]:
    node_id = str(app["timeNodeId"])
    before, after = app["before"], app["after"]
    if _gone(now, "timeNodes", node_id):
        return _modified()
    if before["parentId"] is not None and _gone(now, "timeNodes", before["parentId"]):
        return _modified()
    # 新组现在的先后 = 挪之后那组；换了上级的话，原组现在的先后 = 挪之前那组去掉它。
    if _time_siblings(now, after["parentId"]) != list(after["siblings"]):
        return _modified()
    if before["parentId"] != after["parentId"] and _time_siblings(now, before["parentId"]) != [one for one in before["siblings"] if one != node_id]:
        return _modified()
    apply: dict[str, Any] = {"to": "timePointMove", "id": node_id, "parentId": before["parentId"], "afterId": _previous_of(list(before["siblings"]), node_id)}
    if "swapped" in app:
        apply["swapped"] = app["swapped"]
    return _revertible(apply)


def _undo_plan_node_move(app: Mapping[str, Any], now: View) -> dict[str, Any]:
    node_id = str(app["planNodeId"])
    node = _find(now.get("nodes"), node_id)
    before, after = app["before"], app["after"]
    if "lineId" not in before:
        # 老形状（作者 10-07 之前记的）：同一层、那一组兄弟还是挪完那一份，才挪回原来那个次序。
        if node is None or node.get("parentId") != app["parentId"]:
            return _modified()
        if _plan_siblings(now, node.get("lineId"), node.get("parentId")) != list(after["siblings"]):
            return _modified()
        return _revertible({"to": "planNodeMove", "id": node_id, "lineId": node.get("lineId"), "parentId": node.get("parentId"),
                            "afterId": _previous_of(list(before["siblings"]), node_id)})
    if (node is None or node.get("lineId") != after["lineId"] or node.get("parentId") != after["parentId"]
            or _plan_after_id(now, node_id) != after["afterId"]):
        return _modified()
    if _gone(now, "lines", before["lineId"]):
        return _modified()
    if before["parentId"] is not None:
        parent = _find(now.get("nodes"), before["parentId"])
        if parent is None or parent.get("lineId") != before["lineId"] or _under_node(str(before["parentId"]), node_id, now):
            return _modified()
    if before["afterId"] is not None:
        previous = _find(now.get("nodes"), before["afterId"])
        if (previous is None or previous.get("id") == node_id or previous.get("lineId") != before["lineId"]
                or previous.get("parentId") != before["parentId"]):
            return _modified()
    return _revertible({"to": "planNodeMove", "id": node_id, "lineId": before["lineId"], "parentId": before["parentId"], "afterId": before["afterId"]})


def _undo_beat_range(app: Mapping[str, Any], now: View) -> dict[str, Any]:
    beat_id = str(app["beatId"])
    home = _beat_home(now, beat_id)
    if home is None:
        return _modified()
    chapter, beat = home
    if _range_of(beat) != (app["after"]["rangeStart"], app["after"]["rangeEnd"]):
        return _modified()
    start, end = app["before"]["rangeStart"], app["before"]["rangeEnd"]
    if start is not None and end is not None and (not _range_fits(chapter.get("text"), start, end) or _overlaps_others(chapter, beat_id, start, end)):
        return _modified()
    return _revertible({"to": "beatRange", "beatId": beat_id, "rangeStart": start, "rangeEnd": end})


def _undo_chapter_move(app: Mapping[str, Any], now: View) -> dict[str, Any]:
    chapter_id = str(app["chapterId"])
    before, after = app["before"], app["after"]
    chapter = _find(now.get("chapters"), chapter_id)
    if chapter is None or chapter.get("volumeId") != after["volumeId"]:
        return _modified()
    if before["volumeId"] is not None and _gone(now, "volumes", before["volumeId"]):
        return _modified()
    if _chapter_siblings(now, after["volumeId"]) != list(after["siblings"]):
        return _modified()
    if before["volumeId"] != after["volumeId"] and _chapter_siblings(now, before["volumeId"]) != [one for one in before["siblings"] if one != chapter_id]:
        return _modified()
    return _revertible({"to": "chapterMove", "chapterId": chapter_id, "volumeId": before["volumeId"], "afterId": _previous_of(list(before["siblings"]), chapter_id)})


def _undo_beat_move(app: Mapping[str, Any], now: View) -> dict[str, Any]:
    order = _beat_order(now, app["chapterId"])
    if order is None or order != list(app["after"]["siblings"]):
        return _modified()
    return _revertible({"to": "beatMove", "beatId": app["beatId"], "chapterId": app["chapterId"],
                        "afterId": _previous_of(list(app["before"]["siblings"]), str(app["beatId"]))})


def _undo_category_move(app: Mapping[str, Any], now: View) -> dict[str, Any]:
    category = _find(now.get("cardCategories"), app["categoryId"])
    if category is None:
        return _modified()
    category_id = str(app["categoryId"])
    return _undo_order(category_id, list(app["before"]["siblings"]), list(app["after"]["siblings"]), _category_group(now, category.get("kind")), "分类",
                       lambda after_id: {"to": "cardCategoryMove", "id": category_id, "afterId": after_id})


def _undo_note_move(app: Mapping[str, Any], now: View) -> dict[str, Any]:
    note = _find(now.get("notes"), app["noteId"])
    if note is None or note.get("folderId") != app["after"]["folderId"]:
        return _modified()
    back = app["before"]["folderId"]
    if not _folder_there(now, back):
        return _modified(NOTE_FOLDER_GONE)
    return _revertible({"to": "noteMove", "noteId": note.get("id"), "folderId": back})


def _undo_note_folder_move(app: Mapping[str, Any], now: View) -> dict[str, Any]:
    folders = _rows(now.get("noteFolders"))
    folder = _find(folders, app["folderId"])
    if folder is None or folder.get("parentId") != app["after"]["parentId"]:
        return _modified()
    back = app["before"]["parentId"]
    if not _folder_there(now, back):
        return _modified(NOTE_FOLDER_GONE)
    # 从原上级往上走，走到它自己就是套圈（作者后来把原上级挪进了它底下）。最多走文件夹那么多步：数据里万一已经有圈也停得下来（同前端）。
    at: Any = back
    for _step in range(len(folders) + 1):
        if at is None:
            break
        if at == folder.get("id"):
            return _modified(NOTE_FOLDER_LOOP)
        row = _find(folders, at)
        at = None if row is None else row.get("parentId")
    return _revertible({"to": "noteFolderMove", "folderId": folder.get("id"), "parentId": back})


def assess_undo(
    item: Mapping[str, Any], application: Mapping[str, Any], conn: sqlite3.Connection, tombstone: Mapping[str, Any] | None, work: Mapping[str, Any],
) -> dict[str, Any]:
    """这一条已采纳的现在撤不撤得回（不写）。`work` 是判撤回那一刻的书（`GET /work` 的形状）；这十一类不看墓碑。"""
    kind = str(application["kind"])
    if kind == "timePointMove":
        return _undo_time_point_move(application, work)
    if kind == "planNodeMove":
        return _undo_plan_node_move(application, work)
    if kind == "beatRange":
        return _undo_beat_range(application, work)
    if kind == "chapterMove":
        return _undo_chapter_move(application, work)
    if kind == "beatMove":
        return _undo_beat_move(application, work)
    if kind == "storyLineMove":
        line_id = str(application["lineId"])
        return _undo_order(line_id, list(application["before"]["siblings"]), list(application["after"]["siblings"]), _order_of(work, "lines"), "故事线",
                           lambda after_id: {"to": "storyLineMove", "id": line_id, "afterId": after_id})
    if kind == "volumeMove":
        volume_id = str(application["volumeId"])
        return _undo_order(volume_id, list(application["before"]["siblings"]), list(application["after"]["siblings"]), _order_of(work, "volumes"), "卷",
                           lambda after_id: {"to": "volumeMove", "volumeId": volume_id, "afterId": after_id})
    if kind == "materialMove":
        material_id = str(application["materialId"])
        return _undo_order(material_id, list(application["before"]["siblings"]), list(application["after"]["siblings"]), _order_of(work, "materials"),
                           "参考资料", lambda after_id: {"to": "materialMove", "materialId": material_id, "afterId": after_id})
    if kind == "cardCategoryMove":
        return _undo_category_move(application, work)
    if kind == "noteMove":
        return _undo_note_move(application, work)
    if kind == "noteFolderMove":
        return _undo_note_folder_move(application, work)
    return _modified()


# ---------------------------------------------------------------------------
# 回给模型的那一句、「…已经不在了」那半句
# ---------------------------------------------------------------------------

TARGET_NOUNS: dict[str, str] = {
    "chapter.move": "这一章、要落进的卷或排在它前面的那一章",
    "beat.move": "这个节拍、它那一章或排在它前面的那一拍",
    "volume.move": "这一卷或要排在后面的那一卷",
    "time.point.move": "这个时间点或要落进的时间位置",
    "plan.node.move": "这个计划节点或要落进的计划位置",
    "material.move": "这份参考资料或要排在后面的那一份",
    "note.move": "这条笔记或要放进的文件夹",
    "note.folder.move": "这个笔记文件夹或要挂到的上级文件夹",
    "story_line.move": "这条故事线或要排在后面的那一条",
    "card_category.move": "这个分类或要排在后面的那个分类",
    "beat.range": "这个节拍",
}


def _title_of(work: Mapping[str, Any] | None, key: str, item_id: Any, field: str = "title") -> str:
    row = _find((work or {}).get(key), item_id)
    return "" if row is None else str(row.get(field) or "")


def _order_words(name: str) -> str:
    return f"排在「{name}」后面" if name else "排在最前"


def adopted_line(kind: str, title: str, item: Mapping[str, Any] | None, work: Mapping[str, Any] | None) -> str | None:
    """后端采纳成了回给模型的那一句：挪到了哪儿（名字照采纳之后那一份书，同第 3 批 `agent._changed_line` 的说法）、能撤回。不归这里的回 `None`。"""
    if kind not in JUDGES:
        return None
    raw = (item or {}).get("payload")
    payload: Mapping[str, Any] = raw if isinstance(raw, Mapping) else {}
    if kind == "chapter.move":
        volume_id = payload.get("volumeId")
        group = "不分卷那一组" if volume_id is None else f"「{_title_of(work, 'volumes', volume_id) or '那一卷'}」"
        return f"已采纳：把章节「{title}」挪到了{group}，{_order_words(_title_of(work, 'chapters', payload.get('afterId')))}（能撤回）"
    if kind == "beat.move":
        home = _beat_home(work or {}, payload.get("afterId"))
        after = "" if home is None else str(home[1].get("title") or "")
        return f"已采纳：把节拍「{title}」在这一章里{_order_words(after)}（能撤回）"
    if kind in ("volume.move", "story_line.move", "material.move"):
        key, noun = {"volume.move": ("volumes", "卷"), "story_line.move": ("lines", "故事线"), "material.move": ("materials", "参考资料")}[kind]
        after = _title_of(work, key, payload.get("after_id" if kind == "story_line.move" else "afterId"))
        return f"已采纳：把{noun}「{title}」挪到了{f'「{after}」后面' if after else '最前'}（能撤回）"
    if kind == "card_category.move":
        after = _title_of(work, "cardCategories", payload.get("after_id"), "name")
        return f"已采纳：把{title}挪到了{f'分类「{after}」后面' if after else '这一类的最前'}（能撤回）"
    if kind == "time.point.move":
        parent_id = payload.get("parent_id")
        group = "最外层" if parent_id is None else f"分组「{_title_of(work, 'timeNodes', parent_id) or '那个分组'}」里"
        return f"已采纳：把时间点「{title}」挪到了{group}，{_order_words(_title_of(work, 'timeNodes', payload.get('after_id')))}（能撤回）"
    if kind == "plan.node.move":
        node = _find((work or {}).get("nodes"), ((item or {}).get("target") or {}).get("id"))
        line = _title_of(work, "lines", None if node is None else node.get("lineId"))
        parent = _title_of(work, "nodes", None if node is None else node.get("parentId"))
        group = (f"故事线「{line}」" if line else "那条故事线") + (f"上「{parent}」底下" if parent else "的最上层")
        return f"已采纳：把计划节点「{title}」挪到了{group}，{_order_words(_title_of(work, 'nodes', payload.get('after_id')))}（能撤回）"
    if kind == "note.move":
        folder = _title_of(work, "noteFolders", payload.get("folderId"))
        return f"已采纳：把笔记「{title}」挪进了{f'文件夹「{folder}」' if folder else '最外层'}（能撤回）"
    if kind == "note.folder.move":
        parent = _title_of(work, "noteFolders", payload.get("parentId"))
        return f"已采纳：把笔记文件夹「{title}」挪到了{f'文件夹「{parent}」底下' if parent else '最外层'}（能撤回）"
    # beat.range
    if payload.get("rangeStart") is None:
        return f"已采纳：清掉了节拍「{title}」的正文范围（能撤回）"
    return f"已采纳：改了节拍「{title}」的正文范围（能撤回）"
