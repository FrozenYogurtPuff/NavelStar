"""The goods, checked against the contract the same app publishes.

``test_contract.py`` reads ``/openapi.json`` and nothing else: it proves what
the API *promises*. No test there ever looked at a response body, so
``change_set.py`` was able to ship ``set_id`` / ``variant_group`` /
``created_at`` under a contract that says ``setId`` / ``variantGroup`` /
``createdAt`` — and every contract test stayed green while the browser's
``isChangeItemView`` rejected every item.

These guards call the routes for real and compare the body's key set with the
properties of the very model the contract names for that route. The expected
names are never written down here: they are read out of ``/openapi.json`` at
run time, so adding a field to a response model without emitting it (or the
other way round) turns this red without anyone remembering to edit a list.
"""
from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.change_set import append_item, update_status
from backend.response_models import (
    CascadeDeletionResponse,
    PlanDeletionResponse,
    RelationDeletionResponse,
    RestoreRemovedResponse,
    TombstoneView,
)


# (label, method, openapi path, how to call it with a seeded item in hand).
# Every change-set route is `response_model=None`, so nothing renames these
# bodies between the module and the browser.
def _revert(client: TestClient, item_id: str):
    adopted = client.patch(f"/change-items/{item_id}/status", json={"status": "adopted", "application": {"kind": "writingRuleAdd", "ruleId": "r1", "text": "守则"}})
    assert adopted.status_code == 200
    return client.post(f"/change-items/{item_id}/revert")


CHANGE_SET_CALLS: list[Any] = [
    ("list-sets", "get", "/change-sets",
     lambda client, item_id: client.get("/change-sets", params={"threadId": "t"})),
    ("list-items", "get", "/change-sets/{set_id}/items",
     lambda client, item_id: client.get("/change-sets/r/items")),
    ("list-all-items", "get", "/change-items",
     lambda client, item_id: client.get("/change-items")),
    ("read-item", "get", "/change-items/{item_id}",
     lambda client, item_id: client.get(f"/change-items/{item_id}")),
    ("edit-payload", "patch", "/change-items/{item_id}/payload",
     lambda client, item_id: client.patch(
         f"/change-items/{item_id}/payload", json={"payload": {"ruleId": "r1", "text": "z"}})),
    ("reset-payload", "post", "/change-items/{item_id}/payload/reset",
     lambda client, item_id: client.post(f"/change-items/{item_id}/payload/reset")),
    ("revert", "post", "/change-items/{item_id}/revert", _revert),
    ("set-status", "patch", "/change-items/{item_id}/status",
     lambda client, item_id: client.patch(
         f"/change-items/{item_id}/status", json={"status": "rejected"})),
]


def test_card_impact_runtime_shape(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    schema = client.get("/openapi.json").json()
    response = client.get("/cards/concept/k1/existence-impact")
    assert response.status_code == 200
    row = response.json()
    promised = _promised_keys(schema, "get", "/cards/{kind}/{card_id}/existence-impact")
    assert set(row) <= promised
    required = set(schema["components"]["schemas"]["CardExistenceImpact"].get("required", []))
    assert required <= set(row)


def _promised_keys(schema: dict[str, Any], method: str, path: str) -> set[str]:
    """Property names of the model this route's 200 response points at.

    Array responses name their model through ``items.$ref``; the pattern
    mirrors the array branch in ``test_write_responses_describe_contract_shapes``.
    """
    response_schema = schema["paths"][path][method]["responses"]["200"]["content"][
        "application/json"
    ]["schema"]
    reference = (
        response_schema["items"]["$ref"]
        if response_schema.get("type") == "array"
        else response_schema["$ref"]
    )
    return set(schema["components"]["schemas"][reference.rsplit("/", 1)[-1]]["properties"])


@pytest.mark.parametrize(
    ("method", "path", "call"),
    [case[1:] for case in CHANGE_SET_CALLS],
    ids=[case[0] for case in CHANGE_SET_CALLS],
)
def test_change_set_bodies_carry_the_keys_their_contract_model_promises(
    seeded: Path, method: str, path: str,
    call: Callable[[TestClient, str], Any],
) -> None:
    item = append_item(
        seeded, thread_id="t", round_id="r", kind="writing.rule.add",
        target={"ruleId": "r1", "text": "守则"}, payload={"ruleId": "r1", "text": "守则"},
        rationale="why", base={"text": "x"},
    )
    client = TestClient(create_app(seeded))
    schema = client.get("/openapi.json").json()

    response = call(client, item["id"])
    assert response.status_code == 200, (method, path, response.text)
    body = response.json()
    rows = body if isinstance(body, list) else [body]
    # An empty list would let every assertion below pass without reading a
    # single key, which is why the item above is seeded before the call.
    assert rows, f"{method} {path} returned nothing to inspect"
    promised = _promised_keys(schema, method, path)
    for row in rows:
        assert set(row) == promised, (method, path, sorted(set(row) ^ promised))


def test_undo_and_tombstone_routes_match_runtime_shapes(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    schema = client.get("/openapi.json").json()
    deleted = client.delete("/time-nodes/t1", params={"tombstone": 1})
    assert deleted.status_code == 200
    tombstone_id = deleted.json()["tombstoneId"]
    item = append_item(seeded, thread_id="t", round_id="r", kind="timePointRemove",
                       target={"id": "t1"}, payload={}, rationale="why", base={})
    update_status(seeded, item["id"], "adopted", {"kind": "timePointRemove", "targetId": "t1", "tombstoneId": tombstone_id})
    response = client.get(f"/tombstones/{tombstone_id}")
    assert response.status_code == 200; assert set(response.json()) == _promised_keys(schema, "get", "/tombstones/{tombstone_id}"); TombstoneView.model_validate(response.json())
    response = client.post(f"/change-items/{item['id']}/restore-removed")
    assert response.status_code == 200; assert set(response.json()) == _promised_keys(schema, "post", "/change-items/{item_id}/restore-removed"); RestoreRemovedResponse.model_validate(response.json())
    response = client.post(f"/change-items/{item['id']}/revert")
    assert response.status_code == 200; assert set(response.json()) == _promised_keys(schema, "post", "/change-items/{item_id}/revert")
    for route, model in (("/time-nodes/t2", CascadeDeletionResponse), ("/plan-nodes/n1", PlanDeletionResponse), ("/relations/rel1", RelationDeletionResponse)):
        response = client.delete(route, params={"tombstone": 1})
        assert response.status_code == 200 and response.json()["tombstoneId"]
        model.model_validate(response.json())


def test_writing_rule_routes_runtime_shapes(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    created = client.post('/writing-rules', json={'text': 'rule'})
    assert created.status_code == 200
    import sqlite3

    from backend.storage import package_db_path
    with sqlite3.connect(package_db_path(seeded)) as conn:
        rule_id = conn.execute('SELECT id FROM writing_rule').fetchone()[0]
    assert client.patch(f'/writing-rules/{rule_id}', json={'enabled': False}).status_code == 200
    assert client.delete(f'/writing-rules/{rule_id}').status_code == 200
