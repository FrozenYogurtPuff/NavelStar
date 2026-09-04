"""Errors and logs must never carry the manuscript or a key.

`08-14-first-version-scope/prd.md:300` 「日志与错误信息不得写出作品正文或密钥」. A guideline that says "do not log the
manuscript" is worth nothing on its own; these tests are how the rule is held.
"""

from __future__ import annotations

import asyncio
import json
import logging
import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient
from pydantic_ai.messages import ModelResponse, TextPart, ThinkingPart
from pydantic_ai.models.test import TestModel

import backend.agent as agent_module
from backend.app import create_app
from backend.storage import (
    CURRENT_SCHEMA_VERSION,
    create_package,
    sample_seed,
    seed_package,
)

BACKEND = Path(__file__).resolve().parents[1]


def _secret_fragments() -> list[str]:
    """Distinctive strings from the work and configured secrets."""
    seed = sample_seed()
    fragments = [seed["title"], "sk-test-secret-key"]
    for chapter in seed["chapters"]:
        fragments.extend(part for part in chapter["text"].split("\n") if len(part) > 8)
    fragments.extend(material["body"] for material in seed["materials"])
    fragments.extend(node["body"] for node in seed["nodes"])
    for card in (*seed.get("concepts", []), *seed.get("relations", [])):
        fragments.append(card.get("description", ""))
        fragments.extend(card.get("snapshots", {}).values())
    return [fragment for fragment in fragments if fragment]


def _assert_clean(text: str, fragments: list[str]) -> None:
    for fragment in fragments:
        assert fragment not in text, f"leaked author content: {fragment[:16]}…"


def test_a_mistyped_path_leaks_nothing(tmp_path: Path, caplog) -> None:
    fragments = _secret_fragments()
    caplog.set_level(logging.DEBUG)
    client = TestClient(create_app(), raise_server_exceptions=False)
    response = client.get("/work", params={"package": str(tmp_path / "巡夜彔.navelstar")})
    assert response.status_code == 404
    _assert_clean(response.text, fragments)
    _assert_clean(caplog.text, fragments)


def test_manuscript_request_validation_does_not_echo_author_content(seeded: Path) -> None:
    secret = "正文线作者内容：不要回显这段"
    response = TestClient(create_app(seeded), raise_server_exceptions=False).put(
        "/chapters/c4/text", json={"text": secret, "unexpected": secret}
    )
    assert response.status_code == 422
    assert response.json()["error"] == "invalid_request"
    assert secret not in response.text
    assert '"input"' not in response.text


def test_request_validation_does_not_echo_author_content(seeded: Path) -> None:
    secret = "沈砚把青绫压在灯下——只有作者知道的句子"
    response = TestClient(create_app(seeded), raise_server_exceptions=False).post(
        "/time-nodes",
        json={
            "id": "01J8Z3N6A7B8C9D0E1F2G3H4J5",
            "kind": "point",
            "position": 0,
            "description": secret,
        },
    )
    assert response.status_code == 422
    assert response.json()["error"] == "invalid_request"
    assert secret not in response.text
    assert '"input"' not in response.text


def test_a_future_schema_rejection_leaks_nothing(seeded: Path, caplog) -> None:
    fragments = _secret_fragments()
    conn = sqlite3.connect(seeded / "work.sqlite3")
    conn.execute("UPDATE work SET schema_version=?", (CURRENT_SCHEMA_VERSION + 1,))
    conn.commit()
    conn.close()

    caplog.set_level(logging.DEBUG)
    response = TestClient(create_app(seeded), raise_server_exceptions=False).get("/work")
    assert response.status_code == 409
    # The detail may name version numbers and nothing else.
    _assert_clean(response.text, fragments)
    _assert_clean(caplog.text, fragments)


def test_a_failed_seed_leaks_nothing(tmp_path: Path, caplog) -> None:
    fragments = _secret_fragments()
    bad = sample_seed()
    bad["materials"].append(dict(bad["materials"][0]))  # duplicate primary key

    caplog.set_level(logging.DEBUG)
    with pytest.raises(sqlite3.IntegrityError) as raised:
        create_package(tmp_path / "broken.navelstar", bad)
    _assert_clean(str(raised.value), fragments)
    _assert_clean(caplog.text, fragments)


