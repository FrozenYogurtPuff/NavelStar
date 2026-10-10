"""The model can propose story lines: add, rename, reorder, and remove an empty one.

Author 2026-09-24: 「AI 支持故事线的相关操作」. The book has no story line and plan
nodes must hang on one, so without this the model could only tell the author to make
one by hand. Adoption is the frontend's: it writes through the existing /story-lines
routes, then PATCHes the undo record, which is checked here field by field.
"""
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient

from backend import agent as agent_module
from backend.agent_tools import STORY_LINE_COLORS
from backend.app import create_app
from backend.change_set import get_item, list_items
from backend.storage import create_package, load_work, sample_seed


def _ctx(package: Path, thread: str) -> Any:
    deps = agent_module.AgentDeps(
        work=load_work(package), now_time_id=None, focus={}, package=str(package),
        thread_id=thread, round_id=thread,
    )
    return cast(Any, SimpleNamespace(deps=deps))


def _propose(package: Path, thread: str = "lines", **arguments: Any) -> dict[str, Any]:
    agent_module._agent = None
    tool = agent_module._get_agent()._function_toolset.tools["propose_story_line"]
    ctx = _ctx(package, thread)
    filled = {"id": None, "title": None, "color": None, "after_id": None, "rationale": "r", **arguments}
    result = tool.function(ctx, **filled)
    assert ctx.deps.tool_calls[-1]["name"] == "propose_story_line"
    return cast(dict[str, Any], result)


def _lines(package: Path) -> list[dict[str, Any]]:
    return sorted(load_work(package)["lines"], key=lambda line: line["position"])


def _adopt(client: TestClient, item: dict[str, Any], application: dict[str, Any]) -> Any:
    return client.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": application})


@pytest.fixture
def lineless(tmp_path: Path) -> Path:
    package = tmp_path / "无线.navelstar"
    create_package(package, {**sample_seed(), "lines": [], "nodes": []})
    return package


def test_add_in_a_lineless_book_then_undo(lineless: Path) -> None:
    item = _propose(lineless, action="add", title="主线")["item"]
    assert item["kind"] == "story_line.add"
    assert item["target"] == {"after_id": None}
    line_id = item["payload"]["id"]
    # 作用描述、节点模板（C2 B 步）：新记的总带这两格，没给就是空的。
    assert item["payload"] == {"id": line_id, "title": "主线", "color": STORY_LINE_COLORS[0], "description": "", "fields": []}
    assert item["base"] == {"siblings": []}

    client = TestClient(create_app(lineless))
    assert client.post("/story-lines", json={"id": line_id, "position": 0, "title": "主线", "color": STORY_LINE_COLORS[0]}).status_code == 200
    application = {"kind": "storyLineAdd", "lineId": line_id, "afterId": None, "title": "主线", "color": STORY_LINE_COLORS[0]}
    adopted = _adopt(client, item, application)
    assert adopted.status_code == 200, adopted.text
    assert [(line["id"], line["title"]) for line in _lines(lineless)] == [(line_id, "主线")]

    assert client.delete(f"/story-lines/{line_id}").status_code == 200
    assert client.post(f"/change-items/{item['id']}/revert").json()["status"] == "pending"
    assert _lines(lineless) == []


def test_colors_take_turns_and_a_given_color_is_checked(seeded: Path) -> None:
    existing = len(load_work(seeded)["lines"])
    auto = _propose(seeded, action="add", title="新线")["item"]
    assert auto["payload"]["color"] == STORY_LINE_COLORS[existing % len(STORY_LINE_COLORS)]
    given = _propose(seeded, thread="given", action="add", title="另一条", color="#123abc")["item"]
    assert given["payload"]["color"] == "#123abc"
    bad = _propose(seeded, thread="bad", action="add", title="坏色", color="red")
    assert bad["error"] == "invalid_target" and "#RRGGBB" in bad["message"]


