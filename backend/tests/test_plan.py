from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.plan import (
    PlanConstraintError,
    create_plan_node,
    create_text_ref,
    delete_plan_node,
    delete_story_line,
    reorder_plan_nodes,
    reorder_text_refs,
    story_line_delete_impact,
)
from backend.storage import PackageError, connect, load_work

A = "01ARZ3NDEKTSV4RRFFQ69G5FAA"
B = "01ARZ3NDEKTSV4RRFFQ69G5FAB"
C = "01ARZ3NDEKTSV4RRFFQ69G5FAC"
D = "01ARZ3NDEKTSV4RRFFQ69G5FAD"
E = "01ARZ3NDEKTSV4RRFFQ69G5FAE"
F = "01ARZ3NDEKTSV4RRFFQ69G5FAF"
G = "01ARZ3NDEKTSV4RRFFQ69G5FAG"
H = "01ARZ3NDEKTSV4RRFFQ69G5FAH"


def test_cross_line_parent_is_rejected(seeded: Path) -> None:
    with pytest.raises(PackageError, match="same story line"):
        create_plan_node(seeded, {"id": A, "lineId": "l2", "parentId": "n1", "position": 0, "title": "wrong"})
    assert load_work(seeded)["revision"] == 0


def test_three_level_subtree_delete_leaves_no_orphans(seeded: Path) -> None:
    create_plan_node(seeded, {"id": A, "lineId": "l1", "parentId": None, "position": 3, "title": "root"})
    create_plan_node(seeded, {"id": B, "lineId": "l1", "parentId": A, "position": 0, "title": "child"})
    create_plan_node(seeded, {"id": C, "lineId": "l1", "parentId": B, "position": 0, "title": "grandchild"})
    result = delete_plan_node(seeded, A)
    assert set(result["deleted"]) == {A, B, C}
    with connect(seeded) as conn:
        assert conn.execute("SELECT COUNT(*) FROM plan_node WHERE id IN (?,?,?)", (A, B, C)).fetchone()[0] == 0
        assert conn.execute("SELECT COUNT(*) FROM plan_node n LEFT JOIN plan_node p ON p.id=n.parent_id WHERE n.parent_id IS NOT NULL AND p.id IS NULL").fetchone()[0] == 0
        positions = [row[0] for row in conn.execute("SELECT position FROM plan_node WHERE line_id='l1' AND parent_id IS NULL ORDER BY position")]
    assert positions == list(range(len(positions)))


@pytest.mark.parametrize("line_id", ["l1", "l2"])
def test_story_line_delete_impact_matches_actual_cascade(seeded: Path, line_id: str) -> None:
    with connect(seeded) as conn:
        node_ids = {
            str(row[0])
            for row in conn.execute("SELECT id FROM plan_node WHERE line_id=?", (line_id,))
        }
        ref_ids = {
            str(row[0])
            for row in conn.execute(
                "SELECT r.id FROM text_ref r JOIN plan_node n ON n.id=r.node_id "
                "WHERE n.line_id=?", (line_id,)
            )
        }
    impact = story_line_delete_impact(seeded, line_id)
    deleted = set(delete_story_line(seeded, line_id)["deleted"])
    assert impact["planNodes"] == len(deleted & node_ids) == len(node_ids)
    assert impact["textRefs"] == len(deleted & ref_ids) == len(ref_ids)
    assert impact == {"textRefs": len(ref_ids), "planNodes": len(node_ids)}


