"""Transactional write use cases for the story-plan tree."""
from __future__ import annotations

import functools
import json
import re
import sqlite3
from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from pathlib import Path
from typing import Any, cast

from . import base_check, field_templates, tombstone_more
from .storage import NotFoundError, PackageError, closed_after, open_package


class DuplicatePlanIdError(PackageError):
    """A frontend-generated plan entity id is already in use."""


class PlanConstraintError(PackageError):
    """A plan write violates a story-plan domain invariant."""


class StructureRuleError(PlanConstraintError):
    """A manuscript structure plan violates a rule; message is a stable reason code."""


class WriteBusyError(PlanConstraintError):
    """The package write lock could not be acquired promptly."""


@contextmanager
def _write_package(package: str | Path) -> Iterator[sqlite3.Connection]:
    """Acquire SQLite's write lock before reading any mutable sibling set."""
    with open_package(package) as conn:
        try:
            conn.execute("PRAGMA busy_timeout=250")
            conn.execute("BEGIN IMMEDIATE")
        except sqlite3.OperationalError as exc:
            if "locked" in str(exc).lower():
                raise WriteBusyError("package is busy; retry the request") from None
            raise
        try:
            yield conn
        except sqlite3.IntegrityError:
            conn.rollback()
            raise PlanConstraintError("write violates a data constraint") from None
        except BaseException:
            conn.rollback()
            raise
        else:
            conn.commit()

_ULID = re.compile(r"^[0-9ABCDEFGHJKMNPQRSTVWXYZ]{26}$")


def _validate_id(value: str) -> str:
    if not _ULID.fullmatch(value):
        raise PlanConstraintError("id must be a ULID")
    return value


def _require(conn: sqlite3.Connection, table: str, entity_id: str, label: str) -> sqlite3.Row:
    row = conn.execute(f"SELECT * FROM {table} WHERE id=?", (entity_id,)).fetchone()
    if row is None:
        raise NotFoundError(f"no such {label}")
    return cast(sqlite3.Row, row)


def _insert_unique(conn: sqlite3.Connection, sql: str, values: tuple[Any, ...]) -> None:
    try:
        conn.execute(sql, values)
    except sqlite3.IntegrityError as exc:
        if "UNIQUE constraint failed" in str(exc):
            raise DuplicatePlanIdError("id already exists") from None
        raise PlanConstraintError("write violates a data constraint") from None


def _bump(conn: sqlite3.Connection) -> int:
    conn.execute("UPDATE work SET revision=revision+1 WHERE id=1")
    return int(conn.execute("SELECT revision FROM work WHERE id=1").fetchone()[0])


def _ordered_ids(
    conn: sqlite3.Connection, table: str, where: str = "1=1", args: tuple[Any, ...] = ()
) -> list[str]:
    return [str(row[0]) for row in conn.execute(
        f"SELECT id FROM {table} WHERE {where} ORDER BY position,id", args
    )]


def _set_order(
    conn: sqlite3.Connection,
    table: str,
    where: str,
    args: tuple[Any, ...],
    ordered_ids: list[str],
) -> None:
    existing = _ordered_ids(conn, table, where, args)
    if len(set(ordered_ids)) != len(ordered_ids) or set(existing) != set(ordered_ids):
        raise PlanConstraintError("order must contain every sibling exactly once")
    # Park only the validated sibling IDs, one row at a time, at unique
    # positions outside the valid range. This works for operations that touch
    # more than one parent group and cannot sweep in a concurrent insertion.
    conn.executemany(
        f"UPDATE {table} SET position=? WHERE id=?",
        [(-index - 1, entity_id) for index, entity_id in enumerate(existing)],
    )
    conn.executemany(
        f"UPDATE {table} SET position=? WHERE id=?",
        [(position, entity_id) for position, entity_id in enumerate(ordered_ids)],
    )


