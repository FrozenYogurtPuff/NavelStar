"""一轮里排得出一串新时间点（单子 fe-tp-chain：C1 1.2 那一套原样套到时间点上）——后端那一半。

~~落点一概不核~~：`propose_time_point add` 的 parent_id 填书里的时间点、填不存在的 id、after_id 填别一层的，全都「已记入清单」；填这一轮刚提的
新时间点也照样记进去，作者那一侧却判「目标已经找不到」。同一落点的两个**不同**新时间点又被归成互相替代的候选。read_timeline 不读叠加视图，
提完一个读回来看不到它。

时间轴上只有分组能挂下级，`time.point.add` 采纳后一律是时间点（CONTROL 10-10 更正，定 A）：所以 parent_id 只认书里的分组，待定的新时间点
只能当 after_id；依赖只沿 after_id 往上找。

提议全走 `agent.dispatch` 真入口（模型回话按步写死，后一步用前一步回包里的 id），采纳走 TestClient 真路由（先写书、再 PATCH 清单）。
样例书《巡夜录》的时间轴最上层是三个分组：sf1「入司之前」、sf2「卷一 · 青绫」、sf4「卷二 · 未名」。
"""
from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend.agent_tools import propose_plan_node_add, propose_time_point_add
from backend.app import create_app
from backend.change_set import list_items, update_status

from .test_pending_plan_layers import THREAD, Call, _ask, _new_id

WHY = "排第二卷开头那几天"
PENDING = "是这一轮刚提议的，作者还没采纳，时间轴上还没有它，要等作者采纳之后才能用"


def _point(call_id: str, title: str, **landing: Any) -> Call:
    return (call_id, "propose_time_point", {"action": "add", **landing, "title": title, "description": f"{title}那一天", "rationale": WHY})


def _build(package: Path, monkeypatch: pytest.MonkeyPatch) -> tuple[Any, dict[str, str]]:
    """单子更正那个场景：T 排在书里最后一个顶层节点（sf4）后面；t1 排在 T 后、t2 排在 t1 后；U 也排在 T 后。一轮里提完，再读回时间轴。"""
    steps: list[Callable[[dict[str, Any]], list[Call]]] = [
        lambda r: [_point("T", "北上", after_id="sf4")],
        lambda r: [_point("t1", "渡河", after_id=_new_id(r, "T"))],
        lambda r: [_point("t2", "入京", after_id=_new_id(r, "t1"))],
        lambda r: [_point("U", "折返", after_id=_new_id(r, "T"))],
        lambda r: [("timeline", "read_timeline", {})],
    ]
    round_ = _ask(package, monkeypatch, steps)
    return round_, {name: _new_id(round_.returns, name) for name in ("T", "t1", "t2", "U")}


def _items_by_new_id(package: Path) -> dict[str, dict[str, Any]]:
    return {str(item["payload"]["id"]): item for item in list_items(package) if item["kind"] == "time.point.add"}


def _reject(package: Path, new_id: str, status: str = "rejected") -> None:
    update_status(package, str(_items_by_new_id(package)[new_id]["id"]), status)


def _top(timeline: dict[str, Any]) -> list[tuple[str, bool]]:
    return [(entry["id"], entry.get("pending", False)) for entry in timeline["timeline"] if entry["parent_id"] is None]


