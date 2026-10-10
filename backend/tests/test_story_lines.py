"""Story lines are listable, and a book without one says so instead of blaming line_id.

2026-09-24, 《魔女小姐的速通手册》: the book has no story line and no tool could
list or create one. propose_plan_node add first asked for a line_id, then said a
chapter id was the wrong landing and to "read the story lines in the context" --
which do not exist. The model gave up and proposed a material card instead.
"""
from __future__ import annotations

from collections import Counter
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest

from backend import agent as agent_module
from backend.change_set import list_items
from backend.storage import create_package, load_work, sample_seed


def _ctx(package: Path, thread: str) -> Any:
    deps = agent_module.AgentDeps(
        work=load_work(package), now_time_id=None, focus={}, package=str(package),
        thread_id=thread, round_id=thread,
    )
    return cast(Any, SimpleNamespace(deps=deps))


@pytest.fixture
def lineless(tmp_path: Path) -> Path:
    package = tmp_path / "无线.navelstar"
    create_package(package, {**sample_seed(), "lines": [], "nodes": []})
    return package


def test_list_story_lines_gives_id_title_and_plan_node_count_in_order(seeded: Path) -> None:
    seed = sample_seed()
    counts = Counter(node["lineId"] for node in seed["nodes"])

    result = agent_module.list_story_lines_tool(_ctx(seeded, "lines"))

    expected = [
        {"id": line["id"], "title": line["title"], "plan_node_count": counts[line["id"]]}
        for line in sorted(seed["lines"], key=lambda line: line["position"])
    ]
    assert result["lines"] == expected
    assert result["total"] == len(expected) > 1
    assert any(line["plan_node_count"] > 0 for line in expected)


def test_list_story_lines_says_the_book_has_none(lineless: Path) -> None:
    ctx = _ctx(lineless, "no-lines")

    result = agent_module.list_story_lines_tool(ctx)

    assert result["lines"] == [] and result["total"] == 0
    assert "还没有故事线" in result["message"]
    # 10-09 那一轮回的是旧的一句「在计划页左边点〔新建故事线〕建一条，再让你提」，模型就停下来叫作者去点（C1 派单 1.3）。
    # 现在让它自己先提一条故事线。
    assert "propose_story_line（action=add）" in result["message"]
    assert "计划页左边点" not in result["message"]
    assert ctx.deps.tool_calls[-1]["name"] == "list_story_lines"


@pytest.mark.parametrize("line_id", [None, "c1"], ids=["no-line-id", "chapter-id-as-line"])
def test_plan_node_add_in_a_lineless_book_says_there_is_no_story_line(lineless: Path, line_id: str | None) -> None:
    result = agent_module.propose_plan_node_tool(
        _ctx(lineless, f"lineless-{line_id}"), action="add", id=None, line_id=line_id,
        parent_id=None, after_id=None, title="回收伏笔", body="第十章回收", rationale="r",
    )

    assert result["error"] == "invalid_target"
    assert "这本书还没有故事线" in result["message"]
    assert "propose_story_line（action=add）" in result["message"]
    assert "计划页左边点" not in result["message"]
    assert "line_id" not in result["message"]
    assert list_items(lineless) == []


def test_plan_node_add_with_a_chapter_id_points_at_list_story_lines(seeded: Path) -> None:
    result = agent_module.propose_plan_node_tool(
        _ctx(seeded, "chapter-as-line"), action="add", id=None, line_id="c1",
        parent_id=None, after_id=None, title="回收伏笔", body="第十章回收", rationale="r",
    )
    assert result["error"] == "invalid_target"
    assert "list_story_lines" in result["message"]
    assert list_items(seeded) == []
