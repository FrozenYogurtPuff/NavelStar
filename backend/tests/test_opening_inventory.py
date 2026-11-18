"""开场盘点 + 读笔记的工具（作者 2026-10-05：「在ai每个对话thread中首次协作的上下文中添加一个盘点（即目前书籍有多少卷、多少章、多少卷纲、
多少章纲、多少笔记、多少概念卡、多少关系卡、多少参考材料、多少时间节点、多少故事计划线），以一种合适不突兀的方式编排进去，这样能够让ai有的放矢，
知道应该调用什么工具去查询」；作者定的三条：只放开场那一份、给 AI 加一个读笔记的工具、作者在界面上不用看到）。

三轮那几条照 `test_prompt_cache.py` 的办法：**走产品入口**（`agent.dispatch`，AG-UI 的 `ReinjectSystemPrompt` 照样在），用产品的模型类
（`EffortRetryModel`），只在最底层（`/chat/completions` 那一下）把发出去的请求原样记下来。
"""
from __future__ import annotations

import asyncio
import json
import re
import sqlite3
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import httpx2
import pytest

import backend.agent as agent_module
import backend.settings as settings_module
from backend import notes
from backend.agent_tools import note_title, read_note
from backend.collab import (
    _connect,
    list_thread_summaries,
    load_history,
    load_thread,
    save_round,
    thread_opening,
)
from backend.storage import load_work

LEAD = agent_module.OPENING_LEAD
NOTE_A = "01ARZ3NDEKTSV4RRFFQ69G5FN1"
NOTE_B = "01ARZ3NDEKTSV4RRFFQ69G5FN2"
NOTE_C = "01ARZ3NDEKTSV4RRFFQ69G5FN3"
FOLDER = "01ARZ3NDEKTSV4RRFFQ69G5F01"
INNER = "01ARZ3NDEKTSV4RRFFQ69G5F02"


@pytest.fixture(autouse=True)
def _fresh_provider_memory(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings_module, "_EFFORT_CEILING", {})
    monkeypatch.setattr(settings_module, "_CACHE_KEY_UNSUPPORTED", set())


def _model(requests: list[dict[str, Any]]) -> Any:
    """一个假服务商：记下每一次请求的请求体，每次回一句话。"""
    from openai import AsyncOpenAI
    from pydantic_ai.providers.openai import OpenAIProvider

    def chunk(delta: dict[str, Any], finish: str | None = None) -> str:
        return "data: " + json.dumps({"id": "c", "object": "chat.completion.chunk", "created": 0, "model": "demo",
                                      "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}) + "\n\n"

    def handler(request: httpx2.Request) -> httpx2.Response:
        requests.append(json.loads(request.content))
        text = chunk({"role": "assistant", "content": f"第 {len(requests)} 次回答"}) + chunk({}, "stop")
        return httpx2.Response(200, headers={"content-type": "text/event-stream"}, content=(text + "data: [DONE]\n\n").encode())

    client = AsyncOpenAI(base_url="http://fake/v1", api_key="sk-test",
                         http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)))
    return settings_module.EffortRetryModel("demo", provider=OpenAIProvider(openai_client=client))


def _round(package: Path, thread: str, run_id: str, user_message: str) -> str:
    """走产品入口发一轮，把回包读完、交回整份回包（流）的字。"""
    from starlette.requests import Request

    body = json.dumps({
        "threadId": thread, "runId": run_id,
        "messages": [{"id": run_id, "role": "user", "content": user_message}],
        "tools": [], "context": [], "forwardedProps": {"contextText": "【当前章】第3章 青绫纸"},
    }, ensure_ascii=False).encode()
    count = 0

    async def receive() -> dict[str, object]:
        nonlocal count
        count += 1
        if count == 1:
            return {"type": "http.request", "body": body, "more_body": False}
        await asyncio.sleep(3600)
        return {"type": "http.request", "body": b"", "more_body": False}

    async def run() -> str:
        request = Request({"type": "http", "method": "POST", "path": "/agent/chat", "headers": [(b"content-type", b"application/json")], "query_string": b""}, receive)
        response = await agent_module.dispatch(request, str(package), thread_id=thread, now_time_id="t3",
                                               focus={"kind": "chapter", "id": "c3"})
        chunks = [chunk async for chunk in response.body_iterator]
        said = "".join(c.decode() if isinstance(c, bytes) else c for c in chunks)
        assert "RUN_ERROR" not in said
        return said

    return asyncio.run(run())