def _insert_at(
    conn: sqlite3.Connection,
    table: str,
    where: str,
    args: tuple[Any, ...],
    entity_id: str,
    position: int,
    insert_sql: str,
    insert_values: tuple[Any, ...],
) -> None:
    siblings = _ordered_ids(conn, table, where, args)
    if not 0 <= position <= len(siblings):
        raise PlanConstraintError("position is outside the sibling insertion range")
    conn.executemany(
        f"UPDATE {table} SET position=? WHERE id=?",
        [(-index - 1, sibling_id) for index, sibling_id in enumerate(siblings)],
    )
    _insert_unique(conn, insert_sql, insert_values)
    siblings.insert(position, entity_id)
    conn.executemany(
        f"UPDATE {table} SET position=? WHERE id=?",
        [(index, sibling_id) for index, sibling_id in enumerate(siblings)],
    )


def _validate_time_point(conn: sqlite3.Connection, value: Any) -> str | None:
    if value is None:
        return None
    time_point_id = str(value)
    time_point = _require(conn, "time_node", time_point_id, "time point")
    if time_point["kind"] != "point":
        raise PlanConstraintError("folders cannot be used as time points")
    return time_point_id


def _validate_point(conn: sqlite3.Connection, point: dict[str, Any]) -> tuple[str, str | None]:
    chapter_id = str(point["chapterId"])
    _require(conn, "chapter", chapter_id, "chapter")
    beat = point.get("beatId")
    beat_id = None if beat is None else str(beat)
    if beat_id is not None:
        row = _require(conn, "beat", beat_id, "beat")
        if row["chapter_id"] != chapter_id:
            raise PlanConstraintError("beat does not belong to endpoint chapter")
    return chapter_id, beat_id


def create_story_line(package: str | Path, data: dict[str, Any]) -> dict[str, int]:
    """建一条线。作用描述、节点模板可以一起带（C2 B 步：采纳「新建故事线」时提议里套好的模板一笔写进来）；不带就是空的。"""
    line_id = _validate_id(str(data["id"]))
    position = int(data["position"])
    fields = field_templates.normalize_template(list(data.get("fields") or []))
    with _write_package(package) as conn:
        field_templates.require_fresh_field_ids(conn, [str(field["id"]) for field in fields], line_id=line_id)
        _insert_at(
            conn, "story_line", "1=1", (), line_id, position,
            "INSERT INTO story_line(id,position,title,color,description,fields) VALUES(?,?,?,?,?,?)",
            (line_id, position, str(data["title"]), str(data["color"]), str(data.get("description") or ""), field_templates.dumps(fields)),
        )
        revision = _bump(conn)
    return {"revision": revision}


# ---------------------------------------------------------------------------
# 故事线的节点模板（C2 B 步）：节点上的值按字段 id 存在 `plan_node.fields_json`，不随时间
# ---------------------------------------------------------------------------


def _line_fields(conn: sqlite3.Connection, line_id: str) -> list[dict[str, Any]]:
    row = conn.execute("SELECT fields FROM story_line WHERE id=?", (line_id,)).fetchone()
    return [] if row is None else field_templates.loads(row["fields"])


def _node_values(conn: sqlite3.Connection) -> list[tuple[str, dict[str, Any]]]:
    """全书每个填了值的节点：`(节点 id, {字段 id: 值})`。删字段 / 删选项数影响、清值都对着全书数（字段 id 全书唯一，挪到别的线上、
    留着不显示的那一格也算）——同卡上那一套不看卡现在在哪个分类。"""
    return [
        (str(row["id"]), field_templates.loads_values(row["fields_json"]))
        for row in conn.execute("SELECT id, fields_json FROM plan_node WHERE fields_json<>'{}' ORDER BY id")
    ]


def _checked_values(fields: list[dict[str, Any]], values: Any) -> dict[str, Any]:
    """一组值按线的模板校验（字段 id → 值；空值照收，交给调用的人决定是清掉还是不存）。不合规矩是 422（`PlanConstraintError`）。"""
    if not isinstance(values, dict):
        raise PlanConstraintError("fieldValues must be an object")
    try:
        return field_templates.normalize_values(fields, values)
    except field_templates.FieldValueError as exc:
        raise PlanConstraintError(str(exc)) from exc


