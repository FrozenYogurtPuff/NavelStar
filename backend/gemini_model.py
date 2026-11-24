"""Gemini 原生协议那一档（作者 11-24「就是现在有openai的，anthropic的，现在再加一个gemini的」，单 order-gemini-protocol）。

单独放在这一份，由 `settings.build_model` 在协议是 `gemini` 时按需 import（没装 `google-genai` 时不影响另外两种协议启动）。
规矩对齐 `settings.EffortRetryModel` / `settings.ClaudeModel`：
- 思考深度从共用的 `openai_reasoning_effort` 读，翻成 pydantic-ai 的统一 `thinking`（Gemini 3 走 `thinking_level`，2.5 走 `thinking_budget`，
  均带 `include_thoughts`）；点名 thinking 被拒时退到下一档真发不同 `thinking_config` 的深度、退到底整格不发，按 `(base_url, model)` 记住；
- 本轮会变的那一段（`dynamic=True` 的 instructions）从 `system_instruction` 移到最后一条作者消息、排在作者的话正前面（`settings.gemini_round_layout`），
  开头固定前缀每轮一字不差，好吃 Gemini 隐式缓存；
- 关掉 `google-genai` 自己的重试（`HttpRetryOptions(attempts=1)`），交给我们自己的临时出错自动重试一次（`auto_retry`）；
- 流式响应在开始流时调用 `settings._announce_stream`，进行中那一行和停止半路记用量照另两家走。
"""
from __future__ import annotations

from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import replace
from typing import Any, cast

import httpx2
from google.genai import Client
from google.genai.types import HttpOptions, HttpRetryOptions
from pydantic_ai.messages import ModelMessage, ModelResponse
from pydantic_ai.models import (
    ModelRequestParameters,
    StreamedResponse,
    check_allow_model_requests,
    get_user_agent,
)
from pydantic_ai.models.google import GeminiStreamedResponse, GoogleModel, GoogleModelSettings
from pydantic_ai.providers.google import GoogleProvider
from pydantic_ai.settings import ModelSettings

from . import settings as _settings


class _GeminiStreamedResponse(GeminiStreamedResponse):
    """Gemini 流式那一条：开始流时把自己交给 `live_stream_sink`，同 `_RelayStreamedResponse` / `_ClaudeStreamedResponse`。"""

    async def _get_event_iterator(self) -> Any:
        _settings._announce_stream(self)
        async for event in super()._get_event_iterator():
            yield event


