"""删对话、处理提议、改交接单不算改书（COLLABPOINT，作者 12-24「一起改掉」）。

~~这九条写接口标着 `takes_history_point`~~：当天还没写字，只删了一条对话、放弃了一条提议、改了一张交接单，`history_write_guard` 就替开着的
那一本打「当天第一次改动前」的点、记今日起点（`daily_words`），章字数旁显示「今日 0」。它们只动协作库（`collab.sqlite3`），现在都标
`skips_history_point`：

- `routes/collab.py`：改交接单、放弃交接单、撤回放弃、删整条对话、删一轮；
- `routes/proposals.py`：改提议结论（`PATCH …/status`）、「舍弃全部」、就地改提议内容、换回原稿。

之后写字、采纳一条正文提议，点和起点照旧在写书之前那一下记上（采纳那一路由 `adopt._session_point` 自己记），「今日 +N」对。
只改了协作记录的那本书，自动备份照样认得出（指纹带协作库，`auto_backup.fingerprint`），停笔 10 分钟、切书、关程序都补。

都走真路由（`TestClient`）。准备那几样（几轮对话、待处理的提议、同一家两版、待批准和放弃了的交接单）直接调存储那一层，同 AI 的工具在进程里
调的那几个函数：**准备本身一个点都不打**，判据一量的就只是那一条路由。
"""
from __future__ import annotations

import io
import os
import sqlite3
import zipfile
from collections.abc import Callable, Generator
from contextlib import closing
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic_ai.messages import ModelResponse, TextPart

from backend import agent_tools, auto_backup, autosave, daily_words, handoff_store
from backend import writer as writer_module
from backend.app import create_app
from backend.change_set import derived_from_item, get_item, update_payload
from backend.collab import _connect, deleted_rounds_of, save_round
from backend.history import list_versions
from backend.settings import save_backup_root
from backend.storage import closed_after
from backend.text_metrics import manuscript_character_count

from .test_writer_handoff import CHAPTERS, THREAD, _handoff, make_book

OTHER = "work~01COLLABPOINTOTHER0000000001"
ROUNDS = ("r1", "r2", "r3")


@dataclass
class Book:
    path: Path
    client: TestClient
    pending_handoff: str
    discarded_handoff: str
    note: str
    edited_note: str
    title_versions: tuple[str, str]
    prose: str


def _say(package: Path, thread: str, round_id: str, words: str) -> None:
    save_round(package, thread_id=thread, round_id=round_id, focus={"kind": "work"}, user_message=words, context_text="上下文",
               messages=[ModelResponse(parts=[TextPart(f"回答：{round_id}")])], tool_calls=[])


def _draft(package: Path, round_id: str, words: str) -> str:
    """同对话模型调 `draft_handoff`（`agent._save_draft`）：核过写在哪、连留底一起存。"""
    handoff = writer_module.handoff_from_dict(_handoff())
    assert "error" not in writer_module.check_spot(str(package), THREAD, handoff)
    sheet = writer_module.stored_sheet(handoff, writer_module.target_text(str(package), THREAD, handoff))
    return str(handoff_store.draft(package, THREAD, round_id, sheet, words)["id"])


