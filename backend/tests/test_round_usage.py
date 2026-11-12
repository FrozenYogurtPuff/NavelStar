"""每一轮用了多少、用的哪个模型、花了多久，记进这一轮（作者 2026-10-15：「在 ai 对话每一轮的回复气泡中，右上侧标注使用的模型。气泡最下侧
显示使用的↑ ↓ token 数量、缓存、耗时、TPS等信息。」）。

真的 `EffortRetryModel`（OpenAI 协议那一档，对话走的就是它），服务商是 `MockTransport` 里的桩：回包里的模型名、每一块的先后、最后那一块的用量
都由这里给。走产品入口 `agent.dispatch`。计时用假钟（`agent._clock`）：这一轮在 10 秒收到，回包流到第一块字时拨到 12 秒，流读完拨到 14 秒——
耗时 4000 ms、首字 2000 ms、出字那一段 2 秒。
"""
from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import httpx2
import pytest
from fastapi.testclient import TestClient

import backend.agent as agent_module
import backend.settings as settings_module
from backend.app import create_app
from backend.collab import load_round_meta, load_thread, save_round
from backend.tests.test_prompt_cache import SECRET

THREAD = "work~01M4USAGE0000000000000001"


@pytest.fixture(autouse=True)
def _fresh_provider_memory(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings_module, "_EFFORT_CEILING", {})
    monkeypatch.setattr(settings_module, "_CACHE_KEY_UNSUPPORTED", set())
    monkeypatch.setattr(settings_module, "_CACHE_CONTROL_UNSUPPORTED", set())
    monkeypatch.setattr(settings_module, "_CACHE_TTL_UNSUPPORTED", set())


class Clock:
    now = 0.0


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> Clock:
    found = Clock()
    monkeypatch.setattr(agent_module, "_clock", lambda: found.now)
    return found


def _chunk(model: str, delta: dict[str, Any] | None, finish: str | None = None, usage: dict[str, Any] | None = None) -> bytes:
    payload: dict[str, Any] = {"id": "c", "object": "chat.completion.chunk", "created": 0, "model": model,
                               "choices": [] if delta is None else [{"index": 0, "delta": delta, "finish_reason": finish}]}
    if usage is not None:
        payload["usage"] = usage
    return ("data: " + json.dumps(payload, ensure_ascii=False) + "\n\n").encode()


def answer(model: str, text: str, usage: dict[str, Any] | None) -> list[bytes]:
    """一次回话：一块字、收尾那一块（带不带用量由 `usage` 定）。"""
    return [_chunk(model, {"role": "assistant", "content": text}), _chunk(model, {}, "stop", usage)]


def tool_turn(model: str, call_id: str, usage: dict[str, Any] | None) -> list[bytes]:
    """一次回话：调一次 `read_timeline`（读时间线，不改东西），收尾那一块带用量。"""
    return [
        _chunk(model, {"role": "assistant", "tool_calls": [{"index": 0, "id": call_id, "type": "function",
                                                            "function": {"name": "read_timeline", "arguments": "{\"at\":\"origin\"}"}}]}),
        _chunk(model, {}, "tool_calls", usage),
    ]


class Turn(httpx2.AsyncByteStream):
    """一次回话的流：第一块之前把钟拨到 `first_at`，`[DONE]` 之前拨到 `done_at`（openai 读到 `[DONE]` 就收手、不再要下一块，拨在它后面就跑不到）。"""

    def __init__(self, clock: Clock, chunks: list[bytes], first_at: float, done_at: float) -> None:
        self.clock, self.chunks, self.first_at, self.done_at = clock, chunks, first_at, done_at

    async def __aiter__(self) -> AsyncIterator[bytes]:
        self.clock.now = self.first_at
        for one in self.chunks:
            yield one
        self.clock.now = self.done_at
        yield b"data: [DONE]\n\n"


def _model(clock: Clock, turns: list[tuple[list[bytes], float, float]]) -> Any:
    from openai import AsyncOpenAI
    from pydantic_ai.providers.openai import OpenAIProvider

    served = 0

    def handler(request: httpx2.Request) -> httpx2.Response:
        nonlocal served
        chunks, first_at, done_at = turns[served]
        served += 1
        return httpx2.Response(200, headers={"content-type": "text/event-stream"}, stream=Turn(clock, chunks, first_at, done_at))

    client = AsyncOpenAI(base_url="http://fake/v1", api_key=SECRET,
                         http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)))
    return settings_module.EffortRetryModel("model-a", provider=OpenAIProvider(openai_client=client))


