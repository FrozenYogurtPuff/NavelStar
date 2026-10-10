"""工具参数校验失败的重试上限（C3 派单第 3 条，10-10）：从 pydantic-ai 默认的 1 放到 `agent.TOOL_RETRIES`（3）。

作者原话：「propose 故事线的时候有时候还是会 max 超过 1 提示错误，疑似有并发问题」。10-09 那两轮模型并行发了五六个
propose_story_line、几个同时缺参数（C1 1.1 治本），第二次回复又有几个没改对，整轮断掉。

计数口径（pydantic-ai 2.34）：按模型的一次回复算，同一次回复里同一个工具失败几次只算一次，只有成功的那一步清零。这里全走
`agent.dispatch` 真入口，模型回话按步写死；一步 = 模型的一次回复。
"""
from __future__ import annotations

import json
import sqlite3
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import pytest
from pydantic_ai.models.function import AgentInfo, DeltaToolCall, FunctionModel

from backend import agent as agent_module
from backend.change_set import list_items

from .conftest import run_agui_dispatch

Call = tuple[str, dict[str, Any]]


def _line(title: str, *, ok: bool = True) -> Call:
    """新增一条故事线；`ok=False` 时漏了 rationale（真必填），参数校验不过。"""
    arguments: dict[str, Any] = {"action": "add", "title": title}
    if ok:
        arguments["rationale"] = "规划要用"
    return ("propose_story_line", arguments)


class _Script:
    """模型按 `steps` 一步一次回复（每步把那几个工具调用一起发出），步数用完回一句话收住；记下每一步之前被打回了几条。"""

    def __init__(self, steps: list[list[Call]]) -> None:
        self.steps = steps
        self.asked = 0
        self.bounced: list[int] = []

    def model(self) -> FunctionModel:
        async def stream(messages: Any, _info: AgentInfo) -> AsyncIterator[Any]:
            self.asked += 1
            self.bounced.append(sum(1 for part in getattr(messages[-1], "parts", [])
                                    if getattr(part, "part_kind", None) == "retry-prompt"))
            if self.asked <= len(self.steps):
                yield {index: DeltaToolCall(name=name, json_args=json.dumps(arguments, ensure_ascii=False),
                                            tool_call_id=f"step{self.asked}-{index}")
                       for index, (name, arguments) in enumerate(self.steps[self.asked - 1])}
                return
            yield "记好了"

        return FunctionModel(stream_function=stream)


def _run(package: Path, monkeypatch: pytest.MonkeyPatch, thread: str, steps: list[list[Call]]) -> tuple[_Script, str]:
    script = _Script(steps)
    monkeypatch.setattr(agent_module, "configured_model", script.model)
    status, stream = run_agui_dispatch(package, thread, f"{thread}-run", "规划第一卷")
    assert status == 200
    return script, stream


@pytest.mark.parametrize("failures", [2, 3])
def test_a_propose_tool_that_fails_validation_then_gets_it_right_keeps_the_round(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, failures: int,
) -> None:
    script, stream = _run(seeded, monkeypatch, f"retry-{failures}",
                          [[_line("感情线", ok=False)]] * failures + [[_line("感情线")]])

    assert "RUN_ERROR" not in stream
    assert script.bounced == [0] + [1] * failures + [0]
    assert [item["kind"] for item in list_items(seeded)] == ["story_line.add"]


def test_the_fourth_failing_reply_in_a_row_ends_the_round_as_before(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture,
) -> None:
    """收在哪：第四次回复还错就抛「exceeded max retries count of 3」，记一行 `agent run failed`、浏览器收到 RUN_ERROR；断掉之前
    已经记进清单的提议留着，这一轮跑出来的消息照样存下（`test_partial_round.py` 那条规矩）。不会再去问模型第五次。"""
    volume = ("propose_volume", {"action": "add", "title": "卷三", "rationale": "规划要用"})
    script, stream = _run(seeded, monkeypatch, "retry-exhausted",
                          [[volume, _line("感情线", ok=False)]] + [[_line("感情线", ok=False)]] * 3)

    assert "RUN_ERROR" in stream
    assert "Tool 'propose_story_line' exceeded max retries count of 3" in stream
    assert script.asked == 4
    assert [item["kind"] for item in list_items(seeded)] == ["volume.add"]
    failures = [record.getMessage() for record in caplog.records if record.getMessage().startswith("agent run failed:")]
    assert len(failures) == 1 and "error=UnexpectedModelBehavior" in failures[0]
    with sqlite3.connect(seeded / "collab.sqlite3") as conn:
        saved = conn.execute(
            "SELECT tool_name FROM tool_call JOIN round ON round.id = tool_call.round_id WHERE round.thread_id=?",
            ("retry-exhausted",),
        ).fetchall()
    assert saved == [("propose_volume",)]


def test_parallel_calls_of_one_tool_count_once_per_reply(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """一次回复里同一个工具并发五次、三次缺参数：只算这一次回复错了一次，不是三次。连着三次回复都有三条错，第四次全改对，
    整轮照样不断，五条都记进去。"""
    wrong = [_line(title, ok=False) for title in ("旧案", "师门", "北衙")]
    right = [_line(title) for title in ("旧案", "师门", "北衙")]
    script, stream = _run(seeded, monkeypatch, "retry-parallel",
                          [[_line("主线二"), _line("感情线"), *wrong], wrong, wrong, right])

    assert "RUN_ERROR" not in stream
    assert script.bounced == [0, 3, 3, 3, 0]
    assert sorted(item["payload"]["title"] for item in list_items(seeded)) == sorted(["主线二", "感情线", "旧案", "师门", "北衙"])


def test_read_tools_get_the_same_budget(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """读工具（read_card 漏了必填的 at）连着错两次回复、第三次对，整轮不断。"""
    script, stream = _run(seeded, monkeypatch, "retry-read", [
        [("read_card", {"id": "k1"})], [("read_card", {"id": "k1"})], [("read_card", {"id": "k1", "at": "now"})],
    ])

    assert "RUN_ERROR" not in stream
    assert script.bounced == [0, 1, 1, 0]


def test_a_misnamed_tool_gets_the_same_budget(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """写错名字（没有这个工具）连着两次回复、第三次写对，整轮不断，记得进去。"""
    misnamed = ("propose_storyline", {"action": "add", "title": "感情线", "rationale": "规划要用"})
    script, stream = _run(seeded, monkeypatch, "retry-misnamed", [[misnamed], [misnamed], [_line("感情线")]])

    assert "RUN_ERROR" not in stream
    assert script.bounced == [0, 1, 1, 0]
    assert [item["kind"] for item in list_items(seeded)] == ["story_line.add"]
