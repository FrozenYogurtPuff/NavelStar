"""设定卡的分类清单（`card_category`）：名字、正文模板、先后（作者 2026-10-06）。

卡上的分类照旧存名字（`concept.type` / `relation.type`，空串 = 未分类）。这张表就是完整的清单，**没有「卡上有、清单里没有」这种
状态**（作者 10-06 追加：「只要创建了卡片，该分类（若分类中没有）就会添加到分类中」）：

- **自动加**（`ensure`）：建卡、换分类、墓碑复原，卡上写了一个清单里没有的名字，同一个写事务里加进来（模板空，排在同一类最后）；
- **自动删**（`prune`）：删卡、换分类让某个分类在同一类里再没有卡、且模板为空，同一个写事务里从清单拿掉。有模板的留着
  （作者原话「且该分类无预设模板」）；作者手动建的没卡没模板的分类也留着——自动删只在「它最后一张卡没了」那一刻判。

套模板（`templated_on_create` / `templated_on_retype`）前后端同一条规矩，只动卡的「最初那一份」正文（`description`），不动各时刻
快照。作者在界面上建卡 / 换分类由前端套好再写；后端只在**记 AI 的提议**时套（`agent_tools`），提议里的正文就是套好的那一份。
"""
from __future__ import annotations

import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any, Literal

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
    """`name` 这个分类在这一类里刚刚少了一张卡：再没有卡、且模板为空，就从清单拿掉。有模板的留着。"""
    if not name:
        return
    row = conn.execute("SELECT id, template FROM card_category WHERE kind=? AND name=?", (kind, name)).fetchone()
    if row is None or row["template"] != "":
        return
    if conn.execute(f"SELECT 1 FROM {kind} WHERE type=? LIMIT 1", (name,)).fetchone() is not None:
        return
    conn.execute("DELETE FROM card_category WHERE id=?", (row["id"],))
    _renumber(conn, kind)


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
        {"id": row["id"], "kind": row["kind"], "name": row["name"], "template": row["template"], "position": row["position"]}
        for row in conn.execute(
            "SELECT id, kind, name, template, position FROM card_category "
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
    row = conn.execute("SELECT id, kind, name, template FROM card_category WHERE id=?", (category_id,)).fetchone()
    if row is None:
        raise NotFoundError("no such card category")
    return row


def create_category(package_path: str | Path, kind: str, name: str, template: str = "") -> dict[str, Any]:
    """作者手动建一个分类（往往先写好模板、还没有卡）。没卡也没模板的照样建、留着（作者自己建的）。"""
    card_kind = _kind(kind)
    _require_name(name)
    with _write_package(package_path) as conn:
        if conn.execute("SELECT 1 FROM card_category WHERE kind=? AND name=?", (card_kind, name)).fetchone() is not None:
            raise CategoryConflictError("category already exists")
        category_id = new_ulid()
        position = int(conn.execute(
            "SELECT COALESCE(MAX(position), -1) + 1 FROM card_category WHERE kind=?", (card_kind,)
        ).fetchone()[0])
        conn.execute(
            "INSERT INTO card_category(id, kind, name, template, position) VALUES(?,?,?,?,?)",
            (category_id, card_kind, name, template, position),
        )
        revision = _bump_revision(conn)
    return {"revision": revision, "id": category_id}


def update_category(package_path: str | Path, category_id: str, changes: dict[str, Any]) -> dict[str, int]:
    """改名、改模板。**改名一起改**：同一类里分类名是旧名的卡全改成新名（另一类同名的卡不动），同一个事务。"""
    changes = {key: value for key, value in changes.items() if value is not None}
    if not changes:
        raise CategoryConstraintError("category update is empty")
    name = changes.get("name")
    if name is not None:
        _require_name(name)
    with _write_package(package_path) as conn:
        row = _require_category(conn, category_id)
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
        revision = _bump_revision(conn)
    return {"revision": revision}


def delete_category(package_path: str | Path, category_id: str) -> dict[str, int]:
    """删一个分类：同一类里用它的卡变成未分类（分类清成空串），回清了几张（`cleared`）。"""
    with _write_package(package_path) as conn:
        row = _require_category(conn, category_id)
        kind = _kind(str(row["kind"]))
        cleared = conn.execute(f"UPDATE {kind} SET type='' WHERE type=?", (str(row["name"]),)).rowcount
        conn.execute("DELETE FROM card_category WHERE id=?", (category_id,))
        _renumber(conn, kind)
        revision = _bump_revision(conn)
    return {"revision": revision, "cleared": int(cleared)}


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
