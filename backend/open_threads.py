"""未回收事项账（作者 10-26 定 0–3 都做；第 2b 步，单子 order-be-step2b-threads-map；第 2b-2 步改成按字面找候选、按章认行，单子
order-be-step2b2-ledger-recall）：书里埋下了哪些事、在第几章第几段，到第几章回收了。

1a 的每章索引带着这一章埋下的（`opened`）、回收的（`resolved`），都是各章各说各的散字。这里把它们串成一本**按书序的账**，派生的，存在
`derived/organizer.sqlite3`（`organizer_store` 的 `ledger_entry` / `ledger_thread` / `ledger_resolution`），删了能重建；不碰书。作者自己的期待账
（期待卡、计划节点）才是定稿，这一本只是 AI 读索引记的，可能漏记、错记。

**账链**：书序里有正文的章（空章没有索引，跳过），第 `seq` 位（0 起）是第 seq+1 个有正文的章。存的时候**按章认**，不按位：每章记过的那一行
（`ledger_entry`）带着记的时候它的整份输入的指纹（`fingerprint`）；这一章埋下的事（`ledger_thread`）、回收了哪几件（`ledger_resolution`）跟着这一章。
插一章、挪一章，别的章记过的那几行照样认得。

**候选**（`_OpenSet.candidates`）：记一章时给模型看的开着的事，只跟这一章自己说的有关、不跟「最近埋了什么」有关——这一章索引里的每一句
（埋下的、回收的），在**全部**还开着的事里按字面找最像的 `CANDIDATES_PER_LINE` 件（字二元组的 Dice 系数，至少 `SIMILAR_MIN`），并在一起按 id
排。不管埋在第几章，字面像就列得进去；和谁都不像的那一句，这一章就没有能回收的。

**指纹**（`fingerprint`）：这一章的段数、索引里的埋下 / 回收（一句话 + 段号），加上这一次的候选（id + 那一句话）。章号、章名、候选埋在哪、
正文的哈希不算：插一章、改章名、改一个错字（索引里的埋下 / 回收没变）都不用重记。

**只能连着记、往后接着核**（`state`）：从第 0 位往后重放，每一位按到它为止的账算出它此刻的候选和指纹；这一章此刻的索引是好的（`done`）、
记过的那一行指纹对得上，就沿用那一行（它埋下的事开着、它回收的那几件关上），接着核下一位；头一个对不上的那一位就是账停下的地方，「账记到」
它前一章。中间某章的索引还没做好、过期了、索引失败了，账就停在它前一章，不跳过。读的时候只认记好的那一段。停下的那一位重记完，后面那几位
照样往后核：输入没变的沿用、不问模型——改前面一章，只重记输入真变了的那几章。

**记一章**（问索引模型，`prompt` / `decide`）：输入只有候选和这一章索引里的埋下 / 回收，**不给正文**。说明在 `thread_ledger_instructions.md`。
回这一章回收了候选里的哪几件（id + 段号）、新埋下的事（规范成一句话 + 段号；和候选里的某一件是同一件就填 `same_as`，不另记）。id 和 `same_as`
的枚举走 `json_schema_extra`（每次现做，只是提示，不当校验：校验失败会让整次调用作废）；认不出的 id、越界的段号扔掉，同一章里、和候选字面一样的
（去掉空白和句末标点）并成一件。这一章的索引里埋下、回收都没有，或者只有回收、却没有候选：不问模型，直接记一行。

**重记时 id 尽量不变**（`reuse`，第 2b-3 步改成模型认）：重记一章时，交给模型的那一份里多一段「这一章原来记下的」（上一次记这一章时埋下的
那几件：id + 那一句话 + 段号），`same_as` 的枚举也加上这几个 id；模型说新埋下的某一件就是原来那件（哪怕换了说法），填它的 id，才沿用原来那件的
id 和那一句话（段号换新的）——这样后面各章的候选、指纹不跟着变。另留一条兜底：去掉空白和句末标点后和原来那件一字不差的，照旧沿用。不按同一段、
不按字面像不像猜：认错了是悄悄错（账上挂着已经没有的事），认漏了只是后面多问几章（CONTROL 10-26 定）。原来那件这一次没被认上，就算这一章
不再埋它：删掉，后面认它为回收的那一章下一次核到时候选变了，自然重记。第一次记这一章（没有原来记下的）时，这一段不出现。这一段不算进指纹：
它只在这一章本来就要重记时才有。

没有另外的防抖：章索引自己等正文停 `organizer.DEBOUNCE_SECONDS` 才重做，账只在索引变了以后动，改一章重记的只是输入真变了的那几章。

没指定索引模型时不记（后台那一个整个不跑）。出错同 1a 那一套（`organizer.Organizer._ledger_step`）：认 `code`、记进 `meta`、退避，密钥被拒这一类
当场停；同一章、同一份输入连错 `organizer.MAX_ATTEMPTS` 次就停在那里，等那一章的输入再变（账不能跳过它）。
"""
from __future__ import annotations

