"""AI 的关键词搜索换成按段的全文检索（第 2c 步，单子 order-fe-step2c-fulltext；作者 10-26 定删掉嵌入模型，`docs/调研-分层索引替换上下文检索-20261025.md` 第八节）。

`backend/fulltext_index.py`：`derived/fulltext.sqlite3`，一段一行，FTS5 trigram。三个字以上的词当短语 MATCH、按 bm25 排；不到三个字的词逐段比字面、
按书序；空格隔开几个词 = 同一段里都要有；搜之前按章正文哈希补；FTS5 / trigram 用不了时退回逐段子串，回包 `mode` 照实说。

判「找到的是哪几段」的答案一律拿**独立写的逐段子串**比（`_reference`：按 `read_chapter` 回的段落切，不借产品里任何一个切段 / 搜索函数），
段号拿 `read_chapter` 真读一遍逐字核。
"""
from __future__ import annotations

import asyncio
import random
import sqlite3
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest

from backend import agent as agent_module
from backend import fulltext_index
from backend.agent_tools import read_chapter, search_text, without_marker
from backend.history import create_version, restore_version
from backend.manuscript import save_chapter_text
from backend.storage import create_package, load_work

POOL = "的一是了我不人在他有这个上们来到时大地为子中你说生年着就那和要她出也得里后自以会家可下而过天去能对小多然于心么之都好看起发当没成只如事把还用样道想作种开从无情己面最但前些所同日手又行意动方头经长儿回位分老因很给名法间知"
NAMES = ["沈砚", "青绫纸", "巡夜司", "林照", "名册", "Lamp", "lamp", '他说"灯"']


def _chapter(rng: random.Random, number: int, blank_lines: bool) -> str:
    """一章 40 段，一段 4–30 字随机常用字，约一成的段里插一个夹具名字；`blank_lines` 的章每五段后空一行（空行不算一段）。"""
    lines = []
    for _ in range(40):
        line = "".join(rng.choice(POOL) for _ in range(rng.randrange(4, 31)))
        if rng.random() < 0.12:
            at = rng.randrange(len(line) + 1)
            line = line[:at] + rng.choice(NAMES) + line[at:]
        lines.append(line)
    if not blank_lines:
        return "\n".join(lines)
    return "".join(line + ("\n\n" if index % 5 == 4 else "\n") for index, line in enumerate(lines)).rstrip("\n")


def _seed(chapters: list[dict[str, Any]]) -> dict[str, Any]:
    return {"title": "全文书", "volumes": [{"id": "v1", "position": 0, "title": "第一卷", "outline": ""}], "chapters": chapters,
            "timeNodes": [], "lines": [], "nodes": [], "materials": [], "relations": [],
            "concepts": [{"id": "k1", "title": "只在卡里的词", "type": "人物", "description": "卡里写着翡翠扳指", "existsFrom": None}]}


def _book(tmp_path: Path, name: str = "fulltext.navelstar") -> Path:
    rng = random.Random(2026)
    chapters = [{"id": f"c{n:02d}", "volumeId": "v1", "position": n, "title": f"第{n + 1}章", "outline": "", "beats": [],
                 "text": _chapter(rng, n, n % 3 == 0)} for n in range(12)]
    package = tmp_path / name
    create_package(package, _seed(chapters))
    return package


def _reference(work: dict[str, Any], terms: list[str]) -> list[tuple[str, int]]:
    """逐段子串，独立写的：段落从 `read_chapter` 拿（整章读，段数不过 100；行首的段号标记 `[N] ` 摘掉再比），每个词都 `in` 那一段才算，书序。"""
    found: list[tuple[str, int]] = []
    for chapter in work["chapters"]:
        read = read_chapter(work, chapter["id"], None, (0, 1000))
        for number, paragraph in enumerate(read["paragraphs"], start=1):
            assert paragraph.startswith(f"[{number}] "), paragraph
            if all(term in without_marker(paragraph) for term in terms):
                found.append((chapter["id"], number))
    return found


def _hits(result: dict[str, Any]) -> list[tuple[str, int]]:
    return [(hit["chapter_id"], hit["paragraph_no"]) for hit in result.get("hits", [])]


def _terms_from(work: dict[str, Any], length: int, count: int, seed: int) -> list[str]:
    """从书里随机截 `count` 个 `length` 字的词（截在一段之内），再加夹具名字里同长度的那几个。"""
    rng = random.Random(seed)
    paragraphs = [line for chapter in work["chapters"] for line in str(chapter["text"]).split("\n") if len(line) >= length]
    picked: set[str] = set()
    while len(picked) < count:
        line = rng.choice(paragraphs)
        at = rng.randrange(len(line) - length + 1)
        picked.add(line[at:at + length])
    return sorted(picked | {name for name in NAMES if len(name) == length})


