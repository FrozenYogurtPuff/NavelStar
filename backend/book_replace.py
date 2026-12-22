"""全书替换（EXP-BATCH11 单 30，作者 11-10「做，替换里面可以选择都替换哪些部分」；单子 orders/order-be-book-replace.md，合同 contracts/book-replace.json）。

- **八类，作者自己勾**（fe 11-11 提议、CONTROL 转；`PARTS`）：正文 / 章名 / 章纲 / 卷（卷名 + 卷纲）/ 计划节点（名字、正文、任意值字段）/ 设定卡（卡名、别名、
  说明、各刻说明、任意值字段）/ 关系（值、别名、说明、各刻说明、任意值字段）/ 参考资料（标题、什么时候用、正文）。缺省只勾正文（前端）。
- **一样一行**（`ReplaceRow`）：一章的正文、一张卡的别名、一张卡某一刻的说明、一格字段某一刻的值……各是一行，带 `key`；替换时前端回传取消勾的那几行
  （`excluded`）和勾上的锁着那几行（`lockedIncluded`）——锁着的缺省不换。
- **比对只有一个函数**（`find_matches`）：预览、替换、撤回核对都用它。纯子串、从前往后不重叠、扫的始终是同一份原文（「老鸦」→「老鸦儿」不越换越多）；
  不区分大小写时逐字比（同前端 `findReplace.ts` 的 `matchesAt`：`lower()` 不保长度，不能整串折了再找）。下标是 Python 的码点；节拍范围是 UTF-16，
  挪节拍时换算（`manuscript_structure.utf16_len`）。
- **字段值**：只换任意值（`type == "text"`）；单选 / 多选存的是选项 id，选项文字归分类字段表——命中了只报数（`choiceHits`），不换。
"""
from __future__ import annotations

import hashlib
import json
import sqlite3
from collections.abc import Iterable, Mapping
from dataclasses import dataclass
from datetime import UTC, datetime
from typing import Any, Literal
from uuid import uuid4

from pydantic import Field

from .app_requests import StrictRequest
from .locks import LockRef, effective_locks
from .manuscript_structure import utf16_len
from .response_models import ResponseModel
from .storage import load_work, normalize_chapter_title, open_package

ReplacePart = Literal["text", "chapterTitle", "chapterOutline", "volume", "planNode", "concept", "relation", "material"]
# 八类各管哪几格（`search.SEARCH_FIELDS` 那几格分了组）。
PARTS: dict[str, tuple[str, tuple[str, ...]]] = {
    "text": ("chapter", ("text",)),
    "chapterTitle": ("chapter", ("title",)),
    "chapterOutline": ("chapter", ("outline",)),
    "volume": ("volume", ("title", "outline")),
    "planNode": ("planNode", ("title", "body", "fieldValue")),
    "concept": ("concept", ("title", "aliases", "description", "snapshot", "fieldValue")),
    "relation": ("relation", ("value", "aliases", "description", "snapshot", "fieldValue")),
    "material": ("material", ("title", "useWhen", "body")),
}
# 每一行最多带几段片段（`count` 是全部处数）；片段前后各几个字。
SNIPPETS_PER_ROW = 5
SNIPPET_CONTEXT = 12

RowKind = Literal["chapter", "volume", "planNode", "concept", "relation", "material"]
SkipReason = Literal["chapter_title_invalid", "title_blank", "alias_blank", "alias_duplicate"]


class BookReplaceQuery(StrictRequest):
    find: str = Field(min_length=1, description="要找的字（纯子串，不认正则）")
    replace: str = Field(description="换成什么（可以是空串：删掉）")
    caseSensitive: bool = Field(description="区分大小写；不区分时逐字比")
    parts: list[ReplacePart] = Field(min_length=1, description="勾了哪几类（八类，见合同 parts）")


