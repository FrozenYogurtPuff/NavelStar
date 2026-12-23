"""设置里「用量」那一页（EXPORTUSE 第 2 节）：两本书、两个月、几个模型、几种花钱的步骤，逐格和手算的数对上。

数据直接写进协作库的那几张表（形状同 `collab._connect` 建的），口径在 `backend/usage_summary.py` 头上。
"""
from __future__ import annotations

import os
import sqlite3
import sys
import threading
import time
from collections.abc import Iterator
from datetime import UTC
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import pytest
from fastapi.testclient import TestClient
from pydantic_ai.messages import (
    ModelMessagesTypeAdapter,
    ModelRequest,
    ModelResponse,
    TextPart,
    UserPromptPart,
)
from pydantic_ai.usage import RequestUsage

from backend import usage_summary
from backend.app import create_app
from backend.collab import _connect
from backend.storage import closed_after, create_package
from backend.tests.conftest import book_in_works_root


@pytest.fixture(autouse=True)
def utc_calendar(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(usage_summary, "LOCAL_ZONE", UTC)


def _seed(title: str) -> dict[str, Any]:
    return {"title": title, "volumes": [], "chapters": [{"id": "c1", "volumeId": None, "position": 0, "title": "一", "text": "正文"}],
            "timeNodes": [], "lines": [], "nodes": [], "concepts": [], "relations": [], "materials": []}


def _legacy_messages(model: str, input_tokens: int, output_tokens: int) -> str:
    return ModelMessagesTypeAdapter.dump_json([
        ModelRequest(parts=[UserPromptPart(content="你好")]),
        ModelResponse(parts=[TextPart(content="好")], usage=RequestUsage(input_tokens=input_tokens, output_tokens=output_tokens), model_name=model),
    ]).decode()


class Book:
    def __init__(self, name: str, title: str) -> None:
        self.path = book_in_works_root(name)
        create_package(self.path, _seed(title))
        with closed_after(_connect(self.path)):
            pass
        self.db = sqlite3.connect(self.path / "collab.sqlite3")
        self.db.execute("INSERT INTO thread(id, focus_json, created_at, updated_at, status) VALUES ('t1', '{}', '2026-11-01T00:00:00+00:00', "
                        "'2026-11-01T00:00:00+00:00', 'archived')")

    def chat(self, round_id: str, at: str, model: str | None, requests: int | None, tokens: tuple[Any, Any, Any, Any] = (None,) * 4,
             *, deleted: bool = False, messages: str = "[]") -> None:
        self.db.execute("INSERT INTO round(id, thread_id, created_at, user_message, messages_json, focus_json, deleted_at) "
                        "VALUES (?, 't1', ?, '问', ?, '{}', ?)", (round_id, at, messages, at if deleted else None))
        if requests is not None:
            self.db.execute("INSERT INTO round_usage(round_id, run_id, requests, input_tokens, output_tokens, cache_read_tokens, "
                            "cache_write_tokens, elapsed_ms) VALUES (?, ?, ?, ?, ?, ?, ?, 1000)", (round_id, round_id, requests, *tokens))
        if model is not None:
            self.db.execute("INSERT INTO round_model(round_id, source, profile_id, profile_name, model, reasoning_effort, sent_efforts_json, "
                            "responded_json) VALUES (?, 'settings', 'p1', '甲档', ?, NULL, '[]', '[]')", (round_id, model))

    def writer(self, round_id: str, model: str, tokens: tuple[Any, Any, Any, Any], calls: int = 1) -> None:
        self.db.execute("INSERT INTO round_writer(round_id, profile_name, model, reasoning_effort, uses_chat_model, calls, input_tokens, "
                        "output_tokens, cache_read_tokens, cache_write_tokens, elapsed_ms) VALUES (?, '甲档', ?, NULL, 0, ?, ?, ?, ?, ?, 10)",
                        (round_id, model, calls, *tokens))

    def persona(self, round_id: str, at: str, model: str, tokens: tuple[Any, Any, Any, Any], *, sent: int = 1, status: str = "done") -> None:
        self.db.execute("INSERT INTO round_persona(round_id, thread_id, persona_id, name, status, rewritten_text, original_text, profile_name, "
                        "model, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, elapsed_ms, created_at, sent) "
                        "VALUES (?, 't1', 'pp', '人设', ?, '改', '原', '甲档', ?, ?, ?, ?, ?, 10, ?, ?)",
                        (round_id, status, model, *tokens, at, sent))

    def title(self, round_id: str, at: str, model: str, tokens: tuple[Any, Any, Any, Any], *, outcome: str = "kept") -> None:
        self.db.execute("INSERT INTO round_title(round_id, thread_id, outcome, instructions, prompt, profile_name, model, input_tokens, "
                        "output_tokens, cache_read_tokens, cache_write_tokens, elapsed_ms, created_at) "
                        "VALUES (?, 't1', ?, 'i', 'p', '甲档', ?, ?, ?, ?, ?, 10, ?)", (round_id, outcome, model, *tokens, at))

    def spend(self, kind: str, at: str, model: str, tokens: tuple[Any, Any, Any, Any]) -> None:
        self.db.execute("INSERT INTO spend_record(kind, model, profile_id, calls, input_tokens, output_tokens, cache_read_tokens, "
                        "cache_write_tokens, ended_at) VALUES (?, ?, 'p1', 1, ?, ?, ?, ?, ?)", (kind, model, *tokens, at))

    def summary(self, at: str, model: str | None, tokens: tuple[Any, Any, Any], *, ai_block: str = "AI 块") -> None:
        self.db.execute("INSERT INTO thread_summary(id, thread_id, status, covered_json, first_round, last_round, program_block, ai_block, "
                        "reason, model, input_tokens, output_tokens, cache_read_tokens, created_at, status_at) "
                        "VALUES (?, 't1', 'undone', '[]', 1, 2, '程序块', ?, 'manual', ?, ?, ?, ?, ?, ?)", (at, ai_block, model, *tokens, at, at))

    def close(self) -> None:
        self.db.commit()
        self.db.close()


@pytest.fixture
def shelf() -> Iterator[dict[str, Path]]:
    a = Book("甲.navelstar", "甲书")
    a.chat("r1", "2026-12-03T10:00:00+00:00", "m-alpha", 2, (1000, 200, 600, None))
    a.chat("r2", "2026-12-31T23:30:00.250000+00:00", "m-alpha", 1, (500, 50, None, None))  # 东八区是 1 月 1 日
    a.chat("r3", "2026-11-30T20:00:00+00:00", "m-beta", 1, (300, 30, 0, 100))  # 东八区是 12 月 1 日
    a.chat("r4", "2026-12-05T08:00:00+00:00", "m-beta", 1, (100, 10, 0, 0), deleted=True)  # 删掉的轮照算（对话也是归档的）
    a.chat("r5", "2026-12-06T08:00:00+00:00", "m-gamma", 2, (None, None, None, None))  # 服务商一样都没回
    a.chat("r6", "2026-12-06T09:00:00+00:00", None, 0)  # 没打服务商
    a.chat("r7", "2026-12-12T09:00:00+00:00", None, None, messages=_legacy_messages("m-legacy", 40, 4))  # 10-15 之前的旧轮
    a.writer("r1", "m-gamma", (2000, 800, None, None))
    a.persona("r1", "2026-12-07T08:00:00+00:00", "m-beta", (400, 300, 0, 0))
    a.persona("r2", "2026-12-07T09:00:00+00:00", "m-beta", (None, None, None, None), sent=0)
    a.title("r1", "2026-12-08T08:00:00+00:00", "m-alpha", (50, 5, None, None))
    a.title("r3", "2026-12-08T09:00:00+00:00", "m-alpha", (None, None, None, None), outcome="failed")
    a.summary("2026-12-01T08:00:00+00:00", "m-alpha", (111, 11, 0))  # 这一单之前那一份压缩
    a.summary("2026-12-09T12:00:00+00:00", "m-alpha", (999, 99, 0))  # 开始记 spend_record 以后的：那边已经记过
    a.summary("2026-12-02T08:00:00+00:00", None, (None, None, None), ai_block="")  # 只有程序块，没问模型
    a.spend("compaction", "2026-12-09T11:59:00+00:00", "m-alpha", (3000, 100, 1000, None))
    a.spend("auto_step", "2026-12-10T08:00:00+00:00", "m-beta", (700, 70, None, None))
    a.spend("organizer_digest", "2026-12-11T08:00:00+00:00", "m-gamma", (900, 90, 0, 0))
    a.close()
    b = Book("乙.navelstar", "乙书")
    b.chat("s1", "2026-12-15T08:00:00+00:00", "m-alpha", 1, (10, 1, 0, 0))
    b.chat("s2", "2026-11-15T08:00:00+00:00", "m-beta", 1, (20, 2, None, None))
    b.close()
    broken = book_in_works_root("坏.navelstar")
    create_package(broken, _seed("坏书"))
    (broken / "collab.sqlite3").write_bytes(b"this is not a database" * 100)
    fresh = book_in_works_root("新.navelstar")
    create_package(fresh, _seed("新书"))
    yield {"a": a.path, "b": b.path, "broken": broken, "fresh": fresh}


def cell(total: int, unknown: int = 0) -> dict[str, int]:
    return {"total": total, "unknownRounds": unknown}


def row(model: str, rounds: int, unrecorded: int, i: Any, o: Any, r: Any, w: Any, kinds: dict[str, int]) -> dict[str, Any]:
    return {"model": model, "rounds": rounds, "unrecordedRounds": unrecorded, "inputTokens": i, "outputTokens": o,
            "cacheReadTokens": r, "cacheWriteTokens": w, "kinds": kinds}


A_DECEMBER = [
    row("m-alpha", 5, 0, cell(1000 + 500 + 50 + 3000 + 111), cell(200 + 50 + 5 + 100 + 11), cell(600 + 1000 + 0, 2), cell(0, 5),
        {"chat": 2, "title": 1, "compaction": 2}),
    row("m-beta", 3, 0, cell(100 + 400 + 700), cell(10 + 300 + 70), cell(0, 1), cell(0, 1), {"chat": 1, "persona": 1, "auto_step": 1}),
    row("m-gamma", 3, 1, cell(2000 + 900, 1), cell(800 + 90, 1), cell(0, 2), cell(0, 2), {"chat": 1, "writer": 1, "organizer": 1}),
    row("m-legacy", 1, 0, cell(40), cell(4), cell(0, 1), cell(0, 1), {"chat": 1}),
]


def test_every_cell_matches_the_hand_count(shelf: dict[str, Path]) -> None:
    assert usage_summary.book_usage(shelf["a"], "2026-12") == A_DECEMBER
    assert usage_summary.book_usage(shelf["a"], "2026-11") == [
        row("m-beta", 1, 0, cell(300), cell(30), cell(0), cell(100), {"chat": 1})]
    assert usage_summary.book_usage(shelf["b"], "2026-12") == [
        row("m-alpha", 1, 0, cell(10), cell(1), cell(0), cell(0), {"chat": 1})]
    assert usage_summary.book_usage(shelf["b"], "2026-11") == [
        row("m-beta", 1, 0, cell(20), cell(2), cell(0, 1), cell(0, 1), {"chat": 1})]
    assert usage_summary.book_usage(shelf["a"], "2026-10") == []
    assert usage_summary.book_usage(shelf["fresh"], "2026-12") == []


def test_a_round_across_midnight_counts_in_the_month_it_ended_on_the_local_calendar(
    shelf: dict[str, Path], monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(usage_summary, "LOCAL_ZONE", ZoneInfo("Asia/Shanghai"))
    december = {one["model"]: one for one in usage_summary.book_usage(shelf["a"], "2026-12")}
    # r3（UTC 11-30 20:00）在东八区是 12 月 1 日：归 12 月；r2（UTC 12-31 23:30）是 1 月 1 日：归 1 月。
    assert december["m-beta"]["rounds"] == 4 and december["m-beta"]["inputTokens"] == cell(1500)
    assert december["m-alpha"]["rounds"] == 4 and december["m-alpha"]["inputTokens"] == cell(4161)
    assert usage_summary.book_usage(shelf["a"], "2026-11") == []
    assert usage_summary.book_usage(shelf["a"], "2027-01") == [
        row("m-alpha", 1, 0, cell(500), cell(50), cell(0, 1), cell(0, 1), {"chat": 1})]


@pytest.mark.skipif(sys.platform == "win32", reason="time.tzset 只在 POSIX 上有")
def test_without_a_pinned_zone_the_machine_time_zone_decides(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(usage_summary, "LOCAL_ZONE", None)
    original = os.environ.get("TZ")
    try:
        for zone, expected in (("Asia/Shanghai", "2026-12"), ("America/Los_Angeles", "2026-11"), ("UTC", "2026-11")):
            os.environ["TZ"] = zone
            time.tzset()
            assert usage_summary.month_of("2026-11-30T20:00:00+00:00") == expected, zone
    finally:
        if original is None:
            os.environ.pop("TZ", None)
        else:
            os.environ["TZ"] = original
        time.tzset()


def _files(root: Path) -> dict[str, bytes]:
    return {str(path.relative_to(root)): path.read_bytes() for path in sorted(root.rglob("*")) if path.is_file()}


def test_reading_leaves_every_book_file_byte_for_byte_the_same(shelf: dict[str, Path]) -> None:
    root = shelf["a"].parent
    before = _files(root)
    with TestClient(create_app(None)) as client:
        names = [one["name"] for one in client.get("/usage/books").json()["books"]]
        for name in names:
            for month in ("2026-11", "2026-12"):
                assert client.get("/usage/book", params={"name": name, "month": month}).status_code == 200
    assert _files(root) == before
    # 新书没有协作库：读完也没有（不替它建一个空的）。
    assert not (shelf["fresh"] / "collab.sqlite3").exists()


def test_a_book_being_written_is_not_blocked_by_the_reader(shelf: dict[str, Path]) -> None:
    writer = sqlite3.connect(shelf["b"] / "collab.sqlite3", timeout=0, check_same_thread=False)
    writer.execute("BEGIN IMMEDIATE")
    writer.execute("INSERT INTO spend_record(kind, model, calls, ended_at) VALUES ('auto_step', 'm-alpha', 1, '2026-12-20T00:00:00+00:00')")
    # 写着（还没提交）的时候照样读得出来，读到的是提交了的那一份。
    assert usage_summary.book_usage(shelf["b"], "2026-12")[0]["rounds"] == 1
    # 读完不攥着锁：那一笔不等就提交得了（timeout=0）。
    writer.commit()
    writer.close()
    assert usage_summary.book_usage(shelf["b"], "2026-12")[0]["rounds"] == 2

    # 读的同时另一个线程在写：每一笔都写得进去（读者一条查询完就放锁）。
    done: list[int] = []

    def write_many() -> None:
        conn = sqlite3.connect(shelf["b"] / "collab.sqlite3", timeout=5)
        for index in range(30):
            with conn:
                conn.execute("INSERT INTO spend_record(kind, model, calls, ended_at) VALUES ('auto_step', 'm-alpha', 1, ?)",
                             (f"2026-12-21T00:00:{index:02d}+00:00",))
            done.append(index)
        conn.close()

    thread = threading.Thread(target=write_many)
    thread.start()
    while thread.is_alive():
        usage_summary.book_usage(shelf["b"], "2026-12")
    thread.join()
    assert len(done) == 30


def test_the_routes_list_every_book_and_a_broken_one_says_so_alone(shelf: dict[str, Path]) -> None:
    with TestClient(create_app(None)) as client:
        books = client.get("/usage/books").json()
        assert books["month"] == usage_summary.this_month()
        assert sorted(one["name"] for one in books["books"]) == sorted(["甲.navelstar", "乙.navelstar", "坏.navelstar", "新.navelstar"])
        a = client.get("/usage/book", params={"name": "甲.navelstar", "month": "2026-12"}).json()
        assert (a["title"], a["unreadable"], a["rows"]) == ("甲书", False, A_DECEMBER)
        broken = client.get("/usage/book", params={"name": "坏.navelstar", "month": "2026-12"}).json()
        assert (broken["unreadable"], broken["rows"]) == (True, [])
        fresh = client.get("/usage/book", params={"name": "新.navelstar", "month": "2026-12"}).json()
        assert (fresh["title"], fresh["unreadable"], fresh["rows"]) == ("新书", False, [])
        assert client.get("/usage/book", params={"name": "../甲.navelstar"}).status_code == 404
        assert client.get("/usage/book", params={"name": "甲.navelstar", "month": "2026-13"}).status_code == 400
        assert client.get("/usage/book", params={"name": "甲.navelstar"}).json()["month"] == usage_summary.this_month()


def test_prices_are_whatever_the_author_typed_and_nothing_else(shelf: dict[str, Path]) -> None:
    with TestClient(create_app(None)) as client:
        assert client.get("/usage/prices").json() == {"prices": []}
        saved = client.put("/usage/prices", json={"model": "m-alpha", "price": {
            "input": 3, "output": 15, "cacheRead": 0.3, "cacheWrite": None, "currency": " USD "}})
        assert saved.status_code == 200
        expected = {"model": "m-alpha", "input": 3.0, "output": 15.0, "cacheRead": 0.3, "cacheWrite": None, "currency": "USD"}
        assert saved.json() == {"prices": [expected]}
        client.put("/usage/prices", json={"model": "m-beta", "price": {"input": 1, "output": 2, "currency": "CNY"}})
        assert [one["model"] for one in client.get("/usage/prices").json()["prices"]] == ["m-alpha", "m-beta"]
        assert client.put("/usage/prices", json={"model": "m-alpha", "price": {"input": -1}}).status_code == 422
        assert client.put("/usage/prices", json={"model": "", "price": None}).status_code == 422
        # 清掉：`price: null`，或者输入输出都空着。
        assert client.put("/usage/prices", json={"model": "m-beta", "price": None}).json() == {"prices": [expected]}
        assert client.put("/usage/prices", json={"model": "m-alpha", "price": {"cacheRead": 1}}).json() == {"prices": []}
        # 改单价不碰用量记录。
        a = client.get("/usage/book", params={"name": "甲.navelstar", "month": "2026-12"}).json()
        assert a["rows"] == A_DECEMBER


def test_recording_a_spend_does_not_count_as_a_change_for_the_backup(shelf: dict[str, Path]) -> None:
    """整理层在后台问模型时记一行用量（`spend_record`）：自动备份的指纹不算这一张，不因此多备一份。变异点：指纹照算这一张。"""
    from pydantic_ai.messages import ModelMessagesTypeAdapter as adapter

    from backend import auto_backup, spend

    before = auto_backup.fingerprint(shelf["b"])
    spend.record(shelf["b"], "organizer_digest", "m-alpha", adapter.validate_json(_legacy_messages("m-alpha", 5, 1)))
    assert usage_summary.book_usage(shelf["b"], usage_summary.this_month())[0]["kinds"]["organizer"] == 1
    assert auto_backup.fingerprint(shelf["b"]) == before