def _openings(messages: list[dict[str, Any]]) -> list[int]:
    """哪几条是开场盘点（按开头认；它是一条 user 消息）。"""
    return [index for index, message in enumerate(messages) if LEAD in str(message.get("content"))]


def _counted(package: Path) -> dict[str, int]:
    """**另一份数法**：直接查书的库，不经过 `load_work` 和 `opening_inventory`。"""
    conn = sqlite3.connect(package / "work.sqlite3")
    try:
        def one(sql: str) -> int:
            return int(conn.execute(sql).fetchone()[0])

        return {
            "volumes": one("SELECT COUNT(*) FROM volume"),
            "volume_outlines": one("SELECT COUNT(*) FROM volume WHERE trim(outline) <> ''"),
            "chapters": one("SELECT COUNT(*) FROM chapter"),
            "chapter_outlines": one("SELECT COUNT(*) FROM chapter WHERE trim(outline) <> ''"),
            "concepts": one("SELECT COUNT(*) FROM concept"),
            "relations": one("SELECT COUNT(*) FROM relation"),
            "materials": one("SELECT COUNT(*) FROM material"),
            "points": one("SELECT COUNT(*) FROM time_node WHERE kind = 'point'"),
            "groups": one("SELECT COUNT(*) FROM time_node WHERE kind = 'folder'"),
            "lines": one("SELECT COUNT(*) FROM story_line"),
            "nodes": one("SELECT COUNT(*) FROM plan_node"),
            "notes": one("SELECT COUNT(*) FROM note"),
        }
    finally:
        conn.close()


def _says_counts(text: str, counts: dict[str, int]) -> None:
    """盘点里每一类的数和书里对得上。是 0 也要写出来。"""
    for phrase in (
        f"{counts['volumes']} 卷，写了卷纲的 {counts['volume_outlines']} 卷",
        f"{counts['chapters']} 章，写了章纲的 {counts['chapter_outlines']} 章",
        f"概念卡 {counts['concepts']} 张、关系卡 {counts['relations']} 张",
        f"参考资料 {counts['materials']} 份",
        f"时间点 {counts['points']} 个，另有 {counts['groups']} 个分组",
        f"故事线 {counts['lines']} 条、计划节点 {counts['nodes']} 个",
        f"笔记 {counts['notes']} 条",
    ):
        assert phrase in text, (phrase, text)


def _main(requests: list[dict[str, Any]]) -> list[list[dict[str, Any]]]:
    return [request["messages"] for request in requests if "tools" in request]


def _add_note(package: Path, note_id: str, body: str, folder: str | None = None) -> None:
    notes.create_note(str(package), {"id": note_id, "body": body, **({"folderId": folder} if folder else {})})


# —— 三轮 ——


def test_first_round_carries_the_inventory_as_a_user_message_before_the_authors_words_with_the_books_counts(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _model(requests))
    _round(seeded, "inv-1", "run-1", "第1轮：看看这本书")
    [first] = _main(requests)
    [where] = _openings(first)
    said = first[where]
    # 一条 user 消息（不是 system：进了历史会被 `ReinjectSystemPrompt` 剥掉），写明不是作者说的。
    assert said["role"] == "user"
    assert said["content"].startswith(LEAD)
    # 在作者这一轮的话前面，**同一条**里（单子 order-be-request-shape I5，`settings.opening_with_first_words`；~~它后面另起一条作者这一轮的
    # user~~：两条 user 挨着，new-api 转 Claude 用空格拼起来、作者第一句话落进盘点那一条，deepseek-reasoner 回 400）：盘点、空一行、
    # 「本轮开场」（焦点、上下文清单……，`ROUND_TEXT_LEAD` 开头）、作者原话前面单起一行 `AUTHOR_WORDS_LEAD`、原话一字不差在最后。
    opening, rest = said["content"].split(f"\n\n{settings_module.ROUND_TEXT_LEAD}", 1)
    assert rest.endswith(f"\n\n{settings_module.AUTHOR_WORDS_LEAD}\n第1轮：看看这本书")
    assert not [message for message in first[where + 1:] if message["role"] == "user"]
    # 前面只有系统提示：它是这条对话里第一条非 system 的消息。
    assert all(message["role"] == "system" for message in first[:where])
    _says_counts(opening, _counted(seeded))
    assert opening.endswith("这是开这条对话时的数，书改了以工具查到的为准。")


