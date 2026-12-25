"""这本书上次开着哪条对话（作者 11-10「刷新后，停在原来开着的那一条」；单子 order-be-thread-stay，EXP-BATCH13 单 32）。

`GET` / `PUT /agent/open-thread`：整本书一个，存在协作库（同 `/ai-mode`），三种——thread（那一条）/ list（停在对话目录）/ new（一条还没说过话的新对话）。
- 写什么读回什么；记着的那一条不在了（删了整条、删掉了最后一轮）→ 读回目录，不报错；第一轮还在跑（库里还没有那一条）的照样算在。
- 写**不动书的 revision、不打「当天第一次改动前」那一份快照**、不进历史；读不建协作库。
都走真路由；对话用 `collab.save_round` 造（同 `test_collab_delete.py`），删用 `DELETE /agent/threads/...`。
"""
from __future__ import annotations

import sqlite3
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from backend.app import create_app
from backend.collab import clear_round_running, mark_round_running, save_round
from backend.history import list_versions

OPEN = "/agent/open-thread"
LIST = {"kind": "list", "threadId": None}


def _save(package: Path, thread: str, round_id: str, said: str) -> None:
    from pydantic_ai.messages import ModelResponse, TextPart

    save_round(
        package, thread_id=thread, round_id=round_id, focus={"kind": "chapter", "id": "c3"},
        user_message=said, context_text=f"{said}的上下文",
        messages=[ModelResponse(parts=[TextPart(f"{said}的回答")])], tool_calls=[],
    )


def _sessions(package: Path) -> list[dict[str, Any]]:
    return [row for row in list_versions(package) if row["source"] == "session"]


def test_what_is_written_is_what_is_read_back_and_the_later_write_wins(seeded: Path) -> None:
    """写 thread → 读回同一条；写目录 / 新对话 → 读回同一种。几个标签页各写各的，后写的算。"""
    _save(seeded, "t1", "r1", "第一句")
    _save(seeded, "t2", "r2", "另一条对话")
    client = TestClient(create_app(seeded))
    for body in ({"kind": "thread", "threadId": "t1"}, LIST, {"kind": "new", "threadId": None}, {"kind": "thread", "threadId": "t2"}):
        assert client.put(OPEN, json=body).json() == body, body
        assert client.get(OPEN).json() == body, body
    # 另一个标签页（另一个客户端）接着写：后写的算。
    assert TestClient(create_app(seeded)).put(OPEN, json={"kind": "thread", "threadId": "t1"}).status_code == 200
    assert client.get(OPEN).json() == {"kind": "thread", "threadId": "t1"}
    assert client.put(OPEN, json={"kind": "new"}).json() == {"kind": "new", "threadId": None}


def test_a_thread_that_is_gone_reads_back_as_the_list(seeded: Path) -> None:
    """记着的那一条被删了（整条删、删掉最后一轮）→ 读回目录、200，不报错。变异点：被删了照旧回它。"""
    _save(seeded, "t1", "r1", "第一句")
    _save(seeded, "t2", "r2", "另一条对话")
    client = TestClient(create_app(seeded))

    assert client.put(OPEN, json={"kind": "thread", "threadId": "t1"}).status_code == 200
    assert client.delete("/agent/threads/t1").status_code == 200
    response = client.get(OPEN)
    assert response.status_code == 200 and response.json() == LIST

    assert client.put(OPEN, json={"kind": "thread", "threadId": "t2"}).status_code == 200
    assert client.delete("/agent/threads/t2/rounds/r2").status_code == 200
    assert client.get(OPEN).json() == LIST

    # 从没有过的那一条也一样。
    assert client.put(OPEN, json={"kind": "thread", "threadId": "t-never"}).status_code == 200
    assert client.get(OPEN).json() == LIST


def test_a_thread_whose_first_round_is_still_running_is_still_there(seeded: Path) -> None:
    """第一轮还在跑（跑完才写那一条对话）：这时候刷新照样回到它，不甩回目录；那一轮没跑成、库里始终没有它 → 目录。"""
    client = TestClient(create_app(seeded))
    assert client.put(OPEN, json={"kind": "thread", "threadId": "t-new"}).status_code == 200
    mark_round_running(seeded, "t-new", "r-new")
    try:
        assert client.get(OPEN).json() == {"kind": "thread", "threadId": "t-new"}
    finally:
        clear_round_running(seeded, "t-new", "r-new")
    assert client.get(OPEN).json() == LIST


