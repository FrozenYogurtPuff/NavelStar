"""关键词搜索按段回窗口，不回整章（作者 10-26 定的第 0 步，docs/调研-分层索引替换上下文检索-20261025.md 第三节）。

作者的书段与段之间大多只有一个换行。~~搜索按空行切~~：那样一章就是一「段」，关键词每命中一处就带回整章，
默认 8 条一次可能 4 万字。现在一个换行一段（同 read_chapter），一条命中是命中那一段和前后各一段，
带 1 起的段号（同 propose_text_change）和 read_chapter 用的 0 起左闭右开区间。
"""
from __future__ import annotations

import asyncio
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest

from backend import agent as agent_module
from backend.agent_tools import (
    SEARCH_WINDOW_CHARS,
    _addressable_paragraphs,
    _paragraph_spans,
    search_text,
    without_marker,
)
from backend.storage import create_package, load_work

PARAGRAPHS = 120


def _chapter_text(chapter: int, marks: dict[int, str]) -> str:
    """一章 120 段、一个换行一段、没有空行；`marks` 里那几段（0 起）换成带关键词的句子。"""
    lines = [f"第{chapter}章第{index + 1}段，" + "雨声" * (5 + index % 7) + "。" for index in range(PARAGRAPHS)]
    for index, line in marks.items():
        lines[index] = line
    return "\n".join(lines)


def _book(tmp_path: Path) -> Path:
    chapters = [
        # 第一章两处命中，隔着一段（窗口挨着、不合并）；第三章一处在第 1 段、一处在最后一段。
        {"id": "c1", "volumeId": "v1", "position": 0, "title": "第一章 入司", "outline": "", "beats": [],
         "text": _chapter_text(1, {40: "沈砚把青绫纸封的信压在名册底下。", 42: "青绫纸的边角已经被雨气浸软了。"})},
        {"id": "c2", "volumeId": "v1", "position": 1, "title": "第二章 夜行", "outline": "", "beats": [],
         "text": _chapter_text(2, {})},
        {"id": "c3", "volumeId": "v1", "position": 2, "title": "第三章 北衙", "outline": "", "beats": [],
         "text": _chapter_text(3, {0: "青绫纸摊在案上。", PARAGRAPHS - 1: "他把青绫纸收进袖中。"})},
    ]
    package = tmp_path / "windows.navelstar"
    create_package(package, {
        "title": "窗口书", "volumes": [{"id": "v1", "position": 0, "title": "第一卷", "outline": ""}],
        "chapters": chapters, "timeNodes": [], "lines": [], "nodes": [], "concepts": [], "relations": [], "materials": [],
    })
    return package


def _ctx(package: Path, thread: str = "t") -> Any:
    deps = agent_module.AgentDeps(
        work=load_work(package), now_time_id=None, focus={}, package=str(package), thread_id=thread, round_id=thread,
    )
    return cast(Any, SimpleNamespace(deps=deps))


