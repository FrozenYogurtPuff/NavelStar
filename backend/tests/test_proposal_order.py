"""同一次回复里的多个提议，清单顺序 = AI 写出来的顺序。

作者 09-27：「明明现在节拍的proposal第一条是铺垫：教室里的战力争论。为什么这条反而会变成live mode队列中的
第三条？」——pydantic-ai 把一次回复里的工具调用并发执行，`append_item` 的写锁谁先抢到谁拿小号，
position 成了抢锁顺序。写清单的 propose_* 标成 `sequential=True`：pydantic-ai 让它们各自单独跑、
按回复里的先后一个接一个；只读工具夹在中间照样并行。
"""
from __future__ import annotations

import json
import sqlite3
import threading
from pathlib import Path
from typing import Any

import pytest
from pydantic_ai.models.function import DeltaToolCall, FunctionModel

import backend.agent as agent_module

from .conftest import run_agui_dispatch

TITLES = [f"节拍{index}" for index in range(6)]


def _propose(index: int) -> DeltaToolCall:
    return DeltaToolCall(
        name="propose_beat",
        json_args=json.dumps({
            "action": "add", "id": None, "chapter_id": "c1", "after_id": None, "title": TITLES[index],
            "range_text": None, "color": None, "tail_following": None, "rationale": "按先后提",
        }, ensure_ascii=False),
        tool_call_id=f"beat-{index}",
    )


def test_proposals_in_one_reply_land_in_the_order_the_model_wrote_them(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    # 第 0 个故意慢：等后面五个都记进清单（最多等 1 秒）再记。并发执行时它排到最后；
    # 按先后逐个执行时后面五个还没开始，它等满 1 秒照样第一个记。
    real = agent_module.propose_beat_add
    others_done = threading.Event()
    lock = threading.Lock()
    finished: list[str] = []

    def slow_first(package: str, thread_id: str, round_id: str, chapter_id: str, after_id: Any, title: str, *rest: Any) -> Any:
        if title == TITLES[0]:
            others_done.wait(1.0)
        result = real(package, thread_id, round_id, chapter_id, after_id, title, *rest)
        with lock:
            finished.append(title)
            if len([t for t in finished if t != TITLES[0]]) == len(TITLES) - 1:
                others_done.set()
        return result

    turn = 0

    async def stream_function(_messages: Any, _agent_info: Any):
        nonlocal turn
        turn += 1
        if turn == 1:
            yield {index: _propose(index) for index in range(len(TITLES))}
        else:
            yield "六个节拍按先后记好了"

    monkeypatch.setattr(agent_module, "propose_beat_add", slow_first)
    monkeypatch.setattr(agent_module, "configured_model", lambda: FunctionModel(stream_function=stream_function))
    status, stream = run_agui_dispatch(seeded, "order-thread", "order-run", "把这一章的节拍按先后提出来")
    assert status == 200 and "RUN_FINISHED" in stream
    conn = sqlite3.connect(seeded / "collab.sqlite3")
    try:
        rows = conn.execute("SELECT position, payload_json FROM change_item ORDER BY position").fetchall()
    finally:
        conn.close()
    assert [(position, json.loads(payload)["title"]) for position, payload in rows] == list(enumerate(TITLES))


def test_every_proposal_tool_runs_alone_and_no_other_tool_does() -> None:
    agent_module._agent = None
    tools = agent_module._get_agent()._function_toolset.tools
    proposals = {name for name in tools if name.startswith("propose_")}
    # ~~15~~：10-15 G 单加了 propose_note（笔记、笔记文件夹），同样 sequential；~~16~~：D 单加了 propose_card_category（设定卡的分类）；
    # ~~17~~：F 单加了 propose_work_title（改书名）。
    assert len(proposals) == 18
    # 另加 decide_proposals（照作者的话采纳 / 拒绝之前的提议，作者 10-11）：它不记清单，但要当栅栏——同一次回复里排在它后面的工具等它
    # 回来（采纳写进作品之后）才跑（`test_decide_proposals.py` 录过一次先后）。别的读工具照旧并排跑。
    # 起草交接单（`draft_handoff`，作者 10-26 再改）：存交接单，同样 sequential。
    assert {name for name, tool in tools.items() if tool.sequential} == proposals | {"decide_proposals", "draft_handoff"}


def test_read_tools_in_one_reply_still_run_side_by_side(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # 两个只读调用在同一个栅栏上碰头：并行才碰得上；被串行化的话第一个等满超时、栅栏坏掉。
    real = agent_module.read_writing_rules
    meet = threading.Barrier(2, timeout=5)
    outcomes: list[str] = []

    def side_by_side(work: Any, at: Any, *rest: Any) -> Any:
        try:
            meet.wait()
            outcomes.append("met")
        except threading.BrokenBarrierError:
            outcomes.append("alone")
        return real(work, at, *rest)

    turn = 0

    async def stream_function(_messages: Any, _agent_info: Any):
        nonlocal turn
        turn += 1
        if turn == 1:
            yield {
                0: DeltaToolCall(name="read_writing_rules", json_args="{}", tool_call_id="rules-a"),
                1: DeltaToolCall(name="read_writing_rules", json_args="{}", tool_call_id="rules-b"),
            }
        else:
            yield "读完了"

    monkeypatch.setattr(agent_module, "read_writing_rules", side_by_side)
    monkeypatch.setattr(agent_module, "configured_model", lambda: FunctionModel(stream_function=stream_function))
    status, stream = run_agui_dispatch(seeded, "read-thread", "read-run", "先读守则")
    assert status == 200 and "RUN_FINISHED" in stream
    assert outcomes == ["met", "met"]
