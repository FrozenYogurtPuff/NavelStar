"""Persistence and shared temporal writes for concept and relation cards."""
from __future__ import annotations

import json
import re
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Literal

from . import card_categories
from .aggregate import aggregate_assembler, cascade_registry
from .manuscript import DuplicateIdError
from .projection import standing_at
from .storage import NotFoundError, PackageError, closed_after, load_work, open_package

CardKind = Literal["concept", "relation"]

_ULID = re.compile(r"^[0-9A-HJKMNP-TV-Z]{26}$")
_CARD_TABLES: dict[CardKind, str] = {"concept": "concept", "relation": "relation"}
_ID_TABLES = (
    "volume",
    "chapter",
    "beat",
    "time_node",
    "story_line",
    "plan_node",
    "text_ref",
    "material",
    "concept",
    "relation",
)


class CardConstraintError(PackageError):
    """A card write violates a card-specific invariant."""


@contextmanager
def _write_package(package_path: str | Path) -> Iterator[sqlite3.Connection]:
    with open_package(package_path) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            yield conn
        except BaseException:
            conn.rollback()
            raise
        else:
            conn.commit()


def _table(kind: CardKind) -> str:
    try:
        return _CARD_TABLES[kind]
    except KeyError as exc:
        raise CardConstraintError("card kind must be concept or relation") from exc


def _require_ulid(card_id: str) -> None:
    if not _ULID.fullmatch(card_id):
        raise CardConstraintError("card id must be a ULID")


def _ensure_unique_id(conn: sqlite3.Connection, card_id: str) -> None:
    for table in _ID_TABLES:
        if conn.execute(f"SELECT 1 FROM {table} WHERE id=?", (card_id,)).fetchone():
            raise DuplicateIdError("id already exists")


def _require_card(conn: sqlite3.Connection, kind: CardKind, card_id: str) -> None:
    if conn.execute(f"SELECT 1 FROM {_table(kind)} WHERE id=?", (card_id,)).fetchone() is None:
        raise NotFoundError("no such card")


def _require_concept(conn: sqlite3.Connection, concept_id: str) -> None:
    if conn.execute("SELECT 1 FROM concept WHERE id=?", (concept_id,)).fetchone() is None:
        raise CardConstraintError("relation endpoints must name existing concepts")


def _require_time_point(conn: sqlite3.Connection, time_point_id: str) -> None:
    row = conn.execute("SELECT kind FROM time_node WHERE id=?", (time_point_id,)).fetchone()
    if row is None or row["kind"] != "point":
        raise CardConstraintError("card time reference must name a time point")


def _point_rank(conn: sqlite3.Connection, time_point_id: str) -> int:
    rows = conn.execute(
        """
        WITH RECURSIVE ordered(id, parent_id, position, path) AS (
          SELECT id, parent_id, position, printf('%08d', position)
          FROM time_node WHERE parent_id IS NULL
          UNION ALL
          SELECT n.id, n.parent_id, n.position,
                 ordered.path || '.' || printf('%08d', n.position)
          FROM time_node n JOIN ordered ON n.parent_id=ordered.id
        )
        SELECT id FROM ordered JOIN time_node USING(id)
        WHERE time_node.kind='point' ORDER BY path, id
        """
    ).fetchall()
    try:
        return [row["id"] for row in rows].index(time_point_id)
    except ValueError as exc:
        raise CardConstraintError("card time reference must name a time point") from exc


def _bump_revision(conn: sqlite3.Connection) -> int:
    conn.execute("UPDATE work SET revision=revision+1 WHERE id=1")
    row = conn.execute("SELECT revision FROM work WHERE id=1").fetchone()
    if row is None:
        raise PackageError("package has no work record")
    return int(row[0])


def create_concept(package_path: str | Path, data: dict[str, Any]) -> dict[str, int]:
    card_id = data["id"]
    _require_ulid(card_id)
    card_type = data.get("type", "")
    card_categories.require_card_type(card_type)
    with _write_package(package_path) as conn:
        _ensure_unique_id(conn, card_id)
        conn.execute(
            "INSERT INTO concept(id,title,type,description) VALUES(?,?,?,?)",
            (card_id, data["title"], card_type, data.get("description", "")),
        )
        card_categories.ensure(conn, "concept", card_type)
        revision = _bump_revision(conn)
    return {"revision": revision}


