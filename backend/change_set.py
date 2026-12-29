"""Persistence and lifecycle operations for author-reviewed change proposals."""
from __future__ import annotations

import hashlib
import json
import re
import sqlite3
from collections.abc import Callable, Mapping, Sequence
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Literal, get_args
from uuid import uuid4

from . import cards as _cards  # noqa: F401  # register card aggregate loader
from . import field_templates
from .collab import _connect, live_sets
from .plan import PlanConstraintError, validate_plan_node_landing
from .projection import INITIAL_VALUE_KEY, field_value_at, version_at
from .rule_scopes import RuleScopeError, normalize_scope
from .storage import NotFoundError, load_work, normalize_chapter_title, open_package

ChangeStatus = Literal["pending", "adopted", "rejected", "superseded", "stale", "reverted"]
_DERIVED_FROM_ITEM_ID: ContextVar[str | None] = ContextVar(
    "derived_from_item_id", default=None,
)
# AI 在提议工具上给的 `version_of`（作者 10-28「AI工具应当能看到不同版本……取长补短」；单子 order-be-ai-sees-versions）：这一次记下的那一条
# 记成那一家的下一版，同作者点「继续抽卡」那一路（`_DERIVED_FROM_ITEM_ID` 那一格），只是一次调用一个、记之前要核是同一处（`_derived_for`）。
_VERSION_OF: ContextVar[str | None] = ContextVar("version_of", default=None)

REROLL_REJECT_NOTE = "重新抽卡后自动拒绝"
"""~~重新抽卡的新版本记进清单时，它改自的那一条被自动拒绝，`outcome_note` 写这一句（作者 2026-10-15：「点击重新抽卡后，默认拒绝旧版本」）~~。
作者 2026-10-28 改成几版并行（「新版本与旧版本是并行的，而不是替代关系」），不再自动拒。这一句留着认旧数据：旧书里那时候被自动拒掉的那几条
不迁移、照旧是已拒绝，卡上照旧读作「放弃理由：重新抽卡后自动拒绝」，看得出不是作者自己点的放弃（`agent._proposal_outcomes` 也照实告诉模型）。"""

REJECT_VERSIONS_NOTE = "舍弃全部"
"""作者在一条提议上点「舍弃全部」（作者 2026-10-28 几版并行，卡上三颗按钮「应用本版」「舍弃本版」「舍弃全部」）：同一家还待处理的那几版
一起记成已拒绝，`outcome_note` 写这一句，跟按钮同字（`reject_versions`）。"""

AUTO_REJECT_NOTE = "选了版本 {number}，自动拒绝"
"""作者采纳了同一家里的一版（第 `number` 版）：别的还待处理的那几版记成已拒绝，`outcome_note` 写这一句（作者 2026-10-28：「选择一个版本应用后，
其他几个版本确实会自动拒绝。但是拒绝后点击，仍然能看diff」；`_settle_lineage`）。撤销那一次采纳时放回待处理，认的是另一格
`rejected_by_item_id`，不认这一句——版本号是现算的，删掉中间一轮以后会往前挪。"""
AUTO_REJECT_NOTE_PATTERN = re.compile(r"选了版本 \d+，自动拒绝")


def auto_reject_note(number: int) -> str:
    return AUTO_REJECT_NOTE.format(number=number)

# 作者不能直接改提议的那几类（`update_payload` 回 422 `payload_not_editable`）：章、节拍的增删挪拆合。~~改章名~~ 10-16 起能改，只许改新章名
# 那一格（作者 10-16：「proposal 修改节拍标题或章名的情况下，它改了什么用户就也能在 diff 界面改什么」，见 `PAYLOAD_EDITABLE_ONLY`）。
STRUCTURE_PROPOSAL_KINDS: frozenset[str] = frozenset(
    {
        "chapter.move",
        "chapter.add",
        "chapter.remove",
        "chapter.split",
        "chapter.merge",
        "beat.add",
        "beat.remove",
        "beat.move",
        "beat.range",
        "beat.split",
        "beat.merge",
    }
)


# 对应正文那三类（计划节点落在书稿哪里，作者 10-05）。提议记录蛇形，同 `plan.node.*`；采纳记录驼峰，见 `APPLICATION_FIELDS`。
TEXT_REF_KINDS: frozenset[str] = frozenset({"plan.node.ref.add", "plan.node.ref.update", "plan.node.ref.remove"})
# 一段对应正文的五格：提议里的蛇形名 -> 采纳记录里的驼峰名。
TEXT_REF_CELLS: dict[str, str] = {
    "from_chapter_id": "fromChapterId", "from_beat_id": "fromBeatId",
    "to_chapter_id": "toChapterId", "to_beat_id": "toBeatId", "time_point_id": "timePointId",
}


# 「原地改设定卡的几格字段」（`card.fields`，作者 10-06）：提议 payload 里的键 -> 卡上那一格。分类叫 `cardType`（同
# 「新建设定卡」的采纳记录早就用的键）、关系线上的字叫 `value`；换分类按套模板规矩带出来的正文放进同一条提议的 `description`
# （卡的「最初那一份」正文，不是哪一刻的快照）。一条提议只改分类或只改值，正文只跟着换分类来。
# E 单（作者 10-15「建议做的全做」）加了五格：概念卡改名 `title`、两种卡的别名 `aliases`（整份，字符串数组）、关系卡两端 `aId` / `bId`
# （总一起带）、有没有方向 `directed`（真假值；起点换到另一端时连两端一起带）。作品里那几格叫同样的名字。
CARD_FIELD_KEYS: dict[str, str] = {
    "cardType": "type", "value": "value", "description": "description",
    "title": "title", "aliases": "aliases", "aId": "aId", "bId": "bId", "directed": "directed",
}
# 只有概念卡有的、只有关系卡有的那几格（`cardFields` 采纳记录、提议 payload 都照这个认）。
CARD_FIELD_KEYS_CONCEPT_ONLY: frozenset[str] = frozenset({"title"})
CARD_FIELD_KEYS_RELATION_ONLY: frozenset[str] = frozenset({"value", "aId", "bId", "directed"})


def card_field_value_ok(key: str, value: Any) -> bool:
    """`card.fields` 那一格的值形状对不对：别名是字符串数组，方向是真假值，别的都是字符串。"""
    if key == "aliases":
        return isinstance(value, list) and all(isinstance(alias, str) for alias in value)
    if key == "directed":
        return isinstance(value, bool)
    return isinstance(value, str)

# 「改计划节点的几格」（`plan.node.fields`，作者 10-07 大纲那一单）：提议 payload 里的键 -> 节点上那一格。一条只改一格（改标题一条、
# 改时间一条，不互相替代）；`timePointId` 可以是 null（清掉）。采纳记录 `planNodeFields` 的 before / after 用同一组键。
# `values`（C2 B 步，`propose_plan_node` 的 set_fields）：节点模板里的几格字段值 `{字段 id: 值}`，只改给了的那几格（空值 = 清掉那一格），
# 不是整份换掉 `fieldValues`。
PLAN_NODE_FIELD_KEYS: dict[str, str] = {"title": "title", "timePointId": "timePointId", "values": "fieldValues"}

# 「改故事线的设置」（`story_line.settings`，C2 B 步）：作用描述、节点模板（整份字段表，带 id）。一条可以只改其中一样（set_description /
# set_template 各记一条，不互相替代）。采纳记录 `storyLineSettings` 的 before / after 用同一组键。
STORY_LINE_SETTING_KEYS: frozenset[str] = frozenset({"description", "fields"})
# 改设定卡分类的设置（`card_category.settings`，作者 10-14 分类工具）：描述、正文模板、字段表三样，一条提议只改其中一样（同 story_line.settings
# 各记各的）。采纳记录 `cardCategorySettings` 的 before / after 用同一组键。
CARD_CATEGORY_SETTING_KEYS: frozenset[str] = frozenset({"description", "template", "fields"})
# 挪计划节点的落点三格（`plan.node.move` 的 payload、base 用蛇形；采纳记录 `planNodeMove` 的 before / after 用驼峰）。
PLAN_NODE_PLACE_CELLS: dict[str, str] = {"line_id": "lineId", "parent_id": "parentId", "after_id": "afterId"}


def plan_node_place(work: Mapping[str, Any], node_id: Any) -> dict[str, Any] | None:
    """节点现在在哪：`{line_id, parent_id, after_id}`（after = 同一组兄弟里排在它前面那一个，排第一个是 null）；书里没有这个节点回 None。

    兄弟先后照库里的 `ORDER BY position, id`（`plan._ordered_ids`）。挪动提议的 base、「挪完和现在一样」那一道判据都用它。
    """
    node = next((item for item in work.get("nodes", []) if item.get("id") == node_id), None)
    if node is None:
        return None
    siblings = sorted(
        (item for item in work.get("nodes", []) if item.get("lineId") == node.get("lineId") and item.get("parentId") == node.get("parentId")),
        key=lambda item: (int(item.get("position", 0)), str(item.get("id"))),
    )
    index = siblings.index(node)
    return {"line_id": node.get("lineId"), "parent_id": node.get("parentId"), "after_id": siblings[index - 1].get("id") if index > 0 else None}


def relation_add_fields(payload: Mapping[str, Any]) -> tuple[str, str]:
    """一条「新增关系」提议的（分类，线上的字）。

    10-06 之后记的总带 `value`（空也带），`type` 是分类。没有 `value` 这个键的是迁移之前记的：那时 `type` 就是线上的字——照
    迁移的规矩读（`storage._migration_11`）：字当值、分类空。前端判定层认的是同一条（「有没有 `value` 这个键」）。
    """
    if "value" in payload:
        return str(payload.get("type", "")), str(payload.get("value", ""))
    return "", str(payload.get("type", ""))


# change kind -> (work collection, target key); the application names the owner in camelCase.
OUTLINE_KINDS: dict[str, tuple[str, str]] = {
    "chapter.outline": ("chapters", "chapter_id"),
    "volume.outline": ("volumes", "volume_id"),
}
_OUTLINE_APPLICATIONS: dict[str, tuple[str, str, str]] = {
    # application kind -> (application id field, target key, work table)
    "chapterOutline": ("chapterId", "chapter_id", "chapter"),
    "volumeOutline": ("volumeId", "volume_id", "volume"),
}


class PayloadNotEditable(Exception):
    """Raised when an author tries to edit a structure proposal payload."""


class ProposalNotPending(Exception):
    """作者改提议 / 恢复 AI 原稿只对还待处理的（作者 10-15 第 4 条）：已采纳、已拒、被取代的改了也不会再用到，采纳记录对的是当时那一份。"""


_NOT_PENDING_WORDS = {
    "adopted": "已经采纳了", "rejected": "已经拒了", "superseded": "已经被同组的另一条取代了",
    "stale": "已经失效了", "reverted": "是采纳后撤回的旧记录",
}


def _not_pending(status: str, doing: str) -> ProposalNotPending:
    return ProposalNotPending(f"这条提议{_NOT_PENDING_WORDS.get(status, status)}，只有待处理的能{doing}")


class BadPayload(Exception):
    """作者改过的那一份形状不对：和 AI 那一份不是同一组键、某一格换了类型、工具那一侧不许空的文字格改空了。消息是给作者看的人话。"""




def concept_remove_base(work: Mapping[str, Any], concept_id: Any) -> dict[str, Any]:
    """「概念删除」（`card.remove`，E 单）提议那一刻的样子：这张卡叫什么、什么分类，外键会连带删掉哪几张关系卡（两端的名字、线上的字，
    卡删了以后卡面照这个写），正文里出场几处（`search.concept_mentions`）。卡不在就是 `{exists: False}`。"""
    from .search import concept_mentions

    concepts = {str(item.get("id")): item for item in work.get("concepts", [])}
    concept = concepts.get(str(concept_id))
    if concept is None:
        return {"exists": False, "id": concept_id}
    relations = [
        {
            "id": relation.get("id"), "aId": relation.get("aId"), "bId": relation.get("bId"),
            "aTitle": concepts.get(str(relation.get("aId")), {}).get("title", ""),
            "bTitle": concepts.get(str(relation.get("bId")), {}).get("title", ""),
            "value": relation.get("value", ""), "type": relation.get("type", ""),
        }
        for relation in work.get("relations", [])
        if concept_id in (relation.get("aId"), relation.get("bId"))
    ]
    return {
        "exists": True, "id": concept_id, "title": concept.get("title", ""), "type": concept.get("type", ""),
        "relations": relations, "mentions": concept_mentions(work, concept),
    }


def resolve_target(work: Mapping[str, Any], card_id: Any) -> tuple[str, dict[str, Any]]:
    matches: list[tuple[str, dict[str, Any]]] = []
    for family, key in (("concept", "concepts"), ("relation", "relations"), ("plan.node", "nodes")):
        item = next((item for item in work.get(key, []) if item.get("id") == card_id), None)
        if item is not None:
            matches.append((family, item))
    if not matches:
        raise InvalidTarget("已知的设定卡和计划节点里都查不到这个 id")
    if len(matches) > 1:
        names = {"concept": "概念卡", "relation": "关系卡", "plan.node": "计划节点"}
        raise InvalidTarget(f"这个 id 在{'、'.join(names[k] for k, _ in matches)}里都存在，不敢替你选")
    return matches[0]
STATUSES: frozenset[str] = frozenset(get_args(ChangeStatus))


def _now() -> str:
    return datetime.now(UTC).isoformat()


def _json(value: Any) -> str:
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def _status_check_sql() -> str:
    values = ",".join("'" + status.replace("'", "''") + "'" for status in sorted(STATUSES))
    return f"CHECK(status IN ({values}))"


def _create_tables(conn: sqlite3.Connection) -> None:
    check = _status_check_sql()
    conn.executescript(
        f"""
        CREATE TABLE IF NOT EXISTS change_set (
          id TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL,
          round_id TEXT NOT NULL,
          created_at TEXT NOT NULL,
          status TEXT NOT NULL {check}
        );
        CREATE TABLE IF NOT EXISTS change_item (
          id TEXT PRIMARY KEY,
          set_id TEXT NOT NULL REFERENCES change_set(id) ON DELETE CASCADE,
          position INTEGER NOT NULL,
          kind TEXT NOT NULL,
          target_json TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          rationale TEXT NOT NULL,
          base_json TEXT NOT NULL,
          variant_group TEXT NOT NULL,
          variant_index INTEGER NOT NULL,
          edited_by_author INTEGER NOT NULL DEFAULT 0 CHECK(edited_by_author IN (0,1)),
          status TEXT NOT NULL {check},
          application_json TEXT,
          adopted_at TEXT,
          reverted_at TEXT,
          outcome_note TEXT,
          derived_from_item_id TEXT,
          rejected_by_item_id TEXT,
          UNIQUE(set_id, position)
        );
        CREATE INDEX IF NOT EXISTS ix_change_set_thread ON change_set(thread_id, created_at);
        CREATE INDEX IF NOT EXISTS ix_change_item_group ON change_item(variant_group, variant_index);
        -- 作者直接改提议之前 AI 那一份（作者 10-15 第 4 条）：第一次改的时候存下，之后再改不动它；「恢复 AI 原稿」放回去、删掉这一行。
        -- 没改过的提议没有这一行。同 collab 的 round_model 那几张：只加一张表、不升版本号。**不写外键**：`_migrate_status_checks`
        -- 会把 change_item 改名再建，SQLite 改名时会把别的表指着它的外键一起改到旧名上，旧表一删，这一张就指着一张不存在的表；
        -- 删提议的那一处（`collab._delete_proposals`）自己连这一行一起删。
        CREATE TABLE IF NOT EXISTS change_item_original (
          item_id TEXT PRIMARY KEY,
          payload_json TEXT NOT NULL,
          saved_at TEXT NOT NULL
        );
        -- 采纳搬到后端（设计 docs/ai-decide/design-adopt-on-backend.md 5.1，CONTROL 11-01 定：认 revision）：给这个变更集打过的「应用变更前」
        -- 那个点，和打点那一刻作品的 revision。点打了、写没成、作者再点一次时，revision 没变就沿用这一个（`adopt._point_for`）。
        -- 同上一张：只加一张表、不升版本号、不写外键（理由同上）；老书打开时这一句把它建上。
        CREATE TABLE IF NOT EXISTS adopt_point (
          set_id TEXT PRIMARY KEY,
          version_id TEXT NOT NULL,
          revision INTEGER NOT NULL,
          created_at TEXT NOT NULL
        );
        """
    )


def _table_status_values(conn: sqlite3.Connection, table: str) -> set[str]:
    row = conn.execute(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name=?", (table,)
    ).fetchone()
    sql = row[0] if row else None
    marker = "CHECK(status IN ("
    if sql is None or marker not in sql:
        return set()
    fragment = sql.split(marker, 1)[1].split(")", 1)[0]
    return {value.strip().strip("'") for value in fragment.split(",")}


def _migrate_status_checks(conn: sqlite3.Connection) -> None:
    tables = ("change_set", "change_item")
    if all(_table_status_values(conn, table) == STATUSES for table in tables):
        return
    conn.execute("PRAGMA foreign_keys=OFF")
    conn.execute("DROP INDEX IF EXISTS ix_change_set_thread")
    conn.execute("DROP INDEX IF EXISTS ix_change_item_group")
    conn.execute("ALTER TABLE change_item RENAME TO change_item_before_status_migration")
    conn.execute("ALTER TABLE change_set RENAME TO change_set_before_status_migration")
    _create_tables(conn)
    conn.execute(
        """INSERT INTO change_set(id, thread_id, round_id, created_at, status)
           SELECT id, thread_id, round_id, created_at, status
           FROM change_set_before_status_migration"""
    )
    old_columns = {row[1] for row in conn.execute("PRAGMA table_info(change_item_before_status_migration)")}
    application = "application_json" if "application_json" in old_columns else "NULL"
    adopted_at = "adopted_at" if "adopted_at" in old_columns else "NULL"
    reverted_at = "reverted_at" if "reverted_at" in old_columns else "NULL"
    outcome_note = "outcome_note" if "outcome_note" in old_columns else "NULL"
    derived_from_item_id = (
        "derived_from_item_id" if "derived_from_item_id" in old_columns else "NULL"
    )
    rejected_by_item_id = "rejected_by_item_id" if "rejected_by_item_id" in old_columns else "NULL"
    conn.execute(
        f"""INSERT INTO change_item(
             id, set_id, position, kind, target_json, payload_json, rationale,
             base_json, variant_group, variant_index, edited_by_author, status,
             application_json, adopted_at, reverted_at, outcome_note, derived_from_item_id,
             rejected_by_item_id
           ) SELECT id, set_id, position, kind, target_json, payload_json, rationale,
                    base_json, variant_group, variant_index, edited_by_author, status,
                    {application}, {adopted_at}, {reverted_at}, {outcome_note},
                    {derived_from_item_id}, {rejected_by_item_id}
           FROM change_item_before_status_migration"""
    )
    conn.execute("DROP TABLE change_item_before_status_migration")
    conn.execute("DROP TABLE change_set_before_status_migration")
    conn.execute("PRAGMA foreign_keys=ON")


def _ensure_schema(conn: sqlite3.Connection) -> None:
    _create_tables(conn)
    _migrate_status_checks(conn)
    columns = {row[1] for row in conn.execute("PRAGMA table_info(change_item)")}
    for column, definition in (
        ("application_json", "TEXT"), ("adopted_at", "TEXT"),
        ("reverted_at", "TEXT"), ("outcome_note", "TEXT"),
        ("derived_from_item_id", "TEXT"),
        # 采纳同一家里的一版时，被它自动拒掉的那几版记着是哪一条拒的（作者 10-28）；撤销那一次采纳时照这一格放回待处理。只在库里，不进回包。
        ("rejected_by_item_id", "TEXT"),
    ):
        if column not in columns:
            conn.execute(f"ALTER TABLE change_item ADD COLUMN {column} {definition}")
    # 每一条回包都要认它是同一家的第几版（`_versions_of` → `_lineage_of` 往下找「改自它的」）：没有这一条索引，读整份清单是逐条全表扫。
    # 建在补完列之后：很早的库没有 `derived_from_item_id` 这一列，放进 `_create_tables` 会在补列之前就报错。只加索引、不升版本号。
    conn.execute("CREATE INDEX IF NOT EXISTS ix_change_item_derived ON change_item(derived_from_item_id)")


def _open(package: str | Path) -> sqlite3.Connection:
    conn = _connect(package)
    _ensure_schema(conn)
    conn.commit()
    return conn


def _camel(name: str) -> str:
    head, *rest = name.split("_")
    return head + "".join(part[:1].upper() + part[1:] for part in rest)


def _camel_keys(row: Mapping[str, Any]) -> dict[str, Any]:
    """Spell the route contract's own names at this module's exits.

    Every change-set route is ``response_model=None`` on purpose (see
    ``test_write_routes_disable_response_filtering``), so FastAPI renames
    nothing on the way out: whatever this module returns is what the browser
    reads, and ``ChangeItemView``/``ChangeSetView`` promise camelCase.
    Only the top level is camelised — ``target``/``payload``/``base`` are
    opaque objects in the contract and their inner keys stay snake_case,
    which the front end depends on (``target.chapter_id``).
    """
    return {_camel(key): value for key, value in row.items()}


