from __future__ import annotations

from concurrent.futures import ThreadPoolExecutor
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.plan import (
    create_plan_node,
    create_text_ref,
    delete_plan_node,
    reorder_plan_nodes,
    reorder_text_refs,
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
        except PackageError as exc:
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


def test_http_contract_and_duplicate_id_409(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    body = {"id": A, "lineId": "l1", "parentId": None, "position": 3, "title": "new", "body": "", "timePointId": None}
    response = client.post("/plan-nodes", json=body)
    assert response.status_code == 200
    assert response.json() == {"revision": 1}
    duplicate = client.post("/plan-nodes", json=body)
    assert duplicate.status_code == 409
    assert duplicate.json()["error"] == "duplicate_id"
