"""中转回来的流里，思考片段夹在工具调用后面（作者 10-05：聊天整轮没回应）。

真打 botcf（`claude-opus-4-8`，思考深度 high，作者授权、书和设置都是副本）抓到的原始流：先一段 `reasoning_content`（它不转思考原文，只回
一个换行），然后一个工具调用，**工具调用之后又来一段 `reasoning_content`**（又一个换行）。pydantic-ai 按固定的 vendor id 把后来那一段接回
最前面那一块思考上，AG-UI 那一层早已把那一块收尾（工具调用那一块开始时），一接就 `AssertionError: handle_thinking_start must be called
before handle_thinking_delta`，整轮 RUN_ERROR、一轮都没存下。

这里的假服务商**逐块照抄那一次抓到的形状**（字段、先后、空串那几块都在），走产品入口 `agent.dispatch`。
"""
from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

import httpx2
import pytest

import backend.agent as agent_module
import backend.settings as settings_module
from backend.collab import thread_opening
from backend.tests.test_prompt_cache import SECRET

THREAD = "work~01M4RELAY0000000000000001"
MODEL = "claude-opus-4-8"


@pytest.fixture(autouse=True)
def _fresh_provider_memory(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings_module, "_EFFORT_CEILING", {})
    monkeypatch.setattr(settings_module, "_CACHE_KEY_UNSUPPORTED", set())
    monkeypatch.setattr(settings_module, "_CACHE_CONTROL_UNSUPPORTED", set())
    monkeypatch.setattr(settings_module, "_CACHE_TTL_UNSUPPORTED", set())


def _chunk(delta: dict[str, Any], finish: str | None = None, usage: dict[str, Any] | None = None) -> str:
    payload: dict[str, Any] = {"id": "c", "object": "chat.completion.chunk", "created": 0, "model": MODEL,
                               "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}
    if usage is not None:
        payload["usage"] = usage
    return "data: " + json.dumps(payload, ensure_ascii=False) + "\n\n"


USAGE = {"prompt_tokens": 19648, "completion_tokens": 40, "total_tokens": 19688, "prompt_tokens_details": {"cached_tokens": 0}}

# 10-05 真打 botcf 抓到的那一串（`scratchpad/cb/raw-c1.sse`），逐块照抄：角色块、空块、思考（空串、换行）、工具调用（名字一块、参数三块）、
# 空块、**思考（空串、换行）**。抓到的那一次在这之后就被我们这边断了，收尾那一块（finish_reason、用量）照 OpenAI 的写法补上。
BOTCF_TOOL_TURN = [
    _chunk({"content": "", "role": "assistant"}),
    _chunk({}),
    _chunk({"reasoning_content": ""}),
    _chunk({"reasoning_content": "\n"}),
    _chunk({"tool_calls": [{"index": 0, "id": "toolu_01xstrJKhf40x1muDcvHCs4R", "type": "function",
                            "function": {"name": "read_timeline", "arguments": ""}}]}),
    _chunk({"tool_calls": [{"index": 0, "type": "function", "function": {"arguments": ""}}]}),
    _chunk({"tool_calls": [{"index": 0, "type": "function", "function": {"arguments": "{\"at\":"}}]}),
    _chunk({"tool_calls": [{"index": 0, "type": "function", "function": {"arguments": "\"origin\"}"}}]}),
    _chunk({}),
    _chunk({"reasoning_content": ""}),
    _chunk({"reasoning_content": "\n"}),
    _chunk({}, "tool_calls", USAGE),
]
BOTCF_ANSWER = [
    _chunk({"content": "", "role": "assistant"}),
    _chunk({"reasoning_content": "\n"}),
    _chunk({"content": "好"}),
    _chunk({"reasoning_content": "\n"}),
    _chunk({}, "stop", USAGE),
]


def _model(requests: list[dict[str, Any]], turns: list[list[str]]) -> Any:
    from openai import AsyncOpenAI
    from pydantic_ai.providers.openai import OpenAIProvider

    def handler(request: httpx2.Request) -> httpx2.Response:
        body = json.loads(request.content)
        if "tools" not in body:  # 读章顺手写摘要那一下不算
            return httpx2.Response(200, json={"id": "s", "object": "chat.completion", "created": 0, "model": MODEL,
                                              "choices": [{"index": 0, "finish_reason": "stop", "message": {"role": "assistant", "content": "摘要"}}]})
        requests.append(body)
        chunks = turns[min(len(requests), len(turns)) - 1]
        return httpx2.Response(200, headers={"content-type": "text/event-stream"},
                               content=("".join(chunks) + "data: [DONE]\n\n").encode())

    client = AsyncOpenAI(base_url="https://botcf.com/v1", api_key=SECRET,
                         http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)))
    return settings_module.EffortRetryModel(MODEL, provider=OpenAIProvider(openai_client=client))