def _original_column(alias: str) -> str:
    """读成视图的查询都要带的那一列：AI 原稿（`change_item_original`），没改过是 NULL。"""
    return f"(SELECT o.payload_json FROM change_item_original o WHERE o.item_id={alias}.id) AS original_payload_json"


# 读一条 / 几条提议、要交给 `_row` 的，一律从这里起（`_row` 认 `original_payload_json` 这一列，漏了直接 KeyError）。
_ITEM_SELECT = f"SELECT change_item.*, {_original_column('change_item')} FROM change_item"


def _views(conn: sqlite3.Connection, rows: Sequence[sqlite3.Row]) -> list[dict[str, Any]]:
    """读出来的那几行换成回包：每一条带上它是同一家的第几版（`_versions_of`）。出口一律走这里（或 `_view`），连接要还开着。"""
    # 普通提议没有前后版本。一次查出哪些根还有后续（包括本次没列出的轮次），只对有亲缘的走完整谱系。
    if len(rows) < 2:
        versions = _versions_of(conn, [str(row["id"]) for row in rows])
    else:
        roots = [str(row["id"]) for row in rows if row["derived_from_item_id"] is None]
        single = set(roots)
        for start in range(0, len(roots), 500):
            ids = roots[start:start + 500]
            marks = ",".join("?" for _ in ids)
            children = conn.execute(f"SELECT DISTINCT derived_from_item_id FROM change_item WHERE derived_from_item_id IN ({marks})", ids)
            single.difference_update(str(child[0]) for child in children)
        versions = _versions_of(conn, [str(row["id"]) for row in rows if row["id"] not in single])
        versions.update({item_id: (item_id, 1, 1) for item_id in single})
    return [_row(row, versions) for row in rows]


def _view(conn: sqlite3.Connection, row: sqlite3.Row) -> dict[str, Any]:
    return _views(conn, [row])[0]


def _row(row: sqlite3.Row, versions: Mapping[str, tuple[str, int, int]]) -> dict[str, Any]:
    result = dict(row)
    for key in ("target_json", "payload_json", "base_json"):
        result[key.removesuffix("_json")] = json.loads(result.pop(key))
    raw_original = result.pop("original_payload_json")
    result["original_payload"] = json.loads(raw_original) if raw_original is not None else None
    result["edited_by_author"] = bool(result["edited_by_author"])
    raw_application = result.pop("application_json")
    result["application"] = json.loads(raw_application) if raw_application else None
    result["adopted_at"] = result.pop("adopted_at")
    result["reverted_at"] = result.pop("reverted_at")
    result["outcome_note"] = result.pop("outcome_note")
    result["derived_from_item_id"] = result.pop("derived_from_item_id")
    # 被同一家哪一版的采纳自动拒掉的（撤销时认它）：只在库里用，回包里不带——卡上说的是理由那一格那一句（`auto_reject_note`）。
    result.pop("rejected_by_item_id")
    # 同一家第几版（作者 10-28「改名叫版本1、版本2」）：这一家最早那一版的 id、按记下的先后从 1 数；没有别的版本的是自己、1。
    result["version_root_id"], result["version_number"], _ = versions[str(result["id"])]
    return _camel_keys(result)


def _group(thread_id: str, kind: str, target: Mapping[str, Any]) -> str:
    """Derive a stable cross-change-set group from the thread and target.

    A changed text anchor is intentionally a different target/group; fuzzy
    matching here would violate the no-guessing rule for proposal adoption.
    """
    digest = hashlib.sha256(_json({"thread_id": thread_id, "kind": kind, "target": target}).encode()).hexdigest()
    return digest[:32]


def ensure_change_set(package: str | Path, *, thread_id: str, round_id: str) -> str:
    conn = _open(package)
    try:
        existing = conn.execute("SELECT id FROM change_set WHERE id=?", (round_id,)).fetchone()
        if existing is not None:
            return str(existing[0])
        conn.execute(
            "INSERT INTO change_set(id,thread_id,round_id,created_at,status) VALUES(?,?,?,?,?)",
            (round_id, thread_id, round_id, _now(), "pending"),
        )
        conn.commit()
        return round_id
    finally:
        conn.close()


def _ensure_change_set_in_connection(
    conn: sqlite3.Connection, *, thread_id: str, round_id: str
) -> str:
    existing = conn.execute("SELECT id FROM change_set WHERE id=?", (round_id,)).fetchone()
    if existing is not None:
        return str(existing[0])
    conn.execute(
        "INSERT INTO change_set(id,thread_id,round_id,created_at,status) VALUES(?,?,?,?,?)",
        (round_id, thread_id, round_id, _now(), "pending"),
    )
    return round_id


class InvalidDerivedFromItem(ValueError):
    """The requested parent proposal is absent from this conversation thread."""


@contextmanager
def derived_from_item(item_id: str | None):
    token = _DERIVED_FROM_ITEM_ID.set(item_id)
    try:
        yield
    finally:
        _DERIVED_FROM_ITEM_ID.reset(token)


@contextmanager
def version_of_item(item_id: str | None):
    """这一次提议工具调用给了 `version_of`：在它里面记下的那一条记成 `item_id` 那一家的下一版（`append_item` → `_derived_for` 核同一处）。"""
    token = _VERSION_OF.set(item_id)
    try:
        yield
    finally:
        _VERSION_OF.reset(token)


def requested_version_of() -> str | None:
    """这一次提议工具调用给的 `version_of`（没给是 `None`）：正文那一路记之前要按原书的段核同一处（`agent_tools.propose_text_change`）。"""
    return _VERSION_OF.get()


def joining_family() -> str | None:
    """这一次记下的那一条要进哪一家（改自哪一条）：这一次调用给了 `version_of` 就是它，不然是这一轮作者点「继续抽卡」的那一条；都没有是 `None`。
    正文那一路记之前要把段号换算到「不叠这一家」的那一份上（`agent_tools.family_free_target`，单子 order-be-version-book-coords）。两样都给了
    而不是同一家的，`_derived_for` 记的时候退回，换算对着哪一家都不要紧。"""
    return _VERSION_OF.get() or _DERIVED_FROM_ITEM_ID.get()


VERSION_OF_NOT_HERE = (
    "version_of 给的 {item_id} 不是这条对话里的提议，没记。要标成哪一条的新版本，填开场「还在待定的提议」那一段里、或提议工具回给你的那个 id；"
    "不是哪一条的新版本就不填。"
)
VERSION_OF_OTHER_FAMILY = (
    "这一轮作者是在 id 为 {derived} 的那一条上点的「继续抽卡」，新的这一条本来就会记成那一家的下一版；version_of 给的 {item_id} 是另一处的，没记。"
    "不填 version_of，或者填那一家里的一版。"
)
VERSION_OF_OTHER_KIND = (
    "version_of 指的那一条是 {parent_kind}，这一条是 {kind}：不是同一种改动，不能当它的新版本，没记。同一处的新版本要用同一个工具、同一种 action。"
)
VERSION_OF_OTHER_TARGET = (
    "version_of 指的那一条改的不是这一处，没记：同一处的新版本要改同一个东西（同一个 id、同一个位置，同那一版填的一样）。"
)
VERSION_OF_OTHER_CHAPTER = "version_of 指的那一版改的是另一章，没记：同一处的新版本要改同一章的同一处。"


def _derived_for(conn: sqlite3.Connection, thread_id: str, kind: str, target: Mapping[str, Any]) -> str | None:
    """记下的这一条改自哪一条（`derived_from_item_id`）：作者点「继续抽卡」的那一轮是那一条（`_DERIVED_FROM_ITEM_ID`）；AI 给了 `version_of`
    （`_VERSION_OF`）就是它指的那一条，记之前核过——要是这条对话里的、同一种改动（kind 一样）、同一处：正文同一章（段落重不重叠按原书的段，
    记之前 `agent_tools.propose_text_change` 已经核过），别的 target 一字不差。这一轮作者点了「继续抽卡」又给了 `version_of`：以作者点的为准，
    `version_of` 是同一家的一版就照记（改自作者点的那一条），是别的一家就退回。对不上抛 `InvalidTarget`，各个 propose 工具照普通的工具错误回给模型。"""
    derived, wanted = _DERIVED_FROM_ITEM_ID.get(), _VERSION_OF.get()
    if wanted is None:
        return derived
    row = conn.execute(
        "SELECT i.kind, i.target_json, s.thread_id FROM change_item i JOIN change_set s ON s.id=i.set_id WHERE i.id=?", (wanted,),
    ).fetchone()
    if row is None or row[2] != thread_id:
        raise InvalidTarget(VERSION_OF_NOT_HERE.format(item_id=wanted))
    if derived is not None and wanted not in _lineage_of(conn, derived):
        raise InvalidTarget(VERSION_OF_OTHER_FAMILY.format(derived=derived, item_id=wanted))
    if row[0] != kind:
        raise InvalidTarget(VERSION_OF_OTHER_KIND.format(parent_kind=row[0], kind=kind))
    parent_target = json.loads(row[1])
    if kind.startswith("text."):
        if parent_target.get("chapter_id") != target.get("chapter_id"):
            raise InvalidTarget(VERSION_OF_OTHER_CHAPTER)
    elif parent_target != json.loads(_json(target)):
        raise InvalidTarget(VERSION_OF_OTHER_TARGET)
    return derived if derived is not None else wanted


def family_items(package: str | Path, thread_id: str, item_id: str) -> list[dict[str, Any]] | None:
    """`item_id` 那一家（`_lineage_of`，同采纳时自动拒绝、`_versions_of` 数第几版的那一片）每一版，**什么状态都算**（已拒绝、已采纳的也在），
    按第几版排（`read_proposal_versions`）。`item_id` 不是这条对话里的：`None`。"""
    conn = _open(package)
    try:
        row = conn.execute(
            "SELECT s.thread_id FROM change_item i JOIN change_set s ON s.id=i.set_id WHERE i.id=?", (item_id,),
        ).fetchone()
        if row is None or row[0] != thread_id:
            return None
        family = tuple(_lineage_of(conn, item_id))
        # 已删除的轮次里那几版不给 AI 看（单 35，`collab.live_sets`）；第几版照旧按整家数（`_versions_of`），号不跟着变。
        rows = conn.execute(
            f"{_ITEM_SELECT} WHERE id IN ({','.join('?' for _ in family)}) "
            f"AND set_id IN (SELECT s.id FROM change_set s WHERE {live_sets('s')})", family,
        ).fetchall()
        if item_id not in {str(row["id"]) for row in rows}:
            return None
        return sorted(_views(conn, rows), key=lambda view: int(view["versionNumber"]))
    finally:
        conn.close()


def first_pending_after(package: str | Path, thread_id: str, item_id: str) -> str | None:
    """这条对话里记在 `item_id` 后面、还待处理的第一条（先后、待处理的口径同 `list_pending_thread_items`），没有是 `None`。已经定下来的一版
    记下那一刻 AI 看到的样子，就是叠着「排在这一条前面」的那几条（`agent_tools._merged_work_and_origins` 的 `until_item_id`）。"""
    conn = _open(package)
    try:
        rows = conn.execute(
            "SELECT i.id, s.status='pending' AND i.status='pending' FROM change_item i JOIN change_set s ON s.id=i.set_id "
            f"WHERE s.thread_id=? AND {live_sets('s')} ORDER BY s.created_at, s.rowid, i.position",
            (thread_id,),
        ).fetchall()
    finally:
        conn.close()
    ids = [str(row[0]) for row in rows]
    if item_id not in ids:
        return None
    return next((str(row[0]) for row in rows[ids.index(item_id) + 1:] if row[1]), None)


def validate_derived_from_item(
    package: str | Path, thread_id: str, item_id: str | None,
) -> str | None:
    if item_id is None:
        return None
    conn = _open(package)
    try:
        row = conn.execute(
            "SELECT s.thread_id FROM change_item i JOIN change_set s ON s.id=i.set_id "
            "WHERE i.id=?",
            (item_id,),
        ).fetchone()
    finally:
        conn.close()
    if row is None or row[0] != thread_id:
        raise InvalidDerivedFromItem(
            "derivedFromItemId must name an item in this thread"
        )
    return item_id


def append_item(
    package: str | Path, *, thread_id: str, round_id: str, kind: str,
    target: Mapping[str, Any], payload: Mapping[str, Any], rationale: str,
    base: Mapping[str, Any], lock_target: Mapping[str, Any] | None = None, lock_unmapped: bool = False,
) -> dict[str, Any]:
    # 锁定（作者 10-21）：AI 的每一条提议都从这里记进清单，记之前查一遍它动到的东西锁没锁（`locks.PROPOSAL_TOUCHES`）；锁着就抛
    # `LockedTarget`（一种 `InvalidTarget`），各个 propose 工具照普通的工具错误回给模型。作者从界面改不走这里，不查锁。
    # `lock_target` / `lock_unmapped`：说段号的正文提议，段号是叠完那一份的，量锁用换算回原书的那一份（`agent_tools.book_lock_target`）。
    from .locks import check_proposal

    check_proposal(package, kind, target if lock_target is None else lock_target, payload, unmapped=lock_unmapped)
    conn = _open(package)
    try:
        # 一次模型回复里的多个 propose_* 会被并发执行（同步工具进线程池）。建清单、读两个 MAX、插入之间
        # 要是有别的写入者插进来，两条会拿到同一个 position，第二条撞 UNIQUE(set_id, position)，整轮中断
        # （作者 09-27）。BEGIN IMMEDIATE 一开头就拿写锁，别的线程在这里排队（sqlite3 默认忙等 5 秒）。
        conn.execute("BEGIN IMMEDIATE")
        set_id = _ensure_change_set_in_connection(conn, thread_id=thread_id, round_id=round_id)
        from .agent_tools import PARAGRAPH_TEXTS
        # 段号类的原文那一格（作者 11-03 定 D-1）不算进组：同一处的几个候选照旧按段号、`head` 认，记的时候作者改没改过那几段不另分一组。
        group_target = {key: value for key, value in target.items() if key != PARAGRAPH_TEXTS} if kind.startswith("text.") else target
        if kind == "writing.rule.add":
            group_target = {"text": " ".join(str(payload.get("text", "")).split())}
        elif kind == "material.add":
            group_target = {"title": " ".join(str(payload.get("title", "")).split())}
        elif kind == "chapter.add":
            group_target = {"volumeId": target.get("volumeId"), "title": " ".join(str(payload.get("title", "")).split())}
        elif kind == "beat.add":
            group_target = {"chapterId": target.get("chapterId"), "title": " ".join(str(payload.get("title", "")).split())}
        elif kind in {"story_line.add", "volume.add"}:
            # Two new lines (volumes) proposed after the same one are not alternatives;
            # two with the same name are.
            group_target = {"title": " ".join(str(payload.get("title", "")).split())}
        elif kind == "plan.node.add":
            # 同一落点（线、上级、前一个）**且**同一标题才是互相替代的候选（C1 1.2 口径第 3 条）。~~只看落点~~：一轮里往一条空线上
            # 挂 A、B、C 时它们的落点常常一样（都排在最前、或都排在同一个后面），采纳一个其余全作废。
            group_target = {**target, "title": " ".join(str(payload.get("title", "")).split())}
        elif kind in {"time.point.add", "time.folder.add"}:
            # 新时间点同上（单子 fe-tp-chain 口径第 3 条）：同一落点（上级、前一个）**且**同一标题才是候选。~~只看落点~~：一轮里排一串
            # 新时间点时，排在同一个后面的两个不同的新时间点会被当成互相替代，采纳一个另一个作废。新分组（H 单）同一个口径。
            group_target = {**target, "title": " ".join(str(payload.get("title", "")).split())}
        elif kind in {"beat.fields", "writing.rule.edit"}:
            # 改节拍的一格（H 单）：同一个节拍同一格的几个候选互相替代；同一个节拍一条改标题、一条改颜色不是（同 `plan.node.fields`）。
            # 改守则（F 单）同一个口径：同一条守则改正文的几个候选互相替代，改正文和停用 / 启用不是。
            after = payload.get("after")
            owner = "beatId" if kind == "beat.fields" else "ruleId"
            group_target = {owner: target.get(owner), "fields": sorted(after) if isinstance(after, Mapping) else []}
        elif kind in {"chapter.rename", "chapter.move", "chapter.remove", "chapter.split", "beat.move", "beat.range", "beat.remove", "beat.split"}:
            group_target = {"beatId": target.get("beatId")} if kind.startswith("beat.") else {"chapterId": target.get("chapterId")}
        elif kind == "chapter.merge":
            group_target = {"chapterIds": target.get("chapterIds")}
        elif kind == "beat.merge":
            group_target = {"beatIds": target.get("beatIds")}
        elif kind == "material.edit":
            group_target = {"materialId": target.get("materialId"), "fields": target.get("fields", ())}
        elif kind == "card.fields":
            # 改分类的几个候选互相替代，改值的几个互相替代；同一张关系卡上一条改分类、一条改值不是互相替代（同 `material.edit`）。
            # 改方向（E 单）的几个候选互相替代，不管哪一条顺带对调了两端：都是在定「这条关系怎么指」。
            fields = ["directed"] if "directed" in payload else sorted(key for key in payload if key != "description")
            group_target = {"id": target.get("id"), "fields": fields}
        elif kind == "plan.node.fields":
            # 改标题的几个候选互相替代，改时间的几个互相替代；同一个节点上一条改标题、一条改时间不是互相替代（同 `card.fields`）。
            # 改字段值（C2 B 步）：同一个节点、改的同一组格子的几个候选互相替代（同 `card.field_values` 按「改的哪几格」分）。
            group_target = {"id": target.get("id"), "fields": sorted(payload)}
            if isinstance(payload.get("values"), Mapping):
                group_target["values"] = sorted(payload["values"])
        elif kind == "story_line.settings":
            # 改作用描述的几个候选互相替代，改节点模板的几个互相替代；同一条线上一条改描述、一条改模板不是互相替代。
            group_target = {"id": target.get("id"), "fields": sorted(payload)}
        elif kind == "card_category.add":
            # 同一类卡里同名的新分类才是互相替代的候选（同 story_line.add 按名字）；排在同一个后面的两个不同名的新分类不是。
            group_target = {"card_kind": target.get("card_kind"), "name": " ".join(str(payload.get("name", "")).split())}
        elif kind == "card_category.settings":
            # 同 story_line.settings：改描述、改正文模板、改字段表各自一组。
            group_target = {"id": target.get("id"), "fields": sorted(payload)}
        elif kind == "card.field_values":
            # 同一张卡、同一刻、改的同一组格子的几个候选互相替代；改的格子不一样、或从不同的时刻起改，不是互相替代（C2 spec）。
            values = payload.get("values")
            group_target = {"id": target.get("id"), "at": payload.get("at"), "fields": sorted(values) if isinstance(values, Mapping) else []}
        elif kind == "plan.node.ref.add":
            # 一个节点可以有好几段对应正文：给同一个节点加两段**不同**的不是互相替代，起止一样的两段才是。
            group_target = {"node_id": target.get("node_id"), **{key: payload.get(key) for key in TEXT_REF_CELLS if key != "time_point_id"}}
        # 笔记、笔记文件夹那八类（G 单，10-15）不另写：target 就是 `{noteId}` / `{folderId}`，组按「这一类 + 这一条」分——同一条笔记的
        # 改正文一组、挪一组、删一组，同一个文件夹的改名 / 挪 / 删各一组（同 material.edit 那几行的意思）；新建的 id 是现铸的，各自一组。
        # 挪 / 删参考资料、解散分组（H 单）也不另写：target 是 `{materialId}` / `{folderId}`，同一份资料的挪一组、删一组，同一个分组的解散一组。
        # 删守则、改书名（F 单）也不另写：删守则的 target 是 `{ruleId}`，同一条守则的删一组；改书名的 target 是 `{}`，全书一组（两个书名提议
        # 就是两个候选）。
        derived = _derived_for(conn, thread_id, kind, target)
        group = _group(thread_id, kind, group_target)
        index = int(conn.execute(
            "SELECT COALESCE(MAX(variant_index),0)+1 FROM change_item WHERE variant_group=?", (group,)
        ).fetchone()[0])
        position = int(conn.execute(
            "SELECT COALESCE(MAX(position),-1)+1 FROM change_item WHERE set_id=?", (set_id,)
        ).fetchone()[0])
        item_id = str(uuid4())
        conn.execute(
            "INSERT INTO change_item(id,set_id,position,kind,target_json,payload_json,rationale,base_json,variant_group,variant_index,edited_by_author,status,application_json,derived_from_item_id) "
            "VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (item_id, set_id, position, kind, _json(target), _json(payload), rationale,
             _json(base), group, index, 0, "pending", None, derived),
        )
        # ~~重新抽卡的新版本一记进清单，它改自的那一条就记成已拒绝（作者 2026-10-15：「点击重新抽卡后，默认拒绝旧版本」；`REROLL_REJECT_NOTE`，
        # 在记下的这一刻、同一个事务，只认还待处理的）~~：作者 2026-10-28 推翻了——「新版本与旧版本是并行的，而不是替代关系，改名叫版本1、
        # 版本2」，要在一处里左右切着看几版。所以同一家几版都留在待处理（第几版见 `_versions_of`）：作者采纳一版，同一家别的待处理的才
        # 自动拒绝（`update_status` → `_settle_lineage`），或者「舍弃全部」一起拒（`reject_versions`）。旧书里那时候被自动拒掉的不迁移。
        conn.commit()
        row = conn.execute(f"{_ITEM_SELECT} WHERE id=?", (item_id,)).fetchone()
        assert row is not None
        return _view(conn, row)
    finally:
        conn.close()


