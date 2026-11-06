"""「只拿回这一章」节拍跟着正文一起回（EXP-BATCH4 B2，单子 order-be-history 二）。

走真路由 `POST /history/{v}/chapters/{id}/take-back`。样例书 c3《青绫纸》303 字七段，三个节拍：雨停 [0,37)、未拆的信 [39,103)、
南市火光 [105,242)（跟着往下写）；[244,293)、[295,303) 两段没有节拍。字都写死在这里，不读代码里的常量。
"""
from __future__ import annotations

import hashlib
import sqlite3
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend import history
from backend.app import create_app
from backend.manuscript import save_chapter_text
from backend.manuscript_structure import utf16_slice
from backend.storage import closed_after
from backend.take_back import BeatNow, BeatThen, take_back_beats

PREFIX = "新写的开头第一段，交代雨夜。\n新写的开头第二段。\n新写的开头第三段，人物登场。\n"
TAIL = "\n\n追兵从南市那头过来了，脚步踏碎了积水。\n\n沈砚没有回头，只把灯笼往廊柱上一挂。\n\n伍长折回来时，信已经不在袖里了。"
CHASE = "01HX0000000000000000000001"
ENDING = "01HX0000000000000000000002"
FIRE = "01HX0000000000000000000003"


def _ok(response: Any) -> Any:
    assert response.status_code == 200, (response.status_code, response.text[:400])
    return response.json()


def _c3(client: TestClient) -> dict[str, Any]:
    return dict(next(one for one in _ok(client.get("/work"))["chapters"] if one["id"] == "c3"))


def _covered(chapter: dict[str, Any]) -> dict[str, str | None]:
    """每一个节拍（按名字）圈住的字；没落位是 None。"""
    text = str(chapter["text"])
    return {
        beat["title"]: None if beat["range"] is None else utf16_slice(text, beat["range"]["start"], beat["range"]["end"])
        for beat in chapter["beats"]
    }


def _ranges(chapter: dict[str, Any]) -> dict[str, tuple[int, int] | None]:
    return {
        beat["id"]: None if beat["range"] is None else (beat["range"]["start"], beat["range"]["end"])
        for beat in chapter["beats"]
    }


def _shift(client: TestClient, chapter: dict[str, Any], by: int) -> None:
    """前端改正文那条路：先写正文，节拍整体平移后再写一遍范围（`session.setDraftText` → `PUT …/beat-ranges`）。"""
    _ok(client.put(
        "/chapters/c3/beat-ranges",
        json={"ranges": [
            {"beatId": beat["id"], "range": None if beat["range"] is None else {"start": beat["range"]["start"] + by, "end": beat["range"]["end"] + by}}
            for beat in chapter["beats"]
        ]},
    ))


def _take_back(client: TestClient, version_id: str) -> dict[str, Any]:
    return dict(_ok(client.post(f"/history/{version_id}/chapters/c3/take-back")))


@pytest.fixture
def client(seeded: Path) -> TestClient:
    return TestClient(create_app(seeded))


# —— 判据一：「青绫纸」新开头三段之后拿回存的那一份，三个节拍盖的字和存那一份时一模一样 ——

def test_taking_back_a_chapter_puts_each_beat_back_on_the_words_it_covered_in_that_version(client: TestClient) -> None:
    then = _c3(client)
    assert _ranges(then) == {"b4": (0, 37), "b5": (39, 103), "b6": (105, 242)}
    saved = _ok(client.post("/history", json={"label": "改稿之前"}))
    _ok(client.put("/chapters/c3/text", json={"text": PREFIX + then["text"]}))
    _shift(client, then, len(PREFIX))
    assert _ranges(_c3(client)) == {"b4": (40, 77), "b5": (79, 143), "b6": (145, 282)}

    answer = _take_back(client, saved["id"])

    now = _c3(client)
    assert now["text"] == then["text"]
    assert _ranges(now) == {"b4": (0, 37), "b5": (39, 103), "b6": (105, 242)}
    assert _covered(now) == _covered(then)
    assert str(_covered(now)["雨停"]).startswith("雨落到第三更才停。")
    assert answer["unplacedBeatIds"] == []


