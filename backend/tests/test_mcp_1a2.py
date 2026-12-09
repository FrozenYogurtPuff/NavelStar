"""MCP 第一步 1a-2：推送、交接单那一路、页面钥匙（作者 11-25 / 11-26；设计 docs/ai-decide/design-mcp.md 第四节、第五节 5.2 / 5.4、原则 P1 最后一行；
单子 order-mcp-1a2）。

外面那一路照旧拿官方 SDK 的客户端在内存里打（`test_mcp._run`）；推送、页面钥匙走真的 HTTP 那一层。`TestClient` 要等整个回包读完才交回，推送的流不会
自己完，所以经 `TestClient` 只读连上那一下立刻就有的几条（`ready`、补发、`reset`，流读够条数就收）；来一条推一条、页面关了放手，起一个真的 uvicorn 测。
"""
from __future__ import annotations

import asyncio
import json
import socket
import sqlite3
import threading
import time
from collections.abc import AsyncGenerator, Awaitable, Callable
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from mcp import Client

from backend import events as events_module
from backend import mcp_server, mcp_text, page_key, settings
from backend.app import create_app
from backend.collab import set_ai_mode, set_global_lock
from backend.locks import toggle_lock
from backend.storage import load_work, read_revision

from .test_mcp import (
    CHAPTER,
    INITIALIZE,
    MCP_HEADERS,
    _adopt,
    _call,
    _items,
    _outline,
    _propose_outline_then,
    _run,
    _start,
)

LONG_PROSE = "\n".join(["火光从南市那边一直烧到巡夜司的墙根下，沈砚站在廊下看了很久。"] * 40)


@pytest.fixture
def app(seeded: Path) -> Any:
    return create_app(seeded)


def _events(app: Any) -> list[dict[str, Any]]:
    return list(app.state.events._buffer)


def _kinds(app: Any) -> list[tuple[str, str | None]]:
    return [(one["kind"], one.get("state") or one.get("status")) for one in _events(app)]


# ---------------------------------------------------------------------------
# 推送（第四节）
# ---------------------------------------------------------------------------


def test_each_kind_of_external_change_is_pushed_with_ids_only(app: Any, seeded: Path) -> None:
    async def body(client: Client) -> Any:
        started = await _start(client)
        turn = started["turn"]
        await _call(client, "propose_outline", turn=turn, scope="chapter", id="no-such", outline="x", rationale="r")  # 被拒的那一次
        proposed = await _call(client, "propose_outline", turn=turn, scope="chapter", id=CHAPTER, outline="AI 改过的章纲", rationale="r")
        await _call(client, "decide_proposals", turn=turn, author_words="可以，就采纳这一条", decisions=[{"item_id": proposed["item"]["id"], "decision": "adopt"}])
        await _call(client, "end_turn", turn=turn, reply="改了章纲。")
        await _call(client, "list_chapters", turn=turn)  # 收尾以后再调：退回、记进那本账
        return started

    started, _ = _run(app, body)
    events = _events(app)
    kinds = _kinds(app)
    assert ("rounds", "open") in kinds and ("rounds", "call") in kinds and ("rounds", "closed") in kinds
    assert any(one["kind"] == "rounds" and one.get("refused") is True and one.get("tool") == "propose_outline" for one in events)
    assert [one["kind"] for one in events].count("items") == 2  # 记了提议、采纳了（被拒的那一次不推）
    [book] = [one for one in events if one["kind"] == "book"]
    assert book["revision"] == read_revision(seeded)
    [refused] = [one for one in events if one["kind"] == "refused"]
    assert refused["tool"] == "list_chapters"
    assert all(one["threadId"] == started["conversation"] for one in events if one["kind"] in ("rounds", "items", "book"))
    assert all(one["generation"] == app.state.package_generation for one in events)
    # 只推编号：事件里没有书的内容、没有提议的内容。
    assert "AI 改过的章纲" not in json.dumps(events, ensure_ascii=False)
    assert [one["id"] for one in events] == list(range(1, len(events) + 1))


def _works_root() -> Path:
    from backend.settings import works_root

    root = works_root().expanduser()
    root.mkdir(parents=True, exist_ok=True)
    return root


def test_switching_the_open_book_pushes_the_new_generation(app: Any) -> None:
    _works_root()
    client = TestClient(app)
    made = client.post("/packages", json={"name": "另一本"})
    assert made.status_code == 200, made.text
    switched = client.post("/packages/select", json={"name": made.json()["name"]})
    assert switched.status_code == 200, switched.text
    [event] = [one for one in _events(app) if one["kind"] == "package"]
    assert event["generation"] == switched.json()["generation"] == app.state.package_generation


def test_the_revision_endpoint_follows_the_book(app: Any, seeded: Path) -> None:
    client = TestClient(app)
    before = client.get("/work/revision").json()
    assert before == {"revision": read_revision(seeded), "generation": app.state.package_generation}
    _run(app, _propose_outline_then(_adopt()))
    assert client.get("/work/revision").json()["revision"] > before["revision"]


