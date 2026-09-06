"""Rebuildable semantic-search index stored outside the authoritative database."""
from __future__ import annotations

import sqlite3
import tempfile
from collections.abc import Awaitable, Callable, Mapping, Sequence
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from openai import AsyncOpenAI

from .agent_tools import _paragraphs
from .projection import point_ranks
from .search import SEARCH_FIELDS
from .settings import package_settings, safe_api_key, user_settings
from .storage import DERIVED_DIRNAME, load_work

INDEX_FILENAME = "index.sqlite3"
Embedder = Callable[[Sequence[str], str, Mapping[str, Any]], Awaitable[list[list[float]]]]


class EmbeddingNotConfiguredError(Exception):
    """The package has no semantic-search model configured."""


async def embed_texts(
    texts: Sequence[str], model: str, profile: Mapping[str, Any]
) -> list[list[float]]:
    """Call the configured OpenAI-compatible embedding endpoint.

    This module-level seam is replaced by tests; production is the only path
    that constructs the shared SDK client.
    """
    client = AsyncOpenAI(
        base_url=str(profile.get("baseUrl", "")),
        api_key=safe_api_key(profile.get("apiKey")),
        timeout=10.0,
        max_retries=0,
    )
    try:
        result = await client.embeddings.create(model=model, input=list(texts))
        return [list(item.embedding) for item in sorted(result.data, key=lambda item: item.index)]
    finally:
        await client.close()


def _index_path(package: str | Path) -> Path:
    root = Path(package).expanduser()
    derived = root / DERIVED_DIRNAME
    derived.mkdir(exist_ok=True)
    return derived / INDEX_FILENAME


def _profile() -> dict[str, Any]:
    saved = user_settings()
    profiles = saved.get("profiles")
    active = saved.get("activeProfile")
    if isinstance(profiles, list):
        item = next((p for p in profiles if isinstance(p, dict) and p.get("id") == active), None)
        if isinstance(item, dict):
            return item
    provider = saved.get("provider")
    return provider if isinstance(provider, dict) else {}


def _chunks(work: Mapping[str, Any]) -> list[dict[str, Any]]:
    chunks: list[dict[str, Any]] = []
    ranks = point_ranks(work)

    def add(kind: str, item: Mapping[str, Any], field: str, text: str, time_id: str | None = None) -> None:
        if text:
            chunks.append({
                "kind": kind, "object_id": str(item["id"]), "field": field,
                "time_point_id": time_id, "text": text,
            })

    for chapter in work.get("chapters", []):
        for field in SEARCH_FIELDS["chapter"]:
            if field == "text":
                for paragraph in _paragraphs(str(chapter.get(field, ""))):
                    add("chapter", chapter, field, paragraph)
            else:
                add("chapter", chapter, field, str(chapter.get(field, "")))
    for volume in work.get("volumes", []):
        for field in SEARCH_FIELDS["volume"]:
            add("volume", volume, field, str(volume.get(field, "")))
    for node in work.get("nodes", []):
        for field in SEARCH_FIELDS["planNode"]:
            add("planNode", node, field, str(node.get(field, "")))
    for concept in work.get("concepts", []):
        for field in SEARCH_FIELDS["concept"][:2]:
            add("concept", concept, field, str(concept.get(field, "")))
        snapshots = concept.get("snapshots", {}) or {}
        for time_id in sorted(snapshots, key=lambda value: (ranks.get(value, float("inf")), str(value))):
            add("concept", concept, "snapshot", str(snapshots[time_id]), str(time_id))
    for relation in work.get("relations", []):
        for field in SEARCH_FIELDS["relation"][:1]:
            add("relation", relation, field, str(relation.get(field, "")))
        snapshots = relation.get("snapshots", {}) or {}
        for time_id in sorted(snapshots, key=lambda value: (ranks.get(value, float("inf")), str(value))):
            add("relation", relation, "snapshot", str(snapshots[time_id]), str(time_id))
    for material in work.get("materials", []):
        for field in SEARCH_FIELDS["material"]:
            add("material", material, field, str(material.get(field, "")))
    return chunks


