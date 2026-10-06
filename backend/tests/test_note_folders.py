"""笔记文件夹（作者 2026-09-29：「笔记支持文件夹，「+ 新建」点击后下面有下拉选项新建笔记和新建文件夹，可以多层次嵌套，可以拖动文件进行
组织」）。语义照 Apple Notes（CONTROL 定）：

- 文件夹能套文件夹，不限层数；笔记和文件夹都能挪进任意文件夹、或挪回最外层；**文件夹不能挪进它自己或它下面的文件夹**（422）；
- 同一层：文件夹按名字、笔记按最后修改时间倒序；没有手排的位置；
- 挪一张笔记不算改了它（`updated_at` 不动）；
- **删文件夹 = 连里面的一起删**；里面有东西的，删之前先存一份「删除文件夹「X」前」，从那一份还原全回来；空文件夹直接删。

存储照书里现有的写法（同在 `work.sqlite3`、同一套写入 / 存档点 / 导出导入），schema 9 → 10 只加一张 `note_folder` 表和 `note` 上
一格 `folder_id`。
"""
from __future__ import annotations

import json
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
    note_folder_sort_key,
    sample_seed,
    save_chapter_summary,
)

FOLDER_A = "01ARZ3NDEKTSV4RRFFQ69G5F01"
FOLDER_B = "01ARZ3NDEKTSV4RRFFQ69G5F02"
FOLDER_C = "01ARZ3NDEKTSV4RRFFQ69G5F03"
FOLDER_D = "01ARZ3NDEKTSV4RRFFQ69G5F04"
NOTE_1 = "01ARZ3NDEKTSV4RRFFQ69G5FN1"
NOTE_2 = "01ARZ3NDEKTSV4RRFFQ69G5FN2"
NOTE_3 = "01ARZ3NDEKTSV4RRFFQ69G5FN3"

CONTRACTS = Path(__file__).resolve().parents[2] / "contracts"


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """后端记的时间换成一只一下一下往前走的钟（同 `test_notes.py`）：先后由测试说了算。"""
    ticks = [f"2026-09-29T08:{minute:02d}:00.000000Z" for minute in range(60)]
    used: list[str] = []

    def now() -> str:
        used.append(ticks[len(used)])
        return used[-1]

    monkeypatch.setattr(notes, "_now", now)
    return used


def _work(package: Path) -> dict[str, Any]:
    return load_work(package)


def _folders(package: Path) -> list[dict[str, Any]]:
    return list(_work(package)["noteFolders"])


def _placement(package: Path) -> dict[str, str | None]:
    """每张笔记在哪个文件夹。"""
    return {note["id"]: note["folderId"] for note in _work(package)["notes"]}


def _dump(package: Path) -> dict[str, Any]:
    """整个库：每张表的全部行（排好序）、每张表的列、外键，外加 `sqlite_master` 里每个对象的定义（同 `test_notes.py`）。"""
    with closing(sqlite3.connect(package / "work.sqlite3")) as conn:
        objects = {
            (row[0], row[1]): row[2]
            for row in conn.execute("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'")
        }
        tables = sorted(name for kind, name in objects if kind == "table")
        rows = {table: sorted(conn.execute(f"SELECT * FROM {table}").fetchall(), key=repr) for table in tables}
        columns = {table: [tuple(row) for row in conn.execute(f"PRAGMA table_info({table})")] for table in tables}
        foreign_keys = {table: [tuple(row) for row in conn.execute(f"PRAGMA foreign_key_list({table})")] for table in tables}
        integrity = conn.execute("PRAGMA integrity_check").fetchone()[0]
    return {"objects": objects, "rows": rows, "columns": columns, "foreignKeys": foreign_keys, "integrity": integrity}


# --------------------------------------------------------------------------- 迁移 v9 → v10


def _build_at(package: Path, version: int, monkeypatch: pytest.MonkeyPatch) -> None:
    """一本上一版程序写出来的书：**只用迁移 1–version 真建**，不是把新书「降」回去（降回去撤不掉迁移顺手做的别的事）。"""
    with monkeypatch.context() as patch:
        patch.setattr(storage, "CURRENT_SCHEMA_VERSION", version)
        patch.setattr(storage, "MIGRATIONS", {step: run for step, run in storage.MIGRATIONS.items() if step <= version})
        create_package(package, sample_seed())
    with closing(sqlite3.connect(package / "work.sqlite3")) as conn:
        assert conn.execute("SELECT schema_version FROM work").fetchone()[0] == version


