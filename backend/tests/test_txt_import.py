import json
from pathlib import Path
from typing import Any

import pytest
from fastapi import Request
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.storage import create_package, load_work
from backend.txt_import import (
    ManuscriptPreviewCache,
    PreviewTextMissingError,
    _candidate,
    split_manuscript,
)

ROOT = Path(__file__).resolve().parents[2]
CASES = json.loads((ROOT / "contracts/txt-split-cases.json").read_text(encoding="utf-8"))["cases"]


def test_all_split_cases_match_line_classification_contract():
    assert len(CASES) == 41
    for name, case in CASES.items():
        # AH locks the 2026-09-12 author ruling: tied same-level units use the first one seen as volume.
        overrides = {int(line): kind for line, kind in case.get("overrides", {}).items()}
        result = split_manuscript(case["text"], overrides, filename=f"{name}.txt")
        accepted = {}
        for v in result["volumes"]:
            if "line" in v:
                accepted[v["line"]] = "volume"
        for ch in result["chapters"]:
            if "line" in ch:
                accepted[ch["line"]] = "chapter"
        actual = [
            {"line": x["line"], "kind": accepted.get(x["line"], "prose")} for x in case["lines"]
        ]
        assert actual == case["expectedLines"], name


def test_weak_two_chapter_case_is_not_guessed():
    r = split_manuscript(CASES["W"]["text"])
    assert len(r["chapters"]) == 1
    assert r["chapters"][0]["title"] == "未命名"


def test_only_volumes_fall_back_to_chapters():
    r = split_manuscript(CASES["X"]["text"])
    assert not r["volumes"]
    assert [x["title"] for x in r["chapters"]] == ["入司", "点卯", "夜奔"]


def test_overrides_are_last_word():
    r = split_manuscript(CASES["W"]["text"], {1: "chapter", 3: "chapter"})
    # Override decides the line's role; it does not invent a separator the author omitted.
    assert [x["title"] for x in r["chapters"]] == ["第一章入司", "第二章点卯"]


def test_override_skips_number_rollback_rejection():
    text = "第一章 入司\n内容一\n第五章 点卯\n内容二\n第三章 旧事\n内容三\n第六章 夜奔\n内容四"
    result = split_manuscript(text, {5: "chapter"})
    assert [chapter["title"] for chapter in result["chapters"]] == ["入司", "点卯", "旧事", "夜奔"]


def test_override_promotes_unrecognised_header_and_removes_head_rejection():
    result = split_manuscript("巡夜录\n作者：某某\n第一章 入司\n正文", {1: "chapter"})
    assert result["chapters"][0]["title"] == "巡夜录"
    assert 1 not in [item["line"] for item in result["rejected"]]


def test_override_prose_still_rejects_line():
    text = "第一章 入司\n内容一\n第五章 点卯\n内容二\n第三章 旧事\n内容三\n第六章 夜奔\n内容四"
    result = split_manuscript(text, {5: "prose"})
    rejected = next(item for item in result["rejected"] if item["line"] == 5)
    assert rejected["reason"] == "作者指定为正文"


def test_head_rejection_line_can_be_promoted_after_leading_blank_lines():
    text = "\n卷首闲话，作者在这里写了一段话。\n\n第一章 入司\n内容一\n第二章 点卯\n内容二\n第三章 夜巡\n内容三"
    result = split_manuscript(text)
    row = next(item for item in result["rejected"] if "第一个标题之前" in item["reason"])
    again = split_manuscript(text, {row["line"]: "chapter"})
    assert next(chapter["title"] for chapter in again["chapters"]) == "卷首闲话，作者在这里写了一段话。"


def test_head_rejection_raw_matches_its_reported_line():
    text = "\n卷首闲话，作者在这里写了一段话。\n\n第一章 入司\n内容"
    result = split_manuscript(text)
    row = next(item for item in result["rejected"] if "第一个标题之前" in item["reason"])
    assert row["raw"] == text.split("\n")[row["line"] - 1]
    assert row["raw"]


def test_rejected_lines_are_unique():
    text = "序言\n开篇一段话。\n\n第一章 入司\n内容一\n第二章 点卯\n内容二\n第三章 夜巡\n内容三"
    lines = [item["line"] for item in split_manuscript(text)["rejected"]]
    assert len(lines) == len(set(lines))


def test_bom_before_first_chapter_is_ignored():
    result = split_manuscript("\ufeff第一章 入司\n正文甲\n第二章 点卯\n正文乙\n第三章 夜巡\n正文丙")
    titles = [chapter["title"] for chapter in result["chapters"]]
    assert titles == ["入司", "点卯", "夜巡"]
    assert all("\ufeff" not in title for title in titles)