# —— 判据二：旧稿更短不越界 ——

def test_taking_back_a_shorter_version_keeps_every_beat_inside_the_text(client: TestClient) -> None:
    then = _c3(client)
    saved = _ok(client.post("/history", json={"label": "短的那一份"}))
    longer = then["text"] + TAIL
    _ok(client.put("/chapters/c3/text", json={"text": longer}))
    start = len(then["text"]) + 2
    _ok(client.post("/chapters/c3/beats", json={
        "id": CHASE, "position": 3, "title": "追兵", "range": {"start": start, "end": len(longer)}, "color": "#aa3355",
    }))

    answer = _take_back(client, saved["id"])

    now = _c3(client)
    assert now["text"] == then["text"]
    assert len(now["text"]) == 303
    assert all(beat["range"] is None or beat["range"]["end"] <= 303 for beat in now["beats"])
    assert _ranges(now) == {"b4": (0, 37), "b5": (39, 103), "b6": (105, 242), CHASE: None}
    # 追兵圈的字那一份里没有：没落位，节拍本身留着（名字、颜色不动）。
    chase = next(beat for beat in now["beats"] if beat["id"] == CHASE)
    assert (chase["title"], chase["color"], chase["tailFollowing"]) == ("追兵", "#aa3355", False)
    assert answer["unplacedBeatIds"] == [CHASE]


# —— 那一份之后才建的节拍、删了的、改了名字的 ——

def test_a_beat_made_after_that_version_follows_its_words_when_they_are_still_there(client: TestClient) -> None:
    then = _c3(client)
    saved = _ok(client.post("/history", json={"label": "那时"}))
    _ok(client.put("/chapters/c3/text", json={"text": PREFIX + then["text"]}))
    _shift(client, then, len(PREFIX))
    # 新开头之后才给「巡夜司不查文官私信……」那一段起了一个节拍。
    _ok(client.post("/chapters/c3/beats", json={
        "id": ENDING, "position": 3, "title": "规矩", "range": {"start": 244 + len(PREFIX), "end": 293 + len(PREFIX)},
    }))

    answer = _take_back(client, saved["id"])

    now = _c3(client)
    assert _ranges(now)[ENDING] == (244, 293)
    assert str(_covered(now)["规矩"]).startswith("巡夜司不查文官私信。")
    assert _ranges(now)["b6"] == (105, 242)
    assert answer["unplacedBeatIds"] == []


def test_a_beat_made_after_that_version_on_paragraphs_another_beat_held_then_has_no_place(client: TestClient) -> None:
    saved = _ok(client.post("/history", json={"label": "那时"}))
    # 后来把「南市火光」拆成两拍：它只留第一段，后两段另起「火起」。
    _ok(client.patch("/beats/b6", json={"range": {"start": 105, "end": 150}}))
    _ok(client.post("/chapters/c3/beats", json={
        "id": FIRE, "position": 3, "title": "火起", "range": {"start": 152, "end": 242}, "color": "#cc5500",
    }))

    answer = _take_back(client, saved["id"])

    now = _c3(client)
    # 那几段那时归「南市火光」：它回到那时的范围，「火起」没落位，节拍还在。
    assert _ranges(now) == {"b4": (0, 37), "b5": (39, 103), "b6": (105, 242), FIRE: None}
    fire = next(beat for beat in now["beats"] if beat["id"] == FIRE)
    assert (fire["title"], fire["color"]) == ("火起", "#cc5500")
    assert answer["unplacedBeatIds"] == [FIRE]


