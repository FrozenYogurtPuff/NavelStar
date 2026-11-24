"""第三种协议 Gemini（作者 11-24「就是现在有openai的，anthropic的，现在再加一个gemini的」，单 order-gemini-protocol）：档案存取、
Base URL 怎么接、拉模型列表（`GET {根}/v1beta/models`，key 在 `x-goog-api-key`、不在网址里）、密钥错（Gemini 回 400 `API_KEY_INVALID`，
不是 401）说成密钥的问题。对话那一档（`GeminiModel`）另见下面那一节。只用假 key、假服务，不连真服务。"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import httpx2
import pytest
from fastapi.testclient import TestClient

import backend.settings as settings_module
from backend.app import create_app
from backend.run_errors import PROVIDER_AUTH, run_error_code
from backend.settings import (
    MODEL_LIST_KEY_INVALID,
    PROTOCOLS,
    _portable_profile,
    gemini_base_url,
    gemini_endpoint,
    model_list_failure_reason,
    model_view,
    profile_protocol,
)
from backend.storage import seed_package

CONTRACT = json.loads((Path(__file__).parents[2] / "contracts" / "model-settings.json").read_text(encoding="utf-8"))
# 假 key：只用来核「哪儿都没有它」。
SECRET = "AIza-test-secret-must-not-reach-the-log-91c2"
GEMINI = "gemini-2.5-flash"


def _write_settings(config: Path, profiles: list[dict[str, Any]]) -> str:
    config.mkdir(exist_ok=True)
    raw = json.dumps({"version": 3, "profiles": profiles}, ensure_ascii=False)
    (config / "settings.json").write_text(raw, encoding="utf-8")
    return raw


def _profile(**over: Any) -> dict[str, Any]:
    return {"id": "p1", "name": "Gemini", "baseUrl": "https://generativelanguage.googleapis.com", "apiKey": SECRET, "enabled": True,
            "enabledModels": [GEMINI], "availableModels": [], "keyless": False, "protocol": "gemini", **over}


# ---------------------------------------------------------------------------
# 档案：第三种协议存得进、读得回；导出再导入不丢
# ---------------------------------------------------------------------------


def test_the_contract_and_the_backend_list_the_same_three_protocols() -> None:
    assert list(PROTOCOLS) == CONTRACT["protocol"]["values"] == ["openai", "anthropic", "gemini"]


def test_profile_protocol_reads_gemini_and_still_reads_unknown_values_as_openai() -> None:
    assert profile_protocol({"protocol": "gemini"}) == "gemini"
    assert profile_protocol({"protocol": "anthropic"}) == "anthropic"
    assert profile_protocol({}) == "openai"
    assert profile_protocol({"protocol": "vertex"}) == "openai"
    assert profile_protocol({"protocol": ["gemini"]}) == "openai"


def test_put_provider_saves_gemini_and_reads_it_back(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"
    seed_package(package)
    client = TestClient(create_app(package))
    body = {"profileId": "p1", "baseUrl": "https://generativelanguage.googleapis.com", "apiKey": SECRET, "enabledModels": [GEMINI],
            "name": "Gemini", "protocol": "gemini"}
    response = client.put("/settings/provider", json=body)
    assert response.status_code == 200
    assert SECRET not in response.text
    view = client.get("/settings/model")
    assert [profile["protocol"] for profile in view.json()["profiles"]] == ["gemini"]
    assert SECRET not in view.text
    stored = json.loads((tmp_path / "config" / "settings.json").read_text(encoding="utf-8"))["profiles"][0]
    assert stored["protocol"] == "gemini"
    # 不给 protocol 照旧保留原来的。
    client.put("/settings/provider", json={key: value for key, value in body.items() if key not in ("apiKey", "protocol")})
    assert client.get("/settings/model").json()["profiles"][0]["protocol"] == "gemini"


def test_an_exported_gemini_profile_keeps_its_protocol_when_imported() -> None:
    """导入那一层只留认得的几格（`_portable_profile`）：~~只认 openai / anthropic~~，Gemini 档导出再导入会变回 OpenAI 兼容。"""
    item = _portable_profile(_profile())
    assert item is not None and item["protocol"] == "gemini"


def test_model_view_lists_a_saved_gemini_profile(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    raw = _write_settings(tmp_path / "config", [_profile()])
    assert [profile["protocol"] for profile in model_view()["profiles"]] == ["gemini"]
    assert (tmp_path / "config" / "settings.json").read_text(encoding="utf-8") == raw


# ---------------------------------------------------------------------------
# Base URL：几种写法落到同一个根（SDK 自己接 /v1beta/…）
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("written", [
    "https://generativelanguage.googleapis.com",
    "https://generativelanguage.googleapis.com/",
    "https://generativelanguage.googleapis.com/v1beta",
    "https://generativelanguage.googleapis.com/v1beta/",
    "https://generativelanguage.googleapis.com/v1beta/models",
    "https://generativelanguage.googleapis.com/v1",
    "  https://generativelanguage.googleapis.com/v1beta  ",
])
def test_gemini_base_url_drops_the_version_tail(written: str) -> None:
    assert gemini_base_url(written) == "https://generativelanguage.googleapis.com"


def test_gemini_base_url_keeps_a_relay_path_before_the_version() -> None:
    assert gemini_base_url("https://relay.example.com/gemini/v1beta") == "https://relay.example.com/gemini"


@pytest.mark.parametrize(("written", "expected"), [
    ("https://generativelanguage.googleapis.com", ("https://generativelanguage.googleapis.com", "v1beta")),
    ("https://generativelanguage.googleapis.com/", ("https://generativelanguage.googleapis.com", "v1beta")),
    ("https://generativelanguage.googleapis.com/models", ("https://generativelanguage.googleapis.com", "v1beta")),
    ("https://generativelanguage.googleapis.com/v1beta", ("https://generativelanguage.googleapis.com", "v1beta")),
    ("https://generativelanguage.googleapis.com/v1beta/models", ("https://generativelanguage.googleapis.com", "v1beta")),
    ("https://generativelanguage.googleapis.com/v1", ("https://generativelanguage.googleapis.com", "v1")),
    ("https://generativelanguage.googleapis.com/v1/models", ("https://generativelanguage.googleapis.com", "v1")),
    ("https://relay.example.com/gemini/v1", ("https://relay.example.com/gemini", "v1")),
    ("https://relay.example.com/gemini/v1beta", ("https://relay.example.com/gemini", "v1beta")),
])
def test_gemini_endpoint_routes_root_to_v1beta_explicit_v1_to_v1_and_explicit_v1beta_to_v1beta(
    written: str, expected: tuple[str, str],
) -> None:
    assert gemini_endpoint(written) == expected


@pytest.mark.parametrize(("written", "expected_version"), [
    ("https://generativelanguage.googleapis.com", "v1beta"),
    ("https://generativelanguage.googleapis.com/v1", "v1"),
    ("https://generativelanguage.googleapis.com/v1beta", "v1beta"),
])
def test_model_list_and_chat_client_share_the_same_api_version_and_ignore_env_override(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, written: str, expected_version: str,
) -> None:
    """拉模型列表和发对话共用 `(root, api_version)`：填根走 `v1beta`、显式 `/v1` 走 `v1`、显式 `/v1beta` 走 `v1beta`，
    且不受环境变量 `GOOGLE_GENAI_API_VERSION` 串味。"""
    monkeypatch.setenv("GOOGLE_GENAI_API_VERSION", "v1alpha")
    _write_settings(tmp_path / "config", [_profile(baseUrl=written)])
    seen: list[httpx2.Request] = []
    _serve(monkeypatch, seen, [{"models": _models(GEMINI, methods=["generateContent"])}])
    assert _list(tmp_path, monkeypatch, baseUrl=written).json() == {"models": [GEMINI]}
    assert seen[0].url.path == f"/{expected_version}/models"

    model = settings_module.build_model(_profile(baseUrl=written), GEMINI)
    assert model is not None
    http_opts = model.client._api_client._http_options  # type: ignore[union-attr]
    assert str(http_opts.base_url).rstrip("/") == "https://generativelanguage.googleapis.com"
    assert http_opts.api_version == expected_version

    # 实际发出一次流式请求，核对路径段就是同一个 api_version。
    chat_reqs: list[httpx2.Request] = []
    chat_model = _fake_gemini([], base_url=written, raw_requests=chat_reqs)
    _run_gemini_stream(chat_model, {"openai_reasoning_effort": "medium"})
    assert chat_reqs[0].url.path == f"/{expected_version}/models/{GEMINI}:streamGenerateContent"


# ---------------------------------------------------------------------------
# 拉模型列表
# ---------------------------------------------------------------------------


def _models(*names: str, methods: list[str] | None = None) -> list[dict[str, Any]]:
    return [{"name": f"models/{name}", "displayName": name,
             **({"supportedGenerationMethods": methods} if methods is not None else {})} for name in names]


def _serve(monkeypatch: pytest.MonkeyPatch, seen: list[httpx2.Request], pages: list[dict[str, Any]] | None = None,
           status: int = 200, error: dict[str, Any] | None = None) -> None:
    def handler(request: httpx2.Request) -> httpx2.Response:
        seen.append(request)
        if status != 200:
            return httpx2.Response(status, json=error or {"error": {"code": status, "message": "nope", "status": "UNKNOWN"}})
        assert pages is not None
        page = int(request.url.params.get("pageToken", "0") or 0)
        return httpx2.Response(200, json=pages[page])

    monkeypatch.setattr(settings_module, "_http_client", lambda: httpx2.AsyncClient(transport=httpx2.MockTransport(handler)))


def _list(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, **body: Any) -> Any:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    return TestClient(create_app()).post("/settings/provider/models", json={"profileId": "p1", **body})


@pytest.mark.parametrize("base", ["https://generativelanguage.googleapis.com", "https://generativelanguage.googleapis.com/v1beta"])
def test_listing_models_on_a_gemini_profile_reads_v1beta_models_with_the_key_in_a_header(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, base: str,
) -> None:
    _write_settings(tmp_path / "config", [_profile(baseUrl=base)])
    seen: list[httpx2.Request] = []
    generate = ["generateContent", "countTokens"]
    _serve(monkeypatch, seen, [{"models": [*_models("gemini-2.5-pro", "gemini-2.5-flash", methods=generate),
                                           *_models("text-embedding-004", methods=["embedContent"]),
                                           *_models("imagen-4.0-generate-001", methods=["predict"])]}])
    response = _list(tmp_path, monkeypatch, baseUrl=base)
    # 只列能生成内容的；名字去掉 `models/`。
    assert response.json() == {"models": ["gemini-2.5-pro", "gemini-2.5-flash"]}
    [request] = seen
    assert str(request.url).split("?")[0] == "https://generativelanguage.googleapis.com/v1beta/models"
    assert request.headers["x-goog-api-key"] == SECRET
    # key 不在网址里（网址会进日志），也不走别家的头。
    assert SECRET not in str(request.url) and "key" not in request.url.params
    assert "authorization" not in request.headers and "x-api-key" not in request.headers
    assert request.url.params["pageSize"] == "1000"


def test_a_model_without_supported_methods_is_listed(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """中转常把 `supportedGenerationMethods` 删掉：没有这一格的照列，不替作者挑。"""
    _write_settings(tmp_path / "config", [_profile()])
    _serve(monkeypatch, [], [{"models": _models("gemini-relay-alias")}])
    assert _list(tmp_path, monkeypatch, baseUrl=_profile()["baseUrl"]).json() == {"models": ["gemini-relay-alias"]}


def test_a_gemini_model_list_with_more_than_one_page_is_read_to_the_end(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _write_settings(tmp_path / "config", [_profile()])
    seen: list[httpx2.Request] = []
    generate = ["generateContent"]
    _serve(monkeypatch, seen, [{"models": _models("gemini-2.5-pro", methods=generate), "nextPageToken": "1"},
                               {"models": _models("gemini-2.5-flash", methods=generate)}])
    assert _list(tmp_path, monkeypatch, baseUrl=_profile()["baseUrl"]).json() == {"models": ["gemini-2.5-pro", "gemini-2.5-flash"]}
    assert len(seen) == 2 and "pageToken" not in seen[0].url.params and seen[1].url.params["pageToken"] == "1"


def test_a_draft_gemini_protocol_in_the_request_wins_over_the_saved_one(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """编辑里刚改成 Gemini、还没存：按草稿拉。"""
    _write_settings(tmp_path / "config", [_profile(protocol="openai")])
    seen: list[httpx2.Request] = []
    _serve(monkeypatch, seen, [{"models": _models(GEMINI, methods=["generateContent"])}])
    response = _list(tmp_path, monkeypatch, baseUrl=_profile()["baseUrl"], protocol="gemini")
    assert response.json() == {"models": [GEMINI]}
    assert seen[0].url.path == "/v1beta/models"


def test_a_keyless_gemini_profile_lists_models_without_a_key(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _write_settings(tmp_path / "config", [_profile(baseUrl="http://127.0.0.1:8317", apiKey="", keyless=True)])
    seen: list[httpx2.Request] = []
    _serve(monkeypatch, seen, [{"models": _models(GEMINI, methods=["generateContent"])}])
    assert _list(tmp_path, monkeypatch, baseUrl="http://127.0.0.1:8317").json() == {"models": [GEMINI]}
    assert "x-goog-api-key" not in seen[0].headers


def test_a_wrong_gemini_key_says_the_key_is_invalid_not_add_models_by_hand(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """Gemini 密钥错回 400 `API_KEY_INVALID`（不是 401）：~~「服务商不接受获取模型列表的请求（400），可以手动添加模型名」~~，作者会去手动加模型、
    不会去查密钥。回包内容、key 都不往回带。"""
    _write_settings(tmp_path / "config", [_profile()])
    error = {"error": {"code": 400, "message": "API key not valid. Please pass a valid API key.", "status": "INVALID_ARGUMENT",
                       "details": [{"@type": "type.googleapis.com/google.rpc.ErrorInfo", "reason": "API_KEY_INVALID"}]}}
    _serve(monkeypatch, [], status=400, error=error)
    response = _list(tmp_path, monkeypatch, baseUrl=_profile()["baseUrl"])
    assert response.json() == {"models": [], "error": "model_list_failed", "reason": MODEL_LIST_KEY_INVALID}
    assert SECRET not in response.text and "API key not valid" not in response.text


def test_some_other_400_still_says_the_request_was_not_accepted(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _write_settings(tmp_path / "config", [_profile()])
    _serve(monkeypatch, [], status=400)
    reason = _list(tmp_path, monkeypatch, baseUrl=_profile()["baseUrl"]).json()["reason"]
    assert reason != MODEL_LIST_KEY_INVALID and "（400）" in reason


def test_model_list_failure_reason_only_calls_a_400_a_bad_key_when_it_was_flagged() -> None:
    assert model_list_failure_reason(settings_module.ModelListStatusError(400, key_rejected=True)) == MODEL_LIST_KEY_INVALID
    assert model_list_failure_reason(settings_module.ModelListStatusError(400)) != MODEL_LIST_KEY_INVALID


# ---------------------------------------------------------------------------
# 对话出错翻成人话：Gemini 密钥错的 400 说成密钥的问题
# ---------------------------------------------------------------------------


def test_a_gemini_400_api_key_invalid_reads_as_a_key_problem() -> None:
    from pydantic_ai.exceptions import ModelHTTPError

    body = {"error": {"code": 400, "message": "API key not valid. Please pass a valid API key.", "status": "INVALID_ARGUMENT",
                      "details": [{"reason": "API_KEY_INVALID"}]}}
    assert run_error_code(ModelHTTPError(400, GEMINI, body)) == PROVIDER_AUTH
    # 别的 400 不算（同改之前）。
    assert run_error_code(ModelHTTPError(400, GEMINI, {"error": {"message": "Invalid JSON payload"}})) is None


def test_a_gemini_context_length_400_reads_as_context_too_long() -> None:
    from pydantic_ai.exceptions import ModelHTTPError

    from backend.run_errors import CONTEXT_TOO_LONG

    body = {"error": {"code": 400, "message": "The input token count (2000000) exceeds the maximum number of tokens allowed (1048576)."}}
    assert run_error_code(ModelHTTPError(400, GEMINI, body)) == CONTEXT_TOO_LONG


# ---------------------------------------------------------------------------
# GeminiModel：建模型、思考深度、退档记上限、自动重试一次、本轮排法、工具格式、用量、密钥剥离、跨协议重放
# ---------------------------------------------------------------------------


@pytest.fixture(autouse=True)
def _fresh_gemini_provider_memory(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings_module, "_EFFORT_CEILING", {})


def _sse_chunk(parts: list[dict[str, Any]], *, model: str = GEMINI, finish: str | None = "STOP",
               usage: dict[str, Any] | None = None) -> str:
    payload: dict[str, Any] = {
        "candidates": [{"content": {"role": "model", "parts": parts}, **({"finishReason": finish} if finish else {})}],
        "modelVersion": model,
    }
    if usage is not None:
        payload["usageMetadata"] = usage
    return f"data: {json.dumps(payload, ensure_ascii=False)}\n\n"


def _gemini_answer(words: str, *, model: str = GEMINI, thought: str | None = "想一想",
                   usage: dict[str, Any] | None = None) -> str:
    out = _sse_chunk([{"text": thought, "thought": True}], model=model, finish=None) if thought else ""
    return out + _sse_chunk([{"text": words}], model=model, finish="STOP", usage=usage)


def _gemini_tool(name: str, args: dict[str, Any], *, call_id: str = "call-g-1", model: str = GEMINI,
                 usage: dict[str, Any] | None = None) -> str:
    parts: list[dict[str, Any]] = [
        {"text": "先查一下", "thought": True},
        {"functionCall": {"id": call_id, "name": name, "args": args}},
    ]
    return _sse_chunk(parts, model=model, finish="STOP", usage=usage)


def _fake_gemini(
    requests: list[dict[str, Any]],
    model_name: str = GEMINI,
    *,
    api_key: str = SECRET,
    base_url: str = "https://generativelanguage.googleapis.com",
    turns: list[str] | None = None,
    reject: Any = None,
    usage: dict[str, Any] | None = None,
    raw_requests: list[httpx2.Request] | None = None,
) -> Any:
    """一个假的 Gemini Developer API 服务商：记下每一次发出去的请求体与 HTTP 请求，按次序流式 / 非流式回包。"""
    from google.genai import Client
    from google.genai.types import HttpOptions, HttpRetryOptions
    from pydantic_ai.providers.google import GoogleProvider

    from backend.gemini_model import GeminiModel

    def handler(request: httpx2.Request) -> httpx2.Response:
        body = json.loads(request.content)
        # 读章顺手写摘要那一下（不带工具且系统提示点名只总结这一章）：不计入对话请求。
        sys_text = json.dumps(body.get("systemInstruction"), ensure_ascii=False)
        if "只总结这一章" in sys_text and not body.get("tools"):
            summary_payload = {
                "candidates": [{"content": {"role": "model", "parts": [{"text": "摘要"}]}, "finishReason": "STOP"}],
                "modelVersion": model_name,
                "usageMetadata": {"promptTokenCount": 10, "candidatesTokenCount": 2, "totalTokenCount": 12},
            }
            if "streamGenerateContent" in str(request.url):
                return httpx2.Response(200, headers={"content-type": "text/event-stream"},
                                       content=f"data: {json.dumps(summary_payload, ensure_ascii=False)}\n\n".encode())
            return httpx2.Response(200, json=summary_payload)

        requests.append(body)
        if raw_requests is not None:
            raw_requests.append(request)
        refused = reject(body, len(requests)) if reject is not None else None
        if isinstance(refused, tuple):
            status_code, err_body = refused
            return httpx2.Response(status_code, json=err_body)
        if isinstance(refused, str):
            return httpx2.Response(400, json={"error": {"code": 400, "message": refused, "status": "INVALID_ARGUMENT"}})

        if "streamGenerateContent" in str(request.url):
            chunks = turns or [_gemini_answer(f"第 {len(requests)} 次回答", model=model_name, usage=usage)]
            return httpx2.Response(200, headers={"content-type": "text/event-stream"},
                                   content=chunks[min(len(requests), len(chunks)) - 1].encode())
        payload: dict[str, Any] = {
            "candidates": [{"content": {"role": "model", "parts": [{"text": f"第 {len(requests)} 次回答"}]}, "finishReason": "STOP"}],
            "modelVersion": model_name,
        }
        if usage is not None:
            payload["usageMetadata"] = usage
        return httpx2.Response(200, json=payload)

    root, api_version = gemini_endpoint(base_url)
    http_client = httpx2.AsyncClient(transport=httpx2.MockTransport(handler))
    client = Client(
        vertexai=False,
        api_key=api_key,
        http_options=HttpOptions(
            base_url=root,
            api_version=api_version,
            httpx_async_client=http_client,
            retry_options=HttpRetryOptions(attempts=1),
        ),
    )
    provider = GoogleProvider(client=client)
    return GeminiModel(model_name, provider=provider)


def _run_gemini_stream(model: Any, settings: dict[str, Any] | None = None, params: Any = None) -> Any:
    import asyncio

    from pydantic_ai.messages import ModelRequest, UserPromptPart
    from pydantic_ai.models import ModelRequestParameters

    async def run() -> Any:
        async with model.request_stream([ModelRequest([UserPromptPart(content="你好")])], settings,
                                        params or ModelRequestParameters()) as stream:
            async for _ in stream:
                pass
            return stream.get()

    return asyncio.run(run())


def _run_gemini_unary(model: Any, settings: dict[str, Any] | None = None, params: Any = None) -> Any:
    import asyncio

    from pydantic_ai.messages import ModelRequest, UserPromptPart
    from pydantic_ai.models import ModelRequestParameters

    return asyncio.run(model.request([ModelRequest([UserPromptPart(content="你好")])], settings, params or ModelRequestParameters()))


@pytest.mark.parametrize("base", [
    "https://generativelanguage.googleapis.com",
    "https://generativelanguage.googleapis.com/",
    "https://generativelanguage.googleapis.com/v1beta",
    "https://generativelanguage.googleapis.com/v1",
])
def test_a_gemini_profile_builds_gemini_model_with_no_sdk_retries_and_300s_timeout(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, base: str,
) -> None:
    from backend.gemini_model import GeminiModel

    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    (tmp_path / "config").mkdir(exist_ok=True)
    (tmp_path / "config" / "settings.json").write_text(
        json.dumps({"version": 3, "profiles": [_profile(baseUrl=base)], "agent": {"profileId": "p1", "model": GEMINI}}, ensure_ascii=False),
        encoding="utf-8",
    )
    raw = settings_module.build_model(_profile(baseUrl=base), GEMINI)
    assert isinstance(raw, GeminiModel)
    assert raw.auto_retry_once is False
    assert raw.base_url.rstrip("/") == "https://generativelanguage.googleapis.com"
    assert raw.model_name == GEMINI
    http_opts = raw.client._api_client._http_options
    assert http_opts.retry_options is not None and http_opts.retry_options.attempts == 1
    assert http_opts.timeout == int(settings_module.CHAT_READ_TIMEOUT * 1000)

    chat_model = settings_module.configured_model()
    assert isinstance(chat_model, GeminiModel) and chat_model.auto_retry_once is True


def test_a_keyless_gemini_profile_does_not_fall_back_to_google_env_keys(monkeypatch: pytest.MonkeyPatch) -> None:
    """无需 key 的档传占位串 `-`，挡住 GoogleProvider 悄悄读环境变量 GOOGLE_API_KEY / GEMINI_API_KEY。"""
    from backend.request_record import model_key

    monkeypatch.setenv("GOOGLE_API_KEY", "AIza-env-must-not-be-used-1111")
    monkeypatch.setenv("GEMINI_API_KEY", "AIza-env-must-not-be-used-2222")
    model = settings_module.build_model(_profile(apiKey="", keyless=True), GEMINI)
    assert model is not None
    assert model_key(model) == "-"


def test_an_openai_profile_with_a_gemini_model_name_still_uses_openai_compat_and_openapi_transformer() -> None:
    """OpenAI 兼容那一路按模型名换 GoogleOpenAPISchemaTransformer 的一套一字不动。"""
    from pydantic_ai.profiles.google import GoogleOpenAPISchemaTransformer

    from backend.settings import EffortRetryModel

    model = settings_module.build_model(_profile(protocol="openai", baseUrl="https://relay.example.com/v1"), GEMINI)
    assert isinstance(model, EffortRetryModel)
    assert model.profile.get("json_schema_transformer") is GoogleOpenAPISchemaTransformer


@pytest.mark.parametrize(("level", "budget"), [
    ("low", 2048),
    ("medium", 8192),
    ("high", 24576),
    ("xhigh", 24576),
    ("max", 24576),
])
def test_gemini_2_5_maps_all_five_efforts_to_thinking_budget_and_include_thoughts(level: str, budget: int) -> None:
    requests: list[dict[str, Any]] = []
    model = _fake_gemini(requests, "gemini-2.5-flash")
    _run_gemini_stream(model, {"openai_reasoning_effort": level, "openai_prompt_cache_key": "thread-1"})
    [body] = requests
    cfg = body["generationConfig"]["thinkingConfig"]
    assert cfg == {"include_thoughts": True, "thinking_budget": budget}
    assert "openai_reasoning_effort" not in json.dumps(body)
    assert "openai_prompt_cache_key" not in json.dumps(body)
    assert settings_module.sent_efforts(model) == [level]


@pytest.mark.parametrize(("level", "expected"), [
    ("low", "LOW"),
    ("medium", "MEDIUM"),
    ("high", "HIGH"),
    ("xhigh", "HIGH"),
    ("max", "HIGH"),
])
def test_gemini_3_maps_all_five_efforts_to_thinking_level_and_include_thoughts(level: str, expected: str) -> None:
    requests: list[dict[str, Any]] = []
    model = _fake_gemini(requests, "gemini-3-flash-preview")
    _run_gemini_stream(model, {"openai_reasoning_effort": level})
    [body] = requests
    assert body["generationConfig"]["thinkingConfig"] == {"include_thoughts": True, "thinking_level": expected}
    assert settings_module.sent_efforts(model) == [level]


def test_a_non_thinking_gemini_model_omits_thinking_config() -> None:
    requests: list[dict[str, Any]] = []
    model = _fake_gemini(requests, "gemini-2.0-flash")
    _run_gemini_stream(model, {"openai_reasoning_effort": "high"})
    [body] = requests
    assert "thinkingConfig" not in body.get("generationConfig", {})
    assert settings_module.sent_efforts(model) == [None]


def test_a_rejected_gemini_thinking_level_steps_down_without_resending_duplicates_and_remembers() -> None:
    """点名 thinking 拒掉 HIGH：max 跳过同样发 HIGH 的 xhigh / high，直接退到 medium 并记住；下一轮一开始就发 MEDIUM。"""
    requests: list[dict[str, Any]] = []

    def reject(body: dict[str, Any], _n: int) -> str | None:
        tc = (body.get("generationConfig") or {}).get("thinkingConfig") or {}
        if tc.get("thinking_level") == "HIGH":
            return "Thinking level HIGH is not supported for this model"
        return None

    model = _fake_gemini(requests, "gemini-3-flash-preview", reject=reject)
    _run_gemini_stream(model, {"openai_reasoning_effort": "max"})
    _run_gemini_stream(model, {"openai_reasoning_effort": "max"})
    sent_levels = [((b.get("generationConfig") or {}).get("thinkingConfig") or {}).get("thinking_level") for b in requests]
    assert sent_levels == ["HIGH", "MEDIUM", "MEDIUM"]
    assert settings_module._EFFORT_CEILING == {("https://generativelanguage.googleapis.com", "gemini-3-flash-preview"): "medium"}
    assert settings_module.sent_efforts(model) == ["medium", "medium"]


def test_a_relay_rejecting_all_thinking_drops_thinking_config_and_remembers_on_unary_and_stream() -> None:
    requests: list[dict[str, Any]] = []

    def reject(body: dict[str, Any], _n: int) -> str | None:
        if "thinkingConfig" in (body.get("generationConfig") or {}):
            return "Unknown name 'thinkingConfig': Cannot find field."
        return None

    model = _fake_gemini(requests, "gemini-2.5-flash", reject=reject)
    _run_gemini_unary(model, {"openai_reasoning_effort": "low"})
    _run_gemini_stream(model, {"openai_reasoning_effort": "high"})
    assert ["thinkingConfig" in (b.get("generationConfig") or {}) for b in requests] == [True, False, False]
    assert settings_module._EFFORT_CEILING == {("https://generativelanguage.googleapis.com", "gemini-2.5-flash"): None}


def test_gemini_unrelated_400_is_not_retried_as_thinking_error() -> None:
    requests: list[dict[str, Any]] = []
    model = _fake_gemini(requests, reject=lambda _b, _n: "Invalid JSON payload")
    with pytest.raises(Exception, match="Invalid JSON payload"):
        _run_gemini_stream(model, {"openai_reasoning_effort": "high"})
    assert len(requests) == 1 and settings_module._EFFORT_CEILING == {}


def test_gemini_auto_retries_once_on_503_when_enabled_and_not_when_disabled(monkeypatch: pytest.MonkeyPatch) -> None:
    import backend.auto_retry as auto_retry_module

    async def no_sleep(_s: float) -> None:
        return None

    monkeypatch.setattr(auto_retry_module, "sleep", no_sleep)
    requests: list[dict[str, Any]] = []

    def fail_once(_body: dict[str, Any], count: int) -> Any:
        if count == 1:
            return (503, {"error": {"code": 503, "message": "Service temporarily unavailable", "status": "UNAVAILABLE"}})
        return None

    model = _fake_gemini(requests, reject=fail_once)
    model.auto_retry_once = True
    _run_gemini_stream(model, {"openai_reasoning_effort": "medium"})
    assert len(requests) == 2

    requests.clear()
    organizer_model = _fake_gemini(requests, reject=fail_once)
    assert organizer_model.auto_retry_once is False
    with pytest.raises(Exception, match="503"):
        _run_gemini_stream(organizer_model, {"openai_reasoning_effort": "medium"})
    assert len(requests) == 1


def test_gemini_round_layout_moves_dynamic_instructions_before_the_last_author_message() -> None:
    from types import SimpleNamespace

    from pydantic_ai.messages import ModelMessage, ModelRequest, UserPromptPart

    from backend.settings import ROUND_TEXT_LEAD, gemini_round_layout

    parts = [SimpleNamespace(content="技能", dynamic=False), SimpleNamespace(content="本轮那一段", dynamic=True)]
    system = {"role": "user", "parts": [{"text": "总说明"}, {"text": "技能"}, {"text": "本轮那一段"}]}
    contents = [
        {"role": "user", "parts": [{"text": "继续"}]},
        {"role": "model", "parts": [{"text": "第一轮回答"}]},
        {"role": "user", "parts": [{"text": "继续"}]},
    ]
    messages: list[ModelMessage] = [ModelRequest([UserPromptPart(content="继续")]), ModelRequest([UserPromptPart(content="继续")])]
    kept, out = gemini_round_layout(system, contents, parts, messages)
    assert kept == {"role": "user", "parts": [{"text": "总说明"}, {"text": "技能"}]}
    # 第一条「继续」原样不动（前缀稳定）；本轮那一段落在最后一条「继续」正前面。
    assert out[0] == {"role": "user", "parts": [{"text": "继续"}]}
    assert out[2] == {"role": "user", "parts": [{"text": ROUND_TEXT_LEAD + "\n本轮那一段"}, {"text": "继续"}]}

    # 找不到作者的话：system 原样不动，不丢本轮那一段。
    lost: list[ModelMessage] = [ModelRequest([UserPromptPart(content="这一句不在消息里")])]
    kept2, out2 = gemini_round_layout(system, contents, parts, lost)
    assert kept2 == system and out2 == contents


def test_gemini_three_rounds_keep_fixed_prefix_return_tool_results_and_send_full_json_schema_tools(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture,
) -> None:
    """走产品入口 `agent.dispatch` 三轮（第 1 轮调一次 `read_chapter`）：
    - 本轮那一段离开 `systemInstruction`、排在作者话前面；`systemInstruction` 与 `tools` 四次请求逐字一致；
    - 第 2 次请求把 `read_chapter` 的 `functionResponse` 送回模型；
    - 第 4 步核对：`propose_card` / `propose_relation` / `propose_plan_node` 的 `fields`、`offer_directions` 的 `directions`
      全部保留 `additionalProperties`，`propose_story_line.template` 保留完整 `anyOf` + `$defs`；
    - 用量口径：输出含思考 token（60 + 20 = 80），缓存读进 `cache_hit_tokens` 与 `cached_content_tokens`，日志无 key。
    """
    import logging

    import backend.agent as agent_module
    from backend.settings import ROUND_TEXT_LEAD
    from backend.tests.test_prompt_cache import CONTEXTS, ROUND_MARK, _put_skills, _round

    _put_skills()
    requests: list[dict[str, Any]] = []
    raw_requests: list[httpx2.Request] = []
    usage = {"promptTokenCount": 1200, "candidatesTokenCount": 60, "thoughtsTokenCount": 20,
             "cachedContentTokenCount": 800, "totalTokenCount": 1280}
    turns = [
        _gemini_tool("read_chapter", {"chapter_id": "c3"}, call_id="call-read-c3", usage=usage),
        *[_gemini_answer(f"第 {n} 次回答", usage=usage) for n in range(2, 6)],
    ]
    monkeypatch.setattr(agent_module, "configured_model",
                        lambda: _fake_gemini(requests, turns=turns, usage=usage, raw_requests=raw_requests))
    caplog.set_level(logging.INFO, logger="uvicorn.error")

    for at, context in enumerate(CONTEXTS, start=1):
        _round(seeded, f"run-g-{at}", f"第{at}轮：请看看这一章", context)

    # 第 1 轮 2 次（调工具 + 拿结果回答），第 2、3 轮各 1 次。
    assert len(requests) == 4
    # key 只在 x-goog-api-key 头，绝不出现在网址。
    for req in raw_requests:
        assert req.headers["x-goog-api-key"] == SECRET
        assert SECRET not in str(req.url) and "key" not in req.url.params

    # systemInstruction 与 tools 每次逐字一致，不含本轮动态段。
    for body in requests:
        assert body["systemInstruction"] == requests[0]["systemInstruction"]
        assert body["tools"] == requests[0]["tools"]
        assert ROUND_MARK not in json.dumps(body["systemInstruction"], ensure_ascii=False)
        assert json.dumps(body, ensure_ascii=False).count(ROUND_MARK) == 1
        assert ROUND_TEXT_LEAD in json.dumps(body["contents"], ensure_ascii=False)

    # 第 1 轮第 2 次请求必须把 read_chapter 的 functionResponse 送回模型（刀 K2 守这里）。
    func_responses = [
        part["functionResponse"]
        for item in requests[1]["contents"]
        for part in item.get("parts") or []
        if isinstance(part, dict) and "functionResponse" in part
    ]
    assert len(func_responses) == 1
    assert func_responses[0]["name"] == "read_chapter"
    assert func_responses[0]["id"] == "call-read-c3"

    # 第 4 步：发出去的工具声明走完整 JSON Schema（parameters_json_schema），四格 dict 参数和 template 都在。
    decls = {d["name"]: d for t in requests[0]["tools"] for d in t.get("functionDeclarations", [])}
    for tname, fname in [
        ("propose_card", "fields"),
        ("propose_relation", "fields"),
        ("propose_plan_node", "fields"),
        ("offer_directions", "directions"),
    ]:
        schema = decls[tname]["parameters_json_schema"]["properties"][fname]
        assert "additionalProperties" in json.dumps(schema), (tname, fname, schema)
    story_schema = decls["propose_story_line"]["parameters_json_schema"]
    assert "$defs" in story_schema and "TemplateFieldArg" in story_schema["$defs"]
    assert "anyOf" in story_schema["properties"]["template"]

    # 用量日志：第 1 轮 2 次请求合计 input=2400, output=160（含思考 20×2）, cache_hit=1600，无 key。
    usage_lines = [r.getMessage() for r in caplog.records if r.getMessage().startswith("agent usage:")]
    assert len(usage_lines) == 3
    assert "requests=2" in usage_lines[0] and "input_tokens=2400" in usage_lines[0]
    assert "output_tokens=160" in usage_lines[0] and "cache_hit_tokens=1600" in usage_lines[0]
    assert "cached_content_tokens=1600" in usage_lines[0]
    assert SECRET not in caplog.text


def test_gemini_usage_reports_unknown_cache_when_not_returned() -> None:
    from backend.collab import round_token_usage

    requests: list[dict[str, Any]] = []
    no_cache = {"promptTokenCount": 500, "candidatesTokenCount": 40, "thoughtsTokenCount": 15, "totalTokenCount": 555}
    model = _fake_gemini(requests, usage=no_cache)
    response = _run_gemini_stream(model, {"openai_reasoning_effort": "medium"})
    totals = round_token_usage([response])
    assert totals == {
        "requests": 1,
        "inputTokens": 500,
        "outputTokens": 55,
        "cacheReadTokens": None,
        "cacheWriteTokens": None,
    }


def test_gemini_key_never_enters_request_record_database_or_logs_even_when_unsaved_in_settings(
    seeded: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture,
) -> None:
    """密钥剥离专项（刀 K1）：
    1. 即使 settings.json 里没存这把 key（刚改过还没存、只挂在 GeminiModel 的 `client._api_client.api_key` 上），
       `request_record.model_key` 也必须把它剥出来换成 `KEY_MASK`——三张请求记录表（`request_fixed` / `request_message` / `round_request`）、
       调试接口的请求记录块和日志里一个字都不许留；
    2. key 存在 Gemini 档案里时，整份 `/agent/debug/threads` / `rounds` / `round` 回包（连同旧表读出来的上下文与原话）都换掉。"""
    import logging
    import sqlite3
    from contextlib import closing

    import backend.agent as agent_module
    from backend.request_record import KEY_MASK, model_key

    unsaved_key = "AIza-gemini-unsaved-secret-only-on-client-8841"
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "empty-config"))
    requests: list[dict[str, Any]] = []
    model = _fake_gemini(requests, api_key=unsaved_key)
    assert model_key(model) == unsaved_key
    monkeypatch.setattr(agent_module, "configured_model", lambda *_a, **_kw: model)
    caplog.set_level(logging.DEBUG)

    client = TestClient(create_app(seeded))
    thread_id = "work~01GEMINISECRET00000000001"
    resp = client.post(
        "/agent/chat",
        headers={"x-agent-thread-id": thread_id, "x-agent-focus": json.dumps({"kind": "work"})},
        json={
            "threadId": thread_id,
            "runId": "run-secret-1",
            "messages": [{"id": "m-1", "role": "user", "content": f"帮我看看，不要记这把钥匙：{unsaved_key}"}],
            "tools": [],
            "context": [],
            "forwardedProps": {"contextText": f"上下文里不小心贴了 {unsaved_key}"},
        },
    )
    assert resp.status_code == 200 and "RUN_ERROR" not in resp.text

    rounds = client.get("/agent/debug/rounds", params={"thread": thread_id}).json()["rounds"]
    assert len(rounds) == 1
    detail = client.get("/agent/debug/round", params={"id": rounds[0]["roundId"]})
    assert detail.status_code == 200
    body = detail.json()
    recorded_view = json.dumps(
        {"systemPrompt": body["systemPrompt"], "thisRoundRequest": body["thisRound"]["request"], "rawRequest": body["raw"]["request"]},
        ensure_ascii=False,
    )
    assert unsaved_key not in recorded_view
    assert KEY_MASK in recorded_view

    with closing(sqlite3.connect(seeded / "collab.sqlite3")) as conn:
        for table in ("request_fixed", "request_message", "round_request"):
            rows = conn.execute(f'SELECT * FROM "{table}"').fetchall()
            dumped = json.dumps(rows, ensure_ascii=False)
            assert unsaved_key not in dumped, table
        stored_all = json.dumps(
            [conn.execute(f'SELECT * FROM "{t}"').fetchall() for t in ("request_fixed", "request_message", "round_request")],
            ensure_ascii=False,
        )
        assert KEY_MASK in stored_all

    assert unsaved_key not in caplog.text

    # 存进 Gemini 档案后，三个调试接口的整份回包都把 key 换掉（连同 `round` 旧表里的上下文与原话）。
    _write_settings(tmp_path / "empty-config", [_profile(apiKey=unsaved_key)])
    for text in (
        client.get("/agent/debug/threads").text,
        client.get("/agent/debug/rounds", params={"thread": thread_id}).text,
        client.get("/agent/debug/round", params={"id": rounds[0]["roundId"]}).text,
    ):
        assert unsaved_key not in text
        assert KEY_MASK in text


def test_replaying_openai_history_into_gemini_mid_thread_succeeds() -> None:
    """同一条对话前几轮是 OpenAI（带思考块、工具调用与工具结果），这一轮换 Gemini：不报错，历史正常重放。"""
    import asyncio

    from pydantic_ai.messages import (
        ModelMessage,
        ModelRequest,
        ModelResponse,
        TextPart,
        ThinkingPart,
        ToolCallPart,
        ToolReturnPart,
        UserPromptPart,
    )
    from pydantic_ai.models import ModelRequestParameters

    requests: list[dict[str, Any]] = []
    model = _fake_gemini(requests)
    history: list[ModelMessage] = [
        ModelRequest([UserPromptPart(content="第一轮：帮我查目录")]),
        ModelResponse(
            parts=[
                ThinkingPart(content="OpenAI 之前的思考", provider_name="openai"),
                ToolCallPart(tool_name="list_chapters", args={}, tool_call_id="call_openai_1"),
            ],
            model_name="gpt-5",
            provider_name="openai",
        ),
        ModelRequest([ToolReturnPart(tool_name="list_chapters", content={"chapters": ["青绫纸"]}, tool_call_id="call_openai_1")]),
        ModelResponse(parts=[TextPart(content="看到了青绫纸。")], model_name="gpt-5", provider_name="openai"),
        ModelRequest([UserPromptPart(content="第二轮：换 Gemini 接着说")]),
    ]

    async def run() -> Any:
        async with model.request_stream(history, {"openai_reasoning_effort": "medium"}, ModelRequestParameters()) as stream:
            async for _ in stream:
                pass
            return stream.get()

    reply = asyncio.run(run())
    assert reply.parts[-1].content == "第 1 次回答"
    assert len(requests) == 1
    # OpenAI 的工具调用和工具结果都成功送进了 Gemini contents，且带有占位 thoughtSignature。
    dumped = json.dumps(requests[0]["contents"], ensure_ascii=False)
    assert "list_chapters" in dumped and "青绫纸" in dumped and "第二轮：换 Gemini 接着说" in dumped

