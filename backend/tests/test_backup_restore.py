"""书架上「从备份恢复」（RESTORE，作者 12-22「全部修改。」清单第 21 条，单子 order-be-restore；`backend/backup_restore.py`）。

都走真路由：`PUT /settings/backup-root`、`POST /backups/run`（「立即备份」）、`PUT /chapters/{id}/text`（作者打字）、`GET /packages/backups`（框里左边那一栏）、
`GET /packages/backups/copy`（点中一份）、`POST /packages/restore`（恢复）、`GET /packages`（书架）、`POST /packages/select` + `GET /work`（打开书）。
时间用拨过的钟（`auto_backup.clock`），同 `test_auto_backup.py`。每一条结束都核：备份文件夹里逐文件（名字、大小、修改时间、内容）和恢复之前一样。
"""
from __future__ import annotations

import errno
import hashlib
import io
import json
import os
import shutil
import sqlite3
import time
import zipfile
from collections.abc import Generator
from contextlib import closing
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any, Self

import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic_ai.messages import ModelResponse, TextPart

from backend import auto_backup, autosave, backup_restore, package_transfer, settings
from backend.app import create_app
from backend.collab import save_round
from backend.history import list_versions
from backend.storage import CURRENT_SCHEMA_VERSION, seed_package

T0 = datetime(2026, 12, 8, 1, 0, tzinfo=UTC).timestamp()
DAY = 86_400.0
FAKE_KEY = "sk-test-FAKE-RESTORE-KEY-9a8b7c6d5e"


@dataclass
class Clock:
    now: float = T0


@pytest.fixture(autouse=True)
def nothing_outlives_its_test() -> Generator[None, None, None]:
    auto_backup.forget()
    backup_restore.forget()
    yield
    assert auto_backup.wait_idle()
    auto_backup.forget()
    backup_restore.forget()


@pytest.fixture
def works() -> Path:
    path = Path(os.environ["NAVELSTAR_WORKS_HOME"])
    path.mkdir(parents=True, exist_ok=True)
    return path


@pytest.fixture
def book(works: Path) -> Path:
    path = works / "巡夜录.navelstar"
    seed_package(path)
    return path


@pytest.fixture
def app(book: Path) -> FastAPI:
    return create_app(book)


@pytest.fixture
def client(app: FastAPI) -> TestClient:
    return TestClient(app)


@pytest.fixture
def dial(monkeypatch: pytest.MonkeyPatch) -> Generator[Clock, None, None]:
    clock = Clock()
    monkeypatch.setattr(autosave, "AFTER_WRITE_SECONDS", 0.0)
    monkeypatch.setattr(auto_backup, "clock", lambda: clock.now)
    yield clock
    assert auto_backup.wait_idle() and autosave.wait_idle()


@pytest.fixture
def folder(client: TestClient, tmp_path: Path) -> Path:
    path = tmp_path / "backup"
    path.mkdir()
    _ok(client.put("/settings/backup-root", json={"backupRoot": str(path)}))
    return path


def _ok(response: Any) -> Any:
    assert response.status_code == 200, response.text
    return response.json()


def _refused(response: Any, status: int, code: str) -> str:
    assert response.status_code == status, response.text
    body = response.json()
    assert body["error"] == code, body
    return str(body["detail"])


def _write(client: TestClient, text: str, chapter: str = "c4", package: Path | None = None) -> None:
    query = f"?package={package}" if package is not None else ""
    _ok(client.put(f"/chapters/{chapter}/text{query}", json={"text": text}))
    assert autosave.wait_idle()


def _talk(book: Path, thread: str, round_id: str, words: str) -> None:
    save_round(book, thread_id=thread, round_id=round_id, focus={"kind": "chapter", "id": "c3"}, user_message=words,
               context_text=f"{words}的上下文", messages=[ModelResponse(parts=[TextPart(f"{words}的回答")])], tool_calls=[])


def _snapshot(root: Path) -> dict[str, tuple[int, int, str]]:
    """一个文件夹里逐文件：大小、修改时间（纳秒）、内容摘要。"""
    found: dict[str, tuple[int, int, str]] = {}
    for path in sorted(root.rglob("*")):
        if path.is_file():
            stat = path.stat()
            found[path.relative_to(root).as_posix()] = (stat.st_size, stat.st_mtime_ns, hashlib.sha256(path.read_bytes()).hexdigest())
    return found


