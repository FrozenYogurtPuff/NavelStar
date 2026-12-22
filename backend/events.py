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
import logging
import threading
import weakref
from collections import deque
from collections.abc import AsyncGenerator, Callable
from typing import Any

BUFFER = 500
"""留最近多少条供断线重连补发。"""
HEARTBEAT_SECONDS = 15.0
"""多久没事件发一行注释保活（顺便看连接还在不在）。测试里调小。"""
RETRY_MS = 3000
"""告诉浏览器断了以后隔多久重连（SSE 的 `retry:`）。"""
SHUTDOWN_POLL_SECONDS = 0.5
"""流里多久看一次「服务这条流的 uvicorn 要退出了」（`server_exiting`）：要退出时开着的流最多再挂这么久。"""

_EXITING: weakref.WeakSet[asyncio.AbstractEventLoop] = weakref.WeakSet()
"""
要退出的那几个 uvicorn 的事件循环（`_hook_server_exit` 记）：流跑在服务它的那个 uvicorn 的循环里，见到自己的循环在这里就自己收尾（MCP 第一步 1b 门槛
@bd9430e 红 5 条查出来的，fe 代做后端，CONTROL 11-27 定）。

为什么要这一样：uvicorn 要退出时，先不收新连接，再**等开着的每一个回包都写完**才退出（`Server.shutdown` 的 `_wait_tasks_to_complete`，缺省不限时）。
推送流不会自己完——页面开着它就一直开着——所以没有这一样的话：8000 `--reload` 改代码那一下，重载器给旧进程发 SIGTERM、等它退出，旧进程等这条流，
重载卡死；便携版关程序（`launcher.Service.stop`）等满 15 秒；e2e 的 `stopBackend()` 5 秒后只能 SIGKILL。1a-2 加了 `/events` 以后一直没有页面真的
去连，1b 让每个页面都连上才暴露。流收尾以后浏览器照 `retry:` 自己重连，新的进程起来了照 `Last-Event-ID` 补发 / `reset`，一条都不丢。

按循环记、不用一个全进程的开关：一个进程里可以有好几个 uvicorn（pytest 里线程起的那几个），一个停了不能把别的那几个的流也收掉。

不在 lifespan 的 shutdown 里记：uvicorn 是等连接都收完**之后**才跑 lifespan shutdown，那时候已经晚了。也不改各处 `uvicorn.run(...)` 的参数
（`timeout_graceful_shutdown`）：那会连正在答的一轮一起掐断，而且起 uvicorn 的地方有十几处（开发版、便携版启动器、e2e 夹具）。
"""


def _hook_server_exit() -> bool:
    """
    接上「uvicorn 要退出了」的那一下：包一层 `uvicorn.server.Server.on_tick`，它交回 True（该退出了）时把当前的事件循环记进 `_EXITING`，再照原样交回。

    为什么挂在 `on_tick`：uvicorn 的主循环（`Server.main_loop`）每 0.1 秒 `await self.on_tick(counter)` 一次，**每一次都现查这个属性**，所以几时包上
    都算数；退出的三条路——收到 SIGTERM / SIGINT（`handle_exit` 立 `should_exit`）、便携版启动器直接立 `should_exit`、`limit_max_requests` 到数——
    最后都是它交回 True。~~包 `handle_exit`~~（sse-starlette 的办法）不够：uvicorn 装信号处理那一下绑的是当时的 `self.handle_exit`，命令行
    `--reload` 那条路是装完信号才导入 app（`Server.serve` 先进 `capture_signals` 再 `config.load()`），包上去已经晚了——8000 正好是这条路；便携版
    启动器又根本不经过它。

    导入这个模块时挂一次，整个进程只挂一层（包过的认得出来，热更新、重复导入不叠）。交回挂没挂上：没装 uvicorn、或者哪天 uvicorn 改了名字没有这个
    方法，就是没挂上——`test_mcp_1b` 那几条会红，不会悄悄失效。
    """
    try:
        from uvicorn.server import Server
    except ImportError:  # pragma: no cover - 后端一直带着 uvicorn
        return False
    original = getattr(Server, "on_tick", None)
    if original is None:  # pragma: no cover - uvicorn 改了名字：测试会红
        return False
    if getattr(original, "_navelstar_events_hook", False):
        return True

    async def on_tick(self: Any, counter: int) -> bool:
        should_exit: bool = await original(self, counter)
        if should_exit:
            loop = asyncio.get_running_loop()
            first = loop not in _EXITING
            _EXITING.add(loop)
            if first:
                _run_exit_callbacks(loop)
        return should_exit

    on_tick._navelstar_events_hook = True  # type: ignore[attr-defined]
    Server.on_tick = on_tick  # type: ignore[method-assign]
    return True


_EXIT_CALLBACKS: weakref.WeakKeyDictionary[asyncio.AbstractEventLoop, list[Callable[[], None]]] = weakref.WeakKeyDictionary()
"""uvicorn 一说要退出就要做的事（`on_server_exit` 登记），按事件循环记，同 `_EXITING`。"""


def on_server_exit(callback: Callable[[], None]) -> None:
    """登记一件「服务这个事件循环的 uvicorn 一说要退出就做」的事（自动备份关程序前补一份，BACKUP2）：在 lifespan 里调，循环就是那个 uvicorn 的。
    退出的三条路（信号、便携版启动器立 `should_exit`、`limit_max_requests`）都经过 `on_tick`，见 `_hook_server_exit`。每个循环只做一次；
    回调要快（在事件循环上跑），慢的活自己起线程。不是 uvicorn 起的（`TestClient`）永远不会调到，调用方在 lifespan 收尾时自己兜底。"""
    loop = asyncio.get_running_loop()
    _EXIT_CALLBACKS.setdefault(loop, []).append(callback)


def _run_exit_callbacks(loop: asyncio.AbstractEventLoop) -> None:
    for callback in _EXIT_CALLBACKS.pop(loop, []):
        try:
            callback()
        except Exception:  # 一件做不成不挡别的、不挡退出
            logging.getLogger(__name__).exception("server exit callback failed")


HOOKED = _hook_server_exit()
"""挂上了没有（`test_mcp_1b` 问它）。"""


def server_exiting() -> bool:
    """服务当前这条流的 uvicorn 要退出了没有（`_EXITING`）。不在事件循环里、或者不是 uvicorn 起的（`TestClient`）：没有。"""
    try:
        return asyncio.get_running_loop() in _EXITING
    except RuntimeError:
        return False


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
        idle = 0.0
        while True:
            # 服务这条流的 uvicorn 要退出了：这条流自己收尾（`server_exiting`），不让 uvicorn 等它。每隔一小会儿看一次，所以等事件不再一口气等满一个心跳。
            if server_exiting():
                return
            step = min(SHUTDOWN_POLL_SECONDS, HEARTBEAT_SECONDS)
            try:
                event = await asyncio.wait_for(queue.get(), timeout=step)
            except TimeoutError:
                idle += step
                if idle + 1e-9 < HEARTBEAT_SECONDS:
                    continue
                idle = 0.0
                if await disconnected():
                    return
                yield ": ping\n\n"
                continue
            idle = 0.0
            yield frame(event)
    finally:
        broadcaster.unsubscribe(queue)
