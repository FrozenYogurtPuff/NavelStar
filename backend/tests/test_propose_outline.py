"""Changing an existing chapter's or volume's outline is a proposal of its own.

2026-09-24, 《魔女小姐的速通手册》 round e559e028 ("帮我补充前十章的章纲"): no tool
could change an existing chapter's outline. propose_chapter only takes an
outline when adding a chapter, so the model tried nine calls and ended up
proposing a material card. `propose_outline` records `chapter.outline` /
`volume.outline`; the frontend writes the outline and PATCHes the undo record
(`chapterOutline` / `volumeOutline`), which the backend checks field by field.
"""
from __future__ import annotations

import sqlite3
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient

from backend import agent as agent_module
from backend.app import create_app
from backend.change_set import get_item, list_items, update_status
from backend.storage import load_work

# scope, owner id, work collection, application kind, application id field
CASES = [
    ("chapter", "c1", "chapters", "chapterOutline", "chapterId"),
    ("volume", "v1", "volumes", "volumeOutline", "volumeId"),
]


def _ctx(package: Path, thread: str) -> Any:
    deps = agent_module.AgentDeps(
        work=load_work(package), now_time_id="t3", focus={}, package=str(package),
        thread_id=thread, round_id=thread,
    )
    return cast(Any, SimpleNamespace(deps=deps))


def _propose(package: Path, scope: str, owner_id: str, outline: str, thread: str = "outline") -> dict[str, Any]:
    # Through the registry: without a registered propose_outline this is a KeyError.
    agent_module._agent = None
    tool = agent_module._get_agent()._function_toolset.tools["propose_outline"]
    ctx = _ctx(package, thread)
    result = tool.function(ctx, scope=scope, id=owner_id, outline=outline, rationale="补章纲")
    assert ctx.deps.tool_calls[-1]["name"] == "propose_outline"
    return cast(dict[str, Any], result)


def _row(work: dict[str, Any], collection: str, owner_id: str) -> dict[str, Any]:
    return next(row for row in work[collection] if row["id"] == owner_id)


@pytest.mark.parametrize(("scope", "owner_id", "collection", "application_kind", "id_field"), CASES)
def test_adopting_changes_only_the_outline_and_undo_restores_it(
    seeded: Path, scope: str, owner_id: str, collection: str, application_kind: str, id_field: str,
) -> None:
    client = TestClient(create_app(seeded))
    path = f"/{collection}/{owner_id}/outline"
    assert client.put(path, json={"text": "原来的纲"}).status_code == 200
    before = load_work(seeded)

    item = _propose(seeded, scope, owner_id, "新的纲")["item"]
    assert item["kind"] == f"{scope}.outline"
    assert item["target"] == {f"{scope}_id": owner_id}
    assert item["payload"] == {"outline": "新的纲"}
    assert item["base"] == {"exists": True, f"{scope}_id": owner_id, "outline": "原来的纲"}

    # Adopt the way the frontend does: write the outline, then record how to undo it.
    assert client.put(path, json={"text": "新的纲"}).status_code == 200
    application = {"kind": application_kind, id_field: owner_id, "before": "原来的纲", "after": "新的纲"}
    adopted = client.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": application})
    assert adopted.status_code == 200, adopted.text
    assert adopted.json()["application"] == application

    after = load_work(seeded)
    assert _row(after, collection, owner_id)["outline"] == "新的纲"
    unchanged = {key: value for key, value in _row(before, collection, owner_id).items() if key != "outline"}
    assert {key: value for key, value in _row(after, collection, owner_id).items() if key != "outline"} == unchanged
    assert [row for row in after[collection] if row["id"] != owner_id] == [
        row for row in before[collection] if row["id"] != owner_id
    ]

    # Undo: write `before` back, then revert.
    assert client.put(path, json={"text": adopted.json()["application"]["before"]}).status_code == 200
    reverted = client.post(f"/change-items/{item['id']}/revert")
    assert reverted.status_code == 200, reverted.text
    assert reverted.json()["status"] == "pending"
    assert _row(load_work(seeded), collection, owner_id)["outline"] == "原来的纲"


@pytest.mark.parametrize(("scope", "owner_id", "collection", "application_kind", "id_field"), CASES)
def test_adoption_is_refused_once_the_owner_is_gone(
    seeded: Path, scope: str, owner_id: str, collection: str, application_kind: str, id_field: str,
) -> None:
    item = _propose(seeded, scope, owner_id, "新的纲")["item"]
    client = TestClient(create_app(seeded))
    if scope == "chapter":
        assert client.delete(f"/chapters/{owner_id}").status_code == 200
    else:
        # The product has no route that deletes a volume; the check guards the record anyway.
        conn = sqlite3.connect(seeded / "work.sqlite3")
        with conn:
            conn.execute("PRAGMA foreign_keys=ON")
            conn.execute("DELETE FROM volume WHERE id=?", (owner_id,))
        conn.close()
    assert all(row["id"] != owner_id for row in load_work(seeded)[collection])

    application = {"kind": application_kind, id_field: owner_id, "before": "", "after": "新的纲"}
    refused = client.patch(
        f"/change-items/{item['id']}/status", json={"status": "adopted", "application": application},
    )

    assert refused.status_code == 422
    assert refused.json()["error"] == "outline_target_missing"
    stored = get_item(seeded, item["id"])
    assert stored is not None and stored["status"] == "pending"


