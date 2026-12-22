"""同名的新书不盖旧书的备份（BACKUP2 第 4 条；`auto_backup._folder_for`）。

认的是**哪一本书**（协作库里 `book_identity` 那一行，第一次备份时发；备份 zip 的注释里记着它），不是名字：
- 误删一本、再建一本同名的：另起 `<包名>（<年-月-日> 起）`，旧书那几份逐字节不动、不被新书的保留规则删，新书在书架上写「还没备份过」；
- 升级前备的那几份（注释里没有身份）要认得回来：包名对得上、而且那份里的书和现在这本有同一章 / 同一卷，才认成这一本；
- 改书名、改包名、挪作品文件夹以后还是同一本：接着在原来那个子文件夹里备；
- 复制出来的两本（同一个身份）：先占着子文件夹的那本照旧，另一本备份时换一个新身份、另起子文件夹。
"""
from __future__ import annotations

import os
import shutil
from collections.abc import Generator
from datetime import UTC, date, datetime
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient

from backend import auto_backup, package_transfer
from backend.app import create_app
from backend.storage import seed_package

T0 = datetime(2026, 12, 8, 1, 0, tzinfo=UTC).timestamp()
TODAY = "20261208"
NEW_FOLDER = "巡夜录（2026-12-08 起）"


class Clock:
    now = T0


@pytest.fixture(autouse=True)
def dial(monkeypatch: pytest.MonkeyPatch) -> Generator[type[Clock], None, None]:
    Clock.now = T0
    monkeypatch.setattr(auto_backup, "clock", lambda: Clock.now)
    auto_backup.forget()
    yield Clock
    assert auto_backup.wait_idle()
    auto_backup.forget()


@pytest.fixture
def works() -> Path:
    path = Path(os.environ["NAVELSTAR_WORKS_HOME"])
    path.mkdir(parents=True, exist_ok=True)
    return path


@pytest.fixture
def folder(tmp_path: Path) -> Path:
    path = tmp_path / "backup"
    path.mkdir()
    return path


def _open(book: Path | None, folder: Path) -> tuple[FastAPI, TestClient]:
    app = create_app(book)
    client = TestClient(app)
    assert client.put("/settings/backup-root", json={"backupRoot": str(folder)}).status_code == 200
    return app, client


def _look(app: FastAPI) -> None:
    app.state.backups.tick(app.state.default_package)
    assert auto_backup.wait_idle()


def _write(client: TestClient, text: str) -> None:
    assert client.put("/chapters/c4/text", json={"text": text}).status_code == 200


def _retitle(client: TestClient, title: str) -> None:
    assert client.patch("/work", json={"title": title}).status_code == 200


def _tree(folder: Path) -> dict[str, bytes]:
    return {str(path.relative_to(folder)): path.read_bytes() for path in sorted(folder.rglob("*")) if path.is_file()}


def _shelf(client: TestClient) -> dict[str, dict[str, Any]]:
    return {one["name"]: one["backup"] for one in client.get("/packages").json()["details"]}


def _old_export(book: Path, into: Path, day: date) -> Path:
    """升级前那一版备出来的样子：同一个导出，zip 上没有注释。"""
    into.mkdir(parents=True, exist_ok=True)
    made = into / f"{into.name}-{day:%Y%m%d}.zip"
    artifact = package_transfer.export_package(book, auto_backup.BACKUP_CHOICE)
    made.write_bytes(artifact.read_bytes())
    artifact.unlink()
    moment = datetime(day.year, day.month, day.day, 12, tzinfo=UTC).timestamp()
    os.utime(made, (moment, moment))
    return made


def test_a_new_book_with_the_name_of_a_deleted_one_does_not_overwrite_its_backups(works: Path, folder: Path) -> None:
    """判据：删书 → 同名新建 → 写字 → 旧备份逐字节没动，新书另有一份（在 `巡夜录（2026-12-08 起）`）；新书备份之前书架上写「还没备份过」，
    不拿旧书的时间；之后天天备、过了保留期，旧书那几份照样一个不少。变异点：~~按包名放~~（新书当天那份盖掉旧书的）。"""
    book = works / "巡夜录.navelstar"
    seed_package(book)
    app, client = _open(book, folder)
    _write(client, "十万字的心血。")
    _look(app)
    old = _tree(folder)
    assert list(old) == [f"巡夜录/巡夜录-{TODAY}.zip"]

    shutil.rmtree(book)  # 作品文件夹被误删；90 分钟后作者重建同名书
    Clock.now = T0 + 5400
    app, client = _open(None, folder)
    assert client.post("/packages", json={"name": "巡夜录"}).status_code == 200
    assert client.post("/packages/select", json={"name": "巡夜录.navelstar"}).status_code == 200
    assert _shelf(client)["巡夜录.navelstar"]["state"] == "never"
    _retitle(client, "新书")  # 新建的书是空的：没有章，改书名算一笔
    _look(app)
    assert {name: data for name, data in _tree(folder).items() if name.startswith("巡夜录/")} == old
    assert sorted(_tree(folder)) == [f"巡夜录/巡夜录-{TODAY}.zip", f"{NEW_FOLDER}/{NEW_FOLDER}-{TODAY}.zip"]
    assert _shelf(client)["巡夜录.navelstar"] == {"state": "done", "at": "2026-12-08T02:30:00Z", "failure": None, "failedAt": None}

    for day in range(1, 80, 3):  # 新书天天写、天天备：保留规则只管它自己那个子文件夹
        Clock.now = T0 + day * 86_400
        _retitle(client, f"新书 第 {day} 天")
        _look(app)
    assert {name: data for name, data in _tree(folder).items() if name.startswith("巡夜录/")} == old


