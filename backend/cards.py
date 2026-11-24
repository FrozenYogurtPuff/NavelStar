"""Persistence and shared temporal writes for concept and relation cards."""
from __future__ import annotations

import json
import re
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Literal

from . import card_categories, field_templates, tombstone_more
from .aggregate import aggregate_assembler, cascade_registry
from .manuscript import DuplicateIdError
from .projection import standing_at
from .storage import NotFoundError, PackageError, closed_after, load_work, open_package

CardKind = Literal["concept", "relation"]

_ULID = re.compile(r"^[0-9A-HJKMNP-TV-Z]{26}$")
_CARD_TABLES: dict[CardKind, str] = {"concept": "concept", "relation": "relation"}
_ID_TABLES = (
    "volume",
    "chapter",
    "beat",
    "time_node",
    "story_line",
    "plan_node",
    "text_ref",
    "material",
    "concept",
    "relation",
)


class CardConstraintError(PackageError):
    """A card write violates a card-specific invariant."""


class CardTimePointGoneError(PackageError):
    """卡描述要写进的那个时间点，书里已经没有了（EXP-BATCH8 单 26 · R6）：作者停在这个时间点上打字，别处（AI）把时间点删了。
    `app.py` 回 404 `time_point_not_found`，跟卡不在的 `not_found` 分开：前端要说「这个时间点不在书里了」，别说成卡不在了。
    时间点在、但是个文件夹的，照旧是 `CardConstraintError`（422，那是填错了，不是被删了）。"""


@contextmanager
def _write_package(package_path: str | Path) -> Iterator[sqlite3.Connection]:
    with open_package(package_path) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            yield conn
        except BaseException:
            conn.rollback()
            raise
        else:
            conn.commit()


def _table(kind: CardKind) -> str:
    try:
        return _CARD_TABLES[kind]
    except KeyError as exc:
        raise CardConstraintError("card kind must be concept or relation") from exc


def _require_ulid(card_id: str) -> None:
    if not _ULID.fullmatch(card_id):
        raise CardConstraintError("card id must be a ULID")


def _ensure_unique_id(conn: sqlite3.Connection, card_id: str) -> None:
    for table in _ID_TABLES:
        if conn.execute(f"SELECT 1 FROM {table} WHERE id=?", (card_id,)).fetchone():
            raise DuplicateIdError("id already exists")


def _require_card(conn: sqlite3.Connection, kind: CardKind, card_id: str) -> None:
    if conn.execute(f"SELECT 1 FROM {_table(kind)} WHERE id=?", (card_id,)).fetchone() is None:
        raise NotFoundError("no such card")


def _require_concept(conn: sqlite3.Connection, concept_id: str) -> None:
    if conn.execute("SELECT 1 FROM concept WHERE id=?", (concept_id,)).fetchone() is None:
        raise CardConstraintError("relation endpoints must name existing concepts")


def _require_time_point(conn: sqlite3.Connection, time_point_id: str) -> None:
    row = conn.execute("SELECT kind FROM time_node WHERE id=?", (time_point_id,)).fetchone()
    if row is None or row["kind"] != "point":
        raise CardConstraintError("card time reference must name a time point")


def point_order(conn: sqlite3.Connection) -> list[str]:
    """这本书里的时间点按时间轴先后（树的前序，分组不算；同 `projection.point_ranks`）。挪时间点前后各量一次，比在场区间颠没颠倒（`timeline`）。"""
    rows = conn.execute(
        """
        WITH RECURSIVE ordered(id, parent_id, position, path) AS (
          SELECT id, parent_id, position, printf('%08d', position)
          FROM time_node WHERE parent_id IS NULL
          UNION ALL
          SELECT n.id, n.parent_id, n.position,
                 ordered.path || '.' || printf('%08d', n.position)
          FROM time_node n JOIN ordered ON n.parent_id=ordered.id
        )
        SELECT id FROM ordered JOIN time_node USING(id)
        WHERE time_node.kind='point' ORDER BY path, id
        """
    ).fetchall()
    return [str(row["id"]) for row in rows]


def _point_rank(conn: sqlite3.Connection, time_point_id: str) -> int:
    try:
        return point_order(conn).index(time_point_id)
    except ValueError as exc:
        raise CardConstraintError("card time reference must name a time point") from exc


