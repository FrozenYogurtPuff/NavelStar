import json
import sqlite3
from collections.abc import Iterator
from concurrent.futures import ThreadPoolExecutor
from contextlib import contextmanager
from pathlib import Path
from threading import Event, Lock
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient

from backend import manuscript, storage
from backend.app import create_app
from backend.collab import save_round
from backend.storage import create_package, load_work, normalize_chapter_title

ULID_A = "01ARZ3NDEKTSV4RRFFQ69G5FAV"
ULID_B = "01ARZ3NDEKTSV4RRFFQ69G5FAW"
ULID_C = "01ARZ3NDEKTSV4RRFFQ69G5FAX"
ULID_D = "01ARZ3NDEKTSV4RRFFQ69G5FAY"
ULID_E = "01ARZ3NDEKTSV4RRFFQ69G5FAZ"


def test_normalize_chapter_title_matches_shared_contract() -> None:
    root = Path(__file__).resolve().parents[2]
    cases = json.loads((root / "contracts/chapter-title-cases.json").read_text(encoding="utf-8"))['cases']
    for case in cases:
        assert normalize_chapter_title(case['input']) == case['expected'], case


def test_create_chapter_strips_chapter_number(seeded: Path) -> None:
    result = manuscript.create_chapter(
        str(seeded), {"id": ULID_E, "volumeId": "v1", "position": 6, "title": "第１２章 名册"}
    )
    assert result["revision"] > 0
    assert _chapter(seeded, ULID_E)["title"] == "名册"


def test_patch_chapter_title_strips_chapter_number_and_preserves_bare_number(seeded: Path) -> None:
    client = _client(seeded)
    assert client.patch('/chapters/c1', json={'title': '第三章  新名'}).status_code == 200
    assert _chapter(seeded, 'c1')['title'] == '新名'
    before = _chapter(seeded, 'c1')
    assert client.patch('/chapters/c1', json={'title': '第四章'}).status_code == 200
    after = _chapter(seeded, 'c1')
    assert after['title'] == '新名'
    assert after['version'] == before['version']


def _client(package: Path) -> TestClient:
    return TestClient(create_app(package))


def _chapter(package: Path, chapter_id: str) -> dict[str, Any]:
    return next(
        chapter for chapter in load_work(package)["chapters"] if chapter["id"] == chapter_id
    )


def _beats(package: Path, chapter_id: str) -> list[dict[str, Any]]:
    return cast(list[dict[str, Any]], _chapter(package, chapter_id)["beats"])


def test_patch_chapter_title_persists_bumps_revision_without_version_change(seeded: Path) -> None:
    client = _client(seeded)
    before = _chapter(seeded, "c1")
    response = client.patch("/chapters/c1", json={"title": "  新章名  "})
    assert response.status_code == 200
    assert response.json() == {"revision": 1}
    after = _chapter(seeded, "c1")
    assert after["title"] == "新章名"
    assert after["version"] == before["version"]
    assert response.json()["revision"] > 0


def test_patch_chapter_title_rejects_missing_chapter(seeded: Path) -> None:
    response = _client(seeded).patch("/chapters/missing", json={"title": "新名"})
    assert response.status_code == 404


def test_patch_chapter_title_keeps_original_when_normalization_is_blank(seeded: Path) -> None:
    before = _chapter(seeded, "c1")
    before_revision = load_work(seeded)["revision"]
    response = _client(seeded).patch("/chapters/c1", json={"title": "第三章"})
    assert response.status_code == 200
    assert response.json() == {"revision": before_revision}
    assert _chapter(seeded, "c1")["title"] == before["title"]


def test_patch_chapter_title_rejects_blank_without_mutating(seeded: Path) -> None:
    client = _client(seeded)
    before = _chapter(seeded, "c1")
    for title in ("", "   \n\t"):
        response = client.patch("/chapters/c1", json={"title": title})
        assert response.status_code == 422
        assert _chapter(seeded, "c1")["title"] == before["title"]


def test_patch_chapter_title_rejects_null_without_mutating(seeded: Path) -> None:
    before = _chapter(seeded, "c1")
    response = _client(seeded).patch("/chapters/c1", json={"title": None})
    assert response.status_code == 422
    assert _chapter(seeded, "c1")["title"] == before["title"]


def test_patch_chapter_title_does_not_increment_version(seeded: Path) -> None:
    client = _client(seeded)
    before = _chapter(seeded, "c1")
    assert client.patch("/chapters/c1", json={"title": "新名"}).status_code == 200
    assert _chapter(seeded, "c1")["version"] == before["version"]


def test_outline_writes_persist_without_changing_chapter_version(seeded: Path) -> None:
    client = _client(seeded)
    before = _chapter(seeded, "c1")
    volume = client.put("/volumes/v1/outline", json={"text": "卷一总纲"})
    chapter = client.put("/chapters/c1/outline", json={"text": "本章纲目"})
    assert volume.status_code == chapter.status_code == 200
    assert volume.json() == {"revision": 1}
    assert chapter.json() == {"revision": 2}
    after = _chapter(seeded, "c1")
    assert after["outline"] == "本章纲目"
    assert after["version"] == before["version"]
    assert next(v for v in load_work(seeded)["volumes"] if v["id"] == "v1")["outline"] == "卷一总纲"


def test_outline_writes_reject_missing_owner(seeded: Path) -> None:
    client = _client(seeded)
    assert client.put("/volumes/missing/outline", json={"text": "x"}).json()["error"] == "not_found"
    assert client.put("/chapters/missing/outline", json={"text": "x"}).json()["error"] == "not_found"


def test_chapter_delete_impact_without_collab_database_reports_zero_threads(seeded: Path) -> None:
    client = _client(seeded)
    response = client.get("/chapters/c3/delete-impact")
    assert response.status_code == 200
    assert response.json() == {"textRefs": 3, "planNodes": 3, "beats": 3, "threads": 0}


