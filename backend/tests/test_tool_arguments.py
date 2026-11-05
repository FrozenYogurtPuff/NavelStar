"""工具参数：可空的不是必填、空串当没填、read_card 的 at="now" 换成此刻（C1 派单 1.1、1.4，10-10）。

10-09《魔法少女放送中》13:26 那一轮，作者让 AI 规划第一卷的剧情线，一个计划节点都没提出来：十二个带 action 的
propose 工具里 `X | None` 的参数都没有默认值，pydantic-ai 把它们全列进 schema 的 required，模型省略一格就回
「Field required」（propose_story_line 被打回 8 次），同一轮连错两次整轮中断；模型为了凑必填又传 `id: ""`，6 次撞上
「新增故事线不接受 id」。13:21 那一轮 read_card(at="now") 读回的是初始那一版。

全走 `agent.dispatch` 真入口：schema 从模型那一侧收到的工具定义上断（再过一遍产品用的两种模型各自的 schema 转换），
不从函数签名推；调用只给这一种 action 真要的那几格。
"""
from __future__ import annotations

import json
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import pytest
from pydantic_ai.models import ModelRequestParameters
from pydantic_ai.models.anthropic import AnthropicModel
from pydantic_ai.models.function import AgentInfo, DeltaToolCall, FunctionModel
from pydantic_ai.models.openai import OpenAIChatModel
from pydantic_ai.providers.anthropic import AnthropicProvider
from pydantic_ai.providers.openai import OpenAIProvider
from pydantic_ai.tools import ToolDefinition

from backend import agent as agent_module
from backend.change_set import list_items
from backend.storage import sample_seed

from .conftest import run_agui_dispatch

# 每个带 action 的 propose 工具挑一种 action，只给它真要的那几格（rationale 另加）；右边是记进清单的那一条的 kind。
MINIMAL: dict[str, tuple[dict[str, Any], str]] = {
    "propose_chapter": ({"action": "add", "title": "新的一章"}, "chapter.add"),
    "propose_story_line": ({"action": "add", "title": "感情线"}, "story_line.add"),
    "propose_volume": ({"action": "add", "title": "卷三"}, "volume.add"),
    "propose_card_category": ({"action": "add", "kind": "concept", "name": "门派"}, "card_category.add"),
    "propose_chapter_structure": ({"action": "merge", "ids": ["c1", "c2"], "keep_id": "c1"}, "chapter.merge"),
    "propose_beat": ({"action": "add", "chapter_id": "c2", "title": "收束"}, "beat.add"),
    "propose_beat_structure": ({"action": "merge", "ids": ["b4", "b5"], "keep_id": "b4"}, "beat.merge"),
    "propose_material": ({"action": "add", "title": "城门规矩", "body": "三更闭门。", "use_when": "写到城门时"}, "material.add"),
    "propose_plan_node": ({"action": "add", "line_id": "l1", "title": "旧案翻出", "body": "沈砚在内库找到旧档。"}, "plan.node.add"),
    "propose_text_ref": ({"action": "add", "node_id": "n1", "from_chapter_id": "c2", "to_chapter_id": "c2"}, "plan.node.ref.add"),
    "propose_card": ({"action": "add", "title": "许捕头"}, "card.add"),
    "propose_time_point": ({"action": "add", "title": "城门失火"}, "time.point.add"),
    "propose_relation": ({"action": "add", "a_id": "k1", "b_id": "k4", "value": "旧识"}, "relation.add"),
    # 笔记（G 单，10-15）：只给正文，放在最外层。
    "propose_note": ({"action": "add", "body": "南市火起\n去查城门。"}, "note.add"),
    # 写作守则（F 单，10-15）：不给 action 就是 add（老的调法只给 text）。
    "propose_writing_rule": ({"text": "第三人称叙事。"}, "writing.rule.add"),
}

# 真必填：action、rationale；拆章合章、拆节拍合节拍多一个 ids。propose_writing_rule 的 action 有默认值 add（F 单），只有 rationale。
TRUE_REQUIRED = {
    name: ["action", "ids", "rationale"] if name.endswith("_structure")
    else ["rationale"] if name == "propose_writing_rule" else ["action", "rationale"]
    for name in MINIMAL
}