def _bump_revision(conn: sqlite3.Connection) -> int:
    conn.execute("UPDATE work SET revision=revision+1 WHERE id=1")
    row = conn.execute("SELECT revision FROM work WHERE id=1").fetchone()
    if row is None:
        raise PackageError("package has no work record")
    return int(row[0])


def create_concept(package_path: str | Path, data: dict[str, Any]) -> dict[str, int]:
    card_id = data["id"]
    _require_ulid(card_id)
    card_type = data.get("type", "")
    card_categories.require_card_type(card_type)
    existence = {key: data[key] for key in ("existsFrom", "existsUntil") if key in data and data[key] is not None}
    with _write_package(package_path) as conn:
        _ensure_unique_id(conn, card_id)
        conn.execute(
            "INSERT INTO concept(id,title,type,description) VALUES(?,?,?,?)",
            (card_id, data["title"], card_type, data.get("description", "")),
        )
        card_categories.ensure(conn, "concept", card_type)
        _write_field_values(conn, "concept", card_id, card_type, None, data.get("fieldValues") or {}, [])
        if existence:
            _set_card_existence_conn(conn, "concept", card_id, existence)
        revision = _bump_revision(conn)
    return {"revision": revision}


def create_relation(package_path: str | Path, data: dict[str, Any]) -> dict[str, int]:
    """关系卡：`type` 是分类（卡上的小标签，可空），`value` 是关系线上的字（「怀疑」，可空）。"""
    card_id = data["id"]
    _require_ulid(card_id)
    card_type = data.get("type", "")
    card_categories.require_card_type(card_type)
    with _write_package(package_path) as conn:
        _ensure_unique_id(conn, card_id)
        _require_concept(conn, data["aId"])
        _require_concept(conn, data["bId"])
        if data["aId"] == data["bId"]:
            raise CardConstraintError("relation endpoints must be different concepts")
        conn.execute(
            "INSERT INTO relation(id,a_id,b_id,type,value,directed,description) VALUES(?,?,?,?,?,?,?)",
            (
                card_id,
                data["aId"],
                data["bId"],
                card_type,
                data.get("value", ""),
                int(data["directed"]),
                data.get("description", ""),
            ),
        )
        card_categories.ensure(conn, "relation", card_type)
        _write_field_values(conn, "relation", card_id, card_type, None, data.get("fieldValues") or {}, [])
        revision = _bump_revision(conn)
    return {"revision": revision}


def update_concept(
    package_path: str | Path, card_id: str, changes: dict[str, Any]
) -> dict[str, int]:
    return _update_card_fields(package_path, "concept", card_id, changes)


def update_relation(
    package_path: str | Path, card_id: str, changes: dict[str, Any]
) -> dict[str, int]:
    return _update_card_fields(package_path, "relation", card_id, changes)


def _update_card_fields(
    package_path: str | Path, kind: CardKind, card_id: str, changes: dict[str, Any]
) -> dict[str, int]:
    columns = (
        {"title": "title", "type": "type", "aliases": "aliases_json"}
        if kind == "concept"
        else {"aId": "a_id", "bId": "b_id", "type": "type", "value": "value", "directed": "directed", "aliases": "aliases_json"}
    )
    if "aliases" in changes:
        aliases = changes["aliases"]
        if any(not isinstance(alias, str) or not alias.strip() for alias in aliases):
            raise CardConstraintError("aliases must be non-empty strings")
        changes["aliases"] = list(dict.fromkeys(alias.strip() for alias in aliases))
    if "type" in changes:
        card_categories.require_card_type(changes["type"])
    assignments = [f"{column}=?" for key, column in columns.items() if key in changes]
    values = []
    for key in columns:
        if key not in changes:
            continue
        value = changes[key]
        if key == "aliases":
            value = json.dumps(value, ensure_ascii=False)
        elif key == "directed":
            value = int(value)
        values.append(value)
    if not assignments:
        raise CardConstraintError("card update is empty")
    with _write_package(package_path) as conn:
        _require_card(conn, kind, card_id)
        old_type = card_categories.card_types(conn, kind, [card_id])[0]
        if kind == "relation":
            row = conn.execute("SELECT a_id,b_id FROM relation WHERE id=?", (card_id,)).fetchone()
            assert row is not None
            a_id = changes.get("aId", row["a_id"])
            b_id = changes.get("bId", row["b_id"])
            _require_concept(conn, a_id)
            _require_concept(conn, b_id)
            if a_id == b_id:
                raise CardConstraintError("relation endpoints must be different concepts")
        conn.execute(
            f"UPDATE {_table(kind)} SET {', '.join(assignments)} WHERE id=?",
            (*values, card_id),
        )
        if "type" in changes and changes["type"] != old_type:
            # 换分类：新名字不在清单里就加；旧分类因此再没有卡、又没写模板，就从清单拿掉（同一个事务）。字段值先按旧分类的字段表
            # 搬（prune 可能把旧分类拿掉，但它有字段就不会被拿掉）。
            card_categories.ensure(conn, kind, changes["type"])
            carry_field_values(conn, kind, card_id, old_type, changes["type"])
            card_categories.prune(conn, kind, old_type)
        revision = _bump_revision(conn)
    return {"revision": revision}


