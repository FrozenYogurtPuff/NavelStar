"""Persistence use cases for notes — the author's scratch pad — and the folders they sit in.

作者 2026-09-29：「再加一个额外的笔记卡，用户可以写任意想写的内容，就是类似草稿本，参考 Apple Notes」；「笔记感觉和现在的其它类型的
存储一个设计就行，没必要单独存放」。所以这里照 `materials.py` 一格一格写：同一个 `work.sqlite3`、`BEGIN IMMEDIATE` 先于第一次读、
每一笔 `revision + 1`、id 是 ULID 且全书唯一、删除是直接删行（参考资料也是，不走墓碑）。

和参考资料不一样的只有两处，都来自「像 Apple Notes」：

- **没有标题、没有排序**：正文第一行就是标题（前端算），列表按最后修改时间倒序，所以不要 `position`、也没有排序接口；
- **有时间**：`created_at` / `updated_at`（参考资料没有，这两格照写作守则 `writing_rules.py` 的写法）。`updated_at` 只在正文
  真的变了的时候才动——同一段字再存一遍，这张笔记不该跳到最前面。

## 文件夹（作者 2026-09-29：「笔记支持文件夹……可以多层次嵌套，可以拖动文件进行组织」）

- 文件夹有名字，能套文件夹（不限层数）；笔记和文件夹都能挪进任意文件夹、或挪回最外层。**文件夹不能挪进它自己或它下面的
  文件夹**（`move_note_folder` 查环，422）。
- 拖动只改「在哪个文件夹里」，不手排先后：同一层文件夹按名字（`storage.note_folder_sort_key`）、笔记照旧按最后修改时间。
- **挪一张笔记不算改了它**：`updated_at` 不动，它不跳到最前面（`move_note`）。
- **删文件夹 = 连里面的笔记和子文件夹一起删**（同 Apple Notes）：`note_folder.parent_id` 和 `note.folder_id` 都是
  `ON DELETE CASCADE`，删掉那一行就够（同 `timeline.delete_time_node`）。**里面有东西的，删之前先存一份**
  （`history.before_delete_folder`，「删除文件夹「X」前」），删错了从那一份找回；空文件夹直接删。
"""
from __future__ import annotations

import re
import sqlite3
from collections.abc import Mapping
from datetime import UTC, datetime
from typing import Any

from . import base_check, tombstone_more
from .history import before_delete_folder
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


def _ensure_unique_id(conn: sqlite3.Connection, entity_id: str) -> None:
    for table in (
        "work", "volume", "chapter", "beat", "time_node", "story_line", "plan_node", "text_ref", "material", "note", "note_folder",
    ):
        if conn.execute(f"SELECT 1 FROM {table} WHERE id = ?", (entity_id,)).fetchone():
            raise DuplicateIdError("id already exists")


def _require_folder(conn: sqlite3.Connection, folder_id: str | None) -> None:
    """放进去的那个文件夹得在。`None` 是最外层，总在。"""
    if folder_id is not None and conn.execute("SELECT 1 FROM note_folder WHERE id = ?", (folder_id,)).fetchone() is None:
        raise NotFoundError("no such note folder")


def _given_time(value: Any) -> str | None:
    """建笔记时带来的 `createdAt` / `updatedAt`：不给是 `None`（照旧记现在）；给了要是 ISO 时间，否则 422——列表按这两格的字排先后，
    一串不是时间的字会把它排到别处去。"""
    if value is None:
        return None
    try:
        datetime.fromisoformat(str(value))  # 3.11 起认结尾的「Z」（`_now` 写的就是它）
    except ValueError as exc:
        raise NoteConstraintError("createdAt / updatedAt must be an ISO timestamp") from exc
    return str(value)


def create_note(package_path: str, note: dict[str, Any]) -> dict[str, int]:
    """建一张笔记。时间照旧由后端记（现在）；**撤回「删笔记」时前端带上原来的 `createdAt` / `updatedAt`**（G 单，作者 10-15「建议做的
    全做」、单子「删掉的东西撤回要一样不少地放回」）：照给的写，它在列表里回到原来的位置（列表按最后修改时间排）。只给一格的，另一格是现在。
    """
    _require_id(note["id"])
    created, updated = _given_time(note.get("createdAt")), _given_time(note.get("updatedAt"))
    with open_package(package_path) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            _ensure_unique_id(conn, note["id"])
            folder_id = note.get("folderId")
            _require_folder(conn, folder_id)
            now = _now() if created is None or updated is None else ""
            conn.execute(
                "INSERT INTO note(id,body,created_at,updated_at,folder_id) VALUES(?,?,?,?,?)",
                (note["id"], note.get("body", ""), created or now, updated or now, folder_id),
            )
            revision = _bump_revision(conn)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
    return {"revision": revision}


