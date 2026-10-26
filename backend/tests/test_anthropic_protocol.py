"""服务商档案走 Anthropic 协议（Messages API）（作者 10-05：「需要支持 anthropic 格式的 api，在编辑 provider 的时候加个 endpoint 格式
选项，可以选择是哪种类型的协议」）。

全是假服务商（httpx2 `MockTransport`）。对话那几条走产品入口 `agent.dispatch`（AG-UI 那一层照样在），模型是产品的 `ClaudeModel`，只在
`/v1/messages` 那一下把发出去的请求原样记下来；规矩照 `test_prompt_cache.py` / `test_cache_control.py`，这里是 Anthropic 版。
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
from fastapi.testclient import TestClient

import backend.agent as agent_module
import backend.settings as settings_module
from backend.app import create_app
from backend.history_pointers import POINTER_NOTE
from backend.settings import (
    ANTHROPIC_MAX_TOKENS,
    ANTHROPIC_THINKING_BUDGETS,
    ANTHROPIC_VERSION,
    REASONING_EFFORTS,
    ROUND_TEXT_LEAD,
    ClaudeModel,
    EffortRetryModel,
    anthropic_base_url,
    configured_model,
    model_view,
)
from backend.storage import seed_package
from backend.tests.test_prompt_cache import CONTEXTS, ROUND_MARK, SECRET, _put_skills, _round

CLAUDE = "claude-opus-4-8"
CONTRACT = json.loads((Path(__file__).parents[2] / "contracts" / "model-settings.json").read_text(encoding="utf-8"))


@pytest.fixture(autouse=True)
def _fresh_provider_memory(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings_module, "_EFFORT_CEILING", {})
    monkeypatch.setattr(settings_module, "_CACHE_KEY_UNSUPPORTED", set())
    monkeypatch.setattr(settings_module, "_CACHE_CONTROL_UNSUPPORTED", set())
    monkeypatch.setattr(settings_module, "_CACHE_TTL_UNSUPPORTED", set())


# ---------------------------------------------------------------------------
# 假的 Anthropic：Messages API 的流式事件
# ---------------------------------------------------------------------------


def _event(kind: str, data: dict[str, Any]) -> str:
    return f"event: {kind}\ndata: {json.dumps({'type': kind, **data}, ensure_ascii=False)}\n\n"


def _start(name: str, usage: dict[str, Any] | None) -> str:
    return _event("message_start", {"message": {
        "id": "msg_1", "type": "message", "role": "assistant", "model": name, "content": [], "stop_reason": None,
        "stop_sequence": None, "usage": usage or {"input_tokens": 100, "output_tokens": 1},
    }})


def _block(index: int, block: dict[str, Any], deltas: list[dict[str, Any]]) -> str:
    return (_event("content_block_start", {"index": index, "content_block": block})
            + "".join(_event("content_block_delta", {"index": index, "delta": delta}) for delta in deltas)
            + _event("content_block_stop", {"index": index}))


def _end(stop: str) -> str:
    return _event("message_delta", {"delta": {"stop_reason": stop, "stop_sequence": None}, "usage": {"output_tokens": 20}}) + _event("message_stop", {})


def _thinking(index: int, words: str = "想一想") -> str:
    return _block(index, {"type": "thinking", "thinking": "", "signature": ""},
                  [{"type": "thinking_delta", "thinking": words}, {"type": "signature_delta", "signature": "sig"}])


def _text(index: int, words: str) -> str:
    return _block(index, {"type": "text", "text": ""}, [{"type": "text_delta", "text": words}])


def _tool(index: int) -> str:
    return _block(index, {"type": "tool_use", "id": "toolu_read", "name": "read_chapter", "input": {}},
                  [{"type": "input_json_delta", "partial_json": json.dumps({"chapter_id": "c3"})}])


def _answer(name: str, words: str, usage: dict[str, Any] | None = None) -> str:
    return _start(name, usage) + _thinking(0) + _text(1, words) + _end("end_turn")


def _claude(requests: list[dict[str, Any]], name: str = CLAUDE, *, turns: list[str] | None = None,
            reject: Any = None, usage: dict[str, Any] | None = None, base_url: str = "https://botcf.com",
            headers: list[dict[str, str]] | None = None) -> ClaudeModel:
    """一个假的 Anthropic 服务商：记下每一次 `/v1/messages` 的请求体，按次序回话。

    - `turns`：第几次对话请求回哪一串事件（不够就重复最后一串）；不给就每次回一段思考 + 一句话；
    - `reject(body) -> str | None`：返回错误文字就回 400（Anthropic 的错误体），点名哪一格由它定；
    - 读章顺手写摘要那一下（不带工具）回一句摘要，不记。
    """
    from anthropic import AsyncAnthropic
    from pydantic_ai.providers.anthropic import AnthropicProvider

    def handler(request: httpx2.Request) -> httpx2.Response:
        body = json.loads(request.content)
        if "只总结这一章" in json.dumps(body.get("system"), ensure_ascii=False):  # 读章顺手写摘要那一下：不算对话那几次
            if body.get("stream"):
                return httpx2.Response(200, headers={"content-type": "text/event-stream"},
                                       content=(_start(name, None) + _text(0, "摘要") + _end("end_turn")).encode())
            return httpx2.Response(200, json={
                "id": "msg_s", "type": "message", "role": "assistant", "model": name, "content": [{"type": "text", "text": "摘要"}],
                "stop_reason": "end_turn", "stop_sequence": None, "usage": {"input_tokens": 10, "output_tokens": 2},
            })
        requests.append(body)
        if headers is not None:
            headers.append({key.lower(): value for key, value in request.headers.items() if key.lower() != "x-api-key"})
        refused = reject(body) if reject is not None else None
        if refused is not None:
            return httpx2.Response(400, json={"type": "error", "error": {"type": "invalid_request_error", "message": refused}})
        chunks = turns or [_answer(name, f"第 {len(requests)} 次回答", usage)]
        return httpx2.Response(200, headers={"content-type": "text/event-stream"},
                               content=chunks[min(len(requests), len(chunks)) - 1].encode())

    client = AsyncAnthropic(base_url=base_url, api_key=SECRET, max_retries=0,
                            http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)))
    return ClaudeModel(name, provider=AnthropicProvider(anthropic_client=client))


def _request(model: ClaudeModel, settings: dict[str, Any] | None = None) -> None:
    from pydantic_ai.messages import ModelRequest, UserPromptPart
    from pydantic_ai.models import ModelRequestParameters

    async def run() -> None:
        async with model.request_stream([ModelRequest([UserPromptPart(content="你好")])], settings,  # type: ignore[arg-type]
                                        ModelRequestParameters()) as stream:
            async for _ in stream:
                pass

    asyncio.run(run())


# ---------------------------------------------------------------------------
# 档案的 protocol：读、写
# ---------------------------------------------------------------------------


def _write_settings(config: Path, profiles: list[dict[str, Any]], agent: dict[str, Any] | None = None) -> str:
    config.mkdir(exist_ok=True)
    raw = json.dumps({"version": 3, "profiles": profiles, **({"agent": agent} if agent else {})}, ensure_ascii=False)
    (config / "settings.json").write_text(raw, encoding="utf-8")
    return raw


def _profile(**over: Any) -> dict[str, Any]:
    return {"id": "p1", "name": "中转", "baseUrl": "https://botcf.com/v1", "apiKey": SECRET, "enabled": True,
            "enabledModels": [CLAUDE], "availableModels": [], "keyless": False, **over}


def test_an_old_profile_without_protocol_reads_as_openai_and_the_file_is_not_touched(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    raw = _write_settings(tmp_path / "config", [_profile()])
    assert [profile["protocol"] for profile in model_view()["profiles"]] == ["openai"]
    assert (tmp_path / "config" / "settings.json").read_text(encoding="utf-8") == raw


def test_put_provider_saves_anthropic_reads_it_back_keeps_everything_else_and_keeps_it_when_not_given(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"
    seed_package(package)
    client = TestClient(create_app(package))
    body = {"profileId": "p1", "baseUrl": "https://botcf.com", "apiKey": "sk-ant-test-1234", "enabledModels": [CLAUDE], "name": "botcf"}
    assert client.put("/settings/provider", json={**body, "protocol": "anthropic"}).status_code == 200
    view = client.get("/settings/model").json()["profiles"]
    assert [(p["id"], p["name"], p["baseUrl"], p["enabledModels"], p["keyless"], p["enabled"], p["protocol"]) for p in view] == [
        ("p1", "botcf", "https://botcf.com", [CLAUDE], False, True, "anthropic")]
    assert view[0]["apiKey"]["configured"] is True
    # 不给 protocol：保留原来的；key 没给也照旧（同一个地址）。
    assert client.put("/settings/provider", json={k: v for k, v in body.items() if k != "apiKey"}).status_code == 200
    stored = json.loads((tmp_path / "config" / "settings.json").read_text(encoding="utf-8"))["profiles"][0]
    assert stored["protocol"] == "anthropic"
    assert stored["apiKey"] == "sk-ant-test-1234"
    # 改回 openai 也认。
    client.put("/settings/provider", json={**body, "protocol": "openai"})
    assert client.get("/settings/model").json()["profiles"][0]["protocol"] == "openai"


def test_a_new_profile_without_protocol_is_openai_and_a_bad_value_is_refused(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    client = TestClient(create_app())
    client.put("/settings/provider", json={"profileId": "new", "baseUrl": "https://x/v1", "apiKey": "k-12345", "enabledModels": []})
    stored = json.loads((tmp_path / "config" / "settings.json").read_text(encoding="utf-8"))["profiles"][0]
    assert stored["protocol"] == "openai"
    assert client.put("/settings/provider", json={"profileId": "new", "baseUrl": "https://x/v1", "protocol": "gemini"}).status_code == 422


# ---------------------------------------------------------------------------
# 模型：anthropic 档走 ClaudeModel，openai 档还是原来那条
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("base", ["https://botcf.com", "https://botcf.com/", "https://botcf.com/v1", "https://botcf.com/v1/"])
def test_an_anthropic_profile_gets_the_claude_model_on_the_sdk_root(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, base: str) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    _write_settings(tmp_path / "config", [_profile(baseUrl=base, protocol="anthropic")], {"profileId": "p1", "model": CLAUDE})
    model = configured_model()
    assert isinstance(model, ClaudeModel)
    assert str(model.client.base_url).rstrip("/") == "https://botcf.com"
    assert model.model_name == CLAUDE
    # 连接 10 秒、读 300 秒：真打 botcf 时 10 秒的读超时把思考深一点的那一轮掐断过。
    timeout = model.client.timeout
    assert isinstance(timeout, httpx2.Timeout)
    assert (timeout.connect, timeout.read) == (10.0, settings_module.CHAT_READ_TIMEOUT) == (10.0, 300.0)
    assert model.client.max_retries == 0


def test_an_openai_profile_still_gets_the_openai_model(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    _write_settings(tmp_path / "config", [_profile()], {"profileId": "p1", "model": CLAUDE})
    assert isinstance(configured_model(), EffortRetryModel)


def test_an_openai_profile_client_waits_300_seconds_for_the_next_byte_but_10_to_connect(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """OpenAI 兼容那条（作者现在聊天走的就是它）同 Anthropic 那条：连接 10 秒、读 300 秒、不自动重试。~~连读一起 10 秒~~：中转把思考攒着
    不往外吐，深一点的思考就是十几秒的空等，10 秒的读超时把一轮掐断过（10-05 真打 botcf）。"""
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    _write_settings(tmp_path / "config", [_profile()], {"profileId": "p1", "model": CLAUDE})
    model = configured_model()
    assert isinstance(model, EffortRetryModel)
    timeout = model.client.timeout
    assert isinstance(timeout, httpx2.Timeout)
    assert (timeout.connect, timeout.read) == (10.0, settings_module.CHAT_READ_TIMEOUT) == (10.0, 300.0)
    assert model.client.max_retries == 0


@pytest.mark.parametrize(("typed", "root"), [
    ("https://api.anthropic.com", "https://api.anthropic.com"),
    ("https://api.anthropic.com/v1", "https://api.anthropic.com"),
    ("https://api.anthropic.com/v1/messages", "https://api.anthropic.com"),
    (" https://relay.example/claude/v1/ ", "https://relay.example/claude"),
])
def test_both_ways_of_writing_the_base_url_land_on_the_same_root(typed: str, root: str) -> None:
    assert anthropic_base_url(typed) == root


# ---------------------------------------------------------------------------
# 思考深度：五档发成什么、退档、记上限
# ---------------------------------------------------------------------------


def test_the_mapping_constants_are_the_contract() -> None:
    contract = CONTRACT["anthropicThinking"]
    assert contract["maxTokens"] == ANTHROPIC_MAX_TOKENS
    assert contract["budget"] == ANTHROPIC_THINKING_BUDGETS
    assert list(contract["adaptive"]["effort"]) == list(REASONING_EFFORTS)
    assert CONTRACT["protocol"]["anthropicModelList"]["anthropicVersion"] == ANTHROPIC_VERSION
    assert all(budget < ANTHROPIC_MAX_TOKENS for budget in ANTHROPIC_THINKING_BUDGETS.values())


@pytest.mark.parametrize("level", list(REASONING_EFFORTS))
def test_an_adaptive_model_gets_adaptive_thinking_and_the_level_as_effort(level: str) -> None:
    requests: list[dict[str, Any]] = []
    _request(_claude(requests, "claude-opus-4-8"), {"openai_reasoning_effort": level})  # type: ignore[arg-type]
    [body] = requests
    assert body["thinking"] == {"type": "adaptive"}
    assert body["output_config"] == {"effort": level}
    assert body["max_tokens"] == ANTHROPIC_MAX_TOKENS
    assert "openai_reasoning_effort" not in json.dumps(body)


def test_a_model_without_xhigh_gets_high_instead() -> None:
    requests: list[dict[str, Any]] = []
    for level in ("xhigh", "max"):
        _request(_claude(requests, "claude-opus-4-6"), {"openai_reasoning_effort": level})  # type: ignore[arg-type]
    assert [body["output_config"] for body in requests] == [{"effort": "high"}, {"effort": "max"}]


@pytest.mark.parametrize("name", ["claude-haiku-4-5", "my-relay-claude-alias"])
@pytest.mark.parametrize("level", list(REASONING_EFFORTS))
def test_older_or_unknown_models_get_budget_thinking(name: str, level: str) -> None:
    requests: list[dict[str, Any]] = []
    _request(_claude(requests, name), {"openai_reasoning_effort": level})  # type: ignore[arg-type]
    [body] = requests
    assert body["thinking"] == {"type": "enabled", "budget_tokens": ANTHROPIC_THINKING_BUDGETS[level]}
    assert "output_config" not in body
    assert body["max_tokens"] == ANTHROPIC_MAX_TOKENS


def test_a_rejected_effort_steps_down_to_high_and_is_remembered() -> None:
    """点名 `effort`：`max` 先退到 `high`，记住；下一次一开始就发 `high`。"""
    requests: list[dict[str, Any]] = []

    def reject(body: dict[str, Any]) -> str | None:
        effort = (body.get("output_config") or {}).get("effort")
        return f"output_config.effort: {effort} is not supported for this model" if effort in {"xhigh", "max"} else None

    model = _claude(requests, reject=reject)
    _request(model, {"openai_reasoning_effort": "max"})  # type: ignore[arg-type]
    _request(model, {"openai_reasoning_effort": "max"})  # type: ignore[arg-type]
    assert [(body.get("output_config") or {}).get("effort") for body in requests] == ["max", "high", "high"]
    assert settings_module._EFFORT_CEILING == {("https://botcf.com", CLAUDE): "high"}


def test_a_rejected_thinking_is_dropped_and_remembered() -> None:
    """点名 `thinking`（这个中转不认这种思考写法）：这一格整个不发，记住。"""
    requests: list[dict[str, Any]] = []

    def reject(body: dict[str, Any]) -> str | None:
        return "thinking: adaptive thinking is not supported" if "thinking" in body else None

    model = _claude(requests, reject=reject)
    _request(model, {"openai_reasoning_effort": "high"})  # type: ignore[arg-type]
    _request(model, {"openai_reasoning_effort": "high"})  # type: ignore[arg-type]
    assert [("thinking" in body, "output_config" in body) for body in requests] == [(True, True), (False, False), (False, False)]


def test_an_error_that_names_nothing_is_not_retried() -> None:
    requests: list[dict[str, Any]] = []
    model = _claude(requests, reject=lambda body: "prompt is too long")
    with pytest.raises(Exception, match="prompt is too long"):
        _request(model, {"openai_reasoning_effort": "max"})  # type: ignore[arg-type]
    assert len(requests) == 1
    assert settings_module._EFFORT_CEILING == {}


# ---------------------------------------------------------------------------
# 本轮那一段的位置、缓存断点、逐字稳定（走产品入口，三轮，第一轮读一次章）
# ---------------------------------------------------------------------------


def _three_rounds(package: Path, monkeypatch: pytest.MonkeyPatch, **claude: Any) -> list[dict[str, Any]]:
    _put_skills()
    requests: list[dict[str, Any]] = []
    first = _start(CLAUDE, None) + _thinking(0) + _tool(1) + _end("tool_use")
    turns = [first] + [_answer(CLAUDE, f"第 {n} 次回答") for n in range(2, 6)]
    monkeypatch.setattr(agent_module, "configured_model", lambda: _claude(requests, turns=turns, **claude))
    for at, context in enumerate(CONTEXTS, start=1):
        _round(package, f"run-{at}", f"第{at}轮：请看看这一章", context)
    # 第 1 轮两次（读章前、读章回来之后），第 2、3 轮各一次。
    assert len(requests) == 4
    return requests


def _marks(body: dict[str, Any]) -> list[tuple[str, int, int]]:
    """打了断点的那几块：("system", -, 第几块) / ("messages", 第几条, 第几块)。"""
    found = [("system", -1, i) for i, block in enumerate(body.get("system") or []) if "cache_control" in block]
    for m, message in enumerate(body["messages"]):
        content = message["content"] if isinstance(message["content"], list) else []
        found += [("messages", m, i) for i, block in enumerate(content) if "cache_control" in block]
    return found


def _bare(value: Any) -> Any:
    """去掉断点标记之后的样子（比前缀用）。"""
    if isinstance(value, dict):
        return {k: _bare(v) for k, v in value.items() if k != "cache_control"}
    if isinstance(value, list):
        return [_bare(v) for v in value]
    return value


def _author_block(body: dict[str, Any], words: str) -> tuple[int, int]:
    return next((m, i) for m in range(len(body["messages"]) - 1, -1, -1) if body["messages"][m]["role"] == "user"
                for i, block in enumerate(body["messages"][m]["content"]) if block.get("text") == words)


def test_round_text_leaves_the_system_and_sits_right_before_the_authors_words(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """本轮那一段不在 system 里；在作者这一轮那句话所在的那条 user 消息里、那句话正前面一块，开头写明系统附上的。"""
    requests = _three_rounds(seeded, monkeypatch)
    rounds = [(requests[0], 1), (requests[1], 1), (requests[2], 2), (requests[3], 3)]
    for body, at in rounds:
        assert ROUND_MARK not in json.dumps(body["system"], ensure_ascii=False)
        m, i = _author_block(body, f"第{at}轮：请看看这一章")
        round_text = body["messages"][m]["content"][i - 1]["text"]
        assert round_text.startswith(ROUND_TEXT_LEAD + "\n")
        assert ROUND_MARK in round_text and CONTEXTS[at - 1] in round_text
        # 整串里只有这一处带着它。
        assert json.dumps(body, ensure_ascii=False).count(ROUND_MARK) == 1


def test_breakpoints_sit_on_the_fixed_system_end_and_the_last_block_before_this_round(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    requests = _three_rounds(seeded, monkeypatch)
    for body, at in ((requests[0], 1), (requests[1], 1), (requests[2], 2), (requests[3], 3)):
        marks = _marks(body)
        assert len(marks) == 2, marks
        assert marks[0] == ("system", -1, len(body["system"]) - 1)
        m, i = _author_block(body, f"第{at}轮：请看看这一章")
        # 第 2 处：本轮那一段（作者那句话前一块）之前、挂得上的最后一块——不是本轮那一段、不是作者那句话。
        _, mark_m, mark_i = marks[1]
        assert (mark_m, mark_i) < (m, i - 1)
        block = body["messages"][mark_m]["content"][mark_i]
        assert block["type"] not in {"thinking", "redacted_thinking"}
        assert ROUND_MARK not in json.dumps(block, ensure_ascii=False)
        between = [b for mm in range(mark_m, m + 1) for ii, b in enumerate(body["messages"][mm]["content"])
                   if (mm, ii) > (mark_m, mark_i) and (mm, ii) < (m, i - 1)]
        assert all(b["type"] in {"thinking", "redacted_thinking"} for b in between), between
    # 第 1 轮：第 2 处落在开场盘点那一块上（第一条 user 的第一块）。
    assert _marks(requests[0])[1] == ("messages", 0, 0)
    assert requests[0]["messages"][0]["content"][0]["text"].startswith("开场盘点（系统附上的，不是作者的话）")
    # 第 3 轮：第 2 处落在第 2 轮的回答上。
    _, mark_m, mark_i = _marks(requests[3])[1]
    assert requests[3]["messages"][mark_m]["content"][mark_i]["text"] == "第 3 次回答"


def test_every_round_resends_the_marked_prefix_word_for_word(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """判据：下一次请求的工具、system、消息，从开头到上一次第 2 处断点那一块，去掉标记后和上一次逐字一样——上一次写下的缓存这一次
    读得到；system 那一段连标记都每一次一模一样。

    第 3 步（历史指针）起**有一处例外**，同 `test_cache_control.py` 那一条：这一轮刚满岁数的那一轮读回来的长结果（`tool_result` 那一块）换成了
    指针，第 3 轮比第 2 轮只有第 1 轮读回来的那一章那一块不一样；从它起上一次第 2 处断点写下的那一份这一次读不到（K ≥ 1 的代价）。"""
    requests = _three_rounds(seeded, monkeypatch)
    for previous, current in pairwise(requests):
        assert current["tools"] == previous["tools"]
        assert current["system"] == previous["system"]
        _, m, i = _marks(previous)[1]
        now = [*_bare(current["messages"][:m]), {**_bare(current["messages"][m]), "content": _bare(current["messages"][m]["content"][:i + 1])}]
        before = [*_bare(previous["messages"][:m]), {**_bare(previous["messages"][m]), "content": _bare(previous["messages"][m]["content"][:i + 1])}]
        changed = [(mm, ii) for mm, (one, other) in enumerate(zip(now, before, strict=True)) if one != other
                   for ii, (a, b) in enumerate(zip(one["content"], other["content"], strict=True)) if a != b]
        for mm, ii in changed:
            block, was = now[mm]["content"][ii], before[mm]["content"][ii]
            assert block["type"] == was["type"] == "tool_result" and block["tool_use_id"] == was["tool_use_id"]
            assert POINTER_NOTE in json.dumps(block, ensure_ascii=False) and POINTER_NOTE not in json.dumps(was, ensure_ascii=False)
        # 换成指针的只有第 3 轮（第 1 轮那一章）。
        assert len(changed) == (1 if current is requests[-1] else 0), changed


def test_the_opening_inventory_stays_before_the_first_rounds_words_in_every_round(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    requests = _three_rounds(seeded, monkeypatch)
    first = [block["text"] for block in requests[3]["messages"][0]["content"]]
    assert first[0].startswith("开场盘点（系统附上的，不是作者的话）")
    assert first[-1] == "第1轮：请看看这一章"


def test_the_second_breakpoint_skips_a_thinking_block_and_a_lost_authors_words_leave_the_layout_alone() -> None:
    """直接排一串：上一条回复以思考块结尾（Anthropic 不许在思考块上打断点）→ ② 落在它前面那块文字上；本轮那一段挪到作者那句话正前面。
    认不出作者这一轮的话 → 那一段留在 system 里、只打 ①（打在静态那几块的最后一块上，不打在那一段上）。"""
    from types import SimpleNamespace

    from pydantic_ai.messages import ModelMessage, ModelRequest, UserPromptPart

    from backend.settings import claude_round_layout

    parts = [SimpleNamespace(content="技能", dynamic=False), SimpleNamespace(content="本轮那一段", dynamic=True)]
    system = [{"type": "text", "text": "总说明"}, {"type": "text", "text": "技能"}, {"type": "text", "text": "本轮那一段"}]
    history = [
        {"role": "user", "content": [{"type": "text", "text": "第一轮"}]},
        {"role": "assistant", "content": [{"type": "text", "text": "回答"}, {"type": "thinking", "thinking": "…", "signature": "s"}]},
        {"role": "user", "content": [{"type": "text", "text": "第二轮"}]},
    ]
    messages: list[ModelMessage] = [ModelRequest([UserPromptPart(content="第一轮")]), ModelRequest([UserPromptPart(content="第二轮")])]
    kept, out = claude_round_layout(system, history, parts, messages, cache=True)
    assert [block["text"] for block in kept] == ["总说明", "技能"]
    assert "cache_control" in kept[1] and "cache_control" not in kept[0]
    assert out[1]["content"][0] == {"type": "text", "text": "回答", "cache_control": {"type": "ephemeral", "ttl": "1h"}}
    assert "cache_control" not in out[1]["content"][1]
    assert out[2]["content"] == [{"type": "text", "text": ROUND_TEXT_LEAD + "\n本轮那一段"}, {"type": "text", "text": "第二轮"}]

    lost: list[ModelMessage] = [ModelRequest([UserPromptPart(content="这一句不在消息里")])]
    kept, out = claude_round_layout(system, history, parts, lost, cache=True)
    assert [block["text"] for block in kept] == ["总说明", "技能", "本轮那一段"]
    assert ["cache_control" in block for block in kept] == [False, True, False]
    assert not any("cache_control" in block for message in out for block in message["content"])


def test_the_author_saying_the_same_words_twice_puts_this_rounds_text_in_the_last_user_message(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """作者在同一条对话里说两次「继续」（第一轮、第三轮）：本轮那一段跟着**最后一条** user 走；更早那条「继续」逐字没动（和上一轮发的一样），
    ② 落在第二轮的回答上——认成第一次出现的那条的话，那一段塞进第一轮那条里，历史前缀变了、缓存全断、位置也错。"""
    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _claude(requests))
    for at, words in enumerate(["继续", "第二轮的话", "继续"], start=1):
        _round(seeded, f"run-{at}", words, f"【当前章】第{at}轮的上下文")
    assert len(requests) == 3
    second, third = requests[1], requests[2]
    users = [m for m, message in enumerate(third["messages"]) if message["role"] == "user"]
    first_user, last_user = third["messages"][users[0]], third["messages"][users[-1]]
    assert users[-1] == len(third["messages"]) - 1
    # 本轮那一段在最后一条 user 里、那句「继续」正前面：这一条正好两块。
    texts = [block["text"] for block in last_user["content"]]
    assert len(texts) == 2, f"最后一条 user 里没有本轮那一段：{texts}"
    assert texts[1] == "继续"
    assert texts[0].startswith(ROUND_TEXT_LEAD + "\n") and "第3轮的上下文" in texts[0]
    # 第一轮那条「继续」：开场盘点 + 那句话，和上一轮发出去的逐字一样，没夹进本轮那一段。
    assert [block["text"] for block in first_user["content"]][-1] == "继续"
    assert ROUND_MARK not in json.dumps(first_user, ensure_ascii=False)
    assert _bare(first_user) == _bare(second["messages"][users[0]])
    # ② 落在第二轮的回答上（本轮那一段前面挂得上的最后一块），整串只有这一处带本轮那一段。
    _, mark_m, mark_i = _marks(third)[1]
    assert third["messages"][mark_m]["content"][mark_i]["text"] == "第 2 次回答"
    assert json.dumps(third, ensure_ascii=False).count(ROUND_MARK) == 1


def test_a_relay_that_names_cache_control_is_resent_without_breakpoints_and_remembered(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture,
) -> None:
    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _claude(
        requests, reject=lambda body: "cache_control: Extra inputs are not permitted" if "cache_control" in json.dumps(body) else None))
    caplog.set_level(logging.INFO, logger="uvicorn.error")
    _round(seeded, "run-1", "第1轮", "")
    _round(seeded, "run-2", "第2轮", "")
    assert [bool(_marks(body)) for body in requests] == [True, False, False]
    assert any("cache_control not accepted: host=botcf.com model=claude-opus-4-8" in record.getMessage() for record in caplog.records)
    assert SECRET not in caplog.text


def _all_markers(body: dict[str, Any]) -> list[Any]:
    """一次请求里所有的 `cache_control`（system、消息里的每一块）。"""
    found = [block["cache_control"] for block in body.get("system") or [] if "cache_control" in block]
    return found + [block["cache_control"] for message in body["messages"] for block in message["content"]
                    if isinstance(block, dict) and "cache_control" in block]


def test_every_breakpoint_on_the_anthropic_route_keeps_the_cache_for_an_hour_without_a_beta_header(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """保留 1 小时（作者 10-05）：每一次请求的两个断点都是 `{"type": "ephemeral", "ttl": "1h"}`；1 小时已经是正式功能，不带
    `anthropic-beta: extended-cache-ttl-…`。"""
    _put_skills()
    requests: list[dict[str, Any]] = []
    headers: list[dict[str, str]] = []
    first = _start(CLAUDE, None) + _thinking(0) + _tool(1) + _end("tool_use")
    turns = [first] + [_answer(CLAUDE, f"第 {n} 次回答") for n in range(2, 6)]
    monkeypatch.setattr(agent_module, "configured_model", lambda: _claude(requests, turns=turns, headers=headers))
    for at, context in enumerate(CONTEXTS, start=1):
        _round(seeded, f"run-{at}", f"第{at}轮：请看看这一章", context)
    assert len(requests) == 4
    for body in requests:
        assert _all_markers(body) == [{"type": "ephemeral", "ttl": "1h"}] * 2
    for sent in headers:
        assert "extended-cache-ttl" not in sent.get("anthropic-beta", "")


def test_a_relay_that_names_ttl_on_the_anthropic_route_falls_back_to_five_minutes_and_remembers(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture,
) -> None:
    """点名 `cache_control.ttl`：断点留着、去掉 `ttl` 重发，记住；下一轮一开始就是 5 分钟的。断点没被整个去掉。"""
    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _claude(
        requests, reject=lambda body: "system.1.cache_control.ttl: Extra inputs are not permitted" if '"ttl"' in json.dumps(body) else None))
    caplog.set_level(logging.INFO, logger="uvicorn.error")
    _round(seeded, "run-1", "第1轮", "")
    _round(seeded, "run-2", "第2轮", "")
    assert [[marker.get("ttl") for marker in _all_markers(body)] for body in requests] == [["1h", "1h"], [None, None], [None, None]]
    assert settings_module._CACHE_TTL_UNSUPPORTED == {("https://botcf.com", CLAUDE)}
    assert settings_module._CACHE_CONTROL_UNSUPPORTED == set()
    assert any(f"cache ttl not accepted: host=botcf.com model={CLAUDE}" in record.getMessage() for record in caplog.records)
    assert SECRET not in caplog.text


def test_the_usage_line_shows_one_hour_and_five_minute_writes_separately(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture,
) -> None:
    """Anthropic 回包里按 1 小时 / 5 分钟分开记的写入（`cache_creation.ephemeral_*`）列进 `cache_fields`，看得出是不是真按 1 小时写的。"""
    usage = {"input_tokens": 300, "output_tokens": 1, "cache_read_input_tokens": 0, "cache_creation_input_tokens": 1500,
             "cache_creation": {"ephemeral_1h_input_tokens": 1500, "ephemeral_5m_input_tokens": 0}}
    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _claude(requests, usage=usage))
    caplog.set_level(logging.INFO, logger="uvicorn.error")
    _round(seeded, "run-1", "第1轮", "")
    [line] = [r.getMessage() for r in caplog.records if r.getMessage().startswith("agent usage:")]
    assert line.endswith("cache_fields: cache_creation.ephemeral_1h_input_tokens=1500 cache_creation.ephemeral_5m_input_tokens=0 "
                         "cache_creation_input_tokens=1500 cache_read_input_tokens=0")


def test_a_non_streamed_reply_keeps_the_one_hour_and_five_minute_writes_too() -> None:
    """不走流式的那一条（读章顺手写摘要用的就是它）：一样补进 `details`。"""
    from anthropic import AsyncAnthropic
    from pydantic_ai.messages import ModelRequest, UserPromptPart
    from pydantic_ai.models import ModelRequestParameters
    from pydantic_ai.providers.anthropic import AnthropicProvider

    def handler(request: httpx2.Request) -> httpx2.Response:
        return httpx2.Response(200, json={
            "id": "m", "type": "message", "role": "assistant", "model": CLAUDE, "content": [{"type": "text", "text": "好"}],
            "stop_reason": "end_turn", "stop_sequence": None,
            "usage": {"input_tokens": 10, "output_tokens": 1, "cache_creation_input_tokens": 700, "cache_read_input_tokens": 0,
                      "cache_creation": {"ephemeral_1h_input_tokens": 700, "ephemeral_5m_input_tokens": 0}},
        })

    # 超时同产品那条（`configured_model`）：SDK 见到没给超时、`max_tokens` 又大的非流式请求会直接拒（「Streaming is required…」）。
    client = AsyncAnthropic(base_url="https://botcf.com", api_key=SECRET, max_retries=0,
                            timeout=httpx2.Timeout(10.0, read=settings_module.CHAT_READ_TIMEOUT),
                            http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)))
    model = ClaudeModel(CLAUDE, provider=AnthropicProvider(anthropic_client=client))
    response = asyncio.run(model.request([ModelRequest([UserPromptPart(content="你好")])], None, ModelRequestParameters()))
    assert response.usage.details["cache_creation.ephemeral_1h_input_tokens"] == 700
    assert response.usage.details["cache_creation.ephemeral_5m_input_tokens"] == 0
    assert response.usage.cache_write_tokens == 700


def test_the_usage_line_reads_anthropic_cache_numbers(seeded: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture) -> None:
    usage = {"input_tokens": 300, "output_tokens": 1, "cache_read_input_tokens": 1200, "cache_creation_input_tokens": 500}
    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _claude(requests, usage=usage))
    caplog.set_level(logging.INFO, logger="uvicorn.error")
    _round(seeded, "run-1", "作者这一轮的私话：青绫纸的来历", "")
    [line] = [r.getMessage() for r in caplog.records if r.getMessage().startswith("agent usage:")]
    assert f"model={CLAUDE} requests=1" in line
    assert "cache_hit_tokens=1200" in line
    assert "cache_creation_input_tokens=500" in line and "cache_read_input_tokens=1200" in line
    for secret in (SECRET, "作者这一轮的私话"):
        assert secret not in caplog.text


# ---------------------------------------------------------------------------
# 思考 + 工具调用的流式：不会撞上 OpenAI 中转那种「工具之后又来思考」的 AssertionError
# ---------------------------------------------------------------------------


def test_thinking_after_a_tool_call_in_the_same_reply_does_not_end_the_round(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Anthropic 的每一块自带下标（`index`），工具调用之后再来的思考是新的一块。照 botcf 那种先后排一遍：思考 → 工具 → 思考。"""
    requests: list[dict[str, Any]] = []
    odd = _start(CLAUDE, None) + _thinking(0) + _tool(1) + _thinking(2, "\n") + _end("tool_use")
    monkeypatch.setattr(agent_module, "configured_model", lambda: _claude(requests, turns=[odd, _answer(CLAUDE, "好")]))
    _round(seeded, "run-1", "这本书现在有哪些设定卡？", "")
    assert len(requests) == 2
    # 下一次请求里，上一条回复的思考（带签名）和工具调用原样发回去。
    assistant = next(message for message in requests[1]["messages"] if message["role"] == "assistant")
    assert [block["type"] for block in assistant["content"]] == ["thinking", "tool_use", "thinking"]
    assert assistant["content"][0]["signature"] == "sig"


