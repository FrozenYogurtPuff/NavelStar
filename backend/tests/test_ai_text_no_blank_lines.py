"""AI 提议写进正文的字，段与段之间照这一章的样子排（作者 11-19；单子 order-ai-text-noblank 和它末尾的「PLAN 回复」）。

- 这一章段间本来有空行（相邻两段的接缝里空了行的比没空的多，`agent_tools.chapter_spaced`）：AI 写进去的那一截段间正好一个空行，插在段间的那一块和前后
  两段之间也空一行；逐字对照里不出现「删了换行」。一章里始终是一种样子。
- 这一章没有空行（一样多、没有接缝的也算），以及新的一章：空行整行去掉，每段一行，同导入（`txt_import._body`）。
- 在收提议那一刻排好：存进清单的、叠着待定提议的 read_chapter、采纳进书的是同一份。

都走产品入口（`POST /agent/chat`）、真工具、真存储：对话模型、正文模型用 `test_writer_handoff` 那两个假服务商（最底层 httpx 的 transport 截）。采纳照前端
那条路（`changeList.ts`）：按提议落点写这一章（`PUT /chapters/{id}/text`；新的一章 `POST /chapters`），再记成已采纳（`PATCH …/status`，带驼峰的
application `chapter` / `chapterAdd`），最后 `GET /work` 读回。
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend import agent_tools
from backend.agent_tools import (
    BLANK_LEFT,
    EMPTY_PROSE,
    NEW_CHAPTER_PLAIN_NOTE,
    PARAGRAPH_TEXTS,
    PROSE_PLAIN_NOTE,
    PROSE_SPACED_NOTE,
    chapter_spaced,
)
from backend.app import create_app
from backend.change_set import list_thread_items
from backend.collab import load_thread
from backend.text_diff import diff_text
from backend.text_metrics import is_blank_line

from .test_writer_handoff import (
    APPROVE,
    CHAPTERS,
    CONTEXT,
    THREAD,
    Providers,
    Reply,
    _handoff,
    _handoffs,
    _post,
    _results,
    _settings,
    fresh_provider_memory,
    make_book,
)

FULL = chr(0x3000)  # 全角空格
NBSP = chr(0xA0)
ZERO_WIDTH = chr(0x200B)
P = {number: CHAPTERS[number] for number in (1, 2, 3)}
"""每一章原来那六段（`make_book` 里一段一行）。几段是同一个模板（只差「第 N 段」），抄段中间几个字会不止一处：那几条用 `DISTINCT`。"""
DISTINCT = ["雨落到第三更才停，沈砚站在廊下。", "信是用旧年的青绫纸封的。", "伍长把灯笼举高了一寸。", "南市方向有火光。"]


@pytest.fixture(autouse=True)
def _fresh_memory(monkeypatch: pytest.MonkeyPatch) -> None:
    fresh_provider_memory(monkeypatch)


@pytest.fixture
def book(tmp_path: Path) -> Path:
    """三章：c3 一段一行（不空行的章），c2 段间空一行（空行样子的章），c1 混着（接缝空了行的 3 处、没空的 2 处 → 落在空行那一边）。"""
    package = make_book(tmp_path)
    _settings()
    _write(package, "c2", "\n\n".join(P[2]))
    _write(package, "c1", MIXED)
    return package


MIXED = f"{P[1][0]}\n\n{P[1][1]}\n{P[1][2]}\n\n{P[1][3]}\n{P[1][4]}\n\n{P[1][5]}"
"""c1：第 1–2、3–4、5–6 段之间空一行，第 2–3、4–5 段之间不空。"""


class Script(Providers):
    """`Providers` 加一个 `next`：下一轮起对话模型照 `replies` 回（前面那几次已经回过，占个位）；最后一样是一句话。"""

    def next(self, *replies: Reply) -> None:
        answered: list[Reply] = ["好的。"] * len(self.chat)
        self.script = [*answered, *replies]


def _start(monkeypatch: pytest.MonkeyPatch, prose: list[str] | None = None) -> Script:
    providers = Script(["好的。"], prose or [])
    providers.install(monkeypatch)
    return providers


_runs = iter(range(1, 1000))


def _round(book: Path, providers: Script, *turns: list[tuple[str, dict[str, Any]]]) -> list[dict[str, Any]]:
    """一轮：对话模型一次一样照 `turns` 调工具，最后说一句收住。交回这一轮 propose_* 那几次的回包（按先后）。"""
    before = len(_proposals(book))
    providers.next(*turns, "记好了。")
    _post(book, "照这样改。", run=f"run-{next(_runs)}")
    return _proposals(book)[before:]


def _proposals(book: Path) -> list[dict[str, Any]]:
    """这条对话里 propose_text_change / propose_chapter 回的每一次（按先后）；第一轮之前对话还没有，是空的。"""
    if load_thread(book, THREAD) is None:
        return []
    return [*_results(book, "propose_text_change"), *_results(book, "propose_chapter")]


def _read(chapter_id: str) -> tuple[str, dict[str, Any]]:
    return ("read_chapter", {"chapter_id": chapter_id})


def _change(chapter_id: str, action: str, new_text: str, **where: Any) -> tuple[str, dict[str, Any]]:
    return ("propose_text_change", {"chapter_id": chapter_id, "action": action, "new_text": new_text, "rationale": "改一处。", **where})


def _client(book: Path) -> TestClient:
    return TestClient(create_app(book))


def _write(book: Path, chapter_id: str, text: str) -> None:
    response = _client(book).put(f"/chapters/{chapter_id}/text", json={"text": text})
    assert response.status_code == 200, response.text


def _text(book: Path, chapter_id: str) -> str:
    chapters = _client(book).get("/work").json()["chapters"]
    return str(next(one for one in chapters if one["id"] == chapter_id)["text"])


def _items(book: Path) -> list[dict[str, Any]]:
    return list_thread_items(book, THREAD)


def _recorded(results: list[dict[str, Any]]) -> list[dict[str, Any]]:
    for one in results:
        assert "error" not in one, one
    return [one["item"] for one in results]


def _seams(text: str) -> list[int]:
    """相邻两段（有字的行）之间夹着几行空行，按先后。"""
    seams: list[int] = []
    gap: int | None = None
    for line in text.split("\n"):
        if is_blank_line(line):
            if gap is not None:
                gap += 1
            continue
        if gap is not None:
            seams.append(gap)
        gap = 0
    return seams


def _lines(text: str) -> list[str]:
    return [line for line in text.split("\n") if not is_blank_line(line)]


def assert_plain(text: str) -> None:
    """一段一行：一行空行都没有（头尾也没有）。"""
    assert not any(is_blank_line(line) for line in text.split("\n")), repr(text)


def assert_spaced(text: str) -> None:
    """段与段之间正好一个空行，头尾不空。"""
    assert _seams(text) and set(_seams(text)) == {1}, repr(text)
    assert not is_blank_line(text.split("\n")[0]) and not is_blank_line(text.split("\n")[-1]), repr(text)


def assert_no_removed_break(before: str, after: str) -> None:
    """采纳前后这一章的逐字对照里没有删掉的换行（「删了换行」那个红 ↵）。对照用历史版本那一份（`text_diff.diff_text`）；卡上那一份是前端
    `diffText`，同样几例跑出来的见报告。"""
    removed = [part["text"] for part in diff_text(before, after) if part["kind"] == "removed"]
    assert not any("\n" in text for text in removed), removed


def _span(current: str, item: dict[str, Any]) -> tuple[int, int, str]:
    """前端采纳的落点（`changeList.ts` 的 `landParagraphs` + `paragraphReplacement` / 锚点数一处 / 不带段号追加在章末）：要顶掉的 [起, 止) 和顶上去的字。"""
    target, text = item["target"], str(item["payload"]["text"])
    forms = agent_tools._paragraph_forms(target)
    if forms:
        form, low, high = forms[0]
        ranges = agent_tools._paragraph_ranges(current)
        if form == "after":
            if low == 0:
                return 0, 0, f"{text}\n"
            assert current[ranges[low - 1][0]:ranges[low - 1][1]].startswith(target["head"])
            return ranges[low - 1][1], ranges[low - 1][1], f"\n{text}"
        # 记着那几段原文的逐段比（前端 `landByTexts`）：对不上就不是 ready。
        assert [current[start:end] for start, end in ranges[low - 1:high]] == target[PARAGRAPH_TEXTS]
        if form != "delete":
            return ranges[low - 1][0], ranges[high - 1][1], text
        # 删掉的连着一处接缝一起删（前端 `deletedSpan`，DELBLANK）：后面还有段删到下一段开头；删的是最后一段从上一段末尾删起；整章删光连着后面一个换行。
        if high < len(ranges):
            return ranges[low - 1][0], ranges[high][0], text
        if low > 1:
            return ranges[low - 2][1], ranges[high - 1][1], text
        end = ranges[high - 1][1]
        return ranges[low - 1][0], end + 1 if current[end:end + 1] == "\n" else end, text
    if item["kind"] == "text.insert":
        return len(current), len(current), text
    anchor = str(target["anchor"])
    assert current.count(anchor) == 1, (anchor, current)
    start = current.index(anchor)
    return start, start + len(anchor), text


def _adopt(book: Path, item: dict[str, Any]) -> str:
    """照前端那条路采纳一条，交回采纳以后那一章的正文。"""
    client = _client(book)
    payload = item["payload"]
    if item["kind"] == "chapter.add":
        chapters = client.get("/work").json()["chapters"]
        created = client.post("/chapters", json={"id": payload["chapterId"], "volumeId": payload["volumeId"], "position": len(chapters),
                                                 "title": payload["title"], "text": payload["text"], "outline": payload["outline"]})
        assert created.status_code == 200, created.text
        application = {"kind": "chapterAdd", **{key: payload[key] for key in ("chapterId", "volumeId", "afterId", "title", "text", "outline")}}
        chapter_id = str(payload["chapterId"])
    else:
        chapter_id = str(item["target"]["chapter_id"])
        current = _text(book, chapter_id)
        start, end, text = _span(current, item)
        landed = current[:start] + text + current[end:]
        forms = agent_tools._paragraph_forms(item["target"])
        if forms:
            # 后端那一份落点（叠待定提议、AI 看到的就是它）和前端这一份一字不差。
            assert agent_tools._land_paragraphs(current, *forms[0], item["target"].get("head"), str(payload["text"]))[0] == landed
        _write(book, chapter_id, landed)
        application = {"kind": "chapter", "chapterId": chapter_id, "before": current[start:end], "after": text,
                       "contextBefore": "", "contextAfter": ""}
    response = client.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": application})
    assert response.status_code == 200, response.text
    assert response.json()["status"] == "adopted"
    return _text(book, chapter_id)


def _read_result(book: Path) -> str:
    """最近一次 read_chapter 回给 AI 的那几段（摘掉段号标记，一段一行）。"""
    paragraphs = _results(book, "read_chapter")[-1]["paragraphs"]
    return "\n".join(agent_tools.without_marker(str(one)) for one in paragraphs)


# ---------------------------------------------------------------------------
# 怎么判这一章是什么样子
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(("text", "spaced"), [
    ("甲\n\n乙\n\n丙", True),
    ("甲\n乙\n丙", False),
    ("甲\n\n乙\n丙", False),  # 一样多：算不空行
    ("甲\n\n乙\n\n丙\n丁", True),  # 空了行的多：算空行
    ("甲\n乙\n\n丙\n丁", False),
    (f"甲\n{FULL * 2}\n乙\n{NBSP}\n丙", True),  # 只有全角空格 / 不换行空格的行也算空行
    (f"甲\n{FULL}{ZERO_WIDTH}\n乙", True),
    ("\n\n只有一段\n\n", False),  # 没有接缝：算不空行
    ("", False),
    ("甲\r\n\r\n乙", True),
])
def test_a_chapter_counts_as_spaced_when_most_seams_have_a_blank_line(text: str, spaced: bool) -> None:
    """判法（CONTROL 11-19 认的）：相邻两段的接缝里，空了行的比没空的多才算空行样子；一样多、没有接缝都算不空行；只有全角空格的行算空行。"""
    assert chapter_spaced(text) is spaced


def test_the_sample_chapters_fall_where_the_rule_says(book: Path) -> None:
    assert [chapter_spaced(_text(book, one)) for one in ("c1", "c2", "c3")] == [True, True, False]


# ---------------------------------------------------------------------------
# 不空行的章（c3）：空行去掉，每段一行
# ---------------------------------------------------------------------------


def test_insert_after_in_a_plain_chapter_drops_every_blank_line(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """插在第 3 段后：AI 写的段间空一行、空两行、只有全角空格（加零宽空格）的行、头尾带换行 → 存下的一段一行；叠着待定提议的 read_chapter、采纳进书都是
    这一份，整章没有空行（刀：新的这一截还留空行 → 红）。回给模型的话说了空行去掉了。"""
    providers = _start(monkeypatch)
    written = f"\n新一段甲。\n\n新一段乙。\n\n\n{FULL * 2}\n{FULL}{ZERO_WIDTH}\n新一段丙。\n\n"
    [result] = _round(book, providers, [_change("c3", "insert_after", written, after_paragraph=3, head=P[3][2][:12])])
    item = _recorded([result])[0]
    assert item["payload"]["text"] == "新一段甲。\n新一段乙。\n新一段丙。"
    assert result["message"].endswith(PROSE_PLAIN_NOTE)
    _round(book, providers, [_read("c3")])
    expected = [*P[3][:3], "新一段甲。", "新一段乙。", "新一段丙。", *P[3][3:]]
    assert _read_result(book).split("\n") == expected
    adopted = _adopt(book, item)
    assert adopted.split("\n") == expected
    assert_plain(adopted)


def test_replace_range_and_replace_exact_in_a_plain_chapter_drop_blank_lines(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """换掉第 2–3 段、抄原文换掉第 5–6 段（跨两段），AI 写的段间带空行 → 存下的、进书的都一段一行。"""
    providers = _start(monkeypatch)
    results = _round(
        book, providers, [_read("c3")],
        [_change("c3", "replace_range", "改过的第二段。\n\n\n改过的第三段。", from_paragraph=2, to_paragraph=3, head=P[3][1][:12])],
        [_change("c3", "replace_exact", f"改过的第五段。\n{FULL * 2}\n改过的第六段。\n", exact_text=f"{P[3][4]}\n{P[3][5]}")],
    )
    first, second = _recorded(results)
    assert first["payload"]["text"] == "改过的第二段。\n改过的第三段。"
    assert second["payload"]["text"] == "改过的第五段。\n改过的第六段。"
    _adopt(book, first)
    adopted = _adopt(book, second)
    assert adopted.split("\n") == [P[3][0], "改过的第二段。", "改过的第三段。", P[3][3], "改过的第五段。", "改过的第六段。"]
    assert_plain(adopted)


def test_replace_exact_inside_a_paragraph_keeps_the_new_paragraph_break(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """抄原文换的是一段中间的几个字，AI 写「\\n\\n + 字」是要从这里另起一段：不空行的章里进书是一个换行（分段还在、没有空行；刀：头上的换行全去掉 → 分段
    没了、红）。不带换行的照原样（换几个字跟分段无关）。"""
    _write(book, "c3", "\n".join(DISTINCT))
    providers = _start(monkeypatch)
    results = _round(
        book, providers,
        [_change("c3", "replace_exact", "\n\n沈砚站", exact_text="沈砚站")],
        [_change("c3", "replace_exact", "去年", exact_text="旧年")],
    )
    split, words = _recorded(results)
    assert split["payload"]["text"] == "\n沈砚站"
    assert words["payload"]["text"] == "去年"
    _adopt(book, words)
    adopted = _adopt(book, split)
    assert adopted.split("\n") == ["雨落到第三更才停，", "沈砚站在廊下。", "信是用去年的青绫纸封的。", *DISTINCT[2:]]


def test_an_insert_without_a_paragraph_number_appends_without_blank_lines(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """不带段号的插入（老写法，追加在章末）：头上写的空行并成一个换行，尾上的去掉。"""
    providers = _start(monkeypatch)
    [result] = _round(book, providers, [_change("c3", "insert_after", "\n\n\n末尾新加的一段。\n\n")])
    item = _recorded([result])[0]
    assert (item["kind"], item["payload"]["text"]) == ("text.insert", "\n末尾新加的一段。")
    adopted = _adopt(book, item)
    assert adopted.split("\n") == [*P[3], "末尾新加的一段。"]


@pytest.mark.parametrize("spaced_book", [False, True], ids=["别的章不空行", "别的章都空行"])
def test_a_new_chapter_drops_blank_lines_whatever_the_other_chapters_look_like(
    book: Path, monkeypatch: pytest.MonkeyPatch, spaced_book: bool,
) -> None:
    """新的一章：不看别的章，一律一段一行（刀：新的一章还留空行 → 红）。章纲不动。"""
    if spaced_book:
        _write(book, "c3", "\n\n".join(P[3]))
    providers = _start(monkeypatch)
    [result] = _round(book, providers, [("propose_chapter", {
        "action": "add", "title": "夜巡", "after_id": "c3", "rationale": "加一章。",
        "text": f"\n第一段。\n\n第二段。\n{FULL * 2}\n\n第三段。\n", "outline": "章纲\n\n两段",
    })])
    item = _recorded([result])[0]
    assert item["payload"]["text"] == "第一段。\n第二段。\n第三段。"
    assert item["payload"]["outline"] == "章纲\n\n两段"
    assert result["message"].endswith(NEW_CHAPTER_PLAIN_NOTE)
    adopted = _adopt(book, item)
    assert adopted == "第一段。\n第二段。\n第三段。"


# ---------------------------------------------------------------------------
# 空行样子的章（c2）：照这一章排，段间正好一个空行
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(("after", "expected_payload"), [
    (2, "\n新一段甲。\n\n新一段乙。"),
    (0, "新一段甲。\n\n新一段乙。\n"),
    (6, "\n新一段甲。\n\n新一段乙。"),
], ids=["插在段间", "插在最前", "插在最后"])
def test_insert_after_in_a_spaced_chapter_follows_the_chapter(
    book: Path, monkeypatch: pytest.MonkeyPatch, after: int, expected_payload: str,
) -> None:
    """AI 写的段间不空行（只换一行）、或者空了好几行 → 存下的段间空一行；插在段间的那一块和前后两段之间也空一行（落点自己补一个换行，存下的字头上
    补另一个）。采纳以后整章还是一种样子（刀：空行样子的章也去掉了 → 红；插在段间不补前面那个换行 → 红）。"""
    providers = _start(monkeypatch)
    head = "" if after == 0 else P[2][after - 1][:12]
    [result] = _round(book, providers, [_change("c2", "insert_after", "新一段甲。\n\n\n\n新一段乙。", after_paragraph=after, head=head)])
    item = _recorded([result])[0]
    assert item["payload"]["text"] == expected_payload
    assert result["message"].endswith(PROSE_SPACED_NOTE)
    before = _text(book, "c2")
    adopted = _adopt(book, item)
    assert _lines(adopted) == [*P[2][:after], "新一段甲。", "新一段乙。", *P[2][after:]]
    assert_spaced(adopted)
    assert_no_removed_break(before, adopted)


def test_replace_range_in_a_spaced_chapter_keeps_its_blank_lines(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """换掉第 1–3 段，AI 改了第 1 段一个字、第 2、3 段照抄但只换一行 → 存下的段间空一行：换掉的那一截每一处接缝和原来一样（逐字对照里没有删掉的
    换行，见报告里跑前端 `diffText` 的那一例），整章还是一种样子。"""
    providers = _start(monkeypatch)
    changed = P[2][0].replace("雨声", "风声")
    written = "\n".join([changed, P[2][1], P[2][2]])
    results = _round(book, providers, [_read("c2")],
                     [_change("c2", "replace_range", written, from_paragraph=1, to_paragraph=3, head=P[2][0][:12])])
    item = _recorded(results)[0]
    assert item["payload"]["text"] == "\n\n".join([changed, P[2][1], P[2][2]])
    before = _text(book, "c2")
    start, end, text = _span(before, item)
    assert before[start:end].count("\n") == text.count("\n") == 4
    adopted = _adopt(book, item)
    assert _lines(adopted) == [changed, *P[2][1:]]
    assert_spaced(adopted)
    assert_no_removed_break(before, adopted)


def test_replace_exact_in_a_spaced_chapter_matches_and_follows_the_chapter(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """抄原文：书里段间有空行、AI 抄的也带 → 照旧原样就是一处；换进去的段间空一行（AI 写了三个空行压成一个）。段中间另起一段（写「\\n + 字」）→ 进书
    是一个空行。"""
    _write(book, "c2", "\n\n".join(DISTINCT))
    providers = _start(monkeypatch)
    results = _round(
        book, providers,
        [_change("c2", "replace_exact", "改过的第二段。\n\n\n\n改过的第三段。", exact_text=f"{DISTINCT[1]}\n\n{DISTINCT[2]}")],
        [_change("c2", "replace_exact", "\n沈砚站", exact_text="沈砚站")],
    )
    spans, split = _recorded(results)
    assert spans["target"]["anchor"] == f"{DISTINCT[1]}\n\n{DISTINCT[2]}"
    assert spans["payload"]["text"] == "改过的第二段。\n\n改过的第三段。"
    assert split["payload"]["text"] == "\n\n沈砚站"
    before = _text(book, "c2")
    _adopt(book, spans)
    adopted = _adopt(book, split)
    assert _lines(adopted) == ["雨落到第三更才停，", "沈砚站在廊下。", "改过的第二段。", "改过的第三段。", DISTINCT[3]]
    assert_spaced(adopted)
    assert_no_removed_break(before, adopted)


def test_a_mixed_chapter_falls_on_the_spaced_side_and_the_inserted_block_is_spaced_on_both_sides(
    book: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """c1 混着（接缝空了行的 3 处、没空的 2 处 → 空行样子）：插在第 2 段后（第 2–3 段之间原来不空行）→ 存下的头尾各补一个换行，新的那一块和前后两段之间
    都空一行；书里原来那两处不空行的接缝不动（只排 AI 写的那一截）。"""
    providers = _start(monkeypatch)
    [result] = _round(book, providers, [_change("c1", "insert_after", "新一段。", after_paragraph=2, head=P[1][1][:12])])
    item = _recorded([result])[0]
    assert item["payload"]["text"] == "\n新一段。\n"
    before = _text(book, "c1")
    adopted = _adopt(book, item)
    assert _lines(adopted) == [*P[1][:2], "新一段。", *P[1][2:]]
    assert _seams(adopted) == [1, 1, 1, 1, 0, 1]
    assert_no_removed_break(before, adopted)


def test_a_tied_chapter_falls_on_the_plain_side(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """接缝空了行的和没空的一样多（2 对 2）→ 算不空行：AI 写的空行去掉。"""
    tied = f"{P[1][0]}\n\n{P[1][1]}\n{P[1][2]}\n\n{P[1][3]}\n{P[1][4]}"
    _write(book, "c1", tied)
    providers = _start(monkeypatch)
    [result] = _round(book, providers, [_change("c1", "insert_after", "新一段甲。\n\n新一段乙。", after_paragraph=5, head=P[1][4][:12])])
    item = _recorded([result])[0]
    assert item["payload"]["text"] == "新一段甲。\n新一段乙。"
    assert _adopt(book, item) == f"{tied}\n新一段甲。\n新一段乙。"


# ---------------------------------------------------------------------------
# 链式提议：后一条改前一条写的字
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("chapter_id", ["c3", "c2"], ids=["不空行的章", "空行样子的章"])
def test_a_second_proposal_on_the_first_ones_words_before_it_is_adopted(
    book: Path, monkeypatch: pytest.MonkeyPatch, chapter_id: str,
) -> None:
    """甲：第一条（插在第 6 段后两段，AI 写的段间空两行）还没采纳，下一轮 AI 读叠着它的那一份、按叠完的段号换掉它写的第二段（第 8 段）→ 记得下；作者按先后
    采纳两条都进书，整章还是这一章的样子。段号照 AI 自己写的那一版数也一样（空行不算段）。"""
    number = int(chapter_id[1:])
    providers = _start(monkeypatch)
    [first] = _recorded(_round(book, providers, [_change(chapter_id, "insert_after", "续写甲。\n\n\n续写乙。", after_paragraph=6, head=P[number][5][:12])]))
    _round(book, providers, [_read(chapter_id)])
    assert _lines(_read_result(book)) == [*P[number], "续写甲。", "续写乙。"]
    [second] = _recorded(_round(book, providers, [_read(chapter_id)],
                                [_change(chapter_id, "replace_range", "续写乙，改过。", from_paragraph=8, to_paragraph=8, head="续写乙。")]))
    assert second["target"][PARAGRAPH_TEXTS] == ["续写乙。"]
    _adopt(book, first)
    adopted = _adopt(book, second)
    assert _lines(adopted) == [*P[number], "续写甲。", "续写乙，改过。"]
    (assert_spaced if chapter_id == "c2" else assert_plain)(adopted)


def test_a_second_proposal_copying_the_first_ones_words_with_blank_lines_still_finds_them(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """乙：第一条（AI 写的段间空一行）采纳进书以后是一段一行；下一轮 AI 照它自己那次写的、带空行的字抄原文（replace_exact）→ 按段找到书里那一截（只差在
    空行上，恰好一处），记下的锚点是书里的原文，采纳得进（刀：去掉按段找 → 「当前正文里没有这段原文」、红）。"""
    providers = _start(monkeypatch)
    [first] = _recorded(_round(book, providers, [_change("c3", "insert_after", "续写甲。\n\n续写乙。", after_paragraph=6, head=P[3][5][:12])]))
    assert first["payload"]["text"] == "续写甲。\n续写乙。"
    _adopt(book, first)
    [second] = _recorded(_round(book, providers, [_change("c3", "replace_exact", "续写甲，改过。\n\n续写乙，改过。", exact_text="续写甲。\n\n续写乙。")]))
    assert second["target"]["anchor"] == "续写甲。\n续写乙。"
    assert second["payload"]["text"] == "续写甲，改过。\n续写乙，改过。"
    adopted = _adopt(book, second)
    assert adopted.split("\n") == [*P[3], "续写甲，改过。", "续写乙，改过。"]


def test_copying_a_spaced_chapter_without_its_blank_lines_still_finds_it(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """反过来：老书段间有空行，AI 抄原文时漏了空行 → 按段照样找到，记下书里带空行的那一截；换进去的照这一章空一行。"""
    providers = _start(monkeypatch)
    [item] = _recorded(_round(book, providers, [_change("c2", "replace_exact", "改过的尾巴。\n改过的开头", exact_text=f"{P[2][1][-6:]}\n{P[2][2][:6]}")]))
    assert item["target"]["anchor"] == f"{P[2][1][-6:]}\n\n{P[2][2][:6]}"
    assert item["payload"]["text"] == "改过的尾巴。\n\n改过的开头"
    adopted = _adopt(book, item)
    assert_spaced(adopted)
    assert _lines(adopted)[1:3] == [P[2][1][:-6] + "改过的尾巴。", "改过的开头" + P[2][2][6:]]


def test_finding_by_paragraphs_refuses_when_more_than_one_place_differs_only_in_blank_lines(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """按段找有两处（只差在空行上）→ 照旧退回、不替 AI 挑，什么都没记。"""
    _write(book, "c3", "\n".join([P[3][0], P[3][1], P[3][2], P[3][0], "", P[3][1]]))
    providers = _start(monkeypatch)
    [result] = _round(book, providers, [_change("c3", "replace_exact", "改。", exact_text=f"{P[3][0]}\n\n\n{P[3][1]}")])
    assert result == {"error": "invalid_target", "message": "当前正文里没有这段原文，先重读这一章"}
    assert _items(book) == []


def test_what_the_ai_saw_follows_the_shaped_text(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """同一轮：读过 c3、插两段（中间夹一行只有全角空格的）、再换掉它刚插的第二段（照叠完的段号第 8 段）→ 记得下。AI「看到的」跟着存下的那一份挪（刀：
    `seen.wrote` 记没排过的那一份——全角空格那一行多算一段，第 8 段成了它 → 当成「改过了」退回、红）。"""
    providers = _start(monkeypatch)
    results = _round(
        book, providers, [_read("c3")],
        [_change("c3", "insert_after", f"续写甲。\n{FULL * 2}\n续写乙。", after_paragraph=6, head=P[3][5][:12])],
        [_change("c3", "replace_range", "续写乙，改过。", from_paragraph=8, to_paragraph=8, head="续写乙。")],
    )
    first, second = _recorded(results)
    assert first["payload"]["text"] == "续写甲。\n续写乙。"
    assert second["target"][PARAGRAPH_TEXTS] == ["续写乙。"]


# ---------------------------------------------------------------------------
# 排完是空的：退回，书不动
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(("call", "message"), [
    (_change("c3", "insert_after", f"\n\n{FULL * 2}\n\n", after_paragraph=3, head=P[3][2][:12]), EMPTY_PROSE),
    (_change("c2", "insert_after", "", after_paragraph=3, head=P[2][2][:12]), EMPTY_PROSE),
    (_change("c3", "replace_range", " \n\t", from_paragraph=2, to_paragraph=2, head=P[3][1][:12]), EMPTY_PROSE),
    (_change("c3", "replace_exact", "", exact_text=P[3][1]), BLANK_LEFT),
    (_change("c2", "replace_exact", "\n", exact_text=P[2][1]), BLANK_LEFT),
], ids=["插进去的只有空行", "插个空串", "整段换成空白", "整段换成空串", "空行的章里整段换成一个换行"])
def test_shaping_to_nothing_is_refused(book: Path, monkeypatch: pytest.MonkeyPatch, call: tuple[str, dict[str, Any]], message: str) -> None:
    """插个空串、整段换成空串都会在书里留下一个空行：退回、说用 delete_range，什么都没记（刀：插入排完是空的照收 → 红）。"""
    providers = _start(monkeypatch)
    turns: list[list[tuple[str, dict[str, Any]]]] = [[_read(str(call[1]["chapter_id"]))], [call]]
    [result] = _round(book, providers, *turns)
    assert result == {"error": "invalid_target", "message": message}
    assert _items(book) == []


def test_deleting_a_phrase_and_deleting_paragraphs_still_work(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """一段中间删几个字（换成空串）照收；delete_range 不带字、不排。"""
    _write(book, "c3", "\n".join(DISTINCT))
    providers = _start(monkeypatch)
    # 先删段再抄原文：抄原文那一种记下以后这一章算没看过（`seen.forget`，原来就这样），排在后面的删段会被当成没读过退回。
    results = _round(book, providers, [_read("c3")],
                     [_change("c3", "delete_range", "", from_paragraph=3, to_paragraph=3, head=DISTINCT[2][:12])],
                     [_change("c3", "replace_exact", "", exact_text="用旧年的")])
    paragraph, phrase = _recorded(results)
    assert phrase["payload"]["text"] == paragraph["payload"]["text"] == ""
    assert not any(one["message"].endswith((PROSE_PLAIN_NOTE, PROSE_SPACED_NOTE)) for one in results)
    _adopt(book, phrase)
    assert _adopt(book, paragraph).split("\n") == [DISTINCT[0], "信是青绫纸封的。", DISTINCT[3]]


# ---------------------------------------------------------------------------
# 正文模型那一路：批准交接单
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("spaced", [False, True], ids=["不空行的章", "空行样子的章"])
def test_the_prose_model_path_follows_the_chapter_too(book: Path, monkeypatch: pytest.MonkeyPatch, spaced: bool) -> None:
    """交接单批准以后正文模型写回来的（段间空行、只有全角空格的一行——`clean_prose` 只认空格、制表符，这一行原来漏进书里）→ 记进清单时照这一章排：
    不空行的章一段一行，空行样子的章段间空一行、插在第 6 段后头上补一个换行。"""
    if spaced:
        _write(book, "c3", "\n\n".join(P[3]))
    prose = f"沈砚推门出去。\n\n{FULL * 2}\n雨还没停。\n\n\n他提起灯笼。"
    providers = Script([[("draft_handoff", _handoff())], "起草好了。", "写好了。"], [prose])
    providers.install(monkeypatch)
    _post(book, run="run-draft")
    one = _handoffs(book)[0]
    _post(book, APPROVE, context=CONTEXT, run="run-approve", approve={"id": one["id"], "version": 1})
    [written] = _results(book, "write_prose")
    assert "error" not in written, written
    paragraphs = ["沈砚推门出去。", "雨还没停。", "他提起灯笼。"]
    item = written["item"]
    assert item["payload"]["text"] == ("\n" + "\n\n".join(paragraphs) if spaced else "\n".join(paragraphs))
    adopted = _adopt(book, item)
    assert _lines(adopted) == [*P[3], *paragraphs]
    (assert_spaced if spaced else assert_plain)(adopted)