def test_story_line_delete_impact_handles_empty_and_missing(seeded: Path) -> None:
    line_id = "01ARZ3NDEKTSV4RRFFQ69G5FAR"
    create_story_line_data = {
        "id": line_id, "position": 2, "title": "空线", "color": "#123456"
    }
    from backend.plan import create_story_line

    create_story_line(seeded, create_story_line_data)
    assert story_line_delete_impact(seeded, line_id) == {
        "textRefs": 0, "planNodes": 0
    }

    client = TestClient(create_app(seeded), raise_server_exceptions=False)
    assert client.get(f"/story-lines/{line_id}/delete-impact").json()["planNodes"] == 0
    missing = client.get("/story-lines/nope/delete-impact")
    chapter_missing = client.get("/chapters/nope/delete-impact")
    assert missing.status_code == chapter_missing.status_code == 404
    assert missing.json()["error"] == chapter_missing.json()["error"] == "not_found"


def test_delete_story_line_reports_nodes_and_refs(seeded: Path) -> None:
    result = delete_story_line(seeded, "l1")
    assert result["deleted"][0] == "l1"
    assert {"n1", "n2", "n3", "n4", "n6", "n7"}.issubset(result["deleted"]) 
    assert {"ref-n1-1", "ref-n2-1", "ref-n3-1", "ref-n4-1", "ref-n7-1"}.issubset(result["deleted"])
    work = load_work(seeded)
    assert [line["id"] for line in work["lines"]] == ["l2"]
    assert {node["id"] for node in work["nodes"]} == {"n5", "n8"}


def test_delete_middle_node_reindexes_remaining_siblings(seeded: Path) -> None:
    before = [node["id"] for node in load_work(seeded)["nodes"] if node["lineId"] == "l1" and node["parentId"] is None]
    delete_plan_node(seeded, before[1])
    with connect(seeded) as conn:
        rows = conn.execute(
            "SELECT id,position FROM plan_node WHERE line_id='l1' AND parent_id IS NULL ORDER BY position"
        ).fetchall()
    assert [row["id"] for row in rows] == [before[0], before[2]]
    assert [row["position"] for row in rows] == [0, 1]


def test_plan_node_reorder_persists_root_and_multi_child_order(seeded: Path) -> None:
    roots = [
        node["id"]
        for node in load_work(seeded)["nodes"]
        if node["lineId"] == "l1" and node["parentId"] is None
    ]
    expected_roots = list(reversed(roots))
    reorder_plan_nodes(seeded, "l1", None, expected_roots)

    create_plan_node(
        seeded,
        {"id": A, "lineId": "l1", "parentId": "n1", "position": 1, "title": "second child"},
    )
    reorder_plan_nodes(seeded, "l1", "n1", [A, "n2"])

    work = load_work(seeded)
    actual_roots = [
        node["id"]
        for node in work["nodes"]
        if node["lineId"] == "l1" and node["parentId"] is None
    ]
    actual_children = [node["id"] for node in work["nodes"] if node["parentId"] == "n1"]
    assert actual_roots == expected_roots
    assert actual_children == [A, "n2"]


def test_five_nonadjacent_text_refs_keep_author_order(seeded: Path) -> None:
    chapters = ["c1", "c3", "c5", "c7", "c8"]
    ids = [D, E, F, G, H]
    for offset, (ref_id, chapter_id) in enumerate(zip(ids, chapters, strict=True), start=1):
        create_text_ref(seeded, "n1", {"id": ref_id, "position": offset, "from": {"chapterId": chapter_id}, "to": {"chapterId": chapter_id}, "timePointId": None})
    expected = ["ref-n1-1", *reversed(ids)]
    reorder_text_refs(seeded, "n1", expected)
    node = next(item for item in load_work(seeded)["nodes"] if item["id"] == "n1")
    assert [ref["id"] for ref in node["textRefs"]] == expected
    assert [ref["position"] for ref in node["textRefs"]] == list(range(len(node["textRefs"])))


