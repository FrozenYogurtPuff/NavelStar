"""设定卡的分类清单（`card_category`）：名字、正文模板、先后（作者 2026-10-06）。

卡上的分类照旧存名字（`concept.type` / `relation.type`，空串 = 未分类）。这张表就是完整的清单，**没有「卡上有、清单里没有」这种
状态**（作者 10-06 追加：「只要创建了卡片，该分类（若分类中没有）就会添加到分类中」）：

- **自动加**（`ensure`）：建卡、换分类、墓碑复原，卡上写了一个清单里没有的名字，同一个写事务里加进来（模板空，排在同一类最后）；
- **自动删**（`prune`）：删卡、换分类让某个分类在同一类里再没有卡、且模板为空，同一个写事务里从清单拿掉。有模板的留着
  （作者原话「且该分类无预设模板」）；作者手动建的没卡没模板的分类也留着——自动删只在「它最后一张卡没了」那一刻判。
- **撤回删卡放回原样**（`rows_named` / `put_back`，单子 order-be-category-restore）：带墓碑删卡时被自动删掉的那几个分类记进墓碑，
  复原照原 id、原位置放回，不走 `ensure` 那样换新 id、排最后；老墓碑没记的照旧 `ensure`。

套模板（`templated_on_create` / `templated_on_retype`）前后端同一条规矩，只动卡的「最初那一份」正文（`description`），不动各时刻
快照。作者在界面上建卡 / 换分类由前端套好再写；后端只在**记 AI 的提议**时套（`agent_tools`），提议里的正文就是套好的那一份。
"""
from __future__ import annotations

import json
import sqlite3
from collections.abc import Iterator, Mapping, Sequence
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Literal

from . import base_check, field_templates, tombstone_more
from .aggregate import aggregate_assembler
from .storage import NotFoundError, PackageError, new_ulid, open_package

CardKind = Literal["concept", "relation"]
CARD_KINDS: tuple[CardKind, ...] = ("concept", "relation")

# 重排时先停到这一段负数里再写最终的号（同 `database-guidelines.md`「Transactions and sibling reordering」）。
_PARKING = -1_000_000


class CategoryConstraintError(PackageError):
    """分类写入不合规矩：名字空、改了个空、排序给的不是这一类的全部分类。"""


class CategoryConflictError(PackageError):
    """同一类里已经有这个名字的分类。"""


# 改字段表要删有值的格子、没带 `dropValues` 的那一种 409：故事线的节点模板（B 步）同一个，搬进了 `field_templates`；这里照旧认这个名字。
FieldValuesWouldDropError = field_templates.FieldValuesWouldDropError


def _kind(kind: str) -> CardKind:
    if kind == "concept":
        return "concept"
    if kind == "relation":
        return "relation"
    raise CategoryConstraintError("category kind must be concept or relation")


def require_card_type(name: str) -> None:
    """卡上的分类：空串（未分类）或一个名字；只有空白不算名字（清单里会多出一个看不见的分类）。"""
    if name and not name.strip():
        raise CategoryConstraintError("card category must be empty or a name")


def _require_name(name: str) -> str:
    if not name.strip():
        raise CategoryConstraintError("category name must not be empty")
    return name


# ---------------------------------------------------------------------------
# 跟着卡走：写卡的那个事务里调
# ---------------------------------------------------------------------------


def ensure(conn: sqlite3.Connection, kind: CardKind, name: str) -> None:
    """卡上写了 `name` 这个分类：清单里没有就加进来（模板空，排在这一类最后）。空串（未分类）不算分类。"""
    if not name:
        return
    if conn.execute("SELECT 1 FROM card_category WHERE kind=? AND name=?", (kind, name)).fetchone() is not None:
        return
    position = int(conn.execute(
        "SELECT COALESCE(MAX(position), -1) + 1 FROM card_category WHERE kind=?", (kind,)
    ).fetchone()[0])
    conn.execute(
        "INSERT INTO card_category(id, kind, name, template, position) VALUES(?,?,?,'',?)",
        (new_ulid(), kind, name, position),
    )


