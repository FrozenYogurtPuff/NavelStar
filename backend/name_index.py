"""名字索引（作者 10-26 定 0–3 都做；第 2a 步，单子 order-be-step2a-names）：全书出现过的名字归成「谁」，记出现在哪章哪段。

参考 Kindle 的 X-Ray（CONTROL 答作者：有必要，并进第 1、2 步做，`docs/调研-分层索引替换上下文检索-20261025.md` 第七节）。派生的，存在
`derived/organizer.sqlite3`（`organizer_store` 的 `name_*` 几张表），删了能重建；不碰书。

**一个「谁」**（`Entity`）= 规范名 + 几种叫法 + 种类（人物 / 地点 / 物品 / 其他）+ 有没有设定卡。每次用的时候从三样现算（`build_entities`），
不存成一张表——三样都在手边、几百个名字算一遍只要几毫秒，存了反而要对着三样判过期：
1. **书里的概念卡**：作者定的。一张卡就是一个「谁」，卡名是规范名，卡名和别名都是它的叫法；先占住。下面那两路**动不了它们**：
   不会把一张卡的叫法拆出去，不会把两张卡并成一个。别的叫法可以挂到卡上（模型说「沈大人」就是卡「沈砚」）。两张卡用了同一个叫法，
   归先建的那一张。
2. **各章索引里的 `names`**（1a 的索引模型抽的，书里原样写）：同一个字符串归一处；没被卡占住的，各自一个「谁」，除非：
3. **索引模型给过的并名决定**（`name_grouping`）：没归过的名字攒够一批就送去问（`GROUP_MIN`，索引做完了不够一批也问；一批最多
   `GROUP_MAX`），只给名字、种类和每个名字一两句原文（`CONTEXTS_PER_NAME` 句，名字前后各 `CONTEXT_RADIUS` 字），不给整章；
   说明在 `name_grouping_instructions.md`。模型回几组「这几个叫法是同一个」，每个送去的名字记一条决定（并到谁下面；自己一个的记它自己）。
   一组里有卡的叫法，组里别的名字挂到那张卡上；一组里碰到两个已有的「谁」（两张卡、或卡和别的），不并，各回各的。
   没指定索引模型时这一路不跑（后台那一个整个不跑），只按字面和设定卡归。

**出现在哪**（不花额度，`update`）：拿每个「谁」的全部叫法，在每章按 `_addressable_paragraphs` 切好的段里找字面子串，记 (叫法, 章, 段号 1 起)；
一个「谁」的出现 = 它所有叫法的出现并在一起（同一段算一次）。
- **按叫法存，不按「谁」存**：并叫法、改规范名不用重扫，只是并法变了。
- **只重算变了的**：一章正文哈希变了，只重扫那一章（用全部叫法）；多了新叫法，只拿新叫法扫一遍别的章；不再有的叫法、删了的章直接拿掉。
- **怎么找得快**（`Matcher`）：不是一个名字扫一遍全书。按叫法的头一个字建表，用一个字符类的正则（C 写的）在段里跳到这些字出现的位置，
  只在那几处用 `startswith` 比以它开头的那几个叫法——每章只过一遍，叫法再多也是一遍。用时见报告。
- **短名字**：一个字的叫法不算出现（`MIN_ALIAS_LENGTH`）。两个字的照算，会误命中：「小月」在「小月亮」里也算一次。
"""
from __future__ import annotations

import difflib
import hashlib
import json
import re
import sqlite3
import threading
from collections import Counter
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from pydantic import BaseModel, Field

from . import organizer_store
from .organizer import ChapterText, read_book
from .storage import PackageError, _open_connection, closed_after, package_db_path
from .story_position import StoryCut

INSTRUCTIONS_PATH = Path(__file__).with_name("name_grouping_instructions.md")

NAME_KINDS = ("人物", "地点", "物品", "其他")
MIN_ALIAS_LENGTH = 2
GROUP_MIN = 50
GROUP_MAX = 200
CONTEXTS_PER_NAME = 2
CONTEXT_RADIUS = 24
# 送给模型的「已有的谁」最多列几个（按出现次数从多到少），列多了一批的输入就被它占满了。
EXISTING_LIMIT = 300
GROUP_MAX_ATTEMPTS = 3
# `lookup_name` 一次最多给几处出现、每处给那一段的前几个字、出现了几次以上还没设定卡就提一句。
OCCURRENCE_LIMIT = 30
EXCERPT_LENGTH = 60
NO_CARD_HINT_MIN = 10
SIMILAR_LIMIT = 5

