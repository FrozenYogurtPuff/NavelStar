"""AI 照抄「N 字，已省」时不执行、不记、让它重写（单 33 第一步返修 b，作者 11-11「ab都补」，EXP-BATCH20）。

瘦身以后（`history_pointers._short_args`）历史里 AI 自己以前调用的长参数换成「812 字，已省」；模型把它照抄进新的调用，就会记成一条内容是这句话的
提议。所有工具共用的入口（`agent._before_tool`，pydantic-ai 的 `before_tool_execute`）查模型发来的原样参数：任何一格字符串整格是这种记号
（嵌在 list / dict 里的也查）→ 不执行、不记，回一条重试提示（`agent.SLIM_MARK_RETRY`）。

都走产品入口（`run_agui_dispatch`），模型是脚本：每一次被问都记下它收到的最后一条消息里的重试提示，作者那一侧看真路由的变更清单。
"""
from __future__ import annotations

import json
import sqlite3
from collections.abc import AsyncIterator
from contextlib import closing
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic_ai.messages import ModelRequest, RetryPromptPart
from pydantic_ai.models.function import DeltaToolCall, FunctionModel

import backend.agent as agent_module
from backend import history_pointers
from backend.app import create_app
from backend.tests.conftest import run_agui_dispatch

T = "slim-mark-thread"
WHY = "先补一句她回头的动作，后面那段对话才接得上。"


class _Script:
    """一轮一份脚本：第 i 次被问照第 i 步走（一组工具调用，或一句话收尾）；每一次被问都记下上一步工具那一侧回来的重试提示（`retries`）。"""

    def __init__(self, steps: list[Any]) -> None:
        self.steps = steps
        self.retries: list[list[str]] = []

    def model(self, *_args: Any) -> FunctionModel:
        turn = 0

        async def stream(messages: Any, _info: Any) -> AsyncIterator[Any]:
            nonlocal turn
            last = messages[-1]
            self.retries.append([str(part.content) for part in last.parts if isinstance(part, RetryPromptPart)]
                                if isinstance(last, ModelRequest) else [])
            step = self.steps[turn] if turn < len(self.steps) else "好的。"
            turn += 1
            if isinstance(step, str):
                yield step
                return
            yield {index: DeltaToolCall(name=name, json_args=json.dumps(args, ensure_ascii=False), tool_call_id=f"call-{turn}-{index}")
                   for index, (name, args) in enumerate(step)}

        return FunctionModel(stream_function=stream)


def _run(package: Path, monkeypatch: pytest.MonkeyPatch, steps: list[Any]) -> _Script:
    script = _Script(steps)
    monkeypatch.setattr(agent_module, "configured_model", script.model)
    status, body = run_agui_dispatch(package, T, "run-1", "第一章开头补一句")
    assert status == 200, body
    return script


def _items(package: Path) -> list[dict[str, Any]]:
    client = TestClient(create_app(package))
    [round_] = client.get(f"/agent/threads/{T}").json()["rounds"]
    return client.get(f"/change-sets/{round_['id']}/items").json()


def _insert(new_text: str, rationale: str = WHY) -> tuple[str, dict[str, Any]]:
    return ("propose_text_change", {"chapter_id": "c1", "action": "insert_after", "after_paragraph": 0, "head": "", "new_text": new_text,
                                    "rationale": rationale})


def test_a_copied_mark_in_the_new_text_is_not_recorded_and_the_model_is_asked_to_write_it_out(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """判据：模型发 propose_text_change，正文一格是「500 字，已省」→ 不记提议、模型收到那条重试提示（说是哪一格）；它接着写出完整内容 → 记的是
    完整的那一条。变异点：去掉检查（照记一条内容是「500 字，已省」的提议）。"""
    script = _run(seeded, monkeypatch, [[_insert("500 字，已省")], [_insert("她回头看了一眼门口。")], "提了。"])
    assert script.retries[1] == [f"new_text：{agent_module.SLIM_MARK_RETRY}"]
    assert _ran(seeded) == ["propose_text_change"]  # 只有写出完整内容的那一次执行了
    [item] = _items(seeded)
    assert item["payload"]["text"] == "她回头看了一眼门口。"
    assert "已省" not in json.dumps(item, ensure_ascii=False)


def test_the_words_inside_ordinary_text_are_recorded_as_usual(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """判据：正常正文里出现「已省」两个字（「这一段已省去细节」）、理由里写着「500 字」→ 照常记，模型没收到重试提示。"""
    text = "这一段已省去细节，只留她回头那一下。"
    script = _run(seeded, monkeypatch, [[_insert(text, "原来那段 500 字，已省去一半。")], "提了。"])
    assert script.retries[1] == []
    assert _ran(seeded) == ["propose_text_change"]
    [item] = _items(seeded)
    assert item["payload"]["text"] == text


def test_a_read_tool_and_a_nested_field_are_refused_too(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """判据：读工具（不记提议的）参数整格是记号也拦（读到的不会是它要的）；嵌在 list 里的一格（offer_directions 的某个 note）也拦；照抄时改了空格、
    逗号的也认。变异点：去掉检查。"""
    script = _run(seeded, monkeypatch, [
        [("search_manuscript", {"query": " 812字,已省 "})],
        [("offer_directions", {"directions": [{"id": "d1", "title": "收得更冷", "note": "少写心理"},
                                              {"id": "d2", "title": "放出火气", "note": "300 字，已省"}]})],
        "好的。"])
    assert script.retries[1] == [f"query：{agent_module.SLIM_MARK_RETRY}"]
    assert script.retries[2] == [f"directions[1].note：{agent_module.SLIM_MARK_RETRY}"]
    assert _ran(seeded) == []  # 两个都没执行：工具身子里那一笔 `AgentDeps.call` 一条都没记


def _ran(package: Path) -> list[str]:
    with closing(sqlite3.connect(package / "collab.sqlite3")) as conn:
        return [name for (name,) in conn.execute("SELECT tool_name FROM tool_call ORDER BY rowid")]


@pytest.mark.parametrize(("text", "mark"), [
    pytest.param("812 字，已省", True, id="as-written"), pytest.param("812字，已省", True, id="no-space"),
    pytest.param("  812 字,已省\n", True, id="padded-ascii-comma"), pytest.param(f"40 {history_pointers.SLIM_ARG_NOTE}", True, id="the-constant"),
    pytest.param("这一段已省去细节", False, id="words-in-text"), pytest.param("812 字，已省去一半", False, id="mark-then-more"),
    pytest.param("字，已省", False, id="no-number"), pytest.param("约 812 字，已省", False, id="words-then-mark"),
])
def test_what_counts_as_the_mark(text: str, mark: bool) -> None:
    assert history_pointers.is_slim_mark(text) is mark


def test_the_system_prompt_says_the_marks_are_abbreviations() -> None:
    """系统提示里有一句说明历史里的「N 字，已省」「已处理的提议｜……」是程序做的缩写（先告诉它，少走一趟重试）。变异点：那一句去掉。"""
    agent_module._agent = None
    prompt = "\n".join(agent_module._get_agent()._system_prompts)
    assert f"「N 字，已省」、处理完的提议回包写着「{history_pointers.SLIM_LINE_HEAD}｜……」，是程序省略的标记" in prompt
    assert "别把标记抄进参数" in prompt
