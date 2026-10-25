"""找文风样例改用名字索引 + 全文检索（第 2e 步，单子 order-fe-step2e-style-examples；作者 10-26 定删掉嵌入模型）。

夹具书六章，一个换行一段。设定卡只有「沈砚」（别名「沈大人」）；「林照」没有卡，它和「阿照」是索引模型并过的叫法（章索引里抽到这两个
名字、并名决定把「阿照」并到「林照」）。对白是带「」的段：

- 第 1 章：第 2 段是门房问话（前后都没有沈砚，不算他的）；第 3 段叙述提到沈砚，第 4 段「是我。」——叫法在紧挨着的上一段，算他的。
- 第 2 章：第 1 段叙述「沈大人」，第 3 段「名册在哪？」沈大人问。
- 第 3 章：阿照说话（林照的另一种叫法），第 3 段叙述提到沈砚。
- 第 4 章：第 1 段沈砚说话（带「青绫纸」），第 2 段林照接话（上一段提到沈砚——一章里先挑叫法就在这一段里的，所以挑第 1 段）。
- 第 5 章：没有沈砚。
- 第 6 章：第 1 段叙述沈砚，第 2 段有「青绫纸」，第 3 段「原来是你。」沈砚说。
"""
from __future__ import annotations

import ast
import asyncio
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest

from backend import agent as agent_module
from backend import organizer_store, style_examples
from backend.agent_tools import _addressable_paragraphs
from backend.organizer import text_hash
from backend.storage import create_package, load_work

CHAPTERS = {
    "c1": ["雨下了一夜。", "「谁在外面？」门房问。", "沈砚没有答话，只把灯放下。", "「是我。」"],
    "c2": ["沈大人站在廊下。", "灯芯又短了一截。", "「名册在哪？」沈大人问。"],
    "c3": ["阿照把名册递过去。", "「第三十七行被墨点过。」阿照低声说。", "沈砚的手指停在那一行上。"],
    "c4": ["「青绫纸是南市的。」沈砚说。", "「那就去南市。」林照说。", "雨停了。"],
    "c5": ["南市的火光照亮半边天。", "「走水了！」有人喊。"],
    "c6": ["沈砚在灯下翻名册。", "他看见青绫纸上的字。", "「原来是你。」沈砚说。"],
}
CARD = {"id": "k-shen", "title": "沈砚", "type": "人物", "aliases": ["沈大人"], "description": ""}


def _book(tmp_path: Path, *, cards: bool = True, indexed: bool = True, chapters: dict[str, list[str]] | None = None) -> Path:
    texts = chapters or CHAPTERS
    package = tmp_path / "样例书.navelstar"
    create_package(package, {
        "title": "样例书", "volumes": [],
        "chapters": [{"id": chapter_id, "volumeId": None, "position": index, "title": f"第{index + 1}回", "text": "\n".join(lines)}
                     for index, (chapter_id, lines) in enumerate(texts.items())],
        "concepts": [CARD] if cards else [],
    })
    if indexed:
        for chapter_id, names in {"c3": ["阿照", "沈砚"], "c4": ["林照", "沈砚"]}.items():
            text = "\n".join(texts[chapter_id])
            organizer_store.save_digest(
                package, chapter_id, text_hash=text_hash(text), paragraph_count=len(_addressable_paragraphs(text)),
                digest={"summary": "摘要", "key_events": [], "names": [{"name": name, "kind": "人物"} for name in names], "opened": [], "resolved": []},
                model="a:tidy", built_at="2026-10-26T00:00:00+00:00", at_epoch=organizer_store.epoch(package),
            )
        organizer_store.save_grouping(package, {"阿照": ("林照", "人物"), "林照": ("林照", "人物")}, model="a:tidy", at="2026-10-26T00:00:00+00:00")
    return package


def _places(result: dict[str, Any]) -> list[tuple[str, int]]:
    return [(hit["chapter_id"], hit["paragraph_no"]) for hit in result["hits"]]


def _line(chapter_id: str, number: int, chapters: dict[str, list[str]] = CHAPTERS) -> str:
    return chapters[chapter_id][number - 1]


def test_a_person_gets_only_dialogue_paragraphs_whatever_name_form_is_given(tmp_path: Path) -> None:
    package = _book(tmp_path)
    for form in ["沈砚", "沈大人"]:
        result = style_examples.find_style_examples(package, name=form, limit=10)
        assert result["kind"] == "dialogue" and result["mode"] == "name_index"
        assert result["person"]["canonical"] == "沈砚" and set(result["person"]["aliases"]) >= {"沈砚", "沈大人"}
        # 第 2 章那一条只写着「沈大人」、第 6 章只写着「沈砚」：两种叫法都认；门房那一句（第 1 章第 2 段）、第 5 章那一句不算他的。
        assert _places(result) == [("c6", 3), ("c4", 1), ("c2", 3), ("c1", 4)]
        for hit in result["hits"]:
            assert style_examples.quoted(_line(hit["chapter_id"], hit["paragraph_no"]))
            here = _line(hit["chapter_id"], hit["paragraph_no"])
            before = _line(hit["chapter_id"], hit["paragraph_no"] - 1) if hit["paragraph_no"] > 1 else ""
            assert any(alias in here or alias in before for alias in ("沈砚", "沈大人"))
            assert hit["kind"] == "dialogue"