def test_long_pseudo_heading_is_rejected():
    r = split_manuscript(CASES["AD"]["text"])
    assert r["chapters"][0]["title"] == "未命名"
    assert r["chapters"][0]["text"].startswith("第一章")
    # 挡下来也要看得见：作者认它做标题的那颗按钮长在「没认的行」里。
    assert [(row["line"], row["reason"]) for row in r["rejected"]] == [
        (1, "这一行 62 个字，太长，不像标题（超过 60 字的不自动认）"),
    ]


def test_untitled_manuscript_uses_filename_stem_or_existing_default():
    text = "这是一篇没有章节标题的正文。"

    assert split_manuscript(text, filename="我的小说.txt")["chapters"][0]["title"] == "我的小说"
    assert split_manuscript(text)["chapters"][0]["title"] == "未命名"


def _mixed_txt_fixture_result():
    text = """书名：前言
作者：某某
这是第一章之前的简介。
第一章 少女只想过平静生活
内容一
59这是正文数字行
58这也是正文数字行
57还是正文数字行
第二章 主动出击！
内容二
第三章 来日、往日与旧日
内容三
第四章 这是（试验）？
内容四
第五章 这一行非常非常非常非常非常非常长，比真的标题长得多，超过六十个字符，写到这里还没有写完，再多写几个字，所以仍然只是正文。
7-13"""
    return split_manuscript(text, filename="夹具.txt")


def test_txt_split_recognizes_punctuated_explicit_chapters():
    result = _mixed_txt_fixture_result()
    assert len(result["chapters"]) == 4
    assert [chapter["title"] for chapter in result["chapters"]] == [
        "少女只想过平静生活", "主动出击！", "来日、往日与旧日", "这是（试验）？",
    ]


def test_txt_split_rejects_numeric_body_lines_without_empty_chapters():
    result = _mixed_txt_fixture_result()
    assert all(chapter["wordCount"] > 0 for chapter in result["chapters"])
    assert not any(
        title.startswith(("59", "58", "57", "7-13"))
        for title in [chapter["title"] for chapter in result["chapters"]]
    )


# ~~明写了「第N章」的行也守 30 字，超过就当正文（`test_txt_split_keeps_the_thirty_character_limit`，
# 夹具那一行原来是 36 字的「……超过三十个字符，仍然只是正文。」）。~~
# 作者 09-26 导入《从魔法少女开始独断万古》少了 15 章：「第一百三十三章：一开始就用黑色形态不就好了？（五千字双更求月票」
# 这种带「求月票」尾巴的真标题超过 30 字，连同它的正文并进了上一章。明写行的上限放宽到 60 字；这一条守的仍是
# 「太长就不当标题」，只是线挪到了 60，夹具那一行跟着加长到线外。31–60 字的明写行怎么认、怎么挡，见下面
# `test_long_explicit_chapter_heading_is_its_own_chapter` 那几条。
def test_txt_split_keeps_a_length_limit_on_explicit_headings():
    result = _mixed_txt_fixture_result()
    assert "超过六十个字符" in result["chapters"][-1]["text"]
    assert not any("超过六十个字符" in chapter["title"] for chapter in result["chapters"])


# 作者 09-26 导入《从魔法少女开始独断万古》：392 个「第N章」只认出 377 个，没认的 15 行全超过 30 字，
# 连同正文一起并进了上一章（书里第 129 章正文里就含「第一百三十三章」那一行），预览里连「没认」都不显示。
LONG_EXPLICIT = "第一百三十三章：一开始就用黑色形态不就好了？（五千字双更求月票"


def test_long_explicit_chapter_heading_is_its_own_chapter(tmp_path):
    assert len(LONG_EXPLICIT) == 31
    text = (
        "第一百三十一章 甲\n内容一\n第一百三十二章 乙\n内容二\n"
        f"{LONG_EXPLICIT}\n内容三\n第一百三十四章 丁\n内容四"
    )
    p = tmp_path / "long-explicit.navelstar"
    empty_package(p)
    with TestClient(create_app(p)) as c:
        response = c.post("/import/manuscript", json={"text": text, "overrides": {}})
    assert response.status_code == 200
    assert [(chapter["title"], chapter["text"]) for chapter in load_work(p)["chapters"]] == [
        ("甲", "内容一"),
        ("乙", "内容二"),
        ("一开始就用黑色形态不就好了？（五千字双更求月票", "内容三"),
        ("丁", "内容四"),
    ]


