"""模型一次回复并行调几个工具、参数片段交错着流回来，整轮不能断（作者 10-21 转来另一位用户的包：协作栏反复报「这一轮没有说完：Cannot send
'TOOL_CALL_ARGS' event: No active tool call found with ID 'call_…'. Start a tool call with 'TOOL_CALL_START' first.」）。

那一轮是 `gemini-4-argon` 走第三方中转（openai 协议），第一步一口气并行调 5 个工具（4 个 `read_skill`、1 个 `list_chapters`）；存下的
`messages_json` 是齐的，坏的是流给前端的那一串：pydantic-ai 同一时刻只开一块，下一个调用一开始就给上一个发 `TOOL_CALL_END`，中转交错着发的
参数片段落在那个 END 后面，前端 `@ag-ui/client` 的校验不许。修在 `backend/agent.py` 的 `_failure_logging_adapter`：END 压到这一次回复流完。

这里收下整串事件，按 `@ag-ui/client` 的校验逐条过（`agui_client_verdict`，照抄它的规则、错误原话），参数按 id 拼回来比：

- 产品入口（`agent.dispatch` → `FailureLoggingAdapter`），`FunctionModel` 交错流两个、三个、五个；
- 不交错的几种，事件和改之前逐条一样（`UNCHANGED`，改之前在 da14f8c 上录的）；工具调用后面同一次回复里还有别的块的，只挪 END；
- 出错的那一轮：压着的 END 在 RUN_ERROR 之前发，RUN_ERROR 之后什么都不发；
- 真的 OpenAI 模型类、真的 `POST /agent/chat`：本机起一个 OpenAI 兼容的 SSE 服务，照中转那样交错发 `tool_calls[i]`。
"""
from __future__ import annotations

import json
import sqlite3
import threading
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic_ai.messages import ModelMessagesTypeAdapter, ModelResponse
from pydantic_ai.models.function import DeltaThinkingPart, DeltaToolCall, FunctionModel

import backend.agent as agent_module
import backend.settings as settings_module
from backend.app import create_app

from .conftest import run_agui_dispatch

THREAD = "interleaved-thread"


