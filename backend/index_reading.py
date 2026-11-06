"""AI 那一侧读索引层（作者 10-26 定 0–3 都做；这是第 1b 步，单子 order-be-step1b-use-index）。

1a（`organizer.py`）把每章的索引存进了 `derived/organizer.sqlite3`：摘要、关键事件段号、出场名字、埋下 / 回收的事。这里是协作那一侧怎么用它：

- 前情提要（`agent._chapter_recap`）、`read_chapter` 附的那一份摘要，都从 `summary_reader` 取。~~读到的章没有摘要或摘要过期，就用这一轮的
  对话模型当场现写一份、写进作品库的 `chapter_summary`~~：拖慢这一轮、花对话模型的额度、往作品库里写只给 AI 看的东西。现在不现写、不写那张表。
- 新工具 `read_chapter_index`（`chapter_index`）：按书序第几章到第几章读索引，先定位，再用 `read_chapter` 按段号读原文。
- 第 2b 步又加两个：`read_book_map`（`book_map_view`，全书地图：卷 / 十章一段的摘要，`book_map.py`）、`read_open_threads`（`open_threads_view`，
  未回收事项账：到第几章为止还开着的事，`open_threads.py`）。同 `read_chapter_index`，章按已采纳的正文认（`work`）。

**一章的摘要从哪来**（`summary_reader`，一章一章定）：
1. 有索引、和现在的正文对得上（`text_hash`）：那一份。
2. 有索引、正文后来改过（还没重新索引）：「（这一章改过了，摘要是改之前的）」再跟那一份旧摘要——给，但说清楚。
3. 没有索引（还没轮到、索引失败）：
   - 没指定索引模型（或者指定了却用不了）：退回作品库里旧的 `chapter_summary`，和现在的 `version` 对得上才用（同从前），不再写它；
   - 指定了的：「这一章还没有摘要」。不拿旧表：它按 `version` 判新旧，撤回合章、还原历史都会让同一个数对着两份正文
     （`organizer_store` 抬头那一段），而这一章迟早会被索引。
"""
from __future__ import annotations

import sqlite3
from collections.abc import Callable, Mapping, Sequence
from typing import Any

from . import book_map, open_threads, organizer_store
from .locks import LockState
from .organizer import MAX_ATTEMPTS, ChapterText, chapter_text, error_sentence, state_of
from .settings import ModelUnavailableError, organizer_selection
from .storage import PackageError, load_chapter_summaries
from .story_position import StoryCut

STALE_PREFIX = "（这一章改过了，摘要是改之前的）"
NO_SUMMARY = "这一章还没有摘要"
# `read_chapter_index` 一次最多给几章。
CHAPTER_INDEX_LIMIT = 30
# 状态给模型看的说法（同界面 1c 的五种）。
STATE_WORDS = {"done": "已索引", "stale": "过期", "pending": "待索引", "failed": "失败", "empty": "空章"}
NAME_KINDS = ("人物", "地点", "物品", "其他")
USAGE_NOTE = (
    "索引是后台按已采纳的正文整理的，只给你定位用：先看哪一章、哪几段，再用 read_chapter 读原文（paragraph_start 填 read_from、"
    "paragraph_end 填 read_to）。摘要、事件、名字可能漏、可能错，不当证据：引用、改稿一律以原文为准。段号从 1 起，同 propose_text_change。"
)
NO_INDEX_MODEL_NOTE = (
    "还没指定索引模型，书里的章没有索引：要找某件事在哪，用 list_chapters 看目录、search_manuscript 搜正文，再 read_chapter 读原文。"
)
NO_INDEX_MODEL_LEDGER_NOTE = "还没指定索引模型，账不会往下记：要找前面埋下的事，用 read_chapter_index、search_manuscript 找，再 read_chapter 读原文。"
NO_INDEX_MODEL_MAP_NOTE = "还没指定索引模型，地图不会往下做：要看前面写了什么，用 list_chapters 看目录、read_chapter_index 看各章摘要。"
PENDING_CHANGES_NOTE = (
    "这条对话里有改这一章正文的待定提议：read_chapter 读到的是叠上它之后的样子，索引按已采纳的正文，段号可能对不上，以 read_chapter 为准。"
)
STATE_NOTES = {
    "stale": "这一章改过了，下面是改之前那一版的索引，段号也是那一版的：要用哪几段，先 read_chapter 核对。",
    "pending": "这一章还没索引：用 read_chapter 读原文。",
    "empty": "这一章没有正文",
}


def index_model_usable() -> bool:
    """索引模型指定了、而且用得了。用不了（档案删了、停用了……）的时候索引不会往前走，当没指定。"""
    try:
        return organizer_selection() is not None
    except ModelUnavailableError:
        return False


def _as_chapter(chapter: Mapping[str, Any]) -> ChapterText:
    return chapter_text(str(chapter.get("id")), str(chapter.get("title") or ""), str(chapter.get("text") or ""))


