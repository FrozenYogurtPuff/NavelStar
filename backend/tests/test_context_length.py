"""长对话第一步 ② 量长度（order-be-long-chat 第一步，EXP-BATCH13 单 33；`context_length.py`，合同 `contracts/long-chat-1.json`）：
真数优先（最近那一轮最后一次请求服务商报的输入 + 输出，不是一轮加总）；没报时按字估、中文一字 ≥ 1 token；有真数就校准；模型能接多长——
设置里作者填的 > 内置的表 > 128k，撞过一次「太长」往下调，作者再填一次作废。
"""
from __future__ import annotations

import json
import math
import sqlite3
from collections.abc import AsyncIterator
from contextlib import closing
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic_ai.messages import ModelMessagesTypeAdapter, ModelResponse, TextPart
from pydantic_ai.models.function import DeltaToolCall, FunctionModel

import backend.agent as agent_module
from backend.app import create_app
from backend.collab import save_round
from backend.context_length import DEFAULT_CONTEXT_WINDOW, estimate_tokens
from backend.tests.conftest import run_agui_dispatch

CONTRACT = json.loads((Path(__file__).parents[2] / "contracts" / "long-chat-1.json").read_text(encoding="utf-8"))
T = "length-thread"
LENGTH = f"/agent/threads/{T}/length"
PROFILE = "p-long"


def _replying(text: str = "好的。") -> Any:
    def model(*_args: Any) -> FunctionModel:
        async def stream(_messages: Any, _info: Any) -> AsyncIterator[str]:
            yield text
        return FunctionModel(stream_function=stream)
    return model


def _failing(message: str) -> Any:
    def model(*_args: Any) -> FunctionModel:
        async def stream(_messages: Any, _info: Any) -> AsyncIterator[str]:
            raise RuntimeError(message)
            yield ""  # pragma: no cover - 让它是个异步生成器
        return FunctionModel(stream_function=stream)
    return model


def _first_request_row(package: Path) -> tuple[int, int, int, int | None, int | None]:
    with closing(sqlite3.connect(package / "collab.sqlite3")) as conn:
        row = conn.execute("SELECT estimated_tokens, history_tokens, fixed_tokens, input_tokens, output_tokens FROM round_first_request "
                           "ORDER BY rowid DESC LIMIT 1").fetchone()
    return row


def _usages(package: Path) -> list[tuple[int, int]]:
    """最近那一轮每一条模型回复自带的用量（输入，输出），按先后。"""
    with closing(sqlite3.connect(package / "collab.sqlite3")) as conn:
        [messages_json] = conn.execute("SELECT messages_json FROM round ORDER BY created_at DESC, rowid DESC LIMIT 1").fetchone()
    return [(one.usage.input_tokens, one.usage.output_tokens) for one in ModelMessagesTypeAdapter.validate_json(messages_json)
            if isinstance(one, ModelResponse)]


def _plain_round(package: Path, round_id: str, said: str, answer: str, first_request: dict[str, Any] | None) -> None:
    save_round(package, thread_id=T, round_id=round_id, focus={}, user_message=said, context_text="",
               messages=[ModelResponse(parts=[TextPart(answer)])], tool_calls=[], first_request=first_request)


def _reading(*_args: Any) -> FunctionModel:
    """先读一章、再说一句：一轮两次请求，第二次比第一次多了读回来的那一章。"""
    turn = 0

    async def stream(_messages: Any, _info: Any) -> AsyncIterator[Any]:
        nonlocal turn
        turn += 1
        if turn == 1:
            yield {0: DeltaToolCall(name="read_chapter", json_args=json.dumps({"chapter_id": "c1"}), tool_call_id="read-1")}
            return
        yield "读完了。"
    return FunctionModel(stream_function=stream)


