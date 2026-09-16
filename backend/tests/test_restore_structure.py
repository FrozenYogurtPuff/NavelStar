from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from typing import Any
from uuid import uuid4

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.change_set import _open as open_collab
from backend.change_set import append_item, update_status
from backend.history import list_versions
from backend.storage import connect, load_work

NEW_CHAPTER_ID = "01J00000000000000000000000"
NEW_BEAT_ID = "01J00000000000000000000001"


def _split_application(package: Path) -> tuple[dict[str, Any], dict[str, Any]]:
    response = TestClient(create_app(package)).post(
        "/chapters/c3/split",
        json={"newChapterId": NEW_CHAPTER_ID, "offset": 105, "newTitle": "南市"},
    )
    assert response.status_code == 200, response.text
    result = response.json()
    application = {
        "kind": "chapterSplit", "chapterId": "c3", "newChapterId": NEW_CHAPTER_ID,
        "offset": 105, "newTitle": "南市", "before": result["before"], "after": result["after"],
    }
    return application, result


def _adopt(package: Path, application: dict[str, Any], *, kind: str = "chapter.split") -> str:
    item = append_item(package, thread_id="restore-test", round_id=str(uuid4()), kind=kind,
                       target={"chapterId": "c3"}, payload={"chapterId": "c3", "newChapterId": NEW_CHAPTER_ID,
                       "offset": 105, "newTitle": "南市"}, rationale="test", base={})
    adopted = update_status(package, item["id"], "adopted", application)
    assert adopted["status"] == "adopted"
    return item["id"]


def test_restore_structure_undoes_chapter_split(seeded: Path) -> None:
    with connect(seeded) as conn:
        conn.execute("UPDATE text_ref SET from_chapter_id='c3', from_beat_id='b6', to_chapter_id='c2', to_beat_id='b3' WHERE id='r1'")
        conn.commit()
        before_refs = [tuple(row) for row in conn.execute("SELECT * FROM text_ref ORDER BY id")]
    before_work = load_work(seeded)
    application, split_result = _split_application(seeded)
    item_id = _adopt(seeded, application)
    before_restore_revision = split_result["revision"]
    response = TestClient(create_app(seeded)).post(f"/change-items/{item_id}/restore-structure")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["restored"] == application["before"]
    after_work = load_work(seeded)
    assert NEW_CHAPTER_ID not in {chapter["id"] for chapter in after_work["chapters"]}
    before_chapters = [{**chapter, "version": chapter["version"] + (2 if chapter["id"] == "c3" else 0)} for chapter in before_work["chapters"]]
    assert after_work["chapters"] == before_chapters
    assert [chapter["beats"] for chapter in after_work["chapters"]] == [chapter["beats"] for chapter in before_work["chapters"]]
    with connect(seeded) as conn:
        assert [tuple(row) for row in conn.execute("SELECT * FROM text_ref ORDER BY id")] == before_refs
    assert body["revision"] == before_restore_revision + 1
    original_before = next(chapter for chapter in before_work["chapters"] if chapter["id"] == "c3")
    original_after = next(chapter for chapter in after_work["chapters"] if chapter["id"] == "c3")
    assert original_after["version"] == original_before["version"] + 2


def test_restore_structure_blocked_when_changed(seeded: Path) -> None:
    application, _ = _split_application(seeded)
    item_id = _adopt(seeded, application)
    with connect(seeded) as conn:
        conn.execute("UPDATE chapter SET text=text || '改' WHERE id=?", (NEW_CHAPTER_ID,))
        conn.commit()
    changed = load_work(seeded)
    revision = changed["revision"]
    response = TestClient(create_app(seeded)).post(f"/change-items/{item_id}/restore-structure")
    assert response.status_code == 409
    assert response.json()["error"] == "already_modified"
    assert response.json()["detail"]
    assert load_work(seeded) == changed
    assert load_work(seeded)["revision"] == revision


def test_restore_structure_blocked_when_new_chapter_deleted(seeded: Path) -> None:
    application, _ = _split_application(seeded)
    item_id = _adopt(seeded, application)
    client = TestClient(create_app(seeded), raise_server_exceptions=False)
    deleted = client.delete(f"/chapters/{NEW_CHAPTER_ID}")
    assert deleted.status_code == 200, deleted.text
    after_delete = load_work(seeded)
    revision = after_delete["revision"]
    response = client.post(f"/change-items/{item_id}/restore-structure")
    assert response.status_code == 409, response.text
    body = response.json()
    assert body["error"] == "already_modified"
    assert body["detail"]
    assert load_work(seeded) == after_delete
    assert load_work(seeded)["revision"] == revision


def test_restore_structure_blocked_when_new_beat_deleted(seeded: Path) -> None:
    application, _, _ = _beat_split_application(seeded)
    item_id = _adopt_beat_split(seeded, application)
    client = TestClient(create_app(seeded), raise_server_exceptions=False)
    deleted = client.delete(f"/beats/{NEW_BEAT_ID}")
    assert deleted.status_code == 200, deleted.text
    after_delete = load_work(seeded)
    revision = after_delete["revision"]
    response = client.post(f"/change-items/{item_id}/restore-structure")
    assert response.status_code == 409, response.text
    body = response.json()
    assert body["error"] == "already_modified"
    assert body["detail"]
    assert load_work(seeded) == after_delete
    assert load_work(seeded)["revision"] == revision