def test_explicit_heading_limit_is_sixty_characters():
    def split_with_third(heading: str) -> dict[str, Any]:
        return split_manuscript(f"第一章 甲\n内容一\n第二章 乙\n内容二\n{heading}\n内容三\n第四章 丁\n内容四")

    at_limit = "第三章 " + "长" * 56
    over_limit = at_limit + "长"
    assert (len(at_limit), len(over_limit)) == (60, 61)
    assert [c["title"] for c in split_with_third(at_limit)["chapters"]] == ["甲", "乙", "长" * 56, "丁"]
    over = split_with_third(over_limit)
    assert [c["title"] for c in over["chapters"]] == ["甲", "乙", "丁"]
    assert [(row["line"], row["reason"]) for row in over["rejected"]] == [
        (5, "这一行 61 个字，太长，不像标题（超过 60 字的不自动认）"),
    ]


# 放宽的只有长度这一道。正文里以「第N章」开头的长句照旧由全书写法统计、编号连续那两道挡——
# 下面两条各钉一道：理由对不上，就是挡住它的换了一道闸。
PROSE_OPENING_WITH_A_CHAPTER = (
    "第三章的时候他就已经知道了，那扇门后面藏着的根本不是什么宝物，而是一段谁也不愿意提起的旧事……"
)


def test_long_prose_opening_with_a_chapter_number_is_held_by_heading_shape():
    assert len(PROSE_OPENING_WITH_A_CHAPTER) == 47
    text = (
        "第一章 甲\n内容一\n第二章 乙\n内容二\n第三章 丙\n内容三\n第四章 丁\n内容四\n"
        f"{PROSE_OPENING_WITH_A_CHAPTER}\n内容四续\n第五章 戊\n内容五"
    )
    result = split_manuscript(text)
    assert [c["title"] for c in result["chapters"]] == ["甲", "乙", "丙", "丁", "戊"]
    assert result["chapters"][3]["text"] == f"内容四\n{PROSE_OPENING_WITH_A_CHAPTER}\n内容四续"
    assert [(row["line"], row["reason"]) for row in result["rejected"]] == [
        (9, "这种写法全书只出现 1 次，不像本书的章节写法"),
    ]


def test_long_prose_opening_with_a_chapter_number_is_held_by_numbering():
    # 全书标题都不带分隔（「第一章甲」），这句和它们是同一种写法，写法统计放它过去；
    # 挡住它的是编号：夹在第四章和第五章之间的「第二章」是回头引用。
    prose = PROSE_OPENING_WITH_A_CHAPTER.replace("第三章", "第二章")
    text = (
        "第一章甲\n内容一\n第二章乙\n内容二\n第三章丙\n内容三\n第四章丁\n内容四\n"
        f"{prose}\n第五章戊\n内容五"
    )
    result = split_manuscript(text)
    assert [c["title"] for c in result["chapters"]] == ["甲", "乙", "丙", "丁", "戊"]
    assert [(row["line"], row["reason"]) for row in result["rejected"]] == [
        (9, "编号回退后又接回原序列，视为正文引用"),
    ]


# 被长度挡掉的行不能悄悄消失：进「没认的行」、带理由，作者认它就是标题。
LONG_UNNUMBERED = "番外 那一年长街尽头的司门前站着一个很久很久都没有动过的程序员老鸦"


def test_unnumbered_line_held_by_length_is_listed_in_preview_and_can_be_promoted(tmp_path):
    assert len(LONG_UNNUMBERED) == 33
    text = f"第一章 甲\n内容一\n第二章 乙\n内容二\n{LONG_UNNUMBERED}\n那年的事\n第三章 丙\n内容三"
    p = tmp_path / "long-unnumbered.navelstar"
    empty_package(p)
    with TestClient(create_app(p)) as c:
        preview = c.post("/import/manuscript/preview", json={"text": text, "overrides": {}}).json()
        promoted = c.post("/import/manuscript/preview", json={"text": text, "overrides": {"5": "chapter"}}).json()
    assert [c["title"] for c in preview["chapters"]] == ["甲", "乙", "丙"]
    assert [(row["line"], row["text"], row["reason"]) for row in preview["rejected"]] == [
        (5, LONG_UNNUMBERED, "这一行 33 个字，太长，不像标题（超过 30 字的不自动认）"),
    ]
    assert [c["title"] for c in promoted["chapters"]] == ["甲", "乙", LONG_UNNUMBERED, "丙"]
    assert promoted["rejected"] == []


