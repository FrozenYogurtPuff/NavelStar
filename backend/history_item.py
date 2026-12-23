"""历史记录像 Time Machine 的第二步（单 31 ② ③，作者 11-10 批；单子 order-be-history-tm 第二步，合同 `contracts/history-item.json`）。

## ② 比对里每一条都能「只拿回这一样」

`GET /history/{versionId}/take-back?kind=&id=` 先看会怎样（不写），`POST` 同一条真拿回。`kind` / `id` 同 `/history/compare` 清单里那一条
（`history_compare` 的 15 类；分类的 id 是「`concept` / `relation`:名字」，同比对）。

- **现在还在的**（`replace`）：换回那一份里的样子——比对那一类比的每一格（`history_compare` 文件头那张表），连「位置」「顺序」：
  换了组的放回那一份里那一组；同一组里的先后，放到那一份里紧挨在它前面、现在也还在这一组的那一条后面（前面的都没了就放最前）。
- **现在已经删掉的**（`putBack`）：照那一份里的样子放回原来的位置（位置同上）。只放这一条本身——卷不带它的章、故事线不带它的节点、
  文件夹不带里面的笔记、时间点不带卡在那一刻的说明：那几样各是比对里的一条，要一起回来就各自拿回（或者「还原到这一份」整本）。
  章例外一点：放回一章时，那一份里这一章的节拍（现在哪儿都没有的那几个）和章纲跟着回——节拍长在正文上，没有章就没处放。
- **那一份里还没有的**（那之后新加的）：`none`，拿不回——拿回就是删掉它，那走删除（带墓碑、时间线上找得回）。
- **章**（换回）：正文和节拍照「只拿回这一章」（`take_back`）那一套摆；名字、时间点、所在的卷和先后也换回；章纲是另一类
  （`chapterOutline`），不跟着。正文变了，章的版本号 +1（同改正文）；放回的章是那一份里的版本号 +1。
- **节拍**：名字、颜色、所在的章；范围是那一份里那一章的偏移——两边那一章的正文一样就照原样，不一样就沿逐字对照映到现在的正文上再吸附到
  整段（同「只拿回这一章」里后建的那几个），落不下（字没了、和别的节拍重叠）就没落位（范围空着，回包 `unplacedBeatIds`）。
- **设定卡 / 关系卡**：卡本身那几格，连随时间变的说明、字段值整份换成那一份里的。
- **计划节点**：节点那几格，连对应正文整份换成那一份里的。
- **作品名**（`work`）：只有名字。

## 牵连（`needs`）

拿回这一样要用到、现在书里却没有了的那几样（那一份里有就能一起拿回，`available`；那一份里也没有就拿不回）。不勾（`also` 里没有）就
409 `needs_more`，`detail` 说清缺哪几样、`needs` 同预览；勾了一起回、先放牵连再放这一条。牵连的牵连一起列（摊平、不重复）。

| 类 | 要先有的 |
|---|---|
| 章 | 它在的卷、它定在的时间点 |
| 章纲 | 那一章 |
| 节拍 | 它在的章 |
| 计划节点 | 它在的故事线、上级节点、定在的时间点、对应正文指着的章 / 节拍 / 时间点 |
| 时间点 / 时间文件夹 | 它在的文件夹 |
| 设定卡 | 存在时间、随时间变的说明、字段值定在的那几个时间点；它的分类 |
| 关系卡 | 两头的卡；同设定卡那几个时间点、分类 |
| 笔记 | 它在的文件夹 |
| 笔记文件夹 | 上一级文件夹 |
| 卷、故事线、分类、资料、守则、作品名 | 没有 |

## 怎么做

- 先读那一份（只读打开；旧表结构的拷进内存迁一遍再读，同比对），算好要写的，再存「还原前」（`history.before_restore`，同「只拿回这一章」、
  整本还原）：拿回本身也能从历史退回去。~~先存再读~~：存「还原前」那一下照规矩清理，要拿回的那一份可能当场被删（同 `take_back`）。
- 一个写事务里写完这一条和勾上的牵连、作品修订号 +1；半路出错整笔回滚（「还原前」那一份留着，书一个字不动）。
- 已经在的行一律 UPDATE，不用 `INSERT OR REPLACE`：那会先删掉旧行，`ON DELETE CASCADE` 把它下面的节拍、对应正文一起删了。
- 先后号带唯一约束：同一组的先「停」到负数（同 `tombstone._park_siblings`），再从 0 连号排。
- 路由挂在 `/history/...` 下：不打「当天第一次改动前」那一份（`app.history_write_guard`，同「只拿回这一章」）。

## ③ 按样东西查

`GET /history/item?kind=&id=`：这一样在各份存档里的样子，新的在前——每一份里它在不在、叫什么、相比列表里紧挨在下面那一份怎么了（同
`GET /history` 那一行的摘要，只看这一样；同一个比法 `history_compare._change`）；另带「现在」那一行（相比最近一份）。一份一份读过去
（190 万字一份 6 MB 读一遍几十毫秒），读过的不进比对的缓存。从任一份「只拿回这一版」走上面 ② 那一条。

比对按名字搜、只看删掉 / 改过 / 新增、按类筛：`GET /history/compare` 的 `q` / `change` / `kind`（后端筛：清单已经在进程里算好，筛一下不多花）。
"""
from __future__ import annotations