def test_all_four_endpoint_shapes_round_trip(seeded: Path) -> None:
    payloads = [
        ({"chapterId": "c1"}, {"chapterId": "c1"}),
        ({"chapterId": "c1"}, {"chapterId": "c3"}),
        ({"chapterId": "c1", "beatId": "b1"}, {"chapterId": "c1", "beatId": "b1"}),
        ({"chapterId": "c1", "beatId": "b1"}, {"chapterId": "c3", "beatId": "b4"}),
    ]
    for offset, (start, end) in enumerate(payloads, start=1):
        create_text_ref(seeded, "n2", {"id": [A, B, C, D][offset - 1], "position": offset, "from": start, "to": end})
    refs = next(item for item in load_work(seeded)["nodes"] if item["id"] == "n2")["textRefs"][1:]
    expected = [
        ({**start, "beatId": start.get("beatId")}, {**end, "beatId": end.get("beatId")})
        for start, end in payloads
    ]
    assert [(ref["from"], ref["to"]) for ref in refs] == expected


def test_concurrent_insert_and_reorder_never_commit_temporary_positions(seeded: Path) -> None:
    created = [f"01ARZ3NDEKTSV4RRFFQ69G5FA{suffix}" for suffix in "JKNQ"]

    def insert(node_id: str) -> None:
        create_plan_node(
            seeded,
            {
                "id": node_id,
                "lineId": "l1",
                "parentId": None,
                "position": 3,
                "title": "concurrent",
            },
        )

    def reorder() -> None:
        # Obtain a current complete order for each attempt. BEGIN IMMEDIATE in
        # the use case must make this read and its mutation one write unit.
        with connect(seeded) as conn:
            ids = [
                str(row[0])
                for row in conn.execute(
                    "SELECT id FROM plan_node WHERE line_id='l1' AND parent_id IS NULL "
                    "ORDER BY position,id"
                )
            ]
        try:
            reorder_plan_nodes(seeded, "l1", None, list(reversed(ids)))
        except PlanConstraintError as exc:
            # A complete order can become stale before the use case acquires
            # its lock. That is an explicit domain rejection, never sqlite3.
            assert "order must contain" in str(exc)

    operations = [*(lambda value=value: insert(value) for value in created), reorder, reorder]
    with ThreadPoolExecutor(max_workers=6) as pool:
        futures = [pool.submit(operation) for operation in operations]
        for future in futures:
            future.result()

    with connect(seeded) as conn:
        positions = [
            int(row[0])
            for row in conn.execute(
                "SELECT position FROM plan_node WHERE line_id='l1' AND parent_id IS NULL "
                "ORDER BY position"
            )
        ]
    assert positions == list(range(len(positions)))


def test_delete_plan_node_reports_descendant_text_refs(seeded: Path) -> None:
    result = delete_plan_node(seeded, "n1")
    assert {"n1", "n2", "n7", "ref-n1-1", "ref-n2-1", "ref-n7-1"}.issubset(
        result["deleted"]
    )


def test_invalid_bodies_are_422_and_node_order_requires_parent_id(seeded: Path) -> None:
    client = TestClient(create_app(seeded), raise_server_exceptions=False)
    cases = [
        ("post", "/story-lines", {"id": A}),
        ("patch", "/story-lines/l1", {"title": 42}),
        ("put", "/story-lines/order", {}),
        ("post", "/plan-nodes", {"id": A, "lineId": "l1", "parentId": None, "position": "x"}),
        ("post", "/plan-nodes", {"id": A, "lineId": "l1", "parentId": None, "position": 3}),
        ("patch", "/plan-nodes/n1", {"title": 42}),
        ("put", "/story-lines/l1/node-order", {"nodeIds": ["n6", "n3", "n1"]}),
        ("post", "/plan-nodes/n1/text-refs", {"id": A, "position": 1}),
        ("patch", "/text-refs/ref-n1-1", {"from": {}}),
        ("put", "/plan-nodes/n1/text-refs/order", {}),
    ]
    before = [node["id"] for node in load_work(seeded)["nodes"] if node["lineId"] == "l1" and node["parentId"] is None]
    for method, path, body in cases:
        response = getattr(client, method)(path, json=body)
        assert response.status_code == 422, (method, path, response.text)
    after = [node["id"] for node in load_work(seeded)["nodes"] if node["lineId"] == "l1" and node["parentId"] is None]
    assert after == before


