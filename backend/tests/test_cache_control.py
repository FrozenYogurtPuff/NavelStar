"""Claude 走 OpenAI 兼容中转时的显式缓存断点，和日志里各家回报的缓存数（作者 10-05：「现在我这里显示好像 cache 还是有问题呢」；8000 上
一轮三次请求 `cache_hit_tokens=0`）。

同 `test_prompt_cache.py`：**走产品入口**（`agent.dispatch`，AG-UI 那一层照样在），用产品的模型类（`EffortRetryModel`），只在最底层
（`/chat/completions` 那一下）把发出去的请求原样记下来。全是假服务商，不打任何真服务。
"""
from __future__ import annotations

import asyncio
import json
import logging
from itertools import pairwise
from pathlib import Path
from typing import Any

import httpx2
import pytest

import backend.agent as agent_module
import backend.settings as settings_module
from backend.history_pointers import POINTER_NOTE
from backend.tests.test_prompt_cache import (
    CONTEXTS,
    ROUND_MARK,
    SECRET,
    THREAD,
    _main,
    _put_skills,
    _round,
)

CLAUDE = "claude-opus-4-8"


@pytest.fixture(autouse=True)
def _fresh_provider_memory(monkeypatch: pytest.MonkeyPatch) -> None:
    """「哪一家点名不认哪一项」是进程里记住的；每条测试从头记。"""
    monkeypatch.setattr(settings_module, "_EFFORT_CEILING", {})
    monkeypatch.setattr(settings_module, "_CACHE_KEY_UNSUPPORTED", set())
    monkeypatch.setattr(settings_module, "_CACHE_CONTROL_UNSUPPORTED", set())
    monkeypatch.setattr(settings_module, "_CACHE_TTL_UNSUPPORTED", set())


def _chunk(name: str, delta: dict[str, Any] | None, finish: str | None = None, usage: dict[str, Any] | None = None) -> str:
    """同 `test_prompt_cache._chunk`，回话里写着这个模型的名字（日志那一行记的就是它）。"""
    payload: dict[str, Any] = {"id": "c", "object": "chat.completion.chunk", "created": 0, "model": name,
                               "choices": [] if delta is None else [{"index": 0, "delta": delta, "finish_reason": finish}]}
    if usage is not None:
        payload["usage"] = usage
    return "data: " + json.dumps(payload) + "\n\n"


def _rejection(body: dict[str, Any], reject: set[str]) -> str | None:
    """假服务商点名拒哪一项：`reasoning_effort`（只拒 `xhigh` / `max`）、`prompt_cache_key`、`ttl`、`cache_control`。"""
    if "reasoning_effort" in reject and body.get("reasoning_effort") in {"xhigh", "max"}:
        return f"invalid value for reasoning_effort: {body['reasoning_effort']}"
    if "prompt_cache_key" in reject and "prompt_cache_key" in body:
        return "Unrecognized request argument supplied: prompt_cache_key"
    if "ttl" in reject and '"ttl"' in json.dumps(body):
        # 不认 `ttl` 的中转：错误里点名的是 `cache_control.ttl`（两个词都在，先退 `ttl` 那一步）。
        return "messages.1.content.0.cache_control.ttl: Extra inputs are not permitted"
    if "cache_control" in reject and "cache_control" in json.dumps(body):
        return "messages.0.content.0: Extra inputs are not permitted (cache_control)"
    return None


