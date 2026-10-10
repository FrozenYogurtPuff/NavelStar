"""提议里引用了「清单里还没采纳的新卷 / 新章」时回一句人话（作者 10-05：书里 0 卷 0 章，AI 上一轮提了 `volume.add`「第一卷 · 配角不认命」，
接着想往这一卷里加章、改它的卷纲，回来的却是「找不到目标卷」「找不到这一卷…卷 id 在 list_chapters 回包里」，翻目录也找不到）。

每个按 id 找卷 / 章、找不到就报错的 propose_* 各一条：引用还没采纳的那一条 → 回那句人话（清单第几条、作者还没采纳、下一步怎么做），
**清单不多一条**；那一条被拒了 / 被替换了 → 照旧回原来那句「找不到」。
"""
from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest

import backend.agent as agent_module
from backend import agent_tools
from backend.agent_tools import InvalidTarget
from backend.change_set import list_items, update_status
from backend.storage import create_package, load_work

THREAD, ROUND = "work~pending", "r-pending"
VOLUME_WORDS = "这一卷是清单第 1 条「新建一卷：配角不认命」，作者还没采纳"
CHAPTER_WORDS = "这一章是清单第 1 条「新添一章：夜巡」，作者还没采纳"


def _items(package: Path) -> int:
    return len(list_items(package))


def _new_volume(package: Path) -> str:
    """上一轮提的「新建一卷」，还没采纳。"""
    item = agent_tools.propose_volume(str(package), THREAD, ROUND, "add", None, "配角不认命", "卷纲写在这里", None, "开第一卷")["item"]
    return str(item["payload"]["volumeId"])


def _new_chapter(package: Path) -> str:
    """上一轮提的「新添一章」（不分卷），还没采纳。"""
    item = agent_tools.propose_chapter_add(str(package), THREAD, ROUND, None, None, "夜巡", "", "章纲", "开第一章")["item"]
    return str(item["payload"]["chapterId"])


# 每个工具怎么引用它（`target` 是那个还没采纳的 id）。
VOLUME_CALLS: dict[str, Callable[[str, str], Any]] = {
    "propose_chapter_add · volume_id": lambda pkg, target: agent_tools.propose_chapter_add(
        pkg, THREAD, ROUND, target, None, "雨夜", "", "", "往新卷里加章"),
    "propose_chapter_move · volume_id": lambda pkg, target: agent_tools.propose_chapter_move(
        pkg, THREAD, ROUND, "c1", target, None, "挪进新卷"),
    "propose_volume rename · id": lambda pkg, target: agent_tools.propose_volume(
        pkg, THREAD, ROUND, "rename", target, "新名", None, None, "改名"),
    "propose_volume move · id": lambda pkg, target: agent_tools.propose_volume(
        pkg, THREAD, ROUND, "move", target, None, None, None, "挪"),
    "propose_volume remove · id": lambda pkg, target: agent_tools.propose_volume(
        pkg, THREAD, ROUND, "remove", target, None, None, None, "删"),
    "propose_volume add · after_id": lambda pkg, target: agent_tools.propose_volume(
        pkg, THREAD, ROUND, "add", None, "第二卷", "", target, "排在新卷后面"),
    "propose_volume move · after_id": lambda pkg, target: agent_tools.propose_volume(
        pkg, THREAD, ROUND, "move", "v1", None, None, target, "排在新卷后面"),
    "propose_outline volume · id": lambda pkg, target: agent_tools.propose_outline(
        pkg, THREAD, ROUND, "volume", target, "新卷纲", "改卷纲"),
    "propose_outline chapter（scope 写错）· id": lambda pkg, target: agent_tools.propose_outline(
        pkg, THREAD, ROUND, "chapter", target, "新卷纲", "改卷纲"),
}

