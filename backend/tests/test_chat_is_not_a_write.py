"""聊天、交接单、全自动一步、换档、锁不算改书（NOWRITE，作者 12-25「你都改掉」）。

~~这六条写接口标着 `takes_history_point`~~：当天还没写字，聊一轮、批准一张交接单、全自动走一步拍「拒绝」、换个档、锁一章，`history_write_guard`
就替开着的那一本打「当天第一次改动前」的点、记今日起点。现在都标 `skips_history_point`：

- `routes/collab.py`：`POST /agent/chat`、批准外部对话的交接单、「加入提议列表」、全自动一步——只动协作库；
- `routes/work.py`：换档（`PUT /ai-mode`，`collab.set_ai_mode` 只写协作库）、锁（`POST /locks/toggle`，写作品库的锁和 revision，锁不是书的内容）。

这几条里 AI 真的采纳、写书的那一下（聊天里 `decide_proposals`、全自动一步拍「采纳」、`/mcp` 的 `decide_proposals`）都走 `adopt.adopt_items`，
写之前自己记点、记起点、看每小时那一份（`adopt._session_point` → `book_write.before_book_write`，同守卫那一个）。

都走真路由（`TestClient`）、真的生效。准备那几样（待处理的提议、写坏了的交接单……）直接调存储 / 工具那一层，**准备本身一个点都不打**。
"""
from __future__ import annotations

import sqlite3
from collections.abc import Callable
from contextlib import closing
from pathlib import Path
from typing import Any

import pytest
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient

from backend import agent_tools, autosave, daily_words
from backend import history as history_module
from backend.app import create_app
from backend.change_set import get_item, list_pending_thread_items
from backend.collab import read_ai_mode
from backend.history import list_versions
from backend.locks import toggle_lock
from backend.routes.common import history_point_of
from backend.storage import load_work
from backend.text_metrics import manuscript_character_count

from . import test_auto_step as auto
from . import test_mcp as mcp
from . import test_mcp_1a2 as mcp_writing
from .test_adopt_b4 import THREAD as CHAT_THREAD
from .test_adopt_b4 import (
    _chapter,
    _decide,
    _decided,
    _head,
    _item_id_from_last_tool_return,
    _paragraphs,
    _say,
)
from .test_unrecorded_prose import _failed_write
from .test_writer_handoff import fresh_provider_memory

# 单子 order-be-nowrite 第一步那六条，照单子抄（不从下面的 `CALLS` 推：`CALLS` 少一条照样绿）。
SIX = (
    "POST /agent/chat",
    "POST /agent/threads/{thread_id}/handoffs/{handoff_id}/approve",
    "POST /agent/threads/{thread_id}/handoffs/{handoff_id}/record",
    "POST /agent/threads/{thread_id}/auto-step",
    "PUT /ai-mode",
    "POST /locks/toggle",
)


@pytest.fixture(autouse=True)
def _fresh_memory(monkeypatch: pytest.MonkeyPatch) -> None:
    fresh_provider_memory(monkeypatch)  # 交接单那一路的假服务商，同 `test_unrecorded_prose`


def _ok(response: Any) -> Any:
    assert 200 <= response.status_code < 300, response.text
    return response.json()


def _untouched(package: Path) -> None:
    """今天没写过字的样子：一个历史版本都没有、今日起点空。"""
    autosave.wait_idle()
    assert list_versions(package) == []
    assert daily_words.baseline(package) is None and not (package / daily_words.FILENAME).exists()


def _today(client: TestClient) -> dict[str, Any]:
    return dict(_ok(client.get("/today-words")))


def _sources(package: Path) -> list[str]:
    return sorted(one["source"] for one in list_versions(package))


def _snapshot_text(package: Path, source: str, chapter_id: str = "c3") -> str:
    """那一份历史版本里这一章的正文（`VACUUM INTO` 出来的那个库，直接读）。"""
    [version] = [one for one in list_versions(package) if one["source"] == source]
    with closing(sqlite3.connect(package / history_module.HISTORY_DIRNAME / f"{version['id']}.sqlite3")) as conn:
        return str(conn.execute("SELECT text FROM chapter WHERE id=?", (chapter_id,)).fetchone()[0])