def write_card_text(
    package_path: str | Path,
    kind: CardKind,
    card_id: str,
    *,
    time_point_id: str | None,
    text: str,
) -> dict[str, int]:
    """Write initial text or replace one whole time-point snapshot."""
    with _write_package(package_path) as conn:
        _require_card(conn, kind, card_id)
        if time_point_id is None:
            conn.execute(f"UPDATE {_table(kind)} SET description=? WHERE id=?", (text, card_id))
        else:
            # 时间点书里没有了单独说（EXP-BATCH8 单 26 · R6）：~~一律走 `_require_time_point` 的 422 `constraint_violated`~~——前端只认 404 才把
            # 这一笔扔掉、把字摆出来，422 走通用失败：横条收不掉、重试又 422。先查卡、后查时间点（两样都不在时说卡不在）；是文件夹的照旧 422。
            # `_require_time_point` 不动：字段值、出场区间那几处还靠它回 422。
            if conn.execute("SELECT 1 FROM time_node WHERE id=?", (time_point_id,)).fetchone() is None:
                raise CardTimePointGoneError("这个时间点已经不在书里了")
            _require_time_point(conn, time_point_id)
            conn.execute(
                """
                INSERT INTO card_snapshot(card_id,card_kind,time_point_id,text)
                VALUES(?,?,?,?)
                ON CONFLICT(card_id,card_kind,time_point_id) DO UPDATE SET text=excluded.text
                """,
                (card_id, kind, time_point_id, text),
            )
        revision = _bump_revision(conn)
    return {"revision": revision}


# ---------------------------------------------------------------------------
# 卡上的字段值（C2，作者 10-10）：随时间变，同描述快照
# ---------------------------------------------------------------------------


def _set_field_value(conn: sqlite3.Connection, kind: CardKind, card_id: str, field_id: str, time_key: str, value: Any) -> None:
    """写一格：最初那一份写空值就是删掉那一行（没填）；某个时间点写空值要留一行（「从这一刻起清掉」，不然会接着用前面的值）。"""
    key = (card_id, kind, field_id, time_key)
    if time_key == "" and field_templates.is_empty(value):
        conn.execute("DELETE FROM card_field_value WHERE card_id=? AND card_kind=? AND field_id=? AND time_point_id=?", key)
        return
    conn.execute(
        """
        INSERT INTO card_field_value(card_id,card_kind,field_id,time_point_id,value_json) VALUES(?,?,?,?,?)
        ON CONFLICT(card_id,card_kind,field_id,time_point_id) DO UPDATE SET value_json=excluded.value_json
        """,
        (*key, json.dumps(value, ensure_ascii=False)),
    )


def _write_field_values(
    conn: sqlite3.Connection, kind: CardKind, card_id: str, card_type: str, time_point_id: str | None,
    values: dict[str, Any], unset: list[str],
) -> None:
    """按卡**现在的分类**的字段表校验 `values`（字段 id → 值）再写进 `time_point_id` 那一刻（None = 最初那一份）；`unset` 里的字段删掉
    那一刻自己的一行（回到接着用前面的值）。"""
    if not values and not unset:
        return
    if time_point_id is not None:
        _require_time_point(conn, time_point_id)
    fields = card_categories.fields_of(conn, kind, card_type)
    try:
        normalized = field_templates.normalize_values(fields, values)
    except field_templates.FieldValueError as exc:
        raise CardConstraintError(str(exc)) from exc
    time_key = time_point_id or ""
    for field_id in unset:
        if field_id in normalized:
            raise CardConstraintError("a field cannot be both written and unset")
        conn.execute(
            "DELETE FROM card_field_value WHERE card_id=? AND card_kind=? AND field_id=? AND time_point_id=?",
            (card_id, kind, field_id, time_key),
        )
    for field_id, value in normalized.items():
        _set_field_value(conn, kind, card_id, field_id, time_key, value)


