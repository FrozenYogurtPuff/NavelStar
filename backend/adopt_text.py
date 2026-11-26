"""采纳搬到后端第 4 批：正文替换 / 插入两类（`text.replace` / `text.insert`，单子 order-adopt-b4；作者 11-26 定 MCP 第十三节第 8 条「第一步做完
紧接着做」；设计 `docs/ai-decide/design-adopt-on-backend.md` 第八节）。判、写、记、撤四样都在这里，`adopt_judge` / `adopt` / `adopt_record` /
`adopt_undo` 的登记表各接一行。

**判定照前端一支不差**（`frontend/src/changeList.ts`：`assessText` 包着 `assessTextReplace` / `assessTextInsert`，段号那一路 `assessParagraphSpan`
→ `landParagraphs` / `landByTexts` / `relocateParagraphs` / `deletedSpan` / `paragraphReplacement`），两份靠 `contracts/adopt-cases.json` 对拍。
两个 kind、五种写法：

- 替换：抄原文当锚点（老写法）/ 替换第 N–M 段 / 删除第 N–M 段（后两种带 `head`、`paragraph_texts`）；
- 插入：插在第 N 段后（`after_paragraph`，0 = 全章最前）/ 没段号的老写法追加到章末。

**下标一律按 UTF-16**（前端的字符串下标；节拍范围、改动位置、记录里前后各 8 个字都是）：判定在每个字符串的「UTF-16 视图」上做（一个码元一个
Python 字符，`_u16`），找、切、量长度和前端一一对上，交出去之前再换回来（`_plain`）。前端 JS 特有的一处照抄：`lastIndexOf("\\n", -1)` 照样看
第 0 位（`_paragraph_around`）。前端 `shiftBeatRangesAtEdits` 另交回的「没吸之前」那一份（`claims`，给作者下一笔打字接着用）采纳用不着，不搬。

**写**：正文和这一章整组节拍范围一个事务（`manuscript.save_chapter_text` 带 `beat_ranges`），带底稿（判定读的那一份正文，BASECHECK，同第 3 批
`adopt_cells`）。节拍范围照前端 `manuscript.ts` 的 `shiftBeatRangesAtEdits` + `alignBeatRangesToParagraphs` 算（CONTROL 11-26 定 B；合同里那一份
由前端那个函数现算冻进去，`chapterWrites` 那一段）。~~`book_replace.shift_beat_ranges`~~ 不复用：那是「全部替换」那一条规矩（起点上的纯插入挪到
插入之后），采纳要的是起点上的纯插入归这个节拍。

**记录**：同前端 `applicationOf` 的 `chapter` 那一支——改前 / 改后整章掐掉公共前后缀、前后各留 8 个 UTF-16 字。只多一条：**不把一个代理对切成
两半**（表情之类）。前端会切（两个表情共用高位那一半时），记录里就有落单的半个字，存进协作库那一下编不成 UTF-8；这里往回让一个码元，记录照样
撤得回（撤回找的是整串）。合同里正常的表情用例两边一致，切对子那一种只有后端这一份测试。

**撤回**：同前端 `assessUndo` 的 `chapter` 那一支（D42）：现在这一章里找「前文 + 改后 + 后文」整串（找法重叠着找，同 `positionsOf`），恰好一处
才撤得回。
"""
from __future__ import annotations

import hashlib
import re
from collections.abc import Mapping, Sequence
from dataclasses import dataclass
from typing import Any, Literal

UNDO_CONTEXT = 8
"""记录里改动前后各留几个字（UTF-16），同前端 `changeList.ts` 的 `UNDO_CONTEXT`。"""

TEXT_KINDS = frozenset({"text.replace", "text.insert"})

_PARAGRAPH_BREAK = re.compile(r"\n(?:[\t ]*\n)*")

Verdict = dict[str, Any]
Range = tuple[int, int]


