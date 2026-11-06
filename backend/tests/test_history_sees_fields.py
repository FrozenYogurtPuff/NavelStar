"""历史面板看得见五种改动（EXP-BATCH3 单 12 · T7，单子 order-be-history 一）。

~~卡片字段值、计划节点字段、故事线模板、分类字段表、写作守则适用范围改了，面板说「和上一份没有差别」、「存一份」灰掉~~。五样各改一处：
「当前」那一行（`GET /history/current`，「存一份」按不按得也看它）说得出变了，比较（`GET /history/compare`）列得出那一条和改了哪一格，
点开（`GET /history/compare/entry`）那一格两边是作者看得见的字。场景同 exp 的 `probe_history_blind.py`。字都写死在这里。
"""
from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend import history
from backend.app import create_app
from backend.card_categories import create_category, update_category
from backend.cards import create_concept, write_card_field_values
from backend.plan import update_plan_node, update_story_line
from backend.writing_rules import create_writing_rule, update_writing_rule

F_REALM, O_JINDAN, O_YUANYING = "01JQ1000000000000000000001", "01JQ1000000000000000000002", "01JQ1000000000000000000003"
F_MOOD, O_UP, O_DOWN = "01JQ1000000000000000000004", "01JQ1000000000000000000005", "01JQ1000000000000000000006"
CARD = "01JQ1000000000000000000007"
F_EXTRA = "01JQ1000000000000000000008"
CATEGORY = "01JQ1000000000000000000009"
RULE = "rule-1"

REALM = {"id": F_REALM, "name": "境界", "type": "single",
         "options": [{"id": O_JINDAN, "label": "金丹"}, {"id": O_YUANYING, "label": "元婴"}]}
MOOD = {"id": F_MOOD, "name": "方向", "type": "single", "options": [{"id": O_UP, "label": "上行"}, {"id": O_DOWN, "label": "下行"}]}


@pytest.fixture
def book(seeded: Path) -> str:
    """样例书上加一个带「境界」字段的分类「修士」、用它的卡「沈砚」（金丹）、故事线 l1 的节点模板「方向」、节点 n1（上行）、一条守则。"""
    pkg = str(seeded)
    create_category(pkg, "concept", "修士", fields=[REALM], category_id=CATEGORY)
    create_concept(pkg, {"id": CARD, "title": "沈砚", "type": "修士", "description": "巡夜司的人", "fieldValues": {F_REALM: O_JINDAN}})
    update_story_line(pkg, "l1", {"fields": [MOOD]})
    update_plan_node(pkg, "n1", {"fieldValues": {F_MOOD: O_UP}})
    create_writing_rule(pkg, "不写心理独白", rule_id=RULE)
    return pkg


def _ok(response: Any) -> Any:
    assert response.status_code == 200, (response.status_code, response.text[:400])
    return response.json()


def _after(pkg: str, change: Callable[[], object]) -> tuple[TestClient, str]:
    """存一份，改一处；回这一份的 id。"""
    saved = history.create_version(pkg, source="manual", label="改之前")
    change()
    return TestClient(create_app(Path(pkg))), str(saved["id"])


def _seen(client: TestClient, saved: str, kind: str, item_id: str) -> tuple[dict[str, Any], dict[str, Any]]:
    """「当前」那一行说变了（「存一份」可按）、比较里有那一条：回（清单里那一条, 点开之后的那一条）。"""
    current = _ok(client.get("/history/current"))
    assert current["latestId"] == saved
    assert current["identical"] is False
    assert kind in [count["kind"] for count in current["summary"]["counts"]]
    changes = _ok(client.get("/history/compare", params={"from": saved, "to": "current"}))["changes"]
    entry = next((one for one in changes if (one["kind"], one["id"]) == (kind, item_id)), None)
    assert entry is not None, changes
    detail = _ok(client.get("/history/compare/entry", params={"from": saved, "to": "current", "kind": kind, "id": item_id}))
    return entry, detail


def _cell(detail: dict[str, Any], field: str) -> tuple[str | None, str | None]:
    """点开之后改了的那一格两边的字。"""
    cells = [one for one in detail["fields"] if one["field"] == field and one["changed"]]
    assert len(cells) == 1, detail["fields"]
    cell = cells[0]
    return (
        None if cell["before"] is None else cell["before"]["text"],
        None if cell["after"] is None else cell["after"]["text"],
    )


def _names(client: TestClient, saved: str) -> list[tuple[str, str]]:
    return [(one["kind"], one["name"]) for one in _ok(client.get("/history/compare", params={"from": saved, "to": "current"}))["changes"]]


# —— 五样，各一条（判据：去掉任一样就红在它那一条上） ——

def test_a_card_field_value_change_is_seen(book: str) -> None:
    client, saved = _after(book, lambda: write_card_field_values(book, "concept", CARD, time_point_id=None, values={F_REALM: O_YUANYING}))
    entry, detail = _seen(client, saved, "concept", CARD)
    assert (entry["name"], entry["change"], entry["fields"]) == ("沈砚", "changed", ["fieldValues"])
    assert _cell(detail, "fieldValues") == ("境界：金丹", "境界：元婴")


def test_a_plan_node_field_value_change_is_seen(book: str) -> None:
    client, saved = _after(book, lambda: update_plan_node(book, "n1", {"fieldValues": {F_MOOD: O_DOWN}}))
    entry, detail = _seen(client, saved, "planNode", "n1")
    assert (entry["change"], entry["fields"]) == ("changed", ["fieldValues"])
    assert _cell(detail, "fieldValues") == ("方向：上行", "方向：下行")


