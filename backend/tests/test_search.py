from __future__ import annotations

import json
from pathlib import Path

from fastapi.testclient import TestClient

from backend.app import create_app
from backend.search import search_work
from backend.storage import create_package

ROOT = Path(__file__).resolve().parents[2]
GOLDEN = json.loads((ROOT / "contracts/search-golden.json").read_text(encoding="utf-8"))


def test_search_matches_golden_case_exactly() -> None:
    case = GOLDEN
    assert search_work(case["work"], case["query"], case["limit"]) == case["expect"]


def test_search_finds_snapshot_only_text_in_story_order() -> None:
    case = GOLDEN
    result = search_work(case["work"], "已熄", 50)
    # `match` 是这一次中的字（「已熄」），golden 那一份是「星火」那一次的：比的时候不看它。
    expected = [hit for hit in case["expect"]["hits"] if hit["field"] == "snapshot" and hit["timePointId"] == "a-time" and hit["id"] == "ca"]
    assert [{**hit, "match": None} for hit in result["hits"]] == [{**hit, "match": None} for hit in expected]
    assert result["hits"][0]["match"] == "已熄"
    assert result["hits"][0]["timePointId"] == "a-time"


def test_search_counts_repeated_keyword_in_one_field() -> None:
    case = GOLDEN
    hit = next(hit for hit in search_work(case["work"], "星火")["hits"] if hit["field"] == "text")
    assert hit["count"] == 2


def test_search_truncates_each_kind_after_limit_and_says_how_many_are_left() -> None:
    """`limit` 是每一类最多几条（FINDWRITE 第 1 节；~~整次一共 3 条，3 条全是章~~）：章 9 条只列 3 条、说还差 6 条，后面的卷、节点、卡照样列出来。"""
    case = GOLDEN
    result = search_work(case["work"], "星火", 3)
    assert result["truncated"] is True
    assert result["groups"] == [
        {"kind": "chapter", "count": 3, "more": 6},
        {"kind": "volume", "count": 2, "more": 0},
        {"kind": "planNode", "count": 2, "more": 0},
        {"kind": "concept", "count": 3, "more": 1},
        {"kind": "relation", "count": 3, "more": 0},
        {"kind": "material", "count": 3, "more": 0},
    ]
    full = case["expect"]["hits"]
    assert result["hits"] == [hit for kind in ["chapter", "volume", "planNode", "concept", "relation", "material"] for hit in [one for one in full if one["kind"] == kind][:3]]


def test_search_empty_query_returns_no_hits() -> None:
    case = GOLDEN
    for query in ("", "   ", "\t"):
        assert search_work(case["work"], query) == {"query": query, "truncated": False, "hits": [], "groups": []}


def test_search_route_returns_declared_shape_and_preserves_query(tmp_path: Path) -> None:
    case = GOLDEN
    package = tmp_path / "search.navelstar"
    create_package(package, case["work"])
    with TestClient(create_app(package)) as client:
        response = client.get("/search", params={"q": "星火", "limit": 3})
        empty = client.get("/search", params={"q": "  "})
    assert response.status_code == 200
    assert response.json() == search_work(case["work"], "星火", 3)
    assert empty.json() == {"query": "  ", "truncated": False, "hits": [], "groups": []}


def test_search_excerpt_marks_both_truncated_sides() -> None:
    case = GOLDEN
    hits = search_work(case["work"], "星火", 200)["hits"]
    hit = next(h for h in hits if h["field"] == "text" and h["excerpt"].startswith("…"))
    assert hit["excerpt"].startswith("…")
    assert hit["excerpt"].endswith("…")


def test_search_excerpt_uses_first_occurrence() -> None:
    case = GOLDEN
    hits = search_work(case["work"], "星火", 200)["hits"]
    hit = next(h for h in hits if h["id"] == "c3" and h["field"] == "text")
    assert "丙" in hit["excerpt"]
    assert "戊" not in hit["excerpt"]


def test_search_excerpt_at_start_has_no_left_ellipsis() -> None:
    work = {"chapters": [{"id": "c", "title": "", "text": "星火" + "甲" * 40, "outline": ""}]}
    hit = search_work(work, "星火", 10)["hits"][0]
    assert not hit["excerpt"].startswith("…")
