"""一轮跑挂了也在后端日志里记一行（作者 10-05：聊天整轮没回应，8000 日志里什么都没有——AG-UI 把异常变成 RUN_ERROR 发给浏览器，后端
一个字不记）。

同 `test_prompt_cache.py`：走产品入口 `agent.dispatch`，模型是产品的 `EffortRetryModel`，只在 `/chat/completions` 那一下换成假服务商。
"""
from __future__ import annotations

import asyncio
import json
import logging
from pathlib import Path
from typing import Any

import httpx2
import pytest

import backend.agent as agent_module
import backend.settings as settings_module
from backend.tests.test_prompt_cache import SECRET, THREAD

USER_WORDS = "作者这一轮的私话：青绫纸的来历"
CONTEXT = "【当前章】第3章 青绫纸\n【选区】雨落到第三更才停"


@pytest.fixture(autouse=True)
def _fresh_provider_memory(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings_module, "_EFFORT_CEILING", {})
    monkeypatch.setattr(settings_module, "_CACHE_KEY_UNSUPPORTED", set())
    monkeypatch.setattr(settings_module, "_CACHE_CONTROL_UNSUPPORTED", set())
    monkeypatch.setattr(settings_module, "_CACHE_TTL_UNSUPPORTED", set())


def _failing_model(status: int, error: dict[str, Any], name: str = "claude-opus-4-8") -> Any:
    from openai import AsyncOpenAI
    from pydantic_ai.providers.openai import OpenAIProvider

    def handler(request: httpx2.Request) -> httpx2.Response:
        return httpx2.Response(status, json=error)

    client = AsyncOpenAI(base_url="https://botcf.com/v1", api_key=SECRET,
                         http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)))
    return settings_module.EffortRetryModel(name, provider=OpenAIProvider(openai_client=client))


def _round(package: Path) -> str:
    """走产品入口发一轮，回浏览器的那一串原样交回（跑挂了里面是 RUN_ERROR）。"""
    from starlette.requests import Request

    body = json.dumps({
        "threadId": THREAD, "runId": "run-1",
        "messages": [{"id": "run-1", "role": "user", "content": USER_WORDS}],
        "tools": [], "context": [], "forwardedProps": {"contextText": CONTEXT},
    }, ensure_ascii=False).encode()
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
        response = await agent_module.dispatch(request, str(package), thread_id=THREAD, now_time_id="t3",
                                               focus={"kind": "chapter", "id": "c3"})
        chunks = [chunk async for chunk in response.body_iterator]
        return "".join(c.decode() if isinstance(c, bytes) else c for c in chunks)

    return asyncio.run(run())


def _failure_lines(caplog: pytest.LogCaptureFixture) -> list[str]:
    return [record.getMessage() for record in caplog.records if record.getMessage().startswith("agent run failed:")]


def _no_secrets(caplog: pytest.LogCaptureFixture) -> None:
    for secret in (SECRET, USER_WORDS, "青绫纸的来历", "雨落到第三更才停"):
        assert secret not in caplog.text


def test_a_provider_error_that_names_nothing_we_retry_is_logged_with_its_status_and_words(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture,
) -> None:
    """服务商回 400、错误里没点名我们会去掉重发的那几项：浏览器照旧收到 RUN_ERROR，后端记一行——类型、状态码、它说的话、我们代码里哪一处。"""
    monkeypatch.setattr(agent_module, "configured_model", lambda: _failing_model(
        400, {"error": {"message": "messages: roles must alternate between \"user\" and \"assistant\"", "type": "invalid_request_error"}}))
    caplog.set_level(logging.INFO, logger="uvicorn.error")
    streamed = _round(seeded)
    assert "RUN_ERROR" in streamed
    [line] = _failure_lines(caplog)
    assert line.startswith(f"agent run failed: thread={THREAD} round=")
    assert "model=claude-opus-4-8 error=ModelHTTPError status=400 at=backend/settings.py:" in line
    assert line.endswith('detail=messages: roles must alternate between "user" and "assistant"')
    _no_secrets(caplog)


def test_a_relay_that_echoes_the_key_or_the_authors_words_gets_them_blanked(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture,
) -> None:
    """有的中转在错误里原样回显请求的一截：key、作者的话、上下文清单换成「…」，别的字照留；整截不超过 200 字。"""
    echoed = f"bad request near '{USER_WORDS}' in {CONTEXT}; auth Bearer {SECRET}; " + "很长的说明" * 80
    monkeypatch.setattr(agent_module, "configured_model", lambda: _failing_model(400, {"error": {"message": echoed}}))
    caplog.set_level(logging.INFO, logger="uvicorn.error")
    _round(seeded)
    [line] = _failure_lines(caplog)
    detail = line.split(" detail=", 1)[1]
    assert detail.startswith("bad request near '…' in …; auth …")
    assert len(detail) == 201 and detail.endswith("…")
    _no_secrets(caplog)


def test_a_5xx_without_an_openai_shaped_body_still_says_what_came_back(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture,
) -> None:
    monkeypatch.setattr(agent_module, "configured_model", lambda: _failing_model(502, {"detail": "upstream connect error"}))
    caplog.set_level(logging.INFO, logger="uvicorn.error")
    _round(seeded)
    [line] = _failure_lines(caplog)
    assert "error=ModelHTTPError status=502" in line
    assert line.endswith("detail=upstream connect error")


def test_our_own_code_throwing_while_building_the_request_is_logged_with_where(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture,
) -> None:
    """拼请求时我们自己的代码抛了（盘点 / 重放 / 断点那几处）：一样记一行，`at=` 指到抛出来的那一处。"""
    def broken(*args: Any, **kwargs: Any) -> Any:
        raise KeyError("role")

    monkeypatch.setattr(settings_module, "mark_cache_breakpoints", broken)
    monkeypatch.setattr(agent_module, "configured_model", lambda: _failing_model(200, {}))
    caplog.set_level(logging.INFO, logger="uvicorn.error")
    assert "RUN_ERROR" in _round(seeded)
    [line] = _failure_lines(caplog)
    assert "error=KeyError status=- at=backend/tests/test_run_failure_log.py:" in line
    assert " broken detail='role'" in line
    _no_secrets(caplog)


def test_a_round_that_finishes_logs_no_failure(seeded: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture) -> None:
    from backend.tests.test_prompt_cache import _model

    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _model(requests))
    caplog.set_level(logging.INFO, logger="uvicorn.error")
    assert "RUN_ERROR" not in _round(seeded)
    assert _failure_lines(caplog) == []
