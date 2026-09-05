"""The pure text-transform contract shared with the frontend."""
from __future__ import annotations

from collections.abc import Mapping
from dataclasses import dataclass
from typing import Any


@dataclass(frozen=True)
class TransformSkip:
    reason: str


def _replace_once_non_overlapping(current: str, anchor: str, replacement: str) -> str | TransformSkip:
    if anchor == "":
        return TransformSkip("unrecognised")
    first = current.find(anchor)
    if first < 0:
        return TransformSkip("missing")
    second = current.find(anchor, first + len(anchor))
    if second >= 0:
        return TransformSkip("ambiguous")
    return current[:first] + replacement + current[first + len(anchor):]


def transform(kind: str, target: Mapping[str, Any], payload: Mapping[str, Any], current: str) -> str | TransformSkip:
    """Apply one proposal without guessing a target or throwing an error."""
    if kind == "text.replace":
        anchor = target.get("anchor")
        replacement = payload.get("text")
        if not isinstance(anchor, str) or not isinstance(replacement, str):
            return TransformSkip("unrecognised")
        return _replace_once_non_overlapping(current, anchor, replacement)
    if kind == "text.insert":
        replacement = payload.get("text")
        if not isinstance(replacement, str) or not isinstance(target.get("chapter_id"), str):
            return TransformSkip("unrecognised")
        return current + replacement
    if kind in {"plan.node.body", "card.description"}:
        replacement = payload.get("description")
        if not isinstance(replacement, str):
            return TransformSkip("unrecognised")
        if kind == "card.description" and target.get("kind") not in {"concept", "relation"}:
            return TransformSkip("unrecognised")
        return replacement
    return TransformSkip("unrecognised")
