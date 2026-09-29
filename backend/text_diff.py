"""逐字对照：历史版本「这一章从那一份到这一份改了什么」的删红加绿，和它加了多少字、删了多少字。

两条规矩，都从作者看得见的那一面倒推：

- **加了多少、删了多少只从对照里数**（`diff_counts`）。列表上那一行「+120 / −5 字」和点开之后标绿标红的那几段字是同一件事的
  两种说法，各算一份迟早对不上。数法和界面「N 字」是同一把尺：`manuscript_character_count`（去掉 JS 的 `\\s` 之后的码位数）。
- **长章不许整章标删、整章标加。** 前端 `diffChars` 是整段 LCS，两边乘积过 4000² 就整段放弃——一章两万字改一个字，它给的是
  「整章删了、整章加了」。这里先去掉公共头尾（改一个字的那种到这一步就只剩那一个字），中间带换行的按段对齐（一段一行，先找出哪几段
  一个字没动），只在对不上的那几段里逐字比（Myers，改动最少）。逐字比有步数上限（`_BLOCK_BUDGET`），另有两个下界先估一下（单字、
  二字组），注定比不完的那一块不白走；超了的那一块才整块标删、整块标加——那是一段改得面目全非的字，逐字对出来也没人读得下去。

`DiffPart` 和前端 `diff.ts` 的 `DiffPart` 同形（`{text, kind: same|added|removed}`），前端拿去直接画。

节拍的范围存的是 UTF-16 偏移（`manuscript_structure.utf16_len`）：`offset_interval` 把「那一份」里的一个偏移沿着这份对照映到
「这一份」里，给的是一个区间——插入正好落在这个偏移上时，前端把端点放在插入的前面还是后面都说得通（`remapBeatRangesAfterTextChange`
起点靠前、终点靠后），这里两种都认。
"""
from __future__ import annotations

import re
from array import array
from collections import Counter
from collections.abc import Sequence
from difflib import SequenceMatcher
from itertools import pairwise
from typing import Literal, TypedDict

from .text_metrics import manuscript_character_count

DiffKind = Literal["same", "added", "removed"]


class DiffPart(TypedDict):
    text: str
    kind: DiffKind


# 一块逐字比最多走多少步（Myers 里每一条对角线算一步，d 条编辑约 d²/2 步）：约等于这一块的编辑距离不超过 1700 字。
_BLOCK_BUDGET = 1_500_000
# 中间对不上的那一截两边合起来超过这么多个字、而且带换行，才先按段对齐；再短的直接逐字比。
_LINE_MODE_MIN = 256


def diff_text(before: str, after: str) -> list[DiffPart]:
    """`before` → `after` 的逐字对照。相邻同类的并成一段；两边一样时只有一段 `same`（都空时一段都没有）。"""
    if before == after:
        return [{"text": before, "kind": "same"}] if before else []
    prefix = _common_prefix(before, after)
    suffix = _common_suffix(before, after, prefix)
    parts: list[DiffPart] = []
    if prefix:
        parts.append({"text": before[:prefix], "kind": "same"})
    parts.extend(_diff_region(before[prefix : len(before) - suffix], after[prefix : len(after) - suffix]))
    if suffix:
        parts.append({"text": before[len(before) - suffix :], "kind": "same"})
    return _merged(parts)


def diff_counts(parts: Sequence[DiffPart]) -> tuple[int, int]:
    """(加了多少字, 删了多少字)：**只从对照里数**，和界面「N 字」同一把尺。"""
    plus = sum(manuscript_character_count(part["text"]) for part in parts if part["kind"] == "added")
    minus = sum(manuscript_character_count(part["text"]) for part in parts if part["kind"] == "removed")
    return plus, minus


def utf16_width(text: str) -> int:
    return len(text.encode("utf-16-le")) // 2