def test_lines_held_by_length_do_not_vote_on_the_books_heading_style():
    # 太长的行只是为了让作者看得见，不算进「全书用的是哪种写法」：
    # 一句 60 字以外、以「第一章」开头的正文，不能让全书的纯数字标题被当成「本书已采用第N章写法」的正文；
    long_prose = "第一章" + "那" * 60
    numbered = split_manuscript(f"1 入司\n内容一\n{long_prose}\n2 点卯\n内容二\n3 夜巡\n内容三")
    assert [c["title"] for c in numbered["chapters"]] == ["入司", "点卯", "夜巡"]
    # 一行太长的「十三……」也不能替两行不带分隔的「十一入司」「十二点卯」凑够三次。
    compact = split_manuscript(f"十一入司\n内容一\n十二点卯\n内容二\n十三{'长' * 40}\n内容三")
    assert compact["chapters"][0]["title"] == "未命名"
    assert [row["reason"] for row in compact["rejected"]][:2] == [
        "这种写法全书只出现 2 次，不像本书的章节写法",
        "这种写法全书只出现 2 次，不像本书的章节写法",
    ]


# 标题全不带分隔的书（「第一章甲」），正文里的「第一节课……」和标题是同一种写法，写法统计放它过去；
# 按单位频次分卷那一步又把少见的「节」判成了卷，编号闸门只拿卷和卷比，查不到（09-26 be-import-long 报的风险）。
PROSE_LESSON_SHORT = "第一节课上完的时候，她看见了窗外的江思。"
PROSE_LESSON_LONG = "第四节课是体育课，本身也是上不上都无所谓，加上她还有灾策局的特殊请假。"
COMPACT_TITLES = ["标题一", "标题二", "标题三", "标题四", "标题五", "标题六", "标题七", "标题八"]


def _compact_book_with_lessons(after: dict[int, list[str]]) -> str:
    lines: list[str] = []
    for index, number in enumerate("一二三四五六七八", 1):
        lines += [f"第{number}章标题{number}", f"内容{number}", *after.get(index, [])]
    return "\n".join(lines)


def test_prose_lessons_side_by_side_in_a_compact_book_are_not_volumes():
    assert (len(PROSE_LESSON_SHORT), len(PROSE_LESSON_LONG)) == (20, 35)
    result = split_manuscript(_compact_book_with_lessons({5: [PROSE_LESSON_SHORT, PROSE_LESSON_LONG]}))
    assert result["volumes"] == []
    assert [c["title"] for c in result["chapters"]] == COMPACT_TITLES
    assert result["chapters"][4]["text"] == f"内容五\n{PROSE_LESSON_SHORT}\n{PROSE_LESSON_LONG}"
    assert [(row["line"], row["reason"]) for row in result["rejected"]] == [
        (11, "编号回退后又接回原序列，视为正文引用"),
        (12, "编号回退后又接回原序列，视为正文引用"),
    ]


def test_prose_lessons_in_different_chapters_of_a_compact_book_are_not_volumes():
    result = split_manuscript(_compact_book_with_lessons({3: [PROSE_LESSON_SHORT], 6: [PROSE_LESSON_LONG]}))
    assert result["volumes"] == []
    assert [c["title"] for c in result["chapters"]] == COMPACT_TITLES
    assert [(row["line"], row["reason"]) for row in result["rejected"]] == [
        (7, "编号回退后又接回原序列，视为正文引用"),
        (14, "编号回退后又接回原序列，视为正文引用"),
    ]


def _volume_outline(result: dict[str, Any]) -> list[tuple[str, list[str]]]:
    return [(v["title"], [c["title"] for c in v["chapters"]]) for v in result["volumes"]]


def test_book_with_volumes_and_chapters_keeps_its_volumes():
    result = split_manuscript(
        "第一卷 青绫\n第一章 入司\n内容一\n第二章 点卯\n内容二\n"
        "第二卷 长街\n第三章 夜奔\n内容三\n第四章 归司\n内容四"
    )
    assert _volume_outline(result) == [("青绫", ["入司", "点卯"]), ("长街", ["夜奔", "归司"])]
    assert [c["title"] for c in result["chapters"]] == ["入司", "点卯", "夜奔", "归司"]


def test_book_whose_volumes_are_written_as_chapters_keeps_them_with_or_without_separator():
    # 「章」当卷、「节」当章的书（契约用例 AI 那种），带分隔和不带分隔都一样：「章」先出现，它是卷。
    for text in [
        "第一章 旧档\n第一节 入司\n内容一\n第二节 名册\n内容二\n第二章 新档\n第三节 点卯\n内容三",
        "第一章旧档\n第一节入司\n内容一\n第二节名册\n内容二\n第二章新档\n第三节点卯\n内容三",
    ]:
        assert _volume_outline(split_manuscript(text)) == [("旧档", ["入司", "名册"]), ("新档", ["点卯"])], text


