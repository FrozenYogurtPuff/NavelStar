"""删一轮、删整条对话（作者 10-07：「历史协作可以删除单轮，或删除整个thread」；order-fe-collab-delete）。

`DELETE /agent/threads/{thread_id}`、`DELETE /agent/threads/{thread_id}/rounds/{round_id}`：
- ~~一个事务里删掉那几轮的 `round`、`tool_call`、`context_snapshot`，它们提的 `change_set` / `change_item`，以及那几条提议的采纳记录指着的墓碑~~
  ——作者 11-10「删对话不再真删」（EXP-BATCH15 单 35）：挪进「已删除」，一样不删，协作栏、AI 看不见，「协作对话管理」里撤得回（`test_collab_manage.py`）；
- 回 `{deletedRounds, deletedItems}`（挪进已删除的轮次、提议条数）；不在、已经删了 404；那一轮（或这条对话里某一轮）还在跑 409，detail 是人话；
- **只动协作库**：已采纳进书里的改动留在书里，作品库的内容一行不动（比的是逻辑内容 `iterdump`，不比文件字节，理由在 `_work_dump` 上）。

夹具（样例书《巡夜录》）：
- t1：r1（一次工具调用；提议 A「删节点 n6」**已采纳**——真删了、带墓碑；提议 B 待处理）、r2（一次工具调用；提议 C 待处理）；
- t2：r3（提议 D 待处理）——别的对话，什么都不许少；
- 另有作者自己删 n4 留下的一份墓碑（不是哪张提议卡的），删对话不许碰它。
"""
from __future__ import annotations

import asyncio
import json
import sqlite3
from pathlib import Path
from typing import Any

import httpx2
import pytest
from fastapi.testclient import TestClient

import backend.agent as agent_module
import backend.settings as settings_module
from backend.app import create_app
from backend.change_set import append_item
from backend.collab import (
    CollaborationNotFound,
    RoundStillRunning,
    clear_round_running,
    delete_thread,
    mark_round_running,
    running_rounds,
    save_round,
)
from backend.storage import closed_after, connect


@pytest.fixture(autouse=True)
def _fresh_provider_memory(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings_module, "_EFFORT_CEILING", {})
    monkeypatch.setattr(settings_module, "_CACHE_KEY_UNSUPPORTED", set())


@pytest.fixture
def client(seeded: Path) -> TestClient:
    return TestClient(create_app(seeded))


def _save(package: Path, thread: str, round_id: str, said: str) -> None:
    from pydantic_ai.messages import ModelResponse, TextPart

    save_round(
        package, thread_id=thread, round_id=round_id, focus={"kind": "chapter", "id": "c3"},
        user_message=said, context_text=f"{said}的上下文",
        messages=[ModelResponse(parts=[TextPart(f"{said}的回答")])],
        tool_calls=[{"name": "read_card", "arguments": {"id": "k1"}, "result": {"title": "沈砚"}}],
    )


def _pending(package: Path, thread: str, round_id: str, name: str) -> str:
    item = append_item(
        package, thread_id=thread, round_id=round_id, kind="plan.node.rename",
        target={"id": "n1"}, payload={"title": name}, rationale=name, base={"title": "沈砚入巡夜司"},
    )
    return str(item["id"])


def _collab(package: Path, sql: str, params: tuple[Any, ...] = ()) -> list[tuple[Any, ...]]:
    conn = sqlite3.connect(package / "collab.sqlite3")
    try:
        return [tuple(row) for row in conn.execute(sql, params)]
    finally:
        conn.close()


def _count(package: Path, table: str, where: str = "1", params: tuple[Any, ...] = ()) -> int:
    return int(_collab(package, f"SELECT COUNT(*) FROM {table} WHERE {where}", params)[0][0])


def _work_dump(package: Path) -> list[str]:
    """作品库的**逻辑内容**（每张表每一行，`iterdump`）。「删协作记录不碰作品库」比的是它。

    ~~比 `work.sqlite3` + `-wal` 的文件字节~~（10-07 门槛 `-n auto` 下偶发红，CONTROL 让查根因）：作品库是 WAL 模式，**谁开着连接，
    旁边就挂着一个 `-wal`**，最后一个连接关掉那一下它才删掉——文件字节跟着「此刻有没有人开着这本书」变，和内容无关。当时的
    量法自己就开着一个：`with connect(...) as conn` 只管事务、不关连接（`storage.closed_after` 头上那一段），CPython 3.11 的
    连接要等垃圾回收才真关；回收恰好落在「删之前量」和「删之后量」之间，`-wal` 没了，字节就变了，主文件一个字节都没动。拉长那
    一步（两次量之间强制回收一次）复现得出：改前 10 次 10 次红，改后 10 次 0 次红。

    比逻辑内容才是这一条要问的事（删协作记录有没有改书里的任何一行）；连接用 `closed_after` 量完就关，不再留一个等回收的。
    """
    with closed_after(connect(package)) as conn:
        return list(conn.iterdump())