# 卡的分类名 → 种类。分类是作者起的名字，认得出的这几种归过去，认不出的（势力、门派……）算「其他」。
_CARD_KIND_WORDS: tuple[tuple[str, tuple[str, ...]], ...] = (
    ("人物", ("人物", "角色")),
    ("地点", ("地点", "地名", "地方", "场景", "地图")),
    ("物品", ("物品", "物件", "道具", "法宝", "器物", "宝物")),
)
USAGE_NOTE = (
    "名字表是派生的：设定卡的名字和别名照卡，别的叫法是索引模型猜着并的，可能并错、漏并；出现位置按字面找，一个字的叫法不算，两个字的"
    "可能误命中（「小月」在「小月亮」里也算）。要下定论、要引用，先用 read_chapter 读原文（paragraph_start 填 read_from、"
    "paragraph_end 填 read_to）。段号从 1 起，同 propose_text_change。"
)


def instructions() -> str:
    """并叫法那一次交给模型的说明，每一次现读。"""
    return INSTRUCTIONS_PATH.read_text(encoding="utf-8").strip()


# ---------------------------------------------------------------- 名字表

@dataclass(frozen=True)
class Card:
    id: str
    title: str
    type: str
    aliases: tuple[str, ...]


@dataclass
class Entity:
    id: str
    canonical: str
    kind: str
    card_id: str | None
    aliases: list[str] = field(default_factory=list)


def card_kind(card_type: str) -> str | None:
    for kind, words in _CARD_KIND_WORDS:
        if any(word in card_type for word in words):
            return kind
    return None


def read_cards(package: str | Path) -> list[Card]:
    """书里的概念卡（关系卡不算名字）：id、卡名、分类名、别名，按建卡先后。"""
    with closed_after(_open_connection(package_db_path(package))) as conn:
        rows = conn.execute("SELECT id, title, type, aliases_json FROM concept ORDER BY rowid").fetchall()
    cards: list[Card] = []
    for row in rows:
        try:
            raw = json.loads(row[3] or "[]")
        except json.JSONDecodeError:
            raw = []
        aliases = tuple(str(one).strip() for one in raw if isinstance(one, str) and one.strip()) if isinstance(raw, list) else ()
        cards.append(Card(id=str(row[0]), title=str(row[1]).strip(), type=str(row[2] or ""), aliases=aliases))
    return cards


def index_names(digests: Mapping[str, organizer_store.Digest], chapter_ids: Iterable[str]) -> dict[str, Counter[str]]:
    """各章索引里出现过的名字 → 各种类被标了几次（同一个字符串归一处）。只算书里还在的章。"""
    names: dict[str, Counter[str]] = {}
    for chapter_id in chapter_ids:
        digest = digests.get(chapter_id)
        if digest is None or digest.text_hash is None:
            continue
        for one in digest.names:
            name = str(one.get("name") or "").strip()
            if name:
                kind = one.get("kind") if one.get("kind") in NAME_KINDS else "其他"
                names.setdefault(name, Counter())[str(kind)] += 1
    return names


def literal_id(canonical: str) -> str:
    return "name-" + hashlib.sha1(canonical.encode("utf-8")).hexdigest()[:12]