import sqlite3
from collections.abc import Iterator, Sequence
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from .history_compare import (
    BookState,
    HistoryKind,
    SnapshotUnavailable,
    _change,
    _Context,
    entry_detail,
    load_current_state,
    load_snapshot_state,
)
from .storage import (
    CURRENT_SCHEMA_VERSION,
    DEFAULT_CHAPTER_STATUS,
    NotFoundError,
    chapter_statuses,
    migrate_connection,
    new_ulid,
    open_package,
    write_chapter_status,
)

Key = tuple[str, str]
Row = dict[str, Any]

NOT_IN_VERSION = "此版本中还没有当前项（是之后新增的）。如需去掉，请直接删除。"
UNCHANGED = "当前项与此版本相同，无需恢复。"


class TakeBackRefused(Exception):
    """拿不回 / 牵连没勾全：409。"""

    def __init__(self, error: str, detail: str, needs: list[dict[str, Any]] | None = None) -> None:
        super().__init__(detail)
        self.error, self.detail, self.needs = error, detail, needs

    def body(self) -> dict[str, Any]:
        body: dict[str, Any] = {"error": self.error, "detail": self.detail}
        if self.needs is not None:
            body["needs"] = self.needs
        return body


# ---------------------------------------------------------------------------
# 比对清单的筛选（③）
# ---------------------------------------------------------------------------


def filter_comparison(result: dict[str, Any], *, q: str | None = None, change: Sequence[str] | None = None,
                      kind: Sequence[str] | None = None) -> dict[str, Any]:
    """比对清单按名字（子串，不分大小写）、哪几种改动、哪几类筛。`counts` / `plus` / `minus` / `chapterIds` 照旧是整份的。"""
    needle = (q or "").strip().casefold()
    changes = [
        one for one in result["changes"]
        if (not needle or needle in str(one["name"]).casefold())
        and (not change or one["change"] in change)
        and (not kind or one["kind"] in kind)
    ]
    return {**result, "changes": changes}


# ---------------------------------------------------------------------------
# 按样东西查（③）
# ---------------------------------------------------------------------------


def _item_change(kind: HistoryKind, item_id: str, older: BookState | None, newer: BookState | None) -> dict[str, Any]:
    """这一样在 `newer` 里相比 `older`：同比对清单那一条（`_change`），两边都没有、或者都一样是 unchanged；有一边读不了为空。"""
    if older is None or newer is None:
        return {"change": None, "fields": [], "plus": None, "minus": None}
    entry = _change(kind, item_id, _Context(older, newer))
    if entry is None:
        return {"change": "unchanged", "fields": [], "plus": None, "minus": None}
    return {"change": entry["change"], "fields": entry["fields"], "plus": entry["plus"], "minus": entry["minus"]}


def _presence(state: BookState | None, kind: HistoryKind, item_id: str) -> tuple[str | None, str | None]:
    if state is None:
        return None, None
    item = state.items[kind].get(item_id)
    return ("present", item.name) if item is not None else ("absent", None)


def item_history(package: str, kind: HistoryKind, item_id: str) -> dict[str, Any]:
    """`GET /history/item`：见文件头 ③。一份读不了就那一行 `readable: false`，它上下两行的 `change` 为空，别的照常。"""
    from .history import _history_dir, _index, _ordered_rows

    conn = _index(package)
    try:
        rows = _ordered_rows(conn)
    finally:
        conn.close()
    history = _history_dir(package)
    current = load_current_state(package)

    def read(version_id: str) -> BookState | None:
        try:
            return load_snapshot_state(history / f"{version_id}.sqlite3", cache=False)
        except SnapshotUnavailable:
            return None

    versions: list[dict[str, Any]] = []
    newer = read(str(rows[0]["id"])) if rows else None
    latest = newer
    for index, row in enumerate(rows):
        older = read(str(rows[index + 1]["id"])) if index + 1 < len(rows) else None
        presence, name = _presence(newer, kind, item_id)
        change = _item_change(kind, item_id, older, newer) if index + 1 < len(rows) else {
            "change": None, "fields": [], "plus": None, "minus": None}
        versions.append({
            "versionId": str(row["id"]), "createdAt": row["created_at"], "label": row["label"], "source": row["source"],
            "readable": newer is not None, "presence": presence, "name": name, **change,
        })
        newer = older
    now_presence, now_name = _presence(current, kind, item_id)
    if now_presence != "present" and not any(one["presence"] == "present" for one in versions):
        raise NotFoundError(f"no such {kind} now or in any history version: {item_id}")
    shown = now_name if now_name is not None else next(one["name"] for one in versions if one["presence"] == "present")
    return {
        "kind": kind, "id": item_id, "name": shown,
        "current": {"presence": now_presence, "name": now_name,
                    **(_item_change(kind, item_id, latest, current) if rows else {"change": None, "fields": [], "plus": None, "minus": None})},
        "versions": versions,
    }


