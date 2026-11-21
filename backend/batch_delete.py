"""批量删除（单子 order-batch-delete-be；PLAN `worker-out/batch-delete/plan.md` 第 3、5 节）。

作者 11-21：一次删 100 多章时只问一次、按类批量、统一算影响面；正文 / 故事线 / 大纲 / 设定卡 / 参考资料都能自己批量删；撤回「整批一起回来就够」。

- **影响面**（`impact`）：一次传多类多个 id，回按类合起来的数。**先算出这一批会带走的全部东西，只对剩下的数「受影响」，每样只数一次**：
  一段从第 3 章跨到第 5 章的对应正文、同一个计划节点被几章同时带走，都只算一次（PLAN 实测 108 章逐章加是 119、去重是 108）。
- **删**（`delete_batch`）：作者自己多选那一路。作品库**一个事务**：按 `KINDS` 的先后逐样「记下删之前的样子 + 在这个事务里删」（各类的
  `_delete_*_conn`，单条口子也调它），最后 revision 只往前走一格再提交；中途哪一样出错整批回滚、一个字不写。墓碑随后在协作库里一次写下，
  每一样一行、同一批记同一个 `batch_id`、`batch_seq` 记删的先后。
  同一批里被前面那一样连带删掉的（勾了文件夹又勾了里面的时间点、勾了节点又勾了它的下级、勾了故事线又勾了线上的节点）跳过、不另立墓碑——
  它已经在前面那一块墓碑里。批开始时就不在的：409 `changed`，一个字不写。锁、只读锁定都不拦这一路（只管 AI，PLAN 3.2）。
- **整批拿回**（`restore_batch`）：作品库一个事务里按 `batch_seq` **倒着**逐块复原（`tombstone.restore`，每一块照当时的书核一遍）。正着放会撞
  `sibling order changed`（PLAN 第 6 节实测）。哪一块对不上整批回滚，409 `already_modified`，说是哪一样、为什么（人话）。
"""
from __future__ import annotations

import json
import logging
import sqlite3
from collections.abc import Callable, Iterable, Mapping, Sequence
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import uuid4

from .storage import closed_after, load_work, open_package

_LOG = logging.getLogger(__name__)

# 删的先后，也是记墓碑的先后（拿回时倒着来）。先删「装着别的东西」的那几类，后面被它连带删掉的就跳过：故事线装着节点，节点装着对应正文；
# 章在节点之后（节点上指着这几章的对应正文跟节点一起没了，PLAN 3.1 跨类那一行）；关系卡在概念卡之前（两张被删的卡之间那一张单独记一块，
# 拿回时先回概念卡、再回关系卡，两端都在）。
KINDS: tuple[str, ...] = ("storyLine", "planNode", "chapter", "timePoint", "relation", "concept", "material")

TOMBSTONE_KIND: dict[str, str] = {
    "storyLine": "storyLineRemove", "planNode": "planNodeRemove", "chapter": "chapterRemove", "timePoint": "timePointRemove",
    "relation": "relationRemove", "concept": "conceptRemove", "material": "materialRemove",
}
_TABLE: dict[str, str] = {
    "storyLine": "story_line", "planNode": "plan_node", "chapter": "chapter", "timePoint": "time_node",
    "relation": "relation", "concept": "concept", "material": "material",
}
# 人话里每一类怎么叫、用什么量词（409 的 detail、历史那一条的标题）。
NOUN: dict[str, tuple[str, str]] = {
    "storyLine": ("故事线", "条"), "planNode": ("计划节点", "个"), "chapter": ("章", "章"), "timePoint": ("时间点", "个"),
    "relation": ("关系卡", "张"), "concept": ("设定卡", "张"), "material": ("参考资料", "份"),
}
# SQLite 一条语句里 `?` 的个数有上限（老版本 999），`IN (…)` 一次最多放这么多。
_CHUNK = 900


class BatchChanged(Exception):
    """要删的那几样里有已经不在的：整批不写（409 `changed`）。`missing` 是哪几样。"""

    def __init__(self, missing: list[dict[str, str]], detail: str) -> None:
        self.missing = missing
        self.detail = detail
        super().__init__(detail)


class BatchNotFound(Exception):
    """没有这一批（404）。"""