def test_delete_chapter_impact_and_cascade_preserve_crossing_refs_and_collab(seeded: Path) -> None:
    with sqlite3.connect(seeded / "work.sqlite3") as conn:
        conn.execute(
            "INSERT INTO text_ref(id, node_id, position, from_chapter_id, to_chapter_id) "
            "VALUES ('incoming', 'n8', 7, 'c2', 'c3')"
        )
        conn.execute(
            "INSERT INTO text_ref(id, node_id, position, from_chapter_id, to_chapter_id) "
            "VALUES ('crossing', 'n8', 5, 'c2', 'c4')"
        )
        conn.execute(
            "INSERT INTO text_ref(id, node_id, position, from_chapter_id, to_chapter_id) "
            "VALUES ('duplicate-node', 'n8', 6, 'c3', 'c3')"
        )
        conn.commit()
    collab = seeded / "collab.sqlite3"
    save_round(
        seeded,
        thread_id="c3-thread-1",
        round_id="c3-thread-1-round",
        focus={"kind": "chapter", "id": "c3"},
        user_message="问题",
        context_text="",
        messages=[],
        tool_calls=[],
    )
    with sqlite3.connect(collab) as conn:
        conn.execute(
            "INSERT INTO thread(id, focus_json, created_at, updated_at) VALUES (?, ?, ?, ?)",
            ("c3-thread-2", '{"kind":"chapter","id":"c3"}', "now", "now"),
        )
        conn.execute(
            "INSERT INTO thread(id, focus_json, created_at, updated_at) VALUES (?, ?, ?, ?)",
            ("other-focus", '{"kind":"chapter","id":"c2"}', "now", "now"),
        )
        # This malformed focus is intentionally hand-written: the real write path cannot produce it.
        conn.execute(
            "INSERT INTO thread(id, focus_json, created_at, updated_at) VALUES (?, ?, ?, ?)",
            ("malformed", '{"kind":"chapter"}', "now", "now"),
        )
        conn.commit()

    client = _client(seeded)
    impact = client.get("/chapters/c3/delete-impact")
    assert impact.status_code == 200
    assert impact.json() == {"textRefs": 5, "planNodes": 3, "beats": 3, "threads": 2}

    response = client.delete("/chapters/c3")
    assert response.status_code == 200
    assert response.json() == {
        "revision": 1,
        "deleted": ["c3"],
        "cleared": {
            "textRefs": ["ref-n3-1", "ref-n5-1", "ref-n8-3", "duplicate-node", "incoming"],
            "beats": ["b4", "b5", "b6"],
        },
    }
    work = load_work(seeded)
    assert "c3" not in {chapter["id"] for chapter in work["chapters"]}
    assert [chapter["position"] for chapter in work["chapters"] if chapter["volumeId"] == "v1"] == [0, 1, 2, 3, 4]
    remaining_refs = {
        ref["id"] for node in work["nodes"] for ref in node["textRefs"]
    }
    assert {"duplicate-node", "ref-n3-1", "ref-n5-1", "ref-n8-3", "incoming"}.isdisjoint(remaining_refs)
    with sqlite3.connect(seeded / "work.sqlite3") as conn:
        assert conn.execute("SELECT count(*) FROM beat WHERE chapter_id='c3'").fetchone()[0] == 0
        assert conn.execute(
            "SELECT count(*) FROM text_ref WHERE id IN ('duplicate-node', 'ref-n3-1', 'ref-n5-1', 'ref-n8-3', 'incoming')"
        ).fetchone()[0] == 0
        assert conn.execute("SELECT count(*) FROM text_ref WHERE id='crossing'").fetchone()[0] == 1
    with sqlite3.connect(collab) as conn:
        assert conn.execute("SELECT COUNT(*) FROM thread").fetchone()[0] == 4
        focus_row = conn.execute(
            "SELECT focus_json FROM thread WHERE id='c3-thread-1'"
        ).fetchone()[0]
        assert json.loads(focus_row) == {"kind": "chapter", "id": "c3"}


def test_delete_chapter_reorders_volume_less_siblings_and_rejects_missing(seeded: Path) -> None:
    with sqlite3.connect(seeded / "work.sqlite3") as conn:
        conn.execute("INSERT INTO chapter(id, volume_id, position, title) VALUES ('free-a', NULL, 0, 'A')")
        conn.execute("INSERT INTO chapter(id, volume_id, position, title) VALUES ('free-b', NULL, 1, 'B')")
        conn.execute("INSERT INTO chapter(id, volume_id, position, title) VALUES ('free-c', NULL, 2, 'C')")
        conn.commit()
    client = _client(seeded)
    assert client.delete("/chapters/free-b").json()["revision"] == 1
    with sqlite3.connect(seeded / "work.sqlite3") as conn:
        assert conn.execute("SELECT position FROM chapter WHERE id='free-c'").fetchone()[0] == 1
    assert client.delete("/chapters/missing").status_code == 404


def test_create_volume_persists_at_end_strips_title_and_connects_chapter(seeded: Path) -> None:
    client = _client(seeded)
    response = client.post(
        "/volumes",
        json={"id": ULID_E, "position": 99, "title": "  新卷  "},
    )
    assert response.status_code == 200
    assert response.json() == {"revision": 1}
    volume = next(volume for volume in load_work(seeded)["volumes"] if volume["id"] == ULID_E)
    assert volume["position"] == 2
    assert volume["title"] == "新卷"
    chapter = client.post(
        "/chapters", json={"id": ULID_D, "volumeId": ULID_E, "position": 0, "title": "卷内章"}
    )
    assert chapter.status_code == 200
    created = next(chapter for chapter in load_work(seeded)["chapters"] if chapter["id"] == ULID_D)
    assert created["volumeId"] == ULID_E
    assert created["title"] == "卷内章"


def test_create_volume_rejects_blank_title_and_duplicate_id(seeded: Path) -> None:
    client = _client(seeded)
    blank = client.post("/volumes", json={"id": ULID_E, "position": 0, "title": " \n\t "})
    assert blank.status_code == 422
    assert client.post("/volumes", json={"id": ULID_E, "position": 0, "title": "先建"}).status_code == 200
    duplicate = client.post("/volumes", json={"id": ULID_E, "position": 0, "title": "重复"})
    assert duplicate.status_code == 409
    assert duplicate.json()["error"] == "duplicate_id"
    assert [volume["id"] for volume in load_work(seeded)["volumes"]].count(ULID_E) == 1


