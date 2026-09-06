"""Pure merge operations for structural proposal kinds."""
from __future__ import annotations

from collections.abc import Mapping
from typing import Any


def merge(kind: str, target: Mapping[str, Any], payload: Mapping[str, Any], before: Mapping[str, Any]) -> dict[str, Any]:
    result = dict(before)
    if result.get("removed") is True:
        return {"skip": "removed"}
    if kind not in {"time.point.rename", "time.point.move", "time.point.remove", "time.point.add", "card.existence"}:
        return {"skip": "unrecognised"}
    if kind == "time.point.rename":
        if not payload or any(k not in {"title", "description"} or not isinstance(v, str) for k, v in payload.items()) or ("title" in payload and payload["title"] == ""):
            return {"skip": "unrecognised"}
        result.update(payload)
    elif kind == "time.point.move":
        if "parent_id" not in payload or "after_id" not in payload or not (payload["parent_id"] is None or isinstance(payload["parent_id"], str)) or not (payload["after_id"] is None or isinstance(payload["after_id"], str)):
            return {"skip": "unrecognised"}
        result.update({"parent_id": payload["parent_id"], "after_id": payload["after_id"]})
    elif kind == "time.point.remove":
        result["removed"] = True
    elif kind == "card.existence":
        if not payload:
            return {"skip": "unrecognised"}
        for key in ("exists_from", "exists_until"):
            if key in payload and (payload[key] is not None and not isinstance(payload[key], str)):
                return {"skip": "unrecognised"}
        result.update(payload)
    elif kind == "time.point.add":
        if not isinstance(payload.get("title"), str) or not payload.get("title") or "after_id" not in target:
            return {"skip": "unrecognised"}
        result.update({"title": payload["title"], "parent_id": target.get("parent_id"), "after_id": target.get("after_id")})
        if "description" in payload:
            if not isinstance(payload["description"], str): return {"skip": "unrecognised"}
            result["description"] = payload["description"]
    return result
