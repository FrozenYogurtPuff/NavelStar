"""后端低项打包（单子 order-be-low-items，EXP-BATCH2 单 7 · L2 / L5 / L6 / L7）的判据。

- L2：正文模型写完、正在记进提议列表时作者点停止：提议在、交接单是「已经写成」、这一轮有那一次 `write_prose` 的记录。
- L5：库里有一份时间在未来的自动存档（电脑时钟快过）：今天存的几份照规矩留着。
- L6：正文、卡、时间轴撞上别的写入：回 503 `write_busy`，不先卡 5 秒。
- L7：一轮对话开场读书 / 读历史 / 核批准、读章那个工具、全自动模式那一步读对话和待处理：都不在事件循环上跑。

走产品入口：一轮对话走 `POST /agent/chat`（停止那一条直接走 `agent.dispatch`，同 `test_writer_handoff`），全自动模式走 `POST …/auto-step`，写入走各自的接口。
"""
from __future__ import annotations

import asyncio
import json
import sqlite3
import threading
import time
from collections.abc import Callable
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

import backend.agent as agent_module
import backend.auto_step as auto_step_module
import backend.collab as collab_module
import backend.history as history_module
from backend.app import create_app
from backend.change_set import list_thread_items
from backend.collab import load_thread, running_rounds
from backend.history import create_version, list_versions
from backend.storage import WRITE_BUSY_TIMEOUT_SECONDS, create_package, package_db_path

from .test_auto_step import GOAL, SAY, _chat, _chat_model, _propose, _stand_in, _StandIn, _step
from .test_writer_handoff import (
    APPROVE,
    CONTEXT,
    FIRST,
    FOCUS,
    THREAD,
    _approve_directly,
    _drafted,
    _handoffs,
    _results,
    _settings,
    fresh_provider_memory,
    make_book,
)


@pytest.fixture(autouse=True)
def _fresh_provider_memory(monkeypatch: pytest.MonkeyPatch) -> None:
    fresh_provider_memory(monkeypatch)


@pytest.fixture
def book(tmp_path: Path) -> Path:
    return make_book(tmp_path)


async def _until(check: Callable[[], bool], what: str, timeout: float) -> None:
    deadline = time.monotonic() + timeout
    while not check():
        assert time.monotonic() < deadline, f"等了 {timeout:g} 秒还没等到：{what}"
        await asyncio.sleep(0.01)


# —— L2：停在记进提议列表那一下 ——


