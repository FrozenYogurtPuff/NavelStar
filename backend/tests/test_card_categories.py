"""设定卡分类 / 正文模板 / 关系的「值」 / 删称谓（作者 2026-10-06，order-be-card-categories、spec-card-categories）。

作者原话（节选）：「对badge上显示的分类提供管理支持……可以添加分类的自定义正文模板……如果正文为空的设定卡变换类型，也可以对应更新其正文为
预填模板」「如 沈砚 → 程录事 （怀疑、有向），曾经 怀疑 二字既是关系的 value 也是 badge 分类。现在需要区分开」「彻底删除称谓字段」；
10-06 追加：「只要创建了卡片，该分类（若分类中没有）就会添加到分类中。删除卡片时，若发现该分类仅有该张卡片再无其他卡片，且该分类无预设
模板，则同步在分类中移除该分类」。

- 迁移 10 → 11：新表 `card_category`、关系加 `value`（旧 `type` 搬进来、`type` 置空）、删 `concept.address_forms_json`，别的一字不动；
- 分类的五条接口（读、建、改名 / 改模板、删、排先后）走真路由（TestClient）；
- 清单自动跟着卡走：建卡、换分类、删卡、删概念连带删关系、墓碑复原；
- 套模板：AI 记提议时套好，走产品入口（`agent.dispatch`）；
- AI：`list_card_categories`、提议新建关系带分类和值、换分类 / 改值记成 `card.fields`、采纳记录的新形状。
"""
from __future__ import annotations

import json
import sqlite3
from collections.abc import AsyncIterator
from contextlib import closing
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic_ai.models.function import DeltaToolCall, FunctionModel

import backend.agent as agent_module
from backend import storage
from backend.app import create_app
from backend.change_set import list_items
from backend.collab import _connect
from backend.storage import closed_after, create_package, load_work, sample_seed
from backend.tests.conftest import run_agui_dispatch

CONCEPT_A = "01ARZ3NDEKTSV4RRFFQ69G5FC1"
CONCEPT_B = "01ARZ3NDEKTSV4RRFFQ69G5FC2"
CONCEPT_C = "01ARZ3NDEKTSV4RRFFQ69G5FC3"
RELATION_A = "01ARZ3NDEKTSV4RRFFQ69G5FR1"
RELATION_B = "01ARZ3NDEKTSV4RRFFQ69G5FR2"


def _dump(package: Path) -> dict[str, Any]:
    """整个库：每张表的全部行（排好序）、每张表的列、外键，外加 `sqlite_master` 里每个对象的定义（同 `test_note_folders.py`）。"""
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


def _categories(client: TestClient, kind: str | None = None) -> list[dict[str, Any]]:
    rows = client.get("/card-categories").json()["cardCategories"]
    return [row for row in rows if kind is None or row["kind"] == kind]


def _names(client: TestClient, kind: str) -> list[str]:
    return [row["name"] for row in _categories(client, kind)]


def _concept(client: TestClient, concept_id: str) -> dict[str, Any]:
    return next(item for item in client.get("/work").json()["concepts"] if item["id"] == concept_id)


def _relation(client: TestClient, relation_id: str) -> dict[str, Any]:
    return next(item for item in client.get("/work").json()["relations"] if item["id"] == relation_id)


# ---------------------------------------------------------------------------
# 迁移 10 → 11
# ---------------------------------------------------------------------------


def _old_seed() -> dict[str, Any]:
    """一本 v10 的书：样例书 + 沈砚写过一条称谓 + 一张没写分类的概念卡（真书一张卡都没写过称谓，夹具故意写上，看迁移删得干净）。

    关系照样例书写 `value`；建 v10 的书时 `_insert_seed` 照那时的表把线上的字写进 `type`（那时只有这一格）。
    """
    seed = sample_seed()
    seed["concepts"][0]["addressForms"] = [{"speakerCardId": "k2", "addresseeCardId": "k1", "form": "沈大人", "note": "当面"}]
    seed["concepts"].append({"id": "k9", "title": "无名氏", "type": "", "description": "没写分类的一张卡。"})
    return seed


