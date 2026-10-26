"""卷 / 十章一段的摘要和全书地图（作者 10-26 定 0–3 都做；第 2b 步，单子 order-be-step2b-threads-map）。

派生的，存在 `derived/organizer.sqlite3` 的 `map_segment`，删了能重建；不碰书。

**怎么切段**（`segments`）：书序里同一卷连着的那几章是一组（没分卷的章 `read_book` 排在最后，归成一组）。只数有正文的章（空章没有索引、没有摘要）。
- 有卷、这一卷有正文的章不超过 `VOLUME_MAX_CHAPTERS`（30）：整卷一段。
- 没分卷的那一组，或者一卷超过 30 章：在组里从头每 `SEGMENT_CHAPTERS`（10）章切一段，最后一段是剩下的（一卷 35 章 → 10、10、10、5）。从头固定切，
  往后加章只动最后一段，前面的段不跟着变。
段的 id 是 `<卷 id 或 ->:<第几段>`（整卷一段是 `<卷 id>:all`）。

**做一段**（问索引模型）：输入是这一段的卷名、章号范围和各章的章摘要（`prompt`），**不给正文**；说明在 `segment_summary_instructions.md`；回约 150 字。
段里每一章的索引都做好了（`done`）才做。段里任何一章的正文或章摘要变了，这一段就过期（`input_key` 对不上），空闲时重做；上一版照样留着、标过期。
没指定索引模型时不做。出错同 1a：认 `code`、记在这一段那一行上、退避，密钥被拒这一类当场停；同一份输入连错三次就不再试，等输入再变。

**全书地图**（`book_map`）：按书序把各段排起来，每段一行「第 a–b 章 · 卷名：摘要」（还没做的那一段写「（还没做）」）。整份（各行用换行接起来）
不超过 `MAP_MAX_CHARS`（6000）字。超了就截各段的摘要：找一个长度 c，长过 c 的那几段都截到 c 字（末一个字换成「…」），短的不动，c 取放得下的
最大的那个——长的段先让，短的段一个字不少。连「第 a–b 章 · 卷名：」这些标签都放不下（几千章的书），从后往前整段省掉，最后加一行说省了几段。
"""
from __future__ import annotations

import hashlib
import json
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from pydantic import BaseModel, Field

from . import organizer_store
from .organizer_store import Digest, SegmentRow
from .storage import _open_connection, closed_after, package_db_path

INSTRUCTIONS_PATH = Path(__file__).with_name("segment_summary_instructions.md")

SEGMENT_CHAPTERS = 10
VOLUME_MAX_CHAPTERS = 30
MAP_MAX_CHARS = 6000
ELLIPSIS = "…"
NO_VOLUME = "没分卷"
NOT_MADE = "（还没做）"
STATES = ("done", "stale", "pending")
USAGE_NOTE = (
    "全书地图是派生的：AI 拿各章的索引摘要缩写的，不当证据。要看某一段的细节，按 from_chapter / to_chapter 用 read_chapter_index 看那几章的"
    "摘要和关键事件，再用 read_chapter 读原文。state 是 stale 的那一段，后来有章改过，摘要可能过期。"
)


def instructions() -> str:
    """做一段摘要那一次交给模型的说明，每一次现读。"""
    return INSTRUCTIONS_PATH.read_text(encoding="utf-8").strip()


def read_volumes(package: str | Path) -> dict[str, tuple[str | None, str | None]]:
    """每一章在哪一卷：章 id → (卷 id, 卷名)；没分卷是 `(None, None)`。"""
    with closed_after(_open_connection(package_db_path(package))) as conn:
        rows = conn.execute("SELECT c.id, c.volume_id, v.title FROM chapter c LEFT JOIN volume v ON v.id = c.volume_id").fetchall()
    return {str(row[0]): (str(row[1]) if row[2] is not None else None, str(row[2]) if row[2] is not None else None) for row in rows}


@dataclass(frozen=True)
class Segment:
    """一段：`chapters` 是 (书序第几章（1 起，空章也算号）, 那一章)。"""

    id: str
    number: int
    volume_id: str | None
    volume_title: str | None
    chapters: tuple[tuple[int, Any], ...]

    @property
    def first(self) -> int:
        return self.chapters[0][0]

    @property
    def last(self) -> int:
        return self.chapters[-1][0]

    @property
    def label(self) -> str:
        span = f"第 {self.first} 章" if self.first == self.last else f"第 {self.first}–{self.last} 章"
        return f"{span} · {self.volume_title or NO_VOLUME}"


