"""服务商临时出错时自动重试一次（作者 11-11；order-auto-retry-once be 节，合同 `contracts/auto-retry.json`，`backend/auto_retry.py`）。

走产品入口（`agent.dispatch` → 我们自己的 adapter），模型是产品的那一类（`EffortRetryModel`，OpenAI 协议，`settings.with_auto_retry` 打开重试，
同 `configured_model`），服务商回包在 httpx 那一层造：一次请求一个回答，按先后。等的那几秒换成记下等了多久（`auto_retry.sleep`）。
"""
from __future__ import annotations

import asyncio
import json
import time
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import httpx2
import pytest

import backend.agent as agent_module
import backend.settings as settings_module
from backend import auto_retry
from backend.run_errors import RUN_ERROR_SENTENCES

from .conftest import run_agui_dispatch

CONTRACT = json.loads((Path(__file__).resolve().parents[2] / "contracts" / "auto-retry.json").read_text(encoding="utf-8"))
THREAD = "auto-retry-thread"
MODEL = "gemini-4-argon"
TEXT_CHUNK = ('data: {"id":"s","object":"chat.completion.chunk","created":0,"model":"m","choices":[{"index":0,"delta":'
              '{"role":"assistant","content":"好的，"},"finish_reason":null}]}\n\n')
TOOL_CHUNK = ('data: {"id":"s","object":"chat.completion.chunk","created":0,"model":"m","choices":[{"index":0,"delta":'
              '{"role":"assistant","tool_calls":[{"index":0,"id":"call-1","type":"function","function":{"name":"list_chapters",'
              '"arguments":"{}"}}]},"finish_reason":null}]}\n\n')
DONE = ('data: {"id":"s","object":"chat.completion.chunk","created":0,"model":"m","choices":[{"index":0,"delta":{"content":"看完了。"},'
        '"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')


def _sse(text: str) -> httpx2.Response:
    return httpx2.Response(200, headers={"content-type": "text/event-stream"}, content=text.encode())


def _status(status: int, headers: dict[str, str] | None = None) -> httpx2.Response:
    return httpx2.Response(status, headers=headers or {}, json={"error": {"message": f"status {status}"}})


class _BreaksAfter(httpx2.AsyncByteStream):
    """流了一块以后断了（吐了字 / 调了工具以后）。"""

    def __init__(self, first: str) -> None:
        self.first = first

    async def __aiter__(self) -> AsyncIterator[bytes]:
        yield self.first.encode()
        raise httpx2.ReadError("连接断了")


def _breaks_after(first: str) -> httpx2.Response:
    return httpx2.Response(200, headers={"content-type": "text/event-stream"}, stream=_BreaksAfter(first))


class _Provider:
    """假服务商：带工具的那几次请求按先后一个回答一个（用完了一律成），记下来了几次。读章顺手写摘要那一下不算。"""

    def __init__(self, answers: list[Any]) -> None:
        self.answers = answers
        self.calls = 0

    def model(self) -> Any:
        from openai import AsyncOpenAI
        from pydantic_ai.providers.openai import OpenAIProvider

        def handler(request: httpx2.Request) -> httpx2.Response:
            if "tools" not in json.loads(request.content):
                return _sse(DONE)
            self.calls += 1
            answer: Any = self.answers.pop(0) if self.answers else _sse(DONE)
            if isinstance(answer, type) and issubclass(answer, httpx2.TransportError):
                raise answer("服务商那边没动静", request=request)
            response: httpx2.Response = answer
            return response

        client = AsyncOpenAI(base_url="https://relay.example/v1", api_key="sk-auto-retry-test", max_retries=0,
                             http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)))
        return settings_module.with_auto_retry(settings_module.EffortRetryModel(MODEL, provider=OpenAIProvider(openai_client=client)))


WAITED = 0.3  # 测试里真等这么久（不等 2 秒），量提示是不是在等的期间就到了
MARKS: list[tuple[float, float]] = []  # 每一次等：开始、结束（毫秒，同 AG-UI 事件的 timestamp）


@pytest.fixture
def waits(monkeypatch: pytest.MonkeyPatch) -> list[float]:
    slept: list[float] = []
    MARKS.clear()

    async def record(seconds: float) -> None:
        slept.append(seconds)
        start = time.time() * 1000
        await asyncio.sleep(WAITED)
        MARKS.append((start, time.time() * 1000))

    monkeypatch.setattr(auto_retry, "sleep", record)
    return slept


def _run(seeded: Path, monkeypatch: pytest.MonkeyPatch, provider: _Provider) -> list[dict[str, Any]]:
    model = provider.model()
    monkeypatch.setattr(agent_module, "configured_model", lambda *_args: model)
    status, streamed = run_agui_dispatch(seeded, THREAD, "run-1", "审一下第三章", "", {"kind": "chapter", "id": "c3"})
    assert status == 200, streamed
    return [json.loads(line[len("data: "):]) for line in streamed.splitlines() if line.startswith("data: ")]


