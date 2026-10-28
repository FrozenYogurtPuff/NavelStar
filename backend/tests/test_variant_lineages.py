from __future__ import annotations

import json
import re
import sqlite3
from collections.abc import Callable
from pathlib import Path
from typing import Any, cast

import pytest

import backend.change_set as change_set_module
from backend.agent_tools import (
    propose_beat_add,
    propose_beat_fields,
    propose_beat_merge,
    propose_beat_move,
    propose_beat_range,
    propose_beat_remove,
    propose_beat_split,
    propose_card_category,
    propose_card_existence,
    propose_card_field_values,
    propose_card_remove,
    propose_card_type,
    propose_chapter_add,
    propose_chapter_merge,
    propose_chapter_move,
    propose_chapter_remove,
    propose_chapter_rename,
    propose_chapter_split,
    propose_description_change,
    propose_material_add,
    propose_material_edit,
    propose_material_move,
    propose_material_remove,
    propose_note_add,
    propose_note_edit,
    propose_note_folder_add,
    propose_note_folder_move,
    propose_note_folder_remove,
    propose_note_folder_rename,
    propose_note_move,
    propose_note_remove,
    propose_outline,
    propose_plan_node_add,
    propose_plan_node_move,
    propose_plan_node_remove,
    propose_plan_node_set_title,
    propose_relation_add,
    propose_relation_remove,
    propose_story_line,
    propose_text_change,
    propose_text_ref_add,
    propose_text_ref_remove,
    propose_text_ref_update,
    propose_time_folder_add,
    propose_time_folder_dissolve,
    propose_time_point_add,
    propose_time_point_move,
    propose_time_point_remove,
    propose_time_point_rename,
    propose_volume,
    propose_work_title,
    propose_writing_rule,
    propose_writing_rule_edit,
    propose_writing_rule_remove,
)
from backend.card_categories import create_category, update_category
from backend.change_set import (
    append_item,
    derived_from_item,
    get_item,
    revert_status,
    update_status,
)
from backend.manuscript import create_volume
from backend.materials import create_material
from backend.notes import create_note, create_note_folder
from backend.plan import create_story_line
from backend.storage import load_work
from backend.writing_rules import create_writing_rule

Proposal =Callable[[str, str, str, int], dict[str, Any]]

EMPTY_LINE = "01M3T11000000000000000000A"
EMPTY_VOLUME = "01M3T11000000000000000000B"


def _empty_line(package: str) -> str:
    """Removal is only for an empty story line, and the sample has none."""
    if not any(line["id"] == EMPTY_LINE for line in load_work(package)["lines"]):
        create_story_line(package, {"id": EMPTY_LINE, "position": 0, "title": "空线", "color": "#5b8def"})
    return EMPTY_LINE


def _empty_volume(package: str) -> str:
    if not any(volume["id"] == EMPTY_VOLUME for volume in load_work(package)["volumes"]):
        create_volume(package, {"id": EMPTY_VOLUME, "position": 0, "title": "空卷"})
    return EMPTY_VOLUME


# 笔记那八类（G 单，10-15）：样例书里一条笔记、一个文件夹都没有，用到时先建（同上面那条空线）。两个文件夹都在最外层、都是空的。
NOTE = "01M3T11000000000000000000G"
FOLDER = "01M3T11000000000000000000D"
OTHER_FOLDER = "01M3T11000000000000000000E"


def _notebook(package: str) -> str:
    work = load_work(package)
    if not work["noteFolders"]:
        create_note_folder(package, {"id": FOLDER, "title": "旧稿"})
        create_note_folder(package, {"id": OTHER_FOLDER, "title": "杂记"})
    if not work["notes"]:
        create_note(package, {"id": NOTE, "body": "旧案线索\n内库那一夜。"})
    return package


# 删参考资料（H 单，10-15）只对 ULID 的资料开放（样例自带的 m1 / m2 删了撤回建不回同一个 id），用到时先建一份。
REMOVABLE_MATERIAL = "01M3T11000000000000000000M"


