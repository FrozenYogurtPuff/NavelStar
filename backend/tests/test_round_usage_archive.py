"""旧轮次的气泡也显示模型和 token 数，从这一轮存下的消息里读（作者 10-16：「为什么现在的 5174，对话里还是没有显示模型、tps 数据信息等？？」）。

`round_model` / `round_usage` 这两张表 10-15 才有，作者那之前的对话一轮都没记；可每一轮的 `messages_json` 里每条回复都带着 `model_name` 和 `usage`。
读对话（`collab.load_thread`）时，表里没有那一行的轮次从存档推：token 和新轮次一个口径（`collab.round_token_usage`），模型名同 `responded`；
耗时、首字、TPS 不推（存档里没有首字、起点）；不写回库。表里有的以表为准。
"""
from __future__ import annotations

import sqlite3
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient
from pydantic_ai.messages import (
    ModelRequest,
    ModelResponse,
    TextPart,
    ToolCallPart,
    ToolReturnPart,
    UserPromptPart,
)
from pydantic_ai.usage import RequestUsage

from backend.app import create_app
from backend.collab import load_thread, save_round

THREAD = "chapter~archive"


def _response(model: str | None, text: str, usage: RequestUsage, *, call: str | None = None) -> ModelResponse:
    parts: list[Any] = [TextPart(content=text)]
    if call is not None:
        parts.append(ToolCallPart(tool_name="read_timeline", args={}, tool_call_id=call))
    return ModelResponse(parts=parts, usage=usage, model_name=model)


def _old_round(package: Path, round_id: str, responses: list[ModelResponse], **records: Any) -> None:
    """一轮旧对话：只有 `messages_json`（`records` 不给就和 10-15 之前存下的一个样）。"""
    messages: list[Any] = [ModelRequest(parts=[UserPromptPart(content="这一章怎么样")])]
    for index, response in enumerate(responses):
        messages.append(response)
        if index < len(responses) - 1:
            messages.append(ModelRequest(parts=[ToolReturnPart(tool_name="read_timeline", content={"ok": True},
                                                               tool_call_id=f"call-{index}")]))
    save_round(package, thread_id=THREAD, round_id=round_id, focus={"kind": "chapter", "id": "c1"}, user_message="这一章怎么样",
               context_text="", messages=messages, tool_calls=[], **records)


# 三次请求：两家中转、两个模型名。缓存读：OpenAI 那种映射进 `cache_read_tokens`；第二次回了「读到 0」（`details` 里有原始名字，是知道的 0）；
# 第三次 Anthropic 原生的读、写。手算：↑ 1000 + 1100 + 300 = 2400，↓ 20 + 30 + 5 = 55，读 600 + 0 + 1200 = 1800，写只有第三次回了 500。
ARCHIVED = [
    _response("deepseek-flash", "我先看看", RequestUsage(input_tokens=1000, output_tokens=20, cache_read_tokens=600,
                                                       details={"prompt_tokens_details.cached_tokens": 600}), call="call-0"),
    _response("deepseek-flash", "再看一处", RequestUsage(input_tokens=1100, output_tokens=30,
                                                       details={"prompt_tokens_details.cached_tokens": 0}), call="call-1"),
    _response("claude-opus-5-5", "好", RequestUsage(input_tokens=300, output_tokens=5, cache_read_tokens=1200, cache_write_tokens=500,
                                                  details={"cache_read_input_tokens": 1200, "cache_creation_input_tokens": 500})),
]


def _rounds(package: Path) -> list[dict[str, Any]]:
    thread = load_thread(package, THREAD)
    assert thread is not None
    return list(thread["rounds"])


def _rows(package: Path, table: str) -> int:
    with sqlite3.connect(package / "collab.sqlite3") as conn:
        return int(conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0])


