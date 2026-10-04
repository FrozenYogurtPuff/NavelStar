"""The model can add, change and remove a plan node's 对应正文 -- where the node sits in the manuscript.

Author 2026-10-05: 问「现在ai工具支持添加、查询、修改、删除故事节点对应的正文映射吗？」, CONTROL 答「能查不能加改删」,
作者回「要加上」. One tool, `propose_text_ref`, three kinds: `plan.node.ref.add` / `.update` / `.remove`.

The landing is checked when the proposal is made (CONTROL's six rules): node, chapters, a beat that belongs to its
chapter, start not after end, time point, and on update / remove a ref that belongs to the node.  A wrong landing is
the model's mistake and comes back as a sentence it can act on; nothing is written to the list.

Adoption is the frontend's: it writes through the existing text-ref routes (the same ones the author's own edits use),
then PATCHes the undo record, which is checked here field by field against the proposal.
"""
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient

from backend import agent as agent_module
from backend import agent_tools
from backend.app import create_app
from backend.change_set import get_item, list_items
from backend.storage import PackageError, load_work

CELLS = ("from_chapter_id", "from_beat_id", "to_chapter_id", "to_beat_id", "time_point_id")


def _ctx(package: Path, thread: str) -> Any:
    deps = agent_module.AgentDeps(
        work=load_work(package), now_time_id=None, focus={}, package=str(package),
        thread_id=thread, round_id=thread,
    )
    return cast(Any, SimpleNamespace(deps=deps))


def _propose(package: Path, thread: str = "refs", **arguments: Any) -> dict[str, Any]:
    """Through the registered tool: unregister it and this is a KeyError, not a green test on a dead path."""
    agent_module._agent = None
    tool = agent_module._get_agent()._function_toolset.tools["propose_text_ref"]
    ctx = _ctx(package, thread)
    filled = {"node_id": None, "ref_id": None, **{cell: None for cell in CELLS}, "rationale": "r", **arguments}
    result = tool.function(ctx, **filled)
    assert ctx.deps.tool_calls[-1]["name"] == "propose_text_ref"
    return cast(dict[str, Any], result)


def _refs(package: Path, node_id: str) -> list[tuple[Any, ...]]:
    """That node's refs in order, as the book has them."""
    node = next(item for item in load_work(package)["nodes"] if item["id"] == node_id)
    return [
        (ref["id"], ref["from"]["chapterId"], ref["from"]["beatId"], ref["to"]["chapterId"], ref["to"]["beatId"], ref["timePointId"])
        for ref in sorted(node["textRefs"], key=lambda ref: ref["position"])
    ]


def _adopt(client: TestClient, item: dict[str, Any], application: dict[str, Any]) -> Any:
    return client.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": application})


def _endpoint(chapter_id: str | None, beat_id: str | None) -> dict[str, Any]:
    return {"chapterId": chapter_id, "beatId": beat_id}


# ---------------------------------------------------------------------------
# 三种动作：提议落库 → 照前端的写法采纳 → text_ref 表真的变了 → 撤回 → 回到采纳之前
# ---------------------------------------------------------------------------


def test_add_lands_adopts_into_the_table_and_undoes(seeded: Path) -> None:
    item = _propose(seeded, action="add", node_id="n6", from_chapter_id="c1", from_beat_id="b2", to_chapter_id="c2", time_point_id="t1")["item"]
    ref_id = item["payload"]["id"]
    assert item["kind"] == "plan.node.ref.add"
    assert item["target"] == {"node_id": "n6"}
    assert item["payload"] == {
        "id": ref_id, "from_chapter_id": "c1", "from_beat_id": "b2", "to_chapter_id": "c2", "to_beat_id": None, "time_point_id": "t1",
    }
    assert item["base"] == {"exists": True, "node_id": "n6", "title": "当众揭穿", "ref_ids": []}

    client = TestClient(create_app(seeded))
    written = client.post("/plan-nodes/n6/text-refs", json={
        "id": ref_id, "position": 0, "from": _endpoint("c1", "b2"), "to": _endpoint("c2", None), "timePointId": "t1",
    })
    assert written.status_code == 200, written.text
    application = {
        "kind": "planNodeRefAdd", "nodeId": "n6", "refId": ref_id,
        "fromChapterId": "c1", "fromBeatId": "b2", "toChapterId": "c2", "toBeatId": None, "timePointId": "t1",
    }
    adopted = _adopt(client, item, application)
    assert adopted.status_code == 200, adopted.text
    assert adopted.json()["status"] == "adopted"
    assert _refs(seeded, "n6") == [(ref_id, "c1", "b2", "c2", None, "t1")]

    assert client.delete(f"/text-refs/{ref_id}").status_code == 200
    assert client.post(f"/change-items/{item['id']}/revert").json()["status"] == "pending"
    assert _refs(seeded, "n6") == []