import hashlib
import json
import re
from collections import Counter
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field, replace
from pathlib import Path
from typing import Any

from pydantic import BaseModel, Field, create_model

from . import organizer_store
from .organizer_store import Digest, Failure, Ledger, StoredThread

INSTRUCTIONS_PATH = Path(__file__).with_name("thread_ledger_instructions.md")

# 候选：这一章索引里的每一句，在全部开着的事里最多找这么多件最像的（字二元组的 Dice 系数），至少这么像才算。
CANDIDATES_PER_LINE = 5
SIMILAR_MIN = 0.2
# 重记一章时，交给模型的那一份里列「这一章原来记下的」那一段的开头。
PREVIOUS_HEAD = "这一章原来记下的"
# `read_open_threads` 一次最多给几件开着的（最近埋下的）、最多给几件最近回收的。
OPEN_THREADS_LIMIT = 100
RECENT_RESOLVED_LIMIT = 30

# 账停下的原因（`LedgerState.reason`）。
INDEX_NOT_READY = "index_not_ready"
NOT_RECORDED = "not_recorded"
CHANGED = "changed"
FAILED = "failed"
REASON_SENTENCES = {
    INDEX_NOT_READY: "这一章的索引还没做好或者过期了，等它索引完再往后记",
    NOT_RECORDED: "还没记到这一章",
    CHANGED: "这一章的索引、或者前面和它相干的事变了，这一章要重记",
    FAILED: "记这一章连着出错，先停在这里，等这一章的输入再变",
}
USAGE_NOTE = (
    "这本账是派生的：AI 读各章索引按书序记的，可能漏记、错记，回收认得也可能不准。要下定论、要引用，先用 read_chapter 读原文（paragraph_start 填 "
    "read_from、paragraph_end 填 read_to，段号从 1 起，同 propose_text_change）。作者的期待账（期待卡、计划节点）才是定稿：作者那边没记、你觉得"
    "该记的，用现有的提议（期待卡、计划节点）提给作者。"
)


def instructions() -> str:
    """记账那一次交给模型的说明，每一次现读。"""
    return INSTRUCTIONS_PATH.read_text(encoding="utf-8").strip()


# ---------------------------------------------------------------- 字面像不像

_PLAIN = re.compile(r"[\W_]+")


def grams(text: str) -> frozenset[str]:
    """一句话的字二元组（去掉空白和标点）；只剩一个字就是那一个字。"""
    plain = _PLAIN.sub("", text)
    if len(plain) < 2:
        return frozenset({plain}) if plain else frozenset()
    return frozenset(plain[index:index + 2] for index in range(len(plain) - 1))


# ---------------------------------------------------------------- 账链和账记到哪

@dataclass(frozen=True)
class Link:
    """账链上的一位：第 `seq` 位（0 起）是书序第 `number` 章（1 起，空章也算号，同 `read_chapter_index`）。"""

    seq: int
    number: int
    chapter: Any  # organizer.ChapterText（不 import：organizer 要 import 这里）


def chain(book: Sequence[Any]) -> list[Link]:
    links: list[Link] = []
    for number, chapter in enumerate(book, start=1):
        if chapter.paragraphs:
            links.append(Link(seq=len(links), number=number, chapter=chapter))
    return links