# ---------------------------------------------------------------------------
# UTF-16 视图
# ---------------------------------------------------------------------------

def _u16(text: str) -> str:
    """`text` 的 UTF-16 视图：一个码元一个字符（两个码元的字拆成两个代理字符），下标就是前端的下标。"""
    if all(ord(ch) <= 0xFFFF for ch in text):
        return text
    data = text.encode("utf-16-le")
    return "".join(chr(int.from_bytes(data[at:at + 2], "little")) for at in range(0, len(data), 2))


def _plain(units: str) -> str:
    """UTF-16 视图换回普通字符串：成对的代理合成一个字，落单的照留（同前端字符串）。"""
    if all(not 0xD800 <= ord(ch) <= 0xDFFF for ch in units):
        return units
    return units.encode("utf-16-le", "surrogatepass").decode("utf-16-le", "surrogatepass")


def _high(ch: str) -> bool:
    return 0xD800 <= ord(ch) <= 0xDBFF


def _low(ch: str) -> bool:
    return 0xDC00 <= ord(ch) <= 0xDFFF


def text_hash(text: str) -> str:
    """一章正文的指纹（`AdoptSeen.textHash`）：UTF-8 的 sha256，十六进制小写。同前端 `adoptRemote.ts` 的 `textHash`（`TextEncoder` + `crypto.subtle`）。"""
    return hashlib.sha256(text.encode("utf-8", "surrogatepass")).hexdigest()


# ---------------------------------------------------------------------------
# 读 item / work 的格子（同前端 `str` / `int` / `exists`）
# ---------------------------------------------------------------------------

def _map(value: Any) -> Mapping[str, Any]:
    return value if isinstance(value, Mapping) else {}


def _str(source: Mapping[str, Any], key: str) -> str | None:
    value = source.get(key)
    return value if isinstance(value, str) else None


def _int(source: Mapping[str, Any], key: str) -> int | None:
    """同前端 `typeof value === "number" && Number.isInteger(value)`：`True` 不算；`3.0` 算 3。"""
    value = source.get(key)
    if isinstance(value, bool):
        return None
    if isinstance(value, int):
        return value
    if isinstance(value, float) and value.is_integer():
        return int(value)
    return None


def _exists(base: Mapping[str, Any]) -> bool:
    return base.get("exists") is True


def chapter_text(work: Mapping[str, Any], chapter_id: str) -> str | None:
    """`work`（`GET /work` 的形状）里这一章的正文；没有这一章是 `None`（同前端 `work.chapters[id]`）。"""
    chapters = work.get("chapters")
    for chapter in chapters if isinstance(chapters, list) else []:
        if isinstance(chapter, Mapping) and chapter.get("id") == chapter_id:
            text = chapter.get("text")
            return text if isinstance(text, str) else ""
    return None


def _chapter_beats(work: Mapping[str, Any], chapter_id: str) -> list[Mapping[str, Any]]:
    chapters = work.get("chapters")
    for chapter in chapters if isinstance(chapters, list) else []:
        if isinstance(chapter, Mapping) and chapter.get("id") == chapter_id:
            beats = chapter.get("beats")
            return [beat for beat in beats if isinstance(beat, Mapping)] if isinstance(beats, list) else []
    return []


# ---------------------------------------------------------------------------
# 段落、锚点（UTF-16 视图上）
# ---------------------------------------------------------------------------

def paragraph_ranges(units: str) -> list[Range]:
    """每一段 `[起, 止)`：一个换行一段，空行（含只有空格、制表符的行）算进分隔。同前端 `manuscriptParagraphRanges`。"""
    ranges: list[Range] = []
    start = 0
    for match in _PARAGRAPH_BREAK.finditer(units):
        if match.start() > start:
            ranges.append((start, match.start()))
        start = match.end()
    if start < len(units):
        ranges.append((start, len(units)))
    return ranges