def offset_interval(parts: Sequence[DiffPart], offset: int) -> tuple[int, int]:
    """「那一份」里 UTF-16 偏移 `offset` 在「这一份」里能落在哪儿：闭区间 `(lo, hi)`。

    - 落在没动的那几段里：原样平移，区间只有一个点；
    - 正好落在一处插入上：插入前、插入后都算（前端起点靠前、终点靠后）；
    - 落在删掉的字中间：塌到删的那一处；紧跟着一段加的（替换）就是加的那一段的两头之间。
    """
    lo: int | None = None
    hi: int | None = None
    before_at = 0
    after_at = 0
    for index, part in enumerate(parts):
        width = utf16_width(part["text"])
        if part["kind"] == "same":
            if before_at <= offset <= before_at + width:
                point = after_at + (offset - before_at)
                lo = point if lo is None else min(lo, point)
                hi = point if hi is None else max(hi, point)
            before_at += width
            after_at += width
        elif part["kind"] == "removed":
            if before_at <= offset <= before_at + width:
                following = parts[index + 1] if index + 1 < len(parts) else None
                reach = utf16_width(following["text"]) if following is not None and following["kind"] == "added" else 0
                lo = after_at if lo is None else min(lo, after_at)
                hi = after_at + reach if hi is None else max(hi, after_at + reach)
            before_at += width
        else:
            if offset == before_at:
                lo = after_at if lo is None else min(lo, after_at)
                hi = after_at + width if hi is None else max(hi, after_at + width)
            after_at += width
    if lo is None or hi is None:
        # 偏移超出了「那一份」的长度（存下的范围比正文还长）：钉在「这一份」的末尾。
        return after_at, after_at
    return lo, hi


_PARAGRAPH_SEPARATOR = re.compile(r"\n(?:[\t ]*\n)*")


def paragraph_bounds(text: str) -> tuple[list[int], list[int]]:
    """每一段的起点、终点（UTF-16）。切法同前端 `manuscriptParagraphRanges`：一个换行就是新的一段。"""
    starts: list[int] = []
    ends: list[int] = []
    start = 0
    for match in _PARAGRAPH_SEPARATOR.finditer(text):
        if match.start() > start:
            starts.append(start)
            ends.append(match.start())
        start = match.end()
    if start < len(text):
        starts.append(start)
        ends.append(len(text))
    if text and ord(max(text)) > 0xFFFF:
        # 有两个码元的字（表情、生僻字）时，码位下标换成 UTF-16 偏移（下标是递增的，一路累加过去）。
        return _to_utf16(text, starts), _to_utf16(text, ends)
    return starts, ends


def _to_utf16(text: str, indexes: list[int]) -> list[int]:
    converted: list[int] = []
    at = 0
    width = 0
    for index in indexes:
        width += utf16_width(text[at:index])
        at = index
        converted.append(width)
    return converted


# ---------------------------------------------------------------------------
# 中间那一截
# ---------------------------------------------------------------------------


def _merged(parts: list[DiffPart]) -> list[DiffPart]:
    merged: list[DiffPart] = []
    for part in parts:
        if not part["text"]:
            continue
        if merged and merged[-1]["kind"] == part["kind"]:
            merged[-1] = {"text": merged[-1]["text"] + part["text"], "kind": part["kind"]}
        else:
            merged.append(part)
    return merged


def _common_prefix(a: str, b: str) -> int:
    """a、b 开头有多少个字一样。二分着比切片——比较在 C 里，两万字的章也只比十几次。"""
    lo, hi = 0, min(len(a), len(b))
    while lo < hi:
        mid = (lo + hi + 1) // 2
        if a[lo:mid] == b[lo:mid]:
            lo = mid
        else:
            hi = mid - 1
    return lo


def _common_suffix(a: str, b: str, prefix: int) -> int:
    """a、b 结尾有多少个字一样；不许吃进已经算作公共开头的那几个字。"""
    lo, hi = 0, min(len(a), len(b)) - prefix
    while lo < hi:
        mid = (lo + hi + 1) // 2
        if a[len(a) - mid : len(a) - lo] == b[len(b) - mid : len(b) - lo]:
            lo = mid
        else:
            hi = mid - 1
    return lo


def _diff_region(x: str, y: str) -> list[DiffPart]:
    """头尾都不一样的一截。"""
    if not x:
        return [{"text": y, "kind": "added"}]
    if not y:
        return [{"text": x, "kind": "removed"}]
    # 一边整个藏在另一边里（中间插了一段、删了一段）：不用逐字比。
    if len(x) < len(y):
        at = y.find(x)
        if at >= 0:
            return [
                {"text": y[:at], "kind": "added"},
                {"text": x, "kind": "same"},
                {"text": y[at + len(x) :], "kind": "added"},
            ]
    elif len(y) < len(x):
        at = x.find(y)
        if at >= 0:
            return [
                {"text": x[:at], "kind": "removed"},
                {"text": y, "kind": "same"},
                {"text": x[at + len(y) :], "kind": "removed"},
            ]
    if ("\n" in x or "\n" in y) and len(x) + len(y) > _LINE_MODE_MIN:
        return _diff_lines(x, y)
    return _diff_block(x, y)