def write_card_field_values(
    package_path: str | Path, kind: CardKind, card_id: str, *, time_point_id: str | None,
    values: dict[str, Any], unset: list[str] | None = None,
) -> dict[str, int]:
    """`PUT /cards/{kind}/{id}/field-values`：从 `time_point_id` 那一刻起改几格（None = 最初那一份），`unset` 撤掉那一刻自己的几格。"""
    if not values and not unset:
        raise CardConstraintError("field value update is empty")
    with _write_package(package_path) as conn:
        _require_card(conn, kind, card_id)
        card_type = card_categories.card_types(conn, kind, [card_id])[0]
        _write_field_values(conn, kind, card_id, card_type, time_point_id, values, list(unset or []))
        revision = _bump_revision(conn)
    return {"revision": revision}


def _carried_value(old_field: dict[str, Any], new_field: dict[str, Any], value: Any) -> Any:
    """同名同类型的字段之间搬一个值：单选 / 多选按选项文字（空白折叠）换成新字段的选项 id；对不上的单选成空、多选丢掉那一项。"""
    if old_field["type"] == "text":
        return value
    labels = {str(option["id"]): field_templates.fold(str(option["label"])) for option in old_field.get("options", [])}
    targets = {field_templates.fold(str(option["label"])): str(option["id"]) for option in new_field.get("options", [])}
    if old_field["type"] == "single":
        return targets.get(labels.get(value, "")) if isinstance(value, str) else None
    chosen = {targets[labels[item]] for item in value if item in labels and labels[item] in targets} if isinstance(value, list) else set()
    return [str(option["id"]) for option in new_field.get("options", []) if str(option["id"]) in chosen]


def carry_field_values(conn: sqlite3.Connection, kind: CardKind, card_id: str, old_type: str, new_type: str) -> None:
    """换分类时搬字段值（spec「二、换分类」）：新分类里**同名（空白折叠）且同类型**的字段，旧字段在各个时间点的值抄过去（新字段原有的
    那几行先删）。旧字段的值**一行都不删**：不在新分类里的那几格留着、不显示，换回原分类又出现（换回去也是走这一条，把这边改过的
    搬回去）。"""
    old_fields = card_categories.fields_of(conn, kind, old_type)
    new_fields = card_categories.fields_of(conn, kind, new_type)
    new_by_name = {field_templates.fold(str(field["name"])): field for field in new_fields}
    for old_field in old_fields:
        new_field = new_by_name.get(field_templates.fold(str(old_field["name"])))
        if new_field is None or new_field["type"] != old_field["type"] or new_field["id"] == old_field["id"]:
            continue
        rows = conn.execute(
            "SELECT time_point_id, value_json FROM card_field_value WHERE card_id=? AND card_kind=? AND field_id=?",
            (card_id, kind, str(old_field["id"])),
        ).fetchall()
        conn.execute(
            "DELETE FROM card_field_value WHERE card_id=? AND card_kind=? AND field_id=?", (card_id, kind, str(new_field["id"]))
        )
        for row in rows:
            value = _carried_value(old_field, new_field, json.loads(row["value_json"]))
            _set_field_value(conn, kind, card_id, str(new_field["id"]), str(row["time_point_id"]), value)


def delete_card_snapshot(
    package_path: str | Path, kind: CardKind, card_id: str, time_point_id: str, *, tombstone: bool = False
) -> dict[str, Any]:
    with _write_package(package_path) as conn:
        _require_card(conn, kind, card_id)
        target = json.dumps([kind, card_id, time_point_id])
        has_one = conn.execute("SELECT 1 FROM card_snapshot WHERE card_id=? AND card_kind=? AND time_point_id=?",
                               (card_id, kind, time_point_id)).fetchone() is not None
        payload = tombstone_more.capture(conn, "cardVersionClear", target) if tombstone and has_one else None  # 单 31 第一步 ①
        cursor = conn.execute(
            "DELETE FROM card_snapshot WHERE card_id=? AND card_kind=? AND time_point_id=?",
            (card_id, kind, time_point_id),
        )
        if cursor.rowcount == 0:
            raise NotFoundError("no such card snapshot")
        revision = _bump_revision(conn)
    return tombstone_more.attach(package_path, {"revision": revision}, "cardVersionClear", target, payload)


