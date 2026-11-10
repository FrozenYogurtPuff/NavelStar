"""TXT 导入认标题（单子 order-be-txt 一、三，EXP-BATCH3 单 8 · T1 / T10）。

一（T1）：「楔子 风起」「序章 血夜」「番外 中秋」「尾声 归来」「后记 写在最后」这种「关键字 + 空格 + 标题」~~被当成弱写法~~（特殊标题的正则
`\\s*` 把空格吃了，后面那一截就不像隔开的了）：全书只有一处就不认——它是第一个标题时前面那段整段不导入，在书中间就并进上一章。
「番外篇 中秋」标题成了「篇 中秋」。开头那一段不导入时，预览要一定说出来。

三（T10）：编号检查把真章节当成正文里的引用——书中间的「番外一」（拿它自己的号去比「第N章」那一串）、「第十章 决战（上）/（下）」的
（下）、重号笔误「第十章 乙 / 第十章 丙」；反过来开头的目录每一行都认、变成 N 个空章。

四（EXP-BATCH9 单 27 · R7 / R8）：「番外一 中秋，月圆」「尾声 归来！」这种关键字隔开了、标题里带标点的~~连候选都不是~~（标点那一道在算隔没隔开
之前一刀切），书中间、书末悄悄并进上一章、预览里也看不出；章号带括号的~~剥装饰时成对的括号被拆掉一半~~（「【第1章】标题1」成了「】标题1」），
`[ ]`、（ ）打头的整本书一章都认不出。写法照 exp 两个探针（`exp-batch8-evidence/r/probe_txt_split.py`、`probe_txt_brackets.py`）。
"""
from __future__ import annotations

from typing import Any

import pytest

from backend.txt_import import split_manuscript


def _titles(result: dict[str, Any]) -> list[str]:
    return [chapter["title"] for chapter in result["chapters"]]


def _rejected(result: dict[str, Any]) -> list[tuple[int, str]]:
    return [(row["line"], row["text"]) for row in result["rejected"]]


# —— 一：关键字 + 空格 + 标题，单独一处也认 ——


def test_a_single_wedge_heading_with_a_title_opens_the_book_and_its_text_is_imported() -> None:
    result = split_manuscript("楔子 风起\n那一夜，长街尽头起了火。\n第一卷 风起\n第一章 入司\n林七第一次走进巡夜司。\n第二章 点卯\n点卯的鼓声响了三遍。")
    assert _titles(result) == ["楔子 风起", "入司", "点卯"]
    assert result["chapters"][0]["text"] == "那一夜，长街尽头起了火。"
    assert result["rejected"] == []


def test_a_single_prologue_heading_with_a_title_is_a_chapter() -> None:
    result = split_manuscript("序章 血夜\n那一夜，长街尽头起了火。\n第一章 入司\n林七第一次走进巡夜司。\n第二章 点卯\n正文。")
    assert _titles(result) == ["序章 血夜", "入司", "点卯"]
    assert result["rejected"] == []


def test_extra_epilogue_and_afterword_with_titles_in_the_middle_and_at_the_end_are_their_own_chapters() -> None:
    lines = [
        "第一章 入司", "正文一。",
        "番外 中秋", "中秋那天，大家吃了月饼。",
        "第二章 点卯", "正文二。",
        "尾声 归来", "他回来了。",
        "后记 写在最后", "谢谢读到这里。",
    ]
    result = split_manuscript("\n".join(lines))
    assert _titles(result) == ["入司", "番外 中秋", "点卯", "尾声 归来", "后记 写在最后"]
    # 没并进上一章：上一章的正文里没有它。
    assert result["chapters"][0]["text"] == "正文一。" and result["chapters"][2]["text"] == "正文二。"
    assert result["rejected"] == []


def test_an_extra_part_heading_keeps_its_whole_name() -> None:
    result = split_manuscript("第一章 入司\n正文。\n番外篇 中秋\n中秋那天。\n第二章 点卯\n正文。")
    assert _titles(result) == ["入司", "番外篇 中秋", "点卯"]


