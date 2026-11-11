"""删掉嵌入模型（第 2f 步，单子 order-fe-step2f-remove-embeddings；作者 10-26：「现在嵌入模型还有用吗？……删除会带来什么影响，相对可控吗？」，
CONTROL 答完建议分几单做，作者回「好」）。

不能坏的：老书 `settings.json` 里还带着 `embedding` 那一格、`derived/` 里还有 `index.sqlite3` 的，照常打开、照常保存，那几样不读、不报错、不删；
老的作品包照样导出导入。删了的：三条检索接口和写嵌入模型那一条 404；`search_manuscript` 只剩关键词这一档。
"""
from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient

from backend import agent as agent_module
from backend.app import create_app
from backend.package_transfer import export_package, import_package
from backend.storage import create_package, load_work

OLD_PACKAGE_SETTINGS = {"version": 1, "embedding": {"model": "p1:qwen3-embedding:0.6b"},
                        "agent": {"profileId": "p1", "profileName": "本地", "modelName": "chat", "reasoningEffort": "high"}}
SEED: dict[str, Any] = {
    "title": "老书", "volumes": [],
    "chapters": [{"id": "c1", "position": 0, "title": "第一章", "text": "沈砚入司的那个晚上没有月亮。\n青绫纸封的信压在名册底下。", "beats": []}],
    "timeNodes": [], "lines": [], "nodes": [], "concepts": [], "relations": [], "materials": [],
}


@pytest.fixture
def old_book(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """一本删嵌入之前的书：书里 `settings.json` 带 `embedding`，`derived/index.sqlite3` 是一份旧的语义索引（有表有行）。"""
    config = tmp_path / "config"
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(config))
    monkeypatch.delenv("NAVELSTAR_WORKS_HOME", raising=False)
    config.mkdir()
    (config / "settings.json").write_text(json.dumps({"version": 3, "profiles": [{
        "id": "p1", "name": "本地", "baseUrl": "http://127.0.0.1:9/v1", "apiKey": "", "keyless": True, "enabled": True,
        "enabledModels": ["chat", "qwen3-embedding:0.6b"],
    }]}), encoding="utf-8")
    package = tmp_path / "老书.navelstar"
    create_package(package, SEED)
    (package / "settings.json").write_text(json.dumps(OLD_PACKAGE_SETTINGS, ensure_ascii=False), encoding="utf-8")
    derived = package / "derived"
    derived.mkdir(exist_ok=True)
    conn = sqlite3.connect(derived / "index.sqlite3")
    try:
        conn.execute("CREATE TABLE index_meta (model TEXT, chunk_version INTEGER)")
        conn.execute("INSERT INTO index_meta VALUES ('qwen3-embedding:0.6b', 2)")
        conn.commit()
    finally:
        conn.close()
    return package


def _fingerprint(package: Path) -> tuple[bytes, dict[str, Any]]:
    return (package / "derived" / "index.sqlite3").read_bytes(), json.loads((package / "settings.json").read_text(encoding="utf-8"))


def test_an_old_book_with_embedding_settings_and_an_old_index_opens_and_saves_untouched(old_book: Path) -> None:
    index_before, _ = _fingerprint(old_book)
    client = TestClient(create_app(old_book))

    assert client.get("/work").status_code == 200
    settings = client.get("/settings/model")
    assert settings.status_code == 200
    assert "embeddingModel" not in settings.json() and "embeddingModelStatus" not in settings.json()
    # 照常保存：换这本书的对话模型（写书里那份 `settings.json`）、改一段正文。
    assert client.put("/settings/agent", json={"model": "p1:chat", "reasoningEffort": "low"}).status_code == 200
    saved = client.put("/chapters/c1/text", json={"text": "沈砚入司的那个晚上没有月亮。\n他把信收进袖里。"})
    assert saved.status_code == 200, saved.text

    index_after, settings_after = _fingerprint(old_book)
    assert index_after == index_before
    assert settings_after["embedding"] == OLD_PACKAGE_SETTINGS["embedding"]
    assert settings_after["agent"]["reasoningEffort"] == "low"


def test_the_ai_keyword_search_works_on_an_old_book_and_leaves_the_old_index_alone(old_book: Path) -> None:
    index_before, settings_before = _fingerprint(old_book)
    deps = agent_module.AgentDeps(work=load_work(old_book), now_time_id=None, focus={}, package=str(old_book), thread_id="t", round_id="r")
    result = agent_module.search_manuscript_tool(cast(Any, SimpleNamespace(deps=deps)), "青绫纸")
    assert result["found"] is True and result["mode"] == "fulltext"
    assert _fingerprint(old_book) == (index_before, settings_before)


def test_an_old_package_still_exports_and_imports(old_book: Path, tmp_path: Path) -> None:
    artifact = export_package(old_book)
    target = tmp_path / "新书.navelstar"
    create_package(target, {**SEED, "title": "新书"})
    assert import_package(target, artifact.read_bytes()) == {"imported": True, "modelSettings": None}  # 单 34：包里没带模型设置是 null
    artifact.unlink()
    assert load_work(target)["chapters"][0]["text"].startswith("沈砚入司")
    assert TestClient(create_app(target)).get("/settings/model").status_code == 200


@pytest.mark.parametrize("method, route", [
    ("get", "/search/semantic?q=雨夜"),
    ("get", "/search/index"),
    ("post", "/search/index/rebuild"),
    ("put", "/settings/embedding"),
])
def test_the_semantic_routes_are_gone(old_book: Path, method: str, route: str) -> None:
    client = TestClient(create_app(old_book))
    response = client.request(method.upper(), route, json={"model": None} if method == "put" else None)
    assert response.status_code == 404
    assert route.split("?")[0] not in client.get("/openapi.json").json()["paths"]
    # 界面那一层的按词找（`GET /search`）照旧在。
    assert client.get("/search", params={"q": "沈砚"}).status_code == 200


def test_search_manuscript_has_only_the_keyword_mode() -> None:
    agent_module._agent = None
    tool = agent_module._get_agent()._function_toolset.tools["search_manuscript"]
    schema = tool.function_schema.json_schema
    assert schema["properties"]["mode"]["enum"] == ["keyword"]
    assert "mode" not in schema.get("required", [])
    assert "semantic" not in tool.description and "意思" not in tool.description


def test_search_manuscript_says_why_when_semantic_is_still_passed(old_book: Path) -> None:
    deps = agent_module.AgentDeps(work=load_work(old_book), now_time_id=None, focus={}, package=str(old_book), thread_id="t", round_id="r")
    result = agent_module.search_manuscript_tool(cast(Any, SimpleNamespace(deps=deps)), "青绫纸", "semantic")
    assert result["error"] == "invalid_target"
    assert "只有 keyword" in result["message"] and "semantic 那一档已经删了" in result["message"]
    assert deps.tool_calls[-1]["arguments"]["mode"] == "semantic"
    # 不填 mode 就是关键词。
    assert agent_module.search_manuscript_tool(cast(Any, SimpleNamespace(deps=deps)), "青绫纸")["found"] is True


def test_the_semantic_modules_are_gone() -> None:
    import importlib

    for name in ("backend.semantic_search", "backend.vector_index"):
        with pytest.raises(ImportError):
            importlib.import_module(name)
