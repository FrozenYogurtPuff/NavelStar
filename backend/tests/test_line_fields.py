"""自定义模板的结构化字段——故事线那一侧（作者 2026-10-10，派单 C2 第二版 B 步，spec-c2-field-templates「三、故事线」）。

作者原话（节选）：「情绪折线也是体现在当前故事计划的线中的，可以给每条线设置一个添加自定义模板的功能（类似设定卡分类那样），在自定义模板中
提供作用、方向等字段，可供 ai 和用户设置参考」；「故事计划线添加线作用的描述用来参考」；故事线节点的字段**不涉及时间**。

- 线：作用描述、节点模板读写（`GET /work` 带上）；套预设 = 照预设铸新 id；
- 节点：字段值按字段 id 存、不随时间；只改给了的那几格，空值清掉；选项外的拒；
- 改模板不悄悄丢值：改名不动值，删有值的字段 / 选项先确认（409 带节点数），确认了一个事务清掉；
- AI：`list_story_lines` 带描述和模板，`read_plan_node` 带值；`propose_story_line` 的 add 带 description / template、
  set_template / set_description（`story_line.settings`，删有值的字段提议里带数）；`propose_plan_node` 的 add 带 fields、set_fields；
  挂在待定新线上的节点按那条待定线的模板校验；选项外的拒、回话列合法选项；`propose_relation` add 带 fields；
- 采纳记录 `storyLineSettings`、`planNodeFields` 的 values、`storyLineRemove` 新形状；
- 判据那一条（一轮里提套「情绪折线」的新线 + 三个带方向 / 作用的节点 → 采纳 → 作者改一个节点方向 → 下一轮 AI 读回改后的值）走真入口。
"""
from __future__ import annotations

import json
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient
from pydantic_ai.models.function import DeltaToolCall, FunctionModel

import backend.agent as agent_module
from backend import field_templates
from backend.app import create_app
from backend.change_set import list_items
from backend.context_list import build_context_list
from backend.storage import load_work
from backend.tests.conftest import run_agui_dispatch

REPO_ROOT = Path(__file__).resolve().parents[2]


def u(n: int) -> str:
    """测试里的 ULID（只用数字，Crockford 字母表里都有）。"""
    return f"01JC2B{n:020d}"


DIRECTION, ROLE, NOTE, TAGS = u(1), u(2), u(3), u(4)
UP, DOWN, FLAT = u(11), u(12), u(13)
SETUP, TWIST, PAYOFF = u(21), u(22), u(23)
TAG_A, TAG_B = u(31), u(32)


def _line_fields() -> list[dict[str, Any]]:
    """主线（l1）的节点模板：方向（单选）、作用（单选）、备注（任意值）、标签（多选）。"""
    return [
        {"id": DIRECTION, "name": "方向", "type": "single", "options": [
            {"id": UP, "label": "↗ 上行"}, {"id": DOWN, "label": "↘ 下行"}, {"id": FLAT, "label": "→ 平"},
        ]},
        {"id": ROLE, "name": "作用", "type": "single", "options": [
            {"id": SETUP, "label": "铺垫"}, {"id": TWIST, "label": "转折"}, {"id": PAYOFF, "label": "爽点"},
        ]},
        {"id": NOTE, "name": "备注", "type": "text", "options": []},
        {"id": TAGS, "name": "标签", "type": "multi", "options": [{"id": TAG_A, "label": "甲"}, {"id": TAG_B, "label": "乙"}]},
    ]


def _line(client: TestClient, line_id: str) -> dict[str, Any]:
    return next(line for line in client.get("/work").json()["lines"] if line["id"] == line_id)


def _node(client: TestClient, node_id: str) -> dict[str, Any]:
    return next(node for node in client.get("/work").json()["nodes"] if node["id"] == node_id)


def _package(client: TestClient) -> Path:
    return Path(cast(Any, client.app).state.default_package)


@pytest.fixture
def client(seeded: Path) -> TestClient:
    return TestClient(create_app(seeded))


@pytest.fixture
def mainline(client: TestClient) -> TestClient:
    """主线（l1）写好作用描述、套上上面那份模板；n1 下行 + 铺垫 + 备注、n3 上行 + 标签甲乙、n6 只有方向下行。"""
    response = client.patch("/story-lines/l1", json={"description": "期待账：记每个期待的埋和兑现", "fields": _line_fields()})
    assert response.status_code == 200, response.text
    for node_id, values in (
        ("n1", {DIRECTION: DOWN, ROLE: SETUP, NOTE: "沈砚入司"}),
        ("n3", {DIRECTION: UP, TAGS: [TAG_B, TAG_A]}),
        ("n6", {DIRECTION: DOWN}),
    ):
        response = client.patch(f"/plan-nodes/{node_id}", json={"fieldValues": values})
        assert response.status_code == 200, response.text
    return client


# ---------------------------------------------------------------------------
# 线：作用描述、节点模板
# ---------------------------------------------------------------------------