def _round(package: Path, clock: Clock, run_id: str, words: str) -> str:
    from starlette.requests import Request

    body = json.dumps({"threadId": THREAD, "runId": run_id, "state": {},
                       "messages": [{"id": run_id, "role": "user", "content": words}],
                       "tools": [], "context": [], "forwardedProps": {"contextText": ""}}, ensure_ascii=False).encode()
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

    clock.now = 10.0
    return asyncio.run(run())


def _only_round(package: Path) -> dict[str, Any]:
    thread = load_thread(str(package), THREAD)
    assert thread is not None
    [one] = thread["rounds"]
    return one


FULL = {"prompt_tokens": 1200, "completion_tokens": 80, "total_tokens": 1280, "prompt_tokens_details": {"cached_tokens": 1000}}


def test_one_request_records_tokens_cache_timing_tps_and_the_served_model(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, clock: Clock,
) -> None:
    model = _model(clock, [(answer("served-x", "好", FULL), 12.0, 14.0)])
    monkeypatch.setattr(agent_module, "configured_model", lambda: model)
    streamed = _round(seeded, clock, "run-1", "说一句")
    assert "RUN_ERROR" not in streamed

    one = _only_round(seeded)
    assert one["usage"] == {
        "requests": 1, "inputTokens": 1200, "outputTokens": 80, "cacheReadTokens": 1000,
        # OpenAI 不回写缓存：不知道，不是 0（变异点：不知道写成 0，这里成了 0）。
        "cacheWriteTokens": None,
        "elapsedMs": 4000, "firstTokenMs": 2000,
        # 80 个 ÷ 出字那 2 秒（首字 12 → 结束 14）；变异点：÷ 总耗时 4 秒，这里成了 20.0。
        "tps": 40.0,
    }
    assert one["model"]["responded"] == [{"name": "served-x", "requests": 1}]
    # 本次会话里刚回完的那一轮按 round id 来要的那一份，和整条对话里那一轮是同一份。
    # `writer`：这一轮没交接写正文（作者 10-26，单子 order-be-writer-model）；`mode`：这一轮开跑时的档（单子 order-be-ai-modes，没换过档是复核）。
    # `persona`：这一轮没开人设（单子 order-be-persona），`None`。
    assert load_round_meta(str(seeded), THREAD, "run-1") == {"usage": one["usage"], "model": one["model"], "ended": None, "writer": None,
                                                             "mode": "review", "persona": None}


def test_several_requests_in_one_round_add_up_and_models_rank_by_use(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, clock: Clock,
) -> None:
    """一轮三次请求（两次调工具、一次回答）：token 加总；回包里的模型名按用了几次排（served-y 两次、served-x 一次）。"""
    model = _model(clock, [
        (tool_turn("served-x", "call-1", {"prompt_tokens": 1000, "completion_tokens": 30, "prompt_tokens_details": {"cached_tokens": 0}}), 11.0, 11.5),
        (tool_turn("served-y", "call-2", {"prompt_tokens": 1100, "completion_tokens": 20, "prompt_tokens_details": {"cached_tokens": 900}}), 12.0, 12.5),
        (answer("served-y", "好", {"prompt_tokens": 1200, "completion_tokens": 50, "prompt_tokens_details": {"cached_tokens": 1000}}), 13.0, 15.0),
    ])
    monkeypatch.setattr(agent_module, "configured_model", lambda: model)
    streamed = _round(seeded, clock, "run-1", "读一下时间线再说")
    assert "RUN_ERROR" not in streamed

    usage = _only_round(seeded)["usage"]
    # 变异点：只记第一次请求的，这里成了 1000 / 30 / 0。
    assert (usage["requests"], usage["inputTokens"], usage["outputTokens"], usage["cacheReadTokens"]) == (3, 3300, 100, 1900)
    assert usage["cacheWriteTokens"] is None
    # 首字是第一次请求吐出第一块那一刻（11 秒），不是最后一次。
    assert (usage["elapsedMs"], usage["firstTokenMs"]) == (5000, 1000)
    assert usage["tps"] == 25.0  # 100 ÷（15 − 11）
    assert _only_round(seeded)["model"]["responded"] == [{"name": "served-y", "requests": 2}, {"name": "served-x", "requests": 1}]


def test_a_relay_that_sends_no_cache_fields_leaves_cache_unknown_but_a_reported_zero_is_zero(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, clock: Clock,
) -> None:
    model = _model(clock, [(answer("served-x", "好", {"prompt_tokens": 1200, "completion_tokens": 80}), 12.0, 14.0)])
    monkeypatch.setattr(agent_module, "configured_model", lambda: model)
    _round(seeded, clock, "run-1", "说一句")
    usage = _only_round(seeded)["usage"]
    # 变异点：不知道写成 0，这两格成了 0。
    assert (usage["inputTokens"], usage["outputTokens"], usage["cacheReadTokens"], usage["cacheWriteTokens"]) == (1200, 80, None, None)


