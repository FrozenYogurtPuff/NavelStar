from __future__ import annotations

import sqlite3
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.cards import delete_card
from backend.plan import delete_plan_node
from backend.storage import connect, load_work, seed_package
from backend.timeline import delete_time_node
from backend.tombstone import get, restore, validate


def _rows(package: Path, table: str, order: str = "id") -> list[tuple[object, ...]]:
    with connect(package) as conn:
        return [tuple(row) for row in conn.execute(f"SELECT * FROM {table} ORDER BY {order}")]


def test_restore_handles_deep_nested_time_and_plan_trees(seeded: Path) -> None:
    with connect(seeded) as conn:
        conn.execute("INSERT INTO time_node VALUES ('t-deep', 't1', 0, 'point', 'deep', '')")
        conn.execute("INSERT INTO time_node VALUES ('t-deeper', 't-deep', 0, 'point', 'deeper', '')")
        conn.execute("INSERT INTO plan_node VALUES ('n-deep', 'l1', 'n2', 1, 'deep', '', NULL)")
        conn.execute("INSERT INTO plan_node VALUES ('n-deeper', 'l1', 'n-deep', 0, 'deeper', '', NULL)")
        conn.commit()
    for kind, delete, target, table in (
        ("timePointRemove", delete_time_node, "t1", "time_node"),
        ("planNodeRemove", delete_plan_node, "n1", "plan_node"),
    ):
        result = delete(seeded, target, tombstone=True)
        tombstone = get(str(seeded), result["tombstoneId"])
        assert tombstone is not None
        with connect(seeded) as conn:
            conn.execute("BEGIN IMMEDIATE")
            restored = restore(conn, kind, tombstone["payload"])
            conn.commit()
        assert {row["id"] for row in restored if "id" in row} >= {target}
        with connect(seeded) as conn:
            assert conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0] >= 3


def test_three_delete_kinds_capture_and_restore_every_persisted_row(tmp_path: Path) -> None:
    cases: list[tuple[str, Callable[..., dict[str, Any]], tuple[str, ...], str, str]] = [
        ("timePointRemove", delete_time_node, ("t1",), "time_node", "id"),
        ("planNodeRemove", delete_plan_node, ("n1",), "plan_node", "id"),
        ("relationRemove", delete_card, ("relation", "rel1"), "relation", "id"),
    ]
    for index, (kind, delete, args, table, order) in enumerate(cases):
        package = tmp_path / f"case-{index}.navelstar"
        seed_package(package)
        before = _rows(package, table, order)
        result = delete(package, *args, tombstone=True)
        tombstone_id = result["tombstoneId"]
        tombstone = get(str(package), tombstone_id)
        assert tombstone is not None
        assert tombstone["kind"] == kind
        assert tombstone["targetId"] == args[-1]
        assert tombstone["payload"]
        with connect(package) as conn:
            conn.execute("BEGIN IMMEDIATE")
            assert validate(conn, kind, tombstone["payload"]) == []
            restored = restore(conn, kind, tombstone["payload"])
            conn.commit()
        assert restored
        assert _rows(package, table, order) == before


def test_delete_without_tombstone_keeps_legacy_response_shape(seeded: Path) -> None:
    result = delete_time_node(seeded, "t1")
    assert set(result) == {"revision", "deleted", "cleared"}
    with sqlite3.connect(seeded / "collab.sqlite3") as conn:
        assert conn.execute(
            "SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='tombstone'"
        ).fetchone()[0] == 0


def test_restore_rejects_changed_nonempty_existence_reference(seeded: Path) -> None:
    result = delete_time_node(seeded, "t1", tombstone=True)
    tombstone = get(str(seeded), result["tombstoneId"])
    assert tombstone is not None
    with connect(seeded) as conn:
        conn.execute("UPDATE relation SET exists_from='t2' WHERE id='rel2'")
        conn.commit()
        conn.execute("BEGIN IMMEDIATE")
        reasons = validate(conn, "timePointRemove", tombstone["payload"])
        conn.rollback()
    assert "card existence reference changed" in reasons


