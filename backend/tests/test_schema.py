"""Schema constraints and migrations.

The ordering constraints matter most at each tree's root, which is exactly
where a plain `UNIQUE(parent_id, position)` stops working: SQLite treats NULLs
as distinct from each other.
"""
from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.storage import (
    CURRENT_SCHEMA_VERSION,
    FutureSchemaError,
    PackageError,
    _migration_4,
    connect,
    load_work,
)


def test_root_time_nodes_cannot_share_a_position(seeded: Path) -> None:
    with connect(seeded) as conn, pytest.raises(sqlite3.IntegrityError):
        conn.execute(
            "INSERT INTO time_node VALUES('dup', NULL, 0, 'folder', '撞位', '')"
        )


def test_root_plan_nodes_cannot_share_a_position_within_one_line(seeded: Path) -> None:
    with connect(seeded) as conn:
        with pytest.raises(sqlite3.IntegrityError):
            conn.execute(
                "INSERT INTO plan_node VALUES('dup', 'l1', NULL, 0, '撞位', '', NULL)"
            )
        # Different lines are independent trees, so the same position is fine.
        conn.execute("INSERT INTO plan_node VALUES('ok', 'l2', NULL, 9, '不撞', '', NULL)")


def test_volume_less_chapters_cannot_share_a_position(seeded: Path) -> None:
    with connect(seeded) as conn:
        conn.execute(
            "INSERT INTO chapter(id,volume_id,position,title) VALUES('x1', NULL, 0, '散章一')"
        )
        with pytest.raises(sqlite3.IntegrityError):
            conn.execute(
                "INSERT INTO chapter(id,volume_id,position,title) VALUES('x2', NULL, 0, '散章二')"
            )


def test_nested_siblings_still_cannot_share_a_position(seeded: Path) -> None:
    with connect(seeded) as conn, pytest.raises(sqlite3.IntegrityError):
        conn.execute("INSERT INTO time_node VALUES('dup', 'sf2', 0, 'point', '撞位', '')")


def test_deleting_a_time_node_takes_its_subtree(seeded: Path) -> None:
    with connect(seeded) as conn:
        conn.execute("DELETE FROM time_node WHERE id='sf2'")
        conn.commit()
        remaining = {row["id"] for row in conn.execute("SELECT id FROM time_node")}
    assert remaining == {"sf1", "t0", "sf4"}, "foreign keys are on and cascade"


def test_an_older_package_migrates_forward(tmp_path: Path) -> None:
    package = tmp_path / "old.navelstar"
    package.mkdir()
    conn = sqlite3.connect(package / "work.sqlite3")
    conn.execute(
        "CREATE TABLE work (id INTEGER PRIMARY KEY CHECK(id=1), title TEXT NOT NULL, "
        "schema_version INTEGER NOT NULL)"
    )
    conn.execute("INSERT INTO work VALUES(1, '旧包', 0)")
    conn.execute("CREATE TABLE volume (id TEXT PRIMARY KEY, position INTEGER NOT NULL, title TEXT NOT NULL, UNIQUE(position))")
    conn.execute("CREATE TABLE chapter (id TEXT PRIMARY KEY, volume_id TEXT, position INTEGER NOT NULL, title TEXT NOT NULL, text TEXT NOT NULL DEFAULT '', time_point_id TEXT, version INTEGER NOT NULL DEFAULT 0)")
    conn.execute("INSERT INTO volume VALUES('old-v', 0, '旧卷')")
    conn.execute("INSERT INTO chapter(id, volume_id, position, title) VALUES('old-c', 'old-v', 0, '旧章')")
    conn.commit()
    conn.close()

    assert load_work(package)["title"] == "旧包"
    with connect(package) as migrated:
        assert (
            migrated.execute("SELECT schema_version FROM work WHERE id=1").fetchone()[0]
            == CURRENT_SCHEMA_VERSION
        )
        assert migrated.execute("SELECT revision FROM work WHERE id=1").fetchone()[0] == 0
        applied = {
            row["version"] for row in migrated.execute("SELECT version FROM schema_migration")
        }
        volume_columns = {row["name"] for row in migrated.execute("PRAGMA table_info(volume)")}
        chapter_columns = {row["name"] for row in migrated.execute("PRAGMA table_info(chapter)")}
    assert applied == set(range(1, CURRENT_SCHEMA_VERSION + 1))
    assert {"id", "position", "title", "outline"} <= volume_columns
    assert "outline" in chapter_columns
    migrated_work = load_work(package)
    assert migrated_work["volumes"] == [{"id": "old-v", "position": 0, "title": "旧卷", "outline": ""}]
    assert migrated_work["chapters"][0]["id"] == "old-c"


def test_migration_4_normalizes_chapter_titles_idempotently(tmp_path: Path) -> None:
    package = tmp_path / "titles.navelstar"
    from backend.storage import create_package

    create_package(
        package,
        {
            "title": "标题迁移",
            "volumes": [],
            "chapters": [
                {"id": "c1", "position": 0, "title": "第三章 青绫纸", "text": "正文"},
                {"id": "c2", "position": 1, "title": "第二章"},
                {"id": "c3", "position": 2, "title": "旧名"},
            ],
        },
    )
    conn = sqlite3.connect(package / "work.sqlite3")
    conn.execute("UPDATE work SET schema_version=3")
    conn.commit()
    conn.close()

    query = "SELECT id, title, text, position, version FROM chapter ORDER BY id"
    with connect(package) as migrated:
        first = [tuple(row) for row in migrated.execute(query).fetchall()]
        _migration_4(migrated)
        second = [tuple(row) for row in migrated.execute(query).fetchall()]
    expected = [
        ("c1", "青绫纸", "正文", 0, 0),
        ("c2", "第二章", "", 1, 0),
        ("c3", "旧名", "", 2, 0),
    ]
    assert first == expected
    assert second == expected


def test_a_newer_package_is_refused_with_a_reason(seeded: Path) -> None:
    with connect(seeded) as conn:
        conn.execute("UPDATE work SET schema_version=?", (CURRENT_SCHEMA_VERSION + 1,))
        conn.commit()

    with pytest.raises(FutureSchemaError) as raised:
        load_work(seeded)
    assert str(CURRENT_SCHEMA_VERSION + 1) in str(raised.value)

    response = TestClient(create_app(seeded), raise_server_exceptions=False).get("/work")
    assert response.status_code == 409
    body = response.json()
    assert body["error"] == "unsupported_schema"
    assert str(CURRENT_SCHEMA_VERSION) in body["detail"]


def test_a_gap_in_the_migration_table_is_reported(tmp_path: Path, monkeypatch) -> None:
    package = tmp_path / "gap.navelstar"
    package.mkdir()
    conn = sqlite3.connect(package / "work.sqlite3")
    conn.execute(
        "CREATE TABLE work (id INTEGER PRIMARY KEY CHECK(id=1), title TEXT NOT NULL, "
        "schema_version INTEGER NOT NULL)"
    )
    conn.execute("INSERT INTO work VALUES(1, '缺迁移', 0)")
    conn.commit()
    conn.close()

    monkeypatch.setattr("backend.storage.MIGRATIONS", {})
    with pytest.raises(PackageError, match="missing migration"):
        load_work(package)