def agui_client_verdict(events: list[dict[str, Any]]) -> str | None:
    """`@ag-ui/client`（0.0.58，`frontend/node_modules/@ag-ui/client/dist/index.mjs` 里的 `verifyEvents`）对这一串的判决：第一处不合规的那一句
    原样回（前端「这一轮没有说完：」后面接的就是它），全合规回 `None`。规则逐条照抄：第一个必须是 RUN_STARTED；RUN_ERROR 之后什么都不收；
    RUN_FINISHED 之后只收新的 RUN_STARTED / RUN_ERROR；字、工具调用、步骤按 id 记「进行中」——CONTENT / ARGS / END 要它在进行中，START 不许它已在
    进行中；RUN_FINISHED 时三样都不许还开着；思考（THINKING_*）同理。几个工具调用同时进行中是许的。"""
    texts: set[str] = set()
    tools: set[str] = set()
    steps: set[str] = set()
    first = True
    started = finished = errored = False
    thinking = thinking_message = False
    for event in events:
        kind = event["type"]
        if errored:
            return f"Cannot send event type '{kind}': The run has already errored with 'RUN_ERROR'. No further events can be sent."
        if finished and kind not in ("RUN_ERROR", "RUN_STARTED"):
            return f"Cannot send event type '{kind}': The run has already finished with 'RUN_FINISHED'. Start a new run with 'RUN_STARTED'."
        if first:
            first = False
            if kind not in ("RUN_STARTED", "RUN_ERROR"):
                return "First event must be 'RUN_STARTED'"
        elif kind == "RUN_STARTED":
            if started and not finished:
                return ("Cannot send 'RUN_STARTED' while a run is still active. The previous run must be finished with 'RUN_FINISHED' "
                        "before starting a new run.")
            if finished:
                texts.clear()
                tools.clear()
                steps.clear()
                thinking = thinking_message = finished = errored = False
        if kind == "TEXT_MESSAGE_START":
            if event["messageId"] in texts:
                return (f"Cannot send 'TEXT_MESSAGE_START' event: A text message with ID '{event['messageId']}' is already in progress. "
                        "Complete it with 'TEXT_MESSAGE_END' first.")
            texts.add(event["messageId"])
        elif kind == "TEXT_MESSAGE_CONTENT":
            if event["messageId"] not in texts:
                return (f"Cannot send 'TEXT_MESSAGE_CONTENT' event: No active text message found with ID '{event['messageId']}'. "
                        "Start a text message with 'TEXT_MESSAGE_START' first.")
        elif kind == "TEXT_MESSAGE_END":
            if event["messageId"] not in texts:
                return (f"Cannot send 'TEXT_MESSAGE_END' event: No active text message found with ID '{event['messageId']}'. "
                        "A 'TEXT_MESSAGE_START' event must be sent first.")
            texts.discard(event["messageId"])
        elif kind == "TOOL_CALL_START":
            if event["toolCallId"] in tools:
                return (f"Cannot send 'TOOL_CALL_START' event: A tool call with ID '{event['toolCallId']}' is already in progress. "
                        "Complete it with 'TOOL_CALL_END' first.")
            tools.add(event["toolCallId"])
        elif kind == "TOOL_CALL_ARGS":
            if event["toolCallId"] not in tools:
                return (f"Cannot send 'TOOL_CALL_ARGS' event: No active tool call found with ID '{event['toolCallId']}'. "
                        "Start a tool call with 'TOOL_CALL_START' first.")
        elif kind == "TOOL_CALL_END":
            if event["toolCallId"] not in tools:
                return (f"Cannot send 'TOOL_CALL_END' event: No active tool call found with ID '{event['toolCallId']}'. "
                        "A 'TOOL_CALL_START' event must be sent first.")
            tools.discard(event["toolCallId"])
        elif kind == "STEP_STARTED":
            if event["stepName"] in steps:
                return f"Step \"{event['stepName']}\" is already active for 'STEP_STARTED'"
            steps.add(event["stepName"])
        elif kind == "STEP_FINISHED":
            if event["stepName"] not in steps:
                return f"Cannot send 'STEP_FINISHED' for step \"{event['stepName']}\" that was not started"
            steps.discard(event["stepName"])
        elif kind == "RUN_STARTED":
            started = True
        elif kind == "RUN_FINISHED":
            if steps:
                return f"Cannot send 'RUN_FINISHED' while steps are still active: {', '.join(steps)}"
            if texts:
                return f"Cannot send 'RUN_FINISHED' while text messages are still active: {', '.join(texts)}"
            if tools:
                return f"Cannot send 'RUN_FINISHED' while tool calls are still active: {', '.join(tools)}"
            finished = True
        elif kind == "RUN_ERROR":
            errored = True
        elif kind == "THINKING_START":
            if thinking:
                return "Cannot send 'THINKING_START' event: A thinking step is already in progress. End it with 'THINKING_END' first."
            thinking = True
        elif kind == "THINKING_END":
            if not thinking:
                return "Cannot send 'THINKING_END' event: No active thinking step found. A 'THINKING_START' event must be sent first."
            thinking = False
        elif kind == "THINKING_TEXT_MESSAGE_START":
            if not thinking:
                return ("Cannot send 'THINKING_TEXT_MESSAGE_START' event: A thinking step is not in progress. Create one with "
                        "'THINKING_START' first.")
            if thinking_message:
                return ("Cannot send 'THINKING_TEXT_MESSAGE_START' event: A thinking message is already in progress. Complete it with "
                        "'THINKING_TEXT_MESSAGE_END' first.")
            thinking_message = True
        elif kind == "THINKING_TEXT_MESSAGE_CONTENT":
            if not thinking_message:
                return ("Cannot send 'THINKING_TEXT_MESSAGE_CONTENT' event: No active thinking message found. Start a message with "
                        "'THINKING_TEXT_MESSAGE_START' first.")
        elif kind == "THINKING_TEXT_MESSAGE_END":
            if not thinking_message:
                return ("Cannot send 'THINKING_TEXT_MESSAGE_END' event: No active thinking message found. A 'THINKING_TEXT_MESSAGE_START' "
                        "event must be sent first.")
            thinking_message = False
    return None


def test_the_verdict_catches_what_the_client_rejected() -> None:
    """自证：那一位用户屏幕上的那一句，照抄的校验原话说得出来；几个同时开着它不拦。"""
    run = [{"type": "RUN_STARTED"}]
    late_args = [*run, {"type": "TOOL_CALL_START", "toolCallId": "a"}, {"type": "TOOL_CALL_END", "toolCallId": "a"},
                 {"type": "TOOL_CALL_START", "toolCallId": "b"}, {"type": "TOOL_CALL_ARGS", "toolCallId": "a"}]
    assert agui_client_verdict(late_args) == ("Cannot send 'TOOL_CALL_ARGS' event: No active tool call found with ID 'a'. "
                                              "Start a tool call with 'TOOL_CALL_START' first.")
    open_together = [*run, {"type": "TOOL_CALL_START", "toolCallId": "a"}, {"type": "TOOL_CALL_START", "toolCallId": "b"},
                     {"type": "TOOL_CALL_ARGS", "toolCallId": "a"}, {"type": "TOOL_CALL_ARGS", "toolCallId": "b"},
                     {"type": "TOOL_CALL_END", "toolCallId": "a"}, {"type": "TOOL_CALL_END", "toolCallId": "b"}, {"type": "RUN_FINISHED"}]
    assert agui_client_verdict(open_together) is None
    never_ended = [*run, {"type": "TOOL_CALL_START", "toolCallId": "a"}, {"type": "RUN_FINISHED"}]
    assert agui_client_verdict(never_ended) == "Cannot send 'RUN_FINISHED' while tool calls are still active: a"
    after_error = [*run, {"type": "RUN_ERROR"}, {"type": "CUSTOM"}]
    assert agui_client_verdict(after_error) == ("Cannot send event type 'CUSTOM': The run has already errored with 'RUN_ERROR'. "
                                                "No further events can be sent.")


