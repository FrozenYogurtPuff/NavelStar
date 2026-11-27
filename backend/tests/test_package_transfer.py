from __future__ import annotations

import io
import re
import sqlite3
import tempfile
import zipfile
from datetime import UTC, datetime
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.history import create_version, list_versions
from backend.projection import project
from backend.storage import PackageError, closed_after, load_work, seed_package


def _create_wal_only_row(database: Path) -> sqlite3.Connection:
    connection = sqlite3.connect(database)
    connection.execute("PRAGMA journal_mode=WAL")
    connection.execute("PRAGMA wal_autocheckpoint=0")
    connection.execute("CREATE TABLE IF NOT EXISTS export_probe (value TEXT NOT NULL)")
    connection.execute("INSERT INTO export_probe(value) VALUES ('wal-only')")
    connection.commit()
    return connection


def test_export_and_history_never_contain_any_provider_profile_key(tmp_path: Path, monkeypatch) -> None:
    """B3: every configured profile key stays outside package/export/history bytes."""
    from backend.settings import user_settings_path, write_provider

    config = tmp_path / "user-config"
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(config))
    key_a = "test-key-a-000"
    key_b = "test-key-b-111"
    write_provider("http://provider-a", key_a, ["model-a"], "profile-a", name="档案 A")
    write_provider("http://provider-b", key_b, ["model-b"], "profile-b", name="档案 B")
    settings = user_settings_path().read_bytes()
    assert key_a in settings.decode("utf-8")
    assert key_b in settings.decode("utf-8")

    package = tmp_path / "sample.navelstar"
    seed_package(package)
    version = create_version(package, label="B3 key isolation")
    snapshot = package / "history" / f"{version['id']}.sqlite3"
    assert snapshot.is_file()

    exported = _export_bytes(package)
    with zipfile.ZipFile(io.BytesIO(exported)) as archive:
        exported_files = [archive.read(name) for name in archive.namelist()]

    package_files = [path.read_bytes() for path in package.rglob("*") if path.is_file()]
    for key in (key_a.encode("utf-8"), key_b.encode("utf-8")):
        assert all(key not in content for content in package_files)
        assert all(key not in content for content in exported_files)
        assert key not in snapshot.read_bytes()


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

    with closed_after(sqlite3.connect(work_path)) as connection:
        assert connection.execute("SELECT value FROM export_probe").fetchone() == ("wal-only",)