def test_later_rounds_replay_it_in_the_same_place_word_for_word_even_after_the_book_changed(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _model(requests))
    _round(seeded, "inv-2", "run-1", "第1轮：看看这本书")
    # 书中途改了：多了一条笔记。
    _add_note(seeded, NOTE_A, "中途记的一条")
    _round(seeded, "inv-2", "run-2", "第2轮")
    _add_note(seeded, NOTE_B, "又记了一条")
    _round(seeded, "inv-2", "run-3", "第3轮")
    first, second, third = _main(requests)
    [where] = _openings(first)
    # 第一轮那一条：盘点、空一行、本轮那一段和作者原话（同一条，I5）。盘点那一截以后每一轮逐字一样。
    opening = first[where]["content"].split(f"\n\n{settings_module.ROUND_TEXT_LEAD}", 1)[0]
    for later in (second, third):
        # 同一个位置，只有这一条；还是和第一轮作者那句在同一条里（重放时没有本轮那一段，原话前面单起一行「作者这一轮的话：」）。
        assert _openings(later) == [where]
        assert later[where] == {"role": "user", "content": f"{opening}\n\n{settings_module.AUTHOR_WORDS_LEAD}\n第1轮：看看这本书"}
        assert later[where + 1]["role"] != "user"
    # 前提：书真的变了——现在重数会是另一份（不然「不跟着变」问不出东西）。
    assert agent_module.opening_inventory(load_work(seeded)) != opening
    assert "笔记 0 条" in opening
    # 跟着这条对话存下来的就是第一轮那一份（只是盘点：和作者那句合成一条只在发出去的那一串里，I5）。
    assert thread_opening(seeded, "inv-2") == (True, opening)


def test_a_new_thread_counts_again_at_its_own_first_round(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _model(requests))
    _round(seeded, "inv-old", "run-1", "第一条对话")
    _add_note(seeded, NOTE_A, "开第二条对话之前记的")
    _round(seeded, "inv-new", "run-2", "第二条对话")
    old, new = _main(requests)
    assert "笔记 0 条" in old[_openings(old)[0]]["content"]
    assert "笔记 1 条" in new[_openings(new)[0]]["content"]
    _says_counts(new[_openings(new)[0]]["content"], _counted(seeded))


# —— 盘点里每个工具名都真能查到那一类 ——


def _registered() -> dict[str, Any]:
    """注册在 agent 上的工具：名字 → 那个函数（同 `test_agent` 里那个 Registry）。"""
    class Registry:
        def __init__(self) -> None:
            self.functions: dict[str, Any] = {}

        def tool(self, function: Any, *, name: str, **_: Any) -> None:
            self.functions[name] = function

    registry = Registry()
    agent_module._register_tools(registry)
    return registry.functions


