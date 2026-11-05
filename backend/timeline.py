"""Time-node writes, ordering, and reference-safe deletion.

Dissolving a folder is deliberately separate from deletion: it only removes
that grouping node and promotes its children, without touching references.
Deletion is one transaction so either the subtree and all registered
references are cleared, or nothing changes. The cards fields in impact and
cleared remain zero/empty until the deferred card module registers its hooks;
the response shape is stable for that later integration.
"""

from __future__ import annotations

import re
import sqlite3
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from pathlib import Path
from typing import Any, cast

from .aggregate import cascade_registry
from .cards import card_ids_referencing_time_nodes
from .storage import PackageError, closed_after, open_package


@contextmanager
def _write_package(package_path: str | Path) -> Iterator[sqlite3.Connection]:
    """Acquire SQLite's write lock before reading any state used for a write."""
    with open_package(package_path) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            yield conn
        except BaseException:
            conn.rollback()
            raise
        else:
            conn.commit()


_ULID_RE = re.compile(r"^[0-9A-HJKMNP-TV-Z]{26}$")


class DuplicateTimeNodeError(PackageError):
    """A front-end-generated time-node id is already in use."""


class TimeNodeNotFoundError(PackageError):
    """The requested time node does not exist in this package."""


class TimeNodeConstraintError(PackageError):
    """The request violates a time-node domain invariant."""


# 挪时间点会让设定卡的在场区间颠倒（EXP-BATCH3 单 10 · T6）：409 `card_existence_inverts` 的那一句（{names} 是那几张卡，屏幕上的名字）。
INVERTED_DETAIL = "挪了以后，这几张卡的登场时间会排到退场时间后面（在场区间颠倒）：{names}。要挪先确认。"
# 作者确认以后那几张卡的在场区间怎么办：作者还没定（CONTROL 11-05 去问，选项见合同 `timeMove.afterConfirm.options`），定了改这一格、合同跟着改。
# ~~照 `card_existence_impact` 那一套确认了就照写~~：那一套不动区间，照做以后仍然颠倒（卡任何时刻都不出场、原样再存被拒），单子要停下来问。
INVERTED_AFTER_CONFIRM = "undecided"


class CardExistenceInverted(PackageError):
    """挪这个时间点会让几张卡的在场区间颠倒（登场时间排到退场时间后面），作者没确认它们（`confirm_inverted` 没盖住）：书不动，接口回 409
    `card_existence_inverts`，带那几张卡（`cards`：`[{kind, id, title}]`）。"""

    def __init__(self, cards: list[dict[str, str]]) -> None:
        super().__init__(INVERTED_DETAIL.format(names="、".join(f"「{card['title']}」" for card in cards)))
        self.cards = cards


class TimeNodeRegroupMismatch(PackageError):
    """把解散的分组放回去（`regroup_folder`）的前提不成立：时间轴已经不是解散之后那个样子了。路由回 409 `regroup_mismatch`。"""


def _clear_plan_node_time_point(conn: sqlite3.Connection, time_node_id: str) -> None:
    conn.execute("UPDATE plan_node SET time_point_id=NULL WHERE time_point_id=?", (time_node_id,))


def _clear_text_ref_time_point(conn: sqlite3.Connection, time_node_id: str) -> None:
    conn.execute("UPDATE text_ref SET time_point_id=NULL WHERE time_point_id=?", (time_node_id,))


def _clear_chapter_time_point(conn: sqlite3.Connection, time_node_id: str) -> None:
    conn.execute("UPDATE chapter SET time_point_id=NULL WHERE time_point_id=?", (time_node_id,))


for _action in (_clear_plan_node_time_point, _clear_text_ref_time_point, _clear_chapter_time_point):
    cascade_registry.register(_action)


def _node(conn: sqlite3.Connection, node_id: str) -> sqlite3.Row:
    row = conn.execute("SELECT * FROM time_node WHERE id=?", (node_id,)).fetchone()
    if row is None:
        raise TimeNodeNotFoundError("no such time node")
    return cast(sqlite3.Row, row)


def _siblings(conn: sqlite3.Connection, parent_id: str | None) -> list[sqlite3.Row]:
    if parent_id is None:
        return list(
            conn.execute("SELECT * FROM time_node WHERE parent_id IS NULL ORDER BY position, id")
        )
    return list(
        conn.execute(
            "SELECT * FROM time_node WHERE parent_id=? ORDER BY position, id", (parent_id,)
        )
    )