def create_relation(package_path: str | Path, data: dict[str, Any]) -> dict[str, int]:
    """关系卡：`type` 是分类（卡上的小标签，可空），`value` 是关系线上的字（「怀疑」，可空）。"""
    card_id = data["id"]
    _require_ulid(card_id)
    card_type = data.get("type", "")
    card_categories.require_card_type(card_type)
    with _write_package(package_path) as conn:
        _ensure_unique_id(conn, card_id)
        _require_concept(conn, data["aId"])
        _require_concept(conn, data["bId"])
        if data["aId"] == data["bId"]:
            raise CardConstraintError("relation endpoints must be different concepts")
        conn.execute(
            "INSERT INTO relation(id,a_id,b_id,type,value,directed,description) VALUES(?,?,?,?,?,?,?)",
            (
                card_id,
                data["aId"],
                data["bId"],
                card_type,
                data.get("value", ""),
                int(data["directed"]),
                data.get("description", ""),
            ),
        )
        card_categories.ensure(conn, "relation", card_type)
        revision = _bump_revision(conn)
    return {"revision": revision}


def update_concept(
    package_path: str | Path, card_id: str, changes: dict[str, Any]
) -> dict[str, int]:
    return _update_card_fields(package_path, "concept", card_id, changes)


def update_relation(
    package_path: str | Path, card_id: str, changes: dict[str, Any]
) -> dict[str, int]:
    return _update_card_fields(package_path, "relation", card_id, changes)


def _update_card_fields(
    package_path: str | Path, kind: CardKind, card_id: str, changes: dict[str, Any]
) -> dict[str, int]:
    columns = (
        {"title": "title", "type": "type", "aliases": "aliases_json"}
        if kind == "concept"
        else {"aId": "a_id", "bId": "b_id", "type": "type", "value": "value", "directed": "directed", "aliases": "aliases_json"}
    )
    if "aliases" in changes:
        aliases = changes["aliases"]
        if any(not isinstance(alias, str) or not alias.strip() for alias in aliases):
            raise CardConstraintError("aliases must be non-empty strings")
        changes["aliases"] = list(dict.fromkeys(alias.strip() for alias in aliases))
    if "type" in changes:
        card_categories.require_card_type(changes["type"])
    assignments = [f"{column}=?" for key, column in columns.items() if key in changes]
    values = []
    for key in columns:
        if key not in changes:
            continue
        value = changes[key]
        if key == "aliases":
            value = json.dumps(value, ensure_ascii=False)
        elif key == "directed":
            value = int(value)
        values.append(value)
    if not assignments:
        raise CardConstraintError("card update is empty")
    with _write_package(package_path) as conn:
        _require_card(conn, kind, card_id)
        old_type = card_categories.card_types(conn, kind, [card_id])[0]
        if kind == "relation":
            row = conn.execute("SELECT a_id,b_id FROM relation WHERE id=?", (card_id,)).fetchone()
            assert row is not None
            a_id = changes.get("aId", row["a_id"])
            b_id = changes.get("bId", row["b_id"])
            _require_concept(conn, a_id)
            _require_concept(conn, b_id)
            if a_id == b_id:
                raise CardConstraintError("relation endpoints must be different concepts")
        conn.execute(
            f"UPDATE {_table(kind)} SET {', '.join(assignments)} WHERE id=?",
            (*values, card_id),
        )
        if "type" in changes and changes["type"] != old_type:
            # 换分类：新名字不在清单里就加；旧分类因此再没有卡、又没写模板，就从清单拿掉（同一个事务）。
            card_categories.ensure(conn, kind, changes["type"])
            card_categories.prune(conn, kind, old_type)
        revision = _bump_revision(conn)
    return {"revision": revision}


def write_card_text(
    package_path: str | Path,
    kind: CardKind,
    card_id: str,
    *,
    time_point_id: str | None,
    text: str,
) -> dict[str, int]:
    """Write initial text or replace one whole time-point snapshot."""
    with _write_package(package_path) as conn:
        _require_card(conn, kind, card_id)
        if time_point_id is None:
            conn.execute(f"UPDATE {_table(kind)} SET description=? WHERE id=?", (text, card_id))
        else:
            _require_time_point(conn, time_point_id)
            conn.execute(
                """
                INSERT INTO card_snapshot(card_id,card_kind,time_point_id,text)
                VALUES(?,?,?,?)
                ON CONFLICT(card_id,card_kind,time_point_id) DO UPDATE SET text=excluded.text
                """,
                (card_id, kind, time_point_id, text),
            )
        revision = _bump_revision(conn)
    return {"revision": revision}