def test_a_beat_deleted_after_that_version_does_not_come_back(client: TestClient) -> None:
    saved = _ok(client.post("/history", json={"label": "那时"}))
    _ok(client.delete("/beats/b5"))

    _take_back(client, saved["id"])

    assert _ranges(_c3(client)) == {"b4": (0, 37), "b6": (105, 242)}


def test_names_and_colours_stay_as_they_are_now_and_the_tail_goes_back_to_that_version(client: TestClient) -> None:
    saved = _ok(client.post("/history", json={"label": "那时"}))
    _ok(client.patch("/beats/b4", json={"title": "雨停了", "color": "#111111"}))
    _ok(client.patch("/beats/b6", json={"tailFollowing": False}))
    _ok(client.post("/chapters/c3/beats", json={
        "id": ENDING, "position": 3, "title": "尾声", "range": {"start": 295, "end": 303}, "tailFollowing": True,
    }))

    _take_back(client, saved["id"])

    beats = {beat["id"]: beat for beat in _c3(client)["beats"]}
    assert (beats["b4"]["title"], beats["b4"]["color"], beats["b4"]["range"]) == ("雨停了", "#111111", {"start": 0, "end": 37})
    # 「跟着往下写」那一棒回到那一份的样子：那时在南市火光手里；后来才建的「尾声」跟着它的字留着，不跟着往下写。
    assert beats["b6"]["tailFollowing"] is True
    assert (beats[ENDING]["range"], beats[ENDING]["tailFollowing"]) == ({"start": 295, "end": 303}, False)


def test_ranges_stored_past_the_end_in_that_version_are_clamped_and_never_overlap() -> None:
    """旧存档里存着越界、彼此压着的范围（比如就是被这个 bug 写坏之后存下的）：夹在正文里，后一个从前一个的末尾起，夹没了就没落位。"""
    old = "第一段字。\n\n第二段字。"
    placed = take_back_beats(
        "现在的字。",
        old,
        [BeatNow("a", (0, 3), False), BeatNow("b", (2, 4), True), BeatNow("c", None, False)],
        {"a": BeatThen((0, 99), False), "b": BeatThen((5, 40), True), "c": BeatThen((3, 9), False)},
    )
    assert placed == {"a": ((0, 12), False), "b": (None, True), "c": (None, False)}


# —— 先存「还原前」、写了哪几样、出错时什么都不动 ——

def test_take_back_saves_a_before_restore_point_first_and_writes_like_an_ordinary_text_edit(client: TestClient) -> None:
    before_work = _ok(client.get("/work"))
    others = {one["id"]: (one["text"], one["version"]) for one in before_work["chapters"] if one["id"] != "c3"}
    saved = _ok(client.post("/history", json={"label": "那时"}))
    _ok(client.put("/chapters/c3/text", json={"text": "改过的一章。"}))
    version = _c3(client)["version"]

    answer = _take_back(client, saved["id"])

    rows = {row["id"]: row for row in _ok(client.get("/history"))}
    assert (rows[answer["beforeRestoreId"]]["source"], rows[answer["beforeRestoreId"]]["label"]) == ("before-restore", "还原前")
    # 「还原前」那一份是拿回之前的样子。
    detail = _ok(client.get(f"/chapters/c3/history/{answer['beforeRestoreId']}"))
    assert detail["text"] == "改过的一章。"
    work = _ok(client.get("/work"))
    assert answer["revision"] == work["revision"]
    assert _c3(client)["version"] == version + 1
    assert {one["id"]: (one["text"], one["version"]) for one in work["chapters"] if one["id"] != "c3"} == others


