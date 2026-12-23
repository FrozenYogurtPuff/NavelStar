"""Pure TXT manuscript splitting shared by preview and import."""
from __future__ import annotations

import hashlib
import re
from bisect import bisect_left
from collections import Counter, OrderedDict
from collections.abc import Callable, Mapping
from dataclasses import dataclass
from pathlib import Path
from secrets import token_bytes
from threading import Lock
from time import monotonic, time
from typing import Any

from .plan import _bump, _write_package
from .storage import normalize_chapter_title
from .text_metrics import INVISIBLE, is_blank_line, manuscript_character_count

_DECOR = "【】〖〗〔〕★☆◆◇■□●○※＊*=＝-－_~〓|｜"
_INVISIBLE = INVISIBLE
_PUNCT = set("。，、；！？…;!? ") - {" "}
_TITLE_PAIRS = {
    "（": "）",
    "(": ")",
    "【": "】",
    "[": "]",
    "「": "」",
    "『": "』",
    "《": "》",
    "〈": "〉",
    "“": "”",
    "‘": "’",
    '"': '"',
}
_TITLE_SINGLE_DECOR = " \t:：.．、·-—－_"
_UNITS_CHAPTER = "章回节话"
_UNITS_VOLUME = "卷部集篇"
# 长的写在前面：「番外篇」要整个认成关键字（T1：~~「番外篇 中秋」认成「番外」+「篇 中秋」~~）。
_SPECIAL = "楔子|序章|序幕|引子|尾声|终章|后记|番外篇|番外|外传|序言|前言|序"
_NUM = r"[0-9０-９零〇一二两三四五六七八九十百千万]+"
# 一行超过这么多字就不自动当标题（仍进 rejected，作者可以手动认）。明写了「第N章 / 第N卷」的行
# 放宽：连载标题常带「（五千字双更求月票）」这种尾巴，作者 09-26 那本书的真标题最长 37 字。
# 60 留了余量；正文里以「第N章」开头的长句不靠这条线挡，靠下面的写法统计和编号连续。
_TITLE_MAX = 30
_EXPLICIT_TITLE_MAX = 60

# 剥行首行尾装饰（R8，EXP-BATCH9 单 27）：~~`_DECOR` 里的【】〖〗〔〕一个一个剥~~——成对的被拆掉一半，「第1章【标题1】」成了「【标题1」、
# 「【第1章】标题1」成了「】标题1」。现在括号认对：整行包在一对里整对剥（同从前）；打头那一对里只有「第N章 / 第N卷」的剥掉那一对、章号后面空一格
# 接标题（`[ ]`、（ ）也认——从前以它们打头的整行连候选都不是）；结尾那一个跟前面配成对的留着，交 `_strip_title_decorations` 认。
_BRACKET_DECOR = "【】〖〗〔〕"
_PLAIN_DECOR = "".join(char for char in _DECOR if char not in _BRACKET_DECOR)
_WHOLE_LINE_WRAPS = {"【": "】", "〖": "〗", "〔": "〕"}
_HEADING_WRAPS = {**_WHOLE_LINE_WRAPS, "[": "]", "（": "）", "(": ")"}
_BRACKET_OPENER = {closer: opener for opener, closer in _WHOLE_LINE_WRAPS.items()}
_EXPLICIT_TOKEN = re.compile(rf"^第\s*{_NUM}\s*[{_UNITS_CHAPTER}{_UNITS_VOLUME}]$")
# 关键字（楔子、番外……）后面隔没隔开（T1）：隔开了的是标题的写法（`strong`），紧贴着字的是正文里的长句也可能。
_KEYWORD_SEPARATORS = ":：.．、·-—－_（(【[「『《〈\"'"
# 章末标记（CONTROL 11-10 补）：「第N章 / 第N卷」后面只剩一个收尾字的行——「【第1章完】」「第1章完」「第1章（完）」「第1章 完结」——~~照常认成标题~~，
# 每一章后面多切出一章「完」（三百章的书多出三百章）。认成章末标记：不当候选，留在上一章正文末尾，不进没认的行。收尾字前后的括号、空格、装饰、
# 句末标点都不算字；后面还有别的字的（「第五章 完美的一天」「第3章 终局」）照常是章名。全书只出现一两次也一样：只有一个号加一个收尾字的，
# 当章名用的几乎没有；按次数算的话一两处又会列进没认的行，要作者一行一行「当正文」。作者手动提为章的照旧认（`overrides` 那一条不经这里）。
_END_WORDS = frozenset({"完", "完结", "完毕", "终", "终了", "结束"})
_END_MARK_TRIM = " \t【】〖〗〔〕[]（）()：:·.．、-—－_~～。！!…"
_END_MARKER = re.compile(rf"^第\s*{_NUM}\s*[{_UNITS_CHAPTER}{_UNITS_VOLUME}](.*)$")

