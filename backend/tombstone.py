"""Tombstones for exact, conditional restoration of cascade deletions."""
from __future__ import annotations

import json
import logging
import sqlite3
from datetime import UTC, datetime
from pathlib import Path
from typing import Any
from uuid import uuid4

from . import tombstone_more
from .card_categories import ensure as ensure_category
from .card_categories import put_back as put_back_category
from .manuscript_structure import beat_row, chapter_row, text_ref_row, utf16_len, utf16_slice
from .storage import LOCK_TABLE, NotFoundError, closed_after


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
    """建表；老库补上批量删除那两列（单子 order-batch-delete-be）：`batch_id` 同一批删除记同一个、`batch_seq` 是这一批里删的先后（整批拿回时倒着来）。
    单个删除两格都是 NULL。老书里原有的墓碑只多出两格 NULL，内容一个字不动。"""
    conn.execute(
        """CREATE TABLE IF NOT EXISTS tombstone (
          id TEXT PRIMARY KEY,
          kind TEXT NOT NULL,
          target_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          payload_json TEXT NOT NULL
        )"""
    )
    columns = {str(row[1]) for row in conn.execute("PRAGMA table_info(tombstone)")}
    if "batch_id" not in columns:
        conn.execute("ALTER TABLE tombstone ADD COLUMN batch_id TEXT")
    if "batch_seq" not in columns:
        conn.execute("ALTER TABLE tombstone ADD COLUMN batch_seq INTEGER")
    conn.execute("CREATE INDEX IF NOT EXISTS tombstone_batch ON tombstone(batch_id, batch_seq)")


def has_batch_columns(conn: sqlite3.Connection) -> bool:
    """只读那几处问：这个库的墓碑表有没有批量那两列（老库从来没存过新墓碑就还没有）。表都没有也是 False。不建表、不改表。"""
    columns = {str(row[1]) for row in conn.execute("PRAGMA table_info(tombstone)")}
    return "batch_id" in columns and "batch_seq" in columns


def save(conn: sqlite3.Connection, *, kind: str, target_id: str, payload: dict[str, Any],
         batch_id: str | None = None, batch_seq: int | None = None) -> str:
    ensure_table(conn)
    tombstone_id = uuid4().hex
    conn.execute(
        "INSERT INTO tombstone(id,kind,target_id,created_at,payload_json,batch_id,batch_seq) VALUES(?,?,?,?,?,?,?)",
        (tombstone_id, kind, target_id, _now(), _json({"v": 1, **payload}), batch_id, batch_seq),
    )
    return tombstone_id


def get(package: str, tombstone_id: str) -> dict[str, Any] | None:
    from .collab import _connect

    with closed_after(_connect(package)) as conn:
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
    # 批量那两列不进回包（`GET /tombstones/{id}` 把这一份原样回出去，多一格回包就变了形，同 `_mark_spent` 头上那一条）；批号另有 `batch_of`。
    result.pop("batch_id", None)
    result.pop("batch_seq", None)
    return result


def batch_of(package: str, tombstone_id: str) -> str | None:
    """这一块墓碑是哪一批删除的（单个删除是 None）。只读：表、列都还没有就是 None。"""
    from .collab import _connect

    with closed_after(_connect(package)) as conn:
        try:
            if not has_batch_columns(conn):
                return None
            row = conn.execute("SELECT batch_id FROM tombstone WHERE id=?", (tombstone_id,)).fetchone()
        except sqlite3.OperationalError as exc:
            if "no such table" in str(exc):
                return None
            raise
    return None if row is None or row[0] is None else str(row[0])


# 通用复原口子（`POST /tombstones/{id}/restore`，CONTROL 10-06）认这几种：作者自己删了之后的 ⌘Z，删的时候带 `?tombstone=1`——
# 大纲上删节点（`planNodeRemove`，大纲那一单）、设定页删概念卡（`conceptRemove`，连带删掉的关系卡一起回来；EXP-BATCH4 单 20 · B7，
# 单子 order-be-concept-restore）。别的种类（时刻、关系、章、节拍、对应正文）今天只在采纳 AI 提议时打，撤回在那张提议卡上，作者
# 自己删那几种、也要 ⌘Z 的时候再放进来（卡和这里共用的是同一份复原：`restore_tombstone`）。
# ~~只靠前端自觉~~：这两种采纳 AI 提议时也打（删节点、删概念卡的提议），那一份归那张提议卡——从这里复原会绕过它，卡上照旧写着
# 「已采纳」、再去卡上撤回撞 409。所以通用口子见到有采纳记录指着的墓碑一律拒（`adopted_by`），作者自己删的那几笔照收。
# 单 31 第一步 ①（作者 11-10 批）：作者从界面删的每一种都放进来——原来那七种（时刻、计划节点、关系、设定卡、章、节拍、对应正文）加上
# `tombstone_more` 那九种。采纳 AI 提议时打的那几块照旧拒（`adopted_by`，到提议卡上撤回）。
GENERIC_RESTORE_KINDS: frozenset[str] = frozenset({"planNodeRemove", "conceptRemove", "timePointRemove", "relationRemove", "chapterRemove",
                                                   "beatRemove", "planNodeRefRemove"}) | tombstone_more.KINDS

# 通用口子拒「采纳 AI 提议时打的墓碑」那一句（409 `adopted_proposal` 的 `detail`）。
ADOPTED_BY_PROPOSAL = "这条删除来自采纳的 AI 提议，请在那张提议卡上撤回。"