def test_every_tool_named_in_the_inventory_is_registered_and_really_reads_that_kind(seeded: Path) -> None:
    _add_note(seeded, NOTE_A, "开场盘点要列的笔记")
    work = load_work(seeded)
    text = agent_module.opening_inventory(work)
    tools = _registered()

    def call(name: str, **arguments: Any) -> dict[str, Any]:
        deps = agent_module.AgentDeps(work=work, now_time_id="t3", focus={}, package=str(seeded),
                                      thread_id="inv-tools", round_id="run")
        result = tools[name](SimpleNamespace(deps=deps), **arguments)
        if asyncio.iscoroutine(result):
            result = asyncio.run(result)
        return result

    concept, relation, material, node = work["concepts"][0], work["relations"][0], work["materials"][0], work["nodes"][0]
    # 每一类：它那一句里点名的工具，各拿一次去查，查回来的得是这一类。
    checks: dict[str, dict[str, Any]] = {
        "卷": {"list_chapters": lambda: len(call("list_chapters")["volumes"]) == len(work["volumes"])
               and all("outline" in one for one in call("list_chapters")["volumes"])},
        "章": {"list_chapters": lambda: all("has_outline" in one for one in call("list_chapters")["items"]),
               "read_chapter": lambda: "outline" in call("read_chapter", chapter_id=work["chapters"][0]["id"])},
        "概念卡": {"read_timeline": lambda: {one["kind"] for one in call("read_timeline", at="now")["cards"]} == {"concept", "relation"},
                  "read_card": lambda: call("read_card", id=concept["id"], at="now").get("found") is True
                  and call("read_card", id=relation["id"], at="now").get("found") is True,
                  # 分类和模板（作者 10-06）：两类各自的分类 + 未分类，卡数加起来正好是这一类的卡。
                  "list_card_categories": lambda: all(
                      sum(one["card_count"] for one in call("list_card_categories")[kind]["categories"])
                      + call("list_card_categories")[kind]["uncategorized"] == len(work[key])
                      for kind, key in (("concept", "concepts"), ("relation", "relations"))
                  )},
        "参考资料": {"read_material": lambda: call("read_material", title_or_id=material["id"])["body"] == material.get("body", "")
                    and call("read_material", title_or_id="没有这一份")["candidates_total"] == len(work["materials"])},
        "时间点": {"read_timeline": lambda: {one["kind"] for one in call("read_timeline")["timeline"]} == {"point", "folder"}},
        "故事线": {"list_story_lines": lambda: len(call("list_story_lines")["lines"]) == len(work["lines"]),
                  "read_plan_node": lambda: call("read_plan_node", title_or_id=node["id"]).get("found") is True},
        "笔记": {"read_note": lambda: call("read_note")["notes_total"] == len(work["notes"])
                and call("read_note", title_or_id=NOTE_A)["body"] == "开场盘点要列的笔记"},
    }
    parts = text.split("：", 1)[1].split("；")
    assert len(parts) == len(checks), parts
    for part, (kind, probes) in zip(parts, checks.items(), strict=True):
        assert kind in part, (kind, part)
        named = re.findall(r"[a-z]+(?:_[a-z]+)+", part)
        # 点名的就是这几个，不多不少：多写一个没查过的工具名，这一条就红。
        assert sorted(set(named)) == sorted(probes), (kind, named)
        for name, probe in probes.items():
            assert name in tools, f"{name} 没有注册"
            assert probe(), (kind, name)


# —— 旧对话、迁移、界面上看不到 ——


def test_an_old_thread_without_an_inventory_keeps_chatting_and_gets_none(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from pydantic_ai.messages import ModelResponse, TextPart

    # 这一格出现之前存下的一轮（`opening_text` 没给 = 空）。
    save_round(seeded, thread_id="inv-legacy", round_id="old-1", focus={}, user_message="以前那一轮",
               context_text="", messages=[ModelResponse(parts=[TextPart("以前的回答")])], tool_calls=[])
    assert thread_opening(seeded, "inv-legacy") == (True, None)
    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _model(requests))
    _round(seeded, "inv-legacy", "run-2", "接着聊")
    [sent] = _main(requests)
    assert _openings(sent) == []
    assert {"role": "user", "content": "以前那一轮"} in sent
    # 这一轮那一条：本轮开场和作者原话合成一条（`test_cache_cross_round.py`），原话一字不差在最后。
    assert sent[-1]["role"] == "user" and sent[-1]["content"].endswith(f"\n\n{settings_module.AUTHOR_WORDS_LEAD}\n接着聊")
    assert thread_opening(seeded, "inv-legacy") == (True, None)


