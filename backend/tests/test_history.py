from __future__ import annotations

import sqlite3
from datetime import UTC, datetime, timedelta
from pathlib import Path

from backend.history import create_version, ensure_session_snapshot, list_versions, restore_version
from backend.storage import connect, create_package


def package(tmp_path: Path) -> Path:
    path = tmp_path / "history.navelstar"
    create_package(path, {"title": "初稿", "chapters": [{"id": "c", "position": 0, "title": "章", "text": ""}]})
    return path


def test_vacuum_snapshot_includes_uncheckpointed_wal_and_restore(tmp_path: Path) -> None:
    path = package(tmp_path)
    with connect(path) as conn:
        conn.execute("UPDATE work SET title='WAL 内容' WHERE id=1")
        conn.commit()
    version = create_version(path, label="检查点")
    with connect(path) as conn:
        conn.execute("UPDATE work SET title='后来内容' WHERE id=1")
        conn.commit()
    restore_version(path, version["id"])
    with connect(path) as conn:
        assert conn.execute("SELECT title FROM work WHERE id=1").fetchone()[0] == "WAL 内容"


def test_restore_preserves_collab_and_history_and_clears_derived(tmp_path: Path) -> None:
    path = package(tmp_path)
    collab = path / "collab.sqlite3"
    with sqlite3.connect(collab) as conn:
        conn.execute("CREATE TABLE events (id INTEGER)")
        conn.execute("INSERT INTO events VALUES (1)")
        conn.commit()
    (path / "derived" / "cache").write_text("x")
    version = create_version(path, label="保留边界")
    restore_version(path, version["id"])
    with sqlite3.connect(collab) as conn:
        assert conn.execute("SELECT count(*) FROM events").fetchone()[0] == 1
    assert not (path / "derived" / "cache").exists()
    assert len(list_versions(path)) == 2


def test_session_snapshot_is_once_per_day(tmp_path: Path) -> None:
    path = package(tmp_path)
    now = datetime(2026, 8, 25, 10, tzinfo=UTC)
    assert ensure_session_snapshot(path, now=now) is not None
    assert ensure_session_snapshot(path, now=now + timedelta(hours=2)) is None
    assert ensure_session_snapshot(path, now=now + timedelta(days=1)) is not None


def test_manual_never_cleaned_and_automatic_retention(tmp_path: Path) -> None:
    path = package(tmp_path)
    now = datetime(2026, 8, 25, tzinfo=UTC)
    create_version(path, label="手动保留", created_at=now - timedelta(days=100))
    for days in range(40):
        create_version(path, source="session", label="自动", created_at=now - timedelta(days=days))
    rows = list_versions(path)
    assert any(row["label"] == "手动保留" for row in rows)
    automatic = [row for row in rows if row["source"] != "manual"]
    # The seven-day window is inclusive, so days 0..7 are retained.
    assert len(automatic) == 8 + 23 + 2
