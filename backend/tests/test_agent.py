from __future__ import annotations

import ast
import asyncio
import inspect
import json
import re
import sqlite3
from datetime import UTC, datetime
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient
from pydantic_ai.messages import (
    ModelRequest,
    ModelResponse,
    RetryPromptPart,
    TextPart,
    ThinkingPart,
    ToolCallPart,
    ToolReturnPart,
    UserPromptPart,
)
from pydantic_ai.models.function import DeltaToolCall, FunctionModel
from pydantic_ai.models.test import TestModel

import backend.agent as agent_module
import backend.agent_tools as agent_tools_module
from backend import e2e_fixture
from backend.app import create_app
from backend.cards import set_card_existence
from backend.change_set import append_item, get_item, list_items, update_payload, update_status
from backend.collab import load_history, save_round
from backend.manuscript_structure import split_beat, split_chapter, utf16_len
from backend.storage import create_package, load_work, sample_seed, save_chapter_summary

from .conftest import run_agui_dispatch

REPO_ROOT = Path(__file__).resolve().parents[2]


def _tool_ids(messages: list[Any]) -> tuple[set[str], set[str]]:
    calls: set[str] = set()
    returns: set[str] = set()
    for message in messages:
        for part in message.parts:
            call_id = getattr(part, "tool_call_id", None)
            if not isinstance(call_id, str):
                continue
            if getattr(part, "part_kind", None) == "tool-call":
                calls.add(call_id)
            elif getattr(part, "part_kind", None) in {"tool-return", "retry-prompt"}:
                returns.add(call_id)
    return calls, returns


def _assert_tool_call_is_immediately_answered(messages: list[Any], call_id: str) -> None:
    response_index = next(
        index for index, message in enumerate(messages)
        if any(getattr(part, "tool_call_id", None) == call_id for part in message.parts)
    )
    following = messages[response_index + 1]
    assert isinstance(following, ModelRequest)
    following_ids = [
        getattr(part, "tool_call_id", None)
        for part in following.parts
        if getattr(part, "part_kind", None) in {"tool-return", "retry-prompt"}
    ]
    assert following.parts[0].part_kind in {"tool-return", "retry-prompt"}, (
        f"{call_id} 后第一项必须是 tool response，实际为 {following.parts[0].part_kind}；"
        "否则 OpenAI 兼容服务会把夹在中间的 system/user 消息判成返回不足"
    )
    assert call_id in following_ids