def story_line_fields_impact(package: str | Path, line_id: str, fields: list[dict[str, Any]]) -> dict[str, Any]:
    """`POST /story-lines/{id}/fields-impact`：把这条线的节点模板换成 `fields`，会清掉几个节点上的值（只算不写，删字段 / 删选项的
    确认框用）：`{nodes, fields: [{id, name, nodes}], options: [{fieldId, fieldName, optionId, label, nodes}]}`。字段表本身不合规矩照样
    422（同真去改）。"""
    normalized = field_templates.normalize_template(fields)
    with open_package(package) as conn:
        _require(conn, "story_line", line_id, "story line")
        old = _line_fields(conn, line_id)
        field_templates.require_same_types(old, normalized)
        return field_templates.values_impact(old, normalized, _node_values(conn))


def update_story_line(
    package: str | Path, line_id: str, data: dict[str, Any], base: Mapping[str, Any] | None = None
) -> dict[str, int]:
    """改线名、颜色、作用描述、节点模板。

    节点模板整份换（C2 B 步，同分类的字段表那一套）：同一个字段（同 id）改名、改选项文字，节点上的值不动；不许换类型（422）；删掉的
    字段 / 选项在节点上有值，没带 `dropValues: true` 回 409（`FieldValuesWouldDropError`，带着确认框要的数），带了就在同一个事务里
    一起清掉。
    """
    with _write_package(package) as conn:
        _update_story_line_conn(conn, line_id, data, base)
        revision = _bump(conn)
    return {"revision": revision}


def _update_story_line_conn(
    conn: sqlite3.Connection, line_id: str, data: dict[str, Any], base: Mapping[str, Any] | None = None
) -> None:
    """`update_story_line` 那一笔在给定的写事务里做、不打 revision（采纳 / 撤回「改故事线的设置」那一笔，单子 order-adopt-b5：采纳那一层在同一个事务里
    先比判定读的那一份模板、记下清掉了哪些值，撤回连清掉的值一起写回）。规矩、拒绝的说法同 `update_story_line`。"""
    drop_values = bool(data.get("dropValues"))
    new_fields = field_templates.normalize_template(list(data["fields"])) if data.get("fields") is not None else None
    line = _require(conn, "story_line", line_id, "story line")
    # BASECHECK：线名 / 颜色 / 说明三格收底稿；节点模板（`fields` + `dropValues`）是整份换的那一种，HTTP 这一条不收（采纳那一笔的底稿由
    # `adopt_rest5` 在同一个事务里自己比，单子 order-adopt-b5）。
    base_check.verify(
        base,
        {key: str(data[key]) for key in ("title", "color", "description") if data.get(key) is not None},
        {"title": str(line["title"]), "color": str(line["color"]), "description": str(line["description"])},
    )
    columns: list[str] = []
    values: list[Any] = []
    for key in ("title", "color", "description"):
        if key in data and data[key] is not None:
            columns.append(f"{key}=?")
            values.append(str(data[key]))
    if new_fields is not None:
        old_fields = _line_fields(conn, line_id)
        field_templates.require_same_types(old_fields, new_fields)
        old_ids = {str(field["id"]) for field in old_fields}
        field_templates.require_fresh_field_ids(
            conn, [str(field["id"]) for field in new_fields if str(field["id"]) not in old_ids], line_id=line_id,
        )
        holders = _node_values(conn)
        impact = field_templates.values_impact(old_fields, new_fields, holders)
        if impact["nodes"] and not drop_values:
            raise field_templates.FieldValuesWouldDropError(impact)
        for node_id, node_values in holders:
            kept = field_templates.dropped(old_fields, new_fields, node_values)
            if kept != node_values:
                conn.execute("UPDATE plan_node SET fields_json=? WHERE id=?", (_dumps_values(kept), node_id))
        columns.append("fields=?")
        values.append(field_templates.dumps(new_fields))
    if columns:
        conn.execute(f"UPDATE story_line SET {', '.join(columns)} WHERE id=?", (*values, line_id))


def _node_value(field: Mapping[str, Any] | None, value: Any) -> Any:
    """节点上一格字段值规整成库里存的样子（BASECHECK 比底稿用）：空的就是没有这一格（`None`），多选按选项表排；字段不在模板里了原样。"""
    if field_templates.is_empty(value):
        return None
    if field is None:
        return value
    normalized = field_templates.normalize_value(field, value)
    return None if field_templates.is_empty(normalized) else normalized


def _dumps_values(values: dict[str, Any]) -> str:
    return json.dumps(values, ensure_ascii=False, sort_keys=True)