def test_backups_made_before_the_upgrade_are_recognised_as_this_book(works: Path, folder: Path) -> None:
    """判据：升级前备的那几份（zip 上没注释）认得回来：书架上照旧写它的时间；接着在同一个子文件夹里备，不另起。变异点：没注释的一律当别的书。"""
    book = works / "巡夜录.navelstar"
    seed_package(book)
    legacy = _old_export(book, folder / "巡夜录", date(2026, 12, 7))
    app, client = _open(book, folder)
    assert _shelf(client)["巡夜录.navelstar"]["at"] == "2026-12-07T12:00:00Z"
    _write(client, "升级以后的第一句。")
    _look(app)
    assert sorted(_tree(folder)) == ["巡夜录/巡夜录-20261207.zip", f"巡夜录/巡夜录-{TODAY}.zip"]
    assert legacy.is_file()


def test_backups_from_before_the_upgrade_of_a_deleted_book_are_not_taken_by_a_new_one(works: Path, folder: Path) -> None:
    """判据：升级前就误删过、又建了同名新书（空书，一章都对不上）：那几份不认成新书的——书架上「还没备份过」、新书另起子文件夹、旧的逐字节不动。"""
    old_book = works / "旧的.navelstar"
    seed_package(old_book)
    _old_export(old_book, folder / "巡夜录", date(2026, 12, 8))
    shutil.rmtree(old_book)
    before = _tree(folder)
    app, client = _open(None, folder)
    assert client.post("/packages", json={"name": "巡夜录"}).status_code == 200
    assert client.post("/packages/select", json={"name": "巡夜录.navelstar"}).status_code == 200
    assert _shelf(client)["巡夜录.navelstar"]["state"] == "never"
    _look(app)
    assert {name: data for name, data in _tree(folder).items() if name.startswith("巡夜录/")} == before
    assert f"{NEW_FOLDER}/{NEW_FOLDER}-{TODAY}.zip" in _tree(folder)


def test_renaming_the_book_its_package_or_moving_the_works_folder_keeps_it_the_same_book(
    works: Path, folder: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """判据：改书名、改包名、挪作品文件夹以后还是同一本：书架上照旧写上次备份的时间，接着在原来那个子文件夹里备，不另起。"""
    book = works / "巡夜录.navelstar"
    seed_package(book)
    app, client = _open(book, folder)
    _write(client, "改名前。")
    _look(app)
    assert client.patch("/work", json={"title": "夜巡录"}).status_code == 200

    renamed = works / "夜巡.navelstar"
    os.rename(book, renamed)
    Clock.now = T0 + 86_400
    app, client = _open(renamed, folder)
    assert _shelf(client)["夜巡.navelstar"]["at"] == "2026-12-08T01:00:00Z"
    _write(client, "改了包名。")
    _look(app)
    assert sorted(_tree(folder)) == [f"巡夜录/巡夜录-{TODAY}.zip", "巡夜录/巡夜录-20261209.zip"]

    moved_works = tmp_path / "挪过的作品文件夹"
    shutil.move(str(works), str(moved_works))
    monkeypatch.setenv("NAVELSTAR_WORKS_HOME", str(moved_works))
    Clock.now = T0 + 2 * 86_400
    app, client = _open(moved_works / "夜巡.navelstar", folder)
    _write(client, "挪了作品文件夹。")
    _look(app)
    assert sorted(_tree(folder)) == [f"巡夜录/巡夜录-{TODAY}.zip", "巡夜录/巡夜录-20261209.zip", "巡夜录/巡夜录-20261210.zip"]


def test_two_copies_of_one_book_get_their_own_folders(works: Path, folder: Path) -> None:
    """判据：在访达里复制出来的两本（同一个身份）：原来那本照旧备在原来的子文件夹；复制的那本备份时换一个新身份、另起子文件夹（按它的包名），
    谁也不盖谁。之后两本各备各的。变异点：只认身份、不看原来那个路径上的书还在不在（复制的那本接着往原来的子文件夹里写）。"""
    book = works / "巡夜录.navelstar"
    seed_package(book)
    app, client = _open(book, folder)
    _write(client, "复制之前。")
    _look(app)
    original_id = auto_backup.read_book_id(book)
    copy = works / "巡夜录 副本.navelstar"
    shutil.copytree(book, copy)
    assert auto_backup.read_book_id(copy) == original_id
    before = _tree(folder)

    Clock.now = T0 + 600
    copy_app, copy_client = _open(copy, folder)
    _write(copy_client, "副本里写的。")
    _look(copy_app)
    assert auto_backup.read_book_id(copy) not in {None, original_id}
    assert auto_backup.read_book_id(book) == original_id
    assert {name: data for name, data in _tree(folder).items() if name.startswith("巡夜录/")} == before
    assert f"巡夜录 副本/巡夜录 副本-{TODAY}.zip" in _tree(folder)

    Clock.now = T0 + 86_400
    _write(client, "原来那本接着写。")
    _look(app)
    assert sorted(_tree(folder)) == [f"巡夜录 副本/巡夜录 副本-{TODAY}.zip", f"巡夜录/巡夜录-{TODAY}.zip", "巡夜录/巡夜录-20261209.zip"]
