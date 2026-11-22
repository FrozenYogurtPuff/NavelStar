"""发给 Gemini 的那一路，工具参数换成 Gemini 函数声明认的写法；别家一个字不变（单子 order-gemini-transform，作者 11-21 又撞上）。

作者那一轮：「`search_manuscript` functionDeclaration `parameters.chapter_ids` schema didn't specify the schema type field」。可空参数
（`list[str] | None`）生成的是 `anyOf: [{type: array…}, {type: null}]`、最外层没有 `type`——标准 JSON Schema，OpenAI / Anthropic 收；这条 Gemini
线路走 OpenAPI 3.0 子集那一版函数声明，每一层要 `type`、可空写成 `nullable: true`、不收 `$ref`。

- 模型名认得是 Gemini（`settings.is_gemini_model`）：OpenAI 兼容那一路的 profile 换成 pydantic-ai 自带的 `GoogleOpenAPISchemaTransformer`。截
  `/agent/chat` 真发给服务商的请求体（同 `test_request_shape.py` 的 I5）：每一个工具的每一层都有 `type`，没有 `anyOf` / `oneOf` / `allOf` / `$ref` /
  `$defs` / `additionalProperties`；可空的写成 `nullable: true`。只有一处例外（`UNION_KEPT`）：`propose_story_line.template` 是真联合（一段字或一串
  字段表，再加可空），transformer 照它的写法留 `anyOf`，每一支都有 `type`。
- 别家：照 `OpenAIProvider` 给这个名字的缺省 profile，同改之前一个字不变——可空参数照旧是标准的 `anyOf`。改之前、改之后发出去的 tools 逐字节比过一回
  （探针，不进仓库），结果在 worker-out/gemini-transform/report.md。
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import httpx2
import pytest
from fastapi.testclient import TestClient
from pydantic_ai.profiles.google import GoogleOpenAPISchemaTransformer
from pydantic_ai.providers.openai import OpenAIProvider

import backend.agent as agent_module
import backend.settings as settings_module
from backend.app import create_app

from .test_writer_handoff import fresh_provider_memory


@pytest.fixture(autouse=True)
def _fresh_provider_memory(monkeypatch: pytest.MonkeyPatch) -> None:
    fresh_provider_memory(monkeypatch)


GEMINI = ["gemini-2.5-flash", "Gemini-3.8-Flash-N", "google/gemini-2.5-pro", "models/gemini-1.5-pro", "gemma-3-27b-it", "GEMINI_2_0", "gemini"]
NOT_GEMINI = ["gpt-5.5", "claude-opus-4-6", "deepseek-chat", "qwen3-max", "my-gemini-relay", "geminix-1", "o3-mini", "openai/gpt-4o"]


@pytest.mark.parametrize("name", GEMINI)
def test_gemini_names_are_recognised(name: str) -> None:
    assert settings_module.is_gemini_model(name)


@pytest.mark.parametrize("name", NOT_GEMINI)
def test_other_names_are_not(name: str) -> None:
    assert not settings_module.is_gemini_model(name)


def _built(name: str) -> Any:
    model = settings_module.build_model({"baseUrl": "http://fake/v1", "apiKey": "sk-test-000000"}, name)
    assert isinstance(model, settings_module.EffortRetryModel)
    return model


def test_build_model_gives_gemini_names_the_google_transformer_and_keeps_the_rest_of_the_default_profile() -> None:
    model = _built("gemini-2.5-flash")
    # 比照的是「同一个名字、不传 profile」时模型自己算出来的那一份（模型类还会按 Chat Completions 收窄几格，如 `supported_native_tools`，不归这一处管）。
    plain = settings_module.EffortRetryModel("gemini-2.5-flash", provider=OpenAIProvider(api_key="sk-test-000000", base_url="http://fake/v1"))
    default = dict(plain.profile)
    profile = dict(model.profile)
    assert profile["json_schema_transformer"] is GoogleOpenAPISchemaTransformer
    assert default.get("json_schema_transformer") is not GoogleOpenAPISchemaTransformer
    # 别的设定照缺省那一份，一样不丢、一样不多。
    assert {key: value for key, value in profile.items() if key != "json_schema_transformer"} == {
        key: value for key, value in default.items() if key != "json_schema_transformer"
    }
    assert len(default) > 1, "缺省 profile 一格都没有，比了个空"


@pytest.mark.parametrize("name", ["gpt-5.5", "claude-opus-4-6", "deepseek-chat"])
def test_build_model_leaves_other_names_on_the_provider_default(name: str) -> None:
    model = _built(name)
    default = OpenAIProvider(api_key="sk-test-000000", base_url="http://fake/v1").model_profile(name) or {}
    assert model.profile.get("json_schema_transformer") is not GoogleOpenAPISchemaTransformer
    assert model.profile.get("json_schema_transformer") is dict(default).get("json_schema_transformer")


def _sent_tools(seeded: Path, monkeypatch: pytest.MonkeyPatch, model_name: str) -> list[dict[str, Any]]:
    """截一次 `/agent/chat` 发给服务商的请求体，交回 `tools`。模型对象照 `build_model` 的 OpenAI 那一支做（同一个 `profile_for`），只是客户端换成截包的。"""
    sent: list[dict[str, Any]] = []

    def chunk(delta: dict[str, Any] | None, finish: str | None = None) -> str:
        payload = {"id": "c", "object": "chat.completion.chunk", "created": 0, "model": model_name,
                   "choices": [] if delta is None else [{"index": 0, "delta": delta, "finish_reason": finish}]}
        return "data: " + json.dumps(payload, ensure_ascii=False) + "\n\n"

    def handler(request: httpx2.Request) -> httpx2.Response:
        sent.append(json.loads(request.content))
        text = chunk({"role": "assistant", "content": "好的。"}) + chunk({}, "stop")
        return httpx2.Response(200, headers={"content-type": "text/event-stream"}, content=(text + "data: [DONE]\n\n").encode())

    def model(*_: Any) -> Any:
        from openai import AsyncOpenAI

        client = AsyncOpenAI(base_url="http://fake/v1", api_key="sk-test", http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)))
        provider = OpenAIProvider(openai_client=client)
        return settings_module.EffortRetryModel(model_name, provider=provider, profile=settings_module.profile_for(model_name, provider))

    monkeypatch.setattr(agent_module, "configured_model", model)
    client = TestClient(create_app(seeded))
    thread = "chapter:c3~GEMINITRANSFORM"
    response = client.post("/agent/chat", headers={"x-agent-thread-id": thread, "x-agent-focus": '{"id":"c3","kind":"chapter"}',
                                                   "x-agent-now-time-id": "t3", "content-type": "application/json"},
                           content=json.dumps({"threadId": thread, "runId": "run-1", "messages": [{"id": "m-1", "role": "user", "content": "看看这一章"}],
                                               "tools": [], "context": [], "forwardedProps": {"contextText": "【正在写的位置】\n章 c3", "canDecide": True}},
                                              ensure_ascii=False).encode())
    assert response.status_code == 200 and "RUN_ERROR" not in response.text, response.text[-800:]
    assert len(sent) == 1
    return list(sent[0]["tools"])


# Gemini 函数声明（OpenAPI 子集）不收、transformer 实际也都去掉了的那几样（照它的输出定的，见报告）。
REFUSED_KEYS = ("anyOf", "oneOf", "allOf", "$ref", "$defs", "definitions", "additionalProperties", "$schema", "const")
# transformer 照它的写法留下 `anyOf` 的那一处：真正的联合（「一段字或一串字段表」再加可空，`str | list[TemplateFieldArg] | None`）——它只把「X 加 null」
# 两支合成 `nullable`，三支的原样留 `anyOf`、最外层没有 `type`（pydantic-ai「a union is anyOf」）。Gemini 收不收这一格没法在这里证（不读真钥匙），
# 报告里单列；这里钉住「就这一处、每一支都有 type」，多出第二处就红。
UNION_KEPT = {"propose_story_line.properties.template"}


def _layers(node: Any, path: str) -> list[tuple[str, dict[str, Any]]]:
    """每一层参数格式（对象的每个属性、数组的 items、组合里的每一支），连同它的路径。"""
    if not isinstance(node, dict):
        return []
    out = [(path, node)]
    for name, child in (node.get("properties") or {}).items():
        out += _layers(child, f"{path}.properties.{name}")
    if isinstance(node.get("items"), dict):
        out += _layers(node["items"], f"{path}.items")
    for key in ("anyOf", "oneOf", "allOf"):
        for at, child in enumerate(node.get(key) or []):
            out += _layers(child, f"{path}.{key}[{at}]")
    for name, child in (node.get("$defs") or {}).items():
        out += _layers(child, f"{path}.$defs.{name}")
    return out


def test_gemini_tools_have_a_type_at_every_layer_and_none_of_the_refused_keys(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    tools = _sent_tools(seeded, monkeypatch, "gemini-2.5-flash")
    assert len(tools) >= 42
    untyped: list[str] = []
    refused: list[str] = []
    for tool in tools:
        name = tool["function"]["name"]
        for path, layer in _layers(tool["function"]["parameters"], name):
            if "type" not in layer:
                untyped.append(path)
            refused += [f"{path}.{key}" for key in REFUSED_KEYS if key in layer and not (key == "anyOf" and path in UNION_KEPT)]
    assert set(untyped) == UNION_KEPT
    assert refused == []
    by_path = {path: layer for tool in tools for path, layer in _layers(tool["function"]["parameters"], tool["function"]["name"])}
    for path in UNION_KEPT:
        assert [branch.get("type") for branch in by_path[path]["anyOf"]] == ["string", "array", "null"]
    by_name = {tool["function"]["name"]: tool["function"]["parameters"] for tool in tools}
    # 作者撞上的那一格：可空的一串字，写成 type array + nullable。
    assert by_name["search_manuscript"]["properties"]["chapter_ids"] == {**by_name["search_manuscript"]["properties"]["chapter_ids"], "type": "array", "nullable": True}
    assert by_name["search_manuscript"]["properties"]["chapter_ids"]["items"]["type"] == "string"
    # GEMINISCHEMA 修过的那一格：取值照旧在 items 里。
    scope = by_name["propose_writing_rule"]["properties"]["scope"]
    assert scope["type"] == "array" and scope["nullable"] is True
    assert scope["items"] == {"type": "string", "enum": ["text", "outline", "plan", "setting"]}


@pytest.mark.parametrize("model_name", ["gpt-5.5", "claude-opus-4-6", "deepseek-chat"])
def test_other_models_still_get_standard_json_schema(seeded: Path, monkeypatch: pytest.MonkeyPatch, model_name: str) -> None:
    """别家照旧：可空参数是标准的 `anyOf [X, null]`，没有 Gemini 那一路的 `nullable`。（逐字节同改之前，探针比过，见报告。）"""
    tools = _sent_tools(seeded, monkeypatch, model_name)
    by_name = {tool["function"]["name"]: tool["function"]["parameters"] for tool in tools}
    chapter_ids = by_name["search_manuscript"]["properties"]["chapter_ids"]
    assert [branch.get("type") for branch in chapter_ids["anyOf"]] == ["array", "null"]
    assert "nullable" not in json.dumps(tools)
