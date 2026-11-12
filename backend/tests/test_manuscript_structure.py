from collections.abc import Iterator
from contextlib import contextmanager
from copy import deepcopy
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.manuscript import DuplicateIdError
from backend.manuscript_structure import (
    capture_beat_structure,
    capture_chapter_structure,
    plan_beat_merge,
    plan_beat_split,
    plan_chapter_merge,
    plan_chapter_split,
    utf16_len,
)
from backend.plan import StructureRuleError
from backend.storage import NotFoundError, connect

NEW = "01ARZ3NDEKTSV4RRFFQ69G5FAV"
ROUTE_NEW = "01ARZ3NDEKTSV4RRFFQ69G5FAW"
OTHER_VOLUME_CHAPTER = "01ARZ3NDEKTSV4RRFFQ69G5FAX"
ROUTE_NEW_BEAT = "01ARZ3NDEKTSV4RRFFQ69G5FAY"
EXISTING_BEAT = "01ARZ3NDEKTSV4RRFFQ69G5FAZ"


def chapter(cid: str, pos: int, text: str = "甲\n乙\n") -> dict[str, Any]:
    return {
        "id": cid,
        "volumeId": "v",
        "position": pos,
        "title": cid,
        "text": text,
        "outline": "纲" + cid,
        "timePointId": "t",
    }


def beat(bid: str, cid: str, pos: int, start: int | None, end: int | None) -> dict[str, Any]:
    return {
        "id": bid,
        "chapterId": cid,
        "position": pos,
        "title": bid,
        "rangeStart": start,
        "rangeEnd": end,
        "color": "#123456",
        "tailFollowing": True,
    }


def ref() -> dict[str, Any]:
    return {
        "id": "r",
        "nodeId": "node",
        "position": 0,
        "fromChapterId": "c",
        "fromBeatId": "a",
        "toChapterId": "c",
        "toBeatId": "b",
        "timePointId": "t",
    }


def cs() -> dict[str, Any]:
    return {
        "volumeId": "v",
        "siblings": ["prev", "c", "next"],
        "chapters": [chapter("c", 1)],
        "beats": [beat("a", "c", 0, 0, 2), beat("u", "c", 1, None, None), beat("b", "c", 2, 2, 4)],
        "textRefs": [ref(), {**ref(), "id": "r2", "fromBeatId": "b", "toBeatId": None}],
    }


def bs() -> dict[str, Any]:
    return {
        "chapterId": "c",
        "beats": [beat("a", "c", 0, 0, 2), beat("b", "c", 1, 2, 4), beat("z", "c", 2, 6, 8)],
        "textRefs": [ref()],
    }


def _seed_split_route_case(seeded: Path) -> None:
    """Give the route one beat on each side and one reference spanning them.

    两段（作者 11-12 拆章重做：只拆在两段之间，~~一整段「甲乙丙丁戊己」拆在 3~~），拆在第二段段首 4。"""
    with connect(seeded) as conn:
        conn.execute("UPDATE chapter SET text='甲乙丙\n丁戊己' WHERE id='c1'")
        conn.execute("UPDATE beat SET range_start=0, range_end=2 WHERE id='b1'")
        conn.execute("UPDATE beat SET range_start=4, range_end=7 WHERE id='b2'")
        conn.execute(
            "UPDATE text_ref SET from_chapter_id='c1', from_beat_id='b1', "
            "to_chapter_id='c1', to_beat_id='b2' WHERE id='ref-n8-1'"
        )
        conn.commit()


def _seed_beat_split_route_case(seeded: Path) -> None:
    """Give one beat two paragraphs, two following beats, and refs on opposite ends."""
    with connect(seeded) as conn:
        conn.execute("UPDATE chapter SET text='甲乙\n丙丁\n戊己\n庚辛' WHERE id='c1'")
        conn.execute(
            "UPDATE beat SET position=0, range_start=0, range_end=6, tail_following=1 "
            "WHERE id='b1'"
        )
        conn.execute(
            "UPDATE beat SET position=1, range_start=6, range_end=9, tail_following=0 "
            "WHERE id='b2'"
        )
        conn.execute(
            "INSERT INTO beat(id, chapter_id, position, title, range_start, range_end, color, tail_following) "
            "VALUES('beat-third', 'c1', 2, '第三拍', 9, 11, '#abcdef', 1)"
        )
        conn.execute(
            "UPDATE text_ref SET from_chapter_id='c1', from_beat_id='b2', "
            "to_chapter_id='c1', to_beat_id='b1' WHERE id='ref-n8-1'"
        )
        conn.execute(
            "INSERT INTO beat(id, chapter_id, position, title, range_start, range_end, color, tail_following) "
            "VALUES(?, 'c2', 1, '已有拍', 13, 15, '#abcdef', 1)",
            (EXISTING_BEAT,),
        )
        conn.execute(
            "UPDATE text_ref SET from_chapter_id='c1', from_beat_id='b1', "
            "to_chapter_id='c1', to_beat_id='b2' WHERE id='ref-n1-1'"
        )
        conn.commit()


def _get_work(client: TestClient) -> dict[str, Any]:
    response = client.get("/work")
    assert response.status_code == 200
    return response.json()