def list_change_sets(
    package: str | Path, thread_id: str | None = None, *, include_deleted: bool = False, include_items: bool = False,
) -> list[dict[str, Any]]:
    """这条对话（不带是全书）的清单。单 35：缺省只列活着的（`collab.live_sets`：已删除的轮次、已删除的整条提的不列——协作栏、页边、历史红点
    都读这一条）；`include_deleted`（「协作对话管理」）全列。每一组都带 `deleted`（这一组所在那一轮 / 那一条已删除；缺省那一份全是 false）：
    ~~只有带 `include_deleted` 才有这一格~~——声明了的格子每一行都要有（`test_response_shapes`）。"""
    conn = _open(package)
    try:
        clauses: list[str] = []
        args: tuple[str, ...] = ()
        if thread_id is not None:
            clauses.append("thread_id=?")
            args = (thread_id,)
        live = live_sets("change_set")
        if not include_deleted:
            clauses.append(live)
        where = f" WHERE {' AND '.join(clauses)}" if clauses else ""
        query = f"SELECT *, NOT ({live}) AS deleted FROM change_set" + where
        if include_items:
            # 组、条目、批号读同一个快照，生成中途也不会串到下一次读取。
            conn.execute("BEGIN")
        rows = conn.execute(query + " ORDER BY created_at, rowid", args).fetchall()
        # This exit does not pass through `_row`; it needs its own camelising.
        views = [_camel_keys(dict(row)) for row in rows]
        for view in views:
            view["deleted"] = bool(view["deleted"])
            view["items"] = [] if include_items else None
        if include_items and views:
            from .adopt import batch_memberships

            rows = conn.execute(
                f"{_ITEM_SELECT} WHERE set_id IN (SELECT id FROM change_set{where}) ORDER BY set_id, position", args,
            ).fetchall()
            items = _views(conn, rows)
            batches = batch_memberships(conn, [item["id"] for item in items if item["status"] == "adopted"])
            by_set = {view["id"]: view["items"] for view in views}
            for item in items:
                item["batchId"], item["batchSize"] = batches.get(item["id"], (None, 0))
                by_set[item["setId"]].append(item)
        return views
    finally:
        conn.close()


def list_thread_items(
    package: str | Path, thread_id: str, *, limit: int = 20, status: ChangeStatus | None = None,
) -> list[dict[str, Any]]:
    """Return the thread's newest items, restored to creation order.

    ``status`` keeps only the items in that status (the newest ``limit`` of them); ``None`` keeps all.
    """
    conn = _open(package)
    try:
        where, args = ("s.thread_id=?", (thread_id,)) if status is None else ("s.thread_id=? AND i.status=?", (thread_id, status))
        where += f" AND {live_sets('s')}"  # 已删除的轮次里的不给 AI 看（单 35）：提议结局、待处理那一段都读这里
        rows = conn.execute(
            f"SELECT i.*, {_original_column('i')} FROM change_item i JOIN change_set s ON s.id=i.set_id "
            f"WHERE {where} ORDER BY s.created_at DESC, s.rowid DESC, i.position DESC LIMIT ?",
            (*args, limit),
        ).fetchall()
        return _views(conn, list(reversed(rows)))
    finally:
        conn.close()


def count_thread_items(package: str | Path, thread_id: str, status: ChangeStatus) -> int:
    """How many of the thread's items are in ``status`` (to say how many a capped ``list_thread_items`` left out)."""
    conn = _open(package)
    try:
        row = conn.execute(
            f"SELECT COUNT(*) FROM change_item i JOIN change_set s ON s.id=i.set_id WHERE s.thread_id=? AND i.status=? AND {live_sets('s')}",
            (thread_id, status),
        ).fetchone()
        return int(row[0])
    finally:
        conn.close()


def list_items_of_kinds(package: str | Path, kinds: Sequence[str]) -> list[dict[str, Any]]:
    """Every item of these kinds in every thread and status, in creation order, each with its `threadId`."""
    conn = _open(package)
    try:
        rows = conn.execute(
            f"SELECT i.*, s.thread_id, {_original_column('i')} FROM change_item i JOIN change_set s ON s.id=i.set_id "
            f"WHERE i.kind IN ({','.join('?' for _ in kinds)}) AND {live_sets('s')} ORDER BY s.created_at, s.rowid, i.position",
            tuple(kinds),
        ).fetchall()
        return _views(conn, rows)
    finally:
        conn.close()


def list_pending_thread_items(package: str | Path, thread_id: str) -> list[dict[str, Any]]:
    """Return pending proposals in creation order for the merged read view."""
    conn = _open(package)
    try:
        rows = conn.execute(
            f"SELECT i.*, {_original_column('i')} FROM change_item i JOIN change_set s ON s.id=i.set_id "
            f"WHERE s.thread_id=? AND s.status='pending' AND i.status='pending' AND {live_sets('s')} "
            "ORDER BY s.created_at, s.rowid, i.position",
            (thread_id,),
        ).fetchall()
        return _views(conn, rows)
    finally:
        conn.close()


def list_pending_items_elsewhere(package: str | Path, thread_id: str) -> list[dict[str, Any]]:
    """别的对话里还待处理的提议（显示中的轮次里的，口径同 `list_pending_thread_items`），按创建先后，每条多带一格 `threadId`。

    `read_chapter` 的 `pending_elsewhere` 用（单子 WRAPUP 第 4 条「同一章点两次」）：同一条对话里待定的提议开场那一段列着、读工具叠着；
    换了一条对话再收尾同一章，那几条两样都看不见，模型会照原样再提一遍。"""
    conn = _open(package)
    try:
        rows = conn.execute(
            f"SELECT i.*, s.thread_id AS owner_thread, {_original_column('i')} FROM change_item i JOIN change_set s ON s.id=i.set_id "
            f"WHERE s.thread_id<>? AND s.status='pending' AND i.status='pending' AND {live_sets('s')} "
            "ORDER BY s.created_at, s.rowid, i.position",
            (thread_id,),
        ).fetchall()
        owners = [str(row["owner_thread"]) for row in rows]
        return [{**view, "threadId": owner} for view, owner in zip(_views(conn, rows), owners, strict=True)]
    finally:
        conn.close()


def list_items(
    package: str | Path,
    set_id: str | None = None,
    status: ChangeStatus | None = None,
    *,
    include_deleted: bool = False,
) -> list[dict[str, Any]]:
    """一组（不带是全书）的条目。单 35：缺省只读活着的那几组（`collab.live_sets`：页边卡、「待处理 N 条」、历史红点、全书提议清单、AI 读待处理
    的那几处都走这里）；`include_deleted`（「协作对话管理」）全读。"""
    conn = _open(package)
    try:
        query = _ITEM_SELECT
        clauses: list[str] = []
        args: list[str] = []
        if set_id is not None:
            clauses.append("set_id=?")
            args.append(set_id)
        if status is not None:
            clauses.append("status=?")
            args.append(status)
        if not include_deleted:
            clauses.append(f"set_id IN (SELECT s.id FROM change_set s WHERE {live_sets('s')})")
        if clauses:
            query += " WHERE " + " AND ".join(clauses)
        rows = conn.execute(query + " ORDER BY set_id, position", tuple(args)).fetchall()
        return _views(conn, rows)
    finally:
        conn.close()


def get_item(package: str | Path, item_id: str) -> dict[str, Any] | None:
    conn = _open(package)
    try:
        row = conn.execute(f"{_ITEM_SELECT} WHERE id=?", (item_id,)).fetchone()
        return _view(conn, row) if row is not None else None
    finally:
        conn.close()


def get_item_in_thread(package: str | Path, item_id: str) -> tuple[dict[str, Any], str] | None:
    """这一条，连同它属于哪条对话（`change_set.thread_id`）。找不到是 `None`。`agent.decide_proposals` 核「是不是这条对话里的」用。"""
    conn = _open(package)
    try:
        row = conn.execute(f"{_ITEM_SELECT} WHERE id=?", (item_id,)).fetchone()
        if row is None:
            return None
        owner = conn.execute("SELECT thread_id FROM change_set WHERE id=?", (row["set_id"],)).fetchone()
        return (_view(conn, row), str(owner[0])) if owner is not None else None
    finally:
        conn.close()


def get_items(package: str | Path, item_ids: list[str]) -> list[dict[str, Any]]:
    """按给的先后读这几条；查不到的那几个 id 不在回的里面（不报错）。"""
    if not item_ids:
        return []
    conn = _open(package)
    try:
        marks = ",".join("?" for _ in item_ids)
        rows = conn.execute(f"{_ITEM_SELECT} WHERE id IN ({marks})", tuple(item_ids)).fetchall()
        found = {str(view["id"]): view for view in _views(conn, rows)}
    finally:
        conn.close()
    return [found[item_id] for item_id in item_ids if item_id in found]


class ChangeApplicationError(ValueError):
    """The reversible application record does not match the closed contract."""


# 带墓碑的那几类删除：采纳记录是 {kind, targetId, tombstoneId}，撤回走 `POST /change-items/{id}/restore-removed`
# 照墓碑原样放回（`tombstone.py`）。删对应正文 2026-10-05 加进来：那一段要按原 id 放回原位，而建行的路由只收 ULID，
# 样例包、导入来的那几段 id 不是 ULID，照记录重新 POST 放不回去。
TOMBSTONE_APPLICATION_KINDS: frozenset[str] = frozenset(
    {"timePointRemove", "planNodeRemove", "relationRemove", "conceptRemove", "chapterRemove", "beatRemove", "planNodeRefRemove"}
)

# 第 5 批那八类删除（单子 order-adopt-b5，CONTROL 11-27 定 ①：同第 1 批改走墓碑）：后端采纳记 `{kind, targetId, tombstoneId}`（记录的类名照旧），撤回放回墓碑
# （`adopt_rest5`）。~~照记录重建~~那一种（`APPLICATION_FIELDS` 里那一份）照旧收、照旧撤（老记录，后端照它用建行的函数建回来）。记录类 → 墓碑的种类：删卷带墓碑
# 记成 `volumeDissolve`（`manuscript.delete_volume`），别的同名。`targetId` 对着提议 target 里的哪一格。
REMOVAL_TOMBSTONE_KINDS: dict[str, str] = {
    "writingRuleRemove": "writingRuleRemove", "materialRemove": "materialRemove", "noteRemove": "noteRemove",
    "noteFolderRemove": "noteFolderRemove", "storyLineRemove": "storyLineRemove", "cardCategoryRemove": "cardCategoryRemove",
    "volumeRemove": "volumeDissolve", "timeFolderDissolve": "timeFolderDissolve",
}
REMOVAL_TOMBSTONE_TARGET_KEYS: dict[str, str] = {
    "writingRuleRemove": "ruleId", "materialRemove": "materialId", "noteRemove": "noteId", "noteFolderRemove": "folderId",
    "storyLineRemove": "id", "cardCategoryRemove": "id", "volumeRemove": "volumeId", "timeFolderDissolve": "folderId",
}
REMOVAL_TOMBSTONE_FIELDS = frozenset({"kind", "targetId", "tombstoneId"})


def is_removal_tombstone_record(application: Any) -> bool:
    """第 5 批那八类删除的墓碑形状（`{kind, targetId, tombstoneId}`）；照记录重建的老形状不是。"""
    return isinstance(application, dict) and application.get("kind") in REMOVAL_TOMBSTONE_KINDS and set(application) == REMOVAL_TOMBSTONE_FIELDS


_APPLICATION_KINDS = {
    "chapter", "node", "card", "timePointEdit", "cardExistence", "timePointAdd",
    "planNodeAdd", "relationAdd", "timePointMove", "planNodeMove",
    "timePointRemove", "planNodeRemove", "relationRemove", "conceptRemove", "chapterRemove", "beatRemove", "writingRuleAdd", "materialEdit", "materialAdd", "cardAdd", "chapterRename", "chapterMove", "chapterAdd", "chapterSplit", "chapterMerge", "beatAdd", "beatMove", "beatRange", "beatSplit", "beatMerge",
    "chapterOutline", "volumeOutline", "cardFields", "cardFieldValues",
    "storyLineAdd", "storyLineRename", "storyLineMove", "storyLineRemove", "storyLineSettings",
    "cardCategoryAdd", "cardCategoryRename", "cardCategoryMove", "cardCategoryRemove", "cardCategorySettings",
    "volumeAdd", "volumeRename", "volumeMove", "volumeRemove",
    "planNodeRefAdd", "planNodeRefUpdate", "planNodeRefRemove",
    "planNodeFields",
    "noteAdd", "noteEdit", "noteMove", "noteRemove", "noteFolderAdd", "noteFolderRename", "noteFolderMove", "noteFolderRemove",
    "materialMove", "materialRemove", "beatFields", "timeFolderAdd", "timeFolderDissolve",
    "writingRuleEdit", "writingRuleRemove", "workTitle",
}

# 写作守则改字 / 停用启用 / 删、改书名那三类（F 单，作者 10-15）：采纳记录 kind -> 提议 kind。前端照作者界面那几条路写（`PATCH /writing-rules/{id}`、
# `DELETE /writing-rules/{id}`、`PATCH /work`），再交这一份；撤回 = 前端照记录写回去（`PATCH /writing-rules/{id}` 写回 before、`POST /writing-rules`
# 照原 id / 正文 / 启用 / 两个时刻 / sourceChangeItemId 建回来、`PATCH /work` 写回 before），再 `POST /change-items/{id}/revert`。
RULE_TITLE_APPLICATION_KINDS: dict[str, str] = {
    "writingRuleEdit": "writing.rule.edit", "writingRuleRemove": "writing.rule.remove", "workTitle": "work.title",
}
# 改守则的一格（`writing.rule.edit`）：作者界面 `WritingRulePatch` 能改的那三格（适用范围 `scope` 第 14 版起）。一条只改一格，采纳记录
# before / after 恰好是同一格。
WRITING_RULE_FIELD_KEYS: frozenset[str] = frozenset({"text", "enabled", "scope"})

# 参考资料挪 / 删、节拍改一格、时间轴新建 / 解散分组那五类（H 单，作者 10-15）：采纳记录 kind -> 提议 kind。前端照作者界面那几条路写
# （`PUT /materials/order`、`DELETE /materials/{id}`、`PATCH /beats/{id}`、`POST /time-nodes`、`POST /time-nodes/{id}/dissolve`），再交这一份；
# 撤回 = 前端照记录写回去（`PUT /materials/order`、`POST /materials`、`PATCH /beats/{id}`、`DELETE /time-nodes/{id}`、
# `POST /time-nodes/{id}/regroup`），再 `POST /change-items/{id}/revert`。
MATERIAL_BEAT_TIME_APPLICATION_KINDS: dict[str, str] = {
    "materialMove": "material.move", "materialRemove": "material.remove", "beatFields": "beat.fields",
    "timeFolderAdd": "time.folder.add", "timeFolderDissolve": "time.folder.dissolve",
}

# 改节拍的一格（`beat.fields`，H 单）：作者界面 `BeatPatch` 能改的那三格。一条只改一格，采纳记录 before / after 恰好是同一格。
BEAT_FIELD_KEYS: frozenset[str] = frozenset({"title", "color", "tailFollowing"})
# 改参考资料的几格（`material.edit`）：H 单起多一格标题。
MATERIAL_EDIT_KEYS: frozenset[str] = frozenset({"title", "body", "useWhen"})

# 笔记、笔记文件夹那八类（G 单，作者 10-15）：采纳记录 kind -> 提议 kind。前端照作者界面那几条路写（`POST /notes`、`PATCH /notes/{id}`、
# `PUT /notes/{id}/location`、`DELETE /notes/{id}`，文件夹同样四条），再交这一份；撤回 = 前端照记录写回去、再 `POST /change-items/{id}/revert`。
NOTE_APPLICATION_KINDS: dict[str, str] = {
    "noteAdd": "note.add", "noteEdit": "note.edit", "noteMove": "note.move", "noteRemove": "note.remove",
    "noteFolderAdd": "note.folder.add", "noteFolderRename": "note.folder.rename",
    "noteFolderMove": "note.folder.move", "noteFolderRemove": "note.folder.remove",
}

