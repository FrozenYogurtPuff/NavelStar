"""全自动模式里作者点了「停止」（单子 order-be-auto-stop，EXP-BATCH5 单 23 · R3）：`POST /agent/threads/{thread_id}/auto-step/stop`。

前端掐断 `auto-step` 那一次请求，后端不会因为断开停下（uvicorn h11 的 `connection_lost` 只置 `disconnected`；`@app.middleware("http")` 走
BaseHTTPMiddleware，接口在任务里跑、中间不听断开）。所以前端另发这一条明说「这一次全自动停了」，后端记在进程里，`run_auto_step` 在三处看它：
一进来（不问模型）、模型回来以后写书之前（一条不写）、每写一条之前（接在 `adopt_items` 的 `still_open` 上，`_gate` 每一条都过一次）。

- 按书（解析过的路径，同 `collab.running_rounds`）+ `thread_id` + `runId` 记。前端每次开全自动起一个新的 `runId`（`autoMode.newAutoRunId`），
  停下的那一个以后不会再用；记最近 `KEEP_STOPPED` 个，再早的忘掉。只记在内存里：进程重启了就忘了，在路上的那一步跟着进程一起没了。
- 这一次有一步正在后端跑（`begin` 到 `end` 之间，`Flight`）：模型那一次还没回来的当场取消（省一次调用）；`stop` 等它收完再回，回它停下生效之前
  已经写进书的条目 id（`Flight.adopted`，`adopt_on_backend` 每写成一条记一条）。正在写的那一条写完为止（线程取消不了）。
- 同一把线程锁：`is_stopped` 在采纳那一趟的线程里问（`adopt_items` 的 `still_open`）。
"""
from __future__ import annotations

import asyncio
import logging
import threading
from collections import OrderedDict
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

# 停下的那一步记成什么（`next.kind` 是 `author_stopped`）：给人看的那一句；拍了没做的那几条挪进 `dropped` 时的 `why`。合同 `contracts/auto-stop.json`。
STOPPED_KIND = "author_stopped"
STOPPED_REASON = "点了停止"
STOPPED_WHY = "点了停止，这一条没做"
# stop 等在跑的那一步收完最多等几秒：模型那一次能取消就取消，剩下的只有正在写的那一条，平常几十毫秒；等满了照已经写进书的那几条回。
STOP_WAIT_SECONDS = 60.0
# 记住最近停下的几次全自动（一次一个 runId）。
KEEP_STOPPED = 1024

_LOG = logging.getLogger("uvicorn.error")

Key = tuple[str, str, str]


@dataclass(eq=False)
class Flight:
    """这一次全自动在后端跑着的一步（`run_auto_step` 一进来 `begin`、收尾 `end`）。"""

    done: asyncio.Event = field(default_factory=asyncio.Event)
    # 这一步写进书的条目 id，按写的先后（采纳那一趟的线程里一条一条加）。
    adopted: list[str] = field(default_factory=list)
    # 模型那一次（还没回来时 `stop` 当场取消它）。
    model_call: asyncio.Future[Any] | None = None


_lock = threading.Lock()
_stopped: OrderedDict[Key, None] = OrderedDict()
_flights: dict[Key, list[Flight]] = {}


def _key(package: str | Path, thread_id: str, run_id: str) -> Key:
    return (str(Path(package).expanduser().resolve()), thread_id, run_id)


def is_stopped(package: str | Path, thread_id: str, run_id: str) -> bool:
    with _lock:
        return _key(package, thread_id, run_id) in _stopped


def begin(package: str | Path, thread_id: str, run_id: str) -> Flight:
    flight = Flight()
    with _lock:
        _flights.setdefault(_key(package, thread_id, run_id), []).append(flight)
    return flight


def end(package: str | Path, thread_id: str, run_id: str, flight: Flight) -> None:
    key = _key(package, thread_id, run_id)
    with _lock:
        held = _flights.get(key, [])
        if flight in held:
            held.remove(flight)
        if not held:
            _flights.pop(key, None)
    flight.done.set()


async def stop(package: str, thread_id: str, run_id: str) -> list[str]:
    """记下这一次全自动停了；有一步正在后端跑的，等它收完，回它停下生效之前已经写进书的条目 id（按写的先后）。没有在跑的马上回 `[]`。"""
    key = _key(package, thread_id, run_id)
    with _lock:
        _stopped[key] = None
        _stopped.move_to_end(key)
        while len(_stopped) > KEEP_STOPPED:
            _stopped.popitem(last=False)
        flights = list(_flights.get(key, ()))
    for flight in flights:
        call = flight.model_call
        if call is not None and not call.done():
            call.cancel()
    adopted: list[str] = []
    for flight in flights:
        try:
            await asyncio.wait_for(flight.done.wait(), STOP_WAIT_SECONDS)
        except TimeoutError:
            _LOG.warning("auto step stop waited %ss and the step is still running: thread=%s run=%s", STOP_WAIT_SECONDS, thread_id, run_id)
        adopted.extend(flight.adopted)
    return adopted
