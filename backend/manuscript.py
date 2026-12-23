"""Persistence use cases for chapter text and beats."""
from __future__ import annotations

import json
import re
import sqlite3
from collections.abc import Mapping
from pathlib import Path
from typing import Any, cast

from . import base_check, tombstone_more
from .manuscript_structure import utf16_len
from .plan import (
    PlanConstraintError,
    _bump,
    _insert_at,
    _ordered_ids,
    _set_order,
    _validate_id,
    _write_package,
    place_after,
)
from .storage import (
    CHAPTER_STATUSES,
    NotFoundError,
    PackageError,
    closed_after,
    normalize_chapter_title,
    open_package,
    write_chapter_status,
)

_ULID = re.compile(r"^[0-9A-HJKMNP-TV-Z]{26}$")
_DEFAULT_COLOR = "#64748b"


class DuplicateIdError(PackageError):
    """The client-provided id is already used by another entity."""


def _stripped(value: Any) -> Any:
    """卷名那种「去首尾空白再存」的格：底稿也照它规整了再比（BASECHECK）。"""
    return value.strip() if isinstance(value, str) else value


def _require_id(value: str) -> None:
    if not _ULID.fullmatch(value):
        raise PackageError("id must be a valid ULID")


def _bump_revision(conn: sqlite3.Connection) -> int:
    conn.execute("UPDATE work SET revision = revision + 1 WHERE id = 1")
    row = conn.execute("SELECT revision FROM work WHERE id = 1").fetchone()
    if row is None:
        raise PackageError("package has no work record")
    return int(row[0])


def _chapter(conn: sqlite3.Connection, chapter_id: str) -> sqlite3.Row:
    row = conn.execute("SELECT id, text FROM chapter WHERE id = ?", (chapter_id,)).fetchone()
    if row is None:
        raise NotFoundError("no such chapter")
    return cast(sqlite3.Row, row)


def _volume(conn: sqlite3.Connection, volume_id: str) -> sqlite3.Row:
    row = conn.execute("SELECT id FROM volume WHERE id = ?", (volume_id,)).fetchone()
    if row is None:
        raise NotFoundError("no such volume")
    return cast(sqlite3.Row, row)


def _validate_range(value: dict[str, int] | None, text_length: int) -> None:
    if value is None:
        return
    if set(value) != {"start", "end"} or not all(
        isinstance(v, int) and not isinstance(v, bool) for v in value.values()
    ):
        raise PackageError("beat range must contain integer start and end")
    start, end = value["start"], value["end"]
    if start < 0 or end <= start or end > text_length:
        raise PackageError("beat range is outside chapter text")


def _validate_no_overlap(
    conn: sqlite3.Connection,
    chapter_id: str,
    beat_id: str | None,
    value: dict[str, int] | None,
) -> None:
    if value is None:
        return
    rows = conn.execute(
        "SELECT id, range_start, range_end FROM beat "
        "WHERE chapter_id = ? AND id != ? AND range_start IS NOT NULL AND range_end IS NOT NULL",
        (chapter_id, beat_id or ""),
    )
    for row in rows:
        if value["start"] < row["range_end"] and row["range_start"] < value["end"]:
            raise PackageError("beat ranges must not overlap")


def _create_volume_conn(conn: sqlite3.Connection, data: dict[str, Any]) -> None:
    volume_id = _validate_id(str(data["id"]))
    _insert_at(
        conn, "volume", "1=1", (), volume_id, int(data["position"]),
        "INSERT INTO volume(id,position,title,outline) VALUES(?,?,?,?)",
        (volume_id, int(data["position"]), str(data["title"]), str(data.get("outline") or "")),
    )


def _create_chapter_conn(conn: sqlite3.Connection, data: dict[str, Any]) -> None:
    chapter_id = _validate_id(str(data["id"]))
    volume_id = data.get("volumeId")
    volume_id = None if volume_id is None else str(volume_id)
    if volume_id is not None and conn.execute("SELECT id FROM volume WHERE id = ?", (volume_id,)).fetchone() is None:
        raise NotFoundError("no such volume")
    _insert_at(
        conn, "chapter", "volume_id IS ?", (volume_id,), chapter_id, int(data["position"]),
        "INSERT INTO chapter(id, volume_id, position, title, text, outline) VALUES(?,?,?,?,?,?)",
        (chapter_id, volume_id, int(data["position"]), normalize_chapter_title(str(data["title"])), str(data.get("text") or ""), str(data.get("outline") or "")),
    )


def _save_chapter_text_conn(conn: sqlite3.Connection, chapter_id: str, text: str) -> None:
    _chapter(conn, chapter_id)
    conn.execute("UPDATE chapter SET text = ?, version = version + 1 WHERE id = ?", (text, chapter_id))


