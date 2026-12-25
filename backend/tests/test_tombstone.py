from __future__ import annotations

import json
import sqlite3
from collections.abc import Callable
from pathlib import Path
from typing import Any, Literal, cast

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.cards import delete_card
from backend.change_set import _open as open_collab
from backend.change_set import append_item
from backend.history import list_versions
from backend.manuscript import delete_beat, delete_chapter
from backend.plan import delete_plan_node
from backend.storage import connect, create_package, load_work, sample_seed, seed_package
from backend.timeline import delete_time_node
from backend.tombstone import get, restore, validate


def _saved_besides_the_days_first(package: Path) -> int:
    """历史版本里除「当天第一次改动前」以外的那几份。提议卡上撤回删除（`restore-removed`）改的是书、标着打点（NOWRITE 清点，12-25）：
    打点在写之前，被拒（409）时当天那一份可能已经打了——宁可多一份、不能少一份（单子 order-be-nowrite「不做的」）；别的一份都不该多。"""
    return len([one for one in list_versions(package) if one["source"] != "session"])


def _rows(package: Path, table: str, order: str = "id") -> list[tuple[object, ...]]:
    with connect(package) as conn:
        return [tuple(row) for row in conn.execute(f"SELECT * FROM {table} ORDER BY {order}")]


def test_restore_handles_deep_nested_time_and_plan_trees(seeded: Path) -> None:
    with connect(seeded) as conn:
        conn.execute("INSERT INTO time_node VALUES ('t-deep', 't1', 0, 'point', 'deep', '')")
        conn.execute("INSERT INTO time_node VALUES ('t-deeper', 't-deep', 0, 'point', 'deeper', '')")
        conn.execute("INSERT INTO plan_node(id,line_id,parent_id,position,title,body,time_point_id) VALUES ('n-deep', 'l1', 'n2', 1, 'deep', '', NULL)")
        conn.execute("INSERT INTO plan_node(id,line_id,parent_id,position,title,body,time_point_id) VALUES ('n-deeper', 'l1', 'n-deep', 0, 'deeper', '', NULL)")
        conn.commit()
    for kind, delete, target, table in (("timePointRemove", delete_time_node, "t1", "time_node"), ("planNodeRemove", delete_plan_node, "n1", "plan_node")):
        before_rows = _rows(seeded, table)
        result = delete(seeded, target, tombstone=True)
        tombstone = get(str(seeded), result["tombstoneId"])
        assert tombstone is not None
        with connect(seeded) as conn:
            conn.execute("BEGIN IMMEDIATE")
            restored = restore(conn, kind, tombstone["payload"])
            conn.commit()
        expected_group = "timeNodes" if kind == "timePointRemove" else "planNodes"
        assert target in {row["id"] for row in restored[expected_group]}
        assert _rows(seeded, table) == before_rows

def test_three_delete_kinds_capture_and_restore_every_persisted_row(tmp_path: Path) -> None:
    cases: list[tuple[str, Any, tuple[str, ...], tuple[str, ...]]] = [
        ("timePointRemove", delete_time_node, ("t1",), ("time_node", "plan_node", "text_ref", "chapter", "card_snapshot", "concept", "relation")),
        ("planNodeRemove", delete_plan_node, ("n1",), ("plan_node", "text_ref")),
        ("relationRemove", delete_card, ("relation", "rel1"), ("relation", "card_snapshot")),
    ]
    for index, (kind, delete, args, tables) in enumerate(cases):
        package = tmp_path / f"case-{index}.navelstar"
        seed_package(package)
        with connect(package) as conn:
            if kind == "timePointRemove":
                conn.execute("UPDATE plan_node SET time_point_id='t1' WHERE id='n1'")
                conn.execute("UPDATE text_ref SET time_point_id='t1' WHERE id='r1'")
                conn.execute("UPDATE chapter SET time_point_id='t1' WHERE id='c1'")
                conn.execute("INSERT INTO card_snapshot(card_id,card_kind,time_point_id,text) VALUES ('k1','concept','t1','before')")
                conn.execute("UPDATE concept SET exists_from='t1' WHERE id='k1'")
                conn.execute("UPDATE relation SET exists_until='t1' WHERE id='rel1'")
            elif kind == "planNodeRemove":
                conn.execute("UPDATE text_ref SET node_id='n1' WHERE id='r1'")
            else:
                conn.execute("INSERT INTO card_snapshot(card_id,card_kind,time_point_id,text) VALUES ('rel1','relation','t1','before')")
            conn.commit()
        before = {table: _rows(package, table, "card_kind, card_id, time_point_id" if table == "card_snapshot" else "id") for table in tables}
        result = delete(package, *args, tombstone=True)
        tombstone = get(str(package), result["tombstoneId"])
        assert tombstone is not None
        with connect(package) as conn:
            conn.execute("BEGIN IMMEDIATE")
            assert validate(conn, kind, tombstone["payload"]) == []
            assert restore(conn, kind, tombstone["payload"])
            conn.commit()
        assert {table: _rows(package, table, "card_kind, card_id, time_point_id" if table == "card_snapshot" else "id") for table in tables} == before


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


def test_unknown_tombstone_is_not_readable(seeded: Path) -> None:
    with open_collab(seeded) as conn:
        from backend.tombstone import ensure_table
        ensure_table(conn)
        before = [tuple(row) for row in conn.execute("SELECT * FROM tombstone ORDER BY id")]
    response = TestClient(create_app(seeded)).get("/tombstones/missing-tombstone")
    assert response.status_code == 404
    with open_collab(seeded) as conn:
        assert [tuple(row) for row in conn.execute("SELECT * FROM tombstone ORDER BY id")] == before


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
    assert adopted.status_code == 200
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
            conn.execute("INSERT INTO concept(id, title, type, description) VALUES ('snapshot-card', 'person', 'person', 'c')")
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
                conn.execute("INSERT INTO plan_node(id,line_id,parent_id,position,title,body,time_point_id) VALUES (?, 'l1', ?, ?, ?, 'body', NULL)", (node, parent, position, node))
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