# `validate` 的原因是给日志、测试看的短语；通用口子的 409 要说人话（CONTROL 10-06）。认不出的原样带上，不编。
_PLAIN_REASONS = {
    "plan_node ids are no longer absent": "这些计划节点的 id 已被其他节点占用。",
    "story line is missing": "原来所在的故事线已被删除。",
    "plan parent is missing": "原来的上级节点已被删除。",
    "sibling order changed": "同级节点的顺序已被修改。",
    "text reference chapter is missing": "节点的对应正文指向的章已被删除。",
    # 单子 order-be-restore-checks 第二条（exp T5）：节拍、时间点同 `validate_text_ref` / `validate_chapter` 那样核。
    "text reference beat is missing": "节点的对应正文指向的节拍已被删除或移到了其他章。",
    "text reference time point is missing": "节点的对应正文所在的时间点已被删除。",
    "plan node time point is missing": "节点所在的时间点已被删除。",
    # 第一条（exp T3）：删节拍的撤回。
    "beat text changed": "节拍原来覆盖的正文已被修改。",
    # 删概念卡（`conceptRemove`，单子 order-be-concept-restore）：`validate_concept` 和它连带的关系卡那几条（`validate_relation`）。
    "concept still exists": "这张设定卡的 id 已被其他设定卡占用。",
    "concept existence time point is missing": "设定卡的登场或退场时间点已被删除。",
    "snapshot time point is missing": "设定卡有一个版本所在的时间点已被删除。",
    "field value time point is missing": "设定卡有一个字段值所在的时间点已被删除。",
    "relation still exists": "一并删除的关系卡的 id 已被其他关系卡占用。",
    "relation endpoint is missing": "一并删除的关系卡另一端的设定卡已被删除。",
    "relation existence time point is missing": "一并删除的关系卡的登场或退场时间点已被删除。",
    # 单 31 第一步 ①：章、节拍、时间点、关系卡、对应正文作者删了也走通用口子（原来只从提议卡上撤回、这几句不上屏），每一条原因都要有人话
    # （`test_history_timeline.py` 按 AST 收齐 `validate` 能报的每一条来比）。
    "time_node ids are no longer absent": "这些时间点的 id 已被占用。",
    "chapter ids are no longer absent": "这一章的 id 已被其他章占用。",
    "beat ids are no longer absent": "节拍的 id 已被占用。",
    "text_ref ids are no longer absent": "对应正文的 id 已被占用。",
    "time parent is missing": "原来所在的时间文件夹已被删除。",
    "plan_node reference changed": "原来设在此时间点的计划节点已被修改或删除。",
    "text_ref reference changed": "原来设在此时间点的对应正文已被修改或删除。",
    "chapter reference changed": "原来设在此时间点的章已被修改或删除。",
    "card snapshot reference changed": "有设定卡在此时间点新增了版本。",
    "card snapshot card is missing": "在此时间点有版本的设定卡已被删除。",
    "card field value card is missing": "在此时间点有字段值的设定卡已被删除。",
    "card existence reference changed": "登场或退场设在此时间点的设定卡，登场或退场已被修改。",
    "chapter volume is missing": "原来所在的卷已被删除。",
    "chapter time point is missing": "章所在的时间点已被删除。",
    "text reference plan node is missing": "对应正文所属的计划节点已被删除。",
    "text reference position is occupied": "对应正文在计划节点里的原位置已被其他对应正文占用。",
    "beat chapter is missing": "节拍原来所在的章已被删除。",
    "beat range is outside chapter text": "章的正文已变短，节拍原来的范围超出了正文。",
    "beat range overlaps existing beat": "节拍原来的范围已被其他节拍占用。",
}

# 同一个短语放在不同种类的删除里，「它」说的不是同一样东西（单 COPYA A 段 1，be-strings「看到的问题」1、2）：按墓碑的种类另写一句，
# `plain_reason` 先查这里、再查上面那张通用的。新写的句子照常见软件的说法（preamble）。B 段（作者 11-12 采纳的叫法表）统一过：句号收尾、
# 已经没了 → 已被删除、占了 → 已被……占用、存在时间 → 登场或退场、时间段 / 分组 → 时间文件夹。
_PLAIN_REASONS_BY_KIND: dict[str, dict[str, str]] = {
    # 作者直接删的关系卡（单 31 第一步起能拿回）、采纳 AI 提议删的关系卡：不是「连带删掉的」（那是删设定卡那一种，用上面那三句）。
    "relationRemove": {
        "relation still exists": "这张关系卡的 id 已被其他关系卡占用。",
        "relation endpoint is missing": "这张关系卡另一端的设定卡已被删除。",
        "relation existence time point is missing": "这张关系卡的登场或退场时间点已被删除。",
    },
    # 删章：「它」是这一章，对应正文是跟着这一章一起删的那几条（上面那几句说的是节点「挂的」对应正文）。
    "chapterRemove": {
        "text reference plan node is missing": "这一章的对应正文所属的计划节点已被删除。",
        "text reference position is occupied": "这一章的对应正文在计划节点里的原位置已被其他对应正文占用。",
        "text reference chapter is missing": "这一章的对应正文指向的另一章已被删除。",
        "text reference beat is missing": "这一章的对应正文指向的节拍已被删除或移到了其他章。",
        "text reference time point is missing": "这一章的对应正文所在的时间点已被删除。",
    },
    # 删一条对应正文：「它」就是这一条，不是哪个节点「挂的」。
    "planNodeRefRemove": {
        "text reference chapter is missing": "这一处对应正文指向的章已被删除。",
        "text reference beat is missing": "这一处对应正文指向的节拍已被删除或移到了其他章。",
        "text reference time point is missing": "这一处对应正文所在的时间点已被删除。",
    },
    # 删时间点：没了的是存在时间设在这个时间点上的那张卡（`validate_time` 的 `refs["existence"]`），不是「这张卡」。
    "timePointRemove": {
        "card is missing": "登场或退场设在此时间点的设定卡已被删除。",
    },
    **tombstone_more.PLAIN_REASONS_BY_KIND,
}


def plain_reason(kind: str, reason: str) -> str:
    """一条原因说成人话：先按这块墓碑的种类挑，再查通用的那两张；都认不出的原样带上，不编。"""
    return (_PLAIN_REASONS_BY_KIND.get(kind, {}).get(reason) or _PLAIN_REASONS.get(reason)
            or tombstone_more.PLAIN_REASONS.get(reason, reason))


def _sentence(word: str) -> str:
    """一条原因收成一句（认不出原样带上的英文短语没有句号，补一个）。"""
    return word if word.endswith(("。", "！", "？")) else f"{word}。"


def plain_reasons(kind: str, reasons: list[str]) -> str:
    """撤回删除不行的那几条原因，说成句子（`kind` 是墓碑的种类：同一个短语在不同种类下说法不同），按先后接着排、重复的只说一次：「A。B。」。
    **只放原因句、不带动作前缀**（CONTROL 11-12）：409 的 detail、时间线上那一条的 why、提议卡 undo-check 的 plain 都是这一份，前缀
    （「撤回删除失败：」这一类）一律前端加。~~「复原不了：A；B」~~（A 段）、~~「撤回删除失败：A。B。」~~（B 段第一版，前端只好去重，时间线和
    undo-check 也带上了「失败」）。"""
    words = list(dict.fromkeys(plain_reason(kind, reason) for reason in reasons))
    return "".join(_sentence(word) for word in words)