def _chapter_thread_count(package_path: str | Path, chapter_id: str) -> int:
    """Count chapter-focused threads without creating the optional collab database.

    This uses bare ``sqlite3.connect`` rather than ``collab._connect`` because the latter
    creates the database and tables. Backend treats focus as an opaque dict; the
    ``{"kind": "chapter", "id": ...}`` shape comes only from
    ``frontend/src/agent/focus.ts``. That cross-language convention has no guard today,
    so changing the frontend shape must update this reader too.
    """
    collab_path = Path(package_path).expanduser().resolve() / "collab.sqlite3"
    if not collab_path.is_file():
        return 0
    conn: sqlite3.Connection | None = None
    try:
        conn = sqlite3.connect(collab_path)
        rows = conn.execute("SELECT focus_json FROM thread").fetchall()
    except sqlite3.Error:
        return 0
    finally:
        if conn is not None:
            conn.close()
    count = 0
    for (focus_json,) in rows:
        try:
            focus = json.loads(focus_json)
        except (TypeError, json.JSONDecodeError):
            continue
        if isinstance(focus, dict) and focus.get("kind") == "chapter" and focus.get("id") == chapter_id:
            count += 1
    return count


def chapter_delete_impact(package_path: str | Path, chapter_id: str) -> dict[str, int]:
    with open_package(package_path) as conn:
        _chapter(conn, chapter_id)
        text_refs = conn.execute(
            "SELECT COUNT(*) FROM text_ref WHERE from_chapter_id = ? OR to_chapter_id = ?",
            (chapter_id, chapter_id),
        ).fetchone()[0]
        plan_nodes = conn.execute(
            "SELECT COUNT(DISTINCT node_id) FROM text_ref WHERE from_chapter_id = ? OR to_chapter_id = ?",
            (chapter_id, chapter_id),
        ).fetchone()[0]
        beats = conn.execute(
            "SELECT COUNT(*) FROM beat WHERE chapter_id = ?", (chapter_id,)
        ).fetchone()[0]
    return {
        "textRefs": int(text_refs),
        "planNodes": int(plan_nodes),
        "beats": int(beats),
        "threads": _chapter_thread_count(package_path, chapter_id),
    }


def _delete_chapter_conn(
    conn: sqlite3.Connection, chapter_id: str, *, tombstone: bool = False
) -> tuple[dict[str, Any], dict[str, Any] | None]:
    """在给定的写事务里删一章：不提交、不 bump revision、不存墓碑（批量删除那一路一个事务删一批，单子 order-batch-delete-be）。
    回（`{"deleted", "cleared"}`，删之前记下的那一份墓碑或 None）。单条口子 `delete_chapter` 调它再 bump、提交、存墓碑，行为不变。"""
    from .tombstone import capture

    payload: dict[str, Any] | None = None
    chapter = conn.execute(
        "SELECT id, volume_id FROM chapter WHERE id = ?", (chapter_id,)
    ).fetchone()
    if chapter is None:
        raise NotFoundError("no such chapter")
    if tombstone:
        payload = capture(conn, "chapterRemove", chapter_id)
    refs = [
        str(row[0])
        for row in conn.execute(
            "SELECT id FROM text_ref WHERE from_chapter_id = ? OR to_chapter_id = ? ORDER BY position, id",
            (chapter_id, chapter_id),
        )
    ]
    beats = [
        str(row[0])
        for row in conn.execute(
            "SELECT id FROM beat WHERE chapter_id = ? ORDER BY position, id", (chapter_id,)
        )
    ]
    conn.execute(
        "DELETE FROM text_ref WHERE from_chapter_id = ? OR to_chapter_id = ?",
        (chapter_id, chapter_id),
    )
    conn.execute("DELETE FROM chapter WHERE id = ?", (chapter_id,))
    siblings = _ordered_ids(conn, "chapter", "volume_id IS ?", (chapter["volume_id"],))
    _set_order(conn, "chapter", "volume_id IS ?", (chapter["volume_id"],), siblings)
    return {"deleted": [chapter_id], "cleared": {"textRefs": refs, "beats": beats}}, payload


def delete_chapter(
    package_path: str, chapter_id: str, *, tombstone: bool = False
) -> dict[str, Any]:
    from .tombstone import save

    with _write_package(package_path) as conn:
        body, payload = _delete_chapter_conn(conn, chapter_id, tombstone=tombstone)
        revision = _bump(conn)
    result: dict[str, Any] = {"revision": revision, **body}
    if payload is not None:
        from .collab import _connect

        with closed_after(_connect(package_path)) as collab_conn:
            result["tombstoneId"] = save(
                collab_conn,
                kind="chapterRemove",
                target_id=chapter_id,
                payload=payload,
            )
            collab_conn.commit()
    return result