def test_a_story_line_node_template_change_is_seen(book: str) -> None:
    client, saved = _after(book, lambda: update_story_line(
        book, "l1", {"fields": [MOOD, {"id": F_EXTRA, "name": "作用", "type": "text", "options": []}]}))
    entry, detail = _seen(client, saved, "storyLine", "l1")
    assert (entry["change"], entry["fields"]) == ("changed", ["fields"])
    assert _cell(detail, "fields") == ("方向（单选：上行 / 下行）", "方向（单选：上行 / 下行）\n作用（任意值）")


def test_a_category_field_table_change_is_seen_and_the_cards_using_it_are_not_reported(book: str) -> None:
    client, saved = _after(book, lambda: update_category(book, CATEGORY, {"fields": [{**REALM, "name": "修为"}]}))
    entry, detail = _seen(client, saved, "cardCategory", "concept:修士")
    assert (entry["name"], entry["change"], entry["fields"]) == ("修士", "changed", ["fields"])
    assert _cell(detail, "fields") == ("境界（单选：金丹 / 元婴）", "修为（单选：金丹 / 元婴）")
    # 字段改名：卡上存的值（按 id）一个没动，卡不跟着报「改了」（作者没动它）。
    assert _names(client, saved) == [("cardCategory", "修士")]


def test_a_writing_rule_scope_change_is_seen(book: str) -> None:
    client, saved = _after(book, lambda: update_writing_rule(book, RULE, {"scope": ["text"]}))
    entry, detail = _seen(client, saved, "writingRule", RULE)
    assert (entry["name"], entry["change"], entry["fields"]) == ("不写心理独白", "changed", ["scope"])
    assert _cell(detail, "scope") == ("全部", "正文")


# —— 跟着这五样的几格 ——

def test_a_field_value_at_a_time_point_names_the_time_point(book: str) -> None:
    client, saved = _after(book, lambda: write_card_field_values(book, "concept", CARD, time_point_id="t3", values={F_REALM: O_YUANYING}))
    _, detail = _seen(client, saved, "concept", CARD)
    assert _cell(detail, "fieldValues") == ("境界：金丹", "境界：金丹\n境界 · 青绫抵司：元婴")


def test_story_line_description_and_category_description_and_template_are_seen(book: str) -> None:
    def change() -> None:
        update_story_line(book, "l1", {"description": "沈砚查案这一条。"})
        update_category(book, CATEGORY, {"description": "修行的人。", "template": "师承："})

    client, saved = _after(book, change)
    line, line_detail = _seen(client, saved, "storyLine", "l1")
    assert line["fields"] == ["description"]
    assert _cell(line_detail, "description") == ("", "沈砚查案这一条。")
    category, category_detail = _seen(client, saved, "cardCategory", "concept:修士")
    assert category["fields"] == ["description", "template"]
    assert _cell(category_detail, "template") == ("", "师承：")


def test_a_new_category_is_listed_as_added(book: str) -> None:
    client, saved = _after(book, lambda: create_category(book, "relation", "师徒", category_id="01JQ1000000000000000000010"))
    entry, _ = _seen(client, saved, "cardCategory", "relation:师徒")
    assert (entry["name"], entry["change"]) == ("师徒", "added")


def test_a_renamed_category_reads_as_one_removed_and_one_added(book: str) -> None:
    """分类按名字认（卡上也是按名字引它）：改名报成删掉「修士」、新增「修行者」，用它的卡跟着报「分类」改了。"""
    client, saved = _after(book, lambda: update_category(book, CATEGORY, {"name": "修行者"}))
    changes = _ok(client.get("/history/compare", params={"from": saved, "to": "current"}))["changes"]
    assert [(one["kind"], one["id"], one["change"], one["fields"]) for one in changes] == [
        ("concept", CARD, "changed", ["type"]),
        ("cardCategory", "concept:修行者", "added", []),
        ("cardCategory", "concept:修士", "deleted", []),
    ]


def test_a_version_from_before_the_category_list_existed_does_not_report_every_category(seeded: Path) -> None:
    """v11 之前的存档没有分类清单，读的时候迁移现造一份、id 每一次都是新的：按名字认，样例书那几个分类一个都不报。"""
    import sqlite3

    from backend.storage import closed_after

    old = history.create_version(seeded, source="manual", label="旧的一份")
    snapshot = seeded / "history" / f"{old['id']}.sqlite3"
    with closed_after(sqlite3.connect(snapshot)) as conn:
        conn.execute("DROP TABLE card_category")
        conn.execute("DELETE FROM schema_migration WHERE version > 10")
        conn.execute("UPDATE work SET schema_version = 10")
        conn.commit()
    client = TestClient(create_app(seeded))
    assert _ok(client.get("/history/compare", params={"from": old["id"], "to": "current"}))["changes"] == []
    current = _ok(client.get("/history/current"))
    assert (current["identical"], current["summary"]["counts"]) == (True, [])


def test_saving_twice_without_touching_these_still_says_identical(book: str) -> None:
    """五样都读进来以后，什么都没动照旧是「一样」（字段值、模板、范围读出来的东西每一次都一样，不会自己冒出差别）。"""
    history.create_version(book, source="manual", label="第一份")
    current = _ok(TestClient(create_app(Path(book))).get("/history/current"))
    assert (current["identical"], current["summary"]["counts"]) == (True, [])
