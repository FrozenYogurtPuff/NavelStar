"""内置技能「本章收尾」（单子 WRAPUP，作者 12-22「全部修改。」清单第 22 条：「AI 一次提出章纲回填、设定卡更新、该新建的卡，仍由你逐条点。」）。

- 技能本身在 ``backend/builtin_skills/本章收尾``，读得出、开着；名字 + 说明合起来不超过 120 字（技能清单每一轮都发给模型）。
- 技能正文点名的每个工具都登记着；**三种 AI 模式下都真给模型**——允许修改·复核、允许修改·连贯、全自动那一轮。只读锁定那一档只给读的那几个，
  提议的一个都不给（技能里写了只读锁定时只说不提）。名单从技能正文里抠、从登记处和真跑一轮时模型收到的清单里比，不手抄。
- 「内置技能总览」里有这一项的分工。
"""

from __future__ import annotations

import re
from pathlib import Path
from typing import Any

import pytest
from pydantic_ai.messages import ModelRequest
from pydantic_ai.models.function import FunctionModel

import backend.agent as agent_module
from backend.collab import ROUND_MODES, set_ai_mode
from backend.context_length import estimate_tokens
from backend.skills import (
    builtin_skills_root,
    forced_skills,
    read_skill,
    scan_file_skills,
    skills_prompt_section,
)

from .conftest import run_agui_dispatch

SKILL = "本章收尾"
LIMIT = 120
# 技能正文里写工具名的样子：反引号里、照登记处的写法。只认这几个前缀，`outline`、`time` 这类回包格子不算工具。
TOOL_SHAPE = re.compile(r"`((?:propose|read|list|lookup)_[a-z_]+)`")


@pytest.fixture
def repo_skills(monkeypatch: pytest.MonkeyPatch) -> None:
    """读仓库里那一份内置技能（conftest 缺省把它指到一个空的临时目录）。"""
    monkeypatch.delenv("NAVELSTAR_BUILTIN_SKILLS")


def _registered() -> set[str]:
    return set(agent_module._get_agent()._function_toolset.tools)


def _named_tools() -> set[str]:
    body = (builtin_skills_root() / SKILL / "SKILL.md").read_text(encoding="utf-8")
    return set(TOOL_SHAPE.findall(body))


def test_the_skill_is_a_usable_builtin_and_its_listing_line_stays_short(repo_skills: None) -> None:
    [skill] = [one for one in scan_file_skills() if one.id == SKILL]
    assert (skill.source, skill.usable, skill.name) == ("builtin", True, SKILL)
    assert len(skill.name) + len(skill.description) <= LIMIT, (len(skill.name) + len(skill.description), skill.description)
    # 清单那一行照发出去的样子（「- 名字：说明」）真在「可用技能」那一段里。
    section = skills_prompt_section()
    assert section is not None and f"- {SKILL}：{skill.description}" in section
    body = read_skill(None, SKILL)
    assert body["found"] is True and "## 要提的四样" in str(body["body"])


def test_the_listing_line_costs_a_bounded_number_of_tokens(repo_skills: None) -> None:
    """技能清单每一轮都发：这一行多花多少 token（同 `context_length.estimate_tokens` 那一套估法）。报告里的数照这里。"""
    [skill] = [one for one in scan_file_skills() if one.id == SKILL]
    line = f"\n- {skill.name}：{skill.description}"
    tokens = estimate_tokens(line)
    assert 0 < tokens <= LIMIT, tokens


def test_every_tool_the_skill_names_is_registered_and_covers_the_four_jobs(repo_skills: None) -> None:
    named = _named_tools()
    assert named, "技能正文里一个工具名都没抠出来：TOOL_SHAPE 对不上写法了"
    assert named - _registered() == set(), f"技能里点名了没登记的工具：{sorted(named - _registered())}"
    # 四样各有一个提议工具：章纲、设定卡（概念卡 + 关系卡）、故事计划（对应正文 + 时间点）。
    assert {"propose_outline", "propose_card", "propose_relation", "propose_text_ref", "propose_time_point"} <= named
    # 单子「不要做」：不改正文、不划节拍——技能里不点这两类工具。
    assert {"propose_text_change", "propose_beat", "propose_beat_structure"} & named == set()


def test_the_overview_names_the_skill_and_what_it_leaves_to_others(repo_skills: None) -> None:
    body = str(read_skill(None, "内置技能总览")["body"])
    [row] = [line for line in body.splitlines() if f"| {SKILL}" in line]
    assert "这章写完了" in row and "不改正文" in row and "不划节拍" in row


def _offered(package: Path, monkeypatch: pytest.MonkeyPatch, thread_id: str, forwarded: dict[str, Any]) -> dict[str, Any]:
    """真走一轮 `/agent/chat`（产品的 dispatch），交回模型那一侧收到的工具名单和这一轮那一段（同 `test_global_lock._round`）。"""
    seen: dict[str, Any] = {}

    async def stream_function(messages: list[Any], info: Any):
        seen["tools"] = {tool.name for tool in info.function_tools}
        latest = next((message for message in reversed(messages) if isinstance(message, ModelRequest)), None)
        seen["instructions"] = (latest.instructions or "") if latest is not None else ""
        yield "看过了。"

    monkeypatch.setattr(agent_module, "configured_model", lambda *_args, **_kwargs: FunctionModel(stream_function=stream_function))
    status, body = run_agui_dispatch(package, thread_id, f"run-{thread_id}", "这一章写完了，帮我收尾。", forwarded=forwarded)
    assert status == 200, body[:300]
    assert "tools" in seen, f"模型那一侧没被叫到：{body[:300]}"
    return seen


@pytest.mark.parametrize("mode", ROUND_MODES)
def test_in_every_mode_the_model_gets_what_the_skill_names(
    repo_skills: None, seeded: Path, monkeypatch: pytest.MonkeyPatch, mode: str,
) -> None:
    """三种 AI 模式（复核 / 连贯 / 全自动那一轮）：技能点名的每个工具模型都拿得到；只读锁定只拿得到读的那几个、提议的一个都没有。
    这一轮点名带上「本章收尾」（`forcedSkillIds`，右键那一项备好的就是它），正文附在这一轮那一段里。"""
    forwarded: dict[str, Any] = {"forcedSkillIds": [SKILL]}
    if mode == "auto":
        forwarded["auto"] = {"runId": "auto-run-1", "step": 1}
    else:
        set_ai_mode(seeded, mode)
    seen = _offered(seeded, monkeypatch, f"wrapup-{mode}", forwarded)
    named = _named_tools()
    proposing = {name for name in named if name.startswith("propose_")}
    assert proposing, "技能里一个提议工具都没点名"
    if mode == "readonly":
        assert named - proposing <= seen["tools"], f"只读锁定时缺读工具：{sorted((named - proposing) - seen['tools'])}"
        assert proposing & seen["tools"] == set()
        assert agent_module.GLOBAL_LOCK_LINE in seen["instructions"]
    else:
        assert named <= seen["tools"], f"{mode} 模式下模型拿不到：{sorted(named - seen['tools'])}"
    assert "## 要提的四样" in seen["instructions"], "点名的技能正文没附进这一轮"


def test_forcing_the_skill_resolves_to_its_body(repo_skills: None) -> None:
    [picked] = forced_skills([SKILL])
    assert (picked.id, picked.name) == (SKILL, SKILL)
    assert picked.body == read_skill(None, SKILL)["body"]