def _round(package: Path, run_id: str, words: str) -> str:
    from starlette.requests import Request

    body = json.dumps({"threadId": THREAD, "runId": run_id, "state": {},
                       "messages": [{"id": run_id, "role": "user", "content": words}],
                       "tools": [], "context": [], "forwardedProps": {"contextText": "", "includeRecap": True}},
                      ensure_ascii=False).encode()
    count = 0

    async def receive() -> dict[str, object]:
        nonlocal count
        count += 1
        if count == 1:
            return {"type": "http.request", "body": body, "more_body": False}
        await asyncio.sleep(3600)
        return {"type": "http.request", "body": b"", "more_body": False}

    async def run() -> str:
        request = Request({"type": "http", "method": "POST", "path": "/agent/chat", "headers": [(b"content-type", b"application/json")], "query_string": b""}, receive)
        response = await agent_module.dispatch(request, str(package), thread_id=THREAD, now_time_id=None, focus={"kind": "work"})
        chunks = [chunk async for chunk in response.body_iterator]
        return "".join(c.decode() if isinstance(c, bytes) else c for c in chunks)

    return asyncio.run(run())


def _types(streamed: str) -> list[str]:
    import re

    return re.findall(r'"type":"([A-Z_]+)"', streamed)


def test_thinking_that_comes_back_after_a_tool_call_does_not_end_the_round(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """判据：照 botcf 那一串回话，这一轮跑完（RUN_FINISHED、没有 RUN_ERROR），工具真调了、答案回来了、这条对话存下了。"""
    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _model(requests, [BOTCF_TOOL_TURN, BOTCF_ANSWER]))
    streamed = _round(seeded, "run-1", "这本书现在有哪些设定卡？挑一张用一句话说说。")
    types = _types(streamed)
    assert "RUN_ERROR" not in types, streamed[-400:]
    assert types[-1] == "RUN_FINISHED"
    assert "TOOL_CALL_RESULT" in types
    assert '"delta":"好"' in streamed
    # 工具调用之后那一段思考是新的一块：先收尾前一块、再开新的一块，不往收尾了的那一块里接。
    first_tool = types.index("TOOL_CALL_START")
    assert "REASONING_START" in types[first_tool:]
    assert len(requests) == 2
    assert thread_opening(str(seeded), THREAD)[0] is True


def test_the_next_request_carries_the_tool_call_and_the_thinking_back_in_one_field(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """拆成两块思考不改发回去的样子：回放时几块思考照旧并进助手消息的 `reasoning_content` 那一格（pydantic-ai 的 field 模式），工具调用照旧在。"""
    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _model(requests, [BOTCF_TOOL_TURN, BOTCF_ANSWER]))
    _round(seeded, "run-1", "这本书现在有哪些设定卡？挑一张用一句话说说。")
    assistant = next(message for message in requests[1]["messages"] if message.get("tool_calls"))
    assert [call["function"]["name"] for call in assistant["tool_calls"]] == ["read_timeline"]
    # 两块各一个换行，pydantic-ai 并的时候块与块之间隔一个空行。
    assert assistant.get("reasoning_content") == "\n" + "\n\n" + "\n"


def test_a_second_round_replays_the_first_and_finishes(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """存下来的那一轮（两块思考 + 工具调用）下一轮原样放回去，第二轮照样跑完。"""
    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _model(requests, [BOTCF_TOOL_TURN, BOTCF_ANSWER, BOTCF_ANSWER]))
    _round(seeded, "run-1", "第一轮")
    streamed = _round(seeded, "run-2", "第二轮")
    assert "RUN_ERROR" not in _types(streamed)
    assert _types(streamed)[-1] == "RUN_FINISHED"
    assert len(requests) == 3