def _seed(package: Path) -> Book:
    for index, round_id in enumerate(ROUNDS, 1):
        _say(package, THREAD, round_id, f"第{index}句")
    _say(package, OTHER, "o1", "另一条对话")
    pending = _draft(package, "r1", "第1句")
    discarded = _draft(package, "r2", "第2句")
    handoff_store.discard(package, THREAD, discarded)
    note = agent_tools.propose_note_add(str(package), THREAD, "r3", "巡夜要带的东西\n灯笼、名册。", None, "记一笔")["item"]["id"]
    edited = agent_tools.propose_note_add(str(package), THREAD, "r3", "旧案\n三年前的那一桩。", None, "记一笔")["item"]
    update_payload(package, edited["id"], {**edited["payload"], "body": "旧案\n作者改过的这一句。"})
    first = agent_tools.propose_work_title(str(package), THREAD, "r3", "巡夜", "短一点")["item"]["id"]
    with derived_from_item(first):  # 「再要一版」（重新生成）：新的一版记着改自哪一条，几版并行、同属一家（`change_set._lineage_of`）
        second = agent_tools.propose_work_title(str(package), THREAD, "r3", "巡夜司", "照衙门的名字")["item"]["id"]
    prose = agent_tools.propose_text_change(str(package), THREAD, "r3", "c1", rationale="接一句", after_paragraph=6,
                                            head=CHAPTERS[1][5][:12], new_text="沈砚把名册合上，起身去吹灯。")["item"]["id"]
    for one in (note, edited["id"], first, second, prose):
        item = get_item(package, one)
        assert item is not None and item["status"] == "pending"
    assert [item["variantIndex"] for item in (get_item(package, first), get_item(package, second)) if item] == [1, 2]  # 同一家两版
    return Book(package, TestClient(create_app(package)), pending, discarded, note, str(edited["id"]), (first, second), prose)


@pytest.fixture
def works() -> Path:
    path = Path(os.environ["NAVELSTAR_WORKS_HOME"])
    path.mkdir(parents=True, exist_ok=True)
    return path


@pytest.fixture
def book(works: Path) -> Book:
    seeded = _seed(make_book(works))
    # 准备那几下一个点都没打、没记今日起点：判据一量出来的就只是那一条路由。
    assert list_versions(seeded.path) == [] and daily_words.baseline(seeded.path) is None
    return seeded


def _ok(response: Any) -> Any:
    assert 200 <= response.status_code < 300, response.text
    return response.json()


def _handoff_now(book: Book, handoff_id: str) -> dict[str, Any]:
    return handoff_store.get_handoff(book.path, THREAD, handoff_id)


def _status(book: Book, item_id: str) -> str:
    item = get_item(book.path, item_id)
    assert item is not None
    return str(item["status"])


# —— 九条，各调一次，各自核「真的生效了」 ——

def _patch_handoff(book: Book) -> Callable[[], bool]:
    now = _handoff_now(book, book.pending_handoff)
    _ok(book.client.patch(f"/agent/threads/{THREAD}/handoffs/{book.pending_handoff}",
                          json={"version": now["version"], "handoff": {**now["handoff"], "goal": "作者改的：只写到推门。"}}))
    def edited() -> bool:
        one = _handoff_now(book, book.pending_handoff)
        return (one["version"], one["editedBy"], one["handoff"]["goal"]) == (2, "author", "作者改的：只写到推门。")

    return edited


def _discard_handoff(book: Book) -> Callable[[], bool]:
    _ok(book.client.post(f"/agent/threads/{THREAD}/handoffs/{book.pending_handoff}/discard"))
    return lambda: _handoff_now(book, book.pending_handoff)["status"] == handoff_store.DISCARDED


def _restore_handoff(book: Book) -> Callable[[], bool]:
    _ok(book.client.post(f"/agent/threads/{THREAD}/handoffs/{book.discarded_handoff}/restore"))
    return lambda: _handoff_now(book, book.discarded_handoff)["status"] == handoff_store.PENDING


def _delete_thread(book: Book) -> Callable[[], bool]:
    _ok(book.client.delete(f"/agent/threads/{OTHER}"))
    return lambda: book.client.get(f"/agent/threads/{OTHER}").status_code == 404


def _delete_round(book: Book) -> Callable[[], bool]:
    _ok(book.client.delete(f"/agent/threads/{THREAD}/rounds/r1"))
    def deleted() -> bool:
        with closed_after(_connect(book.path)) as conn:
            return "r1" in deleted_rounds_of(conn, THREAD)

    return deleted


