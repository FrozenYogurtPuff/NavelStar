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
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest

from backend import agent as agent_module
from backend.change_set import list_thread_items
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


def _read_ctx(package: Path, thread: str) -> Any:
    """这一轮读过第 1 回的那一份（同真模型：按段号换之前先读过那一章；这一轮没读过的那几段退回，CONTROL 11-03 堵 H1 口子 1）。"""
    context = _ctx(package, thread)
    asyncio.run(agent_module.read_chapter_tool(context, "c1"))
    return context


@pytest.mark.parametrize("text", [SINGLE, BLANK, MIXED], ids=["single-newline", "blank-line", "mixed"])
def test_read_chapter_paragraph_k_is_the_one_replace_range_addresses(seeded: Path, text: str) -> None:
    save_chapter_text(str(seeded), "c1", text)
    lines = [line for line in text.split("\n") if line]

    read = asyncio.run(agent_module.read_chapter_tool(_ctx(seeded, "read"), "c1"))

    # 每一条行首是它的段号 `[k] `（单子 order-be-paragraph-markers）：AI 照它说第几段，不自己数。
    assert read["paragraphs"] == [f"[{k}] {line}" for k, line in enumerate(lines, start=1)]
    assert read["total"] == len(lines)
    for k, paragraph in enumerate(read["paragraphs"], start=1):
        body = paragraph.removeprefix(f"[{k}] ")
        result = agent_module.propose_text_change_tool(
            _read_ctx(seeded, f"edit-{k}"), "c1", "replace_range", f"改后的第 {k} 段", "r",
            from_paragraph=k, to_paragraph=k, head=body[:12],
        )
        assert "error" not in result, result
        assert result["item"]["target"]["replace_from"] == result["item"]["target"]["replace_to"] == k
    # The head check really discriminates: paragraph 1's head does not pass as paragraph 2.
    wrong = agent_module.propose_text_change_tool(
        _ctx(seeded, "wrong"), "c1", "replace_range", "x", "r",
        from_paragraph=2, to_paragraph=2, head=read["paragraphs"][0].removeprefix("[1] ")[:12],
    )
    assert wrong["error"] == "invalid_target"


def test_read_chapter_ranges_count_addressable_paragraphs(seeded: Path) -> None:
    save_chapter_text(str(seeded), "c1", SINGLE)

    read = asyncio.run(agent_module.read_chapter_tool(
        _ctx(seeded, "range"), "c1", paragraph_start=1, paragraph_end=3,
    ))

    assert read["paragraphs"] == ["[2] 乙：名册第三十七行。", "[3] 丙：青绫纸封的信。"]
    assert read["paragraph_range"] == {"start": 1, "end": 3}
    assert read["total"] == 4


# ~~`_paragraph_blocks` 的两条（块首尾相接不重不漏、贪心装到上限不切开一段）和 `test_semantic_hits_are_numbered_like_read_chapter`~~：
# 第 2f 步删了嵌入模型（作者 10-26），语义索引的块切法和按意思找跟着删了。可寻址段落那几条照旧。




# ---------------------------------------------------------------------------
# 行首段号标记 `[N] `（作者 10-27「现在文章标注的段落数和实际上高亮的对不上」，单子 order-be-paragraph-markers）：AI 照它说第几段，不自己数；
# 标记不是正文，抄进 `head` 的先摘掉，写进 `new_text` / 新章正文的退回。夹具是编的正文。
# ---------------------------------------------------------------------------

LONG = [f"第{number}段，巡夜的灯笼在檐下晃了一晃。" for number in range(1, 81)]


def test_read_chapter_from_paragraph_start_11_begins_with_paragraph_12(seeded: Path) -> None:
    """`paragraph_start` 是 0 起的下标，行首是那一章里的真段号：从下标 11 读起，第一条是 `[12] `。刀：不加 `paragraph_start` 的偏移 → 红。"""
    save_chapter_text(str(seeded), "c1", "\n".join(LONG))

    read = asyncio.run(agent_module.read_chapter_tool(_ctx(seeded, "offset"), "c1", paragraph_start=11, paragraph_end=14))

    assert read["paragraphs"] == [f"[12] {LONG[11]}", f"[13] {LONG[12]}", f"[14] {LONG[13]}"]
    assert read["paragraph_range"] == {"start": 11, "end": 14} and read["total"] == 80


def test_numbers_follow_the_overlay_when_an_insert_is_pending(seeded: Path) -> None:
    """这条对话里第 2 段后面插着两段还没采纳的：叠完那一份第 3、4 段是新写的，书里第 3 段成了第 5 段。从下标 3 读起，第一条是 `[4]` 新写的乙，
    接着是 `[5]` 书里的第 3 段。别的对话没叠，照书的段号。"""
    save_chapter_text(str(seeded), "c1", "\n".join(LONG[:6]))
    recorded = agent_module.propose_text_change_tool(
        _ctx(seeded, "overlay"), "c1", "insert_after", "新写的甲。\n新写的乙。", "r", after_paragraph=2, head=LONG[1][:12],
    )
    assert "error" not in recorded, recorded

    read = asyncio.run(agent_module.read_chapter_tool(_ctx(seeded, "overlay"), "c1", paragraph_start=3, paragraph_end=6))
    other = asyncio.run(agent_module.read_chapter_tool(_ctx(seeded, "other"), "c1", paragraph_start=3, paragraph_end=6))

    assert read["paragraphs"] == ["[4] 新写的乙。", f"[5] {LONG[2]}", f"[6] {LONG[3]}"] and read["total"] == 8
    assert other["paragraphs"] == [f"[4] {LONG[3]}", f"[5] {LONG[4]}", f"[6] {LONG[5]}"] and other["total"] == 6


