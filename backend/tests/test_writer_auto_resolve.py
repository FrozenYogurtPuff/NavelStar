"""正文模型写好的那一段，写在哪和书对不上时不卡住，对着现在的书放（单子 order-be-writer-auto-resolve；作者 10-28：「冲突自动解决，有问题的话，提议的
时候直接忽视掉，直接覆盖原文如何呢。用户可以在diff界面自己发现有差异的。」「段落已经被删掉当然不是放到章末，而是插入到该段，让其它段落整体后移」）。

- 起草交接单时后端留底（写在哪那几段当时的原文，接口不给）；记成提议时 head 对不上按先后判：挪了跟着走、改了覆盖、删了插回原位不删别的段，理由末尾
  各加一句作者定的话，记下的 `head` 是现在的开头（前端叠、采纳照它认）；没留底的旧交接单先用 head 找、找不到覆盖。
- 批准、作者改交接单别的格子时也不拦；锁着、章没了照旧挡、正文留在交接单上；行首的段号标记摘掉再记。
- 对话模型自己调 `propose_text_change`、起草交接单那一下照旧核死 head（防它数错段号）。

走产品入口（`POST /agent/chat`，假服务商在 httpx 那一层，同 `test_writer_handoff`）。采纳照前端那一路走（`agent_tools._land_paragraphs`，同
`changeList.ts` 的 `landParagraphs`：按段号、`head` 叠，对不上不叠），写进书再记成已采纳。夹具是编的正文：第 3 回换成六段各不相同的（`DISTINCT`）。
"""
from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend import agent_tools, handoff_store
from backend import writer as writer_module
from backend.app import create_app
from backend.change_set import list_thread_items
from backend.manuscript import save_chapter_text
from backend.storage import load_work

from .test_writer_handoff import (
    APPROVE,
    FIRST,
    THREAD,
    Providers,
    _block,
    _handoff,
    _handoffs,
    _post,
    _results,
    _sent,
    _settings,
    fresh_provider_memory,
    make_book,
)

# 第 3 回：六段，彼此一点不像（两两 `SIMILAR_RATIO` 量出来最多 0.22）。
DISTINCT = [
    "雨下到半夜，巡夜司的院子里只剩一盏灯。",
    "沈砚把名册翻到第三十七页，指尖停在一个被墨点盖住的名字上。",
    "伍长在门外咳了两声，说北衙的人又来要人了。",
    "他没应声，只把青绫纸压在名册底下。",
    "檐下的水一串一串往下掉，打在石阶上。",
    "过了很久，他才起身去摘墙上的灯笼。",
]
# 第 2 段改了几个字（开头 12 个字跟着变了，和原来那一段还很像）。
EDITED_TWO = "沈砚把名册翻到第三十八页，指尖停在一个被墨点盖住的名字上。"
NEW_PARAGRAPH = "门外的更鼓敲过了三下。"
FIRST_LINES = FIRST.split("\n")
RATIONALE = "接着上一段写巡夜。"


@pytest.fixture(autouse=True)
def _fresh_memory(monkeypatch: pytest.MonkeyPatch) -> None:
    fresh_provider_memory(monkeypatch)


@pytest.fixture
def book(tmp_path: Path) -> Path:
    package = make_book(tmp_path)
    save_chapter_text(str(package), "c3", "\n".join(DISTINCT))
    return package


def _set_c3(book: Path, paragraphs: list[str]) -> None:
    save_chapter_text(str(book), "c3", "\n".join(paragraphs))


def _args(**changes: Any) -> dict[str, Any]:
    """插在第 2 段后面（`head` 是第 2 段开头）；`changes` 换几格。"""
    return _handoff(**{"after_paragraph": 2, "head": DISTINCT[1][:12], "rationale": RATIONALE, **changes})


def _write_while(book: Path, monkeypatch: pytest.MonkeyPatch, args: dict[str, Any], change: Callable[[], None]) -> tuple[dict[str, Any], dict[str, Any]]:
    """起草（对着 `DISTINCT` 核死、留底）→ 作者批准 → 正文模型写的这一阵做 `change` → 记。交回（write_prose 回给对话模型的那一份，那张交接单）。"""
    _settings()
    providers = Providers([[("draft_handoff", args)], "起草好了。", "写好了。"], [FIRST])
    providers.before_prose = change
    providers.install(monkeypatch)
    _post(book, run="run-1")
    drafted = _results(book, "draft_handoff")[0]
    assert drafted["status"] == "pending", drafted
    _post(book, APPROVE, run="run-2", approve={"id": drafted["handoff_id"], "version": drafted["version"]})
    return _results(book, "write_prose")[0], _handoffs(book)[0]


