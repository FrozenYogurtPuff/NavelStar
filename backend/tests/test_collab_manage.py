"""协作对话管理（作者 11-10，EXP-BATCH15 单 35；合同 `contracts/collab-manage.json`）：删对话不再真删，挪进「已删除」；归档；撤回删除。

都走真路由；对话走产品入口（`agent.dispatch`，`run_agui_dispatch`），模型是脚本：每一轮记下它收到的消息（「删了就不给 AI 看」比的就是它）。
"""
from __future__ import annotations

import json
import sqlite3
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic_ai.messages import ModelResponse, TextPart
from pydantic_ai.models.function import DeltaToolCall, FunctionModel

import backend.agent as agent_module
from backend.app import create_app
from backend.history import list_versions
from backend.tests.conftest import run_agui_dispatch

CONTRACT = json.loads((Path(__file__).parents[2] / "contracts" / "collab-manage.json").read_text(encoding="utf-8"))
T = "manage-thread"
WHY = "这个时间点用不上了"


def _said(messages: Any) -> str:
    """模型这一回合收到的全部文字（作者的话、工具调用、工具回包、系统附上的那几段）。"""
    out: list[str] = []
    for message in messages:
        # 每一轮附上的那一段（焦点、提议结局、待处理……）pydantic-ai 挂在请求的 `instructions` 上，不在 parts 里。
        instructions = getattr(message, "instructions", None)
        if instructions:
            out.append(str(instructions))
        for part in getattr(message, "parts", []):
            for name in ("content", "args"):
                value = getattr(part, name, None)
                if value is not None:
                    out.append(value if isinstance(value, str) else json.dumps(value, ensure_ascii=False, default=str))
    return "\n".join(out)


class _Script:
    """每一轮一个脚本模型：第一回合记下收到的消息（`seen`），按 `calls` 那一轮的工具调用发出去，第二回合收住。"""

    def __init__(self) -> None:
        self.seen: list[str] = []
        self.calls: list[list[tuple[str, dict[str, Any]]]] = []

    def model(self, *_args: Any) -> FunctionModel:
        calls = self.calls.pop(0) if self.calls else []
        turn = 0

        async def stream(messages: Any, _info: Any) -> AsyncIterator[Any]:
            nonlocal turn
            turn += 1
            if turn == 1:
                self.seen.append(_said(messages))
                if calls:
                    yield {index: DeltaToolCall(name=name, json_args=json.dumps(args, ensure_ascii=False),
                                                tool_call_id=f"call-{len(self.seen)}-{index}")
                           for index, (name, args) in enumerate(calls)}
                    return
            yield "好的。"

        return FunctionModel(stream_function=stream)


@pytest.fixture
def script(monkeypatch: pytest.MonkeyPatch) -> _Script:
    one = _Script()
    monkeypatch.setattr(agent_module, "configured_model", one.model)
    return one


def _say(package: Path, thread: str, words: str, run: str) -> tuple[int, str]:
    return run_agui_dispatch(package, thread, run, words)


def _rounds(client: TestClient, thread: str = T) -> list[str]:
    return [one["userMessage"] for one in client.get(f"/agent/threads/{thread}").json()["rounds"]]


def _time_points(client: TestClient) -> set[str]:
    return {str(node["id"]) for node in client.get("/work").json()["timeNodes"]}


def _items_of(client: TestClient, round_id: str) -> list[dict[str, Any]]:
    response = client.get(f"/change-sets/{round_id}/items", params={"includeDeleted": "true"})
    assert response.status_code == 200, response.text
    return list(response.json())


