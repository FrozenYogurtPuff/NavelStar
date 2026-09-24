"""The model is told about 参考资料, never 资料卡.

Author 2026-09-24: 「资料卡 改名叫 参考资料，不要用卡字，以免造成误判」——a "card"
reads like a 设定卡, which changes over story time; reference material does not.
Tool names (read_material / propose_material) are identifiers and stay.
"""
from __future__ import annotations

import io
import tokenize
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

from backend import agent as agent_module
from backend.agent_tools import read_material
from backend.storage import load_work

BACKEND = Path(__file__).resolve().parents[1]
EXPLANATION = "参考资料是不随故事时间变化的写作参考；随时间变化的人物、地点、物件、势力和关系是设定卡。"


def _string_literals(path: Path) -> list[tuple[int, str]]:
    tokens = tokenize.generate_tokens(io.StringIO(path.read_text(encoding="utf-8")).readline)
    kinds = {tokenize.STRING, getattr(tokenize, "FSTRING_MIDDLE", tokenize.STRING)}
    return [(token.start[0], token.string) for token in tokens if token.type in kinds]


def test_no_backend_string_literal_says_ziliaoka() -> None:
    """口径：backend/*.py（不含 tests/）里的字符串字面量，含 docstring 与 f-string；注释不算。"""
    hits = [
        f"{path.relative_to(BACKEND.parent)}:{line}"
        for path in sorted(BACKEND.rglob("*.py")) if "tests" not in path.parts
        for line, text in _string_literals(path) if "资料卡" in text
    ]
    assert hits == []


def test_material_tools_explain_what_reference_material_is() -> None:
    agent_module._agent = None
    tools = agent_module._get_agent()._function_toolset.tools
    for name in ("read_material", "propose_material"):
        assert EXPLANATION in tools[name].description, name


def test_material_errors_and_misses_say_reference_material(seeded: Path) -> None:
    deps = agent_module.AgentDeps(
        work=load_work(seeded), now_time_id=None, focus={}, package=str(seeded),
        thread_id="wording", round_id="wording",
    )
    ctx = cast(Any, SimpleNamespace(deps=deps))
    missing = agent_module.propose_material_tool(
        ctx, action="edit", id="nope", title=None, body="新正文", use_when=None, after_id=None, rationale="r",
    )
    assert missing["message"] == "找不到参考资料「nope」"
    bad_action = agent_module.propose_material_tool(
        ctx, action="bogus", id=None, title=None, body=None, use_when=None, after_id=None, rationale="r",
    )
    assert bad_action["message"].startswith("参考资料 action 无效")
    miss = read_material(load_work(seeded), "不存在的参考", None)
    assert miss["message"] == "查不到：参考资料「不存在的参考」"
