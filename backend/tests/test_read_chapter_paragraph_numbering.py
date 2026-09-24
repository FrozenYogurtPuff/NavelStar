"""The paragraph the model reads as No. k is the paragraph it edits as No. k.

The author's book separates paragraphs with a single newline. `read_chapter`
used the search chunker (`_paragraphs`, blank lines) and answered `total: 1`
for every chapter, while `propose_text_change` addresses single-newline
paragraphs (`_addressable_paragraphs`, contracts/manuscript-paragraph-cases.json).
The search index keeps its chunks; what the model is shown is renumbered.
"""
from __future__ import annotations

import asyncio
import itertools
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest

from backend import agent as agent_module
from backend.agent_tools import _addressable_paragraphs, _paragraphs, _search_chunk_spans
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


def test_search_chunk_spans_tile_the_addressable_paragraphs() -> None:
    """Every search chunk maps onto a run of addressable paragraphs, with no gap or overlap."""
    for length in range(8):
        for letters in itertools.product("a \n", repeat=length):
            text = "".join(letters)
            spans = _search_chunk_spans(text)
            assert len(spans) == len(_paragraphs(text)), repr(text)
            addressable = _addressable_paragraphs(text)
            joined: list[str] = []
            for (start, end), chunk in zip(spans, _paragraphs(text), strict=True):
                assert start == len(joined), repr(text)
                assert addressable[start:end] == _addressable_paragraphs(chunk), repr(text)
                joined.extend(addressable[start:end])
            assert joined == addressable, repr(text)


@pytest.mark.parametrize("tool_name", ["semantic", "style"])
def test_semantic_hits_are_numbered_like_read_chapter(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, tool_name: str,
) -> None:
    text = "甲一\n甲二\n\n乙一\n乙二\n乙三\n\n丙一"
    work = {"chapters": [{"id": "c1", "title": "章", "text": text}]}
    deps = agent_module.AgentDeps(
        work=work, now_time_id=None, focus={}, package=str(tmp_path / "book"),
        thread_id="t", round_id="r",
    )

    async def fake(*args: Any, **kwargs: Any) -> dict[str, Any]:
        # The index stores blank-line chunks; this hit is the middle chunk.
        return {"available": True, "stale": False, "hits": [
            {"kind": "chapter", "id": "c1", "field": "text", "score": .9, "excerpt": "乙一\n乙二\n乙三"},
        ]}

    monkeypatch.setattr(agent_module, "semantic_search", fake)
    ctx = cast(Any, SimpleNamespace(deps=deps))
    if tool_name == "semantic":
        result = agent_module.search_manuscript_tool(ctx, "乙", "semantic")
    else:
        result = agent_module.find_style_examples_tool(ctx, "乙")

    hit = result["hits"][0]
    assert (hit["paragraph_start"], hit["paragraph_end"]) == (2, 5)
    read = asyncio.run(agent_module.read_chapter_tool(
        ctx, "c1", paragraph_start=hit["paragraph_start"], paragraph_end=hit["paragraph_end"],
    ))
    assert read["paragraphs"] == ["乙一", "乙二", "乙三"]
