"""自动备份到另一个文件夹（EXP-BATCH46 第 1 条，单子 order-be-auto-backup；BACKUP2 改成按内容比对；`backend/auto_backup.py`）。

都走真路由：`PUT /settings/backup-root`（作者在设置里填）、`PUT /chapters/{id}/text`（作者打字）、`POST /change-items/adopt`（采纳提议）、
MCP 的工具（外面的 AI 工具）、`GET /packages`（书架）、`POST /backups/run`（「立即备份」）、`POST /packages/import`（导入作品包）。
时间用拨过的钟（`auto_backup.clock`）：备份那一刻、文件名上的日子、「上次备份」、停笔多久都跟着它走（conftest 把本地日历钉成 UTC）；
后台那一眼（`Watcher.tick`）由测试直接调，不真等 30 秒。关程序那几条起真的 uvicorn（便携版启动器的线程、终端里的子进程）。
设置目录、作品文件夹由 conftest 隔离到临时目录；这台电脑上那个档案的密钥是假的。
"""
from __future__ import annotations

import io
import json
import os
import signal
import site
import socket
import sqlite3
import subprocess
import sys
import threading
import time
import zipfile
from collections.abc import Generator
from contextlib import closing
from dataclasses import dataclass
from datetime import UTC, date, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi import FastAPI
from fastapi.testclient import TestClient
from pydantic_ai.messages import ModelResponse, TextPart

from backend import agent_tools, auto_backup, autosave, package_transfer, settings
from backend.app import create_app
from backend.collab import save_round
from backend.history import list_versions
from backend.package_transfer import DEBUG_RECORD_TABLES
from backend.page_key import DEV_ENV, HEADER, WRITE_HEADER
from backend.storage import package_updated_at, seed_package

# 12-08 凌晨一点（UTC 日历）：往后拨一两个钟头还是同一天。
T0 = datetime(2026, 12, 8, 1, 0, tzinfo=UTC).timestamp()
TODAY = "20261208"
FAKE_KEY = "sk-test-FAKE-BACKUP-KEY-5e4d3c2b1a"
REPO = Path(__file__).resolve().parents[2]


@dataclass
class Clock:
    now: float = T0


@pytest.fixture(autouse=True)
def no_backup_outlives_its_test() -> Generator[None, None, None]:
    """后台那一份不许跑到下一条测试里去（下一条可能换了 `export_package`、换了设置目录）。"""
    auto_backup.forget()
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
    _settle()


def _settle() -> None:
    assert auto_backup.wait_idle() and autosave.wait_idle()


def _ok(response: Any) -> Any:
    assert response.status_code == 200, response.text
    return response.json()


def _point_at(client: TestClient, folder: Path | str) -> dict[str, Any]:
    return dict(_ok(client.put("/settings/backup-root", json={"backupRoot": str(folder)})))


def _look(app: FastAPI) -> None:
    """后台那一眼（生产里每 30 秒一次）。"""
    app.state.backups.tick(app.state.default_package)
    _settle()


def _write(client: TestClient, text: str, chapter: str = "c4") -> None:
    _ok(client.put(f"/chapters/{chapter}/text", json={"text": text}))
    _settle()


def _zips(folder: Path, stem: str = "巡夜录") -> dict[str, float]:
    sub = folder / stem
    return {path.name: path.stat().st_mtime for path in sorted(sub.iterdir())} if sub.is_dir() else {}


def _unzip_db(archive: Path | bytes, member: str, into: Path) -> Path:
    data = archive.read_bytes() if isinstance(archive, Path) else archive
    with zipfile.ZipFile(io.BytesIO(data)) as opened:
        target = into / f"{len(list(into.iterdir()))}-{member.replace('/', '_')}"
        target.write_bytes(opened.read(member))
    return target


def _chapter_text(db: Path, chapter: str = "c4") -> str:
    with closing(sqlite3.connect(db)) as conn:
        return str(conn.execute("SELECT text FROM chapter WHERE id=?", (chapter,)).fetchone()[0])


def _backed_text(folder: Path, tmp_path: Path, stem: str = "巡夜录", day: str = TODAY) -> str:
    scratch = tmp_path / "unzipped"
    scratch.mkdir(exist_ok=True)
    return _chapter_text(_unzip_db(folder / stem / f"{stem}-{day}.zip", "work.sqlite3", scratch))


def _newest_text(folder: Path, tmp_path: Path, stem: str = "巡夜录") -> str | None:
    """最新那一份备份里的字；一份都没有 → None。给起真进程的那两条用：子进程按这台机器的日历起文件名，conftest 钉的 UTC 管不到它
    （~~按 UTC 的日子找文件~~：东八区 0 点到 8 点跑必红，12-23 门槛红过）。文件名上的日子由上面拨钟的那些条管。"""
    made = sorted((folder / stem).glob(f"{stem}-*.zip"), key=lambda path: path.stat().st_mtime)
    if not made:
        return None
    scratch = tmp_path / "unzipped"
    scratch.mkdir(exist_ok=True)
    return _chapter_text(_unzip_db(made[-1], "work.sqlite3", scratch))


def _shelf(client: TestClient) -> dict[str, dict[str, Any]]:
    return {one["name"]: one["backup"] for one in _ok(client.get("/packages"))["details"]}


def _status(state: str, at: float | None = None, failure: str | None = None, failed_at: str | None = None) -> dict[str, Any]:
    return {"state": state, "at": _iso(at) if at is not None else None, "failure": failure, "failedAt": failed_at}


