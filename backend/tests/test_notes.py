"""笔记：书里又一类条目，照参考资料（`test_materials.py`）那一套（作者 2026-09-29：「类似草稿本，参考 Apple Notes」；「笔记感觉和
现在的其它类型的存储一个设计就行，没必要单独存放」）。

同在 `work.sqlite3`、同随 `GET /work` 出来、同一套写入 / 删除 / 存档点 / 导出导入。和参考资料不同的只有「像 Apple Notes」那两处：
没有标题和位置、按最后修改时间倒序。
"""
from __future__ import annotations

import sqlite3
from collections.abc import Iterator
from contextlib import closing, contextmanager
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend import notes, storage
from backend.app import create_app
from backend.history import create_version, list_versions, restore_version
from backend.package_transfer import export_package, import_package
from backend.storage import (
    CURRENT_SCHEMA_VERSION,
    create_package,
    load_work,
    sample_seed,
    save_chapter_summary,
)

NOTE_A = "01ARZ3NDEKTSV4RRFFQ69G5FA1"
NOTE_B = "01ARZ3NDEKTSV4RRFFQ69G5FB2"
NOTE_C = "01ARZ3NDEKTSV4RRFFQ69G5FC3"


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """后端记的时间换成一只一下一下往前走的钟：先后次序由测试说了算，不赌两笔写入落在不同的微秒上。"""
    ticks = [f"2026-09-29T08:00:{second:02d}.000000Z" for second in range(60)]
    used: list[str] = []

    def now() -> str:
        used.append(ticks[len(used)])
        return used[-1]

    monkeypatch.setattr(notes, "_now", now)
    return used


def _notes(package: Path) -> list[dict[str, Any]]:
    return list(load_work(package)["notes"])


# --------------------------------------------------------------------------- 迁移 v8 → v9


def _dump(package: Path) -> dict[str, Any]:
    """整个库：每张表的全部行（排好序），外加 `sqlite_master` 里每个对象的定义。"""
    with closing(sqlite3.connect(package / "work.sqlite3")) as conn:
        objects = {
            (row[0], row[1]): row[2]
            for row in conn.execute("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'")
        }
        tables = sorted(name for kind, name in objects if kind == "table")
        rows = {table: sorted(conn.execute(f"SELECT * FROM {table}").fetchall(), key=repr) for table in tables}
        columns = {table: [row[1] for row in conn.execute(f"PRAGMA table_info({table})")] for table in tables}
        integrity = conn.execute("PRAGMA integrity_check").fetchone()[0]
    return {"objects": objects, "rows": rows, "columns": columns, "integrity": integrity}