def test_the_request_size_is_the_next_first_request_and_the_length_is_only_the_history(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """判据（CONTROL 11-11 定的认法）：`requestTokens` 估的是下一轮第一次请求——最近那一轮第一次请求里不是历史的那一截（系统提示、工具说明、
    instructions、作者那一句）+ 现在重发的历史；校准 = 同一次请求（那一轮第一次）的真数 ÷ 按同样口径估的那一次整份。最后一次请求（带着这一轮
    自己读回来的那一章）的真数不当长度。变异点：真数被丢掉；拿最后一次请求的真数当长度（不扣那一轮的历史那一截）。
    「对话多长」（`tokens`）只是能压的那几轮（作者 11-14，单子 order-compaction-fix）：~~`tokens` 就是下一轮第一次请求~~，那一份挪到 `requestTokens`；
    不是历史的那一截乘校准是 `fixedTokens`。"""
    monkeypatch.setattr(agent_module, "configured_model", _reading)
    assert run_agui_dispatch(seeded, T, "run-1", "第一句")[0] == 200
    assert _first_request_row(seeded)[1] == 0  # 第一轮没有历史
    assert run_agui_dispatch(seeded, T, "run-2", "第二句")[0] == 200
    estimated, history, fixed, reported_in, reported_out = _first_request_row(seeded)
    assert estimated > history > 0 and fixed > 0  # 第二轮第一次请求：重发的历史（第一轮）那一截在，工具说明、instructions 那一截在
    (first_in, first_out), _last = _usages(seeded)
    # 记下的是这一轮第一次回复的用量（脚本模型自己估的用量两次一样大，比不出谁大，只比是哪一次的）。
    assert (reported_in, reported_out) == (first_in, first_out) and first_in > 0
    length = TestClient(create_app(seeded)).get(LENGTH).json()
    from backend.collab import load_history, load_history_rounds
    from backend.context_length import estimate_messages
    factor = first_in / estimated
    sent = estimate_messages(load_history(seeded, T))
    now = estimated - history + sent
    assert (length["source"], length["calibration"]) == ("reported", round(factor, 4))
    assert length["requestTokens"] == math.ceil(factor * now)
    sizes = [estimate_messages(one) for one in load_history_rounds(seeded, T)]
    assert sum(sizes) == sent and length["estimatedTokens"] == sent
    assert length["tokens"] == sum(math.ceil(factor * size) for size in sizes) == sum(length["roundTokens"])
    assert length["fixedTokens"] == math.ceil(factor * (estimated - history))
    assert (length["limit"], length["limitSource"]) == (DEFAULT_CONTEXT_WINDOW, "default")
    assert length["historySpace"] == DEFAULT_CONTEXT_WINDOW - length["fixedTokens"]
    assert set(length["lines"]) == {"prompt", "auto", "control"} and length["compaction"]["active"] is None


def test_without_a_reported_number_chinese_counts_at_least_one_token_a_character(seeded: Path) -> None:
    """判据：服务商没报用量（`input_tokens` 是 NULL）→ 按字估，中文一字至少 1 token、宁多勿少；没有真数就不校准（1）。"""
    said, answer = "沈砚入司那一夜" * 40, "青绫纸上记着名册" * 30
    _plain_round(seeded, "r1", said, answer, {"estimatedTokens": 900, "historyTokens": 0, "fixedTokens": 500, "inputTokens": None,
                                              "outputTokens": None})
    length = TestClient(create_app(seeded)).get(LENGTH).json()
    assert length["source"] == "estimated" and length["calibration"] == 1
    assert length["tokens"] == length["estimatedTokens"] == estimate_tokens(said) + estimate_tokens(answer) >= len(said) + len(answer)
    assert length["requestTokens"] == 900 + length["tokens"] and length["fixedTokens"] == 900
    assert length["roundTokens"] == [estimate_tokens(said) + estimate_tokens(answer)]
    assert estimate_tokens("中" * 300) == 300 and estimate_tokens("abcdef") == 2 and estimate_tokens("，。「」") == 4


def test_a_reported_number_calibrates_the_character_estimate(seeded: Path) -> None:
    """有真数时，估数乘「真数 ÷ 那一次按字估的」：真数是估数的两倍，现在多长、每一轮也按两倍算。最近那一轮没记的话不拿更早那一轮的。"""
    _plain_round(seeded, "r1", "第一句", "回答一", {"estimatedTokens": 1000, "historyTokens": 0, "fixedTokens": 400, "inputTokens": 2000,
                                              "outputTokens": 30})
    client = TestClient(create_app(seeded))
    length = client.get(LENGTH).json()
    one = estimate_tokens("第一句") + estimate_tokens("回答一")
    assert (length["source"], length["calibration"], length["estimatedTokens"]) == ("reported", 2.0, one)
    assert length["tokens"] == 2 * one and length["roundTokens"] == [2 * one]
    assert length["requestTokens"] == 2 * (1000 + one) and length["fixedTokens"] == 2000
    _plain_round(seeded, "r2", "第二句", "回答二", None)
    later = client.get(LENGTH).json()
    assert later["source"] == "estimated" and later["calibration"] == 1


def _profile(tmp_config: Path, models: list[str], **extra: Any) -> None:
    tmp_config.mkdir(parents=True, exist_ok=True)
    (tmp_config / "settings.json").write_text(json.dumps({"version": 3, "profiles": [{
        "id": PROFILE, "name": "长", "baseUrl": "http://relay.invalid", "apiKey": "k", "enabled": True,
        "enabledModels": models, "availableModels": models, **extra}]}, ensure_ascii=False), encoding="utf-8")


def _option(client: TestClient, model: str) -> dict[str, Any]:
    return next(one for one in client.get("/settings/model").json()["models"] if one["model"] == model)


def test_too_long_lowers_the_window_and_the_author_setting_replaces_it(seeded: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """判据：撞过一次「太长」→ 记下撞的那一次有多大，这个模型「能接多长」往下调（learned，比 128k 小）；再撞一次更大的不往上调。作者在设置里
    填一次 → 用作者的（setting），撞过的那一下作废；清掉 → 回到 128k（不认得的模型）。内置的表认得的按表。变异点：撞过太长不往下调。"""
    import os
    _profile(Path(os.environ["NAVELSTAR_CONFIG_HOME"]), ["relay-model", "claude-sonnet-x"])
    client = TestClient(create_app(seeded))
    assert client.put("/settings/agent", json={"profileId": PROFILE, "model": "relay-model", "reasoningEffort": None}).status_code == 200
    assert (_option(client, "relay-model")["contextWindow"], _option(client, "relay-model")["contextWindowSource"]) == (DEFAULT_CONTEXT_WINDOW, "default")
    assert (_option(client, "claude-sonnet-x")["contextWindow"], _option(client, "claude-sonnet-x")["contextWindowSource"]) == (200_000, "table")

    monkeypatch.setattr(agent_module, "configured_model", _failing("This model's maximum context length is 8192 tokens."))
    run_agui_dispatch(seeded, T, "run-1", "第一句")
    learned = _option(client, "relay-model")
    assert learned["contextWindowSource"] == "learned" and 0 < learned["contextWindow"] < DEFAULT_CONTEXT_WINDOW
    run_agui_dispatch(seeded, T, "run-2", "第二句" + "长" * 5000)
    assert _option(client, "relay-model")["contextWindow"] == learned["contextWindow"]  # 只往下调

    assert client.put(f"/settings/provider/profiles/{PROFILE}/context-window", json={"model": "relay-model", "tokens": 64_000}).json() == {"saved": True}
    assert (_option(client, "relay-model")["contextWindow"], _option(client, "relay-model")["contextWindowSource"]) == (64_000, "setting")
    profile = next(one for one in client.get("/settings/model").json()["profiles"] if one["id"] == PROFILE)
    assert profile["contextWindows"] == {"relay-model": 64_000}
    assert client.put(f"/settings/provider/profiles/{PROFILE}/context-window", json={"model": "relay-model", "tokens": None}).status_code == 200
    assert (_option(client, "relay-model")["contextWindow"], _option(client, "relay-model")["contextWindowSource"]) == (DEFAULT_CONTEXT_WINDOW, "default")


def test_a_failure_that_is_not_too_long_learns_nothing(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import os
    _profile(Path(os.environ["NAVELSTAR_CONFIG_HOME"]), ["relay-model"])
    client = TestClient(create_app(seeded))
    assert client.put("/settings/agent", json={"profileId": PROFILE, "model": "relay-model", "reasoningEffort": None}).status_code == 200
    monkeypatch.setattr(agent_module, "configured_model", _failing("connection reset by peer"))
    run_agui_dispatch(seeded, T, "run-1", "第一句")
    assert _option(client, "relay-model")["contextWindowSource"] == "default"


def test_the_setting_route_refuses_what_it_cannot_store(seeded: Path) -> None:
    import os
    _profile(Path(os.environ["NAVELSTAR_CONFIG_HOME"]), ["relay-model"])
    client = TestClient(create_app(seeded))
    route = f"/settings/provider/profiles/{PROFILE}/context-window"
    assert client.put(route, json={"model": "not-here", "tokens": 50_000}).status_code == 400
    assert client.put("/settings/provider/profiles/nope/context-window", json={"model": "relay-model", "tokens": 50_000}).status_code == 404
    assert client.put(route, json={"model": "relay-model", "tokens": 10}).status_code == 422
    assert client.get("/agent/threads/nope/length").status_code == 404


def test_a_deleted_thread_has_no_length(seeded: Path) -> None:
    _plain_round(seeded, "r1", "第一句", "回答", None)
    client = TestClient(create_app(seeded))
    assert client.get(LENGTH).status_code == 200
    assert client.delete(f"/agent/threads/{T}").status_code == 200
    assert client.get(LENGTH).status_code == 404


def test_the_routes_match_the_contract(seeded: Path) -> None:
    spec = TestClient(create_app(seeded)).get("/openapi.json").json()
    schemas = spec["components"]["schemas"]

    def fields(method: str, path: str) -> set[str]:
        schema = spec["paths"][path][method]["responses"]["200"]["content"]["application/json"]["schema"]
        return set(schemas[schema["$ref"].rsplit("/", 1)[-1]]["properties"])

    length = CONTRACT["threadLength"]
    assert fields(length["method"], length["path"]) == set(length["response"])
    window = CONTRACT["contextWindow"]
    assert fields(window["set"]["method"], window["set"]["path"]) == set(window["set"]["response"])
    body = spec["paths"][window["set"]["path"]]["put"]["requestBody"]["content"]["application/json"]["schema"]["$ref"].rsplit("/", 1)[-1]
    assert set(schemas[body]["properties"]) == set(window["set"]["body"])
    assert set(window["read"]["modelOption"]) <= set(schemas["ModelOption"]["properties"])
    assert set(window["read"]["profileView"]) <= set(schemas["ProviderProfileView"]["properties"])
    assert set(window["read"]["sources"]) == set(schemas["ModelOption"]["properties"]["contextWindowSource"]["anyOf"][0]["enum"])


# —— 内置的表对官方数（单 33 第一步返修 a，EXP-BATCH20；每一行的出处在 `context_length.KNOWN_CONTEXT_WINDOWS` 行尾） ——

@pytest.mark.parametrize("model", ["deepseek-v4-flash", "deepseek-v4-pro"])
def test_deepseek_v4_is_one_million_from_the_table(seeded: Path, model: str) -> None:
    """判据：deepseek-v4-flash、deepseek-v4-pro → 1M、来源 table（前端显示「默认值」）。变异点：去掉 v4 那一行（落到 deepseek- 的 128k）。"""
    import os
    _profile(Path(os.environ["NAVELSTAR_CONFIG_HOME"]), [model])
    option = _option(TestClient(create_app(seeded)), model)
    assert (option["contextWindow"], option["contextWindowSource"]) == (1_000_000, "table")


def test_the_other_deepseek_models_stay_at_128k(seeded: Path) -> None:
    """判据：deepseek-chat 仍 128k（来源 table）；官方现在的名字 deepseek-flash 是 1M。"""
    import os
    _profile(Path(os.environ["NAVELSTAR_CONFIG_HOME"]), ["deepseek-chat", "deepseek-flash"])
    client = TestClient(create_app(seeded))
    assert (_option(client, "deepseek-chat")["contextWindow"], _option(client, "deepseek-chat")["contextWindowSource"]) == (128_000, "table")
    assert (_option(client, "deepseek-flash")["contextWindow"], _option(client, "deepseek-flash")["contextWindowSource"]) == (1_000_000, "table")


@pytest.mark.parametrize(("model", "tokens"), [
    ("claude-opus-5-5", 1_000_000), ("claude-sonnet-5", 1_000_000), ("claude-haiku-5-5", 1_000_000), ("claude-fable-5-2", 1_000_000),
    ("claude-opus-4-6", 1_000_000), ("claude-sonnet-4-6", 1_000_000), ("anthropic/claude-opus-4-8", 1_000_000),
    ("claude-sonnet-4-5", 200_000), ("claude-opus-4-5-20251101", 200_000), ("claude-haiku-4-5", 200_000), ("claude-opus-4.6", 200_000),
    ("gpt-4.1-mini", 1_047_576), ("gpt-4o", 128_000), ("gpt-5", 272_000), ("gpt-5-mini", 272_000), ("o3", 200_000), ("o4-mini", 200_000),
    ("gemini-2.5-pro", 1_048_576), ("GEMINI-2.5-FLASH", 1_048_576),
])
def test_each_row_is_the_official_number(model: str, tokens: int) -> None:
    """其余几行逐行对官方文档（出处在表里每一行后面）：Claude 这几代 1M、别的 200k；gpt-5 按官方另写的输入上限 272k（不是 400k 的上下文窗口）。
    变异点：Claude 那几行去掉；gpt-5 回到 400k。"""
    from backend.context_length import effective_context_window
    assert effective_context_window(None, model) == {"tokens": tokens, "source": "table"}
