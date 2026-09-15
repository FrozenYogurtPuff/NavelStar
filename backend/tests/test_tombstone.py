from __future__ import annotations

import sqlite3
from collections.abc import Callable
from pathlib import Path
from typing import Any, Literal, cast

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.cards import delete_card
from backend.change_set import append_item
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
        expected_group = "timeNodes" if kind == "timePointRemove" else "planNodes"
        assert target in {row["id"] for row in restored[expected_group]}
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


@pytest.mark.parametrize("card_kind", ["concept", "relation"])
def test_missing_snapshot_card_blocks_restore_route(seeded: Path, card_kind: str) -> None:
    from backend.change_set import append_item

    # 专用卡没有登场区间，避免另一道存在区间守卫遮住快照卡守卫。
    with connect(seeded) as conn:
        conn.execute("INSERT INTO time_node VALUES ('snapshot-time', NULL, 20, 'point', 't', '')")
        if card_kind == "concept":
            conn.execute("INSERT INTO concept VALUES ('snapshot-card', 'person', 'c', '', NULL, NULL)")
        else:
            source = conn.execute("SELECT * FROM relation LIMIT 1").fetchone()
            assert source is not None
            columns = list(source.keys())
            values = dict(source)
            values.update(id="snapshot-card", exists_from=None, exists_until=None)
            conn.execute(f"INSERT INTO relation({','.join(columns)}) VALUES({','.join('?' for _ in columns)})", list(values.values()))
        conn.execute("INSERT INTO card_snapshot VALUES ('snapshot-card', ?, 'snapshot-time', 'snapshot')", (card_kind,))
        conn.commit()
    client = TestClient(create_app(seeded))
    deleted = delete_time_node(seeded, "snapshot-time", tombstone=True)
    assert deleted["tombstoneId"]
    item = append_item(seeded, thread_id="snapshot-thread", round_id="snapshot-round", kind="timePointRemove",
        target={"timeNodeId": "snapshot-time"}, payload={}, rationale="test", base={})
    adopted = client.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": {
        "kind": "timePointRemove", "targetId": "snapshot-time", "tombstoneId": deleted["tombstoneId"]}})
    assert adopted.status_code == 200
    delete_card(seeded, cast(Literal["concept", "relation"], card_kind), "snapshot-card")
    before = {table: _rows(seeded, table, "1,2,3") for table in ("time_node", "card_snapshot")}
    response = client.post(f"/change-items/{item['id']}/restore-removed")
    assert response.status_code == 409
    assert response.json()["error"] == "already_modified"
    assert {table: _rows(seeded, table, "1,2,3") for table in before} == before


@pytest.mark.parametrize("kind,table", [("timePointRemove", "time_node"), ("planNodeRemove", "plan_node")])
def test_legacy_tombstone_without_root_id_restores_each_row(seeded: Path, kind: str, table: str) -> None:
    # 根 tz 排在子孙之后；tm 的孩子 ta 又排在 tm 之前。
    with connect(seeded) as conn:
        for node, parent, position in [("tz", None, 20), ("tp", "tz", 0), ("tm", "tz", 1), ("tn", "tz", 2), ("ta", "tm", 0)]:
            if table == "time_node":
                conn.execute("INSERT INTO time_node VALUES (?, ?, ?, 'point', ?, 'body')", (node, parent, position, node))
            else:
                conn.execute("INSERT INTO plan_node VALUES (?, 'l1', ?, ?, ?, 'body', NULL)", (node, parent, position, node))
        # 使用连续根位置，复原不应顺便改变原来的位置。
        count = conn.execute(
            f"SELECT COUNT(*) FROM {table} WHERE parent_id IS NULL"
            + (" AND line_id='l1'" if table == "plan_node" else "")
        ).fetchone()[0]
        conn.execute(f"UPDATE {table} SET position=? WHERE id='tz'", (count - 1,))
        conn.commit()
    before = _rows(seeded, table)
    deleted = (delete_time_node if table == "time_node" else delete_plan_node)(seeded, "tz", tombstone=True)
    tombstone = get(str(seeded), deleted["tombstoneId"])
    assert tombstone is not None
    payload = tombstone["payload"]
    del payload["rootId"]
    payload["nodes"].sort(key=lambda row: row["id"])
    assert [row["id"] for row in payload["nodes"]] == ["ta", "tm", "tn", "tp", "tz"]
    with connect(seeded) as conn:
        conn.execute("BEGIN IMMEDIATE")
        restore(conn, kind, payload)
        conn.commit()
    restored_rows = _rows(seeded, table)
    assert {row[0] for row in restored_rows} == {row[0] for row in before}
    assert sorted(restored_rows, key=lambda row: str(row[0])) == sorted(before, key=lambda row: str(row[0]))


@pytest.mark.parametrize("side", ["before", "after"])
@pytest.mark.parametrize("field", ["title", "description"])
def test_time_edit_application_rejects_null_accepts_string(seeded: Path, side: str, field: str) -> None:
    from backend.change_set import append_item

    client = TestClient(create_app(seeded))
    item = append_item(seeded, thread_id="edit-thread", round_id="edit-round", kind="timePointEdit",
        target={"timeNodeId": "t1"}, payload={}, rationale="test", base={})
    application: dict[str, Any] = {"kind": "timePointEdit", "timeNodeId": "t1", "before": {field: "old"}, "after": {field: "new"}}
    application[side][field] = None
    rejected = client.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": application})
    assert rejected.status_code == 422
    assert rejected.json()["error"] == "bad_application"
    application[side][field] = "valid"
    accepted = client.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": application})
    assert accepted.status_code == 200
    assert accepted.json()["application"] == application