# ---------------------------------------------------------------------------
# 只拿回这一样（②）：读
# ---------------------------------------------------------------------------


def _rows(conn: sqlite3.Connection, sql: str, args: Sequence[Any] = ()) -> list[Row]:
    cursor = conn.execute(sql, tuple(args))
    columns = [one[0] for one in cursor.description]
    return [dict(zip(columns, row, strict=True)) for row in cursor.fetchall()]


def _one(conn: sqlite3.Connection, sql: str, args: Sequence[Any] = ()) -> Row | None:
    rows = _rows(conn, sql, args)
    return rows[0] if rows else None


@contextmanager
def _snapshot(path: Path) -> Iterator[sqlite3.Connection]:
    """那一份，只读（文件不在不会建出空库）；旧表结构的拷进内存迁一遍（同 `history_compare.load_snapshot_state`）。"""
    if not path.is_file():
        raise NotFoundError("history snapshot is missing")
    source = sqlite3.connect(path.as_uri() + "?mode=ro", uri=True)
    memory: sqlite3.Connection | None = None
    try:
        version = source.execute("SELECT schema_version FROM work WHERE id = 1").fetchone()
        if version is not None and int(version[0]) < CURRENT_SCHEMA_VERSION:
            memory = sqlite3.connect(":memory:")
            source.backup(memory)
            migrate_connection(memory)
            yield memory
        else:
            yield source
    finally:
        if memory is not None:
            memory.close()
        source.close()


# 有先后号的那几类：表、哪几格分组（同 `history_compare` 的 group：同一组里才比先后）。
_PLACED: dict[str, tuple[str, tuple[str, ...]]] = {
    "volume": ("volume", ()),
    "chapter": ("chapter", ("volume_id",)),
    "storyLine": ("story_line", ()),
    "planNode": ("plan_node", ("line_id", "parent_id")),
    "timeNode": ("time_node", ("parent_id",)),
    "cardCategory": ("card_category", ("kind",)),
    "material": ("material", ()),
}
_TABLE: dict[str, str] = {
    "volume": "volume", "chapter": "chapter", "beat": "beat", "storyLine": "story_line", "planNode": "plan_node",
    "timeNode": "time_node", "concept": "concept", "relation": "relation", "material": "material", "note": "note",
    "noteFolder": "note_folder", "writingRule": "writing_rule",
}


def _where(columns: Sequence[str], row: Row) -> tuple[str, tuple[Any, ...]]:
    if not columns:
        return "1=1", ()
    return " AND ".join(f"{column} IS ?" for column in columns), tuple(row[column] for column in columns)


def _group_ids(conn: sqlite3.Connection, table: str, columns: Sequence[str], row: Row) -> list[str]:
    where, args = _where(columns, row)
    return [str(one[0]) for one in conn.execute(f"SELECT id FROM {table} WHERE {where} ORDER BY position, id", args)]


def _category_key(key: str) -> tuple[str, str]:
    kind, _, name = key.partition(":")
    return kind, name


@dataclass
class _Raw:
    """那一份里这一样（写回去要的那几行）。`before`：那一份里同一组、排在它前面的那几条（近的在前），放回先后时找落脚点。"""

    row: Row
    before: list[str] = field(default_factory=list)
    children: dict[str, list[Row]] = field(default_factory=dict)
    chapter_text: str | None = None
    # 章节状态（CHAPTERSTATE）：那一份里这一章是哪一档（`chapter_status` 表里，不在章那一行上）；拿回一章时跟着回。
    chapter_status: str = DEFAULT_CHAPTER_STATUS