def _ensure_spent_table(conn: sqlite3.Connection) -> None:
    conn.execute(
        "CREATE TABLE IF NOT EXISTS tombstone_spent (tombstone_id TEXT PRIMARY KEY, restored_at TEXT NOT NULL)"
    )


def is_spent(package: str | Path, tombstone_id: str) -> bool:
    """这一份墓碑复原过没有（不管从提议卡还是从通用口子）。只读：表还没有就是没复原过，不建表。"""
    from .collab import _connect

    with closed_after(_connect(package)) as conn:
        try:
            row = conn.execute("SELECT 1 FROM tombstone_spent WHERE tombstone_id=?", (tombstone_id,)).fetchone()
        except sqlite3.OperationalError as exc:
            if "no such table" in str(exc):
                return False
            raise
    return row is not None


def adopted_by(package: str | Path, tombstone_id: str) -> str | None:
    """哪一条提议的采纳记录指着这一份墓碑（回那一条的 id），没有就是 None。只读：协作库里还没有提议表就是没有，不建表。

    认的是采纳记录（`change_item.application_json` 的 `tombstoneId`，前端卡上「应用」那一路和后端 `adopt.adopt_items` 都记在这一格），
    不认提议的状态：卡上撤回会把记录清掉（`change_set.revert_status`），清掉之前它就是那张卡的。读不出来的记录（坏 JSON）跳过，同
    `collab._delete_proposals`。`LIKE` 只是先筛一遍（大小写、通配都只会多筛进来），认不认照解出来的那一格逐字比。"""
    from .collab import _connect

    with closed_after(_connect(package)) as conn:
        try:
            rows = conn.execute(
                "SELECT id, application_json FROM change_item WHERE application_json LIKE ? ORDER BY id",
                (f"%{tombstone_id}%",),
            ).fetchall()
        except sqlite3.OperationalError as exc:
            if "no such table" in str(exc):
                return None
            raise
    for row in rows:
        try:
            application = json.loads(row[1])
        except (TypeError, ValueError):
            continue
        if isinstance(application, dict) and application.get("tombstoneId") == tombstone_id:
            return str(row[0])
    return None


def _mark_spent(package: str | Path, tombstone_id: str) -> None:
    """记下「这一份复原过了」。另起一张表，不往 `tombstone` 里加列：`GET /tombstones/{id}` 把那一行原样回出去，加一列回包就变了形。"""
    from .collab import _connect

    with closed_after(_connect(package)) as conn:
        _ensure_spent_table(conn)
        conn.execute(
            "INSERT OR IGNORE INTO tombstone_spent(tombstone_id, restored_at) VALUES(?,?)", (tombstone_id, _now())
        )
        conn.commit()


def restore_tombstone(package: str | Path, tombstone: dict[str, Any]) -> tuple[int, dict[str, Any]]:
    """复原一份墓碑：一个事务里校验 + 复原 + revision 往前走一格，回（新 revision，复原了哪些）。

    提议卡撤回（`/change-items/{id}/restore-removed`）和通用口子（`/tombstones/{id}/restore`）共用这一份，不各写一套。状态对不上
    抛 `RestoreConflict`（库里一个字不动）。复原成了，在协作库里记一笔「这一份复原过了」（`is_spent`）——作品库和协作库是两个
    文件，这一笔在作品那一笔提交之后；万一没记上，再复原一次会撞上 id 已被占，照样是 409。
    """
    from .storage import open_package

    with open_package(package) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            restored = restore(conn, str(tombstone["kind"]), tombstone["payload"])
            conn.execute("UPDATE work SET revision=revision+1 WHERE id=1")
            revision = int(conn.execute("SELECT revision FROM work WHERE id=1").fetchone()[0])
        except BaseException:
            conn.rollback()
            raise
        conn.commit()
    try:
        _mark_spent(package, str(tombstone["id"]))
    except (OSError, sqlite3.DatabaseError) as exc:
        logging.getLogger(__name__).warning("tombstone restored but not marked spent: %s", type(exc).__name__)
    return revision, restored


def _ids(conn: sqlite3.Connection, table: str, where: str, args: tuple[Any, ...]) -> list[str]:
    return [str(row[0]) for row in conn.execute(f"SELECT id FROM {table} WHERE {where} ORDER BY position,id", args)]


def _explicit_locks(conn: sqlite3.Connection, where: str, args: list[Any] | tuple[Any, ...]) -> list[dict[str, Any]]:
    """要删的那几行身上的显式锁（单子 order-be-restore-checks 第三条，exp T12）。~~墓碑不记锁~~：删行时触发器把锁一起删掉（本意，见
    `storage._LOCK_TRIGGERS`），复原回来的东西就没了锁，AI 又改得动了。记进墓碑的 `locks`，复原时照原样建回（`_restore_locks`）。只记显式的，
    继承来的现算（`locks.effective_locks`）；没有锁表的残书是空的。"""
    if conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (LOCK_TABLE,)).fetchone() is None:
        return []
    return [_row(row) for row in conn.execute(
        f"SELECT kind,target_id,version_key,created_at FROM {LOCK_TABLE} WHERE {where} ORDER BY kind,target_id,version_key", tuple(args),
    )]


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
    # 卡上在这几刻写的字段值（迁移 12，C2）：删时间点一起删（`cards._clear_card_field_values`），复原一起放回。老墓碑没有这一格。
    references["fieldValues"] = [
        _row(row) for row in conn.execute(
            f"SELECT card_id,card_kind,field_id,time_point_id,value_json FROM card_field_value WHERE time_point_id IN ({marks}) "
            "ORDER BY card_kind,card_id,field_id,time_point_id", doomed,
        )
    ]
    for table, card_kind in (("concept", "concept"), ("relation", "relation")):
        for row in conn.execute(f"SELECT id,exists_from,exists_until FROM {table} WHERE exists_from IN ({marks}) OR exists_until IN ({marks})", [*doomed, *doomed]):
            
            data = _row(row)
            fields = []
            if data["exists_from"] in doomed: fields.append(("exists_from", data["exists_from"]))
            if data["exists_until"] in doomed: fields.append(("exists_until", data["exists_until"]))
            references["existence"].append({"cardKind": card_kind, "id": data["id"], "fields": fields})
    # 这几个时间点自己的锁，加上卡在这几刻的那一版的锁（那一刻的快照、字段值随时间点一起清掉，那一版就没了）。老墓碑没有这一格。
    locks = _explicit_locks(conn, f"(kind='time_point' AND target_id IN ({marks})) OR (kind='card_version' AND version_key IN ({marks}))",
                            [*doomed, *doomed])
    return {"rootId": target_id, "rootParentId": parent_id, "siblingsAfter": siblings_after, "nodes": [_row(row) for row in rows], "references": references,
            "locks": locks}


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
    return {"rootId": target_id, "rootParentId": parent_id, "siblingsAfter": siblings_after, "nodes": [_row(row) for row in rows], "textRefs": refs,
            "locks": _explicit_locks(conn, f"kind='plan_node' AND target_id IN ({marks})", ids)}