def count_occurrences(haystack: str, needle: str) -> list[int]:
    """锚点每一处命中的起点，**不重叠**（同前端 `countOccurrences`：下一次从这一处的末尾接着找）。空锚点一处都不算。"""
    found: list[int] = []
    if needle == "":
        return found
    start = haystack.find(needle)
    while start != -1:
        found.append(start)
        start = haystack.find(needle, start + len(needle))
    return found


def positions_of(haystack: str, needle: str) -> list[int]:
    """撤回找整串用的：**重叠着找**（同前端 `positionsOf`：下一次从这一处的下一个字接着找）。"""
    found: list[int] = []
    if needle == "":
        return found
    start = haystack.find(needle)
    while start != -1:
        found.append(start)
        start = haystack.find(needle, start + 1)
    return found


def _paragraph_around(text: str, start: int, end: int) -> str:
    """`[start, end)` 覆盖到的那一段（几段），同前端 `paragraphAround`。`lastIndexOf("\\n", -1)` 在 JS 里照样看第 0 位，这里照抄。"""
    if start - 1 < 0:
        begin = 1 if text[:1] == "\n" else 0
    else:
        begin = text.rfind("\n", 0, start) + 1
    stop = text.find("\n", end)
    return text[begin:len(text) if stop == -1 else stop]


# ---------------------------------------------------------------------------
# 段号那一路
# ---------------------------------------------------------------------------

Form = Literal["after", "replace", "delete"]


@dataclass(frozen=True)
class Span:
    """同前端 `ParagraphSpan`：`after` 用 `low`（第几段后，0 = 全章最前）；`replace` / `delete` 是第 `low`–`high` 段（1 起，两头都含）。"""

    form: Form
    low: int
    high: int


def paragraph_targets(target: Mapping[str, Any]) -> list[Span]:
    """target 上出现过的每一种段号写法（插入 / 替换 / 删除的固定顺序），同前端 `paragraphTargets`。"""
    found: list[Span] = []
    after = _int(target, "after_paragraph")
    if after is not None:
        found.append(Span("after", after, after))
    for form, low_key, high_key in (("replace", "replace_from", "replace_to"), ("delete", "delete_from", "delete_to")):
        low, high = _int(target, low_key), _int(target, high_key)
        if low is not None and high is not None:
            found.append(Span(form, low, high))  # type: ignore[arg-type]
    return found


def paragraph_target(target: Mapping[str, Any]) -> Span | None:
    """只有一种才走段号那一路；两种以上是坏参数，不替它猜（同前端 `paragraphTarget`）。"""
    found = paragraph_targets(target)
    return found[0] if len(found) == 1 else None


def paragraph_texts(target: Mapping[str, Any], span: Span) -> list[str] | None:
    """「替换 / 删除第 N–M 段」记着的那几段原文（`paragraph_texts`），形状不对就当没有（同前端 `paragraphTexts`）。"""
    if span.form == "after":
        return None
    value = target.get("paragraph_texts")
    if not isinstance(value, list) or len(value) != span.high - span.low + 1:
        return None
    return list(value) if all(isinstance(one, str) for one in value) else None


def paragraph_replacement(span: Span, proposed: str) -> str:
    """顶上去的那串字（同前端 `paragraphReplacement`）：删除是空串；插在第 N 段后换行补在前面，插在全章最前补在后面。"""
    if span.form == "delete":
        return ""
    if span.form != "after":
        return proposed
    return f"{proposed}\n" if span.low == 0 else f"\n{proposed}"


def _head_fits(paragraph: str, head: str | None) -> bool:
    """那一段是不是以 `head` 开头（同前端 `headFits`：`head` 缺了、空着都算不上）。"""
    return head is not None and head != "" and paragraph.startswith(head)


