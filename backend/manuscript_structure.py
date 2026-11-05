"""Stable manuscript row shapes shared by tombstone capture and restoration."""
from __future__ import annotations

import sqlite3
from collections.abc import Mapping
from copy import deepcopy
from itertools import pairwise
from typing import Any

from .plan import StructureRuleError, _validate_id
from .storage import NotFoundError, normalize_chapter_title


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


def plan_chapter_split(structure: dict[str, Any], offset: int, new_chapter_id: str, new_title: str) -> dict[str, Any]:
    after = deepcopy(structure)
    current = after["chapters"][0]
    left, right = _split_text(current["text"], offset)
    for beat in after["beats"]:
        if beat["rangeStart"] is not None and beat["rangeStart"] < offset < beat["rangeEnd"]:
            raise StructureRuleError("beat_crosses_offset")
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
    return after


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


def split_chapter(package_path: str, chapter_id: str, offset: int, new_chapter_id: str, new_title: str) -> dict[str, Any]:
    """Apply a planned chapter split atomically and verify the persisted result."""
    from .plan import _bump, _write_package

    with _write_package(package_path) as conn:
        before = capture_chapter_structure(conn, [chapter_id])
        _new_id(
            new_chapter_id,
            [str(row[0]) for row in conn.execute("SELECT id FROM chapter")],
        )
        planned = plan_chapter_split(before, offset, new_chapter_id, new_title)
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
        affected_beats = [b["id"] for b in before["beats"]]
        conn.executemany(
            "UPDATE beat SET position=? WHERE id=?",
            [(-i - 1, beat_id) for i, beat_id in enumerate(affected_beats)],
        )
        conn.executemany(
            "UPDATE beat SET position=?, chapter_id=?, range_start=?, range_end=? WHERE id=?",
            [(b["position"], b["chapterId"], b["rangeStart"], b["rangeEnd"], b["id"]) for b in planned["beats"]],
        )
        for chapter in (chapter_id, new_chapter_id):
            rows = [b for b in planned["beats"] if b["chapterId"] == chapter]
            conn.executemany("UPDATE beat SET position=? WHERE id=?", [(i, b["id"]) for i, b in enumerate(rows)])
        conn.executemany(
            "UPDATE text_ref SET from_chapter_id=?, from_beat_id=?, to_chapter_id=?, to_beat_id=? WHERE id=?",
            [(r["fromChapterId"], r["fromBeatId"], r["toChapterId"], r["toBeatId"], r["id"]) for r in planned["textRefs"]],
        )
        after = capture_chapter_structure(conn, [chapter_id, new_chapter_id])
        if after != planned:
            raise RuntimeError("chapter split write mismatch")
        revision = _bump(conn)
        return {"revision": revision, "before": before, "after": after}


def merge_chapters(package_path: str, chapter_ids: list[str], keep_id: str) -> dict[str, Any]:
    """Apply a planned adjacent chapter merge atomically and verify the result."""
    from .plan import _bump, _write_package

    with _write_package(package_path) as conn:
        before = capture_chapter_structure(conn, chapter_ids)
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
        conn.executemany(
            "UPDATE text_ref SET from_chapter_id=?, to_chapter_id=? WHERE id=?",
            [
                (ref["fromChapterId"], ref["toChapterId"], ref["id"])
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
    kept["text"] = "".join(row["text"] for row in chosen)
    kept["position"] = at
    after["chapters"] = [kept]
    after["siblings"][at:at + len(chapter_ids)] = [keep_id]
    beats = []
    offset = 0
    for chapter in chosen:
        for original in sorted(structure["beats"], key=lambda row: row["position"]):
            if original["chapterId"] != chapter["id"]:
                continue
            beat = deepcopy(original)
            beat["chapterId"] = keep_id
            if beat["rangeStart"] is not None:
                beat["rangeStart"] += offset
                beat["rangeEnd"] += offset
            beats.append(beat)
        offset += utf16_len(chapter["text"])
    _renumber(beats)
    after["beats"] = beats
    for ref in after["textRefs"]:
        for end in ("from", "to"):
            if ref[f"{end}ChapterId"] in chapter_ids:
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
) -> dict[str, Any]:
    """Apply a planned beat split atomically and verify the persisted result."""
    from .plan import _bump, _write_package

    with _write_package(package_path) as conn:
        row = conn.execute("SELECT chapter_id FROM beat WHERE id=?", (beat_id,)).fetchone()
        if row is None:
            raise NotFoundError("no such beat")
        chapter_id = str(row["chapter_id"])
        chapter = conn.execute("SELECT text FROM chapter WHERE id=?", (chapter_id,)).fetchone()
        if chapter is None:
            raise NotFoundError("no such chapter")
        before = capture_beat_structure(conn, chapter_id, [beat_id])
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


def merge_beats(package_path: str, beat_ids: list[str], keep_id: str) -> dict[str, Any]:
    """Apply a planned adjacent beat merge atomically and verify the persisted result."""
    from .plan import _bump, _write_package

    if not beat_ids:
        raise StructureRuleError("too_few")
    with _write_package(package_path) as conn:
        first = conn.execute("SELECT chapter_id FROM beat WHERE id=?", (beat_ids[0],)).fetchone()
        if first is None:
            raise NotFoundError("no such beat")
        chapter_id = str(first[0])
        before = capture_beat_structure(conn, chapter_id, beat_ids)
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
