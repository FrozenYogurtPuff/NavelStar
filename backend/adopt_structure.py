"""采纳搬到后端收官第 6 批（单子 order-adopt-b6）：拆章 / 并章 / 拆节拍 / 并节拍 4 类（chapter.split、chapter.merge、beat.split、beat.merge）。

接进采纳那一套的口子（同 `adopt_moves` / `adopt_rest5`，`adopt.py` / `adopt_judge.py` / `adopt_record.py` / `adopt_undo.py` / `agent.py` 合进去）：

- `JUDGES`：提议类 → `judge(item, work) -> Verdict`（逐行照前端 `changeList.ts` 的 `assessChapterSplit` / `assessChapterMerge` / `assessBeatSplit` /
  `assessBeatMerge`，`contracts/adopt-cases.json` 的 `cases` 逐条对拍）；
- `OUTCOMES`：四类判定函数写出的 outcome 集合（均为 `{unrecognised, missing, drifted, ready}`）；
- `WRITES`：提议类 → `write(package, apply, work) -> Receipt`：拿判定读的那一份书（`work`）现算写前结构当底稿，交进
  `manuscript_structure.split_chapter` / `merge_chapters` / `split_beat` / `merge_beats` 的同一个写事务里核对（`expected_before`）；
  判定和写之间作者的保存动了章 / 节拍 / 引用 / 同卷先后（拆节拍另核那一章正文），抛 `base_check.BaseChanged`、一个字不写；
  回包的 `structure: {before, after}` 放进 Receipt，供 `RECORDERS` 拼采纳记录；
- `RECORDERS`：`apply.to` → `record(apply, before, after, receipt) -> 采纳记录`（`chapterSplit` / `beatSplit` / `chapterMerge` / `beatMerge`，
  逐字匹配前端 `applicationOf` 与 `contracts/change-applications.json`）；
- `UNDO_KINDS`：采纳记录的类 → 提议类；`assess_undo(item, application, conn, tombstone, work) -> dict`（逐行照前端 `assessUndo`：
  严格比 `application.after`，合并类另核被并掉的章 / 节拍全书不存在）；真撤回在 `adopt._execute_undo` 调 `manuscript_structure.restore_structure`，
  事务内再核一遍，变过抛 `StructureModified` 回到 `modified`；
- `TARGET_NOUNS` / `adopted_line`：判找不到与采纳成了回给模型的那一句。
"""
from __future__ import annotations

import sqlite3
from collections.abc import Callable, Mapping
from typing import Any

from . import manuscript_structure
from .base_check import BaseChanged

Verdict = dict[str, Any]
Receipt = dict[str, Any]
Write = Callable[[str, Mapping[str, Any], Mapping[str, Any]], Receipt]


# ---------------------------------------------------------------------------
# 小帮手（同前端 `manuscriptStructure.ts` / `changeList.ts`）
# ---------------------------------------------------------------------------

_CHAPTER_ROW_KEYS = frozenset({"id", "volumeId", "position", "title", "text", "outline", "timePointId"})
_BEAT_ROW_KEYS = frozenset({"id", "chapterId", "position", "title", "rangeStart", "rangeEnd", "color", "tailFollowing"})
_TEXT_REF_ROW_KEYS = frozenset({"id", "nodeId", "position", "fromChapterId", "fromBeatId", "toChapterId", "toBeatId", "timePointId"})
_CHAPTER_STRUCTURE_KEYS = frozenset({"volumeId", "siblings", "chapters", "beats", "textRefs"})
_BEAT_STRUCTURE_KEYS = frozenset({"chapterId", "beats", "textRefs"})


def _verdict(outcome: str, apply: dict[str, Any] | None = None) -> Verdict:
    return {"outcome": outcome, "apply": apply if outcome in {"ready", "drifted"} else None}


def _modified() -> dict[str, Any]:
    return {"outcome": "modified", "apply": None, "reasons": [], "plain": None}