def test_the_separated_forms_that_already_worked_still_work() -> None:
    result = split_manuscript("楔子：风起\n序幕。\n第一章 入司\n正文。\n番外一 中秋\n中秋。\n第二章 点卯\n正文。\n尾声\n完。")
    assert _titles(result) == ["楔子：风起", "入司", "番外一 中秋", "点卯", "尾声"]
    assert result["rejected"] == []


def test_a_keyword_glued_to_a_word_is_still_not_a_heading_on_its_own() -> None:
    # 「后记得」「序章节」这种关键字后面直接接字的，照旧算没隔开（弱写法，全书一处不认）。
    result = split_manuscript("第一章 入司\n正文。\n后记得\n第二章 点卯\n正文。")
    assert _titles(result) == ["入司", "点卯"]
    assert [row["text"] for row in result["rejected"]] == ["后记得"]


# —— 一：开头那一段不导入时一定说 ——


def test_when_the_opening_is_left_out_the_preview_says_so_even_if_its_first_line_looked_like_a_heading() -> None:
    # 「前言」这一种照旧是弱写法、全书一处不认；它和下面那一段在第一个标题之前，默认不导入——那一行的原因里要说出来。
    result = split_manuscript("前言\n这本书写给夜里不睡的人。\n第一章 入司\n正文。\n第二章 点卯\n正文。")
    assert _titles(result) == ["入司", "点卯"]
    (row,) = result["rejected"]
    assert row["line"] == 1 and row["text"] == "前言"
    assert "全书只出现 1 次" in row["reason"]
    assert "第一个标题之前的内容，默认不导入" in row["reason"], row["reason"]


def test_an_opening_without_a_heading_like_line_is_still_said_once() -> None:
    result = split_manuscript("作品简介：一本很长的书。\n第一章 入司\n正文。")
    assert [(row["line"], row["reason"]) for row in result["rejected"]] == [
        (1, "第一个标题之前的内容，默认不导入；认它做标题就会作为第一章带进来"),
    ]


# —— 三：编号检查不把真章节并进上一章 ——


def test_a_numbered_extra_in_the_middle_is_not_checked_against_the_chapter_numbers() -> None:
    result = split_manuscript("第四十九章 甲\n正文。\n第五十章 乙\n正文。\n番外一 中秋\n中秋那天。\n第五十一章 丙\n正文。")
    assert _titles(result) == ["甲", "乙", "番外一 中秋", "丙"]
    assert result["rejected"] == []


def test_the_second_half_of_a_chapter_split_in_two_is_its_own_chapter() -> None:
    result = split_manuscript("第九章 前夜\n正文。\n第十章 决战（上）\n上半场。\n第十章 决战（下）\n下半场。\n第十一章 余波\n正文。")
    assert _titles(result) == ["前夜", "决战（上）", "决战（下）", "余波"]
    assert result["chapters"][2]["text"] == "下半场。"
    assert result["rejected"] == []


def test_a_repeated_number_with_a_different_title_is_kept_as_a_chapter() -> None:
    result = split_manuscript("第九章 甲\n正文。\n第十章 乙\n乙的正文。\n第十章 丙\n丙的正文。\n第十二章 丁\n正文。")
    assert _titles(result) == ["甲", "乙", "丙", "丁"]
    assert result["rejected"] == []


def test_a_repeated_heading_with_the_same_title_and_a_number_going_back_are_still_read_as_quotes() -> None:
    same = split_manuscript("第九章 甲\n正文。\n第十章 乙\n正文。\n第十章 乙\n这一行是引用。\n第十一章 丙\n正文。")
    assert _titles(same) == ["甲", "乙", "丙"]
    assert [(row["line"], row["reason"]) for row in same["rejected"]] == [(5, "编号回退后又接回原序列，视为正文引用")]
    back = split_manuscript("第五章 甲\n正文。\n第三章 乙\n引用。\n第六章 丙\n正文。")
    assert _titles(back) == ["甲", "丙"]


# —— 三：开头的目录不变成空章 ——