def test_update_lands_adopts_into_the_table_and_undoes(seeded: Path) -> None:
    before = _refs(seeded, "n8")
    item = _propose(seeded, action="update", node_id="n8", ref_id="ref-n8-1", from_chapter_id="c1", from_beat_id="b1", to_chapter_id="c1", to_beat_id="b2", time_point_id="t2")["item"]
    assert item["kind"] == "plan.node.ref.update"
    assert item["target"] == {"node_id": "n8", "ref_id": "ref-n8-1"}
    assert item["payload"] == {"from_chapter_id": "c1", "from_beat_id": "b1", "to_chapter_id": "c1", "to_beat_id": "b2", "time_point_id": "t2"}
    assert item["base"] == {
        "exists": True, "node_id": "n8", "title": "核心诡计 · 青绫辨伪", "ref_id": "ref-n8-1", "position": 0,
        "from_chapter_id": "c1", "from_beat_id": "b2", "to_chapter_id": "c1", "to_beat_id": "b2", "time_point_id": "t1",
    }

    client = TestClient(create_app(seeded))
    after = {"from": _endpoint("c1", "b1"), "to": _endpoint("c1", "b2"), "timePointId": "t2"}
    assert client.patch("/text-refs/ref-n8-1", json=after).status_code == 200
    application = {
        "kind": "planNodeRefUpdate", "nodeId": "n8", "refId": "ref-n8-1",
        "before": {"fromChapterId": "c1", "fromBeatId": "b2", "toChapterId": "c1", "toBeatId": "b2", "timePointId": "t1"},
        "after": {"fromChapterId": "c1", "fromBeatId": "b1", "toChapterId": "c1", "toBeatId": "b2", "timePointId": "t2"},
    }
    adopted = _adopt(client, item, application)
    assert adopted.status_code == 200, adopted.text
    assert _refs(seeded, "n8")[0] == ("ref-n8-1", "c1", "b1", "c1", "b2", "t2")
    assert _refs(seeded, "n8")[1:] == before[1:]

    assert client.patch("/text-refs/ref-n8-1", json={"from": _endpoint("c1", "b2"), "to": _endpoint("c1", "b2"), "timePointId": "t1"}).status_code == 200
    assert client.post(f"/change-items/{item['id']}/revert").json()["status"] == "pending"
    assert _refs(seeded, "n8") == before


def test_remove_lands_adopts_into_the_table_and_undo_puts_it_back_in_its_place(seeded: Path) -> None:
    before = _refs(seeded, "n8")
    item = _propose(seeded, action="remove", node_id="n8", ref_id="ref-n8-3")["item"]
    assert item["kind"] == "plan.node.ref.remove"
    assert item["target"] == {"node_id": "n8", "ref_id": "ref-n8-3"}
    assert item["payload"] == {}
    assert item["base"] == {
        "exists": True, "node_id": "n8", "title": "核心诡计 · 青绫辨伪", "ref_id": "ref-n8-3", "position": 2,
        "from_chapter_id": "c3", "from_beat_id": None, "to_chapter_id": "c4", "to_beat_id": None, "time_point_id": "t3",
    }

    # 采纳：作者自己删一段走的那条路由，带上墓碑（同删计划节点）。
    client = TestClient(create_app(seeded))
    deleted = client.delete("/text-refs/ref-n8-3?tombstone=1")
    assert deleted.status_code == 200, deleted.text
    tombstone_id = deleted.json()["tombstoneId"]
    application = {"kind": "planNodeRefRemove", "targetId": "ref-n8-3", "tombstoneId": tombstone_id}
    adopted = _adopt(client, item, application)
    assert adopted.status_code == 200, adopted.text
    assert [ref[0] for ref in _refs(seeded, "n8")] == ["ref-n8-1", "ref-n8-2", "ref-n8-4", "ref-n8-5"]

    # 撤回：照墓碑原样、原 id 放回原位（第 3 处），不是排到最后。样例包的 id 不是 ULID，照记录重新 POST 放不回去。
    restored = client.post(f"/change-items/{item['id']}/restore-removed")
    assert restored.status_code == 200, restored.text
    assert restored.json()["restored"]["textRefs"] == [{
        "id": "ref-n8-3", "nodeId": "n8", "position": 2,
        "from": _endpoint("c3", None), "to": _endpoint("c4", None), "timePointId": "t3",
    }]
    assert client.post(f"/change-items/{item['id']}/revert").json()["status"] == "pending"
    assert _refs(seeded, "n8") == before