def test_an_old_collab_database_migrates_on_open_without_losing_a_row(seeded: Path) -> None:
    """老书的 `collab.sqlite3`（`thread` 没有 `opening_text`）：打开时补上这一格，别的一个字不动。"""
    path = seeded / "collab.sqlite3"
    old = sqlite3.connect(path)
    old.executescript(
        """
        CREATE TABLE thread (id TEXT PRIMARY KEY, focus_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE round (id TEXT PRIMARY KEY, thread_id TEXT NOT NULL REFERENCES thread(id), created_at TEXT NOT NULL,
          user_message TEXT NOT NULL, messages_json TEXT NOT NULL, focus_json TEXT NOT NULL);
        CREATE TABLE context_snapshot (id INTEGER PRIMARY KEY AUTOINCREMENT, round_id TEXT NOT NULL REFERENCES round(id),
          context_text TEXT NOT NULL);
        CREATE TABLE tool_call (id INTEGER PRIMARY KEY AUTOINCREMENT, round_id TEXT NOT NULL REFERENCES round(id),
          tool_name TEXT NOT NULL, arguments_json TEXT NOT NULL, result_json TEXT NOT NULL);
        PRAGMA user_version = 1;
        """
    )
    answer = json.dumps([{"kind": "response", "parts": [{"part_kind": "text", "content": "旧回答"}], "timestamp": "2026-09-01T00:00:00Z"}])
    old.execute("INSERT INTO thread VALUES ('t-old', '{\"kind\": \"chapter\", \"id\": \"c3\"}', '2026-09-01', '2026-09-02')")
    old.execute("INSERT INTO round VALUES ('r-old', 't-old', '2026-09-01', '旧问题', ?, '{}')", (answer,))
    old.execute("INSERT INTO context_snapshot(round_id, context_text) VALUES ('r-old', '旧清单')")
    old.execute("INSERT INTO tool_call(round_id, tool_name, arguments_json, result_json) VALUES ('r-old', 'read_chapter', '{\"chapter_id\": \"c3\"}', '{}')")
    old.commit()
    before = {table: old.execute(f"SELECT * FROM {table} ORDER BY 1").fetchall() for table in ("thread", "round", "context_snapshot", "tool_call")}
    old.close()

    with _connect(seeded) as conn:
        columns = [row[1] for row in conn.execute("PRAGMA table_info(thread)")]
        version = conn.execute("PRAGMA user_version").fetchone()[0]
    # 单 35 起还补上 status / status_at（`thread`）、deleted_at（`round`）：老对话都是显示中。
    # 作者 11-18（单子 order-ai-thread-title）起还补上 title / title_at：老对话都没有标题。
    assert columns == ["id", "focus_json", "created_at", "updated_at", "opening_text", "status", "status_at", "title", "title_at"]
    assert version == 2

    after = sqlite3.connect(path)
    try:
        for table, rows in before.items():
            now = after.execute(f"SELECT * FROM {table} ORDER BY 1").fetchall()
            if table == "thread":
                # 原来那几格一个字不动，多出来的那几格：开场盘点空、显示中、从没换过状态、没有标题（标题、换标题那一刻都空）。
                assert [row[:4] for row in now] == rows and [row[4:] for row in now] == [(None, "shown", None, None, None)]
            elif table == "round":
                assert [row[:6] for row in now] == rows and [row[6:] for row in now] == [(None,)]
            else:
                assert now == rows, table
    finally:
        after.close()
    # 读得出来、照旧能续：界面那一份、给模型的历史都在，没有盘点。
    thread = load_thread(seeded, "t-old")
    assert thread is not None and thread["rounds"][0]["userMessage"] == "旧问题"
    assert thread["rounds"][0]["contextText"] == "旧清单"
    assert [summary["threadId"] for summary in list_thread_summaries(seeded)] == ["t-old"]
    history = load_history(seeded, "t-old")
    assert [part.content for part in history[0].parts] == ["旧问题"]
    assert thread_opening(seeded, "t-old") == (True, None)
    # 再开一次不出错、不重复加列。
    with _connect(seeded) as conn:
        assert [row[1] for row in conn.execute("PRAGMA table_info(thread)")].count("opening_text") == 1


def test_the_author_never_sees_the_inventory(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """不进 `round.user_message`、不进界面读的那一份、不进流回前端的事件。"""
    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _model(requests))
    streamed = _round(seeded, "inv-ui", "run-1", "第1轮")
    _, stored = thread_opening(seeded, "inv-ui")
    assert stored is not None and stored.startswith(LEAD)
    assert LEAD not in streamed and stored not in streamed
    thread = load_thread(seeded, "inv-ui")
    assert thread is not None
    assert [one["userMessage"] for one in thread["rounds"]] == ["第1轮"]
    assert LEAD not in json.dumps(thread, ensure_ascii=False)
    assert [summary["firstMessage"] for summary in list_thread_summaries(seeded)] == ["第1轮"]


# —— 读笔记的工具 ——


