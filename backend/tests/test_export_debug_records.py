"""作品包里一律不带调试页那一份记录（作者 11-18 选「先修再发」，单子 order-export-debug-records；`package_transfer.DEBUG_RECORD_TABLES`）。

走产品入口（`POST /agent/chat`）、产品的模型类（`EffortRetryModel`，最底层 httpx 的 transport 当服务商）跑几轮，**真记录**（`request_record`
那一步不换掉）：作者的话、AI 的回答里各带一个记号串（只用 ASCII，消息存成 JSON 时转不转义都搜得到）。第 1 轮很长，前两轮压进一份摘要，压完再说
一轮，然后单删第 1 轮（摘要跟着作废、行还在），再说一轮。于是：第 2、3 轮的记录里重发的历史指着第 1 轮那几条消息，作废的那份摘要里有第 1 轮作者的原话。

判据（导出都走真路由 `GET /packages/export`，解开 zip **按原始字节**搜每一个文件）：
- 不勾「包含协作对话」→ 哪一个记号串都搜不到；
- 缺省（不带已删除的）→ 第 1 轮的两个记号串搜不到，第 2–5 轮的对话照样在；压进过第 1 轮的那份摘要整份不在，对话本身在；
- 全都带 → 调试页那三张表是空的，五轮对话、那份摘要都在；
- 导入这样的包，调试页那几轮照「记录之前」那一支回，不报错；
- 在线的书导出前后那三张表一行不差；
- 导出前那一问量的大小也不算调试页的记录（没有已删除的轮次时「已删除的协作对话」是 0）。
刀：`request_message` 不清；只清没人引用的；清了不 VACUUM；摘要不去掉；量大小时整份那一份不清（knife.zsh）。
"""
from __future__ import annotations

import io
import json
import sqlite3
import tempfile
import zipfile
from contextlib import closing
from pathlib import Path
from typing import Any

import httpx2
import pytest
from fastapi.testclient import TestClient

import backend.agent as agent_module
import backend.settings as settings_module
from backend.app import create_app
from backend.package_transfer import DEBUG_RECORD_TABLES
from backend.routes.collab import DebugRound, DebugRounds
from backend.settings import user_settings_path
from backend.storage import seed_package

from .conftest import book_in_works_root

MODEL = "fake-model-1"
THREAD = "work~01EXPORTDEBUG000000000001"
FOCUS = {"kind": "work"}
CONTEXT = "【正文】\n第3章 青绫纸\n雨落到第三更才停。"
# 假 key（测试里起的，不是谁的真 key）。
FAKE_KEY = "sk-export-fake-" + "4be1d07a" * 4
LONG = "她推门进来，雨水顺着伞骨往下淌。" * 60


def said(n: int) -> str:
    return f"AUTHOR-WORDS-{n}-Q7ZK"


def answered(n: int) -> str:
    return f"AI-REPLY-{n}-Q7ZK"


@pytest.fixture(autouse=True)
def _fresh_provider_memory(monkeypatch: pytest.MonkeyPatch) -> None:
    """「哪一家点名不认哪一项」是进程里记住的；每条测试从头记。"""
    monkeypatch.setattr(settings_module, "_EFFORT_CEILING", {})
    monkeypatch.setattr(settings_module, "_CACHE_KEY_UNSUPPORTED", set())


def _chunk(delta: dict[str, Any], finish: str | None = None) -> str:
    payload = {"id": "c", "object": "chat.completion.chunk", "created": 0, "model": MODEL,
               "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}
    return "data: " + json.dumps(payload, ensure_ascii=False) + "\n\n"


class _Provider:
    """假服务商：对话那几次（流式、带工具的）回这一轮排好的那一句；别的（压缩摘要那一下）回一句不带记号的归纳。"""

    def __init__(self) -> None:
        self.replies: list[str] = []
        self.chats = 0

    def handler(self, request: httpx2.Request) -> httpx2.Response:
        body = json.loads(request.content)
        summary = "这几轮谈的是第三章的改法。"
        if not body.get("stream"):
            return httpx2.Response(200, json={
                "id": "c", "object": "chat.completion", "created": 0, "model": MODEL,
                "choices": [{"index": 0, "finish_reason": "stop", "message": {"role": "assistant", "content": summary}}],
                "usage": {"prompt_tokens": 100, "completion_tokens": 10, "total_tokens": 110}})
        text = summary if "tools" not in body else self.replies[-1]
        if "tools" in body:
            self.chats += 1
        stream = _chunk({"role": "assistant", "content": text}) + _chunk({}, "stop") + "data: [DONE]\n\n"
        return httpx2.Response(200, headers={"content-type": "text/event-stream"}, content=stream.encode())

    def model(self, *_args: Any, **_kwargs: Any) -> Any:
        from openai import AsyncOpenAI
        from pydantic_ai.providers.openai import OpenAIProvider

        client = AsyncOpenAI(base_url="http://fake.invalid/v1", api_key=FAKE_KEY,
                             http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(self.handler)))
        return settings_module.EffortRetryModel(MODEL, provider=OpenAIProvider(openai_client=client))