def _works_entries(works: Path) -> list[str]:
    """作品文件夹里的每一样（连隐藏的临时目录）。"""
    return sorted(entry.name for entry in works.iterdir())


def _rows(db: Path, skip: frozenset[str] = frozenset()) -> dict[str, list[tuple[Any, ...]]]:
    with closing(sqlite3.connect(f"file:{db}?mode=ro", uri=True)) as conn:
        tables = [str(row[0]) for row in conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")]
        return {table: sorted(conn.execute(f'SELECT * FROM "{table}"').fetchall(), key=repr) for table in tables if table not in skip}


def _member(archive: Path, member: str, into: Path) -> Path:
    into.mkdir(parents=True, exist_ok=True)
    target = into / f"{archive.stem}-{member}"
    with zipfile.ZipFile(archive) as opened:
        target.write_bytes(opened.read(member))
    return target


def _backups(client: TestClient) -> dict[str, Any]:
    return dict(_ok(client.get("/packages/backups")))


def _the_book(listing: dict[str, Any], folder: str = "巡夜录") -> dict[str, Any]:
    [one] = [book for book in listing["books"] if book["folder"] == folder]
    return dict(one)


def _restore(client: TestClient, file: str, name: str, folder: str = "巡夜录") -> Any:
    return client.post("/packages/restore", json={"folder": folder, "file": file, "name": name})


def _two_copies(client: TestClient, dial: Clock) -> None:
    """12-08 备一份（正文「旧的那一句」），改几个字，12-09 再备一份（「新的那一句」）。"""
    _write(client, "旧的那一句。")
    _ok(client.post("/backups/run"))
    dial.now = T0 + DAY
    _write(client, "新的那一句。")
    _ok(client.post("/backups/run"))


# —— 判据一：删掉书，从旧那份恢复 ——


def test_deleted_book_comes_back_from_the_older_copy_as_it_was_and_the_backup_folder_is_untouched(
        client: TestClient, app: FastAPI, book: Path, works: Path, folder: Path, dial: Clock, tmp_path: Path) -> None:
    """造一本书 → 备份 → 改几个字 → 再备份 → 删掉书 → 从旧那份恢复：正文、卡、对话和备份那一刻逐项相同（作品库、协作库逐表逐行和那一份 zip 里的一样，
    只有书名换成恢复时起的名字、书的身份换了新的）；书架上只多一本；备份文件夹前后逐文件比对相同。框里左边那一本标「书架上没有」，各份新的在前，
    点中旧的那一份看得到几卷几章、多少字。变异点：恢复里不拷副本、直接从备份文件夹解包；书名不改；身份不换。"""
    _talk(book, "m", "m1", "第一轮")
    _talk(book, "m", "m2", "第二轮")
    _two_copies(client, dial)
    older, newer = "巡夜录-20261208.zip", "巡夜录-20261209.zip"
    before = _snapshot(folder)
    assert set(before) == {f"巡夜录/{older}", f"巡夜录/{newer}"}
    shutil.rmtree(book)
    shelf_before = _ok(client.get("/packages"))["packages"]

    listing = _backups(client)
    assert listing["state"] == "ok" and listing["detail"] is None
    entry = _the_book(listing)
    assert entry["title"] == "巡夜录" and entry["shelfName"] is None
    assert [copy["file"] for copy in entry["copies"]] == [newer, older]
    assert [copy["day"] for copy in entry["copies"]] == ["2026-12-09", "2026-12-08"]
    assert entry["copies"][1]["at"] == "2026-12-08T01:00:00Z"
    assert entry["copies"][1]["bytes"] == (folder / "巡夜录" / older).stat().st_size
    facts = _ok(client.get("/packages/backups/copy", params={"folder": "巡夜录", "file": older}))
    assert facts["title"] == "巡夜录" and facts["chapterCount"] > 0 and facts["volumeCount"] > 0
    assert facts["wordCount"] > 0

    restored_name = _ok(_restore(client, older, "巡夜录（12-08 备份）"))["name"]
    assert restored_name == "巡夜录（12-08 备份）.navelstar"
    shelf = _ok(client.get("/packages"))
    assert shelf["packages"] == sorted([*shelf_before, restored_name])
    assert _works_entries(works) == sorted([*shelf_before, restored_name])  # 没留下临时目录
    restored = works / restored_name
    [detail] = [one for one in shelf["details"] if one["name"] == restored_name]
    assert detail["title"] == "巡夜录（12-08 备份）"

    scratch = tmp_path / "unzipped"
    zip_work = _member(folder / "巡夜录" / older, "work.sqlite3", scratch)
    zip_collab = _member(folder / "巡夜录" / older, "collab.sqlite3", scratch)
    mine, theirs = _rows(restored / "work.sqlite3"), _rows(zip_work)
    assert mine.pop("work") != theirs.pop("work")  # 只有书名不同
    assert mine == theirs
    with closing(sqlite3.connect(restored / "work.sqlite3")) as conn:
        assert conn.execute("SELECT text FROM chapter WHERE id='c4'").fetchone()[0] == "旧的那一句。"
    mine_collab, theirs_collab = _rows(restored / "collab.sqlite3"), _rows(zip_collab)
    assert mine_collab.pop("book_identity") != theirs_collab.pop("book_identity")
    assert {table: rows for table, rows in mine_collab.items() if table in theirs_collab} == theirs_collab
    assert all(not rows for table, rows in mine_collab.items() if table not in theirs_collab)
    assert any("第一轮" in repr(row) for row in theirs_collab["round"]) and any("第二轮" in repr(row) for row in theirs_collab["round"])
    assert not (restored / "history").exists() and not (restored / "settings.json").exists()

    # 能打开、能读出那一刻的正文
    _ok(client.post("/packages/select", json={"name": restored_name}))
    chapters = {one["id"]: one["text"] for one in _ok(client.get("/work"))["chapters"]}
    assert chapters["c4"] == "旧的那一句。"
    assert _snapshot(folder) == before


def test_restore_does_not_open_the_new_book_or_touch_the_open_one(client: TestClient, app: FastAPI, book: Path, works: Path,
                                                                  folder: Path, dial: Clock) -> None:
    """恢复不打开新书、不换开着的那一本（`default_package`、代次不动）、不往开着的那一本里打「当天第一次改动前」的点、不动它一个字节。
    变异点：路由标成打点；恢复完 select 新书。"""
    _two_copies(client, dial)
    generation = app.state.package_generation
    versions = len(list_versions(book))
    dial.now = T0 + 2 * DAY
    work_before = _snapshot(book)
    _ok(_restore(client, "巡夜录-20261208.zip", "旧稿"))
    assert app.state.default_package is not None and Path(app.state.default_package).resolve() == book.resolve()
    assert app.state.package_generation == generation
    assert len(list_versions(book)) == versions
    assert _snapshot(book) == work_before
    assert _ok(client.get("/packages"))["current"] == "巡夜录.navelstar"


# —— 判据二：原书还在时恢复同一本 ——


def test_restoring_while_the_original_is_still_there_gives_two_independent_books(client: TestClient, book: Path, works: Path,
                                                                                  folder: Path, dial: Clock, tmp_path: Path) -> None:
    """原书还在时恢复同一本：两本各自能开、能写、能各自备份，互不影响——恢复出来的那本身份是新的，备份另起子文件夹（以它的名字），原书的子文件夹里
    只有原书的那几份。框里原书那一栏认得是书架上那一本（`shelfName`）。变异点：身份不换（`_store_book_id(fresh=False)`）。"""
    _two_copies(client, dial)
    assert _the_book(_backups(client))["shelfName"] == "巡夜录.navelstar"
    original_id = auto_backup.read_book_id(book)
    restored = works / _ok(_restore(client, "巡夜录-20261208.zip", "巡夜录（12-08 备份）"))["name"]
    assert auto_backup.read_book_id(restored) not in {None, original_id}
    assert auto_backup.read_book_id(book) == original_id

    dial.now = T0 + 2 * DAY
    _write(client, "原书第三天。", package=book)
    _write(client, "恢复出来的那本自己写。", package=restored)
    results = {one["name"]: one["ok"] for one in _ok(client.post("/backups/run"))["results"]}
    assert results == {"巡夜录.navelstar": True, "巡夜录（12-08 备份）.navelstar": True}
    assert sorted(path.name for path in (folder / "巡夜录").iterdir()) == ["巡夜录-20261208.zip", "巡夜录-20261209.zip", "巡夜录-20261210.zip"]
    assert sorted(path.name for path in (folder / "巡夜录（12-08 备份）").iterdir()) == ["巡夜录（12-08 备份）-20261210.zip"]
    scratch = tmp_path / "unzipped"
    for sub, text in (("巡夜录", "原书第三天。"), ("巡夜录（12-08 备份）", "恢复出来的那本自己写。")):
        db = _member(folder / sub / f"{sub}-20261210.zip", "work.sqlite3", scratch)
        with closing(sqlite3.connect(db)) as conn:
            assert conn.execute("SELECT text FROM chapter WHERE id='c4'").fetchone()[0] == text
    for name, text in (("巡夜录.navelstar", "原书第三天。"), ("巡夜录（12-08 备份）.navelstar", "恢复出来的那本自己写。")):
        _ok(client.post("/packages/select", json={"name": name}))
        assert {one["id"]: one["text"] for one in _ok(client.get("/work"))["chapters"]}["c4"] == text
    listing = {one["folder"]: one["shelfName"] for one in _backups(client)["books"]}
    assert listing == {"巡夜录": "巡夜录.navelstar", "巡夜录（12-08 备份）": "巡夜录（12-08 备份）.navelstar"}


def test_a_book_restored_after_the_original_was_deleted_backs_up_into_its_own_folder(client: TestClient, book: Path, works: Path,
                                                                                      folder: Path, dial: Clock) -> None:
    """原书删掉以后恢复出来的那本：下一次备份另起子文件夹，原书那个子文件夹（和里面的几份）一个字节不动——备份里带着原书的身份，不换的话它会被认成
    原书、写进原书的子文件夹（保留规则还会删原书的旧备份）。变异点：身份不换。"""
    _two_copies(client, dial)
    shutil.rmtree(book)
    before = _snapshot(folder / "巡夜录")
    restored = works / _ok(_restore(client, "巡夜录-20261208.zip", "找回来的"))["name"]
    dial.now = T0 + 2 * DAY
    _write(client, "找回来以后接着写。", package=restored)
    assert _ok(client.post("/backups/run"))["results"] == [{"name": "找回来的.navelstar", "title": "找回来的", "ok": True, "reason": None}]
    assert _snapshot(folder / "巡夜录") == before
    assert sorted(path.name for path in (folder / "找回来的").iterdir()) == ["找回来的-20261210.zip"]


# —— 不覆盖、不改动现有的书 ——


def test_a_taken_name_is_refused_and_nothing_is_written(client: TestClient, book: Path, works: Path, folder: Path, dial: Clock) -> None:
    """重名照新建作品的规矩拦（同一句话）：原书一个字节不动，作品文件夹里什么都不多。变异点：不看重名直接换名（POSIX 上空目录会被换掉、非空的报错）。"""
    _two_copies(client, dial)
    (works / "空文件夹.navelstar").mkdir()
    before, entries = _snapshot(book), _works_entries(works)
    for name in ("巡夜录", "空文件夹"):
        detail = _refused(_restore(client, "巡夜录-20261208.zip", name), 409, "name_taken")
        assert detail == "这个名字已经有一部作品了，换一个。"
    assert _snapshot(book) == before and _works_entries(works) == entries
    assert not any((works / "空文件夹.navelstar").iterdir())
    assert client.post("/packages", json={"name": "巡夜录"}).status_code == 422  # 新建作品同样拦


def test_names_and_paths_from_the_request_cannot_leave_the_backup_or_works_folder(client: TestClient, works: Path, folder: Path,
                                                                                  dial: Clock, tmp_path: Path) -> None:
    """子文件夹名、文件名只认名字：带斜杠、`..`、认不得的文件名一律「找不到这份备份」；名字带斜杠照新建作品回 400。备份文件夹里别的 zip 不算一份。"""
    _two_copies(client, dial)
    outside = tmp_path / "outside"
    outside.mkdir()
    shutil.copy(folder / "巡夜录" / "巡夜录-20261208.zip", outside / "outside-20261208.zip")
    (folder / "巡夜录" / "随便.zip").write_bytes((folder / "巡夜录" / "巡夜录-20261208.zip").read_bytes())
    entries = _works_entries(works)
    for where, file in (("..", "outside/outside-20261208.zip"), ("../outside", "outside-20261208.zip"), ("巡夜录", "随便.zip"),
                        ("巡夜录", "../巡夜录/巡夜录-20261208.zip"), (".", "巡夜录-20261208.zip"), ("不在", "不在-20261208.zip")):
        _refused(_restore(client, file, "出去", folder=where), 404, "backup_not_found")
        _refused(client.get("/packages/backups/copy", params={"folder": where, "file": file}), 404, "backup_not_found")
    assert client.post("/packages/restore", json={"folder": "巡夜录", "file": "巡夜录-20261208.zip", "name": "a/b"}).status_code == 400
    assert _works_entries(works) == entries


# —— 半路断了不留半本：各说各的原因，书架上什么都不多出来 ——


def _assert_nothing_new(client: TestClient, works: Path, entries: list[str], shelf: list[str]) -> None:
    assert _works_entries(works) == entries
    assert _ok(client.get("/packages"))["packages"] == shelf


def test_a_damaged_backup_is_refused_with_its_own_reason(client: TestClient, works: Path, folder: Path, dial: Clock) -> None:
    """坏 zip：不是 zip、压缩流中间坏了（CRC / zlib）、里面的库坏了——都说「备份文件已损坏」，点中那一份时同一句，作品文件夹里什么都不多。
    变异点：`_extract_zip_safely` 只认 `BadZipFile`（压缩流坏了回 500）。"""
    _two_copies(client, dial)
    good = (folder / "巡夜录" / "巡夜录-20261208.zip").read_bytes()
    (folder / "巡夜录" / "巡夜录-20261201.zip").write_bytes(b"not a zip at all")
    flipped = bytearray(good)
    with zipfile.ZipFile(io.BytesIO(good)) as archive:
        info = archive.getinfo("work.sqlite3")
    start = info.header_offset + 30 + len(info.filename.encode()) + len(info.extra)
    for offset in range(start + 200, start + 260):
        flipped[offset] ^= 0x5A
    (folder / "巡夜录" / "巡夜录-20261202.zip").write_bytes(bytes(flipped))
    rotten = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(good)) as source, zipfile.ZipFile(rotten, "w") as target:
        for name in source.namelist():
            data = source.read(name)
            target.writestr(name, b"SQLite format 3\x00" + b"\xff" * 4000 if name == "work.sqlite3" else data)
    (folder / "巡夜录" / "巡夜录-20261203.zip").write_bytes(rotten.getvalue())
    before, entries, shelf = _snapshot(folder), _works_entries(works), _ok(client.get("/packages"))["packages"]
    for file in ("巡夜录-20261201.zip", "巡夜录-20261202.zip", "巡夜录-20261203.zip"):
        assert _refused(_restore(client, file, f"坏的{file[-8:-4]}"), 422, "backup_damaged") == "备份文件已损坏，无法恢复。"
        assert _refused(client.get("/packages/backups/copy", params={"folder": "巡夜录", "file": file}), 422, "backup_damaged")
        _assert_nothing_new(client, works, entries, shelf)
    assert _snapshot(folder) == before
    assert [one["file"] for one in _the_book(_backups(client))["copies"]][-3:] == [
        "巡夜录-20261203.zip", "巡夜录-20261202.zip", "巡夜录-20261201.zip"]