@pytest.fixture
def book(seeded: Path, client: TestClient) -> dict[str, str]:
    """建好上面那几条对话，交回各条提议的 id 和那两份墓碑。"""
    _save(seeded, "t1", "r1", "第一轮")
    _save(seeded, "t1", "r2", "第二轮")
    _save(seeded, "t2", "r3", "别的对话")
    # A：r1 提的「删节点 n6」，采纳时真删了（带墓碑），记进采纳记录。
    deleted = client.delete("/plan-nodes/n6?tombstone=1")
    assert deleted.status_code == 200, deleted.text
    adopted_tombstone = str(deleted.json()["tombstoneId"])
    adopted = append_item(seeded, thread_id="t1", round_id="r1", kind="plan.node.remove", target={"id": "n6"},
                          payload={}, rationale="删掉这一节", base={"exists": True, "id": "n6"})
    application = {"kind": "planNodeRemove", "targetId": "n6", "tombstoneId": adopted_tombstone}
    status = client.patch(f"/change-items/{adopted['id']}/status", json={"status": "adopted", "application": application})
    assert status.status_code == 200, status.text
    # 作者自己删 n4 留的墓碑：不是哪张卡的。
    own = client.delete("/plan-nodes/n4?tombstone=1")
    assert own.status_code == 200, own.text
    return {
        "A": str(adopted["id"]),
        "B": _pending(seeded, "t1", "r1", "B"),
        "C": _pending(seeded, "t1", "r2", "C"),
        "D": _pending(seeded, "t2", "r3", "D"),
        "adopted_tombstone": adopted_tombstone,
        "own_tombstone": str(own.json()["tombstoneId"]),
    }


def _items(package: Path) -> set[str]:
    return {str(row[0]) for row in _collab(package, "SELECT id FROM change_item")}


# ~~删一轮 / 删整条一行不剩（连墓碑一起）~~——作者 11-10「删对话不再真删」（EXP-BATCH15 单 35）：挪进「已删除」，一样不删；协作栏、AI 看不见，
# 「协作对话管理」里看得见、撤得回删除，墓碑还归那张卡。下面几条照新规矩改写（原来那几个名字：
# ~~test_delete_one_round_takes_its_messages_tools_and_proposals_and_nothing_else~~、
# ~~test_delete_a_round_keeps_the_adopted_change_in_the_book_and_drops_only_its_own_tombstone~~、~~test_delete_a_whole_thread~~、
# ~~test_deleting_the_last_round_deletes_the_thread~~）。


def _rows(package: Path) -> dict[str, int]:
    return {table: _count(package, table) for table in ("round", "tool_call", "context_snapshot", "change_set", "change_item", "tombstone", "thread")}


def test_delete_one_round_moves_it_into_deleted_and_keeps_every_row(
    seeded: Path, client: TestClient, book: dict[str, str]
) -> None:
    rows = _rows(seeded)
    response = client.delete("/agent/threads/t1/rounds/r2")
    assert response.status_code == 200, response.text
    assert response.json() == {"deletedRounds": 1, "deletedItems": 1}

    # 一行不少：消息、工具调用、上下文、提议都还在库里；那一轮记上删除的那一刻。
    assert _rows(seeded) == rows
    assert _collab(seeded, "SELECT deleted_at IS NOT NULL FROM round WHERE id='r2'") == [(1,)]
    assert {book["A"], book["B"], book["C"], book["D"]} <= _items(seeded)
    # 协作栏：只剩第一轮，清单里 1 轮；它提的那一条不在这条对话的提议里。管理那一路：两轮都在，r2 标已删除。
    assert [one["id"] for one in client.get("/agent/threads/t1").json()["rounds"]] == ["r1"]
    listed = {one["threadId"]: one for one in client.get("/agent/threads").json()}
    assert listed["t1"]["roundCount"] == 1
    assert "r2" not in {one["id"] for one in client.get("/change-sets", params={"threadId": "t1"}).json()}
    assert book["C"] not in {one["id"] for one in client.get("/change-items").json()}
    managed = client.get("/agent/manage/threads/t1").json()
    assert [(one["id"], one["deleted"]) for one in managed["rounds"]] == [("r1", False), ("r2", True)]


