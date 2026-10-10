"""删计划节点（单子 fe-deferred-batch 第 2 条）：提议那一刻核目标在不在。

~~直接 `_append_structural`~~：删一个书里没有的节点也「已记入清单」，作者那边是一张点不动的卡；指到这一轮刚提议的新节点也照收。
现在：书里没有的说清（先用 read_plan_node / list_story_lines 查），这一轮待定的新节点照旧走 `_raise_if_pending` 那句；清单里一条不留。
提议全走 `agent.dispatch` 真入口（同 `test_pending_plan_layers.py`）。
"""
from __future__ import annotations

from pathlib import Path

import pytest

from backend.change_set import list_items

from .test_pending_plan_layers import _ask, _new_id, _node

WHY = "这一段情节不要了"


def _remove(node_id: str) -> tuple[str, str, dict[str, str]]:
    return ("rm", "propose_plan_node", {"action": "remove", "id": node_id, "rationale": WHY})


def test_removing_a_node_not_in_the_book_is_refused(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    round_ = _ask(seeded, monkeypatch, [lambda r: [_remove("n404")]])
    assert round_.returns["rm"] == {
        "error": "invalid_target", "message": "找不到计划节点 n404：id 要填书里计划节点的 id，先用 read_plan_node / list_story_lines 查。",
    }
    assert list_items(seeded) == []


def test_removing_a_node_proposed_this_round_says_it_waits_for_adoption(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    first = _ask(seeded, monkeypatch, [lambda r: [_node("A", "旧案重提", line_id="l1")]])
    pending = _new_id(first.returns, "A")
    after = _ask(seeded, monkeypatch, [lambda r: [_remove(pending)]])
    result = after.returns["rm"]
    assert result["error"] == "invalid_target"
    assert result["message"].startswith("这个计划节点是清单第 1 条「新增计划节点：旧案重提」，作者还没采纳，书里还没有它")
    assert [item["kind"] for item in list_items(seeded)] == ["plan.node.add"]


def test_removing_a_node_in_the_book_is_still_recorded(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    round_ = _ask(seeded, monkeypatch, [lambda r: [_remove("n2")]])
    assert "error" not in round_.returns["rm"]
    assert [(item["kind"], item["target"]) for item in list_items(seeded)] == [("plan.node.remove", {"id": "n2"})]
