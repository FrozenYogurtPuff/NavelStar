"""Persistence use cases for world-building material cards."""
from __future__ import annotations

import re
import sqlite3
from collections.abc import Mapping
from typing import Any

from . import base_check, tombstone_more
from .manuscript import DuplicateIdError
from .storage import NotFoundError, PackageError, open_package

_ULID = re.compile(r"^[0-9A-HJKMNP-TV-Z]{26}$")


class MaterialConstraintError(PackageError):
    """The material write violates a material-specific invariant."""


def _require_id(value: str) -> None:
    if not _ULID.fullmatch(value):
        raise PackageError("id must be a valid ULID")


def _bump_revision(conn: sqlite3.Connection) -> int:
    conn.execute("UPDATE work SET revision = revision + 1 WHERE id = 1")
    row = conn.execute("SELECT revision FROM work WHERE id = 1").fetchone()
    if row is None:
        raise PackageError("package has no work record")
    return int(row[0])


def _ensure_unique_id(conn: sqlite3.Connection, material_id: str) -> None:
    for table in ("work", "volume", "chapter", "beat", "time_node", "story_line", "plan_node", "text_ref", "material"):
        if conn.execute(f"SELECT 1 FROM {table} WHERE id = ?", (material_id,)).fetchone():
            raise DuplicateIdError("id already exists")


def create_material(package_path: str, material: dict[str, Any]) -> dict[str, int]:
    _require_id(material["id"])
    with open_package(package_path) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            _ensure_unique_id(conn, material["id"])
            position = material["position"]
            if not isinstance(position, int) or isinstance(position, bool) or position < 0:
                raise PackageError("material position must be non-negative")
            ordered = [row[0] for row in conn.execute("SELECT id FROM material ORDER BY position, id")]
            ordered.insert(min(position, len(ordered)), material["id"])
            conn.executemany(
                "UPDATE material SET position = ? WHERE id = ?",
                [(-1_000_000 - index, item_id) for index, item_id in enumerate(ordered) if item_id != material["id"]],
            )
            conn.execute(
                "INSERT INTO material(id,position,title,use_when,body) VALUES(?,?,?,?,?)",
                (material["id"], -1_000_000 - len(ordered), material["title"], material.get("useWhen", ""), material.get("body", "")),
            )
            conn.executemany(
                "UPDATE material SET position = ? WHERE id = ?",
                [(index, item_id) for index, item_id in enumerate(ordered)],
            )
            revision = _bump_revision(conn)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
    return {"revision": revision}


def update_material(
    package_path: str, material_id: str, changes: dict[str, Any], base: Mapping[str, Any] | None = None
) -> dict[str, int]:
    """改资料的名字 / 什么时候用 / 正文（`None` = 不改那一格）。`base`（BASECHECK）：那几格改之前的值。"""
    with open_package(package_path) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            row = conn.execute("SELECT title, use_when, body FROM material WHERE id = ?", (material_id,)).fetchone()
            if row is None:
                raise NotFoundError("no such material")
            base_check.verify(
                base,
                {key: value for key, value in changes.items() if value is not None},
                {"title": row[0], "useWhen": row[1], "body": row[2]},
            )
            columns = {"title": "title", "useWhen": "use_when", "body": "body"}
            assignments = [
                f"{column} = ?"
                for key, column in columns.items()
                if key in changes and changes[key] is not None
            ]
            values = [changes[key] for key in columns if key in changes and changes[key] is not None]
            if not assignments:
                raise MaterialConstraintError("material update is empty")
            conn.execute(f"UPDATE material SET {', '.join(assignments)} WHERE id = ?", (*values, material_id))
            revision = _bump_revision(conn)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
    return {"revision": revision}


def _delete_material_conn(conn: sqlite3.Connection, material_id: str, *, tombstone: bool = False) -> tuple[dict[str, Any], dict[str, Any] | None]:
    """在给定的写事务里删一份参考资料：不提交、不 bump、不存墓碑（批量删除那一路，单子 order-batch-delete-be）。"""
    if conn.execute("SELECT 1 FROM material WHERE id = ?", (material_id,)).fetchone() is None:
        raise NotFoundError("no such material")
    payload = tombstone_more.capture(conn, "materialRemove", material_id) if tombstone else None  # 单 31 第一步 ①
    conn.execute("DELETE FROM material WHERE id = ?", (material_id,))
    survivors = [row[0] for row in conn.execute("SELECT id FROM material ORDER BY position, id")]
    conn.executemany("UPDATE material SET position = ? WHERE id = ?", [(-1000000000 - i, item) for i, item in enumerate(survivors)])
    conn.executemany("UPDATE material SET position = ? WHERE id = ?", [(i, item) for i, item in enumerate(survivors)])
    return {"deleted": [material_id]}, payload


def delete_material(package_path: str, material_id: str, *, tombstone: bool = False) -> dict[str, Any]:
    with open_package(package_path) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            body, payload = _delete_material_conn(conn, material_id, tombstone=tombstone)
            revision = _bump_revision(conn)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
    return tombstone_more.attach(package_path, {"revision": revision, **body}, "materialRemove", material_id, payload)


def reorder_materials(package_path: str, material_ids: list[str]) -> dict[str, int]:
    with open_package(package_path) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            current = [row[0] for row in conn.execute("SELECT id FROM material ORDER BY position, id")]
            if len(material_ids) != len(current) or set(material_ids) != set(current):
                raise PackageError("material order must contain exactly all materials")
            conn.executemany("UPDATE material SET position = ? WHERE id = ?", [(-1000000000 - i, item) for i, item in enumerate(material_ids)])
            conn.executemany("UPDATE material SET position = ? WHERE id = ?", [(i, item) for i, item in enumerate(material_ids)])
            revision = _bump_revision(conn)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
    return {"revision": revision}


def move_material_after(conn: sqlite3.Connection, material_id: str, after_id: str | None) -> None:
    """挪一份参考资料、排在 `after_id` 后面（采纳「挪参考资料」那一笔，单子 order-adopt-b5）：收已经开着的写事务、不打 revision，全书那一组照这一刻库里
    那一份现拼（`plan.place_after`，同 `manuscript.move_chapter_after`）。资料不在、落点不在都是 `NotFoundError`。`PUT /materials/order` 照旧收整组。"""
    from .plan import place_after

    current = [str(row[0]) for row in conn.execute("SELECT id FROM material ORDER BY position, id")]
    if material_id not in current:
        raise NotFoundError("no such material")
    ordered = place_after(current, material_id, after_id)
    conn.executemany("UPDATE material SET position = ? WHERE id = ?", [(-1000000000 - i, item) for i, item in enumerate(ordered)])
    conn.executemany("UPDATE material SET position = ? WHERE id = ?", [(i, item) for i, item in enumerate(ordered)])


def update_work_title(package_path: str, title: str, base: Mapping[str, Any] | None = None) -> dict[str, int]:
    """改作品名。`base`（BASECHECK）：`{title}` 改之前那一个。"""
    with open_package(package_path) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            stored = conn.execute("SELECT title FROM work WHERE id = 1").fetchone()
            base_check.verify(base, {"title": title}, {"title": None if stored is None else stored[0]})
            conn.execute("UPDATE work SET title = ? WHERE id = 1", (title,))
            revision = _bump_revision(conn)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
    return {"revision": revision}