def update_note(
    package_path: str, note_id: str, changes: dict[str, Any], base: Mapping[str, Any] | None = None
) -> dict[str, int]:
    """改笔记正文。`base`（BASECHECK）：`{body}` 改之前那一份；`updatedAt` 不收底稿（本地自己打的时间，和库里的对不上）。"""
    with open_package(package_path) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            row = conn.execute("SELECT body FROM note WHERE id = ?", (note_id,)).fetchone()
            if row is None:
                raise NotFoundError("no such note")
            body = changes.get("body")
            if body is None:
                raise NoteConstraintError("note update is empty")
            base_check.verify(base, {"body": body}, {"body": row[0]})
            # 撤回 AI 提议的「改正文」带着原来的最后修改时间（G 单，`NotePatch.updatedAt`）：照它写，笔记回到列表里原来那一格。
            given = _given_time(changes.get("updatedAt"))
            if body != row[0] or given is not None:
                conn.execute("UPDATE note SET body = ?, updated_at = ? WHERE id = ?", (body, given or _now(), note_id))
            revision = _bump_revision(conn)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
    return {"revision": revision}


def move_note_in(conn: sqlite3.Connection, note_id: str, folder_id: str | None) -> None:
    """`move_note` 那一笔在已经开着的写事务里做、不打 revision（采纳 / 撤回「挪笔记」那一笔，单子 order-adopt-b5：采纳那一层在同一个事务里先比判定
    读的那一格「它在哪个文件夹」，对不上整笔回滚）。"""
    if conn.execute("SELECT 1 FROM note WHERE id = ?", (note_id,)).fetchone() is None:
        raise NotFoundError("no such note")
    _require_folder(conn, folder_id)
    conn.execute("UPDATE note SET folder_id = ? WHERE id = ?", (folder_id, note_id))


def move_note(package_path: str, note_id: str, folder_id: str | None) -> dict[str, int]:
    """挪一张笔记到那个文件夹（`None` = 最外层）。**不算改了它**：`updated_at` 不动，它在列表里的先后也就不动。"""
    with open_package(package_path) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            move_note_in(conn, note_id, folder_id)
            revision = _bump_revision(conn)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
    return {"revision": revision}


def _delete_note_conn(conn: sqlite3.Connection, note_id: str, *, tombstone: bool = False) -> dict[str, Any] | None:
    """在给定的写事务里删一条笔记：不提交、不 bump、不存墓碑，交回墓碑那一份（没带 `tombstone` 是 None）。采纳「删笔记」那一笔在同一个事务里先核判定
    读的那一份正文（单子 order-adopt-b5）。"""
    if conn.execute("SELECT 1 FROM note WHERE id = ?", (note_id,)).fetchone() is None:
        raise NotFoundError("no such note")
    payload = tombstone_more.capture(conn, "noteRemove", note_id) if tombstone else None  # 单 31 第一步 ①
    conn.execute("DELETE FROM note WHERE id = ?", (note_id,))
    return payload


def delete_note(package_path: str, note_id: str, *, tombstone: bool = False) -> dict[str, Any]:
    with open_package(package_path) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            payload = _delete_note_conn(conn, note_id, tombstone=tombstone)
            revision = _bump_revision(conn)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
    return tombstone_more.attach(package_path, {"revision": revision, "deleted": [note_id]}, "noteRemove", note_id, payload)


# --------------------------------------------------------------------------- 文件夹


def _folder_title(conn: sqlite3.Connection, folder_id: str) -> str:
    row = conn.execute("SELECT title FROM note_folder WHERE id = ?", (folder_id,)).fetchone()
    if row is None:
        raise NotFoundError("no such note folder")
    return str(row[0])


def _folder_subtree(conn: sqlite3.Connection, folder_id: str) -> list[str]:
    """这个文件夹和它下面所有的文件夹，自己在最前（同 `timeline.time_subtree_ids`）。"""
    rows = conn.execute(
        """
        WITH RECURSIVE inside(id) AS (
          SELECT id FROM note_folder WHERE id = ?
          UNION ALL
          SELECT f.id FROM note_folder f JOIN inside i ON f.parent_id = i.id
        )
        SELECT id FROM inside
        """,
        (folder_id,),
    ).fetchall()
    return [str(row[0]) for row in rows]