def _structure_from_work(work: dict[str, Any], chapter_ids: list[str]) -> dict[str, Any]:
    chosen = [chapter for chapter in work["chapters"] if chapter["id"] in chapter_ids]
    chosen.sort(key=lambda chapter: chapter["position"])
    volume_id = chosen[0]["volumeId"]
    ranks = {chapter["id"]: index for index, chapter in enumerate(chosen)}
    beats = [
        {
            "id": beat["id"],
            "chapterId": chapter["id"],
            "position": beat["position"],
            "title": beat["title"],
            "rangeStart": None if beat["range"] is None else beat["range"]["start"],
            "rangeEnd": None if beat["range"] is None else beat["range"]["end"],
            "color": beat["color"],
            "tailFollowing": beat["tailFollowing"],
        }
        for chapter in chosen
        for beat in chapter["beats"]
    ]
    beats.sort(key=lambda beat: (ranks[beat["chapterId"]], beat["position"]))
    refs = [
        {
            "id": ref["id"],
            "nodeId": node["id"],
            "position": ref["position"],
            "fromChapterId": ref["from"]["chapterId"],
            "fromBeatId": ref["from"].get("beatId"),
            "toChapterId": ref["to"]["chapterId"],
            "toBeatId": ref["to"].get("beatId"),
            "timePointId": ref.get("timePointId"),
        }
        for node in work["nodes"]
        for ref in node["textRefs"]
        if ref["from"]["chapterId"] in chapter_ids or ref["to"]["chapterId"] in chapter_ids
    ]
    refs.sort(key=lambda ref: ref["id"])
    return {
        "volumeId": volume_id,
        "siblings": [
            chapter["id"]
            for chapter in work["chapters"]
            if chapter["volumeId"] == volume_id
        ],
        "chapters": [
            {
                "id": chapter["id"],
                "volumeId": chapter["volumeId"],
                "position": chapter["position"],
                "title": chapter["title"],
                "text": chapter["text"],
                "outline": chapter["outline"],
                "timePointId": chapter["timePointId"],
            }
            for chapter in chosen
        ],
        "beats": beats,
        "textRefs": refs,
    }


def _post_split(client: TestClient, **body: Any) -> Any:
    payload = {"newChapterId": ROUTE_NEW, "offset": 4, "newTitle": "分章"}
    payload.update(body)
    return client.post("/chapters/c1/split", json=payload)


def _seed_merge_route_case(seeded: Path) -> None:
    with connect(seeded) as conn:
        conn.execute("UPDATE chapter SET text='甲𠀀乙', version=4 WHERE id='c1'")
        conn.execute("UPDATE chapter SET text='丙丁', version=7 WHERE id='c2'")
        conn.execute("UPDATE beat SET range_start=0, range_end=3 WHERE id='b1'")
        conn.execute("UPDATE beat SET range_start=0, range_end=2 WHERE id='b3'")
        conn.execute(
            "UPDATE text_ref SET from_chapter_id='c2', from_beat_id='b3', "
            "to_chapter_id='c2', to_beat_id='b3' WHERE id='ref-n7-1'"
        )
        conn.commit()


def _post_merge(client: TestClient, **body: Any) -> Any:
    payload = {"chapterIds": ["c1", "c2"], "keepChapterId": "c2"}
    payload.update(body)
    return client.post("/chapters/merge", json=payload)


def _post_beat_split(client: TestClient, beat_id: str = "b1", **body: Any) -> Any:
    payload = {"newBeatId": ROUTE_NEW_BEAT, "offset": 3, "newTitle": "后半拍"}
    payload.update(body)
    return client.post(f"/beats/{beat_id}/split", json=payload)


def _seed_beat_merge_route_case(seeded: Path) -> None:
    with connect(seeded) as conn:
        conn.execute("UPDATE chapter SET text='甲乙丙丁戊己', version=6 WHERE id='c1'")
        conn.execute("UPDATE chapter SET version=9 WHERE id='c2'")
        conn.execute("UPDATE beat SET position=0, range_start=0, range_end=2, title='第一拍', color='#111111', tail_following=0 WHERE id='b1'")
        conn.execute("UPDATE beat SET position=1, range_start=2, range_end=4, title='第二拍', color='#222222', tail_following=1 WHERE id='b2'")
        conn.execute("UPDATE beat SET chapter_id='c1', position=2, range_start=4, range_end=6 WHERE id='b3'")
        conn.execute(
            "UPDATE text_ref SET from_chapter_id='c1', from_beat_id='b1', to_chapter_id='c1', to_beat_id='b2' WHERE id='ref-n1-1'"
        )
        conn.execute(
            "UPDATE text_ref SET from_chapter_id='c1', from_beat_id='b2', to_chapter_id='c1', to_beat_id='b2' WHERE id='ref-n8-1'"
        )
        conn.commit()


def _post_beat_merge(client: TestClient, **body: Any) -> Any:
    payload = {"beatIds": ["b1", "b2"], "keepBeatId": "b2"}
    payload.update(body)
    return client.post("/beats/merge", json=payload)


def test_chapter_split_route_writes_plan(seeded: Path) -> None:
    _seed_split_route_case(seeded)
    client = TestClient(create_app(seeded))
    before = _get_work(client)

    response = _post_split(client)

    assert response.status_code == 200
    body = response.json()
    actual = _get_work(client)
    assert body["after"] == _structure_from_work(actual, ["c1", ROUTE_NEW])
    after_chapters = {chapter["id"]: chapter for chapter in body["after"]["chapters"]}
    after_beats = {beat["id"]: beat for beat in body["after"]["beats"]}
    after_refs = {ref["id"]: ref for ref in body["after"]["textRefs"]}
    assert after_chapters["c1"]["text"] == "甲乙丙\n"
    assert after_chapters[ROUTE_NEW]["text"] == "丁戊己"
    assert after_beats["b2"]["chapterId"] == ROUTE_NEW
    assert (after_beats["b2"]["rangeStart"], after_beats["b2"]["rangeEnd"]) == (0, 3)
    assert after_refs["ref-n8-1"]["fromChapterId"] == "c1"
    assert after_refs["ref-n8-1"]["toChapterId"] == ROUTE_NEW
    assert body["revision"] == before["revision"] + 1 == actual["revision"]
    versions = {chapter["id"]: chapter["version"] for chapter in actual["chapters"]}
    # These versions come from the GET /work response, not the structure response.
    assert versions["c1"] == next(c["version"] for c in before["chapters"] if c["id"] == "c1") + 1
    assert versions[ROUTE_NEW] == 0