def _revertible(apply: dict[str, Any]) -> dict[str, Any]:
    return {"outcome": "revertible", "apply": apply, "reasons": [], "plain": None}


def _str(source: Any, key: str) -> str | None:
    value = source.get(key) if isinstance(source, Mapping) else None
    return value if isinstance(value, str) else None


def _is_str_or_none(value: Any) -> bool:
    return value is None or isinstance(value, str)


def _is_int(value: Any) -> bool:
    return type(value) is int


def _has_exact_keys(value: Any, keys: frozenset[str]) -> bool:
    return isinstance(value, Mapping) and len(value) == len(keys) and all(key in value for key in keys)


def _rows(value: Any) -> list[Mapping[str, Any]]:
    return [row for row in value if isinstance(row, Mapping)] if isinstance(value, list) else []


def _find(rows: Any, item_id: Any) -> Mapping[str, Any] | None:
    return next((row for row in _rows(rows) if row.get("id") == item_id), None)


def _is_range_pair(start: Any, end: Any) -> bool:
    return (start is None and end is None) or (_is_int(start) and _is_int(end) and 0 <= start < end)


def _is_chapter_row(value: Any) -> bool:
    return (
        _has_exact_keys(value, _CHAPTER_ROW_KEYS)
        and isinstance(value["id"], str)
        and _is_str_or_none(value["volumeId"])
        and _is_int(value["position"])
        and value["position"] >= 0
        and isinstance(value["title"], str)
        and isinstance(value["text"], str)
        and isinstance(value["outline"], str)
        and _is_str_or_none(value["timePointId"])
    )


def _is_beat_row(value: Any) -> bool:
    return (
        _has_exact_keys(value, _BEAT_ROW_KEYS)
        and isinstance(value["id"], str)
        and isinstance(value["chapterId"], str)
        and _is_int(value["position"])
        and isinstance(value["title"], str)
        and _is_range_pair(value["rangeStart"], value["rangeEnd"])
        and isinstance(value["color"], str)
        and type(value["tailFollowing"]) is bool
    )


def _is_text_ref_row(value: Any) -> bool:
    return (
        _has_exact_keys(value, _TEXT_REF_ROW_KEYS)
        and isinstance(value["id"], str)
        and isinstance(value["nodeId"], str)
        and _is_int(value["position"])
        and isinstance(value["fromChapterId"], str)
        and _is_str_or_none(value["fromBeatId"])
        and isinstance(value["toChapterId"], str)
        and _is_str_or_none(value["toBeatId"])
        and _is_str_or_none(value["timePointId"])
    )


def is_chapter_structure(value: Any) -> bool:
    """前端 `isChapterStructure`：五个键、兄弟不重、参与章都在这一卷、节拍都挂在参与章上。"""
    if not _has_exact_keys(value, _CHAPTER_STRUCTURE_KEYS):
        return False
    volume_id, siblings, chapters, beats, refs = (
        value["volumeId"], value["siblings"], value["chapters"], value["beats"], value["textRefs"],
    )
    if not _is_str_or_none(volume_id):
        return False
    if not isinstance(siblings, list) or not all(isinstance(one, str) for one in siblings) or len(set(siblings)) != len(siblings):
        return False
    if not isinstance(chapters, list) or not all(_is_chapter_row(row) for row in chapters):
        return False
    sibling_set = set(siblings)
    if any(row["id"] not in sibling_set or row["volumeId"] != volume_id for row in chapters):
        return False
    chapter_ids = {row["id"] for row in chapters}
    if not isinstance(beats, list) or not all(_is_beat_row(row) for row in beats):
        return False
    if any(row["chapterId"] not in chapter_ids for row in beats):
        return False
    return isinstance(refs, list) and all(_is_text_ref_row(row) for row in refs)