def test_dispatch_replays_offer_directions_with_adjacent_tool_return(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """第二轮真实 AGUI 路径不得把 system prompt 插到调用与返回之间。"""
    captured: list[list[Any]] = []
    turn = 0
    first_call_id = "timeline-before-direction-choice"

    async def stream_function(messages: Any, _agent_info: Any):
        nonlocal turn
        turn += 1
        captured.append(list(messages))
        if turn == 1:
            yield "先查资料"
            yield {
                0: DeltaToolCall(name="read_timeline", json_args="{}", tool_call_id=first_call_id),
                1: DeltaToolCall(
                    name="read_context_list", json_args='{"chapter_id":"c1"}',
                    tool_call_id="context-before-direction-choice",
                ),
                2: DeltaToolCall(
                    name="search_manuscript", json_args='{"query":"巡夜","mode":"keyword"}',
                    tool_call_id="search-before-direction-choice",
                ),
                3: DeltaToolCall(
                    name="read_writing_rules", json_args="{}",
                    tool_call_id="rules-before-direction-choice",
                ),
            }
        elif turn == 2:
            yield {
                0: DeltaToolCall(
                    name="search_manuscript", json_args='{"query":"沈砚","mode":"keyword"}',
                    tool_call_id="second-search-before-direction-choice",
                ),
                1: DeltaToolCall(
                    name="search_manuscript", json_args='{"query":"第三章","mode":"keyword"}',
                    tool_call_id="third-search-before-direction-choice",
                ),
                2: DeltaToolCall(
                    name="read_plan_node", json_args='{"title_or_id":"n1"}',
                    tool_call_id="plan-before-direction-choice",
                ),
            }
        elif turn == 3:
            yield {0: DeltaToolCall(
                name="offer_directions",
                json_args=json.dumps({"directions": [
                    {"id": "D-A", "title": "只做最早十章"},
                    {"id": "D-B", "title": "按人物线索展开"},
                ]}),
                tool_call_id="offer-before-direction-choice",
            )}
        else:
            yield "已按方向继续"

    monkeypatch.setattr(agent_module, "configured_model", lambda: FunctionModel(stream_function=stream_function))
    status, _ = run_agui_dispatch(seeded, "offer-thread", "offer-1", "开放请求")
    assert status == 200
    status, _ = run_agui_dispatch(seeded, "offer-thread", "offer-2", "按 D-A 继续")
    assert status == 200
    assert len(captured) == 5
    _assert_tool_call_is_immediately_answered(captured[4], first_call_id)


def test_dispatch_cleans_orphan_tool_call_before_model_request(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Malformed persisted history is sanitized at the production dispatch boundary."""
    orphan_call_id = "offer-orphan-call-400"
    orphan_return_id = "offer-orphan-return-400"
    out_of_order_id = "return-before-call-400"
    duplicate_id = "duplicate-call-id-400"
    interrupted_id = "user-before-return-400"
    complete_id = "complete-tool-pair"
    retry_id = "complete-retry-pair"
    save_round(
        seeded, thread_id="malformed-thread", round_id="old-round", focus={},
        user_message="旧请求", context_text="",
        messages=[
            ModelRequest(parts=[
                ToolReturnPart(tool_name="read_timeline", content={}, tool_call_id=out_of_order_id),
            ]),
            ModelResponse(parts=[
                TextPart(content="这段合法回复必须保留"),
                ToolCallPart(
                    tool_name="offer_directions", args={"directions": []},
                    tool_call_id=orphan_call_id,
                ),
                ToolCallPart(tool_name="read_timeline", args={}, tool_call_id=out_of_order_id),
                ToolCallPart(tool_name="read_timeline", args={}, tool_call_id=duplicate_id),
                ToolCallPart(tool_name="read_timeline", args={}, tool_call_id=duplicate_id),
                ToolCallPart(tool_name="read_timeline", args={}, tool_call_id=interrupted_id),
                ToolCallPart(tool_name="read_timeline", args={}, tool_call_id=complete_id),
                ToolCallPart(tool_name="read_timeline", args={}, tool_call_id=retry_id),
            ]),
            ModelRequest(parts=[
                ToolReturnPart(tool_name="read_timeline", content={}, tool_call_id=complete_id),
                ToolReturnPart(tool_name="read_timeline", content={}, tool_call_id=duplicate_id),
                RetryPromptPart(
                    content="参数无效", tool_name="read_timeline", tool_call_id=retry_id,
                ),
                UserPromptPart("这条用户消息错误地早于一个工具返回"),
                ToolReturnPart(tool_name="read_timeline", content={}, tool_call_id=interrupted_id),
                ToolReturnPart(
                    tool_name="read_timeline", content={}, tool_call_id=orphan_return_id,
                ),
            ]),
        ],
        tool_calls=[],
    )
    captured: list[list[Any]] = []

    async def stream_function(messages: Any, _agent_info: Any):
        captured.append(list(messages))
        yield "安全继续"

    monkeypatch.setattr(
        agent_module,
        "configured_model",
        lambda: FunctionModel(stream_function=stream_function),
    )
    status, _ = run_agui_dispatch(seeded, "malformed-thread", "new-round", "继续")
    assert status == 200
    assert captured
    calls, returns = _tool_ids(captured[0])
    assert orphan_call_id not in calls
    assert orphan_return_id not in returns
    assert out_of_order_id not in calls | returns
    assert duplicate_id not in calls | returns
    assert interrupted_id not in calls | returns
    assert calls == returns == {complete_id, retry_id}
    _assert_tool_call_is_immediately_answered(captured[0], complete_id)
    _assert_tool_call_is_immediately_answered(captured[0], retry_id)
    assert any(
        isinstance(part, TextPart) and part.content == "这段合法回复必须保留"
        for message in captured[0]
        for part in message.parts
    )


def test_dispatch_restores_prompt_before_late_persisted_user_part(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A later user part must not suppress restoration ahead of a tool-call response."""
    call_id = "late-user-part"
    save_round(
        seeded, thread_id="late-user-thread", round_id="old-round", focus={},
        user_message="应恢复到最前", context_text="",
        messages=[
            ModelResponse(parts=[ToolCallPart(
                tool_name="read_timeline", args={}, tool_call_id=call_id,
            )]),
            ModelRequest(parts=[
                ToolReturnPart(tool_name="read_timeline", content={}, tool_call_id=call_id),
                UserPromptPart("已有但太晚"),
            ]),
            ModelResponse(parts=[TextPart(content="旧回答")]),
        ],
        tool_calls=[],
    )
    captured: list[list[Any]] = []

    async def stream_function(messages: Any, _agent_info: Any):
        captured.append(list(messages))
        yield "安全继续"

    monkeypatch.setattr(
        agent_module,
        "configured_model",
        lambda: FunctionModel(stream_function=stream_function),
    )
    status, _ = run_agui_dispatch(seeded, "late-user-thread", "new-round", "继续")
    assert status == 200
    assert len(captured) == 1
    first = captured[0][0]
    assert isinstance(first, ModelRequest)
    assert any(
        isinstance(part, UserPromptPart) and part.content == "应恢复到最前"
        for part in first.parts
    )
    _assert_tool_call_is_immediately_answered(captured[0], call_id)


def test_load_history_restores_each_round_without_duplicating_leading_user_prompt(
    seeded: Path,
) -> None:
    timestamp = datetime(2025, 1, 2, 3, 4, 5, tzinfo=UTC)
    save_round(
        seeded, thread_id="history-boundaries", round_id="r1", focus={},
        user_message="第一问", context_text="",
        messages=[ModelResponse(
            parts=[TextPart(content="第一答")], timestamp=timestamp,
            run_id="run-1", conversation_id="history-boundaries",
        )],
        tool_calls=[],
    )
    save_round(
        seeded, thread_id="history-boundaries", round_id="r2", focus={},
        user_message="空轮问题", context_text="", messages=[], tool_calls=[],
    )
    existing_request = ModelRequest(
        parts=[UserPromptPart("旧格式已有问题", timestamp=timestamp)],
        timestamp=timestamp, run_id="run-3", conversation_id="history-boundaries",
    )
    save_round(
        seeded, thread_id="history-boundaries", round_id="r3", focus={},
        user_message="不得重复", context_text="",
        messages=[existing_request, ModelResponse(
            parts=[TextPart(content="第三答")], timestamp=timestamp,
            run_id="run-3", conversation_id="history-boundaries",
        )],
        tool_calls=[],
    )

    history = load_history(seeded, "history-boundaries")
    assert len(history) == 5
    first = history[0]
    assert isinstance(first, ModelRequest)
    assert first.timestamp == timestamp
    assert first.run_id == "run-1"
    assert first.conversation_id == "history-boundaries"
    assert [part.content for part in first.parts if isinstance(part, UserPromptPart)] == ["第一问"]
    empty_round = history[2]
    assert isinstance(empty_round, ModelRequest)
    assert [
        part.content for part in empty_round.parts if isinstance(part, UserPromptPart)
    ] == ["空轮问题"]
    assert history[3] == existing_request
    all_user_prompts = [
        part.content
        for message in history
        for part in message.parts
        if isinstance(part, UserPromptPart)
    ]
    assert all_user_prompts == ["第一问", "空轮问题", "旧格式已有问题"]


def _propose_card_description(ctx: Any, target: dict[str, Any], description: str, rationale: str, at: str | None = None) -> dict[str, Any]:
    return agent_module.propose_card_tool(ctx, "set_description", id=str(target["id"]), at=at, description=description, exists_from=None, exists_until=None, rationale=rationale)


def _propose_card_existence(ctx: Any, id: str, exists_from: str | None = None, exists_until: str | None = None, rationale: str = "") -> dict[str, Any]:
    return agent_module.propose_card_tool(ctx, "set_existence", id=id, at="origin", description=None, exists_from=exists_from, exists_until=exists_until, rationale=rationale)


def _propose_card_add(ctx: Any, title: str | None = "新人物", card_type: str | None = "人物", description: str | None = "初始描述", exists_from: str | None = None, exists_until: str | None = None) -> dict[str, Any]:
    return agent_module.propose_card_tool(
        ctx, "add", id=None, at=None, description=description, exists_from=exists_from, exists_until=exists_until, rationale="因为正文出现了新人物",
        title=title, card_type=card_type,
    )


@pytest.mark.parametrize("proposal_kind", ["chapter.remove", "beat.remove"])
def test_remove_proposal_base_matches_contract(seeded: Path, proposal_kind: str) -> None:
    work = load_work(seeded)
    if proposal_kind == "chapter.remove":
        chapter = next(item for item in work["chapters"] if item["id"] == "c1")
        item = agent_tools_module.propose_chapter_remove(
            str(seeded), "thread", "round", "c1", "理由"
        )["item"]
        expected = {"title": chapter["title"], "volumeId": chapter["volumeId"]}
    else:
        chapter = next(
            item for item in work["chapters"]
            if any(beat["id"] == "b1" for beat in item["beats"])
        )
        beat = next(item for item in chapter["beats"] if item["id"] == "b1")
        item = agent_tools_module.propose_beat_remove(
            str(seeded), "thread", "round", "b1", "理由"
        )["item"]
        expected = {"chapterId": chapter["id"], "title": beat["title"]}

    assert item["base"] == expected


def test_get_agent_thread_projects_rounds_without_changing_context_text(seeded: Path) -> None:
    context = "清单第一行\n特殊字符：{} []\n最后一行"
    save_round(
        seeded, thread_id="read-thread", round_id="read-round", focus={"id": "c1"},
        user_message="问题", context_text=context,
        messages=[
            ModelResponse(parts=[ThinkingPart(content="内心独白"), ToolCallPart(
                tool_name="search_text", args={"keyword": "词"}, tool_call_id="call-1")]),
            ModelRequest(parts=[ToolReturnPart(
                tool_name="search_text", content={"found": True}, tool_call_id="call-1")]),
            ModelResponse(parts=[TextPart(content="回答正文")]),
        ],
        tool_calls=[{"name": "search_text", "arguments": {"keyword": "词"}, "result": {"found": True}}],
    )
    response = TestClient(create_app(seeded)).get(
        "/agent/threads/read-thread", params={"package": str(seeded)}
    )
    assert response.status_code == 200
    body = response.json()
    assert body["threadId"] == "read-thread"
    assert body["focus"] == {"id": "c1"}
    assert len(body["rounds"]) == 1
    assert body["rounds"][0]["id"] == "read-round"
    assert body["rounds"][0]["createdAt"]
    assert "T" in body["rounds"][0]["createdAt"]
    assert body["rounds"][0]["userMessage"] == "问题"
    assert body["rounds"][0]["contextText"] == context
    assert body["rounds"][0]["segments"] == [
        {"kind": "thinking", "text": "内心独白"},
        {"kind": "tool", "name": "search_text", "args": {"keyword": "词"},
         "result": {"found": True}, "callId": "call-1"},
        {"kind": "text", "text": "回答正文"},
    ]
    assert body["rounds"][0]["toolCalls"] == [{"name": "search_text", "args": {"keyword": "词"}, "result": {"found": True}}]
    assert body["rounds"][0]["assistantText"] == "回答正文"
    assert body["rounds"][0]["assistantTextUnavailable"] is False


def test_projected_segments_keep_thinking_tool_and_text_order(seeded: Path) -> None:
    from backend.collab import save_round

    save_round(
        seeded, thread_id="ordered-segments", round_id="ordered-round", focus={},
        user_message="问题", context_text="", messages=[
            ModelResponse(parts=[ThinkingPart(content="先想"), ToolCallPart(
                tool_name="search_text", args={"keyword": "词"}, tool_call_id="call-1")]),
            ModelRequest(parts=[ToolReturnPart(
                tool_name="search_text", content={"found": True}, tool_call_id="call-1")]),
            ModelResponse(parts=[ThinkingPart(content="再想"), TextPart(content="答案")]),
        ], tool_calls=[],
    )
    body = TestClient(create_app(seeded)).get(
        "/agent/threads/ordered-segments", params={"package": str(seeded)}
    ).json()
    assert body["rounds"][0]["segments"] == [
        {"kind": "thinking", "text": "先想"},
        {"kind": "tool", "name": "search_text", "args": {"keyword": "词"},
         "result": {"found": True}, "callId": "call-1"},
        {"kind": "thinking", "text": "再想"},
        {"kind": "text", "text": "答案"},
    ]
    assert body["rounds"][0]["assistantText"] == "答案"
    assert body["rounds"][0]["toolCalls"] == [
        {"name": "search_text", "args": {"keyword": "词"}, "result": {"found": True}}
    ]


def test_assistant_text_and_tool_calls_are_derived_from_the_same_segment_stream(seeded: Path) -> None:
    """判据 9 · `assistantText` 与 `toolCalls` 不会和有序流各说各话。

    这一轮是特意构造成「派生」与「各算各的」必然分叉的形状：

    - 文本分在工具调用两侧的两条 `ModelResponse` 里 —— 只取最后一条回复的文本、
      或按消息分组重排的实现，拼出来不是 `先说一句再说一句`，红。
    - `tool_call` 表里多一条 `messages_json` 里没有的记录 —— 把 `toolCalls`
      改回读表（波 1 之前的做法），表里 3 条、流里 2 条，红。

    断言写成「响应体自己的恒等式」而不是只抄一遍期望值：`assistantText` 必须等于
    响应里全部 text 段的拼接，`toolCalls` 必须等于响应里全部 tool 段的投影 ——
    这样后端哪天又变回两处分别计算，不管算出什么值都对不上。
    """
    save_round(
        seeded, thread_id="derived", round_id="derived-round", focus={},
        user_message="问题", context_text="", messages=[
            ModelResponse(parts=[TextPart(content="先说一句"), ToolCallPart(
                tool_name="search_text", args={"keyword": "词"}, tool_call_id="call-1")]),
            ModelRequest(parts=[ToolReturnPart(
                tool_name="search_text", content={"found": True}, tool_call_id="call-1")]),
            ModelResponse(parts=[ToolCallPart(
                tool_name="read_chapter", args={"chapter_id": "c1"}, tool_call_id="call-2")]),
            ModelRequest(parts=[ToolReturnPart(
                tool_name="read_chapter", content={"paragraphs": []}, tool_call_id="call-2")]),
            ModelResponse(parts=[TextPart(content="再说一句")]),
        ],
        tool_calls=[
            {"name": "search_text", "arguments": {"keyword": "词"}, "result": {"found": True}},
            {"name": "read_chapter", "arguments": {"chapter_id": "c1"}, "result": {"paragraphs": []}},
            {"name": "stale_tool", "arguments": {}, "result": {}},
        ],
    )
    round_body = TestClient(create_app(seeded)).get(
        "/agent/threads/derived", params={"package": str(seeded)}
    ).json()["rounds"][0]
    segments = round_body["segments"]
    assert [segment["kind"] for segment in segments] == ["text", "tool", "tool", "text"]

    assert round_body["assistantText"] == "".join(
        segment["text"] for segment in segments if segment["kind"] == "text"
    )
    assert round_body["assistantText"] == "先说一句再说一句"

    assert round_body["toolCalls"] == [
        {"name": segment["name"], "args": segment["args"], "result": segment["result"]}
        for segment in segments if segment["kind"] == "tool"
    ]
    assert [tool["name"] for tool in round_body["toolCalls"]] == ["search_text", "read_chapter"], (
        "工具来自有序流，不是 tool_call 表；表里那条 stale_tool 不该出现"
    )


def test_readable_messages_never_take_tools_from_the_table(seeded: Path) -> None:
    """`design.md` §3：`tool_call` 表只在 `messages_json` 读不出来时兜底。

    这一轮 `messages_json` 读得出来、里面就是没有工具部件，表里却有一条 —— 拿表去补
    是在编顺序：表里没有它在流中的位置，只能追加到末尾，界面上就成了「先说话后调工具」。
    宁可这一轮不显示工具，也不显示一个假的位置。

    证伪：把 `collab.load_thread` 里那个「流里没有工具段就补表里的」分支加回来，这条必须红。
    """
    save_round(
        seeded, thread_id="no-fake-order", round_id="no-fake-order-round", focus={},
        user_message="问题", context_text="",
        messages=[ModelResponse(parts=[TextPart(content="只有一句话")])],
        tool_calls=[{"name": "search_text", "arguments": {"keyword": "词"}, "result": {"found": True}}],
    )
    round_body = TestClient(create_app(seeded)).get(
        "/agent/threads/no-fake-order", params={"package": str(seeded)}
    ).json()["rounds"][0]
    assert round_body["assistantTextUnavailable"] is False, "这一轮的 messages_json 是读得出来的"
    with sqlite3.connect(seeded / "collab.sqlite3") as conn:
        assert conn.execute(
            "SELECT count(*) FROM tool_call WHERE round_id='no-fake-order-round'"
        ).fetchone()[0] == 1, "表里确实有一条，否则这条测的是「没有的东西找不到」"
    assert round_body["segments"] == [{"kind": "text", "text": "只有一句话"}]
    assert round_body["toolCalls"] == []


def test_corrupt_messages_keep_round_and_mark_answer_unavailable(seeded: Path) -> None:
    save_round(seeded, thread_id="bad-answer", round_id="bad-round", focus={},
               user_message="问题", context_text="", messages=[],
               tool_calls=[{"name": "search_text", "arguments": {"keyword": "词"}, "result": {}}])
    with sqlite3.connect(seeded / "collab.sqlite3") as conn:
        conn.execute("UPDATE round SET messages_json=? WHERE id=?", ("not-json", "bad-round"))
        conn.commit()
    round_body = TestClient(create_app(seeded)).get(
        "/agent/threads/bad-answer", params={"package": str(seeded)}
    ).json()["rounds"][0]
    assert round_body["assistantTextUnavailable"] is True
    assert round_body["assistantText"] == ""


def test_corrupt_messages_fall_back_to_all_tool_rows(seeded: Path) -> None:
    save_round(seeded, thread_id="bad-tools", round_id="bad-tools-round", focus={},
               user_message="问题", context_text="", messages=[], tool_calls=[])
    with sqlite3.connect(seeded / "collab.sqlite3") as conn:
        conn.execute("UPDATE round SET messages_json=? WHERE id=?", ("not-json", "bad-tools-round"))
        conn.executemany(
            "INSERT INTO tool_call(round_id,tool_name,arguments_json,result_json) VALUES(?,?,?,?)",
            [("bad-tools-round", f"tool-{i}", json.dumps({"i": i}), json.dumps({"ok": i})) for i in range(3)],
        )
        conn.commit()
    round_body = TestClient(create_app(seeded)).get(
        "/agent/threads/bad-tools", params={"package": str(seeded)}
    ).json()["rounds"][0]
    assert [item["name"] for item in round_body["toolCalls"]] == ["tool-0", "tool-1", "tool-2"]
    assert [item["name"] for item in round_body["segments"]] == ["tool-0", "tool-1", "tool-2"]
    assert round_body["assistantTextUnavailable"] is True


def _save_text_proposal_round(
    seeded: Path, *, thread_id: str, round_id: str
) -> dict[str, Any]:
    result = agent_tools_module.propose_text_change(
        str(seeded), thread_id, round_id, "c1", "沈砚", "替换文字", "测试理由"
    )
    save_round(
        seeded,
        thread_id=thread_id,
        round_id=round_id,
        focus={"kind": "chapter", "id": "c1"},
        user_message="改一下",
        context_text="",
        messages=[
            ModelResponse(parts=[ToolCallPart(
                tool_name="propose_text_change",
                args={"chapter_id": "c1"},
                tool_call_id="proposal-call",
            )]),
            ModelRequest(parts=[ToolReturnPart(
                tool_name="propose_text_change",
                content=result,
                tool_call_id="proposal-call",
            )]),
        ],
        tool_calls=[{
            "name": "propose_text_change",
            "arguments": {"chapter_id": "c1"},
            "result": result,
        }],
    )
    return result


def _thread_tool_result(client: TestClient, thread_id: str) -> dict[str, Any]:
    thread = client.get(f"/agent/threads/{thread_id}").json()
    tool_segments = [
        segment
        for round_item in thread["rounds"]
        for segment in round_item["segments"]
        if segment["kind"] == "tool"
    ]
    assert len(tool_segments) == 1
    result = tool_segments[0]["result"]
    assert isinstance(result, dict)
    return result


def _live_change_items(client: TestClient, thread_id: str) -> list[dict[str, Any]]:
    change_sets = client.get("/change-sets", params={"threadId": thread_id}).json()
    assert len(change_sets) == 1
    return cast(list[dict[str, Any]], client.get(f"/change-sets/{change_sets[0]['id']}/items").json())


def test_proposal_tool_result_joins_live_change_set_and_stays_pending_snapshot(
    seeded: Path,
) -> None:
    """A tool result is a proposal-time snapshot, not a second live status store."""
    thread_id = "proposal-live"
    proposal = _save_text_proposal_round(
        seeded, thread_id=thread_id, round_id="proposal-live-round"
    )
    client = TestClient(create_app(seeded))

    tool_result = _thread_tool_result(client, thread_id)
    item_id = tool_result["item"]["id"]
    live_items = _live_change_items(client, thread_id)
    assert item_id == proposal["item"]["id"]
    assert item_id in {item["id"] for item in live_items}
    assert tool_result["item"]["status"] == "pending"

    adopted = client.patch(
        f"/change-items/{item_id}/status", json={"status": "adopted"}
    )
    assert adopted.status_code == 200
    assert _live_change_items(client, thread_id)[0]["status"] == "adopted"
    assert _thread_tool_result(client, thread_id)["item"]["status"] == "pending"


def test_corrupt_messages_proposal_tool_result_joins_live_change_set(
    seeded: Path,
) -> None:
    thread_id = "proposal-fallback"
    proposal = _save_text_proposal_round(
        seeded, thread_id=thread_id, round_id="proposal-fallback-round"
    )
    with sqlite3.connect(seeded / "collab.sqlite3") as conn:
        conn.execute(
            "UPDATE round SET messages_json=? WHERE id=?",
            ("not-json", "proposal-fallback-round"),
        )
        conn.commit()

    client = TestClient(create_app(seeded))
    item_id = _thread_tool_result(client, thread_id)["item"]["id"]
    live_items = _live_change_items(client, thread_id)
    assert item_id == proposal["item"]["id"]
    assert item_id in {item["id"] for item in live_items}


def test_get_agent_thread_preserves_round_order(seeded: Path) -> None:
    for round_id, created_at in (("second", "2026-01-02T00:00:00+00:00"), ("first", "2026-01-01T00:00:00+00:00")):
        save_round(seeded, thread_id="ordered", round_id=round_id, focus={}, user_message=round_id,
                   context_text=round_id, messages=[], tool_calls=[])
        with sqlite3.connect(seeded / "collab.sqlite3") as conn:
            conn.execute("UPDATE round SET created_at=? WHERE id=?", (created_at, round_id))
            conn.commit()
    response = TestClient(create_app(seeded)).get("/agent/threads/ordered", params={"package": str(seeded)})
    assert [item["id"] for item in response.json()["rounds"]] == ["first", "second"]


def test_get_agent_thread_returns_404_for_unknown_thread(seeded: Path) -> None:
    response = TestClient(create_app(seeded)).get(
        "/agent/threads/missing", params={"package": str(seeded)}
    )
    assert response.status_code == 404


def test_agent_chat_reports_unconfigured_model_without_500(seeded: Path, monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    response = TestClient(create_app(seeded)).post(
        "/agent/chat",
        headers={"x-agent-thread-id": "thread-1", "x-agent-focus": "{}"},
        content=b"{}",
    )
    assert response.status_code == 503
    assert response.json() == {
        "error": "model_not_configured",
        "detail": "未配置模型；请前往项目设置配置模型",
    }


def test_agent_chat_reports_unavailable_model_as_503(seeded: Path, monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    config = tmp_path / "config"; config.mkdir()
    (config / "settings.json").write_text(json.dumps({
        "version": 3,
        "profiles": [{
            "id": "a", "name": "档案甲", "baseUrl": "http://a/v1",
            "apiKey": "", "enabled": True, "enabledModels": ["other"],
        }],
    }), encoding="utf-8")
    (config / "settings.json").write_text(json.dumps({
        "version": 3,
        "profiles": [{
            "id": "a", "name": "档案甲", "baseUrl": "http://a/v1", "apiKey": "",
            "enabled": True, "enabledModels": ["other"],
        }],
        "agent": {"profileId": "a", "profileName": "档案甲", "model": "missing"},
    }), encoding="utf-8")
    response = TestClient(create_app(seeded), raise_server_exceptions=False).post(
        "/agent/chat",
        headers={"x-agent-thread-id": "thread-unavailable", "x-agent-focus": "{}"},
        content=json.dumps({
            "threadId": "thread-unavailable", "runId": "run-unavailable",
            "messages": [{"id": "message-1", "role": "user", "content": "测试"}],
            "tools": [], "context": [], "forwardedProps": {"contextText": ""},
        }).encode(),
    )
    assert response.status_code == 503
    assert response.json() == {
        "error": "model_unavailable",
        "detail": "模型“missing”在档案“档案甲”中未启用",
    }


def test_agui_dispatch_streams_tool_events_and_persists_tool_call(seeded: Path, monkeypatch) -> None:
    monkeypatch.setattr(agent_module, "configured_model", lambda: TestModel(call_tools=["search_manuscript"]))
    status, stream = run_agui_dispatch(seeded, "thread-e2e", "run-e2e", "查正文",
                                       context_text="【本轮上下文】焦点：第三章")
    assert status == 200
    assert {name for name in ("RUN_STARTED", "TOOL_CALL_RESULT", "RUN_FINISHED") if name in stream} == {
        "RUN_STARTED", "TOOL_CALL_RESULT", "RUN_FINISHED"
    }
    with sqlite3.connect(seeded / "collab.sqlite3") as conn:
        assert conn.execute("SELECT count(*) FROM tool_call WHERE round_id != ''").fetchone()[0] > 0
        assert conn.execute("SELECT user_message FROM round WHERE id = 'run-e2e'").fetchone() is None
        row = conn.execute("SELECT user_message FROM round ORDER BY created_at DESC LIMIT 1").fetchone()
        assert row is not None and row[0] == "查正文"
        assert conn.execute("SELECT context_text FROM context_snapshot ORDER BY id DESC LIMIT 1").fetchone()[0] == "【本轮上下文】焦点：第三章"


def test_tool_name_is_one_set_across_table_stream_and_summary_table(seeded: Path, monkeypatch) -> None:
    """工具名只有一套：`tool_call` 表、有序流、`prd.md` §3 的摘要句式表。

    这三处对不上不会报错，只会安静地降级 —— 界面上每一次调用都掉进「未登记的工具」
    分支，后半句全空。所以这里跑一整轮生产 dispatch，把落表的名字和流里的名字直接
    对起来比，再钉死它们就是 §3 那张表里的名字。

    证伪：把 `agent._register_tools` 的 `name=` 去掉（吃 pydantic-ai 拿函数名当工具名
    的默认值），注册名变回 `search_text_tool`，这条必须红。
    """
    monkeypatch.setattr(agent_module, "configured_model", lambda: TestModel(call_tools=["search_manuscript"]))
    status, _stream = run_agui_dispatch(seeded, "names", "run-names", "查正文")
    assert status == 200

    with sqlite3.connect(seeded / "collab.sqlite3") as conn:
        table_names = [row[0] for row in conn.execute("SELECT tool_name FROM tool_call ORDER BY id")]
    assert table_names == ["search_manuscript"], "落表的名字来自 AgentDeps.call"

    thread = TestClient(create_app(seeded)).get(
        "/agent/threads/names", params={"package": str(seeded)}
    )
    assert thread.status_code == 200, f"这一轮没落盘，先看 dispatch 为什么没跑通：{thread.text[:200]}"
    stream_names = [segment["name"] for round_body in thread.json()["rounds"]
                    for segment in round_body["segments"] if segment["kind"] == "tool"]

    assert stream_names == table_names, (
        f"表里是 {table_names}，有序流里是 {stream_names}；"
        "流里的名字来自 messages_json 的 ToolCallPart.tool_name，即注册名"
    )


def test_propose_tools_are_registered_with_exact_product_names(seeded: Path, monkeypatch) -> None:
    observed: dict[str, list[str]] = {}

    async def stream_function(_messages, agent_info):
        observed["registered"] = [tool.name for tool in agent_info.function_tools]
        yield "回答"

    monkeypatch.setattr(agent_module, "configured_model", lambda: __import__(
        "pydantic_ai.models.function", fromlist=["FunctionModel"]
    ).FunctionModel(stream_function=stream_function))
    run_agui_dispatch(seeded, "names-propose", "run-names-propose", "问")

    assert "propose_text_change" in observed["registered"]
    assert "propose_card" in observed["registered"]
    assert "propose_text_change_tool" not in observed["registered"]
    assert "propose_card" in observed["registered"]
    assert "propose_plan_node" in observed["registered"]


@pytest.mark.anyio
async def test_cancelled_stream_persists_round_with_already_created_proposal(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    from fastapi.responses import StreamingResponse
    from pydantic_ai.ui.ag_ui import AGUIAdapter

    async def dispatch_request(_request, **kwargs):
        deps = kwargs["deps"]
        agent_module.propose_text_change_tool(
            cast(Any, SimpleNamespace(deps=deps)), "c1", "replace_exact", "断线后仍可见", "保留提议", exact_text="沈砚"
        )

        async def stream():
            yield b"first"
            yield b"never reached"

        return StreamingResponse(stream(), status_code=200)

    monkeypatch.setattr(agent_module, "configured_model", lambda: "model")
    monkeypatch.setattr(AGUIAdapter, "dispatch_request", dispatch_request)
    body = json.dumps({
        "threadId": "cancelled-round", "runId": "cancelled-run",
        "messages": [{"id": "u-cancelled", "role": "user", "content": "断线提议"}],
        "tools": [], "context": [], "forwardedProps": {"contextText": "原文"},
    }).encode()
    received = False

    async def receive():
        nonlocal received
        if not received:
            received = True
            return {"type": "http.request", "body": body, "more_body": False}
        await asyncio.sleep(3600)
        return {"type": "http.request", "body": b"", "more_body": False}

    from starlette.requests import Request
    request = Request({"type": "http", "method": "POST", "path": "/agent/chat",
                       "headers": [(b"content-type", b"application/json")], "query_string": b""}, receive)
    response = await agent_module.dispatch(
        request, str(seeded), thread_id="cancelled-round", now_time_id="t1", focus={},
    )
    iterator = response.body_iterator
    await anext(iterator)
    await iterator.aclose()

    client = TestClient(create_app(seeded))
    thread = client.get("/agent/threads/cancelled-round")
    assert thread.status_code == 200
    rounds = thread.json()["rounds"]
    assert len(rounds) == 1
    assert len([segment for segment in rounds[0]["segments"] if segment["kind"] == "tool"]) == 1
    items = client.get("/change-items", params={"threadId": "cancelled-round"}).json()
    assert len(items) == 1
    change_set = next(
        row for row in client.get("/change-sets", params={"threadId": "cancelled-round"}).json()
        if row["id"] == items[0]["setId"]
    )
    assert change_set["roundId"] == rounds[0]["id"]
    directory = client.get("/agent/threads").json()
    summary = next(row for row in directory if row["threadId"] == "cancelled-round")
    assert summary["roundCount"] == len(rounds)
    _assert_directory_and_clickable_counts_match(summary["roundCount"], len(items))


@pytest.mark.anyio
async def test_cancelled_stream_without_proposal_does_not_persist_empty_round(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    from fastapi.responses import StreamingResponse
    from pydantic_ai.ui.ag_ui import AGUIAdapter

    async def dispatch_request(_request, **_kwargs):
        async def stream():
            yield b"first"
            yield b"never reached"

        return StreamingResponse(stream(), status_code=200)

    monkeypatch.setattr(agent_module, "configured_model", lambda: "model")
    monkeypatch.setattr(AGUIAdapter, "dispatch_request", dispatch_request)
    body = json.dumps({
        "threadId": "cancelled-empty", "runId": "cancelled-empty-run",
        "messages": [{"id": "u-empty", "role": "user", "content": "空断线"}],
        "tools": [], "context": [], "forwardedProps": {},
    }).encode()
    received = False

    async def receive():
        nonlocal received
        if not received:
            received = True
            return {"type": "http.request", "body": body, "more_body": False}
        await asyncio.sleep(3600)
        return {"type": "http.request", "body": b"", "more_body": False}

    from starlette.requests import Request
    request = Request({"type": "http", "method": "POST", "path": "/agent/chat",
                       "headers": [(b"content-type", b"application/json")], "query_string": b""}, receive)
    response = await agent_module.dispatch(
        request, str(seeded), thread_id="cancelled-empty", now_time_id="t1", focus={},
    )
    iterator = response.body_iterator
    await anext(iterator)
    await iterator.aclose()
    with sqlite3.connect(seeded / "collab.sqlite3") as conn:
        assert conn.execute("SELECT COUNT(*) FROM round WHERE thread_id=?", ("cancelled-empty",)).fetchone()[0] == 0


def _assert_directory_and_clickable_counts_match(directory_round_count: int, clickable_count: int) -> None:
    assert directory_round_count == clickable_count


def test_directory_count_guard_rejects_independent_count_mismatch() -> None:
    with pytest.raises(AssertionError):
        _assert_directory_and_clickable_counts_match(1, 2)


def test_completed_stream_persists_one_round_only(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    from fastapi.responses import StreamingResponse
    from pydantic_ai.ui.ag_ui import AGUIAdapter

    async def dispatch_request(_request, **kwargs):
        deps = kwargs["deps"]
        agent_module.propose_text_change_tool(
            cast(Any, SimpleNamespace(deps=deps)), "c1", "replace_exact", "正常完成提议", "保留提议", exact_text="沈砚"
        )
        await kwargs["on_complete"](SimpleNamespace(new_messages=list))

        async def stream():
            yield b"complete"

        return StreamingResponse(stream(), status_code=200)

    save_calls = 0
    real_save_round = agent_module.save_round

    def counted_save_round(*args: Any, **kwargs: Any) -> None:
        nonlocal save_calls
        save_calls += 1
        real_save_round(*args, **kwargs)

    monkeypatch.setattr(agent_module, "configured_model", lambda: "model")
    monkeypatch.setattr(agent_module, "save_round", counted_save_round)
    monkeypatch.setattr(AGUIAdapter, "dispatch_request", dispatch_request)
    status, _stream = run_agui_dispatch(seeded, "completed-once", "completed-run", "正常完成")
    assert status == 200
    assert save_calls == 1, "正常完成走过 on_complete 后，body_iterator.finally 不得再次保存"
    with sqlite3.connect(seeded / "collab.sqlite3") as conn:
        assert conn.execute("SELECT COUNT(*) FROM round WHERE thread_id=?", ("completed-once",)).fetchone()[0] == 1


def test_dispatch_injects_its_real_round_id_into_propose_tools(seeded: Path, monkeypatch) -> None:
    from fastapi.responses import StreamingResponse
    from pydantic_ai.ui.ag_ui import AGUIAdapter

    captured: dict[str, str] = {}

    async def dispatch_request(_request, **kwargs):
        deps = kwargs["deps"]
        captured["round_id"] = deps.round_id
        agent_module.propose_text_change_tool(
            cast(Any, SimpleNamespace(deps=deps)), "c1", "replace_exact", "巡夜改", "测试提议", exact_text="沈砚"
        )
        async def stream():
            yield b""

        return StreamingResponse(stream(), status_code=200)

    monkeypatch.setattr(agent_module, "configured_model", lambda: "model")
    monkeypatch.setattr(AGUIAdapter, "dispatch_request", dispatch_request)
    status, _stream = run_agui_dispatch(seeded, "propose-round", "client-run-id", "问")
    assert status == 200
    assert captured["round_id"] != "", "dispatch 必须先生成本轮 ID，再把它交给 propose 工具"

    with sqlite3.connect(seeded / "collab.sqlite3") as conn:
        row = conn.execute(
            "SELECT change_set.round_id FROM change_item "
            "JOIN change_set ON change_set.id = change_item.set_id"
        ).fetchone()
    assert row is not None
    assert row[0] == captured["round_id"], "落库条目必须属于 dispatch 注入的这一轮"


def test_derived_proposal_contract_names_the_agui_channel() -> None:
    contract = json.loads(
        (Path(__file__).parents[2] / "contracts" / "agent-derived-proposal.json").read_text(encoding="utf-8")
    )
    assert contract["request"] == {
        "path": "/agent/chat",
        "field": "forwardedProps.derivedFromItemId",
        "type": "string",
        "required": False,
    }
    assert contract["response"] == {
        "field": "ChangeItemView.derivedFromItemId",
        "type": "string | null",
    }
    assert contract["rules"] == {
        "scope": "The referenced item must belong to the same thread as the new round.",
        "fanout": "Every proposal created by that round stores the same referenced item id.",
        "omitted": "Rounds without the request field store null.",
        "invalid": "A missing or cross-thread item is rejected with HTTP 400.",
    }


def test_dispatch_derived_from_marks_every_new_item_and_all_reads(seeded: Path, monkeypatch) -> None:
    from fastapi.responses import StreamingResponse
    from pydantic_ai.ui.ag_ui import AGUIAdapter

    source = append_item(
        seeded, thread_id="derived", round_id="source", kind="text.replace",
        target={"chapter_id": "c1", "anchor": "巡夜"}, payload={"text": "旧版"},
        rationale="why", base={"text": "巡夜"},
    )
    assert source["derivedFromItemId"] is None

    async def dispatch_request(_request, **kwargs):
        deps = kwargs["deps"]
        context = cast(Any, SimpleNamespace(deps=deps))

        async def stream():
            agent_module.propose_text_change_tool(context, "c1", "replace_exact", "新版一", "why", exact_text="沈砚")
            agent_module.propose_text_change_tool(context, "c1", "replace_exact", "新版二", "why", exact_text="沈砚")
            await kwargs["on_complete"](SimpleNamespace(new_messages=list))
            yield b""

        return StreamingResponse(stream(), status_code=200)

    monkeypatch.setattr(agent_module, "configured_model", lambda: "model")
    monkeypatch.setattr(AGUIAdapter, "dispatch_request", dispatch_request)
    status, _stream = run_agui_dispatch(
        seeded, "derived", "client-run", "在此基础上继续修改",
        derived_from_item_id=source["id"],
    )
    assert status == 200

    client = TestClient(create_app(seeded))
    created = [item for item in client.get("/change-items").json() if item["id"] != source["id"]]
    assert len(created) == 2
    assert {item["derivedFromItemId"] for item in created} == {source["id"]}
    for item in created:
        assert client.get(f"/change-items/{item['id']}").json()["derivedFromItemId"] == source["id"]
    set_items = client.get(f"/change-sets/{created[0]['setId']}/items").json()
    assert {item["derivedFromItemId"] for item in set_items} == {source["id"]}


def test_dispatch_derived_from_rejects_missing_or_cross_thread_item(seeded: Path, monkeypatch) -> None:
    monkeypatch.setattr(agent_module, "configured_model", lambda: "model")
    other = append_item(
        seeded, thread_id="other", round_id="source", kind="text.replace",
        target={"chapter_id": "c1", "anchor": "巡夜"}, payload={"text": "旧版"},
        rationale="why", base={"text": "巡夜"},
    )
    client = TestClient(create_app(seeded))

    for item_id in ("missing", other["id"]):
        response = client.post(
            "/agent/chat", headers={"x-agent-thread-id": "derived", "x-agent-focus": "{}"},
            json={
                "threadId": "derived", "runId": "run",
                "messages": [{"id": "msg", "role": "user", "content": "继续"}],
                "tools": [], "context": [],
                "forwardedProps": {"derivedFromItemId": item_id},
            },
        )
        assert response.status_code == 400
        assert response.json()["detail"] == "derivedFromItemId must name an item in this thread"


def test_agent_threads_list_includes_empty_sorted_and_truncated(seeded: Path) -> None:
    from backend.collab import _connect
    with _connect(seeded) as conn:
        conn.executemany("INSERT INTO thread(id, focus_json, created_at, updated_at) VALUES (?, ?, ?, ?)", [
            ("A", json.dumps({"id": "c1"}), "2024-01-01", "2024-01-03"),
            ("B", json.dumps({"id": "c2"}), "2024-01-02", "2024-01-02"),
            ("C", json.dumps({"id": "c3"}), "2024-01-04", "2024-01-04"),
        ])
        conn.executemany("INSERT INTO round VALUES (?, ?, ?, ?, ?, ?)", [
            ("a1", "A", "2024-01-01", "最早消息" + "x" * 250, "[]", "{}"),
            ("a2", "A", "2024-01-03", "最新消息", "[]", "{}"),
            ("b1", "B", "2024-01-02", "B消息", "[]", "{}"),
        ])
    result = TestClient(create_app(seeded)).get("/agent/threads").json()
    assert [item["threadId"] for item in result] == ["C", "A", "B"]
    item_a = next(item for item in result if item["threadId"] == "A")
    assert item_a["roundCount"] == 2
    assert item_a["firstMessage"] == "最早消息" + "x" * 196
    assert len(item_a["firstMessage"]) == 200
    assert next(item for item in result if item["threadId"] == "C")["firstMessage"] is None


def test_registered_description_tool_explains_target_shapes(seeded: Path, monkeypatch) -> None:
    observed: dict[str, str] = {}

    async def stream_function(_messages, agent_info):
        observed["description"] = next(
            tool.description for tool in agent_info.function_tools
            if tool.name == "propose_card"
        )
        yield "回答"

    monkeypatch.setattr(agent_module, "configured_model", lambda: __import__(
        "pydantic_ai.models.function", fromlist=["FunctionModel"]
    ).FunctionModel(stream_function=stream_function))
    run_agui_dispatch(seeded, "description-doc", "run-description-doc", "问")
    description = observed["description"]
    assert (
        "设定卡随故事时间变化：同一个人在不同时刻可以有不同的描述，也有出场和退场的时刻，"
        "所以改描述和在场区间都要写明是哪一刻，修改已有卡要给卡的 id。"
    ) in description
    # ~~「称谓和别名不在这里改。」~~：作者 10-06 删了称谓。~~「别名不在这里改。」~~：E 单（作者 10-15）起别名、改名、删卡都在这里提。
    assert "别名不在这里改" not in description and "称谓" not in description
    assert "改完之后的整份别名" in description and "旧名不会自动进别名" in description


def test_round_carries_its_own_focus(seeded: Path, monkeypatch) -> None:
    save_round(
        seeded,
        thread_id="focus-per-round",
        round_id="first",
        focus={"kind": "chapter", "id": "c1"},
        user_message="q1",
        context_text="",
        messages=[],
        tool_calls=[],
    )
    monkeypatch.setattr(
        agent_module,
        "configured_model",
        lambda: TestModel(call_tools=[], custom_output_text="reply"),
    )
    client = TestClient(create_app(seeded))
    response = client.post(
        "/agent/chat",
        headers={
            "content-type": "application/json",
            "x-agent-thread-id": "focus-per-round",
            "x-agent-focus": json.dumps({"kind": "chapter", "id": "c2"}),
        },
        content=json.dumps({
            "threadId": "focus-per-round",
            "runId": "focus-per-round-run",
            "messages": [{"id": "focus-per-round-message", "role": "user", "content": "q2"}],
            "tools": [],
            "context": [],
            "forwardedProps": {},
        }).encode(),
    )
    assert response.status_code == 200, response.text
    rounds = client.get("/agent/threads/focus-per-round").json()["rounds"]
    assert [(item["userMessage"], item["focus"]) for item in rounds] == [
        ("q1", {"kind": "chapter", "id": "c1"}),
        ("q2", {"kind": "chapter", "id": "c2"}),
    ]


def test_dispatch_wires_summary_generator_into_read_chapter_tool(seeded: Path, monkeypatch) -> None:
    model = TestModel(call_tools=["read_chapter"], custom_output_text="回答")
    calls: list[dict[str, str]] = []

    def wired_generator(_model):
        async def generate(**kwargs):
            calls.append(kwargs)
            return "摘要"
        return generate

    monkeypatch.setattr(model, "gen_tool_args", lambda _tool_def: {"chapter_id": "c1"})
    monkeypatch.setattr(agent_module, "configured_model", lambda: model)
    monkeypatch.setattr(agent_module, "_summary_generator", wired_generator)
    status, _stream = run_agui_dispatch(seeded, "summary-wire", "summary-wire-run", "查章节")
    assert status == 200
    assert calls and calls[0]["chapter_id"] == "c1"


def test_dispatch_invalid_description_target_is_visible_and_recorded(seeded: Path, monkeypatch) -> None:
    model = TestModel(call_tools=["propose_card"])

    def invalid_args(_tool_def):
        return {
            "action": "set_description", "id": "k1", "at": "origin",
            "description": "新描述", "exists_from": None, "exists_until": None,
            "rationale": "因为",
        }

    monkeypatch.setattr(model, "gen_tool_args", invalid_args)
    monkeypatch.setattr(agent_module, "configured_model", lambda: model)
    status, stream = run_agui_dispatch(seeded, "invalid-dispatch", "invalid-dispatch-run", "提议")
    assert status == 200
    assert "TOOL_CALL_RESULT" in stream and "RUN_FINISHED" in stream
    assert "RUN_ERROR" not in stream
    with sqlite3.connect(seeded / "collab.sqlite3") as conn:
        row = conn.execute(
            "SELECT arguments_json, result_json FROM tool_call "
            "WHERE tool_name = 'propose_card'"
        ).fetchone()
        round_row = conn.execute(
            "SELECT id FROM round WHERE thread_id = 'invalid-dispatch'"
        ).fetchone()
    assert row is not None
    assert json.loads(row[0])["action"] == "set_description"
    assert "error" not in json.loads(row[1])
    assert round_row is not None
    assert len(list_items(seeded)) == 1


def test_description_wrapper_rejects_missing_card_at_without_appending(seeded: Path) -> None:
    deps = agent_module.AgentDeps(
        work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded),
        thread_id="wrapper-missing-at", round_id="wrapper-missing-at",
    )
    result = _propose_card_description(
        cast(Any, SimpleNamespace(deps=deps)),
        {"kind": "concept", "id": "k1"}, "不应写入", "因为",
    )
    assert result["error"] == "invalid_target"
    assert "显式提供 at" in result["message"]
    assert len(deps.tool_calls) == 1
    assert len(list_items(seeded)) == 0


def test_description_wrapper_resolves_now_in_recorded_arguments(seeded: Path) -> None:
    for now_time_id, expected_at in (("t3", "t3"), (None, "origin")):
        deps = agent_module.AgentDeps(
            work=load_work(seeded), now_time_id=now_time_id, focus={}, package=str(seeded),
            thread_id=f"wrapper-now-{expected_at}", round_id=f"wrapper-now-{expected_at}",
        )
        result = _propose_card_description(
            cast(Any, SimpleNamespace(deps=deps)),
            {"kind": "concept", "id": "k1"}, "包装描述", "因为", at="now",
        )
        expected_target_at = None if expected_at == "origin" else expected_at
        assert result["item"]["target"]["at"] == expected_target_at
        assert deps.tool_calls[-1]["arguments"]["at"] == expected_at
        assert "now" not in deps.tool_calls[-1]["arguments"].values()


def test_temporal_wrappers_record_resolved_now_arguments(seeded: Path) -> None:
    deps = agent_module.AgentDeps(
        work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded),
        thread_id="temporal-wrappers", round_id="temporal-wrappers",
    )
    ctx = cast(Any, SimpleNamespace(deps=deps))
    agent_module.read_timeline_tool(ctx, at="now")
    agent_module.read_context_list_tool(ctx, "c1", at="now")
    _read_card_versions_tool(ctx, "k1", ["now"])
    existence = _propose_card_existence(
        ctx, "k1", exists_from="now", rationale="因为",
    )
    assert deps.tool_calls[-4]["arguments"]["at"] == "t3"
    assert deps.tool_calls[-3]["arguments"]["at"] == "t3"
    assert deps.tool_calls[-2]["arguments"]["version_at_ids"] == ["t3"]
    assert deps.tool_calls[-1]["arguments"]["exists_from"] == "t3"
    assert "now" not in deps.tool_calls[-4]["arguments"].values()
    assert "now" not in deps.tool_calls[-3]["arguments"].values()
    assert "now" not in deps.tool_calls[-2]["arguments"].values()
    assert "now" not in deps.tool_calls[-1]["arguments"].values()
    assert existence["item"]["payload"]["exists_from"] == "t3"

    no_now = agent_module.AgentDeps(
        work=load_work(seeded), now_time_id=None, focus={}, package=str(seeded),
        thread_id="temporal-wrappers-origin", round_id="temporal-wrappers-origin",
    )
    _propose_card_existence(
        cast(Any, SimpleNamespace(deps=no_now)), "k1", exists_from="t3", rationale="因为",
    )
    assert no_now.tool_calls[-1]["arguments"]["exists_from"] == "t3"

    origin_deps = agent_module.AgentDeps(
        work=load_work(seeded), now_time_id=None, focus={}, package=str(seeded),
        thread_id="temporal-wrappers-timeline-origin", round_id="temporal-wrappers-timeline-origin",
    )
    agent_module.read_timeline_tool(
        cast(Any, SimpleNamespace(deps=origin_deps)), at="now",
    )
    assert origin_deps.tool_calls[-1]["arguments"]["at"] == "origin"
    assert "now" not in origin_deps.tool_calls[-1]["arguments"].values()


def _appearance_deps(*, at: str | None = "t2") -> agent_module.AgentDeps:
    work = {
        "timeNodes": [
            {"id": "t1", "kind": "point", "position": 0},
            {"id": "t2", "kind": "point", "position": 1},
            {"id": "t3", "kind": "point", "position": 2},
        ],
        "concepts": [{"id": "card", "title": "目标", "aliases": []}],
        "chapters": [
            {"id": "origin", "title": "初始章", "text": "目标", "timePointId": None},
            {"id": "past", "title": "过去章", "text": "目标", "timePointId": "t1"},
            {"id": "current", "title": "当前章", "text": "目标", "timePointId": "t2"},
            {"id": "future", "title": "未来章", "text": "目标", "timePointId": "t3"},
        ],
    }
    return agent_module.AgentDeps(
        work=work, now_time_id=at, focus={}, package="unused",
        thread_id="appearances", round_id="appearances",
    )


def _appearance_ids(deps: agent_module.AgentDeps, at: str | None) -> list[str]:
    result = _read_appearances_tool(
        cast(Any, SimpleNamespace(deps=deps)), "card", at=at,
    )
    return [hit["chapter_id"] for hit in result["hits"]]


def test_read_appearances_keeps_past_and_current_for_selected_time() -> None:
    ids = _appearance_ids(_appearance_deps(), "t2")
    assert ids[:3] == ["origin", "past", "current"]


def test_read_appearances_lists_future_with_status_without_latest() -> None:
    result = _read_appearances_tool(cast(Any, SimpleNamespace(deps=_appearance_deps())), "card", at="t2")
    future = next(hit for hit in result["hits"] if hit["chapter_id"] == "future")
    assert future["status"] == "after_now"
    assert "latest" not in future
    assert all(hit["status"] in {"before_now", "after_now"} for hit in result["hits"])


def test_read_appearances_at_t3_marks_future_as_before_now() -> None:
    result = _read_appearances_tool(cast(Any, SimpleNamespace(deps=_appearance_deps())), "card", at="t3")
    assert next(hit for hit in result["hits"] if hit["chapter_id"] == "future")["status"] == "before_now"


def test_read_appearances_omitted_at_uses_and_records_current_time() -> None:
    deps = _appearance_deps()
    omitted = _appearance_ids(deps, None)
    explicit = _appearance_ids(_appearance_deps(), "t2")
    assert omitted == explicit
    assert deps.tool_calls[-1]["arguments"]["at"] == "t2"


def test_read_appearances_origin_uses_point_rank_and_only_lists_initial() -> None:
    ids = _appearance_ids(_appearance_deps(), "origin")
    assert ids == ["origin", "past", "current", "future"]


def test_read_appearances_returns_every_occurrence_in_story_time_order_and_alias_excerpt() -> None:
    deps = agent_module.AgentDeps(
        work={
            "timeNodes": [{"id": "t1", "kind": "point", "position": 0}, {"id": "t2", "kind": "point", "position": 1}],
            "concepts": [{"id": "card", "title": "北衙", "aliases": ["玄司府"]}],
            "chapters": [
                {"id": "late", "title": "后章", "text": "前" * 45 + "玄司府" + "后" * 45 + "前" * 45 + "玄司府" + "后" * 45,  "timePointId": "t2"},
                {"id": "early", "title": "前章", "text": "前" * 45 + "北衙" + "后" * 45, "timePointId": "t1"},
            ],
        }, now_time_id="t2", focus={}, package="unused", thread_id="appearances", round_id="appearances",
    )
    result = _read_appearances_tool(cast(Any, SimpleNamespace(deps=deps)), "card")
    assert [hit["chapter_id"] for hit in result["hits"]] == ["early", "late", "late"]
    assert result["hits"][0]["occurrence"] == 1
    assert result["hits"][1]["occurrence"] == 1
    assert sum(hit.get("first", False) for hit in result["hits"]) == 1
    assert sum(hit.get("latest", False) for hit in result["hits"]) == 1
    assert result["hits"][0]["first"] is True
    assert result["hits"][-1]["latest"] is True
    assert "玄司府" in result["hits"][1]["excerpt"]
    late_text = deps.work["chapters"][0]["text"]
    late_pos = result["hits"][2]["position"]
    assert result["hits"][2]["excerpt"] == late_text[late_pos - 40:late_pos + len("玄司府") + 40]


def test_semantic_search_tool_modes_and_hit_shape(monkeypatch: Any, tmp_path: Path) -> None:
    package = str(tmp_path / "book")
    deps = agent_module.AgentDeps(work={"chapters": [{"id": "c1", "text": "命中正文"}]}, now_time_id=None, focus={}, package=package, thread_id="t", round_id="r")
    async def fresh(*args: Any, **kwargs: Any) -> dict[str, Any]:
        return {"available": True, "stale": False, "hits": [{"kind": "chapter", "id": "c1", "field": "text", "score": 0.9, "excerpt": "命中正文"}]}
    monkeypatch.setattr(agent_module, "semantic_search", fresh)
    result = _semantic_search_tool(cast(Any, SimpleNamespace(deps=deps)), "命中")
    assert result["mode"] == "semantic" and result["reason"]
    assert set(result["hits"][0]) == {"chapter_id", "chapter_title", "paragraph_start", "paragraph_end", "score", "excerpt"}


def test_semantic_search_keyword_fallback_matches_search_text(monkeypatch: Any, tmp_path: Path) -> None:
    package = str(tmp_path / "book")
    deps = agent_module.AgentDeps(work={"chapters": [{"id": "c1", "text": "命中正文"}]}, now_time_id=None, focus={}, package=package, thread_id="t", round_id="r")
    async def absent(*args: Any, **kwargs: Any) -> dict[str, Any]: return {"available": False, "stale": False, "hits": []}
    monkeypatch.setattr(agent_module, "semantic_search", absent)
    result = _semantic_search_tool(cast(Any, SimpleNamespace(deps=deps)), "命中")
    direct = agent_module.search_text(deps.work, "命中", None, package=package, thread_id="t")
    assert result["mode"] == "keyword_fallback" and result["reason"]
    assert [h["chapter_id"] for h in result["hits"]] == [h["chapter_id"] for h in direct["hits"]]


def test_semantic_search_stale_uses_stale_mode(monkeypatch: Any, tmp_path: Path) -> None:
    package = str(tmp_path / "book")
    deps = agent_module.AgentDeps(work={"chapters": [{"id": "c1", "text": "命中正文"}]}, now_time_id=None, focus={}, package=package, thread_id="t", round_id="r")
    async def stale(*args: Any, **kwargs: Any) -> dict[str, Any]: return {"available": True, "stale": True, "hits": [{"kind": "chapter", "id": "c1", "field": "text", "score": 0.9, "excerpt": "命中正文"}]}
    monkeypatch.setattr(agent_module, "semantic_search", stale)
    result = _semantic_search_tool(cast(Any, SimpleNamespace(deps=deps)), "命中")
    assert result["mode"] == "stale" and "索引过期" in result["reason"]


def test_semantic_search_empty_is_unavailable(monkeypatch: Any, tmp_path: Path) -> None:
    package = str(tmp_path / "book")
    deps = agent_module.AgentDeps(work={"chapters": [{"id": "c1", "text": "命中正文"}]}, now_time_id=None, focus={}, package=package, thread_id="t", round_id="r")
    async def absent(*args: Any, **kwargs: Any) -> dict[str, Any]: return {"available": False, "stale": False, "hits": []}
    monkeypatch.setattr(agent_module, "semantic_search", absent)
    result = _semantic_search_tool(cast(Any, SimpleNamespace(deps=deps)), "")
    assert result["mode"] == "unavailable" and result["reason"] and result["hits"] == []


@pytest.mark.parametrize(
    "tool_name, hit_kind",
    [
        ("semantic", "fresh"),
        ("semantic", "stale"),
        ("semantic", "keyword_fallback"),
        ("style", "fresh"),
        ("style", "stale"),
    ],
)
def test_semantic_tools_hits_carry_chapter_title(
    monkeypatch: Any, tmp_path: Path, tool_name: str, hit_kind: str,
) -> None:
    work = {
        "chapters": [
            {"id": "c1", "title": "第一章 入司", "text": "命中正文"},
            {"id": "c2", "title": "第二章 夜行", "text": "另一段正文"},
        ],
        "concepts": [],
    }
    deps = agent_module.AgentDeps(
        work=work, now_time_id=None, focus={}, package=str(tmp_path / "book"),
        thread_id="t", round_id="r",
    )
    if hit_kind == "fresh":
        async def search(*args: Any, **kwargs: Any) -> dict[str, Any]:
            return {"available": True, "stale": False, "hits": [
                {"kind": "chapter", "id": "c1", "field": "text", "score": .9, "excerpt": "命中正文"},
            ]}
    elif hit_kind == "stale":
        async def search(*args: Any, **kwargs: Any) -> dict[str, Any]:
            return {"available": True, "stale": True, "hits": [
                {"kind": "chapter", "id": "c1", "field": "text", "score": .9, "excerpt": "旧索引中的正文"},
            ]}
    else:
        async def search(*args: Any, **kwargs: Any) -> dict[str, Any]:
            return {"available": False, "stale": False, "hits": []}

        def keyword(*args: Any, **kwargs: Any) -> dict[str, Any]:
            return {"found": True, "hits": [{"chapter_id": "c2", "paragraph": "另一段正文"}]}

        monkeypatch.setattr(agent_module, "search_text", keyword)
    monkeypatch.setattr(agent_module, "semantic_search", search)
    tool = _semantic_search_tool if tool_name == "semantic" else agent_module.find_style_examples_tool

    result = tool(cast(Any, SimpleNamespace(deps=deps)), "正文")
    assert result["hits"]
    chapter_titles = {str(chapter["id"]): chapter["title"] for chapter in work["chapters"]}
    assert all(hit["chapter_title"] == chapter_titles[hit["chapter_id"]] for hit in result["hits"])


def test_find_style_examples_keeps_only_body_paragraphs(monkeypatch: Any, tmp_path: Path) -> None:
    deps = agent_module.AgentDeps(work={"chapters": [{"id": "c1", "text": "北衙正文"}], "concepts": [{"id": "k1", "title": "北衙", "description": "设定说明"}]}, now_time_id=None, focus={}, package=str(tmp_path / "book"), thread_id="t", round_id="r")
    async def fake(*args: Any, **kwargs: Any) -> dict[str, Any]:
        return {"available": True, "stale": False, "hits": [{"kind": "concept", "id": "k1", "score": .9, "excerpt": "设定说明"}, {"kind": "chapter", "id": "c1", "field": "text", "score": .8, "excerpt": "北衙正文"}]}
    monkeypatch.setattr(agent_module, "semantic_search", fake)
    result = agent_module.find_style_examples_tool(cast(Any, SimpleNamespace(deps=deps)), "北衙")
    assert result["mode"] == "semantic"
    assert result["hits"] == [{"chapter_id": "c1", "chapter_title": "", "paragraph_start": 0, "paragraph_end": 1, "score": .8, "excerpt": "北衙正文"}]


def test_find_style_examples_filters_by_viewpoint_card(monkeypatch: Any, tmp_path: Path) -> None:
    deps = agent_module.AgentDeps(work={"chapters": [{"id": "c1", "text": "北衙正文"}, {"id": "c2", "text": "无关正文"}], "concepts": [{"id": "k1", "title": "北衙", "aliases": ["玄司府"]}]}, now_time_id=None, focus={}, package=str(tmp_path / "book"), thread_id="t", round_id="r")
    async def fake(*args: Any, **kwargs: Any) -> dict[str, Any]:
        return {"available": True, "stale": False, "hits": [{"kind": "chapter", "id": "c1", "field": "text", "score": .9, "excerpt": "北衙正文"}, {"kind": "chapter", "id": "c2", "field": "text", "score": .8, "excerpt": "无关正文"}]}
    monkeypatch.setattr(agent_module, "semantic_search", fake)
    result = agent_module.find_style_examples_tool(cast(Any, SimpleNamespace(deps=deps)), "场面", viewpoint_card_id="k1")
    assert [hit["chapter_id"] for hit in result["hits"]] == ["c1"]


def test_tools_resolve_contained_excerpt_to_exact_paragraph_and_ignore_title(monkeypatch: Any, tmp_path: Path) -> None:
    deps = agent_module.AgentDeps(work={"chapters": [{"id": "c1", "text": "甲乙丙丁\n\n乙丙"}]}, now_time_id=None, focus={}, package=str(tmp_path / "book"), thread_id="t", round_id="r")
    async def fake(*args: Any, **kwargs: Any) -> dict[str, Any]:
        return {"available": True, "stale": False, "hits": [{"kind": "chapter", "id": "c1", "field": "text", "score": .9, "excerpt": "乙丙"}, {"kind": "chapter", "id": "c1", "field": "title", "score": .8, "excerpt": "乙丙"}]}
    monkeypatch.setattr(agent_module, "semantic_search", fake)
    for tool, args in ((_semantic_search_tool, ("乙丙",)), (agent_module.find_style_examples_tool, ("乙丙",))):
        result = tool(cast(Any, SimpleNamespace(deps=deps)), *args)
        assert result["hits"] == [{"chapter_id": "c1", "chapter_title": "", "paragraph_start": 1, "paragraph_end": 2, "score": .9, "excerpt": "乙丙"}]


def test_find_style_examples_unavailable_is_empty(monkeypatch: Any, tmp_path: Path) -> None:
    deps = agent_module.AgentDeps(work={"chapters": []}, now_time_id=None, focus={}, package=str(tmp_path / "book"), thread_id="t", round_id="r")
    async def fake(*args: Any, **kwargs: Any) -> dict[str, Any]: return {"available": False, "stale": False, "reason": "未建索引", "hits": []}
    monkeypatch.setattr(agent_module, "semantic_search", fake)
    result = agent_module.find_style_examples_tool(cast(Any, SimpleNamespace(deps=deps)), "场面")
    assert result["mode"] == "unavailable" and result["hits"] == [] and result["reason"]


def test_semantic_search_tool_returns_only_chapter_paragraph_hits_and_filters_chapters(monkeypatch: Any, tmp_path: Path) -> None:
    package = str(tmp_path / "book")
    deps = agent_module.AgentDeps(work={"chapters": [{"id": "c1", "text": "甲乙\n\n命中正文"}, {"id": "c2", "text": "另一段"}]}, now_time_id=None, focus={}, package=package, thread_id="t", round_id="r")
    async def fake_semantic_search(*args: Any, **kwargs: Any) -> dict[str, Any]:
        return {"available": True, "hits": [
        {"kind": "chapter", "id": "c1", "field": "text", "score": 0.9, "excerpt": "命中正文"},
        {"kind": "concept", "id": "k1", "score": 0.8, "excerpt": "命中正文"},
        {"kind": "planNode", "id": "n1", "score": 0.7, "excerpt": "计划"},
        {"kind": "chapter", "id": "c2", "field": "text", "score": 0.6, "excerpt": "另一段"},
        ]}
    monkeypatch.setattr(agent_module, "semantic_search", fake_semantic_search)
    result = _semantic_search_tool(cast(Any, SimpleNamespace(deps=deps)), "命中", ["c1"])
    assert set(result["hits"][0]) == {"chapter_id", "chapter_title", "paragraph_start", "paragraph_end", "score", "excerpt"}
    assert result["hits"] == [{"chapter_id": "c1", "chapter_title": "", "paragraph_start": 1, "paragraph_end": 2, "score": 0.9, "excerpt": "命中正文"}]


def test_existence_wrapper_accepts_now_and_origin_but_rejects_unknown_without_appending(seeded: Path) -> None:
    deps = agent_module.AgentDeps(
        work=load_work(seeded), now_time_id=None, focus={}, package=str(seeded),
        thread_id="bad-existence", round_id="bad-existence",
    )
    ctx = cast(Any, SimpleNamespace(deps=deps))
    # 前提（E 单附带那道拦）：k1 原来就是「一开始就在、一直都在」，提 origin / forever 等于什么都没改、会被拒；先给它一个登场、退场。
    set_card_existence(str(seeded), "concept", "k1", {"existsFrom": "t1", "existsUntil": "t4"})
    before = len(list_items(seeded))
    _propose_card_existence(ctx, "k1", exists_from="now", rationale="因为")
    _propose_card_existence(ctx, "k1", exists_from="origin", rationale="因为")
    assert len(list_items(seeded)) == before + 2
    assert deps.tool_calls[-2]["arguments"]["exists_from"] == "origin"
    assert deps.tool_calls[-1]["arguments"]["exists_from"] == "origin"
    unknown_deps = agent_module.AgentDeps(
        work=load_work(seeded), now_time_id=None, focus={}, package=str(seeded),
        thread_id="bad-existence-unknown", round_id="bad-existence-unknown",
    )
    # 作者说「失败的工具调用不应该汇报到前台，静默发回让AI重新提就好了」；
    # 错误结果仍记进本轮，但失败提议不能进入变更清单。
    result = _propose_card_existence(
        cast(Any, SimpleNamespace(deps=unknown_deps)), "k1", exists_from="unknown", rationale="因为",
    )
    assert result["error"] == "invalid_target"
    assert "真实时间点" in result["message"]
    assert len(list_items(seeded)) == before + 2
    assert len(unknown_deps.tool_calls) == 1
    assert unknown_deps.tool_calls[0]["result"]["error"] == "invalid_target"


def test_time_point_rename_wrapper_returns_invalid_target_without_appending(seeded: Path) -> None:
    deps = agent_module.AgentDeps(
        work=load_work(seeded), now_time_id=None, focus={}, package=str(seeded),
        thread_id="bad-rename", round_id="bad-rename",
    )
    before = len(list_items(seeded))
    result = _time_point_rename(
        deps, "t1", rationale="漏填测试",
    )
    assert result == {
        "error": "invalid_target",
        "message": "这一次调用什么都没改，是不是漏填了",
    }
    assert len(list_items(seeded)) == before
    assert len(deps.tool_calls) == 1
    assert deps.tool_calls[0]["result"] == result


def test_propose_wrappers_only_catch_invalid_target(monkeypatch, seeded: Path) -> None:
    def value_error(*_args: Any, **_kwargs: Any) -> dict[str, Any]:
        raise ValueError("下游普通值错误")

    monkeypatch.setattr(agent_module, "propose_card_existence", value_error)
    existence_deps = agent_module.AgentDeps(
        work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded),
        thread_id="value-existence", round_id="value-existence",
    )
    with pytest.raises(ValueError, match="下游普通值错误"):
        _propose_card_existence(
            cast(Any, SimpleNamespace(deps=existence_deps)), "k1", exists_from="t3", rationale="因为",
        )
    assert existence_deps.tool_calls == []

    monkeypatch.setattr(agent_tools_module, "propose_time_point_rename", value_error)
    rename_deps = agent_module.AgentDeps(
        work=load_work(seeded), now_time_id=None, focus={}, package=str(seeded),
        thread_id="value-rename", round_id="value-rename",
    )
    with pytest.raises(ValueError, match="下游普通值错误"):
        _time_point_rename(
            rename_deps, "t1", title="改标题", rationale="因为",
        )
    assert rename_deps.tool_calls == []


def test_existence_wrapper_records_sentinel_literals_and_none_payloads(seeded: Path) -> None:
    deps = agent_module.AgentDeps(
        work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded),
        thread_id="sentinel-existence", round_id="sentinel-existence",
    )
    ctx = cast(Any, SimpleNamespace(deps=deps))
    # 前提（E 单附带那道拦）：k1 原来就是「一开始就在、一直都在」，提 origin / forever 等于什么都没改、会被拒；先给它一个登场、退场。
    set_card_existence(str(seeded), "concept", "k1", {"existsFrom": "t1", "existsUntil": "t4"})
    start = _propose_card_existence(
        ctx, "k1", exists_from="origin", rationale="因为",
    )
    end = _propose_card_existence(
        ctx, "k1", exists_until="forever", rationale="因为",
    )
    assert deps.tool_calls[-2]["arguments"]["exists_from"] == "origin"
    assert deps.tool_calls[-1]["arguments"]["exists_until"] == "forever"
    assert start["item"]["payload"] == {"exists_from": None}
    assert end["item"]["payload"] == {"exists_until": None}


def test_downstream_append_type_error_is_not_labeled_invalid_target(seeded: Path, monkeypatch) -> None:
    def boom(*_args, **_kwargs):
        raise TypeError("Object of type set is not JSON serializable")

    monkeypatch.setattr(agent_tools_module, "append_item", boom)
    deps = agent_module.AgentDeps(
        work=load_work(seeded), now_time_id=None, focus={}, package=str(seeded),
        thread_id="invalid-target", round_id="invalid-target-round",
    )
    with pytest.raises(TypeError, match="not JSON serializable") as caught:
        _propose_card_description(
            cast(Any, SimpleNamespace(deps=deps)),
            {"kind": "concept", "id": "k1"}, "新描述", "因为", at="origin",
        )
    assert "invalid_target" not in str(caught.value)
    assert deps.tool_calls == []
    assert list_items(seeded) == []


@pytest.mark.parametrize(
    ("chapter_id", "at_text", "new_title", "message"),
    [
        ("c3", "不存在的锚点", "新章", "拆分文字必须在章节正文中恰好出现一次"),
        ("c3", "雨落", "新章", "拆分位置必须在正文内部"),
        ("c3", "信是用旧年的青绫纸封的。", "   ", "新标题不能为空"),
        ("c3", "信是用旧年的青绫纸封的。", "第一章 第二章", "新章标题规范化后不稳定"),
        ("missing-chapter", "手里", "新章", "找不到章节「missing-chapter」"),
    ],
)
def test_chapter_split_tool_rejects(
    seeded: Path, chapter_id: str, at_text: str, new_title: str, message: str,
) -> None:
    deps = agent_module.AgentDeps(
        work=load_work(seeded), now_time_id=None, focus={}, package=str(seeded),
        thread_id="split-chapter-reject", round_id="split-chapter-reject-round",
    )
    result = _chapter_structure_tool(
        cast(Any, SimpleNamespace(deps=deps)), chapter_id, at_text, new_title, "不应写入",
    )
    assert result["error"] == "invalid_target"
    assert result["message"] == message
    assert list_items(seeded) == []


@pytest.mark.parametrize(
    ("beat_id", "at_text", "new_title", "message", "prepare"),
    [
        ("missing-beat", "报。", "新节拍", "找不到节拍「missing-beat」", None),
        ("b2", "沈砚", "新节拍", "节拍没有正文范围", None),
        ("b6", "火光", "新节拍", "拆分文字必须在章节正文中恰好出现一次", "duplicate"),
        ("b6", "「大人。」", "新节拍", "拆分位置必须在正文内部", None),
        ("b6", "南市方向", "新节拍", "拆分位置必须在段落开头", None),
        ("b6", "「大人。」", "   ", "新标题不能为空", "title_blank"),
    ],
)
def test_beat_split_tool_rejects(
    seeded: Path,
    beat_id: str,
    at_text: str,
    new_title: str,
    message: str,
    prepare: str | None,
) -> None:
    if prepare == "duplicate":
        with agent_tools_module.connect(seeded) as conn:
            conn.execute("UPDATE chapter SET text = text || ? WHERE id='c3'", ("\n\n火光",))
            conn.commit()
    elif prepare == "title_blank":
        with agent_tools_module.connect(seeded) as conn:
            conn.execute("UPDATE beat SET range_start=100 WHERE id='b6'")
            conn.commit()
    deps = agent_module.AgentDeps(
        work=load_work(seeded), now_time_id=None, focus={}, package=str(seeded),
        thread_id="split-beat-reject", round_id="split-beat-reject-round",
    )
    result = _beat_structure_tool(
        cast(Any, SimpleNamespace(deps=deps)), beat_id, at_text, new_title, "不应写入",
    )
    assert result["error"] == "invalid_target"
    assert result["message"] == message
    assert list_items(seeded) == []


def test_chapter_split_tool_payload(seeded: Path) -> None:
    deps = agent_module.AgentDeps(
        work=load_work(seeded), now_time_id=None, focus={}, package=str(seeded),
        thread_id="split-chapter-payload", round_id="split-chapter-payload-round",
    )
    result = _chapter_structure_tool(
        cast(Any, SimpleNamespace(deps=deps)),
        "c3", "信是用旧年的青绫纸封的。", "  第一章 第二段  ", "检查载荷",
    )
    item = result["item"]
    payload = item["payload"]
    assert set(payload) == {"chapterId", "newChapterId", "offset", "newTitle", "preview"}
    assert item["target"] == {"chapterId": "c3"}
    assert item["base"] == payload["preview"]["before"]
    assert payload["newTitle"] == "第二段"


@pytest.mark.parametrize(
    ("chapter_ids", "keep_id", "message", "prepare"),
    [
        (["c1"], "c1", "合章必须提供至少两个 ids 和 keep_id", None),
        (["c1", "c1"], "c1", "合并的对象不能重复", None),
        (["missing", "c2"], "c2", "有章不存在", None),
        (["c1", "c7"], "c1", "要合并的章必须在同一卷里", None),
        (["c1", "c3"], "c1", "要合并的必须相邻，并按先后顺序给出", None),
        (["c2", "c1"], "c1", "要合并的必须相邻，并按先后顺序给出", None),
        (["c1", "c2"], "c3", "保留的那一个必须在要合并的里面", None),
    ],
)
def test_chapter_merge_tool_rejects(
    seeded: Path, chapter_ids: list[str], keep_id: str, message: str, prepare: Any,
) -> None:
    result = _chapter_structure_tool(
        cast(Any, _proposal_deps(seeded, round_id=f"chapter-merge-{message}")), chapter_ids, keep_id, "不应写入",
    )
    assert result["error"] == "invalid_target"
    assert result["message"] == message
    assert list_items(seeded) == []


@pytest.mark.parametrize(
    ("beat_ids", "keep_id", "message", "prepare"),
    [
        ([], "b1", "合节拍必须提供至少两个 ids 和 keep_id", None),
        (["b1"], "b1", "合节拍必须提供至少两个 ids 和 keep_id", None),
        (["b1", "b1"], "b1", "合并的对象不能重复", None),
        (["missing", "b1"], "b1", "有节拍不存在", None),
        (["b1", "b3"], "b1", "要合并的节拍必须在同一章里", None),
        (["b4", "b6"], "b4", "要合并的必须相邻，并按先后顺序给出", None),
        (["b2", "b1"], "b1", "要合并的必须相邻，并按先后顺序给出", None),
        (["b1", "b2"], "b1", "每个节拍都要有正文范围", None),
        (["b4", "b5"], "b5", "节拍的正文范围必须按先后递增", "descending-range"),
        (["b4", "b5"], "b4", "合并后的范围和别的节拍重叠", "overlap"),
        (["b1", "b2"], "b3", "保留的那一个必须在要合并的里面", None),
    ],
)
def test_beat_merge_tool_rejects(
    seeded: Path, beat_ids: list[str], keep_id: str, message: str, prepare: str | None,
) -> None:
    if prepare == "reverse-range":
        with agent_tools_module.connect(seeded) as conn:
            conn.execute("UPDATE beat SET range_start=10, range_end=20 WHERE id='b1'")
            conn.execute("UPDATE beat SET range_start=0, range_end=5 WHERE id='b2'")
            conn.commit()
    elif prepare == "descending-range":
        with agent_tools_module.connect(seeded) as conn:
            conn.execute("UPDATE beat SET range_start=100, range_end=110 WHERE id='b4'")
            conn.execute("UPDATE beat SET range_start=90, range_end=95 WHERE id='b5'")
            conn.commit()
    elif prepare == "overlap":
        with agent_tools_module.connect(seeded) as conn:
            conn.execute("UPDATE beat SET range_start=0, range_end=50 WHERE id='b4'")
            conn.execute("UPDATE beat SET range_start=50, range_end=80 WHERE id='b5'")
            conn.execute("UPDATE beat SET range_start=40, range_end=60 WHERE id='b6'")
            conn.commit()
    result = _beat_structure_tool(
        cast(Any, _proposal_deps(seeded, round_id=f"beat-merge-{message}")), beat_ids, keep_id, "不应写入",
    )
    assert result["error"] == "invalid_target"
    assert result["message"] == message
    assert list_items(seeded) == []


def test_chapter_merge_tool_payload(seeded: Path) -> None:
    from backend.manuscript import save_chapter_text
    save_chapter_text(str(seeded), "c1", "𠀀第一章正文")
    result = _chapter_structure_tool(
        cast(Any, _proposal_deps(seeded, round_id="chapter-merge-payload")), ["c1", "c2"], "c2", "检查载荷",
    )
    item = result["item"]
    payload = item["payload"]
    assert set(payload) == {"chapterIds", "keepChapterId", "preview"}
    assert payload["chapterIds"] == ["c1", "c2"]
    assert payload["keepChapterId"] == "c2"
    assert item["target"] == {"chapterIds": ["c1", "c2"]}
    assert item["base"] == payload["preview"]["before"]
    assert payload["preview"]["after"]["chapters"][0]["id"] == "c2"
    c2_beat = next(beat for beat in payload["preview"]["after"]["beats"] if beat["id"] == "b3")
    assert c2_beat["rangeStart"] == utf16_len("𠀀第一章正文")


def test_beat_merge_tool_payload(seeded: Path) -> None:
    result = _beat_structure_tool(
        cast(Any, _proposal_deps(seeded, round_id="beat-merge-payload")), ["b4", "b5"], "b5", "检查载荷",
    )
    item = result["item"]
    payload = item["payload"]
    assert set(payload) == {"beatIds", "keepBeatId", "preview"}
    assert payload["beatIds"] == ["b4", "b5"]
    assert payload["keepBeatId"] == "b5"
    assert item["target"] == {"beatIds": ["b4", "b5"]}
    assert item["base"] == payload["preview"]["before"]


def test_chapter_merge_response_equals_preview(seeded: Path) -> None:
    result = _chapter_structure_tool(
        cast(Any, _proposal_deps(seeded, round_id="chapter-merge-response")), ["c1", "c2"], "c2", "比对写入口",
    )
    payload = result["item"]["payload"]
    response = TestClient(create_app(seeded)).post(
        "/chapters/merge", json={"chapterIds": payload["chapterIds"], "keepChapterId": payload["keepChapterId"]},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["before"] == payload["preview"]["before"]
    assert body["after"] == payload["preview"]["after"]


def test_beat_merge_response_equals_preview(seeded: Path) -> None:
    result = _beat_structure_tool(
        cast(Any, _proposal_deps(seeded, round_id="beat-merge-response")), ["b4", "b5"], "b5", "比对写入口",
    )
    payload = result["item"]["payload"]
    response = TestClient(create_app(seeded)).post(
        "/beats/merge", json={"beatIds": payload["beatIds"], "keepBeatId": payload["keepBeatId"]},
    )
    assert response.status_code == 200
    body = response.json()
    assert body["before"] == payload["preview"]["before"]
    assert body["after"] == payload["preview"]["after"]


@pytest.mark.parametrize("kind,ids,keep,write_path,body_keys", [
    ("chapter.merge", ["c1", "c2"], "c2", "/chapters/merge", ("chapterIds", "keepChapterId")),
    ("beat.merge", ["b4", "b5"], "b5", "/beats/merge", ("beatIds", "keepBeatId")),
])
def test_merge_tool_proposal_adopts_with_written_structure(
    seeded: Path, kind: str, ids: list[str], keep: str, write_path: str, body_keys: tuple[str, str],
) -> None:
    if kind == "chapter.merge":
        result = _chapter_structure_tool(cast(Any, _proposal_deps(seeded, round_id="merge-adopt-chapter")), ids, keep, "整路采纳")
    else:
        result = _beat_structure_tool(cast(Any, _proposal_deps(seeded, round_id="merge-adopt-beat")), ids, keep, "整路采纳")
    item = result["item"]
    client = TestClient(create_app(seeded))
    write = client.post(write_path, json={body_keys[0]: ids, body_keys[1]: keep})
    assert write.status_code == 200, write.json()
    application = {
        "kind": "chapterMerge" if kind == "chapter.merge" else "beatMerge",
        "chapterIds" if kind == "chapter.merge" else "beatIds": ids,
        "keepChapterId" if kind == "chapter.merge" else "keepBeatId": keep,
        "before": write.json()["before"],
        "after": write.json()["after"],
    }
    response = client.patch(
        f"/change-items/{item['id']}/status", json={"status": "adopted", "application": application},
    )
    assert response.status_code == 200, response.json()
    assert response.json()["status"] == "adopted"


def test_beat_split_tool_payload(seeded: Path) -> None:
    with agent_tools_module.connect(seeded) as conn:
        conn.execute("UPDATE chapter SET text=? WHERE id='c2'", ("𠀀甲乙\n丙丁",))
        conn.execute("UPDATE beat SET range_start=0, range_end=7 WHERE id='b3'")
        conn.commit()
    deps = agent_module.AgentDeps(
        work=load_work(seeded), now_time_id=None, focus={}, package=str(seeded),
        thread_id="split-beat-payload", round_id="split-beat-payload-round",
    )
    result = _beat_structure_tool(
        cast(Any, SimpleNamespace(deps=deps)), "b3", "丙丁", "  后半  ", "检查载荷",
    )
    item = result["item"]
    payload = item["payload"]
    assert set(payload) == {"beatId", "newBeatId", "offset", "newTitle", "preview"}
    assert item["target"] == {"beatId": "b3"}
    assert item["base"] == payload["preview"]["before"]
    assert payload["offset"] == 5
    assert payload["newTitle"] == "后半"


def test_split_proposal_preview_matches_the_real_chapter_split_write(seeded: Path) -> None:
    deps = agent_module.AgentDeps(
        work=load_work(seeded), now_time_id=None, focus={}, package=str(seeded),
        thread_id="split-chapter-preview", round_id="split-chapter-round",
    )
    result = _chapter_structure_tool(
        cast(Any, SimpleNamespace(deps=deps)),
        "c3", "信是用旧年的青绫纸封的。", "第二段", "按段拆章",
    )
    payload = result["item"]["payload"]
    assert payload["offset"] == utf16_len("雨落到第三更才停。沈砚站在巡夜司廊下，手里那封未拆的信已经被潮气浸透一角。\n\n")

    written = split_chapter(
        str(seeded), "c3", payload["offset"], payload["newChapterId"], payload["newTitle"]
    )
    assert written["before"] == payload["preview"]["before"]
    assert written["after"] == payload["preview"]["after"]
    assert deps.tool_calls[0]["name"] == "propose_chapter_structure"


def test_split_proposal_preview_matches_the_real_beat_split_write(seeded: Path) -> None:
    deps = agent_module.AgentDeps(
        work=load_work(seeded), now_time_id=None, focus={}, package=str(seeded),
        thread_id="split-beat-preview", round_id="split-beat-round",
    )
    result = _beat_structure_tool(
        cast(Any, SimpleNamespace(deps=deps)),
        "b6", "「报。」", "收束", "按段拆节拍",
    )
    payload = result["item"]["payload"]
    assert payload["offset"] == utf16_len(
        "雨落到第三更才停。沈砚站在巡夜司廊下，手里那封未拆的信已经被潮气浸透一角。\n\n"
        "信是用旧年的青绫纸封的。这种纸只在北衙内库里有，外面仿得再像，浆色也对不上。他本不该认得，可三年前他在北衙抄档时摸过同样的一批。\n\n"
        "「大人。」值夜的伍长把灯笼又举高了一寸，「南市方向有火光。按旧例，该报火班，不该报我们。」\n\n"
    )

    written = split_beat(
        str(seeded), "b6", payload["offset"], payload["newBeatId"], payload["newTitle"]
    )
    assert written["before"] == payload["preview"]["before"]
    assert written["after"] == payload["preview"]["after"]
    assert deps.tool_calls[0]["name"] == "propose_beat_structure"


def test_split_proposal_uses_utf16_offsets_and_rejects_crossing_beat(seeded: Path) -> None:
    with agent_tools_module.connect(seeded) as conn:
        conn.execute("UPDATE chapter SET text=? WHERE id='c2'", ("𠀀甲乙\n丙丁",))
        conn.execute("UPDATE beat SET range_start=NULL, range_end=NULL WHERE id='b3'")
        conn.commit()

    deps = agent_module.AgentDeps(
        work=load_work(seeded), now_time_id=None, focus={}, package=str(seeded),
        thread_id="split-utf16", round_id="split-utf16-round",
    )
    result = _chapter_structure_tool(
        cast(Any, SimpleNamespace(deps=deps)), "c2", "乙", "后半章", "验证 UTF-16",
    )
    assert result["item"]["payload"]["offset"] == 3

    invalid_deps = agent_module.AgentDeps(
        work=load_work(seeded), now_time_id=None, focus={}, package=str(seeded),
        thread_id="split-invalid", round_id="split-invalid-round",
    )
    invalid = _chapter_structure_tool(
        cast(Any, SimpleNamespace(deps=invalid_deps)), "c3", "手里", "不应写入", "跨节拍",
    )
    assert invalid["error"] == "invalid_target"
    assert list_items(seeded) == [result["item"]]
    assert invalid_deps.tool_calls == [{
        "name": "propose_chapter_structure",
        "arguments": {
            "action": "split", "ids": ["c3"], "split_at_text": "手里", "new_title": "不应写入", "keep_id": None, "rationale": "跨节拍",
        },
        "result": invalid,
    }]

    with agent_tools_module.connect(seeded) as conn:
        conn.execute(
            "UPDATE chapter SET text = text || ? WHERE id='c3'",
            ("\n\n信是用旧年的青绫纸封的。",),
        )
        conn.commit()
    duplicate_deps = agent_module.AgentDeps(
        work=load_work(seeded), now_time_id=None, focus={}, package=str(seeded),
        thread_id="split-duplicate", round_id="split-duplicate-round",
    )
    duplicate = _chapter_structure_tool(
        cast(Any, SimpleNamespace(deps=duplicate_deps)),
        "c3", "信是用旧年的青绫纸封的。", "不应写入", "重复锚点",
    )
    assert duplicate["error"] == "invalid_target"
    assert list_items(seeded) == [result["item"]]


def test_registered_propose_tool_does_not_change_work(seeded: Path) -> None:
    from backend.storage import load_work

    before = load_work(seeded)
    deps = agent_module.AgentDeps(
        work=before, now_time_id="t1", focus={}, package=str(seeded),
        thread_id="propose-no-write", round_id="round-no-write",
    )
    result = agent_module.propose_text_change_tool(
        cast(Any, SimpleNamespace(deps=deps)), "c1", "replace_exact", "巡夜改", "测试提议", exact_text="沈砚"
    )
    assert result["message"] == "已记入清单第 1 条"

    after = load_work(seeded)
    assert after["revision"] == before["revision"], "注册后的 propose 工具不能 bump 作品 revision"
    assert after == before, "注册后的 propose 工具不能改动作品任何内容"


def test_short_chapter_text_proposal_is_not_rejected_by_word_count(
    seeded: Path,
) -> None:
    deps = agent_module.AgentDeps(
        work=load_work(seeded), now_time_id="t1", focus={}, package=str(seeded),
        thread_id="short-proposal", round_id="short-proposal",
    )
    result = agent_module.propose_text_change_tool(
        cast(Any, SimpleNamespace(deps=deps)),
        "c1", "replace_exact", "改", "篇幅是提示，不是硬校验", exact_text="沈砚",
    )
    assert result.get("error") is None
    assert result["item"]["payload"]["text"] == "改"


def _registered_tool_calls() -> dict[str, tuple[Any, dict[str, Any]]]:
    return {
        "offer_directions": (agent_module.offer_directions_tool, {"directions": [
            {"id": "a", "title": "方向一", "note": "说明一"},
            {"id": "b", "title": "方向二", "note": "说明二"},
        ]}),
        # 照作者的话采纳 / 拒绝（作者 10-11）：一条找不到的，回「找不到这一条提议」、照样落表一次。
        "decide_proposals": (agent_module.decide_proposals_tool, {"decisions": [{"item_id": "missing", "decision": "reject"}]}),
        "search_manuscript": (agent_module.search_manuscript_tool, {"query": "夜", "mode": "keyword", "chapter_ids": None, "limit": 8}),
        "list_chapters": (agent_module.list_chapters_tool, {"volume_id": None, "offset": 0, "limit": 3}),
        "list_story_lines": (agent_module.list_story_lines_tool, {}),
        "list_card_categories": (agent_module.list_card_categories_tool, {}),
        "propose_outline": (agent_module.propose_outline_tool, {"scope": "chapter", "id": "c1", "outline": "新章纲", "rationale": "r"}),
        "propose_story_line": (agent_module.propose_story_line_tool, {"action": "rename", "id": "l1", "title": "新主线", "color": None, "after_id": None, "rationale": "r"}),
        "propose_card_category": (agent_module.propose_card_category_tool, {"action": "add", "kind": "concept", "id": None, "name": "门派", "after_id": None, "rationale": "r", "description": None, "template": None, "fields": None}),
        "propose_volume": (agent_module.propose_volume_tool, {"action": "rename", "id": "v1", "title": "新卷名", "outline": None, "after_id": None, "rationale": "r"}),
        "find_style_examples": (agent_module.find_style_examples_tool, {"query": "夜", "limit": 3}),
        "read_chapter": (agent_module.read_chapter_tool, {"chapter_id": "c1"}),
        "read_card": (agent_module.read_card_tool, {"id": "k1", "at": "t1", "include": ["current"], "version_at_ids": None}),
        "read_plan_node": (agent_module.read_plan_node_tool, {"title_or_id": "n1"}),
        "read_material": (agent_module.read_material_tool, {"title_or_id": "m1"}),
        "read_note": (agent_module.read_note_tool, {"title_or_id": None}),
        "read_context_list": (agent_module.read_context_list_tool, {"chapter_id": "c1"}),
        "read_writing_rules": (agent_module.read_writing_rules_tool, {"at": None}),
        "read_skill": (agent_module.read_skill_tool, {"skill": "写作守则", "path": None}),
        "check_draft": (agent_module.check_draft_tool, {"chapter_id": "c1", "draft_text": "草稿", "at": None, "card_ids": None}),
        "propose_text_change": (agent_module.propose_text_change_tool, {
            "chapter_id": "c1", "action": "replace_exact", "new_text": "改", "rationale": "r", "exact_text": "巡夜",
        }),
        "propose_plan_node": (agent_module.propose_plan_node_tool, {
            "action": "edit_body", "id": "n1", "line_id": None, "parent_id": None, "after_id": None,
            "title": None, "body": "改", "rationale": "r",
        }),
        "propose_text_ref": (agent_module.propose_text_ref_tool, {
            "action": "add", "node_id": "n6", "ref_id": None, "from_chapter_id": "c1", "from_beat_id": None,
            "to_chapter_id": "c1", "to_beat_id": None, "time_point_id": None, "rationale": "r",
        }),
        "read_timeline": (agent_module.read_timeline_tool, {}),
        "propose_time_point": (agent_module.propose_time_point_tool, {
            "action": "edit", "id": "t1", "parent_id": "sf2", "after_id": None,
            "title": "入司夜改", "description": "说明", "rationale": "r",
        }),
        "propose_card": (agent_module.propose_card_tool, {
            "action": "set_existence", "id": "k1", "at": "t1", "description": None,
            "exists_from": "origin", "exists_until": "t4", "rationale": "r",
        }),
        "propose_relation": (agent_module.propose_relation_tool, {
            "action": "remove", "id": "rel1", "a_id": None, "b_id": None,
            "value": None, "card_type": None, "description": None, "directed": None, "rationale": "r",
        }),
        "propose_writing_rule": (agent_module.propose_writing_rule_tool, {"text": "守则", "rationale": "r"}),
        # 改书名（F 单，10-15）。
        "propose_work_title": (agent_module.propose_work_title_tool, {"title": "夜巡录", "rationale": "r"}),
        "propose_material": (agent_module.propose_material_tool, {"action": "edit", "id": "m1", "title": None, "body": "改", "use_when": None, "after_id": None, "rationale": "r"}),
        # 笔记、笔记文件夹（G 单，10-15）：样例书里没有笔记，提一条新的。
        "propose_note": (agent_module.propose_note_tool, {"action": "add", "id": None, "body": "想法", "folder_id": None, "title": None, "parent_id": None, "rationale": "r"}),
        "propose_chapter": (agent_module.propose_chapter_tool, {"action": "rename", "id": "c1", "volume_id": None, "after_id": None, "title": "新章名", "text": None, "outline": None, "rationale": "r"}),
        "propose_chapter_structure": (agent_module.propose_chapter_structure_tool, {"action": "merge", "ids": ["c1", "c2"], "split_at_text": None, "new_title": None, "keep_id": "c2", "rationale": "r"}),
        # move 只收没定范围的节拍（b1 有范围、b2 没有），见 test_beat_move_ranged.py。
        "propose_beat": (agent_module.propose_beat_tool, {"action": "move", "id": "b2", "chapter_id": None, "after_id": None, "title": None, "range_text": None, "color": None, "tail_following": None, "rationale": "r"}),
        "propose_beat_structure": (agent_module.propose_beat_structure_tool, {"action": "merge", "ids": ["b4", "b5"], "split_at_text": None, "new_title": None, "keep_id": "b5", "rationale": "r"}),
    }


@pytest.mark.anyio
async def test_chapter_summary_generator_uses_current_round_model_and_title(monkeypatch) -> None:
    seen: dict[str, Any] = {}
    model = object()

    async def fake_generate(**kwargs: Any) -> str:
        seen.update(kwargs)
        return "摘要"

    monkeypatch.setattr(agent_module, "generate_chapter_summary", fake_generate)
    result = await agent_module._summary_generator(model)(
        chapter_id="c1", chapter_title="入司", chapter_text="正文",
    )
    assert result == "摘要"
    assert seen == {"chapter_id": "c1", "chapter_title": "入司", "chapter_text": "正文", "model": model}


def test_t7_r2_registers_merged_tools_and_removes_old_names() -> None:
    class Registry:
        def __init__(self) -> None:
            self.names: list[str] = []
        def tool(self, _function: Any, *, name: str, sequential: bool = False, **_: Any) -> None:
            self.names.append(name)

    registry = Registry()
    agent_module._register_tools(registry)
    assert {"propose_plan_node", "propose_card", "propose_text_change", "propose_chapter", "propose_chapter_structure", "propose_beat", "propose_beat_structure", "read_card", "search_manuscript"} <= set(registry.names)
    assert not ({"propose_plan_node_add", "propose_plan_node_move", "propose_plan_node_remove", "propose_description_change", "propose_card_existence", "propose_chapter_add", "propose_chapter_rename", "propose_chapter_move", "propose_chapter_remove", "propose_chapter_split", "propose_chapter_merge", "propose_beat_add", "propose_beat_move", "propose_beat_range", "propose_beat_remove", "propose_beat_split", "propose_beat_merge", "read_setting_card", "read_card_versions", "read_appearances", "read_aliases_terms", "search_text", "semantic_search"} & set(registry.names))


def test_t7_text_change_action_preserves_legacy_target_fields(seeded: Path) -> None:
    deps = agent_module.AgentDeps(work=load_work(seeded), now_time_id=None, focus={}, package=str(seeded), thread_id="t7-text", round_id="t7-text")
    context = cast(Any, SimpleNamespace(deps=deps))
    cases: list[tuple[str, dict[str, int | str], str | None]] = [
        ("insert_after", {"after_paragraph": 0, "head": ""}, None),
        ("replace_range", {"from_paragraph": 1, "to_paragraph": 1, "head": "沈砚入司的那个晚上没有月"}, None),
        ("delete_range", {"from_paragraph": 1, "to_paragraph": 1, "head": "沈砚入司的那个晚上没有月"}, None),
        ("replace_exact", {"head": "沈砚"}, "沈砚"),
    ]
    for action, params, exact_text in cases:
        result = agent_module.propose_text_change_tool(
            context, "c1", action, "新文", "理由", exact_text=exact_text, **cast(dict[str, Any], params),
        )
        assert "item" in result, result
        assert result["item"]["kind"] in {"text.insert", "text.replace"}
        target = result["item"]["target"]
        if action == "insert_after":
            assert {"after_paragraph", "head"} <= set(target)
        elif action == "replace_range":
            assert {"replace_from", "replace_to", "head"} <= set(target)
        elif action == "delete_range":
            assert {"delete_from", "delete_to", "head"} <= set(target)
        else:
            assert set(target) == {"chapter_id", "anchor"}


def test_t7_r1_registers_merged_tools_and_removes_old_names() -> None:
    class Registry:
        def __init__(self) -> None:
            self.names: list[str] = []
        def tool(self, _function: Any, *, name: str, sequential: bool = False, **_: Any) -> None:
            self.names.append(name)

    registry = Registry()
    agent_module._register_tools(registry)
    assert {"propose_material", "propose_relation", "propose_time_point"} <= set(registry.names)
    assert not ({
        "propose_material_add", "propose_material_edit",
        "propose_relation_add", "propose_relation_remove",
        "propose_time_point_add", "propose_time_point_move",
        "propose_time_point_rename", "propose_time_point_remove",
    } & set(registry.names))


@pytest.mark.parametrize(
    ("function_name", "action", "arguments", "message_fragment"),
    [
        ("propose_material_tool", "bogus", {"id": None, "title": None, "body": None, "use_when": None, "after_id": None}, "参考资料 action"),
        ("propose_relation_tool", "bogus", {"id": None, "a_id": None, "b_id": None, "value": None, "card_type": None, "description": None, "directed": None}, "关系 action"),
        ("propose_time_point_tool", "bogus", {"id": None, "parent_id": None, "after_id": None, "title": None, "description": None}, "时刻 action"),
        ("propose_plan_node_tool", "bogus", {"id": None, "line_id": None, "parent_id": None, "after_id": None, "title": None, "body": None}, "计划节点 action"),
        ("propose_card_tool", "bogus", {"id": "k1", "at": "t1", "description": None, "exists_from": "unchanged", "exists_until": "unchanged", "title": None, "card_type": None}, "卡片 action"),
        ("propose_text_change_tool", "bogus", {"chapter_id": "c1", "new_text": "新文", "after_paragraph": None, "from_paragraph": None, "to_paragraph": None, "head": None, "exact_text": None}, "正文 action"),
        ("propose_chapter_tool", "bogus", {"id": None, "volume_id": None, "after_id": None, "title": None, "text": None, "outline": None}, "章 action"),
        ("propose_chapter_structure_tool", "bogus", {"ids": [], "split_at_text": None, "new_title": None, "keep_id": None}, "章结构 action"),
        ("propose_beat_tool", "bogus", {"id": None, "chapter_id": None, "after_id": None, "title": None, "range_text": None, "color": None, "tail_following": None}, "节拍 action"),
        ("propose_beat_structure_tool", "bogus", {"ids": [], "split_at_text": None, "new_title": None, "keep_id": None}, "节拍结构 action"),
    ],
)
def test_t7_merged_tools_reject_unknown_actions(
    seeded: Path, function_name: str, action: str, arguments: dict[str, Any], message_fragment: str,
) -> None:
    deps = agent_module.AgentDeps(
        work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded),
        thread_id="t7-invalid-action", round_id="t7-invalid-action",
    )
    function = getattr(agent_module, function_name)
    result = function(cast(Any, SimpleNamespace(deps=deps)), action=action, rationale="r", **arguments)
    assert result["error"] == "invalid_target"
    assert message_fragment in result["message"]
    assert deps.tool_calls[-1]["name"] in {"propose_material", "propose_relation", "propose_time_point", "propose_plan_node", "propose_card", "propose_text_change", "propose_chapter", "propose_chapter_structure", "propose_beat", "propose_beat_structure"}
    assert len(deps.tool_calls) == 1


def test_t7_card_add_requires_a_title(seeded: Path) -> None:
    deps = agent_module.AgentDeps(work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded), thread_id="card-add-required", round_id="card-add-required")
    result = _propose_card_add(cast(Any, SimpleNamespace(deps=deps)), title=None, card_type="人物")
    assert result["error"] == "invalid_target"
    assert "新建设定卡必须提供 title" in result["message"]
    assert len(list_items(seeded)) == 0


@pytest.mark.parametrize("card_type", [None, "", "  "])
def test_t7_card_add_without_a_category_is_uncategorized(seeded: Path, card_type: str | None) -> None:
    """~~「新建设定卡必须提供 card_type」~~：作者 10-06 定的第 4 条——分类可以空着（未分类）。不填、空串、只有空白都记成空串。"""
    deps = agent_module.AgentDeps(work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded), thread_id="card-add-untyped", round_id="card-add-untyped")
    result = _propose_card_add(cast(Any, SimpleNamespace(deps=deps)), title="新人物", card_type=card_type)
    assert result["item"]["kind"] == "card.add"
    assert result["item"]["payload"]["type"] == ""


def test_t7_card_add_proposal_keeps_free_type_and_initial_fields(seeded: Path) -> None:
    deps = agent_module.AgentDeps(work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded), thread_id="card-add", round_id="card-add")
    result = _propose_card_add(cast(Any, SimpleNamespace(deps=deps)), title="新地点", card_type="地点", description="初始说明", exists_from="t1", exists_until="t4")
    assert result["item"]["kind"] == "card.add"
    assert result["item"]["payload"] == {"id": result["item"]["target"]["id"], "title": "新地点", "type": "地点", "description": "初始说明", "exists_from": "t1", "exists_until": "t4"}
    assert set(result["item"]["payload"]) == {"id", "title", "type", "description", "exists_from", "exists_until"}
    assert result["item"]["target"]["kind"] == "concept"
    merged, view = agent_tools_module._merged_work(load_work(seeded), str(seeded), "card-add")
    assert view["applied"] and merged["concepts"][-1]["title"] == "新地点"
    assert merged["concepts"][-1]["type"] == "地点"
    assert merged["concepts"][-1]["description"] == "初始说明"
    assert merged["concepts"][-1]["existsFrom"] == "t1"
    assert merged["concepts"][-1]["existsUntil"] == "t4"