def prune(conn: sqlite3.Connection, kind: CardKind, name: str) -> None:
    """`name` 这个分类在这一类里刚刚少了一张卡：再没有卡、且模板为空，就从清单拿掉。有模板的留着；有描述、有字段的也留着（C2）。"""
    if not name:
        return
    row = conn.execute("SELECT id, template, description, fields FROM card_category WHERE kind=? AND name=?", (kind, name)).fetchone()
    # 作者在上面写过东西的（模板、描述、字段，C2 起后两样）都留着——同「有模板的留着」。
    if row is None or row["template"] != "" or row["description"] != "" or field_templates.loads(row["fields"]):
        return
    if conn.execute(f"SELECT 1 FROM {kind} WHERE type=? LIMIT 1", (name,)).fetchone() is not None:
        return
    conn.execute("DELETE FROM card_category WHERE id=?", (row["id"],))
    _renumber(conn, kind)


def rows_named(conn: sqlite3.Connection, named: Sequence[tuple[CardKind, str]]) -> list[dict[str, Any]]:
    """这几个（种类，名字）的分类那一行，原样（`SELECT *`），按种类、先后排。删卡带墓碑时删之前读一遍，删完对着看哪几个被 `prune`
    拿掉了（`cards.delete_card`），那几行记进墓碑（单子 order-be-category-restore）。不在清单里的（未分类）没有。"""
    rows: list[dict[str, Any]] = []
    for kind, name in dict.fromkeys(named):
        row = conn.execute("SELECT * FROM card_category WHERE kind=? AND name=?", (kind, name)).fetchone()
        if row is not None:
            rows.append(dict(zip(row.keys(), tuple(row))))
    return sorted(rows, key=lambda row: (str(row["kind"]), int(row["position"])))


def put_back(conn: sqlite3.Connection, row: Mapping[str, Any]) -> str:
    """复原删卡时，把删的那一刻被 `prune` 拿掉的那个分类放回去（单子 order-be-category-restore），回卡最后挂上的那个分类的 id。
    ~~复原只 `ensure`~~：按名字加回来是新 id、排在最后（原来第 2 / 共 4，回来第 4），撤回不是原样。现在：

    - **同一类里已经有同名的分类**（删卡之后作者又建了一个）：认那一个，它一格不动，回它的 id；不再插一个（名字在一类里唯一）。
    - **原 id 被别的分类占了**（名字不同）：同 `ensure`，按名字加一个新的、排在最后，回新的 id。
    - 都不是：墓碑里那一行原样插回（id、名字、模板、描述、字段表……），排回原来的第几个——现在这一类不够那么多个就排最后——
      别的分类照现在的先后往后让一格。

    几个一起放回时调用方按原来的先后从小到大调（`tombstone._put_back_categories`），后放的那一个才落在对的位置上。"""
    kind, name, category_id = _kind(str(row["kind"])), str(row["name"]), str(row["id"])
    same_name = conn.execute("SELECT id FROM card_category WHERE kind=? AND name=?", (kind, name)).fetchone()
    if same_name is not None:
        return str(same_name[0])
    if conn.execute("SELECT 1 FROM card_category WHERE id=?", (category_id,)).fetchone() is not None:
        ensure(conn, kind, name)
        return str(conn.execute("SELECT id FROM card_category WHERE kind=? AND name=?", (kind, name)).fetchone()[0])
    order = [str(item[0]) for item in conn.execute("SELECT id FROM card_category WHERE kind=? ORDER BY position, id", (kind,))]
    order.insert(min(int(row["position"]), len(order)), category_id)
    # 先插在这一类最后一个号后面（`UNIQUE(kind, position)` 不撞），再整类照 `order` 重新编号。墓碑里有、表里已经没有的列不插。
    columns = [column for column in row if column in {str(info[1]) for info in conn.execute("PRAGMA table_info(card_category)")}]
    values = {**{column: row[column] for column in columns}, "position": int(conn.execute(
        "SELECT COALESCE(MAX(position), -1) + 1 FROM card_category WHERE kind=?", (kind,)
    ).fetchone()[0])}
    conn.execute(
        f"INSERT INTO card_category({','.join(values)}) VALUES({','.join('?' for _ in values)})", list(values.values()),
    )
    _renumber(conn, kind, order)
    return category_id


def card_types(conn: sqlite3.Connection, kind: CardKind, card_ids: list[str]) -> list[str]:
    """这几张卡现在的分类（删之前记下，删完拿去 `prune`）。"""
    if not card_ids:
        return []
    marks = ",".join("?" for _ in card_ids)
    return [str(row[0]) for row in conn.execute(f"SELECT DISTINCT type FROM {kind} WHERE id IN ({marks})", card_ids)]