@pytest.mark.parametrize("kind", ["timePointRemove", "planNodeRemove"])
def test_restore_route_root_id_preserves_deep_tree(seeded: Path, kind: str) -> None:
    table = "time_node" if kind == "timePointRemove" else "plan_node"
    with connect(seeded) as conn:
        for node, parent, position in [("tz", None, 20), ("tp", "tz", 0), ("tm", "tz", 1), ("tn", "tz", 2), ("ta", "tm", 0)]:
            if kind == "timePointRemove":
                conn.execute("INSERT INTO time_node VALUES (?, ?, ?, 'point', ?, 'body')", (node, parent, position, node))
            else:
                conn.execute("INSERT INTO plan_node(id,line_id,parent_id,position,title,body,time_point_id) VALUES (?, 'l1', ?, ?, ?, 'body', NULL)", (node, parent, position, node))
        count = conn.execute(f"SELECT COUNT(*) FROM {table} WHERE parent_id IS NULL" + (" AND line_id='l1'" if kind == "planNodeRemove" else "")).fetchone()[0]
        conn.execute(f"UPDATE {table} SET position=? WHERE id='tz'", (count - 1,))
        conn.commit()
    before = _rows(seeded, table)
    delete = delete_time_node if kind == "timePointRemove" else delete_plan_node
    deleted = delete(seeded, "tz", tombstone=True)
    tombstone = get(str(seeded), deleted["tombstoneId"]); assert tombstone is not None
    tombstone["payload"]["nodes"].sort(key=lambda row: row["id"])
    with sqlite3.connect(seeded / "collab.sqlite3") as conn:
        conn.execute("UPDATE tombstone SET payload_json=? WHERE id=?", (json.dumps(tombstone["payload"], ensure_ascii=False), deleted["tombstoneId"])); conn.commit()
    client = TestClient(create_app(seeded))
    item = append_item(seeded, thread_id="root-thread", round_id="root-round", kind=kind, target={}, payload={}, rationale="r", base={})
    application = {"kind": kind, "targetId": "tz", "tombstoneId": deleted["tombstoneId"]}
    assert client.patch(f"/change-items/{item['id']}/status", json={"status":"adopted", "application":application}).status_code == 200
    assert client.post(f"/change-items/{item['id']}/restore-removed").status_code == 200
    assert sorted(_rows(seeded, table), key=str) == sorted(before, key=str)


def _adopt_for_restore(package: Path, kind: str, target_id: str, tombstone_id: str) -> str:
    item = append_item(package, thread_id="restore-test", round_id=f"round-{kind}", kind={"chapterRemove":"chapter.remove","beatRemove":"beat.remove","timePointRemove":"time.point.remove","planNodeRemove":"plan.node.remove","relationRemove":"relation.remove"}[kind],
                       target={"id": target_id}, payload={}, rationale="r", base={})
    from backend.change_set import update_status
    update_status(package, item["id"], "adopted", {"kind": kind, "targetId": target_id, "tombstoneId": tombstone_id})
    return item["id"]


def test_restore_removed_time_rejects_missing_card(seeded: Path) -> None:
    with connect(seeded) as conn:
        conn.execute("UPDATE concept SET exists_from='t1' WHERE id='k1'")
        conn.commit()
    deleted = delete_time_node(seeded, "t1", tombstone=True)
    item_id = _adopt_for_restore(seeded, "timePointRemove", "t1", str(deleted["tombstoneId"]))
    delete_card(seeded, "concept", "k1")
    before_work = load_work(seeded)
    before_versions = _saved_besides_the_days_first(seeded)
    with TestClient(create_app(seeded)) as client:
        response = client.post(f"/change-items/{item_id}/restore-removed")
    assert response.status_code == 409
    assert response.json()["error"] == "already_modified"
    assert "card is missing" in str(response.json()["detail"])
    assert load_work(seeded) == before_work
    assert _saved_besides_the_days_first(seeded) == before_versions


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
    assert restored["snapshots"] == [{"cardId": "k1", "cardKind": "concept", "timePointId": "t1", "text": "t1 snapshot"}]
    assert {entry["id"] for entry in restored["existence"]} >= {"k1"}
    fields = next(entry for entry in restored["existence"] if entry["id"] == "k1")["fields"]
    assert fields == {"existsFrom": "t1"}
    assert "exists_from" not in fields and "exists_until" not in fields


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


def _restore_relation_after_deleting_time(seeded: Path, time_id: str) -> tuple[Any, dict[str, Any], dict[str, Any], int]:
    deleted = delete_card(seeded, "relation", "rel1", tombstone=True)
    tombstone = get(str(seeded), deleted["tombstoneId"])
    assert tombstone is not None
    item_id = _adopt_for_restore(seeded, "relationRemove", "rel1", str(deleted["tombstoneId"]))
    delete_time_node(seeded, time_id)
    before_work = load_work(seeded)
    before_versions = _saved_besides_the_days_first(seeded)
    with TestClient(create_app(seeded)) as client:
        response = client.post(f"/change-items/{item_id}/restore-removed")
    return response, tombstone, before_work, before_versions


def test_restore_removed_relation_rejects_missing_snapshot_time_point(seeded: Path) -> None:
    response, tombstone, before_work, before_versions = _restore_relation_after_deleting_time(seeded, "t5")
    assert any(row["time_point_id"] == "t5" for row in tombstone["payload"]["snapshots"])
    assert response.status_code == 409
    detail = str(response.json()["detail"])
    assert "snapshot time point is missing" in detail
    assert "relation existence time point is missing" not in detail
    assert load_work(seeded) == before_work
    assert _saved_besides_the_days_first(seeded) == before_versions


def test_restore_removed_relation_rejects_missing_existence_time_point(seeded: Path) -> None:
    with connect(seeded) as conn:
        conn.execute("UPDATE relation SET exists_from='t2' WHERE id='rel1'")
        conn.commit()
    response, tombstone, before_work, before_versions = _restore_relation_after_deleting_time(seeded, "t2")
    assert tombstone["payload"]["relation"]["exists_from"] == "t2"
    assert all(row["time_point_id"] != "t2" for row in tombstone["payload"]["snapshots"])
    assert response.status_code == 409
    detail = str(response.json()["detail"])
    assert "relation existence time point is missing" in detail
    assert "snapshot time point is missing" not in detail
    assert load_work(seeded) == before_work
    assert _saved_besides_the_days_first(seeded) == before_versions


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