def _proposal_payload_contract() -> dict[str, Any]:
    return json.loads((REPO_ROOT / "contracts/proposal-payloads.json").read_text(encoding="utf-8"))


def _all_proposal_items(
    seeded: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> tuple[dict[str, Any], dict[str, dict[str, Any]]]:
    config_home = tmp_path / "isolated-config"
    config_home.mkdir()
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(config_home))
    result = e2e_fixture.create_all_kinds_fixture(seeded)
    items = {item["kind"]: item for item in result["items"]}
    return _proposal_payload_contract(), items


def test_proposal_payload_contract_matches_all_backend_kinds(
    seeded: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    contract, items = _all_proposal_items(seeded, tmp_path, monkeypatch)
    # ~~47~~：10-15 G 单加了笔记、笔记文件夹那八类（note.*）；~~55~~：10-15 D 单加了设定卡分类那五类（card_category.*）；
    # ~~60~~：H 单加了 material.move / material.remove / beat.fields / time.folder.add / time.folder.dissolve；~~65~~：E 单加了删概念卡（card.remove）；
    # ~~66~~：F 单加了 writing.rule.edit / writing.rule.remove / work.title。
    assert len(contract["kinds"]) == 69
    assert set(contract["kinds"]) == set(items)
    application_contract = json.loads((REPO_ROOT / "contracts/change-applications.json").read_text(encoding="utf-8"))
    application_proposals = {
        value["proposalKind"]
        for value in application_contract["kinds"].values()
        if value["proposalKind"] is not None
    }
    assert application_proposals <= set(contract["kinds"])
    for kind, shape in contract["kinds"].items():
        if shape["omittable"]:
            assert set(items[kind]["payload"]) <= set(shape["always"]) | set(shape["omittable"])
        else:
            assert set(items[kind]["payload"]) == set(shape["always"])


def test_proposal_payload_contract_nullable_keys_are_present_as_none(
    seeded: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    contract, items = _all_proposal_items(seeded, tmp_path, monkeypatch)
    assert items["card.add"]["payload"]["exists_from"] is None
    assert items["card.add"]["payload"]["exists_until"] is None
    for kind, shape in contract["kinds"].items():
        payload = items[kind]["payload"]
        for key in shape["nullable"]:
            assert key in payload
    assert contract["kinds"]["card.add"]["nullable"] == ["exists_from", "exists_until"]


def test_card_existence_contract_declares_omittable_bounds(seeded: Path) -> None:
    deps = agent_module.AgentDeps(work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded), thread_id="proposal-shape-contract", round_id="proposal-shape-contract")
    result = _propose_card_existence(cast(Any, SimpleNamespace(deps=deps)), "k1", exists_from="t1")
    assert result["item"]["kind"] == "card.existence"
    shape = _proposal_payload_contract()["kinds"]["card.existence"]
    assert shape["always"] == []
    assert shape["omittable"] == ["exists_from", "exists_until"]


def test_card_existence_payload_omits_unmodified_bounds(seeded: Path) -> None:
    for kwargs, expected in [
        ({"exists_from": "t1"}, {"exists_from"}),
        ({"exists_until": "t4"}, {"exists_until"}),
    ]:
        deps = agent_module.AgentDeps(work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded), thread_id="proposal-shape", round_id="proposal-shape")
        payload = _propose_card_existence(cast(Any, SimpleNamespace(deps=deps)), "k1", **kwargs)["item"]["payload"]
        assert set(payload) == expected


