"""The model can propose volumes: add, rename, reorder, remove an empty one — and move
chapters into a volume with propose_chapter move.

Author 2026-09-24: 「AI 支持卷的相关操作，也能够移动章节到卷」. Volume rename / reorder /
delete had no route at all, so the frontend could neither adopt nor undo them; the three
routes land here with the proposals.
"""
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient

from backend import agent as agent_module
from backend.app import create_app
from backend.change_set import get_item, list_items
from backend.storage import create_package, load_work, sample_seed


def _ctx(package: Path, thread: str) -> Any:
    deps = agent_module.AgentDeps(
        work=load_work(package), now_time_id=None, focus={}, package=str(package),
        thread_id=thread, round_id=thread,
    )
    return cast(Any, SimpleNamespace(deps=deps))


def _registered(name: str) -> Any:
    agent_module._agent = None
    return agent_module._get_agent()._function_toolset.tools[name].function


def _propose(package: Path, thread: str = "volumes", **arguments: Any) -> dict[str, Any]:
    ctx = _ctx(package, thread)
    filled = {"id": None, "title": None, "outline": None, "after_id": None, "rationale": "r", **arguments}
    result = _registered("propose_volume")(ctx, **filled)
    assert ctx.deps.tool_calls[-1]["name"] == "propose_volume"
    return cast(dict[str, Any], result)


def _volumes(package: Path) -> list[dict[str, Any]]:
    return sorted(load_work(package)["volumes"], key=lambda volume: volume["position"])


def _adopt(client: TestClient, item: dict[str, Any], application: dict[str, Any]) -> Any:
    return client.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": application})


@pytest.fixture
def unvolumed(tmp_path: Path) -> Path:
    """《巡夜录》 with every chapter outside any volume."""
    seed = sample_seed()
    chapters = [{**chapter, "volumeId": None, "position": index} for index, chapter in enumerate(seed["chapters"])]
    package = tmp_path / "未分卷.navelstar"
    create_package(package, {**seed, "volumes": [], "chapters": chapters})
    return package