def test_aliases_grouped_by_the_index_model_are_recognised(tmp_path: Path) -> None:
    package = _book(tmp_path)
    by_alias = style_examples.find_style_examples(package, name="阿照", limit=10)
    by_canonical = style_examples.find_style_examples(package, name="林照", limit=10)
    assert by_alias["person"]["canonical"] == "林照" and set(by_alias["person"]["aliases"]) >= {"林照", "阿照"}
    # 第 4 章写的是「林照」、第 3 章写的是「阿照」：并过的两种叫法都算同一个人。
    assert _places(by_alias) == _places(by_canonical) == [("c4", 2), ("c3", 2)]


def test_narration_skips_quoted_paragraphs(tmp_path: Path) -> None:
    package = _book(tmp_path)
    result = style_examples.find_style_examples(package, name="沈砚", kind="narration", limit=10)
    assert _places(result) == [("c6", 1), ("c3", 3), ("c2", 1), ("c1", 3)]
    assert all(not style_examples.quoted(_line(chapter, number)) for chapter, number in _places(result))
    assert all(hit["kind"] == "narration" for hit in result["hits"])


def test_a_person_and_keywords_take_the_paragraphs_near_both(tmp_path: Path) -> None:
    package = _book(tmp_path)
    both = style_examples.find_style_examples(package, name="沈砚", keywords="青绫纸", limit=10)
    # 第 4 章第 1 段自己带「青绫纸」；第 6 章第 3 段的上一段带「青绫纸」（前后一段之内）；第 1、2 章的对白附近没有。
    assert _places(both) == [("c6", 3), ("c4", 1)]
    assert both["mode"] == "name_index+fulltext" and both["keywords"] == ["青绫纸"]
    only_words = style_examples.find_style_examples(package, keywords="青绫纸", limit=10)
    assert only_words["kind"] == "any" and only_words["mode"] == "fulltext" and only_words["person"] is None
    assert _places(only_words) == [("c6", 2), ("c4", 1)]
    quoted_only = style_examples.find_style_examples(package, keywords="青绫纸", kind="dialogue", limit=10)
    assert _places(quoted_only) == [("c4", 1)]
    nothing = style_examples.find_style_examples(package, name="沈砚", keywords="火光", limit=10)
    assert nothing["found"] is False and "火光" in nothing["reason"]


def test_at_most_one_per_chapter_from_the_back_of_the_book(tmp_path: Path) -> None:
    """第 4 章两段都算（第 1 段沈砚说、第 2 段上一段提到他）：只回一条，挑叫法就在这一段里的那一条；章从后往前。"""
    package = _book(tmp_path)
    result = style_examples.find_style_examples(package, name="沈砚", limit=10)
    chapters = [hit["chapter_id"] for hit in result["hits"]]
    assert len(chapters) == len(set(chapters)) and style_examples.MAX_PER_CHAPTER == 1
    assert [hit["chapter_number"] for hit in result["hits"]] == [6, 4, 2, 1]
    assert result["matched_paragraphs"] == 5 and result["matched_chapters"] == 4
    assert _places(style_examples.find_style_examples(package, name="沈砚"))[:3] == [("c6", 3), ("c4", 1), ("c2", 3)]
    assert len(style_examples.find_style_examples(package, name="沈砚", limit=2)["hits"]) == 2


def test_without_an_index_model_the_card_names_the_person(tmp_path: Path) -> None:
    """没指定索引模型时章索引是空的：名字表只有设定卡那一路，「沈大人」照样认成沈砚；按卡 id 给也行。"""
    package = _book(tmp_path, indexed=False)
    by_name = style_examples.find_style_examples(package, name="沈大人", limit=10)
    by_card = style_examples.find_style_examples(package, card_id="k-shen", limit=10)
    assert by_name["mode"] == "name_index" and by_card["mode"] == "card"
    assert _places(by_name) == _places(by_card) == [("c6", 3), ("c4", 1), ("c2", 3), ("c1", 4)]
    assert by_card["person"]["card_id"] == "k-shen"
    # 「阿照」没有卡、也没有章索引：名字表里没有它，按字面找。
    literal = style_examples.find_style_examples(package, name="阿照", limit=10)
    assert literal["mode"] == "literal" and _places(literal) == [("c3", 2)]
    assert style_examples.find_style_examples(package, card_id="k-none")["error"] == "invalid_target"


