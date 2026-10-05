"""读的那几个工具碰到还没采纳的新章 / 新卷 id 也回人话（CONTROL 10-05：AI 刚提了新章，下一步最常做的就是 `read_chapter` 去看它；回「找不到」
它会以为没提成，再提一遍，清单里就多一条重复的）。

每个按章 / 卷 id 读、找不到就回错的读工具：引用还没采纳的那一条 → 那一句（清单第几条、作者还没采纳、读不到、内容就是你提的那一条、不用再提一遍）；
那一条被拒了 / 被替换了 → 照旧回原来那句。书里一章都没有时（作者那本）挡在前面的 `_no_chapters` 也一样认。
"""
from __future__ import annotations

import asyncio
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest

import backend.agent as agent_module
from backend import agent_tools
from backend.agent_tools import NO_CHAPTERS_MESSAGE
from backend.change_set import list_items, update_status
from backend.storage import create_package, load_work

THREAD = "work~pending-reads"
CHAPTER_WORDS = "这一章是清单第 1 条「新添一章：夜巡」，作者还没采纳，书里还没有它，"
VOLUME_WORDS = "这一卷是清单第 1 条「新建一卷：配角不认命」，作者还没采纳，书里还没有它，"
NOT_AGAIN = "不用再提一遍"


@pytest.fixture
def empty_book(tmp_path: Path) -> Path:
    package = tmp_path / "空书.navelstar"
    create_package(package, {"title": "未命名"})
    return package


def _new_chapter(package: Path) -> str:
    item = agent_tools.propose_chapter_add(str(package), THREAD, "r1", None, None, "夜巡", "正文", "章纲", "开第一章")["item"]
    return str(item["payload"]["chapterId"])


def _new_volume(package: Path) -> str:
    item = agent_tools.propose_volume(str(package), THREAD, "r1", "add", None, "配角不认命", "卷纲", None, "开第一卷")["item"]
    return str(item["payload"]["volumeId"])


def _turn_down(package: Path, kind: str, status: str = "rejected") -> None:
    [item] = [one for one in list_items(package) if one["kind"] == kind]
    update_status(package, item["id"], status)


def _ctx(package: Path) -> Any:
    deps = agent_module.AgentDeps(work=load_work(package), now_time_id=None, focus={"kind": "work"},
                                  package=str(package), thread_id=THREAD, round_id="r2")
    return cast(Any, SimpleNamespace(deps=deps))


def _read_chapter(package: Path, chapter_id: str) -> dict[str, Any]:
    return cast(dict[str, Any], asyncio.run(agent_module.read_chapter_tool(_ctx(package), chapter_id)))


def _check_draft(package: Path, chapter_id: str) -> dict[str, Any]:
    return cast(dict[str, Any], agent_module.check_draft_tool(_ctx(package), chapter_id, "雨落到第三更。"))


def _context_list(package: Path, chapter_id: str) -> dict[str, Any]:
    return cast(dict[str, Any], agent_module.read_context_list_tool(_ctx(package), chapter_id))


def _list_chapters(package: Path, volume_id: str) -> dict[str, Any]:
    return cast(dict[str, Any], agent_module.list_chapters_tool(_ctx(package), volume_id))


# 读章那三个：(怎么读, 回包里说话的那一格, 被拒之后原来那句的开头——有章的书 / 空书)
CHAPTER_READS = {
    "read_chapter": (_read_chapter, "message", "查不到：章节「", NO_CHAPTERS_MESSAGE),
    "check_draft": (_check_draft, "reason", "找不到章「", NO_CHAPTERS_MESSAGE),
    "read_context_list": (_context_list, "message", "查不到：章节「", NO_CHAPTERS_MESSAGE),
}


@pytest.mark.parametrize("book", ["seeded", "empty_book"])
@pytest.mark.parametrize("tool", list(CHAPTER_READS))
def test_reading_a_new_chapter_not_yet_adopted_says_it_is_in_the_list(request: pytest.FixtureRequest, book: str, tool: str) -> None:
    package = cast(Path, request.getfixturevalue(book))
    target = _new_chapter(package)
    before = len(list_items(package))
    read, field, _, _ = CHAPTER_READS[tool]
    result = read(package, target)
    assert result["found"] is False
    assert result[field].startswith(CHAPTER_WORDS), result
    assert NOT_AGAIN in result[field]
    assert len(list_items(package)) == before


@pytest.mark.parametrize("status", ["rejected", "superseded"])
@pytest.mark.parametrize("book", ["seeded", "empty_book"])
@pytest.mark.parametrize("tool", list(CHAPTER_READS))
def test_reading_a_new_chapter_the_author_turned_down_is_just_not_found(
    request: pytest.FixtureRequest, book: str, tool: str, status: str,
) -> None:
    package = cast(Path, request.getfixturevalue(book))
    target = _new_chapter(package)
    _turn_down(package, "chapter.add", status)
    read, field, on_book, on_empty = CHAPTER_READS[tool]
    result = read(package, target)
    assert result["found"] is False
    assert "作者还没采纳" not in result[field]
    if book == "seeded":
        assert result[field].startswith(on_book), result
    else:
        assert result[field] == on_empty, result


@pytest.mark.parametrize("book", ["seeded", "empty_book"])
@pytest.mark.parametrize("tool", ["read_chapter", "read_context_list"])
def test_the_two_reads_that_take_a_chapter_title_also_know_the_new_chapters_title(
    request: pytest.FixtureRequest, book: str, tool: str,
) -> None:
    """`read_chapter`、`read_context_list` 的参数说明「给不出 id 时可以给准确的章名」：给提议里写的章名也认得出。空书上 `read_chapter`
    走的是外壳里 `_no_chapters` 那一道，那一道也得认章名。"""
    package = cast(Path, request.getfixturevalue(book))
    _new_chapter(package)
    read, field, _, _ = CHAPTER_READS[tool]
    assert read(package, "夜巡")[field].startswith(CHAPTER_WORDS)


@pytest.mark.parametrize("book", ["seeded", "empty_book"])
def test_listing_the_chapters_of_a_new_volume_not_yet_adopted_says_it_is_in_the_list(request: pytest.FixtureRequest, book: str) -> None:
    package = cast(Path, request.getfixturevalue(book))
    target = _new_volume(package)
    result = _list_chapters(package, target)
    assert result["error"] == "invalid_target"
    assert result["message"].startswith(VOLUME_WORDS + "列不出它的章"), result
    assert NOT_AGAIN in result["message"]


@pytest.mark.parametrize("status", ["rejected", "superseded"])
@pytest.mark.parametrize("book", ["seeded", "empty_book"])
def test_listing_a_new_volume_the_author_turned_down_is_just_not_found(request: pytest.FixtureRequest, book: str, status: str) -> None:
    package = cast(Path, request.getfixturevalue(book))
    target = _new_volume(package)
    _turn_down(package, "volume.add", status)
    assert _list_chapters(package, target) == {
        "error": "invalid_target", "message": f"没有 id 为 {target} 的卷；不传 volume_id 可以列全书目录。",
    }


def test_looking_for_a_pending_entry_never_creates_a_change_list(tmp_path: Path) -> None:
    """查「是不是还没采纳的那一条」只读：这本书连协作库都还没有时回「不是」，不在那个路径上生出目录和 `collab.sqlite3`。"""
    nowhere = tmp_path / "没有这本书"
    assert agent_tools.pending_add(str(nowhere), "chapter", "c-new") is None
    assert agent_tools.pending_add(str(nowhere), "volume", "v-new") is None
    assert not nowhere.exists()