def relocate_chapter(package_path: str | Path, chapter_id: str, *, volume_id: str | None, ordered_sibling_ids: list[str]) -> dict[str, int]:
    with _write_package(package_path) as conn:
        _relocate_chapter_in(conn, chapter_id, volume_id, ordered_sibling_ids)
        revision = _bump_revision(conn)
    return {"revision": revision}


def _relocate_chapter_in(conn: sqlite3.Connection, chapter_id: str, volume_id: str | None, ordered_sibling_ids: list[str]) -> None:
    """`relocate_chapter` 那一笔在已经开着的写事务里做、不打 revision：目标那一组要给全（422 照旧）。"""
    if len(ordered_sibling_ids) != len(set(ordered_sibling_ids)):
        raise PlanConstraintError("ordered sibling ids must be unique")
    chapter = conn.execute("SELECT id, volume_id FROM chapter WHERE id = ?", (chapter_id,)).fetchone()
    if chapter is None:
        raise NotFoundError("no such chapter")
    if volume_id is not None:
        _volume(conn, volume_id)
    old_volume = chapter["volume_id"]
    old_order = [r[0] for r in conn.execute("SELECT id FROM chapter WHERE volume_id IS ? ORDER BY position", (old_volume,)) if r[0] != chapter_id]
    target_existing = [r[0] for r in conn.execute("SELECT id FROM chapter WHERE volume_id IS ? ORDER BY position", (volume_id,)) if r[0] != chapter_id]
    expected = set(target_existing) | {chapter_id}
    if len(ordered_sibling_ids) != len(expected) or set(ordered_sibling_ids) != expected:
        raise PlanConstraintError("ordered sibling ids must be the complete target sibling group")
    affected = list(dict.fromkeys([*old_order, *target_existing, chapter_id]))
    conn.executemany("UPDATE chapter SET position = ? WHERE id = ?", [(-1000000000-i, x) for i,x in enumerate(affected)])
    if old_volume != volume_id:
        conn.execute("UPDATE chapter SET volume_id = ? WHERE id = ?", (volume_id, chapter_id))
    if old_volume != volume_id:
        conn.executemany("UPDATE chapter SET position = ? WHERE id = ?", [(i,x) for i,x in enumerate(old_order)])
    conn.executemany("UPDATE chapter SET position = ? WHERE id = ?", [(i,x) for i,x in enumerate(ordered_sibling_ids)])


def move_chapter_after(conn: sqlite3.Connection, chapter_id: str, volume_id: str | None, after_id: str | None) -> None:
    """挪一章进 `volume_id` 那一组（`None` = 不分卷那一组）、排在 `after_id` 后面（采纳「挪章」那一笔，单子 order-adopt-b5）：收已经开着的写事务、
    不打 revision。目标那一组照**这一刻**库里那一份现拼（`place_after`，CONTROL 11-27 定）——~~前端照页面上那一份拼好发 `PUT …/location`~~：第 3 批
    一起采纳里后端先删了同卷一章、老路挪同卷章那一份就旧了，422；读和写之间作者换了同卷别的章的先后，整组照旧那一份盖下去、不报错。章、卷不在、
    落点不在那一组里都是 `NotFoundError`。原来那一组照旧压实（`_relocate_chapter_in`）。"""
    if conn.execute("SELECT 1 FROM chapter WHERE id = ?", (chapter_id,)).fetchone() is None:
        raise NotFoundError("no such chapter")
    target = [str(r[0]) for r in conn.execute("SELECT id FROM chapter WHERE volume_id IS ? ORDER BY position, id", (volume_id,))]
    _relocate_chapter_in(conn, chapter_id, volume_id, place_after(target, chapter_id, after_id))

def create_volume(package_path: str, data: dict[str, Any]) -> dict[str, int]:
    """Create a volume, appending positions beyond the current end."""
    volume_id = _validate_id(str(data["id"]))
    title = str(data["title"]).strip()
    if not title:
        raise PlanConstraintError("volume title must not be blank")
    with _write_package(package_path) as conn:
        position = min(int(data["position"]), len(_ordered_ids(conn, "volume")))
        _create_volume_conn(
            conn, {**data, "id": volume_id, "position": position, "title": title}
        )
        revision = _bump(conn)
    return {"revision": revision}


