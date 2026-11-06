from __future__ import annotations

import json
import sqlite3
from pathlib import Path
from typing import Any

from backend.agent_tools import (
    _tool_context_list_shape,
    numbered_text,
    read_card_versions,
    read_chapter,
    read_context_list,
    read_material,
    read_plan_node,
    read_setting_card,
    without_marker,
)
from backend.context_list import build_context_list
from backend.storage import create_package, load_work

ROOT = Path(__file__).parents[2]
GOLDEN = json.loads((ROOT / "contracts/context-list-golden.json").read_text(encoding="utf-8"))


def test_context_list_golden_contract_is_not_empty() -> None:
    assert GOLDEN["cases"]


def test_context_list_matches_every_golden_case() -> None:
    for case in GOLDEN["cases"]:
        actual = build_context_list(
            GOLDEN["work"], case["focus"], case["now"], case["options"]
        )
        assert actual == case["expect"], case["id"]



def test_paragraph_markers_match_the_golden() -> None:
    """段号标记（`[N] `）前后端同一个写法：合同 `markerCases` 的期望值是前端 `numberedText` 跑出来的（`contextList.golden.test.ts` 读同一份）。
    每一行摘掉开头那一个标记就回到原文——正文里本来就以 `[3] ` 开头的那一行只摘掉加上去的那一个。"""
    cases = GOLDEN["markerCases"]["cases"]
    assert cases
    for case in cases:
        assert numbered_text(case["text"], case["first"]) == case["expect"], case["id"]
        assert "\n".join(without_marker(line) for line in case["expect"].split("\n")) == case["text"], case["id"]


def test_tail_paragraphs_reach_the_model_with_their_real_numbers() -> None:
    """「结尾几段」只截前一章的最后几段：`firstParagraph` 是那一截第一段在那一章里的段号，read_context_list 交给 AI 的那一份照它标，不从 1 数。
    期望值是前端 `renderEntry` 照同一格标出来的那几块（合同 `numberedCase`）。刀：「结尾几段」从 1 数 → 这一条和 `cases` 那一例一起红。"""
    spec = GOLDEN["numberedCase"]
    case = next(one for one in GOLDEN["cases"] if one["id"] == spec["caseId"])
    shaped = _tool_context_list_shape(build_context_list(GOLDEN["work"], case["focus"], case["now"], case["options"]), GOLDEN["work"])
    section = next(one for one in shaped["sections"] if one["id"] == "text")
    numbered = {f"text:{entry['detail']['chapterId']}": {"included": entry["included"], "text": entry["detail"]["text"]}
                for entry in section["entries"]}
    assert numbered == spec["expect"]
    assert any(entry["detail"]["firstParagraph"] > 1 for entry in section["entries"])

def test_card_entries_carry_a_field_line_per_version() -> None:
    """卡上的字段值（C2）：合同 `fieldCase` 给 world 补上「人物」的字段和沈砚的值，每个版本带一行那一刻的值（前端读同一份）。"""
    import copy

    field_case = GOLDEN["fieldCase"]
    case = next(item for item in GOLDEN["cases"] if item["id"] == field_case["caseId"])
    work = copy.deepcopy(GOLDEN["work"])
    work["cardCategories"] = field_case["cardCategories"]
    for card in work["concepts"]:
        if card["id"] in field_case["fieldValues"]:
            card["fieldValues"] = field_case["fieldValues"][card["id"]]
    actual = build_context_list(work, case["focus"], case["now"], case["options"])
    setting = next(section for section in actual["sections"] if section["id"] == "setting")
    versions = {entry["id"]: entry["detail"]["versions"] for entry in setting["entries"] if entry["id"] in field_case["expectVersions"]}
    assert versions == field_case["expectVersions"]
    # 前后两刻境界不一样；没填的「门派」不列；k5 一格都没填，没有 fields 这个键。
    assert [version["fields"] for version in versions["card:k1"]] == ["阵营：正派；境界：炼气；标签：甲、乙", "阵营：正派；境界：金丹；标签：甲、乙"]
    assert all("fields" not in version for version in versions["card:k5"])


