"""历史记录像 Time Machine 的第二步（单 31 ② ③；order-be-history-tm 第二步，合同 `contracts/history-item.json`）：只拿回这一样、按样东西查。

都走真路由（样例书：k1 是「沈砚」）。
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app


def _ok(response: Any) -> Any:
    assert response.status_code == 200, (response.status_code, response.text[:400])
    return response.json()


@pytest.fixture
def client(seeded: Path) -> TestClient:
    return TestClient(create_app(seeded))


def _contract() -> dict[str, Any]:
    return dict(json.loads((Path(__file__).parents[2] / "contracts" / "history-item.json").read_text(encoding="utf-8")))


def test_the_routes_match_the_contract(client: TestClient) -> None:
    contract = _contract()
    spec = client.get("/openapi.json").json()
    schemas = spec["components"]["schemas"]
    take_back = contract["takeBack"]
    assert set(schemas["HistoryTakeBackPreview"]["properties"]) == set(take_back["preview"]["response"])
    assert set(schemas["HistoryTakeBackPreview"]["properties"]["action"]["enum"]) == set(take_back["preview"]["action"])
    assert set(schemas["HistoryTakeBackNeed"]["properties"]) == set(take_back["preview"]["needs"])
    assert set(schemas["HistoryTakeBackResponse"]["properties"]) == set(take_back["do"]["response"])
    assert set(schemas["HistoryTakeBackRequest"]["properties"]) == set(take_back["do"]["body"])
    assert set(schemas["HistoryItemHistory"]["properties"]) == set(contract["item"]["response"])
    assert set(schemas["HistoryItemCurrent"]["properties"]) == set(contract["item"]["current"])
    assert set(schemas["HistoryItemVersion"]["properties"]) == set(contract["item"]["version"])
    for path, method in ((take_back["preview"]["path"], "get"), (take_back["do"]["path"], "post"), (contract["item"]["path"], "get")):
        assert method in spec["paths"][path], (path, method)
    compare = {one["name"] for one in spec["paths"]["/history/compare"]["get"]["parameters"]}
    assert set(contract["compareFilters"]["query"]) <= compare
    kinds = set(spec["components"]["schemas"]["HistoryChange"]["properties"]["kind"]["enum"])
    assert set(take_back["preview"]["needsByKind"]) - {"others"} <= kinds
    others = set(take_back["preview"]["needsByKind"]["others"].split("：")[0].split())
    assert others | (set(take_back["preview"]["needsByKind"]) - {"others"}) == kinds


def test_the_comparison_can_be_searched_by_name_and_narrowed_to_one_kind_of_change(client: TestClient) -> None:
    """判据（③）：比对按名字搜（「沈砚」）、只看「删掉的」、按类筛；筛了以后旁边的数照旧是整份的。"""
    version = _ok(client.post("/history", json={"label": "动笔前", "source": "manual"}))["id"]
    _ok(client.patch("/concepts/k1", json={"aliases": ["沈大人"]}))
    material = _ok(client.get("/work"))["materials"][0]["id"]
    _ok(client.delete(f"/materials/{material}"))
    _ok(client.patch("/concepts/k2", json={"aliases": ["夜司"]}))
    every = _ok(client.get("/history/compare", params={"from": version, "to": "current"}))
    assert len(every["changes"]) >= 3
    found = _ok(client.get("/history/compare", params={"from": version, "to": "current", "q": "沈砚"}))
    assert [(one["kind"], one["id"], one["change"]) for one in found["changes"]] == [("concept", "k1", "changed")]
    assert (found["counts"], found["plus"], found["minus"]) == (every["counts"], every["plus"], every["minus"])
    deleted = _ok(client.get("/history/compare", params={"from": version, "to": "current", "change": "deleted"}))
    assert [(one["kind"], one["id"]) for one in deleted["changes"]] == [("material", material)]
    concepts = _ok(client.get("/history/compare", params=[("from", version), ("to", "current"), ("kind", "concept"), ("change", "changed")]))
    assert {one["id"] for one in concepts["changes"]} == {"k1", "k2"}
    assert _ok(client.get("/history/compare", params={"from": version, "to": "current", "q": "  "}))["changes"] == every["changes"]