def test_description_and_template_round_trip_through_work(mainline: TestClient) -> None:
    line = _line(mainline, "l1")
    assert line["description"] == "期待账：记每个期待的埋和兑现"
    assert line["fields"] == _line_fields()
    # 别的线照旧是空的。
    assert (_line(mainline, "l2")["description"], _line(mainline, "l2")["fields"]) == ("", [])


def test_a_new_line_can_carry_its_description_and_template(client: TestClient) -> None:
    response = client.post("/story-lines", json={
        "id": u(900), "position": 2, "title": "情绪线", "color": "#5b8def", "description": "情绪的起落", "fields": _line_fields()[:2],
    })
    assert response.status_code == 200, response.text
    line = _line(client, u(900))
    assert (line["description"], line["fields"]) == ("情绪的起落", _line_fields()[:2])


def test_a_field_id_cannot_be_shared_with_another_line_or_a_category(mainline: TestClient) -> None:
    taken = [_line_fields()[0]]
    assert mainline.patch("/story-lines/l2", json={"fields": taken}).status_code == 422
    person = next(row for row in mainline.get("/card-categories").json()["cardCategories"] if row["name"] == "人物")
    assert mainline.patch(f"/card-categories/{person['id']}", json={"fields": taken}).status_code == 422
    assert _line(mainline, "l2")["fields"] == []


def test_a_field_cannot_change_its_type(mainline: TestClient) -> None:
    fields = _line_fields()
    fields[2] = {**fields[2], "type": "multi", "options": [{"id": u(99), "label": "x"}]}
    response = mainline.patch("/story-lines/l1", json={"fields": fields})
    assert response.status_code == 422
    assert _line(mainline, "l1")["fields"] == _line_fields()


# ---------------------------------------------------------------------------
# 节点：字段值不随时间、只改给了的几格、选项外的拒
# ---------------------------------------------------------------------------


def test_node_values_are_stored_by_field_id_and_multi_keeps_option_order(mainline: TestClient) -> None:
    assert _node(mainline, "n1")["fieldValues"] == {DIRECTION: DOWN, ROLE: SETUP, NOTE: "沈砚入司"}
    assert _node(mainline, "n3")["fieldValues"] == {DIRECTION: UP, TAGS: [TAG_A, TAG_B]}
    # 没填的节点没有键。
    assert _node(mainline, "n2")["fieldValues"] == {}


def test_a_patch_changes_only_the_cells_it_names_and_an_empty_value_clears_one(mainline: TestClient) -> None:
    response = mainline.patch("/plan-nodes/n1", json={"fieldValues": {DIRECTION: UP, NOTE: ""}})
    assert response.status_code == 200, response.text
    assert _node(mainline, "n1")["fieldValues"] == {DIRECTION: UP, ROLE: SETUP}
    # 改标题不碰字段值。
    assert mainline.patch("/plan-nodes/n1", json={"title": "沈砚入巡夜司（改）"}).status_code == 200
    assert _node(mainline, "n1")["fieldValues"] == {DIRECTION: UP, ROLE: SETUP}


@pytest.mark.parametrize(("values", "why"), [
    ({DIRECTION: u(77)}, "单选给了选项外的 id"),
    ({DIRECTION: "↘ 下行"}, "给的是选项文字不是 id"),
    ({TAGS: [TAG_A, u(77)]}, "多选里有选项外的"),
    ({TAGS: [TAG_A, TAG_A]}, "多选重复"),
    ({NOTE: ["x"]}, "任意值给了数组"),
    ({u(78): "x"}, "字段不在这条线的模板里"),
])
def test_a_value_outside_the_template_is_refused(mainline: TestClient, values: dict[str, Any], why: str) -> None:
    response = mainline.patch("/plan-nodes/n1", json={"fieldValues": values})
    assert response.status_code == 422, why
    assert _node(mainline, "n1")["fieldValues"] == {DIRECTION: DOWN, ROLE: SETUP, NOTE: "沈砚入司"}


def test_a_node_on_a_line_without_a_template_takes_no_values(mainline: TestClient) -> None:
    assert mainline.patch("/plan-nodes/n5", json={"fieldValues": {DIRECTION: DOWN}}).status_code == 422


def test_a_new_node_can_carry_its_values_and_empty_ones_are_not_stored(mainline: TestClient) -> None:
    response = mainline.post("/plan-nodes", json={
        "id": u(901), "lineId": "l1", "parentId": None, "position": 0, "title": "开篇", "fieldValues": {DIRECTION: FLAT, NOTE: "", TAGS: []},
    })
    assert response.status_code == 200, response.text
    assert _node(mainline, u(901))["fieldValues"] == {DIRECTION: FLAT}
    refused = mainline.post("/plan-nodes", json={
        "id": u(902), "lineId": "l1", "parentId": None, "position": 0, "title": "开篇二", "fieldValues": {DIRECTION: u(77)},
    })
    assert refused.status_code == 422
    assert not any(node["id"] == u(902) for node in mainline.get("/work").json()["nodes"])