APPLICATION_FIELDS: dict[str, frozenset[str]] = {
    "chapter": frozenset({"kind", "chapterId", "before", "after", "contextBefore", "contextAfter"}),
    "node": frozenset({"kind", "nodeId", "before", "after"}),
    "card": frozenset({"kind", "cardKind", "cardId", "at", "hadOwnVersion", "before", "after"}),
    "timePointEdit": frozenset({"kind", "timeNodeId", "before", "after"}),
    "cardExistence": frozenset({"kind", "cardKind", "cardId", "before", "after"}),
    "timePointAdd": frozenset({"kind", "timeNodeId", "parentId", "afterId", "title", "description"}),
    "planNodeAdd": frozenset({"kind", "planNodeId", "lineId", "parentId", "afterId", "title", "body"}),
    "relationAdd": frozenset({"kind", "relationId", "aId", "bId", "type", "value", "directed", "description"}),
    "timePointMove": frozenset({"kind", "timeNodeId", "before", "after"}),
    # 挪计划节点（作者 10-07 起可以跨层、跨线）：before / after 是落点三格 `{lineId, parentId, afterId}`。迁移之前记的老形状（顶层
    # 一格 `parentId`、before / after 是兄弟次序）见 `LEGACY_APPLICATION_FIELDS`，照旧认得、照旧能撤。
    "planNodeMove": frozenset({"kind", "planNodeId", "before", "after"}),
    "timePointRemove": frozenset({"kind", "targetId", "tombstoneId"}),
    "planNodeRemove": frozenset({"kind", "targetId", "tombstoneId"}),
    "relationRemove": frozenset({"kind", "targetId", "tombstoneId"}),
    # 删概念卡（E 单）：墓碑里连带删掉的关系卡也在，撤回整套放回。
    "conceptRemove": frozenset({"kind", "targetId", "tombstoneId"}),
    "chapterRemove": frozenset({"kind", "targetId", "tombstoneId"}),
    "beatRemove": frozenset({"kind", "targetId", "tombstoneId"}),
    # 加守则：`scope` 是建出来那一条的适用范围（`rule_scopes`，空 = 全部），要和提议的一样。
    "writingRuleAdd": frozenset({"kind", "ruleId", "text", "scope"}),
    "materialEdit": frozenset({"kind", "materialId", "before", "after"}),
    "materialAdd": frozenset({"kind", "materialId", "title", "body", "useWhen", "afterId"}),
    "cardAdd": frozenset({"kind", "cardKind", "cardId", "cardType", "title", "description", "existsFrom", "existsUntil", "afterId"}),
    # 改设定卡的几格（`card.fields`）：`before` / `after` 是同一组键（`cardType` / `value` / `description` 里的几个），撤回 = 写回前。
    "cardFields": frozenset({"kind", "cardKind", "cardId", "before", "after"}),
    # 改设定卡的字段值（`card.field_values`，C2）：`at` 是从哪一刻起（null = 最初那一份）；`before` / `after` / `hadOwnValues` 是同一组
    # 字段 id。`hadOwnValues[f]` 记那一刻原来有没有自己的一行：撤回时那一格那一刻还是 `after` 才动——有就写回 `before`，没有就撤掉那一行
    # （回到接着用前面的值），同描述快照的 `hadOwnVersion`。
    "cardFieldValues": frozenset({"kind", "cardKind", "cardId", "at", "hadOwnValues", "before", "after"}),
    "chapterRename": frozenset({"kind", "chapterId", "before", "after"}),
    "chapterMove": frozenset({"kind", "chapterId", "before", "after"}),
    "chapterAdd": frozenset({"kind", "chapterId", "volumeId", "afterId", "title", "text", "outline"}),
    "beatAdd": frozenset({"kind", "beatId", "chapterId", "afterId", "title", "rangeStart", "rangeEnd", "color", "tailFollowing"}),
    "beatMove": frozenset({"kind", "beatId", "chapterId", "before", "after"}),
    "beatRange": frozenset({"kind", "beatId", "before", "after"}),
    "chapterSplit": frozenset({"kind", "chapterId", "newChapterId", "offset", "newTitle", "before", "after"}),
    "chapterMerge": frozenset({"kind", "chapterIds", "keepChapterId", "before", "after"}),
    "beatSplit": frozenset({"kind", "beatId", "newBeatId", "offset", "newTitle", "before", "after"}),
    "beatMerge": frozenset({"kind", "beatIds", "keepBeatId", "before", "after"}),
    "chapterOutline": frozenset({"kind", "chapterId", "before", "after"}),
    "volumeOutline": frozenset({"kind", "volumeId", "before", "after"}),
    "storyLineAdd": frozenset({"kind", "lineId", "afterId", "title", "color"}),
    "storyLineRename": frozenset({"kind", "lineId", "before", "after"}),
    "storyLineMove": frozenset({"kind", "lineId", "before", "after"}),
    # 删一条线（只对空线开放）：撤回照原样建回来，连作用描述、节点模板（C2 B 步）一起；迁移之前的老形状见 `LEGACY_APPLICATION_FIELDS`。
    "storyLineRemove": frozenset({"kind", "lineId", "title", "color", "position", "description", "fields"}),
    # 改故事线的设置（`story_line.settings`，C2 B 步）：before / after 是同一组键（`description` / `fields` 里的几个），撤回 = 写回前。
    # `droppedValues` 是换模板时清掉的节点上的值 `{节点 id: {字段 id: 原来的值}}`（删掉的字段、删掉的选项那几格），撤回时那几格还空着
    # 就写回去——改模板不悄悄丢值；没清掉什么是 `{}`。
    "storyLineSettings": frozenset({"kind", "lineId", "before", "after", "droppedValues"}),
    # 设定卡的分类（作者 10-14 分类工具）。新建：照提议铸的 id 建、排到 afterId 后面（撤回 = 删掉它）；改名：before / after 是 `{name}`
    # （后端同一事务把这一类里用旧名的卡一起改名，撤回改回去也一样）；挪：同 storyLineMove 的 `{siblings}`；删（只对没卡在用的分类开放）：
    # 撤回照原 id、原样、原位建回来。
    "cardCategoryAdd": frozenset({"kind", "categoryId", "cardKind", "afterId", "name"}),
    "cardCategoryRename": frozenset({"kind", "categoryId", "before", "after"}),
    "cardCategoryMove": frozenset({"kind", "categoryId", "before", "after"}),
    "cardCategoryRemove": frozenset({"kind", "categoryId", "cardKind", "name", "description", "template", "fields", "position"}),
    # 改分类的设置：before / after 是同一组键（`description` / `template` / `fields` 里的一个），撤回 = 写回前。`droppedValues` 是改字段表时
    # 清掉的卡上的值，一行一项 `{cardKind, cardId, fieldId, timePointId, value}`（`timePointId` 为 null 是最初那一份；删掉的选项记那一行原来的
    # 整份值），撤回时照时间点写回去——改字段不悄悄丢值；没清掉什么是 `[]`。
    "cardCategorySettings": frozenset({"kind", "categoryId", "before", "after", "droppedValues"}),
    "volumeAdd": frozenset({"kind", "volumeId", "afterId", "title", "outline"}),
    "volumeRename": frozenset({"kind", "volumeId", "before", "after"}),
    "volumeMove": frozenset({"kind", "volumeId", "before", "after"}),
    "volumeRemove": frozenset({"kind", "volumeId", "title", "outline", "position"}),
    # 对应正文：加的那一段（撤回 = 删掉它）、改的前后（撤回 = 写回前）、删的那一段的墓碑（撤回 = 照原 id 放回原位）。
    "planNodeRefAdd": frozenset({"kind", "nodeId", "refId", *TEXT_REF_CELLS.values()}),
    "planNodeRefUpdate": frozenset({"kind", "nodeId", "refId", "before", "after"}),
    "planNodeRefRemove": frozenset({"kind", "targetId", "tombstoneId"}),
    # 改计划节点的几格（`plan.node.fields`）：before / after 是同一组键（`title` / `timePointId` 里的几个），撤回 = 写回前。
    "planNodeFields": frozenset({"kind", "planNodeId", "before", "after"}),
    # 笔记（G 单）：新建的那一条（撤回 = 删掉它）；改正文的前后（撤回 = PATCH 回前）；挪的前后在哪个文件夹（null = 最外层，撤回 = 挪回前）；
    # 删掉的那一整张（撤回 = 照原 id、正文、文件夹、**建的时间、最后改的时间**建回来，`NoteCreate` 收这两格，列表里回到原来的位置）。
    "noteAdd": frozenset({"kind", "noteId", "folderId", "body"}),
    # `updatedAt`：按下采纳那一刻这条笔记的最后修改时间。撤回改正文连它一起写回去——笔记按最后修改时间排，不写回它就跑到最前面，不是原样。
    "noteEdit": frozenset({"kind", "noteId", "before", "after", "updatedAt"}),
    "noteMove": frozenset({"kind", "noteId", "before", "after"}),
    "noteRemove": frozenset({"kind", "noteId", "body", "folderId", "createdAt", "updatedAt"}),
    # 笔记文件夹：`folderId` 是文件夹自己；删的只对空文件夹开放，撤回照同 id、同名字、同上级建回来。
    "noteFolderAdd": frozenset({"kind", "folderId", "title", "parentId"}),
    "noteFolderRename": frozenset({"kind", "folderId", "before", "after"}),
    "noteFolderMove": frozenset({"kind", "folderId", "before", "after"}),
    "noteFolderRemove": frozenset({"kind", "folderId", "title", "parentId"}),
    # 参考资料（H 单）：挪的前后两份全书的先后（撤回 = 照 before 排回去，`PUT /materials/order`，同 `volumeMove`）；删掉的那一份四格和它排第几
    # （撤回 = `POST /materials` 照原 id、标题、正文、使用提示、位置建回来，同 `volumeRemove`）。
    "materialMove": frozenset({"kind", "materialId", "before", "after"}),
    "materialRemove": frozenset({"kind", "materialId", "title", "body", "useWhen", "position"}),
    # 改节拍的一格（H 单）：before / after 恰好同一格（`BEAT_FIELD_KEYS` 之一），撤回 = `PATCH /beats/{id}` 写回 before。
    "beatFields": frozenset({"kind", "beatId", "before", "after"}),
    # 时间轴分组（H 单）：新建的那一个（撤回 = 还空着、名字没改过才 `DELETE /time-nodes/{id}`，不带墓碑）；解散之前的那一个——名字、说明、
    # 在哪一层第几个、里面按先后的孩子（撤回 = `POST /time-nodes/{id}/regroup` 一个事务照原样放回，`timeline.regroup_folder`）。
    "timeFolderAdd": frozenset({"kind", "folderId", "parentId", "afterId", "title", "description"}),
    "timeFolderDissolve": frozenset({"kind", "folderId", "title", "description", "parentId", "position", "childIds"}),
    # 写作守则（F 单）：改一格（before / after 恰好同一格，`WRITING_RULE_FIELD_KEYS` 之一；`updatedAt` 是采纳之前那条守则的最后修改时间，
    # 撤回 = `PATCH /writing-rules/{id}` 写回 before 连同 updatedAt，同 `noteEdit`）；删掉的那一条整条（撤回 = `POST /writing-rules` 照这几格
    # 一样不少地建回来）。
    "writingRuleEdit": frozenset({"kind", "ruleId", "before", "after", "updatedAt"}),
    "writingRuleRemove": frozenset({"kind", "ruleId", "text", "enabled", "createdAt", "updatedAt", "sourceChangeItemId", "scope"}),
    # 改书名（F 单）：前后两个书名（撤回 = 书名现在还是 after 才 `PATCH /work` 写回 before）。
    "workTitle": frozenset({"kind", "before", "after"}),
}

# 换过形状的那几类，迁移之前的形状：采纳时照旧收（还没换代的前端照它记），已经记下的照旧能撤（撤回是前端读记录自己判的）。
# 前端靠 `before` 里有没有 `lineId` 分辨（合同 `contracts/change-applications.json` 的 `legacyFields`）。
LEGACY_APPLICATION_FIELDS: dict[str, frozenset[str]] = {
    "planNodeMove": frozenset({"kind", "planNodeId", "parentId", "before", "after"}),
    # C2 B 步之前：线上还没有作用描述、节点模板。
    "storyLineRemove": frozenset({"kind", "lineId", "title", "color", "position"}),
    # 守则有「适用范围」之前（第 14 版，作者 10-21 使用意见第 8 条）：加的、删的那一条都没有 `scope`，当「全部」。
    "writingRuleAdd": frozenset({"kind", "ruleId", "text"}),
    "writingRuleRemove": frozenset({"kind", "ruleId", "text", "enabled", "createdAt", "updatedAt", "sourceChangeItemId"}),
}


# 可带可不带的那几格：带了照形状核，不带照旧（老记录）；别的多余键照旧 `bad_application`。合同 `contracts/change-applications.json` 的
# `optionalFields`。
# - `timePointMove.swapped`（单 10 T6 之后，CONTROL 11-05）：挪时间点时作者确认过、当场对调了登场 / 退场的那几张卡，`[{kind, id}]`（同
#   `contracts/structure-ops.json` 的 `timeMove.application`）。撤回那一次挪时前端照它带 `confirmInverted`，挪回去再对调一次、区间回到原样。
TIME_MOVE_SWAPPED = "swapped"
SWAPPED_CARD_FIELDS = frozenset({"kind", "id"})
OPTIONAL_APPLICATION_FIELDS: dict[str, frozenset[str]] = {
    "timePointMove": frozenset({TIME_MOVE_SWAPPED}),
}


def _swapped_cards(value: Any) -> bool:
    """`timePointMove.swapped`：数组，每一张恰好 `{kind, id}`，kind 是 concept / relation，id 非空，同一张不重复。空数组是这一次没对调。"""
    if not isinstance(value, list):
        return False
    seen: set[tuple[str, str]] = set()
    for card in value:
        if not (isinstance(card, dict) and set(card) == SWAPPED_CARD_FIELDS and card["kind"] in ("concept", "relation")
                and isinstance(card["id"], str) and card["id"]):
            return False
        seen.add((card["kind"], card["id"]))
    return len(seen) == len(value)


def _is_str(value: Any) -> bool:
    return isinstance(value, str)


def _is_optional_str(value: Any) -> bool:
    return value is None or _is_str(value)


def _exact_keys(value: Any, keys: set[str]) -> bool:
    return isinstance(value, dict) and set(value) == keys


def _patch(value: Any, allowed: set[str]) -> bool:
    return (
        isinstance(value, dict)
        and set(value) <= allowed
        and all(_is_optional_str(item) for item in value.values())
    )


def _volume_siblings(value: Any, chapter_id: str) -> bool:
    return _exact_keys(value, {"volumeId", "siblings"}) and _is_optional_str(value["volumeId"]) and isinstance(value["siblings"], list) and len(value["siblings"]) == len(set(value["siblings"])) and all(_is_str(x) for x in value["siblings"]) and chapter_id in value["siblings"]

def _beat_siblings(value: Any, beat_id: str) -> bool:
    # 节拍挪动要求完整且无重复的次序；不收紧协作类共用的 _siblings。
    return (
        _exact_keys(value, {"siblings"})
        and isinstance(value["siblings"], list)
        and all(_is_str(item) for item in value["siblings"])
        and len(value["siblings"]) == len(set(value["siblings"]))
        and beat_id in value["siblings"]
    )


def _siblings(value: Any, *, parent: bool) -> bool:
    keys = {"siblings", "parentId"} if parent else {"siblings"}
    return (
        _exact_keys(value, keys)
        and isinstance(value["siblings"], list)
        and all(_is_str(item) for item in value["siblings"])
        and (not parent or _is_optional_str(value["parentId"]))
    )


def _is_field_value(value: Any) -> bool:
    """一格字段值的形状（C2）：字符串（任意值）、null 或选项 id（单选）、选项 id 的数组（多选）。"""
    return value is None or isinstance(value, str) or (isinstance(value, list) and all(isinstance(item, str) for item in value))


def _is_template(value: Any) -> bool:
    """一份字段表（带 id，C2）：合 `field_templates.normalize_template` 的规矩。"""
    try:
        field_templates.normalize_template(value)
    except field_templates.FieldTemplateError:
        return False
    return True


def _is_int(value: Any) -> bool:
    return isinstance(value, int) and not isinstance(value, bool)


def _valid_range(start: Any, end: Any) -> bool:
    return (
        (start is None and end is None)
        or (_is_int(start) and _is_int(end) and 0 <= start < end)
    )


def _chapter_row(value: Any) -> bool:
    return (
        _exact_keys(value, {"id", "volumeId", "position", "title", "text", "outline", "timePointId"})
        and _is_str(value["id"])
        and _is_optional_str(value["volumeId"])
        and _is_int(value["position"]) and value["position"] >= 0
        and all(_is_str(value[field]) for field in ("title", "text", "outline"))
        and _is_optional_str(value["timePointId"])
    )


def _beat_row(value: Any) -> bool:
    return (
        _exact_keys(value, {"id", "chapterId", "position", "title", "rangeStart", "rangeEnd", "color", "tailFollowing"})
        and _is_str(value["id"]) and _is_str(value["chapterId"])
        and _is_int(value["position"])
        and _is_str(value["title"]) and _valid_range(value["rangeStart"], value["rangeEnd"])
        and _is_str(value["color"]) and isinstance(value["tailFollowing"], bool)
    )


def _text_ref_row(value: Any) -> bool:
    return (
        _exact_keys(value, {"id", "nodeId", "position", "fromChapterId", "fromBeatId", "toChapterId", "toBeatId", "timePointId"})
        and _is_str(value["id"]) and _is_str(value["nodeId"]) and _is_int(value["position"])
        and _is_str(value["fromChapterId"]) and _is_optional_str(value["fromBeatId"])
        and _is_str(value["toChapterId"]) and _is_optional_str(value["toBeatId"])
        and _is_optional_str(value["timePointId"])
    )


def _chapter_structure(value: Any) -> bool:
    if not _exact_keys(value, {"volumeId", "siblings", "chapters", "beats", "textRefs"}) or not _is_optional_str(value["volumeId"]):
        return False
    siblings, chapters, beats, text_refs = (value[key] for key in ("siblings", "chapters", "beats", "textRefs"))
    if not isinstance(siblings, list) or not all(_is_str(item) for item in siblings) or len(siblings) != len(set(siblings)):
        return False
    if not isinstance(chapters, list) or not all(_chapter_row(item) for item in chapters):
        return False
    chapter_ids = {item["id"] for item in chapters}
    if any(item["id"] not in siblings or item["volumeId"] != value["volumeId"] for item in chapters):
        return False
    if not isinstance(beats, list) or not all(_beat_row(item) for item in beats):
        return False
    if any(item["chapterId"] not in chapter_ids for item in beats):
        return False
    return isinstance(text_refs, list) and all(_text_ref_row(item) for item in text_refs)


def _beat_structure(value: Any) -> bool:
    if not _exact_keys(value, {"chapterId", "beats", "textRefs"}) or not _is_str(value["chapterId"]):
        return False
    beats, text_refs = value["beats"], value["textRefs"]
    if not isinstance(beats, list) or not all(_beat_row(item) for item in beats):
        return False
    if any(item["chapterId"] != value["chapterId"] for item in beats):
        return False
    return isinstance(text_refs, list) and all(_text_ref_row(item) for item in text_refs)


def _text_ref_cells(value: Mapping[str, Any]) -> bool:
    """一段对应正文那五格：两端的章是字符串，两端的节拍、对应时间是字符串或 null。"""
    return (
        _is_str(value["fromChapterId"]) and _is_str(value["toChapterId"])
        and all(_is_optional_str(value[key]) for key in ("fromBeatId", "toBeatId", "timePointId"))
    )


def _plan_node_place_cells(value: Any, node_id: str) -> bool:
    """`planNodeMove` 新形状的一侧：`{lineId, parentId, afterId}`，线是字符串，上级、前一个兄弟是字符串或 null，且都不是它自己。"""
    return (
        _exact_keys(value, set(PLAN_NODE_PLACE_CELLS.values()))
        and _is_str(value["lineId"]) and _is_optional_str(value["parentId"]) and _is_optional_str(value["afterId"])
        and node_id not in (value["parentId"], value["afterId"])
    )


def _note_application_shape(application: Mapping[str, Any]) -> bool:
    """笔记那八类的形状（键集合已经核过、`noteId` / `body` / `title` / 两个时间已经核过是字符串）。

    `folderId` 两种意思：笔记那几类是「笔记在哪个文件夹」（null = 最外层）；文件夹那几类是文件夹自己，一定是字符串。
    """
    kind = application["kind"]
    if kind == "noteAdd":
        return _is_optional_str(application["folderId"])
    if kind == "noteEdit":
        return all(
            _exact_keys(application[side], {"body"}) and _is_str(application[side]["body"]) for side in ("before", "after")
        ) and bool(application["updatedAt"])
    if kind == "noteMove":
        return all(
            _exact_keys(application[side], {"folderId"}) and _is_optional_str(application[side]["folderId"])
            for side in ("before", "after")
        )
    if kind == "noteRemove":
        # 两个时间要放回去：空的放不回原来的位置。
        return _is_optional_str(application["folderId"]) and bool(application["createdAt"]) and bool(application["updatedAt"])
    if not _is_str(application["folderId"]):
        return False
    if kind == "noteFolderAdd":
        return bool(application["title"].strip())
    if kind == "noteFolderRename":
        return all(
            _exact_keys(application[side], {"title"}) and _is_str(application[side]["title"]) for side in ("before", "after")
        ) and bool(application["after"]["title"].strip())
    if kind == "noteFolderMove":
        return all(
            _exact_keys(application[side], {"parentId"}) and _is_optional_str(application[side]["parentId"])
            for side in ("before", "after")
        ) and application["after"]["parentId"] != application["folderId"]
    return True  # noteFolderRemove：title 是字符串、parentId 是字符串或 null，上面那两道通用的已经核过。


def _beat_field_cells(value: Any) -> bool:
    """`beatFields` 的一侧：恰好一格，标题是字符串、颜色是 #RRGGBB、接着写是真假。"""
    if not isinstance(value, dict) or len(value) != 1 or not set(value) <= BEAT_FIELD_KEYS:
        return False
    if "title" in value:
        return _is_str(value["title"])
    if "color" in value:
        return _is_str(value["color"]) and re.fullmatch(r"#[0-9a-fA-F]{6}", value["color"]) is not None
    return isinstance(value["tailFollowing"], bool)


def _material_beat_time_application_shape(application: Mapping[str, Any]) -> bool:
    """H 单那五类的形状（键集合已经核过；`materialId` / `beatId` / `title` / `body` / `useWhen` / `description` 已经核过是字符串，
    `parentId` / `afterId` 已经核过是字符串或 null）。"""
    kind = application["kind"]
    if kind == "materialMove":
        owner = application["materialId"]
        return _beat_siblings(application["before"], owner) and _beat_siblings(application["after"], owner) and (
            set(application["before"]["siblings"]) == set(application["after"]["siblings"])
        )
    if kind == "materialRemove":
        return _is_int(application["position"]) and application["position"] >= 0
    if kind == "beatFields":
        before, after = application["before"], application["after"]
        return (
            _beat_field_cells(before) and _beat_field_cells(after) and set(before) == set(after)
            and ("title" not in after or bool(after["title"].strip()))
        )
    folder_id = application["folderId"]
    if not _is_str(folder_id) or not folder_id:
        return False
    if kind == "timeFolderAdd":
        return bool(application["title"].strip()) and folder_id not in (application["parentId"], application["afterId"])
    # timeFolderDissolve：位置是那一层里第几个；孩子按先后、不重复、至少一个（只解散非空分组），都不是它自己、也不是它的上级。
    children = application["childIds"]
    return (
        _is_int(application["position"]) and application["position"] >= 0
        and isinstance(children, list) and bool(children) and all(_is_str(child) and child for child in children)
        and len(children) == len(set(children))
        and folder_id not in children and application["parentId"] not in children and folder_id != application["parentId"]
    )


def _rule_scope_cell(value: Any) -> bool:
    """适用范围那一格：四档的键、不重复、按 `RULE_SCOPES` 的先后（库里存的样子，`rule_scopes.normalize_scope`）；空 = 全部。"""
    if not isinstance(value, list):
        return False
    try:
        return normalize_scope(value) == value
    except RuleScopeError:
        return False


def _rule_field_cells(value: Any) -> bool:
    """`writingRuleEdit` 的一侧：恰好一格，正文是不空白的字（库里存不进空的）、启用是真假、适用范围是库里存的那种样子。"""
    if not isinstance(value, dict) or len(value) != 1 or not set(value) <= WRITING_RULE_FIELD_KEYS:
        return False
    if "text" in value:
        return _is_str(value["text"]) and bool(value["text"].strip())
    if "scope" in value:
        return _rule_scope_cell(value["scope"])
    return isinstance(value["enabled"], bool)


def _is_iso_time(value: Any) -> bool:
    """建守则那条路收的时间（`writing_rules._given_time`）：放不回去的时间记下来也没用，撤回时那一笔先就 422。"""
    if not _is_str(value) or not value:
        return False
    try:
        datetime.fromisoformat(value)
    except ValueError:
        return False
    return True


def _rule_title_application_shape(application: Mapping[str, Any]) -> bool:
    """F 单那三类的形状（键集合已经核过；`ruleId` / `text` / 两个时间已经核过是字符串）。"""
    kind = application["kind"]
    if kind == "writingRuleEdit":
        before, after = application["before"], application["after"]
        # `updatedAt` 撤回时要照它写回去：写不回去的时间（`writing_rules._given_time` 拒的）记下来也没用。
        return (
            bool(application["ruleId"]) and _rule_field_cells(before) and _rule_field_cells(after) and set(before) == set(after)
            and _is_iso_time(application["updatedAt"])
        )
    if kind == "writingRuleRemove":
        # 删掉的那一条要一样不少地放回：正文不空白、启用是真假、两个时间放得回去、来自哪一条提议是字符串或 null。
        return (
            bool(application["ruleId"]) and bool(application["text"].strip()) and isinstance(application["enabled"], bool)
            and _is_iso_time(application["createdAt"]) and _is_iso_time(application["updatedAt"])
            and _is_optional_str(application["sourceChangeItemId"])
            and ("scope" not in application or _rule_scope_cell(application["scope"]))
        )
    # workTitle：前后两个书名都是字，改成的不空白。
    return _is_str(application["before"]) and _is_str(application["after"]) and bool(application["after"].strip())


