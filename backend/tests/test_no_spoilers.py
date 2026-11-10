"""AI 不剧透：读工具照此刻那一套算故事时间、不报此刻之后的东西（单子 order-be-no-spoilers，EXP-BATCH4 单 15 · I1 / I3 / I4，作者 11-03「按建议派」）。

样例书（《巡夜录》）：c1–c3 自己钉了 t1–t3；c4–c8 没钉，故事时间靠计划引用、继承、顺延推出来——c4、c5 是 t3，c6、c7 是 t4，c8 是 t5
（同前端 `currentStoryTime`、后端 `context_list._current_story_time`）。读工具都走注册的那个工具函数（`agent.*_tool`），交接包走 `writer.build_package`。

- 一（I1）：此刻 t3，c6、c8 里有沈砚——read_card 出场那两章 after_now、first 是 c1 不是 c6；search / read_chapter / read_plan_node 报推出来的时间；
  真推不出来的章说「未标注」。
- 二（I3）：此刻 t1 读沈砚，关系里没有 t3 才有的「怀疑」、找「录事」的候选里没有 t1 还没登场的程录事（只说有几条没列）；按 t5 读时 now 还是 t1、
  t5 报成 at；read_context_list 同。
- 三（I4）：此刻 t3、作者在 c3：找沈砚的说话范例不出 c8 那句、写 c3 的正文模型那一份里也没有；lookup_name 的 last 不在此刻之后；
  read_open_threads 不填章号不报此刻之后才埋的事。
"""
from __future__ import annotations

import asyncio
import copy
import sqlite3
from contextlib import closing
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest

import backend.agent as agent_module
import backend.writer as writer_module
from backend.organizer import Organizer
from backend.storage import create_package, load_work

from .test_threads_map import _Clock, _drain, _Index, _index, _settings, _text, model

__all__ = ["model"]

SPOILER = "「程录事，墨点是你点的，人也是你杀的。」沈砚说。"


def _ctx(package: Path, work: dict[str, Any], now: str | None, focus: dict[str, Any]) -> Any:
    deps = agent_module.AgentDeps(work=work, now_time_id=now, focus=focus, package=str(package),
                                  thread_id="no-spoilers", round_id="no-spoilers")
    return cast(Any, SimpleNamespace(deps=deps))


def _with_texts(seeded: Path) -> dict[str, Any]:
    """样例书在手上的那一份（不写盘）：c6、c8 里有沈砚。"""
    work = load_work(seeded)
    for chapter in work["chapters"]:
        if chapter["id"] == "c6":
            chapter["text"] = "对质那夜，沈砚当众拆穿了程录事。"
        if chapter["id"] == "c8":
            chapter["text"] = "沈砚认出了那张纸。"
    return work


# —— 一、读工具的故事时间照此刻那一套推（I1） ——

def test_appearances_after_now_follow_the_story_time_the_app_derives(seeded: Path) -> None:
    ctx = _ctx(seeded, _with_texts(seeded), "t3", {"kind": "chapter", "id": "c3"})
    hits = agent_module.read_card_tool(ctx, id="k1", at="now", include=["appearances"])["appearances"]["hits"]
    status = {hit["chapter_id"]: hit["status"] for hit in hits}
    # 变异点：照旧只看章自己钉的 timePointId，c6、c8 成了 before_now、c6 还成了「第一次出场」。
    assert status["c6"] == "after_now" and status["c8"] == "after_now"
    assert status["c1"] == "before_now" and status["c3"] == "before_now"
    first = next(hit for hit in hits if hit.get("first"))
    latest = next(hit for hit in hits if hit.get("latest"))
    assert first["chapter_id"] == "c1" and latest["chapter_id"] == "c3"
    # 按故事里的先后排：c1（t1）、c3（t3）、c6（t4）、c8（t5）。
    assert list(dict.fromkeys(hit["chapter_id"] for hit in hits)) == ["c1", "c3", "c6", "c8"]