def delete_card_snapshot(
    package_path: str | Path, kind: CardKind, card_id: str, time_point_id: str
) -> dict[str, int]:
    with _write_package(package_path) as conn:
        _require_card(conn, kind, card_id)
        cursor = conn.execute(
            "DELETE FROM card_snapshot WHERE card_id=? AND card_kind=? AND time_point_id=?",
            (card_id, kind, time_point_id),
        )
        if cursor.rowcount == 0:
            raise NotFoundError("no such card snapshot")
        revision = _bump_revision(conn)
    return {"revision": revision}


def set_card_existence(
    package_path: str | Path,
    kind: CardKind,
    card_id: str,
    changes: dict[str, Any],
) -> dict[str, int]:
    present = [key for key in ("existsFrom", "existsUntil") if key in changes]
    if not present:
        raise CardConstraintError("card existence update is empty")
    with _write_package(package_path) as conn:
        _require_card(conn, kind, card_id)
        row = conn.execute(
            f"SELECT exists_from,exists_until FROM {_table(kind)} WHERE id=?", (card_id,)
        ).fetchone()
        assert row is not None
        exists_from = changes.get("existsFrom", row["exists_from"])
        exists_until = changes.get("existsUntil", row["exists_until"])
        for point_id in (exists_from, exists_until):
            if point_id is not None:
                _require_time_point(conn, point_id)
        if (
            exists_from is not None
            and exists_until is not None
            and _point_rank(conn, exists_from) > _point_rank(conn, exists_until)
        ):
            raise CardConstraintError("card existence start must not follow its end")
        assignments = ["exists_from=?" if key == "existsFrom" else "exists_until=?" for key in present]
        values = [changes[key] for key in present]
        conn.execute(
            f"UPDATE {_table(kind)} SET {', '.join(assignments)} WHERE id=?",
            (*values, card_id),
        )
        revision = _bump_revision(conn)
    return {"revision": revision}


def card_existence_impact(package_path: str | Path, kind: CardKind, card_id: str, exists_from: str | None, exists_until: str | None) -> dict[str, int]:
    work = load_work(package_path)
    card = next((c for c in work.get("concepts" if kind == "concept" else "relations", []) if c.get("id") == card_id), None)
    if card is None:
        raise NotFoundError("no such card")
    for time_id in (exists_from, exists_until):
        if time_id is not None and not any(n.get("id") == time_id and n.get("kind") == "point" for n in work.get("timeNodes", [])):
            raise CardConstraintError("card time reference must name a time point")
    proposed = dict(card)
    proposed["existsFrom"] = exists_from
    proposed["existsUntil"] = exists_until
    snapshots = proposed.get("snapshots", {}) or {}
    count = sum(standing_at(work, proposed, str(snapshot_id)) != "active" for snapshot_id in snapshots)
    return {"snapshotsOutsideRange": count}


def concept_delete_impact(package_path: str | Path, concept_id: str) -> dict[str, int]:
    with open_package(package_path) as conn:
        _require_card(conn, "concept", concept_id)
        count = conn.execute(
            "SELECT COUNT(*) FROM relation WHERE a_id=? OR b_id=?", (concept_id, concept_id)
        ).fetchone()[0]
    return {"relations": int(count)}


def delete_card(
    package_path: str | Path, kind: CardKind, card_id: str, *, tombstone: bool = False
) -> dict[str, Any]:
    tombstone_id: str | None = None
    tombstone_payload: dict[str, Any] | None = None
    with _write_package(package_path) as conn:
        _require_card(conn, kind, card_id)
        if tombstone and kind == "relation":
            from .tombstone import capture
            tombstone_payload = capture(conn, "relationRemove", card_id)
        related = (
            [
                row["id"]
                for row in conn.execute(
                    "SELECT id FROM relation WHERE a_id=? OR b_id=? ORDER BY id",
                    (card_id, card_id),
                )
            ]
            if kind == "concept"
            else []
        )
        snapshot_ids = [card_id, *related]
        marks = ",".join("?" for _ in snapshot_ids)
        # 删之前记下这张卡（删概念时连带被外键删掉的那几条关系）的分类，删完看它们是不是最后一张了。
        doomed_types: list[tuple[CardKind, str]] = [(kind, name) for name in card_categories.card_types(conn, kind, [card_id])]
        doomed_types += [("relation", name) for name in card_categories.card_types(conn, "relation", related)]
        conn.execute(
            f"DELETE FROM card_snapshot WHERE card_kind IN ('concept','relation') AND card_id IN ({marks})",
            snapshot_ids,
        )
        conn.execute(f"DELETE FROM {_table(kind)} WHERE id=?", (card_id,))
        for doomed_kind, name in doomed_types:
            card_categories.prune(conn, doomed_kind, name)
        revision = _bump_revision(conn)
        if tombstone_payload is not None:
            from .collab import _connect
            from .tombstone import save
            with closed_after(_connect(package_path)) as collab_conn:
                tombstone_id = save(collab_conn, kind="relationRemove", target_id=card_id, payload=tombstone_payload)
                collab_conn.commit()
    result = {"revision": revision, "deleted": [card_id, *related]}
    if tombstone_id is not None:
        result["tombstoneId"] = tombstone_id
    return result