def test_txt_split_does_not_import_preamble_as_first_chapter():
    result = _mixed_txt_fixture_result()
    assert result["chapters"][0]["line"] == 4
    assert any("第一个标题之前" in item["reason"] for item in result["rejected"])


def test_numeric_only_books_keep_the_numeric_fallback_but_reject_punctuated_body_numbers():
    text = """101 第一章
内容一
102 第二章
内容二
103 第三章
内容三
51正文数字！
52正文数字！
53正文数字！"""
    result = split_manuscript(text, filename="纯数字.txt")
    assert [chapter["title"] for chapter in result["chapters"]] == ["第一章", "第二章", "第三章"]
    assert not any("正文数字" in chapter["title"] for chapter in result["chapters"])


def empty_package(p):
    create_package(
        p,
        {
            "title": "书",
            "volumes": [],
            "chapters": [],
            "timeNodes": [],
            "lines": [],
            "nodes": [],
            "concepts": [],
            "relations": [],
            "materials": [],
        },
    )


def test_txt_chapter_title_strips_number_with_or_without_separator() -> None:
    result = split_manuscript(
        "第一章 少女只想过平静生活\n正文一\n"
        "第六十七章好狠的自己。\n正文二\n"
        "　　第六十三章狂赌深渊——赌神夏尔。\n正文三\n"
        "第六十四章还有一个标题\n正文四"
    )
    titles = [chapter["title"] for chapter in result["chapters"]]

    assert "少女只想过平静生活" in titles
    assert "好狠的自己。" in titles
    assert "狂赌深渊——赌神夏尔。" in titles


def test_txt_chapter_without_title_falls_back_to_shared_normalizer() -> None:
    result = split_manuscript("第五章\n正文")
    assert result["chapters"][0]["title"] == ""
    assert result["chapters"][0]["title"] != "第五章"


def test_txt_volume_title_strips_number_without_separator() -> None:
    compact = [_candidate(line, index) for index, line in enumerate(
        ["第一卷 序幕", "第二卷序幕", "第三卷终幕"], 1
    )]
    assert [candidate["title"] for candidate in compact if candidate] == ["序幕", "序幕", "终幕"]


def test_txt_title_decorations_preserve_paired_body_punctuation() -> None:
    cases = {
        "第一章 （第一章）": "第一章",
        "第一章 查理银行标准差事（一更）": "查理银行标准差事（一更）",
        "第一章 Girl Bank Caper（二更）": "Girl Bank Caper（二更）",
        "第一章 奸商系统！！！（三更": "奸商系统！！！（三更",
        "第一章 平静中的暗潮（第五更": "平静中的暗潮（第五更",
        "第一章 标题）": "标题）",
        "第一章 “引号标题”": "引号标题",
        "第一章 ‘单引号标题’": "单引号标题",
        "第一章 「书名标题」": "书名标题",
        "第一章 『内文标题』": "内文标题",
        "第一章 《卷名标题》": "卷名标题",
    }
    for raw, expected in cases.items():
        candidate = _candidate(raw, 1)
        assert candidate is not None
        assert candidate["title"] == expected, raw


def test_txt_title_decorations_strip_only_an_outer_pair() -> None:
    for raw in ["第一章 （第一章）", "第一章 “引号标题”", "第一章 「书名标题」"]:
        candidate = _candidate(raw, 1)
        assert candidate is not None
        assert candidate["title"] not in {raw.split("章", 1)[1].strip(), ""}


def test_txt_compact_chapter_still_strips_the_chapter_number() -> None:
    candidate = _candidate("第六十七章好狠的自己。", 1)
    assert candidate is not None
    assert candidate["title"] == "好狠的自己。"


# Numbered units surrender their prefix; special headings are names themselves.
def test_prologue_heading_keeps_its_title() -> None:
    result = split_manuscript("序章\n正文")
    assert result["chapters"][0]["title"] == "序章"


def test_wedge_heading_keeps_its_title() -> None:
    result = split_manuscript("楔子\n正文")
    assert result["chapters"][0]["title"] == "楔子"


def test_bare_volume_heading_keeps_its_title() -> None:
    result = split_manuscript("第二卷\n第一章\n正文")
    assert result["volumes"][0]["title"] == "第二卷"