def _frames(text: str) -> list[dict[str, Any]]:
    """SSE 回包拆成一条一条（`{"event", "id", "data"}`；注释行、`retry:` 那一块不算）。"""
    frames = []
    for block in text.split("\n\n"):
        fields: dict[str, Any] = {}
        for line in block.splitlines():
            key, _, value = line.partition(": ")
            if key in ("event", "id"):
                fields[key] = value
            elif key == "data":
                fields["data"] = json.loads(value)
        if "event" in fields:
            frames.append(fields)
    return frames


FRAME_WAIT = 5.0


def _first_frames(app: Any, monkeypatch: pytest.MonkeyPatch, headers: dict[str, str], count: int) -> tuple[Any, list[dict[str, Any]]]:
    """经 `TestClient` 连 `/events`，读够 `count` 条就收（真的流照旧走：路由、页面钥匙那一道、`events.stream`，只是收在第 `count` 条后面）。
    下一条 `FRAME_WAIT` 秒还没来也收：该有的那几条没发，由调用方的断言报出来，不挂住（`TestClient` 断不了这条流）。"""
    import backend.routes.work as work_routes  # `/events` 搬进了 routes/work.py（SPLITROUTES）

    real = events_module.stream  # 不拿 app 里那个名字：同一个测试连两次时它已经是上一次换上的这一层

    async def first(*args: Any) -> AsyncGenerator[str, None]:
        inner = real(*args)
        sent = 0
        try:
            while sent < count:
                try:
                    chunk = await asyncio.wait_for(inner.__anext__(), timeout=FRAME_WAIT)
                except (StopAsyncIteration, TimeoutError):
                    return
                yield chunk
                sent += chunk.startswith(("event: ", "id: "))
        finally:
            await inner.aclose()

    monkeypatch.setattr(work_routes, "event_stream", first)
    response = TestClient(app).get("/events", headers=headers)
    assert response.status_code == 200, response.text
    return response, _frames(response.text)


