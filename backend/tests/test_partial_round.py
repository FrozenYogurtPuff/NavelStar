"""一轮中途断掉（工具抛异常、模型报错、连接断），已经跑出来的消息要存进 round，不存 `[]`。

作者 09-26 那一轮（「帮我分析这一章，建立节拍」）：清单里 4 条节拍，round.messages_json 却是 `[]`——
下一轮 AI 只看得到作者那句原话，不知道这 4 条是自己提的、当时说了什么。
"""
from __future__ import annotations

import asyncio
import json
import sqlite3
import threading
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import httpx2
import pytest
from pydantic_ai.messages import ModelMessagesTypeAdapter, ModelRequest, ModelResponse
from pydantic_ai.models.function import DeltaToolCall, FunctionModel

import backend.agent as agent_module
from backend.collab import load_history

from .conftest import run_agui_dispatch

THREAD = "partial-thread"
INJECTED = "存清单时出错（测试注入）"


def _propose(call_id: str, title: str) -> DeltaToolCall:
    return DeltaToolCall(
        name="propose_beat",
        json_args=json.dumps({
            "action": "add", "id": None, "chapter_id": "c1", "after_id": None, "title": title,
            "range_text": None, "color": None, "tail_following": None, "rationale": "建立节拍",
        }, ensure_ascii=False),
        tool_call_id=call_id,
    )


async def _response(package: Path, run_id: str, user_message: str) -> Any:
    """走产品入口 `agent.dispatch`，和 conftest 的 `run_agui_dispatch` 同一种造法，但把回包交给调用方读。"""
    from starlette.requests import Request

    body = json.dumps({
        "threadId": THREAD, "runId": run_id,
        "messages": [{"id": "msg", "role": "user", "content": user_message}],
        "tools": [], "context": [], "forwardedProps": {"contextText": ""},
    }, ensure_ascii=False).encode()
    received = 0

    async def receive() -> dict[str, object]:
        nonlocal received
        received += 1
        if received == 1:
            return {"type": "http.request", "body": body, "more_body": False}
        await asyncio.sleep(3600)
        return {"type": "http.request", "body": b"", "more_body": False}

    request = Request({"type": "http", "method": "POST", "path": "/agent/chat", "headers": [(b"content-type", b"application/json")], "query_string": b""}, receive)
    return await agent_module.dispatch(request, str(package), thread_id=THREAD, now_time_id="t1", focus={})


def _dispatch(package: Path, run_id: str, user_message: str, on_chunk: Callable[[str], None]) -> tuple[int, str]:
    async def run() -> tuple[int, str]:
        response = await _response(package, run_id, user_message)
        chunks: list[str] = []
        async for chunk in response.body_iterator:
            chunks.append(chunk.decode() if isinstance(chunk, bytes) else chunk)
            on_chunk(chunks[-1])
        return response.status_code, "".join(chunks)

    return asyncio.run(run())


def _tool_results(chunk: str) -> set[str]:
    events = [json.loads(line[len("data: "):]) for line in chunk.splitlines() if line.startswith("data: ")]
    return {event["toolCallId"] for event in events if event.get("type") == "TOOL_CALL_RESULT"}


def _stored_rounds(package: Path) -> list[tuple[str, list[Any]]]:
    conn = sqlite3.connect(package / "collab.sqlite3")
    try:
        rows = conn.execute(
            "SELECT user_message, messages_json FROM round WHERE thread_id=? ORDER BY created_at, rowid", (THREAD,),
        ).fetchall()
    finally:
        conn.close()
    return [(user, list(ModelMessagesTypeAdapter.validate_json(raw))) for user, raw in rows]


def _calls(messages: list[Any]) -> list[str]:
    return [p.tool_call_id for m in messages if isinstance(m, ModelResponse) for p in m.parts if p.part_kind == "tool-call"]


def _returns(messages: list[Any]) -> dict[str, Any]:
    return {
        p.tool_call_id: p.content
        for m in messages if isinstance(m, ModelRequest) for p in m.parts if p.part_kind == "tool-return"
    }