def test_without_any_card_the_name_is_found_by_its_letters(tmp_path: Path) -> None:
    package = _book(tmp_path, cards=False, indexed=False)
    result = style_examples.find_style_examples(package, name="沈砚", limit=10)
    assert result["mode"] == "literal" and result["person"]["aliases"] == ["沈砚"]
    # 只认这几个字：写成「沈大人」的第 2 章不在里面（没有卡、没有并名，谁也不知道那是他）。
    assert _places(result) == [("c6", 3), ("c4", 1), ("c1", 4)]
    missing = style_examples.find_style_examples(package, name="周无名")
    assert missing["found"] is False and "字面" in missing["reason"]


def test_hits_are_blocks_numbered_like_read_chapter(tmp_path: Path) -> None:
    long_chapter = [f"第{index + 1}段，" + "雨声" * 20 + "。" for index in range(30)]
    long_chapter[14] = "「你来了。」沈砚说。"
    chapters = {**CHAPTERS, "c7": long_chapter}
    package = _book(tmp_path, chapters=chapters)
    deps = agent_module.AgentDeps(work=load_work(package), now_time_id=None, focus={}, package=str(package), thread_id="s", round_id="s")
    context = cast(Any, SimpleNamespace(deps=deps))
    result = agent_module.find_style_examples_tool(context, name="沈砚", limit=10)
    assert result["hits"][0]["chapter_id"] == "c7"
    for hit in result["hits"]:
        assert hit["read_from"] <= hit["paragraph_no"] - 1 < hit["read_to"]
        read = asyncio.run(agent_module.read_chapter_tool(context, hit["chapter_id"], paragraph_start=hit["read_from"], paragraph_end=hit["read_to"]))
        assert "\n".join(read["paragraphs"]) == hit["excerpt"]
        assert read["paragraphs"][hit["paragraph_no"] - 1 - hit["read_from"]] == _line(hit["chapter_id"], hit["paragraph_no"], chapters)
        assert len(hit["excerpt"]) <= style_examples.BLOCK_CHARS
        assert hit["chapter_title"] == f"第{hit['chapter_number']}回"
    long_hit = result["hits"][0]
    # 一段 46 字左右：往前往后各加，加到再加一段就超 400 字为止，没切开任何一段。
    assert long_hit["read_to"] - long_hit["read_from"] > 3
    lines = chapters["c7"]
    grown = len(long_hit["excerpt"])
    can_grow = [len(lines[long_hit["read_from"] - 1])] if long_hit["read_from"] > 0 else []
    can_grow += [len(lines[long_hit["read_to"]])] if long_hit["read_to"] < len(lines) else []
    assert all(grown + 1 + size > style_examples.BLOCK_CHARS for size in can_grow)


def test_it_does_not_touch_the_semantic_index(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """不靠嵌入：这个模块不 import `semantic_search`；把语义搜索换成一碰就炸的，工具照样找得到。"""
    tree = ast.parse(Path(style_examples.__file__).read_text(encoding="utf-8"))
    imported = {alias.name for node in ast.walk(tree) if isinstance(node, (ast.Import, ast.ImportFrom))
                for alias in node.names} | {node.module or "" for node in ast.walk(tree) if isinstance(node, ast.ImportFrom)}
    assert not any("semantic" in name for name in imported), imported

    def boom(*_: Any, **__: Any) -> Any:
        raise AssertionError("find_style_examples 不该再碰语义索引")

    import backend.semantic_search as semantic_module
    monkeypatch.setattr(semantic_module, "semantic_search", boom)
    monkeypatch.setattr(agent_module, "semantic_search", boom)
    package = _book(tmp_path)
    deps = agent_module.AgentDeps(work=load_work(package), now_time_id=None, focus={}, package=str(package), thread_id="s", round_id="s")
    result = agent_module.find_style_examples_tool(cast(Any, SimpleNamespace(deps=deps)), name="沈砚", keywords="青绫纸")
    assert _places(result) == [("c6", 3), ("c4", 1)]
    assert deps.tool_calls[-1]["arguments"] == {"name": "沈砚", "viewpoint_card_id": None, "keywords": "青绫纸", "kind": "auto", "limit": 3}


@pytest.mark.parametrize("arguments, message", [
    ({}, "至少一样"),
    ({"name": "   "}, "至少一样"),
    ({"name": "沈砚", "kind": "monologue"}, "kind"),
    ({"name": "沈砚", "limit": 0}, "limit"),
    ({"name": "沈砚", "limit": 11}, "limit"),
])
def test_bad_arguments_say_what_is_wrong(tmp_path: Path, arguments: dict[str, Any], message: str) -> None:
    result = style_examples.find_style_examples(_book(tmp_path), **arguments)
    assert result["error"] == "invalid_target" and message in result["message"]


def test_when_a_person_never_speaks_the_reason_says_so(tmp_path: Path) -> None:
    chapters = {"c1": ["沈砚站着。", "雨停了。"], "c2": ["沈砚走了。"]}
    package = _book(tmp_path, chapters=chapters, indexed=False)
    result = style_examples.find_style_examples(package, name="沈砚")
    assert result["found"] is False and "2 段" in result["reason"] and "对白" in result["reason"]