def _events(stream: str) -> list[dict[str, Any]]:
    return [json.loads(line[len("data: "):]) for line in stream.splitlines() if line.startswith("data: ")]


def _shape(events: list[dict[str, Any]]) -> list[str]:
    """一串事件写成逐条的一行：类型、工具调用 id、参数片段、字（原样，不加引号）；消息 id 按头一次出现换成 m1、m2……（每次跑都是新生成的）；时间戳不比。"""
    ids: dict[str, str] = {}

    def message(value: str) -> str:
        return ids.setdefault(value, f"m{len(ids) + 1}")

    out = []
    for event in events:
        kind = event["type"]
        if kind.startswith("TEXT_MESSAGE"):
            out.append(f"{kind} {message(event['messageId'])}" + (f" {event['delta']}" if "delta" in event else ""))
        elif kind == "TOOL_CALL_START":
            out.append(f"{kind} {event['toolCallId']} {event['toolCallName']} parent={message(event['parentMessageId'])}")
        elif kind == "TOOL_CALL_ARGS":
            out.append(f"{kind} {event['toolCallId']} {event['delta']}")
        elif kind in ("TOOL_CALL_END", "TOOL_CALL_RESULT"):
            out.append(f"{kind} {event['toolCallId']}")
        elif kind == "CUSTOM":
            out.append(f"{kind} {event['name']}")
        elif kind.startswith("REASONING"):
            out.append(kind + (f" {event['delta']}" if "delta" in event else ""))
        else:
            out.append(kind)
    return out


def _assembled(events: list[dict[str, Any]]) -> dict[str, tuple[str, str]]:
    """前端那样按 id 把参数片段拼回去：tool_call_id → (工具名, 拼好的参数)。"""
    calls: dict[str, tuple[str, str]] = {}
    for event in events:
        if event["type"] == "TOOL_CALL_START":
            calls[event["toolCallId"]] = (event["toolCallName"], "")
        elif event["type"] == "TOOL_CALL_ARGS":
            name, args = calls[event["toolCallId"]]
            calls[event["toolCallId"]] = (name, args + event["delta"])
    return calls


def _count(events: list[dict[str, Any]], kind: str, call_id: str) -> int:
    return sum(1 for event in events if event["type"] == kind and event.get("toolCallId") == call_id)