def _deleted_span(current: str, ranges: Sequence[Range], first: int, last: int) -> Range:
    """删第 first–last 段（下标从 0）删掉的那一截：连着一处接缝一起删，同前端 `deletedSpan`（DELBLANK）。"""
    if last + 1 < len(ranges):
        return ranges[first][0], ranges[last + 1][0]
    if first - 1 >= 0:
        return ranges[first - 1][1], ranges[last][1]
    end = ranges[last][1]
    return ranges[first][0], end + 1 if current[end:end + 1] == "\n" else end


@dataclass(frozen=True)
class Landing:
    """同前端 `ParagraphLanding`：`found` 带 `[start, end)`；`drift` = 记着原文、现在对不上，照「覆盖应用」落（卡上那一句前端说，后端只要知道有没有）。"""

    at: Literal["found", "out-of-range", "head-mismatch"]
    start: int = 0
    end: int = 0
    drift: bool = False


def relocate_paragraphs(said: Sequence[str], texts: Sequence[str]) -> Range | None:
    """原来那几段现在在哪（从 1 数，两头都含），同前端 `relocateParagraphs` 的三档：整串唯一 / 首末段各唯一 / 只找回首段或末段。"""
    count = len(texts)
    whole = [at for at in range(len(said) - count + 1) if all(said[at + offset] == text for offset, text in enumerate(texts))]
    if len(whole) == 1:
        return whole[0] + 1, whole[0] + count
    if len(whole) > 1:
        return None

    def only(text: str) -> int | None:
        hits = [at for at, one in enumerate(said) if one == text]
        return hits[0] if len(hits) == 1 else None

    first = only(texts[0])
    last = only(texts[count - 1])
    if first is not None and last is not None:
        return (first + 1, last + 1) if last >= first else None
    if first is not None:
        return (first + 1, first + count) if first + count <= len(said) else None
    if last is not None:
        return (last - count + 2, last + 1) if last - count + 1 >= 0 else None
    return None


def _land_by_texts(current: str, ranges: Sequence[Range], span: Span, texts: Sequence[str]) -> Landing:
    """记着原文的那一路（同前端 `landByTexts`，作者 11-03 定 D-1）：逐段一字不差照原样落；对不上落在找回的那几段（找不回照段号），带 `drift`。"""
    said = [current[start:end] for start, end in ranges]
    in_range = span.low >= 1 and span.high <= len(said)

    def landing(low: int, high: int, drift: bool) -> Landing:
        start, end = _deleted_span(current, ranges, low - 1, high - 1) if span.form == "delete" else (ranges[low - 1][0], ranges[high - 1][1])
        return Landing("found", start, end, drift)

    if in_range and all(said[span.low - 1 + offset] == text for offset, text in enumerate(texts)):
        return landing(span.low, span.high, False)
    moved = relocate_paragraphs(said, texts)
    at = moved if moved is not None else ((span.low, span.high) if in_range else None)
    if at is None:
        return Landing("out-of-range")
    return landing(at[0], at[1], True)


def land_paragraphs(current: str, span: Span, head: str | None, texts: Sequence[str] | None) -> Landing:
    """按段号切出 `[start, end)` 并当场核校验头（同前端 `landParagraphs`）：越界不截断，`head` 对不上不照样落。"""
    ranges = paragraph_ranges(current)
    if span.form != "after" and texts is not None:
        if span.low > span.high:
            return Landing("out-of-range")
        return _land_by_texts(current, ranges, span, texts)

    def at(one_based: int) -> Range | None:
        return ranges[one_based - 1] if 1 <= one_based <= len(ranges) else None

    if span.form == "after":
        if span.low == 0:
            return Landing("found", 0, 0)
        row = at(span.low)
        if row is None:
            return Landing("out-of-range")
        if not _head_fits(current[row[0]:row[1]], head):
            return Landing("head-mismatch")
        return Landing("found", row[1], row[1])
    if span.low > span.high:
        return Landing("out-of-range")
    first, last = at(span.low), at(span.high)
    if first is None or last is None:
        return Landing("out-of-range")
    if not _head_fits(current[first[0]:first[1]], head):
        return Landing("head-mismatch")
    if span.form == "delete":
        start, end = _deleted_span(current, ranges, span.low - 1, span.high - 1)
        return Landing("found", start, end)
    return Landing("found", first[0], last[1])


