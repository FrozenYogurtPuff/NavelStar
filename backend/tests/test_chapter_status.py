"""章节状态（CHAPTERSTATE 第 1 节，作者 12-22「全部修改。」清单第 23 条）：草稿 / 定稿 / 已发布三档，缺省草稿，只是一个标记。

- 存：第 15 版只加一张表 `chapter_status`（不是草稿的那几章各一行）；旧书升上来每一章都是草稿，别的表一个字节不动、不多一份历史版本。
- 改：`PUT /chapters/status` 几章一起改是一笔；一章不在 404、一章都不写；不推正文的版本号、不碰正文。
- 跟着书走：撤回删除、撤销合章（被合掉的那一章回来带着原来那一档）、拆出来的新章是草稿、合并后按留下的那一章；进历史版本（比较里报
  「状态」、整本还原、单条拿回都跟着回去）、进作品包（导出再导入还在）。
- AI 读得到（`list_chapters` 每章带「状态」，外面接进来的工具走同一个函数），没有改它的工具参数。
"""
from __future__ import annotations

import json
import sqlite3
from contextlib import closing
from pathlib import Path
from typing import Any

import pytest
from starlette.testclient import TestClient

from backend import storage
from backend.app import create_app
from backend.history import create_version, list_versions, restore_version
from backend.package_transfer import export_package, import_package
from backend.storage import CHAPTER_STATUS_TABLE, connect, create_package, load_work, sample_seed

STATUS = "/chapters/status"
NEW_CHAPTER_ID = "01J0000000000000000000CS01"


def _statuses(client: TestClient) -> dict[str, str]:
    return {chapter["id"]: chapter["status"] for chapter in client.get("/work").json()["chapters"]}


def _set(client: TestClient, pairs: dict[str, str]) -> Any:
    return client.put(STATUS, json={"statuses": [{"chapterId": key, "status": value} for key, value in pairs.items()]})


def _rows(package: Path) -> list[tuple[str, str]]:
    with closing(sqlite3.connect(package / "work.sqlite3")) as conn:
        return [tuple(row) for row in conn.execute(f"SELECT chapter_id, status FROM {CHAPTER_STATUS_TABLE} ORDER BY chapter_id")]


# ---------------------------------------------------------------------------
# 存：迁移 15
# ---------------------------------------------------------------------------


def _create_at(package: Path, version: int) -> None:
    """照第 `version` 版的程序造一本书（`database-guidelines.md`「Testing migration N」：只跑到 N 的迁移、拿老种子种）。"""
    original_version, original_migrations = storage.CURRENT_SCHEMA_VERSION, storage.MIGRATIONS
    storage.CURRENT_SCHEMA_VERSION = version
    storage.MIGRATIONS = {step: run for step, run in original_migrations.items() if step <= version}
    try:
        create_package(package, sample_seed())
    finally:
        storage.CURRENT_SCHEMA_VERSION, storage.MIGRATIONS = original_version, original_migrations


def _dump(package: Path) -> dict[str, Any]:
    with closing(sqlite3.connect(package / "work.sqlite3")) as conn:
        objects = sorted(tuple(row) for row in conn.execute("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'"))
        tables = [name for kind, name, _sql in objects if kind == "table"]
        rows = {table: sorted(tuple(row) for row in conn.execute(f"SELECT * FROM {table}")) for table in tables}
    return {"objects": objects, "rows": rows}


def test_an_old_book_opens_as_v15_with_every_chapter_a_draft_and_nothing_else_changed(tmp_path: Path) -> None:
    assert storage.CURRENT_SCHEMA_VERSION == 15
    package = tmp_path / "旧书.navelstar"
    _create_at(package, 14)
    before = _dump(package)
    assert CHAPTER_STATUS_TABLE not in before["rows"]

    runs = 0
    original = storage.MIGRATIONS[15]

    def counted(conn: sqlite3.Connection) -> None:
        nonlocal runs
        runs += 1
        original(conn)

    storage.MIGRATIONS[15] = counted
    try:
        work = load_work(package)
        load_work(package)
    finally:
        storage.MIGRATIONS[15] = original

    after = _dump(package)
    assert runs == 1  # 第二次打开不再跑
    new_objects = [one for one in after["objects"] if one not in before["objects"]]
    assert [(kind, name) for kind, name, _sql in new_objects] == [("table", CHAPTER_STATUS_TABLE)]
    assert after["rows"][CHAPTER_STATUS_TABLE] == []
    for table, rows in before["rows"].items():
        if table == "work":
            assert [row[:2] for row in after["rows"][table]] == [row[:2] for row in rows]
            continue
        if table == "schema_migration":
            assert [row[0] for row in after["rows"][table]] == [row[0] for row in rows] + [15]
            continue
        assert after["rows"][table] == rows, table
    with closing(sqlite3.connect(package / "work.sqlite3")) as conn:
        assert conn.execute("SELECT schema_version FROM work").fetchone()[0] == 15
    assert {chapter["status"] for chapter in work["chapters"]} == {"draft"}
    # 打开旧书不多出一份历史版本（变异点：迁移里顺手打一个点，这里红）。
    assert list_versions(package) == []