def capture_relation(conn: sqlite3.Connection, target_id: str) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM relation WHERE id=?", (target_id,)).fetchone()
    if row is None:
        raise NotFoundError("no such relation")
    snapshots = [_row(item) for item in conn.execute("SELECT * FROM card_snapshot WHERE card_kind='relation' AND card_id=? ORDER BY time_point_id", (target_id,))]
    # 关系卡上的字段值（迁移 12）：删关系一起删，复原一起放回（各时间点的历史原样）。老墓碑没有这一格。
    field_values = [
        _row(item) for item in conn.execute(
            "SELECT card_id,card_kind,field_id,time_point_id,value_json FROM card_field_value WHERE card_kind='relation' AND card_id=? "
            "ORDER BY field_id,time_point_id", (target_id,),
        )
    ]
    return {"relation": _row(row), "snapshots": snapshots, "fieldValues": field_values,
            "locks": _explicit_locks(conn, "kind IN ('card','card_version') AND target_id=?", (target_id,))}


def capture_concept(conn: sqlite3.Connection, target_id: str) -> dict[str, Any]:
    """删概念卡（E 单，作者 10-15「建议做的全做」）：这张卡、它的描述版本、字段值，外加外键会连带删掉的那几张关系卡——每张各一整套
    （同 `capture_relation`）。撤回照这一份整套放回（CONTROL 定：卡、连带的关系卡、各自的描述版本、字段值、分类）。"""
    row = conn.execute("SELECT * FROM concept WHERE id=?", (target_id,)).fetchone()
    if row is None:
        raise NotFoundError("no such concept")
    snapshots = [_row(item) for item in conn.execute("SELECT * FROM card_snapshot WHERE card_kind='concept' AND card_id=? ORDER BY time_point_id", (target_id,))]
    field_values = [
        _row(item) for item in conn.execute(
            "SELECT card_id,card_kind,field_id,time_point_id,value_json FROM card_field_value WHERE card_kind='concept' AND card_id=? "
            "ORDER BY field_id,time_point_id", (target_id,),
        )
    ]
    related = [str(item[0]) for item in conn.execute("SELECT id FROM relation WHERE a_id=? OR b_id=? ORDER BY id", (target_id, target_id))]
    return {
        "concept": _row(row), "snapshots": snapshots, "fieldValues": field_values,
        "relations": [capture_relation(conn, relation_id) for relation_id in related],
        "locks": _explicit_locks(conn, "kind IN ('card','card_version') AND target_id=?", (target_id,)),
    }


def capture_chapter(conn: sqlite3.Connection, target_id: str) -> dict[str, Any]:
    row = conn.execute("SELECT * FROM chapter WHERE id=?", (target_id,)).fetchone()
    if row is None:
        raise NotFoundError("no such chapter")
    beats = [
        beat_row(item)
        for item in conn.execute(
            "SELECT * FROM beat WHERE chapter_id=? ORDER BY position,id", (target_id,)
        )
    ]
    references = [
        text_ref_row(item)
        for item in conn.execute(
            "SELECT * FROM text_ref WHERE from_chapter_id=? OR to_chapter_id=? "
            "ORDER BY node_id,position,id",
            (target_id, target_id),
        )
    ]
    return {
        "chapter": chapter_row(row),
        # 正文改了几次（`chapter.version`）也记下：拿回时照原值放回去，不落回缺省的 0——旧摘要对版本号（`index_reading`），
        # 另一个窗口停在更早那一版上写进来也靠它挡（单 31 第一步，探针 B）。旧墓碑没这一格就照旧是 0。
        "chapterVersion": int(row["version"]),
        "beats": beats,
        "textRefs": references,
        "siblingsAfter": _ids(
            conn,
            "chapter",
            "volume_id IS ? AND id != ?",
            (row["volume_id"], target_id),
        ),
        "locks": _explicit_locks(
            conn,
            "(kind='chapter' AND target_id=?) OR (kind='beat' AND target_id IN (SELECT id FROM beat WHERE chapter_id=?))",
            (target_id, target_id),
        ),
    }


def capture_beat(conn: sqlite3.Connection, target_id: str) -> dict[str, Any]:
    """那一拍、它之后那几拍的先后、它身上的锁，加上它当时盖着的那段正文（`coveredText`，单子 order-be-restore-checks 第一条，exp T3）：
    ~~只存那一行~~，作者在那一带打过字以后撤回照旧按老的偏移放回，盖着新写的一段加旧的大半段、断在半句。存原文、不存哈希：一拍的字不多，
    对不上时看得出差在哪。没有范围的那一拍没有这一格。"""
    row = conn.execute("SELECT * FROM beat WHERE id=?", (target_id,)).fetchone()
    if row is None:
        raise NotFoundError("no such beat")
    payload: dict[str, Any] = {
        "beat": beat_row(row),
        "siblingsAfter": _ids(
            conn,
            "beat",
            "chapter_id=? AND id != ?",
            (row["chapter_id"], target_id),
        ),
        "locks": _explicit_locks(conn, "kind='beat' AND target_id=?", (target_id,)),
    }
    chapter = conn.execute("SELECT text FROM chapter WHERE id=?", (row["chapter_id"],)).fetchone()
    if chapter is not None and row["range_start"] is not None and row["range_end"] is not None:
        payload["coveredText"] = utf16_slice(str(chapter["text"]), int(row["range_start"]), int(row["range_end"]))
    return payload