def _model(requests: list[dict[str, Any]], name: str = CLAUDE, *, read_first: bool = False,
           usage: dict[str, Any] | None = None, reject: frozenset[str] = frozenset()) -> Any:
    """一个假服务商：记下每一次请求的请求体，按次序回话（流式、非流式都回）。

    - `read_first`：第一次请求回一个 `read_chapter(c3)` 的工具调用（同一轮里多一次工具来回）；
    - `usage`：每一次回话带这一段用量（各家中转回报缓存用的名字不一样，原样塞进去）；
    - `reject`：点名拒的那几项，400，错误里写着它的名字。
    """
    from openai import AsyncOpenAI
    from pydantic_ai.providers.openai import OpenAIProvider

    def handler(request: httpx2.Request) -> httpx2.Response:
        body = json.loads(request.content)
        requests.append(body)
        refused = _rejection(body, set(reject))
        if refused is not None:
            return httpx2.Response(400, json={"error": {"message": refused, "type": "invalid_request_error"}})
        calls_tool = read_first and len([one for one in requests if "tools" in one]) == 1 and "tools" in body
        if not body.get("stream"):
            message: dict[str, Any] = {"role": "assistant", "content": f"第 {len(requests)} 次回答"}
            payload = {"id": "c", "object": "chat.completion", "created": 0, "model": name,
                       "choices": [{"index": 0, "finish_reason": "stop", "message": message}],
                       "usage": usage or {"prompt_tokens": 10, "completion_tokens": 1, "total_tokens": 11}}
            return httpx2.Response(200, json=payload)
        if calls_tool:
            call = {"index": 0, "id": "call-read", "type": "function",
                    "function": {"name": "read_chapter", "arguments": json.dumps({"chapter_id": "c3"})}}
            text = _chunk(name, {"role": "assistant", "tool_calls": [call]}) + _chunk(name, {}, "tool_calls")
        else:
            text = _chunk(name, {"role": "assistant", "content": f"第 {len(requests)} 次回答"}) + _chunk(name, {}, "stop")
        if usage is not None:
            text += _chunk(name, None, usage=usage)
        return httpx2.Response(200, headers={"content-type": "text/event-stream"}, content=(text + "data: [DONE]\n\n").encode())

    client = AsyncOpenAI(base_url="http://fake/v1", api_key=SECRET,
                         http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)))
    return settings_module.EffortRetryModel(name, provider=OpenAIProvider(openai_client=client))


def _marked(messages: list[dict[str, Any]]) -> list[int]:
    """打了断点的那几条（消息上、或它哪一块内容上带 `cache_control`）。"""
    return [at for at, message in enumerate(messages) if "cache_control" in json.dumps(message)]


def _plain(message: dict[str, Any]) -> dict[str, Any]:
    """去掉断点之后的样子：只有一块文字的内容列表还原成字符串，`cache_control` 拿掉。"""
    bare = {key: value for key, value in message.items() if key != "cache_control"}
    content = bare.get("content")
    if isinstance(content, list):
        parts = [{key: value for key, value in part.items() if key != "cache_control"} for part in content]
        bare["content"] = parts[0]["text"] if len(parts) == 1 and parts[0].get("type") == "text" else parts
    return bare


def _three_claude_rounds(package: Path, monkeypatch: pytest.MonkeyPatch, name: str = CLAUDE) -> list[list[dict[str, Any]]]:
    _put_skills()
    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _model(requests, name, read_first=True))
    for at, context in enumerate(CONTEXTS, start=1):
        _round(package, f"run-{at}", f"第{at}轮：请看看这一章", context)
    main = _main(requests)
    # 第 1 轮两次（读章前、读章回来之后），第 2、3 轮各一次。
    assert len(main) == 4
    return main


# ---------------------------------------------------------------------------
# 断点打在哪
# ---------------------------------------------------------------------------