def _renumber(conn: sqlite3.Connection, kind: CardKind, order: list[str] | None = None) -> None:
    """这一类的分类重新编成 0、1、2……：先全部停到负数段，再写最终的号（`UNIQUE(kind, position)` 一步也不撞）。"""
    ids = order if order is not None else [
        str(row[0]) for row in conn.execute("SELECT id FROM card_category WHERE kind=? ORDER BY position, id", (kind,))
    ]
    for index, category_id in enumerate(ids):
        conn.execute("UPDATE card_category SET position=? WHERE id=?", (_PARKING - index, category_id))
    for index, category_id in enumerate(ids):
        conn.execute("UPDATE card_category SET position=? WHERE id=?", (index, category_id))


# ---------------------------------------------------------------------------
# 套模板（前端 `session.changeCardCategory` 同一条规矩）
# ---------------------------------------------------------------------------


def template_of(conn: sqlite3.Connection, kind: CardKind, name: str) -> str:
    if not name:
        return ""
    row = conn.execute("SELECT template FROM card_category WHERE kind=? AND name=?", (kind, name)).fetchone()
    return "" if row is None else str(row["template"])


def fields_of(conn: sqlite3.Connection, kind: CardKind, name: str) -> list[dict[str, Any]]:
    """这一类里叫 `name` 的分类的字段表；未分类、没有这个分类、没写字段都是空表。"""
    if not name:
        return []
    row = conn.execute("SELECT fields FROM card_category WHERE kind=? AND name=?", (kind, name)).fetchone()
    return [] if row is None else field_templates.loads(row["fields"])


def templated_on_create(template: str, description: str) -> str:
    """新建卡：分类有模板、正文空，正文 = 模板。"""
    return template if description == "" and template else description


def templated_on_retype(old_template: str, new_template: str, description: str) -> str | None:
    """换分类：正文为空、或逐字还是旧分类的模板，换成新分类的模板；新分类没有模板、或正文改过，不动（回 `None`）。"""
    if not new_template or new_template == description:
        return None
    if description == "" or description == old_template:
        return new_template
    return None


# ---------------------------------------------------------------------------
# 读
# ---------------------------------------------------------------------------


def _rows(conn: sqlite3.Connection) -> list[dict[str, Any]]:
    """完整清单：概念那一串在前、关系那一串在后，各按作者排的先后。"""
    return [
        {
            "id": row["id"], "kind": row["kind"], "name": row["name"], "template": row["template"], "position": row["position"],
            "description": row["description"], "fields": field_templates.loads(row["fields"]),
        }
        for row in conn.execute(
            "SELECT id, kind, name, template, position, description, fields FROM card_category "
            "ORDER BY CASE kind WHEN 'concept' THEN 0 ELSE 1 END, position, id"
        )
    ]


def _load_card_categories(conn: sqlite3.Connection) -> dict[str, Any]:
    return {"cardCategories": _rows(conn)}


def load_card_categories(package_path: str | Path) -> dict[str, Any]:
    """`GET /card-categories`：只这一格（前端建卡、换分类、删卡之后只读它，不读整本 `/work`）。"""
    with open_package(package_path) as conn:
        return _load_card_categories(conn)


aggregate_assembler.register(_load_card_categories)


# ---------------------------------------------------------------------------
# 作者在「分类」里的四样写入
# ---------------------------------------------------------------------------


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


def _bump_revision(conn: sqlite3.Connection) -> int:
    conn.execute("UPDATE work SET revision=revision+1 WHERE id=1")
    row = conn.execute("SELECT revision FROM work WHERE id=1").fetchone()
    if row is None:
        raise PackageError("package has no work record")
    return int(row[0])


def _require_category(conn: sqlite3.Connection, category_id: str) -> sqlite3.Row:
    row = conn.execute("SELECT id, kind, name, template, description, fields FROM card_category WHERE id=?", (category_id,)).fetchone()
    if row is None:
        raise NotFoundError("no such card category")
    return row


_UNSET = object()