def segments(book: Sequence[Any], volumes: Mapping[str, tuple[str | None, str | None]]) -> list[Segment]:
    """按模块说明「怎么切段」切。"""
    groups: list[tuple[str | None, str | None, list[tuple[int, Any]]]] = []
    for number, chapter in enumerate(book, start=1):
        volume_id, title = volumes.get(chapter.id, (None, None))
        if not groups or groups[-1][0] != volume_id:
            groups.append((volume_id, title, []))
        if chapter.paragraphs:
            groups[-1][2].append((number, chapter))
    found: list[Segment] = []
    for volume_id, title, chapters in groups:
        if not chapters:
            continue
        if volume_id is not None and len(chapters) <= VOLUME_MAX_CHAPTERS:
            found.append(Segment(id=f"{volume_id}:all", number=len(found) + 1, volume_id=volume_id, volume_title=title,
                                 chapters=tuple(chapters)))
            continue
        for part, start in enumerate(range(0, len(chapters), SEGMENT_CHAPTERS)):
            found.append(Segment(id=f"{volume_id or '-'}:{part}", number=len(found) + 1, volume_id=volume_id, volume_title=title,
                                 chapters=tuple(chapters[start:start + SEGMENT_CHAPTERS])))
    return found


def input_key(segment: Segment, digests: Mapping[str, Digest]) -> str | None:
    """这一段此刻的输入：各章 id、正文哈希、章摘要。有一章的索引没做好（没有、过期、失败）：`None`。"""
    parts: list[list[str]] = []
    for _, chapter in segment.chapters:
        digest = digests.get(chapter.id)
        if digest is None or digest.text_hash != chapter.hash or not digest.summary:
            return None
        parts.append([chapter.id, chapter.hash, digest.summary])
    return hashlib.sha256(json.dumps(parts, ensure_ascii=False).encode("utf-8")).hexdigest()


def state_of(segment: Segment, row: SegmentRow | None, digests: Mapping[str, Digest]) -> str:
    """已做 `done` / 过期 `stale`（有上一版、输入变了）/ 还没做 `pending`。"""
    if row is None or row.summary is None:
        return "pending"
    return "done" if row.input_key is not None and row.input_key == input_key(segment, digests) else "stale"


def next_segment(found: Sequence[Segment], rows: Mapping[str, SegmentRow], digests: Mapping[str, Digest],
                 max_attempts: int = 3) -> tuple[Segment, str] | None:
    """按书序头一段要做的（还没做 / 过期，段里每章索引都好了，这一份输入没连错满 `max_attempts` 次）：`(那一段, 它的输入)`。"""
    for segment in found:
        key = input_key(segment, digests)
        row = rows.get(segment.id)
        if key is None or (row is not None and row.summary is not None and row.input_key == key):
            continue
        if row is not None and row.error_key == key and row.attempts >= max_attempts:
            continue
        return segment, key
    return None


def prompt(segment: Segment, digests: Mapping[str, Digest]) -> str:
    """交给模型的那一份：卷名、章号范围、各章的章摘要。不给正文。"""
    lines = [f"这一段：{segment.label}（共 {len(segment.chapters)} 章）", "", "各章的摘要（按书序）："]
    lines.extend(f"第 {number} 章「{chapter.title}」：{digests[chapter.id].summary}" for number, chapter in segment.chapters)
    return "\n".join(lines)


class SegmentSummaryOutput(BaseModel):
    summary: str = Field(description="这一段的摘要，150 字左右，不超过 200 字")


# ---------------------------------------------------------------- 地图

def _cap(lengths: Sequence[int], budget: int) -> int | None:
    """放得下的最大截长 c：`sum(min(长度, c)) <= budget`。不用截是 `None`；一个字都放不下是 0。"""
    if sum(lengths) <= budget:
        return None
    low, high = 0, max(lengths)
    while low < high:
        middle = (low + high + 1) // 2
        if sum(min(length, middle) for length in lengths) <= budget:
            low = middle
        else:
            high = middle - 1
    return low


