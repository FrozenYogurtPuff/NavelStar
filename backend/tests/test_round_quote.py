"""对话气泡里的引用块（作者 10-11：「在卡片上附理由重新修改后……UI上没有显示是针对哪一个卡片的修改……请在输入中可以加上引用回复之类的
Blockquotes」；选方向同样标明引用的是上文哪一块方向）。

后端只管**存一格、读回来**：`forwardedProps.quote = {kind, targetId, label}` 随这一轮走，核过指向的东西在这条对话里才进 `round_quote`，
读对话那一路每轮多一格 `quote`（没有是 `null`）。走产品入口（`POST /agent/chat`），模型换成照稿子出的 `FunctionModel`，提议、方向都由
产品的工具记下（同 `e2e_fixture.create_tool_rounds_fixture`）。

- 带卡引用发一轮 → 读回来那一轮有引用（种类、指向、显示字），`userMessage` 一字不变；
- 指向这条对话里没有的卡 / 方向块，或者形状不对 → 不存那一格，这一轮照发、照存；
- 方向块：记着点的是哪一个（「其他：我自己说」是 `null`），刷新之后前端照它标记号；
- 删这一轮、删整条对话 → 引用那一行跟着没；旧书打开时补上这张表，旧轮读出来是 `null`，别的一行不动。
"""
from __future__ import annotations

import json
import sqlite3
from collections.abc import AsyncIterator, Sequence
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

import backend.agent as agent_module
from backend.app import create_app
from backend.change_set import append_item
from backend.collab import delete_round, delete_thread, load_thread

THREAD = "quote-thread"
FOCUS = {"kind": "chapter", "id": "c3"}
CARD_CALL = ("propose_card", {
    "action": "set_description", "id": "k1", "at": "origin", "description": "换了一版的描述。",
    "exists_from": "unchanged", "exists_until": "unchanged", "rationale": "第一版",
})
DIRECTIONS_CALL = ("offer_directions", {"directions": [
    {"id": "d1", "title": "收得更冷", "note": "少写心理"},
    {"id": "d2", "title": "放出火气", "note": ""},
]})


def _scripted(calls: Sequence[tuple[str, dict[str, Any]]]) -> Any:
    """每一次被问先按次序调完 `calls` 里的工具，再说一句话收尾。"""
    from pydantic_ai.models.function import DeltaToolCall, FunctionModel

    cursor = 0

    async def stream(_messages: Any, _info: Any) -> AsyncIterator[Any]:
        nonlocal cursor
        if cursor < len(calls):
            name, args = calls[cursor]
            cursor += 1
            yield {0: DeltaToolCall(name=name, json_args=json.dumps(args, ensure_ascii=False))}
        else:
            yield "好的。"

    return FunctionModel(stream_function=stream)


@pytest.fixture
def client(seeded: Path) -> TestClient:
    return TestClient(create_app(seeded))


def _say(
    client: TestClient, monkeypatch: pytest.MonkeyPatch, text: str, *,
    calls: Sequence[tuple[str, dict[str, Any]]] = (), forwarded: dict[str, Any] | None = None,
    thread: str = THREAD,
) -> None:
    model = _scripted(calls)
    monkeypatch.setattr(agent_module, "configured_model", lambda: model)
    response = client.post(
        "/agent/chat",
        headers={"x-agent-thread-id": thread, "x-agent-focus": json.dumps(FOCUS)},
        json={
            "threadId": thread, "runId": f"run-{text}",
            "messages": [{"id": f"m-{text}", "role": "user", "content": text}],
            "tools": [], "context": [],
            "forwardedProps": {"contextText": "", **(forwarded or {})},
        },
    )
    assert response.status_code == 200, response.text
    assert "RUN_ERROR" not in response.text


def _rounds(client: TestClient, thread: str = THREAD) -> list[dict[str, Any]]:
    response = client.get(f"/agent/threads/{thread}")
    assert response.status_code == 200
    return list(response.json()["rounds"])


def _quote_rows(package: Path) -> list[tuple[Any, ...]]:
    conn = sqlite3.connect(package / "collab.sqlite3")
    try:
        return [tuple(row) for row in conn.execute("SELECT round_id, kind, target_id, label, choice FROM round_quote")]
    finally:
        conn.close()


