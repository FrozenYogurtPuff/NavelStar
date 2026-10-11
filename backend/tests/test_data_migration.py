"""数据迁移：一次导出 / 导入全部数据（作者 10-11，`backend/data_migration.py`）。

每一条都在隔离的运行文件夹里跑（`NAVELSTAR_HOME` 指到临时目录、设置就落在它的 `data/settings.json`，同便携版）。
服务商档案里的 Key 只比哈希、只断「相等」，不打印。
"""
from __future__ import annotations

import hashlib
import io
import json
import sqlite3
import threading
import zipfile
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend import collab
from backend import data_migration as migration
from backend.app import create_app
from backend.settings import save_last_package, save_works_root, user_settings, write_provider
from backend.storage import CURRENT_SCHEMA_VERSION, closed_after, create_package

KEY = "test-migration-key-0001"


def _seed(title: str, chapters: int = 2, text: str = "正文一段") -> dict[str, Any]:
    return {
        "title": title,
        "volumes": [],
        "chapters": [
            {"id": f"c{index}", "position": index, "title": f"第{index + 1}章", "text": f"{text}{index}", "beats": []}
            for index in range(chapters)
        ],
        "timeNodes": [], "lines": [], "nodes": [], "concepts": [], "relations": [], "materials": [],
    }


def _home(monkeypatch: pytest.MonkeyPatch, root: Path) -> Path:
    """换到一个运行文件夹：设置在它的 data 里（不设 `NAVELSTAR_CONFIG_HOME`），作品文件夹不由环境变量指定。回它的 data。"""
    monkeypatch.setenv("NAVELSTAR_HOME", str(root))
    monkeypatch.delenv("NAVELSTAR_CONFIG_HOME", raising=False)
    monkeypatch.delenv("NAVELSTAR_WORKS_HOME", raising=False)
    data = root / "data"
    data.mkdir(parents=True, exist_ok=True)
    return data


def _book(path: Path, title: str, **kwargs: Any) -> Path:
    create_package(path, _seed(title, **kwargs))
    return path


def _collab_rows(book: Path, rounds: int) -> None:
    with closed_after(collab._connect(book)) as connection:
        connection.execute("INSERT INTO thread(id, focus_json, created_at, updated_at) VALUES ('t1', '{}', 'x', 'x')")
        for index in range(rounds):
            connection.execute(
                "INSERT INTO round(id, thread_id, created_at, user_message, messages_json, focus_json) "
                "VALUES (?, 't1', 'x', '问', '[]', '{}')",
                (f"r{index}",),
            )


def _count_rounds(book: Path) -> int:
    with closed_after(sqlite3.connect(book / "collab.sqlite3")) as connection:
        return int(connection.execute("SELECT count(*) FROM round").fetchone()[0])


def _wal_only_row(database: Path) -> sqlite3.Connection:
    """写进 WAL、还没合进主文件的一行（同 `test_package_transfer`）。连接留给调用方关：开着就不会被合进去。"""
    connection = sqlite3.connect(database)
    connection.execute("PRAGMA journal_mode=WAL")
    connection.execute("PRAGMA wal_autocheckpoint=0")
    connection.execute("CREATE TABLE IF NOT EXISTS migration_probe (value TEXT NOT NULL)")
    connection.execute("INSERT INTO migration_probe(value) VALUES ('wal-only')")
    connection.commit()
    return connection


def _probe(database: Path) -> list[str]:
    with closed_after(sqlite3.connect(database)) as connection:
        return [row[0] for row in connection.execute("SELECT value FROM migration_probe")]