# Preview source is short-lived editing state, not authoritative user data. The cache
# admits at most 32 MiB of UTF-8 source across 32 entries, with no single source above
# 8 MiB. CPython may use up to four bytes per Unicode code point, so cached source is
# at worst about 128 MiB plus 32 small entry/hash objects. Split results are deliberately
# not retained; this keeps the bound meaningful for this single-author desktop service.
# An oversized upload is still previewed and hashed, but a later hash-only request must
# ask the client to resend it. A 15-minute sliding TTL covers normal override editing.
PREVIEW_CACHE_MAX_BYTES = 32 * 1024 * 1024
PREVIEW_CACHE_MAX_ENTRY_BYTES = 8 * 1024 * 1024
PREVIEW_CACHE_CAPACITY = 32
PREVIEW_CACHE_TTL_SECONDS = 15 * 60


class PreviewTextMissingError(Exception):
    """The client referred to preview text no longer present in this process."""


@dataclass
class _PreviewCacheEntry:
    text: str
    byte_size: int
    expires_at: float


class ManuscriptPreviewCache:
    """Bounded, thread-safe process memory for TXT preview source and split results."""

    def __init__(
        self,
        *,
        capacity: int = PREVIEW_CACHE_CAPACITY,
        max_bytes: int = PREVIEW_CACHE_MAX_BYTES,
        max_entry_bytes: int = PREVIEW_CACHE_MAX_ENTRY_BYTES,
        ttl_seconds: float = PREVIEW_CACHE_TTL_SECONDS,
        clock: Callable[[], float] = monotonic,
    ) -> None:
        if capacity < 1 or max_bytes < 1 or max_entry_bytes < 1 or ttl_seconds <= 0:
            raise ValueError("preview cache limits and TTL must be positive")
        if max_entry_bytes > max_bytes:
            raise ValueError("preview cache entry limit cannot exceed total byte limit")
        self._capacity = capacity
        self._max_bytes = max_bytes
        self._max_entry_bytes = max_entry_bytes
        self._ttl_seconds = ttl_seconds
        self._clock = clock
        self._entries: OrderedDict[str, _PreviewCacheEntry] = OrderedDict()
        self._total_bytes = 0
        self._lock = Lock()

    @staticmethod
    def text_hash(text: str) -> str:
        return hashlib.sha256(text.encode("utf-8")).hexdigest()

    def _remove(self, text_hash: str) -> None:
        entry = self._entries.pop(text_hash)
        self._total_bytes -= entry.byte_size

    def _remove_expired(self, now: float) -> None:
        expired = [key for key, entry in self._entries.items() if entry.expires_at <= now]
        for key in expired:
            self._remove(key)

    def preview(
        self,
        *,
        text: str | None,
        text_hash: str | None,
        overrides: Mapping[int, str] | None,
        filename: str | None = None,
    ) -> tuple[str, dict[str, Any]]:
        """Split uploaded text or retrieve it by hash, recomputing from cached source.

        Filename is request context rather than cached source identity: the same text
        hash may be uploaded under a different name, and an untitled manuscript must
        therefore be split again using the filename supplied with this request.
        """
        with self._lock:
            now = self._clock()
            self._remove_expired(now)
            if text is not None:
                resolved_hash = self.text_hash(text)
                byte_size = len(text.encode("utf-8"))
                if resolved_hash in self._entries:
                    self._remove(resolved_hash)
                if byte_size <= self._max_entry_bytes:
                    self._entries[resolved_hash] = _PreviewCacheEntry(
                        text=text,
                        byte_size=byte_size,
                        expires_at=now + self._ttl_seconds,
                    )
                    self._total_bytes += byte_size
                    while (
                        len(self._entries) > self._capacity
                        or self._total_bytes > self._max_bytes
                    ):
                        oldest_hash = next(iter(self._entries))
                        self._remove(oldest_hash)
            else:
                if text_hash is None or text_hash not in self._entries:
                    raise PreviewTextMissingError
                resolved_hash = text_hash
                entry = self._entries[resolved_hash]
                entry.expires_at = now + self._ttl_seconds
                text = entry.text
                self._entries.move_to_end(resolved_hash)

        # 拆章放在锁外（T11）：锁只管缓存那张表，`text` 是不可变的 str；~~拿着锁拆~~，一份长稿子拆着的时候别的预览全排在后面。
        return resolved_hash, split_manuscript(
            text,
            overrides,
            filename=filename or "未命名.txt",
        )


