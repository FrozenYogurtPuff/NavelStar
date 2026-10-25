from __future__ import annotations

import asyncio
import json
import re
import sqlite3
from contextlib import closing
from pathlib import Path
from typing import Any, ClassVar

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.semantic_search import semantic_search
from backend.storage import create_package, load_work
from backend.vector_index import CHUNK_VERSION, _chunks, embed_texts, index_status, rebuild_index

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


def _configure(
    tmp_path: Path,
    package: Path,
    model: str | None = "embed-model",
    *,
    enabled: bool = True,
    enabled_models: list[str] | None = None,
) -> None:
    config = tmp_path / "config"
    config.mkdir(exist_ok=True)
    (config / "settings.json").write_text(json.dumps({
        "version": 2,
        "profiles": [{
            "id": "p1",
            "name": "本地",
            "baseUrl": "http://fake/v1",
            "apiKey": "x",
            "enabled": enabled,
            "enabledModels": enabled_models if enabled_models is not None else ["embed-model"],
        }],
    }), encoding="utf-8")
    (package / "settings.json").write_text(json.dumps({"version": 1, "agent": {}, "embedding": {"model": model}}), encoding="utf-8")


async def _fake_embedder(texts, model, profile):
    assert model == "embed-model"
    assert profile["id"] == "p1"
    return [[float((sum(map(ord, text)) + i) % 97) for i in range(8)] for text in texts]