class BookReplaceBody(BookReplaceQuery):
    revision: int = Field(description="预览回包里的 revision；书在那之后变过 → 409 book_changed")
    excluded: list[str] = Field(description="作者取消勾的那几行的 key（没锁的）")
    lockedIncluded: list[str] = Field(description="锁着、作者勾上的那几行的 key；锁着的不在这里就不换")


class ReplaceSnippet(ResponseModel):
    before: str
    match: str
    after: str


class ReplaceRow(ResponseModel):
    """预览里的一行：一样东西的一格（一章的正文、一张卡的别名、一张卡某一刻的说明、一格任意值字段某一刻的值……）。"""

    key: str
    part: ReplacePart
    kind: RowKind
    id: str
    title: str
    path: str
    field: str
    timePointId: str | None
    slotId: str | None
    slotName: str | None
    count: int
    snippets: list[ReplaceSnippet]
    locked: bool
    skipReason: SkipReason | None


class ChoiceHit(ResponseModel):
    """单选 / 多选那一格的选项文字里命中了（存的是选项 id，不换，只报数）。"""

    kind: RowKind
    id: str
    title: str
    slotId: str
    slotName: str
    timePointId: str | None
    count: int


class BookReplacePreview(ResponseModel):
    revision: int
    rows: list[ReplaceRow]
    choiceHits: list[ChoiceHit]
    counts: dict[str, int]


class BookReplaceResult(ResponseModel):
    revision: int
    replaceId: str
    beforeVersionId: str
    counts: dict[str, int]
    rows: int


class BookReplaceStale(ResponseModel):
    """预览之后书变过（`POST /book-replace` 的 409）：书一格不动，前端重新预览。"""

    error: Literal["book_changed"]
    detail: str
    revision: int


class ReplaceRowRef(ResponseModel):
    key: str
    part: ReplacePart
    kind: RowKind
    id: str
    title: str
    field: str
    timePointId: str | None
    slotId: str | None


class BookReplaceUndone(ResponseModel):
    revision: int
    restored: int
    alreadyModified: list[ReplaceRowRef]


class BookReplaceMissing(ResponseModel):
    """撤回时认不得这个 replaceId（`POST /book-replace/{replace_id}/undo` 的 404），或已经撤回过（409）。"""

    error: Literal["replace_not_found", "already_undone"]
    detail: str


def find_matches(text: str, needle: str, case_sensitive: bool) -> list[tuple[int, int]]:
    """`needle` 在 `text` 里的每一处（码点下标，左闭右开），从前往后、互不重叠；扫的始终是同一份原文。预览、替换、撤回都用这一个。"""
    if not needle:
        return []
    out: list[tuple[int, int]] = []
    size, at = len(needle), 0
    while at + size <= len(text):
        if case_sensitive:
            hit = text.startswith(needle, at)
        else:
            hit = all(text[at + index] == needle[index] or text[at + index].lower() == needle[index].lower() for index in range(size))
        if hit:
            out.append((at, at + size))
            at += size
        else:
            at += 1
    return out


def replaced(text: str, matches: list[tuple[int, int]], replacement: str) -> str:
    """把 `matches` 那几处（`find_matches` 给的）都换成 `replacement`；不再在换出来的字里找。"""
    pieces: list[str] = []
    cursor = 0
    for start, end in matches:
        pieces += [text[cursor:start], replacement]
        cursor = end
    pieces.append(text[cursor:])
    return "".join(pieces)


# —— 一样一行：作品里勾了的那几类的每一格 ——


@dataclass
class _Target:
    part: str
    kind: str
    id: str
    title: str
    path: str
    field: str
    time_point_id: str | None
    slot_id: str | None
    slot_name: str | None
    value: str | list[str]  # 别名那一行是一张表，别的都是一串字
    locks: tuple[LockRef, ...]

    @property
    def key(self) -> str:
        return "|".join((self.kind, self.id, self.field, self.time_point_id or "", self.slot_id or ""))

    def ref(self) -> dict[str, Any]:
        return {"key": self.key, "part": self.part, "kind": self.kind, "id": self.id, "title": self.title, "field": self.field,
                "timePointId": self.time_point_id, "slotId": self.slot_id}


