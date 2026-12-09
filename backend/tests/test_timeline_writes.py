from __future__ import annotations

import sqlite3
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.projection import project
from backend.routes.timeline import TimeNodePatch
from backend.storage import PackageError, connect, load_work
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
        seeded, NEW_FOLDER, parent_id=None, ordered_sibling_ids=["sf1", NEW_FOLDER, "sf2", "sf4"]
    )
    nodes = load_work(seeded)["timeNodes"]
    assert [
        (node["id"], node["parentId"], node["position"])
        for node in nodes
        if node["parentId"] is None
    ] == [("sf1", None, 0), (NEW_FOLDER, None, 1), ("sf2", None, 2), ("sf4", None, 3)]
    assert next(node for node in nodes if node["id"] == NEW_POINT)["parentId"] == NEW_FOLDER


def test_patch_updates_fields_without_moving_node(seeded: Path) -> None:
    # `base`（BASECHECK）：底稿，只用来比、不写进书里（合同 contracts/base-check.json）。
    assert set(TimeNodePatch.model_fields) == {"title", "description", "base"}
    client = TestClient(create_app(seeded), raise_server_exceptions=False)
    before = next(node for node in load_work(seeded)["timeNodes"] if node["id"] == "t1")
    response = client.patch(
        "/time-nodes/t1",
        json={"title": "改名", "description": "新描述", "parentId": "sf1", "position": 99},
    )
    assert response.status_code == 422
    assert response.json()["error"] == "invalid_request"
    after = next(node for node in load_work(seeded)["timeNodes"] if node["id"] == "t1")
    assert (after["parentId"], after["position"]) == (before["parentId"], before["position"])


def test_cross_parent_relocation_repairs_source_group(seeded: Path) -> None:
    relocate_time_node(seeded, "t1", parent_id="sf1", ordered_sibling_ids=["t0", "t1"])
    nodes = load_work(seeded)["timeNodes"]
    source = sorted((node["id"], node["position"]) for node in nodes if node["parentId"] == "sf2")
    target = sorted((node["id"], node["position"]) for node in nodes if node["parentId"] == "sf1")
    assert source == [("sf3", 1), ("t2", 0)]
    assert target == [("t0", 0), ("t1", 1)]


def test_only_folders_can_be_dissolved(seeded: Path) -> None:
    before = load_work(seeded)
    with pytest.raises(PackageError, match="only folders"):
        dissolve_folder(seeded, "t2")
    after = load_work(seeded)
    assert {node["id"] for node in after["timeNodes"]} == {
        node["id"] for node in before["timeNodes"]
    }
    assert next(node for node in after["nodes"] if node["id"] == "n1")["timePointId"] == "t1"


def test_dissolve_promotes_children_at_folder_position(seeded: Path) -> None:
    dissolve_folder(seeded, "sf2")
    roots = [node for node in load_work(seeded)["timeNodes"] if node["parentId"] is None]
    assert [(node["id"], node["position"]) for node in roots] == [
        ("sf1", 0),
        ("t1", 1),
        ("t2", 2),
        ("sf3", 3),
        ("sf4", 4),
    ]


def test_delete_repairs_surviving_sibling_positions(seeded: Path) -> None:
    delete_time_node(seeded, "sf2")
    roots = [node for node in load_work(seeded)["timeNodes"] if node["parentId"] is None]
    assert [node["position"] for node in roots] == list(range(len(roots)))


def test_location_requires_explicit_parent_id(seeded: Path) -> None:
    client = TestClient(create_app(seeded), raise_server_exceptions=False)
    response = client.put("/time-nodes/t1/location", json={"orderedSiblingIds": ["t1", "t2"]})
    assert response.status_code == 422
    assert response.json()["error"] == "invalid_request"


def test_domain_errors_use_entity_and_constraint_codes(seeded: Path) -> None:
    client = TestClient(create_app(seeded), raise_server_exceptions=False)
    missing = client.patch("/time-nodes/missing", json={"title": "x"})
    assert missing.status_code == 404
    assert missing.json()["error"] == "not_found"
    bad_parent = client.post(
        "/time-nodes",
        json={"id": NEW_POINT, "kind": "point", "parentId": "t0", "position": 0, "title": "x"},
    )
    assert bad_parent.status_code == 422
    assert bad_parent.json()["error"] == "constraint_violated"


