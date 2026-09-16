from copy import deepcopy
from pathlib import Path
from typing import Any

import pytest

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
    assert after["textRefs"] == [
        {**ref(), "toChapterId": NEW},
        {**ref(), "id": "r2", "fromBeatId": "b", "fromChapterId": NEW, "toBeatId": None},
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
    assert after["chapters"] == [{**chapter("d", 1), "text": "甲\n乙\n丙"}]
    assert after["beats"] == [
        beat("a", "d", 0, 0, 2),
        beat("u", "d", 1, None, None),
        beat("b", "d", 2, 2, 4),
        beat("dbeat", "d", 3, 4, 5),
    ]
    assert after["textRefs"] == [
        {**r, "fromChapterId": "d", "toChapterId": "d"} for r in saved["textRefs"]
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
