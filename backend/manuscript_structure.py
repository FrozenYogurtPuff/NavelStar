"""Stable manuscript row shapes shared by tombstone capture and restoration."""
from __future__ import annotations

import sqlite3
from collections.abc import Mapping
from copy import deepcopy
from itertools import pairwise
from typing import Any

from .base_check import BaseChanged
from .plan import StructureRuleError, _validate_id
from .storage import NotFoundError, PackageError, normalize_chapter_title


class StructureModified(Exception):
    """The adopted structure no longer matches the work and cannot be restored."""

    def __init__(self, *reasons: str) -> None:
        self.reasons = list(reasons) or ["structure changed"]
        super().__init__(*self.reasons)


def chapter_row(row: Mapping[str, Any], *, for_storage: bool = False) -> dict[str, Any]:
    """Translate one chapter between SQLite columns and the ChapterRow contract."""
    if for_storage:
        return {
            "id": row["id"],
            "volume_id": row["volumeId"],
            "position": row["position"],
            "title": row["title"],
            "text": row["text"],
            "outline": row["outline"],
            "time_point_id": row["timePointId"],
        }
    return {
        "id": row["id"],
        "volumeId": row["volume_id"],
        "position": row["position"],
        "title": row["title"],
        "text": row["text"],
        "outline": row["outline"],
        "timePointId": row["time_point_id"],
    }


def beat_row(row: Mapping[str, Any], *, for_storage: bool = False) -> dict[str, Any]:
    """Translate one beat between SQLite columns and the eight-field BeatRow contract."""
    if for_storage:
        return {
            "id": row["id"],
            "chapter_id": row["chapterId"],
            "position": row["position"],
            "title": row["title"],
            "range_start": row["rangeStart"],
            "range_end": row["rangeEnd"],
            "color": row["color"],
            "tail_following": int(bool(row["tailFollowing"])),
        }
    return {
        "id": row["id"],
        "chapterId": row["chapter_id"],
        "position": row["position"],
        "title": row["title"],
        "rangeStart": row["range_start"],
        "rangeEnd": row["range_end"],
        "color": row["color"],
        "tailFollowing": bool(row["tail_following"]),
    }


def text_ref_row(row: Mapping[str, Any], *, for_storage: bool = False) -> dict[str, Any]:
    """Translate one text reference between SQLite columns and TextRefRow."""
    if for_storage:
        return {
            "id": row["id"],
            "node_id": row["nodeId"],
            "position": row["position"],
            "from_chapter_id": row["fromChapterId"],
            "from_beat_id": row["fromBeatId"],
            "to_chapter_id": row["toChapterId"],
            "to_beat_id": row["toBeatId"],
            "time_point_id": row["timePointId"],
        }
    return {
        "id": row["id"],
        "nodeId": row["node_id"],
        "position": row["position"],
        "fromChapterId": row["from_chapter_id"],
        "fromBeatId": row["from_beat_id"],
        "toChapterId": row["to_chapter_id"],
        "toBeatId": row["to_beat_id"],
        "timePointId": row["time_point_id"],
    }


# 合章时两章之间补的那一个换行、被并那几章的章纲接在保留那一章后面用的分隔（EXP-BATCH4 P3；合同 contracts/structure-ops.json 的 chapterMerge）。
MERGE_TEXT_JOINER = "\n"
MERGE_OUTLINE_JOINER = "\n"


def utf16_len(text: str) -> int:
    """Offsets belong to the frontend: supplementary characters occupy two units."""
    return len(text.encode("utf-16-le")) // 2


def utf16_slice(text: str, start: int, end: int) -> str:
    """UTF-16 偏移 [start, end) 那一段（节拍范围存的是前端的偏移）。切在代理对中间的那半个字换成替换符：两边同样切、同样换，照样比得上。"""
    return text.encode("utf-16-le")[start * 2:end * 2].decode("utf-16-le", errors="replace")


def _selected(rows: list[dict[str, Any]], ids: list[str], label: str) -> list[dict[str, Any]]:
    by_id = {row["id"]: row for row in rows}
    if any(entity_id not in by_id for entity_id in ids):
        raise NotFoundError(f"no such {label}")
    return [by_id[entity_id] for entity_id in ids]


def capture_chapter_structure(conn: sqlite3.Connection, chapter_ids: list[str]) -> dict[str, Any]:
    """Read the participating rows, but retain the entire sibling order."""
    chapters = [chapter_row(dict(row)) for row in conn.execute("SELECT * FROM chapter ORDER BY position, id")]
    chosen = _selected(chapters, chapter_ids, "chapter")
    if not chosen:
        raise StructureRuleError("too_few")
    volume = chosen[0]["volumeId"]
    if any(row["volumeId"] != volume for row in chosen):
        raise StructureRuleError("not_same_group")
    chosen.sort(key=lambda row: row["position"])
    ids = {row["id"] for row in chosen}
    ranks = {row["id"]: index for index, row in enumerate(chosen)}
    beats = [beat_row(dict(row)) for row in conn.execute("SELECT * FROM beat ORDER BY position, id") if row["chapter_id"] in ids]
    beats.sort(key=lambda row: (ranks[row["chapterId"]], row["position"]))
    refs = [text_ref_row(dict(row)) for row in conn.execute("SELECT * FROM text_ref ORDER BY id") if row["from_chapter_id"] in ids or row["to_chapter_id"] in ids]
    return {"volumeId": volume, "siblings": [row["id"] for row in chapters if row["volumeId"] == volume], "chapters": chosen, "beats": beats, "textRefs": refs}


def capture_beat_structure(conn: sqlite3.Connection, chapter_id: str, beat_ids: list[str]) -> dict[str, Any]:
    if conn.execute("SELECT 1 FROM chapter WHERE id=?", (chapter_id,)).fetchone() is None:
        raise NotFoundError("no such chapter")
    all_beats = [beat_row(dict(row)) for row in conn.execute("SELECT * FROM beat ORDER BY position, id")]
    chosen = _selected(all_beats, beat_ids, "beat")
    if any(row["chapterId"] != chapter_id for row in chosen):
        raise StructureRuleError("not_same_chapter")
    ids = set(beat_ids)
    refs = [text_ref_row(dict(row)) for row in conn.execute("SELECT * FROM text_ref ORDER BY id") if row["from_beat_id"] in ids or row["to_beat_id"] in ids]
    return {"chapterId": chapter_id, "beats": [row for row in all_beats if row["chapterId"] == chapter_id], "textRefs": refs}


def _split_text(text: str, offset: int) -> tuple[str, str]:
    if isinstance(offset, bool) or not isinstance(offset, int) or not 0 < offset < utf16_len(text):
        raise StructureRuleError("offset_out_of_range")
    raw = text.encode("utf-16-le")
    try:
        return raw[:offset * 2].decode("utf-16-le"), raw[offset * 2:].decode("utf-16-le")
    except UnicodeDecodeError:
        raise StructureRuleError("offset_splits_surrogate") from None


def _new_id(entity_id: str, occupied: list[str]) -> None:
    # Reuse the write layer's ULID rule; no second regular expression to drift.
    from .plan import PlanConstraintError

    try:
        _validate_id(entity_id)
    except PlanConstraintError:
        raise StructureRuleError("invalid_id") from None
    if entity_id in occupied:
        # Local import avoids manuscript -> structure -> manuscript at module load.
        from .manuscript import DuplicateIdError

        raise DuplicateIdError("id already exists")


def _split_title(title: str, *, chapter: bool) -> str:
    value = normalize_chapter_title(title) if chapter else title.strip()
    if not value:
        raise StructureRuleError("title_blank")
    if chapter and normalize_chapter_title(value) != value:
        raise StructureRuleError("title_unstable")
    return value


def _merge_ids(ids: list[str], keep_id: str) -> None:
    if len(ids) < 2:
        raise StructureRuleError("too_few")
    if len(set(ids)) != len(ids):
        raise StructureRuleError("duplicate_ids")
    if keep_id not in ids:
        raise StructureRuleError("keep_not_in_group")


def _adjacent(order: list[str], ids: list[str]) -> int:
    start = order.index(ids[0])
    if order[start:start + len(ids)] != ids:
        raise StructureRuleError("not_adjacent_in_order")
    return start