# ---------------------------------------------------------------------------
# 拉模型列表：GET {根}/v1/models，带 x-api-key 和 anthropic-version
# ---------------------------------------------------------------------------


def _model_list(monkeypatch: pytest.MonkeyPatch, seen: list[httpx2.Request], status: int = 200) -> None:
    def handler(request: httpx2.Request) -> httpx2.Response:
        seen.append(request)
        if status != 200:
            return httpx2.Response(status, json={"type": "error", "error": {"type": "authentication_error", "message": "invalid x-api-key"}})
        return httpx2.Response(200, json={"data": [{"type": "model", "id": "claude-opus-4-8"}, {"type": "model", "id": "claude-sonnet-5"}],
                                          "has_more": False, "first_id": "claude-opus-4-8", "last_id": "claude-sonnet-5"})

    monkeypatch.setattr(settings_module, "_http_client", lambda: httpx2.AsyncClient(transport=httpx2.MockTransport(handler)))


@pytest.mark.parametrize("base", ["https://botcf.com", "https://botcf.com/v1"])
def test_listing_models_on_an_anthropic_profile_calls_v1_models_with_both_headers(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, base: str,
) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    _write_settings(tmp_path / "config", [_profile(baseUrl=base, protocol="anthropic")])
    seen: list[httpx2.Request] = []
    _model_list(monkeypatch, seen)
    response = TestClient(create_app()).post("/settings/provider/models", json={"profileId": "p1", "baseUrl": base})
    assert response.json() == {"models": ["claude-opus-4-8", "claude-sonnet-5"]}
    [request] = seen
    assert str(request.url).split("?")[0] == "https://botcf.com/v1/models"
    assert request.headers["x-api-key"] == SECRET
    assert request.headers["anthropic-version"] == ANTHROPIC_VERSION
    assert "authorization" not in request.headers