@pytest.mark.parametrize("length", [1, 2, 3, 4, 6])
def test_every_word_finds_exactly_the_paragraphs_a_plain_substring_scan_finds(tmp_path: Path, length: int) -> None:
    package = _book(tmp_path)
    work = load_work(package)
    for term in _terms_from(work, length, 25, seed=length):
        expected = _reference(work, [term])
        result = search_text(work, term, None, limit=10_000, package=str(package))
        assert sorted(_hits(result)) == sorted(expected), term
        assert result["total"] == len(expected), term
        assert result["mode"] == "fulltext"
        # 三个字以上走 MATCH、按相关度排；不到三个字逐段比字面、按书序（顺序也和逐段子串一样）。
        if length >= fulltext_index.MIN_MATCH_CHARS:
            assert result["order"] == "relevance"
        else:
            assert result["order"] == "book"
            assert _hits(result) == expected, term


def test_a_word_that_is_not_in_the_book_and_case_and_quotes_are_literal(tmp_path: Path) -> None:
    package = _book(tmp_path)
    work = load_work(package)
    for term in ["翡翠扳指", "LAMP", "Lamp", '他说"灯"', "说\"灯", "不会出现的一串字"]:
        result = search_text(work, term, None, limit=10_000, package=str(package))
        assert sorted(_hits(result)) == sorted(_reference(work, [term])), term
    # 卡、纲目、节点、资料不进这个索引：只在设定卡里写着的词，正文里搜不到。
    assert search_text(work, "翡翠扳指", None, package=str(package))["found"] is False


def test_three_character_words_rank_by_relevance_not_book_order(tmp_path: Path) -> None:
    """bm25：后面那一章短短一段里出现三次，排在前面那一章长长一段里出现一次的前头——走的是 MATCH，不是逐段扫。"""
    filler = "雨" * 300
    chapters = [
        {"id": "a", "volumeId": "v1", "position": 0, "title": "前", "outline": "", "beats": [], "text": f"开头\n{filler}青绫纸{filler}\n收尾"},
        {"id": "b", "volumeId": "v1", "position": 1, "title": "后", "outline": "", "beats": [], "text": "开头\n青绫纸、青绫纸、青绫纸\n收尾"},
    ]
    package = tmp_path / "rank.navelstar"
    create_package(package, _seed(chapters))
    result = search_text(load_work(package), "青绫纸", None, package=str(package))
    assert result["order"] == "relevance"
    assert _hits(result) == [("b", 2), ("a", 2)]
    short = search_text(load_work(package), "绫纸", None, package=str(package))
    assert short["order"] == "book"
    assert _hits(short) == [("a", 2), ("b", 2)]


@pytest.mark.parametrize("query", ["沈砚 青绫纸", "青绫纸　沈砚", "名册 林照", "巡夜司 名册 沈砚", "的 了", "Lamp 的"])
def test_several_words_must_all_be_in_the_same_paragraph(tmp_path: Path, query: str) -> None:
    package = _book(tmp_path)
    work = load_work(package)
    terms = query.split()
    result = search_text(work, query, None, limit=10_000, package=str(package))
    expected = _reference(work, terms)
    assert sorted(_hits(result)) == sorted(expected)
    assert result["terms"] == terms
    # 只认第一个词的话会多出一批：夹具里每一组都有「只含第一个词」的段。
    assert len(_reference(work, terms[:1])) > len(expected)


def test_two_words_in_different_paragraphs_of_one_chapter_are_not_a_hit(tmp_path: Path) -> None:
    chapters = [{"id": "c", "volumeId": "v1", "position": 0, "title": "一", "outline": "", "beats": [], "text": "沈砚进门。\n青绫纸在桌上。\n沈砚拿起青绫纸。"}]
    package = tmp_path / "same.navelstar"
    create_package(package, _seed(chapters))
    result = search_text(load_work(package), "沈砚 青绫纸", None, package=str(package))
    assert _hits(result) == [("c", 3)]