def test_bare_chapter_number_imports_with_empty_title() -> None:
    result = split_manuscript("第三章\n正文")
    assert result["chapters"][0]["title"] == ""


def test_hui_numbered_manuscript_imports_titles_without_numbers() -> None:
    result = split_manuscript(
        "第一回 入司\n夜雨敲窗。\n第二回 名册\n灯下翻页。\n第三回\n天明收笔。"
    )

    assert [chapter["title"] for chapter in result["chapters"]] == [
        "入司",
        "名册",
        "",
    ]
    assert [chapter["text"] for chapter in result["chapters"]] == [
        "夜雨敲窗。",
        "灯下翻页。",
        "天明收笔。",
    ]


def test_hua_numbered_manuscript_imports_titles_without_numbers() -> None:
    result = split_manuscript(
        "第一话 入司\n檐铃轻响。\n第二话 名册\n烛火将熄。"
    )

    assert [chapter["title"] for chapter in result["chapters"]] == ["入司", "名册"]
    assert [chapter["text"] for chapter in result["chapters"]] == [
        "檐铃轻响。",
        "烛火将熄。",
    ]


def test_preview_word_count_uses_javascript_whitespace() -> None:
    result = split_manuscript("第一章\n\u3000\n\t\ufeff第二章\n正文")
    assert result["chapters"][0]["wordCount"] == 0
    assert result["chapters"][1]["wordCount"] == 2


def test_preview_full_text_and_hash_only_are_equivalent(tmp_path):
    p = tmp_path / "preview.navelstar"
    empty_package(p)
    text = "第一章 新章\n正文。\n第二章 旧章\n正文。"
    with TestClient(create_app(p)) as c:
        full = c.post("/import/manuscript/preview", json={"text": text, "overrides": {}})
        hashed = c.post(
            "/import/manuscript/preview",
            json={"textHash": ManuscriptPreviewCache.text_hash(text), "overrides": {}},
        )
    assert full.status_code == hashed.status_code == 200
    assert full.json()["textHash"] == hashed.json()["textHash"] == ManuscriptPreviewCache.text_hash(text)
    assert hashed.json() == full.json()


def test_preview_hash_only_reuses_text_but_resplits_with_current_filename(tmp_path):
    p = tmp_path / "preview-filename.navelstar"
    empty_package(p)
    text = "这是一篇没有章节标题的正文。"
    text_hash = ManuscriptPreviewCache.text_hash(text)
    with TestClient(create_app(p)) as c:
        first = c.post(
            "/import/manuscript/preview",
            json={"text": text, "filename": "第一本.txt", "overrides": {}},
        )
        second = c.post(
            "/import/manuscript/preview",
            json={"textHash": text_hash, "filename": "第二本.txt", "overrides": {}},
        )
    assert first.status_code == second.status_code == 200
    assert first.json()["textHash"] == second.json()["textHash"] == text_hash
    assert first.json()["chapters"][0]["title"] == "第一本"
    assert second.json()["chapters"][0]["title"] == "第二本"


def test_preview_omits_text_from_flat_and_nested_chapters_but_keeps_metadata(tmp_path):
    p = tmp_path / "preview-thin.navelstar"
    empty_package(p)
    text = "前置行\n第一卷 新卷\n第一章 新章\n正文甲\n第二章 旧章\n正文乙"
    with TestClient(create_app(p)) as c:
        response = c.post("/import/manuscript/preview", json={"text": text, "overrides": {}})
    assert response.status_code == 200
    payload = response.json()
    assert all("text" not in chapter for chapter in payload["chapters"])
    assert all(
        "text" not in chapter
        for volume in payload["volumes"]
        for chapter in volume["chapters"]
    )
    assert [(chapter["wordCount"], chapter["firstLine"], chapter["title"], chapter["line"])
            for chapter in payload["chapters"]] == [
        (3, "正文甲", "新章", 3),
        (3, "正文乙", "旧章", 5),
    ]
    assert payload["rejected"] == [{
        "line": 1,
        "raw": "前置行",
        "text": "前置行",
        "accepted": False,
        "reason": "第一个标题之前的内容，默认不导入；认它做标题就会作为第一章带进来",
    }]


def test_import_writes_original_manuscript_body_without_preview_slimming(tmp_path):
    p = tmp_path / "import-body.navelstar"
    empty_package(p)
    text = "第一章 新章\n正文甲\n含有 emoji 😀 和全角标点！\n第二章 旧章\n正文乙\n末行"
    with TestClient(create_app(p)) as c:
        response = c.post("/import/manuscript", json={"text": text, "overrides": {}})
    assert response.status_code == 200
    assert [chapter["text"] for chapter in load_work(p)["chapters"]] == [
        "正文甲\n含有 emoji 😀 和全角标点！",
        "正文乙\n末行",
    ]


