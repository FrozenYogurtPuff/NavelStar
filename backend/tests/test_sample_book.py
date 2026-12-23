"""书架上「打开示例书」那一本新的《巡夜录》（CHAPTERSTATE 第 3 节，`backend/sample_book.py`、`seed/sample_book.json`）。

- 老种子 `seed/sample_work.json` 一个字不动（很多测试认它）；命令行 `--sample` 照旧用老的。
- 卷一六章有完整正文（每章 800 字上下）、卷二两章只有章纲；一章定稿、一章已发布，其余草稿。
- 正文、章纲、节拍、时间点和底稿（`sample_book_source.py`）对得上；至少两张设定卡在不同时间点有变化。
- 一条现成的协作对话：作者一句、AI 一段、两条提议（一条已应用、一条待处理）；不配模型也能应用、能撤回。
- 时间挪到「现在」，模型名不是哪一家服务商的；打开过的那一本再点一次照旧回它，不覆盖。
"""
from __future__ import annotations

import hashlib
import json
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient

from backend import sample_book
from backend import sample_book_source as src
from backend.app import create_app
from backend.storage import SEED_PATH, load_work
from backend.text_metrics import manuscript_character_count

# 老种子这一刻的样子（变异点：改了老种子，这里红）。
OLD_SEED_SHA256 = "34641526fb00e9b170f70c0c40e30d96214d83b8e9b6851833c9c2f2fbdee496"


@pytest.fixture
def book(tmp_path: Path) -> Path:
    package = tmp_path / "巡夜录.navelstar"
    sample_book.create_sample_book(package)
    return package