@pytest.fixture
def with_notes(seeded: Path) -> Path:
    notes.create_note_folder(str(seeded), {"id": FOLDER, "title": "旧稿"})
    notes.create_note_folder(str(seeded), {"id": INNER, "title": "第一卷", "parentId": FOLDER})
    _add_note(seeded, NOTE_A, "\n  青绫纸的来历  \n纸背有墨点，像是谁留的记号。", INNER)
    _add_note(seeded, NOTE_B, "火班名单\n张三、李四")
    _add_note(seeded, NOTE_C, "")
    return seeded


def test_read_note_by_title_reads_the_body_and_where_it_sits(with_notes: Path) -> None:
    result = read_note(load_work(with_notes), "青绫纸的来历", "t3")
    assert result["found"] is True and result["id"] == NOTE_A
    assert result["body"] == "\n  青绫纸的来历  \n纸背有墨点，像是谁留的记号。"
    assert result["title"] == "青绫纸的来历"
    assert result["folder"] == "旧稿 / 第一卷"


def test_read_note_by_id(with_notes: Path) -> None:
    result = read_note(load_work(with_notes), NOTE_B, "t3")
    assert result["found"] is True and result["title"] == "火班名单" and result["folder"] is None


def test_read_note_without_an_argument_lists_every_note_and_folder(with_notes: Path) -> None:
    result = read_note(load_work(with_notes), None, "t3")
    assert result["found"] is True
    assert result["notes_total"] == 3
    assert {(one["title"], one["folder"]) for one in result["notes"]} == {
        ("青绫纸的来历", "旧稿 / 第一卷"), ("火班名单", None), ("新笔记", None),
    }
    assert [one["path"] for one in result["folders"]] == ["旧稿", "旧稿 / 第一卷"]


def test_read_note_not_found_answers_in_words_with_candidates_and_does_not_raise(with_notes: Path) -> None:
    result = read_note(load_work(with_notes), "没有这一条", "t3")
    assert result["found"] is False
    assert result["message"].startswith("查不到：笔记「没有这一条」")
    assert {one["id"] for one in result["candidates"]} == {NOTE_A, NOTE_B, NOTE_C}
    narrowed = read_note(load_work(with_notes), "火班", "t3")
    assert narrowed["found"] is False and [one["id"] for one in narrowed["candidates"]] == [NOTE_B]


def test_read_note_in_a_book_with_no_notes_says_so(seeded: Path) -> None:
    result = read_note(load_work(seeded), "随便哪条", "t3")
    assert result["found"] is False and "这本书还没有笔记" in result["message"]
    assert result["candidates"] == []


def test_read_note_with_two_notes_of_the_same_title_asks_for_the_id(with_notes: Path) -> None:
    _add_note(with_notes, "01ARZ3NDEKTSV4RRFFQ69G5FN4", "火班名单\n另一份")
    result = read_note(load_work(with_notes), "火班名单", "t3")
    assert result["found"] is False and result.get("ambiguous") is True
    assert {one["id"] for one in result["candidates"]} == {NOTE_B, "01ARZ3NDEKTSV4RRFFQ69G5FN4"}


def test_note_title_follows_the_same_rule_as_the_editor() -> None:
    """同前端 `model.ts` 的 `noteTitle`：第一行不空的那一行、去两头空白；一个字都没有是「新笔记」。"""
    assert note_title("标题\n正文") == "标题"
    assert note_title("\n\n   两头有空  \n正文") == "两头有空"
    assert note_title("") == "新笔记"
    assert note_title("   \n \n") == "新笔记"


def test_the_read_note_tool_records_its_call_and_the_system_prompt_says_when_to_use_it(with_notes: Path) -> None:
    deps = agent_module.AgentDeps(work=load_work(with_notes), now_time_id="t3", focus={}, package=str(with_notes),
                                  thread_id="inv-note", round_id="run")
    result = agent_module.read_note_tool(cast(Any, SimpleNamespace(deps=deps)), "火班名单")
    assert result["found"] is True
    assert deps.tool_calls == [{"name": "read_note", "arguments": {"title_or_id": "火班名单"}, "result": result}]
    assert "read_note" in agent_module.SYSTEM_OVERVIEW and "笔记" in agent_module.SYSTEM_OVERVIEW