def _validate_application(application: Any) -> dict[str, Any]:
    """Validate the persisted undo record as the closed §4.4.2 union.

    This stays explicit instead of accepting a loose JSON object because the
    frontend later treats every stored field as authority for a reverse write.
    Accepting an extra or wrongly typed field here would turn a transport typo
    into an apparently valid adopted item that can never be safely reverted.
    """
    if not isinstance(application, dict) or not isinstance(application.get("kind"), str):
        raise ChangeApplicationError("bad_application")
    kind = application["kind"]
    if kind not in _APPLICATION_KINDS:
        raise ChangeApplicationError("bad_application")
    if is_removal_tombstone_record(application):
        # 第 5 批那八类删除的墓碑形状（同第 1 批那七类）：两格都是不空的字（墓碑本身在 `update_status` 里核）。
        if not (_is_str(application["targetId"]) and application["targetId"] and _is_str(application["tombstoneId"]) and application["tombstoneId"]):
            raise ChangeApplicationError("bad_application")
        return application
    # 可选的那几格（`OPTIONAL_APPLICATION_FIELDS`）先拿掉，剩下的照旧恰好是新形状或老形状。
    keys = set(application) - OPTIONAL_APPLICATION_FIELDS.get(kind, frozenset())
    legacy = keys == LEGACY_APPLICATION_FIELDS.get(kind)
    if keys != APPLICATION_FIELDS[kind] and not legacy:
        raise ChangeApplicationError("bad_application")

    # 照这一条实际的键集合（新形状或老形状）挑字符串格：老形状少几格（`storyLineRemove` 没有作用描述、模板），按新形状挑会去读不存在的键。
    # `folderId`（笔记那几类，G 单）可以是 null（最外层），在 `_note_application_shape` 里分两种意思核。
    # `childIds`（解散分组，H 单）是一串 id，在 `_material_beat_time_application_shape` 里核；那几类的 `folderId` 也在那里核是字符串。
    # `enabled`（真假）、`sourceChangeItemId`（字符串或 null）：删守则那一类（F 单），在 `_rule_title_application_shape` 里核。
    string_fields = set(application) - {
        "kind", "at", "parentId", "afterId", "before", "after", "directed",
        "hadOwnVersion", "cardKind", "rangeStart", "rangeEnd", "tailFollowing", "offset",
        "chapterIds", "beatIds", "volumeId", "existsFrom", "existsUntil", "position",
        "fromBeatId", "toBeatId", "timePointId", "hadOwnValues", "fields", "droppedValues", "folderId", "childIds",
        "enabled", "sourceChangeItemId", "scope", TIME_MOVE_SWAPPED,
    }
    if any(not _is_str(application[field]) for field in string_fields):
        raise ChangeApplicationError("bad_application")
    if kind == "writingRuleAdd":
        if not application["text"].strip() or ("scope" in application and not _rule_scope_cell(application["scope"])):
            raise ChangeApplicationError("bad_application")
    elif kind == "materialAdd":
        if not application["title"].strip():
            raise ChangeApplicationError("bad_application")
    elif kind == "cardAdd":
        # 分类可空（作者 10-06 第 4 条：空串 = 未分类）；只有空白不算分类（前端判定层同一条）。
        card_type = application["cardType"]
        if application["cardKind"] != "concept" or (card_type and not card_type.strip()) or not application["title"].strip():
            raise ChangeApplicationError("bad_application")
        if not all(_is_str(application[field]) for field in ("description",)):
            raise ChangeApplicationError("bad_application")
    elif kind == "materialEdit":
        # ~~两侧各自 ⊆ {body, useWhen}~~：H 单起多一格标题；两侧是**同一组键**、至少一格（撤回就是把这几格原样写回去，多记一格等于撤回时
        # 顺手改了一格没人动过的东西），改成的标题不能是空的（同 `materialAdd`）。
        before, after = application["before"], application["after"]
        valid = (
            _is_str(application["materialId"])
            and isinstance(before, dict) and isinstance(after, dict)
            and bool(after) and set(before) == set(after) and set(after) <= MATERIAL_EDIT_KEYS
            and all(isinstance(value, str) for side in (before, after) for value in side.values())
            and ("title" not in after or bool(after["title"].strip()))
        )
        if not valid:
            raise ChangeApplicationError("bad_application")
    if any(
        not _is_optional_str(application[field])
        for field in ("at", "parentId", "afterId")
        if field in application
    ):
        raise ChangeApplicationError("bad_application")

    valid = True
    if kind in {"chapter", "node", "chapterOutline", "volumeOutline"}:
        valid = _is_str(application["before"]) and _is_str(application["after"])
    elif kind == "card":
        valid = (
            application["cardKind"] in {"concept", "relation"}
            and isinstance(application["hadOwnVersion"], bool)
            and _is_optional_str(application["before"])
            and _is_str(application["after"])
        )
    elif kind == "timePointEdit":
        valid = _patch(application["before"], {"title", "description"}) and all(isinstance(v, str) for v in application["before"].values()) and _patch(
            application["after"], {"title", "description"}
        ) and all(isinstance(v, str) for v in application["after"].values())
    elif kind == "cardExistence":
        valid = (
            application["cardKind"] in {"concept", "relation"}
            and _patch(application["before"], {"existsFrom", "existsUntil"})
            and _patch(application["after"], {"existsFrom", "existsUntil"})
        )
    elif kind == "cardAdd":
        valid = (
            application["cardKind"] == "concept"
            and _is_optional_str(application["existsFrom"])
            and _is_optional_str(application["existsUntil"])
            and _is_optional_str(application["afterId"])
        )
    elif kind == "relationAdd":
        valid = isinstance(application["directed"], bool)
    elif kind == "cardFields":
        before, after = application["before"], application["after"]
        valid = (
            application["cardKind"] in {"concept", "relation"}
            and isinstance(before, dict) and isinstance(after, dict)
            and bool(before) and set(before) == set(after) and set(before) <= set(CARD_FIELD_KEYS)
            # 只有关系卡有的那几格概念卡上不许有，反过来也一样（E 单起不只 `value`）；两端总一起带。
            and not set(before) & (CARD_FIELD_KEYS_RELATION_ONLY if application["cardKind"] == "concept" else CARD_FIELD_KEYS_CONCEPT_ONLY)
            and ("aId" in before) == ("bId" in before)
            and all(card_field_value_ok(key, value) for side in (before, after) for key, value in side.items())
        )
    elif kind == "cardFieldValues":
        before, after, had_own = application["before"], application["after"], application["hadOwnValues"]
        valid = (
            application["cardKind"] in {"concept", "relation"}
            and _is_optional_str(application["at"])
            and isinstance(before, dict) and isinstance(after, dict) and isinstance(had_own, dict)
            and bool(after) and set(before) == set(after) == set(had_own)
            and all(isinstance(value, bool) for value in had_own.values())
            and all(_is_field_value(value) for side in (before, after) for value in side.values())
        )
    elif kind == "timePointMove":
        valid = _siblings(application["before"], parent=True) and _siblings(
            application["after"], parent=True
        ) and (TIME_MOVE_SWAPPED not in application or _swapped_cards(application[TIME_MOVE_SWAPPED]))
    elif kind == "planNodeMove" and legacy:
        valid = _siblings(application["before"], parent=False) and _siblings(
            application["after"], parent=False
        )
    elif kind == "planNodeMove":
        valid = all(_plan_node_place_cells(application[side], application["planNodeId"]) for side in ("before", "after"))
    elif kind == "planNodeFields":
        before, after = application["before"], application["after"]
        valid = (
            isinstance(before, dict) and isinstance(after, dict)
            and bool(before) and set(before) == set(after) and set(before) <= set(PLAN_NODE_FIELD_KEYS)
            and all(_is_str(side["title"]) for side in (before, after) if "title" in side)
            and ("title" not in after or bool(after["title"].strip()))
            and all(_is_optional_str(side["timePointId"]) for side in (before, after) if "timePointId" in side)
            # 字段值（C2 B 步）：两侧是同一组字段 id，值是字段值的形状。
            and all(
                isinstance(side["values"], dict) and bool(side["values"])
                and all(_is_field_value(value) for value in side["values"].values())
                for side in (before, after) if "values" in side
            )
            and ("values" not in after or set(before["values"]) == set(after["values"]))
        )
    elif kind == "storyLineSettings":
        before, after, dropped = application["before"], application["after"], application["droppedValues"]
        valid = (
            _is_str(application["lineId"])
            and isinstance(before, dict) and isinstance(after, dict)
            and bool(before) and set(before) == set(after) and set(before) <= STORY_LINE_SETTING_KEYS
            and all(_is_str(side["description"]) for side in (before, after) if "description" in side)
            and all(_is_template(side["fields"]) for side in (before, after) if "fields" in side)
            and isinstance(dropped, dict)
            and all(
                _is_str(node_id) and isinstance(cells, dict) and bool(cells)
                and all(_is_str(field_id) and _is_field_value(value) for field_id, value in cells.items())
                for node_id, cells in dropped.items()
            )
            # 只有换模板才会清掉值。
            and ("fields" in after or not dropped)
        )
    elif kind == "cardCategoryAdd":
        valid = (
            application["cardKind"] in {"concept", "relation"} and _is_optional_str(application["afterId"])
            and bool(application["name"].strip())
        )
    elif kind == "cardCategoryRename":
        valid = all(
            _exact_keys(application[side], {"name"}) and _is_str(application[side]["name"]) for side in ("before", "after")
        ) and bool(application["after"]["name"].strip())
    elif kind == "cardCategoryMove":
        owner = application["categoryId"]
        valid = _beat_siblings(application["before"], owner) and _beat_siblings(application["after"], owner)
    elif kind == "cardCategoryRemove":
        valid = (
            application["cardKind"] in {"concept", "relation"} and bool(application["name"].strip())
            and _is_template(application["fields"]) and _is_int(application["position"]) and application["position"] >= 0
        )
    elif kind == "cardCategorySettings":
        before, after, dropped = application["before"], application["after"], application["droppedValues"]
        valid = (
            isinstance(before, dict) and isinstance(after, dict)
            and bool(before) and set(before) == set(after) and set(before) <= CARD_CATEGORY_SETTING_KEYS
            and all(_is_str(side[key]) for side in (before, after) for key in ("description", "template") if key in side)
            and all(_is_template(side["fields"]) for side in (before, after) if "fields" in side)
            and isinstance(dropped, list)
            and all(
                isinstance(one, dict) and set(one) == {"cardKind", "cardId", "fieldId", "timePointId", "value"}
                and one["cardKind"] in {"concept", "relation"} and _is_str(one["cardId"]) and _is_str(one["fieldId"])
                and _is_optional_str(one["timePointId"]) and _is_field_value(one["value"])
                for one in dropped
            )
            # 只有改字段表才会清掉值。
            and ("fields" in after or not dropped)
        )
    elif kind in {"storyLineRename", "volumeRename"}:
        valid = all(
            _exact_keys(application[side], {"title"}) and _is_str(application[side]["title"])
            for side in ("before", "after")
        ) and bool(application["after"]["title"].strip()) and _is_str(application["lineId" if kind == "storyLineRename" else "volumeId"])
    elif kind in {"storyLineMove", "volumeMove"}:
        owner = application["lineId" if kind == "storyLineMove" else "volumeId"]
        valid = _is_str(owner) and _beat_siblings(application["before"], owner) and _beat_siblings(application["after"], owner)
    elif kind == "storyLineAdd":
        valid = bool(application["title"].strip()) and re.fullmatch(r"#[0-9a-fA-F]{6}", application["color"]) is not None
    elif kind in {"storyLineRemove", "volumeRemove"}:
        valid = _is_int(application["position"]) and application["position"] >= 0
        if kind == "volumeRemove":
            valid = valid and _is_str(application["volumeId"])
        elif not legacy:
            valid = valid and _is_str(application["description"]) and _is_template(application["fields"])
    elif kind == "volumeAdd":
        valid = _is_str(application["volumeId"]) and bool(application["title"].strip())
    elif kind == "chapterRename":
        valid = _exact_keys(application["before"], {"title"}) and _exact_keys(application["after"], {"title"}) and _is_str(application["before"]["title"]) and _is_str(application["after"]["title"])
    elif kind == "chapterMove":
        valid = _volume_siblings(application["before"], application["chapterId"]) and _volume_siblings(application["after"], application["chapterId"])
    elif kind == "chapterAdd":
        valid = _is_optional_str(application["volumeId"]) and _is_optional_str(application["afterId"]) and bool(application["title"].strip()) and _is_str(application["text"]) and _is_str(application["outline"])
    elif kind == "beatAdd":
        valid = _is_optional_str(application["afterId"]) and bool(application["title"].strip()) and _is_str(application["color"]) and isinstance(application["tailFollowing"], bool) and ((application["rangeStart"] is None and application["rangeEnd"] is None) or (isinstance(application["rangeStart"], int) and isinstance(application["rangeEnd"], int) and application["rangeStart"] < application["rangeEnd"]))
    elif kind == "beatMove":
        valid = _beat_siblings(application["before"], application["beatId"]) and _beat_siblings(application["after"], application["beatId"])
    elif kind == "beatRange":
        valid = all(_exact_keys(application[x], {"rangeStart", "rangeEnd"}) and ((application[x]["rangeStart"] is None and application[x]["rangeEnd"] is None) or (isinstance(application[x]["rangeStart"], int) and isinstance(application[x]["rangeEnd"], int) and application[x]["rangeStart"] < application[x]["rangeEnd"])) for x in ("before", "after"))
    elif kind == "chapterSplit":
        valid = (
            _is_int(application["offset"]) and application["offset"] >= 1
            and _chapter_structure(application["before"]) and _chapter_structure(application["after"])
            and [item["id"] for item in application["before"]["chapters"]] == [application["chapterId"]]
            and [item["id"] for item in application["after"]["chapters"]] == [application["chapterId"], application["newChapterId"]]
        )
    elif kind == "chapterMerge":
        before_ok = _chapter_structure(application["before"])
        after_ok = _chapter_structure(application["after"])
        before_ids = [item["id"] for item in application["before"]["chapters"]] if before_ok else []
        after_ids = [item["id"] for item in application["after"]["chapters"]] if after_ok else []
        chapter_ids = application["chapterIds"]
        valid = (
            isinstance(chapter_ids, list) and len(chapter_ids) >= 2
            and all(_is_str(item) for item in chapter_ids) and len(chapter_ids) == len(set(chapter_ids))
            and application["keepChapterId"] in chapter_ids
            and before_ok and after_ok
            and before_ids == chapter_ids and after_ids == [application["keepChapterId"]]
        )
    elif kind == "beatSplit":
        before_ids = [item["id"] for item in application["before"]["beats"]] if _beat_structure(application["before"]) else []
        after_ids = [item["id"] for item in application["after"]["beats"]] if _beat_structure(application["after"]) else []
        valid = (
            _is_int(application["offset"]) and application["offset"] >= 1
            and _beat_structure(application["before"]) and _beat_structure(application["after"])
            and application["beatId"] in before_ids and application["newBeatId"] not in before_ids
            and application["beatId"] in after_ids and application["newBeatId"] in after_ids
        )
    elif kind == "beatMerge":
        before_ok = _beat_structure(application["before"])
        after_ok = _beat_structure(application["after"])
        before_ids = [item["id"] for item in application["before"]["beats"]] if before_ok else []
        after_ids = [item["id"] for item in application["after"]["beats"]] if after_ok else []
        beat_ids = application["beatIds"]
        valid = (
            isinstance(beat_ids, list) and len(beat_ids) >= 2
            and all(_is_str(item) for item in beat_ids) and len(beat_ids) == len(set(beat_ids))
            and application["keepBeatId"] in beat_ids
            and before_ok and after_ok
            and all(item in before_ids for item in beat_ids)
            and application["keepBeatId"] in after_ids
            and all(item not in after_ids for item in beat_ids if item != application["keepBeatId"])
        )
    elif kind in TOMBSTONE_APPLICATION_KINDS:
        valid = bool(application["tombstoneId"])
    elif kind == "planNodeRefAdd":
        valid = _text_ref_cells(application)
    elif kind == "planNodeRefUpdate":
        valid = all(
            _exact_keys(application[side], set(TEXT_REF_CELLS.values())) and _text_ref_cells(application[side])
            for side in ("before", "after")
        )
    elif kind in NOTE_APPLICATION_KINDS:
        valid = _note_application_shape(application)
    elif kind in MATERIAL_BEAT_TIME_APPLICATION_KINDS:
        valid = _material_beat_time_application_shape(application)
    elif kind in RULE_TITLE_APPLICATION_KINDS:
        valid = _rule_title_application_shape(application)
    if not valid:
        raise ChangeApplicationError("bad_application")
    return application


APPLICATION_TO_PROPOSAL_KIND = {"cardAdd": "card.add", "cardFields": "card.fields", "cardFieldValues": "card.field_values", "chapterRemove": "chapter.remove", "chapterSplit": "chapter.split", "chapterMerge": "chapter.merge", "beatSplit": "beat.split", "beatMerge": "beat.merge", "beatRemove": "beat.remove", "beatMove": "beat.move", "beatRange": "beat.range", "writingRuleAdd": "writing.rule.add", "materialEdit": "material.edit", "materialAdd": "material.add", "chapterRename": "chapter.rename", "chapterMove": "chapter.move", "chapterAdd": "chapter.add", "beatAdd": "beat.add", "chapterOutline": "chapter.outline", "volumeOutline": "volume.outline", "storyLineAdd": "story_line.add", "storyLineRename": "story_line.rename", "storyLineMove": "story_line.move", "storyLineRemove": "story_line.remove", "storyLineSettings": "story_line.settings", "cardCategoryAdd": "card_category.add", "cardCategoryRename": "card_category.rename", "cardCategoryMove": "card_category.move", "cardCategoryRemove": "card_category.remove", "cardCategorySettings": "card_category.settings", "volumeAdd": "volume.add", "volumeRename": "volume.rename", "volumeMove": "volume.move", "volumeRemove": "volume.remove", "planNodeRefAdd": "plan.node.ref.add", "planNodeRefUpdate": "plan.node.ref.update", "planNodeRefRemove": "plan.node.ref.remove", "planNodeFields": "plan.node.fields", "planNodeMove": "plan.node.move", **NOTE_APPLICATION_KINDS, **MATERIAL_BEAT_TIME_APPLICATION_KINDS, **RULE_TITLE_APPLICATION_KINDS}


_UNSET = object()
_MAX_LINEAGE_ITEMS = 1000


def _lineage_of(conn: sqlite3.Connection, item_id: str) -> set[str]:
    """Every item connected to ``item_id`` through ``derived_from``, itself included.

    Walks both directions without trusting clean data: cycles are deduplicated
    and the walk is bounded by ``_MAX_LINEAGE_ITEMS``.
    """
    seen: set[str] = set()
    frontier = [item_id]
    steps = 0
    while frontier and steps < _MAX_LINEAGE_ITEMS:
        current = frontier.pop()
        steps += 1
        if current in seen:
            continue
        seen.add(current)
        row = conn.execute(
            "SELECT derived_from_item_id FROM change_item WHERE id=?", (current,)
        ).fetchone()
        if row is not None and row[0] is not None:
            frontier.append(str(row[0]))
        children = conn.execute(
            "SELECT id FROM change_item WHERE derived_from_item_id=?", (current,)
        ).fetchall()
        frontier.extend(str(child[0]) for child in children)
    return seen


def _versions_of(conn: sqlite3.Connection, item_ids: Sequence[str]) -> dict[str, tuple[str, int, int]]:
    """每一条是同一家的第几版：`{id: (这一家最早那一版的 id, 第几版, 共几版)}`（作者 2026-10-28：继续抽卡出来的几版并行，「改名叫版本1、版本2」）。

    「一家」就是 `_lineage_of` 那一片（`derived_from_item_id` 两头连着的），同采纳时自动拒绝、撤回时放回的那一片——前端认版本也只认这两格，
    不自己认亲。第几版照记下的先后（那一轮的清单先后、同一轮里的位置，同 `list_thread_items` 读出来的次序），从 1 数；已拒绝、已作废的
    也算一版（旧书里重新抽卡自动拒掉的那几版照样有号，状态照旧）。没有别的版本的是（自己，1，1）。同一家只走一遍。
    """
    versions: dict[str, tuple[str, int, int]] = {}
    for item_id in item_ids:
        if item_id in versions:
            continue
        family = tuple(_lineage_of(conn, item_id))
        marks = ",".join("?" for _ in family)
        ordered = [str(row[0]) for row in conn.execute(
            f"SELECT i.id FROM change_item i LEFT JOIN change_set s ON s.id=i.set_id WHERE i.id IN ({marks}) "
            "ORDER BY s.created_at, s.rowid, i.position",
            family,
        ).fetchall()]
        for number, member in enumerate(ordered, start=1):
            versions[member] = (ordered[0], number, len(ordered))
    return versions


def versions_of(package: str | Path, item_ids: Sequence[str]) -> dict[str, tuple[str, int, int]]:
    """`_versions_of` 的对外那一份（交给模型的那几处要「共几版」：回包里只有第几版和根）。"""
    conn = _open(package)
    try:
        return _versions_of(conn, item_ids)
    finally:
        conn.close()


