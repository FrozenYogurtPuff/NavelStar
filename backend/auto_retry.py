"""服务商临时出错时自动重试一次（作者 11-11「自动重试一次即可。而且重试的话，上一次也提示」；单子 orders/order-auto-retry-once.md，合同 contracts/auto-retry.json）。

- **在哪做**：模型客户端那一层，`settings.EffortRetryModel._completions_create` / `settings.ClaudeModel._messages_create` 那个「退一步重发」的循环里。
  那一下是建请求：流式请求在这里拿到的是响应头，还没有一个字、一个工具调用流出来；已经开始流以后断的不会回到这里，所以「吐了字、调了工具以后
  断的不重试」不用另判。模型客户端本身照旧 `max_retries=0`。
- **哪几路**：只在 `auto_retry_once` 打开的模型对象上（`settings.configured_model` 造的对话模型、`writer.writer_choice` 造的正文模型）；后台整理
  索引走 `settings.build_model`，不打开，照它自己的退避。
- **哪几类**（`retry_code`）：`run_errors` 认出来的 429（`provider_rate_limit`）、5xx / 连不上 / 超时（`provider_unavailable`）。别的照旧直接报。
- **几次、等多久**：1 次；等 `RETRY_WAIT_SECONDS`，429 带 Retry-After 的照它、封顶 `RETRY_AFTER_CAP_SECONDS`（`wait_seconds`）。
- **告诉前端**：重试那一刻（等之前）往这一轮的事件流里发一条 CUSTOM 事件 `AUTO_RETRY_EVENT`（`announce`）。事件流认的是当时那一次请求的
  `RunContext`（`emitting_into`，模型的 `request_stream` 挂上；写正文那个工具里挂的是对话那一轮的，正文模型的提示也进对话那一轮的流）。不走事件流的
  （全自动替身那一步，`Agent.run`）记进 `collecting_notes` 那一份，回包里带出去。第二次又失败：异常上记一笔（`mark_retried`），RUN_ERROR 的
  `rawEvent.autoRetried`、替身失败回包的 `autoRetried` 照它（`was_retried`）。
"""
from __future__ import annotations

import asyncio
import functools
from collections.abc import Iterator
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import dataclass, field
from datetime import UTC, datetime
from email.utils import parsedate_to_datetime
from typing import Any

from .run_errors import (
    PROVIDER_RATE_LIMIT,
    PROVIDER_UNAVAILABLE,
    RUN_ERROR_SENTENCES,
    run_error_code,
)

AUTO_RETRY_EVENT = "navelstar.auto_retry"
RETRY_CODES = frozenset({PROVIDER_RATE_LIMIT, PROVIDER_UNAVAILABLE})
RETRY_WAIT_SECONDS = 2.0
RETRY_AFTER_CAP_SECONDS = 10.0
_RETRIED_ATTR = "navelstar_auto_retried"

# 这一次请求属于哪一轮的事件流（`emitting_into`）、不走事件流时记到哪（`collecting_notes`）。都是 None：只重试、不说（测试直接打模型）。
_RUN_CONTEXT: ContextVar[Any | None] = ContextVar("auto_retry_run_context", default=None)
_SOURCE: ContextVar[str] = ContextVar("auto_retry_source", default="chat")
_NOTES: ContextVar[list[dict[str, Any]] | None] = ContextVar("auto_retry_notes", default=None)
# 等那几秒（测试换成不真等、记下等了多久）。
sleep = asyncio.sleep


@contextmanager
def emitting_into(run_context: Any, *, source: str | None = None) -> Iterator[None]:
    """这一段里重试的提示发进 `run_context` 那一轮的事件流。外面已经挂了一个的（写正文那个工具挂的对话那一轮）不换。"""
    tokens: list[tuple[ContextVar[Any], Any]] = []
    if run_context is not None and _RUN_CONTEXT.get() is None:
        tokens.append((_RUN_CONTEXT, _RUN_CONTEXT.set(run_context)))
    if source is not None:
        tokens.append((_SOURCE, _SOURCE.set(source)))
    try:
        yield
    finally:
        for var, token in reversed(tokens):
            var.reset(token)


@contextmanager
def collecting_notes() -> Iterator[list[dict[str, Any]]]:
    """这一段里重试过的记进回给调用方的那一张表（不走事件流的那几路）。"""
    notes: list[dict[str, Any]] = []
    token = _NOTES.set(notes)
    try:
        yield notes
    finally:
        _NOTES.reset(token)


def retry_code(error: BaseException) -> str | None:
    code = run_error_code(error) if isinstance(error, Exception) else None
    return code if code in RETRY_CODES else None


def _headers(error: BaseException) -> Any:
    for one in (error, error.__cause__, error.__context__):
        response = getattr(one, "response", None)
        headers = getattr(response, "headers", None)
        if headers is not None:
            return headers
    return None


def wait_seconds(error: BaseException) -> float:
    """等几秒：429 带 Retry-After（秒数或 HTTP 日期）照它、封顶；别的 `RETRY_WAIT_SECONDS`。"""
    headers = _headers(error)
    raw = headers.get("retry-after") if headers is not None else None
    if run_error_code(error) == PROVIDER_RATE_LIMIT and isinstance(raw, str) and raw.strip():  # type: ignore[arg-type]
        try:
            seconds = float(raw)
        except ValueError:
            try:
                seconds = (parsedate_to_datetime(raw) - datetime.now(UTC)).total_seconds()
            except (TypeError, ValueError):
                seconds = RETRY_WAIT_SECONDS
        return min(max(seconds, 0.0), RETRY_AFTER_CAP_SECONDS)
    return RETRY_WAIT_SECONDS


@functools.cache
def _event_class() -> Any:
    """pydantic-ai 自己的 CUSTOM 事件（同 `agent._live_usage_event_class`）：AG-UI 那一层把 `to_payload()` 原样放进 `value`。只造一次：同一个名字
    pydantic-ai 只许登记一回。"""
    from pydantic_ai.messages import CustomEvent

    @dataclass(kw_only=True)
    class AutoRetryEvent(CustomEvent, name=AUTO_RETRY_EVENT):
        payload: dict[str, Any] = field(default_factory=dict)

        def to_payload(self) -> Any:
            return self.payload

    return AutoRetryEvent


async def before_retry(error: BaseException, code: str) -> None:
    """重试之前：说一声（事件流 / 回包那一张），再等。"""
    wait = wait_seconds(error)
    note = {"code": code, "message": RUN_ERROR_SENTENCES[code], "waitSeconds": wait}
    notes = _NOTES.get()
    if notes is not None:
        notes.append(note)
    run_context = _RUN_CONTEXT.get()
    if run_context is not None:
        await run_context.emit(_event_class()(payload={**note, "source": _SOURCE.get()}))
    await sleep(wait)


def mark_retried(error: BaseException) -> None:
    try:
        setattr(error, _RETRIED_ATTR, True)
    except (AttributeError, TypeError):
        pass


def was_retried(error: BaseException | None) -> bool:
    seen = 0
    while error is not None and seen < 8:
        if getattr(error, _RETRIED_ATTR, False):
            return True
        error = error.__cause__ or error.__context__
        seen += 1
    return False
