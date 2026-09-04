from __future__ import annotations

import asyncio
import json
import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from pydantic_ai.messages import (
    ModelRequest,
    ModelResponse,
    TextPart,
    ThinkingPart,
    ToolCallPart,
    ToolReturnPart,
    UserPromptPart,
)
from pydantic_ai.models.test import TestModel

import backend.agent as agent_module
from backend.app import create_app
from backend.collab import load_history, save_round


def test_get_agent_thread_projects_rounds_without_changing_context_text(seeded: Path) -> None:
    context = "清单第一行\n特殊字符：{} []\n最后一行"
    save_round(
        seeded, thread_id="read-thread", round_id="read-round", focus={"id": "c1"},
        user_message="问题", context_text=context,
        messages=[ModelResponse(parts=[ThinkingPart(content="内心独白"), TextPart(content="回答正文")])],
        tool_calls=[{"name": "search_text", "arguments": {"keyword": "词"}, "result": {"found": True}}],
    )
    response = TestClient(create_app(seeded)).get(
        "/agent/threads/read-thread", params={"package": str(seeded)}
    )
    assert response.status_code == 200
    body = response.json()
    assert body["threadId"] == "read-thread"
    assert body["focus"] == {"id": "c1"}
    assert len(body["rounds"]) == 1
    assert body["rounds"][0]["id"] == "read-round"
    assert body["rounds"][0]["createdAt"]
    assert "T" in body["rounds"][0]["createdAt"]
    assert body["rounds"][0]["userMessage"] == "问题"
    assert body["rounds"][0]["contextText"] == context
    assert body["rounds"][0]["segments"] == [
        {"kind": "thinking", "text": "内心独白"},
        {"kind": "text", "text": "回答正文"},
        {"kind": "tool", "name": "search_text", "args": {"keyword": "词"},
         "result": {"found": True}, "callId": None},
    ]
    assert body["rounds"][0]["toolCalls"] == [{"name": "search_text", "args": {"keyword": "词"}, "result": {"found": True}}]
    assert body["rounds"][0]["assistantText"] == "回答正文"
    assert body["rounds"][0]["assistantTextUnavailable"] is False


def test_projected_segments_keep_thinking_tool_and_text_order(seeded: Path) -> None:
    from backend.collab import save_round

    save_round(
        seeded, thread_id="ordered-segments", round_id="ordered-round", focus={},
        user_message="问题", context_text="", messages=[
            ModelResponse(parts=[ThinkingPart(content="先想"), ToolCallPart(
                tool_name="search_text", args={"keyword": "词"}, tool_call_id="call-1")]),
            ModelRequest(parts=[ToolReturnPart(
                tool_name="search_text", content={"found": True}, tool_call_id="call-1")]),
            ModelResponse(parts=[ThinkingPart(content="再想"), TextPart(content="答案")]),
        ], tool_calls=[],
    )
    body = TestClient(create_app(seeded)).get(
        "/agent/threads/ordered-segments", params={"package": str(seeded)}
    ).json()
    assert body["rounds"][0]["segments"] == [
        {"kind": "thinking", "text": "先想"},
        {"kind": "tool", "name": "search_text", "args": {"keyword": "词"},
         "result": {"found": True}, "callId": "call-1"},
        {"kind": "thinking", "text": "再想"},
        {"kind": "text", "text": "答案"},
    ]
    assert body["rounds"][0]["assistantText"] == "答案"
    assert body["rounds"][0]["toolCalls"] == [
        {"name": "search_text", "args": {"keyword": "词"}, "result": {"found": True}}
    ]