def _retries(events: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [event["value"] for event in events if event["type"] == "CUSTOM" and event.get("name") == auto_retry.AUTO_RETRY_EVENT]


def test_a_503_then_success_finishes_the_round_with_one_notice(seeded: Path, monkeypatch: pytest.MonkeyPatch, waits: list[float]) -> None:
    """判据：第一次 503 第二次成 → 一轮成、事件流里有那一条（在第二次吐的字前面）、只发了 2 次，等了 2 秒。变异点：不发提示事件；重试两次以上。"""
    provider = _Provider([_status(503)])
    events = _run(seeded, monkeypatch, provider)
    assert events[-1]["type"] == "RUN_FINISHED", [event["type"] for event in events]
    assert provider.calls == 2 and waits == [auto_retry.RETRY_WAIT_SECONDS]
    assert _retries(events) == [{"code": "provider_unavailable", "message": RUN_ERROR_SENTENCES["provider_unavailable"],
                                 "waitSeconds": 2.0, "source": "chat"}]
    # 等之前就推进流（RETRY2）：先于第一块字，时间戳在等完之前（等的那 0.3 秒里前端就拿得到）。变异点：等完再发。
    kinds = [event["type"] if event["type"] != "CUSTOM" else event.get("name") for event in events]
    assert kinds.index(auto_retry.AUTO_RETRY_EVENT) < kinds.index("TEXT_MESSAGE_START")
    notice = next(event for event in events if event.get("name") == auto_retry.AUTO_RETRY_EVENT)
    first_text = next(event for event in events if event["type"] == "TEXT_MESSAGE_START")
    [(wait_start, wait_end)] = MARKS
    assert notice["timestamp"] < wait_end - WAITED * 1000 / 2, (notice["timestamp"], wait_start, wait_end)
    assert notice["timestamp"] < first_text["timestamp"]


def test_a_second_503_reports_the_error_marked_as_already_retried(seeded: Path, monkeypatch: pytest.MonkeyPatch, waits: list[float]) -> None:
    """判据：第一次 503 第二次又 503 → 报错（RUN_ERROR 带 rawEvent.autoRetried）、一共 2 次。变异点：重试两次以上。"""
    provider = _Provider([_status(503), _status(503), _status(503)])
    events = _run(seeded, monkeypatch, provider)
    assert events[-1]["type"] == "RUN_ERROR"
    assert (events[-1]["code"], events[-1]["rawEvent"]["autoRetried"]) == ("provider_unavailable", True)
    assert provider.calls == 2 and len(_retries(events)) == 1  # 两次都失败也看得到那一条提示（在 RUN_ERROR 前面）


@pytest.mark.parametrize("answer", [pytest.param(_status(401), id="401"), pytest.param(_status(404), id="404")])
def test_a_wrong_key_or_model_is_not_retried(seeded: Path, monkeypatch: pytest.MonkeyPatch, waits: list[float], answer: Any) -> None:
    """判据：第一次 401（或 404）→ 不重试、1 次，RUN_ERROR 的 autoRetried 是 false。变异点：401 也重试。"""
    provider = _Provider([answer, _sse(DONE)])
    events = _run(seeded, monkeypatch, provider)
    assert events[-1]["type"] == "RUN_ERROR" and events[-1]["rawEvent"]["autoRetried"] is False
    assert provider.calls == 1 and waits == [] and _retries(events) == []


@pytest.mark.parametrize("first", [pytest.param(TEXT_CHUNK, id="after-text"), pytest.param(TOOL_CHUNK, id="after-tool-call")])
def test_a_break_after_output_is_not_retried(seeded: Path, monkeypatch: pytest.MonkeyPatch, waits: list[float], first: str) -> None:
    """判据：吐了几个字以后断 / 调了工具以后断 → 不重试、1 次，照常报错。变异点：吐字后也重试。"""
    provider = _Provider([_breaks_after(first), _sse(DONE)])
    events = _run(seeded, monkeypatch, provider)
    assert events[-1]["type"] == "RUN_ERROR" and events[-1]["rawEvent"]["autoRetried"] is False
    assert provider.calls == 1 and waits == [] and _retries(events) == []


@pytest.mark.parametrize(("header", "wait"), [pytest.param("7", 7.0, id="seconds"), pytest.param("60", 10.0, id="capped")])
def test_a_429_waits_for_retry_after_up_to_the_cap(seeded: Path, monkeypatch: pytest.MonkeyPatch, waits: list[float], header: str,
                                                   wait: float) -> None:
    """判据：429 带 Retry-After → 等的时间照它（封顶 10 秒），提示里 waitSeconds 也是它。"""
    provider = _Provider([_status(429, {"retry-after": header})])
    events = _run(seeded, monkeypatch, provider)
    assert events[-1]["type"] == "RUN_FINISHED"
    assert waits == [wait] and [one["waitSeconds"] for one in _retries(events)] == [wait]
    assert _retries(events)[0]["code"] == "provider_rate_limit"


def test_a_connection_failure_is_retried_too(seeded: Path, monkeypatch: pytest.MonkeyPatch, waits: list[float]) -> None:
    provider = _Provider([httpx2.ConnectError])
    events = _run(seeded, monkeypatch, provider)
    assert events[-1]["type"] == "RUN_FINISHED" and provider.calls == 2 and _retries(events)[0]["code"] == "provider_unavailable"


def test_the_background_organizer_model_does_not_retry() -> None:
    """整理索引那一路走 `build_model`，不打开（它有自己的退避）。"""
    model = settings_module.build_model({"baseUrl": "https://relay.example/v1", "apiKey": "sk-x"}, MODEL)
    assert model is not None and model.auto_retry_once is False  # type: ignore[union-attr]
    assert settings_module.with_auto_retry(model).auto_retry_once is True  # type: ignore[union-attr]


def test_the_contract_names_what_the_code_uses() -> None:
    assert CONTRACT["event"]["name"] == auto_retry.AUTO_RETRY_EVENT
    assert auto_retry.RETRY_CODES == {"provider_rate_limit", "provider_unavailable"}
    assert (auto_retry.RETRY_WAIT_SECONDS, auto_retry.RETRY_AFTER_CAP_SECONDS) == (2.0, 10.0)