def create_note_folder(package_path: str, folder: dict[str, Any]) -> dict[str, int]:
    _require_id(folder["id"])
    with open_package(package_path) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            _ensure_unique_id(conn, folder["id"])
            parent_id = folder.get("parentId")
            _require_folder(conn, parent_id)
            conn.execute(
                "INSERT INTO note_folder(id,parent_id,title) VALUES(?,?,?)",
                (folder["id"], parent_id, folder.get("title", "")),
            )
            revision = _bump_revision(conn)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
    return {"revision": revision}


def rename_note_folder(
    package_path: str, folder_id: str, changes: dict[str, Any], base: Mapping[str, Any] | None = None
) -> dict[str, int]:
    """改文件夹名字。`base`（BASECHECK）：`{title}` 改之前那一个。"""
    with open_package(package_path) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            held = _folder_title(conn, folder_id)
            title = changes.get("title")
            if title is None:
                raise NoteConstraintError("note folder update is empty")
            base_check.verify(base, {"title": title}, {"title": held})
            conn.execute("UPDATE note_folder SET title = ? WHERE id = ?", (title, folder_id))
            revision = _bump_revision(conn)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
    return {"revision": revision}


def move_note_folder_in(conn: sqlite3.Connection, folder_id: str, parent_id: str | None) -> None:
    """`move_note_folder` 那一笔在已经开着的写事务里做、不打 revision（采纳 / 撤回「挪笔记文件夹」那一笔，单子 order-adopt-b5）。套圈照旧 422。"""
    _folder_title(conn, folder_id)
    _require_folder(conn, parent_id)
    if parent_id is not None and parent_id in _folder_subtree(conn, folder_id):
        raise NoteConstraintError("文件夹不能挪进它自己，也不能挪进它下面的文件夹")
    conn.execute("UPDATE note_folder SET parent_id = ? WHERE id = ?", (parent_id, folder_id))


def move_note_folder(package_path: str, folder_id: str, parent_id: str | None) -> dict[str, int]:
    """把文件夹挪到那个文件夹底下（`None` = 最外层）。**不许挪进它自己、也不许挪进它下面的文件夹**——那样它就挂在自己身上了。"""
    with open_package(package_path) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            move_note_folder_in(conn, folder_id, parent_id)
            revision = _bump_revision(conn)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
    return {"revision": revision}


def _delete_note_folder_conn(conn: sqlite3.Connection, folder_id: str, *, tombstone: bool = False) -> dict[str, Any] | None:
    """在给定的写事务里删一个文件夹：不提交、不 bump、不打存档点、不存墓碑，交回墓碑那一份（没带 `tombstone` 是 None）。里面有东西时先打的那一份存档点
    要包路径，归 `delete_note_folder`；采纳「删笔记文件夹」那一笔（`adopt_rest5`，单子 order-adopt-b5）只删空的，在同一个事务里先核过空。"""
    _folder_title(conn, folder_id)
    payload = tombstone_more.capture(conn, "noteFolderRemove", folder_id) if tombstone else None  # 单 31 第一步 ①
    # 两个外键都是 ON DELETE CASCADE：删掉这一行，底下的文件夹和笔记跟着走。
    conn.execute("DELETE FROM note_folder WHERE id = ?", (folder_id,))
    return payload


def delete_note_folder(package_path: str, folder_id: str, *, tombstone: bool = False) -> dict[str, Any]:
    """删文件夹，连里面的笔记和子文件夹一起（同 Apple Notes）。**里面有东西就先存一份**，存不成就不删。

    存档点在拿到写锁之后、真删之前打：`VACUUM INTO` 读的是别的连接能看见的、已经提交的那一份，也就是删之前的样子；写锁拿着，
    这中间没有别的写入能插进来往里放东西。回包里 `deleted` 是删掉的文件夹（自己在最前）、`deletedNotes` 是跟着没了的笔记，
    `beforeDeleteId` 是那一份存档点（空文件夹没有，是 `None`）。
    """
    with open_package(package_path) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            title = _folder_title(conn, folder_id)
            folders = _folder_subtree(conn, folder_id)
            marks = ",".join("?" for _ in folders)
            notes = [
                str(row[0])
                for row in conn.execute(
                    f"SELECT id FROM note WHERE folder_id IN ({marks}) ORDER BY updated_at DESC, id DESC", folders
                )
            ]
            before_delete_id: str | None = None
            if len(folders) > 1 or notes:
                before_delete_id = before_delete_folder(package_path, title)["id"]
            payload = _delete_note_folder_conn(conn, folder_id, tombstone=tombstone)
            revision = _bump_revision(conn)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
    return tombstone_more.attach(package_path, {"revision": revision, "deleted": folders, "deletedNotes": notes, "beforeDeleteId": before_delete_id},
                                 "noteFolderRemove", folder_id, payload)