def _set_card_existence_conn(
    conn: sqlite3.Connection,
    kind: CardKind,
    card_id: str,
    changes: dict[str, Any],
) -> None:
    """在给定的写事务里写一张卡的在场区间（不提交、不 bump）。`create_concept` 采纳建卡带登场 / 退场时与 `set_card_existence` 共用。"""
    present = [key for key in ("existsFrom", "existsUntil") if key in changes]
    if not present:
        raise CardConstraintError("card existence update is empty")
    _require_card(conn, kind, card_id)
    row = conn.execute(
        f"SELECT exists_from,exists_until FROM {_table(kind)} WHERE id=?", (card_id,)
    ).fetchone()
    assert row is not None
    exists_from = changes.get("existsFrom", row["exists_from"])
    exists_until = changes.get("existsUntil", row["exists_until"])
    for point_id in (exists_from, exists_until):
        if point_id is not None:
            _require_time_point(conn, point_id)
    if (
        exists_from is not None
        and exists_until is not None
        and _point_rank(conn, exists_from) > _point_rank(conn, exists_until)
    ):
        raise CardConstraintError("card existence start must not follow its end")
    assignments = ["exists_from=?" if key == "existsFrom" else "exists_until=?" for key in present]
    values = [changes[key] for key in present]
    conn.execute(
        f"UPDATE {_table(kind)} SET {', '.join(assignments)} WHERE id=?",
        (*values, card_id),
    )


def set_card_existence(
    package_path: str | Path,
    kind: CardKind,
    card_id: str,
    changes: dict[str, Any],
) -> dict[str, int]:
    present = [key for key in ("existsFrom", "existsUntil") if key in changes]
    if not present:
        raise CardConstraintError("card existence update is empty")
    with _write_package(package_path) as conn:
        _set_card_existence_conn(conn, kind, card_id, changes)
        revision = _bump_revision(conn)
    return {"revision": revision}


def card_existence_impact(package_path: str | Path, kind: CardKind, card_id: str, exists_from: str | None, exists_until: str | None) -> dict[str, int]:
    work = load_work(package_path)
    card = next((c for c in work.get("concepts" if kind == "concept" else "relations", []) if c.get("id") == card_id), None)
    if card is None:
        raise NotFoundError("no such card")
    for time_id in (exists_from, exists_until):
        if time_id is not None and not any(n.get("id") == time_id and n.get("kind") == "point" for n in work.get("timeNodes", [])):
            raise CardConstraintError("card time reference must name a time point")
    proposed = dict(card)
    proposed["existsFrom"] = exists_from
    proposed["existsUntil"] = exists_until
    snapshots = proposed.get("snapshots", {}) or {}
    count = sum(standing_at(work, proposed, str(snapshot_id)) != "active" for snapshot_id in snapshots)
    return {"snapshotsOutsideRange": count}


def concept_delete_impact(package_path: str | Path, concept_id: str) -> dict[str, int]:
    with open_package(package_path) as conn:
        _require_card(conn, "concept", concept_id)
        count = conn.execute(
            "SELECT COUNT(*) FROM relation WHERE a_id=? OR b_id=?", (concept_id, concept_id)
        ).fetchone()[0]
    return {"relations": int(count)}


