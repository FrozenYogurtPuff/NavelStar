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
    assert result["now_time_title"] == "青绫抵司"
    assert result["hits"]
    assert "snapshots" not in result


def test_search_text_explicitly_reports_missing() -> None:
    result = search_text({"chapters": []}, "不存在", "t1")
    assert result["found"] is False
    assert "查不到" in result["message"]
    assert result["now_time_id"] == "t1"
    assert result["now_time_title"] == "未知时点"


def test_read_chapter_supports_frontend_paragraph_ranges_and_missing() -> None:
    work = {"chapters": [{"id": "c", "title": "章", "text": "\n\n第一段\n\n第二段"}]}
    result = read_chapter(work, "c", "t2", (0, 1))
    assert result["paragraphs"] == ["第一段"]
    assert result["now_time_id"] == "t2"
    assert result["now_time_title"] == "未知时点"
    assert result["total"] == 2
    assert read_chapter(work, "c", "t2", (-1, 1))["found"] is False
    assert read_chapter(work, "c", "t2", (2, 1))["found"] is False
    assert read_chapter(work, "c", "t2", (9, 10))["found"] is False
    assert read_chapter(work, "gone", "t2")["found"] is False


def test_empty_chapter_has_no_fake_paragraph() -> None:
    assert read_chapter({"chapters": [{"id": "c", "text": ""}]}, "c", None)["paragraphs"] == []


def test_setting_card_projects_and_hides_not_yet_text(seeded) -> None:
    work = load_work(seeded)
    result = read_setting_card(work, "k5", "t1")
    assert result["state"] == "not-yet"
    assert result["message"] == "此刻尚未出现"
    assert result["now_time_title"] == "入司夜"
    assert "text" not in result
    relation = read_setting_card(work, "沈砚 →怀疑→ 程录事", "t5")
    assert relation["found"] is True
    assert relation["title"] == "沈砚 →怀疑→ 程录事"
    next(relation for relation in work["relations"] if relation["id"] == "rel2")["directed"] = False
    undirected = read_setting_card(work, "沈砚 —隶属— 巡夜司", "t5")
    assert undirected["found"] is True
    assert undirected["title"] == "沈砚 —隶属— 巡夜司"
    assert "snapshots" not in relation
    assert read_setting_card(work, "no-card", "t1")["found"] is False


def test_plan_node_is_marked_as_future_arrangement(seeded) -> None:
    work = load_work(seeded)
    result = read_plan_node(work, "n1", "t1")
    assert result["message"] == "尚未在正文中发生的安排"
    assert result["now_time_title"] == "入司夜"
    assert read_plan_node(work, "青绫", "t1")["found"] is False
    assert read_plan_node(work, "n1", None)["now_time_title"] == "初始"
    assert read_plan_node(work, "missing", "t1")["found"] is False


def test_setting_card_ended_does_not_leak_text(seeded) -> None:
    work = load_work(seeded)
    card = next(item for item in work["concepts"] if item["id"] == "k1")
    card["existsUntil"] = "t1"
    card["snapshots"] = {"t1": "不应泄露"}
    result = read_setting_card(work, "k1", "t3")
    assert result["state"] == "ended"
    assert "text" not in result
    assert result["now_time_title"] == "青绫抵司"


def test_material_returns_body_use_when_and_missing(seeded) -> None:
    work = load_work(seeded)
    result = read_material(work, "m1", "t1")
    assert result["found"] is True
    assert result["use_when"]
    assert result["now_time_title"] == "入司夜"
    assert read_material(work, "missing", "t1")["found"] is False
    assert read_material({"materials": [{"id": "a", "title": "同名"}, {"id": "b", "title": "同名"}]}, "同名", "t1")["found"] is False