def _recorded(returns: dict[str, Any]) -> dict[str, tuple[str, str]]:
    return {call_id: (content["message"], content["item"]["payload"]["title"]) for call_id, content in returns.items()}


def _two_recorded(returns: dict[str, Any]) -> None:
    # 两条是并发记的，谁排第 1 谁排第 2 不定；各自的标题和「已记入清单第 N 条」要对得上。
    recorded = _recorded(returns)
    assert sorted(recorded) == ["p-1", "p-2"]
    assert recorded["p-1"][1] == "节拍甲" and recorded["p-2"][1] == "节拍乙"
    assert sorted(message for message, _ in recorded.values()) == ["已记入清单第 1 条", "已记入清单第 2 条"]


def _run_tool_failure_round(package: Path, monkeypatch: pytest.MonkeyPatch) -> str:
    """一次回复并行提三条，第三条抛异常。

    第三条要等 pydantic-ai 把前两条的结果收进消息（回包里出现它们的 TOOL_CALL_RESULT）再抛：它按
    `asyncio.wait(FIRST_COMPLETED)` 收结果，同一批完成的任务先处理谁不定，异常先被处理的话，还没轮到的
    结果就丢了——那是框架的行为，这里要钉的是「收进来的都存下」，不是赌处理顺序。
    """
    seen: set[str] = set()
    handled = threading.Event()
    real = agent_module.propose_beat_add

    def watch(chunk: str) -> None:
        seen.update(_tool_results(chunk))
        if {"p-1", "p-2"} <= seen:
            handled.set()

    def flaky(package: str, thread_id: str, round_id: str, chapter_id: str, after_id: Any, title: str, *rest: Any) -> Any:
        if title == "会出错":
            assert handled.wait(5), "前两条的结果 5 秒内没出现在回包里"
            raise RuntimeError(INJECTED)
        return real(package, thread_id, round_id, chapter_id, after_id, title, *rest)

    async def stream_function(_messages: Any, _agent_info: Any):
        yield "我先把节拍提出来"
        yield {
            0: _propose("p-1", "节拍甲"),
            1: _propose("p-2", "节拍乙"),
            2: _propose("p-3", "会出错"),
        }

    monkeypatch.setattr(agent_module, "propose_beat_add", flaky)
    monkeypatch.setattr(agent_module, "configured_model", lambda: FunctionModel(stream_function=stream_function))
    status, stream = _dispatch(package, "run-1", "帮我分析这一章，建立节拍", watch)
    assert status == 200
    return stream


def test_tool_failure_keeps_the_finished_proposals_in_the_round(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    stream = _run_tool_failure_round(seeded, monkeypatch)
    assert '"type":"RUN_ERROR"' in stream and INJECTED in stream
    [(user_message, messages)] = _stored_rounds(seeded)
    assert user_message == "帮我分析这一章，建立节拍"
    texts = [p.content for m in messages if isinstance(m, ModelResponse) for p in m.parts if p.part_kind == "text"]
    assert texts == ["我先把节拍提出来"]
    assert sorted(_calls(messages)) == ["p-1", "p-2", "p-3"]
    _two_recorded(_returns(messages))
    # 下一轮读回来的历史：作者原话、AI 那句话、两对调用和返回；没等到返回的 p-3 被清掉。
    history = load_history(seeded, THREAD)
    assert sorted(_calls(history)) == ["p-1", "p-2"]
    _two_recorded(_returns(history))


def _openai_model_capturing(requests: list[dict[str, Any]]) -> Any:
    from openai import AsyncOpenAI
    from pydantic_ai.models.openai import OpenAIChatModel
    from pydantic_ai.providers.openai import OpenAIProvider

    def chunk(delta: dict[str, Any], finish: str | None) -> str:
        return "data: " + json.dumps({
            "id": "c", "object": "chat.completion.chunk", "created": 0, "model": "demo",
            "choices": [{"index": 0, "delta": delta, "finish_reason": finish}],
        }) + "\n\n"

    def handler(request: httpx2.Request) -> httpx2.Response:
        requests.append(json.loads(request.content))
        body = chunk({"role": "assistant", "content": "接着上一轮说"}, None) + chunk({}, "stop") + "data: [DONE]\n\n"
        return httpx2.Response(200, headers={"content-type": "text/event-stream"}, content=body.encode())

    client = AsyncOpenAI(base_url="http://fake/v1", api_key="k", http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)))
    return OpenAIChatModel("demo", provider=OpenAIProvider(openai_client=client))