@pytest.mark.parametrize(
    ("exists_from", "exists_until", "expected_from", "expected_until"),
    [
        ("origin", "t4", None, "t4"),
        ("t1", "forever", "t1", None),
    ],
    ids=["origin-is-none", "forever-is-none"],
)
def test_t7_card_add_normalizes_open_existence_bounds(
    seeded: Path,
    exists_from: str,
    exists_until: str,
    expected_from: str | None,
    expected_until: str | None,
) -> None:
    deps = agent_module.AgentDeps(work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded), thread_id="t7-card-add-existence", round_id="t7-card-add-existence")
    result = _propose_card_add(cast(Any, SimpleNamespace(deps=deps)), exists_from=exists_from, exists_until=exists_until)
    payload = result["item"]["payload"]
    assert payload["exists_from"] == expected_from
    assert payload["exists_until"] == expected_until


@pytest.mark.parametrize(
    ("exists_from", "exists_until", "expected"),
    [
        (None, "unchanged", "新建设定卡没有旧值"),
        ("forever", None, '起点要清掉请写 "origin"'),
        (None, "origin", '终点要清掉请写 "forever"'),
    ],
    ids=["unchanged", "forever-at-start", "origin-at-end"],
)
def test_t7_card_add_rejects_invalid_existence_aliases(
    seeded: Path,
    exists_from: str | None,
    exists_until: str | None,
    expected: str,
) -> None:
    deps = agent_module.AgentDeps(work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded), thread_id="t7-card-add-existence", round_id="t7-card-add-existence")
    result = _propose_card_add(cast(Any, SimpleNamespace(deps=deps)), exists_from=exists_from, exists_until=exists_until)
    assert result["error"] == "invalid_target"
    assert expected in result["message"]
    assert not list_items(seeded)


def test_t7_card_existence_keeps_omitting_unmodified_bounds(seeded: Path) -> None:
    deps = agent_module.AgentDeps(work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded), thread_id="t7-card-existence-shape", round_id="t7-card-existence-shape")
    result = _propose_card_existence(cast(Any, SimpleNamespace(deps=deps)), "k1", exists_from="t1")
    assert set(result["item"]["payload"]) == {"exists_from"}


def test_t7_card_add_retraction_does_not_remove_other_cards(seeded: Path) -> None:
    deps = agent_module.AgentDeps(work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded), thread_id="card-retract", round_id="card-retract")
    result = _propose_card_add(cast(Any, SimpleNamespace(deps=deps)), title="待撤回人物", card_type="人物")
    item = result["item"]
    before = {card["id"] for card in load_work(seeded)["concepts"]}
    merged, _ = agent_tools_module._merged_work(load_work(seeded), str(seeded), "card-retract")
    added_id = merged["concepts"][-1]["id"]
    assert added_id not in before
    assert before <= {card["id"] for card in merged["concepts"]}
    assert item["kind"] == "card.add"


@pytest.mark.parametrize("function_name, arguments, message", [
    ("propose_chapter_tool", {"action": "rename", "id": None, "volume_id": None, "after_id": None, "title": "新章", "text": None, "outline": None}, "改名章节必须提供 id"),
    ("propose_chapter_tool", {"action": "move", "id": None, "volume_id": None, "after_id": None, "title": None, "text": None, "outline": None}, "移动章节必须提供 id"),
    ("propose_chapter_tool", {"action": "remove", "id": None, "volume_id": None, "after_id": None, "title": None, "text": None, "outline": None}, "删除章节必须提供 id"),
    ("propose_beat_tool", {"action": "move", "id": None, "chapter_id": None, "after_id": None, "title": None, "range_text": None, "color": None, "tail_following": None}, "移动节拍必须提供 id"),
    ("propose_beat_tool", {"action": "set_range", "id": None, "chapter_id": None, "after_id": None, "title": None, "range_text": "范围", "color": None, "tail_following": None}, "修改节拍范围必须提供 id"),
    ("propose_beat_tool", {"action": "remove", "id": None, "chapter_id": None, "after_id": None, "title": None, "range_text": None, "color": None, "tail_following": None}, "删除节拍必须提供 id"),
])
def test_t7_r3_missing_id_messages_are_distinguishable(seeded: Path, function_name: str, arguments: dict[str, Any], message: str) -> None:
    deps = agent_module.AgentDeps(work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded), thread_id="t7-r3-missing", round_id="t7-r3-missing")
    result = getattr(agent_module, function_name)(cast(Any, SimpleNamespace(deps=deps)), rationale="r", **arguments)
    assert result["error"] == "invalid_target"
    assert result["message"] == message


def test_t7_chapter_and_beat_merged_actions_keep_distinct_kinds(seeded: Path) -> None:
    deps = agent_module.AgentDeps(work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded), thread_id="t7-r3-kinds", round_id="t7-r3-kinds")
    context = cast(Any, SimpleNamespace(deps=deps))
    renamed = agent_module.propose_chapter_tool(context, "rename", id="c1", volume_id=None, after_id=None, title="新章名", text=None, outline=None, rationale="r")
    from backend.manuscript import save_chapter_text
    save_chapter_text(str(seeded), "c1", "甲段一\n乙段二\n丙段三")
    assert TestClient(create_app(seeded)).patch("/beats/b1", json={"range": None}).status_code == 200
    ranged = agent_module.propose_beat_tool(context, "set_range", id="b1", chapter_id=None, after_id=None, title=None, range_text="乙段二", color=None, tail_following=None, rationale="r")
    assert renamed["item"]["kind"] == "chapter.rename"
    assert renamed["item"]["target"] == {"chapterId": "c1"}
    assert renamed["item"]["payload"]["title"] == "新章名"
    assert ranged["item"]["kind"] == "beat.range"


@pytest.mark.parametrize("included", ["current", "versions", "appearances", "aliases_terms"])
def test_t7_read_card_returns_exactly_the_requested_section(seeded: Path, included: str) -> None:
    deps = agent_module.AgentDeps(work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded), thread_id="t7-r3-read", round_id="t7-r3-read")
    context = cast(Any, SimpleNamespace(deps=deps))
    result = agent_module.read_card_tool(context, "k1", "t3", [included], None)
    if included == "current":
        assert result["found"] is True
        assert "versions" not in result and "appearances" not in result and "aliases_terms" not in result
    elif included == "versions":
        assert isinstance(result["versions"], list)
    elif included == "appearances":
        assert {"found", "card_id", "hits"} <= set(result["appearances"])
    else:
        assert isinstance(result["aliases_terms"], list)


def test_t7_read_card_rejects_unknown_include_with_message(seeded: Path) -> None:
    deps = agent_module.AgentDeps(work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded), thread_id="t7-r3-read-invalid", round_id="t7-r3-read-invalid")
    result = agent_module.read_card_tool(cast(Any, SimpleNamespace(deps=deps)), "k1", "t3", ["current", "outline"], None)
    assert result == {
        "error": "invalid_target",
        "message": "read_card include 只能包含 current、versions、appearances、aliases_terms",
    }


def test_t7_read_card_default_include_is_current_only(seeded: Path) -> None:
    deps = agent_module.AgentDeps(work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded), thread_id="t7-r3-read-default", round_id="t7-r3-read-default")
    context = cast(Any, SimpleNamespace(deps=deps))
    omitted = agent_module.read_card_tool(context, "k1", "t3", None, None)
    explicit = agent_module.read_card_tool(context, "k1", "t3", ["current"], None)
    assert omitted == explicit
    assert omitted["found"] is True
    assert "versions" not in omitted and "appearances" not in omitted and "aliases_terms" not in omitted
    assert deps.tool_calls[-2]["arguments"]["include"] == ["current"]


def test_t7_read_card_appearances_distinguishes_no_hits_from_missing_card() -> None:
    deps = _appearance_deps()
    deps.work["chapters"] = [{**chapter, "text": "正文里没有卡名"} for chapter in deps.work["chapters"]]
    context = cast(Any, SimpleNamespace(deps=deps))
    no_hits = agent_module.read_card_tool(context, "card", "t2", ["appearances"], None)["appearances"]
    missing = agent_module.read_card_tool(context, "missing", "t2", ["appearances"], None)["appearances"]
    assert no_hits == {"found": False, "card_id": "card", "title": "目标", "hits": []}
    assert missing == {"found": False, "reason": "找不到这张设定卡"}


def test_t7_read_card_combines_includes_and_search_mode_is_explicit(seeded: Path) -> None:
    deps = agent_module.AgentDeps(work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded), thread_id="t7-r3-read", round_id="t7-r3-read")
    context = cast(Any, SimpleNamespace(deps=deps))
    card = agent_module.read_card_tool(context, "k1", "t3", ["current", "versions", "appearances", "aliases_terms"], None)
    assert card["found"] is True
    assert isinstance(card["versions"], list)
    assert {"found", "hits"} <= set(card["appearances"])
    assert isinstance(card["aliases_terms"], list)
    keyword = agent_module.search_manuscript_tool(context, "夜", "keyword", None, 8)
    assert keyword["mode"] == "keyword"


def test_list_chapters_registered_entry_runs_catalog_behavior() -> None:
    class Registry:
        def __init__(self) -> None:
            self.functions: dict[str, Any] = {}

        def tool(self, function: Any, *, name: str, sequential: bool = False, **_: Any) -> None:
            self.functions[name] = function

    work = {
        "volumes": [{"id": "v1", "position": 0, "title": "第一卷"}],
        "chapters": [{
            "id": "c1", "volumeId": "v1", "position": 0, "title": "第一章",
            "wordCount": 12, "outline": "章纲",
        }],
    }
    deps = agent_module.AgentDeps(
        work=work, now_time_id=None, focus={}, package="unused",
        thread_id="chapter-catalog-registration", round_id="chapter-catalog-registration",
    )
    registry = Registry()
    agent_module._register_tools(registry)

    result = registry.functions["list_chapters"](
        cast(Any, SimpleNamespace(deps=deps)), volume_id=None, offset=0, limit=50,
    )

    assert result["items"] == [{
        "id": "c1", "title": "第一章", "volume_id": "v1", "volume_title": "第一卷",
        "position": 0, "word_count": 12, "has_outline": True,
    }]
    assert deps.tool_calls[-1]["name"] == "list_chapters"


