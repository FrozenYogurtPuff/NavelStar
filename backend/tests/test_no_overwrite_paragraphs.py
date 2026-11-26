"""AI 改稿不盖作者后来写的字（EXP-BATCH2 单 2 · H1 第 (a) 条，作者 11-03 定 D-1）：替换 / 删除第 N–M 段的提议记下这几段每一段的原文。

~~只记第 N 段开头 12 个字（`head`）~~：作者事后改了 N–M 里的字、在中间插了一段，采纳照样「能应用」，作者的字没了；插段那种原第 M 段还会在
AI 改写后面再出现一次。现在 `target.paragraph_texts`（`agent_tools.PARAGRAPH_TEXTS`，形状见 `contracts/no-overwrite.json`）记着 AI 读到、要换掉
的那几段，采纳那一刻前端逐段比；后端这一格要对——作者改过的那一段和记下的不一样，没改的一字不差。

- 作者改字走真 `PUT /chapters/{id}/text`（同编辑器）；提议走真 `propose_text_change`。
- 正文模型那一路（`writer.placed_on_book`）：段号、head 对得上时也拿整份留底逐段比，中间那一段改过就照「改了」那一支加「请注意核对」。
"""
from __future__ import annotations

from dataclasses import replace
from pathlib import Path
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient

from backend import agent_tools, writer
from backend.agent_tools import PARAGRAPH_TEXTS
from backend.app import create_app
from backend.change_set import derived_from_item, get_item
from backend.storage import create_package, load_work

THREAD = "no-overwrite-thread"
P = [f"第{number}段，雨落在巷口的青石上，沈砚停了一停。" for number in range(1, 7)]
AUTHOR = "作者后来补的一句。"


@pytest.fixture
def book(tmp_path: Path) -> Path:
    package = tmp_path / "不盖作者的字.navelstar"
    create_package(package, {"title": "不盖作者的字", "volumes": [], "timeNodes": [], "lines": [], "nodes": [], "concepts": [], "relations": [],
                             "materials": [], "chapters": [{"id": "c1", "position": 0, "title": "第1回", "outline": "", "text": "\n".join(P), "beats": []}]})
    return package


def _now(book: Path) -> list[str]:
    return agent_tools._addressable_paragraphs(next(one for one in load_work(book)["chapters"] if one["id"] == "c1")["text"])


def _write(book: Path, paragraphs: list[str]) -> None:
    """作者在编辑器里改字（同编辑器那一笔 `PUT /chapters/{id}/text`）。"""
    assert TestClient(create_app(book)).put("/chapters/c1/text", json={"text": "\n".join(paragraphs)}).status_code == 200


def _recorded(result: dict[str, Any]) -> dict[str, Any]:
    assert "error" not in result, result
    return cast(dict[str, Any], result["item"])


def _replace(book: Path, first: int, last: int, text: str = "AI 改写的这几段。", round_id: str = "r1") -> dict[str, Any]:
    return _recorded(agent_tools.propose_text_change(str(book), THREAD, round_id, "c1", rationale="改", replace_from=first, replace_to=last,
                                                     head=P[first - 1][:12], new_text=text))


AUTHOR_EDITS = {
    # 改了第 3 段（在段尾补一句，开头不动）。
    "edit-3": lambda paragraphs: [*paragraphs[:2], paragraphs[2] + AUTHOR, *paragraphs[3:]],
    # 在第 2、3 段中间插一段。
    "insert-between": lambda paragraphs: [*paragraphs[:2], AUTHOR, *paragraphs[2:]],
    # 只改第 5 段。
    "edit-5": lambda paragraphs: [*paragraphs[:4], paragraphs[4] + AUTHOR, *paragraphs[5:]],
}


@pytest.mark.parametrize("edit", list(AUTHOR_EDITS), ids=list(AUTHOR_EDITS))
def test_replacing_paragraphs_two_to_three_records_both_and_tells_an_author_edit_inside_from_one_outside(book: Path, edit: str) -> None:
    item = _replace(book, 2, 3)
    _write(book, AUTHOR_EDITS[edit](P))
    stored = get_item(book, item["id"])
    assert stored is not None
    recorded = stored["target"][PARAGRAPH_TEXTS]
    assert recorded == [P[1], P[2]]
    now = _now(book)
    if edit == "edit-5":
        assert now[1:3] == recorded
    else:
        # 这一格是给前端判「原文已变」的料：作者改过的第 3 段（插段那种，现在的第 3 段是作者插的那一段）和记下的不一样。
        assert now[1] == recorded[0] and now[2] != recorded[1]