def test_dissolve_preserves_references(seeded: Path) -> None:
    before = load_work(seeded)
    dissolve_folder(seeded, "sf2")
    after = load_work(seeded)
    assert "sf2" not in {node["id"] for node in after["timeNodes"]}
    assert {node["id"] for node in after["timeNodes"]} == {
        node["id"] for node in before["timeNodes"]
    } - {"sf2"}
    assert (
        next(chapter for chapter in after["chapters"] if chapter["id"] == "c1")["timePointId"]
        == "t1"
    )
    assert next(node for node in after["nodes"] if node["id"] == "n1")["timePointId"] == "t1"


def test_delete_impact_and_cleared_ids_are_accurate(seeded: Path) -> None:
    impact = time_node_impact(seeded, "t1")
    assert impact == {"timeNodes": 1, "planNodes": 1, "textRefs": 1, "chapters": 1, "cards": 1}
    result = delete_time_node(seeded, "t1")
    assert result["cleared"] == {
        "planNodes": ["n1"],
        "textRefs": ["ref-n8-1"],
        "chapters": ["c1"],
        "cards": ["relation:rel2"],
    }


def test_delete_time_node_clears_card_existence_bounds(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    assert client.patch("/cards/concept/k1/existence", json={"existsUntil": "t1"}).status_code == 200
    assert client.patch("/cards/relation/rel2/existence", json={"existsFrom": "t1"}).status_code == 200

    result = delete_time_node(seeded, "t1")
    assert result["deleted"] == ["t1"]
    work = load_work(seeded)
    remaining_points = [node["id"] for node in work["timeNodes"] if node["kind"] == "point"]
    concept = next(card for card in work["concepts"] if card["id"] == "k1")
    relation = next(card for card in work["relations"] if card["id"] == "rel2")
    for time_id in [None, *remaining_points]:
        assert project(work, concept, time_id)["state"] == "active"
        assert project(work, relation, time_id)["state"] == "active"

    with connect(seeded) as conn:
        dangling = conn.execute(
            """SELECT COUNT(*) FROM concept WHERE exists_from='t1' OR exists_until='t1'
               UNION ALL SELECT COUNT(*) FROM relation WHERE exists_from='t1' OR exists_until='t1'"""
        ).fetchall()
    assert sum(row[0] for row in dangling) == 0


def test_delete_time_node_clears_card_snapshots(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    card_id = "k1"
    assert client.put(f"/cards/concept/{card_id}/text", json={"timePointId": "t1", "text": "已删除时刻的快照"}).status_code == 200

    delete_time_node(seeded, "t1")
    work = load_work(seeded)
    with connect(seeded) as conn:
        assert conn.execute(
            "SELECT COUNT(*) FROM card_snapshot WHERE time_point_id=?", ("t1",)
        ).fetchone()[0] == 0
    card = next(item for item in work["concepts"] if item["id"] == card_id)
    remaining_points = [node["id"] for node in work["timeNodes"] if node["kind"] == "point"]
    for time_id in [None, *remaining_points]:
        assert project(work, card, time_id).get("text") != "已删除时刻的快照"


def test_delete_time_node_does_not_clear_surviving_card_data(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    assert client.patch("/cards/concept/k5/existence", json={"existsFrom": "t3"}).status_code == 200
    assert client.put(
        "/cards/concept/k5/text", json={"timePointId": "t3", "text": "幸存时刻的快照"}
    ).status_code == 200
    delete_time_node(seeded, "t1")

    work = load_work(seeded)
    concept = next(card for card in work["concepts"] if card["id"] == "k5")
    assert concept["existsFrom"] == "t3"
    assert concept["snapshots"]["t3"] == "幸存时刻的快照"


def test_uncovered_time_node_routes_round_trip(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    patched = client.patch("/time-nodes/t2", json={"title": "改过的点", "description": "保留描述"})
    assert patched.status_code == 200
    assert next(node for node in load_work(seeded)["timeNodes"] if node["id"] == "t2")["title"] == "改过的点"
    moved = client.put("/time-nodes/t2/location", json={"parentId": "sf3", "orderedSiblingIds": ["t3", "t4", "t5", "t2"]})
    assert moved.status_code == 200
    dissolved = client.post("/time-nodes/sf3/dissolve")
    assert dissolved.status_code == 200
    assert "sf3" not in {node["id"] for node in load_work(seeded)["timeNodes"]}


def test_new_empty_folder_survives_write_and_fresh_app_read(seeded: Path) -> None:
    folder_id = "01J8Z3N6A7B8C9D0E1F2G3H4K7"
    payload = {
        "id": folder_id,
        "kind": "folder",
        "parentId": None,
        "position": 0,
        "title": "空目录",
        "description": "",
    }
    writer = TestClient(create_app(seeded))
    response = writer.post("/time-nodes", json=payload)
    assert response.status_code == 200, response.text

    reader = TestClient(create_app(seeded))
    work = reader.get("/work").json()
    folder = next(node for node in work["timeNodes"] if node["id"] == folder_id)
    assert folder["kind"] == "folder"
    assert [node for node in work["timeNodes"] if node["parentId"] == folder_id] == []


def test_http_contract_and_duplicate_id(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    payload = {
        "id": NEW_POINT,
        "kind": "point",
        "parentId": None,
        "position": 0,
        "title": "点",
        "description": "",
    }
    response = client.post("/time-nodes", json=payload)
    assert response.status_code == 200 and set(response.json()) == {"revision"}
    duplicate = client.post("/time-nodes", json=payload)
    assert duplicate.status_code == 409
    assert duplicate.json()["error"] == "duplicate_id"
    impact = client.get(f"/time-nodes/{NEW_POINT}/delete-impact")
    assert impact.status_code == 200 and impact.json()["cards"] == 0
    assert client.delete(f"/time-nodes/{NEW_POINT}").json()["deleted"] == [NEW_POINT]


def test_concurrent_create_and_reorder_leave_valid_positions(seeded: Path) -> None:
    errors: list[BaseException] = []

    def create_batch(worker: int) -> None:
        for index in range(12):
            suffix = worker * 12 + index
            try:
                create_time_node(
                    seeded,
                    node_id=f"01J8Z3N6A7B8C9D0E1F2G{suffix:05d}",
                    kind="point",
                    parent_id=None,
                    position=0,
                    title="并发点",
                )
            except (sqlite3.Error, RuntimeError, OSError) as exc:
                errors.append(exc)

    def reorder_batch() -> None:
        for _ in range(24):
            roots = [
                node["id"] for node in load_work(seeded)["timeNodes"] if node["parentId"] is None
            ]
            if not roots:
                continue
            try:
                relocate_time_node(
                    seeded,
                    roots[-1],
                    parent_id=None,
                    ordered_sibling_ids=list(reversed(roots)),
                )
            except PackageError:
                pass  # A stale complete-order request is an expected rejection.
            except (sqlite3.Error, RuntimeError, OSError) as exc:
                errors.append(exc)

    with ThreadPoolExecutor(max_workers=4) as pool:
        futures = [pool.submit(create_batch, worker) for worker in range(2)]
        futures.extend(pool.submit(reorder_batch) for _ in range(2))
        for future in futures:
            future.result()

    assert errors == []
    roots = [node for node in load_work(seeded)["timeNodes"] if node["parentId"] is None]
    assert [node["position"] for node in roots] == list(range(len(roots)))
    assert all(node["position"] >= 0 for node in roots)


def test_location_rejects_incomplete_sibling_order(seeded: Path) -> None:
    with pytest.raises(PackageError, match="complete target sibling"):
        relocate_time_node(seeded, "t0", parent_id=None, ordered_sibling_ids=["t0"])


def test_location_rejects_moving_folder_into_its_descendant(seeded: Path) -> None:
    with pytest.raises(PackageError, match="own subtree"):
        relocate_time_node(seeded, "sf2", parent_id="sf3", ordered_sibling_ids=["t3", "t4", "sf2"])


def test_create_rejects_unknown_kind(seeded: Path) -> None:
    with pytest.raises(PackageError, match="point or folder"):
        create_time_node(
            seeded, node_id=NEW_POINT, kind="chapter", parent_id=None, position=0, title="点"
        )


def test_create_rejects_malformed_ulid(seeded: Path) -> None:
    with pytest.raises(PackageError, match="must be a ULID"):
        create_time_node(
            seeded, node_id="not-a-ulid", kind="point", parent_id=None, position=0, title="点"
        )
