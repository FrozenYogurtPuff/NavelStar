from __future__ import annotations

import json
import sqlite3
import sys
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic_ai.models.function import DeltaToolCall, FunctionModel

import backend.agent as agent_module
from backend.app import create_app
from backend.e2e_fixture import create_change_set_fixture


@pytest.fixture
def e2e_package(tmp_path: Path) -> Path:
    """Create a real temporary package for the backend e2e flows."""
    from backend.storage import create_package, sample_seed

    package = tmp_path / "e2e.navelstar"
    create_package(package, sample_seed())
    return package


@pytest.fixture
def scripted_model(request: pytest.FixtureRequest) -> list[Any]:
    """Install the only allowed e2e substitute: a scripted model."""
    patcher = request.getfixturevalue("monkeypatch")
    captured: list[Any] = []
    used: set[str] = set()

    async def stream_function(messages: Any, _agent_info: Any):
        captured.append(messages)
        text = " ".join(
            str(getattr(part, "content", ""))
            for message in messages
            for part in getattr(message, "parts", [])
        )
        requests = {
            "第一轮查正文": ("search_manuscript", {"query": "巡夜", "mode": "keyword", "chapter_ids": None, "limit": 8}),
            "第二轮提议描述": (
                "propose_card",
                {
                    "action": "set_description", "id": "k1", "at": "origin",
                    "description": "e2e 提议描述", "exists_from": "unchanged", "exists_until": "unchanged",
                    "rationale": "e2e 测试保留",
                },
            ),
            "第三轮读章节": ("read_chapter", {"chapter_id": "c1"}),
        }
        for marker, (tool_name, args) in requests.items():
            if marker in text and marker not in used:
                used.add(marker)
                yield {0: DeltaToolCall(name=tool_name, json_args=json.dumps(args, ensure_ascii=False))}
                return
        yield "脚本模型自由文字：本句可安全替换，不参与持久化形状断言。"

    model = FunctionModel(stream_function=stream_function)
    # monkeypatch: the sole allowed seam, replacing only configured_model.
    patcher.setattr(agent_module, "configured_model", lambda: model)
    return captured


def _post_round(
    client: TestClient, *, thread_id: str, user_message: str, context_text: str,
) -> str:
    response = client.post(
        "/agent/chat",
        headers={
            "x-agent-thread-id": thread_id,
            "x-agent-focus": "{}",
            "x-agent-now-time-id": "t1",
        },
        json={
            "threadId": thread_id,
            "runId": f"client-{user_message}",
            "messages": [{"id": f"user-{user_message}", "role": "user", "content": user_message}],
            "tools": [],
            "context": [],
            "forwardedProps": {"contextText": context_text},
        },
    )
    assert response.status_code == 200, response.text
    assert "RUN_FINISHED" in response.text
    return response.text


def _snapshot_rounds(package: Path, thread_id: str) -> list[dict[str, Any]]:
    with sqlite3.connect(package / "collab.sqlite3") as conn:
        rows = conn.execute(
            "SELECT id, user_message FROM round WHERE thread_id=? ORDER BY created_at, id",
            (thread_id,),
        ).fetchall()
        snapshots = {
            row[0]: row[1]
            for row in conn.execute(
                "SELECT round_id, context_text FROM context_snapshot WHERE round_id IN "
                "(SELECT id FROM round WHERE thread_id=?)",
                (thread_id,),
            ).fetchall()
        }
        tools_by_round: dict[str, list[dict[str, Any]]] = {}
        for round_id, name, args_json, result_json in conn.execute(
            "SELECT round_id, tool_name, arguments_json, result_json FROM tool_call "
            "WHERE round_id IN (SELECT id FROM round WHERE thread_id=?) ORDER BY id",
            (thread_id,),
        ).fetchall():
            tools_by_round.setdefault(round_id, []).append({
                "name": name,
                "args": json.loads(args_json),
                "result": json.loads(result_json),
            })
    return [
        {
            "id": round_id,
            "userMessage": user_message,
            "contextText": snapshots.get(round_id, ""),
            "toolCalls": tools_by_round.get(round_id, []),
        }
        for round_id, user_message in rows
    ]


def _run_three_rounds(package: Path, thread_id: str) -> list[dict[str, Any]]:
    rounds = [
        ("第一轮查正文", "上下文一"),
        ("第二轮提议描述", "上下文二"),
        ("第三轮读章节", "上下文三"),
    ]
    with TestClient(create_app(package)) as client:
        for index, (user_message, context_text) in enumerate(rounds):
            _post_round(
                client, thread_id=thread_id, user_message=user_message,
                context_text=context_text,
            )
            assert len(_snapshot_rounds(package, thread_id)) == index + 1
        return _snapshot_rounds(package, thread_id)


def test_three_round_history_survives_reopen_and_reaches_fourth_model(
    e2e_package: Path, scripted_model: list[Any],
) -> None:
    """丙 #2：three real rounds survive dropping the app and reach round four."""
    thread_id = "e2e-reopen"
    first_process_rounds = _run_three_rounds(e2e_package, thread_id)
    assert [item["toolCalls"][0]["name"] for item in first_process_rounds] == [
        "search_manuscript", "propose_card", "read_chapter",
    ]

    with TestClient(create_app(e2e_package)) as reopened_client:
        _post_round(
            reopened_client, thread_id=thread_id, user_message="第四轮继续",
            context_text="上下文四",
        )

    assert scripted_model, "第四轮必须捕获真正传给模型的消息列表"
    fourth_messages = scripted_model[-1]
    tool_names = {
        getattr(part, "tool_name", None)
        for message in fourth_messages
        for part in message.parts
    }
    assert {"search_manuscript", "propose_card", "read_chapter"} <= tool_names
    assert any(
        getattr(part, "content", None) == "第四轮继续"
        for message in fourth_messages
        for part in message.parts
    )