@pytest.fixture
def v9_book(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """v9 的书，各张表都有东西：样例正文、计划、时间、设定卡和快照、资料、写作守则、章摘要，**还有两张笔记**（v9 的 note 表，四格）。"""
    package = tmp_path / "v9.navelstar"
    _build_at(package, 9, monkeypatch)
    with closing(sqlite3.connect(package / "work.sqlite3")) as conn, conn:
        conn.execute(
            "INSERT INTO writing_rule VALUES ('r1', '不写心理独白', 1, '2026-09-01T00:00:00Z', '2026-09-01T00:00:00Z', NULL)"
        )
        conn.execute(
            "INSERT INTO note(id, body, created_at, updated_at) VALUES (?, ?, ?, ?)",
            (NOTE_1, "旧笔记一\n第二行", "2026-09-29T01:00:00.000000Z", "2026-09-29T02:00:00.000000Z"),
        )
        conn.execute(
            "INSERT INTO note(id, body, created_at, updated_at) VALUES (?, ?, ?, ?)",
            (NOTE_2, "旧笔记二", "2026-09-29T01:30:00.000000Z", "2026-09-29T01:30:00.000000Z"),
        )
        conn.execute("UPDATE work SET revision = 41 WHERE id = 1")
    with monkeypatch.context() as patch:
        patch.setattr(storage, "CURRENT_SCHEMA_VERSION", 9)
        patch.setattr(storage, "MIGRATIONS", {step: run for step, run in storage.MIGRATIONS.items() if step <= 9})
        save_chapter_summary(package, "c1", 1, "入司那一夜。")
    with closing(sqlite3.connect(package / "work.sqlite3")) as conn:
        assert conn.execute("SELECT name FROM sqlite_master WHERE name = 'note_folder'").fetchone() is None
        assert "folder_id" not in {row[1] for row in conn.execute("PRAGMA table_info(note)")}
    return package


def test_a_v9_book_opens_as_v10_with_every_existing_row_untouched(v9_book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    before = _dump(v9_book)
    assert before["integrity"] == "ok"
    assert all(before["rows"][table] for table in ("chapter", "material", "concept", "card_snapshot", "writing_rule", "chapter_summary", "note"))

    # 这一条管的是**迁移 10 那一步**：只迁到 10 再比（10 → 11 那一步在 `test_card_categories.py`，同一个比法）。
    with monkeypatch.context() as patch:
        patch.setattr(storage, "CURRENT_SCHEMA_VERSION", 10)
        patch.setattr(storage, "MIGRATIONS", {step: run for step, run in storage.MIGRATIONS.items() if step <= 10})
        with storage.open_package(v9_book):
            pass
    after = _dump(v9_book)
    # 读用现在的程序（会接着迁到 11，那是另一步、不动笔记）：两张旧笔记都在、都在最外层。
    work = _work(v9_book)
    assert work["noteFolders"] == []
    assert {note["id"]: (note["body"], note["folderId"]) for note in work["notes"]} == {
        NOTE_1: ("旧笔记一\n第二行", None),
        NOTE_2: ("旧笔记二", None),
    }

    assert after["integrity"] == "ok"
    # 多出来的对象只有一张空的 note_folder 表。
    assert set(after["objects"]) - set(before["objects"]) == {("table", "note_folder")}
    assert after["rows"]["note_folder"] == []
    # 定义变了的对象只有 note：多了最后一列 folder_id（可空、没有缺省值、外键指 note_folder、删文件夹连带删），别的列一格不动。
    changed = {key for key, sql in before["objects"].items() if after["objects"][key] != sql}
    assert changed == {("table", "note")}
    assert after["columns"]["note"][:-1] == before["columns"]["note"]
    assert after["columns"]["note"][-1][1:] == ("folder_id", "TEXT", 0, None, 0)
    assert before["foreignKeys"]["note"] == []
    assert [(row[2], row[3], row[4], row[6]) for row in after["foreignKeys"]["note"]] == [
        ("note_folder", "folder_id", "id", "CASCADE")
    ]
    # 原有的每张表逐行不变。note 每一行只在最后多一格空的 folder_id；work 只有版本号 9 → 10；迁移记录只多一行 10。
    version = [column[1] for column in before["columns"]["work"]].index("schema_version")

    def without_version(row: tuple[Any, ...]) -> tuple[Any, ...]:
        return row[:version] + row[version + 1 :]

    for table, rows in before["rows"].items():
        if table == "note":
            assert after["rows"]["note"] == [row + (None,) for row in rows]
        elif table == "work":
            assert after["columns"]["work"] == before["columns"]["work"]
            assert [without_version(row) for row in after["rows"]["work"]] == [without_version(row) for row in rows]
            assert after["rows"]["work"][0][version] == 10
        elif table == "schema_migration":
            assert set(rows) <= set(after["rows"][table])
            assert [row[0] for row in set(after["rows"][table]) - set(rows)] == [10]
        else:
            assert after["columns"][table] == before["columns"][table], table
            assert after["foreignKeys"][table] == before["foreignKeys"][table], table
            assert after["rows"][table] == rows, table


def test_a_v10_book_is_not_migrated_again(v9_book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    load_work(v9_book)
    once = _dump(v9_book)
    # 迁移 10 本身是幂等的（`IF NOT EXISTS`、先看有没有那一列、`OR IGNORE`）——库答不出「重跑了没有」，所以另数它被调了几次。
    calls: list[int] = []
    original = storage.MIGRATIONS[10]

    def counted(conn: sqlite3.Connection) -> None:
        calls.append(10)
        original(conn)

    monkeypatch.setitem(storage.MIGRATIONS, 10, counted)
    load_work(v9_book)
    TestClient(create_app(v9_book)).get("/work")
    assert calls == []
    assert _dump(v9_book) == once
    assert len([row for row in once["rows"]["schema_migration"] if row[0] == 10]) == 1


def test_a_new_book_has_note_folders_from_the_start(tmp_path: Path) -> None:
    package = tmp_path / "new.navelstar"
    create_package(package, {"title": "新书"})
    dumped = _dump(package)
    assert ("table", "note_folder") in dumped["objects"]
    assert [column[1] for column in dumped["columns"]["note"]] == ["id", "body", "created_at", "updated_at", "folder_id"]
    work = load_work(package)
    assert work["noteFolders"] == [] and work["notes"] == []


def test_a_new_book_and_a_migrated_one_end_up_with_the_same_schema(tmp_path: Path, v9_book: Path) -> None:
    """新建的书走迁移 1–10、旧书 9 → 10，落下来的表定义要一个字不差——不然往后的迁移要对着两种书写。"""
    fresh = tmp_path / "fresh.navelstar"
    create_package(fresh, sample_seed())
    load_work(v9_book)
    assert _dump(fresh)["objects"] == _dump(v9_book)["objects"]


def test_a_v8_book_goes_straight_to_v10(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """作者手上可能还有 v8 的书（另一台电脑、老存档点还原回去的）：一次打开连升两级。"""
    package = tmp_path / "v8.navelstar"
    _build_at(package, 8, monkeypatch)
    with monkeypatch.context() as patch:
        patch.setattr(storage, "CURRENT_SCHEMA_VERSION", 10)
        patch.setattr(storage, "MIGRATIONS", {step: run for step, run in storage.MIGRATIONS.items() if step <= 10})
        with storage.open_package(package):
            pass
    dumped = _dump(package)
    work = load_work(package)
    assert work["notes"] == [] and work["noteFolders"] == []
    assert {("table", "note"), ("table", "note_folder")} <= set(dumped["objects"])
    assert dumped["rows"]["work"][0][[column[1] for column in dumped["columns"]["work"]].index("schema_version")] == 10


# --------------------------------------------------------------------------- 建、挪、查环


def _tree(client: TestClient) -> None:
    """甲 ⊃ 乙 ⊃ 丙，笔记一在丙里（第三层）。"""
    assert client.post("/note-folders", json={"id": FOLDER_A, "title": "甲"}).status_code == 200
    assert client.post("/note-folders", json={"id": FOLDER_B, "title": "乙", "parentId": FOLDER_A}).status_code == 200
    assert client.post("/note-folders", json={"id": FOLDER_C, "title": "丙", "parentId": FOLDER_B}).status_code == 200
    assert client.post("/notes", json={"id": NOTE_1, "body": "放在第三层", "folderId": FOLDER_C}).status_code == 200


def test_three_levels_of_folders_with_a_note_in_the_third(seeded: Path, clock: list[str]) -> None:
    client = TestClient(create_app(seeded))
    _tree(client)
    work = client.get("/work").json()
    assert work["noteFolders"] == [
        {"id": FOLDER_A, "parentId": None, "title": "甲"},
        {"id": FOLDER_B, "parentId": FOLDER_A, "title": "乙"},
        {"id": FOLDER_C, "parentId": FOLDER_B, "title": "丙"},
    ]
    assert [(note["id"], note["folderId"]) for note in work["notes"]] == [(NOTE_1, FOLDER_C)]
    assert work["revision"] == 4


def test_a_note_moves_out_to_the_top_and_a_folder_moves_under_another(seeded: Path, clock: list[str]) -> None:
    client = TestClient(create_app(seeded))
    _tree(client)
    assert client.post("/note-folders", json={"id": FOLDER_D, "title": "丁"}).status_code == 200

    assert client.put(f"/notes/{NOTE_1}/location", json={"folderId": None}).json() == {"revision": 6}
    assert _placement(seeded) == {NOTE_1: None}

    # 乙（连同它里面的丙）挪到丁底下；再把笔记放回丙。
    assert client.put(f"/note-folders/{FOLDER_B}/location", json={"parentId": FOLDER_D}).json() == {"revision": 7}
    assert client.put(f"/notes/{NOTE_1}/location", json={"folderId": FOLDER_C}).json() == {"revision": 8}
    assert {folder["id"]: folder["parentId"] for folder in _folders(seeded)} == {
        FOLDER_A: None,
        FOLDER_D: None,
        FOLDER_B: FOLDER_D,
        FOLDER_C: FOLDER_B,
    }
    assert _placement(seeded) == {NOTE_1: FOLDER_C}

    # 文件夹挪回最外层。
    assert client.put(f"/note-folders/{FOLDER_C}/location", json={"parentId": None}).status_code == 200
    assert {folder["id"]: folder["parentId"] for folder in _folders(seeded)}[FOLDER_C] is None


@pytest.mark.parametrize("target", [FOLDER_A, FOLDER_B, FOLDER_C], ids=["自己", "子文件夹", "孙文件夹"])
def test_a_folder_cannot_move_into_itself_or_anything_under_it(seeded: Path, clock: list[str], target: str) -> None:
    client = TestClient(create_app(seeded))
    _tree(client)
    before = _dump(seeded)
    response = client.put(f"/note-folders/{FOLDER_A}/location", json={"parentId": target})
    assert response.status_code == 422
    assert response.json() == {"error": "constraint_violated", "detail": "文件夹不能挪进它自己，也不能挪进它下面的文件夹"}
    assert _dump(seeded) == before


def test_moving_a_note_does_not_count_as_editing_it(seeded: Path, clock: list[str]) -> None:
    """挪一张笔记不改 `updatedAt`：它不跳到最前、在它那一层的先后不变（同 Apple Notes）。"""
    client = TestClient(create_app(seeded))
    client.post("/notes", json={"id": NOTE_1, "body": "先写的"})
    client.post("/notes", json={"id": NOTE_2, "body": "后写的"})
    client.post("/note-folders", json={"id": FOLDER_A, "title": "收纳"})
    before = {note["id"]: note for note in _work(seeded)["notes"]}

    assert client.put(f"/notes/{NOTE_1}/location", json={"folderId": FOLDER_A}).status_code == 200
    moved = _work(seeded)["notes"]
    assert [note["id"] for note in moved] == [NOTE_2, NOTE_1]
    by_id = {note["id"]: note for note in moved}
    assert by_id[NOTE_1] == {**before[NOTE_1], "folderId": FOLDER_A}
    assert by_id[NOTE_2] == before[NOTE_2]


def test_same_layer_order_folders_by_name_notes_by_last_edit(seeded: Path, clock: list[str]) -> None:
    """同一层：文件夹按名字（数字按数值、不分大小写、中文按码位）；笔记按最后修改时间倒序。子文件夹紧跟在它上一层后面。"""
    client = TestClient(create_app(seeded))
    root = "01ARZ3NDEKTSV4RRFFQ69G5FR0"
    client.post("/note-folders", json={"id": root, "title": "卷宗"})
    named = {
        "01ARZ3NDEKTSV4RRFFQ69G5FS1": "第10卷",
        "01ARZ3NDEKTSV4RRFFQ69G5FS2": "灵感",
        "01ARZ3NDEKTSV4RRFFQ69G5FS3": "第2卷",
        "01ARZ3NDEKTSV4RRFFQ69G5FS4": "alpha",
        "01ARZ3NDEKTSV4RRFFQ69G5FS5": "Beta",
    }
    for folder_id, title in named.items():
        assert client.post("/note-folders", json={"id": folder_id, "title": title, "parentId": root}).status_code == 200
    # 一个子文件夹挂在「第2卷」底下：前序里它紧跟着「第2卷」，排在「第10卷」前面。
    child = "01ARZ3NDEKTSV4RRFFQ69G5FS6"
    client.post("/note-folders", json={"id": child, "title": "草稿", "parentId": "01ARZ3NDEKTSV4RRFFQ69G5FS3"})
    for note_id in (NOTE_1, NOTE_2, NOTE_3):
        client.post("/notes", json={"id": note_id, "body": note_id[-2:], "folderId": root})
    client.patch(f"/notes/{NOTE_1}", json={"body": "最后改的"})

    work = client.get("/work").json()
    under_root = [folder["title"] for folder in work["noteFolders"] if folder["parentId"] == root]
    # 「灵」U+7075 在「第」U+7B2C 前面（按码位，不按拼音）。
    assert under_root == ["alpha", "Beta", "灵感", "第2卷", "第10卷"]
    assert [folder["title"] for folder in work["noteFolders"]] == ["卷宗", "alpha", "Beta", "灵感", "第2卷", "草稿", "第10卷"]
    assert [note["id"] for note in work["notes"] if note["folderId"] == root] == [NOTE_1, NOTE_3, NOTE_2]


def test_folder_name_order_matches_the_shared_contract() -> None:
    """规则钉在 `contracts/note-folder-order-cases.json`：前端在本地排（新建、改名之后不等重读）拿同一份测。"""
    cases = json.loads((CONTRACTS / "note-folder-order-cases.json").read_text(encoding="utf-8"))["cases"]
    assert len(cases) >= 10
    for case in cases:
        assert sorted(case["titles"], key=note_folder_sort_key) == case["expected"], case["name"]
        # 倒着喂一遍也排出同一个次序：结果不靠输入的先后（同名以外没有并列）。
        backwards = list(case["titles"])
        backwards.reverse()
        assert sorted(backwards, key=note_folder_sort_key) == case["expected"], case["name"]


def test_folders_with_the_same_name_keep_the_order_they_were_made_in(seeded: Path, clock: list[str]) -> None:
    client = TestClient(create_app(seeded))
    for folder_id in (FOLDER_C, FOLDER_A, FOLDER_B):
        client.post("/note-folders", json={"id": folder_id, "title": "同名"})
    assert [folder["id"] for folder in _folders(seeded)] == [FOLDER_A, FOLDER_B, FOLDER_C]


def test_renaming_a_folder_moves_it_to_its_new_place_in_the_layer(seeded: Path, clock: list[str]) -> None:
    client = TestClient(create_app(seeded))
    client.post("/note-folders", json={"id": FOLDER_A, "title": "甲"})
    client.post("/note-folders", json={"id": FOLDER_B, "title": "乙"})
    assert [folder["title"] for folder in _folders(seeded)] == ["乙", "甲"]
    assert client.patch(f"/note-folders/{FOLDER_B}", json={"title": "癸"}).json() == {"revision": 3}
    assert [folder["title"] for folder in _folders(seeded)] == ["甲", "癸"]


def test_folder_writes_bump_revision_and_take_the_days_first_point_like_any_other(seeded: Path, clock: list[str]) -> None:
    client = TestClient(create_app(seeded))
    assert [row for row in list_versions(seeded) if row["source"] == "session"] == []
    assert client.post("/note-folders", json={"id": FOLDER_A, "title": "甲"}).json() == {"revision": 1}
    assert [row["source"] for row in list_versions(seeded)] == ["session"]
    assert client.patch(f"/note-folders/{FOLDER_A}", json={"title": "甲甲"}).json() == {"revision": 2}
    assert client.post("/note-folders", json={"id": FOLDER_B, "title": "乙"}).json() == {"revision": 3}
    assert client.put(f"/note-folders/{FOLDER_B}/location", json={"parentId": FOLDER_A}).json() == {"revision": 4}
    assert client.post("/notes", json={"id": NOTE_1, "folderId": FOLDER_B}).json() == {"revision": 5}
    assert client.put(f"/notes/{NOTE_1}/location", json={"folderId": None}).json() == {"revision": 6}
    assert client.delete(f"/note-folders/{FOLDER_B}").json()["revision"] == 7
    # 一天只有那一份「当天第一次改动前」；空文件夹直接删，不另存。
    assert [row["source"] for row in list_versions(seeded)] == ["session"]


def test_folder_request_validation(seeded: Path, clock: list[str]) -> None:
    client = TestClient(create_app(seeded))
    for invalid_id in ("short", "01arz3ndektsv4rrffq69g5fav"):
        response = client.post("/note-folders", json={"id": invalid_id, "title": "甲"})
        assert response.status_code == 422
        assert response.json()["detail"] == "id must be a valid ULID"
    assert client.post("/note-folders", json={"id": FOLDER_A, "title": "甲"}).status_code == 200
    # id 全书唯一：文件夹和笔记互相也不许撞。
    assert client.post("/note-folders", json={"id": FOLDER_A, "title": "再建"}).json()["error"] == "duplicate_id"
    assert client.post("/notes", json={"id": FOLDER_A}).status_code == 409
    assert client.post("/notes", json={"id": NOTE_1}).status_code == 200
    assert client.post("/note-folders", json={"id": NOTE_1, "title": "撞笔记"}).status_code == 409
    # 放进去的文件夹得在。
    assert client.post("/note-folders", json={"id": FOLDER_B, "title": "乙", "parentId": FOLDER_D}).status_code == 404
    assert client.post("/notes", json={"id": NOTE_2, "folderId": FOLDER_D}).status_code == 404
    assert client.put(f"/notes/{NOTE_1}/location", json={"folderId": FOLDER_D}).status_code == 404
    assert client.put(f"/note-folders/{FOLDER_A}/location", json={"parentId": FOLDER_D}).status_code == 404
    # 挪的、改的、删的那一个得在。
    assert client.put("/notes/missing/location", json={"folderId": None}).status_code == 404
    assert client.put("/note-folders/missing/location", json={"parentId": None}).status_code == 404
    assert client.patch("/note-folders/missing", json={"title": "无"}).status_code == 404
    assert client.delete("/note-folders/missing").status_code == 404
    # 挪要说清挪到哪：不给和给 null（最外层）不是一回事，不给就是 422（同 `ChapterLocation`）。
    assert client.put(f"/notes/{NOTE_1}/location", json={}).status_code == 422
    assert client.put(f"/note-folders/{FOLDER_A}/location", json={}).status_code == 422
    # 改名只改名：空的改动 422；不认识的字段 422（位置不从这里改）。
    for body in ({}, {"title": None}):
        response = client.patch(f"/note-folders/{FOLDER_A}", json=body)
        assert response.status_code == 422
    assert client.patch(f"/note-folders/{FOLDER_A}", json={"parentId": None}).status_code == 422
    assert client.post("/note-folders", json={"id": FOLDER_C, "title": "丙", "position": 0}).status_code == 422
    # 上面这些没有一笔写进去。
    assert [folder["id"] for folder in _folders(seeded)] == [FOLDER_A]
    assert client.get("/work").json()["revision"] == 2


@pytest.mark.parametrize("operation", ["create", "rename", "move", "delete", "move_note"])
def test_folder_writes_begin_immediate_before_first_read(seeded: Path, monkeypatch: Any, operation: str) -> None:
    from backend.storage import open_package as original_open

    notes.create_note_folder(str(seeded), {"id": FOLDER_A, "title": "甲"})
    notes.create_note_folder(str(seeded), {"id": FOLDER_B, "title": "乙"})
    notes.create_note(str(seeded), {"id": NOTE_1, "body": "", "folderId": FOLDER_A})
    traces: list[str] = []

    @contextmanager
    def traced_open(path: str) -> Iterator[Any]:
        with original_open(path) as conn:
            conn.set_trace_callback(traces.append)
            yield conn

    monkeypatch.setattr(notes, "open_package", traced_open)
    if operation == "create":
        notes.create_note_folder(str(seeded), {"id": FOLDER_C, "title": "丙", "parentId": FOLDER_A})
    elif operation == "rename":
        notes.rename_note_folder(str(seeded), FOLDER_A, {"title": "甲甲"})
    elif operation == "move":
        notes.move_note_folder(str(seeded), FOLDER_B, FOLDER_A)
    elif operation == "delete":
        notes.delete_note_folder(str(seeded), FOLDER_B)
    else:
        notes.move_note(str(seeded), NOTE_1, FOLDER_B)
    assert traces[0].upper().startswith("BEGIN IMMEDIATE")
    assert traces[1].upper().startswith("SELECT")


# --------------------------------------------------------------------------- 删文件夹


def _versions_by(package: Path, source: str) -> list[dict[str, str]]:
    return [row for row in list_versions(package) if row["source"] == source]


def test_deleting_a_folder_takes_everything_inside_and_a_named_point_first(seeded: Path, clock: list[str]) -> None:
    client = TestClient(create_app(seeded))
    _tree(client)  # 甲 ⊃ 乙 ⊃ 丙，笔记一在丙里
    client.post("/notes", json={"id": NOTE_2, "body": "在甲里", "folderId": FOLDER_A})
    client.post("/notes", json={"id": NOTE_3, "body": "在最外层"})
    client.post("/note-folders", json={"id": FOLDER_D, "title": "丁"})
    before_delete = _work(seeded)
    assert _versions_by(seeded, "before-delete") == []

    response = client.delete(f"/note-folders/{FOLDER_A}")
    assert response.status_code == 200
    body = response.json()
    assert body["deleted"] == [FOLDER_A, FOLDER_B, FOLDER_C]
    assert sorted(body["deletedNotes"]) == sorted([NOTE_1, NOTE_2])

    # 里面的都没了，外面的一样不少。
    work = _work(seeded)
    assert [folder["id"] for folder in work["noteFolders"]] == [FOLDER_D]
    assert [note["id"] for note in work["notes"]] == [NOTE_3]
    # 库里没有留下孤儿：没有指着不存在的文件夹的笔记、也没有指着不存在的上层的文件夹。
    with closing(sqlite3.connect(seeded / "work.sqlite3")) as conn:
        assert conn.execute("SELECT count(*) FROM note WHERE folder_id IS NOT NULL AND folder_id NOT IN (SELECT id FROM note_folder)").fetchone()[0] == 0
        assert conn.execute("SELECT count(*) FROM note_folder WHERE parent_id IS NOT NULL AND parent_id NOT IN (SELECT id FROM note_folder)").fetchone()[0] == 0
        assert conn.execute("SELECT count(*) FROM note").fetchone()[0] == 1

    # 删之前多了一份存档点，名字说清删的是哪个文件夹；回包里就是它。
    points = _versions_by(seeded, "before-delete")
    assert [(point["label"], point["id"]) for point in points] == [("删除文件夹「甲」前", body["beforeDeleteId"])]

    # 从那一份还原：整棵树和里面的笔记全回来，一格不差。
    restore_version(seeded, body["beforeDeleteId"])
    restored = _work(seeded)
    assert restored["noteFolders"] == before_delete["noteFolders"]
    assert restored["notes"] == before_delete["notes"]


def test_deleting_an_empty_folder_takes_no_point(seeded: Path, clock: list[str]) -> None:
    client = TestClient(create_app(seeded))
    client.post("/note-folders", json={"id": FOLDER_A, "title": "空的"})
    client.post("/notes", json={"id": NOTE_1, "body": "在外面"})
    kept = _versions_by(seeded, "session")
    body = client.delete(f"/note-folders/{FOLDER_A}").json()
    assert body == {"revision": 3, "deleted": [FOLDER_A], "deletedNotes": [], "beforeDeleteId": None}
    assert _versions_by(seeded, "before-delete") == []
    assert list_versions(seeded) == kept
    assert _placement(seeded) == {NOTE_1: None}


def test_a_folder_holding_only_folders_is_not_empty(seeded: Path, clock: list[str]) -> None:
    """里面只有（空的）子文件夹也算有东西：删掉的是作者起过名字、搭过的一层结构，同样先存一份。"""
    client = TestClient(create_app(seeded))
    client.post("/note-folders", json={"id": FOLDER_A, "title": "外"})
    client.post("/note-folders", json={"id": FOLDER_B, "title": "内", "parentId": FOLDER_A})
    body = client.delete(f"/note-folders/{FOLDER_A}").json()
    assert body["deleted"] == [FOLDER_A, FOLDER_B] and body["deletedNotes"] == []
    assert [point["label"] for point in _versions_by(seeded, "before-delete")] == ["删除文件夹「外」前"]


def test_an_unnamed_folders_point_still_says_what_it_was(seeded: Path, clock: list[str]) -> None:
    client = TestClient(create_app(seeded))
    client.post("/note-folders", json={"id": FOLDER_A, "title": "  "})
    client.post("/notes", json={"id": NOTE_1, "folderId": FOLDER_A})
    client.delete(f"/note-folders/{FOLDER_A}")
    assert [point["label"] for point in _versions_by(seeded, "before-delete")] == ["删除文件夹「未命名文件夹」前"]


def test_if_the_point_cannot_be_taken_nothing_is_deleted(seeded: Path, clock: list[str], monkeypatch: pytest.MonkeyPatch) -> None:
    """存档点存不成（磁盘满了、history/ 写不进去），就不删：删错了找不回来的删除一笔都不许落。"""
    client = TestClient(create_app(seeded))
    _tree(client)
    before = _dump(seeded)

    def refuse(package: Any, title: str) -> dict[str, str]:
        raise OSError("No space left on device")

    monkeypatch.setattr(notes, "before_delete_folder", refuse)
    with pytest.raises(OSError):
        notes.delete_note_folder(str(seeded), FOLDER_A)
    assert _dump(seeded) == before


def test_a_before_delete_point_cannot_be_forged_through_post_history(seeded: Path) -> None:
    """「删除文件夹「X」前」只由删的那条路自己打；前端的 `POST /history` 造不出来（带不带名字都不行）。"""
    client = TestClient(create_app(seeded))
    for body in ({"source": "before-delete"}, {"source": "before-delete", "label": "删除文件夹「甲」前"}):
        assert client.post("/history", json=body).status_code == 422
    assert _versions_by(seeded, "before-delete") == []


def test_an_existing_history_index_learns_the_new_kind_of_point(seeded: Path, clock: list[str]) -> None:
    """作者书里的历史目录是上一版程序建的：`version` 表的 CHECK 里没有 before-delete。第一次删非空文件夹时它要照常认下来，原有的
    存档点一条不丢（`history._migrate_source_check`，加 before-revert 那一回走过的同一条路）。"""
    history = seeded / "history"
    history.mkdir()
    with closing(sqlite3.connect(history / "index.sqlite3")) as conn, conn:
        conn.execute(
            """CREATE TABLE version (
              id TEXT PRIMARY KEY, created_at TEXT NOT NULL, label TEXT NOT NULL,
              package_title TEXT NOT NULL DEFAULT '',
              source TEXT NOT NULL CHECK(source IN ('before-apply','before-import','before-restore','before-revert','manual','session'))
            )"""
        )
        conn.execute("INSERT INTO version VALUES ('old', '2026-09-28T00:00:00Z', '旧的一份', '巡夜录', 'manual')")
    client = TestClient(create_app(seeded))
    _tree(client)
    assert client.delete(f"/note-folders/{FOLDER_A}").status_code == 200
    kinds = {(row["source"], row["label"]) for row in list_versions(seeded)}
    assert ("manual", "旧的一份") in kinds
    assert ("before-delete", "删除文件夹「甲」前") in kinds


# --------------------------------------------------------------------------- 导出导入、还原存档点


def test_export_then_import_keeps_the_whole_tree(tmp_path: Path, clock: list[str]) -> None:
    source = tmp_path / "source.navelstar"
    create_package(source, sample_seed())
    notes.create_note_folder(str(source), {"id": FOLDER_A, "title": "甲"})
    notes.create_note_folder(str(source), {"id": FOLDER_B, "title": "乙", "parentId": FOLDER_A})
    notes.create_note_folder(str(source), {"id": FOLDER_C, "title": "丙", "parentId": FOLDER_B})
    notes.create_note(str(source), {"id": NOTE_1, "body": "第三层", "folderId": FOLDER_C})
    notes.create_note(str(source), {"id": NOTE_2, "body": "最外层"})
    target = tmp_path / "target.navelstar"
    create_package(target, {**sample_seed(), "title": "旧书"})
    artifact = export_package(source)
    try:
        import_package(target, artifact.read_bytes())
    finally:
        artifact.unlink()
    assert _folders(target) == _folders(source)
    assert _work(target)["notes"] == _work(source)["notes"]
    assert _placement(target) == {NOTE_1: FOLDER_C, NOTE_2: None}


def test_restoring_a_point_from_before_the_folders_takes_them_away_and_back(seeded: Path, clock: list[str]) -> None:
    client = TestClient(create_app(seeded))
    client.post("/notes", json={"id": NOTE_2, "body": "早就有的"})
    point = create_version(seeded, label="建文件夹之前")
    _tree(client)
    client.put(f"/notes/{NOTE_2}/location", json={"folderId": FOLDER_B})
    kept = _work(seeded)
    result = restore_version(seeded, point["id"])
    assert _folders(seeded) == []
    assert _placement(seeded) == {NOTE_2: None}
    restore_version(seeded, result["beforeRestoreId"])
    back = _work(seeded)
    assert back["noteFolders"] == kept["noteFolders"] and back["notes"] == kept["notes"]


def test_restoring_a_point_taken_before_the_upgrade_opens_and_migrates_again(v9_book: Path, clock: list[str]) -> None:
    """升级之后还原一个 v9 的存档点：库换回 v9，下次打开再迁一次——文件夹没有，笔记回到那一刻、全在最外层。"""
    point = create_version(v9_book, label="升级之前")
    notes_then = {note["id"]: note["body"] for note in load_work(v9_book)["notes"]}  # 这一下把书升到 v10
    notes.create_note_folder(str(v9_book), {"id": FOLDER_A, "title": "升级之后建的"})
    notes.move_note(str(v9_book), NOTE_1, FOLDER_A)
    restore_version(v9_book, point["id"])
    with closing(sqlite3.connect(v9_book / "work.sqlite3")) as conn:
        assert conn.execute("SELECT schema_version FROM work").fetchone()[0] == 9
    restored = load_work(v9_book)
    assert restored["noteFolders"] == []
    assert {note["id"]: (note["body"], note["folderId"]) for note in restored["notes"]} == {
        note_id: (body, None) for note_id, body in notes_then.items()
    }
    with closing(sqlite3.connect(v9_book / "work.sqlite3")) as conn:
        assert conn.execute("SELECT schema_version FROM work").fetchone()[0] == CURRENT_SCHEMA_VERSION


def test_a_seed_can_carry_nested_folders_in_any_order(tmp_path: Path) -> None:
    """种子里子文件夹写在父文件夹前面也能建（外键逐句查，插的时候先上层后下层）。"""
    package = tmp_path / "seeded.navelstar"
    create_package(
        package,
        {
            "title": "带文件夹的种子",
            "noteFolders": [
                {"id": FOLDER_C, "parentId": FOLDER_B, "title": "丙"},
                {"id": FOLDER_B, "parentId": FOLDER_A, "title": "乙"},
                {"id": FOLDER_A, "parentId": None, "title": "甲"},
            ],
            "notes": [
                {"id": NOTE_1, "body": "里面", "createdAt": "2026-09-29T00:00:00Z", "updatedAt": "2026-09-29T00:00:00Z", "folderId": FOLDER_C},
            ],
        },
    )
    assert [folder["id"] for folder in _folders(package)] == [FOLDER_A, FOLDER_B, FOLDER_C]
    assert _placement(package) == {NOTE_1: FOLDER_C}
