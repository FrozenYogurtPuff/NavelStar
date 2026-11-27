"""外面的 AI 工具经 MCP 调我们的工具（作者 11-25 / 11-26；设计 docs/ai-decide/design-mcp.md，第一步 1a-1，单子 order-mcp-1a1）。

拿官方 SDK 的客户端打（`mcp.Client`：内存里直连 `app.state.mcp.server`；钥匙、来源那几条走真的 HTTP 那一层，`TestClient`）。头一条原则（作者 11-25
「流程仍然受控……不要让它们看不懂随便乱搞」）这一单管得到的每一条一个测试：

- P1 守门在后台：只读锁定、作者锁定、先读后改（`seen`）、原文已变（D-1）、800 字、名单外 `needs_web`、换了书、没开轮——调 → 被拒、那句话对、书和清单
  一字不动；同一轮里记提议按到达先后（每轮一把锁）；采纳先弹框（确认 / 不确认）、`author_words` 核原话。
- P3 讲清楚：MCP 说明不超过 4096 字、前 512 字有那四条；工具说明里没有「系统提示」；总说明照搬网页那一份。
- P4 看得见：每一次调用当场记进协作库，逐条读回；回合卡要的模型消息拼得出来。
"""
from __future__ import annotations

import asyncio
import json
import re
import sqlite3
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from mcp import Client
from mcp_types import ElicitResult, Implementation

from backend import adopt, locks, mcp_record, mcp_server, mcp_text
from backend.agent import SYSTEM_OVERVIEW
from backend.app import create_app
from backend.change_set import append_item
from backend.collab import set_global_lock
from backend.locks import toggle_lock
from backend.storage import load_work

CHAPTER = "c3"
AUTHOR_SAYS = "把第3章的章纲改一改；可以，就采纳这一条"


@pytest.fixture
def app(seeded: Path) -> Any:
    return create_app(seeded)


def _parse(result: Any) -> dict[str, Any]:
    return json.loads(result.content[0].text)


def _run(app: Any, body: Callable[[Client], Awaitable[Any]], *, answer: str | None = "accept", mode: str = "auto",
         client_name: str = "claude-code") -> Any:
    """开一个 SDK 客户端连 `app` 的 MCP 服务端（内存里），跑 `body`。`answer`：弹框时作者点什么（accept / decline / cancel；`None` = 客户端不会弹框）。"""
    asked: list[str] = []

    async def elicit(_context: Any, params: Any) -> ElicitResult:
        asked.append(str(params.message))
        if answer == "accept":
            return ElicitResult(action="accept", content={mcp_text.CONFIRM_FIELD: True})
        return ElicitResult(action=str(answer))  # type: ignore[arg-type]

    async def main() -> Any:
        callback: Any = elicit if answer is not None else None
        async with Client(app.state.mcp.server, mode=mode, client_info=Implementation(name=client_name, version="9.9"),
                          elicitation_callback=callback) as client:
            return await body(client)

    value = asyncio.run(main())
    return value, asked


async def _call(client: Client, name: str, **args: Any) -> dict[str, Any]:
    return _parse(await client.call_tool(name, args))


async def _start(client: Client, text: str = AUTHOR_SAYS, **extra: Any) -> dict[str, Any]:
    started = await _call(client, "start_turn", author_message=text, **extra)
    assert "turn" in started, started
    return started