def reorder_story_lines(package: str | Path, line_ids: list[str]) -> dict[str, int]:
    with _write_package(package) as conn:
        _set_order(conn, "story_line", "1=1", (), line_ids)
        revision = _bump(conn)
    return {"revision": revision}


def place_after(ordered_ids: list[str], item_id: str, after_id: str | None) -> list[str]:
    """一组现在的先后里拿掉 `item_id`、插在 `after_id` 后面（`None` = 最前）的那一整串。`after_id` 不在拿掉之后那一串里（落点没了，含「排在它自己
    后面」）抛 `NotFoundError`。采纳搬到后端第 5 批那几个整组内层共用（单子 order-adopt-b5：整组先后在写事务里现拼，CONTROL 11-27 定）。"""
    rest = [one for one in ordered_ids if one != item_id]
    if after_id is not None and after_id not in rest:
        raise NotFoundError("排在它前面的那一个已经不在这一组里了")
    at = 0 if after_id is None else rest.index(after_id) + 1
    return [*rest[:at], item_id, *rest[at:]]


def move_story_line_after(conn: sqlite3.Connection, line_id: str, after_id: str | None) -> None:
    """挪一条故事线、排在 `after_id` 后面（采纳「挪故事线」那一笔，单子 order-adopt-b5）：收已经开着的写事务、不打 revision。整组先后照**这一刻**
    库里那一份现拼（`place_after`）——~~前端照页面上那一份拼好整组发 `PUT /story-lines/order`~~：读和写之间作者换了别的线的先后，整组照旧那一份
    盖下去、不报错。线不在、落点不在都是 `NotFoundError`。`PUT /story-lines/order` 照旧收整组（`reorder_story_lines`）。"""
    _require(conn, "story_line", line_id, "story line")
    _set_order(conn, "story_line", "1=1", (), place_after(_ordered_ids(conn, "story_line"), line_id, after_id))


def story_line_delete_impact(package: str | Path, line_id: str) -> dict[str, int]:
    with open_package(package) as conn:
        _require(conn, "story_line", line_id, "story line")
        plan_nodes = conn.execute(
            "SELECT COUNT(*) FROM plan_node WHERE line_id = ?", (line_id,)
        ).fetchone()[0]
        text_refs = conn.execute(
            "SELECT COUNT(*) FROM text_ref r JOIN plan_node n ON n.id=r.node_id "
            "WHERE n.line_id=?", (line_id,)
        ).fetchone()[0]
    return {"textRefs": int(text_refs), "planNodes": int(plan_nodes)}


def _delete_story_line_conn(conn: sqlite3.Connection, line_id: str, *, tombstone: bool = False) -> tuple[dict[str, Any], dict[str, Any] | None]:
    """在给定的写事务里删一条故事线（连同它的节点、对应正文）：不提交、不 bump、不存墓碑（批量删除那一路，单子 order-batch-delete-be）。"""
    _require(conn, "story_line", line_id, "story line")
    payload = tombstone_more.capture(conn, "storyLineRemove", line_id) if tombstone else None  # 单 31 第一步 ①
    node_ids = [str(row[0]) for row in conn.execute(
        "SELECT id FROM plan_node WHERE line_id=? ORDER BY position,id", (line_id,)
    )]
    ref_ids = [str(row[0]) for row in conn.execute(
        "SELECT r.id FROM text_ref r JOIN plan_node n ON n.id=r.node_id "
        "WHERE n.line_id=? ORDER BY r.position,r.id", (line_id,)
    )]
    conn.execute("DELETE FROM story_line WHERE id=?", (line_id,))
    _set_order(conn, "story_line", "1=1", (), _ordered_ids(conn, "story_line"))
    return {"deleted": [line_id, *node_ids, *ref_ids]}, payload


def delete_story_line(package: str | Path, line_id: str, *, tombstone: bool = False) -> dict[str, Any]:
    with _write_package(package) as conn:
        body, payload = _delete_story_line_conn(conn, line_id, tombstone=tombstone)
        revision = _bump(conn)
    return tombstone_more.attach(package, {"revision": revision, **body}, "storyLineRemove", line_id, payload)


