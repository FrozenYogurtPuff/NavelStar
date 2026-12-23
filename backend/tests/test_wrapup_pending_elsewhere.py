"""同一章收尾第二次（单子 WRAPUP 第 4 条）：上一次还没处理的提议要看得到、不重复提。

- **同一条对话**：现有的机制就够——开场「还在待定的提议」那一段每一轮都列着（带 id、哪一类、改的是谁），作者也在同一条对话里看得见那几张卡。
- **换了一条对话**：那两样都看不见。`read_chapter` 回包多一格 `pending_elsewhere`：别的对话里还待处理、动到这一章的提议（目标里写着这一章；设定卡写在这一章的
  故事时间那一刻；新卡的名字在这一章正文里）。一条都没有整格不出。
"""

from __future__ import annotations

import asyncio
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import backend.agent as agent_module
from backend.change_set import list_thread_items, reject_if_pending
from backend.storage import load_work

from .test_locks_ai import _registered

EARLIER = "thread-earlier-wrapup"
NOW = "thread-second-wrapup"


def _ctx(package: Path, thread_id: str) -> Any:
    return cast(Any, SimpleNamespace(deps=agent_module.AgentDeps(
        work=load_work(package), now_time_id="t3", focus={"kind": "chapter", "id": "c3"},
        package=str(package), thread_id=thread_id, round_id=f"round-{thread_id}",
    )))


def _propose(package: Path, thread_id: str, tool: str, **kwargs: Any) -> dict[str, Any]:
    function, _ = _registered()[tool]
    result = function(_ctx(package, thread_id), rationale="测试", **kwargs)
    assert "item" in result, result
    return cast(dict[str, Any], result)


def _read(package: Path, thread_id: str, chapter_id: str = "c3") -> dict[str, Any]:
    function, _ = _registered()["read_chapter"]
    return cast(dict[str, Any], asyncio.run(function(_ctx(package, thread_id), chapter_id)))


def _earlier_wrapup(package: Path) -> None:
    """上一次收尾（另一条对话）留下的：三条动到 c3，三条不动。"""
    _propose(package, EARLIER, "propose_outline", scope="chapter", id="c3", outline="雨夜收到青绫纸私信，南市起火。")
    _propose(package, EARLIER, "propose_card", action="set_description", id="k1", at="t3", description="沈砚：认出青绫纸。")
    _propose(package, EARLIER, "propose_card", action="add", title="伍长")
    # 不动 c3 的：别的章的章纲、别的时刻的描述、正文里没出现的新卡。
    _propose(package, EARLIER, "propose_outline", scope="chapter", id="c2", outline="名册被点。")
    _propose(package, EARLIER, "propose_card", action="set_description", id="k1", at="t2", description="沈砚：看名册。")
    _propose(package, EARLIER, "propose_card", action="add", title="陆九")


def test_another_thread_reading_the_chapter_sees_what_the_earlier_wrapup_left_pending(seeded: Path) -> None:
    _earlier_wrapup(seeded)
    result = _read(seeded, NOW)
    assert result["time"]["id"] == "t3"
    listed = result["pending_elsewhere"]
    assert result["pending_elsewhere_total"] == 3
    assert sorted(one["kind"] for one in listed) == ["card.add", "card.description", "chapter.outline"]
    assert {one["target"] for one in listed} >= {"伍长"}
    assert all(one["thread"] for one in listed)
    assert result["pending_elsewhere_note"] == agent_module.PENDING_ELSEWHERE_NOTE


def test_the_same_thread_sees_them_through_the_existing_mechanism_not_this_field(seeded: Path) -> None:
    _earlier_wrapup(seeded)
    result = _read(seeded, EARLIER)
    assert "pending_elsewhere" not in result
    # 开场那一段列着全部六条（带 id、类、改的是谁）：模型照它认得出哪几样已经提过。
    opening = agent_module._pending_with_ids(load_work(seeded), str(seeded), EARLIER)
    assert opening is not None and opening.count("id：") == 6


def test_nothing_pending_elsewhere_adds_nothing(seeded: Path) -> None:
    assert "pending_elsewhere" not in _read(seeded, NOW)
    _earlier_wrapup(seeded)
    assert "pending_elsewhere" not in _read(seeded, NOW, "c1"), "c1 一条都没动到：整格不出"


def test_a_handled_proposal_drops_out(seeded: Path) -> None:
    _earlier_wrapup(seeded)
    outline = next(item for item in list_thread_items(str(seeded), EARLIER) if item["kind"] == "chapter.outline"
                   and item["target"].get("chapter_id") == "c3")
    assert reject_if_pending(str(seeded), outline["id"])[0] is True
    result = _read(seeded, NOW)
    assert result["pending_elsewhere_total"] == 2
    assert "chapter.outline" not in {one["kind"] for one in result["pending_elsewhere"]}