def test_beat_split_route_writes_plan(seeded: Path) -> None:
    _seed_beat_split_route_case(seeded)
    client = TestClient(create_app(seeded))
    before = _get_work(client)
    before_chapter = next(chapter for chapter in before["chapters"] if chapter["id"] == "c1")

    response = _post_beat_split(client)

    assert response.status_code == 200
    body = response.json()
    actual = _get_work(client)
    assert body["after"] == {
        "chapterId": "c1",
        "beats": [
            {
                "id": "b1",
                "chapterId": "c1",
                "position": 0,
                "title": "夜试",
                "rangeStart": 0,
                "rangeEnd": 3,
                "color": "#5b8def",
                "tailFollowing": False,
            },
            {
                "id": ROUTE_NEW_BEAT,
                "chapterId": "c1",
                "position": 1,
                "title": "后半拍",
                "rangeStart": 3,
                "rangeEnd": 6,
                "color": "#5b8def",
                "tailFollowing": True,
            },
            {
                "id": "b2",
                "chapterId": "c1",
                "position": 2,
                "title": "名册",
                "rangeStart": 6,
                "rangeEnd": 9,
                "color": "#3cb371",
                "tailFollowing": False,
            },
            {
                "id": "beat-third",
                "chapterId": "c1",
                "position": 3,
                "title": "第三拍",
                "rangeStart": 9,
                "rangeEnd": 11,
                "color": "#abcdef",
                "tailFollowing": True,
            },
        ],
        "textRefs": [
            {
                "id": "ref-n1-1",
                "nodeId": "n1",
                "position": 0,
                "fromChapterId": "c1",
                "fromBeatId": "b1",
                "toChapterId": "c1",
                "toBeatId": "b2",
                "timePointId": None,
            },
            {
                "id": "ref-n8-1",
                "nodeId": "n8",
                "position": 0,
                "fromChapterId": "c1",
                "fromBeatId": "b2",
                "toChapterId": "c1",
                "toBeatId": ROUTE_NEW_BEAT,
                "timePointId": "t1",
            },
        ],
    }
    chapter = next(item for item in actual["chapters"] if item["id"] == "c1")
    expected_beats = [
        {
            "id": beat["id"],
            "chapterId": "c1",
            "position": beat["position"],
            "title": beat["title"],
            "rangeStart": None if beat["range"] is None else beat["range"]["start"],
            "rangeEnd": None if beat["range"] is None else beat["range"]["end"],
            "color": beat["color"],
            "tailFollowing": beat["tailFollowing"],
        }
        for beat in chapter["beats"]
    ]
    expected_refs = [
        {
            "id": ref["id"],
            "nodeId": node["id"],
            "position": ref["position"],
            "fromChapterId": ref["from"]["chapterId"],
            "fromBeatId": ref["from"].get("beatId"),
            "toChapterId": ref["to"]["chapterId"],
            "toBeatId": ref["to"].get("beatId"),
            "timePointId": ref.get("timePointId"),
        }
        for node in actual["nodes"]
        for ref in node["textRefs"]
        if ref["from"].get("beatId") in {item["id"] for item in expected_beats}
        or ref["to"].get("beatId") in {item["id"] for item in expected_beats}
    ]
    expected_refs.sort(key=lambda item: item["id"])
    assert body["after"] == {"chapterId": "c1", "beats": expected_beats, "textRefs": expected_refs}
    assert body["revision"] == before["revision"] + 1 == actual["revision"]
    after_chapter = next(chapter for chapter in actual["chapters"] if chapter["id"] == "c1")
    assert after_chapter["text"] == before_chapter["text"]
    assert after_chapter["version"] == before_chapter["version"]


def test_beat_split_rejects_not_paragraph_start(seeded: Path) -> None:
    _seed_beat_split_route_case(seeded)
    client = TestClient(create_app(seeded))
    before = _get_work(client)
    response = _post_beat_split(client, offset=2)
    assert response.status_code == 422
    assert response.json()["detail"] == "not_paragraph_start"
    assert _get_work(client) == before


def test_beat_split_rejects_no_range(seeded: Path) -> None:
    _seed_beat_split_route_case(seeded)
    with connect(seeded) as conn:
        conn.execute("UPDATE beat SET range_start=NULL, range_end=NULL WHERE id='b1'")
        conn.commit()
    client = TestClient(create_app(seeded))
    before = _get_work(client)
    response = _post_beat_split(client)
    assert response.status_code == 422
    assert response.json()["detail"] == "no_range"
    assert _get_work(client) == before


def test_beat_split_duplicate_new_id(seeded: Path) -> None:
    _seed_beat_split_route_case(seeded)
    client = TestClient(create_app(seeded))
    before = _get_work(client)
    response = _post_beat_split(client, newBeatId=EXISTING_BEAT)
    assert response.status_code == 409
    assert response.json()["error"] == "duplicate_id"
    assert _get_work(client) == before


