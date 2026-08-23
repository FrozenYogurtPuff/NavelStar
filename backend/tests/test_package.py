"""Opening a package and creating one are two different operations."""
from __future__ import annotations

import shutil
import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.storage import (
    PackageError,
    PackageNotFoundError,
    connect,
    create_package,
    load_work,
    sample_seed,
)


def test_opening_a_mistyped_path_creates_nothing(tmp_path: Path) -> None:
    """One wrong character must be a miss, not a brand new empty book."""
    typo = tmp_path / "巡夜彔.navelstar"
    with pytest.raises(PackageNotFoundError):
        load_work(typo)
    assert not typo.exists(), "the open path must never create a package"
    assert list(tmp_path.iterdir()) == []


def test_opening_a_directory_without_a_database_is_a_miss(tmp_path: Path) -> None:
    empty = tmp_path / "empty.navelstar"
    empty.mkdir()
    with pytest.raises(PackageNotFoundError):
        load_work(empty)
    assert not (empty / "work.sqlite3").exists()


def test_missing_package_is_404_and_a_broken_one_is_422(tmp_path: Path) -> None:
    missing = tmp_path / "gone.navelstar"
    client = TestClient(create_app(), raise_server_exceptions=False)

    response = client.get("/work", params={"package": str(missing)})
    assert response.status_code == 404
    assert response.json()["error"] == "package_not_found"
    assert not missing.exists()

    not_a_package = tmp_path / "book.txt"
    not_a_package.mkdir()
    assert client.get("/work", params={"package": str(not_a_package)}).status_code == 422


def test_creating_refuses_to_overwrite_an_existing_package(tmp_path: Path) -> None:
    package = tmp_path / "a.navelstar"
    create_package(package, sample_seed())
    with pytest.raises(PackageError, match="already exists"):
        create_package(package, sample_seed())
    assert load_work(package)["title"] == "巡夜录"


def test_a_failed_creation_leaves_nothing_behind(tmp_path: Path) -> None:
    package = tmp_path / "broken.navelstar"
    bad = sample_seed()
    bad["chapters"].append(dict(bad["chapters"][0]))  # duplicate primary key
    with pytest.raises(sqlite3.IntegrityError):
        create_package(package, bad)
    assert not package.exists(), "a half-written package is worse than none"


def test_a_package_missing_its_work_record_says_so(tmp_path: Path) -> None:
    """The reachable crash path: created but never seeded.

    Reading `schema_version` off a missing row used to raise
    `TypeError: 'NoneType' object is not subscriptable`.
    """
    package = tmp_path / "unseeded.navelstar"
    package.mkdir()
    conn = sqlite3.connect(package / "work.sqlite3")
    conn.execute(
        "CREATE TABLE work (id INTEGER PRIMARY KEY CHECK(id=1), title TEXT NOT NULL, "
        "schema_version INTEGER NOT NULL, revision INTEGER NOT NULL DEFAULT 0)"
    )
    conn.commit()
    conn.close()

    with pytest.raises(PackageError) as raised:
        load_work(package)
    assert not isinstance(raised.value, TypeError)
    assert "work record" in str(raised.value)

    response = TestClient(create_app(package), raise_server_exceptions=False).get("/work")
    assert response.status_code == 422
    assert response.json()["error"] == "invalid_package"


def test_a_copied_package_is_independent(tmp_path: Path) -> None:
    original = tmp_path / "a.navelstar"
    copy = tmp_path / "copy.navelstar"
    create_package(original, sample_seed())
    shutil.copytree(original, copy)

    assert {**load_work(original), "packageName": copy.name} == load_work(copy)

    with connect(copy) as conn:
        conn.execute("UPDATE work SET title='副本'")
        conn.commit()
    assert load_work(original)["title"] == "巡夜录"

    client = TestClient(create_app())
    assert client.get("/work", params={"package": str(copy)}).json()["title"] == "副本"
    assert client.get("/work", params={"package": str(original)}).json()["title"] == "巡夜录"


def test_derived_is_rebuildable_and_its_loss_is_not_fatal(seeded: Path) -> None:
    shutil.rmtree(seeded / "derived")
    assert load_work(seeded)["title"] == "巡夜录"
    assert (seeded / "derived").is_dir(), "derived/ is restored on open"


def test_the_open_package_is_a_runtime_argument_not_a_global(tmp_path: Path) -> None:
    """Design 2.1: the current package must stay swappable at runtime."""
    first = tmp_path / "one.navelstar"
    second = tmp_path / "two.navelstar"
    create_package(first, {**sample_seed(), "title": "第一部"})
    create_package(second, {**sample_seed(), "title": "第二部"})

    client = TestClient(create_app(first))
    assert client.get("/work").json()["title"] == "第一部"
    assert client.get("/work", params={"package": str(second)}).json()["title"] == "第二部"
    assert client.get("/work").json()["title"] == "第一部"


def test_package_name_comes_from_the_path_and_is_never_stored(tmp_path: Path) -> None:
    package = tmp_path / "另一个名字.navelstar"
    create_package(package, sample_seed())
    work = load_work(package)
    assert work["packageName"] == "另一个名字.navelstar"
    assert work["title"] == "巡夜录", "renaming the folder does not rename the work"