def test_the_package_export_stays_out_of_the_browser_cache_and_leaves_nothing_behind(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """整本书连历史版本：回包 `no-store`，不进浏览器的缓存（同数据迁移导出，CONTROL 10-30）。每取一次当场打一份、发完就删：
    连取两次（Playwright 录 trace 补取响应体就是这样）两次都是整份，临时目录里什么也不留。"""
    scratch = tmp_path / "临时"
    scratch.mkdir()
    monkeypatch.setattr(tempfile, "tempdir", str(scratch))
    package = tmp_path / "sample.navelstar"
    seed_package(package)
    with TestClient(create_app(package)) as client:
        first = client.get("/packages/export")
        second = client.get("/packages/export")
    for response in (first, second):
        assert response.status_code == 200
        assert response.headers["cache-control"] == "no-store"
    with zipfile.ZipFile(io.BytesIO(first.content)) as one, zipfile.ZipFile(io.BytesIO(second.content)) as other:
        assert "work.sqlite3" in one.namelist()
        assert sorted(other.namelist()) == sorted(one.namelist())
    assert list(scratch.iterdir()) == []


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

    with closed_after(sqlite3.connect(exported_index)) as connection:
        assert connection.execute("SELECT value FROM export_probe").fetchone() == ("wal-only",)


def test_export_does_not_use_file_copy_for_sqlite_assets() -> None:
    source = Path(__file__).resolve().parents[1] / "package_transfer.py"
    text = source.read_text(encoding="utf-8")
    assert "shutil.copy" not in text
    assert "shutil.copy2" not in text
    assert "VACUUM INTO" in text


def test_import_moves_the_old_package_aside_instead_of_replacing_files() -> None:
    source = Path(__file__).resolve().parents[1] / "package_transfer.py"
    text = source.read_text(encoding="utf-8")
    assert "_replace_portable_files" not in text
    assert "os.replace(source" not in text
    assert "shutil.move" in text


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
    assert response.json() == {"imported": True, "generation": 1, "modelSettings": None}  # 单 34：包里没带模型设置是 null；导入开着的那一本代次加一（0 → 1）
    assert client.get("/work").status_code == 200


def test_import_installs_the_work_database_already_in_wal_mode(tmp_path: Path) -> None:
    """同还原（`test_history.py` 的 `test_restore_swaps_in_a_database_already_in_wal_mode`）：导出包里的 work.sqlite3 是
    `VACUUM INTO` 出来的（回滚日志模式），导入原样换上去，导入之后同时到的那几个读会抢着把它切成 WAL、输的那个 500。
    换上去之前就切好。变异：导入里不调 `make_wal` → 红在最后一句。"""
    from backend.package_transfer import import_package

    source = tmp_path / "source.navelstar"
    target = tmp_path / "target.navelstar"
    seed_package(source)
    seed_package(target)
    payload = _export_bytes(source)
    with zipfile.ZipFile(io.BytesIO(payload)) as archive:
        exported = archive.read("work.sqlite3")[:20]
    # 前提：包里那一份是回滚日志模式（文件头第 18、19 字节 1 = 回滚日志，2 = WAL）。
    assert (exported[18], exported[19]) == (1, 1)
    import_package(target, payload)
    header = (target / "work.sqlite3").read_bytes()[:20]
    assert (header[18], header[19]) == (2, 2)


def _history_ids(package: Path) -> set[str]:
    return {row["id"] for row in list_versions(package)}


def _backup_history_rows(backup: Path) -> list[dict[str, str]]:
    with closed_after(sqlite3.connect(backup / "history" / "index.sqlite3")) as connection:
        return [
            {
                "id": row[0],
                "source": row[1],
            }
            for row in connection.execute("SELECT id, source FROM version")
        ]


def _backup_dirs(parent: Path, package_name: str) -> list[Path]:
    return sorted(parent.glob(f"{package_name}_backup-*"))


def test_http_import_keeps_old_package_history_in_backup_and_uses_new_history(
    tmp_path: Path,
) -> None:
    source = tmp_path / "source.navelstar"
    target = tmp_path / "target.navelstar"
    seed_package(source)
    seed_package(target)
    with closed_after(sqlite3.connect(source / "work.sqlite3")) as connection:
        connection.execute("UPDATE work SET title = '导入的新书' WHERE id = 1")
        connection.commit()
    with closed_after(sqlite3.connect(target / "work.sqlite3")) as connection:
        connection.execute("UPDATE work SET title = '作者的旧书' WHERE id = 1")
        connection.commit()
    create_version(source, label="新包历史")
    old_versions = {
        create_version(target, label="旧包历史一")["id"],
        create_version(target, label="旧包历史二")["id"],
    }
    payload = _export_bytes(source)
    source_history_ids = _history_ids(source)

    with TestClient(create_app(target)) as client:
        response = client.post(
            "/packages/import",
            content=payload,
            headers={"content-type": "application/zip"},
        )
    assert response.status_code == 200
    assert response.json() == {"imported": True, "generation": 1, "modelSettings": None}  # 单 34：包里没带模型设置是 null；导入开着的那一本代次加一（0 → 1）

    assert _history_ids(target) == source_history_ids
    backups = _backup_dirs(tmp_path, target.name)
    assert len(backups) == 1
    backup = backups[0]
    assert re.fullmatch(
        r"target\.navelstar_backup-\d{8}-\d{6}(-\d+)?", backup.name
    )
    assert backup.suffix != ".navelstar"
    with closed_after(sqlite3.connect(target / "work.sqlite3")) as connection:
        assert connection.execute("SELECT title FROM work WHERE id=1").fetchone()[0] == "导入的新书"
    with closed_after(sqlite3.connect(backup / "work.sqlite3")) as connection:
        assert connection.execute("SELECT title FROM work WHERE id=1").fetchone()[0] == "作者的旧书"
    backup_rows = _backup_history_rows(backup)
    assert len(backup_rows) == 4
    assert old_versions <= {row["id"] for row in backup_rows}
    assert sum(row["source"] == "manual" for row in backup_rows) == 2
    assert sum(row["source"] == "session" for row in backup_rows) == 1
    before_rows = [row for row in backup_rows if row["source"] == "before-import"]
    assert len(before_rows) == 1
    assert (backup / "history" / f"{before_rows[0]['id']}.sqlite3").is_file()


def test_import_does_not_overwrite_previous_backup(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    source = tmp_path / "source.navelstar"
    target = tmp_path / "target.navelstar"
    seed_package(source)
    seed_package(target)
    create_version(source, label="新包历史")
    create_version(target, label="旧包历史")
    payload = _export_bytes(source)

    from backend import package_transfer
    from backend.package_transfer import import_package

    class FixedDatetime:
        @classmethod
        def now(cls) -> datetime:
            return datetime(2026, 9, 7, 15, 30, 12, tzinfo=UTC)

    monkeypatch.setattr(package_transfer, "datetime", FixedDatetime)
    import_package(target, payload)
    backups = _backup_dirs(tmp_path, target.name)
    assert len(backups) == 1
    first_backup_work = (backups[0] / "work.sqlite3").read_bytes()
    import_package(target, payload)
    backups = _backup_dirs(tmp_path, target.name)
    assert len(backups) == 2
    stamp = datetime(2026, 9, 7, 15, 30, 12, tzinfo=UTC).astimezone().strftime(
        "%Y%m%d-%H%M%S"
    )
    assert {backup.name for backup in backups} == {
        f"target.navelstar_backup-{stamp}",
        f"target.navelstar_backup-{stamp}-2",
    }
    assert (backups[0] / "work.sqlite3").read_bytes() == first_backup_work
    assert all(backup.suffix != ".navelstar" for backup in backups)
    assert all(
        re.fullmatch(r"target\.navelstar_backup-\d{8}-\d{6}(-\d+)?", backup.name)
        for backup in backups
    )


def test_import_rolls_back_when_installing_imported_assets_fails(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    source = tmp_path / "source.navelstar"
    target = tmp_path / "target.navelstar"
    seed_package(source)
    seed_package(target)
    with closed_after(sqlite3.connect(target / "work.sqlite3")) as connection:
        connection.execute("UPDATE work SET title = '旧包' WHERE id = 1")
        connection.commit()
    (target / "settings.json").write_bytes(b"old-settings")
    (target / "derived" / "old-cache").write_text("old", encoding="utf-8")
    payload = _export_bytes(source)

    import shutil

    from backend.package_transfer import import_package
    original_move = shutil.move
    calls = 0

    def fail_on_second_move(source_path: str, destination_path: str) -> str:
        nonlocal calls
        calls += 1
        if calls == 1:
            raise OSError("simulated install failure")
        return original_move(source_path, destination_path)

    monkeypatch.setattr(shutil, "move", fail_on_second_move)
    with pytest.raises(PackageError, match="导入产物覆盖失败"):
        import_package(target, payload)

    with closed_after(sqlite3.connect(target / "work.sqlite3")) as connection:
        assert connection.execute("SELECT title FROM work WHERE id=1").fetchone()[0] == "旧包"
    assert (target / "settings.json").read_bytes() == b"old-settings"
    assert (target / "derived" / "old-cache").read_text(encoding="utf-8") == "old"
    assert len(_backup_dirs(tmp_path, target.name)) == 0


def test_import_preserves_settings_and_keeps_derived_only_in_backup(tmp_path: Path) -> None:
    source = tmp_path / "source.navelstar"
    target = tmp_path / "target.navelstar"
    seed_package(source)
    seed_package(target)
    settings = '{"version":1,"agent":{"model":"x:y","reasoningEffort":null}}'
    (target / "settings.json").write_bytes(settings.encode())
    (target / "derived").mkdir(exist_ok=True)
    (target / "derived" / "old-cache").write_text("old", encoding="utf-8")
    payload = _export_bytes(source)

    from backend.package_transfer import import_package

    import_package(target, payload)
    assert (target / "settings.json").read_bytes() == settings.encode()
    backup = _backup_dirs(tmp_path, target.name)[0]
    assert (backup / "settings.json").read_bytes() == settings.encode()
    assert not (target / "derived" / "old-cache").exists()
    assert (backup / "derived" / "old-cache").read_text(encoding="utf-8") == "old"


def test_import_carries_the_book_settings_over_with_the_atomic_writer(tmp_path: Path, monkeypatch) -> None:
    # 书里那份设置和别的设置一样原子地换上去（同目录临时文件 + fsync + os.replace），~~`write_bytes` 直写~~：写到一半出事不留半截。
    source = tmp_path / "source.navelstar"
    target = tmp_path / "target.navelstar"
    seed_package(source)
    seed_package(target)
    settings = '{"version":1,"agent":{"model":"x:y","reasoningEffort":null}}'
    (target / "settings.json").write_bytes(settings.encode())
    payload = _export_bytes(source)

    from backend import package_transfer

    written: list[tuple[Path, bytes]] = []
    real = package_transfer.write_file_atomically

    def spy(path: Path, data: bytes) -> None:
        written.append((Path(path).resolve(), data))
        real(path, data)

    monkeypatch.setattr(package_transfer, "write_file_atomically", spy)
    package_transfer.import_package(target, payload)
    assert written == [((target / "settings.json").resolve(), settings.encode())]
    assert (target / "settings.json").read_bytes() == settings.encode()


# 第三格：书里多出几份导入前的点。路径不合法的包一份都不打（单子 EXP-SEC1：条目名那一遍在打点之前，~~三种都先打一份~~）。
@pytest.mark.parametrize(
    ("artifact_name", "artifact_builder", "before_import_points"),
    [
        ("not-a-zip", lambda package, path: path.write_bytes(b"not-a-zip"), 1),
        (
            "missing-work.zip",
            lambda package, path: _write_zip(path, {"history/manual.sqlite3": b"history"}),
            1,
        ),
        (
            "traversal.zip",
            lambda package, path: _write_zip(
                path,
                {"../escaped.txt": b"must not escape", "work.sqlite3": (package / "work.sqlite3").read_bytes()},
            ),
            0,
        ),
    ],
)

def test_invalid_import_does_not_move_package_or_create_backup(
    tmp_path: Path, artifact_name: str, artifact_builder, before_import_points: int,
) -> None:
    package = tmp_path / "target.navelstar"
    seed_package(package)
    original_title = sqlite3.connect(package / "work.sqlite3").execute(
        "SELECT title FROM work WHERE id=1"
    ).fetchone()[0]
    original_history = _history_ids(package)
    with closed_after(sqlite3.connect(package / "work.sqlite3")) as connection:
        original_chapters = connection.execute("SELECT count(*) FROM chapter").fetchone()[0]
    artifact = tmp_path / artifact_name
    artifact_builder(package, artifact)

    from backend.package_transfer import import_package

    with pytest.raises(PackageError):
        import_package(package, artifact.read_bytes())
    assert package.is_dir()
    with closed_after(sqlite3.connect(package / "work.sqlite3")) as connection:
        assert connection.execute("SELECT title FROM work WHERE id=1").fetchone()[0] == original_title
        assert connection.execute("SELECT count(*) FROM chapter").fetchone()[0] == original_chapters
    assert len(_backup_dirs(tmp_path, package.name)) == 0
    rows = list_versions(package)
    assert _history_ids(package) == original_history | {row["id"] for row in rows if row["source"] == "before-import"}
    assert sum(row["source"] == "before-import" for row in rows) == before_import_points


def _write_zip(path: Path, entries: dict[str, bytes]) -> None:
    with zipfile.ZipFile(path, "w") as archive:
        for name, content in entries.items():
            archive.writestr(name, content)


def test_import_records_before_import_before_validating_and_replaces_assets(
    tmp_path: Path,
) -> None:
    source = tmp_path / "source.navelstar"
    target = tmp_path / "target.navelstar"
    seed_package(source)
    seed_package(target)
    with closed_after(sqlite3.connect(source / "work.sqlite3")) as connection:
        connection.execute("CREATE TABLE import_probe (value TEXT NOT NULL)")
        connection.execute("INSERT INTO import_probe(value) VALUES ('from-source')")
        connection.commit()
    with closed_after(sqlite3.connect(source / "collab.sqlite3")) as connection:
        connection.execute("CREATE TABLE import_collab_probe (value TEXT NOT NULL)")
        connection.execute("INSERT INTO import_collab_probe(value) VALUES ('from-source')")
        connection.commit()
    history = source / "history"
    history.mkdir(exist_ok=True)
    for filename in ("index.sqlite3", "manual.sqlite3"):
        with closed_after(sqlite3.connect(history / filename)) as connection:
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
        with closed_after(sqlite3.connect(target / "work.sqlite3")) as connection, pytest.raises(
            sqlite3.OperationalError, match="no such table"
        ):
            connection.execute("SELECT value FROM import_probe").fetchone()
        events.append("observed")
        return {"id": "before-import"}

    from backend.package_transfer import import_package

    result = import_package(target, payload, before_import_hook=before_import_hook)
    assert result == {"imported": True, "modelSettings": None}  # 单 34：包里没带模型设置是 null
    assert events == ["before", "observed"]
    assert not (target / "derived").exists()
    with closed_after(sqlite3.connect(target / "work.sqlite3")) as connection:
        assert connection.execute("SELECT value FROM import_probe").fetchone() == ("from-source",)
    with closed_after(sqlite3.connect(target / "collab.sqlite3")) as connection:
        assert connection.execute("SELECT value FROM import_collab_probe").fetchone() == ("from-source",)
    for filename in ("index.sqlite3", "manual.sqlite3"):
        with closed_after(sqlite3.connect(target / "history" / filename)) as connection:
            assert connection.execute("SELECT value FROM import_history_probe").fetchone() == ("from-source",)


def test_import_calls_before_import_even_for_invalid_zip(tmp_path: Path) -> None:
    package = tmp_path / "target.navelstar"
    seed_package(package)
    events: list[str] = []

    from backend.package_transfer import import_package

    def before_import_hook(_: str | Path) -> dict[str, str]:
        events.append("before")
        return {}

    with pytest.raises(PackageError, match="不是合法 zip"):
        import_package(package, b"not-a-zip", before_import_hook=before_import_hook)
    assert events == ["before"]


def test_import_clears_dangling_card_existence_bounds(tmp_path: Path) -> None:
    source = tmp_path / "source.navelstar"
    target = tmp_path / "target.navelstar"
    seed_package(source)
    seed_package(target)
    with closed_after(sqlite3.connect(source / "work.sqlite3")) as connection:
        connection.execute(
            "UPDATE concept SET exists_from=NULL, exists_until='deleted-point' WHERE id='k5'"
        )
        connection.commit()
    payload = _export_bytes(source)

    from backend.package_transfer import import_package

    assert import_package(target, payload) == {"imported": True, "modelSettings": None}  # 单 34：包里没带模型设置是 null
    work = load_work(target)
    card = next(card for card in work["concepts"] if card["id"] == "k5")
    points = [node["id"] for node in work["timeNodes"] if node["kind"] == "point"]
    assert all(project(work, card, point)["state"] == "active" for point in [None, *points])


def test_import_clears_dangling_relation_existence_bounds(tmp_path: Path) -> None:
    source = tmp_path / "source.navelstar"
    target = tmp_path / "target.navelstar"
    seed_package(source)
    seed_package(target)
    with closed_after(sqlite3.connect(source / "work.sqlite3")) as connection:
        connection.execute(
            "UPDATE relation SET exists_from=NULL, exists_until='deleted-point' WHERE id='rel1'"
        )
        connection.commit()
    payload = _export_bytes(source)

    from backend.package_transfer import import_package

    assert import_package(target, payload) == {"imported": True, "modelSettings": None}  # 单 34：包里没带模型设置是 null
    work = load_work(target)
    card = next(card for card in work["relations"] if card["id"] == "rel1")
    points = [node["id"] for node in work["timeNodes"] if node["kind"] == "point"]
    assert all(project(work, card, point)["state"] == "active" for point in [None, *points])


def test_import_clears_dangling_concept_exists_from(tmp_path: Path) -> None:
    source = tmp_path / "source.navelstar"
    target = tmp_path / "target.navelstar"
    seed_package(source)
    seed_package(target)
    with closed_after(sqlite3.connect(source / "work.sqlite3")) as connection:
        connection.execute("UPDATE concept SET exists_from='deleted-point' WHERE id='k1'")
        connection.commit()
    payload = _export_bytes(source)

    from backend.agent_tools import read_setting_card
    from backend.package_transfer import import_package

    assert import_package(target, payload) == {"imported": True, "modelSettings": None}  # 单 34：包里没带模型设置是 null
    work = load_work(target)
    card = next(card for card in work["concepts"] if card["id"] == "k1")
    assert card["existsFrom"] is None
    assert read_setting_card(work, "k1", "t3")["exists_from"]["title"] != "⚠ 查不到这个时间点"


def test_import_rejects_zip_without_work_database_without_replacing_target(tmp_path: Path) -> None:
    package = tmp_path / "target.navelstar"
    seed_package(package)
    original = (package / "work.sqlite3").read_bytes()
    artifact = tmp_path / "missing-work.zip"
    with zipfile.ZipFile(artifact, "w") as archive:
        archive.writestr("history/manual.sqlite3", b"history")

    from backend.package_transfer import import_package

    with pytest.raises(PackageError, match="缺少 work.sqlite3"):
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

    with pytest.raises(PackageError, match="导入产物包含非法路径"):
        import_package(package, artifact.read_bytes())
    assert not outside.exists()
