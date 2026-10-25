"""未回收事项账（作者 10-26 定 0–3 都做；第 2b 步，单子 order-be-step2b-threads-map）：书里埋下了哪些事、在第几章第几段，到第几章回收了。

1a 的每章索引带着这一章埋下的（`opened`）、回收的（`resolved`），都是各章各说各的散字。这里把它们串成一本**按书序的账**，派生的，存在
`derived/organizer.sqlite3`（`organizer_store` 的 `thread_ledger` / `thread` 两张表），删了能重建；不碰书。作者自己的期待账（期待卡、计划节点）
才是定稿，这一本只是 AI 读索引记的，可能漏记、错记。

**账链**：书序里有正文的章（空章没有索引，跳过），第 `seq` 位（0 起）是第 seq+1 个有正文的章。每一位记一行：哪一章、记的时候它的索引是哪一份
（`input_key`：索引那一份正文的哈希 + 埋下 / 回收那两样）。

**只能连着记**（`state`）：从第 0 位往后看，这一位的行在、是这一章、索引是同一份，而且这一章此刻的索引是好的（`done`），才算记好了；
头一个不是的那一位就是账停下的地方，「账记到」它前一章。所以中间某章的索引还没做好、过期了、索引失败了，账就停在它前一章，不跳过。
读的时候只认记好的那一段：那之后埋下的事不算，那之后的回收当没回收（行先留着，重记那一位时一个事务丢掉，`organizer_store.record_ledger`）。

**记一章**（问索引模型，`prompt` / `decide`）：输入只有到这一章之前还开着的事（id + 一句话 + 埋在哪，最近埋下的 `OPEN_LIMIT` 件）和这一章索引里的
埋下 / 回收那两样，**不给正文**。说明在 `thread_ledger_instructions.md`。回这一章回收了开着的哪几件（id + 段号）、新埋下的事（规范成一句话 + 段号；
和开着的某一件是同一件就填 `same_as`，不另记）。id 和 `same_as` 的枚举走 `json_schema_extra`（每次现做，只是提示，不当校验：校验失败会让整次
调用作废）；认不出的 id、越界的段号扔掉，同一章里、和开着的字面一样的（去掉空白和句末标点）并成一件。这一章的索引里埋下、回收都没有，或者只有
回收、却没有开着的事可回收：不问模型，直接记一行。

**改了前面一章**：那一章的索引一变，账从那一章起往后重记（它后面的输入都跟着变）。只在空闲（没有要索引的章）时做；重记要丢掉的行超过
`LEDGER_FREE_REDO` 行时，要等账上那几章的索引连着 `LEDGER_SETTLE_SECONDS` 没再变才动手（`Pacer`）——作者一下午在前面几章来回改，只重记一遍。
只往后接新章、或者改的是最后几章，不等。

没指定索引模型时不记（后台那一个整个不跑）。出错同 1a 那一套（`organizer.Organizer._ledger_step`）：认 `code`、记进 `meta`、退避，密钥被拒这一类
当场停；同一位、同一份索引连错 `organizer.MAX_ATTEMPTS` 次就停在那里，等那一章的索引再变（账不能跳过它）。
"""
from __future__ import annotations

import hashlib
import json
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from pydantic import BaseModel, Field, create_model

from . import organizer_store
from .organizer_store import Digest, Failure, LedgerRow, Thread

INSTRUCTIONS_PATH = Path(__file__).with_name("thread_ledger_instructions.md")

# 记一章时交给模型的开着的事最多几件（最近埋下的）。更早的那些这一次回收不了，留着。
OPEN_LIMIT = 80
# 重记要丢掉超过这么多行，就等账上那几章的索引连着这么久没再变（秒）。
LEDGER_FREE_REDO = 3
LEDGER_SETTLE_SECONDS = 1800.0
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
    CHANGED: "这一章的索引变了，账从这一章起重记",
    FAILED: "记这一章连着出错，先停在这里，等这一章的索引再变",
}
USAGE_NOTE = (
    "这本账是派生的：AI 读各章索引按书序记的，可能漏记、错记，回收认得也可能不准。要下定论、要引用，先用 read_chapter 读原文（paragraph_start 填 "
    "read_from、paragraph_end 填 read_to，段号从 1 起，同 propose_text_change）。作者的期待账（期待卡、计划节点）才是定稿：作者那边没记、你觉得"
    "该记的，用现有的提议（期待卡、计划节点）提给作者。"
)


def instructions() -> str:
    """记账那一次交给模型的说明，每一次现读。"""
    return INSTRUCTIONS_PATH.read_text(encoding="utf-8").strip()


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