def _rewrite_work(zip_bytes: bytes, change: str, tmp_path: Path) -> bytes:
    scratch = tmp_path / "rewrite"
    scratch.mkdir(exist_ok=True)
    db = scratch / "work.sqlite3"
    with zipfile.ZipFile(io.BytesIO(zip_bytes)) as source:
        db.write_bytes(source.read("work.sqlite3"))
        names = {name: source.read(name) for name in source.namelist() if name != "work.sqlite3"}
    with closing(sqlite3.connect(db)) as conn:
        conn.execute(change)
        conn.commit()
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w") as target:
        target.writestr("work.sqlite3", db.read_bytes())
        for name, data in names.items():
            target.writestr(name, data)
    return out.getvalue()


def test_a_book_from_a_newer_version_or_without_a_work_record_is_refused(client: TestClient, works: Path, folder: Path, dial: Clock,
                                                                         tmp_path: Path) -> None:
    """比这个程序新的书、没有作品记录的书：各说各的原因（点中那一份时同一句），作品文件夹里什么都不多。"""
    _two_copies(client, dial)
    good = (folder / "巡夜录" / "巡夜录-20261208.zip").read_bytes()
    (folder / "巡夜录" / "巡夜录-20261204.zip").write_bytes(
        _rewrite_work(good, f"UPDATE work SET schema_version={CURRENT_SCHEMA_VERSION + 1}", tmp_path))
    (folder / "巡夜录" / "巡夜录-20261205.zip").write_bytes(_rewrite_work(good, "DELETE FROM work", tmp_path))
    entries, shelf = _works_entries(works), _ok(client.get("/packages"))["packages"]
    assert _refused(_restore(client, "巡夜录-20261204.zip", "新版本的"), 422, "backup_too_new") == (
        "这份备份来自更新的版本，当前版本无法打开。请用新版本恢复。")
    _refused(client.get("/packages/backups/copy", params={"folder": "巡夜录", "file": "巡夜录-20261204.zip"}), 422, "backup_too_new")
    assert _refused(_restore(client, "巡夜录-20261205.zip", "不完整的"), 422, "backup_incomplete") == "这份备份里的书不完整，无法恢复。"
    _refused(client.get("/packages/backups/copy", params={"folder": "巡夜录", "file": "巡夜录-20261205.zip"}), 422, "backup_incomplete")
    _assert_nothing_new(client, works, entries, shelf)


