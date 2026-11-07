"""自定义模板的结构化字段——设定卡那一侧（作者 2026-10-10，派单 C2 第二版 A 步，spec-c2-field-templates）。

作者原话（节选）：「给设定卡分类也改一下吧，自定义模板里可以支持设置任意结构化字段，字段的 value 有三种：任意值和一组值里选一个或选多个」；
设定卡上的字段值**跟描述一样随故事时间变**；「设定卡分类中添加分类描述」。

- 迁移 11 → 12：分类、故事线加描述和字段表，计划节点加 `fields_json`，新表 `card_field_value`；别的一字不动（整库对账）；
- 字段表的规矩（名字 / 选项文字不空不重、类型、id）、预设合同逐字；
- 卡上的值：**每个字段各自**按那一刻取最近一次（同描述快照一套判法）、从某一刻起改、选项外的拒；
- 改模板不悄悄丢值：改名不动值，删有值的字段 / 选项先确认（409 带数），确认了一个事务清掉；
- 换分类：同名同类型搬过去，其余留着、换回来还在；
- 删卡、删时间点连带删，墓碑复原放回；
- AI：`list_card_categories` 带描述和字段，`read_card` 带那一刻的值，`propose_card` 的 add `fields` / `set_fields` 走真入口，选项外的拒、回话列合法选项；
  采纳记录 `cardFieldValues`。
"""
from __future__ import annotations

import json
import sqlite3
from collections.abc import AsyncIterator
from contextlib import closing
from pathlib import Path
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient
from pydantic_ai.models.function import DeltaToolCall, FunctionModel

import backend.agent as agent_module
from backend import field_templates, storage
from backend.agent_tools import read_card_versions, read_setting_card
from backend.app import create_app
from backend.change_set import list_items
from backend.projection import field_values_at
from backend.storage import create_package, load_work, sample_seed
from backend.tests.conftest import run_agui_dispatch
from backend.tombstone import get as get_tombstone
from backend.tombstone import restore_tombstone

REPO_ROOT = Path(__file__).resolve().parents[2]


def u(n: int) -> str:
    """测试里的 ULID（只用数字，Crockford 字母表里都有）。"""
    return f"01JC2A{n:020d}"


FACTION, REALM, TAGS = u(1), u(2), u(3)
ZHENG, FAN = u(11), u(12)
TAG_A, TAG_B = u(21), u(22)
CARD = u(100)


def _people_fields() -> list[dict[str, Any]]:
    return [
        {"id": FACTION, "name": "阵营", "type": "single", "options": [{"id": ZHENG, "label": "正派"}, {"id": FAN, "label": "反派"}]},
        {"id": REALM, "name": "境界", "type": "text", "options": []},
    ]


def _category(client: TestClient, kind: str, name: str) -> dict[str, Any]:
    return next(row for row in client.get("/card-categories").json()["cardCategories"] if row["kind"] == kind and row["name"] == name)


def _card(client: TestClient, card_id: str, kind: str = "concept") -> dict[str, Any]:
    key = "concepts" if kind == "concept" else "relations"
    return next(item for item in client.get("/work").json()[key] if item["id"] == card_id)


def _package(client: TestClient) -> Path:
    return Path(cast(Any, client.app).state.default_package)


@pytest.fixture
def client(seeded: Path) -> TestClient:
    return TestClient(create_app(seeded))


@pytest.fixture
def people(client: TestClient) -> TestClient:
    """「人物」分类加单选「阵营」（正派 / 反派）、任意值「境界」，再建一张人物卡：阵营正派、境界炼气，t3 起境界金丹。"""
    category = _category(client, "concept", "人物")
    assert client.patch(f"/card-categories/{category['id']}", json={"fields": _people_fields(), "description": "写人：来历、性情。"}).status_code == 200
    created = client.post("/concepts", json={
        "id": CARD, "title": "林照", "type": "人物", "fieldValues": {FACTION: ZHENG, REALM: "炼气"},
    })
    assert created.status_code == 200, created.text
    assert client.put(f"/cards/concept/{CARD}/field-values", json={"timePointId": "t3", "values": {REALM: "金丹"}}).status_code == 200
    return client


# ---------------------------------------------------------------------------
# 迁移 11 → 12
# ---------------------------------------------------------------------------


def _dump(package: Path) -> dict[str, Any]:
    with closing(sqlite3.connect(package / "work.sqlite3")) as conn:
        objects = {
            (row[0], row[1]): row[2]
            for row in conn.execute("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'")
        }
        tables = sorted(name for kind, name in objects if kind == "table")
        rows = {table: sorted(conn.execute(f"SELECT * FROM {table}").fetchall(), key=repr) for table in tables}
        columns = {table: [tuple(row) for row in conn.execute(f"PRAGMA table_info({table})")] for table in tables}
        foreign_keys = {table: [tuple(row) for row in conn.execute(f"PRAGMA foreign_key_list({table})")] for table in tables}
        integrity = conn.execute("PRAGMA integrity_check").fetchone()[0]
    return {"objects": objects, "rows": rows, "columns": columns, "foreignKeys": foreign_keys, "integrity": integrity}