@dataclass(frozen=True)
class Thread:
    """账上的一件事，按此刻的书序重放出来的：埋在账链第 `opened_seq` 位那一章第 `opened_paragraph` 段；`resolved_seq` 是 `None`：（到记好的那一段
    为止）还开着。"""

    id: int
    text: str
    opened_seq: int
    opened_chapter_id: str
    opened_paragraph: int
    resolved_seq: int | None = None
    resolved_chapter_id: str | None = None
    resolved_paragraph: int | None = None


def thread_id(thread: Thread | StoredThread) -> str:
    return f"t{thread.id}"


def _lines(items: Sequence[Mapping[str, Any]]) -> list[tuple[str, Any]]:
    """索引里的埋下 / 回收那几条：(一句话, 段号)，照交给模型的那样。"""
    return [(str(item.get("text") or "").strip(), item.get("paragraph")) for item in items]


class _OpenSet:
    """重放到某一位时还开着的事，带一份「二元组 → 哪几件」的倒排表，找候选不用逐件比。"""

    def __init__(self) -> None:
        self.threads: dict[int, Thread] = {}
        self._grams: dict[int, frozenset[str]] = {}
        self._postings: dict[str, set[int]] = {}

    def add(self, thread: Thread) -> None:
        self.threads[thread.id] = thread
        self._grams[thread.id] = grams(thread.text)
        for gram in self._grams[thread.id]:
            self._postings.setdefault(gram, set()).add(thread.id)

    def remove(self, ident: int) -> Thread:
        for gram in self._grams.pop(ident):
            self._postings[gram].discard(ident)
        return self.threads.pop(ident)

    def candidates(self, sentences: Sequence[str]) -> list[Thread]:
        """每一句最像的 `CANDIDATES_PER_LINE` 件（至少 `SIMILAR_MIN`），并在一起按 id 排（模块说明「候选」）。"""
        picked: set[int] = set()
        for sentence in sentences:
            mine = grams(sentence)
            if not mine:
                continue
            shared: Counter[int] = Counter()
            for gram in mine:
                shared.update(self._postings.get(gram, ()))
            scored = sorted(((2 * count / (len(mine) + len(self._grams[ident])), ident) for ident, count in shared.items()),
                            key=lambda pair: (-pair[0], pair[1]))
            picked.update(ident for score, ident in scored[:CANDIDATES_PER_LINE] if score >= SIMILAR_MIN)
        return [self.threads[ident] for ident in sorted(picked)]


def index_ready(chapter: Any, digest: Digest | None) -> bool:
    """这一章此刻的索引是好的：做过、是照现在这一份正文做的。"""
    return digest is not None and digest.text_hash is not None and digest.text_hash == chapter.hash


def sentences(digest: Digest) -> list[str]:
    return [text for text, _paragraph in _lines(digest.opened) + _lines(digest.resolved)]


def fingerprint(chapter: Any, digest: Digest, candidates: Sequence[Thread]) -> str:
    """这一章此刻的整份输入（模块说明「指纹」）。"""
    raw = json.dumps([len(chapter.paragraphs), _lines(digest.opened), _lines(digest.resolved),
                      [[thread_id(one), one.text] for one in candidates]], ensure_ascii=False)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def failure_key(link: Link, key: str) -> str:
    return f"{link.chapter.id}:{key}"


@dataclass
class LedgerState:
    """账此刻的样子：`valid` 是记好了的那一段的长度（`links[:valid]`），`threads` 是重放那一段得出的事；`reason` 是停在 `links[valid]` 的原因
    （全记完是 `None`）。停下的那一位能记的话，`candidates` / `key` 是它此刻的候选和指纹，`stored` 是每章原来记下的事（重记时沿用 id）。"""

    links: list[Link]
    threads: list[Thread]
    valid: int
    reason: str | None
    failure: Failure = organizer_store.NO_FAILURE
    candidates: list[Thread] = field(default_factory=list)
    key: str | None = None
    stored: dict[str, list[StoredThread]] = field(default_factory=dict)

    @property
    def through(self) -> Link | None:
        return self.links[self.valid - 1] if self.valid else None

    @property
    def stopped_at(self) -> Link | None:
        return self.links[self.valid] if self.valid < len(self.links) else None

    def limit_for(self, number: int | None) -> int:
        """「到第 `number` 章为止（含）」对应账链的前几位；不超过记好的那一段。`None` 是记好的那一段全部。"""
        if number is None:
            return self.valid
        return min(self.valid, sum(1 for link in self.links if link.number <= number))

    def open_at(self, limit: int) -> list[Thread]:
        """到账链第 `limit` 位之前（不含）还开着的事，按埋下的先后。"""
        found = [one for one in self.threads
                 if one.opened_seq < limit and (one.resolved_seq is None or one.resolved_seq >= limit)]
        return sorted(found, key=lambda one: (one.opened_seq, one.opened_paragraph, one.id))

    def resolved_at(self, limit: int) -> list[Thread]:
        """到账链第 `limit` 位之前（不含）已经回收的事，按回收的先后。"""
        found = [one for one in self.threads if one.resolved_seq is not None and one.resolved_seq < limit and one.opened_seq < limit]
        return sorted(found, key=lambda one: (one.resolved_seq or 0, one.resolved_paragraph or 0, one.id))


