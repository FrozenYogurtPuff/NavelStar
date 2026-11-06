"""作者在上下文里取消勾选的不给 AI（单子 order-be-unticked-rules，EXP-BATCH4 单 16 · I2）：后端这几处等于 `contracts/context-ticks.json`。

前端那一半（每一轮把勾着的守则 id、守则以外每一条带没带进开场发过来）照同一份认。这里拿合同里写的名字去真解析、真打 `/agent/chat`，不拿合同比合同；
三处过滤的行为在 `test_context_ticks.py`（那里的名字写死、不读合同：只动合同红在这里，只动代码两边都红）。
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic_ai.messages import ModelMessage
from pydantic_ai.models.function import AgentInfo, FunctionModel

import backend.agent as agent_module
from backend import agent_tools, skills
from backend.app import create_app
from backend.storage import load_work
from backend.writing_rules import create_writing_rule

ROOT = Path(__file__).resolve().parents[2]
CONTRACT: dict[str, Any] = json.loads((ROOT / "contracts" / "context-ticks.json").read_text(encoding="utf-8"))
RULES = CONTRACT["includedRuleIds"]
ENTRIES = CONTRACT["contextIncluded"]


def _payload(**forwarded: Any) -> dict[str, Any]:
    return {"forwardedProps": {"contextText": "", **forwarded}}


def test_the_two_cells_have_the_names_in_the_contract() -> None:
    assert CONTRACT["request"] == {**CONTRACT["request"], "path": "/agent/chat", "in": "forwardedProps"}
    assert agent_module.INCLUDED_RULE_IDS_KEY == RULES["field"]
    assert agent_module.CONTEXT_INCLUDED_KEY == ENTRIES["field"]


def test_the_ticked_rules_cell_reads_as_the_contract_says() -> None:
    """不带 = 都当勾着（None）；`[]` = 一条都没勾；带了就是那几条 id。"""
    assert agent_module._included_rule_ids(_payload()) is None
    assert agent_module._included_rule_ids(_payload(**{RULES["field"]: []})) == frozenset()
    assert agent_module._included_rule_ids(_payload(**{RULES["field"]: ["wr-1", "wr-2"]})) == frozenset({"wr-1", "wr-2"})


def test_the_entries_cell_reads_as_the_contract_says_and_leaves_rules_to_the_other_one() -> None:
    assert agent_module._context_included(_payload()) is None
    read = agent_module._context_included(_payload(**{ENTRIES["field"]: {"card:k1": False, "text:c2": True, "rule:wr-1": False}}))
    assert read == {"card:k1": False, "text:c2": True}


@pytest.mark.parametrize(("cell", "bad"), [
    ("includedRuleIds", "wr-1"), ("includedRuleIds", [1]), ("includedRuleIds", None),
    ("contextIncluded", ["card:k1"]), ("contextIncluded", {"card:k1": "no"}), ("contextIncluded", None),
], ids=["rules-string", "rules-number", "rules-null", "entries-list", "entries-string-value", "entries-null"])
def test_a_malformed_cell_refuses_the_round_with_the_field_named(seeded: Path, monkeypatch: pytest.MonkeyPatch, cell: str, bad: Any) -> None:
    """带了却不是合同说的形状：整轮 422，detail 里点名那一格（照合同里的名字发）。模型一次都不该被调。"""
    def never(_messages: list[ModelMessage], _info: AgentInfo) -> Any:
        raise AssertionError("形状不对的一轮不该调模型")

    monkeypatch.setattr(agent_module, "configured_model", lambda *_: FunctionModel(never))
    field = (RULES if cell == "includedRuleIds" else ENTRIES)["field"]
    thread = "context-ticks-contract"
    body = {"threadId": thread, "runId": "run-bad", "messages": [{"id": "m-bad", "role": "user", "content": "看看"}],
            "tools": [], "context": [], "forwardedProps": {"contextText": "", field: bad}}
    response = TestClient(create_app(seeded)).post(
        "/agent/chat", headers={"x-agent-thread-id": thread, "x-agent-focus": '{"id":"c3","kind":"chapter"}', "content-type": "application/json"},
        content=json.dumps(body, ensure_ascii=False).encode(),
    )
    assert response.status_code == 422, response.text
    assert f"forwardedProps.{field}" in response.json()["detail"]


READ = CONTRACT["readRules"]


def test_the_rule_readers_use_the_cell_the_mark_and_the_sentence_in_the_contract(seeded: Path) -> None:
    """管守则用的那两条读工具（CONTROL 11-06 定）：照合同里的格名读 read_writing_rules 每条勾没勾、照合同里那一句认 read_skill 里没勾的那一行；
    read_writing_rules 的说明和系统提示里说的就是合同里那一句。"""
    create_writing_rule(str(seeded), "勾着的这一条。", "wr-on")
    create_writing_rule(str(seeded), "没勾的这一条。", "wr-off")
    create_writing_rule(str(seeded), "停用的这一条。", "wr-dis", enabled=False)
    work = load_work(seeded)
    ticked = frozenset({"wr-on"})
    field = READ["readWritingRules"]["field"]
    listed = agent_tools.read_writing_rules(work, None, ticked)
    assert {rule["id"]: rule[field] for rule in listed["rules"]} == {"wr-on": True, "wr-off": False}
    assert [(rule["id"], rule[field]) for rule in listed["disabled"]] == [("wr-dis", False)]
    body = str(skills.read_skill(work["writingRules"], "写作守则", None, ticked)["body"]).splitlines()
    mark = READ["readSkill"]["mark"]
    assert f"wr-off · {mark}没勾的这一条。" in body and "wr-on · 勾着的这一条。" in body
    agent_module._agent = None
    agent = agent_module._get_agent()
    described = agent._function_toolset.tools["read_writing_rules"].function_schema.description
    assert READ["sentence"] in described and READ["sentence"] in "\n".join(agent._system_prompts)
