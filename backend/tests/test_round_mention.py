"""协作输入框里 @ 点名的几样（作者 11-21：「在协作对话框中输入 @xxx 回车选择命中的时候，协作原位置也要有文本对应，是链接形式的。最好链接前面
还有个条目对应分类的icon。」；单子 order-mention-link，合同 `contracts/round-mentions.json`）。

作者那句话里原样写「@名字」，前端另交 `forwardedProps.mentions`（每一样 `{kind, targetId, label, start, end}`，UTF-16 下标）。后端：
- 逐条核（`agent._round_mentions`），合同里那几种对不上的各丢一条、对的照留，这一轮照发；
- 这一轮开场那一段紧跟「本轮开场上下文清单」多一块「@名字 → id（类）」，作者那句话一字不改，固定段和历史照旧；没点名整块没有；
- 存进 `round_mention`，读对话每一轮回 `mentions`（旧轮、没点名的是 `[]`）；删一轮 / 整条照 `round_quote` 那一套（挪进「已删除」，行不删）；
- 旧书打开时建上这张表、不升版本号，原有的每一行一个字不动。
"""
from __future__ import annotations

import json
import sqlite3
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

import backend.agent as agent_module
from backend.agent import MENTION_HEAD, MENTION_KINDS, MENTION_LIMIT, _mention_line, _round_mentions
from backend.app import create_app
from backend.collab import delete_round, delete_thread, load_thread
from backend.settings import AUTHOR_WORDS_LEAD, ROUND_TEXT_LEAD
from backend.tests.test_prompt_cache import _main, _model

CONTRACT = json.loads((Path(__file__).resolve().parents[2] / "contracts" / "round-mentions.json").read_text(encoding="utf-8"))
THREAD = "mention-thread"
FOCUS = {"kind": "chapter", "id": "c3"}
ROUND_MARK = "本轮开场上下文清单"
# 样书里真有的三样：设定卡 k1 沈砚、第 3 章 c3、参考资料 m1。
SAID = "看看@沈砚和@第3章 青绫纸，再对一下@唐代巡夜职掌摘录"
MENTIONS = [
    {"kind": "concept", "targetId": "k1", "label": "沈砚", "start": 2, "end": 5},
    {"kind": "chapter", "targetId": "c3", "label": "第3章 青绫纸", "start": 6, "end": 14},
    {"kind": "material", "targetId": "m1", "label": "唐代巡夜职掌摘录", "start": 19, "end": 28},
]
LINE = "@沈砚 → k1（设定卡）；@第3章 青绫纸 → c3（章节）；@唐代巡夜职掌摘录 → m1（参考资料）"


def test_the_contract_pins_the_same_kinds_limit_and_head_as_the_code() -> None:
    assert {kind: (one["name"], one["workKey"]) for kind, one in CONTRACT["kinds"].items()} == MENTION_KINDS
    assert CONTRACT["limit"] == MENTION_LIMIT
    assert CONTRACT["opening"]["head"] == MENTION_HEAD


@pytest.mark.parametrize("case", CONTRACT["cases"], ids=[case["name"] for case in CONTRACT["cases"]])
def test_each_contract_case_keeps_exactly_the_listed_mentions_and_writes_the_listed_line(case: dict[str, Any]) -> None:
    payload = {"forwardedProps": {"mentions": case["mentions"]}}
    kept = _round_mentions(payload, CONTRACT["work"], case["userMessage"])
    assert kept == [case["mentions"][index] for index in case["kept"]]
    line = _mention_line(kept)
    assert line == (None if case["line"] is None else f"{MENTION_HEAD}{case['line']}")


def test_no_list_means_no_mentions_and_the_limit_keeps_the_first_ones() -> None:
    work = CONTRACT["work"]
    for given in (None, "k4", {"kind": "concept"}, 3):
        assert _round_mentions({"forwardedProps": {"mentions": given}}, work, "@北衙") == []
    assert _round_mentions({"forwardedProps": {}}, work, "@北衙") == []
    assert _round_mentions({}, work, "@北衙") == []
    said = "@北衙" * (MENTION_LIMIT + 3)
    many = [{"kind": "concept", "targetId": "k4", "label": "北衙", "start": 3 * index, "end": 3 * index + 3}
            for index in range(MENTION_LIMIT + 3)]
    kept = _round_mentions({"forwardedProps": {"mentions": many}}, work, said)
    assert kept == many[:MENTION_LIMIT]