def state(book: Sequence[Any], digests: Mapping[str, Digest], ledger: Ledger, failure: Failure = organizer_store.NO_FAILURE,
          max_attempts: int = 3) -> LedgerState:
    """账记到哪（模块说明「只能连着记、往后接着核」）。`failure` 是账那一路上一回出错：停下的那一位、同一份输入连错满 `max_attempts` 次，
    原因记成 `FAILED`。"""
    links = chain(book)
    stored: dict[str, list[StoredThread]] = {}
    for one in ledger.threads:
        stored.setdefault(one.chapter_id, []).append(one)
    resolutions: dict[str, list[organizer_store.Resolution]] = {}
    for done in ledger.resolutions:
        resolutions.setdefault(done.chapter_id, []).append(done)
    still_open = _OpenSet()
    threads: dict[int, Thread] = {}
    valid = 0
    reason: str | None = None
    candidates: list[Thread] = []
    key: str | None = None
    for link in links:
        chapter_id = link.chapter.id
        digest = digests.get(chapter_id)
        if digest is None or not index_ready(link.chapter, digest):
            reason = INDEX_NOT_READY
            break
        found = still_open.candidates(sentences(digest))
        expected = fingerprint(link.chapter, digest, found)
        entry = ledger.entries.get(chapter_id)
        if entry is None or entry.fingerprint != expected:
            candidates, key = found, expected
            if failure.key == failure_key(link, expected) and failure.attempts >= max_attempts:
                reason = FAILED
            else:
                reason = NOT_RECORDED if entry is None else CHANGED
            break
        allowed = {one.id for one in found}
        for done in resolutions.get(chapter_id, []):
            if done.thread_id in allowed and done.thread_id in still_open.threads:
                closed = replace(still_open.remove(done.thread_id), resolved_seq=link.seq, resolved_chapter_id=chapter_id,
                                 resolved_paragraph=done.paragraph)
                threads[closed.id] = closed
        for one in sorted(stored.get(chapter_id, []), key=lambda one: (one.paragraph, one.id)):
            opened = Thread(id=one.id, text=one.text, opened_seq=link.seq, opened_chapter_id=chapter_id, opened_paragraph=one.paragraph)
            threads[one.id] = opened
            still_open.add(opened)
        valid += 1
    return LedgerState(links=links, threads=list(threads.values()), valid=valid, reason=reason, failure=failure, candidates=candidates,
                       key=key, stored=stored)


def read_state(package: str | Path, book: Sequence[Any], digests: Mapping[str, Digest], max_attempts: int = 3) -> LedgerState:
    return state(book, digests, organizer_store.read_ledger(package), organizer_store.ledger_failure(package), max_attempts)


# ---------------------------------------------------------------- 记一章（问索引模型）

def needs_model(ledger: LedgerState, digest: Digest) -> bool:
    """这一章要不要问模型：索引里埋下、回收都没有，或者只有回收、却没有候选，就不用问。"""
    return bool(digest.opened) or (bool(digest.resolved) and bool(ledger.candidates))


def _earlier(ledger: LedgerState) -> list[StoredThread]:
    """停下的那一章上一次记下的、它埋下的那几件（按段号）。第一次记这一章是空的。"""
    link = ledger.links[ledger.valid]
    return sorted(ledger.stored.get(link.chapter.id, []), key=lambda one: (one.paragraph, one.id))


