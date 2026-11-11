"""长对话第一步 ② 量长度（order-be-long-chat 第一步，EXP-BATCH13 单 33；`context_length.py`，合同 `contracts/long-chat-1.json`）：
真数优先（最近那一轮最后一次请求服务商报的输入 + 输出，不是一轮加总）；没报时按字估、中文一字 ≥ 1 token；有真数就校准；模型能接多长——
设置里作者填的 > 内置的表 > 128k，撞过一次「太长」往下调，作者再填一次作废。
"""
from __future__ import annotations

import json
import sqlite3
from collections.abc import AsyncIterator
from contextlib import closing
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic_ai.messages import ModelMessagesTypeAdapter, ModelResponse, TextPart
from pydantic_ai.models.function import FunctionModel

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


def _request_size_row(package: Path) -> tuple[int, int, int | None, int | None]:
    with closing(sqlite3.connect(package / "collab.sqlite3")) as conn:
        row = conn.execute("SELECT estimated_tokens, fixed_tokens, input_tokens, output_tokens FROM round_request_size").fetchone()
    return row


def _last_usage(package: Path) -> tuple[int, int]:
    with closing(sqlite3.connect(package / "collab.sqlite3")) as conn:
        [messages_json] = conn.execute("SELECT messages_json FROM round ORDER BY created_at DESC, rowid DESC LIMIT 1").fetchone()
    last = [one for one in ModelMessagesTypeAdapter.validate_json(messages_json) if isinstance(one, ModelResponse)][-1]
    return last.usage.input_tokens, last.usage.output_tokens


def _plain_round(package: Path, round_id: str, said: str, answer: str, request_size: dict[str, Any] | None) -> None:
    save_round(package, thread_id=T, round_id=round_id, focus={}, user_message=said, context_text="",
               messages=[ModelResponse(parts=[TextPart(answer)])], tool_calls=[], request_size=request_size)


def test_the_length_is_what_the_provider_reported_for_the_last_request(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """判据：真数优先——这一轮最后一次请求发出去之前按字估了一遍（消息 + instructions + 工具说明，`round_request_size`），服务商报了用量，
    「现在多长」就是那一次的输入 + 输出。变异点：真数被丢掉、照旧按字估。"""
    monkeypatch.setattr(agent_module, "configured_model", _replying("这一句回答。"))
    assert run_agui_dispatch(seeded, T, "run-1", "第一句")[0] == 200
    estimated, fixed, reported_in, reported_out = _request_size_row(seeded)
    assert estimated > fixed > 0  # 工具说明、instructions 那一截在，消息也在
    assert reported_in is not None and reported_out is not None
    assert (reported_in, reported_out) == _last_usage(seeded) and reported_in > 0
    length = TestClient(create_app(seeded)).get(LENGTH).json()
    assert (length["tokens"], length["source"]) == (reported_in + reported_out, "reported")
    assert length["calibration"] == round(reported_in / estimated, 4)
    assert (length["limit"], length["limitSource"]) == (DEFAULT_CONTEXT_WINDOW, "default")


def test_without_a_reported_number_chinese_counts_at_least_one_token_a_character(seeded: Path) -> None:
    """判据：服务商没报用量（`input_tokens` 是 NULL）→ 按字估，中文一字至少 1 token、宁多勿少；没有真数就不校准（1）。"""
    said, answer = "沈砚入司那一夜" * 40, "青绫纸上记着名册" * 30
    _plain_round(seeded, "r1", said, answer, {"estimatedTokens": 900, "fixedTokens": 500, "inputTokens": None, "outputTokens": None})
    length = TestClient(create_app(seeded)).get(LENGTH).json()
    assert length["source"] == "estimated" and length["calibration"] == 1
    assert length["tokens"] == length["estimatedTokens"] >= 500 + len(said) + len(answer)
    assert length["roundTokens"] == [estimate_tokens(said) + estimate_tokens(answer)]
    assert estimate_tokens("中" * 300) == 300 and estimate_tokens("abcdef") == 2 and estimate_tokens("，。「」") == 4


def test_a_reported_number_calibrates_the_character_estimate(seeded: Path) -> None:
    """有真数时，每一轮的估数乘「真数 ÷ 那一次按字估的」：真数是估数的两倍，每一轮也按两倍算。最近那一轮没记的话不拿更早那一轮的真数（会少算）。"""
    _plain_round(seeded, "r1", "第一句", "回答一", {"estimatedTokens": 1000, "fixedTokens": 400, "inputTokens": 2000, "outputTokens": 30})
    client = TestClient(create_app(seeded))
    length = client.get(LENGTH).json()
    one = estimate_tokens("第一句") + estimate_tokens("回答一")
    assert (length["tokens"], length["source"], length["calibration"]) == (2030, "reported", 2.0)
    assert length["roundTokens"] == [2 * one] and length["estimatedTokens"] == 2 * (400 + one)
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