def test_a_model_list_with_more_than_one_page_is_read_to_the_end(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """`has_more` 就接着翻：第二次请求带上一页的 `last_id` 作 `after_id`，两页的 id 都在。"""
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    _write_settings(tmp_path / "config", [_profile(protocol="anthropic")])
    seen: list[httpx2.Request] = []

    def handler(request: httpx2.Request) -> httpx2.Response:
        seen.append(request)
        if "after_id" not in request.url.params:
            return httpx2.Response(200, json={"data": [{"type": "model", "id": "claude-opus-4-8"}, {"type": "model", "id": "claude-opus-4-6"}],
                                              "has_more": True, "first_id": "claude-opus-4-8", "last_id": "claude-opus-4-6"})
        return httpx2.Response(200, json={"data": [{"type": "model", "id": "claude-sonnet-5"}],
                                          "has_more": False, "first_id": "claude-sonnet-5", "last_id": "claude-sonnet-5"})

    monkeypatch.setattr(settings_module, "_http_client", lambda: httpx2.AsyncClient(transport=httpx2.MockTransport(handler)))
    response = TestClient(create_app()).post("/settings/provider/models", json={"profileId": "p1", "baseUrl": "https://botcf.com/v1"})
    assert response.json() == {"models": ["claude-opus-4-8", "claude-opus-4-6", "claude-sonnet-5"]}
    assert len(seen) == 2
    assert "after_id" not in seen[0].url.params
    assert seen[1].url.params["after_id"] == "claude-opus-4-6"
    assert all(request.url.path == "/v1/models" and request.headers["anthropic-version"] == ANTHROPIC_VERSION for request in seen)


def test_a_draft_protocol_in_the_request_wins_over_the_saved_one(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """编辑里刚改成 anthropic、还没存：按草稿拉。"""
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    _write_settings(tmp_path / "config", [_profile()])
    seen: list[httpx2.Request] = []
    _model_list(monkeypatch, seen)
    response = TestClient(create_app()).post("/settings/provider/models",
                                             json={"profileId": "p1", "baseUrl": "https://botcf.com/v1", "protocol": "anthropic"})
    assert response.json()["models"] == ["claude-opus-4-8", "claude-sonnet-5"]
    assert len(seen) == 1


def test_a_keyless_anthropic_profile_lists_models_without_a_key(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """无需 key 的（本地代理）：照旧能拉，不带 `x-api-key`。"""
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    _write_settings(tmp_path / "config", [_profile(baseUrl="http://127.0.0.1:8317", apiKey="", keyless=True, protocol="anthropic")])
    seen: list[httpx2.Request] = []
    _model_list(monkeypatch, seen)
    response = TestClient(create_app()).post("/settings/provider/models", json={"profileId": "p1", "baseUrl": "http://127.0.0.1:8317"})
    assert response.json()["models"] == ["claude-opus-4-8", "claude-sonnet-5"]
    assert "x-api-key" not in seen[0].headers
    assert seen[0].headers["anthropic-version"] == ANTHROPIC_VERSION


def test_a_refused_model_list_says_so_in_words(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    _write_settings(tmp_path / "config", [_profile(protocol="anthropic")])
    _model_list(monkeypatch, [], status=401)
    response = TestClient(create_app()).post("/settings/provider/models", json={"profileId": "p1", "baseUrl": "https://botcf.com/v1"})
    assert response.json() == {"models": [], "error": "model_list_failed", "reason": "服务商拒绝了请求（401）"}
    assert SECRET not in response.text