def _bad_applications(owner_id: str, application_kind: str, id_field: str) -> list[tuple[str, dict[str, Any]]]:
    good = {"kind": application_kind, id_field: owner_id, "before": "", "after": "新的纲"}
    other_kind = "volumeOutline" if application_kind == "chapterOutline" else "chapterOutline"
    other_field = "volumeId" if id_field == "chapterId" else "chapterId"
    return [
        ("another owner", {**good, id_field: "c2" if id_field == "chapterId" else "v2"}),
        ("after is not the proposal", {**good, "after": "别的纲"}),
        ("before is not text", {**good, "before": None}),
        ("after is not text", {**good, "after": 1}),
        ("extra field", {**good, "title": "x"}),
        ("missing before", {key: value for key, value in good.items() if key != "before"}),
        ("other kind", {"kind": other_kind, other_field: owner_id, "before": "", "after": "新的纲"}),
    ]


@pytest.mark.parametrize(("scope", "owner_id", "collection", "application_kind", "id_field"), CASES)
def test_every_field_of_the_undo_record_is_checked(
    seeded: Path, scope: str, owner_id: str, collection: str, application_kind: str, id_field: str,
) -> None:
    item = _propose(seeded, scope, owner_id, "新的纲")["item"]
    client = TestClient(create_app(seeded))
    for label, application in _bad_applications(owner_id, application_kind, id_field):
        response = client.patch(
            f"/change-items/{item['id']}/status", json={"status": "adopted", "application": application},
        )
        assert response.status_code == 422, label
        stored = get_item(seeded, item["id"])
        assert stored is not None and stored["status"] == "pending", label


@pytest.mark.parametrize(
    ("scope", "owner_id", "fragment"),
    [
        ("章", "c1", "scope 只能是 chapter"),
        ("chapter", "v1", "「v1」是卷不是章"),
        ("volume", "c1", "「c1」是章不是卷"),
        ("chapter", "nope", "找不到这一章"),
        ("volume", "nope", "找不到这一卷"),
    ],
)
def test_scope_and_id_must_name_an_existing_owner(seeded: Path, scope: str, owner_id: str, fragment: str) -> None:
    result = _propose(seeded, scope, owner_id, "新的纲")
    assert result["error"] == "invalid_target"
    assert fragment in result["message"]
    assert list_items(seeded) == []


def test_an_unchanged_outline_is_not_a_proposal(seeded: Path) -> None:
    TestClient(create_app(seeded)).put("/chapters/c1/outline", json={"text": "原来的纲"})
    result = _propose(seeded, "chapter", "c1", "原来的纲")
    assert result["error"] == "invalid_target"
    assert "章纲没有变化" in result["message"]
    assert list_items(seeded) == []


def test_next_round_hears_how_outline_proposals_ended(seeded: Path) -> None:
    chapter_item = _propose(seeded, "chapter", "c1", "新章纲", thread="outcomes")["item"]
    _propose(seeded, "volume", "v1", "新卷纲", thread="outcomes")
    update_status(seeded, chapter_item["id"], "rejected", outcome_note="不要剧透")

    work = load_work(seeded)
    text = agent_module._proposal_outcomes(work, str(seeded), "outcomes")

    chapter_title = _row(work, "chapters", "c1")["title"]
    volume_title = _row(work, "volumes", "v1")["title"]
    assert text is not None
    assert f"chapter.outline｜{chapter_title}｜放弃｜作者理由：不要剧透" in text
    assert f"volume.outline｜{volume_title}｜还在待定" in text


def test_read_chapter_shows_the_outline_it_would_replace(seeded: Path) -> None:
    import asyncio

    TestClient(create_app(seeded)).put("/chapters/c1/outline", json={"text": "原来的纲"})
    read = asyncio.run(agent_module.read_chapter_tool(_ctx(seeded, "read-outline"), "c1"))
    assert read["outline"] == "原来的纲"


def test_system_prompt_sends_existing_outlines_to_propose_outline(seeded: Path) -> None:
    agent_module._agent = None
    prompt = "\n".join(agent_module._get_agent()._system_prompts)
    assert "改已有章节 / 卷的章纲、卷纲用 propose_outline；propose_chapter 的 outline 只在新增章节时用。" in prompt


def test_chapter_outline_on_other_actions_points_at_propose_outline(seeded: Path) -> None:
    result = agent_module.propose_chapter_tool(
        _ctx(seeded, "rename-outline"), action="rename", id="c1", volume_id=None, after_id=None,
        title=None, text=None, outline="新章纲", rationale="r",
    )
    assert "propose_outline" in result["message"]