def _renumber(rows: list[dict[str, Any]]) -> None:
    for position, row in enumerate(rows):
        row["position"] = position


# 拆章拆在一个节拍中间时，下半那一段节拍的名字（作者 11-12 拆章重做，CONTROL 补定「上半留原名，下半叫「{原节拍名}（续）」」）。
CONTINUED_BEAT_SUFFIX = "（续）"


def _crossing_beat(beats: list[dict[str, Any]], offset: int) -> dict[str, Any] | None:
    """范围跨过 `offset` 的那一拍（起点在它前面、终点在它后面）。同一章的节拍范围不重叠（`manuscript._validate_no_overlap`），至多一拍。"""
    return next((beat for beat in beats if beat["rangeStart"] is not None and beat["rangeStart"] < offset < beat["rangeEnd"]), None)


def _paragraph_split(text: str, offset: int) -> tuple[str, str]:
    """拆章只拆在两段之间（CONTROL 11-12 补定：想从一段中间拆，作者自己先回车）：`offset` 前一个字是换行，否则 `not_paragraph_start`（422）。"""
    left, right = _split_text(text, offset)
    if not left.endswith("\n"):
        raise StructureRuleError("not_paragraph_start")
    return left, right


def _split_crossing_beat(after: dict[str, Any], chapter: Mapping[str, Any], offset: int, new_beat_id: str | None) -> None:
    """拆在一个节拍中间：带了 `new_beat_id` 就把那一拍在 `offset` 拆成两段（`plan_beat_split` 那一套：上半留原名、`tailFollowing` 关掉，下半
    「{原名}（续）」接着原来的颜色和 `tailFollowing`，「到这一拍」的对应正文跟着去下半），改在 `after` 上；没带照旧 `beat_crosses_offset`（422）——
    AI 提议拆章那一路（`agent_tools.propose_chapter_split`、按提议调 `POST /chapters/{id}/split`）不带，跨节拍照旧不收。~~跨节拍一律拦~~：作者自己拆
    （作者 11-12 拆章重做）前端每次都带一个新 id，用不上就不用。"""
    beat = _crossing_beat(after["beats"], offset)
    if beat is None:
        return
    if new_beat_id is None:
        raise StructureRuleError("beat_crosses_offset")
    split = plan_beat_split(
        {"chapterId": chapter["id"], "beats": after["beats"], "textRefs": after["textRefs"]},
        beat["id"], chapter["text"], offset, new_beat_id, f"{beat['title']}{CONTINUED_BEAT_SUFFIX}",
    )
    after["beats"], after["textRefs"] = split["beats"], split["textRefs"]


def plan_chapter_split(
    structure: dict[str, Any], offset: int, new_chapter_id: str, new_title: str, *, new_beat_id: str | None = None,
) -> dict[str, Any]:
    after = deepcopy(structure)
    current = after["chapters"][0]
    left, right = _paragraph_split(current["text"], offset)
    _split_crossing_beat(after, current, offset, new_beat_id)
    title = _split_title(new_title, chapter=True)
    _new_id(new_chapter_id, after["siblings"])
    current["text"] = left
    at = after["siblings"].index(current["id"])
    after["siblings"].insert(at + 1, new_chapter_id)
    current["position"] = at
    new = {**current, "id": new_chapter_id, "position": at + 1, "title": title, "text": right, "outline": ""}
    after["chapters"] = [current, new]
    moved, staying = [], []
    for beat in after["beats"]:
        if beat["rangeStart"] is not None and beat["rangeStart"] >= offset:
            beat["chapterId"] = new_chapter_id
            beat["rangeStart"] -= offset
            beat["rangeEnd"] -= offset
            moved.append(beat)
        else:
            staying.append(beat)
    _renumber(staying)
    _renumber(moved)
    after["beats"] = staying + moved
    moved_ids = {beat["id"] for beat in moved}
    for ref in after["textRefs"]:
        for end in ("from", "to"):
            if ref[f"{end}BeatId"] in moved_ids:
                ref[f"{end}ChapterId"] = new_chapter_id
        # 「到章尾」那一端（to 是这一章、没有节拍）：章尾现在是新章的章尾，跟着去（EXP-BATCH3 单 10 · T4）。~~只挪落在挪走的节拍上的那一端~~：整章引用
        # 拆完丢了后半章；「从挪走的那一拍到章尾」成了 (新章, 那一拍) → (这一章, 章尾)，头尾反了，前端两头取并集、盖到从没引用过的字。「从章首」那一端
        # （from 是这一章、没有节拍）照旧留在前半章。
        if ref["toChapterId"] == current["id"] and ref["toBeatId"] is None:
            ref["toChapterId"] = new_chapter_id
    return after


def _delete_created_beats(conn: sqlite3.Connection, before_beats: list[dict[str, Any]], after_beats: list[dict[str, Any]]) -> None:
    """撤销时删掉那一下新拆出来的节拍（`after` 里有、`before` 里没有的）。还指着它的对应正文：书在那之后被动过，前面整份比 `after` 已经挡住了，
    这里再挡一道（写错了宁可整笔回滚）。"""
    kept = {beat["id"] for beat in before_beats}
    created = [beat["id"] for beat in after_beats if beat["id"] not in kept]
    for beat_id in created:
        if conn.execute("SELECT 1 FROM text_ref WHERE from_beat_id=? OR to_beat_id=? LIMIT 1", (beat_id, beat_id)).fetchone() is not None:
            raise RuntimeError(f"beat still has text references: {beat_id}")
    conn.executemany("DELETE FROM beat WHERE id=?", [(beat_id,) for beat_id in created])


def restore_chapter_split(package_path: str, application: Mapping[str, Any]) -> dict[str, Any]:
    """Undo one adopted chapter split without allowing a stale overwrite."""
    from .plan import _bump, _write_package

    before = application["before"]
    after = application["after"]
    chapter_ids = [chapter["id"] for chapter in after["chapters"]]
    before_ids = {chapter["id"] for chapter in before["chapters"]}
    after_ids = set(chapter_ids)

    with _write_package(package_path) as conn:
        reasons: list[str] = []
        try:
            current = capture_chapter_structure(conn, chapter_ids)
        except NotFoundError:
            current_ids = {str(row[0]) for row in conn.execute("SELECT id FROM chapter")}
            reasons.extend(f"chapter missing: {chapter_id}" for chapter_id in chapter_ids if chapter_id not in current_ids)
            raise StructureModified(*reasons or ["chapter structure changed"])
        except StructureRuleError as exc:
            raise StructureModified(f"chapter structure changed: {exc}") from None
        if current != after:
            if current is not None:
                reasons.append("chapter structure changed")
            if not reasons:
                reasons.append("chapter structure changed")
            raise StructureModified(*reasons)

        new_ids = after_ids - before_ids
        siblings = before["siblings"]
        conn.executemany(
            "UPDATE chapter SET position=? WHERE id=?",
            [(-index - 1, chapter_id) for index, chapter_id in enumerate(siblings)],
        )
        beat_ids = [beat["id"] for beat in after["beats"]]
        conn.executemany(
            "UPDATE beat SET position=? WHERE id=?",
            [(-index - 1, beat_id) for index, beat_id in enumerate(beat_ids)],
        )
        conn.executemany(
            """UPDATE chapter
               SET volume_id=?, position=?, title=?, text=?, outline=?, time_point_id=?, version=version+1
               WHERE id=?""",
            [
                (
                    chapter["volumeId"], chapter["position"], chapter["title"], chapter["text"],
                    chapter["outline"], chapter["timePointId"], chapter["id"],
                )
                for chapter in before["chapters"]
            ],
        )
        conn.executemany(
            """UPDATE beat
               SET chapter_id=?, position=?, title=?, range_start=?, range_end=?, color=?, tail_following=?
               WHERE id=?""",
            [
                (
                    beat["chapterId"], beat["position"], beat["title"], beat["rangeStart"], beat["rangeEnd"],
                    beat["color"], int(beat["tailFollowing"]), beat["id"],
                )
                for beat in before["beats"]
            ],
        )
        conn.executemany(
            """UPDATE text_ref
               SET node_id=?, position=?, from_chapter_id=?, from_beat_id=?,
                   to_chapter_id=?, to_beat_id=?, time_point_id=?
               WHERE id=?""",
            [
                (
                    ref["nodeId"], ref["position"], ref["fromChapterId"], ref["fromBeatId"],
                    ref["toChapterId"], ref["toBeatId"], ref["timePointId"], ref["id"],
                )
                for ref in before["textRefs"]
            ],
        )
        # 拆在节拍中间时拆出来的「（续）」那一拍（`_split_crossing_beat`）：拆之前没有它，删掉；指着它的对应正文上面已经照 `before` 改回去了。
        _delete_created_beats(conn, before["beats"], after["beats"])
        for chapter_id in new_ids:
            if conn.execute("SELECT 1 FROM beat WHERE chapter_id=? LIMIT 1", (chapter_id,)).fetchone() is not None:
                raise RuntimeError(f"chapter still has beats: {chapter_id}")
            if conn.execute(
                "SELECT 1 FROM text_ref WHERE from_chapter_id=? OR to_chapter_id=? LIMIT 1",
                (chapter_id, chapter_id),
            ).fetchone() is not None:
                raise RuntimeError(f"chapter still has text references: {chapter_id}")
            conn.execute("DELETE FROM chapter WHERE id=?", (chapter_id,))
        conn.executemany(
            "UPDATE chapter SET position=? WHERE id=?",
            [(index, chapter_id) for index, chapter_id in enumerate(siblings)],
        )
        restored = capture_chapter_structure(conn, list(before_ids))
        if restored != before:
            raise RuntimeError("chapter split restore write mismatch")
        revision = _bump(conn)
        return {"revision": revision, "restored": restored}


