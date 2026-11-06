"""设定字段清值（单子 order-be-fields，EXP-BATCH3 单 11 · T8 / T9 + EXP-BATCH4 P2 后端那一半）。走真路由、真读库，样例书。

一（T8）：删掉一个选项、作者确认「一起清掉」以后，~~那个时间点那一行被删、那一刻起读回更早的值~~——时间点那一行写成空值，读到的是空。
二（T9）：删分类之前，后端给确认框要的数：几张卡会变成未分类、其中几张卡上的几格值会一起清掉。
三（P2）：AI 改节点模板 / 分类字段表那一条，作者之后又填了值：后端那道 409 谁按都拦得住；卡上那一句要的数照现在的书现算（fields-impact 那一路）；
AI / 替身那只手不替作者带 dropValues，报 needs_author 时回给模型的那一句说清「会清掉作者填过的值」。

这里的句子、数都写死，不读合同（合同那一份是 test_field_drop_contract.py）。
"""
from __future__ import annotations

import json
import sqlite3
import threading
import time
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient

import backend.agent as agent_module
from backend import agent_tools, ai_decisions
from backend.adopt import NEEDS_AUTHOR
from backend.app import create_app
from backend.change_set import get_item
from backend.projection import field_values_at
from backend.storage import load_work


def u(n: int) -> str:
    return f"01JD3F{n:020d}"


REALM, FACTION, TAGS, NOTE = u(1), u(2), u(3), u(4)
JINDAN, YUANYING = u(11), u(12)
ZHENG, FAN = u(21), u(22)
JIAN, MO = u(31), u(32)
CARD, OTHER, LEFT = u(100), u(101), u(102)
DIRECTION, UP, DOWN = u(201), u(211), u(212)
THREAD = "work~01FIELDDROP0000000000000001"


def _fields() -> list[dict[str, Any]]:
    return [
        {"id": REALM, "name": "境界", "type": "single", "options": [{"id": JINDAN, "label": "金丹"}, {"id": YUANYING, "label": "元婴"}]},
        {"id": FACTION, "name": "阵营", "type": "single", "options": [{"id": ZHENG, "label": "正派"}, {"id": FAN, "label": "反派"}]},
        {"id": TAGS, "name": "标签", "type": "multi", "options": [{"id": JIAN, "label": "剑修"}, {"id": MO, "label": "魔修"}]},
        {"id": NOTE, "name": "备注", "type": "text", "options": []},
    ]


def _category(client: TestClient, name: str = "人物") -> dict[str, Any]:
    return next(row for row in client.get("/card-categories").json()["cardCategories"] if row["kind"] == "concept" and row["name"] == name)


def _card(client: TestClient, card_id: str) -> dict[str, Any]:
    return next(item for item in client.get("/work").json()["concepts"] if item["id"] == card_id)


def _package(client: TestClient) -> Path:
    return Path(cast(Any, client.app).state.default_package)


def _at(client: TestClient, card_id: str, time_id: str | None) -> dict[str, Any]:
    work = load_work(_package(client))
    card = next(item for item in work["concepts"] if item["id"] == card_id)
    return field_values_at(work, card, _fields(), time_id)


def _put(client: TestClient, card_id: str, time_id: str | None, values: dict[str, Any]) -> None:
    body: dict[str, Any] = {"values": values}
    if time_id is not None:
        body["timePointId"] = time_id
    response = client.put(f"/cards/concept/{card_id}/field-values", json=body)
    assert response.status_code == 200, response.text


def _without_option(field_id: str, option_id: str) -> list[dict[str, Any]]:
    fields = _fields()
    for field in fields:
        if field["id"] == field_id:
            field["options"] = [option for option in field["options"] if option["id"] != option_id]
    return fields


def _dump(package: Path) -> list[str]:
    conn = sqlite3.connect(package / "work.sqlite3")
    try:
        return [str(row) for table in ("card_field_value", "card_category", "plan_node", "story_line")
                for row in conn.execute(f"SELECT * FROM {table} ORDER BY rowid")]
    finally:
        conn.close()


@pytest.fixture
def client(seeded: Path) -> TestClient:
    return TestClient(create_app(seeded))