def test_reopened_thread_preserves_context_tools_and_results_item_by_item(
    e2e_package: Path, scripted_model: list[Any],
) -> None:
    """丙 #3：compare first-process SQLite observations with reopened projection."""
    del scripted_model
    thread_id = "e2e-round-details"
    observed = _run_three_rounds(e2e_package, thread_id)
    with TestClient(create_app(e2e_package)) as reopened_client:
        response = reopened_client.get(f"/agent/threads/{thread_id}")
        assert response.status_code == 200, response.text
        reopened_rounds = response.json()["rounds"]

    reopened = [
        {
            "id": round_body["id"],
            "userMessage": round_body["userMessage"],
            "contextText": round_body["contextText"],
            "toolCalls": [
                {"name": tool["name"], "args": tool["args"], "result": tool["result"]}
                for tool in round_body["toolCalls"]
            ],
        }
        for round_body in reopened_rounds
    ]
    expected = [
        {
            "id": item["id"],
            "userMessage": item["userMessage"],
            "contextText": item["contextText"],
            "toolCalls": item["toolCalls"],
        }
        for item in observed
    ]
    assert len(reopened) == len(expected)
    assert [item["id"] for item in reopened] == [item["id"] for item in expected]
    assert [item["userMessage"] for item in reopened] == [item["userMessage"] for item in expected]
    assert [item["contextText"] for item in reopened] == [item["contextText"] for item in expected]
    for reopened_item, expected_item in zip(reopened, expected, strict=True):
        assert [tool["name"] for tool in reopened_item["toolCalls"]] == [
            tool["name"] for tool in expected_item["toolCalls"]
        ]
        for reopened_tool, expected_tool in zip(
            reopened_item["toolCalls"], expected_item["toolCalls"], strict=True,
        ):
            assert reopened_tool["result"] == expected_tool["result"]
            if expected_tool["name"] == "search_manuscript":
                assert expected_tool["args"] == {
                    "query": "巡夜", "mode": "keyword", "chapter_ids": None, "limit": 8,
                }
                assert reopened_tool["args"] == {"query": "巡夜", "mode": "keyword", "chapter_ids": None, "limit": 8}
            elif expected_tool["name"] == "read_chapter":
                assert expected_tool["args"] == {
                    "chapter_id": "c1", "paragraph_start": None,
                    "paragraph_end": None,
                }
                assert reopened_tool["args"] == {"chapter_id": "c1"}
            elif expected_tool["name"] == "propose_card":
                assert expected_tool["args"]["title"] is None
                assert expected_tool["args"]["card_type"] is None
                assert expected_tool["args"]["fields"] is None
                # `aliases`（E 单，10-15）同那几格：后加的、空着的参数，老记录里没有。`version_of`（单子 order-be-ai-sees-versions，10-28）也是。
                assert expected_tool["args"]["aliases"] is None
                assert expected_tool["args"]["version_of"] is None
                assert reopened_tool["args"] == {
                    key: value for key, value in expected_tool["args"].items()
                    if key not in {"title", "card_type", "fields", "aliases", "version_of"}
                }
            else:
                assert reopened_tool["args"] == expected_tool["args"]
    assert [item["toolCalls"][0]["name"] for item in expected] == [
        "search_manuscript", "propose_card", "read_chapter",
    ]
    assert all(
        {"name", "args", "result"} == set(tool)
        for item in expected for tool in item["toolCalls"]
    )


def test_change_set_fixture_enters_through_real_proposal_path(e2e_package: Path) -> None:
    result = create_change_set_fixture(
        e2e_package,
        target={"kind": "concept", "id": "k1"},
        new_description="浏览器 e2e 变更集",
    )
    assert result["item"]["payload"] == {"description": "浏览器 e2e 变更集"}
    assert result["thread_id"] == "chapter:c1"
    with TestClient(create_app(e2e_package)) as client:
        response = client.get(f"/agent/threads/{result['thread_id']}")
    assert response.status_code == 200, response.text
    tool_calls = response.json()["rounds"][0]["toolCalls"]
    proposal = next(call for call in tool_calls if call["name"] == "propose_card")
    assert proposal["result"]["item"]["id"] == result["item"]["id"]
    assert proposal["result"]["item"]["payload"] == {"description": "浏览器 e2e 变更集"}
    with sqlite3.connect(e2e_package / "collab.sqlite3") as conn:
        assert conn.execute("SELECT count(*) FROM change_item").fetchone()[0] == 1


def test_change_set_fixture_uses_no_network(e2e_package: Path, monkeypatch) -> None:
    import socket

    real_connect = socket.socket.connect

    def fail_connect(self: socket.socket, address: Any) -> None:
        # Windows 上 asyncio 建事件循环时用本机回环 TCP 模拟 socketpair：那一下不是连网，放过。
        # 只在 Windows 放：别的系统上 socketpair 不走 connect，回环也照拦（本机的模型服务同样算连网）。
        if sys.platform == "win32" and isinstance(address, tuple) and address[0] in ("127.0.0.1", "::1"):
            return real_connect(self, address)
        raise AssertionError("e2e fixture attempted a network connection")

    monkeypatch.setattr(socket.socket, "connect", fail_connect)
    result = create_change_set_fixture(
        e2e_package,
        target={"kind": "concept", "id": "k1"},
        new_description="无网络提议",
    )
    assert result["item"]["payload"] == {"description": "无网络提议"}


def test_fixture_module_is_not_an_app_route(e2e_package: Path) -> None:
    routes = {route.path for route in create_app(e2e_package).routes if hasattr(route, "path")}
    assert "/e2e-fixture" not in routes
    assert "/change-sets" in routes