def test_preview_never_creates_history_snapshot(tmp_path):
    p = tmp_path / "preview-no-history.navelstar"
    empty_package(p)
    text = "第一章 新章\n正文。"
    with TestClient(create_app(p)) as c:
        before = c.get("/history")
        full = c.post("/import/manuscript/preview", json={"text": text, "overrides": {}})
        cached = c.post("/import/manuscript/preview", json={"textHash": ManuscriptPreviewCache.text_hash(text), "overrides": {}})
        missing = c.post("/import/manuscript/preview", json={"textHash": "0" * 64, "overrides": {}})
        after = c.get("/history")
    assert before.status_code == after.status_code == 200
    assert full.status_code == cached.status_code == 200
    assert missing.status_code == 404
    assert after.json() == before.json()


def test_history_guard_skips_preview_with_trailing_slash(tmp_path, monkeypatch):
    from backend.app import history_write_guard

    p = tmp_path / "preview-trailing-slash.navelstar"
    empty_package(p)
    calls = []
    monkeypatch.setattr("backend.book_write.before_book_write", lambda package: calls.append(package))
    app = create_app(p)
    # 打不打点看路由上的标记（SPLITROUTES：~~按路径字符串比~~）：真请求进路由时 FastAPI 把匹配到的那条放进 scope["route"]，这里照样放。
    from fastapi.routing import APIRoute
    route = next(r for r in app.routes if isinstance(r, APIRoute) and r.path == "/import/manuscript/preview")
    request = Request({"type": "http", "method": "POST", "path": "/import/manuscript/preview/", "query_string": b"", "headers": [], "scheme": "http", "server": ("test", 80), "client": ("test", 1), "app": app, "route": route})
    import asyncio
    asyncio.run(history_write_guard(request))
    assert calls == []


def test_preview_hash_only_missing_text_is_explicit_client_error(tmp_path):
    p = tmp_path / "preview-missing.navelstar"
    empty_package(p)
    with TestClient(create_app(p)) as c:
        response = c.post("/import/manuscript/preview", json={"textHash": "0" * 64, "overrides": {}})
    assert response.status_code == 404
    assert response.json() == {
        "error": "preview_text_not_found",
        "detail": "预览原文已不在服务进程中，请重新上传原文",
    }


def test_preview_override_change_recomputes_from_cached_text(tmp_path):
    p = tmp_path / "preview-overrides.navelstar"
    empty_package(p)
    text = "第一章入司\n正文。\n第二章点卯\n正文。"
    with TestClient(create_app(p)) as c:
        full = c.post("/import/manuscript/preview", json={"text": text, "overrides": {}})
        changed = c.post(
            "/import/manuscript/preview",
            json={"textHash": ManuscriptPreviewCache.text_hash(text), "overrides": {1: "chapter", 3: "chapter"}},
        )
    assert changed.status_code == 200
    assert [chapter["title"] for chapter in changed.json()["chapters"]] == ["第一章入司", "第二章点卯"]
    assert changed.json() != full.json()


def test_preview_cache_expires_entries_after_ttl():
    now = [0.0]
    cache = ManuscriptPreviewCache(capacity=2, ttl_seconds=10, clock=lambda: now[0])
    text_hash, _ = cache.preview(text="第一章 入司\n正文", text_hash=None, overrides={})
    now[0] = 9
    assert cache.preview(text=None, text_hash=text_hash, overrides={})[0] == text_hash
    now[0] = 20
    with pytest.raises(PreviewTextMissingError):
        cache.preview(text=None, text_hash=text_hash, overrides={})


def test_preview_cache_evicts_least_recently_used_entry():
    now = [0.0]
    cache = ManuscriptPreviewCache(capacity=2, ttl_seconds=100, clock=lambda: now[0])
    hashes = [cache.preview(text=f"第一章 {i}\n正文", text_hash=None, overrides={})[0] for i in range(3)]
    with pytest.raises(PreviewTextMissingError):
        cache.preview(text=None, text_hash=hashes[0], overrides={})
    assert cache.preview(text=None, text_hash=hashes[1], overrides={})[0] == hashes[1]