def test_plan_entries_carry_a_field_line_from_their_lines_template() -> None:
    """计划节点的字段值（C2 B 步）：合同 `planFieldCase` 给两条线补上节点模板、给几个节点填值，「计划」段节点的条目带一行值（前端读同一份）。"""
    import copy

    plan_case = GOLDEN["planFieldCase"]
    case = next(item for item in GOLDEN["cases"] if item["id"] == plan_case["caseId"])
    work = copy.deepcopy(GOLDEN["work"])
    for line in work["lines"]:
        line["fields"] = plan_case["lineFields"].get(line["id"], [])
    for node in work["nodes"]:
        node["fieldValues"] = plan_case["nodeValues"].get(node["id"], {})
    actual = build_context_list(work, case["focus"], case["now"], case["options"])
    plan = next(section for section in actual["sections"] if section["id"] == "plan")
    details = {entry["id"]: entry["detail"] for entry in plan["entries"] if entry["id"] in plan_case["expectPlan"]}
    assert details == plan_case["expectPlan"]
    # 多选用顿号连、任意值原样；一格都没填的 n8 没有 fields 这个键。
    assert "fields" not in details["plan:n8"]


def test_writing_rules_lead_the_list_and_only_the_enabled_ones_go() -> None:
    """写作守则那一节：排在最前、只收启用的、不跟着落点变。

    合同各例已经逐字节钉住了这一节的内容；这一条钉的是**它存在**，而且是按规则存在的。
    少了它，把守则那一节整个删掉只会让合同里每一例的 expect 一起改——那时改合同就成了
    「让测试变绿」的办法，而不是改行为的记录（同 `contextList.golden.test.ts` 抬头那段）。
    """
    work = GOLDEN["work"]
    enabled = [rule for rule in work["writingRules"] if rule["enabled"]]
    disabled = [rule for rule in work["writingRules"] if not rule["enabled"]]
    assert enabled and disabled, "样本里要同时有启用和停用的守则，这条才问得出话"

    result = build_context_list(
        work, {"at": {"chapterId": "c1", "beatId": None}}, "t1"
    )
    section = result["sections"][0]
    assert section["id"] == "rule"
    assert section["title"] == "写作守则"
    assert [entry["detail"]["ruleId"] for entry in section["entries"]] == [
        rule["id"] for rule in enabled
    ]
    for rule in disabled:
        assert f"rule:{rule['id']}" not in [
            entry["id"] for entry in section["entries"]
        ]

    # 换一个落点、换一个此刻：守则是全书的，这一节一个字都不该变。
    elsewhere = build_context_list(
        work, {"at": {"chapterId": "c3", "beatId": "b5"}}, None
    )
    assert elsewhere["sections"][0] == section


def test_chapter_context_labels_use_system_number_and_unnamed_fallback() -> None:
    work = json.loads(json.dumps(GOLDEN["work"]))
    chapter = next(item for item in work["chapters"] if item["id"] == "c3")
    chapter["title"] = ""

    result = build_context_list(
        work, {"at": {"chapterId": "c3", "beatId": None}}, None
    )
    entry = next(
        item
        for section in result["sections"]
        for item in section["entries"]
        if item["id"] == "text:c3"
    )

    assert entry["title"] == "第3章 未命名（当前章）"
    assert entry["sendTitle"] == "第3章 未命名"


def test_chapter_context_labels_follow_narrative_order_not_array_order() -> None:
    work = json.loads(json.dumps(GOLDEN["work"]))
    chapters = {chapter["id"]: chapter for chapter in work["chapters"]}
    work["chapters"] = [chapters["c7"], chapters["c8"]] + [
        chapter for chapter in work["chapters"] if chapter["id"] not in {"c7", "c8"}
    ]

    result = build_context_list(
        work, {"at": {"chapterId": "c7", "beatId": None}}, None
    )
    entry = next(
        item
        for section in result["sections"]
        for item in section["entries"]
        if item["id"] == "text:c7"
    )

    assert entry["sendTitle"] == "第7章 旧档重启"


def test_migrated_bare_chapter_number_does_not_render_as_double_number(
    tmp_path: Path,
) -> None:
    package = tmp_path / "bare-number.navelstar"
    create_package(
        package,
        {
            "title": "标题迁移",
            "volumes": [],
            "chapters": [
                {"id": "c1", "position": 0, "title": "旧名", "text": "正文"}
            ],
        },
    )
    with sqlite3.connect(package / "work.sqlite3") as conn:
        conn.execute("UPDATE chapter SET title = '第三章' WHERE id = 'c1'")
        conn.execute("UPDATE work SET schema_version = 3 WHERE id = 1")
        conn.execute("DELETE FROM schema_migration WHERE version IN (4, 5)")

    migrated = load_work(package)
    assert migrated["chapters"][0]["title"] == ""
    result = build_context_list(
        migrated, {"at": {"chapterId": "c1", "beatId": None}}, None
    )
    entry = next(
        item
        for section in result["sections"]
        for item in section["entries"]
        if item["id"] == "text:c1"
    )

    assert entry["sendTitle"] == "第1章 未命名"


