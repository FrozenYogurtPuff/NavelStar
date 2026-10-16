"""一轮进行中，底下那一行一直更新（作者 10-16：「加载的时候，「↑ 1.1M · ↓ 1.1k · 缓存 读 1.1M · 1 min 45 s · 25 tok/s」能不能一直更新呢」）。

后端在 AG-UI 流里插 CUSTOM 事件（`agent.LIVE_USAGE_EVENT`）：开跑一份、出字时最多一秒一份（按字估的 ↓，`outputEstimated`）、每一步结束一份（真数）。
这里走产品入口 `agent.dispatch`，服务商是假的（OpenAI 兼容的 `EffortRetryModel`、Anthropic 的 `ClaudeModel`），`LIVE_USAGE_EVERY` 换成 0：每流过来一块
都报一份，好逐份对数。
"""
from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from typing import Any

import pytest

import backend.agent as agent_module
import backend.settings as settings_module
from backend.tests.test_anthropic_protocol import CLAUDE, _claude, _end, _event, _start
from backend.tests.test_relay_stream_shapes import MODEL, _chunk, _model, _round


@pytest.fixture(autouse=True)
def _every_chunk_reports(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings_module, "_EFFORT_CEILING", {})
    monkeypatch.setattr(settings_module, "_CACHE_KEY_UNSUPPORTED", set())
    monkeypatch.setattr(settings_module, "_CACHE_CONTROL_UNSUPPORTED", set())
    monkeypatch.setattr(settings_module, "_CACHE_TTL_UNSUPPORTED", set())
    monkeypatch.setattr(agent_module, "LIVE_USAGE_EVERY", 0.0)


def _live(streamed: str) -> list[dict[str, Any]]:
    """流里插的那几份，按先后。"""
    events = [json.loads(line[6:]) for line in streamed.splitlines() if line.startswith("data: ")]
    return [event["value"] for event in events if event.get("type") == "CUSTOM" and event.get("name") == agent_module.LIVE_USAGE_EVENT]


def _types(streamed: str) -> list[str]:
    return [json.loads(line[6:])["type"] for line in streamed.splitlines() if line.startswith("data: ")]


USAGE_1 = {"prompt_tokens": 1000, "completion_tokens": 12, "total_tokens": 1012, "prompt_tokens_details": {"cached_tokens": 600}}
USAGE_2 = {"prompt_tokens": 1100, "completion_tokens": 5, "total_tokens": 1105, "prompt_tokens_details": {"cached_tokens": 1000}}
# 第一步：一句话（7 字）+ 一个工具调用（参数 `{}`，2 字）。第二步：两块正文，各 3 字。
STEP_1 = [
    _chunk({"content": "", "role": "assistant"}),
    _chunk({"content": "我先看看时间轴"}),
    _chunk({"tool_calls": [{"index": 0, "id": "call_1", "type": "function", "function": {"name": "read_timeline", "arguments": ""}}]}),
    _chunk({"tool_calls": [{"index": 0, "type": "function", "function": {"arguments": "{}"}}]}),
    _chunk({}, "tool_calls", USAGE_1),
]
STEP_2 = [
    _chunk({"content": "", "role": "assistant"}),
    _chunk({"content": "好的，"}),
    _chunk({"content": "看完了"}),
    _chunk({}, "stop", USAGE_2),
]


def _stored_usage(package: Path) -> dict[str, Any]:
    with sqlite3.connect(package / "collab.sqlite3") as conn:
        conn.row_factory = sqlite3.Row
        row = conn.execute("SELECT requests, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens FROM round_usage").fetchone()
    return dict(row)