class GeminiModel(GoogleModel):
    """Gemini 原生协议那一档。和 `EffortRetryModel` / `ClaudeModel` 同一套规矩：思考深度照存的那一档发、被拒退一步并记住
    （`_EFFORT_CEILING`）、本轮那一段挪到作者这一轮的话前面、临时出错自动重试一次（`auto_retry_once`）。

    注意：`google-genai` 的 `generate_content_stream` 在第一次推进迭代器（`_process_streamed_response` 里的 `peek()`）时才真发 HTTP
    请求，所以流式那一条的退档和自动重试必须包住 `_generate_content` + `_process_streamed_response` 两步。
    """

    auto_retry_once: bool = False  # 同 `EffortRetryModel.auto_retry_once` / `ClaudeModel.auto_retry_once`

    def _provider_key(self) -> tuple[str, str]:
        return (str(self._provider.base_url).rstrip("/"), self.model_name)

    async def _map_messages(
        self,
        messages: list[ModelMessage],
        model_request_parameters: ModelRequestParameters,
    ) -> tuple[Any, list[Any]]:
        system_instruction, contents = await super()._map_messages(messages, model_request_parameters)
        parts = self._get_instruction_parts(messages, model_request_parameters)
        return _settings.gemini_round_layout(system_instruction, contents, parts, list(messages))

    async def _process_streamed_response(
        self,
        response: Any,
        model_request_parameters: ModelRequestParameters,
    ) -> StreamedResponse:
        streamed = await super()._process_streamed_response(response, model_request_parameters)
        streamed.__class__ = _GeminiStreamedResponse
        return streamed

    def _initial_level(self, wanted: Any) -> str | None:
        level: str | None = wanted if isinstance(wanted, str) and wanted in _settings.REASONING_EFFORTS else None
        key = self._provider_key()
        if level is not None and key in _settings._EFFORT_CEILING:
            ceiling = _settings._EFFORT_CEILING[key]
            level = (
                None
                if ceiling is None
                else (ceiling if _settings._effort_rank(level) > _settings._effort_rank(ceiling) else level)
            )
        return level

    def _prepare_gemini(
        self,
        model_settings: ModelSettings | None,
        model_request_parameters: ModelRequestParameters,
    ) -> tuple[GoogleModelSettings, ModelRequestParameters, str | None, bool]:
        raw_settings: dict[str, Any] = dict(model_settings or {})
        wanted = raw_settings.pop("openai_reasoning_effort", None)
        raw_settings.pop("openai_prompt_cache_key", None)
        prepared_settings, prepared_params = self.prepare_request(
            cast(ModelSettings, raw_settings) if raw_settings else None,
            model_request_parameters,
        )
        settings = cast(GoogleModelSettings, dict(prepared_settings or {}))
        return settings, prepared_params, self._initial_level(wanted), wanted is not None

    def _params_for_level(
        self,
        settings: GoogleModelSettings,
        params: ModelRequestParameters,
        level: str | None,
        *,
        from_effort: bool,
    ) -> tuple[ModelRequestParameters, Any]:
        if settings.get("google_thinking_config") is not None:
            return params, settings.get("google_thinking_config")
        if not from_effort:
            return params, self._translate_thinking(settings, params)
        thinking_supported = bool(
            self.profile.get("supports_thinking", False) or self.profile.get("thinking_always_enabled", False)
        )
        effort = _settings.gemini_thinking_effort(level) if thinking_supported else None
        next_params = replace(params, thinking=effort)
        return next_params, self._translate_thinking(settings, next_params)

    def _step_down_level(
        self,
        level: str | None,
        rejected_config: Any,
        settings: GoogleModelSettings,
        params: ModelRequestParameters,
    ) -> str | None:
        """退到下一档真发不同 `thinking_config` 的深度（`max`/`xhigh` 与 `high` 落到同一个 `HIGH`/24576 时跳过重复档）；退到底返 `None`。"""
        if level is None:
            return None
        rank = _settings._effort_rank(level)
        for candidate in reversed(_settings.REASONING_EFFORTS[:rank]):
            _, cfg = self._params_for_level(settings, params, candidate, from_effort=True)
            if cfg != rejected_config:
                return candidate
        return None

    async def request(
        self,
        messages: list[ModelMessage],
        model_settings: ModelSettings | None,
        model_request_parameters: ModelRequestParameters,
    ) -> ModelResponse:
        check_allow_model_requests()
        settings, params, level, from_effort = self._prepare_gemini(model_settings, model_request_parameters)
        key = self._provider_key()
        retried = False
        while True:
            try_params, sent_cfg = self._params_for_level(settings, params, level, from_effort=from_effort)
            try:
                response = await self._generate_content(messages, False, settings, try_params)
                _settings.note_sent_effort(self, level if sent_cfg is not None else None)
                return self._process_response(response, try_params)
            except Exception as exc:
                if _settings.should_retry_gemini_thinking(exc, sent_cfg is not None):
                    if "google_thinking_config" in settings:
                        settings.pop("google_thinking_config", None)
                        level = None
                    elif from_effort:
                        level = self._step_down_level(level, sent_cfg, settings, params)
                    else:
                        params = replace(params, thinking=None)
                        level = None
                    _settings._EFFORT_CEILING[key] = level
                    continue
                if await _settings._auto_retry_once(self, exc, retried):
                    retried = True
                    continue
                raise

    @asynccontextmanager
    async def request_stream(
        self,
        messages: list[ModelMessage],
        model_settings: ModelSettings | None,
        model_request_parameters: ModelRequestParameters,
        run_context: Any = None,
    ) -> AsyncIterator[StreamedResponse]:
        check_allow_model_requests()
        settings, params, level, from_effort = self._prepare_gemini(model_settings, model_request_parameters)
        key = self._provider_key()
        retried = False
        raw: Any = None
        while True:
            try_params, sent_cfg = self._params_for_level(settings, params, level, from_effort=from_effort)
            try:
                raw = await self._generate_content(messages, True, settings, try_params)
                try:
                    streamed = await self._process_streamed_response(raw, try_params)
                except Exception:
                    aclose = getattr(raw, "aclose", None)
                    if aclose is not None:
                        await aclose()
                    raw = None
                    raise
                _settings.note_sent_effort(self, level if sent_cfg is not None else None)
                break
            except Exception as exc:
                if _settings.should_retry_gemini_thinking(exc, sent_cfg is not None):
                    if "google_thinking_config" in settings:
                        settings.pop("google_thinking_config", None)
                        level = None
                    elif from_effort:
                        level = self._step_down_level(level, sent_cfg, settings, params)
                    else:
                        params = replace(params, thinking=None)
                        level = None
                    _settings._EFFORT_CEILING[key] = level
                    continue
                if await _settings._auto_retry_once(self, exc, retried):
                    retried = True
                    continue
                raise
        try:
            yield streamed
        finally:
            aclose = getattr(raw, "aclose", None)
            if aclose is not None:
                await aclose()


def build_gemini_model(base_url: str, api_key: str, model_name: str) -> GeminiModel:
    """用 `GoogleProvider` + `GeminiModel` 建 Gemini 原生协议模型。

    - 地址与版本：照 `settings.gemini_endpoint(base_url)` 拆成 `(root, api_version)`（填根或缺省走 `v1beta`，显式写 `/v1` 才走 `v1`），
      显式写进 `HttpOptions`，既让拉模型列表和发对话走同一版本，也挡住本机 `GOOGLE_GENAI_API_VERSION` 环境变量串味。
    - 超时：连接 10 秒、读 `CHAT_READ_TIMEOUT`（300 秒）。注意：`google-genai` 把 `HttpOptions.timeout` 当单数传给每次请求，
      连接超时也会放大到 300 秒。
    - 重试：`HttpRetryOptions(attempts=1)` 关掉 `google-genai` 自己对 429 / 5xx 的重试，交给我们的自动重试一次。
    - key：`api_key` 由调用处经过 `safe_api_key`（无 key 时是 `"-"`），挡住 `google-genai` 去悄悄读环境变量
      `GOOGLE_API_KEY` / `GEMINI_API_KEY`。
    """
    root, api_version = _settings.gemini_endpoint(base_url)
    http_client = httpx2.AsyncClient(timeout=httpx2.Timeout(10.0, read=_settings.CHAT_READ_TIMEOUT))
    http_options = HttpOptions(
        base_url=root,
        api_version=api_version,
        headers={"User-Agent": get_user_agent()},
        httpx_async_client=http_client,
        timeout=int(_settings.CHAT_READ_TIMEOUT * 1000),
        retry_options=HttpRetryOptions(attempts=1),
    )
    client = Client(vertexai=False, api_key=api_key, http_options=http_options)
    provider = GoogleProvider(client=client)
    return GeminiModel(model_name, provider=provider)