def _profiles_digest(settings: dict[str, Any]) -> str:
    return hashlib.sha256(json.dumps(settings.get("profiles"), sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def _tree_digest(*roots: Path) -> str:
    """这几棵树里每一个文件（路径 + 字节）的哈希。空文件夹不算数据。"""
    digest = hashlib.sha256()
    for root in roots:
        for path in sorted(root.rglob("*")):
            if path.is_file():
                digest.update(path.relative_to(root).as_posix().encode())
                digest.update(path.read_bytes())
    return digest.hexdigest()


def _export(client: TestClient) -> bytes:
    response = client.get("/data-migration/export")
    assert response.status_code == 200, response.text
    return response.content


def _import(client: TestClient, payload: bytes) -> dict[str, Any]:
    staged = client.post("/data-migration/import", content=payload)
    assert staged.status_code == 200, staged.text
    done = client.post(f"/data-migration/import/{staged.json()['token']}")
    assert done.status_code == 200, done.text
    return {"summary": staged.json(), "done": done.json()}


@pytest.fixture
def home_a(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[dict[str, Any]]:
    """作者那台的样子：作品文件夹是设置里填的、在 data 外；两本书（一本有协作记录、开着、WAL 里刚写了一行）；一个外部技能；
    一个服务商档案（带 Key）；运行时的那几样（logs/、tmp/、.running.json、迁移备份/）和系统垃圾文件。"""
    root = tmp_path / "A"
    data = _home(monkeypatch, root)
    works = root / "书架"
    works.mkdir()
    write_provider("http://provider.test/v1", KEY, ["m1"], "p1", name="档案甲")
    save_works_root(str(works))
    save_last_package("甲.navelstar", 7)
    first = _book(works / "甲.navelstar", "甲书", chapters=3)
    _book(works / "乙.navelstar", "乙书", chapters=1, text="另一本")
    _collab_rows(first, 4)
    (first / ".DS_Store").write_bytes(b"junk")
    skill = data / "skills" / "外部技能"
    skill.mkdir(parents=True)
    (skill / "SKILL.md").write_text("---\nname: 外部技能\ndescription: 试\n---\n正文\n", encoding="utf-8")
    (data / "logs").mkdir()
    (data / "logs" / "navelstar.log").write_text("log", encoding="utf-8")
    (data / "tmp").mkdir()
    (data / "tmp" / "scratch.bin").write_bytes(b"tmp")
    (data / ".running.json").write_text("{}", encoding="utf-8")
    (data / "迁移备份").mkdir()
    (data / "迁移备份" / "导入前-旧.zip").write_bytes(b"old backup")
    (data / ".DS_Store").write_bytes(b"junk")
    (data / "笔记.txt").write_text("data 里别的文件", encoding="utf-8")
    writer = _wal_only_row(first / "work.sqlite3")
    try:
        yield {"root": root, "data": data, "works": works, "client": TestClient(create_app())}
    finally:
        writer.close()


# ---- 1 · 导出 ----------------------------------------------------------------------------------------------------


def test_export_snapshots_every_book_strips_local_settings_and_leaves_runtime_files_out(home_a: dict[str, Any]) -> None:
    """判据 1。刀：快照改成直接拷文件 → 红在 WAL 那一行；`worksRoot` 不去掉 → 红在设置那几句。"""
    response = home_a["client"].get("/data-migration/export")
    assert response.status_code == 200
    assert "filename*=UTF-8''" in response.headers["content-disposition"]
    assert "NavelStar-%E6%95%B0%E6%8D%AE%E8%BF%81%E7%A7%BB-" in response.headers["content-disposition"]
    with zipfile.ZipFile(io.BytesIO(response.content)) as archive:
        names = archive.namelist()
        manifest = json.loads(archive.read("navelstar-migration.json"))
        settings = json.loads(archive.read("data/settings.json"))
        scratch = home_a["root"].parent / "unzipped"
        archive.extractall(scratch)
    assert manifest["format"] == "navelstar-data"
    assert manifest["formatVersion"] == 1
    assert manifest["appVersion"] == "dev"
    assert manifest["worksRootSource"] == "settings"
    assert [(book["name"], book["title"], book["schemaVersion"]) for book in manifest["books"]] == [
        ("乙.navelstar", "乙书", CURRENT_SCHEMA_VERSION),
        ("甲.navelstar", "甲书", CURRENT_SCHEMA_VERSION),
    ]
    # 开着的书刚写进 WAL 的那一行在快照里；-wal / -shm 一个都不带。
    assert _probe(scratch / "books" / "甲.navelstar" / "work.sqlite3") == ["wal-only"]
    assert not [name for name in names if name.endswith(("-wal", "-shm", "-journal"))]
    assert "books/甲.navelstar/collab.sqlite3" in names
    assert _count_rounds(scratch / "books" / "甲.navelstar") == 4
    # 设置：本机那两格去掉，档案（连 Key）照带。
    assert "worksRoot" not in settings
    assert "packageGeneration" not in settings
    assert settings["lastPackage"] == "甲.navelstar"
    assert _profiles_digest(settings) == _profiles_digest(user_settings())
    # 外部技能和 data 里别的文件带上；运行时那四样和系统垃圾文件不带。
    assert "data/skills/外部技能/SKILL.md" in names
    assert "data/笔记.txt" in names
    for left_out in ("data/logs/", "data/tmp/", "data/.running.json", "data/迁移备份/"):
        assert not [name for name in names if name.startswith(left_out)], left_out
    assert not [name for name in names if name.endswith(".DS_Store")]


def test_export_takes_books_from_a_works_root_outside_data_and_never_twice_from_data(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """判据 2：作品文件夹在 data 外，书照样进 `books/`；作品文件夹就是 data，书不在 `data/` 下重复。"""
    data = _home(monkeypatch, tmp_path / "A")
    _book(data / "在data.navelstar", "在 data 里")
    client = TestClient(create_app())
    with zipfile.ZipFile(io.BytesIO(_export(client))) as archive:
        names = archive.namelist()
    assert "books/在data.navelstar/work.sqlite3" in names
    assert not [name for name in names if name.startswith("data/在data.navelstar")]

    outside = tmp_path / "别处"
    outside.mkdir()
    _book(outside / "在别处.navelstar", "在别处")
    save_works_root(str(outside))
    with zipfile.ZipFile(io.BytesIO(_export(client))) as archive:
        names = archive.namelist()
    assert "books/在别处.navelstar/work.sqlite3" in names
    # 作品文件夹不是 data 了，data 里那一本算 data 里别的东西，原样带上。
    assert "data/在data.navelstar/work.sqlite3" in names


# ---- 3、4 · 来回一趟；什么都不删 --------------------------------------------------------------------------------


def test_a_round_trip_brings_every_book_record_profile_and_skill_and_keeps_the_new_works_root(
    home_a: dict[str, Any], tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """判据 3：A 导出 → 全新的 B 导入。书单、每本章数字数、协作记录行数一样；档案相等；B 的作品文件夹是 B 自己的；技能在。"""
    payload = _export(home_a["client"])
    before = home_a["client"].get("/packages").json()["details"]
    rounds_a = _count_rounds(home_a["works"] / "甲.navelstar")
    profiles_a = _profiles_digest(user_settings())

    data_b = _home(monkeypatch, tmp_path / "B")
    shelf_b = tmp_path / "B" / "新书架"
    shelf_b.mkdir()
    save_works_root(str(shelf_b))
    client_b = TestClient(create_app())
    result = _import(client_b, payload)
    assert result["done"]["books"] == 2
    after = client_b.get("/packages").json()["details"]
    assert [(row["name"], row["title"], row["chapterCount"], row["wordCount"]) for row in after] == [
        (row["name"], row["title"], row["chapterCount"], row["wordCount"]) for row in before
    ]
    assert _count_rounds(shelf_b / "甲.navelstar") == rounds_a
    settings_b = user_settings()
    assert _profiles_digest(settings_b) == profiles_a
    assert settings_b["worksRoot"] == str(shelf_b)
    assert settings_b["lastPackage"] == "甲.navelstar"
    assert (data_b / "skills" / "外部技能" / "SKILL.md").is_file()
    assert (data_b / "笔记.txt").read_text(encoding="utf-8") == "data 里别的文件"
    # 换进去的书是 WAL（同 `package_transfer`），暂放处换完删掉。
    assert (shelf_b / "甲.navelstar" / "work.sqlite3").read_bytes()[18:20] == b"\x02\x02"
    assert not [path for path in (tmp_path / "B").rglob(".navelstar-migration-*")]


def test_import_keeps_what_only_this_side_has_and_backs_up_what_it_replaces(
    home_a: dict[str, Any], tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """判据 4：B 另有的书还在；同名那本换成文件里的，旧的在 `导入前-*.zip` 里。刀：跳过备份；删掉另有的书。"""
    payload = _export(home_a["client"])
    data_b = _home(monkeypatch, tmp_path / "B")
    _book(data_b / "乙.navelstar", "B 的乙", chapters=5)
    _book(data_b / "丙.navelstar", "只有 B 有")
    skill = data_b / "skills" / "外部技能"
    skill.mkdir(parents=True)
    (skill / "SKILL.md").write_text("B 的旧技能", encoding="utf-8")
    (data_b / "skills" / "B 的技能").mkdir()
    client_b = TestClient(create_app())
    result = _import(client_b, payload)

    assert [row["name"] for row in result["summary"]["books"] if row["replaces"]] == ["乙.navelstar"]
    assert [row["name"] for row in result["summary"]["skills"] if row["replaces"]] == ["外部技能"]
    details = {row["name"]: row for row in client_b.get("/packages").json()["details"]}
    assert sorted(details) == ["丙.navelstar", "乙.navelstar", "甲.navelstar"]
    assert details["丙.navelstar"]["title"] == "只有 B 有"
    assert details["乙.navelstar"]["title"] == "乙书"
    assert (data_b / "skills" / "B 的技能").is_dir()
    assert "B 的旧技能" not in (skill / "SKILL.md").read_text(encoding="utf-8")

    backup = Path(result["done"]["backup"])
    assert backup.parent == data_b / "迁移备份"
    assert backup.name.startswith("导入前-") and backup.suffix == ".zip"
    with zipfile.ZipFile(backup) as archive:
        archive.extractall(tmp_path / "备份解开")
    old = tmp_path / "备份解开" / "books" / "乙.navelstar" / "work.sqlite3"
    with closed_after(sqlite3.connect(old)) as connection:
        assert connection.execute("SELECT title FROM work WHERE id=1").fetchone() == ("B 的乙",)
        assert connection.execute("SELECT count(*) FROM chapter").fetchone() == (5,)
    assert (tmp_path / "备份解开" / "data" / "skills" / "外部技能" / "SKILL.md").read_text(encoding="utf-8") == "B 的旧技能"


def test_the_backup_is_left_out_of_the_next_export(home_a: dict[str, Any], tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    payload = _export(home_a["client"])
    _home(monkeypatch, tmp_path / "B")
    client_b = TestClient(create_app())
    _import(client_b, payload)
    with zipfile.ZipFile(io.BytesIO(_export(client_b))) as archive:
        assert not [name for name in archive.namelist() if "迁移备份" in name]


# ---- 5 · 校验不过一律不动 -------------------------------------------------------------------------------------------


def _zip(entries: dict[str, bytes]) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for name, content in entries.items():
            archive.writestr(name, content)
    return buffer.getvalue()


def _manifest(**overrides: Any) -> bytes:
    return json.dumps({"format": "navelstar-data", "formatVersion": 1, "appVersion": "x", "books": [], **overrides}).encode()


def _book_bytes(tmp_path: Path, name: str, change: str | None = None, corrupt: bool = False) -> bytes:
    book = _book(tmp_path / "造书" / name, name.removesuffix(".navelstar"), chapters=30, text="字" * 2000)
    database = book / "work.sqlite3"
    if change is not None:
        with closed_after(sqlite3.connect(database)) as connection:
            connection.execute(change)
    # 和导出一样取一份快照（回滚日志模式、自成一体）。
    snapshot = book.parent / f"{name}.sqlite3"
    with closed_after(sqlite3.connect(database)) as connection:
        connection.execute("VACUUM INTO ?", (str(snapshot),))
    content = bytearray(snapshot.read_bytes())
    if corrupt:
        # 最后一页整页写坏：`integrity_check` 查得出来，读作品那一行照样读得动（只有那道校验拦得住它）。
        content[-4096:] = b"\xff" * 4096
    return bytes(content)


def _bad_archives(tmp_path: Path) -> dict[str, tuple[bytes, str]]:
    return {
        "dotdot": (_zip({"data/settings.json": b"{}", "data/../../../逃出去.txt": b"x"}), migration.UNSAFE_PATH),
        "broken-sqlite": (
            _zip({"navelstar-migration.json": _manifest(),
                  "books/坏.navelstar/work.sqlite3": _book_bytes(tmp_path, "坏.navelstar", corrupt=True)}),
            "书「坏」的数据坏了（work.sqlite3 校验不过），没有导入。",
        ),
        "newer-schema": (
            _zip({"navelstar-migration.json": _manifest(),
                  "books/新.navelstar/work.sqlite3": _book_bytes(
                      tmp_path, "新.navelstar", f"UPDATE work SET schema_version={CURRENT_SCHEMA_VERSION + 1}")}),
            "这份数据来自更新的版本（书「新」），这个版本打不开，请用新版本导入。",
        ),
        "not-ours": (_zip({"别的东西/说明.txt": b"hello"}), migration.NOT_OURS),
        # 最上层一个文件夹、底下没有 `data/`：不是整个旧版本文件夹，照旧认不出（CONTROL 10-11）。
        "one-folder-no-data": (
            _zip({"旧版本/说明.txt": b"hello", "旧版本/app/main.py": b"print()", "旧版本/VERSION": b"20260929-0000000"}),
            migration.NOT_OURS,
        ),
        "not-a-zip": (b"this is not a zip at all", migration.NOT_A_ZIP),
        "newer-format": (_zip({"navelstar-migration.json": _manifest(formatVersion=2)}), migration.NEWER_FORMAT),
        "newer-settings": (
            _zip({"navelstar-migration.json": _manifest(), "data/settings.json": b'{"version": 4}'}),
            migration.NEWER_SETTINGS,
        ),
    }


@pytest.mark.parametrize(
    "case",
    ["dotdot", "broken-sqlite", "newer-schema", "not-ours", "one-folder-no-data", "not-a-zip", "newer-format", "newer-settings"],
)
def test_an_archive_that_fails_a_check_changes_nothing_and_says_why(
    case: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """判据 5：各回一句人话，B 的 data（连作品文件夹）一个文件都不变。每道校验拿掉一刀，红在各自那一格。"""
    payload, sentence = _bad_archives(tmp_path)[case]
    data_b = _home(monkeypatch, tmp_path / "B")
    _book(data_b / "原有.navelstar", "原有")
    write_provider("http://provider.test/v1", KEY, ["m1"], "p1")
    before = _tree_digest(tmp_path / "B")
    response = TestClient(create_app()).post("/data-migration/import", content=payload)
    assert response.status_code == 422, response.text
    assert response.json() == {"error": "invalid_migration", "detail": sentence}
    assert _tree_digest(tmp_path / "B") == before
    assert not list(data_b.glob("tmp/migration-*"))


# ---- 6 · 旧版本的 data 文件夹 ---------------------------------------------------------------------------------------


class _GbkName(zipfile.ZipInfo):
    """Windows 自带的「压缩到 zip」那样写名字：GBK 字节，不打 UTF-8 标记（`zipfile` 自己写不出来，非 ASCII 一律当 UTF-8 写）。"""

    def _encodeFilenameFlags(self) -> tuple[bytes, int]:
        return self.filename.encode("gbk"), self.flag_bits & ~0x800


def _legacy_data_zip(tmp_path: Path) -> bytes:
    """旧版本开着时把 data 文件夹压成的 zip：最上层 `data/`；书名是 GBK 字节；书旁边带着 -wal（WAL 里一行）；带 `__MACOSX/`；
    设置里的作品文件夹指着别处。"""
    book = _book(tmp_path / "旧版" / "旧书.navelstar", "旧书")
    writer = _wal_only_row(book / "work.sqlite3")
    try:
        main = (book / "work.sqlite3").read_bytes()
        wal = (book / "work.sqlite3-wal").read_bytes()
    finally:
        writer.close()
    settings = {"version": 3, "profiles": [{"id": "p1", "name": "旧档案", "baseUrl": "http://old/v1", "apiKey": KEY}],
                "worksRoot": "D:\\旧电脑\\我的书", "lastPackage": "旧书.navelstar", "packageGeneration": 12}
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        archive.writestr(_GbkName("data/settings.json"), json.dumps(settings, ensure_ascii=False).encode())
        archive.writestr(_GbkName("data/旧书.navelstar/work.sqlite3"), main)
        archive.writestr(_GbkName("data/旧书.navelstar/work.sqlite3-wal"), wal)
        archive.writestr(_GbkName("data/旧书.navelstar/work.sqlite3-shm"), b"\0" * 32768)
        archive.writestr(_GbkName("data/logs/navelstar.log"), b"log")
        archive.writestr(_GbkName("data/.running.json"), b"{}")
        archive.writestr("__MACOSX/data/._settings.json", b"apple double")
        archive.writestr(_GbkName("data/.DS_Store"), b"junk")
    return buffer.getvalue()


def test_an_old_data_folder_zip_with_gbk_names_and_a_wal_comes_in_whole(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """判据 6：书名对、WAL 那一行在、旧设置的作品文件夹没搬。刀：拿掉 GBK 那一步；丢掉 -wal。"""
    payload = _legacy_data_zip(tmp_path)
    data_b = _home(monkeypatch, tmp_path / "B")
    result = _import(TestClient(create_app()), payload)
    summary = result["summary"]
    assert summary["source"] == "dataFolder"
    assert summary["appVersion"] is None
    assert [(row["name"], row["title"]) for row in summary["books"]] == [("旧书.navelstar", "旧书")]
    assert summary["hasSettings"] is True
    assert summary["profileCount"] == 1
    assert summary["warnings"] == ["旧设置里的作品文件夹是 D:\\旧电脑\\我的书，那里的书不在这份文件里，这次导不进来。"]
    book = data_b / "旧书.navelstar"
    assert _probe(book / "work.sqlite3") == ["wal-only"]
    settings = user_settings()
    assert "worksRoot" not in settings
    assert settings["lastPackage"] == "旧书.navelstar"
    assert settings["packageGeneration"] == result["done"]["generation"]
    assert not (data_b / "logs").exists()
    assert not (data_b / ".running.json").exists()
    assert not (data_b / "__MACOSX").exists()
    assert not list(data_b.rglob("._*"))


@pytest.mark.parametrize(
    ("old_root", "warned"),
    [
        ("D:\\NavelStar-旧\\data", False),
        ("/Users/x/NavelStar/data/", False),
        ("C:\\a\\DATA", False),
        ("D:\\旧电脑\\我的书", True),
    ],
    ids=["windows-data", "mac-data-trailing-slash", "upper-case-DATA", "elsewhere"],
)
def test_the_old_works_root_is_only_flagged_when_it_is_not_the_old_data_itself(
    old_root: str, warned: bool, tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """CONTROL 10-11 返修：旧设置的作品文件夹常常就是旧版本自己的 data（作者本机就是），书就在这份 zip 里，不能说它们不在。
    最后一段是 `data`（不分大小写，`/` `\\` 都认，末尾多一个分隔符也算）不提醒；别的照旧提醒。刀：拿掉这条判断，前三种红。"""
    book = _book(tmp_path / "旧版" / "书.navelstar", "书")
    payload = _zip({
        "data/settings.json": json.dumps({"version": 3, "profiles": [], "worksRoot": old_root}, ensure_ascii=False).encode(),
        "data/书.navelstar/work.sqlite3": (book / "work.sqlite3").read_bytes(),
    })
    _home(monkeypatch, tmp_path / "B")
    client = TestClient(create_app())
    staged = client.post("/data-migration/import", content=payload)
    assert staged.status_code == 200, staged.text
    sentence = f"旧设置里的作品文件夹是 {old_root}，那里的书不在这份文件里，这次导不进来。"
    assert staged.json()["warnings"] == ([sentence] if warned else [])
    client.delete(f"/data-migration/import/{staged.json()['token']}")


def test_a_whole_old_version_folder_zipped_is_read_from_its_data_folder_only(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """CONTROL 10-11 返修：作者朋友很可能把整个旧版本文件夹压了（`NavelStar-旧/data/…` 外加程序文件）。最上层只有一个文件夹、它底下
    有 `data/` 时照旧版 data 认，只取 `data/` 底下的；程序文件哪儿都不落。刀：拿掉这条认法，这一条红（认不出）。"""
    book = _book(tmp_path / "旧版" / "某书.navelstar", "某书")
    payload = _zip({
        "NavelStar-旧/data/settings.json": json.dumps({"version": 3, "profiles": []}).encode(),
        "NavelStar-旧/data/某书.navelstar/work.sqlite3": (book / "work.sqlite3").read_bytes(),
        "NavelStar-旧/app/xxx.py": b"print('program file')",
        "NavelStar-旧/VERSION": b"20260929-0000000",
    })
    data_b = _home(monkeypatch, tmp_path / "B")
    result = _import(TestClient(create_app()), payload)
    assert result["summary"]["source"] == "dataFolder"
    assert [row["title"] for row in result["summary"]["books"]] == ["某书"]
    assert (data_b / "某书.navelstar" / "work.sqlite3").is_file()
    assert not list((tmp_path / "B").rglob("xxx.py"))
    assert not list((tmp_path / "B").rglob("app"))
    assert not (data_b / "VERSION").exists()
    assert not (data_b / "NavelStar-旧").exists()


def test_an_old_data_folder_zipped_from_inside_is_recognised_too(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """最上层直接就是 data 里那些东西（选中 data 里的全部再压）。"""
    book = _book(tmp_path / "旧版" / "散.navelstar", "散着的书")
    payload = _zip({
        "settings.json": json.dumps({"version": 3, "profiles": []}).encode(),
        "散.navelstar/work.sqlite3": (book / "work.sqlite3").read_bytes(),
    })
    data_b = _home(monkeypatch, tmp_path / "B")
    result = _import(TestClient(create_app()), payload)
    assert [row["title"] for row in result["summary"]["books"]] == ["散着的书"]
    assert (data_b / "散.navelstar" / "work.sqlite3").is_file()


# ---- 7 · 开着的书被换掉；有协作轮在跑 ---------------------------------------------------------------------------------


def test_import_closes_the_open_book_and_stale_tabs_are_turned_away(
    home_a: dict[str, Any], tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """判据 7 前半：开着的那本被同名换掉。导入后没有开着的书，代次加一，拿旧代次再写回 409「别的地方已经切换了作品」。"""
    payload = _export(home_a["client"])
    data_b = _home(monkeypatch, tmp_path / "B")
    _book(data_b / "甲.navelstar", "B 的甲")
    client_b = TestClient(create_app())
    held = client_b.post("/packages/select", json={"name": "甲.navelstar"}).json()["generation"]
    assert client_b.get("/work").json()["title"] == "B 的甲"
    result = _import(client_b, payload)
    assert result["done"]["generation"] == held + 1
    assert user_settings()["packageGeneration"] == held + 1
    refused = client_b.get("/work")
    assert refused.status_code == 409
    assert refused.json()["error"] == "no_package_selected"
    assert client_b.get("/packages").json()["current"] is None
    stale = client_b.patch(
        "/work", json={"title": "旧标签页"}, headers={"X-NavelStar-Package-Generation": str(held)},
    )
    assert stale.status_code == 409
    assert stale.json() == {"error": "package_switched", "detail": "别的地方已经切换了作品，这一笔没有写下去，请刷新后再来。"}
    reopened = client_b.post("/packages/select", json={"name": "甲.navelstar"}).json()
    assert reopened["generation"] == held + 2
    assert client_b.get("/work").json()["title"] == "甲书"


def test_import_waits_while_a_collaboration_round_is_running(
    home_a: dict[str, Any], tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """判据 7 后半：有协作轮在跑（不管哪一本）不导入，回 409；暂存留着，跑完再点一次就导进去。"""
    payload = _export(home_a["client"])
    data_b = _home(monkeypatch, tmp_path / "B")
    running = _book(data_b / "在跑.navelstar", "在跑")
    client_b = TestClient(create_app())
    token = client_b.post("/data-migration/import", content=payload).json()["token"]
    before = _tree_digest(tmp_path / "B" / "data")
    collab.mark_round_running(running, "t1", "r1")
    try:
        refused = client_b.post(f"/data-migration/import/{token}")
    finally:
        collab.clear_round_running(running, "t1", "r1")
    assert refused.status_code == 409
    assert refused.json() == {"error": "round_running", "detail": migration.ROUND_RUNNING}
    assert _tree_digest(tmp_path / "B" / "data") == before
    assert client_b.post(f"/data-migration/import/{token}").status_code == 200


# ---- 8 · 取消 -----------------------------------------------------------------------------------------------------


def test_cancelling_before_the_second_step_clears_the_staging_and_changes_nothing(
    home_a: dict[str, Any], tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """判据 8：选了文件、看了摘要，点「取消」：暂存清掉，data 不变；再拿那个编号导入回 404。"""
    payload = _export(home_a["client"])
    data_b = _home(monkeypatch, tmp_path / "B")
    _book(data_b / "原有.navelstar", "原有")
    before = _tree_digest(tmp_path / "B")
    client_b = TestClient(create_app())
    staged = client_b.post("/data-migration/import", content=payload)
    assert staged.status_code == 200
    token = staged.json()["token"]
    assert (data_b / "tmp" / f"migration-{token}").is_dir()
    assert client_b.delete(f"/data-migration/import/{token}").json() == {"cancelled": True}
    assert not (data_b / "tmp" / f"migration-{token}").exists()
    assert _tree_digest(tmp_path / "B") == before
    gone = client_b.post(f"/data-migration/import/{token}")
    assert gone.status_code == 404
    assert gone.json() == {"error": "migration_not_found", "detail": migration.NOT_STAGED}


def test_choosing_another_file_drops_the_first_staging(home_a: dict[str, Any]) -> None:
    payload = _export(home_a["client"])
    client = home_a["client"]
    first = client.post("/data-migration/import", content=payload).json()["token"]
    second = client.post("/data-migration/import", content=payload).json()["token"]
    assert first != second
    assert client.post(f"/data-migration/import/{first}").status_code == 404
    assert client.delete(f"/data-migration/import/{second}").status_code == 200


def test_a_staging_left_too_long_is_gone(home_a: dict[str, Any], monkeypatch: pytest.MonkeyPatch) -> None:
    client = home_a["client"]
    token = client.post("/data-migration/import", content=_export(client)).json()["token"]
    monkeypatch.setattr(migration, "STAGING_TTL_SECONDS", -1)
    assert client.post(f"/data-migration/import/{token}").status_code == 404
    assert not (home_a["data"] / "tmp" / f"migration-{token}").exists()


# ---- 别的口径 -------------------------------------------------------------------------------------------------------


def test_adopted_settings_keep_this_side_s_works_root_and_forget_a_last_book_that_did_not_come(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """设置用文件里的；作品文件夹留这边的、代次写导入时的；`lastPackage` 指的那本导入后不在就去掉。"""
    from backend.settings import adopt_imported_settings

    _home(monkeypatch, tmp_path / "B")
    shelf = tmp_path / "B" / "书架"
    shelf.mkdir()
    save_works_root(str(shelf))
    incoming = {"version": 3, "profiles": [{"id": "p", "name": "文件里的"}], "worksRoot": "/别处", "packageGeneration": 99,
                "lastPackage": "没带来.navelstar", "liveModeEnabled": False}
    adopt_imported_settings(incoming, 5, {"在.navelstar"})
    settings = user_settings()
    assert settings["worksRoot"] == str(shelf)
    assert settings["packageGeneration"] == 5
    assert "lastPackage" not in settings
    assert settings["profiles"] == [{"id": "p", "name": "文件里的"}]
    assert settings["liveModeEnabled"] is False
    adopt_imported_settings({**incoming, "lastPackage": "在.navelstar"}, 6, {"在.navelstar"})
    assert user_settings()["lastPackage"] == "在.navelstar"


def test_a_specified_works_root_that_is_gone_refuses_export_and_import_before_touching_anything(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """同 `POST /packages` 的 `works_root_missing`：设置里填的作品文件夹不在，不导出、不收文件。"""
    data = _home(monkeypatch, tmp_path / "A")
    gone = tmp_path / "已经不在"
    save_works_root(str(gone))
    before = _tree_digest(tmp_path / "A")
    client = TestClient(create_app())
    for response in (client.get("/data-migration/export"), client.post("/data-migration/import", content=b"x")):
        assert response.status_code == 409
        assert response.json()["error"] == "works_root_missing"
        assert str(gone) in response.json()["detail"]
    assert _tree_digest(tmp_path / "A") == before
    assert not gone.exists()
    assert not (data / "tmp").exists()


def test_only_one_export_or_import_runs_at_a_time(home_a: dict[str, Any]) -> None:
    client = home_a["client"]
    held = threading.Event()
    release = threading.Event()

    def hold() -> None:
        with migration.one_at_a_time():
            held.set()
            release.wait(10)

    worker = threading.Thread(target=hold)
    worker.start()
    try:
        assert held.wait(10)
        for response in (client.get("/data-migration/export"), client.post("/data-migration/import", content=b"x")):
            assert response.status_code == 409
            assert response.json() == {"error": "migration_busy", "detail": migration.BUSY}
    finally:
        release.set()
        worker.join()
    assert client.get("/data-migration/export").status_code == 200


def test_a_backup_that_cannot_be_written_stops_the_import_before_anything_moves(
    home_a: dict[str, Any], tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    payload = _export(home_a["client"])
    data_b = _home(monkeypatch, tmp_path / "B")
    _book(data_b / "乙.navelstar", "B 的乙")
    client_b = TestClient(create_app())
    token = client_b.post("/data-migration/import", content=payload).json()["token"]
    before = _tree_digest(tmp_path / "B" / "data")
    monkeypatch.setattr(migration, "_verify", lambda archive, scratch: (_ for _ in ()).throw(OSError("磁盘满了")))
    refused = client_b.post(f"/data-migration/import/{token}")
    assert refused.status_code == 500
    assert refused.json()["error"] == "backup_failed"
    assert _tree_digest(tmp_path / "B" / "data") == before
    assert not list((data_b / "迁移备份").glob("*"))


def test_a_failure_halfway_through_puts_everything_back(
    home_a: dict[str, Any], tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """换到一半出错：照记下的改名倒回去，书和技能都是导入前的样子，暂放处清掉；回的那句话说清备份在哪。"""
    payload = _export(home_a["client"])
    data_b = _home(monkeypatch, tmp_path / "B")
    _book(data_b / "乙.navelstar", "B 的乙")
    client_b = TestClient(create_app())
    token = client_b.post("/data-migration/import", content=payload).json()["token"]
    books_before = _tree_digest(data_b / "乙.navelstar")
    real = migration._rename
    calls = {"count": 0}

    def flaky(source: Path, target: Path) -> None:
        calls["count"] += 1
        if calls["count"] == 3:
            raise OSError("拒绝改名")
        real(source, target)

    monkeypatch.setattr(migration, "_rename", flaky)
    refused = client_b.post(f"/data-migration/import/{token}")
    assert refused.status_code == 500
    body = refused.json()
    assert body["error"] == "migration_failed"
    assert "已经全部换回导入前的样子" in body["detail"]
    assert str(data_b / "迁移备份") in body["detail"]
    assert sorted(path.name for path in data_b.glob("*.navelstar")) == ["乙.navelstar"]
    assert _tree_digest(data_b / "乙.navelstar") == books_before
    assert not list(data_b.glob(".navelstar-migration-*"))


def test_the_staging_step_writes_nothing_into_the_open_book(home_a: dict[str, Any], tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """选文件那一步不打「当天第一次改动前」的存档点（`history_write_guard` 放过 `/data-migration`）。"""
    payload = _export(home_a["client"])
    data_b = _home(monkeypatch, tmp_path / "B")
    _book(data_b / "开着.navelstar", "开着")
    client_b = TestClient(create_app())
    client_b.post("/packages/select", json={"name": "开着.navelstar"})
    before = _tree_digest(data_b / "开着.navelstar")
    token = client_b.post("/data-migration/import", content=payload).json()["token"]
    assert _tree_digest(data_b / "开着.navelstar") == before
    client_b.delete(f"/data-migration/import/{token}")


def test_the_export_is_a_temporary_file_that_is_gone_once_it_has_been_sent(home_a: dict[str, Any]) -> None:
    """导出那一份是系统临时目录里的文件（便携版里就是 data 的 tmp/），交给浏览器之后删掉。"""
    made: list[Path] = []
    real = migration.export_all

    def recording() -> tuple[Path, str]:
        artifact, filename = real()
        made.append(artifact)
        return artifact, filename

    with pytest.MonkeyPatch.context() as patch:
        patch.setattr("backend.app.export_all", recording)
        assert zipfile.is_zipfile(io.BytesIO(home_a["client"].get("/data-migration/export").content))
    assert len(made) == 1
    assert not made[0].exists()
