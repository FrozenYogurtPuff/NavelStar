from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from backend.structural_change import merge

CASES = json.loads((Path(__file__).parents[2] / "contracts" / "structural-change-cases.json").read_text(encoding="utf-8"))["cases"]


@pytest.mark.parametrize("case", [c for c in CASES if c["kind"] not in {"time.point.merge", "text.replace"}], ids=lambda c: c["id"])
def test_structural_merge_matches_shared_contract(case: dict[str, Any]) -> None:
    got = merge(case["kind"], case["target"], case["payload"], case["before"])
    expected = case["expected"]
    if "skip" in expected:
        assert got == expected
    else:
        assert got == expected["merged"]


def test_structural_cross_family_cases_skip() -> None:
    for case in CASES:
        if case["kind"] in {"time.point.merge", "text.replace"}:
            assert merge(case["kind"], case["target"], case["payload"], case["before"]) == {"skip": "unrecognised"}
