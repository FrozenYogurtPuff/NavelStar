from __future__ import annotations

import asyncio
import sqlite3
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from backend.app import create_app
from backend.semantic_search import semantic_search
from backend.settings import write_embedding
from backend.storage import create_package
from backend.vector_index import rebuild_index


def _work() -> dict[str, Any]:
    return {"title": "书", "revision": 0, "volumes": [], "chapters": [
        {"id": "c1", "title": "相关章", "text": "match正文", "outline": "", "volumeId": None, "position": 0},
        {"id": "c2", "title": "无关章", "text": "无关正文", "outline": "", "volumeId": None, "position": 1},
    ], "nodes": [], "lines": [], "concepts": [], "relations": [], "materials": [], "timePoints": []}


def _package(tmp_path: Path) -> Path:
    package = tmp_path / "book.navelstar"; create_package(package, _work()); return package


def _configure(tmp_path: Path, package: Path, model: str = "qwen3-embedding:0.6b", profile: str = "p1") -> None:
    import json
    config = tmp_path / "config"; config.mkdir(exist_ok=True)
    (config / "settings.json").write_text(json.dumps({"version": 2, "profiles": [{"id": "p1", "baseUrl": "a", "apiKey": "", "enabledModels": [model]}, {"id": "p2", "baseUrl": "b", "apiKey": "", "enabledModels": [model]}]}, ensure_ascii=False), encoding="utf-8")
    write_embedding(package, profile, model)


def _fake(texts, model, profile):
    return [[1.0, 0.0] if "match" in text else [0.0, 1.0] for text in texts]


def test_calibrated_model_applies_floor_and_marks_result(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config")); package = _package(tmp_path); _configure(tmp_path, package)
    asyncio.run(rebuild_index(package, _fake))
    result = asyncio.run(semantic_search(package, "match", 50, _fake))
    assert result["available"] is True
    assert result["calibrated"] is True
    assert result["stale"] is False
    assert [hit["id"] for hit in result["hits"]] == ["c1"]


def test_unknown_model_calibration_warning_is_retained_with_hits(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config")); package = _package(tmp_path); _configure(tmp_path, package, model="un-calibrated-model")
    asyncio.run(rebuild_index(package, _fake))
    result = asyncio.run(semantic_search(package, "match", 50, _fake))
    assert result["available"] is True and result["calibrated"] is False
    assert result["hits"]
    assert result["reason"] == "这个 Embedding 模型我没校准过，下面是最接近的几段，可能都不相关"


def test_unknown_model_stale_index_retains_calibration_and_stale_warnings(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config")); package = _package(tmp_path); _configure(tmp_path, package, model="un-calibrated-model")
    asyncio.run(rebuild_index(package, _fake))
    with sqlite3.connect(package / "work.sqlite3") as conn:
        conn.execute("UPDATE work SET revision = 1"); conn.commit()
    result = asyncio.run(semantic_search(package, "zzz", 50, _fake))
    assert result["available"] is True and result["calibrated"] is False
    assert result["stale"] is True and result["hits"]
    assert result["reason"] == "这个 Embedding 模型我没校准过，下面是最接近的几段，可能都不相关；索引建于这次改动之前，最近的改动没算进来"


def test_semantic_route_provider_failure_returns_200(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config")); package = _package(tmp_path); _configure(tmp_path, package)
    asyncio.run(rebuild_index(package, _fake))
    monkeypatch.setattr("backend.semantic_search.embed_texts", _fail)
    with TestClient(create_app(package)) as client:
        response = client.get("/search/semantic?q=x")
    assert response.status_code == 200 and response.json()["available"] is False and response.json()["reason"]


async def _fail(*args):
    raise RuntimeError("provider unavailable")


def test_stale_index_still_returns_hits_with_warning(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config")); package = _package(tmp_path); _configure(tmp_path, package)
    asyncio.run(rebuild_index(package, _fake))
    with sqlite3.connect(package / "work.sqlite3") as conn:
        conn.execute("UPDATE work SET revision = 1"); conn.commit()
    result = asyncio.run(semantic_search(package, "match", 50, _fake))
    assert result["available"] is True
    assert result["stale"] is True
    assert result["hits"]
    assert result["reason"] == "索引建于这次改动之前，最近的改动没算进来"


def test_mismatched_index_still_returns_no_hits(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config")); package = _package(tmp_path); _configure(tmp_path, package)
    asyncio.run(rebuild_index(package, _fake))
    settings = package / "settings.json"
    settings.write_text(settings.read_text(encoding="utf-8").replace("qwen3-embedding:0.6b", "p2:qwen3-embedding:0.6b"), encoding="utf-8" )
    result = asyncio.run(semantic_search(package, "match", 50, _fake))
    assert result["available"] is False
    assert result["stale"] is False
    assert result["hits"] == []


def test_missing_index_reason_is_reused(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config")); package = _package(tmp_path); _configure(tmp_path, package)
    result = asyncio.run(semantic_search(package, "x", 50, _fake))
    assert result["available"] is False and result["stale"] is False and result["reason"] == "尚未建立索引"


def test_calibrated_model_empty_result_has_explicit_reason(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"
    work = _work(); work["chapters"] = [work["chapters"][1]]
    create_package(package, work)
    _configure(tmp_path, package)
    asyncio.run(rebuild_index(package, _fake))
    result = asyncio.run(semantic_search(package, "match", 50, _fake))
    assert result["available"] is True
    assert result["calibrated"] is True
    assert result["stale"] is False
    assert result["hits"] == []
    assert result["reason"] == "没有和这句话意思相近的内容"


def test_calibrated_model_stale_empty_result_keeps_both_reasons(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"
    work = _work(); work["chapters"] = [work["chapters"][1]]
    create_package(package, work)
    _configure(tmp_path, package)
    asyncio.run(rebuild_index(package, _fake))
    with sqlite3.connect(package / "work.sqlite3") as conn:
        conn.execute("UPDATE work SET revision = 1"); conn.commit()
    result = asyncio.run(semantic_search(package, "match", 50, _fake))
    assert result["available"] is True
    assert result["calibrated"] is True
    assert result["stale"] is True
    assert result["hits"] == []
    assert result["reason"] == "没有和这句话意思相近的内容；索引建于这次改动之前，最近的改动没算进来"


def test_query_uses_built_model_and_drops_deleted_object(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config")); package = _package(tmp_path); _configure(tmp_path, package)
    calls = []
    async def fake(texts, model, profile): calls.append((model, profile["baseUrl"])); return _fake(texts, model, profile)
    asyncio.run(rebuild_index(package, fake))
    with sqlite3.connect(package / "work.sqlite3") as conn: conn.execute("DELETE FROM chapter"); conn.commit()
    result = asyncio.run(semantic_search(package, "match", 50, fake))
    assert calls[-1] == ("qwen3-embedding:0.6b", "a") and result["hits"] == []