def test_create_volume_records_same_session_history_shape_as_chapter(seeded: Path) -> None:
    client = _client(seeded)
    response = client.post("/volumes", json={"id": ULID_E, "position": 0, "title": "新卷"})
    assert response.status_code == 200
    history = client.get("/history").json()
    assert len(history) == 1
    assert history[0]["source"] == "session"
    assert history[0]["label"] == "当天第一次改动前"


VOLUME_DISSOLVE_CASES = json.loads(
    (Path(__file__).resolve().parents[2] / "contracts/volume-dissolve-cases.json").read_text(encoding="utf-8")
)["cases"]


@pytest.mark.parametrize("case", VOLUME_DISSOLVE_CASES, ids=[case["name"] for case in VOLUME_DISSOLVE_CASES])
def test_delete_volume_with_merge_follows_the_shared_rule(tmp_path: Path, case: dict[str, Any]) -> None:
    """删卷连章（侧栏卷上那颗 ×，作者 09-30）：章去哪一卷、排在哪儿照 `contracts/volume-dissolve-cases.json`，前端乐观那一份读同一张表。

    判据落在「全书按顺序数下来的章 id 序列一模一样」上：章的号是它在全书里排第几，序列不变就是号一个都没变。
    """
    counts: dict[str | None, int] = {}
    chapters = []
    for chapter_id, volume_id in case["chapters"]:
        chapters.append({"id": chapter_id, "volumeId": volume_id, "position": counts.get(volume_id, 0), "title": chapter_id})
        counts[volume_id] = counts.get(volume_id, 0) + 1
    package = tmp_path / "卷.navelstar"
    create_package(package, {
        "title": "卷",
        "volumes": [{"id": volume_id, "position": index, "title": volume_id} for index, volume_id in enumerate(case["volumes"])],
        "chapters": chapters,
    })
    before = [chapter["id"] for chapter in load_work(package)["chapters"]]
    assert before == [chapter_id for chapter_id, _ in case["chapters"]]

    manuscript.delete_volume(str(package), case["delete"], merge_chapters=True)

    work = load_work(package)
    assert [chapter["id"] for chapter in work["chapters"]] == before
    assert [[chapter["id"], chapter["volumeId"]] for chapter in work["chapters"]] == case["expected"]
    moved = [chapter_id for chapter_id, volume_id in case["chapters"] if volume_id == case["delete"]]
    assert all(dict(case["expected"])[chapter_id] == case["into"] for chapter_id in moved)
    seats: dict[str | None, int] = {}
    for chapter in work["chapters"]:
        assert chapter["position"] == seats.get(chapter["volumeId"], 0), chapter
        seats[chapter["volumeId"]] = chapter["position"] + 1
    assert [volume["id"] for volume in work["volumes"]] == [v for v in case["volumes"] if v != case["delete"]]
    assert [volume["position"] for volume in work["volumes"]] == list(range(len(case["volumes"]) - 1))


def test_delete_volume_route_merges_its_chapters_and_its_outline_goes(seeded: Path) -> None:
    client = _client(seeded)
    # 卷纲直接写进库：删卷得是今天第一笔经过接口的写入，下面才问得到「当天第一次改动前」那一份是它打的。
    with sqlite3.connect(seeded / "work.sqlite3") as conn:
        conn.execute("UPDATE volume SET outline = '卷二的卷纲' WHERE id = 'v2'")
        conn.commit()
    before = load_work(seeded)
    order = [chapter["id"] for chapter in before["chapters"]]

    response = client.delete("/volumes/v2?merge=1")

    assert response.status_code == 200
    assert response.json() == {"revision": before["revision"] + 1}
    after = load_work(seeded)
    assert [chapter["id"] for chapter in after["chapters"]] == order
    v1 = [(chapter["id"], chapter["position"]) for chapter in after["chapters"] if chapter["volumeId"] == "v1"]
    assert v1 == [("c1", 0), ("c2", 1), ("c3", 2), ("c4", 3), ("c5", 4), ("c6", 5), ("c7", 6), ("c8", 7)]
    assert [volume["id"] for volume in after["volumes"]] == ["v1"]
    with sqlite3.connect(seeded / "work.sqlite3") as conn:
        assert conn.execute("SELECT COUNT(*) FROM volume WHERE id = 'v2'").fetchone()[0] == 0
    # 和删章一样：当天第一次改动前那一份照常打，删卷不另打；那一份里卷二连同卷纲、两章都还在。
    history = client.get("/history").json()
    assert [(row["source"], row["label"]) for row in history] == [("session", "当天第一次改动前")]
    with sqlite3.connect(seeded / "history" / f"{history[0]['id']}.sqlite3") as conn:
        assert conn.execute("SELECT outline FROM volume WHERE id = 'v2'").fetchone()[0] == "卷二的卷纲"
        assert conn.execute("SELECT COUNT(*) FROM chapter WHERE volume_id = 'v2'").fetchone()[0] == 2
    assert client.delete("/volumes/v2?merge=1").status_code == 404
    assert client.delete("/volumes/v1?merge=2").status_code == 422


