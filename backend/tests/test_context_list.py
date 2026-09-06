from __future__ import annotations

import json
from pathlib import Path

from backend.agent_tools import read_card_versions, read_context_list
from backend.context_list import build_context_list

ROOT = Path(__file__).parents[2]
GOLDEN = json.loads((ROOT / "contracts/context-list-golden.json").read_text())


def test_context_list_golden_contract_is_not_empty() -> None:
    assert GOLDEN["cases"]


def test_context_list_matches_every_golden_case() -> None:
    for case in GOLDEN["cases"]:
        actual = build_context_list(
            GOLDEN["work"], case["focus"], case["now"], case["options"]
        )
        assert actual == case["expect"], case["id"]


def test_context_list_tool_flattens_focus_arguments() -> None:
    case = GOLDEN["cases"][0]
    actual = read_context_list(
        GOLDEN["work"],
        case["focus"]["at"]["chapterId"],
        case["focus"]["at"]["beatId"],
        case["focus"].get("selection"),
        case["now"],
    )
    assert actual == case["expect"]


def test_read_card_versions_defaults_to_changed_moments() -> None:
    result = read_card_versions(GOLDEN["work"], "沈砚")
    assert result["found"] is True
    assert [item["at"]["id"] for item in result["versions"]] == ["t3"]
    assert [item["projection"]["as_of"] for item in result["versions"]] == ["t3"]


def test_read_card_versions_honors_explicit_moments() -> None:
    result = read_card_versions(GOLDEN["work"], "沈砚", ["t1", "t3"])
    assert result["found"] is True
    assert [item["at"]["id"] for item in result["versions"]] == ["t1", "t3"]
    card = next(card for card in GOLDEN["work"]["concepts"] if card["title"] == "沈砚")
    assert result["versions"][0]["projection"]["text"] == card["description"]
    assert result["versions"][1]["projection"]["text"] == card["snapshots"]["t3"]