def _reject(book: Book) -> Callable[[], bool]:
    _ok(book.client.patch(f"/change-items/{book.note}/status", json={"status": "rejected"}))
    return lambda: _status(book, book.note) == "rejected"


def _reject_versions(book: Book) -> Callable[[], bool]:
    assert _ok(book.client.post(f"/change-items/{book.title_versions[0]}/reject-versions"))["count"] == 2
    return lambda: [_status(book, one) for one in book.title_versions] == ["rejected", "rejected"]


def _edit_payload(book: Book) -> Callable[[], bool]:
    item = get_item(book.path, book.prose)
    assert item is not None
    edited = {**item["payload"], "text": "沈砚把名册合上，起身去吹灯，又停了一下。"}
    _ok(book.client.patch(f"/change-items/{book.prose}/payload", json={"payload": edited}))
    def changed() -> bool:
        now = get_item(book.path, book.prose)
        return now is not None and now["payload"] == edited and bool(now["editedByAuthor"])

    return changed


def _reset_payload(book: Book) -> Callable[[], bool]:
    _ok(book.client.post(f"/change-items/{book.edited_note}/payload/reset"))
    def back() -> bool:
        now = get_item(book.path, book.edited_note)
        return now is not None and now["payload"]["body"] == "旧案\n三年前的那一桩。"

    return back


CALLS: dict[str, Callable[[Book], Callable[[], bool]]] = {
    "PATCH /agent/threads/{thread_id}/handoffs/{handoff_id}": _patch_handoff,
    "POST /agent/threads/{thread_id}/handoffs/{handoff_id}/discard": _discard_handoff,
    "POST /agent/threads/{thread_id}/handoffs/{handoff_id}/restore": _restore_handoff,
    "DELETE /agent/threads/{thread_id}": _delete_thread,
    "DELETE /agent/threads/{thread_id}/rounds/{round_id}": _delete_round,
    "PATCH /change-items/{item_id}/status": _reject,
    "POST /change-items/{item_id}/reject-versions": _reject_versions,
    "PATCH /change-items/{item_id}/payload": _edit_payload,
    "POST /change-items/{item_id}/payload/reset": _reset_payload,
}


def _all_nine(book: Book) -> None:
    for name, call in CALLS.items():
        assert call(book)(), f"{name} 没生效"


def _today(book: Book) -> dict[str, Any]:
    return dict(_ok(book.client.get("/today-words")))


def _write(book: Book, words: str) -> int:
    """在第二回末尾接一句（作者打字那一路，`PUT /chapters/{id}/text`）；回写之前的全书字数。"""
    before = int(_today(book)["total"])
    text = next(one["text"] for one in _ok(book.client.get("/work"))["chapters"] if one["id"] == "c2")
    _ok(book.client.put("/chapters/c2/text", json={"text": f"{text}\n{words}"}))
    return before


def _sources(book: Book) -> list[str]:
    return [one["source"] for one in list_versions(book.path)]


# 单子 order-be-collabpoint「要改的」那九条，照单子抄（不从 `CALLS` 推：~~只核 `CALLS` 里那几条~~，`CALLS` 少一条照样绿）。
NINE = (
    "PATCH /agent/threads/{thread_id}/handoffs/{handoff_id}",
    "POST /agent/threads/{thread_id}/handoffs/{handoff_id}/discard",
    "POST /agent/threads/{thread_id}/handoffs/{handoff_id}/restore",
    "DELETE /agent/threads/{thread_id}",
    "DELETE /agent/threads/{thread_id}/rounds/{round_id}",
    "PATCH /change-items/{item_id}/status",
    "POST /change-items/{item_id}/reject-versions",
    "PATCH /change-items/{item_id}/payload",
    "POST /change-items/{item_id}/payload/reset",
)