def test_volume_routes_rename_reorder_and_delete_only_an_empty_volume(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    first, second = (volume["id"] for volume in _volumes(seeded))
    assert client.patch(f"/volumes/{first}", json={"title": "卷一 · 新名"}).status_code == 200
    assert _volumes(seeded)[0]["title"] == "卷一 · 新名"
    assert client.patch(f"/volumes/{first}", json={"title": "  "}).status_code == 422
    assert client.put("/volumes/order", json={"volumeIds": [second, first]}).status_code == 200
    assert [volume["id"] for volume in _volumes(seeded)] == [second, first]
    assert client.put("/volumes/order", json={"volumeIds": [second]}).status_code == 422
    full = client.delete(f"/volumes/{first}")
    assert full.status_code == 422 and full.json()["error"] == "constraint_violated"
    assert client.post("/volumes", json={"id": "01M2X3G442MP7KRWJ0AWZA4899", "position": 0, "title": "空卷"}).status_code == 200
    assert client.put("/volumes/01M2X3G442MP7KRWJ0AWZA4899/outline", json={"text": "空卷的卷纲"}).status_code == 200
    assert _volumes(seeded)[0]["outline"] == "空卷的卷纲"
    assert client.delete("/volumes/01M2X3G442MP7KRWJ0AWZA4899").status_code == 200
    assert [volume["id"] for volume in _volumes(seeded)] == [second, first]
    assert client.delete("/volumes/nope").status_code == 404


def test_add_a_volume_then_move_chapters_one_to_three_into_it(unvolumed: Path) -> None:
    client = TestClient(create_app(unvolumed))
    item = _propose(unvolumed, action="add", title="卷一 · 入司", outline="沈砚入巡夜司")["item"]
    volume_id = item["payload"]["volumeId"]
    assert item["kind"] == "volume.add" and item["target"] == {"afterId": None}
    assert item["payload"] == {"volumeId": volume_id, "afterId": None, "title": "卷一 · 入司", "outline": "沈砚入巡夜司"}
    assert client.post("/volumes", json={"id": volume_id, "position": 0, "title": "卷一 · 入司"}).status_code == 200
    assert client.put(f"/volumes/{volume_id}/outline", json={"text": "沈砚入巡夜司"}).status_code == 200
    application = {"kind": "volumeAdd", "volumeId": volume_id, "afterId": None, "title": "卷一 · 入司", "outline": "沈砚入巡夜司"}
    assert _adopt(client, item, application).status_code == 200

    chapter_ids = [chapter["id"] for chapter in sorted(load_work(unvolumed)["chapters"], key=lambda c: c["position"])][:3]
    after: str | None = None
    for chapter_id in chapter_ids:
        ctx = _ctx(unvolumed, f"move-{chapter_id}")
        moved = _registered("propose_chapter")(
            ctx, action="move", id=chapter_id, volume_id=volume_id, after_id=after,
            title=None, text=None, outline=None, rationale="挪进第一卷",
        )["item"]
        work = load_work(unvolumed)
        before_siblings = [c["id"] for c in sorted(work["chapters"], key=lambda c: c["position"]) if c["volumeId"] is None]
        in_volume = [c["id"] for c in sorted(work["chapters"], key=lambda c: c["position"]) if c["volumeId"] == volume_id]
        target = [*in_volume, chapter_id]
        assert client.put(f"/chapters/{chapter_id}/location", json={"volumeId": volume_id, "orderedSiblingIds": target}).status_code == 200
        adopted = _adopt(client, moved, {
            "kind": "chapterMove", "chapterId": chapter_id,
            "before": {"volumeId": None, "siblings": before_siblings},
            "after": {"volumeId": volume_id, "siblings": target},
        })
        assert adopted.status_code == 200, adopted.text
        after = chapter_id

    work = load_work(unvolumed)
    in_volume = sorted((c for c in work["chapters"] if c["volumeId"] == volume_id), key=lambda c: c["position"])
    assert [c["id"] for c in in_volume] == chapter_ids
    assert all(c["volumeId"] is None for c in work["chapters"] if c["id"] not in chapter_ids)


def test_rename_move_and_remove_adopt_and_undo(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    first, second = _volumes(seeded)

    rename = _propose(seeded, action="rename", id=first["id"], title="卷一 · 改名")["item"]
    assert (rename["kind"], rename["target"], rename["payload"]) == ("volume.rename", {"volumeId": first["id"]}, {"volumeId": first["id"], "title": "卷一 · 改名"})
    assert rename["base"] == {"exists": True, "title": first["title"]}
    assert client.patch(f"/volumes/{first['id']}", json={"title": "卷一 · 改名"}).status_code == 200
    assert _adopt(client, rename, {"kind": "volumeRename", "volumeId": first["id"], "before": {"title": first["title"]}, "after": {"title": "卷一 · 改名"}}).status_code == 200
    assert client.patch(f"/volumes/{first['id']}", json={"title": first["title"]}).status_code == 200
    assert client.post(f"/change-items/{rename['id']}/revert").status_code == 200

    move = _propose(seeded, thread="move", action="move", id=first["id"], after_id=second["id"])["item"]
    assert (move["kind"], move["payload"], move["base"]) == ("volume.move", {"volumeId": first["id"], "afterId": second["id"]}, {"siblings": [first["id"], second["id"]]})
    assert client.put("/volumes/order", json={"volumeIds": [second["id"], first["id"]]}).status_code == 200
    application = {"kind": "volumeMove", "volumeId": first["id"], "before": {"siblings": [first["id"], second["id"]]}, "after": {"siblings": [second["id"], first["id"]]}}
    assert _adopt(client, move, application).status_code == 200
    assert client.put("/volumes/order", json={"volumeIds": [first["id"], second["id"]]}).status_code == 200
    assert client.post(f"/change-items/{move['id']}/revert").status_code == 200

    empty_id = _propose(seeded, thread="empty", action="add", title="空卷", outline="空卷纲")["item"]["payload"]["volumeId"]
    assert client.post("/volumes", json={"id": empty_id, "position": 2, "title": "空卷"}).status_code == 200
    assert client.put(f"/volumes/{empty_id}/outline", json={"text": "空卷纲"}).status_code == 200
    remove = _propose(seeded, thread="remove", action="remove", id=empty_id)["item"]
    assert (remove["kind"], remove["payload"]) == ("volume.remove", {"volumeId": empty_id})
    assert remove["base"] == {"exists": True, "title": "空卷", "outline": "空卷纲", "position": 2}
    assert client.delete(f"/volumes/{empty_id}").status_code == 200
    application = {"kind": "volumeRemove", "volumeId": empty_id, "title": "空卷", "outline": "空卷纲", "position": 2}
    assert _adopt(client, remove, application).status_code == 200
    assert client.post("/volumes", json={"id": empty_id, "position": 2, "title": "空卷"}).status_code == 200
    assert client.put(f"/volumes/{empty_id}/outline", json={"text": "空卷纲"}).status_code == 200
    assert client.post(f"/change-items/{remove['id']}/revert").status_code == 200
    assert [(v["id"], v["title"]) for v in _volumes(seeded)] == [(first["id"], first["title"]), (second["id"], second["title"]), (empty_id, "空卷")]


def test_remove_only_an_empty_volume(seeded: Path) -> None:
    work = load_work(seeded)
    first = _volumes(seeded)[0]
    count = sum(chapter["volumeId"] == first["id"] for chapter in work["chapters"])
    refused = _propose(seeded, action="remove", id=first["id"])
    assert refused["error"] == "invalid_target"
    assert f"这一卷里还有 {count} 章" in refused["message"] and "propose_chapter" in refused["message"]
    assert list_items(seeded) == []


def test_every_field_of_the_undo_record_is_checked_and_a_gone_volume_is_refused(seeded: Path) -> None:
    first, second = _volumes(seeded)
    item = _propose(seeded, action="rename", id=first["id"], title="新名")["item"]
    client = TestClient(create_app(seeded))
    good = {"kind": "volumeRename", "volumeId": first["id"], "before": {"title": first["title"]}, "after": {"title": "新名"}}
    for label, application in [
        ("another volume", {**good, "volumeId": second["id"]}),
        ("after is not the proposal", {**good, "after": {"title": "别的名"}}),
        ("extra field", {**good, "outline": ""}),
        ("other kind", {"kind": "volumeMove", "volumeId": first["id"], "before": {"siblings": [first["id"]]}, "after": {"siblings": [first["id"]]}}),
    ]:
        assert _adopt(client, item, application).status_code == 422, label
        stored = get_item(seeded, item["id"])
        assert stored is not None and stored["status"] == "pending", label

    empty_id = _propose(seeded, thread="gone", action="add", title="将删的卷")["item"]["payload"]["volumeId"]
    assert client.post("/volumes", json={"id": empty_id, "position": 2, "title": "将删的卷"}).status_code == 200
    rename_gone = _propose(seeded, thread="gone2", action="rename", id=empty_id, title="改不成")["item"]
    assert client.delete(f"/volumes/{empty_id}").status_code == 200
    refused = _adopt(client, rename_gone, {"kind": "volumeRename", "volumeId": empty_id, "before": {"title": "将删的卷"}, "after": {"title": "改不成"}})
    assert refused.status_code == 422 and refused.json()["error"] == "volume_missing"


def test_list_chapters_lists_every_volume_even_an_empty_one(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    assert client.post("/volumes", json={"id": "01M2X3G442MP7KRWJ0AWZA4899", "position": 2, "title": "空卷"}).status_code == 200
    assert client.put("/volumes/01M2X3G442MP7KRWJ0AWZA4899/outline", json={"text": "空卷纲"}).status_code == 200
    ctx = _ctx(seeded, "catalog")
    result = agent_module.list_chapters_tool(ctx)
    work = load_work(seeded)
    expected = [
        {"id": volume["id"], "title": volume["title"], "chapter_count": sum(c["volumeId"] == volume["id"] for c in work["chapters"]), "outline": volume["outline"]}
        for volume in sorted(work["volumes"], key=lambda volume: volume["position"])
    ]
    assert result["volumes"] == expected
    assert expected[-1] == {"id": "01M2X3G442MP7KRWJ0AWZA4899", "title": "空卷", "chapter_count": 0, "outline": "空卷纲"}


@pytest.mark.parametrize(
    ("arguments", "fragment"),
    [
        ({"action": "add", "title": " "}, "卷名不能为空"),
        ({"action": "add", "title": "新卷", "after_id": "nope"}, "找不到要排在它后面的卷"),
        ({"action": "rename", "id": "nope", "title": "x"}, "找不到这一卷"),
        ({"action": "move", "id": "v1", "after_id": "v1"}, "不能排在自己后面"),
    ],
)
def test_bad_arguments_say_what_is_wrong(seeded: Path, arguments: dict[str, Any], fragment: str) -> None:
    result = _propose(seeded, **arguments)
    assert result["error"] == "invalid_target"
    assert fragment in result["message"]
    assert list_items(seeded) == []
