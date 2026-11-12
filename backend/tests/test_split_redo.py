"""拆章 / 合章重做（作者 11-12「拆章的功能非常难用，不知所云」；单子 orders/order-split-merge-redesign.md，合同 contracts/structure-ops.json
`chapterSplit` / `chapterSplitIntoNext` / `authorMerge`）。都走真路由；布置书用直接写库（同 `test_structure_undo._merge_ready`）。

判据：独立成章跨节拍 → 节拍拆两段、各在各章、范围对；并入下一章 → 下一章开头是那一截、原有节拍偏移对、对应正文跟着走；最后一章并入下一章 → 409；
三种各撤销一次 → 回到原样（逐行比）。外加：只拆在两段之间、不带 newBeatId 照旧拦跨节拍（AI 提议那一路）、并入下一卷第一章、撤销前书被动过 / 两份对不上。
"""
from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.manuscript_structure import (
    CONTINUED_BEAT_SUFFIX,
    NO_NEXT_CHAPTER,
    utf16_len,
    utf16_slice,
)
from backend.storage import closed_after, connect

NEW_CHAPTER = "01J00000000000000000000000"
NEW_BEAT = "01J00000000000000000000001"
UNDO = "/chapters/structure-undo"
# c3（青绫纸）第三拍 b6「南市火光」是 [105, 242)；152 是它中间一段的段首（前一个字是换行）。段中间的两处：140 在 b6 里，260 不在哪一拍里
# （b6 之后那一段 [244, 293]）——拆节拍那一步自己也查段首，只拿 140 测，拿掉「只拆在两段之间」那一道照样绿。
INSIDE_B6 = 152
MID_PARAGRAPH_IN_A_BEAT = 140
MID_PARAGRAPH_OUTSIDE_BEATS = 260
C4_TEXT = "米铺的火是半夜烧起来的。\n\n火班到得很快。"
C4_BEAT_TEXT = "米铺的火是半夜烧起来的。"


def _tables(package: Path) -> dict[str, list[tuple[Any, ...]]]:
    """逐行比用：章（不含 version，另比）、节拍、对应正文，各按 id。"""
    with closed_after(connect(package)) as conn:
        return {
            "chapter": [tuple(row) for row in conn.execute(
                "SELECT id, volume_id, position, title, text, outline, time_point_id FROM chapter ORDER BY id")],
            "beat": [tuple(row) for row in conn.execute("SELECT * FROM beat ORDER BY id")],
            "text_ref": [tuple(row) for row in conn.execute("SELECT * FROM text_ref ORDER BY id")],
        }


def _versions(package: Path) -> dict[str, int]:
    with closed_after(connect(package)) as conn:
        return {str(row[0]): int(row[1]) for row in conn.execute("SELECT id, version FROM chapter")}


def _text(package: Path, chapter_id: str) -> str:
    with closed_after(connect(package)) as conn:
        return str(conn.execute("SELECT text FROM chapter WHERE id=?", (chapter_id,)).fetchone()[0])


def _beat(package: Path, beat_id: str) -> dict[str, Any]:
    with closed_after(connect(package)) as conn:
        return dict(conn.execute("SELECT * FROM beat WHERE id=?", (beat_id,)).fetchone())


def _ref(package: Path, ref_id: str) -> tuple[Any, ...]:
    with closed_after(connect(package)) as conn:
        return tuple(conn.execute(
            "SELECT from_chapter_id, from_beat_id, to_chapter_id, to_beat_id FROM text_ref WHERE id=?", (ref_id,)).fetchone())


def _write(package: Path, *statements: tuple[str, tuple[Any, ...]]) -> None:
    with closed_after(connect(package)) as conn:
        for sql, args in statements:
            conn.execute(sql, args)
        conn.commit()


def _ready(package: Path) -> None:
    """一条对应正文从 b5 连到 b6（「到这一拍」那一端要跟着 b6 的下半走）；c4 有两段正文和一拍（并入下一章时它要整体后移）。"""
    _write(
        package,
        ("UPDATE text_ref SET from_chapter_id='c3', from_beat_id='b5', to_chapter_id='c3', to_beat_id='b6' WHERE id='ref-n5-1'", ()),
        ("UPDATE chapter SET text=? WHERE id='c4'", (C4_TEXT,)),
        (("INSERT INTO beat(id, chapter_id, position, title, range_start, range_end, color, tail_following) "
          "VALUES('b7', 'c4', 0, '米铺', 0, ?, '#64748b', 0)"), (utf16_len(C4_BEAT_TEXT),)),
    )


def _split(client: TestClient, offset: int = INSIDE_B6, **extra: Any) -> Any:
    return client.post("/chapters/c3/split", json={"newChapterId": NEW_CHAPTER, "offset": offset, "newTitle": "南市", **extra})


