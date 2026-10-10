"""一轮里搭得出多层计划节点（C1 1.2，作者 10-10「全部修」）——后端那一半。

10-09《魔法少女放送中》：作者让 AI「详细构建第一卷的剧情线和感情线，创作对应的故事计划线」，新节点的 line_id / parent_id /
after_id 一填这一轮刚提、还没采纳的新故事线 / 新节点就是 `invalid_target`，回话还说成「line_id 要填故事线 id，不是章 id」；
同一落点的几个**不同**新节点又被归成互相替代的候选，采纳一个其余作废。一轮里每个落点只稳得住一个新节点。

提议全走 `agent.dispatch` 真入口（模型回话按步写死，后一步用前一步回包里的 id），采纳走 TestClient 真路由（先写书、再 PATCH 清单）。
口径见 CONTROL 的 spec-c1b-pending-plan（七条 + 10-10 追加的三节）。
"""
from __future__ import annotations

import json
from collections.abc import AsyncIterator, Callable
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic_ai.models.function import AgentInfo, DeltaToolCall, FunctionModel

from backend import agent as agent_module
from backend.agent_tools import propose_plan_node_add, propose_story_line
from backend.app import create_app
from backend.change_set import list_items, update_status
from backend.storage import create_package, sample_seed

from .conftest import run_agui_dispatch

THREAD = "plan-layers"
WHY = "规划第一卷的感情线"
Call = tuple[str, str, dict[str, Any]]


class _Round:
    """一轮 dispatch：`steps` 一步一次模型回复，每一步拿前面所有回包（按 call id）现算这一步发哪几个调用；步数用完回一句话收住。"""

    def __init__(self, steps: list[Callable[[dict[str, Any]], list[Call]]]) -> None:
        self.steps = steps
        self.returns: dict[str, Any] = {}
        self.retries: list[Any] = []

    def model(self) -> FunctionModel:
        async def stream(messages: Any, _info: AgentInfo) -> AsyncIterator[Any]:
            for message in messages:
                for part in getattr(message, "parts", []):
                    if getattr(part, "part_kind", None) == "tool-return":
                        self.returns[part.tool_call_id] = part.content
            self.retries += [part.content for part in getattr(messages[-1], "parts", [])
                             if getattr(part, "part_kind", None) == "retry-prompt"]
            if self.steps:
                calls = self.steps.pop(0)(self.returns)
                yield {index: DeltaToolCall(name=name, json_args=json.dumps(arguments, ensure_ascii=False), tool_call_id=call_id)
                       for index, (call_id, name, arguments) in enumerate(calls)}
                return
            yield "搭好了"

        return FunctionModel(stream_function=stream)


def _ask(package: Path, monkeypatch: pytest.MonkeyPatch, steps: list[Callable[[dict[str, Any]], list[Call]]],
         thread: str = THREAD) -> _Round:
    round_ = _Round(steps)
    monkeypatch.setattr(agent_module, "configured_model", round_.model)
    status, stream = run_agui_dispatch(package, thread, f"{thread}-{len(list_items(package))}", "详细构建第一卷的感情线")
    assert status == 200 and "RUN_ERROR" not in stream, stream
    assert round_.retries == []
    return round_


def _new_id(returns: dict[str, Any], call_id: str) -> str:
    result = returns[call_id]
    assert "error" not in result, result
    return str(result["item"]["payload"]["id"])


def _node(call_id: str, title: str, **landing: Any) -> Call:
    return (call_id, "propose_plan_node", {"action": "add", **landing, "title": title, "body": f"{title}的安排", "rationale": WHY})