def test_a_full_disk_while_unpacking_leaves_nothing_behind(client: TestClient, works: Path, folder: Path, dial: Clock,
                                                           monkeypatch: pytest.MonkeyPatch) -> None:
    """磁盘写满（解包写到一半、拷那一份写到一半各一次）：说「磁盘空间不足」，作品文件夹里连临时目录都不留。变异点：失败时不删临时目录。"""
    _two_copies(client, dial)
    entries, shelf, before = _works_entries(works), _ok(client.get("/packages"))["packages"], _snapshot(folder)
    real = package_transfer.copyfileobj
    calls = {"n": 0}

    def full(source: Any, target: Any, *args: Any) -> None:
        calls["n"] += 1
        if calls["n"] >= 2:  # 第一次是「这个程序打不打得开」那一遍（临时文件夹里），之后是解进作品文件夹
            raise OSError(errno.ENOSPC, "No space left on device")
        real(source, target, *args)

    monkeypatch.setattr(package_transfer, "copyfileobj", full)
    assert _refused(_restore(client, "巡夜录-20261208.zip", "写不下"), 507, "disk_full") == "作品文件夹所在的磁盘空间不足，无法恢复。"
    _assert_nothing_new(client, works, entries, shelf)
    monkeypatch.setattr(package_transfer, "copyfileobj", real)

    real_open = Path.open

    def full_on_write(path: Path, mode: str = "r", *args: Any, **kwargs: Any) -> Any:
        handle = real_open(path, mode, *args, **kwargs)
        if path.name == "backup.zip" and "w" in mode:
            class Full:
                def __enter__(self) -> Self:
                    return self

                def __exit__(self, *exc: object) -> None:
                    handle.close()

                def write(self, data: bytes) -> int:
                    raise OSError(errno.ENOSPC, "No space left on device")

                def __getattr__(self, name: str) -> Any:
                    return getattr(handle, name)
            return Full()
        return handle

    monkeypatch.setattr(Path, "open", full_on_write)
    assert _refused(_restore(client, "巡夜录-20261208.zip", "写不下"), 507, "disk_full")
    monkeypatch.setattr(Path, "open", real_open)
    _assert_nothing_new(client, works, entries, shelf)
    assert _snapshot(folder) == before