def build_entities(cards: Sequence[Card], names: Mapping[str, Counter[str]],
                   grouping: Mapping[str, tuple[str, str | None]]) -> tuple[dict[str, Entity], dict[str, str]]:
    """三样拼成「谁」：`(谁的 id → 谁, 叫法 → 谁的 id)`。规矩见模块说明；卡先占住，后面两路动不了卡的叫法。"""
    entities: dict[str, Entity] = {}
    owner: dict[str, str] = {}
    votes: dict[str, Counter[str]] = {}
    for card in cards:
        entity = Entity(id=f"card-{card.id}", canonical=card.title, kind="", card_id=card.id)
        entities[entity.id] = entity
        for alias in dict.fromkeys((card.title, *card.aliases)):
            if alias and alias not in owner:
                owner[alias] = entity.id
                entity.aliases.append(alias)

    def target(name: str) -> str:
        """并名决定一路跟下去（甲并到乙、乙又并到丙），最多跟五步，防着绕圈。"""
        current = name
        for _ in range(5):
            decided = grouping.get(current)
            if decided is None or decided[0] == current:
                break
            current = decided[0]
        return current

    for name in sorted(names):
        if name in owner:
            continue
        canonical = target(name)
        entity_id = owner.get(canonical)
        if entity_id is None:
            entity_id = literal_id(canonical)
            entity = entities.setdefault(entity_id, Entity(id=entity_id, canonical=canonical, kind="", card_id=None))
            if canonical in names and canonical not in owner:
                owner[canonical] = entity_id
                entity.aliases.append(canonical)
        if name not in owner:
            owner[name] = entity_id
            entities[entity_id].aliases.append(name)
    for alias, entity_id in owner.items():
        if alias in names:
            votes.setdefault(entity_id, Counter()).update(names[alias])
    card_types = {f"card-{card.id}": card.type for card in cards}
    for entity in entities.values():
        decided_kind = grouping.get(entity.canonical, (None, None))[1]
        from_card = card_kind(card_types[entity.id]) if entity.id in card_types else None
        voted = votes.get(entity.id, Counter()).most_common(1)
        entity.kind = from_card or (decided_kind if decided_kind in NAME_KINDS else None) or (voted[0][0] if voted else "其他")
    return entities, owner


# ---------------------------------------------------------------- 出现位置

class Matcher:
    """一堆叫法在一章里各出现在哪几段：按头一个字跳到候选位置，只在那里比以它开头的叫法（模块说明「怎么找得快」）。"""

    def __init__(self, aliases: Iterable[str]) -> None:
        by_first: dict[str, list[str]] = {}
        for alias in sorted({one for one in aliases if len(one) >= MIN_ALIAS_LENGTH}, key=len, reverse=True):
            by_first.setdefault(alias[0], []).append(alias)
        self.by_first = by_first
        self.pattern = re.compile("[" + "".join(re.escape(char) for char in sorted(by_first)) + "]") if by_first else None

    def scan(self, chapter: ChapterText) -> list[tuple[str, int]]:
        if self.pattern is None:
            return []
        hits: list[tuple[str, int]] = []
        for number, paragraph in enumerate(chapter.paragraphs, start=1):
            seen: set[str] = set()
            for match in self.pattern.finditer(paragraph):
                position = match.start()
                for alias in self.by_first[paragraph[position]]:
                    if alias not in seen and paragraph.startswith(alias, position):
                        seen.add(alias)
            hits.extend((alias, number) for alias in sorted(seen))
        return hits


@dataclass
class Snapshot:
    """`update` 交回的：这本书此刻的章、卡、名字表，和这一次扫了什么（测试、报告量用时看它）。"""

    book: list[ChapterText]
    cards: list[Card]
    names: dict[str, Counter[str]]
    grouping: dict[str, tuple[str, str | None]]
    entities: dict[str, Entity]
    owner: dict[str, str]
    rescanned_chapters: list[str] = field(default_factory=list)
    new_aliases: list[str] = field(default_factory=list)


_LOCKS: dict[Path, threading.Lock] = {}
_LOCKS_GUARD = threading.Lock()


def _lock_for(package: str | Path) -> threading.Lock:
    """同一本书一次只扫一份（后台那一个和查名字、接口可能同时来；扫的结果一样，用不着扫两遍）。只是一把锁，不是「开着的那本」。"""
    key = Path(package).expanduser().resolve()
    with _LOCKS_GUARD:
        return _LOCKS.setdefault(key, threading.Lock())


