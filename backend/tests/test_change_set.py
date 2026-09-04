from __future__ import annotations

import importlib
import sqlite3
from pathlib import Path
from typing import get_args

import pytest
from fastapi.testclient import TestClient

import backend.change_set as change_set_module
from backend.agent_tools import propose_description_change, propose_text_change
from backend.app import ChangeStatusBody, create_app
from backend.change_set import (
    STATUSES,
    ChangeStatus,
    append_item,
    get_item,
    list_change_sets,
    list_items,
    update_payload,
    update_status,
)
from backend.storage import load_work


def _work_revision(package: Path) -> tuple[int, dict]:
    work = load_work(package)
    with sqlite3.connect(package / "work.sqlite3") as conn:
        revision = int(conn.execute("SELECT revision FROM work WHERE id=1").fetchone()[0])
    return revision, work


def test_change_statuses_are_derived_from_one_literal_source() -> None:
    assert STATUSES == frozenset(get_args(ChangeStatus))
    assert isinstance(STATUSES, frozenset)


def test_route_status_model_uses_the_same_runtime_status_values() -> None:
    schema = ChangeStatusBody.model_json_schema()
    route_values = frozenset(schema["properties"]["status"]["enum"])
    assert route_values == STATUSES


def test_change_status_source_has_no_second_status_literal_in_app() -> None:
    app_module = importlib.import_module(ChangeStatusBody.__module__)
    assert app_module.__file__ is not None
    app_source = Path(app_module.__file__)
    literal = 'Literal["pending", "adopted", "rejected", "superseded", "stale"]'
    assert literal not in app_source.read_text()
    source = Path(change_set_module.__file__).read_text()
    assert "ChangeStatus = Literal[" in source
    assert 'STATUSES: frozenset[str] = frozenset(get_args(ChangeStatus))' in source


