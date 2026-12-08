"""Keyword search over the loaded work aggregate."""
from __future__ import annotations

from collections.abc import Callable, Iterable, Mapping
from typing import Any

from . import field_templates
from .history_compare import first_line
from .projection import point_ranks

MAX_SEARCH_RESULTS = 200
DEFAULT_SEARCH_LIMIT = 50
# 每一域搜哪几格、命中按什么次序出来（域序是这张表的次序，域内是每一行的次序；卡的快照、字段值按故事时间）。
# 单子 be-search（EXP-BATCH4 单 21 · B4）补了四样：设定卡、关系卡的 `aliases`（别名）和 `fieldValue`（分类字段表里每一格的值，最初那一份
# 和每一刻），关系卡的 `value`（关系的值，线上那个字），计划节点的 `fieldValue`（所在那条线的节点模板里每一格）。~~设定卡只搜
# title / description / snapshot、关系只搜 description / snapshot~~：面板写着搜「设定」，「练气」「北衙门」这种只在字段值、别名里的字搜不到。
SEARCH_FIELDS = {
    "chapter": ("title", "text", "outline"),
    "volume": ("title", "outline"),
    "planNode": ("title", "body", "fieldValue"),
    "concept": ("title", "aliases", "description", "snapshot", "fieldValue"),
    "relation": ("value", "aliases", "description", "snapshot", "fieldValue"),
    "material": ("title", "useWhen", "body"),
    # 单子 SEARCHALL（EXP-BATCH46 第 3 条，作者 12-08 批）补的四类，排在原来六类后面（原来那六类的次序、截断不变）。`kind` 和前端卡的类名同名
    # （`cardTemplates.ts` 的 `line` / `timeNode` / `writingRule` / `note`）：前端 `cardDirectory.ts` 的 `hitCard` 拿 `kind` 直接当卡的类。
    # 故事线连「作用描述」一起搜（exp 那一条只写了名字；作用描述也是作者写在线上、屏幕上看得见的字）；时间轴的文件夹（分组）和时间点同一类
    # （同时间轴卡、同 `TimeNode`）；笔记没有单独的标题，整张就是正文，标题是正文第一行（只搜一格，不然第一行的字每次都中两条）。
    "line": ("title", "description"),
    "timeNode": ("title", "description"),
    "writingRule": ("text",),
    "note": ("body",),
}


def _shown(slot: Mapping[str, Any], value: Any) -> str:
    """一格字段值在屏幕上的字：任意值原样；单选是选项文字；多选是选项文字用「、」连起来（同 `field_templates.summary_line`）。
    存的是选项 id——**按 id 搜不到**，作者看不见 id。认不出的选项 id 跳过（`field_templates.value_text`）。"""
    text = field_templates.value_text(slot, value)
    return "、".join(text) if isinstance(text, list) else (text or "")


def _template(fields: Iterable[Any]) -> list[Mapping[str, Any]]:
    return [slot for slot in fields if isinstance(slot, Mapping) and "id" in slot and "name" in slot]


def _excerpt(text: str, start: int, end: int) -> str:
    left = max(0, start - 30)
    right = min(len(text), end + 30)
    return ("…" if left else "") + text[left:right] + ("…" if right < len(text) else "")


def _hit(
    kind: str,
    item: Mapping[str, Any],
    title: str,
    path: str,
    field: str,
    text: str,
    query: str,
    time_point_id: str | None = None,
    slot: Mapping[str, Any] | None = None,
) -> dict[str, Any] | None:
    count = text.count(query)
    if not count:
        return None
    start = text.find(query)
    hit = {
        "kind": kind,
        "id": str(item["id"]),
        "title": title,
        "path": path,
        "field": field,
        "timePointId": time_point_id,
        "count": count,
        "excerpt": _excerpt(text, start, start + len(query)),
    }
    if slot is not None:
        # 字段值那一条才有这两格：是哪一格（id 稳定、改名不变，名字是搜的那一刻模板里的）。别的命中没有这两格（`SearchHit` 里可选）。
        hit["fieldId"] = str(slot["id"])
        hit["fieldName"] = str(slot["name"])
    return hit


class _Full(Exception):
    """命中已经收到 limit + 1 条：后面的不用再找了，截断提示只要知道「还有」（EXP-BATCH45 第 3 条）。"""