def create_category(
    package_path: str | Path, kind: str, name: str, template: str = "", description: str = "",
    fields: Sequence[Mapping[str, Any]] | None = None, category_id: str | None = None,
    *, after_id: str | None | object = _UNSET,
) -> dict[str, Any]:
    """作者手动建一个分类（往往先写好模板、还没有卡）。没卡也没模板的照样建、留着（作者自己建的）。可以一并带描述、字段表（C2）。

    `category_id`：照这个 id 建（AI 提议新建分类时提议里就铸好了 id，采纳照它建；撤回删分类时照原 id 建回来，同故事线，作者 10-14
    分类工具）。不给照旧由这里铸。给了却已经有这个 id 的分类：422（不是同名那种 409）。

    `after_id`：不给（`_UNSET`）排在这一类最后；给 `None` 排最前、给同类的分类 id 排在它后面——插入与重排在同一个事务里完成
    （ADOPTB2：`card_category.add` 采纳建分类 + 排先后合事务，省掉半个状态的空档）。
    """
    card_kind = _kind(kind)
    _require_name(name)
    if category_id is not None and not category_id.strip():
        raise CategoryConstraintError("category id must not be empty")
    normalized = field_templates.normalize_template(list(fields or []))
    with _write_package(package_path) as conn:
        if conn.execute("SELECT 1 FROM card_category WHERE kind=? AND name=?", (card_kind, name)).fetchone() is not None:
            raise CategoryConflictError("category already exists")
        if category_id is not None and conn.execute("SELECT 1 FROM card_category WHERE id=?", (category_id,)).fetchone() is not None:
            raise CategoryConstraintError("a category with this id already exists")
        order: list[str] | None = None
        slot: int | None = None
        if after_id is not _UNSET:
            order = [
                str(row[0])
                for row in conn.execute("SELECT id FROM card_category WHERE kind=? ORDER BY position, id", (card_kind,))
            ]
            if after_id is None:
                slot = 0
            else:
                after_key = str(after_id)
                if after_key not in order:
                    raise CategoryConstraintError("after category must exist in the same kind")
                slot = order.index(after_key) + 1
        # 照给定的 id 建（AI 提议新建 / 撤回删分类）：撤回删分类时卡上留着的这几格的值是它自己的，不算撞（`restoring`）。新建的那一种字段
        # id 是提议时现铸的，卡上本来就没有值，放过也一样。
        restoring = category_id is not None
        category_id = category_id if category_id is not None else new_ulid()
        _require_fresh_field_ids(conn, category_id, [str(field["id"]) for field in normalized], restoring=restoring)
        position = int(conn.execute(
            "SELECT COALESCE(MAX(position), -1) + 1 FROM card_category WHERE kind=?", (card_kind,)
        ).fetchone()[0])
        conn.execute(
            "INSERT INTO card_category(id, kind, name, template, position, description, fields) VALUES(?,?,?,?,?,?,?)",
            (category_id, card_kind, name, template, position, description, field_templates.dumps(normalized)),
        )
        if order is not None and slot is not None:
            order.insert(slot, category_id)
            _renumber(conn, card_kind, order)
        revision = _bump_revision(conn)
    return {"revision": revision, "id": category_id}


# ---------------------------------------------------------------------------
# 字段表（C2）：改模板不悄悄丢值
# ---------------------------------------------------------------------------


def _require_fresh_field_ids(conn: sqlite3.Connection, category_id: str, field_ids: list[str], *, restoring: bool = False) -> None:
    """新加进这个分类的字段 id 不许在别的分类、故事线的模板里用着、也不许在卡上 / 节点上已经有值（删掉的分类留下的）：值按字段 id 存，
    撞了就会读到别人的值。故事线那一头同一条（`field_templates.require_fresh_field_ids`）。`restoring`：照原 id 建回一个删掉的分类，
    卡上留着的值是它自己的（见 `field_templates.require_fresh_field_ids` 的 `held_values_are_own`）。"""
    field_templates.require_fresh_field_ids(conn, field_ids, category_id=category_id, held_values_are_own=restoring)


def _card_keys_with_value(conn: sqlite3.Connection, field_id: str, option_id: str | None = None) -> set[tuple[str, str]]:
    """有这个字段（`option_id` 给了：值里有这个选项）的**非空**值的卡，连各时间点的历史一起算。"""
    keys: set[tuple[str, str]] = set()
    for row in conn.execute("SELECT card_id, card_kind, value_json FROM card_field_value WHERE field_id=?", (field_id,)):
        value = json.loads(row["value_json"])
        if option_id is None:
            hit = not field_templates.is_empty(value)
        else:
            hit = value == option_id or (isinstance(value, list) and option_id in value)
        if hit:
            keys.add((str(row["card_kind"]), str(row["card_id"])))
    return keys