def _park(conn: sqlite3.Connection, node_ids: list[str]) -> None:
    """Move rows away from non-negative positions before writing a final order."""
    if not node_ids:
        return
    # The WHERE is exactly the request's affected ids. BEGIN IMMEDIATE has
    # already frozen the group before it was read; each row gets a disjoint slot.
    for index, node_id in enumerate(node_ids):
        conn.execute(
            "UPDATE time_node SET position=? WHERE id=?",
            (-1_000_000 - index, node_id),
        )


def _write_order(conn: sqlite3.Connection, parent_id: str | None, ordered_ids: list[str]) -> None:
    for position, node_id in enumerate(ordered_ids):
        conn.execute(
            "UPDATE time_node SET parent_id=?, position=? WHERE id=?",
            (parent_id, position, node_id),
        )


def _bump_revision(conn: sqlite3.Connection) -> int:
    conn.execute("UPDATE work SET revision=revision+1 WHERE id=1")
    return int(conn.execute("SELECT revision FROM work WHERE id=1").fetchone()[0])


def _validate_parent(conn: sqlite3.Connection, parent_id: str | None) -> None:
    if parent_id is not None and _node(conn, parent_id)["kind"] != "folder":
        raise TimeNodeConstraintError("time node parent must be a folder")


def create_time_node(
    package_path: str | Path,
    *,
    node_id: str,
    kind: str,
    parent_id: str | None,
    position: int,
    title: str,
    description: str = "",
) -> dict[str, int]:
    if not _ULID_RE.fullmatch(node_id):
        raise TimeNodeConstraintError("time node id must be a ULID")
    if kind not in ("point", "folder"):
        raise TimeNodeConstraintError("time node kind must be point or folder")
    if position < 0:
        raise TimeNodeConstraintError("time node position must be non-negative")

    with _write_package(package_path) as conn:
        if conn.execute("SELECT 1 FROM time_node WHERE id=?", (node_id,)).fetchone():
            raise DuplicateTimeNodeError("time node id already exists")
        _validate_parent(conn, parent_id)
        ordered = [row["id"] for row in _siblings(conn, parent_id)]
        ordered.insert(min(position, len(ordered)), node_id)
        _park(conn, [item_id for item_id in ordered if item_id != node_id])
        temporary_position = -1 - len(ordered)
        conn.execute(
            "INSERT INTO time_node VALUES(?,?,?,?,?,?)",
            (node_id, parent_id, temporary_position, kind, title, description),
        )
        _write_order(conn, parent_id, ordered)
        revision = _bump_revision(conn)
    return {"revision": revision}


def update_time_node(
    package_path: str | Path,
    node_id: str,
    *,
    title: str | None = None,
    description: str | None = None,
) -> dict[str, int]:
    if title is None and description is None:
        raise TimeNodeConstraintError("time node update is empty")
    with _write_package(package_path) as conn:
        _node(conn, node_id)
        fields: list[str] = []
        values: list[Any] = []
        if title is not None:
            fields.append("title=?")
            values.append(title)
        if description is not None:
            fields.append("description=?")
            values.append(description)
        conn.execute(f"UPDATE time_node SET {', '.join(fields)} WHERE id=?", [*values, node_id])
        revision = _bump_revision(conn)
    return {"revision": revision}


def location_impact(
    package_path: str | Path,
    node_id: str,
    *,
    parent_id: str | None,
    ordered_sibling_ids: list[str],
) -> dict[str, list[dict[str, str]]]:
    """照这一份最终先后挪这个时间点以后，在场区间会颠倒的那几张卡（`GET /time-nodes/{id}/location-impact`，EXP-BATCH3 单 10 · T6）：
    `{invertedCards: [{kind, id, title}]}`，不会颠倒的是空的。只问、不写。

    接口那一笔（STRUCT IFACE）：形状定死，还不算（恒为空）；整活接上。"""
    return {"invertedCards": []}