def restore_chapter_merge(package_path: str, application: Mapping[str, Any]) -> dict[str, Any]:
    """Undo one adopted chapter merge without restoring a stale structure."""
    from .plan import _bump, _write_package

    before = application["before"]
    after = application["after"]
    keep_id = str(application["keepChapterId"])
    before_chapters = before["chapters"]
    before_ids = [chapter["id"] for chapter in before_chapters]
    after_ids = {chapter["id"] for chapter in after["chapters"]}
    removed_ids = [chapter_id for chapter_id in before_ids if chapter_id not in after_ids]

    with _write_package(package_path) as conn:
        try:
            current = capture_chapter_structure(conn, [keep_id])
        except NotFoundError:
            raise StructureModified(f"chapter missing: {keep_id}") from None
        if current != after:
            raise StructureModified("chapter structure changed")
        for chapter_id in removed_ids:
            if conn.execute("SELECT 1 FROM chapter WHERE id=?", (chapter_id,)).fetchone() is not None:
                raise StructureModified(f"chapter exists again: {chapter_id}")

        siblings = before["siblings"]
        conn.executemany(
            "UPDATE chapter SET position=? WHERE id=?",
            [(-index - 1, chapter_id) for index, chapter_id in enumerate(siblings)],
        )
        beat_ids = [beat["id"] for beat in before["beats"]]
        conn.executemany(
            "UPDATE beat SET position=? WHERE id=?",
            [(-index - 1, beat_id) for index, beat_id in enumerate(beat_ids)],
        )
        conn.executemany(
            """UPDATE chapter
               SET volume_id=?, position=?, title=?, text=?, outline=?, time_point_id=?, version=?
               WHERE id=?""",
            [
                (
                    chapter["volumeId"], chapter["position"], chapter["title"], chapter["text"],
                    chapter["outline"], chapter["timePointId"],
                    int(conn.execute("SELECT version FROM chapter WHERE id=?", (chapter["id"],)).fetchone()[0])
                    + (1 if chapter["id"] == keep_id and current["chapters"][0]["text"] != chapter["text"] else 0),
                    chapter["id"],
                )
                for chapter in before_chapters
                if chapter["id"] == keep_id
            ],
        )
        conn.executemany(
            "INSERT INTO chapter(id, volume_id, position, title, text, outline, time_point_id, version) "
            "VALUES(?,?,?,?,?,?,?,0)",
            [
                (
                    chapter["id"], chapter["volumeId"], -len(siblings) - index - 1,
                    chapter["title"], chapter["text"], chapter["outline"], chapter["timePointId"],
                )
                for index, chapter in enumerate(before_chapters)
                if chapter["id"] in removed_ids
            ],
        )
        conn.executemany(
            """UPDATE beat
               SET chapter_id=?, position=?, title=?, range_start=?, range_end=?, color=?, tail_following=?
               WHERE id=?""",
            [
                (
                    beat["chapterId"], beat["position"], beat["title"], beat["rangeStart"], beat["rangeEnd"],
                    beat["color"], int(beat["tailFollowing"]), beat["id"],
                )
                for beat in before["beats"]
            ],
        )
        conn.executemany(
            """UPDATE text_ref
               SET node_id=?, position=?, from_chapter_id=?, from_beat_id=?,
                   to_chapter_id=?, to_beat_id=?, time_point_id=?
               WHERE id=?""",
            [
                (
                    ref["nodeId"], ref["position"], ref["fromChapterId"], ref["fromBeatId"],
                    ref["toChapterId"], ref["toBeatId"], ref["timePointId"], ref["id"],
                )
                for ref in before["textRefs"]
            ],
        )
        conn.executemany(
            "UPDATE chapter SET position=? WHERE id=?",
            [(index, chapter_id) for index, chapter_id in enumerate(siblings)],
        )
        restored = capture_chapter_structure(conn, before_ids)
        if restored != before:
            raise RuntimeError("chapter merge restore write mismatch")
        revision = _bump(conn)
        return {"revision": revision, "restored": restored}


def restore_beat_split(package_path: str, application: Mapping[str, Any]) -> dict[str, Any]:
    """Undo one adopted beat split without overwriting later edits."""
    from .plan import _bump, _write_package

    before = application["before"]
    after = application["after"]
    chapter_id = str(after["chapterId"])
    beat_id = str(application["beatId"])
    new_beat_id = str(application["newBeatId"])

    with _write_package(package_path) as conn:
        try:
            current = capture_beat_structure(conn, chapter_id, [beat_id, new_beat_id])
        except NotFoundError:
            reasons: list[str] = []
            if conn.execute("SELECT 1 FROM chapter WHERE id=?", (chapter_id,)).fetchone() is None:
                reasons.append(f"chapter missing: {chapter_id}")
            present_beats = {
                str(row[0])
                for row in conn.execute(
                    "SELECT id FROM beat WHERE id IN (?, ?)", (beat_id, new_beat_id)
                )
            }
            reasons.extend(
                f"beat missing: {missing_id}"
                for missing_id in (beat_id, new_beat_id)
                if missing_id not in present_beats
            )
            raise StructureModified(*reasons or ["beat structure changed"])
        except StructureRuleError as exc:
            raise StructureModified(f"beat structure changed: {exc}") from None
        if current != after:
            raise StructureModified("beat structure changed")

        before_beats = list(before["beats"])
        conn.executemany(
            "UPDATE beat SET position=? WHERE id=?",
            [(-index - 1, beat["id"]) for index, beat in enumerate(current["beats"])],
        )
        original = next((beat for beat in before_beats if beat["id"] == beat_id), None)
        if original is None:
            raise StructureModified("original beat missing")
        conn.execute(
            """UPDATE beat
               SET chapter_id=?, position=?, title=?, range_start=?, range_end=?, color=?, tail_following=?
               WHERE id=?""",
            (
                original["chapterId"], original["position"], original["title"], original["rangeStart"],
                original["rangeEnd"], original["color"], int(original["tailFollowing"]), beat_id,
            ),
        )
        conn.executemany(
            """UPDATE text_ref
               SET node_id=?, position=?, from_chapter_id=?, from_beat_id=?,
                   to_chapter_id=?, to_beat_id=?, time_point_id=?
               WHERE id=?""",
            [
                (
                    ref["nodeId"], ref["position"], ref["fromChapterId"], ref["fromBeatId"],
                    ref["toChapterId"], ref["toBeatId"], ref["timePointId"], ref["id"],
                )
                for ref in before["textRefs"]
            ],
        )
        if conn.execute(
            "SELECT 1 FROM text_ref WHERE from_beat_id=? OR to_beat_id=? LIMIT 1",
            (new_beat_id, new_beat_id),
        ).fetchone() is not None:
            raise RuntimeError(f"beat still has text references: {new_beat_id}")
        conn.execute("DELETE FROM beat WHERE id=?", (new_beat_id,))
        conn.executemany(
            "UPDATE beat SET position=? WHERE id=?",
            [(index, beat["id"]) for index, beat in enumerate(before_beats)],
        )
        restored = capture_beat_structure(conn, chapter_id, [beat_id])
        if restored != before:
            raise RuntimeError("beat split restore write mismatch")
        revision = _bump(conn)
        return {"revision": revision, "restored": restored}


