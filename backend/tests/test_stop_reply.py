"""回答到一半能停下（作者 2026-10-15：「发送消息后，发送栏的按钮变成停止，实装回答中停止功能，可以停止回复。」）——后端那一半。

前端点停止是掐断那一次 `POST /agent/chat`（`runtime.thread.cancelRun()` → `HttpAgent.abortRun()`）；Starlette 发现客户端走了，就取消读回包的那个
任务。这里照 `test_partial_round.py` 的造法：走产品入口 `agent.dispatch`，读回包的任务读到某一句就 `cancel()`。

要钉的：这一轮存到停下那一刻、记成「已停止」；说到一半的话留着；已经记进清单的提议在、能用；**参数流到一半的那一次提议不留**；正在线程里
写清单的那一条整条写完、补记进这一轮；模型那一次请求真断了（服务商那头看得到连接关了，不再往下吐）；停完马上发下一轮能正常回、看得见
停掉的那一轮。
"""
from __future__ import annotations

import asyncio
import json
import sqlite3
import threading
import time
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest
from pydantic_ai.messages import ModelResponse
from pydantic_ai.models.function import DeltaToolCall, FunctionModel

import backend.agent as agent_module
import backend.change_set as change_set_module
import backend.settings as settings_module
from backend.collab import load_thread

from .test_partial_round import THREAD, _calls, _response, _stored_rounds

BEAT_ARGS = {"action": "add", "id": None, "chapter_id": "c1", "after_id": None, "range_text": None, "color": None,
             "tail_following": None, "rationale": "建立节拍"}


def _beat(call_id: str, title: str, cut: int | None = None) -> DeltaToolCall:
    """一次 `propose_beat`；`cut` 给了就只流到参数的第 `cut` 个字（参数流到一半）。"""
    args = json.dumps({**BEAT_ARGS, "title": title}, ensure_ascii=False)
    return DeltaToolCall(name="propose_beat", json_args=args if cut is None else args[:cut], tool_call_id=call_id)


def _text(chunk: Any) -> str:
    return chunk.decode() if isinstance(chunk, bytes) else chunk


async def _stop_when(package: Path, run_id: str, user_message: str, seen_text: str) -> str:
    """发一轮，回包里一出现 `seen_text` 就停（取消读回包的任务 = 前端掐断请求）。回读到的那一截。"""
    response = await _response(package, run_id, user_message)
    seen: list[str] = []
    reached = asyncio.Event()

    async def read() -> None:
        async for chunk in response.body_iterator:
            seen.append(_text(chunk))
            if seen_text in "".join(seen):
                reached.set()

    reader = asyncio.create_task(read())
    await asyncio.wait_for(reached.wait(), 10)
    reader.cancel()
    with pytest.raises(asyncio.CancelledError):
        await reader
    return "".join(seen)


def _ended(package: Path) -> list[str | None]:
    thread = load_thread(package, THREAD)
    assert thread is not None
    return [one["ended"] for one in thread["rounds"]]


def _rows(package: Path, sql: str) -> list[tuple[Any, ...]]:
    conn = sqlite3.connect(package / "collab.sqlite3")
    try:
        return [tuple(row) for row in conn.execute(sql).fetchall()]
    finally:
        conn.close()