def version_label(number: int, total: int) -> str:
    """交给模型的那几处说同一家第几版用这一句（作者 10-28：「改名叫版本1、版本2，取消新/旧的说法」）。"""
    return f"版本 {number} / 共 {total} 版"


def reject_versions(package: str | Path, item_id: str) -> list[dict[str, Any]]:
    """「舍弃全部」（作者 2026-10-28 几版并行）：这一条那一家（`_lineage_of`）还待处理的几版一起记成已拒绝，一个事务。回改了的那几条，按第几版排。

    写法同作者点「放弃」（只改状态，理由那一格写 `REJECT_VERSIONS_NOTE`），**只认还待处理的**（同 `reject_if_pending`）：已采纳、作者
    自己拒过的、已作废的一个字不动。拒绝不碰作品，所以同现有的拒绝口一样不看只读锁定。每一条照旧能单独「撤回」（`revert_status`）。
    找不到这一条：`KeyError`。
    """
    conn = _open(package)
    try:
        conn.execute("BEGIN IMMEDIATE")
        if conn.execute("SELECT 1 FROM change_item WHERE id=?", (item_id,)).fetchone() is None:
            raise KeyError("change item not found")
        family = tuple(_lineage_of(conn, item_id))
        marks = ",".join("?" for _ in family)
        pending = [str(row[0]) for row in conn.execute(
            f"SELECT id FROM change_item WHERE id IN ({marks}) AND status='pending'", family,
        ).fetchall()]
        if pending:
            conn.execute(
                f"UPDATE change_item SET status='rejected', outcome_note=? WHERE id IN ({','.join('?' for _ in pending)}) AND status='pending'",
                (REJECT_VERSIONS_NOTE, *pending),
            )
        conn.commit()
        rows = conn.execute(f"{_ITEM_SELECT} WHERE id IN ({','.join('?' for _ in pending)})", tuple(pending)).fetchall() if pending else []
        return sorted(_views(conn, rows), key=lambda view: int(view["versionNumber"]))
    finally:
        conn.close()


def _settle_lineage(conn: sqlite3.Connection, item_id: str, rejection_note: str) -> None:
    """采纳 `item_id` 时，同一家（`_lineage_of`，上下几代、不信数据干净）别的版本定下来。

    ~~还没结论的一律作废（`superseded`）~~：作者 2026-10-28「选择一个版本应用后，其他几个版本确实会自动拒绝」——**还待处理的记成已拒绝**，
    理由那一格写 `rejection_note`（`auto_reject_note`），`rejected_by_item_id` 记下是这一条拒的，撤销这一次采纳时照它放回待处理
    （`revert_status`）。已失效、已作废的照旧作废；已采纳、已拒绝（作者自己拒的、AI 替作者拒的）、老的已撤回不动。
    同一轮的候选（`variant_group`）那一路不在这里，照旧作废（`update_status`）。
    """
    lineage = tuple(_lineage_of(conn, item_id) - {item_id})
    if not lineage:
        return
    placeholders = ",".join("?" for _ in lineage)
    conn.execute(
        f"UPDATE change_item SET status='rejected', outcome_note=?, rejected_by_item_id=? "
        f"WHERE id IN ({placeholders}) AND status='pending'",
        (rejection_note, item_id, *lineage),
    )
    conn.execute(
        f"UPDATE change_item SET status='superseded' "
        f"WHERE id IN ({placeholders}) AND status NOT IN ('adopted','rejected','reverted')",
        lineage,
    )


# application kind -> (application id field, target key, work table, missing error)
_ORDERED_OWNER_APPLICATIONS: dict[str, tuple[str, str, str, str]] = {
    "storyLineAdd": ("lineId", "", "story_line", "story_line_missing"),
    "storyLineRename": ("lineId", "id", "story_line", "story_line_missing"),
    "storyLineMove": ("lineId", "id", "story_line", "story_line_missing"),
    "storyLineRemove": ("lineId", "id", "story_line", "story_line_missing"),
    "volumeAdd": ("volumeId", "", "volume", "volume_missing"),
    "volumeRename": ("volumeId", "volumeId", "volume", "volume_missing"),
    "volumeMove": ("volumeId", "volumeId", "volume", "volume_missing"),
    "volumeRemove": ("volumeId", "volumeId", "volume", "volume_missing"),
}


def _placed_after(siblings: list[str], owner: str, after_id: Any) -> bool:
    index = siblings.index(owner)
    return index == 0 if after_id is None else index > 0 and siblings[index - 1] == after_id


def _check_ordered_owner_application(
    package: str | Path, application: Mapping[str, Any], payload: Mapping[str, Any], target: Mapping[str, Any],
) -> None:
    """Story lines and volumes: every field against the proposal, and the owner still there.

    The frontend writes before it PATCHes, so an add or remove says nothing here about
    whether the row exists yet (its write may still be queued); a rename or move needs
    the row, and a PATCH for one that is gone is refused like `outline_target_missing`.
    """
    kind = str(application["kind"])
    id_field, target_key, table, missing = _ORDERED_OWNER_APPLICATIONS[kind]
    owner = application[id_field]
    if kind == "storyLineAdd":
        matches = (owner == payload.get("id") and application["afterId"] == target.get("after_id")
                   and application["title"] == payload.get("title") and application["color"] == payload.get("color"))
    elif kind == "volumeAdd":
        matches = all(application[key] == payload.get(key) for key in ("volumeId", "afterId", "title", "outline"))
    elif kind in {"storyLineRename", "volumeRename"}:
        matches = owner == target.get(target_key) and application["after"]["title"] == payload.get("title")
    elif kind == "storyLineMove":
        matches = owner == target.get(target_key) and _placed_after(application["after"]["siblings"], owner, payload.get("after_id"))
    elif kind == "volumeMove":
        matches = owner == target.get(target_key) and _placed_after(application["after"]["siblings"], owner, payload.get("afterId"))
    else:
        matches = owner == target.get(target_key)
    if not matches:
        raise ChangeApplicationError("bad_application")
    if kind in {"storyLineRename", "storyLineMove", "volumeRename", "volumeMove"}:
        with open_package(package) as work_conn:
            found = work_conn.execute(f"SELECT 1 FROM {table} WHERE id=?", (owner,)).fetchone()
        if found is None:
            raise ChangeApplicationError(missing)


_CARD_CATEGORY_APPLICATIONS = {"cardCategoryAdd", "cardCategoryRename", "cardCategoryMove", "cardCategoryRemove", "cardCategorySettings"}


def _check_card_category_application(
    package: str | Path, application: Mapping[str, Any], payload: Mapping[str, Any], target: Mapping[str, Any],
) -> None:
    """设定卡的分类（作者 10-14 分类工具）：每一格对着提议核，同 `_check_ordered_owner_application`。

    新建：id 是提议铸的那一个，卡种类、排在谁后面、名字就是提议的；改名：分类是 target 那一个，新名是提议的；挪：落点就是提议的
    `after_id`；删：分类、卡种类是 target 那一个；改设置：改后的那一样就是提议的那一样（描述、正文模板逐字，字段表连 id 一起）。
    改名、挪、改设置要这个分类还在（前端先写后 PATCH：新建、删除这时说不准在不在，不核）。
    """
    kind = str(application["kind"])
    owner = application["categoryId"]
    if kind == "cardCategoryAdd":
        matches = (owner == payload.get("id") and application["cardKind"] == target.get("card_kind")
                   and application["afterId"] == target.get("after_id") and application["name"] == payload.get("name"))
    elif kind == "cardCategoryRename":
        matches = owner == target.get("id") and application["after"]["name"] == payload.get("name")
    elif kind == "cardCategoryMove":
        matches = owner == target.get("id") and _placed_after(application["after"]["siblings"], owner, payload.get("after_id"))
    elif kind == "cardCategoryRemove":
        matches = owner == target.get("id") and application["cardKind"] == target.get("card_kind")
    else:
        matches = owner == target.get("id") and application["after"] == payload
    if not matches:
        raise ChangeApplicationError("bad_application")
    if kind in {"cardCategoryRename", "cardCategoryMove", "cardCategorySettings"}:
        with open_package(package) as work_conn:
            found = work_conn.execute("SELECT 1 FROM card_category WHERE id=?", (owner,)).fetchone()
        if found is None:
            raise ChangeApplicationError("card_category_missing")


def _check_text_ref_application(
    application: Mapping[str, Any], payload: Mapping[str, Any], target: Mapping[str, Any], base: Mapping[str, Any],
) -> None:
    """对应正文那三类：每一格对着提议核。

    加：节点是 target 那一个、id 是提议铸的那一个、五格就是提议的五格。改：节点、那一段是 target 那两个，改后的五格
    就是提议的五格。删：墓碑记的那一段是 target 那一段（墓碑本身由 `update_status` 核）。**不核「作品里现在的值」**：前端先写后 PATCH，写入可能还在合并器
    里排队（同 `_check_ordered_owner_application`）；改 / 删记录里「前」那一侧是采纳那一刻前端读到的现值，可能和提议那一刻
    的 base 不同（作者自己动过），不拿 base 卡它。
    """
    kind = application["kind"]
    proposed = {camel: payload.get(snake) for snake, camel in TEXT_REF_CELLS.items()}
    if kind == "planNodeRefRemove":
        # 删：墓碑那一头核「墓碑记的就是这一段」（`update_status` 里 `tombstone["targetId"]`），这里核这一段就是 target 那一段。
        matches = application["targetId"] == target.get("ref_id")
    elif application["nodeId"] != target.get("node_id"):
        matches = False
    elif kind == "planNodeRefAdd":
        matches = application["refId"] == payload.get("id") and all(application[key] == value for key, value in proposed.items())
    else:
        matches = application["refId"] == target.get("ref_id") and application["after"] == proposed
    if not matches:
        raise ChangeApplicationError("bad_application")


def _check_plan_node_move_application(
    application: Mapping[str, Any], payload: Mapping[str, Any], target: Mapping[str, Any], base: Mapping[str, Any],
) -> None:
    """挪计划节点：采纳记录对着提议核。

    - 新记的提议（payload 带 `line_id`，作者 10-07 起）：节点是 target 那一个，新形状记录的 `after` 就是 payload 那三格。还没换代的
      前端照老形状记（顶层 `parentId`、兄弟次序）——只在这一条本来就是同一组里换先后（base 记的线、上级就是 payload 的）时收，
      而且它在 `after` 的次序里排在 payload 的 after_id 后面；跨层、跨线的挪动老形状说不清，不收。
    - 迁移之前记的提议（payload 只有 `after_id`）：同一组里换先后。新形状的记录前后要在同一条线、同一个上级底下，落在提议那个
      after_id 后面；老形状照旧不核（原来就不核，老提议照旧采得了）。

    不核「作品里现在的值」：前端先挪（`POST /plan-nodes/{id}/move`）后 PATCH，那一笔可能还在合并器里排队（同 `_check_text_ref_application`）。
    """
    node_id = application["planNodeId"]
    legacy_record = "parentId" in application
    if "line_id" in payload:
        if node_id != target.get("id"):
            matches = False
        elif not legacy_record:
            matches = application["after"] == {camel: payload.get(snake) for snake, camel in PLAN_NODE_PLACE_CELLS.items()}
        else:
            siblings = application["after"]["siblings"]
            matches = (
                base.get("line_id") == payload["line_id"] and base.get("parent_id") == payload.get("parent_id") == application["parentId"]
                and node_id in siblings and _placed_after(siblings, node_id, payload.get("after_id"))
            )
    elif legacy_record:
        return
    else:
        before, after = application["before"], application["after"]
        matches = (
            node_id == target.get("id")
            and (after["lineId"], after["parentId"]) == (before["lineId"], before["parentId"])
            and after["afterId"] == payload.get("after_id")
        )
    if not matches:
        raise ChangeApplicationError("bad_application")


def _check_note_application(
    package: str | Path, application: Mapping[str, Any], payload: Mapping[str, Any], target: Mapping[str, Any],
) -> None:
    """笔记、笔记文件夹那八类（G 单）：每一格对着提议核，照故事线那几类（`_check_ordered_owner_application`）。

    - 笔记 / 文件夹是 target 那一条；新建的 id、正文 / 名字、放在哪就是提议铸好、写好的那几格；改 / 挪的 `after` 就是提议说的。
    - 「前」那一侧（改前的正文、挪前在哪、删掉的那一整张）不拿提议那一刻的 base 卡：那是采纳那一刻前端读到的现值，作者中间可能自己
      动过（同 `_check_text_ref_application`）。
    - 作品里那样东西还在不在（只读）：改 / 挪要那条笔记、那个文件夹还在，挪进 / 放进 / 挂到的那个文件夹也要在——不在就是
      `note_missing` / `note_folder_missing`（照 `story_line_missing`）。新建的、删掉的不看它自己：前端先写后 PATCH，那一笔可能还在
      合并器里排队。
    """
    kind = str(application["kind"])
    needs_note: str | None = None
    needs_folders: list[Any] = []
    if kind == "noteAdd":
        matches = all(application[key] == payload.get(key) for key in ("noteId", "folderId", "body"))
        needs_folders = [application["folderId"]]
    elif kind == "noteEdit":
        matches = application["noteId"] == target.get("noteId") and application["after"] == payload.get("after")
        needs_note = str(application["noteId"])
    elif kind == "noteMove":
        matches = application["noteId"] == target.get("noteId") and application["after"]["folderId"] == payload.get("folderId")
        needs_note, needs_folders = str(application["noteId"]), [application["after"]["folderId"]]
    elif kind == "noteRemove":
        matches = application["noteId"] == target.get("noteId")
    elif kind == "noteFolderAdd":
        matches = all(application[key] == payload.get(key) for key in ("folderId", "title", "parentId"))
        needs_folders = [application["parentId"]]
    elif kind == "noteFolderRename":
        matches = application["folderId"] == target.get("folderId") and application["after"] == payload.get("after")
        needs_folders = [application["folderId"]]
    elif kind == "noteFolderMove":
        matches = application["folderId"] == target.get("folderId") and application["after"]["parentId"] == payload.get("parentId")
        needs_folders = [application["folderId"], application["after"]["parentId"]]
    else:
        matches = application["folderId"] == target.get("folderId")
    if not matches:
        raise ChangeApplicationError("bad_application")
    wanted_folders = [str(folder_id) for folder_id in needs_folders if folder_id is not None]
    if needs_note is None and not wanted_folders:
        return
    with open_package(package) as work_conn:
        if needs_note is not None and work_conn.execute("SELECT 1 FROM note WHERE id=?", (needs_note,)).fetchone() is None:
            raise ChangeApplicationError("note_missing")
        for folder_id in wanted_folders:
            if work_conn.execute("SELECT 1 FROM note_folder WHERE id=?", (folder_id,)).fetchone() is None:
                raise ChangeApplicationError("note_folder_missing")


def _require_rows(package: str | Path, table: str, ids: Sequence[Any], missing: str) -> None:
    """这几行作品里还在（只读）；有一行不在就是 `missing`（`material_missing` / `beat_missing` / `time_node_missing`，照 `story_line_missing`）。"""
    wanted = [str(row_id) for row_id in ids if row_id is not None]
    if not wanted:
        return
    with open_package(package) as work_conn:
        for row_id in wanted:
            if work_conn.execute(f"SELECT 1 FROM {table} WHERE id=?", (row_id,)).fetchone() is None:
                raise ChangeApplicationError(missing)


def _moved_after(siblings: list[str], owner: str, after_id: Any) -> list[str] | None:
    """把 `owner` 挪到 `after_id` 后面（`None` = 最前）的那一串；`after_id` 不在这一串里回 `None`（同 `agent_tools._order_after`）。"""
    rest = [item for item in siblings if item != owner]
    if after_id is not None and after_id not in rest:
        return None
    rest.insert(0 if after_id is None else rest.index(after_id) + 1, owner)
    return rest


def _check_material_beat_time_application(
    package: str | Path, application: Mapping[str, Any], payload: Mapping[str, Any], target: Mapping[str, Any],
) -> None:
    """H 单那五类：每一格对着提议核，照同族（`volumeMove` / `volumeRemove` / `plan.node.fields` / `timePointAdd`）。

    - 挪资料：资料是 target 那一份，`after.siblings` **就是**把它从 `before.siblings` 挪到 `payload.afterId` 后面的那一串（同 `volumeMove`，
      更严：整串都要对得上，不只看它前面那一个）。
    - 删资料、解散分组：资料 / 分组是 target 那一个；四格 / 名字、说明、位置、孩子是采纳那一刻前端读到的现值，不拿提议那一刻的 base 卡
      （作者中间可能自己动过，同 `_check_note_application`）。
    - 改节拍：节拍是 target 那一个，`after` 就是提议的 `after`（同一格、同一个值）。
    - 新建分组：id、上级、前一个、名字、说明都是提议铸好、写好的那几格。
    - 作品里那样东西还在不在（只读）：挪资料要那份资料和它排在后面的那一份还在、改节拍要那个节拍还在、新建分组要上级和前一个还在、解散分组
      要上级和那几个孩子还在——不在就是 `material_missing` / `beat_missing` / `time_node_missing`。删掉的、新建的、解散掉的那一样自己不看：
      前端先写后 PATCH，那一笔可能还在合并器里排队（同 `_check_ordered_owner_application`）。
    """
    kind = str(application["kind"])
    if kind == "materialMove":
        owner = application["materialId"]
        matches = owner == target.get("materialId") and application["after"]["siblings"] == _moved_after(
            list(application["before"]["siblings"]), owner, payload.get("afterId"),
        )
        table, rows, missing = "material", [owner, payload.get("afterId")], "material_missing"
    elif kind == "materialRemove":
        matches = application["materialId"] == target.get("materialId")
        table, rows, missing = "material", [], "material_missing"
    elif kind == "beatFields":
        matches = application["beatId"] == target.get("beatId") and application["after"] == payload.get("after")
        table, rows, missing = "beat", [application["beatId"]], "beat_missing"
    elif kind == "timeFolderAdd":
        matches = all(application[key] == payload.get(key) for key in ("folderId", "parentId", "afterId", "title", "description"))
        table, rows, missing = "time_node", [application["parentId"], application["afterId"]], "time_node_missing"
    else:
        matches = application["folderId"] == target.get("folderId")
        table, rows, missing = "time_node", [application["parentId"], *application["childIds"]], "time_node_missing"
    if not matches:
        raise ChangeApplicationError("bad_application")
    _require_rows(package, table, rows, missing)


def _check_rule_title_application(
    package: str | Path, application: Mapping[str, Any], payload: Mapping[str, Any], target: Mapping[str, Any],
) -> None:
    """F 单那三类：每一格对着提议核，照 H 单那五类（`_check_material_beat_time_application`）。

    - 改守则：守则是 target 那一条，`after` 就是提议的 `after`（同一格、同一个值）；那条守则作品里还在（只读），不在是
      `writing_rule_missing`（同 `note_missing`）。前端先 PATCH 那条守则、后交记录，守则被作者删了那一笔先就 404；这里是没走那条路的第二道。
    - 删守则：守则是 target 那一条；正文、启用、两个时刻、sourceChangeItemId 是采纳那一刻前端读到的现值，不拿提议那一刻的 base 卡（作者中间
      可能自己动过，同 `_check_note_application`）。删掉的那一条自己不看：前端先删后 PATCH。
    - 改书名：`after` 就是提议的书名；`before` 是采纳那一刻的书名，不卡。
    """
    kind = str(application["kind"])
    if kind == "writingRuleEdit":
        matches = application["ruleId"] == target.get("ruleId") and application["after"] == payload.get("after")
    elif kind == "writingRuleRemove":
        matches = application["ruleId"] == target.get("ruleId")
    else:
        matches = application["after"] == payload.get("title")
    if not matches:
        raise ChangeApplicationError("bad_application")
    if kind == "writingRuleEdit":
        _require_rows(package, "writing_rule", [application["ruleId"]], "writing_rule_missing")