def test_a_delete_range_records_them_too_and_an_insert_records_none(book: Path) -> None:
    deleted = _recorded(agent_tools.propose_text_change(str(book), THREAD, "r1", "c1", rationale="删", delete_from=4, delete_to=6,
                                                        head=P[3][:12], new_text=""))
    assert deleted["target"][PARAGRAPH_TEXTS] == P[3:6]
    inserted = _recorded(agent_tools.propose_text_change(str(book), THREAD, "r1", "c1", rationale="补", after_paragraph=1,
                                                         head=P[0][:12], new_text="插进来的一段。"))
    assert PARAGRAPH_TEXTS not in inserted["target"]


def test_the_texts_are_in_the_coordinates_the_ai_saw_with_pending_proposals_overlaid(book: Path) -> None:
    """段号对着叠着这条对话里还待定的提议的那一份（同 head）：前面插了一段待定的，第 3 段是原书第 2 段。"""
    _recorded(agent_tools.propose_text_change(str(book), THREAD, "r1", "c1", rationale="补", after_paragraph=1,
                                              head=P[0][:12], new_text="插进来的一段。"))
    item = _recorded(agent_tools.propose_text_change(str(book), THREAD, "r1", "c1", rationale="改", replace_from=3, replace_to=4,
                                                     head=P[1][:12], new_text="AI 改写。"))
    assert item["target"][PARAGRAPH_TEXTS] == [P[1], P[2]]


def test_a_new_version_records_the_book_paragraphs_it_maps_back_to(book: Path) -> None:
    """同一家的新一版换算到不叠这一家的那一份上（`family_free_target`）：段号、head、原文那一格一起换——记的是书里第 5 段，不是第 1 版换进去的字。"""
    first = _replace(book, 5, 5, "第一版：沈砚收住脚。")
    with derived_from_item(first["id"]):
        second = _recorded(agent_tools.propose_text_change(str(book), THREAD, "r2", "c1", rationale="再改", replace_from=5, replace_to=5,
                                                           head="第一版：沈砚收住脚。"[:12], new_text="第二版：沈砚站定。"))
    assert (second["target"]["head"], second["target"][PARAGRAPH_TEXTS]) == (P[4][:12], [P[4]])
    assert second["variantGroup"] == first["variantGroup"]


def test_two_candidates_for_the_same_paragraphs_stay_one_group_even_if_their_recorded_texts_differ(book: Path) -> None:
    """原文那一格不算进「同一处的候选」那一组（`change_set.append_item` 的 `group_target`）：段号、head 一样的两条照旧是一组，记下那一刻那几段的字
    一样不一样（中间作者改过）不另分。直接记两条（同一条对话里第二条是对着叠过第一条的那一份提的，坐标就不一样了，造不出这一种）。"""
    from backend.change_set import append_item, proposal_base

    def record(texts: list[str], round_id: str) -> dict[str, Any]:
        target = {"chapter_id": "c1", "anchor": "", "replace_from": 2, "replace_to": 3, "head": P[1][:12], PARAGRAPH_TEXTS: texts}
        return append_item(str(book), thread_id=THREAD, round_id=round_id, kind="text.replace", target=target,
                           payload={"text": "候选。", "draftIssues": []}, rationale="候选",
                           base=proposal_base(str(book), "text.replace", {"chapter_id": "c1"}))

    first = record([P[1], P[2]], "r1")
    second = record([P[1], P[2] + AUTHOR], "r2")
    assert second["variantGroup"] == first["variantGroup"]


