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


def test_ai_hits_from_a_real_index_are_blocks_that_read_chapter_reads_back(tmp_path: Path, monkeypatch) -> None:
    """真索引、真 semantic_search（只换 embedder）：一章 150 段、一个换行一段，命中的是那一块，不是整章；
    paragraph_no 是块的第一段，read_from / read_to 交给 read_chapter 读回来逐字就是那一块。同一章离得远的两块各回一条
    （搜索那一层照旧一章一条）。"""
    from types import SimpleNamespace
    from typing import cast

    from backend import agent as agent_module
    from backend.agent_tools import SEMANTIC_BLOCK_CHARS, _addressable_paragraphs
    from backend.storage import load_work

    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    lines = [f"第{index + 1}段，" + "雨声" * (8 + index % 9) + "。" for index in range(150)]
    lines[20] = "沈砚在檐下看见match那一封信。"
    lines[140] = "那封match的信后来烧了。"
    work = _work(); work["chapters"] = [{**work["chapters"][0], "text": "\n".join(lines)}, work["chapters"][1]]
    package = tmp_path / "book.navelstar"; create_package(package, work); _configure(tmp_path, package)
    asyncio.run(rebuild_index(package, _fake))
    monkeypatch.setattr("backend.semantic_search.embed_texts", _fake)

    # semantic_search 的 blocks 那一种回包形状：test_agent.py 的 `_block_hit` 照它造假命中，这里钉住它没走样。
    raw = asyncio.run(semantic_search(package, "match", 50, blocks=True))
    blocks = [hit for hit in raw["hits"] if hit["field"] == "text"]
    assert len(blocks) == 2
    assert all(set(block) == {"kind", "id", "title", "path", "field", "timePointId", "score", "excerpt", "text", "paragraph_start", "paragraph_end"} for block in blocks)
    # 搜索那一层（/search/semantic）不带这几格，形状同 SemanticSearchHit，一章的正文只留一条。
    plain = asyncio.run(semantic_search(package, "match", 50))
    assert all(set(hit) == {"kind", "id", "title", "path", "field", "timePointId", "score", "excerpt"} for hit in plain["hits"])
    assert [(hit["id"], hit["field"]) for hit in plain["hits"]] == [("c1", "text")]

    deps = agent_module.AgentDeps(work=load_work(package), now_time_id=None, focus={}, package=str(package), thread_id="t", round_id="r")
    ctx = cast(Any, SimpleNamespace(deps=deps))
    paragraphs = _addressable_paragraphs(work["chapters"][0]["text"])
    # ~~连同 `find_style_examples`~~：第 2e 步起它不走语义索引（名字表 + 全文检索，`test_style_examples.py`），这里只剩 `search_manuscript` 的 semantic。
    for result in (agent_module.search_manuscript_tool(ctx, "match", "semantic"),):
        assert result["mode"] == "semantic"
        hits = sorted(result["hits"], key=lambda hit: hit["read_from"])
        assert [hit["read_from"] <= marked < hit["read_to"] for hit, marked in zip(hits, (20, 140), strict=True)] == [True, True]
        for hit in hits:
            assert hit["chapter_id"] == "c1" and "match" in hit["excerpt"]
            assert len(hit["excerpt"]) <= SEMANTIC_BLOCK_CHARS < len(work["chapters"][0]["text"])
            assert hit["paragraph_no"] == hit["read_from"] + 1
            read = asyncio.run(agent_module.read_chapter_tool(ctx, "c1", paragraph_start=hit["read_from"], paragraph_end=hit["read_to"]))
            assert "\n".join(read["paragraphs"]) == hit["excerpt"]
            assert read["paragraphs"] == paragraphs[hit["read_from"]:hit["read_to"]]


def test_query_uses_built_model_and_drops_deleted_object(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config")); package = _package(tmp_path); _configure(tmp_path, package)
    calls = []
    async def fake(texts, model, profile): calls.append((model, profile["baseUrl"])); return _fake(texts, model, profile)
    asyncio.run(rebuild_index(package, fake))
    with sqlite3.connect(package / "work.sqlite3") as conn: conn.execute("DELETE FROM chapter"); conn.commit()
    result = asyncio.run(semantic_search(package, "match", 50, fake))
    assert calls[-1] == ("qwen3-embedding:0.6b", "a") and result["hits"] == []