def test_stop_mid_sentence_keeps_what_was_said_and_marks_the_round_stopped(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    hang = asyncio.Event()

    async def stream_function(_messages: Any, _agent_info: Any):
        yield "第一句已经说出来了，"
        yield "第二句也说了一半"
        await hang.wait()

    monkeypatch.setattr(agent_module, "configured_model", lambda: FunctionModel(stream_function=stream_function))
    stream = asyncio.run(_stop_when(seeded, "run-1", "说点什么", "说了一半"))
    assert "RUN_FINISHED" not in stream
    [(user_message, messages)] = _stored_rounds(seeded)
    assert user_message == "说点什么"
    texts = [part.content for message in messages if isinstance(message, ModelResponse) for part in message.parts
             if part.part_kind == "text"]
    assert texts == ["第一句已经说出来了，第二句也说了一半"]
    # 变异点：断开之后不记「已停止」，这里是 [None]。
    assert _ended(seeded) == ["stopped"]
    thread = load_thread(seeded, THREAD)
    assert thread is not None and thread["rounds"][0]["assistantText"] == "第一句已经说出来了，第二句也说了一半"


def test_stop_between_two_proposals_keeps_the_first_whole_and_leaves_no_trace_of_the_second(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """第一条提议记进了清单；第二条的参数流到一半时停了：第一条在、能用，第二条一点影子都不留（清单里没有，这一轮的记录、对话回包里
    也没有那一次半截的调用）。"""
    turn = 0
    hang = asyncio.Event()

    async def stream_function(_messages: Any, _agent_info: Any):
        nonlocal turn
        turn += 1
        if turn == 1:
            yield {0: _beat("p-1", "节拍甲")}
        else:
            yield "第一条记好了，再提一条。"
            yield {0: _beat("p-2", "节拍乙", cut=40)}
            await hang.wait()

    monkeypatch.setattr(agent_module, "configured_model", lambda: FunctionModel(stream_function=stream_function))
    # 第二条那一次调用一出现在回包里就停：它的参数只流了一截（`cut=40`），后面的永远不来。
    asyncio.run(_stop_when(seeded, "run-1", "建两条节拍", '"p-2"'))
    items = _rows(seeded, "SELECT kind, status, payload_json FROM change_item ORDER BY position")
    assert [(kind, status, json.loads(payload)["title"]) for kind, status, payload in items] == [("beat.add", "pending", "节拍甲")]
    [(_, messages)] = _stored_rounds(seeded)
    # 变异点：停掉时照原样存（半截的那一次调用跟着存），这里多出 "p-2"。
    assert _calls(messages) == ["p-1"]
    thread = load_thread(seeded, THREAD)
    assert thread is not None
    [round_] = thread["rounds"]
    assert [one.get("callId") for one in round_["segments"] if one["kind"] == "tool"] == ["p-1"]
    assert [one["name"] for one in round_["toolCalls"]] == ["propose_beat"]
    assert round_["ended"] == "stopped"


def test_stop_while_a_proposal_is_being_written_writes_it_whole_and_records_it_in_the_round(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """停的那一刻，一条提议正在线程里写清单（事务开了、还没提交）：取消打不断线程，它**整条**写完——清单里那一条齐全、没有半截的行；这一轮
    的记录里也有它（存这一轮之后才落定，补记进来，`AgentDeps.close`）。

    那一条按住 0.3 秒才提交（模拟写得慢）：停掉那一轮收尾时要存这一轮，存的那一下等它的写锁（sqlite 忙等），它提交了才存得进去——所以不能
    等「存完」再放行，那样两边互等，最后 `database is locked`（第一次这么写过）。真的写清单只要几毫秒，这里是把它拉长。"""
    writing = threading.Event()
    release = threading.Event()
    real = change_set_module._ensure_change_set_in_connection

    def held(conn: sqlite3.Connection, *, thread_id: str, round_id: str) -> str:
        set_id = real(conn, thread_id=thread_id, round_id=round_id)
        writing.set()
        assert release.wait(10), "测试没放行"
        return set_id

    monkeypatch.setattr(change_set_module, "_ensure_change_set_in_connection", held)

    async def stream_function(_messages: Any, _agent_info: Any):
        yield "我提一条节拍。"
        yield {0: _beat("p-1", "节拍甲")}

    monkeypatch.setattr(agent_module, "configured_model", lambda: FunctionModel(stream_function=stream_function))

    async def run() -> None:
        response = await _response(seeded, "run-1", "建一条节拍")
        reader = asyncio.create_task(_drain(response))
        assert await asyncio.to_thread(writing.wait, 10), "那一条没开始写"
        threading.Timer(0.3, release.set).start()
        reader.cancel()
        with pytest.raises(asyncio.CancelledError):
            await reader
        assert _ended(seeded) == ["stopped"]
        deadline = time.monotonic() + 10
        while time.monotonic() < deadline and not _rows(seeded, "SELECT 1 FROM tool_call"):
            await asyncio.sleep(0.05)

    asyncio.run(run())
    items = _rows(seeded, "SELECT set_id, kind, payload_json FROM change_item")
    assert [(kind, json.loads(payload)["title"]) for _, kind, payload in items] == [("beat.add", "节拍甲")]
    sets = _rows(seeded, "SELECT id FROM change_set")
    assert [row[0] for row in sets] == [items[0][0]]
    calls = _rows(seeded, "SELECT tool_name, result_json FROM tool_call")
    # 变异点：存完这一轮之后到的不补记，这里是空的——清单上有这一条，这一轮里没有，下一轮 AI 不知道是自己提的。
    assert [(name, json.loads(result)["item"]["payload"]["title"]) for name, result in calls] == [("propose_beat", "节拍甲")]
    [(_, messages)] = _stored_rounds(seeded)
    assert _calls(messages) == []


async def _drain(response: Any) -> None:
    async for _ in response.body_iterator:
        pass


def test_the_next_round_right_after_a_stop_runs_and_sees_the_stopped_round(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """停掉以后马上发下一轮（不等上一轮存完）：不撞 409、不卡；下一轮读到的历史里有刚停掉的那一轮说到一半的话；开场盘点只在第一轮。"""
    turn = 0
    hang = asyncio.Event()
    second_saw: list[str] = []

    async def stream_function(messages: Any, _agent_info: Any):
        nonlocal turn
        turn += 1
        if turn == 1:
            yield "第一轮说到一半"
            await hang.wait()
        else:
            second_saw.append(json.dumps([repr(message) for message in messages], ensure_ascii=False))
            yield "第二轮答完了"

    monkeypatch.setattr(agent_module, "configured_model", lambda: FunctionModel(stream_function=stream_function))

    async def run() -> str:
        first = await _response(seeded, "run-1", "第一句")
        seen: list[str] = []
        reached = asyncio.Event()

        async def read() -> None:
            async for chunk in first.body_iterator:
                seen.append(_text(chunk))
                if "说到一半" in "".join(seen):
                    reached.set()

        reader = asyncio.create_task(read())
        await asyncio.wait_for(reached.wait(), 10)
        # 停掉、**不等**它收尾，紧跟着发下一轮。
        reader.cancel()
        second = await _response(seeded, "run-2", "第二句")
        chunks = [_text(chunk) async for chunk in second.body_iterator]
        with pytest.raises(asyncio.CancelledError):
            await reader
        return "".join(chunks)

    stream = asyncio.run(run())
    assert "RUN_FINISHED" in stream and "第二轮答完了" in stream
    # 变异点：下一轮不等上一轮收尾，读历史时那一轮还没存，这里看不见「第一轮说到一半」。
    assert "第一轮说到一半" in second_saw[0]
    assert [user for user, _ in _stored_rounds(seeded)] == ["第一句", "第二句"]
    assert _ended(seeded) == ["stopped", None]
    # 开场盘点只在第一轮：第二轮没有把这条对话当成新的。
    assert second_saw[0].count(agent_module.OPENING_LEAD) == 1


# ---------------------------------------------------------------------------
# 模型那一次请求真的断了
# ---------------------------------------------------------------------------


class SlowProvider:
    """本机的 OpenAI 兼容服务商，一个字一个字慢慢吐（50ms 一次、最多 100 次），记下吐了几次、对面什么时候走的。"""

    def __init__(self) -> None:
        self.sent = 0
        self.gone_at: float | None = None
        self.finished = False
        provider = self

        class Handler(BaseHTTPRequestHandler):
            protocol_version = "HTTP/1.0"

            def log_message(self, *_args: Any) -> None:
                return

            def do_POST(self) -> None:
                self.rfile.read(int(self.headers["Content-Length"]))
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.end_headers()
                try:
                    for index in range(100):
                        payload = {"id": "c", "object": "chat.completion.chunk", "created": 0, "model": "slow",
                                   "choices": [{"index": 0, "delta": {"content": "字" if index else "开始说"}, "finish_reason": None}]}
                        self.wfile.write(f"data: {json.dumps(payload, ensure_ascii=False)}\n\n".encode())
                        self.wfile.flush()
                        provider.sent += 1
                        time.sleep(0.05)
                    self.wfile.write(b"data: [DONE]\n\n")
                    provider.finished = True
                # 认 ConnectionError（BrokenPipe / ConnectionReset / ConnectionAborted 的共同父类）：Windows 上对面断开
                # 抛的是 ConnectionAbortedError（WinError 10053），只认前两种就记不上 gone_at（10-15 portable-25）。
                except ConnectionError:
                    provider.gone_at = time.monotonic()

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.base_url = f"http://127.0.0.1:{self.server.server_address[1]}/v1"
        threading.Thread(target=self.server.serve_forever, daemon=True).start()

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()


@pytest.fixture
def slow_provider(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[SlowProvider]:
    monkeypatch.setattr(settings_module, "_EFFORT_CEILING", {})
    fake = SlowProvider()
    config = tmp_path / "config"
    config.mkdir(parents=True, exist_ok=True)
    (config / "settings.json").write_text(json.dumps({
        "version": 3,
        "profiles": [{"id": "p1", "name": "慢", "baseUrl": fake.base_url, "apiKey": "", "keyless": True, "enabled": True,
                      "enabledModels": ["slow"], "availableModels": ["slow"], "protocol": "openai"}],
        "agent": {"profileId": "p1", "profileName": "慢", "model": "slow", "reasoningEffort": "medium"},
    }, ensure_ascii=False), encoding="utf-8")
    try:
        yield fake
    finally:
        fake.close()


def test_stopping_closes_the_model_request(seeded: Path, slow_provider: SlowProvider) -> None:
    """产品的模型（`configured_model` 现建的 `EffortRetryModel`）连着一个真的本机服务：停下之后，服务商那头写不出去了（连接关了），
    没把 100 个字吐完——不是前端不显示了、后端还在跑、还在扣 token。"""

    async def run() -> float:
        await _stop_when(seeded, "run-1", "慢慢说", "开始说")
        stopped_at = time.monotonic()
        # 在同一个事件循环里等（真服务器的循环停下之后还转着）。~~原来出了 `asyncio.run` 再等~~：循环收尾会取消剩下的任务，
        # 产品停下时没关的那一次请求也被它关掉，「停下不关连接」照样绿（10-15 刀：另起任务读模型、停下不取消）。
        deadline = stopped_at + 5
        while time.monotonic() < deadline and slow_provider.gone_at is None and not slow_provider.finished:
            await asyncio.sleep(0.05)
        return stopped_at

    stopped_at = asyncio.run(run())
    assert not slow_provider.finished
    assert slow_provider.gone_at is not None
    assert slow_provider.gone_at - stopped_at < 2
    assert slow_provider.sent < 60
    assert _ended(seeded) == ["stopped"]