def test_search_read_chapter_and_plan_node_report_the_derived_time(seeded: Path) -> None:
    ctx = _ctx(seeded, _with_texts(seeded), "t3", {"kind": "chapter", "id": "c3"})
    search = agent_module.search_manuscript_tool(ctx, query="沈砚", limit=20)
    times = {hit["chapter_id"]: hit["time"]["id"] for hit in search["hits"]}
    # 变异点：照旧只看章自己钉的，c6、c8 是「初始」。
    assert times["c6"] == "t4" and times["c8"] == "t5" and times["c1"] == "t1"
    chapter = asyncio.run(agent_module.read_chapter_tool(ctx, chapter_id="c6"))
    assert chapter["time"] == {"id": "t4", "title": "南市火后", "order": 5}
    node = agent_module.read_plan_node_tool(ctx, title_or_id="n8")
    refs = {ref["from"]["chapterId"]: ref["time_point"]["id"] for ref in node["text_refs"]}
    assert refs["c8"] == "t5" and refs["c6"] == "t4" and refs["c1"] == "t1"
    # 写进的那几章按此刻分两半：c6（t4）、c8（t5）在此刻之后，正文里写了也还没发生。
    assert node["message"] == ("已经写进正文：入司、名册、青绫纸、南市；此刻之后的章里写到：对质、认纸"
                               "（那几章在此刻之后，正文里写了也还没发生，不当成已经发生的事）")


def test_a_chapter_whose_time_cannot_be_derived_says_untimed(seeded: Path) -> None:
    """排在所有标了时间的章前面、也没有计划引用盖住的一章：推不出来——说「未标注」，不说「初始」。"""
    work = _with_texts(seeded)
    first = work["chapters"][0]
    work["chapters"].insert(0, {**copy.deepcopy(first), "id": "c0", "title": "楔子", "position": -1, "timePointId": None,
                                "beats": [], "text": "沈砚还没入司。"})
    ctx = _ctx(seeded, work, "t3", {"kind": "chapter", "id": "c3"})
    search = agent_module.search_manuscript_tool(ctx, query="沈砚还没入司", limit=5)
    (hit,) = [hit for hit in search["hits"] if hit["chapter_id"] == "c0"]
    # 变异点：推不出来照旧写「初始」。
    assert hit["time"] == {"id": None, "title": "未标注", "order": None}
    chapter = asyncio.run(agent_module.read_chapter_tool(ctx, chapter_id="c0"))
    assert chapter["time"] == {"id": None, "title": "未标注", "order": None}


# —— 二、read_card 不列此刻还不存在的（I3） ——

def test_at_t1_the_card_lists_no_later_relation_and_no_later_candidate(seeded: Path) -> None:
    ctx = _ctx(seeded, load_work(seeded), "t1", {"kind": "chapter", "id": "c1"})
    card = agent_module.read_card_tool(ctx, id="k1", at="now")
    # 变异点：关系不按时刻，t3 才有的「沈砚 →怀疑→ 程录事」也列着。
    assert [relation["id"] for relation in card["relations"]] == ["rel2"]
    assert all("怀疑" not in relation["title"] and "程录事" not in relation["title"] for relation in card["relations"])
    assert card["relations"][0]["state"] == "active"
    assert card["relations_later_note"] == "另有 1 条关系在「入司夜」还没有，没列；要看就按它开始之后的时间点读（at）"
    missing = agent_module.read_card_tool(ctx, id="录事", at="now")
    titles = [candidate["title"] for candidate in missing["candidates"]]
    assert missing["found"] is False and not any("程录事" in title for title in titles), titles
    assert missing["candidates_hidden_note"] == "另有 2 张卡在「入司夜」还没登场，没列；要看就按它登场之后的时间点读（at）"
    # 读到 t3 时那一条在：要看以后的按以后的时刻读。
    later = agent_module.read_card_tool(ctx, id="k1", at="t3")
    assert {relation["id"] for relation in later["relations"]} == {"rel1", "rel2"}