def test_a_healthy_read_is_the_only_place_the_manuscript_appears(seeded: Path, caplog) -> None:
    caplog.set_level(logging.DEBUG)
    response = TestClient(create_app(seeded)).get("/work")
    assert response.status_code == 200
    assert "青绫纸封的" in response.text, "the read path does serve the manuscript"
    _assert_clean(caplog.text, _secret_fragments())


def test_provider_key_not_in_failed_dispatch_response_or_logs(seeded: Path, monkeypatch, caplog) -> None:
    from backend.settings import write_provider
    secret = "sk-test-secret-key"
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(seeded / "user-config"))
    write_provider("http://invalid.local/v1", secret, ["demo"])
    monkeypatch.setattr(agent_module, "configured_model", lambda: (_ for _ in ()).throw(RuntimeError(secret)))
    caplog.set_level(logging.DEBUG)
    response = TestClient(create_app(seeded), raise_server_exceptions=False).post(
        "/agent/chat", headers={"x-agent-thread-id": "missing", "x-agent-focus": "{}"}, json={}
    )
    assert secret not in response.text
    assert secret not in caplog.text


def test_corrupt_agent_history_has_safe_distinct_error(seeded: Path, monkeypatch) -> None:
    secret = "沈砚杀了程录事——不应出现在错误响应"
    monkeypatch.setattr(agent_module, "configured_model", lambda: TestModel())
    collab = sqlite3.connect(seeded / "collab.sqlite3")
    collab.executescript(
        """
        CREATE TABLE thread(id TEXT PRIMARY KEY,focus_json TEXT,created_at TEXT,updated_at TEXT);
        CREATE TABLE round(id TEXT PRIMARY KEY,thread_id TEXT,created_at TEXT,user_message TEXT,
                           messages_json TEXT,focus_json TEXT);
        """
    )
    collab.execute("INSERT INTO thread VALUES(?,?,?,?)", ("t", "{}", "1", "1"))
    collab.execute(
        "INSERT INTO round VALUES(?,?,?,?,?,?)",
        ("r", "t", "1", "q", json.dumps([{"kind": "future-response", "secret": secret}]), "{}"),
    )
    collab.commit()
    collab.close()

    response = TestClient(create_app(seeded), raise_server_exceptions=False).post(
        "/agent/chat",
        headers={"x-agent-thread-id": "t", "x-agent-focus": "{}"},
        json={
            "threadId": "t", "runId": "r2",
            "messages": [{"id": "u", "role": "user", "content": "继续"}],
            "tools": [], "context": [], "forwardedProps": {},
        },
    )
    assert response.status_code == 422
    assert response.json()["detail"] == "协作历史无法读取；请保留作品包并联系支持人员"
    assert secret not in response.text
    assert "input_value" not in response.text


def test_corrupt_agent_thread_read_has_safe_error(seeded: Path) -> None:
    secret = "正文秘密-读取端点不应泄漏"
    collab = sqlite3.connect(seeded / "collab.sqlite3")
    collab.executescript(
        """
        CREATE TABLE thread(id TEXT PRIMARY KEY,focus_json TEXT,created_at TEXT,updated_at TEXT);
        CREATE TABLE round(id TEXT PRIMARY KEY,thread_id TEXT,created_at TEXT,user_message TEXT,
                           messages_json TEXT,focus_json TEXT);
        """
    )
    collab.execute("INSERT INTO thread VALUES(?,?,?,?)", ("read-bad", "{}", "1", "1"))
    collab.execute("INSERT INTO round VALUES(?,?,?,?,?,?)", (
        "r", "read-bad", "1", "q", json.dumps([{"kind": "future-response", "secret": secret}]), "{}"
    ))
    collab.commit()
    collab.close()
    response = TestClient(create_app(seeded), raise_server_exceptions=False).get(
        "/agent/threads/read-bad", params={"package": str(seeded)}
    )
    assert response.status_code == 200
    body = response.json()
    assert body["rounds"][0]["userMessage"] == "q"
    assert body["rounds"][0]["contextText"] == ""
    assert body["rounds"][0]["toolCalls"] == []
    assert body["rounds"][0]["assistantText"] == ""
    assert body["rounds"][0]["assistantTextUnavailable"] is True
    assert secret not in response.text
    assert "input_value" not in response.text


