"""Deleting a time node, and the cascade every module hangs off it.

This is the one real caller of `cascade_registry`. Wave 1 exposes no write
route, so nothing here is reachable over HTTP yet; the use case exists now so
that `08-15` has somewhere to register its card cleanup (design 4.3(3)) and so
that wave 2's timeline routes call an already-tested function instead of
inventing a second cascade.

Deleting a folder deletes the stretch of time it holds. Dissolving a folder is
a different operation that touches no reference at all (design 3.3) and is
deliberately not folded in here as a flag.
"""
from __future__ import annotations

import sqlite3
from pathlib import Path
from typing import Any

from .aggregate import cascade_registry
from .storage import PackageError, open_package


def _clear_plan_node_time_point(conn: sqlite3.Connection, time_node_id: str) -> None:
    conn.execute(
        "UPDATE plan_node SET time_point_id=NULL WHERE time_point_id=?", (time_node_id,)
    )


def _clear_text_ref_time_point(conn: sqlite3.Connection, time_node_id: str) -> None:
    conn.execute(
        "UPDATE text_ref SET time_point_id=NULL WHERE time_point_id=?", (time_node_id,)
    )


def _clear_chapter_time_point(conn: sqlite3.Connection, time_node_id: str) -> None:
    conn.execute(
        "UPDATE chapter SET time_point_id=NULL WHERE time_point_id=?", (time_node_id,)
    )


# This tree owns three references to a time point; `08-15` registers its
# snapshot and existence-range cleanup the same way when it lands. Until then
# the cascade is complete, not partial.
for _action in (
    _clear_plan_node_time_point,
    _clear_text_ref_time_point,
    _clear_chapter_time_point,
):
    cascade_registry.register(_action)


def time_subtree_ids(conn: sqlite3.Connection, time_node_id: str) -> list[str]:
    """The node and everything under it, parents before children."""
    rows = conn.execute(
        """
        WITH RECURSIVE doomed(id) AS (
          SELECT id FROM time_node WHERE id = ?
          UNION ALL
          SELECT n.id FROM time_node n JOIN doomed d ON n.parent_id = d.id
        )
        SELECT id FROM doomed
        """,
        (time_node_id,),
    ).fetchall()
    if not rows:
        raise PackageError("no such time node")
    return [row["id"] for row in rows]


def time_node_impact(package_path: str | Path, time_node_id: str) -> dict[str, Any]:
    """What deleting this node would clear, so the author can see it first.

    `cards` stays 0 until `08-15` lands its backend; the field exists now so
    that adding it later is not a change to this tree's response shape.
    """
    with open_package(package_path) as conn:
        doomed = time_subtree_ids(conn, time_node_id)
        marks = ",".join("?" * len(doomed))

        def count(sql: str) -> int:
            return int(conn.execute(sql, doomed).fetchone()[0])

        return {
            "timeNodes": len(doomed),
            "planNodes": count(
                f"SELECT COUNT(*) FROM plan_node WHERE time_point_id IN ({marks})"
            ),
            "textRefs": count(
                f"SELECT COUNT(*) FROM text_ref WHERE time_point_id IN ({marks})"
            ),
            "chapters": count(
                f"SELECT COUNT(*) FROM chapter WHERE time_point_id IN ({marks})"
            ),
            "cards": 0,
        }


def delete_time_node(package_path: str | Path, time_node_id: str) -> dict[str, Any]:
    """Delete a time node and its subtree, clearing every reference to it.

    One transaction: either the moments are gone and nothing still points at
    them, or nothing changed at all.
    """
    with open_package(package_path) as conn:
        doomed = time_subtree_ids(conn, time_node_id)
        with conn:
            for node_id in doomed:
                cascade_registry.clear_time_node(conn, node_id)
            # The self-referencing FK is ON DELETE CASCADE, so removing the root
            # takes the subtree with it.
            conn.execute("DELETE FROM time_node WHERE id=?", (time_node_id,))
            conn.execute("UPDATE work SET revision = revision + 1 WHERE id=1")
        revision = conn.execute("SELECT revision FROM work WHERE id=1").fetchone()[0]
    return {"deleted": doomed, "revision": revision}