def test_delete_volume_with_merge_is_one_transaction(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """章挪完、卷删了、卷序压实之前出了事：整笔退回，章一章都没挪（「一个事务里做完」）。"""
    before = load_work(seeded)

    def fail(*_: object, **__: object) -> None:
        raise manuscript.PlanConstraintError("中途失败")

    monkeypatch.setattr(manuscript, "_set_order", fail)
    response = _client(seeded).delete("/volumes/v2?merge=1")

    assert response.status_code == 422
    after = load_work(seeded)
    assert [(c["id"], c["volumeId"], c["position"]) for c in after["chapters"]] == [
        (c["id"], c["volumeId"], c["position"]) for c in before["chapters"]
    ]
    assert after["volumes"] == before["volumes"]
    assert after["revision"] == before["revision"]


def test_create_chapter_persists_bumps_revision_and_is_documented(seeded: Path) -> None:
    client = _client(seeded)
    response = client.post(
        "/chapters",
        json={"id": ULID_E, "volumeId": "v1", "position": 0, "title": "新章"},
    )
    assert response.status_code == 200
    assert response.json() == {"revision": 1}
    created = _chapter(seeded, ULID_E)
    assert created["volumeId"] == "v1"
    assert created["position"] == 0
    assert created["title"] == "新章"
    assert client.get("/openapi.json").json()["paths"]["/chapters"]["post"]["responses"]["200"]


def test_create_chapter_rejects_empty_or_invalid_id(seeded: Path) -> None:
    response = _client(seeded).post(
        "/chapters", json={"id": "", "volumeId": None, "position": 0, "title": "坏章"}
    )
    assert response.status_code == 422
    assert response.json()["detail"] == "id must be a ULID"


def test_create_chapter_rejects_out_of_range_position(seeded: Path) -> None:
    response = _client(seeded).post(
        "/chapters", json={"id": ULID_E, "volumeId": "v1", "position": 99, "title": "坏位置"}
    )
    assert response.status_code == 422
    assert response.json()["detail"] == "position is outside the sibling insertion range"
    assert ULID_E not in {chapter["id"] for chapter in load_work(seeded)["chapters"]}


def test_create_chapter_separates_volume_and_volume_less_sibling_orders(seeded: Path) -> None:
    client = _client(seeded)
    volume_less = client.post(
        "/chapters", json={"id": ULID_E, "volumeId": None, "position": 0, "title": "卷外章"}
    )
    second_volume_less = client.post(
        "/chapters", json={"id": ULID_B, "volumeId": None, "position": 0, "title": "卷外新章"}
    )
    in_volume = client.post(
        "/chapters", json={"id": ULID_D, "volumeId": "v1", "position": 0, "title": "卷内新章"}
    )
    assert volume_less.status_code == 200
    assert second_volume_less.status_code == 200
    assert in_volume.status_code == 200
    chapters = {chapter["id"]: chapter for chapter in load_work(seeded)["chapters"]}
    assert chapters[ULID_B]["volumeId"] is None
    assert chapters[ULID_B]["position"] == 0
    assert chapters[ULID_E]["volumeId"] is None
    assert chapters[ULID_E]["position"] == 1
    assert chapters[ULID_D]["volumeId"] == "v1"
    assert chapters[ULID_D]["position"] == 0


def test_create_chapter_rejects_duplicate_id_and_unknown_volume(seeded: Path) -> None:
    client = _client(seeded)
    first = client.post(
        "/chapters", json={"id": ULID_A, "volumeId": None, "position": 0, "title": "先建"}
    )
    duplicate = client.post(
        "/chapters", json={"id": ULID_A, "volumeId": None, "position": 0, "title": "重复"}
    )
    unknown_volume = client.post(
        "/chapters", json={"id": ULID_E, "volumeId": "missing", "position": 0, "title": "坏卷"}
    )
    assert first.status_code == 200
    assert duplicate.status_code == 409
    assert duplicate.json()["error"] == "duplicate_id"
    assert unknown_volume.status_code == 404
    assert unknown_volume.json()["error"] == "not_found"
    assert ULID_E not in {chapter["id"] for chapter in load_work(seeded)["chapters"]}


def test_create_chapter_rolls_back_sibling_parking_and_revision_on_failure(
    seeded: Path, monkeypatch: Any
) -> None:
    from backend.plan import _bump as original_bump

    before = load_work(seeded)

    def fail_bump(_: Any) -> int:
        raise RuntimeError("injected chapter failure")

    monkeypatch.setattr(manuscript, "_bump", fail_bump)
    with pytest.raises(RuntimeError, match="injected chapter failure"):
        manuscript.create_chapter(
            str(seeded), {"id": ULID_E, "volumeId": "v1", "position": 0, "title": "失败"}
        )
    monkeypatch.setattr(manuscript, "_bump", original_bump)
    after = load_work(seeded)
    assert after["revision"] == before["revision"]
    assert after["chapters"] == before["chapters"]


def test_write_routes_persist_and_return_revision_only(seeded: Path) -> None:
    client = _client(seeded)
    assert client.put("/chapters/c4/text", json={"text": "abcdef"}).json() == {"revision": 1}
    created = client.post(
        "/chapters/c4/beats",
        json={"id": ULID_A, "position": 0, "title": "一", "range": {"start": 0, "end": 3}},
    )
    assert created.status_code == 200 and created.json() == {"revision": 2}
    updated = client.patch(f"/beats/{ULID_A}", json={"range": None, "tailFollowing": True})
    assert updated.json() == {"revision": 3}
    assert client.delete(f"/beats/{ULID_A}").json() == {"revision": 4, "deleted": [ULID_A]}
    assert _chapter(seeded, "c4")["text"] == "abcdef"


def test_duplicate_id_is_a_409_not_a_write_conflict(seeded: Path) -> None:
    client = _client(seeded)
    body = {"id": ULID_A, "position": 0, "title": "一"}
    assert client.post("/chapters/c4/beats", json=body).status_code == 200
    response = client.post("/chapters/c4/beats", json=body)
    assert response.status_code == 409
    assert response.json()["error"] == "duplicate_id"


def test_create_beat_inserts_at_existing_position(seeded: Path) -> None:
    client = _client(seeded)
    assert (
        client.post(
            "/chapters/c4/beats", json={"id": ULID_A, "position": 0, "title": "一"}
        ).status_code
        == 200
    )
    response = client.post("/chapters/c4/beats", json={"id": ULID_B, "position": 0, "title": "二"})
    assert response.status_code == 200
    assert [beat["position"] for beat in _beats(seeded, "c4")] == [0, 1]


def test_post_beat_requires_position_from_write_contract(seeded: Path) -> None:
    response = _client(seeded).post("/chapters/c4/beats", json={"id": ULID_A, "title": "一"})
    assert response.status_code == 422
    assert response.json()["detail"][0]["loc"][-1] == "position"


def test_invalid_ulids_are_rejected(seeded: Path) -> None:
    client = _client(seeded)
    for invalid in ("", "01arz3ndektsv4rrffq69g5fav", "01ARZ3NDEKTSV4RRFFQ69G5FAI", "short"):
        response = client.post(
            "/chapters/c4/beats", json={"id": invalid, "position": 0, "title": "一"}
        )
        assert response.status_code == 422
        assert response.json()["detail"] == "id must be a valid ULID"


def test_overlapping_beat_ranges_are_rejected_by_server(seeded: Path) -> None:
    client = _client(seeded)
    response = client.post(
        "/chapters/c3/beats",
        json={
            "id": ULID_A,
            "position": 3,
            "title": "重叠",
            "range": {"start": 20, "end": 30},
        },
    )
    assert response.status_code == 422
    assert response.json()["detail"] == "beat ranges must not overlap"


def test_overlapping_posts_serialize_behind_immediate_lock(seeded: Path, monkeypatch: Any) -> None:
    first_validation_entered = Event()
    release_first_validation = Event()
    validation_calls = 0
    calls_lock = Lock()
    original_validate = manuscript._validate_no_overlap

    def blocked_validate(*args: Any, **kwargs: Any) -> None:
        nonlocal validation_calls
        with calls_lock:
            is_first = validation_calls == 0
            validation_calls += 1
        if is_first:
            first_validation_entered.set()
            assert release_first_validation.wait(5)
        original_validate(*args, **kwargs)

    monkeypatch.setattr(manuscript, "_validate_no_overlap", blocked_validate)
    # 这一条测的是排队（第二笔排在第一笔的写锁后面、等它写完再校验），第一笔故意占着锁 0.4 秒往上：等锁的上限照旧放到 5 秒。~~用默认的
    # `storage.WRITE_BUSY_TIMEOUT_SECONDS`~~（EXP-BATCH2 单 7 · L6 起是 1 秒）：满负载时那 0.4 秒拖过 1 秒，第二笔回 503 `write_busy`，红的不是排队。
    monkeypatch.setattr(storage, "WRITE_BUSY_TIMEOUT_SECONDS", 5.0)
    first_client = _client(seeded)
    second_client = _client(seeded)
    assert first_client.put("/chapters/c4/text", json={"text": "abcdefghij"}).status_code == 200

    first_body = {
        "id": ULID_A,
        "position": 0,
        "title": "先写",
        "range": {"start": 0, "end": 6},
    }
    second_body = {
        "id": ULID_B,
        "position": 1,
        "title": "后写",
        "range": {"start": 4, "end": 10},
    }
    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(first_client.post, "/chapters/c4/beats", json=first_body)
        assert first_validation_entered.wait(5)
        second = pool.submit(second_client.post, "/chapters/c4/beats", json=second_body)
        assert all(
            validation_calls == 1 and not release_first_validation.wait(0.01) for _ in range(40)
        )
        with calls_lock:
            assert validation_calls == 1
        release_first_validation.set()
        responses = [first.result(timeout=5), second.result(timeout=5)]

    assert sorted(response.status_code for response in responses) == [200, 422]
    rejected = next(response for response in responses if response.status_code == 422)
    assert rejected.json()["detail"] == "beat ranges must not overlap"
    persisted = _beats(seeded, "c4")
    assert len(persisted) == 1
    assert persisted[0]["range"] in (
        {"start": 0, "end": 6},
        {"start": 4, "end": 10},
    )


def test_range_boundaries_and_patch_fields_are_persisted(seeded: Path) -> None:
    client = _client(seeded)
    client.put("/chapters/c4/text", json={"text": "abcdefghij"})
    for invalid_range in (
        {"start": -1, "end": 2},
        {"start": 2, "end": 2},
        {"start": 3, "end": 2},
        {"start": 0, "end": 11},
    ):
        response = client.post(
            "/chapters/c4/beats",
            json={"id": ULID_A, "position": 0, "title": "坏范围", "range": invalid_range},
        )
        assert response.status_code == 422
    assert (
        client.post(
            "/chapters/c4/beats",
            json={"id": ULID_A, "position": 0, "title": "一", "range": {"start": 0, "end": 10}},
        ).status_code
        == 200
    )
    assert (
        client.patch(
            f"/beats/{ULID_A}",
            json={"title": "改名", "color": "#123456", "tailFollowing": True},
        ).status_code
        == 200
    )
    assert client.patch(f"/beats/{ULID_A}", json={"range": None}).status_code == 200
    beat = _beats(seeded, "c4")[0]
    assert beat == {
        "id": ULID_A,
        "position": 0,
        "title": "改名",
        "range": None,
        "color": "#123456",
        "tailFollowing": True,
    }


def test_patch_overlap_is_rejected_and_existing_ranges_remain(seeded: Path) -> None:
    client = _client(seeded)
    assert client.put("/chapters/c4/text", json={"text": "abcdefghij"}).status_code == 200
    assert (
        client.post(
            "/chapters/c4/beats",
            json={"id": ULID_A, "position": 0, "title": "一", "range": {"start": 0, "end": 4}},
        ).status_code
        == 200
    )
    assert (
        client.post(
            "/chapters/c4/beats",
            json={"id": ULID_B, "position": 1, "title": "二", "range": {"start": 5, "end": 10}},
        ).status_code
        == 200
    )
    response = client.patch(f"/beats/{ULID_B}", json={"range": {"start": 2, "end": 6}})
    assert response.status_code == 422
    assert _beats(seeded, "c4")[1]["range"] == {"start": 5, "end": 10}


def test_overlapping_patches_serialize_behind_immediate_lock(
    seeded: Path, monkeypatch: Any
) -> None:
    # 同 `test_overlapping_posts_serialize_behind_immediate_lock`：测的是排队，等锁的上限照旧放到 5 秒。
    monkeypatch.setattr(storage, "WRITE_BUSY_TIMEOUT_SECONDS", 5.0)
    client = _client(seeded)
    assert client.put("/chapters/c4/text", json={"text": "abcdefghij"}).status_code == 200
    for beat_id, position in ((ULID_A, 0), (ULID_B, 1)):
        assert (
            client.post(
                "/chapters/c4/beats",
                json={"id": beat_id, "position": position, "title": beat_id},
            ).status_code
            == 200
        )

    first_validation_entered = Event()
    release_first_validation = Event()
    validation_calls = 0
    calls_lock = Lock()
    original_validate = manuscript._validate_no_overlap

    def blocked_validate(*args: Any, **kwargs: Any) -> None:
        nonlocal validation_calls
        with calls_lock:
            is_first = validation_calls == 0
            validation_calls += 1
        if is_first:
            first_validation_entered.set()
            assert release_first_validation.wait(5)
        original_validate(*args, **kwargs)

    monkeypatch.setattr(manuscript, "_validate_no_overlap", blocked_validate)
    first_client = _client(seeded)
    second_client = _client(seeded)
    with ThreadPoolExecutor(max_workers=2) as pool:
        first = pool.submit(
            first_client.patch,
            f"/beats/{ULID_A}",
            json={"range": {"start": 0, "end": 6}},
        )
        assert first_validation_entered.wait(5)
        second = pool.submit(
            second_client.patch,
            f"/beats/{ULID_B}",
            json={"range": {"start": 4, "end": 10}},
        )
        assert all(
            validation_calls == 1 and not release_first_validation.wait(0.01) for _ in range(40)
        )
        with calls_lock:
            assert validation_calls == 1
        release_first_validation.set()
        responses = [first.result(timeout=5), second.result(timeout=5)]

    assert sorted(response.status_code for response in responses) == [200, 422]
    rejected = next(response for response in responses if response.status_code == 422)
    assert rejected.json()["detail"] == "beat ranges must not overlap"
    ranges = [beat["range"] for beat in _beats(seeded, "c4") if beat["range"] is not None]
    assert len(ranges) == 1
    assert ranges[0] in ({"start": 0, "end": 6}, {"start": 4, "end": 10})


def test_reorder_is_complete_idempotent_and_atomic(seeded: Path) -> None:
    client = _client(seeded)
    order = ["b6", "b4", "b5"]
    assert client.put("/chapters/c3/beats/order", json={"beatIds": order}).status_code == 200
    assert [beat["id"] for beat in _beats(seeded, "c3")] == order
    assert [beat["position"] for beat in _beats(seeded, "c3")] == [0, 1, 2]
    assert client.put("/chapters/c3/beats/order", json={"beatIds": order}).status_code == 200
    before = [(beat["id"], beat["position"]) for beat in _beats(seeded, "c3")]
    for invalid in (["b6", "b4"], ["b6", "b4", "b5", ULID_A], ["b6", "b6", "b5"]):
        response = client.put("/chapters/c3/beats/order", json={"beatIds": invalid})
        assert response.status_code == 422
        assert [(beat["id"], beat["position"]) for beat in _beats(seeded, "c3")] == before


def test_reorder_begins_immediate_before_chapter_and_sibling_reads(
    seeded: Path, monkeypatch: Any
) -> None:
    from backend.storage import open_package as original_open_package

    traces: list[list[str]] = []

    @contextmanager
    def traced_open_package(path: str) -> Iterator[Any]:
        with original_open_package(path) as conn:
            statements: list[str] = []
            conn.set_trace_callback(statements.append)
            try:
                yield conn
            finally:
                conn.set_trace_callback(None)
                traces.append(statements)

    monkeypatch.setattr(manuscript, "open_package", traced_open_package)
    assert manuscript.reorder_beats(str(seeded), "c3", ["b6", "b4", "b5"]) == {"revision": 1}

    statements = [statement.strip().upper() for statement in traces[0]]
    begin = statements.index("BEGIN IMMEDIATE")
    chapter_read = next(
        index
        for index, statement in enumerate(statements)
        if statement.startswith("SELECT ID, TEXT FROM CHAPTER WHERE ID =")
    )
    sibling_read = next(
        index
        for index, statement in enumerate(statements)
        if statement.startswith("SELECT ID FROM BEAT WHERE CHAPTER_ID = 'C3' ORDER BY POSITION")
    )
    assert begin < chapter_read
    assert begin < sibling_read


def test_delete_reindexes_and_allows_append(seeded: Path) -> None:
    client = _client(seeded)
    assert client.delete("/beats/b5").status_code == 200
    assert [(beat["id"], beat["position"]) for beat in _beats(seeded, "c3")] == [
        ("b4", 0),
        ("b6", 1),
    ]
    assert (
        client.post(
            "/chapters/c3/beats",
            json={"id": ULID_A, "position": 2, "title": "追加"},
        ).status_code
        == 200
    )
    assert [beat["position"] for beat in _beats(seeded, "c3")] == [0, 1, 2]


def test_text_extra_expected_version_is_rejected_and_version_is_returned(seeded: Path) -> None:
    client = _client(seeded)
    assert _chapter(seeded, "c4")["version"] == 0
    assert client.put("/chapters/c4/text", json={"text": "a"}).status_code == 200
    assert _chapter(seeded, "c4")["version"] == 1
    assert client.put("/chapters/c4/text", json={"text": "ab"}).status_code == 200
    assert _chapter(seeded, "c4")["version"] == 2
    response = client.put("/chapters/c4/text", json={"text": "abc", "expected_version": 2})
    assert response.status_code == 422


def test_beat_order_extra_expected_version_is_rejected(seeded: Path) -> None:
    response = _client(seeded).put(
        "/chapters/c3/beats/order",
        json={"beatIds": ["b4", "b5", "b6"], "expected_version": 1},
    )
    assert response.status_code == 422


def test_batch_beat_ranges_moves_adjacent_boundaries_atomically(seeded: Path) -> None:
    client = _client(seeded)
    assert client.put("/chapters/c4/text", json={"text": "abcdefghijklmnopqrst"}).status_code == 200
    for beat_id, position, value in (
        (ULID_A, 0, {"start": 0, "end": 10}),
        (ULID_B, 1, {"start": 10, "end": 20}),
    ):
        assert client.post(
            "/chapters/c4/beats",
            json={"id": beat_id, "position": position, "title": beat_id, "range": value},
        ).status_code == 200

    moved_right = {"ranges": [
        {"beatId": ULID_A, "range": {"start": 0, "end": 14}},
        {"beatId": ULID_B, "range": {"start": 14, "end": 20}},
    ]}
    assert client.put("/chapters/c4/beat-ranges", json=moved_right).json() == {"revision": 4}
    assert client.put("/chapters/c4/beat-ranges", json=moved_right).json() == {"revision": 5}

    moved_left = {"ranges": [
        {"beatId": ULID_A, "range": {"start": 0, "end": 9}},
        {"beatId": ULID_B, "range": {"start": 9, "end": 20}},
    ]}
    assert client.put("/chapters/c4/beat-ranges", json=moved_left).status_code == 200
    assert [beat["range"] for beat in _beats(seeded, "c4")] == [
        {"start": 0, "end": 9},
        {"start": 9, "end": 20},
    ]


def test_batch_beat_ranges_requires_exact_unique_chapter_ids_and_is_atomic(seeded: Path) -> None:
    client = _client(seeded)
    before = [(beat["id"], beat["range"]) for beat in _beats(seeded, "c3")]
    valid = [{"beatId": beat_id, "range": value} for beat_id, value in (
        ("b4", {"start": 0, "end": 20}),
        ("b5", {"start": 20, "end": 80}),
        ("b6", {"start": 80, "end": 200}),
    )]
    for ranges in (valid[:-1], valid + [{"beatId": "b4", "range": None}],
                   [{"beatId": "b4", "range": None}, {"beatId": "b4", "range": None}, valid[2]]):
        response = client.put("/chapters/c3/beat-ranges", json={"ranges": ranges})
        assert response.status_code == 422
        assert [(beat["id"], beat["range"]) for beat in _beats(seeded, "c3")] == before

    cross_chapter = [*valid[:2], {"beatId": "b3", "range": {"start": 80, "end": 200}}]
    response = client.put("/chapters/c3/beat-ranges", json={"ranges": cross_chapter})
    assert response.status_code == 422
    assert [(beat["id"], beat["range"]) for beat in _beats(seeded, "c3")] == before


def test_batch_beat_ranges_validates_overlap_after_all_updates(seeded: Path) -> None:
    client = _client(seeded)
    client.put("/chapters/c4/text", json={"text": "abcdefghijklmnopqrst"})
    for beat_id, position in ((ULID_A, 0), (ULID_B, 1)):
        assert client.post("/chapters/c4/beats", json={
            "id": beat_id, "position": position, "title": beat_id,
            "range": {"start": position * 10, "end": (position + 1) * 10},
        }).status_code == 200
    response = client.put("/chapters/c4/beat-ranges", json={"ranges": [
        {"beatId": ULID_A, "range": {"start": 0, "end": 11}},
        {"beatId": ULID_B, "range": {"start": 10, "end": 20}},
    ]})
    assert response.status_code == 422
    assert [beat["range"] for beat in _beats(seeded, "c4")] == [
        {"start": 0, "end": 10}, {"start": 10, "end": 20}
    ]


def test_missing_entities_are_404(seeded: Path) -> None:
    client = _client(seeded)
    assert client.put("/chapters/nope/text", json={"text": "x"}).status_code == 404
    assert (
        client.post(
            "/chapters/nope/beats", json={"id": ULID_A, "position": 0, "title": "一"}
        ).status_code
        == 404
    )
    assert client.patch(f"/beats/{ULID_A}", json={"title": "一"}).status_code == 404
    assert client.delete(f"/beats/{ULID_A}").status_code == 404
    assert client.put("/chapters/nope/beats/order", json={"beatIds": []}).status_code == 404


def test_chapter_location_moves_and_reindexes(seeded: Path) -> None:
    client = _client(seeded)
    before = load_work(seeded)["revision"]
    response = client.put("/chapters/c1/location", json={"volumeId": "v1", "orderedSiblingIds": ["c2", "c1", "c3", "c4", "c5", "c6"]})
    assert response.status_code == 200 and response.json()["revision"] == before + 1
    chapters = load_work(seeded)["chapters"]
    v1 = [c for c in chapters if c["volumeId"] == "v1"]
    assert [c["id"] for c in v1] == ["c2", "c1", "c3", "c4", "c5", "c6"]
    assert [c["position"] for c in v1] == [0, 1, 2, 3, 4, 5]


def test_chapter_location_rejects_incomplete_order_atomically(seeded: Path) -> None:
    client = _client(seeded)
    before = load_work(seeded)
    response = client.put("/chapters/c1/location", json={"volumeId": "v1", "orderedSiblingIds": ["c1"]})
    assert response.status_code == 422
    after = load_work(seeded)
    assert after["revision"] == before["revision"]
    assert [(c["id"], c["position"], c["volumeId"]) for c in after["chapters"]] == [(c["id"], c["position"], c["volumeId"]) for c in before["chapters"]]
    for ordered in (["c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8"], ["c1", "c1", "c2", "c3", "c4", "c5", "c6", "c7", "c8"]):
        before = load_work(seeded)
        response = client.put("/chapters/c1/location", json={"volumeId": "v1", "orderedSiblingIds": ordered})
        assert response.status_code == 422
        assert load_work(seeded) == before


def test_chapter_location_moves_across_volumes(seeded: Path) -> None:
    client = _client(seeded)
    before_revision = load_work(seeded)["revision"]
    response = client.put(
        "/chapters/c1/location",
        json={"volumeId": "v2", "orderedSiblingIds": ["c7", "c1", "c8"]},
    )
    assert response.status_code == 200
    assert response.json()["revision"] == before_revision + 1
    assert load_work(seeded)["revision"] == before_revision + 1
    chapters = load_work(seeded)["chapters"]
    v1 = [c for c in chapters if c["volumeId"] == "v1"]
    v2 = [c for c in chapters if c["volumeId"] == "v2"]
    assert [c["id"] for c in v1] == ["c2", "c3", "c4", "c5", "c6"]
    assert [c["position"] for c in v1] == list(range(5))
    assert [c["id"] for c in v2] == ["c7", "c1", "c8"]
    assert [c["position"] for c in v2] == [0, 1, 2]
    assert next(c for c in v2 if c["id"] == "c1")["volumeId"] == "v2"


def test_chapter_location_into_and_out_of_no_volume(seeded: Path) -> None:
    client = _client(seeded)
    created = client.post(
        "/chapters", json={"id": ULID_A, "volumeId": None, "position": 0, "title": "无卷章"}
    )
    assert created.status_code == 200
    into = client.put(
        "/chapters/c1/location",
        json={"volumeId": None, "orderedSiblingIds": ["c1", ULID_A]},
    )
    assert into.status_code == 200
    chapters = load_work(seeded)["chapters"]
    no_volume = [c for c in chapters if c["volumeId"] is None]
    assert [c["id"] for c in no_volume] == ["c1", ULID_A]
    assert [c["position"] for c in no_volume] == [0, 1]
    assert next(c for c in no_volume if c["id"] == "c1")["volumeId"] is None
    v1 = [c for c in chapters if c["volumeId"] == "v1"]
    assert [c["id"] for c in v1] == ["c2", "c3", "c4", "c5", "c6"]
    assert [c["position"] for c in v1] == list(range(5))

    out = client.put(
        "/chapters/c1/location",
        json={"volumeId": "v1", "orderedSiblingIds": ["c1", "c2", "c3", "c4", "c5", "c6"]},
    )
    assert out.status_code == 200
    chapters = load_work(seeded)["chapters"]
    no_volume = [c for c in chapters if c["volumeId"] is None]
    v1 = [c for c in chapters if c["volumeId"] == "v1"]
    assert [c["id"] for c in no_volume] == [ULID_A]
    assert [c["position"] for c in no_volume] == [0]
    assert [c["id"] for c in v1] == ["c1", "c2", "c3", "c4", "c5", "c6"]
    assert [c["position"] for c in v1] == list(range(6))
    assert next(c for c in v1 if c["id"] == "c1")["volumeId"] == "v1"


def test_chapter_location_missing_chapter_or_volume_is_404(seeded: Path) -> None:
    client = _client(seeded)
    before = load_work(seeded)
    snapshot = [(c["id"], c["position"], c["volumeId"]) for c in before["chapters"]]
    missing_chapter = client.put(
        "/chapters/nope/location",
        json={"volumeId": "v1", "orderedSiblingIds": ["nope"]},
    )
    assert missing_chapter.status_code == 404
    after_missing_chapter = load_work(seeded)
    assert after_missing_chapter == before
    missing_volume = client.put(
        "/chapters/c1/location",
        json={"volumeId": "nope", "orderedSiblingIds": ["c1"]},
    )
    assert missing_volume.status_code == 404
    after = load_work(seeded)
    assert after["revision"] == before["revision"]
    assert [(c["id"], c["position"], c["volumeId"]) for c in after["chapters"]] == snapshot


def test_chapter_add_writes_text_and_outline_in_one_post(seeded: Path) -> None:
    client = _client(seeded)
    before = load_work(seeded)["revision"]
    response = client.post("/chapters", json={"id": ULID_E, "volumeId": "v1", "position": 6,
        "title": "新章", "text": "正文", "outline": "章纲"})
    assert response.status_code == 200
    assert response.json() == {"revision": before + 1}
    created = _chapter(seeded, ULID_E)
    assert created["text"] == "正文" and created["outline"] == "章纲" and created["version"] == 0
    empty_id = "01ARZ3NDEKTSV4RRFFQ69G5FB0"
    assert client.post("/chapters", json={"id": empty_id, "volumeId": "v1", "position": 7, "title": "空"}).status_code == 200
    empty = _chapter(seeded, empty_id)
    assert empty["text"] == "" and empty["outline"] == ""
    before_work = load_work(seeded)
    bad = client.post("/chapters", json={"id": "01ARZ3NDEKTSV4RRFFQ69G5FB1", "volumeId": "v1", "position": 8, "title": "坏", "text": 1})
    assert bad.status_code == 422
    assert load_work(seeded) == before_work


def test_create_beat_inserts_and_shifts(seeded: Path) -> None:
    client = _client(seeded)
    assert client.post("/chapters/c4/beats", json={"id": ULID_B, "position": 0, "title": "已有一", "range": None}).status_code == 200
    assert client.post("/chapters/c4/beats", json={"id": ULID_C, "position": 1, "title": "已有二", "range": None}).status_code == 200
    before = _beats(seeded, "c4")
    response = client.post("/chapters/c4/beats", json={"id": ULID_A, "position": 1, "title": "中间", "range": None})
    assert response.status_code == 200, response.text
    beats = _beats(seeded, "c4")
    assert [beat["position"] for beat in beats] == list(range(len(beats)))
    assert [beat["id"] for beat in beats] == [before[0]["id"], ULID_A, before[1]["id"]]
    assert client.post("/chapters/c4/beats", json={"id": ULID_D, "position": len(beats), "title": "末尾"}).status_code == 200
    assert _beats(seeded, "c4")[-1]["id"] == ULID_D
    snapshot = load_work(seeded)
    for position, item_id in ((-1, "01ARZ3NDEKTSV4RRFFQ69G5FB2"), (99, "01ARZ3NDEKTSV4RRFFQ69G5FB3")):
        response = client.post("/chapters/c4/beats", json={"id": item_id, "position": position, "title": "越界"})
        assert response.status_code == 422
        assert load_work(seeded) == snapshot


def test_chapter_add_defaults_text_and_outline_to_empty_strings(seeded: Path) -> None:
    response = _client(seeded).post("/chapters", json={"id": ULID_E, "volumeId": "v1", "position": 6, "title": "无附加字段"})
    assert response.status_code == 200
    created = _chapter(seeded, ULID_E)
    assert created["text"] == ""
    assert created["outline"] == ""
    assert created["version"] == 0