def test_a_page_connecting_gets_ready_with_the_generation_and_revision(app: Any, seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    response, [ready] = _first_frames(app, monkeypatch, {}, 1)
    assert response.headers["content-type"].startswith("text/event-stream")
    assert response.headers["cache-control"] == "no-store"
    assert response.text.startswith(f"retry: {events_module.RETRY_MS}\n\n")
    assert ready == {"event": "ready", "data": {"generation": app.state.package_generation, "revision": read_revision(seeded), "lastId": 0}}
    assert app.state.events.listeners == 0  # 流收了，那一个页面也放了


def test_a_reconnect_gets_what_it_missed_and_nothing_older(app: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    for index in range(5):
        app.state.events.publish("items", generation=app.state.package_generation, threadId=f"t{index}")
    _, frames = _first_frames(app, monkeypatch, {"Last-Event-ID": "3"}, 3)
    assert frames[0]["event"] == "ready" and frames[0]["data"]["lastId"] == 5
    assert [(one["event"], one["id"], one["data"]["threadId"]) for one in frames[1:]] == [("items", "4", "t3"), ("items", "5", "t4")]


def test_a_reconnect_that_missed_too_much_is_told_to_reload_everything(app: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(events_module, "BUFFER", 3)
    app.state.events = events_module.Broadcaster()
    for index in range(6):
        app.state.events.publish("items", generation=0, threadId=f"t{index}")
    _, frames = _first_frames(app, monkeypatch, {"Last-Event-ID": "1"}, 2)
    assert [one["event"] for one in frames] == ["ready", "reset"]
    # 留着的最早那一条的前一条还接得上：不 reset，照补。
    _, frames = _first_frames(app, monkeypatch, {"Last-Event-ID": "3"}, 4)
    assert [one["event"] for one in frames] == ["ready", "items", "items", "items"]


def test_a_live_page_gets_each_event_as_it_happens_and_a_closed_page_is_let_go(app: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    import uvicorn

    monkeypatch.setattr(events_module, "HEARTBEAT_SECONDS", 0.1)
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    # `log_config=None`：不让 uvicorn 接管日志（它缺省的那一份会改 `uvicorn.*` 几个 logger，后端的日志记在 `uvicorn.error` 上，同一个进程里后面的
    # caplog 就收不到了）。
    server = uvicorn.Server(uvicorn.Config(app, log_config=None, lifespan="off"))
    thread = threading.Thread(target=server.run, kwargs={"sockets": [sock]}, daemon=True)
    thread.start()
    broadcaster = app.state.events
    try:
        deadline = time.monotonic() + 10
        while not server.started:
            assert time.monotonic() < deadline, "uvicorn 没起来"
            time.sleep(0.02)
        with httpx.Client(base_url=f"http://127.0.0.1:{port}", timeout=5, trust_env=False) as client, client.stream("GET", "/events") as response:
            assert response.status_code == 200
            lines = response.iter_lines()
            assert next(line for line in lines if line.startswith("event: ")) == "event: ready"
            while broadcaster.listeners != 1:
                assert time.monotonic() < deadline, "页面没挂上"
                time.sleep(0.02)
            broadcaster.publish("items", generation=app.state.package_generation, threadId="t-live")  # 从别的线程发（同外面那一路的工具线程）
            assert next(line for line in lines if line.startswith("event: ")) == "event: items"
            data = json.loads(next(line for line in lines if line.startswith("data: ")).removeprefix("data: "))
            assert data["threadId"] == "t-live"
        deadline = time.monotonic() + 5
        while broadcaster.listeners != 0:  # 页面关了：下一次心跳看出来，放掉它的队列
            assert time.monotonic() < deadline, "页面关了以后还挂着"
            time.sleep(0.05)
    finally:
        server.should_exit = True
        thread.join(10)


def test_the_heartbeat_lets_go_of_a_page_that_is_gone(monkeypatch: pytest.MonkeyPatch) -> None:
    """心跳那一下看连接还在不在、不在就收（放掉这个页面的队列）。上面那一条真 uvicorn 碰不到它：uvicorn h11 报的 ASGI spec 是 2.3，Starlette 的
    `StreamingResponse` 自己另起一个任务等 `http.disconnect`、页面一关就把流取消了；spec 2.4 以上的服务器 Starlette 只等 `send` 抛错，uvicorn
    断开以后 `send` 静默返回（不抛），那时就全靠心跳这一下。所以直接打 `events.stream`。"""
    monkeypatch.setattr(events_module, "HEARTBEAT_SECONDS", 0.05)
    broadcaster = events_module.Broadcaster()
    gone = asyncio.Event()

    async def disconnected() -> bool:
        return gone.is_set()

    async def main() -> list[str]:
        stream = events_module.stream(broadcaster, None, {"generation": 0, "revision": None}, disconnected)
        chunks = [await stream.__anext__(), await stream.__anext__()]  # retry、ready
        assert broadcaster.listeners == 1
        chunks.append(await asyncio.wait_for(stream.__anext__(), 2))  # 还连着：心跳发一行注释
        gone.set()
        with pytest.raises(StopAsyncIteration):
            await asyncio.wait_for(stream.__anext__(), 2)  # 断了：下一次心跳看出来，流自己收
        return chunks

    chunks = asyncio.run(main())
    assert chunks[2] == ": ping\n\n"
    assert broadcaster.listeners == 0


def test_events_published_from_another_thread_reach_a_listener() -> None:
    broadcaster = events_module.Broadcaster()

    async def main() -> dict[str, Any]:
        queue, replay, reset = broadcaster.subscribe(None)
        assert replay == [] and reset is False
        await asyncio.to_thread(broadcaster.publish, "items", generation=1, threadId="t", refused=None)
        return await asyncio.wait_for(queue.get(), timeout=2)

    event = asyncio.run(main())
    assert event == {"id": 1, "kind": "items", "generation": 1, "threadId": "t"}  # 空着的格不带
    with pytest.raises(ValueError):
        broadcaster.publish("nonsense")


# ---------------------------------------------------------------------------
# 交接单那一路（第五节 5.4）
# ---------------------------------------------------------------------------

HANDOFF_ARGS: dict[str, Any] = {
    "action": "insert_after", "chapter_id": CHAPTER, "after_paragraph": 0, "head": "",
    "goal": "南市起火、沈砚赶到：一整场戏，从火光写到他进巷口", "viewpoint": "沈砚", "characters": ["沈砚"], "length": 2000,
    "notes": {"approach": "先写火光，再写人", "details": ["此刻是夜里"], "open_questions": []}, "rationale": "作者要一整场戏",
}


def test_the_handoff_tool_reads_the_external_way_and_fits_codex() -> None:
    from pydantic_ai.toolsets.function import FunctionToolset

    from backend import agent as agent_module

    agent_module._get_agent()
    toolset: Any = FunctionToolset()
    agent_module._register_tools(toolset)
    raw = {name: json.dumps(one.tool_def.parameters_json_schema, ensure_ascii=False) for name, one in toolset.tools.items()}
    # 每一条换法都还对得上网页那一路的原文（原文改了、换法没跟上，会悄悄不换）。
    for old in mcp_text.DESCRIPTION_SWAPS:
        assert any(old in text for text in raw.values()), old
    catalog = mcp_server.build_catalog()
    schema = catalog["draft_handoff"].tool.input_schema
    text = json.dumps(schema, ensure_ascii=False)
    assert "正文模型" not in text and "交接包" not in text  # 外面没有正文模型：批准以后是外面的模型自己照写作要求写
    assert len(text.encode()) < 5000
    original = toolset.tools["draft_handoff"].tool_def.parameters_json_schema
    assert set(schema["required"]) == set(original["required"]) | {mcp_text.TURN_FIELD}
    assert set(schema["properties"]) == set(original["properties"]) | {mcp_text.TURN_FIELD}
    assert '"default": null' not in text and "default" not in schema["properties"]["handoff_id"]


def _draft(client: Client, turn: str, **extra: Any) -> Awaitable[dict[str, Any]]:
    return _call(client, "draft_handoff", turn=turn, **{**HANDOFF_ARGS, **extra})


def _handoff(seeded: Path, handoff_id: str) -> dict[str, Any]:
    from backend.handoff_store import list_handoffs

    conn = sqlite3.connect(seeded / "collab.sqlite3")
    try:
        threads = [row[0] for row in conn.execute("SELECT id FROM thread")]
    finally:
        conn.close()
    found = [one for thread in threads for one in list_handoffs(str(seeded), thread) if one["id"] == handoff_id]
    assert len(found) == 1, handoff_id
    return found[0]


def _expected_requirements(seeded: Path, thread: str, handoff_id: str) -> str:
    """照网页那一路正文模型拿到的那一份现拼（`writer.build_package`：批准之后、开写之前那一下的书）。"""
    from backend import handoff_store
    from backend import writer as writer_module

    handoff = writer_module.handoff_from_dict(handoff_store.sheet(str(seeded), thread, handoff_id))
    placed = writer_module.check_spot(str(seeded), thread, handoff, follow_book=True)
    package = writer_module.build_package(placed["handoff"], package=str(seeded), thread_id=thread, work=load_work(seeded), book=placed["book"],
                                          context_text="", author_words=handoff_store.author_words(str(seeded), thread, handoff_id),
                                          focus={"kind": "work"})
    return f"{mcp_text.REQUIREMENTS_HEAD}\n\n{package.system}\n\n{package.prompt}"


def _whole_scene(seeded: Path) -> Callable[[Client], Awaitable[Any]]:
    async def body(client: Client) -> Any:
        started = await _start(client, "接着第3章写一整场戏，两千字左右")
        turn = started["turn"]
        drafted = await _draft(client, turn)
        assert "error" not in drafted, drafted
        writing = await _call(client, "start_writing", turn=turn, handoff_id=drafted["handoff_id"], version=drafted["version"])
        if "error" in writing:
            return drafted, writing, None, None
        expected = await asyncio.to_thread(_expected_requirements, seeded, started["conversation"], drafted["handoff_id"])
        submitted = await _call(client, "submit_prose", turn=turn, handoff_id=drafted["handoff_id"], prose=LONG_PROSE)
        again = await _call(client, "submit_prose", turn=turn, handoff_id=drafted["handoff_id"], prose=LONG_PROSE)
        return drafted, writing, expected, (submitted, again)

    return body


@pytest.mark.parametrize("mode", ["auto", "legacy"], ids=["2026-07-28", "2025-era"])
def test_a_whole_scene_goes_draft_then_author_approval_then_requirements_then_a_proposal(app: Any, seeded: Path, mode: str) -> None:
    settings.set_mcp_confirm_elicit(True)
    before = load_work(seeded)
    (drafted, writing, expected, (submitted, again)), asked = _run(app, _whole_scene(seeded), mode=mode)
    # 作者在弹框里批准（框里是后台照交接单写的那几行）。
    assert len(asked) == 1 and "批准这张交接单" in asked[0] and "南市起火" in asked[0]
    # 写作要求就是交给正文模型的那一份。
    assert writing["requirements"] == expected
    # 交回的正文记成一条正文提议，不受 800 字的限；书一个字没动；一次批准只收一次。
    assert len(LONG_PROSE) > 800
    assert "error" not in submitted, submitted
    assert again == {"error": "not_writing", "message": mcp_text.NOT_WRITING}
    assert [row["kind"] for row in _items(seeded)] == ["text.insert"]
    assert load_work(seeded)["chapters"] == before["chapters"]
    stored = _handoff(seeded, drafted["handoff_id"])
    assert stored["status"] == "written" and stored["proposalItemId"] == _items(seeded)[0]["id"]
    kinds = _kinds(app)
    assert ("handoffs", "pending") in kinds and ("handoffs", "writing") in kinds and ("handoffs", "written") in kinds
    assert ("items", None) in kinds[kinds.index(("handoffs", "written")):]


@pytest.mark.parametrize("mode", ["auto", "legacy"], ids=["2026-07-28", "2025-era"])
def test_default_confirm_elicit_off_approves_handoff_directly_without_elicitation(app: Any, seeded: Path, mode: str) -> None:
    """默认关闭弹框确认时，即便客户端回调必拒（模拟 Antigravity CLI），`start_writing` 也直接批准开写且不触发弹框；过期版本号仍被拒绝。"""
    assert settings.mcp_confirm_elicit() is False

    async def body(client: Client) -> Any:
        started = await _start(client, "接着第3章写一整场戏，两千字左右")
        turn = started["turn"]
        drafted = await _draft(client, turn)
        stale = await _call(client, "start_writing", turn=turn, handoff_id=drafted["handoff_id"], version=drafted["version"] + 1)
        writing = await _call(client, "start_writing", turn=turn, handoff_id=drafted["handoff_id"], version=drafted["version"])
        expected = await asyncio.to_thread(_expected_requirements, seeded, started["conversation"], drafted["handoff_id"])
        submitted = await _call(client, "submit_prose", turn=turn, handoff_id=drafted["handoff_id"], prose=LONG_PROSE)
        return drafted, stale, writing, expected, submitted

    (drafted, stale, writing, expected, submitted), asked = _run(
        app, body, answer="decline", mode=mode, client_name="antigravity-client",
    )
    assert asked == []
    assert stale["error"] == "handoff_conflict"
    assert writing["requirements"] == expected
    assert "error" not in submitted, submitted
    assert _handoff(seeded, drafted["handoff_id"])["status"] == "written"


@pytest.mark.parametrize("answer", ["decline", "cancel"])
def test_without_the_authors_approval_nothing_is_written(app: Any, seeded: Path, answer: str) -> None:
    settings.set_mcp_confirm_elicit(True)
    (drafted, writing, _, after), asked = _run(app, _whole_scene(seeded), answer=answer)
    assert writing == {"error": "not_approved", "message": mcp_text.HANDOFF_NOT_APPROVED}
    assert after is None and len(asked) == 1
    assert _handoff(seeded, drafted["handoff_id"])["status"] == "pending"
    assert ("handoffs", "writing") not in _kinds(app)
    assert _items(seeded) == []


def test_a_stale_version_or_read_only_mode_stops_the_approval(app: Any, seeded: Path) -> None:
    settings.set_mcp_confirm_elicit(True)
    async def body(client: Client) -> Any:
        started = await _start(client)
        turn = started["turn"]
        drafted = await _draft(client, turn)
        stale = await _call(client, "start_writing", turn=turn, handoff_id=drafted["handoff_id"], version=drafted["version"] + 1)
        set_global_lock(seeded, True)
        locked = await _call(client, "start_writing", turn=turn, handoff_id=drafted["handoff_id"], version=drafted["version"])
        return drafted, stale, locked

    (drafted, stale, locked), asked = _run(app, body)
    assert stale["error"] == "handoff_conflict" and f"第 {drafted['version'] + 1} 版" in stale["message"]
    assert locked == {"error": "readonly", "message": mcp_text.READONLY_REFUSED}
    assert asked == []
    assert _handoff(seeded, drafted["handoff_id"])["status"] == "pending"


def test_a_locked_chapter_stops_the_approval_before_the_author_is_asked(app: Any, seeded: Path) -> None:
    settings.set_mcp_confirm_elicit(True)
    async def body(client: Client) -> Any:
        started = await _start(client)
        drafted = await _draft(client, started["turn"])
        toggle_lock(seeded, "chapter", CHAPTER)
        return drafted, await _call(client, "start_writing", turn=started["turn"], handoff_id=drafted["handoff_id"], version=drafted["version"])

    (drafted, refused), asked = _run(app, body)
    assert refused.get("error") and "锁定" in refused["message"], refused
    assert asked == []
    assert _handoff(seeded, drafted["handoff_id"])["status"] == "pending"


def test_prose_that_cannot_be_recorded_goes_back_to_pending_and_is_kept(app: Any, seeded: Path) -> None:
    async def body(client: Client) -> Any:
        started = await _start(client)
        turn = started["turn"]
        drafted = await _draft(client, turn)
        await _call(client, "start_writing", turn=turn, handoff_id=drafted["handoff_id"], version=drafted["version"])
        toggle_lock(seeded, "chapter", CHAPTER)  # 批准以后作者把那一章锁了：交回来时照样核锁
        return drafted, await _call(client, "submit_prose", turn=turn, handoff_id=drafted["handoff_id"], prose=LONG_PROSE)

    (drafted, refused), _ = _run(app, body)
    assert refused.get("error"), refused
    assert "锁定" in refused["message"] and refused["message"].endswith(mcp_text.PROSE_NOT_RECORDED)
    stored = _handoff(seeded, drafted["handoff_id"])
    assert stored["status"] == "pending" and stored["unrecordedProse"] and stored["lastError"]
    assert _items(seeded) == []
    assert ("handoffs", "pending") in _kinds(app)[-3:]


def test_after_approval_small_text_changes_are_still_capped_and_need_reading(app: Any, seeded: Path) -> None:
    async def body(client: Client) -> Any:
        earlier = await _start(client)
        read = await _call(client, "read_chapter", turn=earlier["turn"], chapter_id=CHAPTER)
        head = next(line for line in read["paragraphs"] if line.startswith("[2]")).removeprefix("[2]").strip()[:12]
        started = await _start(client, "写一整场戏", conversation=earlier["conversation"])  # 上一轮读的不算（`seen` 不跨轮）
        turn = started["turn"]
        drafted = await _draft(client, turn)
        await _call(client, "start_writing", turn=turn, handoff_id=drafted["handoff_id"], version=drafted["version"])
        unread = await _call(client, "propose_text_change", turn=turn, chapter_id=CHAPTER, action="replace_range", from_paragraph=2,
                             to_paragraph=2, head=head, new_text="短的。", rationale="r")
        await _call(client, "read_chapter", turn=turn, chapter_id=CHAPTER)
        long = await _call(client, "propose_text_change", turn=turn, chapter_id=CHAPTER, action="insert_after", after_paragraph=0,
                           head="", new_text=LONG_PROSE, rationale="r")
        return unread, long

    (unread, long), _ = _run(app, body)
    assert unread.get("error") and "这一轮你还没读过" in unread["message"], unread  # 先读后改（D-1）
    assert long["error"] == "too_long"
    assert _items(seeded) == []


def test_submitting_without_start_writing_is_refused(app: Any, seeded: Path) -> None:
    async def body(client: Client) -> Any:
        started = await _start(client)
        drafted = await _draft(client, started["turn"])
        return await _call(client, "submit_prose", turn=started["turn"], handoff_id=drafted["handoff_id"], prose=LONG_PROSE)

    refused, _ = _run(app, body)
    assert refused == {"error": "not_writing", "message": mcp_text.NOT_WRITING}
    assert _items(seeded) == []


def _drafted_outside(app: Any) -> tuple[dict[str, Any], dict[str, Any]]:
    holder: dict[str, Any] = {}

    async def draft(client: Client) -> Any:
        holder["started"] = await _start(client)
        holder["drafted"] = await _draft(client, holder["started"]["turn"])

    _run(app, draft)
    return holder["started"], holder["drafted"]


def test_an_author_approval_on_the_web_skips_the_box(app: Any, seeded: Path) -> None:
    settings.set_mcp_confirm_elicit(True)
    started, drafted = _drafted_outside(app)
    approved = TestClient(app).post(f"/agent/threads/{started['conversation']}/handoffs/{drafted['handoff_id']}/approve",
                                    json={"version": drafted["version"]})
    assert approved.status_code == 200, approved.text
    assert approved.json()["status"] == "writing"
    assert ("handoffs", "approved") in _kinds(app)

    async def write(client: Client) -> Any:
        again = await _start(client, "写吧", conversation=started["conversation"])
        writing = await _call(client, "start_writing", turn=again["turn"], handoff_id=drafted["handoff_id"], version=drafted["version"])
        submitted = await _call(client, "submit_prose", turn=again["turn"], handoff_id=drafted["handoff_id"], prose=LONG_PROSE)
        return writing, submitted

    (writing, submitted), asked = _run(app, write)
    assert asked == []  # 网页上批准过，不再弹框
    assert writing["requirements"].startswith(mcp_text.REQUIREMENTS_HEAD)
    assert "error" not in submitted, submitted
    assert _handoff(seeded, drafted["handoff_id"])["status"] == "written"


def test_the_web_approval_is_checked_like_the_box(app: Any, seeded: Path) -> None:
    started, drafted = _drafted_outside(app)
    url = f"/agent/threads/{started['conversation']}/handoffs/{drafted['handoff_id']}/approve"
    client = TestClient(app)
    stale = client.post(url, json={"version": drafted["version"] + 1})
    assert stale.status_code == 409 and stale.json()["error"] == "handoff_conflict"
    set_global_lock(seeded, True)
    locked = client.post(url, json={"version": drafted["version"]})
    assert locked.status_code == 409 and locked.json() == {"error": "handoff_refused", "detail": mcp_text.READONLY_REFUSED}
    assert _handoff(seeded, drafted["handoff_id"])["status"] == "pending"
    assert app.state.mcp.writing == {}


def test_the_web_approve_route_is_only_for_external_conversations(app: Any, seeded: Path) -> None:
    started, drafted = _drafted_outside(app)
    conn = sqlite3.connect(seeded / "collab.sqlite3")
    try:  # 同一条对话、同一张交接单，只是不再记着是外面开的（等于网页里的对话）
        conn.execute("DELETE FROM thread_source WHERE thread_id=?", (started["conversation"],))
        conn.commit()
    finally:
        conn.close()
    refused = TestClient(app).post(f"/agent/threads/{started['conversation']}/handoffs/{drafted['handoff_id']}/approve",
                                   json={"version": drafted["version"]})
    assert refused.status_code == 404
    assert _handoff(seeded, drafted["handoff_id"])["status"] == "pending"


def test_an_approval_nobody_comes_back_for_is_released_after_the_wait(app: Any, seeded: Path) -> None:
    async def body(client: Client) -> Any:
        started = await _start(client)
        turn = started["turn"]
        drafted = await _draft(client, turn)
        await _call(client, "start_writing", turn=turn, handoff_id=drafted["handoff_id"], version=drafted["version"])
        for held in app.state.mcp.writing.values():
            held.since = time.monotonic() - mcp_server.WRITING_SECONDS - 1
        await _call(client, "list_chapters", turn=turn)  # 下一次调用那一下收拾
        late = await _call(client, "submit_prose", turn=turn, handoff_id=drafted["handoff_id"], prose=LONG_PROSE)
        return drafted, late

    (drafted, late), _ = _run(app, body)
    assert late == {"error": "not_writing", "message": mcp_text.NOT_WRITING}
    stored = _handoff(seeded, drafted["handoff_id"])
    assert stored["status"] == "pending" and stored["lastError"] == {"message": mcp_text.WRITING_TIMED_OUT}
    assert app.state.mcp.writing == {}


def test_the_continuous_mode_does_not_write_on_draft_outside(app: Any, seeded: Path) -> None:
    set_ai_mode(seeded, "continuous")

    async def body(client: Client) -> Any:
        started = await _start(client)
        return started, await _draft(client, started["turn"])

    (started, drafted), _ = _run(app, body)
    assert started["mode"] == "continuous" and "起草了交接单也一样等作者批准" in started["opening"]
    assert "error" not in drafted, drafted
    assert _handoff(seeded, drafted["handoff_id"])["status"] == "pending"
    assert _items(seeded) == []


def test_the_start_turn_opening_shows_handoffs_waiting_for_approval_the_external_way(app: Any) -> None:
    async def body(client: Client) -> Any:
        first = await _start(client)
        await _draft(client, first["turn"])
        return await _start(client, "看看交接单", conversation=first["conversation"])

    second, _ = _run(app, body)
    opening = second["opening"]
    assert "南市起火" in opening and mcp_text.PENDING_HANDOFFS_SWAP[1] in opening
    assert mcp_text.PENDING_HANDOFFS_SWAP[0] not in opening


# ---------------------------------------------------------------------------
# 页面钥匙（原则 P1 最后一行，第十三节第 2 条）
# ---------------------------------------------------------------------------


WRITES = {page_key.WRITE_HEADER.decode("latin-1"): "1"}
"""网页每一笔写请求都带的那个头（`page_key.WRITE_HEADER`，单子 WRITEHEADER）：下面扮网页拿 cookie 写的那几条自己带上。"""


def _bare(app: Any, **kwargs: Any) -> TestClient:
    """不带页面钥匙的客户端（conftest 默认给每个 TestClient 的写接口带上；本机上别的程序的样子）。写接口要的那个头也不带。"""
    client = TestClient(app, **kwargs)
    client.bare = True  # type: ignore[attr-defined]
    return client


def test_a_write_without_the_page_key_is_refused_and_the_book_untouched(app: Any, seeded: Path) -> None:
    before = _outline(seeded)
    root = _works_root()
    for client in (_bare(app), _bare(app, base_url="http://127.0.0.1:8000")):
        refused = client.put(f"/chapters/{CHAPTER}/outline", json={"text": "curl 来的"})
        assert refused.status_code == 403
        assert refused.json() == {"error": "page_key", "detail": page_key.REFUSED}
        assert client.post("/api/packages", json={"name": "curl 建的"}).status_code == 403  # 便携版同源那一种写法
    assert _outline(seeded) == before
    assert not (root / "curl 建的.navelstar").exists()
    ok = TestClient(app).put(f"/chapters/{CHAPTER}/outline", json={"text": "网页来的"})
    assert ok.status_code == 200 and _outline(seeded) == "网页来的"


def test_reads_stay_open_but_the_ones_that_hand_out_secrets_need_the_key(app: Any) -> None:
    bare = _bare(app)
    for path in ("/work", "/settings/model", "/work/revision", "/packages"):
        assert bare.get(path).status_code == 200, path
    for path in ("/settings/mcp", "/api/settings/mcp", "/settings/mcp/", "/packages/export?modelSettings=1", "/data-migration/export/whatever"):
        refused = bare.get(path)
        assert refused.status_code == 403, path
        assert refused.json()["error"] == "page_key", path
    assert TestClient(app).get("/settings/mcp").status_code == 200


def test_a_browser_page_load_gets_the_key_and_writes_with_it(app: Any, seeded: Path) -> None:
    client = _bare(app)
    assert "set-cookie" not in client.get("/work").headers  # 不像浏览器的 GET 不发
    assert "set-cookie" not in client.get("/work", headers={"Sec-Fetch-Site": "cross-site", "Sec-Fetch-Mode": "cors"}).headers
    loaded = client.get("/work", headers={"Sec-Fetch-Site": "same-origin", "Sec-Fetch-Mode": "cors"})
    cookie = loaded.headers["set-cookie"]
    assert cookie.startswith(f"{page_key.COOKIE}=") and "HttpOnly" in cookie and "SameSite=Strict" in cookie and "Path=/" in cookie
    # 网页的写请求还带着写接口要的那个头（`page_key.WRITE_HEADER`，单子 WRITEHEADER；`_bare` 不替它带）。
    assert client.put(f"/chapters/{CHAPTER}/outline", json={"text": "页面打开以后写的"}, headers=WRITES).status_code == 200
    assert _outline(seeded) == "页面打开以后写的"
    again = client.get("/work", headers={"Sec-Fetch-Site": "same-origin", "Sec-Fetch-Mode": "cors"})
    assert "set-cookie" not in again.headers  # 手上已经是对的，不再发
    navigated = _bare(app).get("/", headers={"Sec-Fetch-Site": "none", "Sec-Fetch-Mode": "navigate"})
    assert navigated.headers.get("set-cookie", "").startswith(f"{page_key.COOKIE}=")  # 地址栏直接打开那一下也发


def test_checking_the_key_never_writes_the_settings_file(app: Any) -> None:
    """只有浏览器打开页面那一下生成钥匙、写设置；被拒的、带开发钥匙的、带着 cookie 的都只读（「被拒什么都不改」那几条测试比设置文件的字节）。"""
    from backend.settings import user_settings_path

    path = user_settings_path()
    assert not path.exists()
    assert _bare(app).put(f"/chapters/{CHAPTER}/outline", json={"text": "curl 来的"}).status_code == 403
    guessed = _bare(app)
    guessed.cookies.set(page_key.COOKIE, "guessed")
    assert guessed.get("/settings/mcp").status_code == 403
    assert TestClient(app).delete("/settings/provider/profiles/no-such").status_code != 403  # 开发钥匙那一条：过了这一道（删一个不存在的档案什么都不改）
    assert not path.exists()
    _bare(app).get("/work", headers={"Sec-Fetch-Site": "same-origin", "Sec-Fetch-Mode": "cors"})
    assert path.exists()


def test_the_right_cookie_is_checked_without_rereading_the_settings_file(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """页面每一次 GET 都带着 cookie：对得上就不再读设置文件（不然每个请求一次线程 + 一次读文件）；对不上才重读一次。"""
    from backend import settings

    real = settings.stored_page_key
    reads: list[int] = []

    def counting() -> str | None:
        reads.append(1)
        return real()

    monkeypatch.setattr(settings, "stored_page_key", counting)
    app = create_app(seeded)
    page = _bare(app)
    browser = {"Sec-Fetch-Site": "same-origin", "Sec-Fetch-Mode": "cors"}
    page.get("/work", headers=browser)  # 打开页面：发 cookie
    for _ in range(5):
        assert page.get("/work", headers=browser).status_code == 200
    assert page.put(f"/chapters/{CHAPTER}/outline", json={"text": "页面写的"}, headers=WRITES).status_code == 200
    assert reads == []
    guessed = _bare(app)
    guessed.cookies.set(page_key.COOKIE, "guessed")
    assert guessed.put(f"/chapters/{CHAPTER}/outline", json={"text": "猜的"}).status_code == 403
    assert reads == [1]  # 对不上：重读一次，照拒


def test_a_wrong_cookie_is_refused(app: Any) -> None:
    client = _bare(app)
    client.cookies.set(page_key.COOKIE, "guessed")
    assert client.get("/settings/mcp").status_code == 403


def test_the_dev_key_only_counts_when_the_server_was_started_with_it(app: Any, monkeypatch: pytest.MonkeyPatch) -> None:
    header = {"X-NavelStar-Page-Key": "e2e-key"}
    monkeypatch.delenv(page_key.DEV_ENV, raising=False)
    assert _bare(app).get("/settings/mcp", headers=header).status_code == 403
    monkeypatch.setenv(page_key.DEV_ENV, "")
    assert _bare(app).get("/settings/mcp", headers={"X-NavelStar-Page-Key": ""}).status_code == 403  # 空串不算
    monkeypatch.setenv(page_key.DEV_ENV, "e2e-key")
    assert _bare(app).get("/settings/mcp", headers=header).status_code == 200
    assert _bare(app).get("/settings/mcp", headers={"X-NavelStar-Page-Key": "wrong"}).status_code == 403


def test_the_key_survives_a_restart(app: Any, seeded: Path) -> None:
    from backend.settings import page_key as key_of

    first = key_of()
    assert len(first) >= 32
    client = _bare(create_app(seeded))
    client.cookies.set(page_key.COOKIE, first)
    assert client.get("/settings/mcp").status_code == 200
    assert key_of() == first


def test_the_mcp_endpoint_is_not_behind_the_page_key(app: Any) -> None:
    with TestClient(app, base_url="http://127.0.0.1:8000") as client:
        key = client.get("/settings/mcp").json()["key"]
        client.bare = True  # type: ignore[attr-defined]
        client.cookies.clear()
        ok = client.post("/mcp", json=INITIALIZE, headers={**MCP_HEADERS, "Authorization": f"Bearer {key}"})
        assert ok.status_code == 200, ok.text
