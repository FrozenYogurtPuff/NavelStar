"""调试页要的「每一轮真正发出去的那一份」（作者 11-15「开发者模式……AI 上下文包括的所有内容，按照系统提示词、上下文部分、轮次等进行分割」，
单子 order-debug-mode 第 3 节）。

**在发出去的那一刻记，不事后重拼**：这一轮的对话模型外面包一层（`recording_model`），这一轮第一次请求交给服务商模型那一下，把它拿到的原样
记下来（`sent_request`）——那时所有 capability 都跑完了（AG-UI 的 `ReinjectSystemPrompt` 已经把系统提示放回开头、全局锁定已经筛过工具），
工具清单是 `prepare_request` 之后、要放进服务商 `tools` 那一格的那几个（`declared_tool_defs`）。存进协作库三张表（`collab._save_request_record`）。
~~读的时候照现在的代码重拼一份~~：改过工具说明、技能、系统提示以后，旧轮显示的就不是当时发的了。

包在交接单那一层**里面**（`agent._handoff_writing_model` 包着它）：批准交接单那一步是本地替对话模型交回的，没打服务商，不算「发出去的」。
正文模型、人设改写、压缩摘要、整理索引各自另发，不经过这里。

记的是 pydantic-ai 交给服务商模型的那一份（系统提示、instructions 分「固定的」和「这一轮的」、工具、消息），不是服务商那一种协议的请求体：
两种协议（OpenAI 兼容、Anthropic）排法不一样（`settings.round_instructions_last` / `claude_round_layout` 把这一轮的那段挪到作者那句话前面），
调试页要的分段在这一层分得开。字是同一份：测试拿假服务商收到的请求体逐字比（`test_debug_record.py`）。

**密钥**（单子「最要紧」）：存之前、回包之前都把服务商 key 换成 `KEY_MASK`（固定几个字，长度不留），`known_keys` 收全局设置、书里设置里
所有档案的 key，加这一轮模型自己带的那一把。本模块不打日志记内容。
"""
from __future__ import annotations

import logging
from collections.abc import AsyncIterator, Iterable, Mapping, Sequence
from contextlib import asynccontextmanager
from dataclasses import replace
from pathlib import Path
from typing import Any

KEY_MASK = "〔密钥已隐去〕"
# 比这短的不当 key 换（真 key 都是几十个字；太短的换了会把正文里同样的几个字一起换掉）。
MIN_KEY_LENGTH = 8

_LOG = logging.getLogger("uvicorn.error")


# 记没记成（`round_request.sent`）：0 一次请求都没发出去，1 记下了，2 发了、记的时候出错了（调试页照实说）。
NOT_SENT, RECORDED, UNRECORDED = 0, 1, 2


def _keys_in(value: Any, out: set[str]) -> None:
    if isinstance(value, Mapping):
        for name, item in value.items():
            if name in ("apiKey", "api_key") and isinstance(item, str):
                out.add(item)
            else:
                _keys_in(item, out)
    elif isinstance(value, list):
        for item in value:
            _keys_in(item, out)


def known_keys(package: str | Path | None = None, extra: Iterable[Any] = ()) -> tuple[str, ...]:
    """该换掉的 key：全局设置、这本书的设置里每一个档案的 `apiKey`（读不出来的那一份跳过），加 `extra`（这一轮模型带的那一把）。长的在前，
    一把是另一把的一截时先换长的。"""
    from .settings import package_settings, user_settings

    found: set[str] = set()
    for read in (user_settings, lambda: package_settings(package) if package is not None else {}):
        try:
            _keys_in(read(), found)
        except Exception:  # noqa: BLE001 - 设置读不出来就少一个来源，别的照换
            _LOG.debug("debug record: settings unreadable for key masking")
    found.update(one for one in extra if isinstance(one, str))
    return tuple(sorted((one for one in found if len(one) >= MIN_KEY_LENGTH), key=len, reverse=True))