def validate_plan_node_landing(
    conn: sqlite3.Connection,
    line_id: str,
    parent_id: str | None,
    after_id: str | None,
) -> None:
    """Validate the story-line and sibling group for a plan-node insertion."""
    _require(conn, "story_line", line_id, "story line")
    if parent_id is not None:
        parent = _require(conn, "plan_node", parent_id, "parent node")
        if parent["line_id"] != line_id:
            raise PlanConstraintError("parent and child must belong to the same story line")
    if after_id is not None:
        after = _require(conn, "plan_node", after_id, "previous plan node")
        if after["line_id"] != line_id:
            raise PlanConstraintError("after node and child must belong to the same story line")
        if after["parent_id"] != parent_id:
            raise PlanConstraintError("after node must belong to the same parent")


def create_plan_node(package: str | Path, data: dict[str, Any]) -> dict[str, int]:
    """建一个节点。字段值可以一起带（`fieldValues`，C2 B 步：采纳「新增计划节点」时提议里的值一笔写进来），按那条线的模板校验，
    空的那几格不存。"""
    node_id = _validate_id(str(data["id"]))
    line_id = str(data["lineId"])
    parent_id = data.get("parentId")
    position = int(data["position"])
    with _write_package(package) as conn:
        validate_plan_node_landing(conn, line_id, None if parent_id is None else str(parent_id), None)
        values = {
            key: value for key, value in _checked_values(_line_fields(conn, line_id), data.get("fieldValues") or {}).items()
            if not field_templates.is_empty(value)
        }
        _insert_at(
            conn, "plan_node", "line_id=? AND parent_id IS ?", (line_id, parent_id),
            node_id, position, "INSERT INTO plan_node(id,line_id,parent_id,position,title,body,time_point_id,fields_json) VALUES(?,?,?,?,?,?,?,?)",
            (node_id, line_id, parent_id, position, str(data["title"]),
             str(data.get("body", "")), _validate_time_point(conn, data.get("timePointId")), _dumps_values(values)),
        )
        revision = _bump(conn)
    return {"revision": revision}


def update_plan_node(
    package: str | Path, node_id: str, data: dict[str, Any], base: Mapping[str, Any] | None = None
) -> dict[str, int]:
    """改标题、摘要、时间点、字段值。`fieldValues` 只改给了的那几格（C2 B 步）：每一格的字段得在节点所在那条线的模板里，空值 = 清掉
    那一格；没给的格子（连同挪过线、留着不显示的那几格）原样。

    `base`（BASECHECK）：`{title?, body?, timePointId?, fieldValues?: {字段 id: 改之前的值 | null}}`。字段值按那条线的模板规整了再比（多选按
    选项表排，空值 = 没有这一格）。"""
    with _write_package(package) as conn:
        node = _require(conn, "plan_node", node_id, "plan node")
        if base:
            stored_values = field_templates.loads_values(node["fields_json"])
            fields_by_id = {str(field["id"]): field for field in _line_fields(conn, str(node["line_id"]))}

            check = base_check.Check().cells(
                {key: value for key, value in base.items() if key != "fieldValues"},
                data,
                {"title": node["title"], "body": node["body"], "timePointId": node["time_point_id"]},
            )
            held_values = base.get("fieldValues")
            incoming_values = data.get("fieldValues")
            if isinstance(held_values, dict) and isinstance(incoming_values, dict):
                for field_id in held_values:
                    check.values(
                        "fieldValues", {field_id: held_values[field_id]}, incoming_values, stored_values,
                        functools.partial(_node_value, fields_by_id.get(field_id)),
                    )
            check.done()
        columns = {"title": "title", "body": "body", "timePointId": "time_point_id"}
        keys = [key for key in columns if key in data]
        if keys:
            conn.execute(
                f"UPDATE plan_node SET {', '.join(f'{columns[key]}=?' for key in keys)} WHERE id=?",
                (*(data[key] if key != "timePointId" else _validate_time_point(conn, data[key]) for key in keys), node_id),
            )
        if data.get("fieldValues") is not None:
            changes = _checked_values(_line_fields(conn, str(node["line_id"])), data["fieldValues"])
            merged = field_templates.merge_values(field_templates.loads_values(node["fields_json"]), changes)
            conn.execute("UPDATE plan_node SET fields_json=? WHERE id=?", (_dumps_values(merged), node_id))
        revision = _bump(conn)
    return {"revision": revision}