def test_context_list_tool_flattens_focus_arguments() -> None:
    case = GOLDEN["cases"][0]
    actual = read_context_list(
        GOLDEN["work"],
        case["focus"]["at"]["chapterId"],
        case["focus"]["at"]["beatId"],
        case["focus"].get("selection"),
        case["now"],
    )
    expected = build_context_list(GOLDEN["work"], case["focus"], case["now"])
    # 交给 AI 的那一份章正文每段行首带段号（`numbered_text`，同开场材料；单子 order-be-paragraph-markers），清单本身不带。
    chapters = [entry["detail"] for section in expected["sections"] for entry in section["entries"] if entry["detail"]["kind"] == "chapter"]
    assert chapters
    for detail in chapters:
        detail["text"] = numbered_text(detail["text"], detail["firstParagraph"])
    current = next(entry["detail"]["text"] for section in actual["sections"] for entry in section["entries"]
                   if entry["detail"]["kind"] == "chapter")
    assert current.startswith("[1] ")

    def without_entry_ids(result: dict[str, Any]) -> dict[str, Any]:
        result = json.loads(json.dumps(result))
        for section in result["sections"]:
            for entry in section["entries"]:
                entry.pop("id", None)

        added_name_keys = {"chapterTitle", "cardTitle", "materialTitle", "atTitle", "asOfTitle"}

        def strip_added_names(value: Any) -> None:
            if isinstance(value, dict):
                for key in added_name_keys:
                    value.pop(key, None)
                for child in value.values():
                    strip_added_names(child)
            elif isinstance(value, list):
                for child in value:
                    strip_added_names(child)

        strip_added_names(result)
        return result

    # 回给模型的 now 是真的此刻（这里没给，是初始）、at 是读的那一刻（就是清单照着算的那一刻，同 build_context_list 的 now）：单子
    # order-be-no-spoilers，~~读别的时刻时把那一刻报成此刻~~。这两格单独比，别的照旧逐格一样。
    assert actual.pop("now") == {"id": "origin", "title": "初始", "order": 0}
    at = actual.pop("at")
    built_at = expected.pop("now")
    assert (at["id"], at["title"]) == (built_at["id"], built_at["title"])
    assert without_entry_ids(actual) == without_entry_ids(expected)


def test_context_list_tool_ids_are_consumable_by_read_tools() -> None:
    checked = 0
    for case in GOLDEN["cases"]:
        result = read_context_list(
            GOLDEN["work"],
            case["focus"]["at"]["chapterId"],
            case["focus"]["at"]["beatId"],
            case["focus"].get("selection"),
            case["now"],
        )
        for section in result["sections"]:
            for entry in section["entries"]:
                detail = entry.get("detail", {})
                kind = detail.get("kind")
                if kind == "card":
                    observed = read_setting_card(GOLDEN["work"], entry["id"], case["now"])
                    assert observed["found"] is True, (case["id"], entry)
                elif kind == "plan":
                    observed = read_plan_node(GOLDEN["work"], entry["id"], case["now"])
                    assert observed["found"] is True, (case["id"], entry)
                elif kind == "material":
                    observed = read_material(GOLDEN["work"], entry["id"], case["now"])
                    assert observed["found"] is True, (case["id"], entry)
                elif kind == "chapter":
                    observed = read_chapter(GOLDEN["work"], entry["id"], case["now"])
                    assert observed["found"] is True, (case["id"], entry)
                else:
                    assert "id" not in entry, (case["id"], entry)
                    continue
                checked += 1
    # 68 cards + 26 materials + 32 chapters + 13 plan nodes across the 13 golden cases.
    #
    # ~~63 + 24 + 28 + 12 = 127（12 例）~~ —— 「结尾几段」那一例（单子 order-be-paragraph-markers，焦点 c4）带来
    # 5 + 2 + 4 + 1 = 12：read_context_list 不带 tailParagraphs，那一例在这里照整章走，章还是四条。
    #
    # ~~58 + 22 + 27 + 11 = 118（11 例）~~ —— 写作守则那一例（`cap` 调到 1 的那条）带来
    # 5 + 2 + 1 + 1 = 9。**守则自己一条都不在这个数里**：它们走上面那个 `else`，而那一支断的
    # 正是「没有 id」——`read_*` 工具吃不了守则 id，`_tool_context_list_shape` 因此把它摘掉。
    # 换句话说这个数涨了 9 是新增一例带来的，不是守则那一节混进了工具能吃的 id。
    #
    # If this changes, the golden contract changed and someone must notice.
    assert checked == 139