def test_reading_at_t5_keeps_the_real_now_and_reports_t5_as_at(seeded: Path) -> None:
    ctx = _ctx(seeded, load_work(seeded), "t1", {"kind": "chapter", "id": "c1"})
    card = agent_module.read_card_tool(ctx, id="k1", at="t5")
    # 变异点：at 照旧报成此刻（now 成了 t5）。
    assert card["now"] == {"id": "t1", "title": "入司夜", "order": 2}
    assert card["at"] == {"id": "t5", "title": "结案前夜", "order": 6}
    assert card["message"] == "这是按「结案前夜」读的，在此刻「入司夜」之后：那时的样子正文里还没发生，不当成已经发生的事"
    listing = agent_module.read_context_list_tool(ctx, chapter_id="c1", at="t5")
    assert listing["now"] == {"id": "t1", "title": "入司夜", "order": 2}
    assert listing["at"] == {"id": "t5", "title": "结案前夜", "order": 6}
    # 读的就是此刻：照旧，now 和 at 一样、不多那一句。
    same = agent_module.read_card_tool(ctx, id="k1", at="now")
    assert same["now"] == same["at"] == {"id": "t1", "title": "入司夜", "order": 2} and "message" not in same


# —— 三、说话范例、lookup_name、read_open_threads 照此刻（I4） ——

def _spoiler_in_c8(seeded: Path) -> dict[str, Any]:
    """书里（写盘：名字表、说话范例读的是书）第 8 章有一句结局的话。"""
    with closing(sqlite3.connect(seeded / "work.sqlite3")) as conn:
        conn.execute("UPDATE chapter SET text=? WHERE id='c8'", (f"沈砚把青绫纸按在案上。\n{SPOILER}",))
        conn.commit()
    return load_work(seeded)


def test_style_examples_take_nothing_from_after_now(seeded: Path) -> None:
    work = _spoiler_in_c8(seeded)
    ctx = _ctx(seeded, work, "t3", {"kind": "chapter", "id": "c3"})
    found = agent_module.find_style_examples_tool(ctx, name="沈砚", limit=5)
    chapters = [hit["chapter_id"] for hit in found["hits"]]
    # 变异点：照旧取全书最后几章，c8 那句排在第一。
    assert "c8" not in chapters and not any("人也是你杀的" in hit["excerpt"] for hit in found["hits"]), found["hits"]
    assert chapters and chapters[0] == "c3"
    assert found["cut_note"].startswith("只从此刻之前（含此刻所在那一章）的章里取，近的在前")


@pytest.mark.parametrize("where", ["c3", "after-c3"])
def test_the_writer_package_for_a_spot_in_or_after_c3_has_no_line_from_after_it(seeded: Path, where: str) -> None:
    work = _spoiler_in_c8(seeded)
    c3 = next(chapter for chapter in work["chapters"] if chapter["id"] == "c3")
    first = c3["text"].split("\n")[0]
    spot: dict[str, Any] = (
        {"action": "insert_after", "chapter_id": "c3", "after_paragraph": 1, "head": first[:12], "volume_id": None, "after_id": None, "title": None}
        if where == "c3" else
        {"action": "new_chapter", "chapter_id": None, "after_paragraph": None, "head": None, "volume_id": c3.get("volumeId"), "after_id": "c3",
         "title": "接着写"}
    )
    handoff = writer_module.Handoff(
        **spot, from_paragraph=None, to_paragraph=None, goal="沈砚拆信", viewpoint="沈砚", characters=("沈砚",), length=None,
        avoid=(), refs=(), approach="照交接", details=(), open_questions=(), rationale="",
    )
    built = writer_module.build_package(handoff, package=str(seeded), thread_id="no-spoilers", work=work, book=work,
                                        context_text="", author_words=[])
    style = next(block.text for block in built.blocks if block.label == writer_module.STYLE_LABEL)
    # 变异点：照旧取全书最后几章，第 8 章那句「人也是你杀的」进了【说话的样子】。
    assert "人也是你杀的" not in style and "第 8 章" not in style, style
    assert "第 3 章《青绫纸》" in style


