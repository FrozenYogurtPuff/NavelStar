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
    MIGRATIONS,
    FutureSchemaError,
    PackageError,
    _migration_4,
    _migration_5,
    connect,
    load_work,
)


def test_card_metadata_defaults_and_round_trips(tmp_path: Path) -> None:
    package = tmp_path / "book.navelstar"
    from backend.storage import create_package
    create_package(package, {"title": "测试", "concepts": [{"id": "k1", "title": "人", "type": "person"}], "relations": []})
    work = load_work(package)
    assert work["concepts"][0]["aliases"] == []
    # ~~称谓（`addressForms`）~~：作者 10-06「彻底删除称谓字段」，读出来的卡上没有这一格，库里也没有那一列（迁移 11）。
    assert "addressForms" not in work["concepts"][0]
    with connect(package) as conn:
        assert "address_forms_json" not in {row["name"] for row in conn.execute("PRAGMA table_info(concept)")}
        conn.execute("UPDATE concept SET aliases_json=? WHERE id='k1'", ('[\"玄司府\"]',))
        conn.execute("INSERT INTO concept(id,title,type,description,aliases_json) VALUES(?,?,?,?,?)", ('k2','乙','person','', '[\"别名\"]'))
        conn.commit()
    work = load_work(package)
    by_id = {concept["id"]: concept for concept in work["concepts"]}
    assert by_id["k1"]["aliases"] == ["玄司府"]
    assert by_id["k2"]["aliases"] == ["别名"]


def test_root_time_nodes_cannot_share_a_position(seeded: Path) -> None:
    with connect(seeded) as conn, pytest.raises(sqlite3.IntegrityError):
        conn.execute(
            "INSERT INTO time_node VALUES('dup', NULL, 0, 'folder', '撞位', '')"
        )


def test_root_plan_nodes_cannot_share_a_position_within_one_line(seeded: Path) -> None:
    with connect(seeded) as conn:
        with pytest.raises(sqlite3.IntegrityError):
            conn.execute(
                "INSERT INTO plan_node(id,line_id,parent_id,position,title,body,time_point_id) VALUES('dup', 'l1', NULL, 0, '撞位', '', NULL)"
            )
        # Different lines are independent trees, so the same position is fine.
        conn.execute("INSERT INTO plan_node(id,line_id,parent_id,position,title,body,time_point_id) VALUES('ok', 'l2', NULL, 9, '不撞', '', NULL)")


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
    conn.execute("CREATE TABLE concept (id TEXT PRIMARY KEY, title TEXT NOT NULL, type TEXT NOT NULL, description TEXT NOT NULL DEFAULT '', exists_from TEXT, exists_until TEXT)")
    conn.execute("CREATE TABLE relation (id TEXT PRIMARY KEY, a_id TEXT NOT NULL, b_id TEXT NOT NULL, type TEXT NOT NULL, directed INTEGER NOT NULL, description TEXT NOT NULL DEFAULT '', exists_from TEXT, exists_until TEXT)")
    conn.execute("INSERT INTO concept VALUES('k1', '人', 'person', '', NULL, NULL)")
    conn.execute("INSERT INTO relation VALUES('r1', 'k1', 'k1', 'knows', 0, '', NULL, NULL)")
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
        concept_columns = {row["name"] for row in migrated.execute("PRAGMA table_info(concept)")}
        concept_rows = [tuple(row) for row in migrated.execute("SELECT aliases_json FROM concept").fetchall()]
        relation_rows = [tuple(row) for row in migrated.execute("SELECT aliases_json, type, value FROM relation").fetchall()]
        categories = [tuple(row) for row in migrated.execute("SELECT kind, name, template, position FROM card_category").fetchall()]
    assert applied == set(range(1, CURRENT_SCHEMA_VERSION + 1))
    assert {"id", "position", "title", "outline"} <= volume_columns
    assert "outline" in chapter_columns
    # 称谓那一列迁移 6 加、迁移 11 删；关系的旧 `type`（线上的字）迁移 11 搬进 `value`，分类空；卡上用到的分类进清单。
    assert "address_forms_json" not in concept_columns
    assert concept_rows == [("[]",)]
    assert relation_rows == [("[]", "", "knows")]
    assert categories == [("concept", "person", "", 0)]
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
    query = "SELECT id, title, text, position, version FROM chapter ORDER BY id"
    # Opening a version-3 package now proceeds through both 4 and 5. Call the
    # historical body directly so this test keeps pinning version 4's choice
    # to preserve a bare chapter number rather than inheriting version 5's rule.
    with sqlite3.connect(package / "work.sqlite3") as migrated:
        _migration_4(migrated)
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


