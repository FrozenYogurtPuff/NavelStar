"""Rebuildable semantic-search index stored outside the authoritative database."""
from __future__ import annotations

import inspect
import sqlite3
import tempfile
from collections.abc import Awaitable, Callable, Mapping, Sequence
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

from openai import AsyncOpenAI

from .agent_tools import _paragraph_blocks
from .projection import point_ranks
from .search import SEARCH_FIELDS
from .settings import package_settings, resolve_model, safe_api_key, user_settings
from .storage import DERIVED_DIRNAME, closed_after, load_work

INDEX_FILENAME = "index.sqlite3"
EMBED_BATCH = 50
# 章正文怎么切块。块的段号区间存在索引里、原样交给 AI，切法一变旧索引的段号就对不上：切法每变一次加一，
# 版本不一样的索引当「要重建」（同换了模型），不当「过期但照用」。
# 1：按空行切（index_meta 里没有这一格）；2：连续几段合成不超过约 400 字的一块（10-26，`_paragraph_blocks`）。
CHUNK_VERSION = 2
LEGACY_CHUNK_VERSION = 1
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
        timeout=60.0,
        max_retries=0,
    )
    try:
        vectors: list[list[float]] = []
        for start in range(0, len(texts), EMBED_BATCH):
            result = await client.embeddings.create(model=model, input=list(texts[start : start + EMBED_BATCH]))
            vectors.extend(list(item.embedding) for item in sorted(result.data, key=lambda item: item.index))
        return vectors
    finally:
        await client.close()


def _index_path(package: str | Path) -> Path:
    root = Path(package).expanduser()
    derived = root / DERIVED_DIRNAME
    derived.mkdir(exist_ok=True)
    return derived / INDEX_FILENAME


def _chunks(work: Mapping[str, Any]) -> list[dict[str, Any]]:
    chunks: list[dict[str, Any]] = []
    ranks = point_ranks(work)

    def add(
        kind: str, item: Mapping[str, Any], field: str, text: str, time_id: str | None = None,
        paragraphs: tuple[int, int] | None = None,
    ) -> None:
        if text:
            chunks.append({
                "kind": kind, "object_id": str(item["id"]), "field": field,
                "time_point_id": time_id, "text": text,
                "paragraph_start": None if paragraphs is None else paragraphs[0],
                "paragraph_end": None if paragraphs is None else paragraphs[1],
            })

    for chapter in work.get("chapters", []):
        for field in SEARCH_FIELDS["chapter"]:
            if field == "text":
                for start, end, block in _paragraph_blocks(str(chapter.get(field, ""))):
                    add("chapter", chapter, field, block, paragraphs=(start, end))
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
        # paragraph_start / paragraph_end：章正文那一块在 read_chapter 里的 0 起左闭右开区间，别的格子是 NULL。
        conn.executescript("""
        CREATE TABLE chunk (
          id INTEGER PRIMARY KEY, kind TEXT NOT NULL, object_id TEXT NOT NULL,
          field TEXT NOT NULL, time_point_id TEXT NULL, text TEXT NOT NULL,
          vector BLOB NOT NULL, paragraph_start INTEGER NULL, paragraph_end INTEGER NULL
        );
        CREATE TABLE index_meta (
          built_with_profile TEXT NOT NULL, built_with_model TEXT NOT NULL,
          built_at TEXT NOT NULL, indexed_revision INTEGER NOT NULL,
          chunk_version INTEGER NOT NULL
        );
        """)
        import array
        for chunk, vector in zip(chunks, vectors):
            values = array.array("f", vector).tobytes()
            conn.execute(
                "INSERT INTO chunk(kind,object_id,field,time_point_id,text,vector,paragraph_start,paragraph_end)"
                " VALUES(?,?,?,?,?,?,?,?)",
                (chunk["kind"], chunk["object_id"], chunk["field"], chunk["time_point_id"], chunk["text"], values,
                 chunk.get("paragraph_start"), chunk.get("paragraph_end")),
            )
        conn.execute(
            "INSERT INTO index_meta VALUES(?,?,?,?,?)",
            (profile_id, model, datetime.now(UTC).isoformat(), revision, CHUNK_VERSION),
        )
        conn.commit()
    finally:
        conn.close()


def _embedding_profile(package: str | Path) -> dict[str, Any]:
    settings = package_settings(package).get("embedding")
    configured = settings if isinstance(settings, dict) else {}
    value = configured.get("model")
    rows = [p for p in user_settings().get("profiles", []) if isinstance(p, dict)]
    found = resolve_model(value, rows)
    return found[0] if found else {}


def _embedding_model(package: str | Path) -> tuple[str | None, dict[str, Any]]:
    settings = package_settings(package).get("embedding")
    configured = settings if isinstance(settings, dict) else {}
    value = configured.get("model")
    rows = [p for p in user_settings().get("profiles", []) if isinstance(p, dict)]
    found = resolve_model(value, rows)
    if found:
        return found[1], found[0]
    if isinstance(value, str) and value:
        _, separator, model = value.partition(":")
        return (model if separator else value), {}
    return None, {}