def _card_in_thread(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> str:
    _say(client, monkeypatch, "改一下沈砚", calls=[CARD_CALL])
    [item] = client.get("/change-items", params={"threadId": THREAD}).json()
    return str(item["id"])


def _directions_call_id(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> str:
    _say(client, monkeypatch, "这一段怎么改", calls=[DIRECTIONS_CALL])
    [call_id] = [
        segment["callId"] for one in _rounds(client) for segment in one["segments"]
        if segment["kind"] == "tool" and segment["name"] == "offer_directions"
    ]
    assert isinstance(call_id, str) and call_id
    return call_id


def test_a_card_quote_rides_with_its_round_and_reads_back_without_touching_the_words(
    seeded: Path, client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    item_id = _card_in_thread(client, monkeypatch)
    said = "还是个二次元社恐笨蛋宅女，参考波奇那样的"
    _say(client, monkeypatch, said, calls=[CARD_CALL], forwarded={
        "derivedFromItemId": item_id,
        "quote": {"kind": "card", "targetId": item_id, "label": "星见 巡"},
    })

    first, second = _rounds(client)
    assert first["quote"] is None
    assert second["quote"] == {"kind": "card", "targetId": item_id, "label": "星见 巡", "choice": None}
    # 引用不拼进作者那句话：存下的、读回来的都一字不变。
    assert second["userMessage"] == said
    assert _quote_rows(seeded) == [(second["id"], "card", item_id, "星见 巡", None)]


def test_a_direction_quote_names_the_block_and_which_one_was_picked(
    client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    call_id = _directions_call_id(client, monkeypatch)
    label = "收得更冷 / 放出火气"
    _say(client, monkeypatch, "按「放出火气」这个方向写", forwarded={
        "chosenDirectionId": "d2", "quote": {"kind": "direction", "targetId": call_id, "label": label},
    })
    # 「其他：我自己说」：作者写的那段原样就是这一轮的话；选的是「其他」，`choice` 是 null。
    _say(client, monkeypatch, "我想要两个人都不说话", forwarded={
        "customDirection": True, "quote": {"kind": "direction", "targetId": call_id, "label": label},
    })

    _, picked, own = _rounds(client)
    assert picked["quote"] == {"kind": "direction", "targetId": call_id, "label": label, "choice": "d2"}
    assert own["quote"] == {"kind": "direction", "targetId": call_id, "label": label, "choice": None}
    assert (picked["userMessage"], own["userMessage"]) == ("按「放出火气」这个方向写", "我想要两个人都不说话")


def test_a_quote_that_names_nothing_in_this_thread_is_dropped_and_the_round_still_goes_out(
    seeded: Path, client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    item_id = _card_in_thread(client, monkeypatch)
    call_id = _directions_call_id(client, monkeypatch)
    elsewhere = append_item(
        seeded, thread_id="another-thread", round_id="r-other", kind="text.replace",
        target={"chapter_id": "c1", "anchor": "巡夜"}, payload={"text": "别处"}, rationale="别处", base={"text": "巡夜"},
    )
    refused: list[Any] = [
        {"kind": "card", "targetId": "no-such-item", "label": "没有这张"},
        {"kind": "card", "targetId": str(elsewhere["id"]), "label": "别的对话里的"},
        # 方向块：id 对不上的、指着一张卡的（那一次不是 offer_directions）。
        {"kind": "direction", "targetId": "no-such-call", "label": "没有这一块"},
        {"kind": "direction", "targetId": item_id, "label": "那是一张卡"},
        # 形状不对：当没有。
        {"kind": "beat", "targetId": item_id, "label": "认不出的种类"},
        {"kind": "card", "targetId": item_id, "label": "   "},
        {"kind": "card", "label": "缺指向"},
        "card",
    ]
    for index, quote in enumerate(refused):
        _say(client, monkeypatch, f"第 {index} 句", forwarded={"quote": quote})

    rounds = _rounds(client)
    # 两轮垫底的 + 每一句都照发、照存了一轮，只是没有引用那一格。
    assert [one["userMessage"] for one in rounds[2:]] == [f"第 {index} 句" for index in range(len(refused))]
    assert [one["quote"] for one in rounds] == [None] * (2 + len(refused))
    assert _quote_rows(seeded) == []
    # 同一条对话里真有的那两样照存（对照：上面不存不是因为这一路坏了）。
    _say(client, monkeypatch, "对照卡", forwarded={"quote": {"kind": "card", "targetId": item_id, "label": "沈砚"}})
    _say(client, monkeypatch, "对照方向", forwarded={"quote": {"kind": "direction", "targetId": call_id, "label": "两块"}})
    assert [one["quote"]["label"] for one in _rounds(client)[-2:]] == ["沈砚", "两块"]


def test_deleting_the_round_or_the_thread_keeps_its_quote(
    seeded: Path, client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    item_id = _card_in_thread(client, monkeypatch)
    for said in ("再收一点", "再放一点"):
        _say(client, monkeypatch, said, forwarded={"quote": {"kind": "card", "targetId": item_id, "label": "沈砚"}})
    _, quoted, kept = _rounds(client)
    assert len(_quote_rows(seeded)) == 2

    # ~~删一轮 / 整条，引用那一行跟着删~~——单 35 起挪进「已删除」，一样不删（撤回删除时原样回来）；协作栏里看不见那一轮。
    rows = _quote_rows(seeded)
    delete_round(seeded, THREAD, quoted["id"])
    assert _quote_rows(seeded) == rows
    thread = load_thread(seeded, THREAD)
    assert thread is not None and quoted["id"] not in [one["id"] for one in thread["rounds"]]
    assert [one["id"] for one in thread["rounds"]][-1] == kept["id"]

    delete_thread(seeded, THREAD)
    assert _quote_rows(seeded) == rows
    assert load_thread(seeded, THREAD) is None


def test_an_old_book_gets_the_table_on_open_and_its_rounds_read_back_without_a_quote(seeded: Path) -> None:
    """10-10 那一版的 `collab.sqlite3`（有 `round_forced_skill`、没有 `round_quote`）：打开时建上这张表、不升版本号，旧轮的 `quote`
    是 `null`，原有的每一行一个字不动。"""
    path = seeded / "collab.sqlite3"
    old = sqlite3.connect(path)
    old.executescript(
        """
        CREATE TABLE thread (id TEXT PRIMARY KEY, focus_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
          opening_text TEXT);
        CREATE TABLE round (id TEXT PRIMARY KEY, thread_id TEXT NOT NULL REFERENCES thread(id), created_at TEXT NOT NULL,
          user_message TEXT NOT NULL, messages_json TEXT NOT NULL, focus_json TEXT NOT NULL);
        CREATE TABLE context_snapshot (id INTEGER PRIMARY KEY AUTOINCREMENT, round_id TEXT NOT NULL REFERENCES round(id),
          context_text TEXT NOT NULL);
        CREATE TABLE tool_call (id INTEGER PRIMARY KEY AUTOINCREMENT, round_id TEXT NOT NULL REFERENCES round(id),
          tool_name TEXT NOT NULL, arguments_json TEXT NOT NULL, result_json TEXT NOT NULL);
        CREATE TABLE round_forced_skill (id INTEGER PRIMARY KEY AUTOINCREMENT, round_id TEXT NOT NULL REFERENCES round(id),
          skill_id TEXT NOT NULL, name TEXT NOT NULL);
        PRAGMA user_version = 2;
        """
    )
    answer = json.dumps([{"kind": "response", "parts": [{"part_kind": "text", "content": "旧回答"}], "timestamp": "2026-10-01T00:00:00Z"}])
    old.execute("INSERT INTO thread VALUES ('t-old', '{\"kind\": \"chapter\", \"id\": \"c3\"}', '2026-10-01', '2026-10-02', NULL)")
    old.execute("INSERT INTO round VALUES ('r-old', 't-old', '2026-10-01', '旧问题', ?, '{}')", (answer,))
    old.execute("INSERT INTO context_snapshot(round_id, context_text) VALUES ('r-old', '旧清单')")
    old.commit()
    tables = ("thread", "round", "context_snapshot", "tool_call", "round_forced_skill")
    before: dict[str, tuple[list[str], list[Any]]] = {}
    for table in tables:
        cursor = old.execute(f"SELECT * FROM {table} ORDER BY 1")
        before[table] = ([one[0] for one in cursor.description], cursor.fetchall())
    old.close()

    thread = load_thread(seeded, "t-old")
    assert thread is not None
    [only] = thread["rounds"]
    assert (only["userMessage"], only["quote"]) == ("旧问题", None)

    after = sqlite3.connect(path)
    try:
        assert after.execute("PRAGMA user_version").fetchone()[0] == 2
        assert after.execute("SELECT COUNT(*) FROM round_quote").fetchone()[0] == 0
        # 原有的那几列一个字不动。~~`SELECT *` 整行比~~：单 35 起老库打开时 thread / round 还补上 status、status_at、deleted_at 三列（新列，
        # 原有的都算显示中，见 test_collab_manage 的老库那一条）。
        for table, (columns, rows) in before.items():
            assert after.execute(f"SELECT {', '.join(columns)} FROM {table} ORDER BY 1").fetchall() == rows, table
    finally:
        after.close()
