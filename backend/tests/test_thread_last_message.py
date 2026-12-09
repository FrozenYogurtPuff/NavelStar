"""协作栏对话列表每条带 `lastMessage`（多标签页第二期要的，CONTROL 11-16）：最新一轮没单删的作者原话、截 200 字、一轮都没有是 null；只算显示中的
轮次——同「协作对话管理」那一份（单 37，`_MANAGED_SELECT`）、同这份列表里 `firstMessage` / `roundCount` 的口径。走 `GET /agent/threads`；单删走产品那一路
（`DELETE /agent/threads/{id}/rounds/{round_id}`）。"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from backend.app import create_app
from backend.collab import _connect
from backend.routes.collab import AgentThreadSummary
from backend.storage import closed_after


def _book(seeded: Path) -> None:
    """四条对话：two 两轮；deleted 三轮（最新那一轮下面单删）；long 一轮、作者那句 250 字；empty 一轮都没有。"""
    with closed_after(_connect(seeded)) as conn:
        conn.executemany("INSERT INTO thread(id, focus_json, created_at, updated_at) VALUES (?, ?, ?, ?)", [
            ("two", json.dumps({"kind": "work"}), "2026-11-01", "2026-11-04"),
            ("deleted", json.dumps({"kind": "work"}), "2026-11-01", "2026-11-03"),
            ("long", json.dumps({"kind": "work"}), "2026-11-01", "2026-11-02"),
            ("empty", json.dumps({"kind": "work"}), "2026-11-01", "2026-11-01"),
        ])
        conn.executemany("INSERT INTO round(id, thread_id, created_at, user_message, messages_json, focus_json) VALUES (?, ?, ?, ?, ?, ?)", [
            ("two-1", "two", "2026-11-01", "第一轮那一句", "[]", "{}"),
            ("two-2", "two", "2026-11-02", "第二轮那一句", "[]", "{}"),
            ("del-1", "deleted", "2026-11-01", "删之前的第一轮", "[]", "{}"),
            ("del-2", "deleted", "2026-11-02", "删之前的第二轮", "[]", "{}"),
            ("del-3", "deleted", "2026-11-03", "要单删的最新一轮", "[]", "{}"),
            ("long-1", "long", "2026-11-01", "长" * 250, "[]", "{}"),
        ])
        conn.commit()


def _listed(client: TestClient) -> dict[str, dict[str, Any]]:
    response = client.get("/agent/threads")
    assert response.status_code == 200, response.text
    for one in response.json():
        AgentThreadSummary.model_validate(one)
    return {one["threadId"]: one for one in response.json()}


def test_last_message_is_the_newest_shown_round_truncated_and_null_when_there_is_none(seeded: Path) -> None:
    """两轮的回第二轮那句（第一句照旧是第一轮那句）；单删了最新一轮的回上一轮那句、轮数跟着少一；一轮都没有的是 null；超 200 字的截到 200。"""
    _book(seeded)
    client = TestClient(create_app(seeded))
    before = _listed(client)
    assert (before["two"]["firstMessage"], before["two"]["lastMessage"]) == ("第一轮那一句", "第二轮那一句")
    assert before["deleted"]["lastMessage"] == "要单删的最新一轮"
    assert before["empty"]["roundCount"] == 0 and before["empty"]["firstMessage"] is None and before["empty"]["lastMessage"] is None
    assert before["long"]["lastMessage"] == "长" * 200

    assert client.delete("/agent/threads/deleted/rounds/del-3").status_code == 200
    after = _listed(client)
    assert (after["deleted"]["roundCount"], after["deleted"]["lastMessage"]) == (2, "删之前的第二轮")
    assert after["deleted"]["firstMessage"] == "删之前的第一轮"


def test_last_message_matches_the_managed_list(seeded: Path) -> None:
    """同一本书，协作栏这一份的 `lastMessage` 和「协作对话管理」那一份逐条一样（显示中的那几条）。"""
    _book(seeded)
    client = TestClient(create_app(seeded))
    assert client.delete("/agent/threads/deleted/rounds/del-3").status_code == 200
    managed = {one["threadId"]: one["lastMessage"] for one in client.get("/agent/manage/threads").json()}
    listed = {thread_id: one["lastMessage"] for thread_id, one in _listed(client).items()}
    assert listed == {thread_id: managed[thread_id] for thread_id in listed}
    assert set(listed) == {"two", "deleted", "long", "empty"}