def test_a_v14_program_refuses_a_v15_book_instead_of_reading_it_half_understood(seeded: Path) -> None:
    """旧程序打开新书：照加列、加表的老规矩，表结构比程序新就 `FutureSchemaError`（书架上「比这个程序新」），一个字不读、不写。"""
    original_version, original_migrations = storage.CURRENT_SCHEMA_VERSION, storage.MIGRATIONS
    storage.CURRENT_SCHEMA_VERSION = 14
    storage.MIGRATIONS = {step: run for step, run in original_migrations.items() if step <= 14}
    try:
        with pytest.raises(storage.FutureSchemaError):
            connect(seeded).close()
    finally:
        storage.CURRENT_SCHEMA_VERSION, storage.MIGRATIONS = original_version, original_migrations


# ---------------------------------------------------------------------------
# 改
# ---------------------------------------------------------------------------


def test_several_chapters_change_in_one_write_and_draft_takes_the_row_away(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    work = client.get("/work").json()
    revision = work["revision"]
    texts = {chapter["id"]: (chapter["text"], chapter["version"]) for chapter in work["chapters"]}

    response = _set(client, {"c1": "final", "c3": "published"})
    assert response.status_code == 200, response.text
    assert response.json() == {"revision": revision + 1}
    assert _statuses(client) == {**{key: "draft" for key in texts}, "c1": "final", "c3": "published"}
    assert _rows(seeded) == [("c1", "final"), ("c3", "published")]
    # 只是一个标记：正文、正文的版本号一个不动。
    after = client.get("/work").json()
    assert {chapter["id"]: (chapter["text"], chapter["version"]) for chapter in after["chapters"]} == texts

    assert _set(client, {"c1": "draft", "c3": "final"}).status_code == 200
    assert _rows(seeded) == [("c3", "final")]


@pytest.mark.parametrize(
    ("body", "status"),
    [
        ({"statuses": [{"chapterId": "c1", "status": "final"}, {"chapterId": "nope", "status": "final"}]}, 404),
        ({"statuses": [{"chapterId": "c1", "status": "final"}, {"chapterId": "c1", "status": "published"}]}, 422),
        ({"statuses": [{"chapterId": "c1", "status": "done"}]}, 422),
        ({"statuses": []}, 422),
    ],
)
def test_a_bad_request_writes_nothing(seeded: Path, body: dict[str, Any], status: int) -> None:
    client = TestClient(create_app(seeded))
    revision = client.get("/work").json()["revision"]
    assert client.put(STATUS, json=body).status_code == status
    assert _rows(seeded) == []
    assert client.get("/work").json()["revision"] == revision


def test_changing_a_status_takes_the_days_first_change_point_like_other_writes(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    assert _set(client, {"c2": "final"}).status_code == 200
    assert [row["source"] for row in list_versions(seeded)] == ["session"]


# ---------------------------------------------------------------------------
# 跟着书走
# ---------------------------------------------------------------------------


def test_a_deleted_chapter_comes_back_with_its_status(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    _set(client, {"c2": "published"})
    stone = client.delete("/chapters/c2?tombstone=1").json()["tombstoneId"]
    assert "c2" not in _statuses(client)
    assert client.post(f"/tombstones/{stone}/restore").status_code == 200
    assert _statuses(client)["c2"] == "published"


def test_a_split_off_chapter_is_a_draft_and_the_original_keeps_its_status(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    _set(client, {"c3": "final"})
    response = client.post("/chapters/c3/split", json={"newChapterId": NEW_CHAPTER_ID, "offset": 105, "newTitle": "南市"})
    assert response.status_code == 200, response.text
    statuses = _statuses(client)
    assert statuses["c3"] == "final" and statuses[NEW_CHAPTER_ID] == "draft"


def test_a_merge_keeps_the_kept_chapters_status_and_undo_brings_the_other_back_with_its_own(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    _set(client, {"c1": "published", "c2": "final"})
    merge = client.post("/chapters/merge", json={"chapterIds": ["c1", "c2"], "keepChapterId": "c2"})
    assert merge.status_code == 200, merge.text
    statuses = _statuses(client)
    assert "c1" not in statuses and statuses["c2"] == "final"

    undo = client.post("/chapters/structure-undo", json={"kind": "chapterMerge", **{key: merge.json()[key] for key in ("before", "after")}})
    assert undo.status_code == 200, undo.text
    statuses = _statuses(client)
    assert statuses["c1"] == "published" and statuses["c2"] == "final"


def test_history_reports_the_status_and_restoring_a_version_brings_it_back(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    _set(client, {"c1": "final"})
    version = create_version(seeded, label="定稿那一刻")["id"]
    _set(client, {"c1": "published", "c4": "final"})

    comparison = client.get("/history/compare", params={"from": version, "to": "current"}).json()
    changed = {change["id"]: change for change in comparison["changes"] if change["kind"] == "chapter"}
    assert set(changed) == {"c1", "c4"}
    assert all("status" in change["fields"] for change in changed.values())
    detail = client.get("/history/compare/entry", params={"from": version, "to": "current", "kind": "chapter", "id": "c1"}).json()
    status = next(field for field in detail["fields"] if field["field"] == "status")
    assert (status["before"]["text"], status["after"]["text"]) == ("定稿", "已发布")

    restore_version(seeded, version)
    assert {key: value for key, value in _statuses(client).items() if value != "draft"} == {"c1": "final"}


def test_taking_back_one_chapter_from_history_brings_its_status_back(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    _set(client, {"c1": "final", "c2": "final"})
    version = create_version(seeded, label="两章定稿")["id"]
    _set(client, {"c1": "published", "c2": "published"})

    response = client.post(f"/history/{version}/take-back", json={"kind": "chapter", "id": "c1"})
    assert response.status_code == 200, response.text
    statuses = _statuses(client)
    assert statuses["c1"] == "final" and statuses["c2"] == "published"


def test_the_status_travels_inside_an_exported_book(seeded: Path, tmp_path: Path) -> None:
    client = TestClient(create_app(seeded))
    _set(client, {"c5": "published"})
    artifact = export_package(seeded)
    try:
        other = tmp_path / "另一本.navelstar"
        create_package(other, {"title": "另一本"})
        import_package(other, artifact.read_bytes())
    finally:
        artifact.unlink(missing_ok=True)
    assert {chapter["id"]: chapter["status"] for chapter in load_work(other)["chapters"]}["c5"] == "published"


# ---------------------------------------------------------------------------
# AI：读得到、改不了
# ---------------------------------------------------------------------------


def test_the_ai_chapter_list_says_each_chapters_status(seeded: Path) -> None:
    from types import SimpleNamespace

    import backend.agent as agent_module

    TestClient(create_app(seeded)).put(STATUS, json={"statuses": [{"chapterId": "c1", "status": "final"}, {"chapterId": "c2", "status": "published"}]})
    deps = SimpleNamespace(work=load_work(seeded), package=str(seeded), call=lambda name, args, result: result)
    result = agent_module.list_chapters_tool(SimpleNamespace(deps=deps), limit=100)  # type: ignore[arg-type]
    assert [item["status"] for item in result["items"]][:3] == ["定稿", "已发布", "草稿"]


def test_no_ai_tool_can_change_a_chapters_status() -> None:
    """登记的工具（网页那一路、外面接进来的那一路是同一份 `_register_tools`）里没有一个参数收章节状态那几档。"""
    from pydantic_ai.toolsets.function import FunctionToolset

    import backend.agent as agent_module

    toolset: Any = FunctionToolset()
    agent_module._register_tools(toolset)
    schemas = json.dumps([tool.function_schema.json_schema for tool in toolset.tools.values()], ensure_ascii=False)
    assert "published" not in schemas and "已发布" not in schemas and "定稿" not in schemas