def _into_next(client: TestClient, chapter_id: str = "c3", offset: int = INSIDE_B6, **extra: Any) -> Any:
    return client.post(f"/chapters/{chapter_id}/split-into-next", json={"offset": offset, **extra})


# ---------------------------------------------------------------------------- 独立成章


def test_a_split_inside_a_beat_cuts_the_beat_in_two_and_each_half_goes_with_its_own_paragraphs(seeded: Path) -> None:
    """判据 ①：上半留原名、范围到拆分点、tailFollowing 放下；下半「南市火光（续）」去新章、从 0 起、接着原来的颜色和 tailFollowing；两半盖的字
    和拆之前那一拍盖的一字不差；「到 b6」的对应正文跟着去下半。别的两拍不动。"""
    _ready(seeded)
    original = _text(seeded, "c3")
    b6 = _beat(seeded, "b6")
    untouched = {beat_id: _beat(seeded, beat_id) for beat_id in ("b4", "b5")}
    client = TestClient(create_app(seeded))

    response = _split(client, newBeatId=NEW_BEAT)

    assert response.status_code == 200, response.text
    upper, lower = _beat(seeded, "b6"), _beat(seeded, NEW_BEAT)
    assert (upper["chapter_id"], upper["title"], upper["range_start"], upper["range_end"], upper["tail_following"]) == (
        "c3", "南市火光", 105, INSIDE_B6, 0)
    assert (lower["chapter_id"], lower["position"], lower["title"], lower["range_start"], lower["range_end"]) == (
        NEW_CHAPTER, 0, f"南市火光{CONTINUED_BEAT_SUFFIX}", 0, b6["range_end"] - INSIDE_B6)
    assert (lower["color"], lower["tail_following"]) == (b6["color"], b6["tail_following"])
    left, right = _text(seeded, "c3"), _text(seeded, NEW_CHAPTER)
    assert (left, right) == (original[:INSIDE_B6], original[INSIDE_B6:])
    assert utf16_slice(left, 105, INSIDE_B6) + utf16_slice(right, 0, lower["range_end"]) == utf16_slice(original, 105, b6["range_end"])
    assert {beat_id: _beat(seeded, beat_id) for beat_id in ("b4", "b5")} == untouched
    assert _ref(seeded, "ref-n5-1") == ("c3", "b5", NEW_CHAPTER, NEW_BEAT)
    assert [beat["id"] for beat in response.json()["after"]["beats"]] == ["b4", "b5", "b6", NEW_BEAT]


def test_a_split_on_a_beat_boundary_uses_no_new_beat_even_when_one_is_offered(seeded: Path) -> None:
    """拆在节拍边上（b6 的起点 105）：没有哪一拍被拆，`newBeatId` 不用。"""
    client = TestClient(create_app(seeded))
    response = _split(client, offset=105, newBeatId=NEW_BEAT)
    assert response.status_code == 200, response.text
    assert NEW_BEAT not in {beat["id"] for beat in response.json()["after"]["beats"]}
    assert _beat(seeded, "b6")["chapter_id"] == NEW_CHAPTER


# ---------------------------------------------------------------------------- 并入下一章


def test_moving_the_tail_into_the_next_chapter_puts_it_at_the_start_and_shifts_what_was_there(seeded: Path) -> None:
    """判据 ②：c3 拆分点之后那一截到了 c4 开头（中间补一个换行，成两段），c4 原来那一拍整体后移、盖的还是原来那一句；b6 拆成两段，下半挪到 c4
    排在最前、tailFollowing 放下（c4 后面还有字）；对应正文：「到 b6」那一端跟着下半去 c4，「c3 章首到章尾」的章尾锚到挪过去的最后一拍，
    「c4 章首到章尾」的章首锚到 c4 原来的第一拍。章不增不减、不挪。"""
    _ready(seeded)
    original = _text(seeded, "c3")
    b6 = _beat(seeded, "b6")
    chapters_before = [row[:4] for row in _tables(seeded)["chapter"]]
    client = TestClient(create_app(seeded))

    response = _into_next(client, newBeatId=NEW_BEAT)

    assert response.status_code == 200, response.text
    tail = original[INSIDE_B6:]
    assert not tail.endswith("\n")
    assert _text(seeded, "c3") == original[:INSIDE_B6]
    moved_into = _text(seeded, "c4")
    assert moved_into == tail + "\n" + C4_TEXT
    lower, b7 = _beat(seeded, NEW_BEAT), _beat(seeded, "b7")
    assert (lower["chapter_id"], lower["position"], lower["range_start"], lower["range_end"], lower["tail_following"]) == (
        "c4", 0, 0, b6["range_end"] - INSIDE_B6, 0)
    assert utf16_slice(moved_into, 0, lower["range_end"]) == utf16_slice(original, INSIDE_B6, b6["range_end"])
    shift = utf16_len(tail) + 1
    assert (b7["chapter_id"], b7["position"], b7["range_start"], b7["range_end"]) == ("c4", 1, shift, shift + utf16_len(C4_BEAT_TEXT))
    assert utf16_slice(moved_into, b7["range_start"], b7["range_end"]) == C4_BEAT_TEXT
    assert (_beat(seeded, "b6")["range_end"], _beat(seeded, "b6")["chapter_id"]) == (INSIDE_B6, "c3")
    assert _ref(seeded, "ref-n5-1") == ("c3", "b5", "c4", NEW_BEAT)
    assert _ref(seeded, "ref-n3-1") == ("c3", None, "c4", NEW_BEAT)
    assert _ref(seeded, "ref-n4-1") == ("c4", "b7", "c4", None)
    assert _ref(seeded, "ref-n8-3") == ("c3", None, "c4", None)
    assert [row[:4] for row in _tables(seeded)["chapter"]] == chapters_before
    body = response.json()
    assert [row["id"] for row in body["before"]["chapters"]] == [row["id"] for row in body["after"]["chapters"]] == ["c3", "c4"]
    assert set(body["after"]) == {"chapters", "beats", "textRefs"}