@dataclass
class _Choice:
    kind: str
    id: str
    title: str
    slot_id: str
    slot_name: str
    time_point_id: str | None
    shown: str


@dataclass
class _Row:
    target: _Target
    matches: list[list[tuple[int, int]]]  # 一串字是一组；别名一个一组
    new: str | list[str]
    skip: str | None
    locked: bool

    @property
    def count(self) -> int:
        return sum(len(group) for group in self.matches)


# 换成空就不换的那几格（卷名不许空，`manuscript` 的 volume title must not be blank；别的标题同提议那一路的规矩）。章名另有 `chapter_title_invalid`。
_TITLES = frozenset({("volume", "title"), ("planNode", "title"), ("concept", "title"), ("material", "title")})


def _walk(work: Mapping[str, Any], parts: Iterable[str]) -> tuple[list[_Target], list[_Choice]]:
    """勾了的那几类的每一格（不管中没中），外加单选 / 多选那几格（只报数）。次序同全书搜索：章、卷、计划节点、设定卡、关系、资料。"""
    from .search import _shown, _template

    wanted = set(parts)
    targets: list[_Target] = []
    choices: list[_Choice] = []
    volumes = {str(volume["id"]): volume for volume in work.get("volumes", [])}
    for chapter in work.get("chapters", []):
        chapter_id, title = str(chapter["id"]), str(chapter.get("title", ""))
        path = str(volumes.get(str(chapter.get("volumeId")), {}).get("title", ""))
        for part, field in (("text", "text"), ("chapterTitle", "title"), ("chapterOutline", "outline")):
            if part in wanted:
                targets.append(_Target(part, "chapter", chapter_id, title, path, field, None, None, None, str(chapter.get(field) or ""),
                                       (LockRef("chapter", chapter_id),)))
    if "volume" in wanted:
        for volume in work.get("volumes", []):
            for field in ("title", "outline"):
                targets.append(_Target("volume", "volume", str(volume["id"]), str(volume.get("title", "")), "", field, None, None, None,
                                       str(volume.get(field) or ""), (LockRef("volume", str(volume["id"])),)))
    if "planNode" in wanted:
        lines = {str(line["id"]): line for line in work.get("lines", [])}
        for node in work.get("nodes", []):
            node_id, title = str(node["id"]), str(node.get("title", ""))
            line = lines.get(str(node.get("lineId"))) or {}
            locks = (LockRef("plan_node", node_id),)
            for field in ("title", "body"):
                targets.append(_Target("planNode", "planNode", node_id, title, str(line.get("title", "")), field, None, None, None,
                                       str(node.get(field) or ""), locks))
            values = node.get("fieldValues") or {}
            for slot in _template(line.get("fields") or []):
                slot_id = str(slot["id"])
                if slot_id not in values:
                    continue
                if slot.get("type") == "text":
                    if isinstance(values[slot_id], str):
                        targets.append(_Target("planNode", "planNode", node_id, title, str(line.get("title", "")), "fieldValue", None, slot_id,
                                               str(slot["name"]), values[slot_id], locks))
                else:
                    choices.append(_Choice("planNode", node_id, title, slot_id, str(slot["name"]), None, _shown(slot, values[slot_id])))
    templates = {(str(item.get("kind")), str(item.get("name"))): _template(item.get("fields") or []) for item in work.get("cardCategories", [])}
    concepts = {str(concept["id"]): concept for concept in work.get("concepts", [])}
    for kind, cards in (("concept", work.get("concepts", [])), ("relation", work.get("relations", []))):
        if kind not in wanted:
            continue
        for card in cards:
            card_id = str(card["id"])
            if kind == "concept":
                title, first = str(card.get("title", "")), "title"
            else:
                a, b = concepts.get(str(card.get("aId")), {}), concepts.get(str(card.get("bId")), {})
                title, first = f"{a.get('title', card.get('aId', ''))} ↔ {b.get('title', card.get('bId', ''))}", "value"
            card_lock = LockRef("card", card_id)
            for field in (first, "description"):
                targets.append(_Target(kind, kind, card_id, title, "", field, None, None, None, str(card.get(field) or ""), (card_lock,)))
            targets.append(_Target(kind, kind, card_id, title, "", "aliases", None, None, None,
                                   [str(alias) for alias in card.get("aliases") or []], (card_lock,)))
            for time_id, text in (card.get("snapshots") or {}).items():
                targets.append(_Target(kind, kind, card_id, title, "", "snapshot", str(time_id), None, None, str(text),
                                       (card_lock, LockRef("card_version", card_id, str(time_id)))))
            stored = card.get("fieldValues") or {}
            for slot in templates.get((kind, str(card.get("type", ""))), []):
                slot_id = str(slot["id"])
                for moment, value in (stored.get(slot_id) or {}).items():
                    time_id = None if moment == "" else str(moment)
                    if slot.get("type") == "text":
                        if isinstance(value, str):
                            targets.append(_Target(kind, kind, card_id, title, "", "fieldValue", time_id, slot_id, str(slot["name"]), value,
                                                   (card_lock, LockRef("card_version", card_id, time_id or "origin"))))
                    else:
                        choices.append(_Choice(kind, card_id, title, slot_id, str(slot["name"]), time_id, _shown(slot, value)))
    if "material" in wanted:
        for material in work.get("materials", []):
            for field in ("title", "useWhen", "body"):
                targets.append(_Target("material", "material", str(material["id"]), str(material.get("title", "")), "", field, None, None, None,
                                       str(material.get(field) or ""), (LockRef("material", str(material["id"])),)))
    return targets, choices