def _read_raw(snap: sqlite3.Connection, kind: str, item_id: str) -> _Raw | None:
    if kind == "work":
        row = _one(snap, "SELECT title FROM work WHERE id = 1")
        return None if row is None else _Raw(row)
    if kind == "chapterOutline":
        row = _one(snap, "SELECT id, outline FROM chapter WHERE id = ?", (item_id,))
        return None if row is None or not str(row["outline"]) else _Raw(row)
    if kind == "cardCategory":
        card_kind, name = _category_key(item_id)
        row = _one(snap, "SELECT * FROM card_category WHERE kind = ? AND name = ?", (card_kind, name))
    else:
        row = _one(snap, f"SELECT * FROM {_TABLE[kind]} WHERE id = ?", (item_id,))
    if row is None:
        return None
    raw = _Raw(row)
    if kind in _PLACED:
        table, columns = _PLACED[kind]
        siblings = _group_ids(snap, table, columns, row)
        raw.before = list(reversed(siblings[: siblings.index(str(row["id"]))]))
    if kind == "chapter":
        raw.children["beats"] = _rows(snap, "SELECT * FROM beat WHERE chapter_id = ? ORDER BY position, id", (item_id,))
        raw.chapter_status = chapter_statuses(snap).get(item_id, DEFAULT_CHAPTER_STATUS)
    elif kind == "beat":
        text = snap.execute("SELECT text FROM chapter WHERE id = ?", (row["chapter_id"],)).fetchone()
        raw.chapter_text = None if text is None else str(text[0])
    elif kind == "planNode":
        raw.children["textRefs"] = _rows(snap, "SELECT * FROM text_ref WHERE node_id = ? ORDER BY position, id", (item_id,))
    elif kind in ("concept", "relation"):
        raw.children["snapshots"] = _rows(snap, "SELECT * FROM card_snapshot WHERE card_id = ? AND card_kind = ?", (item_id, kind))
        raw.children["fieldValues"] = _rows(snap, "SELECT * FROM card_field_value WHERE card_id = ? AND card_kind = ?", (item_id, kind))
    return raw


def _needs_of(kind: str, raw: _Raw) -> list[tuple[Key, str]]:
    """拿回这一样要用到的别的几样（不管现在在不在），各带一句为什么。同文件头那张表。"""
    row = raw.row
    out: list[tuple[Key, str]] = []

    def add(dep_kind: str, dep_id: Any, why: str) -> None:
        if dep_id is not None and str(dep_id):
            out.append(((dep_kind, str(dep_id)), why))

    if kind == "chapter":
        add("volume", row["volume_id"], "所在的卷")
        add("timeNode", row["time_point_id"], "所在的时间点")
    elif kind == "chapterOutline":
        add("chapter", row["id"], "章纲所属的章")
    elif kind == "beat":
        add("chapter", row["chapter_id"], "所在的章")
    elif kind == "planNode":
        add("storyLine", row["line_id"], "所在的故事线")
        add("planNode", row["parent_id"], "上级节点")
        add("timeNode", row["time_point_id"], "所在的时间点")
        for ref in raw.children.get("textRefs", []):
            add("chapter", ref["from_chapter_id"], "对应正文指向的章")
            add("chapter", ref["to_chapter_id"], "对应正文指向的章")
            add("beat", ref["from_beat_id"], "对应正文指向的节拍")
            add("beat", ref["to_beat_id"], "对应正文指向的节拍")
            add("timeNode", ref["time_point_id"], "对应正文所在的时间点")
    elif kind == "timeNode":
        add("timeNode", row["parent_id"], "所在的时间文件夹")
    elif kind in ("concept", "relation"):
        if kind == "relation":
            add("concept", row["a_id"], "关系卡一端的设定卡")
            add("concept", row["b_id"], "关系卡一端的设定卡")
        add("timeNode", row["exists_from"], "登场时间点")
        add("timeNode", row["exists_until"], "退场时间点")
        for one in raw.children.get("snapshots", []):
            add("timeNode", one["time_point_id"], "某个版本所在的时间点")
        for one in raw.children.get("fieldValues", []):
            add("timeNode", one["time_point_id"], "某个字段值所在的时间点")
        if str(row["type"]):
            add("cardCategory", f"{kind}:{row['type']}", "所属的分类")
    elif kind == "note":
        add("noteFolder", row["folder_id"], "所在的文件夹")
    elif kind == "noteFolder":
        add("noteFolder", row["parent_id"], "上一级文件夹")
    return out


@dataclass
class _Plan:
    version_id: str
    kind: str
    item_id: str
    name: str
    action: str
    detail: dict[str, Any]
    needs: list[dict[str, Any]]
    order: list[Key]  # 要写的那几样，牵连在前（先放它要的、再放它）
    raws: dict[Key, _Raw]
    why: str | None

    @property
    def can_take_back(self) -> bool:
        return self.why is None