def _removable_material(package: str) -> str:
    if not any(material["id"] == REMOVABLE_MATERIAL for material in load_work(package)["materials"]):
        create_material(package, {"id": REMOVABLE_MATERIAL, "position": 2, "title": "要删的资料", "useWhen": "", "body": ""})
    return REMOVABLE_MATERIAL


# 改 / 删写作守则（F 单，10-15）：样例书里一条守则都没有，用到时先建一条。
RULE = "01JF00000000000000000000RV"


def _rule(package: str) -> str:
    if not any(rule["id"] == RULE for rule in load_work(package)["writingRules"]):
        create_writing_rule(package, "第三人称叙事。", RULE)
    return RULE


REALM_FIELD = "01JC2A00000000000000000002"
EMPTY_CATEGORY = "01M3T110000000000000000CA9"


def _category(package: str, name: str) -> str:
    """样书里概念卡那一类叫 `name` 的分类的 id（设定卡分类工具，作者 10-14）。"""
    return str(next(item for item in load_work(package)["cardCategories"] if item["kind"] == "concept" and item["name"] == name)["id"])


def _empty_category(package: str) -> str:
    """删分类只对没卡在用的开放，样书里的分类都有卡：先建一个空的。"""
    if not any(item["id"] == EMPTY_CATEGORY for item in load_work(package)["cardCategories"]):
        create_category(package, "concept", "空分类", category_id=EMPTY_CATEGORY)
    return EMPTY_CATEGORY


def _realm_field_values(package: str, thread_id: str, round_id: str, version: int) -> dict[str, Any]:
    """「人物」分类先有一个任意值字段「境界」（C2），再提「从最初那一份起改境界」：同一张卡同一刻同一格的两版互为替代。"""
    people = next(item for item in load_work(package)["cardCategories"] if item["kind"] == "concept" and item["name"] == "人物")
    if not people["fields"]:
        update_category(package, people["id"], {"fields": [{"id": REALM_FIELD, "name": "境界", "type": "text", "options": []}]})
    return propose_card_field_values(package, thread_id, round_id, "k1", "origin", {"境界": f"金丹{version}"}, "r")