def test_preview_cache_evicts_by_utf8_bytes_and_does_not_retain_oversized_text():
    now = [0.0]
    cache = ManuscriptPreviewCache(
        max_bytes=10,
        max_entry_bytes=8,
        ttl_seconds=100,
        clock=lambda: now[0],
    )
    first = "甲甲"  # 6 UTF-8 bytes
    second = "乙乙"  # 6 UTF-8 bytes; the oldest entry must make room.
    first_hash = cache.preview(text=first, text_hash=None, overrides={})[0]
    second_hash = cache.preview(text=second, text_hash=None, overrides={})[0]
    with pytest.raises(PreviewTextMissingError):
        cache.preview(text=None, text_hash=first_hash, overrides={})
    assert cache.preview(text=None, text_hash=second_hash, overrides={})[0] == second_hash

    oversized = "丙" * 3  # 9 UTF-8 bytes, above the single-source limit.
    oversized_hash = cache.preview(text=oversized, text_hash=None, overrides={})[0]
    with pytest.raises(PreviewTextMissingError):
        cache.preview(text=None, text_hash=oversized_hash, overrides={})


def test_preview_and_import_share_split_result_and_import_appends(tmp_path):
    p = tmp_path / "i.navelstar"
    empty_package(p)
    text = "第一卷 新卷\n第一章 新章\n正文导入。"
    expected = split_manuscript(text)
    with TestClient(create_app(p)) as c:
        preview = c.post("/import/manuscript/preview", json={"text": text, "overrides": {}})
        imported = c.post("/import/manuscript", json={"text": text, "overrides": {}})
    assert preview.status_code == imported.status_code == 200
    w = load_work(p)
    assert w["volumes"][-1]["title"] == expected["volumes"][0]["title"]
    assert w["chapters"][-1]["text"] == "正文导入。"


def test_preview_and_import_use_the_same_filename_for_untitled_text(tmp_path):
    p = tmp_path / "filename.navelstar"
    empty_package(p)
    text = "这是一篇没有章节标题的正文。"
    payload = {"text": text, "filename": "我的小说.txt", "overrides": {}}
    with TestClient(create_app(p)) as c:
        preview = c.post("/import/manuscript/preview", json=payload)
        imported = c.post("/import/manuscript", json=payload)
    assert preview.status_code == imported.status_code == 200
    assert preview.json()["chapters"][0]["title"] == "我的小说"
    assert load_work(p)["chapters"][-1]["title"] == "我的小说"


def test_import_override_is_used_for_database_write(tmp_path):
    p = tmp_path / "o.navelstar"
    empty_package(p)
    text = "第一章入司\n正文。\n第二章点卯\n正文。"
    with TestClient(create_app(p)) as c:
        response = c.post(
            "/import/manuscript", json={"text": text, "overrides": {1: "chapter", 3: "chapter"}}
        )
    assert response.status_code == 200
    # Database import preserves the same no-separator names chosen by the preview override.
    assert [x["title"] for x in load_work(p)["chapters"]] == [
        "第一章入司",
        "第二章点卯",
    ]


def test_import_failure_is_atomic(tmp_path, monkeypatch):
    p = tmp_path / "a.navelstar"
    empty_package(p)
    from backend import manuscript

    original = manuscript._save_chapter_text_conn
    calls = 0

    def fail(conn, chapter_id, text):
        nonlocal calls
        calls += 1
        if calls == 2:
            raise RuntimeError("injected import failure")
        return original(conn, chapter_id, text)

    monkeypatch.setattr(manuscript, "_save_chapter_text_conn", fail)
    with TestClient(create_app(p), raise_server_exceptions=False) as c:
        response = c.post(
            "/import/manuscript",
            json={"text": "第一章 一\n正文。\n第二章 二\n正文。", "overrides": {}},
        )
    assert response.status_code == 500
    assert load_work(p)["chapters"] == []


def test_import_records_before_import_before_write(tmp_path, monkeypatch):
    p = tmp_path / "b.navelstar"
    empty_package(p)
    import backend.routes.transfer as m  # 导入正文那条搬进了 routes/transfer.py（SPLITROUTES）
    from backend.history import before_import as before
    from backend.txt_import import import_manuscript as writer

    events = []
    def record_before(path: str) -> Any:
        events.append("before")
        return before(path)
    monkeypatch.setattr(m, "before_import", record_before)
    def record_write(
        path: str,
        text: str,
        overrides: dict[int, str],
        filename: str = "未命名.txt",
    ) -> Any:
        events.append("write")
        return writer(path, text, overrides, filename)
    monkeypatch.setattr(m, "import_manuscript", record_write)
    with TestClient(create_app(p)) as c:
        response = c.post(
            "/import/manuscript", json={"text": "第一章 入司\n正文。", "overrides": {}}
        )
    assert response.status_code == 200
    assert events == ["before", "write"]
