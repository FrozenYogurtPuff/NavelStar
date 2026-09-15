"""Tombstones for exact, conditional restoration of cascade deletions."""
from __future__ import annotations

import json
import sqlite3
from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

from .storage import NotFoundError


class RestoreConflict(Exception):
    """The package no longer has the exact state required for restoration."""

    def __init__(self, reasons: list[str]) -> None:
        self.reasons = reasons
        super().__init__("; ".join(reasons))


class TombstoneError(Exception):
    """A tombstone is missing or does not belong to the requested item."""


def _now() -> str:
    return datetime.now(UTC).isoformat()


def _json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _row(row: sqlite3.Row) -> dict[str, Any]:
    return dict(zip(row.keys(), tuple(row)))


def ensure_table(conn: sqlite3.Connection) -> None:
    conn.execute(
        """CREATE TABLE IF NOT EXISTS tombstone (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          target_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          payload_json TEXT NOT NULL
        )"""
    )


def save(conn: sqlite3.Connection, *, kind: str, target_id: str, payload: dict[str, Any]) -> str:
    ensure_table(conn)
    tombstone_id = uuid4().hex
    conn.execute(
        "INSERT INTO tombstone(id,kind,target_id,created_at,payload_json) VALUES(?,?,?,?,?)",
        (tombstone_id, kind, target_id, _now(), _json({"v": 1, **payload})),
    )
    return tombstone_id


def get(package: str, tombstone_id: str) -> dict[str, Any] | None:
    from .collab import _connect

    with _connect(package) as conn:
        # Read-only lookup must not create schema or commit.
        try:
            row = conn.execute("SELECT * FROM tombstone WHERE id=?", (tombstone_id,)).fetchone()
        except sqlite3.OperationalError as exc:
            if "no such table" in str(exc):
                return None
            raise
    if row is None:
        return None
    result = _row(row)
    result["payload"] = json.loads(result.pop("payload_json"))
    result["createdAt"] = result.pop("created_at")
    result["targetId"] = result.pop("target_id")
    return result


def _ids(conn: sqlite3.Connection, table: str, where: str, args: tuple[Any, ...]) -> list[str]:
    return [str(row[0]) for row in conn.execute(f"SELECT id FROM {table} WHERE {where} ORDER BY position,id", args)]


def capture_time(conn: sqlite3.Connection, target_id: str) -> dict[str, Any]:
    root = conn.execute("SELECT * FROM time_node WHERE id=?", (target_id,)).fetchone()
    if root is None:
        raise NotFoundError("no such time node")
    rows = conn.execute("""WITH RECURSIVE tree AS (
      SELECT * FROM time_node WHERE id=?
      UNION ALL SELECT n.* FROM time_node n JOIN tree t ON n.parent_id=t.id
    ) SELECT * FROM tree ORDER BY parent_id IS NOT NULL, parent_id, position, id""", (target_id,)).fetchall()
    doomed = [str(row["id"]) for row in rows]
    parent_id = root["parent_id"]
    siblings_after = _ids(conn, "time_node", "parent_id IS ? AND id != ?", (parent_id, target_id))
    references: dict[str, list[dict[str, Any]]] = {"planNodes": [], "textRefs": [], "chapters": [], "snapshots": [], "existence": []}
    marks = ",".join("?" for _ in doomed)
    for row in conn.execute(f"SELECT id,time_point_id FROM plan_node WHERE time_point_id IN ({marks})", doomed):
        references["planNodes"].append(_row(row))
    for row in conn.execute(f"SELECT id,time_point_id FROM text_ref WHERE time_point_id IN ({marks})", doomed):
        references["textRefs"].append(_row(row))
    for row in conn.execute(f"SELECT id,time_point_id FROM chapter WHERE time_point_id IN ({marks})", doomed):
        references["chapters"].append(_row(row))
    for row in conn.execute(f"SELECT card_id,card_kind,time_point_id,text FROM card_snapshot WHERE time_point_id IN ({marks})", doomed):
        references["snapshots"].append(_row(row))
    for table, card_kind in (("concept", "concept"), ("relation", "relation")):
        for row in conn.execute(f"SELECT id,exists_from,exists_until FROM {table} WHERE exists_from IN ({marks}) OR exists_until IN ({marks})", [*doomed, *doomed]):
            
            data = _row(row)
            fields = []
            if data["exists_from"] in doomed: fields.append(("exists_from", data["exists_from"]))
            if data["exists_until"] in doomed: fields.append(("exists_until", data["exists_until"]))
            references["existence"].append({"cardKind": card_kind, "id": data["id"], "fields": fields})
    return {"rootId": target_id, "rootParentId": parent_id, "siblingsAfter": siblings_after, "nodes": [_row(row) for row in rows], "references": references}


