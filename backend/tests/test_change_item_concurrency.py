"""一次模型回复里的多个 propose_* 会被 pydantic-ai 并发执行（同步工具进线程池）。

作者 09-27：「为什么还会 UNIQUE constraint failed: change_item.set_id, change_item.position」——
`append_item` 先读 `MAX(position)+1` 再插入，中间没有写锁，两条同时读到同一个号，第二条插入撞唯一约束，
异常冒出工具，整轮 RUN_ERROR。

**怎么让它稳定复现**：把 change_set 模块拿到的连接包一层，在读到某个 MAX 之后让所有线程在一个栅栏上
碰头。没有写锁时大家都读完同一个号才一起往下写，必撞；有写锁时别人进不了读这一步，栅栏等不满，
超时就放行（每条测试多花一次超时）。
"""
from __future__ import annotations

import json
import sqlite3
import threading
from collections.abc import Callable
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import pytest
from pydantic_ai.models.function import DeltaToolCall, FunctionModel

import backend.agent as agent_module
import backend.change_set as change_set_module
from backend.change_set import append_item

from .conftest import run_agui_dispatch

PARALLEL = 8
MEET_TIMEOUT = 1.0
READ_POSITION = "SELECT COALESCE(MAX(position),-1)+1"
READ_VARIANT = "SELECT COALESCE(MAX(variant_index),0)+1"
READ_SET = "SELECT id FROM change_set WHERE id=?"


class _Fetched:
    def __init__(self, rows: list[Any]) -> None:
        self._rows = rows

    def fetchone(self) -> Any:
        return self._rows[0] if self._rows else None

    def fetchall(self) -> list[Any]:
        return list(self._rows)


class _MeetAfterRead:
    """A collab connection that, after answering `prefix`, waits for the other threads."""

    def __init__(self, conn: sqlite3.Connection, prefix: str, barrier: threading.Barrier) -> None:
        self._conn = conn
        self._prefix = prefix
        self._barrier = barrier

    def execute(self, sql: str, params: Any = ()) -> Any:
        cursor = self._conn.execute(sql, params)
        if not sql.startswith(self._prefix):
            return cursor
        rows = cursor.fetchall()
        try:
            self._barrier.wait()
        except threading.BrokenBarrierError:
            pass  # 有写锁时别人进不来，等不满，超时放行。
        return _Fetched(rows)

    def __getattr__(self, name: str) -> Any:
        return getattr(self._conn, name)


def _meet_after(monkeypatch: pytest.MonkeyPatch, prefix: str, parties: int) -> None:
    barrier = threading.Barrier(parties, timeout=MEET_TIMEOUT)
    real_connect = change_set_module._connect
    monkeypatch.setattr(
        change_set_module, "_connect",
        lambda package: _MeetAfterRead(real_connect(package), prefix, barrier),
    )


def _together(count: int, work: Callable[[int], Any]) -> list[str]:
    with ThreadPoolExecutor(max_workers=count) as pool:
        futures = [pool.submit(work, index) for index in range(count)]
    return [str(error) for future in futures if (error := future.exception()) is not None]


def _beat(package: Path, round_id: str, title: str, *, thread_id: str = "t") -> dict[str, Any]:
    return append_item(
        package, thread_id=thread_id, round_id=round_id, kind="beat.add",
        target={"chapterId": "c1"}, payload={"title": title}, rationale="并发", base={},
    )


def _collab(package: Path, sql: str, params: tuple[Any, ...] = ()) -> list[tuple[Any, ...]]:
    conn = sqlite3.connect(package / "collab.sqlite3")
    try:
        return [tuple(row) for row in conn.execute(sql, params).fetchall()]
    finally:
        conn.close()