def test_writing_it_does_not_touch_the_book_or_take_a_snapshot(seeded: Path) -> None:
    """写不动书的 revision、不多一份「当天第一次改动前」快照、不进历史。对照：改书名（`PATCH /work`）是普通写入，照样打那一份——这一条量得出来
    （~~换档 `PUT /ai-mode`~~：NOWRITE 起换档也不打点）。
    变异点：写的时候打快照 / 动 revision。"""
    _save(seeded, "t1", "r1", "第一句")
    client = TestClient(create_app(seeded))
    assert client.patch("/work", json={"title": "巡夜录"}).status_code == 200  # 普通写入：当天那一份快照有了
    with sqlite3.connect(seeded / "history" / "index.sqlite3") as conn:
        conn.execute("DELETE FROM version WHERE source='session'")
        conn.commit()
    revision, versions = client.get("/work").json()["revision"], list_versions(seeded)

    for body in ({"kind": "thread", "threadId": "t1"}, LIST, {"kind": "new"}):
        assert client.put(OPEN, json=body).status_code == 200

    assert client.get("/work").json()["revision"] == revision
    assert list_versions(seeded) == versions
    assert _sessions(seeded) == []
    assert client.patch("/work", json={"title": "巡夜录（改）"}).status_code == 200
    assert len(_sessions(seeded)) == 1, "对照没打出快照：这一条量不出「不打快照」"


def test_shapes_that_do_not_fit_are_refused_and_change_nothing(seeded: Path) -> None:
    """thread 不带 threadId、list / new 带了 threadId、不认识的 kind → 422，存着的那一份不变。"""
    _save(seeded, "t1", "r1", "第一句")
    client = TestClient(create_app(seeded))
    assert client.put(OPEN, json={"kind": "thread", "threadId": "t1"}).status_code == 200
    for body in ({"kind": "thread"}, {"kind": "thread", "threadId": ""}, {"kind": "list", "threadId": "t1"},
                 {"kind": "new", "threadId": "t1"}, {"kind": "chapter", "threadId": "t1"}, {"kind": "thread", "threadId": "t1", "extra": 1}):
        response = client.put(OPEN, json=body)
        assert response.status_code == 422, (body, response.text)
        assert response.json()["error"] == "invalid_request", body
    assert client.get(OPEN).json() == {"kind": "thread", "threadId": "t1"}


def test_reading_before_anything_was_written_is_the_list_and_creates_no_collab_database(seeded: Path) -> None:
    """还没记过、这本书一轮都没聊过（没有协作库）→ 停在目录；读不建库（同 `/ai-mode`）。"""
    assert not (seeded / "collab.sqlite3").exists()
    assert TestClient(create_app(seeded)).get(OPEN).json() == LIST
    assert not (seeded / "collab.sqlite3").exists()


def test_the_routes_are_in_the_openapi_and_the_continuation_settings_are_not(seeded: Path) -> None:
    """OpenAPI（`schema.ts` 从这里生成）：两条路由、回包 `{kind, threadId}`、kind 恰好三种；~~`/settings/collaboration`~~ 没了。"""
    spec = TestClient(create_app(seeded)).get("/openapi.json").json()
    schemas = spec["components"]["schemas"]

    def named(ref: dict[str, Any]) -> str:
        return str(ref["$ref"]).rsplit("/", 1)[-1]

    for method in ("get", "put"):
        state = schemas[named(spec["paths"][OPEN][method]["responses"]["200"]["content"]["application/json"]["schema"])]
        assert set(state["properties"]) == {"kind", "threadId"}, method
        assert set(state["properties"]["kind"]["enum"]) == {"thread", "list", "new"}, method
    body = schemas[named(spec["paths"][OPEN]["put"]["requestBody"]["content"]["application/json"]["schema"])]
    assert set(body["properties"]) == {"kind", "threadId"} and body["required"] == ["kind"]
    assert "/settings/collaboration" not in spec["paths"]
    assert not any(name.startswith("CollaborationSettings") for name in schemas)
