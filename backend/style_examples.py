"""找文风样例（`find_style_examples`；第 2e 步，单子 order-fe-step2e-style-examples）：作者自己写过的某个人怎么说话、某种场面怎么写。

~~按语义索引找~~：作者 10-26 定删掉语义索引（`docs/调研-分层索引替换上下文检索-20261025.md` 第八节），四本书和朋友那份数据都没建过语义
索引，这个工具一直什么都找不到。现在两路，都不靠语义索引，这个模块不碰语义检索（那个模块第 2f 步整个删了）：

- **人物**（`name` 或兼容旧用法的 `viewpoint_card_id`）：经名字索引（`name_index`，第 2a 步）认成「谁」、拿到它的全部叫法和出现在哪几段。
  名字表里没有（没指定索引模型时名字表只有设定卡那一路；连卡都没有）：按字面子串在正文里找这个名字。
  - `dialogue`（给了人物时的缺省）：带引号（「」『』“”）、而且这个人的叫法在同一段（引号里外都算）或紧挨着的上一段的那几段；
  - `narration`：这个人的叫法出现、不带引号的段；`any`：叫法出现的段。
- **场面关键词**（`keywords`，空格隔开、同一段里都要有，同 `search_manuscript` 的 keyword）：走全文检索（`fulltext_index`，第 2c 步）。
  和人物一起给：人物那几段里，同一段或前后一段之内有关键词命中的；只给关键词：就是全文检索的命中（再按 `kind` 筛引号）。

**分散、从此刻往前**：同一章最多 `MAX_PER_CHAPTER` 条。给了 `cut`（此刻 / 写的位置，`story_position.StoryCut`）只从它之前（含它所在那一章）
的章里取，按故事时间从近往远排，同一个时间点上按书里的先后（单子 order-be-no-spoilers，EXP-BATCH4 单 15 · I4，作者 11-03 定）。~~章按书序从后往前~~：
作者在第 3 章，拿到第 8 章「人也是你杀的」当「他怎么说话」。不给 `cut` 照旧按书序从后往前。一章里先挑人物的叫法就在那一段里的，再挑靠后的
（`_spread`）。
每条回一块：命中那一段加上下文（前后各一段地往外加，合起来不超过 `BLOCK_CHARS` 字，不切开一段；命中那一段本身更长就只有它），带
`paragraph_no`（命中那一段，1 起，同 `propose_text_change`）、`read_from` / `read_to`（这一块，`read_chapter` 的 0 起左闭右开）、全书第几章、章名。

正文和段号都照书里存的那一份（`name_index.view` 读的 `read_book`），名字索引的出现位置、全文检索补的索引都是这一份。
"""
from __future__ import annotations

from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from . import fulltext_index, name_index
from .organizer import ChapterText
from .story_position import StoryCut

KINDS = ("auto", "dialogue", "narration", "any")
# 同一章最多回几条：样例要分散到不同的章，一章里挑一段就够看出那时的写法。
MAX_PER_CHAPTER = 1
# 一块（命中那一段加上下文）合起来的字数上限，不切开一段。
BLOCK_CHARS = 400
# 人物 + 关键词：关键词命中在人物那一段的前后几段之内算挨着。
KEYWORD_RADIUS = 1
LIMIT_MAX = 10
QUOTE_MARKS = frozenset("「」『』“”")
CUT_NOTE = "只从此刻之前（含此刻所在那一章）的章里取，近的在前"
USAGE_NOTE = "样例只是参照作者的写法（句式、用词、段落长短、对白怎么起头），别照抄原句；要看全文用 read_chapter（paragraph_start 填 read_from、paragraph_end 填 read_to）。"

Place = tuple[str, int]  # (章 id, 段号 1 起)


def quoted(paragraph: str) -> bool:
    """这一段带不带引号（「」『』“” 任一个）。"""
    return any(mark in paragraph for mark in QUOTE_MARKS)


@dataclass(frozen=True)
class Person:
    canonical: str
    aliases: tuple[str, ...]
    card_id: str | None
    via: str  # name_index（名字表认的）/ card（按设定卡 id 认的）/ literal（名字表里没有，按字面找）


def _literal_places(book: Sequence[ChapterText], aliases: Iterable[str]) -> set[Place]:
    words = [alias for alias in aliases if alias]
    return {(chapter.id, number) for chapter in book for number, paragraph in enumerate(chapter.paragraphs, start=1)
            if any(word in paragraph for word in words)}