def test_editing_one_chapter_rewrites_only_that_chapter(tmp_path: Path) -> None:
    package = _book(tmp_path)
    work = load_work(package)
    chapters = [(chapter["id"], chapter["text"]) for chapter in work["chapters"]]
    paragraphs = {chapter_id: len(read_chapter(work, chapter_id, None, (0, 1000))["paragraphs"]) for chapter_id, _ in chapters}

    _, first = fulltext_index.search(package, chapters, ["沈砚"])
    assert (first.chapters_written, first.rows_written, first.chapters_removed) == (12, sum(paragraphs.values()), 0)
    _, again = fulltext_index.search(package, chapters, ["沈砚"])
    assert (again.chapters_written, again.rows_written, again.chapters_removed) == (0, 0, 0)

    # 改第 5 章：只重写这一章（数写进去的行），新字搜得到、旧字搜不到。
    save_chapter_text(str(package), "c04", "灯芯又短了一截。\n门外有人敲了三下。\n沈砚没有回头。")
    edited = load_work(package)
    found, synced = fulltext_index.search(package, [(chapter["id"], chapter["text"]) for chapter in edited["chapters"]], ["敲了三下"])
    assert (synced.chapters_written, synced.rows_written, synced.chapters_removed) == (1, 3, 0)
    assert [(match.chapter_id, match.paragraph_no) for match in found] == [("c04", 2)]
    assert _hits(search_text(edited, "敲了三下", None, package=str(package))) == [("c04", 2)]
    with sqlite3.connect(fulltext_index.path_of(package)) as conn:
        rows = conn.execute("SELECT count(*) FROM paragraph").fetchone()[0]
        held = conn.execute("SELECT text_hash FROM chapter WHERE chapter_id='c04'").fetchone()[0]
    conn.close()
    assert rows == sum(paragraphs.values()) - paragraphs["c04"] + 3
    assert held == fulltext_index.text_hash("灯芯又短了一截。\n门外有人敲了三下。\n沈砚没有回头。")

    # 书里少了一章：它的行删掉，搜不到它了（只核统计数不够：那个数是按「该删几章」算的，不删行也对得上）。
    kept = [(chapter["id"], chapter["text"]) for chapter in edited["chapters"] if chapter["id"] != "c11"]
    in_c11 = next(line for line in edited["chapters"][11]["text"].split("\n") if len(line) >= 6)[:6]
    found_after, removed = fulltext_index.search(package, kept, [in_c11])
    assert (removed.chapters_written, removed.chapters_removed) == (0, 1)
    assert all(match.chapter_id != "c11" for match in found_after)
    with sqlite3.connect(fulltext_index.path_of(package)) as conn:
        left = conn.execute("SELECT count(*) FROM paragraph").fetchone()[0]
    conn.close()
    assert left == rows - paragraphs["c11"]


def test_the_search_tool_sees_an_edit_on_the_next_call(tmp_path: Path) -> None:
    """走注册的那个工具（`search_manuscript_tool`）：先搜一次建好索引，改一章，下一次就搜得到新写的字。"""
    package = _book(tmp_path)

    def tool(query: str) -> dict[str, Any]:
        deps = agent_module.AgentDeps(work=load_work(package), now_time_id=None, focus={}, package=str(package), thread_id="ft", round_id="ft")
        return agent_module.search_manuscript_tool(cast(Any, SimpleNamespace(deps=deps)), query, "keyword", None, 8)

    assert tool("灯下翻名册")["found"] is False
    assert fulltext_index.path_of(package).is_file()
    save_chapter_text(str(package), "c07", "雨停了。\n沈砚灯下翻名册，一页一页地找。")
    found = tool("灯下翻名册")
    assert found["mode"] == "fulltext"
    assert _hits(found) == [("c07", 2)]


def test_restoring_history_keeps_the_index_and_only_the_restored_chapter_is_rewritten(tmp_path: Path) -> None:
    package = _book(tmp_path)
    original = load_work(package)
    search_text(original, "沈砚", None, package=str(package))
    version = create_version(package, label="改之前")
    save_chapter_text(str(package), "c02", "只剩一段了。")
    search_text(load_work(package), "沈砚", None, package=str(package))
    index_file = fulltext_index.path_of(package)
    (index_file.parent / "cache").write_text("别的派生物", encoding="utf-8")

    restore_version(package, version["id"])

    assert index_file.is_file()
    assert not (index_file.parent / "cache").exists()
    restored = load_work(package)
    _, synced = fulltext_index.search(package, [(chapter["id"], chapter["text"]) for chapter in restored["chapters"]], ["沈砚"])
    assert (synced.chapters_written, synced.chapters_removed) == (1, 0)
    assert sorted(_hits(search_text(restored, "沈砚", None, limit=10_000, package=str(package)))) == sorted(_reference(restored, ["沈砚"]))