def _with_toc(count: int) -> str:
    toc = ["《巡夜录》", "目录"] + [f"第{i}章 标题{i}" for i in range(1, count + 1)]
    body: list[str] = []
    for i in range(1, count + 1):
        # 正文别用「第N章的……」开头：那是「第N章」紧贴着字的写法，全书五处就够认成标题（不是这一条要问的）。
        body += [f"第{i}章 标题{i}", f"标题{i}的正文。"]
    return "\n".join(toc + body)


def test_a_table_of_contents_at_the_start_does_not_become_empty_chapters() -> None:
    result = split_manuscript(_with_toc(5))
    assert _titles(result) == [f"标题{i}" for i in range(1, 6)]
    assert [chapter["text"] for chapter in result["chapters"]] == [f"标题{i}的正文。" for i in range(1, 6)]
    # 目录那几行进「像标题但没认的行」、说清是目录；开头那一段（书名、「目录」两个字）照旧说默认不导入。
    toc_rows = [row for row in result["rejected"] if row["line"] >= 3]
    assert [row["text"] for row in toc_rows] == [f"第{i}章 标题{i}" for i in range(1, 6)]
    assert all("目录" in row["reason"] for row in toc_rows), [row["reason"] for row in toc_rows]
    assert any(row["line"] == 1 and "默认不导入" in row["reason"] for row in result["rejected"])


def test_a_table_of_contents_with_volumes_is_left_out_as_one_block() -> None:
    toc = ["目录", "第一卷 风起", "第一章 入司", "第二章 点卯", "第二卷 云涌", "第三章 夜奔"]
    body = ["第一卷 风起", "第一章 入司", "正文一。", "第二章 点卯", "正文二。", "第二卷 云涌", "第三章 夜奔", "正文三。"]
    result = split_manuscript("\n".join(toc + body))
    assert [volume["title"] for volume in result["volumes"]] == ["风起", "云涌"]
    assert [(chapter["title"], chapter["volumeIndex"], chapter["text"]) for chapter in result["chapters"]] == [
        ("入司", 0, "正文一。"), ("点卯", 0, "正文二。"), ("夜奔", 1, "正文三。"),
    ]


def test_headings_with_no_text_that_are_not_repeated_later_are_still_chapters() -> None:
    # 开头一串空的、后面没有原样再出现：不是目录，照旧是章（作者先列了几个空章节占位）。
    result = split_manuscript("第一章 入司\n第二章 点卯\n第三章 夜奔\n夜奔的正文。")
    assert _titles(result) == ["入司", "点卯", "夜奔"]
    assert result["rejected"] == []


# —— 四：带标点的番外 / 尾声 / 楔子（R7）、章号带括号（R8） ——


def _chapter_body(n: int) -> str:
    return "\n".join(f"这是第{n}章的正文，第{k}段。" for k in range(1, 4))


def _chapters(numbers: range, heading: str = "第{n}章 标题{n}") -> str:
    return "".join(f"{heading.format(n=n)}\n{_chapter_body(n)}\n" for n in numbers)


@pytest.mark.parametrize(("text", "titles", "own"), [
    (_chapters(range(1, 6)) + "番外一 中秋，月圆\n番外的正文。\n", ["标题1", "标题2", "标题3", "标题4", "标题5", "番外一 中秋，月圆"], "番外的正文。"),
    (_chapters(range(1, 6)) + "尾声 归来！\n尾声的正文。\n", ["标题1", "标题2", "标题3", "标题4", "标题5", "尾声 归来！"], "尾声的正文。"),
    ("楔子 风起，云涌\n楔子的正文。\n" + _chapters(range(1, 6)), ["楔子 风起，云涌", "标题1", "标题2", "标题3", "标题4", "标题5"], "楔子的正文。"),
    (_chapters(range(1, 3)) + "番外 小剧场，上\n番外正文。\n" + _chapters(range(3, 5)), ["标题1", "标题2", "番外 小剧场，上", "标题3", "标题4"], "番外正文。"),
], ids=["tail-extra-comma", "tail-epilogue-bang", "head-prologue-comma", "mid-extra-comma"])
def test_a_separated_keyword_heading_with_punctuation_is_its_own_chapter(text: str, titles: list[str], own: str) -> None:
    """R7：关键字后面隔开了的，标题里带逗号、感叹号也认（同「第N章 你好，世界」），自成一章；上一章的正文里没有它，它自己的正文对。
    变异点：标点那一道照旧在算隔没隔开之前一刀切——番外、尾声并进上一章，楔子那一段整段不导入。"""
    result = split_manuscript(text, filename="probe.txt")
    assert _titles(result) == titles
    special = titles.index(next(title for title in titles if not title.startswith("标题")))
    assert result["chapters"][special]["text"] == own
    if special > 0:
        assert result["chapters"][special - 1]["text"] == _chapter_body(special)
    assert result["rejected"] == []