def _proposal_cases() -> dict[str, Proposal]:
    return {
        "text.replace": lambda p, t, r, v: propose_text_change(p, t, r, "c1", "沈砚", f"沈砚改{v}", "r", "t1"),
        "text.insert": lambda p, t, r, v: propose_text_change(p, t, r, "c1", "", f"新增正文{v}", "r", "t1"),
        "plan.node.body": lambda p, t, r, v: propose_description_change(p, t, r, {"type": "plan.node", "id": "n1"}, f"节点正文{v}", "r"),
        "card.add": lambda p, t, r, v: {"item": append_item(p, thread_id=t, round_id=r, kind="card.add", target={"kind": "concept", "id": f"k{v}"}, payload={"id": f"k{v}", "title": f"新人{v}", "type": "人物", "description": "", "exists_from": None, "exists_until": None}, rationale="r", base={})},
        "card.description": lambda p, t, r, v: propose_description_change(p, t, r, {"kind": "concept", "id": "k1"}, f"人物说明{v}", "r", at="origin"),
        "time.point.rename": lambda p, t, r, v: propose_time_point_rename(p, t, r, "t1", f"入司夜{v}", f"说明{v}", "r"),
        # ~~t2 挪到 sf2 里 t1 后面~~：它本来就在那儿，挪完没变，提议那一刻就拒（单子 fe-tp-validate）。
        "time.point.move": lambda p, t, r, v: propose_time_point_move(p, t, r, "t2", "sf3", "t3", "r"),
        "time.point.remove": lambda p, t, r, v: propose_time_point_remove(p, t, r, "t2", "r"),
        "card.existence": lambda p, t, r, v: propose_card_existence(p, t, r, "k1", "t1", "t4" if v == 1 else "t5", "r"),
        "card.fields": lambda p, t, r, v: propose_card_type(p, t, r, "k5", f"嫌疑人{v}", "r"),
        # 改字段值（C2）：同一张卡、同一刻、同一格的两版互为替代。
        "card.field_values": _realm_field_values,
        # 新时间点同上（单子 fe-tp-chain 口径第 3 条）：同落点且同标题才同组，换一版改说明、标题照旧。
        "time.point.add": lambda p, t, r, v: propose_time_point_add(p, t, r, "sf2", "t1", "新增时刻", f"说明{v}", "r"),
        # 新计划节点同落点**且**同标题才同组（C1 1.2 口径第 3 条），同 chapter.add / beat.add：换一版改正文、标题照旧。
        "plan.node.add": lambda p, t, r, v: propose_plan_node_add(p, t, r, "l1", None, "n1", "新增节点", f"正文{v}", "r"),
        "plan.node.remove": lambda p, t, r, v: propose_plan_node_remove(p, t, r, "n2", "r"),
        "plan.node.move": lambda p, t, r, v: propose_plan_node_move(p, t, r, "n6", "n1", "r"),
        # 改计划节点的几格（作者 10-07）：同一个节点改标题的两版互为替代。
        "plan.node.fields": lambda p, t, r, v: propose_plan_node_set_title(p, t, r, "n6", f"当众揭穿{v}", "r"),
        # 对应正文：同一段起止的两版（时间点不同）互为替代；改 / 删同一段同组。
        "plan.node.ref.add": lambda p, t, r, v: propose_text_ref_add(p, t, r, "n6", "c1", None, "c2", None, "t1" if v == 1 else "t2", "r"),
        "plan.node.ref.update": lambda p, t, r, v: propose_text_ref_update(p, t, r, "n8", "ref-n8-1", "c1", "b1" if v == 1 else None, "c1", "b2", "t1", "r"),
        "plan.node.ref.remove": lambda p, t, r, v: propose_text_ref_remove(p, t, r, "n8", "ref-n8-5", "r"),
        "relation.add": lambda p, t, r, v: propose_relation_add(p, t, r, "k1", "k2", "", f"同僚{v}", f"关系说明{v}", "r", False),
        "relation.remove": lambda p, t, r, v: propose_relation_remove(p, t, r, "rel1", "r"),
        # 删概念卡（E 单）：同一张卡的两版互为替代。
        "card.remove": lambda p, t, r, v: propose_card_remove(p, t, r, "k3", "r"),
        "chapter.rename": lambda p, t, r, v: propose_chapter_rename(p, t, r, "c1", f"入司改{v}", "r"),
        "material.edit": lambda p, t, r, v: propose_material_edit(p, t, r, "m1", f"资料正文{v}", None, "r"),
        "writing.rule.add": lambda p, t, r, v: propose_writing_rule(p, t, r, f"叙述保持克制 {v}", "r"),
        "chapter.add": lambda p, t, r, v: propose_chapter_add(p, t, r, "v1", "c2", "新增章", f"正文{v}", f"章纲{v}", "r"),
        "material.add": lambda p, t, r, v: propose_material_add(p, t, r, "新增资料", f"正文{v}", f"提示{v}", "m1", "r"),
        "beat.add": lambda p, t, r, v: propose_beat_add(p, t, r, "c1", "b1", "新增节拍", None, None, bool(v - 1), "r"),
        "beat.range": lambda p, t, r, v: propose_beat_range(p, t, r, "b6", None if v == 1 else "可火光已经亮了。", "r"),
        "chapter.move": lambda p, t, r, v: propose_chapter_move(p, t, r, "c1", "v2", "c7", "r"),
        "beat.move": lambda p, t, r, v: propose_beat_move(p, t, r, "b2", None, "r"),  # 只收没定范围的节拍
        "chapter.remove": lambda p, t, r, v: propose_chapter_remove(p, t, r, "c1", "r"),
        "beat.remove": lambda p, t, r, v: propose_beat_remove(p, t, r, "b1", "r"),
        "chapter.split": lambda p, t, r, v: propose_chapter_split(p, t, r, "c3", "信是用旧年的青绫纸封的。", f"拆出章{v}", "r"),
        "beat.split": lambda p, t, r, v: propose_beat_split(p, t, r, "b6", "「报。」", f"拆出节拍{v}", "r"),
        "chapter.merge": lambda p, t, r, v: propose_chapter_merge(p, t, r, ["c1", "c2"], "c2", "r"),
        "beat.merge": lambda p, t, r, v: propose_beat_merge(p, t, r, ["b4", "b5"], "b5", "r"),
        "chapter.outline": lambda p, t, r, v: propose_outline(p, t, r, "chapter", "c1", f"章纲{v}", "r"),
        "volume.outline": lambda p, t, r, v: propose_outline(p, t, r, "volume", "v1", f"卷纲{v}", "r"),
        "story_line.add": lambda p, t, r, v: propose_story_line(p, t, r, "add", None, "新线", None, None, "r"),
        "story_line.rename": lambda p, t, r, v: propose_story_line(p, t, r, "rename", "l1", f"主线{v}", None, None, "r"),
        "story_line.move": lambda p, t, r, v: propose_story_line(p, t, r, "move", "l1", None, None, "l2", "r"),
        "story_line.remove": lambda p, t, r, v: propose_story_line(p, t, r, "remove", _empty_line(p), None, None, None, "r"),
        # 改故事线的设置（C2 B 步）：同一条线改作用描述的两版互为替代。
        "story_line.settings": lambda p, t, r, v: propose_story_line(p, t, r, "set_description", "l1", None, None, None, "r", description=f"作用{v}"),
        # 设定卡的分类（作者 10-14）：新建同名的两版、同一个分类改名 / 挪 / 删 / 改描述的两版互为替代。
        "card_category.add": lambda p, t, r, v: propose_card_category(p, t, r, "add", "concept", None, "新分类", None, "r"),
        "card_category.rename": lambda p, t, r, v: propose_card_category(p, t, r, "rename", None, _category(p, "人物"), f"角色{v}", None, "r"),
        "card_category.move": lambda p, t, r, v: propose_card_category(p, t, r, "move", None, _category(p, "人物"), None, _category(p, "势力"), "r"),
        "card_category.remove": lambda p, t, r, v: propose_card_category(p, t, r, "remove", None, _empty_category(p), None, None, "r"),
        "card_category.settings": lambda p, t, r, v: propose_card_category(p, t, r, "set_description", None, _category(p, "人物"), None, None, "r", description=f"描述{v}"),
        "volume.add": lambda p, t, r, v: propose_volume(p, t, r, "add", None, "新卷", "", None, "r"),
        "volume.rename": lambda p, t, r, v: propose_volume(p, t, r, "rename", "v1", f"卷一{v}", None, None, "r"),
        "volume.move": lambda p, t, r, v: propose_volume(p, t, r, "move", "v1", None, None, "v2", "r"),
        "volume.remove": lambda p, t, r, v: propose_volume(p, t, r, "remove", _empty_volume(p), None, None, None, "r"),
        # 笔记、笔记文件夹（G 单）：同一条笔记 / 同一个文件夹的同一类两版互为替代；新建的 id 是现铸的，两版不同组，靠血缘作废。
        "note.add": lambda p, t, r, v: propose_note_add(_notebook(p), t, r, f"新笔记{v}", None, "r"),
        "note.edit": lambda p, t, r, v: propose_note_edit(_notebook(p), t, r, NOTE, f"旧案线索\n改第 {v} 版。", "r"),
        "note.move": lambda p, t, r, v: propose_note_move(_notebook(p), t, r, NOTE, FOLDER, "r"),
        "note.remove": lambda p, t, r, v: propose_note_remove(_notebook(p), t, r, NOTE, "r"),
        "note.folder.add": lambda p, t, r, v: propose_note_folder_add(_notebook(p), t, r, f"新文件夹{v}", None, "r"),
        "note.folder.rename": lambda p, t, r, v: propose_note_folder_rename(_notebook(p), t, r, FOLDER, f"旧稿{v}", "r"),
        "note.folder.move": lambda p, t, r, v: propose_note_folder_move(_notebook(p), t, r, FOLDER, OTHER_FOLDER, "r"),
        "note.folder.remove": lambda p, t, r, v: propose_note_folder_remove(_notebook(p), t, r, FOLDER, "r"),
        # 参考资料挪 / 删、节拍改一格、时间轴新建 / 解散分组（H 单）：同一份资料的挪 / 删、同一个节拍同一格、同一个分组的解散，两版互为替代；
        # 新分组同新时间点：同落点且同标题才同组，换一版改说明、名字照旧。
        "material.move": lambda p, t, r, v: propose_material_move(p, t, r, "m1", "m2", "r"),
        "material.remove": lambda p, t, r, v: propose_material_remove(p, t, r, _removable_material(p), "r"),
        "beat.fields": lambda p, t, r, v: propose_beat_fields(p, t, r, "b1", "title", f"夜试{v}", "r"),
        "time.folder.add": lambda p, t, r, v: propose_time_folder_add(p, t, r, "sf4", None, "新分组", f"说明{v}", "r"),
        "time.folder.dissolve": lambda p, t, r, v: propose_time_folder_dissolve(p, t, r, "sf3", "r"),
        # 写作守则改一格 / 删、改书名（F 单）：同一条守则改正文的两版、删同一条、两个书名，互为替代。
        "writing.rule.edit": lambda p, t, r, v: propose_writing_rule_edit(p, t, r, _rule(p), f"第一人称叙事{v}。", "r"),
        "writing.rule.remove": lambda p, t, r, v: propose_writing_rule_remove(p, t, r, _rule(p), "r"),
        "work.title": lambda p, t, r, v: propose_work_title(p, t, r, f"夜巡录{v}", "r"),
    }


