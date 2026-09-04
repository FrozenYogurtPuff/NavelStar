from __future__ import annotations

import sqlite3
import zipfile
from pathlib import Path

from fastapi.testclient import TestClient

from backend.app import create_app
from backend.storage import seed_package


def _create_wal_only_row(database: Path) -> sqlite3.Connection:
    connection = sqlite3.connect(database)
    connection.execute("PRAGMA journal_mode=WAL")
    connection.execute("PRAGMA wal_autocheckpoint=0")
    connection.execute("CREATE TABLE IF NOT EXISTS export_probe (value TEXT NOT NULL)")
    connection.execute("INSERT INTO export_probe(value) VALUES ('wal-only')")
    connection.commit()
    return connection


def test_export_uses_sqlite_snapshot_and_preserves_package_assets(tmp_path: Path) -> None:
    package = tmp_path / "sample.navelstar"
    seed_package(package)
    writer = _create_wal_only_row(package / "work.sqlite3")
    (package / "derived").mkdir(exist_ok=True)
    (package / "derived" / "stale.json").write_text("stale", encoding="utf-8")
    history = package / "history"
    history.mkdir(exist_ok=True)
    (history / "manual.sqlite3").write_bytes(b"history-asset")

    try:
        with TestClient(create_app(package)) as client:
            response = client.get("/packages/export")
    finally:
        writer.close()

    assert response.status_code == 200
    assert response.headers["content-type"].startswith("application/zip")
    archive_path = tmp_path / "export.zip"
    archive_path.write_bytes(response.content)
    with zipfile.ZipFile(archive_path) as archive:
        assert "work.sqlite3" in archive.namelist()
        assert "history/manual.sqlite3" in archive.namelist()
        assert all(not name.startswith("derived/") for name in archive.namelist())
        work_path = tmp_path / "exported-work.sqlite3"
        work_path.write_bytes(archive.read("work.sqlite3"))

    with sqlite3.connect(work_path) as connection:
        assert connection.execute("SELECT value FROM export_probe").fetchone() == ("wal-only",)


def test_export_rejects_missing_work_database(tmp_path: Path) -> None:
    package = tmp_path / "missing.navelstar"
    package.mkdir()
    with TestClient(create_app(package)) as client:
        response = client.get("/packages/export")
    assert response.status_code == 404
    assert response.json()["error"] == "package_not_found"


def test_export_preserves_uncheckpointed_history_index_wal_row(tmp_path: Path) -> None:
    package = tmp_path / "sample.navelstar"
    seed_package(package)
    index = package / "history" / "index.sqlite3"
    index.parent.mkdir(exist_ok=True)
    writer = _create_wal_only_row(index)
    try:
        with TestClient(create_app(package)) as client:
            response = client.get("/packages/export")
    finally:
        writer.close()

    assert response.status_code == 200
    archive_path = tmp_path / "export.zip"
    archive_path.write_bytes(response.content)
    with zipfile.ZipFile(archive_path) as archive:
        exported_index = tmp_path / "exported-index.sqlite3"
        exported_index.write_bytes(archive.read("history/index.sqlite3"))

    with sqlite3.connect(exported_index) as connection:
        assert connection.execute("SELECT value FROM export_probe").fetchone() == ("wal-only",)


def test_export_does_not_use_file_copy_for_sqlite_assets() -> None:
    source = Path(__file__).resolve().parents[1] / "package_transfer.py"
    text = source.read_text(encoding="utf-8")
    assert "shutil.copy" not in text
    assert "shutil.copy2" not in text
    assert "VACUUM INTO" in text