def test_take_back_reads_that_version_before_the_cleanup_can_drop_it(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """要拿回的是一周多以前、不是那一天最晚的那一份：存「还原前」那一下照规矩把它清掉，所以要先读（同整本还原 M7）。"""
    monkeypatch.setattr(history, "LOCAL_ZONE", UTC)
    now = datetime.now(UTC)
    day = (now - timedelta(days=7, hours=2)).replace(hour=1, minute=0, second=0, microsecond=0)
    if now - day <= timedelta(days=7):
        day -= timedelta(days=1)
    save_chapter_text(str(seeded), "c3", "第一版的第三章。")
    x = history.create_version(seeded, source="before-apply", label="应用变更前 · X", created_at=day)
    save_chapter_text(str(seeded), "c3", "第二版的第三章。")
    history.create_version(seeded, source="before-apply", label="应用变更前 · Y", created_at=day + timedelta(minutes=30))
    save_chapter_text(str(seeded), "c3", "现在的第三章。")
    client = TestClient(create_app(seeded))

    _take_back(client, x["id"])

    assert _c3(client)["text"] == "第一版的第三章。"
    assert sorted(row["label"] for row in history.list_versions(seeded)) == ["应用变更前 · Y", "还原前"]


def test_take_back_answers_404_and_writes_nothing_when_there_is_nothing_to_take_back(client: TestClient, seeded: Path) -> None:
    saved = _ok(client.post("/history", json={"label": "那时"}))
    later_id = "01HX0000000000000000000010"
    _ok(client.post("/chapters", json={"id": later_id, "volumeId": None, "position": 0, "title": "后来的章", "text": "后来写的。"}))
    _ok(client.put("/chapters/c3/text", json={"text": "改过的一章。"}))

    def before_restore_points() -> int:
        return [row["source"] for row in history.list_versions(seeded)].count("before-restore")

    missing = client.post("/history/nope/chapters/c3/take-back")
    assert missing.status_code == 404
    later = client.post(f"/history/{saved['id']}/chapters/{later_id}/take-back")
    assert later.status_code == 404
    assert "not in that history version" in later.json()["detail"]
    # 前两次：没存「还原前」，正文一个字没动。
    assert before_restore_points() == 0
    assert _c3(client)["text"] == "改过的一章。"
    assert next(one for one in _ok(client.get("/work"))["chapters"] if one["id"] == later_id)["text"] == "后来写的。"
    _ok(client.delete("/chapters/c3"))
    gone = client.post(f"/history/{saved['id']}/chapters/c3/take-back")
    assert gone.status_code == 404
    assert before_restore_points() == 0
    assert all(one["id"] != "c3" for one in _ok(client.get("/work"))["chapters"])


def test_an_old_schema_version_is_read_through_the_migrations_without_touching_it(client: TestClient, seeded: Path) -> None:
    then = _c3(client)
    saved = _ok(client.post("/history", json={"label": "旧的一份"}))
    snapshot = seeded / "history" / f"{saved['id']}.sqlite3"
    with closed_after(sqlite3.connect(snapshot)) as conn:
        # 退回 v4 时的样子（同 test_history_summary 那一条）：没有别名、写作守则、笔记、分类清单，关系线上的字还在 `type` 里。
        conn.execute("ALTER TABLE concept DROP COLUMN aliases_json")
        conn.execute("ALTER TABLE relation DROP COLUMN aliases_json")
        conn.execute("UPDATE relation SET type = value")
        conn.execute("ALTER TABLE relation DROP COLUMN value")
        for table in ("writing_rule", "chapter_summary", "note", "note_folder", "card_category"):
            conn.execute(f"DROP TABLE IF EXISTS {table}")
        conn.execute("DELETE FROM schema_migration WHERE version > 4")
        conn.execute("UPDATE work SET schema_version = 4")
        conn.commit()
    digest = hashlib.sha256(snapshot.read_bytes()).hexdigest()
    _ok(client.put("/chapters/c3/text", json={"text": PREFIX + then["text"]}))
    _shift(client, then, len(PREFIX))

    _take_back(client, saved["id"])

    now = _c3(client)
    assert now["text"] == then["text"]
    assert _ranges(now) == {"b4": (0, 37), "b5": (39, 103), "b6": (105, 242)}
    assert hashlib.sha256(snapshot.read_bytes()).hexdigest() == digest
