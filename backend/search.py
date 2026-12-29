"""Keyword search over the loaded work aggregate."""
from __future__ import annotations

import re
from collections.abc import Callable, Iterable, Mapping
from dataclasses import dataclass
from dataclasses import field as dataclass_field
from typing import Any

from . import field_templates
from .history_compare import first_line
from .projection import point_ranks

MAX_SEARCH_RESULTS = 200
# 每一类最多列几条（单子 FINDWRITE 第 1 节，作者 12-22 清单 12）。~~整次搜索一共 50 条，按固定次序收~~：章排最前，人名在正文里出现得多，
# 50 个名额被章占满，后面的设定卡、时间点、笔记一条都出不来（《魔法少女放送中》副本搜「吉冈枫」：45 章、1 卷、4 个节点、0 张卡）。
# 现在每一类各 10 条，哪一类没列全，那一类末尾说还差几条（`groups` 里的 `more`）。
DEFAULT_SEARCH_LIMIT = 10
# 每一域搜哪几格、命中按什么次序出来（域序是这张表的次序，域内是每一行的次序；卡的快照、字段值按故事时间）。
# 单子 be-search（EXP-BATCH4 单 21 · B4）补了四样：设定卡、关系卡的 `aliases`（别名）和 `fieldValue`（分类字段表里每一格的值，最初那一份
# 和每一刻），关系卡的 `value`（关系的值，线上那个字），计划节点的 `fieldValue`（所在那条线的节点模板里每一格）。~~设定卡只搜
# title / description / snapshot、关系只搜 description / snapshot~~：面板写着搜「设定」，「练气」「北衙门」这种只在字段值、别名里的字搜不到。
SEARCH_FIELDS = {
    "chapter": ("title", "text", "outline"),
    "volume": ("title", "outline"),
    "planNode": ("title", "body", "fieldValue"),
    "concept": ("title", "aliases", "description", "snapshot", "fieldValue"),
    # 关系卡的 `title` 是「甲 ↔ 乙」（两张设定卡的名字，同关系卡的抬头）：FINDWRITE 第 1 节补的，搜人名时这个人的关系一起出来。
    "relation": ("title", "value", "aliases", "description", "snapshot", "fieldValue"),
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


_SPACE = re.compile(r"\s+")


def _squeeze(text: str) -> tuple[str, list[int]]:
    """去掉所有空白（半角、全角空格、制表、换行）以后的字，和每个字在原文里的下标。"""
    kept: list[str] = []
    where: list[int] = []
    for index, char in enumerate(text):
        if not char.isspace():
            kept.append(char)
            where.append(index)
    return "".join(kept), where


@dataclass(frozen=True)
class _Found:
    count: int
    start: int
    end: int


class _Matcher:
    """一个词在一格字上中了几处、第一处在哪（原文的下标）。

    两种比法（单子 FINDWRITE 第 1 节）：
    - **名字、别名**（`name=True`）：两边都不看空白。卡名是「吉冈 枫」、搜「吉冈枫」对得上；反过来也一样。
    - **别的格子**（正文、说明……）：照原样找这个词；词里夹着空白时，去掉空白的那个词也算（搜「吉冈 枫」找得到正文里的「吉冈枫」）。
      ~~正文也两边都去空白~~：要把整章的字拷一份去掉空白、再一个个字对回原文，300 章的书每搜一次多出几十毫秒；正文里人名中间夹空格的写法
      本来就少见，单子只要求名字、别名两头都不看空白。
    """

    def __init__(self, query: str) -> None:
        self.query = query
        self.tight = _SPACE.sub("", query)
        self._either = (
            re.compile(f"{re.escape(query)}|{re.escape(self.tight)}") if self.tight != query else None
        )

    def matches(self, text: str, name: bool) -> bool:
        """只问这格有没有命中，第一处就够了。"""
        if name:
            return self.tight in _SPACE.sub("", text)
        if self._either is None:
            return self.query in text
        return self._either.search(text) is not None

    def find(self, text: str, name: bool) -> _Found | None:
        if name:
            return self._find_squeezed(text)
        if self._either is None:
            count = text.count(self.query)
            if not count:
                return None
            start = text.find(self.query)
            return _Found(count, start, start + len(self.query))
        first: re.Match[str] | None = None
        count = 0
        for match in self._either.finditer(text):
            first = first or match
            count += 1
        return None if first is None else _Found(count, first.start(), first.end())

    def _find_squeezed(self, text: str) -> _Found | None:
        if _SPACE.search(text) is None:
            # 多数名字里没有空白：不用一个个字拷一遍（300 章的书量过，拷的那一下比找本身还费时）。
            return _plain(text, self.tight)
        squeezed, where = _squeeze(text)
        count = squeezed.count(self.tight)
        if not count:
            return None
        at = squeezed.find(self.tight)
        return _Found(count, where[at], where[at + len(self.tight) - 1] + 1)


def _plain(text: str, word: str) -> _Found | None:
    count = text.count(word)
    if not count:
        return None
    start = text.find(word)
    return _Found(count, start, start + len(word))


def _hit(
    kind: str,
    item: Mapping[str, Any],
    title: str,
    path: str,
    field: str,
    text: str,
    found: _Found,
    time_point_id: str | None = None,
    slot: Mapping[str, Any] | None = None,
) -> dict[str, Any]:
    hit = {
        "kind": kind,
        "id": str(item["id"]),
        "title": title,
        "path": path,
        "field": field,
        "timePointId": time_point_id,
        "count": found.count,
        "excerpt": _excerpt(text, found.start, found.end),
        # 第一处中的那几个字，原样（名字两边不看空白，中的可能是「吉冈 枫」）：前端点过去时拿它在那一格里找、滚过去、亮一下（第 2 节）。
        "match": text[found.start : found.end],
    }
    if slot is not None:
        # 字段值那一条才有这两格：是哪一格（id 稳定、改名不变，名字是搜的那一刻模板里的）。别的命中没有这两格（`SearchHit` 里可选）。
        hit["fieldId"] = str(slot["id"])
        hit["fieldName"] = str(slot["name"])
    return hit


@dataclass
class _Group:
    """一类命中：名字对得上的、别的，各收到名额为止；`total` 一直数到底（末尾那句「还有几条」要它）。"""

    names: list[dict[str, Any]] = dataclass_field(default_factory=list)
    rest: list[dict[str, Any]] = dataclass_field(default_factory=list)
    total: int = 0


def search_work(
    work: Mapping[str, Any], query: str, limit: int = DEFAULT_SEARCH_LIMIT
) -> dict[str, Any]:
    """在作者看得见的那几格里找一个词，按类分组（单子 FINDWRITE 第 1 节，作者 12-22 清单 12）。

    - `limit` 是**每一类**最多几条（~~整次一共几条~~）。一类里名字、别名对得上的排在前面，别的照 `SEARCH_FIELDS` 的格子次序。
    - 类的先后：有名字对得上的那几类排前面，再是别的；两段里各照 `SEARCH_FIELDS` 的次序。搜人名时设定卡、关系卡排在章前面。
    - `hits` 是摊平的一列（类挨着类），`groups` 说这一列里每一类占几条、还差几条没列（`more`）。`truncated`：有哪一类没列全。
    - 每一类都数到底（~~收到 limit + 1 条就停~~，EXP-BATCH45 第 3 条）：要说出「还有几条」，就得数完。只给名额内的那几条拼回包。
    """
    if not query.strip():
        return {"query": query, "truncated": False, "hits": [], "groups": []}

    matcher = _Matcher(query)
    groups: dict[str, _Group] = {}

    def add(
        kind: str,
        item: Mapping[str, Any],
        title: str,
        path: str,
        field: str,
        text: str,
        time_point_id: str | None = None,
        slot: Mapping[str, Any] | None = None,
        name: bool = False,
    ) -> None:
        group = groups.get(kind)
        # 名字优先，普通结果只能占剩下的位置；晚来的名字仍然可以挤掉普通结果。
        if group is not None and (
            len(group.names) >= limit or (not name and len(group.names) + len(group.rest) >= limit)
        ):
            # 这一类这一段的名额满了：只数有没有中，不截摘录、不拼回包。
            if matcher.matches(text, name):
                group.total += 1
            return
        found = matcher.find(text, name)
        if found is None:
            return
        group = groups.setdefault(kind, _Group())
        group.total += 1
        (group.names if name else group.rest).append(_hit(kind, item, title, path, field, text, found, time_point_id, slot))

    _walk(work, add, matcher)

    order = list(SEARCH_FIELDS)
    ranked = sorted(groups.items(), key=lambda pair: (not pair[1].names, order.index(pair[0])))
    hits: list[dict[str, Any]] = []
    summary: list[dict[str, Any]] = []
    for kind, group in ranked:
        shown = (group.names + group.rest)[:limit]
        hits.extend(shown)
        summary.append({"kind": kind, "count": len(shown), "more": group.total - len(shown)})
    return {
        "query": query,
        "truncated": any(item["more"] > 0 for item in summary),
        "hits": hits,
        "groups": summary,
    }


def _walk(work: Mapping[str, Any], add: Callable[..., None], matcher: _Matcher) -> None:
    """按域序、域内格子次序把每一格交给 `add`（`SEARCH_FIELDS` 那张表的次序）。

    名字那几格带 `name=True`（单子 FINDWRITE 第 1 节「设定卡、关系卡、时间点、故事线、笔记的标题或别名」）：比的时候两边不看空白，同一类里排在前面。
    """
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
        add("concept", concept, title, "", "title", title, name=True)
        add("concept", concept, title, "", "aliases", aliases(concept), name=True)
        add_card_tail("concept", concept, title)

    for relation in work.get("relations", []):
        a = concepts.get(str(relation.get("aId")), {})
        b = concepts.get(str(relation.get("bId")), {})
        title = (
            f"{a.get('title', relation.get('aId', ''))}"
            f" ↔ {b.get('title', relation.get('bId', ''))}"
        )
        add("relation", relation, title, "", "title", title, name=True)
        add("relation", relation, title, "", "value", str(relation.get("value", "")))
        add("relation", relation, title, "", "aliases", aliases(relation), name=True)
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
            add("line", line, title, "", field, str(line.get(field, "")), name=field == "title")

    # 时间轴按 `GET /work` 给的次序（父在前、同一层按 `position`，同 `point_ranks` 读的那一份）；`path` 是所在的文件夹一层层往下，同计划节点。
    time_nodes = {str(node["id"]): node for node in work.get("timeNodes", [])}
    for node in work.get("timeNodes", []):
        title = str(node.get("title", ""))
        path = _folder_path(time_nodes, node.get("parentId"), title)
        for field in SEARCH_FIELDS["timeNode"]:
            add("timeNode", node, title, path, field, str(node.get(field, "")), name=field == "title")

    # 守则、笔记的标题是正文第一行不空的那一行（同前端 `cardTemplates.ts` 的守则卡、`model.ts` 的 `noteTitle`）。命中了就一定有不空的字，
    # 用不着「新笔记」「第 N 条写作守则」那两个兜底。
    for rule in work.get("writingRules", []):
        text = str(rule.get("text", ""))
        add("writingRule", rule, first_line(text), "", "text", text)

    folders = {str(folder["id"]): folder for folder in work.get("noteFolders", [])}
    for note in work.get("notes", []):
        body = str(note.get("body", ""))
        title = first_line(body)
        # 笔记的名字是正文第一行：第一行对得上（不看空白）就算名字那一条，整张正文都按名字的比法数（笔记短，拷一份去空白不费事）。
        named = matcher.matches(title, True)
        add("note", note, title, _folder_path(folders, note.get("folderId"), title), "body", body, name=named)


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