def reorder_plan_nodes(
    package: str | Path, line_id: str, parent_id: str | None, node_ids: list[str]
) -> dict[str, int]:
    with _write_package(package) as conn:
        _require(conn, "story_line", line_id, "story line")
        if parent_id is not None:
            parent = _require(conn, "plan_node", parent_id, "parent node")
            if parent["line_id"] != line_id:
                raise PlanConstraintError("parent does not belong to the story line")
        _set_order(conn, "plan_node", "line_id=? AND parent_id IS ?", (line_id, parent_id), node_ids)
        revision = _bump(conn)
    return {"revision": revision}


# 挪的那一个先停在这儿：比哪一组的次序（0..n-1）、`_set_order` 停车用的那几个负数（-1..-n）都远，换组途中撞不上
# `UNIQUE(line_id, parent_id, position)` 和顶层那条唯一索引。
_MOVE_PARKING_POSITION = -1_000_000_000


def move_plan_node(
    package: str | Path, node_id: str, line_id: str, parent_id: str | None, after_id: str | None
) -> dict[str, int]:
    """把一个节点**连同整棵子树**挪到 `line_id` 那条线、`parent_id` 底下（`None` = 顶层），排在兄弟 `after_id` 后面（`None` = 排第一个）。

    大纲里的缩进、提级、拖动（移动 + 缩进 / 提级、跨线）都走这一条（CONTROL 10-06）。一个事务里做完：
    - 换线时子孙的 `line_id` 一起换（层级、各自的次序原样）；
    - 原来那一组兄弟、新的那一组兄弟的 `position` 都重排成连续的（同一组里挪就只排那一组）；
    - 对应正文（`text_ref` 挂在节点 id 上）、时间点（节点自己的一格）跟着节点走，一格不动。

    挪了等于没挪（同一个位置）照常成功，revision 照常往前走一格：同 `update_plan_node` 什么都没改、`reorder_plan_nodes` 给原样
    次序，都照常算一笔，前端不用为这一种另认一回。

    拒绝时 `detail` 是给作者看的一句话：节点 / 线不存在是 `NotFoundError`（404，同 PATCH / DELETE `/plan-nodes`），别的是
    `PlanConstraintError`（422）；库里一个字不动（整个事务回滚）。
    """
    with _write_package(package) as conn:
        move_plan_node_in(conn, node_id, line_id, parent_id, after_id)
        revision = _bump(conn)
    return {"revision": revision}


def move_plan_node_in(
    conn: sqlite3.Connection, node_id: str, line_id: str, parent_id: str | None, after_id: str | None
) -> None:
    """`move_plan_node` 那一笔在**已经开着的写事务**里做、不打 revision（采纳「挪计划节点」那一笔，单子 order-adopt-b5：采纳那一层在同一个事务里先比
    判定读的那几格、再挪，对不上整笔回滚）。校验、拒绝的说法同 `move_plan_node`；新的那一组照这一刻库里那一份现拼。"""
    node = conn.execute("SELECT * FROM plan_node WHERE id=?", (node_id,)).fetchone()
    if node is None:
        raise NotFoundError("没有这个节点")
    if conn.execute("SELECT 1 FROM story_line WHERE id=?", (line_id,)).fetchone() is None:
        raise NotFoundError("没有这条故事线")
    subtree = [str(row[0]) for row in conn.execute(
        "WITH RECURSIVE subtree(id) AS (SELECT id FROM plan_node WHERE id=? "
        "UNION ALL SELECT n.id FROM plan_node n JOIN subtree s ON n.parent_id=s.id) "
        "SELECT id FROM subtree", (node_id,)
    )]
    if parent_id is not None:
        # 先认「挪进自己的子树」：那一种连换线也一样不成立，说它比说「不在这条线上」准。
        if parent_id in subtree:
            raise PlanConstraintError("不能挪进它自己或它下面的节点里")
        parent = conn.execute("SELECT line_id FROM plan_node WHERE id=?", (parent_id,)).fetchone()
        if parent is None or parent["line_id"] != line_id:
            raise PlanConstraintError("上级节点不在这条故事线上")
    if after_id is not None:
        if after_id == node_id:
            raise PlanConstraintError("不能排在它自己后面")
        after = conn.execute("SELECT line_id, parent_id FROM plan_node WHERE id=?", (after_id,)).fetchone()
        if after is None or after["line_id"] != line_id or after["parent_id"] != parent_id:
            raise PlanConstraintError("排在它前面的那个节点不在新的那一组兄弟里")

    old_line, old_parent = str(node["line_id"]), node["parent_id"]
    same_group = old_line == line_id and old_parent == parent_id
    conn.execute("UPDATE plan_node SET position=? WHERE id=?", (_MOVE_PARKING_POSITION, node_id))
    conn.execute("UPDATE plan_node SET line_id=?, parent_id=? WHERE id=?", (line_id, parent_id, node_id))
    if old_line != line_id:
        descendants = subtree[1:]
        conn.executemany("UPDATE plan_node SET line_id=? WHERE id=?", [(line_id, one) for one in descendants])
    if not same_group:
        _set_order(
            conn, "plan_node", "line_id=? AND parent_id IS ?", (old_line, old_parent),
            _ordered_ids(conn, "plan_node", "line_id=? AND parent_id IS ?", (old_line, old_parent)),
        )
    siblings = [one for one in _ordered_ids(
        conn, "plan_node", "line_id=? AND parent_id IS ?", (line_id, parent_id)
    ) if one != node_id]
    siblings.insert(0 if after_id is None else siblings.index(after_id) + 1, node_id)
    _set_order(conn, "plan_node", "line_id=? AND parent_id IS ?", (line_id, parent_id), siblings)