def _skip(target: _Target, new: str | list[str]) -> str | None:
    if isinstance(new, list):
        stripped = [alias.strip() for alias in new]
        if any(not alias for alias in stripped):
            return "alias_blank"
        return "alias_duplicate" if len(set(stripped)) != len(stripped) else None
    if (target.kind, target.field) == ("chapter", "title"):
        normalized = normalize_chapter_title(new)
        return None if normalized and normalized == new.strip() else "chapter_title_invalid"
    return "title_blank" if (target.kind, target.field) in _TITLES and not new.strip() else None


def _plan(work: Mapping[str, Any], query: BookReplaceQuery) -> tuple[list[_Row], list[_Choice]]:
    """每一格中了几处、换完是什么、换不换得了、锁没锁（预览、替换都是这一份）。只回中了的。"""
    targets, choices = _walk(work, query.parts)
    effective = effective_locks(work)
    rows: list[_Row] = []
    for target in targets:
        values = target.value if isinstance(target.value, list) else [target.value]
        matches = [find_matches(value, query.find, query.caseSensitive) for value in values]
        if not any(matches):
            continue
        replaced_values = [replaced(value, group, query.replace) for value, group in zip(values, matches, strict=True)]
        new: str | list[str] = replaced_values if isinstance(target.value, list) else replaced_values[0]
        rows.append(_Row(target, matches, new, _skip(target, new), any(ref in effective for ref in target.locks)))
    hits = [(choice, len(find_matches(choice.shown, query.find, query.caseSensitive))) for choice in choices]
    return rows, [choice for choice, count in hits if count]


def _snippets(row: _Row) -> list[dict[str, str]]:
    values = row.target.value if isinstance(row.target.value, list) else [row.target.value]
    out: list[dict[str, str]] = []
    for value, group in zip(values, row.matches, strict=True):
        for start, end in group:
            if len(out) == SNIPPETS_PER_ROW:
                return out
            out.append({"before": value[max(0, start - SNIPPET_CONTEXT):start], "match": value[start:end],
                        "after": value[end:end + SNIPPET_CONTEXT]})
    return out


