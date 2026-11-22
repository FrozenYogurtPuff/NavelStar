"""历史时间线往前翻页（EXP-BATCH45 第 2 条后端那一半，外部审查报、exp 核过）。

~~只按 at 排、`before` 是上一页最后那一条的 at、取「严格早于」~~：at 只到毫秒，和上一页最后一条同一毫秒、没进上一页的那几条，下一页也取不到。
现在按 (at, 条目类型, id) 倒排，`nextBefore` 是不透明的游标。删除记录不过期，第 501 条起要靠翻页才看得到（前端「加载更早」fe 做）。

造几百条删除记录不一条条走接口：先真删一条笔记（带 ?tombstone=1），再在协作库里照它抄几行、只换 id 和删除时刻。
"""
from __future__ import annotations

import sqlite3
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend import history, history_timeline
from backend.app import create_app
from backend.storage import closed_after


@pytest.fixture
def client(seeded: Path) -> TestClient:
    return TestClient(create_app(seeded))


def u(n: int) -> str:
    return f"01ARZ3NDEKTSV4RRFFQ69H{n:04d}"


def _ok(response: Any) -> Any:
    assert response.status_code == 200, (response.status_code, response.text[:400])
    return response.json()


def _delete_note(client: TestClient, note_id: str, body: str) -> str:
    _ok(client.post("/notes", json={"id": note_id, "body": body}))
    tombstone_id = _ok(client.delete(f"/notes/{note_id}?tombstone=1"))["tombstoneId"]
    assert isinstance(tombstone_id, str)
    return tombstone_id


def _copies(package: Path, source_id: str, rows: list[tuple[str, str]]) -> None:
    """照 `source_id` 那块墓碑抄几行：(新 id, 删除时刻)。"""
    with closed_after(sqlite3.connect(package / "collab.sqlite3")) as conn:
        conn.executemany("INSERT INTO tombstone(id, kind, target_id, created_at, payload_json) "
                         "SELECT ?, kind, target_id, ?, payload_json FROM tombstone WHERE id=?",
                         [(new_id, created_at, source_id) for new_id, created_at in rows])


def _set_time(package: Path, tombstone_id: str, created_at: str) -> None:
    with closed_after(sqlite3.connect(package / "collab.sqlite3")) as conn:
        conn.execute("UPDATE tombstone SET created_at=? WHERE id=?", (created_at, tombstone_id))


def _walk(client: TestClient, **params: Any) -> list[list[str]]:
    """从头翻到底，每一页的 tombstoneId。"""
    pages: list[list[str]] = []
    before: str | None = None
    while True:
        page = _ok(client.get("/history/timeline", params={**params, **({} if before is None else {"before": before})}))
        pages.append([one["tombstoneId"] for one in page["entries"]])
        before = page["nextBefore"]
        if before is None:
            return pages
        assert len(pages) < 50, "翻不到底"


def test_with_more_than_501_deletions_the_501st_is_on_the_second_page(client: TestClient, seeded: Path) -> None:
    newest = _delete_note(client, u(10), "翻页用的笔记")
    # 第 i 条早 i 秒：倒排以后 newest 是第 1 条，copy-i 是第 i + 1 条。
    _copies(seeded, newest, [(f"copy-{i:03d}", f"2026-11-01T00:{(600 - i) // 60:02d}:{(600 - i) % 60:02d}.000+00:00") for i in range(1, 502)])
    pages = _walk(client, show="deleted", limit=500)
    assert [len(page) for page in pages] == [500, 2]
    assert pages[0][0] == newest
    assert "copy-500" not in pages[0] and pages[1] == ["copy-500", "copy-501"]  # 第 501 条、第 502 条