def _plan(package: str, version_id: str, kind: HistoryKind, item_id: str) -> _Plan:
    from .history import _history_dir, _state

    then = _state(package, version_id)
    now = load_current_state(package)
    detail = entry_detail(now, then, kind, item_id)
    in_version = item_id in then.items[kind]
    action = "none" if not in_version or detail["change"] == "unchanged" else (
        "replace" if item_id in now.items[kind] else "putBack")
    name = str(detail["name"])
    if action == "none":
        why = NOT_IN_VERSION if not in_version else UNCHANGED
        return _Plan(version_id, kind, item_id, name, action, detail, [], [], {}, why)
    raws: dict[Key, _Raw] = {}
    needs: dict[Key, dict[str, Any]] = {}
    order: list[Key] = []
    with _snapshot(_history_dir(package) / f"{version_id}.sqlite3") as snap:
        seen: set[Key] = set()

        def visit(key: Key) -> None:  # 深度优先，后序：它要的那几样排在它前面
            seen.add(key)
            raw = _read_raw(snap, key[0], key[1])
            if raw is None:
                return
            raws[key] = raw
            for dep, why in _needs_of(key[0], raw):
                if dep[1] in now.items[dep[0]]:  # type: ignore[index]
                    continue
                available = dep[1] in then.items[dep[0]]  # type: ignore[index]
                if dep not in needs:
                    shown = then.items[dep[0]][dep[1]].name if available else ""  # type: ignore[index]
                    needs[dep] = {"kind": dep[0], "id": dep[1], "name": shown, "why": why, "available": available}
                if available and dep not in seen:
                    visit(dep)
            order.append(key)

        visit((kind, item_id))
    listed = list(needs.values())
    missing = [one for one in listed if not one["available"]]
    refused: str | None = None
    if missing:
        # 只放原因句、不带「恢复失败：」（CONTROL 11-12：前缀一律前端加，同撤回删除那一路）。
        refused = "".join(f"{one['why']}{_quoted(one['name'])}在此版本中也不存在。" for one in missing)
    return _Plan(version_id, kind, item_id, name, action, detail, listed, order, raws, refused)


def _quoted(name: str) -> str:
    return f"「{name}」" if name else ""


def _not_needed(package: str, version_id: str, keys: list[Key]) -> str:
    """勾了拿回这一样用不到的东西（预览之后牵连变了、前端传错了）：说屏幕上的名字，现在的书里找、那一份里找（同牵连清单的名字）；有一样找不到
    名字就只说几项。~~「勾上的那几样不是拿回它要用到的：concept k2」~~：内部类名和 id 不进话（单 COPYA A 段 3）。"""
    from .history import _state

    now, then = load_current_state(package), _state(package, version_id)
    names: list[str] = []
    for kind, item_id in keys:
        # `kind` 是请求里那一格（路由按 HistoryKind 收过），同上面牵连那几处的 `items[dep[0]]`。
        found = (now.items.get(kind, {}).get(item_id)  # type: ignore[call-overload]
                 or then.items.get(kind, {}).get(item_id))  # type: ignore[call-overload]
        if found is None or not found.name:
            return f"勾选的 {len(keys)} 项不是恢复当前项所需的。"
        names.append(f"「{found.name}」")
    return f"勾选的{'、'.join(names)}不是恢复当前项所需的。"


def take_back_preview(package: str, version_id: str, kind: HistoryKind, item_id: str) -> dict[str, Any]:
    plan = _plan(package, version_id, kind, item_id)
    detail = {key: value for key, value in plan.detail.items()}
    return {
        "versionId": version_id, "kind": kind, "id": item_id, "name": plan.name, "action": plan.action,
        "detail": {"from": "current", "to": version_id, **detail}, "needs": plan.needs,
        "canTakeBack": plan.can_take_back, "why": plan.why,
    }


# ---------------------------------------------------------------------------
# 只拿回这一样（②）：写
# ---------------------------------------------------------------------------


def _now() -> str:
    return datetime.now(UTC).isoformat(timespec="microseconds").replace("+00:00", "Z")


def _park(conn: sqlite3.Connection, table: str, columns: Sequence[str], row: Row) -> int:
    """同一组的先「停」到负数（先后号有唯一约束），回停了几个。"""
    ids = _group_ids(conn, table, columns, row)
    for index, entity_id in enumerate(ids):
        conn.execute(f"UPDATE {table} SET position = ? WHERE id = ?", (-(index + 1), entity_id))
    return len(ids)


