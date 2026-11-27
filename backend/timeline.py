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
from collections.abc import Collection, Iterator, Mapping, Sequence
from contextlib import contextmanager
from pathlib import Path
from typing import Any, cast

from . import base_check, tombstone_more
from .aggregate import cascade_registry
from .cards import card_ids_referencing_time_nodes, point_order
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
# {swaps} 是确认以后每一张卡对调成什么样（`SWAP_LINE` 一张一句、用「；」连）。
INVERTED_DETAIL = "挪了以后，这几张卡的登场时间会排到退场时间后面（在场区间颠倒）：{names}。要挪先确认；确认后{swaps}。"
SWAP_LINE = "「{title}」的在场区间改成从「{start}」到「{end}」"
# 作者确认以后那几张卡的在场区间怎么办：作者 11-05 定 ③ 起止对调（合同 `timeMove.afterConfirm`）——登场时间换成原来的退场时间、退场时间换成原来的
# 登场时间，挪完以后不再颠倒、原样再存能存。~~照 `card_existence_impact` 那一套确认了就照写~~：那一套不动区间，照做以后仍然颠倒（卡任何时刻
# 都不出场、原样再存被拒），单子停下来问了。
INVERTED_AFTER_CONFIRM = "swap"
# AI（decide_proposals）和全自动替身替作者按 time.point.move 的「应用」被 409 挡下、前端那只手报 needs_author 时，回给模型的那一句（`adopt.needs_author_why`，
# CONTROL 11-06：fe 报 structure「留下的」1）。~~照 H1 回「作者在提议之后改过这一处，要作者自己看过点「覆盖应用」」~~：挪时间点挡下它的不是这件事，
# 卡上也没有「覆盖应用」。同 `contracts/structure-ops.json` 的 `timeMove.aiHandWhy`。
INVERTED_NEEDS_AUTHOR = "挪这个时间点会让几张卡的在场区间颠倒（登场时间排到退场时间后面），要作者自己确认；这一条没有写进作品，留给作者"


class CardExistenceInverted(PackageError):
    """挪这个时间点会让几张卡的在场区间颠倒（登场时间排到退场时间后面），作者没确认它们（`confirm_inverted` 没盖住）：书不动，接口回 409
    `card_existence_inverts`，带那几张卡（`cards`：`[{kind, id, title}]`）。"""

    def __init__(self, cards: list[dict[str, Any]]) -> None:
        super().__init__(INVERTED_DETAIL.format(
            names="、".join(f"「{card['title']}」" for card in cards),
            swaps="；".join(SWAP_LINE.format(title=card["title"], start=card["untilTitle"], end=card["fromTitle"]) for card in cards),
        ))
        self.cards = [_public(card) for card in cards]


def _public(card: dict[str, Any]) -> dict[str, str]:
    """给接口的那一份（`InvertedCard`）：`{kind, id, title}`。"""
    return {"kind": card["kind"], "id": card["id"], "title": card["title"]}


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
    base: Mapping[str, Any] | None = None,
) -> dict[str, int]:
    """改时间点 / 分组的名字、说明（`None` = 不改那一格）。`base`（BASECHECK）：`{title?, description?}` 改之前的那几格。"""
    if title is None and description is None:
        raise TimeNodeConstraintError("time node update is empty")
    with _write_package(package_path) as conn:
        _node(conn, node_id)
        if base:
            row = conn.execute("SELECT title, description FROM time_node WHERE id=?", (node_id,)).fetchone()
            incoming = {key: value for key, value in (("title", title), ("description", description)) if value is not None}
            base_check.verify(base, incoming, {"title": row["title"], "description": row["description"]})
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


def _ranks(conn: sqlite3.Connection) -> dict[str, int]:
    return {point_id: rank for rank, point_id in enumerate(point_order(conn))}


