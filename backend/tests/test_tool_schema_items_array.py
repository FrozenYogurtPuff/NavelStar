"""发给模型的工具参数格式：凡是带 `items` 的那一层，自己必须是 `type: "array"`（单子 order-gemini-schema，作者 11-21 撞上）。

作者那一轮整轮 400：「tools[0].function_declarations[27].parameters.properties[scope].items: field predicate failed: $type == ARRAY」。
`propose_writing_rule` 的 `scope`（`list[str] | None`）当时把 `json_schema_extra={"items": …}` 挂在整个参数上，生成出来是
`{"anyOf": [{"type": "array", "items": …}, {"type": "null"}], "items": {"enum": […]}}`——最外层有 `items`、没有 `type: array`。中转把 OpenAI 的
请求转成 Gemini 的 function_declarations，Gemini 校验「有 items 就得是 ARRAY」，整份请求拒收；OpenAI / Anthropic 那几路不挑，所以 10-22 起一直没暴露。

- 对话那一路：在 httpx 的 transport 截 `/agent/chat` 发给服务商的请求体（同 `test_request_shape.py` 的 I5），扫 `tools` 里每一个工具的
  `function.parameters`——真发出去的那一份，不是按写法 grep。
- 别的几处带结构化输出的（自动推进那一步、整理那几样）：pydantic-ai 把 `output_type` 的格式当成一个工具的参数发出去，扫它们生成出来的格式。
- 只守这一条（CONTROL 11-21 收窄）：Gemini 文档里另有不收的写法（`$ref` / `$defs`、`additionalProperties`……）中转现在收着，不在这里守，写在报告里。
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic import BaseModel

import backend.agent as agent_module
from backend import auto_step, book_map, name_index, open_threads, organizer
from backend.app import create_app

from .test_request_shape import _capture


def _walk(node: Any, path: str, found: list[tuple[str, Any]]) -> None:
    """记下每一层带 `items` 的（路径, 那一层的 `type`），顺着所有能装子格式的键往下走。"""
    if isinstance(node, list):
        for at, child in enumerate(node):
            _walk(child, f"{path}[{at}]", found)
        return
    if not isinstance(node, dict):
        return
    if "items" in node:
        found.append((path, node.get("type")))
    for key, value in node.items():
        if key in ("properties", "$defs", "definitions", "patternProperties") and isinstance(value, dict):
            for name, child in value.items():
                _walk(child, f"{path}.{key}.{name}", found)
        elif key in ("items", "additionalProperties", "not", "if", "then", "else", "contains", "anyOf", "oneOf", "allOf", "prefixItems"):
            _walk(value, f"{path}.{key}", found)


def _not_array(found: list[tuple[str, Any]]) -> list[str]:
    return [f"{path}（type={kind!r}）" for path, kind in found if kind != "array"]


def _sent_tools(seeded: Path, monkeypatch: pytest.MonkeyPatch, model_name: str) -> list[dict[str, Any]]:
    sent, model = _capture(model_name)
    monkeypatch.setattr(agent_module, "configured_model", model)
    client = TestClient(create_app(seeded))
    thread = "chapter:c3~ITEMSARRAY"
    response = client.post("/agent/chat", headers={"x-agent-thread-id": thread, "x-agent-focus": '{"id":"c3","kind":"chapter"}',
                                                   "x-agent-now-time-id": "t3", "content-type": "application/json"},
                           content=json.dumps({"threadId": thread, "runId": "run-1", "messages": [{"id": "m-1", "role": "user", "content": "看看这一章"}],
                                               "tools": [], "context": [], "forwardedProps": {"contextText": "【正在写的位置】\n章 c3", "canDecide": True}},
                                              ensure_ascii=False).encode())
    assert response.status_code == 200 and "RUN_ERROR" not in response.text, response.text[-800:]
    assert len(sent) == 1
    return list(sent[0]["tools"])


@pytest.mark.parametrize("model_name", ["gpt-5.5", "claude-opus-4-6"], ids=["no-cache-marks", "claude-cache-marks"])
def test_every_items_layer_in_the_sent_tools_is_an_array(seeded: Path, monkeypatch: pytest.MonkeyPatch, model_name: str) -> None:
    tools = _sent_tools(seeded, monkeypatch, model_name)
    # 作者撞上的那一处是第 28 个工具（下标 27）：工具得真发出去了、够那么多个，不是对着空列表过。
    assert len(tools) >= 28
    found: list[tuple[str, Any]] = []
    for tool in tools:
        _walk(tool["function"]["parameters"], tool["function"]["name"], found)
    assert _not_array(found) == []
    # 带 items 的那几层真扫到了（不是一层都没走到就过）：至少有 read_card.include、propose_writing_rule.scope 两处。
    paths = [path for path, _ in found]
    assert any(path.startswith("read_card.properties.include") for path in paths), paths
    assert any(path.startswith("propose_writing_rule.properties.scope") for path in paths), paths


def test_writing_rule_scope_keeps_its_choices_inside_the_array_branch(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """修完 `scope` 的取值还在、落在 anyOf 里 array 那一支的 items 里；最外层不再单独挂 `items`。"""
    tools = _sent_tools(seeded, monkeypatch, "gpt-5.5")
    scope = next(tool["function"]["parameters"]["properties"]["scope"] for tool in tools if tool["function"]["name"] == "propose_writing_rule")
    assert "items" not in scope
    arrays = [branch for branch in scope["anyOf"] if branch.get("type") == "array"]
    assert len(arrays) == 1
    assert arrays[0]["items"] == {"type": "string", "enum": ["text", "outline", "plan", "setting"]}


def test_every_items_layer_in_the_structured_outputs_is_an_array() -> None:
    outputs: dict[str, type[BaseModel]] = {
        "auto_step": auto_step.AutoStepOutput,
        "organizer.digest": organizer.ChapterDigestOutput,
        "name_index.grouping": name_index.NameGroupingOutput,
        "book_map.summary": book_map.SegmentSummaryOutput,
        "open_threads": open_threads.output_type(["t1", "t2"], ["t0"]),
    }
    found: list[tuple[str, Any]] = []
    for name, output in outputs.items():
        _walk(output.model_json_schema(), name, found)
    assert _not_array(found) == []
    assert found, "结构化输出里一层带 items 的都没扫到"