def mask_keys(value: Any, keys: Sequence[str]) -> Any:
    """`value` 里（字典的键和值、列表、字符串，一层层往下）出现的每一把 key 换成 `KEY_MASK`。别的原样。"""
    if not keys:
        return value
    if isinstance(value, str):
        for key in keys:
            if key in value:
                value = value.replace(key, KEY_MASK)
        return value
    if isinstance(value, Mapping):
        return {mask_keys(name, keys): mask_keys(item, keys) for name, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [mask_keys(item, keys) for item in value]
    return value


def model_key(model: Any) -> str | None:
    """这一轮模型自己带的那一把 key（包着的一层层剥开；OpenAI / Anthropic 在 `client.api_key`，Google 在 `client._api_client.api_key`）。"""
    seen = 0
    while hasattr(model, "wrapped") and seen < 8:
        model, seen = model.wrapped, seen + 1
    client = getattr(model, "client", None)
    key = getattr(client, "api_key", None)
    if not isinstance(key, str):
        key = getattr(getattr(client, "_api_client", None), "api_key", None)
    return key if isinstance(key, str) else None


def _tool(tool: Any) -> dict[str, Any]:
    out = {"name": tool.name, "description": tool.description or "", "parameters": tool.parameters_json_schema}
    # `strict` 只在是真的时候记：OpenAI 兼容那条路只在它是真的时候才发这一格（`OpenAIChatModel._map_tool_definition`）。
    if tool.strict:
        out["strict"] = True
    return out


def sent_request(messages: Sequence[Any], params: Any, layout: Any) -> dict[str, Any]:
    """一次请求交给服务商模型的那一份，拆成调试页要的几块（还没换 key）：

    - `systemPrompts`：消息里的系统提示，按先后（从消息里摘出来，消息那一份不再带它们）；
    - `instructions` / `roundInstructions`：不随轮变的（「可用技能」）/ 这一轮的（pydantic-ai 记成 `dynamic` 的那一段，`agent.dispatch` 的 `round_text`）；
    - `tools`：放进服务商 `tools` 那一格的那几个，名字、说明、参数（`strict` 是真的才带）；
    - `history`：前面重发的那几轮，`layout`（`collab.HistoryLayout`）按轮切开，`[{roundId, messages}]`；对不上（条数比发的多）就整段一段、`roundId` null；
    - `request`：其余那几条（这一轮作者那句话那一条）；
    - `summaryId`：用的是哪一份压缩摘要。"""
    from pydantic_ai.messages import ModelMessagesTypeAdapter, ModelRequest, SystemPromptPart

    system_prompts = [str(part.content) for message in messages if isinstance(message, ModelRequest)
                      for part in message.parts if isinstance(part, SystemPromptPart)]
    bare = [replace(message, parts=[part for part in message.parts if not isinstance(part, SystemPromptPart)])
            if isinstance(message, ModelRequest) else message for message in messages]
    dumped: list[Any] = list(ModelMessagesTypeAdapter.dump_python(bare, mode="json"))
    parts = list(params.instruction_parts or ())
    rounds = list(getattr(layout, "rounds", None) or [])
    ids = list(getattr(layout, "round_ids", None) or [])
    counts = [len(one) for one in rounds]
    history: list[dict[str, Any]] = []
    if sum(counts) <= len(dumped) and len(ids) == len(counts):
        at = 0
        for round_id, count in zip(ids, counts, strict=True):
            history.append({"roundId": round_id, "messages": dumped[at:at + count]})
            at += count
        request = dumped[at:]
    else:
        history, request = [{"roundId": None, "messages": dumped}], []
    return {
        "sent": RECORDED,
        "systemPrompts": system_prompts,
        "instructions": [str(part.content) for part in parts if not part.dynamic],
        "roundInstructions": [str(part.content) for part in parts if part.dynamic],
        "tools": [_tool(tool) for tool in params.declared_tool_defs.values()],
        "history": history,
        "request": request,
        "summaryId": getattr(layout, "summary_id", None),
    }


def recording_model(model: Any, deps: Any) -> Any:
    """这一轮对话模型外面包的那一层：第一次请求（`request` / `request_stream`）交给服务商模型之前，把它拿到的那一份记进 `deps.request_record`
    （`sent_request`，换过 key）。之后的几次照旧原样交过去。记不成不挡请求（记成「发了、没记下」）。不是 pydantic-ai 模型的（测试换上的桩）原样交回、不记。"""
    from pydantic_ai.models import Model
    from pydantic_ai.models.wrapper import WrapperModel

    if not isinstance(model, Model):
        return model

    class RequestRecordingModel(WrapperModel):
        def _note(self, messages: list[Any], model_settings: Any, params: Any) -> None:
            if getattr(deps, "request_record", None) is not None:
                return
            try:
                _, prepared = self.wrapped.prepare_request(model_settings, params)
                record = sent_request(messages, prepared, getattr(deps, "history_layout", None))
                # 这一轮那一段是哪几块拼的（`agent.dispatch` 的 `round_parts`）：调试页照它分段，拼回去对不上发出去的那一段就不分（`debug_view`）。
                record["roundParts"] = [{"id": name, "text": text} for name, text in getattr(deps, "round_parts", ())]
                deps.request_record = mask_keys(record, known_keys(getattr(deps, "package", None), [model_key(self.wrapped)]))
            except Exception:  # noqa: BLE001 - 只是记，什么错都不该挡这一次请求；日志不带内容
                _LOG.warning("debug record: first request not recorded", exc_info=False)
                deps.request_record = {"sent": UNRECORDED}

        async def request(self, messages: list[Any], model_settings: Any, model_request_parameters: Any) -> Any:
            self._note(messages, model_settings, model_request_parameters)
            return await self.wrapped.request(messages, model_settings, model_request_parameters)

        @asynccontextmanager
        async def request_stream(self, messages: list[Any], model_settings: Any, model_request_parameters: Any,
                                 run_context: Any = None) -> AsyncIterator[Any]:
            self._note(messages, model_settings, model_request_parameters)
            async with self.wrapped.request_stream(messages, model_settings, model_request_parameters, run_context) as stream:
                yield stream

    return RequestRecordingModel(model)