def capture_plan(conn: sqlite3.Connection, target_id: str) -> dict[str, Any]:
    root = conn.execute("SELECT * FROM plan_node WHERE id=?", (target_id,)).fetchone()
    if root is None:
        raise NotFoundError("no such plan node")
    rows = conn.execute("""WITH RECURSIVE tree AS (
      SELECT * FROM plan_node WHERE id=?
      UNION ALL SELECT n.* FROM plan_node n JOIN tree t ON n.parent_id=t.id
    ) SELECT * FROM tree ORDER BY line_id,parent_id,position,id""", (target_id,)).fetchall()
    parent_id = root["parent_id"]
    siblings_after = _ids(conn, "plan_node", "line_id=? AND parent_id IS ? AND id != ?", (root["line_id"], parent_id, target_id))
    ids = [str(row["id"]) for row in rows]
    marks = ",".join("?" for _ in ids)
    refs = [_row(row) for row in conn.execute(f"SELECT * FROM text_ref WHERE node_id IN ({marks}) ORDER BY node_id,position,id", ids)]
    return {"rootId": target_id, "rootParentId": parent_id, "siblingsAfter": siblings_after, "nodes": [_row(row) for row in rows], "textRefs": refs}


def capture_relation(conn: sqlite3.Connection, target_id: str) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM relation WHERE id=?", (target_id,)).fetchone()
    if row is None:
        raise NotFoundError("no such relation")
    snapshots = [_row(item) for item in conn.execute("SELECT * FROM card_snapshot WHERE card_kind='relation' AND card_id=? ORDER BY time_point_id", (target_id,))]
    return {"relation": _row(row), "snapshots": snapshots}


def capture(conn: sqlite3.Connection, kind: str, target_id: str) -> dict[str, Any]:
    if kind == "timePointRemove":
        return capture_time(conn, target_id)
    if kind == "planNodeRemove":
        return capture_plan(conn, target_id)
    if kind == "relationRemove":
        return capture_relation(conn, target_id)
    raise ValueError("unsupported tombstone kind")


def _check_ids_absent(conn: sqlite3.Connection, table: str, ids: list[str], reasons: list[str]) -> None:
    if any(conn.execute(f"SELECT 1 FROM {table} WHERE id=?", (item,)).fetchone() for item in ids):
        reasons.append(f"{table} ids are no longer absent")


def _check_order(conn: sqlite3.Connection, table: str, where: str, args: tuple[Any, ...], expected: list[str], reasons: list[str]) -> None:
    actual = _ids(conn, table, where, args)
    if actual != expected:
        reasons.append("sibling order changed")


def validate_time(conn: sqlite3.Connection, payload: dict[str, Any]) -> list[str]:
    reasons: list[str] = []
    nodes = payload["nodes"]
    ids = [str(row["id"]) for row in nodes]
    _check_ids_absent(conn, "time_node", ids, reasons)
    parent = payload["rootParentId"]
    if parent is not None and conn.execute("SELECT 1 FROM time_node WHERE id=?", (parent,)).fetchone() is None:
        reasons.append("time parent is missing")
    _check_order(conn, "time_node", "parent_id IS ?", (parent,), payload["siblingsAfter"], reasons)
    refs = payload["references"]
    for key, table, column in (("planNodes", "plan_node", "time_point_id"), ("textRefs", "text_ref", "time_point_id"), ("chapters", "chapter", "time_point_id")):
        for row in refs[key]:
            current = conn.execute(f"SELECT {column} FROM {table} WHERE id=?", (row["id"],)).fetchone()
            if current is None or current[0] is not None:
                reasons.append(f"{table} reference changed")
    for row in refs["snapshots"]:
        if conn.execute("SELECT 1 FROM card_snapshot WHERE card_id=? AND card_kind=? AND time_point_id=?", (row["card_id"], row["card_kind"], row["time_point_id"])).fetchone():
            reasons.append("card snapshot reference changed")
        card_table = row["card_kind"]
        if conn.execute(f"SELECT 1 FROM {card_table} WHERE id=?", (row["card_id"],)).fetchone() is None:
            reasons.append("card snapshot card is missing")
    for row in refs["existence"]:
        current = conn.execute(f"SELECT exists_from,exists_until FROM {row['cardKind']} WHERE id=?", (row["id"],)).fetchone()
        # The deletion cleared these fields.  Any later non-empty value is a
        # modification, even when it points at a different surviving moment.
        if current is None or any(current[0 if field == "exists_from" else 1] is not None for field, _ in row["fields"]):
            reasons.append("card existence reference changed")
    for row in refs["existence"]:
        if conn.execute(f"SELECT 1 FROM {row['cardKind']} WHERE id=?", (row["id"],)).fetchone() is None:
            reasons.append("card is missing")
    return reasons