def preview(package: str, query: BookReplaceQuery) -> dict[str, Any]:
    work = load_work(package)
    rows, choices = _plan(work, query)
    counts: dict[str, int] = dict.fromkeys(query.parts, 0)
    for row in rows:
        if row.skip is None:
            counts[row.target.part] += row.count
    return {
        "revision": int(work["revision"]),
        "rows": [{**row.target.ref(), "path": row.target.path, "slotName": row.target.slot_name, "count": row.count,
                  "snippets": _snippets(row), "locked": row.locked, "skipReason": row.skip} for row in rows],
        "choiceHits": [{"kind": choice.kind, "id": choice.id, "title": choice.title, "slotId": choice.slot_id, "slotName": choice.slot_name,
                        "timePointId": choice.time_point_id,
                        "count": len(find_matches(choice.shown, query.find, query.caseSensitive))} for choice in choices],
        "counts": counts,
    }


# —— 替换：一个写事务 ——

RECORD_TABLE = "book_replace"


def _ensure_table(conn: sqlite3.Connection) -> None:
    # 撤回要用的那一份记在作品库里、和替换同一个事务写（同 `tombstone` 那张：只加表、不升 schema，打开时没有就建）。
    conn.execute(f"""CREATE TABLE IF NOT EXISTS {RECORD_TABLE} (
      id TEXT PRIMARY KEY, created_at TEXT NOT NULL, undone_at TEXT, payload_json TEXT NOT NULL)""")


def _stale(revision: int) -> Any:
    from fastapi.responses import JSONResponse

    return JSONResponse(status_code=409, content={"error": "book_changed", "detail": "书在预览之后改过了，请重新预览。", "revision": revision})


def _chosen(row: _Row, body: BookReplaceBody) -> bool:
    if row.skip is not None:
        return False
    return row.target.key in body.lockedIncluded if row.locked else row.target.key not in body.excluded


def _u16_offsets(text: str) -> list[int]:
    """码点下标 → UTF-16 下标（`offsets[i]` 是第 i 个码点之前有几个 UTF-16 单元；最后一格是整串）。节拍范围、拆章 offset 都按 UTF-16。"""
    out = [0]
    for ch in text:
        out.append(out[-1] + (2 if ord(ch) > 0xFFFF else 1))
    return out


def shift_beat_ranges(text: str, matches: list[tuple[int, int]], replacement: str,
                      ranges: Mapping[str, tuple[int, int] | None]) -> dict[str, tuple[int, int] | None]:
    """按每一处替换挪节拍范围（同前端 `manuscript.ts` 的 `shiftBeatRangesAcrossEdits`）：端点前面结束的替换都算上长度差；端点跨在一处替换中间时
    整处算进这条范围（起点退到替换开头、终点推到替换结尾）。全按 UTF-16。没有范围的照旧没有。"""
    offsets = _u16_offsets(text)
    size = utf16_len(replacement)
    edits = [(offsets[start], offsets[end]) for start, end in matches]

    def shifted(offset: int, association: int) -> int:
        shift = 0
        for start, end in edits:
            if end <= offset:
                shift += size - (end - start)
                continue
            if start >= offset:
                break
            return start + shift + (size if association > 0 else 0)
        return offset + shift

    return {beat_id: None if span is None else (shifted(span[0], -1), shifted(span[1], 1)) for beat_id, span in ranges.items()}


def _spans(value: str, matches: list[tuple[int, int]], replacement: str) -> list[list[Any]]:
    """撤回用：换完那一串里每一处替换在哪（码点）、原来是什么字（不区分大小写时原来的写法可能各不一样）。"""
    out: list[list[Any]] = []
    shift = 0
    for start, end in matches:
        at = start + shift
        out.append([at, at + len(replacement), value[start:end]])
        shift += len(replacement) - (end - start)
    return out