def test_the_backup_drive_going_away_is_reported_and_leaves_nothing(client: TestClient, works: Path, folder: Path, dial: Clock,
                                                                    monkeypatch: pytest.MonkeyPatch) -> None:
    """备份盘拔掉：读到一半读不了（I/O 错）说「无法读取备份文件」；列完以后整个备份文件夹没了说「备份文件夹找不到」（同「立即备份」那一句）。
    书架上什么都不多出来。"""
    _two_copies(client, dial)
    entries, shelf = _works_entries(works), _ok(client.get("/packages"))["packages"]
    monkeypatch.setattr(backup_restore, "_CHUNK", 1024)
    real_open = Path.open

    def unplugged(path: Path, mode: str = "r", *args: Any, **kwargs: Any) -> Any:
        handle = real_open(path, mode, *args, **kwargs)
        if path.name == "巡夜录-20261208.zip" and "r" in mode:
            class Unplugged:
                """读两块以后盘没了（I/O 错）。"""

                reads = 0

                def __enter__(self) -> Self:
                    return self

                def __exit__(self, *exc: object) -> None:
                    handle.close()

                def read(self, size: int = -1) -> bytes:
                    self.reads += 1
                    if self.reads > 2:
                        raise OSError(errno.EIO, "Input/output error")
                    return bytes(handle.read(size))

                def __getattr__(self, name: str) -> Any:
                    return getattr(handle, name)
            return Unplugged()
        return handle

    monkeypatch.setattr(Path, "open", unplugged)
    assert _refused(_restore(client, "巡夜录-20261208.zip", "拔掉了"), 409, "backup_unavailable") == (
        "无法读取备份文件。请确认备份所在的磁盘已连接。")
    monkeypatch.setattr(Path, "open", real_open)
    _assert_nothing_new(client, works, entries, shelf)

    moved = folder.with_name("backup-unplugged")
    folder.rename(moved)
    detail = _refused(_restore(client, "巡夜录-20261208.zip", "拔掉了"), 409, "backup_root_missing")
    assert "找不到" in detail
    listing = _backups(client)
    assert listing["state"] == "missing" and listing["books"] == [] and "找不到" in listing["detail"]
    _assert_nothing_new(client, works, entries, shelf)