def test_restore_structure_blocked_when_original_beat_deleted(seeded: Path) -> None:
    application, _, _ = _beat_split_application(seeded)
    item_id = _adopt_beat_split(seeded, application)
    client = TestClient(create_app(seeded), raise_server_exceptions=False)
    deleted = client.delete("/beats/b6")
    assert deleted.status_code == 200, deleted.text
    after_delete = load_work(seeded)
    revision = after_delete["revision"]
    response = client.post(f"/change-items/{item_id}/restore-structure")
    assert response.status_code == 409, response.text
    body = response.json()
    assert body["error"] == "already_modified"
    assert body["detail"]
    assert load_work(seeded) == after_delete
    assert load_work(seeded)["revision"] == revision


@pytest.mark.parametrize(
    ("mode", "status", "error"),
    [
        ("missing", 404, "change item not found"),
        ("reverted", 409, "already_reverted"),
        ("pending", 409, "not_adopted"),
        ("no_application", 409, "no_application"),
        ("unsupported", 409, "unsupported_kind"),
    ],
)
def test_restore_structure_precondition_order(
    seeded: Path, mode: str, status: int, error: str,
) -> None:
    if mode == "missing":
        item_id = "missing-item"
    else:
        item = append_item(
            seeded, thread_id="precondition", round_id=str(uuid4()), kind="chapter.split",
            target={"chapterId": "c3"}, payload={"chapterId": "c3", "newChapterId": NEW_CHAPTER_ID,
            "offset": 105, "newTitle": "南市"}, rationale="test", base={},
        )
        item_id = item["id"]
        with open_collab(seeded) as conn:
            if mode == "reverted":
                conn.execute("UPDATE change_item SET status='reverted' WHERE id=?", (item_id,))
            elif mode == "no_application":
                conn.execute("UPDATE change_item SET status='adopted', application_json=NULL WHERE id=?", (item_id,))
            elif mode == "unsupported":
                conn.execute(
                    "UPDATE change_item SET status='adopted', kind='chapter.remove', application_json=? WHERE id=?",
                    (json.dumps({"kind": "chapterRemove", "targetId": "c3", "tombstoneId": "t"}), item_id),
                )
            conn.commit()
    response = TestClient(create_app(seeded)).post(f"/change-items/{item_id}/restore-structure")
    assert response.status_code == status, response.text
    actual = response.json()
    assert actual.get("error", actual.get("detail")) == error


def test_restore_structure_skips_history_guard(seeded: Path) -> None:
    application, _ = _split_application(seeded)
    item_id = _adopt(seeded, application)
    history_index = seeded / "history" / "index.sqlite3"
    with sqlite3.connect(history_index) as conn:
        conn.execute("DELETE FROM version WHERE source='session'")
        conn.commit()
    session_versions_before = [row for row in list_versions(seeded) if row["source"] == "session"]
    response = TestClient(create_app(seeded)).post(f"/change-items/{item_id}/restore-structure")
    assert response.status_code == 200
    assert [row for row in list_versions(seeded) if row["source"] == "session"] == session_versions_before
    client = TestClient(create_app(seeded))
    ordinary = client.post(
        "/volumes",
        json={"id": "01J00000000000000000000001", "position": 2, "title": "普通写入"},
    )
    assert ordinary.status_code == 200
    assert len([row for row in list_versions(seeded) if row["source"] == "session"]) == len(session_versions_before) + 1


def _beat_split_application(package: Path) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any]]:
    client = TestClient(create_app(package))
    with connect(package) as conn:
        conn.execute(
            "UPDATE text_ref SET from_beat_id='b6', to_beat_id='b6' WHERE id='ref-n5-1'"
        )
        conn.execute(
            "INSERT INTO beat(id, chapter_id, position, title, range_start, range_end, color, tail_following) "
            "VALUES(?,?,?,?,?,?,?,?)",
            ("b7", "c3", 3, "后续", None, None, "#3cb371", 1),
        )
        conn.commit()
    before_work = load_work(package)
    response = client.post(
        "/beats/b6/split",
        json={"offset": 151, "newBeatId": NEW_BEAT_ID, "newTitle": "信尾"},
    )
    assert response.status_code == 200, response.text
    result = response.json()
    application = {
        "kind": "beatSplit", "beatId": "b6", "newBeatId": NEW_BEAT_ID,
        "offset": 151, "newTitle": "信尾", "before": result["before"], "after": result["after"],
    }
    return application, result, before_work


def _adopt_beat_split(package: Path, application: dict[str, Any]) -> str:
    item = append_item(
        package, thread_id="restore-beat-test", round_id=str(uuid4()), kind="beat.split",
        target={"chapterId": "c3", "beatId": "b6"}, payload={
            "chapterId": "c3", "beatId": "b6", "newBeatId": NEW_BEAT_ID,
            "offset": 151, "newTitle": "信尾",
        }, rationale="test", base={},
    )
    adopted = update_status(package, item["id"], "adopted", application)
    assert adopted["status"] == "adopted"
    return item["id"]


