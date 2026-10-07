"""Pure merge operations for structural proposal kinds."""
from __future__ import annotations

from collections.abc import Mapping
from typing import Any


def merge(kind: str, target: Mapping[str, Any], payload: Mapping[str, Any], before: Mapping[str, Any]) -> dict[str, Any]:
    result = dict(before)
    if result.get("removed") is True:
        return {"skip": "removed"}
    if kind not in {"time.point.rename", "time.point.move", "time.point.remove", "time.point.add", "card.existence", "plan.node.add", "plan.node.remove", "plan.node.move", "relation.add", "relation.remove"}:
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
    elif kind == "plan.node.add":
        if not isinstance(payload.get("id"), str) or not isinstance(payload.get("title"), str) or not payload.get("title"):
            return {"skip": "unrecognised"}
        if not isinstance(target.get("line_id"), str) or (target.get("parent_id") is not None and not isinstance(target.get("parent_id"), str)):
            return {"skip": "unrecognised"}
        result.update({"id": payload["id"], "line_id": target["line_id"], "parent_id": target.get("parent_id"), "after_id": target.get("after_id"), "title": payload["title"], "body": payload.get("body", "")})
    elif kind == "plan.node.remove":
        if not isinstance(target.get("id"), str):
            return {"skip": "unrecognised"}
        result["removed"] = True
    elif kind == "plan.node.move":
        if "after_id" not in payload or not isinstance(payload.get("after_id"), (str, type(None))):
            return {"skip": "unrecognised"}
        # 作者 10-07 起新记的总带落点三格（哪条线、哪个上级、排在谁后面），三格一起盖上去；只有 `after_id` 的是迁移之前记的同层换先后。
        if "line_id" in payload:
            if not isinstance(payload["line_id"], str) or "parent_id" not in payload or not isinstance(payload["parent_id"], (str, type(None))):
                return {"skip": "unrecognised"}
            result.update({"line_id": payload["line_id"], "parent_id": payload["parent_id"]})
        result["after_id"] = payload.get("after_id")
    elif kind == "relation.add":
        if not all(isinstance(payload.get(key), str) for key in ("id", "type", "description")) or not payload["type"]:
            return {"skip": "unrecognised"}
        if not all(isinstance(target.get(key), str) for key in ("a_id", "b_id")) or target["a_id"] == target["b_id"]:
            return {"skip": "unrecognised"}
        result.update({"id": payload["id"], "a_id": target["a_id"], "b_id": target["b_id"], "type": payload["type"], "directed": bool(payload.get("directed", False)), "description": payload["description"]})
    elif kind == "relation.remove":
        if not isinstance(target.get("id"), str):
            return {"skip": "unrecognised"}
        result["removed"] = True
    return result