def test_one_round_lays_a_chain_none_rejected_none_candidates_and_reads_back_in_order(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    round_, ids = _build(seeded, monkeypatch)

    items = _items_by_new_id(seeded)
    assert sorted(items) == sorted(ids.values())
    assert {item["status"] for item in items.values()} == {"pending"}
    # U 和 t1 同落点（都排在 T 后面）、不同标题：不是候选。
    assert items[ids["U"]]["target"] == items[ids["t1"]]["target"]
    assert len({item["variantGroup"] for item in items.values()}) == 4
    # 叠加视图读回整条时间轴、标着待定：U 是最后提的、排在 T 后，叠上去就在 T 和 t1 之间。
    timeline = round_.returns["timeline"]
    assert _top(timeline) == [("sf1", False), ("sf2", False), ("sf4", False),
                              (ids["T"], True), (ids["U"], True), (ids["t1"], True), (ids["t2"], True)]
    by_id = {entry["id"]: entry for entry in timeline["timeline"]}
    assert by_id[ids["T"]]["kind"] == "point" and by_id[ids["T"]]["title"] == "北上"
    assert by_id[ids["T"]]["list_position"] == items[ids["T"]]["position"] + 1
    # 待定的也是时间点：排得进先后（`time.order`），在书里最后一个时间点（t5 结案前夜，第 6 个）之后。
    assert [by_id[ids[name]]["time"]["order"] for name in ("T", "U", "t1", "t2")] == [7, 8, 9, 10]
    assert f"新时间点的 id 是 {ids['T']}" in round_.returns["T"]["message"]


def test_same_landing_is_a_candidate_only_with_the_same_title(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """口径第 3 条：同落点（上级、前一个）且同标题（空白折叠后）才互相替代；落点同、标题不同是两个独立的新时间点。"""
    round_ = _ask(seeded, monkeypatch, [lambda r: [
        _point("x", "旧案重提", parent_id="sf2", after_id="t2"), _point("y", "师门来信", parent_id="sf2", after_id="t2"),
        _point("x2", "  旧案重提 ", parent_id="sf2", after_id="t2"),
    ]])

    groups = {name: next(item["variantGroup"] for item in list_items(seeded) if item["payload"]["id"] == _new_id(round_.returns, name))
              for name in ("x", "y", "x2")}
    assert groups["x"] == groups["x2"] != groups["y"]


def _pending_point(package: Path, thread: str, title: str, parent_id: str | None = None, after_id: str | None = None) -> str:
    return str(propose_time_point_add(str(package), thread, f"{thread}-r", parent_id, after_id, title, None, WHY)["item"]["payload"]["id"])


def _case_parent_is_a_book_point(package: Path) -> tuple[dict[str, Any], str]:
    return {"parent_id": "t1"}, "parent_id 填的「入司夜」是时间点：时间点底下不能再挂时间点，parent_id 要填分组。要排在它后面，after_id 填 t1"


def _case_parent_is_a_pending_point(package: Path) -> tuple[dict[str, Any], str]:
    new = _pending_point(package, THREAD, "北上", after_id="sf4")
    return {"parent_id": new}, "「新时间点：北上」：那是这一轮刚提议的新时间点，采纳后也是时间点，不能当分组"


def _case_unknown_parent(package: Path) -> tuple[dict[str, Any], str]:
    return {"parent_id": "nope"}, "parent_id 填的「nope」：书里的时间轴上没有这个分组，这条对话里也没有提议过它"


def _case_unknown_after(package: Path) -> tuple[dict[str, Any], str]:
    return {"parent_id": "sf2", "after_id": "nope"}, "after_id 填的「nope」：书里的时间轴上没有这个时间点或分组"


def _case_elsewhere(package: Path) -> tuple[dict[str, Any], str]:
    other = _pending_point(package, "another-thread", "旁支", after_id="sf4")
    return {"after_id": other}, "after_id 填的「旁支」是别的对话里提议的新时间点，还没采纳，这条对话里不能排到它后面"


def _case_rejected(package: Path) -> tuple[dict[str, Any], str]:
    gone = _pending_point(package, THREAD, "弃日", after_id="sf4")
    _reject(package, gone)
    return {"after_id": gone}, "「新时间点：弃日」，那一条已拒绝，不能再排到它后面"


def _case_superseded(package: Path) -> tuple[dict[str, Any], str]:
    gone = _pending_point(package, THREAD, "旧版", after_id="sf4")
    _reject(package, gone, "superseded")
    return {"after_id": gone}, "「新时间点：旧版」，那一条已被替代，不能再排到它后面"


def _case_after_in_another_layer(package: Path) -> tuple[dict[str, Any], str]:
    return ({"parent_id": "sf2", "after_id": "t3"},
            "after_id 填的「青绫抵司」在分组「青绫案发」里，新时间点却要放在分组「卷一 · 青绫」里")


def _case_after_a_pending_point_in_another_layer(package: Path) -> tuple[dict[str, Any], str]:
    new = _pending_point(package, THREAD, "北上", after_id="sf4")
    return ({"parent_id": "sf2", "after_id": new},
            "after_id 填的清单第 1 条「新时间点：北上」在时间轴最上层，新时间点却要放在分组「卷一 · 青绫」里")


def _case_after_broken(package: Path) -> tuple[dict[str, Any], str]:
    upper = _pending_point(package, THREAD, "北上", after_id="sf4")
    lower = _pending_point(package, THREAD, "渡河", after_id=upper)
    _reject(package, upper)
    return {"after_id": lower}, "「新时间点：渡河」，它排在已拒绝的「北上」后面，自己也采纳不了，不能再排到它后面"


@pytest.mark.parametrize("case", [
    _case_parent_is_a_book_point, _case_parent_is_a_pending_point, _case_unknown_parent, _case_unknown_after, _case_elsewhere,
    _case_rejected, _case_superseded, _case_after_in_another_layer, _case_after_a_pending_point_in_another_layer, _case_after_broken,
], ids=lambda case: case.__name__.removeprefix("_case_"))
def test_a_wrong_landing_is_refused_and_says_which_slot_and_what_it_is(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, case: Callable[[Path], tuple[dict[str, Any], str]],
) -> None:
    landing, says = case(seeded)
    before = len(list_items(seeded))
    round_ = _ask(seeded, monkeypatch, [lambda r: [_point("bad", "新的一天", **landing)]])

    result = round_.returns["bad"]
    assert result["error"] == "invalid_target"
    assert says in result["message"]
    assert len(list_items(seeded)) == before


def test_rejecting_t2_leaves_t_and_t1_as_they_were(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """作者 10-10：「拒绝了 C，不代表拒绝 A、B。」只往下游传：拒绝 t2，T、t1 照常待定，照常能接着往后排。"""
    _round, ids = _build(seeded, monkeypatch)
    _reject(seeded, ids["t2"])

    # 读工具和提议同一步发会并发跑、可能读在提议之前：读放到下一步。
    after = _ask(seeded, monkeypatch, [
        lambda r: [_point("t2b", "入京（改）", after_id=ids["t1"])],
        lambda r: [("timeline", "read_timeline", {})],
    ])
    assert "error" not in after.returns["t2b"]
    assert _top(after.returns["timeline"]) == [
        ("sf1", False), ("sf2", False), ("sf4", False),
        (ids["T"], True), (ids["U"], True), (ids["t1"], True), (_new_id(after.returns, "t2b"), True),
    ]
    assert {new_id: item["status"] for new_id, item in _items_by_new_id(seeded).items() if new_id in (ids["T"], ids["t1"])} == {
        ids["T"]: "pending", ids["t1"]: "pending"}


def test_rejecting_t_breaks_everything_lined_up_after_it(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """拒绝 T：排在它后面的 t1、U 都采纳不了，t2 排在采纳不了的 t1 后面也跟着；读回来的时间轴上一个都不摆。"""
    _round, ids = _build(seeded, monkeypatch)
    _reject(seeded, ids["T"])

    after = _ask(seeded, monkeypatch, [
        lambda r: [_point(f"after_{name}", "又一天", after_id=ids[name]) for name in ("T", "t1", "U", "t2")],
        lambda r: [("timeline", "read_timeline", {})],
    ])
    assert "「新时间点：北上」，那一条已拒绝，不能再排到它后面" in after.returns["after_T"]["message"]
    assert "「新时间点：渡河」，它排在已拒绝的「北上」后面，自己也采纳不了" in after.returns["after_t1"]["message"]
    assert "「新时间点：折返」，它排在已拒绝的「北上」后面，自己也采纳不了" in after.returns["after_U"]["message"]
    assert "「新时间点：入京」，它排在采纳不了的「渡河」后面，自己也采纳不了" in after.returns["after_t2"]["message"]
    assert _top(after.returns["timeline"]) == [("sf1", False), ("sf2", False), ("sf4", False)]


def test_everything_else_still_only_takes_a_point_in_the_book(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """口径第 2 条：设定卡的出场 / 退场 / 某一刻、计划节点的时间、对应正文的时间、时间点的挪 / 改 / 删，指到待定的新时间点都说清要等采纳。
    ~~「必须是真实时间点 id」「查不到要写入的时间点」、挪 / 改 / 删照样记进清单~~。"""
    _round, ids = _build(seeded, monkeypatch)
    t = ids["T"]
    before = len(list_items(seeded))
    after = _ask(seeded, monkeypatch, [lambda r: [
        ("card_from", "propose_card", {"action": "add", "title": "北上的人", "exists_from": t, "rationale": WHY}),
        ("card_until", "propose_card", {"action": "add", "title": "留下的人", "exists_until": t, "rationale": WHY}),
        ("card_existence", "propose_card", {"action": "set_existence", "id": "k1", "at": "now", "exists_from": "unchanged",
                                            "exists_until": t, "rationale": WHY}),
        ("card_at", "propose_card", {"action": "set_description", "id": "k1", "at": t, "description": "北上那天的沈砚", "rationale": WHY}),
        ("set_time", "propose_plan_node", {"action": "set_time", "id": "n1", "time_point_id": t, "rationale": WHY}),
        ("text_ref", "propose_text_ref", {"action": "add", "node_id": "n1", "from_chapter_id": "c1", "to_chapter_id": "c1",
                                          "time_point_id": t, "rationale": WHY}),
        ("move", "propose_time_point", {"action": "move", "id": t, "parent_id": "sf2", "rationale": WHY}),
        ("move_after", "propose_time_point", {"action": "move", "id": "t5", "after_id": t, "rationale": WHY}),
        ("edit", "propose_time_point", {"action": "edit", "id": t, "title": "改名", "rationale": WHY}),
        ("remove", "propose_time_point", {"action": "remove", "id": t, "rationale": WHY}),
    ]])
    for call_id in ("card_from", "card_until", "card_existence", "card_at", "set_time", "text_ref", "move", "move_after", "edit", "remove"):
        result = after.returns[call_id]
        assert result.get("error") == "invalid_target", (call_id, result)
        assert "这个时间点是清单第 1 条「新增时间点：北上」" in result["message"] and PENDING in result["message"], (call_id, result)
    assert len(list_items(seeded)) == before


def test_a_point_nobody_proposed_is_just_not_found(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """书里没有、也没人提过的：只说找不到，不再顺带猜一句「这一轮刚提议的…要等作者采纳之后才能挂」。"""
    after = _ask(seeded, monkeypatch, [lambda r: [
        ("set_time", "propose_plan_node", {"action": "set_time", "id": "n1", "time_point_id": "nope", "rationale": WHY}),
    ]])
    message = after.returns["set_time"]["message"]
    assert message.startswith("找不到时间点 nope") and "采纳" not in message


def test_reading_a_pending_point_says_it_is_pending(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _round, ids = _build(seeded, monkeypatch)
    after = _ask(seeded, monkeypatch, [lambda r: [("at_T", "read_timeline", {"at": ids["T"]})]])
    result = after.returns["at_T"]
    assert result["found"] is True and result["at"]["pending"] is True
    assert "作者还没采纳（待定）" in result["message"]


def _adopt_point(client: TestClient, item: dict[str, Any], position: int) -> None:
    target, payload = item["target"], item["payload"]
    assert client.post("/time-nodes", json={"id": payload["id"], "parentId": target["parent_id"], "position": position,
                                            "kind": "point", "title": payload["title"],
                                            "description": payload["description"]}).status_code == 200
    response = client.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": {
        "kind": "timePointAdd", "timeNodeId": payload["id"], "parentId": target["parent_id"], "afterId": target["after_id"],
        "title": payload["title"], "description": payload["description"]}})
    assert response.status_code == 200, response.json()


def test_adopting_in_dependency_order_lands_in_order_and_u_stays(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """前端在 t2 上点「应用」：照依赖次序 T、t1、t2 逐条走同一条采纳通路（先写书、再 PATCH）。U 不动。"""
    _round, ids = _build(seeded, monkeypatch)
    items = _items_by_new_id(seeded)
    client = TestClient(create_app(seeded))
    _adopt_point(client, items[ids["T"]], 3)
    _adopt_point(client, items[ids["t1"]], 4)
    _adopt_point(client, items[ids["t2"]], 5)

    top = sorted((node for node in client.get("/work").json()["timeNodes"] if node["parentId"] is None), key=lambda node: node["position"])
    assert [node["id"] for node in top] == ["sf1", "sf2", "sf4", ids["T"], ids["t1"], ids["t2"]]
    assert {new_id: item["status"] for new_id, item in _items_by_new_id(seeded).items()} == {
        ids["T"]: "adopted", ids["t1"]: "adopted", ids["t2"]: "adopted", ids["U"]: "pending"}
    # 落下之后 U 排在书里的 T 后面，照常能提、照常在叠加视图里摆在 T 后面。
    after = _ask(seeded, monkeypatch, [lambda r: [("timeline", "read_timeline", {})]])
    assert _top(after.returns["timeline"]) == [("sf1", False), ("sf2", False), ("sf4", False), (ids["T"], False), (ids["U"], True),
                                               (ids["t1"], False), (ids["t2"], False)]


def test_plan_node_add_still_refuses_a_pending_time_point_elsewhere(seeded: Path) -> None:
    """时间点的待定不串进计划树：计划节点的落点只认故事线 / 计划节点，填一个待定新时间点的 id 照旧是书里没有。"""
    new = _pending_point(seeded, THREAD, "北上", after_id="sf4")
    with pytest.raises(Exception, match="书里没有这个计划节点"):
        propose_plan_node_add(str(seeded), THREAD, "r", "l1", new, None, "新节点", "", WHY)


def test_a_pending_move_reads_back_in_its_new_place_and_order(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """read_timeline 读叠加视图之后，待定的挪动也照新落点排（~~只改 parentId、照旧的 position 摆进新的那一层~~）：t1 挪进 sf3、排在 t3 后面。"""
    after = _ask(seeded, monkeypatch, [
        lambda r: [("move", "propose_time_point", {"action": "move", "id": "t1", "parent_id": "sf3", "after_id": "t3", "rationale": WHY})],
        lambda r: [("timeline", "read_timeline", {})],
    ])
    assert "error" not in after.returns["move"]
    entries = after.returns["timeline"]["timeline"]
    assert [entry["id"] for entry in entries if entry["parent_id"] == "sf2"] == ["t2", "sf3"]
    assert [entry["id"] for entry in entries if entry["parent_id"] == "sf3"] == ["t3", "t1", "t4", "t5"]


def test_a_new_point_whose_predecessor_the_author_moved_away_breaks_and_so_does_the_next_one(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """排在书里 X 后面的新时间点，作者随后把 X 挪进别的分组：它判成采纳不了（「排在后面的那一个「X」已经不在同一层」），再往它后面排
    要拒掉、说它采纳不了（CONTROL 10-10 复打变异补的：`check()` 在提议那一刻就挡住同层不对的，`_why_broken` 那一句只有这一种走法）。"""
    first = _ask(seeded, monkeypatch, [lambda r: [_point("n1", "点名之后", parent_id="sf2", after_id="t2")]])
    n1 = _new_id(first.returns, "n1")

    # 作者把 X（t2 名册被点）挪进 sf3，排在 t3 后面：走真路由，同前端拖动那一笔。
    client = TestClient(create_app(seeded))
    moved = client.put("/time-nodes/t2/location", json={"parentId": "sf3", "orderedSiblingIds": ["t3", "t2", "t4", "t5"]})
    assert moved.status_code == 200, moved.json()

    before = len(list_items(seeded))
    after = _ask(seeded, monkeypatch, [
        lambda r: [_point("n2", "点名之后第二天", parent_id="sf2", after_id=n1)],
        lambda r: [("timeline", "read_timeline", {})],
    ])
    assert after.returns["n2"]["error"] == "invalid_target"
    assert after.returns["n2"]["message"] == (
        "after_id 填的是清单第 1 条「新时间点：点名之后」，它排在后面的那一个「名册被点」已经不在同一层，自己也采纳不了，不能再排到它后面。"
    )
    assert len(list_items(seeded)) == before
    # n1 还待定，但它落不下去了：叠加视图里不摆它。
    assert _items_by_new_id(seeded)[n1]["status"] == "pending"
    assert n1 not in [entry["id"] for entry in after.returns["timeline"]["timeline"]]


@pytest.mark.parametrize(("landing", "deleted", "why"), [
    ({"parent_id": "sf4"}, "sf4", "它放进的分组「sf4」不在了"),
    ({"parent_id": "sf2", "after_id": "t2"}, "t2", "它排在后面的那一个「t2」不在了"),
], ids=["its-folder-deleted", "its-predecessor-deleted"])
def test_a_new_point_whose_folder_or_predecessor_the_author_deleted_breaks_and_so_does_the_next_one(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, landing: dict[str, str], deleted: str, why: str,
) -> None:
    """同上一条，作者那一笔换成删：新时间点放进的分组、排在它前面的那一个，作者随后删掉了（`_why_broken` 另两句，同一次补的）。"""
    first = _ask(seeded, monkeypatch, [lambda r: [_point("n1", "点名之后", **landing)]])
    n1 = _new_id(first.returns, "n1")
    client = TestClient(create_app(seeded))
    assert client.delete(f"/time-nodes/{deleted}").status_code == 200

    before = len(list_items(seeded))
    # 下一个排在 n1 后面、和 n1 同一层（分组删了就是最上层）。
    layer = None if deleted == landing["parent_id"] else landing["parent_id"]
    after = _ask(seeded, monkeypatch, [lambda r: [_point("n2", "点名之后第二天", parent_id=layer, after_id=n1)]])
    assert after.returns["n2"]["error"] == "invalid_target"
    assert after.returns["n2"]["message"] == (
        f"after_id 填的是清单第 1 条「新时间点：点名之后」，{why}，自己也采纳不了，不能再排到它后面。"
    )
    assert len(list_items(seeded)) == before