def test_claude_gets_one_breakpoint_on_the_fixed_opening_and_one_on_the_end_of_the_history(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """排法：总说明（两条）→ 技能 → 整段历史 → 这一轮的开场 → 作者这一轮的话。

    第 1 处在技能那一条（开头固定那一段的最后一条）；第 2 处在上一轮的最后一条（第 2 轮是第 1 轮的回答、第 3 轮是第 2 轮的回答）。第 1 轮
    没有历史，第 2 处落回第 1 处，只有一个：开场盘点和第 1 轮作者那一条合成了一条（单子 order-be-request-shape I5，`settings.opening_with_first_words`；
    ~~两条挨着的 user~~），那一条带着这一轮那一段，不打断点。~~第 2 处落在开场盘点那一条上（2026-10-05）~~——代价：第 2 轮读不到盘点那一截
    的缓存（几百字，一条对话一次），第 3 轮起照旧整段历史读缓存。同一轮读章回来那一次，断点和读章前那一次在同一处（前缀整份复用）。
    """
    first_before_read, first_after_read, second, third = _three_claude_rounds(seeded, monkeypatch)
    assert first_before_read[2]["content"][0]["text"].startswith("可用技能")
    assert _plain(first_before_read[3])["content"].startswith(agent_module.OPENING_LEAD)
    assert _marked(first_before_read) == [2]
    assert _marked(first_after_read) == [2]
    # 回答按服务商收到的第几次请求编号（`_model`）。~~第 3 次 / 第 4 次~~：第 1 轮读章时原来还用这一轮的模型现写一次摘要，多一次请求；
    # 第 1b 步（作者 10-26）起读章不现写摘要，第 1 轮的回答是第 2 次请求。
    assert _marked(second) == [2, second.index(next(m for m in second if _plain(m).get("content") == "第 2 次回答"))]
    assert _marked(third) == [2, third.index(next(m for m in third if _plain(m).get("content") == "第 3 次回答"))]
    for messages in (first_before_read, first_after_read, second, third):
        # 第 2 处后面紧跟着的就是这一轮那一段：这一轮的开场、作者这一轮的话都不带断点。
        last = _marked(messages)[-1]
        assert ROUND_MARK in str(messages[last + 1]["content"]) or last == 2
        for message in messages[last + 1:]:
            assert "cache_control" not in json.dumps(message)
        # Anthropic 最多认 4 个断点：两个位置，每处消息上一个、最后一块上一个，同一块算一个。
        assert json.dumps(messages).count('"cache_control"') <= 4


def test_a_breakpoint_keeps_the_words_and_hangs_on_the_last_block_and_the_message(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """字符串转成只有一块的内容列表，字一个不改；`cache_control` 在最后那一块上、也在消息上，都是 `{"type": "ephemeral", "ttl": "1h"}`。"""
    _, _, second, third = _three_claude_rounds(seeded, monkeypatch)
    answer = second[_marked(second)[-1]]
    # ~~第 3 次回答~~：同上一条，第 1b 步起读章不再多一次现写摘要的请求。
    assert answer == {
        "role": "assistant",
        "content": [{"type": "text", "text": "第 2 次回答", "cache_control": {"type": "ephemeral", "ttl": "1h"}}],
        "cache_control": {"type": "ephemeral", "ttl": "1h"},
    }
    # 下一轮它不再是历史末尾：照旧是原来那一条字符串。
    assert {"role": "assistant", "content": "第 2 次回答"} in third


def test_every_round_resends_the_marked_prefix_word_for_word(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """判据：下一轮发出去的，从开头一直到上一轮第 2 处断点那一条（去掉断点标记之后），和上一轮逐字一样——上一轮写下的缓存这一轮读得到；
    第 1 处那一条连标记都每一轮一模一样。

    第 3 步（历史指针）起这一轮刚满岁数的那一轮（离现在满 `KEEP_RECENT_ROUNDS` 轮）读回来的长结果换成了指针。K = 0（CONTROL 10-26 定）时
    那就是上一轮，换掉的那几条都排在上一轮第 2 处断点**后面**（断点在上一轮的历史末尾），所以断点前那一截**一条都不变**——上一轮写下的缓存
    这一轮照旧读得到。~~K ≥ 1：刚满岁数的那一轮在断点前面，那几条不一样，上一轮第 2 处断点写下的那一份读不到~~（第 3 步交活时是 1）。"""
    requests = _three_claude_rounds(seeded, monkeypatch)
    fixed = [messages[2] for messages in requests]
    assert all(one == fixed[0] for one in fixed)
    for previous, current in pairwise(requests):
        end = _marked(previous)[-1]
        now, before = [_plain(m) for m in current[:end + 1]], [_plain(m) for m in previous[:end + 1]]
        changed = [at for at, (one, other) in enumerate(zip(now, before, strict=True)) if one != other]
        assert changed == [], [(now[at], before[at]) for at in changed]
    # 指针真换上了：第 2、3 轮发出去的第 1 轮那一章是指针（只是排在断点之后，不碍缓存）。
    assert all(POINTER_NOTE in next(m for m in later if m["role"] == "tool")["content"] for later in requests[2:])


@pytest.mark.parametrize("name", ["anthropic/claude-opus-4.6", "Claude-Sonnet-4-5", "claude-opus-4-8"])
def test_any_model_named_claude_gets_breakpoints(seeded: Path, monkeypatch: pytest.MonkeyPatch, name: str) -> None:
    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _model(requests, name))
    _round(seeded, "run-1", "第1轮", "")
    _round(seeded, "run-2", "第2轮", "")
    assert all(_marked(messages) for messages in _main(requests))


@pytest.mark.parametrize("name", ["deepseek-chat", "gpt-5.1", "demo", "qwen3-max"])
def test_models_that_are_not_claude_get_no_breakpoints(seeded: Path, monkeypatch: pytest.MonkeyPatch, name: str) -> None:
    """别的家自己按前缀缓存：一个断点都不打，内容照旧是字符串。"""
    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _model(requests, name, read_first=True))
    _round(seeded, "run-1", "第1轮", "")
    _round(seeded, "run-2", "第2轮", "")
    assert len(_main(requests)) == 3
    for body in requests:
        assert "cache_control" not in json.dumps(body)
        assert all(not isinstance(message.get("content"), list) for message in body["messages"])


def _layout(*, merged: bool) -> tuple[list[dict[str, Any]], list[Any], list[Any]]:
    """手拼一串发出去的消息：总说明、技能、上一轮一问一答、这一轮的开场、作者这一轮的话。`merged`：这家不收多条 system，开场并进了开头
    那一条（`round_instructions_last` 挪不动，原样留在开头）。"""
    from types import SimpleNamespace

    from pydantic_ai.messages import ModelRequest, UserPromptPart

    round_text = f"{ROUND_MARK}：第二轮"
    parts = [SimpleNamespace(content="可用技能：……", dynamic=False), SimpleNamespace(content=round_text, dynamic=True)]
    history = [{"role": "user", "content": "第一轮的话"}, {"role": "assistant", "content": "第一轮的回答"}]
    if merged:
        sent = [{"role": "system", "content": f"总说明\n\n可用技能：……\n\n{round_text}"}, *history, {"role": "user", "content": "第二轮的话"}]
    else:
        # 挪过去的样子同 `round_instructions_last`：和作者这一轮的话合成一条 user，开头写明 `ROUND_TEXT_LEAD`，作者原话前面单起一行
        # `AUTHOR_WORDS_LEAD`（~~一条 system~~，作者 10-11；~~单独一条 user~~，CONTROL 10-12）。
        said = f"{settings_module.ROUND_TEXT_LEAD}\n{round_text}\n\n{settings_module.AUTHOR_WORDS_LEAD}\n第二轮的话"
        sent = [{"role": "system", "content": "总说明"}, {"role": "system", "content": "可用技能：……"}, *history,
                {"role": "user", "content": said}]
    messages = [ModelRequest([UserPromptPart(content="第一轮的话")]), ModelRequest([UserPromptPart(content="第二轮的话")])]
    return sent, messages, parts


def test_breakpoints_land_on_the_skills_and_the_last_answer_when_the_round_text_was_moved() -> None:
    sent, messages, parts = _layout(merged=False)
    assert _marked(settings_module.mark_cache_breakpoints(sent, messages, parts, {})) == [1, 3]


def test_no_breakpoint_when_the_round_text_could_not_be_moved_out_of_the_opening() -> None:
    """这家不收多条 system：开场并进了开头那一条，每一轮都变——开头那一条、它后面的历史末尾都不打（打了是每一轮白写一份）。"""
    sent, messages, parts = _layout(merged=True)
    assert _marked(settings_module.mark_cache_breakpoints(sent, messages, parts, {})) == []


# ---------------------------------------------------------------------------
# 不认就去掉
# ---------------------------------------------------------------------------


def test_a_relay_that_names_cache_control_is_resent_without_breakpoints_and_remembered(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture,
) -> None:
    """中转点名不认：这一次去掉断点重发（作者看不到报错），下一轮起一开始就不打；日志记一行是哪一家，不带 key。"""
    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model",
                        lambda: _model(requests, reject=frozenset({"cache_control"})))
    caplog.set_level(logging.INFO, logger="uvicorn.error")
    _round(seeded, "run-1", "第1轮", "")
    _round(seeded, "run-2", "第2轮", "")
    sent = [bool(_marked(body["messages"])) for body in requests if "tools" in body]
    # 第 1 轮：带着被拒（400）→ 去掉重发；第 2 轮：一开始就不带。
    assert sent == [True, False, False]
    assert settings_module._CACHE_CONTROL_UNSUPPORTED == {("http://fake/v1/", CLAUDE)}
    # 错误里没点名 `ttl`：不走退 `ttl` 那一步。
    assert settings_module._CACHE_TTL_UNSUPPORTED == set()
    lines = [record.getMessage() for record in caplog.records if "cache_control not accepted" in record.getMessage()]
    assert lines == [f"cache_control not accepted: host=fake model={CLAUDE} (no cache breakpoints from now on)"]
    assert SECRET not in caplog.text


