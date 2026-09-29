from __future__ import annotations

import json
from pathlib import Path
from typing import Any, cast

import pytest

from backend.change_transform import TransformSkip, transform

CASES = json.loads((Path(__file__).parents[2] / "contracts" / "change-transform-cases.json").read_text(encoding="utf-8"))[
    "cases"
]


@pytest.mark.parametrize("case", CASES, ids=[case["id"] for case in CASES])
def test_change_transform_matches_shared_contract(case: dict[str, object]) -> None:
    result = transform(
        cast(str, case["kind"]), cast(dict[str, Any], case["target"]),
        cast(dict[str, Any], case["payload"]), cast(str, case["current"]),
    )
    expected = case["expected"]
    if isinstance(expected, dict):
        assert isinstance(result, TransformSkip)
        assert result.reason == expected["skip"]
    else:
        assert result == expected