def test_the_next_chapter_can_be_the_first_one_of_the_next_volume(seeded: Path) -> None:
    """卷一最后一章 c6 → 卷二第一章 c7（全书顺序）：两章各留在自己的卷、位置不变；挪过去那一截没有节拍，「c6 章首到章尾」照旧留在 c6。"""
    _write(seeded, ("UPDATE chapter SET text='甲段。\n乙段。' WHERE id='c6'", ()), ("UPDATE chapter SET text='丙段。' WHERE id='c7'", ()))
    client = TestClient(create_app(seeded))

    response = _into_next(client, "c6", offset=4)

    assert response.status_code == 200, response.text
    assert (_text(seeded, "c6"), _text(seeded, "c7")) == ("甲段。\n", "乙段。\n丙段。")
    after = {row["id"]: row for row in response.json()["after"]["chapters"]}
    assert (after["c6"]["volumeId"], after["c6"]["position"], after["c7"]["volumeId"], after["c7"]["position"]) == ("v1", 5, "v2", 0)
    assert _ref(seeded, "ref-n8-4") == ("c6", None, "c6", None)


def test_the_last_chapter_of_the_book_has_no_next_chapter_and_nothing_is_written(seeded: Path) -> None:
    """判据 ③：c8（卷二最后一章、全书最后一章）→ 409 `no_next_chapter`，detail 是上屏那一句（只有原因），书一笔不动。"""
    _write(seeded, ("UPDATE chapter SET text='甲段。\n乙段。' WHERE id='c8'", ()))
    tables = _tables(seeded)
    client = TestClient(create_app(seeded))

    response = _into_next(client, "c8", offset=4)

    assert (response.status_code, response.json()) == (409, {"error": "no_next_chapter", "detail": NO_NEXT_CHAPTER})
    assert NO_NEXT_CHAPTER == "已是全书最后一章，没有下一章。"
    assert _tables(seeded) == tables


# ---------------------------------------------------------------------------- 拆在哪


@pytest.mark.parametrize("offset", [MID_PARAGRAPH_IN_A_BEAT, MID_PARAGRAPH_OUTSIDE_BEATS])
@pytest.mark.parametrize("route", ["split", "into-next"])
def test_a_split_only_happens_between_two_paragraphs(seeded: Path, route: str, offset: int) -> None:
    """拆分点在一段中间 → 422 `not_paragraph_start`，一笔不写（两条路、在不在节拍里都是）。"""
    tables = _tables(seeded)
    client = TestClient(create_app(seeded))
    response = (_split if route == "split" else _into_next)(client, offset=offset, newBeatId=NEW_BEAT)
    assert (response.status_code, response.json()) == (422, {"error": "constraint_violated", "detail": "not_paragraph_start"})
    assert _tables(seeded) == tables


@pytest.mark.parametrize("route", ["split", "into-next"])
def test_without_a_new_beat_id_a_split_inside_a_beat_is_still_refused(seeded: Path, route: str) -> None:
    """不带 `newBeatId`（AI 提议拆章那一路就不带）：拆在节拍中间照旧 422 `beat_crosses_offset`，一笔不写。"""
    tables = _tables(seeded)
    client = TestClient(create_app(seeded))
    response = (_split if route == "split" else _into_next)(client)
    assert (response.status_code, response.json()) == (422, {"error": "constraint_violated", "detail": "beat_crosses_offset"})
    assert _tables(seeded) == tables


