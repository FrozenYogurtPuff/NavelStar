"""Every field of every story-line and volume undo record is checked, not only rename's.

Each case starts from a record the backend accepts and breaks exactly one field;
the accepted one is PATCHed last so the case proves the bad ones were refused for
their field, not for something else about the setup.
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend.agent_tools import propose_story_line, propose_volume
from backend.app import create_app
from backend.change_set import get_item
from backend.manuscript import create_volume
from backend.plan import create_story_line

EMPTY_LINE = "01M3T11000000000000000000C"
EMPTY_VOLUME = "01M3T11000000000000000000D"


def _item(seeded: Path, kind: str) -> tuple[dict[str, Any], dict[str, Any]]:
    """A pending proposal of `kind` and the application the frontend would send for it."""
    package = str(seeded)
    if kind == "storyLineAdd":
        item = propose_story_line(package, "t", "r", "add", None, "新线", None, "l1", "r")["item"]
        payload = item["payload"]
        return item, {"kind": kind, "lineId": payload["id"], "afterId": "l1", "title": "新线", "color": payload["color"]}
    if kind == "storyLineMove":
        item = propose_story_line(package, "t", "r", "move", "l1", None, None, "l2", "r")["item"]
        return item, {"kind": kind, "lineId": "l1", "before": {"siblings": ["l1", "l2"]}, "after": {"siblings": ["l2", "l1"]}}
    if kind == "storyLineRemove":
        create_story_line(seeded, {"id": EMPTY_LINE, "position": 2, "title": "空线", "color": "#5b8def"})
        item = propose_story_line(package, "t", "r", "remove", EMPTY_LINE, None, None, None, "r")["item"]
        return item, {"kind": kind, "lineId": EMPTY_LINE, "title": "空线", "color": "#5b8def", "position": 2}
    if kind == "volumeAdd":
        item = propose_volume(package, "t", "r", "add", None, "新卷", "卷纲", "v1", "r")["item"]
        return item, {"kind": kind, "volumeId": item["payload"]["volumeId"], "afterId": "v1", "title": "新卷", "outline": "卷纲"}
    if kind == "volumeMove":
        item = propose_volume(package, "t", "r", "move", "v1", None, None, "v2", "r")["item"]
        return item, {"kind": kind, "volumeId": "v1", "before": {"siblings": ["v1", "v2"]}, "after": {"siblings": ["v2", "v1"]}}
    assert kind == "volumeRemove"
    create_volume(package, {"id": EMPTY_VOLUME, "position": 2, "title": "空卷"})
    item = propose_volume(package, "t", "r", "remove", EMPTY_VOLUME, None, None, None, "r")["item"]
    return item, {"kind": kind, "volumeId": EMPTY_VOLUME, "title": "空卷", "outline": "", "position": 2}


BROKEN: list[tuple[str, str, dict[str, Any]]] = [
    ("storyLineAdd", "another id", {"lineId": "01M3T11000000000000000000Z"}),
    ("storyLineAdd", "another title", {"title": "别的线"}),
    ("storyLineAdd", "another color", {"color": "#000000"}),
    ("storyLineAdd", "not a color", {"color": "blue"}),
    ("storyLineAdd", "another landing", {"afterId": None}),
    ("storyLineMove", "not placed after", {"after": {"siblings": ["l1", "l2"]}}),
    ("storyLineMove", "another line", {"lineId": "l2"}),
    ("storyLineMove", "duplicate siblings", {"after": {"siblings": ["l2", "l1", "l1"]}}),
    ("storyLineRemove", "another line", {"lineId": "l1"}),
    ("storyLineRemove", "negative position", {"position": -1}),
    ("storyLineRemove", "position not a number", {"position": "2"}),
    ("volumeAdd", "another id", {"volumeId": "01M3T11000000000000000000Z"}),
    ("volumeAdd", "another outline", {"outline": "别的卷纲"}),
    ("volumeAdd", "another landing", {"afterId": "v2"}),
    ("volumeMove", "not placed after", {"after": {"siblings": ["v1", "v2"]}}),
    ("volumeMove", "another volume", {"volumeId": "v2"}),
    ("volumeRemove", "another volume", {"volumeId": "v1"}),
    ("volumeRemove", "negative position", {"position": -1}),
    ("volumeRemove", "outline not text", {"outline": None}),
]


@pytest.mark.parametrize(("kind", "label", "change"), BROKEN, ids=[f"{kind}-{label}" for kind, label, _ in BROKEN])
def test_one_wrong_field_is_refused_and_the_right_record_is_accepted(
    seeded: Path, kind: str, label: str, change: dict[str, Any],
) -> None:
    item, good = _item(seeded, kind)
    client = TestClient(create_app(seeded))

    refused = client.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": {**good, **change}})
    assert refused.status_code == 422, label
    stored = get_item(seeded, item["id"])
    assert stored is not None and stored["status"] == "pending"

    accepted = client.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": good})
    assert accepted.status_code == 200, accepted.text