@pytest.fixture
def v8_book(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """一本上一版程序写出来的书，各张表都有东西：样例正文、计划、时间、设定卡和快照、资料、写作守则、章摘要。

    **只用迁移 1–8 建**（建的那一会儿把版本号和迁移表换成 v8 的样子），不是把 v9 的书「降」回去：降回去只撤得掉 note 表，撤不掉
    迁移 9 顺手做的别的事——「迁移顺手给别的表加了一列」那一刀，就是这样在降出来的书上打不出来的。
    """
    package = tmp_path / "v8.navelstar"
    with monkeypatch.context() as patched:  # 只撤自己这一处（~~`monkeypatch.undo()`~~，CONTROL 11-26）
        patched.setattr(storage, "CURRENT_SCHEMA_VERSION", 8)
        patched.setattr(storage, "MIGRATIONS", {version: step for version, step in storage.MIGRATIONS.items() if version <= 8})
        create_package(package, sample_seed())
        with closing(sqlite3.connect(package / "work.sqlite3")) as conn, conn:
            conn.execute(
                "INSERT INTO writing_rule VALUES ('r1', '不写心理独白', 1, '2026-09-01T00:00:00Z', '2026-09-01T00:00:00Z', NULL)"
            )
            conn.execute("UPDATE work SET revision = 41 WHERE id = 1")
        save_chapter_summary(package, "c1", 1, "入司那一夜。")
    with closing(sqlite3.connect(package / "work.sqlite3")) as conn:
        assert conn.execute("SELECT schema_version FROM work").fetchone()[0] == 8
        assert conn.execute("SELECT name FROM sqlite_master WHERE name = 'note'").fetchone() is None
    return package


def test_a_v8_book_opens_as_v9_with_every_existing_row_untouched(v8_book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    before = _dump(v8_book)
    assert before["integrity"] == "ok"
    assert all(before["rows"][table] for table in ("chapter", "material", "concept", "card_snapshot", "writing_rule", "chapter_summary"))
    assert ("table", "note") not in before["objects"]

    # 这一条管的是**迁移 9 那一步**：只迁到 9 再比（9 → 10 那一步在 `test_note_folders.py`，同一个比法）。
    with monkeypatch.context() as patch:
        patch.setattr(storage, "CURRENT_SCHEMA_VERSION", 9)
        patch.setattr(storage, "MIGRATIONS", {version: step for version, step in storage.MIGRATIONS.items() if version <= 9})
        with storage.open_package(v8_book):
            pass

    after = _dump(v8_book)
    assert after["integrity"] == "ok"
    # 多出来的只有一张空的 note 表。
    assert set(after["objects"]) - set(before["objects"]) == {("table", "note")}
    assert after["rows"]["note"] == []
    # 原有的每个对象，定义一个字不变。
    for key, sql in before["objects"].items():
        assert after["objects"][key] == sql, key
    # 原有的每张表逐行不变；只有 work 的版本号 8 → 9、迁移记录多一行 9。
    version = before["columns"]["work"].index("schema_version")

    def without_version(row: tuple[Any, ...]) -> tuple[Any, ...]:
        return row[:version] + row[version + 1 :]

    for table, rows in before["rows"].items():
        assert after["columns"][table] == before["columns"][table], table
        if table == "work":
            assert [without_version(row) for row in after["rows"]["work"]] == [without_version(row) for row in rows]
            assert after["rows"]["work"][0][version] == 9
        elif table == "schema_migration":
            assert set(rows) <= set(after["rows"][table])
            assert [row[0] for row in set(after["rows"][table]) - set(rows)] == [9]
        else:
            assert after["rows"][table] == rows, table


def test_a_v9_book_is_not_migrated_again(v8_book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    load_work(v8_book)
    once = _dump(v8_book)
    # 迁移 9 本身是幂等的（`IF NOT EXISTS`、`OR IGNORE`），重跑一遍库也不变——只比库答不出「重跑了没有」，所以另数它被调了几次。
    calls: list[int] = []
    original = storage.MIGRATIONS[9]
    def counted(conn: sqlite3.Connection) -> None:
        calls.append(9)
        original(conn)

    monkeypatch.setitem(storage.MIGRATIONS, 9, counted)
    load_work(v8_book)
    assert calls == []
    assert _dump(v8_book) == once
    assert len([row for row in once["rows"]["schema_migration"] if row[0] == 9]) == 1


def test_a_new_book_has_the_note_table_from_the_start(tmp_path: Path) -> None:
    package = tmp_path / "new.navelstar"
    create_package(package, {"title": "新书"})
    assert ("table", "note") in _dump(package)["objects"]
    assert load_work(package)["notes"] == []


# --------------------------------------------------------------------------- 写入（照 test_materials.py）


def test_note_crud_is_persisted(seeded: Path, clock: list[str]) -> None:
    client = TestClient(create_app(seeded))
    assert client.post("/notes", json={"id": NOTE_A, "body": "第一行\n第二行"}).json() == {"revision": 1}
    # 不说放在哪就在最外层（`folderId` 是 2026-09-29 笔记文件夹那一单加的一格）。
    assert _notes(seeded) == [{"id": NOTE_A, "body": "第一行\n第二行", "createdAt": clock[0], "updatedAt": clock[0], "folderId": None}]
    assert client.patch(f"/notes/{NOTE_A}", json={"body": "改过的"}).json() == {"revision": 2}
    assert _notes(seeded) == [{"id": NOTE_A, "body": "改过的", "createdAt": clock[0], "updatedAt": clock[1], "folderId": None}]
    assert client.delete(f"/notes/{NOTE_A}").json() == {"revision": 3, "deleted": [NOTE_A]}
    assert _notes(seeded) == []
    # 直接删行（同参考资料），不留墓碑、不在别处留一份。
    with closing(sqlite3.connect(seeded / "work.sqlite3")) as conn:
        assert conn.execute("SELECT count(*) FROM note").fetchone()[0] == 0


def test_a_note_can_be_created_with_its_old_times(seeded: Path, clock: list[str]) -> None:
    """撤回 AI 提议的「删笔记」（G 单，10-15）：前端带上原来的 `createdAt` / `updatedAt`，照给的写——它回到列表里原来的位置。
    只给一格的，另一格是现在；都不给照旧是现在（上面那一条）。"""
    client = TestClient(create_app(seeded))
    client.post("/notes", json={"id": NOTE_A, "body": "新的"})
    old = {"createdAt": "2026-09-01T08:00:00.000000Z", "updatedAt": "2026-09-02T08:00:00.000000Z"}
    assert client.post("/notes", json={"id": NOTE_B, "body": "旧的", **old}).status_code == 200
    assert _notes(seeded)[1] == {"id": NOTE_B, "body": "旧的", **old, "folderId": None}
    assert [note["id"] for note in _notes(seeded)] == [NOTE_A, NOTE_B]
    assert client.post("/notes", json={"id": NOTE_C, "createdAt": old["createdAt"]}).status_code == 200
    created = next(note for note in _notes(seeded) if note["id"] == NOTE_C)
    assert (created["createdAt"], created["updatedAt"]) == (old["createdAt"], clock[-1])


def test_a_note_edit_can_put_its_old_time_back(seeded: Path, clock: list[str]) -> None:
    """撤回 AI 提议的「改正文」（G 单，10-15）：前端照原文写回去、带上原来的 `updatedAt`，照给的写——它回到列表里原来那一格，不是
    跳到最前面。正文没变也照写这一格（撤回就是要回到那一刻）；不是 ISO 时间 422、一个字都不写；不给照旧是现在（上面那几条）。"""
    client = TestClient(create_app(seeded))
    client.post("/notes", json={"id": NOTE_A, "body": "甲"})
    client.post("/notes", json={"id": NOTE_B, "body": "乙"})
    old = _notes(seeded)[1]["updatedAt"]
    assert client.patch(f"/notes/{NOTE_A}", json={"body": "甲改"}).status_code == 200
    assert [note["id"] for note in _notes(seeded)] == [NOTE_A, NOTE_B]
    assert client.patch(f"/notes/{NOTE_A}", json={"body": "甲", "updatedAt": old}).status_code == 200
    assert [note["id"] for note in _notes(seeded)] == [NOTE_B, NOTE_A]
    assert next(note for note in _notes(seeded) if note["id"] == NOTE_A)["updatedAt"] == old
    revision = client.get("/work").json()["revision"]
    response = client.patch(f"/notes/{NOTE_A}", json={"body": "不写", "updatedAt": "昨天"})
    assert response.status_code == 422
    assert response.json()["error"] == "constraint_violated"
    assert client.get("/work").json()["revision"] == revision
    assert next(note for note in _notes(seeded) if note["id"] == NOTE_A)["body"] == "甲"


def test_a_note_can_start_empty(seeded: Path, clock: list[str]) -> None:
    client = TestClient(create_app(seeded))
    assert client.post("/notes", json={"id": NOTE_A}).status_code == 200
    assert _notes(seeded)[0]["body"] == ""


def test_work_lists_notes_last_edited_first(seeded: Path, clock: list[str]) -> None:
    client = TestClient(create_app(seeded))
    for note_id in (NOTE_A, NOTE_B, NOTE_C):
        client.post("/notes", json={"id": note_id, "body": note_id[-2:]})
    assert [note["id"] for note in _notes(seeded)] == [NOTE_C, NOTE_B, NOTE_A]
    client.patch(f"/notes/{NOTE_A}", json={"body": "改了 A"})
    assert [note["id"] for note in _notes(seeded)] == [NOTE_A, NOTE_C, NOTE_B]
    assert [note["id"] for note in client.get("/work").json()["notes"]] == [NOTE_A, NOTE_C, NOTE_B]


def test_saving_the_same_body_again_does_not_move_the_note(seeded: Path, clock: list[str]) -> None:
    client = TestClient(create_app(seeded))
    client.post("/notes", json={"id": NOTE_A, "body": "甲"})
    client.post("/notes", json={"id": NOTE_B, "body": "乙"})
    before = _notes(seeded)
    assert client.patch(f"/notes/{NOTE_A}", json={"body": "甲"}).json() == {"revision": 3}
    assert _notes(seeded) == before


def test_note_patch_null_or_empty_is_rejected_without_writing(seeded: Path, clock: list[str]) -> None:
    client = TestClient(create_app(seeded))
    client.post("/notes", json={"id": NOTE_A, "body": "原文"})
    for body in ({"body": None}, {}):
        response = client.patch(f"/notes/{NOTE_A}", json=body)
        assert response.status_code == 422
        assert response.json()["error"] == "constraint_violated"
    assert client.get("/work").json()["revision"] == 1
    assert _notes(seeded)[0]["body"] == "原文"


def test_note_id_and_unknown_entity_validation(seeded: Path, clock: list[str]) -> None:
    client = TestClient(create_app(seeded))
    for invalid_id in ("short", "01arz3ndektsv4rrffq69g5fav"):
        response = client.post("/notes", json={"id": invalid_id, "body": ""})
        assert response.status_code == 422
        assert response.json()["detail"] == "id must be a valid ULID"
    assert client.post("/notes", json={"id": NOTE_A}).status_code == 200
    assert client.post("/notes", json={"id": NOTE_A}).json()["error"] == "duplicate_id"
    # 全书唯一：拿参考资料已经占着的 id 来建笔记也不行（同参考资料那一份名单）。
    assert client.post("/materials", json={"id": NOTE_B, "position": 0, "title": "资料"}).status_code == 200
    assert client.post("/notes", json={"id": NOTE_B}).status_code == 409
    # 不认识的字段一律 422（`StrictRequest`）。~~时间是后端记的，不能从请求里写（`updatedAt` 422）~~：G 单（10-15）起撤回 AI 提议的
    # 「删笔记」要照原来的时间放回去，`createdAt` / `updatedAt` 是两格可选的（`test_a_note_can_be_created_with_its_old_times`）。
    assert client.post("/notes", json={"id": NOTE_C, "title": "笔记没有标题这一格"}).status_code == 422
    assert client.patch("/notes/missing", json={"body": "不存在"}).status_code == 404
    assert client.delete("/notes/missing").status_code == 404


@pytest.mark.parametrize("operation", ["create", "update", "delete"])
def test_note_writes_begin_immediate_before_first_read(seeded: Path, monkeypatch: Any, operation: str) -> None:
    from backend.storage import open_package as original_open

    notes.create_note(str(seeded), {"id": NOTE_A, "body": "原文"})
    traces: list[str] = []

    @contextmanager
    def traced_open(path: str) -> Iterator[Any]:
        with original_open(path) as conn:
            conn.set_trace_callback(traces.append)
            yield conn

    monkeypatch.setattr(notes, "open_package", traced_open)
    if operation == "create":
        notes.create_note(str(seeded), {"id": NOTE_B, "body": ""})
    elif operation == "update":
        notes.update_note(str(seeded), NOTE_A, {"body": "改过"})
    else:
        notes.delete_note(str(seeded), NOTE_A)
    assert traces[0].upper().startswith("BEGIN IMMEDIATE")
    assert traces[1].upper().startswith("SELECT")


def test_writing_a_note_takes_the_days_first_point_like_any_other_write(seeded: Path, clock: list[str]) -> None:
    """不加豁免：笔记的写入和别的条目一样，先建当天第一次改动前那个存档点（`history_write_guard`）。"""
    assert [row for row in list_versions(seeded) if row["source"] == "session"] == []
    TestClient(create_app(seeded)).post("/notes", json={"id": NOTE_A, "body": "第一笔"})
    assert [row["source"] for row in list_versions(seeded)] == ["session"]


# --------------------------------------------------------------------------- 导出导入、还原存档点


def test_export_then_import_brings_the_notes_along(tmp_path: Path, clock: list[str]) -> None:
    source = tmp_path / "source.navelstar"
    create_package(source, sample_seed())
    notes.create_note(str(source), {"id": NOTE_A, "body": "带走的笔记"})
    notes.create_note(str(source), {"id": NOTE_B, "body": "第二张"})
    target = tmp_path / "target.navelstar"
    create_package(target, {**sample_seed(), "title": "旧书"})
    artifact = export_package(source)
    try:
        import_package(target, artifact.read_bytes())
    finally:
        artifact.unlink()
    assert _notes(target) == _notes(source)
    assert [note["body"] for note in _notes(target)] == ["第二张", "带走的笔记"]


def test_restoring_a_point_from_before_the_note_takes_it_away_and_back(seeded: Path, clock: list[str]) -> None:
    point = create_version(seeded, label="建笔记之前")
    notes.create_note(str(seeded), {"id": NOTE_A, "body": "后来写的"})
    kept = _notes(seeded)
    result = restore_version(seeded, point["id"])
    assert _notes(seeded) == []
    # 还原前那一刻也存了一份（同别的条目）：还原回去，笔记原样回来。
    restore_version(seeded, result["beforeRestoreId"])
    assert _notes(seeded) == kept


def test_restoring_a_point_taken_before_the_upgrade_opens_and_migrates_again(v8_book: Path, clock: list[str]) -> None:
    """作者手上现有的存档点全是 v8 的。升级之后还原其中一个：库换回 v8，下次打开再迁一次，内容是那一刻的、笔记没有。"""
    point = create_version(v8_book, label="升级之前")
    chapters = load_work(v8_book)["chapters"]  # 这一下把书升到 v9
    notes.create_note(str(v8_book), {"id": NOTE_A, "body": "升级之后写的"})
    restore_version(v8_book, point["id"])
    with closing(sqlite3.connect(v8_book / "work.sqlite3")) as conn:
        assert conn.execute("SELECT schema_version FROM work").fetchone()[0] == 8
    restored = load_work(v8_book)
    assert restored["notes"] == []
    assert restored["chapters"] == chapters
    with closing(sqlite3.connect(v8_book / "work.sqlite3")) as conn:
        assert conn.execute("SELECT schema_version FROM work").fetchone()[0] == CURRENT_SCHEMA_VERSION