def test_values_ride_along_when_a_node_is_moved_and_stay_hidden_on_a_line_without_those_fields(mainline: TestClient) -> None:
    """挪到别的线上：值按字段 id 留着（不在那条线的模板里，读的人不显示），挪回来还在——同卡换分类「留着不删」。"""
    assert mainline.post("/plan-nodes/n6/move", json={"lineId": "l2", "parentId": None, "afterId": None}).status_code == 200
    assert _node(mainline, "n6")["fieldValues"] == {DIRECTION: DOWN}
    assert mainline.post("/plan-nodes/n6/move", json={"lineId": "l1", "parentId": None, "afterId": "n3"}).status_code == 200
    assert _node(mainline, "n6")["fieldValues"] == {DIRECTION: DOWN}


def test_a_removed_node_comes_back_from_its_tombstone_with_its_values(mainline: TestClient) -> None:
    deleted = mainline.delete("/plan-nodes/n1", params={"tombstone": 1})
    assert deleted.status_code == 200, deleted.text
    restored = mainline.post(f"/tombstones/{deleted.json()['tombstoneId']}/restore")
    assert restored.status_code == 200, restored.text
    assert _node(mainline, "n1")["fieldValues"] == {DIRECTION: DOWN, ROLE: SETUP, NOTE: "沈砚入司"}


# ---------------------------------------------------------------------------
# 改模板不悄悄丢值
# ---------------------------------------------------------------------------


def test_renaming_a_field_or_an_option_keeps_every_value(mainline: TestClient) -> None:
    fields = _line_fields()
    fields[0] = {**fields[0], "name": "走向", "options": [{**option, "label": option["label"] + "！"} for option in fields[0]["options"]]}
    assert mainline.patch("/story-lines/l1", json={"fields": fields}).status_code == 200
    assert _node(mainline, "n1")["fieldValues"][DIRECTION] == DOWN
    assert _node(mainline, "n3")["fieldValues"][DIRECTION] == UP


def test_deleting_a_field_with_values_needs_confirmation_with_the_right_count(mainline: TestClient) -> None:
    without_direction = _line_fields()[1:]
    impact = mainline.post("/story-lines/l1/fields-impact", json={"fields": without_direction})
    assert impact.status_code == 200, impact.text
    assert impact.json() == {"nodes": 3, "fields": [{"id": DIRECTION, "name": "方向", "nodes": 3}], "options": []}

    refused = mainline.patch("/story-lines/l1", json={"fields": without_direction})
    assert refused.status_code == 409
    assert refused.json()["error"] == "field_values_would_drop"
    assert refused.json()["impact"] == impact.json()
    # 没确认：模板、值一格不动。
    assert _line(mainline, "l1")["fields"] == _line_fields()
    assert _node(mainline, "n6")["fieldValues"] == {DIRECTION: DOWN}

    confirmed = mainline.patch("/story-lines/l1", json={"fields": without_direction, "dropValues": True})
    assert confirmed.status_code == 200, confirmed.text
    assert _node(mainline, "n1")["fieldValues"] == {ROLE: SETUP, NOTE: "沈砚入司"}
    assert _node(mainline, "n3")["fieldValues"] == {TAGS: [TAG_A, TAG_B]}
    assert _node(mainline, "n6")["fieldValues"] == {}


def test_deleting_options_clears_only_those_values(mainline: TestClient) -> None:
    fields = _line_fields()
    fields[0] = {**fields[0], "options": [option for option in fields[0]["options"] if option["id"] != DOWN]}
    fields[3] = {**fields[3], "options": [option for option in fields[3]["options"] if option["id"] != TAG_B]}
    impact = mainline.post("/story-lines/l1/fields-impact", json={"fields": fields}).json()
    assert impact == {"nodes": 3, "fields": [], "options": [
        {"fieldId": DIRECTION, "fieldName": "方向", "optionId": DOWN, "label": "↘ 下行", "nodes": 2},
        {"fieldId": TAGS, "fieldName": "标签", "optionId": TAG_B, "label": "乙", "nodes": 1},
    ]}
    assert mainline.patch("/story-lines/l1", json={"fields": fields}).status_code == 409
    assert mainline.patch("/story-lines/l1", json={"fields": fields, "dropValues": True}).status_code == 200
    assert _node(mainline, "n1")["fieldValues"] == {ROLE: SETUP, NOTE: "沈砚入司"}
    assert _node(mainline, "n3")["fieldValues"] == {DIRECTION: UP, TAGS: [TAG_A]}
    assert _node(mainline, "n6")["fieldValues"] == {}


def test_removing_a_field_nobody_filled_needs_no_confirmation(mainline: TestClient) -> None:
    fields = [field for field in _line_fields() if field["id"] != ROLE] + [{"id": u(5), "name": "新格", "type": "text", "options": []}]
    mainline.patch("/plan-nodes/n1", json={"fieldValues": {ROLE: None}})
    assert mainline.post("/story-lines/l1/fields-impact", json={"fields": fields}).json() == {"nodes": 0, "fields": [], "options": []}
    assert mainline.patch("/story-lines/l1", json={"fields": fields}).status_code == 200