def capture_text_ref(conn: sqlite3.Connection, target_id: str) -> dict[str, Any]:
    """删一段对应正文（采纳「删对应正文」，作者 10-05）：那一行原样，加上同一个节点里它之后那几段的先后。"""
    row = conn.execute("SELECT * FROM text_ref WHERE id=?", (target_id,)).fetchone()
    if row is None:
        raise NotFoundError("no such text reference")
    return {
        "textRef": text_ref_row(row),
        "siblingsAfter": _ids(conn, "text_ref", "node_id=? AND id != ?", (row["node_id"], target_id)),
    }


def capture(conn: sqlite3.Connection, kind: str, target_id: str) -> dict[str, Any]:
    if kind in tombstone_more.KINDS:  # 单 31 第一步 ①：作者从界面删的另外九种
        return tombstone_more.capture(conn, kind, target_id)
    if kind == "timePointRemove":
        return capture_time(conn, target_id)
    if kind == "planNodeRemove":
        return capture_plan(conn, target_id)
    if kind == "relationRemove":
        return capture_relation(conn, target_id)
    if kind == "conceptRemove":
        return capture_concept(conn, target_id)
    if kind == "chapterRemove":
        return capture_chapter(conn, target_id)
    if kind == "beatRemove":
        return capture_beat(conn, target_id)
    if kind == "planNodeRefRemove":
        return capture_text_ref(conn, target_id)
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
    for row in refs.get("fieldValues", []):
        if conn.execute(f"SELECT 1 FROM {row['card_kind']} WHERE id=?", (row["card_id"],)).fetchone() is None:
            reasons.append("card field value card is missing")
    for row in refs["existence"]:
        current = conn.execute(f"SELECT exists_from,exists_until FROM {row['cardKind']} WHERE id=?", (row["id"],)).fetchone()
        # The deletion cleared these fields.  Any later non-empty value is a
        # modification, even when it points at a different surviving moment.
        # ~~`current is None` 也算改过~~：卡删了下面那一圈报「card is missing」，这里再报一条，屏幕上就成了「……存在时间后来改过；
        # ……卡已被删除」两句打架（单 COPYA A 段 1）。
        if current is None:
            continue
        if any(current[0 if field == "exists_from" else 1] is not None for field, _ in row["fields"]):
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
        # ~~只核章在不在~~（单子 order-be-restore-checks 第二条，exp T5）：两端的节拍还得在、还是那一章的（拆章把它挪走了，放回来什么都没盖住），
        # 对应时间、节点自己定的时间点还得在、是「点」（删掉了放回来，PATCH 同一个值回 404）。同 `validate_text_ref` / `validate_chapter`。
        for chapter_key, beat_key in (("from_chapter_id", "from_beat_id"), ("to_chapter_id", "to_beat_id")):
            if row.get(beat_key) is None or conn.execute("SELECT 1 FROM chapter WHERE id=?", (row[chapter_key],)).fetchone() is None:
                continue
            if conn.execute("SELECT 1 FROM beat WHERE id=? AND chapter_id=?", (row[beat_key], row[chapter_key])).fetchone() is None:
                reasons.append("text reference beat is missing")
        if row.get("time_point_id") is not None and not _is_point(conn, row["time_point_id"]):
            reasons.append("text reference time point is missing")
    for row in nodes:
        if row.get("time_point_id") is not None and not _is_point(conn, row["time_point_id"]):
            reasons.append("plan node time point is missing")
    return reasons


def _is_point(conn: sqlite3.Connection, time_id: str) -> bool:
    return conn.execute("SELECT 1 FROM time_node WHERE id=? AND kind='point'", (time_id,)).fetchone() is not None


def validate_relation(conn: sqlite3.Connection, payload: dict[str, Any], *, returning_concept: str | None = None) -> list[str]:
    """`returning_concept`：复原删概念卡（`conceptRemove`）时，连带的关系卡指着那张卡的那一端跟着一起放回来，不算「端点没了」。"""
    reasons: list[str] = []
    relation = payload["relation"]
    if conn.execute("SELECT 1 FROM relation WHERE id=?", (relation["id"],)).fetchone():
        reasons.append("relation still exists")
    for endpoint in (relation["a_id"], relation["b_id"]):
        if endpoint == returning_concept:
            continue
        if conn.execute("SELECT 1 FROM concept WHERE id=?", (endpoint,)).fetchone() is None:
            reasons.append("relation endpoint is missing")
    for time_id in (relation.get("exists_from"), relation.get("exists_until")):
        if time_id is not None and conn.execute("SELECT 1 FROM time_node WHERE id=?", (time_id,)).fetchone() is None:
            reasons.append("relation existence time point is missing")
    for row in payload["snapshots"]:
        if conn.execute("SELECT 1 FROM time_node WHERE id=?", (row["time_point_id"],)).fetchone() is None:
            reasons.append("snapshot time point is missing")
    for row in payload.get("fieldValues", []):
        if row["time_point_id"] and conn.execute("SELECT 1 FROM time_node WHERE id=?", (row["time_point_id"],)).fetchone() is None:
            reasons.append("field value time point is missing")
    return reasons


def validate_concept(conn: sqlite3.Connection, payload: dict[str, Any]) -> list[str]:
    reasons: list[str] = []
    concept = payload["concept"]
    if conn.execute("SELECT 1 FROM concept WHERE id=?", (concept["id"],)).fetchone():
        reasons.append("concept still exists")
    for time_id in (concept.get("exists_from"), concept.get("exists_until")):
        if time_id is not None and conn.execute("SELECT 1 FROM time_node WHERE id=?", (time_id,)).fetchone() is None:
            reasons.append("concept existence time point is missing")
    for row in payload["snapshots"]:
        if conn.execute("SELECT 1 FROM time_node WHERE id=?", (row["time_point_id"],)).fetchone() is None:
            reasons.append("snapshot time point is missing")
    for row in payload.get("fieldValues", []):
        if row["time_point_id"] and conn.execute("SELECT 1 FROM time_node WHERE id=?", (row["time_point_id"],)).fetchone() is None:
            reasons.append("field value time point is missing")
    for relation in payload["relations"]:
        reasons.extend(validate_relation(conn, relation, returning_concept=str(concept["id"])))
    return list(dict.fromkeys(reasons))


