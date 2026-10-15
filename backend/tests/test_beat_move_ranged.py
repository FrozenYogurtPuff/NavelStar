"""propose_beat 的 move 只收没定范围的节拍。

作者 09-27：「章节下的节拍显示顺序调整，永远按照正文中的顺序显示」——前端按范围起点排节拍，
有范围的节拍挪了 position 界面上什么都不变：AI 提了、作者采纳了，一点效果没有。所以提的那一刻就拒，
告诉它要调先后改范围。样本书 c1 里 b1 有范围、b2 没有。
"""
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import Any

from backend import agent as agent_module
from backend.change_set import list_items
from backend.storage import load_work

RANGED_REFUSAL = "这个节拍标了正文范围，先后按它在正文里的位置排，挪动不会改变先后；要调先后，用 set_range 改它的范围。"
MOVE_ONLY_UNRANGED = "有范围的节拍按它在正文里的位置排，move 只对没定范围的节拍有用；要调有范围节拍的先后，用 set_range 改它的范围。"


def _move(package: Path, beat_id: str, after_id: str | None) -> dict[str, Any]:
    ctx: Any = SimpleNamespace(deps=agent_module.AgentDeps(
        work=load_work(package), now_time_id=None, focus={}, package=str(package), thread_id="t", round_id="r",
    ))
    return agent_module.propose_beat_tool(ctx, "move", id=beat_id, chapter_id=None, after_id=after_id, title=None, range_text=None, color=None, tail_following=None, rationale="调先后")


def test_moving_a_beat_with_a_range_is_refused_with_how_to_reorder_it(seeded: Path) -> None:
    result = _move(seeded, "b1", "b2")
    assert result["error"] == "invalid_target"
    assert result["message"] == RANGED_REFUSAL
    assert list_items(seeded) == []


def test_moving_a_beat_without_a_range_is_still_recorded(seeded: Path) -> None:
    result = _move(seeded, "b2", None)
    assert result["message"] == "已记入清单第 1 条"
    assert result["item"]["kind"] == "beat.move"
    assert result["item"]["payload"] == {"beatId": "b2", "chapterId": "c1", "afterId": None}


def test_propose_beat_says_move_is_only_for_beats_without_a_range() -> None:
    agent_module._agent = None
    tool = agent_module._get_agent()._function_toolset.tools["propose_beat"].tool_def
    properties = tool.parameters_json_schema["properties"]
    assert MOVE_ONLY_UNRANGED in properties["after_id"]["description"]
    # ~~「……remove 删掉。」~~：H 单（10-15）加了 rename / set_color / set_tail_following，接在后面；move 那一句原样。
    assert properties["action"]["description"] == (
        "要做哪一种：add 新增节拍；move 挪位置（只对没定范围的节拍）；set_range 改它覆盖的正文范围；remove 删掉；"
        "rename 改标题；set_color 改颜色；set_tail_following 开关接着写。"
    )
    assert "- move：要填 id；只对没定范围的节拍，有范围的节拍按正文位置排、挪不动，要调先后用 set_range；after_id 为空排在最前" in (
        tool.description or ""
    )