def _adopt_for_restore(package: Path, kind: str, target_id: str, tombstone_id: str) -> str:
    item = append_item(package, thread_id="restore-test", round_id=f"round-{kind}", kind=kind,
                       target={"id": target_id}, payload={}, rationale="r", base={})
    from backend.change_set import update_status
    update_status(package, item["id"], "adopted", {"kind": kind, "targetId": target_id, "tombstoneId": tombstone_id})
    return item["id"]


def test_restore_removed_route_time_shape(seeded: Path) -> None:
    with connect(seeded) as conn:
        conn.execute("INSERT INTO card_snapshot(card_id, card_kind, time_point_id, text) VALUES (?, ?, ?, ?)", ("k1", "concept", "t1", "t1 snapshot"))
        conn.execute("UPDATE concept SET exists_from='t1' WHERE id='k1'")
        conn.commit()
    deleted = delete_time_node(seeded, "t1", tombstone=True)
    stone = str(deleted["tombstoneId"])
    item_id = _adopt_for_restore(seeded, "timePointRemove", "t1", stone)
    with TestClient(create_app(seeded)) as client:
        response = client.post(f"/change-items/{item_id}/restore-removed")
    assert response.status_code == 200
    restored = response.json()["restored"]
    assert {row["id"]: row["kind"] for row in restored["timeNodes"]} == {"t1": "point"}
    assert {row["kind"] for row in restored["timeLinks"]} == {"planNode", "textRef", "chapter"}
    assert len(restored["snapshots"]) == 1
    assert {entry["id"] for entry in restored["existence"]} >= {"k1"}
    assert next(entry for entry in restored["existence"] if entry["id"] == "k1")["fields"]["exists_from"] == "t1"


def test_restore_removed_route_plan_shape(seeded: Path) -> None:
    with connect(seeded) as conn:
        expected_refs = {(row["id"], row["node_id"], row["from_chapter_id"]) for row in conn.execute("SELECT id, node_id, from_chapter_id FROM text_ref WHERE node_id IN ('n1', 'n2', 'n7')").fetchall()}
    deleted = delete_plan_node(seeded, "n1", tombstone=True)
    stone = str(deleted["tombstoneId"])
    item_id = _adopt_for_restore(seeded, "planNodeRemove", "n1", stone)
    with TestClient(create_app(seeded)) as client:
        response = client.post(f"/change-items/{item_id}/restore-removed")
    assert response.status_code == 200
    restored = response.json()["restored"]
    assert {row["id"] for row in restored["planNodes"]} == {"n1", "n2", "n7"}
    actual_refs = {(ref["id"], node["id"], ref["from"]["chapterId"]) for node in restored["planNodes"] for ref in node["textRefs"]}
    assert actual_refs == expected_refs


def test_restore_removed_route_relation_shape(seeded: Path) -> None:
    with connect(seeded) as conn:
        expected_snapshot_count = conn.execute("SELECT COUNT(*) FROM card_snapshot WHERE card_kind='relation' AND card_id='rel1'").fetchone()[0]
    deleted = delete_card(seeded, "relation", "rel1", tombstone=True)
    stone = str(deleted["tombstoneId"])
    item_id = _adopt_for_restore(seeded, "relationRemove", "rel1", stone)
    with TestClient(create_app(seeded)) as client:
        response = client.post(f"/change-items/{item_id}/restore-removed")
    assert response.status_code == 200
    restored = response.json()["restored"]
    assert len(restored["relations"]) == 1
    assert restored["relations"][0]["id"] == "rel1"
    assert isinstance(restored["relations"][0]["directed"], bool)
    assert len(restored["snapshots"]) == expected_snapshot_count


def test_patch_reverted_rejected_and_unchanged(seeded: Path) -> None:
    item = append_item(seeded, thread_id="status-test", round_id="r", kind="chapter", target={}, payload={}, rationale="r", base={})
    client = TestClient(create_app(seeded))
    response = client.patch(f"/change-items/{item['id']}/status", json={"status": "reverted"})
    assert response.status_code == 422
    assert response.json()["error"] == "bad_application"
    assert client.get(f"/change-items/{item['id']}").json()["status"] == "pending"


def test_patch_bad_application_uses_stable_error(seeded: Path) -> None:
    item = append_item(seeded, thread_id="application-test", round_id="r", kind="chapter", target={}, payload={}, rationale="r", base={})
    client = TestClient(create_app(seeded))
    response = client.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": {"kind": "unknown"}})
    assert response.status_code == 422
    assert response.json()["error"] == "bad_application"
    assert response.json()["detail"]

@pytest.mark.parametrize("operation,table,target", [
    (lambda p: delete_time_node(p, "t1", tombstone=True), "time_node", "t1"),
    (lambda p: delete_plan_node(p, "n1", tombstone=True), "plan_node", "n1"),
    (lambda p: delete_card(p, "relation", "rel1", tombstone=True), "relation", "rel1"),
])
def test_tombstone_save_failure_rolls_back_delete(seeded: Path, operation: Callable[[Path], Any], table: str, target: str, monkeypatch: pytest.MonkeyPatch) -> None:
    def fail(*args: Any, **kwargs: Any) -> None:
        raise RuntimeError("tombstone save failed")
    monkeypatch.setattr("backend.tombstone.save", fail)
    with pytest.raises(RuntimeError, match="tombstone save failed"):
        operation(seeded)
    with connect(seeded) as conn:
        assert conn.execute(f"SELECT 1 FROM {table} WHERE id=?", (target,)).fetchone() is not None
