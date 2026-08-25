"""The two extension points `08-15` is expected to plug into.

Both are tested through the paths the system actually runs, not against a
freshly constructed registry — a registry that only ever appears in its own
test proves nothing about where the aggregate comes from.
"""
from __future__ import annotations

import sqlite3
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend.aggregate import CascadeRegistry, aggregate_assembler, cascade_registry
from backend.app import create_app
from backend.storage import SECTION_LOADERS, connect, load_work
from backend.timeline import delete_time_node, time_node_impact


def test_load_work_is_assembled_from_registered_loaders() -> None:
    for loader in SECTION_LOADERS:
        assert loader in aggregate_assembler.loaders


def test_a_later_module_can_add_and_override_sections(seeded: Path) -> None:
    """This is precisely how `08-15` will add its cards."""

    def card_loader(_: sqlite3.Connection) -> dict[str, Any]:
        return {"concepts": [{"id": "k1"}], "cards": ["placeholder"]}

    aggregate_assembler.register(card_loader)
    try:
        payload = TestClient(create_app(seeded)).get("/work").json()
        assert payload["cards"] == ["placeholder"], "a new section reaches the response"
        assert payload["concepts"] == [{"id": "k1"}], "a later loader wins on a shared key"
    finally:
        aggregate_assembler.loaders.remove(card_loader)

    assert len(load_work(seeded)["concepts"]) == 5


def test_registering_the_same_loader_twice_is_harmless() -> None:
    before = list(aggregate_assembler.loaders)
    aggregate_assembler.register(SECTION_LOADERS[0])
    assert aggregate_assembler.loaders == before


def test_deleting_a_moment_clears_every_reference_to_it(seeded: Path) -> None:
    """The one real caller of `cascade_registry`."""
    before = time_node_impact(seeded, "t1")
    assert before == {
        "timeNodes": 1,
        "planNodes": 1,
        "textRefs": 1,
        "chapters": 1,
        "cards": 1,
    }

    result = delete_time_node(seeded, "t1")
    assert result["deleted"] == ["t1"]
    assert result["revision"] == 1, "a structural change bumps the read counter"

    work = load_work(seeded)
    assert "t1" not in {node["id"] for node in work["timeNodes"]}
    assert next(c for c in work["chapters"] if c["id"] == "c1")["timePointId"] is None
    assert next(n for n in work["nodes"] if n["id"] == "n1")["timePointId"] is None
    n8 = next(n for n in work["nodes"] if n["id"] == "n8")
    assert n8["textRefs"][0]["timePointId"] is None
    # Only the deleted moment is forgotten.
    assert next(n for n in work["nodes"] if n["id"] == "n3")["timePointId"] == "t3"
    assert n8["textRefs"][1]["timePointId"] == "t2"
    assert work["revision"] == 1
    assert next(card for card in work["concepts"] if card["id"] == "k1")["snapshots"]["t3"]


def test_deleting_a_folder_takes_the_whole_stretch_of_time(seeded: Path) -> None:
    impact = time_node_impact(seeded, "sf2")
    assert impact["timeNodes"] == 7, "sf2 itself, t1, t2, sf3 and sf3's three points"
    assert impact["planNodes"] == 6
    assert impact["textRefs"] == 4
    assert impact["chapters"] == 3

    delete_time_node(seeded, "sf2")
    work = load_work(seeded)
    assert [node["id"] for node in work["timeNodes"]] == ["sf1", "t0", "sf4"]
    surviving = {node["id"]: node["timePointId"] for node in work["nodes"]}
    assert surviving["n5"] == "t0", "a moment outside the folder is untouched"
    assert surviving["n8"] is None
    assert {ref["timePointId"] for n in work["nodes"] for ref in n["textRefs"]} == {None, "t0"}


def test_a_late_registered_action_runs_on_deletion(seeded: Path) -> None:
    cleared: list[str] = []

    def card_cleanup(_: sqlite3.Connection, time_node_id: str) -> None:
        cleared.append(time_node_id)

    cascade_registry.register(card_cleanup)
    try:
        delete_time_node(seeded, "sf1")
    finally:
        cascade_registry._actions.remove(card_cleanup)
    assert cleared == ["sf1", "t0"], "every doomed node is offered to every module"


def test_deleting_an_unknown_moment_changes_nothing(seeded: Path) -> None:
    from backend.storage import PackageError

    with pytest.raises(PackageError, match="no such time node"):
        delete_time_node(seeded, "nope")
    work = load_work(seeded)
    assert len(work["timeNodes"]) == 10
    assert work["revision"] == 0


def test_the_cascade_is_one_transaction(seeded: Path) -> None:
    def explode(conn: sqlite3.Connection, time_node_id: str) -> None:
        raise RuntimeError("cleanup failed")

    cascade_registry.register(explode)
    try:
        with pytest.raises(RuntimeError):
            delete_time_node(seeded, "t3")
    finally:
        cascade_registry._actions.remove(explode)

    work = load_work(seeded)
    assert "t3" in {node["id"] for node in work["timeNodes"]}
    assert next(c for c in work["chapters"] if c["id"] == "c3")["timePointId"] == "t3"
    assert work["revision"] == 0
    assert next(card for card in work["concepts"] if card["id"] == "k1")["snapshots"] == {
        "t3": "巡夜司夜官。已认出青绫纸来自北衙内库，仍未拆信。开始考虑是否越界。"
    }
    assert next(card for card in work["concepts"] if card["id"] == "k5")["existsFrom"] == "t3"


def test_an_empty_registry_is_a_no_op() -> None:
    conn = sqlite3.connect(":memory:")
    registry = CascadeRegistry()
    registry.clear_time_node(conn, "t0")

    calls: list[str] = []
    registry.register(lambda _, node_id: calls.append(node_id))
    registry.clear_time_node(conn, "t0")
    assert calls == ["t0"]


def test_foreign_keys_and_wal_are_on(seeded: Path) -> None:
    with connect(seeded) as conn:
        assert conn.execute("PRAGMA foreign_keys").fetchone()[0] == 1
        assert conn.execute("PRAGMA journal_mode").fetchone()[0].lower() == "wal"
