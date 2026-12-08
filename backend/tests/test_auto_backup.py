"""自动备份到另一个文件夹（EXP-BATCH46 第 1 条，单子 order-be-auto-backup；`backend/auto_backup.py`）。

都走真路由：`PUT /settings/backup-root`（作者在设置里填）、`PUT /chapters/{id}/text`（作者打字）、`GET /packages`（书架）、`POST /backups/run`
（「立即备份」）、`POST /packages/import`（导入作品包）。时间用拨过的钟（`auto_backup.clock`）：备份那一刻、文件名上的日子、「上次备份」都跟着它走
（conftest 把本地日历钉成 UTC）。设置目录、作品文件夹由 conftest 隔离到临时目录；这台电脑上那个档案的密钥是假的。
"""
from __future__ import annotations

import io
import json
import os
import sqlite3
import threading
import time
import zipfile
from collections.abc import Generator
from contextlib import closing
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic_ai.messages import ModelResponse, TextPart

from backend import auto_backup, autosave, package_transfer, settings
from backend.app import create_app
from backend.collab import save_round
from backend.history import list_versions
from backend.package_transfer import DEBUG_RECORD_TABLES
from backend.storage import package_updated_at, seed_package

# 12-08 凌晨一点（UTC 日历）：往后拨一两个钟头还是同一天。
T0 = datetime(2026, 12, 8, 1, 0, tzinfo=UTC).timestamp()
TODAY = "20261208"
FAKE_KEY = "sk-test-FAKE-BACKUP-KEY-5e4d3c2b1a"


@dataclass
class Clock:
    """拨过的钟 + 一道闸：后台那一份等那一笔写入的回包回来才动手（生产里是等 `AFTER_WRITE_SECONDS`，测试里不拿睡眠赌时序）。"""

    now: float = T0
    gate: threading.Event = field(default_factory=threading.Event)

    def __post_init__(self) -> None:
        self.gate.set()


@pytest.fixture(autouse=True)
def no_backup_outlives_its_test() -> Generator[None, None, None]:
    """后台那一份不许跑到下一条测试里去（下一条可能换了 `export_package`、换了设置目录）。"""
    yield
    assert auto_backup.wait_idle()
    auto_backup.forget()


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
def client(book: Path) -> TestClient:
    return TestClient(create_app(book))


@pytest.fixture
def dial(monkeypatch: pytest.MonkeyPatch) -> Generator[Clock, None, None]:
    clock = Clock()
    monkeypatch.setattr(auto_backup, "AFTER_WRITE_SECONDS", 0.0)
    monkeypatch.setattr(autosave, "AFTER_WRITE_SECONDS", 0.0)
    monkeypatch.setattr(auto_backup, "clock", lambda: clock.now)
    real = auto_backup._write_backup

    def after_the_response(package: str | Path, root: Path) -> Path:
        assert clock.gate.wait(10)
        return real(package, root)

    monkeypatch.setattr(auto_backup, "_write_backup", after_the_response)
    yield clock
    clock.gate.set()
    _settle()


def _settle() -> None:
    assert auto_backup.wait_idle() and autosave.wait_idle()


def _ok(response: Any) -> Any:
    assert response.status_code == 200, response.text
    return response.json()


def _point_at(client: TestClient, folder: Path | str) -> dict[str, Any]:
    return dict(_ok(client.put("/settings/backup-root", json={"backupRoot": str(folder)})))


def _write(client: TestClient, clock: Clock, text: str) -> None:
    clock.gate.clear()
    try:
        _ok(client.put("/chapters/c4/text", json={"text": text}))
    finally:
        clock.gate.set()
    _settle()


def _zips(folder: Path, stem: str = "巡夜录") -> dict[str, float]:
    sub = folder / stem
    return {path.name: path.stat().st_mtime for path in sorted(sub.iterdir())} if sub.is_dir() else {}


def _unzip_db(archive: Path | bytes, member: str, into: Path) -> Path:
    data = archive.read_bytes() if isinstance(archive, Path) else archive
    with zipfile.ZipFile(io.BytesIO(data)) as opened:
        target = into / member.replace("/", "_")
        target.write_bytes(opened.read(member))
    return target