# ---------------------------------------------------------------------------
# 判定（同前端 `assessText` / `assessTextReplace` / `assessTextInsert` / `assessParagraphSpan`）
# ---------------------------------------------------------------------------

def _verdict(outcome: str, apply: dict[str, Any] | None = None) -> Verdict:
    return {"outcome": outcome, "apply": apply if outcome in {"ready", "drifted"} else None}


def _chapter_apply(chapter_id: str, units: str, start: int, end: int, inserted: str) -> dict[str, Any]:
    """`{"to": "chapter", chapterId, text: 换完的整章, edits: [{start, end, text}]}`（UTF-16 视图里算好的，换回普通字符串）。"""
    replaced = units[:start] + inserted + units[end:]
    return {"to": "chapter", "chapterId": chapter_id, "text": _plain(replaced), "edits": [{"start": start, "end": end, "text": _plain(inserted)}]}


def _parts(item: Mapping[str, Any]) -> tuple[Mapping[str, Any], Mapping[str, Any], Mapping[str, Any]]:
    return _map(item.get("target")), _map(item.get("payload")), _map(item.get("base"))


def _paragraph_span(chapter_id: str, span: Span, target: Mapping[str, Any], proposed: str, current: str) -> Verdict:
    units = _u16(current)
    head = _str(target, "head")
    texts = paragraph_texts(target, span)
    landed = land_paragraphs(units, span, None if head is None else _u16(head), None if texts is None else [_u16(one) for one in texts])
    if landed.at != "found":
        return _verdict("drifted", None)
    apply = _chapter_apply(chapter_id, units, landed.start, landed.end, paragraph_replacement(span, _u16(proposed)))
    return _verdict("drifted" if landed.drift else "ready", apply)