def input_key(chapter: Any, digest: Digest | None) -> str | None:
    """这一章此刻的索引是哪一份：索引那一份正文的哈希 + 埋下 / 回收那两样。索引没做好、过期了：`None`。"""
    if digest is None or digest.text_hash is None or digest.text_hash != chapter.hash:
        return None
    raw = json.dumps([digest.text_hash, digest.opened, digest.resolved], ensure_ascii=False, sort_keys=True)
    return hashlib.sha256(raw.encode("utf-8")).hexdigest()


def failure_key(link: Link, key: str) -> str:
    return f"{link.seq}:{link.chapter.id}:{key}"


@dataclass
class LedgerState:
    """账此刻的样子：`valid` 是记好了的那一段的长度（`links[:valid]`），`reason` 是停在 `links[valid]` 的原因（全记完是 `None`）。"""

    links: list[Link]
    rows: list[LedgerRow]
    threads: list[Thread]
    keys: list[str | None]
    valid: int
    reason: str | None
    failure: Failure = organizer_store.NO_FAILURE

    @property
    def through(self) -> Link | None:
        return self.links[self.valid - 1] if self.valid else None

    @property
    def stopped_at(self) -> Link | None:
        return self.links[self.valid] if self.valid < len(self.links) else None

    @property
    def redo(self) -> int:
        """接着记的话要丢掉的行（记好的那一段之后还留着的）。"""
        return sum(1 for row in self.rows if row.seq >= self.valid)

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


def state(book: Sequence[Any], digests: Mapping[str, Digest], rows: Sequence[LedgerRow], threads: Sequence[Thread],
          failure: Failure = organizer_store.NO_FAILURE, max_attempts: int = 3) -> LedgerState:
    """账记到哪（模块说明「只能连着记」）。`failure` 是账那一路上一回出错：停下的那一位连错满 `max_attempts` 次，原因记成 `FAILED`。"""
    links = chain(book)
    by_seq = {row.seq: row for row in rows}
    keys = [input_key(link.chapter, digests.get(link.chapter.id)) for link in links]
    valid = 0
    reason: str | None = None
    for link, key in zip(links, keys, strict=True):
        row = by_seq.get(link.seq)
        if key is not None and row is not None and row.chapter_id == link.chapter.id and row.input_key == key:
            valid += 1
            continue
        if key is None:
            reason = INDEX_NOT_READY
        elif failure.key == failure_key(link, key) and failure.attempts >= max_attempts:
            reason = FAILED
        else:
            reason = NOT_RECORDED if row is None else CHANGED
        break
    return LedgerState(links=links, rows=list(rows), threads=list(threads), keys=keys, valid=valid, reason=reason, failure=failure)


def read_state(package: str | Path, book: Sequence[Any], digests: Mapping[str, Digest], max_attempts: int = 3) -> LedgerState:
    rows, threads = organizer_store.read_ledger(package)
    return state(book, digests, rows, threads, organizer_store.ledger_failure(package), max_attempts)


class Pacer:
    """重记的防抖（后台那一个里一本书一个，只记在内存里）：重记要丢掉的行超过 `LEDGER_FREE_REDO`，就等账上那几章的输入连着
    `LEDGER_SETTLE_SECONDS` 没再变。签名只看已经记过的那几位（往后新写的章不算「又变了」）。"""

    def __init__(self) -> None:
        self._signature: str | None = None
        self._since = 0.0

    def ready(self, ledger: LedgerState, now: float) -> bool:
        if ledger.redo <= LEDGER_FREE_REDO:
            return True
        recorded = len(ledger.rows)
        raw = json.dumps([[link.chapter.id, key] for link, key in zip(ledger.links[:recorded], ledger.keys[:recorded], strict=True)])
        signature = hashlib.sha256(raw.encode("utf-8")).hexdigest()
        if signature != self._signature:
            self._signature, self._since = signature, now
        return now - self._since >= LEDGER_SETTLE_SECONDS


# ---------------------------------------------------------------- 记一章（问索引模型）

def thread_id(thread: Thread) -> str:
    return f"t{thread.id}"


def needs_model(ledger: LedgerState, digest: Digest) -> bool:
    """这一章要不要问模型：索引里埋下、回收都没有，或者只有回收、却没有开着的事可回收，就不用问。"""
    return bool(digest.opened) or (bool(digest.resolved) and bool(ledger.open_at(ledger.valid)))