def _delete_plan_node_conn(conn: sqlite3.Connection, node_id: str, *, tombstone: bool = False) -> tuple[dict[str, Any], dict[str, Any] | None]:
    """在给定的写事务里删一个计划节点（连同子树、对应正文）：不提交、不 bump、不存墓碑（批量删除那一路，单子 order-batch-delete-be）。"""
    node = _require(conn, "plan_node", node_id, "plan node")
    tombstone_payload: dict[str, Any] | None = None
    if tombstone:
        from .tombstone import capture
        tombstone_payload = capture(conn, "planNodeRemove", node_id)
    doomed = [str(row[0]) for row in conn.execute(
        "WITH RECURSIVE doomed(id) AS (SELECT id FROM plan_node WHERE id=? "
        "UNION ALL SELECT n.id FROM plan_node n JOIN doomed d ON n.parent_id=d.id) "
        "SELECT id FROM doomed", (node_id,)
    )]
    refs = [str(row[0]) for row in conn.execute(
        "WITH RECURSIVE doomed(id) AS (SELECT id FROM plan_node WHERE id=? "
        "UNION ALL SELECT n.id FROM plan_node n JOIN doomed d ON n.parent_id=d.id) "
        "SELECT r.id FROM text_ref r JOIN doomed d ON d.id=r.node_id ORDER BY r.position,r.id",
        (node_id,),
    )]
    conn.execute("DELETE FROM plan_node WHERE id=?", (node_id,))
    siblings = _ordered_ids(
        conn, "plan_node", "line_id=? AND parent_id IS ?", (node["line_id"], node["parent_id"])
    )
    _set_order(conn, "plan_node", "line_id=? AND parent_id IS ?", (node["line_id"], node["parent_id"]), siblings)
    return {"deleted": [*doomed, *refs]}, tombstone_payload


def delete_plan_node(package: str | Path, node_id: str, *, tombstone: bool = False) -> dict[str, Any]:
    tombstone_id: str | None = None
    with _write_package(package) as conn:
        body, tombstone_payload = _delete_plan_node_conn(conn, node_id, tombstone=tombstone)
        revision = _bump(conn)
        if tombstone_payload is not None:
            from .collab import _connect
            from .tombstone import save
            with closed_after(_connect(package)) as collab_conn:
                tombstone_id = save(collab_conn, kind="planNodeRemove", target_id=node_id, payload=tombstone_payload)
                collab_conn.commit()
    result = {"revision": revision, **body}
    if tombstone_id is not None:
        result["tombstoneId"] = tombstone_id
    return result