def update(package: str | Path) -> Snapshot:
    """名字表现算一遍，出现位置照模块说明只补变了的那些。书打不开（不是这一版的格式）就是空的。没有一个叫法、库也还没建，就什么都不写。"""
    with _lock_for(package):
        book = read_book(package, migrate=False)
        if book is None:
            return Snapshot(book=[], cards=[], names={}, grouping={}, entities={}, owner={})
        cards = read_cards(package)
        digests = organizer_store.read_digests(package)
        names = index_names(digests, (chapter.id for chapter in book))
        grouping = organizer_store.read_grouping(package)
        entities, owner = build_entities(cards, names, grouping)
        snapshot = Snapshot(book=book, cards=cards, names=names, grouping=grouping, entities=entities, owner=owner)
        aliases = {alias for alias in owner if len(alias) >= MIN_ALIAS_LENGTH}
        if not aliases and not organizer_store.path_of(package).is_file():
            return snapshot
        scanned_aliases, scanned_chapters = organizer_store.read_name_scan(package)
        new_aliases = aliases - scanned_aliases
        drop_aliases = scanned_aliases - aliases
        present = {chapter.id for chapter in book}
        drop_chapters = set(scanned_chapters) - present
        changed = [chapter for chapter in book if scanned_chapters.get(chapter.id) != chapter.hash]
        if not (new_aliases or drop_aliases or drop_chapters or changed):
            return snapshot
        everything = Matcher(aliases)
        rescanned = {chapter.id: (chapter.hash, everything.scan(chapter)) for chapter in changed}
        fresh = Matcher(new_aliases)
        new_hits = [(alias, chapter.id, number) for chapter in book if chapter.id not in rescanned
                    for alias, number in fresh.scan(chapter)] if new_aliases else []
        organizer_store.apply_name_scan(package, drop_aliases=drop_aliases, drop_chapters=drop_chapters, chapters=rescanned,
                                        new_aliases=new_aliases, new_alias_hits=new_hits)
        snapshot.rescanned_chapters = [chapter.id for chapter in changed]
        snapshot.new_aliases = sorted(new_aliases)
        return snapshot


@dataclass(frozen=True)
class Place:
    number: int
    chapter_id: str
    title: str
    paragraph_no: int


@dataclass
class NameView:
    """名字表加上每个「谁」的全部出现（书序），查名字、两个接口用它。"""

    snapshot: Snapshot
    places: dict[str, list[Place]]

    def entity_of(self, name: str) -> Entity | None:
        entity_id = self.snapshot.owner.get(name.strip())
        if entity_id is None:
            entity_id = name.strip() if name.strip() in self.snapshot.entities else None
        return self.snapshot.entities.get(entity_id) if entity_id is not None else None

    def similar(self, name: str) -> list[str]:
        """字面相近的几个规范名：互相包含的先，再按 difflib 的相似度。"""
        query = name.strip()
        if not query:
            return []
        canonical_of = {alias: self.snapshot.entities[entity_id].canonical for alias, entity_id in self.snapshot.owner.items()}
        ranked: list[str] = []
        for alias in sorted(canonical_of, key=lambda one: (-len(set(one) & set(query)), one)):
            if (query in alias or alias in query) and canonical_of[alias] not in ranked:
                ranked.append(canonical_of[alias])
        for alias in difflib.get_close_matches(query, list(canonical_of), n=SIMILAR_LIMIT * 2, cutoff=0.4):
            if canonical_of[alias] not in ranked:
                ranked.append(canonical_of[alias])
        return ranked[:SIMILAR_LIMIT]

    def rows(self, kind: str | None = None, query: str | None = None) -> list[Entity]:
        """名字表：出现多的在前，一样多按规范名。`query` 是规范名或叫法里的一段字。"""
        picked = [entity for entity in self.snapshot.entities.values()
                  if (kind is None or entity.kind == kind)
                  and (not query or any(query in alias for alias in (entity.canonical, *entity.aliases)))]
        return sorted(picked, key=lambda entity: (-len(self.places.get(entity.id, [])), entity.canonical, entity.id))