def test_stopping_while_the_written_prose_is_being_recorded_keeps_the_proposal_the_handoff_and_the_call(
    book: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """正文模型写完了，正在记进清单（大书上要几遍 `load_work`、合并的深拷贝，0.3–1 秒）时作者点了停止：线程停不下，那一条照样记进去——
    交接单就得是「已经写成」、连着那一条；这一轮里有那一次 `write_prose`（停下以后补记的）；这一轮等它记完才划掉。
    刀：记账那一下不 `shield`（停止连着把它取消）→ 交接单回待批准、这一轮没有那一次调用，红在交接单那一句。"""
    _settings()
    _, one = _drafted(book, monkeypatch, prose=[FIRST])
    entered, left = threading.Event(), threading.Event()
    real = agent_module._record_prose

    def slow_record(deps: Any, handoff: Any, prose: str) -> dict[str, Any]:
        entered.set()
        time.sleep(0.5)
        try:
            return real(deps, handoff, prose)
        finally:
            left.set()

    monkeypatch.setattr(agent_module, "_record_prose", slow_record)

    async def run() -> None:
        response = await _approve_directly(book, one["id"], "run-stop-recording")

        async def read() -> None:
            async for _chunk_bytes in response.body_iterator:
                pass

        reader = asyncio.create_task(read())
        await _until(entered.is_set, "开始记进清单", 10)
        reader.cancel()
        with pytest.raises(asyncio.CancelledError):
            await reader
        # 停下那一刻还在记：这一轮还挂着（`deps.hold`），记完、补记完才划掉。
        await _until(lambda: left.is_set() and not running_rounds(book, THREAD), "记完、这一轮划掉", 10)

    asyncio.run(run())
    items = list_thread_items(book, THREAD)
    assert len(items) == 1, items
    after = _handoffs(book)[0]
    assert (after["status"], after["proposalItemId"], after["lastError"]) == ("written", items[0]["id"], None)
    thread = load_thread(book, THREAD)
    assert thread is not None
    assert [one_round["ended"] for one_round in thread["rounds"]] == [None, "stopped"]
    written = [call["result"] for call in thread["rounds"][1]["toolCalls"] if call["name"] == "write_prose"]
    assert [result["item"]["id"] for result in written] == [items[0]["id"]]


# —— L5：时间在未来的自动存档 ——


def test_a_future_dated_automatic_point_does_not_thin_out_todays_points(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """电脑时钟快过 40 天时存下过一份自动存档；改回来以后今天照常存了四份（含一份「删除……前」）：四份都留着，那一份未来的也留着。清理照旧在干活：
    十天前同一天的两份只留晚的那一份。刀：清理按库里最新那一份的时间算 → 今天这几份当成 40 天前的、一周只留一份，红在今天那一句。"""
    monkeypatch.setattr(history_module, "LOCAL_ZONE", UTC)
    path = tmp_path / "时钟.navelstar"
    create_package(path, {"title": "时钟", "chapters": [{"id": "c", "position": 0, "title": "章", "text": ""}]})
    now = datetime.now(UTC)
    ten_days_ago = (now - timedelta(days=10)).replace(hour=12, minute=0, second=0, microsecond=0)
    early = create_version(path, source="session", label="十天前早", created_at=ten_days_ago)["id"]
    late = create_version(path, source="session", label="十天前晚", created_at=ten_days_ago + timedelta(minutes=1))["id"]
    future = create_version(path, source="session", label="时钟快过时存的", created_at=now + timedelta(days=40))["id"]
    # 今天这几份不给时刻，同产品（`created_at` 是现在）。
    today = [create_version(path, source=source, label=label)["id"] for source, label in (
        ("session", "当天第一次改动前"), ("before-apply", "应用变更前 · 第3章"),
        ("before-delete", "删除文件夹「旧稿」前"), ("before-apply", "应用变更前 · 第4章"),
    )]
    kept = {row["id"] for row in list_versions(path)}
    assert [one for one in today if one not in kept] == []
    assert future in kept
    assert (late in kept, early in kept) == (True, False)


# —— L6：撞上写锁 ——


def test_writes_that_run_into_another_writer_answer_503_write_busy_without_hanging(seeded: Path) -> None:
    """另一个连接占着写锁（`BEGIN IMMEDIATE`）：存正文、改卡、改时间轴各撞一次，都回 503 `write_busy`，等不过 `WRITE_BUSY_TIMEOUT_SECONDS` 太多；
    放开以后同样三笔都存得进去（503 是锁闹的，不是请求本身不对）。刀：不设等待、不翻 503 → 每一笔先卡 5 秒再 500。"""
    client = TestClient(create_app(seeded), raise_server_exceptions=False)
    # 开书、迁移、建派生目录都在锁外先做完。
    assert client.get("/work").status_code == 200
    writes: dict[str, Callable[[], Any]] = {
        "正文": lambda: client.put("/chapters/c1/text", json={"text": "撞上写锁的那一笔。"}),
        "卡": lambda: client.put("/cards/concept/k1/text", json={"timePointId": None, "text": "撞上写锁的那一笔。"}),
        "时间轴": lambda: client.patch("/time-nodes/t1", json={"title": "撞上写锁的那一笔"}),
    }
    holder = sqlite3.connect(package_db_path(seeded), isolation_level=None)
    seen: dict[str, tuple[int, Any, bool]] = {}
    try:
        holder.execute("BEGIN IMMEDIATE")
        for name, write in writes.items():
            started = time.monotonic()
            response = write()
            spent = time.monotonic() - started
            body = response.json() if response.headers.get("content-type", "").startswith("application/json") else None
            seen[name] = (response.status_code, body.get("error") if isinstance(body, dict) else body,
                          spent < WRITE_BUSY_TIMEOUT_SECONDS + 1.5)
    finally:
        holder.rollback()
        holder.close()
    assert seen == {name: (503, "write_busy", True) for name in writes}
    assert {name: write().status_code for name, write in writes.items()} == {name: 200 for name in writes}


# —— L7：不在事件循环上读 ——


def _on_the_loop() -> bool:
    try:
        asyncio.get_running_loop()
    except RuntimeError:
        return False
    return True


class _Where:
    """记下这几样每一次是在哪儿跑的：这个线程上有没有正在跑的事件循环（有就是在事件循环上，整个服务跟着停）。"""

    def __init__(self) -> None:
        self.calls: list[tuple[str, bool]] = []

    def watch(self, monkeypatch: pytest.MonkeyPatch, owner: Any, name: str) -> None:
        real = getattr(owner, name)

        def watched(*args: Any, **kwargs: Any) -> Any:
            self.calls.append((name, _on_the_loop()))
            return real(*args, **kwargs)

        monkeypatch.setattr(owner, name, watched)

    def names(self) -> set[str]:
        return {name for name, _ in self.calls}

    def on_the_loop(self) -> list[str]:
        return sorted({name for name, loop in self.calls if loop})


# 读历史那一下是 `load_history_layout`（同 `load_history`，多交回按轮怎么切，调试页记第一次请求用，单子 order-debug-mode）。
ROUND_READS = ("load_work", "load_history_layout", "_approve", "list_handoffs", "pending_text", "_proposal_outcomes", "_chapter_recap",
               "read_chapter", "summary_reader")


def test_a_round_reads_the_book_the_history_and_a_chapter_off_the_event_loop(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """作者批准交接单的那一轮（带前情提要）：开场读整本书、读这条对话的历史、核批准、待批准那几张、提议结局、前情提要，对话模型调一次 read_chapter
    （叠提议、读摘要）——都在线程里跑，不在事件循环上。刀：照旧在事件循环上读（`dispatch` 那几处、`read_chapter_tool`）→ 那几样记成在事件循环上。"""
    _settings()
    _, one = _drafted(book, monkeypatch, prose=[FIRST], script_tail=[[("read_chapter", {"chapter_id": "c3"})], "写好了。"])
    where = _Where()
    for name in ROUND_READS:
        where.watch(monkeypatch, agent_module, name)
    client = TestClient(create_app(book))
    response = client.post("/agent/chat", headers={"x-agent-thread-id": THREAD, "x-agent-focus": json.dumps(FOCUS)}, json={
        "threadId": THREAD, "runId": "run-2", "messages": [{"id": "m-run-2", "role": "user", "content": APPROVE}], "tools": [], "context": [],
        "forwardedProps": {"contextText": CONTEXT, "includeRecap": True, "approveHandoff": {"id": one["id"], "version": one["version"]}},
    })
    assert response.status_code == 200, response.text
    assert "RUN_ERROR" not in response.text, response.text[-1500:]
    assert _results(book, "read_chapter")[0]["found"] is True
    assert _handoffs(book)[0]["status"] == "written"
    # 每一样都真走到了（没走到的「不在事件循环上」不算数）。
    assert where.names() >= set(ROUND_READS), sorted(set(ROUND_READS) - where.names())
    assert where.on_the_loop() == []


def test_an_auto_step_reads_the_thread_and_the_pending_proposals_off_the_event_loop(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """全自动模式替作者走一步：读整条对话、读整本书核待处理的那几条，在线程里跑。刀：照旧在事件循环上读 → 这两样记成在事件循环上。"""
    monkeypatch.setattr(agent_module, "configured_model", lambda *_: _chat_model(offer_directions=True))
    client = TestClient(create_app(seeded))
    assert _chat(client, GOAL, run_id="run-goal").status_code == 200
    free = _propose(seeded, "propose_chapter", action="rename", id="c1", title="入司之夜")
    _stand_in(monkeypatch, _StandIn({"decisions": [{"itemId": free, "decision": "adopt"}], "next": SAY}))
    where = _Where()
    where.watch(monkeypatch, collab_module, "load_thread")
    where.watch(monkeypatch, auto_step_module, "pending_proposals")
    response = _step(client)
    assert response.status_code == 200, response.text
    assert response.json()["decisions"][0]["itemId"] == free
    assert where.names() >= {"load_thread", "pending_proposals"}
    assert where.on_the_loop() == []