def validate_plan(conn: sqlite3.Connection, payload: dict[str, Any]) -> list[str]:
    reasons: list[str] = []
    nodes = payload["nodes"]
    ids = [str(row["id"]) for row in nodes]
    _check_ids_absent(conn, "plan_node", ids, reasons)
    root_id = payload.get("rootId")
    if root_id is None:
        node_ids = {str(row["id"]) for row in nodes}
        root = next(row for row in nodes if str(row.get("parent_id")) not in node_ids)
    else:
        root = next(row for row in nodes if str(row["id"]) == str(root_id))
    if conn.execute("SELECT 1 FROM story_line WHERE id=?", (root["line_id"],)).fetchone() is None:
        reasons.append("story line is missing")
    if root["parent_id"] is not None and conn.execute("SELECT 1 FROM plan_node WHERE id=?", (root["parent_id"],)).fetchone() is None:
        reasons.append("plan parent is missing")
    _check_order(conn, "plan_node", "line_id=? AND parent_id IS ?", (root["line_id"], root["parent_id"]), payload["siblingsAfter"], reasons)
    for row in payload["textRefs"]:
        if conn.execute("SELECT 1 FROM chapter WHERE id=?", (row["from_chapter_id"],)).fetchone() is None or conn.execute("SELECT 1 FROM chapter WHERE id=?", (row["to_chapter_id"],)).fetchone() is None:
            reasons.append("text reference chapter is missing")
    return reasons


def validate_relation(conn: sqlite3.Connection, payload: dict[str, Any]) -> list[str]:
    reasons: list[str] = []
    relation = payload["relation"]
    if conn.execute("SELECT 1 FROM relation WHERE id=?", (relation["id"],)).fetchone():
        reasons.append("relation still exists")
    for endpoint in (relation["a_id"], relation["b_id"]):
        if conn.execute("SELECT 1 FROM concept WHERE id=?", (endpoint,)).fetchone() is None:
            reasons.append("relation endpoint is missing")
    for time_id in (relation.get("exists_from"), relation.get("exists_until")):
        if time_id is not None and conn.execute("SELECT 1 FROM time_node WHERE id=?", (time_id,)).fetchone() is None:
            reasons.append("relation existence time point is missing")
    for row in payload["snapshots"]:
        if conn.execute("SELECT 1 FROM time_node WHERE id=?", (row["time_point_id"],)).fetchone() is None:
            reasons.append("snapshot time point is missing")
    return reasons


def validate(conn: sqlite3.Connection, kind: str, payload: dict[str, Any]) -> list[str]:
    if kind == "timePointRemove": return validate_time(conn, payload)
    if kind == "planNodeRemove": return validate_plan(conn, payload)
    if kind == "relationRemove": return validate_relation(conn, payload)
    return ["unsupported tombstone kind"]


def _insert_rows(conn: sqlite3.Connection, table: str, rows: list[dict[str, Any]]) -> None:
    if not rows:
        return
    columns = list(rows[0])
    marks = ",".join("?" for _ in columns)
    conn.executemany(f"INSERT INTO {table}({','.join(columns)}) VALUES({marks})", [[row[column] for column in columns] for row in rows])


def _park_siblings(conn: sqlite3.Connection, table: str, where: str, args: tuple[Any, ...]) -> None:
    rows = conn.execute(f"SELECT id FROM {table} WHERE {where} ORDER BY position,id", args).fetchall()
    for index, row in enumerate(rows):
        conn.execute(f"UPDATE {table} SET position=? WHERE id=?", (-(index + 1), row[0]))