def test_a_reported_zero_cache_hit_is_known(seeded: Path, monkeypatch: pytest.MonkeyPatch, clock: Clock) -> None:
    """回了 `cached_tokens: 0`：知道是 0（没命中），和没回不是一回事。"""
    usage_in = {"prompt_tokens": 1200, "completion_tokens": 80, "prompt_tokens_details": {"cached_tokens": 0}}
    model = _model(clock, [(answer("served-x", "好", usage_in), 12.0, 14.0)])
    monkeypatch.setattr(agent_module, "configured_model", lambda: model)
    _round(seeded, clock, "run-1", "说一句")
    assert _only_round(seeded)["usage"]["cacheReadTokens"] == 0


def test_anthropic_cache_fields_passed_through_a_relay_are_read_and_write(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, clock: Clock,
) -> None:
    usage_in = {"prompt_tokens": 1200, "completion_tokens": 80, "cache_read_input_tokens": 900, "cache_creation_input_tokens": 300}
    model = _model(clock, [(answer("served-x", "好", usage_in), 12.0, 14.0)])
    monkeypatch.setattr(agent_module, "configured_model", lambda: model)
    _round(seeded, clock, "run-1", "说一句")
    usage = _only_round(seeded)["usage"]
    assert (usage["cacheReadTokens"], usage["cacheWriteTokens"]) == (900, 300)


def test_a_relay_that_sends_no_usage_at_all_records_time_but_no_tokens(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, clock: Clock,
) -> None:
    model = _model(clock, [(answer("served-x", "好", None), 12.0, 14.0)])
    monkeypatch.setattr(agent_module, "configured_model", lambda: model)
    _round(seeded, clock, "run-1", "说一句")
    usage = _only_round(seeded)["usage"]
    assert usage == {
        "requests": 1, "inputTokens": None, "outputTokens": None, "cacheReadTokens": None, "cacheWriteTokens": None,
        "elapsedMs": 4000, "firstTokenMs": 2000, "tps": None,
    }


def test_rounds_saved_before_this_have_no_usage_and_no_model(seeded: Path) -> None:
    """老轮次（这两张表之前存的，`save_round` 不带这两样）：两格都是 `None`，界面上不画。"""
    save_round(str(seeded), thread_id=THREAD, round_id="old-1", focus={"kind": "work"}, user_message="旧的一轮",
               context_text="", messages=[], tool_calls=[])
    one = _only_round(seeded)
    assert (one["usage"], one["model"]) == (None, None)


def test_round_meta_route_finds_the_round_by_the_frontend_run_id_and_answers_404_until_it_is_saved(seeded: Path) -> None:
    """前端按自己发出去时带的 AG-UI runId 来要（后端存这一轮用的 round id 是自己起的，前端不知道）。"""
    client = TestClient(create_app(seeded))
    route = f"/agent/threads/{THREAD}/runs/run-x/meta"
    assert client.get(route).status_code == 404
    save_round(str(seeded), thread_id=THREAD, round_id="r-1", focus={"kind": "work"}, user_message="一句", context_text="",
               messages=[], tool_calls=[], ended="stopped",
               model_record={"source": "request", "profileName": "桩", "model": "model-a", "reasoningEffort": "xhigh",
                             "sentEfforts": ["high"], "responded": ["served-x"]},
               usage_record={"runId": "run-x", "requests": 1, "inputTokens": 10, "outputTokens": None, "cacheReadTokens": None,
                             "cacheWriteTokens": None, "elapsedMs": 900, "firstTokenMs": 400})
    # 按后端的 round id 要不到：认的是 runId。
    assert client.get(f"/agent/threads/{THREAD}/runs/r-1/meta").status_code == 404
    response = client.get(route)
    assert response.status_code == 200
    assert response.json() == {
        "usage": {"requests": 1, "inputTokens": 10, "outputTokens": None, "cacheReadTokens": None, "cacheWriteTokens": None,
                  "elapsedMs": 900, "firstTokenMs": 400, "tps": None},
        "model": {"source": "request", "profileName": "桩", "model": "model-a", "reasoningEffort": "xhigh",
                  "sentEfforts": ["high"], "responded": [{"name": "served-x", "requests": 1}]},
        "ended": "stopped",
        # 这一轮没交接写正文（作者 10-26，单子 order-be-writer-model）。
        "writer": None,
        # 直接存的这一轮没记档（单子 order-be-ai-modes：`save_round` 不带 `mode` 就不记，同这一格出现之前的旧轮）。
        "mode": None,
        # 没按人设改写过（单子 order-be-persona）。
        "persona": None,
    }
    # 别的对话里没有这一轮。
    assert client.get("/agent/threads/other/runs/run-x/meta").status_code == 404
