"""全书搜索搜得到设定里的字（单子 be-search，EXP-BATCH4 单 21 · B4）。

~~设定卡只搜 title / description / snapshot、关系只搜 description / snapshot~~：面板写着搜「设定」（`SearchLayer.tsx`「搜正文、计划、
设定、参考资料」），北衙的境界是「练气」、别名「北衙门」，搜这两个词都是 `[]`，作者会以为全书没用过。

判据（走真路由 `GET /search`，书是测试现造的：样例书《巡夜录》+ 真路由写上分类字段表、字段值、别名、关系值、节点模板和节点字段值）：
- 只在字段值 / 别名里的字搜得到，说出是哪张卡（`kind` + `id` + `title`）、哪一格（`field`，字段值另有 `fieldId` / `fieldName`）、
  哪一刻（`timePointId`：最初那一份是 None，某一刻那一份是那一刻的 id）；
- 单选 / 多选按屏幕上的选项文字搜得到、按存的选项 id 搜不到；
- 关系的值、计划节点的字段值各一条；
- 不在卡现在分类字段表里的值（换了分类留着、不显示）不搜。
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app


def u(n: int) -> str:
    """测试里的 ULID（只用数字，Crockford 字母表里都有）。"""
    return f"01JS5E{n:020d}"


REALM, SIDE, SCHOOL = u(1), u(2), u(3)
ZHENG, XIE = u(11), u(12)
SWORD, PILL = u(21), u(22)
MOOD = u(31)
DIRECTION, NOTE = u(41), u(42)
UP, DOWN = u(51), u(52)
BREAKTHROUGH = u(61)


def _ok(response: Any) -> Any:
    assert response.status_code == 200, (response.status_code, response.text[:400])
    return response.json()


@pytest.fixture
def client(seeded: Path) -> TestClient:
    """样例书上用真路由写：
    - 设定分类「修士」：境界（任意值）、阵营（单选 正派 / 邪派）、流派（多选 剑修 / 丹修）；北衙（k4）归「修士」、别名「北衙门」；
      最初那一份 境界 练气、阵营 正派、流派 剑修 + 丹修；新时间点「突破之夜」那一刻 境界 筑基。
    - 关系分类「暗线」：心绪（任意值）；沈砚 → 程录事（rel1）归「暗线」、关系的值改成「提防」、别名「墨点之疑」、最初心绪「如鲠在喉」。
    - 主线（l1）节点模板：方向（单选 上行 / 下行）、备注（任意值）；n1 方向 下行、备注「伏笔未收」。
    """
    client = TestClient(create_app(seeded))
    _ok(client.post("/card-categories", json={"kind": "concept", "name": "修士", "fields": [
        {"id": REALM, "name": "境界", "type": "text", "options": []},
        {"id": SIDE, "name": "阵营", "type": "single", "options": [{"id": ZHENG, "label": "正派"}, {"id": XIE, "label": "邪派"}]},
        {"id": SCHOOL, "name": "流派", "type": "multi", "options": [{"id": SWORD, "label": "剑修"}, {"id": PILL, "label": "丹修"}]},
    ]}))
    _ok(client.patch("/concepts/k4", json={"type": "修士", "aliases": ["北衙门"]}))
    roots = [node for node in _ok(client.get("/work"))["timeNodes"] if node["parentId"] is None]
    _ok(client.post("/time-nodes", json={
        "id": BREAKTHROUGH, "parentId": None, "position": len(roots), "kind": "point", "title": "突破之夜",
    }))
    _ok(client.put("/cards/concept/k4/field-values", json={
        "timePointId": None, "values": {REALM: "练气", SIDE: ZHENG, SCHOOL: [SWORD, PILL]},
    }))
    _ok(client.put("/cards/concept/k4/field-values", json={"timePointId": BREAKTHROUGH, "values": {REALM: "筑基"}}))
    _ok(client.post("/card-categories", json={"kind": "relation", "name": "暗线", "fields": [
        {"id": MOOD, "name": "心绪", "type": "text", "options": []},
    ]}))
    _ok(client.patch("/relations/rel1", json={"type": "暗线", "value": "提防", "aliases": ["墨点之疑"]}))
    _ok(client.put("/cards/relation/rel1/field-values", json={"timePointId": None, "values": {MOOD: "如鲠在喉"}}))
    _ok(client.patch("/story-lines/l1", json={"fields": [
        {"id": DIRECTION, "name": "方向", "type": "single", "options": [{"id": UP, "label": "上行"}, {"id": DOWN, "label": "下行"}]},
        {"id": NOTE, "name": "备注", "type": "text", "options": []},
    ]}))
    _ok(client.patch("/plan-nodes/n1", json={"fieldValues": {DIRECTION: DOWN, NOTE: "伏笔未收"}}))
    return client


def _search(client: TestClient, query: str) -> list[dict[str, Any]]:
    body = _ok(client.get("/search", params={"q": query, "limit": 200}))
    assert body["truncated"] is False
    return body["hits"]


def _where(hits: list[dict[str, Any]]) -> list[tuple[Any, ...]]:
    """每一条说出的「哪一张、哪一格、哪一刻」。"""
    return [(hit["kind"], hit["id"], hit["title"], hit["field"], hit.get("fieldName"), hit["timePointId"]) for hit in hits]


def test_a_word_only_in_a_card_field_value_is_found_with_its_card_field_and_moment(client: TestClient) -> None:
    hits = _search(client, "练气")
    assert _where(hits) == [("concept", "k4", "北衙", "fieldValue", "境界", None)]
    assert hits[0]["fieldId"] == REALM and hits[0]["excerpt"] == "练气" and hits[0]["count"] == 1
    # 某一刻那一份：说出是哪一刻。
    hits = _search(client, "筑基")
    assert _where(hits) == [("concept", "k4", "北衙", "fieldValue", "境界", BREAKTHROUGH)]


def test_a_word_only_in_an_alias_is_found_on_its_card(client: TestClient) -> None:
    hits = _search(client, "北衙门")
    assert _where(hits) == [("concept", "k4", "北衙", "aliases", None, None)]
    assert hits[0]["excerpt"] == "北衙门" and "fieldId" not in hits[0]


def test_single_and_multi_choice_values_are_found_by_their_option_label_not_their_id(client: TestClient) -> None:
    assert _where(_search(client, "正派")) == [("concept", "k4", "北衙", "fieldValue", "阵营", None)]
    multi = _search(client, "丹修")
    assert _where(multi) == [("concept", "k4", "北衙", "fieldValue", "流派", None)]
    assert multi[0]["excerpt"] == "剑修、丹修"
    # 存的是选项 id：作者看不见，按它搜不到。
    for option_id in (ZHENG, SWORD, PILL, DOWN):
        assert _search(client, option_id) == [], option_id


def test_a_relation_value_is_found_on_its_relation(client: TestClient) -> None:
    hits = _search(client, "提防")
    assert _where(hits) == [("relation", "rel1", "沈砚 ↔ 程录事", "value", None, None)]
    # 关系卡的别名、字段值也搜（同设定卡）。
    assert _where(_search(client, "墨点之疑")) == [("relation", "rel1", "沈砚 ↔ 程录事", "aliases", None, None)]
    assert _where(_search(client, "如鲠在喉")) == [("relation", "rel1", "沈砚 ↔ 程录事", "fieldValue", "心绪", None)]


def test_a_plan_node_field_value_is_found_on_its_node(client: TestClient) -> None:
    hits = _search(client, "伏笔未收")
    assert _where(hits) == [("planNode", "n1", "沈砚入巡夜司", "fieldValue", "备注", None)]
    assert hits[0]["fieldId"] == NOTE
    # 单选按选项文字。
    assert _where(_search(client, "下行")) == [("planNode", "n1", "沈砚入巡夜司", "fieldValue", "方向", None)]


def test_a_card_hits_come_in_field_order_and_its_field_values_in_story_order(client: TestClient) -> None:
    """同一张卡：卡名 → 别名 → 说明 → 各刻快照 → 字段值（字段表次序，每一格先最初那一份、再按故事时间）。"""
    _ok(client.patch("/concepts/k4", json={"aliases": ["北衙门", "灵根"]}))
    _ok(client.put("/cards/concept/k4/text", json={"timePointId": None, "text": "北衙内库。灵根"}))
    _ok(client.put("/cards/concept/k4/text", json={"timePointId": "t3", "text": "北衙内库。灵根之说传开"}))
    # 后写的那一刻（突破之夜，故事时间在后）先写，次序不跟写入先后走。
    _ok(client.put("/cards/concept/k4/field-values", json={"timePointId": BREAKTHROUGH, "values": {REALM: "灵根大成"}}))
    _ok(client.put("/cards/concept/k4/field-values", json={"timePointId": "t3", "values": {REALM: "灵根初现"}}))
    _ok(client.put("/cards/concept/k4/field-values", json={"timePointId": None, "values": {REALM: "灵根未开"}}))
    hits = _search(client, "灵根")
    assert [(hit["field"], hit["timePointId"]) for hit in hits] == [
        ("aliases", None), ("description", None), ("snapshot", "t3"),
        ("fieldValue", None), ("fieldValue", "t3"), ("fieldValue", BREAKTHROUGH),
    ]


def test_values_outside_the_card_s_current_category_are_not_searched(client: TestClient) -> None:
    """换了分类，原来那几格的值留着、不显示——也不搜（换回来又搜得到）。"""
    _ok(client.patch("/concepts/k4", json={"type": "势力"}))
    assert _search(client, "练气") == []
    _ok(client.patch("/concepts/k4", json={"type": "修士"}))
    assert _where(_search(client, "练气")) == [("concept", "k4", "北衙", "fieldValue", "境界", None)]