def test_the_nine_are_the_ones_in_the_order() -> None:
    """九条一条不差：下面每一条判据调的就是单子那九条（少调一条、多调一条都红），而且路由表里这九条都标着不打点。"""
    from fastapi.routing import APIRoute

    from backend.routes.common import history_point_of

    assert sorted(CALLS) == sorted(NINE)
    marks = {
        f"{method} {route.path}": history_point_of(route)
        for route in create_app().routes
        if isinstance(route, APIRoute) and route.endpoint.__module__ in {"backend.routes.collab", "backend.routes.proposals"}
        for method in route.methods or set()
    }
    assert {name: marks.get(name) for name in NINE} == dict.fromkeys(NINE, False)


# —— 判据 1：今天没写过字，九条各调一次：不打点、不记今日起点 ——

@pytest.mark.parametrize("name", list(CALLS))
def test_one_collab_change_on_an_untouched_book_adds_no_history_version_and_no_today_baseline(name: str, book: Book) -> None:
    took_effect = CALLS[name](book)
    assert took_effect(), f"{name} 没生效"
    autosave.wait_idle()
    assert list_versions(book.path) == []
    assert daily_words.baseline(book.path) is None and not (book.path / daily_words.FILENAME).exists()
    assert _today(book)["baseline"] is None


# —— 判据 2：九条挨个调过以后再写字：点和起点在这一笔之前记上，「今日 +N」对 ——

def test_writing_after_the_nine_takes_the_point_and_baseline_before_that_write(book: Book) -> None:
    _all_nine(book)
    assert list_versions(book.path) == [] and daily_words.baseline(book.path) is None
    words = "雨停了，  沈砚吹熄了灯。"
    before = _write(book, words)
    assert _sources(book) == ["session"]
    today = _today(book)
    assert today["baseline"] == before
    assert today["total"] - today["baseline"] == manuscript_character_count(words) == 11


# —— 判据 3：采纳一条正文提议（卡上「应用」那一路）：写之前有点、有起点，「今日 +N」对 ——

def test_adopting_a_prose_proposal_after_collab_changes_takes_the_point_and_baseline_first(book: Book) -> None:
    _reject(book)  # 先放弃一条、删一轮：都不打点
    _delete_round(book)
    assert list_versions(book.path) == [] and daily_words.baseline(book.path) is None
    before = int(_today(book)["total"])
    item = get_item(book.path, book.prose)
    assert item is not None
    result = _ok(book.client.post("/change-items/adopt", json={"itemIds": [book.prose]}))["results"][0]
    assert result["outcome"] == "adopted", result
    assert sorted(_sources(book)) == ["before-apply", "session"]
    today = _today(book)
    assert today["baseline"] == before
    assert today["total"] - today["baseline"] == manuscript_character_count(str(item["payload"]["text"])) > 0


# —— 判据 4：写过字以后再调九条：点和起点一样不多、一样不少 ——

def test_the_nine_after_writing_leave_the_point_and_baseline_as_they_were(book: Book) -> None:
    before = _write(book, "先写一句。")
    versions = list_versions(book.path)
    assert [one["source"] for one in versions] == ["session"]
    assert daily_words.baseline(book.path) == before
    _all_nine(book)
    autosave.wait_idle()
    assert list_versions(book.path) == versions
    assert daily_words.baseline(book.path) == before


# —— 判据 5：只改了协作记录、没写过字：自动备份照样认得出、备上的是改过以后的样子 ——
# 时间用拨过的钟（同 `test_auto_backup`）；后台那一眼由测试直接调（`Watcher.tick`），不真等 30 秒。

T0 = datetime(2026, 12, 8, 1, 0, tzinfo=UTC).timestamp()
TODAY = "20261208"


@dataclass
class Clock:
    now: float = T0


@pytest.fixture
def dial(monkeypatch: pytest.MonkeyPatch) -> Clock:
    clock = Clock()
    monkeypatch.setattr(auto_backup, "clock", lambda: clock.now)
    auto_backup.forget()
    return clock