@pytest.fixture
def people(client: TestClient) -> TestClient:
    """「人物」分类：境界（单选：金丹 / 元婴）、阵营（单选）、标签（多选：剑修 / 魔修）、备注（任意值）。沈砚：最初境界金丹、标签剑修，t5 起
    境界元婴、标签魔修，t3 起标签剑修 + 魔修。"""
    category = _category(client)
    assert client.patch(f"/card-categories/{category['id']}", json={"fields": _fields()}).status_code == 200
    created = client.post("/concepts", json={"id": CARD, "title": "沈砚", "type": "人物", "fieldValues": {REALM: JINDAN, TAGS: [JIAN]}})
    assert created.status_code == 200, created.text
    _put(client, CARD, "t3", {TAGS: [JIAN, MO]})
    _put(client, CARD, "t5", {REALM: YUANYING, TAGS: [MO]})
    return client


# —— 一：删选项不回退成更早的值 ——


def test_removing_a_single_choice_option_clears_that_moment_instead_of_falling_back(people: TestClient) -> None:
    assert _at(people, CARD, "t5")[REALM] == YUANYING
    category = _category(people)
    response = people.patch(f"/card-categories/{category['id']}", json={"fields": _without_option(REALM, YUANYING), "dropValues": True})
    assert response.status_code == 200, response.text
    # 变异点：照旧删掉 t5 那一行，t5 起读回最初的「金丹」。
    assert _card(people, CARD)["fieldValues"][REALM] == {"": JINDAN, "t5": None}
    assert _at(people, CARD, "t5")[REALM] is None
    assert _at(people, CARD, "t4")[REALM] == JINDAN


def test_removing_a_multi_choice_option_empties_the_moment_that_only_had_it_and_trims_the_others(people: TestClient) -> None:
    category = _category(people)
    response = people.patch(f"/card-categories/{category['id']}", json={"fields": _without_option(TAGS, MO), "dropValues": True})
    assert response.status_code == 200, response.text
    assert _card(people, CARD)["fieldValues"][TAGS] == {"": [JIAN], "t3": [JIAN], "t5": []}
    assert _at(people, CARD, "t5")[TAGS] == []
    assert _at(people, CARD, "t3")[TAGS] == [JIAN]


def test_removing_the_option_held_by_the_first_value_still_deletes_that_row(people: TestClient) -> None:
    category = _category(people)
    response = people.patch(f"/card-categories/{category['id']}", json={"fields": _without_option(REALM, JINDAN), "dropValues": True})
    assert response.status_code == 200, response.text
    assert _card(people, CARD)["fieldValues"][REALM] == {"t5": YUANYING}
    assert _at(people, CARD, None)[REALM] is None


# —— 二：删分类之前给数 ——


def test_the_delete_impact_counts_cards_cells_and_fields_of_the_cards_using_the_category(people: TestClient) -> None:
    assert people.post("/concepts", json={"id": OTHER, "title": "林七", "type": "人物"}).status_code == 200
    # 早先用过「人物」、填过阵营、后来换走了分类的卡：值还藏着，但它不会「变成未分类」，不算。
    assert people.post("/concepts", json={"id": LEFT, "title": "老鸦", "type": "人物", "fieldValues": {FACTION: FAN}}).status_code == 200
    assert people.patch(f"/concepts/{LEFT}", json={"type": ""}).status_code == 200
    _put(people, CARD, None, {NOTE: "入司那夜"})
    users = [item["id"] for item in people.get("/work").json()["concepts"] if item.get("type") == "人物"]
    category = _category(people)
    impact = people.get(f"/card-categories/{category['id']}/delete-impact").json()
    # 沈砚：境界、标签、备注三格有值（标签各时间点的历史算一格）；林七一格都没有。
    # 变异点：照旧不给数（只说几张卡变成未分类）。
    assert impact == {
        "cards": len(users), "valueCards": 1, "valueCells": 3,
        "fields": [{"id": REALM, "name": "境界", "cards": 1}, {"id": TAGS, "name": "标签", "cards": 1}, {"id": NOTE, "name": "备注", "cards": 1}],
    }
    assert CARD in users and OTHER in users and LEFT not in users