def test_an_old_round_shows_the_model_and_tokens_from_its_archive_and_no_time(seeded: Path) -> None:
    _old_round(seeded, "old", ARCHIVED)
    [round_] = _rounds(seeded)
    assert round_["usage"] == {
        "requests": 3, "inputTokens": 2400, "outputTokens": 55, "cacheReadTokens": 1800, "cacheWriteTokens": 500,
        "elapsedMs": None, "firstTokenMs": None, "tps": None,
    }
    # 右上角：回包里说的模型名，按用了几次排；选的哪个、思考深度存档里没有，空着（界面上不画「选的 …」、不画降档那一段）。
    assert round_["model"] == {
        "source": "archive", "profileName": None, "model": None, "reasoningEffort": None, "sentEfforts": [],
        "responded": [{"name": "deepseek-flash", "requests": 2}, {"name": "claude-opus-5-5", "requests": 1}],
    }
    # 只在读的时候推，不往库里补。
    assert (_rows(seeded, "round_usage"), _rows(seeded, "round_model")) == (0, 0)


def test_the_route_the_author_reads_carries_the_archived_numbers(seeded: Path) -> None:
    """界面读的那一条路（`GET /agent/threads/{id}`，形状守卫照回包模型核）：`elapsedMs` 是 `null`、`source` 是 `archive` 也过得去。"""
    _old_round(seeded, "old", ARCHIVED)
    response = TestClient(create_app(seeded)).get(f"/agent/threads/{THREAD}")
    assert response.status_code == 200, response.text
    [round_] = response.json()["rounds"]
    assert round_["usage"]["inputTokens"] == 2400 and round_["usage"]["elapsedMs"] is None and round_["usage"]["tps"] is None
    assert round_["model"]["source"] == "archive"
    assert [one["name"] for one in round_["model"]["responded"]] == ["deepseek-flash", "claude-opus-5-5"]


def test_a_round_with_its_records_reads_the_tables_not_the_archive(seeded: Path) -> None:
    """表里有那一行的以表为准：存档里的数故意和表里的不一样，读回来的是表里的（耗时、TPS 也照表里的算）。"""
    _old_round(seeded, "new", ARCHIVED,
               model_record={"source": "settings", "profileName": "botcf", "model": "model-a", "reasoningEffort": "high",
                             "sentEfforts": ["high"], "responded": ["served-x"]},
               usage_record={"runId": "run-1", "requests": 1, "inputTokens": 7, "outputTokens": 40, "cacheReadTokens": None,
                             "cacheWriteTokens": None, "elapsedMs": 3000, "firstTokenMs": 1000})
    [round_] = _rounds(seeded)
    assert round_["usage"] == {"requests": 1, "inputTokens": 7, "outputTokens": 40, "cacheReadTokens": None, "cacheWriteTokens": None,
                               "elapsedMs": 3000, "firstTokenMs": 1000, "tps": 20.0}
    assert round_["model"] == {"source": "settings", "profileName": "botcf", "model": "model-a", "reasoningEffort": "high",
                               "sentEfforts": ["high"], "responded": [{"name": "served-x", "requests": 1}]}


def test_an_old_round_whose_archive_has_no_usage_or_model_name_draws_neither(seeded: Path) -> None:
    """服务商一次都没回用量（pydantic-ai 给的全 0、`details` 空）、回包没说模型名：两样都推不出来，`None`，不画 0、不编数。"""
    _old_round(seeded, "bare", [_response(None, "好", RequestUsage())])
    [round_] = _rounds(seeded)
    assert (round_["usage"], round_["model"]) == (None, None)


def test_only_the_rounds_without_records_are_filled_from_their_archive(seeded: Path) -> None:
    """一条对话里旧轮、新轮都有：旧的那一轮推，新的那一轮读表，各是各的。"""
    _old_round(seeded, "a-old", ARCHIVED[:1])
    _old_round(seeded, "b-new", ARCHIVED[2:],
               model_record={"source": "request", "profileName": "p", "model": "m", "reasoningEffort": None, "sentEfforts": [None],
                             "responded": ["m"]},
               usage_record={"runId": "run-2", "requests": 1, "inputTokens": 1, "outputTokens": 1, "cacheReadTokens": None,
                             "cacheWriteTokens": None, "elapsedMs": 500, "firstTokenMs": None})
    old, new = _rounds(seeded)
    assert old["usage"]["inputTokens"] == 1000 and old["usage"]["elapsedMs"] is None
    assert old["model"]["responded"] == [{"name": "deepseek-flash", "requests": 1}]
    assert new["usage"]["inputTokens"] == 1 and new["usage"]["elapsedMs"] == 500
    assert new["model"]["source"] == "request"