def summary_reader(package: str) -> Callable[[Mapping[str, Any]], str | None]:
    """给一章（`work["chapters"]` 那种）回它的摘要，没有就是 `None`（规矩见模块说明）。派生库、旧表各读一次，回来的函数可以连着问好几章。"""
    digests = organizer_store.read_digests(package)
    old: dict[str, tuple[str, int]] = {}
    if not index_model_usable():
        # 摘要是附带的：读不出旧表（书挪走了、库坏了）就当没有，不让它把读章、前情提要一起拖垮。
        try:
            old = load_chapter_summaries(package)
        except (PackageError, OSError, sqlite3.Error):
            old = {}

    def summary(chapter: Mapping[str, Any]) -> str | None:
        chapter_id = str(chapter.get("id"))
        row = digests.get(chapter_id)
        if row is not None and row.text_hash is not None and row.summary:
            return row.summary if row.text_hash == _as_chapter(chapter).hash else STALE_PREFIX + row.summary
        stored = old.get(chapter_id)
        if stored is not None and stored[0] and stored[1] == int(chapter.get("version", 0) or 0):
            return stored[0]
        return None

    return summary


def _paragraph_label(start: int, end: int) -> str:
    return f"第 {start} 段" if start == end else f"第 {start}—{end} 段"


def _span(start: Any, end: Any, text: Any) -> dict[str, Any] | None:
    """一处段号区间（1 起、含两头）：「第 a—b 段」，加上给 read_chapter 的 read_from（0 起）/ read_to（不含）。段号坏了的不给。"""
    if not isinstance(start, int) or not isinstance(end, int) or start < 1 or end < start:
        return None
    return {"paragraphs": _paragraph_label(start, end), "read_from": start - 1, "read_to": end, "text": str(text or "")}


def _point(paragraph: Any, text: Any) -> dict[str, Any] | None:
    span = _span(paragraph, paragraph, text)
    if span is None:
        return None
    return {"paragraph": span["paragraphs"], "read_from": span["read_from"], "read_to": span["read_to"], "text": span["text"]}


def _names(rows: Sequence[Mapping[str, Any]]) -> dict[str, list[str]]:
    grouped: dict[str, list[str]] = {kind: [] for kind in NAME_KINDS}
    for one in rows:
        name = str(one.get("name") or "")
        kind = one.get("kind") if one.get("kind") in NAME_KINDS else "其他"
        if name:
            grouped[str(kind)].append(name)
    return grouped


def chapter_index(work: Mapping[str, Any], package: str, thread_id: str | None, from_chapter: int,
                  to_chapter: int | None) -> dict[str, Any]:
    """`read_chapter_index` 的回包：书序第 `from_chapter` 到第 `to_chapter` 章（1 起、含两头，最多 `CHAPTER_INDEX_LIMIT` 章）。"""
    from .agent_tools import _merged_work

    chapters = list(work.get("chapters", []))  # 已经是书序（`storage._load_chapters`），同 list_chapters 不分卷时的先后
    total = len(chapters)
    bad = [name for name, value in (("from_chapter", from_chapter), ("to_chapter", to_chapter))
           if value is not None and (not isinstance(value, int) or isinstance(value, bool) or value < 1)]
    if bad:
        return {"error": "invalid_target", "message": f"{'、'.join(bad)} 要填 1 起的章号（书序第几章）"}
    if total == 0:
        return {"error": "invalid_target", "message": "这本书还没有章"}
    if from_chapter > total:
        return {"error": "invalid_target", "message": f"这本书一共 {total} 章，from_chapter 最大是 {total}"}
    if to_chapter is not None and to_chapter < from_chapter:
        return {"error": "invalid_target", "message": "to_chapter 不能比 from_chapter 小"}
    wanted = min(total, to_chapter if to_chapter is not None else from_chapter + CHAPTER_INDEX_LIMIT - 1)
    last = min(wanted, from_chapter + CHAPTER_INDEX_LIMIT - 1)

    digests = organizer_store.read_digests(package)
    locks = LockState(work)
    volumes = {str(volume.get("id")): str(volume.get("title") or "") for volume in work.get("volumes", [])}
    merged, _ = _merged_work(work, package, thread_id)
    merged_text = {str(one.get("id")): str(one.get("text") or "") for one in merged.get("chapters", [])}
    rows: list[dict[str, Any]] = []
    counts = {word: 0 for word in STATE_WORDS.values()}
    for number, chapter in enumerate(chapters[from_chapter - 1:last], start=from_chapter):
        current = _as_chapter(chapter)
        digest = digests.get(current.id)
        state = state_of(current, digest)
        counts[STATE_WORDS[state]] += 1
        row: dict[str, Any] = {
            "number": number, "chapter_id": current.id, "title": current.title,
            "volume_title": volumes.get(str(chapter.get("volumeId"))),
            "state": STATE_WORDS[state],
            **locks.mark("chapter", current.id),
        }
        if state == "failed" and digest is not None and digest.error is not None:
            row["state_note"] = f"索引这一章没成功（{error_sentence(digest.error)}）：用 read_chapter 读原文。"
        elif state in STATE_NOTES:
            row["state_note"] = STATE_NOTES[state]
        if digest is not None and digest.text_hash is not None and state in ("done", "stale"):
            row.update({
                "summary": digest.summary,
                "paragraph_count": digest.paragraph_count,
                "key_events": [one for one in (_span(event.get("from_paragraph"), event.get("to_paragraph"), event.get("text"))
                                               for event in digest.key_events) if one is not None],
                "names": _names(digest.names),
                "opened": [one for one in (_point(item.get("paragraph"), item.get("text")) for item in digest.opened) if one],
                "resolved": [one for one in (_point(item.get("paragraph"), item.get("text")) for item in digest.resolved) if one],
            })
        if merged_text.get(current.id, current.text) != current.text:
            row["pending_changes_note"] = PENDING_CHANGES_NOTE
        rows.append(row)
    result: dict[str, Any] = {
        "found": True, "from_chapter": from_chapter, "to_chapter": last, "total_chapters": total,
        "truncated": last < wanted, "usage_note": USAGE_NOTE, "counts": counts, "chapters": rows,
    }
    if last < wanted:
        result["truncation_note"] = (
            f"一次最多 {CHAPTER_INDEX_LIMIT} 章：这一次给了第 {from_chapter}–{last} 章，后面的用 from_chapter={last + 1} 再读。"
        )
    if not index_model_usable():
        result["index_note"] = NO_INDEX_MODEL_NOTE
    return result


