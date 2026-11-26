"""后台 → 页面的推送（作者 11-25 / 11-26；设计 docs/ai-decide/design-mcp.md 第四节，MCP 第一步 1a-2）。

网页现在不会自己发现书被别处改了：页面接 AI 采纳，靠的是协作栏正在跟着的那一轮回包；外面的 AI 工具经 MCP 改的、提的，页面完全不知道。这里是一个
进程内的小广播站，`GET /events`（服务器推送事件，浏览器 `EventSource`）把「什么变了」推给开着的页面，**只推编号，不推书的内容**——页面自己去取。

- **事件**（`kind`）：
  - `book`：书被写了（外面那一路采纳），带写完那一刻的 `revision`；
  - `items`：某条对话的清单变了（记了提议、拒了、采纳了、交接单写成记了一条）；
  - `rounds`：某条外部对话开了一轮（`state=open`）、多了一次调用（`call`，被后台退回的那一次带 `refused: true`）、收了尾（`closed`）；
  - `handoffs`：某张交接单的状态变了（起草、批准、写成、退回待批准）；
  - `refused`：外面的工具没开轮就调（记进 `mcp_refused` 那本账）；
  - `package`：开着的书换了（切书、导入），带新的代次。
  每一条都带 `generation`（发出那一刻开着的书的代次）：页面换过书，旧代次的事件不理。
- **编号**：一条一个递增的 `id`（SSE 的 `id:`）。断线重连时浏览器自己带 `Last-Event-ID`：留着的最近 `BUFFER` 条里比它新的照补；它比留着的最早那一条还早
  （漏得太多），先发一条 `reset`，页面整份重读。
- **连上那一下**先发一条 `ready`（当前代次、书的 revision），页面拿它和自己手上的比；之后每 `HEARTBEAT_SECONDS` 秒没事件就发一行注释保活，顺便看连接还在不在。
- 第一步只有外面那一路（`mcp_server`）和切书发事件；网页自己的写照旧走自己的回执。以后别的路要接，往同一个广播站里发就行。
"""
from __future__ import annotations

import asyncio
import json
import threading
from collections import deque
from collections.abc import AsyncGenerator, Callable
from typing import Any

BUFFER = 500
"""留最近多少条供断线重连补发。"""
HEARTBEAT_SECONDS = 15.0
"""多久没事件发一行注释保活（顺便看连接还在不在）。测试里调小。"""
RETRY_MS = 3000
"""告诉浏览器断了以后隔多久重连（SSE 的 `retry:`）。"""

KINDS = frozenset({"book", "items", "rounds", "handoffs", "refused", "package"})


class Broadcaster:
    """一个 app 一个。`publish` 在哪个线程调都行（不在事件循环上时转交给循环）；`subscribe` / `unsubscribe` 在事件循环上调。"""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._seq = 0
        self._buffer: deque[dict[str, Any]] = deque(maxlen=BUFFER)
        self._queues: set[asyncio.Queue[dict[str, Any]]] = set()
        self._loop: asyncio.AbstractEventLoop | None = None

    def publish(self, kind: str, **fields: Any) -> dict[str, Any]:
        """记一条、交给每个连着的页面。交回那一条（带 `id`）。"""
        if kind not in KINDS:
            raise ValueError(f"unknown event kind: {kind}")
        with self._lock:
            self._seq += 1
            event = {"id": self._seq, "kind": kind, **{key: value for key, value in fields.items() if value is not None}}
            self._buffer.append(event)
            queues = list(self._queues)
            loop = self._loop
        for queue in queues:
            self._deliver(loop, queue, event)
        return event

    @staticmethod
    def _deliver(loop: asyncio.AbstractEventLoop | None, queue: asyncio.Queue[dict[str, Any]], event: dict[str, Any]) -> None:
        try:
            running = asyncio.get_running_loop()
        except RuntimeError:
            running = None
        if loop is not None and running is not loop:
            loop.call_soon_threadsafe(queue.put_nowait, event)
        else:
            queue.put_nowait(event)

    def subscribe(self, last_id: int | None) -> tuple[asyncio.Queue[dict[str, Any]], list[dict[str, Any]], bool]:
        """连上一个页面：交回（它的队列，要补发的那几条，要不要先发 `reset`）。`last_id` 是浏览器带的 `Last-Event-ID`（没有是 `None`）。"""
        queue: asyncio.Queue[dict[str, Any]] = asyncio.Queue()
        with self._lock:
            self._loop = asyncio.get_running_loop()
            self._queues.add(queue)
            if last_id is None:
                return queue, [], False
            oldest = self._buffer[0]["id"] if self._buffer else self._seq + 1
            if last_id < oldest - 1:
                return queue, [], True
            return queue, [event for event in self._buffer if event["id"] > last_id], False

    def unsubscribe(self, queue: asyncio.Queue[dict[str, Any]]) -> None:
        with self._lock:
            self._queues.discard(queue)

    @property
    def listeners(self) -> int:
        with self._lock:
            return len(self._queues)

    @property
    def last_id(self) -> int:
        with self._lock:
            return self._seq


def frame(event: dict[str, Any]) -> str:
    """一条事件的 SSE 写法：`id:` 是编号，`event:` 是类，`data:` 是整条（JSON，一行）。"""
    return f"id: {event['id']}\nevent: {event['kind']}\ndata: {json.dumps(event, ensure_ascii=False)}\n\n"


def parse_last_id(raw: str | None) -> int | None:
    if raw is None or not raw.strip():
        return None
    try:
        value = int(raw.strip())
    except ValueError:
        return None
    return value if value >= 0 else None


async def stream(broadcaster: Broadcaster, last_id: int | None, ready: dict[str, Any], disconnected: Callable[[], Any]) -> AsyncGenerator[str, None]:
    """`GET /events` 的流：先 `retry:` 和 `ready`，再补发漏掉的（或 `reset`），之后来一条推一条；没事件就隔一阵发一行注释、看连接还在不在。"""
    queue, replay, reset = broadcaster.subscribe(last_id)
    try:
        yield f"retry: {RETRY_MS}\n\n"
        yield f"event: ready\ndata: {json.dumps({**ready, 'lastId': broadcaster.last_id}, ensure_ascii=False)}\n\n"
        if reset:
            yield f"event: reset\ndata: {json.dumps({'lastId': broadcaster.last_id})}\n\n"
        for event in replay:
            yield frame(event)
        while True:
            try:
                event = await asyncio.wait_for(queue.get(), timeout=HEARTBEAT_SECONDS)
            except TimeoutError:
                if await disconnected():
                    return
                yield ": ping\n\n"
                continue
            yield frame(event)
    finally:
        broadcaster.unsubscribe(queue)
