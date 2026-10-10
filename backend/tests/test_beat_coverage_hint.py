"""给一章划节拍，节拍之间别留空隙、从章首铺到章尾（作者 09-27：「AI提议有可能会有空缺，可以微调提示词
让它上下之间不要留空隙，从开始到结尾占满」）。

提示词说做法；提了范围之后，工具返回里再提醒一句这一章还空着 / 重叠的段落，让模型自己补。段号和
read_chapter 给模型看的是同一套（`_addressable_paragraphs`）。
"""
from __future__ import annotations

import asyncio
import copy
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest

from backend import agent as agent_module
from backend.agent_tools import _addressable_paragraphs, _paragraph_spans
from backend.storage import create_package, load_work, sample_seed

THREE = "甲段。\n乙段。\n丙段。"
WHOLE_CHAPTER = "相邻两个节拍首尾相接，中间不留没有归属的段落；第一个节拍从这一章第一段开始，最后一个到这一章最后一段结束。"
HINT = "提醒：连同这一章已有的节拍和本轮已经提的，"


def _book(tmp_path: Path, beats: list[dict[str, Any]]) -> Path:
    seed = copy.deepcopy(sample_seed())
    chapter = next(c for c in seed["chapters"] if c["id"] == "c1")
    template = chapter["beats"][0]
    chapter["text"] = THREE
    chapter["beats"] = [{**template, **beat, "position": index} for index, beat in enumerate(beats)]
    package = tmp_path / "beats.navelstar"
    create_package(package, seed)
    return package


def _ctx(package: Path, round_id: str = "r") -> Any:
    deps = agent_module.AgentDeps(
        work=load_work(package), now_time_id="t3", focus={}, package=str(package),
        thread_id="beat-thread", round_id=round_id,
    )
    return cast(Any, SimpleNamespace(deps=deps))


def _add(ctx: Any, title: str, range_text: str | None) -> dict[str, Any]:
    return agent_module.propose_beat_tool(ctx, "add", id=None, chapter_id="c1", after_id=None, title=title, range_text=range_text, color=None, tail_following=None, rationale="划节拍")


def test_system_prompt_and_propose_beat_say_beats_cover_the_whole_chapter() -> None:
    agent_module._agent = None
    agent = agent_module._get_agent()
    assert WHOLE_CHAPTER in agent._system_prompts[0]
    schema = agent._function_toolset.tools["propose_beat"].tool_def.parameters_json_schema
    assert WHOLE_CHAPTER in schema["properties"]["range_text"]["description"]


@pytest.mark.parametrize("text", [THREE, "甲\n\n乙\n \n丙", "\n甲\n乙", "甲😀段\n乙"])
def test_paragraph_spans_are_the_paragraphs_read_chapter_numbers(text: str) -> None:
    units = text.encode("utf-16-le")
    shown = [units[start * 2:end * 2].decode("utf-16-le") for start, end in _paragraph_spans(text)]
    assert shown == _addressable_paragraphs(text)


def test_a_gap_between_two_proposed_beats_is_named(tmp_path: Path) -> None:
    ctx = _ctx(_book(tmp_path, []))
    first = _add(ctx, "开场", "甲段。")
    assert first["message"] == f"已记入清单第 1 条。{HINT}第 2–3 段还空着，没有归进任何节拍。"
    second = _add(ctx, "收尾", "丙段。")
    assert second["message"] == f"已记入清单第 2 条。{HINT}第 2 段还空着，没有归进任何节拍。"


def test_no_reminder_once_the_chapter_is_covered(tmp_path: Path) -> None:
    ctx = _ctx(_book(tmp_path, []))
    _add(ctx, "开场", "甲段。")
    covered = _add(ctx, "后半", "乙段。\n丙段。")
    assert covered["message"] == "已记入清单第 2 条"


def test_overlap_between_proposed_beats_is_named(tmp_path: Path) -> None:
    ctx = _ctx(_book(tmp_path, []))
    _add(ctx, "开场", "甲段。\n乙段。")
    overlapping = _add(ctx, "后半", "乙段。\n丙段。")
    assert overlapping["message"] == f"已记入清单第 2 条。{HINT}第 2 段同时在「开场」「后半」里。"


def test_existing_beats_count_and_a_beat_without_range_stays_quiet(tmp_path: Path) -> None:
    ctx = _ctx(_book(tmp_path, [{"id": "b1", "title": "开场", "range": {"start": 0, "end": 3}}]))
    assert _add(ctx, "没标范围", None)["message"] == "已记入清单第 1 条"
    tail = _add(ctx, "收尾", "丙段。")
    assert tail["message"] == f"已记入清单第 2 条。{HINT}第 2 段还空着，没有归进任何节拍。"


def test_set_range_and_remove_in_this_round_are_counted(tmp_path: Path) -> None:
    beats = [
        {"id": "k1", "title": "开场", "range": {"start": 0, "end": 3}},
        {"id": "k2", "title": "中段", "range": {"start": 4, "end": 7}},
        {"id": "k3", "title": "收尾", "range": {"start": 8, "end": 11}},
    ]
    ctx = _ctx(_book(tmp_path, beats))
    # 只是提了删、还没采纳时，k2 的范围照旧挡着别的节拍（现有的重叠检查只看已有节拍），所以这里不去扩 k1。
    removed = agent_module.propose_beat_tool(ctx, "remove", id="k2", chapter_id=None, after_id=None, title=None, range_text=None, color=None, tail_following=None, rationale="并掉")
    assert removed["message"] == f"已记入清单第 1 条。{HINT}第 2 段还空着，没有归进任何节拍。"
    cleared = agent_module.propose_beat_tool(ctx, "set_range", id="k3", chapter_id=None, after_id=None, title=None, range_text=None, color=None, tail_following=None, rationale="清掉范围")
    assert cleared["message"] == f"已记入清单第 2 条。{HINT}第 2–3 段还空着，没有归进任何节拍。"


def test_read_chapter_says_which_paragraphs_existing_beats_leave_open(tmp_path: Path) -> None:
    package = _book(tmp_path, [{"id": "b1", "title": "开场", "range": {"start": 0, "end": 3}}])
    read = asyncio.run(agent_module.read_chapter_tool(_ctx(package), "c1"))
    assert read["beat_coverage"] == "已有节拍盖到第 1 段；第 2–3 段还空着，没有归进任何节拍。"
    empty = _book(tmp_path / "empty", [])
    assert asyncio.run(agent_module.read_chapter_tool(_ctx(empty), "c1"))["beat_coverage"] is None


def test_no_reminder_when_no_beat_in_the_chapter_has_a_range_left(tmp_path: Path) -> None:
    # 删掉这一章唯一标了范围的节拍：那是把节拍清空，不是划出了空隙，不提醒。
    ctx = _ctx(_book(tmp_path, [{"id": "k1", "title": "开场", "range": {"start": 0, "end": 3}}]))
    removed = agent_module.propose_beat_tool(ctx, "remove", id="k1", chapter_id=None, after_id=None, title=None, range_text=None, color=None, tail_following=None, rationale="重划")
    assert removed["message"] == "已记入清单第 1 条"