CHAPTER_CALLS: dict[str, Callable[[str, str], Any]] = {
    "propose_chapter_rename · chapter_id": lambda pkg, target: agent_tools.propose_chapter_rename(
        pkg, THREAD, ROUND, target, "新章名", "改名"),
    "propose_chapter_remove · chapter_id": lambda pkg, target: agent_tools.propose_chapter_remove(
        pkg, THREAD, ROUND, target, "删"),
    "propose_chapter_split · chapter_id": lambda pkg, target: agent_tools.propose_chapter_split(
        pkg, THREAD, ROUND, target, "雨", "后半", "拆"),
    "propose_chapter_move · chapter_id": lambda pkg, target: agent_tools.propose_chapter_move(
        pkg, THREAD, ROUND, target, None, None, "挪"),
    "propose_chapter_move · after_id": lambda pkg, target: agent_tools.propose_chapter_move(
        pkg, THREAD, ROUND, "c1", None, target, "排在新章后面"),
    "propose_chapter_add · after_id": lambda pkg, target: agent_tools.propose_chapter_add(
        pkg, THREAD, ROUND, None, target, "雨夜", "", "", "排在新章后面"),
    "propose_chapter_merge · chapter_ids": lambda pkg, target: agent_tools.propose_chapter_merge(
        pkg, THREAD, ROUND, ["c8", target], "c8", "合"),
    "propose_outline chapter · id": lambda pkg, target: agent_tools.propose_outline(
        pkg, THREAD, ROUND, "chapter", target, "新章纲", "改章纲"),
    "propose_outline volume（scope 写错）· id": lambda pkg, target: agent_tools.propose_outline(
        pkg, THREAD, ROUND, "volume", target, "新章纲", "改章纲"),
    "propose_text_change · chapter_id": lambda pkg, target: agent_tools.propose_text_change(
        pkg, THREAD, ROUND, target, "", "新的一段", "写正文"),
    "propose_beat_add · chapter_id": lambda pkg, target: agent_tools.propose_beat_add(
        pkg, THREAD, ROUND, target, None, "开场", rationale="加节拍"),
    "propose_text_ref_add · from_chapter_id": lambda pkg, target: agent_tools.propose_text_ref_add(
        pkg, THREAD, ROUND, "n6", target, None, "c1", None, None, "对上"),
}

# 原来那句「找不到」（被拒了 / 被替换了之后照旧回它）。
VOLUME_NOT_FOUND = ("找不到目标卷", "找不到这一卷", "找不到要排在它后面的卷", "找不到这一章")
CHAPTER_NOT_FOUND = ("找不到章节", "落点不在目标卷", "有章不存在", "找不到这一章", "找不到这一卷", "不在书里")


@pytest.mark.parametrize("call", list(VOLUME_CALLS), ids=list(VOLUME_CALLS))
def test_citing_a_new_volume_not_yet_adopted_says_so_and_lists_nothing(seeded: Path, call: str) -> None:
    target = _new_volume(seeded)
    before = _items(seeded)
    with pytest.raises(InvalidTarget) as caught:
        VOLUME_CALLS[call](str(seeded), target)
    message = str(caught.value)
    assert message.startswith(VOLUME_WORDS), message
    assert "propose_volume add 的 outline" in message and "先请作者采纳那一条" in message
    assert _items(seeded) == before


@pytest.mark.parametrize("call", list(CHAPTER_CALLS), ids=list(CHAPTER_CALLS))
def test_citing_a_new_chapter_not_yet_adopted_says_so_and_lists_nothing(seeded: Path, call: str) -> None:
    target = _new_chapter(seeded)
    before = _items(seeded)
    with pytest.raises(InvalidTarget) as caught:
        CHAPTER_CALLS[call](str(seeded), target)
    message = str(caught.value)
    assert message.startswith(CHAPTER_WORDS), message
    assert "propose_chapter add 的 outline、text" in message and "先请作者采纳那一条" in message
    assert _items(seeded) == before


@pytest.mark.parametrize("status", ["rejected", "superseded"])
@pytest.mark.parametrize("call", list(VOLUME_CALLS), ids=list(VOLUME_CALLS))
def test_a_new_volume_the_author_turned_down_is_just_not_found(seeded: Path, call: str, status: str) -> None:
    """被拒了、被别的方案替换了的不算「还没采纳」：照旧回原来那句「找不到」。"""
    target = _new_volume(seeded)
    [item] = [one for one in list_items(seeded) if one["kind"] == "volume.add"]
    update_status(seeded, item["id"], status)
    with pytest.raises(InvalidTarget) as caught:
        VOLUME_CALLS[call](str(seeded), target)
    message = str(caught.value)
    assert "作者还没采纳" not in message
    assert any(words in message for words in VOLUME_NOT_FOUND), message