# —— 六条，各调一次，各自核「真的生效了」 ——

def _chat(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> Callable[[], bool]:
    """完整一轮：读一章、提一条正文提议、不采纳。"""
    client = TestClient(create_app(seeded))
    original = _chapter(seeded)["text"]
    _say(client, monkeypatch, [
        [("read_chapter", {"chapter_id": "c3"})],
        [("propose_text_change", {"chapter_id": "c3", "action": "replace_range", "from_paragraph": 2, "to_paragraph": 2,
                                  "head": _head(original, 2), "new_text": "信封上没有落款。", "rationale": "改短"})],
        "提好了，你看看。",
    ], words="把第二段改短")
    return lambda: [item["kind"] for item in list_pending_thread_items(str(seeded), CHAT_THREAD)] == ["text.replace"] \
        and _chapter(seeded)["text"] == original


def _approve(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> Callable[[], bool]:
    app = create_app(seeded)
    started, drafted = mcp_writing._drafted_outside(app)  # 外面那一路起草（MCP，不经守卫）
    _ok(TestClient(app).post(f"/agent/threads/{started['conversation']}/handoffs/{drafted['handoff_id']}/approve",
                             json={"version": drafted["version"]}))
    return lambda: mcp_writing._handoff(seeded, drafted["handoff_id"])["status"] == "writing"


def _record(package: Path, monkeypatch: pytest.MonkeyPatch) -> Callable[[], bool]:
    """正文写好了、那一章锁着没加进去（`test_unrecorded_prose`，那一本三回的书）；作者解了锁（直接调，不经路由）、点「加入提议列表」。"""
    from .test_writer_handoff import FIRST, THREAD

    _, card = _failed_write(package, monkeypatch)
    toggle_lock(str(package), "chapter", "c3")
    recorded = _ok(TestClient(create_app(package)).post(f"/agent/threads/{THREAD}/handoffs/{card['id']}/record"))

    def landed() -> bool:
        item = get_item(package, recorded["proposalItemId"])
        return recorded["status"] == "written" and item is not None and item["payload"]["text"] == FIRST

    return landed


def _auto_book(package: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    """同 `test_auto_step` 的夹具：作者在这条对话里写了目标（聊一轮），AI 给了两个方向。"""
    monkeypatch.setattr(auto.agent_module, "configured_model", lambda *_: auto._chat_model(offer_directions=True))
    client = TestClient(create_app(package))
    assert auto._chat(client, auto.GOAL, run_id="run-goal").status_code == 200
    return client


def _auto_reject(package: Path, monkeypatch: pytest.MonkeyPatch) -> Callable[[], bool]:
    client = _auto_book(package, monkeypatch)
    item = auto._propose(package, "propose_chapter_structure", action="merge", ids=["c1", "c2"], keep_id="c1")
    auto._stand_in(monkeypatch, auto._StandIn({"decisions": [{"itemId": item, "decision": "reject"}], "next": auto.SAY}))
    body = _ok(auto._step(client))
    # 拍「放弃」后端只记进这一步（`autoSteps`，协作库）、回给页面，条目由页面接着放弃（`rejectForAi` → `PATCH …/status`，另一条路由）。
    def recorded() -> bool:
        steps = auto._rounds(client)[-1]["autoSteps"]
        assert body["decisions"] == [{"itemId": item, "decision": "reject"}], body
        assert [one["decisions"] for one in steps] == [[{"itemId": item, "decision": "reject"}]], steps
        return True

    return recorded


def _ai_mode(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> Callable[[], bool]:
    assert read_ai_mode(seeded)["mode"] != "continuous"
    _ok(TestClient(create_app(seeded)).put("/ai-mode", json={"mode": "continuous"}))
    return lambda: read_ai_mode(seeded)["mode"] == "continuous"


def _lock(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> Callable[[], bool]:
    body = _ok(TestClient(create_app(seeded)).post("/locks/toggle", json={"kind": "chapter", "id": "c3"}))
    return lambda: body["locks"] == [{"kind": "chapter", "id": "c3", "versionKey": None}] and bool(load_work(seeded)["locks"])


CALLS: dict[str, Callable[[Path, pytest.MonkeyPatch], Callable[[], bool]]] = {
    "POST /agent/chat": _chat,
    "POST /agent/threads/{thread_id}/handoffs/{handoff_id}/approve": _approve,
    "POST /agent/threads/{thread_id}/handoffs/{handoff_id}/record": _record,
    "POST /agent/threads/{thread_id}/auto-step": _auto_reject,
    "PUT /ai-mode": _ai_mode,
    "POST /locks/toggle": _lock,
}


def _book_for(name: str, seeded: Path) -> Path:
    """「加入提议列表」那一条用 `test_unrecorded_prose` 那一本三回的书（交接单夹具照它写），别的用《巡夜录》。"""
    if name.endswith("/record"):
        from .test_writer_handoff import make_book
        return make_book(seeded.parent)
    return seeded


def test_the_six_are_the_ones_in_the_order_and_are_marked_skip() -> None:
    assert sorted(CALLS) == sorted(SIX)
    marks = {f"{method} {route.path}": history_point_of(route) for route in create_app().routes
             if isinstance(route, APIRoute) for method in route.methods or set()}
    assert {name: marks.get(name) for name in SIX} == dict.fromkeys(SIX, False)


# —— 判据 1：今天没写过字，六条各调一次：不打点、不记今日起点 ——

@pytest.mark.parametrize("name", list(CALLS))
def test_one_of_the_six_on_an_untouched_book_adds_no_history_version_and_no_today_baseline(
    name: str, seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    package = _book_for(name, seeded)
    _untouched(package)
    took_effect = CALLS[name](package, monkeypatch)
    assert took_effect(), f"{name} 没生效"
    _untouched(package)


# —— 判据 2：AI 采纳一条正文提议（聊天里 / 全自动一步 / `/mcp`）：写之前有点、有起点，「今日 +N」对 ——

def _check_adopted_before_and_after(package: Path, before_text: str, before_total: int, new_text: str) -> None:
    autosave.wait_idle()
    assert "session" in _sources(package)
    assert _snapshot_text(package, "session") == before_text  # 点是写之前那一刻的书
    assert new_text in _chapter(package)["text"] and new_text not in before_text
    today = _today(TestClient(create_app(package)))
    assert today["baseline"] == before_total
    assert today["total"] - today["baseline"] == manuscript_character_count(new_text) > 0


NEW = "信封上没有落款，只压着一道折痕。"


def test_ai_adopting_in_chat_takes_the_point_and_baseline_before_it_writes(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    client = TestClient(create_app(seeded))
    before_text, before_total = _chapter(seeded)["text"], int(_today(client)["total"])
    last = len(_paragraphs(before_text))
    _say(client, monkeypatch, [
        [("read_chapter", {"chapter_id": "c3"})],
        [("propose_text_change", {"chapter_id": "c3", "action": "insert_after", "after_paragraph": last,
                                  "head": _head(before_text, last), "new_text": NEW, "rationale": "接一段"})],
        lambda messages: _decide(_item_id_from_last_tool_return(messages)),
    ], words="第三章末尾接一段，写完直接用")
    assert [one["outcome"] for one in _decided(seeded)] == ["adopted"]
    _check_adopted_before_and_after(seeded, before_text, before_total, NEW)


def _text_proposal(package: Path, thread: str, words: str, round_id: str = "round-proposals") -> str:
    """在这条对话里记一条「在第 3 章末尾接一段」（同 AI 的提议工具在进程里调的那一个）。"""
    text = _chapter(package)["text"]
    last = len(_paragraphs(text))
    return str(agent_tools.propose_text_change(str(package), thread, round_id, "c3", rationale="接一段", after_paragraph=last,
                                               head=_head(text, last), new_text=words)["item"]["id"])


def test_the_auto_step_adopting_takes_the_point_and_baseline_before_it_writes(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    package, client = seeded, _auto_book(seeded, monkeypatch)
    item = _text_proposal(package, auto.THREAD, NEW)
    _untouched(package)
    before_text, before_total = _chapter(package)["text"], int(_today(client)["total"])
    auto._stand_in(monkeypatch, auto._StandIn({"decisions": [{"itemId": item, "decision": "adopt"}], "next": auto.SAY}))
    body = _ok(auto._step(client))
    assert body["decisions"][0]["result"]["outcome"] == "adopted", body
    _check_adopted_before_and_after(package, before_text, before_total, NEW)


def test_adopting_over_mcp_takes_the_point_and_baseline_before_it_writes(seeded: Path) -> None:
    app = create_app(seeded)
    before_text, before_total = _chapter(seeded)["text"], int(_today(TestClient(app))["total"])
    last = len(_paragraphs(before_text))

    async def body(client: Any) -> Any:
        started = await mcp._start(client, "第三章末尾接一段；可以，就采纳这一条")
        await mcp._call(client, "read_chapter", turn=started["turn"], chapter_id="c3")
        proposed = await mcp._call(client, "propose_text_change", turn=started["turn"], chapter_id="c3", action="insert_after",
                                   after_paragraph=last, head=_head(before_text, last), new_text=NEW, rationale="接一段")
        assert "item" in proposed, proposed
        return await mcp._call(client, "decide_proposals", turn=started["turn"], author_words="可以，就采纳这一条",
                               decisions=[{"item_id": proposed["item"]["id"], "decision": "adopt"}])

    result, _ = mcp._run(app, body)
    assert [row["outcome"] for row in result["results"]] == ["adopted"], result
    _check_adopted_before_and_after(seeded, before_text, before_total, NEW)


# —— 判据 3：一整天只靠 AI 采纳写书，离上一份满一小时：有每小时那一份，存的是采纳以后的书 ——

def test_adopting_only_still_gets_the_hourly_save_and_it_holds_the_adopted_text(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    client = TestClient(create_app(seeded))
    first = _text_proposal(seeded, CHAT_THREAD, "头一段。", "round-first")  # 两条各在一轮：各是一个变更集，各打一份「应用变更前」
    _say(client, monkeypatch, [_decide(first)])
    autosave.wait_idle()
    assert _sources(seeded) == ["before-apply", "session"]  # 头一趟采纳：当天第一次改动前、应用变更前
    # 拨钟：离上面那两份过了一小时。后台存那一份不再等一秒就动手（`AFTER_WRITE_SECONDS`），而采纳写书慢一点：
    # 存那一份要是不等这一趟采纳写完（`autosave._save` 等采纳锁），存到的就是采纳之前的书。
    real = autosave.clock()
    monkeypatch.setattr(autosave, "clock", lambda: real + history_module.AUTOSAVE_INTERVAL_SECONDS + 1)
    monkeypatch.setattr(autosave, "AFTER_WRITE_SECONDS", 0.0)
    slow_apply = history_module.before_apply

    def before_apply(*args: Any, **kwargs: Any) -> Any:
        import time
        time.sleep(0.5)
        return slow_apply(*args, **kwargs)

    monkeypatch.setattr(history_module, "before_apply", before_apply)
    second = _text_proposal(seeded, CHAT_THREAD, NEW, "round-second")
    _say(client, monkeypatch, [_decide(second)])
    assert autosave.wait_idle()
    assert _sources(seeded) == ["before-apply", "before-apply", "hourly", "session"]
    assert NEW in _snapshot_text(seeded, "hourly")


# —— 判据 4：写过字以后再做这六样：点和起点一样不多、一样不少 ——

@pytest.mark.parametrize("name", list(CALLS))
def test_one_of_the_six_after_writing_leaves_the_point_and_baseline_as_they_were(
    name: str, seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    package = _book_for(name, seeded)
    client = TestClient(create_app(package))
    text = _chapter(package, "c2")["text"]
    _ok(client.put("/chapters/c2/text", json={"text": f"{text}\n先写一句。"}))
    autosave.wait_idle()
    versions, baseline = list_versions(package), daily_words.baseline(package)
    assert [one["source"] for one in versions] == ["session"] and baseline is not None
    assert CALLS[name](package, monkeypatch)(), f"{name} 没生效"
    autosave.wait_idle()
    assert list_versions(package) == versions
    assert daily_words.baseline(package) == baseline