def _lineage_contract() -> dict[str, Any]:
    root = Path(__file__).parents[2]
    return json.loads((root / "contracts" / "change-kind-lineages.json").read_text(encoding="utf-8"))


def test_lineage_contract_exactly_matches_frontend_change_kinds() -> None:
    root = Path(__file__).parents[2]
    contract = _lineage_contract()
    source = (root / "frontend" / "src" / "changeList.ts").read_text(encoding="utf-8")
    block = source.split("const CHANGE_KINDS =", 1)[1].split("export function shapeOf", 1)[0]
    frontend_kinds = set(re.findall(r'^\s+"([a-z_.]+)",$', block, re.MULTILINE))
    cases = set(_proposal_cases())
    classified = set(contract["sameGroup"]) | set(contract["differentGroup"]) | set(contract["unconstructable"])

    # ~~47~~：10-15 G 单加了笔记、笔记文件夹那八类（note.*）；~~55~~：D 单加了设定卡分类那五类（card_category.*）；~~60~~：H 单加了参考资料
    # 挪 / 删、节拍改一格、时间轴新建 / 解散分组那五类；~~65~~：E 单加了删概念卡；~~66~~：F 单加了写作守则改一格 / 删、改书名那三类。
    assert contract["expectedCount"] == len(cases) == 69
    assert len(frontend_kinds) == 69
    assert "card.add" in frontend_kinds
    assert classified == cases
    assert frontend_kinds == cases
    assert not (set(contract["sameGroup"]) & set(contract["differentGroup"]))
    assert contract["unconstructable"] == {"card.add": "new cards do not derive from an existing proposal"}