def test_embed_batch_boundary_rebuild_and_search_are_end_to_end(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """The real SDK seam must preserve order across [50, 50, 20] embeddings."""
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    work = {
        "title": "批处理边界书",
        "volumes": [],
        "chapters": [
            {
                "id": f"c{i:03d}",
                "position": i,
                "volumeId": None,
                "title": f"target-{i:03d}",
                "outline": "",
                "text": "",
                "beats": [],
            }
            for i in range(1, 121)
        ],
        "timeNodes": [], "lines": [], "nodes": [], "concepts": [], "relations": [], "materials": [],
    }
    package = tmp_path / "batch-boundary.navelstar"
    create_package(package, work)
    _configure(tmp_path, package)

    class Item:
        def __init__(self, index: int, embedding: list[float]) -> None:
            self.index = index
            self.embedding = embedding

    class Result:
        def __init__(self, data: list[Item]) -> None:
            self.data = data

    class Embeddings:
        async def create(self, **kwargs: Any) -> Result:
            texts = list(kwargs["input"])
            items = []
            for index, text in enumerate(texts):
                match = re.search(r"target-(\d+)", text)
                assert match is not None
                vector = [0.0] * 121
                vector[int(match.group(1))] = 1.0
                items.append(Item(index, vector))
            return Result(items)

    class Client:
        embeddings: ClassVar[Embeddings] = Embeddings()

        async def close(self) -> None:
            return None

    monkeypatch.setattr("backend.vector_index.AsyncOpenAI", lambda **kwargs: Client())
    result = asyncio.run(rebuild_index(package))
    assert result["chunks"] == 120
    for query, expected_id in (
        ("target-050", "c050"),       # first batch's final item (chunk 50)
        ("target-051", "c051"),       # second batch's first item (chunk 51)
        ("target-120", "c120"),       # final batch's final item (chunk 120)
    ):
        search = asyncio.run(semantic_search(package, query, 1))
        assert search["available"] is True
        assert search["hits"] and search["hits"][0]["id"] == expected_id


def test_chunks_follow_shared_fields_and_paragraphs(tmp_path: Path) -> None:
    """~~按空行切成「甲段\\n同段」「乙段」「丙段」三块~~：10-26 起一个换行一段、空行不算一段，四段合起来没到 400 字，是一块，
    段号区间是 read_chapter 的 0..4。别的格子没有段号。"""
    chunks = _chunks(SEED)
    assert [(c["kind"], c["field"], c["text"], c["paragraph_start"], c["paragraph_end"]) for c in chunks] == [
        ("chapter", "title", "第一章", None, None),
        ("chapter", "text", "甲段\n同段\n乙段\n丙段", 0, 4),
        ("chapter", "outline", "章纲", None, None),
        ("volume", "title", "第一卷", None, None),
        ("volume", "outline", "卷纲", None, None),
    ]


def _long_chapter(paragraphs: int = 150, seed: int = 7) -> str:
    """照作者的书：一个换行一段、没有空行，段长从一个字的「嗯。」到三百来字不等，偶尔一段比一块的上限还长。"""
    import random
    rng = random.Random(seed)
    lengths = [rng.choice([1, 3, 12, 25, 40, 60, 90, 150, 320]) for _ in range(paragraphs)]
    lengths[37] = 520
    return "\n".join(f"{index:03d}" + "字" * length for index, length in enumerate(lengths))


def test_long_chapter_blocks_stay_under_the_cap_keep_paragraphs_whole_and_carry_their_range(tmp_path: Path) -> None:
    from backend.agent_tools import SEMANTIC_BLOCK_CHARS, _addressable_paragraphs, read_chapter

    text = _long_chapter()
    work = {**SEED, "chapters": [{**SEED["chapters"][0], "text": text}]}
    paragraphs = _addressable_paragraphs(text)
    assert len(paragraphs) == 150
    blocks = [c for c in _chunks(work) if c["field"] == "text"]
    assert 15 < len(blocks) < 150
    covered = 0
    for block in blocks:
        start, end = block["paragraph_start"], block["paragraph_end"]
        assert start == covered and end > start
        assert len(block["text"]) <= SEMANTIC_BLOCK_CHARS or end - start == 1
        # 不切开一段：块的原文正好是这几段整段接起来，读这个区间读到的就是它。
        assert block["text"] == "\n".join(paragraphs[start:end])
        assert read_chapter(work, "c1", None, (start, end))["paragraphs"] == block["text"].split("\n")
        covered = end
    assert covered == len(paragraphs)
    alone = next(block for block in blocks if block["paragraph_start"] == 37)
    assert (alone["paragraph_end"], len(alone["text"])) == (38, 523)


def test_rebuild_writes_derived_index_and_status(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = _package(tmp_path)
    _configure(tmp_path, package)
    result = asyncio.run(rebuild_index(package, _fake_embedder))
    assert result == {"chunks": 5, "reused": 0, "embedded": 5, "model": "embed-model", "profileId": "p1", "indexedRevision": 0}
    index = package / "derived" / "index.sqlite3"
    assert index.is_file()
    assert (package / "work.sqlite3").stat().st_size != 0
    status = index_status(package)
    assert status == {"built": True, "model": "embed-model", "profileId": "p1", "indexedRevision": 0, "currentRevision": 0, "chunks": 5, "stale": False, "mismatch": False, "mismatchKind": None, "reason": None}
    with sqlite3.connect(index) as conn:
        assert conn.execute("SELECT chunk_version FROM index_meta").fetchone() == (CHUNK_VERSION,)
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
    assert status["mismatchKind"] == "config"

    _configure(tmp_path, package)
    with sqlite3.connect(package / "work.sqlite3") as conn:
        conn.execute("UPDATE work SET revision = 1")
        conn.commit()
    status = index_status(package)
    assert status["stale"] is True
    assert status["mismatch"] is False
    assert status["mismatchKind"] is None


def test_incremental_rebuild_reuses_unchanged_chunks_and_reembeds_changed_text(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = _package(tmp_path); _configure(tmp_path, package)
    calls: list[list[str]] = []

    async def recording(texts, model, profile):
        calls.append(list(texts))
        return await _fake_embedder(texts, model, profile)

    first = asyncio.run(rebuild_index(package, recording))
    with sqlite3.connect(package / "work.sqlite3") as conn:
        conn.execute("UPDATE chapter SET text = ? WHERE id = ?", ("甲段\n同段\n\n修改后的乙段\n\n丙段", "c1"))
        conn.execute("UPDATE work SET revision = 1")
        conn.commit()
    second = asyncio.run(rebuild_index(package, recording))
    assert first["reused"] == 0 and first["embedded"] == first["chunks"]
    assert second["reused"] == 4 and second["embedded"] == 1
    assert second["reused"] + second["embedded"] == second["chunks"]
    assert sum(len(batch) for batch in calls) == 6


def test_incremental_rebuild_does_not_reuse_when_model_or_profile_changes(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = _package(tmp_path); _configure(tmp_path, package)
    asyncio.run(rebuild_index(package, _fake_embedder))
    config = tmp_path / "config" / "settings.json"
    data = json.loads(config.read_text(encoding="utf-8"))
    data["profiles"][0]["enabledModels"].append("other-model")
    config.write_text(json.dumps(data), encoding="utf-8")
    (package / "settings.json").write_text(
        json.dumps({"version": 1, "agent": {}, "embedding": {"model": "other-model"}}),
        encoding="utf-8",
    )
    embedded: list[str] = []

    async def recording(texts, model, profile):
        embedded.extend(texts)
        return [[float((sum(map(ord, text)) + i) % 97) for i in range(8)] for text in texts]

    result = asyncio.run(rebuild_index(package, recording))
    assert result["reused"] == 0
    assert result["embedded"] == result["chunks"]
    assert len(embedded) == result["chunks"]


def test_incremental_rebuild_does_not_reuse_changed_text_vector(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = _package(tmp_path); _configure(tmp_path, package)
    embedded: list[str] = []

    async def recording(texts, model, profile):
        embedded.extend(texts)
        return await _fake_embedder(texts, model, profile)

    asyncio.run(rebuild_index(package, recording))
    embedded.clear()
    index = package / "derived" / "index.sqlite3"
    changed_block = "甲段\n同段\n修改后的乙段\n丙段"
    changed_key = ("chapter", "c1", "text", None, changed_block)
    with sqlite3.connect(package / "work.sqlite3") as conn:
        conn.execute("UPDATE chapter SET text = ? WHERE id = ?", ("甲段\n同段\n\n修改后的乙段\n\n丙段", "c1")); conn.execute("UPDATE work SET revision = 1"); conn.commit()
    asyncio.run(rebuild_index(package, recording))
    assert embedded == [changed_block]
    with sqlite3.connect(index) as conn:
        row = conn.execute("SELECT kind,object_id,field,time_point_id,text,vector,paragraph_start,paragraph_end FROM chunk WHERE text = ?", (changed_block,)).fetchone()
    assert row is not None
    assert row[:5] == changed_key
    assert row[6:] == (0, 4)
    vector = asyncio.run(_fake_embedder([changed_block], "embed-model", {"id": "p1"}))[0]
    assert row[5] == __import__("array").array("f", vector).tobytes()


def _write_legacy_index(package: Path, profile_id: str, model: str, revision: int) -> None:
    """10-26 之前建的索引，照那时 `_write_index` 的表结构原样：块没有段号两格，index_meta 没有切块版本那一格，
    正文按空行切（「甲段\\n同段」「乙段」「丙段」三块）。"""
    import array
    path = package / "derived" / "index.sqlite3"
    path.parent.mkdir(exist_ok=True)
    with closing(sqlite3.connect(path)) as conn:
        conn.executescript("""
        CREATE TABLE chunk (
          id INTEGER PRIMARY KEY, kind TEXT NOT NULL, object_id TEXT NOT NULL,
          field TEXT NOT NULL, time_point_id TEXT NULL, text TEXT NOT NULL,
          vector BLOB NOT NULL
        );
        CREATE TABLE index_meta (
          built_with_profile TEXT NOT NULL, built_with_model TEXT NOT NULL,
          built_at TEXT NOT NULL, indexed_revision INTEGER NOT NULL
        );
        """)
        for text in ("甲段\n同段", "乙段", "丙段"):
            conn.execute(
                "INSERT INTO chunk(kind,object_id,field,time_point_id,text,vector) VALUES(?,?,?,?,?,?)",
                ("chapter", "c1", "text", None, text, array.array("f", [1.0] * 8).tobytes()),
            )
        conn.execute("INSERT INTO index_meta VALUES(?,?,?,?)", (profile_id, model, "2026-10-20T00:00:00+00:00", revision))
        conn.commit()


def test_legacy_index_is_unusable_and_asks_for_rebuild_not_stale(tmp_path: Path, monkeypatch) -> None:
    """旧的整章（按空行切）索引：同一个档案、同一个模型、作品也没改过，照样当「不可用、要重建」（同换了模型那一档）。
    不能当「过期但照用」：旧块没有段号，段号口径也对不上。"""
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = _package(tmp_path)
    _configure(tmp_path, package)
    _write_legacy_index(package, "p1", "embed-model", 0)

    status = index_status(package)
    # 界面那一句照「要重建」那一套走（built 真、mismatch 真 → 「重建索引」），不是「索引损坏、没建过」那一档。
    assert status == {"built": True, "model": "embed-model", "profileId": "p1", "indexedRevision": 0, "currentRevision": 0,
                      "chunks": 3, "stale": False, "mismatch": True, "mismatchKind": "chunking",
                      "reason": "索引是旧的切法建的（按空行分块），段号对不上，需要重建索引"}
    searched = asyncio.run(semantic_search(package, "甲段", 5, _fake_embedder))
    assert searched["available"] is False and searched["hits"] == []

    # AI 那一头：按意思找不拿旧块，改用关键词，照实说语义索引不可用。
    from types import SimpleNamespace
    from typing import cast

    from backend import agent as agent_module
    monkeypatch.setattr("backend.semantic_search.embed_texts", _fake_embedder)
    deps = agent_module.AgentDeps(work=load_work(package), now_time_id=None, focus={}, package=str(package), thread_id="t", round_id="r")
    result = agent_module.search_manuscript_tool(cast(Any, SimpleNamespace(deps=deps)), "乙段", "semantic")
    assert (result["mode"], result["reason"]) == ("keyword_fallback", "语义索引不可用，改用关键词搜索")
    assert [(hit["paragraph_no"], hit["read_from"], hit["read_to"]) for hit in result["hits"]] == [(3, 1, 4)]

    # 重建一次就好了：新切法、带切块版本。
    asyncio.run(rebuild_index(package, _fake_embedder))
    rebuilt = index_status(package)
    assert (rebuilt["mismatch"], rebuilt["mismatchKind"], rebuilt["stale"], rebuilt["reason"], rebuilt["chunks"]) == (False, None, False, None, 5)


@pytest.mark.parametrize("change", ["model", "profile_gone"])
def test_legacy_index_with_changed_config_says_config(tmp_path: Path, monkeypatch, change: str) -> None:
    """旧切法建的、配置也变了：两种都要重建，界面说换了模型那一句（mismatchKind 是 config），那才是作者要动手的那一件。"""
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = _package(tmp_path)
    _configure(tmp_path, package)
    if change == "model":
        _write_legacy_index(package, "p1", "older-model", 0)
    else:
        _write_legacy_index(package, "p-gone", "embed-model", 0)
        (package / "settings.json").write_text(json.dumps({"version": 1, "embedding": {"model": "p-gone:embed-model"}}), encoding="utf-8")

    status = index_status(package)
    assert (status["built"], status["mismatch"], status["mismatchKind"]) == (True, True, "config")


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
    with sqlite3.connect(package / "work.sqlite3") as conn:
        conn.execute("UPDATE chapter SET text = ? WHERE id = ?", ("发生变化的正文", "c1"))
        conn.execute("UPDATE work SET revision = 1")
        conn.commit()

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
        return {"chunks": 6, "reused": 0, "embedded": 6, "model": "embed-model", "profileId": "p1", "indexedRevision": 0}

    monkeypatch.setattr(vector_index, "rebuild_index", fake_rebuild)
    with TestClient(create_app(package)) as client:
        response = client.post("/search/index/rebuild")
    assert response.status_code == 200
    assert response.json() == {"chunks": 6, "reused": 0, "embedded": 6, "model": "embed-model", "profileId": "p1", "indexedRevision": 0}


def test_embedding_settings_and_status_routes(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = _package(tmp_path)
    _configure(tmp_path, package)
    with TestClient(create_app(package)) as client:
        saved = client.put("/settings/embedding", json={"model": "embed-model"})
        view = client.get("/settings/model")
        status = client.get("/search/index")
    assert saved.status_code == 200
    assert view.json()["embeddingModel"] == "p1:embed-model"
    assert status.json()["built"] is False


def test_embedder_output_order_is_index_order(monkeypatch) -> None:
    class Item:
        def __init__(self, index, embedding): self.index, self.embedding = index, embedding
    class Result:
        data: ClassVar[list[Item]] = [Item(1, [2.0]), Item(0, [1.0])]
    class Embeddings:
        async def create(self, **kwargs): return Result()
    class Client:
        embeddings: ClassVar[Embeddings] = Embeddings()
        async def close(self): pass
    monkeypatch.setattr("backend.vector_index.AsyncOpenAI", lambda **kwargs: Client())
    assert asyncio.run(embed_texts(["a", "b"], "m", {"baseUrl": "x", "apiKey": "k"})) == [[1.0], [2.0]]


def test_rebuild_successfully_replaces_existing_index(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = _package(tmp_path); _configure(tmp_path, package)
    asyncio.run(rebuild_index(package, _fake_embedder))
    with sqlite3.connect(package / "work.sqlite3") as conn:
        conn.execute("UPDATE work SET revision=1"); conn.commit()
    asyncio.run(rebuild_index(package, _fake_embedder))
    assert index_status(package)["stale"] is False


def test_rebuild_rejects_short_vector_batch_without_index(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = _package(tmp_path); _configure(tmp_path, package)
    async def short(texts, model, profile): return [[0.0] * 8 for _ in texts][:-1]
    with pytest.raises(ValueError, match="vector count"): asyncio.run(rebuild_index(package, short))
    assert not (package / "derived" / "index.sqlite3").exists()


def test_stale_is_true_when_revision_moves_backward(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = _package(tmp_path); _configure(tmp_path, package)
    asyncio.run(rebuild_index(package, _fake_embedder))
    with sqlite3.connect(package / "work.sqlite3") as conn:
        conn.execute("UPDATE work SET revision=5"); conn.commit()
    asyncio.run(rebuild_index(package, _fake_embedder))
    assert index_status(package)["indexedRevision"] == 5
    with sqlite3.connect(package / "work.sqlite3") as conn:
        conn.execute("UPDATE work SET revision=2"); conn.commit()
    assert index_status(package)["stale"] is True


def test_profile_change_is_mismatch_even_same_model(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = _package(tmp_path); _configure(tmp_path, package)
    asyncio.run(rebuild_index(package, _fake_embedder))
    config = tmp_path / "config" / "settings.json"
    data = json.loads(config.read_text(encoding="utf-8")); data["profiles"].append({**data["profiles"][0], "id":"p2"})
    config.write_text(json.dumps(data), encoding="utf-8")
    (package / "settings.json").write_text(json.dumps({"version": 1, "embedding": {"model": "p2:embed-model"}}), encoding="utf-8")
    status = index_status(package)
    assert status["mismatch"] is True and status["stale"] is False
    assert status["mismatchKind"] == "config"


def test_disabled_embedding_model_rejects_before_embedder(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = _package(tmp_path); _configure(tmp_path, package, "not-enabled")
    called = False
    async def fake(*args):
        nonlocal called; called = True; return []
    with pytest.raises(Exception, match="embedding model profile is not available: not-enabled"):
        asyncio.run(rebuild_index(package, fake))
    assert called is False


def test_embedding_model_not_enabled_rejects_before_embedder(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = _package(tmp_path)
    _configure(tmp_path, package, "p1:not-enabled", enabled_models=["embed-model"])
    called = False

    async def fake(texts, *args):
        nonlocal called
        called = True
        return [[0.0] * 8 for _ in texts]

    with pytest.raises(Exception, match="embedding model is not enabled: not-enabled"):
        asyncio.run(rebuild_index(package, fake))
    assert called is False


def test_disabled_embedding_profile_rejects_before_embedder(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = _package(tmp_path)
    _configure(tmp_path, package, "p1:embed-model", enabled=False)
    called = False

    async def fake(*args):
        nonlocal called
        called = True
        return []

    with pytest.raises(Exception, match="embedding model profile is not available: embed-model"):
        asyncio.run(rebuild_index(package, fake))
    assert called is False


def test_mid_write_failure_removes_temp_and_preserves_old_index(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = _package(tmp_path); _configure(tmp_path, package)
    asyncio.run(rebuild_index(package, _fake_embedder))
    target = package / "derived" / "index.sqlite3"; before = target.read_bytes()
    from backend import vector_index
    original = vector_index._write_index
    def fail(path, *args):
        original(path, args[0][:1], args[1][:1], args[2], args[3], args[4])
        raise RuntimeError("mid-write")
    monkeypatch.setattr(vector_index, "_write_index", fail)
    with pytest.raises(RuntimeError, match="mid-write"): asyncio.run(rebuild_index(package, _fake_embedder))
    assert target.read_bytes() == before
    assert not list((package / "derived").glob("*.tmp"))


def test_empty_fields_are_not_indexed(tmp_path: Path) -> None:
    seed = {**SEED, "volumes": [SEED["volumes"][0], {"id":"v2", "position":1, "title":"", "outline":""}]}
    assert all(c["text"] for c in _chunks(seed))
    assert not any(c["object_id"] == "v2" for c in _chunks(seed))
