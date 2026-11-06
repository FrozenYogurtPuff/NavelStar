"""H1：历史版本「改了什么」——每一份的摘要、「当前」、任意两份的清单和一条的前后内容、手动那几份改名 / 删除。

判据照单子（CONTROL `order-be-history-h1`）：摘要逐类对、不许误报、真挪了要报、加删字数 = 对照里的字数、只算一次、
下面那一份没了不报错、当前、改名 / 删除。改动都走真的写入路径（插章、挪章、删卡……），不直接改库——位置重排、节拍跟着挪
这些「作者没动它」的变化得是写入路径自己造出来的，才测得出误报。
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
from backend.cards import delete_card, update_relation, write_card_text
from backend.history import (
    create_version,
    delete_version,
    list_history,
    list_versions,
)
from backend.manuscript import (
    create_chapter,
    relocate_chapter,
    save_chapter_text,
    save_outline,
    update_beat,
    update_beat_ranges,
    update_chapter,
)
from backend.materials import update_material, update_work_title
from backend.notes import move_note, rename_note_folder, update_note
from backend.plan import update_plan_node, update_story_line
from backend.storage import closed_after, connect, create_package
from backend.text_diff import diff_counts, diff_text
from backend.timeline import update_time_node
from backend.writing_rules import create_writing_rule, update_writing_rule

from .conftest import paragraph_ranges

K1 = "01K00000000000000000000K01"
K2 = "01K00000000000000000000K02"
K3 = "01K00000000000000000000K03"
R1 = "01K00000000000000000000R01"
NEW_CHAPTER = "01K00000000000000000000C05"
FRONT_CHAPTER = "01K00000000000000000000C00"

C1_TEXT = "灯下，沈砚拆开那封信。\n信是程录事写的，字很小。\n他读到第三行，灯灭了。"
C2_TEXT = "夜里巡街，巷口的灯笼一盏一盏地灭了。沈砚把手按在刀柄上。"


def _seed() -> dict[str, Any]:
    paragraphs = paragraph_ranges(C1_TEXT)
    return {
        "title": "灯下",
        "volumes": [
            {"id": "v1", "position": 0, "title": "卷一", "outline": "卷一讲入司。"},
            {"id": "v2", "position": 1, "title": "卷二", "outline": ""},
        ],
        "chapters": [
            {
                "id": "c1", "volumeId": "v1", "position": 0, "title": "入司", "text": C1_TEXT, "timePointId": "t1",
                "beats": [
                    {"id": f"b{index + 1}", "position": index, "title": title, "color": "#111111",
                     "range": {"start": start, "end": end}}
                    for index, ((start, end), title) in enumerate(zip(paragraphs, ("拆信", "认字", "灯灭"), strict=True))
                ],
            },
            {"id": "c2", "volumeId": "v1", "position": 1, "title": "夜巡", "text": C2_TEXT, "outline": "巡街那一夜。"},
            {"id": "c3", "volumeId": "v1", "position": 2, "title": "旧案", "text": "翻出旧案。"},
            {"id": "c4", "volumeId": "v2", "position": 0, "title": "离京", "text": "他离开了京城。"},
        ],
        "timeNodes": [
            {"id": "t1", "parentId": None, "position": 0, "kind": "point", "title": "入司夜"},
            {"id": "t2", "parentId": None, "position": 1, "kind": "point", "title": "离京日", "description": "那一天下雨。"},
        ],
        "lines": [
            {"id": "l1", "position": 0, "title": "主线", "color": "#123456"},
            {"id": "l2", "position": 1, "title": "暗线", "color": "#654321"},
        ],
        "nodes": [
            {"id": "n1", "lineId": "l1", "parentId": None, "position": 0, "title": "入司", "body": "",
             "textRefs": [{"id": "x1", "position": 0, "from": {"chapterId": "c1", "beatId": "b1"},
                           "to": {"chapterId": "c2", "beatId": None}}]},
            {"id": "n2", "lineId": "l1", "parentId": None, "position": 1, "title": "查案", "body": "查旧案。"},
        ],
        "concepts": [
            {"id": K1, "title": "沈砚", "type": "人物", "description": "巡夜司的新人。", "snapshots": {"t2": "离京时已是老手。"}},
            {"id": K2, "title": "程录事", "type": "人物"},
            {"id": K3, "title": "青绫纸", "type": "物件", "description": "一种纸。"},
        ],
        # 「同僚」是关系线上的字（`value`，作者 10-06 起和分类 `type` 分开）；这条关系没有分类。
        "relations": [{"id": R1, "aId": K1, "bId": K2, "type": "", "value": "同僚", "directed": False}],
        "materials": [{"id": "m1", "position": 0, "title": "官制", "useWhen": "写官职时", "body": "巡夜司隶属京兆府。"}],
        "noteFolders": [{"id": "f1", "parentId": None, "title": "灵感"}],
        "notes": [{"id": "o1", "body": "想到一个开头\n灯下读信", "createdAt": "2026-09-01T00:00:00.000000Z",
                   "updatedAt": "2026-09-01T00:00:00.000000Z", "folderId": None}],
    }


def book(tmp_path: Path) -> Path:
    path = tmp_path / "灯下.navelstar"
    create_package(path, _seed())
    create_writing_rule(str(path), "对白不用引号", rule_id="w1")
    return path


def text_of(path: Path, chapter_id: str) -> str:
    with closed_after(connect(path)) as conn:
        return str(conn.execute("SELECT text FROM chapter WHERE id = ?", (chapter_id,)).fetchone()[0])


def ranges_of(path: Path, chapter_id: str) -> dict[str, tuple[int, int] | None]:
    with closed_after(connect(path)) as conn:
        rows = conn.execute(
            "SELECT id, range_start, range_end FROM beat WHERE chapter_id = ? ORDER BY position", (chapter_id,)
        ).fetchall()
    return {str(row[0]): None if row[1] is None else (int(row[1]), int(row[2])) for row in rows}


def _nearest_index(values: list[int], target: int) -> int:
    best_index, best = 0, float("inf")
    for index, value in enumerate(values):
        if abs(value - target) < best:
            best_index, best = index, abs(value - target)
    return best_index


def _align_like_frontend(text: str, moved: list[tuple[str, int, int]]) -> dict[str, tuple[int, int] | None]:
    """`alignBeatRangesToParagraphs`（frontend/src/manuscript.ts）照抄。"""
    paragraphs = paragraph_ranges(text)
    if not paragraphs:
        return {beat_id: None for beat_id, _, _ in moved}
    starts = [start for start, _ in paragraphs]
    ends = [end for _, end in paragraphs]
    previous_end = 0
    aligned: dict[str, tuple[int, int] | None] = {}
    for beat_id, start, end in moved:
        available = next((index for index, (begin, _) in enumerate(paragraphs) if begin >= previous_end), -1)
        if available == -1:
            aligned[beat_id] = None
            continue
        start_index = max(available, _nearest_index(starts, start))
        end_index = max(start_index, _nearest_index(ends, end))
        span = (paragraphs[start_index][0], paragraphs[min(end_index, len(paragraphs) - 1)][1])
        previous_end = span[1]
        aligned[beat_id] = span if span[1] > span[0] else None
    return aligned


def remap_like_frontend(
    previous: str, following: str, ranges: dict[str, tuple[int, int] | None]
) -> dict[str, tuple[int, int] | None]:
    """`remapBeatRangesAfterTextChange` 照抄：公共头尾之间当一次改动，起点靠前、终点靠后，再按段吸附。作者敲字时前端就这么挪。"""
    change_start = 0
    while change_start < min(len(previous), len(following)) and previous[change_start] == following[change_start]:
        change_start += 1
    suffix = 0
    while (
        suffix < len(previous) - change_start
        and suffix < len(following) - change_start
        and previous[len(previous) - suffix - 1] == following[len(following) - suffix - 1]
    ):
        suffix += 1
    previous_end = len(previous) - suffix
    following_end = len(following) - suffix
    delta = following_end - previous_end

    def map_offset(offset: int, association: int) -> int:
        safe = max(0, min(offset, len(previous)))
        if safe <= change_start:
            return safe
        if safe >= previous_end:
            return max(0, min(len(following), safe + delta))
        return change_start if association < 0 else following_end

    moved = [(beat_id, map_offset(span[0], -1), map_offset(span[1], 1)) for beat_id, span in ranges.items() if span is not None]
    aligned = _align_like_frontend(following, moved)
    return {beat_id: None if span is None else aligned.get(beat_id) for beat_id, span in ranges.items()}


def type_into(path: Path, chapter_id: str, text: str) -> None:
    """作者在正文里改字：存正文，再照前端那样把这一章的节拍范围挪过去。"""
    previous = text_of(path, chapter_id)
    save_chapter_text(str(path), chapter_id, text)
    remapped = remap_like_frontend(previous, text, ranges_of(path, chapter_id))
    update_beat_ranges(
        str(path), chapter_id,
        [{"beatId": beat_id, "range": None if span is None else {"start": span[0], "end": span[1]}}
         for beat_id, span in remapped.items()],
    )


def changes(path: Path, from_ref: str, to_ref: str) -> list[dict[str, Any]]:
    return history.compare_versions(path, from_ref, to_ref)["changes"]


def brief(entries: list[dict[str, Any]]) -> list[tuple[str, str, str, list[str]]]:
    return [(entry["kind"], entry["id"], entry["change"], entry["fields"]) for entry in entries]


# ---------------------------------------------------------------------------
# 摘要逐类对
# ---------------------------------------------------------------------------


def test_summary_lists_every_kind_the_author_changed(tmp_path: Path) -> None:
    path = book(tmp_path)
    start = create_version(path, label="起点")
    type_into(path, "c2", C2_TEXT.replace("一盏一盏地", "雨" * 120))
    create_chapter(str(path), {"id": NEW_CHAPTER, "volumeId": "v2", "position": 1, "title": "新章", "text": "新的一章。"})
    delete_card(path, "concept", K3)
    update_plan_node(path, "n2", {"title": "查旧案"})
    move_note(str(path), "o1", "f1")
    update_writing_rule(str(path), "w1", {"enabled": False})
    update_work_title(str(path), "灯下读信")
    done = create_version(path, label="改完")

    assert brief(changes(path, start["id"], done["id"])) == [
        ("work", "work", "changed", ["title"]),
        ("chapter", "c2", "changed", ["text"]),
        ("chapter", NEW_CHAPTER, "added", []),
        ("planNode", "n2", "changed", ["title"]),
        ("concept", K3, "deleted", []),
        # K3 是「物件」这一类最后一张卡、这一类上什么都没写：删卡时这一类跟着从清单拿掉（`card_categories.prune`），
        # 世界观左栏那一串里也没了。面板照实说（EXP-BATCH3 单 12 · T7 起分类进比较）。
        ("cardCategory", "concept:物件", "deleted", []),
        ("note", "o1", "changed", ["location"]),
        ("writingRule", "w1", "changed", ["enabled"]),
    ]
    listed = list_history(path)
    assert [row["id"] for row in listed] == [done["id"], start["id"]]
    assert listed[0]["summary"] == {
        "status": "ok",
        "baseId": start["id"],
        "counts": [
            {"kind": "work", "added": 0, "deleted": 0, "changed": 1},
            {"kind": "chapter", "added": 1, "deleted": 0, "changed": 1},
            {"kind": "planNode", "added": 0, "deleted": 0, "changed": 1},
            {"kind": "concept", "added": 0, "deleted": 1, "changed": 0},
            {"kind": "cardCategory", "added": 0, "deleted": 1, "changed": 0},
            {"kind": "note", "added": 0, "deleted": 0, "changed": 1},
            {"kind": "writingRule", "added": 0, "deleted": 0, "changed": 1},
        ],
        # 「一盏一盏地」换成 120 个「雨」：+120 / −5；新的一章整章算加：「新的一章。」5 个字。
        "plus": 125,
        "minus": 5,
        "chapterIds": ["c2", NEW_CHAPTER],
    }
    assert listed[1]["summary"] == {
        "status": "first", "baseId": None, "counts": [], "plus": 0, "minus": 0, "chapterIds": [],
    }


def test_summary_covers_outlines_cards_lines_times_materials_and_folders(tmp_path: Path) -> None:
    path = book(tmp_path)
    start = create_version(path, label="起点")
    save_outline(str(path), "volume", "v1", "卷一讲入司，也讲旧案。")
    save_outline(str(path), "chapter", "c3", "旧案第一次露面。")
    save_outline(str(path), "chapter", "c2", "")
    update_beat(str(path), "b2", {"color": "#ff0000"})
    update_story_line(path, "l2", {"color": "#000000"})
    update_time_node(path, "t2", title="离京那天")
    update_relation(path, R1, {"value": "旧识"})
    write_card_text(path, "concept", K1, time_point_id="t2", text="离京时已经不怕黑了。")
    update_material(str(path), "m1", {"body": "巡夜司隶属京兆府，夜里说了算。"})
    rename_note_folder(str(path), "f1", {"title": "开头"})
    update_chapter(str(path), "c1", {"title": "灯下"})
    done = create_version(path, label="改完")

    assert brief(changes(path, start["id"], done["id"])) == [
        ("chapter", "c1", "changed", ["title"]),
        ("volume", "v1", "changed", ["outline"]),
        # 章纲：写了第一笔算新增，清空算删掉。
        ("chapterOutline", "c3", "added", []),
        ("chapterOutline", "c2", "deleted", []),
        ("beat", "b2", "changed", ["color"]),
        ("storyLine", "l2", "changed", ["color"]),
        ("timeNode", "t2", "changed", ["title"]),
        ("concept", K1, "changed", ["snapshots"]),
        ("relation", R1, "changed", ["value"]),
        ("material", "m1", "changed", ["body"]),
        ("noteFolder", "f1", "changed", ["title"]),
    ]
    summary = list_history(path)[0]["summary"]
    # 只改了章名：正文那一类算改了一章，加删字数都是 0。
    assert summary["counts"][0] == {"kind": "chapter", "added": 0, "deleted": 0, "changed": 1}
    assert (summary["plus"], summary["minus"], summary["chapterIds"]) == (0, 0, ["c1"])


def test_long_chapter_one_character_is_plus_one_and_only_that_character_is_marked(tmp_path: Path) -> None:
    path = book(tmp_path)
    long_text = "\n".join(f"第{index:04d}段" + "夜巡司的灯一盏一盏亮起来，沈砚站在檐下数着更漏。" * 2 for index in range(400))
    assert len(long_text) > 20000
    type_into(path, "c3", long_text)
    before = create_version(path, label="两万字")
    middle = len(long_text) // 2
    while long_text[middle].isspace():
        middle += 1
    type_into(path, "c3", long_text[:middle] + "霜" + long_text[middle:])
    inserted = create_version(path, label="加一个字")
    type_into(path, "c3", long_text[:middle] + "霜" + long_text[middle + 1 :])
    replaced = create_version(path, label="换一个字")

    [added] = changes(path, before["id"], inserted["id"])
    assert (added["id"], added["plus"], added["minus"]) == ("c3", 1, 0)
    detail = history.compare_entry(path, before["id"], inserted["id"], "chapter", "c3")
    text_field = next(field for field in detail["fields"] if field["field"] == "text")
    assert [part for part in text_field["diff"] if part["kind"] != "same"] == [{"text": "霜", "kind": "added"}]

    [swapped] = changes(path, inserted["id"], replaced["id"])
    assert (swapped["plus"], swapped["minus"]) == (0, 1)  # 「霜」后面那个字删了
    [swapped] = changes(path, before["id"], replaced["id"])
    assert (swapped["plus"], swapped["minus"]) == (1, 1)
    detail = history.compare_entry(path, before["id"], replaced["id"], "chapter", "c3")
    text_field = next(field for field in detail["fields"] if field["field"] == "text")
    assert [part for part in text_field["diff"] if part["kind"] != "same"] == [
        {"text": long_text[middle], "kind": "removed"},
        {"text": "霜", "kind": "added"},
    ]


# ---------------------------------------------------------------------------
# 不许误报 / 真挪了要报
# ---------------------------------------------------------------------------


def test_inserting_or_deleting_a_chapter_does_not_mark_the_others(tmp_path: Path) -> None:
    path = book(tmp_path)
    start = create_version(path, label="起点")
    create_chapter(str(path), {"id": FRONT_CHAPTER, "volumeId": "v1", "position": 0, "title": "楔子", "text": "楔子。"})
    inserted = create_version(path, label="前面插了一章")
    with closed_after(connect(path)) as conn:
        positions = dict(conn.execute("SELECT id, position FROM chapter WHERE volume_id = 'v1'").fetchall())
    assert positions == {FRONT_CHAPTER: 0, "c1": 1, "c2": 2, "c3": 3}  # 别的章的号真的整体挪了

    assert brief(changes(path, start["id"], inserted["id"])) == [("chapter", FRONT_CHAPTER, "added", [])]

    from backend.manuscript import delete_chapter

    delete_chapter(str(path), "c1")
    deleted = create_version(path, label="删了中间一章")
    assert [(kind, item_id, change) for kind, item_id, change, _ in brief(changes(path, inserted["id"], deleted["id"]))] == [
        ("chapter", "c1", "deleted"),
        ("beat", "b1", "deleted"),
        ("beat", "b2", "deleted"),
        ("beat", "b3", "deleted"),
        # 删章时引用它的正文引用跟着清掉（`delete_chapter` 的级联），计划节点 n1 的「正文引用」真变了。
        ("planNode", "n1", "changed"),
    ]


def test_typing_at_the_start_of_a_chapter_does_not_mark_its_beats(tmp_path: Path) -> None:
    path = book(tmp_path)
    start = create_version(path, label="起点")
    before_ranges = ranges_of(path, "c1")
    type_into(path, "c1", "夜很深。" + C1_TEXT)
    type_into(path, "c1", "新写的一段开头。\n" + text_of(path, "c1"))
    middle = text_of(path, "c1").index("字很小")
    type_into(path, "c1", text_of(path, "c1")[:middle] + "密密麻麻，" + text_of(path, "c1")[middle:])
    typed = create_version(path, label="开头和中间都加了字")
    after_ranges = ranges_of(path, "c1")
    assert all(after_ranges[beat] != before_ranges[beat] for beat in ("b2", "b3"))  # 存下的偏移真的挪了

    assert brief(changes(path, start["id"], typed["id"])) == [("chapter", "c1", "changed", ["text"])]


def test_a_beat_the_author_dragged_is_reported(tmp_path: Path) -> None:
    path = book(tmp_path)
    start = create_version(path, label="起点")
    ranges = ranges_of(path, "c1")
    b1, b2, b3 = ranges["b1"], ranges["b2"], ranges["b3"]
    assert b1 is not None and b2 is not None and b3 is not None
    # 作者把「认字」那一拍的起点拖到第一段：「拆信」只剩下空，前端给它收成没落位。
    update_beat_ranges(str(path), "c1", [
        {"beatId": "b1", "range": None},
        {"beatId": "b2", "range": {"start": b1[0], "end": b2[1]}},
        {"beatId": "b3", "range": {"start": b3[0], "end": b3[1]}},
    ])
    dragged = create_version(path, label="拖过节拍")
    # 清单里节拍照正文里的先后排，没落位的排最后（同前端 `beatsInTextOrder`）。
    assert brief(changes(path, start["id"], dragged["id"])) == [
        ("beat", "b2", "changed", ["range"]),
        ("beat", "b1", "changed", ["range"]),
    ]


def test_moving_a_chapter_to_another_volume_or_within_one_marks_only_the_moved_chapter(tmp_path: Path) -> None:
    path = book(tmp_path)
    start = create_version(path, label="起点")
    relocate_chapter(path, "c3", volume_id="v2", ordered_sibling_ids=["c4", "c3"])
    moved = create_version(path, label="换卷")
    assert brief(changes(path, start["id"], moved["id"])) == [("chapter", "c3", "changed", ["location"])]

    relocate_chapter(path, "c3", volume_id="v1", ordered_sibling_ids=["c3", "c1", "c2"])
    reordered = create_version(path, label="挪回卷一最前面")
    # 相对 moved：换回卷一 = 位置；相对 start：还在卷一，只是排到了最前面 = 顺序，c1、c2 没动。
    assert brief(changes(path, moved["id"], reordered["id"])) == [("chapter", "c3", "changed", ["location"])]
    assert brief(changes(path, start["id"], reordered["id"])) == [("chapter", "c3", "changed", ["order"])]

    detail = history.compare_entry(path, start["id"], reordered["id"], "chapter", "c3")
    order = next(field for field in detail["fields"] if field["field"] == "order")
    assert (order["changed"], order["before"]["number"], order["after"]["number"]) == (True, 3, 1)
    detail = history.compare_entry(path, start["id"], moved["id"], "chapter", "c3")
    location = next(field for field in detail["fields"] if field["field"] == "location")
    assert (location["before"]["ref"], location["before"]["text"]) == ("v1", "卷一")
    assert (location["after"]["ref"], location["after"]["text"]) == ("v2", "卷二")


# ---------------------------------------------------------------------------
# 加删字数 = 对照里的字数
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("edit", "expected"),
    [
        (lambda text: text.replace("一盏一盏地", "雨" * 120), (120, 5)),
        (lambda text: text.replace("灯笼", "灯笼和纸灯笼"), (4, 0)),
        (lambda text: text.replace("沈砚把手按在刀柄上。", ""), (0, 10)),
        (lambda text: "他想：" + text.replace("巡街", "巡城") + "\n\n完。", (6, 1)),
        (lambda text: text.replace("，", " ，\n"), (0, 0)),  # 只加了空白：正文算改了，字数不变
    ],
)
def test_plus_and_minus_are_the_characters_marked_in_the_same_diff(tmp_path: Path, edit: Any, expected: tuple[int, int]) -> None:
    path = book(tmp_path)
    start = create_version(path, label="起点")
    after_text = edit(C2_TEXT)
    type_into(path, "c2", after_text)
    done = create_version(path, label="改了一处")

    [entry] = changes(path, start["id"], done["id"])
    assert (entry["kind"], entry["id"], entry["fields"]) == ("chapter", "c2", ["text"])
    assert (entry["plus"], entry["minus"]) == expected
    detail = history.compare_entry(path, start["id"], done["id"], "chapter", "c2")
    text_field = next(field for field in detail["fields"] if field["field"] == "text")
    marked_plus, marked_minus = diff_counts(text_field["diff"])
    assert (entry["plus"], entry["minus"]) == (marked_plus, marked_minus) == (text_field["plus"], text_field["minus"])
    assert "".join(part["text"] for part in text_field["diff"] if part["kind"] != "added") == C2_TEXT
    assert "".join(part["text"] for part in text_field["diff"] if part["kind"] != "removed") == after_text
    summary = list_history(path)[0]["summary"]
    assert (summary["plus"], summary["minus"]) == expected


def test_diff_text_rebuilds_both_sides_and_stays_local_on_long_text() -> None:
    paragraphs = [f"第{index}段，" + "灯影摇晃，更漏声远。" * 3 for index in range(600)]
    before = "\n".join(paragraphs)
    after_paragraphs = list(paragraphs)
    after_paragraphs[100] = after_paragraphs[100].replace("灯影", "烛影")
    after_paragraphs[450] = "整段重写：雨下了一夜，街上没有人。"
    del after_paragraphs[300]
    after = "\n".join(after_paragraphs)
    parts = diff_text(before, after)
    assert "".join(part["text"] for part in parts if part["kind"] != "added") == before
    assert "".join(part["text"] for part in parts if part["kind"] != "removed") == after
    marked = [part for part in parts if part["kind"] != "same"]
    assert {"text": "烛", "kind": "added"} in marked and {"text": "灯", "kind": "removed"} in marked
    assert sum(len(part["text"]) for part in marked) < 200  # 只标了改过的那三处，没有整章标删标加
    assert diff_text("", "") == []
    assert diff_text("一样", "一样") == [{"text": "一样", "kind": "same"}]


# ---------------------------------------------------------------------------
# 只算一次；下面那一份换了才重算
# ---------------------------------------------------------------------------


@pytest.fixture
def summary_calls(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, str | None]]:
    """包着真函数的探针：记下每一次现算摘要（哪一份、跟哪一份比），照样交给真的去算。"""
    calls: list[tuple[str, str | None]] = []
    real = history._compute_summary

    def probe(history_dir: Path, version_id: str, base_id: str | None) -> dict[str, Any]:
        calls.append((version_id, base_id))
        return real(history_dir, version_id, base_id)

    monkeypatch.setattr(history, "_compute_summary", probe)
    return calls


def test_summary_is_computed_once_then_read_from_the_index(tmp_path: Path, summary_calls: list[tuple[str, str | None]]) -> None:
    path = book(tmp_path)
    first = create_version(path, label="零")
    type_into(path, "c2", C2_TEXT + "又一句。")
    second = create_version(path, label="一")
    type_into(path, "c3", "旧案重开。")
    third = create_version(path, label="二")

    listed = list_history(path)
    assert sorted(summary_calls, key=str) == sorted(
        [(third["id"], second["id"]), (second["id"], first["id"]), (first["id"], None)], key=str
    )
    summary_calls.clear()
    assert list_history(path) == listed
    assert summary_calls == []
    with closed_after(sqlite3.connect(path / "history" / "index.sqlite3")) as conn:
        stored = dict(conn.execute("SELECT id, summary_base_id FROM version").fetchall())
    assert stored == {third["id"]: second["id"], second["id"]: first["id"], first["id"]: None}


def test_deleting_the_version_below_recomputes_only_the_one_above(tmp_path: Path, summary_calls: list[tuple[str, str | None]]) -> None:
    path = book(tmp_path)
    first = create_version(path, label="零")
    type_into(path, "c2", C2_TEXT + "又一句。")
    second = create_version(path, label="一")
    type_into(path, "c3", "旧案重开。")
    third = create_version(path, label="二")
    list_history(path)
    summary_calls.clear()

    delete_version(path, second["id"])
    listed = list_history(path)
    assert summary_calls == [(third["id"], first["id"])]
    assert listed[0]["summary"]["baseId"] == first["id"]
    assert listed[0]["summary"]["chapterIds"] == ["c2", "c3"]  # 现在比的是「零」：两处改动都算进来


def test_cleanup_removing_the_version_below_recomputes_only_the_one_above(
    tmp_path: Path, summary_calls: list[tuple[str, str | None]]
) -> None:
    path = book(tmp_path)
    now = datetime.now(UTC)
    monday = (now - timedelta(days=60)).date()
    monday -= timedelta(days=monday.weekday())
    at = datetime(monday.year, monday.month, monday.day, 9, tzinfo=UTC)
    keep_below = create_version(path, label="手动零", created_at=at)
    doomed = create_version(path, source="session", label="当天第一次改动前", created_at=at + timedelta(hours=1))
    type_into(path, "c2", C2_TEXT + "又一句。")
    survivor = create_version(path, source="session", label="当天第一次改动前", created_at=at + timedelta(days=1))
    top = create_version(path, label="手动一", created_at=at + timedelta(days=1, hours=1))
    assert [row["id"] for row in list_history(path)] == [top["id"], survivor["id"], doomed["id"], keep_below["id"]]
    summary_calls.clear()

    # 新的一份自动存档触发清理：60 天前那一周只留最晚的那一份自动的，doomed 被清掉。
    newest = create_version(path, source="session", label="当天第一次改动前")
    assert doomed["id"] not in {row["id"] for row in list_versions(path)}
    listed = list_history(path)
    assert sorted(summary_calls, key=str) == sorted([(newest["id"], top["id"]), (survivor["id"], keep_below["id"])], key=str)
    by_id = {row["id"]: row["summary"] for row in listed}
    assert by_id[survivor["id"]]["baseId"] == keep_below["id"]
    assert by_id[top["id"]]["baseId"] == survivor["id"]


def test_missing_snapshot_below_is_base_missing_and_never_recreated(tmp_path: Path) -> None:
    path = book(tmp_path)
    first = create_version(path, label="零")
    type_into(path, "c2", C2_TEXT + "又一句。")
    second = create_version(path, label="一")
    snapshot = path / "history" / f"{first['id']}.sqlite3"
    kept = snapshot.read_bytes()
    snapshot.unlink()
    client = TestClient(create_app(path))

    response = client.get("/history")
    assert response.status_code == 200
    rows = response.json()
    assert rows[0]["summary"] == {
        "status": "base-missing", "baseId": first["id"], "counts": [], "plus": 0, "minus": 0, "chapterIds": [],
    }
    assert rows[1]["summary"]["status"] == "missing"  # 它自己的文件没了（下面也没有更早的了）
    assert not snapshot.exists()
    assert client.get("/history").status_code == 200
    assert not snapshot.exists()
    # 读不了不记账：文件回来了（同步工具放回来），下回就比得出来。
    with closed_after(sqlite3.connect(path / "history" / "index.sqlite3")) as conn:
        assert conn.execute("SELECT summary_json FROM version WHERE id = ?", (second["id"],)).fetchone()[0] is None
    snapshot.write_bytes(kept)
    back = client.get("/history").json()
    assert (back[0]["summary"]["status"], back[0]["summary"]["chapterIds"]) == ("ok", ["c2"])
    assert back[1]["summary"]["status"] == "first"


def test_unreadable_snapshot_below_is_base_missing_too(tmp_path: Path) -> None:
    path = book(tmp_path)
    first = create_version(path, label="零")
    create_version(path, label="一")
    (path / "history" / f"{first['id']}.sqlite3").write_bytes(b"not a database")
    rows = TestClient(create_app(path)).get("/history").json()
    assert (rows[0]["summary"]["status"], rows[0]["summary"]["baseId"]) == ("base-missing", first["id"])


# ---------------------------------------------------------------------------
# 当前
# ---------------------------------------------------------------------------


def test_current_against_the_latest_version(tmp_path: Path) -> None:
    path = book(tmp_path)
    client = TestClient(create_app(path))
    assert client.get("/history/current").json() == {
        "latestId": None,
        "identical": False,
        "summary": {"status": "first", "baseId": None, "counts": [], "plus": 0, "minus": 0, "chapterIds": []},
    }
    saved = client.post("/history", json={"source": "manual", "label": "存一份"}).json()
    same = client.get("/history/current").json()
    assert (same["latestId"], same["identical"], same["summary"]["status"], same["summary"]["counts"]) == (
        saved["id"], True, "ok", [],
    )

    type_into(path, "c2", C2_TEXT.replace("巡街", "巡城"))
    changed = client.get("/history/current").json()
    assert changed["identical"] is False
    assert changed["summary"]["counts"] == [{"kind": "chapter", "added": 0, "deleted": 0, "changed": 1}]
    assert (changed["summary"]["plus"], changed["summary"]["minus"], changed["summary"]["chapterIds"]) == (1, 1, ["c2"])
    detail = client.get("/history/compare", params={"from": saved["id"], "to": "current"}).json()
    assert brief(detail["changes"]) == [("chapter", "c2", "changed", ["text"])]


@pytest.mark.parametrize(
    ("edit", "expected"),
    [
        (lambda path: write_card_text(path, "concept", K3, time_point_id=None, text="一种很薄的纸，遇水就化。"),
         ("concept", K3, "changed", ["description"])),
        (lambda path: update_note(str(path), "o1", {"body": "想到一个开头\n灯下读信，信是空的"}),
         ("note", "o1", "changed", ["body"])),
        (lambda path: update_writing_rule(str(path), "w1", {"enabled": False}),
         ("writingRule", "w1", "changed", ["enabled"])),
    ],
)
def test_current_is_not_identical_when_only_something_outside_the_text_changed(
    tmp_path: Path, edit: Any, expected: tuple[str, str, str, list[str]]
) -> None:
    """「一模一样」看的是作者看得见的每一类，不只是正文。

    只改了一张设定卡、一条笔记、一条守则时它要是还为真，H2 会写「和「X」一样」、把「手动保存」灰掉——作者就存不了。
    （CONTROL 核验 H1 的 Y6：把 `identical` 改成只看正文那一类，上面那条只改正文的测试照样全绿。）
    """
    path = book(tmp_path)
    client = TestClient(create_app(path))
    saved = client.post("/history", json={"source": "manual", "label": "存一份"}).json()
    assert client.get("/history/current").json()["identical"] is True  # 存完什么都没动：一样

    edit(path)
    current = client.get("/history/current").json()
    assert current["identical"] is False
    assert current["summary"] == {
        "status": "ok",
        "baseId": saved["id"],
        "counts": [{"kind": expected[0], "added": 0, "deleted": 0, "changed": 1}],
        "plus": 0,
        "minus": 0,
        "chapterIds": [],
    }
    listed = client.get("/history/compare", params={"from": saved["id"], "to": "current"}).json()
    assert brief(listed["changes"]) == [expected]


def test_current_when_the_latest_snapshot_is_gone(tmp_path: Path) -> None:
    path = book(tmp_path)
    saved = create_version(path, label="存一份")
    (path / "history" / f"{saved['id']}.sqlite3").unlink()
    current = TestClient(create_app(path)).get("/history/current").json()
    assert (current["latestId"], current["identical"], current["summary"]["status"]) == (saved["id"], False, "base-missing")


# ---------------------------------------------------------------------------
# 任意两份、一条的前后
# ---------------------------------------------------------------------------


def test_compare_direction_and_entry_detail(tmp_path: Path) -> None:
    path = book(tmp_path)
    start = create_version(path, label="起点")
    create_chapter(str(path), {"id": NEW_CHAPTER, "volumeId": "v2", "position": 1, "title": "新章", "text": "新的一章。"})
    write_card_text(path, "concept", K1, time_point_id="t1", text="入司那夜还怕黑。")
    move_note(str(path), "o1", "f1")
    done = create_version(path, label="改完")
    client = TestClient(create_app(path))

    forward = client.get("/history/compare", params={"from": start["id"], "to": done["id"]}).json()
    backward = client.get("/history/compare", params={"from": done["id"], "to": start["id"]}).json()
    assert (forward["from"], forward["to"]) == (start["id"], done["id"])
    assert ("chapter", NEW_CHAPTER, "added", []) in brief(forward["changes"])
    assert ("chapter", NEW_CHAPTER, "deleted", []) in brief(backward["changes"])
    assert (forward["plus"], forward["minus"], backward["plus"], backward["minus"]) == (5, 0, 0, 5)
    added = next(entry for entry in forward["changes"] if entry["id"] == NEW_CHAPTER)
    assert (added["name"], added["number"]) == ("新章", 5)

    chapter = client.get(
        "/history/compare/entry", params={"from": start["id"], "to": done["id"], "kind": "chapter", "id": NEW_CHAPTER}
    ).json()
    assert chapter["change"] == "added"
    text_field = next(field for field in chapter["fields"] if field["field"] == "text")
    assert (text_field["before"], text_field["after"]["text"], text_field["diff"]) == (
        None, "新的一章。", [{"text": "新的一章。", "kind": "added"}],
    )

    card = client.get(
        "/history/compare/entry", params={"from": start["id"], "to": done["id"], "kind": "concept", "id": K1}
    ).json()
    snapshots = [field for field in card["fields"] if field["field"] == "snapshots"]
    assert [(field["timePointId"], field["timePointName"], field["changed"]) for field in snapshots] == [
        ("t1", "入司夜", True),
        ("t2", "离京日", False),
    ]
    assert (snapshots[0]["before"]["text"], snapshots[0]["after"]["text"]) == (None, "入司那夜还怕黑。")

    note = client.get(
        "/history/compare/entry", params={"from": start["id"], "to": done["id"], "kind": "note", "id": "o1"}
    ).json()
    location = next(field for field in note["fields"] if field["field"] == "location")
    assert (note["name"], location["changed"]) == ("想到一个开头", True)
    assert (location["before"]["ref"], location["after"]["ref"], location["after"]["text"]) == (None, "f1", "灵感")

    unchanged = client.get(
        "/history/compare/entry", params={"from": start["id"], "to": done["id"], "kind": "chapter", "id": "c4"}
    ).json()
    assert unchanged["change"] == "unchanged"
    assert not any(field["changed"] for field in unchanged["fields"])

    missing = client.get(
        "/history/compare/entry", params={"from": start["id"], "to": done["id"], "kind": "chapter", "id": "nope"}
    )
    assert (missing.status_code, missing.json()["error"]) == (404, "not_found")
    unknown = client.get("/history/compare", params={"from": "nope", "to": "current"})
    assert (unknown.status_code, unknown.json()["detail"]) == (404, "history version does not exist: nope")


def test_compare_refuses_a_missing_or_damaged_snapshot(tmp_path: Path) -> None:
    path = book(tmp_path)
    gone = create_version(path, label="文件没了")
    broken = create_version(path, label="文件坏了")
    (path / "history" / f"{gone['id']}.sqlite3").unlink()
    (path / "history" / f"{broken['id']}.sqlite3").write_bytes(b"not a database")
    client = TestClient(create_app(path))
    response = client.get("/history/compare", params={"from": gone["id"], "to": "current"})
    assert (response.status_code, response.json()["detail"]) == (404, f"history snapshot is missing: {gone['id']}")
    assert not (path / "history" / f"{gone['id']}.sqlite3").exists()
    response = client.get("/history/compare", params={"from": "current", "to": broken["id"]})
    assert (response.status_code, response.json()["error"]) == (422, "invalid_snapshot")


def test_old_schema_snapshot_is_read_through_the_migrations_without_touching_it(tmp_path: Path) -> None:
    """真书里最早的存档停在 v2：读的时候拷进内存升到当前表结构，同一份内容不许比出差别，磁盘上那一份一个字节不动。"""
    path = book(tmp_path)
    old = create_version(path, label="旧的一份")
    snapshot = path / "history" / f"{old['id']}.sqlite3"
    with closed_after(sqlite3.connect(snapshot)) as conn:
        # 退回 v4 时的样子：章名里还带着号（v5 才剥），没有别名（v6）、写作守则（v7）、笔记和文件夹（v9 / v10），
        # 关系线上的字还在 `type` 里、没有 `value` 和分类清单（v11）。~~称谓那一列~~：v6 加、v11 删，现在的书上本来就没有。
        conn.execute("UPDATE chapter SET title = '第一章 ' || title WHERE id = 'c1'")
        conn.execute("ALTER TABLE concept DROP COLUMN aliases_json")
        conn.execute("ALTER TABLE relation DROP COLUMN aliases_json")
        conn.execute("UPDATE relation SET type = value")
        conn.execute("ALTER TABLE relation DROP COLUMN value")
        for table in ("writing_rule", "chapter_summary", "note", "note_folder", "card_category"):
            conn.execute(f"DROP TABLE {table}")
        conn.execute("DELETE FROM schema_migration WHERE version > 4")
        conn.execute("UPDATE work SET schema_version = 4")
    digest = hashlib.sha256(snapshot.read_bytes()).hexdigest()

    assert brief(changes(path, old["id"], "current")) == [
        ("note", "o1", "added", []),
        ("noteFolder", "f1", "added", []),
        ("writingRule", "w1", "added", []),
    ]
    assert hashlib.sha256(snapshot.read_bytes()).hexdigest() == digest
    assert sorted(item.name for item in snapshot.parent.iterdir()) == sorted(
        [f"{old['id']}.sqlite3", "index.sqlite3"]
    )


# ---------------------------------------------------------------------------
# 手动那几份改名 / 删除
# ---------------------------------------------------------------------------


def test_rename_and_delete_only_manual_versions(tmp_path: Path) -> None:
    path = book(tmp_path)
    client = TestClient(create_app(path))
    manual = client.post("/history", json={"source": "manual", "label": "手动"}).json()
    automatic = client.post("/history", json={"source": "before-apply"}).json()

    renamed = client.patch(f"/history/{manual['id']}", json={"label": "改过名的"})
    assert renamed.status_code == 200
    assert renamed.json() == {**manual, "label": "改过名的"}
    assert {row["id"]: row["label"] for row in client.get("/history").json()}[manual["id"]] == "改过名的"

    refused = client.patch(f"/history/{automatic['id']}", json={"label": "想改"})
    assert (refused.status_code, refused.json()["error"]) == (422, "constraint_violated")
    assert "manually saved" in refused.json()["detail"]
    blank = client.patch(f"/history/{manual['id']}", json={"label": "   "})
    assert (blank.status_code, blank.json()) == (422, {"error": "constraint_violated", "detail": "manual history label is required"})
    empty = client.patch(f"/history/{manual['id']}", json={"label": ""})
    assert (empty.status_code, empty.json()["error"]) == (422, "invalid_request")
    assert client.patch("/history/nope", json={"label": "随便"}).status_code == 404
    assert {row["id"]: row["label"] for row in list_versions(path)}[automatic["id"]] == "应用变更前"

    auto_file = path / "history" / f"{automatic['id']}.sqlite3"
    refused = client.delete(f"/history/{automatic['id']}")
    assert (refused.status_code, refused.json()["error"]) == (422, "constraint_violated")
    assert auto_file.is_file()

    manual_file = path / "history" / f"{manual['id']}.sqlite3"
    assert manual_file.is_file()
    deleted = client.delete(f"/history/{manual['id']}")
    assert (deleted.status_code, deleted.json()) == (200, {"deleted": manual["id"]})
    assert not manual_file.exists()
    assert [row["id"] for row in client.get("/history").json()] == [automatic["id"]]
    assert client.delete(f"/history/{manual['id']}").status_code == 404


def test_history_list_rows_keep_their_old_fields(tmp_path: Path) -> None:
    """列表每一行只多一格 `summary`：原来那五格原样（前端 `isHistoryVersion` 照旧认）。"""
    path = book(tmp_path)
    saved = create_version(path, label="一份")
    [row] = TestClient(create_app(path)).get("/history").json()
    assert {key: value for key, value in row.items() if key != "summary"} == saved
    assert list_versions(path) == [saved]
