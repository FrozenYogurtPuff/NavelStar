"""「只拿回这一章」：正文和节拍一趟写回那一份的样子（EXP-BATCH4 B2，作者 11-03「按建议派」；单子 order-be-history）。

~~前端两步：`POST /history`（还原前）→ `PUT /chapters/{id}/text` 只写正文~~：那条路绕过了唯一会重算节拍范围的 `session.setDraftText`，
`save_chapter_text` 又不夹旧范围（「客户端重新对齐」），节拍就停在新正文的偏移上——「青绫纸」新开头三段、节拍整体后移 40，拿回之后正文
回到 303 字，节拍还是 [40,77) [79,143) [145,282)，「雨停」从「是用旧年的青绫纸封的…」开始；旧稿更短时越界、显示 0 字。引着这些节拍的
计划节点、按节拍给 AI 的上下文都跟着指错。

这里一趟做完（`take_back_chapter`）：

1. **先把那一份里的这一章读进内存**（正文 + 这一章的节拍），再存「还原前」。~~先存再读~~：存「还原前」那一下照规矩清理，要拿回的那一份
   可能当场被删（同整本还原 EXP-BATCH2 单 6 · M7）。
2. 存「还原前」；存不下来就抛，这一章一个字都不动。
3. 一个写事务里写正文（`chapter.version` 照普通改正文那样 +1）和这一章每一个节拍的范围、「跟着往下写」那一格，作品修订号 +1。

路由挂在 `/history/{version_id}/chapters/{chapter_id}/take-back`（同整本还原 `/history/{version_id}/restore`）：`/history` 开头的不打「当天第一次
改动前」（`app.history_write_guard`）。~~挂在 `/chapters/…` 下~~：那一道在进这里之前先存一份、照规矩清理，要拿回的那一份当场被删、回 404——
第 1 步先读也挡不住。紧接着存的「还原前」就是同一刻的样子，不缺那一份。

## 节拍怎么摆（作者定：节拍跟着正文一起回到那时的位置；后建的、删了的由 be 出方案，见 `take_back_beats`）

- **那一份里就在这一章的节拍**：范围、「跟着往下写」回到那一份的样子。名字、颜色不动（那是作者后来改的名字，不是位置）。
- **那一份之后才建的**（或者后来从别的章挪进来的）：它圈的字在那一份里还在，就跟着字走——沿「现在 → 那一份」的逐字对照把两头映过去
  （`text_diff.offset_interval`，起点靠前、终点靠后，同前端 `remapBeatRangesAfterTextChange`），再吸附到整段（同
  `alignBeatRangesToParagraphs`）；字在那一份里没有了，或者那几段那时归别的节拍（和上一条摆回去的那几个重叠），就成「没落位」
  （范围空着）。节拍本身留着：名字、颜色、计划节点引着它的、锁都不动，作者再拖回正文里。它不跟着往下写（那时这一棒在那一份的节拍手里）。
- **那一份里有、现在删了的**：不回来。那是作者在那一份之后自己删的；「只拿回这一章」拿回的是正文，节拍只是跟着字摆，不替作者把删掉的东西
  建回来。要连它们一起回来是「还原到这一份」（整本）。
- **那一份里在这一章、现在挪到别的章去的**：留在现在那一章，不动。
- 最后一道：每个范围夹在正文里（旧存档里存着越界的范围也不写进去），彼此不重叠；写之前照改范围那条路再查一遍（`_validate_range` /
  `_validate_no_overlap`）。
- 节拍的 `position` 不动：界面按正文里的次序摆（作者 2026-09-27），存下的号只管没落位的那几个排在哪。
"""
from __future__ import annotations

import sqlite3
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

from .history import HISTORY_DIRNAME, before_restore, list_versions
from .manuscript import _bump_revision, _chapter, _validate_no_overlap, _validate_range
from .manuscript_structure import utf16_len
from .storage import (
    CURRENT_SCHEMA_VERSION,
    NotFoundError,
    migrate_connection,
    open_package,
    package_db_path,
)
from .text_diff import DiffPart, diff_text, offset_interval, paragraph_bounds

