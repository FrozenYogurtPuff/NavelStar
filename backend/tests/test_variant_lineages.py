from __future__ import annotations

import json
import re
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from backend.agent_tools import (
    propose_beat_add,
    propose_beat_merge,
    propose_beat_move,
    propose_beat_range,
    propose_beat_remove,
    propose_beat_split,
    propose_card_existence,
    propose_chapter_add,
    propose_chapter_merge,
    propose_chapter_move,
    propose_chapter_remove,
    propose_chapter_rename,
    propose_chapter_split,
    propose_description_change,
    propose_material_add,
    propose_material_edit,
    propose_plan_node_add,
    propose_plan_node_move,
    propose_plan_node_remove,
    propose_relation_add,
    propose_relation_remove,
    propose_text_change,
    propose_time_point_add,
    propose_time_point_move,
    propose_time_point_remove,
    propose_time_point_rename,
    propose_writing_rule,
)
from backend.change_set import append_item, derived_from_item, get_item, update_status

Proposal = Callable[[str, str, str, int], dict[str, Any]]


def _proposal_cases() -> dict[str, Proposal]:
    return {
        "text.replace": lambda p, t, r, v: propose_text_change(p, t, r, "c1", "巡夜", f"巡夜改{v}", "r", "t1"),
        "text.insert": lambda p, t, r, v: propose_text_change(p, t, r, "c1", "", f"新增正文{v}", "r", "t1"),
        "plan.node.body": lambda p, t, r, v: propose_description_change(p, t, r, {"type": "plan.node", "id": "n1"}, f"节点正文{v}", "r"),
        "card.description": lambda p, t, r, v: propose_description_change(p, t, r, {"kind": "concept", "id": "k1"}, f"人物说明{v}", "r", at="origin"),
        "time.point.rename": lambda p, t, r, v: propose_time_point_rename(p, t, r, "t1", f"入司夜{v}", f"说明{v}", "r"),
        "time.point.move": lambda p, t, r, v: propose_time_point_move(p, t, r, "t2", "sf2", "t1", "r"),
        "time.point.remove": lambda p, t, r, v: propose_time_point_remove(p, t, r, "t2", "r"),
        "card.existence": lambda p, t, r, v: propose_card_existence(p, t, r, "k1", "t1", "t4" if v == 1 else "t5", "r"),
        "time.point.add": lambda p, t, r, v: propose_time_point_add(p, t, r, "sf2", "t1", f"新增时刻{v}", f"说明{v}", "r"),
        "plan.node.add": lambda p, t, r, v: propose_plan_node_add(p, t, r, "l1", None, "n1", f"新增节点{v}", f"正文{v}", "r"),
        "plan.node.remove": lambda p, t, r, v: propose_plan_node_remove(p, t, r, "n2", "r"),
        "plan.node.move": lambda p, t, r, v: propose_plan_node_move(p, t, r, "n6", "n1", "r"),
        "relation.add": lambda p, t, r, v: propose_relation_add(p, t, r, "k1", "k2", f"同僚{v}", f"关系说明{v}", "r", False),
        "relation.remove": lambda p, t, r, v: propose_relation_remove(p, t, r, "rel1", "r"),
        "chapter.rename": lambda p, t, r, v: propose_chapter_rename(p, t, r, "c1", f"入司改{v}", "r"),
        "material.edit": lambda p, t, r, v: propose_material_edit(p, t, r, "m1", f"资料正文{v}", None, "r"),
        "writing.rule.add": lambda p, t, r, v: propose_writing_rule(p, t, r, f"叙述保持克制 {v}", "r"),
        "chapter.add": lambda p, t, r, v: propose_chapter_add(p, t, r, "v1", "c2", "新增章", f"正文{v}", f"章纲{v}", "r"),
        "material.add": lambda p, t, r, v: propose_material_add(p, t, r, "新增资料", f"正文{v}", f"提示{v}", "m1", "r"),
        "beat.add": lambda p, t, r, v: propose_beat_add(p, t, r, "c1", "b1", "新增节拍", None, None, bool(v - 1), "r"),
        "beat.range": lambda p, t, r, v: propose_beat_range(p, t, r, "b6", None if v == 1 else "可火光已经亮了。", "r"),
        "chapter.move": lambda p, t, r, v: propose_chapter_move(p, t, r, "c1", "v2", "c7", "r"),
        "beat.move": lambda p, t, r, v: propose_beat_move(p, t, r, "b1", "b2", "r"),
        "chapter.remove": lambda p, t, r, v: propose_chapter_remove(p, t, r, "c1", "r"),
        "beat.remove": lambda p, t, r, v: propose_beat_remove(p, t, r, "b1", "r"),
        "chapter.split": lambda p, t, r, v: propose_chapter_split(p, t, r, "c3", "信是用旧年的青绫纸封的。", f"拆出章{v}", "r"),
        "beat.split": lambda p, t, r, v: propose_beat_split(p, t, r, "b6", "「报。」", f"拆出节拍{v}", "r"),
        "chapter.merge": lambda p, t, r, v: propose_chapter_merge(p, t, r, ["c1", "c2"], "c2", "r"),
        "beat.merge": lambda p, t, r, v: propose_beat_merge(p, t, r, ["b4", "b5"], "b5", "r"),
    }