def test_a_category_whose_cards_hold_no_values_reports_none(client: TestClient) -> None:
    category = _category(client)
    assert client.patch(f"/card-categories/{category['id']}", json={"fields": _fields()}).status_code == 200
    users = [item["id"] for item in client.get("/work").json()["concepts"] if item.get("type") == "人物"]
    impact = client.get(f"/card-categories/{category['id']}/delete-impact").json()
    assert impact == {"cards": len(users), "valueCards": 0, "valueCells": 0, "fields": []}
    assert client.get("/card-categories/nope/delete-impact").status_code == 404


# —— 三：AI 改字段表 / 节点模板，作者之后又填了值 ——


def _propose_dropping_note(client: TestClient) -> dict[str, Any]:
    """AI 提议把「人物」的「备注」那一格去掉。提议那一刻谁都没填备注：base.impact 是 0。"""
    category = _category(client)
    keep = [{"name": field["name"], "type": field["type"], "options": [option["label"] for option in field["options"]]}
            for field in _fields() if field["id"] != NOTE]
    proposed = agent_tools.propose_card_category(str(_package(client)), THREAD, "round-0", "set_fields", None, category["id"],
                                                 None, None, "备注用不上", fields=keep)
    item = cast(dict[str, Any], get_item(_package(client), str(proposed["item"]["id"])))
    assert item["kind"] == "card_category.settings" and item["base"]["impact"]["cards"] == 0
    return item


def test_values_filled_after_the_proposal_are_counted_now_and_the_write_without_confirmation_is_refused(people: TestClient) -> None:
    item = _propose_dropping_note(people)
    _put(people, CARD, "t2", {NOTE: "这是作者后来填的"})
    category = _category(people)
    now = people.post(f"/card-categories/{category['id']}/fields-impact", json={"fields": item["payload"]["fields"]}).json()
    assert now == {"cards": 1, "fields": [{"id": NOTE, "name": "备注", "cards": 1}], "options": []}
    book = _dump(_package(people))
    refused = people.patch(f"/card-categories/{category['id']}", json={"fields": item["payload"]["fields"]})
    assert refused.status_code == 409 and refused.json()["error"] == "field_values_would_drop"
    assert refused.json()["impact"] == now
    assert _dump(_package(people)) == book


def _ai_hand_round(client: TestClient, monkeypatch: pytest.MonkeyPatch, item_id: str, act: Callable[[], None] | None = None) -> tuple[str, int]:
    """AI 照作者的话采纳 `item_id`（名单外的类，前端那只手替它按「应用」）：这里扮那只手——先做 `act`（替它按的那一下），再照 H1 报没成、
    code `needs_author`。交回 decide_proposals 回给模型的那一句和报没成那一次的状态码（同 test_structure_ops 那一份）。"""
    seen: dict[str, Any] = {}
    package = _package(client)

    def frontend() -> None:
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            calls = [call for (_, thread, call) in ai_decisions.waiting_calls() if thread == THREAD]
            if calls:
                if act is not None:
                    act()
                reported = client.post(f"/agent/threads/{THREAD}/decisions/{calls[0]}",
                                       json={"itemId": item_id, "why": "卡上那一句", "code": "needs_author"})
                seen["report"] = reported.status_code
                return
            time.sleep(0.01)

    worker = threading.Thread(target=frontend, daemon=True)
    worker.start()
    from pydantic_ai.models.function import DeltaToolCall, FunctionModel

    turns: Iterator[Any] = iter([[("decide_proposals", {"decisions": [{"item_id": item_id, "decision": "adopt"}]})], "好的。"])

    async def stream(_messages: Any, _info: Any) -> Any:
        step = next(turns, "好的。")
        if isinstance(step, str):
            yield step
            return
        yield {index: DeltaToolCall(name=name, json_args=json.dumps(args, ensure_ascii=False)) for index, (name, args) in enumerate(step)}

    monkeypatch.setattr(agent_module, "configured_model", lambda *_: FunctionModel(stream_function=stream))
    response = client.post("/agent/chat", headers={"x-agent-thread-id": THREAD, "x-agent-focus": "{}", "content-type": "application/json"},
                           json={"threadId": THREAD, "runId": f"run-ai-{item_id}", "messages": [{"id": "m1", "role": "user", "content": "可以，就这样"}],
                                 "tools": [], "context": [], "forwardedProps": {"contextText": "", "canDecide": True}})
    worker.join(15)
    assert response.status_code == 200 and "RUN_ERROR" not in response.text, response.text[-800:]
    conn = sqlite3.connect(package / "collab.sqlite3")
    try:
        [result_json] = [row[0] for row in conn.execute(
            "SELECT t.result_json FROM tool_call t JOIN round r ON r.id=t.round_id WHERE r.thread_id=? AND t.tool_name='decide_proposals'",
            (THREAD,))]
    finally:
        conn.close()
    return str(json.loads(result_json)["results"][0]["message"]), int(seen.get("report", 0))