def _build(package: Path, monkeypatch: pytest.MonkeyPatch) -> tuple[_Round, dict[str, str]]:
    """派单原文那个场景：新故事线 L + L 上依次排列的 A、B、C + A 底下依次的 a1、a2，一轮里提完，再读回整棵树。"""
    steps: list[Callable[[dict[str, Any]], list[Call]]] = [
        lambda r: [("L", "propose_story_line", {"action": "add", "title": "感情线", "rationale": WHY})],
        lambda r: [_node("A", "初遇", line_id=_new_id(r, "L"))],
        lambda r: [_node("B", "误会", line_id=_new_id(r, "L"), after_id=_new_id(r, "A")),
                   _node("a1", "雨夜同行", line_id=_new_id(r, "L"), parent_id=_new_id(r, "A"))],
        lambda r: [_node("C", "和解", line_id=_new_id(r, "L"), after_id=_new_id(r, "B")),
                   _node("a2", "借伞", line_id=_new_id(r, "L"), parent_id=_new_id(r, "A"), after_id=_new_id(r, "a1"))],
        lambda r: [("lines", "list_story_lines", {}), ("readA", "read_plan_node", {"title_or_id": _new_id(r, "A")})],
    ]
    round_ = _ask(package, monkeypatch, steps)
    return round_, {name: _new_id(round_.returns, name) for name in ("L", "A", "B", "C", "a1", "a2")}


def _items_by_new_id(package: Path) -> dict[str, dict[str, Any]]:
    return {str(item["payload"]["id"]): item for item in list_items(package) if item["kind"] in {"story_line.add", "plan.node.add"}}


def _line(round_: _Round, line_id: str, call_id: str = "lines") -> dict[str, Any]:
    return next(line for line in round_.returns[call_id]["lines"] if line["id"] == line_id)


