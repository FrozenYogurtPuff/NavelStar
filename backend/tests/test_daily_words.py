"""今天写了多少字（CHAPTERSTATE 第 2 节）：`daily_words` + `GET /today-words`。

- 起点：当天第一次改书之前记下的全书字数（不数空白）；今天没改过就没有（`baseline: null`），读一下也不替它记。
- 过了零点重新算：新一天第一笔写之前那一刻是新的起点。
- 自己打的、删的都算（删得多就是负数）；导入 TXT / Word、还原旧版本、全书替换（和撤销）不算，只把起点跟着挪。
- 存在书的文件夹里单独那个小库，不进 `work.sqlite3`：重开还在、不进历史版本、还原旧版本不把它带回去。
"""
from __future__ import annotations

import sqlite3
from contextlib import closing
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient

from backend import daily_words
from backend.app import create_app
from backend.history import create_version, list_versions
from backend.text_metrics import manuscript_character_count

DAY_ONE = datetime(2026, 3, 1, 23, 59, 0, tzinfo=UTC)


@pytest.fixture
def clock(monkeypatch: pytest.MonkeyPatch) -> dict[str, datetime]:
    """拨得动的钟（`history.LOCAL_ZONE` 被 conftest 钉成 UTC，本地日子 = UTC 日子）。"""
    now = {"at": DAY_ONE}
    monkeypatch.setattr(daily_words, "_clock", lambda: now["at"])
    return now


def _today(client: TestClient) -> dict[str, Any]:
    response = client.get("/today-words")
    assert response.status_code == 200, response.text
    return dict(response.json())


def _net(client: TestClient) -> int | None:
    today = _today(client)
    return None if today["baseline"] is None else int(today["total"]) - int(today["baseline"])


def _text(client: TestClient, chapter_id: str) -> str:
    return str(next(one for one in client.get("/work").json()["chapters"] if one["id"] == chapter_id)["text"])


def _save(client: TestClient, chapter_id: str, text: str) -> None:
    response = client.put(f"/chapters/{chapter_id}/text", json={"text": text})
    assert response.status_code == 200, response.text


def test_nothing_written_today_means_no_baseline_and_reading_records_nothing(seeded: Path, clock: dict[str, datetime]) -> None:
    client = TestClient(create_app(seeded))
    today = _today(client)
    assert today == {"day": "2026-03-01", "baseline": None, "total": today["total"]}
    assert not (seeded / daily_words.FILENAME).exists()


def test_typing_counts_whitespace_free_and_deleting_more_goes_negative(seeded: Path, clock: dict[str, datetime]) -> None:
    client = TestClient(create_app(seeded))
    total = _today(client)["total"]
    _save(client, "c1", _text(client, "c1") + "\n\n夜里起风了，  他没回头。")
    today = _today(client)
    assert today["baseline"] == total
    assert _net(client) == manuscript_character_count("夜里起风了，他没回头。") == 11
    # c3 删得只剩两个字：比今天写的多。
    before = manuscript_character_count(_text(client, "c3"))
    _save(client, "c3", "青绫")
    assert _net(client) == 11 - (before - 2) < 0


def test_crossing_midnight_starts_a_new_day_from_the_book_at_that_moment(seeded: Path, clock: dict[str, datetime]) -> None:
    client = TestClient(create_app(seeded))
    _save(client, "c1", _text(client, "c1") + "一二三四五")
    assert _net(client) == 5
    clock["at"] = DAY_ONE + timedelta(minutes=2)  # 过了零点
    assert _today(client)["day"] == "2026-03-02"
    assert _net(client) is None  # 新的一天还没改过
    _save(client, "c1", _text(client, "c1") + "六七八")
    assert _net(client) == 3
    with closing(sqlite3.connect(seeded / daily_words.FILENAME)) as conn:
        days = dict(conn.execute("SELECT day, baseline FROM day_words").fetchall())
    assert days["2026-03-02"] - days["2026-03-01"] == 5


def test_importing_a_manuscript_moves_the_baseline_not_the_count(seeded: Path, clock: dict[str, datetime]) -> None:
    client = TestClient(create_app(seeded))
    _save(client, "c1", _text(client, "c1") + "一二三四五")
    imported = client.post("/import/manuscript", json={"text": "第一章 外来\n\n这一整章是导进来的字，不算今天写的。", "filename": "外来.txt"})
    assert imported.status_code == 200, imported.text
    assert _today(client)["total"] > 0
    assert _net(client) == 5


def test_restoring_an_old_version_moves_the_baseline_not_the_count(seeded: Path, clock: dict[str, datetime]) -> None:
    client = TestClient(create_app(seeded))
    version = create_version(seeded, label="写之前")["id"]
    _save(client, "c1", _text(client, "c1") + "一二三四五")
    _save(client, "c2", _text(client, "c2") + "六七八")
    assert _net(client) == 8
    restored = client.post(f"/history/{version}/restore")
    assert restored.status_code == 200, restored.text
    # 书回到写之前（全书少了 8 个字），今天的数不变：还原不是「删字」。
    assert _net(client) == 8
    # 起点不在 work.sqlite3 里：还原那一份没有把它带回去。
    assert (seeded / daily_words.FILENAME).is_file()
    with closing(sqlite3.connect(seeded / "work.sqlite3")) as conn:
        assert conn.execute("SELECT 1 FROM sqlite_master WHERE name='day_words'").fetchone() is None


def test_a_whole_book_replace_and_its_undo_move_the_baseline_not_the_count(seeded: Path, clock: dict[str, datetime]) -> None:
    client = TestClient(create_app(seeded))
    _save(client, "c1", _text(client, "c1") + "青青青青")
    assert _net(client) == 4
    query = {"find": "青", "replace": "", "caseSensitive": True, "parts": ["text"]}
    preview = client.post("/book-replace/preview", json=query).json()
    done = client.post("/book-replace", json={**query, "revision": preview["revision"], "excluded": [], "lockedIncluded": []})
    assert done.status_code == 200, done.text
    assert "青" not in "".join(one["text"] for one in client.get("/work").json()["chapters"])
    assert _net(client) == 4
    undone = client.post(f"/book-replace/{done.json()['replaceId']}/undo")
    assert undone.status_code == 200, undone.text
    assert _net(client) == 4


def test_the_baseline_survives_reopening_and_is_not_in_a_history_snapshot(seeded: Path, clock: dict[str, datetime]) -> None:
    first = TestClient(create_app(seeded))
    old = manuscript_character_count(_text(first, "c1"))
    _save(first, "c1", "一二三四五六七")
    assert _net(first) == 7 - old
    # 关掉重开（新起一个应用，同一本书）：读的是书文件夹里那一份，数照旧。
    reopened = TestClient(create_app(seeded))
    assert _net(reopened) == 7 - old
    # 当天第一次改动前那一份存档里没有它（它不在 work.sqlite3 里）。
    snapshot = list_versions(seeded)[0]["id"]
    with closing(sqlite3.connect(seeded / "history" / f"{snapshot}.sqlite3")) as conn:
        assert conn.execute("SELECT 1 FROM sqlite_master WHERE name='day_words'").fetchone() is None


def test_the_ai_adoption_entry_records_the_baseline_before_it_writes(seeded: Path, clock: dict[str, datetime]) -> None:
    """采纳 / 撤回不经过中间件（`adopt._session_point` 自己打点）：起点也在那里记，采纳写进去的字算今天的。"""
    from backend.adopt import _session_point

    total = daily_words.book_total(seeded)
    _session_point(str(seeded))
    assert daily_words.baseline(seeded) == total
