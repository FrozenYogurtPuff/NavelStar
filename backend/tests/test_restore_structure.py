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
    if kind == "chapter.merge":
        target = payload = {
            "chapterIds": application["chapterIds"], "keepChapterId": application["keepChapterId"]
        }
    elif kind == "beat.merge":
        target = payload = {
            "chapterId": application["after"]["chapterId"],
            "beatIds": application["beatIds"], "keepBeatId": application["keepBeatId"],
        }
    else:
        target = {"chapterId": "c3"}
        payload = {"chapterId": "c3", "newChapterId": NEW_CHAPTER_ID,
                   "offset": 105, "newTitle": "南市"}
    item = append_item(package, thread_id="restore-test", round_id=str(uuid4()), kind=kind,
                       target=target, payload=payload, rationale="test", base={})
    adopted = update_status(package, item["id"], "adopted", application)
    assert adopted["status"] == "adopted"
    return item["id"]


def _beat_merge_application(package: Path) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any], str]:
    with connect(package) as conn:
        conn.execute("UPDATE beat SET range_start=151, range_end=242 WHERE id='b6'")
        conn.execute(
            "INSERT INTO beat(id, chapter_id, position, title, range_start, range_end, color, tail_following) "
            "VALUES(?,?,?,?,?,?,?,?)", ("b7", "c3", 3, "信尾", 243, 303, "#3cb371", 1),
        )
        conn.execute("UPDATE text_ref SET from_beat_id='b6', to_beat_id='b7' WHERE id='ref-n5-1'")
        conn.commit()
    before_work = load_work(package)
    result = TestClient(create_app(package)).post(
        "/beats/merge",
        json={"beatIds": ["b6", "b7"], "keepBeatId": "b6"},
    )
    assert result.status_code == 200, result.text
    body = result.json()
    application = {
        "kind": "beatMerge", "beatIds": ["b6", "b7"], "keepBeatId": "b6",
        "before": body["before"], "after": body["after"],
    }
    item_id = _adopt(package, application, kind="beat.merge")
    return application, body, before_work, item_id


def test_restore_structure_undoes_beat_merge(seeded: Path) -> None:
    application, merge_result, before_work, item_id = _beat_merge_application(seeded)
    before_revision = merge_result["revision"]
    before_chapter = next(chapter for chapter in before_work["chapters"] if chapter["id"] == "c3")
    response = TestClient(create_app(seeded)).post(f"/change-items/{item_id}/restore-structure")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["restored"] == application["before"]
    after = load_work(seeded)
    after_chapter = next(chapter for chapter in after["chapters"] if chapter["id"] == "c3")
    assert after_chapter["beats"] == before_chapter["beats"]
    assert after_chapter["text"] == before_chapter["text"]
    assert after_chapter["version"] == before_chapter["version"]
    with connect(seeded) as conn:
        ref = dict(conn.execute("SELECT * FROM text_ref WHERE id='ref-n5-1'").fetchone())
        assert ref["from_beat_id"] == "b6"
        assert ref["to_beat_id"] == "b7"
    assert body["revision"] == before_revision + 1


def test_restore_structure_beat_merge_blocked_when_keep_changed(seeded: Path) -> None:
    _, _, _, item_id = _beat_merge_application(seeded)
    changed = TestClient(create_app(seeded)).patch(
        "/beats/b6", json={"range": {"start": 106, "end": 242}}
    )
    assert changed.status_code == 200, changed.text
    after_change = load_work(seeded)
    response = TestClient(create_app(seeded)).post(f"/change-items/{item_id}/restore-structure")
    assert response.status_code == 409
    assert response.json()["error"] == "already_modified"
    assert load_work(seeded) == after_change


def test_restore_structure_beat_merge_blocked_when_keep_deleted(seeded: Path) -> None:
    _, _, _, item_id = _beat_merge_application(seeded)
    client = TestClient(create_app(seeded), raise_server_exceptions=False)
    assert client.delete("/beats/b6").status_code == 200
    after_delete = load_work(seeded)
    response = client.post(f"/change-items/{item_id}/restore-structure")
    assert response.status_code == 409
    assert response.json()["error"] == "already_modified"
    assert load_work(seeded) == after_delete


def test_restore_structure_beat_merge_blocked_when_keep_moved_to_new_chapter(seeded: Path) -> None:
    _, _, _, item_id = _beat_merge_application(seeded)
    client = TestClient(create_app(seeded), raise_server_exceptions=False)
    split = client.post(
        "/chapters/c3/split",
        json={"newChapterId": NEW_CHAPTER_ID, "offset": 151, "newTitle": "南市"},
    )
    assert split.status_code == 200, split.text
    response = client.post(f"/change-items/{item_id}/restore-structure")
    assert response.status_code == 409
    assert response.json()["error"] == "already_modified"


