"""全书搜索少读、少找（EXP-BATCH45 第 3 条后端那一半，外部审查报、exp 核过）。

- 空词（每次打开搜索面板都是）不读整本书：~~先 load_work 再交给 search_work，search_work 碰到空词才返回~~。
- ~~命中收到 limit + 1 条就停~~：单子 FINDWRITE 第 1 节起 `limit` 是每一类的名额，每一类数到底（要说「还有几条」）；小 limit 是每一类的头几条。
前端防抖、拼字时不发、旧结果点不动 fe 做。
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend import storage
from backend.app import create_app
from backend.routes import search_replace as search_routes
from backend.search import search_work
from backend.storage import load_work


@pytest.fixture
def client(seeded: Path) -> TestClient:
    return TestClient(create_app(seeded))


def test_an_empty_word_answers_without_reading_the_book(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    reads: list[Any] = []
    real = search_routes.load_search_work

    def counted(package: Any) -> dict[str, Any]:
        reads.append(package)
        return real(package)

    monkeypatch.setattr(search_routes, "load_search_work", counted)  # `/search` 搬进了 routes/search_replace.py（SPLITROUTES）
    for q in ["", "  ", " \t "]:
        response = client.get("/search", params={"q": q})
        assert response.status_code == 200, response.text
        assert response.json() == {"query": q, "truncated": False, "hits": [], "groups": []}  # 回包形状同有词时
    response = client.get("/search")
    assert response.status_code == 200 and response.json() == {"query": "", "truncated": False, "hits": [], "groups": []}
    assert reads == [], "空词也读了整本书"
    found = client.get("/search", params={"q": "青绫"}).json()
    assert len(reads) == 1 and found["hits"], "有词照旧读一遍、搜得到"


@pytest.mark.parametrize("q", ["青绫", "沈砚", "巡夜"])
def test_a_small_limit_gives_the_head_of_every_kind_and_counts_the_rest(seeded: Path, q: str) -> None:
    """`limit` 是每一类最多几条（单子 FINDWRITE 第 1 节）。limit 大到收不满时就是全部；limit 从 1 到最大的一类多一条逐个比：每一类是全部里
    那一类的头几条，`more` 是那一类剩下的条数，类的先后不变。"""
    work = load_work(seeded)
    everything = search_work(work, q, 10**6)
    assert len(everything["groups"]) >= 4, "命中没跨几个域，每一类各算各的名额比不出来"
    by_kind = {group["kind"]: [hit for hit in everything["hits"] if hit["kind"] == group["kind"]] for group in everything["groups"]}
    for limit in range(1, max(len(hits) for hits in by_kind.values()) + 2):
        result = search_work(work, q, limit)
        assert [group["kind"] for group in result["groups"]] == list(by_kind), limit
        assert result["hits"] == [hit for hits in by_kind.values() for hit in hits[:limit]], limit
        assert result["groups"] == [
            {"kind": kind, "count": min(limit, len(hits)), "more": max(0, len(hits) - limit)} for kind, hits in by_kind.items()
        ], limit
        assert result["truncated"] is any(len(hits) > limit for hits in by_kind.values()), limit


def test_through_the_route_a_small_limit_is_the_head_of_every_kind(client: TestClient) -> None:
    full = client.get("/search", params={"q": "青绫", "limit": 200}).json()
    assert full["truncated"] is False and len(full["hits"]) > 3
    head = client.get("/search", params={"q": "青绫", "limit": 1}).json()
    assert head["truncated"] is True
    assert [hit["kind"] for hit in head["hits"]] == [group["kind"] for group in full["groups"]]
    assert head["hits"] == [next(hit for hit in full["hits"] if hit["kind"] == group["kind"]) for group in full["groups"]]


# ~~`test_once_limit_plus_one_hits_are_in_the_rest_of_the_book_is_not_searched`（收到 limit + 1 条就停、后面的域一格都不看）~~：单子 FINDWRITE
# 第 1 节起每一类都要说「还有几条」，就得每一类数到底；只给名额内的那几条拼回包。快慢量过（300 章的书，报告 worker-out/findwrite/report.md）。


def test_search_skips_chapter_counts_and_matches_the_complete_book(
    seeded: Path, client: TestClient, monkeypatch: pytest.MonkeyPatch
) -> None:
    book = load_work(seeded)
    assert book["chapters"] and book["nodes"] and book["concepts"]

    def unexpected_count(text: str) -> int:
        pytest.fail("搜索不需要重数正文字数")

    monkeypatch.setattr(storage, "manuscript_character_count", unexpected_count)
    for query in ("青绫", "沈 砚", "巡夜", "根本没有这个词"):
        for limit in (1, 200):
            response = client.get("/search", params={"q": query, "limit": limit})
            assert response.status_code == 200
            assert response.json() == search_work(book, query, limit)