def update_volume(
    package_path: str, volume_id: str, title: str, base: Mapping[str, Any] | None = None
) -> dict[str, int]:
    """Rename a volume; the title is trimmed and must not be blank. `base`（BASECHECK）：`{title}`，同样去首尾空白再比。"""
    title = title.strip()
    if not title:
        raise PlanConstraintError("volume title must not be blank")
    with _write_package(package_path) as conn:
        _volume(conn, volume_id)
        stored = conn.execute("SELECT title FROM volume WHERE id = ?", (volume_id,)).fetchone()
        base_check.verify(base, {"title": title}, {"title": str(stored[0])}, {"title": _stripped})
        conn.execute("UPDATE volume SET title = ? WHERE id = ?", (title, volume_id))
        revision = _bump(conn)
    return {"revision": revision}


def reorder_volumes(package_path: str, volume_ids: list[str]) -> dict[str, int]:
    """Put every volume in the given order; the list must name each volume once."""
    with _write_package(package_path) as conn:
        _set_order(conn, "volume", "1=1", (), volume_ids)
        revision = _bump(conn)
    return {"revision": revision}


def move_volume_after(conn: sqlite3.Connection, volume_id: str, after_id: str | None) -> None:
    """挪一卷、排在 `after_id` 后面（采纳「挪卷」那一笔，单子 order-adopt-b5）：收已经开着的写事务、不打 revision，全书那一组照这一刻库里那一份现拼
    （同 `move_chapter_after`）。卷不在、落点不在都是 `NotFoundError`。`PUT /volumes/order` 照旧收整组（`reorder_volumes`）。"""
    _volume(conn, volume_id)
    _set_order(conn, "volume", "1=1", (), place_after(_ordered_ids(conn, "volume"), volume_id, after_id))


def delete_volume(
    package_path: str, volume_id: str, *, merge_chapters: bool = False, tombstone: bool = False
) -> dict[str, Any]:
    """Delete a volume.

    Without ``merge_chapters`` only an empty volume goes. A volume that still holds chapters is
    refused: the schema would set their volume to null and collide with the volume-less chapters'
    positions. Adopting an agent's 「删卷」 proposal takes this path and must keep doing so.

    With ``merge_chapters`` (the sidebar's ×, author 2026-09-30) its chapters are handed to a
    neighbour **in the same transaction** — see ``_merge_away_chapters`` for which one — and the
    volume goes with its outline. No chapter's place in the book changes.
    """
    with _write_package(package_path) as conn:
        payload = _delete_volume_conn(conn, volume_id, merge_chapters=merge_chapters, tombstone=tombstone)
        revision = _bump(conn)
    return tombstone_more.attach(package_path, {"revision": revision}, "volumeDissolve", volume_id, payload)


def _delete_volume_conn(
    conn: sqlite3.Connection, volume_id: str, *, merge_chapters: bool = False, tombstone: bool = False
) -> dict[str, Any] | None:
    """``delete_volume`` inside an open write transaction: no commit, no revision bump, no tombstone saved — hands back the captured
    tombstone payload (None without ``tombstone``). 采纳「删卷」那一笔（`adopt_rest5`，单子 order-adopt-b5）在同一个事务里先核「卷里没有章」。"""
    _volume(conn, volume_id)
    # 单 31 第一步 ①：带 `?tombstone=1` 删的，删之前记下卷和它的章（拿回走通用口子）。
    payload = tombstone_more.capture(conn, "volumeDissolve", volume_id) if tombstone else None
    chapters = _ordered_ids(conn, "chapter", "volume_id IS ?", (volume_id,))
    if chapters and not merge_chapters:
        raise PlanConstraintError("volume still holds chapters; move them out first")
    if chapters:
        _merge_away_chapters(conn, volume_id, chapters)
    conn.execute("DELETE FROM volume WHERE id = ?", (volume_id,))
    _set_order(conn, "volume", "1=1", (), _ordered_ids(conn, "volume"))
    return payload


