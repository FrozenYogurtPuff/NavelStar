"""Windows 解压即用版：后端同源出前端产物（作者 09-29：「压缩包解压即用……打开窗口，关窗口就退出」）。

给了产物目录（参数或 `NAVELSTAR_WEB_DIR`）才生效：`/` 和静态文件从产物目录出、不认识的非接口路径回落
index.html；前端生产构建打 `/api/...`，后端剥掉前缀再路由（流式回答也走得通）。不给时一字节不变。
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic_ai.models.function import FunctionModel

import backend.agent as agent_module
from backend.app import create_app

INDEX = "<!doctype html><title>NavelStar</title><div id=root></div>"
SCRIPT = "console.log('navelstar')"


def _web(tmp_path: Path) -> Path:
    web = tmp_path / "web"
    (web / "assets").mkdir(parents=True)
    (web / "index.html").write_text(INDEX, encoding="utf-8")
    (web / "assets" / "index-abc.js").write_text(SCRIPT, encoding="utf-8")
    return web


def test_the_page_its_files_and_unknown_pages_come_from_the_web_folder(seeded: Path, tmp_path: Path) -> None:
    client = TestClient(create_app(seeded, web_dir=_web(tmp_path)))
    assert client.get("/").text == INDEX
    assert client.get("/assets/index-abc.js").text == SCRIPT
    unknown = client.get("/some/unknown/page")
    assert unknown.status_code == 200 and unknown.text == INDEX


def test_api_prefix_is_stripped_before_routing(seeded: Path, tmp_path: Path) -> None:
    client = TestClient(create_app(seeded, web_dir=_web(tmp_path)))
    bare = client.get("/work")
    prefixed = client.get("/api/work")
    assert prefixed.status_code == bare.status_code == 200
    assert prefixed.json() == bare.json()
    # 接口没有的路：从 /api 进来的回 404，不回落页面。
    missing = client.get("/api/no-such-endpoint")
    assert missing.status_code == 404 and missing.json() == {"detail": "Not Found"}


def test_streamed_answer_works_through_the_api_prefix(seeded: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    async def stream_function(_messages: Any, _agent_info: Any):
        yield "同源也答得上"

    monkeypatch.setattr(agent_module, "configured_model", lambda: FunctionModel(stream_function=stream_function))
    client = TestClient(create_app(seeded, web_dir=_web(tmp_path)))
    body = {
        "threadId": "web-thread", "runId": "web-run",
        "messages": [{"id": "m", "role": "user", "content": "在吗"}],
        "tools": [], "context": [], "forwardedProps": {"contextText": ""},
    }
    response = client.post(
        "/api/agent/chat", headers={"content-type": "application/json", "x-agent-thread-id": "web-thread"},
        content=json.dumps(body, ensure_ascii=False).encode(),
    )
    assert response.status_code == 200
    assert "RUN_FINISHED" in response.text and "同源也答得上" in response.text


def test_the_web_folder_can_come_from_the_environment(seeded: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("NAVELSTAR_WEB_DIR", str(_web(tmp_path)))
    assert TestClient(create_app(seeded)).get("/").text == INDEX


def test_files_outside_the_web_folder_are_never_served(seeded: Path, tmp_path: Path) -> None:
    web = _web(tmp_path)
    (tmp_path / "secret.txt").write_text("不许出去", encoding="utf-8")
    client = TestClient(create_app(seeded, web_dir=web))
    for path in ("/..%2Fsecret.txt", "/%2e%2e/secret.txt", "/assets/..%2F..%2Fsecret.txt"):
        response = client.get(path)
        assert "不许出去" not in response.text, path


def test_without_a_web_folder_nothing_changes(seeded: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.delenv("NAVELSTAR_WEB_DIR", raising=False)
    plain = TestClient(create_app(seeded))
    assert plain.get("/").status_code == 404
    assert plain.get("/api/work").status_code == 404
    assert plain.get("/work").status_code == 200
    # 接口表（前端的 schema.ts 从它生成）不因为同源出界面多出任何一条。
    assert create_app(seeded, web_dir=_web(tmp_path)).openapi() == create_app(seeded).openapi()
    # 给了一个没有 index.html 的目录，当没给。
    empty = tmp_path / "empty-web"
    empty.mkdir()
    assert TestClient(create_app(seeded, web_dir=empty)).get("/").status_code == 404
