from __future__ import annotations

import asyncio
import json
import sqlite3
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.storage import create_package, load_work
from backend.vector_index import _chunks, index_status, rebuild_index

SEED: dict[str, Any] = {
    "title": "向量书",
    "volumes": [{"id": "v1", "position": 0, "title": "第一卷", "outline": "卷纲"}],
    "chapters": [{"id": "c1", "volumeId": "v1", "position": 0, "title": "第一章", "outline": "章纲", "text": "甲段\n同段\n\n乙段\n\n丙段", "beats": []}],
    "timeNodes": [], "lines": [], "nodes": [], "concepts": [], "relations": [], "materials": [],
}


def _package(tmp_path: Path) -> Path:
    package = tmp_path / "vector.navelstar"
    create_package(package, SEED)
    return package


def _configure(tmp_path: Path, package: Path, model: str | None = "embed-model") -> None:
    config = tmp_path / "config"
    config.mkdir(exist_ok=True)
    (config / "settings.json").write_text(json.dumps({
        "version": 2, "activeProfile": "p1",
        "profiles": [{"id": "p1", "name": "本地", "baseUrl": "http://fake/v1", "apiKey": "x", "enabledModels": ["embed-model"]}],
    }), encoding="utf-8")
    (package / "settings.json").write_text(json.dumps({"version": 1, "agent": {}, "embedding": {"model": model}}), encoding="utf-8")


async def _fake_embedder(texts, model, profile):
    assert model == "embed-model"
    assert profile["id"] == "p1"
    return [[float((sum(map(ord, text)) + i) % 97) for i in range(8)] for text in texts]


def test_chunks_follow_shared_fields_and_paragraphs(tmp_path: Path) -> None:
    chunks = _chunks(SEED)
    assert [(c["kind"], c["field"], c["text"]) for c in chunks] == [
        ("chapter", "title", "第一章"),
        ("chapter", "text", "甲段\n同段"),
        ("chapter", "text", "乙段"),
        ("chapter", "text", "丙段"),
        ("chapter", "outline", "章纲"),
        ("volume", "title", "第一卷"),
        ("volume", "outline", "卷纲"),
    ]


def test_rebuild_writes_derived_index_and_status(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = _package(tmp_path)
    _configure(tmp_path, package)
    result = asyncio.run(rebuild_index(package, _fake_embedder))
    assert result == {"chunks": 7, "model": "embed-model", "profileId": "p1", "indexedRevision": 0}
    index = package / "derived" / "index.sqlite3"
    assert index.is_file()
    assert (package / "work.sqlite3").stat().st_size != 0
    status = index_status(package)
    assert status == {"built": True, "model": "embed-model", "profileId": "p1", "indexedRevision": 0, "currentRevision": 0, "chunks": 7, "stale": False, "mismatch": False, "reason": None}
    index.unlink()
    assert load_work(package)["chapters"][0]["text"] == "甲段\n同段\n\n乙段\n\n丙段"


def test_status_keeps_stale_and_mismatch_independent(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = _package(tmp_path)
    _configure(tmp_path, package)
    asyncio.run(rebuild_index(package, _fake_embedder))

    (package / "settings.json").write_text(json.dumps({"version": 1, "embedding": {"model": "other"}}), encoding="utf-8")
    status = index_status(package)
    assert status["stale"] is False
    assert status["mismatch"] is True

    _configure(tmp_path, package)
    with sqlite3.connect(package / "work.sqlite3") as conn:
        conn.execute("UPDATE work SET revision = 1")
        conn.commit()
    status = index_status(package)
    assert status["stale"] is True
    assert status["mismatch"] is False


def test_unconfigured_status_is_explicit(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = _package(tmp_path)
    _configure(tmp_path, package, None)
    status = index_status(package)
    assert status["built"] is False
    assert status["reason"] == "未配置 Embedding 模型"


def test_unconfigured_rebuild_rejects_without_calling_embedder(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = _package(tmp_path)
    _configure(tmp_path, package, None)
    called = False

    async def fail(*args):
        nonlocal called
        called = True
        raise AssertionError("embedder must not be called")

    with pytest.raises(Exception, match="未配置 Embedding 模型"):
        asyncio.run(rebuild_index(package, fail))
    assert called is False


def test_failed_rebuild_preserves_previous_index(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = _package(tmp_path)
    _configure(tmp_path, package)
    asyncio.run(rebuild_index(package, _fake_embedder))
    index = package / "derived" / "index.sqlite3"
    before = index.read_bytes()

    async def fail(*args):
        raise RuntimeError("provider timeout: original")

    with pytest.raises(RuntimeError, match="provider timeout: original"):
        asyncio.run(rebuild_index(package, fail))
    assert index.read_bytes() == before


def test_rebuild_route_uses_injected_index_builder(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = _package(tmp_path)
    _configure(tmp_path, package)
    from backend import vector_index

    async def fake_rebuild(path):
        assert path == str(package)
        return {"chunks": 6, "model": "embed-model", "profileId": "p1", "indexedRevision": 0}

    monkeypatch.setattr(vector_index, "rebuild_index", fake_rebuild)
    with TestClient(create_app(package)) as client:
        response = client.post("/search/index/rebuild")
    assert response.status_code == 200
    assert response.json() == {"chunks": 6, "model": "embed-model", "profileId": "p1", "indexedRevision": 0}


def test_embedding_settings_and_status_routes(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = _package(tmp_path)
    _configure(tmp_path, package)
    with TestClient(create_app(package)) as client:
        saved = client.put("/settings/embedding", json={"model": "embed-model"})
        view = client.get("/settings/model")
        status = client.get("/search/index")
    assert saved.status_code == 200
    assert view.json()["embeddingModel"] == "embed-model"
    assert status.json()["built"] is False