async def rebuild_index(package: str | Path, embedder: Embedder = embed_texts) -> dict[str, Any]:
    work = load_work(package)
    model, profile = _embedding_model(package)
    if not isinstance(model, str) or not model:
        raise EmbeddingNotConfiguredError("未配置 Embedding 模型")
    if not profile or not profile.get("enabled", True):
        raise ValueError(f"embedding model profile is not available: {model}")
    enabled = profile.get("enabledModels", [])
    if not isinstance(enabled, list) or model not in enabled:
        raise ValueError(f"embedding model is not enabled: {model}")
    profile_id = str(profile.get("id", ""))
    chunks = _chunks(work)
    target = _index_path(package)
    reusable: dict[tuple[str, str, str, str | None, str], list[bytes]] = {}
    # 切法版本不一样的旧索引也照样复用：向量只看模型和原文，原文一字不差的块（卡、纲，短得成一块的章）算出来是同一个。
    if target.is_file():
        try:
            with closed_after(sqlite3.connect(target)) as old_conn:
                meta = old_conn.execute("SELECT built_with_profile,built_with_model FROM index_meta").fetchone()
                if meta == (profile_id, model):
                    for row in old_conn.execute("SELECT kind,object_id,field,time_point_id,text,vector FROM chunk"):
                        key = (*row[:4], row[4])
                        reusable.setdefault(key, []).append(row[5])
        except sqlite3.Error:
            reusable = {}
    vectors: list[Sequence[float]] = []
    to_embed: list[dict[str, Any]] = []
    reused_vectors: dict[int, bytes] = {}
    for index, chunk in enumerate(chunks):
        key = (chunk["kind"], chunk["object_id"], chunk["field"], chunk["time_point_id"], chunk["text"])
        old = reusable.get(key)
        if old:
            reused_vectors[index] = old.pop(0)
        else:
            to_embed.append(chunk)
    texts = [str(chunk["text"]) for chunk in to_embed]
    if texts:
        result = embedder(texts, model, profile)
        embedded_vectors = await result if inspect.isawaitable(result) else result
    else:
        embedded_vectors = []
    if len(embedded_vectors) != len(to_embed):
        raise ValueError("embedding provider returned an unexpected vector count")
    embedded_iter = iter(embedded_vectors)
    for index in range(len(chunks)):
        vectors.append(next(embedded_iter) if index not in reused_vectors else [])
    if reused_vectors:
        import array
        for index, value in reused_vectors.items():
            decoded = array.array("f"); decoded.frombytes(value); vectors[index] = decoded
    embedded_count = len(to_embed)
    reused_count = len(reused_vectors)
    with tempfile.NamedTemporaryFile(dir=target.parent, prefix="index.", suffix=".tmp", delete=False) as temp:
        temp_path = Path(temp.name)
    try:
        _write_index(temp_path, chunks, vectors, profile_id, model, int(work["revision"]))
        temp_path.replace(target)
    except BaseException:
        temp_path.unlink(missing_ok=True)
        raise
    return {"chunks": len(chunks), "reused": reused_count, "embedded": embedded_count, "model": model, "profileId": profile_id, "indexedRevision": int(work["revision"])}


def index_status(package: str | Path) -> dict[str, Any]:
    work = load_work(package)
    current_revision = int(work["revision"])
    model, profile = _embedding_model(package)
    profile_id = str(profile.get("id", ""))
    path = _index_path(package)
    # mismatchKind：mismatch 为真时是哪一种，给界面分开说（`reason` 那句中文不上屏）。"config"：换了嵌入模型或档案、
    # 或者那一档已经不在了；"chunking"：配置没变，是旧切法建的（CHUNK_VERSION 不对）。两种都成立时说 "config"。
    result: dict[str, Any] = {
        "built": False, "model": None, "profileId": None, "indexedRevision": None,
        "currentRevision": current_revision, "chunks": 0, "stale": False,
        "mismatch": False, "mismatchKind": None, "reason": None,
    }
    if not isinstance(model, str) or not model:
        result["reason"] = "未配置 Embedding 模型"
        return result
    if not path.is_file():
        result["reason"] = "尚未建立索引"
        return result
    try:
        conn = sqlite3.connect(path)
        columns = {row[1] for row in conn.execute("PRAGMA table_info(index_meta)")}
        version = "chunk_version" if "chunk_version" in columns else str(LEGACY_CHUNK_VERSION)
        meta = conn.execute(f"SELECT built_with_profile,built_with_model,indexed_revision,{version} FROM index_meta").fetchone()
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
    built_profile, built_model, indexed_revision, chunk_version = meta
    result.update({"built": True, "model": built_model, "profileId": built_profile, "indexedRevision": indexed_revision, "chunks": int(chunks)})
    result["stale"] = int(indexed_revision) != current_revision
    missing_profile = not profile
    config_differs = built_model != model or built_profile != profile_id
    old_chunking = chunk_version != CHUNK_VERSION
    result["mismatch"] = config_differs or missing_profile or old_chunking
    result["mismatchKind"] = "config" if config_differs or missing_profile else ("chunking" if old_chunking else None)
    if missing_profile:
        result["reason"] = "向量索引用的那个服务商档案已经不在了"
    elif config_differs:
        result["reason"] = "索引配置与当前 Embedding 配置不一致"
    elif old_chunking:
        result["reason"] = "索引是旧的切法建的（按空行分块），段号对不上，需要重建索引"
    elif result["stale"]:
        result["reason"] = "作品已变更，需要重建索引"
    return result


__all__ = ["CHUNK_VERSION", "EmbeddingNotConfiguredError", "embed_texts", "index_status", "rebuild_index"]