def test_without_fts5_or_trigram_it_falls_back_to_the_substring_scan_and_says_so(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """建全文表那一句换成一个不存在的分词器：SQLite 真报「no such tokenizer」，走的就是没有 trigram 的那台机器的路。"""
    monkeypatch.setattr(fulltext_index, "PARAGRAPH_TABLE",
                        "CREATE VIRTUAL TABLE IF NOT EXISTS paragraph USING fts5(body, tokenize='no_such_tokenizer')")
    package = _book(tmp_path)
    work = load_work(package)
    for query in ["青绫纸", "沈砚", "名册 林照"]:
        result = search_text(work, query, None, limit=10_000, package=str(package))
        assert result["mode"] == "substring"
        assert result["order"] == "book"
        assert "no_such_tokenizer" in result["fallback_reason"]
        assert _hits(result) == _reference(work, query.split())
    missing = search_text(work, "不会出现的一串字", None, package=str(package))
    assert (missing["found"], missing["mode"]) == (False, "substring")


def test_a_broken_index_file_is_rebuilt(tmp_path: Path) -> None:
    package = _book(tmp_path)
    index_file = fulltext_index.path_of(package)
    index_file.parent.mkdir(exist_ok=True)
    index_file.write_bytes(b"not a sqlite database at all" * 100)
    work = load_work(package)
    result = search_text(work, "沈砚", None, limit=10_000, package=str(package))
    assert result["mode"] == "fulltext"
    assert sorted(_hits(result)) == sorted(_reference(work, ["沈砚"]))


def test_paragraph_numbers_and_windows_match_read_chapter_word_for_word(tmp_path: Path) -> None:
    package = _book(tmp_path)
    work = load_work(package)
    deps = agent_module.AgentDeps(work=work, now_time_id=None, focus={}, package=str(package), thread_id="ft", round_id="ft")
    context = cast(Any, SimpleNamespace(deps=deps))
    for query in ["沈砚", "青绫纸", "的 了"]:
        result = search_text(work, query, None, limit=10_000, package=str(package))
        assert result["found"] is True and result["hits"], query
        for hit in result["hits"]:
            read = asyncio.run(agent_module.read_chapter_tool(context, hit["chapter_id"], paragraph_start=hit["read_from"], paragraph_end=hit["read_to"]))
            # 段号就是 read_chapter 每一条行首的那个 `[N]`（单子 order-be-paragraph-markers）。
            numbered = dict(enumerate(read["paragraphs"], start=hit["read_from"] + 1))
            assert numbered[hit["paragraph_no"]] == f"[{hit['paragraph_no']}] {hit['paragraph']}"
            assert all(term in hit["paragraph"] for term in query.split())
            if hit["paragraph_no"] == 1:
                assert hit["before"] == ""
            else:
                assert numbered[hit["paragraph_no"] - 1].endswith(hit["before"].lstrip("…"))


def test_limit_total_remaining_and_truncated_stay_consistent(tmp_path: Path) -> None:
    package = _book(tmp_path)
    work = load_work(package)
    everything = search_text(work, "的", None, limit=10_000, package=str(package))
    page = search_text(work, "的", None, limit=8, package=str(package))
    assert page["total"] == everything["total"] > 8
    assert len(page["hits"]) == 8 and page["remaining"] == page["total"] - 8 and page["truncated"] is True
    assert _hits(page) == _hits(everything)[:8]
    one_page = search_text(work, "青绫纸", None, limit=10_000, package=str(package))
    assert one_page["remaining"] == 0 and one_page["truncated"] is False


def test_chapter_filter_and_an_empty_query(tmp_path: Path) -> None:
    package = _book(tmp_path)
    work = load_work(package)
    only = search_text(work, "沈砚", None, ["c03", "c05"], limit=10_000, package=str(package))
    assert sorted(_hits(only)) == sorted(hit for hit in _reference(work, ["沈砚"]) if hit[0] in {"c03", "c05"})
    assert search_text(work, "   ", None, package=str(package))["found"] is False


def test_without_a_package_the_index_lives_in_memory_and_answers_the_same(tmp_path: Path) -> None:
    package = _book(tmp_path)
    work = load_work(package)
    in_memory = search_text(work, "沈砚 名册", None, limit=10_000)
    on_disk = search_text(work, "沈砚 名册", None, limit=10_000, package=str(package))
    assert in_memory["mode"] == "fulltext"
    assert _hits(in_memory) == _hits(on_disk)
