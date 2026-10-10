from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from backend.projection import field_values_at, point_rank, point_ranks, project, version_at

ROOT = Path(__file__).resolve().parents[2]
GOLDEN = json.loads((ROOT / "contracts/projection-golden.json").read_text(encoding="utf-8"))


def _work() -> dict[str, Any]:
    return {"timeNodes": GOLDEN["timeNodes"]}


def test_fixture_timeline_is_preorder_and_folders_have_no_rank() -> None:
    work = _work()
    assert point_ranks(work) == {"t7": 0, "t0": 1, "t1": 2, "t2": 3, "t3": 4, "t4": 5, "t5": 6}
    assert point_rank(work, None) < point_rank(work, "t7")
    assert point_rank(work, "sf3") < 0
    assert "sf3" not in point_ranks(work)
    assert point_rank(work, "t7") < point_rank(work, "t0")


def test_golden_contract_has_cases_for_both_projection_shapes() -> None:
    assert len(GOLDEN["cases"]) >= 19
    assert len(GOLDEN["version_cases"]) >= 2


def test_every_projection_golden_case() -> None:
    work = _work()
    for case in GOLDEN["cases"]:
        actual = project(work, GOLDEN["cards"][case["card"]], case["time"])
        assert actual == case["expected"], case["name"]


def test_every_version_golden_case() -> None:
    work = _work()
    for case in GOLDEN["version_cases"]:
        actual = version_at(work, GOLDEN["cards"][case["card"]], case["time"])
        assert actual == case["expected"], case["name"]


def test_every_field_value_golden_case() -> None:
    """卡上的字段值（C2）：每个字段各自按那一刻取最近一次，同描述快照一套判法（`latest_version_key`）。前端 `model.test.ts` 读同一份。"""
    work = _work()
    assert len(GOLDEN["field_cases"]) >= 8
    for case in GOLDEN["field_cases"]:
        actual = field_values_at(work, GOLDEN["field_cards"][case["card"]], GOLDEN["field_defs"], case["time"])
        assert actual == case["expected"], case["name"]


def test_narrow_fixture_reuses_wide_snapshots() -> None:
    assert GOLDEN["cards"]["narrow"]["snapshots"] == GOLDEN["cards"]["wide"]["snapshots"]


def test_orphan_time_point_is_retained_and_point_children_are_not_walked() -> None:
    work = {"timeNodes": [
        {"id": "t0", "parentId": None, "position": 0, "kind": "point"},
        {"id": "tP", "parentId": None, "position": 1, "kind": "point"},
        {"id": "tQ", "parentId": None, "position": 2, "kind": "point"},
        {"id": "tC", "parentId": "tP", "position": 0, "kind": "point"},
        {"id": "t-orphan", "parentId": "deleted-folder", "position": 0, "kind": "point"},
    ]}
    assert list(point_ranks(work)) == ["t0", "tP", "tQ", "tC", "t-orphan"]


def test_project_never_returns_deleted_time_point_snapshot() -> None:
    work = _work()
    result = project(work, GOLDEN["cards"]["orphan"], "t5")
    assert result["state"] == "active"
    assert result["as_of"] is None