def _delete_card_conn(
    conn: sqlite3.Connection, kind: CardKind, card_id: str, *, tombstone: bool = False
) -> tuple[dict[str, Any], dict[str, Any] | None]:
    """在给定的写事务里删一张设定卡（概念卡连带两端的关系卡）：不提交、不 bump、不存墓碑（批量删除那一路，单子 order-batch-delete-be）。
    回（`{"deleted"}`，墓碑那一份或 None：带上删完真被拿掉的那几个分类）。单条口子 `delete_card` 调它再 bump、提交、存墓碑，行为不变。"""
    tombstone_payload: dict[str, Any] | None = None
    _require_card(conn, kind, card_id)
    # 带墓碑删（`?tombstone=1`）：采纳「关系删除」「概念删除」（E 单）时，撤回照墓碑整套放回。删概念卡那一份连带的关系卡也在里面。
    tombstone_kind = "relationRemove" if kind == "relation" else "conceptRemove"
    if tombstone:
        from .tombstone import capture
        tombstone_payload = capture(conn, tombstone_kind, card_id)
    related = (
        [
            row["id"]
            for row in conn.execute(
                "SELECT id FROM relation WHERE a_id=? OR b_id=? ORDER BY id",
                (card_id, card_id),
            )
        ]
        if kind == "concept"
        else []
    )
    snapshot_ids = [card_id, *related]
    marks = ",".join("?" for _ in snapshot_ids)
    # 删之前记下这张卡（删概念时连带被外键删掉的那几条关系）的分类，删完看它们是不是最后一张了。
    doomed_types: list[tuple[CardKind, str]] = [(kind, name) for name in card_categories.card_types(conn, kind, [card_id])]
    doomed_types += [("relation", name) for name in card_categories.card_types(conn, "relation", related)]
    # 带墓碑删：那几个分类删之前的样子（单子 order-be-category-restore），删完看哪几个被拿掉了，那几行记进墓碑、复原照原 id 原位置放回。
    category_rows = card_categories.rows_named(conn, doomed_types) if tombstone_payload is not None else []
    conn.execute(
        f"DELETE FROM card_snapshot WHERE card_kind IN ('concept','relation') AND card_id IN ({marks})",
        snapshot_ids,
    )
    conn.execute(
        f"DELETE FROM card_field_value WHERE card_kind IN ('concept','relation') AND card_id IN ({marks})",
        snapshot_ids,
    )
    conn.execute(f"DELETE FROM {_table(kind)} WHERE id=?", (card_id,))
    for doomed_kind, name in doomed_types:
        card_categories.prune(conn, doomed_kind, name)
    if tombstone_payload is not None:
        # 认的是删完真没了的那几个（同一个事务里看），不另写一份「会不会被拿掉」的判法。一个都没拿掉就不加这一格（同老墓碑）。
        pruned = [
            row for row in category_rows
            if conn.execute("SELECT 1 FROM card_category WHERE id=?", (row["id"],)).fetchone() is None
        ]
        if pruned:
            tombstone_payload["categories"] = pruned
    return {"deleted": [card_id, *related]}, tombstone_payload


def delete_card(
    package_path: str | Path, kind: CardKind, card_id: str, *, tombstone: bool = False
) -> dict[str, Any]:
    tombstone_id: str | None = None
    tombstone_kind = "relationRemove" if kind == "relation" else "conceptRemove"
    with _write_package(package_path) as conn:
        body, tombstone_payload = _delete_card_conn(conn, kind, card_id, tombstone=tombstone)
        revision = _bump_revision(conn)
        if tombstone_payload is not None:
            from .collab import _connect
            from .tombstone import save
            with closed_after(_connect(package_path)) as collab_conn:
                tombstone_id = save(collab_conn, kind=tombstone_kind, target_id=card_id, payload=tombstone_payload)
                collab_conn.commit()
    result = {"revision": revision, **body}
    if tombstone_id is not None:
        result["tombstoneId"] = tombstone_id
    return result


def _load_field_values(conn: sqlite3.Connection) -> dict[tuple[str, str], dict[str, dict[str, Any]]]:
    """每张卡的 `fieldValues`：`{字段 id: {时间点 id 或 "": 值}}`（`""` = 最初那一份）。没写过的卡不在里面。"""
    values: dict[tuple[str, str], dict[str, dict[str, Any]]] = {}
    for row in conn.execute(
        "SELECT card_id,card_kind,field_id,time_point_id,value_json FROM card_field_value "
        "ORDER BY card_kind,card_id,field_id,time_point_id"
    ):
        values.setdefault((row["card_kind"], row["card_id"]), {}).setdefault(row["field_id"], {})[
            row["time_point_id"]
        ] = json.loads(row["value_json"])
    return values


