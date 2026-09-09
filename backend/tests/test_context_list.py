from __future__ import annotations

import json
from pathlib import Path

from backend.agent_tools import (
    read_card_versions,
    read_chapter,
    read_context_list,
    read_material,
    read_plan_node,
    read_setting_card,
)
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
    expected = build_context_list(GOLDEN["work"], case["focus"], case["now"])

    def without_entry_ids(result: dict) -> dict:
        result = json.loads(json.dumps(result))
        for section in result["sections"]:
            for entry in section["entries"]:
                entry.pop("id", None)
        return result

    assert without_entry_ids(actual) == without_entry_ids(expected)


def test_context_list_tool_ids_are_consumable_by_read_tools() -> None:
    checked = 0
    for case in GOLDEN["cases"]:
        result = read_context_list(
            GOLDEN["work"],
            case["focus"]["at"]["chapterId"],
            case["focus"]["at"]["beatId"],
            case["focus"].get("selection"),
            case["now"],
        )
        for section in result["sections"]:
            for entry in section["entries"]:
                detail = entry.get("detail", {})
                kind = detail.get("kind")
                if kind == "card":
                    observed = read_setting_card(GOLDEN["work"], entry["id"], case["now"])
                    assert observed["found"] is True, (case["id"], entry)
                elif kind == "plan":
                    observed = read_plan_node(GOLDEN["work"], entry["id"], case["now"])
                    assert observed["found"] is True, (case["id"], entry)
                elif kind == "material":
                    observed = read_material(GOLDEN["work"], entry["id"], case["now"])
                    assert observed["found"] is True, (case["id"], entry)
                elif kind == "chapter":
                    observed = read_chapter(GOLDEN["work"], entry["id"], case["now"])
                    assert observed["found"] is True, (case["id"], entry)
                else:
                    assert "id" not in entry, (case["id"], entry)
                    continue
                checked += 1
    # 58 cards + 22 materials + 27 chapters + 11 plan nodes across the 11 golden cases.
    # If this changes, the golden contract changed and someone must notice.
    assert checked == 118


def test_outline_entries_are_available_and_carry_content() -> None:
    case = GOLDEN["cases"][0]
    result = read_context_list(
        GOLDEN["work"], case["focus"]["at"]["chapterId"],
        case["focus"]["at"]["beatId"], case["focus"].get("selection"), case["now"]
    )
    outlines = [
        entry for section in result["sections"] for entry in section["entries"]
        if entry.get("detail", {}).get("kind") == "outline"
    ]
    assert len(outlines) == 2
    assert all(entry["available"] is True for entry in outlines)
    assert {entry["detail"]["scope"] for entry in outlines} == {"volume", "chapter"}
    assert all("尚未支持" not in entry["badge"] for entry in outlines)
    assert all("id" not in entry for entry in outlines)


def test_outline_badges_use_javascript_whitespace() -> None:
    work = json.loads(json.dumps(GOLDEN["work"]))
    work["volumes"][0]["outline"] = "卷\n\u3000纲"
    work["chapters"][0]["outline"] = "章\t纲"
    result = build_context_list(
        work, {"at": {"chapterId": "c1", "beatId": None}}, None
    )
    outlines = {
        entry["detail"]["scope"]: entry
        for section in result["sections"] for entry in section["entries"]
        if entry.get("detail", {}).get("kind") == "outline"
    }
    assert outlines["volume"]["badge"] == "2 字"
    assert outlines["chapter"]["badge"] == "2 字"


def test_empty_outline_entries_are_not_available() -> None:
    case = next(
        case for case in GOLDEN["cases"]
        if case["focus"]["at"]["chapterId"] == "c8"
    )
    result = read_context_list(
        GOLDEN["work"], case["focus"]["at"]["chapterId"],
        case["focus"]["at"]["beatId"], case["focus"].get("selection"), case["now"]
    )
    outlines = [
        entry for section in result["sections"] for entry in section["entries"]
        if entry.get("detail", {}).get("kind") == "outline"
    ]
    assert len(outlines) == 2
    assert all(entry["available"] is False for entry in outlines)
    assert all(entry["included"] is False for entry in outlines)


def test_context_list_fallback_word_count_uses_javascript_whitespace() -> None:
    work = json.loads(json.dumps(GOLDEN["work"]))
    chapter = next(chapter for chapter in work["chapters"] if chapter["id"] == "c4")
    chapter["wordCount"] = 0
    chapter["text"] = "\u3000\n\t\ufeff"
    result = build_context_list(
        work,
        {"at": {"chapterId": "c4", "beatId": None}},
        None,
    )
    entry = next(
        entry for section in result["sections"] for entry in section["entries"]
        if entry["id"] == "text:c4"
    )
    assert entry["detail"]["words"] == 0
    assert entry["badge"] == "0 字"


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