def _chapter_text(db: Path, chapter: str = "c4") -> str:
    with closing(sqlite3.connect(db)) as conn:
        return str(conn.execute("SELECT text FROM chapter WHERE id=?", (chapter,)).fetchone()[0])


def _shelf(client: TestClient) -> dict[str, dict[str, Any]]:
    return {one["name"]: one["backup"] for one in _ok(client.get("/packages"))["details"]}


# —— 什么时候备 ——


def test_a_write_backs_up_and_an_hour_later_the_next_write_backs_up_again_while_no_write_backs_up_nothing(
    client: TestClient, tmp_path: Path, dial: Clock,
) -> None:
    """判据：有写入且离上一份过了一小时 → 出一份；一小时之内再写不出；只读不写（过了一小时也）不出；同一天第二份覆盖第一份。
    变异点：不看间隔（每写一笔都备）；读的时候也备；文件名带时刻（同一天多份）。"""
    folder = tmp_path / "backup"
    folder.mkdir()
    assert _point_at(client, folder)["exists"] is True
    _settle()
    assert _zips(folder) == {}  # 设好文件夹本身不算一笔写入

    _write(client, dial, "第一笔。")
    assert _zips(folder) == {f"巡夜录-{TODAY}.zip": T0}
    zip_path = folder / "巡夜录" / f"巡夜录-{TODAY}.zip"
    assert _chapter_text(_unzip_db(zip_path, "work.sqlite3", tmp_path)) == "第一笔。"

    dial.now = T0 + 600
    _write(client, dial, "第二笔。")
    assert _zips(folder) == {f"巡夜录-{TODAY}.zip": T0}

    dial.now = T0 + 7200
    for _ in range(3):
        _ok(client.get("/work"))
        _ok(client.get("/packages"))
        _ok(client.get("/settings/backup-root"))
    _settle()
    assert _zips(folder) == {f"巡夜录-{TODAY}.zip": T0}

    _write(client, dial, "第三笔。")
    assert _zips(folder) == {f"巡夜录-{TODAY}.zip": T0 + 7200}
    assert _chapter_text(_unzip_db(zip_path, "work.sqlite3", tmp_path)) == "第三笔。"


def test_after_a_restart_the_hour_still_counts_from_the_last_zip_in_the_folder(client: TestClient, tmp_path: Path, dial: Clock) -> None:
    """判据：后端重启以后（内存里「下次什么时候再看」没了，`forget` 就是这一下）一小时照样从备份文件夹里最新那一份算：不到一小时不备，
    过了一小时备。变异点：只靠内存记的那个时间、不看文件夹（重启后第一笔写入就再备一份）。"""
    folder = tmp_path / "backup"
    folder.mkdir()
    _point_at(client, folder)
    _write(client, dial, "重启前。")
    assert _zips(folder) == {f"巡夜录-{TODAY}.zip": T0}

    auto_backup.forget()
    dial.now = T0 + 1200
    _write(client, dial, "重启后二十分钟。")
    assert _zips(folder) == {f"巡夜录-{TODAY}.zip": T0}

    auto_backup.forget()
    dial.now = T0 + 3700
    _write(client, dial, "重启后过了一小时。")
    assert _zips(folder) == {f"巡夜录-{TODAY}.zip": T0 + 3700}


def test_the_next_day_starts_a_second_file(client: TestClient, tmp_path: Path, dial: Clock) -> None:
    """判据：隔天的那一份另起一个文件，前一天的留着。"""
    folder = tmp_path / "backup"
    folder.mkdir()
    _point_at(client, folder)
    _write(client, dial, "头一天。")
    dial.now = T0 + 86_400
    _write(client, dial, "第二天。")
    assert _zips(folder) == {f"巡夜录-{TODAY}.zip": T0, "巡夜录-20261209.zip": T0 + 86_400}


# —— 留几份 ——