@pytest.mark.parametrize(("kind", "propose"), _proposal_cases().items(), ids=_proposal_cases())
def test_derived_versions_have_accounted_group_and_superseding_behavior(
    seeded: Path, kind: str, propose: Proposal,
) -> None:
    thread = f"lineage-{kind}"
    first = propose(str(seeded), thread, f"{kind}-first", 1)["item"]
    with derived_from_item(first["id"]):
        second = propose(str(seeded), thread, f"{kind}-second", 2)["item"]

    assert second["kind"] == first["kind"] == kind
    assert second["derivedFromItemId"] == first["id"]
    expected_same_group = kind in _lineage_contract()["sameGroup"]
    assert (second["variantGroup"] == first["variantGroup"]) is expected_same_group

    update_status(seeded, second["id"], "adopted")
    original = get_item(seeded, first["id"])
    winner = get_item(seeded, second["id"])
    assert original is not None
    assert winner is not None
    # 不同组的（~~只有 writing.rule.add~~；10-15 起还有新建笔记、新建笔记文件夹，G 单）：派生版是从父版改出来的，采纳派生版照样靠血缘把父版定下来。
    # ~~靠血缘作废（superseded）~~：作者 10-28「选择一个版本应用后，其他几个版本确实会自动拒绝」——同一家还待处理的记成已拒绝，同组也一样
    # （血缘那一路排在同组那一路前面，`update_status`）。
    assert (original["status"], original["outcomeNote"]) == ("rejected", "选了版本 2，自动拒绝")
    assert winner["status"] == "adopted"


