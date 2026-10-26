"""What the model is shown for each tool: every parameter explained, every choice listed.

2026-09-24, author: 「工具的参数说明也不详细」「有的说明是写给程序员看的：比如正文工具那句
『落库 target 继续使用旧字段名』，对 AI 没有任何帮助」。At main 601eadd none of the 109
parameters carried a description and no action listed its values. The schema checked here
is the one pydantic-ai sends: the registered tools' own JSON schema.
"""
from __future__ import annotations

from typing import Any

from backend import agent as agent_module
from backend.tests.test_propose_action_errors import LEGAL

# Phrases that talk about storage or code history instead of what the model should do.
FOR_PROGRAMMERS = ("落库", "旧字段", "target", "兼容", "合同", "落表", "记录到本轮", "反查", "独立于", "story line", "chapter ID")

OTHER_CHOICES: dict[tuple[str, str], set[str]] = {
    # ~~semantic~~：第 2f 步删了按意思找，mode 只剩 keyword（可以不填）。
    ("search_manuscript", "mode"): {"keyword"},
    ("propose_outline", "scope"): {"chapter", "volume"},
}
INCLUDE = {"current", "versions", "appearances", "aliases_terms"}


def _tools() -> dict[str, Any]:
    agent_module._agent = None
    return dict(agent_module._get_agent()._function_toolset.tools)


def _properties(tool: Any) -> dict[str, dict[str, Any]]:
    return dict(tool.function_schema.json_schema.get("properties", {}))


def _choices(schema: dict[str, Any]) -> set[str] | None:
    """The enum a parameter offers, wherever pydantic put it (plain or inside anyOf)."""
    for candidate in [schema, *schema.get("anyOf", [])]:
        if "enum" in candidate:
            return set(candidate["enum"])
    return None


def test_every_parameter_of_every_tool_has_a_description() -> None:
    tools = _tools()
    parameters = [(name, param, schema) for name, tool in tools.items() for param, schema in _properties(tool).items()]
    missing = [f"{name}.{param}" for name, param, schema in parameters if not str(schema.get("description", "")).strip()]

    assert len(parameters) >= 109
    assert missing == []


def test_every_action_offers_exactly_its_legal_values() -> None:
    tools = _tools()
    with_action = {name for name, tool in tools.items() if "action" in _properties(tool)}
    assert with_action == set(LEGAL)
    for name in with_action:
        assert _choices(_properties(tools[name])["action"]) == set(LEGAL[name]), name
    for (name, param), expected in OTHER_CHOICES.items():
        assert _choices(_properties(tools[name])[param]) == expected, f"{name}.{param}"
    include = _properties(tools["read_card"])["include"]
    items = next(candidate["items"] for candidate in [include, *include.get("anyOf", [])] if "items" in candidate)
    assert set(items["enum"]) == INCLUDE


def test_an_invalid_action_still_reaches_the_tool_instead_of_a_validation_retry() -> None:
    """The enum is advertised, not enforced by pydantic: a schema-validation failure spends a
    reply on a bare retry prompt, one more than `agent.TOOL_RETRIES` in a row ends the whole answer,
    and none of them reach the tool, which is what lists every legal action and records the call."""
    tool = _tools()["propose_chapter"]
    validated = tool.function_schema.validator.validate_python({
        "action": "edit_outline", "id": None, "volume_id": None, "after_id": None,
        "title": None, "text": None, "outline": None, "rationale": "r",
    })
    assert validated["action"] == "edit_outline"


def test_descriptions_speak_to_the_model_not_to_programmers() -> None:
    offenders = []
    for name, tool in _tools().items():
        texts = [tool.description, *(str(schema.get("description", "")) for schema in _properties(tool).values())]
        offenders += [f"{name}: {phrase}" for text in texts for phrase in FOR_PROGRAMMERS if phrase in text]
    assert offenders == []