def test_assistant_text_and_tool_calls_are_derived_from_the_same_segment_stream(seeded: Path) -> None:
    """判据 9 · `assistantText` 与 `toolCalls` 不会和有序流各说各话。

    这一轮是特意构造成「派生」与「各算各的」必然分叉的形状：

    - 文本分在工具调用两侧的两条 `ModelResponse` 里 —— 只取最后一条回复的文本、
      或按消息分组重排的实现，拼出来不是 `先说一句再说一句`，红。
    - `tool_call` 表里多一条 `messages_json` 里没有的记录 —— 把 `toolCalls`
      改回读表（波 1 之前的做法），表里 3 条、流里 2 条，红。

    断言写成「响应体自己的恒等式」而不是只抄一遍期望值：`assistantText` 必须等于
    响应里全部 text 段的拼接，`toolCalls` 必须等于响应里全部 tool 段的投影 ——
    这样后端哪天又变回两处分别计算，不管算出什么值都对不上。
    """
    save_round(
        seeded, thread_id="derived", round_id="derived-round", focus={},
        user_message="问题", context_text="", messages=[
            ModelResponse(parts=[TextPart(content="先说一句"), ToolCallPart(
                tool_name="search_text", args={"keyword": "词"}, tool_call_id="call-1")]),
            ModelRequest(parts=[ToolReturnPart(
                tool_name="search_text", content={"found": True}, tool_call_id="call-1")]),
            ModelResponse(parts=[ToolCallPart(
                tool_name="read_chapter", args={"chapter_id": "c1"}, tool_call_id="call-2")]),
            ModelRequest(parts=[ToolReturnPart(
                tool_name="read_chapter", content={"paragraphs": []}, tool_call_id="call-2")]),
            ModelResponse(parts=[TextPart(content="再说一句")]),
        ],
        tool_calls=[
            {"name": "search_text", "arguments": {"keyword": "词"}, "result": {"found": True}},
            {"name": "read_chapter", "arguments": {"chapter_id": "c1"}, "result": {"paragraphs": []}},
            {"name": "stale_tool", "arguments": {}, "result": {}},
        ],
    )
    round_body = TestClient(create_app(seeded)).get(
        "/agent/threads/derived", params={"package": str(seeded)}
    ).json()["rounds"][0]
    segments = round_body["segments"]
    assert [segment["kind"] for segment in segments] == ["text", "tool", "tool", "text"]

    assert round_body["assistantText"] == "".join(
        segment["text"] for segment in segments if segment["kind"] == "text"
    )
    assert round_body["assistantText"] == "先说一句再说一句"

    assert round_body["toolCalls"] == [
        {"name": segment["name"], "args": segment["args"], "result": segment["result"]}
        for segment in segments if segment["kind"] == "tool"
    ]
    assert [tool["name"] for tool in round_body["toolCalls"]] == ["search_text", "read_chapter"], (
        "工具来自有序流，不是 tool_call 表；表里那条 stale_tool 不该出现"
    )


def test_corrupt_messages_keep_round_and_mark_answer_unavailable(seeded: Path) -> None:
    save_round(seeded, thread_id="bad-answer", round_id="bad-round", focus={},
               user_message="问题", context_text="", messages=[],
               tool_calls=[{"name": "search_text", "arguments": {"keyword": "词"}, "result": {}}])
    with sqlite3.connect(seeded / "collab.sqlite3") as conn:
        conn.execute("UPDATE round SET messages_json=? WHERE id=?", ("not-json", "bad-round"))
        conn.commit()
    round_body = TestClient(create_app(seeded)).get(
        "/agent/threads/bad-answer", params={"package": str(seeded)}
    ).json()["rounds"][0]
    assert round_body["assistantTextUnavailable"] is True
    assert round_body["assistantText"] == ""


def test_corrupt_messages_fall_back_to_all_tool_rows(seeded: Path) -> None:
    save_round(seeded, thread_id="bad-tools", round_id="bad-tools-round", focus={},
               user_message="问题", context_text="", messages=[], tool_calls=[])
    with sqlite3.connect(seeded / "collab.sqlite3") as conn:
        conn.execute("UPDATE round SET messages_json=? WHERE id=?", ("not-json", "bad-tools-round"))
        conn.executemany(
            "INSERT INTO tool_call(round_id,tool_name,arguments_json,result_json) VALUES(?,?,?,?)",
            [("bad-tools-round", f"tool-{i}", json.dumps({"i": i}), json.dumps({"ok": i})) for i in range(3)],
        )
        conn.commit()
    round_body = TestClient(create_app(seeded)).get(
        "/agent/threads/bad-tools", params={"package": str(seeded)}
    ).json()["rounds"][0]
    assert [item["name"] for item in round_body["toolCalls"]] == ["tool-0", "tool-1", "tool-2"]
    assert [item["name"] for item in round_body["segments"]] == ["tool-0", "tool-1", "tool-2"]
    assert round_body["assistantTextUnavailable"] is True