def _by_paragraphs(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict | None:
    """有段号走段号那一路（同前端 `assessText` 包的那一层）；没有回 `None`，照老路。"""
    target, payload, base = _parts(item)
    span = paragraph_target(target)
    if span is None:
        return None
    chapter_id, proposed = _str(target, "chapter_id"), _str(payload, "text")
    if chapter_id is None or proposed is None:
        return _verdict("unrecognised")
    current = chapter_text(work, chapter_id)
    if not _exists(base) or current is None:
        return _verdict("missing")
    return _paragraph_span(chapter_id, span, target, proposed, current)


def judge_text_replace(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """前端 `assessText(assessTextReplace)`：锚点在现在这一章里 0 处 `missing`、≥2 处 `ambiguous`；1 处时锚点所在那一段和提议那一刻
    （`base.text`）一字不差 `ready`，不然 `drifted`（带 apply，「覆盖应用」）。"""
    by_paragraphs = _by_paragraphs(item, work)
    if by_paragraphs is not None:
        return by_paragraphs
    target, payload, base = _parts(item)
    chapter_id, anchor, proposed = _str(target, "chapter_id"), _str(target, "anchor"), _str(payload, "text")
    if chapter_id is None or anchor is None or anchor == "" or proposed is None:
        return _verdict("unrecognised")
    current = chapter_text(work, chapter_id)
    if not _exists(base) or current is None:
        return _verdict("missing")
    units, needle, inserted = _u16(current), _u16(anchor), _u16(proposed)
    hits = count_occurrences(units, needle)
    if not hits:
        return _verdict("missing")
    if len(hits) > 1:
        return _verdict("ambiguous")
    hit = hits[0]
    end = hit + len(needle)
    now_paragraph = _paragraph_around(units, hit, end)
    was = _str(base, "text")
    was_units = None if was is None else _u16(was)
    was_hits = [] if was_units is None else count_occurrences(was_units, needle)
    was_paragraph = (_paragraph_around(was_units, was_hits[0], was_hits[0] + len(needle))
                     if was_units is not None and len(was_hits) == 1 else None)
    apply = _chapter_apply(chapter_id, units, hit, end, inserted)
    return _verdict("ready" if was_paragraph == now_paragraph else "drifted", apply)


def judge_text_insert(item: Mapping[str, Any], work: Mapping[str, Any]) -> Verdict:
    """前端 `assessText(assessTextInsert)`：没段号的老写法追加到章末；整章和提议那一刻（`base.text`）一字不差 `ready`，不然 `drifted`（带 apply）。"""
    by_paragraphs = _by_paragraphs(item, work)
    if by_paragraphs is not None:
        return by_paragraphs
    target, payload, base = _parts(item)
    chapter_id, proposed = _str(target, "chapter_id"), _str(payload, "text")
    if chapter_id is None or proposed is None:
        return _verdict("unrecognised")
    current = chapter_text(work, chapter_id)
    if not _exists(base) or current is None:
        return _verdict("missing")
    units = _u16(current)
    apply = _chapter_apply(chapter_id, units, len(units), len(units), _u16(proposed))
    return _verdict("ready" if _str(base, "text") == current else "drifted", apply)


OUTCOMES: dict[str, frozenset[str]] = {
    "text.replace": frozenset({"unrecognised", "missing", "ambiguous", "ready", "drifted"}),
    "text.insert": frozenset({"unrecognised", "missing", "ready", "drifted"}),
}
"""两个判定函数写得出的结局（`adopt_judge.OUTCOMES` 接这一份，合同覆盖测试照它核）。"""


def at_occurrence(item: Mapping[str, Any], work: Mapping[str, Any], occurrence: int) -> dict[str, Any] | None:
    """`ambiguous` 那一条作者指的第几处（从 0 数）换成那一处的写法，同前端 `applyAtOccurrence`；不是锚点那一路、那一处不在了回 `None`。"""
    if item.get("kind") != "text.replace":
        return None
    target, payload, _ = _parts(item)
    if paragraph_target(target) is not None:
        return None
    chapter_id, anchor, proposed = _str(target, "chapter_id"), _str(target, "anchor"), _str(payload, "text")
    if chapter_id is None or anchor is None or anchor == "" or proposed is None:
        return None
    current = chapter_text(work, chapter_id)
    if current is None:
        return None
    units, needle = _u16(current), _u16(anchor)
    hits = count_occurrences(units, needle)
    if not 0 <= occurrence < len(hits):
        return None
    return _chapter_apply(chapter_id, units, hits[occurrence], hits[occurrence] + len(needle), _u16(proposed))


# ---------------------------------------------------------------------------
# 节拍范围（同前端 `manuscript.ts` 的 `shiftBeatRangesAtEdits` + `alignBeatRangesToParagraphs`）
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class Edit:
    start: int
    end: int
    text: str
    """UTF-16 视图里那一截。"""


def _edits(apply: Mapping[str, Any]) -> list[Edit]:
    edits = apply.get("edits")
    return [Edit(int(one["start"]), int(one["end"]), _u16(str(one["text"]))) for one in edits if isinstance(one, Mapping)] if isinstance(edits, list) else []


def _nearest_index(values: Sequence[int], target: int) -> int:
    best, distance = 0, None
    for index, value in enumerate(values):
        gap = abs(value - target)
        if distance is None or gap < distance:
            best, distance = index, gap
    return best


def align_beat_ranges_to_paragraphs(units: str, beats: Sequence[tuple[str, int, int]]) -> dict[str, Range | None]:
    """吸到整段，按节拍先后、后一个不抢前一个已经占了的段（同前端 `alignBeatRangesToParagraphs`）。"""
    ranges = paragraph_ranges(units)
    if not ranges:
        return {beat_id: None for beat_id, _, _ in beats}
    starts = [start for start, _ in ranges]
    ends = [end for _, end in ranges]
    previous_end = 0
    out: dict[str, Range | None] = {}
    for beat_id, start, end in beats:
        first_available = next((index for index, (begin, _) in enumerate(ranges) if begin >= previous_end), -1)
        if first_available == -1:
            out[beat_id] = None
            continue
        start_index = max(first_available, _nearest_index(starts, start))
        if start_index >= len(ranges):
            out[beat_id] = None
            continue
        end_index = max(start_index, _nearest_index(ends, end))
        span = (ranges[start_index][0], ranges[min(end_index, len(ranges) - 1)][1])
        previous_end = span[1]
        out[beat_id] = span if span[1] > span[0] else None
    return out


def shift_beat_ranges_at_edits(units: str, edits: Sequence[Edit], beats: Sequence[tuple[str, int, int]],
                               current: Mapping[str, Range | None]) -> dict[str, Range | None]:
    """改动位置确知时挪节拍范围（同前端 `shiftBeatRangesAtEdits`，不带 `held`）：端点前面结束的改动算长度差；端点跨在改动中间整处算进来；
    **起点上的纯插入不算在它前面**（插在第 N 段后、正好落在下一个节拍起点上的那一段归这个节拍）；最后吸到整段。没有范围的照旧没有。"""
    def shifted(offset: int, side: Literal["start", "end"]) -> int:
        shift = 0
        for edit in edits:
            insertion = edit.start == edit.end
            before = edit.end < offset or (edit.end == offset and not (insertion and side == "start"))
            if before:
                shift += len(edit.text) - (edit.end - edit.start)
                continue
            if edit.start >= offset:
                break
            return edit.start + shift if side == "start" else edit.start + shift + len(edit.text)
        return offset + shift

    moved: list[tuple[str, int, int]] = []
    for beat_id, start, end in beats:
        if beat_id in current and current[beat_id] is None:
            continue
        span = current.get(beat_id) or (start, end)
        moved.append((beat_id, shifted(span[0], "start"), shifted(span[1], "end")))
    aligned = align_beat_ranges_to_paragraphs(units, moved)
    return {beat_id: None if current.get(beat_id) is None else aligned.get(beat_id) for beat_id, _, _ in beats}


def ranges_after(work: Mapping[str, Any], apply: Mapping[str, Any]) -> list[dict[str, Any]] | None:
    """照 `apply`（`to: "chapter"`）写完以后这一章整组节拍范围（`save_chapter_text` 的 `beat_ranges` 形状：`[{beatId, range}]`，按节拍先后）。
    这一章没有节拍回 `None`（同前端：只存正文）。节拍取 `work`（判定读的那一份），同前端拿屏幕上那一组算。"""
    beats = _chapter_beats(work, str(apply["chapterId"]))
    if not beats:
        return None
    rows: list[tuple[str, int, int]] = []
    current: dict[str, Range | None] = {}
    for beat in beats:
        beat_id = str(beat.get("id"))
        found = beat.get("range")
        span = (int(found["start"]), int(found["end"])) if isinstance(found, Mapping) else None
        current[beat_id] = span
        # 同前端 `beatOffsets`：没有范围的拿 0, 0 占位（它不会被挪，`current` 里是 `None`）。
        rows.append((beat_id, span[0] if span else 0, span[1] if span else 0))
    after = shift_beat_ranges_at_edits(_u16(str(apply["text"])), _edits(apply), rows, current)
    return [{"beatId": beat_id, "range": None if after[beat_id] is None else {"start": after[beat_id][0], "end": after[beat_id][1]}}  # type: ignore[index]
            for beat_id, _, _ in rows]


def write(package: str, apply: Mapping[str, Any], work: Mapping[str, Any]) -> dict[str, Any]:
    """采纳 / 撤回写一章正文（`to: "chapter"`）：正文和整组节拍范围一个事务，带底稿（`work` 里这一章那一份，判定读的就是它）。作者的保存在判定和写之间
    落了库（底稿对不上），或者这一章的节拍在这中间多了 / 少了（范围对不上那一组），都 `BaseChanged`、一个字不写。"""
    from .base_check import BaseChanged
    from .manuscript import BeatRangesRejected, save_chapter_text

    chapter_id = str(apply["chapterId"])
    was = chapter_text(work, chapter_id)
    if was is None:
        raise KeyError(chapter_id)
    try:
        save_chapter_text(package, chapter_id, str(apply["text"]), ranges_after(work, apply), {"text": was})
    except BeatRangesRejected as exc:
        raise BaseChanged(["beatRanges"], {}) from exc
    return {"createdId": None, "tombstoneId": None}


# ---------------------------------------------------------------------------
# 记录、撤回（同前端 `applicationOf` / `assessUndo` 的 `chapter` 那一支）
# ---------------------------------------------------------------------------

def record(apply: Mapping[str, Any], before: Mapping[str, Any]) -> dict[str, Any] | None:
    """`{kind: "chapter", chapterId, before, after, contextBefore, contextAfter}`：改前 / 改后整章掐掉公共前后缀，前后各留 8 个 UTF-16 字。
    不把代理对切成两半（见抬头）。这一章在按下采纳时就不在了：`None`（记不下来）。"""
    chapter_id = str(apply["chapterId"])
    was_text = chapter_text(before, chapter_id)
    if was_text is None:
        return None
    was, now = _u16(was_text), _u16(str(apply["text"]))
    head = 0
    while head < len(was) and head < len(now) and was[head] == now[head]:
        head += 1
    if head > 0 and _high(now[head - 1]):
        head -= 1
    tail = 0
    while tail < len(was) - head and tail < len(now) - head and was[len(was) - 1 - tail] == now[len(now) - 1 - tail]:
        tail += 1
    if tail > 0 and _low(now[len(now) - tail]):
        tail -= 1
    begin = max(0, head - UNDO_CONTEXT)
    if begin > 0 and _low(now[begin]):
        begin += 1
    stop = min(len(now), len(now) - tail + UNDO_CONTEXT)
    if stop < len(now) and _high(now[stop - 1]):
        stop -= 1
    return {
        "kind": "chapter",
        "chapterId": chapter_id,
        "before": _plain(was[head:len(was) - tail]),
        "after": _plain(now[head:len(now) - tail]),
        "contextBefore": _plain(now[begin:head]),
        "contextAfter": _plain(now[len(now) - tail:stop]),
    }


def assess_undo(application: Mapping[str, Any], work: Mapping[str, Any]) -> dict[str, Any] | None:
    """撤回这一条（`chapter` 记录）要写的那一份；撤不回 `None`。现在这一章里找「前文 + 改后 + 后文」整串，恰好一处才撤（同前端 D42）。"""
    chapter_id = application.get("chapterId")
    before, after = application.get("before"), application.get("after")
    context_before, context_after = application.get("contextBefore"), application.get("contextAfter")
    if not isinstance(chapter_id, str) or not all(isinstance(one, str) for one in (before, after, context_before, context_after)):
        return None
    current = chapter_text(work, chapter_id)
    if current is None:
        return None
    units = _u16(current)
    needle = _u16(str(context_before) + str(after) + str(context_after))
    restored = _u16(str(before))
    if needle == "":
        if units != "":
            return None
        return {"to": "chapter", "chapterId": chapter_id, "text": str(before), "edits": [{"start": 0, "end": 0, "text": str(before)}]}
    found = positions_of(units, needle)
    if len(found) != 1:
        return None
    start = found[0] + len(_u16(str(context_before)))
    end = start + len(_u16(str(after)))
    return _chapter_apply(chapter_id, units, start, end, restored)
