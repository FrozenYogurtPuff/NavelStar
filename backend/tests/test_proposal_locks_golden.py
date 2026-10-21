"""锁定（作者 10-21）：一条提议动到锁着的东西回哪一句——和前端同一份对拍用例（`contracts/proposal-locks-golden.json`）。

后端 `proposal_lock_message`（`PROPOSAL_TOUCHES` 那张表）和前端 `frontend/src/lockTouches.ts` 的 `proposalLock` 各算一遍，逐条比 `message`
（None = 放行）；`tree` 那一段钉层级（登记的先后、名字、上一级），「头一样」是哪一样看子孙的先后。新加一类提议进了表、合同里没有它的用例就红。
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from backend.locks import (
    PROPOSAL_TOUCHES,
    LockTree,
    item_lock_message,
    lock_json,
    proposal_lock_message,
)

ROOT = Path(__file__).resolve().parents[2]
GOLDEN: dict[str, Any] = json.loads((ROOT / "contracts" / "proposal-locks-golden.json").read_text(encoding="utf-8"))
WORK: dict[str, Any] = GOLDEN["work"]
CASES: list[dict[str, Any]] = GOLDEN["cases"]


def test_the_golden_kinds_are_exactly_the_backend_table() -> None:
    kinds = GOLDEN["kinds"]
    assert len(kinds) == len(set(kinds))
    assert set(kinds) == set(PROPOSAL_TOUCHES)


def test_every_kind_in_the_table_has_at_least_one_case() -> None:
    """新加一类提议进了 `PROPOSAL_TOUCHES`，合同里没有它的用例就红（前端那一份照同一份合同对拍）。"""
    assert sorted(set(PROPOSAL_TOUCHES) - {case["kind"] for case in CASES}) == []


def test_the_cases_have_distinct_names_and_both_outcomes() -> None:
    names = [case["name"] for case in CASES]
    assert len(names) == len(set(names))
    assert any(case["message"] is None for case in CASES)
    assert any(case["message"] is not None for case in CASES)


@pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])
def test_the_message_matches_the_shared_golden(case: dict[str, Any]) -> None:
    work = {**WORK, "locks": case["locks"]}
    assert proposal_lock_message(work, case["kind"], case["target"], case["payload"]) == case["message"]
    item = {"kind": case["kind"], "target": case["target"], "payload": case["payload"]}
    assert item_lock_message(work, item) == case["message"]


def test_the_lock_tree_matches_the_shared_golden() -> None:
    """登记的先后、名字、上一级（子项的先后跟着登记的先后走）：前端 `LockTree` 断的是同一段。"""
    tree = LockTree(WORK)
    rows: list[dict[str, Any]] = []
    for ref, name in tree.names.items():
        parent = tree.parent.get(ref)
        rows.append({**lock_json(ref), "name": name, "parent": None if parent is None else lock_json(parent)})
    assert rows == GOLDEN["tree"]