def test_one_round_builds_a_line_three_top_nodes_and_two_children_none_rejected_none_candidates(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    round_, ids = _build(seeded, monkeypatch)

    items = _items_by_new_id(seeded)
    assert sorted(items) == sorted(ids.values())
    assert [items[ids[name]]["kind"] for name in ("L", "A", "B", "C", "a1", "a2")] == ["story_line.add"] + ["plan.node.add"] * 5
    assert {item["status"] for item in items.values()} == {"pending"}
    assert len({item["variantGroup"] for item in items.values()}) == 6
    # 叠加视图读回整棵树、标着待定：L 底下 A、B、C 依次，A 底下 a1、a2 依次。
    line = _line(round_, ids["L"])
    assert line["pending"] is True and line["title"] == "感情线"
    assert [(node["id"], node["children_total"], node["pending"]) for node in line["top_nodes"]] == [
        (ids["A"], 2, True), (ids["B"], 0, True), (ids["C"], 0, True),
    ]
    read_a = round_.returns["readA"]
    assert read_a["pending"] is True and "作者还没采纳（待定）" in read_a["message"]
    assert read_a["story_line"]["id"] == ids["L"] and read_a["story_line"]["pending"] is True
    assert [(child["id"], child["pending"]) for child in read_a["children"]] == [(ids["a1"], True), (ids["a2"], True)]


def test_a_book_without_story_lines_gets_a_line_and_nodes_on_it_in_one_round(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """10-09 那本书一条故事线都没有：先提一条新线，同一轮里接着往它上面挂节点、挂子节点，不再回「这本书还没有故事线」。"""
    package = tmp_path / "无线.navelstar"
    create_package(package, {**sample_seed(), "lines": [], "nodes": []})
    round_ = _ask(package, monkeypatch, [
        lambda r: [("L", "propose_story_line", {"action": "add", "title": "主线", "rationale": WHY})],
        lambda r: [_node("A", "开篇", line_id=_new_id(r, "L"))],
        lambda r: [_node("a1", "放送事故", line_id=_new_id(r, "L"), parent_id=_new_id(r, "A"))],
    ])

    assert [item["kind"] for item in list_items(package)] == ["story_line.add", "plan.node.add", "plan.node.add"]
    assert "error" not in round_.returns["a1"]


def test_same_landing_is_a_candidate_only_with_the_same_title(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """口径第 3 条：同落点（线、上级、前一个）且同标题（空白折叠后）才互相替代；落点同、标题不同是两个独立的新节点。"""
    round_ = _ask(seeded, monkeypatch, [lambda r: [
        _node("x", "旧案重提", line_id="l1"), _node("y", "师门来信", line_id="l1"), _node("x2", "  旧案重提 ", line_id="l1"),
    ]])

    groups = {name: next(item["variantGroup"] for item in list_items(seeded) if item["payload"]["id"] == _new_id(round_.returns, name))
              for name in ("x", "y", "x2")}
    assert groups["x"] == groups["x2"] != groups["y"]


def _pending_line(package: Path, thread: str, title: str) -> str:
    return str(propose_story_line(str(package), thread, f"{thread}-r", "add", None, title, None, None, WHY)["item"]["payload"]["id"])


def _pending_node(package: Path, thread: str, title: str, line_id: str, parent_id: str | None = None) -> str:
    return str(propose_plan_node_add(str(package), thread, f"{thread}-r", line_id, parent_id, None, title, "", WHY)["item"]["payload"]["id"])


def _reject(package: Path, new_id: str) -> None:
    update_status(package, str(_items_by_new_id(package)[new_id]["id"]), "rejected")


def _case_unknown(package: Path) -> tuple[dict[str, Any], str]:
    return {"line_id": "l1", "parent_id": "nope"}, "parent_id 填的「nope」：书里没有这个计划节点，这条对话里也没有提议过它"


def _case_elsewhere(package: Path) -> tuple[dict[str, Any], str]:
    other = _pending_line(package, "another-thread", "旁线")
    return {"line_id": other}, "line_id 填的「旁线」是别的对话里提议的新故事线，还没采纳，这条对话里不能挂到它上面"


def _case_rejected(package: Path) -> tuple[dict[str, Any], str]:
    gone = _pending_line(package, THREAD, "弃线")
    _reject(package, gone)
    return {"line_id": gone}, "「新故事线：弃线」，那一条已拒绝，不能再挂到它上面"


def _case_other_line(package: Path) -> tuple[dict[str, Any], str]:
    parent = _pending_node(package, THREAD, "主线上的新节点", "l1")
    return {"line_id": "l2", "parent_id": parent}, "在故事线「主线」（l1）上，line_id 填的却是「北衙旧案」：子节点要和上级在同一条线上"


def _case_under_broken(package: Path) -> tuple[dict[str, Any], str]:
    upper = _pending_node(package, THREAD, "上一层", "l1")
    lower = _pending_node(package, THREAD, "下一层", "l1", upper)
    _reject(package, upper)
    return {"line_id": "l1", "parent_id": lower}, "「新计划节点：下一层」，它挂在已拒绝的「上一层」底下，自己也采纳不了，不能再挂到它底下"


def _case_line_as_parent(package: Path) -> tuple[dict[str, Any], str]:
    line = _pending_line(package, THREAD, "新支线")
    return {"line_id": line, "parent_id": line}, "parent_id 要填计划节点 id；清单第 1 条「新故事线：新支线」是故事线"


@pytest.mark.parametrize("case", [_case_unknown, _case_elsewhere, _case_rejected, _case_other_line, _case_under_broken, _case_line_as_parent],
                         ids=lambda case: case.__name__.removeprefix("_case_"))
def test_a_wrong_landing_says_which_slot_and_what_it_is(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, case: Callable[[Path], tuple[dict[str, Any], str]],
) -> None:
    landing, says = case(seeded)
    before = len(list_items(seeded))
    round_ = _ask(seeded, monkeypatch, [lambda r: [_node("bad", "新节点", **landing)]])

    result = round_.returns["bad"]
    assert result["error"] == "invalid_target"
    assert says in result["message"]
    # ~~一律「line_id 要填故事线 id，不是章 id」~~
    assert "不是章 id" not in result["message"]
    assert len(list_items(seeded)) == before


def test_rejecting_one_breaks_only_what_hangs_below_or_after_it(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """作者 10-10：「拒绝了 C，不代表拒绝 A、B。反过来如果拒绝了 A，那么 B、C 也同时失效。」只往下游传。"""
    _round, ids = _build(seeded, monkeypatch)

    _reject(seeded, ids["a2"])
    # 读工具和提议同一步发会并发跑、可能读在提议之前：读放到下一步。
    after_a2 = _ask(seeded, monkeypatch, [
        lambda r: [_node("a3", "撑伞回家", line_id=ids["L"], parent_id=ids["A"], after_id=ids["a1"])],
        lambda r: [("lines", "list_story_lines", {})],
    ])
    assert [node["id"] for node in _line(after_a2, ids["L"])["top_nodes"]] == [ids["A"], ids["B"], ids["C"]]
    assert "error" not in after_a2.returns["a3"]

    _reject(seeded, ids["A"])
    after_a = _ask(seeded, monkeypatch, [
        lambda r: [
            _node("under_a1", "雨夜之后", line_id=ids["L"], parent_id=ids["a1"]),
            _node("after_c", "重逢", line_id=ids["L"], after_id=ids["C"]),
            _node("top", "另起一段", line_id=ids["L"]),
        ],
        lambda r: [("lines", "list_story_lines", {})],
    ])
    line = _line(after_a, ids["L"])
    assert line["pending"] is True and line["top_nodes"] == [{"id": _new_id(after_a.returns, "top"), "title": "另起一段",
                                                             "children_total": 0, "pending": True,
                                                             "list_position": line["top_nodes"][0]["list_position"]}]
    assert "它挂在已拒绝的「初遇」底下" in after_a.returns["under_a1"]["message"]
    assert "它排在采纳不了的「误会」后面" in after_a.returns["after_c"]["message"]


def test_rejecting_the_new_line_breaks_every_node_on_it(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _round, ids = _build(seeded, monkeypatch)
    _reject(seeded, ids["L"])

    # line_id 填 L 的第一格就说「那一条已拒绝」；挂到书里的 l1 上、上级填 L 上的节点，才看得到它们各自为什么采纳不了。
    after = _ask(seeded, monkeypatch, [
        lambda r: [_node("on_L", "接着挂", line_id=ids["L"])] + [
            _node(f"under_{name}", "接着挂", line_id="l1", parent_id=ids[name]) for name in ("A", "B", "C", "a1", "a2")],
        lambda r: [("lines", "list_story_lines", {})],
    ])
    assert ids["L"] not in [line["id"] for line in after.returns["lines"]["lines"]]
    assert "「新故事线：感情线」，那一条已拒绝" in after.returns["on_L"]["message"]
    for name in ("A", "B", "C"):
        assert "它所在的新故事线「感情线」已拒绝，自己也采纳不了" in after.returns[f"under_{name}"]["message"]
    for name in ("a1", "a2"):
        assert "所在的新故事线「感情线」已拒绝" in after.returns[f"under_{name}"]["message"]


def _adopt(client: TestClient, item: dict[str, Any], application: dict[str, Any]) -> Any:
    return client.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": application})


def _adopt_node(client: TestClient, item: dict[str, Any], position: int) -> None:
    target, payload = item["target"], item["payload"]
    assert client.post("/plan-nodes", json={"id": payload["id"], "lineId": target["line_id"], "parentId": target["parent_id"],
                                            "position": position, "title": payload["title"], "body": payload["body"]}).status_code == 200
    response = _adopt(client, item, {"kind": "planNodeAdd", "planNodeId": payload["id"], "lineId": target["line_id"],
                                     "parentId": target["parent_id"], "afterId": target["after_id"],
                                     "title": payload["title"], "body": payload["body"]})
    assert response.status_code == 200, response.json()


def test_adopting_in_dependency_order_lands_in_order_and_a_rejected_predecessor_is_refused(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """前端在 a2 上点「应用」：照依赖次序 L、A、a1、a2 逐条走同一条采纳通路（先写书、再 PATCH）。B、C 不动。"""
    _round, ids = _build(seeded, monkeypatch)
    items = _items_by_new_id(seeded)
    client = TestClient(create_app(seeded))

    line = items[ids["L"]]
    assert client.post("/story-lines", json={"id": ids["L"], "position": 0, "title": "感情线",
                                             "color": line["payload"]["color"]}).status_code == 200
    assert _adopt(client, line, {"kind": "storyLineAdd", "lineId": ids["L"], "afterId": None, "title": "感情线",
                                 "color": line["payload"]["color"]}).status_code == 200
    _adopt_node(client, items[ids["A"]], 0)
    _adopt_node(client, items[ids["a1"]], 0)
    _adopt_node(client, items[ids["a2"]], 1)

    work = client.get("/work").json()
    assert min(work["lines"], key=lambda row: row["position"])["id"] == ids["L"]
    on_line = {node["id"]: node for node in work["nodes"] if node["lineId"] == ids["L"]}
    assert set(on_line) == {ids["A"], ids["a1"], ids["a2"]}
    assert (on_line[ids["A"]]["parentId"], on_line[ids["A"]]["position"]) == (None, 0)
    assert [node["id"] for node in sorted((n for n in on_line.values() if n["parentId"] == ids["A"]),
                                          key=lambda node: node["position"])] == [ids["a1"], ids["a2"]]
    assert {item["status"] for new_id, item in _items_by_new_id(seeded).items() if new_id in (ids["B"], ids["C"])} == {"pending"}

    # 另起一轮拒绝 B，再去采纳排在 B 后面的 C：后端回落点错（排在后面的那一个不在书里），书里一笔没动，C 照旧待定。
    assert client.patch(f"/change-items/{items[ids['B']]['id']}/status", json={"status": "rejected"}).status_code == 200
    c_item = items[ids["C"]]
    refused = _adopt(client, c_item, {"kind": "planNodeAdd", "planNodeId": ids["C"], "lineId": ids["L"], "parentId": None,
                                      "afterId": ids["B"], "title": "和解", "body": "和解的安排"})
    assert refused.status_code == 422 and "previous plan node" in refused.json()["detail"]
    assert client.get("/work").json()["nodes"] == work["nodes"]
    assert _items_by_new_id(seeded)[ids["C"]]["status"] == "pending"


def test_a_node_on_a_reverted_line_is_refused_until_the_line_is_back(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """采纳 L 再撤回（书里没了这条线；09-23 起撤回把 L 放回待定）：直接采纳挂在 L 上的 A，后端回落点错（线不在书里），书里没动。"""
    _round, ids = _build(seeded, monkeypatch)
    items = _items_by_new_id(seeded)
    client = TestClient(create_app(seeded))
    line = items[ids["L"]]
    assert client.post("/story-lines", json={"id": ids["L"], "position": 0, "title": "感情线",
                                             "color": line["payload"]["color"]}).status_code == 200
    assert _adopt(client, line, {"kind": "storyLineAdd", "lineId": ids["L"], "afterId": None, "title": "感情线",
                                 "color": line["payload"]["color"]}).status_code == 200
    assert client.delete(f"/story-lines/{ids['L']}").status_code == 200
    assert client.post(f"/change-items/{line['id']}/revert").status_code == 200

    a_item = items[ids["A"]]
    refused = _adopt(client, a_item, {"kind": "planNodeAdd", "planNodeId": ids["A"], "lineId": ids["L"], "parentId": None,
                                      "afterId": None, "title": "初遇", "body": "初遇的安排"})
    assert refused.status_code == 422 and "story line" in refused.json()["detail"]
    assert ids["L"] not in [row["id"] for row in client.get("/work").json()["lines"]]
    assert _items_by_new_id(seeded)[ids["A"]]["status"] == "pending"