def test_keyword_hits_are_paragraph_windows_numbered_like_read_chapter(tmp_path: Path) -> None:
    package = _book(tmp_path)
    ctx = _ctx(package)

    result = agent_module.search_manuscript_tool(ctx, "青绫纸", "keyword")

    # ~~`mode == "keyword"`~~：第 2c 步起照实说走的是全文索引（fulltext）还是退回的逐段子串（substring）。
    assert result["mode"] == "fulltext" and result["found"] is True
    # 一章几段命中各算一条：第一章两条、第三章两条。~~按书序~~：三个字的词走全文索引、按相关度排（第 2c 步），这里只问是哪几条。
    assert sorted((hit["chapter_id"], hit["paragraph_no"]) for hit in result["hits"]) == [
        ("c1", 41), ("c1", 43), ("c3", 1), ("c3", PARAGRAPHS),
    ]
    assert result["total"] == 4 and result["truncated"] is False
    work = load_work(package)
    for hit in result["hits"]:
        chapter = next(chapter for chapter in work["chapters"] if chapter["id"] == hit["chapter_id"])
        # 回来的是那一扇窗，不是整章。
        assert hit["paragraph"] != chapter["text"]
        assert len(hit["before"]) + len(hit["paragraph"]) + len(hit["after"]) <= SEARCH_WINDOW_CHARS
        # 段号是 read_chapter 的段号：拿 read_from / read_to 真去读一遍，第 paragraph_no 段逐字是命中那一段，前后两段也对得上。
        read = asyncio.run(agent_module.read_chapter_tool(
            ctx, hit["chapter_id"], paragraph_start=hit["read_from"], paragraph_end=hit["read_to"],
        ))
        assert all(line.startswith(f"[{hit['read_from'] + 1 + k}] ") for k, line in enumerate(read["paragraphs"])), read["paragraphs"]
        shown = [without_marker(line) for line in read["paragraphs"]]
        assert read["paragraph_range"] == {"start": hit["read_from"], "end": hit["read_to"]}
        assert shown[hit["paragraph_no"] - 1 - hit["read_from"]] == hit["paragraph"]
        assert "青绫纸" in hit["paragraph"]
        assert [part for part in (hit["before"], hit["paragraph"], hit["after"]) if part] == shown
        # 改正文那一套段号（1 起）也认它：照这一段开头核对得上。各开一条对话，提议不叠进下一条命中读到的正文。同真模型，提之前按命中给的
        # read_from / read_to 读过那一截（这一轮没读过的那几段退回，CONTROL 11-03 堵 H1 口子 1）。
        edit = _ctx(package, f"edit-{hit['chapter_id']}-{hit['paragraph_no']}")
        asyncio.run(agent_module.read_chapter_tool(edit, hit["chapter_id"], paragraph_start=hit["read_from"], paragraph_end=hit["read_to"]))
        proposed = agent_module.propose_text_change_tool(
            edit, hit["chapter_id"], "replace_range", "改后的一段", "r",
            from_paragraph=hit["paragraph_no"], to_paragraph=hit["paragraph_no"], head=hit["paragraph"][:12],
        )
        assert "error" not in proposed, proposed
    # 第三章第 1 段、最后一段（按章、段认：三个字的词按相关度排，第几条不一定）。
    by_place = {(hit["chapter_id"], hit["paragraph_no"]): hit for hit in result["hits"]}
    first, last = by_place[("c3", 1)], by_place[("c3", PARAGRAPHS)]
    assert (first["before"], first["read_from"], first["read_to"]) == ("", 0, 2)
    assert (last["after"], last["read_from"], last["read_to"]) == ("", PARAGRAPHS - 2, PARAGRAPHS)


def test_keyword_search_on_the_whole_book_returns_windows_not_chapters(tmp_path: Path) -> None:
    """改前一条命中带回整章（一章 120 段三千来字），改后一条三段。"""
    package = _book(tmp_path)
    result = agent_module.search_manuscript_tool(_ctx(package), "雨气", "keyword")
    (hit,) = result["hits"]
    chapter_text = load_work(package)["chapters"][0]["text"]
    returned = len(hit["before"]) + len(hit["paragraph"]) + len(hit["after"])
    assert returned * 20 < len(chapter_text)
    assert hit["paragraph"] == "青绫纸的边角已经被雨气浸软了。"


