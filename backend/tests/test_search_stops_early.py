"""全书搜索少读、少找（EXP-BATCH45 第 3 条后端那一半，外部审查报、exp 核过）。

- 空词（每次打开搜索面板都是）不读整本书：~~先 load_work 再交给 search_work，search_work 碰到空词才返回~~。
- 命中收到 limit + 1 条就停：~~全部收完再截~~。次序固定，前 limit 条、每条的命中次数、`truncated` 都和收完再截一样。
前端防抖、拼字时不发、旧结果点不动 fe 做。
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend import search
from backend.app import create_app
from backend.routes import search_replace as search_routes
from backend.search import search_work
from backend.storage import load_work


@pytest.fixture
def client(seeded: Path) -> TestClient:
    return TestClient(create_app(seeded))


def test_an_empty_word_answers_without_reading_the_book(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    reads: list[Any] = []
    real = search_routes.load_work

    def counted(package: Any) -> dict[str, Any]:
        reads.append(package)
        return real(package)

    monkeypatch.setattr(search_routes, "load_work", counted)  # `/search` 搬进了 routes/search_replace.py（SPLITROUTES）
    for q in ["", "  ", " \t "]:
        response = client.get("/search", params={"q": q})
        assert response.status_code == 200, response.text
        assert response.json() == {"query": q, "truncated": False, "hits": []}  # 回包形状不变
    response = client.get("/search")
    assert response.status_code == 200 and response.json() == {"query": "", "truncated": False, "hits": []}
    assert reads == [], "空词也读了整本书"
    found = client.get("/search", params={"q": "青绫"}).json()
    assert len(reads) == 1 and found["hits"], "有词照旧读一遍、搜得到"


@pytest.mark.parametrize("q", ["青绫", "沈砚", "巡夜"])
def test_stopping_at_limit_plus_one_gives_the_same_hits_counts_and_truncated_as_collecting_everything(seeded: Path, q: str) -> None:
    """limit 大到收不满时 search_work 就是原来的「全部收完」；拿它当原来的样子，limit 从 1 到比命中多一条逐个比（跨好几个域）。"""
    work = load_work(seeded)
    everything = search_work(work, q, 10**6)["hits"]
    assert len({hit["kind"] for hit in everything}) >= 4, "命中没跨几个域，停在域中间、域交界那几种比不到"
    for limit in range(1, len(everything) + 2):
        assert search_work(work, q, limit) == {"query": q, "truncated": len(everything) > limit, "hits": everything[:limit]}, limit


def test_through_the_route_a_small_limit_is_the_head_of_the_full_list(client: TestClient) -> None:
    full = client.get("/search", params={"q": "青绫", "limit": 200}).json()
    assert full["truncated"] is False and len(full["hits"]) > 3
    head = client.get("/search", params={"q": "青绫", "limit": 3}).json()
    assert head == {"query": "青绫", "truncated": True, "hits": full["hits"][:3]}


def test_once_limit_plus_one_hits_are_in_the_rest_of_the_book_is_not_searched(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    work = load_work(seeded)
    looked: list[str] = []
    real = search._hit

    def counted(kind: str, *rest: Any) -> dict[str, Any] | None:
        looked.append(kind)
        return real(kind, *rest)

    monkeypatch.setattr(search, "_hit", counted)
    search_work(work, "青绫", 10**6)
    every = list(looked)
    looked.clear()
    result = search_work(work, "青绫", 1)
    assert result["truncated"] is True and len(result["hits"]) == 1
    # 「青绫」前两处都在章节里：第二处一到就停，后面的域（资料在最后）一格都不看。
    assert "material" in every and "material" not in looked and len(looked) < len(every)