def test_old_backups_thin_out_to_seven_days_then_one_a_week_for_eight_weeks_and_other_files_stay(tmp_path: Path) -> None:
    """判据：最近 7 天每天一份；更早的按周（周一到周日）留最新那一份、留 8 周；更老的删；认不得的文件名一个不碰。
    今天 2026-12-08 是周二：12-02～12-08 是那 7 天；再往前每周留的是 12-01（11-30 那一周里最新的）、11-29、11-22、11-15、11-08、11-01、
    10-25、10-18。变异点：天数 / 周数差一；按滑动的 7 天分桶（每天都把前一天的周备份删掉）；不认文件名就删。"""
    folder = tmp_path / "巡夜录"
    folder.mkdir()
    today = date(2026, 12, 8)
    for back in range(130):
        (folder / f"巡夜录-{today - timedelta(days=back):%Y%m%d}.zip").write_bytes(b"zip")
    strangers = ["说明.txt", "巡夜录-2026.zip", "巡夜录-20261208.zip.bak", "巡夜录续-20250101.zip", "巡夜录-20261301.zip"]
    for name in strangers:
        (folder / name).write_bytes(b"not ours")
    (folder / "巡夜录-20261130.zip.tmp").write_bytes(b"half")

    removed = auto_backup.prune(folder, "巡夜录", today)

    daily = [f"巡夜录-202612{day:02d}.zip" for day in range(2, 9)]
    weekly = [f"巡夜录-{day}.zip" for day in ("20261201", "20261129", "20261122", "20261115", "20261108", "20261101", "20261025", "20261018")]
    assert sorted(path.name for path in folder.iterdir()) == sorted([*daily, *weekly, *strangers])
    assert len(removed) == 130 - 15 + 1


def test_weekly_copies_are_counted_not_dated_so_a_long_break_keeps_the_last_ones(tmp_path: Path) -> None:
    """判据：停写一段时间再回来，备份按「最近 8 周里有的那几份」留，不是按日子把两个月前的一律删掉（停写前最后那几份正是要留的）。"""
    folder = tmp_path / "巡夜录"
    folder.mkdir()
    today = date(2026, 12, 8)
    old = [today - timedelta(days=200 + 7 * week) for week in range(10)]
    for day in old:
        (folder / f"巡夜录-{day:%Y%m%d}.zip").write_bytes(b"zip")
    auto_backup.prune(folder, "巡夜录", today)
    assert sorted(path.name for path in folder.iterdir()) == sorted(f"巡夜录-{day:%Y%m%d}.zip" for day in old[:8])


def test_a_backup_through_the_product_path_prunes_only_its_own_files(client: TestClient, tmp_path: Path, dial: Clock) -> None:
    """判据：真走一遍写入 → 备份，保留那几档在产品路径上生效：多出来的旧周备份删了，上次没写完的 `.tmp` 删了，别的文件原样。"""
    folder = tmp_path / "backup"
    sub = folder / "巡夜录"
    sub.mkdir(parents=True)
    weekly = [date(2026, 12, 1) - timedelta(days=7 * week) for week in range(10)]
    for day in weekly:
        made = sub / f"巡夜录-{day:%Y%m%d}.zip"
        made.write_bytes(b"zip")
        # 修改时间就是那一天（「上次备份」从它推，造成「现在」就成了刚备过）。
        stamp = datetime(day.year, day.month, day.day, 12, tzinfo=UTC).timestamp()
        os.utime(made, (stamp, stamp))
    (sub / "巡夜录-20261207.zip.tmp").write_bytes(b"half")
    (sub / "作者自己放的.txt").write_bytes(b"mine")
    (folder / "别的东西.zip").write_bytes(b"mine")
    _point_at(client, folder)

    _write(client, dial, "一笔。")

    assert sorted(_zips(folder)) == sorted([f"巡夜录-{TODAY}.zip", "作者自己放的.txt", *(f"巡夜录-{day:%Y%m%d}.zip" for day in weekly[:8])])
    assert (folder / "别的东西.zip").read_bytes() == b"mine"


# —— 备份文件夹不在 / 没设 ——