def validate_chapter(conn: sqlite3.Connection, payload: dict[str, Any]) -> list[str]:
    reasons: list[str] = []
    chapter = payload["chapter"]
    chapter_id = str(chapter["id"])
    _check_ids_absent(conn, "chapter", [chapter_id], reasons)
    _check_ids_absent(conn, "beat", [str(row["id"]) for row in payload["beats"]], reasons)
    volume_id = chapter["volumeId"]
    if volume_id is not None and conn.execute(
        "SELECT 1 FROM volume WHERE id=?", (volume_id,)
    ).fetchone() is None:
        reasons.append("chapter volume is missing")
    _check_order(
        conn,
        "chapter",
        "volume_id IS ?",
        (volume_id,),
        payload["siblingsAfter"],
        reasons,
    )
    time_point_id = chapter["timePointId"]
    if time_point_id is not None and conn.execute(
        "SELECT 1 FROM time_node WHERE id=?", (time_point_id,)
    ).fetchone() is None:
        reasons.append("chapter time point is missing")
    references = payload["textRefs"]
    _check_ids_absent(
        conn,
        "text_ref",
        [str(row["id"]) for row in references],
        reasons,
    )
    for reference in references:
        if conn.execute(
            "SELECT 1 FROM plan_node WHERE id=?", (reference["nodeId"],)
        ).fetchone() is None:
            reasons.append("text reference plan node is missing")
        if conn.execute(
            "SELECT 1 FROM text_ref WHERE node_id=? AND position=?",
            (reference["nodeId"], reference["position"]),
        ).fetchone() is not None:
            reasons.append("text reference position is occupied")
        ref_time_id = reference["timePointId"]
        if ref_time_id is not None and conn.execute(
            "SELECT 1 FROM time_node WHERE id=?", (ref_time_id,)
        ).fetchone() is None:
            reasons.append("text reference time point is missing")
        for endpoint in ("from", "to"):
            endpoint_chapter = reference[f"{endpoint}ChapterId"]
            endpoint_beat = reference[f"{endpoint}BeatId"]
            if endpoint_chapter == chapter_id:
                continue
            if conn.execute(
                "SELECT 1 FROM chapter WHERE id=?", (endpoint_chapter,)
            ).fetchone() is None:
                reasons.append("text reference chapter is missing")
                continue
            if endpoint_beat is not None and conn.execute(
                "SELECT 1 FROM beat WHERE id=? AND chapter_id=?",
                (endpoint_beat, endpoint_chapter),
            ).fetchone() is None:
                reasons.append("text reference beat is missing")
    return reasons


def validate_beat(conn: sqlite3.Connection, payload: dict[str, Any]) -> list[str]:
    reasons: list[str] = []
    beat = payload["beat"]
    _check_ids_absent(conn, "beat", [str(beat["id"])], reasons)
    chapter = conn.execute(
        "SELECT text FROM chapter WHERE id=?", (beat["chapterId"],)
    ).fetchone()
    if chapter is None:
        reasons.append("beat chapter is missing")
        return reasons
    _check_order(
        conn,
        "beat",
        "chapter_id=?",
        (beat["chapterId"],),
        payload["siblingsAfter"],
        reasons,
    )
    start = beat["rangeStart"]
    end = beat["rangeEnd"]
    if (start is None) != (end is None) or (
        start is not None
        and end is not None
        and (start < 0 or end <= start or end > utf16_len(str(chapter["text"])))
    ):
        reasons.append("beat range is outside chapter text")
    elif start is not None and end is not None:
        # 同样的偏移上还是删的时候那一段字才放回（单子 order-be-restore-checks 第一条，exp T3）：作者在那一带打过字、或者前面多了字整段往后挪，
        # 都不是原样，`modified`（同 `adopt_undo`「采纳之后那一处动过一点就是 modified」）。挪到别处的不另找（单子：拒就行）。老墓碑没存那段字，照旧。
        covered = payload.get("coveredText")
        if covered is not None and utf16_slice(str(chapter["text"]), start, end) != covered:
            reasons.append("beat text changed")
        overlap = conn.execute(
            "SELECT 1 FROM beat WHERE chapter_id=? "
            "AND range_start IS NOT NULL AND range_end IS NOT NULL "
            "AND ? < range_end AND range_start < ? LIMIT 1",
            (beat["chapterId"], start, end),
        ).fetchone()
        if overlap is not None:
            reasons.append("beat range overlaps existing beat")
    return reasons


def validate_text_ref(conn: sqlite3.Connection, payload: dict[str, Any]) -> list[str]:
    """放得回去吗：那一段还不在、节点在、两端的章在、节拍还是那一章的、对应时间在，同一个节点里其余几段的先后没动过。"""
    reasons: list[str] = []
    ref = payload["textRef"]
    _check_ids_absent(conn, "text_ref", [str(ref["id"])], reasons)
    if conn.execute("SELECT 1 FROM plan_node WHERE id=?", (ref["nodeId"],)).fetchone() is None:
        reasons.append("text reference plan node is missing")
        return reasons
    for chapter_key, beat_key in (("fromChapterId", "fromBeatId"), ("toChapterId", "toBeatId")):
        if conn.execute("SELECT 1 FROM chapter WHERE id=?", (ref[chapter_key],)).fetchone() is None:
            reasons.append("text reference chapter is missing")
        elif ref[beat_key] is not None and conn.execute(
            "SELECT 1 FROM beat WHERE id=? AND chapter_id=?", (ref[beat_key], ref[chapter_key]),
        ).fetchone() is None:
            reasons.append("text reference beat is missing")
    if ref["timePointId"] is not None and conn.execute(
        "SELECT 1 FROM time_node WHERE id=? AND kind='point'", (ref["timePointId"],),
    ).fetchone() is None:
        reasons.append("text reference time point is missing")
    _check_order(conn, "text_ref", "node_id=?", (ref["nodeId"],), payload["siblingsAfter"], reasons)
    return reasons