def test_counting_the_impact_writes_nothing(mainline: TestClient) -> None:
    before = mainline.get("/work").json()["revision"]
    mainline.post("/story-lines/l1/fields-impact", json={"fields": []})
    assert mainline.get("/work").json()["revision"] == before


# ---------------------------------------------------------------------------
# 预设
# ---------------------------------------------------------------------------


def test_presets_match_the_contract_and_the_dispatch_word_for_word() -> None:
    """预设的选项文字和派单第二版逐字相等（合同 `contracts/field-template-presets.json`）；「爽点」在、「爆点」不在。"""
    contract = json.loads((REPO_ROOT / "contracts/field-template-presets.json").read_text(encoding="utf-8"))
    assert contract["presets"] == field_templates.PRESETS
    emotion = next(preset for preset in contract["presets"] if preset["name"] == "情绪折线")
    assert emotion["fields"] == [
        {"name": "方向", "type": "single", "options": ["↗ 上行", "↘ 下行", "→ 平"]},
        {"name": "作用", "type": "single", "options": ["铺垫", "悬念", "冲突", "转折", "爽点", "反应", "收获", "余韵", "日常", "过渡", "钩子"]},
    ]
    text = json.dumps(contract["presets"], ensure_ascii=False)
    assert "爽点" in text and "爆点" not in text


def test_minting_a_preset_gives_fresh_ids_every_time() -> None:
    first = field_templates.template_from_names("情绪折线")
    second = field_templates.template_from_names("情绪折线")
    assert [field["name"] for field in first] == ["方向", "作用"]
    assert [option["label"] for option in first[0]["options"]] == ["↗ 上行", "↘ 下行", "→ 平"]
    ids = lambda fields: {field["id"] for field in fields} | {option["id"] for field in fields for option in field["options"]}
    assert not ids(first) & ids(second)


def test_restating_a_template_keeps_same_name_same_type_fields_and_option_ids() -> None:
    current = _line_fields()
    restated = field_templates.template_from_names([
        {"name": "方向", "type": "single", "options": ["↗ 上行", "↘ 下行", "→ 平", "↺ 反复"]},
        {"name": "作用", "type": "multi", "options": ["铺垫"]},
        {"name": "备注", "type": "text", "options": []},
    ], current)
    assert restated[0]["id"] == DIRECTION
    assert [option["id"] for option in restated[0]["options"][:3]] == [UP, DOWN, FLAT]
    assert restated[0]["options"][3]["id"] not in {UP, DOWN, FLAT}
    # 同名不同类型 = 删了重建（新 id）。
    assert restated[1]["id"] != ROLE
    assert restated[2]["id"] == NOTE


@pytest.mark.parametrize(("spec", "words"), [
    ("情绪曲线", ["没有叫「情绪曲线」的预设", "情绪折线（方向（单选：↗ 上行 / ↘ 下行 / → 平）"]),
    ([{"name": "方向", "type": "单选", "options": []}], ["至少要给一个选项"]),
    ([{"name": "方向", "type": "enum", "options": ["a"]}], ["type 要写 text"]),
    ([{"name": "方向", "type": "text", "options": ["a"]}], ["没有选项"]),
    ([{"name": "方向", "type": "single", "options": ["a", "a"]}], ["选项文字重复"]),
    ([{"name": "方向", "type": "text"}, {"name": " 方向 ", "type": "text"}], ["字段名「方向」重复"]),
    (3, ["template 要给预设名"]),
])
def test_a_bad_template_from_the_model_is_refused_with_a_sentence_it_can_follow(spec: Any, words: list[str]) -> None:
    with pytest.raises(field_templates.NamedValuesError) as caught:
        field_templates.template_from_names(spec)
    for word in words:
        assert word in str(caught.value)


# ---------------------------------------------------------------------------
# AI：读、提议、走真入口
# ---------------------------------------------------------------------------


def _scripted(rounds: list[list[tuple[str, dict[str, Any]]]], returns: list[Any]) -> FunctionModel:
    """每一次模型回复先按顺序发 `rounds` 里的一组调用（同一组并发），全发完了说一句话收尾；工具回包按先后收进 `returns`。"""
    turn = 0
    earlier = 0

    async def stream(messages: Any, _info: Any) -> AsyncIterator[Any]:
        nonlocal turn, earlier
        turn += 1
        seen = [part.content for message in messages for part in getattr(message, "parts", []) if getattr(part, "part_kind", None) == "tool-return"]
        if turn == 1:
            # 同一条对话前几次跑的回包也在历史里：只收这一次的。
            earlier = len(seen)
        returns[:] = seen[earlier:]
        if turn <= len(rounds):
            yield {index: DeltaToolCall(name=name, json_args=json.dumps(args, ensure_ascii=False), tool_call_id=f"call-{turn}-{index}")
                   for index, (name, args) in enumerate(rounds[turn - 1])}
            return
        yield "记好了"

    return FunctionModel(stream_function=stream)


def _dispatch(
    package: Path, monkeypatch: pytest.MonkeyPatch, thread: str, *rounds: list[tuple[str, dict[str, Any]]], run: str = "run",
) -> list[Any]:
    returns: list[Any] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _scripted(list(rounds), returns))
    status, stream = run_agui_dispatch(package, thread, f"{thread}-{run}", "按模板搭计划", now_time_id="t4")
    assert status == 200 and "RUN_ERROR" not in stream
    return returns