def _iso(moment: float) -> str:
    return datetime.fromtimestamp(moment, UTC).isoformat(timespec="seconds").replace("+00:00", "Z")


# —— 什么时候备：看内容有没有变 ——


def test_a_session_of_55_minutes_is_backed_up_ten_minutes_after_the_last_word(
    app: FastAPI, client: TestClient, tmp_path: Path, dial: Clock,
) -> None:
    """判据 ①：写第一句 → 备份 → 再写 55 分钟的字（每 5 分钟一笔，后台照常每隔一会儿看一眼）→ 停 10 分钟 → 最新备份里有最后一句。
    写的那 55 分钟里不多备（不到一小时）。变异点：~~只在写入那一刻看间隔~~（停笔以后再也不备）；停笔的那 10 分钟从上一份备份算、不从最后一笔算。"""
    folder = tmp_path / "backup"
    folder.mkdir()
    _point_at(client, folder)
    _write(client, "20:00 第一句。")
    _look(app)
    assert _zips(folder) == {f"巡夜录-{TODAY}.zip": T0}
    for minute in range(5, 56, 5):
        dial.now = T0 + minute * 60
        _write(client, f"写了 {minute} 分钟。")
        _look(app)
        dial.now += 150
        _look(app)
    assert _zips(folder) == {f"巡夜录-{TODAY}.zip": T0}
    assert _backed_text(folder, tmp_path) == "20:00 第一句。"

    for second in range(30, 601, 30):
        dial.now = T0 + 55 * 60 + second
        _look(app)
    assert _backed_text(folder, tmp_path) == "写了 55 分钟。"


def test_stopping_for_ten_minutes_backs_up_before_the_hour_is_up(app: FastAPI, client: TestClient, tmp_path: Path, dial: Clock) -> None:
    """判据：停笔 10 分钟就补，不等满一小时：写 20 分钟、停 9 分 50 秒还不备，满 10 分钟备，里面是最后一句。
    变异点：只认满一小时；停笔从上一份备份算；没有 `touch`、只靠后台看见变化（这一条每一笔后都看一眼，两样都覆盖）。"""
    folder = tmp_path / "backup"
    folder.mkdir()
    _point_at(client, folder)
    _write(client, "第一句。")
    _look(app)
    for minute in range(2, 21, 2):
        dial.now = T0 + minute * 60
        _write(client, f"第 {minute} 分钟。")
        _look(app)
    dial.now = T0 + 20 * 60 + 590
    _look(app)
    assert _zips(folder) == {f"巡夜录-{TODAY}.zip": T0}
    dial.now = T0 + 20 * 60 + 600
    _look(app)
    assert _zips(folder) == {f"巡夜录-{TODAY}.zip": T0 + 20 * 60 + 600}
    assert _backed_text(folder, tmp_path) == "第 20 分钟。"


def test_writing_on_without_a_break_backs_up_again_once_an_hour(app: FastAPI, client: TestClient, tmp_path: Path, dial: Clock) -> None:
    """判据：一直在写（没停过 10 分钟）：离上一份满一小时再备一份。变异点：一直写就一直不备（只认停笔）。"""
    folder = tmp_path / "backup"
    folder.mkdir()
    _point_at(client, folder)
    _write(client, "第一句。")
    _look(app)
    for minute in range(3, 64, 3):
        dial.now = T0 + minute * 60
        _write(client, f"第 {minute} 分钟。")
        _look(app)
        if minute < 60:
            assert _zips(folder) == {f"巡夜录-{TODAY}.zip": T0}
    assert _zips(folder) == {f"巡夜录-{TODAY}.zip": T0 + 60 * 60}
    assert _backed_text(folder, tmp_path) == "第 60 分钟。"


def test_adopting_one_proposal_and_nothing_else_is_backed_up(app: FastAPI, client: TestClient, book: Path, tmp_path: Path,
                                                            dial: Clock) -> None:
    """判据 ②：只采纳一条提议（`POST /change-items/adopt`，这条路不经过 `history_write_guard`），停 10 分钟，备份里有它。
    变异点：只在 `history_write_guard` 那一处看（采纳一笔都不触发）。"""
    folder = tmp_path / "backup"
    folder.mkdir()
    _point_at(client, folder)
    _look(app)
    assert _zips(folder) == {f"巡夜录-{TODAY}.zip": T0}
    save_round(book, thread_id="t", round_id="r1", focus={"kind": "chapter", "id": "c4"}, user_message="删掉那个时间点",
               context_text="x", messages=[], tool_calls=[])
    item = agent_tools.propose_time_point_remove(str(book), "t", "r1", "t0", "不要了")["item"]["id"]
    dial.now = T0 + 120
    _look(app)  # 提议记进协作库：内容变了，从这一刻算停笔
    dial.now = T0 + 300
    assert _ok(client.post("/change-items/adopt", json={"itemIds": [item]}))["results"][0]["outcome"] == "adopted"
    _look(app)
    dial.now = T0 + 300 + 600
    _look(app)
    assert _zips(folder) == {f"巡夜录-{TODAY}.zip": T0 + 900}
    scratch = tmp_path / "unzipped"
    scratch.mkdir()
    with closing(sqlite3.connect(_unzip_db(folder / "巡夜录" / f"巡夜录-{TODAY}.zip", "work.sqlite3", scratch))) as conn:
        assert conn.execute("SELECT COUNT(*) FROM time_node WHERE id='t0'").fetchone()[0] == 0