def test_lookup_name_last_is_not_after_now(seeded: Path) -> None:
    work = _spoiler_in_c8(seeded)
    ctx = _ctx(seeded, work, "t3", {"kind": "chapter", "id": "c3"})
    found = agent_module.lookup_name_tool(ctx, name="沈砚")
    # 变异点：照旧是全书最后一次（第 8 章）。
    assert found["last"]["chapter_id"] == "c3", found["last"]
    assert found["first"]["chapter_id"] == "c1"
    assert "c8" not in {one["chapter_id"] for one in found["occurrences"]}
    assert found["later_count"] >= 1 and found["count"] == len(found["occurrences"]) + found["later_count"]


# 一本记过账的书：五章，c1 钉 t1、c3 钉 t2、c5 钉 t3（c2 继承 t1、c4 继承 t2）。此刻 t2、作者在 c3：c4 也在 t2 但排在 c3 后面，算之后。
def _ledger_book(tmp_path: Path) -> Path:
    package = tmp_path / "账.navelstar"
    pins = {"c1": "t1", "c3": "t2", "c5": "t3"}
    create_package(package, {
        "title": "账", "volumes": [],
        "timeNodes": [{"id": f"t{n}", "kind": "point", "parentId": None, "position": n, "title": f"第{n}刻", "description": ""} for n in (1, 2, 3)],
        "chapters": [{"id": f"c{n}", "volumeId": None, "position": n - 1, "title": f"第{n}章", "text": _text(f"c{n}"),
                      "timePointId": pins.get(f"c{n}"), "beats": []} for n in range(1, 6)],
    })
    for n in range(1, 6):
        _index(package, f"c{n}")
    _index(package, "c2", opened=[("玉佩是谁留下的", 2)])
    _index(package, "c4", opened=[("门外那个人是谁", 3)])
    return package


def test_read_open_threads_without_a_chapter_does_not_report_threads_planted_after_now(tmp_path: Path, model: _Index) -> None:
    _settings()
    package = _ledger_book(tmp_path)
    assert _drain(Organizer(package, clock=_Clock())) > 0
    ctx = _ctx(package, load_work(package), "t2", {"kind": "chapter", "id": "c3"})
    default = agent_module.read_open_threads_tool(ctx, None, None)
    # 变异点：照旧读到账记到的那一章，c4 才埋的「门外那个人是谁」也报成埋下了、还没回收。
    assert [one["text"] for one in default["open"]] == ["玉佩是谁留下的"]
    assert default["as_of"]["number"] == 3
    assert default["position_note"].startswith("没填章号，按此刻算到第 3 章为止")
    # 填了更后面的章号照填的读；此刻之后埋下的那一件标出来。
    explicit = agent_module.read_open_threads_tool(ctx, 5, None)
    marks = {one["text"]: one.get("status") for one in explicit["open"]}
    assert marks == {"玉佩是谁留下的": None, "门外那个人是谁": "after_now"}


# —— CONTROL 11-06 定 SPOIL「留下的」① ②（b621e82 之后补的一笔） ——

WHOLE_BOOK = {"kind": "work"}