def is_beat_structure(value: Any) -> bool:
    """前端 `isBeatStructure`：三个键、节拍都在这一章。"""
    if not _has_exact_keys(value, _BEAT_STRUCTURE_KEYS):
        return False
    chapter_id, beats, refs = value["chapterId"], value["beats"], value["textRefs"]
    if not isinstance(chapter_id, str):
        return False
    if not isinstance(beats, list) or not all(_is_beat_row(row) for row in beats):
        return False
    if any(row["chapterId"] != chapter_id for row in beats):
        return False
    return isinstance(refs, list) and all(_is_text_ref_row(row) for row in refs)


def same_structure(left: Any, right: Any) -> bool:
    """前端 `sameStructure`（严格类型相等：`True` 不等于 `1`）：列表按位置比、字典按键集合比、标量按类型和值比。"""
    if isinstance(left, list) or isinstance(right, list):
        return (
            isinstance(left, list)
            and isinstance(right, list)
            and len(left) == len(right)
            and all(same_structure(a, b) for a, b in zip(left, right, strict=True))
        )
    if isinstance(left, Mapping) or isinstance(right, Mapping):
        if not isinstance(left, Mapping) or not isinstance(right, Mapping) or len(left) != len(right):
            return False
        return all(key in right and same_structure(left[key], right[key]) for key in left)
    if left is None or right is None:
        return left is None and right is None
    return type(left) is type(right) and bool(left == right)


def _chapter_row_of(chapter: Mapping[str, Any]) -> dict[str, Any]:
    return {
        "id": chapter["id"],
        "volumeId": chapter.get("volumeId"),
        "position": chapter["position"],
        "title": chapter["title"],
        "text": chapter["text"],
        "outline": chapter["outline"],
        "timePointId": chapter.get("timePointId"),
    }


def _beat_row_of(beat: Mapping[str, Any], chapter_id: str) -> dict[str, Any]:
    rng = beat.get("range")
    r_start = rng.get("start") if isinstance(rng, Mapping) else None
    r_end = rng.get("end") if isinstance(rng, Mapping) else None
    return {
        "id": beat["id"],
        "chapterId": chapter_id,
        "position": beat["position"],
        "title": beat["title"],
        "rangeStart": r_start,
        "rangeEnd": r_end,
        "color": beat["color"],
        "tailFollowing": beat["tailFollowing"],
    }


def _text_ref_row_of(ref: Mapping[str, Any], node_id: str) -> dict[str, Any]:
    raw_from, raw_to = ref.get("from"), ref.get("to")
    start: Mapping[str, Any] = raw_from if isinstance(raw_from, Mapping) else {}
    end: Mapping[str, Any] = raw_to if isinstance(raw_to, Mapping) else {}
    return {
        "id": ref["id"],
        "nodeId": node_id,
        "position": ref["position"],
        "fromChapterId": start.get("chapterId"),
        "fromBeatId": start.get("beatId"),
        "toChapterId": end.get("chapterId"),
        "toBeatId": end.get("beatId"),
        "timePointId": ref.get("timePointId"),
    }


def chapter_structure_now(work: Mapping[str, Any], chapter_ids: list[str]) -> dict[str, Any] | None:
    """从 `GET /work` 形状的作品里现算这几章的 `ChapterStructure`（同前端 `chapterStructureNow`、后端 `capture_chapter_structure`）。"""
    all_chapters = sorted(_rows(work.get("chapters")), key=lambda row: (row.get("position", 0), str(row.get("id", ""))))
    by_id = {row.get("id"): row for row in all_chapters}
    chosen: list[Mapping[str, Any]] = []
    for cid in chapter_ids:
        found = by_id.get(cid)
        if found is None or not isinstance(found.get("text"), str):
            return None
        chosen.append(found)
    if not chosen:
        return None
    volume_id = chosen[0].get("volumeId")
    if any(row.get("volumeId") != volume_id for row in chosen):
        return None
    chosen.sort(key=lambda row: int(row.get("position", 0)))
    ids = {row["id"] for row in chosen}
    beats = [
        _beat_row_of(beat, str(chapter["id"]))
        for chapter in chosen
        for beat in sorted(_rows(chapter.get("beats")), key=lambda row: (row.get("position", 0), str(row.get("id", ""))))
    ]
    refs: list[dict[str, Any]] = []
    for node in _rows(work.get("nodes")):
        node_id = str(node["id"])
        for ref in _rows(node.get("textRefs")):
            raw_from, raw_to = ref.get("from"), ref.get("to")
            start: Mapping[str, Any] = raw_from if isinstance(raw_from, Mapping) else {}
            end: Mapping[str, Any] = raw_to if isinstance(raw_to, Mapping) else {}
            if start.get("chapterId") in ids or end.get("chapterId") in ids:
                refs.append(_text_ref_row_of(ref, node_id))
    refs.sort(key=lambda row: str(row["id"]))
    return {
        "volumeId": volume_id,
        "siblings": [row["id"] for row in all_chapters if row.get("volumeId") == volume_id],
        "chapters": [_chapter_row_of(row) for row in chosen],
        "beats": beats,
        "textRefs": refs,
    }