def search_work(
    work: Mapping[str, Any], query: str, limit: int = DEFAULT_SEARCH_LIMIT
) -> dict[str, Any]:
    """Search author-facing fields in deterministic domain and field order.

    命中收到 limit + 1 条就停（EXP-BATCH45 第 3 条；~~全部收完再截~~）：次序是固定的，前 limit 条、每条的命中次数、`truncated`
    （多于 limit 条）都和收完再截一样。
    """
    if not query.strip():
        return {"query": query, "truncated": False, "hits": []}

    hits: list[dict[str, Any]] = []

    def add(
        kind: str,
        item: Mapping[str, Any],
        title: str,
        path: str,
        field: str,
        text: str,
        time_point_id: str | None = None,
        slot: Mapping[str, Any] | None = None,
    ) -> None:
        hit = _hit(kind, item, title, path, field, text, query, time_point_id, slot)
        if hit is not None:
            hits.append(hit)
            if len(hits) > limit:
                raise _Full

    try:
        _walk(work, add)
    except _Full:
        pass
    return {"query": query, "truncated": len(hits) > limit, "hits": hits[:limit]}


def _walk(work: Mapping[str, Any], add: Callable[..., None]) -> None:
    """按域序、域内格子次序把每一格交给 `add`（`SEARCH_FIELDS` 那张表的次序）。"""
    volumes = {str(volume["id"]): volume for volume in work.get("volumes", [])}

    for chapter in work.get("chapters", []):
        volume = volumes.get(str(chapter.get("volumeId")))
        path = f"{volume['title']} / {chapter['title']}" if volume else ""
        for field in SEARCH_FIELDS["chapter"]:
            add(
                "chapter",
                chapter,
                str(chapter.get("title", "")),
                path,
                field,
                str(chapter.get(field, "")),
            )

    for volume in work.get("volumes", []):
        for field in SEARCH_FIELDS["volume"]:
            add(
                "volume",
                volume,
                str(volume.get("title", "")),
                "",
                field,
                str(volume.get(field, "")),
            )

    lines = {str(line["id"]): line for line in work.get("lines", [])}
    nodes = {str(node["id"]): node for node in work.get("nodes", [])}

    def plan_path(node: Mapping[str, Any]) -> str:
        parts: list[str] = []
        line = lines.get(str(node.get("lineId")))
        if line is not None:
            parts.append(str(line.get("title", "")))
        parents: list[str] = []
        parent_id = node.get("parentId")
        seen: set[str] = set()
        while parent_id is not None and str(parent_id) not in seen:
            seen.add(str(parent_id))
            parent = nodes.get(str(parent_id))
            if parent is None:
                break
            parents.append(str(parent.get("title", "")))
            parent_id = parent.get("parentId")
        parts.extend(reversed(parents))
        parts.append(str(node.get("title", "")))
        return " / ".join(part for part in parts if part) if len(parts) > 1 else ""

    for node in work.get("nodes", []):
        title = str(node.get("title", ""))
        path = plan_path(node)
        for field in ("title", "body"):
            add("planNode", node, title, path, field, str(node.get(field, "")))
        # 字段值不随时间（`timePointId` 是 None）；只搜所在那条线节点模板里的格子——挪到别的线上、模板里没有的那几格屏幕上不显示，也不搜。
        line = lines.get(str(node.get("lineId"))) or {}
        values = node.get("fieldValues") or {}
        for slot in _template(line.get("fields") or []):
            if str(slot["id"]) in values:
                add("planNode", node, title, path, "fieldValue", _shown(slot, values[str(slot["id"])]), None, slot)

    concepts = {str(concept["id"]): concept for concept in work.get("concepts", [])}
    ranks = point_ranks(work)
    templates = {
        (str(item.get("kind")), str(item.get("name"))): _template(item.get("fields") or [])
        for item in work.get("cardCategories", [])
    }

    def story_order(keys: Iterable[str]) -> list[str]:
        return sorted(keys, key=lambda value: (ranks.get(value, float("inf")), str(value)))

    def add_card_tail(kind: str, card: Mapping[str, Any], title: str) -> None:
        """一张卡的说明、各刻快照、字段值（`SEARCH_FIELDS` 里 description 起那几格）。"""
        add(kind, card, title, "", "description", str(card.get("description", "")))
        snapshots = card.get("snapshots", {})
        for time_id in story_order(snapshots):
            add(kind, card, title, "", "snapshot", str(snapshots[time_id]), str(time_id))
        # 字段值：只搜卡现在分类的字段表里的格子（不在里面的值留着、不显示，也不搜），按字段表的次序；每一格先最初那一份（键是空串，
        # `timePointId` 是 None），再按故事时间各刻。某一刻存的空值（「从这一刻起清空」）是空字，搜不到。
        name = str(card.get("type", ""))
        stored = card.get("fieldValues") or {}
        for slot in templates.get((kind, name), []) if name else []:
            moments = stored.get(str(slot["id"])) or {}
            if "" in moments:
                add(kind, card, title, "", "fieldValue", _shown(slot, moments[""]), None, slot)
            for time_id in story_order(key for key in moments if key != ""):
                add(kind, card, title, "", "fieldValue", _shown(slot, moments[time_id]), str(time_id), slot)

    def aliases(card: Mapping[str, Any]) -> str:
        # 别名一张卡一条，几个别名用「、」连起来（卡上就是这么列的）；几个别名都中，`count` 是加起来的处数。
        return "、".join(str(alias) for alias in card.get("aliases") or [])

    for concept in work.get("concepts", []):
        title = str(concept.get("title", ""))
        add("concept", concept, title, "", "title", title)
        add("concept", concept, title, "", "aliases", aliases(concept))
        add_card_tail("concept", concept, title)

    for relation in work.get("relations", []):
        a = concepts.get(str(relation.get("aId")), {})
        b = concepts.get(str(relation.get("bId")), {})
        title = (
            f"{a.get('title', relation.get('aId', ''))}"
            f" ↔ {b.get('title', relation.get('bId', ''))}"
        )
        add("relation", relation, title, "", "value", str(relation.get("value", "")))
        add("relation", relation, title, "", "aliases", aliases(relation))
        add_card_tail("relation", relation, title)

    for material in work.get("materials", []):
        title = str(material.get("title", ""))
        for field in SEARCH_FIELDS["material"]:
            add(
                "material",
                material,
                title,
                "",
                field,
                str(material.get(field, "")),
            )

    # —— SEARCHALL 补的四类（次序同 `SEARCH_FIELDS`）——
    for line in sorted(work.get("lines", []), key=lambda one: int(one.get("position", 0))):
        title = str(line.get("title", ""))
        for field in SEARCH_FIELDS["line"]:
            add("line", line, title, "", field, str(line.get(field, "")))

    # 时间轴按 `GET /work` 给的次序（父在前、同一层按 `position`，同 `point_ranks` 读的那一份）；`path` 是所在的文件夹一层层往下，同计划节点。
    time_nodes = {str(node["id"]): node for node in work.get("timeNodes", [])}
    for node in work.get("timeNodes", []):
        title = str(node.get("title", ""))
        path = _folder_path(time_nodes, node.get("parentId"), title)
        for field in SEARCH_FIELDS["timeNode"]:
            add("timeNode", node, title, path, field, str(node.get(field, "")))

    # 守则、笔记的标题是正文第一行不空的那一行（同前端 `cardTemplates.ts` 的守则卡、`model.ts` 的 `noteTitle`）。命中了就一定有不空的字，
    # 用不着「新笔记」「第 N 条写作守则」那两个兜底。
    for rule in work.get("writingRules", []):
        text = str(rule.get("text", ""))
        add("writingRule", rule, first_line(text), "", "text", text)

    folders = {str(folder["id"]): folder for folder in work.get("noteFolders", [])}
    for note in work.get("notes", []):
        body = str(note.get("body", ""))
        title = first_line(body)
        add("note", note, title, _folder_path(folders, note.get("folderId"), title), "body", body)