def test_a_new_beat_id_already_used_elsewhere_in_the_book_is_refused(seeded: Path) -> None:
    """`newBeatId` 全书已有（这里是 c2 的一拍）：409 `duplicate_id`，一笔不写。"""
    _write(seeded, (("INSERT INTO beat(id, chapter_id, position, title, range_start, range_end, color, tail_following) "
                     "VALUES(?, 'c2', 1, '占位', NULL, NULL, '#64748b', 0)"), (NEW_BEAT,)))
    tables = _tables(seeded)
    client = TestClient(create_app(seeded))
    for response in (_split(client, newBeatId=NEW_BEAT), _into_next(client, newBeatId=NEW_BEAT)):
        assert (response.status_code, response.json()["error"]) == (409, "duplicate_id")
    assert _tables(seeded) == tables


# ---------------------------------------------------------------------------- 合并（走原来的 POST /chapters/merge）


def test_merging_keeps_the_earlier_chapters_name_and_time_point_and_every_beat(seeded: Path) -> None:
    """与下一章合并（c1 点「与下一章合并」、c2 点「与上一章合并」是同一个请求：前面那一章留着）：名字、时间点是 c1 的，三拍都在。"""
    client = TestClient(create_app(seeded))
    response = client.post("/chapters/merge", json={"chapterIds": ["c1", "c2"], "keepChapterId": "c1"})
    assert response.status_code == 200, response.text
    [kept] = response.json()["after"]["chapters"]
    assert (kept["id"], kept["title"], kept["timePointId"]) == ("c1", "入司", "t1")
    assert [beat["id"] for beat in response.json()["after"]["beats"]] == ["b1", "b2", "b3"]


# ---------------------------------------------------------------------------- 撤销


def _merge(client: TestClient) -> Any:
    return client.post("/chapters/merge", json={"chapterIds": ["c1", "c2"], "keepChapterId": "c1"})


CHANGES: dict[str, tuple[Callable[[TestClient], Any], dict[str, int]]] = {
    "chapterSplit": (lambda client: _split(client, newBeatId=NEW_BEAT), {"c3": 2}),
    "chapterSplitIntoNext": (lambda client: _into_next(client, newBeatId=NEW_BEAT), {"c3": 2, "c4": 2}),
    "chapterMerge": (_merge, {"c1": 2}),
}


@pytest.mark.parametrize("kind", sorted(CHANGES))
def test_undoing_each_change_puts_every_row_back(seeded: Path, kind: str) -> None:
    """判据 ④：三种各撤销一次（回包的 before / after 原样带给 structure-undo）→ 章、节拍、对应正文逐行和之前一样（新章、「（续）」那一拍都没了）；
    正文动过的章 version 拆 / 撤各加一。"""
    _ready(seeded)
    tables, versions = _tables(seeded), _versions(seeded)
    client = TestClient(create_app(seeded))
    change, bumps = CHANGES[kind]
    done = change(client)
    assert done.status_code == 200, done.text
    assert _tables(seeded) != tables

    undone = client.post(UNDO, json={"kind": kind, "before": done.json()["before"], "after": done.json()["after"]})

    assert undone.status_code == 200, undone.text
    assert _tables(seeded) == tables
    assert undone.json()["restored"] == done.json()["before"]
    now = _versions(seeded)
    for chapter_id, bump in bumps.items():
        assert now[chapter_id] == versions[chapter_id] + bump


def test_undoing_a_move_after_the_next_chapter_was_edited_is_409_and_writes_nothing(seeded: Path) -> None:
    _ready(seeded)
    client = TestClient(create_app(seeded))
    done = _into_next(client, newBeatId=NEW_BEAT).json()
    _write(seeded, ("UPDATE chapter SET text = text || '又写了一句。' WHERE id='c4'", ()))
    tables = _tables(seeded)
    undone = client.post(UNDO, json={"kind": "chapterSplitIntoNext", "before": done["before"], "after": done["after"]})
    assert (undone.status_code, undone.json()["error"]) == (409, "already_modified")
    assert _tables(seeded) == tables


def test_undoing_a_move_with_a_before_and_after_that_are_not_one_change_is_refused(seeded: Path) -> None:
    """after 被改过一格（下一章的正文）：按 before 重算出来对不上 → 422 `not_this_change`，一笔不写。"""
    _ready(seeded)
    client = TestClient(create_app(seeded))
    done = _into_next(client, newBeatId=NEW_BEAT).json()
    tables = _tables(seeded)
    after = {**done["after"], "chapters": [done["after"]["chapters"][0], {**done["after"]["chapters"][1], "text": "别的字"}]}
    undone = client.post(UNDO, json={"kind": "chapterSplitIntoNext", "before": done["before"], "after": after})
    assert (undone.status_code, undone.json()) == (422, {"error": "constraint_violated", "detail": "not_this_change"})
    assert _tables(seeded) == tables