def test_thread_read_with_thinking_and_tool_segments_carries_no_key(seeded: Path, monkeypatch, caplog) -> None:
    """判据 10 · 新投影带不出 key —— 要覆盖新增的思考段与工具段，不只是旧字段。

    key 配成一个可搜索的哨兵串，用打桩服务商真跑一轮：工具段与文本段由生产的
    dispatch 写路径落进 `messages_json`。思考段另补一轮 —— 打桩模型不产出可见的
    思考文本（09-02 任务的 L1 缺口，由一次性真模型探针单独闭合），所以这一支按
    `save_round` 的同一形状落盘，`ThinkingPart` 与真实运行时存的是同一个类型。

    先钉两件事再断言，否则这条测的是「没有的东西找不到」：哨兵确实写进了应用要读的
    那份配置；响应里确实有 thinking 段和 tool 段。

    证伪：在 `collab.load_thread` 的投影里塞一个带 key 的字段，这条必须红。
    """
    from backend.collab import save_round
    from backend.settings import user_settings_path, write_provider

    sentinel = "sk-sentinel-9Q2X-must-not-surface"
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(seeded / "user-config"))
    write_provider("http://stub.local/v1", sentinel, ["demo"])
    assert sentinel in user_settings_path().read_text(encoding="utf-8"), "哨兵没进配置，这条测不出东西"

    monkeypatch.setattr(agent_module, "configured_model", lambda: TestModel(call_tools=["search_text_tool"]))
    body = json.dumps({
        "threadId": "leak-thread", "runId": "leak-run",
        "messages": [{"id": "m", "role": "user", "content": "查正文"}],
        "tools": [], "context": [], "forwardedProps": {"contextText": "焦点：第三章"},
    }, ensure_ascii=False).encode()
    receive_count = 0

    async def receive() -> dict[str, object]:
        # 与 test_agent.py 的 dispatch 测试同因：请求体之后必须挂着，
        # 伪造的 http.disconnect 会被 AG-UI 当成客户端取消，流会被截断。
        nonlocal receive_count
        receive_count += 1
        if receive_count == 1:
            return {"type": "http.request", "body": body, "more_body": False}
        await asyncio.sleep(3600)
        return {"type": "http.request", "body": b"", "more_body": False}

    async def run() -> None:
        from starlette.requests import Request
        request = Request({"type": "http", "method": "POST", "path": "/agent/chat",
                           "headers": [], "query_string": b""}, receive)
        response = await agent_module.dispatch(request, str(seeded), thread_id="leak-thread",
                                               now_time_id=None, focus={})
        async for _chunk in response.body_iterator:
            pass

    caplog.set_level(logging.DEBUG)
    asyncio.run(run())

    save_round(
        seeded, thread_id="leak-thread", round_id="leak-thinking-round", focus={},
        user_message="再想想", context_text="",
        messages=[ModelResponse(parts=[ThinkingPart(content="内心独白"), TextPart(content="回答正文")])],
        tool_calls=[],
    )

    response = TestClient(create_app(seeded)).get(
        "/agent/threads/leak-thread", params={"package": str(seeded)}
    )
    assert response.status_code == 200
    kinds = {segment["kind"] for round_body in response.json()["rounds"] for segment in round_body["segments"]}
    assert {"thinking", "tool", "text"} <= kinds, f"响应里没有要覆盖的段，断言是空的：{kinds}"
    assert sentinel not in response.text
    assert sentinel not in caplog.text


def test_no_module_logs_a_body_and_no_remote_sink_exists() -> None:
    """The enforcement `logging-guidelines.md` claims, made executable."""
    sources = "\n".join(path.read_text(encoding="utf-8") for path in sorted(BACKEND.glob("*.py")))
    for forbidden in (
        "request.body",
        "response.body",
        "sentry",
        "telemetry",
        "logging.basicConfig",
    ):
        assert forbidden not in sources, f"{forbidden} appeared in backend/*.py"

    requirements = (BACKEND / "requirements.txt").read_text(encoding="utf-8").lower()
    for package in ("sentry", "opentelemetry", "datadog", "posthog", "segment"):
        assert package not in requirements, f"{package} is a remote sink"


def test_seed_package_is_a_thin_wrapper_over_create(tmp_path: Path) -> None:
    package = tmp_path / "wrapper.navelstar"
    seed_package(package)
    assert (package / "work.sqlite3").is_file()
    assert (package / "derived").is_dir()