def _number(value: str) -> int | None:
    value = value.translate(str.maketrans("０１２３４５６７８９", "0123456789"))
    if value.isdigit():
        return int(value)
    digits = {"零": 0, "〇": 0, "一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9}
    units = {"十": 10, "百": 100, "千": 1000, "万": 10000}
    total = section = number = 0
    for char in value:
        if char in digits:
            number = digits[char]
        elif char in units:
            unit = units[char]
            if unit == 10000:
                section = (section + number) * unit; total += section; section = number = 0
            else:
                section += (number or 1) * unit; number = 0
        else:
            return None
    return total + section + number


def _trim_decorations(line: str) -> str:
    """剥行首行尾的装饰，认括号成对（R8，见 `_BRACKET_DECOR` 上面那段）。剥到不再变为止，同从前 `strip` 两头一起剥。"""
    while True:
        before = line
        line = line.strip(_PLAIN_DECOR + _INVISIBLE + " \t")
        whole = next((opener for opener, closer in _WHOLE_LINE_WRAPS.items() if _outer_pair_encloses(line, opener, closer)), None)
        if whole is not None:
            line = line[1:-1]
            continue
        closer = _HEADING_WRAPS.get(line[:1])
        end = line.find(closer, 1) if closer else -1
        if end > 0 and _EXPLICIT_TOKEN.match(line[1:end].strip()):
            line = f"{line[1:end].strip()} {line[end + 1:]}".strip()
            continue
        # 剩下没配上的照从前一个一个剥：打头的那个一律剥（「【1】标题1」照旧剩「1】标题1」、照旧列进没认的行）；结尾的那个跟前面
        # 一个配成对的留着（「第1章【标题1】」「第1章 标题1【二更】」）。
        while line[:1] and line[0] in _BRACKET_DECOR:
            line = line[1:]
        while line[-1:] and line[-1] in _BRACKET_DECOR and _BRACKET_OPENER.get(line[-1], "\0") not in line[:-1]:
            line = line[:-1]
        if line == before:
            return line


def _normal_line(raw: str) -> str:
    line = _trim_decorations(raw.strip().replace("　", " "))
    if line.startswith("正文"):
        line = _trim_decorations(line[2:].strip())
    return line


def _separated(keyword_gap: str, rest: str) -> bool:
    """关键字（楔子、番外……、第N章、纯数字）后面隔开了没有（`strong`）：关键字和号之间有空白，或者号后面什么都没有 / 是空白 / 是分隔符。"""
    return keyword_gap != "" or not rest or rest[0].isspace() or rest[0] in _KEYWORD_SEPARATORS


def _outer_pair_encloses(value: str, opener: str, closer: str) -> bool:
    if not value.startswith(opener) or not value.endswith(closer) or len(value) < 2:
        return False
    if opener == closer:
        return value.count(opener) == 2
    depth = 1
    for char in value[1:-1]:
        if char == opener:
            depth += 1
        elif char == closer:
            depth -= 1
            if depth == 0:
                return False
    return depth == 1


def _strip_title_decorations(value: str) -> str:
    value = value.strip(_TITLE_SINGLE_DECOR)
    while True:
        pair = next(
            (
                (opener, closer)
                for opener, closer in _TITLE_PAIRS.items()
                if _outer_pair_encloses(value, opener, closer)
            ),
            None,
        )
        if pair is None:
            return value
        value = value[1:-1].strip(_TITLE_SINGLE_DECOR)


def _chapter_end_marker(line: str) -> bool:
    """这一行是章末标记（「第N章完」一类，见 `_END_WORDS` 上面那段）：「第N章 / 第N卷」后面剥掉括号、空格、装饰，只剩一个收尾字。"""
    match = _END_MARKER.match(line)
    return match is not None and match.group(1).strip(_END_MARK_TRIM) in _END_WORDS


def _candidate(raw: str, line_no: int) -> dict[str, Any] | None:
    line = _normal_line(raw)
    if not line or (set(line) <= set("=-*—_~＝－·．.") and len(line) >= 3):
        return None
    if _chapter_end_marker(line):
        return None
    explicit_chapter_or_volume = re.match(
        rf"^第\s*{_NUM}\s*[{_UNITS_CHAPTER}{_UNITS_VOLUME}]", line
    ) is not None
    # 带标点的行（R7，EXP-BATCH9 单 27）：~~不是「第N章 / 第N卷」明写的一律不当候选~~——这一刀在算「关键字后面隔没隔开」之前，「番外一 中秋，月圆」
    # 「尾声 归来！」连候选都不是，悄悄并进上一章、预览里也看不出。现在关键字（楔子、番外……）后面隔开了的放宽到和「第N章」一样；紧贴着字的
    # （「尾声来了，大家都散了。」）、序 / 序言 / 前言（本来就只当弱写法）、纯数字打头的、「卷N」照旧不认。长度那道照旧。
    special = re.match(rf"^({_SPECIAL})(\s*)({_NUM})?(.*)$", line)
    separated_special = special is not None and special.group(1) not in {"序言", "前言", "序"} and _separated(special.group(2), special.group(4))
    if not explicit_chapter_or_volume and not separated_special and any(c in line for c in _PUNCT):
        return None
    length_limit = _EXPLICIT_TITLE_MAX if explicit_chapter_or_volume else _TITLE_MAX
    patterns = [
        ("chapter", rf"^第\s*({_NUM})\s*[{_UNITS_CHAPTER}](.*)$"),
        ("volume", rf"^第\s*({_NUM})\s*[{_UNITS_VOLUME}](.*)$"),
        ("volume", rf"^[{_UNITS_VOLUME}]\s*({_NUM})(.*)$"),
        # 关键字后面那一截空白单独拿出来（T1）：~~`\s*` 直接接号~~，「楔子 风起」的空格被吃掉，「风起」就成了紧贴关键字的那种写法（弱、
        # 全书一处不认），它是第一个标题时前面那段整段不导入。隔没隔开看关键字紧后面那一个字，同「楔子：风起」「番外一 中秋」。
        ("special", rf"^({_SPECIAL})(\s*)({_NUM})?(.*)$"),
        ("chapter_fallback", rf"^({_NUM})(.*)$"),
    ]
    for kind, pattern in patterns:
        match = re.match(pattern, line)
        if not match:
            continue
        number_text = match.group(1) if kind != "special" else (match.group(3) or "")
        number = _number(number_text) if number_text else None
        rest = match.group(2) if kind != "special" else match.group(4)
        if kind == "special" and match.group(1) in {"序言", "前言", "序"}:
            strong = False
        elif kind == "chapter" and not number or kind == "chapter" and pattern.endswith("(.*)$") and line[:1].isdigit() and not re.match(rf"^({_NUM})[.．、·\-—－_ \t]", line):
            continue
        else:
            strong = _separated(match.group(2) if kind == "special" else "", rest)
        stripped_rest = _strip_title_decorations(rest)
        title = (
            stripped_rest
            if kind == "chapter" and stripped_rest
            # 特殊标题整行就是章名（T1，CONTROL 待定、先照 TXT PLAN 甲）：章树、正文页每一章前面会自动加「第 N 章」，~~只留后半截「风起」「中秋」~~
            # 就看不出它是楔子、番外。只写「楔子」「尾声」的照旧是「楔子」「尾声」。
            else line if kind == "special"
            else (normalize_chapter_title(line) if kind == "chapter" and line.startswith("第") else (stripped_rest or line))
        )
        shape = f"{kind}:{line[:1]}:{'nosep' if not strong else 'sep'}"
        unit_match = (re.match(rf"^第\s*{_NUM}\s*([{_UNITS_CHAPTER}{_UNITS_VOLUME}])", line)
                      or re.match(rf"^([{_UNITS_VOLUME}])\s*{_NUM}", line))
        return {"line": line_no, "raw": raw, "text": line, "kind": "chapter" if kind in {"special", "chapter_fallback"} else kind, "number": number, "title": title, "strong": strong, "shape": shape, "unit": unit_match.group(1) if unit_match else None, "explicit_chapter": kind == "chapter", "fallback_chapter": kind == "chapter_fallback", "special": kind == "special", "length_limit": length_limit}
    return None


def _too_long(c: dict[str, Any]) -> bool:
    return "length_limit" in c and len(c["text"]) > c["length_limit"]


def _body(lines: list[str]) -> str:
    """一章（或开头那一段）的正文：每段一行，段与段之间**不留空行**（作者 11-19：「现在文本导入后有时候会手动在两段中添加空行，不要这样做；取而代之地，
    在文本设置中可以勾选（段落间显示空行）代替」；单子 order-1119-layout-text E）。~~连续空行压成一个、留着一个空行~~：原文段间空一行的，导进来段间
    就是空行。空白行（空格、制表符、全角空格、不换行空格这些，加上看不见的那几个字符）整行去掉；有字的行照旧只去行首行尾的空格、制表符、全角空格和
    看不见的字符，段中的照留。Word 读成纯文本以后走同一条路（`word_import` 一段一行，空段落就是一行空白），预览、真导入同一个口径。
    已经导进书里的不动（作者 11-19 选「不动已有的书」）。认空白行用 `text_metrics.is_blank_line`，AI 写进正文的字（`agent_tools.shaped_prose`）同一份。"""
    return "\n".join(
        raw.lstrip(" \t　" + _INVISIBLE).rstrip(" \t　" + _INVISIBLE) for raw in lines if not is_blank_line(raw)
    )


HEAD_NOTICE = "第一个标题之前的内容，默认不导入；认它做标题就会作为第一章带进来"
TOC_REASON = "开头的目录：这一行后面又原样出现了一次，不当章导入"


def _reject_table_of_contents(
    accepted: list[dict[str, Any]], lines: list[str], overrides: Mapping[int, str], rejected: list[dict[str, Any]],
) -> None:
    """开头的目录整块不认（T10）：~~目录每一行都认、变成 N 个空章~~（网上下的 TXT 开头多半有一份）。

    认法：从第一个还认着的标题起，一串**下面一个字都没有**的标题（卷、章都算）；这一串的第一行后面又原样出现了，而且从那里起又原样
    接着这一串——那这一串就是目录，整块进「像标题但没认的行」。只是开头几个空章、后面没再出现的照旧是章（作者先列的占位）。
    作者在这一串里手动提过哪一行的，整块不动。"""
    live = [c for c in accepted if c.get("accepted")]

    def empty_after(index: int) -> bool:
        end = live[index + 1]["line"] - 1 if index + 1 < len(live) else len(lines)
        return not any(_normal_line(raw) for raw in lines[live[index]["line"]: end])

    run = 0
    while run < len(live) - 1 and empty_after(run):
        run += 1
    if run < 2:
        return
    texts = [c["text"] for c in live]
    again = next((j for j in range(1, len(live)) if texts[j] == texts[0]), None)
    if again is None:
        return
    size = min(again, run)
    if size < 2 or texts[:size] != texts[again: again + size]:
        return
    if any(overrides.get(c["line"]) in {"volume", "chapter"} for c in live[:size]):
        return
    for c in live[:size]:
        c["accepted"] = False; c["reason"] = TOC_REASON; rejected.append(c)


def split_manuscript(text: str, overrides: Mapping[int, str] | None = None, filename: str = "未命名.txt") -> dict[str, Any]:
    normalized = text.replace("\r\n", "\n").replace("\r", "\n")
    lines = normalized.split("\n")
    overrides = overrides or {}
    candidates = [_candidate(raw, i + 1) for i, raw in enumerate(lines)]
    for index, forced in overrides.items():
        if forced not in {"volume", "chapter"} or not 1 <= index <= len(lines) or candidates[index - 1] is not None:
            continue
        line = _normal_line(lines[index - 1])
        if line:
            candidates[index - 1] = {
                "line": index, "raw": lines[index - 1], "text": line,
                "kind": forced, "number": None, "title": line,
                "strong": True, "shape": f"{forced}:override",
            }
    # 太长的候选只为了在预览里看得见，不参与认定全书写法。
    has_explicit_chapter_style = any(c and c.get("explicit_chapter") and not _too_long(c) for c in candidates)
    weak = Counter(c["shape"] for c in candidates if c and not c["strong"] and not _too_long(c))
    accepted: list[dict[str, Any]] = []
    rejected: list[dict[str, Any]] = []
    for c in candidates:
        if not c: continue
        forced_value = overrides.get(c["line"])
        forced = forced_value if forced_value is not None else ""
        if forced in {"volume", "chapter"}:
            forced_kind: str = forced
            forced_title = normalize_chapter_title(c["text"]) if forced_kind == "chapter" else c["title"]
            c = {**c, "kind": forced_kind, "title": forced_title, "accepted": True}; accepted.append(c); continue
        if forced == "prose":
            rejected.append({**c, "accepted": False, "reason": "作者指定为正文"}); continue
        if _too_long(c):
            rejected.append({**c, "accepted": False, "reason": f"这一行 {len(c['text'])} 个字，太长，不像标题（超过 {c['length_limit']} 字的不自动认）"}); continue
        if has_explicit_chapter_style and c.get("fallback_chapter"):
            rejected.append({**c, "accepted": False, "reason": "本书已采用第N章写法，纯数字行按正文处理"}); continue
        if not c["strong"] and weak[c["shape"]] < 3:
            rejected.append({**c, "accepted": False, "reason": f"这种写法全书只出现 {weak[c['shape']]} 次，不像本书的章节写法"}); continue
        accepted.append({**c, "accepted": True})

    def reclassify_by_unit_frequency() -> None:
        tally = Counter(
            c["unit"]
            for c in accepted
            # A prose override continues into rejected before it can reach accepted.
            if c.get("unit") and overrides.get(c["line"]) not in {"volume", "chapter"}
        )
        if len(tally) != 2:
            return
        (unit_more, count_more), (unit_less, count_less) = tally.most_common()

        def bucket(unit: str) -> str:
            return "chapter" if unit in _UNITS_CHAPTER else "volume"

        if bucket(unit_more) != bucket(unit_less):
            return
        if bucket(unit_more) == "chapter" and count_less < 2:
            return
        if count_more == count_less:
            # 2026-09-12 作者裁决：打平时谁先出现谁是卷；代价是大一级写在后面会分反，需导入后手改。
            unit_volume = min(
                tally,
                key=lambda unit: min(c["line"] for c in accepted if c.get("unit") == unit),
            )
            unit_chapter = unit_less if unit_volume == unit_more else unit_more
        else:
            unit_volume, unit_chapter = unit_less, unit_more
            # 卷在它管的章之前：少见的那种单位第一次出现在另一种之后，它就不是卷——多半是正文里的
            # 「第一节课……」夹在「第N章」之间。不分，留给下面的编号闸门去认。
            def first_line(unit: str) -> int:
                return min(
                    c["line"]
                    for c in accepted
                    if c.get("unit") == unit and overrides.get(c["line"]) not in {"volume", "chapter"}
                )
            if first_line(unit_volume) > first_line(unit_chapter):
                return
        for candidate in accepted:
            if overrides.get(candidate["line"]) in {"volume", "chapter"}:
                continue
            if candidate.get("unit") == unit_chapter:
                candidate["kind"] = "chapter"
            elif candidate.get("unit") == unit_volume:
                candidate["kind"] = "volume"

    reclassify_by_unit_frequency()
    # reject a quoted chapter number only when a later candidate reconnects upward
    # 前后邻居只取全书主用的那种单位（章里夹着的「第一节课」拿去和「第N章」的序列比）：两句挨着的
    # 别种单位的行不能互相当邻居，把对方遮过去。
    main_unit: dict[str, str | None] = {}
    for kind in ("chapter", "volume"):
        units = Counter(c.get("unit") for c in accepted if c["kind"] == kind and c["number"] is not None)
        if units:
            main_unit[kind] = units.most_common(1)[0][0]
    # 前后邻居：同一种（章 / 卷）、带号、单位是全书主用的那种；章还要在同一卷里（它前面有几个卷标题）。这一圈里 `accepted` 不增不减、
    # 也不改 kind（否掉的只打标记，下一个照样拿它当邻居），所以「第几卷」「每一组里有谁」一次算好，邻居用二分找。
    # ~~每一步现数 accepted[:j] 里有几个卷~~：卷首卷尾那一章往前往后扫过别的卷时每一步都从头数一遍，4000 章 / 40 卷要 46 秒（T11）。
    volume_index: list[int] = []
    seen_volumes = 0
    for y in accepted:
        volume_index.append(seen_volumes)
        if y["kind"] == "volume":
            seen_volumes += 1
    groups: dict[tuple[str, int | None], list[int]] = {}
    for j, y in enumerate(accepted):
        kind_j = y["kind"]
        # 特殊标题（楔子、番外一……）自成一串，不当别人的邻居（T10）。
        if kind_j in main_unit and y["number"] is not None and y.get("unit") == main_unit[kind_j] and not y.get("special"):
            groups.setdefault((kind_j, volume_index[j] if kind_j == "chapter" else None), []).append(j)
    for i, c in enumerate(accepted):
        if c["number"] is None: continue
        # 特殊标题不过这一道（T10）：~~「番外一」拿它自己的号去比「第N章」那一串~~，第五十章后面的「番外一 中秋」被当成引用、并进上一章。
        if c.get("special"): continue
        if c["line"] in overrides and overrides[c["line"]] in {"volume", "chapter"}:
            continue
        group = groups.get((c["kind"], volume_index[i] if c["kind"] == "chapter" else None), [])
        at = bisect_left(group, i)
        prev = accepted[group[at - 1]] if at > 0 else None
        after = at + 1 if at < len(group) and group[at] == i else at
        nxt = accepted[group[after]] if after < len(group) else None
        # 和前一个同号、有自己的标题、标题又不一样的接着认（T10）：「第十章 决战（上）/ 第十章 决战（下）」、重号笔误「第十章 乙 / 第十章 丙」。
        # ~~同号一律当引用~~。同号同标题（同一行又出现一遍）、光写「第十章」、号往回退的照旧当正文里的引用。
        continues = prev is not None and c["number"] == prev["number"] and c["title"] != "" and c["title"] != prev["title"]
        if prev and nxt and c["number"] <= prev["number"] < nxt["number"] and not continues:
            c["accepted"] = False; c["reason"] = "编号回退后又接回原序列，视为正文引用"; rejected.append(c)
    _reject_table_of_contents(accepted, lines, overrides, rejected)
    accepted = [c for c in accepted if c.get("accepted")]
    if not accepted:
        stem = filename.rsplit("/", 1)[-1].rsplit(".", 1)[0]
        return {"volumes": [], "chapters": [{"title": stem, "text": _body(lines), "firstLine": _body(lines).split("\n", 1)[0] if _body(lines) else "", "wordCount": manuscript_character_count(_body(lines))}], "rejected": rejected}
    if not any(c["kind"] == "chapter" for c in accepted):
        accepted = [{**c, "kind": "chapter"} for c in accepted]
    first = accepted[0]["line"]
    if first > 1:
        head_line = next((h for h in range(1, first) if _normal_line(lines[h - 1])), None)
        head = _body(lines[: first - 1])
        if head and head_line is not None:
            # 开头那一段不导入时一定说（T1）：~~那一行已经因为别的原因进了「没认的行」就不再说~~——「楔子 风起」被当成弱写法时，作者只看见
            # 「这种写法全书只出现 1 次」（别处这一句的意思是「当正文留着」），其实整段丢了。同一行不摆两条（两套按钮），原因接在后面。
            listed = next((item for item in rejected if item["line"] == head_line), None)
            if listed is None:
                rejected.append({"line": head_line, "raw": lines[head_line - 1], "text": _normal_line(lines[head_line - 1]), "accepted": False, "reason": HEAD_NOTICE})
            elif HEAD_NOTICE not in listed["reason"]:
                listed["reason"] = f"{listed['reason']}。{HEAD_NOTICE}"
    volumes: list[dict[str, Any]] = []; chapters: list[dict[str, Any]] = []; current_volume: dict[str, Any] | None = None
    for index, c in enumerate(accepted):
        if c["kind"] == "volume":
            current_volume = {"title": c["title"], "line": c["line"], "chapters": []}; volumes.append(current_volume); continue
        next_line = accepted[index + 1]["line"] if index + 1 < len(accepted) else len(lines) + 1
        body = _body(lines[c["line"]: next_line - 1])
        chapter = {"title": c["title"], "line": c["line"], "text": body, "firstLine": body.split("\n", 1)[0] if body else "", "wordCount": manuscript_character_count(body), "volumeIndex": len(volumes) - 1 if current_volume else None}
        chapters.append(chapter)
        if current_volume: current_volume["chapters"].append(chapter)
    return {"volumes": volumes, "chapters": chapters, "rejected": rejected}

def has_loose_chapters(conn: Any) -> bool:
    """书里有没有「未分卷」的章（没有卷、或者卷已经不在了）。全书的次序里这一组永远排在最后（`storage._load_chapters`、前端
    `buildNarrativeOrder`），导进来的章要是进了卷，就排到它们前面去了。"""
    return conn.execute(
        "SELECT 1 FROM chapter c LEFT JOIN volume v ON v.id = c.volume_id WHERE v.id IS NULL LIMIT 1"
    ).fetchone() is not None


def place_in_book(tree: Mapping[str, Any], *, loose_chapters: bool) -> dict[str, Any]:
    """拆好的卷章照导进去以后的样子摆（T2，作者 11-06 定「甲甲甲」）：**导进来的章一定排在书里原有的所有章后面**，预览和导入用这同一个。

    全书的次序是先按卷的先后、每卷里按章的先后，「未分卷」那一组永远排最后（不动）。所以：

    - **书里已有「未分卷」的章、这一份稿子里有卷**：这一次**不建卷**，章全部不分卷、接在「未分卷」那几章后面；稿子里那几个卷标题记在
      `skippedVolumes`（`{line, title}`），预览照它说一句。~~照旧建卷~~：新卷排在原有的「未分卷」前面，「把这 N 章接在现有的 M 章后面」成了假话。
    - **稿子里第一卷之前还有章**（楔子……）：放进这一次导进来的**第一卷**，排在它最前面。~~存成不分卷~~：「未分卷」排最后，预览里第一个的
      楔子导进去成了全书最后一章。
    - 稿子里没有卷：照旧全部不分卷、接在最后，本来就对。

    回一份新的（`volumes` / `chapters` / `rejected` / `skippedVolumes`），不改 `tree`（预览缓存里那一份是拆出来的原样）。"""
    volumes = [dict(volume) for volume in tree["volumes"]]
    chapters = [dict(chapter) for chapter in tree["chapters"]]
    skipped: list[dict[str, Any]] = []
    if volumes and loose_chapters:
        skipped = [{"line": volume["line"], "title": volume["title"]} for volume in volumes]
        volumes = []
        for chapter in chapters:
            chapter["volumeIndex"] = None
    elif volumes:
        for chapter in chapters:
            if chapter.get("volumeIndex") is None:
                chapter["volumeIndex"] = 0
    for volume in volumes:
        volume["chapters"] = []
    for chapter in chapters:
        if chapter.get("volumeIndex") is not None:
            volumes[int(chapter["volumeIndex"])]["chapters"].append(chapter)
    return {"volumes": volumes, "chapters": chapters, "rejected": tree["rejected"], "skippedVolumes": skipped}


def import_manuscript(
    package: str | Path,
    text: str,
    overrides: Mapping[int, str] | None = None,
    filename: str | None = None,
) -> dict[str, Any]:
    """Append a split manuscript in one SQLite transaction.

    导入 TXT / Word 不算今天写的字（CHAPTERSTATE 第 2 节）：导进来多少字，「今日」的起点就挪多少（`daily_words.not_writing`）。"""
    from .daily_words import not_writing

    with not_writing(package):
        return _import_manuscript(package, text, overrides, filename)


def _import_manuscript(
    package: str | Path,
    text: str,
    overrides: Mapping[int, str] | None = None,
    filename: str | None = None,
) -> dict[str, Any]:
    def new_ulid() -> str:
        alphabet = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"
        value = (int(time() * 1000) << 80) | int.from_bytes(token_bytes(10), "big")
        return "".join(alphabet[(value >> shift) & 31] for shift in range(125, -1, -5))

    split = split_manuscript(text, overrides, filename=filename or "未命名.txt")
    with _write_package(package) as conn:
        # 摆法照写进去那一刻的书定（同预览那一份 `place_in_book`）：导进来的章一定排在原有的所有章后面（T2）。
        tree = place_in_book(split, loose_chapters=has_loose_chapters(conn))
        volumes = conn.execute("SELECT id FROM volume ORDER BY position").fetchall()
        chapters = [tuple(row) for row in conn.execute("SELECT id, volume_id FROM chapter ORDER BY position").fetchall()]
        volume_ids: list[str] = []
        for index, volume in enumerate(tree["volumes"]):
            volume_id = new_ulid()
            from .manuscript import _create_volume_conn
            _create_volume_conn(conn, {"id": volume_id, "position": len(volumes) + index, "title": volume["title"]})
            volume_ids.append(volume_id)
        for chapter in tree["chapters"]:
            chapter_id = new_ulid()
            volume_index = chapter.get("volumeIndex")
            chapter_volume_id: str | None = volume_ids[int(volume_index)] if volume_index is not None else None
            siblings = [row for row in chapters if row[1] == chapter_volume_id]
            position = len(siblings)
            from .manuscript import _create_chapter_conn, _save_chapter_text_conn
            _create_chapter_conn(conn, {"id": chapter_id, "volumeId": chapter_volume_id, "position": position, "title": chapter["title"]})
            _save_chapter_text_conn(conn, chapter_id, chapter["text"])
            chapters.append((chapter_id, chapter_volume_id))
        revision = _bump(conn)
    return {"revision": revision, "volumes": len(tree["volumes"]), "chapters": len(tree["chapters"])}


__all__ = [
    "ManuscriptPreviewCache",
    "PreviewTextMissingError",
    "has_loose_chapters",
    "import_manuscript",
    "place_in_book",
    "split_manuscript",
]