def test_a_change_to_the_book_by_a_path_that_skips_the_write_guard_is_backed_up(app: FastAPI, client: TestClient, book: Path,
                                                                                tmp_path: Path, dial: Clock) -> None:
    """判据（第 1 条「看内容，不看是哪条路写的」）：书里的字不经过任何一条打点的路由就变了（这里直接调存正文那一层，同采纳、MCP、导入
    这类入口自己写书），协作库一个字没动：后台照样认出来，停 10 分钟备，备份里有它。变异点：指纹只看协作库（采纳那条测试碰巧也动了协作库）。"""
    from backend.manuscript import save_chapter_text

    folder = tmp_path / "backup"
    folder.mkdir()
    _point_at(client, folder)
    _look(app)
    dial.now = T0 + 60
    save_chapter_text(str(book), "c4", "没经过任何路由写进书里的一句。")
    _look(app)
    dial.now = T0 + 660
    _look(app)
    assert _zips(folder) == {f"巡夜录-{TODAY}.zip": T0 + 660}
    assert _backed_text(folder, tmp_path) == "没经过任何路由写进书里的一句。"


def test_a_turn_from_an_outside_ai_tool_over_mcp_is_backed_up(app: FastAPI, client: TestClient, book: Path, tmp_path: Path,
                                                              dial: Clock) -> None:
    """判据 ③：外面的 AI 工具经 MCP 开一轮、回一句（一笔都不经过 `history_write_guard`），停 10 分钟，备份的协作库里有那一句。"""
    import asyncio

    from mcp import Client
    from mcp_types import Implementation

    folder = tmp_path / "backup"
    folder.mkdir()
    _point_at(client, folder)
    _look(app)

    async def turn() -> None:
        async with Client(app.state.mcp.server, mode="auto", client_info=Implementation(name="claude-code", version="9.9")) as mcp:
            opened: Any = await mcp.call_tool("start_turn", {"author_message": "看看第四章"})
            started = json.loads(opened.content[0].text)
            await mcp.call_tool("end_turn", {"turn": started["turn"], "reply": "MCP 那边回的一句：第四章读过了。"})

    dial.now = T0 + 60
    asyncio.run(turn())
    _look(app)
    dial.now = T0 + 60 + 600
    _look(app)
    assert _zips(folder) == {f"巡夜录-{TODAY}.zip": T0 + 660}
    scratch = tmp_path / "unzipped"
    scratch.mkdir()
    collab = _unzip_db(folder / "巡夜录" / f"巡夜录-{TODAY}.zip", "collab.sqlite3", scratch)
    assert "MCP 那边回的一句：第四章读过了。".encode() in collab.read_bytes()


def test_three_hours_with_nothing_changed_add_no_file_and_touch_none(app: FastAPI, client: TestClient, book: Path, tmp_path: Path,
                                                                     dial: Clock, monkeypatch: pytest.MonkeyPatch) -> None:
    """判据 ⑥：备过以后什么都不改，页面开着读来读去，后台每 30 秒看一眼、看 3 小时：备份文件一个不多、修改时间不变；没动过的库指纹不重算。
    变异点：每看一眼都备；按时间不按内容（满一小时就备）；读也算改动。"""
    folder = tmp_path / "backup"
    folder.mkdir()
    _point_at(client, folder)
    _write(client, "备过的这一版。")
    _look(app)
    before = {path.name: path.stat().st_mtime_ns for path in (folder / "巡夜录").iterdir()}
    computed: list[Path] = []
    real = auto_backup._compute_digest

    def counted(path: Path, skip: frozenset[str]) -> str:
        computed.append(path)
        return real(path, skip)

    for path in ("/work", "/packages", "/agent/threads"):  # 页面打开时读的那几样先读一遍：协作库头一次被读到才建出来（一串空表）
        _ok(client.get(path))
    monkeypatch.setattr(auto_backup, "_compute_digest", counted)
    time.sleep(2.1)  # 过了「刚写过」那一段（`RACY_NANOSECONDS`），指纹记得住
    for step in range(1, 361):
        dial.now = T0 + step * 30
        if step % 20 == 0:
            _ok(client.get("/work"))
            _ok(client.get("/packages"))
            _ok(client.get("/agent/threads"))
        _look(app)
    assert {path.name: path.stat().st_mtime_ns for path in (folder / "巡夜录").iterdir()} == before
    assert len(computed) <= 4, computed


def test_switching_to_another_book_backs_up_the_one_left_without_waiting(app: FastAPI, client: TestClient, works: Path,
                                                                          tmp_path: Path, dial: Clock) -> None:
    """判据：换书：换下来的那本有没备到的，下一眼就补一份，不等停笔 10 分钟、不等满一小时；换过去的那本也开始看着。"""
    folder = tmp_path / "backup"
    folder.mkdir()
    _point_at(client, folder)
    _write(client, "换书前。")
    _look(app)
    dial.now = T0 + 120
    _write(client, "换书前最后一句。")
    _look(app)
    _ok(client.post("/packages", json={"name": "夜航船"}))
    _ok(client.post("/packages/select", json={"name": "夜航船.navelstar"}))
    dial.now = T0 + 150
    _look(app)
    assert _zips(folder) == {f"巡夜录-{TODAY}.zip": T0 + 150}
    assert _backed_text(folder, tmp_path) == "换书前最后一句。"
    assert sorted(path.name for path in folder.iterdir()) == ["夜航船", "巡夜录"]
    _look(app)  # 备到了：换下来的那本不再看着
    assert app.state.backups.watched() == [str((works / "夜航船.navelstar").resolve())]


