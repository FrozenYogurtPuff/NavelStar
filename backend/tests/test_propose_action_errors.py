"""An invalid action tells the model every legal action and what each one needs.

2026-09-24, 《魔女小姐的速通手册》 round e559e028: to write chapter outlines the
model tried propose_chapter with edit / update / set_outline / edit_outline and
got 「章 action 无效」 each time, with no list of what would have worked.
propose_text_change already listed its actions; that is the shape every
action-bearing propose tool now answers with.
"""
from __future__ import annotations

import asyncio
import inspect
import re
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest

from backend import agent as agent_module
from backend.change_set import list_items
from backend.storage import load_work

# Written out here, not imported: this table is what the test holds the tools to.
LEGAL: dict[str, dict[str, set[str]]] = {
    "propose_chapter": {
        "add": {"title"}, "rename": {"id", "title"}, "move": {"id"}, "remove": {"id"},
    },
    "propose_beat": {
        "add": {"chapter_id", "title"}, "move": {"id"}, "set_range": {"id", "range_text"}, "remove": {"id"},
        # 改标题 / 颜色 / 接着写（H 单，10-15）。
        "rename": {"id", "title"}, "set_color": {"id", "color"}, "set_tail_following": {"id", "tail_following"},
    },
    "propose_plan_node": {
        "add": {"line_id", "title", "body"}, "edit_body": {"id", "body"}, "move": {"id"}, "remove": {"id"},
        # 调整大纲（作者 10-07）。
        "indent": {"id"}, "outdent": {"id"}, "relocate": {"id", "line_id"},
        "set_title": {"id", "title"}, "set_time": {"id", "time_point_id"},
        # 改字段值（C2 B 步）。
        "set_fields": {"id", "fields"},
    },
    "propose_time_point": {
        "add": {"title"}, "move": {"id"}, "edit": {"id", "title", "description"}, "remove": {"id"},
        # 新建分组 / 解散分组（H 单，10-15）。
        "add_folder": {"title"}, "dissolve": {"id"},
    },
    "propose_card": {
        "add": {"title", "card_type"}, "set_description": {"id", "at", "description"},
        "set_existence": {"id", "at", "exists_from", "exists_until"},
        "set_type": {"id", "card_type"},
        "set_fields": {"id", "at", "fields"},
        # E 单（10-15）：改名、别名、删卡。
        "rename": {"id", "title"}, "set_aliases": {"id", "aliases"}, "remove": {"id"},
    },
    "propose_material": {
        # edit 多一格标题，另加挪、删（H 单，10-15）。
        "add": {"title", "body", "use_when"}, "edit": {"id", "title", "body", "use_when"}, "move": {"id"}, "remove": {"id"},
    },
    "propose_relation": {
        "add": {"a_id", "b_id", "value", "card_type", "description"}, "remove": {"id"}, "set_value": {"id", "value"},
        # E 单（10-15）：改两端、方向、别名。
        "set_ends": {"id", "a_id", "b_id"}, "set_directed": {"id", "directed", "a_id"}, "set_aliases": {"id", "aliases"},
    },
    "propose_text_change": {
        "insert_after": {"after_paragraph", "head", "new_text"},
        "replace_range": {"from_paragraph", "to_paragraph", "head", "new_text"},
        "delete_range": {"from_paragraph", "to_paragraph", "head"},
        "replace_exact": {"exact_text", "new_text"},
    },
    "propose_chapter_structure": {
        "split": {"ids", "split_at_text", "new_title"}, "merge": {"ids", "keep_id"},
    },
    "propose_beat_structure": {
        "split": {"ids", "split_at_text", "new_title"}, "merge": {"ids", "keep_id"},
    },
    "propose_story_line": {
        "add": {"title"}, "rename": {"id", "title"}, "move": {"id"}, "remove": {"id"},
        # 作用描述、节点模板（C2 B 步）。
        "set_template": {"id", "template"}, "set_description": {"id", "description"},
    },
    "propose_volume": {
        "add": {"title"}, "rename": {"id", "title"}, "move": {"id"}, "remove": {"id"},
    },
    # 设定卡的分类（作者 10-14）。
    "propose_card_category": {
        "add": {"kind", "name"}, "rename": {"id", "name"}, "move": {"id"}, "remove": {"id"},
        "set_description": {"id", "description"}, "set_template": {"id", "template"}, "set_fields": {"id", "fields"},
    },
    "propose_text_ref": {
        "add": {"node_id", "from_chapter_id", "to_chapter_id"},
        "update": {"node_id", "ref_id", "from_chapter_id", "to_chapter_id"},
        "remove": {"node_id", "ref_id"},
    },
    # 笔记、笔记文件夹（G 单，10-15）。
    "propose_note": {
        "add": {"body"}, "edit": {"id", "body"}, "move": {"id", "folder_id"}, "remove": {"id"},
        "add_folder": {"title"}, "rename_folder": {"id", "title"}, "move_folder": {"id", "parent_id"}, "remove_folder": {"id"},
    },
    # 写作守则（F 单，10-15）：~~只收 text~~，加了 action。适用范围（作者 10-21 使用意见第 8 条）：多一个 set_scope。
    "propose_writing_rule": {
        "add": {"text"}, "edit": {"id", "text"}, "set_enabled": {"id", "enabled"}, "set_scope": {"id", "scope"}, "remove": {"id"},
    },
    # 起草交接单（作者 10-26 再改，单子 order-be-writer-model）：写在哪那一格同 propose_text_change / propose_chapter 的 add。
    "draft_handoff": {
        "insert_after": {"chapter_id", "after_paragraph", "head"},
        "replace_range": {"chapter_id", "from_paragraph", "to_paragraph", "head"},
        "new_chapter": {"title"},
    },
}