def _markers(body: dict[str, Any]) -> list[Any]:
    """一次请求里所有的 `cache_control`（消息上的、内容块上的）。"""
    found: list[Any] = []

    def walk(value: Any) -> None:
        if isinstance(value, dict):
            for key, inner in value.items():
                if key == "cache_control":
                    found.append(inner)
                else:
                    walk(inner)
        elif isinstance(value, list):
            for inner in value:
                walk(inner)

    walk(body["messages"])
    return found


def test_every_breakpoint_on_the_openai_route_keeps_the_cache_for_an_hour(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """保留 1 小时（作者 10-05）：每一次请求里每一个断点都是 `{"type": "ephemeral", "ttl": "1h"}`，不混用。"""
    for body in _three_claude_rounds(seeded, monkeypatch):
        markers = _markers({"messages": body})
        assert markers and all(marker == {"type": "ephemeral", "ttl": "1h"} for marker in markers), markers


def test_a_relay_that_names_ttl_falls_back_to_five_minutes_keeps_the_breakpoints_and_remembers(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture,
) -> None:
    """中转点名 `ttl`（`cache_control.ttl` 不认）：断点留着、去掉 `ttl` 重发（退回 5 分钟），记住这一家；下一轮一开始就不带 `ttl`。
    点名的话里也有 `cache_control` 这个词，但先退 `ttl` 这一小步，不把断点整个去掉。"""
    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _model(requests, reject=frozenset({"ttl"})))
    caplog.set_level(logging.INFO, logger="uvicorn.error")
    _round(seeded, "run-1", "第1轮", "")
    _round(seeded, "run-2", "第2轮", "")
    sent = [(bool(_markers(body)), any("ttl" in marker for marker in _markers(body))) for body in requests if "tools" in body]
    assert sent == [(True, True), (True, False), (True, False)]
    assert all(marker == {"type": "ephemeral"} for body in requests[1:] for marker in _markers(body))
    assert settings_module._CACHE_TTL_UNSUPPORTED == {("http://fake/v1/", CLAUDE)}
    assert settings_module._CACHE_CONTROL_UNSUPPORTED == set()
    lines = [record.getMessage() for record in caplog.records if "cache ttl not accepted" in record.getMessage()]
    assert lines == [f"cache ttl not accepted: host=fake model={CLAUDE} (5-minute cache from now on)"]
    assert SECRET not in caplog.text