def _split(text: str, pieces: int) -> list[str]:
    size = -(-len(text) // pieces)
    return [text[at:at + size] for at in range(0, len(text), size)]


Call = tuple[str, str, dict[str, Any]]

TWO: list[Call] = [("call_A", "read_skill", {"skill": "审稿"}), ("call_B", "read_skill", {"skill": "开篇"})]
THREE: list[Call] = [("call_A", "read_skill", {"skill": "审稿"}), ("call_B", "list_chapters", {"offset": 0, "limit": 20}),
                     ("call_C", "read_skill", {"skill": "章纲", "path": "refs/例子.md"})]
# 出事那一轮的样子：4 个 read_skill、1 个 list_chapters；id 照那位用户报错里那种写法。
FIVE: list[Call] = [("call_fc7c5dec42e54cd88142f98b95355385", "read_skill", {"skill": "审稿"}),
                    ("call_0b1d6f3c9a2e4e5f8a7b6c5d4e3f2a1b", "read_skill", {"skill": "开篇"}),
                    ("call_9e8d7c6b5a4f4e3d2c1b0a9f8e7d6c5b", "read_skill", {"skill": "章纲"}),
                    ("call_1a2b3c4d5e6f4a7b8c9d0e1f2a3b4c5d", "read_skill", {"skill": "拆书"}),
                    ("call_5f4e3d2c1b0a4f9e8d7c6b5a4f3e2d1c", "list_chapters", {"offset": 0, "limit": 50})]


def _interleaved(calls: list[Call], pieces: int, order: list[int] | None = None) -> list[dict[int, DeltaToolCall]]:
    """先把每一个调用都开起来（名字、id、参数的头一截），再一截一截轮着发后面的参数：0、1、2、0、1、2……（`order` 给了就照它轮）。"""
    fragments = [_split(json.dumps(args, ensure_ascii=False), pieces) for _, _, args in calls]
    out: list[dict[int, DeltaToolCall]] = [
        {index: DeltaToolCall(name=name, json_args=fragments[index][0], tool_call_id=call_id)}
        for index, (call_id, name, _) in enumerate(calls)
    ]
    for at in range(1, pieces):
        for index in order or range(len(calls)):
            if at < len(fragments[index]):
                out.append({index: DeltaToolCall(json_args=fragments[index][at])})
    return out


def _round(package: Path, monkeypatch: pytest.MonkeyPatch, steps: list[list[Any]]) -> list[dict[str, Any]]:
    """产品入口跑一轮：模型第 N 次被问时把 `steps[N-1]` 逐块吐出来（`Exception` 就地抛）。回收到的整串事件。"""
    turn = 0

    async def stream(_messages: Any, _info: Any):
        nonlocal turn
        turn += 1
        for piece in steps[min(turn, len(steps)) - 1]:
            if isinstance(piece, Exception):
                raise piece
            yield piece

    monkeypatch.setattr(agent_module, "configured_model", lambda: FunctionModel(stream_function=stream))
    status, streamed = run_agui_dispatch(package, THREAD, "run-1", "先看看技能和目录")
    assert status == 200, streamed
    return _events(streamed)


def _stored_calls(package: Path) -> tuple[list[tuple[str, str, dict[str, Any]]], list[tuple[str, dict[str, Any]]]]:
    """库里存下的：`messages_json` 里每一个工具调用 (id, 名字, 参数)，`tool_call` 表每一行 (名字, 参数)。"""
    conn = sqlite3.connect(package / "collab.sqlite3")
    try:
        [(raw, round_id)] = conn.execute("SELECT messages_json, id FROM round WHERE thread_id=?", (THREAD,)).fetchall()
        rows = conn.execute("SELECT tool_name, arguments_json FROM tool_call WHERE round_id=? ORDER BY id", (round_id,)).fetchall()
    finally:
        conn.close()
    messages = ModelMessagesTypeAdapter.validate_json(raw)
    parts = [(part.tool_call_id, part.tool_name, part.args_as_dict()) for message in messages if isinstance(message, ModelResponse)
             for part in message.parts if part.part_kind == "tool-call"]
    return parts, [(name, json.loads(args)) for name, args in rows]


@pytest.mark.parametrize(("calls", "pieces", "order"), [
    pytest.param(TWO, 2, None, id="two"),
    pytest.param(THREE, 3, None, id="three"),
    pytest.param(FIVE, 4, [4, 2, 0, 3, 1], id="five-like-the-report"),
])
def test_interleaved_parallel_calls_pass_the_client_verifier_and_reassemble(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, calls: list[Call], pieces: int, order: list[int] | None,
) -> None:
    events = _round(seeded, monkeypatch, [_interleaved(calls, pieces, order), ["都看过了。"]])
    # 变异点：END 不压（照 pydantic-ai 原样发），这里是「Cannot send 'TOOL_CALL_ARGS' event: No active tool call found with ID 'call_…'」；
    # 压了不补发，这里是「Cannot send 'RUN_FINISHED' while tool calls are still active: …」。
    assert agui_client_verdict(events) is None
    kinds = [event["type"] for event in events]
    assert "RUN_ERROR" not in kinds and kinds[-1] == "RUN_FINISHED"
    for call_id, _, _ in calls:
        assert (_count(events, "TOOL_CALL_START", call_id), _count(events, "TOOL_CALL_END", call_id)) == (1, 1), call_id
        assert _count(events, "TOOL_CALL_RESULT", call_id) == 1, call_id
    assembled = _assembled(events)
    assert {call_id: (name, json.loads(args)) for call_id, (name, args) in assembled.items()} == {
        call_id: (name, args) for call_id, name, args in calls
    }
    # 工具都在 END 之后才跑：每一个调用的 END 都在头一个 TOOL_CALL_RESULT 前面。
    first_result = kinds.index("TOOL_CALL_RESULT")
    assert all(at < first_result for at, event in enumerate(events) if event["type"] == "TOOL_CALL_END")
    # 存进库的那一份照旧：参数齐、一个不少。
    parts, rows = _stored_calls(seeded)
    assert parts == [(call_id, name, args) for call_id, name, args in calls]
    assert sorted(name for name, _ in rows) == sorted(name for _, name, _ in calls)
    for name, args in rows:
        assert any(name == expected_name and all(args.get(key) == value for key, value in expected.items())
                   for _, expected_name, expected in calls), (name, args)


def _call(call_id: str, name: str, args: str) -> DeltaToolCall:
    return DeltaToolCall(name=name, json_args=args, tool_call_id=call_id)


# 不交错的几种。`UNCHANGED` 是改之前（da14f8c）录下的整串，改之后逐条一样：一次回复里工具调用就是最后一块的，END 本来就在这次回复的末尾。
NOT_INTERLEAVED: dict[str, list[list[Any]]] = {
    "text_then_one_call": [["先看一下。", {0: _call("call_A", "read_skill", '{"skill": "x"}')}], ["好了"]],
    "one_call_alone": [[{0: _call("call_A", "list_chapters", "{}")}], ["好了"]],
    "thinking_then_call": [[{0: DeltaThinkingPart(content="想一想")}, {1: _call("call_A", "read_skill", '{"skill": "x"}')}], ["好了"]],
    "two_steps": [[{0: _call("call_A", "read_skill", '{"skill": "x"}')}], [{0: _call("call_B", "list_chapters", "{}")}], ["好了"]],
    "parallel_not_interleaved": [[{0: _call("call_A", "read_skill", '{"skill": ')}, {0: DeltaToolCall(json_args='"x"}')},
                                  {1: _call("call_B", "read_skill", '{"skill": ')}, {1: DeltaToolCall(json_args='"y"}')}], ["好了"]],
    "call_then_text": [[{0: _call("call_A", "read_skill", '{"skill": "x"}')}, "顺手说一句。"], ["好了"]],
}

UNCHANGED: dict[str, list[str]] = {
    "text_then_one_call": [
        "RUN_STARTED",
        "CUSTOM navelstar.round_live",
        "TEXT_MESSAGE_START m1",
        "TEXT_MESSAGE_CONTENT m1 先看一下。",
        "TEXT_MESSAGE_END m1",
        "TOOL_CALL_START call_A read_skill parent=m1",
        'TOOL_CALL_ARGS call_A {"skill": "x"}',
        "TOOL_CALL_END call_A",
        "CUSTOM navelstar.round_live",
        "TOOL_CALL_RESULT call_A",
        "TEXT_MESSAGE_START m2",
        "TEXT_MESSAGE_CONTENT m2 好了",
        "TEXT_MESSAGE_END m2",
        "CUSTOM navelstar.round_live",
        "RUN_FINISHED",
    ],
    "one_call_alone": [
        "RUN_STARTED",
        "CUSTOM navelstar.round_live",
        "TEXT_MESSAGE_START m1",
        "TEXT_MESSAGE_END m1",
        "TOOL_CALL_START call_A list_chapters parent=m1",
        "TOOL_CALL_ARGS call_A {}",
        "TOOL_CALL_END call_A",
        "CUSTOM navelstar.round_live",
        "TOOL_CALL_RESULT call_A",
        "TEXT_MESSAGE_START m2",
        "TEXT_MESSAGE_CONTENT m2 好了",
        "TEXT_MESSAGE_END m2",
        "CUSTOM navelstar.round_live",
        "RUN_FINISHED",
    ],
    "thinking_then_call": [
        "RUN_STARTED",
        "CUSTOM navelstar.round_live",
        "REASONING_START",
        "REASONING_MESSAGE_START",
        "REASONING_MESSAGE_CONTENT 想一想",
        "REASONING_MESSAGE_END",
        "REASONING_END",
        "TEXT_MESSAGE_START m1",
        "TEXT_MESSAGE_END m1",
        "TOOL_CALL_START call_A read_skill parent=m1",
        'TOOL_CALL_ARGS call_A {"skill": "x"}',
        "TOOL_CALL_END call_A",
        "CUSTOM navelstar.round_live",
        "TOOL_CALL_RESULT call_A",
        "TEXT_MESSAGE_START m2",
        "TEXT_MESSAGE_CONTENT m2 好了",
        "TEXT_MESSAGE_END m2",
        "CUSTOM navelstar.round_live",
        "RUN_FINISHED",
    ],
    "two_steps": [
        "RUN_STARTED",
        "CUSTOM navelstar.round_live",
        "TEXT_MESSAGE_START m1",
        "TEXT_MESSAGE_END m1",
        "TOOL_CALL_START call_A read_skill parent=m1",
        'TOOL_CALL_ARGS call_A {"skill": "x"}',
        "TOOL_CALL_END call_A",
        "CUSTOM navelstar.round_live",
        "TOOL_CALL_RESULT call_A",
        "TEXT_MESSAGE_START m2",
        "TEXT_MESSAGE_END m2",
        "TOOL_CALL_START call_B list_chapters parent=m2",
        "TOOL_CALL_ARGS call_B {}",
        "TOOL_CALL_END call_B",
        "CUSTOM navelstar.round_live",
        "TOOL_CALL_RESULT call_B",
        "TEXT_MESSAGE_START m3",
        "TEXT_MESSAGE_CONTENT m3 好了",
        "TEXT_MESSAGE_END m3",
        "CUSTOM navelstar.round_live",
        "RUN_FINISHED",
    ],
}

# 工具调用后面同一次回复里还有别的块：(改之前在 da14f8c 上录的, 改之后)。改之前 END 紧跟在它最后一截参数后面，改之后挪到这次回复最后一块
# 收尾的那一下（最后一块是字的，在那段字的 END 前面）；别的一条不动。下一块开始那一刻说不出前一个调用还有没有片段要来，这一挪省不掉。
MOVED_END: dict[str, tuple[list[str], list[str]]] = {
    "parallel_not_interleaved": ([
        "RUN_STARTED",
        "CUSTOM navelstar.round_live",
        "TEXT_MESSAGE_START m1",
        "TEXT_MESSAGE_END m1",
        "TOOL_CALL_START call_A read_skill parent=m1",
        'TOOL_CALL_ARGS call_A {"skill": ',
        'TOOL_CALL_ARGS call_A "x"}',
        "TOOL_CALL_END call_A",
        "TOOL_CALL_START call_B read_skill parent=m1",
        'TOOL_CALL_ARGS call_B {"skill": ',
        'TOOL_CALL_ARGS call_B "y"}',
        "TOOL_CALL_END call_B",
        "CUSTOM navelstar.round_live",
        "TOOL_CALL_RESULT call_A",
        "TOOL_CALL_RESULT call_B",
        "TEXT_MESSAGE_START m2",
        "TEXT_MESSAGE_CONTENT m2 好了",
        "TEXT_MESSAGE_END m2",
        "CUSTOM navelstar.round_live",
        "RUN_FINISHED",
    ], [
        "RUN_STARTED",
        "CUSTOM navelstar.round_live",
        "TEXT_MESSAGE_START m1",
        "TEXT_MESSAGE_END m1",
        "TOOL_CALL_START call_A read_skill parent=m1",
        'TOOL_CALL_ARGS call_A {"skill": ',
        'TOOL_CALL_ARGS call_A "x"}',
        "TOOL_CALL_START call_B read_skill parent=m1",
        'TOOL_CALL_ARGS call_B {"skill": ',
        'TOOL_CALL_ARGS call_B "y"}',
        "TOOL_CALL_END call_A",
        "TOOL_CALL_END call_B",
        "CUSTOM navelstar.round_live",
        "TOOL_CALL_RESULT call_A",
        "TOOL_CALL_RESULT call_B",
        "TEXT_MESSAGE_START m2",
        "TEXT_MESSAGE_CONTENT m2 好了",
        "TEXT_MESSAGE_END m2",
        "CUSTOM navelstar.round_live",
        "RUN_FINISHED",
    ]),
    "call_then_text": ([
        "RUN_STARTED",
        "CUSTOM navelstar.round_live",
        "TEXT_MESSAGE_START m1",
        "TEXT_MESSAGE_END m1",
        "TOOL_CALL_START call_A read_skill parent=m1",
        'TOOL_CALL_ARGS call_A {"skill": "x"}',
        "TOOL_CALL_END call_A",
        "TEXT_MESSAGE_START m2",
        "TEXT_MESSAGE_CONTENT m2 顺手说一句。",
        "TEXT_MESSAGE_END m2",
        "CUSTOM navelstar.round_live",
        "TOOL_CALL_RESULT call_A",
        "TEXT_MESSAGE_START m3",
        "TEXT_MESSAGE_CONTENT m3 好了",
        "TEXT_MESSAGE_END m3",
        "CUSTOM navelstar.round_live",
        "RUN_FINISHED",
    ], [
        "RUN_STARTED",
        "CUSTOM navelstar.round_live",
        "TEXT_MESSAGE_START m1",
        "TEXT_MESSAGE_END m1",
        "TOOL_CALL_START call_A read_skill parent=m1",
        'TOOL_CALL_ARGS call_A {"skill": "x"}',
        "TEXT_MESSAGE_START m2",
        "TEXT_MESSAGE_CONTENT m2 顺手说一句。",
        "TOOL_CALL_END call_A",
        "TEXT_MESSAGE_END m2",
        "CUSTOM navelstar.round_live",
        "TOOL_CALL_RESULT call_A",
        "TEXT_MESSAGE_START m3",
        "TEXT_MESSAGE_CONTENT m3 好了",
        "TEXT_MESSAGE_END m3",
        "CUSTOM navelstar.round_live",
        "RUN_FINISHED",
    ]),
}


def _results_in_order(shape: list[str]) -> list[str]:
    """挨着的几条 `TOOL_CALL_RESULT` 按 id 排：并行的几个工具同时跑，谁的结果先回来不定（同 `test_partial_round.py`），不是这里要比的。"""
    out: list[str] = []
    run: list[str] = []
    for line in [*shape, ""]:
        if line.startswith("TOOL_CALL_RESULT "):
            run.append(line)
            continue
        out.extend(sorted(run))
        run = []
        if line:
            out.append(line)
    return out


@pytest.mark.parametrize("name", list(NOT_INTERLEAVED))
def test_without_interleaving_only_an_end_that_is_not_last_moves(seeded: Path, monkeypatch: pytest.MonkeyPatch, name: str) -> None:
    events = _round(seeded, monkeypatch, NOT_INTERLEAVED[name])
    assert agui_client_verdict(events) is None
    shape = _results_in_order(_shape(events))
    if name in UNCHANGED:
        assert shape == UNCHANGED[name]
    else:
        before, after = MOVED_END[name]
        assert shape == after
        # 同一批事件，只是 END 的位置不同。
        assert sorted(before) == sorted(after)
        assert [one for one in before if not one.startswith("TOOL_CALL_END")] == [one for one in after if not one.startswith("TOOL_CALL_END")]


def test_an_error_mid_reply_closes_the_held_calls_before_run_error(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """交错着流到一半，模型那一头断了：压着的 END 都在 RUN_ERROR 之前发出去（不然界面上那几个调用一直「进行中」），RUN_ERROR 之后一条都不发
    （`@ag-ui/client` 不收，前端报的就成了校验那一句，不是真出错的那一句）。"""
    steps = _interleaved(TWO, 2)
    events = _round(seeded, monkeypatch, [[*steps[:3], RuntimeError("中转断了")]])
    assert agui_client_verdict(events) is None
    kinds = [event["type"] for event in events]
    assert kinds[-1] == "RUN_ERROR"
    assert "中转断了" in events[-1]["message"]
    for call_id, _, _ in TWO:
        assert (_count(events, "TOOL_CALL_START", call_id), _count(events, "TOOL_CALL_END", call_id)) == (1, 1), call_id


def _starts_end_once(events: list[dict[str, Any]]) -> None:
    for call_id in [event["toolCallId"] for event in events if event["type"] == "TOOL_CALL_START"]:
        assert (_count(events, "TOOL_CALL_START", call_id), _count(events, "TOOL_CALL_END", call_id)) == (1, 1), call_id


def test_a_reply_whose_last_part_gets_no_end_still_closes_its_calls_before_running_them(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """兜底一：这一次回复的最后一块是内置工具的回包，模型那一层不给它发 PartEnd，压着的 END 等不到「最后一块」那一下——转去调工具那一下发：
    工具调用的 END 在它自己的结果前面（工具是 END 之后才跑的）。"""
    from pydantic_ai.messages import NativeToolCallPart, NativeToolReturnPart

    steps: list[list[Any]] = [[{0: _call("call_A", "read_skill", '{"skill": "审稿"}')},
                              {1: NativeToolCallPart(tool_name="web_search", args={"query": "x"}, tool_call_id="native_1", provider_name="function")},
                              {2: NativeToolReturnPart(tool_name="web_search", content="结果", tool_call_id="native_1", provider_name="function")}],
                             ["好了"]]
    events = _round(seeded, monkeypatch, steps)
    assert agui_client_verdict(events) is None
    _starts_end_once(events)
    at = {(event["type"], event.get("toolCallId")): index for index, event in enumerate(events)}
    # 变异点：转去调工具那一下不发，END 拖到下一次回复的末尾，落在它自己的结果后面。
    assert at[("TOOL_CALL_END", "call_A")] < at[("TOOL_CALL_RESULT", "call_A")]


def test_our_own_hook_failing_between_two_calls_still_closes_the_held_one_before_run_error(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """兜底二：交错着开第二个调用的那一下，我们自己的钩子抛了——那时一块都没开着（第一个已经收到 PartEnd、压着），pydantic-ai 不补收尾：
    `on_error` 在 RUN_ERROR 之前把它发出去。"""
    real = agent_module._part_chars

    def failing(part: Any) -> int:
        if getattr(part, "tool_call_id", None) == "call_B":
            raise RuntimeError("钩子坏了")
        return real(part)

    monkeypatch.setattr(agent_module, "_part_chars", failing)
    events = _round(seeded, monkeypatch, [_interleaved(TWO, 2), ["好了"]])
    # 变异点：`on_error` 不发，这里是 RUN_ERROR 之后才来的 END（「…has already errored with 'RUN_ERROR'…」），或者一直不来。
    assert agui_client_verdict(events) is None
    assert events[-1]["type"] == "RUN_ERROR" and "钩子坏了" in events[-1]["message"]
    assert (_count(events, "TOOL_CALL_START", "call_A"), _count(events, "TOOL_CALL_END", "call_A")) == (1, 1)
    assert _count(events, "TOOL_CALL_START", "call_B") == 0


# ---------------------------------------------------------------------------
# 真的 OpenAI 模型类、真的 `POST /agent/chat`
# ---------------------------------------------------------------------------

RELAY_MODEL = "gemini-4-argon"
RELAY_THREAD = "work~01INTERLEAVEDRELAY00000001"


class InterleavingRelay:
    """本机的 OpenAI 兼容服务商，照 Gemini 中转那样回：头一次（带着工具、还没有工具结果）并行调 `FIVE` 那 5 个，先一块一个把 5 个都开起来
    （`tool_calls[i]` 带 id、名字、空参数），再把参数切成几截轮着发——有的一块里只有一个调用的一截，有的一块里同时带两个调用的各一截；
    收尾那一块 `finish_reason: tool_calls`、带用量。工具结果回来之后那一次回一句话。`asked` 是每一次对话请求的请求体。"""

    def __init__(self) -> None:
        self.asked: list[dict[str, Any]] = []
        relay = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args: Any) -> None:
                return

            def do_POST(self) -> None:
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                relay.asked.append(body)
                answered = any(message.get("role") == "tool" for message in body["messages"])
                data = relay.answer() if answered else relay.tool_turn()
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.base_url = f"http://127.0.0.1:{self.server.server_address[1]}/v1"
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    @staticmethod
    def chunk(delta: dict[str, Any], finish: str | None = None, usage: dict[str, Any] | None = None) -> bytes:
        payload: dict[str, Any] = {"id": "chatcmpl-relay", "object": "chat.completion.chunk", "created": 0, "model": RELAY_MODEL,
                                   "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}
        if usage is not None:
            payload["usage"] = usage
        return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n".encode()

    def tool_turn(self) -> bytes:
        data = self.chunk({"role": "assistant", "content": ""})
        for index, (call_id, name, _) in enumerate(FIVE):
            data += self.chunk({"tool_calls": [{"index": index, "id": call_id, "type": "function",
                                                "function": {"name": name, "arguments": ""}}]})
        fragments = [_split(json.dumps(args, ensure_ascii=False), 3) for _, _, args in FIVE]
        for at in range(3):
            # 0、1 两个调用的这一截挤在同一块里，其余一块一截，倒着轮。
            data += self.chunk({"tool_calls": [{"index": index, "function": {"arguments": fragments[index][at]}}
                                               for index in (0, 1) if at < len(fragments[index])]})
            for index in (4, 3, 2):
                if at < len(fragments[index]):
                    data += self.chunk({"tool_calls": [{"index": index, "function": {"arguments": fragments[index][at]}}]})
        data += self.chunk({}, "tool_calls", {"prompt_tokens": 1200, "completion_tokens": 90, "total_tokens": 1290})
        return data + b"data: [DONE]\n\n"

    def answer(self) -> bytes:
        return (self.chunk({"role": "assistant", "content": "都看过了。"}) + self.chunk({}, "stop")
                + b"data: [DONE]\n\n")

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()


@pytest.fixture
def relay(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[InterleavingRelay]:
    """全局设置（`NAVELSTAR_CONFIG_HOME` 那份临时目录）里一档指着这个服务商，这本书用它的 `gemini-4-argon`。"""
    monkeypatch.setattr(settings_module, "_EFFORT_CEILING", {})
    fake = InterleavingRelay()
    config = tmp_path / "config"
    config.mkdir(parents=True, exist_ok=True)
    (config / "settings.json").write_text(json.dumps({
        "version": 3,
        "profiles": [{"id": "p1", "name": "中转", "baseUrl": fake.base_url, "apiKey": "", "keyless": True, "enabled": True,
                      "enabledModels": [RELAY_MODEL], "availableModels": [RELAY_MODEL], "protocol": "openai"}],
        "agent": {"profileId": "p1", "profileName": "中转", "model": RELAY_MODEL, "reasoningEffort": "medium"},
    }, ensure_ascii=False), encoding="utf-8")
    try:
        yield fake
    finally:
        fake.close()


def test_relay_interleaving_through_the_real_openai_model_and_route(seeded: Path, relay: InterleavingRelay) -> None:
    """不桩 `configured_model`：设置里那一档现建的模型（OpenAI 那一条）读本机这个服务商的 SSE，走真的 `POST /agent/chat`。"""
    client = TestClient(create_app(seeded))
    response = client.post("/agent/chat", headers={"x-agent-thread-id": RELAY_THREAD, "x-agent-focus": json.dumps({"kind": "work"})},
                           json={"threadId": RELAY_THREAD, "runId": "run-1",
                                 "messages": [{"id": "m-1", "role": "user", "content": "先看看技能和目录"}],
                                 "tools": [], "context": [], "forwardedProps": {"contextText": "", "includeRecap": True}})
    assert response.status_code == 200, response.text
    events = _events(response.text)
    # 变异点同上：END 不压，这里是「Cannot send 'TOOL_CALL_ARGS' event: No active tool call found with ID 'call_fc7c…'」。
    assert agui_client_verdict(events) is None
    kinds = [event["type"] for event in events]
    assert "RUN_ERROR" not in kinds and kinds[-1] == "RUN_FINISHED"
    assembled = _assembled(events)
    assert {call_id: (name, json.loads(args)) for call_id, (name, args) in assembled.items()} == {
        call_id: (name, args) for call_id, name, args in FIVE
    }
    for call_id, _, _ in FIVE:
        assert (_count(events, "TOOL_CALL_END", call_id), _count(events, "TOOL_CALL_RESULT", call_id)) == (1, 1), call_id
    assert any(event["type"] == "TEXT_MESSAGE_CONTENT" and event["delta"] == "都看过了。" for event in events)
    # 服务商那头：问了两次，第二次带着 5 个工具结果，id 一一对得上。
    assert [one["model"] for one in relay.asked] == [RELAY_MODEL, RELAY_MODEL]
    returned = [message["tool_call_id"] for message in relay.asked[1]["messages"] if message.get("role") == "tool"]
    assert sorted(returned) == sorted(call_id for call_id, _, _ in FIVE)