class BatchRestoreConflict(Exception):
    """这一批拿不回（409）：`code` 是 `already_restored`（拿回过了）或 `already_modified`（书变了）。`detail` 只放原因句、不带动作前缀，
    同 `/tombstones/{id}/restore`（`tombstone.plain_reasons` 头上 CONTROL 11-12 那条规矩，PLAN 3.3「同 `/tombstones/{id}/restore`」）；
    ~~「这一批里有一章章拿不回：……」~~（第一版自带动作、量词和名词同字时叠成「一章章」）。是哪一样在 `item`：`{kind, id, title}`，`kind` 同入参那一套。"""

    def __init__(self, code: str, detail: str, reasons: list[str] | None = None, item: dict[str, str] | None = None) -> None:
        self.code = code
        self.detail = detail
        self.reasons = reasons or []
        self.item = item
        super().__init__(detail)


def _now() -> str:
    return datetime.now(UTC).isoformat()


def _chunks(values: Sequence[str]) -> Iterable[Sequence[str]]:
    for start in range(0, len(values), _CHUNK):
        yield values[start:start + _CHUNK]


def normalize(items: Iterable[Mapping[str, Any]]) -> list[tuple[str, str]]:
    """（类, id）去重、保留先后。类不认识的在路由那一层就挡掉了（`DeletionItem.kind` 是枚举）。"""
    seen: set[tuple[str, str]] = set()
    out: list[tuple[str, str]] = []
    for item in items:
        key = (str(item["kind"]), str(item["id"]))
        if key not in seen and key[0] in TOMBSTONE_KIND:
            seen.add(key)
            out.append(key)
    return out


def _by_kind(items: Sequence[tuple[str, str]]) -> dict[str, list[str]]:
    out: dict[str, list[str]] = {kind: [] for kind in KINDS}
    for kind, item_id in items:
        out[kind].append(item_id)
    return out


def _amount(kind: str, count: int) -> str:
    noun, unit = NOUN[kind]
    return f"{count} {unit}" if noun == unit else f"{count} {unit}{noun}"


def summary(counts: Mapping[str, int]) -> str:
    """「108 章、2 个时间点」（照 `KINDS` 的先后；0 的不说）。"""
    return "、".join(_amount(kind, counts[kind]) for kind in KINDS if counts.get(kind))


# ---------------------------------------------------------------------------
# 影响面
# ---------------------------------------------------------------------------

def _subtree(roots: Iterable[str], parent_of: Mapping[str, str | None]) -> set[str]:
    children: dict[str | None, list[str]] = {}
    for node_id, parent in parent_of.items():
        children.setdefault(parent, []).append(node_id)
    out: set[str] = set()
    stack = [root for root in roots if root in parent_of]
    while stack:
        node_id = stack.pop()
        if node_id in out:
            continue
        out.add(node_id)
        stack.extend(children.get(node_id, []))
    return out


def _chapter_threads(package: str, chapter_ids: set[str]) -> int:
    """对话焦点停在这几章上的协作脉络，按脉络 id 去重（同 `manuscript._chapter_thread_count`：协作库没有就是 0，不建库）。"""
    if not chapter_ids:
        return 0
    path = Path(package).expanduser().resolve() / "collab.sqlite3"
    if not path.is_file():
        return 0
    conn: sqlite3.Connection | None = None
    try:
        conn = sqlite3.connect(path)
        rows = conn.execute("SELECT id, focus_json FROM thread").fetchall()
    except sqlite3.Error:
        return 0
    finally:
        if conn is not None:
            conn.close()
    hit: set[str] = set()
    for thread_id, focus_json in rows:
        try:
            focus = json.loads(focus_json)
        except (TypeError, json.JSONDecodeError):
            continue
        if isinstance(focus, dict) and focus.get("kind") == "chapter" and focus.get("id") in chapter_ids:
            hit.add(str(thread_id))
    return len(hit)