def _fields_impact(conn: sqlite3.Connection, old: list[dict[str, Any]], new: list[dict[str, Any]]) -> dict[str, Any]:
    removed_fields, removed_options = field_templates.removal(old, new)
    every: set[tuple[str, str]] = set()
    fields = []
    for field in removed_fields:
        keys = _card_keys_with_value(conn, str(field["id"]))
        every |= keys
        if keys:
            fields.append({"id": field["id"], "name": field["name"], "cards": len(keys)})
    options = []
    for field, option in removed_options:
        keys = _card_keys_with_value(conn, str(field["id"]), str(option["id"]))
        every |= keys
        if keys:
            options.append({"fieldId": field["id"], "fieldName": field["name"], "optionId": option["id"], "label": option["label"], "cards": len(keys)})
    return {"cards": len(every), "fields": fields, "options": options}


def fields_impact(package_path: str | Path, category_id: str, fields: Sequence[Mapping[str, Any]]) -> dict[str, Any]:
    """`POST /card-categories/{id}/fields-impact`：把这个分类的字段表换成 `fields`，会清掉几张卡上的值（确认框说
    「N 张卡上有这一格的值，删掉会一起清掉」用）。`cards` 是总张数（同一张卡几格都要清只算一张），`fields` / `options` 逐个列
    有值的那几个。字段表本身不合规矩照样 422（同真去改）。"""
    normalized = field_templates.normalize_template(list(fields))
    with open_package(package_path) as conn:
        row = _require_category(conn, category_id)
        old = field_templates.loads(row["fields"])
        field_templates.require_same_types(old, normalized)
        return _fields_impact(conn, old, normalized)


def _drop_values(conn: sqlite3.Connection, old: list[dict[str, Any]], new: list[dict[str, Any]]) -> None:
    """删掉的字段：它在所有卡上、所有时间点的值一起删。删掉的选项：多选从值里去掉那一项；那一格因此空了（单选就是那一项、多选只剩它）——
    最初那一份那一行删掉（没填），**某个时间点那一行写成这一格的空值**（单选 null、多选 []）。

    同 `cards._set_field_value` 的规矩：时间点那一行写空 = 从这一刻起清掉，没有那一行 = 接着用前面的值。~~时间点那一行也删~~：删掉以后那一刻起
    读回的是更早的值——境界初始「金丹」、t5「元婴」，删掉「元婴」这个选项、作者确认「一起清掉」以后 t5 起读成「金丹」，作者明明改走了的值又成了
    当下的事实，AI 也照它读（EXP-BATCH3 单 11 · T8）。前端 `fieldTemplates.ts` 同一个规矩（合同 `contracts/field-drop.json` 的 `optionDrop`）。"""
    removed_fields, removed_options = field_templates.removal(old, new)
    for field in removed_fields:
        conn.execute("DELETE FROM card_field_value WHERE field_id=?", (str(field["id"]),))
    for field, option in removed_options:
        field_id, option_id = str(field["id"]), str(option["id"])
        rows = conn.execute(
            "SELECT card_id, card_kind, time_point_id, value_json FROM card_field_value WHERE field_id=?", (field_id,)
        ).fetchall()
        for row in rows:
            value = json.loads(row["value_json"])
            key = (row["card_id"], row["card_kind"], field_id, row["time_point_id"])
            if not (value == option_id or (isinstance(value, list) and option_id in value)):
                continue
            kept = [item for item in value if item != option_id] if isinstance(value, list) else []
            if kept:
                conn.execute(
                    "UPDATE card_field_value SET value_json=? WHERE card_id=? AND card_kind=? AND field_id=? AND time_point_id=?",
                    (json.dumps(kept, ensure_ascii=False), *key),
                )
            elif row["time_point_id"] == "":
                conn.execute(
                    "DELETE FROM card_field_value WHERE card_id=? AND card_kind=? AND field_id=? AND time_point_id=?", key
                )
            else:
                conn.execute(
                    "UPDATE card_field_value SET value_json=? WHERE card_id=? AND card_kind=? AND field_id=? AND time_point_id=?",
                    (json.dumps(field_templates.empty_value(field), ensure_ascii=False), *key),
                )