def test_the_marker_and_ttl_are_the_contract() -> None:
    contract = json.loads((Path(__file__).parents[2] / "contracts" / "model-settings.json").read_text(encoding="utf-8"))["promptCache"]
    assert settings_module.CACHE_TTL == contract["ttl"] == "1h"
    assert settings_module.cache_control_marker() == contract["marker"]
    assert settings_module.cache_control_marker(None) == contract["fallbackMarker"]


def test_only_a_whole_word_ttl_counts_as_naming_it() -> None:
    """`throttled`、`ttls` 这种不算点名 `ttl`（限流不能被当成「不认 ttl」，不然这一家从此只有 5 分钟）；没带 `ttl` 发出去的也不算。"""
    assert settings_module.should_retry_cache_ttl(Exception("messages.0.cache_control.ttl: Extra inputs are not permitted"), True)
    assert settings_module.should_retry_cache_ttl(Exception("invalid TTL value '1h'"), True)
    assert not settings_module.should_retry_cache_ttl(Exception("429 requests are being throttled"), True)
    assert not settings_module.should_retry_cache_ttl(Exception("cache_control.ttl not permitted"), False)


def test_an_error_that_does_not_name_cache_control_is_not_retried(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """只认点名：别的 400 照常往上抛，不去掉断点乱重发，也不记。"""
    from openai import AsyncOpenAI
    from pydantic_ai.providers.openai import OpenAIProvider

    requests: list[dict[str, Any]] = []

    def handler(request: httpx2.Request) -> httpx2.Response:
        requests.append(json.loads(request.content))
        return httpx2.Response(400, json={"error": {"message": "context length exceeded", "type": "invalid_request_error"}})

    client = AsyncOpenAI(base_url="http://fake/v1", api_key=SECRET, http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)))
    monkeypatch.setattr(agent_module, "configured_model",
                        lambda: settings_module.EffortRetryModel(CLAUDE, provider=OpenAIProvider(openai_client=client)))
    with pytest.raises(AssertionError):
        _round(seeded, "run-1", "第1轮", "")
    assert [bool(_marked(body["messages"])) for body in requests] == [True]
    assert settings_module._CACHE_CONTROL_UNSUPPORTED == set()