@pytest.fixture
def provider(monkeypatch: pytest.MonkeyPatch) -> _Provider:
    path = user_settings_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"version": 3, "profiles": [{
        "id": "fake", "name": "假档案", "baseUrl": "http://fake.invalid/v1", "apiKey": FAKE_KEY, "enabled": True,
        "enabledModels": [MODEL], "availableModels": [MODEL], "keyless": False,
    }], "agent": {"profileId": "fake", "profileName": "假档案", "model": MODEL}}, ensure_ascii=False), encoding="utf-8")
    one = _Provider()
    monkeypatch.setattr(agent_module, "configured_model", one.model)
    return one


def _say(client: TestClient, provider: _Provider, n: int, extra: str = "") -> None:
    provider.replies.append(f"好的，{answered(n)}。")
    response = client.post("/agent/chat", headers={"x-agent-thread-id": THREAD, "x-agent-focus": json.dumps(FOCUS)}, json={
        "threadId": THREAD, "runId": f"run-{n}", "messages": [{"id": f"m-{n}", "role": "user", "content": f"第{n}轮：{said(n)}{extra}"}],
        "tools": [], "context": [], "forwardedProps": {"contextText": CONTEXT, "includeRecap": True},
    })
    assert response.status_code == 200, response.text
    assert "RUN_ERROR" not in response.text, response.text[-1500:]


def _round_ids(client: TestClient) -> list[str]:
    response = client.get("/agent/debug/rounds", params={"thread": THREAD})
    assert response.status_code == 200, response.text
    return [one["roundId"] for one in response.json()["rounds"]]


def _debug_rows(path: Path) -> dict[str, list[tuple[Any, ...]]]:
    with closing(sqlite3.connect(path)) as conn:
        return {table: [tuple(row) for row in conn.execute(f"SELECT * FROM {table} ORDER BY 1")] for table in DEBUG_RECORD_TABLES}


@pytest.fixture
def book(seeded: Path, provider: _Provider, monkeypatch: pytest.MonkeyPatch) -> dict[str, Any]:
    from backend import compaction, context_length
    from backend.collab import load_history_rounds
    from backend.context_length import estimate_messages

    client = TestClient(create_app(seeded))
    _say(client, provider, 1, LONG)
    _say(client, provider, 2)
    _say(client, provider, 3)
    # 前两轮压进一份摘要（照 test_debug_record 压缩那一条的压法），压完把线放回去：后面几轮不再压。
    monkeypatch.setattr(context_length, "calibration", lambda _record: 1.0)
    monkeypatch.setattr(compaction, "calibration", lambda _record: 1.0)
    sizes = [estimate_messages(one) for one in load_history_rounds(seeded, THREAD, with_summary=False)]
    monkeypatch.setenv("NAVELSTAR_CHAT_LINES", f"{10**9},{10**9},{sizes[-1]}")
    compacted = compaction.compact_now(seeded, THREAD, "manual")
    assert compacted["outcome"] == "replaced", compacted
    monkeypatch.delenv("NAVELSTAR_CHAT_LINES")
    _say(client, provider, 4)
    ids = _round_ids(client)
    assert client.delete(f"/agent/threads/{THREAD}/rounds/{ids[0]}").status_code == 200
    _say(client, provider, 5)
    ids = _round_ids(client)
    assert len(ids) == 5 and provider.chats == 5

    # 这本书里真有那两条路：第 2、3 轮的记录里重发的历史指着第 1 轮的消息（消息里有第 1 轮的记号）；作废的那份摘要压过第 1 轮、里面有作者原话。
    live = seeded / "collab.sqlite3"
    with closing(sqlite3.connect(live)) as conn:
        histories = {row[0]: json.loads(row[1]) for row in conn.execute("SELECT round_id, history_json FROM round_request WHERE sent=1")}
        messages = dict(conn.execute("SELECT hash, message_json FROM request_message").fetchall())
        summaries = conn.execute("SELECT status, covered_json, program_block FROM thread_summary").fetchall()
    assert set(histories) == set(ids)
    for later in ids[1:3]:
        first = [digest for group in histories[later] if group["roundId"] == ids[0] for digest in group["messages"]]
        assert any(said(1) in messages[digest] for digest in first) and any(answered(1) in messages[digest] for digest in first)
    assert [(status, json.loads(covered)) for status, covered, _ in summaries] == [("invalid", ids[:2])]
    assert said(1) in summaries[0][2]
    return {"client": client, "ids": ids, "live": live}