def _merged_c3(book: Path) -> list[str]:
    """这条对话里叠上待定提议以后的第 3 回（read_chapter、交接包看到的那一份）。"""
    merged, _ = agent_tools._merged_work(load_work(book), str(book), THREAD)
    chapter = next(one for one in merged["chapters"] if one["id"] == "c3")
    return agent_tools._addressable_paragraphs(chapter["text"])


def _adopt(book: Path, item: dict[str, Any]) -> list[str]:
    """照前端点「应用」那一路采纳：按记下的段号、`head` 叠到书里现在那一章上（叠不上就是前端那一档「原文已变」），写进书、记成已采纳。交回书里的第 3 回。"""
    before = next(one for one in load_work(book)["chapters"] if one["id"] == "c3")["text"]
    [form] = agent_tools._paragraph_forms(item["target"])
    landed, why = agent_tools._land_paragraphs(before, *form, item["target"].get("head"), item["payload"]["text"])
    assert landed is not None, why
    client = TestClient(create_app(book))
    assert client.put("/chapters/c3/text", json={"text": landed}).status_code == 200
    application = {"kind": "chapter", "chapterId": "c3", "before": before, "after": landed, "contextBefore": "", "contextAfter": ""}
    response = client.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": application})
    assert response.status_code == 200, response.text
    return agent_tools._addressable_paragraphs(next(one for one in load_work(book)["chapters"] if one["id"] == "c3")["text"])


def _recorded(book: Path, result: dict[str, Any], card: dict[str, Any]) -> dict[str, Any]:
    """记成了：回包不是错、交接单写成了、正文没留在卡上、清单里就这一条。交回那一条。"""
    assert "error" not in result, result
    [item] = list_thread_items(book, THREAD)
    assert (card["status"], card["proposalItemId"], card["unrecordedProse"], card["lastError"]) == ("written", item["id"], None, None)
    assert item["payload"]["text"] == FIRST
    return item


# ---------------------------------------------------------------------------
# 挪了 / 改了 / 删了
# ---------------------------------------------------------------------------