def _restore_conflict_mutators() -> dict[str, Callable[[Path, dict[str, Any]], None]]:
    def time_reoccupy(package: Path, payload: dict[str, Any]) -> None:
        node = payload["nodes"][0]
        with connect(package) as conn:
            max_position = conn.execute("SELECT COALESCE(MAX(position), -1) FROM time_node WHERE parent_id IS NULL").fetchone()[0]
            conn.execute("INSERT INTO time_node(id, parent_id, position, kind, title, description) VALUES (?, NULL, ?, ?, ?, ?)", (node["id"], max_position + 1, node["kind"], node["title"], node["description"]))
            conn.commit()

    def time_order(package: Path, payload: dict[str, Any]) -> None:
        siblings = payload["siblingsAfter"]
        with connect(package) as conn:
            if len(siblings) < 2:
                pytest.fail("time fixture needs two siblings")
            conn.execute("DELETE FROM time_node WHERE id=?", (siblings[0],))
            conn.commit()

    def time_parent(package: Path, payload: dict[str, Any]) -> None:
        parent = payload["rootParentId"]
        if parent is None:
            pytest.fail("time fixture needs a parent")
        with connect(package) as conn:
            conn.execute("DELETE FROM time_node WHERE id=?", (parent,))
            conn.commit()

    def time_snapshot(package: Path, payload: dict[str, Any]) -> None:
        with connect(package) as conn:
            conn.execute("INSERT INTO card_snapshot(card_id, card_kind, time_point_id, text) VALUES ('k1', 'concept', 't1', 'occupied')")
            conn.commit()

    def plan_line(package: Path, payload: dict[str, Any]) -> None:
        with connect(package) as conn:
            conn.execute("DELETE FROM story_line WHERE id=?", (payload["nodes"][0]["line_id"],))
            conn.commit()

    def plan_order(package: Path, payload: dict[str, Any]) -> None:
        siblings = payload["siblingsAfter"]
        with connect(package) as conn:
            if len(siblings) < 2:
                pytest.fail("plan fixture needs two siblings")
            conn.execute("DELETE FROM plan_node WHERE id=?", (siblings[0],))
            conn.commit()

    def plan_chapter(package: Path, payload: dict[str, Any]) -> None:
        ref = payload["textRefs"][0]
        with connect(package) as conn:
            conn.execute("DELETE FROM chapter WHERE id=?", (ref["from_chapter_id"],))
            conn.commit()

    def relation_exists(package: Path, payload: dict[str, Any]) -> None:
        row = payload["relation"]
        with connect(package) as conn:
            conn.execute("INSERT INTO relation(id, a_id, b_id, type, directed, description, exists_from, exists_until) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", (row["id"], row["a_id"], row["b_id"], row["type"], 0, row["description"], row.get("exists_from"), row.get("exists_until")))
            conn.commit()

    def relation_endpoint(package: Path, payload: dict[str, Any]) -> None:
        row = payload["relation"]
        with connect(package) as conn:
            conn.execute("DELETE FROM concept WHERE id=?", (row["a_id"],))
            conn.commit()

    return {
        "time-id-reused": time_reoccupy, "time-order-changed": time_order,
        "time-parent-missing": time_parent, "time-snapshot-occupied": time_snapshot,
        "plan-line-missing": plan_line, "plan-order-changed": plan_order,
        "plan-chapter-missing": plan_chapter, "relation-id-reused": relation_exists,
        "relation-endpoint-missing": relation_endpoint,
    }


@pytest.mark.parametrize("case_id,kind,delete,target,mutator,prepare", [
    ("time-id-reused", "timePointRemove", delete_time_node, "t1", "time-id-reused", None),
    ("time-order-changed", "timePointRemove", delete_time_node, "t1", "time-order-changed", None),
    ("time-snapshot-occupied", "timePointRemove", delete_time_node, "t1", "time-snapshot-occupied", "snapshot"),
    ("plan-order-changed", "planNodeRemove", delete_plan_node, "n1", "plan-order-changed", None),
    ("plan-chapter-missing", "planNodeRemove", delete_plan_node, "n1", "plan-chapter-missing", None),
    ("relation-id-reused", "relationRemove", delete_card, "rel1", "relation-id-reused", None),
    ("relation-endpoint-missing", "relationRemove", delete_card, "rel1", "relation-endpoint-missing", None),
])
def test_restore_removed_route_rejects_every_modified_precondition(seeded: Path, case_id: str, kind: str, delete: Callable[..., dict[str, Any]], target: str, mutator: str, prepare: str | None) -> None:
    if prepare == "snapshot":
        with connect(seeded) as conn:
            conn.execute("INSERT INTO card_snapshot(card_id, card_kind, time_point_id, text) VALUES ('k1', 'concept', 't1', 'original')")
            conn.commit()
    args: tuple[Any, ...] = (target,) if kind != "relationRemove" else ("relation", target)
    deleted = delete(seeded, *args, tombstone=True)
    stone = get(str(seeded), deleted["tombstoneId"])
    assert stone is not None
    if prepare == "snapshot":
        assert stone["payload"]["references"]["snapshots"]
    item_id = _adopt_for_restore(seeded, kind, target, str(deleted["tombstoneId"]))
    _restore_conflict_mutators()[mutator](seeded, stone["payload"])
    changed = load_work(seeded)
    history_before = _saved_besides_the_days_first(seeded)
    with TestClient(create_app(seeded)) as client:
        response = client.post(f"/change-items/{item_id}/restore-removed")
    assert response.status_code == 409, case_id
    assert response.json()["error"] == "already_modified"
    assert load_work(seeded) == changed
    assert _saved_besides_the_days_first(seeded) == history_before


def test_restore_route_does_not_create_history_before_validation(seeded: Path) -> None:
    deleted = delete_time_node(seeded, "t1", tombstone=True)
    item_id = _adopt_for_restore(seeded, "timePointRemove", "t1", str(deleted["tombstoneId"]))
    stone = get(str(seeded), deleted["tombstoneId"])
    assert stone is not None
    _restore_conflict_mutators()["time-id-reused"](seeded, stone["payload"])
    before = _saved_besides_the_days_first(seeded)
    with TestClient(create_app(seeded)) as client:
        response = client.post(f"/change-items/{item_id}/restore-removed")
    assert response.status_code == 409
    assert _saved_besides_the_days_first(seeded) == before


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