def _lineage_contract() -> dict[str, Any]:
    root = Path(__file__).parents[2]
    return json.loads((root / "contracts" / "change-kind-lineages.json").read_text())


def test_lineage_contract_exactly_matches_frontend_change_kinds() -> None:
    root = Path(__file__).parents[2]
    contract = _lineage_contract()
    source = (root / "frontend" / "src" / "changeList.ts").read_text()
    block = source.split("const CHANGE_KINDS =", 1)[1].split("export function shapeOf", 1)[0]
    frontend_kinds = set(re.findall(r'^\s+"([a-z.]+)",$', block, re.MULTILINE))
    cases = set(_proposal_cases())
    classified = set(contract["sameGroup"]) | set(contract["differentGroup"]) | set(contract["unconstructable"])

    assert contract["expectedCount"] == len(frontend_kinds) == len(cases) == 29
    assert classified == frontend_kinds == cases
    assert not (set(contract["sameGroup"]) & set(contract["differentGroup"]))
    assert contract["unconstructable"] == {}


@pytest.mark.parametrize(("kind", "propose"), _proposal_cases().items(), ids=_proposal_cases())
def test_derived_versions_have_accounted_group_and_superseding_behavior(
    seeded: Path, kind: str, propose: Proposal,
) -> None:
    thread = f"lineage-{kind}"
    first = propose(str(seeded), thread, f"{kind}-first", 1)["item"]
    with derived_from_item(first["id"]):
        second = propose(str(seeded), thread, f"{kind}-second", 2)["item"]

    assert second["kind"] == first["kind"] == kind
    assert second["derivedFromItemId"] == first["id"]
    expected_same_group = kind in _lineage_contract()["sameGroup"]
    assert (second["variantGroup"] == first["variantGroup"]) is expected_same_group

    update_status(seeded, second["id"], "adopted")
    original = get_item(seeded, first["id"])
    winner = get_item(seeded, second["id"])
    assert original is not None
    assert winner is not None
    expected_original_status = "superseded" if expected_same_group else "pending"
    assert original["status"] == expected_original_status
    assert winner["status"] == "adopted"


def test_variant_group_keeps_target_and_kind_in_its_identity(seeded: Path) -> None:
    common: dict[str, Any] = {"package": seeded, "thread_id": "group-jurisdiction", "rationale": "r", "base": {}}
    first = append_item(round_id="r1", kind="text.replace", target={"chapter_id": "c1", "anchor": "甲"}, payload={"text": "一"}, **common)
    other_target = append_item(round_id="r2", kind="text.replace", target={"chapter_id": "c1", "anchor": "乙"}, payload={"text": "二"}, **common)
    other_kind = append_item(round_id="r3", kind="text.insert", target={"chapter_id": "c1", "anchor": "甲"}, payload={"text": "三"}, **common)

    assert len({first["variantGroup"], other_target["variantGroup"], other_kind["variantGroup"]}) == 3


def test_superseding_a_group_preserves_terminal_outcomes(seeded: Path) -> None:
    common: dict[str, Any] = {
        "package": seeded,
        "thread_id": "terminal-outcomes",
        "kind": "text.replace",
        "target": {"chapter_id": "c1", "anchor": "甲"},
        "rationale": "r",
        "base": {},
    }
    adopted = append_item(round_id="r1", payload={"text": "一"}, **common)
    update_status(seeded, adopted["id"], "adopted")
    rejected = append_item(round_id="r2", payload={"text": "二"}, **common)
    update_status(seeded, rejected["id"], "rejected")
    winner = append_item(round_id="r3", payload={"text": "三"}, **common)

    update_status(seeded, winner["id"], "adopted")

    final_adopted = get_item(seeded, adopted["id"])
    final_rejected = get_item(seeded, rejected["id"])
    final_winner = get_item(seeded, winner["id"])
    assert final_adopted is not None
    assert final_rejected is not None
    assert final_winner is not None
    assert final_adopted["status"] == "adopted"
    assert final_rejected["status"] == "rejected"
    assert final_winner["status"] == "adopted"