def view(package: str | Path) -> NameView:
    """查名字、接口用的那一份：先 `update`（变了的补扫），再把出现位置按「谁」并起来。书挪走了、不是这一版的格式：空的。"""
    try:
        snapshot = update(package)
    except (PackageError, OSError, sqlite3.Error):
        snapshot = Snapshot(book=[], cards=[], names={}, grouping={}, entities={}, owner={})
    numbers = {chapter.id: (index, chapter.title) for index, chapter in enumerate(snapshot.book, start=1)}
    gathered: dict[str, set[tuple[int, str, int]]] = {}
    for alias, chapter_id, number in organizer_store.read_name_hits(package) if snapshot.book else []:
        entity_id = snapshot.owner.get(alias)
        if entity_id is not None and chapter_id in numbers:
            gathered.setdefault(entity_id, set()).add((numbers[chapter_id][0], chapter_id, number))
    places = {entity_id: [Place(number=index, chapter_id=chapter_id, title=numbers[chapter_id][1], paragraph_no=paragraph)
                          for index, chapter_id, paragraph in sorted(found)]
              for entity_id, found in gathered.items()}
    return NameView(snapshot=snapshot, places=places)


def _place(place: Place) -> dict[str, Any]:
    return {"number": place.number, "chapter_id": place.chapter_id, "title": place.title, "paragraph_no": place.paragraph_no,
            "read_from": place.paragraph_no - 1, "read_to": place.paragraph_no}


def lookup(names: NameView, name: str, cut: StoryCut | None = None) -> dict[str, Any]:
    """`lookup_name` 的回包。

    `cut`（此刻，`story_position.StoryCut`；单子 order-be-no-spoilers，EXP-BATCH4 单 15 · I4）：`first` / `last` 和列出的出现只算到此刻为止（此刻之前、
    含此刻所在那一章），`first` / `last` 按故事里的先后；此刻之后的章里的只说有几处（`later_count`），不列。~~`last` 是全书最后一次~~：说明写的是
    「最近一次出现」。`count` / `chapter_count` 照旧是全书的。不给 `cut`（接口那一路）和之前一字不差。"""
    entity = names.entity_of(name)
    if entity is None:
        similar = names.similar(name)
        return {"found": False, "query": name,
                "message": f"名字表里没有「{name.strip()}」" + (f"；字面相近的有：{'、'.join(similar)}" if similar else ""),
                "similar": similar, "usage_note": USAGE_NOTE}
    places = names.places.get(entity.id, [])
    seen = places if cut is None else [place for place in places if cut.allows(place.chapter_id)]
    story = seen if cut is None else sorted(seen, key=lambda place: (cut.nearness(place.chapter_id), place.paragraph_no))
    texts = {chapter.id: chapter.paragraphs for chapter in names.snapshot.book}
    result: dict[str, Any] = {
        "found": True, "query": name,
        "name": {"id": entity.id, "canonical": entity.canonical, "aliases": entity.aliases, "kind": entity.kind,
                 "has_card": entity.card_id is not None, "card_id": entity.card_id},
        "count": len(places), "chapter_count": len({place.chapter_id for place in places}),
        "first": _place(story[0]) if story else None,
        "last": _place(story[-1]) if story else None,
        "occurrences": [{**_place(place), "excerpt": texts[place.chapter_id][place.paragraph_no - 1][:EXCERPT_LENGTH]}
                        for place in seen[:OCCURRENCE_LIMIT]],
        "truncated": len(seen) > OCCURRENCE_LIMIT,
        "usage_note": USAGE_NOTE,
    }
    if len(seen) > OCCURRENCE_LIMIT:
        result["truncation_note"] = f"一共 {len(seen)} 处，这里按书序给前 {OCCURRENCE_LIMIT} 处；最近一次在 last。"
    if cut is not None and len(seen) < len(places):
        result["later_count"] = len(places) - len(seen)
        result["later_note"] = (f"此刻之后的章里还有 {len(places) - len(seen)} 处，没列；first / last 和这里列的只算到此刻为止（此刻之后的事还没发生）。")
    if not places:
        result["occurrence_note"] = "正文里按字面没找到它（一个字的叫法不算）。"
    if entity.card_id is None and len(places) >= NO_CARD_HINT_MIN:
        result["no_card_note"] = f"这个名字出现了 {len(places)} 次，还没有设定卡"
    return result


def _api_place(place: Place) -> dict[str, Any]:
    return {"chapterNumber": place.number, "chapterId": place.chapter_id, "title": place.title, "paragraphNo": place.paragraph_no}