def test_parallel_appends_to_an_existing_round_take_distinct_positions(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    # 作者那一轮：头几条已经进了清单（清单已建好），后面一批并发的撞号。
    _beat(seeded, "r", "第一条")
    _meet_after(monkeypatch, READ_POSITION, PARALLEL)
    errors = _together(PARALLEL, lambda index: _beat(seeded, "r", f"并发第{index}条"))
    assert errors == []
    positions = [row[0] for row in _collab(seeded, "SELECT position FROM change_item WHERE set_id='r' ORDER BY position")]
    assert positions == list(range(PARALLEL + 1))


def test_parallel_first_appends_of_a_round_make_one_change_set(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    _meet_after(monkeypatch, READ_SET, PARALLEL)
    errors = _together(PARALLEL, lambda index: _beat(seeded, "fresh", f"并发第{index}条"))
    assert errors == []
    assert _collab(seeded, "SELECT id FROM change_set") == [("fresh",)]
    positions = [row[0] for row in _collab(seeded, "SELECT position FROM change_item ORDER BY position")]
    assert positions == list(range(PARALLEL))


def test_parallel_alternatives_in_one_group_take_distinct_variant_indexes(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    # 同一线程、同一章、同名的新增节拍是同一组备选；各在各的一轮里，位置互不相干，只剩组内序号会撞。
    for index in range(PARALLEL):
        _beat(seeded, f"round-{index}", f"占位{index}")
    _meet_after(monkeypatch, READ_VARIANT, PARALLEL)
    errors = _together(PARALLEL, lambda index: _beat(seeded, f"round-{index}", "同一个节拍"))
    assert errors == []
    indexes = sorted(row[0] for row in _collab(
        seeded, "SELECT variant_index FROM change_item WHERE payload_json=?",
        (json.dumps({"title": "同一个节拍"}, ensure_ascii=False, separators=(",", ":")),),
    ))
    assert indexes == list(range(1, PARALLEL + 1))


def test_parallel_proposals_in_one_model_reply_all_land_and_the_round_finishes(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    # 从真正的入口走：第一次回复提一条（建好清单），第二次回复并行提 N 条，第三次收尾。
    parallel = 6
    turn = 0

    def propose(call_id: str, title: str) -> DeltaToolCall:
        return DeltaToolCall(
            name="propose_beat",
            json_args=json.dumps({
                "action": "add", "id": None, "chapter_id": "c1", "after_id": None,
                "title": title, "range_text": None, "color": None, "tail_following": None,
                "rationale": "建立节拍",
            }, ensure_ascii=False),
            tool_call_id=call_id,
        )

    async def stream_function(_messages: Any, _agent_info: Any):
        nonlocal turn
        turn += 1
        if turn == 1:
            yield {0: propose("beat-first", "开场")}
        elif turn == 2:
            # 栅栏到这一批才装：装早了，第一次回复那一条会一个人等满超时、把栅栏弄坏，这一批就不碰头了。
            _meet_after(monkeypatch, READ_POSITION, parallel)
            yield {index: propose(f"beat-{index}", f"节拍{index}") for index in range(parallel)}
        else:
            yield "节拍都记进清单了"

    monkeypatch.setattr(agent_module, "configured_model", lambda: FunctionModel(stream_function=stream_function))
    status, stream = run_agui_dispatch(seeded, "beats-thread", "beats-run", "帮我分析这一章，建立节拍")
    assert status == 200
    assert "RUN_ERROR" not in stream, stream[stream.find("RUN_ERROR"):][:300]
    assert "RUN_FINISHED" in stream
    rows = _collab(seeded, "SELECT i.position FROM change_item i JOIN change_set s ON s.id=i.set_id "
                           "WHERE s.thread_id='beats-thread' ORDER BY i.position")
    assert [row[0] for row in rows] == list(range(parallel + 1))
    [(messages_json,)] = _collab(seeded, "SELECT messages_json FROM round WHERE thread_id='beats-thread'")
    returned = {
        part["tool_call_id"]
        for message in json.loads(messages_json)
        for part in message.get("parts", [])
        if part.get("part_kind") == "tool-return"
    }
    assert returned == {"beat-first", *(f"beat-{index}" for index in range(parallel))}