Range = tuple[int, int]


@dataclass(frozen=True)
class BeatNow:
    """现在这一章里的一个节拍。"""

    id: str
    range: Range | None
    tail_following: bool


@dataclass(frozen=True)
class BeatThen:
    """那一份里这一章的一个节拍。"""

    range: Range | None
    tail_following: bool


@dataclass(frozen=True)
class ChapterThen:
    text: str
    beats: dict[str, BeatThen]


def _clamp(span: Range | None, length: int) -> Range | None:
    if span is None:
        return None
    start = min(max(span[0], 0), length)
    end = min(max(span[1], 0), length)
    return (start, end) if end > start else None


def _nearest_index(values: Sequence[int], target: int) -> int:
    """同前端 `nearestIndex`：离得最近的那一个，一样近取前面的。"""
    best = 0
    distance = None
    for index, value in enumerate(values):
        gap = abs(value - target)
        if distance is None or gap < distance:
            best, distance = index, gap
    return best


def _to_paragraphs(text: str, span: Range) -> Range | None:
    """吸附到整段（同前端 `alignBeatRangesToParagraphs` 的一拍）：起点到最近的段首，终点到最近的段尾（不早于起点那一段）。"""
    starts, ends = paragraph_bounds(text)
    if not starts:
        return None
    first = _nearest_index(starts, span[0])
    last = max(first, _nearest_index(ends, span[1]))
    start, end = starts[first], ends[last]
    return (start, end) if end > start else None


def _overlaps(span: Range, taken: Sequence[Range]) -> bool:
    return any(span[0] < other[1] and other[0] < span[1] for other in taken)


def take_back_beats(
    current_text: str, old_text: str, current: Sequence[BeatNow], then: Mapping[str, BeatThen]
) -> dict[str, tuple[Range | None, bool]]:
    """这一章拿回 `old_text` 之后每一个节拍（`current` 里的每一个，一个不多一个不少）的（范围, 跟着往下写）。规矩见文件头。"""
    length = utf16_len(old_text)
    result: dict[str, tuple[Range | None, bool]] = {}
    taken: list[Range] = []

    # 那一份里就在这一章的：回到那时的范围（夹在正文里；旧存档里彼此压着的，后一个从前一个的末尾起）。
    returning = sorted(
        (beat for beat in current if beat.id in then),
        key=lambda beat: (then[beat.id].range or (length + 1, 0))[0],
    )
    reach = 0
    for beat in returning:
        old = then[beat.id]
        span = _clamp(old.range, length)
        if span is not None:
            span = (max(span[0], reach), span[1]) if span[1] > reach else None
        if span is not None:
            taken.append(span)
            reach = span[1]
        result[beat.id] = (span, old.tail_following)

    # 那一份之后才进这一章的：跟着它圈的字走，字没了或者那几段那时归别的节拍就没落位。
    parts: list[DiffPart] | None = None
    arriving = sorted(
        (beat for beat in current if beat.id not in then),
        key=lambda beat: (beat.range or (1 << 62, 0))[0],
    )
    for beat in arriving:
        followed: Range | None = None
        if beat.range is not None:
            if parts is None:
                parts = diff_text(current_text, old_text)
            start = offset_interval(parts, beat.range[0])[0]
            end = offset_interval(parts, beat.range[1])[1]
            if end > start:
                followed = _to_paragraphs(old_text, (start, end))
            if followed is not None and _overlaps(followed, taken):
                followed = None
            if followed is not None:
                taken.append(followed)
        result[beat.id] = (followed, False)
    return result