def test_list_chapters_paginates_sixty_chapters_in_narrative_order() -> None:
    volumes = [
        {"id": "v2", "position": 1, "title": "第二卷"},
        {"id": "v1", "position": 0, "title": "第一卷"},
    ]
    chapters = [
        {
            "id": f"c{index:02d}",
            "volumeId": "v1" if index < 30 else "v2",
            "position": index % 30,
            "title": f"第 {index + 1} 章",
            "wordCount": 1000 + index,
            "outline": "有章纲" if index % 2 == 0 else "",
        }
        for index in reversed(range(60))
    ]
    deps = agent_module.AgentDeps(
        work={"volumes": volumes, "chapters": chapters}, now_time_id=None, focus={}, package="unused",
        thread_id="chapter-catalog", round_id="chapter-catalog",
    )
    context = cast(Any, SimpleNamespace(deps=deps))

    first = agent_module.list_chapters_tool(context, volume_id=None, offset=0, limit=25)
    middle = agent_module.list_chapters_tool(context, volume_id=None, offset=25, limit=25)
    last = agent_module.list_chapters_tool(context, volume_id=None, offset=50, limit=25)
    after_last = agent_module.list_chapters_tool(context, volume_id=None, offset=60, limit=25)

    assert [row["id"] for row in first["items"]] == [f"c{index:02d}" for index in range(25)]
    assert [row["id"] for row in middle["items"]] == [f"c{index:02d}" for index in range(25, 50)]
    assert [row["id"] for row in last["items"]] == [f"c{index:02d}" for index in range(50, 60)]
    assert set(first) == {
        "items", "volumes", "total", "offset", "limit", "remaining", "next_offset", "truncated", "pagination_note",
    }
    # The volume catalog is the whole book in volume order, on every page.
    assert [volume["id"] for volume in first["volumes"]] == ["v1", "v2"] == [volume["id"] for volume in last["volumes"]]
    assert first["total"] == 60 and first["offset"] == 0 and first["limit"] == 25
    assert first["remaining"] == 35 and first["next_offset"] == 25
    assert first["truncated"] is True
    assert first["pagination_note"] == (
        "还有 35 章未返回；请用 offset=25、limit=25 再调用 list_chapters。"
    )
    assert middle["total"] == 60 and middle["remaining"] == 10
    assert middle["next_offset"] == 50 and middle["truncated"] is True
    assert last["total"] == 60 and last["remaining"] == 0
    assert last["next_offset"] is None and last["truncated"] is False
    assert after_last["items"] == [] and after_last["total"] == 60
    assert after_last["remaining"] == 0 and after_last["next_offset"] is None
    assert first["items"][0] == {
        "id": "c00", "title": "第 1 章", "volume_id": "v1", "volume_title": "第一卷",
        "position": 0, "word_count": 1000, "has_outline": True,
    }
    assert middle["items"][5]["id"] == "c30"
    assert middle["items"][5]["volume_title"] == "第二卷"
    assert middle["items"][5]["has_outline"] is True
    assert [call["arguments"] for call in deps.tool_calls] == [
        {"volume_id": None, "offset": 0, "limit": 25},
        {"volume_id": None, "offset": 25, "limit": 25},
        {"volume_id": None, "offset": 50, "limit": 25},
        {"volume_id": None, "offset": 60, "limit": 25},
    ]


def test_list_chapters_can_filter_one_volume_before_pagination() -> None:
    work = {
        "volumes": [
            {"id": "v1", "position": 0, "title": "第一卷"},
            {"id": "v2", "position": 1, "title": "第二卷"},
        ],
        "chapters": [
            {"id": "c2", "volumeId": "v2", "position": 0, "title": "乙", "wordCount": 2, "outline": ""},
            {"id": "c1", "volumeId": "v1", "position": 0, "title": "甲", "wordCount": 1, "outline": "纲"},
            {"id": "c3", "volumeId": "v2", "position": 1, "title": "丙", "wordCount": 3, "outline": "纲"},
        ],
    }
    deps = agent_module.AgentDeps(
        work=work, now_time_id=None, focus={}, package="unused",
        thread_id="chapter-catalog-volume", round_id="chapter-catalog-volume",
    )
    result = agent_module.list_chapters_tool(
        cast(Any, SimpleNamespace(deps=deps)), volume_id="v2", offset=0, limit=1,
    )

    assert [row["id"] for row in result["items"]] == ["c2"]
    assert result["total"] == 2 and result["remaining"] == 1
    assert result["next_offset"] == 1 and result["truncated"] is True


def test_list_chapters_unknown_volume_is_an_error_not_an_empty_page() -> None:
    """认不出的卷回一页空目录，模型会以为「这一卷没有章」；要明说认不出、怎么看全书。"""
    work = {
        "volumes": [{"id": "v1", "position": 0, "title": "第一卷"}],
        "chapters": [{"id": "c1", "volumeId": "v1", "position": 0, "title": "甲", "wordCount": 1, "outline": ""}],
    }
    deps = agent_module.AgentDeps(
        work=work, now_time_id=None, focus={}, package="unused",
        thread_id="chapter-catalog-unknown-volume", round_id="chapter-catalog-unknown-volume",
    )
    result = agent_module.list_chapters_tool(
        cast(Any, SimpleNamespace(deps=deps)), volume_id="v9", offset=0, limit=10,
    )
    assert result == {
        "error": "invalid_target",
        "message": "没有 id 为 v9 的卷；不传 volume_id 可以列全书目录。",
    }


@pytest.mark.parametrize(
    ("offset", "limit", "message"),
    [
        (-1, 3, "章节目录 offset 必须是非负整数"),
        (cast(Any, 1.5), 3, "章节目录 offset 必须是非负整数"),
        (0, 0, "章节目录 limit 必须是 1 到 100 的整数"),
        (0, 101, "章节目录 limit 必须是 1 到 100 的整数"),
        (0, cast(Any, True), "章节目录 limit 必须是 1 到 100 的整数"),
    ],
)
def test_list_chapters_rejects_invalid_page(
    seeded: Path, offset: int, limit: int, message: str,
) -> None:
    deps = agent_module.AgentDeps(
        work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded),
        thread_id="chapter-catalog-invalid", round_id="chapter-catalog-invalid",
    )
    result = agent_module.list_chapters_tool(
        cast(Any, SimpleNamespace(deps=deps)), volume_id=None, offset=offset, limit=limit,
    )
    assert result == {"error": "invalid_target", "message": message}
    assert deps.tool_calls == [{
        "name": "list_chapters",
        "arguments": {"volume_id": None, "offset": offset, "limit": limit},
        "result": result,
    }]


def test_search_manuscript_keyword_truncation_reports_exact_remaining_count(tmp_path: Path) -> None:
    work = {
        "chapters": [{
            "id": "c1", "title": "第一章", "text": "命中一\n\n命中二\n\n命中三\n\n命中四",
        }],
    }
    deps = agent_module.AgentDeps(
        work=work, now_time_id=None, focus={}, package=str(tmp_path / "unused"),
        thread_id="search-keyword-truncated", round_id="search-keyword-truncated",
    )
    result = agent_module.search_manuscript_tool(
        cast(Any, SimpleNamespace(deps=deps)), "命中", "keyword", None, 1,
    )

    assert len(result["hits"]) == 1
    assert result["total"] == 4 and result["remaining"] == 3
    assert result["truncated"] is True
    assert result["truncation_note"] == (
        "还有 3 条命中未返回；可提高 limit（当前为 1）或换关键词、缩小 chapter_ids 范围继续检索；"
        "不能把当前结果当成全书完整命中。"
    )


def test_search_manuscript_semantic_truncation_reports_exact_remaining_count(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    work = {
        "chapters": [
            {"id": f"c{index}", "title": f"第 {index + 1} 章", "text": f"命中{index}"}
            for index in range(5)
        ],
    }
    deps = agent_module.AgentDeps(
        work=work, now_time_id=None, focus={}, package="unused",
        thread_id="search-semantic-truncated", round_id="search-semantic-truncated",
    )

    async def fake_semantic_search(*_args: Any, **_kwargs: Any) -> dict[str, Any]:
        return {
            "available": True,
            "stale": False,
            "truncated": False,
            "hits": [
                {"kind": "chapter", "id": f"c{index}", "field": "text", "score": 1 - index / 10, "excerpt": f"命中{index}"}
                for index in range(5)
            ],
        }

    monkeypatch.setattr(agent_module, "semantic_search", fake_semantic_search)
    result = agent_module.search_manuscript_tool(
        cast(Any, SimpleNamespace(deps=deps)), "命中", "semantic", None, 2,
    )

    assert len(result["hits"]) == 2
    assert result["total"] == 5 and result["remaining"] == 3
    assert result["truncated"] is True
    assert result["truncation_note"] == (
        "还有 3 条命中未返回；可提高 limit（当前为 2）或换关键词、缩小 chapter_ids 范围继续检索；"
        "不能把当前结果当成全书完整命中。"
    )


def test_t7_search_manuscript_semantic_uses_semantic_route(monkeypatch, seeded: Path) -> None:
    deps = agent_module.AgentDeps(work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded), thread_id="t7-semantic", round_id="t7-semantic")
    context = cast(Any, SimpleNamespace(deps=deps))
    monkeypatch.setattr(agent_module, "_semantic_search_result", lambda *args, **kwargs: {"available": True, "stale": False, "hits": [{"id": "semantic-hit"}], "mode": "semantic"})
    result = agent_module.search_manuscript_tool(context, "夜", "semantic", None, 8)
    assert result["mode"] == "semantic"
    assert result["hits"] == [{"id": "semantic-hit"}]


def test_t7_search_manuscript_rejects_unknown_mode(seeded: Path) -> None:
    deps = agent_module.AgentDeps(work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded), thread_id="t7-r3-mode", round_id="t7-r3-mode")
    result = agent_module.search_manuscript_tool(cast(Any, SimpleNamespace(deps=deps)), "夜", "bogus", None, 8)
    assert result["error"] == "invalid_target"
    assert result["message"] == "搜索 mode 必须是 keyword 或 semantic"


@pytest.mark.parametrize("function_name, arguments, message", [
    ("propose_chapter_structure_tool", {"action": "split", "ids": [], "split_at_text": None, "new_title": None, "keep_id": None}, "拆章必须提供一个 id、split_at_text 和 new_title"),
    ("propose_chapter_structure_tool", {"action": "merge", "ids": ["c1"], "split_at_text": None, "new_title": None, "keep_id": None}, "合章必须提供至少两个 ids 和 keep_id"),
    ("propose_beat_structure_tool", {"action": "split", "ids": [], "split_at_text": None, "new_title": None, "keep_id": None}, "拆节拍必须提供一个 id、split_at_text 和 new_title"),
    ("propose_beat_structure_tool", {"action": "merge", "ids": ["b1"], "split_at_text": None, "new_title": None, "keep_id": None}, "合节拍必须提供至少两个 ids 和 keep_id"),
])
def test_t7_r3_structure_required_messages(seeded: Path, function_name: str, arguments: dict[str, Any], message: str) -> None:
    deps = agent_module.AgentDeps(work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded), thread_id="t7-r3-structure", round_id="t7-r3-structure")
    result = getattr(agent_module, function_name)(cast(Any, SimpleNamespace(deps=deps)), rationale="r", **arguments)
    assert result["error"] == "invalid_target"
    assert result["message"] == message


@pytest.mark.parametrize("function_name, action, arguments, message", [
    ("propose_material_tool", "edit", {"id": None, "title": None, "body": "body", "use_when": None, "after_id": None}, "编辑参考资料必须提供 id"),
    ("propose_relation_tool", "remove", {"id": None, "a_id": "k1", "b_id": "k2", "value": None, "card_type": None, "description": None, "directed": None}, "删除关系必须提供 id"),
    ("propose_time_point_tool", "move", {"id": None, "parent_id": "sf2", "after_id": None, "title": None, "description": None}, "移动时刻必须提供 id"),
])
def test_t7_r1_missing_id_messages_are_distinguishable(
    seeded: Path, function_name: str, action: str, arguments: dict[str, Any], message: str,
) -> None:
    deps = agent_module.AgentDeps(work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded), thread_id="t7-missing-id", round_id="t7-missing-id")
    result = getattr(agent_module, function_name)(cast(Any, SimpleNamespace(deps=deps)), action=action, rationale="r", **arguments)
    assert result["error"] == "invalid_target"
    assert result["message"] == message


def test_t7_plan_node_move_names_missing_id_and_keeps_same_group_order(seeded: Path) -> None:
    deps = agent_module.AgentDeps(work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded), thread_id="t7-plan-id", round_id="t7-plan-id")
    context = cast(Any, SimpleNamespace(deps=deps))
    missing_id = agent_module.propose_plan_node_tool(context, "move", id=None, line_id=None, parent_id=None, after_id=None, title=None, body=None, rationale="r")
    # ~~排在 n3 后面~~：样例书里 n6 本来就排在 n3 后面，10-07 起「挪完和现在一样」提之前就打回。
    moved = agent_module.propose_plan_node_tool(context, "move", id="n6", line_id=None, parent_id=None, after_id="n1", title=None, body=None, rationale="r")
    assert missing_id["message"] == "移动计划节点必须提供 id"
    assert moved["item"]["kind"] == "plan.node.move"
    # 同一层换先后也记成落点三格（作者 10-07 起 `plan.node.move` 新记的总带），线、上级就是它现在的。
    assert moved["item"]["payload"] == {"line_id": "l1", "parent_id": None, "after_id": "n1"}


def test_t7_plan_node_edit_body_uses_merged_route(seeded: Path) -> None:
    deps = agent_module.AgentDeps(work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded), thread_id="t7-plan-edit", round_id="t7-plan-edit")
    context = cast(Any, SimpleNamespace(deps=deps))
    missing_id = agent_module.propose_plan_node_tool(context, "edit_body", id=None, line_id="l1", parent_id=None, after_id=None, title=None, body="新正文", rationale="r")
    assert missing_id["message"] == "编辑计划节点必须提供 id 和 body"
    result = agent_module.propose_plan_node_tool(context, "edit_body", id="n1", line_id="l1", parent_id=None, after_id=None, title=None, body="新正文", rationale="r")
    assert result["item"]["kind"] == "plan.node.body"
    assert result["item"]["target"] == {"type": "plan.node", "id": "n1"}
    assert result["item"]["payload"] == {"description": "新正文"}


def test_t7_card_set_existence_uses_merged_route(seeded: Path) -> None:
    deps = agent_module.AgentDeps(work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded), thread_id="t7-card-existence", round_id="t7-card-existence")
    result = agent_module.propose_card_tool(cast(Any, SimpleNamespace(deps=deps)), "set_existence", id="k1", at="t3", description=None, exists_from="t1", exists_until="forever", rationale="r")
    assert result["item"]["kind"] == "card.existence"
    assert result["item"]["target"] == {"id": "k1"}
    assert result["item"]["payload"]["exists_from"] == "t1"


def test_t7_card_unknown_action_explains_allowed_actions(seeded: Path) -> None:
    deps = agent_module.AgentDeps(work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded), thread_id="t7-card-help", round_id="t7-card-help")
    result = agent_module.propose_card_tool(cast(Any, SimpleNamespace(deps=deps)), "create", id="k1", at="t1", description=None, exists_from=None, exists_until=None, rationale="r")
    assert "set_description" in result["message"]
    assert "set_existence" in result["message"]
    assert "add" in result["message"]


def test_t7_card_actions_require_id_at_and_known_action(seeded: Path) -> None:
    deps = agent_module.AgentDeps(work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded), thread_id="t7-card-guards", round_id="t7-card-guards")
    context = cast(Any, SimpleNamespace(deps=deps))
    missing_id = agent_module.propose_card_tool(context, "set_description", id="", at="t1", description="改", exists_from="unchanged", exists_until="unchanged", rationale="r")
    missing_at = agent_module.propose_card_tool(context, "set_description", id="k1", at=None, description="改", exists_from="unchanged", exists_until="unchanged", rationale="r")
    unknown = agent_module.propose_card_tool(context, "bogus", id="k1", at="t1", description=None, exists_from="unchanged", exists_until="unchanged", rationale="r")
    assert missing_id["message"] == "卡片操作必须提供 id"
    assert missing_at["message"] == "卡片操作必须显式提供 at"
    assert "卡片 action 无效" in unknown["message"]


def test_t7_text_change_rejects_unknown_action_and_incomplete_range(seeded: Path) -> None:
    deps = agent_module.AgentDeps(work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded), thread_id="t7-text-guards", round_id="t7-text-guards")
    context = cast(Any, SimpleNamespace(deps=deps))
    unknown = agent_module.propose_text_change_tool(context, "c1", "bogus", "新文", "r")
    incomplete = agent_module.propose_text_change_tool(context, "c1", "replace_range", "新文", "r", from_paragraph=1)
    # Every legal action with its parameters: test_propose_action_errors.py.
    assert unknown["message"].startswith("正文 action 无效：「bogus」")
    assert incomplete["message"]


def test_t7_material_edit_missing_id_is_rejected_without_append(seeded: Path) -> None:
    deps = agent_module.AgentDeps(work=load_work(seeded), now_time_id=None, focus={}, package=str(seeded), thread_id="t7-material-id", round_id="t7-material-id")
    result = agent_module.propose_material_tool(cast(Any, SimpleNamespace(deps=deps)), "edit", id=None, title=None, body="正文", use_when=None, after_id=None, rationale="理由")
    assert result["error"] == "invalid_target"
    assert len(list_items(seeded)) == 0


def test_t7_material_edit_keeps_unset_fields_and_time_move_keeps_parent_and_first_position(seeded: Path) -> None:
    deps = agent_module.AgentDeps(
        work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded),
        thread_id="t7-payload", round_id="t7-payload",
    )
    material = load_work(seeded)["materials"][0]
    added = agent_module.propose_material_tool(cast(Any, SimpleNamespace(deps=deps)), "add", id=None, title="新增", body="正文", use_when="提示", after_id=None, rationale="r")
    assert added["item"]["payload"]["afterId"] is None
    edited = agent_module.propose_material_tool(cast(Any, SimpleNamespace(deps=deps)), "edit", id=material["id"], title=None, body="只改正文", use_when=None, after_id=None, rationale="r")
    assert edited["item"]["payload"]["after"] == {"body": "只改正文"}
    moved = agent_module.propose_time_point_tool(cast(Any, SimpleNamespace(deps=deps)), "move", id="t5", parent_id="sf3", after_id=None, title=None, description=None, rationale="r")
    assert moved["item"]["payload"] == {"parent_id": "sf3", "after_id": None}
    assert moved["item"]["target"] == {"id": "t5"}


def test_t7_relation_remove_requires_relation_id_not_endpoints(seeded: Path) -> None:
    deps = agent_module.AgentDeps(
        work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded),
        thread_id="t7-relation-id", round_id="t7-relation-id",
    )
    result = agent_module.propose_relation_tool(cast(Any, SimpleNamespace(deps=deps)), "remove", id=None, a_id="k1", b_id="k2", value=None, card_type=None, description=None, directed=None, rationale="r")
    assert result["error"] == "invalid_target"


def test_t7_relation_add_and_remove_use_distinct_kinds(seeded: Path) -> None:
    work = load_work(seeded)
    a_id, b_id = work["concepts"][0]["id"], work["concepts"][1]["id"]
    deps = agent_module.AgentDeps(work=work, now_time_id=None, focus={}, package=str(seeded), thread_id="rel", round_id="r1")
    added = agent_module.propose_relation_tool(cast(Any, SimpleNamespace(deps=deps)), "add", id=None, a_id=a_id, b_id=b_id, value="关联", card_type=None, description="说明", directed=False, rationale="理由")
    relation_id = added["item"]["payload"]["id"]
    removed = agent_module.propose_relation_tool(cast(Any, SimpleNamespace(deps=deps)), "remove", id=relation_id, a_id=None, b_id=None, value=None, card_type=None, description=None, directed=None, rationale="理由")
    assert added["item"]["kind"] == "relation.add"
    assert removed["item"]["kind"] == "relation.remove"


def test_t7_time_point_actions_keep_their_kinds(seeded: Path) -> None:
    work = load_work(seeded)
    time_id = work["timeNodes"][0]["id"]
    deps = agent_module.AgentDeps(work=work, now_time_id=None, focus={}, package=str(seeded), thread_id="tp", round_id="r1")
    added = agent_module.propose_time_point_tool(cast(Any, SimpleNamespace(deps=deps)), "add", id=None, parent_id=None, after_id=None, title="新时刻", description="说明", rationale="理由")
    # ~~parent_id="parent"~~：时间轴上没有这个分组，提议那一刻就拒（单子 fe-tp-validate）；挪到最上层 sf4 后面是真挪。
    moved = agent_module.propose_time_point_tool(cast(Any, SimpleNamespace(deps=deps)), "move", id=time_id, parent_id=None, after_id="sf4", title=None, description=None, rationale="理由")
    edited = agent_module.propose_time_point_tool(cast(Any, SimpleNamespace(deps=deps)), "edit", id=time_id, parent_id=None, after_id=None, title="新名", description=None, rationale="理由")
    removed = agent_module.propose_time_point_tool(cast(Any, SimpleNamespace(deps=deps)), "remove", id=time_id, parent_id=None, after_id=None, title=None, description=None, rationale="理由")
    assert [item["item"]["kind"] for item in (added, moved, edited, removed)] == ["time.point.add", "time.point.move", "time.point.rename", "time.point.remove"]


def test_every_registered_tool_name_matches_the_name_it_records(seeded: Path, monkeypatch) -> None:
    """所有工具都要对得上，不只是被 dispatch 测试跑到的那一个。

    左边是模型看见的注册名（`ToolCallPart.tool_name` 就是它），从生产 agent 真发一轮
    取；右边是包装函数写进 `tool_call` 表的名字，逐个真调一次取。两边都不抄常量。

    证伪：任一个 `target.tool(fn, name=...)` 去掉 `name=`（吃函数名默认值），这条必须红。
    """
    from backend.storage import load_work

    observed: dict[str, list[str]] = {}

    async def stream_function(_messages, agent_info):
        observed["registered"] = [tool.name for tool in agent_info.function_tools]
        yield "回答"

    monkeypatch.setattr(agent_module, "configured_model", lambda: __import__(
        "pydantic_ai.models.function", fromlist=["FunctionModel"]
    ).FunctionModel(stream_function=stream_function))
    run_agui_dispatch(seeded, "names-all", "run-names-all", "问")

    recorded: list[str] = []
    for expected_name, (function, arguments) in _registered_tool_calls().items():
        deps = agent_module.AgentDeps(
            work=load_work(seeded), now_time_id="t3", focus={},
            package=str(seeded), thread_id=f"names-{expected_name}",
            round_id=f"run-{expected_name}",
        )
        result = function(SimpleNamespace(deps=deps), **arguments)
        if inspect.iscoroutine(result):
            asyncio.run(result)
        assert len(deps.tool_calls) == 1
        recorded.append(deps.tool_calls[0]["name"])

    # ~~29~~：2026-10-05 加了 read_note（读作者的笔记）；~~30~~：10-06 加了 list_card_categories（设定卡的分类和模板）；
    # ~~31~~：10-12 加了 decide_proposals（照作者的话采纳 / 拒绝之前的提议）；~~32~~：10-15 加了 propose_note（G 单，笔记和笔记文件夹）；
    # ~~33~~：10-15 加了 propose_card_category（D 单，设定卡的分类）；~~34~~：10-15 加了 propose_work_title（F 单，改书名）。
    assert len(recorded) == 35
    assert sorted(observed["registered"]) == sorted(recorded), (
        f"模型看见的是 {observed['registered']}，落表的是 {recorded}；合同按这三十五个名字写死了工具名和参数"
    )


def test_every_registered_tool_has_a_model_visible_docstring() -> None:
    class Registry:
        def __init__(self) -> None:
            self.functions: list[tuple[str, Any]] = []

        def tool(self, function: Any, *, name: str, sequential: bool = False, **_: Any) -> None:
            self.functions.append((name, function))

    registry = Registry()
    agent_module._register_tools(registry)
    assert registry.functions
    for name, function in registry.functions:
        tree = ast.parse(inspect.getsource(function))
        function_node = next(node for node in tree.body if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)))
        assert ast.get_docstring(function_node), f"工具 {name} 没有模型可见说明书"


def test_every_registered_tool_has_a_distinct_description() -> None:
    class Registry:
        def __init__(self) -> None:
            self.descriptions: list[tuple[str, str]] = []

        def tool(self, function: Any, *, name: str, sequential: bool = False, **_: Any) -> None:
            self.descriptions.append((name, inspect.getdoc(function) or ""))

    registry = Registry()
    agent_module._register_tools(registry)
    descriptions = registry.descriptions
    assert len(descriptions) == len({description for _, description in descriptions}), (
        "重复工具说明：" + ", ".join(
            f"{left}={right}" for index, (left, description) in enumerate(descriptions)
            for right, other in descriptions[index + 1:]
            if description == other
        )
    )


@pytest.mark.parametrize(
    ("directions", "expected"),
    [
        ([{"id": "a", "title": "方向一", "note": "说明一"}, {"id": "b", "title": "方向二", "note": "说明二"}], None),
        ([{"id": "a", "title": "方向一", "note": "说明一"}, {"id": "b", "title": "方向二", "note": "说明二"}, {"id": "c", "title": "方向三", "note": "说明三"}], None),
        ([{"id": "a", "title": "方向一", "note": "说明一"}], "方向数量必须是 2 到 3 个"),
        ([{"id": "a", "title": "方向一", "note": "说明一"}, {"id": "b", "title": "方向二", "note": "说明二"}, {"id": "c", "title": "方向三", "note": "说明三"}, {"id": "d", "title": "方向四", "note": "说明四"}], "方向数量必须是 2 到 3 个"),
    ],
    ids=["two", "three", "one", "four"],
)
def test_offer_directions_validates_count(seeded: Path, directions: list[dict[str, str]], expected: str | None) -> None:
    deps = agent_module.AgentDeps(
        work=load_work(seeded), now_time_id=None, focus={}, package=str(seeded),
        thread_id="directions", round_id="direction-round",
    )
    result = agent_module.offer_directions_tool(cast(Any, SimpleNamespace(deps=deps)), directions)
    if expected is None:
        assert result["message"] == "已提供方向"
        assert deps.tool_calls[-1]["name"] == "offer_directions"
    else:
        assert result == {"error": "invalid_directions", "message": expected}


def test_offer_directions_missing_title_explains_required_shape(seeded: Path) -> None:
    deps = agent_module.AgentDeps(
        work=load_work(seeded), now_time_id=None, focus={}, package=str(seeded),
        thread_id="directions", round_id="direction-round",
    )
    result = agent_module.offer_directions_tool(cast(Any, SimpleNamespace(deps=deps)), [
        {"id": "d1", "note": "接着写这一章"},
        {"id": "d2", "title": ""},
    ])
    assert result["error"] == "invalid_directions"
    assert "id" in result["message"]
    assert "title" in result["message"]


def test_offer_directions_accepts_id_title_and_optional_note(seeded: Path) -> None:
    deps = agent_module.AgentDeps(work=load_work(seeded), now_time_id=None, focus={}, package=str(seeded), thread_id="directions", round_id="direction-round")
    result = agent_module.offer_directions_tool(cast(Any, SimpleNamespace(deps=deps)), [
        {"id": "d1", "title": "方向一", "note": "说明一"},
        {"id": "d2", "title": "方向二"},
    ])
    assert result["message"] == "已提供方向"


def test_offer_directions_rejects_duplicate_ids(seeded: Path) -> None:
    deps = agent_module.AgentDeps(
        work=load_work(seeded), now_time_id=None, focus={}, package=str(seeded),
        thread_id="directions", round_id="direction-round",
    )
    result = agent_module.offer_directions_tool(cast(Any, SimpleNamespace(deps=deps)), [
        {"id": "same", "title": "方向一"},
        {"id": "same", "title": "方向二"},
    ])
    assert result["error"] == "invalid_directions"
    assert "不能重复" in result["message"]
    assert "不同的 id" in result["message"]


def test_offer_directions_is_tool_call_only_and_not_a_change_item(seeded: Path) -> None:
    deps = agent_module.AgentDeps(
        work=load_work(seeded), now_time_id=None, focus={}, package=str(seeded),
        thread_id="directions", round_id="direction-round",
    )
    before = len(list_items(seeded))
    result = agent_module.offer_directions_tool(cast(Any, SimpleNamespace(deps=deps)), [
        {"id": "a", "title": "方向一", "note": "说明一"},
        {"id": "b", "title": "方向二", "note": "说明二"},
    ])
    assert result["message"] == "已提供方向"
    assert len(list_items(seeded)) == before