def test_old_change_tables_migrate_without_losing_rows(
    seeded: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    first = append_item(
        seeded, thread_id="t", round_id="r", kind="text.replace",
        target={"chapter_id": "c1", "anchor": "x"}, payload={"text": "y"},
        rationale="why", base={"text": "x"},
    )
    before_set = list_change_sets(seeded, None)
    assert len(before_set) == 1
    conn = sqlite3.connect(seeded / "collab.sqlite3")
    try:
        conn.execute("PRAGMA foreign_keys=OFF")
        conn.execute("ALTER TABLE change_item RENAME TO change_item_current")
        conn.execute("ALTER TABLE change_set RENAME TO change_set_current")
        conn.executescript("""
          CREATE TABLE change_set (
            id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, round_id TEXT NOT NULL,
            created_at TEXT NOT NULL,
            status TEXT NOT NULL CHECK(status IN ('pending','adopted','rejected','superseded','stale'))
          );
          CREATE TABLE change_item (
            id TEXT PRIMARY KEY, set_id TEXT NOT NULL REFERENCES change_set(id) ON DELETE CASCADE,
            position INTEGER NOT NULL, kind TEXT NOT NULL, target_json TEXT NOT NULL,
            payload_json TEXT NOT NULL, rationale TEXT NOT NULL, base_json TEXT NOT NULL,
            variant_group TEXT NOT NULL, variant_index INTEGER NOT NULL,
            edited_by_author INTEGER NOT NULL DEFAULT 0 CHECK(edited_by_author IN (0,1)),
            status TEXT NOT NULL CHECK(status IN ('pending','adopted','rejected','superseded','stale')),
            UNIQUE(set_id, position)
          );
        """)
        conn.execute("INSERT INTO change_set SELECT * FROM change_set_current")
        conn.execute("INSERT INTO change_item SELECT * FROM change_item_current")
        conn.execute("DROP TABLE change_item_current")
        conn.execute("DROP TABLE change_set_current")
        conn.commit()
    finally:
        conn.close()
    monkeypatch.setattr(change_set_module, "STATUSES", set(STATUSES) | {"archived"})
    migrated_sets = list_change_sets(seeded, None)
    assert migrated_sets == before_set
    migrated = get_item(seeded, first["id"])
    assert migrated == first
    with sqlite3.connect(seeded / "collab.sqlite3") as check:
        sql_rows = check.execute(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name IN ('change_set','change_item')"
        ).fetchall()
    assert len(sql_rows) == 2
    assert all("pending" in row[0] and "archived" in row[0] for row in sql_rows)


def test_proposal_tools_only_append_and_use_required_wording(seeded: Path) -> None:
    before_revision, before_work = _work_revision(seeded)
    text_result = propose_text_change(
        str(seeded), "thread-1", "round-1", "c1", "原文锚点", "新文字", "理由",
    )
    description_result = propose_description_change(
        str(seeded), "thread-1", "round-1", {"type": "concept", "kind": "concept", "id": "k1"},
        "新描述", "理由",
    )
    after_revision, after_work = _work_revision(seeded)
    assert after_revision == before_revision
    assert after_work == before_work
    assert "已记入清单第 1 条" in text_result["message"]
    assert "已修改" not in text_result["message"]
    assert "已记入清单第 2 条" in description_result["message"]
    assert len(list_items(seeded, "round-1")) == 2


def test_card_description_rejects_unknown_kind_without_reading_relations(seeded: Path) -> None:
    with sqlite3.connect(seeded / "work.sqlite3") as conn:
        conn.execute("UPDATE concept SET description=? WHERE id='k1'", ("概念描述",))
        conn.execute("UPDATE relation SET description=? WHERE id='k1'", ("关系描述",))
        conn.commit()
    try:
        propose_description_change(
            str(seeded), "t", "r", {"type": "concept", "kind": "材料卡", "id": "k1"},
            "新描述", "because",
        )
    except (KeyError, TypeError, ValueError) as exc:
        error = str(exc)
        assert "target.kind" in error and "concept" in error and "relation" in error
        assert "概念描述" not in error and "关系描述" not in error
    else:
        pytest.fail("unknown target.kind must be rejected")
    assert list_items(seeded) == []


def test_card_description_rejects_missing_kind_as_model_input_error(seeded: Path) -> None:
    try:
        propose_description_change(
            str(seeded), "t", "r", {"type": "concept", "id": "k1"},
            "新描述", "because",
        )
    except (KeyError, TypeError, ValueError) as exc:
        error = str(exc)
        assert "target.kind" in error and "concept" in error and "relation" in error
    else:
        pytest.fail("missing target.kind must be rejected")


def test_base_json_is_captured_before_target_changes(seeded: Path) -> None:
    before = load_work(seeded)["chapters"][0]["text"]
    result = propose_text_change(
        str(seeded), "t", "r", "c1", "青绫", "替换", "because",
    )
    with sqlite3.connect(seeded / "work.sqlite3") as conn:
        conn.execute("UPDATE chapter SET text=? WHERE id='c1'", ("作者后来改过",))
        conn.commit()
    stored = get_item(seeded, result["item"]["id"])
    assert stored is not None
    assert stored["base"]["text"] == before


def test_adopting_variant_supersedes_only_pending_variants(seeded: Path) -> None:
    common = {"chapter_id": "c1", "anchor": "same"}
    first = append_item(seeded, thread_id="t", round_id="r1", kind="text.replace", target=common,
                        payload={"text": "one"}, rationale="r", base={"text": "base"})
    second = append_item(seeded, thread_id="t", round_id="r2", kind="text.replace", target=common,
                         payload={"text": "two"}, rationale="r", base={"text": "base"})
    third = append_item(seeded, thread_id="t", round_id="r3", kind="text.replace", target=common,
                        payload={"text": "three"}, rationale="r", base={"text": "base"})
    assert [item["variant_index"] for item in list_items(seeded)] == [1, 2, 3]
    update_status(seeded, first["id"], "rejected")
    update_status(seeded, second["id"], "adopted")
    first_stored = get_item(seeded, first["id"])
    second_stored = get_item(seeded, second["id"])
    third_stored = get_item(seeded, third["id"])
    assert first_stored is not None and first_stored["status"] == "rejected"
    assert second_stored is not None and second_stored["status"] == "adopted"
    assert third_stored is not None and third_stored["status"] == "superseded"


def test_payload_edit_sets_author_flag_but_status_change_does_not(seeded: Path) -> None:
    item = append_item(seeded, thread_id="t", round_id="r", kind="card.description",
                       target={"kind": "concept", "id": "k1"}, payload={"description": "x"},
                       rationale="r", base={"description": "old"})
    initial = get_item(seeded, item["id"])
    assert initial is not None and initial["edited_by_author"] is False
    update_status(seeded, item["id"], "rejected")
    after_status = get_item(seeded, item["id"])
    assert after_status is not None and after_status["edited_by_author"] is False
    update_payload(seeded, item["id"], {"description": "author"})
    edited = get_item(seeded, item["id"])
    assert edited is not None and edited["edited_by_author"] is True
    assert edited["payload"] == {"description": "author"}


def test_variant_group_crosses_change_sets_but_changes_with_target(seeded: Path) -> None:
    target = {"chapter_id": "c1", "anchor": "same"}
    first = append_item(seeded, thread_id="t", round_id="r1", kind="text.replace", target=target,
                        payload={"text": "one"}, rationale="r", base={})
    second = append_item(seeded, thread_id="t", round_id="r2", kind="text.replace", target=target,
                         payload={"text": "two"}, rationale="r", base={})
    other = append_item(seeded, thread_id="t", round_id="r3", kind="text.replace",
                        target={"chapter_id": "c1", "anchor": "other"}, payload={"text": "x"},
                        rationale="r", base={})
    assert first["variant_group"] == second["variant_group"]
    assert [first["variant_index"], second["variant_index"]] == [1, 2]
    assert other["variant_group"] != first["variant_group"]


def test_change_set_routes_have_minimal_shapes(seeded: Path) -> None:
    item = append_item(seeded, thread_id="t", round_id="r", kind="text.replace",
                       target={"chapter_id": "c1", "anchor": "x"}, payload={"text": "y"},
                       rationale="why", base={"text": "x"})
    client = TestClient(create_app(seeded))
    assert client.get("/change-sets", params={"threadId": "t"}).status_code == 200
    assert client.get("/change-sets/r/items").json()[0]["id"] == item["id"]
    assert client.get(f"/change-items/{item['id']}").json()["id"] == item["id"]
    assert client.patch(f"/change-items/{item['id']}/payload", json={"payload": {"text": "z"}}).status_code == 200
    assert client.patch(f"/change-items/{item['id']}/status", json={"status": "rejected"}).status_code == 200
    assert client.get(f"/change-items/{item['id']}").json()["status"] == "rejected"