def prompt(ledger: LedgerState, digest: Digest) -> tuple[str, list[str], list[str]]:
    """交给模型的那一份、这一次列出来的候选的 id、「这一章原来记下的」那几件的 id（枚举用）：候选、这一章原来记下的（重记时才有）、这一章索引
    的埋下 / 回收。不给正文。"""
    link = ledger.links[ledger.valid]
    numbers = {one.chapter.id: one.number for one in ledger.links}
    shown = ledger.candidates
    earlier = _earlier(ledger)
    lines = [f"这一章：第 {link.number} 章「{link.chapter.title}」（共 {len(link.chapter.paragraphs)} 段）", ""]
    if shown:
        lines.append(f"开着的事里，和这一章索引里说的字面像的几件（共 {len(shown)} 件；别的开着的事和这一章说的不像，没列）：")
        lines.extend(f"- [{thread_id(one)}] {one.text}（第 {numbers.get(one.opened_chapter_id, '?')} 章第 {one.opened_paragraph} 段埋下）"
                     for one in shown)
    else:
        lines.append("开着的事里，和这一章索引里说的字面像的：（没有）")
    if earlier:
        lines += ["", f"{PREVIOUS_HEAD}（上一次记这一章时它埋下的，共 {len(earlier)} 件；这一次埋下的哪一件就是其中一件，哪怕换了说法，same_as 填它的 id）："]
        lines.extend(f"- [{thread_id(one)}] {one.text}（第 {one.paragraph} 段）" for one in earlier)
    lines += ["", "这一章的索引里记着的："]
    for title, items in (("埋下的", digest.opened), ("回收的", digest.resolved)):
        lines.append(f"{title}：" + ("" if items else "（没有）"))
        lines.extend(f"- {text}（第 {paragraph} 段）" for text, paragraph in _lines(items))
    return "\n".join(lines), [thread_id(one) for one in shown], [thread_id(one) for one in earlier]


def output_type(ids: Sequence[str], earlier: Sequence[str] = ()) -> type[BaseModel]:
    """这一次的结构化输出。`id` 的枚举是这一次列出来的候选，`same_as` 的是候选加上「这一章原来记下的」那几件（每次现做，`json_schema_extra`，
    只是提示）。"""
    choices: dict[str, Any] | None = {"enum": list(ids)} if ids else None
    same_as: dict[str, Any] | None = {"enum": ["", *ids, *earlier]} if ids or earlier else None
    resolved = create_model(
        "LedgerResolvedOutput",
        id=(str, Field(description="回收的那一件开着的事的 id，照抄方括号里的（如 t12）", json_schema_extra=choices)),
        paragraph=(int, Field(description="这一章里回收它的那一段的段号（从 1 起）")),
    )
    opened = create_model(
        "LedgerOpenedOutput",
        text=(str, Field(description="规范成一句话：谁、什么事还悬着，二十到四十字")),
        paragraph=(int, Field(description="这一章里埋下它的那一段的段号（从 1 起）")),
        same_as=(str, Field(default="", description="和列出来的开着的某一件、或者这一章原来记下的某一件是同一件事时填那一件的 id，新的事留空",
                            json_schema_extra=same_as)),
    )
    return create_model(
        "LedgerOutput",
        resolved=(list[resolved], Field(default_factory=list, description="这一章回收了列出来的哪几件")),  # type: ignore[valid-type]
        opened=(list[opened], Field(default_factory=list, description="这一章新埋下的事")),  # type: ignore[valid-type]
    )


_TRAILING = re.compile(r"[\s。．.！!？?；;，,、…]+$")


def _same_text(text: str) -> str:
    return _TRAILING.sub("", re.sub(r"\s+", "", text))