def test_delete_a_round_keeps_the_adopted_change_its_card_and_both_tombstones(
    seeded: Path, client: TestClient, book: dict[str, str]
) -> None:
    dump = _work_dump(seeded)
    response = client.delete("/agent/threads/t1/rounds/r1")
    assert response.status_code == 200, response.text
    assert response.json() == {"deletedRounds": 1, "deletedItems": 2}
    # 作品库内容一行没动；采纳进书里的那一笔（删掉的 n6）照旧不在书里——没有被撤回。
    assert _work_dump(seeded) == dump
    with closed_after(connect(seeded)) as conn:
        assert conn.execute("SELECT COUNT(*) FROM plan_node WHERE id='n6'").fetchone()[0] == 0
    # ~~那张卡的墓碑删掉~~：留着、还归那张卡（通用复原口子照旧拒它，`adopted_by`）；作者自己删 n4 的那一份也不动。
    tombstones = {str(row[0]) for row in _collab(seeded, "SELECT id FROM tombstone")}
    assert {book["adopted_tombstone"], book["own_tombstone"]} <= tombstones
    assert client.post(f"/tombstones/{book['adopted_tombstone']}/restore").status_code == 409
    assert client.post(f"/tombstones/{book['own_tombstone']}/restore").status_code == 200
    # 那张卡照样能从卡上撤回（删除类走 restore-removed）：n6 回来。
    assert client.post(f"/change-items/{book['A']}/restore-removed").status_code == 200
    with closed_after(connect(seeded)) as conn:
        assert conn.execute("SELECT COUNT(*) FROM plan_node WHERE id='n6'").fetchone()[0] == 1


def test_delete_a_whole_thread_moves_it_into_deleted(seeded: Path, client: TestClient, book: dict[str, str]) -> None:
    dump, rows = _work_dump(seeded), _rows(seeded)
    response = client.delete("/agent/threads/t1")
    assert response.status_code == 200, response.text
    assert response.json() == {"deletedRounds": 2, "deletedItems": 3}
    assert "t1" not in {one["threadId"] for one in client.get("/agent/threads").json()}
    assert client.get("/agent/threads/t1").status_code == 404
    assert _rows(seeded) == rows
    assert {one["id"] for one in client.get("/change-items").json()} == {book["D"]}
    # 别的对话一行不少；作品库内容一行没动、采纳进去的那一笔还在书里；两份墓碑都在。
    assert [one["id"] for one in client.get("/agent/threads/t2").json()["rounds"]] == ["r3"]
    assert _work_dump(seeded) == dump
    assert {str(row[0]) for row in _collab(seeded, "SELECT id FROM tombstone")} == {book["adopted_tombstone"], book["own_tombstone"]}
    # 管理里是已删除，两轮都在；撤回删除回到协作栏。
    managed = client.get("/agent/manage/threads/t1").json()
    assert managed["status"] == "deleted" and [one["deleted"] for one in managed["rounds"]] == [True, True]
    assert client.post("/agent/manage/threads/t1/restore").status_code == 200
    assert [one["id"] for one in client.get("/agent/threads/t1").json()["rounds"]] == ["r1", "r2"]
    assert {book["A"], book["B"], book["C"], book["D"]} <= {one["id"] for one in client.get("/change-items").json()}


def test_deleting_the_last_shown_round_moves_the_whole_thread_into_deleted(seeded: Path, client: TestClient, book: dict[str, str]) -> None:
    # 作者 09-17：「这一个空对话就不应该出现」——0 轮的对话不留在清单里：整条挪进已删除（那一轮不单记，撤回整条连它一起回来）。
    response = client.delete("/agent/threads/t2/rounds/r3")
    assert response.status_code == 200, response.text
    assert response.json() == {"deletedRounds": 1, "deletedItems": 1}
    assert "t2" not in {one["threadId"] for one in client.get("/agent/threads").json()}
    assert client.get("/agent/threads/t2").status_code == 404
    assert client.get("/agent/manage/threads", params={"status": "deleted"}).json()[0]["threadId"] == "t2"
    assert client.post("/agent/manage/threads/t2/restore").status_code == 200
    assert [one["id"] for one in client.get("/agent/threads/t2").json()["rounds"]] == ["r3"]


def test_a_running_round_cannot_be_deleted_nor_its_thread(seeded: Path, client: TestClient, book: dict[str, str]) -> None:
    mark_round_running(seeded, "t1", "r2")
    try:
        round_response = client.delete("/agent/threads/t1/rounds/r2")
        assert round_response.status_code == 409
        assert round_response.json()["detail"] == "这一轮还在进行，等它结束再删"
        thread_response = client.delete("/agent/threads/t1")
        assert thread_response.status_code == 409
        assert thread_response.json()["detail"] == "这条对话还有一轮在进行，等它结束再删"
        # 一行没少。
        assert book["C"] in _items(seeded)
        assert _count(seeded, "round", "thread_id=?", ("t1",)) == 2
    finally:
        clear_round_running(seeded, "t1", "r2")
    assert client.delete("/agent/threads/t1/rounds/r2").status_code == 200