def restore_beat_merge(package_path: str, application: Mapping[str, Any]) -> dict[str, Any]:
    """Undo one adopted beat merge without overwriting later edits."""
    from .plan import _bump, _write_package

    before = application["before"]
    after = application["after"]
    chapter_id = str(after["chapterId"])
    beat_ids = [str(beat_id) for beat_id in application["beatIds"]]
    keep_id = str(application["keepBeatId"])
    removed_ids = [beat_id for beat_id in beat_ids if beat_id != keep_id]

    with _write_package(package_path) as conn:
        try:
            current = capture_beat_structure(conn, chapter_id, [keep_id])
        except (NotFoundError, StructureRuleError):
            raise StructureModified("beat structure changed") from None
        if current != after:
            raise StructureModified("beat structure changed")
        for beat_id in removed_ids:
            if conn.execute("SELECT 1 FROM beat WHERE id=?", (beat_id,)).fetchone() is not None:
                raise StructureModified(f"beat exists again: {beat_id}")
        before_beats = list(before["beats"])
        conn.executemany(
            "UPDATE beat SET position=? WHERE id=?",
            [(-index - 1, beat["id"]) for index, beat in enumerate(current["beats"])],
        )
        conn.executemany(
            """INSERT INTO beat(
                   id, chapter_id, position, title, range_start, range_end, color, tail_following
               ) VALUES(?,?,?,?,?,?,?,?)""",
            [
                (
                    beat["id"], beat["chapterId"], -len(before_beats) - index - 1,
                    beat["title"], beat["rangeStart"], beat["rangeEnd"],
                    beat["color"], int(beat["tailFollowing"]),
                )
                for index, beat in enumerate(before_beats)
                if beat["id"] in removed_ids
            ],
        )
        original_keep = next((beat for beat in before_beats if beat["id"] == keep_id), None)
        if original_keep is None:
            raise StructureModified("original beat missing")
        conn.execute(
            """UPDATE beat
               SET chapter_id=?, position=?, title=?, range_start=?, range_end=?, color=?, tail_following=?
               WHERE id=?""",
            (
                original_keep["chapterId"], original_keep["position"], original_keep["title"],
                original_keep["rangeStart"], original_keep["rangeEnd"], original_keep["color"],
                int(original_keep["tailFollowing"]), keep_id,
            ),
        )
        conn.executemany(
            """UPDATE text_ref
               SET node_id=?, position=?, from_chapter_id=?, from_beat_id=?,
                   to_chapter_id=?, to_beat_id=?, time_point_id=?
               WHERE id=?""",
            [
                (
                    ref["nodeId"], ref["position"], ref["fromChapterId"], ref["fromBeatId"],
                    ref["toChapterId"], ref["toBeatId"], ref["timePointId"], ref["id"],
                )
                for ref in before["textRefs"]
            ],
        )
        conn.executemany(
            "UPDATE beat SET position=? WHERE id=?",
            [(beat["position"], beat["id"]) for beat in before_beats],
        )
        restored = capture_beat_structure(conn, chapter_id, beat_ids)
        if restored != before:
            raise RuntimeError("beat merge restore write mismatch")
        revision = _bump(conn)
        return {"revision": revision, "restored": restored}


def restore_structure(package_path: str, application: Mapping[str, Any]) -> dict[str, Any]:
    """按 `application["kind"]` 撤回一下拆 / 合（章、节拍各两种）：AI 采纳的撤回（`POST /change-items/{id}/restore-structure`）、作者自己拆合的撤回
    （`POST /chapters/structure-undo`，EXP-BATCH10 单 29）共用这一份，~~各写一份派发~~。书在那之后被动过抛 `StructureModified`。
    按名字现查那四个函数（不建表）：测试 monkeypatch 模块上的 `restore_chapter_split` 那几条要能打进来。"""
    kind = application["kind"]
    if kind == "beatSplit":
        return restore_beat_split(package_path, application)
    if kind == "beatMerge":
        return restore_beat_merge(package_path, application)
    if kind == "chapterMerge":
        return restore_chapter_merge(package_path, application)
    if kind == "chapterSplit":
        return restore_chapter_split(package_path, application)
    if kind == "chapterSplitIntoNext":
        return restore_split_into_next(package_path, application)
    raise ValueError(f"not a structure change: {kind}")


def _created_beat_id(before: Mapping[str, Any], after: Mapping[str, Any]) -> str | None:
    """那一下拆在节拍中间时新拆出来的那一拍（`after` 里有、`before` 里没有的）；没有是 `None`，多于一拍对不上（`not_this_change`）。"""
    existing = {beat["id"] for beat in before["beats"]}
    created = [beat["id"] for beat in after["beats"] if beat["id"] not in existing]
    if len(created) > 1:
        raise StructureRuleError("not_this_change")
    return created[0] if created else None


def chapter_change_application(kind: str, before: dict[str, Any], after: dict[str, Any]) -> dict[str, Any]:
    """作者自己拆章 / 合章之后撤回一步（EXP-BATCH10 单 29）：前端把拆 / 合那一下回包（`ChapterStructureChange`）里的 `before` / `after` 原样带回来，
    这里核两份是不是同一下拆 / 合的前后，对得上就拼成 `restore_structure` 要的那一份（合章补上 `keepChapterId`，就是 `after` 里剩下的那一章）。

    还原函数自己只核「书现在 == after」（`capture_chapter_structure` 整份比，章、节拍、对应正文、同卷的先后都在里面；拆出来的章不在了、合掉的章 id
    又有了也算）；`before` 它不核，是照着写回去的——AI 那一路的 `before` 是后端采纳时自己记的，这一路是前端送来的。所以这里照 `before` 把那一下
    再算一遍（同 `split_chapter` / `merge_chapters` 用的 `plan_chapter_split` / `plan_chapter_merge`），要和 `after` 一模一样：对不上（两份不是同一下、
    拆合对调、哪一格改过）抛 `StructureRuleError("not_this_change")`，422，一笔不写。"""
    try:
        if kind == "chapterSplit":
            if len(before["chapters"]) != 1 or len(after["chapters"]) != 2:
                raise StructureRuleError("not_this_change")
            kept, created = after["chapters"]
            planned = plan_chapter_split(
                before, utf16_len(kept["text"]), created["id"], created["title"], new_beat_id=_created_beat_id(before, after),
            )
            application = {"kind": kind, "before": before, "after": after}
        elif kind == "chapterSplitIntoNext":
            if len(before["chapters"]) != 2 or [row["id"] for row in before["chapters"]] != [row["id"] for row in after["chapters"]]:
                raise StructureRuleError("not_this_change")
            planned = plan_split_into_next(before, utf16_len(after["chapters"][0]["text"]), new_beat_id=_created_beat_id(before, after))
            application = {"kind": kind, "before": before, "after": after}
        elif kind == "chapterMerge":
            if len(before["chapters"]) < 2 or len(after["chapters"]) != 1:
                raise StructureRuleError("not_this_change")
            keep_id = after["chapters"][0]["id"]
            planned = plan_chapter_merge(before, [row["id"] for row in before["chapters"]], keep_id)
            application = {"kind": kind, "before": before, "after": after, "keepChapterId": keep_id}
        else:
            raise StructureRuleError("not_this_change")
    except (PackageError, ValueError):
        # 算那一下时撞上的规则（偏移出界、新章 id 在拆之前就有了（`DuplicateIdError`）、合的几章不挨着、章 id 不在 `before` 里……）都是
        # 「两份对不上」，不是这本书有什么不许。只算、不碰书，这里没有读写库会抛的错。
        raise StructureRuleError("not_this_change") from None
    if planned != after:
        raise StructureRuleError("not_this_change")
    return application