def _admits(prop: dict[str, Any], json_type: str) -> bool:
    kinds = prop.get("type")
    if kinds == json_type or (isinstance(kinds, list) and json_type in kinds):
        return True
    return any(_admits(branch, json_type) for branch in prop.get("anyOf", []))


class _Round:
    """一轮 dispatch：第一回合把 calls 一次发完，第二回合收住；记下模型收到的工具定义、每个工具的回话和被打回的那几次。"""

    def __init__(self, calls: list[tuple[str, dict[str, Any]]]) -> None:
        self.calls = calls
        self.tools: list[ToolDefinition] = []
        self.returns: dict[str, Any] = {}
        self.retries: list[Any] = []
        self.turn = 0

    def model(self) -> FunctionModel:
        async def stream(messages: Any, info: AgentInfo) -> AsyncIterator[Any]:
            self.turn += 1
            if self.turn == 1:
                self.tools = list(info.function_tools)
                if self.calls:
                    yield {index: DeltaToolCall(name=name, json_args=json.dumps(args, ensure_ascii=False), tool_call_id=f"call-{index}")
                           for index, (name, args) in enumerate(self.calls)}
                    return
            for message in messages:
                for part in getattr(message, "parts", []):
                    if getattr(part, "part_kind", None) == "tool-return":
                        self.returns[part.tool_call_id] = part.content
                    elif getattr(part, "part_kind", None) == "retry-prompt":
                        self.retries.append(part.content)
            yield "记好了"

        return FunctionModel(stream_function=stream)


def _dispatch(package: Path, monkeypatch: pytest.MonkeyPatch, thread: str,
              calls: list[tuple[str, dict[str, Any]]], now_time_id: str | None = "t1") -> _Round:
    round_ = _Round(calls)
    monkeypatch.setattr(agent_module, "configured_model", round_.model)
    status, stream = run_agui_dispatch(package, thread, f"{thread}-run", "规划第一卷", now_time_id=now_time_id)
    assert status == 200 and "RUN_ERROR" not in stream, stream
    return round_