def _folder_path(folders: Mapping[str, Mapping[str, Any]], parent_id: Any, title: str) -> str:
    """「外层文件夹 / 里层文件夹 / 自己」；不在任何文件夹里是空串（同计划节点的 `path`：没有上一层就不写）。成环、断链停在断的那一层。"""
    parents: list[str] = []
    seen: set[str] = set()
    while parent_id is not None and str(parent_id) not in seen:
        seen.add(str(parent_id))
        parent = folders.get(str(parent_id))
        if parent is None:
            break
        parents.append(str(parent.get("title", "")))
        parent_id = parent.get("parentId")
    if not parents:
        return ""
    return " / ".join(part for part in [*reversed(parents), title] if part)


def concept_mentions(work: Mapping[str, Any], concept: Mapping[str, Any]) -> int:
    """一张概念卡在正文里出场几处：名字和每个别名逐个在各章正文里找，按（章，位置）去重。

    同 `read_card` 的 appearances（`agent._read_appearances_result`）那一份的算法，数出来就是它回的 `total`（一共几处；~~它回的条数~~——单子
    order-be-tool-caps 起 `hits` 一页最多 30 处）：删卡那一句「正文里还有 N 处出场」（E 单，CONTROL 定）和 AI 读卡读到的对得上。
    """
    terms = [str(concept.get("title", ""))] + [str(alias) for alias in concept.get("aliases") or []]
    seen: set[tuple[str, int]] = set()
    for chapter in work.get("chapters", []):
        text = str(chapter.get("text", ""))
        for term in terms:
            if not term:
                continue
            start = 0
            while (pos := text.find(term, start)) >= 0:
                seen.add((str(chapter.get("id")), pos))
                start = pos + len(term)
    return len(seen)


__all__ = ["DEFAULT_SEARCH_LIMIT", "MAX_SEARCH_RESULTS", "concept_mentions", "search_work"]
