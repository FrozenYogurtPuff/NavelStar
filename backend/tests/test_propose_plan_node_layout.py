"""AI 提议调整故事线大纲：缩进、提级、挪到别的上级或别的线、改标题、改时间（作者 10-07：「AI 可以提议调整故事线大纲，包括你说的所有」）。

`propose_plan_node` 九个 action（CONTROL 定的交互）：add / edit_body / move / remove 照旧，新加 indent / outdent / relocate / set_title /
set_time。四种挪动都记成 `plan.node.move`，落点在记提议那一刻就算成具体的 `{line_id, parent_id, after_id}`；改标题、改时间记成
`plan.node.fields`（第 45 类，一条只改一格）。**提之前就核**：每一种错一句人话，清单里一条都不记。

AI 那一侧走产品入口 `agent.dispatch`（脚本模型发工具调用）；采纳照前端的写法走真路由——先 `POST /plan-nodes/{id}/move` /
`PATCH /plan-nodes/{id}`，再 PATCH 采纳记录，记录逐格对着提议核。断言读的是库（`plan_node` 那几行）和清单，不是回包。

样例书《巡夜录》的两条线：
- l1「主线」：n1 沈砚入巡夜司（底下 n2 名册第三十七行，n2 底下 n7 墨点是谁点的）、n3 青绫私信（底下 n4 南市放火）、n6 当众揭穿；
- l2「北衙旧案」：n5 北衙抄档旧事、n8 核心诡计 · 青绫辨伪。
时间点：t0 三年前、t1 入司夜、t2 名册被点、t3 青绫抵司、t4 南市火后、t5 结案前夜；sf1..sf4 是文件夹。n6 挂在 t5，n7 没挂。
"""
from __future__ import annotations

import json
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic_ai.models.function import DeltaToolCall, FunctionModel

from backend import agent as agent_module
from backend.agent_tools import _merged_work, read_plan_node
from backend.app import create_app
from backend.change_set import append_item, get_item, list_items
from backend.storage import connect, load_work
from backend.tests.conftest import run_agui_dispatch

NEW_NODE = "01M3TEST0000000000000000XA"


# ---------------------------------------------------------------------------
# 走产品入口：脚本模型一回合把工具调用发完，第二回合收住；工具回包记下来
# ---------------------------------------------------------------------------


def _scripted(calls: list[dict[str, Any]], returns: list[Any]) -> FunctionModel:
    turn = 0

    async def stream(messages: Any, _info: Any) -> AsyncIterator[Any]:
        nonlocal turn
        turn += 1
        if turn == 1:
            yield {index: DeltaToolCall(name="propose_plan_node", json_args=json.dumps(args, ensure_ascii=False), tool_call_id=f"call-{index}")
                   for index, args in enumerate(calls)}
            return
        for message in messages:
            for part in getattr(message, "parts", []):
                if getattr(part, "part_kind", None) == "tool-return":
                    returns.append(part.content)
        yield "记好了"

    return FunctionModel(stream_function=stream)


def _dispatch(seeded: Path, monkeypatch: pytest.MonkeyPatch, thread: str, *calls: dict[str, Any]) -> list[Any]:
    returns: list[Any] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _scripted(list(calls), returns))
    status, stream = run_agui_dispatch(seeded, thread, f"{thread}-run", "调整大纲")
    assert status == 200 and "RUN_ERROR" not in stream
    assert len(returns) == len(calls)
    return returns


def _plan(action: str, **values: Any) -> dict[str, Any]:
    """模型那一次调用：参数全给（它总把可空的格子填满），只有要用的那几格有值。"""
    return {"action": action, "id": None, "line_id": None, "parent_id": None, "after_id": None,
            "title": None, "body": None, "rationale": "大纲", **values}


def _one(seeded: Path, monkeypatch: pytest.MonkeyPatch, thread: str, call: dict[str, Any]) -> dict[str, Any]:
    """一次调用、一条提议：回包里那一条就是清单里唯一的那一条。"""
    (result,) = _dispatch(seeded, monkeypatch, thread, call)
    assert "error" not in result, result
    items = list_items(seeded)
    assert [item["id"] for item in items] == [result["item"]["id"]]
    return items[0]


def _group(package: Path, line_id: str, parent_id: str | None) -> list[str]:
    with connect(package) as conn:
        return [str(row[0]) for row in conn.execute(
            "SELECT id FROM plan_node WHERE line_id=? AND parent_id IS ? ORDER BY position, id", (line_id, parent_id),
        )]


def _row(package: Path, node_id: str) -> dict[str, Any]:
    with connect(package) as conn:
        row = conn.execute("SELECT * FROM plan_node WHERE id=?", (node_id,)).fetchone()
    assert row is not None
    return dict(row)


def _adopt(client: TestClient, item: dict[str, Any], application: dict[str, Any]) -> Any:
    return client.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": application})