def impact(package: str | Path, items: Iterable[Mapping[str, Any]]) -> dict[str, Any]:
    """`POST /deletions/impact`：按类合起来的数（每一类一节），外加批里已经不在的那几样（`missing`）。

    两遍：第一遍算出这一批会带走的全部东西（`doomed`）；第二遍每一类只数「受影响、还没被这一批带走」的，每样只数一次。
    各类那几个键同单个删除的影响框（章同 `GET /chapters/{id}/delete-impact`，时间点同采纳那一路的 `_time_point_impact`……），前端那一个框照着说。
    """
    package = str(package)
    wanted = normalize(items)
    work = load_work(package)
    lines = {str(one["id"]) for one in work.get("lines") or []}
    nodes = {str(one["id"]): one for one in work.get("nodes") or []}
    chapters = {str(one["id"]): one for one in work.get("chapters") or []}
    times = {str(one["id"]): one for one in work.get("timeNodes") or []}
    concepts = {str(one["id"]): one for one in work.get("concepts") or []}
    relations = {str(one["id"]): one for one in work.get("relations") or []}
    materials = {str(one["id"]) for one in work.get("materials") or []}
    present = {"storyLine": lines, "planNode": set(nodes), "chapter": set(chapters), "timePoint": set(times),
               "relation": set(relations), "concept": set(concepts), "material": materials}
    missing = [{"kind": kind, "id": item_id} for kind, item_id in wanted if item_id not in present[kind]]
    chosen = _by_kind([(kind, item_id) for kind, item_id in wanted if item_id in present[kind]])

    refs = {str(ref["id"]): (node_id, ref) for node_id, node in nodes.items() for ref in node.get("textRefs") or []}

    def ref_chapters(ref: Mapping[str, Any]) -> set[str]:
        return {str(point.get("chapterId")) for point in (ref.get("from") or {}, ref.get("to") or {}) if point.get("chapterId")}

    # —— 第一遍：这一批会带走的 ——
    line_nodes = {node_id for node_id, node in nodes.items() if str(node.get("lineId")) in set(chosen["storyLine"])}
    node_parent = {node_id: (None if node.get("parentId") is None else str(node.get("parentId"))) for node_id, node in nodes.items()}
    picked_subtrees = _subtree(chosen["planNode"], node_parent)
    doomed_nodes = line_nodes | picked_subtrees
    node_refs = {ref_id for ref_id, (node_id, _ref) in refs.items() if node_id in doomed_nodes}
    doomed_chapters = set(chosen["chapter"])
    chapter_refs = {ref_id for ref_id, (_node, ref) in refs.items() if ref_chapters(ref) & doomed_chapters}
    doomed_refs = node_refs | chapter_refs
    time_parent = {time_id: (None if one.get("parentId") is None else str(one.get("parentId"))) for time_id, one in times.items()}
    doomed_times = _subtree(chosen["timePoint"], time_parent)
    doomed_concepts = set(chosen["concept"])
    concept_relations = {rel_id for rel_id, rel in relations.items() if {str(rel.get("aId")), str(rel.get("bId"))} & doomed_concepts}
    doomed_relations = set(chosen["relation"]) | concept_relations

    sections: list[dict[str, Any]] = []

    def section(kind: str, counted: dict[str, int]) -> None:
        if chosen[kind]:
            sections.append({"kind": kind, "count": len(chosen[kind]), "impact": counted})

    # —— 第二遍：每一类数自己那一份，前面已经算进去的不再算 ——
    line_refs = {ref_id for ref_id, (node_id, _ref) in refs.items() if node_id in line_nodes}
    section("storyLine", {"planNodes": len(line_nodes), "textRefs": len(line_refs)})
    own_nodes = picked_subtrees - line_nodes
    section("planNode", {
        "children": len(own_nodes - set(chosen["planNode"])),
        "textRefs": len({ref_id for ref_id, (node_id, _ref) in refs.items() if node_id in own_nodes}),
    })
    own_refs = chapter_refs - node_refs
    section("chapter", {
        "textRefs": len(own_refs),
        "planNodes": len({refs[ref_id][0] for ref_id in own_refs}),
        "beats": sum(len(chapters[chapter_id].get("beats") or []) for chapter_id in chosen["chapter"]),
        "threads": _chapter_threads(package, doomed_chapters),
    })
    inside = doomed_times - set(chosen["timePoint"])
    cards = [card for card_id, card in concepts.items() if card_id not in doomed_concepts]
    cards += [card for rel_id, card in relations.items() if rel_id not in doomed_relations]

    def cells(card: Mapping[str, Any]) -> int:
        values = card.get("fieldValues")
        return sum(1 for history in (values.values() if isinstance(values, Mapping) else []) if isinstance(history, Mapping)
                   for at in history if at in doomed_times)

    section("timePoint", {
        "isGroup": sum(1 for time_id in chosen["timePoint"] if times[time_id].get("kind") == "folder"),
        "points": sum(1 for time_id in inside if times[time_id].get("kind") == "point"),
        "folders": sum(1 for time_id in inside if times[time_id].get("kind") == "folder"),
        "planNodes": sum(1 for node_id, node in nodes.items() if node_id not in doomed_nodes and node.get("timePointId") in doomed_times),
        "textRefs": sum(1 for ref_id, (_node, ref) in refs.items() if ref_id not in doomed_refs and ref.get("timePointId") in doomed_times),
        "chapters": sum(1 for chapter_id, chapter in chapters.items() if chapter_id not in doomed_chapters and chapter.get("timePointId") in doomed_times),
        "snapshots": sum(1 for card in cards if any(at in doomed_times for at in card.get("snapshots") or {})),
        "valueCards": sum(1 for card in cards if cells(card)),
        "values": sum(cells(card) for card in cards),
        "bounds": sum(1 for card in cards if card.get("existsFrom") in doomed_times or card.get("existsUntil") in doomed_times),
    })
    section("relation", {})
    section("concept", {"relations": len(concept_relations - set(chosen["relation"]))})
    section("material", {})
    return {"sections": sections, "missing": missing}