def test_offer_directions_is_persisted_in_round_tool_calls_without_change_item(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    from fastapi.responses import StreamingResponse
    from pydantic_ai.ui.ag_ui import AGUIAdapter

    async def dispatch_request(_request: Any, **kwargs: Any) -> Any:
        deps = kwargs["deps"]
        agent_module.offer_directions_tool(cast(Any, SimpleNamespace(deps=deps)), [
            {"id": "a", "title": "方向一", "note": "说明一"},
            {"id": "b", "title": "方向二", "note": "说明二"},
        ])
        await kwargs["on_complete"](SimpleNamespace(new_messages=list))
        return StreamingResponse(iter([b""]), status_code=200)

    monkeypatch.setattr(agent_module, "configured_model", lambda: "model")
    monkeypatch.setattr(AGUIAdapter, "dispatch_request", dispatch_request)
    before = len(list_items(seeded))
    status, _stream = run_agui_dispatch(seeded, "directions", "direction-run", "写得克制一点")
    assert status == 200
    assert len(list_items(seeded)) == before
    with sqlite3.connect(seeded / "collab.sqlite3") as conn:
        row = conn.execute(
            "SELECT tool_name, arguments_json, result_json FROM tool_call "
            "JOIN round ON round.id = tool_call.round_id WHERE round.thread_id=?",
            ("directions",),
        ).fetchone()
    assert row is not None
    assert row[0] == "offer_directions"
    assert json.loads(row[1])["directions"][0]["id"] == "a"
    assert json.loads(row[2]) == {"message": "已提供方向"}


def test_agent_tools_contract_names_offer_directions() -> None:
    contract = json.loads((Path(__file__).parents[2] / "contracts" / "agent-tools.json").read_text(encoding="utf-8"))
    assert contract["offer_directions"] == ["directions"]
    directions_contract = json.loads((Path(__file__).parents[2] / "contracts/agent-directions.json").read_text(encoding="utf-8"))
    assert directions_contract["arguments"]["directions"] == [{"id": "string", "title": "string", "note": "string"}]
    assert directions_contract["rules"] == [
        "directions must contain 2 or 3 entries",
        "each direction must include non-empty id and title; note is optional",
        "direction ids must be unique within the tool call",
        "the tool records only the tool_call; it does not create a change item",
    ]


@pytest.mark.parametrize(
    "prompt_sentence",
    [
        "开放式或改法见仁见智的请求，先调 offer_directions 给 2–3 个方向，不要直接写全文。",
        "作者选定方向之后（这一轮开场里会写明选的是哪一个），照那个方向写，这时才提进清单。",
        "请求已经足够具体时不要给方向，直接提。",
    ],
    ids=["open-request", "chosen-direction", "specific-request"],
)
def test_agent_system_prompt_pins_directions_first_guidance(
    seeded: Path, prompt_sentence: str,
) -> None:
    agent_module._agent = None
    prompt = "\\n".join(agent_module._get_agent()._system_prompts)
    assert prompt_sentence in prompt


def test_agent_system_prompt_pins_large_scope_discovery_guidance(seeded: Path) -> None:
    agent_module._agent = None
    prompt = "\n".join(agent_module._get_agent()._system_prompts)
    assert (
        "要知道有哪些章节，先调用 list_chapters；大范围请求也先列目录；search_manuscript 只做内容检索；"
        "任一工具返回 truncated=true 时，必须按返回提示继续翻页、提高 limit 或缩小范围，不能把当前页当成全书。"
    ) in prompt


def test_agent_system_prompt_pins_no_trial_and_error_proposals(seeded: Path) -> None:
    # 作者 09-24 那一轮，模型为写章纲拿 propose_chapter / propose_plan_node 连试 9 次。
    # 这里只钉文字；报错里真的列出合法值由 test_propose_action_errors.py 钉。
    agent_module._agent = None
    prompt = "\n".join(agent_module._get_agent()._system_prompts)
    assert "不许拿 propose_* 试参数——参数不确定先看工具说明或报错里列出的合法值。" in prompt


def test_agent_system_prompt_pins_safe_proposal_guidance(seeded: Path) -> None:
    agent_module._agent = None
    prompt = "\n".join(agent_module._get_agent()._system_prompts)
    assert "动笔前先读要改之处的前后几段" in prompt
    assert "不许声称已经修改作品" in prompt
    assert "先调 offer_directions 给 2–3 个方向，不要直接写全文" in prompt
    assert "作者选定方向之后" in prompt and "这时才提进清单" in prompt
    assert "请求已经足够具体时不要给方向" in prompt
    assert "search_manuscript" in prompt and "按关键词或意思找正文" in prompt
    assert "read_card" in prompt and "按 id、时刻和 include 组合读取卡片" in prompt
    assert "此刻之后的出场会标 after_now，不许当成已经发生的事" in prompt
    assert "此刻之后不列出" not in prompt
    assert "find_style_examples" in prompt and "同类场面当样子" in prompt
    assert "search_manuscript 按意思找时会返回实际用的 mode；mode 不是 semantic 时，照实告诉作者实际使用的是哪一种，不许装作按意思找过" in prompt
    assert "不可用或索引过期时，照实说，改用 search_manuscript" not in prompt
    assert "先调 check_draft" not in prompt
    assert "有自检工具时先调" not in prompt


def test_agent_system_prompt_tells_model_to_keep_ids_out_of_author_facing_text(
    seeded: Path,
) -> None:
    agent_module._agent = None
    prompt = "\n".join(agent_module._get_agent()._system_prompts)
    assert "id 只写在工具参数里，对作者一律说名字" in prompt


def test_agent_system_prompt_requires_explanation_after_proposals(seeded: Path) -> None:
    agent_module._agent = None
    prompt = "\n".join(agent_module._get_agent()._system_prompts)
    assert "调用完 propose_* 后" in prompt
    assert "给作者一两句" in prompt
    assert "本轮做了什么" in prompt
    assert "为什么这样提" in prompt
    assert "有没有不确定" in prompt
    assert "不是复述工具参数" in prompt


@pytest.mark.parametrize(
    "prompt_sentence",
    [
        "动笔前看这一章相关的计划节点",
        "写完在回答里说清这一处埋了什么 / 回收了什么",
        "要记账就用 propose_plan_node 落到计划节点上",
        "一章通常两三千字",
        "写到接近这一章篇幅时收在让人想看下一章的地方",
        "不硬查字数，不要因为字数拒绝提议",
    ],
)
def test_agent_system_prompt_pins_serialized_rhythm_and_foreshadowing_guidance(
    seeded: Path, prompt_sentence: str,
) -> None:
    agent_module._agent = None
    prompt = "\n".join(agent_module._get_agent()._system_prompts)
    assert prompt_sentence in prompt


def _named_ids(work: dict[str, Any]) -> dict[str, str]:
    named: dict[str, str] = {"origin": "初始"}
    for collection in ("chapters", "nodes", "concepts", "materials", "timeNodes"):
        for item in work.get(collection, []):
            named[str(item["id"])] = str(item.get("title", ""))
    concepts = {str(item["id"]): str(item.get("title", "")) for item in work["concepts"]}
    for relation in work.get("relations", []):
        # 「沈砚 →怀疑→ 程录事」：箭头中间是线上的字（`value`，作者 10-06 起和分类 `type` 分开），没写字就一个箭头。
        marker = "→" if relation.get("directed") else "—"
        value = str(relation.get("value", ""))
        line = f"{marker}{value}{marker}" if value else marker
        named[str(relation["id"])] = (
            f"{concepts.get(str(relation.get('aId')), '已失效的概念')} "
            f"{line} "
            f"{concepts.get(str(relation.get('bId')), '已失效的概念')}"
        )
    for rule in work.get("writingRules", []):
        named[str(rule["id"])] = str(rule.get("text", ""))
    return named


def _unnamed_id_paths(value: Any, named: dict[str, str], path: str = "result") -> list[str]:
    missing: list[str] = []
    if isinstance(value, dict):
        scalar_values = {str(item) for item in value.values() if isinstance(item, (str, int))}
        for key, item in value.items():
            if isinstance(item, (str, int)) and str(item) in named:
                expected = named[str(item)]
                if expected not in scalar_values and not any(
                    expected and expected in str(value) for value in scalar_values
                ):
                    missing.append(f"{path}.{key}={item}")
            missing.extend(_unnamed_id_paths(item, named, f"{path}.{key}"))
    elif isinstance(value, list):
        for index, item in enumerate(value):
            missing.extend(_unnamed_id_paths(item, named, f"{path}[{index}]"))
    return missing


@pytest.mark.parametrize(
    "tool_name",
    [name for name in _registered_tool_calls() if name.startswith("read_")],
)
@pytest.mark.anyio
async def test_every_read_tool_pairs_sample_ids_with_names(
    seeded: Path, tool_name: str,
) -> None:
    work = load_work(seeded)
    function, arguments = _registered_tool_calls()[tool_name]
    deps = agent_module.AgentDeps(
        work=work, now_time_id="t3", focus={}, package=str(seeded),
        thread_id=f"named-{tool_name}", round_id=f"named-{tool_name}",
    )
    result = function(cast(Any, SimpleNamespace(deps=deps)), **arguments)
    if inspect.iscoroutine(result):
        result = await result
    assert _unnamed_id_paths(result, _named_ids(work)) == []


def test_agent_tool_parameter_contract_comes_from_model_schema(seeded: Path, monkeypatch) -> None:
    contract = json.loads((Path(__file__).parents[2] / "contracts" / "agent-tools.json").read_text(encoding="utf-8"))
    agent_module._agent = None
    registered = agent_module._get_agent()._function_toolset.tools
    observed = {
        name: list(tool.function_schema.json_schema.get("properties", {}).keys())
        for name, tool in registered.items()
    }
    assert observed == contract, f"模型 schema 是 {observed}，合同文件是 {contract}"


def test_recorded_propose_arguments_are_json_and_match_contract(seeded: Path) -> None:
    contract = json.loads((Path(__file__).parents[2] / "contracts" / "agent-tools.json").read_text(encoding="utf-8"))
    propose_contract = {name: parameters for name, parameters in contract.items()
                        if name.startswith("propose_")}
    cases = {name: case for name, case in _registered_tool_calls().items()
             if name.startswith("propose_")}
    assert set(cases) == set(propose_contract), (
        f"合同里的 propose 工具是 {sorted(propose_contract)}，真实调用表是 {sorted(cases)}"
    )

    for name, parameters in propose_contract.items():
        function, arguments = cases[name]
        deps = agent_module.AgentDeps(
            work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded),
            thread_id=f"arguments-{name}", round_id=f"arguments-{name}",
        )
        function(SimpleNamespace(deps=deps), **arguments)
        assert len(deps.tool_calls) == 1
        recorded = deps.tool_calls[0]["arguments"]
        json.dumps(recorded, ensure_ascii=False)
        assert set(recorded) == set(parameters), (
            f"{name} 落表参数是 {sorted(recorded)}，合同参数是 {sorted(parameters)}"
        )


def test_recorded_structure_tool_call_survives_save_round(seeded: Path) -> None:
    contract = json.loads((Path(__file__).parents[2] / "contracts" / "agent-tools.json").read_text(encoding="utf-8"))
    function, arguments = _registered_tool_calls()["propose_time_point"]
    deps = agent_module.AgentDeps(
        work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded),
        thread_id="serializable-structure", round_id="serializable-structure-round",
    )
    function(SimpleNamespace(deps=deps), **arguments)
    save_round(
        seeded, thread_id=deps.thread_id, round_id=deps.round_id, focus={},
        user_message="新增一个时刻", context_text="", messages=[], tool_calls=deps.tool_calls,
    )

    with sqlite3.connect(seeded / "collab.sqlite3") as conn:
        assert conn.execute("SELECT COUNT(*) FROM thread WHERE id=?", (deps.thread_id,)).fetchone()[0] == 1
        assert conn.execute("SELECT COUNT(*) FROM round WHERE id=?", (deps.round_id,)).fetchone()[0] == 1
        row = conn.execute(
            "SELECT arguments_json FROM tool_call WHERE round_id=?", (deps.round_id,)
        ).fetchone()
        assert row is not None
        assert conn.execute("SELECT COUNT(*) FROM tool_call WHERE round_id=?", (deps.round_id,)).fetchone()[0] == 1
    assert set(json.loads(row[0])) == set(contract["propose_time_point"])


def test_agent_tool_parameter_contract_catches_m4b_args_drift(seeded: Path) -> None:
    contract = json.loads((Path(__file__).parents[2] / "contracts" / "agent-tools.json").read_text(encoding="utf-8"))
    cases = {"read_plan_node": (agent_module.read_plan_node_tool, {"title_or_id": "p1"}),
             "read_material": (agent_module.read_material_tool, {"title_or_id": "m1"})}
    for name, (function, arguments) in cases.items():
        deps = agent_module.AgentDeps(
            work=load_work(seeded), now_time_id=None, focus={}, package=str(seeded),
            thread_id="schema-contract", round_id="schema-contract",
        )
        function(SimpleNamespace(deps=deps), **arguments)  # type: ignore[arg-type]
        assert list(deps.tool_calls[-1]["arguments"]) == contract[name]


async def _capture_dispatch_messages(
    package: Path,
    monkeypatch: pytest.MonkeyPatch,
    *,
    context_text: str,
    focus: dict[str, str],
    thread_id: str = "focus-thread",
    chosen_direction_id: str | None = None,
    include_recap: bool | None = None,
) -> str:
    observed: dict[str, object] = {}

    async def stream_function(messages, _agent_info):
        observed["messages"] = messages
        yield "回答"

    monkeypatch.setattr(agent_module, "configured_model", lambda: __import__(
        "pydantic_ai.models.function", fromlist=["FunctionModel"]
    ).FunctionModel(stream_function=stream_function))
    forwarded_props: dict[str, Any] = {"contextText": context_text}
    if chosen_direction_id is not None:
        forwarded_props["chosenDirectionId"] = chosen_direction_id
    if include_recap is not None:
        forwarded_props["includeRecap"] = include_recap
    body = json.dumps({
        "threadId": thread_id, "runId": "focus-run",
        "messages": [{"id": "real-u", "role": "user", "content": "真实提问"}],
        "tools": [], "context": [], "forwardedProps": forwarded_props,
    }, ensure_ascii=False).encode()
    received = False

    async def receive():
        nonlocal received
        if not received:
            received = True
            return {"type": "http.request", "body": body, "more_body": False}
        await asyncio.sleep(3600)
        return {"type": "http.request", "body": b"", "more_body": False}

    from starlette.requests import Request
    request = Request({"type": "http", "method": "POST", "path": "/agent/chat",
                       "headers": [(b"content-type", b"application/json")], "query_string": b""}, receive)
    response = await agent_module.dispatch(
        request, str(package), thread_id=thread_id, now_time_id="t1", focus=focus,
    )
    async for _ in response.body_iterator:
        pass
    return repr(observed["messages"])


def test_chapter_recap_uses_prior_chapters_in_serial_order_and_budget(seeded: Path) -> None:
    work = load_work(seeded)
    chapters = sorted(work["chapters"], key=lambda row: (row["position"], row["id"]))
    assert len(chapters) >= 3
    current = chapters[-1]
    for index, chapter in enumerate(chapters[:-1]):
        save_chapter_summary(seeded, chapter["id"], chapter["version"], f"摘要{index}" + ("x" * 500))

    recap = agent_module._chapter_recap(work, str(seeded), current["id"])
    assert recap is not None
    assert "前情提要" in recap
    selected = [f"摘要{index}" for index in range(len(chapters) - 1)]
    positions = [recap.index(value) for value in selected if value in recap]
    assert positions == sorted(positions)
    assert selected[-1] in recap
    assert selected[0] not in recap
    assert len(recap) <= agent_module.CHAPTER_RECAP_BUDGET + len("前情提要：") + 100