def update_status(
    package: str | Path, item_id: str, status: str, application: Any = None,
    outcome_note: str | None | object = _UNSET, *, require_pending: bool = False,
) -> dict[str, Any]:
    """记一条的结论。`require_pending`：只认还待处理的——同 `reject_if_pending`，`UPDATE … WHERE status='pending'`；已经有了结论（或者别处刚好
    先拿了主意），一个字不动、抛 `ProposalNotPending`。采纳那一路（`adopt.adopt_items`）和作者 `PATCH …/status` 那一路都带它（CONTROL 11-02：
    改待处理条目状态的写一律拿按书的采纳锁、只认 pending，作者的「放弃」落在 AI 采纳中途就排在后面，拿到「已经有结论了（已采纳）」，不再后写的
    赢）。不带它的只剩直接调的测试。"""
    if status not in STATUSES or status == "reverted":
        raise ValueError("invalid change item status")
    if application is not None:
        if status != "adopted":
            raise ChangeApplicationError("bad_application")
        application = _validate_application(application)
    conn = _open(package)
    try:
        row = conn.execute(f"{_ITEM_SELECT} WHERE id=?", (item_id,)).fetchone()
        if row is None:
            raise KeyError("change item not found")
        # `reverted` is deliberately terminal.  PATCH is the author's decision
        # endpoint and must not provide a back door around the dedicated
        # adopted -> reverted transition.
        # Since 2026-09-23 an undo returns the item to `pending` (`revert_status`),
        # so only legacy rows still carry `reverted`; they keep this guard.
        if row["status"] == "reverted":
            raise RuntimeError("already_reverted")
        if require_pending and row["status"] != "pending":
            raise _not_pending(str(row["status"]), "记成已采纳" if status == "adopted" else "改结论")
        if status == "adopted" and application is not None:
            payload = json.loads(row["payload_json"])
            expected_kind = APPLICATION_TO_PROPOSAL_KIND.get(application["kind"])
            if expected_kind is not None and row["kind"] != expected_kind:
                raise ChangeApplicationError("bad_application")
            if row["kind"] in APPLICATION_TO_PROPOSAL_KIND.values() and APPLICATION_TO_PROPOSAL_KIND.get(application["kind"]) != row["kind"]:
                raise ChangeApplicationError("bad_application")
            # 删概念卡（E 单）：只收 `conceptRemove`，删的就是提议那一张（墓碑另在下面核）。
            if (row["kind"] == "card.remove") != (application["kind"] == "conceptRemove") or (
                application["kind"] == "conceptRemove" and application["targetId"] != json.loads(row["target_json"]).get("id")
            ):
                raise ChangeApplicationError("bad_application")
            if is_removal_tombstone_record(application):
                # 第 5 批那八类删除的墓碑形状（CONTROL 11-27 定 ①）：删的就是提议 target 那一样（墓碑另在下面核）。
                if application["targetId"] != json.loads(row["target_json"]).get(REMOVAL_TOMBSTONE_TARGET_KEYS[application["kind"]]):
                    raise ChangeApplicationError("bad_application")
            elif application["kind"] == "chapterSplit":
                if any(application[key] != payload.get(key) for key in ("chapterId", "newChapterId", "offset", "newTitle")):
                    raise ChangeApplicationError("bad_application")
            elif application["kind"] == "chapterMerge":
                if any(application[key] != payload.get(key) for key in ("chapterIds", "keepChapterId")):
                    raise ChangeApplicationError("bad_application")
            elif application["kind"] == "beatSplit":
                if any(application[key] != payload.get(key) for key in ("beatId", "newBeatId", "offset", "newTitle")):
                    raise ChangeApplicationError("bad_application")
            elif application["kind"] == "beatMerge":
                if any(application[key] != payload.get(key) for key in ("beatIds", "keepBeatId")):
                    raise ChangeApplicationError("bad_application")
            elif application["kind"] == "chapterRename":
                if application["chapterId"] != payload.get("chapterId") or application["after"]["title"] != payload.get("title"): raise ChangeApplicationError("bad_application")
            elif application["kind"] == "chapterMove":
                if application["chapterId"] != payload.get("chapterId"):
                    raise ChangeApplicationError("bad_application")
                after = application["after"]["siblings"]
                if payload["chapterId"] not in after:
                    raise ChangeApplicationError("bad_application")
                aid = payload.get("afterId")
                idx = after.index(payload["chapterId"])
                if application["after"]["volumeId"] != payload.get("volumeId") or (idx != 0 if aid is None else idx == 0 or after[idx - 1] != aid):
                    raise ChangeApplicationError("bad_application")
            elif application["kind"] == "writingRuleAdd":
                if application["ruleId"] != payload.get("ruleId") or " ".join(application["text"].split()) != " ".join(str(payload.get("text", "")).split()):
                    raise ChangeApplicationError("bad_application")
                # 适用范围（第 14 版）：建出来的那一条要和提议的一样；提议里没有这一格是「全部」。老形状的记录没有这一格，不核。
                if "scope" in application and application["scope"] != (payload.get("scope") or []):
                    raise ChangeApplicationError("bad_application")
            elif application["kind"] == "materialAdd":
                if any(application[key] != payload.get(key) for key in ("materialId", "title", "body", "useWhen", "afterId")):
                    raise ChangeApplicationError("bad_application")
            elif application["kind"] == "cardAdd":
                if application["cardId"] != payload.get("id") or application["cardType"] != payload.get("type") or application["title"] != payload.get("title") or application["cardKind"] != "concept":
                    raise ChangeApplicationError("bad_application")
            elif application["kind"] == "cardFields":
                # 记录要对得上这一条提议：同一张卡（种类也对），写进去的就是提议里那几格（E 单补上：原来一格都没核，`cardId` 指着别的卡也照收）。
                target = json.loads(row["target_json"])
                if application["cardId"] != target.get("id") or application["cardKind"] != target.get("kind") or application["after"] != payload:
                    raise ChangeApplicationError("bad_application")
            elif application["kind"] == "cardFieldValues":
                # 记录要对得上这一条提议：同一张卡、同一刻、写进去的就是提议里那几格（字段 id 和值都一样）。
                target = json.loads(row["target_json"])
                if (
                    application["cardId"] != target.get("id") or application["cardKind"] != target.get("kind")
                    or application["at"] != payload.get("at") or application["after"] != payload.get("values")
                ):
                    raise ChangeApplicationError("bad_application")
            elif application["kind"] == "chapterAdd":
                if any(application[key] != payload.get(key) for key in ("chapterId", "volumeId", "afterId", "title", "text", "outline")):
                    raise ChangeApplicationError("bad_application")
            elif application["kind"] == "beatMove":
                after = application["after"]["siblings"]; idx = after.index(payload["beatId"]); aid = payload.get("afterId")
                if application["chapterId"] != payload.get("chapterId") or (idx != 0 if aid is None else idx == 0 or after[idx - 1] != aid): raise ChangeApplicationError("bad_application")
            elif application["kind"] == "beatRange":
                if application["beatId"] != payload.get("beatId") or any(application["after"][k] != payload.get(k) for k in ("rangeStart", "rangeEnd")): raise ChangeApplicationError("bad_application")
            elif application["kind"] == "beatAdd":
                if any(application[key] != payload.get(key) for key in ("beatId", "chapterId", "afterId", "title", "rangeStart", "rangeEnd", "color", "tailFollowing")):
                    raise ChangeApplicationError("bad_application")
            elif application["kind"] == "materialEdit":
                if application["materialId"] != payload.get("materialId") or application["after"] != payload.get("after"):
                    raise ChangeApplicationError("bad_application")
                # 那份资料还在（只读，H 单）：前端先 PATCH 那份资料、后交记录，资料被作者删了那一笔先就 404；这里是没走那条路的第二道。
                _require_rows(package, "material", [application["materialId"]], "material_missing")
            elif application["kind"] in MATERIAL_BEAT_TIME_APPLICATION_KINDS:
                _check_material_beat_time_application(package, application, payload, json.loads(row["target_json"]))
            elif application["kind"] in RULE_TITLE_APPLICATION_KINDS:
                _check_rule_title_application(package, application, payload, json.loads(row["target_json"]))
            elif application["kind"] in _OUTLINE_APPLICATIONS:
                id_field, target_key, table = _OUTLINE_APPLICATIONS[application["kind"]]
                target = json.loads(row["target_json"])
                if application[id_field] != target.get(target_key) or application["after"] != payload.get("outline"):
                    raise ChangeApplicationError("bad_application")
                # The chapter / volume may have been deleted after the proposal.  The
                # frontend's own write refuses first on the product path; this is the
                # second line for a PATCH that did not come through it.  Read only.
                with open_package(package) as work_conn:
                    owner = work_conn.execute(
                        f"SELECT 1 FROM {table} WHERE id=?", (application[id_field],),
                    ).fetchone()
                if owner is None:
                    raise ChangeApplicationError("outline_target_missing")
            elif application["kind"] in _ORDERED_OWNER_APPLICATIONS:
                _check_ordered_owner_application(package, application, payload, json.loads(row["target_json"]))
            elif application["kind"] in {"planNodeRefAdd", "planNodeRefUpdate", "planNodeRefRemove"}:
                _check_text_ref_application(application, payload, json.loads(row["target_json"]), json.loads(row["base_json"]))
            elif application["kind"] == "planNodeFields":
                # 节点是 target 那一个，改后的那几格就是提议的那几格（键也一样：改标题的记录里不许带时间那一格）。
                if application["planNodeId"] != json.loads(row["target_json"]).get("id") or application["after"] != payload:
                    raise ChangeApplicationError("bad_application")
            elif application["kind"] in _CARD_CATEGORY_APPLICATIONS:
                _check_card_category_application(package, application, payload, json.loads(row["target_json"]))
            elif application["kind"] == "storyLineSettings":
                # 线是 target 那一条，改后的那几样就是提议的那几样（作用描述逐字、节点模板连 id 一起）；线得还在（同改名、挪动）。
                if application["lineId"] != json.loads(row["target_json"]).get("id") or application["after"] != payload:
                    raise ChangeApplicationError("bad_application")
                with open_package(package) as work_conn:
                    found = work_conn.execute("SELECT 1 FROM story_line WHERE id=?", (application["lineId"],)).fetchone()
                if found is None:
                    raise ChangeApplicationError("story_line_missing")
            elif application["kind"] == "planNodeMove" and row["kind"] == "plan.node.move":
                _check_plan_node_move_application(application, payload, json.loads(row["target_json"]), json.loads(row["base_json"]))
            elif application["kind"] in NOTE_APPLICATION_KINDS:
                _check_note_application(package, application, payload, json.loads(row["target_json"]))
            elif application["kind"] == "planNodeAdd":
                # Strict, like every sibling branch above: a missing field is a
                # mismatch, not a pass.  Every `plan.node.add` record since the
                # tool landed (ec973de) carries payload {id, title, body} and
                # target {line_id, parent_id, after_id}; a default of "whatever
                # the application says" would wave through a record that never
                # named its landing at all.
                target = json.loads(row["target_json"])
                if (
                    application["planNodeId"] != payload.get("id")
                    or application["lineId"] != target.get("line_id")
                    or application["parentId"] != target.get("parent_id")
                    or application["afterId"] != target.get("after_id")
                    or application["title"] != payload.get("title")
                    or application["body"] != payload.get("body")
                ):
                    raise ChangeApplicationError("bad_application")
                # Re-check the landing at adoption: the story line (or the parent /
                # previous sibling) may have been deleted after the proposal.  The
                # frontend writes the node before it PATCHes, so on the product path
                # `create_plan_node` refuses first; this is the second line for a
                # PATCH that did not come through that path.  A plain read
                # connection (like `load_work`); nothing is written here.  Only the
                # two landing errors are an application problem -- anything else
                # (a locked or newer package) must surface as itself, not as a 422
                # that blames the proposal.
                try:
                    with open_package(package) as work_conn:
                        validate_plan_node_landing(
                            work_conn, str(application["lineId"]), application["parentId"], application["afterId"],
                        )
                except (NotFoundError, PlanConstraintError) as exc:
                    raise ChangeApplicationError(str(exc)) from exc
        note_sql = row["outcome_note"] if outcome_note is _UNSET else outcome_note
        if status == "adopted":
            if application is not None and (application["kind"] in TOMBSTONE_APPLICATION_KINDS or is_removal_tombstone_record(application)):
                from .tombstone import get
                tombstone = get(str(package), application["tombstoneId"])
                tomb_kind = REMOVAL_TOMBSTONE_KINDS.get(application["kind"], application["kind"])
                if tombstone is None or tombstone["kind"] != tomb_kind or tombstone["targetId"] != application["targetId"]:
                    raise ChangeApplicationError("bad_application")
            written = conn.execute(
                "UPDATE change_item SET status=?, application_json=?, adopted_at=?, outcome_note=?, rejected_by_item_id=NULL WHERE id=?"
                + (" AND status='pending'" if require_pending else ""),
                (status, _json(application) if application is not None else None, _now(), note_sql, item_id),
            ).rowcount
            if written != 1:
                conn.rollback()
                now = conn.execute("SELECT status FROM change_item WHERE id=?", (item_id,)).fetchone()
                raise _not_pending("missing" if now is None else str(now[0]), "记成已采纳")
        else:
            # 作者照这一条（自动拒掉的那一版也一样）重新拿了主意：「是谁拒的」那一格跟着清掉，撤销那一次采纳时不再把它放回来。
            written = conn.execute(
                "UPDATE change_item SET status=?, outcome_note=?, rejected_by_item_id=NULL WHERE id=?"
                + (" AND status='pending'" if require_pending else ""),
                (status, note_sql, item_id),
            ).rowcount
            if written != 1:
                conn.rollback()
                now = conn.execute("SELECT status FROM change_item WHERE id=?", (item_id,)).fetchone()
                raise _not_pending("missing" if now is None else str(now[0]), "改结论")
        if status == "adopted":
            # 同一家别的版本先定（作者 10-28：待处理的自动拒绝，`_settle_lineage`），同一轮的候选那一路照旧作废——先后不能倒：
            # 几版落在同一组里时，先作废的话它们就成了 superseded，拒不到。
            _settle_lineage(conn, item_id, auto_reject_note(_versions_of(conn, [item_id])[item_id][1]))
            conn.execute("UPDATE change_item SET status='superseded' WHERE variant_group=? AND id<>? AND status NOT IN ('adopted','rejected','reverted')", (row["variant_group"], item_id))
        conn.commit()
        updated = conn.execute(f"{_ITEM_SELECT} WHERE id=?", (item_id,)).fetchone()
        assert updated is not None
        return _view(conn, updated)
    finally:
        conn.close()


def reject_if_pending(package: str | Path, item_id: str) -> tuple[bool, dict[str, Any]]:
    """AI 照作者的话拒绝一条（`agent.decide_proposals`，作者 10-11）：**只认还待处理的**。

    写法同作者点「放弃」（`update_status(…, "rejected")`）：只改状态，理由那一格原样（AI 不写理由）；拒绝不顶掉同组别的版本，那一路也不顶。
    不同的只有这一道条件（CONTROL 10-11）：`update_status` 不看原来是什么状态、后写的赢；这里是 `UPDATE … WHERE status='pending'`——作者那边
    刚好先拿了主意（采纳了、自己放弃了、被同组另一版顶掉了），一个字不动，回 `(False, 那一条现在的样子)`，工具照实说「作者那边已经有结论了」。

    找不到这一条：`KeyError`，同 `update_status`。
    """
    conn = _open(package)
    try:
        changed = conn.execute(
            "UPDATE change_item SET status='rejected' WHERE id=? AND status='pending'", (item_id,),
        ).rowcount == 1
        conn.commit()
        row = conn.execute(f"{_ITEM_SELECT} WHERE id=?", (item_id,)).fetchone()
        if row is None:
            raise KeyError("change item not found")
        return changed, _view(conn, row)
    finally:
        conn.close()


def _restore_superseded(conn: sqlite3.Connection, row: sqlite3.Row) -> None:
    """Return to pending what the undone adoption superseded.

    Adoption supersedes the variant-group siblings and whatever in the lineage
    was not pending (``update_status`` / ``_settle_lineage``; the pending versions
    of the lineage are rejected since 2026-10-28 and come back through
    ``rejected_by_item_id`` in ``revert_status``).  There is no record of *which*
    adoption superseded an item, so this recomputes it instead: a superseded candidate goes back to
    pending only when nothing that would supersede it is still adopted -- no
    adopted item in its own variant group or its own lineage.  Author decisions
    (``rejected``) and legacy ``reverted`` rows are never touched.
    """
    item_id = str(row["id"])
    group_rows = conn.execute(
        "SELECT id FROM change_item WHERE variant_group=? AND id<>?", (row["variant_group"], item_id)
    ).fetchall()
    candidates = {str(one[0]) for one in group_rows} | (_lineage_of(conn, item_id) - {item_id})
    for candidate in sorted(candidates):
        current = conn.execute(
            "SELECT status, variant_group FROM change_item WHERE id=?", (candidate,)
        ).fetchone()
        if current is None or current["status"] != "superseded":
            continue
        holders = {
            str(one[0])
            for one in conn.execute(
                "SELECT id FROM change_item WHERE variant_group=? AND id<>?",
                (current["variant_group"], candidate),
            ).fetchall()
        } | (_lineage_of(conn, candidate) - {candidate})
        placeholders = ",".join("?" for _ in holders)
        held = bool(holders) and conn.execute(
            f"SELECT 1 FROM change_item WHERE id IN ({placeholders}) AND status='adopted' LIMIT 1",
            tuple(holders),
        ).fetchone() is not None
        if not held:
            conn.execute("UPDATE change_item SET status='pending' WHERE id=?", (candidate,))


def _revert_rejection(conn: sqlite3.Connection, row: sqlite3.Row) -> dict[str, Any]:
    """Undo an author's rejection: back to before it (author 2026-10-11: "那撤销按钮是干什么的").

    Rejecting never touched the work and never superseded anything (``update_status``
    supersedes only on adoption), so there is nothing to write back and no sibling
    to restore.  ``reverted_at`` is stamped like the adopted path.  The rejection's
    note goes with it: it is fed to the next round as "作者理由" whatever the status,
    and on a later adoption the card would show it as "你写的".

    "Before the rejection" also means: if an adoption in its variant group or
    lineage holds it now, it lands as ``superseded`` -- the state it would be in had
    it never been rejected -- not as a second live candidate beside the adopted one.
    The frontend offers no undo in that case; this covers a stale card.  The
    holder check is the one ``_restore_superseded`` makes for a superseded row,
    written out here so the adopted path stays as it was.
    """
    item_id = str(row["id"])
    holders = {
        str(one[0])
        for one in conn.execute(
            "SELECT id FROM change_item WHERE variant_group=? AND id<>?", (row["variant_group"], item_id)
        ).fetchall()
    } | (_lineage_of(conn, item_id) - {item_id})
    placeholders = ",".join("?" for _ in holders)
    held = bool(holders) and conn.execute(
        f"SELECT 1 FROM change_item WHERE id IN ({placeholders}) AND status='adopted' LIMIT 1",
        tuple(holders),
    ).fetchone() is not None
    conn.execute(
        "UPDATE change_item SET status=?, outcome_note=NULL, reverted_at=?, rejected_by_item_id=NULL WHERE id=?",
        ("superseded" if held else "pending", _now(), item_id),
    )
    conn.commit()
    updated = conn.execute(f"{_ITEM_SELECT} WHERE id=?", (item_id,)).fetchone()
    assert updated is not None
    return _view(conn, updated)


def revert_status(package: str | Path, item_id: str) -> dict[str, Any]:
    conn = _open(package)
    try:
        row = conn.execute(f"{_ITEM_SELECT} WHERE id=?", (item_id,)).fetchone()
        if row is None:
            raise KeyError("change item not found")
        # Rows written before 2026-09-23 still carry the old terminal `reverted`;
        # they stay as they are (not migrated, not reopened).
        if row["status"] == "reverted":
            raise RuntimeError("already_reverted")
        # A rejection carrying an application was adopted first and PATCHed to
        # rejected afterwards (no product path does that): its write is still in
        # the work, so it is not the clean "nothing to undo" case -- still 409.
        if row["status"] == "rejected" and not row["application_json"]:
            return _revert_rejection(conn, row)
        if row["status"] != "adopted":
            raise RuntimeError("not_adopted")
        if not row["application_json"]:
            raise RuntimeError("no_application")
        # Undo = back to before the adoption (author 2026-09-23: "撤销后可以再应用").
        # The item is pending again; `reverted_at` stays as the "undone once"
        # record.  The application is dropped: the work has been written back, so
        # it no longer describes a live write, and a re-adoption records its own.
        conn.execute(
            "UPDATE change_item SET status='pending', application_json=NULL, reverted_at=? WHERE id=?",
            (_now(), item_id),
        )
        # 这一次采纳自动拒掉的同一家那几版回到待处理（作者 10-28），理由那一格跟着清掉。认的是「是谁拒的」那一格，不是理由那一句：作者
        # 自己点「舍弃本版」拒的、AI 替作者拒的、「舍弃全部」拒的，那一格是空的，不回来。
        conn.execute(
            "UPDATE change_item SET status='pending', outcome_note=NULL, rejected_by_item_id=NULL "
            "WHERE rejected_by_item_id=? AND status='rejected'",
            (item_id,),
        )
        _restore_superseded(conn, row)
        conn.commit()
        updated = conn.execute(f"{_ITEM_SELECT} WHERE id=?", (item_id,)).fetchone()
        assert updated is not None
        return _view(conn, updated)
    finally:
        conn.close()


PAYLOAD_REQUIRED_TEXT: dict[str, tuple[str, ...]] = {
    "chapter.rename": ("title",),
    "material.edit": ("after.title", "after.body", "after.useWhen"),
    "material.add": ("title", "body", "useWhen"),
    "writing.rule.add": ("text",),
    "writing.rule.edit": ("after.text",),
    "plan.node.add": ("title", "body"),
    "plan.node.fields": ("title",),
    "plan.node.body": ("description",),
    "time.point.add": ("title",),
    "time.point.rename": ("title",),
    "time.folder.add": ("title",),
    "card.add": ("title",),
    "card.description": ("description",),
    "card.fields": ("title", "value", "description"),
    "relation.add": ("value",),
    "story_line.add": ("title",),
    "story_line.rename": ("title",),
    "card_category.add": ("name",),
    "card_category.rename": ("name",),
    "volume.add": ("title",),
    "volume.rename": ("title",),
    "note.add": ("body",),
    "note.edit": ("after.body",),
    "note.folder.add": ("title",),
    "note.folder.rename": ("after.title",),
    "beat.fields": ("after.title",),
    "work.title": ("title",),
}
"""作者改提议时不许改成空的文字格（按提议类，`after.title` 是 `after` 里那一格；那一格不在就不查）：工具那一侧就不会给空的那几格——
要么 strip 后空了拒（标题、名字、守则、笔记正文……），要么 wrapper 把空串当「没给」、缺了就拒（资料正文和使用提示、计划节点、时间点标题、
设定卡标题和描述、关系那一行字）。只剩空白的也算空（后一种工具其实收「   」，这里一样拒，作者不会要一个只有空格的标题）。
**别的格空着照收**：正文改写 / 插入（`text.replace` 给空串就是删那一段）、大纲、各种描述和模板、设定卡类型，工具本来就收空的，这里不比工具严；
也不搬各个工具的业务规则（「改完和现在一样」不拒：采纳时什么都不写也没坏处）。逐类出处见 10-15 be-edit-proposal 报告。"""