# ---------------------------------------------------------------------------
# 删一批
# ---------------------------------------------------------------------------

def _deleters() -> dict[str, Callable[[sqlite3.Connection, str], tuple[dict[str, Any], dict[str, Any] | None]]]:
    from .cards import _delete_card_conn
    from .manuscript import _delete_chapter_conn
    from .materials import _delete_material_conn
    from .plan import _delete_plan_node_conn, _delete_story_line_conn
    from .timeline import _delete_time_node_conn

    return {
        "storyLine": lambda conn, item_id: _delete_story_line_conn(conn, item_id, tombstone=True),
        "planNode": lambda conn, item_id: _delete_plan_node_conn(conn, item_id, tombstone=True),
        "chapter": lambda conn, item_id: _delete_chapter_conn(conn, item_id, tombstone=True),
        "timePoint": lambda conn, item_id: _delete_time_node_conn(conn, item_id, tombstone=True),
        "relation": lambda conn, item_id: _delete_card_conn(conn, "relation", item_id, tombstone=True),
        "concept": lambda conn, item_id: _delete_card_conn(conn, "concept", item_id, tombstone=True),
        "material": lambda conn, item_id: _delete_material_conn(conn, item_id, tombstone=True),
    }


def _exists(conn: sqlite3.Connection, kind: str, item_id: str) -> bool:
    return conn.execute(f"SELECT 1 FROM {_TABLE[kind]} WHERE id=?", (item_id,)).fetchone() is not None


def _missing_detail(missing: list[dict[str, str]]) -> str:
    counts: dict[str, int] = {}
    for one in missing:
        counts[one["kind"]] = counts.get(one["kind"], 0) + 1
    # 只说原因（PLAN 3.2「第 105 章已经不在了。」那一类），「删除失败：」前端加；~~「……已经不在了，这一批没有删除。请刷新后重选。」~~（第一版带了动作和建议）。
    return f"要删除的内容里有 {summary(counts)}已经不在了。"


@dataclass
class _Stone:
    kind: str
    target_id: str
    payload: dict[str, Any]


def delete_batch(package: str | Path, items: Iterable[Mapping[str, Any]]) -> dict[str, Any]:
    """`POST /deletions`：一个事务删一批（见文件头）。回 `{revision, batchId, deleted: {类: [id…]}, cleared: {…}, skipped: [{kind, id}]}`；
    `deleted` 每一类是这一样连同它连带删掉的全部 id（同单个删除回包的 `deleted`），`skipped` 是被前面那一样连带删掉、没单另记的那几样。"""
    from .plan import _bump, _write_package

    package = str(package)
    wanted = normalize(items)
    chosen = _by_kind(wanted)
    deleters = _deleters()
    deleted: dict[str, list[str]] = {kind: [] for kind in KINDS if chosen[kind]}
    cleared: dict[str, list[str]] = {}
    skipped: list[dict[str, str]] = []
    stones: list[_Stone] = []
    with _write_package(package) as conn:
        missing = [{"kind": kind, "id": item_id} for kind, item_id in wanted if not _exists(conn, kind, item_id)]
        if missing:
            raise BatchChanged(missing, _missing_detail(missing))
        for kind in KINDS:
            for item_id in chosen[kind]:
                if not _exists(conn, kind, item_id):
                    # 批开始时在、现在不在：被这一批前面那一样连带删掉了（它在那一块墓碑里，拿回时一起回来）。
                    skipped.append({"kind": kind, "id": item_id})
                    continue
                body, payload = deleters[kind](conn, item_id)
                deleted[kind].extend(str(one) for one in body.get("deleted") or [])
                for key, ids in (body.get("cleared") or {}).items():
                    bucket = cleared.setdefault(str(key), [])
                    bucket.extend(str(one) for one in ids if str(one) not in bucket)
                if payload is not None:
                    stones.append(_Stone(TOMBSTONE_KIND[kind], item_id, payload))
        revision = _bump(conn)
    batch_id = uuid4().hex
    _save_stones(package, batch_id, stones)
    return {"revision": revision, "batchId": batch_id, "deleted": deleted, "cleared": cleared, "skipped": skipped}