def _assert_openai_tool_pairs(messages: list[dict[str, Any]]) -> None:
    """OpenAI 兼容服务的规矩：带 tool_calls 的 assistant 后面紧跟每个调用各一条 tool，中间不许夹别的。"""
    answered: set[str] = set()
    for index, message in enumerate(messages):
        if message["role"] == "assistant" and message.get("tool_calls"):
            ids = [call["id"] for call in message["tool_calls"]]
            following = messages[index + 1:index + 1 + len(ids)]
            assert [(m["role"], m.get("tool_call_id")) for m in following] == [("tool", i) for i in ids], messages
            answered.update(ids)
        if message["role"] == "tool":
            assert message["tool_call_id"] in answered, messages


def test_next_round_after_a_tool_failure_is_a_valid_request_with_the_earlier_proposals(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    _run_tool_failure_round(seeded, monkeypatch)
    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _openai_model_capturing(requests))
    status, stream = run_agui_dispatch(seeded, THREAD, "run-2", "刚才那几条节拍再说说")
    assert status == 200
    assert "RUN_ERROR" not in stream, stream[stream.find("RUN_ERROR"):][:300]
    assert "RUN_FINISHED" in stream
    [sent] = requests
    messages = sent["messages"]
    _assert_openai_tool_pairs(messages)
    calls = [call for m in messages if m["role"] == "assistant" for call in m.get("tool_calls") or []]
    assert sorted(call["id"] for call in calls) == ["p-1", "p-2"]
    tool_texts = {m["tool_call_id"]: m["content"] for m in messages if m["role"] == "tool"}
    assert sorted(tool_texts) == ["p-1", "p-2"]
    assert "节拍甲" in tool_texts["p-1"] and "节拍乙" in tool_texts["p-2"]
    assert all("已记入清单第" in text for text in tool_texts.values())
    assert [m["content"] for m in messages if m["role"] == "user"][-2:] == ["帮我分析这一章，建立节拍", "刚才那几条节拍再说说"]
    # 这一轮自己也存下来了，而且上一轮那条没被改写。
    rounds = _stored_rounds(seeded)
    assert [user for user, _ in rounds] == ["帮我分析这一章，建立节拍", "刚才那几条节拍再说说"]
    assert sorted(_calls(rounds[0][1])) == ["p-1", "p-2", "p-3"]