@pytest.mark.parametrize("edit", list(AUTHOR_EDITS), ids=list(AUTHOR_EDITS))
def test_the_stand_in_list_tells_whether_the_recorded_paragraphs_changed(book: Path, edit: str) -> None:
    """替身的待处理清单那一格 `drifted`（作者 11-03 定 D-1）：带原文那一格的段号类——改了第 3 段、2–3 中间插了一段是 True，只改第 5 段是 False。
    ~~插入那一种、没那一格的老条目判不了，给 `None`~~：第 4 批起正文两类搬到后端（单子 order-adopt-b4），这两种也照采纳那一道判（`adopt_judge.judge`）：
    叠着前面那一条记下的插入，单看书「校验头对不上」→ True（同前端替身那一格）；老条目照段号 + 校验头，只有 2–3 中间插了一段那一种把第 5 段挤走了 → True。"""
    from backend import auto_step
    from backend.change_set import append_item, proposal_base

    item = _replace(book, 2, 3)
    # 叠着前面那一条（第 2–3 段换成一段）这一章是 5 段：插在最后一段（原第 6 段）后面。
    inserted = _recorded(agent_tools.propose_text_change(str(book), THREAD, "r1", "c1", rationale="补", after_paragraph=5,
                                                         head=P[5][:12], new_text="插在最后。"))
    old_target = {"chapter_id": "c1", "anchor": "", "replace_from": 5, "replace_to": 5, "head": P[4][:12]}
    old = append_item(str(book), thread_id=THREAD, round_id="r0", kind="text.replace", target=old_target,
                      payload={"text": "老条目改写的第五段。", "draftIssues": []}, rationale="老条目",
                      base=proposal_base(str(book), "text.replace", {"chapter_id": "c1"}))
    _write(book, AUTHOR_EDITS[edit](P))
    pending = {one["id"]: one for one in auto_step.pending_proposals(str(book), THREAD)}
    assert pending[item["id"]]["drifted"] is (edit != "edit-5")
    assert pending[inserted["id"]]["drifted"] is True
    assert pending[old["id"]]["drifted"] is (edit == "insert-between")


# ---------------------------------------------------------------------------
# 正文模型那一路
# ---------------------------------------------------------------------------


def _handoff(**changes: Any) -> writer.Handoff:
    base = writer.Handoff(
        action="replace_range", chapter_id="c1", after_paragraph=None, from_paragraph=2, to_paragraph=4, head=P[1][:12], volume_id=None,
        after_id=None, title=None, goal="写紧一点", viewpoint=None, characters=(), length=None, avoid=(), refs=(), approach="压短", details=(),
        open_questions=(), rationale="照交接单写。", target_text=tuple(P[1:4]),
    )
    return replace(base, **changes)


def test_the_prose_model_path_checks_every_paragraph_of_the_range_not_just_the_opening(book: Path) -> None:
    """起草之后作者改了第 2–4 段中间那一段（开头不动）→ 走「改了」那一支：按段号覆盖、理由末尾加「第 3 段此前已改动，请注意核对。」；
    记进清单的那一条带原文那一格（现在的第 2–4 段）。不改 → 照旧，不加那一句。"""
    handoff = _handoff()
    assert writer.placed_on_book(str(book), THREAD, handoff) == (handoff, "")

    edited = AUTHOR_EDITS["edit-3"](P)
    _write(book, edited)
    assert writer.placed_on_book(str(book), THREAD, handoff) == (handoff, writer.CHANGED_NOTE.format(old=3))
    recorded = writer.record_prose(str(book), THREAD, "r1", None, handoff, "正文模型写的两段。")
    assert "error" not in recorded, recorded
    item = recorded["item"]
    assert item["rationale"].endswith(writer.CHANGED_NOTE.format(old=3))
    assert (item["target"]["replace_from"], item["target"]["replace_to"]) == (2, 4)
    assert item["target"][PARAGRAPH_TEXTS] == edited[1:4]


def test_an_old_handoff_without_its_kept_paragraphs_still_goes_by_the_opening(book: Path) -> None:
    """没留底的老交接单（这一格加上之前起草的）：照旧只看开头，不比、不崩。"""
    handoff = _handoff(target_text=None)
    _write(book, AUTHOR_EDITS["edit-3"](P))
    assert writer.placed_on_book(str(book), THREAD, handoff) == (handoff, "")