PAYLOAD_EDITABLE_ONLY: dict[str, tuple[tuple[str, ...], str]] = {
    "chapter.rename": (("title",), "新章名"),
}
"""只许改其中几格的提议类：（能改的那几格，那几格叫什么）。别的格要和 AI 那一份一模一样——改章名那一条作者读的字只有新章名，`chapterId` 改了
就是改到别的章上去了（作者 10-16：「它改了什么用户就也能在 diff 界面改什么」）。不在这里的类照旧只查形状（`_shape_problem`）。"""


TEXT_NORMALIZERS: dict[str, tuple[Callable[[str], str], str]] = {
    "trim": (str.strip, "前后不留空白"),
    "chapterTitle": (normalize_chapter_title, "前后不留空白，也不带「第几章」那一截（章号是系统排的）"),
}
"""规整的两种：（怎么规整，不收时那一句接在「「格」这一格」后面）。名字和前端 `proposalEdits.ts` 的 `NORMALIZED_TEXT` 一样。"""

PAYLOAD_NORMALIZED_TEXT: dict[str, tuple[str, str]] = {
    "beat.fields": ("after.title", "trim"),
    "card_category.add": ("name", "trim"),
    "card_category.rename": ("name", "trim"),
    "chapter.rename": ("title", "chapterTitle"),
    "volume.add": ("title", "trim"),
    "volume.rename": ("title", "trim"),
    "work.title": ("title", "trim"),
    "writing.rule.add": ("text", "trim"),
    "writing.rule.edit": ("after.text", "trim"),
}
"""采纳时写书会规整的文字格：（哪一格，`TEXT_NORMALIZERS` 里哪一种）。作者改过的这一份存进来得是规整过的——payload 要是没规整，书里写的就和采纳
记录对不上，撤回那一步判它「被改过了」、撤不回（10-16 逐类核过，表在 fe-edit-normalize 报告里）。前端存之前已经按同一张表规整了
（`proposalEdits.ts` 的 `NORMALIZED_TEXT`，`test_normalized_text_tables_match_on_both_sides` 比两边一字不差），这一道是兜底。

谁在规整：章名是前端 `renameChapter`（`normalizeChapterTitle`）、后端 `update_chapter`（`normalize_chapter_title`）两头；节拍名、分类名（新建
和改名）、书名是前端写之前 `trim()`；卷名（新建和改名）是后端 `create_volume` / `update_volume` 的 `strip()`；守则正文是后端 `writing_rules._text`
的 `strip()`。**别的文字格写书时原样写**（故事线、笔记文件夹、时间点、资料、设定卡、计划节点的名字和正文，大纲、正文、字段值……），不登记。
那一格不在（只改颜色的 `beat.fields`）就不查。"""


_JSON_TYPE_NAMES = {"null": "空值", "bool": "是 / 否", "number": "数字", "text": "文字", "list": "列表", "object": "一组格子"}


def _json_type(value: Any) -> str:
    if value is None:
        return "null"
    if isinstance(value, bool):
        return "bool"
    if isinstance(value, int | float):
        return "number"
    if isinstance(value, str):
        return "text"
    if isinstance(value, list):
        return "list"
    return "object" if isinstance(value, dict) else type(value).__name__


def _shape_problem(original: Any, edited: Any, path: str) -> str | None:
    """`edited` 和 `original` 是不是同一个形状：一组格子要同一组键、逐格递归；列表只要还是列表，元素的类型得是原来那几样之一
    （原来是空列表就不管元素）。不对就回给作者看的那一句。"""
    where = f"「{path}」" if path else "整份提议"
    expected, got = _json_type(original), _json_type(edited)
    if expected != got:
        return f"{where}应该是{_JSON_TYPE_NAMES.get(expected, expected)}，改成了{_JSON_TYPE_NAMES.get(got, got)}"
    if isinstance(original, dict):
        missing = [key for key in original if key not in edited]
        extra = [key for key in edited if key not in original]
        if missing:
            return f"少了「{_join_path(path, missing[0])}」这一格（AI 给的那一份有）"
        if extra:
            return f"多了「{_join_path(path, extra[0])}」这一格（AI 给的那一份没有）"
        for key, value in original.items():
            problem = _shape_problem(value, edited[key], _join_path(path, key))
            if problem is not None:
                return problem
    elif isinstance(original, list) and original:
        allowed = {_json_type(one) for one in original}
        for index, one in enumerate(edited):
            if _json_type(one) not in allowed:
                names = "、".join(_JSON_TYPE_NAMES.get(name, name) for name in sorted(allowed))
                return f"{where}第 {index + 1} 项应该是{names}，改成了{_JSON_TYPE_NAMES.get(_json_type(one), _json_type(one))}"
    return None


def _join_path(path: str, key: str) -> str:
    return f"{path}.{key}" if path else key


def payload_problem(kind: str, original: Mapping[str, Any], edited: Mapping[str, Any]) -> str | None:
    """作者改过的这一份能不能存：和 AI 那一份（`original`）同一组键、每一格同一种类型（`_shape_problem`），工具那一侧不许空的
    文字格（`PAYLOAD_REQUIRED_TEXT`）没改成空的。能存回 `None`，不能存回给作者看的那一句。"""
    problem = _shape_problem(dict(original), dict(edited), "")
    if problem is not None:
        return problem
    only = PAYLOAD_EDITABLE_ONLY.get(kind)
    if only is not None:
        cells, what = only
        fixed = [key for key in original if key not in cells and edited.get(key) != original[key]]
        if fixed:
            names = "、".join(f"「{key}」" for key in fixed)
            allowed = "、".join(f"「{key}」" for key in cells)
            return f"这一条只能改{what}（{allowed}），{names}得和 AI 给的一样"
    for path in PAYLOAD_REQUIRED_TEXT.get(kind, ()):
        value: Any = edited
        for key in path.split("."):
            value = value.get(key) if isinstance(value, dict) else None
        if isinstance(value, str) and not value.strip():
            return f"「{path}」这一格不能是空的"
    rule = PAYLOAD_NORMALIZED_TEXT.get(kind)
    if rule is not None:
        path, how = rule
        normalize, words = TEXT_NORMALIZERS[how]
        value = edited
        for key in path.split("."):
            value = value.get(key) if isinstance(value, dict) else None
        if isinstance(value, str) and normalize(value) != value:
            return f"「{path}」这一格{words}"
    return None


def update_payload(package: str | Path, item_id: str, payload: Mapping[str, Any]) -> dict[str, Any]:
    """作者直接改一条提议（作者 10-15 第 4 条）：存改过的那一份，采纳绑定比的就是它（`update_status` 读 `payload_json`）。

    第一次改的时候把 AI 那一份存进 `change_item_original`；之后再改不动它（**只在还没改过时存**）。只对待处理的
    （`ProposalNotPending`）；结构类不能改（`PayloadNotEditable`）；形状不对拒（`BadPayload`，见 `payload_problem`）。
    """
    conn = _open(package)
    try:
        row = conn.execute(f"{_ITEM_SELECT} WHERE id=?", (item_id,)).fetchone()
        if row is None:
            raise KeyError("change item not found")
        if row["kind"] in STRUCTURE_PROPOSAL_KINDS:
            raise PayloadNotEditable(row["kind"])
        if row["status"] != "pending":
            raise _not_pending(row["status"], "改")
        current = json.loads(row["payload_json"])
        original = json.loads(row["original_payload_json"]) if row["original_payload_json"] is not None else current
        problem = payload_problem(row["kind"], original, payload)
        if problem is not None:
            raise BadPayload(problem)
        if not row["edited_by_author"]:
            # 没改过：现在这一份就是 AI 给的。改过了就不再存——原稿只存第一次那一份。（10-11 那颗「改一改」改过、没有原稿的旧提议
            # 也走不到这里：那时没存原稿，拿作者上一次改的冒充 AI 原稿更糟，原稿那一格就照实是空的。）
            conn.execute(
                "INSERT OR REPLACE INTO change_item_original(item_id, payload_json, saved_at) VALUES (?,?,?)",
                (item_id, row["payload_json"], _now()),
            )
        conn.execute(
            "UPDATE change_item SET payload_json=?, edited_by_author=1 WHERE id=?",
            (_json(payload), item_id),
        )
        conn.commit()
        updated = conn.execute(f"{_ITEM_SELECT} WHERE id=?", (item_id,)).fetchone()
        assert updated is not None
        return _view(conn, updated)
    finally:
        conn.close()


def reset_payload(package: str | Path, item_id: str) -> dict[str, Any]:
    """恢复 AI 原稿：payload 换回 `change_item_original` 里那一份、`edited_by_author` 回 0、删掉原稿那一行。没改过（没有原稿）什么都
    不动、照样回这一条。只对待处理的（`ProposalNotPending`）。"""
    conn = _open(package)
    try:
        row = conn.execute(f"{_ITEM_SELECT} WHERE id=?", (item_id,)).fetchone()
        if row is None:
            raise KeyError("change item not found")
        if row["status"] != "pending":
            raise _not_pending(row["status"], "恢复 AI 原稿")
        if row["original_payload_json"] is None:
            return _view(conn, row)
        conn.execute(
            "UPDATE change_item SET payload_json=?, edited_by_author=0 WHERE id=?",
            (row["original_payload_json"], item_id),
        )
        conn.execute("DELETE FROM change_item_original WHERE item_id=?", (item_id,))
        conn.commit()
        updated = conn.execute(f"{_ITEM_SELECT} WHERE id=?", (item_id,)).fetchone()
        assert updated is not None
        return _view(conn, updated)
    finally:
        conn.close()


class InvalidTarget(ValueError):
    """Raised when a proposal target has an unsupported shape."""


def card_field_values_base(
    work: Mapping[str, Any], kind: str, card: Mapping[str, Any], at: Any, field_ids: list[str],
) -> dict[str, Any]:
    """「从某一刻起改字段值」（`card.field_values`）记提议那一刻的样子：`values` 是那一刻每一格解析出来的值（作者在那一刻看到的，
    live 画「旧的划掉」用），`own` 是那一刻那一格有没有自己的一行（采纳时记进 `hadOwnValues`，撤回照它）。"""
    time_key = at if isinstance(at, str) else None
    history = card.get("fieldValues") or {}
    values: dict[str, Any] = {}
    own: dict[str, bool] = {}
    for field_id in field_ids:
        written, value, _ = field_value_at(work, card, field_id, time_key)
        values[field_id] = value if written else None
        own[field_id] = (time_key or INITIAL_VALUE_KEY) in (history.get(field_id) or {})
    return {"exists": True, "kind": kind, "id": card.get("id"), "at": time_key, "values": values, "own": own}


def proposal_base(package: str | Path, kind: str, target: Mapping[str, Any]) -> dict[str, Any]:
    """Capture the target's current state at proposal time, never at adoption."""
    work = load_work(package)
    if kind.startswith("text."):
        chapter_id = str(target["chapter_id"])
        chapter = next((item for item in work.get("chapters", []) if item.get("id") == chapter_id), None)
        if chapter is None:
            return {"exists": False, "chapter_id": chapter_id}
        return {"exists": True, "chapter_id": chapter_id, "text": chapter.get("text", "")}
    if kind in OUTLINE_KINDS:
        collection, key = OUTLINE_KINDS[kind]
        owner_id = str(target[key])
        owner = next((item for item in work.get(collection, []) if item.get("id") == owner_id), None)
        if owner is None:
            return {"exists": False, key: owner_id, "outline": None}
        return {"exists": True, key: owner_id, "outline": str(owner.get("outline", ""))}
    if kind == "card.description":
        actual_kind, card = resolve_target(work, target.get("id"))
        if actual_kind == "plan.node":
            raise InvalidTarget("这个 id 是计划节点，不能作为设定卡描述目标")
        supplied_kind = target.get("kind")
        if supplied_kind is not None and supplied_kind != actual_kind:
            raise InvalidTarget(
                f"target.kind 与 id 不一致：id 是 {actual_kind}，但你传的是 {supplied_kind}；target.kind 必须是 concept 或 relation"
            )
        at = target.get("at")
        description = (card.get("description", "") if at is None
                       else version_at(work, card, str(at))["text"])
        return {"exists": True, "kind": actual_kind, "id": target.get("id"),
                "description": description, "at": at}
    if kind == "time.point.rename":
        node = next((n for n in work.get("timeNodes", []) if n.get("id") == target.get("id")), None)
        return {"exists": node is not None, "title": node.get("title") if node else None, "description": node.get("description") if node else None}
    if kind == "time.point.move":
        node = next((n for n in work.get("timeNodes", []) if n.get("id") == target.get("id")), None)
        if node is None:
            return {"exists": False, "parent_id": None, "after_id": None}
        siblings = [n for n in work.get("timeNodes", []) if n.get("parentId") == node.get("parentId")]
        siblings.sort(key=lambda n: n.get("position", 0))
        index = siblings.index(node)
        after_id = siblings[index - 1].get("id") if index > 0 else None
        return {"exists": True, "parent_id": node.get("parentId"), "after_id": after_id}
    if kind == "time.point.remove":
        node = next((n for n in work.get("timeNodes", []) if n.get("id") == target.get("id")), None)
        # `isGroup`：删的是不是文件夹（单 18 fe 报的后端那一处，合同 `contracts/proposal-payloads.json` 的 `bases`）。~~只记 {exists, title}~~：采纳以后
        # 文件夹没了，前端只能问现在的书，类名从「时间分组删除」退回「时间点删除」。这一格之前记下的老条目没有它，读的那一侧照旧问书。
        return {"exists": node is not None, "title": node.get("title") if node else None,
                "isGroup": node is not None and node.get("kind") == "folder"}
    if kind == "card.existence":
        actual_kind, card = resolve_target(work, target.get("id"))
        if actual_kind == "plan.node": raise InvalidTarget("card existence target must be a card")
        return {"exists": True, "kind": actual_kind, "id": target.get("id"), "exists_from": card.get("existsFrom"), "exists_until": card.get("existsUntil")}
    if kind == "time.point.add":
        siblings = [n for n in work.get("timeNodes", []) if n.get("parentId") == target.get("parent_id")]
        siblings.sort(key=lambda n: n.get("position", 0))
        return {"siblings": [{"id": n.get("id"), "title": n.get("title", "")} for n in siblings]}
    if kind == "plan.node.body":
        actual_kind, node = resolve_target(work, target.get("id"))
        if actual_kind != "plan.node":
            raise InvalidTarget(f"target.type 与 id 不一致：id 是 {actual_kind}，但你传的是 plan.node")
        supplied_type = target.get("type")
        if supplied_type is not None and supplied_type != "plan.node":
            raise InvalidTarget(f"target.type 与 id 不一致：id 是 plan.node，但你传的是 {supplied_type}")
        return {"exists": True, "id": target.get("id"), "body": node.get("body", "")}
    if kind == "plan.node.add":
        siblings = [n for n in work.get("nodes", []) if n.get("lineId") == target.get("line_id") and n.get("parentId") == target.get("parent_id")]
        siblings.sort(key=lambda n: n.get("position", 0))
        return {"siblings": [{"id": n.get("id"), "title": n.get("title", "")} for n in siblings]}
    if kind == "plan.node.remove":
        node = next((n for n in work.get("nodes", []) if n.get("id") == target.get("id")), None)
        if node is None:
            return {"exists": False, "id": target.get("id"), "title": None, "descendants": [], "text_ref_count": 0}
        descendants: list[dict[str, Any]] = []
        pending = [str(node.get("id"))]
        while pending:
            parent = pending.pop(0)
            children = sorted((n for n in work.get("nodes", []) if n.get("parentId") == parent), key=lambda n: (n.get("position", 0), str(n.get("id"))))
            for child in children:
                descendants.append({"id": child.get("id"), "title": child.get("title", "")})
                pending.append(str(child.get("id")))
        doomed = {str(node.get("id")), *(str(item["id"]) for item in descendants)}
        ref_count = sum(1 for item in work.get("nodes", []) if str(item.get("id")) in doomed for _ in item.get("textRefs", []))
        return {"exists": True, "id": node.get("id"), "title": node.get("title", ""), "descendants": descendants, "text_ref_count": ref_count}
    if kind == "plan.node.move":
        # 记提议那一刻节点在哪（哪条线、哪个上级底下、排在谁后面）：前端拿它判「作者后来挪过没有」。
        place = plan_node_place(work, target.get("id"))
        if place is None:
            return {"exists": False, "line_id": None, "parent_id": None, "after_id": None}
        return {"exists": True, **place}
    if kind == "plan.node.fields":
        node = next((n for n in work.get("nodes", []) if n.get("id") == target.get("id")), None)
        if node is None:
            return {"exists": False, "title": None, "timePointId": None, "values": {}}
        # `values`：提议那一刻节点上的字段值（整份，C2 B 步），live 画「旧的划掉」、判「作者后来改过没有」用。
        return {"exists": True, "title": node.get("title", ""), "timePointId": node.get("timePointId"), "values": dict(node.get("fieldValues") or {})}
    if kind == "story_line.settings":
        line = next((item for item in work.get("lines", []) if item.get("id") == target.get("id")), None)
        if line is None:
            return {"exists": False, "title": None, "description": None, "fields": []}
        return {"exists": True, "title": line.get("title", ""), "description": line.get("description", ""), "fields": list(line.get("fields") or [])}
    if kind in TEXT_REF_KINDS:
        # 对应正文：节点叫什么、加的时候它已经有哪几段；改 / 删的时候那一段现在的样子和它排第几（撤回删除照它放回原位）。
        node = next((n for n in work.get("nodes", []) if n.get("id") == target.get("node_id")), None)
        if node is None:
            return {"exists": False, "node_id": target.get("node_id"), "title": None}
        refs = node.get("textRefs", [])
        held = {"exists": True, "node_id": node.get("id"), "title": node.get("title", "")}
        if kind == "plan.node.ref.add":
            return {**held, "ref_ids": [ref.get("id") for ref in refs]}
        ref = next((one for one in refs if one.get("id") == target.get("ref_id")), None)
        if ref is None:
            return {**held, "exists": False, "ref_id": target.get("ref_id")}
        start, end = ref.get("from") or {}, ref.get("to") or {}
        return {
            **held, "ref_id": ref.get("id"), "position": ref.get("position", 0),
            "from_chapter_id": start.get("chapterId"), "from_beat_id": start.get("beatId"),
            "to_chapter_id": end.get("chapterId"), "to_beat_id": end.get("beatId"), "time_point_id": ref.get("timePointId"),
        }
    if kind == "relation.add":
        a_id, b_id = target.get("a_id"), target.get("b_id")
        concepts = {str(item.get("id")): item for item in work.get("concepts", [])}
        if a_id not in concepts or b_id not in concepts:
            raise InvalidTarget("关系两端必须是已存在的概念卡 id")
        if a_id == b_id:
            raise InvalidTarget("关系两端不能是同一张概念卡")
        return {"a_id": a_id, "a_title": concepts[a_id].get("title", ""), "b_id": b_id, "b_title": concepts[b_id].get("title", "")}
    if kind == "card.remove":
        return concept_remove_base(work, target.get("id"))
    if kind == "relation.remove":
        relation = next((r for r in work.get("relations", []) if r.get("id") == target.get("id")), None)
        if relation is None:
            return {"exists": False, "id": target.get("id")}
        # 新记的总带 `value`（空也带）：前端拿「有没有 `value` 这个键」分辨迁移前记的老提议（那时 `type` 是线上的字）。
        return {"exists": True, "id": relation.get("id"), "a_id": relation.get("aId"), "b_id": relation.get("bId"), "type": relation.get("type", ""), "value": relation.get("value", ""), "description": relation.get("description", "")}
    if kind == "card.field_values":
        actual_kind, card = resolve_target(work, target.get("id"))
        if actual_kind == "plan.node":
            raise InvalidTarget("这个 id 是计划节点，不是设定卡")
        return card_field_values_base(work, actual_kind, card, target.get("at"), list(target.get("fields") or []))
    if kind == "card.fields":
        actual_kind, card = resolve_target(work, target.get("id"))
        if actual_kind == "plan.node":
            raise InvalidTarget("这个 id 是计划节点，不是设定卡")
        held = {"exists": True, "kind": actual_kind, "id": target.get("id"), "cardType": card.get("type", ""), "description": card.get("description", ""), "aliases": list(card.get("aliases") or [])}
        # E 单：改名、两端、方向那几格也记下提议那一刻的样子（判定比现值 vs base，同分类、值）。
        if actual_kind == "relation":
            return {**held, "value": card.get("value", ""), "aId": card.get("aId"), "bId": card.get("bId"), "directed": bool(card.get("directed", False))}
        return {**held, "title": card.get("title", "")}
    return {"target": dict(target)}
