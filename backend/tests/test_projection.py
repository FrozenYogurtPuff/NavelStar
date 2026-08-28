from __future__ import annotations

import json
from pathlib import Path

from backend.projection import point_rank, point_ranks, project, version_at

ROOT = Path(__file__).resolve().parents[2]
GOLDEN = json.loads((ROOT / "contracts/projection-golden.json").read_text())


def _work() -> dict:
    return {"timeNodes": GOLDEN["timeNodes"]}


def test_fixture_timeline_is_preorder_and_folders_have_no_rank() -> None:
    work = _work()
    assert point_ranks(work) == {"t7": 0, "t0": 1, "t1": 2, "t2": 3, "t3": 4, "t4": 5, "t5": 6}
    assert point_rank(work, None) < point_rank(work, "t7")
    assert point_rank(work, "sf3") < 0
    assert "sf3" not in point_ranks(work)
    assert point_rank(work, "t7") < point_rank(work, "t0")


def test_every_projection_golden_case() -> None:
    work = _work()
    for case in GOLDEN["cases"]:
        actual = project(work, GOLDEN["cards"][case["card"]], case["time"])
        assert actual == case["expected"], case["name"]


def test_narrow_range_version_at_uses_projection_range_rule() -> None:
    work = _work()
    narrow = GOLDEN["cards"]["narrow"]
    assert version_at(work, narrow, "t0") == {"text": "初始描述", "as_of": None}
    assert version_at(work, narrow, "t3") == {"text": "退场那一刻", "as_of": "t2"}
    assert narrow["snapshots"] == GOLDEN["cards"]["wide"]["snapshots"]


def test_version_golden_cases() -> None:
    work = _work()
    for case in GOLDEN["version_cases"]:
        assert version_at(work, GOLDEN["cards"][case["card"]], case["time"]) == case["expected"], case["name"]


def test_orphan_time_point_is_retained_at_end() -> None:
    work = {"timeNodes": [
        {"id": "t0", "parentId": None, "position": 0, "kind": "point"},
        {"id": "t-orphan", "parentId": "deleted-folder", "position": 0, "kind": "point"},
        {"id": "t-child", "parentId": "t-orphan", "position": 0, "kind": "point"},
    ]}
    assert list(point_ranks(work)) == ["t0", "t-orphan", "t-child"]


def test_project_never_returns_deleted_time_point_snapshot() -> None:
    work = _work()
    result = project(work, GOLDEN["cards"]["orphan"], "t5")
    assert result["state"] == "active"
    assert result["as_of"] is None