def test_window_is_clipped_to_the_cap_keeping_the_hit_whole() -> None:
    def window(lengths: list[int], index: int) -> dict[str, Any]:
        text = "\n".join(f"{n:03d}" + chr(0x4E00 + n) * (length - 3) for n, length in enumerate(lengths))
        work = {"chapters": [{"id": "c", "title": "章", "text": text}]}
        hit = next(hit for hit in search_text(work, f"{index:03d}", None)["hits"])
        return {**hit, "_paragraphs": _addressable_paragraphs(text)}

    # 三段合起来没超：原样。
    hit = window([100, 200, 300], 1)
    paragraphs = hit["_paragraphs"]
    assert (hit["before"], hit["paragraph"], hit["after"]) == tuple(paragraphs)

    # 前后都长：命中那一段 100 字留全，剩下 500 字两头各 250（各含一个「…」），合起来正好 600。
    hit = window([400, 100, 400], 1)
    paragraphs = hit["_paragraphs"]
    assert hit["paragraph"] == paragraphs[1]
    assert hit["before"] == "…" + paragraphs[0][-249:]
    assert hit["after"] == paragraphs[2][:249] + "…"
    assert len(hit["before"]) + len(hit["paragraph"]) + len(hit["after"]) == SEARCH_WINDOW_CHARS

    # 前面那一段短：它留全，后面那一段吃剩下的。
    hit = window([50, 100, 900], 1)
    paragraphs = hit["_paragraphs"]
    assert hit["before"] == paragraphs[0]
    assert hit["after"] == paragraphs[2][:449] + "…"
    assert len(hit["before"]) + len(hit["paragraph"]) + len(hit["after"]) == SEARCH_WINDOW_CHARS

    # 后面那一段短：同理反过来。
    hit = window([900, 100, 30], 1)
    paragraphs = hit["_paragraphs"]
    assert hit["before"] == "…" + paragraphs[0][-469:]
    assert hit["after"] == paragraphs[2]

    # 命中那一段自己就超过上限：它留全，前后各剩一个「…」，区间里照样有前后两段。
    hit = window([80, 700, 80], 1)
    paragraphs = hit["_paragraphs"]
    assert (hit["before"], hit["paragraph"], hit["after"]) == ("…", paragraphs[1], "…")
    assert (hit["read_from"], hit["read_to"]) == (0, 3)


def test_blank_line_style_still_splits_right() -> None:
    """有空行的老写法：空行不算一段，段号同 read_chapter。"""
    work = {"chapters": [{"id": "c", "title": "章", "text": "甲：雨夜。\n\n乙：青绫纸。\n \n丙：北衙。\n丁：名册。"}]}
    hits = search_text(work, "青绫", None)["hits"]
    assert [(hit["paragraph_no"], hit["read_from"], hit["read_to"]) for hit in hits] == [(2, 0, 3)]
    assert (hits[0]["before"], hits[0]["paragraph"], hits[0]["after"]) == ("甲：雨夜。", "乙：青绫纸。", "丙：北衙。")


def test_each_hit_names_its_own_beat_even_when_the_paragraph_repeats() -> None:
    """~~拿段落原文 text.find 找节拍~~：「「是。」」一章里有两处，第二处总被认成第一处的节拍。"""
    text = "「是。」\n沈砚点头。\n「是。」"
    spans = _paragraph_spans(text)
    work = {"chapters": [{"id": "c", "title": "章", "text": text, "beats": [
        {"id": "b1", "title": "领命", "range": {"start": spans[0][0], "end": spans[1][1]}},
        {"id": "b2", "title": "应声", "range": {"start": spans[2][0], "end": spans[2][1]}},
    ]}]}
    hits = search_text(work, "是", None)["hits"]
    assert [(hit["paragraph_no"], hit["beat"]) for hit in hits] == [
        (1, {"id": "b1", "title": "领命"}), (3, {"id": "b2", "title": "应声"}),
    ]


@pytest.mark.parametrize("limit, shown", [(8, 8), (3, 3)])
def test_limit_counts_paragraph_hits(limit: int, shown: int) -> None:
    text = "\n".join("关键词" if index % 10 == 0 else "别的" for index in range(150))
    result = search_text({"chapters": [{"id": "c", "title": "章", "text": text}]}, "关键词", None, limit=limit)
    assert len(result["hits"]) == shown and result["total"] == 15 and result["remaining"] == 15 - shown
    assert [hit["paragraph_no"] for hit in result["hits"]] == [1 + 10 * index for index in range(shown)]