def _write_index(path: Path, chunks: Sequence[Mapping[str, Any]], vectors: Sequence[Sequence[float]], profile_id: str, model: str, revision: int) -> None:
    conn = sqlite3.connect(path)
    try:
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
        import array
        for chunk, vector in zip(chunks, vectors):
            values = array.array("f", vector).tobytes()
            conn.execute(
                "INSERT INTO chunk(kind,object_id,field,time_point_id,text,vector) VALUES(?,?,?,?,?,?)",
                (chunk["kind"], chunk["object_id"], chunk["field"], chunk["time_point_id"], chunk["text"], values),
            )
        conn.execute(
            "INSERT INTO index_meta VALUES(?,?,?,?)",
            (profile_id, model, datetime.now(UTC).isoformat(), revision),
        )
        conn.commit()
    finally:
        conn.close()


async def rebuild_index(package: str | Path, embedder: Embedder = embed_texts) -> dict[str, Any]:
    work = load_work(package)
    settings = package_settings(package)
    embedding = settings.get("embedding")
    model = embedding.get("model") if isinstance(embedding, dict) else None
    if not isinstance(model, str) or not model:
        raise EmbeddingNotConfiguredError("未配置 Embedding 模型")
    profile = _profile()
    enabled = profile.get("enabledModels", [])
    if not isinstance(enabled, list) or model not in enabled:
        raise ValueError(f"embedding model is not enabled: {model}")
    profile_id = str(profile.get("id", ""))
    chunks = _chunks(work)
    texts = [str(chunk["text"]) for chunk in chunks]
    vectors = await embedder(texts, model, profile) if texts else []
    if len(vectors) != len(chunks):
        raise ValueError("embedding provider returned an unexpected vector count")
    target = _index_path(package)
    with tempfile.NamedTemporaryFile(dir=target.parent, prefix="index.", suffix=".tmp", delete=False) as temp:
        temp_path = Path(temp.name)
    try:
        _write_index(temp_path, chunks, vectors, profile_id, model, int(work["revision"]))
        temp_path.replace(target)
    except BaseException:
        temp_path.unlink(missing_ok=True)
        raise
    return {"chunks": len(chunks), "model": model, "profileId": profile_id, "indexedRevision": int(work["revision"])}


def index_status(package: str | Path) -> dict[str, Any]:
    work = load_work(package)
    current_revision = int(work["revision"])
    settings = package_settings(package)
    embedding = settings.get("embedding")
    model = embedding.get("model") if isinstance(embedding, dict) else None
    profile = _profile()
    profile_id = str(profile.get("id", ""))
    path = _index_path(package)
    result: dict[str, Any] = {
        "built": False, "model": None, "profileId": None, "indexedRevision": None,
        "currentRevision": current_revision, "chunks": 0, "stale": False,
        "mismatch": False, "reason": None,
    }
    if not isinstance(model, str) or not model:
        result["reason"] = "未配置 Embedding 模型"
        return result
    if not path.is_file():
        result["reason"] = "尚未建立索引"
        return result
    try:
        conn = sqlite3.connect(path)
        meta = conn.execute("SELECT built_with_profile,built_with_model,indexed_revision FROM index_meta").fetchone()
        chunks = conn.execute("SELECT COUNT(*) FROM chunk").fetchone()[0]
    except sqlite3.Error:
        result["reason"] = "索引损坏"
        return result
    finally:
        if "conn" in locals():
            conn.close()
    if meta is None:
        result["reason"] = "索引损坏"
        return result
    built_profile, built_model, indexed_revision = meta
    result.update({"built": True, "model": built_model, "profileId": built_profile, "indexedRevision": indexed_revision, "chunks": int(chunks)})
    result["stale"] = int(indexed_revision) != current_revision
    result["mismatch"] = built_model != model or built_profile != profile_id
    if result["mismatch"]:
        result["reason"] = "索引配置与当前 Embedding 配置不一致"
    elif result["stale"]:
        result["reason"] = "作品已变更，需要重建索引"
    return result


__all__ = ["EmbeddingNotConfiguredError", "embed_texts", "index_status", "rebuild_index"]
