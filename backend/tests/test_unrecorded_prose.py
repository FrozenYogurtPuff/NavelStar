"""正文模型写好了、记进清单失败时，正文留在交接单上：能看、能复制、能「再记一次」（单子 order-be-keep-unrecorded-prose）。

- 记不进去（写的这一阵书改了、head 对不上……）、带着段号标记：交接单上留着那一份（`unrecordedProse`），`lastError` 是原因，清单里没有新提议；
  告诉对话模型的那一句说清写好了、没记进去、正文在卡上，不带全文。
- 改交接单（版本加一）不清；作者点「再记一次」（`POST …/handoffs/{id}/record`）照这张交接单**现在**的位置记，不调正文模型；记成了清空、挂上提议。
- 位置还不对：回原因、正文照留；作者不要了：清空；只读锁定：不记。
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
from backend.app import RECORD_READONLY, create_app
from backend.change_set import list_thread_items
from backend.collab import set_ai_mode
from backend.manuscript import save_chapter_text
from backend.storage import create_package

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


# 写的这一阵作者改了第 3 回第 6 段（交接单 `head` 核的那一段）。
CHANGED_SIX = "第3回第6段改过了：灯早就吹了，巷子里一片黑。"


def _change_paragraph_six(book: Path) -> None:
    save_chapter_text(str(book), "c3", "\n".join([*CHAPTERS[3][:5], CHANGED_SIX]))


def _failed_write(book: Path, monkeypatch: pytest.MonkeyPatch) -> tuple[Providers, dict[str, Any]]:
    """起草 → 作者批准 → 正文模型写的这一阵书改了 → 记不进去。交回（假服务商，那张交接单现在的样子）。之后几轮对话模型怎么回，往 `script` 后面接。"""
    _settings()
    providers = Providers([[("draft_handoff", _handoff())], "起草好了。", "写好了。"], [FIRST])
    providers.before_prose = lambda: _change_paragraph_six(book)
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
    assert "第 6 段现在开头是" in card["lastError"]["message"]
    assert card["lastError"]["message"] in result["message"]
    for words in ("正文没丢", "再记一次", f"handoff_id={card['id']}", "不用让正文模型重写"):
        assert words in result["message"], (words, result["message"])
    assert all(line not in result["message"] for line in FIRST.split("\n"))
    assert list_thread_items(book, THREAD) == []
    assert len(providers.handoffs) == 1


def test_after_the_place_is_fixed_record_again_lands_the_same_prose_without_calling_the_writer(
    book: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """AI 照那一句用 `draft_handoff` 带 `handoff_id` 改「写在哪」（版本加一，正文照留），作者点「再记一次」：照交接单现在的位置记，清单多一条、正文
    一字不差，交接单写好了、挂上那一条、正文清空；正文模型一次都没再调。刀：版本加一时清掉 → 红；按旧位置记 → 红。"""
    providers, card = _failed_write(book, monkeypatch)
    providers.script += [[("draft_handoff", {**_handoff(head=CHANGED_SIX[:12]), "handoff_id": card["id"]})], "改好了，请再记一次。"]
    _post(book, "第六段改过了，照现在的样子改一下写在哪。", run="run-3")
    [edited] = _handoffs(book)
    assert (edited["version"], edited["status"], edited["unrecordedProse"]) == (card["version"] + 1, "pending", FIRST)
    writer_calls = len(providers.handoffs)

    response = _record(book, card["id"])

    assert response.status_code == 200, response.text
    recorded = response.json()
    [item] = list_thread_items(book, THREAD)
    assert item["payload"]["text"] == FIRST and item["target"]["head"] == CHANGED_SIX[:12]
    assert (recorded["status"], recorded["proposalItemId"], recorded["unrecordedProse"], recorded["lastError"]) == ("written", item["id"], None, None)
    assert len(providers.handoffs) == writer_calls


def test_record_again_at_a_place_that_still_does_not_fit_keeps_the_prose(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """位置还是不对（没改过「写在哪」就点）：回原因、正文照留、还是待批准，清单里没有。"""
    _, card = _failed_write(book, monkeypatch)

    response = _record(book, card["id"])

    assert response.status_code == 422, response.text
    body = response.json()
    assert "第 6 段现在开头是" in body["detail"]
    current = body["current"]
    assert (current["status"], current["unrecordedProse"], current["lastError"]) == ("pending", FIRST, {"message": body["detail"]})
    assert list_thread_items(book, THREAD) == []


def test_discarding_the_handoff_clears_the_prose(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _, card = _failed_write(book, monkeypatch)

    response = TestClient(create_app(book)).post(f"/agent/threads/{THREAD}/handoffs/{card['id']}/discard")

    assert response.status_code == 200, response.text
    assert (response.json()["status"], response.json()["unrecordedProse"]) == ("discarded", None)
    assert _record(book, card["id"]).status_code == 409


def test_record_again_is_refused_while_readonly(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """只读锁定：不记，回那一句（同卡上那颗按钮悬停那一句），正文照留。"""
    _, card = _failed_write(book, monkeypatch)
    set_ai_mode(book, "readonly")

    response = _record(book, card["id"])

    assert response.status_code == 409, response.text
    assert response.json()["error"] == "readonly" and response.json()["detail"] == RECORD_READONLY
    assert _handoffs(book)[0]["unrecordedProse"] == FIRST
    assert list_thread_items(book, THREAD) == []


def test_prose_with_paragraph_markers_stays_and_record_again_says_why(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """带着段号标记写回来的也留下；照原样再记一次也是同一道挡住，回那一句、正文照留（只能复制下来删掉标记再用）。"""
    marked = "新写的一段，雨还没停。\n[8] 抄进来的一段。"
    _settings()
    Providers([[("draft_handoff", _handoff())], "起草好了。", "写好了。"], [marked]).install(monkeypatch)
    _post(book, run="run-1")
    drafted = _results(book, "draft_handoff")[0]
    _post(book, APPROVE, run="run-2", approve={"id": drafted["handoff_id"], "version": drafted["version"]})
    [card] = _handoffs(book)
    assert card["unrecordedProse"] == marked

    response = _record(book, card["id"])

    assert response.status_code == 422 and "段号标记" in response.json()["detail"]
    assert _handoffs(book)[0]["unrecordedProse"] == marked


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
    assert columns[-1] == "unrecorded_prose"