def decide(ledger: LedgerState, output: BaseModel) -> tuple[list[tuple[int, int]], list[tuple[str, int, str]]]:
    """模型回来的那一份落成 `(回收的 [(事的 id, 段号)], 新埋下的 [(一句话, 段号, same_as)])`（模块说明「记一章」）：回收只认候选里的 id；
    `same_as` 指候选的那一件不另记，指「这一章原来记下的」的那一件留着（`reuse` 拿去沿用），别的当空。"""
    link = ledger.links[ledger.valid]
    paragraphs = len(link.chapter.paragraphs)
    listed = {thread_id(one): one for one in ledger.candidates}
    earlier = {thread_id(one) for one in _earlier(ledger)}
    resolved: list[tuple[int, int]] = []
    for item in getattr(output, "resolved", []):
        one = listed.get(str(item.id).strip())
        if one is not None and 1 <= item.paragraph <= paragraphs and one.id not in {done for done, _ in resolved}:
            resolved.append((one.id, item.paragraph))
    known = {_same_text(one.text) for one in listed.values()}
    opened: list[tuple[str, int, str]] = []
    for item in getattr(output, "opened", []):
        text = str(item.text).strip()
        same = str(item.same_as).strip()
        if not text or not 1 <= item.paragraph <= paragraphs or same in listed:
            continue
        if _same_text(text) in known:
            continue
        known.add(_same_text(text))
        opened.append((text, item.paragraph, same if same in earlier else ""))
    return resolved, opened


def reuse(ledger: LedgerState, opened: Sequence[tuple[str, int, str]]) -> list[tuple[str, int, int | None]]:
    """重记停下的那一章：新埋下的每一件沿用这一章原来记下的哪一件（模块说明「重记时 id 尽量不变」）。只认模型填的 `same_as`；没填的，和原来
    某一件去掉空白和句末标点后一字不差才沿用（兜底）。一件只沿用一次：这一章两条都认成同一件，只记头一条。回 (一句话, 段号, 沿用的 id 或 `None`)。"""
    earlier = {thread_id(one): one for one in _earlier(ledger)}
    used: set[int] = set()
    result: list[tuple[str, int, int | None]] = []
    for text, paragraph, same in opened:
        match = earlier.get(same) if same else None
        if match is None:
            match = next((one for one in earlier.values() if one.id not in used and _same_text(one.text) == _same_text(text)), None)
        if match is None:
            result.append((text, paragraph, None))
        elif match.id not in used:
            used.add(match.id)
            result.append((text, paragraph, match.id))
    return result


# ---------------------------------------------------------------- 工具和接口

def _place(numbers: Mapping[str, Link], chapter_id: str, paragraph: int) -> dict[str, Any]:
    link = numbers[chapter_id]
    return {"number": link.number, "chapter_id": chapter_id, "title": link.chapter.title, "paragraph_no": paragraph,
            "read_from": paragraph - 1, "read_to": paragraph}


def _through(link: Link | None) -> dict[str, Any] | None:
    return {"number": link.number, "chapter_id": link.chapter.id, "title": link.chapter.title} if link else None


def progress(ledger: LedgerState) -> str:
    through = ledger.through
    return f"账记到第 {through.number} 章" if through else "账还没开始记"


def ledger_note(ledger: LedgerState) -> str:
    stopped = ledger.stopped_at
    if stopped is None:
        return progress(ledger) + "，全书有正文的章都记了。" if ledger.links else "书里还没有有正文的章。"
    return f"{progress(ledger)}；停在第 {stopped.number} 章「{stopped.chapter.title}」：{REASON_SENTENCES[ledger.reason or NOT_RECORDED]}。"


def open_threads(ledger: LedgerState, up_to: int | None, recent_resolved: int) -> dict[str, Any]:
    """`read_open_threads` 的回包。"""
    limit = ledger.limit_for(up_to)
    numbers = {link.chapter.id: link for link in ledger.links}
    as_of = ledger.links[limit - 1] if limit else None
    still_open = ledger.open_at(limit)
    shown = still_open[-OPEN_THREADS_LIMIT:]
    result: dict[str, Any] = {
        "recorded_through": _through(ledger.through),
        "ledger_note": ledger_note(ledger),
        "as_of": _through(as_of),
        "open_count": len(still_open),
        "open": [{"id": thread_id(one), "text": one.text, "opened": _place(numbers, one.opened_chapter_id, one.opened_paragraph)}
                 for one in shown],
        "usage_note": USAGE_NOTE,
    }
    if up_to is not None and (ledger.through is None or up_to > ledger.through.number):
        result["as_of_note"] = (f"你要的是到第 {up_to} 章为止，账只记到"
                                + (f"第 {ledger.through.number} 章，这里给的是到第 {ledger.through.number} 章为止的。" if ledger.through
                                   else "开头，还一章都没记。"))
    if len(still_open) > len(shown):
        result["truncation_note"] = f"一共 {len(still_open)} 件开着，这里按书序给最近埋下的 {len(shown)} 件。"
    if recent_resolved > 0:
        done = ledger.resolved_at(limit)[-min(recent_resolved, RECENT_RESOLVED_LIMIT):]
        result["recently_resolved"] = [
            {"id": thread_id(one), "text": one.text, "opened": _place(numbers, one.opened_chapter_id, one.opened_paragraph),
             "resolved": _place(numbers, str(one.resolved_chapter_id), int(one.resolved_paragraph or 0))}
            for one in done
        ]
    return result