def _export(client: TestClient, **query: bool) -> bytes:
    response = client.get("/packages/export", params={key: str(value).lower() for key, value in query.items()})
    assert response.status_code == 200, response.text
    return response.content


def _members(payload: bytes) -> dict[str, bytes]:
    with zipfile.ZipFile(io.BytesIO(payload)) as archive:
        return {name: archive.read(name) for name in archive.namelist()}


def _found(payload: bytes, marker: str) -> list[str]:
    """哪几个文件里按原始字节搜得到这一串。"""
    return sorted(name for name, data in _members(payload).items() if marker.encode() in data)


def _collab_in(payload: bytes, sql: str) -> list[tuple[Any, ...]]:
    with tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "collab.sqlite3"
        path.write_bytes(_members(payload)["collab.sqlite3"])
        with closing(sqlite3.connect(path)) as conn:
            return [tuple(row) for row in conn.execute(sql)]


def _debug_counts(payload: bytes) -> list[int]:
    return [_collab_in(payload, f"SELECT COUNT(*) FROM {table}")[0][0] for table in DEBUG_RECORD_TABLES]


def test_leaving_conversations_out_leaves_no_word_of_them_in_any_file(book: dict[str, Any]) -> None:
    """不勾「包含协作对话」：五轮作者的话、AI 的回答，哪一个记号串在包里哪一个文件的原始字节里都搜不到；调试页那三张表在、是空的。
    刀：`request_message` 不清（记号在 collab 里）；清了不 VACUUM（删掉的行还在空闲页里）。"""
    payload = _export(book["client"], collab=False)
    for n in range(1, 6):
        assert _found(payload, said(n)) == [] and _found(payload, answered(n)) == [], n
    assert _debug_counts(payload) == [0, 0, 0]


def test_a_deleted_round_left_out_is_gone_from_the_debug_record_too(book: dict[str, Any]) -> None:
    """缺省导出（不带已删除的）：单删的第 1 轮作者的话、AI 的回答在包里搜不到——第 2、3 轮的记录里重发的历史本来指着它；第 2–5 轮的对话照样在
    （对话本身：轮次、作者的话、回答）。刀：`request_message` 不清；只清没人引用的（第 2、3 轮还引用着第 1 轮）；清了不 VACUUM；摘要不去掉。"""
    payload = _export(book["client"])
    ids = book["ids"]
    assert _found(payload, said(1)) == [] and _found(payload, answered(1)) == []
    assert [row[0] for row in _collab_in(payload, "SELECT id FROM round ORDER BY created_at, rowid")] == ids[1:]
    for n in range(2, 6):
        assert _found(payload, said(n)) == ["collab.sqlite3"] and _found(payload, answered(n)) == ["collab.sqlite3"], n
    assert _debug_counts(payload) == [0, 0, 0]


def test_a_summary_that_covered_a_left_out_round_goes_with_it(book: dict[str, Any]) -> None:
    """压缩摘要只挂着对话：压进过第 1 轮（单删了，摘要作废、行还在）的那一份里有第 1 轮作者的原话逐字。缺省导出 → 那份摘要整份不在，第 1 轮的原话
    在包里搜不到；那条对话本身在。全都带 → 摘要在（第 1 轮也带着）。刀：摘要不去掉。"""
    client = book["client"]
    payload = _export(client)
    assert _collab_in(payload, "SELECT COUNT(*) FROM thread_summary") == [(0,)]
    assert _collab_in(payload, "SELECT id FROM thread") == [(THREAD,)]
    assert _found(payload, said(1)) == []
    every = _export(client, collab=True, deletedCollab=True)
    assert [json.loads(row[0]) for row in _collab_in(every, "SELECT covered_json FROM thread_summary")] == [book["ids"][:2]]