def test_the_ai_hand_does_not_drop_values_filled_after_a_category_proposal(people: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    item = _propose_dropping_note(people)
    _put(people, CARD, "t2", {NOTE: "这是作者后来填的"})
    category = _category(people)
    book = _dump(_package(people))
    pressed: dict[str, Any] = {}

    def press() -> None:
        # 那只手替 AI 按「应用」：照提议写字段表，不带 dropValues。
        response = people.patch(f"/card-categories/{category['id']}", json={"fields": item["payload"]["fields"]})
        pressed["status"] = (response.status_code, response.json().get("error"))

    message, reported = _ai_hand_round(people, monkeypatch, str(item["id"]), press)
    assert pressed == {"status": (409, "field_values_would_drop")} and reported == 200
    assert _dump(_package(people)) == book
    stored = get_item(_package(people), str(item["id"]))
    assert stored is not None and stored["status"] == "pending"
    # 变异点：照旧回 H1 那一句（「作者在提议之后改过这一处……「覆盖应用」」），模型不知道挡下它的是会清掉作者填的值。
    assert message == "没采纳成：采纳这一条会清掉作者在 1 张卡上填过的值（「备注」1 张），要作者自己确认；这一条没有写进作品，留给作者"


def test_the_ai_hand_does_not_drop_node_values_filled_after_a_template_proposal(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    template = [{"id": DIRECTION, "name": "方向", "type": "single", "options": [{"id": UP, "label": "↗ 上行"}, {"id": DOWN, "label": "↘ 下行"}]}]
    assert client.patch("/story-lines/l1", json={"fields": template}).status_code == 200
    proposed = agent_tools.propose_story_line(str(_package(client)), THREAD, "round-0", "set_template", "l1", None, None, None,
                                              "只留上行", template=[{"name": "方向", "type": "single", "options": ["↗ 上行"]}])
    item = cast(dict[str, Any], get_item(_package(client), str(proposed["item"]["id"])))
    assert item["kind"] == "story_line.settings" and item["base"]["impact"]["nodes"] == 0
    assert client.patch("/plan-nodes/n1", json={"fieldValues": {DIRECTION: DOWN}}).status_code == 200
    book = _dump(_package(client))
    pressed: dict[str, Any] = {}

    def press() -> None:
        response = client.patch("/story-lines/l1", json={"fields": item["payload"]["fields"]})
        pressed["status"] = (response.status_code, response.json().get("error"))

    message, reported = _ai_hand_round(client, monkeypatch, str(item["id"]), press)
    assert pressed == {"status": (409, "field_values_would_drop")} and reported == 200
    assert _dump(_package(client)) == book
    assert message == "没采纳成：采纳这一条会清掉作者在 1 个节点上填过的值（「方向」的选项「↘ 下行」1 个节点），要作者自己确认；这一条没有写进作品，留给作者"


def test_a_settings_item_that_would_drop_nothing_reported_needs_author_gets_the_h1_sentence(people: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    # 提议之后没人填备注：那只手报 needs_author 只能是原文已变那一种，照旧 H1 那一句。
    item = _propose_dropping_note(people)
    message, reported = _ai_hand_round(people, monkeypatch, str(item["id"]))
    assert reported == 200
    assert message == f"没采纳成：{NEEDS_AUTHOR}"