def test_a_deleted_round_is_hidden_from_the_model_and_the_lists_and_its_card_still_undoes(seeded: Path, script: _Script) -> None:
    """判据：AI 删一个时间点、作者采纳 → 删掉这一轮 → 下一轮发给模型的历史里没有这一轮、提议结局 / 待处理里没有它，协作栏、待处理、全书提议
    清单里也没有 → 在管理那一路读得到它（标已删除）→ 撤回那张卡 → 时间点回来 → 撤回删除这一轮 → 回到原来的位置，下一轮又发给模型。
    变异点：删除仍真删（撤回那张卡）；已删除的轮次仍发给模型；提议结局 / 待处理数仍算已删除的。"""
    client = TestClient(create_app(seeded))
    script.calls = [[], [("propose_time_point", {"action": "remove", "id": "t0", "rationale": WHY}),
                         ("propose_time_point", {"action": "edit", "id": "t1", "title": "改过名的入司夜", "rationale": "名字更准"})]]
    assert _say(seeded, T, "第一句：先看看时间轴", "run-a")[0] == 200
    assert _say(seeded, T, "第二句：删掉三年前", "run-b")[0] == 200
    second = client.get(f"/agent/threads/{T}").json()["rounds"][1]["id"]
    removal, rename = (str(one["id"]) for one in _items_of(client, second))
    assert client.post("/change-items/adopt", json={"itemIds": [removal]}).json()["results"][0]["outcome"] == "adopted"
    assert "t0" not in _time_points(client)

    deleted = client.delete(f"/agent/threads/{T}/rounds/{second}")
    assert deleted.status_code == 200 and deleted.json() == {"deletedRounds": 1, "deletedItems": 2}

    # 协作栏、待处理、全书提议清单、历史红点读的那几条：都没有它。
    assert _rounds(client) == ["第一句：先看看时间轴"]
    assert second not in {one["id"] for one in client.get("/change-sets", params={"threadId": T}).json()}
    assert second not in {one["id"] for one in client.get("/change-sets").json()}
    assert {removal, rename}.isdisjoint({one["id"] for one in client.get("/change-items").json()})
    assert rename not in {one["id"] for one in client.get("/change-items", params={"status": "pending"}).json()}
    assert client.get(f"/change-sets/{second}/items").json() == []

    # 下一轮发给模型的：有第一句，没有第二句、没有那两条提议（提议结局、待处理那一段也不提）。
    assert _say(seeded, T, "第三句：接着说", "run-c")[0] == 200
    sent = script.seen[-1]
    assert "第一句：先看看时间轴" in sent
    assert "第二句" not in sent and removal not in sent and rename not in sent
    assert "改过名的入司夜" not in sent

    # 管理那一路：全部轮次都在，第二句标已删除；它那一组带 includeDeleted 读得到、标 deleted。
    managed = client.get(f"/agent/manage/threads/{T}").json()
    assert managed["status"] == "shown"
    assert [(one["userMessage"], one["deleted"]) for one in managed["rounds"]] == [
        ("第一句：先看看时间轴", False), ("第二句：删掉三年前", True), ("第三句：接着说", False)]
    assert next(one for one in managed["rounds"] if one["deleted"])["deletedAt"]
    sets = {one["id"]: one["deleted"] for one in client.get("/change-sets", params={"threadId": T, "includeDeleted": "true"}).json()}
    assert sets[second] is True
    assert not client.get("/change-sets", params={"threadId": T, "includeItems": True}).json()
    expanded = client.get("/change-sets", params={"threadId": T, "includeItems": True, "includeDeleted": True}).json()
    assert expanded[0]["deleted"] is True
    assert [item["id"] for item in expanded[0]["items"]] == [removal, rename]

    # 在管理里撤回那张卡：撤得回，时间点回来。
    # batchId / batchSize：这一条是哪一趟一起采纳的（「撤回这一批」，单子 order-batch-delete-be）；单采纳一条不记批。
    assert client.get(f"/change-items/{removal}/undo-check").json() == {
        "canUndo": True, "code": None, "why": None, "reasons": [], "plain": None, "batchId": None, "batchSize": 0}
    undone = client.post(f"/change-items/{removal}/undo").json()
    assert undone["outcome"] == "reverted", undone
    assert "t0" in _time_points(client)

    # 撤回删除这一轮：回到原来的位置；下一轮又发给模型；那两条又在待处理里。
    restored = client.post(f"/agent/manage/threads/{T}/rounds/{second}/restore")
    assert restored.status_code == 200 and restored.json()["deletedRoundCount"] == 0
    assert _rounds(client) == ["第一句：先看看时间轴", "第二句：删掉三年前", "第三句：接着说"]
    assert {removal, rename} <= {one["id"] for one in client.get("/change-items", params={"status": "pending"}).json()}
    assert _say(seeded, T, "第四句", "run-d")[0] == 200
    assert "第二句：删掉三年前" in script.seen[-1] and rename in script.seen[-1]


