from __future__ import annotations

import array
import inspect
import math
import sqlite3
from collections.abc import Awaitable, Callable, Mapping, Sequence
from pathlib import Path
from typing import Any

from .storage import load_work
from .vector_index import _embedding_model, _index_path, embed_texts, index_status

SEMANTIC_FLOOR: dict[str, float] = {"qwen3-embedding:0.6b": 0.48}
_CALIBRATION_WARNING = "这个 Embedding 模型我没校准过，下面是最接近的几段，可能都不相关"
_STALE_WARNING = "索引建于这次改动之前，最近的改动没算进来"
_NO_MATCHES_WARNING = "没有和这句话意思相近的内容"


def _reason(*, calibrated: bool, stale: bool, empty: bool) -> str | None:
    parts: list[str] = []
    if not calibrated:
        parts.append(_CALIBRATION_WARNING)
    elif empty:
        parts.append(_NO_MATCHES_WARNING)
    if stale:
        parts.append(_STALE_WARNING)
    return "；".join(parts) or None


def _cosine(a: list[float], b: list[float]) -> float:
    dot = sum(x * y for x, y in zip(a, b))
    na = math.sqrt(sum(x * x for x in a)); nb = math.sqrt(sum(x * x for x in b))
    return dot / (na * nb) if na and nb else 0.0


def _paths(work: Mapping[str, Any]) -> tuple[dict[str, Mapping[str, Any]], dict[str, Mapping[str, Any]]]:
    chapters = {str(x["id"]): x for x in work.get("chapters", [])}
    volumes = {str(x["id"]): x for x in work.get("volumes", [])}
    return chapters, volumes


def _hit(work: Mapping[str, Any], chunk: Mapping[str, Any], score: float) -> dict[str, Any] | None:
    kind, oid = str(chunk["kind"]), str(chunk["object_id"])
    _, volumes = _paths(work)
    item = next((x for x in work.get({"chapter":"chapters","volume":"volumes","planNode":"nodes","concept":"concepts","relation":"relations","material":"materials"}.get(kind, ""), []) if str(x.get("id")) == oid), None)
    if item is None:
        return None
    title = str(item.get("title", ""))
    path = ""
    if kind == "chapter":
        volume = volumes.get(str(item.get("volumeId")))
        path = f"{volume['title']} / {title}" if volume else ""
    elif kind == "planNode":
        nodes = {str(x["id"]): x for x in work.get("nodes", [])}; lines = {str(x["id"]): x for x in work.get("lines", [])}
        parts = [title]; parent = item.get("parentId"); seen: set[str] = set()
        while parent is not None and str(parent) not in seen:
            seen.add(str(parent)); p = nodes.get(str(parent));
            if p is None: break
            parts.append(str(p.get("title", ""))); parent = p.get("parentId")
        line = lines.get(str(item.get("lineId")))
        if line: parts.append(str(line.get("title", "")))
        parts = [x for x in reversed(parts) if x]; path = " / ".join(parts) if len(parts) > 1 else ""
    text = str(chunk["text"])
    return {"kind": kind, "id": oid, "title": title, "path": path, "field": str(chunk["field"]), "timePointId": chunk.get("time_point_id"), "score": score, "excerpt": text[:80] + ("…" if len(text) > 80 else "")}


async def semantic_search(
    package: str | Path,
    query: str,
    limit: int,
    embedder: Callable[[Sequence[str], str, Mapping[str, Any]], Awaitable[list[list[float]]]] | None = None,
    *,
    blocks: bool = False,
) -> dict[str, Any]:
    """按意思找。缺省（搜索那一层 `/search/semantic`）一个对象的一格只留分数最高的一条。

    `blocks=True`（AI 的两个工具）：章正文一块一条，同一章几块都可以回来，每条另带那一块的原文 `text`
    和段号区间 `paragraph_start` / `paragraph_end`（read_chapter 用的 0 起左闭右开）。
    """
    if embedder is None:
        embedder = embed_texts
    status = index_status(package)
    base: dict[str, Any] = {"query": query, "available": False, "calibrated": False, "stale": bool(status["stale"]), "reason": status.get("reason"), "truncated": False, "hits": []}
    if not status["built"] or status["mismatch"]:
        return base
    try:
        model, profile = _embedding_model(package)
        if not model or not profile:
            base["reason"] = "向量索引用的那个服务商档案已经不在了"
            return base
        result = embedder([query], model, profile)
        vectors = await result if inspect.isawaitable(result) else result
        q = vectors[0]
        conn = sqlite3.connect(_index_path(package)); rows = conn.execute("SELECT kind,object_id,field,time_point_id,text,vector,paragraph_start,paragraph_end FROM chunk").fetchall(); conn.close()
        scored = []
        for row in rows:
            v = array.array("f"); v.frombytes(row[5]); scored.append((row, _cosine(q, list(v))))
        floor = SEMANTIC_FLOOR.get(model)
        if floor is None:
            base.update(available=True, calibrated=False)
        else:
            base.update(available=True, calibrated=True)
        if floor is not None:
            scored = [(row, score) for row, score in scored if score >= floor]
        if not scored:
            base.update(hits=[], reason=_reason(calibrated=floor is not None, stale=bool(status["stale"]), empty=True))
            return base
        best: dict[tuple[str, str, str, int | None], tuple[dict[str, Any], float]] = {}
        work = load_work(package)
        for row, score in scored:
            if floor is not None and score < floor: continue
            hit = _hit(work, dict(zip(("kind","object_id","field","time_point_id","text"), row[:5])), score)
            if hit is None: continue
            block = row[6] if blocks else None
            if blocks and block is not None:
                hit.update(text=str(row[4]), paragraph_start=row[6], paragraph_end=row[7])
            key = (hit["kind"], hit["id"], hit["field"], block)
            if key not in best or score > best[key][1]: best[key] = (hit, score)
        hits = [x[0] for x in sorted(best.values(), key=lambda x: (-x[1], x[0]["kind"], x[0]["id"], x[0]["field"] ))]
        base.update(available=True, truncated=len(hits)>limit, hits=hits[:limit])
        base["reason"] = _reason(calibrated=floor is not None, stale=bool(status["stale"]), empty=False)
        return base
    except (OSError, RuntimeError, ValueError, sqlite3.Error) as exc:  # provider failures are local to semantic search
        base["reason"] = str(exc); return base