def test_a_two_step_round_reports_as_it_goes_estimates_while_streaming_and_ends_on_the_stored_numbers(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _model(requests, [STEP_1, STEP_2]))
    streamed = _round(seeded, "run-live", "这本书现在有哪些设定卡？")
    assert "RUN_ERROR" not in streamed
    live = _live(streamed)
    usage = [one["usage"] for one in live]

    # 第几份一份比一份大；头一份紧跟 RUN_STARTED（这一轮一开始就摆出来），还没问模型：0 次请求、token 都不知道、还没出字。
    assert [one["seq"] for one in live] == list(range(1, len(live) + 1))
    assert _types(streamed)[:2] == ["RUN_STARTED", "CUSTOM"]
    assert usage[0] == {"requests": 0, "inputTokens": None, "outputTokens": None, "cacheReadTokens": None, "cacheWriteTokens": None,
                        "elapsedMs": usage[0]["elapsedMs"], "firstTokenMs": None, "outputEstimated": False}

    # 每一步结束那一份是真数（不估）：第一步 ↑1000 ↓12 读 600；两步加起来 ↑2100 ↓17 读 1600。
    real = [one for one in usage if not one["outputEstimated"] and one["requests"] > 0]
    assert [(one["requests"], one["inputTokens"], one["outputTokens"], one["cacheReadTokens"]) for one in real] == [
        (1, 1000, 12, 600), (2, 2100, 17, 1600),
    ]
    # 出字那几份是估的：第一步还没有真数，按 0.7 折——收到 7 字是 round(4.9) = 5，参数又来 2 字（共 9 字）是 round(6.3) = 6。
    first_step = [one["outputTokens"] for one in usage if one["outputEstimated"] and one["requests"] == 1]
    assert first_step[0] == 5 and first_step[-1] == 6 and first_step == sorted(first_step)
    # 第二步按第一步的真比例（12 token ÷ 9 字）折，接在第一步的真数后面：3 字 → 12 + 4 = 16，6 字 → 12 + 8 = 20。
    second_step = [one["outputTokens"] for one in usage if one["outputEstimated"] and one["requests"] == 2]
    assert second_step[0] == 16 and second_step[-1] == 20
    # 出过字之后首字一直在；最后一份跟着整轮结束、在 RUN_FINISHED 前面。
    assert all(one["firstTokenMs"] is not None for one in usage[1:])
    assert _types(streamed)[-2:] == ["CUSTOM", "RUN_FINISHED"]
    # 模型：开头就有选的那一份（这里设置里没配，桩模型），回包说的模型名跟着第一步出来。
    assert live[0]["model"]["responded"] == []
    assert live[-1]["model"]["responded"] == [{"name": MODEL, "requests": 2}]

    # 结束后存进库的那一份（界面最后换成它）和最后一份真数一样。
    final = usage[-1]
    assert _stored_usage(seeded) == {"requests": final["requests"], "input_tokens": final["inputTokens"], "output_tokens": final["outputTokens"],
                                     "cache_read_tokens": final["cacheReadTokens"], "cache_write_tokens": final["cacheWriteTokens"]}


def test_a_running_count_the_relay_sends_mid_stream_is_used_as_the_real_number(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """服务商逐块给用量（追得上已经收到的字）：用它，不估、不带「约」。pydantic-ai 把每一块带的用量**加起来**（当增量），存下的也是加起来的数，
    所以这里照增量给：8，再 1。"""
    counted = [
        _chunk({"content": "", "role": "assistant"}),
        _chunk({"content": "好"}, usage={"prompt_tokens": 50, "completion_tokens": 8, "total_tokens": 58}),
        _chunk({"content": "。"}, usage={"prompt_tokens": 0, "completion_tokens": 1, "total_tokens": 1}),
        _chunk({}, "stop"),
    ]
    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _model(requests, [counted]))
    usage = [one["usage"] for one in _live(_round(seeded, "run-counted", "说一句"))]
    streaming = [one for one in usage if one["requests"] == 1]
    assert streaming and not any(one["outputEstimated"] for one in streaming)
    assert {one["outputTokens"] for one in streaming} <= {8, 9} and usage[-1]["outputTokens"] == 9
    assert _stored_usage(seeded)["output_tokens"] == 9


def test_anthropic_reports_the_input_at_the_start_and_does_not_take_the_placeholder_output_for_real(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """Anthropic 开头那一块（message_start）就带输入、缓存：一拿到就加上去。它带的 `output_tokens: 1` 是占位，追不上收到的字，照估。"""
    words = "这一章的节奏很好，转折放在第三段"
    stream = (_start(CLAUDE, {"input_tokens": 300, "output_tokens": 1, "cache_read_input_tokens": 1200})
              + _event("content_block_start", {"index": 0, "content_block": {"type": "text", "text": ""}})
              + _event("content_block_delta", {"index": 0, "delta": {"type": "text_delta", "text": words}})
              + _event("content_block_stop", {"index": 0}) + _end("end_turn"))
    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _claude(requests, turns=[stream]))
    usage = [one["usage"] for one in _live(_round(seeded, "run-claude", "这一章怎么样"))]
    streaming = [one for one in usage if one["outputEstimated"]]
    assert streaming, usage
    # pydantic-ai 的 Anthropic 输入连缓存读一起算（300 + 1200），存下的 `round_usage` 也是这个口径。
    assert streaming[-1]["inputTokens"] == 1500 and streaming[-1]["cacheReadTokens"] == 1200
    # 16 字 × 0.7 = 11.2 → 11（不是占位的 1）。
    assert streaming[-1]["outputTokens"] == round(len(words) * 0.7) == 11
    # 结束那一份是真数（`_end` 给的 20），不带「约」。
    assert usage[-1]["outputEstimated"] is False and usage[-1]["outputTokens"] == 20