def validate(conn: sqlite3.Connection, kind: str, payload: dict[str, Any]) -> list[str]:
    if kind in tombstone_more.KINDS:
        return tombstone_more.validate(conn, kind, payload)
    if kind == "timePointRemove":
        return validate_time(conn, payload)
    if kind == "planNodeRemove":
        return validate_plan(conn, payload)
    if kind == "relationRemove":
        return validate_relation(conn, payload)
    if kind == "conceptRemove":
        return validate_concept(conn, payload)
    if kind == "chapterRemove":
        return validate_chapter(conn, payload)
    if kind == "beatRemove":
        return validate_beat(conn, payload)
    if kind == "planNodeRefRemove":
        return validate_text_ref(conn, payload)
    return ["unsupported tombstone kind"]


def _relation_row(row: dict[str, Any]) -> dict[str, Any]:
    """墓碑里存的关系行（`SELECT *` 原样）。迁移 11 之前存的那一份没有 `value`，那时的 `type` 是线上的字：照迁移的规矩读——
    `type` 搬进 `value`、分类空（同 `storage._migration_11`）。墓碑在协作库里，作品库升级时它不跟着迁移。"""
    if "value" in row:
        return row
    return {**row, "value": row.get("type", ""), "type": ""}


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


def _put_back_categories(conn: sqlite3.Connection, payload: dict[str, Any]) -> None:
    """删卡那一刻被 `prune` 拿掉的分类（`cards.delete_card` 记的 `categories`，单子 order-be-category-restore）照原 id、原位置放回
    （`card_categories.put_back`：同名的已经有了就认那一个、原 id 被占就同 `ensure` 加到最后）。同一类几个一起回来时按原来的先后从小到大放，
    每一个才落回自己的位置。老墓碑没有这一格，一个不放（后面照旧 `ensure_category`）。"""
    rows = sorted(payload.get("categories", []), key=lambda row: (str(row["kind"]), int(row["position"])))
    for row in rows:
        put_back_category(conn, row)


def _restore_locks(conn: sqlite3.Connection, rows: list[dict[str, Any]]) -> None:
    """墓碑里记的显式锁照原样建回（`_explicit_locks`，单子 order-be-restore-checks 第三条）：种类、id、版本键、落锁的时间都照旧。老墓碑没有
    `locks`，一把不建。东西都放回来之后才建（锁表没有外键，先后只是为了读着顺）。"""
    for row in rows:
        conn.execute(
            f"INSERT OR IGNORE INTO {LOCK_TABLE}(kind,target_id,version_key,created_at) VALUES(?,?,?,?)",
            (row["kind"], row["target_id"], row["version_key"], row["created_at"]),
        )