def _api_entity(names: NameView, entity: Entity) -> dict[str, Any]:
    places = names.places.get(entity.id, [])
    return {"id": entity.id, "canonical": entity.canonical, "aliases": entity.aliases, "kind": entity.kind,
            "cardId": entity.card_id, "count": len(places), "chapterCount": len({place.chapter_id for place in places}),
            "first": _api_place(places[0]) if places else None, "last": _api_place(places[-1]) if places else None}


def names_page(names: NameView, kind: str | None, query: str | None, offset: int, limit: int) -> dict[str, Any]:
    """`GET /organizer/names`：名字表一页（出现多的在前）。"""
    rows = names.rows(kind, query.strip() if query else None)
    return {"total": len(rows), "offset": offset, "limit": limit,
            "names": [_api_entity(names, entity) for entity in rows[offset:offset + limit]]}


def name_detail(names: NameView, entity_id: str, offset: int, limit: int) -> dict[str, Any] | None:
    """`GET /organizer/names/{id}`：一个「谁」和它的出现位置一页（书序，每处带那一段的开头）。没有这个 id 是 `None`。"""
    entity = names.snapshot.entities.get(entity_id)
    if entity is None:
        return None
    texts = {chapter.id: chapter.paragraphs for chapter in names.snapshot.book}
    places = names.places.get(entity.id, [])
    return {**_api_entity(names, entity), "offset": offset, "limit": limit,
            "occurrences": [{**_api_place(place), "excerpt": texts[place.chapter_id][place.paragraph_no - 1][:EXCERPT_LENGTH]}
                            for place in places[offset:offset + limit]]}


# ---------------------------------------------------------------- 并叫法（问索引模型）

def pending(snapshot: Snapshot) -> list[str]:
    """还没归过的名字：各章索引里有、没被卡占住、模型还没给过决定的，按字排。"""
    card_owned = {alias for alias, entity_id in snapshot.owner.items() if entity_id.startswith("card-")}
    return sorted(name for name in snapshot.names if name not in card_owned and name not in snapshot.grouping)


def batch_key(names: Sequence[str]) -> str:
    return hashlib.sha256("\n".join(names).encode("utf-8")).hexdigest()


def next_batch(snapshot: Snapshot, *, idle: bool, failure: tuple[str | None, int]) -> tuple[list[str], str] | None:
    """这一步要不要问、问哪一批：`(这一批的名字, 没归过的那一整串的哈希)`。攒够 `GROUP_MIN` 个，或者索引做完了（`idle`）还有没归的；
    同一整串连错 `GROUP_MAX_ATTEMPTS` 次就不再问，等有新名字（那一串变了）再问。"""
    waiting = pending(snapshot)
    if not waiting or (not idle and len(waiting) < GROUP_MIN):
        return None
    key = batch_key(waiting)
    if failure[0] == key and failure[1] >= GROUP_MAX_ATTEMPTS:
        return None
    return waiting[:GROUP_MAX], key


def contexts(snapshot: Snapshot, digests: Mapping[str, organizer_store.Digest], name: str) -> list[str]:
    """一个名字的一两句原文：到索引里列了它的那几章里找含它的段，取名字前后各 `CONTEXT_RADIUS` 字。"""
    found: list[str] = []
    for chapter in snapshot.book:
        digest = digests.get(chapter.id)
        if digest is None or not any(str(one.get("name") or "").strip() == name for one in digest.names):
            continue
        for paragraph in chapter.paragraphs:
            position = paragraph.find(name)
            if position >= 0:
                start = max(0, position - CONTEXT_RADIUS)
                end = min(len(paragraph), position + len(name) + CONTEXT_RADIUS)
                found.append(("……" if start > 0 else "") + paragraph[start:end] + ("……" if end < len(paragraph) else ""))
                if len(found) >= CONTEXTS_PER_NAME:
                    return found
    return found