def test_the_final_rename_failing_on_windows_leaves_nothing(client: TestClient, works: Path, folder: Path, dial: Clock,
                                                            monkeypatch: pytest.MonkeyPatch) -> None:
    """换名那一步失败（Windows 上杀毒、索引占着：`PermissionError`，同 `test_settings_atomic` 的模拟办法）：重试几次还不成就说「被其他程序占用」，
    临时目录删掉，书架上什么都不多出来。只占一下的（前两次失败）照样恢复成功。变异点：不重试；失败时不删临时目录。"""
    _two_copies(client, dial)
    entries, shelf = _works_entries(works), _ok(client.get("/packages"))["packages"]
    monkeypatch.setattr(settings, "_REPLACE_RETRY_SECONDS", 0.0)
    real_replace = os.replace
    denied = {"left": -1}

    def held(source: Any, target: Any) -> None:
        staged = Path(target).name.endswith(".navelstar") and Path(source).parent.name.startswith(backup_restore.STAGING_PREFIX)
        if staged and denied["left"] != 0:
            denied["left"] -= 1
            raise PermissionError(13, "Access is denied", str(target))
        real_replace(source, target)

    monkeypatch.setattr(settings.os, "replace", held)
    detail = _refused(_restore(client, "巡夜录-20261208.zip", "占着"), 500, "restore_failed")
    assert detail == "无法完成恢复：作品文件夹被其他程序占用或没有写入权限。请稍后再试。"
    _assert_nothing_new(client, works, entries, shelf)
    denied["left"] = 2
    assert _ok(_restore(client, "巡夜录-20261208.zip", "占了一下"))["name"] == "占了一下.navelstar"
    assert _ok(client.get("/packages"))["packages"] == sorted([*shelf, "占了一下.navelstar"])