def test_a_head_copied_with_its_marker_still_matches(seeded: Path) -> None:
    """AI 把 read_chapter 那一条连行首的 `[76] ` 一起抄进 `head`（抄 12 个字为止，或者标记后面再抄满 12 个字）：先摘掉再比，照样对上。
    摘完是别的段的开头、或者摘完什么都不剩的，照旧退回。刀：`head` 不摘标记 → 前两次红。"""
    save_chapter_text(str(seeded), "c1", "\n".join(LONG))
    read = asyncio.run(agent_module.read_chapter_tool(_ctx(seeded, "head"), "c1", paragraph_start=75, paragraph_end=76))
    (line,) = read["paragraphs"]
    assert line.startswith("[76] ")

    for k, head in enumerate((line[:12], "[76] " + LONG[75][:12])):
        result = agent_module.propose_text_change_tool(
            _read_ctx(seeded, f"head-{k}"), "c1", "replace_range", "改过的第七十六段。", "r", from_paragraph=76, to_paragraph=76, head=head,
        )
        assert "error" not in result, (head, result)
        assert result["item"]["target"]["replace_from"] == 76
    for head in ("[76] " + LONG[74][:12], "[76] "):
        wrong = agent_module.propose_text_change_tool(
            _ctx(seeded, "head-wrong"), "c1", "replace_range", "改过的第七十六段。", "r", from_paragraph=76, to_paragraph=76, head=head,
        )
        assert wrong["error"] == "invalid_target", (head, wrong)


def test_new_text_with_a_marker_line_is_sent_back(seeded: Path) -> None:
    """`new_text` 里哪一行以 `[数字] ` 开头（照着 read_chapter 连段号一起抄了）：不记，退回那一句，说清是第几行、是段号标记、去掉再提。
    行中间的方括号、方括号里不是数字的照旧记。刀：拿掉 `new_text` 那一道 → 红。"""
    save_chapter_text(str(seeded), "c1", "\n".join(LONG[:4]))

    refused = agent_module.propose_text_change_tool(
        _ctx(seeded, "marked"), "c1", "insert_after", "新写的一段。\n[3] 抄进来的第三段。", "r", after_paragraph=2, head=LONG[1][:12],
    )
    kept = agent_module.propose_text_change_tool(
        _ctx(seeded, "plain"), "c1", "insert_after", "帖子里写着 [3] 楼。\n[注] 不是段号。", "r", after_paragraph=2, head=LONG[1][:12],
    )

    assert refused["error"] == "invalid_target", refused
    assert "第 2 行" in refused["message"] and "段号标记" in refused["message"] and "去掉标记再提" in refused["message"]
    assert list_thread_items(seeded, "marked") == []
    assert "error" not in kept, kept



def test_exact_text_copied_with_its_markers_is_found_after_stripping(seeded: Path) -> None:
    """replace_exact 的 `exact_text` 照 read_chapter 连 `[76] ` 一起抄（单子 order-be-small-bundle-1028）：每一行摘掉开头那一个再找，提议照常记下，
    锚点不带标记；抄了两段、两行都带标记的也一样。摘完还是找不到的照旧退回。刀：不摘 → 前两次红。"""
    save_chapter_text(str(seeded), "c1", "\n".join(LONG))
    one = "[76] " + LONG[75][:10]
    two = f"[76] {LONG[75]}\n[77] {LONG[76][:6]}"

    for k, exact in enumerate((one, two)):
        result = agent_module.propose_text_change_tool(
            _ctx(seeded, f"exact-{k}"), "c1", "replace_exact", "改过的一句。", "r", exact_text=exact,
        )
        assert "error" not in result, (exact, result)
        assert result["item"]["target"]["anchor"] == "\n".join(line.split("] ", 1)[1] for line in exact.split("\n"))
    missing = agent_module.propose_text_change_tool(
        _ctx(seeded, "exact-missing"), "c1", "replace_exact", "改过的一句。", "r", exact_text="[76] 书里没有的一句。",
    )
    assert missing["error"] == "invalid_target" and "没有这段原文" in missing["message"], missing


def test_exact_text_that_really_starts_with_a_bracket_number_is_taken_as_written(seeded: Path) -> None:
    """书里本来就有以 `[3] ` 开头的一行（论坛帖的楼层号）：AI 照原文抄，原样恰好一处就是它，不摘——摘了只换后半截，`[3] ` 留在书里。
    连 read_chapter 自己的标记一起抄的（`[2] [3] …`），只摘加上去的那一个。"""
    line = "[3] 三楼说灯笼是白纸的。"
    save_chapter_text(str(seeded), "c1", f"楼主发了帖。\n{line}\n帖子沉了。")

    for k, exact in enumerate((line, f"[2] {line}")):
        result = agent_module.propose_text_change_tool(
            _ctx(seeded, f"forum-{k}"), "c1", "replace_exact", "三楼说灯笼是青绫纸糊的。", "r", exact_text=exact,
        )
        assert "error" not in result, (exact, result)
        assert result["item"]["target"]["anchor"] == line

def test_a_new_chapter_whose_text_carries_markers_is_sent_back(seeded: Path) -> None:
    """新一章的正文也是进书的字：哪几行以段号标记开头就退回，不记。"""
    refused = agent_module.propose_chapter_tool(
        _ctx(seeded, "chapter"), "add", title="夜巡", text="[1] 第一段。\n[2] 第二段。", rationale="r",
    )

    assert refused["error"] == "invalid_target", refused
    assert "第 1 行、第 2 行" in refused["message"] and "段号标记" in refused["message"]
    assert list_thread_items(seeded, "chapter") == []
