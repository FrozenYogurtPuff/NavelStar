from __future__ import annotations

import pytest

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


def _assert_no_snapshots(value: object) -> None:
    if isinstance(value, dict):
        assert "snapshots" not in value
        for item in value.values():
            _assert_no_snapshots(item)
    elif isinstance(value, list):
        for item in value:
            _assert_no_snapshots(item)


@pytest.mark.parametrize("shape, expected_found", [
    ("search_hit", True), ("chapter_hit", True), ("setting_hit", True),
    ("plan_hit", True), ("material_hit", True), ("search_missing", False),
    ("chapter_missing", False), ("setting_missing", False), ("plan_missing", False),
    ("material_missing", False), ("setting_ambiguous", False),
])
def test_every_return_shape_has_current_time_and_safe_missing_or_ambiguous_result(
    seeded, shape: str, expected_found: bool,
) -> None:
    work = load_work(seeded)
    results = {
        "search_hit": search_text(work, "青绫", "t3"),
        "chapter_hit": read_chapter(work, "c1", "t3"),
        "setting_hit": read_setting_card(work, "k1", "t3"),
        "plan_hit": read_plan_node(work, "n1", "t3"),
        "material_hit": read_material(work, "m1", "t3"),
        "search_missing": search_text(work, "不存在", "t3"),
        "chapter_missing": read_chapter(work, "gone", "t3"),
        "setting_missing": read_setting_card(work, "missing", "t3"),
        "plan_missing": read_plan_node(work, "missing", "t3"),
        "material_missing": read_material(work, "missing", "t3"),
        "setting_ambiguous": read_setting_card({
            "concepts": [{"id": "a", "title": "同名", "snapshots": {"t": "secret"}},
                         {"id": "b", "title": "同名"}]}, "同名", "t3"),
    }
    assert len(results) >= 11
    result = results[shape]
    assert "此刻" in result and "now_time_id" in result and "now_time_title" in result
    assert result["found"] is expected_found
    if expected_found is False:
        assert "查不到" in result.get("message", "") or result.get("ambiguous") is True
    _assert_no_snapshots(result)


def test_limits_apply_to_explicit_ranges_and_empty_half_open_range_is_valid() -> None:
    paragraphs = [f"段落{i}" for i in range(500)]
    work = {"chapters": [{"id": "long", "title": "长章", "text": "\n\n".join(paragraphs)}]}
    default = read_chapter(work, "long", "t1")
    assert len(default["paragraphs"]) == 100
    assert default["total"] == 500 and default["truncated"] is True
    whole = read_chapter(work, "long", "t1", (0, 500))
    assert len(whole["paragraphs"]) == 100
    assert whole["total"] == 500 and whole["truncated"] is True
    assert whole["paragraph_range"] == {"start": 0, "end": 100}
    tail = read_chapter(work, "long", "t1", (450, 550))
    assert tail["found"] is True and len(tail["paragraphs"]) == 50
    assert tail["paragraph_range"] == {"start": 450, "end": 500}
    empty = read_chapter(work, "long", "t1", (0, 0))
    assert empty["found"] is True and empty["paragraphs"] == []
    assert empty["paragraph_range"] == {"start": 0, "end": 0}


def test_chapter_tool_start_only_reads_to_chapter_end(seeded) -> None:
    work = {"chapters": [{"id": "short", "text": "\n\n".join(f"段落{i}" for i in range(5))}]}
    result = read_chapter(work, "short", "t1", (3, 103))
    assert result["found"] is True
    assert result["paragraphs"] == ["段落3", "段落4"]
    assert result["paragraph_range"] == {"start": 3, "end": 5}


def test_search_limit_is_bounded_and_marks_truncation() -> None:
    work = {"chapters": [{"id": "c", "text": "\n\n".join(["关键词"] * 150)}]}
    result = search_text(work, "关键词", "t1")
    assert len(result["hits"]) == 100 and result["truncated"] is True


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
    assert read_chapter(work, "c", "t2", (1, 0))["found"] is False
    assert read_chapter(work, "c", "t2", (9, 10))["found"] is False
    assert read_chapter(work, "gone", "t2")["found"] is False


def test_empty_chapter_has_no_fake_paragraph_but_whitespace_is_addressable() -> None:
    assert read_chapter({"chapters": [{"id": "c", "text": ""}]}, "c", None)["paragraphs"] == []
    whitespace = read_chapter({"chapters": [{"id": "c", "text": "\n"}]}, "c", None, (0, 1))
    assert whitespace["found"] is True
    assert whitespace["paragraphs"] == ["\n"]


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
    ambiguous = read_plan_node(
        {"nodes": [{"id": "n-a", "title": "同名"}, {"id": "n-b", "title": "同名"}]}, "同名", "t1",
    )
    assert ambiguous["ambiguous"] is True
    assert [candidate["id"] for candidate in ambiguous["candidates"]] == ["n-a", "n-b"]
    assert all(candidate["message"] == "尚未在正文中发生的安排"
               for candidate in ambiguous["candidates"])
    assert "有多条同名" in ambiguous["message"]
    assert read_plan_node(work, "n1", None)["now_time_title"] == "初始"
    assert read_plan_node(work, "missing", "t1")["found"] is False


def test_setting_card_reports_ambiguous_title_and_deleted_endpoint_label() -> None:
    work = {
        "concepts": [{"id": "a", "title": "同名"}, {"id": "b", "title": "同名"}],
        "relations": [{"id": "r", "aId": "gone", "bId": "a", "type": "关联", "directed": True,
                       "description": "", "snapshots": {}}],
    }
    ambiguous = read_setting_card(work, "同名", None)
    assert ambiguous["ambiguous"] is True
    assert [candidate["id"] for candidate in ambiguous["candidates"]] == ["a", "b"]
    deleted_endpoint = read_setting_card(work, "已失效的概念 →关联→ 同名", None)
    assert deleted_endpoint["found"] is True
    assert deleted_endpoint["title"] == "已失效的概念 →关联→ 同名"


def test_setting_card_uses_projected_snapshot_and_reports_all_states(seeded) -> None:
    work = load_work(seeded)
    card = next(item for item in work["concepts"] if item["id"] == "k1")
    card["description"] = "初始列，不能出现在此刻读取结果"
    card["snapshots"] = {"t3": "第三章覆盖列，必须返回这一份"}
    active = read_setting_card(work, "k1", "t3")
    assert active["state"] == "active"
    assert active["text"] == "第三章覆盖列，必须返回这一份"
    assert active["as_of"] == "t3"

    future = read_setting_card(work, "k5", "t1")
    assert future["state"] == "not-yet"
    assert future["message"] == "此刻尚未出现"
    assert "text" not in future

    card["existsUntil"] = "t1"
    ended = read_setting_card(work, "k1", "t3")
    assert ended["state"] == "ended"
    assert ended["message"] == "此刻已经结束"
    assert "text" not in ended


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
    ambiguous = read_material(
        {"materials": [{"id": "a", "title": "同名", "useWhen": "甲"},
                       {"id": "b", "title": "同名", "useWhen": "乙"}]}, "同名", "t1",
    )
    assert ambiguous["ambiguous"] is True
    assert "有多条同名" in ambiguous["message"]
    assert ambiguous["candidates"] == [
        {"id": "a", "title": "同名", "use_when": "甲"},
        {"id": "b", "title": "同名", "use_when": "乙"},
    ]