def _load_cards(conn: sqlite3.Connection) -> dict[str, Any]:
    snapshots: dict[tuple[str, str], dict[str, str]] = {}
    for row in conn.execute(
        "SELECT card_id,card_kind,time_point_id,text FROM card_snapshot ORDER BY card_kind,card_id,time_point_id"
    ):
        snapshots.setdefault((row["card_kind"], row["card_id"]), {})[row["time_point_id"]] = row[
            "text"
        ]
    field_values = _load_field_values(conn)
    concepts = [
        {
            "id": row["id"],
            "title": row["title"],
            "type": row["type"],
            "description": row["description"],
            "aliases": json.loads(row["aliases_json"]),
            "snapshots": snapshots.get(("concept", row["id"]), {}),
            "fieldValues": field_values.get(("concept", row["id"]), {}),
            "existsFrom": row["exists_from"],
            "existsUntil": row["exists_until"],
        }
        # Cards have no author-defined position in the schema; this is only a
        # deterministic display order, not persisted story order.
        for row in conn.execute("SELECT * FROM concept ORDER BY title,id")
    ]
    relations = [
        {
            "id": row["id"],
            "aId": row["a_id"],
            "bId": row["b_id"],
            "type": row["type"],
            "value": row["value"],
            "directed": bool(row["directed"]),
            "description": row["description"],
            "aliases": json.loads(row["aliases_json"]),
            "snapshots": snapshots.get(("relation", row["id"]), {}),
            "fieldValues": field_values.get(("relation", row["id"]), {}),
            "existsFrom": row["exists_from"],
            "existsUntil": row["exists_until"],
        }
        # Relations have no persisted author position, so use semantic endpoint
        # titles and the word on the line for display order; ULID is only a final tie-breaker.
        for row in conn.execute(
            """
            SELECT r.*
            FROM relation r
            LEFT JOIN concept a ON a.id=r.a_id
            LEFT JOIN concept b ON b.id=r.b_id
            ORDER BY COALESCE(a.title,''), COALESCE(b.title,''), r.value, r.type, r.id
            """
        )
    ]
    return {"concepts": concepts, "relations": relations}


def card_ids_referencing_time_nodes(
    conn: sqlite3.Connection, time_node_ids: list[str]
) -> list[str]:
    if not time_node_ids:
        return []
    marks = ",".join("?" for _ in time_node_ids)
    rows = conn.execute(
        f"""
        SELECT s.card_kind || ':' || s.card_id AS card_key FROM card_snapshot s
        WHERE s.time_point_id IN ({marks})
          AND ((s.card_kind='concept' AND EXISTS (SELECT 1 FROM concept c WHERE c.id=s.card_id))
            OR (s.card_kind='relation' AND EXISTS (SELECT 1 FROM relation r WHERE r.id=s.card_id)))
        UNION
        SELECT v.card_kind || ':' || v.card_id AS card_key FROM card_field_value v
        WHERE v.time_point_id IN ({marks})
          AND ((v.card_kind='concept' AND EXISTS (SELECT 1 FROM concept c WHERE c.id=v.card_id))
            OR (v.card_kind='relation' AND EXISTS (SELECT 1 FROM relation r WHERE r.id=v.card_id)))
        UNION
        SELECT 'concept:' || id FROM concept
        WHERE exists_from IN ({marks}) OR exists_until IN ({marks})
        UNION
        SELECT 'relation:' || id FROM relation
        WHERE exists_from IN ({marks}) OR exists_until IN ({marks})
        ORDER BY card_key
        """,
        [
            *time_node_ids,
            *time_node_ids,
            *time_node_ids,
            *time_node_ids,
            *time_node_ids,
            *time_node_ids,
        ],
    ).fetchall()
    return [row["card_key"] for row in rows]


def _clear_card_snapshots(conn: sqlite3.Connection, time_node_id: str) -> None:
    conn.execute("DELETE FROM card_snapshot WHERE time_point_id=?", (time_node_id,))


def _clear_card_field_values(conn: sqlite3.Connection, time_node_id: str) -> None:
    """删时间点：卡上在那一刻写的字段值一起删（同描述快照）。最初那一份的键是空串，不会撞上时间点 id。"""
    conn.execute("DELETE FROM card_field_value WHERE time_point_id=?", (time_node_id,))


def _clear_card_existence_bounds(conn: sqlite3.Connection, time_node_id: str) -> None:
    for table in ("concept", "relation"):
        conn.execute(f"UPDATE {table} SET exists_from=NULL WHERE exists_from=?", (time_node_id,))
        conn.execute(f"UPDATE {table} SET exists_until=NULL WHERE exists_until=?", (time_node_id,))


aggregate_assembler.register(_load_cards)
for _action in (_clear_card_snapshots, _clear_card_field_values, _clear_card_existence_bounds):
    cascade_registry.register(_action)