def grouping_prompt(snapshot: Snapshot, digests: Mapping[str, organizer_store.Digest], batch: Sequence[str]) -> str:
    """交给模型的那一份：已有的「谁」（卡标出来），这一批要归的名字（种类 + 一两句原文）。不给整章。"""
    # 已有的「谁」：设定卡，和模型已经归过的（这一批的名字可以并到它们下面）。卡排前面。
    existing = sorted(
        (entity for entity in snapshot.entities.values() if entity.card_id is not None or entity.canonical in snapshot.grouping),
        key=lambda entity: (entity.card_id is None, entity.canonical),
    )[:EXISTING_LIMIT]
    lines = ["已有的「谁」（规范名 · 种类 · 叫法；标「设定卡」的是作者建的卡，不能拆开、不能把两张合成一张）："]
    lines.extend(f"- {entity.canonical} · {entity.kind}{' · 设定卡' if entity.card_id else ''} · 叫法：{'、'.join(entity.aliases)}"
                 for entity in existing)
    if not existing:
        lines.append("（还没有）")
    lines += ["", f"这一批要归的名字（共 {len(batch)} 个；每个后面是索引里标的种类和一两句原文）："]
    for number, name in enumerate(batch, start=1):
        kind = snapshot.names.get(name, Counter()).most_common(1)
        quoted = "｜".join(contexts(snapshot, digests, name)) or "（原文里没找到）"
        lines.append(f"{number}. {name}（{kind[0][0] if kind else '其他'}）：{quoted}")
    return "\n".join(lines)


class NameGroupOutput(BaseModel):
    canonical: str = Field(description="这一组的规范名：最正式、最完整的那个叫法；组里有已有的「谁」时照抄它的规范名")
    names: list[str] = Field(description="这一组的全部叫法，照抄给你的名字和已有的规范名，不改字")
    kind: str = Field(description="人物 / 地点 / 物品 / 其他", json_schema_extra={"enum": list(NAME_KINDS)})


class NameGroupingOutput(BaseModel):
    groups: list[NameGroupOutput] = Field(
        default_factory=list, description="几个叫法是同一个人、同一个地方、同一样东西的，归成一组；自己一个的不用列")


def decide(snapshot: Snapshot, batch: Sequence[str], output: NameGroupingOutput) -> dict[str, tuple[str, str | None]]:
    """模型回来的那几组落成每个名字的决定：`名字 → (并到的规范名, 种类)`。这一批里的每个名字都有一条（没进任何一组的记它自己）。

    - 组里的名字只认这一批的（`batch`）和已有的「谁」的叫法；别的（模型编的）不认。
    - 组里有已有的「谁」：这一批的名字并到它下面（规范名用它的）；碰到两个以上已有的「谁」——两张卡、卡和别的——不并，各回各的：
      卡不能被并掉（模块说明第 1 条）。
    - 组里都是这一批的：规范名用模型给的（得是组里的一个），不是就用组里第一个。同一个名字进了两组，认头一组。
    """
    members = set(batch)
    decisions: dict[str, tuple[str, str | None]] = {}
    for group in output.groups:
        kind = group.kind if group.kind in NAME_KINDS else None
        names = [one.strip() for one in group.names if one.strip()]
        fresh = [one for one in dict.fromkeys(names) if one in members and one not in decisions]
        anchors = {snapshot.owner[one] for one in names if one in snapshot.owner and one not in members}
        if not fresh:
            continue
        if len(anchors) > 1:
            continue
        if anchors:
            canonical = snapshot.entities[next(iter(anchors))].canonical
        else:
            wanted = group.canonical.strip()
            canonical = wanted if wanted in fresh else fresh[0]
        for one in fresh:
            decisions[one] = (canonical, kind)
    for one in batch:
        if one not in decisions:
            voted = snapshot.names.get(one, Counter()).most_common(1)
            decisions[one] = (one, voted[0][0] if voted else None)
    return decisions


__all__ = [
    "CONTEXTS_PER_NAME", "GROUP_MAX", "GROUP_MIN", "MIN_ALIAS_LENGTH", "NAME_KINDS", "NO_CARD_HINT_MIN", "OCCURRENCE_LIMIT",
    "Card", "Entity", "Matcher", "NameGroupingOutput", "NameView", "Snapshot", "build_entities", "decide", "grouping_prompt",
    "instructions", "lookup", "name_detail", "names_page", "next_batch", "pending", "read_cards", "update", "view",
]