def test_with_now_empty_style_examples_cut_by_chapter_order_or_take_the_whole_book(seeded: Path) -> None:
    """①：此刻空着时不按故事时间截——作者在 c3：按章的先后截到 c3（含），c3 在前；不在哪一章：全书都取，书里靠后的（c8）在前。"""
    work = _spoiler_in_c8(seeded)
    in_c3 = agent_module.find_style_examples_tool(_ctx(seeded, work, None, {"kind": "chapter", "id": "c3"}), name="沈砚", limit=5)
    # 变异点：此刻空着照旧当故事开始之前，一条都不给。
    assert in_c3["found"] is True and in_c3["hits"][0]["chapter_id"] == "c3"
    assert {hit["chapter_id"] for hit in in_c3["hits"]} <= {"c1", "c2", "c3"}
    assert in_c3["cut_note"].startswith("此刻空着：按章的先后，只从作者所在那一章和它前面的章里取，近的在前")
    anywhere = agent_module.find_style_examples_tool(_ctx(seeded, work, None, WHOLE_BOOK), name="沈砚", limit=5)
    assert anywhere["hits"][0]["chapter_id"] == "c8"
    assert anywhere["cut_note"] == "此刻空着、作者也不在哪一章：全书都取，书里靠后的在前"


def test_with_now_empty_lookup_name_counts_up_to_the_authors_chapter_or_the_whole_book(seeded: Path) -> None:
    work = _spoiler_in_c8(seeded)
    in_c3 = agent_module.lookup_name_tool(_ctx(seeded, work, None, {"kind": "chapter", "id": "c3"}), name="沈砚")
    # 变异点：此刻空着照旧一条都不给，first / last 是空的。
    assert in_c3["first"]["chapter_id"] == "c1" and in_c3["last"]["chapter_id"] == "c3"
    anywhere = agent_module.lookup_name_tool(_ctx(seeded, work, None, WHOLE_BOOK), name="沈砚")
    assert anywhere["last"]["chapter_id"] == "c8" and "later_count" not in anywhere


def test_with_now_empty_read_open_threads_reads_up_to_the_authors_chapter_or_the_whole_ledger(tmp_path: Path, model: _Index) -> None:
    _settings()
    package = _ledger_book(tmp_path)
    assert _drain(Organizer(package, clock=_Clock())) > 0
    in_c3 = agent_module.read_open_threads_tool(_ctx(package, load_work(package), None, {"kind": "chapter", "id": "c3"}), None, None)
    # 变异点：此刻空着照旧当故事开始之前，一件都不算。
    assert [one["text"] for one in in_c3["open"]] == ["玉佩是谁留下的"] and in_c3["as_of"]["number"] == 3
    anywhere = agent_module.read_open_threads_tool(_ctx(package, load_work(package), None, WHOLE_BOOK), None, None)
    assert [one["text"] for one in anywhere["open"]] == ["玉佩是谁留下的", "门外那个人是谁"]


def test_an_appearance_at_the_same_time_but_after_the_authors_chapter_is_after_now(seeded: Path) -> None:
    """②：此刻 t3、作者在 c3——c4 也挂在 t3、排在 c3 后面，出场标 after_now，latest 还是 c3；作者不在哪一章时只看故事时间，c4 是 before_now、latest。"""
    work = _with_texts(seeded)
    for chapter in work["chapters"]:
        if chapter["id"] == "c4":
            chapter["text"] = "南市那场火，沈砚到得最晚。"
    in_c3 = agent_module.read_card_tool(_ctx(seeded, work, "t3", {"kind": "chapter", "id": "c3"}), id="k1", at="now", include=["appearances"])
    hits = in_c3["appearances"]["hits"]
    status = {hit["chapter_id"]: hit["status"] for hit in hits}
    # 变异点：同一个时间点上排在作者那一章后面的章照旧 before_now（出场只看故事时间）。
    assert status["c4"] == "after_now" and status["c3"] == "before_now"
    assert next(hit for hit in hits if hit.get("latest"))["chapter_id"] == "c3"
    anywhere = agent_module.read_card_tool(_ctx(seeded, work, "t3", WHOLE_BOOK), id="k1", at="now", include=["appearances"])["appearances"]["hits"]
    assert {hit["chapter_id"]: hit["status"] for hit in anywhere}["c4"] == "before_now"
    assert next(hit for hit in anywhere if hit.get("latest"))["chapter_id"] == "c4"