def _place(conn: sqlite3.Connection, kind: str, row: Row, raw: _Raw) -> None:
    """放到那一份里紧挨在它前面、现在也在这一组的那一条后面（都没了放最前），整组从 0 连号。它自己已经在这一组里（号是停着的负数）。"""
    table, columns = _PLACED[kind]
    entity_id = str(row["id"])
    siblings = [one for one in _group_ids(conn, table, columns, row) if one != entity_id]
    anchor = next((siblings.index(one) for one in raw.before if one in siblings), None)
    siblings.insert(0 if anchor is None else anchor + 1, entity_id)
    where, args = _where(columns, row)
    low = int(conn.execute(f"SELECT COALESCE(MIN(position), 0) FROM {table} WHERE {where}", args).fetchone()[0])
    for index, one in enumerate(siblings):  # 先挪到比现在最小的号还小的那一段（停着的号里有它自己的），再从 0 连号
        conn.execute(f"UPDATE {table} SET position = ? WHERE id = ?", (min(low, 0) - 1 - index, one))
    for index, one in enumerate(siblings):
        conn.execute(f"UPDATE {table} SET position = ? WHERE id = ?", (index, one))


def _insert(conn: sqlite3.Connection, table: str, row: Row) -> None:
    columns = list(row)
    conn.execute(f"INSERT INTO {table}({','.join(columns)}) VALUES({','.join('?' for _ in columns)})", [row[c] for c in columns])


def _update(conn: sqlite3.Connection, table: str, entity_id: str, values: Row) -> None:
    if values:
        conn.execute(f"UPDATE {table} SET {', '.join(f'{c} = ?' for c in values)} WHERE id = ?", [*values.values(), entity_id])


def _exists(conn: sqlite3.Connection, table: str, entity_id: str) -> bool:
    return conn.execute(f"SELECT 1 FROM {table} WHERE id = ?", (entity_id,)).fetchone() is not None


def _put_row(conn: sqlite3.Connection, kind: str, raw: _Raw, values: Row) -> Row:
    """这一样的那一行：在就 UPDATE 那几格（`values`），不在就照那一份整行插进去。有先后号的先停到负数、写完再排。回写下去的那一行。"""
    table = _TABLE.get(kind, "card_category")
    row = dict(raw.row)
    entity_id = str(row["id"])
    placed = kind in _PLACED
    if placed:
        _, columns = _PLACED[kind]
        target = {**row, **values}
        parked = _park(conn, table, columns, target)
    if _exists(conn, table, entity_id):
        if placed:
            values = {**values, "position": -(parked + 1)}
        _update(conn, table, entity_id, values)
        written = _one(conn, f"SELECT * FROM {table} WHERE id = ?", (entity_id,))
        assert written is not None
    else:
        if placed:
            row["position"] = -(parked + 1)
        _insert(conn, table, row)
        written = row
    if placed:
        _place(conn, kind, written, raw)
    return written


def _cycle(conn: sqlite3.Connection, table: str, entity_id: str, parent_id: Any) -> bool:
    """把 `entity_id` 挂到 `parent_id` 下面会不会绕成一圈（上级现在在它里面）。"""
    seen: set[str] = set()
    current = parent_id
    while current is not None and str(current) not in seen:
        if str(current) == entity_id:
            return True
        seen.add(str(current))
        parent = conn.execute(f"SELECT parent_id FROM {table} WHERE id = ?", (current,)).fetchone()
        current = None if parent is None else parent[0]
    return False


def _write_chapter(conn: sqlite3.Connection, raw: _Raw, unplaced: list[str]) -> None:
    from .manuscript import _validate_no_overlap, _validate_range
    from .manuscript_structure import utf16_len
    from .take_back import BeatNow, BeatThen, take_back_beats

    row = raw.row
    chapter_id = str(row["id"])
    old_text = str(row["text"])
    current = _one(conn, "SELECT * FROM chapter WHERE id = ?", (chapter_id,))
    if current is None:
        _put_row(conn, "chapter", _Raw({**row, "version": int(row["version"] or 0) + 1}, raw.before), {})
        for beat in raw.children.get("beats", []):
            if not _exists(conn, "beat", str(beat["id"])):
                _insert(conn, "beat", beat)
    else:
        values: Row = {"title": row["title"], "time_point_id": row["time_point_id"], "volume_id": row["volume_id"]}
        if str(current["text"]) != old_text:
            values.update({"text": old_text, "version": int(current["version"] or 0) + 1})
        then = {
            str(beat["id"]): BeatThen((int(beat["range_start"]), int(beat["range_end"])) if beat["range_start"] is not None
                                      and beat["range_end"] is not None else None, bool(beat["tail_following"]))
            for beat in raw.children.get("beats", [])
        }
        now_beats = [
            BeatNow(str(beat["id"]), (int(beat["range_start"]), int(beat["range_end"])) if beat["range_start"] is not None
                    and beat["range_end"] is not None else None, bool(beat["tail_following"]))
            for beat in _rows(conn, "SELECT * FROM beat WHERE chapter_id = ? ORDER BY position", (chapter_id,))
        ]
        placed = take_back_beats(str(current["text"]), old_text, now_beats, then)
        _put_row(conn, "chapter", raw, values)
        for beat_id, (span, tail) in placed.items():
            conn.execute("UPDATE beat SET range_start = ?, range_end = ?, tail_following = ? WHERE id = ?",
                         (None if span is None else span[0], None if span is None else span[1], int(tail), beat_id))
        unplaced.extend(beat.id for beat in now_beats if beat.range is not None and placed[beat.id][0] is None)
    # 状态换回那一份里的那一档（换回、放回都一样；比对那一类比 `status`，`history_compare`）。
    write_chapter_status(conn, chapter_id, raw.chapter_status)
    length = utf16_len(old_text)
    for beat in _rows(conn, "SELECT id, range_start, range_end FROM beat WHERE chapter_id = ?", (chapter_id,)):
        value = None if beat["range_start"] is None else {"start": int(beat["range_start"]), "end": int(beat["range_end"])}
        _validate_range(value, length)
        _validate_no_overlap(conn, chapter_id, str(beat["id"]), value)