def _snapshot_chapter(snapshot: Path, chapter_id: str) -> ChapterThen:
    """那一份里这一章的正文和节拍。只读打开（文件不在就是不在，绝不建出一个空库）；旧表结构的拷进内存迁一遍再读（同 `load_snapshot_state`）。"""
    if not snapshot.is_file():
        raise NotFoundError("history snapshot is missing")
    source: sqlite3.Connection | None = None
    memory: sqlite3.Connection | None = None
    try:
        source = sqlite3.connect(snapshot.as_uri() + "?mode=ro", uri=True)
        reader = source
        version = source.execute("SELECT schema_version FROM work WHERE id = 1").fetchone()
        if version is None:
            raise NotFoundError("history snapshot is unreadable")
        if int(version[0]) < CURRENT_SCHEMA_VERSION:
            memory = sqlite3.connect(":memory:")
            source.backup(memory)
            migrate_connection(memory)
            reader = memory
        row = reader.execute("SELECT text FROM chapter WHERE id = ?", (chapter_id,)).fetchone()
        if row is None:
            raise NotFoundError("this chapter is not in that history version")
        beats = {
            str(beat[0]): BeatThen(
                (int(beat[1]), int(beat[2])) if beat[1] is not None and beat[2] is not None else None,
                bool(beat[3]),
            )
            for beat in reader.execute(
                "SELECT id, range_start, range_end, tail_following FROM beat WHERE chapter_id = ?", (chapter_id,)
            )
        }
        return ChapterThen(str(row[0]), beats)
    except (sqlite3.DatabaseError, OSError, ValueError, TypeError) as exc:
        raise NotFoundError("history snapshot is unreadable") from exc
    finally:
        if memory is not None:
            memory.close()
        if source is not None:
            source.close()


def take_back_chapter(package: str | Path, chapter_id: str, version_id: str) -> dict[str, Any]:
    """把这一章的正文和节拍换回 `version_id` 那一份的样子。回：作品修订号、「还原前」那一份的 id、这一次变成没落位的节拍。"""
    if not any(version["id"] == version_id for version in list_versions(package)):
        raise NotFoundError(f"history version does not exist: {version_id}")
    then = _snapshot_chapter(package_db_path(package).parent / HISTORY_DIRNAME / f"{version_id}.sqlite3", chapter_id)
    with open_package(package) as conn:
        _chapter(conn, chapter_id)
    before = before_restore(package)
    with open_package(package) as conn:
        conn.execute("BEGIN IMMEDIATE")
        try:
            current_text = str(_chapter(conn, chapter_id)["text"])
            current = [
                BeatNow(
                    str(row[0]),
                    (int(row[1]), int(row[2])) if row[1] is not None and row[2] is not None else None,
                    bool(row[3]),
                )
                for row in conn.execute(
                    "SELECT id, range_start, range_end, tail_following FROM beat WHERE chapter_id = ? ORDER BY position",
                    (chapter_id,),
                )
            ]
            placed = take_back_beats(current_text, then.text, current, then.beats)
            conn.execute("UPDATE chapter SET text = ?, version = version + 1 WHERE id = ?", (then.text, chapter_id))
            conn.executemany(
                "UPDATE beat SET range_start = ?, range_end = ?, tail_following = ? WHERE id = ?",
                [
                    (None if span is None else span[0], None if span is None else span[1], int(tail), beat_id)
                    for beat_id, (span, tail) in placed.items()
                ],
            )
            length = utf16_len(then.text)
            for beat_id, (span, _) in placed.items():
                value = None if span is None else {"start": span[0], "end": span[1]}
                _validate_range(value, length)
                _validate_no_overlap(conn, chapter_id, beat_id, value)
            revision = _bump_revision(conn)
            conn.commit()
        except Exception:
            conn.rollback()
            raise
    return {
        "revision": revision,
        "beforeRestoreId": before["id"],
        "unplacedBeatIds": [beat.id for beat in current if beat.range is not None and placed[beat.id][0] is None],
    }


__all__ = ["BeatNow", "BeatThen", "take_back_beats", "take_back_chapter"]