def test_whole_threads_are_deleted_restored_archived_and_unarchived_by_talking(seeded: Path, script: _Script) -> None:
    """删整条 → 管理里「已删除」、协作栏没有它 → 撤回删除 → 回到显示中。归档 → 不在协作栏 → 接着说 → 取消归档。状态对不上 409、一样不改。
    这几下只动协作库：书的 revision 不动，不打「当天第一次改动前」那个点。变异点：接着说不取消归档。"""
    client = TestClient(create_app(seeded))
    assert _say(seeded, T, "第一句", "run-1")[0] == 200
    assert _say(seeded, "other", "别的对话", "run-2")[0] == 200
    listed = lambda: {one["threadId"] for one in client.get("/agent/threads").json()}
    managed = lambda status: {one["threadId"] for one in client.get("/agent/manage/threads", params={"status": status}).json()}
    assert client.delete(f"/agent/threads/{T}").json() == {"deletedRounds": 1, "deletedItems": 0}
    # 量的是下面管理那几下（删除 `DELETE /agent/threads/...` 也不打点，COLLABPOINT 12-24，~~照旧经过 `history_write_guard`~~；
    # 它自己由 test_collab_changes_are_not_a_write 管）：先做一笔普通写入（当天那一份快照有了），再删掉那一份——它们要是打了
    # 「当天第一次改动前」那个点，就量得出来（同 test_open_thread）。
    assert client.patch("/work", json={"title": "巡夜录"}).status_code == 200
    with sqlite3.connect(seeded / "history" / "index.sqlite3") as conn:
        conn.execute("DELETE FROM version WHERE source='session'")
        conn.commit()
    revision = client.get("/work").json()["revision"]
    assert T not in listed() and T in managed("deleted") and client.get(f"/agent/threads/{T}").status_code == 404
    assert client.get(f"/agent/manage/threads/{T}").json()["rounds"][0]["deleted"] is True
    assert client.post(f"/agent/manage/threads/{T}/archive").json() == {"error": "wrong_status", "detail": "只有显示中的对话能归档"}
    restored = client.post(f"/agent/manage/threads/{T}/restore")
    assert restored.status_code == 200 and restored.json()["status"] == "shown"
    assert T in listed() and _rounds(client) == ["第一句"]

    archived = client.post(f"/agent/manage/threads/{T}/archive")
    assert archived.status_code == 200 and archived.json()["status"] == "archived" and archived.json()["statusAt"]
    assert T not in listed() and T in managed("archived") and "other" in managed("shown")
    assert client.get(f"/agent/threads/{T}").status_code == 200  # 在管理里点开照常读
    assert client.post(f"/agent/manage/threads/{T}/restore").status_code == 409
    assert _say(seeded, T, "接着说一句", "run-3")[0] == 200
    assert T in listed() and T in managed("shown") and _rounds(client) == ["第一句", "接着说一句"]

    assert client.post(f"/agent/manage/threads/{T}/archive").status_code == 200
    assert client.post(f"/agent/manage/threads/{T}/unarchive").json()["status"] == "shown"
    assert client.post(f"/agent/manage/threads/{T}/unarchive").status_code == 409
    assert client.post("/agent/manage/threads/nope/archive").status_code == 404
    assert client.get("/work").json()["revision"] == revision
    assert [row for row in list_versions(seeded) if row["source"] == "session"] == []


def test_talking_into_a_deleted_thread_is_refused_and_writes_nothing(seeded: Path, script: _Script) -> None:
    """接着说一条已删除的（另一个标签页刚删了它）：409 `thread_deleted`，不开跑、模型一句都没收到，那一条照旧已删除。"""
    client = TestClient(create_app(seeded))
    assert _say(seeded, T, "第一句", "run-1")[0] == 200
    assert client.delete(f"/agent/threads/{T}").status_code == 200
    asked = len(script.seen)
    status, body = _say(seeded, T, "第二句", "run-2")
    assert status == 409 and json.loads(body)["error"] == "thread_deleted"
    assert len(script.seen) == asked
    assert [one["userMessage"] for one in client.get(f"/agent/manage/threads/{T}").json()["rounds"]] == ["第一句"]
    assert client.get(f"/agent/manage/threads/{T}").json()["status"] == "deleted"


