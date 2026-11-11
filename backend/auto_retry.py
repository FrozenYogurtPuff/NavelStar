"""服务商临时出错时自动重试一次（作者 11-11「自动重试一次即可。而且重试的话，上一次也提示」；单子 orders/order-auto-retry-once.md，合同 contracts/auto-retry.json）。

- **在哪做**：模型客户端那一层，`settings.EffortRetryModel._completions_create` / `settings.ClaudeModel._messages_create` 那个「退一步重发」的循环里。
  那一下是建请求：流式请求在这里拿到的是响应头，还没有一个字、一个工具调用流出来；已经开始流以后断的不会回到这里，所以「吐了字、调了工具以后
  断的不重试」不用另判。模型客户端本身照旧 `max_retries=0`。
- **哪几路**：只在 `auto_retry_once` 打开的模型对象上（`settings.configured_model` 造的对话模型、`writer.writer_choice` 造的正文模型）；后台整理
  索引走 `settings.build_model`，不打开，照它自己的退避。
- **哪几类**（`retry_code`）：`run_errors` 认出来的 429（`provider_rate_limit`）、5xx / 连不上 / 超时（`provider_unavailable`）。别的照旧直接报。
- **几次、等多久**：1 次；等 `RETRY_WAIT_SECONDS`，429 带 Retry-After 的照它、封顶 `RETRY_AFTER_CAP_SECONDS`（`wait_seconds`）。
- **告诉前端**：重试那一刻、**等之前**，往这一轮的事件流里推一条 CUSTOM 事件 `AUTO_RETRY_EVENT`（`before_retry`），当场送到客户端（RETRY2，
  CONTROL 11-11）。~~`RunContext.emit`~~ 不行：pydantic-ai 在模型请求还没开始流的时候不往外交缓冲里的事件（`_agent_graph` 等 `stream_ready`
  时是干等），等完、第二次出了字才一起出来；两次都失败的那一条根本出不来。所以走旁路（`with_side_events`）：事件流那一层另起一个任务把整条
  agent 事件流转进一个队列，重试那一下把提示也放进同一个队列，事件流一拿到就交出去。写正文那一路（正文模型）跑在对话那一轮里面，旁路是同一条，
  `source` 标成 writer（`writing_as`）。不走事件流的（全自动替身那一步，`Agent.run`）记进 `collecting_notes` 那一份，回包里带出去。第二次又
  失败：异常上记一笔（`mark_retried`），RUN_ERROR 的 `rawEvent.autoRetried`、替身失败回包的 `autoRetried` 照它（`was_retried`）。
"""
from __future__ import annotations

import asyncio
import functools
from collections.abc import AsyncIterator, Callable, Iterator
from contextlib import contextmanager, suppress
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

# 这一轮事件流的旁路（`with_side_events`）、不走事件流时记到哪（`collecting_notes`）。都是 None：只重试、不说（测试直接打模型）。
_SIDE: ContextVar[Callable[[Any], None] | None] = ContextVar("auto_retry_side", default=None)
_SOURCE: ContextVar[str] = ContextVar("auto_retry_source", default="chat")
_NOTES: ContextVar[list[dict[str, Any]] | None] = ContextVar("auto_retry_notes", default=None)
# 等那几秒（测试换成不真等、记下等了多久）。
sleep = asyncio.sleep


@contextmanager
def writing_as(source: str) -> Iterator[None]:
    """这一段里重试的提示标成 `source`（写正文那一路是 writer）。"""
    token = _SOURCE.set(source)
    try:
        yield
    finally:
        _SOURCE.reset(token)


async def with_side_events(stream: AsyncIterator[Any]) -> AsyncIterator[Any]:
    """agent 的事件流原样往下交，中间插进重试的提示（`before_retry` 放进来的）——一放进来就交出去，不等 agent 那一条的下一个事件。

    agent 那一条整条在一个单独的任务里迭代（`pump`，一个任务从头到尾：pydantic-ai 里面的 `async with`、取消范围都在同一个任务里进出），
    事件和提示进同一个队列，按进队的先后交。这一层被取消 / 关掉（作者点停止、连接断了）时把那个任务也取消掉；agent 那一条抛的错原样抛出来
    （事件流的 `on_error` 照旧接）。旁路挂在 contextvar 上：任务是在挂上之后起的，agent 那一轮（连同写正文那个工具里调的正文模型）都看得见。"""
    queue: asyncio.Queue[tuple[str, Any]] = asyncio.Queue()
    # 一步一步来（同没套旁路的时候）：agent 那一条交出一个事件，等读的那一边把它交下去、来要下一个，才往下拉。不然 agent 跑在前头，事件流那一层
    # 在一步结束时读的「进行中那一份」（`_LiveRound.snapshot`）已经是后面那一步的了。旁路进来的提示不算在这里头。
    resume = asyncio.Event()

    async def pump() -> None:
        try:
            while True:
                try:
                    event = await anext(stream)
                except StopAsyncIteration:
                    queue.put_nowait(("end", None))
                    return
                queue.put_nowait(("event", event))
                try:
                    await resume.wait()
                except asyncio.CancelledError:
                    # 作者点了停止 / 连接断了，这时 agent 那一条正停在 yield 上：把取消送进去（同没套旁路时取消落在 agent 里面那样），它照常
                    # 收尾——说到一半的那段记成 interrupted、关掉模型那一次请求（`agent.dispatch` 存到停下那一刻靠它）。
                    athrow = getattr(stream, "athrow", None)
                    if athrow is not None:
                        with suppress(BaseException):
                            await athrow(asyncio.CancelledError())
                    raise
                resume.clear()
        except asyncio.CancelledError:
            raise
        except BaseException as error:  # noqa: BLE001 - 原样交给读的那一边抛
            queue.put_nowait(("error", error))

    token = _SIDE.set(lambda event: queue.put_nowait(("side", event)))
    try:
        task = asyncio.ensure_future(pump())
    finally:
        _SIDE.reset(token)
    try:
        while True:
            kind, value = await queue.get()
            if kind == "end":
                return
            if kind == "error":
                raise value
            yield value
            if kind == "event":
                resume.set()
    finally:
        if not task.done():
            task.cancel()
            with suppress(asyncio.CancelledError, Exception):
                await task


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
    side = _SIDE.get()
    if side is not None:
        side(_event_class()(payload={**note, "source": _SOURCE.get()}))  # 先推进流（当场交到客户端），再等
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