def _beat_holder(work: Mapping[str, Any], beat_id: str) -> Mapping[str, Any] | None:
    for chapter in _rows(work.get("chapters")):
        if _find(chapter.get("beats"), beat_id) is not None:
            return chapter
    return None


def beat_structure_now(work: Mapping[str, Any], chapter_id: str, beat_ids: list[str]) -> dict[str, Any] | None:
    """从 `GET /work` 形状的作品里现算这一章的 `BeatStructure`（同前端 `beatStructureNow`、后端 `capture_beat_structure`）。"""
    chapter = _find(work.get("chapters"), chapter_id)
    if chapter is None:
        return None
    for bid in beat_ids:
        holder = _beat_holder(work, bid)
        if holder is None or holder.get("id") != chapter_id:
            return None
    ids = set(beat_ids)
    beats = [
        _beat_row_of(beat, chapter_id)
        for beat in sorted(_rows(chapter.get("beats")), key=lambda row: (row.get("position", 0), str(row.get("id", ""))))
    ]
    refs: list[dict[str, Any]] = []
    for node in _rows(work.get("nodes")):
        node_id = str(node["id"])
        for ref in _rows(node.get("textRefs")):
            raw_from, raw_to = ref.get("from"), ref.get("to")
            start: Mapping[str, Any] = raw_from if isinstance(raw_from, Mapping) else {}
            end: Mapping[str, Any] = raw_to if isinstance(raw_to, Mapping) else {}
            from_beat, to_beat = start.get("beatId"), end.get("beatId")
            if (from_beat is not None and from_beat in ids) or (to_beat is not None and to_beat in ids):
                refs.append(_text_ref_row_of(ref, node_id))
    refs.sort(key=lambda row: str(row["id"]))
    return {"chapterId": chapter_id, "beats": beats, "textRefs": refs}


# ---------------------------------------------------------------------------
# 判定（逐行照前端 `assessChapterSplit` / `assessBeatSplit` / `assessChapterMerge` / `assessBeatMerge`）
# ---------------------------------------------------------------------------

def _split_intent(payload: Mapping[str, Any], id_key: str, new_key: str) -> tuple[str, str, int, str] | None:
    target_id, new_id, new_title = _str(payload, id_key), _str(payload, new_key), _str(payload, "newTitle")
    offset = payload.get("offset")
    if not target_id or not new_id or new_title is None or not isinstance(offset, int) or isinstance(offset, bool) or offset < 1:
        return None
    return target_id, new_id, offset, new_title


def _merge_intent(payload: Mapping[str, Any], ids_key: str, keep_key: str) -> tuple[list[str], str] | None:
    raw = payload.get(ids_key)
    keep_id = _str(payload, keep_key)
    if not isinstance(raw, list) or len(raw) < 2:
        return None
    if not all(isinstance(one, str) and one != "" for one in raw):
        return None
    if len(set(raw)) != len(raw) or keep_id is None or keep_id not in raw:
        return None
    return list(raw), keep_id