def _write_beat(conn: sqlite3.Connection, raw: _Raw, unplaced: list[str]) -> None:
    from .take_back import _overlaps, _to_paragraphs
    from .text_diff import diff_text, offset_interval

    row = raw.row
    beat_id, chapter_id = str(row["id"]), str(row["chapter_id"])
    text_row = conn.execute("SELECT text FROM chapter WHERE id = ?", (chapter_id,)).fetchone()
    assert text_row is not None  # 章是牵连：不在就排不到这里
    text = str(text_row[0])
    span: tuple[int, int] | None = None
    if row["range_start"] is not None and row["range_end"] is not None:
        span = (int(row["range_start"]), int(row["range_end"]))
        if raw.chapter_text is not None and raw.chapter_text != text:
            parts = diff_text(raw.chapter_text, text)
            start, end = offset_interval(parts, span[0])[0], offset_interval(parts, span[1])[1]
            span = _to_paragraphs(text, (start, end)) if end > start else None
        taken = [
            (int(one[0]), int(one[1])) for one in conn.execute(
                "SELECT range_start, range_end FROM beat WHERE chapter_id = ? AND id != ? AND range_start IS NOT NULL", (chapter_id, beat_id))
        ]
        if span is not None and _overlaps(span, taken):
            span = None
        if span is None:
            unplaced.append(beat_id)
    current = _one(conn, "SELECT * FROM beat WHERE id = ?", (beat_id,))
    values: Row = {"title": row["title"], "color": row["color"], "range_start": None if span is None else span[0],
                   "range_end": None if span is None else span[1]}
    if current is not None and str(current["chapter_id"]) == chapter_id:
        _update(conn, "beat", beat_id, values)
        return
    top = conn.execute("SELECT COALESCE(MAX(position), -1) + 1 FROM beat WHERE chapter_id = ?", (chapter_id,)).fetchone()[0]
    if current is not None:
        _update(conn, "beat", beat_id, {**values, "chapter_id": chapter_id, "position": top})
    else:
        _insert(conn, "beat", {**row, **values, "position": top, "tail_following": 0})


def _write_card(conn: sqlite3.Connection, kind: str, raw: _Raw) -> None:
    row = raw.row
    card_id = str(row["id"])
    columns = ["title", "type", "description", "exists_from", "exists_until", "aliases_json"] + (
        ["a_id", "b_id", "directed", "value"] if kind == "relation" else [])
    if _exists(conn, kind, card_id):
        _update(conn, kind, card_id, {column: row[column] for column in columns})
    else:
        _insert(conn, kind, row)
    conn.execute("DELETE FROM card_snapshot WHERE card_id = ? AND card_kind = ?", (card_id, kind))
    conn.execute("DELETE FROM card_field_value WHERE card_id = ? AND card_kind = ?", (card_id, kind))
    for one in raw.children.get("snapshots", []):
        _insert(conn, "card_snapshot", one)
    for one in raw.children.get("fieldValues", []):
        _insert(conn, "card_field_value", one)


def _write_plan_node(conn: sqlite3.Connection, raw: _Raw) -> None:
    row = raw.row
    node_id = str(row["id"])
    _put_row(conn, "planNode", raw, {column: row[column] for column in
                                     ("line_id", "parent_id", "title", "body", "time_point_id", "fields_json")})
    conn.execute("DELETE FROM text_ref WHERE node_id = ?", (node_id,))
    for ref in raw.children.get("textRefs", []):
        _insert(conn, "text_ref", ref if not _exists(conn, "text_ref", str(ref["id"])) else {**ref, "id": new_ulid()})