def test_several_deletions_in_the_same_millisecond_across_the_page_end_are_neither_lost_nor_repeated(client: TestClient,
                                                                                                    seeded: Path) -> None:
    """一页 5 条：前两条各自一个时刻，接着 6 条落在同一毫秒（微秒不同，统一成毫秒以后一样），最后两条更早。第一页只装得下同一毫秒里的 3 条，
    剩下 3 条要在第二页。"""
    source = _delete_note(client, u(11), "同一毫秒")
    _set_time(seeded, source, "2026-11-02T08:00:05.000+00:00")
    same = [(f"same-{i}", f"2026-11-02T08:00:03.123{i:03d}+00:00") for i in range(6)]
    _copies(seeded, source, [("newer", "2026-11-02T08:00:04.000+00:00"), *same,
                             ("older-1", "2026-11-02T08:00:02.000+00:00"), ("older-2", "2026-11-02T08:00:01.000+00:00")])
    pages = _walk(client, show="deleted", limit=5)
    flat = [one for page in pages for one in page]
    assert len(flat) == len(set(flat)) == 10, pages
    # 同一毫秒的几条按 id 倒排、每次一样：第一页 same-5..same-3，第二页 same-2..same-0。
    assert pages == [[source, "newer", "same-5", "same-4", "same-3"], ["same-2", "same-1", "same-0", "older-1", "older-2"]]
    assert _walk(client, show="deleted", limit=5) == pages


def test_q_finds_a_deletion_older_than_the_first_page(client: TestClient, seeded: Path) -> None:
    oldest = _delete_note(client, u(12), "很早以前删掉的那一条")
    _set_time(seeded, oldest, "2026-01-01T00:00:00.000+00:00")
    newest = _delete_note(client, u(13), "最近删的")
    _copies(seeded, newest, [(f"recent-{i}", f"2026-11-03T00:00:{i:02d}.000+00:00") for i in range(10)])
    first = _ok(client.get("/history/timeline", params={"show": "deleted", "limit": 5}))
    assert oldest not in [one["tombstoneId"] for one in first["entries"]] and first["nextBefore"]
    found = _ok(client.get("/history/timeline", params={"show": "deleted", "limit": 5, "q": "很早以前"}))
    assert [one["tombstoneId"] for one in found["entries"]] == [oldest] and found["nextBefore"] is None


def test_saves_and_deletions_in_the_same_millisecond_page_by_type_then_id(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """条目类型那一格：存档和删除落在同一毫秒，一页 2 条翻下去，一条不漏不重，先后是 (类型, id) 倒排。直接调 `timeline`（假的存档行
    不必凑齐整份 `HistoryVersion`）。"""
    at = "2026-11-04T09:30:00.250Z"
    versions = [{"id": f"v-{n}", "createdAt": at, "source": "manual", "label": f"手动 {n}"} for n in "abc"]
    deletions = [{"type": "deletion", "at": at, "tombstoneId": f"t-{n}", "title": f"删 {n}", "carried": []} for n in "xyz"]
    monkeypatch.setattr(history, "list_history", lambda _package: versions)
    monkeypatch.setattr(history_timeline, "_deletions", lambda _package: [dict(one) for one in deletions])
    seen: list[str] = []
    before: str | None = None
    for _ in range(10):
        page = history_timeline.timeline(str(seeded), before=before, limit=2)
        seen += [one["version"]["id"] if one["type"] == "snapshot" else one["tombstoneId"] for one in page["entries"]]
        before = page["nextBefore"]
        if before is None:
            break
    assert seen == ["v-c", "v-b", "v-a", "t-z", "t-y", "t-x"]


@pytest.mark.parametrize("before", ["2026-11-04T09:30:00.250Z", "bm90IGpzb24", "WyJhIiwiYiJd", "%%%"])
def test_a_cursor_this_route_did_not_hand_out_is_a_422_with_a_reason(client: TestClient, before: str) -> None:
    """旧的写法（直接给时刻）、不是 JSON、不是三格、乱码：都回 422，不悄悄从头给（那样会重复）。"""
    response = client.get("/history/timeline", params={"before": before})
    assert response.status_code == 422, response.text
    assert response.json()["detail"] == "翻页位置认不出来，请从头加载。"