def _chapters(work: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {chapter["id"]: chapter for chapter in work["chapters"]}


def test_the_old_seed_is_untouched_and_the_cli_sample_still_uses_it() -> None:
    assert hashlib.sha256(SEED_PATH.read_bytes()).hexdigest() == OLD_SEED_SHA256
    assert sample_book.SAMPLE_BOOK_PATH != SEED_PATH
    from backend.storage import sample_seed

    assert sample_seed()["chapters"][0]["text"] == "沈砚入司的那个晚上没有月亮。"


def test_volume_one_has_six_written_chapters_and_volume_two_only_outlines(book: Path) -> None:
    work = load_work(book)
    by_volume: dict[str, list[dict[str, Any]]] = {}
    for chapter in work["chapters"]:
        by_volume.setdefault(chapter["volumeId"], []).append(chapter)
    first, second = by_volume["v1"], by_volume["v2"]
    assert len(first) == 6 and len(second) == 2
    for chapter in first:
        assert 700 <= manuscript_character_count(chapter["text"]) <= 900, chapter["title"]
        assert chapter["outline"].strip() and chapter["beats"] and chapter["timePointId"]
        assert "\n\n" not in chapter["text"]  # 段与段之间不留空行
    for chapter in second:
        assert chapter["text"] == "" and chapter["outline"].strip()


def test_one_chapter_final_one_published_the_rest_drafts(book: Path) -> None:
    statuses = [chapter["status"] for chapter in load_work(book)["chapters"]]
    assert sorted(statuses) == sorted(["published", "final"] + ["draft"] * 6)


def test_the_book_matches_its_source_except_the_one_applied_proposal(book: Path) -> None:
    chapters = _chapters(load_work(book))
    for spec in src.CHAPTERS:
        text = "\n".join(spec["paragraphs"])
        if spec["id"] == "c6":
            assert src.OLD_LINE in text and text.count(src.OLD_LINE) == 1
            text = text.replace(src.OLD_LINE, src.NEW_LINE)
        chapter = chapters[spec["id"]]
        assert chapter["text"] == text
        assert chapter["outline"] == spec["outline"]
        assert [beat["title"] for beat in chapter["beats"]] == [beat["title"] for beat in spec["beats"]]
        # 每一拍圈住的是底稿说的那几段（从那一段的开头到那一段的末尾）。
        paragraphs = text.split("\n")
        for beat, wanted in zip(chapter["beats"], spec["beats"], strict=True):
            start, end = beat["range"]["start"], beat["range"]["end"]
            assert text[start:end] == "\n".join(paragraphs[wanted["from"]:wanted["to"] + 1]), beat["title"]


def test_cards_change_over_time_in_more_than_one_chapter(book: Path) -> None:
    work = load_work(book)
    chapter_points = {chapter["timePointId"] for chapter in work["chapters"] if chapter["text"]}
    changing = [card for card in work["concepts"] if len(set(card["snapshots"]) & chapter_points) >= 2]
    assert len(changing) >= 2, [card["title"] for card in work["concepts"]]


def test_the_conversation_has_one_applied_and_one_pending_proposal(book: Path) -> None:
    client = TestClient(create_app(book))
    items = sorted(client.get("/change-items", params={"threadId": src.THREAD_ID}).json(), key=lambda item: item["position"])
    assert [(item["kind"], item["status"]) for item in items] == [("text.replace", "adopted"), ("card.description", "pending")]
    thread = client.get(f"/agent/threads/{src.THREAD_ID}").json()
    assert thread["title"] == src.THREAD_TITLE
    assert len(thread["rounds"]) == 1
    blob = json.dumps(thread, ensure_ascii=False)
    assert src.AUTHOR_SAYS in blob and src.AI_REPLIES.split("\n")[0] in blob


def test_without_a_model_the_pending_one_applies_and_the_applied_one_reverts(book: Path) -> None:
    client = TestClient(create_app(book))
    assert client.get("/agent/model-status").status_code in (200, 503)
    items = sorted(client.get("/change-items", params={"threadId": src.THREAD_ID}).json(), key=lambda item: item["position"])
    applied, pending = items

    adopted = client.post("/change-items/adopt", json={"itemIds": [pending["id"]]})
    assert adopted.status_code == 200, adopted.text
    assert adopted.json()["results"][0]["outcome"] == "adopted"
    card = next(one for one in load_work(book)["concepts"] if one["id"] == "k7")
    assert "姓程" in card["snapshots"]["t4"]

    undone = client.post(f"/change-items/{applied['id']}/undo")
    assert undone.status_code == 200, undone.text
    assert _chapters(load_work(book))["c6"]["text"].endswith(src.OLD_LINE)


def test_times_are_moved_to_now_and_the_model_is_not_a_real_provider(tmp_path: Path) -> None:
    now = datetime(2031, 5, 6, 7, 8, 9, tzinfo=UTC)
    package = tmp_path / "巡夜录.navelstar"
    sample_book.create_sample_book(package, now=now)
    thread = TestClient(create_app(package)).get(f"/agent/threads/{src.THREAD_ID}").json()
    stamps = [datetime.fromisoformat(stamp) for stamp in sample_book.TIMESTAMP.findall(json.dumps(thread))]
    assert stamps and all(now - timedelta(minutes=5) <= stamp <= now for stamp in stamps)
    raw = sample_book.SAMPLE_BOOK_PATH.read_text(encoding="utf-8")
    assert sample_book.TIMESTAMP.search(raw) is None  # 存下来的只有偏移
    assert "function:" not in raw and sample_book.MODEL_LABEL in raw
    for word in ("gpt", "claude", "gemini", "deepseek", "openai", "anthropic", "qwen"):
        assert word not in raw.lower()


def test_opening_the_sample_twice_gives_back_the_same_book(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(sample_book, "checked_works_root", lambda what: tmp_path)
    name, created = sample_book.open_sample_book()
    assert (name, created) == ("巡夜录.navelstar", True)
    TestClient(create_app(tmp_path / name)).put("/chapters/c7/text", json={"text": "作者自己写的一句。"})
    again = sample_book.open_sample_book()
    assert again == (name, False)
    assert _chapters(load_work(tmp_path / name))["c7"]["text"] == "作者自己写的一句。"
