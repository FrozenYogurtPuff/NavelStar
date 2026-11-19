"""AI 读正文时叠待定提议，认得「说段号」的写法（单子 order-be-merged-paragraph-proposals）。

- 叠法同前端采纳那一条路（`changeList.ts` 的 `landParagraphs` + `paragraphReplacement`）：插在第 N 段后面，新字是第 N+1 段起的那几段；
  换掉 / 删掉第 a–b 段照段号；`head` 对不上、段号越界不叠，`view.skipped` 里说为什么（同前端「原文已变」那一档，不截断、不猜）。
- 同一章几条待定的照清单先后叠，后一条的段号对着前一条叠完的样子；记提议时核段号核的也是这一份（read_chapter 给 AI 的那一份）。
- 对拍：`contracts/paragraph-overlay-golden.json`。期望值是前端 `assess` 照先后一条一条采纳跑出来的（怎么来的写在那份文件的 `why` 里），
  这里用后端叠一遍，正文逐字一样、每一条叠没叠上一样。
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest

from backend import agent_tools
from backend.change_set import append_item
from backend.storage import create_package, load_work

ROOT = Path(__file__).resolve().parents[2]
THREAD = "work~merged-paragraphs"
GOLDEN = json.loads((ROOT / "contracts" / "paragraph-overlay-golden.json").read_text(encoding="utf-8"))


def _para(number: int) -> str:
    return f"第{number}段，雨落在巷口的青石上，沈砚停了一停。"


P = [_para(number) for number in range(1, 9)]
NEW = ["新写的甲。", "新写的乙。"]


def _seed(text: str) -> dict[str, Any]:
    return {"title": "叠段号", "volumes": [], "timeNodes": [], "lines": [], "nodes": [], "concepts": [], "relations": [], "materials": [],
            "chapters": [{"id": "c1", "position": 0, "title": "第1回", "outline": "", "text": text, "beats": []}]}


@pytest.fixture
def book(tmp_path: Path) -> Path:
    package = tmp_path / "叠段号.navelstar"
    create_package(package, _seed("\n".join(P)))
    return package


def _propose(book: Path, round_id: str = "r1", **change: Any) -> dict[str, Any]:
    return agent_tools.propose_text_change(str(book), THREAD, round_id, "c1", rationale="测试", **change)


def _numbered(paragraphs: list[str]) -> list[str]:
    """read_chapter 交回的那一份：每一条行首是叠完那一份里的段号 `[N] `（单子 order-be-paragraph-markers）。"""
    return [f"[{number}] {text}" for number, text in enumerate(paragraphs, start=1)]


def _read(book: Path) -> dict[str, Any]:
    return agent_tools.read_chapter(load_work(book), "c1", None, package=str(book), thread_id=THREAD)


def _merged_text(book: Path) -> str:
    work, _ = agent_tools._merged_work(load_work(book), str(book), THREAD)
    return str(next(one for one in work["chapters"] if one["id"] == "c1")["text"])


def _append(book: Path, round_id: str, kind: str, target: dict[str, Any], text: str) -> dict[str, Any]:
    """绕过记提议时那一道核对直接记一条（造「记下来以后原文改过了」那几种）。"""
    return append_item(book, thread_id=THREAD, round_id=round_id, kind=kind, target={"chapter_id": "c1", "anchor": "", **target},
                       payload={"text": text}, rationale="", base=agent_tools.proposal_base(str(book), kind, {"chapter_id": "c1"}))


@pytest.mark.parametrize(("change", "expected"), [
    ({"after_paragraph": 5, "head": P[4][:12], "new_text": "\n".join(NEW)}, [*P[:5], *NEW, *P[5:]]),
    ({"after_paragraph": 8, "head": P[7][:12], "new_text": "\n".join(NEW)}, [*P, *NEW]),
    ({"after_paragraph": 0, "head": "", "new_text": "\n".join(NEW)}, [*NEW, *P]),
    ({"replace_from": 3, "replace_to": 4, "head": P[2][:12], "new_text": "换上的甲。\n换上的乙。\n换上的丙。"},
     [*P[:2], "换上的甲。", "换上的乙。", "换上的丙。", *P[4:]]),
    ({"delete_from": 3, "delete_to": 4, "head": P[2][:12], "new_text": ""}, [*P[:2], *P[4:]]),
], ids=["insert-after-5", "insert-at-the-end", "insert-at-the-start", "replace-3-4", "delete-3-4"])
def test_read_chapter_shows_a_paragraph_proposal_where_adopting_it_puts_it(book: Path, change: dict[str, Any], expected: list[str]) -> None:
    """五种写法各记一条，read_chapter 叠出来的段和段号（每一条行首的 `[N]`，照叠完那一份数）、叠完的整章正文都是作者采纳以后的样子。
    刀：插入不看段号（回到 `current + text`）→ 插在中间那条红；不补换行 → 新字和前一段粘成一段，段号红。"""
    recorded = _propose(book, **change)
    assert "error" not in recorded, recorded
    result = _read(book)
    assert result["paragraphs"] == _numbered(expected) and result["total"] == len(expected)
    assert _merged_text(book) == "\n".join(expected)
    assert [one["item_id"] for one in result["view"]["applied"]] == [recorded["item"]["id"]]
    assert result["view"]["skipped"] == []


@pytest.mark.parametrize(("target", "words"), [
    ({"after_paragraph": 5, "head": "不是这一段的开头"}, f"第 5 段现在开头是『{P[4][:8]}』，和这一条记下时的『不是这一段的开头』对不上"),
    ({"replace_from": 2, "replace_to": 3, "head": P[1][:6] + "改过了"}, f"第 2 段现在开头是『{P[1][:9]}』"),
    ({"after_paragraph": 9, "head": P[7][:12]}, "要插在第 9 段后面，可叠到它的时候这一章只有 8 段"),
    ({"delete_from": 7, "delete_to": 9, "head": P[6][:12]}, "要动第 7–9 段，可叠到它的时候这一章只有 8 段"),
    ({"replace_from": 5, "replace_to": 3, "head": P[4][:12]}, "要动第 5–3 段"),
    ({"replace_from": 2, "replace_to": 2}, "没带第 2 段的开头（head）"),
], ids=["head-wrong", "head-changed-midway", "after-beyond", "range-beyond", "range-reversed", "head-missing"])
def test_a_paragraph_proposal_that_no_longer_fits_is_not_overlaid_and_says_why(book: Path, target: dict[str, Any], words: str) -> None:
    """记下来以后原文改过了（`head` 对不上）、段号越界、倒着写、没带 `head`：不叠、不截断到最后一段，`view.skipped` 里一条 `drifted`、说清为什么。
    刀：不核 `head` → 前两条红。"""
    kind = "text.insert" if "after_paragraph" in target else "text.replace"
    item = _append(book, "r1", kind, target, "叠不上的字。")
    result = _read(book)
    assert result["paragraphs"] == _numbered(P)
    [skipped] = result["view"]["skipped"]
    assert (skipped["item_id"], skipped["reason"]) == (item["id"], "drifted"), skipped
    assert words in skipped["detail"] and skipped["detail"].endswith("没叠上"), skipped["detail"]
    assert result["view"]["applied"] == []


def test_the_second_proposal_on_a_chapter_is_numbered_against_the_first_one_overlaid(book: Path) -> None:
    """分两块写一章：第二块插在第一块后面，段号对着第一块叠完的样子（书里第 4 段是「第4段…」，叠完那一份第 4 段是第一块的「块一乙。」）。
    记得进（记提议时核段号核的是叠完那一份），两块都照先后叠上。照书算段号的那一条反而记不进，回的那一句说的是叠完那一份第 3 段的开头。
    刀：几条待定的不按先后叠 → 这一条红；记提议时照书核段号 → 第二块记不进，这一条红。"""
    first = _propose(book, after_paragraph=2, head=P[1][:12], new_text="块一甲。\n块一乙。")
    second = _propose(book, "r2", after_paragraph=4, head="块一乙。", new_text="块二甲。")
    assert "error" not in first and "error" not in second, (first, second)
    result = _read(book)
    assert result["paragraphs"] == _numbered([*P[:2], "块一甲。", "块一乙。", "块二甲。", *P[2:]])
    assert [one["item_id"] for one in result["view"]["applied"]] == [first["item"]["id"], second["item"]["id"]]
    by_book = _propose(book, "r3", replace_from=3, replace_to=3, head=P[2][:12], new_text="照书算的第三段。")
    assert by_book.get("error") == "invalid_target" and "第 3 段现在开头是『块一甲。』" in by_book["message"], by_book


def test_beat_coverage_follows_the_overlaid_numbers_and_says_which_paragraphs_are_pending(seeded: Path) -> None:
    """样例书第 3 章：书里节拍盖到第 1–5 段、第 6–7 段空着。这条对话里第一块插在第 2 段后面（两段）：叠完以后书里第 1、2 段还是第 1、2 段，
    第 3–7 段成了第 5–9 段，第 3、4 段是还没采纳的提议写的。read_chapter 的 beat_coverage 照叠完那一份的段号说、新段单说一句
    （单子 order-be-chained-paragraph-ui 第 3 条；刀：照旧拿书里的 range 量叠完的正文 → 这一条红）。别的对话里没叠，照旧。"""
    work = load_work(seeded)
    book_text = next(one for one in work["chapters"] if one["id"] == "c3")["text"]
    recorded = agent_tools.propose_text_change(str(seeded), THREAD, "r1", "c3", rationale="测试", after_paragraph=2,
                                               head=agent_tools._addressable_paragraphs(book_text)[1][:12], new_text="块一甲。\n块一乙。")
    assert "error" not in recorded, recorded
    result = agent_tools.read_chapter(load_work(seeded), "c3", None, package=str(seeded), thread_id=THREAD)
    assert result["paragraphs"][2:4] == ["[3] 块一甲。", "[4] 块一乙。"]
    assert result["beat_coverage"] == (
        "已有节拍盖到第 1–2 段、第 5–7 段；第 8–9 段还空着，没有归进任何节拍；第 3–4 段是这条对话里还没采纳的提议写的，归进哪一个节拍要等作者"
        "采纳时才定。" + agent_tools.BEATS_ON_BOOK_NOTE
    )
    other = agent_tools.read_chapter(load_work(seeded), "c3", None, package=str(seeded), thread_id="work~another-thread")
    assert other["beat_coverage"] == "已有节拍盖到第 1–5 段；第 6–7 段还空着，没有归进任何节拍。"


def test_beat_coverage_after_a_quoted_text_change_is_said_in_book_numbers(seeded: Path) -> None:
    """这一章叠着一条老写法（抄原文当锚点）的待定提议：段落怎么挪说不清，beat_coverage 照书里的段号说、开头写明对不上。"""
    recorded = agent_tools.propose_text_change(str(seeded), THREAD, "r1", "c3", "巡夜司不查文官私信", "巡夜司从不查文官私信", "测试")
    assert "error" not in recorded, recorded
    result = agent_tools.read_chapter(load_work(seeded), "c3", None, package=str(seeded), thread_id=THREAD)
    assert result["beat_coverage"] == (
        agent_tools.UNMAPPED_BEATS_NOTE + "已有节拍盖到第 1–5 段；第 6–7 段还空着，没有归进任何节拍。" + agent_tools.BEATS_ON_BOOK_NOTE
    )


def test_the_paragraph_cut_is_the_one_read_chapter_numbers_by() -> None:
    """叠法切段用的 `_paragraph_ranges` 和 read_chapter 编段号的 `_addressable_paragraphs` 是同一刀（后者建在前者上），也同
    `contracts/manuscript-paragraph-cases.json`（前端 `manuscriptParagraphRanges` 对拍的那一份）。"""
    contract = json.loads((ROOT / "contracts" / "manuscript-paragraph-cases.json").read_text(encoding="utf-8"))
    for case in contract["cases"]:
        text = case["text"]
        assert [text[start:end] for start, end in agent_tools._paragraph_ranges(text)] == case["paragraphs"], case["id"]
        assert agent_tools._addressable_paragraphs(text) == case["paragraphs"], case["id"]


def test_the_golden_still_carries_every_case_the_two_sides_agreed_on() -> None:
    """用例表被删空，下面那组参数化会一起消失，「一条都没跑」和「全过」长得一样：点名钉住那几条做决定的。"""
    ids = {case["id"] for case in GOLDEN["cases"]}
    assert len(ids) == len(GOLDEN["cases"]) >= 43
    # 删段连着一处接缝（DELBLANK）：三种章 × 删第一段 / 中间 / 最后一段，加删到最后、混着的章、章尾有换行、链式先删再插。
    seams = [f"seam/{shape}/delete-{where}" for shape in ("spaced", "double", "plain") for where in ("first", "middle", "last")]
    for deciding in ("insert/middle", "insert/start", "delete/middle", "delete/last", "blank-lines/delete", "head/astral", "head/mismatch",
                     "range/end-beyond", "chain/insert-after-the-first-block", "chain/second-numbered-against-the-book-drifts",
                     "shape/two-forms-at-once", *seams, "seam/spaced/delete-to-the-end", "seam/mixed/delete-middle",
                     "seam/trailing-newline/delete-last", "seam/chain/delete-then-insert-there"):
        assert deciding in ids, deciding
    outcomes = {outcome for case in GOLDEN["cases"] for outcome in case["expected"]["outcomes"]}
    assert {"ready", "drifted", "unrecognised"} <= outcomes


@pytest.mark.parametrize("case", GOLDEN["cases"], ids=lambda case: str(case["id"]))
def test_the_overlay_matches_what_adopting_in_order_writes_on_the_frontend(tmp_path: Path, case: dict[str, Any]) -> None:
    package = tmp_path / "对拍.navelstar"
    create_package(package, _seed(case["text"]))
    assert next(one for one in load_work(package)["chapters"] if one["id"] == "c1")["text"] == case["text"]
    ids = [_append(package, f"r{position}", one["kind"], one["target"], one["text"])["id"] for position, one in enumerate(case["items"])]
    work, view = agent_tools._merged_work(load_work(package), str(package), THREAD)
    assert next(one for one in work["chapters"] if one["id"] == "c1")["text"] == case["expected"]["text"]
    applied = {one["item_id"] for one in view["applied"]}
    skipped = {one["item_id"]: one["reason"] for one in view["skipped"]}
    assert ["ready" if item_id in applied else skipped.get(item_id) for item_id in ids] == case["expected"]["outcomes"]