# Every parameter left empty: the action is the only thing wrong with the call.
EMPTY: dict[str, dict[str, Any]] = {
    "propose_chapter": {"id": None, "volume_id": None, "after_id": None, "title": None, "text": None, "outline": None},
    "propose_beat": {"id": None, "chapter_id": None, "after_id": None, "title": None, "range_text": None, "color": None, "tail_following": None},
    "propose_plan_node": {"id": None, "line_id": None, "parent_id": None, "after_id": None, "title": None, "body": None},
    "propose_time_point": {"id": None, "parent_id": None, "after_id": None, "title": None, "description": None},
    "propose_card": {"id": None, "at": None, "description": None, "exists_from": None, "exists_until": None},
    "propose_material": {"id": None, "title": None, "body": None, "use_when": None, "after_id": None},
    "propose_relation": {"id": None, "a_id": None, "b_id": None, "value": None, "card_type": None, "description": None, "directed": None},
    "propose_text_change": {"chapter_id": "c1", "new_text": ""},
    "propose_chapter_structure": {"ids": [], "split_at_text": None, "new_title": None, "keep_id": None},
    "propose_beat_structure": {"ids": [], "split_at_text": None, "new_title": None, "keep_id": None},
    "propose_story_line": {"id": None, "title": None, "color": None, "after_id": None},
    "propose_volume": {"id": None, "title": None, "outline": None, "after_id": None},
    "propose_card_category": {"kind": None, "id": None, "name": None, "after_id": None, "description": None, "template": None, "fields": None},
    "propose_text_ref": {"node_id": None, "ref_id": None, "from_chapter_id": None, "from_beat_id": None, "to_chapter_id": None, "to_beat_id": None, "time_point_id": None},
    "propose_note": {"id": None, "body": None, "folder_id": None, "title": None, "parent_id": None},
    "propose_writing_rule": {"id": None, "text": None, "enabled": None, "scope": None},
    # 起草交接单（作者 10-26 再改）：写在哪那一格认不出，先说这一句（交接笔记、goal 空着都还没轮到查）。
    "draft_handoff": {"chapter_id": None, "goal": "", "notes": {"approach": "", "details": []}},
}