def _place(line_id: str, parent_id: str | None, after_id: str | None) -> dict[str, Any]:
    return {"lineId": line_id, "parentId": parent_id, "afterId": after_id}


# ---------------------------------------------------------------------------
# 九个 action 各自的成功：记下的 target / payload / base 逐字
# ---------------------------------------------------------------------------


def test_move_keeps_the_layer_and_records_the_whole_landing(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    item = _one(seeded, monkeypatch, "move", _plan("move", id="n6", after_id="n1"))
    assert item["kind"] == "plan.node.move"
    assert item["target"] == {"id": "n6"}
    assert item["payload"] == {"line_id": "l1", "parent_id": None, "after_id": "n1"}
    assert item["base"] == {"exists": True, "line_id": "l1", "parent_id": None, "after_id": "n3"}


def test_indent_lands_after_the_previous_sibling_s_last_child(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """缩进 = Workflowy 的 Tab：n3 前一个兄弟是 n1，n1 底下现在是 n2、夜审——n3 排到夜审后面（最后），不是 n2 前面、也不是 n2 后面。"""
    client = TestClient(create_app(seeded))
    created = client.post("/plan-nodes", json={"id": NEW_NODE, "lineId": "l1", "parentId": "n1", "position": 1, "title": "夜审"})
    assert created.status_code == 200, created.text
    item = _one(seeded, monkeypatch, "indent", _plan("indent", id="n3"))
    assert item["target"] == {"id": "n3"}
    assert item["payload"] == {"line_id": "l1", "parent_id": "n1", "after_id": NEW_NODE}
    assert item["base"] == {"exists": True, "line_id": "l1", "parent_id": None, "after_id": "n1"}


def test_indent_under_a_sibling_with_no_children_lands_first(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    item = _one(seeded, monkeypatch, "indent-leaf", _plan("indent", id="n8"))
    assert item["payload"] == {"line_id": "l2", "parent_id": "n5", "after_id": None}


@pytest.mark.parametrize(("node", "landing", "base"), [
    # 提级 = Shift+Tab：变成上级的下一个兄弟，排在上级紧后面。n2 的上级 n1 在最上层；n7 的上级 n2 在 n1 底下。
    ("n2", {"line_id": "l1", "parent_id": None, "after_id": "n1"}, {"exists": True, "line_id": "l1", "parent_id": "n1", "after_id": None}),
    ("n7", {"line_id": "l1", "parent_id": "n1", "after_id": "n2"}, {"exists": True, "line_id": "l1", "parent_id": "n2", "after_id": None}),
    ("n4", {"line_id": "l1", "parent_id": None, "after_id": "n3"}, {"exists": True, "line_id": "l1", "parent_id": "n3", "after_id": None}),
], ids=["to-the-top", "to-the-grandparent", "right-after-a-middle-parent"])
def test_outdent_lands_right_after_the_parent(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, node: str, landing: dict[str, Any], base: dict[str, Any],
) -> None:
    item = _one(seeded, monkeypatch, f"outdent-{node}", _plan("outdent", id=node))
    assert (item["target"], item["payload"], item["base"]) == ({"id": node}, landing, base)


def test_relocate_records_the_given_landing(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    item = _one(seeded, monkeypatch, "relocate", _plan("relocate", id="n3", line_id="l2", parent_id="n5", after_id=None))
    assert item["target"] == {"id": "n3"}
    assert item["payload"] == {"line_id": "l2", "parent_id": "n5", "after_id": None}
    assert item["base"] == {"exists": True, "line_id": "l1", "parent_id": None, "after_id": "n1"}


def test_the_reply_says_where_the_computed_landing_is(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """indent / outdent 的落点是后端算的：回话里用名字说清挪到哪、连同几个子节点，模型照这一句向作者说。"""
    (indented, relocated) = _dispatch(
        seeded, monkeypatch, "reply", _plan("indent", id="n3"), _plan("relocate", id="n1", line_id="l2", after_id="n8"),
    )
    assert indented["message"] == "已记入清单第 1 条：「青绫私信」（连同 1 个子节点）将挪到故事线「主线」上「沈砚入巡夜司」底下，排在「名册第三十七行」后面"
    assert relocated["message"] == "已记入清单第 2 条：「沈砚入巡夜司」（连同 2 个子节点）将挪到故事线「北衙旧案」最上层，排在「核心诡计 · 青绫辨伪」后面"


def test_set_title_trims_and_records_only_the_title(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    item = _one(seeded, monkeypatch, "title", _plan("set_title", id="n6", title="  当众揭穿真凶 "))
    assert item["kind"] == "plan.node.fields"
    assert item["target"] == {"id": "n6"}
    assert item["payload"] == {"title": "当众揭穿真凶"}
    assert item["base"] == {"exists": True, "title": "当众揭穿", "timePointId": "t5", "values": {}}


@pytest.mark.parametrize(("node", "time_point", "payload"), [
    ("n6", "t2", {"timePointId": "t2"}),
    ("n7", "t1", {"timePointId": "t1"}),
    ("n6", None, {"timePointId": None}),
], ids=["change", "set-where-there-was-none", "clear"])
def test_set_time_records_only_the_time(seeded: Path, monkeypatch: pytest.MonkeyPatch, node: str, time_point: str | None, payload: dict[str, Any]) -> None:
    item = _one(seeded, monkeypatch, f"time-{node}-{time_point}", {**_plan("set_time", id=node), "time_point_id": time_point})
    assert item["kind"] == "plan.node.fields"
    assert (item["target"], item["payload"]) == ({"id": node}, payload)
    assert item["base"]["timePointId"] == {"n6": "t5", "n7": None}[node]


def test_set_time_without_the_param_is_a_clear(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """`time_point_id` 是可选的一格：不填就是 null（清掉）。"""
    item = _one(seeded, monkeypatch, "time-omitted", _plan("set_time", id="n6"))
    assert item["payload"] == {"timePointId": None}


def test_add_edit_body_and_remove_are_unchanged(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    added, edited, removed = _dispatch(
        seeded, monkeypatch, "old-three",
        _plan("add", line_id="l1", parent_id="n1", after_id="n2", title="夜审", body="沈砚第一次审人。"),
        _plan("edit_body", id="n7", body="墨点是程录事点的。"),
        _plan("remove", id="n8"),
    )
    assert (added["item"]["kind"], added["item"]["target"]) == ("plan.node.add", {"line_id": "l1", "parent_id": "n1", "after_id": "n2"})
    assert (edited["item"]["kind"], edited["item"]["payload"]) == ("plan.node.body", {"description": "墨点是程录事点的。"})
    assert (removed["item"]["kind"], removed["item"]["target"]) == ("plan.node.remove", {"id": "n8"})


def test_title_and_time_on_one_node_are_two_items_not_alternatives(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """同一个节点改标题、改时间是两条，不互相替代；两条改标题才是候选。"""
    title, time_point, other_title = _dispatch(
        seeded, monkeypatch, "fields",
        _plan("set_title", id="n6", title="当众揭穿真凶"),
        {**_plan("set_time", id="n6"), "time_point_id": "t4"},
        _plan("set_title", id="n6", title="堂上揭穿"),
    )
    assert title["item"]["variantGroup"] != time_point["item"]["variantGroup"]
    assert title["item"]["variantGroup"] == other_title["item"]["variantGroup"]

    client = TestClient(create_app(seeded))
    assert client.patch("/plan-nodes/n6", json={"title": "当众揭穿真凶"}).status_code == 200
    adopted = _adopt(client, title["item"], {
        "kind": "planNodeFields", "planNodeId": "n6", "before": {"title": "当众揭穿"}, "after": {"title": "当众揭穿真凶"},
    })
    assert adopted.status_code == 200, adopted.text
    statuses = {one["id"]: one["status"] for one in list_items(seeded)}
    assert statuses[title["item"]["id"]] == "adopted"
    assert statuses[time_point["item"]["id"]] == "pending"
    assert statuses[other_title["item"]["id"]] == "superseded"


# ---------------------------------------------------------------------------
# 提之前就核：每一种错一句人话，清单一条不记
# ---------------------------------------------------------------------------


REFUSALS: list[tuple[str, dict[str, Any], str]] = [
    ("unknown-node", _plan("move", id="n404", after_id=None), "找不到计划节点 n404：id 要填计划节点的 id，先用 read_plan_node 查。"),
    ("unknown-node-title", _plan("set_title", id="n404", title="新"), "找不到计划节点 n404"),
    ("unknown-line", _plan("relocate", id="n3", line_id="c1"), "找不到故事线 c1：line_id 要填故事线 id，不是章 id，先用 list_story_lines 查。"),
    ("parent-on-another-line", _plan("relocate", id="n3", line_id="l2", parent_id="n1"),
     "「沈砚入巡夜司」在故事线「主线」上，不在「北衙旧案」上：parent_id 要是 line_id 那条线上的节点；挂在那条线的最上层就不填。"),
    ("unknown-parent", _plan("relocate", id="n3", line_id="l1", parent_id="n404"), "找不到计划节点 n404：parent_id"),
    ("after-not-in-that-layer", _plan("relocate", id="n3", line_id="l2", after_id="n1"),
     "「沈砚入巡夜司」不在故事线「北衙旧案」最上层：after_id 要是新位置那一层里的节点（排在它后面）；排第一个就不填。"),
    ("after-under-another-parent", _plan("relocate", id="n6", line_id="l1", parent_id="n1", after_id="n4"),
     "「南市放火」不在故事线「主线」上「沈砚入巡夜司」底下"),
    ("unknown-after", _plan("relocate", id="n3", line_id="l1", after_id="n404"), "找不到计划节点 n404：after_id"),
    ("into-its-own-subtree", _plan("relocate", id="n3", line_id="l1", parent_id="n4"),
     "不能把「青绫私信」挪到它下面的「南市放火」底下：挪的是整棵子树，上级不能是它自己或它下面的节点。"),
    ("into-a-deeper-descendant", _plan("relocate", id="n1", line_id="l1", parent_id="n7"), "不能把「沈砚入巡夜司」挪到它下面的「墨点是谁点的」底下"),
    ("under-itself", _plan("relocate", id="n3", line_id="l1", parent_id="n3"), "不能把「青绫私信」挪到它自己底下"),
    ("after-itself", _plan("relocate", id="n3", line_id="l1", after_id="n3"), "「青绫私信」不能排在它自己后面"),
    ("relocate-to-where-it-is", _plan("relocate", id="n6", line_id="l1", after_id="n3"), "「当众揭穿」挪完和现在的位置一模一样，没有要改的。"),
    ("move-to-where-it-is", _plan("move", id="n6", after_id="n3"), "「当众揭穿」挪完和现在的位置一模一样，没有要改的。"),
    ("move-after-a-non-sibling", _plan("move", id="n6", after_id="n2"), "「名册第三十七行」不在故事线「主线」最上层"),
    ("move-takes-no-parent", _plan("move", id="n6", parent_id="n1", after_id=None), "move 只在同一层里换先后，不收 line_id、parent_id"),
    ("relocate-needs-a-line", _plan("relocate", id="n3", parent_id="n5"), "挪动计划节点必须提供 id 和 line_id"),
    ("indent-the-first", _plan("indent", id="n1"),
     "「沈砚入巡夜司」已经是故事线「主线」最上层的第一个，前面没有兄弟，缩进不了：缩进是变成前一个兄弟的最后一个子节点。要挂到别的节点底下用 relocate。"),
    ("indent-the-first-child", _plan("indent", id="n2"), "「名册第三十七行」已经是故事线「主线」上「沈砚入巡夜司」底下的第一个"),
    ("outdent-the-top", _plan("outdent", id="n5"), "「北衙抄档旧事」已经在故事线「北衙旧案」的最上层，提级不了。要挪到别的线用 relocate。"),
    ("empty-title", _plan("set_title", id="n6", title="  \n "), "标题不能是空的：title 写改完之后的整个标题。"),
    ("same-title", _plan("set_title", id="n6", title=" 当众揭穿 "), "计划节点「当众揭穿」的标题已经是这个了，没有要改的。"),
    ("unknown-time-point", {**_plan("set_time", id="n6"), "time_point_id": "t404"},
     "找不到时间点 t404：time_point_id 要填时间轴上的时间点 id，先用 read_timeline 查；要清掉就不填。"),
    ("a-folder-is-not-a-time-point", {**_plan("set_time", id="n6"), "time_point_id": "sf3"},
     "「青绫案发」是时间轴上的文件夹，不是时间点：要挂在文件夹里的某一个时间点上。"),
    ("same-time-point", {**_plan("set_time", id="n6"), "time_point_id": "t5"}, "计划节点「当众揭穿」现在就挂在「结案前夜」上，没有要改的。"),
    ("nothing-to-clear", {**_plan("set_time", id="n7"), "time_point_id": None}, "计划节点「墨点是谁点的」现在就没有挂时间点，没有要清的。"),
]


@pytest.mark.parametrize(("call", "message"), [(call, message) for _, call, message in REFUSALS], ids=[name for name, _, _ in REFUSALS])
def test_a_proposal_that_cannot_land_is_refused_with_a_sentence_and_nothing_recorded(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, call: dict[str, Any], message: str,
) -> None:
    before = load_work(seeded)["nodes"]
    (result,) = _dispatch(seeded, monkeypatch, "refused", call)
    assert result["error"] == "invalid_target"
    assert result["message"].startswith(message), result["message"]
    assert list_items(seeded) == []
    assert load_work(seeded)["nodes"] == before


@pytest.mark.parametrize("call", [
    _plan("move", id="NEW", after_id="n1"),
    _plan("indent", id="NEW"),
    _plan("set_title", id="NEW", title="改名"),
    _plan("relocate", id="n6", line_id="l1", parent_id="NEW"),
    _plan("relocate", id="n6", line_id="l1", after_id="NEW"),
], ids=["move-it", "indent-it", "retitle-it", "under-it", "after-it"])
def test_a_node_proposed_this_round_cannot_be_moved_or_used_until_adopted(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, call: dict[str, Any],
) -> None:
    # 新节点的 id 是提议那一刻铸的：先提一条新增，再拿清单里那个 id 去挪 / 当上级 / 当前一个兄弟。
    added = _dispatch(seeded, monkeypatch, "pending", _plan("add", line_id="l1", title="夜审", body="沈砚第一次审人。"))[0]["item"]
    new_id = added["payload"]["id"]
    (result,) = _dispatch(seeded, monkeypatch, "pending-next", {key: (new_id if value == "NEW" else value) for key, value in call.items()})
    assert result["error"] == "invalid_target"
    assert result["message"].startswith("这个计划节点是清单第 1 条「新增计划节点：夜审」，作者还没采纳，书里还没有它：要等作者采纳之后才能挪它"), result["message"]
    assert [item["id"] for item in list_items(seeded)] == [added["id"]]


def test_an_unknown_action_lists_all_nine(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    (result,) = _dispatch(seeded, monkeypatch, "bad-action", _plan("reparent", id="n3"))
    for action in ("add", "edit_body", "move", "indent", "outdent", "relocate", "set_title", "set_time", "remove"):
        assert f"{action}（" in result["message"]
    assert list_items(seeded) == []


# ---------------------------------------------------------------------------
# 照前端的写法采纳：先挪 / 先改，再记采纳记录；撤回 = 挪回 / 写回，再 revert
# ---------------------------------------------------------------------------


def test_relocating_across_lines_carries_the_subtree_and_undoes(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    item = _one(seeded, monkeypatch, "cross-line", _plan("relocate", id="n3", line_id="l2", after_id="n5"))
    client = TestClient(create_app(seeded))
    moved = client.post("/plan-nodes/n3/move", json=_place("l2", None, "n5"))
    assert moved.status_code == 200, moved.text
    application = {"kind": "planNodeMove", "planNodeId": "n3", "before": _place("l1", None, "n1"), "after": _place("l2", None, "n5")}
    adopted = _adopt(client, item, application)
    assert adopted.status_code == 200, adopted.text
    assert adopted.json()["status"] == "adopted"
    assert get_item(seeded, item["id"])["application"] == application  # type: ignore[index]
    # 子节点跟着换了线，还挂在 n3 底下；两边的兄弟次序连续。
    assert (_row(seeded, "n4")["line_id"], _row(seeded, "n4")["parent_id"]) == ("l2", "n3")
    assert _group(seeded, "l2", None) == ["n5", "n3", "n8"]
    assert _group(seeded, "l1", None) == ["n1", "n6"]

    assert client.post("/plan-nodes/n3/move", json=_place("l1", None, "n1")).status_code == 200
    assert client.post(f"/change-items/{item['id']}/revert").json()["status"] == "pending"
    assert _group(seeded, "l1", None) == ["n1", "n3", "n6"]
    assert (_row(seeded, "n4")["line_id"], _row(seeded, "n4")["parent_id"]) == ("l1", "n3")


def test_adopting_an_indent_lands_in_the_book_where_the_proposal_said(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    item = _one(seeded, monkeypatch, "indent-adopt", _plan("indent", id="n6"))
    landing = item["payload"]
    assert landing == {"line_id": "l1", "parent_id": "n3", "after_id": "n4"}
    client = TestClient(create_app(seeded))
    assert client.post("/plan-nodes/n6/move", json=_place(landing["line_id"], landing["parent_id"], landing["after_id"])).status_code == 200
    adopted = _adopt(client, item, {"kind": "planNodeMove", "planNodeId": "n6", "before": _place("l1", None, "n3"), "after": _place("l1", "n3", "n4")})
    assert adopted.status_code == 200, adopted.text
    assert _group(seeded, "l1", "n3") == ["n4", "n6"]


@pytest.mark.parametrize(("call", "write", "before", "after"), [
    (_plan("set_title", id="n6", title="当众揭穿真凶"), {"title": "当众揭穿真凶"}, {"title": "当众揭穿"}, {"title": "当众揭穿真凶"}),
    ({**_plan("set_time", id="n6"), "time_point_id": "t2"}, {"timePointId": "t2"}, {"timePointId": "t5"}, {"timePointId": "t2"}),
    ({**_plan("set_time", id="n6"), "time_point_id": None}, {"timePointId": None}, {"timePointId": "t5"}, {"timePointId": None}),
], ids=["title", "time", "clear-time"])
def test_fields_adopt_through_the_node_patch_and_undo(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, call: dict[str, Any], write: dict[str, Any], before: dict[str, Any], after: dict[str, Any],
) -> None:
    item = _one(seeded, monkeypatch, "fields-adopt", call)
    client = TestClient(create_app(seeded))
    original = _row(seeded, "n6")
    assert client.patch("/plan-nodes/n6", json=write).status_code == 200
    adopted = _adopt(client, item, {"kind": "planNodeFields", "planNodeId": "n6", "before": before, "after": after})
    assert adopted.status_code == 200, adopted.text
    column = {"title": "title", "timePointId": "time_point_id"}
    assert all(_row(seeded, "n6")[column[key]] == value for key, value in after.items())

    assert client.patch("/plan-nodes/n6", json=before).status_code == 200
    assert client.post(f"/change-items/{item['id']}/revert").json()["status"] == "pending"
    assert _row(seeded, "n6") == original


# ---------------------------------------------------------------------------
# 采纳记录合同：`planNodeMove` 新形状好坏、老形状照旧收；`planNodeFields` 好坏
# ---------------------------------------------------------------------------


def _relocated(seeded: Path) -> tuple[dict[str, Any], dict[str, Any]]:
    """一条跨线挪动（n3 → 北衙旧案、n5 后面），和照它记的那一份新形状采纳记录。"""
    item = append_item(
        seeded, thread_id="contract", round_id="contract", kind="plan.node.move", target={"id": "n3"},
        payload={"line_id": "l2", "parent_id": None, "after_id": "n5"}, rationale="r",
        base={"exists": True, "line_id": "l1", "parent_id": None, "after_id": "n1"},
    )
    return item, {"kind": "planNodeMove", "planNodeId": "n3", "before": _place("l1", None, "n1"), "after": _place("l2", None, "n5")}


def _refused(client: TestClient, seeded: Path, item: dict[str, Any], application: dict[str, Any]) -> None:
    response = _adopt(client, item, application)
    assert response.status_code == 422, response.text
    assert response.json()["error"] == "bad_application"
    assert get_item(seeded, item["id"])["status"] == "pending"  # type: ignore[index]


@pytest.mark.parametrize("change", [
    lambda a: {**a, "before": _place("l1", "n1", None)},
    lambda a: {**a, "before": _place("l2", "n5", "n8")},
], ids=["before-elsewhere", "before-anywhere"])
def test_the_new_move_record_takes_whatever_before_the_frontend_read(seeded: Path, change: Any) -> None:
    """「前」是采纳那一刻前端读到的现值（作者可能后来又挪过），不拿提议那一刻的 base 卡它；「后」才对着提议核。"""
    item, application = _relocated(seeded)
    response = _adopt(TestClient(create_app(seeded)), item, change(application))
    assert response.status_code == 200, response.text


@pytest.mark.parametrize("change", [
    lambda a: {**a, "after": {"lineId": "l2", "parentId": None}},
    lambda a: {**a, "after": {**a["after"], "siblings": ["n5", "n3"]}},
    lambda a: {**a, "after": {**a["after"], "lineId": None}},
    lambda a: {**a, "after": {**a["after"], "lineId": 2}},
    lambda a: {**a, "before": {**a["before"], "parentId": 7}},
    lambda a: {**a, "after": {**a["after"], "parentId": "n3"}},
    lambda a: {**a, "after": {**a["after"], "afterId": "n3"}},
    lambda a: {**a, "parentId": None},
    lambda a: {key: value for key, value in a.items() if key != "before"},
    lambda a: {**a, "after": _place("l2", None, "n8")},
    lambda a: {**a, "after": _place("l1", None, "n5")},
    lambda a: {**a, "after": _place("l2", "n5", None)},
    lambda a: {**a, "planNodeId": "n4", "before": _place("l1", "n3", None)},
], ids=[
    "after-missing-a-cell", "after-extra-cell", "line-null", "line-not-a-string", "parent-not-a-string",
    "under-itself", "after-itself", "old-top-level-parent-mixed-in", "before-missing",
    "after-not-the-proposed-sibling", "after-not-the-proposed-line", "after-not-the-proposed-parent", "another-node",
])
def test_a_bad_new_move_record_is_refused(seeded: Path, change: Any) -> None:
    item, application = _relocated(seeded)
    _refused(TestClient(create_app(seeded)), seeded, item, change(application))


def test_an_old_move_proposal_still_adopts_with_either_record(seeded: Path) -> None:
    """迁移之前记的提议（payload 只有 after_id）：老形状记录照旧收；新形状要在同一条线、同一个上级底下，落在提议那个 after_id 后面。"""
    client = TestClient(create_app(seeded))

    def old_item(thread: str) -> dict[str, Any]:
        return append_item(
            seeded, thread_id=thread, round_id=thread, kind="plan.node.move", target={"id": "n6", "after_id": "n1"},
            payload={"after_id": "n1"}, rationale="r", base={"exists": True, "parent_id": None, "after_id": "n3"},
        )

    legacy = {"kind": "planNodeMove", "planNodeId": "n6", "parentId": None,
              "before": {"siblings": ["n1", "n3", "n6"]}, "after": {"siblings": ["n1", "n6", "n3"]}}
    assert _adopt(client, old_item("old-old"), legacy).status_code == 200
    new = {"kind": "planNodeMove", "planNodeId": "n6", "before": _place("l1", None, "n3"), "after": _place("l1", None, "n1")}
    assert _adopt(client, old_item("old-new"), new).status_code == 200
    _refused(client, seeded, old_item("old-other-line"), {**new, "after": _place("l2", None, "n1")})
    _refused(client, seeded, old_item("old-other-parent"), {**new, "after": _place("l1", "n3", "n1")})
    _refused(client, seeded, old_item("old-other-sibling"), {**new, "after": _place("l1", None, None)})


def test_an_old_shaped_record_is_still_taken_for_a_same_layer_move_only(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """还没换代的前端照老形状记：同一组里换先后照收（它说得清）；跨层、跨线的挪动老形状说不清，不收。"""
    client = TestClient(create_app(seeded))
    same_layer = _one(seeded, monkeypatch, "legacy-same", _plan("move", id="n6", after_id="n1"))
    legacy = {"kind": "planNodeMove", "planNodeId": "n6", "parentId": None,
              "before": {"siblings": ["n1", "n3", "n6"]}, "after": {"siblings": ["n1", "n6", "n3"]}}
    _refused(client, seeded, same_layer, {**legacy, "after": {"siblings": ["n6", "n1", "n3"]}})
    assert _adopt(client, same_layer, legacy).status_code == 200

    cross, _ = _relocated(seeded)
    _refused(client, seeded, cross, {"kind": "planNodeMove", "planNodeId": "n3", "parentId": None,
                                     "before": {"siblings": ["n1", "n3", "n6"]}, "after": {"siblings": ["n5", "n3", "n8"]}})


def test_an_adopted_old_shaped_record_can_still_be_undone(seeded: Path) -> None:
    item = append_item(seeded, thread_id="undo-old", round_id="undo-old", kind="plan.node.move", target={"id": "n6", "after_id": "n1"},
                       payload={"after_id": "n1"}, rationale="r", base={"exists": True, "parent_id": None, "after_id": "n3"})
    client = TestClient(create_app(seeded))
    legacy = {"kind": "planNodeMove", "planNodeId": "n6", "parentId": None,
              "before": {"siblings": ["n1", "n3", "n6"]}, "after": {"siblings": ["n1", "n6", "n3"]}}
    assert _adopt(client, item, legacy).status_code == 200
    reverted = client.post(f"/change-items/{item['id']}/revert")
    assert reverted.status_code == 200, reverted.text
    assert reverted.json()["status"] == "pending"


def _retitled(seeded: Path) -> tuple[dict[str, Any], dict[str, Any]]:
    item = append_item(seeded, thread_id="fields", round_id="fields", kind="plan.node.fields", target={"id": "n6"},
                       payload={"title": "当众揭穿真凶"}, rationale="r", base={"exists": True, "title": "当众揭穿", "timePointId": "t5"})
    return item, {"kind": "planNodeFields", "planNodeId": "n6", "before": {"title": "当众揭穿"}, "after": {"title": "当众揭穿真凶"}}


@pytest.mark.parametrize("change", [
    lambda a: {**a, "before": {}, "after": {}},
    lambda a: {**a, "before": {"timePointId": "t5"}},
    lambda a: {**a, "before": {"title": "当众揭穿", "body": ""}, "after": {"title": "当众揭穿真凶", "body": ""}},
    lambda a: {**a, "after": {"title": "  "}},
    lambda a: {**a, "before": {"title": 3}},
    lambda a: {**a, "after": {"title": "别的名字"}},
    lambda a: {**a, "before": {"title": "当众揭穿", "timePointId": "t5"}, "after": {"title": "当众揭穿真凶", "timePointId": "t5"}},
    lambda a: {**a, "planNodeId": "n3"},
    # 形状本身对的一份「改设定卡几格」记录：这一条是 `plan.node.fields`，只认 `planNodeFields`（合同 `proposalKind`）。
    lambda a: {"kind": "cardFields", "cardKind": "concept", "cardId": "n6", "before": {"cardType": "人物"}, "after": {"cardType": "势力"}},
], ids=[
    "empty", "keys-differ", "extra-cell", "blank-title", "title-not-a-string", "not-the-proposed-title",
    "time-cell-not-proposed", "another-node", "a-card-record",
])
def test_a_bad_fields_record_is_refused(seeded: Path, change: Any) -> None:
    item, application = _retitled(seeded)
    _refused(TestClient(create_app(seeded)), seeded, item, change(application))


def test_a_time_record_must_name_a_time_point_or_null(seeded: Path) -> None:
    item = append_item(seeded, thread_id="fields-time", round_id="fields-time", kind="plan.node.fields", target={"id": "n6"},
                       payload={"timePointId": None}, rationale="r", base={"exists": True, "title": "当众揭穿", "timePointId": "t5"})
    client = TestClient(create_app(seeded))
    good = {"kind": "planNodeFields", "planNodeId": "n6", "before": {"timePointId": "t5"}, "after": {"timePointId": None}}
    _refused(client, seeded, item, {**good, "before": {"timePointId": 5}})
    assert _adopt(client, item, good).status_code == 200


def test_a_fields_record_is_only_for_a_fields_item(seeded: Path) -> None:
    """`planNodeFields` 只配 `plan.node.fields`：挪动那一条用它记不行（合同 `proposalKind`）。"""
    item, _ = _relocated(seeded)
    _refused(TestClient(create_app(seeded)), seeded, item, {
        "kind": "planNodeFields", "planNodeId": "n3", "before": {"title": "青绫私信"}, "after": {"title": "新"},
    })


# ---------------------------------------------------------------------------
# 叠加视图：模型同一轮里读回来是提过之后的样子；老提议照旧读成同一层换先后
# ---------------------------------------------------------------------------


def _top(merged: dict[str, Any], line_id: str, parent_id: str | None = None) -> list[str]:
    nodes = [node for node in merged["nodes"] if node.get("lineId") == line_id and node.get("parentId") == parent_id and node.get("removed") is not True]
    return [node["id"] for node in sorted(nodes, key=lambda node: node["position"])]


def test_the_merged_view_shows_a_cross_line_move_with_its_subtree(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _one(seeded, monkeypatch, "view-cross", _plan("relocate", id="n3", line_id="l2", after_id="n5"))
    merged, view = _merged_work(load_work(seeded), str(seeded), "view-cross")
    assert view["skipped"] == []
    assert (_top(merged, "l1"), _top(merged, "l2")) == (["n1", "n6"], ["n5", "n3", "n8"])
    n4 = read_plan_node(load_work(seeded), "n4", None, str(seeded), "view-cross")
    assert (n4["story_line"]["id"], n4["parent"]) == ("l2", {"id": "n3", "title": "青绫私信"})
    n3 = read_plan_node(load_work(seeded), "n3", None, str(seeded), "view-cross")
    assert (n3["story_line"]["id"], n3["parent"], n3["children"]) == ("l2", None, [{"id": "n4", "title": "南市放火"}])


def test_the_merged_view_shows_an_indent_and_an_outdent(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _dispatch(seeded, monkeypatch, "view-layers", _plan("indent", id="n6"), _plan("outdent", id="n7"))
    merged, view = _merged_work(load_work(seeded), str(seeded), "view-layers")
    assert len(view["applied"]) == 2 and view["skipped"] == []
    assert (_top(merged, "l1"), _top(merged, "l1", "n3"), _top(merged, "l1", "n1"), _top(merged, "l1", "n2")) == (
        ["n1", "n3"], ["n4", "n6"], ["n2", "n7"], [],
    )


def test_an_old_move_proposal_still_reads_as_a_reorder_in_its_own_layer(seeded: Path) -> None:
    append_item(seeded, thread_id="view-old", round_id="view-old", kind="plan.node.move", target={"id": "n6", "after_id": None},
                payload={"after_id": None}, rationale="r", base={"exists": True, "parent_id": None, "after_id": "n3"})
    append_item(seeded, thread_id="view-old", round_id="view-old", kind="plan.node.move", target={"id": "n7", "after_id": None},
                payload={"after_id": None}, rationale="r", base={"exists": True, "parent_id": "n2", "after_id": None})
    merged, view = _merged_work(load_work(seeded), str(seeded), "view-old")
    assert len(view["applied"]) == 2
    assert _top(merged, "l1") == ["n6", "n1", "n3"]
    assert _top(merged, "l1", "n2") == ["n7"]
    assert next(node for node in merged["nodes"] if node["id"] == "n6")["lineId"] == "l1"


def test_the_merged_view_skips_a_move_whose_landing_is_gone(seeded: Path) -> None:
    """落点叠到这里已经没了（前一个兄弟被同一轮删掉）：跳过，不猜成排第一个。"""
    append_item(seeded, thread_id="view-gone", round_id="view-gone", kind="plan.node.remove", target={"id": "n5"},
                payload={}, rationale="r", base={})
    append_item(seeded, thread_id="view-gone", round_id="view-gone", kind="plan.node.move", target={"id": "n3"},
                payload={"line_id": "l2", "parent_id": None, "after_id": "n5"}, rationale="r", base={})
    merged, view = _merged_work(load_work(seeded), str(seeded), "view-gone")
    assert [(one["kind"], one["reason"]) for one in view["skipped"]] == [("plan.node.move", "missing")]
    assert _top(merged, "l1") == ["n1", "n3", "n6"]


def test_read_plan_node_shows_the_time_point_and_the_pending_fields(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    work = load_work(seeded)
    assert {key: read_plan_node(work, "n6", None)[key] for key in ("time_point_id", "time_point_title")} == {
        "time_point_id": "t5", "time_point_title": "结案前夜",
    }
    assert {key: read_plan_node(work, "n7", None)[key] for key in ("time_point_id", "time_point_title")} == {
        "time_point_id": None, "time_point_title": None,
    }
    _dispatch(seeded, monkeypatch, "view-fields", _plan("set_title", id="n6", title="堂上揭穿"), {**_plan("set_time", id="n6"), "time_point_id": "t2"})
    seen = read_plan_node(load_work(seeded), "n6", None, str(seeded), "view-fields")
    assert (seen["title"], seen["time_point_id"], seen["time_point_title"]) == ("堂上揭穿", "t2", "名册被点")