def _lines(text: str) -> list[str]:
    """按换行切开，每一行带着它自己的那个换行（接回去一个字不差）。"""
    pieces = text.split("\n")
    lines = [piece + "\n" for piece in pieces[:-1]]
    if pieces[-1]:
        lines.append(pieces[-1])
    return lines


def _diff_lines(x: str, y: str) -> list[DiffPart]:
    """先按段对齐（一段一行，找出一个字没动的那几段），对不上的那几段再逐字比。

    段这一级用标准库的 `SequenceMatcher`：它不保证改动最少，但段落几乎全对不上时（整章重写）也差不多是线性的——自己写的
    Myers 在那种时候要走「段数²」步，一章一千段就是半秒。逐字那一级才要改动最少（Myers），标出来的字、数出来的字数都从那里来。
    """
    x_lines = _lines(x)
    y_lines = _lines(y)
    parts: list[DiffPart] = []
    for tag, i1, i2, j1, j2 in SequenceMatcher(None, x_lines, y_lines).get_opcodes():
        if tag == "equal":
            parts.append({"text": "".join(x_lines[i1:i2]), "kind": "same"})
        else:
            parts.extend(_diff_changed_lines(x_lines[i1:i2], y_lines[j1:j2]))
    return parts


def _same_paragraph(a: str, b: str) -> bool:
    """一眼看得出是同一段改过的：头尾一样的占了一半以上，或者相邻两字的组合一半以上对得上（Dice 系数 ≥ 0.5）。"""
    if a == b:
        return True
    prefix = _common_prefix(a, b)
    if 2 * (prefix + _common_suffix(a, b, prefix)) >= max(len(a), len(b)):
        return True
    shared = sum((Counter(pairwise(a)) & Counter(pairwise(b))).values())
    return 4 * shared >= (len(a) - 1) + (len(b) - 1)


def _diff_changed_lines(removed: list[str], added: list[str]) -> list[DiffPart]:
    """对不上的那几段。

    两边段数一样、一对一对都看得出是同一段改过的（每段改了一两处的那种）：一段对一段地比，每段各自剥头尾，很快；
    否则整块头尾剥一次、中间逐字比，比不完（超过步数上限）才整块标删标加。
    """
    x = "".join(removed)
    y = "".join(added)
    if not x or not y:
        return [{"text": x, "kind": "removed"}, {"text": y, "kind": "added"}]
    if len(removed) == len(added) > 1 and all(
        _same_paragraph(a, b) for a, b in zip(removed, added, strict=True)
    ):
        return [part for pair in zip(removed, added, strict=True) for part in diff_text(*pair)]
    prefix = _common_prefix(x, y)
    suffix = _common_suffix(x, y, prefix)
    middle_x = x[prefix : len(x) - suffix]
    middle_y = y[prefix : len(y) - suffix]
    middle = _chars(middle_x, middle_y)
    if middle is None:
        middle = [{"text": middle_x, "kind": "removed"}, {"text": middle_y, "kind": "added"}]
    return [{"text": x[:prefix], "kind": "same"}, *middle, {"text": x[len(x) - suffix :], "kind": "same"}]


def _diff_block(x: str, y: str) -> list[DiffPart]:
    parts = _chars(x, y)
    if parts is None:
        return [{"text": x, "kind": "removed"}, {"text": y, "kind": "added"}]
    return parts


def _chars(x: str, y: str) -> list[DiffPart] | None:
    """逐字比；走不完（超过步数上限）就交回 None，由调用方整块标删标加。"""
    if not x or not y:
        return [{"text": x, "kind": "removed"}, {"text": y, "kind": "added"}]
    runs = _myers(x, y, _BLOCK_BUDGET)
    if runs is None:
        return None
    parts: list[DiffPart] = []
    i = j = 0
    for kind, count in runs:
        if kind == "same":
            parts.append({"text": x[i : i + count], "kind": "same"})
            i += count
            j += count
        elif kind == "removed":
            parts.append({"text": x[i : i + count], "kind": "removed"})
            i += count
        else:
            parts.append({"text": y[j : j + count], "kind": "added"})
            j += count
    return parts


# ---------------------------------------------------------------------------
# Myers：最短编辑，带步数上限
# ---------------------------------------------------------------------------