def _ctx(seeded: Path, thread: str) -> Any:
    deps = agent_module.AgentDeps(
        work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded),
        thread_id=thread, round_id=thread,
    )
    return cast(Any, SimpleNamespace(deps=deps))


def _mentions(text: str, parameter: str) -> bool:
    # Whole parameter names only: `id` must not be found inside `chapter_id`.
    return re.search(rf"(?<![A-Za-z_]){re.escape(parameter)}(?![A-Za-z_])", text) is not None


def _listed_actions(message: str) -> dict[str, str]:
    return dict(re.findall(r"([a-z_]+)（([^（）]*)）", message))


@pytest.mark.parametrize("tool", sorted(LEGAL))
@pytest.mark.parametrize("action", ["edit_outline", "set_outline"])
def test_invalid_action_lists_every_legal_action_with_its_parameters(
    seeded: Path, tool: str, action: str,
) -> None:
    ctx = _ctx(seeded, f"bad-action-{tool}")
    result = getattr(agent_module, f"{tool}_tool")(ctx, action=action, rationale="r", **EMPTY[tool])
    if inspect.iscoroutine(result):  # 万一登记的是 async 的工具
        result = asyncio.run(result)

    assert result["error"] == "invalid_target"
    message = result["message"]
    assert f"「{action}」" in message
    listed = _listed_actions(message)
    assert set(listed) == set(LEGAL[tool]), message
    for legal_action, parameters in LEGAL[tool].items():
        missing = {name for name in parameters if not _mentions(listed[legal_action], name)}
        assert not missing, f"{tool} {legal_action} 没说要填 {missing}：{message}"
    assert list_items(seeded) == []
    assert ctx.deps.tool_calls[-1]["name"] == tool


@pytest.mark.parametrize("tool", sorted(LEGAL))
def test_registered_description_names_every_legal_action(tool: str) -> None:
    agent_module._agent = None
    description = agent_module._get_agent()._function_toolset.tools[tool].description
    for legal_action, parameters in LEGAL[tool].items():
        assert _mentions(description, legal_action), f"{tool} 的说明里没有 {legal_action}"
        for name in parameters:
            assert _mentions(description, name), f"{tool} 的说明里没有 {name}"


def test_card_checks_the_action_before_asking_for_id(seeded: Path) -> None:
    # Before: an unknown action with no id was answered 「卡片操作必须提供 id」.
    result = agent_module.propose_card_tool(
        _ctx(seeded, "card-order"), "edit", id=None, at=None, description="新描述", exists_from=None, exists_until=None, rationale="r",
    )
    assert "「edit」" in result["message"]
    assert set(_listed_actions(result["message"])) == set(LEGAL["propose_card"])


@pytest.mark.parametrize("field", ["outline", "text"])
@pytest.mark.parametrize("action", ["rename", "move", "remove"])
def test_chapter_text_and_outline_are_add_only(seeded: Path, field: str, action: str) -> None:
    # Before: rename + outline without title was answered 「改名章节必须提供 title」,
    # which sent the model after a title it never meant to change.
    arguments: dict[str, Any] = {**EMPTY["propose_chapter"], "id": "c1", field: "新写的内容"}
    result = agent_module.propose_chapter_tool(
        _ctx(seeded, f"add-only-{action}-{field}"), action=action, rationale="r", **arguments,
    )
    assert result["error"] == "invalid_target"
    assert f"{field} 只在 add" in result["message"]
    assert list_items(seeded) == []


def test_empty_text_and_outline_on_other_actions_are_not_an_error(seeded: Path) -> None:
    # Models fill every nullable slot; an empty string is "not given", not a request.
    arguments = {**EMPTY["propose_chapter"], "id": "c1", "title": "新名", "text": "", "outline": ""}
    result = agent_module.propose_chapter_tool(
        _ctx(seeded, "empty-slots"), action="rename", rationale="r", **arguments,
    )
    assert "error" not in result, result
    assert result["item"]["kind"] == "chapter.rename"