def test_beat_split_unknown_beat(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    response = _post_beat_split(client, beat_id="missing")
    assert response.status_code == 404
    assert response.json()["error"] == "not_found"


def test_beat_split_body_is_strict(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    response = _post_beat_split(client, unexpected=True)
    assert response.status_code == 422
    assert response.json()["error"] == "invalid_request"


def test_beat_merge_route_writes_plan(seeded: Path) -> None:
    _seed_beat_merge_route_case(seeded)
    client = TestClient(create_app(seeded))
    before = _get_work(client)
    before_chapter = next(chapter for chapter in before["chapters"] if chapter["id"] == "c1")
    before_beats = {beat["id"]: beat for beat in before_chapter["beats"]}
    response = _post_beat_merge(client)

    assert response.status_code == 200
    body = response.json()
    actual = _get_work(client)
    actual_chapter = next(chapter for chapter in actual["chapters"] if chapter["id"] == "c1")
    actual_beats = {beat["id"]: beat for beat in actual_chapter["beats"]}
    actual_refs = {ref["id"]: ref for node in actual["nodes"] for ref in node["textRefs"]}
    assert actual_beats["b2"]["range"] == {
        "start": before_beats["b1"]["range"]["start"],
        "end": before_beats["b2"]["range"]["end"],
    }
    assert actual_beats["b2"]["title"] == before_beats["b2"]["title"]
    assert actual_beats["b2"]["color"] == before_beats["b2"]["color"]
    assert actual_beats["b2"]["tailFollowing"] == before_beats["b2"]["tailFollowing"]
    assert "b1" not in actual_beats
    assert actual_beats["b2"]["position"] == before_beats["b1"]["position"]
    assert actual_beats["b3"]["position"] == before_beats["b1"]["position"] + 1
    assert actual_refs["ref-n1-1"]["from"]["beatId"] == "b2"
    assert actual_refs["ref-n8-1"]["to"]["beatId"] == "b2"
    assert actual_chapter["text"] == before_chapter["text"]
    assert actual_chapter["version"] == before_chapter["version"]
    assert actual["revision"] == before["revision"] + 1
    assert body["revision"] == actual["revision"]
    assert body["after"] == {
        "chapterId": "c1",
        "beats": [
            {
                "id": "b2",
                "chapterId": "c1",
                "position": 0,
                "title": before_beats["b2"]["title"],
                "rangeStart": before_beats["b1"]["range"]["start"],
                "rangeEnd": before_beats["b2"]["range"]["end"],
                "color": before_beats["b2"]["color"],
                "tailFollowing": before_beats["b2"]["tailFollowing"],
            },
            {
                "id": "b3",
                "chapterId": "c1",
                "position": 1,
                "title": actual_beats["b3"]["title"],
                "rangeStart": actual_beats["b3"]["range"]["start"],
                "rangeEnd": actual_beats["b3"]["range"]["end"],
                "color": actual_beats["b3"]["color"],
                "tailFollowing": actual_beats["b3"]["tailFollowing"],
            },
        ],
        "textRefs": body["after"]["textRefs"],
    }
    with connect(seeded) as conn:
        assert body["after"] == capture_beat_structure(conn, "c1", ["b2"])


def test_beat_merge_moves_to_end_refs(seeded: Path) -> None:
    _seed_beat_merge_route_case(seeded)
    with connect(seeded) as conn:
        conn.execute(
            "UPDATE text_ref SET from_chapter_id='c1', from_beat_id=NULL, "
            "to_chapter_id='c1', to_beat_id='b1' WHERE id='ref-n8-1'"
        )
        conn.commit()
    client = TestClient(create_app(seeded))
    response = _post_beat_merge(client)
    assert response.status_code == 200, response.json()
    work = _get_work(client)
    ref = next(ref for node in work["nodes"] for ref in node["textRefs"] if ref["id"] == "ref-n8-1")
    assert ref["to"]["beatId"] == "b2"
    assert ref["from"]["beatId"] is None


@pytest.mark.parametrize(
    ("body", "reason"),
    [
        ({"beatIds": ["b1", "b3"], "keepBeatId": "b1"}, "not_adjacent_in_order"),
        ({"beatIds": ["b2", "b1"], "keepBeatId": "b2"}, "not_adjacent_in_order"),
        ({"beatIds": ["b1", "b2"]}, "missing_range"),
        ({"beatIds": ["b1", "b2"]}, "range_overlap"),
        ({"beatIds": ["b1", "b2"], "keepBeatId": "b3"}, "keep_not_in_group"),
        ({"beatIds": ["b1"]}, "too_few"),
        ({"beatIds": []}, "too_few"),
        ({"beatIds": ["b1", "b1"]}, "duplicate_ids"),
        ({"beatIds": ["b1", "b3"], "keepBeatId": "b1"}, "not_same_chapter"),
    ],
)
def test_beat_merge_rejects_rule(seeded: Path, body: dict[str, Any], reason: str) -> None:
    _seed_beat_merge_route_case(seeded)
    with connect(seeded) as conn:
        if reason == "missing_range":
            conn.execute("UPDATE beat SET range_start=NULL, range_end=NULL WHERE id='b2'")
        elif reason == "range_overlap":
            conn.execute("UPDATE beat SET range_start=3, range_end=5 WHERE id='b3'")
        elif reason == "not_same_chapter":

            conn.execute("UPDATE beat SET chapter_id='c2' WHERE id='b3'")
        conn.commit()
    client = TestClient(create_app(seeded))
    before = _get_work(client)
    response = _post_beat_merge(client, **body)
    assert response.status_code == 422
    assert response.json()["detail"] == reason
    assert _get_work(client) == before


def test_beat_merge_unknown_beat(seeded: Path) -> None:
    _seed_beat_merge_route_case(seeded)
    client = TestClient(create_app(seeded))
    before = _get_work(client)
    response = client.post("/beats/merge", json={"beatIds": ["missing", "b2"], "keepBeatId": "b2"})
    assert response.status_code == 404
    assert response.json()["error"] == "not_found"
    assert _get_work(client) == before


def test_beat_merge_body_is_strict(seeded: Path) -> None:
    _seed_beat_merge_route_case(seeded)
    response = _post_beat_merge(TestClient(create_app(seeded)), unexpected=True)
    assert response.status_code == 422
    assert response.json()["error"] == "invalid_request"


def test_beat_merge_transaction_rolls_back(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import backend.plan as plan_module

    _seed_beat_merge_route_case(seeded)
    original_write_package = plan_module._write_package

    class FailingReferenceWrite:
        def __init__(self, conn: Any) -> None:
            self.conn = conn

        def execute(self, *args: Any, **kwargs: Any) -> Any:
            return self.conn.execute(*args, **kwargs)

        def executemany(self, sql: str, values: Any) -> Any:
            if sql.startswith("UPDATE text_ref SET"):
                raise RuntimeError("reference write failed")
            return self.conn.executemany(sql, values)

    @contextmanager
    def fail_reference_write(package: str | Path) -> Iterator[FailingReferenceWrite]:
        with original_write_package(package) as conn:
            yield FailingReferenceWrite(conn)

    monkeypatch.setattr(plan_module, "_write_package", fail_reference_write)
    client = TestClient(create_app(seeded), raise_server_exceptions=False)
    before = _get_work(client)
    response = _post_beat_merge(client)
    assert response.status_code == 500
    after = _get_work(client)
    assert after["revision"] == before["revision"]
    chapter_after = next(chapter for chapter in after["chapters"] if chapter["id"] == "c1")
    assert {beat["id"] for beat in chapter_after["beats"]} >= {"b1", "b2"}
    assert next(beat for beat in chapter_after["beats"] if beat["id"] == "b2")["range"] == {"start": 2, "end": 4}


def test_beat_merge_write_mismatch_is_500(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import backend.manuscript_structure as structure_module

    _seed_beat_merge_route_case(seeded)
    original_capture = structure_module.capture_beat_structure
    calls = 0

    def mismatched_capture(conn: Any, chapter_id: str, beat_ids: list[str]) -> dict[str, Any]:
        nonlocal calls
        calls += 1
        captured = original_capture(conn, chapter_id, beat_ids)
        if calls == 2:
            captured["beats"][0]["title"] += "错"
        return captured

    monkeypatch.setattr(structure_module, "capture_beat_structure", mismatched_capture)
    client = TestClient(create_app(seeded), raise_server_exceptions=False)
    before = _get_work(client)
    response = _post_beat_merge(client)
    assert response.status_code == 500
    assert calls == 2
    assert _get_work(client) == before


def test_beat_split_transaction_rolls_back(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import backend.plan as plan_module

    _seed_beat_split_route_case(seeded)
    original_write_package = plan_module._write_package

    class FailingReferenceWrite:
        def __init__(self, conn: Any) -> None:
            self.conn = conn

        def execute(self, *args: Any, **kwargs: Any) -> Any:
            return self.conn.execute(*args, **kwargs)

        def executemany(self, sql: str, values: Any) -> Any:
            if sql.startswith("UPDATE text_ref SET"):
                raise RuntimeError("reference write failed")
            return self.conn.executemany(sql, values)

    @contextmanager
    def fail_reference_write(package: str | Path) -> Iterator[FailingReferenceWrite]:
        with original_write_package(package) as conn:
            yield FailingReferenceWrite(conn)

    monkeypatch.setattr(plan_module, "_write_package", fail_reference_write)
    client = TestClient(create_app(seeded), raise_server_exceptions=False)
    before = _get_work(client)
    response = _post_beat_split(client)
    assert response.status_code == 500
    assert _get_work(client) == before


def test_beat_split_write_mismatch_is_500(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import backend.manuscript_structure as structure_module

    _seed_beat_split_route_case(seeded)
    original_capture = structure_module.capture_beat_structure
    calls = 0

    def mismatched_capture(conn: Any, chapter_id: str, beat_ids: list[str]) -> dict[str, Any]:
        nonlocal calls
        calls += 1
        captured = original_capture(conn, chapter_id, beat_ids)
        if calls == 2:
            captured["beats"][0]["title"] += "错"
        return captured

    monkeypatch.setattr(structure_module, "capture_beat_structure", mismatched_capture)
    client = TestClient(create_app(seeded), raise_server_exceptions=False)
    before = _get_work(client)
    response = _post_beat_split(client)
    assert response.status_code == 500
    assert calls == 2
    assert _get_work(client) == before


def test_chapter_split_rejects_beat_crossing_offset(seeded: Path) -> None:
    _seed_split_route_case(seeded)
    with connect(seeded) as conn:
        # 跨过拆分点 4（不带 newBeatId，同 AI 提议那一路）：照旧不收。
        conn.execute("UPDATE beat SET range_end=5 WHERE id='b1'")
        conn.commit()
    client = TestClient(create_app(seeded))
    before = _get_work(client)

    response = _post_split(client)

    assert response.status_code == 422
    assert response.json()["detail"] == "beat_crosses_offset"
    assert _get_work(client) == before


def test_chapter_split_duplicate_new_id(seeded: Path) -> None:
    _seed_split_route_case(seeded)
    with connect(seeded) as conn:
        conn.execute(
            "INSERT INTO chapter(id, volume_id, position, title, text, outline, version) "
            "VALUES(?, 'v2', 99, '别卷已有章', '', '', 0)",
            (OTHER_VOLUME_CHAPTER,),
        )
        conn.commit()
    client = TestClient(create_app(seeded))
    before = _get_work(client)

    response = _post_split(client, newChapterId=OTHER_VOLUME_CHAPTER)

    assert response.status_code == 409
    assert response.json()["error"] == "duplicate_id"
    assert _get_work(client) == before


def test_chapter_split_unknown_chapter(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    response = client.post(
        "/chapters/missing/split",
        json={"newChapterId": ROUTE_NEW, "offset": 3, "newTitle": "分章"},
    )
    assert response.status_code == 404
    assert response.json()["error"] == "not_found"


def test_chapter_split_body_is_strict(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    response = _post_split(client, unexpected=True)
    assert response.status_code == 422
    assert response.json()["error"] == "invalid_request"


def test_chapter_merge_route_writes_plan(seeded: Path) -> None:
    _seed_merge_route_case(seeded)
    client = TestClient(create_app(seeded))
    before = _get_work(client)
    c1 = next(chapter for chapter in before["chapters"] if chapter["id"] == "c1")
    c2 = next(chapter for chapter in before["chapters"] if chapter["id"] == "c2")
    response = _post_merge(client)

    assert response.status_code == 200
    body = response.json()
    actual = _get_work(client)
    after_chapters = {chapter["id"]: chapter for chapter in actual["chapters"]}
    # c1 不以换行结尾：两章之间补一个换行（EXP-BATCH4 P3）。~~c1 + c2 直接拼~~：c1 最后一段和 c2 第一段粘成一段。
    assert after_chapters["c2"]["text"] == c1["text"] + "\n" + c2["text"]
    assert after_chapters["c2"]["version"] == c2["version"] + 1
    assert "c1" not in after_chapters
    beats = [
        (chapter["id"], beat)
        for chapter in actual["chapters"]
        for beat in chapter["beats"]
        if beat["id"] in {"b1", "b2", "b3"}
    ]
    assert [(chapter_id, beat["id"], beat["position"], beat.get("range")) for chapter_id, beat in beats] == [
        ("c2", "b1", 0, {"start": 0, "end": 3}),
        ("c2", "b2", 1, None),
        ("c2", "b3", 2, {"start": utf16_len(c1["text"]) + 1, "end": utf16_len(c1["text"]) + 1 + 2}),
    ]
    references = {ref["id"]: ref for node in actual["nodes"] for ref in node["textRefs"]}
    assert references["ref-n7-1"]["from"]["chapterId"] == "c2"
    assert references["ref-n7-1"]["to"]["chapterId"] == "c2"
    assert [chapter["id"] for chapter in actual["chapters"][:3]] == ["c2", "c3", "c4"]
    assert actual["revision"] == before["revision"] + 1
    assert body["revision"] == actual["revision"]
    assert body["after"] == _structure_from_work(actual, ["c2"])


@pytest.mark.parametrize(
    ("body", "reason"),
    [
        ({"chapterIds": ["c1", "c3"]}, "not_adjacent_in_order"),
        ({"chapterIds": ["c2", "c1"]}, "not_adjacent_in_order"),
        ({"chapterIds": ["c1", "c2"], "keepChapterId": "c3"}, "keep_not_in_group"),
        ({"chapterIds": ["c1"]}, "too_few"),
        ({"chapterIds": ["c1", "c1"]}, "duplicate_ids"),
        ({"chapterIds": ["c1", "c7"]}, "not_same_group"),
    ],
)
def test_chapter_merge_rejects_rule(seeded: Path, body: dict[str, Any], reason: str) -> None:
    _seed_merge_route_case(seeded)
    client = TestClient(create_app(seeded))
    before = _get_work(client)
    payload = {"chapterIds": ["c1", "c2"], "keepChapterId": "c2"}
    payload.update(body)
    response = client.post("/chapters/merge", json=payload)
    assert response.status_code == 422
    assert response.json()["detail"] == reason
    assert _get_work(client) == before


def test_chapter_merge_unknown_chapter(seeded: Path) -> None:
    _seed_merge_route_case(seeded)
    client = TestClient(create_app(seeded))
    before = _get_work(client)
    response = client.post("/chapters/merge", json={"chapterIds": ["c1", "missing"], "keepChapterId": "c1"})
    assert response.status_code == 404
    assert response.json()["error"] == "not_found"
    assert _get_work(client) == before


def test_chapter_merge_body_is_strict(seeded: Path) -> None:
    response = _post_merge(TestClient(create_app(seeded)), unexpected=True)
    assert response.status_code == 422
    assert response.json()["error"] == "invalid_request"


def test_chapter_merge_transaction_rolls_back(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import backend.plan as plan_module

    _seed_merge_route_case(seeded)
    original_write_package = plan_module._write_package

    class FailingReferenceWrite:
        def __init__(self, conn: Any) -> None:
            self.conn = conn

        def execute(self, *args: Any, **kwargs: Any) -> Any:
            return self.conn.execute(*args, **kwargs)

        def executemany(self, sql: str, values: Any) -> Any:
            if sql.startswith("UPDATE text_ref SET"):
                raise RuntimeError("reference write failed")
            return self.conn.executemany(sql, values)

    @contextmanager
    def fail_reference_write(package: str | Path) -> Iterator[FailingReferenceWrite]:
        with original_write_package(package) as conn:
            yield FailingReferenceWrite(conn)

    monkeypatch.setattr(plan_module, "_write_package", fail_reference_write)
    client = TestClient(create_app(seeded), raise_server_exceptions=False)
    before = _get_work(client)
    response = _post_merge(client)
    assert response.status_code == 500
    after = _get_work(client)
    assert after["revision"] == before["revision"]
    assert any(chapter["id"] == "c1" for chapter in after["chapters"])
    assert next(chapter["text"] for chapter in after["chapters"] if chapter["id"] == "c2") == "丙丁"


def test_chapter_merge_write_mismatch_is_500(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import backend.manuscript_structure as structure_module

    _seed_merge_route_case(seeded)
    original_capture = structure_module.capture_chapter_structure
    calls = 0

    def mismatched_capture(conn: Any, chapter_ids: list[str]) -> dict[str, Any]:
        nonlocal calls
        calls += 1
        captured = original_capture(conn, chapter_ids)
        if calls == 2:
            captured["chapters"][0]["text"] += "错"
        return captured

    monkeypatch.setattr(structure_module, "capture_chapter_structure", mismatched_capture)
    client = TestClient(create_app(seeded), raise_server_exceptions=False)
    before = _get_work(client)
    response = _post_merge(client)
    assert response.status_code == 500
    assert calls == 2
    assert _get_work(client) == before


def test_split_transaction_rolls_back(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import backend.plan as plan_module

    _seed_split_route_case(seeded)
    original_write_package = plan_module._write_package

    class FailingReferenceWrite:
        def __init__(self, conn: Any) -> None:
            self.conn = conn

        def execute(self, *args: Any, **kwargs: Any) -> Any:
            return self.conn.execute(*args, **kwargs)

        def executemany(self, sql: str, values: Any) -> Any:
            if sql.startswith("UPDATE text_ref SET"):
                raise RuntimeError("reference write failed")
            return self.conn.executemany(sql, values)

    @contextmanager
    def fail_reference_write(package: str | Path) -> Iterator[FailingReferenceWrite]:
        with original_write_package(package) as conn:
            yield FailingReferenceWrite(conn)

    monkeypatch.setattr(plan_module, "_write_package", fail_reference_write)
    client = TestClient(create_app(seeded), raise_server_exceptions=False)
    before = _get_work(client)

    response = _post_split(client)

    assert response.status_code == 500
    after = _get_work(client)
    assert after["revision"] == before["revision"]
    assert next(c["text"] for c in after["chapters"] if c["id"] == "c1") == "甲乙丙\n丁戊己"
    assert all(c["id"] != ROUTE_NEW for c in after["chapters"])


def test_chapter_split_write_mismatch_is_500(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    import backend.manuscript_structure as structure_module

    _seed_split_route_case(seeded)
    original_capture = structure_module.capture_chapter_structure
    calls = 0

    def mismatched_capture(conn: Any, chapter_ids: list[str]) -> dict[str, Any]:
        nonlocal calls
        calls += 1
        captured = original_capture(conn, chapter_ids)
        if calls == 2:
            captured["chapters"][0]["text"] += "错"
        return captured

    monkeypatch.setattr(structure_module, "capture_chapter_structure", mismatched_capture)
    client = TestClient(create_app(seeded), raise_server_exceptions=False)
    before = _get_work(client)

    response = _post_split(client)

    assert response.status_code == 500
    assert calls == 2
    assert _get_work(client) == before


def test_chapter_split_moves_text_beats_and_refs() -> None:
    before = cs()
    saved = deepcopy(before)
    after = plan_chapter_split(before, 2, NEW, " 第2章 新章 ")
    assert before == saved
    assert after["siblings"] == ["prev", "c", NEW, "next"]
    assert after["chapters"] == [
        {**chapter("c", 1), "text": "甲\n"},
        {**chapter("c", 2), "id": NEW, "text": "乙\n", "title": "新章", "outline": ""},
    ]
    assert after["beats"] == [
        beat("a", "c", 0, 0, 2),
        beat("u", "c", 1, None, None),
        beat("b", NEW, 0, 0, 2),
    ]
    # r2「从 b 到章尾」：章尾跟着去新章（EXP-BATCH3 单 10 · T4）。~~to 留在 (c, None)~~：头尾反了。
    assert after["textRefs"] == [
        {**ref(), "toChapterId": NEW},
        {**ref(), "id": "r2", "fromBeatId": "b", "fromChapterId": NEW, "toBeatId": None, "toChapterId": NEW},
    ]


def test_chapter_merge_shifts_beat_ranges_and_refs() -> None:
    before = cs()
    before["siblings"] = ["prev", "c", "d", "next"]
    before["chapters"].append(chapter("d", 2, "丙"))
    before["beats"].append(beat("dbeat", "d", 0, 0, 1))
    before["textRefs"][0]["toChapterId"] = "d"
    saved = deepcopy(before)
    after = plan_chapter_merge(before, ["c", "d"], "d")
    assert before == saved
    assert after["siblings"] == ["prev", "d", "next"]
    # c 本来以换行结尾，不多补；c 的章纲接在保留的 d 后面（EXP-BATCH4 P3）。
    assert after["chapters"] == [{**chapter("d", 1), "text": "甲\n乙\n丙", "outline": "纲d\n纲c"}]
    assert after["beats"] == [
        beat("a", "d", 0, 0, 2),
        beat("u", "d", 1, None, None),
        beat("b", "d", 2, 2, 4),
        beat("dbeat", "d", 3, 4, 5),
    ]
    # r2 到 c 章尾那一端：c 在这一组里不是结尾，锚到 c 最后一拍有范围的 b（EXP-BATCH3 单 10 · T4，合章那一面）。~~只换章 id~~：成了到合出来那一章的章尾。
    assert after["textRefs"] == [
        {**saved["textRefs"][0], "fromChapterId": "d", "toChapterId": "d"},
        {**saved["textRefs"][1], "fromChapterId": "d", "toChapterId": "d", "toBeatId": "b"},
    ]


def test_chapter_merge_requires_given_order() -> None:
    before = {
        "volumeId": "v",
        "siblings": ["a", "b"],
        "chapters": [chapter("a", 0), chapter("b", 1)],
        "beats": [],
        "textRefs": [],
    }
    with pytest.raises(StructureRuleError, match="^not_adjacent_in_order$"):
        plan_chapter_merge(before, ["b", "a"], "a")


def test_beat_merge_requires_given_order() -> None:
    with pytest.raises(StructureRuleError, match="^not_adjacent_in_order$"):
        plan_beat_merge(bs(), ["b", "a"], "a")


def test_beat_split_moves_to_end_refs() -> None:
    before = bs()
    before["beats"][0]["rangeEnd"] = 4
    before["beats"][1]["rangeStart"] = 4
    before["beats"][1]["rangeEnd"] = 6
    before["textRefs"][0]["toBeatId"] = "a"
    saved = deepcopy(before)
    after = plan_beat_split(before, "a", "甲\n乙\n丙\n丁\n", 2, NEW, " 新节拍 ")
    assert before == saved
    assert after["beats"] == [
        {**beat("a", "c", 0, 0, 2), "tailFollowing": False},
        {**beat(NEW, "c", 1, 2, 4), "title": "新节拍"},
        beat("b", "c", 2, 4, 6),
        beat("z", "c", 3, 6, 8),
    ]
    assert after["textRefs"] == [{**saved["textRefs"][0], "toBeatId": NEW}]


def test_beat_merge_preserves_keeper_and_rewrites_both_ends() -> None:
    before = bs()
    before["beats"][1]["tailFollowing"] = False
    saved = deepcopy(before)
    after = plan_beat_merge(before, ["a", "b"], "b")
    assert before == saved
    assert after["beats"] == [
        {**beat("b", "c", 0, 0, 4), "tailFollowing": False},
        beat("z", "c", 1, 6, 8),
    ]
    assert after["textRefs"] == [{**ref(), "fromBeatId": "b", "toBeatId": "b"}]


def test_offsets_use_utf16() -> None:
    assert utf16_len("𠀀\n乙") == 4
    before = cs()
    before["chapters"][0]["text"] = "𠀀\n乙"
    before["beats"] = []
    after = plan_chapter_split(before, 3, NEW, "新")
    assert [c["text"] for c in after["chapters"]] == ["𠀀\n", "乙"]
    after["beats"] = [beat("b", NEW, 0, 0, 1)]
    merged = plan_chapter_merge(after, ["c", NEW], "c")
    assert merged["beats"][0]["rangeStart"] == 3
    assert merged["beats"][0]["rangeEnd"] == 4
    before_b = {"chapterId": "c", "beats": [beat("a", "c", 0, 0, 4)], "textRefs": []}
    split = plan_beat_split(before_b, "a", "𠀀\n乙", 3, NEW, "新")
    assert [(b["rangeStart"], b["rangeEnd"]) for b in split["beats"]] == [(0, 3), (3, 4)]
    with pytest.raises(StructureRuleError, match="^offset_splits_surrogate$"):
        plan_chapter_split(before, 1, NEW, "新")
    with pytest.raises(StructureRuleError, match="^offset_splits_surrogate$"):
        plan_beat_split(before_b, "a", "𠀀\n乙", 1, NEW, "新")


@pytest.mark.parametrize(
    "reason",
    ["offset_out_of_range", "beat_crosses_offset", "title_blank", "title_unstable", "invalid_id"],
)
def test_chapter_split_rejects_named_rule(reason: str) -> None:
    before = cs()
    offset = 2
    title = "新"
    nid = NEW
    if reason == "offset_out_of_range":
        offset = 4
    if reason == "beat_crosses_offset":
        before["beats"][0]["rangeEnd"] = 3
        before["beats"][2]["rangeStart"] = 3
    if reason == "title_blank":
        title = "第2章"
    if reason == "title_unstable":
        title = "第2章 第3章 新"
    if reason == "invalid_id":
        nid = "bad"
    with pytest.raises(StructureRuleError, match=f"^{reason}$"):
        plan_chapter_split(before, offset, nid, title)


@pytest.mark.parametrize(
    "reason",
    ["no_range", "offset_out_of_range", "not_paragraph_start", "title_blank", "invalid_id"],
)
def test_beat_split_rejects_named_rule(reason: str) -> None:
    before = bs()
    before["beats"] = [beat("a", "c", 0, 0, 4)]
    offset = 2
    title = "新"
    nid = NEW
    if reason == "no_range":
        before["beats"][0].update(rangeStart=None, rangeEnd=None)
    if reason == "offset_out_of_range":
        offset = 4
    if reason == "not_paragraph_start":
        offset = 1
    if reason == "title_blank":
        title = " "
    if reason == "invalid_id":
        nid = "bad"
    with pytest.raises(StructureRuleError, match=f"^{reason}$"):
        plan_beat_split(before, "a", "甲\n乙\n", offset, nid, title)


@pytest.mark.parametrize("family", ["chapter", "beat"])
@pytest.mark.parametrize(
    "reason",
    ["too_few", "duplicate_ids", "keep_not_in_group", "not_adjacent_in_order", "different_parent"],
)
def test_merge_rejects_named_rule(family: str, reason: str) -> None:
    before: dict[str, Any] = (
        bs()
        if family == "beat"
        else {
            "volumeId": "v",
            "siblings": ["a", "b", "z"],
            "chapters": [chapter("a", 0), chapter("b", 1), chapter("z", 2)],
            "beats": [],
            "textRefs": [],
        }
    )
    ids = ["a", "b"]
    keep = "a"
    expected = reason
    if reason == "too_few":
        ids = ["a"]
    if reason == "duplicate_ids":
        ids = ["a", "a"]
    if reason == "keep_not_in_group":
        keep = "z"
    if reason == "not_adjacent_in_order":
        ids = ["a", "z"]
    if reason == "different_parent":
        before["beats" if family == "beat" else "chapters"][1][
            "chapterId" if family == "beat" else "volumeId"
        ] = "other"
        expected = "not_same_chapter" if family == "beat" else "not_same_group"
    with pytest.raises(StructureRuleError, match=f"^{expected}$"):
        if family == "beat":
            plan_beat_merge(before, ids, keep)
        else:
            plan_chapter_merge(before, ids, keep)


def test_beat_merge_rejects_overlap_outside_group() -> None:
    before = bs()
    before["beats"][0]["rangeEnd"] = 1
    before["beats"][1]["rangeStart"] = 3
    before["beats"][2].update(rangeStart=1, rangeEnd=2)
    with pytest.raises(StructureRuleError, match="^range_overlap$"):
        plan_beat_merge(before, ["a", "b"], "a")


def test_beat_merge_rejects_descending_ranges() -> None:
    before = bs()
    before["beats"][0].update(rangeStart=2, rangeEnd=4)
    before["beats"][1].update(rangeStart=0, rangeEnd=2)
    with pytest.raises(StructureRuleError, match="^ranges_not_ascending$"):
        plan_beat_merge(before, ["a", "b"], "a")


def test_beat_merge_rejects_missing_range() -> None:
    before = bs()
    before["beats"][0].update(rangeStart=None, rangeEnd=None)
    with pytest.raises(StructureRuleError, match="^missing_range$"):
        plan_beat_merge(before, ["a", "b"], "a")


def test_planners_reject_missing_entities_and_duplicate_new_ids() -> None:
    with pytest.raises(NotFoundError, match="no such chapter"):
        plan_chapter_merge(cs(), ["c", "missing"], "c")
    with pytest.raises(NotFoundError, match="no such beat"):
        plan_beat_merge(bs(), ["a", "missing"], "a")
    with pytest.raises(NotFoundError, match="no such beat"):
        plan_beat_split(bs(), "missing", "甲\n乙", 2, NEW, "新")
    before = cs()
    before["siblings"].append(NEW)
    with pytest.raises(DuplicateIdError):
        plan_chapter_split(before, 2, NEW, "新")
    before = bs()
    before["beats"][0]["rangeEnd"] = 4
    before["beats"][1].update(rangeStart=4, rangeEnd=6)
    before["beats"].append(beat(NEW, "c", 3, 8, 10))
    with pytest.raises(DuplicateIdError):
        plan_beat_split(before, "a", "甲\n乙", 2, NEW, "新")


def test_capture_structures_are_read_only_and_complete(seeded: Path) -> None:
    with connect(seeded) as conn:
        before = list(conn.iterdump())
        chapters = list(conn.execute("SELECT * FROM chapter ORDER BY position"))
        cid = chapters[0]["id"]
        structure = capture_chapter_structure(conn, [cid])
        assert structure["chapters"][0]["text"] == chapters[0]["text"]
        assert structure["siblings"] == [
            r[0]
            for r in conn.execute(
                "SELECT id FROM chapter WHERE volume_id IS ? ORDER BY position",
                (chapters[0]["volume_id"],),
            )
        ]
        assert (
            len(structure["beats"])
            == conn.execute("SELECT count(*) FROM beat WHERE chapter_id=?", (cid,)).fetchone()[0]
        )
        ids = [b["id"] for b in structure["beats"]]
        captured = capture_beat_structure(conn, cid, ids)
        assert captured["beats"] == structure["beats"]
        assert captured["textRefs"] == [
            {
                "id": r["id"],
                "nodeId": r["node_id"],
                "position": r["position"],
                "fromChapterId": r["from_chapter_id"],
                "fromBeatId": r["from_beat_id"],
                "toChapterId": r["to_chapter_id"],
                "toBeatId": r["to_beat_id"],
                "timePointId": r["time_point_id"],
            }
            for r in conn.execute("SELECT * FROM text_ref ORDER BY id")
            if r["from_beat_id"] in ids or r["to_beat_id"] in ids
        ]
        assert list(conn.iterdump()) == before