def test_another_round_of_the_same_thread_still_running_keeps_the_thread_when_its_last_saved_round_goes(
    seeded: Path, client: TestClient, book: dict[str, str]
) -> None:
    # t2 只存下一轮 r3，另有一轮正在跑（还没存）：删 r3 不把整条对话删掉——那一轮跑完要存进这条对话。
    mark_round_running(seeded, "t2", "r9")
    try:
        assert client.delete("/agent/threads/t2/rounds/r3").status_code == 200
        assert _count(seeded, "thread", "id=?", ("t2",)) == 1
    finally:
        clear_round_running(seeded, "t2", "r9")


def test_missing_is_404(seeded: Path, client: TestClient, book: dict[str, str]) -> None:
    assert client.delete("/agent/threads/nope").status_code == 404
    assert client.delete("/agent/threads/t1/rounds/nope").status_code == 404
    # 那一轮在，但不是这条对话的。
    assert client.delete("/agent/threads/t1/rounds/r3").status_code == 404
    assert _count(seeded, "round", "id=?", ("r3",)) == 1


def test_a_book_that_never_collaborated_is_404_and_gets_no_collab_file(seeded: Path, client: TestClient) -> None:
    assert not (seeded / "collab.sqlite3").exists()
    assert client.delete("/agent/threads/t1").status_code == 404
    assert client.delete("/agent/threads/t1/rounds/r1").status_code == 404
    assert not (seeded / "collab.sqlite3").exists()


# ---------------------------------------------------------------------------
# 「在跑」是真跑的时候记上、跑完划掉（走产品入口发一轮，假服务商）
# ---------------------------------------------------------------------------


def test_dispatch_marks_the_round_running_while_it_streams_and_clears_it_after(
    seeded: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    from openai import AsyncOpenAI
    from pydantic_ai.providers.openai import OpenAIProvider
    from starlette.requests import Request

    seen: list[frozenset[str]] = []
    refused: list[str] = []

    def handler(request: httpx2.Request) -> httpx2.Response:
        # 模型正在回话的这一刻：这一轮记着「在跑」，删这条对话 409。
        seen.append(running_rounds(seeded, "live"))
        try:
            delete_thread(seeded, "live")
        except RoundStillRunning as exc:
            refused.append(str(exc))
        except CollaborationNotFound:  # 这条对话还没存下过：不先问「在跑」的话落到这一支，下面断言会说清
            refused.append("404")
        chunk = json.dumps({"id": "c", "object": "chat.completion.chunk", "created": 0, "model": "demo",
                            "choices": [{"index": 0, "delta": {"role": "assistant", "content": "好"}, "finish_reason": "stop"}]})
        return httpx2.Response(200, headers={"content-type": "text/event-stream"},
                               content=f"data: {chunk}\n\ndata: [DONE]\n\n".encode())

    client_ = AsyncOpenAI(base_url="http://fake/v1", api_key="sk-test",
                          http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)))
    model = settings_module.EffortRetryModel("demo", provider=OpenAIProvider(openai_client=client_))
    monkeypatch.setattr(agent_module, "configured_model", lambda: model)
    body = json.dumps({"threadId": "live", "runId": "run-1",
                       "messages": [{"id": "run-1", "role": "user", "content": "说一句"}],
                       "tools": [], "context": [], "forwardedProps": {}}, ensure_ascii=False).encode()
    sent = False

    async def receive() -> dict[str, object]:
        nonlocal sent
        if not sent:
            sent = True
            return {"type": "http.request", "body": body, "more_body": False}
        await asyncio.sleep(3600)
        return {"type": "http.request", "body": b"", "more_body": False}

    async def run() -> None:
        request = Request({"type": "http", "method": "POST", "path": "/agent/chat", "headers": [(b"content-type", b"application/json")], "query_string": b""}, receive)
        response = await agent_module.dispatch(request, str(seeded), thread_id="live", now_time_id="t3",
                                               focus={"kind": "chapter", "id": "c3"})
        _ = [chunk async for chunk in response.body_iterator]

    asyncio.run(run())
    assert len(seen) == 1 and len(seen[0]) == 1
    assert refused == ["这条对话还有一轮在进行，等它结束再删"]
    # 跑完：划掉了，这一轮存下来了，现在删得掉。
    assert running_rounds(seeded, "live") == frozenset()
    assert delete_thread(seeded, "live") == {"deletedRounds": 1, "deletedItems": 0}