def test_an_adopted_change_edited_later_says_it_cannot_be_undone_and_why(seeded: Path, script: _Script) -> None:
    """已删除那一轮里已采纳的一条，后来作者又动过那一处（同一组里新建了一个时间点）：问一下 → 撤不回、`why` 同真点「撤回」那一句、原因说成人话；
    真点也是这一句、书不动。"""
    client = TestClient(create_app(seeded))
    script.calls = [[], [("propose_time_point", {"action": "remove", "id": "t0", "rationale": WHY})]]
    assert _say(seeded, T, "第一句", "run-a")[0] == 200
    assert _say(seeded, T, "第二句：删掉三年前", "run-b")[0] == 200
    second = client.get(f"/agent/threads/{T}").json()["rounds"][1]["id"]
    [removal] = (str(one["id"]) for one in _items_of(client, second))
    assert client.post("/change-items/adopt", json={"itemIds": [removal]}).json()["results"][0]["outcome"] == "adopted"
    assert client.delete(f"/agent/threads/{T}/rounds/{second}").status_code == 200
    created = client.post("/time-nodes", json={"id": "01JCMANAGE0000000000000001", "parentId": "sf1", "position": 0, "kind": "point", "title": "新时刻"})
    assert created.status_code == 200, created.text

    check = client.get(f"/change-items/{removal}/undo-check").json()
    assert check["canUndo"] is False and check["code"] == "modified" and check["why"] == "已经修改，无法撤回"
    assert "sibling order changed" in check["reasons"] and check["plain"] == "同级节点的顺序已被修改。"
    book = client.get("/work").json()
    undone = client.post(f"/change-items/{removal}/undo").json()
    assert (undone["outcome"], undone["code"], undone["why"]) == ("refused", "modified", check["why"])
    assert client.get("/work").json() == book


