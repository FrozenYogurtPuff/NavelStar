from __future__ import annotations

from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.storage import PackageError, load_work
from backend.timeline import (
    create_time_node,
    delete_time_node,
    dissolve_folder,
    relocate_time_node,
    time_node_impact,
)

NEW_POINT = "01J8Z3N6A7B8C9D0E1F2G3H4J5"
NEW_FOLDER = "01J8Z3N6A7B8C9D0E1F2G3H4J6"


def test_create_patch_and_root_reorder_round_trip(seeded: Path) -> None:
    create_time_node(
        seeded,
        node_id=NEW_FOLDER,
        kind="folder",
        parent_id=None,
        position=0,
        title="新组",
        description="初始描述",
    )
    create_time_node(
        seeded,
        node_id=NEW_POINT,
        kind="point",
        parent_id=NEW_FOLDER,
        position=0,
        title="新点",
    )
    relocate_time_node(
        seeded,
        NEW_FOLDER,
        parent_id=None,
        ordered_sibling_ids=["sf1", NEW_FOLDER, "sf2", "sf4"]
    )
    nodes = load_work(seeded)["timeNodes"]
    assert [(node["id"], node["parentId"], node["position"]) for node in nodes if node["parentId"] is None] == [
        ("sf1", None, 0), (NEW_FOLDER, None, 1), ("sf2", None, 2), ("sf4", None, 3)
    ]
    assert next(node for node in nodes if node["id"] == NEW_POINT)["parentId"] == NEW_FOLDER


def test_dissolve_preserves_references(seeded: Path) -> None:
    before = load_work(seeded)
    dissolve_folder(seeded, "sf2")
    after = load_work(seeded)
    assert "sf2" not in {node["id"] for node in after["timeNodes"]}
    assert {node["id"] for node in after["timeNodes"]} == {node["id"] for node in before["timeNodes"]} - {"sf2"}
    assert next(chapter for chapter in after["chapters"] if chapter["id"] == "c1")["timePointId"] == "t1"
    assert next(node for node in after["nodes"] if node["id"] == "n1")["timePointId"] == "t1"


def test_delete_impact_and_cleared_ids_are_accurate(seeded: Path) -> None:
    impact = time_node_impact(seeded, "t1")
    assert impact == {"timeNodes": 1, "planNodes": 1, "textRefs": 1, "chapters": 1, "cards": 0}
    result = delete_time_node(seeded, "t1")
    assert result["cleared"] == {"planNodes": ["n1"], "textRefs": ["ref-n8-1"], "chapters": ["c1"], "cards": []}


def test_http_contract_and_duplicate_id(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    payload = {"id": NEW_POINT, "kind": "point", "parentId": None, "position": 0, "title": "点", "description": ""}
    response = client.post("/time-nodes", json=payload)
    assert response.status_code == 200 and set(response.json()) == {"revision"}
    duplicate = client.post("/time-nodes", json=payload)
    assert duplicate.status_code == 409
    impact = client.get(f"/time-nodes/{NEW_POINT}/delete-impact")
    assert impact.status_code == 200 and impact.json()["cards"] == 0
    assert client.delete(f"/time-nodes/{NEW_POINT}").json()["deleted"] == [NEW_POINT]


def test_location_rejects_incomplete_sibling_order(seeded: Path) -> None:
    with pytest.raises(PackageError, match="complete target sibling"):
        relocate_time_node(seeded, "t0", parent_id=None, ordered_sibling_ids=["t0"])