def _hash(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


_COLUMNS = {
    ("chapter", "text"): ("chapter", "text"), ("chapter", "title"): ("chapter", "title"), ("chapter", "outline"): ("chapter", "outline"),
    ("volume", "title"): ("volume", "title"), ("volume", "outline"): ("volume", "outline"),
    ("planNode", "title"): ("plan_node", "title"), ("planNode", "body"): ("plan_node", "body"),
    ("concept", "title"): ("concept", "title"), ("concept", "description"): ("concept", "description"),
    ("relation", "value"): ("relation", "value"), ("relation", "description"): ("relation", "description"),
    ("material", "title"): ("material", "title"), ("material", "useWhen"): ("material", "use_when"), ("material", "body"): ("material", "body"),
}


def _read(conn: sqlite3.Connection, item: Mapping[str, Any]) -> str | list[str] | None:
    """这一格此刻在库里是什么（撤回核对用）；那一样不在了是 None。"""
    kind, item_id, field = item["kind"], item["id"], item["field"]
    if (kind, field) in _COLUMNS:
        table, column = _COLUMNS[(kind, field)]
        row = conn.execute(f"SELECT {column} FROM {table} WHERE id = ?", (item_id,)).fetchone()
        return None if row is None else str(row[0])
    if field == "aliases":
        row = conn.execute(f"SELECT aliases_json FROM {kind} WHERE id = ?", (item_id,)).fetchone()
        return None if row is None else [str(alias) for alias in json.loads(row[0] or "[]")]
    if field == "snapshot":
        row = conn.execute("SELECT text FROM card_snapshot WHERE card_id = ? AND card_kind = ? AND time_point_id = ?",
                           (item_id, kind, item["timePointId"])).fetchone()
        return None if row is None else str(row[0])
    if kind == "planNode":
        row = conn.execute("SELECT fields_json FROM plan_node WHERE id = ?", (item_id,)).fetchone()
        values = json.loads(row[0]) if row is not None and row[0] else {}
        value = values.get(item["slotId"]) if isinstance(values, dict) else None
        return value if isinstance(value, str) else None
    row = conn.execute("SELECT value_json FROM card_field_value WHERE card_id = ? AND card_kind = ? AND field_id = ? AND time_point_id = ?",
                       (item_id, kind, item["slotId"], item["timePointId"] or "")).fetchone()
    value = None if row is None else json.loads(row[0])
    return value if isinstance(value, str) else None


def _write(conn: sqlite3.Connection, item: Mapping[str, Any], value: str | list[str]) -> None:
    kind, item_id, field = item["kind"], item["id"], item["field"]
    if (kind, field) in _COLUMNS:
        table, column = _COLUMNS[(kind, field)]
        version = ", version = version + 1" if (kind, field) == ("chapter", "text") else ""
        conn.execute(f"UPDATE {table} SET {column} = ?{version} WHERE id = ?", (value, item_id))
    elif field == "aliases":
        conn.execute(f"UPDATE {kind} SET aliases_json = ? WHERE id = ?", (json.dumps(value, ensure_ascii=False), item_id))
    elif field == "snapshot":
        conn.execute("UPDATE card_snapshot SET text = ? WHERE card_id = ? AND card_kind = ? AND time_point_id = ?",
                     (value, item_id, kind, item["timePointId"]))
    elif kind == "planNode":
        row = conn.execute("SELECT fields_json FROM plan_node WHERE id = ?", (item_id,)).fetchone()
        values = json.loads(row[0]) if row is not None and row[0] else {}
        values[item["slotId"]] = value
        conn.execute("UPDATE plan_node SET fields_json = ? WHERE id = ?", (json.dumps(values, ensure_ascii=False, sort_keys=True), item_id))
    else:
        conn.execute("UPDATE card_field_value SET value_json = ? WHERE card_id = ? AND card_kind = ? AND field_id = ? AND time_point_id = ?",
                     (json.dumps(value, ensure_ascii=False), item_id, kind, item["slotId"], item["timePointId"] or ""))


def _beat_ranges(conn: sqlite3.Connection, chapter_id: str) -> dict[str, tuple[int, int] | None]:
    rows = conn.execute("SELECT id, range_start, range_end FROM beat WHERE chapter_id = ? ORDER BY position", (chapter_id,)).fetchall()
    return {str(row[0]): None if row[1] is None or row[2] is None else (int(row[1]), int(row[2])) for row in rows}


def _put_beat_ranges(conn: sqlite3.Connection, ranges: Mapping[str, Any]) -> None:
    conn.executemany("UPDATE beat SET range_start = ?, range_end = ? WHERE id = ?",
                     [(None if span is None else span[0], None if span is None else span[1], beat_id) for beat_id, span in ranges.items()])


def _apply(conn: sqlite3.Connection, row: _Row, replacement: str) -> dict[str, Any]:
    """换一行，回撤回要用的那一份：别名记换前换后两张表；一串字记换完的哈希和每一处原来的字（不存两份全文）；正文另记节拍换前换后。"""
    target, item = row.target, row.target.ref()
    _write(conn, item, row.new)
    if isinstance(row.new, list):
        return {**item, "before": target.value, "after": row.new}
    record = {**item, "afterHash": _hash(row.new), "spans": _spans(str(target.value), row.matches[0], replacement)}
    if (target.kind, target.field) == ("chapter", "text"):
        before = _beat_ranges(conn, target.id)
        after = shift_beat_ranges(str(target.value), row.matches[0], replacement, before)
        _put_beat_ranges(conn, after)
        record |= {"beatsBefore": before, "beatsAfter": after}
    return record


HISTORY_LABEL_PREFIX = "全书替换前："
"""「替换前」那一份的名字开头（前端 `history/versions.ts` 认它：带这个开头的 before-restore 印后端这句名字，别的照旧叫「还原前」）。"""
HISTORY_WORD_LIMIT = 12
"""名字里旧词、新词各留几个字，多的截掉、补「…」。"""


def _clip(word: str) -> str:
    one_line = " ".join(word.split())
    return one_line if len(one_line) <= HISTORY_WORD_LIMIT else one_line[:HISTORY_WORD_LIMIT] + "…"


def history_label(find: str, replace: str) -> str:
    """「全书替换前：「北衙」→「南衙」」。换行、连着的空白收成一个空格（名字只占一行），太长截断。"""
    return f"{HISTORY_LABEL_PREFIX}「{_clip(find)}」→「{_clip(replace)}」"


def replace_book(package: str, body: BookReplaceBody) -> Any:
    from .history import create_version
    from .manuscript import _bump_revision

    work = load_work(package)
    if int(work["revision"]) != body.revision:
        return _stale(int(work["revision"]))
    rows = [row for row in _plan(work, body)[0] if _chosen(row, body)]
    # 「替换前」那一份（同整本还原、「只拿回这一章」存的那一种；source 照用 before-restore，前端那几张来源表不用跟着加）。名字写明是全书替换、带上
    # 旧词新词（FINDWRITE 第 5 节，作者 12-22：~~「全书替换前」~~，历史里看不出是哪一次替换留下的；前端只认这个前缀印标签，见 `history_label`）。
    version = create_version(package, source="before-restore", label=history_label(body.find, body.replace))
    with open_package(package) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            current = int(conn.execute("SELECT revision FROM work WHERE id = 1").fetchone()[0])
            if current != body.revision:  # 预览和存版本之间又有人写了
                conn.rollback()
                return _stale(current)
            records = [_apply(conn, row, body.replace) for row in rows]
            revision = _bump_revision(conn)
            _ensure_table(conn)
            replace_id = uuid4().hex
            payload = {"v": 1, "find": body.find, "replace": body.replace, "caseSensitive": body.caseSensitive, "rows": records}
            conn.execute(f"INSERT INTO {RECORD_TABLE}(id, created_at, payload_json) VALUES (?, ?, ?)",
                         (replace_id, datetime.now(UTC).isoformat(), json.dumps(payload, ensure_ascii=False)))
            conn.commit()
        except Exception:
            conn.rollback()
            raise
    # 书提交以后，同一次替换也做在那几章的索引上（`book_replace_index`，CONTROL 11-10 补）；改不成只记日志，不影响这一次替换。
    from . import book_replace_index

    book_replace_index.patch(package, replace_id, {row.target.id: (str(row.target.value), str(row.new)) for row in rows
                                                   if (row.target.kind, row.target.field) == ("chapter", "text")},
                             body.find, body.replace, body.caseSensitive)
    counts: dict[str, int] = dict.fromkeys(body.parts, 0)
    for row in rows:
        counts[row.target.part] += row.count
    return {"revision": revision, "replaceId": replace_id, "beforeVersionId": str(version["id"]), "counts": counts, "rows": len(rows)}


# —— 撤回 ——


def _missing(status: int, error: str, detail: str) -> Any:
    from fastapi.responses import JSONResponse

    return JSONResponse(status_code=status, content={"error": error, "detail": detail})


def _before_of(current: str, spans: list[list[Any]]) -> str:
    pieces: list[str] = []
    cursor = 0
    for start, end, original in spans:
        pieces += [current[cursor:start], original]
        cursor = end
    pieces.append(current[cursor:])
    return "".join(pieces)


def _ranges_of(raw: Mapping[str, Any]) -> dict[str, tuple[int, int] | None]:
    return {beat_id: None if span is None else (int(span[0]), int(span[1])) for beat_id, span in raw.items()}


def undo_replace(package: str, replace_id: str) -> Any:
    """只撤那一次换掉的那几行：此刻还是换完那个样子的放回去；之后改过的（或那一样不在了、正文那一章节拍动过）跳过、列出来。"""
    from .manuscript import _bump_revision

    with open_package(package) as conn:
        _ensure_table(conn)
        conn.execute("BEGIN IMMEDIATE")
        try:
            found = conn.execute(f"SELECT undone_at, payload_json FROM {RECORD_TABLE} WHERE id = ?", (replace_id,)).fetchone()
            if found is None:
                conn.rollback()
                return _missing(404, "replace_not_found", "没有这一次全书替换")
            if found[0] is not None:
                conn.rollback()
                return _missing(409, "already_undone", "这一次全书替换已经撤回过了")
            restored, modified = 0, []
            for item in json.loads(found[1])["rows"]:
                current = _read(conn, item)
                ref = {key: item[key] for key in ("key", "part", "kind", "id", "title", "field", "timePointId", "slotId")}
                if "after" in item:
                    if current != item["after"]:
                        modified.append(ref)
                        continue
                    _write(conn, item, item["before"])
                else:
                    if not isinstance(current, str) or _hash(current) != item["afterHash"]:
                        modified.append(ref)
                        continue
                    if "beatsAfter" in item:
                        if _beat_ranges(conn, item["id"]) != _ranges_of(item["beatsAfter"]):
                            modified.append(ref)
                            continue
                        _put_beat_ranges(conn, _ranges_of(item["beatsBefore"]))
                    _write(conn, item, _before_of(current, item["spans"]))
                restored += 1
            revision = _bump_revision(conn) if restored else int(conn.execute("SELECT revision FROM work WHERE id = 1").fetchone()[0])
            conn.execute(f"UPDATE {RECORD_TABLE} SET undone_at = ? WHERE id = ?", (datetime.now(UTC).isoformat(), replace_id))
            conn.commit()
        except Exception:
            conn.rollback()
            raise
    # 撤回以后正文哈希又对上的那几章，放回替换前那几行索引（`book_replace_index.restore`）；对不上的照旧排队重新索引。
    from . import book_replace_index

    book_replace_index.restore(package, replace_id)
    return {"revision": revision, "restored": restored, "alreadyModified": modified}