def test_a_keyword_glued_to_a_long_sentence_in_the_text_is_still_not_a_chapter() -> None:
    """负例：正文里关键字紧贴着字的长句（「尾声来了，大家都散了。」）照旧是弱写法、不认——不成章、也不列进没认的行，留在它那一章的正文里。
    变异点：放宽过头，紧贴关键字的长句也认。"""
    text = _chapters(range(1, 3)) + "尾声来了，大家都散了。\n" + _chapters(range(3, 5))
    result = split_manuscript(text, filename="probe.txt")
    assert _titles(result) == ["标题1", "标题2", "标题3", "标题4"]
    assert result["chapters"][1]["text"].endswith("尾声来了，大家都散了。")
    assert result["rejected"] == []


def test_a_separated_keyword_line_that_is_too_long_is_listed_not_cut() -> None:
    """长度那道照旧：关键字隔开了、带标点、超过 30 字的不自动认，列进没认的行（作者可以提为章），不切。"""
    long_line = "番外 " + "这一回说的是，" * 5
    text = _chapters(range(1, 3)) + long_line + "\n番外正文。\n"
    result = split_manuscript(text, filename="probe.txt")
    assert _titles(result) == ["标题1", "标题2"]
    assert [(row["text"], "太长" in row["reason"]) for row in result["rejected"]] == [(long_line.strip(), True)]


@pytest.mark.parametrize("heading", [
    "【第{n}章】标题{n}", "[第{n}章]标题{n}", "〔第{n}章〕标题{n}", "〖第{n}章〗标题{n}", "（第{n}章）标题{n}",
    "【第{n}章 标题{n}】", "第{n}章【标题{n}】", "第{n}章：标题{n}", "第{n}章 标题{n}",
], ids=["full-bracket-number", "square-number", "tortoise-number", "lenticular-number", "paren-number",
        "full-bracket-whole", "full-bracket-title", "colon", "space"])
def test_a_chapter_number_in_brackets_gives_the_bare_title(heading: str) -> None:
    """R8：章号外面包了一层括号的（【】〔〕〖〗[ ]（ ）），剥掉那一层再认，章名是「标题N」、不带半个括号；对照的三种照旧对。每一章的正文对。
    变异点：剥装饰照旧拆半对（「】标题1」「【标题1」）；[ ]、（ ）打头的照旧不认（整本一章、章名是文件名）。"""
    result = split_manuscript(_chapters(range(1, 6), heading), filename="probe.txt")
    assert _titles(result) == [f"标题{n}" for n in range(1, 6)]
    assert [chapter["text"] for chapter in result["chapters"]] == [_chapter_body(n) for n in range(1, 6)]
    assert result["rejected"] == []


def test_a_bracketed_note_at_the_end_of_a_chapter_title_keeps_both_brackets() -> None:
    """R8 同一处：章名尾巴上一对括号（「【二更】」）整对留着，~~结尾那半个被当成装饰剥掉、剩「标题1【二更」~~。"""
    result = split_manuscript(_chapters(range(1, 4), "第{n}章 标题{n}【二更】"), filename="probe.txt")
    assert _titles(result) == [f"标题{n}【二更】" for n in range(1, 4)]