def _write(conn: sqlite3.Connection, key: Key, raw: _Raw, unplaced: list[str]) -> None:
    kind, item_id = key
    row = raw.row
    if kind == "work":
        conn.execute("UPDATE work SET title = ? WHERE id = 1", (row["title"],))
    elif kind == "chapterOutline":
        conn.execute("UPDATE chapter SET outline = ? WHERE id = ?", (row["outline"], item_id))
    elif kind == "chapter":
        _write_chapter(conn, raw, unplaced)
    elif kind == "beat":
        _write_beat(conn, raw, unplaced)
    elif kind in ("concept", "relation"):
        _write_card(conn, kind, raw)
    elif kind == "planNode":
        _write_plan_node(conn, raw)
    elif kind == "cardCategory":
        current = _one(conn, "SELECT id FROM card_category WHERE kind = ? AND name = ?", (row["kind"], row["name"]))
        if current is None and _exists(conn, "card_category", str(row["id"])):
            raw = _Raw({**row, "id": new_ulid()}, raw.before)  # 那个 id 现在是另一个分类（改过名）：另起一个
        elif current is not None:
            raw = _Raw({**row, "id": current["id"]}, raw.before)
        _put_row(conn, "cardCategory", raw, {column: row[column] for column in ("template", "description", "fields")})
    elif kind == "volume":
        _put_row(conn, kind, raw, {"title": row["title"], "outline": row["outline"]})
    elif kind == "storyLine":
        _put_row(conn, kind, raw, {column: row[column] for column in ("title", "color", "description", "fields")})
    elif kind == "timeNode":
        _put_row(conn, kind, raw, {column: row[column] for column in ("parent_id", "title", "description")})
    elif kind == "material":
        _put_row(conn, kind, raw, {column: row[column] for column in ("title", "use_when", "body")})
    elif kind == "note":
        if _exists(conn, "note", item_id):
            _update(conn, "note", item_id, {"body": row["body"], "folder_id": row["folder_id"], "updated_at": _now()})
        else:
            _insert(conn, "note", row)
    elif kind == "noteFolder":
        if _exists(conn, "note_folder", item_id):
            _update(conn, "note_folder", item_id, {"title": row["title"], "parent_id": row["parent_id"]})
        else:
            _insert(conn, "note_folder", row)
    elif kind == "writingRule":
        if _exists(conn, "writing_rule", item_id):
            _update(conn, "writing_rule", item_id, {"text": row["text"], "enabled": row["enabled"], "scope": row["scope"],
                                                     "updated_at": _now()})
        else:
            _insert(conn, "writing_rule", row)
    else:  # pragma: no cover - HistoryKind 只有上面这几类
        raise ValueError(f"unknown history kind: {kind}")


_PARENTED = {"timeNode": "time_node", "planNode": "plan_node", "noteFolder": "note_folder"}


def take_back_item(package: str, version_id: str, kind: HistoryKind, item_id: str, also: list[tuple[str, str]]) -> dict[str, Any]:
    """`POST /history/{version_id}/take-back`：见文件头 ②。"""
    from .history import before_restore
    from .manuscript import _bump_revision

    plan = _plan(package, version_id, kind, item_id)
    if plan.why is not None:
        raise TakeBackRefused("cannot_take_back", plan.why)
    wanted = {(one["kind"], one["id"]) for one in plan.needs}
    ticked = set(also)
    extra = ticked - wanted
    if extra:
        raise TakeBackRefused("cannot_take_back", _not_needed(package, version_id, sorted(extra)))
    left = [one for one in plan.needs if (one["kind"], one["id"]) not in ticked]
    if left:
        words = "、".join(f"{one['why']}{_quoted(one['name'])}" for one in left)
        raise TakeBackRefused("needs_more", f"恢复当前项需要{words}，作品中已没有。请勾选后一起恢复。", plan.needs)
    before = before_restore(package)
    unplaced: list[str] = []
    with open_package(package) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            for key in plan.order:
                raw = plan.raws[key]
                table = _PARENTED.get(key[0])
                if table is not None and _cycle(conn, table, key[1], raw.row.get("parent_id")):
                    raise TakeBackRefused("cannot_take_back", "原来的上一级现在位于当前项之下。")
                _write(conn, key, raw, unplaced)
            revision = _bump_revision(conn)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
    restored = [plan.order[-1], *(key for key in plan.order[:-1])]
    return {
        "revision": revision, "beforeRestoreId": before["id"],
        "restored": [{"kind": key[0], "id": key[1]} for key in restored],
        "unplacedBeatIds": unplaced,
    }