def test_undo_check_says_null_for_a_kind_not_undone_on_the_backend_and_false_for_a_missing_one(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    # 全部 69 类收官（order-adopt-b6）：合章已归后端（未采纳时报 not_adopted），仅老库未知 kind 回 canUndo=None。
    from backend import agent_tools
    from backend.change_set import append_item
    merged = agent_tools.propose_chapter_merge(str(seeded), T, "r", ["c1", "c2"], "c1", "r")["item"]
    merged_check = client.get(f"/change-items/{merged['id']}/undo-check").json()
    assert (merged_check["canUndo"], merged_check["code"]) == (False, "not_adopted")
    legacy = append_item(seeded, thread_id=T, round_id="r", kind="legacy.unknown", target={}, payload={}, rationale="r", base={})
    assert client.get(f"/change-items/{legacy['id']}/undo-check").json()["canUndo"] is None
    missing = client.get("/change-items/nope/undo-check").json()
    assert (missing["canUndo"], missing["code"]) == (False, "missing")


def test_open_thread_reads_the_list_when_the_one_it_kept_is_deleted_or_archived(seeded: Path, script: _Script) -> None:
    """单 32 那条（`/agent/open-thread`）：记着的那一条被删 / 被归档 → 读回目录；撤回删除、取消归档都不自动钉上。"""
    client = TestClient(create_app(seeded))
    assert _say(seeded, T, "第一句", "run-1")[0] == 200
    assert client.put("/agent/open-thread", json={"kind": "thread", "threadId": T}).status_code == 200
    assert client.post(f"/agent/manage/threads/{T}/archive").status_code == 200
    assert client.get("/agent/open-thread").json() == {"kind": "list", "threadId": None}
    assert client.post(f"/agent/manage/threads/{T}/unarchive").status_code == 200
    assert client.get("/agent/open-thread").json() == {"kind": "thread", "threadId": T}  # 存着的那一行没被改过：照它
    assert client.delete(f"/agent/threads/{T}").status_code == 200
    assert client.get("/agent/open-thread").json() == {"kind": "list", "threadId": None}


def test_the_list_filters_by_status_and_searches_the_first_line(seeded: Path, script: _Script) -> None:
    """管理里列出全部对话：按状态筛、按第一句搜（最早那一轮作者的话，含已删除的那一轮）。"""
    client = TestClient(create_app(seeded))
    assert _say(seeded, "a", "沈砚入司那一夜", "run-1")[0] == 200
    assert _say(seeded, "a", "后来呢", "run-2")[0] == 200
    assert _say(seeded, "b", "说说青绫", "run-3")[0] == 200
    first = client.get("/agent/threads/a").json()["rounds"][0]["id"]
    assert client.delete(f"/agent/threads/a/rounds/{first}").status_code == 200
    assert client.post("/agent/manage/threads/b/archive").status_code == 200
    every = {one["threadId"]: one for one in client.get("/agent/manage/threads").json()}
    assert set(every) == {"a", "b"}
    assert (every["a"]["status"], every["a"]["roundCount"], every["a"]["deletedRoundCount"], every["a"]["firstMessage"]) == ("shown", 1, 1, "沈砚入司那一夜")
    assert [one["threadId"] for one in client.get("/agent/manage/threads", params={"q": "入司"}).json()] == ["a"]
    assert [one["threadId"] for one in client.get("/agent/manage/threads", params={"status": "archived"}).json()] == ["b"]
    assert client.get("/agent/manage/threads", params={"status": "deleted"}).json() == []
    # 协作栏那一份照旧：第一句是显示中的那一轮。
    assert {one["threadId"]: one["firstMessage"] for one in client.get("/agent/threads").json()} == {"a": "后来呢"}


def test_an_old_collab_database_opens_and_everything_in_it_is_shown(seeded: Path) -> None:
    """老库（这一单之前的协作库：`thread` 没有 status、`round` 没有 deleted_at）：照样打开，补上那三列，原有的对话、轮次都是显示中。"""
    from pydantic_ai.messages import ModelMessagesTypeAdapter
    reply = ModelMessagesTypeAdapter.dump_json([ModelResponse(parts=[TextPart("旧回答")])]).decode()
    with sqlite3.connect(seeded / "collab.sqlite3") as conn:
        conn.executescript("""
            CREATE TABLE thread (id TEXT PRIMARY KEY, focus_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, opening_text TEXT);
            CREATE TABLE round (id TEXT PRIMARY KEY, thread_id TEXT NOT NULL REFERENCES thread(id), created_at TEXT NOT NULL,
                                user_message TEXT NOT NULL, messages_json TEXT NOT NULL, focus_json TEXT NOT NULL);
        """)
        conn.execute("INSERT INTO thread VALUES ('old', '{}', '2026-10-01T00:00:00+00:00', '2026-10-01T00:00:00+00:00', NULL)")
        conn.execute("INSERT INTO round VALUES ('r-old', 'old', '2026-10-01T00:00:00+00:00', '旧的一句', ?, '{}')", (reply,))
        conn.commit()
    client = TestClient(create_app(seeded))
    assert [one["threadId"] for one in client.get("/agent/threads").json()] == ["old"]
    [summary] = client.get("/agent/manage/threads").json()
    assert (summary["status"], summary["statusAt"], summary["roundCount"], summary["deletedRoundCount"]) == ("shown", None, 1, 0)
    assert [(one["userMessage"], one["deleted"]) for one in client.get("/agent/manage/threads/old").json()["rounds"]] == [("旧的一句", False)]
    with sqlite3.connect(seeded / "collab.sqlite3") as conn:
        assert {"status", "status_at"} <= {row[1] for row in conn.execute("PRAGMA table_info(thread)")}
        assert "deleted_at" in {row[1] for row in conn.execute("PRAGMA table_info(round)")}


def test_the_routes_match_the_contract(seeded: Path) -> None:
    """合同里的路径、回包格子，同 OpenAPI 一致；没有「彻底删除」的路由。"""
    spec = TestClient(create_app(seeded)).get("/openapi.json").json()
    schemas = spec["components"]["schemas"]

    def fields(method: str, path: str) -> set[str]:
        schema = spec["paths"][path][method]["responses"]["200"]["content"]["application/json"]["schema"]
        ref = schema.get("items", schema)["$ref"]
        return set(schemas[ref.rsplit("/", 1)[-1]]["properties"])

    assert fields(CONTRACT["list"]["method"], CONTRACT["list"]["path"]) == set(CONTRACT["list"]["item"])
    assert fields(CONTRACT["read"]["method"], CONTRACT["read"]["path"]) == set(CONTRACT["read"]["response"])
    rounds_ref = schemas["ManagedThread"]["properties"]["rounds"]["items"]["$ref"].rsplit("/", 1)[-1]
    assert set(CONTRACT["read"]["roundExtra"]) <= set(schemas[rounds_ref]["properties"])
    for move in ("archive", "unarchive", "restore", "restoreRound"):
        one = CONTRACT["moves"][move]
        assert fields(one["method"], one["path"]) == set(CONTRACT["list"]["item"]), move
        assert "409" in spec["paths"][one["path"]][one["method"]]["responses"], move
    assert fields(CONTRACT["undoCheck"]["method"], CONTRACT["undoCheck"]["path"]) == set(CONTRACT["undoCheck"]["response"])
    for path in CONTRACT["includeDeleted"]["paths"]:
        assert "includeDeleted" in {one["name"] for one in spec["paths"][path]["get"]["parameters"]}, path
    assert {one["name"] for one in spec["paths"][CONTRACT["list"]["path"]]["get"]["parameters"]} >= set(CONTRACT["list"]["query"])
    assert "409" in spec["paths"]["/agent/chat"]["post"]["responses"]
    assert not any("purge" in path or "permanent" in path for path in spec["paths"])


def _plain_round(package: Path, thread: str, round_id: str, said: str) -> None:
    from backend.collab import save_round
    save_round(package, thread_id=thread, round_id=round_id, focus={"kind": "chapter", "id": "c1"}, user_message=said,
               context_text="", messages=[ModelResponse(parts=[TextPart(f"{said}的回答")])], tool_calls=[])


def _a_rename_in_each_of_two_rounds(package: Path) -> tuple[str, str]:
    """两轮各提一条改章名、都还待处理：回（第一轮那条，第二轮那条）。"""
    from backend.change_set import append_item
    for round_id, said in (("r1", "第一句"), ("r2", "第二句")):
        _plain_round(package, T, round_id, said)
    kept, gone = (str(append_item(package, thread_id=T, round_id=round_id, kind="chapter.rename", target={"chapterId": "c1"},
                                  payload={"title": title}, rationale="r", base={"title": "旧名"})["id"])
                  for round_id, title in (("r1", "留着的名"), ("r2", "删掉那一轮的名")))
    return kept, gone


def test_the_outcomes_and_pending_given_to_the_model_skip_a_deleted_round(seeded: Path) -> None:
    """每一轮附上的「提议结局」和待处理那一段（`agent._proposal_outcomes`，读 `change_set.list_thread_items`）：已删除那一轮提的不在里面；
    撤回删除以后回来。变异点：提议结局仍算已删除的。"""
    from backend.storage import load_work
    kept, gone = _a_rename_in_each_of_two_rounds(seeded)
    client = TestClient(create_app(seeded))
    assert client.delete(f"/agent/threads/{T}/rounds/r2").status_code == 200
    told = agent_module._proposal_outcomes(load_work(seeded), str(seeded), T) or ""
    assert kept in told and gone not in told and "删掉那一轮的名" not in told
    assert client.post(f"/agent/manage/threads/{T}/rounds/r2/restore").status_code == 200
    assert gone in (agent_module._proposal_outcomes(load_work(seeded), str(seeded), T) or "")


def test_the_pending_count_and_margin_cards_skip_a_deleted_round(seeded: Path) -> None:
    """「待处理 N 条」、页边卡、全书提议清单读的那几条（`GET /change-items`、`GET /change-sets/{id}/items`，都读 `change_set.list_items`）：
    已删除那一轮提的不算；撤回删除以后回来。变异点：待处理数仍算已删除的。"""
    kept, gone = _a_rename_in_each_of_two_rounds(seeded)
    client = TestClient(create_app(seeded))
    pending = lambda: sorted(one["id"] for one in client.get("/change-items", params={"status": "pending"}).json())
    assert client.delete(f"/agent/threads/{T}/rounds/r2").status_code == 200
    assert pending() == [kept]
    assert client.get("/change-sets/r2/items").json() == []
    assert [one["id"] for one in client.get("/change-sets/r2/items", params={"includeDeleted": "true"}).json()] == [gone]
    assert client.post(f"/agent/manage/threads/{T}/rounds/r2/restore").status_code == 200
    assert pending() == sorted([kept, gone])
    assert [one["id"] for one in client.get("/change-sets/r2/items").json()] == [gone]


def test_a_handoff_drafted_in_a_deleted_round_is_hidden_from_the_sidebar_and_the_model(seeded: Path) -> None:
    """交接单那一行（每一轮给对话模型看的「还待批准的交接单」、协作栏的交接单）：已删除那一轮起草的不在；管理那一路全带。"""
    from backend import handoff_store
    for round_id, said in (("r1", "第一句"), ("r2", "第二句")):
        _plain_round(seeded, T, round_id, said)
    first = handoff_store.draft(str(seeded), T, "r1", {"action": "insert_after"}, "")["id"]
    second = handoff_store.draft(str(seeded), T, "r2", {"action": "insert_after"}, "")["id"]
    client = TestClient(create_app(seeded))
    assert client.delete(f"/agent/threads/{T}/rounds/r2").status_code == 200
    assert [one["id"] for one in client.get(f"/agent/threads/{T}/handoffs").json()] == [first]
    assert [one["id"] for one in client.get(f"/agent/threads/{T}").json()["handoffs"]] == [first]
    assert [one["id"] for one in client.get(f"/agent/manage/threads/{T}").json()["handoffs"]] == [first, second]
    assert [one["id"] for one in handoff_store.list_handoffs(str(seeded), T)] == [first]


def test_each_conversation_in_the_list_carries_its_latest_line(seeded: Path, script: _Script) -> None:
    """单 37（作者 11-11：列表里那一行的小字是「最新一轮用户输入的截断」）：每条带 lastMessage——最新一轮**没单删的**作者原话，截 200 字（同
    firstMessage）。三轮 → 第三轮；单删第三轮 → 第二轮（第一句照旧）；撤回删除 → 又是第三轮。整条删掉的那一条照样有（它的轮次没有单删）；
    一轮都没有是 null。变异点：不排除单删的轮（单删第三轮以后还是第三轮）。"""
    client = TestClient(create_app(seeded))
    last = "最后一句" + "长" * 300
    for index, words in enumerate(("第一句", "第二句", last), start=1):
        assert _say(seeded, "a", words, f"run-a{index}")[0] == 200
    assert _say(seeded, "b", "只说了一句", "run-b1")[0] == 200
    with sqlite3.connect(seeded / "collab.sqlite3") as conn:
        conn.execute("INSERT INTO thread(id,focus_json,created_at,updated_at) VALUES('empty','{}','2026-11-11T00:00:00Z','2026-11-11T00:00:00Z')")
    conn.close()

    def lines() -> dict[str, tuple[str | None, str | None]]:
        return {one["threadId"]: (one["firstMessage"], one["lastMessage"]) for one in client.get("/agent/manage/threads").json()}

    assert lines() == {"a": ("第一句", last[:200]), "b": ("只说了一句", "只说了一句"), "empty": (None, None)}
    third = client.get("/agent/threads/a").json()["rounds"][2]["id"]
    assert client.delete(f"/agent/threads/a/rounds/{third}").status_code == 200
    assert lines()["a"] == ("第一句", "第二句")
    assert client.post(f"/agent/manage/threads/a/rounds/{third}/restore").status_code == 200
    assert lines()["a"] == ("第一句", last[:200])
    # 整条删掉（删了它唯一显示中的那一轮）：那一轮没有单删，lastMessage 照样是它。
    only = client.get("/agent/threads/b").json()["rounds"][0]["id"]
    assert client.delete(f"/agent/threads/b/rounds/{only}").status_code == 200
    deleted = {one["threadId"]: one for one in client.get("/agent/manage/threads", params={"status": "deleted"}).json()}
    assert deleted["b"]["lastMessage"] == "只说了一句"