def update_category(
    package_path: str | Path, category_id: str, changes: dict[str, Any], base: Mapping[str, Any] | None = None
) -> dict[str, int]:
    """改名、改模板、改描述、改字段表。**改名一起改**：同一类里分类名是旧名的卡全改成新名（另一类同名的卡不动），同一个事务。

    字段表整份换（C2）：同一个字段（同 id）改名、改选项文字，值不动（值按 id 存）；不许换类型（422）；删掉的字段 / 选项在卡上有值
    （连各时间点的历史），没带 `dropValues: true` 回 409（`FieldValuesWouldDropError`，带着确认框要的数），带了就在同一个事务里
    一起清掉（`_drop_values`）。

    `base`（BASECHECK）：名字 / 模板 / 描述三格改之前的值；字段表（`fields` + `dropValues`）整份换的那一种不收底稿（HTTP 这一条照旧不收；采纳那一笔
    的底稿由 `adopt_rest5` 在同一个事务里自己比，单子 order-adopt-b5）。
    """
    with _write_package(package_path) as conn:
        _update_category_conn(conn, category_id, changes, base)
        revision = _bump_revision(conn)
    return {"revision": revision}


def _update_category_conn(
    conn: sqlite3.Connection, category_id: str, changes: dict[str, Any], base: Mapping[str, Any] | None = None
) -> None:
    """`update_category` 那一笔在给定的写事务里做、不打 revision（采纳 / 撤回「改分类的设置」那一笔，单子 order-adopt-b5：采纳那一层在同一个事务里先比
    判定读的那一份字段表、记下清掉了哪些值、撤回连清掉的值一起写回）。规矩、拒绝的说法同 `update_category`。"""
    drop_values = bool(changes.pop("dropValues", False))
    changes = {key: value for key, value in changes.items() if value is not None}
    if not changes:
        raise CategoryConstraintError("category update is empty")
    name = changes.get("name")
    if name is not None:
        _require_name(name)
    new_fields = field_templates.normalize_template(changes["fields"]) if "fields" in changes else None
    row = _require_category(conn, category_id)
    base_check.verify(
        base,
        {key: changes[key] for key in ("name", "template", "description") if key in changes},
        {"name": row["name"], "template": row["template"], "description": row["description"]},
    )
    kind = _kind(str(row["kind"]))
    old_name = str(row["name"])
    if name is not None and name != old_name:
        clash = conn.execute(
            "SELECT 1 FROM card_category WHERE kind=? AND name=? AND id<>?", (kind, name, category_id)
        ).fetchone()
        if clash is not None:
            raise CategoryConflictError("category already exists")
        conn.execute(f"UPDATE {kind} SET type=? WHERE type=?", (name, old_name))
        conn.execute("UPDATE card_category SET name=? WHERE id=?", (name, category_id))
    if changes.get("template") is not None:
        conn.execute("UPDATE card_category SET template=? WHERE id=?", (changes["template"], category_id))
    if changes.get("description") is not None:
        conn.execute("UPDATE card_category SET description=? WHERE id=?", (changes["description"], category_id))
    if new_fields is not None:
        old_fields = field_templates.loads(row["fields"])
        field_templates.require_same_types(old_fields, new_fields)
        old_ids = {str(field["id"]) for field in old_fields}
        _require_fresh_field_ids(conn, category_id, [str(field["id"]) for field in new_fields if str(field["id"]) not in old_ids])
        impact = _fields_impact(conn, old_fields, new_fields)
        if impact["cards"] and not drop_values:
            raise FieldValuesWouldDropError(impact)
        _drop_values(conn, old_fields, new_fields)
        conn.execute("UPDATE card_category SET fields=? WHERE id=?", (field_templates.dumps(new_fields), category_id))