def test_list_story_lines_carries_description_template_and_top_node_values(mainline: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    returns = _dispatch(_package(mainline), monkeypatch, "list", [("list_story_lines", {})])
    main, old_case = returns[0]["lines"]
    assert main["description"] == "期待账：记每个期待的埋和兑现"
    assert main["template"] == [
        {"name": "方向", "type": "single", "options": ["↗ 上行", "↘ 下行", "→ 平"]},
        {"name": "作用", "type": "single", "options": ["铺垫", "转折", "爽点"]},
        {"name": "备注", "type": "text", "options": []},
        {"name": "标签", "type": "multi", "options": ["甲", "乙"]},
    ]
    first = main["top_nodes"][0]
    assert first["id"] == "n1"
    assert first["fields"] == {"方向": "↘ 下行", "作用": "铺垫", "备注": "沈砚入司", "标签": []}
    # 没模板的线：描述空、模板空，节点不带 fields。
    assert (old_case["description"], old_case["template"]) == ("", [])
    assert all("fields" not in node for node in old_case["top_nodes"])


def test_read_plan_node_carries_its_values_by_name(mainline: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    returns = _dispatch(_package(mainline), monkeypatch, "read", [("read_plan_node", {"title_or_id": "n3"})])
    node = returns[0]
    assert node["fields"] == {"方向": "↗ 上行", "作用": None, "备注": "", "标签": ["甲", "乙"]}
    assert node["story_line"]["description"] == "期待账：记每个期待的埋和兑现"
    assert node["story_line"]["template"][0] == {"name": "方向", "type": "single", "options": ["↗ 上行", "↘ 下行", "→ 平"]}
    assert "fields" not in node["story_line"]


def test_the_criterion_round_a_new_emotion_line_with_three_nodes_then_the_author_turns_one(
    client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """判据（spec 四 · 线）：一轮里提一条套「情绪折线」预设的新故事线 + 线上三个带方向 / 作用的节点 → 作者采纳（照前端那样先写后记）→
    作者改一个节点的方向 → 下一轮 AI 读回改后的值。"""
    package = _package(client)
    first = _dispatch(package, monkeypatch, "criterion", [
        ("propose_story_line", {"action": "add", "title": "情绪线", "description": "这一卷的情绪起落", "template": "情绪折线", "rationale": "先搭线"}),
    ])
    line_id = first[0]["item"]["payload"]["id"]
    assert "方向（单选：↗ 上行 / ↘ 下行 / → 平）" in first[0]["message"]
    # 同一轮里第二次回复：三个节点挂在待定的新线上，带方向 / 作用（按待定线提议里套好的模板校验）。
    nodes = [("超市里的九条怜", "↘ 下行", "铺垫"), ("天台对峙", "↗ 上行", "冲突"), ("雨夜收尾", "→ 平", "余韵")]
    _dispatch(package, monkeypatch, "criterion", [
        ("propose_plan_node", {"action": "add", "line_id": line_id, "title": title, "body": "这一段的安排", "fields": {"方向": direction, "作用": role}, "rationale": "排节点"})
        for title, direction, role in nodes[:1]
    ], [
        ("propose_plan_node", {"action": "add", "line_id": line_id, "title": title, "body": "这一段的安排", "fields": {"方向": direction, "作用": role}, "rationale": "排节点"})
        for title, direction, role in nodes[1:]
    ], run="run2")
    items = list_items(package)
    line_item = next(item for item in items if item["kind"] == "story_line.add")
    fields = line_item["payload"]["fields"]
    label_ids = {(field["name"], option["label"]): option["id"] for field in fields for option in field["options"]}
    node_items = [item for item in items if item["kind"] == "plan.node.add"]
    assert [item["payload"]["values"] for item in node_items] == [
        {fields[0]["id"]: label_ids[("方向", direction)], fields[1]["id"]: label_ids[("作用", role)]} for _, direction, role in nodes
    ]

    # 作者采纳：前端先写（建线连模板、建节点连值），再记采纳。
    line = line_item["payload"]
    assert client.post("/story-lines", json={
        "id": line["id"], "position": 2, "title": line["title"], "color": line["color"], "description": line["description"], "fields": line["fields"],
    }).status_code == 200
    adopted = client.patch(f"/change-items/{line_item['id']}/status", json={"status": "adopted", "application": {
        "kind": "storyLineAdd", "lineId": line["id"], "afterId": None, "title": line["title"], "color": line["color"],
    }})
    assert adopted.status_code == 200, adopted.text
    for position, item in enumerate(node_items):
        payload, target = item["payload"], item["target"]
        assert client.post("/plan-nodes", json={
            "id": payload["id"], "lineId": target["line_id"], "parentId": target["parent_id"], "position": position,
            "title": payload["title"], "body": payload["body"], "fieldValues": payload["values"],
        }).status_code == 200
    # 作者把第一个节点的方向改成上行。
    first_node = node_items[0]["payload"]["id"]
    assert client.patch(f"/plan-nodes/{first_node}", json={"fieldValues": {fields[0]["id"]: label_ids[("方向", "↗ 上行")]}}).status_code == 200

    later = _dispatch(package, monkeypatch, "next-round", [("read_plan_node", {"title_or_id": first_node})])
    assert later[0]["fields"] == {"方向": "↗ 上行", "作用": "铺垫"}


def test_a_node_on_a_pending_line_is_checked_against_that_lines_template(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    """挂在待定新线上的节点，按那条待定线提议里的模板校验：选项外的拒、回话列这条线的合法选项（逐字）；没模板的待定线一格都填不了。"""
    package = _package(client)
    returns = _dispatch(package, monkeypatch, "pending", [
        ("propose_story_line", {"action": "add", "title": "期待线", "template": "期待账", "rationale": "r"}),
        ("propose_story_line", {"action": "add", "title": "空模板线", "rationale": "r"}),
    ])
    with_template, bare = (result["item"]["payload"]["id"] for result in returns)
    returns = _dispatch(package, monkeypatch, "pending", [
        ("propose_plan_node", {"action": "add", "line_id": with_template, "title": "埋", "body": "这一段的安排", "fields": {"阶段": "收尾"}, "rationale": "r"}),
        ("propose_plan_node", {"action": "add", "line_id": with_template, "title": "埋二", "body": "这一段的安排", "fields": {"方向": "↘ 下行"}, "rationale": "r"}),
        ("propose_plan_node", {"action": "add", "line_id": bare, "title": "空", "body": "这一段的安排", "fields": {"阶段": "埋"}, "rationale": "r"}),
        ("propose_plan_node", {"action": "add", "line_id": with_template, "title": "好的", "body": "这一段的安排", "fields": {"阶段": "埋", "期待卡": "3.10 对症之药"}, "rationale": "r"}),
    ], run="run2")
    outside, unknown, bare_refused, good = returns
    assert outside["error"] == "invalid_target"
    assert "「收尾」不在选项里" in outside["message"] and "埋 / 加码 / 兑现" in outside["message"]
    assert "故事线「期待线」的字段：类型（单选：确定 / 悬念）、期待卡（任意值）、阶段（单选：埋 / 加码 / 兑现）、尺度（单选：短线 / 长线）" in outside["message"]
    assert unknown["error"] == "invalid_target" and "没有「方向」这个字段" in unknown["message"]
    assert bare_refused["error"] == "invalid_target" and "没有节点模板" in bare_refused["message"]
    assert "error" not in good
    # 两轮各一份清单，跨清单的先后不定：只数各几条。
    assert sorted(item["kind"] for item in list_items(package)) == ["plan.node.add", "story_line.add", "story_line.add"]


def test_set_fields_on_a_book_node_records_ids_and_refuses_an_outside_choice(mainline: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    package = _package(mainline)
    returns = _dispatch(package, monkeypatch, "set", [
        ("propose_plan_node", {"action": "set_fields", "id": "n1", "fields": {"方向": "↺ 反复"}, "rationale": "r"}),
        ("propose_plan_node", {"action": "set_fields", "id": "n1", "fields": {"方向": "↘ 下行"}, "rationale": "r"}),
        ("propose_plan_node", {"action": "set_fields", "id": "n1", "fields": {"方向": "↗ 上行", "备注": None, "标签": ["乙"]}, "rationale": "r"}),
    ])
    outside, same, good = returns
    assert outside["error"] == "invalid_target"
    assert "「↺ 反复」不在选项里，只能从这几个里选一个：↗ 上行 / ↘ 下行 / → 平" in outside["message"]
    assert same["error"] == "invalid_target" and "没有要改的" in same["message"]
    item = good["item"]
    assert (item["kind"], item["target"]) == ("plan.node.fields", {"id": "n1"})
    assert item["payload"] == {"values": {DIRECTION: UP, NOTE: "", TAGS: [TAG_B]}}
    assert item["base"]["values"] == {DIRECTION: DOWN, ROLE: SETUP, NOTE: "沈砚入司"}
    # 叠加视图：同一条对话里读回来就是提过之后的样子。
    read = _dispatch(package, monkeypatch, "set", [("read_plan_node", {"title_or_id": "n1"})], run="run2")
    assert read[0]["fields"] == {"方向": "↗ 上行", "作用": "铺垫", "备注": "", "标签": ["乙"]}


def test_set_template_keeps_restated_fields_and_counts_what_it_would_clear(mainline: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    package = _package(mainline)
    returns = _dispatch(package, monkeypatch, "template", [
        ("propose_story_line", {"action": "set_template", "id": "l1", "template": [
            {"name": "方向", "type": "single", "options": ["↗ 上行", "→ 平"]},
            {"name": "作用", "type": "single", "options": ["铺垫", "转折", "爽点"]},
        ], "rationale": "精简"}),
    ])
    item = returns[0]["item"]
    assert item["kind"] == "story_line.settings" and item["target"] == {"id": "l1"}
    fields = item["payload"]["fields"]
    assert set(item["payload"]) == {"fields"}
    assert [field["id"] for field in fields] == [DIRECTION, ROLE]
    assert [option["id"] for option in fields[0]["options"]] == [UP, FLAT]
    # 删掉「备注」「标签」两格、「方向」的「↘ 下行」：n1（备注、下行）、n3（标签）、n6（下行）三个节点。
    assert item["base"]["impact"] == {"nodes": 3, "fields": [
        {"id": NOTE, "name": "备注", "nodes": 1}, {"id": TAGS, "name": "标签", "nodes": 1},
    ], "options": [{"fieldId": DIRECTION, "fieldName": "方向", "optionId": DOWN, "label": "↘ 下行", "nodes": 2}]}
    assert "采纳后会清掉 3 个节点上的值" in returns[0]["message"]
    assert "「方向」的选项「↘ 下行」2 个节点" in returns[0]["message"]
    # 叠加视图：模板换了，读回来按新模板列。
    listed = _dispatch(package, monkeypatch, "template", [("list_story_lines", {})], run="run2")
    assert [field["name"] for field in listed[0]["lines"][0]["template"]] == ["方向", "作用"]


def test_set_template_with_a_preset_and_set_description(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    package = _package(client)
    returns = _dispatch(package, monkeypatch, "settings", [
        ("propose_story_line", {"action": "set_template", "id": "l2", "template": "单元故事", "rationale": "r"}),
        ("propose_story_line", {"action": "set_description", "id": "l2", "description": "  北衙旧案的来龙去脉  ", "rationale": "r"}),
        ("propose_story_line", {"action": "set_description", "id": "l1", "description": "", "rationale": "r"}),
        ("propose_story_line", {"action": "set_template", "id": "l1", "template": [], "rationale": "r"}),
    ])
    template, description, blank, unchanged = returns
    assert [field["name"] for field in template["item"]["payload"]["fields"]] == ["结构", "故事卡"]
    assert template["item"]["base"]["impact"] == {"nodes": 0, "fields": [], "options": []}
    assert description["item"]["payload"] == {"description": "北衙旧案的来龙去脉"}
    assert blank["error"] == "invalid_target"
    assert unchanged["error"] == "invalid_target" and "没有变化" in unchanged["message"]
    # 改模板和改描述是两组，不互相替代。
    items = list_items(package)
    assert len({item["variantGroup"] for item in items}) == 2


def test_relation_add_carries_field_values_by_name(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    package = _package(client)
    category = client.post("/card-categories", json={"kind": "relation", "name": "师承", "fields": [
        {"id": u(50), "name": "亲疏", "type": "single", "options": [{"id": u(51), "label": "亲"}, {"id": u(52), "label": "疏"}]},
    ]})
    assert category.status_code == 200, category.text
    returns = _dispatch(package, monkeypatch, "relation", [
        ("propose_relation", {"action": "add", "a_id": "k1", "b_id": "k5", "value": "师徒", "card_type": "师承", "fields": {"亲疏": "近"}, "rationale": "r"}),
        ("propose_relation", {"action": "add", "a_id": "k1", "b_id": "k5", "value": "师徒", "card_type": "师承", "fields": {"亲疏": "亲"}, "rationale": "r"}),
    ])
    outside, good = returns
    assert outside["error"] == "invalid_target" and "亲 / 疏" in outside["message"]
    assert good["item"]["payload"]["values"] == {u(50): u(51)}


# ---------------------------------------------------------------------------
# 采纳记录
# ---------------------------------------------------------------------------


def test_the_settings_adoption_record_must_match_the_proposal(mainline: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    package = _package(mainline)
    _dispatch(package, monkeypatch, "adopt-settings", [
        ("propose_story_line", {"action": "set_template", "id": "l1", "template": [{"name": "方向", "type": "single", "options": ["↗ 上行", "↘ 下行", "→ 平"]}], "rationale": "r"}),
    ])
    item = next(item for item in list_items(package) if item["kind"] == "story_line.settings")
    new_fields = item["payload"]["fields"]
    good = {
        "kind": "storyLineSettings", "lineId": "l1", "before": {"fields": _line_fields()}, "after": {"fields": new_fields},
        "droppedValues": {"n1": {ROLE: SETUP, NOTE: "沈砚入司"}, "n3": {TAGS: [TAG_A, TAG_B]}},
    }
    for bad in (
        {**good, "lineId": "l2"},
        {**good, "after": {"fields": _line_fields()}},
        {**good, "after": {"description": "x"}, "before": {"description": ""}},
        {**good, "droppedValues": {"n1": {ROLE: 3}}},
        {**good, "droppedValues": {"n1": {}}},
        {**good, "before": {"fields": [{"id": "x", "name": "", "type": "text", "options": []}]}},
        {key: value for key, value in good.items() if key != "droppedValues"},
    ):
        response = mainline.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": bad})
        assert response.status_code == 422, bad
    response = mainline.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": good})
    assert response.status_code == 200, response.text


def test_a_description_change_drops_no_values(mainline: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    package = _package(mainline)
    _dispatch(package, monkeypatch, "adopt-description", [
        ("propose_story_line", {"action": "set_description", "id": "l1", "description": "新的作用", "rationale": "r"}),
    ])
    item = next(item for item in list_items(package) if item["kind"] == "story_line.settings")
    base = {"kind": "storyLineSettings", "lineId": "l1", "before": {"description": "期待账：记每个期待的埋和兑现"}, "after": {"description": "新的作用"}}
    refused = mainline.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": {**base, "droppedValues": {"n1": {ROLE: SETUP}}}})
    assert refused.status_code == 422
    accepted = mainline.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": {**base, "droppedValues": {}}})
    assert accepted.status_code == 200, accepted.text


def test_the_settings_record_is_refused_once_the_line_is_gone(mainline: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    package = _package(mainline)
    _dispatch(package, monkeypatch, "gone", [
        ("propose_story_line", {"action": "set_description", "id": "l2", "description": "旧案", "rationale": "r"}),
    ])
    item = next(item for item in list_items(package) if item["kind"] == "story_line.settings")
    assert mainline.delete("/story-lines/l2").status_code == 200
    response = mainline.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": {
        "kind": "storyLineSettings", "lineId": "l2", "before": {"description": ""}, "after": {"description": "旧案"}, "droppedValues": {},
    }})
    assert response.status_code == 422
    assert "story_line_missing" in response.text


def test_the_node_values_adoption_record_must_match_the_proposal(mainline: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    package = _package(mainline)
    _dispatch(package, monkeypatch, "adopt-values", [
        ("propose_plan_node", {"action": "set_fields", "id": "n6", "fields": {"作用": "爽点"}, "rationale": "r"}),
    ])
    item = next(item for item in list_items(package) if item["kind"] == "plan.node.fields")
    good = {"kind": "planNodeFields", "planNodeId": "n6", "before": {"values": {ROLE: None}}, "after": {"values": {ROLE: PAYOFF}}}
    for bad in (
        {**good, "after": {"values": {ROLE: TWIST}}},
        {**good, "planNodeId": "n1"},
        {**good, "before": {"values": {}}, "after": {"values": {}}},
        {**good, "before": {"values": {DIRECTION: None}}},
        {**good, "after": {"values": {ROLE: 1}}},
    ):
        response = mainline.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": bad})
        assert response.status_code == 422, bad
    response = mainline.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": good})
    assert response.status_code == 200, response.text


def test_removing_a_line_records_its_settings_and_the_old_record_shape_still_counts(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    package = _package(client)
    assert client.post("/story-lines", json={
        "id": u(800), "position": 2, "title": "空线", "color": "#5b8def", "description": "备用", "fields": _line_fields()[:1],
    }).status_code == 200
    returns = _dispatch(package, monkeypatch, "remove", [("propose_story_line", {"action": "remove", "id": u(800), "rationale": "r"})])
    item = returns[0]["item"]
    assert (item["base"]["description"], item["base"]["fields"]) == ("备用", _line_fields()[:1])
    record = {"kind": "storyLineRemove", "lineId": u(800), "title": "空线", "color": "#5b8def", "position": 2}
    bad = {**record, "description": "备用", "fields": [{"id": "x"}]}
    assert client.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": bad}).status_code == 422
    good = {**record, "description": "备用", "fields": _line_fields()[:1]}
    assert client.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": good}).status_code == 200


# ---------------------------------------------------------------------------
# 上下文清单「计划」段
# ---------------------------------------------------------------------------


def test_a_plan_entry_in_the_context_list_carries_its_field_line(mainline: TestClient) -> None:
    """「计划」段的节点条目带一行字段值（`field_templates.summary_line`，模板次序、没填的不列），一行里看得出方向和作用；没填的节点不带。"""
    # c3 那一段的计划链是旧案线上的 n8：给旧案线也套一份模板、给 n8 填两格。
    assert mainline.patch("/story-lines/l2", json={"fields": [
        {"id": u(60), "name": "方向", "type": "single", "options": [{"id": u(61), "label": "↗ 上行"}, {"id": u(62), "label": "↘ 下行"}]},
        {"id": u(63), "name": "作用", "type": "single", "options": [{"id": u(64), "label": "悬念"}]},
        {"id": u(65), "name": "备注", "type": "text", "options": []},
    ]}).status_code == 200
    focus = {"at": {"chapterId": "c3", "beatId": None}, "selection": ""}

    def plan_details() -> dict[str, dict[str, Any]]:
        listing = build_context_list(load_work(_package(mainline)), focus, "t3")
        plan = next(section for section in listing["sections"] if section["id"] == "plan")
        return {entry["detail"]["nodeId"]: entry["detail"] for entry in plan["entries"] if entry["detail"]["kind"] == "plan"}

    assert "fields" not in plan_details()["n8"]
    assert mainline.patch("/plan-nodes/n8", json={"fieldValues": {u(60): u(62), u(63): u(64)}}).status_code == 200
    assert plan_details()["n8"]["fields"] == "方向：↘ 下行；作用：悬念"