def test_a_missing_backup_folder_does_not_stop_the_write_and_the_shelf_says_so(client: TestClient, book: Path, tmp_path: Path,
                                                                              dial: Clock) -> None:
    """判据：备份文件夹不在时写入照常成功、书架上那一行回「找不到」、不替作者建出这个文件夹；「立即备份」拒，说找不到。
    变异点：不在就建；不在照样回「还没备份过」。"""
    gone = tmp_path / "unplugged" / "backup"
    assert _point_at(client, gone) == {"backupRoot": str(gone), "effective": str(gone.resolve()), "exists": False}
    _write(client, dial, "盘没插也照写。")
    assert _ok(client.get("/work"))["chapters"]
    assert _chapter_text(book / "work.sqlite3") == "盘没插也照写。"
    assert _shelf(client) == {"巡夜录.navelstar": {"state": "missing", "at": None}}
    refused = client.post("/backups/run")
    assert refused.status_code == 409 and refused.json()["error"] == "backup_root_missing"
    assert "找不到" in refused.json()["detail"]
    assert not gone.exists() and not gone.parent.exists()


def test_with_no_backup_folder_nothing_is_backed_up_and_the_button_refuses(client: TestClient, tmp_path: Path, dial: Clock) -> None:
    """判据：没设备份文件夹：写入不备份、书架上不画那一行（`off`）、「立即备份」拒（`backup_root_unset`）。"""
    assert _ok(client.get("/settings/backup-root")) == {"backupRoot": "", "effective": "", "exists": False}
    _write(client, dial, "没设文件夹。")
    assert _shelf(client) == {"巡夜录.navelstar": {"state": "off", "at": None}}
    refused = client.post("/backups/run")
    assert refused.status_code == 409 and refused.json()["error"] == "backup_root_unset"