def _two_books(works: Path, tmp_path: Path) -> tuple[FastAPI, TestClient, Path, Path]:
    """乙开着、后台看过一眼、备过；甲在作品文件夹里，这个进程还没看过它。"""
    a, b = works / "甲.navelstar", works / "乙.navelstar"
    seed_package(a)
    seed_package(b)
    app = create_app(b)
    client = TestClient(app)
    folder = tmp_path / "backup"
    folder.mkdir()
    _point_at(client, folder)
    _look(app)
    return app, client, a, folder


def test_a_book_changed_outside_the_write_guard_right_after_opening_is_backed_up_when_left(works: Path, tmp_path: Path,
                                                                                           dial: Clock) -> None:
    """判据（SWITCHPOINT）：刚切到甲、后台那一眼还没看过它，甲被不走守卫的路改了（同采纳、MCP），马上切回乙：下一眼甲就备上。
    切书不再经过守卫（不打点、不记今日起点），换下来的那本靠 `Watcher.leave` 进名单；~~靠切书那一笔的 `touch`~~。
    变异点：拿掉 `select_package_route` 里那一句 `leave`——甲从没进名单，一直不备、关程序也不补。"""
    from backend.manuscript import save_chapter_text

    app, client, a, folder = _two_books(works, tmp_path)
    _ok(client.post("/packages/select", json={"name": "甲.navelstar"}))
    save_chapter_text(str(a), "c4", "刚打开就改的一句。")
    _ok(client.post("/packages/select", json={"name": "乙.navelstar"}))
    dial.now = T0 + 30
    _look(app)
    assert _zips(folder, "甲") == {f"甲-{TODAY}.zip": T0 + 30}
    assert _backed_text(folder, tmp_path, "甲") == "刚打开就改的一句。"
    _look(app)  # 备到了：换下来的那本不再看着
    assert app.state.backups.watched() == [str((works / "乙.navelstar").resolve())]


def test_leaving_a_book_that_matches_its_latest_backup_adds_no_backup(works: Path, tmp_path: Path, dial: Clock) -> None:
    """判据（SWITCHPOINT）：甲备过、之后没改过，切过去再切走：不多出一份备份，名单里最后没有甲。
    变异点：`leave` 让 `_look` 不比内容就备（`leaving` 时不管指纹）。"""
    app, client, _a, folder = _two_books(works, tmp_path)
    _ok(client.post("/packages/select", json={"name": "甲.navelstar"}))
    dial.now = T0 + 30
    _look(app)
    before = {path.name: path.stat().st_mtime_ns for path in (folder / "甲").iterdir()}
    assert list(before) == [f"甲-{TODAY}.zip"]
    _ok(client.post("/packages/select", json={"name": "乙.navelstar"}))
    dial.now = T0 + 90
    _look(app)
    _look(app)
    assert {path.name: path.stat().st_mtime_ns for path in (folder / "甲").iterdir()} == before
    assert app.state.backups.watched() == [str((works / "乙.navelstar").resolve())]


def test_leaving_a_book_that_is_gone_from_disk_still_switches(works: Path, tmp_path: Path, dial: Clock) -> None:
    """判据（SWITCHPOINT）：开着的甲在盘上没了（作者在访达里删掉），切到乙照样 200；后台那一眼把甲从名单拿掉、不报错。
    变异点：`leave` 那一句出错挡住切书（书没了照样要能切到别的书）。"""
    import shutil

    app, client, a, folder = _two_books(works, tmp_path)
    _ok(client.post("/packages/select", json={"name": "甲.navelstar"}))
    shutil.rmtree(a)
    response = client.post("/packages/select", json={"name": "乙.navelstar"})
    assert response.status_code == 200, response.text
    assert app.state.default_package == works / "乙.navelstar"
    dial.now = T0 + 30
    _look(app)
    assert app.state.backups.watched() == [str((works / "乙.navelstar").resolve())]
    assert not (folder / "甲").exists()


def test_opening_a_book_whose_last_words_were_never_backed_up_backs_them_up_at_once(book: Path, tmp_path: Path, dial: Clock) -> None:
    """判据 ⑤（进程内的那一半）：上一次没备到就断了（这一次进程里没看过、没关程序那一下）：下一次打开书，第一眼就补，不等 10 分钟。"""
    folder = tmp_path / "backup"
    folder.mkdir()
    first = create_app(book)
    first_client = TestClient(first)
    _point_at(first_client, folder)
    _write(first_client, "备过的。")
    _look(first)
    dial.now = T0 + 300
    _write(first_client, "断电前最后一句。")  # 后台还没来得及看就断了：不看、不关
    del first, first_client

    again = create_app(book)
    dial.now = T0 + 320
    _look(again)
    assert _zips(folder) == {f"巡夜录-{TODAY}.zip": T0 + 320}
    assert _backed_text(folder, tmp_path) == "断电前最后一句。"


# —— 关程序 ——