def test_effort_cache_key_and_breakpoints_share_one_retry_loop_one_item_at_a_time() -> None:
    """三项都被点名：`max` 先退到 `high`，缓存键整格去掉，断点整个不打——一次只动一项、各记各的；下一轮一次就过。"""
    from pydantic_ai.messages import ModelRequest, UserPromptPart
    from pydantic_ai.models import ModelRequestParameters

    requests: list[dict[str, Any]] = []
    model = _model(requests, reject=frozenset({"reasoning_effort", "prompt_cache_key", "cache_control"}))
    messages = [ModelRequest([UserPromptPart(content="hello")], instructions="总说明")]
    wanted = {"openai_reasoning_effort": "max", "openai_prompt_cache_key": THREAD}

    def sent() -> list[tuple[Any, Any, bool]]:
        return [(body.get("reasoning_effort"), body.get("prompt_cache_key"), bool(_marked(body["messages"]))) for body in requests]

    asyncio.run(model.request(messages, wanted, ModelRequestParameters()))  # type: ignore[arg-type]
    assert sent() == [("max", THREAD, True), ("high", THREAD, True), ("high", None, True), ("high", None, False)]
    requests.clear()
    asyncio.run(model.request(messages, wanted, ModelRequestParameters()))  # type: ignore[arg-type]
    assert sent() == [("high", None, False)]


# ---------------------------------------------------------------------------
# 日志：各家回报缓存的名字都列出来
# ---------------------------------------------------------------------------


BASE = {"prompt_tokens": 1200, "completion_tokens": 30, "total_tokens": 1230}


