"""正文模型写好了、加入提议列表失败时，正文留在交接单上：能看、能「复制」、能「加入提议列表」（单子 order-be-keep-unrecorded-prose；~~「复制正文」
「再记一次」~~，作者 10-28：「看不懂，不是人话，改」）。

- 加不进去（写的这一阵那一章锁上了、删了……）：交接单上留着那一份（`unrecordedProse`），`lastError` 是原因，清单里没有新提议；告诉对话模型的
  那一句说清写好了、没加进去、正文在卡上，不带全文。~~写的这一阵书改了、head 对不上~~、~~带着段号标记~~：对着现在的书放、摘掉标记再记（单子
  order-be-writer-auto-resolve，见 `test_writer_auto_resolve`），不再留在卡上。
- 改交接单（版本加一）不清；作者点「加入提议列表」（`POST …/handoffs/{id}/record`）照这张交接单**现在**的位置加，不调正文模型；加成了清空、挂上提议。
- 还锁着：回原因、正文照留；作者不要了：~~清空~~ 照留，撤回以后照样能加（作者 10-28 要能撤回放弃）；只读锁定：不加。
- 旧版 collab（`handoff` 没有这一列）打开时补上，照样读写。
夹具是编的正文（`test_writer_handoff` 那一本三章的书）。
"""
from __future__ import annotations

import sqlite3
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend import handoff_store
from backend import writer as writer_module
from backend.agent import ROUND_ENDED_WRITING, WRITE_STOPPED
from backend.app import create_app
from backend.change_set import list_thread_items
from backend.collab import set_ai_mode
from backend.locks import toggle_lock
from backend.manuscript import delete_chapter
from backend.routes.collab import RECORD_READONLY
from backend.storage import create_package
from backend.writer import MARKED_REASON, author_reason

from .test_writer_handoff import (
    APPROVE,
    CHAPTERS,
    FIRST,
    SEED,
    THREAD,
    Providers,
    _handoff,
    _handoffs,
    _post,
    _results,
    _settings,
    fresh_provider_memory,
    make_book,
)


@pytest.fixture(autouse=True)
def _fresh_memory(monkeypatch: pytest.MonkeyPatch) -> None:
    fresh_provider_memory(monkeypatch)


@pytest.fixture
def book(tmp_path: Path) -> Path:
    return make_book(tmp_path)


# ~~写的这一阵作者改了第 3 回第 6 段（`CHANGED_SIX`）~~：书改了、位置对不上的不再记不进去（单子 order-be-writer-auto-resolve），换成锁上第 3 回。
def _lock_c3(book: Path) -> None:
    toggle_lock(str(book), "chapter", "c3")


# 锁着时交接单上给作者看的那一句（`writer.author_reason`）。
LOCKED_C3 = "那一处锁着（『第3章「第3回」』）。"


def _failed_write(book: Path, monkeypatch: pytest.MonkeyPatch) -> tuple[Providers, dict[str, Any]]:
    """起草 → 作者批准 → 正文模型写的这一阵作者锁上了第 3 回 → 记不进去。交回（假服务商，那张交接单现在的样子）。之后几轮对话模型怎么回，往 `script`
    后面接。"""
    _settings()
    providers = Providers([[("draft_handoff", _handoff())], "起草好了。", "写好了。"], [FIRST])
    providers.before_prose = lambda: _lock_c3(book)
    providers.install(monkeypatch)
    _post(book, run="run-1")
    drafted = _results(book, "draft_handoff")[0]
    _post(book, APPROVE, run="run-2", approve={"id": drafted["handoff_id"], "version": drafted["version"]})
    [card] = _handoffs(book)
    return providers, card


def _record(book: Path, handoff_id: str) -> Any:
    return TestClient(create_app(book)).post(f"/agent/threads/{THREAD}/handoffs/{handoff_id}/record")


