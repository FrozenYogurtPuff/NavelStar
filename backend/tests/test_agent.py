from __future__ import annotations

import sqlite3
from pathlib import Path

from fastapi.testclient import TestClient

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