def test_closing_through_the_portable_launcher_backs_up_the_last_words(book: Path, tmp_path: Path, dial: Clock,
                                                                       monkeypatch: pytest.MonkeyPatch) -> None:
    """判据 ④（Windows 那条退出路）：便携版启动器在线程里起 uvicorn、关程序是直接立 `should_exit`（`launcher.Service.stop`）。写完马上关：
    `stop()` 一回来备份里就有最后一句（打包故意放慢到 1.5 秒：收尾要等它备完）；补备份在 uvicorn 一说退出就开始（`events.on_server_exit`），
    早于 lifespan 收尾。变异点：只在 lifespan 收尾时才开始补；收尾不等补备份；不补。"""
    from backend.launcher import Service

    monkeypatch.setattr(auto_backup, "TICK_SECONDS", 3600.0)
    order: list[str] = []
    real_start, real_finish, real_export = auto_backup.Watcher.start_flush, auto_backup.Watcher.finish_flush, auto_backup.export_package

    def started(self: auto_backup.Watcher) -> None:
        order.append("start")
        real_start(self)

    def finished(self: auto_backup.Watcher, timeout: float = auto_backup.EXIT_WAIT_SECONDS) -> bool:
        order.append("finish")
        return real_finish(self, timeout)

    def slow(*args: Any, **kwargs: Any) -> Path:
        if order:  # 关程序时那一份：放慢，收尾不等就备不完
            time.sleep(1.5)
        return real_export(*args, **kwargs)

    monkeypatch.setattr(auto_backup.Watcher, "start_flush", started)
    monkeypatch.setattr(auto_backup.Watcher, "finish_flush", finished)
    monkeypatch.setattr(auto_backup, "export_package", slow)
    folder = tmp_path / "backup"
    folder.mkdir()
    settings.save_backup_root(str(folder))
    app = create_app(book)
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    sock.listen()
    service = Service(app, sock)
    service.start()
    deadline = time.monotonic() + 20
    while not service.server.started:
        assert service.alive() and time.monotonic() < deadline, "uvicorn 没起来"
        time.sleep(0.05)
    base = f"http://127.0.0.1:{sock.getsockname()[1]}"
    headers = {HEADER.decode("latin-1"): os.environ[DEV_ENV], WRITE_HEADER.decode("latin-1"): "1"}
    _settle()  # 起来那一眼：书还没备过，先备一份
    dial.now = T0 + 60
    assert httpx.put(f"{base}/chapters/c4/text", json={"text": "关程序前最后一句。"}, headers=headers, trust_env=False).status_code == 200
    service.stop(timeout=15)
    assert not service.alive()
    assert order[:2] == ["start", "finish"]
    assert _backed_text(folder, tmp_path) == "关程序前最后一句。"


def _spawn(tmp_path: Path, folder: Path) -> tuple[subprocess.Popen[bytes], str, Path, dict[str, str]]:
    """照终端里那条命令起 uvicorn（`python -m uvicorn backend.app:app`，同 test_mcp_1b），设置、作品、HOME 隔离到 `tmp_path`；
    作品文件夹里一本示例书、开着它、备份文件夹设好。"""
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as probe:
        probe.bind(("127.0.0.1", 0))
        port = int(probe.getsockname()[1])
    home = tmp_path / "home"
    home.mkdir(exist_ok=True)
    data = tmp_path / "run" / "data"
    data.mkdir(parents=True, exist_ok=True)
    book = data / "巡夜录.navelstar"
    if not book.exists():
        seed_package(book)
    env = {
        **os.environ,
        "HOME": str(home),
        "NAVELSTAR_CONFIG_HOME": str(tmp_path / "config"),
        "NAVELSTAR_HOME": str(tmp_path / "run"),
        "NAVELSTAR_WORKS_HOME": str(data),
        "NAVELSTAR_BUILTIN_SKILLS": str(tmp_path / "builtin-skills"),
        "PYTHONUSERBASE": site.getuserbase(),
        "NO_PROXY": "127.0.0.1,localhost",
    }
    for name in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"):
        env.pop(name, None)
    log = tmp_path / f"uvicorn-{port}.log"
    with log.open("wb") as out:
        proc = subprocess.Popen(
            [sys.executable, "-m", "uvicorn", "backend.app:app", "--host", "127.0.0.1", "--port", str(port)],
            cwd=REPO, env=env, stdout=out, stderr=subprocess.STDOUT, start_new_session=True,
        )
    base = f"http://127.0.0.1:{port}"
    headers = {HEADER.decode("latin-1"): os.environ[DEV_ENV], WRITE_HEADER.decode("latin-1"): "1"}
    deadline = time.monotonic() + 60
    while True:
        assert proc.poll() is None, f"uvicorn 没起来就退出了：\n{log.read_text(errors='replace')[-3000:]}"
        try:
            if httpx.get(f"{base}/work/revision", timeout=1, trust_env=False).status_code < 600:
                break
        except httpx.HTTPError:
            pass
        assert time.monotonic() < deadline, "uvicorn 60 秒没起来"
        time.sleep(0.2)
    for method, path, body in (("POST", "/packages/select", {"name": "巡夜录.navelstar"}),
                               ("PUT", "/settings/backup-root", {"backupRoot": str(folder)})):
        answer = httpx.request(method, f"{base}{path}", json=body, headers=headers, trust_env=False, timeout=10)
        assert answer.status_code == 200, answer.text
    return proc, base, log, headers


def _wait_exit(proc: subprocess.Popen[bytes], seconds: float) -> None:
    try:
        proc.wait(timeout=seconds)
    except subprocess.TimeoutExpired:
        os.killpg(proc.pid, signal.SIGKILL)
        proc.wait(timeout=10)
        raise AssertionError(f"{seconds} 秒没退出") from None


def test_ctrl_c_in_a_terminal_backs_up_the_last_words(tmp_path: Path) -> None:
    """判据 ④（mac 那条退出路）：终端里起的 uvicorn，作者按 Ctrl+C（SIGINT）：写完马上关，备份里有最后一句，进程照常退出。"""
    folder = tmp_path / "backup"
    folder.mkdir()
    proc, base, log, headers = _spawn(tmp_path, folder)
    try:
        answer = httpx.put(f"{base}/chapters/c4/text", json={"text": "按 Ctrl+C 前最后一句。"}, headers=headers, trust_env=False, timeout=10)
        assert answer.status_code == 200, answer.text
        os.killpg(proc.pid, signal.SIGINT)
        _wait_exit(proc, 20)
    finally:
        if proc.poll() is None:
            os.killpg(proc.pid, signal.SIGKILL)
    assert _newest_text(folder, tmp_path) == "按 Ctrl+C 前最后一句。", log.read_text(errors="replace")[-3000:]