def prompt(ledger: LedgerState, digest: Digest) -> tuple[str, list[str]]:
    """交给模型的那一份和这一次列出来的开着的事的 id（枚举用）：开着的事（最近 `OPEN_LIMIT` 件）、这一章索引的埋下 / 回收。不给正文。"""
    link = ledger.links[ledger.valid]
    numbers = {one.chapter.id: one.number for one in ledger.links}
    still_open = ledger.open_at(ledger.valid)
    shown = still_open[-OPEN_LIMIT:]
    lines = [f"这一章：第 {link.number} 章「{link.chapter.title}」（共 {len(link.chapter.paragraphs)} 段）", ""]
    if shown:
        lines.append(f"到这一章之前还开着的事（共 {len(still_open)} 件"
                     + (f"，这里列最近埋下的 {len(shown)} 件" if len(shown) < len(still_open) else "") + "）：")
        lines.extend(f"- [{thread_id(one)}] {one.text}（第 {numbers.get(one.opened_chapter_id, '?')} 章第 {one.opened_paragraph} 段埋下）"
                     for one in shown)
    else:
        lines.append("到这一章之前还开着的事：（没有）")
    lines += ["", "这一章的索引里记着的："]
    for title, items in (("埋下的", digest.opened), ("回收的", digest.resolved)):
        lines.append(f"{title}：" + ("" if items else "（没有）"))
        lines.extend(f"- {str(item.get('text') or '').strip()}（第 {item.get('paragraph')} 段）" for item in items)
    return "\n".join(lines), [thread_id(one) for one in shown]


def output_type(ids: Sequence[str]) -> type[BaseModel]:
    """这一次的结构化输出。`id` / `same_as` 的枚举是这一次列出来的开着的事（每次现做，`json_schema_extra`，只是提示）。"""
    choices: dict[str, Any] | None = {"enum": list(ids)} if ids else None
    same_as: dict[str, Any] | None = {"enum": ["", *ids]} if ids else None
    resolved = create_model(
        "LedgerResolvedOutput",
        id=(str, Field(description="回收的那一件开着的事的 id，照抄方括号里的（如 t12）", json_schema_extra=choices)),
        paragraph=(int, Field(description="这一章里回收它的那一段的段号（从 1 起）")),
    )
    opened = create_model(
        "LedgerOpenedOutput",
        text=(str, Field(description="规范成一句话：谁、什么事还悬着，二十到四十字")),
        paragraph=(int, Field(description="这一章里埋下它的那一段的段号（从 1 起）")),
        same_as=(str, Field(default="", description="和开着的某一件是同一件事时填那一件的 id，新的事留空", json_schema_extra=same_as)),
    )
    return create_model(
        "LedgerOutput",
        resolved=(list[resolved], Field(default_factory=list, description="这一章回收了开着的哪几件")),  # type: ignore[valid-type]
        opened=(list[opened], Field(default_factory=list, description="这一章新埋下的事")),  # type: ignore[valid-type]
    )


_TRAILING = re.compile(r"[\s。．.！!？?；;，,、…]+$")


def _same_text(text: str) -> str:
    return _TRAILING.sub("", re.sub(r"\s+", "", text))


def decide(ledger: LedgerState, output: BaseModel) -> tuple[list[tuple[int, int]], list[tuple[str, int]]]:
    """模型回来的那一份落成 `(回收的 [(事的 id, 段号)], 新埋下的 [(一句话, 段号)])`（模块说明「记一章」）。"""
    link = ledger.links[ledger.valid]
    paragraphs = len(link.chapter.paragraphs)
    still_open = {thread_id(one): one for one in ledger.open_at(ledger.valid)}
    resolved: list[tuple[int, int]] = []
    for item in getattr(output, "resolved", []):
        one = still_open.get(str(item.id).strip())
        if one is not None and 1 <= item.paragraph <= paragraphs and one.id not in {done for done, _ in resolved}:
            resolved.append((one.id, item.paragraph))
    known = {_same_text(one.text) for one in still_open.values()}
    opened: list[tuple[str, int]] = []
    for item in getattr(output, "opened", []):
        text = str(item.text).strip()
        if not text or not 1 <= item.paragraph <= paragraphs or str(item.same_as).strip() in still_open:
            continue
        if _same_text(text) in known:
            continue
        known.add(_same_text(text))
        opened.append((text, item.paragraph))
    return resolved, opened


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
    """`/organizer/status` 的 `threads` 那一格：账记到第几章、停在哪一章和为什么、开着 / 回收了几件、上一回记账出的错（成了一次就清掉）。"""
    stopped = ledger.stopped_at
    failure = ledger.failure
    return {
        "through": _api_chapter(ledger.through),
        "stoppedAt": {**(_api_chapter(stopped) or {}), "reason": ledger.reason} if stopped is not None else None,
        "open": len(ledger.open_at(ledger.valid)),
        "resolved": len(ledger.resolved_at(ledger.valid)),
        "progress": progress(ledger),
        "lastError": {"code": failure.code, "detail": failure.detail or "", "at": failure.at, "attempts": failure.attempts}
        if failure.key is not None and failure.code else None,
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
    "LEDGER_FREE_REDO", "LEDGER_SETTLE_SECONDS", "OPEN_LIMIT", "OPEN_THREADS_LIMIT", "LedgerState", "Link", "Pacer", "chain", "decide",
    "input_key", "instructions", "needs_model", "open_threads", "output_type", "progress", "prompt", "read_state", "state",
    "status_block", "thread_id", "threads_page",
]