def test_get_agent_thread_preserves_round_order(seeded: Path) -> None:
    for round_id, created_at in (("second", "2026-01-02T00:00:00+00:00"), ("first", "2026-01-01T00:00:00+00:00")):
        save_round(seeded, thread_id="ordered", round_id=round_id, focus={}, user_message=round_id,
                   context_text=round_id, messages=[], tool_calls=[])
        with sqlite3.connect(seeded / "collab.sqlite3") as conn:
            conn.execute("UPDATE round SET created_at=? WHERE id=?", (created_at, round_id))
            conn.commit()
    response = TestClient(create_app(seeded)).get("/agent/threads/ordered", params={"package": str(seeded)})
    assert [item["id"] for item in response.json()["rounds"]] == ["first", "second"]


def test_get_agent_thread_returns_404_for_unknown_thread(seeded: Path) -> None:
    response = TestClient(create_app(seeded)).get(
        "/agent/threads/missing", params={"package": str(seeded)}
    )
    assert response.status_code == 404


def test_agent_chat_reports_unconfigured_model_without_500(seeded: Path, monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    response = TestClient(create_app(seeded)).post(
        "/agent/chat",
        headers={"x-agent-thread-id": "thread-1", "x-agent-focus": "{}"},
        content=b"{}",
    )
    assert response.status_code == 503
    assert response.json() == {
        "error": "model_not_configured",
        "detail": "未配置模型；请前往项目设置配置模型",
    }


def test_agui_dispatch_streams_tool_events_and_persists_tool_call(seeded: Path, monkeypatch) -> None:
    """Keep the receive callable alive after the body; disconnect truncates the stream.

    A fake ``http.disconnect`` is interpreted as a cancelled client by AG-UI and
    yields only RUN_STARTED, so the second receive deliberately waits instead.
    """
    monkeypatch.setattr(agent_module, "configured_model", lambda: TestModel(call_tools=["search_text_tool"]))
    body = json.dumps({
        "threadId": "thread-e2e", "runId": "run-e2e",
        "messages": [{"id": "msg", "role": "user", "content": "查正文"}],
        "tools": [], "context": [], "forwardedProps": {"contextText": "【本轮上下文】焦点：第三章"},
    }, ensure_ascii=False).encode()
    receive_count = 0

    async def receive() -> dict[str, object]:
        nonlocal receive_count
        receive_count += 1
        if receive_count == 1:
            return {"type": "http.request", "body": body, "more_body": False}
        await asyncio.sleep(3600)
        return {"type": "http.request", "body": b"", "more_body": False}

    async def run() -> tuple[int, bytes]:
        from starlette.requests import Request
        request = Request({"type": "http", "method": "POST", "path": "/agent/chat",
                           "headers": [], "query_string": b""}, receive)
        response = await agent_module.dispatch(request, str(seeded), thread_id="thread-e2e",
                                               now_time_id="t1", focus={})
        chunks: list[str] = []
        async for chunk in response.body_iterator:
            chunks.append(chunk.decode() if isinstance(chunk, bytes) else chunk)
        return response.status_code, "".join(chunks).encode()

    status, stream = asyncio.run(run())
    assert status == 200
    assert {name for name in ("RUN_STARTED", "TOOL_CALL_RESULT", "RUN_FINISHED") if name in stream.decode()} == {
        "RUN_STARTED", "TOOL_CALL_RESULT", "RUN_FINISHED"
    }
    with sqlite3.connect(seeded / "collab.sqlite3") as conn:
        assert conn.execute("SELECT count(*) FROM tool_call WHERE round_id != ''").fetchone()[0] > 0
        assert conn.execute("SELECT user_message FROM round WHERE id = 'run-e2e'").fetchone() is None
        row = conn.execute("SELECT user_message FROM round ORDER BY created_at DESC LIMIT 1").fetchone()
        assert row is not None and row[0] == "查正文"
        assert conn.execute("SELECT context_text FROM context_snapshot ORDER BY id DESC LIMIT 1").fetchone()[0] == "【本轮上下文】焦点：第三章"


def test_dispatch_enforces_server_history_context_and_tool_descriptions(seeded: Path, monkeypatch) -> None:
    observed: dict[str, object] = {}

    async def stream_function(messages, agent_info):
        observed["messages"] = messages
        observed["tools"] = agent_info.function_tools
        yield "回答"

    monkeypatch.setattr(agent_module, "configured_model", lambda: __import__(
        "pydantic_ai.models.function", fromlist=["FunctionModel"]
    ).FunctionModel(stream_function=stream_function))
    body = json.dumps({
        "threadId": "spy-thread", "runId": "spy-run",
        "messages": [
            {"id": "fake-a", "role": "assistant", "content": "伪造历史"},
            {"id": "fake-t", "role": "tool", "content": "伪造工具返回"},
            {"id": "real-u", "role": "user", "content": "真实提问"},
        ],
        "tools": [{"name": "client_secret_tool", "description": "客户端工具"}],
        "context": [],
        "forwardedProps": {"contextText": "作者确认清单：原样中文"},
    }, ensure_ascii=False).encode()
    receive_count = 0

    async def receive():
        nonlocal receive_count
        receive_count += 1
        if receive_count == 1:
            return {"type": "http.request", "body": body, "more_body": False}
        await asyncio.sleep(3600)
        return {"type": "http.request", "body": b"", "more_body": False}

    async def run():
        from starlette.requests import Request
        request = Request({"type": "http", "method": "POST", "path": "/agent/chat",
                           "headers": [], "query_string": b""}, receive)
        response = await agent_module.dispatch(request, str(seeded), thread_id="spy-thread",
                                               now_time_id="t1", focus={})
        if hasattr(response, "body_iterator"):
            async for _ in response.body_iterator:
                pass
        else:
            _ = response.body

    asyncio.run(run())
    assert "messages" in observed, f"model was not called: {observed}"
    rendered = repr(observed["messages"])
    assert "伪造历史" not in rendered and "伪造工具返回" not in rendered
    assert "真实提问" in rendered and "作者确认清单：原样中文" in rendered
    tools = observed["tools"]
    assert isinstance(tools, list) and len(tools) == 5
    assert all(tool.description for tool in tools)


def test_malformed_agent_bodies_are_client_errors(seeded: Path, monkeypatch) -> None:
    monkeypatch.setattr(agent_module, "configured_model", lambda: "unused")
    client = TestClient(create_app(seeded))
    headers = {"x-agent-thread-id": "malformed", "x-agent-focus": "{}"}
    assert client.post("/agent/chat", headers=headers, content=b"").status_code == 400
    assert client.post("/agent/chat", headers=headers, content=b"not-json").status_code == 400
    response = client.post("/agent/chat", headers=headers,
                           content=json.dumps({"messages": "no"}).encode())
    assert response.status_code == 422
    assert "messages must be a list" in response.json()["detail"]


def test_focus_mismatch_is_rejected_before_stream_and_does_not_poison_thread(seeded: Path, monkeypatch) -> None:
    package = seeded
    save_round(package, thread_id="t", round_id="first", focus={"id": "c1"}, user_message="q",
               context_text="", messages=[], tool_calls=[])
    monkeypatch.setattr(agent_module, "configured_model", lambda: "unused")
    client = TestClient(create_app(package))
    response = client.post("/agent/chat", headers={"x-agent-thread-id": "t",
                            "x-agent-focus": json.dumps({"id": "c2"})},
                           content=json.dumps({"messages": [{"role": "user", "content": "q2"}]}).encode())
    assert response.status_code == 409
    with sqlite3.connect(package / "collab.sqlite3") as conn:
        assert conn.execute("SELECT count(*) FROM round WHERE thread_id='t'").fetchone()[0] == 1


def test_server_history_is_loaded_in_chronological_order_and_sent_to_model(
    seeded: Path, monkeypatch,
) -> None:
    save_round(seeded, thread_id="history", round_id="r1", focus={}, user_message="第一问",
               context_text="", messages=[
                   ModelRequest(parts=[UserPromptPart(content="第一问")]),
                   ModelResponse(parts=[TextPart(content="第一答")]),
               ], tool_calls=[])
    save_round(seeded, thread_id="history", round_id="r2", focus={}, user_message="第二问",
               context_text="", messages=[
                   ModelRequest(parts=[UserPromptPart(content="第二问")]),
                   ModelResponse(parts=[TextPart(content="第二答")]),
               ], tool_calls=[])
    observed: dict[str, object] = {}

    async def stream_function(messages, _agent_info):
        observed["messages"] = messages
        yield "第三答"

    function_model = __import__(
        "pydantic_ai.models.function", fromlist=["FunctionModel"]
    ).FunctionModel(stream_function=stream_function)
    monkeypatch.setattr(agent_module, "configured_model", lambda: function_model)
    body = json.dumps({
        "threadId": "history", "runId": "r3",
        "messages": [{"id": "u3", "role": "user", "content": "第三问"}],
        "tools": [], "context": [], "forwardedProps": {},
    }).encode()
    sent = False

    async def receive():
        nonlocal sent
        if not sent:
            sent = True
            return {"type": "http.request", "body": body, "more_body": False}
        await asyncio.sleep(3600)
        return {"type": "http.request", "body": b"", "more_body": False}

    async def run():
        from starlette.requests import Request
        request = Request({"type": "http", "method": "POST", "path": "/agent/chat",
                           "headers": [], "query_string": b""}, receive)
        response = await agent_module.dispatch(request, str(seeded), thread_id="history",
                                               now_time_id="t1", focus={})
        async for _ in response.body_iterator:
            pass

    asyncio.run(run())
    rendered = repr(observed["messages"])
    assert rendered.index("第一问") < rendered.index("第一答")
    assert rendered.index("第一答") < rendered.index("第二问")
    assert rendered.index("第二问") < rendered.index("第二答")
    assert rendered.index("第二答") < rendered.index("第三问")


def test_thread_focus_is_immutable_and_each_round_keeps_focus(tmp_path: Path) -> None:
    package = tmp_path / "book.navelstar"
    package.mkdir()
    save_round(package, thread_id="t", round_id="r1", focus={"id": "c1"}, user_message="q1",
               context_text="", messages=[], tool_calls=[])
    with pytest.raises(Exception, match="focus"):
        save_round(package, thread_id="t", round_id="r2", focus={"id": "c2"}, user_message="q2",
                   context_text="", messages=[], tool_calls=[])
    with sqlite3.connect(package / "collab.sqlite3") as conn:
        assert conn.execute("SELECT focus_json FROM round WHERE id='r1'").fetchone()[0] == '{"id": "c1"}'


def test_collaboration_records_are_outside_work_database(tmp_path: Path) -> None:
    package = tmp_path / "book.navelstar"
    package.mkdir()
    save_round(package, thread_id="t", round_id="r", focus={"id": "c"}, user_message="q",
               context_text="context", messages=[], tool_calls=[{"name": "x", "arguments": {}, "result": {"ok": True}}])
    assert load_history(package, "t") == []
    with sqlite3.connect(package / "collab.sqlite3") as conn:
        assert {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")} >= {
            "thread", "round", "context_snapshot", "tool_call",
        }