def _bounded_cards(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    """登场、退场时间都定了的设定卡（概念卡在前、关系卡在后，各按 id）：`{kind, id, title, from, until}`，`title` 是屏幕上的名字。"""
    names = {row["id"]: row["title"] for row in conn.execute("SELECT id, title FROM concept")}
    cards: list[dict[str, Any]] = [
        {"kind": "concept", "id": row["id"], "title": row["title"], "from": row["exists_from"], "until": row["exists_until"]}
        for row in conn.execute(
            "SELECT id, title, exists_from, exists_until FROM concept "
            "WHERE exists_from IS NOT NULL AND exists_until IS NOT NULL ORDER BY id"
        )
    ]
    for row in conn.execute(
        "SELECT id, a_id, b_id, directed, exists_from, exists_until FROM relation "
        "WHERE exists_from IS NOT NULL AND exists_until IS NOT NULL ORDER BY id"
    ):
        arrow = "→" if row["directed"] else "—"
        cards.append({"kind": "relation", "id": row["id"], "title": f"{names.get(row['a_id'], '')} {arrow} {names.get(row['b_id'], '')}",
                      "from": row["exists_from"], "until": row["exists_until"]})
    return cards


def _inverted(conn: sqlite3.Connection, before: dict[str, int]) -> list[dict[str, Any]]:
    """照库里现在的先后，登场时间排到退场时间后面、`before`（挪之前那一份先后）里不是这样的那几张卡：`{kind, id, title, from, until,
    fromTitle, untilTitle}`（后两格是那两个时间点屏幕上的名字，说对调成什么样用；给接口的那一份见 `_public`）。"""
    after = _ranks(conn)
    titles = {row["id"]: row["title"] for row in conn.execute("SELECT id, title FROM time_node")}

    def inverted(ranks: dict[str, int], card: dict[str, Any]) -> bool:
        return card["from"] in ranks and card["until"] in ranks and ranks[card["from"]] > ranks[card["until"]]

    return [{**card, "fromTitle": titles.get(card["from"], ""), "untilTitle": titles.get(card["until"], "")}
            for card in _bounded_cards(conn) if inverted(after, card) and not inverted(before, card)]


def _apply_location(conn: sqlite3.Connection, node_id: str, parent_id: str | None, ordered_sibling_ids: list[str]) -> None:
    """照目标那一层的完整最终先后挪（不打 revision）：`relocate_time_node` 照它写，`location_impact` 照它算完回滚。"""
    if len(ordered_sibling_ids) != len(set(ordered_sibling_ids)):
        raise TimeNodeConstraintError("ordered sibling ids must be unique")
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


def location_impact(
    package_path: str | Path,
    node_id: str,
    *,
    parent_id: str | None,
    ordered_sibling_ids: list[str],
) -> dict[str, list[dict[str, str]]]:
    """照这一份最终先后挪这个时间点以后，在场区间会颠倒的那几张卡（`GET /time-nodes/{id}/location-impact`，EXP-BATCH3 单 10 · T6）：
    `{invertedCards: [{kind, id, title}]}`，不会颠倒的是空的。只问、不写：同 `relocate_time_node` 那一套在一个事务里挪了、量了、回滚。"""
    with open_package(package_path) as conn:
        conn.execute("BEGIN")
        try:
            before = _ranks(conn)
            _apply_location(conn, node_id, parent_id, ordered_sibling_ids)
            return {"invertedCards": [_public(card) for card in _inverted(conn, before)]}
        finally:
            conn.rollback()


def _settle_inverted(conn: sqlite3.Connection, cards: list[dict[str, Any]]) -> None:
    """作者确认了挪：那几张卡的登场、退场对调（`INVERTED_AFTER_CONFIRM` = swap，作者 11-05 定），挪完以后不再颠倒。同一个写事务里，挪不成就一起回滚。"""
    if INVERTED_AFTER_CONFIRM != "swap":
        raise NotImplementedError(f"在场区间颠倒以后的处理没接上：{INVERTED_AFTER_CONFIRM}")
    for card in cards:
        table = "concept" if card["kind"] == "concept" else "relation"
        conn.execute(f"UPDATE {table} SET exists_from=?, exists_until=? WHERE id=?", (card["until"], card["from"], card["id"]))


def relocate_time_node(
    package_path: str | Path,
    node_id: str,
    *,
    parent_id: str | None,
    ordered_sibling_ids: list[str],
    confirm_inverted: Sequence[str] | None = None,
) -> dict[str, int]:
    """Move a node using the target sibling group's complete final order.

    `confirm_inverted`：作者确认过、挪了以后在场区间会颠倒的那几张卡的 id（EXP-BATCH3 单 10 · T6）。~~挪了不查~~：设定卡的登场时间被挪到退场时间
    后面，那张卡任何时刻都不出场（AI 也照这个认），原样再存一次区间被拒。会颠倒的没被它全盖住就不挪（事务回滚、书不动）、抛
    `CardExistenceInverted`，带会颠倒的全部那几张（前端一次确认全）。"""
    confirmed = set(confirm_inverted or ())
    with _write_package(package_path) as conn:
        before = _ranks(conn)
        _apply_location(conn, node_id, parent_id, ordered_sibling_ids)
        inverted = _inverted(conn, before)
        if any(card["id"] not in confirmed for card in inverted):
            raise CardExistenceInverted(inverted)
        if inverted:
            _settle_inverted(conn, inverted)
        revision = _bump_revision(conn)
    return {"revision": revision}


def move_time_node_after(
    conn: sqlite3.Connection,
    node_id: str,
    *,
    parent_id: str | None,
    after_id: str | None,
    confirm_inverted: Collection[str] = (),
) -> list[dict[str, str]]:
    """挪一个时间点 / 分组到 `parent_id` 底下（`None` = 最外层）、排在 `after_id` 后面（采纳 / 撤回「挪时间点」那一笔，单子 order-adopt-b5）：收已经开着的
    写事务、不打 revision。目标那一层照**这一刻**库里那一份现拼（`plan.place_after`，CONTROL 11-27 定；~~前端 `slotFor` + `planTimeMove` 照页面上那一份
    拼好整组发 `PUT …/location`~~），之后同 `relocate_time_node`：上级要是分组、不进自己的子树（`_apply_location`，422），会颠倒的没被 `confirm_inverted`
    全盖住抛 `CardExistenceInverted`（书不动，事务由调用方回滚），盖住了就对调（`_settle_inverted`）。

    交回当场对调了的那几张卡 `[{kind, id, title}]`（采纳记录里的 `swapped`：~~`relocate_time_node` 只回 revision、外面看不见对调了哪几张~~）。
    节点不在、落点不在那一层（含排在它自己后面）是 `NotFoundError` / `TimeNodeNotFoundError`。"""
    from .plan import place_after

    _node(conn, node_id)
    ordered = place_after([str(row["id"]) for row in _siblings(conn, parent_id)], node_id, after_id)
    before = _ranks(conn)
    _apply_location(conn, node_id, parent_id, ordered)
    inverted = _inverted(conn, before)
    confirmed = set(confirm_inverted)
    if any(card["id"] not in confirmed for card in inverted):
        raise CardExistenceInverted(inverted)
    if inverted:
        _settle_inverted(conn, inverted)
    return [_public(card) for card in inverted]


def dissolve_folder(package_path: str | Path, folder_id: str, *, tombstone: bool = False) -> dict[str, Any]:
    """Remove only a folder and splice its children into its former position."""
    with _write_package(package_path) as conn:
        payload = _dissolve_folder_conn(conn, folder_id, tombstone=tombstone)
        revision = _bump_revision(conn)
    return tombstone_more.attach(package_path, {"revision": revision}, "timeFolderDissolve", folder_id, payload)


def _dissolve_folder_conn(conn: sqlite3.Connection, folder_id: str, *, tombstone: bool = False) -> dict[str, Any] | None:
    """`dissolve_folder` 那一笔在给定的写事务里做：不提交、不打 revision、不存墓碑，交回墓碑那一份（没带 `tombstone` 是 None）。采纳「解散时间分组」那一笔
    （`adopt_rest5`，单子 order-adopt-b5）在同一个事务里先核「它还是分组、里面至少一个」。"""
    folder = _node(conn, folder_id)
    if folder["kind"] != "folder":
        raise TimeNodeConstraintError("only folders can be dissolved")
    payload = tombstone_more.capture(conn, "timeFolderDissolve", folder_id) if tombstone else None  # 单 31 第一步 ①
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
    return payload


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


def _delete_time_node_conn(conn: sqlite3.Connection, time_node_id: str, *, tombstone: bool = False) -> tuple[dict[str, Any], dict[str, Any] | None]:
    """在给定的写事务里删一个时间点 / 文件夹（连同子树）：不提交、不 bump revision、不存墓碑（批量删除那一路，单子 order-batch-delete-be）。
    回（`{"deleted", "cleared"}`，墓碑那一份或 None）。单条口子 `delete_time_node` 调它再 bump、提交、存墓碑，行为不变。"""
    doomed = time_subtree_ids(conn, time_node_id)
    tombstone_payload: dict[str, Any] | None = None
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
    return {"deleted": doomed, "cleared": cleared}, tombstone_payload


def delete_time_node(package_path: str | Path, time_node_id: str, *, tombstone: bool = False) -> dict[str, Any]:
    tombstone_id: str | None = None
    with _write_package(package_path) as conn:
        body, tombstone_payload = _delete_time_node_conn(conn, time_node_id, tombstone=tombstone)
        revision = _bump_revision(conn)
        if tombstone_payload is not None:
            from .collab import _connect
            from .tombstone import save
            with closed_after(_connect(package_path)) as collab_conn:
                tombstone_id = save(collab_conn, kind="timePointRemove", target_id=time_node_id, payload=tombstone_payload)
                collab_conn.commit()
    result = {"revision": revision, **body}
    if tombstone_id is not None:
        result["tombstoneId"] = tombstone_id
    return result