def _api_place(numbers: Mapping[str, Link], chapter_id: str, paragraph: int) -> dict[str, Any]:
    link = numbers[chapter_id]
    return {"chapterNumber": link.number, "chapterId": chapter_id, "title": link.chapter.title, "paragraphNo": paragraph}


def _api_chapter(link: Link | None) -> dict[str, Any] | None:
    return {"chapterNumber": link.number, "chapterId": link.chapter.id, "title": link.chapter.title} if link else None


def status_block(ledger: LedgerState) -> dict[str, Any]:
    """`/organizer/status` 的 `threads` 那一格：账记到第几章、停在哪一章和为什么、开着 / 回收了几件、上一回记账出的错（成了一次就清掉；
    `message` 是给界面摆的那一句人话，格名同章索引那一格的 `lastError`，句子是账自己的 `organizer.LEDGER_ERROR_SENTENCES`）。"""
    from .organizer import ledger_error_sentence

    stopped = ledger.stopped_at
    failure = ledger.failure
    last_error = None
    if failure.key is not None and failure.code:
        last_error = {"code": failure.code, "message": ledger_error_sentence(failure.code), "detail": failure.detail or "", "at": failure.at,
                      "attempts": failure.attempts}
    return {
        "through": _api_chapter(ledger.through),
        "stoppedAt": {**(_api_chapter(stopped) or {}), "reason": ledger.reason} if stopped is not None else None,
        "open": len(ledger.open_at(ledger.valid)),
        "resolved": len(ledger.resolved_at(ledger.valid)),
        "progress": progress(ledger),
        "lastError": last_error,
    }


def threads_page(ledger: LedgerState, status: str, before: int | None, offset: int, limit: int) -> dict[str, Any]:
    """`GET /organizer/threads`：`before` 是「到第几章为止（含）」，不填是账记到的那一章；`status` 是开着 / 已回收 / 全部。按埋下的先后。"""
    upto = ledger.limit_for(before)
    numbers = {link.chapter.id: link for link in ledger.links}
    still_open = ledger.open_at(upto)
    done = ledger.resolved_at(upto)
    picked = {"open": still_open, "resolved": done, "all": still_open + done}[status]
    picked = sorted(picked, key=lambda one: (one.opened_seq, one.opened_paragraph, one.id))
    closed = {one.id for one in done}
    block = status_block(ledger)
    return {
        "recordedThrough": block["through"],
        "stoppedAt": block["stoppedAt"],
        "progress": block["progress"],
        "asOf": _api_chapter(ledger.links[upto - 1] if upto else None),
        "status": status,
        "openCount": len(still_open),
        "resolvedCount": len(done),
        "total": len(picked),
        "offset": offset,
        "limit": limit,
        "threads": [
            {"id": thread_id(one), "text": one.text, "state": "resolved" if one.id in closed else "open",
             "opened": _api_place(numbers, one.opened_chapter_id, one.opened_paragraph),
             "resolved": _api_place(numbers, str(one.resolved_chapter_id), int(one.resolved_paragraph or 0)) if one.id in closed else None}
            for one in picked[offset:offset + limit]
        ],
    }


__all__ = [
    "CANDIDATES_PER_LINE", "OPEN_THREADS_LIMIT", "PREVIOUS_HEAD", "SIMILAR_MIN", "LedgerState", "Link", "Thread", "chain", "decide",
    "fingerprint", "grams", "index_ready", "instructions", "needs_model", "open_threads", "output_type", "progress", "prompt", "read_state",
    "reuse", "state", "status_block", "thread_id", "threads_page",
]