def test_writing_rule_lineage_supersedes_parent_when_child_is_adopted(seeded: Path) -> None:
    first = propose_writing_rule(str(seeded), "rule-lineage", "a", "保持克制", "r")["item"]
    with derived_from_item(first["id"]):
        second = propose_writing_rule(str(seeded), "rule-lineage", "b", "保持克制但更简洁", "r")["item"]

    update_status(seeded, second["id"], "adopted")

    parent = get_item(seeded, first["id"])
    assert parent is not None
    assert parent["status"] == "rejected", "采纳派生守则后，父版必须按血缘自动拒绝（作者 10-28；~~作废~~）"


def test_lineage_adoption_walks_three_generations_both_directions(seeded: Path) -> None:
    first = propose_writing_rule(str(seeded), "three-generations", "a", "守则 A", "r")["item"]
    with derived_from_item(first["id"]):
        second = propose_writing_rule(str(seeded), "three-generations", "b", "守则 B", "r")["item"]
    with derived_from_item(second["id"]):
        third = propose_writing_rule(str(seeded), "three-generations", "c", "守则 C", "r")["item"]

    update_status(seeded, second["id"], "adopted")

    for item_id in (first["id"], third["id"]):
        item = get_item(seeded, item_id)
        assert item is not None
        assert item["status"] == "rejected", "三代链的父版和子版都必须被采纳中间版自动拒绝（作者 10-28；~~作废~~）"
    adopted = get_item(seeded, second["id"])
    assert adopted is not None
    assert adopted["status"] == "adopted"


def test_lineage_adoption_preserves_terminal_statuses(seeded: Path) -> None:
    adopted_parent = propose_writing_rule(str(seeded), "terminal-lineage", "adopted", "已采纳旧规", "r")["item"]
    with derived_from_item(adopted_parent["id"]):
        adopted_child = propose_writing_rule(str(seeded), "terminal-lineage", "adopted-child", "新规", "r")["item"]
    update_status(seeded, adopted_parent["id"], "adopted")
    update_status(seeded, adopted_child["id"], "adopted")
    adopted_parent_after = get_item(seeded, adopted_parent["id"])
    assert adopted_parent_after is not None
    assert adopted_parent_after["status"] == "adopted"

    rejected_parent = propose_writing_rule(str(seeded), "terminal-lineage", "rejected", "已放弃旧规", "r")["item"]
    with derived_from_item(rejected_parent["id"]):
        rejected_child = propose_writing_rule(str(seeded), "terminal-lineage", "rejected-child", "新规二", "r")["item"]
    update_status(seeded, rejected_parent["id"], "rejected")
    update_status(seeded, rejected_child["id"], "adopted")
    rejected_parent_after = get_item(seeded, rejected_parent["id"])
    assert rejected_parent_after is not None
    assert rejected_parent_after["status"] == "rejected"

    reverted_parent = propose_writing_rule(str(seeded), "terminal-lineage", "reverted", "已撤回旧规", "r")["item"]
    reverted_application = {
        "kind": "writingRuleAdd",
        "ruleId": reverted_parent["payload"]["ruleId"],
        "text": reverted_parent["payload"]["text"],
    }
    update_status(seeded, reverted_parent["id"], "adopted", reverted_application)
    # 改规矩之前撤回的那一条库里还是 `reverted`（今天撤回回到 `pending`）：老数据照旧是终态，不被连坐。
    with sqlite3.connect(seeded / "collab.sqlite3") as conn:
        conn.execute("UPDATE change_item SET status='reverted' WHERE id=?", (reverted_parent["id"],))
        conn.commit()
    with derived_from_item(reverted_parent["id"]):
        reverted_child = propose_writing_rule(str(seeded), "terminal-lineage", "reverted-child", "新规三", "r")["item"]
    update_status(seeded, reverted_child["id"], "adopted")
    reverted_parent_after = get_item(seeded, reverted_parent["id"])
    assert reverted_parent_after is not None
    assert reverted_parent_after["status"] == "reverted"