def test_model_failure_after_proposals_keeps_them_in_the_round(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    turn = 0

    async def stream_function(_messages: Any, _agent_info: Any):
        nonlocal turn
        turn += 1
        if turn == 1:
            yield {0: _propose("p-1", "节拍甲"), 1: _propose("p-2", "节拍乙")}
        else:
            yield "两条都记好了，接下来"
            raise RuntimeError("服务商断开（测试注入）")

    monkeypatch.setattr(agent_module, "configured_model", lambda: FunctionModel(stream_function=stream_function))
    status, stream = run_agui_dispatch(seeded, THREAD, "run-1", "帮我分析这一章，建立节拍")
    assert status == 200
    assert '"type":"RUN_ERROR"' in stream and "服务商断开（测试注入）" in stream
    [(_, messages)] = _stored_rounds(seeded)
    assert sorted(_calls(messages)) == ["p-1", "p-2"]
    _two_recorded(_returns(messages))


def test_partial_cut_matches_what_a_finished_round_stores(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # 断掉时的切法要和跑完时 on_complete 存的 `result.new_messages()` 是同一条线：跑完一轮，拿 capture 到的
    # 整份消息再切一次，必须和存下来的逐条相同。
    import pydantic_ai

    captured: list[list[Any]] = []
    real_capture = pydantic_ai.capture_run_messages

    @contextmanager
    def keep_capture() -> Iterator[list[Any]]:
        with real_capture() as messages:
            captured.append(messages)
            yield messages

    monkeypatch.setattr(pydantic_ai, "capture_run_messages", keep_capture)
    turn = 0

    async def stream_function(_messages: Any, _agent_info: Any):
        nonlocal turn
        turn += 1
        if turn == 1:
            yield "先提两条"
            yield {0: _propose("p-1", "节拍甲"), 1: _propose("p-2", "节拍乙")}
        else:
            yield "都记好了"

    monkeypatch.setattr(agent_module, "configured_model", lambda: FunctionModel(stream_function=stream_function))
    status, stream = run_agui_dispatch(seeded, THREAD, "run-1", "帮我分析这一章，建立节拍")
    assert status == 200 and "RUN_FINISHED" in stream
    conn = sqlite3.connect(seeded / "collab.sqlite3")
    try:
        [(round_id, stored_json)] = conn.execute("SELECT id, messages_json FROM round").fetchall()
    finally:
        conn.close()
    [messages] = captured
    cut = agent_module._this_round_messages(messages, round_id)
    assert ModelMessagesTypeAdapter.dump_json(cut) == ModelMessagesTypeAdapter.dump_json(
        list(ModelMessagesTypeAdapter.validate_json(stored_json))
    )
    assert [type(message).__name__ for message in cut] == ["ModelResponse", "ModelRequest", "ModelResponse"]


def test_model_failure_before_anything_ran_stores_no_round(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # 什么都没跑出来（没工具、没说话）就和从前一样不存；pydantic-ai 留的那条空回复不算「跑出来的」。
    async def stream_function(_messages: Any, _agent_info: Any):
        raise RuntimeError("模型一上来就挂（测试注入）")
        yield ""  # pragma: no cover

    monkeypatch.setattr(agent_module, "configured_model", lambda: FunctionModel(stream_function=stream_function))
    status, stream = run_agui_dispatch(seeded, THREAD, "run-1", "在吗")
    assert status == 200 and '"type":"RUN_ERROR"' in stream
    assert _stored_rounds(seeded) == []


def test_disconnect_mid_round_keeps_what_already_ran(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # 连接断 = 读回包的那个任务被取消（Starlette 发现客户端走了就这么做）。第二次回复说到一半就卡住，
    # 测试看到这句话出现在回包里，就取消读回包的任务。
    turn = 0
    hang = asyncio.Event()

    async def stream_function(_messages: Any, _agent_info: Any):
        nonlocal turn
        turn += 1
        if turn == 1:
            yield {0: _propose("p-1", "节拍甲"), 1: _propose("p-2", "节拍乙")}
        else:
            yield "两条都记好了，我再看看"
            await hang.wait()

    monkeypatch.setattr(agent_module, "configured_model", lambda: FunctionModel(stream_function=stream_function))

    async def run() -> str:
        response = await _response(seeded, "run-1", "帮我分析这一章，建立节拍")
        seen: list[str] = []
        reached = asyncio.Event()

        async def read() -> None:
            async for chunk in response.body_iterator:
                seen.append(chunk.decode() if isinstance(chunk, bytes) else chunk)
                if "我再看看" in seen[-1]:
                    reached.set()

        reader = asyncio.create_task(read())
        await asyncio.wait_for(reached.wait(), 10)
        reader.cancel()
        with pytest.raises(asyncio.CancelledError):
            await reader
        return "".join(seen)

    stream = asyncio.run(run())
    assert "RUN_FINISHED" not in stream
    [(_, messages)] = _stored_rounds(seeded)
    assert sorted(_calls(messages)) == ["p-1", "p-2"]
    _two_recorded(_returns(messages))