def create_text_ref(package: str | Path, node_id: str, data: dict[str, Any]) -> dict[str, int]:
    ref_id = _validate_id(str(data["id"]))
    position = int(data["position"])
    with _write_package(package) as conn:
        _require(conn, "plan_node", node_id, "plan node")
        from_chapter, from_beat = _validate_point(conn, data["from"])
        to_chapter, to_beat = _validate_point(conn, data["to"])
        _insert_at(
            conn, "text_ref", "node_id=?", (node_id,), ref_id, position,
            "INSERT INTO text_ref VALUES(?,?,?,?,?,?,?,?)",
            (ref_id, node_id, position, from_chapter, from_beat, to_chapter, to_beat,
             _validate_time_point(conn, data.get("timePointId"))),
        )
        revision = _bump(conn)
    return {"revision": revision}


def _narrative_point(value: Any) -> Any:
    """对应正文的一头规整成 `{chapterId, beatId}`（没写节拍 = `None`），BASECHECK 比底稿用。"""
    if not isinstance(value, Mapping):
        return value
    return {"chapterId": value.get("chapterId"), "beatId": value.get("beatId")}


def update_text_ref(
    package: str | Path, ref_id: str, data: dict[str, Any], base: Mapping[str, Any] | None = None
) -> dict[str, int]:
    """改一处对应正文的起止、时间点。`base`（BASECHECK）：`{from?, to?, timePointId?}` 改之前的那几格。"""
    with _write_package(package) as conn:
        current = _require(conn, "text_ref", ref_id, "text reference")
        base_check.verify(
            base,
            data,
            {
                "from": {"chapterId": current["from_chapter_id"], "beatId": current["from_beat_id"]},
                "to": {"chapterId": current["to_chapter_id"], "beatId": current["to_beat_id"]},
                "timePointId": current["time_point_id"],
            },
            {"from": _narrative_point, "to": _narrative_point},
        )
        start = data.get("from", {"chapterId": current["from_chapter_id"], "beatId": current["from_beat_id"]})
        end = data.get("to", {"chapterId": current["to_chapter_id"], "beatId": current["to_beat_id"]})
        from_chapter, from_beat = _validate_point(conn, start)
        to_chapter, to_beat = _validate_point(conn, end)
        time_point = _validate_time_point(conn, data.get("timePointId", current["time_point_id"]))
        conn.execute(
            "UPDATE text_ref SET from_chapter_id=?,from_beat_id=?,to_chapter_id=?,to_beat_id=?,time_point_id=? WHERE id=?",
            (from_chapter, from_beat, to_chapter, to_beat, time_point, ref_id),
        )
        revision = _bump(conn)
    return {"revision": revision}


def reorder_text_refs(package: str | Path, node_id: str, ref_ids: list[str]) -> dict[str, int]:
    with _write_package(package) as conn:
        _require(conn, "plan_node", node_id, "plan node")
        _set_order(conn, "text_ref", "node_id=?", (node_id,), ref_ids)
        revision = _bump(conn)
    return {"revision": revision}


def delete_text_ref(package: str | Path, ref_id: str, *, tombstone: bool = False) -> dict[str, Any]:
    """删一段对应正文。`tombstone`：采纳「删对应正文」时要（撤回照原样、原 id 放回原位，同 `delete_plan_node`）；作者自己删不要。"""
    tombstone_payload: dict[str, Any] | None = None
    tombstone_id: str | None = None
    with _write_package(package) as conn:
        ref = _require(conn, "text_ref", ref_id, "text reference")
        if tombstone:
            from .tombstone import capture
            tombstone_payload = capture(conn, "planNodeRefRemove", ref_id)
        conn.execute("DELETE FROM text_ref WHERE id=?", (ref_id,))
        siblings = _ordered_ids(conn, "text_ref", "node_id=?", (ref["node_id"],))
        _set_order(conn, "text_ref", "node_id=?", (ref["node_id"],), siblings)
        revision = _bump(conn)
        if tombstone_payload is not None:
            from .collab import _connect
            from .tombstone import save
            with closed_after(_connect(package)) as collab_conn:
                tombstone_id = save(collab_conn, kind="planNodeRefRemove", target_id=ref_id, payload=tombstone_payload)
                collab_conn.commit()
    result: dict[str, Any] = {"revision": revision, "deleted": [ref_id]}
    if tombstone_id is not None:
        result["tombstoneId"] = tombstone_id
    return result