def test_lineage_adoption_does_not_touch_unrelated_same_thread_proposal(seeded: Path) -> None:
    first = propose_writing_rule(str(seeded), "unrelated-rules", "a", "守则 A", "r")["item"]
    with derived_from_item(first["id"]):
        second = propose_writing_rule(str(seeded), "unrelated-rules", "b", "守则 B", "r")["item"]
    unrelated = propose_writing_rule(str(seeded), "unrelated-rules", "unrelated", "完全无关的守则", "r")["item"]

    update_status(seeded, second["id"], "adopted")

    untouched = get_item(seeded, unrelated["id"])
    assert untouched is not None
    assert untouched["status"] == "pending", "不在血缘链上的同线程守则不得被连坐"


def test_revert_returns_the_lineage_it_superseded_to_pending(seeded: Path) -> None:
    # ~~撤回不动被顶掉的上一版~~（撤回曾是终态）。作者 2026-09-23「撤销后可以再应用」：撤回 = 回到
    # 采纳之前，那一次采纳顶掉的上一版 / 下一版一并回到待处理。
    first = propose_writing_rule(str(seeded), "revert-observation", "a", "守则 A", "r")["item"]
    with derived_from_item(first["id"]):
        second = propose_writing_rule(str(seeded), "revert-observation", "b", "守则 B", "r")["item"]
    with derived_from_item(second["id"]):
        third = propose_writing_rule(str(seeded), "revert-observation", "c", "守则 C", "r")["item"]
    application = {"kind": "writingRuleAdd", "ruleId": second["payload"]["ruleId"], "text": second["payload"]["text"]}
    update_status(seeded, second["id"], "adopted", application)
    # ~~被顶掉的上一版 / 下一版是作废（superseded）~~：作者 10-28 起是自动拒绝，撤销照「是谁拒的」那一格放回来。
    for rejected in (first, third):
        before = get_item(seeded, rejected["id"])
        assert before is not None and (before["status"], before["outcomeNote"]) == ("rejected", "选了版本 2，自动拒绝")
    revert_status(seeded, second["id"])

    parent = get_item(seeded, first["id"])
    reverted = get_item(seeded, second["id"])
    child = get_item(seeded, third["id"])
    assert parent is not None and parent["status"] == "pending"
    assert child is not None and child["status"] == "pending"
    assert reverted is not None and reverted["status"] == "pending"