def _db(seeded: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(seeded / "collab.sqlite3")
    conn.row_factory = sqlite3.Row
    return conn


def _rows(seeded: Path, sql: str, *params: Any) -> list[sqlite3.Row]:
    conn = _db(seeded)
    try:
        return list(conn.execute(sql, params).fetchall())
    finally:
        conn.close()


def _items(seeded: Path) -> list[sqlite3.Row]:
    return _rows(seeded, "SELECT id, kind, status FROM change_item ORDER BY rowid")


def _outline(seeded: Path, chapter: str = CHAPTER) -> str:
    return str(next(one for one in load_work(seeded)["chapters"] if one["id"] == chapter).get("outline") or "")


# —— 工具目录、说明（P3） ——


def test_the_tools_are_the_registered_ones_minus_the_closed_plus_the_turn_and_writing_pairs_each_needing_a_turn(app: Any) -> None:
    from pydantic_ai.toolsets.function import FunctionToolset

    from backend import agent as agent_module

    agent_module._get_agent()
    toolset: Any = FunctionToolset()
    agent_module._register_tools(toolset)
    # 1a-2 起 draft_handoff 开了（作者 11-26：外面那一路长正文也走交接单），加批准开写、交回正文那一对；正文模型的 write_prose 不在网页那一路的工具里。
    expected = (set(toolset.tools) - mcp_server.CLOSED_TOOLS) | {"start_turn", "end_turn", "start_writing", "submit_prose"}
    tools, _ = _run(app, lambda client: client.list_tools())
    listed = {tool.name: tool for tool in tools.tools}
    assert set(listed) == expected
    assert mcp_server.CLOSED_TOOLS == {"offer_directions"}
    assert "offer_directions" not in listed and "write_prose" not in listed and "draft_handoff" in listed
    for name in ("start_writing", "submit_prose"):
        assert listed[name].annotations.read_only_hint is False and listed[name].annotations.destructive_hint is False, name
    for name, tool in listed.items():
        schema = tool.input_schema
        if name != "start_turn":
            assert mcp_text.TURN_FIELD in schema["required"], name
        text = json.dumps(schema, ensure_ascii=False) + (tool.description or "")
        # P3：外面的模型看不到我们的系统提示，19 处「见系统提示」都接回了原文。
        assert "系统提示" not in text, name
        assert len(json.dumps(schema, ensure_ascii=False).encode()) < 5000, name  # Codex 超 5000 字节会压缩
        assert re.fullmatch(r"[a-z_]{1,40}", name), name  # 三家的名字规则；拼上 mcp_navelstar_ 也在 63 字以内
        assert all(re.fullmatch(r"[A-Za-z0-9_.-]{1,64}", key) for key in schema.get("properties", {})), name  # Claude Code 的参数名规则
    assert mcp_text.AUTHOR_WORDS_FIELD in listed["decide_proposals"].input_schema["required"]
    assert listed["decide_proposals"].annotations.destructive_hint is True
    assert listed["read_chapter"].annotations.read_only_hint is True
    assert listed["propose_outline"].annotations.read_only_hint is False and listed["propose_outline"].annotations.destructive_hint is False
    assert all(tool.annotations.open_world_hint is False for tool in listed.values())


def test_the_instructions_fit_claude_code_and_put_the_four_rules_in_the_first_512_characters() -> None:
    text = mcp_text.INSTRUCTIONS
    assert len(text) <= 4096  # Claude Code 只留前 4096 字
    head = text[:512]  # Codex：前 512 字要自成一体
    for rule in ("先调 start_turn", "只能提议", "作者采纳才改书", "不换别的路再试", "作品文件夹", "data 文件夹", "网页用的接口"):
        assert rule in head, rule
    # 作品怎么组织、常见几种做法：照搬网页那一路的总说明，只换两行。
    for old, new in mcp_text.OVERVIEW_SWAPS:
        assert SYSTEM_OVERVIEW.count(old) == 1 and new in text
    assert mcp_text.OVERVIEW == SYSTEM_OVERVIEW.replace(mcp_text.OVERVIEW_SWAPS[0][0], mcp_text.OVERVIEW_SWAPS[0][1]).replace(
        mcp_text.OVERVIEW_SWAPS[1][0], mcp_text.OVERVIEW_SWAPS[1][1])


def test_the_start_prompt_carries_the_instructions(app: Any) -> None:
    async def body(client: Client) -> Any:
        listed = await client.list_prompts()
        got = await client.get_prompt(mcp_text.START_PROMPT_NAME)
        return listed, got

    (listed, got), _ = _run(app, body)
    assert [one.name for one in listed.prompts] == [mcp_text.START_PROMPT_NAME]
    assert got.messages[0].content.text == mcp_text.INSTRUCTIONS


# —— 轮次（第三节） ——


def test_start_turn_opens_a_round_with_the_opening_and_records_where_it_came_from(app: Any, seeded: Path) -> None:
    async def body(client: Client) -> Any:
        return await _start(client, chapter_id=CHAPTER)

    started, _ = _run(app, body)
    assert started["mode"] == "review"
    assert started["conversation"].startswith(f"chapter:{CHAPTER}~")
    opening = started["opening"]
    for piece in ("允许修改·复核", "此刻：", "可以提议"):
        assert piece in opening, piece
    [thread] = _rows(seeded, "SELECT id, focus_json, opening_text FROM thread")
    assert thread["id"] == started["conversation"] and json.loads(thread["focus_json"]) == {"kind": "chapter", "id": CHAPTER}
    assert thread["opening_text"]  # 新对话头一轮带开场盘点
    [source] = _rows(seeded, "SELECT client_name, client_version FROM thread_source")
    assert (source["client_name"], source["client_version"]) == ("Claude Code", "9.9")
    [round_] = _rows(seeded, "SELECT id, user_message FROM round")
    assert (round_["id"], round_["user_message"]) == (started["turn"], AUTHOR_SAYS)
    assert [row["mode"] for row in _rows(seeded, "SELECT mode FROM round_mode")] == ["review"]
    assert [row["tool_name"] for row in _rows(seeded, "SELECT tool_name FROM tool_call")] == ["start_turn"]


def test_a_tool_without_a_turn_is_refused_and_lands_in_the_refused_ledger(app: Any, seeded: Path) -> None:
    async def body(client: Client) -> Any:
        return [await _call(client, "read_chapter", chapter_id=CHAPTER), await _call(client, "read_chapter", chapter_id=CHAPTER, turn="nope")]

    (missing, unknown), _ = _run(app, body)
    assert missing == {"error": "no_turn", "message": mcp_text.NO_TURN}
    assert unknown == {"error": "no_turn", "message": mcp_text.TURN_GONE}
    refused = _rows(seeded, "SELECT tool_name, why, client_name FROM mcp_refused ORDER BY id")
    assert [(row["tool_name"], row["why"], row["client_name"]) for row in refused] == [
        ("read_chapter", mcp_text.NO_TURN, "Claude Code"), ("read_chapter", mcp_text.TURN_GONE, "Claude Code")]
    assert _rows(seeded, "SELECT id FROM round") == []


def test_end_turn_keeps_the_reply_and_the_turn_is_gone_after(app: Any, seeded: Path) -> None:
    async def body(client: Client) -> Any:
        started = await _start(client)
        await _call(client, "list_chapters", turn=started["turn"])
        ended = await _call(client, "end_turn", turn=started["turn"], reply="读了目录，还没提。")
        after = await _call(client, "list_chapters", turn=started["turn"])
        return ended, after

    (ended, after), _ = _run(app, body)
    assert "收尾" in ended["message"]
    assert after == {"error": "no_turn", "message": mcp_text.TURN_GONE}
    from pydantic_ai.messages import ModelMessagesTypeAdapter, ModelResponse, TextPart

    [round_] = _rows(seeded, "SELECT messages_json FROM round")
    messages = ModelMessagesTypeAdapter.validate_json(round_["messages_json"])
    assert [part.part_kind for message in messages for part in message.parts] == [
        "tool-call", "tool-return", "tool-call", "tool-return", "text"]
    last, first = messages[-1], messages[0]
    assert isinstance(last, ModelResponse) and isinstance(last.parts[0], TextPart) and last.parts[0].content == "读了目录，还没提。"
    assert isinstance(first, ModelResponse) and first.model_name == "mcp:Claude Code"


def test_a_new_start_turn_on_the_same_conversation_closes_the_previous_turn(app: Any, seeded: Path) -> None:
    async def body(client: Client) -> Any:
        first = await _start(client, "看看目录")
        second = await _start(client, "接着看第3章", conversation=first["conversation"])
        stale = await _call(client, "list_chapters", turn=first["turn"])
        fresh = await _call(client, "list_chapters", turn=second["turn"])
        return first, second, stale, fresh

    (first, second, stale, fresh), _ = _run(app, body)
    assert second["conversation"] == first["conversation"] and second["turn"] != first["turn"]
    assert stale["error"] == "no_turn" and "error" not in fresh
    rounds = _rows(seeded, "SELECT user_message, messages_json FROM round ORDER BY rowid")
    assert [row["user_message"] for row in rounds] == ["看看目录", "接着看第3章"]
    assert mcp_record.NO_REPLY not in rounds[1]["messages_json"]  # 还在跑的那一轮没收尾
    assert mcp_record.NO_REPLY in rounds[0]["messages_json"]  # 被新的一轮顶掉、没留话
    # 只在建对话那一次记开场盘点、记一行来源。
    assert len(_rows(seeded, "SELECT thread_id FROM thread_source")) == 1


def test_only_a_conversation_the_mcp_side_opened_can_be_continued(app: Any, seeded: Path) -> None:
    from backend.collab import save_round

    save_round(seeded, thread_id="work~WEB", round_id="r-web", focus={"kind": "work"}, user_message="网页里说的", context_text="",
               messages=[], tool_calls=[])

    async def body(client: Client) -> Any:
        return await _call(client, "start_turn", author_message="接着网页那一条", conversation="work~WEB")

    refused, _ = _run(app, body)
    assert refused["error"] == "invalid_conversation"
    assert [row["id"] for row in _rows(seeded, "SELECT id FROM round")] == ["r-web"]


def test_a_conversation_the_author_deleted_cannot_be_continued(app: Any, seeded: Path) -> None:
    from backend.collab import delete_thread

    async def first(client: Client) -> Any:
        return await _start(client, "看看目录")

    started, _ = _run(app, first)
    delete_thread(seeded, started["conversation"])

    async def again(client: Client) -> Any:
        return await _call(client, "start_turn", author_message="接着刚才那一条", conversation=started["conversation"])

    refused, _ = _run(app, again)
    assert refused["error"] == "thread_deleted"
    assert len(_rows(seeded, "SELECT id FROM round")) == 1


def test_a_switched_book_stops_the_turn(app: Any, seeded: Path) -> None:
    async def body(client: Client) -> Any:
        started = await _start(client)
        app.state.package_generation += 1  # 作者在网页上换了书（切书、导入都会把代次加一）
        return await _call(client, "list_chapters", turn=started["turn"]), started

    (refused, started), _ = _run(app, body)
    assert refused == {"error": "book_switched", "message": mcp_text.BOOK_SWITCHED}
    assert app.state.mcp.turns.get(started["turn"]) is None


# —— 守门（P1） ——


def test_read_only_mode_is_read_on_every_call_and_only_reads_pass(app: Any, seeded: Path) -> None:
    async def body(client: Client) -> Any:
        started = await _start(client)
        turn = started["turn"]
        set_global_lock(seeded, True)  # 作者在网页上切到「只读锁定」：外面这一轮的下一次调用就生效
        refused = await _call(client, "propose_outline", turn=turn, scope="chapter", id=CHAPTER, outline="新章纲", rationale="r")
        read = await _call(client, "list_chapters", turn=turn)
        set_global_lock(seeded, False)
        allowed = await _call(client, "propose_outline", turn=turn, scope="chapter", id=CHAPTER, outline="新章纲", rationale="r")
        return refused, read, allowed

    (refused, read, allowed), _ = _run(app, body)
    assert refused == {"error": "readonly", "message": mcp_text.READONLY_REFUSED}
    assert "error" not in read
    assert "error" not in allowed, allowed
    assert [row["kind"] for row in _items(seeded)] == ["chapter.outline"]


def test_a_locked_chapter_is_refused_the_same_way_as_on_the_web(app: Any, seeded: Path) -> None:
    toggle_lock(seeded, "chapter", CHAPTER)

    async def body(client: Client) -> Any:
        started = await _start(client)
        return await _call(client, "propose_outline", turn=started["turn"], scope="chapter", id=CHAPTER, outline="新章纲", rationale="r")

    refused, _ = _run(app, body)
    assert refused.get("error"), refused
    assert "锁定" in refused["message"]
    assert _items(seeded) == []


def test_text_changes_need_this_turns_read_and_a_new_turn_forgets_it(app: Any, seeded: Path) -> None:
    async def body(client: Client) -> Any:
        first = await _start(client, "第3章第2段改短一点")
        args = {"chapter_id": CHAPTER, "action": "replace_range", "from_paragraph": 2, "to_paragraph": 2, "new_text": "信是青绫纸封的。",
                "rationale": "r"}
        read = await _call(client, "read_chapter", turn=first["turn"], chapter_id=CHAPTER)
        second_paragraph = next(line for line in read["paragraphs"] if line.startswith("[2]"))
        head = second_paragraph.removeprefix("[2]").strip()[:12]
        unseen_then = await _call(client, "propose_text_change", turn=first["turn"], **{**args, "head": head})
        second = await _start(client, "再改一处", conversation=first["conversation"])
        unseen_now = await _call(client, "propose_text_change", turn=second["turn"], **{**args, "head": head, "new_text": "又一版。"})
        return unseen_then, unseen_now

    (accepted, refused), _ = _run(app, body)
    assert "error" not in accepted, accepted
    # 上一轮读的不算（D-1：`seen` 不跨轮）。
    assert refused.get("error"), refused
    assert len([row for row in _items(seeded) if row["kind"] == "text.replace"]) == 1


def test_new_prose_over_800_characters_is_sent_to_the_handoff_way(app: Any, seeded: Path) -> None:
    async def body(client: Client) -> Any:
        started = await _start(client)
        await _call(client, "read_chapter", turn=started["turn"], chapter_id=CHAPTER)
        return await _call(client, "propose_text_change", turn=started["turn"], chapter_id=CHAPTER, action="insert_after", after_paragraph=0,
                           head="", new_text="夜" * 801, rationale="r")

    refused, _ = _run(app, body)
    assert refused["error"] == "too_long" and "draft_handoff" in refused["message"]
    assert _items(seeded) == []


def _propose_outline_then(decide: Callable[[Client, dict[str, Any], str], Awaitable[Any]]) -> Callable[[Client], Awaitable[Any]]:
    async def body(client: Client) -> Any:
        started = await _start(client)
        proposed = await _call(client, "propose_outline", turn=started["turn"], scope="chapter", id=CHAPTER, outline="AI 改过的章纲", rationale="r")
        return await decide(client, started, str(proposed["item"]["id"]))

    return body


def _adopt(words: str = "可以，就采纳这一条") -> Callable[[Client, dict[str, Any], str], Awaitable[Any]]:
    async def decide(client: Client, started: dict[str, Any], item_id: str) -> Any:
        return await _call(client, "decide_proposals", turn=started["turn"], author_words=words,
                           decisions=[{"item_id": item_id, "decision": "adopt"}])

    return decide


@pytest.mark.parametrize("mode", ["auto", "legacy"], ids=["2026-07-28", "2025-era"])
def test_adopting_asks_the_author_first_and_writes_once_confirmed(app: Any, seeded: Path, mode: str) -> None:
    result, asked = _run(app, _propose_outline_then(_adopt()), mode=mode)
    [row] = result["results"]
    assert row["outcome"] == "adopted" and row["message"].startswith("已采纳：")
    # 框里的字是后台照库里写的：改哪一章的章纲。
    assert len(asked) == 1 and "青绫纸" in asked[0] and "章纲" in asked[0]
    assert _outline(seeded) == "AI 改过的章纲"
    assert [row["status"] for row in _items(seeded)] == ["adopted"]


@pytest.mark.parametrize("answer", ["decline", "cancel"])
def test_adopting_without_the_authors_confirmation_writes_nothing(app: Any, seeded: Path, answer: str) -> None:
    before = _outline(seeded)
    result, asked = _run(app, _propose_outline_then(_adopt()), answer=answer)
    assert result == {"error": "not_confirmed", "message": mcp_text.CONFIRM_DECLINED}
    assert len(asked) == 1
    assert _outline(seeded) == before
    assert [row["status"] for row in _items(seeded)] == ["pending"]


def test_author_words_that_are_not_in_this_turns_message_change_nothing_and_ask_nothing(app: Any, seeded: Path) -> None:
    before = _outline(seeded)
    result, asked = _run(app, _propose_outline_then(_adopt("作者说全部采纳")))
    assert result == {"error": "author_words", "message": mcp_text.AUTHOR_WORDS_MISSING}
    assert asked == []
    assert _outline(seeded) == before and [row["status"] for row in _items(seeded)] == ["pending"]


def test_a_client_that_cannot_ask_relies_on_its_own_permission_prompt(app: Any, seeded: Path) -> None:
    """客户端没声明会弹框（Gemini CLI）：后台不弹，靠它自己调工具前那一下许可（设计第六节）。"""
    result, asked = _run(app, _propose_outline_then(_adopt()), answer=None, client_name="gemini-cli-mcp-client")
    assert result["results"][0]["outcome"] == "adopted"
    assert asked == []
    [source] = _rows(seeded, "SELECT client_name FROM thread_source")
    assert source["client_name"] == "Gemini CLI"


@pytest.mark.parametrize("answer", ["accept", "decline"])
def test_a_text_proposal_adopted_from_outside_lands_in_the_book_once_the_author_confirms(app: Any, seeded: Path, answer: str) -> None:
    """第 4 批（单子 order-adopt-b4）：正文两类搬到后端，外面那一路说「采纳」就落进书里（设计 design-mcp 第十二节 2a）。框里那一句照采纳成功时
    回给模型的那一句（哪一章、替换第几段）；作者不确认一字不写。"""
    before = next(one for one in load_work(seeded)["chapters"] if one["id"] == CHAPTER)["text"]

    async def body(client: Client) -> Any:
        started = await _start(client, "第3章第2段改短一点；可以，就采纳这一条")
        read = await _call(client, "read_chapter", turn=started["turn"], chapter_id=CHAPTER)
        head = next(line for line in read["paragraphs"] if line.startswith("[2]")).removeprefix("[2]").strip()[:12]
        proposed = await _call(client, "propose_text_change", turn=started["turn"], chapter_id=CHAPTER, action="replace_range", from_paragraph=2,
                               to_paragraph=2, head=head, new_text="信是青绫纸封的。", rationale="改短")
        assert "error" not in proposed, proposed
        return await _call(client, "decide_proposals", turn=started["turn"], author_words="可以，就采纳这一条",
                           decisions=[{"item_id": proposed["item"]["id"], "decision": "adopt"}])

    result, asked = _run(app, body, answer=answer)
    assert len(asked) == 1 and "改「青绫纸」的正文：替换第 2 段" in asked[0], asked
    after = next(one for one in load_work(seeded)["chapters"] if one["id"] == CHAPTER)["text"]
    if answer == "accept":
        [row] = result["results"]
        assert row["outcome"] == "adopted" and row["message"] == "已采纳：改了「青绫纸」的正文：替换第 2 段（能撤回）", row
        assert "信是青绫纸封的。" in after and after != before
        assert [one["status"] for one in _items(seeded)] == ["adopted"]
    else:
        assert result == {"error": "not_confirmed", "message": mcp_text.CONFIRM_DECLINED}
        assert after == before
        assert [one["status"] for one in _items(seeded)] == ["pending"]


@pytest.mark.parametrize("answer", ["accept", "decline"])
def test_a_chapter_move_adopted_from_outside_lands_in_the_book_once_the_author_confirms(app: Any, seeded: Path, answer: str) -> None:
    """第 5 批（单子 order-adopt-b5）：挪章搬到后端，外面那一路说「采纳」弹框确认后落进书里（设计 design-mcp 第十二节 2b）；作者不确认一字不写。"""
    def v1_order() -> list[str]:
        return [one["id"] for one in sorted((c for c in load_work(seeded)["chapters"] if c["volumeId"] == "v1"), key=lambda c: (c["position"], c["id"]))]

    before = v1_order()

    async def body(client: Client) -> Any:
        started = await _start(client, "把对质挪到入司后面；可以，就采纳这一条")
        proposed = await _call(client, "propose_chapter", turn=started["turn"], action="move", id="c6", volume_id="v1", after_id="c1", rationale="挪前")
        assert "error" not in proposed, proposed
        return await _call(client, "decide_proposals", turn=started["turn"], author_words="可以，就采纳这一条",
                           decisions=[{"item_id": proposed["item"]["id"], "decision": "adopt"}])

    result, asked = _run(app, body, answer=answer)
    assert len(asked) == 1 and "把章节「对质」挪到了「卷一 · 青绫」，排在「入司」后面" in asked[0], asked
    after = v1_order()
    if answer == "accept":
        [row] = result["results"]
        assert row["outcome"] == "adopted" and row["message"] == "已采纳：把章节「对质」挪到了「卷一 · 青绫」，排在「入司」后面（能撤回）", row
        assert after == ["c1", "c6", "c2", "c3", "c4", "c5"]
        assert [one["status"] for one in _items(seeded)] == ["adopted"]
    else:
        assert result == {"error": "not_confirmed", "message": mcp_text.CONFIRM_DECLINED}
        assert after == before
        assert [one["status"] for one in _items(seeded)] == ["pending"]


@pytest.mark.parametrize("answer", ["accept", "decline"])
def test_mcp_adopts_chapter_merge_after_confirmation(app: Any, seeded: Path, answer: str) -> None:
    """第 6 批收官（order-adopt-b6）：合章不再回 `needs_web`，MCP 弹框确认后直接采纳并更新章节；拒绝则书和清单不动。"""
    before = [one["id"] for one in load_work(seeded)["chapters"]]

    async def body(client: Client) -> Any:
        started = await _start(client, "把入司和名册合成一章，可以，就采纳这一条")
        merged = await _call(client, "propose_chapter_structure", turn=started["turn"], action="merge", ids=["c1", "c2"], keep_id="c1", rationale="r")
        return await _call(client, "decide_proposals", turn=started["turn"], author_words="可以，就采纳这一条",
                           decisions=[{"item_id": merged["item"]["id"], "decision": "adopt"}])

    result, asked = _run(app, body, answer=answer)
    assert len(asked) == 1 and "把章节「入司、名册」合并为「入司」" in asked[0], asked
    after = [one["id"] for one in load_work(seeded)["chapters"]]
    if answer == "accept":
        [row] = result["results"]
        assert row["outcome"] == "adopted" and row["message"] == "已采纳：把章节「入司、名册」合并为「入司」（能撤回）", row
        assert "c2" not in after and len(after) == len(before) - 1
        assert [row["status"] for row in _items(seeded)] == ["adopted"]
    else:
        assert result == {"error": "not_confirmed", "message": mcp_text.CONFIRM_DECLINED}
        assert after == before
        assert [row["status"] for row in _items(seeded)] == ["pending"]


def test_mcp_adopts_chapter_split_after_confirmation(app: Any, seeded: Path) -> None:
    """第 6 批收官（order-adopt-b6）：拆章经 MCP 弹框确认后直接落盘并记采纳记录。"""
    async def body(client: Client) -> Any:
        started = await _start(client, "把青绫纸拆成两章，可以，就采纳这一条")
        split = await _call(client, "propose_chapter_structure", turn=started["turn"], action="split", ids=["c3"],
                            split_at_text="「大人。」值夜的伍长", new_title="南市夜火", rationale="r")
        assert "error" not in split, split
        return await _call(client, "decide_proposals", turn=started["turn"], author_words="可以，就采纳这一条",
                           decisions=[{"item_id": split["item"]["id"], "decision": "adopt"}])

    result, asked = _run(app, body, answer="accept")
    assert len(asked) == 1 and "把章节「青绫纸」拆出新章「南市夜火」" in asked[0], asked
    [row] = result["results"]
    assert row["outcome"] == "adopted" and row["message"] == "已采纳：把章节「青绫纸」拆出新章「南市夜火」（能撤回）", row
    titles = [one["title"] for one in load_work(seeded)["chapters"]]
    assert "南市夜火" in titles
    assert [item["status"] for item in _items(seeded)] == ["adopted"]


def test_an_unknown_kind_in_an_old_db_is_not_asked_and_returns_plain_not_adopted(app: Any, seeded: Path) -> None:
    """全部 69 类已归后端（order-adopt-b6）：不再有 `needs_web` 分流；老库残存未知类不弹框，直接回普通 `not_adopted`（无 `code: needs_web`）。"""
    assert sorted(adopt.ADOPT_KINDS) == sorted(locks.PROPOSAL_TOUCHES)

    async def body(client: Client) -> Any:
        started = await _start(client, "采纳这一条旧记录")
        legacy = append_item(seeded, thread_id=started["conversation"], round_id=started["turn"],
                             kind="legacy.unknown", target={}, payload={}, rationale="r", base={})
        return await _call(client, "decide_proposals", turn=started["turn"], author_words="采纳这一条旧记录",
                           decisions=[{"item_id": legacy["id"], "decision": "adopt"}])

    result, asked = _run(app, body)
    [row] = result["results"]
    assert row["outcome"] == "not_adopted" and "code" not in row and adopt.NOT_ON_BACKEND in row["message"]
    assert asked == []


def test_a_cell_the_author_changed_after_the_proposal_is_left_for_the_author(app: Any, seeded: Path) -> None:
    web = TestClient(app)

    async def decide(client: Client, started: dict[str, Any], item_id: str) -> Any:
        assert web.put(f"/chapters/{CHAPTER}/outline", json={"text": "作者后来写的章纲"}).status_code == 200
        return await _adopt()(client, started, item_id)

    result, _ = _run(app, _propose_outline_then(decide))
    [row] = result["results"]
    assert row["outcome"] == "not_adopted"
    assert _outline(seeded) == "作者后来写的章纲"


def test_writes_in_one_turn_run_one_at_a_time_in_arrival_order(app: Any, seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """记提议的、`decide_proposals` 每轮一把锁（网页那一路是 pydantic-ai 的 `sequential=True`）：并排发来的两个记提议不交叠，读的不排队。"""
    spans: list[tuple[str, str]] = []
    original = mcp_server.McpHost._run

    async def slow(self: Any, entry: Any, turn: Any, args: dict[str, Any], call_id: str) -> dict[str, Any]:
        spans.append(("in", entry.name))
        await asyncio.sleep(0.05)
        try:
            return await original(self, entry, turn, args, call_id)
        finally:
            spans.append(("out", entry.name))

    monkeypatch.setattr(mcp_server.McpHost, "_run", slow)

    async def body(client: Client) -> Any:
        started = await _start(client)
        turn = started["turn"]
        return await asyncio.gather(
            _call(client, "propose_outline", turn=turn, scope="chapter", id="c1", outline="一", rationale="r"),
            _call(client, "propose_outline", turn=turn, scope="chapter", id="c2", outline="二", rationale="r"),
        )

    results, _ = _run(app, body)
    assert all("error" not in one for one in results)
    writes = [span for span in spans if span[1] == "propose_outline"]
    assert writes[0][0] == "in" and writes[1][0] == "out" and writes[2][0] == "in" and writes[3][0] == "out", spans


# —— 记账（P4） ——


def test_every_call_lands_in_the_collaboration_record_as_it_happens(app: Any, seeded: Path) -> None:
    async def body(client: Client) -> Any:
        started = await _start(client)
        turn = started["turn"]
        await _call(client, "read_chapter", turn=turn, chapter_id=CHAPTER)
        await _call(client, "propose_outline", turn=turn, scope="chapter", id="no-such-chapter", outline="x", rationale="r")
        proposed = await _call(client, "propose_outline", turn=turn, scope="chapter", id=CHAPTER, outline="AI 改过的章纲", rationale="r")
        await _call(client, "decide_proposals", turn=turn, author_words="可以，就采纳这一条", decisions=[{"item_id": proposed["item"]["id"], "decision": "adopt"}])
        mid = _rows(seeded, "SELECT tool_name FROM tool_call ORDER BY id")  # 收尾之前就已经在库里
        await _call(client, "end_turn", turn=turn, reply="改了章纲，作者确认过。")
        return started, mid

    (started, mid), _ = _run(app, body)
    names = ["start_turn", "read_chapter", "propose_outline", "propose_outline", "decide_proposals"]
    assert [row["tool_name"] for row in mid] == names
    calls = _rows(seeded, "SELECT round_id, tool_name, arguments_json, result_json FROM tool_call ORDER BY id")
    assert {row["round_id"] for row in calls} == {started["turn"]}
    results = [json.loads(row["result_json"]) for row in calls]
    assert "error" in results[2]  # 被拒的那一次也在，带那一句
    assert results[4]["results"][0]["outcome"] == "adopted"
    assert json.loads(calls[2]["arguments_json"])["id"] == "no-such-chapter"


def test_the_next_turn_can_read_what_the_earlier_turn_did(app: Any) -> None:
    async def body(client: Client) -> Any:
        first = await _start(client, "看看目录")
        await _call(client, "list_chapters", turn=first["turn"])
        await _call(client, "end_turn", turn=first["turn"], reply="看过目录了。")
        second = await _start(client, "刚才看了什么", conversation=first["conversation"])
        return await _call(client, "read_earlier_rounds", turn=second["turn"], from_round=1, to_round=1)

    earlier, _ = _run(app, body)
    text = json.dumps(earlier, ensure_ascii=False)
    assert "看看目录" in text and "list_chapters" in text, text


# —— 钥匙、来源（真的 HTTP 那一层） ——


INITIALIZE = {"jsonrpc": "2.0", "id": 1, "method": "initialize",
              "params": {"protocolVersion": "2025-06-18", "capabilities": {}, "clientInfo": {"name": "t", "version": "1"}}}
MCP_HEADERS = {"Accept": "application/json, text/event-stream", "Content-Type": "application/json"}


def test_the_key_gates_the_endpoint_and_a_new_key_retires_the_old(app: Any) -> None:
    with TestClient(app, base_url="http://127.0.0.1:8000") as client:
        key = client.get("/settings/mcp").json()
        assert key["path"] == "/mcp" and len(key["key"]) >= 24
        assert client.post("/mcp", json=INITIALIZE, headers=MCP_HEADERS).status_code == 401
        assert client.post("/mcp", json=INITIALIZE, headers={**MCP_HEADERS, "Authorization": "Bearer wrong"}).status_code == 401
        ok = client.post("/mcp", json=INITIALIZE, headers={**MCP_HEADERS, "Authorization": f"Bearer {key['key']}"})
        assert ok.status_code == 200, ok.text
        assert "navelstar" in ok.text
        fresh = client.post("/settings/mcp/key").json()["key"]
        assert fresh != key["key"]
        assert client.post("/mcp", json=INITIALIZE, headers={**MCP_HEADERS, "Authorization": f"Bearer {key['key']}"}).status_code == 401
        assert client.post("/mcp", json=INITIALIZE, headers={**MCP_HEADERS, "Authorization": f"Bearer {fresh}"}).status_code == 200


def test_a_foreign_origin_is_refused_before_the_key_is_even_read(app: Any) -> None:
    with TestClient(app, base_url="http://127.0.0.1:8000") as client:
        key = client.get("/settings/mcp").json()["key"]
        refused = client.post("/mcp", json=INITIALIZE, headers={**MCP_HEADERS, "Authorization": f"Bearer {key}", "Origin": "https://evil.example"})
        assert refused.status_code == 403