def test_a_killed_process_is_caught_up_as_soon_as_the_book_opens_again(tmp_path: Path) -> None:
    """判据 ⑤：写完强杀进程（SIGKILL，收尾一步都不跑），再起、书自己重开（`reopen_last_package`）：起来第一眼就补，备份里有最后一句。"""
    folder = tmp_path / "backup"
    folder.mkdir()
    proc, base, log, headers = _spawn(tmp_path, folder)
    try:
        answer = httpx.put(f"{base}/chapters/c4/text", json={"text": "强杀前最后一句。"}, headers=headers, trust_env=False, timeout=10)
        assert answer.status_code == 200, answer.text
        os.killpg(proc.pid, signal.SIGKILL)
        proc.wait(timeout=10)
    finally:
        if proc.poll() is None:
            os.killpg(proc.pid, signal.SIGKILL)
    assert _newest_text(folder, tmp_path) != "强杀前最后一句。"
    again, _, _, _ = _spawn(tmp_path, folder)
    try:
        deadline = time.monotonic() + 20
        while time.monotonic() < deadline:
            if _newest_text(folder, tmp_path) == "强杀前最后一句。":
                break
            time.sleep(0.3)
        assert _newest_text(folder, tmp_path) == "强杀前最后一句。", log.read_text(errors="replace")[-3000:]
    finally:
        os.killpg(again.pid, signal.SIGINT)
        _wait_exit(again, 20)


def test_closing_does_not_wait_longer_than_the_cap_for_a_slow_backup(app: FastAPI, client: TestClient, tmp_path: Path, dial: Clock,
                                                                     monkeypatch: pytest.MonkeyPatch) -> None:
    """判据：关程序时补备份有等待上限（`EXIT_WAIT_SECONDS`）：备不完不让程序关不掉。变异点：不限时等。"""
    folder = tmp_path / "backup"
    folder.mkdir()
    _point_at(client, folder)
    _write(client, "要补的一句。")
    app.state.backups.touch(app.state.default_package)
    release = threading.Event()
    real = auto_backup.export_package

    def slow(*args: Any, **kwargs: Any) -> Path:
        assert release.wait(60)
        return real(*args, **kwargs)

    monkeypatch.setattr(auto_backup, "export_package", slow)
    monkeypatch.setattr(auto_backup, "EXIT_WAIT_SECONDS", 0.5)
    began = time.monotonic()
    finished = app.state.backups.finish_flush(0.5)
    took = time.monotonic() - began
    release.set()
    assert finished is False and took < 2.0, took
    app.state.backups._flush.join(20)


# —— 留几份 ——


def test_the_next_day_starts_a_second_file(app: FastAPI, client: TestClient, tmp_path: Path, dial: Clock) -> None:
    """判据：隔天的那一份另起一个文件，前一天的留着。"""
    folder = tmp_path / "backup"
    folder.mkdir()
    _point_at(client, folder)
    _write(client, "头一天。")
    _look(app)
    dial.now = T0 + 86_400
    _write(client, "第二天。")
    _look(app)
    assert _zips(folder) == {f"巡夜录-{TODAY}.zip": T0, "巡夜录-20261209.zip": T0 + 86_400}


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


def _old_export(book: Path, into: Path, day: date, moment: float) -> Path:
    """升级前那一版备出来的样子：同一个导出，zip 上没有注释（不知道是哪本书、备到哪儿）。"""
    made = into / f"{into.name}-{day:%Y%m%d}.zip"
    artifact = package_transfer.export_package(book, auto_backup.BACKUP_CHOICE)
    made.write_bytes(artifact.read_bytes())
    artifact.unlink()
    os.utime(made, (moment, moment))
    return made


def test_a_backup_through_the_product_path_prunes_only_its_own_files(app: FastAPI, client: TestClient, book: Path, tmp_path: Path,
                                                                     dial: Clock) -> None:
    """判据：真走一遍写入 → 备份，保留那几档在产品路径上生效：多出来的旧周备份删了，上次没写完的 `.tmp` 删了，别的文件原样。"""
    folder = tmp_path / "backup"
    sub = folder / "巡夜录"
    sub.mkdir(parents=True)
    weekly = [date(2026, 12, 1) - timedelta(days=7 * week) for week in range(10)]
    for day in weekly:
        _old_export(book, sub, day, datetime(day.year, day.month, day.day, 12, tzinfo=UTC).timestamp())
    (sub / "巡夜录-20261207.zip.tmp").write_bytes(b"half")
    (sub / "作者自己放的.txt").write_bytes(b"mine")
    (folder / "别的东西.zip").write_bytes(b"mine")
    _point_at(client, folder)

    _write(client, "一笔。")
    _look(app)

    assert sorted(_zips(folder)) == sorted([f"巡夜录-{TODAY}.zip", "作者自己放的.txt", *(f"巡夜录-{day:%Y%m%d}.zip" for day in weekly[:8])])
    assert (folder / "别的东西.zip").read_bytes() == b"mine"


# —— 时钟快过一次（BACKUP2 第 6 条） ——