@pytest.mark.parametrize(
    ("usage", "hit", "fields"),
    [
        # Anthropic 原生的名字，中转原样转回来、在顶层（pydantic-ai 不映射，从前记成 0）。
        ({**BASE, "cache_read_input_tokens": 700, "cache_creation_input_tokens": 200}, 700,
         "cache_creation_input_tokens=200 cache_read_input_tokens=700"),
        # Anthropic 的名字塞进了 `prompt_tokens_details`（pydantic-ai 整个丢掉）。
        ({**BASE, "prompt_tokens_details": {"cache_read_input_tokens": 400, "cache_creation_input_tokens": 100}}, 400,
         "prompt_tokens_details.cache_creation_input_tokens=100 prompt_tokens_details.cache_read_input_tokens=400"),
        # OpenRouter：读在 `cached_tokens`、写在 `cache_write_tokens`，都嵌在 `prompt_tokens_details` 里。
        ({**BASE, "prompt_tokens_details": {"cached_tokens": 600, "cache_write_tokens": 300}}, 600,
         "prompt_tokens_details.cache_write_tokens=300 prompt_tokens_details.cached_tokens=600"),
        # 别的叫法（`cached_creation_tokens`）、Anthropic 原生按存活时长分开的写入数（`cache_creation` 底下那两格）。
        ({**BASE, "prompt_tokens_details": {"cached_tokens": 500, "cached_creation_tokens": 50},
          "cache_creation": {"ephemeral_5m_input_tokens": 120, "ephemeral_1h_input_tokens": 0}}, 500,
         ("cache_creation.ephemeral_1h_input_tokens=0 cache_creation.ephemeral_5m_input_tokens=120 "
          "prompt_tokens_details.cached_creation_tokens=50 prompt_tokens_details.cached_tokens=500")),
        # DeepSeek：顶层的 `prompt_cache_hit_tokens`；`prompt_cache_miss_tokens` 名字里也带 cache，一并列出来。
        ({**BASE, "prompt_cache_hit_tokens": 800, "prompt_cache_miss_tokens": 400}, 800,
         "prompt_cache_hit_tokens=800 prompt_cache_miss_tokens=400"),
        # 一个都没回：写 none，命中 0。
        (BASE, 0, "none"),
    ],
)
def test_the_usage_line_lists_every_cache_number_the_relay_reported_under_its_own_name(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture,
    usage: dict[str, Any], hit: int, fields: str,
) -> None:
    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _model(requests, usage=usage))
    caplog.set_level(logging.INFO, logger="uvicorn.error")
    _round(seeded, "run-1", "作者这一轮的私话：青绫纸的来历", "【当前章】第3章 青绫纸\n【选区】雨落到第三更才停")
    lines = [record.getMessage() for record in caplog.records if record.getMessage().startswith("agent usage:")]
    assert len(lines) == 1, lines
    [line] = lines
    assert f"model={CLAUDE} requests=1 input_tokens=1200 cache_hit_tokens={hit} output_tokens=30" in line
    assert line.endswith(f"cache_fields: {fields}")
    for secret in (SECRET, "作者这一轮的私话", "青绫纸的来历", "雨落到第三更才停"):
        assert secret not in caplog.text


def test_cache_numbers_of_every_request_in_the_round_are_added_up(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture,
) -> None:
    """一轮里工具来回好几次请求：每个名字各自加起来。"""
    usage = {**BASE, "cache_read_input_tokens": 700, "prompt_tokens_details": {"cached_tokens": 0, "cache_write_tokens": 50}}
    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _model(requests, read_first=True, usage=usage))
    caplog.set_level(logging.INFO, logger="uvicorn.error")
    _round(seeded, "run-1", "第1轮", "")
    [line] = [record.getMessage() for record in caplog.records if record.getMessage().startswith("agent usage:")]
    assert "requests=2 input_tokens=2400 cache_hit_tokens=1400 output_tokens=60" in line
    assert line.endswith(
        "cache_fields: cache_read_input_tokens=1400 prompt_tokens_details.cache_write_tokens=100 prompt_tokens_details.cached_tokens=0"
    )


def test_a_non_streamed_reply_keeps_the_nested_cache_numbers_too() -> None:
    """不走流式的那一条（`_map_usage` 在模型上，流式那一条在 `_RelayStreamedResponse` 上）：嵌着的名字一样补进 `details`。"""
    from pydantic_ai.messages import ModelRequest, UserPromptPart
    from pydantic_ai.models import ModelRequestParameters

    requests: list[dict[str, Any]] = []
    usage = {**BASE, "prompt_tokens_details": {"cached_tokens": 600, "cache_write_tokens": 300}}
    model = _model(requests, usage=usage)
    response = asyncio.run(model.request([ModelRequest([UserPromptPart(content="hello")])], None, ModelRequestParameters()))
    assert response.usage.cache_read_tokens == 600
    assert response.usage.details["prompt_tokens_details.cache_write_tokens"] == 300
    assert response.usage.details["prompt_tokens_details.cached_tokens"] == 600