def test_undoing_a_removal_after_the_other_refs_moved_is_refused_not_forced(seeded: Path) -> None:
    """放回去之前那个节点的另几段被动过（删了一段）：409 `already_modified`，一行都不写。"""
    item = _propose(seeded, action="remove", node_id="n8", ref_id="ref-n8-3")["item"]
    client = TestClient(create_app(seeded))
    tombstone_id = client.delete("/text-refs/ref-n8-3?tombstone=1").json()["tombstoneId"]
    assert _adopt(client, item, {"kind": "planNodeRefRemove", "targetId": "ref-n8-3", "tombstoneId": tombstone_id}).status_code == 200
    assert client.delete("/text-refs/ref-n8-5").status_code == 200
    after = _refs(seeded, "n8")

    refused = client.post(f"/change-items/{item['id']}/restore-removed")
    assert refused.status_code == 409, refused.text
    assert refused.json()["error"] == "already_modified"
    assert _refs(seeded, "n8") == after


def test_the_author_s_own_delete_leaves_no_tombstone(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    answered = client.delete("/text-refs/ref-n8-3")
    assert answered.status_code == 200
    assert "tombstoneId" not in answered.json()


# ---------------------------------------------------------------------------
# 采纳记录：每一格对着提议核，核不上 422
# ---------------------------------------------------------------------------


def _add_item(seeded: Path) -> tuple[dict[str, Any], dict[str, Any]]:
    item = _propose(seeded, action="add", node_id="n6", from_chapter_id="c1", to_chapter_id="c2")["item"]
    application = {
        "kind": "planNodeRefAdd", "nodeId": "n6", "refId": item["payload"]["id"],
        "fromChapterId": "c1", "fromBeatId": None, "toChapterId": "c2", "toBeatId": None, "timePointId": None,
    }
    return item, application


@pytest.mark.parametrize(
    ("field", "value"),
    [("nodeId", "n1"), ("refId", "ref-somewhere-else"), ("toChapterId", "c3"), ("timePointId", "t1"), ("fromBeatId", 3)],
)
def test_an_add_record_that_does_not_match_the_proposal_is_refused(seeded: Path, field: str, value: Any) -> None:
    """「采纳写错节点」那一刀红在 nodeId 这一格：写到别的节点上的那一段，记录对不上提议。"""
    item, application = _add_item(seeded)
    client = TestClient(create_app(seeded))
    refused = _adopt(client, item, {**application, field: value})
    assert refused.status_code == 422, refused.text
    assert (get_item(seeded, item["id"]) or {}).get("status") == "pending"
    assert _adopt(client, item, application).status_code == 200


def test_update_and_remove_records_are_checked_against_the_proposal(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    update = _propose(seeded, action="update", node_id="n8", ref_id="ref-n8-1", from_chapter_id="c1", to_chapter_id="c2")["item"]
    cells = {"fromChapterId": "c1", "fromBeatId": "b2", "toChapterId": "c1", "toBeatId": "b2", "timePointId": "t1"}
    proposed = {"fromChapterId": "c1", "fromBeatId": None, "toChapterId": "c2", "toBeatId": None, "timePointId": None}
    good: dict[str, Any] = {"kind": "planNodeRefUpdate", "nodeId": "n8", "refId": "ref-n8-1", "before": cells, "after": proposed}
    for bad in (
        {**good, "after": {**proposed, "toChapterId": "c3"}},       # 改后的不是提议的
        {**good, "refId": "ref-n8-2"},                              # 改的不是那一段
        {**good, "after": {key: value for key, value in proposed.items() if key != "timePointId"}},  # 少一格
    ):
        assert _adopt(client, update, bad).status_code == 422
    assert _adopt(client, update, good).status_code == 200

    remove = _propose(seeded, thread="remove", action="remove", node_id="n8", ref_id="ref-n8-5")["item"]
    elsewhere = client.delete("/text-refs/ref-n8-4?tombstone=1").json()["tombstoneId"]
    tombstone_id = client.delete("/text-refs/ref-n8-5?tombstone=1").json()["tombstoneId"]
    record: dict[str, Any] = {"kind": "planNodeRefRemove", "targetId": "ref-n8-5", "tombstoneId": tombstone_id}
    for bad in (
        {**record, "targetId": "ref-n8-4", "tombstoneId": elsewhere},  # 删的是别的那一段（墓碑也是那一段的）
        {**record, "tombstoneId": elsewhere},                         # 墓碑记的不是这一段
        {**record, "tombstoneId": ""},
    ):
        assert _adopt(client, remove, bad).status_code == 422
    assert _adopt(client, remove, record).status_code == 200


# ---------------------------------------------------------------------------
# 提之前就核落点：错的是模型给的参数，回人话，清单里一条都不多
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("arguments", "fragment"),
    [
        # 节点不在
        ({"action": "add", "node_id": "n-gone", "from_chapter_id": "c1", "to_chapter_id": "c1"}, "找不到计划节点 n-gone"),
        # 章不在（起点 / 终点各一条，说的是哪一头）
        ({"action": "add", "node_id": "n6", "from_chapter_id": "c-gone", "to_chapter_id": "c1"}, "起点的章 c-gone 不在书里"),
        ({"action": "add", "node_id": "n6", "from_chapter_id": "c1", "to_chapter_id": "c-gone"}, "终点的章 c-gone 不在书里"),
        # 节拍不是那一章的
        ({"action": "add", "node_id": "n6", "from_chapter_id": "c1", "from_beat_id": "b4", "to_chapter_id": "c3"}, "起点的节拍 b4 不是〈入司〉这一章的节拍"),
        # 起点晚于终点：跨章、同一章里的节拍
        ({"action": "add", "node_id": "n6", "from_chapter_id": "c3", "to_chapter_id": "c1"}, "起点〈青绫纸〉在终点〈入司〉后面"),
        ({"action": "add", "node_id": "n6", "from_chapter_id": "c3", "from_beat_id": "b5", "to_chapter_id": "c3", "to_beat_id": "b4"},
         "起点〈青绫纸〉的节拍〈未拆的信〉在终点〈青绫纸〉的节拍〈雨停〉后面"),
        # 卷二的章排在卷一后面：书里的章序是卷序在前
        ({"action": "add", "node_id": "n6", "from_chapter_id": "c7", "to_chapter_id": "c6"}, "起点〈旧档重启〉在终点〈对质〉后面"),
        # 时间点不在 / 是文件夹
        ({"action": "add", "node_id": "n6", "from_chapter_id": "c1", "to_chapter_id": "c1", "time_point_id": "t-gone"}, "找不到时间点 t-gone"),
        ({"action": "add", "node_id": "n6", "from_chapter_id": "c1", "to_chapter_id": "c1", "time_point_id": "sf1"}, "是时间轴上的文件夹"),
        # 改 / 删时 ref_id 不是这个节点的：挂在别的节点上、或者根本没有
        ({"action": "update", "node_id": "n6", "ref_id": "ref-n8-1", "from_chapter_id": "c1", "to_chapter_id": "c1"}, "挂在计划节点「核心诡计 · 青绫辨伪」上，不是「当众揭穿」的"),
        ({"action": "remove", "node_id": "n8", "ref_id": "ref-gone"}, "计划节点「核心诡计 · 青绫辨伪」没有对应正文 ref-gone"),
        # 什么都没改 / 加一段已有的
        ({"action": "update", "node_id": "n8", "ref_id": "ref-n8-1", "from_chapter_id": "c1", "from_beat_id": "b2", "to_chapter_id": "c1", "to_beat_id": "b2", "time_point_id": "t1"}, "什么都没改"),
        ({"action": "add", "node_id": "n8", "from_chapter_id": "c8", "to_chapter_id": "c8"}, "已经有一段一模一样的对应正文"),
        # 缺参数：可区分的那一句（同 test_agent.py 的「缺 id 要连 message 一起断」）
        ({"action": "add", "from_chapter_id": "c1", "to_chapter_id": "c1"}, "对应正文必须提供 node_id"),
        ({"action": "add", "node_id": "n6", "ref_id": "ref-n8-1", "from_chapter_id": "c1", "to_chapter_id": "c1"}, "新增对应正文不接受 ref_id"),
        ({"action": "add", "node_id": "n6", "from_chapter_id": "c1"}, "新增对应正文需要 from_chapter_id 和 to_chapter_id"),
        ({"action": "update", "node_id": "n8", "from_chapter_id": "c1", "to_chapter_id": "c1"}, "修改对应正文必须提供 ref_id"),
        ({"action": "update", "node_id": "n8", "ref_id": "ref-n8-1", "from_chapter_id": "c1"}, "修改对应正文要给整段新的起止"),
        ({"action": "remove", "node_id": "n8"}, "删除对应正文必须提供 ref_id"),
    ],
    ids=lambda value: value if isinstance(value, str) else "",
)
def test_a_wrong_landing_is_answered_in_words_and_nothing_is_listed(seeded: Path, arguments: dict[str, Any], fragment: str) -> None:
    result = _propose(seeded, **arguments)
    assert result.get("error") == "invalid_target", result
    assert fragment in result["message"], result["message"]
    assert list_items(seeded) == []


@pytest.mark.parametrize(
    "arguments",
    [
        # 起点是这一章的某个节拍、终点是整章：整章盖到最后一个节拍，不算「起点在后」。
        {"from_chapter_id": "c3", "from_beat_id": "b5", "to_chapter_id": "c3"},
        # 起点终点同一处。
        {"from_chapter_id": "c2", "from_beat_id": "b3", "to_chapter_id": "c2", "to_beat_id": "b3"},
        # 从卷一的最后一章到卷二。
        {"from_chapter_id": "c6", "to_chapter_id": "c7"},
    ],
)
def test_landings_in_order_are_accepted(seeded: Path, arguments: dict[str, Any]) -> None:
    result = _propose(seeded, action="add", node_id="n6", **arguments)
    assert "item" in result, result


def test_a_locked_or_newer_book_is_not_reported_as_the_model_s_mistake(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """书被锁、版本更新不是模型的错：照原样往上抛，不翻成 invalid_target 回给模型。"""
    def locked(_package: Any) -> Any:
        raise PackageError("package is locked")

    monkeypatch.setattr(agent_tools, "load_work", locked)
    with pytest.raises(PackageError):
        _propose(seeded, action="remove", node_id="n8", ref_id="ref-n8-1")


# ---------------------------------------------------------------------------
# 模型同一轮里读回来：read_plan_node 看到的是提过之后的样子
# ---------------------------------------------------------------------------


def test_read_plan_node_in_the_same_thread_sees_the_pending_refs(seeded: Path) -> None:
    added = _propose(seeded, thread="view", action="add", node_id="n6", from_chapter_id="c5", to_chapter_id="c5")["item"]
    removed = _propose(seeded, thread="view", action="remove", node_id="n8", ref_id="ref-n8-2")["item"]
    work = load_work(seeded)

    n6 = agent_tools.read_plan_node(work, "n6", None, str(seeded), "view")
    assert [ref["id"] for ref in n6["text_refs"]] == [added["payload"]["id"]]
    assert n6["text_refs"][0]["from"]["chapterTitle"] == "火班"
    n8 = agent_tools.read_plan_node(work, "n8", None, str(seeded), "view")
    assert "ref-n8-2" not in [ref["id"] for ref in n8["text_refs"]]
    assert {added["id"], removed["id"]} <= {entry["item_id"] for entry in n8["view"]["applied"]}


# ---------------------------------------------------------------------------
# 归组：同一个节点加两段**不同**的对应正文不是互相替代，起止一样的两段才是
# ---------------------------------------------------------------------------


def test_two_different_refs_on_one_node_are_not_alternatives_but_the_same_span_is(seeded: Path) -> None:
    """采纳一条会把同组的另几条判成「已被替代」：同一个节点要挂两段的时候，那两条得各成一组。"""
    first = _propose(seeded, thread="group", action="add", node_id="n6", from_chapter_id="c1", to_chapter_id="c1")["item"]
    other = _propose(seeded, thread="group", action="add", node_id="n6", from_chapter_id="c2", to_chapter_id="c2")["item"]
    same = _propose(seeded, thread="group", action="add", node_id="n6", from_chapter_id="c1", to_chapter_id="c1", time_point_id="t1")["item"]
    assert other["variantGroup"] != first["variantGroup"]
    assert same["variantGroup"] == first["variantGroup"]