def _restore_sibling_order(
    conn: sqlite3.Connection, table: str, where: str, args: tuple[Any, ...], root_id: str,
    root_position: int, siblings_after: list[str],
) -> None:
    ordered = list(siblings_after)
    ordered.insert(min(root_position, len(ordered)), root_id)
    for position, entity_id in enumerate(ordered):
        conn.execute(f"UPDATE {table} SET position=? WHERE id=?", (position, entity_id))


def _root_node(payload: dict[str, Any]) -> dict[str, Any]:
    nodes = payload["nodes"]
    root_id = payload.get("rootId")
    if root_id is not None:
        return next(row for row in nodes if str(row["id"]) == str(root_id))
    node_ids = {str(row["id"]) for row in nodes}
    return next(row for row in nodes if row.get("parent_id") is None or str(row.get("parent_id")) not in node_ids)


def restore(conn: sqlite3.Connection, kind: str, payload: dict[str, Any]) -> list[dict[str, Any]]:
    reasons = validate(conn, kind, payload)
    if reasons:
        raise RestoreConflict(reasons)
    restored: list[dict[str, Any]] = []
    if kind == "timePointRemove":
        nodes = payload["nodes"]
        root = _root_node(payload)
        parent = payload["rootParentId"]
        _park_siblings(conn, "time_node", "parent_id IS ?", (parent,))
        # Parents must exist before their children.  A flat position sort is
        # insufficient: a child at position 0 can otherwise be inserted before
        # its parent and violate the self-reference foreign key.
        remaining = {str(row["id"]): row for row in nodes}
        while remaining:
            inserted = False
            for entity_id, row in list(remaining.items()):
                parent_id = row["parent_id"]
                if parent_id is not None and str(parent_id) in remaining:
                    continue
                _insert_rows(conn, "time_node", [row])
                restored.append({"kind": "timeNode", **row})
                del remaining[entity_id]
                inserted = True
            if not inserted:
                raise RestoreConflict(["time node parent cycle"])
        _restore_sibling_order(conn, "time_node", "parent_id IS ?", (parent,), root["id"], int(root["position"]), payload["siblingsAfter"])
        for key, table in (("planNodes", "plan_node"), ("textRefs", "text_ref"), ("chapters", "chapter")):
            for row in payload["references"][key]:
                conn.execute(f"UPDATE {table} SET time_point_id=? WHERE id=?", (row["time_point_id"], row["id"]))
                restored.append({"kind": key[:-1], "id": row["id"], "timePointId": row["time_point_id"]})
        _insert_rows(conn, "card_snapshot", payload["references"]["snapshots"])
        restored.extend({"kind": "cardSnapshot", **row} for row in payload["references"]["snapshots"])
        for row in payload["references"]["existence"]:
            sets = ",".join(f"{field}=?" for field, _ in row["fields"])
            conn.execute(f"UPDATE {row['cardKind']} SET {sets} WHERE id=?", [value for _, value in row["fields"]] + [row["id"]])
            restored.append({"kind": "cardExistence", "cardKind": row["cardKind"], "id": row["id"]})
    elif kind == "planNodeRemove":
        nodes = payload["nodes"]
        root = _root_node(payload)
        _park_siblings(conn, "plan_node", "line_id=? AND parent_id IS ?", (root["line_id"], root["parent_id"]))
        remaining = {str(row["id"]): row for row in nodes}
        while remaining:
            inserted = False
            for entity_id, row in list(remaining.items()):
                parent_id = row["parent_id"]
                if parent_id is not None and str(parent_id) in remaining:
                    continue
                _insert_rows(conn, "plan_node", [row])
                restored.append({"kind": "planNode", **row})
                del remaining[entity_id]
                inserted = True
            if not inserted:
                raise RestoreConflict(["plan node parent cycle"])
        _restore_sibling_order(conn, "plan_node", "line_id=? AND parent_id IS ?", (root["line_id"], root["parent_id"]), root["id"], int(root["position"]), payload["siblingsAfter"])
        _insert_rows(conn, "text_ref", payload["textRefs"])
        restored.extend({"kind": "textRef", **row} for row in payload["textRefs"])
    else:
        _insert_rows(conn, "relation", [payload["relation"]]); restored.append({"kind": "relation", **payload["relation"]})
        _insert_rows(conn, "card_snapshot", payload["snapshots"])
        restored.extend({"kind": "cardSnapshot", **row} for row in payload["snapshots"])
    return restored
