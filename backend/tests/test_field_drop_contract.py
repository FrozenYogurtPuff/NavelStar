"""`contracts/field-drop.json` 和后端代码对得上（单子 order-be-fields）：拿真路由、真 OpenAPI、真读出来的东西比合同，前端那一半照合同认。

成对：只动合同（改一个名字 / 一句话）红在这里；只动代码（改那一句、改路由）这里和 test_field_drop.py（句子、数写死）一起红。
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from fastapi.routing import APIRoute
from fastapi.testclient import TestClient

from backend import adopt
from backend.app import create_app

ROOT = Path(__file__).resolve().parents[2]
CONTRACT: dict[str, Any] = json.loads((ROOT / "contracts" / "field-drop.json").read_text(encoding="utf-8"))


def u(n: int) -> str:
    return f"01JD4C{n:020d}"


REALM, TAGS, NOTE = u(1), u(2), u(3)
JINDAN, YUANYING = u(11), u(12)
JIAN, MO = u(21), u(22)
CARD = u(100)


def _fields() -> list[dict[str, Any]]:
    return [
        {"id": REALM, "name": "境界", "type": "single", "options": [{"id": JINDAN, "label": "金丹"}, {"id": YUANYING, "label": "元婴"}]},
        {"id": TAGS, "name": "标签", "type": "multi", "options": [{"id": JIAN, "label": "剑修"}, {"id": MO, "label": "魔修"}]},
        {"id": NOTE, "name": "备注", "type": "text", "options": []},
    ]


def _routes(app: Any) -> set[tuple[str, str]]:
    return {(method.lower(), route.path) for route in app.routes if isinstance(route, APIRoute) for method in route.methods or set()}


def _response_keys(app: Any, method: str, path: str) -> set[str]:
    schema = app.openapi()
    ref = schema["paths"][path][method]["responses"]["200"]["content"]["application/json"]["schema"]["$ref"]
    return set(schema["components"]["schemas"][ref.rsplit("/", 1)[-1]]["properties"])


def _people(seeded: Path) -> tuple[TestClient, str]:
    client = TestClient(create_app(seeded))
    category = next(row for row in client.get("/card-categories").json()["cardCategories"] if row["kind"] == "concept" and row["name"] == "人物")
    assert client.patch(f"/card-categories/{category['id']}", json={"fields": _fields()}).status_code == 200
    created = client.post("/concepts", json={"id": CARD, "title": "沈砚", "type": "人物", "fieldValues": {REALM: JINDAN, TAGS: [JIAN], NOTE: "入司"}})
    assert created.status_code == 200, created.text
    assert client.put(f"/cards/concept/{CARD}/field-values", json={"timePointId": "t5", "values": {REALM: YUANYING, TAGS: [MO]}}).status_code == 200
    return client, str(category["id"])


def test_option_drop_writes_the_empty_value_the_contract_names_at_a_moment_and_deletes_the_first_row(seeded: Path) -> None:
    spec = CONTRACT["optionDrop"]
    client, category_id = _people(seeded)
    fields = _fields()
    fields[0]["options"] = fields[0]["options"][:1]
    fields[1]["options"] = fields[1]["options"][:1]
    assert client.patch(f"/card-categories/{category_id}", json={"fields": fields, "dropValues": True}).status_code == 200
    values = next(item for item in client.get("/work").json()["concepts"] if item["id"] == CARD)["fieldValues"]
    assert spec["timePointRow"] == "empty" and spec["initialRow"] == "delete"
    assert values[REALM]["t5"] == spec["emptyValue"]["single"]
    assert values[TAGS]["t5"] == spec["emptyValue"]["multi"]
    # 最初那一份那一行删掉：拿掉「金丹」再看。
    fields[0]["options"] = []
    assert client.patch(f"/card-categories/{category_id}", json={"fields": fields, "dropValues": True}).status_code == 200
    values = next(item for item in client.get("/work").json()["concepts"] if item["id"] == CARD)["fieldValues"]
    assert "" not in values[REALM]


def test_the_category_delete_impact_route_and_its_answer_are_the_ones_in_the_contract(seeded: Path) -> None:
    spec = CONTRACT["categoryDelete"]["impact"]
    client, category_id = _people(seeded)
    app = client.app
    assert (spec["method"], spec["path"]) in _routes(app)
    assert _response_keys(app, spec["method"], spec["path"]) == set(spec["response"])
    answer = client.get(spec["path"].replace("{category_id}", category_id)).json()
    assert set(answer) == set(spec["response"])
    assert answer["valueCards"] == 1 and answer["valueCells"] == 3
    assert all(set(one) == set(spec["field"]) for one in answer["fields"]) and answer["fields"]
    # 确认框那几句的占位：数都从这一路来。
    confirm = CONTRACT["categoryDelete"]["confirm"]
    for key in ("cards", "valueCards", "valueCells"):
        assert "{" + key + "}" in confirm["withValues"]
    assert "{cards}" in confirm["withoutValues"] and "{cards}" not in confirm["withoutCards"]


def test_the_settings_impact_routes_are_the_ones_the_contract_points_the_card_line_at(seeded: Path) -> None:
    spec = CONTRACT["settingsImpact"]["kinds"]
    client, category_id = _people(seeded)
    assert set(spec) == set(adopt.FIELDS_KINDS)
    for kind, route in spec.items():
        assert (route["method"], route["path"]) in _routes(client.app), kind
        assert route["count"] in _response_keys(client.app, route["method"], route["path"]), kind
    category = spec["card_category.settings"]
    answer = client.post(category["path"].replace("{category_id}", category_id), json={"fields": _fields()[:2]}).json()
    assert answer[category["count"]] == 1


def test_adopting_without_the_confirm_field_is_refused_the_way_the_contract_says(seeded: Path) -> None:
    spec = CONTRACT["adoption"]
    client, category_id = _people(seeded)
    refused = client.patch(f"/card-categories/{category_id}", json={"fields": _fields()[:2]})
    assert refused.status_code == spec["refusal"]["status"]
    assert refused.json()["error"] == spec["refusal"]["error"] and set(refused.json()) == set(spec["refusal"]["fields"])
    schema = create_app(seeded).openapi()["components"]["schemas"]
    assert spec["confirmField"] in schema["CardCategoryPatch"]["properties"]
    assert spec["confirmField"] in schema["StoryLinePatch"]["properties"]


def test_the_ai_hand_sentence_and_kinds_are_the_ones_in_the_contract() -> None:
    spec = CONTRACT["aiHand"]
    assert adopt.FIELDS_NEEDS_AUTHOR == spec["why"]
    assert set(spec["kinds"]) == set(adopt.FIELDS_KINDS)
    on_backend = json.loads((ROOT / "contracts" / "adopt-on-backend.json").read_text(encoding="utf-8"))["kinds"]
    # ~~这两类不归后端采纳~~：第 5 批（单子 order-adopt-b5）起在名单里，AI / 替身那两路会清值的由后端写那一笔挡下（`adopt_rest5`，`NeedsConfirm` → needs_author）。
    assert set(spec["kinds"]) <= set(on_backend) and set(spec["kinds"]) <= set(adopt.ADOPT_KINDS)