def test_rename_and_move_adopt_and_undo(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    before = _lines(seeded)
    first, second = before[0]["id"], before[1]["id"]

    rename = _propose(seeded, action="rename", id=first, title="改过的主线")["item"]
    assert (rename["kind"], rename["target"], rename["payload"]) == ("story_line.rename", {"id": first}, {"title": "改过的主线"})
    assert rename["base"] == {"exists": True, "title": before[0]["title"]}
    assert client.patch(f"/story-lines/{first}", json={"title": "改过的主线"}).status_code == 200
    application = {"kind": "storyLineRename", "lineId": first, "before": {"title": before[0]["title"]}, "after": {"title": "改过的主线"}}
    assert _adopt(client, rename, application).status_code == 200
    assert client.patch(f"/story-lines/{first}", json={"title": before[0]["title"]}).status_code == 200
    assert client.post(f"/change-items/{rename['id']}/revert").status_code == 200

    move = _propose(seeded, thread="move", action="move", id=first, after_id=second)["item"]
    assert (move["kind"], move["target"], move["payload"]) == ("story_line.move", {"id": first}, {"after_id": second})
    assert move["base"] == {"siblings": [first, second]}
    assert client.put("/story-lines/order", json={"lineIds": [second, first]}).status_code == 200
    application = {"kind": "storyLineMove", "lineId": first, "before": {"siblings": [first, second]}, "after": {"siblings": [second, first]}}
    assert _adopt(client, move, application).status_code == 200
    assert [line["id"] for line in _lines(seeded)] == [second, first]
    assert client.put("/story-lines/order", json={"lineIds": [first, second]}).status_code == 200
    assert client.post(f"/change-items/{move['id']}/revert").status_code == 200
    assert [(line["id"], line["title"]) for line in _lines(seeded)] == [(line["id"], line["title"]) for line in before]


def test_remove_only_an_empty_line_and_undo_brings_it_back(seeded: Path) -> None:
    work = load_work(seeded)
    busy = next(line for line in work["lines"] if any(node["lineId"] == line["id"] for node in work["nodes"]))
    count = sum(node["lineId"] == busy["id"] for node in work["nodes"])
    refused = _propose(seeded, action="remove", id=busy["id"])
    assert refused["error"] == "invalid_target"
    assert f"还挂着 {count} 个计划节点" in refused["message"]
    assert list_items(seeded) == []

    client = TestClient(create_app(seeded))
    empty = _propose(seeded, thread="empty", action="add", title="空线")["item"]["payload"]
    assert client.post("/story-lines", json={"id": empty["id"], "position": 0, "title": "空线", "color": empty["color"]}).status_code == 200
    item = _propose(seeded, thread="remove", action="remove", id=empty["id"])["item"]
    assert (item["kind"], item["target"], item["payload"]) == ("story_line.remove", {"id": empty["id"]}, {})
    assert item["base"] == {"exists": True, "title": "空线", "color": empty["color"], "position": 0, "description": "", "fields": []}
    assert client.delete(f"/story-lines/{empty['id']}").status_code == 200
    application = {"kind": "storyLineRemove", "lineId": empty["id"], "title": "空线", "color": empty["color"], "position": 0}
    assert _adopt(client, item, application).status_code == 200
    assert client.post("/story-lines", json={"id": empty["id"], "position": 0, "title": "空线", "color": empty["color"]}).status_code == 200
    assert client.post(f"/change-items/{item['id']}/revert").status_code == 200
    assert _lines(seeded)[0]["id"] == empty["id"]


def test_every_field_of_the_undo_record_is_checked(seeded: Path) -> None:
    first = _lines(seeded)[0]["id"]
    item = _propose(seeded, action="rename", id=first, title="新名")["item"]
    client = TestClient(create_app(seeded))
    good = {"kind": "storyLineRename", "lineId": first, "before": {"title": "旧名"}, "after": {"title": "新名"}}
    for label, application in [
        ("another line", {**good, "lineId": _lines(seeded)[1]["id"]}),
        ("after is not the proposal", {**good, "after": {"title": "别的名"}}),
        ("before not an object", {**good, "before": "旧名"}),
        ("extra field", {**good, "color": "#000000"}),
        ("other kind", {"kind": "storyLineMove", "lineId": first, "before": {"siblings": [first]}, "after": {"siblings": [first]}}),
    ]:
        assert _adopt(client, item, application).status_code == 422, label
        stored = get_item(seeded, item["id"])
        assert stored is not None and stored["status"] == "pending", label


def test_rename_is_refused_once_the_line_is_gone(seeded: Path) -> None:
    line = _lines(seeded)[1]
    item = _propose(seeded, action="rename", id=line["id"], title="新名")["item"]
    client = TestClient(create_app(seeded))
    assert client.delete(f"/story-lines/{line['id']}").status_code == 200
    refused = _adopt(client, item, {"kind": "storyLineRename", "lineId": line["id"], "before": {"title": line["title"]}, "after": {"title": "新名"}})
    assert refused.status_code == 422 and refused.json()["error"] == "story_line_missing"


@pytest.mark.parametrize(
    ("arguments", "fragment"),
    [
        ({"action": "add", "title": "  "}, "故事线标题不能为空"),
        ({"action": "add", "title": "新线", "after_id": "nope"}, "找不到要排在它后面的故事线"),
        ({"action": "rename", "id": "nope", "title": "x"}, "找不到这条故事线"),
        ({"action": "move", "id": "l1", "after_id": "l1"}, "不能排在自己后面"),
    ],
)
def test_bad_arguments_say_what_is_wrong(seeded: Path, arguments: dict[str, Any], fragment: str) -> None:
    result = _propose(seeded, **arguments)
    assert result["error"] == "invalid_target"
    assert fragment in result["message"]
    assert list_items(seeded) == []


def test_next_round_hears_the_line_by_name(seeded: Path) -> None:
    first = _lines(seeded)[0]
    _propose(seeded, thread="names", action="rename", id=first["id"], title="新主线")
    _propose(seeded, thread="names", action="add", title="感情线")
    text = agent_module._proposal_outcomes(load_work(seeded), str(seeded), "names")
    assert text is not None
    assert f"story_line.rename｜{first['title']}｜还在待定" in text
    assert "story_line.add｜感情线｜还在待定" in text