@pytest.fixture
def backups(book: Book, tmp_path: Path, dial: Clock) -> Generator[Path, None, None]:
    folder = tmp_path / "backup"
    folder.mkdir()
    save_backup_root(str(folder))
    _look(book)  # 从没备过：第一眼就备一份（准备好的样子）
    assert _zips(book, folder) == {f"交接-{TODAY}.zip": T0}
    yield folder
    assert auto_backup.wait_idle()
    auto_backup.forget()


def _look(book: Book) -> None:
    app = book.client.app
    app.state.backups.tick(app.state.default_package)  # type: ignore[attr-defined]
    assert auto_backup.wait_idle()


def _zips(book: Book, folder: Path) -> dict[str, float]:
    sub = folder / "交接"
    return {path.name: path.stat().st_mtime for path in sorted(sub.iterdir())} if sub.is_dir() else {}


def _backed_status(folder: Path, tmp_path: Path, item_id: str) -> str:
    with zipfile.ZipFile(io.BytesIO((folder / "交接" / f"交接-{TODAY}.zip").read_bytes())) as opened:
        target = tmp_path / f"collab-{len(list(tmp_path.glob('collab-*')))}.sqlite3"
        target.write_bytes(opened.read("collab.sqlite3"))
    with closing(sqlite3.connect(target)) as conn:
        return str(conn.execute("SELECT status FROM change_item WHERE id=?", (item_id,)).fetchone()[0])


def test_a_collab_only_change_is_backed_up_ten_minutes_after_it_was_seen(book: Book, backups: Path, dial: Clock,
                                                                       tmp_path: Path) -> None:
    """停笔时间从后台那一眼看见指纹变了的那一刻算（~~守卫里 `touch` 记的那一刻~~：这九条不再经过它）：看见以后 9 分 59 秒还不备，满 10 分钟备，
    备份里那一条是改过以后的样子。"""
    assert _backed_status(backups, tmp_path, book.note) == "pending"
    dial.now = T0 + 60
    _reject(book)
    assert book.client.app.state.backups.watched() == [str(book.path.resolve())]  # type: ignore[attr-defined]
    dial.now = T0 + 90
    _look(book)  # 这一眼看见变了：从这一刻算停笔
    dial.now = T0 + 90 + 599
    _look(book)
    assert _zips(book, backups) == {f"交接-{TODAY}.zip": T0}
    dial.now = T0 + 90 + 600
    _look(book)
    assert _zips(book, backups) == {f"交接-{TODAY}.zip": T0 + 690}
    assert _backed_status(backups, tmp_path, book.note) == "rejected"
    assert list_versions(book.path) == [] and daily_words.baseline(book.path) is None  # 备份那一路也不打点


def test_switching_away_right_after_a_collab_only_change_backs_it_up_at_the_next_look(book: Book, backups: Path, works: Path,
                                                                                      dial: Clock, tmp_path: Path) -> None:
    dial.now = T0 + 60
    _reject(book)
    _ok(book.client.post("/packages", json={"name": "夜航船"}))
    _ok(book.client.post("/packages/select", json={"name": "夜航船.navelstar"}))
    dial.now = T0 + 90
    _look(book)
    assert _zips(book, backups) == {f"交接-{TODAY}.zip": T0 + 90}
    assert _backed_status(backups, tmp_path, book.note) == "rejected"


def test_closing_right_after_a_collab_only_change_backs_it_up(book: Book, backups: Path, dial: Clock, tmp_path: Path) -> None:
    """关程序那一下（`events.on_server_exit` → `start_flush`，lifespan 收尾 `finish_flush` 等它）：名单里每一本有没备到的都补。"""
    dial.now = T0 + 60
    _reject(book)
    assert book.client.app.state.backups.finish_flush()  # type: ignore[attr-defined]
    assert _zips(book, backups) == {f"交接-{TODAY}.zip": T0 + 60}
    assert _backed_status(backups, tmp_path, book.note) == "rejected"