def delete_impact(package_path: str | Path, category_id: str) -> dict[str, Any]:
    """`GET /card-categories/{id}/delete-impact`：删这个分类，几张卡会变成未分类（`cards`），其中几张卡上填着这个分类的字段值（`valueCards`）、
    一共几格（`valueCells`：一张卡一个字段算一格，各时间点的历史算在那一格里），`fields` 逐个列有值的字段、各几张。删分类确认框用
    （EXP-BATCH3 单 11 · T9，作者定「和删单个字段时那一句一样」）。

    ~~确认框只说「N 张卡会变成未分类」~~：删了以后那几张卡上的值还挂在旧字段 id 下，界面、AI 都够不着，同名重建再挪回去也是空的——作者看来
    就是清掉了。值本身不删（撤回 AI 删分类那一条时照原 id 建回来，值还是它自己的，见 `_require_fresh_field_ids` 的 `restoring`）。

    只数**现在用着这个分类**的卡：`_card_keys_with_value`（`_fields_impact` 的那一份）连早先换走了分类、值还藏着的卡也数，那些卡不会「变成未分类」，
    「其中几张」不能比「几张会变成未分类」还多。"""
    with open_package(package_path) as conn:
        row = _require_category(conn, category_id)
        kind = _kind(str(row["kind"]))
        members = {str(found[0]) for found in conn.execute(f"SELECT id FROM {kind} WHERE type=?", (str(row["name"]),))}
        listed: list[dict[str, Any]] = []
        holders: set[str] = set()
        cells = 0
        for field in field_templates.loads(row["fields"]):
            keys = {card_id for card_kind, card_id in _card_keys_with_value(conn, str(field["id"])) if card_kind == kind and card_id in members}
            if keys:
                listed.append({"id": field["id"], "name": field["name"], "cards": len(keys)})
                holders |= keys
                cells += len(keys)
        return {"cards": len(members), "valueCards": len(holders), "valueCells": cells, "fields": listed}


def delete_category(package_path: str | Path, category_id: str, *, tombstone: bool = False) -> dict[str, Any]:
    """删一个分类：同一类里用它的卡变成未分类（分类清成空串），回清了几张（`cleared`）。"""
    with _write_package(package_path) as conn:
        body, payload = _delete_category_conn(conn, category_id, tombstone=tombstone)
        revision = _bump_revision(conn)
    return tombstone_more.attach(package_path, {"revision": revision, **body}, "cardCategoryRemove", category_id, payload)


def _delete_category_conn(conn: sqlite3.Connection, category_id: str, *, tombstone: bool = False) -> tuple[dict[str, Any], dict[str, Any] | None]:
    """在给定的写事务里删一个分类：不提交、不 bump、不存墓碑（采纳「删分类」那一笔在同一个事务里先核「没有卡在用它」，单子 order-adopt-b5）。"""
    row = _require_category(conn, category_id)
    payload = tombstone_more.capture(conn, "cardCategoryRemove", category_id) if tombstone else None  # 单 31 第一步 ①
    kind = _kind(str(row["kind"]))
    cleared = conn.execute(f"UPDATE {kind} SET type='' WHERE type=?", (str(row["name"]),)).rowcount
    conn.execute("DELETE FROM card_category WHERE id=?", (category_id,))
    _renumber(conn, kind)
    return {"cleared": int(cleared)}, payload


def reorder_categories(package_path: str | Path, kind: str, ids: list[str]) -> dict[str, int]:
    """一类分类的整份先后：`ids` 必须恰好是这一类现在的全部分类，各一次。"""
    card_kind = _kind(kind)
    if len(set(ids)) != len(ids):
        raise CategoryConstraintError("category order repeats an id")
    with _write_package(package_path) as conn:
        current = {str(row[0]) for row in conn.execute("SELECT id FROM card_category WHERE kind=?", (card_kind,))}
        if set(ids) != current:
            raise CategoryConstraintError("category order must list every category of this kind exactly once")
        _renumber(conn, card_kind, list(ids))
        revision = _bump_revision(conn)
    return {"revision": revision}


def move_category_after(conn: sqlite3.Connection, category_id: str, after_id: str | None) -> None:
    """同一类里挪一个分类、排在 `after_id` 后面（采纳「挪分类」那一笔，单子 order-adopt-b5）：收已经开着的写事务、不打 revision，这一类那一组照这一刻库里
    那一份现拼（`plan.place_after`，同 `manuscript.move_chapter_after`）。分类不在、落点不在这一类里都是 `NotFoundError`。`PUT /card-categories/order`
    照旧收这一类的整组（`reorder_categories`）。"""
    from .plan import place_after

    kind = _kind(str(_require_category(conn, category_id)["kind"]))
    current = [str(row[0]) for row in conn.execute("SELECT id FROM card_category WHERE kind=? ORDER BY position, id", (kind,))]
    _renumber(conn, kind, place_after(current, category_id, after_id))