def _assert_restore_conflict(
    package: Path, kind: str, target: str, tombstone_id: str,
    mutate: Callable[[sqlite3.Connection], None], expected_reason: str,
) -> None:
    stone = get(str(package), tombstone_id)
    assert stone is not None
    assert stone["payload"]["siblingsAfter"] == []
    item_id = _adopt_for_restore(package, kind, target, tombstone_id)
    with connect(package) as conn:
        mutate(conn)
        conn.commit()
    before = load_work(package)
    history_before = _saved_besides_the_days_first(package)
    with TestClient(create_app(package)) as client:
        response = client.post(f"/change-items/{item_id}/restore-removed")
    assert response.status_code == 409
    assert response.json()["error"] == "already_modified"
    assert response.json()["detail"] == [expected_reason]
    assert load_work(package) == before
    assert _saved_besides_the_days_first(package) == history_before


def test_restore_time_parent_missing(seeded: Path) -> None:
    with connect(seeded) as conn:
        position = conn.execute("SELECT COALESCE(MAX(position), -1)+1 FROM time_node WHERE parent_id IS NULL").fetchone()[0]
        conn.execute("INSERT INTO time_node(id,parent_id,position,kind,title,description) VALUES ('F',NULL,?,'folder','F','')", (position,))
        conn.execute("INSERT INTO time_node(id,parent_id,position,kind,title,description) VALUES ('P','F',0,'point','P','')")
        conn.commit()
    deleted = delete_time_node(seeded, "P", tombstone=True)

    def mutate(conn: sqlite3.Connection) -> None:
        conn.execute("DELETE FROM time_node WHERE id='F'")

    _assert_restore_conflict(seeded, "timePointRemove", "P", deleted["tombstoneId"], mutate, "time parent is missing")


def test_restore_plan_line_missing(seeded: Path) -> None:
    with connect(seeded) as conn:
        position = conn.execute("SELECT COALESCE(MAX(position), -1)+1 FROM story_line").fetchone()[0]
        conn.execute("INSERT INTO story_line(id,position,title,color) VALUES ('L',?,'L','#000000')", (position,))
        conn.execute("INSERT INTO plan_node(id,line_id,parent_id,position,title,body,time_point_id) VALUES ('N','L',NULL,0,'N','',NULL)")
        conn.commit()
    deleted = delete_plan_node(seeded, "N", tombstone=True)

    def mutate(conn: sqlite3.Connection) -> None:
        conn.execute("DELETE FROM story_line WHERE id='L'")

    _assert_restore_conflict(seeded, "planNodeRemove", "N", deleted["tombstoneId"], mutate, "story line is missing")


def test_restore_plan_id_reused(seeded: Path) -> None:
    # 同 id 放在另一条线上，原兄弟顺序不变，只有 id 闸门会拒绝。
    deleted = delete_plan_node(seeded, "n1", tombstone=True)
    item_id = _adopt_for_restore(seeded, "planNodeRemove", "n1", deleted["tombstoneId"])
    with connect(seeded) as conn:
        position = conn.execute("SELECT COALESCE(MAX(position), -1)+1 FROM story_line").fetchone()[0]
        conn.execute("INSERT INTO story_line(id,position,title,color) VALUES ('reuse-line',?,'reuse','#000000')", (position,))
        conn.execute("INSERT INTO plan_node(id,line_id,parent_id,position,title,body,time_point_id) VALUES ('n1','reuse-line',NULL,0,'reused','',NULL)")
        conn.commit()
    before = load_work(seeded)
    history_before = _saved_besides_the_days_first(seeded)
    with TestClient(create_app(seeded)) as client:
        response = client.post(f"/change-items/{item_id}/restore-removed")
    assert response.status_code == 409
    assert response.json()["error"] == "already_modified"
    assert load_work(seeded) == before
    assert _saved_besides_the_days_first(seeded) == history_before


def test_restore_plan_parent_missing(seeded: Path) -> None:
    with connect(seeded) as conn:
        position = conn.execute("SELECT COALESCE(MAX(position), -1)+1 FROM plan_node WHERE line_id='l1' AND parent_id IS NULL").fetchone()[0]
        conn.execute("INSERT INTO plan_node(id,line_id,parent_id,position,title,body,time_point_id) VALUES ('PP','l1',NULL,?,'PP','',NULL)", (position,))
        conn.execute("INSERT INTO plan_node(id,line_id,parent_id,position,title,body,time_point_id) VALUES ('PC','l1','PP',0,'PC','',NULL)")
        conn.commit()
    deleted = delete_plan_node(seeded, "PC", tombstone=True)

    def mutate(conn: sqlite3.Connection) -> None:
        conn.execute("DELETE FROM plan_node WHERE id='PP'")

    _assert_restore_conflict(seeded, "planNodeRemove", "PC", deleted["tombstoneId"], mutate, "plan parent is missing")


def test_restored_rows_required_groups() -> None:
    from backend.response_models import RestoredRows

    schema = RestoredRows.model_json_schema(by_alias=True)
    # `concepts`：E 单（10-15）撤回「概念删除」放回的那张概念卡；别的几类删除这一组是空的。
    groups = {"timeNodes", "planNodes", "concepts", "relations", "chapters", "beats", "textRefs", "snapshots", "timeLinks", "existence", "fieldValues"}
    assert set(schema.get("required", [])) == groups


def test_restored_existence_fields_contract() -> None:
    from backend.response_models import RestoredExistence

    schema = RestoredExistence.model_json_schema(by_alias=True)
    fields = schema["$defs"]["RestoredExistenceFields"]
    assert set(fields["properties"]) == {"existsFrom", "existsUntil"}
    assert not fields.get("required")
    for name in ("existsFrom", "existsUntil"):
        for value in (None, "t1"):
            parsed = RestoredExistence.model_validate({"cardKind": "concept", "id": "k1", "fields": {name: value}})
            assert parsed.model_dump(by_alias=True, exclude_unset=True)["fields"] == {name: value}


