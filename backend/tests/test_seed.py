"""The seed must be the real 《巡夜录》.

An empty seed makes every other test in this suite vacuous — `all(...)` over an
empty list is true, and a book with no chapters cannot show that the browser is
reading from the package. These assertions are what stop that from happening
again.
"""
from __future__ import annotations

from pathlib import Path

from backend.storage import load_work
from backend.text_metrics import manuscript_character_count

from .conftest import paragraph_ranges


def test_seed_holds_the_whole_sample_work(seeded: Path) -> None:
    work = load_work(seeded)
    assert work["title"] == "巡夜录"
    assert len(work["volumes"]) == 2
    assert len(work["chapters"]) == 8
    assert sum(len(chapter["beats"]) for chapter in work["chapters"]) == 6
    assert len(work["timeNodes"]) == 10
    assert len(work["lines"]) == 2
    assert len(work["nodes"]) == 8
    assert sum(len(node["textRefs"]) for node in work["nodes"]) == 11
    assert len(work["materials"]) == 2


def test_seed_holds_cards_and_unowned_panels_remain_empty(seeded: Path) -> None:
    work = load_work(seeded)
    assert len(work["concepts"]) == 5
    assert len(work["relations"]) == 2
    assert next(card for card in work["concepts"] if card["id"] == "k1")["snapshots"]["t3"]
    assert next(card for card in work["relations"] if card["id"] == "rel1")["snapshots"]["t5"]
    for field in ("revisions", "context", "candidates", "analysis", "thread"):
        assert work[field] == []


def test_timeline_keeps_nesting_and_the_empty_folder(seeded: Path) -> None:
    nodes = {node["id"]: node for node in load_work(seeded)["timeNodes"]}
    assert nodes["sf3"]["parentId"] == "sf2", "folders nest inside folders"
    assert nodes["t3"]["parentId"] == "sf3"
    # An empty folder is the case an interval representation cannot express,
    # so the seed has to carry one.
    assert nodes["sf4"]["kind"] == "folder"
    assert not [node for node in nodes.values() if node["parentId"] == "sf4"]
    roots = [node for node in nodes.values() if node["parentId"] is None]
    assert sorted(node["position"] for node in roots) == [0, 1, 2]


def test_plan_tree_is_three_levels_deep(seeded: Path) -> None:
    nodes = {node["id"]: node for node in load_work(seeded)["nodes"]}
    assert nodes["n2"]["parentId"] == "n1"
    assert nodes["n7"]["parentId"] == "n2", "n1 -> n2 -> n7 is the three-level case"
    # A middle node is still an editable arrangement, not an empty container.
    assert nodes["n2"]["body"]
    assert len(nodes["n2"]["textRefs"]) == 1


def test_one_trick_used_in_five_scattered_places(seeded: Path) -> None:
    n8 = next(node for node in load_work(seeded)["nodes"] if node["id"] == "n8")
    assert len(n8["textRefs"]) == 5
    assert [ref["position"] for ref in n8["textRefs"]] == [0, 1, 2, 3, 4]
    # Each place sits at its own story time — the case a single node-level
    # 对应时间 cannot express.
    assert [ref["timePointId"] for ref in n8["textRefs"]] == ["t1", "t2", "t3", "t4", None]
    spanning = n8["textRefs"][2]
    assert spanning["from"]["chapterId"] == "c3"
    assert spanning["to"]["chapterId"] == "c4", "a ref may span two chapters"


def test_unwritten_node_still_sits_in_story_time(seeded: Path) -> None:
    n6 = next(node for node in load_work(seeded)["nodes"] if node["id"] == "n6")
    assert n6["textRefs"] == []
    assert n6["timePointId"] == "t5"


def test_beats_carry_colour_tail_and_a_nullable_range(seeded: Path) -> None:
    chapters = {c["id"]: c for c in load_work(seeded)["chapters"]}
    beats = {beat["id"]: beat for chapter in chapters.values() for beat in chapter["beats"]}
    assert beats["b1"]["color"] == "#5b8def"
    assert beats["b1"]["tailFollowing"] is False
    assert beats["b2"]["tailFollowing"] is True, "the last beat of a chapter follows the tail"
    # A range that could not be placed is null, not a zero-width span.
    assert beats["b2"]["range"] is None
    assert beats["b6"]["range"] == {"start": 105, "end": 242}


def test_stored_beat_ranges_are_already_paragraph_aligned(seeded: Path) -> None:
    """Stored ranges are the aligned ones (design 1.3).

    The front end aligns fixture-era character offsets to paragraphs when it
    loads. Once the offsets live in the package they must already be aligned,
    otherwise the read path would have to keep re-aligning forever.
    """
    for chapter in load_work(seeded)["chapters"]:
        paragraphs = paragraph_ranges(chapter["text"])
        starts = {start for start, _ in paragraphs}
        ends = {end for _, end in paragraphs}
        previous_end = 0
        for beat in chapter["beats"]:
            span = beat["range"]
            if span is None:
                continue
            assert span["start"] in starts, f"{beat['id']} starts mid-paragraph"
            assert span["end"] in ends, f"{beat['id']} ends mid-paragraph"
            assert span["start"] < span["end"]
            assert span["start"] >= previous_end, f"{beat['id']} reclaims an earlier paragraph"
            previous_end = span["end"]


def test_paragraph_ranges_mirror_splits_on_a_single_newline() -> None:
    """回车即分段——这条镜像必须跟 `manuscriptParagraphRanges` 一起动。

    上面那条对齐测试拦不住镜像漂移:种子正文里一个单独的 `\n` 都没有,
    所以切分规则怎么改它都是绿的。没有这一条,镜像悄悄跟前端分家也没人知道。
    """
    typed = "第一行文字\n第二行文字\n第三行文字\n第四行文字"
    assert paragraph_ranges(typed) == [(0, 5), (6, 11), (12, 17), (18, 23)]

    blank_separated = "第一行文字\n\n第二行文字"
    assert paragraph_ranges(blank_separated) == [(0, 5), (7, 12)]


def test_word_count_is_computed_and_never_stored(seeded: Path) -> None:
    chapters = {c["id"]: c for c in load_work(seeded)["chapters"]}
    for chapter in chapters.values():
        assert chapter["wordCount"] == manuscript_character_count(chapter["text"])
    assert chapters["c3"]["wordCount"] > 0
    assert chapters["c4"]["wordCount"] == 0, "an unwritten chapter counts zero"