def test_restore_structure_undoes_beat_split(seeded: Path) -> None:
    application, split_result, before_work = _beat_split_application(seeded)
    item_id = _adopt_beat_split(seeded, application)
    before_restore_revision = split_result["revision"]
    chapter_before = next(chapter for chapter in before_work["chapters"] if chapter["id"] == "c3")
    response = TestClient(create_app(seeded)).post(f"/change-items/{item_id}/restore-structure")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["restored"] == application["before"]
    after_work = load_work(seeded)
    chapter_after = next(chapter for chapter in after_work["chapters"] if chapter["id"] == "c3")
    assert NEW_BEAT_ID not in {beat["id"] for beat in chapter_after["beats"]}
    assert next(beat for beat in chapter_after["beats"] if beat["id"] == "b6")["range"] == next(
        beat for beat in chapter_before["beats"] if beat["id"] == "b6"
    )["range"]
    assert next(beat for beat in chapter_after["beats"] if beat["id"] == "b6")["tailFollowing"] == next(
        beat for beat in chapter_before["beats"] if beat["id"] == "b6"
    )["tailFollowing"]
    assert next(beat for beat in chapter_after["beats"] if beat["id"] == "b7")["position"] == next(
        beat for beat in chapter_before["beats"] if beat["id"] == "b7"
    )["position"]
    with connect(seeded) as conn:
        ref = dict(conn.execute("SELECT * FROM text_ref WHERE id='ref-n5-1'").fetchone())
        assert ref["to_beat_id"] == "b6"
    assert body["revision"] == before_restore_revision + 1
    assert chapter_after["text"] == chapter_before["text"]
    assert chapter_after["version"] == chapter_before["version"]


def test_restore_structure_blocked_when_beat_changed(seeded: Path) -> None:
    application, _, _ = _beat_split_application(seeded)
    item_id = _adopt_beat_split(seeded, application)
    changed = TestClient(create_app(seeded)).patch(
        f"/beats/{NEW_BEAT_ID}", json={"range": {"start": 152, "end": 242}}
    )
    assert changed.status_code == 200, changed.text
    after_change = load_work(seeded)
    response = TestClient(create_app(seeded)).post(f"/change-items/{item_id}/restore-structure")
    assert response.status_code == 409
    assert response.json()["error"] == "already_modified"
    assert load_work(seeded) == after_change


def test_restore_structure_beat_readback_mismatch_is_500(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    application, _, _ = _beat_split_application(seeded)
    item_id = _adopt_beat_split(seeded, application)
    import backend.manuscript_structure as structure

    original = structure.capture_beat_structure
    calls = 0

    def altered(conn: Any, chapter_id: str, beat_ids: list[str]) -> dict[str, Any]:
        nonlocal calls
        calls += 1
        result = original(conn, chapter_id, beat_ids)
        if calls >= 2:
            result["chapterId"] = "mutation"
        return result

    monkeypatch.setattr(structure, "capture_beat_structure", altered)
    before = load_work(seeded)
    response = TestClient(create_app(seeded), raise_server_exceptions=False).post(
        f"/change-items/{item_id}/restore-structure"
    )
    assert response.status_code == 500
    assert load_work(seeded) == before
    assert NEW_BEAT_ID in {beat["id"] for chapter in load_work(seeded)["chapters"] for beat in chapter["beats"]}


def test_restore_structure_unexpected_value_error_is_500(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    application, _ = _split_application(seeded)
    item_id = _adopt(seeded, application)
    import backend.manuscript_structure as structure

    def boom(*args: Any, **kwargs: Any) -> dict[str, Any]:
        raise ValueError("boom")

    monkeypatch.setattr(structure, "restore_chapter_split", boom)
    before = load_work(seeded)
    response = TestClient(create_app(seeded), raise_server_exceptions=False).post(
        f"/change-items/{item_id}/restore-structure"
    )
    assert response.status_code == 500
    assert response.text == "Internal Server Error"
    assert load_work(seeded) == before


def test_restore_structure_readback_mismatch_is_500(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    application, _ = _split_application(seeded)
    item_id = _adopt(seeded, application)
    import backend.manuscript_structure as structure

    original = structure.capture_chapter_structure
    calls = 0

    def altered(conn: Any, chapter_ids: list[str]) -> dict[str, Any]:
        nonlocal calls
        calls += 1
        result = original(conn, chapter_ids)
        if calls >= 2:
            result["siblings"] = [*result["siblings"], "mutation"]
        return result

    monkeypatch.setattr(structure, "capture_chapter_structure", altered)
    before = load_work(seeded)
    response = TestClient(create_app(seeded), raise_server_exceptions=False).post(
        f"/change-items/{item_id}/restore-structure"
    )
    assert response.status_code == 500
    assert load_work(seeded) == before
    assert NEW_CHAPTER_ID in {chapter["id"] for chapter in load_work(seeded)["chapters"]}
    assert load_work(seeded)["revision"] == before["revision"]