def test_prose_that_cannot_be_recorded_stays_on_the_handoff(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """记不进去：正文留在交接单上、`lastError` 是原因、清单里没有新提议。告诉对话模型的那一句说清楚，不带全文。刀：不存 → 这一条红。"""
    providers, card = _failed_write(book, monkeypatch)

    result = _results(book, "write_prose")[0]
    assert result["error"] == "invalid_target" and result["unrecorded"] is True, result
    assert card["status"] == "pending" and card["unrecordedProse"] == FIRST
    # 交接单上是给作者看的那一句；回给对话模型的照旧是对 AI 说的原句（单子 order-be-keep-unrecorded-prose-fix1）。
    assert card["lastError"]["message"] == LOCKED_C3
    assert "已经由作者锁定（定版）" in result["message"] and "别再对它提议" in result["message"]
    # 按钮名照屏幕上的（作者 10-28：~~「再记一次」「复制正文」~~ → 「加入提议列表」「复制」）：AI 会照着跟作者说。
    for words in ("正文没丢", "点「加入提议列表」", "点「复制」", f"handoff_id={card['id']}", "不用让正文模型重写"):
        assert words in result["message"], (words, result["message"])
    assert "再记一次" not in result["message"] and "记进" not in result["message"]
    assert all(line not in result["message"] for line in FIRST.split("\n"))
    assert list_thread_items(book, THREAD) == []
    assert len(providers.handoffs) == 1



def _failed_write_with(book: Path, monkeypatch: pytest.MonkeyPatch, change: Any) -> tuple[dict[str, Any], dict[str, Any]]:
    """同 `_failed_write`，写的这一阵做的是 `change`。交回（write_prose 回给对话模型的那一份，那张交接单）。"""
    _settings()
    providers = Providers([[("draft_handoff", _handoff())], "起草好了。", "写好了。"], [FIRST])
    providers.before_prose = change
    providers.install(monkeypatch)
    _post(book, run="run-1")
    drafted = _results(book, "draft_handoff")[0]
    _post(book, APPROVE, run="run-2", approve={"id": drafted["handoff_id"], "version": drafted["version"]})
    return _results(book, "write_prose")[0], _handoffs(book)[0]


@pytest.mark.parametrize(("change", "author", "to_ai"), [
    (_lock_c3, LOCKED_C3, "已经由作者锁定（定版）"),
    (lambda book: delete_chapter(str(book), "c3"), "要写进的那一章找不到了，加不进提议列表。", "找不到章节「c3」"),
], ids=["locked", "chapter-deleted"])
def test_the_reason_on_the_handoff_is_for_the_author_and_the_ai_keeps_its_own(
    book: Path, monkeypatch: pytest.MonkeyPatch, change: Any, author: str, to_ai: str,
) -> None:
    """写的这一阵那一章锁上了 / 删了：照旧记不进去，正文留在交接单上；`lastError` 是作者口吻（不带「你」、不叫谁重读；锁着的带上锁的是哪个），回给
    对话模型的那一句照旧是对 AI 说的原句（单子 order-be-keep-unrecorded-prose-fix1）。~~书改了 / 段数少了~~：对着现在的书放，不再走这里（单子
    order-be-writer-auto-resolve）。刀：`lastError` 存回给 AI 的那句 → 红；锁着也照样记 → 红。"""
    result, card = _failed_write_with(book, monkeypatch, lambda: change(book))

    reason = card["lastError"]["message"]
    assert reason == author
    assert "你" not in reason and "重读" not in reason
    assert to_ai in result["message"] and result["unrecorded"] is True
    assert (card["status"], card["unrecordedProse"]) == ("pending", FIRST)
    assert list_thread_items(book, THREAD) == []


@pytest.mark.parametrize(("to_ai", "written", "author"), [
    ("第 3 段现在开头是『改过的字』，和你给的『原来的字』不一样，先重读这一章", False, "第 3 段改过了，位置对不上，没写。"),
    ("这一章的段落范围倒置了，先重读这一章", True, "交接单上写的段落范围前后倒了，位置对不上。"),
    ("『夜试』在作者锁定（定版）的『第1回』里，只能读，不能改；别再对它提议。", True, "那一处锁着（在『第1回』里）。"),
    ("只读锁定中：整本书已经由作者锁定，只能读，不能改；别再对它提议。", False, "只读锁定中，没写。"),
    ("找不到章节「01JCH000000000000000000001」", True, "要写进的那一章找不到了，加不进提议列表。"),
    ("refs 第 2 处：段落区间不对，c1 有 3 段，合法的是 0 ≤ paragraph_start < paragraph_end ≤ 3", False, "要照应的前文第 2 处对不上了（那一章改过了），没写。"),
    (writer_module.NO_NOTES, False, "交接单上有几格不全，没开写。"),
    ("这条对话里你还有一条没处理，先重读一下。", True, "书里那一处和交接单对不上了，加不进提议列表。"),
], ids=["head-before-writing", "reversed", "locked-inside", "readonly", "chapter-gone", "ref", "notes", "anything-else"])
def test_author_reason_turns_each_sentence_for_the_ai_into_one_for_the_author(to_ai: str, written: bool, author: str) -> None:
    assert author_reason(to_ai, written=written) == author


def test_sentences_already_for_people_pass_through_unchanged() -> None:
    """「上一次没写成」那几种（服务商出错、停掉、这一轮结束时还在写、正文模型用不了）：逐句核过不带「你」、不叫谁重读，原样存。"""
    sentences = [
        *(sentence + writer_module.NOT_WRITTEN for sentence in writer_module.ERROR_SENTENCES.values()),
        WRITE_STOPPED, ROUND_ENDED_WRITING,
        "正文模型“pen-1”所在的档案“档案乙”已停用，这一段没写，也没加入提议列表。请前往「设置 · 模型」更换正文模型，或者把正文模型清空（清空就用对话模型写）。",
    ]
    for sentence in sentences:
        assert "你" not in sentence and "重读" not in sentence, sentence
        assert author_reason(sentence, written=False) == sentence

def test_after_the_place_is_fixed_record_again_lands_the_same_prose_without_calling_the_writer(
    book: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """第 3 回锁着，AI 照那一句用 `draft_handoff` 带 `handoff_id` 把「写在哪」改到第 2 回（版本加一，正文照留），作者点「加入提议列表」（~~「再记一次」~~）：
    照交接单现在的位置记，清单多一条、正文一字不差，交接单写好了、挂上那一条、正文清空；正文模型一次都没再调。刀：版本加一时清掉 → 红；按旧位置记 → 红。"""
    providers, card = _failed_write(book, monkeypatch)
    elsewhere = _handoff(chapter_id="c2", after_paragraph=3, head=CHAPTERS[2][2][:12])
    providers.script += [[("draft_handoff", {**elsewhere, "handoff_id": card["id"]})], "改好了，请点「加入提议列表」。"]
    _post(book, "第三回锁了，换到第二回第三段后面。", run="run-3")
    [edited] = _handoffs(book)
    assert (edited["version"], edited["status"], edited["unrecordedProse"]) == (card["version"] + 1, "pending", FIRST)
    writer_calls = len(providers.handoffs)

    response = _record(book, card["id"])

    assert response.status_code == 200, response.text
    recorded = response.json()
    [item] = list_thread_items(book, THREAD)
    assert item["payload"]["text"] == FIRST
    assert (item["target"]["chapter_id"], item["target"]["after_paragraph"], item["target"]["head"]) == ("c2", 3, CHAPTERS[2][2][:12])
    assert (recorded["status"], recorded["proposalItemId"], recorded["unrecordedProse"], recorded["lastError"]) == ("written", item["id"], None, None)
    assert len(providers.handoffs) == writer_calls


def test_record_again_while_it_is_still_locked_keeps_the_prose(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """还锁着（没改过「写在哪」、也没解锁就点）：回原因、正文照留、还是待批准，清单里没有。"""
    _, card = _failed_write(book, monkeypatch)

    response = _record(book, card["id"])

    assert response.status_code == 422, response.text
    body = response.json()
    assert body["detail"] == LOCKED_C3
    current = body["current"]
    assert (current["status"], current["unrecordedProse"], current["lastError"]) == ("pending", FIRST, {"message": body["detail"]})
    assert list_thread_items(book, THREAD) == []


def test_discarding_keeps_the_prose_and_after_restoring_it_can_still_be_added(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """作者「不要了」（~~正文跟着清空~~，作者 10-28 要能撤回放弃）：正文照留，放弃了的时候加不了；撤回 → 待批准、版本号同前、原因和正文都还在；
    解了锁再点「加入提议列表」照样加成，正文模型没再调。刀：放弃照旧清正文 → 这一条红。"""
    providers, card = _failed_write(book, monkeypatch)
    client = TestClient(create_app(book))

    discarded = client.post(f"/agent/threads/{THREAD}/handoffs/{card['id']}/discard")

    assert discarded.status_code == 200, discarded.text
    assert (discarded.json()["status"], discarded.json()["unrecordedProse"]) == ("discarded", FIRST)
    assert _record(book, card["id"]).status_code == 409  # 放弃了的先撤回才能加

    restored = client.post(f"/agent/threads/{THREAD}/handoffs/{card['id']}/restore")

    assert restored.status_code == 200, restored.text
    back = restored.json()
    assert (back["status"], back["version"], back["handoff"], back["lastError"], back["unrecordedProse"]) == (
        "pending", card["version"], card["handoff"], card["lastError"], FIRST)
    _lock_c3(book)  # 解锁（`toggle_lock` 再点一下）
    writer_calls = len(providers.handoffs)

    response = _record(book, card["id"])

    assert response.status_code == 200, response.text
    [item] = list_thread_items(book, THREAD)
    assert item["payload"]["text"] == FIRST and response.json()["status"] == "written"
    assert len(providers.handoffs) == writer_calls


def test_record_again_is_refused_while_readonly(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """只读锁定：不记，回那一句（同卡上那颗按钮悬停那一句），正文照留。"""
    _, card = _failed_write(book, monkeypatch)
    set_ai_mode(book, "readonly")

    response = _record(book, card["id"])

    assert response.status_code == 409, response.text
    assert response.json()["error"] == "readonly" and response.json()["detail"] == RECORD_READONLY
    assert _handoffs(book)[0]["unrecordedProse"] == FIRST
    assert list_thread_items(book, THREAD) == []


def test_old_prose_left_with_paragraph_markers_is_stripped_when_added(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """旧交接单上留着的、带着段号标记的那一份（单子 order-be-writer-auto-resolve 之前写回来、`MARKED_REASON` 挡下的）：点「加入提议列表」摘掉标记再记，
    ~~照原样再记一次也是同一道挡住~~。"""
    marked = "新写的一段，雨还没停。\n[8] 抄进来的一段。"
    _, card = _failed_write(book, monkeypatch)
    handoff_store.start_writing(str(book), THREAD, card["id"], card["version"], "run-x", "")
    handoff_store.back_to_pending(str(book), card["id"], MARKED_REASON, marked)
    _lock_c3(book)  # 解锁

    response = _record(book, card["id"])

    assert response.status_code == 200, response.text
    [item] = list_thread_items(book, THREAD)
    assert item["payload"]["text"] == "新写的一段，雨还没停。\n抄进来的一段。"
    assert response.json()["status"] == "written"


def test_only_one_record_at_a_time_and_a_later_failed_write_keeps_the_earlier_prose(tmp_path: Path) -> None:
    """记的那一下先占住：同一张同时点两下只有一下记得成（第二下 409）。没写出来的那一次（服务商出错、停掉）不带正文：上一次留着的那一份照旧在。"""
    package = tmp_path / "交接.navelstar"
    create_package(package, SEED)
    saved = handoff_store.draft(str(package), THREAD, "r1", {"action": "insert_after"}, "")
    handoff_store.start_writing(str(package), THREAD, saved["id"], 1, "r2", "")
    handoff_store.back_to_pending(str(package), saved["id"], "对不上。", "写好的正文")

    handoff_store.start_recording(str(package), THREAD, saved["id"])
    with pytest.raises(handoff_store.HandoffConflict):
        handoff_store.start_recording(str(package), THREAD, saved["id"])
    handoff_store.back_to_pending(str(package), saved["id"], "还是对不上。")
    handoff_store.start_writing(str(package), THREAD, saved["id"], 1, "r3", "")
    handoff_store.back_to_pending(str(package), saved["id"], "服务商出错了。")

    current = handoff_store.get_handoff(str(package), THREAD, saved["id"])
    assert (current["unrecordedProse"], current["lastError"]) == ("写好的正文", {"message": "服务商出错了。"})


# 补这一列之前那一版的 `handoff`（有 `approved_by`、没有 `unrecorded_prose`）。
OLD_HANDOFF = """
CREATE TABLE handoff (
  id TEXT PRIMARY KEY, thread_id TEXT NOT NULL, created_round_id TEXT NOT NULL, updated_round_id TEXT,
  version INTEGER NOT NULL, edited_by TEXT NOT NULL, status TEXT NOT NULL, handoff_json TEXT NOT NULL, author_words_json TEXT NOT NULL,
  proposal_item_id TEXT, last_error TEXT, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, approved_by TEXT
);
INSERT INTO handoff VALUES ('h-old', 'work~old', 'r1', 'r1', 2, 'author', 'pending', '{"action": "insert_after"}', '[]', NULL,
  '上一次没写成。', '2026-10-20T00:00:00+00:00', '2026-10-20T00:00:00+00:00', NULL);
"""


def test_an_old_collab_without_the_column_opens_and_keeps_prose(tmp_path: Path) -> None:
    """旧书：`handoff` 没有这一列。打开时补上（旧的那几张是空的），照样读得出、写得进。"""
    package = tmp_path / "旧书.navelstar"
    create_package(package, SEED)
    with sqlite3.connect(package / "collab.sqlite3") as conn:
        conn.executescript(OLD_HANDOFF)

    before = handoff_store.get_handoff(str(package), "work~old", "h-old")
    assert (before["version"], before["unrecordedProse"], before["lastError"]) == (2, None, {"message": "上一次没写成。"})
    handoff_store.start_writing(str(package), "work~old", "h-old", 2, "r2", "")
    handoff_store.back_to_pending(str(package), "h-old", "对不上。", "写好的正文")

    assert handoff_store.get_handoff(str(package), "work~old", "h-old")["unrecordedProse"] == "写好的正文"
    with sqlite3.connect(package / "collab.sqlite3") as conn:
        columns = [row[1] for row in conn.execute("PRAGMA table_info(handoff)")]
    # 旧表最后一列是 approved_by：这一列是打开时接在它后面补上的（之后的单子还会往后加列，如 AITRUST 的 prose_cut，所以不钉「最后一列」）。
    assert columns[columns.index("approved_by") + 1] == "unrecorded_prose"