def _preview_of(payload: Mapping[str, Any]) -> tuple[Any, Any] | None:
    preview = payload.get("preview")
    return (preview.get("before"), preview.get("after")) if isinstance(preview, Mapping) else None


def _structure_verdict(now: dict[str, Any] | None, base: Mapping[str, Any], apply: dict[str, Any]) -> Verdict:
    """前端 `structureVerdict`：本地现算结构 ≠ base（或算不出）→ `drifted` 且 **`apply: None`**（不给覆盖应用）。"""
    if now is None or not same_structure(now, base):
        return _verdict("drifted")
    return _verdict("ready", apply)


def judge_chapter_split(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`chapter.split`（前端 `assessChapterSplit`）。"""
    payload, base = item["payload"], item["base"]
    intent = _split_intent(payload, "chapterId", "newChapterId")
    preview = _preview_of(payload)
    if (
        intent is None
        or preview is None
        or not is_chapter_structure(preview[0])
        or not is_chapter_structure(preview[1])
        or not is_chapter_structure(base)
    ):
        return _verdict("unrecognised")
    chapter_id, new_chapter_id, offset, new_title = intent
    if _find(work.get("chapters"), chapter_id) is None:
        return _verdict("missing")
    return _structure_verdict(
        chapter_structure_now(work, [chapter_id]),
        base,
        {"to": "chapterSplit", "chapterId": chapter_id, "newChapterId": new_chapter_id, "offset": offset, "newTitle": new_title},
    )


def judge_beat_split(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`beat.split`（前端 `assessBeatSplit`）。"""
    payload, base = item["payload"], item["base"]
    intent = _split_intent(payload, "beatId", "newBeatId")
    preview = _preview_of(payload)
    if (
        intent is None
        or preview is None
        or not is_beat_structure(preview[0])
        or not is_beat_structure(preview[1])
        or not is_beat_structure(base)
    ):
        return _verdict("unrecognised")
    beat_id, new_beat_id, offset, new_title = intent
    holder = _beat_holder(work, beat_id)
    if holder is None:
        return _verdict("missing")
    return _structure_verdict(
        beat_structure_now(work, str(holder["id"]), [beat_id]),
        base,
        {"to": "beatSplit", "beatId": beat_id, "newBeatId": new_beat_id, "offset": offset, "newTitle": new_title},
    )


def judge_chapter_merge(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`chapter.merge`（前端 `assessChapterMerge`）。"""
    payload, base = item["payload"], item["base"]
    intent = _merge_intent(payload, "chapterIds", "keepChapterId")
    preview = _preview_of(payload)
    if (
        intent is None
        or preview is None
        or not is_chapter_structure(preview[0])
        or not is_chapter_structure(preview[1])
        or not is_chapter_structure(base)
    ):
        return _verdict("unrecognised")
    chapter_ids, keep_id = intent
    if any(_find(work.get("chapters"), cid) is None for cid in chapter_ids):
        return _verdict("missing")
    return _structure_verdict(
        chapter_structure_now(work, chapter_ids),
        base,
        {"to": "chapterMerge", "chapterIds": chapter_ids, "keepChapterId": keep_id},
    )


def judge_beat_merge(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """`beat.merge`（前端 `assessBeatMerge`）。"""
    payload, base = item["payload"], item["base"]
    intent = _merge_intent(payload, "beatIds", "keepBeatId")
    preview = _preview_of(payload)
    if (
        intent is None
        or preview is None
        or not is_beat_structure(preview[0])
        or not is_beat_structure(preview[1])
        or not is_beat_structure(base)
    ):
        return _verdict("unrecognised")
    beat_ids, keep_id = intent
    first = _beat_holder(work, beat_ids[0])
    if first is None or any(_beat_holder(work, bid) is None for bid in beat_ids):
        return _verdict("missing")
    return _structure_verdict(
        beat_structure_now(work, str(first["id"]), beat_ids),
        base,
        {"to": "beatMerge", "beatIds": beat_ids, "keepBeatId": keep_id},
    )


JUDGES: dict[str, Callable[[Mapping[str, Any], Mapping[str, Any]], Verdict]] = {
    "chapter.split": judge_chapter_split,
    "chapter.merge": judge_chapter_merge,
    "beat.split": judge_beat_split,
    "beat.merge": judge_beat_merge,
}

OUTCOMES: dict[str, frozenset[str]] = {
    kind: frozenset({"unrecognised", "missing", "drifted", "ready"}) for kind in JUDGES
}


# ---------------------------------------------------------------------------
# 写（同一个写事务里核对 `expected_before`，对不上抛 `BaseChanged`）
# ---------------------------------------------------------------------------

def _write_chapter_split(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> Receipt:
    chapter_id = str(apply["chapterId"])
    new_chapter_id = str(apply["newChapterId"])
    expected = chapter_structure_now(work, [chapter_id])
    if expected is None:
        raise BaseChanged(["structure"], {})
    done = manuscript_structure.split_chapter(
        package, chapter_id, int(apply["offset"]), new_chapter_id, str(apply["newTitle"]),
        expected_before=expected,
    )
    return {"createdId": new_chapter_id, "tombstoneId": None, "structure": {"before": done["before"], "after": done["after"]}}


def _write_chapter_merge(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> Receipt:
    chapter_ids = [str(cid) for cid in apply["chapterIds"]]
    expected = chapter_structure_now(work, chapter_ids)
    if expected is None:
        raise BaseChanged(["structure"], {})
    done = manuscript_structure.merge_chapters(
        package, chapter_ids, str(apply["keepChapterId"]), expected_before=expected,
    )
    return {"createdId": None, "tombstoneId": None, "structure": {"before": done["before"], "after": done["after"]}}


def _write_beat_split(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> Receipt:
    beat_id = str(apply["beatId"])
    new_beat_id = str(apply["newBeatId"])
    holder = _beat_holder(work, beat_id)
    if holder is None:
        raise BaseChanged(["structure"], {})
    expected = beat_structure_now(work, str(holder["id"]), [beat_id])
    if expected is None:
        raise BaseChanged(["structure"], {})
    expected_text = holder.get("text") if isinstance(holder.get("text"), str) else None
    done = manuscript_structure.split_beat(
        package, beat_id, int(apply["offset"]), new_beat_id, str(apply["newTitle"]),
        expected_before=expected, expected_text=expected_text,
    )
    return {"createdId": new_beat_id, "tombstoneId": None, "structure": {"before": done["before"], "after": done["after"]}}


def _write_beat_merge(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> Receipt:
    beat_ids = [str(bid) for bid in apply["beatIds"]]
    first = _beat_holder(work, beat_ids[0])
    if first is None:
        raise BaseChanged(["structure"], {})
    expected = beat_structure_now(work, str(first["id"]), beat_ids)
    if expected is None:
        raise BaseChanged(["structure"], {})
    done = manuscript_structure.merge_beats(
        package, beat_ids, str(apply["keepBeatId"]), expected_before=expected,
    )
    return {"createdId": None, "tombstoneId": None, "structure": {"before": done["before"], "after": done["after"]}}


WRITES: dict[str, Write] = {
    "chapter.split": _write_chapter_split,
    "chapter.merge": _write_chapter_merge,
    "beat.split": _write_beat_split,
    "beat.merge": _write_beat_merge,
}


# ---------------------------------------------------------------------------
# 采纳记录（逐字同前端 `applicationOf` + `contracts/change-applications.json`）
# ---------------------------------------------------------------------------

def _is_chapter_shaped(value: Any) -> bool:
    return isinstance(value, Mapping) and "siblings" in value


def _structure_pair(receipt: Mapping[str, Any], *, chapter: bool) -> tuple[Mapping[str, Any], Mapping[str, Any]] | None:
    change = receipt.get("structure")
    if not isinstance(change, Mapping):
        return None
    before, after = change.get("before"), change.get("after")
    if not isinstance(before, Mapping) or not isinstance(after, Mapping):
        return None
    if chapter:
        if not (_is_chapter_shaped(before) and _is_chapter_shaped(after)):
            return None
    elif _is_chapter_shaped(before) or _is_chapter_shaped(after):
        return None
    return before, after


def _chapter_split_recorded(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                            receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    pair = _structure_pair(receipt, chapter=True)
    if pair is None:
        return None
    return {
        "kind": "chapterSplit",
        "chapterId": apply["chapterId"],
        "newChapterId": apply["newChapterId"],
        "offset": apply["offset"],
        "newTitle": apply["newTitle"],
        "before": pair[0],
        "after": pair[1],
    }


def _beat_split_recorded(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                         receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    pair = _structure_pair(receipt, chapter=False)
    if pair is None:
        return None
    return {
        "kind": "beatSplit",
        "beatId": apply["beatId"],
        "newBeatId": apply["newBeatId"],
        "offset": apply["offset"],
        "newTitle": apply["newTitle"],
        "before": pair[0],
        "after": pair[1],
    }


def _chapter_merge_recorded(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                            receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    pair = _structure_pair(receipt, chapter=True)
    if pair is None:
        return None
    return {
        "kind": "chapterMerge",
        "chapterIds": list(apply["chapterIds"]),
        "keepChapterId": apply["keepChapterId"],
        "before": pair[0],
        "after": pair[1],
    }


def _beat_merge_recorded(apply: Mapping[str, Any], before: Mapping[str, Any], after: Mapping[str, Any],
                         receipt: Mapping[str, Any]) -> dict[str, Any] | None:
    pair = _structure_pair(receipt, chapter=False)
    if pair is None:
        return None
    return {
        "kind": "beatMerge",
        "beatIds": list(apply["beatIds"]),
        "keepBeatId": apply["keepBeatId"],
        "before": pair[0],
        "after": pair[1],
    }


RECORDERS: dict[str, Callable[[Mapping[str, Any], Mapping[str, Any], Mapping[str, Any], Mapping[str, Any]], dict[str, Any] | None]] = {
    "chapterSplit": _chapter_split_recorded,
    "beatSplit": _beat_split_recorded,
    "chapterMerge": _chapter_merge_recorded,
    "beatMerge": _beat_merge_recorded,
}


# ---------------------------------------------------------------------------
# 撤回判定（逐行照前端 `assessUndo`）
# ---------------------------------------------------------------------------

UNDO_KINDS: dict[str, str] = {
    "chapterSplit": "chapter.split",
    "beatSplit": "beat.split",
    "chapterMerge": "chapter.merge",
    "beatMerge": "beat.merge",
}


def assess_undo(
    item: Mapping[str, Any],
    application: Mapping[str, Any],
    conn: sqlite3.Connection,
    tombstone: Mapping[str, Any] | None,
    work: Mapping[str, Any],
) -> dict[str, Any]:
    """四类拆合的撤回判定：严格比对现状与 `application.after`，合并类另核被并掉的章 / 节拍全书不存在。"""
    del conn, tombstone
    kind = str(application["kind"])
    after = application["after"]
    before = application["before"]
    revert_apply = {"to": "restoreStructure", "itemId": item["id"], "after": after}

    if kind == "chapterSplit":
        current = chapter_structure_now(work, [str(row["id"]) for row in after["chapters"]])
        return _revertible(revert_apply) if current is not None and same_structure(current, after) else _modified()

    if kind == "beatSplit":
        current = beat_structure_now(work, str(after["chapterId"]), [str(application["beatId"]), str(application["newBeatId"])])
        return _revertible(revert_apply) if current is not None and same_structure(current, after) else _modified()

    if kind == "chapterMerge":
        kept_now = chapter_structure_now(work, [str(application["keepChapterId"])])
        kept_same = kept_now is not None and same_structure(kept_now, after)
        kept_ids = {str(row["id"]) for row in after["chapters"]}
        merged_ids = [str(row["id"]) for row in before["chapters"] if str(row["id"]) not in kept_ids]
        existing = {row.get("id") for row in _rows(work.get("chapters"))}
        return _revertible(revert_apply) if kept_same and all(cid not in existing for cid in merged_ids) else _modified()

    if kind == "beatMerge":
        kept_now = beat_structure_now(work, str(after["chapterId"]), [str(application["keepBeatId"])])
        kept_same = kept_now is not None and same_structure(kept_now, after)
        keep_id = str(application["keepBeatId"])
        merged_ids = [str(bid) for bid in application["beatIds"] if str(bid) != keep_id]
        existing = {beat.get("id") for chapter in _rows(work.get("chapters")) for beat in _rows(chapter.get("beats"))}
        return _revertible(revert_apply) if kept_same and all(bid not in existing for bid in merged_ids) else _modified()

    return _modified()


# ---------------------------------------------------------------------------
# 回给模型的那一句、「…已经不在了」前面那半句
# ---------------------------------------------------------------------------

TARGET_NOUNS: dict[str, str] = {
    "chapter.split": "要拆的那一章",
    "chapter.merge": "要合并的那几章",
    "beat.split": "要拆的那个节拍",
    "beat.merge": "要合并的那几个节拍",
}


def _kept_title(kind: str, item: Mapping[str, Any] | None, work: Mapping[str, Any] | None) -> str:
    payload = (item or {}).get("payload")
    base = (item or {}).get("base")
    if not isinstance(payload, Mapping):
        return ""
    if kind == "chapter.merge":
        keep_id = _str(payload, "keepChapterId")
        if not keep_id:
            return ""
        now = _find((work or {}).get("chapters"), keep_id)
        if now is not None and isinstance(now.get("title"), str) and now["title"]:
            return str(now["title"])
        if isinstance(base, Mapping):
            was = _find(base.get("chapters"), keep_id)
            if was is not None and isinstance(was.get("title"), str):
                return str(was["title"])
        return ""
    keep_id = _str(payload, "keepBeatId")
    if not keep_id:
        return ""
    for chapter in _rows((work or {}).get("chapters")):
        now = _find(chapter.get("beats"), keep_id)
        if now is not None and isinstance(now.get("title"), str) and now["title"]:
            return str(now["title"])
    if isinstance(base, Mapping):
        was = _find(base.get("beats"), keep_id)
        if was is not None and isinstance(was.get("title"), str):
            return str(was["title"])
    return ""


def adopted_line(kind: str, title: str, item: Mapping[str, Any] | None, work: Mapping[str, Any] | None) -> str | None:
    """后端采纳成了回给模型的那一句（同 `agent._adopted_line` 风格：做了什么、能撤回）；不归这里的回 `None`。"""
    if kind not in WRITES:
        return None
    payload = (item or {}).get("payload")
    payload = payload if isinstance(payload, Mapping) else {}
    if kind == "chapter.split":
        new_title = str(payload.get("newTitle") or "").strip()
        what = f"把章节「{title}」拆出新章「{new_title}」" if new_title else f"拆开了章节「{title}」"
        return f"已采纳：{what}（能撤回）"
    if kind == "chapter.merge":
        kept = _kept_title(kind, item, work)
        what = f"把章节「{title}」合并为「{kept}」" if kept else f"合并了章节「{title}」"
        return f"已采纳：{what}（能撤回）"
    if kind == "beat.split":
        new_title = str(payload.get("newTitle") or "").strip()
        what = f"把节拍「{title}」拆出新节拍「{new_title}」" if new_title else f"拆开了节拍「{title}」"
        return f"已采纳：{what}（能撤回）"
    kept = _kept_title(kind, item, work)
    what = f"把节拍「{title}」合并为「{kept}」" if kept else f"合并了节拍「{title}」"
    return f"已采纳：{what}（能撤回）"
