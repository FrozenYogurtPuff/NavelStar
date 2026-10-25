"""The paragraph the model reads as No. k is the paragraph it edits as No. k.

The author's book separates paragraphs with a single newline. `read_chapter`
used the search chunker (`_paragraphs`, blank lines) and answered `total: 1`
for every chapter, while `propose_text_change` addresses single-newline
paragraphs (`_addressable_paragraphs`, contracts/manuscript-paragraph-cases.json).
~~The search index keeps its chunks; what the model is shown is renumbered.~~
Since 10-26 search and the index split the same way too: the blank-line
chunker is gone, an index block is a run of whole addressable paragraphs.
"""
from __future__ import annotations

import asyncio
import itertools
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest

from backend import agent as agent_module
from backend.agent_tools import SEMANTIC_BLOCK_CHARS, _addressable_paragraphs, _paragraph_blocks
from backend.manuscript import save_chapter_text
from backend.storage import load_work

SINGLE = "甲：雨夜，沈砚入司。\n乙：名册第三十七行。\n丙：青绫纸封的信。\n丁：北衙内库。"
BLANK = "甲：雨夜，沈砚入司。\n\n乙：名册第三十七行。\n\n丙：青绫纸封的信。"
MIXED = "甲：雨夜，沈砚入司。\n乙：名册第三十七行。\n\n丙：青绫纸封的信。"


def _ctx(package: Path, thread: str) -> Any:
    deps = agent_module.AgentDeps(
        work=load_work(package), now_time_id="t3", focus={}, package=str(package),
        thread_id=thread, round_id=thread,
    )
    return cast(Any, SimpleNamespace(deps=deps))


@pytest.mark.parametrize("text", [SINGLE, BLANK, MIXED], ids=["single-newline", "blank-line", "mixed"])
def test_read_chapter_paragraph_k_is_the_one_replace_range_addresses(seeded: Path, text: str) -> None:
    save_chapter_text(str(seeded), "c1", text)
    lines = [line for line in text.split("\n") if line]

    read = asyncio.run(agent_module.read_chapter_tool(_ctx(seeded, "read"), "c1"))

    assert read["paragraphs"] == lines
    assert read["total"] == len(lines)
    for k, paragraph in enumerate(read["paragraphs"], start=1):
        result = agent_module.propose_text_change_tool(
            _ctx(seeded, f"edit-{k}"), "c1", "replace_range", f"改后的第 {k} 段", "r",
            from_paragraph=k, to_paragraph=k, head=paragraph[:12],
        )
        assert "error" not in result, result
        assert result["item"]["target"]["replace_from"] == result["item"]["target"]["replace_to"] == k
    # The head check really discriminates: paragraph 1's head does not pass as paragraph 2.
    wrong = agent_module.propose_text_change_tool(
        _ctx(seeded, "wrong"), "c1", "replace_range", "x", "r",
        from_paragraph=2, to_paragraph=2, head=read["paragraphs"][0][:12],
    )
    assert wrong["error"] == "invalid_target"


def test_read_chapter_ranges_count_addressable_paragraphs(seeded: Path) -> None:
    save_chapter_text(str(seeded), "c1", SINGLE)

    read = asyncio.run(agent_module.read_chapter_tool(
        _ctx(seeded, "range"), "c1", paragraph_start=1, paragraph_end=3,
    ))

    assert read["paragraphs"] == ["乙：名册第三十七行。", "丙：青绫纸封的信。"]
    assert read["paragraph_range"] == {"start": 1, "end": 3}
    assert read["total"] == 4


def _assert_blocks_tile(text: str) -> None:
    """Every block is a run of whole addressable paragraphs; the runs cover the chapter with no gap or overlap."""
    addressable = _addressable_paragraphs(text)
    covered = 0
    for start, end, block in _paragraph_blocks(text):
        assert start == covered and end > start, repr(text)
        assert block == "\n".join(addressable[start:end]), repr(text)
        # Within the cap, unless a single paragraph is longer than the cap by itself.
        assert len(block) <= SEMANTIC_BLOCK_CHARS or end - start == 1, repr(text)
        covered = end
    assert covered == len(addressable), repr(text)


def test_paragraph_blocks_tile_the_addressable_paragraphs() -> None:
    for length in range(8):
        for letters in itertools.product("a \n", repeat=length):
            _assert_blocks_tile("".join(letters))


def test_paragraph_blocks_pack_up_to_the_cap_without_splitting_a_paragraph() -> None:
    # The 0 is an empty line, not a paragraph: 12 paragraphs. 30 + 150 + 219 plus the two joining
    # newlines is 401, one over the cap, so the first block stops after 150.
    lengths = [30, 150, 219, 1, 399, 400, 401, 12, 1000, 5, 5, 0, 7]
    text = "\n".join("字" * n for n in lengths)
    _assert_blocks_tile(text)
    _assert_blocks_tile(text.replace("\n", "\n\n"))
    blocks = _paragraph_blocks(text)
    # Greedy: the next paragraph would push each block over the cap.
    paragraphs = _addressable_paragraphs(text)
    for _start, end, block in blocks[:-1]:
        assert len(block) + 1 + len(paragraphs[end]) > SEMANTIC_BLOCK_CHARS
    assert [(start, end) for start, end, _ in blocks] == [(0, 2), (2, 4), (4, 5), (5, 6), (6, 7), (7, 8), (8, 9), (9, 12)]


# ~~连同 `find_style_examples`~~：第 2e 步起它不走语义索引（名字表 + 全文检索，`test_style_examples.py`），这里只剩 `search_manuscript` 的 semantic。
@pytest.mark.parametrize("tool_name", ["semantic"])
def test_semantic_hits_are_numbered_like_read_chapter(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, tool_name: str,
) -> None:
    # The blank line is not a paragraph: 甲一 甲二 乙一 乙二 乙三 丙一 are paragraphs 1–6.
    text = "甲一\n甲二\n\n乙一\n乙二\n乙三\n\n丙一"
    work = {"chapters": [{"id": "c1", "title": "章", "text": text}]}
    deps = agent_module.AgentDeps(
        work=work, now_time_id=None, focus={}, package=str(tmp_path / "book"),
        thread_id="t", round_id="r",
    )

    async def fake(*args: Any, **kwargs: Any) -> dict[str, Any]:
        # What the index stores for a block over 乙一–乙三 (read_chapter range 2..5).
        return {"available": True, "stale": False, "hits": [
            {"kind": "chapter", "id": "c1", "field": "text", "score": .9, "excerpt": "乙一\n乙二\n乙三",
             "text": "乙一\n乙二\n乙三", "paragraph_start": 2, "paragraph_end": 5},
        ]}

    monkeypatch.setattr(agent_module, "semantic_search", fake)
    ctx = cast(Any, SimpleNamespace(deps=deps))
    result = agent_module.search_manuscript_tool(ctx, "乙", "semantic")

    hit = result["hits"][0]
    assert (hit["paragraph_no"], hit["read_from"], hit["read_to"]) == (3, 2, 5)
    read = asyncio.run(agent_module.read_chapter_tool(
        ctx, "c1", paragraph_start=hit["read_from"], paragraph_end=hit["read_to"],
    ))
    assert read["paragraphs"] == ["乙一", "乙二", "乙三"]
    assert read["paragraph_range"]["start"] + 1 == hit["paragraph_no"]