@pytest.fixture
def v10_book(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """**只用迁移 1–10 真建**（同 `test_note_folders.py` 的 `_build_at`），各张表都有东西：正文、计划、时间、卡和快照、资料、写作守则、
    笔记和文件夹、章摘要。"""
    package = tmp_path / "v10.navelstar"
    with monkeypatch.context() as patch:
        patch.setattr(storage, "CURRENT_SCHEMA_VERSION", 10)
        patch.setattr(storage, "MIGRATIONS", {step: run for step, run in storage.MIGRATIONS.items() if step <= 10})
        create_package(package, _old_seed())
    with closing(sqlite3.connect(package / "work.sqlite3")) as conn, conn:
        conn.execute("INSERT INTO writing_rule VALUES ('r1', '不写心理独白', 1, '2026-09-01T00:00:00Z', '2026-09-01T00:00:00Z', NULL)")
        conn.execute("INSERT INTO note_folder(id, parent_id, title) VALUES ('f1', NULL, '旧夹')")
        conn.execute("INSERT INTO note(id, body, created_at, updated_at, folder_id) VALUES ('o1', '旧笔记', '2026-09-29T01:00:00Z', '2026-09-29T01:00:00Z', 'f1')")
        conn.execute("INSERT INTO chapter_summary VALUES ('c1', '入司那一夜。', 1)")
        conn.execute("UPDATE work SET revision = 41 WHERE id = 1")
    with closing(sqlite3.connect(package / "work.sqlite3")) as conn:
        assert conn.execute("SELECT schema_version FROM work").fetchone()[0] == 10
        assert conn.execute("SELECT name FROM sqlite_master WHERE name = 'card_category'").fetchone() is None
        assert conn.execute("SELECT type FROM relation WHERE id = 'rel1'").fetchone()[0] == "怀疑"
        assert json.loads(conn.execute("SELECT address_forms_json FROM concept WHERE id = 'k1'").fetchone()[0])[0]["form"] == "沈大人"
    return package


def _open_at(package: Path, version: int) -> None:
    """只迁到 `version` 就停（迁移 12 之后还有迁移，钉迁移 11 的整库对账不能让后面的一起跑，`database-guidelines.md`
    「Testing migration N」）。用 `connect` 不用 `load_work`：后来的读卡那一段要后来的表。"""
    original_version, original_migrations = storage.CURRENT_SCHEMA_VERSION, storage.MIGRATIONS
    storage.CURRENT_SCHEMA_VERSION = version
    storage.MIGRATIONS = {step: run for step, run in original_migrations.items() if step <= version}
    try:
        storage.connect(package).close()
    finally:
        storage.CURRENT_SCHEMA_VERSION, storage.MIGRATIONS = original_version, original_migrations


def test_a_v10_book_opens_as_v11_moving_the_word_on_the_line_and_dropping_address_forms(v10_book: Path) -> None:
    before = _dump(v10_book)
    assert before["integrity"] == "ok"
    _open_at(v10_book, 11)
    after = _dump(v10_book)
    assert after["integrity"] == "ok"

    # 多出来的对象只有分类清单那一张表；定义变了的只有关系（多一格 value）和概念（少了称谓那一列）。
    assert set(after["objects"]) - set(before["objects"]) == {("table", "card_category")}
    assert set(before["objects"]) - set(after["objects"]) == set()
    changed = {key for key, sql in before["objects"].items() if after["objects"][key] != sql}
    assert changed == {("table", "concept"), ("table", "relation")}

    # 关系：旧 type（线上的字）原样进 value，type 置空（未分类）；别的格一字不差。
    relation_columns = [column[1] for column in before["columns"]["relation"]]
    type_at = relation_columns.index("type")
    assert [column[1] for column in after["columns"]["relation"]] == [*relation_columns, "value"]
    assert after["rows"]["relation"] == sorted(
        (row[:type_at] + ("",) + row[type_at + 1 :] + (row[type_at],) for row in before["rows"]["relation"]), key=repr
    )
    assert {row[0]: (row[type_at], row[-1]) for row in after["rows"]["relation"]} == {"rel1": ("", "怀疑"), "rel2": ("", "隶属")}

    # 概念：称谓那一列没了，别的列、每一行一字不差。
    concept_columns = [column[1] for column in before["columns"]["concept"]]
    gone = concept_columns.index("address_forms_json")
    assert [column[1] for column in after["columns"]["concept"]] == [name for name in concept_columns if name != "address_forms_json"]
    assert after["rows"]["concept"] == sorted((row[:gone] + row[gone + 1 :] for row in before["rows"]["concept"]), key=repr)

    # 分类清单：卡上已有的分类名全部补进来，按第一次用到的先后，模板空；关系迁移后都是未分类，那一串是空的；未分类的卡不算分类。
    categories = sorted(after["rows"]["card_category"], key=lambda row: (row[1], row[4]))
    assert [(row[1], row[2], row[3], row[4]) for row in categories] == [
        ("concept", "人物", "", 0), ("concept", "势力", "", 1), ("concept", "物件", "", 2), ("concept", "地点", "", 3),
    ]

    # 别的每张表逐行不变；work 只有版本号 10 → 11；迁移记录只多一行 11。
    version = [column[1] for column in before["columns"]["work"]].index("schema_version")

    def without_version(row: tuple[Any, ...]) -> tuple[Any, ...]:
        return row[:version] + row[version + 1 :]

    for table, rows in before["rows"].items():
        if table in {"concept", "relation"}:
            continue
        if table == "work":
            assert [without_version(row) for row in after["rows"]["work"]] == [without_version(row) for row in rows]
            assert after["rows"]["work"][0][version] == 11
        elif table == "schema_migration":
            assert set(rows) <= set(after["rows"][table])
            assert [row[0] for row in set(after["rows"][table]) - set(rows)] == [11]
        else:
            assert after["columns"][table] == before["columns"][table], table
            assert after["foreignKeys"][table] == before["foreignKeys"][table], table
            assert after["rows"][table] == rows, table


def test_the_migrated_book_reads_in_the_new_shape(v10_book: Path) -> None:
    work = load_work(v10_book)
    assert all("addressForms" not in concept for concept in work["concepts"])
    rel1 = next(item for item in work["relations"] if item["id"] == "rel1")
    assert (rel1["type"], rel1["value"], rel1["directed"]) == ("", "怀疑", True)
    assert [(row["kind"], row["name"]) for row in work["cardCategories"]] == [
        ("concept", "人物"), ("concept", "势力"), ("concept", "物件"), ("concept", "地点"),
    ]


def test_a_v11_book_is_not_migrated_again(v10_book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    load_work(v10_book)
    once = _dump(v10_book)
    # 迁移 11 自己是幂等的（先看有没有那一格 / 那一列、只补没有的名字）——库答不出「重跑了没有」，另数它被调了几次。
    calls: list[int] = []
    original = storage.MIGRATIONS[11]

    def counted(conn: sqlite3.Connection) -> None:
        calls.append(11)
        original(conn)

    monkeypatch.setitem(storage.MIGRATIONS, 11, counted)
    load_work(v10_book)
    TestClient(create_app(v10_book)).get("/work")
    assert calls == []
    assert _dump(v10_book) == once


def test_rerunning_migration_11_by_hand_does_not_move_categories_into_the_value(v10_book: Path) -> None:
    """重跑是空操作：`value` 那一格已经在就不再搬——否则作者后来写的分类会被搬进线上的字。"""
    load_work(v10_book)
    client = TestClient(create_app(v10_book))
    assert client.patch("/relations/rel1", json={"type": "人物关系"}).status_code == 200
    with closing(sqlite3.connect(v10_book / "work.sqlite3")) as conn, conn:
        storage.MIGRATIONS[11](conn)
    assert (_relation(client, "rel1")["type"], _relation(client, "rel1")["value"]) == ("人物关系", "怀疑")


def test_a_new_book_and_a_migrated_one_end_up_with_the_same_schema(tmp_path: Path, v10_book: Path) -> None:
    fresh = tmp_path / "fresh.navelstar"
    create_package(fresh, sample_seed())
    load_work(v10_book)
    assert _dump(fresh)["objects"] == _dump(v10_book)["objects"]


def test_the_sample_book_lists_its_card_categories_from_the_start(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    assert [(row["kind"], row["name"], row["template"], row["position"]) for row in _categories(client)] == [
        ("concept", "人物", "", 0), ("concept", "势力", "", 1), ("concept", "物件", "", 2), ("concept", "地点", "", 3),
    ]
    assert client.get("/work").json()["cardCategories"] == _categories(client)
    assert {(item["id"], item["type"], item["value"]) for item in client.get("/work").json()["relations"]} == {
        ("rel1", "", "怀疑"), ("rel2", "", "隶属"),
    }


# ---------------------------------------------------------------------------
# 分类的接口
# ---------------------------------------------------------------------------


def test_create_a_category_ahead_of_any_card(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    revision = client.get("/work").json()["revision"]
    response = client.post("/card-categories", json={"kind": "concept", "name": "官职", "template": "品级：\n职掌："})
    assert response.status_code == 200
    body = response.json()
    assert body["revision"] == revision + 1
    created = next(row for row in _categories(client) if row["id"] == body["id"])
    assert created == {"id": body["id"], "kind": "concept", "name": "官职", "template": "品级：\n职掌：", "position": 4, "description": "", "fields": []}
    # 没卡也没模板的手动新建：照常建、留着；关系那一类同名的照样能建（两类各自一串）。
    assert client.post("/card-categories", json={"kind": "relation", "name": "官职"}).status_code == 200
    assert client.post("/card-categories", json={"kind": "concept", "name": "空着的"}).status_code == 200
    assert _names(client, "concept") == ["人物", "势力", "物件", "地点", "官职", "空着的"]
    assert _names(client, "relation") == ["官职"]


@pytest.mark.parametrize(("body", "status"), [
    ({"kind": "concept", "name": "人物"}, 409),
    ({"kind": "concept", "name": ""}, 422),
    ({"kind": "concept", "name": "   "}, 422),
    ({"kind": "place", "name": "城"}, 422),
    ({"kind": "concept"}, 422),
])
def test_create_rejects_a_duplicate_or_an_empty_name_and_writes_nothing(seeded: Path, body: dict[str, Any], status: int) -> None:
    client = TestClient(create_app(seeded))
    before = client.get("/work").json()
    response = client.post("/card-categories", json=body)
    assert response.status_code == status
    if status == 409:
        assert response.json()["error"] == "category_exists"
    assert client.get("/work").json() == before


def test_rename_renames_every_card_of_that_kind_in_one_write(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    # 关系那一类也有一个「人物」，上面挂一条关系：改概念那一类的「人物」，它不动。
    assert client.patch("/relations/rel1", json={"type": "人物"}).status_code == 200
    person = next(row for row in _categories(client, "concept") if row["name"] == "人物")
    revision = client.get("/work").json()["revision"]
    response = client.patch(f"/card-categories/{person['id']}", json={"name": "角色"})
    assert response.json() == {"revision": revision + 1}
    work = client.get("/work").json()
    assert {item["id"]: item["type"] for item in work["concepts"]} == {"k1": "角色", "k2": "势力", "k3": "物件", "k4": "地点", "k5": "角色"}
    assert next(item for item in work["relations"] if item["id"] == "rel1")["type"] == "人物"
    assert _names(client, "concept") == ["角色", "势力", "物件", "地点"]
    assert _names(client, "relation") == ["人物"]


def test_rename_to_a_name_taken_in_the_same_kind_is_409_and_changes_nothing(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    person = next(row for row in _categories(client, "concept") if row["name"] == "人物")
    before = client.get("/work").json()
    response = client.patch(f"/card-categories/{person['id']}", json={"name": "势力"})
    assert (response.status_code, response.json()["error"]) == (409, "category_exists")
    assert client.get("/work").json() == before
    # 撞另一类的同名不算撞。
    assert client.post("/card-categories", json={"kind": "relation", "name": "师门"}).status_code == 200
    assert client.patch(f"/card-categories/{person['id']}", json={"name": "师门"}).status_code == 200


@pytest.mark.parametrize("body", [{"name": ""}, {"name": "  "}, {}, {"name": None, "template": None}])
def test_rename_to_nothing_or_an_empty_patch_is_422(seeded: Path, body: dict[str, Any]) -> None:
    client = TestClient(create_app(seeded))
    person = next(row for row in _categories(client, "concept") if row["name"] == "人物")
    before = client.get("/work").json()
    assert client.patch(f"/card-categories/{person['id']}", json=body).status_code == 422
    assert client.get("/work").json() == before


def test_unknown_category_ids_are_404(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    assert client.patch("/card-categories/nope", json={"name": "x"}).status_code == 404
    assert client.delete("/card-categories/nope").status_code == 404


def test_one_patch_renames_and_rewrites_the_template_together(seeded: Path) -> None:
    """同一个 `PATCH` 里改名、改模板两样都给：两样都落（不是改了名就不管模板），卡跟着改名。"""
    client = TestClient(create_app(seeded))
    person = next(row for row in _categories(client, "concept") if row["name"] == "人物")
    revision = client.get("/work").json()["revision"]
    response = client.patch(f"/card-categories/{person['id']}", json={"name": "角色", "template": "籍贯：\n性情："})
    assert response.json() == {"revision": revision + 1}
    assert next(row for row in _categories(client) if row["id"] == person["id"]) == {
        **person, "name": "角色", "template": "籍贯：\n性情：",
    }
    assert {item["id"]: item["type"] for item in client.get("/work").json()["concepts"]}["k1"] == "角色"


def test_edit_the_template_alone(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    person = next(row for row in _categories(client, "concept") if row["name"] == "人物")
    cards_before = client.get("/work").json()["concepts"]
    assert client.patch(f"/card-categories/{person['id']}", json={"template": "籍贯：\n性情："}).status_code == 200
    assert next(row for row in _categories(client) if row["id"] == person["id"]) == {**person, "template": "籍贯：\n性情："}
    # 改模板不碰卡：用它的卡正文照旧（模板只在建卡、换分类那一刻套，`card_categories` 抬头）。
    assert client.get("/work").json()["concepts"] == cards_before


def test_delete_clears_the_cards_of_that_kind_and_reports_how_many(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    assert client.patch("/relations/rel1", json={"type": "人物"}).status_code == 200
    person = next(row for row in _categories(client, "concept") if row["name"] == "人物")
    revision = client.get("/work").json()["revision"]
    assert client.delete(f"/card-categories/{person['id']}").json() == {"revision": revision + 1, "cleared": 2}
    work = client.get("/work").json()
    assert {item["id"]: item["type"] for item in work["concepts"]} == {"k1": "", "k2": "势力", "k3": "物件", "k4": "地点", "k5": ""}
    assert next(item for item in work["relations"] if item["id"] == "rel1")["type"] == "人物"
    # 剩下的分类先后接上（0、1、2），不留空号。
    assert [(row["name"], row["position"]) for row in _categories(client, "concept")] == [("势力", 0), ("物件", 1), ("地点", 2)]


def test_delete_a_category_nobody_uses(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    created = client.post("/card-categories", json={"kind": "relation", "name": "师门"}).json()
    assert client.delete(f"/card-categories/{created['id']}").json()["cleared"] == 0
    assert _names(client, "relation") == []


def test_the_list_puts_concepts_first_then_relations_each_by_the_order_the_author_set(seeded: Path) -> None:
    """清单先后：概念那一串在前、关系那一串在后，各按作者排的先后（`position`），不按建的先后——`GET /work`、`GET /card-categories`
    两条都是这一份。夹具里两类都有分类、建的时候两类交错着建，两类都挪过先后。"""
    client = TestClient(create_app(seeded))
    for kind, name in (("relation", "师门"), ("concept", "官职"), ("relation", "宿敌"), ("relation", "同僚")):
        assert client.post("/card-categories", json={"kind": kind, "name": name}).status_code == 200
    concept_ids = [row["id"] for row in _categories(client, "concept")]
    relation_ids = [row["id"] for row in _categories(client, "relation")]
    assert client.put("/card-categories/order", json={"kind": "concept", "ids": concept_ids[::-1]}).status_code == 200
    assert client.put("/card-categories/order", json={"kind": "relation", "ids": [relation_ids[2], relation_ids[0], relation_ids[1]]}).status_code == 200
    expected = [
        ("concept", "官职", 0), ("concept", "地点", 1), ("concept", "物件", 2), ("concept", "势力", 3), ("concept", "人物", 4),
        ("relation", "同僚", 0), ("relation", "师门", 1), ("relation", "宿敌", 2),
    ]
    listed = client.get("/card-categories").json()["cardCategories"]
    assert [(row["kind"], row["name"], row["position"]) for row in listed] == expected
    assert client.get("/work").json()["cardCategories"] == listed


def test_reorder_one_kind(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    ids = [row["id"] for row in _categories(client, "concept")]
    revision = client.get("/work").json()["revision"]
    assert client.put("/card-categories/order", json={"kind": "concept", "ids": ids[::-1]}).json() == {"revision": revision + 1}
    assert _names(client, "concept") == ["地点", "物件", "势力", "人物"]
    assert [row["position"] for row in _categories(client, "concept")] == [0, 1, 2, 3]


@pytest.mark.parametrize("pick", ["missing-one", "repeated", "foreign", "other-kind"])
def test_reorder_must_name_every_category_of_that_kind_once(seeded: Path, pick: str) -> None:
    client = TestClient(create_app(seeded))
    relation = client.post("/card-categories", json={"kind": "relation", "name": "师门"}).json()["id"]
    ids = [row["id"] for row in _categories(client, "concept")]
    bodies = {
        "missing-one": {"kind": "concept", "ids": ids[:-1]},
        "repeated": {"kind": "concept", "ids": [*ids, ids[0]]},
        "foreign": {"kind": "concept", "ids": [*ids[:-1], "nope"]},
        "other-kind": {"kind": "relation", "ids": [relation, ids[0]]},
    }
    before = client.get("/work").json()
    assert client.put("/card-categories/order", json=bodies[pick]).status_code == 422
    assert client.get("/work").json() == before


# ---------------------------------------------------------------------------
# 清单自动跟着卡走（作者 10-06 追加）
# ---------------------------------------------------------------------------


def test_a_new_card_with_a_new_category_adds_it_once(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    assert client.post("/concepts", json={"id": CONCEPT_A, "title": "铜镜", "type": "法器"}).status_code == 200
    assert _names(client, "concept") == ["人物", "势力", "物件", "地点", "法器"]
    new = next(row for row in _categories(client) if row["name"] == "法器")
    assert (new["template"], new["position"]) == ("", 4)
    # 同一个分类第二张卡：不重复。
    assert client.post("/concepts", json={"id": CONCEPT_B, "title": "铜铃", "type": "法器"}).status_code == 200
    assert _names(client, "concept") == ["人物", "势力", "物件", "地点", "法器"]
    # 关系那一类各是各的。
    assert client.post("/relations", json={"id": RELATION_A, "aId": "k1", "bId": "k2", "type": "法器", "value": "持有"}).status_code == 200
    assert _names(client, "relation") == ["法器"]


def test_an_uncategorized_card_adds_nothing(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    assert client.post("/concepts", json={"id": CONCEPT_A, "title": "无名氏", "type": ""}).status_code == 200
    assert client.post("/relations", json={"id": RELATION_A, "aId": "k1", "bId": "k2", "type": ""}).status_code == 200
    assert _concept(client, CONCEPT_A)["type"] == ""
    assert (_relation(client, RELATION_A)["type"], _relation(client, RELATION_A)["value"]) == ("", "")
    assert len(_categories(client)) == 4


def test_a_whitespace_only_category_is_refused(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    before = client.get("/work").json()
    assert client.post("/concepts", json={"id": CONCEPT_A, "title": "铜镜", "type": "  "}).status_code == 422
    assert client.patch("/concepts/k1", json={"type": " "}).status_code == 422
    assert client.post("/relations", json={"id": RELATION_A, "aId": "k1", "bId": "k2", "type": "\t"}).status_code == 422
    assert client.get("/work").json() == before


def test_deleting_the_last_card_of_a_category_without_a_template_removes_it(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    assert client.post("/concepts", json={"id": CONCEPT_A, "title": "铜镜", "type": "法器"}).status_code == 200
    assert client.post("/concepts", json={"id": CONCEPT_B, "title": "铜铃", "type": "法器"}).status_code == 200
    assert client.delete(f"/concepts/{CONCEPT_A}").status_code == 200
    assert "法器" in _names(client, "concept")  # 还有一张
    assert client.delete(f"/concepts/{CONCEPT_B}").status_code == 200
    assert _names(client, "concept") == ["人物", "势力", "物件", "地点"]


def test_deleting_the_last_card_of_a_category_with_a_template_keeps_it(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    assert client.post("/concepts", json={"id": CONCEPT_A, "title": "铜镜", "type": "法器"}).status_code == 200
    category = next(row for row in _categories(client) if row["name"] == "法器")
    assert client.patch(f"/card-categories/{category['id']}", json={"template": "来历："}).status_code == 200
    assert client.delete(f"/concepts/{CONCEPT_A}").status_code == 200
    assert "法器" in _names(client, "concept")


def test_changing_category_adds_the_new_one_and_drops_an_empty_old_one(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    # k3 是「物件」唯一的一张卡；k4 是「地点」唯一的一张，给「地点」写个模板。
    place = next(row for row in _categories(client) if row["name"] == "地点")
    assert client.patch(f"/card-categories/{place['id']}", json={"template": "方位："}).status_code == 200
    assert client.patch("/concepts/k3", json={"type": "法器"}).status_code == 200
    assert client.patch("/concepts/k4", json={"type": "法器"}).status_code == 200
    assert _names(client, "concept") == ["人物", "势力", "地点", "法器"]
    assert [row["position"] for row in _categories(client, "concept")] == [0, 1, 2, 3]
    # 换回来、换成未分类：「法器」最后一张卡没了，模板空，拿掉。
    assert client.patch("/concepts/k3", json={"type": ""}).status_code == 200
    assert client.patch("/concepts/k4", json={"type": "地点"}).status_code == 200
    assert _names(client, "concept") == ["人物", "势力", "地点"]


def test_a_manually_created_empty_category_survives_unrelated_writes(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    assert client.post("/card-categories", json={"kind": "concept", "name": "空着的"}).status_code == 200
    assert client.post("/concepts", json={"id": CONCEPT_A, "title": "铜镜", "type": "法器"}).status_code == 200
    assert client.delete(f"/concepts/{CONCEPT_A}").status_code == 200
    assert client.patch("/concepts/k1", json={"title": "沈砚（改）"}).status_code == 200
    assert "空着的" in _names(client, "concept")


def test_deleting_a_concept_prunes_the_categories_of_the_relations_it_takes_along(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    assert client.patch("/relations/rel1", json={"type": "宿敌"}).status_code == 200
    assert _names(client, "relation") == ["宿敌"]
    # 删程录事（k5）连带删掉 rel1（外键），「宿敌」再没有关系卡、模板空 → 拿掉；程录事的「人物」还有沈砚，留着。
    assert client.delete("/concepts/k5").status_code == 200
    assert _names(client, "relation") == []
    assert "人物" in _names(client, "concept")


def _adopted_removal(client: TestClient, seeded: Path, relation_id: str) -> tuple[str, str]:
    """走「采纳删关系」那一条真路：记一条删除提议 → 带墓碑删 → 记采纳。回（提议 id，墓碑 id），撤回走 `restore-removed`。"""
    from backend.agent_tools import propose_relation_remove

    item = propose_relation_remove(str(seeded), f"remove-{relation_id}", f"remove-{relation_id}", relation_id, "r")["item"]
    removed = client.delete(f"/relations/{relation_id}", params={"tombstone": 1}).json()
    application = {"kind": "relationRemove", "targetId": relation_id, "tombstoneId": removed["tombstoneId"]}
    assert _adopt(client, item["id"], application).status_code == 200
    return item["id"], removed["tombstoneId"]


def test_restoring_a_removed_relation_brings_its_category_back(seeded: Path) -> None:
    """撤回删除（墓碑复原）也算建卡：删的时候它是「宿敌」最后一张、模板空，清单里拿掉了；放回来，分类跟着回来。"""
    client = TestClient(create_app(seeded))
    assert client.patch("/relations/rel1", json={"type": "宿敌"}).status_code == 200
    item_id, _ = _adopted_removal(client, seeded, "rel1")
    assert _names(client, "relation") == []
    restored = client.post(f"/change-items/{item_id}/restore-removed")
    assert restored.status_code == 200
    assert _names(client, "relation") == ["宿敌"]
    assert (_relation(client, "rel1")["type"], _relation(client, "rel1")["value"]) == ("宿敌", "怀疑")
    assert [(row["id"], row["type"], row["value"]) for row in restored.json()["restored"]["relations"]] == [("rel1", "宿敌", "怀疑")]


def test_a_tombstone_taken_before_the_migration_restores_in_the_new_shape(seeded: Path) -> None:
    """墓碑在协作库里，作品库升级时它不跟着迁移：那时存下的关系行没有 `value`、`type` 是线上的字——复原时照迁移的规矩读。"""
    client = TestClient(create_app(seeded))
    old_row = {key: value for key, value in _relation_row(seeded, "rel2").items() if key != "value"}
    old_row["type"] = "隶属"
    item_id, tombstone_id = _adopted_removal(client, seeded, "rel2")
    # 把这一份墓碑换成迁移之前的样子（关系行原样 `SELECT *`，那时没有 `value`）。
    with closed_after(_connect(seeded)) as conn:
        conn.execute("UPDATE tombstone SET payload_json=? WHERE id=?", (json.dumps({"relation": old_row, "snapshots": []}, ensure_ascii=False), tombstone_id))
        conn.commit()
    assert client.post(f"/change-items/{item_id}/restore-removed").status_code == 200
    assert (_relation(client, "rel2")["type"], _relation(client, "rel2")["value"]) == ("", "隶属")
    assert _names(client, "relation") == []


def _relation_row(package: Path, relation_id: str) -> dict[str, Any]:
    with closing(sqlite3.connect(package / "work.sqlite3")) as conn:
        conn.row_factory = sqlite3.Row
        row = conn.execute("SELECT * FROM relation WHERE id = ?", (relation_id,)).fetchone()
    return dict(row)


def test_relation_value_is_written_on_its_own(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    assert client.post("/relations", json={"id": RELATION_A, "aId": "k1", "bId": "k3", "type": "持有", "value": "藏着", "directed": True}).status_code == 200
    assert (_relation(client, RELATION_A)["type"], _relation(client, RELATION_A)["value"]) == ("持有", "藏着")
    assert client.patch(f"/relations/{RELATION_A}", json={"value": "交出"}).status_code == 200
    assert (_relation(client, RELATION_A)["type"], _relation(client, RELATION_A)["value"]) == ("持有", "交出")
    # 改值不牵动清单。
    assert _names(client, "relation") == ["持有"]


def test_address_forms_are_gone_from_every_card_write_and_read(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    assert all("addressForms" not in concept for concept in client.get("/work").json()["concepts"])
    assert client.patch("/concepts/k1", json={"addressForms": []}).status_code == 422
    schema = client.get("/openapi.json").json()["components"]["schemas"]
    assert "addressForms" not in schema["Concept"]["properties"]
    assert "AddressForm" not in schema and "HistoryAddressForm" not in schema
    assert "forms" not in schema["HistoryFieldValue"]["properties"]


# ---------------------------------------------------------------------------
# AI：读分类、提议（走产品入口 `agent.dispatch`）
# ---------------------------------------------------------------------------


def _scripted(calls: list[tuple[str, dict[str, Any]]], returns: list[Any]) -> FunctionModel:
    """第一回合把 `calls` 一次发完（每一条一个工具调用），第二回合收住；工具回包记进 `returns`。"""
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


def _dispatch(seeded: Path, monkeypatch: pytest.MonkeyPatch, thread: str, calls: list[tuple[str, dict[str, Any]]]) -> list[Any]:
    returns: list[Any] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _scripted(calls, returns))
    status, stream = run_agui_dispatch(seeded, thread, f"{thread}-run", "照分类建卡")
    assert status == 200 and "RUN_ERROR" not in stream
    return returns


def _templated(client: TestClient, kind: str, name: str, template: str) -> None:
    existing = next((row for row in _categories(client, kind) if row["name"] == name), None)
    if existing is None:
        assert client.post("/card-categories", json={"kind": kind, "name": name, "template": template}).status_code == 200
    else:
        assert client.patch(f"/card-categories/{existing['id']}", json={"template": template}).status_code == 200


def _card_args(**values: Any) -> dict[str, Any]:
    return {"action": "add", "id": None, "at": None, "description": None, "exists_from": None, "exists_until": None, "rationale": "r", **values}


def _relation_args(**values: Any) -> dict[str, Any]:
    return {"action": "add", "id": None, "a_id": None, "b_id": None, "value": None, "card_type": None, "description": None, "directed": None, "rationale": "r", **values}


def test_list_card_categories_shows_names_templates_counts_and_uncategorized(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    client = TestClient(create_app(seeded))
    _templated(client, "concept", "人物", "籍贯：\n性情：")
    assert client.post("/concepts", json={"id": CONCEPT_A, "title": "无名氏", "type": ""}).status_code == 200
    assert client.patch("/relations/rel1", json={"type": "人物关系"}).status_code == 200
    returns = _dispatch(seeded, monkeypatch, "list-categories", [("list_card_categories", {})])
    # 每个分类带它的 id（作者 10-14 分类工具：propose_card_category 改名、挪、删、改设置要指它）；id 是建书时铸的，从清单里认。
    ids = {(row["kind"], row["name"]): row["id"] for row in client.get("/card-categories").json()["cardCategories"]}
    assert returns == [{
        "concept": {
            "categories": [
                {"id": ids["concept", "人物"], "name": "人物", "description": "", "template": "籍贯：\n性情：", "fields": [], "card_count": 2, "declared": True},
                {"id": ids["concept", "势力"], "name": "势力", "description": "", "template": "", "fields": [], "card_count": 1, "declared": True},
                {"id": ids["concept", "物件"], "name": "物件", "description": "", "template": "", "fields": [], "card_count": 1, "declared": True},
                {"id": ids["concept", "地点"], "name": "地点", "description": "", "template": "", "fields": [], "card_count": 1, "declared": True},
            ],
            "uncategorized": 1,
        },
        "relation": {
            "categories": [{"id": ids["relation", "人物关系"], "name": "人物关系", "description": "", "template": "", "fields": [], "card_count": 1, "declared": True}],
            "uncategorized": 1,
        },
    }]


def test_a_new_card_with_empty_text_gets_the_template_and_a_written_one_keeps_its_own(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    client = TestClient(create_app(seeded))
    _templated(client, "concept", "人物", "籍贯：\n性情：")
    _dispatch(seeded, monkeypatch, "add-templated", [
        ("propose_card", _card_args(title="许捕头", card_type="人物")),
        ("propose_card", _card_args(title="韩夫人", card_type="人物", description="城南绸庄的东家。")),
        ("propose_card", _card_args(title="铜镜", card_type="物件")),
        ("propose_card", _card_args(title="无名氏")),
    ])
    added = {item["payload"]["title"]: item["payload"] for item in list_items(seeded) if item["kind"] == "card.add"}
    assert (added["许捕头"]["type"], added["许捕头"]["description"]) == ("人物", "籍贯：\n性情：")
    assert (added["韩夫人"]["type"], added["韩夫人"]["description"]) == ("人物", "城南绸庄的东家。")
    assert (added["铜镜"]["type"], added["铜镜"]["description"]) == ("物件", "")
    assert (added["无名氏"]["type"], added["无名氏"]["description"]) == ("", "")


def test_a_new_relation_carries_category_and_value_apart_and_takes_the_template(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    client = TestClient(create_app(seeded))
    _templated(client, "relation", "人物关系", "起因：\n走向：")
    _dispatch(seeded, monkeypatch, "relation-add", [
        ("propose_relation", _relation_args(a_id="k1", b_id="k2", value="师徒", card_type="人物关系", directed=True)),
        ("propose_relation", _relation_args(a_id="k3", b_id="k4", value="藏于")),
    ])
    payloads = sorted((item["payload"] for item in list_items(seeded) if item["kind"] == "relation.add"), key=lambda payload: payload["value"])
    assert [(p["type"], p["value"], p["directed"], p["description"]) for p in payloads] == [
        ("人物关系", "师徒", True, "起因：\n走向："),
        ("", "藏于", False, ""),
    ]
    # 新记的一律带 `value` 那一格（前端拿「有没有这个键」认迁移前的老提议）。
    assert all("value" in payload for payload in payloads)


def _retype(seeded: Path, monkeypatch: pytest.MonkeyPatch, thread: str, card_id: str, card_type: str) -> dict[str, Any]:
    _dispatch(seeded, monkeypatch, thread, [("propose_card", _card_args(action="set_type", id=card_id, card_type=card_type))])
    items = [item for item in list_items(seeded) if item["kind"] == "card.fields"]
    assert len(items) == 1
    return items[0]


@pytest.mark.parametrize(("current", "expected"), [
    ("", "籍贯：\n性情："),                    # 正文为空 → 新分类的模板
    ("名称：\n规模：", "籍贯：\n性情："),        # 正文逐字还是旧分类（势力）的模板 → 新分类的模板
    ("名称：\n规模：改过一笔", None),            # 改过 → 不动，提议里没有正文那一格
])
def test_changing_category_follows_the_template_rule(seeded: Path, monkeypatch: pytest.MonkeyPatch, current: str, expected: str | None) -> None:
    client = TestClient(create_app(seeded))
    _templated(client, "concept", "势力", "名称：\n规模：")
    _templated(client, "concept", "人物", "籍贯：\n性情：")
    assert client.put("/cards/concept/k2/text", json={"timePointId": None, "text": current}).status_code == 200
    item = _retype(seeded, monkeypatch, f"retype-{len(current)}", "k2", "人物")
    assert item["target"] == {"kind": "concept", "id": "k2"}
    # E 单起 base 另记改名、别名那两格（提议那一刻的样子）。
    assert item["base"] == {"exists": True, "kind": "concept", "id": "k2", "cardType": "势力", "description": current, "title": "巡夜司", "aliases": []}
    assert item["payload"] == ({"cardType": "人物"} if expected is None else {"cardType": "人物", "description": expected})


def test_changing_to_a_category_without_a_template_leaves_the_text(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    client = TestClient(create_app(seeded))
    assert client.put("/cards/concept/k2/text", json={"timePointId": None, "text": ""}).status_code == 200
    item = _retype(seeded, monkeypatch, "retype-plain", "k2", "门派")
    assert item["payload"] == {"cardType": "门派"}


def test_changing_a_relation_category_follows_the_same_rule(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    client = TestClient(create_app(seeded))
    _templated(client, "relation", "人物关系", "起因：")
    assert client.put("/cards/relation/rel2/text", json={"timePointId": None, "text": ""}).status_code == 200
    item = _retype(seeded, monkeypatch, "retype-relation", "rel2", "人物关系")
    # E 单起 base 另记两端、方向、别名那几格（提议那一刻的样子）。
    assert item["base"] == {
        "exists": True, "kind": "relation", "id": "rel2", "cardType": "", "value": "隶属", "description": "",
        "aId": "k1", "bId": "k2", "directed": True, "aliases": [],
    }
    assert item["payload"] == {"cardType": "人物关系", "description": "起因："}


def test_retype_only_touches_the_initial_text_not_the_snapshots(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """套模板只动「最初那一份」正文（`description`）：沈砚在 t3 / t5 各有一份按时刻的正文，提议里没有它们。"""
    client = TestClient(create_app(seeded))
    _templated(client, "concept", "官员", "品级：")
    assert client.put("/cards/concept/k1/text", json={"timePointId": None, "text": ""}).status_code == 200
    item = _retype(seeded, monkeypatch, "retype-snapshots", "k1", "官员")
    assert item["payload"] == {"cardType": "官员", "description": "品级："}
    assert set(item["payload"]) <= {"cardType", "value", "description"}


def test_a_relation_removal_records_the_value_in_its_base(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """提议删关系，记下的 `base` 总带 `value` 那一格，线上没写字的也带（空串）：前端拿「`base` 里有没有 `value` 这个键」分辨
    迁移之前记的老提议（那时 `type` 是线上的字），缺了这一格新提议会被当成老的读、判成「已变」。走产品入口（`agent.dispatch`）。"""
    client = TestClient(create_app(seeded))
    assert client.post("/relations", json={"id": RELATION_A, "aId": "k1", "bId": "k3", "type": "持有", "value": ""}).status_code == 200
    _dispatch(seeded, monkeypatch, "remove-base", [
        ("propose_relation", _relation_args(action="remove", id="rel1")),
        ("propose_relation", _relation_args(action="remove", id=RELATION_A)),
    ])
    bases = {item["target"]["id"]: item["base"] for item in list_items(seeded) if item["kind"] == "relation.remove"}
    assert bases["rel1"] == {
        "exists": True, "id": "rel1", "a_id": "k1", "b_id": "k5", "type": "", "value": "怀疑",
        "description": "沈砚只见过墨点，还不知道有这个人。",
    }
    assert "value" in bases[RELATION_A] and bases[RELATION_A]["value"] == ""
    assert bases[RELATION_A]["type"] == "持有"


def test_changing_a_relation_value_is_a_card_fields_proposal_without_template(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _dispatch(seeded, monkeypatch, "relation-value", [("propose_relation", _relation_args(action="set_value", id="rel1", value="猜忌"))])
    item = next(item for item in list_items(seeded) if item["kind"] == "card.fields")
    assert (item["target"], item["payload"]) == ({"kind": "relation", "id": "rel1"}, {"value": "猜忌"})
    assert item["base"]["value"] == "怀疑"


def test_a_category_change_and_a_value_change_on_one_relation_are_not_alternatives(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _dispatch(seeded, monkeypatch, "relation-both", [
        ("propose_card", _card_args(action="set_type", id="rel1", card_type="人物关系")),
        ("propose_relation", _relation_args(action="set_value", id="rel1", value="猜忌")),
        ("propose_relation", _relation_args(action="set_value", id="rel1", value="提防")),
    ])
    items = [item for item in list_items(seeded) if item["kind"] == "card.fields"]
    groups = {item["payload"].get("value", item["payload"].get("cardType")): item["variantGroup"] for item in items}
    assert groups["人物关系"] != groups["猜忌"]
    # 两个改值的是同一处的两个候选。
    assert groups["猜忌"] == groups["提防"]


@pytest.mark.parametrize(("call", "message"), [
    (("propose_card", {"action": "set_type", "id": "k1", "card_type": "人物"}), "已经是「人物」"),
    (("propose_card", {"action": "set_type", "id": "k1"}), "card_type"),
    (("propose_card", {"action": "set_type", "id": "n1", "card_type": "人物"}), "计划节点"),
    (("propose_relation", {"action": "set_value", "id": "k1", "value": "x"}), "查不到关系卡"),
    (("propose_relation", {"action": "set_value", "id": "rel1", "value": "怀疑"}), "已经是「怀疑」"),
])
def test_card_field_proposals_explain_what_is_wrong(seeded: Path, monkeypatch: pytest.MonkeyPatch, call: tuple[str, dict[str, Any]], message: str) -> None:
    name, values = call
    args = _card_args(**values) if name == "propose_card" else _relation_args(**values)
    returns = _dispatch(seeded, monkeypatch, "bad-fields", [(name, args)])
    assert returns[0]["error"] == "invalid_target" and message in returns[0]["message"]
    assert list_items(seeded) == []


def test_check_draft_and_read_card_no_longer_speak_of_address_forms(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    returns = _dispatch(seeded, monkeypatch, "no-address", [
        ("read_card", {"id": "k1", "at": "now", "include": ["current", "aliases_terms"]}),
        ("check_draft", {"chapter_id": "c3", "draft_text": "程录事说：“沈砚，你来了。”"}),
    ])
    card, checked = returns
    assert card["found"] is True and card["card_type"] == "人物" and "terms" not in card
    assert all(issue["kind"] in {"not_yet_present", "already_gone"} for issue in checked["issues"])
    tool_text = json.dumps({name: tool.description + json.dumps(tool.function_schema.json_schema, ensure_ascii=False)
                            for name, tool in agent_module._get_agent()._function_toolset.tools.items()}, ensure_ascii=False)
    prompts = "\n".join(agent_module._get_agent()._system_prompts)
    assert "称谓" not in tool_text and "称呼" not in tool_text
    assert "称谓" not in prompts and "称呼" not in prompts


def test_read_card_gives_the_model_the_cards_aliases_with_or_without_current(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """只要别名时交给模型的是那张卡真的两个别名；带 current 时卡面那一份照旧，别名同样在（单子 order-be-aliases-terms）。

    ~~`aliases_terms` 取 `read_aliases_terms(...)` 回包里的 `terms`~~：10-06 删称谓以后那一份只有 `aliases`，模型拿到的一直是空表。
    """
    client = TestClient(create_app(seeded))
    assert client.patch("/concepts/k1", json={"aliases": ["阿砚", "沈巡使"]}).status_code == 200
    only, both, current = _dispatch(seeded, monkeypatch, "read-aliases", [
        ("read_card", {"id": "k1", "at": "now", "include": ["aliases_terms"]}),
        ("read_card", {"id": "k1", "at": "now", "include": ["current", "aliases_terms"]}),
        ("read_card", {"id": "k1", "at": "now", "include": ["current"]}),
    ])
    # 回包总带此刻（单子 order-be-versions-now）：~~只要别名时整份就是 `{aliases_terms}`~~，此刻同带 current 那一份。
    assert only == {"now": current["now"], "aliases_terms": ["阿砚", "沈巡使"]}
    assert current["found"] is True and current["title"] == "沈砚" and "aliases_terms" not in current
    assert both == {**current, "aliases_terms": ["阿砚", "沈巡使"]}


def test_read_card_says_when_versions_or_aliases_could_not_be_read(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """各版 / 别名那一样自己没读到时，那一样旁边的 `_note` 说为什么（单子 order-be-field-changes「别的格」）。

    ~~只取列表、没读到就是空表~~：模型分不出「没这张卡 / 时间点不对」和「没有改版 / 没有别名」。卡面那一份已经说了找不到的不重复；
    带 current 时卡面找得到、只是各版里一个时间点查不到，卡面那几格照旧、不被冲掉。
    """
    only_versions, only_aliases, bad_point, current_bad_point, current_missing, fine = _dispatch(seeded, monkeypatch, "read-misses", [
        ("read_card", {"id": "没有这张卡", "at": "now", "include": ["versions"]}),
        ("read_card", {"id": "没有这张卡", "at": "now", "include": ["aliases_terms"]}),
        ("read_card", {"id": "k1", "at": "now", "include": ["versions"], "version_at_ids": ["t-nowhere"]}),
        ("read_card", {"id": "k1", "at": "now", "include": ["current", "versions"], "version_at_ids": ["t-nowhere"]}),
        ("read_card", {"id": "没有这张卡", "at": "now", "include": ["current", "versions", "aliases_terms"]}),
        ("read_card", {"id": "k1", "at": "now", "include": ["versions", "aliases_terms"]}),
    ])
    # 回包总带此刻（单子 order-be-versions-now）：~~整份只有那一样和它的 `_note`~~，此刻同带 current 那一份。
    now = current_bad_point["now"]
    assert only_versions == {"now": now, "versions": [], "field_changes": [], "versions_note": "设定卡「没有这张卡」不存在或不唯一"}
    assert only_aliases == {"now": now, "aliases_terms": [], "aliases_terms_note": "找不到这张设定卡"}
    assert bad_point == {"now": now, "versions": [], "field_changes": [], "versions_note": "查不到：时间轴上的时间点 t-nowhere"}
    assert current_bad_point["found"] is True and current_bad_point["title"] == "沈砚" and current_bad_point["versions"] == []
    assert current_bad_point["versions_note"] == "查不到：时间轴上的时间点 t-nowhere"
    assert current_missing["found"] is False and "versions_note" not in current_missing and "aliases_terms_note" not in current_missing
    assert "versions_note" not in fine and "aliases_terms_note" not in fine and fine["versions"]


def test_read_card_shows_a_relation_with_its_value_on_the_line(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    returns = _dispatch(seeded, monkeypatch, "read-relation", [("read_card", {"id": "rel1", "at": "t5"})])
    assert (returns[0]["title"], returns[0]["card_type"], returns[0]["value"]) == ("沈砚 →怀疑→ 程录事", "", "怀疑")


def test_the_prompt_says_when_to_look_at_the_categories() -> None:
    agent_module._agent = None
    prompts = "\n".join(agent_module._get_agent()._system_prompts)
    assert "list_card_categories：新建设定卡、换分类、填字段值之前先看现在有哪些分类、各自的描述、正文模板和字段" in prompts
    assert "分类和模板用 list_card_categories 看" in agent_module.opening_inventory(sample_seed())


# ---------------------------------------------------------------------------
# 采纳记录（前端照提议写进作品之后记的那一笔）
# ---------------------------------------------------------------------------


def _adopt(client: TestClient, item_id: str, application: dict[str, Any]) -> Any:
    return client.patch(f"/change-items/{item_id}/status", json={"status": "adopted", "application": application})


def test_adopting_a_card_fields_proposal_records_before_and_after(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    client = TestClient(create_app(seeded))
    _templated(client, "relation", "人物关系", "起因：")
    assert client.put("/cards/relation/rel2/text", json={"timePointId": None, "text": ""}).status_code == 200
    item = _retype(seeded, monkeypatch, "adopt-fields", "rel2", "人物关系")
    # 前端照提议落：分类、正文一起改（同一条提议）。
    assert client.patch("/relations/rel2", json={"type": "人物关系"}).status_code == 200
    assert client.put("/cards/relation/rel2/text", json={"timePointId": None, "text": "起因："}).status_code == 200
    good = {"kind": "cardFields", "cardKind": "relation", "cardId": "rel2",
            "before": {"cardType": "", "description": ""}, "after": {"cardType": "人物关系", "description": "起因："}}
    for bad in (
        {**good, "before": {"cardType": ""}},                                   # 两边的键不一样
        {**good, "before": {}, "after": {}},                                    # 什么都没改
        {**good, "before": {"title": "x"}, "after": {"title": "y"}},            # 不认识的格子
        {**good, "cardKind": "concept", "before": {"value": "a"}, "after": {"value": "b"}},  # 概念卡没有「值」
        {**good, "after": {"cardType": 1, "description": ""}},                  # 不是字
    ):
        assert _adopt(client, item["id"], bad).status_code == 422
    assert _adopt(client, item["id"], good).status_code == 200


def test_adopting_a_new_relation_records_its_value(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    client = TestClient(create_app(seeded))
    _dispatch(seeded, monkeypatch, "adopt-relation", [("propose_relation", _relation_args(a_id="k3", b_id="k4", value="藏于"))])
    item = next(item for item in list_items(seeded) if item["kind"] == "relation.add")
    relation_id = item["payload"]["id"]
    assert client.post("/relations", json={"id": relation_id, "aId": "k3", "bId": "k4", "type": "", "value": "藏于"}).status_code == 200
    application = {"kind": "relationAdd", "relationId": relation_id, "aId": "k3", "bId": "k4", "type": "", "value": "藏于",
                   "directed": False, "description": ""}
    without_value = {key: value for key, value in application.items() if key != "value"}
    assert _adopt(client, item["id"], without_value).status_code == 422
    assert _adopt(client, item["id"], application).status_code == 200


def test_adopting_an_uncategorized_new_card_is_accepted(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """~~`cardAdd` 的 `cardType` 必须有字~~：分类可空（作者定的第 4 条）；只有空白照旧不认（前端判定层同一条）。"""
    client = TestClient(create_app(seeded))
    _dispatch(seeded, monkeypatch, "adopt-untyped", [("propose_card", _card_args(title="无名氏"))])
    item = next(item for item in list_items(seeded) if item["kind"] == "card.add")
    card_id = item["payload"]["id"]
    assert client.post("/concepts", json={"id": card_id, "title": "无名氏", "type": ""}).status_code == 200
    application = {"kind": "cardAdd", "cardKind": "concept", "cardId": card_id, "cardType": "", "title": "无名氏",
                   "description": "", "existsFrom": None, "existsUntil": None, "afterId": None}
    assert _adopt(client, item["id"], {**application, "cardType": "  "}).status_code == 422
    assert _adopt(client, item["id"], application).status_code == 200


def test_a_pending_old_relation_add_is_merged_in_the_migrated_shape(seeded: Path) -> None:
    """迁移之前记下、还没处理的「新增关系」（payload 没有 `value`，`type` 是线上的字）：模型这一轮读到的叠加视图照迁移的规矩读。"""
    from backend.agent_tools import _merged_work
    from backend.change_set import append_item

    append_item(seeded, thread_id="old-add", round_id="old-add", kind="relation.add", target={"a_id": "k3", "b_id": "k4"},
                payload={"id": RELATION_B, "type": "藏于", "directed": False, "description": ""}, rationale="r", base={})
    merged, view = _merged_work(load_work(seeded), str(seeded), "old-add")
    relation = next(item for item in merged["relations"] if item["id"] == RELATION_B)
    assert view["applied"] and (relation["type"], relation["value"]) == ("", "藏于")