def test_story_line_patch_rejects_explicit_null_without_writing(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    before = next(line for line in load_work(seeded)["lines"] if line["id"] == "l1")
    for field in ("title", "color"):
        response = client.patch("/story-lines/l1", json={field: None})
        assert response.status_code == 422
    after = next(line for line in load_work(seeded)["lines"] if line["id"] == "l1")
    assert after == before


def test_patch_routes_preserve_omitted_fields(seeded: Path) -> None:
    client = TestClient(create_app(seeded))

    line_before = next(line for line in load_work(seeded)["lines"] if line["id"] == "l1")
    assert client.patch("/story-lines/l1", json={"title": "renamed"}).status_code == 200
    line_after = next(line for line in load_work(seeded)["lines"] if line["id"] == "l1")
    assert line_after == {**line_before, "title": "renamed"}

    node_before = next(node for node in load_work(seeded)["nodes"] if node["id"] == "n1")
    assert client.patch("/plan-nodes/n1", json={"title": "node renamed"}).status_code == 200
    node_after = next(node for node in load_work(seeded)["nodes"] if node["id"] == "n1")
    assert node_after["body"] == node_before["body"]
    assert node_after["timePointId"] == node_before["timePointId"]

    ref_before = next(ref for ref in node_after["textRefs"] if ref["id"] == "ref-n1-1")
    assert client.patch(
        "/text-refs/ref-n1-1", json={"to": {"chapterId": "c3"}}
    ).status_code == 200
    ref_after = next(
        ref
        for ref in next(node for node in load_work(seeded)["nodes"] if node["id"] == "n1")[
            "textRefs"
        ]
        if ref["id"] == "ref-n1-1"
    )
    assert ref_after["from"] == ref_before["from"]
    assert ref_after["timePointId"] == ref_before["timePointId"]


def test_plan_node_time_point_survives_reopen_after_patch(seeded: Path) -> None:
    first_client = TestClient(create_app(seeded))

    response = first_client.patch("/plan-nodes/n1", json={"timePointId": "t3"})

    assert response.status_code == 200
    reopened_client = TestClient(create_app(seeded))
    reopened = reopened_client.get("/work")

    assert reopened.status_code == 200
    node = next(item for item in reopened.json()["nodes"] if item["id"] == "n1")
    assert node["timePointId"] == "t3"


def test_reorder_rejects_cross_line_parent_and_incomplete_group(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    cross_line = client.put(
        "/story-lines/l2/node-order", json={"parentId": "n1", "nodeIds": []}
    )
    assert cross_line.status_code == 422
    assert cross_line.json()["error"] == "constraint_violated"

    roots_before = [
        node["id"]
        for node in load_work(seeded)["nodes"]
        if node["lineId"] == "l1" and node["parentId"] is None
    ]
    incomplete = client.put(
        "/story-lines/l1/node-order", json={"parentId": None, "nodeIds": roots_before[:-1]}
    )
    assert incomplete.status_code == 422
    roots_after = [
        node["id"]
        for node in load_work(seeded)["nodes"]
        if node["lineId"] == "l1" and node["parentId"] is None
    ]
    assert roots_after == roots_before


def test_domain_errors_use_honest_codes(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    missing = client.patch("/plan-nodes/nope", json={"title": "x"})
    assert missing.status_code == 404
    assert missing.json()["error"] == "not_found"
    cross_line = client.post(
        "/plan-nodes",
        json={"id": A, "lineId": "l2", "parentId": "n1", "position": 0, "title": "wrong"},
    )
    assert cross_line.status_code == 422
    assert cross_line.json()["error"] == "constraint_violated"


def test_folder_cannot_be_used_as_time_point(seeded: Path) -> None:
    with connect(seeded) as conn:
        folder_id = str(conn.execute("SELECT id FROM time_node WHERE kind='folder' LIMIT 1").fetchone()[0])
    client = TestClient(create_app(seeded))
    response = client.patch("/plan-nodes/n1", json={"timePointId": folder_id})
    assert response.status_code == 422
    assert response.json()["error"] == "constraint_violated"
    assert next(node for node in load_work(seeded)["nodes"] if node["id"] == "n1")["timePointId"] == "t1"


def test_write_lock_timeout_is_fast_typed_response(seeded: Path) -> None:
    client = TestClient(create_app(seeded), raise_server_exceptions=False)
    with connect(seeded) as blocker:
        blocker.execute("BEGIN IMMEDIATE")
        from time import monotonic

        started = monotonic()
        response = client.patch("/plan-nodes/n1", json={"title": "blocked"})
        elapsed = monotonic() - started
    assert elapsed < 1.0
    assert response.status_code == 503
    assert response.json()["error"] == "write_busy"


def test_missing_package_path_is_a_typed_409() -> None:
    client = TestClient(create_app(), raise_server_exceptions=False)
    response = client.get("/work")
    assert response.status_code == 409
    assert response.json() == {"error": "no_package_selected", "detail": "还没有选择作品"}


def test_http_contract_and_duplicate_id_409(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    body = {"id": A, "lineId": "l1", "parentId": None, "position": 3, "title": "new", "body": "", "timePointId": None}
    response = client.post("/plan-nodes", json=body)
    assert response.status_code == 200
    assert response.json() == {"revision": 1}
    duplicate = client.post("/plan-nodes", json=body)
    assert duplicate.status_code == 409
    assert duplicate.json()["error"] == "duplicate_id"


def test_uncovered_story_line_routes_round_trip(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    created = client.post("/story-lines", json={"id": "01ARZ3NDEKTSV4RRFFQ69G5FAR", "position": 2, "title": "新线", "color": "#123456"})
    assert created.status_code == 200
    assert any(line["id"] == "01ARZ3NDEKTSV4RRFFQ69G5FAR" for line in load_work(seeded)["lines"])
    ordered = client.put("/story-lines/order", json={"lineIds": ["l2", "l1", "01ARZ3NDEKTSV4RRFFQ69G5FAR"]})
    assert ordered.status_code == 200
    deleted = client.delete("/story-lines/01ARZ3NDEKTSV4RRFFQ69G5FAR")
    assert deleted.status_code == 200
    assert "01ARZ3NDEKTSV4RRFFQ69G5FAR" not in {line["id"] for line in load_work(seeded)["lines"]}


def test_uncovered_plan_node_and_text_ref_routes_round_trip(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    roots = [node["id"] for node in load_work(seeded)["nodes"] if node["lineId"] == "l1" and node["parentId"] is None]
    assert client.put("/story-lines/l1/node-order", json={"parentId": None, "nodeIds": roots}).status_code == 200
    node_id = "01ARZ3NDEKTSV4RRFFQ69G5FAP"
    assert client.post("/plan-nodes", json={
        "id": node_id, "lineId": "l1", "parentId": None, "position": len(roots), "title": "覆盖节点",
    }).status_code == 200
    ref_id = "01ARZ3NDEKTSV4RRFFQ69G5FAQ"
    created = client.post(f"/plan-nodes/{node_id}/text-refs", json={
        "id": ref_id, "position": 0, "from": {"chapterId": "c1"}, "to": {"chapterId": "c1"},
    })
    assert created.status_code == 200
    assert client.put(f"/plan-nodes/{node_id}/text-refs/order", json={"textRefIds": [ref_id]}).status_code == 200
    assert client.delete(f"/text-refs/{ref_id}").status_code == 200
    assert client.delete(f"/plan-nodes/{node_id}").status_code == 200
    assert node_id not in {node["id"] for node in load_work(seeded)["nodes"]}