def test_restore_structure_beat_merge_blocked_when_removed_id_reused(seeded: Path) -> None:
    _, _, _, item_id = _beat_merge_application(seeded)
    with connect(seeded) as conn:
        conn.execute(
            "INSERT INTO beat(id, chapter_id, position, title, range_start, range_end, color, tail_following) "
            "VALUES(?,?,?,?,?,?,?,?)", ("b7", "c1", 2, "重建节拍", 0, 1, "#fff", 0),
        )
        conn.commit()
    response = TestClient(create_app(seeded), raise_server_exceptions=False).post(
        f"/change-items/{item_id}/restore-structure"
    )
    assert response.status_code == 409
    assert response.json()["error"] == "already_modified"


def test_restore_structure_beat_merge_readback_mismatch_is_500(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _, _, _, item_id = _beat_merge_application(seeded)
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


def test_restore_structure_blocked_after_chapter_split_when_new_chapter_moved_to_other_volume(seeded: Path) -> None:
    application, _ = _split_application(seeded)
    item_id = _adopt(seeded, application)
    moved = TestClient(create_app(seeded)).put(
        f"/chapters/{NEW_CHAPTER_ID}/location",
        json={"volumeId": "v2", "orderedSiblingIds": ["c7", "c8", NEW_CHAPTER_ID]},
    )
    assert moved.status_code == 200, moved.text
    before = load_work(seeded)
    response = TestClient(create_app(seeded)).post(f"/change-items/{item_id}/restore-structure")
    assert response.status_code == 409, response.text
    assert response.json()["error"] == "already_modified"
    assert load_work(seeded) == before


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


def test_restore_structure_takes_the_point_and_baseline_before_it_writes(seeded: Path) -> None:
    """撤回 AI 拆的一章改的是书：今天还没打「当天第一次改动前」，这一下之前打上、记今日起点，那一份是撤回之前（拆开着）的书
    （NOWRITE，作者 12-25；~~标 skips、说前端先打「撤回变更前」~~：前端那条老路已经删了，这一条写书之前谁都没记点）。"""
    from backend import autosave, daily_words

    application, _ = _split_application(seeded)
    item_id = _adopt(seeded, application)
    with sqlite3.connect(seeded / "history" / "index.sqlite3") as conn:  # 拆那一下打的点、记的起点抹掉：当成今天还没写过字
        conn.execute("DELETE FROM version WHERE source='session'")
        conn.commit()
    (seeded / daily_words.FILENAME).unlink()
    split_total = TestClient(create_app(seeded)).get("/today-words").json()["total"]
    (seeded / daily_words.FILENAME).unlink(missing_ok=True)
    assert [row for row in list_versions(seeded) if row["source"] == "session"] == []

    response = TestClient(create_app(seeded)).post(f"/change-items/{item_id}/restore-structure")

    assert response.status_code == 200, response.text
    assert NEW_CHAPTER_ID not in {chapter["id"] for chapter in load_work(seeded)["chapters"]}
    autosave.wait_idle()
    [session] = [row for row in list_versions(seeded) if row["source"] == "session"]
    with sqlite3.connect(seeded / "history" / f"{session['id']}.sqlite3") as conn:
        assert conn.execute("SELECT 1 FROM chapter WHERE id=?", (NEW_CHAPTER_ID,)).fetchone() is not None  # 点是撤回之前那一刻的书
    assert daily_words.baseline(seeded) == split_total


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


def test_restore_structure_blocked_after_beat_split_when_new_beat_moved_to_other_chapter(seeded: Path) -> None:
    application, _, _ = _beat_split_application(seeded)
    item_id = _adopt_beat_split(seeded, application)
    split = TestClient(create_app(seeded)).post(
        "/chapters/c3/split",
        json={"newChapterId": "01J00000000000000000000002", "offset": 151, "newTitle": "南市"},
    )
    assert split.status_code == 200, split.text
    before = load_work(seeded)
    response = TestClient(create_app(seeded)).post(f"/change-items/{item_id}/restore-structure")
    assert response.status_code == 409, response.text
    assert response.json()["error"] == "already_modified"
    assert load_work(seeded) == before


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


def _merge_application(
    package: Path, *, empty_removed_text: bool = False
) -> tuple[dict[str, Any], dict[str, Any], dict[str, Any], str]:
    with connect(package) as conn:
        conn.execute("UPDATE chapter SET text=? WHERE id='c1'", ("" if empty_removed_text else "合章前甲",))
        conn.execute("UPDATE chapter SET text='合章前乙' WHERE id='c2'")
        conn.execute("UPDATE beat SET range_start=0, range_end=3 WHERE id='b1'")
        conn.execute("UPDATE beat SET range_start=0, range_end=3 WHERE id='b3'")
        conn.execute(
            "UPDATE text_ref SET from_chapter_id='c1', from_beat_id='b1', "
            "to_chapter_id='c2', to_beat_id='b3' WHERE id='ref-n1-1'"
        )
        conn.commit()
    before_work = load_work(package)
    result = TestClient(create_app(package)).post(
        "/chapters/merge", json={"chapterIds": ["c1", "c2"], "keepChapterId": "c2"}
    )
    assert result.status_code == 200, result.text
    body = result.json()
    application = {
        "kind": "chapterMerge", "chapterIds": ["c1", "c2"], "keepChapterId": "c2",
        "before": body["before"], "after": body["after"],
    }
    item_id = _adopt(package, application, kind="chapter.merge")
    return application, body, before_work, item_id


def test_restore_structure_undoes_merge(seeded: Path) -> None:
    application, merge_result, before_work, item_id = _merge_application(seeded)
    before_restore_revision = merge_result["revision"]
    client = TestClient(create_app(seeded))
    response = client.post(f"/change-items/{item_id}/restore-structure")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["restored"] == application["before"]
    after_work = client.get("/work").json()
    expected_chapters = [
        {**chapter, "version": chapter["version"] + (2 if chapter["id"] == "c2" else 0)}
        for chapter in before_work["chapters"]
    ]
    assert after_work["chapters"] == expected_chapters
    expected_ref = next(
        ref for node in before_work["nodes"] for ref in node["textRefs"] if ref["id"] == "ref-n1-1"
    )
    with connect(seeded) as conn:
        restored_ref = dict(conn.execute("SELECT * FROM text_ref WHERE id=?", (expected_ref["id"],)).fetchone())
    assert restored_ref["from_chapter_id"] == expected_ref["from"]["chapterId"]
    assert restored_ref["from_beat_id"] == expected_ref["from"]["beatId"]
    assert restored_ref["to_chapter_id"] == expected_ref["to"]["chapterId"]
    assert restored_ref["to_beat_id"] == expected_ref["to"]["beatId"]
    assert body["revision"] == before_restore_revision + 1


@pytest.mark.parametrize("empty_removed_text", [False, True])
def test_restore_structure_merge_version_bumps_only_when_text_changed(seeded: Path, empty_removed_text: bool) -> None:
    _, _, before_work, item_id = _merge_application(seeded, empty_removed_text=empty_removed_text)
    with connect(seeded) as conn:
        version_before_restore = int(conn.execute("SELECT version FROM chapter WHERE id='c2'").fetchone()[0])
    response = TestClient(create_app(seeded)).post(f"/change-items/{item_id}/restore-structure")
    assert response.status_code == 200, response.text
    restored = load_work(seeded)
    with connect(seeded) as conn:
        version = int(conn.execute("SELECT version FROM chapter WHERE id='c2'").fetchone()[0])
    before_keep = next(chapter for chapter in before_work["chapters"] if chapter["id"] == "c2")
    after_keep = next(chapter for chapter in restored["chapters"] if chapter["id"] == "c2")
    assert after_keep["text"] == before_keep["text"]
    assert version == version_before_restore + (0 if empty_removed_text else 1)


def test_restore_structure_blocked_after_merge_when_changed(seeded: Path) -> None:
    _, _, _, item_id = _merge_application(seeded)
    client = TestClient(create_app(seeded))
    changed = client.post(
        "/chapters/c2/beats",
        json={"id": "01J00000000000000000000002", "position": 3, "title": "后来加的"},
    )
    assert changed.status_code == 200, changed.text
    after_change = client.get("/work").content
    response = client.post(f"/change-items/{item_id}/restore-structure")
    assert response.status_code == 409
    assert response.json()["error"] == "already_modified"
    assert client.get("/work").content == after_change


def test_restore_structure_blocked_after_merge_when_keep_deleted(seeded: Path) -> None:
    _, _, _, item_id = _merge_application(seeded)
    client = TestClient(create_app(seeded), raise_server_exceptions=False)
    deleted = client.delete("/chapters/c2")
    assert deleted.status_code == 200, deleted.text
    after_delete = client.get("/work").content
    response = client.post(f"/change-items/{item_id}/restore-structure")
    assert response.status_code == 409
    assert response.json()["error"] == "already_modified"
    assert client.get("/work").content == after_delete


def test_restore_structure_blocked_after_merge_when_merged_id_reused(seeded: Path) -> None:
    _, _, _, item_id = _merge_application(seeded)
    with connect(seeded) as conn:
        # The seed's legacy ids predate the ULID create guard, so only a direct insert
        # can reproduce reusing the exact merged-away id in a different volume.
        conn.execute(
            "INSERT INTO chapter(id, volume_id, position, title, text, outline, time_point_id, version) "
            "VALUES(?,?,?,?,?,?,?,0)", ("c1", "v2", 2, "重建章", "", "", None),
        )
        conn.commit()
    client = TestClient(create_app(seeded), raise_server_exceptions=False)
    after_create = client.get("/work").content
    response = client.post(f"/change-items/{item_id}/restore-structure")
    assert response.status_code == 409
    assert response.json()["error"] == "already_modified"
    assert client.get("/work").content == after_create


def test_restore_structure_chapter_merge_readback_mismatch_is_500(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _, _, _, item_id = _merge_application(seeded)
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
    client = TestClient(create_app(seeded), raise_server_exceptions=False)
    before = client.get("/work").content
    response = client.post(f"/change-items/{item_id}/restore-structure")
    assert response.status_code == 500
    assert client.get("/work").content == before
