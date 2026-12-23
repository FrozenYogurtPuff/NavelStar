"""交接单卡在「正在写」、还原存档被清理删掉、单本导入不查版本（单子 order-be-handoff-restore-import，EXP-BATCH2 单 6 · M6 / M7 / M8，作者 11-03 批）。

走真路由：

- 一（M6）：
  - 程序在正文模型写的时候退出（测试里造：库里停在「正在写」、这个进程里没人在写它）→ 读对话那一张回「待批准」、带「上次写的时候程序退出了…」；
    改、放弃、撤回放弃、批准都能做，批准那一轮照常写成。
  - 真在写的那一张（批准那一轮还在跑，正文模型那一次被拉长）→ 别的请求读到的照旧是「正在写」，改它照旧 409。
  - 批准后立刻停止（照 uvicorn h11 造：开场那一阵客户端就走了，`receive` 当场回 `http.disconnect`、`send` 静默返回）→ 一秒内回到待批准、这一轮
    划掉、删对话成功。垃圾回收关着跑：钉的是「不靠垃圾回收」。
  - 批准之后、这一轮交到管它的那一段之前出了错 → 回到待批准，不留一张没人在写的「正在写」。
- 二（M7）：要还原的是一份 8 天前、不是那一天最晚的自动存档，之后没存过新的 → 还原成功、正文是那一份的、列表照规矩（那一天最晚的那一份 + 「还原前」）。
- 三（M8）：包里那本书表结构比这个程序新、没有作品记录 → 422 `invalid_package` 带那一句；旧书逐字节不变、旁边不多一个 `_backup-…`、不打「导入前」。
"""
from __future__ import annotations

import asyncio
import gc
import io
import json
import sqlite3
import time
import zipfile
from collections.abc import Callable, Iterator, MutableMapping
from contextlib import closing, contextmanager
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient

import backend.agent as agent_module
from backend import daily_words, history
from backend.app import create_app
from backend.collab import running_rounds, set_ai_mode
from backend.history import ensure_session_snapshot, list_versions
from backend.manuscript import save_chapter_text
from backend.storage import CURRENT_SCHEMA_VERSION, seed_package

from .conftest import page_key_headers
from .test_package_transfer import _export_bytes
from .test_writer_handoff import (
    APPROVE,
    FIRST,
    FOCUS,
    THREAD,
    Providers,
    _drafted,
    _handoffs,
    _patch,
    _post,
    _settings,
    fresh_provider_memory,
    make_book,
)

EXITED = "上次写的时候程序退出了，这一段没加入提议列表。"
ROUND_ENDED = "这一轮结束时正文模型还没写完，这一段没加入提议列表。"


@pytest.fixture(autouse=True)
def _fresh_memory(monkeypatch: pytest.MonkeyPatch) -> None:
    fresh_provider_memory(monkeypatch)


@pytest.fixture
def book(tmp_path: Path) -> Path:
    return make_book(tmp_path)


def _chat_body(run: str, words: str, approve: dict[str, Any] | None = None) -> dict[str, Any]:
    forwarded: dict[str, Any] = {"contextText": ""}
    if approve is not None:
        forwarded["approveHandoff"] = approve
    return {"threadId": THREAD, "runId": run, "messages": [{"id": f"m-{run}", "role": "user", "content": words}],
            "tools": [], "context": [], "forwardedProps": forwarded}


CHAT_HEADERS = {"x-agent-thread-id": THREAD, "x-agent-focus": json.dumps(FOCUS), "content-type": "application/json"}


async def _until(check: Callable[[], bool], what: str, timeout: float) -> None:
    deadline = time.monotonic() + timeout
    while not check():
        assert time.monotonic() < deadline, f"等了 {timeout:g} 秒还没等到：{what}"
        await asyncio.sleep(0.01)


def _status(book: Path, handoff_id: str) -> dict[str, Any]:
    [one] = [one for one in _handoffs(book) if one["id"] == handoff_id]
    return one


# —— 一、交接单卡在「正在写」（M6） ——

