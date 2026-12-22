"""同一片的三处小的（BACKUP2 第 6 条）：

- 时钟快过一次，每小时自动保存不停（`autosave._latest_at` 晚于现在的不算）；
- 表结构升级中断不留错值、两个进程同时打开旧书不报 `duplicate column`（`storage._migrate`：拿写锁、锁里重读版本号、一个事务）；
- `derived/` 里能重建的索引坏了，数据迁移照常导出、导回来以后索引自己重建（`data_migration._rebuildable`）。

自动备份那一侧的时钟快过见 `test_auto_backup.py`。
"""
from __future__ import annotations

import io
import os
import sqlite3
import threading
import time
import zipfile
from contextlib import closing
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend import autosave, fulltext_index, storage
from backend.app import create_app
from backend.history import create_version, list_versions
from backend.storage import CURRENT_SCHEMA_VERSION, MIGRATIONS, load_work, seed_package


@pytest.fixture
def works() -> Path:
    path = Path(os.environ["NAVELSTAR_WORKS_HOME"])
    path.mkdir(parents=True, exist_ok=True)
    return path


# —— 时钟快过一次：每小时自动保存 ——


def test_hourly_autosave_carries_on_after_a_version_from_a_clock_that_ran_ahead(works: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """判据：时钟快过一次（2030 年存过一份），之后照常写：离不晚于现在的上一份过了一小时就存 `hourly`；2030 那一份不删。
    变异点：~~拿最新一份的时间算间隔~~（一直停到 2030 年）。"""
    book = works / "巡夜录.navelstar"
    seed_package(book)
    client = TestClient(create_app(book))
    monkeypatch.setattr(autosave, "AFTER_WRITE_SECONDS", 0.0)
    create_version(book, source="session", label="当天第一次改动前", created_at=datetime.now(UTC).replace(year=2030))
    monkeypatch.setattr(autosave, "clock", lambda: time.time() + 86_400 * 3)
    assert client.put("/chapters/c4/text", json={"text": "三天后写的。"}).status_code == 200
    assert autosave.wait_idle()
    sources = [one["source"] for one in list_versions(book)]
    assert "hourly" in sources
    assert any(one["createdAt"].startswith("2030") for one in list_versions(book))


# —— 表结构升级 ——


def _old_book(path: Path, upto: int) -> None:
    """照 `upto` 那一版的表结构造一本旧书（同 CONTROL 的探针 `probe-be-data/test_probe_misc.py`）。"""
    path.mkdir(parents=True)
    (path / "derived").mkdir()
    conn = sqlite3.connect(path / "work.sqlite3")
    conn.row_factory = sqlite3.Row
    for version in range(1, upto + 1):
        MIGRATIONS[version](conn)
    conn.commit()
    storage._insert_seed(conn, storage.sample_seed())
    conn.execute("UPDATE work SET schema_version=?", (upto,))
    conn.commit()
    conn.close()
    # 作者的书一直是 WAL（`_open_connection`、导入都切过）。回滚日志的旧书同时打开时撞在切 WAL 那一下（`database is locked`），那是另一件事，不在这里。
    storage.make_wal(path / "work.sqlite3")


def _dump(path: Path) -> dict[str, Any]:
    with closing(sqlite3.connect(path)) as conn:
        tables = [row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")]
        columns = {table: [row[1] for row in conn.execute(f'PRAGMA table_info("{table}")')] for table in tables}
        # 分类清单那一行的 id 是升级时现发的（`new_ulid`），两本各不相同：不比它。
        picked = {table: [name for name in columns[table] if not (table == "card_category" and name == "id")] for table in tables}
        rows = {
            table: sorted(map(repr, conn.execute(f'SELECT {", ".join(picked[table])} FROM "{table}"').fetchall()))
            for table in tables if table != "schema_migration"
        }
    return {"rows": rows, "columns": columns}


def test_an_upgrade_cut_off_halfway_leaves_the_book_as_it_was_and_the_retry_comes_out_right(works: Path) -> None:
    """判据：升级断在改表和填值之间（盘满）：书原样退回旧版本（没有半张改过的表），再打开一次升完，和一口气升完的那一本逐表一样。
    变异点：~~每一步各自 `with conn:`~~（`ALTER TABLE` 当场提交，留下错值）。"""
    cut = works / "断.navelstar"
    whole = works / "整.navelstar"
    _old_book(cut, 10)
    _old_book(whole, 10)
    before = _dump(cut / "work.sqlite3")

    class Cut(sqlite3.Connection):
        def execute(self, sql: str, *args: Any) -> sqlite3.Cursor:  # type: ignore[override]
            if sql.lstrip().startswith("UPDATE relation SET value"):
                raise sqlite3.OperationalError("database or disk is full")
            return super().execute(sql, *args)

    conn = sqlite3.connect(cut / "work.sqlite3", factory=Cut)
    conn.row_factory = sqlite3.Row
    with pytest.raises(sqlite3.OperationalError):
        storage._migrate(conn)
    conn.close()
    assert _dump(cut / "work.sqlite3") == before

    load_work(cut)
    load_work(whole)
    assert _dump(cut / "work.sqlite3") == _dump(whole / "work.sqlite3")
    assert storage.package_schema_version(cut) == CURRENT_SCHEMA_VERSION


def test_an_upgrade_from_the_first_version_cut_off_later_leaves_nothing_of_the_earlier_steps(works: Path) -> None:
    """判据：从第 1 版升（第 2 版那一步建设定卡那几张表），断在后面第 3 版那一步：前面那几步也一起退回——第 1 版的书原样，一张新表都没有。
    变异点：迁移二用 `executescript`（它先把事务提交掉，第 2 版那几张表留下来、版本号还是 1）。"""
    book = works / "很旧.navelstar"
    book.mkdir(parents=True)
    (book / "derived").mkdir()
    conn = sqlite3.connect(book / "work.sqlite3")
    MIGRATIONS[1](conn)
    conn.execute("INSERT INTO work(id, title, schema_version, revision) VALUES (1, '很旧', 1, 0)")
    conn.commit()
    conn.close()
    storage.make_wal(book / "work.sqlite3")
    before = _dump(book / "work.sqlite3")

    class Cut(sqlite3.Connection):
        def execute(self, sql: str, *args: Any) -> sqlite3.Cursor:  # type: ignore[override]
            if sql.lstrip().startswith("ALTER TABLE volume ADD COLUMN outline"):
                raise sqlite3.OperationalError("database or disk is full")
            return super().execute(sql, *args)

    conn = sqlite3.connect(book / "work.sqlite3", factory=Cut)
    with pytest.raises(sqlite3.OperationalError):
        storage._migrate(conn)
    conn.close()
    assert _dump(book / "work.sqlite3") == before
    load_work(book)
    assert storage.package_schema_version(book) == CURRENT_SCHEMA_VERSION


@pytest.mark.parametrize("upto", [10, 13])
def test_opening_an_old_book_from_several_places_at_once_upgrades_it_once(works: Path, upto: int) -> None:
    """判据：同一本旧书同时打开好几下（两个标签页、两个进程）：没有一下报错（~~`duplicate column`~~），升完的书和单独升的一样。"""
    errors: list[str] = []
    for index in range(12):
        book = works / f"旧书{index}.navelstar"
        _old_book(book, upto)
        barrier = threading.Barrier(6)

        def open_it(target: Path = book, gate: threading.Barrier = barrier) -> None:
            gate.wait()
            try:
                load_work(target)
            except Exception as error:  # noqa: BLE001 — 什么错都要记下来
                import traceback

                errors.append(f"{type(error).__name__}: {error}\n{traceback.format_exc()}")

        threads = [threading.Thread(target=open_it) for _ in range(6)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(60)
    assert errors == []
    single = works / "单独.navelstar"
    _old_book(single, upto)
    load_work(single)
    assert _dump(works / "旧书0.navelstar" / "work.sqlite3") == _dump(single / "work.sqlite3")


# —— 数据迁移：索引坏了照常导出 ——


def test_a_damaged_index_does_not_stop_the_data_migration_export_and_comes_back_rebuilt(works: Path) -> None:
    """判据：`derived/` 里能重建的索引坏了：数据迁移照常导出，正文、设定、对话一样不少，坏的那份不进包；导回来以后索引自己重建（全文搜索搜得到）。
    变异点：~~拍不下来就整个导出失败~~。"""
    book = works / "好书.navelstar"
    seed_package(book)
    client = TestClient(create_app(book))
    assert client.put("/chapters/c4/text", json={"text": "导出去的这一句里有灯笼。"}).status_code == 200
    damaged = book / "derived" / "fulltext.sqlite3"
    with closing(sqlite3.connect(damaged)) as conn:
        conn.execute("CREATE TABLE t(x)")
        conn.executemany("INSERT INTO t VALUES(?)", [("x" * 500,)] * 200)
        conn.commit()
    data = bytearray(damaged.read_bytes())
    data[4096:12000] = os.urandom(12000 - 4096)
    damaged.write_bytes(bytes(data))

    prepared = client.post("/data-migration/export")
    assert prepared.status_code == 200, prepared.text
    payload = client.get(f"/data-migration/export/{prepared.json()['token']}").content
    with zipfile.ZipFile(io.BytesIO(payload)) as archive:
        names = archive.namelist()
    assert "books/好书.navelstar/work.sqlite3" in names
    assert "books/好书.navelstar/derived/fulltext.sqlite3" not in names

    staged = client.post("/data-migration/import", content=payload)
    assert staged.status_code == 200, staged.text
    assert client.post(f"/data-migration/import/{staged.json()['token']}").status_code == 200
    chapters = [(one["id"], one["text"]) for one in load_work(book)["chapters"]]
    assert ("c4", "导出去的这一句里有灯笼。") in chapters
    matches, _ = fulltext_index.search(book, chapters, ["灯笼"])
    assert "c4" in [match.chapter_id for match in matches]
    assert fulltext_index.path_of(book).is_file()
