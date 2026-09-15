from __future__ import annotations

import sqlite3
from pathlib import Path

from fastapi.testclient import TestClient

from backend.app import create_app
from backend.history import list_versions
from backend.storage import create_package, load_work, package_db_path, sample_seed


def package(tmp_path: Path) -> Path:
    path = tmp_path / "rules.navelstar"
    create_package(path, sample_seed())
    return path


def rule_id(path: Path) -> str:
    with sqlite3.connect(package_db_path(path)) as conn:
        return conn.execute("SELECT id FROM writing_rule").fetchone()[0]


def test_writing_rule_crud_round_trips_through_load_work(tmp_path: Path) -> None:
    path = package(tmp_path)
    client = TestClient(create_app(path))
    assert client.post("/writing-rules", json={"text": "  先写场景  "}).status_code == 200
    rid = rule_id(path)
    assert load_work(path)["writingRules"][0]["text"] == "先写场景"
    assert client.patch(f"/writing-rules/{rid}", json={"text": "先写动作"}).status_code == 200
    assert load_work(path)["writingRules"][0]["text"] == "先写动作"
    assert client.patch(f"/writing-rules/{rid}", json={"enabled": False}).status_code == 200
    assert load_work(path)["writingRules"][0]["enabled"] is False
    assert client.patch(f"/writing-rules/{rid}", json={"enabled": True}).status_code == 200
    assert load_work(path)["writingRules"][0]["enabled"] is True
    assert client.delete(f"/writing-rules/{rid}").status_code == 200
    assert load_work(path)["writingRules"] == []


def test_writing_rule_invalid_text_and_missing_id_do_not_change_work(tmp_path: Path) -> None:
    path = package(tmp_path)
    client = TestClient(create_app(path))
    before = load_work(path)
    for payload in ({"text": ""}, {"text": " \n\t "}):
        response = client.post("/writing-rules", json=payload)
        assert response.status_code == 422
        assert load_work(path) == before
    response = client.patch("/writing-rules/missing", json={"enabled": False})
    assert response.status_code == 404
    assert load_work(path) == before
    response = client.delete("/writing-rules/missing")
    assert response.status_code == 404
    assert load_work(path) == before


def test_writing_rule_rejects_stale_generation_without_writing(tmp_path: Path) -> None:
    path = package(tmp_path)
    client = TestClient(create_app(path))
    generation = client.get("/work").headers["X-NavelStar-Package-Generation"]
    client.app.state.package_generation = int(generation) + 1  # type: ignore[attr-defined]
    before = load_work(path)
    response = client.post("/writing-rules", json={"text": "不应落盘"}, headers={"X-NavelStar-Package-Generation": generation})
    assert response.status_code == 409
    assert response.json()["error"] == "package_switched"
    assert load_work(path) == before


def test_first_writing_rule_write_creates_session_history_point(tmp_path: Path) -> None:
    path = package(tmp_path)
    client = TestClient(create_app(path))
    assert client.post("/writing-rules", json={"text": "第一条"}).status_code == 200
    rows = [row for row in list_versions(path) if row["source"] == "session"]
    assert len(rows) == 1
    assert rows[0]["label"] == "当天第一次改动前"


def test_writing_rule_accepts_proposal_id_and_source_and_rejects_duplicate(tmp_path: Path) -> None:
    path = package(tmp_path); client = TestClient(create_app(path))
    payload = {"text": "提议守则", "id": "rule-proposal", "sourceChangeItemId": "item-1"}
    assert client.post("/writing-rules", json=payload).status_code == 200
    rule = load_work(path)["writingRules"][0]
    assert rule["id"] == "rule-proposal" and rule["sourceChangeItemId"] == "item-1"
    from backend.agent import AgentDeps, read_writing_rules_tool
    result = read_writing_rules_tool(type("C", (), {"deps": AgentDeps(work=load_work(path), now_time_id=None, focus={}, package=str(path), thread_id="t", round_id="r")})())
    assert result["rules"][0]["source"] == "item-1"
    duplicate = client.post("/writing-rules", json=payload)
    assert duplicate.status_code == 409 and duplicate.json()["error"] == "rule_exists"
    assert len(load_work(path)["writingRules"]) == 1

def test_writing_rule_without_id_keeps_backend_defaults(tmp_path: Path) -> None:
    path = package(tmp_path); client = TestClient(create_app(path))
    assert client.post("/writing-rules", json={"text": "普通守则"}).status_code == 200
    rule = load_work(path)["writingRules"][0]
    assert rule["id"] and rule["sourceChangeItemId"] is None