@pytest.fixture
def v11_book(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """**只用迁移 1–11 真建**：样例书（正文、计划、时间、卡和快照、分类清单）+ 一条写了模板的分类、写作守则、笔记和文件夹、章摘要。"""
    package = tmp_path / "v11.navelstar"
    seed = sample_seed()
    seed["cardCategories"] = [{"kind": "concept", "name": "人物", "template": "籍贯：\n性情："}]
    with monkeypatch.context() as patch:
        patch.setattr(storage, "CURRENT_SCHEMA_VERSION", 11)
        patch.setattr(storage, "MIGRATIONS", {step: run for step, run in storage.MIGRATIONS.items() if step <= 11})
        create_package(package, seed)
    with closing(sqlite3.connect(package / "work.sqlite3")) as conn, conn:
        conn.execute("INSERT INTO writing_rule VALUES ('r1', '不写心理独白', 1, '2026-09-01T00:00:00Z', '2026-09-01T00:00:00Z', NULL)")
        conn.execute("INSERT INTO note_folder(id, parent_id, title) VALUES ('f1', NULL, '旧夹')")
        conn.execute("INSERT INTO note(id, body, created_at, updated_at, folder_id) VALUES ('o1', '旧笔记', '2026-09-29T01:00:00Z', '2026-09-29T01:00:00Z', 'f1')")
        conn.execute("INSERT INTO chapter_summary VALUES ('c1', '入司那一夜。', 1)")
        conn.execute("UPDATE work SET revision = 41 WHERE id = 1")
    with closing(sqlite3.connect(package / "work.sqlite3")) as conn:
        assert conn.execute("SELECT schema_version FROM work").fetchone()[0] == 11
        assert conn.execute("SELECT name FROM sqlite_master WHERE name = 'card_field_value'").fetchone() is None
    return package


def _open_at(package: Path, version: int) -> None:
    """只迁到 `version` 就停（迁移 13「锁定」之后还有迁移，钉迁移 12 的整库对账不能让后面的一起跑，同 `test_card_categories._open_at`、
    `database-guidelines.md`「Testing migration N」）。~~`load_work`~~：会接着跑 13，对账里多出锁那一张表和它的触发器。"""
    original_version, original_migrations = storage.CURRENT_SCHEMA_VERSION, storage.MIGRATIONS
    storage.CURRENT_SCHEMA_VERSION = version
    storage.MIGRATIONS = {step: run for step, run in original_migrations.items() if step <= version}
    try:
        storage.connect(package).close()
    finally:
        storage.CURRENT_SCHEMA_VERSION, storage.MIGRATIONS = original_version, original_migrations


def test_a_v11_book_opens_as_v12_adding_only_the_new_columns_and_table(v11_book: Path) -> None:
    before = _dump(v11_book)
    assert before["integrity"] == "ok"
    _open_at(v11_book, 12)
    after = _dump(v11_book)
    assert after["integrity"] == "ok"

    # 多出来的对象只有字段值那一张表和它的两个索引；定义变了的只有加了列的三张表。
    assert set(after["objects"]) - set(before["objects"]) == {
        ("table", "card_field_value"), ("index", "ix_card_field_value_time_point"), ("index", "ix_card_field_value_field"),
    }
    assert set(before["objects"]) - set(after["objects"]) == set()
    changed = {key for key, sql in before["objects"].items() if after["objects"][key] != sql}
    assert changed == {("table", "card_category"), ("table", "story_line"), ("table", "plan_node")}

    # 加了列的三张表：原有的列、每一行一字不差，每行末尾多出默认值（描述空、字段表空）。
    added = {"card_category": ("", "[]"), "story_line": ("", "[]"), "plan_node": ("{}",)}
    for table, defaults in added.items():
        old_columns = [column[1] for column in before["columns"][table]]
        new_columns = [column[1] for column in after["columns"][table]]
        assert new_columns[: len(old_columns)] == old_columns, table
        assert new_columns[len(old_columns):] == (["fields_json"] if table == "plan_node" else ["description", "fields"]), table
        assert after["rows"][table] == sorted((row + defaults for row in before["rows"][table]), key=repr), table
        assert before["rows"][table], f"{table} 没有行，这一条比的是空的"
    assert after["rows"]["card_field_value"] == []

    # 别的每张表逐行不变；work 只有版本号 11 → 12；迁移记录只多一行 12。
    version = [column[1] for column in before["columns"]["work"]].index("schema_version")

    def without_version(row: tuple[Any, ...]) -> tuple[Any, ...]:
        return row[:version] + row[version + 1 :]

    for table, rows in before["rows"].items():
        if table in added:
            continue
        if table == "work":
            assert [without_version(row) for row in after["rows"]["work"]] == [without_version(row) for row in rows]
            assert after["rows"]["work"][0][version] == 12
        elif table == "schema_migration":
            assert set(rows) <= set(after["rows"][table])
            assert [row[0] for row in set(after["rows"][table]) - set(rows)] == [12]
        else:
            assert after["columns"][table] == before["columns"][table], table
            assert after["foreignKeys"][table] == before["foreignKeys"][table], table
            assert after["rows"][table] == rows, table


def test_the_migrated_book_reads_with_empty_descriptions_fields_and_values(v11_book: Path) -> None:
    work = load_work(v11_book)
    assert all(row["description"] == "" and row["fields"] == [] for row in work["cardCategories"])
    assert next(row for row in work["cardCategories"] if row["name"] == "人物")["template"] == "籍贯：\n性情："
    assert all(card["fieldValues"] == {} for card in [*work["concepts"], *work["relations"]])


def test_a_v12_book_is_not_migrated_again(v11_book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    load_work(v11_book)
    once = _dump(v11_book)
    calls = 0
    original = storage.MIGRATIONS[12]

    def counted(conn: sqlite3.Connection) -> None:
        nonlocal calls
        calls += 1
        original(conn)

    monkeypatch.setitem(storage.MIGRATIONS, 12, counted)
    load_work(v11_book)
    TestClient(create_app(v11_book)).get("/work")
    assert calls == 0
    assert _dump(v11_book) == once


def test_a_new_book_and_a_migrated_one_end_up_with_the_same_schema(tmp_path: Path, v11_book: Path) -> None:
    load_work(v11_book)
    fresh = tmp_path / "fresh.navelstar"
    create_package(fresh, sample_seed())
    assert _dump(fresh)["columns"] == _dump(v11_book)["columns"]
    assert {key for key in _dump(fresh)["objects"]} == {key for key in _dump(v11_book)["objects"]}


# ---------------------------------------------------------------------------
# 字段表的规矩、预设合同
# ---------------------------------------------------------------------------


def test_presets_match_the_contract_word_for_word() -> None:
    contract = json.loads((REPO_ROOT / "contracts/field-template-presets.json").read_text(encoding="utf-8"))
    assert field_templates.PRESETS == contract["presets"]
    by_name = {preset["name"]: {field["name"]: field for field in preset["fields"]} for preset in contract["presets"]}
    # 派单第二版逐字：情绪折线的方向、作用；期待账四格；单元故事的结构；故事卡 CONTROL 定用任意值；「爆点」是写岔，用「爽点」。
    assert by_name["情绪折线"]["方向"]["options"] == ["↗ 上行", "↘ 下行", "→ 平"]
    assert by_name["情绪折线"]["作用"]["options"] == ["铺垫", "悬念", "冲突", "转折", "爽点", "反应", "收获", "余韵", "日常", "过渡", "钩子"]
    assert [(name, field["type"], field["options"]) for name, field in by_name["期待账"].items()] == [
        ("类型", "single", ["确定", "悬念"]), ("期待卡", "text", []), ("阶段", "single", ["埋", "加码", "兑现"]), ("尺度", "single", ["短线", "长线"]),
    ]
    assert by_name["单元故事"]["结构"]["options"] == [
        "七步法", "阻碍", "危机", "装B", "探明", "取得", "义举", "好感变化", "受益", "争风吃醋", "发展受阻", "关系危机", "狗粮", "其他",
    ]
    assert by_name["单元故事"]["故事卡"]["type"] == "text"
    assert "爆点" not in json.dumps(contract["presets"], ensure_ascii=False)


@pytest.mark.parametrize(("fields", "why"), [
    ([{"id": u(1), "name": "  ", "type": "text", "options": []}], "空名字"),
    ([{"id": u(1), "name": "阵营", "type": "text", "options": []}, {"id": u(2), "name": " 阵营 ", "type": "text", "options": []}], "空白折叠后重名"),
    ([{"id": u(1), "name": "阵营", "type": "single", "options": [{"id": u(11), "label": "正 派"}, {"id": u(12), "label": "正  派"}]}], "选项文字重复"),
    ([{"id": u(1), "name": "阵营", "type": "single", "options": [{"id": u(11), "label": " "}]}], "选项文字空"),
    ([{"id": u(1), "name": "境界", "type": "text", "options": [{"id": u(11), "label": "金丹"}]}], "任意值带选项"),
    ([{"id": "f1", "name": "境界", "type": "text", "options": []}], "id 不是 ULID"),
    ([{"id": u(1), "name": "境界", "type": "text", "options": []}, {"id": u(1), "name": "阵营", "type": "text", "options": []}], "字段 id 重复"),
])
def test_a_bad_field_table_is_refused_and_nothing_changes(client: TestClient, fields: list[dict[str, Any]], why: str) -> None:
    category = _category(client, "concept", "人物")
    response = client.patch(f"/card-categories/{category['id']}", json={"fields": fields})
    assert response.status_code == 422, why
    assert _category(client, "concept", "人物")["fields"] == [], why


def test_an_unknown_field_type_is_refused(client: TestClient) -> None:
    category = _category(client, "concept", "人物")
    response = client.patch(f"/card-categories/{category['id']}", json={"fields": [{"id": u(1), "name": "x", "type": "date", "options": []}]})
    assert response.status_code == 422


def test_description_and_fields_round_trip_through_the_category_endpoints(client: TestClient) -> None:
    category = _category(client, "concept", "人物")
    revision = client.get("/work").json()["revision"]
    assert client.patch(f"/card-categories/{category['id']}", json={"description": "写人：来历、性情。", "fields": _people_fields()}).json() == {"revision": revision + 1}
    row = _category(client, "concept", "人物")
    assert (row["description"], row["fields"]) == ("写人：来历、性情。", _people_fields())
    assert next(item for item in client.get("/work").json()["cardCategories"] if item["id"] == category["id"]) == row
    created = client.post("/card-categories", json={
        "kind": "relation", "name": "师门", "description": "门内关系", "fields": [{"id": u(5), "name": "辈分", "type": "multi", "options": [{"id": u(51), "label": "同辈"}]}],
    })
    assert created.status_code == 200
    relation_row = _category(client, "relation", "师门")
    assert relation_row["description"] == "门内关系" and relation_row["fields"][0]["name"] == "辈分"


def test_a_field_id_cannot_be_reused_by_another_category(people: TestClient) -> None:
    other = _category(people, "concept", "势力")
    response = people.patch(f"/card-categories/{other['id']}", json={"fields": [{"id": REALM, "name": "境界", "type": "text", "options": []}]})
    assert response.status_code == 422
    assert _category(people, "concept", "势力")["fields"] == []


def test_a_field_cannot_change_its_type(people: TestClient) -> None:
    category = _category(people, "concept", "人物")
    fields = _people_fields()
    fields[1]["type"] = "multi"
    response = people.patch(f"/card-categories/{category['id']}", json={"fields": fields, "dropValues": True})
    assert response.status_code == 422
    assert _category(people, "concept", "人物")["fields"] == _people_fields()


def test_a_category_with_fields_or_description_is_not_pruned_with_its_last_card(client: TestClient) -> None:
    client.post("/concepts", json={"id": u(201), "title": "甲", "type": "门派"})
    client.post("/concepts", json={"id": u(202), "title": "乙", "type": "器灵"})
    door, spirit = _category(client, "concept", "门派"), _category(client, "concept", "器灵")
    client.patch(f"/card-categories/{door['id']}", json={"fields": [{"id": u(7), "name": "掌门", "type": "text", "options": []}]})
    client.patch(f"/card-categories/{spirit['id']}", json={"description": "器物里的灵"})
    client.delete(f"/concepts/{u(201)}")
    client.delete(f"/concepts/{u(202)}")
    names = [row["name"] for row in client.get("/card-categories").json()["cardCategories"]]
    assert "门派" in names and "器灵" in names


# ---------------------------------------------------------------------------
# 卡上的值：每个字段各自按那一刻取
# ---------------------------------------------------------------------------


def test_two_moments_read_two_values_and_each_field_resolves_on_its_own(people: TestClient) -> None:
    """判据：给「人物」加单选「阵营」和任意值「境界」→ 新建人物卡带这两个值 → t3 起改「境界」→ 前后两刻读到不同的值。

    t4 那一刻「境界」取 t3 那一行，「阵营」只有最初那一份——**每个字段各自**取，不是整张卡取最近的一份（那样 t4 会读到 t3 那一份里
    没有的「阵营」，成了空）。"""
    work = load_work(_package(people))
    card = next(item for item in work["concepts"] if item["id"] == CARD)
    assert card["fieldValues"] == {FACTION: {"": ZHENG}, REALM: {"": "炼气", "t3": "金丹"}}
    fields = _people_fields()
    assert field_values_at(work, card, fields, "t1") == {FACTION: ZHENG, REALM: "炼气"}
    assert field_values_at(work, card, fields, "t3") == {FACTION: ZHENG, REALM: "金丹"}
    assert field_values_at(work, card, fields, "t4") == {FACTION: ZHENG, REALM: "金丹"}
    assert field_values_at(work, card, fields, None) == {FACTION: ZHENG, REALM: "炼气"}

    # 阵营 t1 起改反派、境界 t3 起改：t2 那一刻阵营取 t1、境界还是最初那一份（整卡取「≤t2 最近的一份」会把境界读成空）。
    assert people.put(f"/cards/concept/{CARD}/field-values", json={"timePointId": "t1", "values": {FACTION: FAN}}).status_code == 200
    work = load_work(_package(people))
    card = next(item for item in work["concepts"] if item["id"] == CARD)
    assert field_values_at(work, card, fields, "t2") == {FACTION: FAN, REALM: "炼气"}
    assert field_values_at(work, card, fields, "t4") == {FACTION: FAN, REALM: "金丹"}


def test_ai_reads_the_value_of_that_moment_by_name(people: TestClient) -> None:
    work = load_work(_package(people))
    assert read_setting_card(work, CARD, "t4")["fields"] == {"阵营": "正派", "境界": "金丹"}
    assert read_setting_card(work, CARD, "t1")["fields"] == {"阵营": "正派", "境界": "炼气"}
    versions = read_card_versions(work, CARD, ["t1", "t4"])
    assert [version["fields"]["境界"] for version in versions["versions"]] == ["炼气", "金丹"]
    assert [(change["at"]["id"], change["fields"]) for change in versions["field_changes"]] == [
        ("origin", {"阵营": "正派", "境界": "炼气"}),
        ("t3", {"境界": "金丹"}),
    ]


def test_clearing_from_a_moment_keeps_a_row_and_unset_goes_back_to_inheriting(people: TestClient) -> None:
    fields = _people_fields()
    assert people.put(f"/cards/concept/{CARD}/field-values", json={"timePointId": "t4", "values": {REALM: ""}}).status_code == 200
    work = load_work(_package(people))
    card = next(item for item in work["concepts"] if item["id"] == CARD)
    assert card["fieldValues"][REALM] == {"": "炼气", "t3": "金丹", "t4": ""}
    assert field_values_at(work, card, fields, "t5")[REALM] == ""
    assert people.put(f"/cards/concept/{CARD}/field-values", json={"timePointId": "t4", "values": {}, "unset": [REALM]}).status_code == 200
    card = _card(people, CARD)
    assert card["fieldValues"][REALM] == {"": "炼气", "t3": "金丹"}
    # 最初那一份写空 = 没填，那一行删掉。
    assert people.put(f"/cards/concept/{CARD}/field-values", json={"values": {FACTION: None}}).status_code == 200
    assert FACTION not in _card(people, CARD)["fieldValues"]


@pytest.mark.parametrize(("values", "why"), [
    ({FACTION: u(99)}, "单选给了选项外的 id"),
    ({FACTION: "正派"}, "单选给了选项文字（存的是 id）"),
    ({u(98): "x"}, "字段不在这个分类里"),
    ({REALM: ["金丹"]}, "任意值给了数组"),
])
def test_a_value_outside_the_template_is_refused(people: TestClient, values: dict[str, Any], why: str) -> None:
    before = _card(people, CARD)["fieldValues"]
    response = people.put(f"/cards/concept/{CARD}/field-values", json={"timePointId": "t4", "values": values})
    assert response.status_code == 422, why
    assert _card(people, CARD)["fieldValues"] == before, why


def test_multi_choice_values_are_kept_in_option_order_and_outside_ones_refused(client: TestClient) -> None:
    category = _category(client, "concept", "人物")
    fields = [{"id": TAGS, "name": "标签", "type": "multi", "options": [{"id": TAG_A, "label": "甲"}, {"id": TAG_B, "label": "乙"}]}]
    client.patch(f"/card-categories/{category['id']}", json={"fields": fields})
    assert client.post("/concepts", json={"id": CARD, "title": "林照", "type": "人物", "fieldValues": {TAGS: [TAG_B, TAG_A]}}).status_code == 200
    assert _card(client, CARD)["fieldValues"][TAGS] == {"": [TAG_A, TAG_B]}
    assert client.put(f"/cards/concept/{CARD}/field-values", json={"values": {TAGS: [TAG_A, u(99)]}}).status_code == 422
    assert client.put(f"/cards/concept/{CARD}/field-values", json={"values": {TAGS: [TAG_A, TAG_A]}}).status_code == 422
    assert _card(client, CARD)["fieldValues"][TAGS] == {"": [TAG_A, TAG_B]}


def test_an_uncategorized_card_takes_no_values(client: TestClient) -> None:
    assert client.post("/concepts", json={"id": CARD, "title": "无名", "type": "", "fieldValues": {REALM: "x"}}).status_code == 422
    assert all(item["id"] != CARD for item in client.get("/work").json()["concepts"])


# ---------------------------------------------------------------------------
# 改模板不悄悄丢值
# ---------------------------------------------------------------------------


def test_renaming_a_field_or_an_option_keeps_every_value(people: TestClient) -> None:
    category = _category(people, "concept", "人物")
    fields = _people_fields()
    fields[0]["name"] = "立场"
    fields[0]["options"][0]["label"] = "白道"
    fields[1]["name"] = "修为"
    assert people.patch(f"/card-categories/{category['id']}", json={"fields": fields}).status_code == 200
    assert _card(people, CARD)["fieldValues"] == {FACTION: {"": ZHENG}, REALM: {"": "炼气", "t3": "金丹"}}
    work = load_work(_package(people))
    assert read_setting_card(work, CARD, "t4")["fields"] == {"立场": "白道", "修为": "金丹"}


def test_deleting_a_field_with_values_needs_confirmation_with_the_right_count(people: TestClient) -> None:
    """判据：删一个有值的字段 → 先确认、确认框里的数对；不确认值还在。连各时间点的历史一起算，按卡数。"""
    category = _category(people, "concept", "人物")
    # 第二张卡只在 t4 那一刻有「境界」——也算一张。
    people.post("/concepts", json={"id": u(101), "title": "苏回", "type": "人物"})
    people.put(f"/cards/concept/{u(101)}/field-values", json={"timePointId": "t4", "values": {REALM: "筑基"}})
    without_realm = _people_fields()[:1]
    impact = people.post(f"/card-categories/{category['id']}/fields-impact", json={"fields": without_realm}).json()
    assert impact == {"cards": 2, "fields": [{"id": REALM, "name": "境界", "cards": 2}], "options": []}

    refused = people.patch(f"/card-categories/{category['id']}", json={"fields": without_realm})
    assert refused.status_code == 409
    assert refused.json()["error"] == "field_values_would_drop" and refused.json()["impact"] == impact
    assert _card(people, CARD)["fieldValues"][REALM] == {"": "炼气", "t3": "金丹"}
    assert _category(people, "concept", "人物")["fields"] == _people_fields()

    assert people.patch(f"/card-categories/{category['id']}", json={"fields": without_realm, "dropValues": True}).status_code == 200
    assert REALM not in _card(people, CARD)["fieldValues"] and REALM not in _card(people, u(101))["fieldValues"]
    assert _card(people, CARD)["fieldValues"] == {FACTION: {"": ZHENG}}


def test_deleting_an_option_with_values_needs_confirmation_and_then_clears_only_that_option(people: TestClient) -> None:
    category = _category(people, "concept", "人物")
    people.put(f"/cards/concept/{CARD}/field-values", json={"timePointId": "t4", "values": {FACTION: FAN}})
    fields = _people_fields()
    fields[0]["options"] = fields[0]["options"][:1]
    impact = people.post(f"/card-categories/{category['id']}/fields-impact", json={"fields": fields}).json()
    assert impact == {"cards": 1, "fields": [], "options": [{"fieldId": FACTION, "fieldName": "阵营", "optionId": FAN, "label": "反派", "cards": 1}]}
    assert people.patch(f"/card-categories/{category['id']}", json={"fields": fields}).status_code == 409
    assert _card(people, CARD)["fieldValues"][FACTION] == {"": ZHENG, "t4": FAN}
    assert people.patch(f"/card-categories/{category['id']}", json={"fields": fields, "dropValues": True}).status_code == 200
    # t4 那一行写成空（单选 None），不是删掉：~~{"": ZHENG}~~ 删掉的话 t4 起读回最初的「正派」，作者在 t4 改走的那一项又成了当下的事实
    # （EXP-BATCH3 单 11 · T8，`card_categories._drop_values`）。
    assert _card(people, CARD)["fieldValues"][FACTION] == {"": ZHENG, "t4": None}
    work = load_work(_package(people))
    card = next(item for item in work["concepts"] if item["id"] == CARD)
    assert field_values_at(work, card, fields, "t5")[FACTION] is None


def test_removing_a_field_nobody_filled_needs_no_confirmation(people: TestClient) -> None:
    category = _category(people, "concept", "人物")
    fields = [*_people_fields(), {"id": TAGS, "name": "标签", "type": "multi", "options": []}]
    assert people.patch(f"/card-categories/{category['id']}", json={"fields": fields}).status_code == 200
    impact = people.post(f"/card-categories/{category['id']}/fields-impact", json={"fields": _people_fields()}).json()
    assert impact == {"cards": 0, "fields": [], "options": []}
    assert people.patch(f"/card-categories/{category['id']}", json={"fields": _people_fields()}).status_code == 200


# ---------------------------------------------------------------------------
# 换分类：同名同类型搬过去，其余留着、换回来还在
# ---------------------------------------------------------------------------


def test_retyping_carries_same_name_same_type_and_keeps_the_rest_for_the_way_back(people: TestClient) -> None:
    """判据：换分类 → 同名同类型搬过去（连各时间点）、其余留着；换回来还在。"""
    xiu_realm, xiu_faction, xiu_sect = u(31), u(32), u(33)
    people.post("/card-categories", json={"kind": "concept", "name": "修士", "fields": [
        {"id": xiu_realm, "name": "境界", "type": "text", "options": []},
        # 同名不同类型：不搬。
        {"id": xiu_faction, "name": "阵营", "type": "multi", "options": [{"id": u(41), "label": "正派"}]},
        {"id": xiu_sect, "name": "门派", "type": "text", "options": []},
    ]})
    assert people.patch(f"/concepts/{CARD}", json={"type": "修士"}).status_code == 200
    values = _card(people, CARD)["fieldValues"]
    assert values[xiu_realm] == {"": "炼气", "t3": "金丹"}
    assert xiu_faction not in values
    # 不在新分类里的那几格留着（不显示）。
    assert values[FACTION] == {"": ZHENG} and values[REALM] == {"": "炼气", "t3": "金丹"}
    work = load_work(_package(people))
    assert read_setting_card(work, CARD, "t4")["fields"] == {"境界": "金丹", "阵营": [], "门派": ""}

    # 在新分类里改了境界，换回去：境界带着改过的值回去，阵营还在。
    people.put(f"/cards/concept/{CARD}/field-values", json={"timePointId": "t5", "values": {xiu_realm: "元婴"}})
    assert people.patch(f"/concepts/{CARD}", json={"type": "人物"}).status_code == 200
    values = _card(people, CARD)["fieldValues"]
    assert values[REALM] == {"": "炼气", "t3": "金丹", "t5": "元婴"}
    assert values[FACTION] == {"": ZHENG}
    work = load_work(_package(people))
    assert read_setting_card(work, CARD, "t5")["fields"] == {"阵营": "正派", "境界": "元婴"}


def test_retyping_maps_single_choice_values_by_option_text(people: TestClient) -> None:
    people.post("/card-categories", json={"kind": "concept", "name": "江湖人", "fields": [
        {"id": u(61), "name": "阵营", "type": "single", "options": [{"id": u(62), "label": "反派"}, {"id": u(63), "label": " 正派 "}]},
    ]})
    people.patch(f"/concepts/{CARD}", json={"type": "江湖人"})
    assert _card(people, CARD)["fieldValues"][u(61)] == {"": u(63)}


# ---------------------------------------------------------------------------
# 删卡、删时间点、墓碑
# ---------------------------------------------------------------------------


def test_deleting_a_card_takes_its_values_along(people: TestClient) -> None:
    people.delete(f"/concepts/{CARD}")
    with closing(sqlite3.connect(Path(_package(people)) / "work.sqlite3")) as conn:
        assert conn.execute("SELECT COUNT(*) FROM card_field_value WHERE card_id=?", (CARD,)).fetchone()[0] == 0


def test_deleting_a_time_point_clears_values_there_and_its_tombstone_brings_them_back(people: TestClient) -> None:
    impact = people.get("/time-nodes/t3/delete-impact").json()
    assert impact["cards"] >= 1
    deleted = people.delete("/time-nodes/t3", params={"tombstone": 1})
    assert deleted.status_code == 200, deleted.text
    assert _card(people, CARD)["fieldValues"][REALM] == {"": "炼气"}
    package = str(_package(people))
    tombstone = get_tombstone(package, deleted.json()["tombstoneId"])
    assert tombstone is not None
    _, restored = restore_tombstone(package, tombstone)
    assert restored["fieldValues"] == [{"cardId": CARD, "cardKind": "concept", "fieldId": REALM, "timePointId": "t3", "value": "金丹"}]
    assert _card(people, CARD)["fieldValues"][REALM] == {"": "炼气", "t3": "金丹"}


def test_removing_a_relation_with_a_tombstone_restores_its_values(client: TestClient) -> None:
    client.post("/card-categories", json={"kind": "relation", "name": "师门", "fields": [{"id": u(70), "name": "辈分", "type": "text", "options": []}]})
    client.patch("/relations/rel1", json={"type": "师门"})
    client.put("/cards/relation/rel1/field-values", json={"values": {u(70): "师兄"}})
    client.put("/cards/relation/rel1/field-values", json={"timePointId": "t4", "values": {u(70): "师叔"}})
    deleted = client.delete("/relations/rel1", params={"tombstone": 1}).json()
    package = str(_package(client))
    tombstone = get_tombstone(package, deleted["tombstoneId"])
    assert tombstone is not None
    _, restored = restore_tombstone(package, tombstone)
    assert restored["relations"][0]["fieldValues"] == {u(70): {"": "师兄", "t4": "师叔"}}
    assert _card(client, "rel1", "relation")["fieldValues"] == {u(70): {"": "师兄", "t4": "师叔"}}


# ---------------------------------------------------------------------------
# AI：读、提议、走真入口
# ---------------------------------------------------------------------------


def _scripted(calls: list[tuple[str, dict[str, Any]]], returns: list[Any]) -> FunctionModel:
    turn = 0

    async def stream(messages: Any, _info: Any) -> AsyncIterator[Any]:
        nonlocal turn
        turn += 1
        if turn == 1:
            yield {index: DeltaToolCall(name=name, json_args=json.dumps(args, ensure_ascii=False), tool_call_id=f"call-{index}")
                   for index, (name, args) in enumerate(calls)}
            return
        for message in messages:
            for part in getattr(message, "parts", []):
                if getattr(part, "part_kind", None) == "tool-return":
                    returns.append(part.content)
        yield "记好了"

    return FunctionModel(stream_function=stream)


def _dispatch(package: Path, monkeypatch: pytest.MonkeyPatch, thread: str, calls: list[tuple[str, dict[str, Any]]], now: str = "t4") -> list[Any]:
    returns: list[Any] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _scripted(calls, returns))
    status, stream = run_agui_dispatch(package, thread, f"{thread}-run", "按字段改卡", now_time_id=now)
    assert status == 200 and "RUN_ERROR" not in stream
    return returns


def test_list_card_categories_carries_description_and_fields_by_name(people: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    returns = _dispatch(_package(people), monkeypatch, "list", [("list_card_categories", {})])
    person = returns[0]["concept"]["categories"][0]
    assert person["name"] == "人物" and person["description"] == "写人：来历、性情。"
    assert person["fields"] == [{"name": "阵营", "type": "single", "options": ["正派", "反派"]}, {"name": "境界", "type": "text", "options": []}]


def test_read_card_through_dispatch_reads_the_new_value_now(people: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    """判据：AI 读此刻读到新值。"""
    returns = _dispatch(_package(people), monkeypatch, "read", [("read_card", {"id": CARD, "at": "now"})])
    assert returns[0]["fields"] == {"阵营": "正派", "境界": "金丹"}


def test_read_card_with_versions_hands_the_model_the_field_changes(people: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    """判据（单子 order-be-field-changes）：一张卡 t1 起改阵营、t3 起改境界 → `read_card` 带 versions，模型收到的回包里两处变化都在、值对；
    不带 versions 照旧没有这一格。

    ~~版本那一支只抄 versions 和锁定两格~~：`read_card_versions` 交回的 `field_changes` 从来没交给模型。"""
    assert people.put(f"/cards/concept/{CARD}/field-values", json={"timePointId": "t1", "values": {FACTION: FAN}}).status_code == 200
    only, both, without = _dispatch(_package(people), monkeypatch, "field-changes", [
        ("read_card", {"id": CARD, "at": "now", "include": ["versions"]}),
        ("read_card", {"id": CARD, "at": "now", "include": ["current", "versions"]}),
        ("read_card", {"id": CARD, "at": "now", "include": ["current", "appearances", "aliases_terms"]}),
    ])
    for read in (only, both):
        assert [(change["at"]["id"], change["fields"]) for change in read["field_changes"]] == [
            ("origin", {"阵营": "正派", "境界": "炼气"}),
            ("t1", {"阵营": "反派"}),
            ("t3", {"境界": "金丹"}),
        ]
        assert all(change["at"]["title"] for change in read["field_changes"])
    assert both["found"] is True and both["fields"] == {"阵营": "反派", "境界": "金丹"}
    assert "field_changes" not in without and without["found"] is True


def test_set_fields_with_a_choice_outside_the_options_is_refused_listing_them(people: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    """判据：单选给选项外的值 → 拒、回话列合法选项（走 `agent.dispatch` 真入口）。"""
    package = _package(people)
    returns = _dispatch(package, monkeypatch, "outside", [
        ("propose_card", {"action": "set_fields", "id": CARD, "at": "now", "fields": {"阵营": "中立"}, "rationale": "改阵营"}),
    ])
    assert returns[0]["error"] == "invalid_target"
    assert "正派 / 反派" in returns[0]["message"] and "「中立」不在选项里" in returns[0]["message"]
    assert "阵营（单选：正派 / 反派）、境界（任意值）" in returns[0]["message"]
    assert [item for item in list_items(package) if item["kind"] == "card.field_values"] == []

    returns = _dispatch(package, monkeypatch, "unknown", [
        ("propose_card", {"action": "set_fields", "id": CARD, "at": "now", "fields": {"门派": "青云"}, "rationale": "x"}),
    ])
    assert returns[0]["error"] == "invalid_target" and "没有「门派」这个字段" in returns[0]["message"]


def test_set_fields_records_ids_with_the_base_of_that_moment(people: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    package = _package(people)
    returns = _dispatch(package, monkeypatch, "set", [
        ("propose_card", {"action": "set_fields", "id": CARD, "at": "now", "fields": {"阵营": " 反派 ", "境界": "元婴"}, "rationale": "黑化、突破"}),
    ])
    assert "已记入清单" in returns[0]["message"]
    item = next(item for item in list_items(package) if item["kind"] == "card.field_values")
    assert item["target"] == {"kind": "concept", "id": CARD}
    assert item["payload"] == {"at": "t4", "values": {FACTION: FAN, REALM: "元婴"}}
    assert item["base"] == {
        "exists": True, "kind": "concept", "id": CARD, "at": "t4",
        "values": {FACTION: ZHENG, REALM: "金丹"}, "own": {FACTION: False, REALM: False},
    }
    # 同一张卡同一刻同几格的另一版互相替代；改别的格子的不是。
    again = _dispatch(package, monkeypatch, "set", [
        ("propose_card", {"action": "set_fields", "id": CARD, "at": "now", "fields": {"阵营": "正派", "境界": "化神"}, "rationale": "x"}),
        ("propose_card", {"action": "set_fields", "id": CARD, "at": "now", "fields": {"境界": "化神"}, "rationale": "x"}),
    ])
    assert all("已记入清单" in entry["message"] for entry in again)
    groups = {json.dumps(item["payload"]["values"], sort_keys=True): item["variantGroup"]
              for item in list_items(package) if item["kind"] == "card.field_values"}
    first = groups[json.dumps({FACTION: FAN, REALM: "元婴"}, sort_keys=True)]
    alternative = groups[json.dumps({FACTION: ZHENG, REALM: "化神"}, sort_keys=True)]
    realm_only = groups[json.dumps({REALM: "化神"}, sort_keys=True)]
    assert first == alternative != realm_only


def test_set_fields_that_change_nothing_are_refused(people: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    returns = _dispatch(_package(people), monkeypatch, "same", [
        ("propose_card", {"action": "set_fields", "id": CARD, "at": "now", "fields": {"境界": "金丹"}, "rationale": "x"}),
    ])
    assert returns[0]["error"] == "invalid_target" and "没有要改的" in returns[0]["message"]


def test_add_with_fields_stores_ids_and_a_bad_one_is_refused(people: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    package = _package(people)
    returns = _dispatch(package, monkeypatch, "add", [
        ("propose_card", {"action": "add", "title": "顾长歌", "card_type": "人物", "fields": {"阵营": "反派", "境界": "筑基"}, "rationale": "新人物"}),
        ("propose_card", {"action": "add", "title": "无名", "card_type": "人物", "fields": {"阵营": ["正派", "反派"]}, "rationale": "x"}),
    ])
    assert "已记入清单" in returns[0]["message"]
    assert returns[1]["error"] == "invalid_target" and "正派 / 反派" in returns[1]["message"]
    item = next(item for item in list_items(package) if item["kind"] == "card.add")
    assert item["payload"]["values"] == {FACTION: FAN, REALM: "筑基"}


def test_a_pending_set_fields_shows_in_the_merged_read(people: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    package = _package(people)
    _dispatch(package, monkeypatch, "merged", [
        ("propose_card", {"action": "set_fields", "id": CARD, "at": "now", "fields": {"境界": "元婴"}, "rationale": "突破"}),
    ])
    work = load_work(package)
    read = read_setting_card(work, CARD, "t4", package=str(package), thread_id="merged")
    assert read["fields"]["境界"] == "元婴" and read["view"]["applied"]


# ---------------------------------------------------------------------------
# 采纳记录 cardFieldValues
# ---------------------------------------------------------------------------


def test_the_adoption_record_must_match_the_proposal(people: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    package = _package(people)
    _dispatch(package, monkeypatch, "adopt", [
        ("propose_card", {"action": "set_fields", "id": CARD, "at": "now", "fields": {"境界": "元婴"}, "rationale": "突破"}),
    ])
    item = next(item for item in list_items(package) if item["kind"] == "card.field_values")
    good = {
        "kind": "cardFieldValues", "cardKind": "concept", "cardId": CARD, "at": "t4",
        "hadOwnValues": {REALM: False}, "before": {REALM: "金丹"}, "after": {REALM: "元婴"},
    }
    for bad in (
        {**good, "after": {REALM: "化神"}},
        {**good, "at": "t3"},
        {**good, "hadOwnValues": {}},
        {**good, "after": {REALM: 3}},
        {key: value for key, value in good.items() if key != "hadOwnValues"},
    ):
        response = people.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": bad})
        assert response.status_code == 422, bad
    response = people.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": good})
    assert response.status_code == 200, response.text
    assert response.json()["status"] == "adopted"