def _person(names: name_index.NameView, name: str | None, card_id: str | None) -> tuple[Person, set[Place]] | str:
    """认「谁」、拿到它出现的段。认不了（给的卡不在）回一句为什么。"""
    book = names.snapshot.book
    if card_id:
        entity = names.snapshot.entities.get(f"card-{card_id}")
        if entity is None:
            return f"没有 id 为 {card_id} 的设定卡"
        via = "card"
    else:
        entity = names.entity_of(name or "")
        via = "name_index"
    if entity is None:
        query = (name or "").strip()
        return Person(canonical=query, aliases=(query,), card_id=None, via="literal"), _literal_places(book, [query])
    places = {(place.chapter_id, place.paragraph_no) for place in names.places.get(entity.id, [])}
    if not places:
        # 名字表里有这个「谁」，可它的叫法都只有一个字（名字索引不算一个字的叫法）：按字面找一遍。
        places = _literal_places(book, entity.aliases)
    return Person(canonical=entity.canonical, aliases=tuple(entity.aliases), card_id=entity.card_id, via=via), places


def _by_kind(places: set[Place], kind: str, paragraphs: dict[str, tuple[str, ...]], person: bool) -> set[Place]:
    """按 `kind` 挑段。人物的对白：带引号、叫法在这一段或上一段——所以叫法出现在第 n 段时，第 n、n+1 段带引号的都算。"""
    if kind == "any":
        return set(places)
    if kind == "narration":
        return {place for place in places if not quoted(paragraphs[place[0]][place[1] - 1])}
    if not person:
        return {place for place in places if quoted(paragraphs[place[0]][place[1] - 1])}
    picked: set[Place] = set()
    for chapter_id, number in places:
        lines = paragraphs[chapter_id]
        for target in (number, number + 1):
            if target <= len(lines) and quoted(lines[target - 1]):
                picked.add((chapter_id, target))
    return picked


def _keyword_places(package: str | Path, book: Sequence[ChapterText], terms: Sequence[str]) -> tuple[set[Place], str]:
    try:
        found, _ = fulltext_index.search(package, [(chapter.id, chapter.text) for chapter in book], terms)
        return {(match.chapter_id, match.paragraph_no) for match in found}, "fulltext"
    except fulltext_index.Unavailable:
        return {(chapter.id, number) for chapter in book for number, paragraph in enumerate(chapter.paragraphs, start=1)
                if all(term in paragraph for term in terms)}, "substring"


def _near(place: Place, hits: set[Place]) -> bool:
    chapter_id, number = place
    return any((chapter_id, number + offset) in hits for offset in range(-KEYWORD_RADIUS, KEYWORD_RADIUS + 1))


def _block(lines: Sequence[str], index: int) -> tuple[int, int]:
    """命中那一段往前、往后各一段地加，合起来（一个换行接起来）不超过 BLOCK_CHARS；回 0 起左闭右开。"""
    start, end, size = index, index + 1, len(lines[index])
    while True:
        grew = False
        if start > 0 and size + 1 + len(lines[start - 1]) <= BLOCK_CHARS:
            start -= 1
            size += 1 + len(lines[start])
            grew = True
        if end < len(lines) and size + 1 + len(lines[end]) <= BLOCK_CHARS:
            size += 1 + len(lines[end])
            end += 1
            grew = True
        if not grew:
            return start, end


def _spread(places: set[Place], order: Mapping[str, Any], limit: int, preferred: set[Place]) -> list[Place]:
    """同一章最多 MAX_PER_CHAPTER 条，章按 `order` 从大往小（书序，或者给了 `cut` 时的故事位置）。一章里先挑 `preferred` 的（人物的叫法就在这一段里：
    「沈砚说」比「上一段提到他、这一段是对白」更像他在说话），再挑靠后的。"""
    by_chapter: dict[str, list[int]] = {}
    for chapter_id, number in places:
        by_chapter.setdefault(chapter_id, []).append(number)
    picked: list[Place] = []
    for chapter_id in sorted(by_chapter, key=lambda one: order[one], reverse=True):
        ranked = sorted(by_chapter[chapter_id], key=lambda number: ((chapter_id, number) in preferred, number), reverse=True)
        picked.extend((chapter_id, number) for number in ranked[:MAX_PER_CHAPTER])
    return picked[:limit]