def _load_cards(conn: sqlite3.Connection) -> dict[str, Any]:
    snapshots: dict[tuple[str, str], dict[str, str]] = {}
    for row in conn.execute(
        "SELECT card_id,card_kind,time_point_id,text FROM card_snapshot ORDER BY card_kind,card_id,time_point_id"
    ):
        snapshots.setdefault((row["card_kind"], row["card_id"]), {})[row["time_point_id"]] = row[
            "text"
        ]
    concepts = [
        {
            "id": row["id"],
            "title": row["title"],
            "type": row["type"],
            "description": row["description"],
            "aliases": json.loads(row["aliases_json"]),
            "snapshots": snapshots.get(("concept", row["id"]), {}),
            "existsFrom": row["exists_from"],
            "existsUntil": row["exists_until"],
        }
        # Cards have no author-defined position in the schema; this is only a
        # deterministic display order, not persisted story order.
        for row in conn.execute("SELECT * FROM concept ORDER BY title,id")
    ]
    relations = [
        {
            "id": row["id"],
            "aId": row["a_id"],
            "bId": row["b_id"],
            "type": row["type"],
            "value": row["value"],
            "directed": bool(row["directed"]),
            "description": row["description"],
            "aliases": json.loads(row["aliases_json"]),
            "snapshots": snapshots.get(("relation", row["id"]), {}),
            "existsFrom": row["exists_from"],
            "existsUntil": row["exists_until"],
        }
        # Relations have no persisted author position, so use semantic endpoint
        # titles and the word on the line for display order; ULID is only a final tie-breaker.
        for row in conn.execute(
            """
            SELECT r.*
            FROM relation r
            LEFT JOIN concept a ON a.id=r.a_id
            LEFT JOIN concept b ON b.id=r.b_id
            ORDER BY COALESCE(a.title,''), COALESCE(b.title,''), r.value, r.type, r.id
            """
        )
    ]
    return {"concepts": concepts, "relations": relations}


def card_ids_referencing_time_nodes(
    conn: sqlite3.Connection, time_node_ids: list[str]
) -> list[str]:
    if not time_node_ids:
        return []
    marks = ",".join("?" for _ in time_node_ids)
    rows = conn.execute(
        f"""
        SELECT s.card_kind || ':' || s.card_id AS card_key FROM card_snapshot s
        WHERE s.time_point_id IN ({marks})
          AND ((s.card_kind='concept' AND EXISTS (SELECT 1 FROM concept c WHERE c.id=s.card_id))
            OR (s.card_kind='relation' AND EXISTS (SELECT 1 FROM relation r WHERE r.id=s.card_id)))
        UNION
        SELECT 'concept:' || id FROM concept
        WHERE exists_from IN ({marks}) OR exists_until IN ({marks})
        UNION
        SELECT 'relation:' || id FROM relation
        WHERE exists_from IN ({marks}) OR exists_until IN ({marks})
        ORDER BY card_key
        """,
        [
            *time_node_ids,
            *time_node_ids,
            *time_node_ids,
            *time_node_ids,
            *time_node_ids,
        ],
    ).fetchall()
    return [row["card_key"] for row in rows]


def _clear_card_snapshots(conn: sqlite3.Connection, time_node_id: str) -> None:
    conn.execute("DELETE FROM card_snapshot WHERE time_point_id=?", (time_node_id,))


def _clear_card_existence_bounds(conn: sqlite3.Connection, time_node_id: str) -> None:
    for table in ("concept", "relation"):
        conn.execute(f"UPDATE {table} SET exists_from=NULL WHERE exists_from=?", (time_node_id,))
        conn.execute(f"UPDATE {table} SET exists_until=NULL WHERE exists_until=?", (time_node_id,))


aggregate_assembler.register(_load_cards)
for _action in (_clear_card_snapshots, _clear_card_existence_bounds):
    cascade_registry.register(_action)