def test_a_whole_line_in_parentheses_is_still_text() -> None:
    """负例：每一章末尾一行「（第N章完）」（整行包在（ ）里）不成章、也不列进没认的行，留在各章正文末尾——只有【】〖〗〔〕整行包着的才整对剥，
    同从前。变异点：（ ）整行也整对剥——剥成「第N章完」，紧贴着字的写法全书五处、照认，每一章后面多切出一章「完」。
    （~~只放一行~~：一处的弱写法只会列进没认的行，测不出来。）另一种「（第N章完，求月票）」：TXTHEAD2 的章末标记挡得住「第N章完」、挡不住
    这一种（收尾字后面还有字），整行（ ）剥了照样每章后面多切一章。"""
    for ending in ("（第{n}章完）", "（第{n}章完，求月票）"):
        text = "".join(f"第{n}章 标题{n}\n{_chapter_body(n)}\n{ending.format(n=n)}\n" for n in range(1, 6))
        result = split_manuscript(text, filename="probe.txt")
        assert _titles(result) == [f"标题{n}" for n in range(1, 6)], ending
        assert [chapter["text"] for chapter in result["chapters"]] == [f"{_chapter_body(n)}\n{ending.format(n=n)}" for n in range(1, 6)], ending
        assert result["rejected"] == [], ending


def test_a_bracketed_bare_number_is_listed_as_before() -> None:
    """单子以外的写法照旧：「【1】标题1」（括号里只有号、没有「第…章」）不认，五行照旧列进没认的行（作者可以提为章）——这一单没把它放宽，
    也没让它从预览里消失。"""
    result = split_manuscript(_chapters(range(1, 6), "【{n}】标题{n}"), filename="probe.txt")
    assert _titles(result) == ["probe"]
    assert [row["text"] for row in result["rejected"]] == [f"{n}】标题{n}" for n in range(1, 6)]


# —— 五：章末标记（CONTROL 11-10 补，TXTHEAD2）：「第N章完」一类不当标题 ——


@pytest.mark.parametrize("marker", [
    "【第{n}章完】", "第{n}章完", "第{n}章（完）", "第{n}章 完结", "第{n}章【终】", "第{n}章 结束",
], ids=["full-bracket-wan", "glued-wan", "paren-wan", "space-wanjie", "bracket-zhong", "space-jieshu"])
def test_a_chapter_end_marker_stays_at_the_end_of_its_chapter(marker: str) -> None:
    """每章末尾一行「第N章」后面只剩收尾字的（前三种是 CONTROL 跑过的）：~~每章后面多切出一章「完」~~。章数、章名对，那一行原样留在它那一章
    正文末尾（不吞字），不进没认的行。变异点：不认章末标记。"""
    text = "".join(f"第{n}章 标题{n}\n{_chapter_body(n)}\n{marker.format(n=n)}\n" for n in range(1, 4))
    result = split_manuscript(text, filename="probe.txt")
    assert _titles(result) == ["标题1", "标题2", "标题3"]
    assert [chapter["text"] for chapter in result["chapters"]] == [f"{_chapter_body(n)}\n{marker.format(n=n)}" for n in range(1, 4)]
    assert result["rejected"] == []


def test_a_single_chapter_end_marker_is_not_listed_either() -> None:
    """全书只有最后一章末尾一处「第3章完」：同样是章末标记，留在第 3 章末尾，~~列进没认的行（「这种写法全书只出现 1 次」）~~。"""
    result = split_manuscript(_chapters(range(1, 4)) + "第3章完\n", filename="probe.txt")
    assert _titles(result) == ["标题1", "标题2", "标题3"]
    assert result["chapters"][2]["text"] == f"{_chapter_body(3)}\n第3章完"
    assert result["rejected"] == []


def test_a_title_that_only_starts_with_an_end_word_is_still_a_title() -> None:
    """别误伤：收尾字后面还有字的是章名——「第2章 完美的一天」「第3章 终局」照认。变异点：收尾字后面有字也当章末标记。"""
    result = split_manuscript("第1章 开端\n正文一。\n第2章 完美的一天\n正文二。\n第3章 终局\n正文三。\n", filename="probe.txt")
    assert _titles(result) == ["开端", "完美的一天", "终局"]
    assert [chapter["text"] for chapter in result["chapters"]] == ["正文一。", "正文二。", "正文三。"]
    assert result["rejected"] == []