@pytest.mark.parametrize("with_tombstone", [False, True])
def test_relation_delete_declared_shape(seeded: Path, with_tombstone: bool) -> None:
    app = create_app(seeded)
    from fastapi.routing import APIRoute

    route = next(route for route in app.routes if isinstance(route, APIRoute) and route.path == "/relations/{relation_id}" and "DELETE" in (route.methods or set()))
    assert isinstance(route, APIRoute)
    assert route.responses is not None
    model = route.responses[200]["model"]
    before_revision = load_work(seeded)["revision"]
    with TestClient(app) as client:
        response = client.delete("/relations/rel1" + ("?tombstone=1" if with_tombstone else ""))
    assert response.status_code == 200
    body = response.json()
    if with_tombstone:
        assert isinstance(body["tombstoneId"], str) and body["tombstoneId"]
        tombstone_id = body["tombstoneId"]
        assert isinstance(tombstone_id, str)
        stone = get(str(seeded), tombstone_id)
        assert stone is not None
        assert stone["targetId"] == "rel1"
    else:
        assert body == {"revision": before_revision + 1, "deleted": ["rel1"]}
    # 路由关闭过滤；检查声明模型确实认识全部实发键，不能靠忽略 extra 假通过。
    parsed = model.model_validate(body)
    assert parsed.model_dump(by_alias=True, exclude_unset=True) == body


def test_relation_delete_route_declares_tombstone_shape(seeded: Path) -> None:
    app = create_app(seeded)
    from fastapi.routing import APIRoute

    route = next(r for r in app.routes if isinstance(r, APIRoute) and r.path == '/relations/{relation_id}' and 'DELETE' in (r.methods or set()))
    assert isinstance(route, APIRoute)
    assert route.responses is not None
    assert 'tombstoneId' in route.responses[200]['model'].model_json_schema()['properties']
    with TestClient(app) as client:
        response = client.delete('/relations/rel1?tombstone=1')
    assert response.status_code == 200 and response.json()['tombstoneId']


def test_restore_time_existence_restores_only_deleted_endpoint(seeded: Path) -> None:
    # 未被删除的另一端允许继续编辑；复原不得校验或覆盖它。
    with connect(seeded) as conn:
        assert {row[0] for row in conn.execute("SELECT id FROM time_node WHERE id IN ('t2','t3')")} == {'t2', 't3'}
        conn.execute("UPDATE concept SET exists_from='t1', exists_until='t2' WHERE id='k1'")
        conn.commit()
    deleted = delete_time_node(seeded, 't1', tombstone=True)
    with connect(seeded) as conn:
        assert {row[0] for row in conn.execute("SELECT id FROM time_node WHERE id IN ('t2','t3')")} == {'t2', 't3'}
        conn.execute("UPDATE concept SET exists_until='t3' WHERE id='k1'")
        conn.commit()
    item_id = _adopt_for_restore(seeded, 'timePointRemove', 't1', deleted['tombstoneId'])
    with TestClient(create_app(seeded)) as client:
        response = client.post(f'/change-items/{item_id}/restore-removed')
    assert response.status_code == 200
    with connect(seeded) as conn:
        row = conn.execute("SELECT exists_from, exists_until FROM concept WHERE id='k1'").fetchone()
    assert tuple(row) == ('t1', 't3')


def test_restore_time_existence_restores_both_deleted_endpoints(seeded: Path) -> None:
    with connect(seeded) as conn:
        conn.execute("INSERT INTO concept(id, type, title, description, exists_from, exists_until) VALUES ('k-both','person','both','', 't1','t1')")
        conn.commit()
    deleted = delete_time_node(seeded, 't1', tombstone=True)
    item_id = _adopt_for_restore(seeded, 'timePointRemove', 't1', deleted['tombstoneId'])
    with TestClient(create_app(seeded)) as client:
        response = client.post(f'/change-items/{item_id}/restore-removed')
    assert response.status_code == 200
    with connect(seeded) as conn:
        row = conn.execute("SELECT exists_from, exists_until FROM concept WHERE id='k-both'").fetchone()
    assert tuple(row) == ('t1', 't1')


@pytest.mark.parametrize(
    ("kind", "delete", "target", "table"),
    [
        ("timePointRemove", delete_time_node, "t1", "time_node"),
        ("planNodeRemove", delete_plan_node, "n1", "plan_node"),
        ("relationRemove", delete_card, "rel1", "relation"),
    ],
)
def test_successful_restore_removed_takes_only_the_days_first_point(
    seeded: Path,
    kind: str,
    delete: Callable[..., dict[str, Any]],
    target: str,
    table: str,
) -> None:
    args: tuple[Any, ...] = (target,) if kind != "relationRemove" else ("relation", target)
    deleted = delete(seeded, *args, tombstone=True)
    item_id = _adopt_for_restore(seeded, kind, target, str(deleted["tombstoneId"]))
    before = _saved_besides_the_days_first(seeded)
    with TestClient(create_app(seeded)) as client:
        response = client.post(f"/change-items/{item_id}/restore-removed")
    assert response.status_code == 200
    assert _saved_besides_the_days_first(seeded) == before  # ~~一份都不打~~：只有当天第一次改动前那一份（守卫），不另打「撤回变更前」
    assert [one["source"] for one in list_versions(seeded)].count("session") == 1