def test_the_paragraph_edited_while_writing_is_overwritten_by_number_with_the_current_head(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """改了：写的这一阵作者改了第 2 段几个字（开头跟着变了）→ 不退回，照段号插在现在的第 2 段后面；记下的 `head` 是现在的开头，理由末尾那一句是
    作者定的字；回给对话模型的那一句说放在了哪、是自动对的位置。叠加、采纳照常：书里第 2 段后面多了写的那两段，别的一段没动。
    刀：不换 `head` → 记成那一下就被 `propose_text_change` 的 head 核对退回、红在 `_recorded` 那一句（~~采纳那一下叠不上~~：采纳排在它后面，走不到）；
    不加理由那一句 → 红。"""
    result, card = _write_while(book, monkeypatch, _args(), lambda: _set_c3(book, [DISTINCT[0], EDITED_TWO, *DISTINCT[2:]]))

    item = _recorded(book, result, card)
    assert (item["kind"], item["target"]["after_paragraph"], item["target"]["head"]) == ("text.insert", 2, EDITED_TWO[:12])
    assert item["rationale"] == f"{RATIONALE}第 2 段此前已改动，请注意核对。"
    assert f"插在第 2 段（开头「{EDITED_TWO[:12]}」）后面" in result["message"]
    assert "自动对的位置：第 2 段此前已改动，请注意核对。" in result["message"] and "diff" in result["message"]
    expected = [DISTINCT[0], EDITED_TWO, *FIRST_LINES, *DISTINCT[2:]]
    assert _merged_c3(book) == expected
    assert _adopt(book, item) == expected


def test_a_paragraph_that_moved_while_writing_is_followed(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """挪了：写的这一阵作者在第 2 段前面插了一段 → 原来的第 2 段现在是第 3 段，跟着它走（插在第 3 段后面），理由那一句说清。刀：挪了不跟、按段号
    覆盖 → 这一条红。"""
    result, card = _write_while(book, monkeypatch, _args(), lambda: _set_c3(book, [DISTINCT[0], NEW_PARAGRAPH, *DISTINCT[1:]]))

    item = _recorded(book, result, card)
    assert (item["target"]["after_paragraph"], item["target"]["head"]) == (3, DISTINCT[1][:12])
    assert item["rationale"] == f"{RATIONALE}原第 2 段现为第 3 段，请注意核对。"
    expected = [DISTINCT[0], NEW_PARAGRAPH, DISTINCT[1], *FIRST_LINES, *DISTINCT[2:]]
    assert _adopt(book, item) == expected


def test_a_paragraph_deleted_while_writing_gets_the_prose_put_back_in_its_place(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """删了：写的这一阵作者删了第 2 段（现在的第 2 段是原来的第 3 段，一点不像）→ 插回原来的位置（第 1 段后面），不删别的段，后面的整体后移；
    理由那一句说清。刀：删了也覆盖 → 红；相似度阈值改成 0（全当改了）→ 红。"""
    result, card = _write_while(book, monkeypatch, _args(), lambda: _set_c3(book, [DISTINCT[0], *DISTINCT[2:]]))

    item = _recorded(book, result, card)
    assert (item["kind"], item["target"]["after_paragraph"], item["target"]["head"]) == ("text.insert", 1, DISTINCT[0][:12])
    assert item["rationale"] == f"{RATIONALE}第 2 段已删除，已插入原位置，请注意核对。"
    expected = [DISTINCT[0], *FIRST_LINES, *DISTINCT[2:]]
    assert _adopt(book, item) == expected


def test_a_replaced_range_whose_first_paragraph_was_edited_replaces_the_current_paragraphs(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """replace 第 2–3 段，写的这一阵第 2 段改了几个字 → 换掉现在的第 2–3 段，`head` 是现在的开头。"""
    args = _args(action="replace_range", after_paragraph=None, from_paragraph=2, to_paragraph=3)
    result, card = _write_while(book, monkeypatch, args, lambda: _set_c3(book, [DISTINCT[0], EDITED_TWO, *DISTINCT[2:]]))

    item = _recorded(book, result, card)
    assert item["kind"] == "text.replace"
    assert (item["target"]["replace_from"], item["target"]["replace_to"], item["target"]["head"]) == (2, 3, EDITED_TWO[:12])
    assert item["rationale"].endswith("第 2 段此前已改动，请注意核对。")
    assert f"换掉第 2–3 段（第 2 段开头「{EDITED_TWO[:12]}」）" in result["message"]
    assert _adopt(book, item) == [DISTINCT[0], *FIRST_LINES, *DISTINCT[3:]]


def test_a_replaced_range_whose_first_paragraph_was_deleted_is_inserted_and_deletes_nothing(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """replace 第 2–3 段，写的这一阵第 2 段删了 → 按第 2 段判成删了：整块插在第 1 段后面，一段都不删（原来的第 3 段照留）。"""
    args = _args(action="replace_range", after_paragraph=None, from_paragraph=2, to_paragraph=3)
    result, card = _write_while(book, monkeypatch, args, lambda: _set_c3(book, [DISTINCT[0], *DISTINCT[2:]]))

    item = _recorded(book, result, card)
    assert (item["kind"], item["target"]["after_paragraph"], item["target"]["head"]) == ("text.insert", 1, DISTINCT[0][:12])
    assert "replace_from" not in item["target"]
    assert item["rationale"].endswith("第 2 段已删除，已插入原位置，请注意核对。")
    assert _adopt(book, item) == [DISTINCT[0], *FIRST_LINES, *DISTINCT[2:]]


def test_a_chapter_cut_short_while_writing_gets_the_prose_at_its_end(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """段数不够：插在第 6 段后面，写的这一阵这一章只剩 3 段 → 第 6 段没了，插回原位置就是这一章末尾；理由写清。"""
    args = _args(after_paragraph=6, head=DISTINCT[5][:12])
    result, card = _write_while(book, monkeypatch, args, lambda: _set_c3(book, DISTINCT[:3]))

    item = _recorded(book, result, card)
    assert (item["target"]["after_paragraph"], item["target"]["head"]) == (3, DISTINCT[2][:12])
    assert item["rationale"].endswith("第 6 段已删除，已插入原位置，请注意核对。")
    assert _adopt(book, item) == [*DISTINCT[:3], *FIRST_LINES]


def test_a_replaced_range_running_past_the_end_stops_at_the_last_paragraph(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """replace 第 5–6 段，第 5 段没动、这一章只剩 5 段了 → 换到最后一段为止（第 5–5 段），理由那一句说第 6 段不在了。"""
    args = _args(action="replace_range", after_paragraph=None, from_paragraph=5, to_paragraph=6, head=DISTINCT[4][:12])
    result, card = _write_while(book, monkeypatch, args, lambda: _set_c3(book, DISTINCT[:5]))

    item = _recorded(book, result, card)
    assert (item["target"]["replace_from"], item["target"]["replace_to"]) == (5, 5)
    assert item["rationale"].endswith("第 6 段已不在，已换到本章最后一段为止，请注意核对。")
    assert _adopt(book, item) == [*DISTINCT[:4], *FIRST_LINES]


def test_a_place_that_still_fits_is_recorded_as_given_without_a_note(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """书没改：照交接单原样记，理由不加那一句，回给对话模型的那一句只说放在了哪。"""
    result, card = _write_while(book, monkeypatch, _args(), lambda: None)

    item = _recorded(book, result, card)
    assert (item["target"]["after_paragraph"], item["target"]["head"], item["rationale"]) == (2, DISTINCT[1][:12], RATIONALE)
    assert "插在第 2 段" in result["message"] and "自动对的位置" not in result["message"]


@pytest.mark.parametrize(("change", "expected", "note"), [
    (lambda book: _set_c3(book, [DISTINCT[0], NEW_PARAGRAPH, *DISTINCT[1:]]), (3, DISTINCT[1][:12]), "原第 2 段现为第 3 段，请注意核对。"),
    (lambda book: _set_c3(book, [DISTINCT[0], "整段换成了别的话。", *DISTINCT[2:]]), (2, "整段换成了别的话。"), "第 2 段此前已改动，请注意核对。"),
], ids=["moved-found-by-head", "not-found-overwritten"])
def test_an_old_handoff_without_the_snapshot_looks_by_head_and_otherwise_overwrites(
    book: Path, change: Callable[[Path], None], expected: tuple[int, str], note: str,
) -> None:
    """留底这一格加上之前起草的交接单（库里没有 `target_text`）：先用 head 找（恰好一段以它开头就跟着走），找不到就按段号覆盖——整段换成别的话
    也照覆盖（有留底的会判成删了）。"""
    saved = handoff_store.draft(str(book), THREAD, "r1", writer_module.handoff_dict(writer_module.handoff_from_dict(_args())), "")
    stored = handoff_store.sheet(str(book), THREAD, saved["id"])
    assert handoff_store.TARGET_TEXT not in stored
    change(book)

    recorded = writer_module.record_prose(str(book), THREAD, "r1", None, writer_module.handoff_from_dict(stored), FIRST)

    assert "error" not in recorded, recorded
    target = recorded["item"]["target"]
    assert (target["after_paragraph"], target["head"]) == expected
    assert recorded["item"]["rationale"] == f"{RATIONALE}{note}"


# ---------------------------------------------------------------------------
# 留底
# ---------------------------------------------------------------------------


def test_drafting_keeps_the_target_paragraphs_out_of_the_api_and_redrafting_the_place_records_them_again(
    book: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """起草时留底：插在第 2 段后面记第 2 段原文；换第 3–4 段记第 3、4 段。接口回的那一份不带这一格（前端 PATCH 整份照回）。对话模型带 handoff_id
    改「写在哪」：跟着重记。"""
    _settings()
    providers = Providers([[("draft_handoff", _args())], "起草好了。"], [])
    providers.install(monkeypatch)
    _post(book, run="run-1")
    [card] = _handoffs(book)
    assert handoff_store.TARGET_TEXT not in card["handoff"]
    assert handoff_store.sheet(str(book), THREAD, card["id"])[handoff_store.TARGET_TEXT] == [DISTINCT[1]]

    moved = _args(handoff_id=card["id"], action="replace_range", after_paragraph=None, from_paragraph=3, to_paragraph=4, head=DISTINCT[2][:12])
    providers.script += [[("draft_handoff", moved)], "改好了。"]
    _post(book, "换成重写第 3、4 段", run="run-2")

    assert _handoffs(book)[0]["version"] == 2
    assert handoff_store.sheet(str(book), THREAD, card["id"])[handoff_store.TARGET_TEXT] == DISTINCT[2:4]


def _patch(book: Path, handoff_id: str, version: int, handoff: dict[str, Any]) -> Any:
    return TestClient(create_app(book)).patch(f"/agent/threads/{THREAD}/handoffs/{handoff_id}", json={"version": version, "handoff": handoff})


def test_the_author_editing_other_boxes_after_the_book_changed_is_not_refused_and_keeps_the_snapshot(
    book: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """起草之后作者改了第 2 段，再在卡上改「要完成什么」（「写在哪」没动）：不拦（~~422 段号对不上~~），留底照旧是起草时那一段。作者改了「写在哪」
    （接口才改得了）：照起草那样核死段号、head，过了重记留底。"""
    _settings()
    Providers([[("draft_handoff", _args())], "起草好了。"], []).install(monkeypatch)
    _post(book, run="run-1")
    [card] = _handoffs(book)
    _set_c3(book, [DISTINCT[0], EDITED_TWO, *DISTINCT[2:]])

    response = _patch(book, card["id"], 1, {**card["handoff"], "goal": "作者改的：只写到推门。"})

    assert response.status_code == 200, response.text
    assert handoff_store.sheet(str(book), THREAD, card["id"])[handoff_store.TARGET_TEXT] == [DISTINCT[1]]
    stale = _patch(book, card["id"], 2, {**card["handoff"], "after_paragraph": 3})
    assert stale.status_code == 422 and stale.json()["error"] == "invalid_handoff"
    moved = _patch(book, card["id"], 2, {**card["handoff"], "after_paragraph": 3, "head": DISTINCT[2][:12]})
    assert moved.status_code == 200, moved.text
    assert handoff_store.sheet(str(book), THREAD, card["id"])[handoff_store.TARGET_TEXT] == [DISTINCT[2]]


# ---------------------------------------------------------------------------
# 批准、照旧挡的、AI 自己那一路
# ---------------------------------------------------------------------------


def test_approving_after_the_place_changed_still_writes_around_where_it_will_land(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """起草之后、批准之前作者在第 2 段前面插了一段：~~批准不写~~ 照样开写；交接包里「写的位置前后」是对着现在的书放好的那一处（第 3 段后面），
    记成的那一条也在那里。"""
    _settings()
    providers = Providers([[("draft_handoff", _args())], "起草好了。", "写好了。"], [FIRST])
    providers.install(monkeypatch)
    _post(book, run="run-1")
    [card] = _handoffs(book)
    _set_c3(book, [DISTINCT[0], NEW_PARAGRAPH, *DISTINCT[1:]])

    _post(book, APPROVE, run="run-2", approve={"id": card["id"], "version": 1})

    assert len(providers.handoffs) == 1
    around = _block(_sent(providers.handoffs[0]), writer_module.AROUND_LABEL)
    order = [f"[3] {DISTINCT[1]}", "（新写的这一段插在这里）", f"[4] {DISTINCT[2]}"]
    assert [line for line in around.split("\n") if line in order] == order, around
    [item] = list_thread_items(book, THREAD)
    assert item["target"]["after_paragraph"] == 3 and item["rationale"].endswith("原第 2 段现为第 3 段，请注意核对。")


# 写的这一阵那一章锁上了 / 删了：照旧不记、正文留在交接单上，见 `test_unrecorded_prose.py::test_the_reason_on_the_handoff_is_for_the_author_and_the_ai_keeps_its_own`。


def test_paragraph_markers_in_the_written_prose_are_stripped_and_recorded(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """正文模型照着前后文把行首的 `[N] ` 写了回来：~~不记、留在交接单上~~ 摘掉再记，行首的空白照留，理由不提这件事。"""
    _settings()
    prose = "[3] 新写的一段，雨还没停。\n　　[8] 抄进来的一段。"
    providers = Providers([[("draft_handoff", _args())], "起草好了。", "写好了。"], [prose])
    providers.install(monkeypatch)
    _post(book, run="run-1")
    drafted = _results(book, "draft_handoff")[0]
    _post(book, APPROVE, run="run-2", approve={"id": drafted["handoff_id"], "version": 1})

    result = _results(book, "write_prose")[0]
    assert "error" not in result, result
    [item] = list_thread_items(book, THREAD)
    assert item["payload"]["text"] == result["prose"] == "新写的一段，雨还没停。\n　　抄进来的一段。"
    assert item["rationale"] == RATIONALE
    assert _handoffs(book)[0]["status"] == "written"


def test_the_ai_proposing_text_itself_with_a_wrong_head_is_still_sent_back(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """对话模型自己调 `propose_text_change`，head 和第 2 段对不上：照旧退回、叫它重读（防它数错段号），清单里没有，也没自动对位置。刀：AI 那一路
    也放过 → 这一条红。"""
    _settings()
    args = {"chapter_id": "c3", "action": "insert_after", "after_paragraph": 2, "head": EDITED_TWO[:12], "new_text": "补一句。", "rationale": "补"}
    Providers([[("propose_text_change", args)], "好。"], []).install(monkeypatch)
    _post(book)

    [result] = _results(book, "propose_text_change")
    assert result["error"] == "invalid_target" and "先重读这一章" in result["message"], result
    assert list_thread_items(book, THREAD) == []