def test_with_no_backup_folder_a_write_starts_no_thread(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    """判据：没设备份文件夹时，写入一个后台线程都不起（设置在写入那一刻读，线程不会过一会儿自己去读一份可能已经换掉的设置）。
    变异点：先起线程、到线程里再读设置。"""
    started: list[tuple[Any, ...]] = []
    monkeypatch.setattr(auto_backup, "_background", lambda *args: started.append(args))
    for text in ("一笔。", "两笔。"):
        _ok(client.put("/chapters/c4/text", json={"text": text}))
    assert auto_backup.wait_idle() and started == []


def test_the_setting_takes_a_full_path_and_blank_turns_it_off(client: TestClient, tmp_path: Path) -> None:
    """判据：同作品文件夹那一格的口径：相对路径 400、`~` 展开、清空就关掉；存的是这台电脑的设置，不进书。"""
    bad = client.put("/settings/backup-root", json={"backupRoot": "相对/路径"})
    assert bad.status_code == 400
    home = Path(os.environ["HOME"])
    assert _point_at(client, "~/网盘/书")["effective"] == str((home / "网盘" / "书").resolve())
    assert settings.user_settings()["backupRoot"] == "~/网盘/书"
    assert _point_at(client, "  ") == {"backupRoot": "", "effective": "", "exists": False}
    assert "backupRoot" not in settings.user_settings()


def test_data_migration_keeps_this_machines_backup_folder(tmp_path: Path) -> None:
    """判据：备份文件夹算本机那几格：数据迁移导出时去掉，导入时留这边原来那一条（同作品文件夹）。"""
    assert "backupRoot" in settings.LOCAL_SETTINGS_KEYS
    settings.save_backup_root("/Volumes/这边的备份盘")
    settings.adopt_imported_settings({"version": 3, "profiles": [], "backupRoot": "/Volumes/那边的盘"}, 2, set())
    assert settings.user_settings()["backupRoot"] == "/Volumes/这边的备份盘"


# —— 书架那一行 ——


def test_the_shelf_says_when_each_book_was_last_backed_up(client: TestClient, works: Path, tmp_path: Path, dial: Clock) -> None:
    """判据：「立即备份」把书架上每一本都备一次（不看有没有写入），回每一本成没成；之后新建的那本是「还没备份过」。备份子文件夹用包名。"""
    folder = tmp_path / "backup"
    folder.mkdir()
    _ok(client.post("/packages", json={"name": "夜航船"}))
    _ok(client.patch(f"/work?package={works / '夜航船.navelstar'}", json={"title": "巡夜录"}))  # 两本书名一样，包名不一样
    _point_at(client, folder)
    assert _shelf(client) == {name: {"state": "never", "at": None} for name in ("巡夜录.navelstar", "夜航船.navelstar")}

    ran = _ok(client.post("/backups/run"))

    assert ran == {"results": [
        {"name": "夜航船.navelstar", "title": "巡夜录", "ok": True, "reason": None},
        {"name": "巡夜录.navelstar", "title": "巡夜录", "ok": True, "reason": None},
    ]}
    assert sorted(path.name for path in folder.iterdir()) == ["夜航船", "巡夜录"]
    at = datetime.fromtimestamp(T0, UTC).isoformat(timespec="seconds").replace("+00:00", "Z")
    _ok(client.post("/packages", json={"name": "新书"}))
    assert _shelf(client) == {
        "巡夜录.navelstar": {"state": "done", "at": at},
        "夜航船.navelstar": {"state": "done", "at": at},
        "新书.navelstar": {"state": "never", "at": None},
    }


def test_one_book_failing_does_not_stop_the_others(client: TestClient, works: Path, tmp_path: Path) -> None:
    """判据：一本打不开，别的照备，回包照实说哪本没成、为什么（不带书里的字）。"""
    folder = tmp_path / "backup"
    folder.mkdir()
    (works / "坏书.navelstar").mkdir()
    _point_at(client, folder)
    ran = _ok(client.post("/backups/run"))["results"]
    assert [(one["name"], one["ok"]) for one in ran] == [("坏书.navelstar", False), ("巡夜录.navelstar", True)]
    assert ran[0]["reason"] == "这本书打不开。"


# —— 立即备份、记上次备份时间都不算书的写入 ——


def test_backing_up_and_reading_the_backup_state_do_not_touch_the_book(client: TestClient, book: Path, tmp_path: Path,
                                                                       dial: Clock, monkeypatch: pytest.MonkeyPatch) -> None:
    """判据：「立即备份」、设备份文件夹、书架读「上次备份」都不碰书：不打「当天第一次改动前」的存档点、不触发每小时自动保存、不再走一次备份，
    `work.sqlite3`（和 `-wal`）的修改时间不变，书架上「x 天前改过」不变。变异点：`/backups/run` 标成打点（`takes_history_point`；~~不在 `history_write_guard` 的跳过名单里~~）。"""
    folder = tmp_path / "backup"
    folder.mkdir()
    _settle()
    before_versions = list_versions(book)
    files = [book / "work.sqlite3", book / "work.sqlite3-wal"]
    before_mtimes = {path.name: path.stat().st_mtime_ns for path in files if path.exists()}
    before_updated = package_updated_at(book)
    started: list[str] = []
    real_after_write = auto_backup.after_write

    def seen(package: str | Path) -> None:
        started.append(str(package))
        real_after_write(package)

    dial.now = T0 + 86_400 * 30
    monkeypatch.setattr(auto_backup, "after_write", seen)
    _point_at(client, folder)
    _ok(client.post("/backups/run"))
    _ok(client.get("/packages"))
    _ok(client.post("/backups/run"))
    _settle()

    assert started == []
    assert list_versions(book) == before_versions
    assert {path.name: path.stat().st_mtime_ns for path in files if path.exists()} == before_mtimes
    assert package_updated_at(book) == before_updated
    assert _zips(folder) == {"巡夜录-20270107.zip": T0 + 86_400 * 30}


# —— 备成什么 ——


def test_the_backup_imports_back_as_the_same_book_and_conversations_without_history_or_keys(client: TestClient, book: Path,
                                                                                            works: Path, tmp_path: Path) -> None:
    """判据：拿备份出来的 zip 走「导入作品包」，导回来的书和协作对话与原书逐表行数一致、正文逐字一致（删掉还能拿回的对话也在）；zip 里没有
    settings.json、没有模型设置、没有历史版本、没有任何 Key。变异点：不带协作对话；带上历史；带上模型设置；只带显示中的对话。"""
    for thread, round_id, words in (("m", "m1", "第一轮"), ("m", "m2", "第二轮"), ("gone", "g1", "整条删掉的那一条")):
        save_round(book, thread_id=thread, round_id=round_id, focus={"kind": "chapter", "id": "c3"}, user_message=words,
                   context_text=f"{words}的上下文", messages=[ModelResponse(parts=[TextPart(f"{words}的回答")])], tool_calls=[])
    assert client.delete("/agent/threads/gone").status_code == 200
    _ok(client.put("/chapters/c4/text", json={"text": "导回来要一字不差。\n\n第二段。"}))
    settings.write_provider("http://relay.invalid/v1", FAKE_KEY, ["m-one"], "p1", name="甲")
    (book / "settings.json").write_text(json.dumps({"note": FAKE_KEY}), encoding="utf-8")
    _ok(client.post("/history", json={"label": "动笔前", "source": "manual"}))
    _settle()
    folder = tmp_path / "backup"
    folder.mkdir()
    _point_at(client, folder)
    _ok(client.post("/backups/run"))
    [zip_path] = (folder / "巡夜录").glob("*.zip")
    payload = zip_path.read_bytes()

    with zipfile.ZipFile(io.BytesIO(payload)) as archive:
        names = archive.namelist()
        assert "work.sqlite3" in names and "collab.sqlite3" in names
        assert not [name for name in names if name.endswith(".json")]
        assert not [name for name in names if name.startswith("history/")]
        assert all(FAKE_KEY.encode() not in archive.read(name) for name in names)

    _ok(client.post("/packages", json={"name": "导回来"}))
    restored = works / "导回来.navelstar"
    _ok(client.post(f"/packages/import?package={restored}", content=payload))

    def counts(db: Path, skip: tuple[str, ...] = ()) -> dict[str, int]:
        with closing(sqlite3.connect(db)) as conn:
            tables = [row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")]
            return {table: conn.execute(f'SELECT COUNT(*) FROM "{table}"').fetchone()[0] for table in tables if table not in skip}

    def texts(db: Path) -> list[tuple[str, str]]:
        with closing(sqlite3.connect(db)) as conn:
            return [(str(row[0]), str(row[1])) for row in conn.execute("SELECT id, text FROM chapter ORDER BY id")]

    assert counts(restored / "work.sqlite3") == counts(book / "work.sqlite3")
    original_collab = counts(book / "collab.sqlite3", DEBUG_RECORD_TABLES)
    assert counts(restored / "collab.sqlite3", DEBUG_RECORD_TABLES) == original_collab
    assert original_collab["thread"] >= 2
    assert texts(restored / "work.sqlite3") == texts(book / "work.sqlite3")
    assert ("c4", "导回来要一字不差。\n\n第二段。") in texts(restored / "work.sqlite3")


# —— 不挡写入、不丢字、一本只跑一份 ——


def test_backing_up_does_not_hold_up_the_write(client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """判据：备份那一份的时候，触发它的那一笔 PUT 不被挡住（量那一笔的时长）。变异点：在 PUT 里同步备份。"""
    folder = tmp_path / "backup"
    folder.mkdir()
    _point_at(client, folder)
    real = auto_backup.export_package
    started: list[float] = []

    def slow(*args: Any, **kwargs: Any) -> Path:
        started.append(time.monotonic())
        time.sleep(1.5)
        return real(*args, **kwargs)

    monkeypatch.setattr(auto_backup, "export_package", slow)
    monkeypatch.setattr(auto_backup, "AFTER_WRITE_SECONDS", 0.0)
    began = time.monotonic()
    _ok(client.put("/chapters/c4/text", json={"text": "这一笔不等备份。"}))
    took = time.monotonic() - began
    assert took < 1.0, took
    _settle()
    assert len(started) == 1 and len(_zips(folder)) == 1


def test_typing_on_while_a_backup_is_running_loses_nothing(client: TestClient, book: Path, tmp_path: Path,
                                                         monkeypatch: pytest.MonkeyPatch) -> None:
    """判据：备份进行到一半（书已经拍下来、协作库还没拍）作者接着打字：每一笔都成功，书里是最后那一笔；备份里是拍下那一刻完整的一版。
    变异点：备份拍书时拿着书的写锁（接着打的那几笔被挡下）。"""
    folder = tmp_path / "backup"
    folder.mkdir()
    _point_at(client, folder)
    monkeypatch.setattr(auto_backup, "AFTER_WRITE_SECONDS", 0.0)
    real = package_transfer._vacuum_into
    shot = threading.Event()
    release = threading.Event()

    def held(source: Path, destination: Path) -> None:
        real(source, destination)
        if source.name == "work.sqlite3":
            shot.set()
            assert release.wait(20)

    monkeypatch.setattr(package_transfer, "_vacuum_into", held)
    before = _chapter_text(book / "work.sqlite3")
    _ok(client.put("/chapters/c4/text", json={"text": "开头。"}))
    assert shot.wait(10)
    typed = ""
    try:
        for step in range(5):
            typed = f"开头。接着打第{step + 1}句。"
            began = time.monotonic()
            _ok(client.put("/chapters/c4/text", json={"text": typed}))
            assert time.monotonic() - began < 2.0
    finally:
        release.set()
    _settle()
    assert next(one for one in _ok(client.get("/work"))["chapters"] if one["id"] == "c4")["text"] == typed
    assert _chapter_text(book / "work.sqlite3") == typed
    [zip_path] = (folder / "巡夜录").glob("*.zip")
    assert _chapter_text(_unzip_db(zip_path, "work.sqlite3", tmp_path)) in {before, "开头。"}


def test_one_book_is_backed_up_by_one_thread_at_a_time(client: TestClient, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """判据：后台那一份还在备时点「立即备份」：同一本书不会两份同时打包（后一份等前一份备完）。变异点：不拿这本书的锁。"""
    folder = tmp_path / "backup"
    folder.mkdir()
    _point_at(client, folder)
    monkeypatch.setattr(auto_backup, "AFTER_WRITE_SECONDS", 0.0)
    real = auto_backup.export_package
    inside = 0
    most = 0
    entered = threading.Event()
    guard = threading.Lock()

    def counted(*args: Any, **kwargs: Any) -> Path:
        nonlocal inside, most
        with guard:
            inside += 1
            most = max(most, inside)
        entered.set()
        try:
            time.sleep(0.8)
            return real(*args, **kwargs)
        finally:
            with guard:
                inside -= 1

    monkeypatch.setattr(auto_backup, "export_package", counted)
    _ok(client.put("/chapters/c4/text", json={"text": "后台备着。"}))
    assert entered.wait(10)
    ran = _ok(client.post("/backups/run"))
    _settle()
    assert [one["ok"] for one in ran["results"]] == [True]
    assert most == 1


def test_the_routes_are_described(client: TestClient) -> None:
    """判据：三条路由和书架那一格在 OpenAPI 里（前端的类型从这里生成）。"""
    spec = client.get("/openapi.json").json()
    schemas = spec["components"]["schemas"]
    assert set(schemas["BackupRootResponse"]["properties"]) == {"backupRoot", "effective", "exists"}
    assert set(schemas["BackupStatus"]["properties"]) == {"state", "at"}
    assert schemas["BackupStatus"]["properties"]["state"]["enum"] == ["off", "missing", "never", "done"]
    assert "backup" in schemas["PackageDetail"]["properties"]
    assert set(schemas["BackupRunItem"]["properties"]) == {"name", "title", "ok", "reason"}
    for method, path in (("get", "/settings/backup-root"), ("put", "/settings/backup-root"), ("post", "/backups/run")):
        assert method in spec["paths"][path]