def test_a_backup_from_a_clock_that_ran_ahead_does_not_stop_the_next_ones(app: FastAPI, client: TestClient, tmp_path: Path,
                                                                          dial: Clock) -> None:
    """判据：时钟快过一次（2030 年备过一份，之后钟又拨回来）：晚于现在的那一份不拿来算间隔，接着写照常备；那一份文件不删。
    书架上「上次备份」说的是不晚于现在的那一份。变异点：~~拿最新一份的时间算间隔~~（一直停到 2030 年）。"""
    folder = tmp_path / "backup"
    folder.mkdir()
    _point_at(client, folder)
    ahead = datetime(2030, 1, 1, tzinfo=UTC).timestamp()
    dial.now = ahead
    _write(client, "时钟错到 2030。")
    _look(app)
    assert _zips(folder) == {"巡夜录-20300101.zip": ahead}
    for day in range(1, 4):
        dial.now = T0 + day * 86_400
        _write(client, f"第 {day} 天。")
        _look(app)
        dial.now += 600
        _look(app)
    # 每一天的头一笔离上一份（不算 2030 那一份）都过了一小时：当场就备。
    assert _zips(folder) == {
        "巡夜录-20261209.zip": T0 + 86_400, "巡夜录-20261210.zip": T0 + 2 * 86_400,
        "巡夜录-20261211.zip": T0 + 3 * 86_400, "巡夜录-20300101.zip": ahead,
    }
    assert _backed_text(folder, tmp_path, day="20261211") == "第 3 天。"
    assert _shelf(client)["巡夜录.navelstar"] == _status("done", T0 + 3 * 86_400)


# —— 备份文件夹不在 / 没设 ——


def test_a_missing_backup_folder_does_not_stop_the_write_and_the_shelf_says_so(app: FastAPI, client: TestClient, book: Path,
                                                                              tmp_path: Path, dial: Clock) -> None:
    """判据：备份文件夹不在时写入照常成功、书架上那一行回「找不到」、不替作者建出这个文件夹；「立即备份」拒，说找不到。
    变异点：不在就建；不在照样回「还没备份过」。"""
    gone = tmp_path / "unplugged" / "backup"
    assert _point_at(client, gone) == {"backupRoot": str(gone), "effective": str(gone.resolve()), "exists": False}
    _write(client, "盘没插也照写。")
    _look(app)
    assert _ok(client.get("/work"))["chapters"]
    assert _chapter_text(book / "work.sqlite3") == "盘没插也照写。"
    assert _shelf(client) == {"巡夜录.navelstar": _status("missing")}
    refused = client.post("/backups/run")
    assert refused.status_code == 409 and refused.json()["error"] == "backup_root_missing"
    assert "找不到" in refused.json()["detail"]
    assert not gone.exists() and not gone.parent.exists()