def test_restore_error_codes_and_no_application(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    item = append_item(seeded, thread_id='err', round_id='r', kind='chapter', target={}, payload={}, rationale='x', base={})
    with open_collab(seeded) as conn:
        conn.execute("UPDATE change_item SET status='adopted', application_json=NULL WHERE id=?", (item['id'],))
        conn.commit()
    for route in ('revert', 'restore-removed'):
        response = client.post(f"/change-items/{item['id']}/{route}")
        assert response.status_code == 409
        assert response.json()['error'] == 'no_application'


def test_restore_unsupported_kind_and_bad_application(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    item = append_item(seeded, thread_id='err', round_id='r2', kind='chapter', target={}, payload={}, rationale='x', base={})
    assert client.patch(f"/change-items/{item['id']}/status", json={'status':'adopted', 'application': {'kind':'chapter','chapterId':'c1','before':'','after':'x','contextBefore':'','contextAfter':''}}).status_code == 200
    response = client.post(f"/change-items/{item['id']}/restore-removed")
    assert response.status_code == 409 and response.json()['error'] == 'unsupported_kind'
    bad = append_item(seeded, thread_id='err', round_id='r3', kind='timePointRemove', target={}, payload={}, rationale='x', base={})
    for application in (
        {'kind':'timePointRemove','targetId':'t1','tombstoneId':'missing'},
        {'kind':'planNodeRemove','targetId':'n1','tombstoneId':'missing'},
        {'kind':'timePointRemove','targetId':'other','tombstoneId':'missing'},
    ):
        response = client.patch(f"/change-items/{bad['id']}/status", json={'status':'adopted','application':application})
        assert response.status_code == 422 and response.json()['error'] == 'bad_application'

@pytest.mark.parametrize('case', ['already_reverted','not_adopted','no_application','unsupported_kind','bad_application'])
def test_restore_removed_error_codes(seeded: Path, case: str) -> None:
    client = TestClient(create_app(seeded))
    item = append_item(seeded, thread_id='codes', round_id=case, kind='chapter', target={}, payload={}, rationale='x', base={})
    if case == 'not_adopted':
        application = None
        status = 'pending'
    elif case == 'no_application':
        application = None
        status = 'adopted'
    elif case == 'unsupported_kind':
        application = {'kind':'chapter','chapterId':'c1','before':'','after':'x','contextBefore':'','contextAfter':''}
        status = 'adopted'
    elif case == 'bad_application':
        application = {'kind':'timePointRemove','targetId':'t1','tombstoneId':'missing'}
        status = 'adopted'
    else:
        application = {'kind':'chapter','chapterId':'c1','before':'','after':'x','contextBefore':'','contextAfter':''}
        status = 'adopted'
    with open_collab(seeded) as conn:
        conn.execute('UPDATE change_item SET status=?, application_json=? WHERE id=?', (status, json.dumps(application) if application is not None else None, item['id']))
        conn.commit()
    if case == 'already_reverted':
        with open_collab(seeded) as conn:
            conn.execute("UPDATE change_item SET status='reverted' WHERE id=?", (item['id'],)); conn.commit()
    response = client.post(f"/change-items/{item['id']}/restore-removed")
    assert response.status_code == (422 if case == 'bad_application' else 409)
    assert response.json()['error'] == case

@pytest.mark.parametrize('case', ['missing', 'kind', 'target'])
def test_patch_remove_application_rejects_bad_tombstone(seeded: Path, case: str) -> None:
    client = TestClient(create_app(seeded))
    deleted = delete_time_node(seeded, 't1', tombstone=True)
    if case == 'missing':
        tombstone_id = 'missing'
        kind, target = 'timePointRemove', 't1'
    elif case == 'kind':
        tombstone_id = deleted['tombstoneId']
        kind, target = 'planNodeRemove', 't1'
    else:
        tombstone_id = deleted['tombstoneId']
        kind, target = 'timePointRemove', 't2'
    item = append_item(seeded, thread_id='patch-errors', round_id=case, kind=kind, target={}, payload={}, rationale='x', base={})
    response = client.patch(f"/change-items/{item['id']}/status", json={'status':'adopted','application': {'kind':kind, 'targetId':target, 'tombstoneId':tombstone_id}})
    assert response.status_code == 422
    assert response.json()['error'] == 'bad_application'
    with open_collab(seeded) as conn:
        assert conn.execute('SELECT status FROM change_item WHERE id=?', (item['id'],)).fetchone()['status'] == 'pending'


def test_old_generation_blocks_restore_removed_and_revert(tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "works"; root.mkdir()
    one, two = root / "one.navelstar", root / "two.navelstar"
    create_package(one, sample_seed()); create_package(two, sample_seed())
    monkeypatch.setenv("NAVELSTAR_WORKS_HOME", str(root))
    app = create_app(one); client = TestClient(app)
    deleted = delete_time_node(one, "t1", tombstone=True)
    item_id = _adopt_for_restore(one, "timePointRemove", "t1", str(deleted["tombstoneId"]))
    generation = client.get("/work").headers["X-NavelStar-Package-Generation"]
    assert client.post("/packages/select", json={"name":"two.navelstar"}).status_code == 200
    before_one, before_two = load_work(one), load_work(two)
    headers = {"X-NavelStar-Package-Generation": generation}
    response = client.post(f"/change-items/{item_id}/restore-removed", headers=headers)
    assert response.status_code == 409 and response.json()["error"] == "package_switched"
    assert load_work(one) == before_one and load_work(two) == before_two
    with open_collab(one) as conn:
        assert conn.execute("SELECT status FROM change_item WHERE id=?", (item_id,)).fetchone()["status"] == "adopted"
    revert = client.post(f"/change-items/{item_id}/revert", headers=headers)
    assert revert.status_code == 409 and revert.json()["error"] == "package_switched"



def _chapter_tombstone(seeded: Path, chapter_id: str = "c1") -> tuple[dict[str, Any], dict[str, Any]]:
    result = __import__('backend.manuscript', fromlist=['delete_chapter']).delete_chapter(seeded, chapter_id, tombstone=True)
    tomb = get(str(seeded), result["tombstoneId"])
    assert tomb is not None
    return result, tomb


def _beat_tombstone(seeded: Path, beat_id: str = "b1") -> tuple[dict[str, Any], dict[str, Any]]:
    result = __import__('backend.manuscript', fromlist=['delete_beat']).delete_beat(seeded, beat_id, tombstone=True)
    tomb = get(str(seeded), result["tombstoneId"])
    assert tomb is not None
    return result, tomb


def test_chapter_tombstone_captures_rows_beats_and_text_refs(seeded: Path) -> None:
    with connect(seeded) as conn:
        expected_refs = {row["id"] for row in conn.execute(
            "SELECT id FROM text_ref WHERE from_chapter_id=? OR to_chapter_id=?", ("c1", "c1")
        )}
    _, tomb = _chapter_tombstone(seeded)
    payload = tomb["payload"]
    # `locks`：这一章和它的节拍身上的显式锁（单子 order-be-restore-checks 第三条）。
    # 章的版本号也记下（单 31 第一步：拿回时照原值放回，不落回 0）。
    assert set(payload) == {"v", "chapter", "chapterVersion", "beats", "textRefs", "siblingsAfter", "locks"}
    assert payload["chapter"]["id"] == "c1"
    assert {row["id"] for row in payload["beats"]} == {"b1", "b2"}
    assert {row["id"] for row in payload["textRefs"]} == expected_refs


def test_chapter_remove_restore_round_trip(seeded: Path) -> None:
    before = {table: _rows(seeded, table) for table in ("chapter", "beat", "text_ref")}
    _, tomb = _chapter_tombstone(seeded)
    with connect(seeded) as conn:
        conn.execute("BEGIN IMMEDIATE")
        restored = restore(conn, "chapterRemove", tomb["payload"])
        conn.commit()
    assert all(_rows(seeded, table) == before[table] for table in before)
    assert restored["chapters"] and restored["beats"] and restored["textRefs"]


def _blocked_restore(seeded: Path, kind: str, payload: dict[str, Any], reason: str, target_id: str, tombstone_id: str) -> None:
    item_id = _adopt_for_restore(seeded, kind, target_id, tombstone_id)
    before = {table: _rows(seeded, table) for table in ("chapter", "beat", "text_ref")}
    with TestClient(create_app(seeded)) as client:
        response = client.post(f"/change-items/{item_id}/restore-removed")
    assert response.status_code == 409
    body = response.json()
    assert body["error"] == "already_modified"
    assert reason in str(body["detail"])
    assert str(body["detail"]).count(reason) == 1
    assert all(_rows(seeded, table) == before[table] for table in before)


def test_chapter_restore_blocked_when_siblings_changed(seeded: Path) -> None:
    _, tomb = _chapter_tombstone(seeded)
    with connect(seeded) as conn:
        conn.execute("INSERT INTO chapter(id,volume_id,position,title,text,outline,time_point_id) VALUES ('new','v1',9,'n','','',NULL)")
        conn.commit()
    _blocked_restore(seeded, "chapterRemove", tomb["payload"], "sibling order changed", "c1", tomb["id"])


def test_chapter_restore_blocked_when_volume_gone(seeded: Path) -> None:
    _, tomb = _chapter_tombstone(seeded)
    with connect(seeded) as conn:
        conn.execute("DELETE FROM volume WHERE id='v1'")
        conn.commit()
    _blocked_restore(seeded, "chapterRemove", tomb["payload"], "chapter volume is missing", "c1", tomb["id"])


def test_chapter_restore_blocked_when_ref_position_taken(seeded: Path) -> None:
    _, tomb = _chapter_tombstone(seeded)
    ref = tomb["payload"]["textRefs"][0]
    with connect(seeded) as conn:
        conn.execute("INSERT INTO text_ref(id,node_id,position,from_chapter_id,from_beat_id,to_chapter_id,to_beat_id,time_point_id) VALUES ('taken',?,?,?,NULL,?,?,NULL)", (ref["nodeId"], ref["position"], "c2", "c2", "b3"))
        conn.commit()
    _blocked_restore(seeded, "chapterRemove", tomb["payload"], "text reference position is occupied", "c1", tomb["id"])


def test_chapter_restore_blocked_when_time_point_gone(seeded: Path) -> None:
    with connect(seeded) as conn:
        conn.execute("UPDATE chapter SET time_point_id='t1' WHERE id='c1'")
        conn.commit()
    _, tomb = _chapter_tombstone(seeded)
    with connect(seeded) as conn:
        conn.execute("DELETE FROM time_node WHERE id='t1'")
        conn.commit()
    _blocked_restore(seeded, "chapterRemove", tomb["payload"], "chapter time point is missing", "c1", tomb["id"])


def test_chapter_restore_blocked_when_ref_plan_node_gone(seeded: Path) -> None:
    _, tomb = _chapter_tombstone(seeded)
    ref = tomb["payload"]["textRefs"][0]
    with connect(seeded) as conn:
        conn.execute("DELETE FROM plan_node WHERE id=?", (ref["nodeId"],))
        conn.commit()
    _blocked_restore(seeded, "chapterRemove", tomb["payload"], "text reference plan node is missing", "c1", tomb["id"])


def test_chapter_restore_blocked_when_ref_time_point_gone(seeded: Path) -> None:
    with connect(seeded) as conn:
        conn.execute("INSERT INTO time_node(id,parent_id,position,kind,title,description) VALUES ('ref-time',NULL,99,'point','ref-time','')")
        conn.execute("UPDATE text_ref SET time_point_id='ref-time' WHERE id='ref-n1-1'")
        conn.commit()
    _, tomb = _chapter_tombstone(seeded)
    with connect(seeded) as conn:
        conn.execute("DELETE FROM time_node WHERE id='ref-time'")
        conn.commit()
    _blocked_restore(seeded, "chapterRemove", tomb["payload"], "text reference time point is missing", "c1", tomb["id"])


def test_chapter_restore_blocked_when_other_end_chapter_gone(seeded: Path) -> None:
    with connect(seeded) as conn:
        conn.execute("UPDATE text_ref SET to_chapter_id='c7', to_beat_id=NULL WHERE id='ref-n1-1'")
        conn.commit()
    _, tomb = _chapter_tombstone(seeded)
    with connect(seeded) as conn:
        conn.execute("DELETE FROM chapter WHERE id='c7'")
        conn.commit()
    _blocked_restore(seeded, "chapterRemove", tomb["payload"], "text reference chapter is missing", "c1", tomb["id"])


def test_chapter_restore_blocked_when_other_end_beat_gone(seeded: Path) -> None:
    with connect(seeded) as conn:
        ref = conn.execute("SELECT id FROM text_ref LIMIT 1").fetchone()[0]
        conn.execute("UPDATE text_ref SET to_chapter_id='c2', to_beat_id='b3' WHERE id=?", (ref,))
        conn.commit()
    _, tomb = _chapter_tombstone(seeded)
    with connect(seeded) as conn:
        conn.execute("DELETE FROM beat WHERE id='b3'")
        conn.commit()
    _blocked_restore(seeded, "chapterRemove", tomb["payload"], "text reference beat is missing", "c1", tomb["id"])


def test_beat_restore_blocked_when_chapter_gone(seeded: Path) -> None:
    _, tomb = _beat_tombstone(seeded)
    with connect(seeded) as conn:
        conn.execute("DELETE FROM chapter WHERE id='c1'")
        conn.commit()
    _blocked_restore(seeded, "beatRemove", tomb["payload"], "beat chapter is missing", "b1", tomb["id"])


def test_beat_restore_blocked_when_range_overlaps(seeded: Path) -> None:
    _, tomb = _beat_tombstone(seeded)
    beat = tomb["payload"]["beat"]
    with connect(seeded) as conn:
        conn.execute("UPDATE beat SET range_start=?, range_end=? WHERE id='b2'", (beat["rangeStart"], beat["rangeEnd"]))
        conn.commit()
    _blocked_restore(seeded, "beatRemove", tomb["payload"], "beat range overlaps existing beat", "b1", tomb["id"])


def test_beat_restore_blocked_when_range_outside_text(seeded: Path) -> None:
    _, tomb = _beat_tombstone(seeded)
    with connect(seeded) as conn:
        conn.execute("UPDATE chapter SET text='' WHERE id='c1'")
        conn.commit()
    _blocked_restore(seeded, "beatRemove", tomb["payload"], "beat range is outside chapter text", "b1", tomb["id"])


def test_restore_removed_accepts_chapter_and_beat_kinds(seeded: Path) -> None:
    chapter_deleted = delete_chapter(str(seeded), "c1", tombstone=True)
    chapter_item = _adopt_for_restore(
        seeded, "chapterRemove", "c1", str(chapter_deleted["tombstoneId"])
    )
    with TestClient(create_app(seeded)) as client:
        chapter_response = client.post(
            f"/change-items/{chapter_item}/restore-removed"
        )
    assert chapter_response.status_code == 200
    chapter_restored = chapter_response.json()["restored"]
    assert chapter_restored["chapters"]
    assert chapter_restored["beats"]
    assert chapter_restored["textRefs"]

    beat_deleted = delete_beat(str(seeded), "b1", tombstone=True)
    beat_item = _adopt_for_restore(
        seeded, "beatRemove", "b1", str(beat_deleted["tombstoneId"])
    )
    with TestClient(create_app(seeded)) as client:
        beat_response = client.post(f"/change-items/{beat_item}/restore-removed")
    assert beat_response.status_code == 200
    assert beat_response.json()["restored"]["beats"]


def test_chapter_remove_adoption_requires_matching_tombstone(seeded: Path) -> None:
    item = append_item(seeded, thread_id="remove", round_id="r", kind="chapter.remove", target={"chapterId": "c1"}, payload={"chapterId": "c1"}, rationale="r", base={})
    response = TestClient(create_app(seeded)).patch(f"/change-items/{item['id']}/status", json={"status":"adopted", "application":{"kind":"chapterRemove","targetId":"c1","tombstoneId":"missing"}})
    assert response.status_code == 422
    assert "KeyError" not in response.text and "is not in list" not in response.text


def test_beat_remove_tombstone_keeps_refs_untouched(seeded: Path) -> None:
    with connect(seeded) as conn:
        conn.execute("INSERT INTO text_ref(id,node_id,position,from_chapter_id,from_beat_id,to_chapter_id,to_beat_id,time_point_id) VALUES ('beat-ref','n1',99,'c1','b1','c2',NULL,NULL)")
        conn.commit()
    before = _rows(seeded, "text_ref")
    _beat_tombstone(seeded)
    assert _rows(seeded, "text_ref") == before


def test_delete_without_tombstone_is_unchanged(seeded: Path, tmp_path: Path) -> None:
    chapter_before = _rows(seeded, "chapter")
    expected_chapter = delete_chapter(str(seeded), "c1")
    assert set(expected_chapter) == {"revision", "deleted", "cleared"}
    assert expected_chapter["deleted"] == ["c1"]
    assert expected_chapter["cleared"] == {"beats": ["b1", "b2"], "textRefs": ["ref-n1-1", "ref-n8-1"]}
    assert _rows(seeded, "chapter") != chapter_before
    beat_package = tmp_path / "beat-delete.navelstar"
    seed_package(beat_package)
    beat_before = _rows(beat_package, "beat")
    expected_beat = delete_beat(str(beat_package), "b1")
    assert set(expected_beat) == {"revision", "deleted"}
    assert expected_beat["deleted"] == ["b1"]
    assert "tombstoneId" not in expected_beat
    assert _rows(beat_package, "beat") != beat_before


def test_beat_remove_restore_round_trip(seeded: Path) -> None:
    before = _rows(seeded, "beat")
    before_refs = _rows(seeded, "text_ref")
    _, tomb = _beat_tombstone(seeded)
    with connect(seeded) as conn:
        conn.execute("BEGIN IMMEDIATE")
        restored = restore(conn, "beatRemove", tomb["payload"])
        conn.commit()
    row = next(row for row in restored["beats"] if row["id"] == "b1")
    original = next(row for row in before if row[0] == "b1")
    assert (row["id"], row["chapterId"], row["position"], row["title"], row["range"]["start"], row["range"]["end"], row["color"], row["tailFollowing"]) == original
    assert _rows(seeded, "beat") == before
    assert _rows(seeded, "text_ref") == before_refs

def test_chapter_remove_grouping_separates_targets(seeded: Path) -> None:
    from backend.agent_tools import propose_beat_remove, propose_chapter_remove
    a = propose_chapter_remove(str(seeded), "g", "1", "c1", "r")["item"]
    b = propose_chapter_remove(str(seeded), "g", "2", "c2", "r")["item"]
    c = propose_chapter_remove(str(seeded), "g", "3", "c1", "r")["item"]
    assert a["variantGroup"] == c["variantGroup"]
    assert a["variantGroup"] != b["variantGroup"]
    x = propose_beat_remove(str(seeded), "g", "4", "b1", "r")["item"]
    y = propose_beat_remove(str(seeded), "g", "5", "b2", "r")["item"]
    assert x["variantGroup"] != y["variantGroup"]