def test_chapter_recap_marks_missing_or_stale_without_generating(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    work = load_work(seeded)
    chapters = sorted(work["chapters"], key=lambda row: (row["position"], row["id"]))
    current = chapters[-1]
    chapters[0]["outline"] = "章纲替代不应出现"
    calls = 0

    def forbidden(**_kwargs: Any) -> str:
        nonlocal calls
        calls += 1
        raise AssertionError("前情提要不应生成摘要")

    save_chapter_summary(seeded, chapters[0]["id"], int(chapters[0]["version"]) - 1, "过期摘要不应出现")
    monkeypatch.setattr(agent_module, "generate_chapter_summary", forbidden)
    recap = agent_module._chapter_recap(work, str(seeded), current["id"])
    assert recap is not None
    assert "这一章还没有摘要" in recap
    assert "过期摘要不应出现" not in recap
    assert "章纲替代不应出现" not in recap
    assert calls == 0


def test_chapter_recap_in_a_two_volume_book_follows_the_narrative_order(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """C1 派单 1.5：position 是卷内序号，~~按 position 排全书~~会把两卷的章搅在一起、漏掉卷一的章。

    章 id 故意让「按 position、再按 id」排出来的样子和叙事顺序不一样：那样排，卷二第 2 章前面是卷一 1、卷二 1、卷一 2。
    """
    package = tmp_path / "两卷.navelstar"
    titles = {"a1": "卷一第一章", "a2": "卷一第二章", "a3": "卷一第三章", "b1": "卷二第一章", "b2": "卷二第二章"}
    create_package(package, {
        **sample_seed(), "lines": [], "nodes": [],
        "volumes": [{"id": "v1", "position": 0, "title": "卷一"}, {"id": "v2", "position": 1, "title": "卷二"}],
        "chapters": [
            {"id": chapter_id, "volumeId": "v1" if chapter_id.startswith("a") else "v2", "position": int(chapter_id[1]) - 1,
             "title": title, "text": f"{title}的正文。", "timePointId": None, "beats": []}
            for chapter_id, title in titles.items()
        ],
    })
    work = load_work(package)
    for chapter in work["chapters"]:
        save_chapter_summary(package, chapter["id"], chapter["version"], f"{chapter['title']}的摘要")

    expected = "前情提要：\n" + "\n".join(f"{titles[chapter_id]}：{titles[chapter_id]}的摘要" for chapter_id in ("a1", "a2", "a3", "b1"))
    assert agent_module._chapter_recap(work, str(package), "b2") == expected
    sent = asyncio.run(_capture_dispatch_messages(
        package, monkeypatch, context_text="", focus={"kind": "chapter", "id": "b2"}, include_recap=True,
    ))
    assert repr(expected)[1:-1] in sent


def test_dispatch_recap_requires_true_include_recap_flag(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    last_chapter_id = max(load_work(seeded)["chapters"], key=lambda row: (row["position"], row["id"]))["id"]
    omitted = asyncio.run(_capture_dispatch_messages(
        seeded, monkeypatch, context_text="", focus={"kind": "chapter", "id": last_chapter_id},
    ))
    assert "前情提要" not in omitted
    false_flag = asyncio.run(_capture_dispatch_messages(
        seeded, monkeypatch, context_text="", focus={"kind": "chapter", "id": last_chapter_id}, include_recap=False,
    ))
    assert "前情提要" not in false_flag
    enabled = asyncio.run(_capture_dispatch_messages(
        seeded, monkeypatch, context_text="", focus={"kind": "chapter", "id": last_chapter_id}, include_recap=True,
    ))
    assert "前情提要" in enabled


def test_author_work_does_not_expose_chapter_recap(seeded: Path) -> None:
    with TestClient(create_app()) as client:
        response = client.get("/work", params={"package": str(seeded)})
    assert response.status_code == 200
    assert all("chapter_summary" not in chapter for chapter in response.json()["chapters"])


def test_dispatch_instructions_include_forwarded_chosen_direction(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    chosen = asyncio.run(_capture_dispatch_messages(
        seeded, monkeypatch, context_text="", focus={"kind": "chapter", "id": "c1"},
        chosen_direction_id="action-only",
    ))
    assert "作者这一轮选定的方向 id：action-only" in chosen


def test_dispatch_instructions_omit_chosen_direction_when_not_forwarded(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    omitted = asyncio.run(_capture_dispatch_messages(
        seeded, monkeypatch, context_text="", focus={"kind": "chapter", "id": "c1"},
    ))
    assert "作者这一轮选定的方向 id" not in omitted


def test_dispatch_instructions_include_proposal_outcomes_with_names_and_reason(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    items = [
        append_item(
            seeded, thread_id="outcomes", round_id="prior", kind="text.replace",
            target={"chapter_id": chapter_id, "anchor": "原文"}, payload={"text": text},
            rationale="why", base={"text": "原文"},
        )
        for chapter_id, text in zip(
            ("c1", "c2", "c3", "c4"),
            ("采纳文本", "作者当前文本", "放弃文本", "待定文本"),
            strict=True,
        )
    ]
    update_status(seeded, items[0]["id"], "adopted")
    update_payload(seeded, items[1]["id"], {"text": "作者当前文本"})
    update_status(seeded, items[1]["id"], "adopted")
    update_status(seeded, items[2]["id"], "rejected", outcome_note="太直白了")

    rendered = asyncio.run(_capture_dispatch_messages(
        seeded, monkeypatch, context_text="", focus={"kind": "chapter", "id": "c1"},
        thread_id="outcomes",
    ))

    section_title = "这条对话最近的提议结局（最多 20 条，按创建顺序）："
    assert section_title in rendered
    assert "第 1 条｜text.replace｜入司｜已采纳" in rendered
    assert "第 2 条｜text.replace｜名册｜作者改过后采纳｜当前内容：作者当前文本" in rendered
    assert "第 3 条｜text.replace｜青绫纸｜放弃｜作者理由：太直白了" in rendered
    assert "第 4 条｜text.replace｜南市｜还在待定" in rendered
    outcome_section = rendered.split(section_title, 1)[1].split("', run_id=", 1)[0]
    # 「还在待定的提议」那一段每条带的是**提议**的 id（`decide_proposals` 认它，作者 10-11），不是作品里的 id：先拿掉再查。它是 uuid4
    # 那种小写十六进制串，碰巧含着「c1」这样两个字时会被当成章 id（10-12 门槛里就这么红过一次）。
    outcome_section = re.sub(r"id：[0-9a-f-]+", "", outcome_section)
    work = load_work(seeded)
    real_ids = {
        str(item["id"])
        for key in ("chapters", "nodes", "concepts", "relations", "materials", "timeNodes")
        for item in work.get(key, [])
    }
    assert all(real_id not in outcome_section for real_id in real_ids)


def test_dispatch_reports_an_undone_adoption_as_pending(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    # 撤回 = 回到采纳之前（作者 2026-09-23「撤销后可以再应用」）：下一轮喂给 AI 的结局按待处理报，
    # 不再说「采纳后已撤回」。走真撤回那一条路，不直接改库。
    from backend.change_set import revert_status
    item = append_item(
        seeded, thread_id="undone", round_id="prior", kind="text.replace",
        target={"chapter_id": "c1", "anchor": "原文"}, payload={"text": "撤回过的文本"},
        rationale="why", base={"text": "原文"},
    )
    update_status(seeded, item["id"], "adopted", {
        "kind": "chapter", "chapterId": "c1", "before": "原文", "after": "撤回过的文本",
        "contextBefore": "", "contextAfter": "",
    })
    revert_status(seeded, item["id"])

    rendered = asyncio.run(_capture_dispatch_messages(
        seeded, monkeypatch, context_text="", focus={"kind": "chapter", "id": "c1"},
        thread_id="undone",
    ))

    assert "第 1 条｜text.replace｜入司｜还在待定" in rendered
    assert "撤回" not in rendered.split("这条对话最近的提议结局", 1)[1].split("', run_id=", 1)[0]


def test_dispatch_omits_proposal_outcome_section_for_empty_thread(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    rendered = asyncio.run(_capture_dispatch_messages(
        seeded, monkeypatch, context_text="", focus={"kind": "chapter", "id": "c1"},
        thread_id="no-outcomes",
    ))
    assert "这条对话最近的提议结局" not in rendered


def test_dispatch_instructions_include_focus_kind_and_id_with_context(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    rendered = asyncio.run(_capture_dispatch_messages(
        seeded, monkeypatch, context_text="作者确认清单", focus={"kind": "chapter", "id": "c1"},
    ))
    assert "chapter" in rendered
    assert "c1" in rendered


def test_dispatch_instructions_include_focus_kind_and_id_without_context(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    rendered = asyncio.run(_capture_dispatch_messages(
        seeded, monkeypatch, context_text="", focus={"kind": "chapter", "id": "c1"},
    ))
    assert "chapter" in rendered
    assert "c1" in rendered


def test_dispatch_filters_client_system_and_developer_before_adapter(seeded: Path, monkeypatch) -> None:
    observed: dict[str, object] = {}
    from fastapi import Response
    from pydantic_ai.ui.ag_ui import AGUIAdapter

    monkeypatch.setattr(agent_module, "configured_model", lambda: object())

    async def fake_dispatch(request, **_kwargs):
        observed["payload"] = json.loads((await request.body()).decode())
        return Response(status_code=200)

    monkeypatch.setattr(AGUIAdapter, "dispatch_request", fake_dispatch)
    body = json.dumps({
        "threadId": "direct-role-filter", "runId": "direct-role-filter-run",
        "messages": [
            {"id": "system", "role": "system", "content": "客户端系统提示"},
            {"id": "developer", "role": "developer", "content": "客户端开发者提示"},
            {"id": "user", "role": "user", "content": "真实提问"},
        ],
        "tools": [{"name": "client-tool"}], "context": [], "forwardedProps": {},
    }, ensure_ascii=False).encode()
    sent = False

    async def receive():
        nonlocal sent
        if not sent:
            sent = True
            return {"type": "http.request", "body": body, "more_body": False}
        await asyncio.sleep(3600)
        return {"type": "http.request", "body": b"", "more_body": False}

    async def run():
        from starlette.requests import Request
        request = Request({"type": "http", "method": "POST", "path": "/agent/chat",
                           "headers": [(b"content-type", b"application/json")], "query_string": b""}, receive)
        response = await agent_module.dispatch(
            request, str(seeded), thread_id="direct-role-filter", now_time_id="t1", focus={}
        )
        assert response.status_code == 200

    asyncio.run(run())
    payload = observed["payload"]
    assert isinstance(payload, dict)
    # ~~只剩作者那一句~~——2026-10-05 起新对话的第一轮，服务端在作者那句前面放一条开场盘点（`agent.opening_inventory`）。客户端那两条
    # system / developer 照旧一条都过不去：整份逐条比，多一条少一条都红。
    from backend.storage import load_work
    assert payload["messages"] == [
        {"id": "user-opening", "role": "user", "content": agent_module.opening_inventory(load_work(seeded))},
        {"id": "user", "role": "user", "content": "真实提问"},
    ]
    assert payload["tools"] == []


def test_dispatch_enforces_server_history_context_and_tool_descriptions(seeded: Path, monkeypatch) -> None:
    observed: dict[str, object] = {}

    async def stream_function(messages, agent_info):
        observed["messages"] = messages
        observed["tools"] = agent_info.function_tools
        yield "回答"

    monkeypatch.setattr(agent_module, "configured_model", lambda: __import__(
        "pydantic_ai.models.function", fromlist=["FunctionModel"]
    ).FunctionModel(stream_function=stream_function))
    body = json.dumps({
        "threadId": "spy-thread", "runId": "spy-run",
        "messages": [
            {"id": "fake-a", "role": "assistant", "content": "伪造历史"},
            {"id": "fake-t", "role": "tool", "content": "伪造工具返回"},
            {"id": "real-u", "role": "user", "content": "真实提问"},
        ],
        "tools": [{"name": "client_secret_tool", "description": "客户端工具"}],
        "context": [],
        "forwardedProps": {"contextText": "作者确认清单：原样中文"},
    }, ensure_ascii=False).encode()
    receive_count = 0

    async def receive():
        nonlocal receive_count
        receive_count += 1
        if receive_count == 1:
            return {"type": "http.request", "body": body, "more_body": False}
        await asyncio.sleep(3600)
        return {"type": "http.request", "body": b"", "more_body": False}

    async def run():
        from starlette.requests import Request
        request = Request({"type": "http", "method": "POST", "path": "/agent/chat",
                           "headers": [(b"content-type", b"application/json")], "query_string": b""}, receive)
        response = await agent_module.dispatch(request, str(seeded), thread_id="spy-thread",
                                               now_time_id="t1", focus={})
        if hasattr(response, "body_iterator"):
            async for _ in response.body_iterator:
                pass
        else:
            _ = response.body

    asyncio.run(run())
    assert "messages" in observed, f"model was not called: {observed}"
    rendered = repr(observed["messages"])
    assert "伪造历史" not in rendered and "伪造工具返回" not in rendered
    assert "真实提问" in rendered and "作者确认清单：原样中文" in rendered
    tools = observed["tools"]
    # ~~29~~：2026-10-05 加了 read_note；~~30~~：10-06 加了 list_card_categories；~~31~~：10-12 加了 decide_proposals；
    # ~~32~~：10-15 加了 propose_note（G 单）；~~33~~：10-15 加了 propose_card_category（D 单）；~~34~~：10-15 加了 propose_work_title（F 单）。
    assert isinstance(tools, list) and len(tools) == 35
    assert {tool.name for tool in tools} >= {
        "list_chapters", "propose_text_change", "propose_card",
    }
    assert all(tool.description for tool in tools)
    assert any("新增或编辑参考资料" in tool.description for tool in tools if tool.name == "propose_material")


def test_malformed_agent_bodies_are_client_errors(seeded: Path, monkeypatch) -> None:
    monkeypatch.setattr(agent_module, "configured_model", lambda: "unused")
    client = TestClient(create_app(seeded))
    headers = {"x-agent-thread-id": "malformed", "x-agent-focus": "{}"}
    assert client.post("/agent/chat", headers=headers, content=b"").status_code == 400
    assert client.post("/agent/chat", headers=headers, content=b"not-json").status_code == 400
    response = client.post("/agent/chat", headers=headers,
                           content=json.dumps({"messages": "no"}).encode())
    assert response.status_code == 422
    assert "messages must be a list" in response.json()["detail"]


def test_a_chat_request_that_is_not_json_is_refused_before_the_model_is_asked(seeded: Path, monkeypatch) -> None:
    """跨站页面能发的「简单请求」（`text/plain`、或者不写类型，不带自定义头，对话 id 走查询参数）开不了一轮：pydantic-ai 2.44 起
    UI 适配器只收 `application/json`、别的回 415（作者 10-16 升级依赖时留着它）。不拦的话别的网页能替作者开一轮、花作者的额度，
    `canDecide` 也是请求体里自己填的。前端一律发 `application/json`（`transport.ts`），同一份请求换成它就照常跑完。"""
    asked: list[int] = []

    async def stream(_messages: Any, _info: Any):
        asked.append(1)
        yield "好"

    monkeypatch.setattr(agent_module, "configured_model", lambda: FunctionModel(stream_function=stream))
    client = TestClient(create_app(seeded))
    body = json.dumps({
        "threadId": "csrf", "runId": "csrf-run", "messages": [{"id": "csrf-msg", "role": "user", "content": "替作者开一轮"}],
        "tools": [], "context": [], "forwardedProps": {"canDecide": True},
    }, ensure_ascii=False).encode()
    for headers in ({"content-type": "text/plain"}, {}):
        response = client.post("/agent/chat?threadId=csrf", headers=headers, content=body)
        assert response.status_code == 415, response.text
    assert asked == []
    with sqlite3.connect(seeded / "collab.sqlite3") as conn:
        assert conn.execute("SELECT COUNT(*) FROM round WHERE thread_id = 'csrf'").fetchone() == (0,)

    response = client.post("/agent/chat?threadId=csrf", headers={"content-type": "application/json"}, content=body)
    assert response.status_code == 200 and "RUN_FINISHED" in response.text, response.text
    assert asked == [1]
    with sqlite3.connect(seeded / "collab.sqlite3") as conn:
        assert conn.execute("SELECT COUNT(*) FROM round WHERE thread_id = 'csrf'").fetchone() == (1,)


def test_changed_focus_reaches_stream_and_keeps_thread_history(seeded: Path, monkeypatch) -> None:
    package = seeded
    save_round(
        package,
        thread_id="t",
        round_id="first",
        focus={"kind": "chapter", "id": "c1"},
        user_message="q",
        context_text="",
        messages=[],
        tool_calls=[],
    )
    monkeypatch.setattr(
        agent_module,
        "configured_model",
        lambda: TestModel(call_tools=[], custom_output_text="reply"),
    )
    client = TestClient(create_app(package))
    response = client.post(
        "/agent/chat",
        headers={
            "content-type": "application/json",
            "x-agent-thread-id": "t",
            "x-agent-focus": json.dumps({"kind": "chapter", "id": "c2"}),
        },
        content=json.dumps({
            "threadId": "t",
            "runId": "changed-focus-run",
            "messages": [{"id": "changed-focus-message", "role": "user", "content": "q2"}],
            "tools": [],
            "context": [],
            "forwardedProps": {},
        }).encode(),
    )
    assert response.status_code == 200, response.text
    with sqlite3.connect(package / "collab.sqlite3") as conn:
        assert conn.execute("SELECT count(*) FROM round WHERE thread_id='t'").fetchone()[0] == 2
        assert json.loads(
            conn.execute("SELECT focus_json FROM thread WHERE id='t'").fetchone()[0]
        ) == {"kind": "chapter", "id": "c1"}


def test_matching_focus_header_is_used_for_the_existing_thread(seeded: Path, monkeypatch) -> None:
    save_round(seeded, thread_id="header-focus", round_id="first", focus={"id": "c1"},
               user_message="q", context_text="", messages=[], tool_calls=[])
    monkeypatch.setattr(agent_module, "configured_model", lambda: TestModel())
    response = TestClient(create_app(seeded)).post(
        "/agent/chat?focus=%7B%22id%22%3A%22c2%22%7D",
        headers={"content-type": "application/json", "x-agent-thread-id": "header-focus", "x-agent-focus": json.dumps({"id": "c1"})},
        content=json.dumps({"threadId": "header-focus", "runId": "header-focus-run",
                           "messages": [{"id": "header-focus-msg", "role": "user", "content": "q2"}],
                           "tools": [], "context": [], "forwardedProps": {}}).encode(),
    )
    assert response.status_code == 200, response.text


def test_now_time_header_reaches_a_real_read_tool(seeded: Path, monkeypatch) -> None:
    monkeypatch.setattr(agent_module, "configured_model", lambda: TestModel(call_tools=["read_timeline"]))
    response = TestClient(create_app(seeded)).post(
        "/agent/chat?nowTimeId=t2",
        headers={"content-type": "application/json", "x-agent-thread-id": "header-now", "x-agent-focus": "{}",
                 "x-agent-now-time-id": "t1"},
        content=json.dumps({"threadId": "header-now", "runId": "header-now-run",
                           "messages": [{"id": "header-now-msg", "role": "user", "content": "找夜"}],
                           "tools": [], "context": [], "forwardedProps": {}}).encode(),
    )
    assert response.status_code == 200, response.text
    with sqlite3.connect(seeded / "collab.sqlite3") as conn:
        row = conn.execute(
            "SELECT result_json FROM tool_call WHERE round_id != '' ORDER BY id DESC LIMIT 1"
        ).fetchone()
    assert row is not None
    result = json.loads(row[0])
    assert result["now"] == {"id": "t1", "title": "入司夜", "order": 2}


def test_server_history_is_loaded_in_chronological_order_and_sent_to_model(
    seeded: Path, monkeypatch,
) -> None:
    save_round(seeded, thread_id="history", round_id="r1", focus={}, user_message="第一问",
               context_text="", messages=[
                   ModelRequest(parts=[UserPromptPart(content="第一问")]),
                   ModelResponse(parts=[TextPart(content="第一答")]),
               ], tool_calls=[])
    save_round(seeded, thread_id="history", round_id="r2", focus={}, user_message="第二问",
               context_text="", messages=[
                   ModelRequest(parts=[UserPromptPart(content="第二问")]),
                   ModelResponse(parts=[TextPart(content="第二答")]),
               ], tool_calls=[])
    observed: dict[str, object] = {}

    async def stream_function(messages, _agent_info):
        observed["messages"] = messages
        yield "第三答"

    function_model = __import__(
        "pydantic_ai.models.function", fromlist=["FunctionModel"]
    ).FunctionModel(stream_function=stream_function)
    monkeypatch.setattr(agent_module, "configured_model", lambda: function_model)
    run_agui_dispatch(seeded, "history", "r3", "第三问")
    rendered = repr(observed["messages"])
    assert rendered.index("第一问") < rendered.index("第一答")
    assert rendered.index("第一答") < rendered.index("第二问")
    assert rendered.index("第二问") < rendered.index("第二答")
    assert rendered.index("第二答") < rendered.index("第三问")


def test_thread_focus_no_longer_pinned(tmp_path: Path) -> None:
    package = tmp_path / "book.navelstar"
    package.mkdir()
    save_round(
        package,
        thread_id="t",
        round_id="r1",
        focus={"kind": "chapter", "id": "c1"},
        user_message="q1",
        context_text="",
        messages=[],
        tool_calls=[],
    )
    save_round(
        package,
        thread_id="t",
        round_id="r2",
        focus={"kind": "chapter", "id": "c2"},
        user_message="q2",
        context_text="",
        messages=[],
        tool_calls=[],
    )
    with sqlite3.connect(package / "collab.sqlite3") as conn:
        round_focuses = {
            row[0]: json.loads(row[1])
            for row in conn.execute("SELECT id, focus_json FROM round WHERE thread_id='t'")
        }
        thread_focus = json.loads(
            conn.execute("SELECT focus_json FROM thread WHERE id='t'").fetchone()[0]
        )
    assert round_focuses == {
        "r1": {"kind": "chapter", "id": "c1"},
        "r2": {"kind": "chapter", "id": "c2"},
    }
    assert thread_focus == {"kind": "chapter", "id": "c1"}


def test_collaboration_records_are_outside_work_database(tmp_path: Path) -> None:
    package = tmp_path / "book.navelstar"
    package.mkdir()
    save_round(package, thread_id="t", round_id="r", focus={"id": "c"}, user_message="q",
               context_text="context", messages=[], tool_calls=[{"name": "x", "arguments": {}, "result": {"ok": True}}])
    history = load_history(package, "t")
    assert len(history) == 1
    assert isinstance(history[0], ModelRequest)
    assert [part.content for part in history[0].parts if isinstance(part, UserPromptPart)] == ["q"]
    with sqlite3.connect(package / "collab.sqlite3") as conn:
        assert {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")} >= {
            "thread", "round", "context_snapshot", "tool_call",
        }

@pytest.mark.parametrize("tool", ["semantic", "style"])
def test_stale_changed_paragraph_is_not_silently_dropped(monkeypatch: Any, tmp_path: Path, tool: str) -> None:
    deps = agent_module.AgentDeps(work={"chapters": [{"id": "c1", "text": "新开头内容"}]}, now_time_id=None, focus={}, package=str(tmp_path / "book"), thread_id="t", round_id="r")
    async def stale(*args: Any, **kwargs: Any) -> dict[str, Any]:
        return {"available": True, "stale": True, "hits": [{"kind": "chapter", "id": "c1", "field": "text", "score": .8, "excerpt": "旧开头内容"}]}
    monkeypatch.setattr(agent_module, "semantic_search", stale)
    fn = _semantic_search_tool if tool == "semantic" else agent_module.find_style_examples_tool
    result = fn(cast(Any, SimpleNamespace(deps=deps)), "内容")
    assert result["mode"] == "stale" and result["hits"]
    assert result["hits"][0]["position"] == "changed"

@pytest.mark.parametrize("tool", ["semantic", "style"])
def test_available_empty_semantic_index_is_not_unavailable(monkeypatch: Any, tmp_path: Path, tool: str) -> None:
    deps = agent_module.AgentDeps(work={"chapters": []}, now_time_id=None, focus={}, package=str(tmp_path / "book"), thread_id="t", round_id="r")
    async def empty(*args: Any, **kwargs: Any) -> dict[str, Any]: return {"available": True, "stale": False, "hits": []}
    monkeypatch.setattr(agent_module, "semantic_search", empty)
    fn = _semantic_search_tool if tool == "semantic" else agent_module.find_style_examples_tool
    result = fn(cast(Any, SimpleNamespace(deps=deps)), "不存在")
    assert result["mode"] == "semantic" and "不可用" not in result["reason"]

def test_search_tools_request_headroom_before_filtering(monkeypatch: Any, tmp_path: Path) -> None:
    calls: list[int] = []
    deps = agent_module.AgentDeps(work={"chapters": [{"id": "c1", "text": "正文"}]}, now_time_id=None, focus={}, package=str(tmp_path / "book"), thread_id="t", round_id="r")
    async def fake(*args: Any, **kwargs: Any) -> dict[str, Any]:
        calls.append(int(args[2])); return {"available": True, "stale": False, "hits": [{"kind": "concept", "id": f"k{i}"} for i in range(3)] + [{"kind": "chapter", "id": "c1", "field": "text", "excerpt": "正文", "score": .8}]}
    monkeypatch.setattr(agent_module, "semantic_search", fake)
    for fn in (_semantic_search_tool, agent_module.find_style_examples_tool):
        result = fn(cast(Any, SimpleNamespace(deps=deps)), "正文", limit=1)
        assert result["hits"] and result["hits"][0]["chapter_id"] == "c1"
    assert calls == [20, 20]

def test_find_style_examples_stale_mode_is_explicit(monkeypatch: Any, tmp_path: Path) -> None:
    deps = agent_module.AgentDeps(work={"chapters": []}, now_time_id=None, focus={}, package=str(tmp_path / "book"), thread_id="t", round_id="r")
    async def stale(*args: Any, **kwargs: Any) -> dict[str, Any]: return {"available": True, "stale": True, "hits": []}
    monkeypatch.setattr(agent_module, "semantic_search", stale)
    result = agent_module.find_style_examples_tool(cast(Any, SimpleNamespace(deps=deps)), "场面")
    assert result["mode"] == "stale" and "过期" in result["reason"]

def test_find_style_examples_filters_stale_changed_hits_by_viewpoint(monkeypatch: Any, tmp_path: Path) -> None:
    deps = agent_module.AgentDeps(work={
        "concepts": [{"id": "c-view", "title": "北衙", "aliases": ["玄司府"]}],
        "chapters": [{"id": "ch", "text": "当前正文里没有旧摘录对应的段落。"}],
    }, now_time_id=None, focus={}, package=str(tmp_path / "book"), thread_id="t", round_id="r")
    async def stale(*args: Any, **kwargs: Any) -> dict[str, Any]:
        return {"available": True, "stale": True, "hits": [
            {"kind": "chapter", "id": "ch", "field": "text", "score": .9, "excerpt": "旧摘录北衙"},
            {"kind": "chapter", "id": "ch", "field": "text", "score": .8, "excerpt": "旧摘录无关人物"},
        ]}
    monkeypatch.setattr(agent_module, "semantic_search", stale)
    result = agent_module.find_style_examples_tool(cast(Any, SimpleNamespace(deps=deps)), "场面", viewpoint_card_id="c-view")
    assert len(result["hits"]) == 1
    assert result["hits"][0]["position"] == "changed"
    assert "北衙" in result["hits"][0]["excerpt"]


def test_writing_rule_proposal_rejects_blank_text(seeded: Path) -> None:
    before = list_items(seeded)
    deps = agent_module.AgentDeps(work=load_work(seeded), now_time_id="t1", focus={}, package=str(seeded), thread_id="wr", round_id="r")
    for text in ("", "   "):
        result = agent_module.propose_writing_rule_tool(cast(Any, SimpleNamespace(deps=deps)), text=text, rationale="因为")
        assert result["error"] == "invalid_target"
    assert list_items(seeded) == before


def test_writing_rule_proposal_stays_out_of_work_and_is_listed(seeded: Path) -> None:
    from backend.storage import load_work
    before = load_work(seeded)
    deps = agent_module.AgentDeps(work=before, now_time_id="t1", focus={}, package=str(seeded), thread_id="wr", round_id="r1")
    result = agent_module.propose_writing_rule_tool(cast(Any, SimpleNamespace(deps=deps)), text="  守则一  ", rationale="因为")
    assert load_work(seeded) == before
    assert result["item"]["kind"] == "writing.rule.add"
    assert list_items(seeded)[0]["target"]["text"] == "守则一"


def test_writing_rule_application_is_recorded_and_malformed_is_rejected(seeded: Path) -> None:
    from backend.change_set import append_item
    created = append_item(seeded, thread_id="wr", round_id="r1", kind="writing.rule.add", target={"ruleId": "r1", "text": "守则"}, payload={"ruleId": "r1", "text": "守则"}, rationale="r", base={"exists": False, "ruleId": "r1"})
    client = TestClient(create_app(seeded))
    bad = client.patch(f"/change-items/{created['id']}/status", json={"status": "adopted", "application": {"kind": "writingRuleAdd", "ruleId": "r1"}})
    assert bad.status_code == 422
    good = client.patch(f"/change-items/{created['id']}/status", json={"status": "adopted", "application": {"kind": "writingRuleAdd", "ruleId": "r1", "text": "守则"}})
    assert good.status_code == 200
    assert good.json()["status"] == "adopted"
    assert good.json()["application"] == {"kind": "writingRuleAdd", "ruleId": "r1", "text": "守则"}


def test_writing_rule_application_rejects_blank_proposal_text(seeded: Path) -> None:
    from backend.change_set import append_item, get_item
    created = append_item(seeded, thread_id="wr", round_id="r", kind="writing.rule.add", target={"ruleId": "r", "text": "   "}, payload={"ruleId": "r", "text": "   "}, rationale="r", base={})
    response = TestClient(create_app(seeded)).patch(f"/change-items/{created['id']}/status", json={"status": "adopted", "application": {"kind": "writingRuleAdd", "ruleId": "r", "text": "   "}})
    assert response.status_code == 422
    item = get_item(seeded, created["id"]); assert item is not None and item["status"] == "pending"


def test_material_add_application_rejects_blank_proposal_title(seeded: Path) -> None:
    from backend.change_set import append_item, get_item
    payload = {"materialId": "m", "title": "   ", "body": "正文", "useWhen": "提示", "afterId": None}
    created = append_item(seeded, thread_id="mat", round_id="r", kind="material.add", target=payload, payload=payload, rationale="r", base={})
    response = TestClient(create_app(seeded)).patch(f"/change-items/{created['id']}/status", json={"status": "adopted", "application": {"kind": "materialAdd", **payload}})
    assert response.status_code == 422
    item = get_item(seeded, created["id"]); assert item is not None and item["status"] == "pending"


def test_material_edit_application_rejects_null_before_value(seeded: Path) -> None:
    from backend.change_set import append_item, get_item
    created = append_item(seeded, thread_id="mat", round_id="r", kind="material.edit", target={"materialId": "m"}, payload={"materialId": "m", "after": {"body": "新"}}, rationale="r", base={})
    response = TestClient(create_app(seeded)).patch(f"/change-items/{created['id']}/status", json={"status": "adopted", "application": {"kind": "materialEdit", "materialId": "m", "before": {"body": None}, "after": {"body": "新"}}})
    assert response.status_code == 422
    item = get_item(seeded, created["id"]); assert item is not None and item["status"] == "pending"


def test_writing_rule_application_rejects_blank_text_and_stays_pending(seeded: Path) -> None:
    from backend.change_set import append_item, get_item

    created = append_item(
        seeded, thread_id="wr", round_id="r1", kind="writing.rule.add",
        target={"ruleId": "r1", "text": "守则"},
        payload={"ruleId": "r1", "text": "守则"},
        rationale="r", base={"exists": False, "ruleId": "r1"},
    )
    with TestClient(create_app(seeded)) as client:
        for text in ("   ", ""):
            response = client.patch(
                f"/change-items/{created['id']}/status",
                json={"status": "adopted", "application": {
                    "kind": "writingRuleAdd", "ruleId": "r1", "text": text,
                }},
            )
            assert response.status_code == 422
            assert response.json()["error"] == "bad_application"
    item = get_item(seeded, created["id"])
    assert item is not None
    assert item["status"] == "pending"


def test_identical_writing_rule_text_shares_variant_group(seeded: Path) -> None:
    for round_id in ("r1", "r2"):
        deps = agent_module.AgentDeps(work=load_work(seeded), now_time_id="t1", focus={}, package=str(seeded), thread_id="wr", round_id=round_id)
        agent_module.propose_writing_rule_tool(cast(Any, SimpleNamespace(deps=deps)), text="守则", rationale="因为")
    items = list_items(seeded)
    assert len(items) == 2
    assert items[0]["variantGroup"] == items[1]["variantGroup"]


def _material_add(deps: agent_module.AgentDeps, title: str, body: str, use_when: str, after_id: str | None = None, rationale: str = "") -> dict[str, Any]:
    return agent_module.propose_material_tool(cast(Any, SimpleNamespace(deps=deps)), "add", id=None, title=title, body=body, use_when=use_when, after_id=after_id, rationale=rationale)


def _material_edit(deps: agent_module.AgentDeps, id: str, body: str | None = None, use_when: str | None = None, rationale: str = "") -> dict[str, Any]:
    return agent_module.propose_material_tool(cast(Any, SimpleNamespace(deps=deps)), "edit", id=id, title=None, body=body, use_when=use_when, after_id=None, rationale=rationale)


def _time_point_add(deps: agent_module.AgentDeps, parent_id: str | None, after_id: str | None, title: str, description: str | None = None, rationale: str = "") -> dict[str, Any]:
    return agent_module.propose_time_point_tool(cast(Any, SimpleNamespace(deps=deps)), "add", id=None, parent_id=parent_id, after_id=after_id, title=title, description=description, rationale=rationale)


def _time_point_move(deps: agent_module.AgentDeps, id: str, parent_id: str | None, after_id: str | None, rationale: str) -> dict[str, Any]:
    return agent_module.propose_time_point_tool(cast(Any, SimpleNamespace(deps=deps)), "move", id=id, parent_id=parent_id, after_id=after_id, title=None, description=None, rationale=rationale)


def _time_point_rename(deps: agent_module.AgentDeps, id: str, title: str | None = None, description: str | None = None, rationale: str = "") -> dict[str, Any]:
    return agent_module.propose_time_point_tool(cast(Any, SimpleNamespace(deps=deps)), "edit", id=id, parent_id=None, after_id=None, title=title, description=description, rationale=rationale)


def _time_point_remove(deps: agent_module.AgentDeps, id: str, rationale: str) -> dict[str, Any]:
    return agent_module.propose_time_point_tool(cast(Any, SimpleNamespace(deps=deps)), "remove", id=id, parent_id=None, after_id=None, title=None, description=None, rationale=rationale)


def test_material_edit_proposal_captures_before_and_does_not_write(seeded: Path) -> None:
    work = load_work(seeded)
    material = work["materials"][0]
    deps = agent_module.AgentDeps(work=work, now_time_id=None, focus={}, package=str(seeded), thread_id="mat", round_id="r1")
    result = _material_edit(deps, material["id"], body="新正文", use_when="新提示", rationale="改")
    assert load_work(seeded) == work
    item = result["item"]
    assert item["kind"] == "material.edit"
    # ~~两格（正文、使用提示）~~：H 单（10-15）起 edit 也能改标题，before 记三格的现值（卡上「只比要改的那几格」从这里取）。
    assert item["payload"]["before"] == {
        "title": material["title"], "body": material.get("body", ""), "useWhen": material.get("useWhen", ""),
    }


def test_material_edit_payload_after_preserves_selected_fields_and_rejects_empty(seeded: Path) -> None:
    material = load_work(seeded)["materials"][0]
    cases = [({"body": "新正文"}, "新正文", None), ({"useWhen": "新提示"}, None, "新提示"), ({"body": "新正文", "useWhen": "新提示"}, "新正文", "新提示")]
    for index, (expected, body, use_when) in enumerate(cases):
        deps = agent_module.AgentDeps(work=load_work(seeded), now_time_id=None, focus={}, package=str(seeded), thread_id="after", round_id=f"r{index}")
        result = _material_edit(deps, material["id"], body=body, use_when=use_when, rationale="改")
        assert result["item"]["payload"]["after"] == expected
    deps = agent_module.AgentDeps(work=load_work(seeded), now_time_id=None, focus={}, package=str(seeded), thread_id="after", round_id="empty")
    result = _material_edit(deps, material["id"], rationale="改")
    assert result["error"] == "invalid_target"
    assert len(list_items(seeded)) == 3


def test_material_edit_variant_groups_include_changed_fields(seeded: Path) -> None:
    work = load_work(seeded)
    material = work["materials"][0]
    def propose(round_id: str, body: str | None, use_when: str | None) -> str:
        deps = agent_module.AgentDeps(work=work, now_time_id=None, focus={}, package=str(seeded), thread_id="fields", round_id=round_id)
        return _material_edit(deps, material["id"], body=body, use_when=use_when, rationale="改")["item"]["variantGroup"]
    body_only = propose("b1", "正文", None)
    use_only = propose("u1", None, "提示")
    body_only_again = propose("b2", "正文2", None)
    both = propose("both", "正文3", "提示3")
    assert body_only != use_only
    assert body_only == body_only_again
    assert both != body_only


def test_material_edit_application_and_invalid_shapes(seeded: Path) -> None:
    from backend.change_set import append_item
    created = append_item(seeded, thread_id="mat", round_id="r1", kind="material.edit", target={"materialId": "m1"}, payload={"materialId": "m1", "after": {"body": "新"}}, rationale="r", base={})
    client = TestClient(create_app(seeded))
    valid = {"kind": "materialEdit", "materialId": "m1", "before": {"body": "旧"}, "after": {"body": "新"}}
    adopted = client.patch(f"/change-items/{created['id']}/status", json={"status": "adopted", "application": valid})
    assert adopted.status_code == 200
    assert adopted.json()["status"] == "adopted"
    assert adopted.json()["application"] == valid
    created2 = append_item(seeded, thread_id="mat", round_id="r2", kind="material.edit", target={"materialId": "m1"}, payload={"materialId": "m1", "after": {"body": "新"}}, rationale="r", base={})
    for bad in [
        {**valid, "unexpected": True},
        {**valid, "after": {"body": None}},
        {**valid, "after": {"body": "新", "extra": "x"}},
        {**valid, "before": {"body": None}},
        {**valid, "before": {"body": "旧", "extra": "x"}},
    ]:
        response = client.patch(f"/change-items/{created2['id']}/status", json={"status": "adopted", "application": bad})
        assert response.status_code == 422


def test_material_edit_different_materials_do_not_share_variant_group(seeded: Path) -> None:
    work = load_work(seeded)
    materials = work["materials"][:2]
    groups = []
    for material in materials:
        deps = agent_module.AgentDeps(work=work, now_time_id=None, focus={}, package=str(seeded), thread_id="mat", round_id=material["id"])
        groups.append(_material_edit(deps, material["id"], body="改", rationale="改")["item"]["variantGroup"])
    assert groups[0] != groups[1]


def test_material_edit_same_material_shares_variant_group(seeded: Path) -> None:
    work = load_work(seeded)
    material = work["materials"][0]
    for round_id, body in (("r1", "甲"), ("r2", "乙")):
        deps = agent_module.AgentDeps(work=work, now_time_id=None, focus={}, package=str(seeded), thread_id="mat", round_id=round_id)
        _material_edit(deps, material["id"], body=body, rationale="改")
    items = list_items(seeded)
    assert items[-1]["variantGroup"] == items[-2]["variantGroup"]


def test_material_edit_missing_material_is_honest_and_does_not_append(seeded: Path) -> None:
    deps = agent_module.AgentDeps(work=load_work(seeded), now_time_id=None, focus={}, package=str(seeded), thread_id="mat", round_id="r1")
    result = _material_edit(deps, "missing", body="新", rationale="改")
    assert result["error"] == "invalid_target"
    assert list_items(seeded) == []


def test_material_add_uses_one_minted_id_everywhere(seeded: Path, monkeypatch) -> None:
    values = iter(("m-1", "m-2"))
    monkeypatch.setattr(agent_tools_module, "_new_ulid", lambda: next(values))
    deps = agent_module.AgentDeps(work=load_work(seeded), now_time_id=None, focus={}, package=str(seeded), thread_id="add", round_id="r1")
    first = _material_add(deps, "标题", "正文", "提示", rationale="r")
    item = first["item"]
    assert item["target"]["materialId"] == item["payload"]["materialId"] == item["base"]["materialId"] == "m-1"
    second = _material_add(deps, "标题2", "正文", "提示", rationale="r")
    assert second["item"]["payload"]["materialId"] == "m-2"


def test_material_add_payload_is_persisted_without_writing_work(seeded: Path, monkeypatch) -> None:
    from backend.change_set import get_item

    work = load_work(seeded)
    anchor = work["materials"][0]["id"]
    monkeypatch.setattr(agent_tools_module, "_new_ulid", lambda: "minted-material-id")
    deps = agent_module.AgentDeps(work=work, now_time_id=None, focus={}, package=str(seeded), thread_id="add", round_id="a1")
    result = _material_add(deps, "标题", "正文", "使用提示", anchor, "理由")
    expected = {"materialId": "minted-material-id", "title": "标题", "body": "正文", "useWhen": "使用提示", "afterId": anchor}
    assert result["item"]["kind"] == "material.add"
    assert result["item"]["payload"] == expected
    assert load_work(seeded) == work
    assert list_items(seeded)[0]["payload"] == expected
    stored = get_item(seeded, result["item"]["id"])
    assert stored is not None
    assert stored["payload"] == expected


@pytest.mark.parametrize("after_id", [None, "anchor"])
def test_material_add_application_is_recorded(seeded: Path, after_id: str | None) -> None:
    from backend.change_set import append_item

    item = append_item(seeded, thread_id="add", round_id="a1", kind="material.add", target={"materialId": "m-new", "title": "标题", "body": "正文", "useWhen": "提示", "afterId": after_id}, payload={"materialId": "m-new", "title": "标题", "body": "正文", "useWhen": "提示", "afterId": after_id}, rationale="r", base={})
    application = {"kind": "materialAdd", "materialId": "m-new", "title": "标题", "body": "正文", "useWhen": "提示", "afterId": after_id}
    with TestClient(create_app(seeded)) as client:
        response = client.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": application})
    assert response.status_code == 200
    assert response.json()["status"] == "adopted"
    assert response.json()["application"] == application


@pytest.mark.parametrize("case", ["missing", "extra", "title-null", "body-null", "after-number", "blank"])
def test_material_add_application_rejects_invalid_shape(seeded: Path, case: str) -> None:
    from backend.change_set import append_item, get_item

    item = append_item(seeded, thread_id="add", round_id="a1", kind="material.add", target={}, payload={}, rationale="r", base={})
    application: dict[str, Any] = {"kind": "materialAdd", "materialId": "m-new", "title": "标题", "body": "正文", "useWhen": "提示", "afterId": None}
    if case == "missing":
        del application["useWhen"]
    elif case == "extra":
        application["extra"] = "x"
    else:
        key, value = {"title-null": ("title", None), "body-null": ("body", None), "after-number": ("afterId", 3), "blank": ("title", "   ")}[case]
        application[key] = value
    with TestClient(create_app(seeded)) as client:
        response = client.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": application})
    assert response.status_code == 422
    assert response.json()["error"] == "bad_application"
    stored = get_item(seeded, item["id"])
    assert stored is not None and stored["status"] == "pending"


@pytest.mark.parametrize("title,after_id", [("", None), ("   ", None), ("标题", "missing")])
def test_material_add_refuses_invalid_target_without_proposal(seeded: Path, title: str, after_id: str | None) -> None:
    work = load_work(seeded)
    deps = agent_module.AgentDeps(work=work, now_time_id=None, focus={}, package=str(seeded), thread_id="add", round_id="a1")
    result = _material_add(deps, title, "正文", "提示", after_id, "理由")
    assert result["error"] == "invalid_target"
    assert result["message"]
    assert list_items(seeded) == []
    assert load_work(seeded) == work


def test_revert_rejects_item_changed_from_adopted_to_rejected(seeded: Path) -> None:
    from backend.change_set import append_item, get_item
    item = append_item(seeded, thread_id="wr", round_id="r", kind="writing.rule.add", target={"ruleId": "r", "text": "守则"}, payload={"ruleId": "r", "text": "守则"}, rationale="r", base={})
    with TestClient(create_app(seeded)) as client:
        assert client.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": {"kind": "writingRuleAdd", "ruleId": "r", "text": "守则"}}).status_code == 200
        assert client.patch(f"/change-items/{item['id']}/status", json={"status": "rejected"}).status_code == 200
        response = client.post(f"/change-items/{item['id']}/revert")
    assert response.status_code == 409
    assert response.json()["error"] == "not_adopted"
    stored = get_item(seeded, item["id"])
    assert stored is not None and stored["status"] == "rejected"


def test_material_add_variant_groups_normalize_title_and_separate_titles(seeded: Path) -> None:
    groups = []
    for index, title in enumerate((" 标题 一 ", "标题 一", "标题\t 一", "标题二")):
        deps = agent_module.AgentDeps(work=load_work(seeded), now_time_id=None, focus={}, package=str(seeded), thread_id="add", round_id=f"a{index}")
        result = _material_add(deps, title, "正文", "提示", rationale="理由")
        groups.append(result["item"]["variantGroup"])
    assert groups[0] == groups[1] == groups[2]
    assert groups[0] != groups[3]



@pytest.fixture(params=[False, True])
def address_check_work(request: pytest.FixtureRequest) -> dict[str, Any]:
    shen = {"id": "shen", "title": "沈砚", "aliases": [], "addressForms": [{"speakerCardId": "wu", "addresseeCardId": "shen", "form": "大人"}, {"speakerCardId": "shen", "addresseeCardId": "wu", "form": "伍长"}], "existsFrom": None, "existsUntil": None}
    wu: dict[str, Any] = {"id": "wu", "title": "伍长", "aliases": [], "addressForms": [], "existsFrom": None, "existsUntil": None}
    cheng: dict[str, Any] = {"id": "cheng", "title": "程录事", "aliases": [], "addressForms": [], "existsFrom": None, "existsUntil": None}
    return {"chapters": [{"id": "c3", "text": "正文"}], "concepts": [cheng, wu, shen] if request.param else [shen, wu, cheng]}

def test_check_draft_default_at_prefers_chapter_pin(address_check_work: dict[str, Any]) -> None:
    work = {**address_check_work, "timeNodes": [{"id": "t1", "kind": "point", "position": 0}, {"id": "t2", "kind": "point", "position": 1}], "chapters": [{"id": "c3", "timePointId": "t1", "text": ""}], "concepts": [{"id": "shen", "title": "沈砚", "aliases": [], "existsFrom": "t2", "existsUntil": None}]}
    result = agent_tools_module.check_draft(work, "c3", "沈砚", at=None, now_time_id="t2")
    assert any(issue["kind"] == "not_yet_present" for issue in result["issues"])


def test_check_draft_not_yet_present_is_not_reported_at_entry_time(address_check_work: dict[str, Any]) -> None:
    work = {**address_check_work, "concepts": [{**address_check_work["concepts"][0], "existsFrom": "t2"}]}
    result = agent_tools_module.check_draft(work, "c3", "沈砚", at="t2")
    assert all(issue["kind"] != "not_yet_present" for issue in result["issues"])


@pytest.mark.parametrize("draft", [
    "「沈砚。」值夜的伍长把灯笼又举高了一寸。", "伍长低声说：“沈砚，……”", "伍长对沈砚说：“沈砚，……”",
])
def test_check_draft_no_longer_checks_address_forms(address_check_work: dict[str, Any], draft: str) -> None:
    """~~称谓对不对~~（作者 10-06「彻底删除称谓字段」，作者定的第 1 条：检查草稿里称谓那一项去掉）。

    这几句从前各报一条「称谓应为『大人』」（夹具里伍长叫沈砚该叫「大人」）；卡上就算还挂着一份老的称谓数据，现在一条都不报。
    """
    result = agent_tools_module.check_draft(address_check_work, "c3", draft, at="origin")
    assert result["issues"] == []


def test_check_draft_missing_chapter_is_not_a_fake_empty_check(address_check_work: dict[str, Any]) -> None:
    result = agent_tools_module.check_draft(address_check_work, "missing", "「沈砚。」", at="origin")
    assert result == {"found": False, "reason": "找不到章「missing」"}

def test_read_writing_rules_uses_loaded_camel_case_metadata(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    client.post('/writing-rules', json={'text': '只写已确认事实'})
    work = load_work(seeded)
    deps = agent_module.AgentDeps(work=work, now_time_id=None, focus={}, package=str(seeded), thread_id='metadata', round_id='r')
    result = agent_module.read_writing_rules_tool(cast(Any, SimpleNamespace(deps=deps)), at=None)
    rule = next(item for item in result['rules'] if item['text'] == '只写已确认事实')
    stored = next(item for item in work['writingRules'] if item['text'] == '只写已确认事实')
    assert rule['source'] is None
    assert rule['updated_at'] == stored['updatedAt']
    assert result['version'] == stored['updatedAt']


def test_read_writing_rules_tool_is_shared_across_threads(seeded: Path) -> None:
    TestClient(create_app(seeded)).post('/writing-rules', json={'text': '跨对话可见'})
    work = load_work(seeded)
    results = []
    for thread_id in ('thread-A', 'thread-B'):
        deps = agent_module.AgentDeps(work=work, now_time_id=None, focus={}, package=str(seeded), thread_id=thread_id, round_id=f'{thread_id}-r')
        results.append(agent_module.read_writing_rules_tool(cast(Any, SimpleNamespace(deps=deps)), at=thread_id))
    assert all(item['text'] for result in results for item in result['rules'])
    assert [result['rules'][0]['text'] for result in results] == ['跨对话可见', '跨对话可见']


def test_duplicate_paragraph_hits_use_index_and_survive_stale(monkeypatch: Any, tmp_path: Path) -> None:
    deps = agent_module.AgentDeps(work={"chapters": [{"id": "c1", "text": "「是。」\n\n沈砚点头。\n\n「是。」"}]}, now_time_id=None, focus={}, package=str(tmp_path / "book"), thread_id="t", round_id="r")
    async def fake(*args: Any, **kwargs: Any) -> dict[str, Any]:
        return {"available": True, "stale": bool(kwargs.get("stale")), "hits": [{"kind": "chapter", "id": "c1", "field": "text", "score": .9, "excerpt": "「是。」", "paragraph_start": 2}]}
    monkeypatch.setattr(agent_module, "semantic_search", fake)
    fresh = _semantic_search_tool(cast(Any, SimpleNamespace(deps=deps)), "是")
    assert fresh["hits"][0]["paragraph_start"] == 2
    async def stale(*args: Any, **kwargs: Any) -> dict[str, Any]:
        return {"available": True, "stale": True, "hits": [{"kind": "chapter", "id": "c1", "field": "text", "score": .9, "excerpt": "「是。」", "paragraph_start": 2}]}
    monkeypatch.setattr(agent_module, "semantic_search", stale)
    result = _semantic_search_tool(cast(Any, SimpleNamespace(deps=deps)), "是")
    assert result["hits"][0]["paragraph_start"] == 2
    assert result["hits"][0].get("position") != "changed"


def test_filtered_hits_also_report_truncated(monkeypatch: Any, tmp_path: Path) -> None:
    deps = agent_module.AgentDeps(work={"chapters": [{"id": f"c{i}", "text": f"段落{i}"} for i in range(5)]}, now_time_id=None, focus={}, package=str(tmp_path / "book"), thread_id="t", round_id="r")
    async def fake(*args: Any, **kwargs: Any) -> dict[str, Any]:
        return {"available": True, "stale": False, "hits": [{"kind": "chapter", "id": f"c{i}", "field": "text", "excerpt": f"段落{i}"} for i in range(5)]}
    monkeypatch.setattr(agent_module, "semantic_search", fake)
    result = _semantic_search_tool(cast(Any, SimpleNamespace(deps=deps)), "段落", limit=2)
    assert len(result["hits"]) == 2 and result["truncated"] is True


def test_find_style_examples_empty_semantic_result_has_exact_reason(monkeypatch: Any, tmp_path: Path) -> None:
    deps = agent_module.AgentDeps(work={"chapters": []}, now_time_id=None, focus={}, package=str(tmp_path / "book"), thread_id="t", round_id="r")
    async def fake(*args: Any, **kwargs: Any) -> dict[str, Any]: return {"available": True, "stale": False, "hits": []}
    monkeypatch.setattr(agent_module, "semantic_search", fake)
    result = agent_module.find_style_examples_tool(cast(Any, SimpleNamespace(deps=deps)), "场面")
    assert result["reason"] == "没有和这句话意思相近的内容"


def test_semantic_core_request_uses_five_times_default_limit(monkeypatch: Any, tmp_path: Path) -> None:
    deps = agent_module.AgentDeps(work={"chapters": []}, now_time_id=None, focus={}, package=str(tmp_path / "book"), thread_id="t", round_id="r")
    seen: list[int] = []
    async def fake(*args: Any, **kwargs: Any) -> dict[str, Any]: seen.append(args[2]); return {"available": True, "stale": False, "hits": []}
    monkeypatch.setattr(agent_module, "semantic_search", fake)
    _semantic_search_tool(cast(Any, SimpleNamespace(deps=deps)), "场面")
    assert seen == [40]


def test_duplicate_paragraphs_without_index_list_both_in_semantic_search(monkeypatch: Any, tmp_path: Path) -> None:
    deps = agent_module.AgentDeps(
        work={"chapters": [{"id": "c1", "text": "「是。」\n\n沈砚点头。\n\n「是。」"}]},
        now_time_id=None, focus={}, package=str(tmp_path / "book"), thread_id="t", round_id="r",
    )
    async def fresh(*args: Any, **kwargs: Any) -> dict[str, Any]:
        return {"available": True, "stale": False, "hits": [{"kind": "chapter", "id": "c1", "field": "text", "score": .9, "excerpt": "「是。」"}]}
    monkeypatch.setattr(agent_module, "semantic_search", fresh)
    result = _semantic_search_tool(cast(Any, SimpleNamespace(deps=deps)), "是")
    assert [hit["paragraph_start"] for hit in result["hits"]] == [0, 2]
    assert all(hit.get("position") != "changed" for hit in result["hits"])

    async def stale(*args: Any, **kwargs: Any) -> dict[str, Any]:
        return {"available": True, "stale": True, "hits": [{"kind": "chapter", "id": "c1", "field": "text", "score": .9, "excerpt": "「是。」"}]}
    monkeypatch.setattr(agent_module, "semantic_search", stale)
    result = _semantic_search_tool(cast(Any, SimpleNamespace(deps=deps)), "是")
    assert [hit["paragraph_start"] for hit in result["hits"]] == [0, 2]
    assert all(hit.get("position") != "changed" for hit in result["hits"])


def test_duplicate_paragraphs_without_index_list_both_in_style_examples(monkeypatch: Any, tmp_path: Path) -> None:
    deps = agent_module.AgentDeps(
        work={"chapters": [{"id": "c1", "text": "「是。」\n\n沈砚点头。\n\n「是。」"}]},
        now_time_id=None, focus={}, package=str(tmp_path / "book"), thread_id="t", round_id="r",
    )
    async def fake(*args: Any, **kwargs: Any) -> dict[str, Any]:
        return {"available": True, "stale": False, "hits": [{"kind": "chapter", "id": "c1", "field": "text", "score": .9, "excerpt": "「是。」"}]}
    monkeypatch.setattr(agent_module, "semantic_search", fake)
    result = agent_module.find_style_examples_tool(cast(Any, SimpleNamespace(deps=deps)), "是")
    assert [hit["paragraph_start"] for hit in result["hits"]] == [0, 2]
    assert all(hit.get("position") != "changed" for hit in result["hits"])


def _chapter_structure_tool(ctx: Any, *args: Any, **kwargs: Any) -> dict[str, Any]:
    if kwargs:
        return agent_module.propose_chapter_structure_tool(ctx, *args, **kwargs)
    if len(args) == 4:
        chapter_id, at_text, new_title, rationale = args
        return agent_module.propose_chapter_structure_tool(ctx, "split", [chapter_id], split_at_text=at_text, new_title=new_title, keep_id=None, rationale=rationale)
    chapter_ids, keep_id, rationale = args
    return agent_module.propose_chapter_structure_tool(ctx, "merge", chapter_ids, split_at_text=None, new_title=None, keep_id=keep_id, rationale=rationale)


def _beat_structure_tool(ctx: Any, *args: Any, **kwargs: Any) -> dict[str, Any]:
    if kwargs:
        return agent_module.propose_beat_structure_tool(ctx, *args, **kwargs)
    if len(args) == 4:
        beat_id, at_text, new_title, rationale = args
        return agent_module.propose_beat_structure_tool(ctx, "split", [beat_id], split_at_text=at_text, new_title=new_title, keep_id=None, rationale=rationale)
    beat_ids, keep_id, rationale = args
    return agent_module.propose_beat_structure_tool(ctx, "merge", beat_ids, split_at_text=None, new_title=None, keep_id=keep_id, rationale=rationale)


def _chapter_split_tool(ctx: Any, chapter_id: str, at_text: str, new_title: str, rationale: str) -> dict[str, Any]:
    return _chapter_structure_tool(ctx, "split", [chapter_id], at_text, new_title, None, rationale)


def _chapter_merge_tool(ctx: Any, chapter_ids: list[str], keep_id: str, rationale: str) -> dict[str, Any]:
    return _chapter_structure_tool(ctx, "merge", chapter_ids, None, None, keep_id, rationale)


def _beat_split_tool(ctx: Any, beat_id: str, at_text: str, new_title: str, rationale: str) -> dict[str, Any]:
    return _beat_structure_tool(ctx, "split", [beat_id], at_text, new_title, None, rationale)


def _beat_merge_tool(ctx: Any, beat_ids: list[str], keep_id: str, rationale: str) -> dict[str, Any]:
    return _beat_structure_tool(ctx, "merge", beat_ids, None, None, keep_id, rationale)


def _search_text_tool(ctx: Any, keyword: str, chapter_ids: list[str] | None = None) -> dict[str, Any]:
    return agent_module.search_manuscript_tool(ctx, keyword, "keyword", chapter_ids, 8)


def _semantic_search_tool(ctx: Any, query: str, chapter_ids: list[str] | None = None, limit: int = 8) -> dict[str, Any]:
    return agent_module.search_manuscript_tool(ctx, query, "semantic", chapter_ids, limit)


def _read_appearances_tool(ctx: Any, card_id_or_title: str, at: str | None = None) -> dict[str, Any]:
    resolved_at = at if at is not None else (ctx.deps.now_time_id or "origin")
    result = agent_module.read_card_tool(ctx, card_id_or_title, resolved_at, ["appearances"], None)
    appearances = result["appearances"]
    return {"found": appearances.get("found", bool(appearances.get("hits"))), "card_id": appearances.get("card_id", card_id_or_title), "title": appearances.get("title", ""), "hits": appearances.get("hits", [])}


def _read_aliases_terms_tool(ctx: Any, card_id_or_title: str, at: str | None = None) -> dict[str, Any]:
    resolved_at = at if at is not None else (ctx.deps.now_time_id or "origin")
    result = agent_module.read_card_tool(ctx, card_id_or_title, resolved_at, ["aliases_terms"], None)
    return {"found": result.get("found", True), "terms": result.get("aliases_terms", [])}


def _read_setting_card_tool(ctx: Any, title_or_id: str) -> dict[str, Any]:
    return agent_module.read_card_tool(ctx, title_or_id, "origin", ["current"], None)


def _read_card_versions_tool(ctx: Any, title_or_id: str, at_ids: list[str] | None = None) -> dict[str, Any]:
    resolved_at_ids: list[str] | None = None if at_ids is None else [cast(str, agent_module.resolve_at_alias(value, ctx.deps.now_time_id)) for value in at_ids]
    return agent_module.read_card_tool(ctx, title_or_id, ctx.deps.now_time_id or "origin", ["versions"], resolved_at_ids)


def _chapter_add_tool(ctx: Any, volume_id: str | None, after_id: str | None, title: str, text: str = "", outline: str = "", rationale: str = "") -> dict[str, Any]:
    return agent_module.propose_chapter_tool(ctx, "add", id=None, volume_id=volume_id, after_id=after_id, title=title, text=text, outline=outline, rationale=rationale)


def _chapter_rename_tool(ctx: Any, chapter_id: str, title: str, rationale: str) -> dict[str, Any]:
    return agent_module.propose_chapter_tool(ctx, "rename", id=chapter_id, volume_id=None, after_id=None, title=title, text=None, outline=None, rationale=rationale)


def _chapter_move_tool(ctx: Any, chapter_id: str, volume_id: str | None, after_id: str | None, rationale: str) -> dict[str, Any]:
    return agent_module.propose_chapter_tool(ctx, "move", id=chapter_id, volume_id=volume_id, after_id=after_id, title=None, text=None, outline=None, rationale=rationale)


def _chapter_remove_tool(ctx: Any, chapter_id: str, rationale: str) -> dict[str, Any]:
    return agent_module.propose_chapter_tool(ctx, "remove", id=chapter_id, volume_id=None, after_id=None, title=None, text=None, outline=None, rationale=rationale)


def _beat_add_tool(ctx: Any, chapter_id: str, after_id: str | None, title: str, range_text: str | None = None, color: str | None = None, tail_following: bool = False, rationale: str = "") -> dict[str, Any]:
    return agent_module.propose_beat_tool(ctx, "add", id=None, chapter_id=chapter_id, after_id=after_id, title=title, range_text=range_text, color=color, tail_following=tail_following, rationale=rationale)


def _beat_move_tool(ctx: Any, beat_id: str, after_id: str | None, rationale: str) -> dict[str, Any]:
    return agent_module.propose_beat_tool(ctx, "move", id=beat_id, chapter_id=None, after_id=after_id, title=None, range_text=None, color=None, tail_following=None, rationale=rationale)


def _beat_range_tool(ctx: Any, beat_id: str, range_text: str | None, rationale: str) -> dict[str, Any]:
    return agent_module.propose_beat_tool(ctx, "set_range", id=beat_id, chapter_id=None, after_id=None, title=None, range_text=range_text, color=None, tail_following=None, rationale=rationale)


def _beat_remove_tool(ctx: Any, beat_id: str, rationale: str) -> dict[str, Any]:
    return agent_module.propose_beat_tool(ctx, "remove", id=beat_id, chapter_id=None, after_id=None, title=None, range_text=None, color=None, tail_following=None, rationale=rationale)


def _proposal_deps(seeded: Path, thread: str = "t5", round_id: str = "r") -> Any:
    return SimpleNamespace(deps=agent_module.AgentDeps(work=load_work(seeded), now_time_id=None, focus={}, package=str(seeded), thread_id=thread, round_id=round_id))


def test_chapter_add_group_normalizes_title(seeded: Path) -> None:
    groups = []
    for i, title in enumerate((" 新 章 ", "新 章", "新\t章", "另一章")):
        groups.append(_chapter_add_tool(cast(Any, _proposal_deps(seeded, round_id=str(i))), "v1", None, title, rationale="r")["item"]["variantGroup"])
    assert groups[0] == groups[1] == groups[2] != groups[3]


def test_beat_add_group_normalizes_title(seeded: Path) -> None:
    groups = []
    for i, title in enumerate((" 新 节拍 ", "新 节拍", "新\t节拍", "另一节拍")):
        groups.append(_beat_add_tool(cast(Any, _proposal_deps(seeded, round_id=str(i))), "c1", None, title, rationale="r")["item"]["variantGroup"])
    assert groups[0] == groups[1] == groups[2] != groups[3]


@pytest.mark.parametrize("field", ["chapterId", "volumeId", "afterId", "title", "text", "outline"])
def test_chapter_add_adoption_binds_all_fields(seeded: Path, field: str) -> None:
    item = append_item(seeded, thread_id="bind", round_id=field, kind="chapter.add", target={"volumeId": "v1", "afterId": None}, payload={"chapterId": "new", "volumeId": "v1", "afterId": None, "title": "新章", "text": "正文", "outline": "纲"}, rationale="r", base={})
    app = {"kind": "chapterAdd", "chapterId": "new", "volumeId": "v1", "afterId": None, "title": "新章", "text": "正文", "outline": "纲"}
    app[field] = cast(Any, {"chapterId": "other", "volumeId": "v2", "afterId": "c1", "title": "另一章", "text": "另一正文", "outline": "另一纲"}[field])
    response = TestClient(create_app(seeded)).patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": app})
    stored = get_item(seeded, item["id"])
    assert response.status_code == 422 and stored is not None and stored["status"] == "pending"


def test_chapter_add_outside_volume_adoption_persists_application(seeded: Path) -> None:
    from backend.agent_tools import propose_chapter_add
    from backend.change_set import update_status

    item = propose_chapter_add(str(seeded), "outside-direct", "r", None, None, "卷外新章", "正文", "纲", "r")["item"]
    application = {"kind": "chapterAdd", **{key: item["payload"][key] for key in ("chapterId", "volumeId", "afterId", "title", "text", "outline")}}

    adopted = update_status(seeded, item["id"], "adopted", application)

    stored = get_item(seeded, item["id"])
    assert adopted["status"] == "adopted"
    assert stored is not None
    assert stored["status"] == "adopted"
    assert stored["application"] == application


def test_chapter_add_outside_volume_adoption_http_returns_item(seeded: Path) -> None:
    from backend.agent_tools import propose_chapter_add

    item = propose_chapter_add(str(seeded), "outside-http", "r", None, None, "卷外新章", "正文", "纲", "r")["item"]
    application = {"kind": "chapterAdd", **{key: item["payload"][key] for key in ("chapterId", "volumeId", "afterId", "title", "text", "outline")}}

    response = TestClient(create_app(seeded)).patch(
        f"/change-items/{item['id']}/status",
        json={"status": "adopted", "application": application},
    )

    assert response.status_code == 200, response.json()
    assert response.json()["status"] == "adopted"
    assert response.json()["application"] == application


@pytest.mark.parametrize("bad_volume", [7, pytest.param("missing", id="missing")])
def test_chapter_add_outside_volume_rejects_invalid_volume_id(seeded: Path, bad_volume: object) -> None:
    from backend.agent_tools import propose_chapter_add

    item = propose_chapter_add(str(seeded), f"outside-bad-{bad_volume}", "r", None, None, "卷外新章", "正文", "纲", "r")["item"]
    application = {"kind": "chapterAdd", **{key: item["payload"][key] for key in ("chapterId", "volumeId", "afterId", "title", "text", "outline")}}
    if bad_volume == "missing":
        del application["volumeId"]
    else:
        application["volumeId"] = bad_volume

    response = TestClient(create_app(seeded)).patch(
        f"/change-items/{item['id']}/status",
        json={"status": "adopted", "application": application},
    )

    assert response.status_code == 422, response.json()
    assert response.json()["error"] == "bad_application"
    stored = get_item(seeded, item["id"])
    assert stored is not None and stored["status"] == "pending"


@pytest.mark.parametrize("field", ["beatId", "chapterId", "afterId", "title", "rangeStart", "rangeEnd", "color", "tailFollowing"])
def test_beat_add_adoption_binds_all_fields(seeded: Path, field: str) -> None:
    payload = {"beatId": "new", "chapterId": "c1", "afterId": None, "title": "新节拍", "rangeStart": None, "rangeEnd": None, "color": "#64748b", "tailFollowing": False}
    item = append_item(seeded, thread_id="bind", round_id=field, kind="beat.add", target={"chapterId": "c1", "afterId": None}, payload=payload, rationale="r", base={})
    app = {"kind": "beatAdd", **payload}
    replacements = {"beatId": "other", "chapterId": "c2", "afterId": "missing", "title": "另一节拍", "rangeStart": 1, "rangeEnd": 2, "color": "#ffffff", "tailFollowing": True}
    app[field] = cast(Any, replacements[field])
    response = TestClient(create_app(seeded)).patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": app})
    stored = get_item(seeded, item["id"])
    assert response.status_code == 422 and stored is not None and stored["status"] == "pending"


def test_add_ids_are_minted_at_proposal(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    values = iter(("01J00000000000000000000001", "01J00000000000000000000002"))
    monkeypatch.setattr(agent_tools_module, "_new_ulid", lambda: next(values))
    chapter = _chapter_add_tool(cast(Any, _proposal_deps(seeded)), "v1", None, "新章", "正文", "纲", "r")["item"]
    beat = _beat_add_tool(cast(Any, _proposal_deps(seeded, round_id="b")), "c1", None, "新节拍", rationale="r")["item"]
    assert "chapterId" not in chapter["target"] and chapter["payload"]["chapterId"] == "01J00000000000000000000001"
    assert beat["payload"]["beatId"] == "01J00000000000000000000002"
    client = TestClient(create_app(seeded))
    response = client.post("/chapters", json={"id": "01J00000000000000000000001", "volumeId": "v1", "position": 1, "title": chapter["payload"]["title"], "text": "正文", "outline": "纲"})
    assert response.status_code == 200, response.json()
    assert any(c["id"] == "01J00000000000000000000001" for c in load_work(seeded)["chapters"])


def test_beat_add_tool_offsets_are_utf16(seeded: Path) -> None:
    from backend.manuscript import delete_beat, save_chapter_text

    save_chapter_text(str(seeded), "c1", "𠀀甲段一\n乙段二\n丙段三")
    chapter = next(chapter for chapter in load_work(seeded)["chapters"] if chapter["id"] == "c1")
    for beat in chapter["beats"]:
        delete_beat(str(seeded), beat["id"])

    result = _beat_add_tool(
        cast(Any, _proposal_deps(seeded)),
        "c1", None, "UTF-16 范围", range_text="乙段二", rationale="r",
    )

    assert "error" not in result, result
    assert result["item"]["payload"]["rangeStart"] == 6
    assert result["item"]["payload"]["rangeEnd"] == 9


def test_beat_add_range_text_must_be_paragraph_aligned(seeded: Path) -> None:
    from backend.manuscript import delete_beat, save_chapter_text
    save_chapter_text(str(seeded), "c1", "甲段一\n乙段二\n丙段三")
    cases = [
        # 这一例只测唯一性，不计作段落对齐覆盖。
        ("段", "范围必须在正文中恰好出现一次"),
        ("乙段", "范围必须到段尾结束"),
        ("段二", "范围必须从段首开始"),
        ("一\n乙", "范围必须从段首开始"),
    ]
    for range_text, message in cases:
        result = _beat_add_tool(cast(Any, _proposal_deps(seeded, round_id=range_text)), "c1", None, "范围节拍", range_text=range_text, rationale="r")
        assert result["error"] == "invalid_target"
        assert result["message"] == message
    assert list_items(seeded) == []


    # 清掉 seed 中遗留的范围，正例只检验段落边界，不受旧节拍重叠干扰。
    chapter = next(chapter for chapter in load_work(seeded)["chapters"] if chapter["id"] == "c1")
    for beat in chapter["beats"]:
        delete_beat(str(seeded), beat["id"])
    result = _beat_add_tool(
        cast(Any, _proposal_deps(seeded, round_id="aligned")),
        "c1", None, "对齐节拍", range_text="乙段二", rationale="r",
    )
    assert "error" not in result, result
    items = list_items(seeded)
    assert len(items) == 1
    assert items[0]["payload"]["rangeStart"] == 4
    assert items[0]["payload"]["rangeEnd"] == 7


def test_t5_chapter_add_dotted_proposal_adopts_with_camel_application(seeded: Path) -> None:
    from backend.agent_tools import propose_chapter_add
    item = propose_chapter_add(str(seeded), "t5", "r", "v1", None, "跨层新章", "正文", "纲", "r")["item"]
    client = TestClient(create_app(seeded))
    assert client.post("/chapters", json={"id": item["payload"]["chapterId"], "volumeId": "v1", "position": 0, "title": item["payload"]["title"], "text": "正文", "outline": "纲"}).status_code == 200
    app = {"kind": "chapterAdd", **{k: item["payload"][k] for k in ("chapterId", "volumeId", "afterId", "title", "text", "outline")}}
    response = client.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": app})
    assert response.status_code == 200, {"response": response.json(), "payload": item["payload"], "application": app}


def test_t5_beat_add_dotted_proposal_adopts_with_camel_application(seeded: Path) -> None:
    from backend.agent_tools import propose_beat_add
    item = propose_beat_add(str(seeded), "t5", "r", "c1", None, "跨层新节拍", None, None, False, "r")["item"]
    client = TestClient(create_app(seeded))
    assert client.post("/chapters/c1/beats", json={"id": item["payload"]["beatId"], "position": 0, "title": item["payload"]["title"], "range": None, "color": item["payload"]["color"], "tailFollowing": False}).status_code == 200
    app = {"kind": "beatAdd", **{k: item["payload"][k] for k in ("beatId", "chapterId", "afterId", "title", "rangeStart", "rangeEnd", "color", "tailFollowing")}}
    response = client.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": app})
    assert response.status_code == 200, response.json()


def test_beat_move_rejects_after_id_in_other_chapter(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    other = "01J00000000000000000000008"
    assert client.post("/chapters/c2/beats", json={"id": other, "position": 0, "title": "他章节拍"}).status_code == 200
    # b2 没定范围：有范围的 b1 会先被「挪不动」那一句拦下，测不到落点这一道。
    result = _beat_move_tool(cast(Any, _proposal_deps(seeded)), "b2", other, "r")
    assert result["error"] == "invalid_target"
    assert result["message"] == "落点不在本章或就是当前节拍"
    assert list_items(seeded) == []


def test_beat_range_tool_offsets_are_utf16(seeded: Path) -> None:
    from backend.manuscript import save_chapter_text

    save_chapter_text(str(seeded), "c1", "𠀀甲段一\n乙段二\n丙段三")
    client = TestClient(create_app(seeded))
    clear = client.patch("/beats/b1", json={"range": None})
    assert clear.status_code == 200, clear.json()

    result = _beat_range_tool(
        cast(Any, _proposal_deps(seeded)), "b1", "乙段二", "r",
    )

    assert "error" not in result, result
    assert result["item"]["payload"]["rangeStart"] == 6
    assert result["item"]["payload"]["rangeEnd"] == 9
    response = client.patch("/beats/b1", json={"range": {"start": 6, "end": 9}})
    assert response.status_code == 200, response.json()


@pytest.mark.parametrize("text,message", [
    ("段", "范围必须在正文中恰好出现一次"),
    ("段二", "范围必须从段首开始"),
    ("乙段", "范围必须到段尾结束"),
    ("乙段二", None),
])
def test_beat_range_tool_requires_paragraph_aligned_unique_text(seeded: Path, text: str, message: str | None) -> None:
    from backend.manuscript import save_chapter_text
    save_chapter_text(str(seeded), "c1", "甲段一\n乙段二\n丙段三")
    clear = TestClient(create_app(seeded)).patch("/beats/b1", json={"range": None})
    assert clear.status_code == 200, clear.json()
    result = _beat_range_tool(cast(Any, _proposal_deps(seeded)), "b1", text, "r")
    if message is not None:
        assert result["error"] == "invalid_target"
        assert result["message"] == message
        assert list_items(seeded) == []
    else:
        assert "error" not in result, result
        items = list_items(seeded)
        assert len(items) == 1
        assert items[0]["payload"] == {"beatId": "b1", "rangeStart": 4, "rangeEnd": 7}