def test_with_no_backup_folder_nothing_is_backed_up_nothing_is_read_and_the_button_refuses(
    app: FastAPI, client: TestClient, dial: Clock, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """判据：没设备份文件夹：后台看一眼什么都不读（不算指纹、不起线程）、书架上不画那一行（`off`）、「立即备份」拒（`backup_root_unset`）。"""
    assert _ok(client.get("/settings/backup-root")) == {"backupRoot": "", "effective": "", "exists": False}
    read: list[Any] = []

    def fingerprint(package: Any) -> str:
        read.append(package)
        return "x"

    def start(*args: Any) -> bool:
        read.append(args)
        return True

    monkeypatch.setattr(auto_backup, "fingerprint", fingerprint)
    monkeypatch.setattr(auto_backup, "_start", start)
    _write(client, "没设文件夹。")
    _look(app)
    assert read == []
    assert _shelf(client) == {"巡夜录.navelstar": _status("off")}
    refused = client.post("/backups/run")
    assert refused.status_code == 409 and refused.json()["error"] == "backup_root_unset"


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
    """判据：「立即备份」把书架上每一本都备一次（不看有没有改动），回每一本成没成；之后新建的那本是「还没备份过」。备份子文件夹用包名。"""
    folder = tmp_path / "backup"
    folder.mkdir()
    _ok(client.post("/packages", json={"name": "夜航船"}))
    _ok(client.patch(f"/work?package={works / '夜航船.navelstar'}", json={"title": "巡夜录"}))  # 两本书名一样，包名不一样
    _point_at(client, folder)
    assert _shelf(client) == {name: _status("never") for name in ("巡夜录.navelstar", "夜航船.navelstar")}

    ran = _ok(client.post("/backups/run"))

    assert ran == {"results": [
        {"name": "夜航船.navelstar", "title": "巡夜录", "ok": True, "reason": None},
        {"name": "巡夜录.navelstar", "title": "巡夜录", "ok": True, "reason": None},
    ]}
    assert sorted(path.name for path in folder.iterdir()) == ["夜航船", "巡夜录"]
    _ok(client.post("/packages", json={"name": "新书"}))
    assert _shelf(client) == {
        "巡夜录.navelstar": _status("done", T0),
        "夜航船.navelstar": _status("done", T0),
        "新书.navelstar": _status("never"),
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
    assert not (works / "坏书.navelstar" / "work.sqlite3").exists()


# —— 立即备份、后台看、记上次备份时间都不算书的写入 ——


def test_backing_up_and_reading_the_backup_state_do_not_touch_the_book(app: FastAPI, client: TestClient, book: Path, tmp_path: Path,
                                                                       dial: Clock) -> None:
    """判据：「立即备份」、后台看一眼（连同它备的那一份）、设备份文件夹、书架读「上次备份」都不碰书：不打「当天第一次改动前」的存档点、
    不触发每小时自动保存，`work.sqlite3`（和 `-wal`）的修改时间不变，书架上「x 天前改过」不变。变异点：`/backups/run` 标成打点。"""
    folder = tmp_path / "backup"
    folder.mkdir()
    _settle()
    before_versions = list_versions(book)
    files = [book / "work.sqlite3", book / "work.sqlite3-wal"]
    before_mtimes = {path.name: path.stat().st_mtime_ns for path in files if path.exists()}
    before_updated = package_updated_at(book)

    dial.now = T0 + 86_400 * 30
    _point_at(client, folder)
    _look(app)
    _ok(client.post("/backups/run"))
    _ok(client.get("/packages"))
    _look(app)
    _ok(client.post("/backups/run"))
    _settle()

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
        assert FAKE_KEY.encode() not in archive.comment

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


def test_typing_on_while_a_backup_is_running_loses_nothing_and_is_backed_up_next(app: FastAPI, client: TestClient, book: Path,
                                                                                 tmp_path: Path, dial: Clock,
                                                                                 monkeypatch: pytest.MonkeyPatch) -> None:
    """判据：备份进行到一半（书已经拍下来、协作库还没拍）作者接着打字：每一笔都成功、不被挡；书里是最后那一笔；备份里是拍下那一刻完整的一版；
    接着打的那几笔没算成「备到了」，停笔后再补一份。变异点：备份拍书时拿着书的写锁；指纹在导出之后才记（接着打的那几笔被当成备过了）。"""
    folder = tmp_path / "backup"
    folder.mkdir()
    _point_at(client, folder)
    real = package_transfer._vacuum_into
    shot = threading.Event()
    release = threading.Event()

    def held(source: Path, destination: Path) -> None:
        real(source, destination)
        if source.name == "work.sqlite3":
            shot.set()
            assert release.wait(20)

    monkeypatch.setattr(package_transfer, "_vacuum_into", held)
    _ok(client.put("/chapters/c4/text", json={"text": "开头。"}))
    app.state.backups.tick(app.state.default_package)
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
    monkeypatch.setattr(package_transfer, "_vacuum_into", real)
    assert _chapter_text(book / "work.sqlite3") == typed
    assert _backed_text(folder, tmp_path) == "开头。"
    dial.now = T0 + 30
    _look(app)
    dial.now = T0 + 630
    _look(app)
    assert _backed_text(folder, tmp_path) == typed


def test_one_book_is_backed_up_by_one_thread_at_a_time(app: FastAPI, client: TestClient, tmp_path: Path,
                                                       monkeypatch: pytest.MonkeyPatch) -> None:
    """判据：后台那一份还在备时点「立即备份」：同一本书不会两份同时打包（后一份等前一份备完）。变异点：不拿这本书的锁。"""
    folder = tmp_path / "backup"
    folder.mkdir()
    _point_at(client, folder)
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
    app.state.backups.tick(app.state.default_package)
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
    assert set(schemas["BackupStatus"]["properties"]) == {"state", "at", "failure", "failedAt"}
    assert schemas["BackupStatus"]["properties"]["state"]["enum"] == ["off", "missing", "never", "done"]
    assert "backup" in schemas["PackageDetail"]["properties"]
    assert set(schemas["BackupRunItem"]["properties"]) == {"name", "title", "ok", "reason"}
    for method, path in (("get", "/settings/backup-root"), ("put", "/settings/backup-root"), ("post", "/backups/run")):
        assert method in spec["paths"][path]


# —— 备份失败，书架上看得见（BACKUP2 第 5 条） ——


def test_a_failed_backup_shows_on_the_shelf_until_the_next_one_succeeds(app: FastAPI, client: TestClient, tmp_path: Path, dial: Clock,
                                                                        monkeypatch: pytest.MonkeyPatch) -> None:
    """判据：最近一次没备成，书架那一行照实说（原因用「立即备份」那几句，带那一刻）；上次备成的时间照旧在；过一会儿再试，备成了那一句就没了。
    后台那一份和「立即备份」没备成都算。变异点：失败只进日志（~~书架照旧写「上次备份：…」~~）；备成了不清。"""
    import errno

    folder = tmp_path / "backup"
    folder.mkdir()
    _point_at(client, folder)
    _write(client, "备成的那一份。")
    _look(app)
    real = auto_backup.export_package

    def full(*args: Any, **kwargs: Any) -> Path:
        raise OSError(errno.ENOSPC, "No space left on device")

    monkeypatch.setattr(auto_backup, "export_package", full)
    dial.now = T0 + 3600
    _write(client, "盘满了时写的。")
    _look(app)
    assert _shelf(client)["巡夜录.navelstar"] == _status("done", T0, "备份文件夹所在的磁盘空间不足。", _iso(T0 + 3600))
    dial.now = T0 + 3630
    _look(app)  # 不到 `RETRY_SECONDS`：不再试
    assert _shelf(client)["巡夜录.navelstar"]["failedAt"] == _iso(T0 + 3600)

    monkeypatch.setattr(auto_backup, "export_package", real)
    dial.now = T0 + 3600 + auto_backup.RETRY_SECONDS
    _look(app)
    assert _shelf(client)["巡夜录.navelstar"] == _status("done", T0 + 3600 + auto_backup.RETRY_SECONDS)

    monkeypatch.setattr(auto_backup, "export_package", full)
    dial.now = T0 + 7200
    ran = _ok(client.post("/backups/run"))["results"]
    assert [(one["ok"], one["reason"]) for one in ran] == [(False, "备份文件夹所在的磁盘空间不足。")]
    assert _shelf(client)["巡夜录.navelstar"]["failure"] == "备份文件夹所在的磁盘空间不足。"