def _check_new_beat_id(conn: sqlite3.Connection, beats: list[dict[str, Any]], offset: int, new_beat_id: str | None) -> None:
    """拆在节拍中间、要用上 `new_beat_id` 时，全书查重（`plan_beat_split` 只查这一章的）：撞了 409 `duplicate_id`。用不上就不查。"""
    if new_beat_id is not None and _crossing_beat(beats, offset) is not None:
        _new_id(new_beat_id, [str(row[0]) for row in conn.execute("SELECT id FROM beat")])


def _write_beats(conn: sqlite3.Connection, before_beats: list[dict[str, Any]], planned_beats: list[dict[str, Any]]) -> None:
    """拆在节拍中间那几条路共用：先把参与的节拍挪到负的位置（UNIQUE(chapter_id, position)），新拆出来的那一拍 INSERT，其余照 `planned` 改
    章、范围、`tailFollowing`，最后每章按 `planned` 的先后编号。"""
    existing = {beat["id"] for beat in before_beats}
    conn.executemany("UPDATE beat SET position=? WHERE id=?", [(-i - 1, beat["id"]) for i, beat in enumerate(before_beats)])
    staging = -len(before_beats) - 1
    for beat in planned_beats:
        if beat["id"] in existing:
            conn.execute(
                "UPDATE beat SET chapter_id=?, title=?, range_start=?, range_end=?, color=?, tail_following=? WHERE id=?",
                (beat["chapterId"], beat["title"], beat["rangeStart"], beat["rangeEnd"], beat["color"], int(beat["tailFollowing"]), beat["id"]),
            )
            continue
        conn.execute(
            "INSERT INTO beat(id, chapter_id, position, title, range_start, range_end, color, tail_following) VALUES(?,?,?,?,?,?,?,?)",
            (beat["id"], beat["chapterId"], staging, beat["title"], beat["rangeStart"], beat["rangeEnd"], beat["color"], int(beat["tailFollowing"])),
        )
        staging -= 1
    for chapter in dict.fromkeys(beat["chapterId"] for beat in planned_beats):
        rows = [beat for beat in planned_beats if beat["chapterId"] == chapter]
        conn.executemany("UPDATE beat SET position=? WHERE id=?", [(beat["position"], beat["id"]) for beat in rows])


