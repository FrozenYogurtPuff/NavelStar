"""MCP 第一步 1b 页面那一半要的三处后台（fe 代做后端，CONTROL 11-26 定；设计 docs/ai-decide/design-mcp.md 第一节、4.3、原则 P2）。

- 对话来源：`GET /agent/threads` 每一行、`GET /agent/threads/{id}` 带 `source`（外面的 AI 工具开的对话带客户端名字和版本，网页里开的是 null）——页面靠它标「来自 …」、
  把输入框换成只读那一句；
- `GET /agent/mcp-refused`：外面的工具没开轮就调的那本账（`mcp_refused`），「协作对话管理」里看；
- `GET /settings/mcp` / `POST /settings/mcp/key` 多 `url`（照这一次请求进来的监听地址拼）、`dataDir`（设置所在的文件夹），设置页照它生成各家的连接命令和权限配置。

外面那一路照旧拿官方 SDK 的客户端在内存里打（`test_mcp._run`）。
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from mcp import Client

from backend import collab, mcp_text
from backend.app import create_app
from backend.settings import user_settings_path

from .test_mcp import CHAPTER, _call, _run, _start


@pytest.fixture
def app(seeded: Path) -> Any:
    return create_app(seeded)


def test_external_threads_carry_their_source_and_web_threads_do_not(app: Any, seeded: Path) -> None:
    collab.save_round(seeded, thread_id="web-1", round_id="r1", focus={}, user_message="网页里说的一句", context_text="", messages=[], tool_calls=[])

    async def body(client: Client) -> Any:
        return await _start(client, "把第3章收一收")

    started, _ = _run(app, body, client_name="claude-code")
    external = started["conversation"]
    client = TestClient(app)
    rows = {row["threadId"]: row for row in client.get("/agent/threads").json()}
    assert rows[external]["source"] == {"clientName": "Claude Code", "clientVersion": "9.9"}
    assert rows["web-1"]["source"] is None
    assert client.get(f"/agent/threads/{external}").json()["source"] == {"clientName": "Claude Code", "clientVersion": "9.9"}
    assert client.get("/agent/threads/web-1").json()["source"] is None


def test_the_refused_ledger_lists_calls_made_without_a_turn_newest_first(app: Any, seeded: Path) -> None:
    client = TestClient(app)
    assert client.get("/agent/mcp-refused").json() == []

    async def body(client: Client) -> Any:
        await _call(client, "read_chapter", chapter_id=CHAPTER)
        await _call(client, "list_chapters", turn="nope")

    _run(app, body, client_name="claude-code")
    listed = client.get("/agent/mcp-refused").json()
    assert [(one["toolName"], one["why"], one["clientName"]) for one in listed] == [
        ("list_chapters", mcp_text.TURN_GONE, "Claude Code"), ("read_chapter", mcp_text.NO_TURN, "Claude Code")]
    assert listed[1]["arguments"] == {"chapter_id": CHAPTER}
    assert all(one["at"] for one in listed)


def test_settings_mcp_gives_the_whole_address_and_the_settings_folder(app: Any) -> None:
    # 地址照这一次请求进来的那个监听地址拼：开发版页面在 5174、经 vite 反代进来，后台看到的仍是自己那个端口（这里 TestClient 装成 127.0.0.1:8123）。
    with TestClient(app, base_url="http://127.0.0.1:8123") as client:
        got = client.get("/settings/mcp").json()
        assert got["url"] == "http://127.0.0.1:8123/mcp"
        assert got["path"] == "/mcp"
        assert got["dataDir"] == str(user_settings_path().parent.resolve())
        rotated = client.post("/settings/mcp/key").json()
        assert rotated["key"] != got["key"]
        assert (rotated["url"], rotated["dataDir"]) == (got["url"], got["dataDir"])