def test_everything_ticked_still_carries_no_debug_record(book: dict[str, Any]) -> None:
    """「全都带」（四个勾都勾上）：调试页那三张表在、是空的；五轮对话（连单删的第 1 轮）都在，记号串都在 collab 里。
    刀：`request_message` 不清；只清没人引用的（留下的轮次连记录一起留着）。"""
    payload = _export(book["client"], collab=True, deletedCollab=True, history=True, index=True)
    assert _debug_counts(payload) == [0, 0, 0]
    assert [row[0] for row in _collab_in(payload, "SELECT id FROM round ORDER BY created_at, rowid")] == book["ids"]
    for n in range(1, 6):
        assert "collab.sqlite3" in _found(payload, said(n)) and "collab.sqlite3" in _found(payload, answered(n)), n


def test_an_imported_package_shows_every_round_as_before_the_record(book: dict[str, Any], tmp_path: Path) -> None:
    """导入这样的包（缺省导出的、全都带的各一份）：调试页那几轮照「记录之前」那一支回（`recorded` 是 before），每一轮都打得开、不报错，上下文和
    这一轮的回答照样读得到；整本书「几轮记下了」是 0。"""
    client = book["client"]
    for name, payload, ids in (("shown", _export(client), book["ids"][1:]),
                               ("every", _export(client, collab=True, deletedCollab=True), book["ids"])):
        target = book_in_works_root(f"{name}.navelstar")  # `?package=` 只收书单上的书（EXP-BATCH46 第 5 条）：另一本建在作品文件夹里
        seed_package(target)
        imported = client.post("/packages/import", params={"package": str(target)}, content=payload)
        assert imported.status_code == 200, imported.text
        other = TestClient(create_app(target))
        listed = other.get("/agent/debug/rounds", params={"thread": THREAD})
        assert listed.status_code == 200, listed.text
        DebugRounds.model_validate(listed.json())
        rows = listed.json()["rounds"]
        assert [one["roundId"] for one in rows] == ids
        assert {(one["recorded"], one["recordNote"]) for one in rows} == {("before", "这一轮在记录之前，只有上下文和消息")}
        for round_id in ids:
            view = other.get("/agent/debug/round", params={"id": round_id})
            assert view.status_code == 200, view.text
            DebugRound.model_validate(view.json())
            body = view.json()
            assert body["recorded"] == "before" and body["systemPrompt"] is None and body["history"] is None
            assert body["context"]["text"] == CONTEXT and "AI-REPLY-" in body["thisRound"]["assistantText"]
        info = other.get("/agent/debug/threads").json()["info"]
        assert (info["roundCount"], info["recordedRoundCount"]) == (len(ids), 0)


def test_exporting_leaves_the_live_debug_record_alone(book: dict[str, Any]) -> None:
    """在线的书：几种勾法各导一次、再问一次大小，那三张表一行不差（行数一样、每一行一样）；调试页照旧是「记下了」。"""
    client = book["client"]
    before = _debug_rows(book["live"])
    assert len(before["round_request"]) == 5 and all(before.values())
    _export(client)
    _export(client, collab=False)
    _export(client, collab=True, deletedCollab=True, history=True, index=True, modelSettings=True)
    assert client.get("/packages/export/parts").status_code == 200
    assert _debug_rows(book["live"]) == before
    rows = client.get("/agent/debug/rounds", params={"thread": THREAD}).json()["rounds"]
    assert {one["recorded"] for one in rows} == {"recorded"}


def test_the_export_sizes_leave_the_debug_record_out_too(seeded: Path, provider: _Provider) -> None:
    """导出前那一问（`GET /packages/export/parts`）量的也是不带调试页记录的那几份：一轮都没删的书，「已删除的协作对话」是 0 字节（整份那一份不清
    的话，调试页的记录全算进这一格）。刀：量大小时整份那一份不清。"""
    client = TestClient(create_app(seeded))
    _say(client, provider, 1)
    _say(client, provider, 2)
    assert all(_debug_rows(seeded / "collab.sqlite3").values())
    parts = {one["key"]: one["bytes"] for one in client.get("/packages/export/parts").json()["parts"]}
    assert parts["deletedCollab"] == 0 and parts["collab"] > 0
