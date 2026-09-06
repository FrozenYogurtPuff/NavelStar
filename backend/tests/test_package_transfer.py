from __future__ import annotations

import sqlite3
import zipfile
from pathlib import Path

import pytest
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


def _export_bytes(package: Path) -> bytes:
    with TestClient(create_app(package)) as client:
        response = client.get("/packages/export")
    assert response.status_code == 200
    return response.content


def test_http_import_round_trip_drives_untyped_json_route(tmp_path: Path) -> None:
    source = tmp_path / "source.navelstar"
    target = tmp_path / "target.navelstar"
    seed_package(source)
    seed_package(target)
    payload = _export_bytes(source)
    with TestClient(create_app(target)) as client:
        response = client.post("/packages/import", content=payload, headers={"content-type": "application/zip"})
    assert response.status_code == 200
    assert response.json() == {"imported": True}
    assert client.get("/work").status_code == 200


def test_import_records_before_import_before_validating_and_replaces_assets(
    tmp_path: Path,
) -> None:
    source = tmp_path / "source.navelstar"
    target = tmp_path / "target.navelstar"
    seed_package(source)
    seed_package(target)
    with sqlite3.connect(source / "work.sqlite3") as connection:
        connection.execute("CREATE TABLE import_probe (value TEXT NOT NULL)")
        connection.execute("INSERT INTO import_probe(value) VALUES ('from-source')")
        connection.commit()
    with sqlite3.connect(source / "collab.sqlite3") as connection:
        connection.execute("CREATE TABLE import_collab_probe (value TEXT NOT NULL)")
        connection.execute("INSERT INTO import_collab_probe(value) VALUES ('from-source')")
        connection.commit()
    history = source / "history"
    history.mkdir(exist_ok=True)
    for filename in ("index.sqlite3", "manual.sqlite3"):
        with sqlite3.connect(history / filename) as connection:
            connection.execute("CREATE TABLE import_history_probe (value TEXT NOT NULL)")
            connection.execute("INSERT INTO import_history_probe(value) VALUES ('from-source')")
            connection.commit()
    (source / "derived").mkdir(exist_ok=True)
    (source / "derived" / "stale.json").write_text("stale", encoding="utf-8")
    payload = _export_bytes(source)
    events: list[str] = []

    def before_import_hook(package: str | Path) -> dict[str, str]:
        events.append("before")
        assert Path(package) == target
        assert (target / "work.sqlite3").is_file()
        with sqlite3.connect(target / "work.sqlite3") as connection, pytest.raises(
            sqlite3.OperationalError, match="no such table"
        ):
            connection.execute("SELECT value FROM import_probe").fetchone()
        events.append("observed")
        return {"id": "before-import"}

    from backend.package_transfer import import_package

    result = import_package(target, payload, before_import_hook=before_import_hook)
    assert result == {"imported": True}
    assert events == ["before", "observed"]
    assert not (target / "derived").exists()
    with sqlite3.connect(target / "work.sqlite3") as connection:
        assert connection.execute("SELECT value FROM import_probe").fetchone() == ("from-source",)
    with sqlite3.connect(target / "collab.sqlite3") as connection:
        assert connection.execute("SELECT value FROM import_collab_probe").fetchone() == ("from-source",)
    for filename in ("index.sqlite3", "manual.sqlite3"):
        with sqlite3.connect(target / "history" / filename) as connection:
            assert connection.execute("SELECT value FROM import_history_probe").fetchone() == ("from-source",)


def test_import_calls_before_import_even_for_invalid_zip(tmp_path: Path) -> None:
    package = tmp_path / "target.navelstar"
    seed_package(package)
    events: list[str] = []

    from backend.package_transfer import import_package

    def before_import_hook(_: str | Path) -> dict[str, str]:
        events.append("before")
        return {}

    with pytest.raises(Exception, match="不是合法 zip"):
        import_package(package, b"not-a-zip", before_import_hook=before_import_hook)
    assert events == ["before"]


def test_import_rejects_zip_without_work_database_without_replacing_target(tmp_path: Path) -> None:
    package = tmp_path / "target.navelstar"
    seed_package(package)
    original = (package / "work.sqlite3").read_bytes()
    artifact = tmp_path / "missing-work.zip"
    with zipfile.ZipFile(artifact, "w") as archive:
        archive.writestr("history/manual.sqlite3", b"history")

    from backend.package_transfer import import_package

    with pytest.raises(Exception, match="缺少 work.sqlite3"):
        import_package(package, artifact.read_bytes())
    assert (package / "work.sqlite3").read_bytes() == original


def test_import_rejects_zip_path_traversal_without_writing_outside_package(tmp_path: Path) -> None:
    package = tmp_path / "target.navelstar"
    seed_package(package)
    outside = tmp_path / "escaped.txt"
    artifact = tmp_path / "traversal.zip"
    with zipfile.ZipFile(artifact, "w") as archive:
        archive.writestr("../escaped.txt", "must not escape")
        archive.writestr("work.sqlite3", (package / "work.sqlite3").read_bytes())

    from backend.package_transfer import import_package

    with pytest.raises(Exception, match="导入产物包含非法路径"):
        import_package(package, artifact.read_bytes())
    assert not outside.exists()