# —— 四、读设定卡各版、字段变化：此刻之后的标出来，回包总带此刻（EXP-BATCH10 单 28 · R9，单子 order-be-versions-now） ——
# ~~每一版只有 at {id, title, order}、field_changes 全部时间点都列不看此刻、只带 versions 时回包没有 now~~：作者给后面的时刻写了设定（t5「结案前夜」），
# 模型分不出哪一版是现在，可能拿最后那一版当现状写进正文、提议。不藏（做规划时要看后面的设定），标出来；比法走 `story_position.point_status`。

FACTION_FIELD, REALM_FIELD = "01JC2A00000000000000000901", "01JC2A00000000000000000902"
LATER_VERSION = "已查明凶手，结案前夜当众拆穿。"


def _versioned(seeded: Path) -> dict[str, Any]:
    """沈砚 k1：t1 / t3 / t5 各一版描述；人物分类加两格字段，最初那一份写阵营、t1 起境界炼气、t5 起境界金丹。走真路由写盘、再读回来。"""
    from fastapi.testclient import TestClient

    from backend.app import create_app

    client = TestClient(create_app(seeded))
    category = next(row for row in client.get("/card-categories").json()["cardCategories"] if row["kind"] == "concept" and row["name"] == "人物")
    fields = [{"id": FACTION_FIELD, "name": "阵营", "type": "text", "options": []}, {"id": REALM_FIELD, "name": "境界", "type": "text", "options": []}]
    assert client.patch(f"/card-categories/{category['id']}", json={"fields": fields}).status_code == 200
    for time_id, text in (("t1", "入司那夜的沈砚。"), ("t3", "青绫抵司时的沈砚。"), ("t5", LATER_VERSION)):
        assert client.put("/cards/concept/k1/text", json={"timePointId": time_id, "text": text}).status_code == 200
    field_writes: list[tuple[str | None, dict[str, str]]] = [(None, {FACTION_FIELD: "巡夜司"}), ("t1", {REALM_FIELD: "炼气"}), ("t5", {REALM_FIELD: "金丹"})]
    for at_id, values in field_writes:
        assert client.put("/cards/concept/k1/field-values", json={"timePointId": at_id, "values": values}).status_code == 200
    return load_work(seeded)


def _statuses(read: dict[str, Any]) -> tuple[dict[str, str], list[tuple[str, str]]]:
    """（各版：时间点 → 标记，字段变化：按先后（时间点, 标记））。"""
    return ({version["at"]["id"]: version["status"] for version in read["versions"]},
            [(change["at"]["id"], change["status"]) for change in read["field_changes"]])


@pytest.mark.parametrize("include", [["versions"], ["current", "versions"]])
def test_card_versions_and_field_changes_mark_after_now_and_the_reply_carries_now(seeded: Path, include: list[str]) -> None:
    """此刻 t3、作者在 c3：t5 那一版、t5 那一处字段变化标此刻之后；t3 那一版标此刻；t1、最初那一份标此刻之前。只带 versions 也带 now，同 current 那一份。"""
    ctx = _ctx(seeded, _versioned(seeded), "t3", {"kind": "chapter", "id": "c3"})
    current_now = agent_module.read_card_tool(ctx, id="k1", at="now", include=["current"])["now"]
    assert current_now["id"] == "t3"

    read = agent_module.read_card_tool(ctx, id="k1", at="now", include=include)

    # 变异点：只带 versions 时照旧没有 now。
    assert read["now"] == current_now
    versions, changes = _statuses(read)
    # 变异点：各版照旧不标；field_changes 照旧不标。
    assert versions == {"t1": "before_now", "t3": "now", "t5": "after_now"}
    assert changes == [("origin", "before_now"), ("t1", "before_now"), ("t5", "after_now")]
    later = next(version for version in read["versions"] if version["at"]["id"] == "t5")
    assert later["projection"]["text"] == LATER_VERSION, "不藏：此刻之后那一版照样给，只是标出来"
    assert read["field_changes"][-1]["fields"] == {"境界": "金丹"}


