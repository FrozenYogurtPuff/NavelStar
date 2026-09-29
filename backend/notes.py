"""Persistence use cases for notes — the author's scratch pad.

作者 2026-09-29：「再加一个额外的笔记卡，用户可以写任意想写的内容，就是类似草稿本，参考 Apple Notes」；「笔记感觉和现在的其它类型的
存储一个设计就行，没必要单独存放」。所以这里照 `materials.py` 一格一格写：同一个 `work.sqlite3`、`BEGIN IMMEDIATE` 先于第一次读、
每一笔 `revision + 1`、id 是 ULID 且全书唯一、删除是直接删行（参考资料也是，不走墓碑）。

和参考资料不一样的只有两处，都来自「像 Apple Notes」：

- **没有标题、没有排序**：正文第一行就是标题（前端算），列表按最后修改时间倒序，所以不要 `position`、也没有排序接口；
- **有时间**：`created_at` / `updated_at`（参考资料没有，这两格照写作守则 `writing_rules.py` 的写法）。`updated_at` 只在正文
  真的变了的时候才动——同一段字再存一遍，这张笔记不该跳到最前面。
"""
from __future__ import annotations

import re
import sqlite3
from datetime import UTC, datetime
from typing import Any

from .manuscript import DuplicateIdError
from .storage import NotFoundError, PackageError, open_package

_ULID = re.compile(r"^[0-9A-HJKMNP-TV-Z]{26}$")


class NoteConstraintError(PackageError):
    """The note write violates a note-specific invariant."""


def _now() -> str:
    """同 `writing_rules._now`，只是**微秒一定写出来**：`isoformat()` 碰上整秒会省掉那一截，按字符串倒序排就排错了。"""
    return datetime.now(UTC).isoformat(timespec="microseconds").replace("+00:00", "Z")


def _require_id(value: str) -> None:
    if not _ULID.fullmatch(value):
        raise PackageError("id must be a valid ULID")


def _bump_revision(conn: sqlite3.Connection) -> int:
    conn.execute("UPDATE work SET revision = revision + 1 WHERE id = 1")
    row = conn.execute("SELECT revision FROM work WHERE id = 1").fetchone()
    if row is None:
        raise PackageError("package has no work record")
    return int(row[0])


def _ensure_unique_id(conn: sqlite3.Connection, note_id: str) -> None:
    for table in ("work", "volume", "chapter", "beat", "time_node", "story_line", "plan_node", "text_ref", "material", "note"):
        if conn.execute(f"SELECT 1 FROM {table} WHERE id = ?", (note_id,)).fetchone():
            raise DuplicateIdError("id already exists")


def create_note(package_path: str, note: dict[str, Any]) -> dict[str, int]:
    _require_id(note["id"])
    with open_package(package_path) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            _ensure_unique_id(conn, note["id"])
            now = _now()
            conn.execute(
                "INSERT INTO note(id,body,created_at,updated_at) VALUES(?,?,?,?)",
                (note["id"], note.get("body", ""), now, now),
            )
            revision = _bump_revision(conn)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
    return {"revision": revision}


def update_note(package_path: str, note_id: str, changes: dict[str, Any]) -> dict[str, int]:
    with open_package(package_path) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            row = conn.execute("SELECT body FROM note WHERE id = ?", (note_id,)).fetchone()
            if row is None:
                raise NotFoundError("no such note")
            body = changes.get("body")
            if body is None:
                raise NoteConstraintError("note update is empty")
            if body != row[0]:
                conn.execute("UPDATE note SET body = ?, updated_at = ? WHERE id = ?", (body, _now(), note_id))
            revision = _bump_revision(conn)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
    return {"revision": revision}


def delete_note(package_path: str, note_id: str) -> dict[str, Any]:
    with open_package(package_path) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            if conn.execute("SELECT 1 FROM note WHERE id = ?", (note_id,)).fetchone() is None:
                raise NotFoundError("no such note")
            conn.execute("DELETE FROM note WHERE id = ?", (note_id,))
            revision = _bump_revision(conn)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
    return {"revision": revision, "deleted": [note_id]}
