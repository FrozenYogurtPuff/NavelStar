"""全书搜索按类分组（单子 FINDWRITE 第 1 节，作者 12-22 清单 12）。

现状那一份：上限 50 条按固定次序收，章排最前，人名在正文里出现得多，名额被章占满，设定卡、时间点、笔记一条都出不来；卡名「吉冈 枫」中间多个空格，
搜「吉冈枫」也对不上。这里每一条对一句单子：
- 名字对得上的排最前：设定卡、关系卡、时间点、故事线、笔记的标题或别名里有这个词的，先于正文命中；
- 每一类各有名额，不许一类占满；哪一类没列全，那一类末尾说还有多少；
- 名字、别名比对时不看中间的空格，两个方向都要成立。
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from backend.app import create_app
from backend.search import DEFAULT_SEARCH_LIMIT, search_work
from backend.storage import create_package

STAMP = "2026-12-23T00:00:00Z"


def _book(chapters: int = 60) -> dict[str, Any]:
    """60 章都提到「吉冈枫」（章排在最前、条数远多于名额）；设定卡、关系卡、时间点、故事线、笔记的名字里是「吉冈 枫」（中间一个空格）。"""
    return {
        "title": "分组",
        "volumes": [{"id": "v1", "title": "卷一", "outline": ""}],
        "chapters": [
            {"id": f"c{i:02d}", "volumeId": "v1", "title": f"第{i}章", "text": f"那天吉冈枫又来了。第{i}回。", "outline": ""}
            for i in range(chapters)
        ],
        "lines": [{"id": "l1", "position": 0, "title": "吉冈 枫的线", "color": "#000000", "description": ""}],
        "nodes": [],
        "timeNodes": [{"id": "t1", "parentId": None, "position": 0, "kind": "point", "title": "吉冈 枫入学", "description": ""}],
        "concepts": [
            # 排在前面的这张只在说明里提到她：名字对得上的那张（排在后面）要先出来。
            {"id": "k0", "title": "放送部", "description": "部长是吉冈枫。", "aliases": [], "snapshots": {}},
            {"id": "k1", "title": "吉冈 枫", "description": "", "aliases": ["小 枫"], "snapshots": {}},
            {"id": "k2", "title": "早川", "description": "", "aliases": [], "snapshots": {}},
        ],
        "relations": [{"id": "r1", "aId": "k2", "bId": "k1", "value": "同学", "description": "", "aliases": [], "snapshots": {}}],
        "materials": [],
        "noteFolders": [],
        "notes": [
            {"id": "n0", "body": "提纲\n吉冈枫的生日别写错", "createdAt": STAMP, "updatedAt": STAMP, "folderId": None},
            {"id": "n1", "body": "吉冈 枫的口癖\n句尾加「呢」", "createdAt": STAMP, "updatedAt": STAMP, "folderId": None},
        ],
        "writingRules": [],
    }


def _kinds(result: dict[str, Any]) -> list[str]:
    return [group["kind"] for group in result["groups"]]


def test_a_name_that_fills_the_chapters_still_finds_the_cards_and_they_come_first() -> None:
    result = search_work(_book(), "吉冈枫")
    # 名字对得上的五类在前（各照 `SEARCH_FIELDS` 的次序），章在后。
    assert _kinds(result) == ["concept", "relation", "line", "timeNode", "note", "chapter"]
    first = result["hits"][0]
    assert (first["kind"], first["id"], first["field"], first["match"]) == ("concept", "k1", "title", "吉冈 枫")
    by_kind = {kind: [(hit["id"], hit["field"]) for hit in result["hits"] if hit["kind"] == kind] for kind in _kinds(result)}
    # 一类里名字对得上的在前：k1 的卡名、别名在 k0 的说明前面（k0 在书里排在 k1 前面）。
    assert by_kind["concept"] == [("k1", "title"), ("k0", "description")]
    assert by_kind["relation"] == [("r1", "title")]
    assert by_kind["line"] == [("l1", "title")]
    assert by_kind["timeNode"] == [("t1", "title")]
    # 笔记的名字是第一行：n1 第一行「吉冈 枫的口癖」在前，n0 只在第二行提到。
    assert by_kind["note"] == [("n1", "body"), ("n0", "body")]


def test_every_kind_has_its_own_quota_and_says_how_many_it_left_out() -> None:
    result = search_work(_book(), "吉冈枫")
    chapter = next(group for group in result["groups"] if group["kind"] == "chapter")
    assert chapter == {"kind": "chapter", "count": DEFAULT_SEARCH_LIMIT, "more": 60 - DEFAULT_SEARCH_LIMIT}
    assert [hit["id"] for hit in result["hits"] if hit["kind"] == "chapter"] == [f"c{i:02d}" for i in range(DEFAULT_SEARCH_LIMIT)]
    assert result["truncated"] is True
    others = [group for group in result["groups"] if group["kind"] != "chapter"]
    assert all(group["more"] == 0 for group in others), others
    # 列全了就不截：章少于名额时 `truncated` 是假。
    assert search_work(_book(chapters=3), "吉冈枫")["truncated"] is False


def test_a_word_with_a_space_still_counts_the_tight_spelling_after_the_quota_is_full() -> None:
    """名额满了以后只数不拼：搜「吉冈 枫」，后面那些章正文里的「吉冈枫」照样数进「还有几条」。"""
    result = search_work(_book(), "吉冈 枫")
    chapter = next(group for group in result["groups"] if group["kind"] == "chapter")
    assert chapter == {"kind": "chapter", "count": DEFAULT_SEARCH_LIMIT, "more": 60 - DEFAULT_SEARCH_LIMIT}


def test_a_quota_is_per_kind_and_names_are_kept_before_it_runs_out() -> None:
    """一类里名字对得上的比名额多时，名额先给名字；说明那一条挤到「还有」里。"""
    book = _book()
    book["concepts"] = [{"id": f"k{i}", "title": "放送部", "description": "吉冈枫", "aliases": [], "snapshots": {}} for i in range(5)] + [
        {"id": f"n{i}", "title": f"吉冈枫{i}号", "description": "", "aliases": [], "snapshots": {}} for i in range(3)
    ]
    book["relations"] = []
    result = search_work(book, "吉冈枫", 4)
    concepts = [(hit["id"], hit["field"]) for hit in result["hits"] if hit["kind"] == "concept"]
    assert concepts == [("n0", "title"), ("n1", "title"), ("n2", "title"), ("k0", "description")]
    assert next(group for group in result["groups"] if group["kind"] == "concept") == {"kind": "concept", "count": 4, "more": 4}


def test_names_and_aliases_ignore_spaces_both_ways() -> None:
    book = _book(chapters=1)
    # 搜「吉冈枫」：卡名「吉冈 枫」对得上，中的是卡名里的原字。
    tight = search_work(book, "吉冈枫")
    title = next(hit for hit in tight["hits"] if hit["kind"] == "concept" and hit["field"] == "title")
    assert (title["id"], title["match"], title["excerpt"]) == ("k1", "吉冈 枫", "吉冈 枫")
    # 别名同样：「小枫」对得上别名「小 枫」。
    alias = search_work(book, "小枫")["hits"]
    assert [(hit["id"], hit["field"], hit["match"]) for hit in alias] == [("k1", "aliases", "小 枫")]
    # 反过来搜「吉冈 枫」：正文里的「吉冈枫」也找得到，卡名照样对得上。
    spaced = search_work(book, "吉冈 枫")
    text = next(hit for hit in spaced["hits"] if hit["kind"] == "chapter")
    assert (text["id"], text["field"], text["match"], text["count"]) == ("c00", "text", "吉冈枫", 1)
    assert ("concept", "k1", "title") in {(hit["kind"], hit["id"], hit["field"]) for hit in spaced["hits"]}
    # 全角空格、两头多打的空格也一样。
    assert search_work(book, "吉冈\u3000枫 ")["groups"] == spaced["groups"]


def test_body_text_with_a_space_inside_a_name_is_not_matched_by_the_tight_word() -> None:
    """正文不两头去空白（`_Matcher` 的注释）：正文里写成「吉冈 枫」，搜「吉冈枫」不中正文，只中名字那几格。"""
    book = _book(chapters=1)
    book["chapters"][0]["text"] = "那天吉冈 枫又来了。"
    kinds = {hit["kind"] for hit in search_work(book, "吉冈枫")["hits"]}
    assert "chapter" not in kinds and "concept" in kinds
    # 照原样搜「吉冈 枫」当然中。
    assert any(hit["kind"] == "chapter" for hit in search_work(book, "吉冈 枫")["hits"])


def test_the_route_returns_the_groups_from_a_real_package(tmp_path: Path) -> None:
    package = tmp_path / "groups.navelstar"
    create_package(package, _book())
    with TestClient(create_app(package)) as client:
        response = client.get("/search", params={"q": "吉冈枫"})
    assert response.status_code == 200, response.text
    body = response.json()
    assert _kinds(body) == ["concept", "relation", "line", "timeNode", "note", "chapter"]
    assert body["groups"][-1] == {"kind": "chapter", "count": DEFAULT_SEARCH_LIMIT, "more": 60 - DEFAULT_SEARCH_LIMIT}
    assert sum(group["count"] for group in body["groups"]) == len(body["hits"])