def restore(conn: sqlite3.Connection, kind: str, payload: dict[str, Any]) -> dict[str, Any]:
    if kind in tombstone_more.KINDS:
        return tombstone_more.restore(conn, kind, payload)
    from .cards import _load_cards
    from .storage import _load_chapters, _load_plan_nodes, _load_time_nodes

    reasons = validate(conn, kind, payload)
    if reasons:
        raise RestoreConflict(reasons)
    time_ids: set[str] = set()
    plan_ids: set[str] = set()
    relation_ids: set[str] = set()
    concept_ids: set[str] = set()
    chapter_ids: set[str] = set()
    restored_beat_ids: set[str] = set()
    restored: dict[str, Any] = {
        "timeNodes": [],
        "planNodes": [],
        "concepts": [],
        "relations": [],
        "chapters": [],
        "beats": [],
        "textRefs": [],
        "snapshots": [],
        "timeLinks": [],
        "existence": [],
        "fieldValues": [],
    }
    snapshots: list[dict[str, Any]] = []
    field_values: list[dict[str, Any]] = []
    if kind in ("timePointRemove", "planNodeRemove"):
        root = _root_node(payload)
        is_time = kind == "timePointRemove"
        table = "time_node" if is_time else "plan_node"
        where = "parent_id IS ?" if is_time else "line_id=? AND parent_id IS ?"
        args = (root["parent_id"],) if is_time else (root["line_id"], root["parent_id"])
        _park_siblings(conn, table, where, args)
        remaining = {str(row["id"]): row for row in payload["nodes"]}
        # 父节点先插：墓碑的序列化顺序不保证拓扑顺序，不能依赖 id 排序满足外键。
        while remaining:
            inserted = False
            for entity_id, row in list(remaining.items()):
                if row["parent_id"] is not None and str(row["parent_id"]) in remaining:
                    continue
                _insert_rows(conn, table, [row])
                (time_ids if is_time else plan_ids).add(entity_id)
                del remaining[entity_id]
                inserted = True
            if not inserted:
                raise RestoreConflict(["node parent cycle"])
        _restore_sibling_order(
            conn,
            table,
            where,
            args,
            root["id"],
            int(root["position"]),
            payload["siblingsAfter"],
        )
    if kind == "timePointRemove":
        refs = payload["references"]
        for key, label, table in (
            ("planNodes", "planNode", "plan_node"),
            ("textRefs", "textRef", "text_ref"),
            ("chapters", "chapter", "chapter"),
        ):
            for row in refs[key]:
                conn.execute(
                    f"UPDATE {table} SET time_point_id=? WHERE id=?",
                    (row["time_point_id"], row["id"]),
                )
                restored["timeLinks"].append(
                    {
                        "kind": label,
                        "id": row["id"],
                        "timePointId": row["time_point_id"],
                    }
                )
        snapshots = refs["snapshots"]
        field_values = refs.get("fieldValues", [])
        for row in refs["existence"]:
            sets = ",".join(f"{field}=?" for field, _ in row["fields"])
            conn.execute(
                f"UPDATE {row['cardKind']} SET {sets} WHERE id=?",
                [value for _, value in row["fields"]] + [row["id"]],
            )
            fields = {"existsFrom": None, "existsUntil": None}
            for field, value in row["fields"]:
                fields[{"exists_from": "existsFrom", "exists_until": "existsUntil"}[field]] = value
            restored["existence"].append(
                {
                    "cardKind": row["cardKind"],
                    "id": row["id"],
                    "fields": {
                        key: value for key, value in fields.items() if value is not None
                    },
                }
            )
    elif kind == "planNodeRemove":
        for row in payload["textRefs"]:
            _insert_rows(conn, "text_ref", [row])
    elif kind == "relationRemove":
        row = _relation_row(payload["relation"])
        _insert_rows(conn, "relation", [row])
        # 复原也算建卡：它的分类要是已经不在清单里（删它的时候它是最后一张、模板空，被自动拿掉了），放回去——墓碑记了那一行就照原 id、
        # 原位置（`_put_back_categories`），老墓碑没记就按名字加到最后（`ensure_category`，记了的那一个这时已经在，是空操作）。
        _put_back_categories(conn, payload)
        ensure_category(conn, "relation", str(row.get("type", "")))
        relation_ids.add(row["id"])
        snapshots = payload["snapshots"]
        field_values = payload.get("fieldValues", [])
    elif kind == "conceptRemove":
        # 先放回这张卡，再放回连带的关系卡（外键：关系卡的两端要先在）。分类同删关系卡那一支：删的那一刻被拿掉的（这张卡的、连带关系卡的）
        # 照原 id、原位置放回，老墓碑按名字加到最后。
        _put_back_categories(conn, payload)
        concept = payload["concept"]
        _insert_rows(conn, "concept", [concept])
        ensure_category(conn, "concept", str(concept.get("type", "")))
        concept_ids.add(str(concept["id"]))
        snapshots = list(payload["snapshots"])
        field_values = list(payload.get("fieldValues", []))
        for relation in payload["relations"]:
            row = _relation_row(relation["relation"])
            _insert_rows(conn, "relation", [row])
            ensure_category(conn, "relation", str(row.get("type", "")))
            relation_ids.add(row["id"])
            snapshots += relation["snapshots"]
            field_values += relation.get("fieldValues", [])
    elif kind == "chapterRemove":
        chapter = payload["chapter"]
        volume_id = chapter["volumeId"]
        where = "volume_id IS ?"
        args = (volume_id,)
        _park_siblings(conn, "chapter", where, args)
        _insert_rows(conn, "chapter", [{**chapter_row(chapter, for_storage=True), "version": int(payload.get("chapterVersion", 0))}])
        for beat in payload["beats"]:
            _insert_rows(conn, "beat", [beat_row(beat, for_storage=True)])
            restored_beat_ids.add(str(beat["id"]))
        for reference in payload["textRefs"]:
            _insert_rows(
                conn,
                "text_ref",
                [text_ref_row(reference, for_storage=True)],
            )
            restored["textRefs"].append(
                {
                    "id": reference["id"],
                    "nodeId": reference["nodeId"],
                    "position": reference["position"],
                    "from": {
                        "chapterId": reference["fromChapterId"],
                        "beatId": reference["fromBeatId"],
                    },
                    "to": {
                        "chapterId": reference["toChapterId"],
                        "beatId": reference["toBeatId"],
                    },
                    "timePointId": reference["timePointId"],
                }
            )
        _restore_sibling_order(
            conn,
            "chapter",
            where,
            args,
            str(chapter["id"]),
            int(chapter["position"]),
            payload["siblingsAfter"],
        )
        chapter_ids.add(str(chapter["id"]))
    elif kind == "beatRemove":
        beat = payload["beat"]
        chapter_id = str(beat["chapterId"])
        where = "chapter_id=?"
        args = (chapter_id,)
        _park_siblings(conn, "beat", where, args)
        _insert_rows(conn, "beat", [beat_row(beat, for_storage=True)])
        _restore_sibling_order(
            conn,
            "beat",
            where,
            args,
            str(beat["id"]),
            int(beat["position"]),
            payload["siblingsAfter"],
        )
        restored_beat_ids.add(str(beat["id"]))
    elif kind == "planNodeRefRemove":
        reference = payload["textRef"]
        where = "node_id=?"
        args = (reference["nodeId"],)
        _park_siblings(conn, "text_ref", where, args)
        _insert_rows(conn, "text_ref", [text_ref_row(reference, for_storage=True)])
        _restore_sibling_order(
            conn, "text_ref", where, args, str(reference["id"]), int(reference["position"]), payload["siblingsAfter"],
        )
        # 回包里那一段同删章撤回时那几段的形状（前端 `applyRestored` 按节点、按第几处放回去）。
        restored["textRefs"].append({
            "id": reference["id"], "nodeId": reference["nodeId"], "position": reference["position"],
            "from": {"chapterId": reference["fromChapterId"], "beatId": reference["fromBeatId"]},
            "to": {"chapterId": reference["toChapterId"], "beatId": reference["toBeatId"]},
            "timePointId": reference["timePointId"],
        })
    for row in snapshots:
        _insert_rows(conn, "card_snapshot", [row])
        restored["snapshots"].append(
            {
                "cardId": row["card_id"],
                "cardKind": row["card_kind"],
                "timePointId": row["time_point_id"],
                "text": row["text"],
            }
        )
    for row in field_values:
        # 删掉之后那一刻（卡、格）要是又被写过，以复原时放回的为准——它就是删之前的样子（同快照那一段的「复原 = 放回原样」）。
        conn.execute(
            "INSERT OR REPLACE INTO card_field_value(card_id,card_kind,field_id,time_point_id,value_json) VALUES(?,?,?,?,?)",
            (row["card_id"], row["card_kind"], row["field_id"], row["time_point_id"], row["value_json"]),
        )
        restored["fieldValues"].append(
            {
                "cardId": row["card_id"],
                "cardKind": row["card_kind"],
                "fieldId": row["field_id"],
                "timePointId": row["time_point_id"],
                "value": json.loads(row["value_json"]),
            }
        )
    locks = list(payload.get("locks", []))
    if kind == "conceptRemove":
        locks += [row for relation in payload["relations"] for row in relation.get("locks", [])]
    _restore_locks(conn, locks)
    # 与 GET /work 共用转换，并在写入的同一连接上读取，避免另开连接造成快照漂移。
    restored["timeNodes"] = [
        row for row in _load_time_nodes(conn)["timeNodes"] if row["id"] in time_ids
    ]
    restored["planNodes"] = [
        row for row in _load_plan_nodes(conn)["nodes"] if row["id"] in plan_ids
    ]
    cards = _load_cards(conn)
    restored["concepts"] = [row for row in cards["concepts"] if row["id"] in concept_ids]
    restored["relations"] = [
        row for row in cards["relations"] if row["id"] in relation_ids
    ]
    loaded_chapters = _load_chapters(conn)["chapters"]
    restored["chapters"] = [
        row for row in loaded_chapters if row["id"] in chapter_ids
    ]
    for chapter in loaded_chapters:
        for beat in chapter["beats"]:
            if beat["id"] in restored_beat_ids:
                restored["beats"].append({"chapterId": chapter["id"], **beat})
    return restored