def _merge_away_chapters(conn: sqlite3.Connection, volume_id: str, moving: list[str]) -> None:
    """Hand a doomed volume's chapters to a neighbour so the book's chapter order stays the same.

    The author's rule (2026-09-30): 「如果前面有卷就自动合并到前面卷，否则合并到后面的卷中」.
    A previous volume takes them at its end, a next volume at its start. With neither, they go to
    the volume-less group **ahead of** the chapters already there: that group always reads last
    (``storage._load_chapters``), so ahead of it is exactly where this volume's chapters stood.
    Each of the three keeps every chapter's ordinal in the whole book.

    The frontend's optimistic copy of this rule is ``dissolveVolumeIn`` (``model.ts``); both read
    ``contracts/volume-dissolve-cases.json``.
    """
    volumes = _ordered_ids(conn, "volume")
    at = volumes.index(volume_id)
    target: str | None
    if at > 0:
        target = volumes[at - 1]
        order = [*_ordered_ids(conn, "chapter", "volume_id IS ?", (target,)), *moving]
    elif at + 1 < len(volumes):
        target = volumes[at + 1]
        order = [*moving, *_ordered_ids(conn, "chapter", "volume_id IS ?", (target,))]
    else:
        target = None
        order = [*moving, *_ordered_ids(conn, "chapter", "volume_id IS NULL")]
    # Park the whole receiving group (both halves) at unique negative positions before any of them
    # changes volume: `UNIQUE(volume_id, position)` and the volume-less partial index would
    # otherwise collide mid-way, the same trick as `_set_order`.
    conn.executemany(
        "UPDATE chapter SET position = ? WHERE id = ?",
        [(-index - 1, chapter_id) for index, chapter_id in enumerate(order)],
    )
    conn.executemany(
        "UPDATE chapter SET volume_id = ? WHERE id = ?",
        [(target, chapter_id) for chapter_id in moving],
    )
    conn.executemany(
        "UPDATE chapter SET position = ? WHERE id = ?",
        [(index, chapter_id) for index, chapter_id in enumerate(order)],
    )


def create_chapter(package_path: str, data: dict[str, Any]) -> dict[str, int]:
    """Create a chapter in a volume or in the volume-less chapter group."""
    chapter_id = _validate_id(str(data["id"]))
    volume_id = data.get("volumeId")
    volume_id = None if volume_id is None else str(volume_id)
    position = int(data["position"])
    with _write_package(package_path) as conn:
        if volume_id is not None and conn.execute(
            "SELECT id FROM volume WHERE id = ?", (volume_id,)
        ).fetchone() is None:
            raise NotFoundError("no such volume")
        _create_chapter_conn(conn, {**data, "id": chapter_id, "volumeId": volume_id, "position": position})
        revision = _bump(conn)
    return {"revision": revision}


def save_outline(
    package_path: str, owner: str, owner_id: str, outline: str, base: Mapping[str, Any] | None = None
) -> dict[str, int]:
    """Save non-temporal volume or chapter intent without changing text versions.

    `base`（BASECHECK）：`{text: 改之前那一份}`，库里已经不是那一份 → `BaseChanged`，一个字不写。比和写在同一个写事务里（~~先查在不在、再
    `with conn:` 写~~：查和写中间别人能插一笔进来）。"""
    if owner not in ("volume", "chapter"):
        raise PackageError("invalid outline owner")
    with open_package(package_path) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            if owner == "volume":
                _volume(conn, owner_id)
            else:
                _chapter(conn, owner_id)
            row = conn.execute(f"SELECT outline FROM {owner} WHERE id = ?", (owner_id,)).fetchone()
            base_check.verify(base, {"text": outline}, {"text": str(row[0] or "")})
            conn.execute(f"UPDATE {owner} SET outline = ? WHERE id = ?", (outline, owner_id))
            revision = _bump_revision(conn)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        return {"revision": revision}


class BeatRangesRejected(PackageError):
    """存正文时一起带的节拍范围按新正文核不过（越界、重叠、不是这一章的那几个节拍）：整笔不写（BEATUNDO，CONTROL 11-11 定 A）。"""