def relocate_time_node(
    package_path: str | Path,
    node_id: str,
    *,
    parent_id: str | None,
    ordered_sibling_ids: list[str],
    confirm_inverted: Sequence[str] | None = None,
) -> dict[str, int]:
    """Move a node using the target sibling group's complete final order.

    `confirm_inverted`：作者确认过、挪了以后在场区间会颠倒的那几张卡的 id（EXP-BATCH3 单 10 · T6）。会颠倒的卡没被它全盖住就不挪、抛
    `CardExistenceInverted`（接口那一笔：还不查，整活接上）。"""
    if len(ordered_sibling_ids) != len(set(ordered_sibling_ids)):
        raise TimeNodeConstraintError("ordered sibling ids must be unique")
    with _write_package(package_path) as conn:
        node = _node(conn, node_id)
        _validate_parent(conn, parent_id)
        if parent_id in set(time_subtree_ids(conn, node_id)):
            raise TimeNodeConstraintError("time node cannot be moved into its own subtree")

        old_parent = node["parent_id"]
        old_order = [row["id"] for row in _siblings(conn, old_parent) if row["id"] != node_id]
        target_existing = [row["id"] for row in _siblings(conn, parent_id) if row["id"] != node_id]
        expected = set(target_existing) | {node_id}
        if set(ordered_sibling_ids) != expected or len(ordered_sibling_ids) != len(expected):
            raise TimeNodeConstraintError(
                "ordered sibling ids must be the complete target sibling group"
            )

        affected = list(dict.fromkeys([*old_order, *target_existing, node_id]))
        _park(conn, affected)
        if old_parent != parent_id:
            _write_order(conn, old_parent, old_order)
        _write_order(conn, parent_id, ordered_sibling_ids)
        revision = _bump_revision(conn)
    return {"revision": revision}


def dissolve_folder(package_path: str | Path, folder_id: str) -> dict[str, int]:
    """Remove only a folder and splice its children into its former position."""
    with _write_package(package_path) as conn:
        folder = _node(conn, folder_id)
        if folder["kind"] != "folder":
            raise TimeNodeConstraintError("only folders can be dissolved")
        parent_id = folder["parent_id"]
        siblings = _siblings(conn, parent_id)
        children = _siblings(conn, folder_id)
        folder_index = next(i for i, row in enumerate(siblings) if row["id"] == folder_id)
        final_order = [row["id"] for row in siblings if row["id"] != folder_id]
        final_order[folder_index:folder_index] = [row["id"] for row in children]

        affected = [row["id"] for row in siblings] + [row["id"] for row in children]
        _park(conn, affected)
        for child in children:
            conn.execute("UPDATE time_node SET parent_id=? WHERE id=?", (parent_id, child["id"]))
        conn.execute("DELETE FROM time_node WHERE id=?", (folder_id,))
        _write_order(conn, parent_id, final_order)
        revision = _bump_revision(conn)
    return {"revision": revision}


def regroup_folder(
    package_path: str | Path,
    folder_id: str,
    *,
    parent_id: str | None,
    position: int,
    title: str,
    description: str,
    child_ids: list[str],
) -> dict[str, int]:
    """`dissolve_folder` 的反过来（H 单，撤回 AI 提议的「解散分组」）：一个事务里照原来的 id、名字、说明，在 `parent_id` 底下第
    `position` 格把分组建回来，再把 `child_ids` 按这个先后挪回它里面（孩子底下的照旧跟着它们）。

    前提——时间轴还是解散之后那个样子，不成立就 `TimeNodeRegroupMismatch`（409 `regroup_mismatch`），一笔都不写：

    - 那个 id 现在空着（分组没被别的写法建回来过）；
    - `parent_id` 是最上层或一个还在的分组；
    - `child_ids` 现在都挂在 `parent_id` 底下，从第 `position` 个起连着，先后和记录一样。

    id 不核 ULID：放回的是原来那个 id（样例书的分组 `sf1` 那样的也要放得回去），不是新铸的。
    """
    if not folder_id:
        raise TimeNodeConstraintError("time node id must not be empty")
    if position < 0:
        raise TimeNodeConstraintError("time node position must be non-negative")
    if not child_ids or len(child_ids) != len(set(child_ids)):
        raise TimeNodeConstraintError("child ids must be a non-empty list without repeats")
    with _write_package(package_path) as conn:
        if conn.execute("SELECT 1 FROM time_node WHERE id=?", (folder_id,)).fetchone():
            raise TimeNodeRegroupMismatch("the folder id is taken again")
        if parent_id is not None:
            parent = conn.execute("SELECT kind FROM time_node WHERE id=?", (parent_id,)).fetchone()
            if parent is None or parent["kind"] != "folder":
                raise TimeNodeRegroupMismatch("the parent is no longer a folder on the timeline")
        siblings = [row["id"] for row in _siblings(conn, parent_id)]
        if siblings[position:position + len(child_ids)] != child_ids:
            raise TimeNodeRegroupMismatch("the children are no longer in a row at that position under that parent")

        remaining = siblings[:position] + [folder_id] + siblings[position + len(child_ids):]
        _park(conn, siblings)
        conn.execute(
            "INSERT INTO time_node VALUES(?,?,?,?,?,?)",
            (folder_id, parent_id, -1 - len(siblings), "folder", title, description),
        )
        _write_order(conn, folder_id, child_ids)
        _write_order(conn, parent_id, remaining)
        revision = _bump_revision(conn)
    return {"revision": revision}