def test_the_model_sees_only_true_required_params(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    sent = _dispatch(seeded, monkeypatch, "schema", []).tools
    params = ModelRequestParameters(function_tools=sent)
    views = {
        "dispatch": sent,
        # 产品用的两种模型发请求前各自再转一道 schema；那一道也不许把可空的格子加进 required。
        "openai": OpenAIChatModel("m", provider=OpenAIProvider(api_key="x")).customize_request_parameters(params).function_tools,
        "anthropic": AnthropicModel("m", provider=AnthropicProvider(api_key="x")).customize_request_parameters(params).function_tools,
    }
    assert set(MINIMAL) <= {tool.name for tool in sent}
    for view, tools in views.items():
        for tool in tools:
            schema = tool.parameters_json_schema
            nullable = [name for name in schema.get("required", []) if _admits(schema["properties"][name], "null")]
            assert nullable == [], f"{view}：{tool.name} 把可空的 {nullable} 列成了必填"
        by_name = {tool.name: tool.parameters_json_schema.get("required", []) for tool in tools}
        assert {name: by_name[name] for name in TRUE_REQUIRED} == TRUE_REQUIRED, view


@pytest.mark.parametrize("name", list(MINIMAL))
def test_a_propose_tool_records_with_only_what_its_action_needs(seeded: Path, monkeypatch: pytest.MonkeyPatch, name: str) -> None:
    arguments, kind = MINIMAL[name]
    round_ = _dispatch(seeded, monkeypatch, f"minimal-{name}", [(name, {**arguments, "rationale": "规划要用"})])

    assert round_.retries == []
    assert list(round_.returns) == ["call-0"]
    assert "error" not in round_.returns["call-0"], round_.returns["call-0"]
    assert [item["kind"] for item in list_items(seeded)] == [kind]


@pytest.mark.parametrize("name", list(MINIMAL))
def test_blank_strings_count_as_not_filled(seeded: Path, monkeypatch: pytest.MonkeyPatch, name: str) -> None:
    """其余可空的字符串格子全填空串，和不填一样记得进去——propose_story_line add 带 `id: ""` 就是 10-09 那 6 次。"""
    arguments, kind = MINIMAL[name]
    properties = agent_module._get_agent()._function_toolset.tools[name].tool_def.parameters_json_schema["properties"]
    blanks = {param: "" for param, prop in properties.items()
              if param not in arguments and param != "rationale" and _admits(prop, "string") and _admits(prop, "null")}
    assert blanks
    round_ = _dispatch(seeded, monkeypatch, f"blank-{name}", [(name, {**arguments, **blanks, "rationale": "规划要用"})])

    assert round_.retries == []
    assert "error" not in round_.returns["call-0"], round_.returns["call-0"]
    assert [item["kind"] for item in list_items(seeded)] == [kind]


def test_set_type_with_a_blank_card_type_makes_the_card_uncategorized(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """空串当没填的例外之一：propose_card 的 set_type 写 `card_type: ""` 是改成未分类（作者 10-06：分类可以空着），不是没给。
    另一个是 propose_time_point edit 的 `description: ""`：清掉说明（单子 fe-deferred-batch 第 3 条，`test_time_point_proposals_checked.py`）。"""
    round_ = _dispatch(seeded, monkeypatch, "set-type-blank", [
        ("propose_card", {"action": "set_type", "id": "k1", "card_type": "", "rationale": "沈砚不归人物那一类"}),
    ])

    assert round_.retries == []
    assert "error" not in round_.returns["call-0"], round_.returns["call-0"]
    items = list_items(seeded)
    assert [(item["kind"], item["target"]["id"]) for item in items] == [("card.fields", "k1")]
    assert items[0]["payload"]["cardType"] == ""


@pytest.mark.parametrize(("name", "target"), [("propose_chapter_structure", "c3"), ("propose_beat_structure", "b6")])
def test_a_blank_split_point_gets_the_same_answer_as_a_missing_one(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, name: str, target: str,
) -> None:
    """拆合两个工具里空串只在缺格那一支看得出来：merge 不看 split_at_text / new_title，split 不看 keep_id，上面那条成功
    路径上换不换空串记进去的都一样。split 时 split_at_text 写空串，回话要和不填一字不差。"""
    arguments = {"action": "split", "ids": [target], "new_title": "下半", "rationale": "规划要用"}
    blank = _dispatch(seeded, monkeypatch, f"blank-split-{name}", [(name, {**arguments, "split_at_text": ""})]).returns["call-0"]
    missing = _dispatch(seeded, monkeypatch, f"missing-split-{name}", [(name, arguments)]).returns["call-0"]

    assert blank == missing
    assert blank["error"] == "invalid_target" and "split_at_text" in blank["message"]
    assert list_items(seeded) == []


def _k1() -> dict[str, Any]:
    return next(card for card in sample_seed()["concepts"] if card["id"] == "k1")


def test_read_card_at_now_reads_the_version_written_for_this_moment(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # 沈砚（k1）在 t3 写过一版；此刻是 t4。
    k1 = _k1()
    round_ = _dispatch(seeded, monkeypatch, "read-now", [
        ("read_card", {"id": "k1", "at": "now"}),
        ("read_card", {"id": "k1", "at": "t4"}),
        ("read_card", {"id": "k1", "at": "origin"}),
    ], now_time_id="t4")
    now, explicit, origin = (round_.returns[f"call-{index}"] for index in range(3))

    assert now["text"] == k1["snapshots"]["t3"] != k1["description"]
    assert now["written_at"]["id"] == "t3"
    assert {key: now[key] for key in ("text", "written_at", "now", "state")} == {key: explicit[key] for key in ("text", "written_at", "now", "state")}
    assert now["now"]["id"] == "t4"
    # "origin" 读初始那一版，回包说的是「初始」，不是「⚠ 查不到这个时间点」。读的那一刻在 at，now 照旧是真的此刻（单子 order-be-no-spoilers；
    # ~~now 报成读的那一刻~~）。
    assert origin["text"] == k1["description"]
    assert origin["at"] == {"id": "origin", "title": "初始", "order": 0}
    assert origin["now"] == {"id": "t4", "title": "南市火后", "order": 5}


def test_read_card_at_now_without_a_moment_reads_the_initial_version(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    round_ = _dispatch(seeded, monkeypatch, "read-now-unset", [("read_card", {"id": "k1", "at": "now"})], now_time_id=None)

    result = round_.returns["call-0"]
    assert result["text"] == _k1()["description"]
    assert result["now"] == {"id": "origin", "title": "初始", "order": 0}