def save_chapter_text(
    package_path: str,
    chapter_id: str,
    text: str,
    beat_ranges: list[dict[str, Any]] | None = None,
    base: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    """Single write point for chapter text, reserved for future revisions.

    `beat_ranges`（可选，这一章全部节拍的新范围，形状同 `update_beat_ranges`）：带了就和正文在同一个写事务里写完、按**新正文**核，核不过
    （`BeatRangesRejected`）整笔回滚——正文也不写。为的是「新正文 + 旧范围」那几十毫秒不再有：前端从前先存正文、回来了再另发一笔范围，
    中间读书、导出的会看到落在正文外的范围，第二笔失败时就一直留着（BEATUNDO 查因，order-be-text-with-ranges）。不带照旧：只写正文。

    `base`（BASECHECK）：`{text: 改之前那一份正文}`，库里已经不是那一份 → `BaseChanged`，正文、范围都不写。范围不进底稿（范围跟着正文走，
    正文对上了范围才有意义；整组范围那几笔归第 5 批）。不带范围时也在写锁里比（~~先查在不在、再 `with conn:` 写~~）。"""
    with open_package(package_path) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            row = _chapter(conn, chapter_id)
            base_check.verify(base, {"text": text}, {"text": str(row["text"])})
            # Shortened text is re-aligned by the client; the server does not clamp old ranges
            # (a client that re-aligns sends them along in `beat_ranges`).
            conn.execute(
                "UPDATE chapter SET text = ?, version = version + 1 WHERE id = ?",
                (text, chapter_id),
            )
            if beat_ranges is not None:
                try:
                    _write_beat_ranges(conn, chapter_id, beat_ranges, utf16_len(text))
                except PackageError as error:
                    raise BeatRangesRejected(str(error)) from error
            revision = _bump_revision(conn)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        return {"revision": revision}


def create_beat(package_path: str, chapter_id: str, beat: dict[str, Any]) -> dict[str, Any]:
    _require_id(beat["id"])
    with open_package(package_path) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            chapter = _chapter(conn, chapter_id)
            if conn.execute("SELECT 1 FROM beat WHERE id = ?", (beat["id"],)).fetchone() is not None:
                raise DuplicateIdError("id already exists")
            rng = beat.get("range")
            _validate_range(rng, utf16_len(str(chapter["text"])))
            _validate_no_overlap(conn, chapter_id, None, rng)
            position = int(beat["position"])
            count = conn.execute("SELECT COUNT(*) FROM beat WHERE chapter_id = ?", (chapter_id,)).fetchone()[0]
            if position < 0 or position > count:
                raise PlanConstraintError("beat position is outside chapter")
            rows = conn.execute("SELECT id, position FROM beat WHERE chapter_id = ? AND position >= ? ORDER BY position DESC", (chapter_id, position)).fetchall()
            for offset, row in enumerate(rows):
                conn.execute("UPDATE beat SET position = ? WHERE id = ?", (-1000000000 - offset, row[0]))
            for row in rows:
                conn.execute("UPDATE beat SET position = ? WHERE id = ?", (row[1] + 1, row[0]))
            try:
                conn.execute(
                    "INSERT INTO beat(id,chapter_id,position,title,range_start,range_end,color,"
                    "tail_following) VALUES(?,?,?,?,?,?,?,?)",
                    (
                        beat["id"],
                        chapter_id,
                        position,
                        beat["title"],
                        None if rng is None else rng["start"],
                        None if rng is None else rng["end"],
                        beat.get("color", _DEFAULT_COLOR),
                        int(bool(beat.get("tailFollowing", False))),
                    ),
                )
            except sqlite3.IntegrityError as exc:
                # Position collisions are parked and renumbered above; retain this
                # final database guard for unexpected reference/constraint failures.
                raise PackageError("beat position or reference is already used") from exc
            revision = _bump_revision(conn)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        return {"revision": revision}


def update_beat_ranges(
    package_path: str, chapter_id: str, ranges: list[dict[str, Any]]
) -> dict[str, Any]:
    """Replace every beat range in a chapter atomically.

    All requested ranges are written before overlap validation.  This is
    intentional: validating each update against the old rows would reject a
    valid batch while its boundary is moving through an intermediate state.
    """
    with open_package(package_path) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            chapter = _chapter(conn, chapter_id)
            _write_beat_ranges(conn, chapter_id, ranges, utf16_len(str(chapter["text"])))
            revision = _bump_revision(conn)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        return {"revision": revision}


def _write_beat_ranges(conn: sqlite3.Connection, chapter_id: str, ranges: list[dict[str, Any]], text_length: int) -> None:
    """一章全部节拍的新范围，在调用方已经开着的写事务里核、写（`update_beat_ranges` 和带范围的 `save_chapter_text` 共用）：
    必须恰好是这一章的那几个节拍、不重复；每个按 `text_length`（UTF-16 长度）核越界；全部写进去以后再核重叠。核不过抛 `PackageError`，
    调用方回滚。"""
    current_rows = conn.execute(
        "SELECT id FROM beat WHERE chapter_id = ? ORDER BY position", (chapter_id,)
    ).fetchall()
    current_ids = {str(row[0]) for row in current_rows}
    requested_ids = [str(item["beatId"]) for item in ranges]
    if len(requested_ids) != len(set(requested_ids)):
        raise PackageError("beat ranges must not contain duplicate ids")
    if set(requested_ids) != current_ids:
        raise PackageError("beat ranges must contain exactly the chapter beats")

    validated: list[tuple[str, dict[str, int] | None]] = []
    for item in ranges:
        value = item.get("range")
        _validate_range(value, text_length)
        validated.append((str(item["beatId"]), value))

    conn.executemany(
        "UPDATE beat SET range_start = ?, range_end = ? WHERE id = ?",
        [
            (
                None if value is None else value["start"],
                None if value is None else value["end"],
                beat_id,
            )
            for beat_id, value in validated
        ],
    )
    # Validate only after the complete batch is visible in this
    # transaction; otherwise moving adjacent boundaries is impossible.
    for beat_id, value in validated:
        _validate_no_overlap(conn, chapter_id, beat_id, value)


def update_chapter(
    package_path: str, chapter_id: str, changes: dict[str, Any], base: Mapping[str, Any] | None = None
) -> dict[str, Any]:
    """改章名。`base`（BASECHECK）：`{title}`，照 `normalize_chapter_title` 规整了再比（去编号、去首尾空白）。规整完是空的那一种本来就不写，也不比。"""
    with open_package(package_path) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            _chapter(conn, chapter_id)
            if "title" not in changes:
                raise PackageError("no chapter fields to update")
            title = changes["title"]
            if title is None or (isinstance(title, str) and title.strip() == ""):
                raise PackageError("chapter title must not be blank")
            normalized = normalize_chapter_title(title)
            if normalized == "":
                revision = int(conn.execute("SELECT revision FROM work WHERE id = 1").fetchone()[0])
            else:
                stored = conn.execute("SELECT title FROM chapter WHERE id = ?", (chapter_id,)).fetchone()
                base_check.verify(base, {"title": title}, {"title": str(stored[0])}, {"title": normalize_chapter_title})
                conn.execute("UPDATE chapter SET title = ? WHERE id = ?", (normalized, chapter_id))
                revision = _bump_revision(conn)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        return {"revision": revision}


def set_chapter_statuses(package_path: str, statuses: list[Mapping[str, str]]) -> dict[str, Any]:
    """改几章的状态（CHAPTERSTATE 第 1 节：草稿 / 定稿 / 已发布）：一次一组，每一章各给一档——章树多选着几章一起改、撤销时各回各的。

    一个事务：有一章不在就 404、一章都不写；同一章出现两次、档不认识、一章都没给是 422。只是一个标记：不看锁、不动正文、不推 `chapter.version`
    （那是正文的版本号），只推包一级的 `revision`。~~顺手挡「已发布的章不许改正文」~~：作者 12-22 的单子说「不锁正文、不拦任何修改」。
    """
    if not statuses:
        raise PackageError("no chapters to update")
    ids = [str(item["chapterId"]) for item in statuses]
    if len(set(ids)) != len(ids):
        raise PackageError("a chapter appears twice")
    if any(item["status"] not in CHAPTER_STATUSES for item in statuses):
        raise PackageError("unknown chapter status")
    with open_package(package_path) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            for chapter_id in ids:
                _chapter(conn, chapter_id)
            for item in statuses:
                write_chapter_status(conn, str(item["chapterId"]), str(item["status"]))
            revision = _bump_revision(conn)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        return {"revision": revision}


def update_beat(
    package_path: str, beat_id: str, changes: dict[str, Any], base: Mapping[str, Any] | None = None
) -> dict[str, Any]:
    """改节拍名、颜色、末尾跟着、范围。`base`（BASECHECK）：名字 / 颜色 / 末尾跟着那几格改之前的值；范围不收底稿（整组那几笔归第 5 批）。"""
    with open_package(package_path) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            row = conn.execute(
                "SELECT b.chapter_id, c.text, b.title, b.color, b.tail_following FROM beat b JOIN chapter c ON c.id = b.chapter_id "
                "WHERE b.id = ?",
                (beat_id,),
            ).fetchone()
            if row is None:
                raise NotFoundError("no such beat")
            base_check.verify(
                base,
                changes,
                {"title": str(row["title"]), "color": str(row["color"]), "tailFollowing": bool(row["tail_following"])},
                {"tailFollowing": bool},
            )
            if "range" in changes:
                rng = changes["range"]
                _validate_range(rng, utf16_len(str(row["text"])))
                _validate_no_overlap(conn, row["chapter_id"], beat_id, rng)
            allowed = {
                "title": "title",
                "range": "range",
                "color": "color",
                "tailFollowing": "tail_following",
            }
            assignments: list[str] = []
            values: list[Any] = []
            for key, column in allowed.items():
                if key in changes:
                    assignments.append(f"{column} = ?")
                    value = changes[key]
                    if key == "range":
                        values.extend(
                            [
                                None if value is None else value["start"],
                                None if value is None else value["end"],
                            ]
                        )
                        assignments[-1:] = ["range_start = ?", "range_end = ?"]
                    else:
                        values.append(int(bool(value)) if key == "tailFollowing" else value)
            if not assignments:
                raise PackageError("no beat fields to update")
            values.append(beat_id)
            conn.execute(f"UPDATE beat SET {', '.join(assignments)} WHERE id = ?", values)
            revision = _bump_revision(conn)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
        return {"revision": revision}


def delete_beat(
    package_path: str, beat_id: str, *, tombstone: bool = False
) -> dict[str, Any]:
    from .tombstone import capture, save

    payload: dict[str, Any] | None = None
    with open_package(package_path) as conn:
        row = conn.execute("SELECT chapter_id FROM beat WHERE id = ?", (beat_id,)).fetchone()
        if row is None:
            raise NotFoundError("no such beat")
        with conn:
            if tombstone:
                payload = capture(conn, "beatRemove", beat_id)
            conn.execute("DELETE FROM beat WHERE id = ?", (beat_id,))
            survivors = conn.execute(
                "SELECT id FROM beat WHERE chapter_id = ? ORDER BY position", (row["chapter_id"],)
            ).fetchall()
            conn.executemany(
                "UPDATE beat SET position = ? WHERE id = ?",
                [(-1000000000 - index, survivor["id"]) for index, survivor in enumerate(survivors)],
            )
            conn.executemany(
                "UPDATE beat SET position = ? WHERE id = ?",
                [(index, survivor["id"]) for index, survivor in enumerate(survivors)],
            )
            revision = _bump_revision(conn)
    result: dict[str, Any] = {"revision": revision, "deleted": [beat_id]}
    if payload is not None:
        from .collab import _connect

        with closed_after(_connect(package_path)) as collab_conn:
            result["tombstoneId"] = save(
                collab_conn,
                kind="beatRemove",
                target_id=beat_id,
                payload=payload,
            )
            collab_conn.commit()
    return result


def reorder_beats(package_path: str, chapter_id: str, beat_ids: list[str]) -> dict[str, Any]:
    with open_package(package_path) as conn:
        with conn:
            conn.execute("BEGIN IMMEDIATE")
            _chapter(conn, chapter_id)
            current = [
                row[0]
                for row in conn.execute(
                    "SELECT id FROM beat WHERE chapter_id = ? ORDER BY position", (chapter_id,)
                )
            ]
            if len(beat_ids) != len(current) or set(beat_ids) != set(current):
                raise PackageError("beat order must contain exactly the chapter beats")
            conn.executemany(
                "UPDATE beat SET position = ? WHERE id = ?",
                [(-1000000000 - index, beat_id) for index, beat_id in enumerate(beat_ids)],
            )
            conn.executemany(
                "UPDATE beat SET position = ? WHERE id = ?",
                [(index, beat_id) for index, beat_id in enumerate(beat_ids)],
            )
            revision = _bump_revision(conn)
        return {"revision": revision}


def move_beat_after(conn: sqlite3.Connection, chapter_id: str, beat_id: str, after_id: str | None) -> None:
    """本章里挪一个节拍、排在 `after_id` 后面（采纳「挪节拍」那一笔，单子 order-adopt-b5）：收已经开着的写事务、不打 revision，本章整组照这一刻库里
    那一份现拼（同 `move_chapter_after`）。章不在、节拍不在这一章、落点不在本章都是 `NotFoundError`。`PUT …/beats/order` 照旧收整组。"""
    _chapter(conn, chapter_id)
    current = [str(row[0]) for row in conn.execute("SELECT id FROM beat WHERE chapter_id = ? ORDER BY position, id", (chapter_id,))]
    if beat_id not in current:
        raise NotFoundError("no such beat in this chapter")
    ordered = place_after(current, beat_id, after_id)
    conn.executemany("UPDATE beat SET position = ? WHERE id = ?", [(-1000000000 - index, one) for index, one in enumerate(ordered)])
    conn.executemany("UPDATE beat SET position = ? WHERE id = ?", [(index, one) for index, one in enumerate(ordered)])


def set_beat_range_in(conn: sqlite3.Connection, beat_id: str, value: dict[str, int] | None) -> None:
    """改一个节拍的正文范围（采纳 / 撤回「改节拍范围」那一笔，单子 order-adopt-b5）：收已经开着的写事务、不打 revision，采纳那一层先在同一个事务里比
    过判定读的那一份范围（底稿）。范围照**已存的**正文查（UTF-16）、不压本章别的节拍（跳过它自己），不过就 `PackageError`，同 `PATCH /beats/{id}`。"""
    row = conn.execute(
        "SELECT b.chapter_id, c.text FROM beat b JOIN chapter c ON c.id = b.chapter_id WHERE b.id = ?", (beat_id,),
    ).fetchone()
    if row is None:
        raise NotFoundError("no such beat")
    _validate_range(value, utf16_len(str(row["text"])))
    _validate_no_overlap(conn, row["chapter_id"], beat_id, value)
    conn.execute(
        "UPDATE beat SET range_start = ?, range_end = ? WHERE id = ?",
        (None if value is None else value["start"], None if value is None else value["end"], beat_id),
    )
