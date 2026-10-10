"""删计划节点（单子 fe-deferred-batch 第 2 条）：提议那一刻核目标在不在。

~~直接 `_append_structural`~~：删一个书里没有的节点也「已记入清单」，作者那边是一张点不动的卡；指到这一轮刚提议的新节点也照收。
现在：书里没有的说清（先用 read_plan_node / list_story_lines 查），这一轮待定的新节点照旧走 `_raise_if_pending` 那句；清单里一条不留。
提议全走 `agent.dispatch` 真入口（同 `test_pending_plan_layers.py`）。
"""
from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from backend.change_set import list_items

from .test_pending_plan_layers import Call, _ask, _new_id, _node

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


# ---- 读的工具标待删除（单子 fe-deferred-batch 第 1 条，照时间轴的形状） ----
# ~~和平常一模一样~~：有待定 `plan.node.remove` 的节点，read_plan_node / list_story_lines 读回来什么都不标，只有 `view.applied` 里
# 一行「已叠加第 N 条提议」，不说删的是哪个。样例书 l1 上：n1 沈砚入巡夜司 → n2 名册第三十七行 → n7 墨点是谁点的；n3 → n4；n6。

MARKS = ("pending_removal", "removal_list_position")


def _strip(value: Any) -> Any:
    """拿掉那两格（一层层往里拿）：拿掉之后要和没提这一条时逐字一样。"""
    if isinstance(value, dict):
        return {key: _strip(item) for key, item in value.items() if key not in MARKS}
    if isinstance(value, list):
        return [_strip(item) for item in value]
    return value


def _reads(package: Path, monkeypatch: pytest.MonkeyPatch, thread: str, before: list[Call]) -> Any:
    steps: list[Callable[[dict[str, Any]], list[Call]]] = []
    if before:
        steps.append(lambda r: before)
    steps.append(lambda r: [("lines", "list_story_lines", {})] + [(f"read_{n}", "read_plan_node", {"title_or_id": n})
                                                                   for n in ("n1", "n2", "n7", "n3", "n4")])
    return _ask(package, monkeypatch, steps, thread=thread)


def test_a_pending_removal_is_marked_on_the_node_and_everything_below_it(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    plain = _reads(seeded, monkeypatch, "before", [])
    after = _reads(seeded, monkeypatch, "after", [_remove("n1")])
    number = list_items(seeded)[0]["position"] + 1

    # list_story_lines：最上层那一格，n1 标着；n3、n6 不标。计数照旧。
    l1 = next(line for line in after.returns["lines"]["lines"] if line["id"] == "l1")
    assert [(node["id"], node.get("pending_removal"), node.get("removal_list_position")) for node in l1["top_nodes"]] == [
        ("n1", True, number), ("n3", None, None), ("n6", None, None)]
    assert _strip(after.returns["lines"]["lines"]) == plain.returns["lines"]["lines"]

    # read_plan_node：它自己、它下面的（连同 n2 底下的 n7）都标；兄弟那一棵不标。
    reads = {name: after.returns[f"read_{name}"] for name in ("n1", "n2", "n7", "n3", "n4")}
    assert {name: (read.get("pending_removal"), read.get("removal_list_position")) for name, read in reads.items()} == {
        "n1": (True, number), "n2": (True, number), "n7": (True, number), "n3": (None, None), "n4": (None, None)}
    assert [(child["id"], child["pending_removal"]) for child in reads["n1"]["children"]] == [("n2", True)]
    assert reads["n7"]["parent"]["pending_removal"] is True
    # 两种说法：它自己要删 / 所在的上级要删；后半句是原来那一句。
    self_says = f"这是清单第 {number} 条提议要删掉的计划节点（连同它下面的节点），作者还没采纳（待删除）：它现在还在书里；"
    above_says = (f"它所在的上级「沈砚入巡夜司」是清单第 {number} 条提议要删掉的（连同下面的节点一起删），作者还没采纳（待删除）："
                  "它现在还在书里；")
    assert reads["n1"]["message"] == self_says + plain.returns["read_n1"]["message"]
    for name in ("n2", "n7"):
        assert reads[name]["message"] == above_says + plain.returns[f"read_{name}"]["message"]
    assert reads["n3"]["message"] == plain.returns["read_n3"]["message"]
    # 拿掉那两格（和那一句），回包和没提这一条时逐字一样（view 说的是这条对话叠了哪几条，本来就跟着清单变）。
    for name, read in reads.items():
        assert {key: value for key, value in _strip(read).items() if key not in ("message", "view")} == {
            key: value for key, value in plain.returns[f"read_{name}"].items() if key not in ("message", "view")}
    # 不复用待定新添那两格。
    assert all("pending" not in read and "list_position" not in read for read in reads.values())


def test_a_node_moved_under_it_this_round_is_marked_too(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """同一轮里先提把 n4 挪到 n2 底下、再提删 n1：叠出来 n4 在 n1 那棵子树里，跟着 n1 的号标待删除。"""
    after = _reads(seeded, monkeypatch, "moved", [
        ("mv", "propose_plan_node", {"action": "relocate", "id": "n4", "line_id": "l1", "parent_id": "n2", "after_id": "n7",
                                     "rationale": WHY}),
    ])
    assert "error" not in after.returns["mv"]
    after = _reads(seeded, monkeypatch, "moved", [_remove("n1")])
    numbers = {item["kind"]: item["position"] + 1 for item in list_items(seeded)}
    n4 = after.returns["read_n4"]
    assert n4["parent"]["id"] == "n2"
    assert (n4["pending_removal"], n4["removal_list_position"]) == (True, numbers["plan.node.remove"])
