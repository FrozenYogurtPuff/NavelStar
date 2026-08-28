from __future__ import annotations

import asyncio
import json
import sqlite3
from pathlib import Path

from fastapi.testclient import TestClient
from pydantic_ai.models.test import TestModel

import backend.agent as agent_module
from backend.app import create_app
from backend.collab import load_history, save_round


def test_agent_chat_reports_unconfigured_model_without_500(seeded: Path, monkeypatch) -> None:
    monkeypatch.delenv("NAVELSTAR_AGENT_MODEL", raising=False)
    monkeypatch.delenv("OPENAI_MODEL", raising=False)
    response = TestClient(create_app(seeded)).post(
        "/agent/chat",
        headers={"x-agent-thread-id": "thread-1", "x-agent-focus": "{}"},
        content=b"{}",
    )
    assert response.status_code == 503
    assert response.json() == {"error": "model_not_configured", "detail": "未配置模型"}


def test_agui_dispatch_streams_tool_events_and_persists_tool_call(seeded: Path, monkeypatch) -> None:
    """Keep the receive callable alive after the body; disconnect truncates the stream.

    A fake ``http.disconnect`` is interpreted as a cancelled client by AG-UI and
    yields only RUN_STARTED, so the second receive deliberately waits instead.
    """
    monkeypatch.setattr(agent_module, "configured_model", lambda: TestModel(call_tools=["search_text_tool"]))
    body = json.dumps({
        "threadId": "thread-e2e", "runId": "run-e2e",
        "messages": [{"id": "msg", "role": "user", "content": "查正文"}],
        "tools": [], "context": [], "forwardedProps": None,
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
                                               now_time_id="t1", focus={}, context_text="清单")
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