def test_outline_entries_are_available_and_carry_content() -> None:
    case = GOLDEN["cases"][0]
    result = read_context_list(
        GOLDEN["work"], case["focus"]["at"]["chapterId"],
        case["focus"]["at"]["beatId"], case["focus"].get("selection"), case["now"]
    )
    outlines = [
        entry for section in result["sections"] for entry in section["entries"]
        if entry.get("detail", {}).get("kind") == "outline"
    ]
    assert len(outlines) == 2
    assert all(entry["available"] is True for entry in outlines)
    assert {entry["detail"]["scope"] for entry in outlines} == {"volume", "chapter"}
    assert all("尚未支持" not in entry["badge"] for entry in outlines)
    assert all("id" not in entry for entry in outlines)


def test_outline_badges_use_javascript_whitespace() -> None:
    work = json.loads(json.dumps(GOLDEN["work"]))
    work["volumes"][0]["outline"] = "卷\n\u3000纲"
    work["chapters"][0]["outline"] = "章\t纲"
    result = build_context_list(
        work, {"at": {"chapterId": "c1", "beatId": None}}, None
    )
    outlines = {
        entry["detail"]["scope"]: entry
        for section in result["sections"] for entry in section["entries"]
        if entry.get("detail", {}).get("kind") == "outline"
    }
    assert outlines["volume"]["badge"] == "2 字"
    assert outlines["chapter"]["badge"] == "2 字"


def test_empty_outline_entries_are_not_available() -> None:
    case = next(
        case for case in GOLDEN["cases"]
        if case["focus"]["at"]["chapterId"] == "c8"
    )
    result = read_context_list(
        GOLDEN["work"], case["focus"]["at"]["chapterId"],
        case["focus"]["at"]["beatId"], case["focus"].get("selection"), case["now"]
    )
    outlines = [
        entry for section in result["sections"] for entry in section["entries"]
        if entry.get("detail", {}).get("kind") == "outline"
    ]
    assert len(outlines) == 2
    assert all(entry["available"] is False for entry in outlines)
    assert all(entry["included"] is False for entry in outlines)


def test_context_list_fallback_word_count_uses_javascript_whitespace() -> None:
    work = json.loads(json.dumps(GOLDEN["work"]))
    chapter = next(chapter for chapter in work["chapters"] if chapter["id"] == "c4")
    chapter["wordCount"] = 0
    chapter["text"] = "\u3000\n\t\ufeff"
    result = build_context_list(
        work,
        {"at": {"chapterId": "c4", "beatId": None}},
        None,
    )
    entry = next(
        entry for section in result["sections"] for entry in section["entries"]
        if entry["id"] == "text:c4"
    )
    assert entry["detail"]["words"] == 0
    assert entry["badge"] == "0 字"


def test_read_card_versions_defaults_to_changed_moments() -> None:
    result = read_card_versions(GOLDEN["work"], "沈砚")
    assert result["found"] is True
    assert [item["at"]["id"] for item in result["versions"]] == ["t3"]
    assert [item["projection"]["as_of"] for item in result["versions"]] == ["t3"]


def test_read_card_versions_honors_explicit_moments() -> None:
    result = read_card_versions(GOLDEN["work"], "沈砚", ["t1", "t3"])
    assert result["found"] is True
    assert [item["at"]["id"] for item in result["versions"]] == ["t1", "t3"]
    card = next(card for card in GOLDEN["work"]["concepts"] if card["title"] == "沈砚")
    assert result["versions"][0]["projection"]["text"] == card["description"]
    assert result["versions"][1]["projection"]["text"] == card["snapshots"]["t3"]