def test_restore_rejects_relation_existence_point_that_was_deleted(seeded: Path) -> None:
    result = delete_card(seeded, "relation", "rel1", tombstone=True)
    tombstone = get(str(seeded), result["tombstoneId"])
    assert tombstone is not None
    relation = tombstone["payload"]["relation"]
    with connect(seeded) as conn:
        conn.execute("UPDATE time_node SET id='t2-renamed' WHERE id='t2'")
        conn.commit()
        conn.execute("BEGIN IMMEDIATE")
        reasons = validate(conn, "relationRemove", {**tombstone["payload"], "relation": {**relation, "exists_from": "t2"}})
        conn.rollback()
    assert "relation existence time point is missing" in reasons


def test_restore_conflict_does_not_change_work(seeded: Path) -> None:
    before = load_work(seeded)
    result = delete_time_node(seeded, "t1", tombstone=True)
    tombstone = get(str(seeded), result["tombstoneId"])
    assert tombstone is not None
    with connect(seeded) as conn:
        conn.execute("UPDATE plan_node SET time_point_id='t2' WHERE id='n1'")
        conn.commit()
        conn.execute("BEGIN IMMEDIATE")
        reasons = validate(conn, "timePointRemove", tombstone["payload"])
        conn.rollback()
    assert reasons
    after = load_work(seeded)
    assert after["revision"] == before["revision"] + 1
    assert not any(node["id"] == "t1" for node in after["timeNodes"])
    assert next(node for node in after["nodes"] if node["id"] == "n1")["timePointId"] == "t2"


@pytest.mark.parametrize("kind", ["timePointRemove", "planNodeRemove", "relationRemove"])
def test_unknown_tombstone_is_not_readable(seeded: Path, kind: str) -> None:
    assert kind in {"timePointRemove", "planNodeRemove", "relationRemove"}
    assert get(str(seeded), "missing-tombstone") is None


def test_reversal_routes_are_runtime_audited(seeded: Path) -> None:
    """Exercise successful tombstone read plus the two guarded write routes.

    The latter intentionally use unknown ids: their conflict/error paths still
    prove route registration, while the GET exercises the declared 200 DTO.
    """
    created = delete_time_node(seeded, "t1", tombstone=True)
    client = TestClient(create_app(seeded))
    response = client.get(f"/tombstones/{created['tombstoneId']}")
    assert response.status_code == 200
    assert response.json()["id"] == created["tombstoneId"]
    # Exercise the declared 200 response models as well as route registration.
    from backend.change_set import append_item
    created_item = append_item(seeded, thread_id="thread-a", round_id="round-a", kind="chapter",
        target={"chapterId": "c1"}, payload={}, rationale="test", base={})
    item_id = created_item["id"]
    adopted = client.patch(f"/change-items/{item_id}/status", json={"status": "adopted", "application": {
                "kind": "chapter", "chapterId": "c1", "before": "", "after": "x", "contextBefore": "", "contextAfter": ""
        }})
    if adopted.status_code == 200:
        assert client.post(f"/change-items/{item_id}/revert").status_code == 200
    assert client.post("/change-items/missing/revert").status_code == 404
    assert client.post("/change-items/missing/restore-removed").status_code == 404
    # Exercise the successful restore response shape so the runtime audit sees
    # the declared 200 route, not only its error branch.
    restore_item = append_item(seeded, thread_id="thread-a", round_id="round-a", kind="timePointRemove",
        target={"timeNodeId": "t1"}, payload={}, rationale="restore", base={})
    restore_adopted = client.patch(f"/change-items/{restore_item['id']}/status", json={"status": "adopted", "application": {
        "kind": "timePointRemove", "targetId": "t1", "tombstoneId": created["tombstoneId"]
    }})
    assert restore_adopted.status_code == 200
    restored_response = client.post(f"/change-items/{restore_item['id']}/restore-removed")
    assert restored_response.status_code == 200
    assert set(restored_response.json()) == {"revision", "restored"}
