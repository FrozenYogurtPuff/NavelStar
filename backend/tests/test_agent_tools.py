from __future__ import annotations

# Importing the card module registers its aggregate loader, as the application does.
from backend import cards as _cards  # noqa: F401
from backend.agent_tools import (
    read_chapter,
    read_material,
    read_plan_node,
    read_setting_card,
    search_text,
)
from backend.storage import load_work


def test_search_text_returns_hit_and_current_time(seeded) -> None:
    work = load_work(seeded)
    result = search_text(work, "青绫", "t3")
    assert result["found"] is True
    assert result["now_time_id"] == "t3"
    assert result["hits"]
    assert "snapshots" not in result


def test_search_text_explicitly_reports_missing() -> None:
    result = search_text({"chapters": []}, "不存在", "t1")
    assert result["found"] is False
    assert "查不到" in result["message"]
    assert result["now_time_id"] == "t1"


def test_read_chapter_supports_paragraph_range_and_missing() -> None:
    work = {"chapters": [{"id": "c", "title": "章", "text": "一\n\n二\n\n三"}]}
    result = read_chapter(work, "c", "t2", (1, 2))
    assert result["paragraphs"] == ["二"]
    assert read_chapter(work, "gone", "t2")["found"] is False


def test_setting_card_projects_and_hides_not_yet_text(seeded) -> None:
    work = load_work(seeded)
    result = read_setting_card(work, "k5", "t1")
    assert result["state"] == "not-yet"
    assert result["message"] == "此刻尚未出现"
    assert "text" not in result
    assert read_setting_card(work, "no-card", "t1")["found"] is False


def test_plan_node_is_marked_as_future_arrangement(seeded) -> None:
    work = load_work(seeded)
    result = read_plan_node(work, "n1", "t1")
    assert result["message"] == "尚未在正文中发生的安排"
    assert read_plan_node(work, "missing", "t1")["found"] is False


def test_material_returns_body_use_when_and_missing(seeded) -> None:
    work = load_work(seeded)
    result = read_material(work, "m1", "t1")
    assert result["found"] is True
    assert result["use_when"]
    assert read_material(work, "missing", "t1")["found"] is False