def _save_stones(package: str, batch_id: str, stones: Sequence[_Stone]) -> None:
    """一批的墓碑在协作库里一次写下（同一个 `batch_id`，`batch_seq` 记删的先后）。作品那一笔已经提交：同单个删除，两个文件，这一笔在后。"""
    from .collab import _connect
    from .tombstone import save

    with closed_after(_connect(package)) as collab_conn:
        for seq, stone in enumerate(stones):
            save(collab_conn, kind=stone.kind, target_id=stone.target_id, payload=stone.payload, batch_id=batch_id, batch_seq=seq)
        collab_conn.commit()


# ---------------------------------------------------------------------------
# 整批拿回
# ---------------------------------------------------------------------------

def batch_rows(package: str | Path, batch_id: str) -> list[dict[str, Any]]:
    """这一批的墓碑，照删的先后（`batch_seq`）。只读：表、列都还没有就是没有这一批，不建表。"""
    from .collab import _connect
    from .tombstone import has_batch_columns

    with closed_after(_connect(str(package))) as conn:
        try:
            if not has_batch_columns(conn):
                return []
            rows = conn.execute(
                "SELECT id, kind, target_id, payload_json FROM tombstone WHERE batch_id=? ORDER BY batch_seq, id", (batch_id,)
            ).fetchall()
        except sqlite3.OperationalError as exc:
            if "no such table" in str(exc):
                return []
            raise
    return [{"id": str(row[0]), "kind": str(row[1]), "targetId": str(row[2]), "payload": json.loads(row[3])} for row in rows]


def restore_batch(package: str | Path, batch_id: str) -> dict[str, Any]:
    """`POST /deletions/{batchId}/restore`：倒着逐块复原、一个事务、revision 走一格（见文件头）。回 `{revision, batchId, restored: [{kind, id}]}`。"""
    from . import tombstone

    package = str(package)
    rows = batch_rows(package, batch_id)
    if not rows:
        raise BatchNotFound(batch_id)
    spent = [row for row in rows if tombstone.is_spent(package, row["id"])]
    if spent:
        # 同单个那一句「这条删除已撤回。」、时间线上这一批的 why。
        raise BatchRestoreConflict("already_restored", "这一批删除已撤回。")
    restored: list[dict[str, str]] = []
    with open_package(package) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            for row in reversed(rows):
                try:
                    tombstone.restore(conn, row["kind"], row["payload"])
                except tombstone.RestoreConflict as exc:
                    from .tombstone_more import describe

                    kind = next((kind for kind, stone_kind in TOMBSTONE_KIND.items() if stone_kind == row["kind"]), str(row["kind"]))
                    try:
                        title = describe(str(row["kind"]), row["payload"])[0]
                    except (AttributeError, KeyError, TypeError, ValueError):
                        title = ""
                    raise BatchRestoreConflict(
                        "already_modified", tombstone.plain_reasons(row["kind"], exc.reasons), exc.reasons,
                        {"kind": kind, "id": str(row["targetId"]), "title": title},
                    ) from None
                restored.append({"kind": row["kind"], "id": row["targetId"]})
            conn.execute("UPDATE work SET revision=revision+1 WHERE id=1")
            revision = int(conn.execute("SELECT revision FROM work WHERE id=1").fetchone()[0])
        except BaseException:
            conn.rollback()
            raise
        conn.commit()
    _mark_spent(package, [row["id"] for row in rows])
    return {"revision": revision, "batchId": batch_id, "restored": restored}


def _mark_spent(package: str, tombstone_ids: Sequence[str]) -> None:
    from .collab import _connect
    from .tombstone import _ensure_spent_table

    try:
        with closed_after(_connect(package)) as conn:
            _ensure_spent_table(conn)
            now = _now()
            conn.executemany("INSERT OR IGNORE INTO tombstone_spent(tombstone_id, restored_at) VALUES(?,?)", [(one, now) for one in tombstone_ids])
            conn.commit()
    except (OSError, sqlite3.DatabaseError) as exc:
        # 同 `tombstone.restore_tombstone`：书已经放回去了；没记上的话再拿一次会撞上 id 已被占，照样 409。
        _LOG.warning("batch restored but not marked spent: %s", type(exc).__name__)