def split_chapter(
    package_path: str,
    chapter_id: str,
    offset: int,
    new_chapter_id: str,
    new_title: str,
    new_beat_id: str | None = None,
    *,
    expected_before: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Apply a planned chapter split atomically and verify the persisted result.

    `expected_before`（第 6 批 order-adopt-b6）：采纳写前核对写事务里的现状与判定读的那一份一致，不一致抛 `BaseChanged`、一笔不写；
    作者手工拆章不传，行为照旧。"""
    from .plan import _bump, _write_package

    with _write_package(package_path) as conn:
        try:
            before = capture_chapter_structure(conn, [chapter_id])
        except (NotFoundError, StructureRuleError):
            if expected_before is not None:
                raise BaseChanged(["structure"], {}) from None
            raise
        if expected_before is not None and before != expected_before:
            raise BaseChanged(["structure"], {})
        _new_id(
            new_chapter_id,
            [str(row[0]) for row in conn.execute("SELECT id FROM chapter")],
        )
        _check_new_beat_id(conn, before["beats"], offset, new_beat_id)
        planned = plan_chapter_split(before, offset, new_chapter_id, new_title, new_beat_id=new_beat_id)
        original = planned["chapters"][0]
        created = planned["chapters"][1]
        siblings = before["siblings"]
        conn.executemany("UPDATE chapter SET position=? WHERE id=?", [(-i - 1, cid) for i, cid in enumerate(siblings)])
        conn.execute(
            "UPDATE chapter SET position=?, text=?, version=version+1 WHERE id=?",
            (original["position"], original["text"], chapter_id),
        )
        conn.execute(
            "INSERT INTO chapter(id, volume_id, position, title, text, outline, time_point_id, version) VALUES(?,?,?,?,?,?,?,0)",
            (created["id"], created["volumeId"], created["position"], created["title"], created["text"], created["outline"], created["timePointId"]),
        )
        conn.executemany("UPDATE chapter SET position=? WHERE id=?", [(i, cid) for i, cid in enumerate(planned["siblings"])])
        _write_beats(conn, before["beats"], planned["beats"])
        conn.executemany(
            "UPDATE text_ref SET from_chapter_id=?, from_beat_id=?, to_chapter_id=?, to_beat_id=? WHERE id=?",
            [(r["fromChapterId"], r["fromBeatId"], r["toChapterId"], r["toBeatId"], r["id"]) for r in planned["textRefs"]],
        )
        after = capture_chapter_structure(conn, [chapter_id, new_chapter_id])
        if after != planned:
            raise RuntimeError("chapter split write mismatch")
        revision = _bump(conn)
        return {"revision": revision, "before": before, "after": after}


def merge_chapters(
    package_path: str,
    chapter_ids: list[str],
    keep_id: str,
    *,
    expected_before: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Apply a planned adjacent chapter merge atomically and verify the result.

    `expected_before`（第 6 批 order-adopt-b6）：采纳写前核对写事务里的现状与判定读的那一份一致，不一致抛 `BaseChanged`、一笔不写。"""
    from .plan import _bump, _write_package

    with _write_package(package_path) as conn:
        try:
            before = capture_chapter_structure(conn, chapter_ids)
        except (NotFoundError, StructureRuleError):
            if expected_before is not None:
                raise BaseChanged(["structure"], {}) from None
            raise
        if expected_before is not None and before != expected_before:
            raise BaseChanged(["structure"], {})
        planned = plan_chapter_merge(before, chapter_ids, keep_id)
        siblings = before["siblings"]
        selected_ids = set(chapter_ids)
        deleted_ids = selected_ids - {keep_id}
        beat_ids = [beat["id"] for beat in before["beats"]]

        conn.executemany(
            "UPDATE chapter SET position=? WHERE id=?",
            [(-index - 1, chapter_id) for index, chapter_id in enumerate(siblings)],
        )
        conn.executemany(
            "UPDATE beat SET position=? WHERE id=?",
            [(-index - 1, beat_id) for index, beat_id in enumerate(beat_ids)],
        )
        kept = planned["chapters"][0]
        conn.execute(
            """UPDATE chapter
               SET position=?, title=?, text=?, outline=?, time_point_id=?, version=version+1
               WHERE id=?""",
            (
                kept["position"], kept["title"], kept["text"], kept["outline"],
                kept["timePointId"], keep_id,
            ),
        )
        conn.executemany(
            "UPDATE beat SET chapter_id=?, position=?, range_start=?, range_end=? WHERE id=?",
            [
                (beat["chapterId"], beat["position"], beat["rangeStart"], beat["rangeEnd"], beat["id"])
                for beat in planned["beats"]
            ],
        )
        # 节拍那两格也写：「章首 / 章尾」那一端会锚到那一章的第一拍 / 最后一拍（`plan_chapter_merge`，EXP-BATCH3 单 10 · T4）。
        conn.executemany(
            "UPDATE text_ref SET from_chapter_id=?, from_beat_id=?, to_chapter_id=?, to_beat_id=? WHERE id=?",
            [
                (ref["fromChapterId"], ref["fromBeatId"], ref["toChapterId"], ref["toBeatId"], ref["id"])
                for ref in planned["textRefs"]
            ],
        )
        for chapter_id in deleted_ids:
            if conn.execute("SELECT 1 FROM beat WHERE chapter_id=? LIMIT 1", (chapter_id,)).fetchone() is not None:
                raise RuntimeError(f"chapter still has beats: {chapter_id}")
            if conn.execute(
                "SELECT 1 FROM text_ref WHERE from_chapter_id=? OR to_chapter_id=? LIMIT 1",
                (chapter_id, chapter_id),
            ).fetchone() is not None:
                raise RuntimeError(f"chapter still has text references: {chapter_id}")
        conn.executemany("DELETE FROM chapter WHERE id=?", [(chapter_id,) for chapter_id in deleted_ids])
        conn.executemany(
            "UPDATE chapter SET position=? WHERE id=?",
            [(index, chapter_id) for index, chapter_id in enumerate(planned["siblings"])],
        )
        after = capture_chapter_structure(conn, [keep_id])
        if after != planned:
            raise RuntimeError("chapter merge write mismatch")
        revision = _bump(conn)
        return {"revision": revision, "before": before, "after": after}


# —— 拆分内容并入下一章（作者 11-12 拆章重做：「拆分内容并入下一章」）——————————————————————————————————————————————
# 拆分点之后的正文挪到**全书顺序**的下一章开头（可以是下一卷第一章，CONTROL 11-12 补定），一个事务：两章正文、节拍（挪过去的改章、改偏移，
# 下一章原有的整体后移）、对应正文跟着走。不增删章、不挪章。撤销走 `POST /chapters/structure-undo`（kind `chapterSplitIntoNext`）。

NO_NEXT_CHAPTER = "已是全书最后一章，没有下一章。"
# 全书顺序：同 `storage.load_work`（卷按卷的位置、没有卷的章排最后、卷里按章的位置），即前端 `buildNarrativeOrder`。
_BOOK_ORDER_SQL = (
    "SELECT c.id FROM chapter c LEFT JOIN volume v ON v.id = c.volume_id "
    "ORDER BY (v.position IS NULL), v.position, c.position, c.id"
)


class NoNextChapterError(PackageError):
    """全书最后一章没有下一章可以并入：409 `no_next_chapter`，`detail` 是 `NO_NEXT_CHAPTER` 那一句。"""

    def __init__(self) -> None:
        super().__init__(NO_NEXT_CHAPTER)


def next_chapter_id(conn: sqlite3.Connection, chapter_id: str) -> str | None:
    """全书顺序里紧挨在 `chapter_id` 后面的那一章；它是最后一章是 `None`；章不在 `NotFoundError`。"""
    order = [str(row[0]) for row in conn.execute(_BOOK_ORDER_SQL)]
    if chapter_id not in order:
        raise NotFoundError("no such chapter")
    at = order.index(chapter_id)
    return order[at + 1] if at + 1 < len(order) else None


def capture_chapter_pair(conn: sqlite3.Connection, chapter_ids: list[str]) -> dict[str, Any]:
    """并入下一章那一下的前后：两章（这一章、下一章，可以不在同一卷；每章带着自己的卷和位置）、两章的节拍（先这一章、再下一章，各按先后）、
    碰到两章任一章的对应正文（按 id）。没有同卷的先后（`siblings`）：这一下不增删章、不挪章。"""
    marks = ",".join("?" for _ in chapter_ids)
    by_id = {str(row["id"]): chapter_row(dict(row)) for row in conn.execute(f"SELECT * FROM chapter WHERE id IN ({marks})", chapter_ids)}
    if any(chapter_id not in by_id for chapter_id in chapter_ids):
        raise NotFoundError("no such chapter")
    ranks = {chapter_id: index for index, chapter_id in enumerate(chapter_ids)}
    beats = [beat_row(dict(row)) for row in conn.execute(f"SELECT * FROM beat WHERE chapter_id IN ({marks})", chapter_ids)]
    beats.sort(key=lambda row: (ranks[row["chapterId"]], row["position"]))
    refs = [
        text_ref_row(dict(row))
        for row in conn.execute(
            f"SELECT * FROM text_ref WHERE from_chapter_id IN ({marks}) OR to_chapter_id IN ({marks}) ORDER BY id", [*chapter_ids, *chapter_ids],
        )
    ]
    return {"chapters": [by_id[chapter_id] for chapter_id in chapter_ids], "beats": beats, "textRefs": refs}


def plan_split_into_next(structure: dict[str, Any], offset: int, *, new_beat_id: str | None = None) -> dict[str, Any]:
    """`structure` 是 `capture_chapter_pair` 那一份（这一章、下一章）。拆分点同独立成章（`_paragraph_split`：只在两段之间；跨节拍照
    `_split_crossing_beat` 拆成两段，下半「（续）」跟着挪过去）。

    - 正文：这一章留 `offset` 前面那一截；挪过去的那一截接在下一章开头，交界同合章（`MERGE_TEXT_JOINER`：挪过去的不以换行结尾、下一章也不空，
      中间补一个换行）。
    - 节拍：这一章 `offset` 之后起的（有范围的）改到下一章、偏移减 `offset`，排在下一章原有节拍前面；下一章原有的有范围的整体后移挪过去的长度。
      挪过去的那几拍后面还有下一章原来的字时 `tailFollowing` 放下（章尾接着写的字不该归它们）；下一章原来是空的照留。没有范围的留在原章。
    - 对应正文：落在挪过去的节拍上的那一端改到下一章；「到这一章章尾」（没有节拍）的那一端锚到挪过去的最后一拍——挪过去的一拍都没有就照旧
      （只少盖挪走那一截，不多盖从没引用过的字）；「从下一章章首」（没有节拍）的那一端锚到下一章原来的第一拍（有范围的），它一拍都没有就照旧
      （同合章那一面，`plan_chapter_merge`）。
    """
    after = deepcopy(structure)
    current, following = after["chapters"]
    left, right = _paragraph_split(current["text"], offset)
    _split_crossing_beat(after, current, offset, new_beat_id)
    joiner = MERGE_TEXT_JOINER if right and following["text"] and not right.endswith("\n") else ""
    shift = utf16_len(right + joiner)
    keeps_tail = not following["text"]
    current["text"] = left
    following["text"] = right + joiner + following["text"]
    staying: list[dict[str, Any]] = []
    moved: list[dict[str, Any]] = []
    theirs: list[dict[str, Any]] = []
    for beat in after["beats"]:
        if beat["chapterId"] == following["id"]:
            if beat["rangeStart"] is not None:
                beat["rangeStart"] += shift
                beat["rangeEnd"] += shift
            theirs.append(beat)
        elif beat["rangeStart"] is not None and beat["rangeStart"] >= offset:
            beat["chapterId"] = following["id"]
            beat["rangeStart"] -= offset
            beat["rangeEnd"] -= offset
            beat["tailFollowing"] = beat["tailFollowing"] and keeps_tail
            moved.append(beat)
        else:
            staying.append(beat)
    arriving = moved + theirs
    _renumber(staying)
    _renumber(arriving)
    after["beats"] = staying + arriving
    moved_ids = {beat["id"] for beat in moved}
    their_first = next((beat for beat in theirs if beat["rangeStart"] is not None), None)
    for ref in after["textRefs"]:
        for end in ("from", "to"):
            if ref[f"{end}BeatId"] in moved_ids:
                ref[f"{end}ChapterId"] = following["id"]
        if ref["toChapterId"] == current["id"] and ref["toBeatId"] is None and moved:
            ref["toChapterId"], ref["toBeatId"] = following["id"], moved[-1]["id"]
        if ref["fromChapterId"] == following["id"] and ref["fromBeatId"] is None and their_first is not None:
            ref["fromBeatId"] = their_first["id"]
    return after


def split_into_next(package_path: str, chapter_id: str, offset: int, new_beat_id: str | None = None) -> dict[str, Any]:
    """`POST /chapters/{id}/split-into-next`：照 `plan_split_into_next` 一个事务写完、写完整份比一遍。回 `{revision, before, after}`
    （两份都是 `capture_chapter_pair` 那一份）。全书最后一章 `NoNextChapterError`（409），一笔不写。"""
    from .plan import _bump, _write_package

    with _write_package(package_path) as conn:
        following_id = next_chapter_id(conn, chapter_id)
        if following_id is None:
            raise NoNextChapterError
        before = capture_chapter_pair(conn, [chapter_id, following_id])
        _check_new_beat_id(conn, [beat for beat in before["beats"] if beat["chapterId"] == chapter_id], offset, new_beat_id)
        planned = plan_split_into_next(before, offset, new_beat_id=new_beat_id)
        conn.executemany(
            "UPDATE chapter SET text=?, version=version+1 WHERE id=?",
            [(chapter["text"], chapter["id"]) for chapter in planned["chapters"]],
        )
        _write_beats(conn, before["beats"], planned["beats"])
        conn.executemany(
            "UPDATE text_ref SET from_chapter_id=?, from_beat_id=?, to_chapter_id=?, to_beat_id=? WHERE id=?",
            [(r["fromChapterId"], r["fromBeatId"], r["toChapterId"], r["toBeatId"], r["id"]) for r in planned["textRefs"]],
        )
        after = capture_chapter_pair(conn, [chapter_id, following_id])
        if after != planned:
            raise RuntimeError("chapter split into next write mismatch")
        revision = _bump(conn)
        return {"revision": revision, "before": before, "after": after}


def restore_split_into_next(package_path: str, application: Mapping[str, Any]) -> dict[str, Any]:
    """撤销一下「并入下一章」：书现在得还是 `after`（两章、两章的节拍、对应正文整份比），不是就 `StructureModified`（409），一笔不写；
    是就照 `before` 写回去，拆出来的「（续）」那一拍删掉。两章正文都动了，version 各加一。"""
    from .plan import _bump, _write_package

    before = application["before"]
    after = application["after"]
    chapter_ids = [chapter["id"] for chapter in after["chapters"]]
    with _write_package(package_path) as conn:
        try:
            current = capture_chapter_pair(conn, chapter_ids)
        except NotFoundError:
            raise StructureModified("chapter missing") from None
        if current != after:
            raise StructureModified("chapter structure changed")
        conn.executemany(
            "UPDATE chapter SET text=?, version=version+1 WHERE id=?",
            [(chapter["text"], chapter["id"]) for chapter in before["chapters"]],
        )
        conn.executemany(
            "UPDATE text_ref SET from_chapter_id=?, from_beat_id=?, to_chapter_id=?, to_beat_id=? WHERE id=?",
            [(r["fromChapterId"], r["fromBeatId"], r["toChapterId"], r["toBeatId"], r["id"]) for r in before["textRefs"]],
        )
        # 先删新拆出来的那一拍（它还占着下一章的一个位置），剩下的照 `before` 改回去、编号。
        _delete_created_beats(conn, before["beats"], after["beats"])
        remaining = {beat["id"] for beat in before["beats"]}
        _write_beats(conn, [beat for beat in after["beats"] if beat["id"] in remaining], before["beats"])
        restored = capture_chapter_pair(conn, chapter_ids)
        if restored != before:
            raise RuntimeError("chapter split into next restore write mismatch")
        revision = _bump(conn)
        return {"revision": revision, "restored": restored}


def chapter_merge_plan(structure: dict[str, Any], chapter_ids: list[str], keep_id: str) -> dict[str, Any]:
    """合章的计划和给预览的那几格，同一份（EXP-BATCH4 P3）：`{after, droppedTimePoints}`。`after` 是合完的结构（`merge_chapters` 照它写、写完
    拿它比，所以只有结构那几格）；`droppedTimePoints` 是会去掉的钉的时间点——不保留的那几章钉着、和保留那一章不一样的那几个（保留那一章没钉的，
    别的章钉的也算去掉），`[{chapterId, timePointId}]`，按章的先后。提议的预览（`propose_chapter_merge` 的 `preview`）照它放。"""
    after = plan_chapter_merge(structure, chapter_ids, keep_id)
    kept_time = after["chapters"][0]["timePointId"]
    dropped = [{"chapterId": row["id"], "timePointId": row["timePointId"]}
               for row in _selected(structure["chapters"], chapter_ids, "chapter")
               if row["id"] != keep_id and row["timePointId"] is not None and row["timePointId"] != kept_time]
    return {"after": after, "droppedTimePoints": dropped}


def plan_chapter_merge(structure: dict[str, Any], chapter_ids: list[str], keep_id: str) -> dict[str, Any]:
    if len(chapter_ids) < 2:
        raise StructureRuleError("too_few")
    if len(set(chapter_ids)) != len(chapter_ids):
        raise StructureRuleError("duplicate_ids")
    chosen = _selected(structure["chapters"], chapter_ids, "chapter")
    if any(row["volumeId"] != structure["volumeId"] for row in chosen):
        raise StructureRuleError("not_same_group")
    at = _adjacent(structure["siblings"], chapter_ids)
    if keep_id not in chapter_ids:
        raise StructureRuleError("keep_not_in_group")
    after = deepcopy(structure)
    kept = deepcopy(next(row for row in chosen if row["id"] == keep_id))
    # 正文（EXP-BATCH4 P3）：~~直接拼~~——样例书的章都不以换行结尾，上一章最后一段和下一章第一段粘成一段。拼到这一章时，已经拼起来的那一截不空、
    # 不以换行结尾，这一章也不空，中间补一个换行（交界成了两段）；本来就以换行结尾的不多补。`starts` 是每一章在合出来的正文里从哪儿起（UTF-16）。
    text = ""
    starts: dict[str, int] = {}
    for chapter in chosen:
        if text and chapter["text"] and not text.endswith("\n"):
            text += MERGE_TEXT_JOINER
        starts[chapter["id"]] = utf16_len(text)
        text += chapter["text"]
    kept["text"] = text
    # 章纲：~~只留保留那一章的~~（被并那几章的直接没了）。保留那一章的在前，被并的按章的先后接在后面，中间一个换行；空的不接。
    outlines = [kept["outline"], *(row["outline"] for row in chosen if row["id"] != keep_id)]
    kept["outline"] = MERGE_OUTLINE_JOINER.join(outline for outline in outlines if outline.strip())
    kept["position"] = at
    after["chapters"] = [kept]
    after["siblings"][at:at + len(chapter_ids)] = [keep_id]
    beats = []
    ranged: dict[str, list[dict[str, Any]]] = {}
    for chapter in chosen:
        for original in sorted(structure["beats"], key=lambda row: row["position"]):
            if original["chapterId"] != chapter["id"]:
                continue
            beat = deepcopy(original)
            beat["chapterId"] = keep_id
            if beat["rangeStart"] is not None:
                beat["rangeStart"] += starts[chapter["id"]]
                beat["rangeEnd"] += starts[chapter["id"]]
                ranged.setdefault(chapter["id"], []).append(beat)
            beats.append(beat)
    _renumber(beats)
    after["beats"] = beats
    # 引用（EXP-BATCH3 单 10 · T4，合章那一面）：一端落在参与的某一章上、没有节拍（「从章首」/「到章尾」）的，那一章在这一组里不是开头（from）/
    # 不是结尾（to）时，「章首 / 章尾」到了合出来那一章中间——锚到那一章的第一拍 / 最后一拍（有范围的），只盖原来那一章那一截。~~一律改成保留那一章~~：
    # 变成从合出来那一章的头 / 到它的尾，盖住别的章的字。那一章一拍有范围的都没有：没有可锚的，照旧。
    edge = {"from": chosen[0]["id"], "to": chosen[-1]["id"]}
    for ref in after["textRefs"]:
        for end in ("from", "to"):
            chapter_id = ref[f"{end}ChapterId"]
            if chapter_id not in chapter_ids:
                continue
            anchors = ranged.get(chapter_id, [])
            if ref[f"{end}BeatId"] is None and chapter_id != edge[end] and anchors:
                ref[f"{end}BeatId"] = anchors[0 if end == "from" else -1]["id"]
            ref[f"{end}ChapterId"] = keep_id
    return after


def plan_beat_split(structure: dict[str, Any], beat_id: str, text: str, offset: int, new_beat_id: str, new_title: str) -> dict[str, Any]:
    after = deepcopy(structure)
    beat = _selected(after["beats"], [beat_id], "beat")[0]
    if beat["rangeStart"] is None:
        raise StructureRuleError("no_range")
    if not beat["rangeStart"] < offset < beat["rangeEnd"]:
        raise StructureRuleError("offset_out_of_range")
    left, _ = _split_text(text, offset)
    if not left.endswith("\n"):
        raise StructureRuleError("not_paragraph_start")
    title = _split_title(new_title, chapter=False)
    _new_id(new_beat_id, [row["id"] for row in after["beats"]])
    new = {**beat, "id": new_beat_id, "title": title, "rangeStart": offset}
    beat["rangeEnd"] = offset
    beat["tailFollowing"] = False
    at = after["beats"].index(beat)
    after["beats"].insert(at + 1, new)
    _renumber(after["beats"])
    for ref in after["textRefs"]:
        if ref["toBeatId"] == beat_id:
            ref["toBeatId"] = new_beat_id
    return after


def split_beat(
    package_path: str,
    beat_id: str,
    offset: int,
    new_beat_id: str,
    new_title: str,
    *,
    expected_before: Mapping[str, Any] | None = None,
    expected_text: str | None = None,
) -> dict[str, Any]:
    """Apply a planned beat split atomically and verify the persisted result.

    `expected_before` / `expected_text`（第 6 批 order-adopt-b6）：采纳写前核对写事务里的节拍结构与章正文与判定读的那一份一致，不一致抛 `BaseChanged`。"""
    from .plan import _bump, _write_package

    with _write_package(package_path) as conn:
        row = conn.execute("SELECT chapter_id FROM beat WHERE id=?", (beat_id,)).fetchone()
        if row is None:
            if expected_before is not None:
                raise BaseChanged(["structure"], {})
            raise NotFoundError("no such beat")
        chapter_id = str(row["chapter_id"])
        chapter = conn.execute("SELECT text FROM chapter WHERE id=?", (chapter_id,)).fetchone()
        if chapter is None:
            if expected_before is not None:
                raise BaseChanged(["structure"], {})
            raise NotFoundError("no such chapter")
        try:
            before = capture_beat_structure(conn, chapter_id, [beat_id])
        except (NotFoundError, StructureRuleError):
            if expected_before is not None:
                raise BaseChanged(["structure"], {}) from None
            raise
        if expected_before is not None and before != expected_before:
            raise BaseChanged(["structure"], {})
        if expected_text is not None and str(chapter["text"]) != expected_text:
            raise BaseChanged(["text"], {})
        _new_id(
            new_beat_id,
            [str(existing[0]) for existing in conn.execute("SELECT id FROM beat")],
        )
        planned = plan_beat_split(
            before,
            beat_id,
            str(chapter["text"]),
            offset,
            new_beat_id,
            new_title,
        )
        original = next(beat for beat in planned["beats"] if beat["id"] == beat_id)
        created = next(beat for beat in planned["beats"] if beat["id"] == new_beat_id)
        existing_ids = [beat["id"] for beat in before["beats"]]
        conn.executemany(
            "UPDATE beat SET position=? WHERE id=?",
            [(-index - 1, existing_id) for index, existing_id in enumerate(existing_ids)],
        )
        conn.execute(
            "UPDATE beat SET range_end=?, tail_following=? WHERE id=?",
            (original["rangeEnd"], int(original["tailFollowing"]), beat_id),
        )
        conn.execute(
            "INSERT INTO beat(id, chapter_id, position, title, range_start, range_end, color, tail_following) "
            "VALUES(?,?,?,?,?,?,?,?)",
            (
                created["id"],
                created["chapterId"],
                -len(existing_ids) - 1,
                created["title"],
                created["rangeStart"],
                created["rangeEnd"],
                created["color"],
                int(created["tailFollowing"]),
            ),
        )
        conn.executemany(
            "UPDATE beat SET position=? WHERE id=?",
            [(beat["position"], beat["id"]) for beat in planned["beats"]],
        )
        conn.executemany(
            "UPDATE text_ref SET to_beat_id=? WHERE id=?",
            [(ref["toBeatId"], ref["id"]) for ref in planned["textRefs"]],
        )
        after = capture_beat_structure(conn, chapter_id, [beat_id, new_beat_id])
        if after != planned:
            raise RuntimeError("beat split write mismatch")
        revision = _bump(conn)
        return {"revision": revision, "before": before, "after": after}


def plan_beat_merge(structure: dict[str, Any], beat_ids: list[str], keep_id: str) -> dict[str, Any]:
    _merge_ids(beat_ids, keep_id)
    chosen = _selected(structure["beats"], beat_ids, "beat")
    if any(row["chapterId"] != structure["chapterId"] for row in chosen):
        raise StructureRuleError("not_same_chapter")
    at = _adjacent([row["id"] for row in structure["beats"]], beat_ids)
    if any(row["rangeStart"] is None or row["rangeEnd"] is None for row in chosen):
        raise StructureRuleError("missing_range")
    if any(a["rangeEnd"] > b["rangeStart"] for a, b in pairwise(chosen)):
        raise StructureRuleError("ranges_not_ascending")
    start, end = chosen[0]["rangeStart"], chosen[-1]["rangeEnd"]
    if any(row["id"] not in beat_ids and row["rangeStart"] is not None and start < row["rangeEnd"] and row["rangeStart"] < end for row in structure["beats"]):
        raise StructureRuleError("range_overlap")
    after = deepcopy(structure)
    kept = deepcopy(next(row for row in chosen if row["id"] == keep_id))
    kept["rangeStart"], kept["rangeEnd"] = start, end
    after["beats"][at:at + len(beat_ids)] = [kept]
    _renumber(after["beats"])
    for ref in after["textRefs"]:
        for end_name in ("from", "to"):
            if ref[f"{end_name}BeatId"] in beat_ids:
                ref[f"{end_name}BeatId"] = keep_id
    return after


def merge_beats(
    package_path: str,
    beat_ids: list[str],
    keep_id: str,
    *,
    expected_before: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Apply a planned adjacent beat merge atomically and verify the persisted result.

    `expected_before`（第 6 批 order-adopt-b6）：采纳写前核对写事务里的现状与判定读的那一份一致，不一致抛 `BaseChanged`。"""
    from .plan import _bump, _write_package

    if not beat_ids:
        raise StructureRuleError("too_few")
    with _write_package(package_path) as conn:
        first = conn.execute("SELECT chapter_id FROM beat WHERE id=?", (beat_ids[0],)).fetchone()
        if first is None:
            if expected_before is not None:
                raise BaseChanged(["structure"], {})
            raise NotFoundError("no such beat")
        chapter_id = str(first[0])
        try:
            before = capture_beat_structure(conn, chapter_id, beat_ids)
        except (NotFoundError, StructureRuleError):
            if expected_before is not None:
                raise BaseChanged(["structure"], {}) from None
            raise
        if expected_before is not None and before != expected_before:
            raise BaseChanged(["structure"], {})
        planned = plan_beat_merge(before, beat_ids, keep_id)
        chapter_beats = [beat["id"] for beat in before["beats"]]
        deleted_ids = set(beat_ids) - {keep_id}

        conn.executemany(
            "UPDATE beat SET position=? WHERE id=?",
            [(-index - 1, beat_id) for index, beat_id in enumerate(chapter_beats)],
        )
        kept = next(beat for beat in planned["beats"] if beat["id"] == keep_id)
        conn.execute(
            """UPDATE beat
               SET position=?, title=?, range_start=?, range_end=?, color=?, tail_following=?
               WHERE id=?""",
            (
                kept["position"], kept["title"], kept["rangeStart"], kept["rangeEnd"],
                kept["color"], int(kept["tailFollowing"]), keep_id,
            ),
        )
        conn.executemany(
            "UPDATE text_ref SET from_beat_id=?, to_beat_id=? WHERE id=?",
            [(ref["fromBeatId"], ref["toBeatId"], ref["id"]) for ref in planned["textRefs"]],
        )
        for beat_id in deleted_ids:
            if conn.execute(
                "SELECT 1 FROM text_ref WHERE from_beat_id=? OR to_beat_id=? LIMIT 1",
                (beat_id, beat_id),
            ).fetchone() is not None:
                raise RuntimeError(f"beat still has text references: {beat_id}")
        conn.executemany("DELETE FROM beat WHERE id=?", [(beat_id,) for beat_id in deleted_ids])
        conn.executemany(
            "UPDATE beat SET position=? WHERE id=?",
            [(beat["position"], beat["id"]) for beat in planned["beats"]],
        )
        after = capture_beat_structure(conn, chapter_id, [keep_id])
        if after != planned:
            raise RuntimeError("beat merge write mismatch")
        revision = _bump(conn)
        return {"revision": revision, "before": before, "after": after}