@pytest.mark.parametrize("status", ["rejected", "superseded"])
@pytest.mark.parametrize("call", list(CHAPTER_CALLS), ids=list(CHAPTER_CALLS))
def test_a_new_chapter_the_author_turned_down_is_just_not_found(seeded: Path, call: str, status: str) -> None:
    target = _new_chapter(seeded)
    [item] = [one for one in list_items(seeded) if one["kind"] == "chapter.add"]
    update_status(seeded, item["id"], status)
    with pytest.raises(InvalidTarget) as caught:
        CHAPTER_CALLS[call](str(seeded), target)
    message = str(caught.value)
    assert "作者还没采纳" not in message
    assert any(words in message for words in CHAPTER_NOT_FOUND), message


# ---------------------------------------------------------------------------
# 空书（作者那本就是 0 卷 0 章）：要一章做目标的工具在 `agent.py` 外壳里先过 `_no_chapters`
# ---------------------------------------------------------------------------


@pytest.fixture
def empty_book(tmp_path: Path) -> Path:
    package = tmp_path / "空书.navelstar"
    create_package(package, {"title": "未命名"})
    return package


def _ctx(package: Path) -> Any:
    deps = agent_module.AgentDeps(work=load_work(package), now_time_id=None, focus={"kind": "work"},
                                  package=str(package), thread_id=THREAD, round_id="r-next")
    return cast(Any, SimpleNamespace(deps=deps))


WRAPPER_CALLS: dict[str, Callable[[Any, str], Any]] = {
    "propose_chapter rename": lambda ctx, target: agent_module.propose_chapter_tool(
        ctx, "rename", id=target, volume_id=None, after_id=None, title="新章名", text=None, outline=None, rationale="改名"),
    "propose_outline chapter": lambda ctx, target: agent_module.propose_outline_tool(ctx, "chapter", target, "新章纲", "改章纲"),
    "propose_chapter_structure split": lambda ctx, target: agent_module.propose_chapter_structure_tool(
        ctx, "split", [target], split_at_text="雨", new_title="后半", keep_id=None, rationale="拆"),
    "propose_beat add": lambda ctx, target: agent_module.propose_beat_tool(
        ctx, "add", id=None, chapter_id=target, after_id=None, title="开场", range_text=None, color=None, tail_following=None, rationale="加节拍"),
    "propose_text_change": lambda ctx, target: agent_module.propose_text_change_tool(
        ctx, target, "insert_after", "新的一段", "写正文", 0, None, None, "", None),
}


@pytest.mark.parametrize("call", list(WRAPPER_CALLS), ids=list(WRAPPER_CALLS))
def test_on_an_empty_book_a_new_chapter_not_yet_adopted_is_named_instead_of_no_chapters(empty_book: Path, call: str) -> None:
    """书里一章都没有、给的 id 正是清单里还没采纳的那一章：说它在清单第几条，而不是「书里还没有章」。"""
    target = _new_chapter(empty_book)
    before = _items(empty_book)
    result = WRAPPER_CALLS[call](_ctx(empty_book), target)
    assert result["error"] == "invalid_target"
    assert result["message"].startswith(CHAPTER_WORDS), result
    assert _items(empty_book) == before


@pytest.mark.parametrize("call", list(WRAPPER_CALLS), ids=list(WRAPPER_CALLS))
def test_on_an_empty_book_a_rejected_new_chapter_still_gets_the_no_chapters_words(empty_book: Path, call: str) -> None:
    target = _new_chapter(empty_book)
    [item] = list_items(empty_book)
    update_status(empty_book, item["id"], "rejected")
    result = WRAPPER_CALLS[call](_ctx(empty_book), target)
    assert result == {"error": "invalid_target", "message": agent_tools.NO_CHAPTERS_MESSAGE}


def test_on_an_empty_book_adding_a_chapter_into_a_new_volume_not_yet_adopted_names_the_volume(empty_book: Path) -> None:
    """作者那本书的真实一步：上一轮提了「新建一卷」，这一轮想往这一卷里加章。"""
    target = _new_volume(empty_book)
    before = _items(empty_book)
    result = agent_module.propose_chapter_tool(_ctx(empty_book), "add", id=None, volume_id=target, after_id=None, title="雨夜", text="", outline="", rationale="往新卷里加章")
    assert result["error"] == "invalid_target"
    assert result["message"].startswith(VOLUME_WORDS), result
    assert _items(empty_book) == before