def book_map(found: Sequence[Segment], rows: Mapping[str, SegmentRow], digests: Mapping[str, Digest]) -> dict[str, Any]:
    """全书地图（模块说明「全书地图」）：各段按书序、标状态、截到 `MAP_MAX_CHARS` 以内。工具和接口都用这一份。"""
    entries: list[dict[str, Any]] = []
    for segment in found:
        row = rows.get(segment.id)
        state = state_of(segment, row, digests)
        summary = row.summary if row is not None and state != "pending" else None
        entries.append({"segment": segment, "state": state, "summary": summary})
    omitted = 0

    def fixed(kept: Sequence[dict[str, Any]], dropped: int) -> int:
        labels = sum(len(entry["segment"].label) + 1 + (len(NOT_MADE) if entry["summary"] is None else 0) for entry in kept)
        note = len(_omitted_note(dropped)) + 1 if dropped else 0
        return labels + max(len(kept) - 1, 0) + note

    while entries and fixed(entries, omitted) + sum(1 for entry in entries if entry["summary"]) > MAP_MAX_CHARS:
        entries.pop()
        omitted += 1
    lengths = [len(entry["summary"]) for entry in entries if entry["summary"]]
    cap = _cap(lengths, MAP_MAX_CHARS - fixed(entries, omitted)) if lengths else None
    lines: list[str] = []
    for entry in entries:
        summary = entry["summary"]
        entry["cut"] = cap is not None and summary is not None and len(summary) > cap
        if cap is not None and entry["cut"]:
            entry["summary"] = summary[:max(cap - 1, 0)] + ELLIPSIS
        lines.append(f"{entry['segment'].label}：{entry['summary'] if entry['summary'] is not None else NOT_MADE}")
    if omitted:
        lines.append(_omitted_note(omitted))
    text = "\n".join(lines)
    return {"entries": entries, "omitted": omitted, "cap": cap, "text": text, "total_chars": len(text),
            "counts": {state: sum(1 for one in found if state_of(one, rows.get(one.id), digests) == state) for state in STATES},
            "segments": len(found)}


def _omitted_note(count: int) -> str:
    return f"（后面还有 {count} 段，地图放不下）"


def read_map(package: str | Path, book: Sequence[Any], digests: Mapping[str, Digest]) -> dict[str, Any]:
    return book_map(segments(book, read_volumes(package) if book else {}), organizer_store.read_segments(package), digests)


def tool_view(made: dict[str, Any]) -> dict[str, Any]:
    """`read_book_map` 的回包。"""
    result: dict[str, Any] = {
        "segments": [
            {"number": entry["segment"].number, "volume": entry["segment"].volume_title, "from_chapter": entry["segment"].first,
             "to_chapter": entry["segment"].last, "chapter_count": len(entry["segment"].chapters), "state": entry["state"],
             "summary": entry["summary"], **({"cut": True} if entry["cut"] else {})}
            for entry in made["entries"]
        ],
        "counts": made["counts"],
        "total_chars": made["total_chars"],
        "max_chars": MAP_MAX_CHARS,
        "usage_note": USAGE_NOTE,
    }
    if made["cap"] is not None:
        result["truncation_note"] = f"整份超过 {MAP_MAX_CHARS} 字，长过 {made['cap']} 字的段摘要截到了 {made['cap']} 字（标 cut）。"
    if made["omitted"]:
        result["omitted_note"] = f"后面还有 {made['omitted']} 段放不下，省掉了。"
    if not made["segments"]:
        result["message"] = "书里还没有有正文的章，地图是空的。"
    return result


def api_view(made: dict[str, Any], rows: Mapping[str, SegmentRow]) -> dict[str, Any]:
    """`GET /organizer/map`。每段出错那一格的 `message` 是给界面摆的那一句人话（地图自己的 `organizer.MAP_ERROR_SENTENCES`，第 2b-3 步）。"""
    from .organizer import map_error_sentence

    def error(segment: Segment) -> dict[str, Any] | None:
        row = rows.get(segment.id)
        if row is None or row.error is None:
            return None
        return {"code": row.error, "message": map_error_sentence(row.error), "detail": row.error_detail or "", "at": row.error_at,
                "attempts": row.attempts}

    return {
        "segments": [
            {"id": entry["segment"].id, "number": entry["segment"].number, "volumeId": entry["segment"].volume_id,
             "volumeTitle": entry["segment"].volume_title, "fromChapter": entry["segment"].first, "toChapter": entry["segment"].last,
             "chapterCount": len(entry["segment"].chapters), "state": entry["state"], "summary": entry["summary"], "cut": entry["cut"],
             "builtAt": rows[entry["segment"].id].built_at if entry["segment"].id in rows else None, "error": error(entry["segment"])}
            for entry in made["entries"]
        ],
        **made["counts"],
        "total": made["segments"],
        "omitted": made["omitted"],
        "totalChars": made["total_chars"],
        "maxChars": MAP_MAX_CHARS,
        "progress": progress(made),
    }


def progress(made: dict[str, Any]) -> str:
    return f"地图做了 {made['counts']['done']} / {made['segments']} 段"


def status_block(made: dict[str, Any]) -> dict[str, Any]:
    """`/organizer/status` 的 `map` 那一格。"""
    return {**made["counts"], "total": made["segments"], "progress": progress(made)}


__all__ = [
    "MAP_MAX_CHARS", "SEGMENT_CHAPTERS", "VOLUME_MAX_CHAPTERS", "Segment", "SegmentSummaryOutput", "api_view", "book_map", "input_key",
    "instructions", "next_segment", "progress", "prompt", "read_map", "read_volumes", "segments", "state_of", "status_block", "tool_view",
]