def test_a_handoff_left_writing_by_a_process_that_went_away_comes_back_pending_and_can_be_used(
    book: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    _settings()
    set_ai_mode(book, "review")
    _, drafted = _drafted(book, monkeypatch, prose=[FIRST])
    # 程序在正文模型写的时候退出：库里停在「正在写」（同 `start_writing` 写下的那几格），这个进程里没有哪一轮在写它。
    with closing(sqlite3.connect(book / "collab.sqlite3")) as conn:
        conn.execute("UPDATE handoff SET status='writing', approved_by='author' WHERE id=?", (drafted["id"],))
        conn.commit()
    client = TestClient(create_app(book))
    [stored] = client.get(f"/agent/threads/{THREAD}").json()["handoffs"]
    # 变异点：不复位，这里照旧是 writing。
    assert (stored["status"], stored["lastError"], stored["approvedBy"]) == ("pending", {"message": EXITED}, None)
    edited = _patch(book, drafted["id"], drafted["version"], {**stored["handoff"], "goal": "作者改的：只写到推门。"})
    assert edited.status_code == 200, edited.text
    assert client.post(f"/agent/threads/{THREAD}/handoffs/{drafted['id']}/discard").status_code == 200
    assert client.post(f"/agent/threads/{THREAD}/handoffs/{drafted['id']}/restore").status_code == 200
    _post(book, APPROVE, run="run-2", approve={"id": drafted["id"], "version": edited.json()["version"]})
    final = _status(book, drafted["id"])
    assert (final["status"], final["approvedBy"], final["lastError"]) == ("written", "author", None)


class _HeldProviders(Providers):
    """正文模型那一次先等 `release` 再回（把「正在写」拉长）；`writing` 是那一次开始了。"""

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self.writing = asyncio.Event()
        self.release = asyncio.Event()

    async def chat_handler(self, request: Any) -> Any:  # type: ignore[override]
        if "tools" not in json.loads(request.content):
            self.writing.set()
            await self.release.wait()
        return super().chat_handler(request)


def test_a_handoff_that_is_really_being_written_stays_writing(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _settings()
    set_ai_mode(book, "review")
    _, drafted = _drafted(book, monkeypatch)
    held = _HeldProviders(["写好了。"], [FIRST])  # 批准这一轮：正文模型写 FIRST，对话模型收尾说一句
    held.install(monkeypatch)
    app = create_app(book)

    async def scenario() -> dict[str, Any]:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver", headers=page_key_headers()) as client:
            chat = asyncio.create_task(client.post(
                "/agent/chat", headers=CHAT_HEADERS,
                json=_chat_body("run-2", APPROVE, {"id": drafted["id"], "version": drafted["version"]})))
            await asyncio.wait_for(held.writing.wait(), 10)
            seen = (await client.get(f"/agent/threads/{THREAD}/handoffs")).json()
            refused = await client.patch(f"/agent/threads/{THREAD}/handoffs/{drafted['id']}",
                                         json={"version": drafted["version"], "handoff": drafted["handoff"]})
            held.release.set()
            done = await asyncio.wait_for(chat, 20)
            return {"seen": seen, "refused": refused, "done": done}

    out = asyncio.run(scenario())
    # 变异点：复位不看这个进程里有没有人在写（一律复位），这里是 pending。
    assert [one["status"] for one in out["seen"]] == ["writing"]
    assert out["refused"].status_code == 409, out["refused"].text
    assert out["done"].status_code == 200 and "RUN_ERROR" not in out["done"].text
    final = _status(book, drafted["id"])
    assert (final["status"], final["approvedBy"]) == ("written", "author")


@contextmanager
def _no_gc() -> Iterator[None]:
    """垃圾回收关着：停在 `yield` 上、没人关的那个生成器只有垃圾回收才收得了尾，开着它这一条就成了碰运气。"""
    was = gc.isenabled()
    gc.disable()
    try:
        yield
    finally:
        if was:
            gc.enable()


def test_stopping_right_after_approving_puts_the_handoff_back_at_once(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _settings()
    set_ai_mode(book, "review")
    _, drafted = _drafted(book, monkeypatch)
    held = _HeldProviders(["写好了。"], [FIRST])
    held.install(monkeypatch)
    app = create_app(book)
    body = json.dumps(_chat_body("run-2", APPROVE, {"id": drafted["id"], "version": drafted["version"]}), ensure_ascii=False).encode()
    sent: list[MutableMapping[str, Any]] = []

    async def scenario() -> dict[str, Any]:
        # 照 uvicorn h11（0.52）：`spec_version` 2.3；作者点了批准、开场那一阵就停止 / 刷新，连接没了——之后 `receive` 当场回 http.disconnect，
        # `send` 静默返回（h11_impl 的 `if self.disconnected: return`）。
        read = False

        async def receive() -> dict[str, Any]:
            nonlocal read
            if not read:
                read = True
                return {"type": "http.request", "body": body, "more_body": False}
            return {"type": "http.disconnect"}

        async def send(message: MutableMapping[str, Any]) -> None:
            sent.append(message)

        scope = {
            "type": "http", "asgi": {"version": "3.0", "spec_version": "2.3"}, "http_version": "1.1", "method": "POST",
            "scheme": "http", "path": "/agent/chat", "raw_path": b"/agent/chat", "query_string": b"", "root_path": "",
            "headers": [(b"host", b"testserver"), (b"content-length", str(len(body)).encode()),
                        *((name.encode(), value.encode()) for name, value in {**CHAT_HEADERS, **page_key_headers()}.items())],
            "client": ("127.0.0.1", 50000), "server": ("testserver", 80),
        }
        await asyncio.wait_for(app(scope, receive, send), 10)
        stopped_at = time.monotonic()
        await _until(lambda: not running_rounds(book, THREAD), "这一轮划掉", 1.0)
        settled_at = time.monotonic()
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver", headers=page_key_headers()) as client:
            handoffs = (await client.get(f"/agent/threads/{THREAD}/handoffs")).json()
            deleted = await client.delete(f"/agent/threads/{THREAD}")
        return {"handoffs": handoffs, "deleted": deleted, "took": settled_at - stopped_at}

    with _no_gc():
        out = asyncio.run(scenario())
    # 开场确实批准了（正在写过），停下以后马上回到待批准。变异点：回包那一层不关生成器、不收尾，这一轮一直「在跑」，等满一秒红在上面的 _until。
    assert [(one["status"], one["lastError"]) for one in out["handoffs"]] == [("pending", {"message": ROUND_ENDED})]
    assert out["took"] < 1.0
    assert out["deleted"].status_code == 200, out["deleted"].text


def test_a_failure_between_the_approval_and_the_round_puts_the_handoff_back(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """开场里批准的那一张已经改成正在写（`_approve`），这一轮交到管它的那一段（`settle_approval`）之前出了错：回到待批准，不留一张这个进程里
    没人在写、却占着「正在写」的交接单（那样它连复位都等不到——这个进程以为还有人在写它）。"""
    _settings()
    set_ai_mode(book, "review")
    providers, drafted = _drafted(book, monkeypatch, prose=[FIRST])

    def boom(*_: Any, **__: Any) -> str:
        raise RuntimeError("开场拼到一半出错")

    monkeypatch.setattr(agent_module, "pending_text", boom)
    client = TestClient(create_app(book), raise_server_exceptions=False)
    response = client.post("/agent/chat", headers=CHAT_HEADERS,
                           json=_chat_body("run-2", APPROVE, {"id": drafted["id"], "version": drafted["version"]}))
    assert response.status_code == 500
    # 变异点：`dispatch` 不替它放回，这里是 writing。
    one = _status(book, drafted["id"])
    assert (one["status"], one["lastError"]) == ("pending", {"message": ROUND_ENDED})
    assert providers.handoffs == []


# —— 二、还原自动存档时清理把目标删掉（M7） ——

def _chapter_text(client: TestClient, chapter_id: str) -> str:
    work = client.get("/work").json()
    return str(next(one["text"] for one in work["chapters"] if one["id"] == chapter_id))


def test_restoring_an_automatic_point_the_cleanup_would_drop_restores_it(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(history, "LOCAL_ZONE", UTC)  # 「同一天」按 UTC 切，免得跑测试的时区把那两份分到两天
    now = datetime.now(UTC)
    day = (now - timedelta(days=7, hours=2)).replace(hour=1, minute=0, second=0, microsecond=0)
    if now - day <= timedelta(days=7):
        day -= timedelta(days=1)
    # 一周多以前同一天的两份自动存档（比如那天应用了两条提议），之后没再存过：X 不是那一天最晚的那一份。
    save_chapter_text(str(seeded), "c1", "第一版的第一章。")
    x = history.create_version(seeded, source="before-apply", label="应用变更前 · X", created_at=day)
    save_chapter_text(str(seeded), "c1", "第二版的第一章。")
    y = history.create_version(seeded, source="before-apply", label="应用变更前 · Y", created_at=day + timedelta(minutes=30))
    save_chapter_text(str(seeded), "c1", "现在的第一章。")
    client = TestClient(create_app(seeded))
    # 变异点：先存「还原前」再拷，那一下清理把 X 删了，这里 FileNotFoundError（500）。
    response = client.post(f"/history/{x['id']}/restore")
    assert response.status_code == 200, response.text
    assert _chapter_text(client, "c1") == "第一版的第一章。"
    # 照规矩：那一天只留最晚的那一份（Y），X 清掉；「还原前」是刚存的。
    labels = sorted((one["id"], one["label"]) for one in list_versions(seeded))
    assert sorted(label for _, label in labels) == ["应用变更前 · Y", "还原前"]
    assert y["id"] in {one_id for one_id, _ in labels}


# —— 三、单本导入不查版本、不查是不是一本书（M8） ——

def _altered(payload: bytes, tmp_path: Path, alter: Callable[[sqlite3.Connection], object]) -> bytes:
    """导出包原样，只把里面的 work.sqlite3 改一下。"""
    with zipfile.ZipFile(io.BytesIO(payload)) as archive:
        entries = {info.filename: archive.read(info) for info in archive.infolist()}
    work = tmp_path / "altered-work.sqlite3"
    work.write_bytes(entries["work.sqlite3"])
    with closing(sqlite3.connect(work)) as conn:
        alter(conn)
        conn.commit()
    entries["work.sqlite3"] = work.read_bytes()
    work.unlink()
    out = io.BytesIO()
    with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED) as archive:
        for name, data in entries.items():
            archive.writestr(name, data)
    return out.getvalue()


def _bytes_of(root: Path) -> dict[str, bytes]:
    """这本书文件夹里每一个文件的字节（SQLite 的 -wal / -shm 伴生文件不算：开着连接时有、关了就没，不是书的内容）。"""
    return {path.relative_to(root).as_posix(): path.read_bytes() for path in sorted(root.rglob("*"))
            if path.is_file() and not path.name.endswith(("-wal", "-shm"))}


def _source_title(source: Path) -> str:
    with closing(sqlite3.connect(source / "work.sqlite3")) as conn:
        return str(conn.execute("SELECT title FROM work WHERE id=1").fetchone()[0])


CASES: dict[str, tuple[Callable[[sqlite3.Connection], object], Callable[[str], str]]] = {
    "schema-too-new": (
        lambda conn: conn.execute("UPDATE work SET schema_version=? WHERE id=1", (CURRENT_SCHEMA_VERSION + 1,)),
        lambda title: f"这份文件来自更新的版本（书「{title}」），这个版本打不开，没有导入；请用新版本导入。",
    ),
    "no-work-record": (
        lambda conn: conn.execute("DELETE FROM work"),
        lambda _title: "这份文件里的书不完整（work.sqlite3 里没有作品记录），没有导入。",
    ),
}


@pytest.mark.parametrize("case", sorted(CASES))
def test_a_book_this_program_cannot_open_is_refused_before_anything_moves(tmp_path: Path, case: str) -> None:
    source, target = tmp_path / "source.navelstar", tmp_path / "target.navelstar"
    seed_package(source)
    seed_package(target)
    alter, sentence = CASES[case]
    payload = _altered(_export_bytes(source), tmp_path, alter)
    # 当天第一次改动前那个点先打上（中间件对每一个 POST 都会打一次、和导入无关）：之后这本书里一个字节都不许动。
    ensure_session_snapshot(target)
    # 今天写了多少字的起点同是「当天第一次改书之前」那一下记的（`daily_words.ensure_today`，CHAPTERSTATE 第 2 节）：一起先记掉。
    daily_words.ensure_today(target)
    client = TestClient(create_app(target))
    assert client.get("/work").status_code == 200
    before, shelf = _bytes_of(target), sorted(path.name for path in tmp_path.iterdir())
    response = client.post("/packages/import", content=payload, headers={"content-type": "application/zip"})
    # 变异点：导入不查这一道，这里回 200 imported，旧书挪成 _backup-…。
    assert response.status_code == 422, response.text
    assert response.json() == {"error": "invalid_package", "detail": sentence(_source_title(source))}
    assert sorted(path.name for path in tmp_path.iterdir()) == shelf, "旁边多了东西（_backup-…）"
    assert _bytes_of(target) == before, "旧书被动过"
    assert not [one for one in list_versions(target) if one["source"] == "before-import"]
    assert client.get("/work").status_code == 200