def test_leftovers_of_an_interrupted_restore_are_cleared_next_time(client: TestClient, works: Path, folder: Path, dial: Clock) -> None:
    """上一次恢复半路被杀留下的临时目录：书架上看不见；下一次恢复时清掉放了一小时以上的，刚建的（可能是别的进程正在用）不碰，别的东西一概不碰。"""
    _two_copies(client, dial)
    stale = works / f"{backup_restore.STAGING_PREFIX}dead"
    fresh = works / f"{backup_restore.STAGING_PREFIX}busy"
    other = works / ".别的隐藏文件夹"
    for one in (stale, fresh, other):
        (one / "book.navelstar").mkdir(parents=True)
        (one / "book.navelstar" / "x").write_text("半本")
    old = time.time() - 2 * backup_restore.STALE_STAGING_SECONDS
    os.utime(stale, (old, old))
    os.utime(other, (old, old))
    assert "dead" not in json.dumps(_ok(client.get("/packages")))
    _ok(_restore(client, "巡夜录-20261208.zip", "清一清"))
    assert not stale.exists() and fresh.exists() and other.exists()


# —— 恢复完的书里不带模型设置和密钥 ——


def test_the_restored_book_carries_no_model_settings_or_keys(client: TestClient, book: Path, works: Path, folder: Path, dial: Clock) -> None:
    """备份里本来就没有模型设置和密钥（核一下）；有人往那份 zip 里塞了一份 `model-settings.json`，恢复出来的书里也不装、这台电脑上的模型设置不变。"""
    settings.write_provider("http://relay.invalid/v1", FAKE_KEY, ["m-one"], "p1", name="甲")
    (book / "settings.json").write_text(json.dumps({"note": FAKE_KEY}), encoding="utf-8")
    _two_copies(client, dial)
    zip_path = folder / "巡夜录" / "巡夜录-20261208.zip"
    with zipfile.ZipFile(zip_path) as archive:
        assert all(FAKE_KEY.encode() not in archive.read(name) for name in archive.namelist())
        assert package_transfer.MODEL_SETTINGS_FILE not in archive.namelist()
    planted = folder / "巡夜录" / "巡夜录-20261207.zip"
    shutil.copy(zip_path, planted)
    with zipfile.ZipFile(planted, "a") as archive:
        archive.writestr(package_transfer.MODEL_SETTINGS_FILE, json.dumps({"profiles": [{"id": "x", "apiKey": "sk-planted-1234"}]}))
    model_before = settings.model_settings_for_export()
    for file, name in (("巡夜录-20261208.zip", "无密钥"), ("巡夜录-20261207.zip", "塞了一份")):
        restored = works / _ok(_restore(client, file, name))["name"]
        everything = b"".join(path.read_bytes() for path in restored.rglob("*") if path.is_file())
        assert FAKE_KEY.encode() not in everything and b"sk-planted-1234" not in everything
        assert not (restored / package_transfer.MODEL_SETTINGS_FILE).exists() and not (restored / "settings.json").exists()
    assert settings.model_settings_for_export() == model_before