def _lower_bound(a: Sequence[object], b: Sequence[object]) -> int:
    """编辑距离的一个下界，好让注定比不完的那一块不白走完步数上限（整章打乱重写的那种，白走一遍要半秒）。

    取两个下界里大的那个：
    - 两边各有多少个字对方没有（按个数）——每一步编辑只改一个字；
    - 两边相邻两个字的组合（二字组）差了多少个，除以 3——加一个字拆掉一个二字组、添两个，删一个字反过来，每一步最多动三个。
      重写过的一段字，单字大都还是那些字（的、了、他），二字组就对不上了。
    """
    left = Counter(a)
    right = Counter(b)
    single = sum((left - right).values()) + sum((right - left).values())
    left_pairs = Counter(pairwise(a))
    right_pairs = Counter(pairwise(b))
    pairs = sum((left_pairs - right_pairs).values()) + sum((right_pairs - left_pairs).values())
    return max(single, (pairs + 2) // 3)


def _run_length(a: Sequence[object], x: int, b: Sequence[object], y: int) -> int:
    """a[x:] 与 b[y:] 开头有多少个一样的。倍增着比切片，再在最后一跳里二分——一长段一样的只比几次。"""
    limit = min(len(a) - x, len(b) - y)
    if limit <= 0 or a[x] != b[y]:
        return 0
    good = 1
    step = 1
    while good < limit:
        probe = min(limit, good + step)
        if a[x + good : x + probe] == b[y + good : y + probe]:
            good = probe
            step *= 2
            continue
        lo, hi = good, probe - 1
        while lo < hi:
            mid = (lo + hi + 1) // 2
            if a[x + good : x + mid] == b[y + good : y + mid]:
                lo = mid
            else:
                hi = mid - 1
        return lo
    return good


def _myers(a: Sequence[object], b: Sequence[object], budget: int) -> list[tuple[DiffKind, int]] | None:
    """a → b 的最短编辑（一串 `(种类, 个数)`），超过 `budget` 步交回 None。"""
    n, m = len(a), len(b)
    if n == 0 or m == 0:
        edges: list[tuple[DiffKind, int]] = []
        if n:
            edges.append(("removed", n))
        if m:
            edges.append(("added", m))
        return edges
    bound = _lower_bound(a, b)
    if bound * bound // 2 > budget:
        return None
    offset = n + m + 1
    frontier = array("i", [0]) * (2 * offset + 1)
    trace: list[array[int]] = []
    steps = 0
    for d in range(n + m + 1):
        trace.append(frontier[offset - d : offset + d + 1])
        for k in range(-d, d + 1, 2):
            if k == -d or (k != d and frontier[offset + k - 1] < frontier[offset + k + 1]):
                x = frontier[offset + k + 1]
            else:
                x = frontier[offset + k - 1] + 1
            y = x - k
            if x < n and y < m:
                run = _run_length(a, x, b, y)
                x += run
                y += run
            frontier[offset + k] = x
            if x >= n and y >= m:
                return _backtrack(trace, n, m)
        steps += d + 1
        if steps > budget:
            return None
    return None  # pragma: no cover - d 走到 n + m 之前必然到头


def _backtrack(trace: list[array[int]], n: int, m: int) -> list[tuple[DiffKind, int]]:
    runs: list[tuple[DiffKind, int]] = []

    def push(kind: DiffKind, count: int) -> None:
        if count <= 0:
            return
        if runs and runs[-1][0] == kind:
            runs[-1] = (kind, runs[-1][1] + count)
        else:
            runs.append((kind, count))

    x, y = n, m
    for d in range(len(trace) - 1, -1, -1):
        row = trace[d]

        def at(k: int, row: array[int] = row, d: int = d) -> int:
            return row[k + d]

        k = x - y
        if d == 0:
            push("same", x)
            break
        if k == -d or (k != d and at(k - 1) < at(k + 1)):
            previous_k = k + 1
        else:
            previous_k = k - 1
        previous_x = at(previous_k)
        previous_y = previous_x - previous_k
        # 从 (previous_x, previous_y) 走一步（删一个或加一个），再沿对角线滑到 (x, y)。
        step_x = previous_x if previous_k == k + 1 else previous_x + 1
        push("same", x - step_x)
        push("added" if previous_k == k + 1 else "removed", 1)
        x, y = previous_x, previous_y
    runs.reverse()
    return runs