def test_the_opening_gets_the_line_right_after_the_context_list_and_the_words_and_fixed_part_stay_the_same(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    from backend.tests.test_forced_skills import _round_text

    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _model(requests))
    client = TestClient(create_app(seeded))
    for text, mentions in (("先说一句", None), (SAID, MENTIONS), ("再说一句", None)):
        forwarded: dict[str, Any] = {"contextText": "【当前章】第3章 青绫纸", "includeRecap": False}
        if mentions is not None:
            forwarded["mentions"] = mentions
        response = client.post(
            "/agent/chat",
            headers={"x-agent-thread-id": THREAD, "x-agent-focus": json.dumps(FOCUS)},
            json={"threadId": THREAD, "runId": f"run-{text}", "messages": [{"id": f"m-{text}", "role": "user", "content": text}],
                  "tools": [], "context": [], "forwardedProps": forwarded},
        )
        assert response.status_code == 200, response.text
        assert "RUN_ERROR" not in response.text
    first, second, third = _main(requests)

    _, said = _round_text(second)
    assert f"{MENTION_HEAD}{LINE}" in said
    # 紧跟清单那一块、在作者的话前面；作者那句话原样（只有「@名字」，没有 id）。
    assert said.index(ROUND_MARK) < said.index(MENTION_HEAD) < said.index(AUTHOR_WORDS_LEAD)
    assert said.endswith(f"\n\n{AUTHOR_WORDS_LEAD}\n{SAID}")
    assert said.startswith(ROUND_TEXT_LEAD)
    # 没点名的两轮：这一块整个没有。
    for other in (first, third):
        assert MENTION_HEAD not in json.dumps(other, ensure_ascii=False)

    # 固定段（系统提示、工具）同不点名那几轮逐字一样：缓存前缀不作废。
    def fixed(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
        return [one for one in messages if one["role"] == "system" and ROUND_MARK not in str(one.get("content"))]

    assert fixed(second) == fixed(first) == fixed(third)
    # 第 3 轮重放的历史里第 2 轮作者那句话就是原话（那一行只在第 2 轮自己那一段里，不进历史）。
    history = json.dumps(third[:-1], ensure_ascii=False)
    assert SAID in history and MENTION_HEAD not in history

    # 调试页那一份按块记：多一块 mentions，拼回去就是发出去的那一段。
    conn = sqlite3.connect(seeded / "collab.sqlite3")
    try:
        parts = [json.loads(row[0]) for row in conn.execute("SELECT round_parts_json FROM round_request ORDER BY rowid")]
    finally:
        conn.close()
    names = [[part["id"] for part in one] for one in parts]
    assert "mentions" in names[1] and "mentions" not in names[0] and "mentions" not in names[2]
    assert {part["id"]: part["text"] for part in parts[1]}["mentions"] == f"{MENTION_HEAD}{LINE}"
    assert names[1].index("mentions") == names[1].index("context") + 1


def _scripted() -> Any:
    from pydantic_ai.models.function import FunctionModel

    async def stream(_messages: Any, _info: Any) -> AsyncIterator[Any]:
        yield "好的。"

    return FunctionModel(stream_function=stream)


@pytest.fixture
def client(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    model = _scripted()
    monkeypatch.setattr(agent_module, "configured_model", lambda: model)
    return TestClient(create_app(seeded))


def _say(client: TestClient, text: str, mentions: Any = None, *, thread: str = THREAD) -> None:
    forwarded: dict[str, Any] = {"contextText": ""}
    if mentions is not None:
        forwarded["mentions"] = mentions
    response = client.post(
        "/agent/chat",
        headers={"x-agent-thread-id": thread, "x-agent-focus": json.dumps(FOCUS)},
        json={"threadId": thread, "runId": f"run-{text}", "messages": [{"id": f"m-{text}", "role": "user", "content": text}],
              "tools": [], "context": [], "forwardedProps": forwarded},
    )
    assert response.status_code == 200, response.text
    assert "RUN_ERROR" not in response.text


def _rounds(client: TestClient, thread: str = THREAD) -> list[dict[str, Any]]:
    response = client.get(f"/agent/threads/{thread}")
    assert response.status_code == 200
    return list(response.json()["rounds"])


def _rows(package: Path) -> list[tuple[Any, ...]]:
    conn = sqlite3.connect(package / "collab.sqlite3")
    try:
        return [tuple(row) for row in conn.execute('SELECT round_id, seq, kind, target_id, label, start, "end" FROM round_mention ORDER BY rowid')]
    finally:
        conn.close()


def test_mentions_ride_with_their_round_and_read_back_without_touching_the_words(seeded: Path, client: TestClient) -> None:
    _say(client, "不点名的一句")
    _say(client, SAID, MENTIONS)

    plain, named = _rounds(client)
    assert plain["mentions"] == []
    assert named["mentions"] == MENTIONS
    assert named["userMessage"] == SAID
    assert _rows(seeded) == [(named["id"], seq, one["kind"], one["targetId"], one["label"], one["start"], one["end"])
                             for seq, one in enumerate(MENTIONS)]
    # 「协作对话管理」读的那一份（继承同一个形状）也带着。
    managed = client.get(f"/agent/manage/threads/{THREAD}")
    assert managed.status_code == 200, managed.text
    assert [one["mentions"] for one in managed.json()["rounds"]] == [[], MENTIONS]


def test_mentions_that_do_not_fit_are_dropped_one_by_one_and_the_round_still_goes_out(seeded: Path, client: TestClient) -> None:
    said = "@北衙看@沈砚"
    given: list[Any] = [
        {"kind": "concept", "targetId": "k404", "label": "北衙", "start": 0, "end": 3},
        {"kind": "timeNode", "targetId": "k4", "label": "北衙", "start": 0, "end": 3},
        {"kind": "concept", "targetId": "k4", "label": "北门", "start": 0, "end": 3},
        {"kind": "concept", "targetId": "k1", "label": "沈砚", "start": 4, "end": 99},
        "k1",
        {"kind": "concept", "targetId": "k1", "label": "沈砚", "start": 4, "end": 7},
    ]
    _say(client, said, given)
    for whole in ("k4", {"kind": "concept"}, 7):
        _say(client, f"整格不是数组：{whole}", whole)

    rounds = _rounds(client)
    assert [one["userMessage"] for one in rounds] == [said, "整格不是数组：k4", "整格不是数组：{'kind': 'concept'}", "整格不是数组：7"]
    assert rounds[0]["mentions"] == [given[-1]]
    assert [one["mentions"] for one in rounds[1:]] == [[], [], []]
    assert len(_rows(seeded)) == 1


def test_deleting_the_round_or_the_thread_keeps_its_mentions(seeded: Path, client: TestClient) -> None:
    _say(client, SAID, MENTIONS)
    _say(client, "@沈砚", [{"kind": "concept", "targetId": "k1", "label": "沈砚", "start": 0, "end": 3}])
    named, kept = _rounds(client)
    rows = _rows(seeded)
    assert len(rows) == 4

    # 同 round_quote（单 35 起）：删一轮 / 整条是挪进「已删除」，行不删（撤回删除时原样回来）。
    delete_round(seeded, THREAD, named["id"])
    assert _rows(seeded) == rows
    thread = load_thread(seeded, THREAD)
    assert thread is not None and [one["id"] for one in thread["rounds"]] == [kept["id"]]
    assert thread["rounds"][0]["mentions"] == [{"kind": "concept", "targetId": "k1", "label": "沈砚", "start": 0, "end": 3}]
    delete_thread(seeded, THREAD)
    assert _rows(seeded) == rows
    assert load_thread(seeded, THREAD) is None


def test_an_old_book_gets_the_table_on_open_and_its_rounds_read_back_without_mentions(seeded: Path) -> None:
    """11-21 以前的 `collab.sqlite3`（有 `round_quote`、没有 `round_mention`）：打开时建上这张表、不升版本号，旧轮的 `mentions` 是 `[]`，原有的
    每一行一个字不动。"""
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
        CREATE TABLE round_quote (round_id TEXT PRIMARY KEY REFERENCES round(id),
          kind TEXT NOT NULL, target_id TEXT NOT NULL, label TEXT NOT NULL, choice TEXT);
        PRAGMA user_version = 2;
        """
    )
    answer = json.dumps([{"kind": "response", "parts": [{"part_kind": "text", "content": "旧回答"}], "timestamp": "2026-11-01T00:00:00Z"}])
    old.execute("INSERT INTO thread VALUES ('t-old', '{\"kind\": \"chapter\", \"id\": \"c3\"}', '2026-11-01', '2026-11-02', NULL)")
    old.execute("INSERT INTO round VALUES ('r-old', 't-old', '2026-11-01', '旧问题 @北衙', ?, '{}')", (answer,))
    old.execute("INSERT INTO context_snapshot(round_id, context_text) VALUES ('r-old', '旧清单')")
    old.commit()
    tables = ("thread", "round", "context_snapshot", "round_quote")
    before: dict[str, tuple[list[str], list[Any]]] = {}
    for table in tables:
        cursor = old.execute(f"SELECT * FROM {table} ORDER BY 1")
        before[table] = ([one[0] for one in cursor.description], cursor.fetchall())
    old.close()

    thread = load_thread(seeded, "t-old")
    assert thread is not None
    [only] = thread["rounds"]
    assert (only["userMessage"], only["mentions"]) == ("旧问题 @北衙", [])

    after = sqlite3.connect(path)
    try:
        assert after.execute("PRAGMA user_version").fetchone()[0] == 2
        assert after.execute("SELECT COUNT(*) FROM round_mention").fetchone()[0] == 0
        for table, (columns, rows) in before.items():
            assert after.execute(f"SELECT {', '.join(columns)} FROM {table} ORDER BY 1").fetchall() == rows, table
    finally:
        after.close()