def time_subtree_ids(conn: sqlite3.Connection, time_node_id: str) -> list[str]:
    rows = conn.execute(
        """
        WITH RECURSIVE doomed(id) AS (
          SELECT id FROM time_node WHERE id=?
          UNION ALL
          SELECT n.id FROM time_node n JOIN doomed d ON n.parent_id=d.id
        )
        SELECT id FROM doomed
        """,
        (time_node_id,),
    ).fetchall()
    if not rows:
        raise TimeNodeNotFoundError("no such time node")
    return [row["id"] for row in rows]


def _referencing_ids(conn: sqlite3.Connection, table: str, doomed: list[str]) -> list[str]:
    marks = ",".join("?" for _ in doomed)
    return [
        row["id"]
        for row in conn.execute(
            f"SELECT id FROM {table} WHERE time_point_id IN ({marks}) ORDER BY id", doomed
        )
    ]


def time_node_impact(package_path: str | Path, time_node_id: str) -> dict[str, int]:
    with open_package(package_path) as conn:
        doomed = time_subtree_ids(conn, time_node_id)
        return {
            "timeNodes": len(doomed),
            "planNodes": len(_referencing_ids(conn, "plan_node", doomed)),
            "textRefs": len(_referencing_ids(conn, "text_ref", doomed)),
            "chapters": len(_referencing_ids(conn, "chapter", doomed)),
            "cards": len(card_ids_referencing_time_nodes(conn, doomed)),
        }


def delete_time_node(package_path: str | Path, time_node_id: str, *, tombstone: bool = False) -> dict[str, Any]:
    tombstone_id: str | None = None
    tombstone_payload: dict[str, Any] | None = None
    with _write_package(package_path) as conn:
        doomed = time_subtree_ids(conn, time_node_id)
        if tombstone:
            from .tombstone import capture
            tombstone_payload = capture(conn, "timePointRemove", time_node_id)
        cleared = {
            "planNodes": _referencing_ids(conn, "plan_node", doomed),
            "textRefs": _referencing_ids(conn, "text_ref", doomed),
            "chapters": _referencing_ids(conn, "chapter", doomed),
            "cards": card_ids_referencing_time_nodes(conn, doomed),
        }
        root = _node(conn, time_node_id)
        survivors = [
            row["id"] for row in _siblings(conn, root["parent_id"]) if row["id"] != time_node_id
        ]
        for node_id in doomed:
            cascade_registry.clear_time_node(conn, node_id)
        # The self-referencing FK is ON DELETE CASCADE; deleting the root
        # removes the subtree after every registered reference is cleared.
        conn.execute("DELETE FROM time_node WHERE id=?", (time_node_id,))
        _park(conn, survivors)
        _write_order(conn, root["parent_id"], survivors)
        revision = _bump_revision(conn)
        if tombstone_payload is not None:
            from .collab import _connect
            from .tombstone import save
            with closed_after(_connect(package_path)) as collab_conn:
                tombstone_id = save(collab_conn, kind="timePointRemove", target_id=time_node_id, payload=tombstone_payload)
                collab_conn.commit()
    result = {"revision": revision, "deleted": doomed, "cleared": cleared}
    if tombstone_id is not None:
        result["tombstoneId"] = tombstone_id
    return result