def _book(work: Mapping[str, Any]) -> list[ChapterText]:
    return [_as_chapter(chapter) for chapter in work.get("chapters", [])]


def book_map_view(work: Mapping[str, Any], package: str) -> dict[str, Any]:
    """`read_book_map` 的回包（`book_map.tool_view`）。"""
    titles = {str(volume.get("id")): str(volume.get("title") or "") for volume in work.get("volumes", [])}
    volumes: dict[str, tuple[str | None, str | None]] = {}
    for chapter in work.get("chapters", []):
        volume_id = chapter.get("volumeId")
        volumes[str(chapter.get("id"))] = (str(volume_id), titles[str(volume_id)]) if volume_id is not None and str(volume_id) in titles else (None, None)
    made = book_map.book_map(book_map.segments(_book(work), volumes), organizer_store.read_segments(package),
                             organizer_store.read_digests(package))
    result = book_map.tool_view(made)
    if not index_model_usable():
        result["index_note"] = NO_INDEX_MODEL_MAP_NOTE
    return result


def open_threads_view(work: Mapping[str, Any], package: str, up_to_chapter: int | None, recent_resolved: int | None,
                      cut: StoryCut | None = None) -> dict[str, Any]:
    """`read_open_threads` 的回包（`open_threads.open_threads`）。

    `cut`（此刻，`story_position.StoryCut`；单子 order-be-no-spoilers，EXP-BATCH4 单 15 · I4）：没填 `up_to_chapter` 时按此刻截——账按书序一章一章累，
    截到从第一章起、一路都不在此刻之后的那一章（`StoryCut.prefix`，一章都没有就是 0、一件都不算），~~不填就到账记到的那一章~~：当前章之后才埋的线
    被报成「埋下了、还没回收」。填了章号照填的读；埋在此刻之后的那几件标 `status: after_now`。"""
    bad = [name for name, value, least in (("up_to_chapter", up_to_chapter, 1), ("recent_resolved", recent_resolved, 0))
           if value is not None and (not isinstance(value, int) or isinstance(value, bool) or value < least)]
    if bad:
        return {"error": "invalid_target", "message": "up_to_chapter 要填 1 起的章号（书序第几章），recent_resolved 要填 0 或更大的数"}
    ledger = open_threads.read_state(package, _book(work), organizer_store.read_digests(package), MAX_ATTEMPTS)
    reach = None if up_to_chapter is not None or cut is None else cut.prefix(str(chapter.get("id")) for chapter in work.get("chapters", []))
    result = open_threads.open_threads(ledger, up_to_chapter if reach is None else reach, recent_resolved or 0)
    if reach is not None:
        result["position_note"] = (f"没填章号，按此刻算到第 {reach} 章为止（从第一章起、一路都不在此刻之后的那几章）：此刻之后才埋的事不算在里面。"
                                   if reach else "没填章号，按此刻算：此刻之前还没有章，一件都不算。")
        if "as_of_note" in result:
            result["as_of_note"] = str(result["as_of_note"]).replace("你要的是", "按此刻该", 1)
    if cut is not None:
        for item in [*result.get("open", []), *result.get("recently_resolved", [])]:
            opened = item.get("opened") or {}
            if opened.get("chapter_id") is not None and not cut.allows(str(opened["chapter_id"])):
                item["status"] = "after_now"
    if not index_model_usable():
        result["index_note"] = NO_INDEX_MODEL_LEDGER_NOTE
    return result


__all__ = [
    "CHAPTER_INDEX_LIMIT", "NO_SUMMARY", "STALE_PREFIX", "STATE_WORDS", "book_map_view", "chapter_index", "index_model_usable",
    "open_threads_view", "summary_reader",
]