def test_lineage_walk_is_bounded_and_deduplicates_self_reference(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    first = propose_writing_rule(str(seeded), "dirty-lineage", "a", "守则 A", "r")["item"]
    with derived_from_item(first["id"]):
        second = propose_writing_rule(str(seeded), "dirty-lineage", "b", "守则 B", "r")["item"]
    with derived_from_item(second["id"]):
        third = propose_writing_rule(str(seeded), "dirty-lineage", "c", "守则 C", "r")["item"]
    with derived_from_item(third["id"]):
        fourth = propose_writing_rule(str(seeded), "dirty-lineage", "d", "守则 D", "r")["item"]
    with derived_from_item(fourth["id"]):
        fifth = propose_writing_rule(str(seeded), "dirty-lineage", "e", "守则 E", "r")["item"]

    with sqlite3.connect(seeded / "collab.sqlite3") as conn:
        conn.execute(
            "UPDATE change_item SET derived_from_item_id=? WHERE id=?",
            (second["id"], second["id"]),
        )
        conn.commit()
    monkeypatch.setattr(change_set_module, "_MAX_LINEAGE_ITEMS", 3)
    application = {
        "kind": "writingRuleAdd",
        "ruleId": second["payload"]["ruleId"],
        "text": second["payload"]["text"],
    }
    update_status(seeded, second["id"], "adopted", application)

    # The self-reference does not hang or spend the whole budget revisiting itself.
    parent = get_item(seeded, first["id"])
    self_ref = get_item(seeded, third["id"])
    over_budget = get_item(seeded, fourth["id"])
    beyond_budget = get_item(seeded, fifth["id"])
    assert parent is not None and parent["status"] == "pending"
    # ~~superseded~~：作者 10-28 起同一家待处理的是自动拒绝。走到的那几条照旧只是预算里的那几条。
    assert self_ref is not None and self_ref["status"] == "rejected"
    assert over_budget is not None and over_budget["status"] == "rejected"
    assert beyond_budget is not None and beyond_budget["status"] == "pending"

    class CountingCursor:
        def fetchone(self) -> tuple[str] | None:
            return (second["id"],)

        def fetchall(self) -> list[tuple[str]]:
            return [(second["id"],)]

    class CountingConnection:
        def __init__(self) -> None:
            self.selects = 0

        def execute(self, sql: str, parameters: tuple[object, ...] = ()) -> Any:
            if sql.startswith("SELECT"):
                self.selects += 1
                return CountingCursor()
            return CountingCursor()

    counted = CountingConnection()
    change_set_module._settle_lineage(cast(Any, counted), second["id"], "选了版本 2，自动拒绝")
    assert counted.selects == 2, "同一自指节点不得重复展开"


def test_variant_group_keeps_target_and_kind_in_its_identity(seeded: Path) -> None:
    common: dict[str, Any] = {"package": seeded, "thread_id": "group-jurisdiction", "rationale": "r", "base": {}}
    first = append_item(round_id="r1", kind="text.replace", target={"chapter_id": "c1", "anchor": "甲"}, payload={"text": "一"}, **common)
    other_target = append_item(round_id="r2", kind="text.replace", target={"chapter_id": "c1", "anchor": "乙"}, payload={"text": "二"}, **common)
    other_kind = append_item(round_id="r3", kind="text.insert", target={"chapter_id": "c1", "anchor": "甲"}, payload={"text": "三"}, **common)

    assert len({first["variantGroup"], other_target["variantGroup"], other_kind["variantGroup"]}) == 3


def test_superseding_a_group_preserves_terminal_outcomes(seeded: Path) -> None:
    common: dict[str, Any] = {
        "package": seeded,
        "thread_id": "terminal-outcomes",
        "kind": "text.replace",
        "target": {"chapter_id": "c1", "anchor": "甲"},
        "rationale": "r",
        "base": {},
    }
    adopted = append_item(round_id="r1", payload={"text": "一"}, **common)
    update_status(seeded, adopted["id"], "adopted")
    rejected = append_item(round_id="r2", payload={"text": "二"}, **common)
    update_status(seeded, rejected["id"], "rejected")
    winner = append_item(round_id="r3", payload={"text": "三"}, **common)

    update_status(seeded, winner["id"], "adopted")

    final_adopted = get_item(seeded, adopted["id"])
    final_rejected = get_item(seeded, rejected["id"])
    final_winner = get_item(seeded, winner["id"])
    assert final_adopted is not None
    assert final_rejected is not None
    assert final_winner is not None
    assert final_adopted["status"] == "adopted"
    assert final_rejected["status"] == "rejected"
    assert final_winner["status"] == "adopted"