def test_card_versions_picked_by_version_at_ids_are_marked_too(seeded: Path) -> None:
    """`version_at_ids` 只看 t5：那一版照样标此刻之后；点名初始、此刻那两版：初始此刻之前、t3 就在此刻（"now" 照样换成此刻）。"""
    ctx = _ctx(seeded, _versioned(seeded), "t3", {"kind": "chapter", "id": "c3"})
    only_later = agent_module.read_card_tool(ctx, id="k1", at="now", include=["versions"], version_at_ids=["t5"])
    assert [(version["at"]["id"], version["status"]) for version in only_later["versions"]] == [("t5", "after_now")]
    named = agent_module.read_card_tool(ctx, id="k1", at="now", include=["versions"], version_at_ids=["origin", "now"])
    assert [(version["at"]["id"], version["status"]) for version in named["versions"]] == [("origin", "before_now"), ("t3", "now")]


@pytest.mark.parametrize("now", [None, "t-gone"])
@pytest.mark.parametrize("focus", [{"kind": "chapter", "id": "c3"}, WHOLE_BOOK], ids=["in-c3", "whole-book"])
def test_with_now_empty_card_versions_say_now_unset_not_after_now(seeded: Path, now: str | None, focus: dict[str, Any]) -> None:
    """此刻空着（前端没发此刻，或者认不出那个时间点）：同 `story_position` 此刻空着那一条，不按故事时间截——挂在时间点上的各版、字段变化标 now_unset
    （分不出发生没有），~~当成故事开始之前、一律此刻之后~~，也不当成都已经发生；最初那一份照样此刻之前。作者在不在哪一章都一样（各版挂的是时间点，不是章）。
    回包照样带 now，同 current 那一份。"""
    ctx = _ctx(seeded, _versioned(seeded), now, focus)
    read = agent_module.read_card_tool(ctx, id="k1", at="now", include=["versions"])
    assert read["now"] == agent_module.read_card_tool(ctx, id="k1", at="now", include=["current"])["now"]
    versions, changes = _statuses(read)
    # 变异点：另起一份比法、按 at 的 order 直接比——此刻空着时 now 写成初始（order 0），t1 / t3 / t5 全成了此刻之后。
    assert versions == {"t1": "now_unset", "t3": "now_unset", "t5": "now_unset"}
    assert changes == [("origin", "before_now"), ("t1", "now_unset"), ("t5", "now_unset")]


def test_read_card_carries_now_whatever_it_includes(seeded: Path) -> None:
    """只带出场、只带别名也带 now（同 current 那一份）。"""
    ctx = _ctx(seeded, _versioned(seeded), "t3", {"kind": "chapter", "id": "c3"})
    current_now = agent_module.read_card_tool(ctx, id="k1", at="now", include=["current"])["now"]
    for include in (["appearances"], ["aliases_terms"], ["versions", "appearances", "aliases_terms"]):
        assert agent_module.read_card_tool(ctx, id="k1", at="now", include=include)["now"] == current_now, include


def test_read_card_tells_the_model_what_the_version_marks_mean() -> None:
    """工具说明里写着各版、字段变化的标记是什么、此刻之后的不当现状用（模型读的就是这几句）。"""
    agent_module._agent = None
    tool = agent_module._get_agent()._function_toolset.tools["read_card"]
    include = tool.function_schema.json_schema["properties"]["include"]["description"]
    for phrase in ("before_now", "after_now", "now_unset", "不当成现状用"):
        assert phrase in include, phrase
    assert "回包总带 now" in tool.description and "after_now" in tool.description
