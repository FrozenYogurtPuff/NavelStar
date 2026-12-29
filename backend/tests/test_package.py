"""Opening a package and creating one are two different operations."""
from __future__ import annotations

import shutil
import sqlite3
from pathlib import Path
from typing import Any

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

from .conftest import book_in_works_root


def test_get_work_returns_the_complete_snapshot(seeded: Path) -> None:
    expected = load_work(seeded)
    assert expected["concepts"] and any(chapter["beats"] for chapter in expected["chapters"])
    response = TestClient(create_app(seeded)).get("/work")
    assert response.status_code == 200
    assert response.headers["content-type"] == "application/json"
    assert response.json() == expected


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
    # 指不到书的路径只会从启动参数来：`?package=` 只收书单上的书和开着的那一本（EXP-BATCH46 第 5 条），这两种在那一道就 409 了
    # （`test_harden_1103.py`）。
    missing = tmp_path / "gone.navelstar"
    response = TestClient(create_app(missing), raise_server_exceptions=False).get("/work")
    assert response.status_code == 404
    assert response.json()["error"] == "package_not_found"
    assert not missing.exists()

    not_a_package = tmp_path / "book.txt"
    not_a_package.mkdir()
    assert TestClient(create_app(not_a_package), raise_server_exceptions=False).get("/work").status_code == 422


def test_creating_refuses_to_overwrite_an_existing_package(tmp_path: Path) -> None:
    package = tmp_path / "a.navelstar"
    create_package(package, sample_seed())
    with pytest.raises(PackageError, match="already exists"):
        create_package(package, sample_seed())
    assert load_work(package)["title"] == "巡夜录"


def _unseedable() -> dict[str, Any]:
    seed = sample_seed()
    seed["chapters"].append(dict(seed["chapters"][0]))  # duplicate primary key
    return seed


def test_a_failed_creation_leaves_nothing_behind(tmp_path: Path) -> None:
    package = tmp_path / "broken.navelstar"
    with pytest.raises(sqlite3.IntegrityError):
        create_package(package, _unseedable())
    assert not package.exists(), "a half-written package is worse than none"


def test_creating_into_a_directory_the_caller_prepared(tmp_path: Path) -> None:
    """Making the folder first and asking for it to become a package is allowed.

    That is how a file picker will hand us a path (design 2.1).
    """
    package = tmp_path / "prepared.navelstar"
    package.mkdir()
    create_package(package, sample_seed())
    assert load_work(package)["title"] == "巡夜录"


def test_a_failed_creation_into_a_prepared_directory_cleans_up_only_its_own(
    tmp_path: Path,
) -> None:
    """The branch where the root exists but is not yet a package.

    `derived/` is created by this call, so a failure has to take it back —
    otherwise the caller is left with a directory that looks half like a
    package. The directory itself was not ours to make and is not ours to
    delete.
    """
    package = tmp_path / "prepared.navelstar"
    package.mkdir()
    with pytest.raises(sqlite3.IntegrityError):
        create_package(package, _unseedable())
    assert package.is_dir(), "a directory the caller made is not ours to remove"
    assert list(package.iterdir()) == [], "but everything this call made is gone"


def test_a_failed_creation_keeps_what_it_found(tmp_path: Path) -> None:
    """Rollback removes what was created, never what was already there."""
    package = tmp_path / "prepared.navelstar"
    (package / "derived").mkdir(parents=True)
    keepsake = package / "derived" / "notes.txt"
    keepsake.write_text("作者自己放进来的东西", encoding="utf-8")

    with pytest.raises(sqlite3.IntegrityError):
        create_package(package, _unseedable())
    assert keepsake.read_text(encoding="utf-8") == "作者自己放进来的东西"
    assert not (package / "work.sqlite3").exists()
    assert list(package.glob("work.sqlite3-*")) == []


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
    # 两本都在作品文件夹里：下面用 `?package=` 分别读，它只收书单上的书（EXP-BATCH46 第 5 条）。
    original = book_in_works_root("a.navelstar")
    copy = book_in_works_root("copy.navelstar")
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
    # 另一本在作品文件夹里：`?package=` 只收书单上的书和开着的那一本（EXP-BATCH46 第 5 条）。
    second = book_in_works_root("two.navelstar")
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