def find_style_examples(package: str | Path, *, name: str | None = None, card_id: str | None = None, keywords: str | None = None,
                        kind: str = "auto", limit: int = 3, cut: StoryCut | None = None) -> dict[str, Any]:
    if kind not in KINDS:
        return {"error": "invalid_target", "message": "kind 只能是 dialogue（对白）、narration（叙述）、any（都要），不填按人物定"}
    if not isinstance(limit, int) or isinstance(limit, bool) or not 1 <= limit <= LIMIT_MAX:
        return {"error": "invalid_target", "message": f"limit 必须是 1 到 {LIMIT_MAX} 的整数"}
    terms = (keywords or "").split()
    has_person = bool((name or "").strip() or card_id)
    if not has_person and not terms:
        return {"error": "invalid_target", "message": "要给人物（name 或 viewpoint_card_id）或场面关键词（keywords）至少一样"}
    chosen = ("dialogue" if has_person else "any") if kind == "auto" else kind
    names = name_index.view(package)
    book = names.snapshot.book
    paragraphs = {chapter.id: chapter.paragraphs for chapter in book}
    order = {chapter.id: index for index, chapter in enumerate(book)}
    numbers = {chapter.id: (index, chapter.title) for index, chapter in enumerate(book, start=1)}
    modes: list[str] = []
    person: Person | None = None
    appearances: set[Place] = set()
    candidates: set[Place] = set()
    if has_person:
        resolved = _person(names, name, card_id)
        if isinstance(resolved, str):
            return {"error": "invalid_target", "message": resolved}
        person, appearances = resolved
        modes.append(person.via)
        candidates = _by_kind(appearances, chosen, paragraphs, person=True)
    if terms:
        keyword_hits, keyword_mode = _keyword_places(package, book, terms)
        modes.append(keyword_mode)
        candidates = ({place for place in candidates if _near(place, keyword_hits)} if person is not None
                      else _by_kind(keyword_hits, chosen, paragraphs, person=False))
    later = 0
    nearness: Mapping[str, Any] = order
    if cut is not None:
        kept = {place for place in candidates if cut.allows(place[0])}
        later = len(candidates) - len(kept)
        candidates = kept
        nearness = {chapter.id: cut.nearness(chapter.id) for chapter in book}
    picked = _spread(candidates, nearness, limit, appearances if person is not None else candidates)
    hits = []
    for chapter_id, number in picked:
        lines = paragraphs[chapter_id]
        start, end = _block(lines, number - 1)
        hits.append({
            "chapter_id": chapter_id, "chapter_number": numbers[chapter_id][0], "chapter_title": numbers[chapter_id][1],
            "paragraph_no": number, "read_from": start, "read_to": end,
            "kind": "dialogue" if quoted(lines[number - 1]) else "narration",
            "excerpt": "\n".join(lines[start:end]),
        })
    result: dict[str, Any] = {
        "found": bool(hits), "mode": "+".join(modes), "kind": chosen, "keywords": terms,
        "person": None if person is None else {"canonical": person.canonical, "aliases": list(person.aliases), "card_id": person.card_id},
        "hits": hits, "matched_paragraphs": len(candidates), "matched_chapters": len({place[0] for place in candidates}),
        "max_per_chapter": MAX_PER_CHAPTER, "usage_note": USAGE_NOTE,
    }
    if cut is not None:
        result["cut_note"] = CUT_NOTE + (f"（此刻之后的章里还有 {later} 段对得上，没取）" if later else "")
    if not hits:
        result["reason"] = (f"对得上的 {later} 段都在此刻之后的章里，没取" if later else
                            _why_not(person, appearances, chosen, terms, bool(book)))
    return result


def _why_not(person: Person | None, appearances: set[Place], kind: str, terms: Sequence[str], has_book: bool) -> str:
    if not has_book:
        return "这本书还没有正文（或者现在打不开）"
    words = "、".join(f"「{term}」" for term in terms)
    label = {"dialogue": "对白（带引号、叫法在同一段或上一段）", "narration": "叙述（不带引号）", "any": "段"}[kind]
    if person is None:
        return f"正文里没有同一段里都含{words}的{label}" if kind != "any" else f"正文里没有同一段里都含{words}的段"
    if not appearances:
        where = "名字表里没有它，正文里按字面也没找到" if person.via == "literal" else "正文里按字面没找到它的任何一种叫法"
        return f"「{person.canonical}」：{where}"
    if terms:
        return f"「{person.canonical}」出现的 {len(appearances)} 段里，挑出的{label}附近（同一段或前后一段）没有{words}"
    return f"「{person.canonical}」出现在 {len(appearances)} 段，但没有一段是{label}"


__all__ = ["BLOCK_CHARS", "KINDS", "MAX_PER_CHAPTER", "find_style_examples", "quoted"]
