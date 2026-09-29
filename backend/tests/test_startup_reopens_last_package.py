"""A restart reopens the book the author had open, and only when that is safe.

`uvicorn --reload` restarts the process whenever a watched file changes; the
selected package lived only in process memory, so every restart dropped it and
`/work` answered 409 until the author picked the book again. A restart here is
a fresh `create_app()` entered as a context manager, which runs its startup the
way uvicorn does.
"""
from __future__ import annotations

import shutil
import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend import storage
from backend.app import create_app
from backend.settings import user_settings
from backend.storage import CURRENT_SCHEMA_VERSION, create_package, sample_seed


def _works(tmp_path: Path) -> Path:
    # conftest points NAVELSTAR_WORKS_HOME / NAVELSTAR_CONFIG_HOME into tmp_path.
    root = tmp_path / "works"
    root.mkdir()
    return root


def _select(name: str) -> None:
    with TestClient(create_app()) as client:
        assert client.post("/packages/select", json={"name": name}).status_code == 200


def _create_with_previous_build(package: Path, seed: dict[str, object], monkeypatch: pytest.MonkeyPatch) -> None:
    """Create a package the way the previous build did: only migrations 1…N-1, stamped N-1.

    ~~Drop the latest migration's table from a fresh package~~ — that stopped working at 10, which adds a
    column carrying a foreign key (SQLite will not `DROP COLUMN` it), and it never undid anything else a
    migration did. Building with the older migrations needs no rewrite when the next one lands.
    """
    previous = CURRENT_SCHEMA_VERSION - 1
    with monkeypatch.context() as patch:
        patch.setattr(storage, "CURRENT_SCHEMA_VERSION", previous)
        patch.setattr(storage, "MIGRATIONS", {step: run for step, run in storage.MIGRATIONS.items() if step <= previous})
        create_package(package, seed)
    conn = sqlite3.connect(package / "work.sqlite3")
    try:
        assert conn.execute("SELECT schema_version FROM work").fetchone()[0] == previous
    finally:
        conn.close()


def _snapshot(package: Path) -> dict[str, bytes | None]:
    return {
        str(path.relative_to(package)): path.read_bytes() if path.is_file() else None
        for path in sorted(package.rglob("*"))
    }


def test_a_restart_reopens_the_book_the_author_selected(tmp_path: Path) -> None:
    root = _works(tmp_path)
    create_package(root / "one.navelstar", {**sample_seed(), "title": "第一部"})
    create_package(root / "two.navelstar", {**sample_seed(), "title": "第二部"})
    _select("two.navelstar")

    with TestClient(create_app()) as client:
        work = client.get("/work")
        listed = client.get("/packages").json()

    assert work.status_code == 200
    assert work.json()["title"] == "第二部"
    assert listed["current"] == "two.navelstar"


def test_a_restart_leaves_a_book_that_needs_migration_for_the_author_to_open(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    root = _works(tmp_path)
    old = root / "old.navelstar"
    _create_with_previous_build(old, {**sample_seed(), "title": "旧书"}, monkeypatch)
    _select("old.navelstar")
    before = _snapshot(old)

    with TestClient(create_app()) as client:
        refused = client.get("/work")

    assert refused.status_code == 409
    assert refused.json()["error"] == "no_package_selected"
    assert _snapshot(old) == before
    assert user_settings()["lastPackage"] == "old.navelstar"

    # Opening it is the author's step, and it is the one that migrates the book.
    with TestClient(create_app()) as client:
        assert client.post("/packages/select", json={"name": "old.navelstar"}).status_code == 200
        assert client.get("/work").status_code == 200
    assert _snapshot(old) != before

    # Once it is current, a restart reopens it like any other book.
    with TestClient(create_app()) as client:
        work = client.get("/work")
    assert work.status_code == 200
    assert work.json()["title"] == "旧书"


def test_a_restart_forgets_a_book_that_is_gone(tmp_path: Path) -> None:
    root = _works(tmp_path)
    create_package(root / "gone.navelstar", sample_seed())
    _select("gone.navelstar")
    shutil.rmtree(root / "gone.navelstar")

    with TestClient(create_app()) as client:
        response = client.get("/work")

    assert response.status_code == 409
    assert response.json()["error"] == "no_package_selected"
    assert "lastPackage" not in user_settings()
    assert not (root / "gone.navelstar").exists()


GENERATION = "X-NavelStar-Package-Generation"


def test_a_restart_keeps_the_generation_so_the_open_tab_can_still_write(tmp_path: Path) -> None:
    root = _works(tmp_path)
    create_package(root / "one.navelstar", {**sample_seed(), "title": "第一部"})
    create_package(root / "two.navelstar", {**sample_seed(), "title": "第二部"})
    with TestClient(create_app()) as client:
        client.post("/packages/select", json={"name": "one.navelstar"})
        held = client.post("/packages/select", json={"name": "two.navelstar"}).headers[GENERATION]

    with TestClient(create_app()) as client:
        assert client.get("/work").headers[GENERATION] == held
        write = client.patch("/work", json={"title": "改名"}, headers={GENERATION: held})
        title = client.get("/work").json()["title"]

    assert write.status_code == 200
    assert title == "改名"


def test_a_generation_from_before_a_restart_never_matches_a_later_selection(tmp_path: Path) -> None:
    root = _works(tmp_path)
    create_package(root / "one.navelstar", {**sample_seed(), "title": "第一部"})
    create_package(root / "two.navelstar", {**sample_seed(), "title": "第二部"})
    with TestClient(create_app()) as client:
        stale = client.post("/packages/select", json={"name": "one.navelstar"}).headers[GENERATION]
        client.post("/packages/select", json={"name": "two.navelstar"})

    with TestClient(create_app()) as client:
        # A tab still holding 第一部 from before the restart; the author reopens 第二部.
        assert client.post("/packages/select", json={"name": "two.navelstar"}).status_code == 200
        write = client.patch("/work", json={"title": "不应落盘"}, headers={GENERATION: stale})
        title = client.get("/work").json()["title"]

    assert write.status_code == 409
    assert write.json()["error"] == "package_switched"
    assert title == "第二部"