# —— 框里那几样 ——


def test_listing_without_a_backup_folder_says_why(client: TestClient, tmp_path: Path) -> None:
    """没设备份文件夹：`off` + 那一句（同「立即备份」）；恢复同样拒。"""
    listing = _backups(client)
    assert listing == {"state": "off", "detail": "还没有设置备份文件夹。", "books": []}
    _refused(_restore(client, "巡夜录-20261208.zip", "无"), 409, "backup_root_unset")


def test_listing_reads_the_backup_folder_without_changing_it(client: TestClient, book: Path, works: Path, folder: Path, dial: Clock) -> None:
    """列书、点中一份只读：备份文件夹逐文件不变（修改时间也不变）；不认得的子文件夹、文件、隐藏文件夹不算一本；书名读最新那一份里的。"""
    _two_copies(client, dial)
    (folder / "杂物").mkdir()
    (folder / "杂物" / "笔记.txt").write_text("不是备份")
    (folder / ".隐藏").mkdir()
    (folder / "说明.txt").write_text("不是备份")
    before = _snapshot(folder)
    listing = _backups(client)
    assert [one["folder"] for one in listing["books"]] == ["巡夜录"]
    _ok(client.get("/packages/backups/copy", params={"folder": "巡夜录", "file": "巡夜录-20261209.zip"}))
    assert _snapshot(folder) == before
    assert sorted(entry.name for entry in folder.iterdir()) == [".隐藏", "巡夜录", "杂物", "说明.txt"]