def test_migration_5_widens_to_all_units_and_writes_bare_numbers_idempotently(
    tmp_path: Path,
) -> None:
    assert MIGRATIONS.get(5) is _migration_5
    package = tmp_path / "wider-titles.navelstar"
    from backend.storage import create_package

    create_package(
        package,
        {
            "title": "编号单位迁移",
            "volumes": [],
            "chapters": [
                {"id": "c1", "position": 0, "title": "第一回 入司", "text": "旧正文"},
                {"id": "c2", "position": 1, "title": "第三节课"},
                {"id": "c3", "position": 2, "title": "第二章 名册"},
                {"id": "c4", "position": 3, "title": "第三章"},
            ],
        },
    )
    with sqlite3.connect(package / "work.sqlite3") as conn:
        conn.execute("UPDATE work SET schema_version=4")
        conn.execute("DELETE FROM schema_migration WHERE version=5")

    query = "SELECT id, title, text, position, version FROM chapter ORDER BY id"
    with connect(package) as migrated:
        first = [tuple(row) for row in migrated.execute(query).fetchall()]
        schema_version = migrated.execute(
            "SELECT schema_version FROM work WHERE id=1"
        ).fetchone()[0]
        applied = {
            row[0]
            for row in migrated.execute(
                "SELECT version FROM schema_migration ORDER BY version"
            )
        }
        _migration_5(migrated)
        second = [tuple(row) for row in migrated.execute(query).fetchall()]
    expected = [
        ("c1", "入司", "旧正文", 0, 0),
        ("c2", "第三节课", "", 1, 0),
        ("c3", "名册", "", 2, 0),
        ("c4", "", "", 3, 0),
    ]
    assert schema_version == CURRENT_SCHEMA_VERSION
    assert applied == set(range(1, CURRENT_SCHEMA_VERSION + 1))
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


def test_writing_rules_migrate_and_round_trip(tmp_path: Path) -> None:
    from backend.storage import create_package
    package = tmp_path / "rules.navelstar"
    create_package(package, {"title": "规则书", "concepts": [], "relations": []})
    assert load_work(package)["writingRules"] == []
    with connect(package) as conn:
        # 第 14 版起多一列 `scope`（适用范围）：按列名插，不写它就是默认的全部。
        conn.execute(
            "INSERT INTO writing_rule(id,text,enabled,created_at,updated_at,source_change_item_id) VALUES(?,?,?,?,?,?)",
            ("wr1", "保持克制", 1, "2026-01-01T00:00:00Z", "2026-01-02T00:00:00Z", None),
        )
        conn.commit()
    assert load_work(package)["writingRules"] == [{"id":"wr1", "text":"保持克制", "enabled":True, "createdAt":"2026-01-01T00:00:00Z", "updatedAt":"2026-01-02T00:00:00Z", "sourceChangeItemId":None, "scope": []}]


def test_old_package_migration_creates_empty_writing_rules_table(tmp_path: Path) -> None:
    package = tmp_path / "old-rules.navelstar"
    package.mkdir()
    conn = sqlite3.connect(package / "work.sqlite3")
    conn.execute("CREATE TABLE work (id INTEGER PRIMARY KEY CHECK(id=1), title TEXT NOT NULL, schema_version INTEGER NOT NULL)")
    conn.execute("INSERT INTO work VALUES(1, '旧包', 6)")
    conn.execute("CREATE TABLE schema_migration (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)")
    for version in range(1, 7): conn.execute("INSERT INTO schema_migration VALUES (?, 'now')", (version,))
    conn.commit(); conn.close()
    with connect(package) as migrated:
        assert migrated.execute("SELECT COUNT(*) FROM writing_rule").fetchone()[0] == 0
