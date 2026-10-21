"""锁定（作者 10-21）的后端——存锁、层级继承、点一下的规矩、删目标连锁一起删、还原历史、旧书迁移（AI 那一侧在 `test_locks_ai.py`）。

> 对卷落锁时，就会自动给所有章节落继承锁，给章节落锁时，就会给所有节拍落继承锁，这时候如果点击其中的某个节拍锁，则该章取消锁定，其他节拍有锁，
> 刚才开锁的节拍没锁。总之就是其他软件中老生常谈的层次中多选的那些逻辑。
"""
from __future__ import annotations

import json
import sqlite3
from collections.abc import Iterable
from contextlib import closing
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

import backend.locks as locks_module
from backend import cards, history, manuscript, materials, plan, storage, timeline
from backend.app import create_app
from backend.locks import (
    LockRef,
    effective_locks,
    lock_json,
    sorted_locks,
    toggle_lock,
    toggled_locks,
)
from backend.storage import create_package, load_work, sample_seed

ROOT = Path(__file__).resolve().parents[2]
GOLDEN = json.loads((ROOT / "contracts" / "effective-locks-golden.json").read_text(encoding="utf-8"))
WORK: dict[str, Any] = GOLDEN["work"]


def _ref(kind: str, target_id: str, version: str | None = None) -> LockRef:
    return LockRef(kind, target_id, version)


def _refs(rows: Iterable[dict[str, Any]]) -> list[LockRef]:
    return [LockRef(row["kind"], row["id"], row["versionKey"]) for row in rows]


# ---------------------------------------------------------------------------
# 有效锁：和前端同一份对拍用例
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("case", GOLDEN["cases"], ids=[case["name"] for case in GOLDEN["cases"]])
def test_effective_locks_match_the_shared_golden(case: dict[str, Any]) -> None:
    """`effective_locks` 照 `contracts/effective-locks-golden.json` 逐条一样（前端 `locks.golden.test.ts` 断的是同一份）。"""
    got = sorted_locks(effective_locks(WORK, _refs(case["locks"])))
    assert [lock_json(ref) for ref in got] == case["effective"]


# ---------------------------------------------------------------------------
# 点一下的三种情况（纯函数，合同那一份作品）
# ---------------------------------------------------------------------------


def _toggle(explicit: Iterable[LockRef], ref: LockRef) -> set[LockRef]:
    return toggled_locks(WORK, set(explicit), ref)


def _locked(explicit: Iterable[LockRef]) -> frozenset[LockRef]:
    return effective_locks(WORK, list(explicit))


def test_case_one_locks_an_unlocked_target_and_tidies_its_descendants() -> None:
    """情况 1：没锁的加一把；它底下已经有的显式锁多余了，删掉（规整），有效锁不少。"""
    before = {_ref("beat", "b1"), _ref("beat", "b2"), _ref("material", "m1")}
    after = _toggle(before, _ref("chapter", "c1"))
    assert after == {_ref("chapter", "c1"), _ref("material", "m1")}
    assert _locked(before) <= _locked(after)


def test_case_two_removes_the_targets_own_lock() -> None:
    """情况 2：它自己有显式锁，删掉；底下继承来的跟着开。"""
    after = _toggle({_ref("chapter", "c1"), _ref("material", "m1")}, _ref("chapter", "c1"))
    assert after == {_ref("material", "m1")}
    assert _ref("beat", "b2") not in _locked(after)


def test_case_three_in_the_authors_words_lock_a_chapter_then_click_one_beat() -> None:
    """作者那一句：锁章 → 点其中一个节拍 → 章不锁、其余节拍锁、那个节拍不锁。"""
    after = _toggle({_ref("chapter", "c1")}, _ref("beat", "b2"))
    assert after == {_ref("beat", "b1"), _ref("beat", "b3")}
    locked = _locked(after)
    assert _ref("chapter", "c1") not in locked
    assert _ref("beat", "b2") not in locked
    assert {_ref("beat", "b1"), _ref("beat", "b3")} <= locked


def test_case_three_three_levels_lock_a_volume_then_click_one_beat_of_one_chapter() -> None:
    """三层：锁卷 → 点某章的某个节拍：卷不锁，其余章锁，那章不锁，那章其余节拍锁。"""
    after = _toggle({_ref("volume", "v1")}, _ref("beat", "b2"))
    assert after == {_ref("chapter", "c2"), _ref("beat", "b1"), _ref("beat", "b3")}
    locked = _locked(after)
    assert _ref("volume", "v1") not in locked
    assert _ref("chapter", "c1") not in locked
    assert _ref("beat", "b2") not in locked
    assert {_ref("chapter", "c2"), _ref("beat", "b4"), _ref("beat", "b1"), _ref("beat", "b3")} <= locked


def test_case_three_on_the_plan_lock_a_line_then_click_a_grandchild_node() -> None:
    """线 → 节点 → 子节点 → 子节点：锁线，点 n6（l1 → n1 → n3 → n6）。线、n1、n3、n6 都开，旁支 n4（n1 的兄弟）、n2（n3 的兄弟）照旧锁着。"""
    after = _toggle({_ref("story_line", "l1")}, _ref("plan_node", "n6"))
    assert after == {_ref("plan_node", "n4"), _ref("plan_node", "n2")}
    locked = _locked(after)
    for unlocked in (_ref("story_line", "l1"), _ref("plan_node", "n1"), _ref("plan_node", "n3"), _ref("plan_node", "n6")):
        assert unlocked not in locked, unlocked


def test_case_three_on_the_timeline_lock_a_group_then_click_a_point_in_a_subgroup() -> None:
    """分组 → 子分组 → 时间点：锁 f1，点 t2（f1 → f2 → t2）。f1、f2、t2 都开，t1（f2 的兄弟）照旧锁着。"""
    after = _toggle({_ref("time_point", "f1")}, _ref("time_point", "t2"))
    assert after == {_ref("time_point", "t1")}
    assert _ref("time_point", "f2") not in _locked(after)


def test_case_three_on_a_card_lock_the_whole_card_then_click_one_version() -> None:
    """卡 → 版本：锁整张 k1，点 t1 那一版：整张不锁，最初那一版和 t2 那一版锁着，t1 那一版不锁。"""
    after = _toggle({_ref("card", "k1")}, _ref("card_version", "k1", "t1"))
    assert after == {_ref("card_version", "k1", "origin"), _ref("card_version", "k1", "t2")}
    assert _ref("card", "k1") not in _locked(after)


def test_locking_every_child_does_not_merge_up_into_the_parent() -> None:
    """不自动往上并：三个节拍一个一个锁上，章照旧没有显式锁（「全部子项已锁」算哪一态交给界面）。"""
    explicit: set[LockRef] = set()
    for beat in ("b1", "b2", "b3"):
        explicit = _toggle(explicit, _ref("beat", beat))
    assert explicit == {_ref("beat", "b1"), _ref("beat", "b2"), _ref("beat", "b3")}
    assert _ref("chapter", "c1") not in _locked(explicit)


def test_toggling_something_that_is_not_in_the_book_is_not_found() -> None:
    with pytest.raises(storage.NotFoundError):
        _toggle(set(), _ref("chapter", "gone"))
    with pytest.raises(storage.NotFoundError):
        _toggle(set(), _ref("card_version", "k1", "t3"))


# ---------------------------------------------------------------------------
# 接口：POST /locks/toggle、GET /work 的 locks
# ---------------------------------------------------------------------------


@pytest.fixture
def client(seeded: Path) -> TestClient:
    return TestClient(create_app(seeded))


def _post(client: TestClient, kind: str, target_id: str, version: str | None = None) -> Any:
    body: dict[str, Any] = {"kind": kind, "id": target_id}
    if version is not None:
        body["versionKey"] = version
    return client.post("/locks/toggle", json=body)


def test_toggle_through_the_route_writes_explicit_locks_bumps_revision_and_shows_in_work(client: TestClient) -> None:
    before = client.get("/work").json()
    assert before["locks"] == []
    response = _post(client, "chapter", "c3")
    assert response.status_code == 200, response.text
    assert response.json() == {"revision": before["revision"] + 1,
                               "locks": [{"kind": "chapter", "id": "c3", "versionKey": None}]}
    # 作者那一句，走真的接口：锁章之后点「未拆的信」那一个节拍。
    response = _post(client, "beat", "b5")
    assert response.status_code == 200, response.text
    expected = [{"kind": "beat", "id": "b4", "versionKey": None}, {"kind": "beat", "id": "b6", "versionKey": None}]
    assert response.json()["locks"] == expected
    after = client.get("/work").json()
    assert after["locks"] == expected
    assert after["revision"] == before["revision"] + 2
    # 卡的某一版：带 versionKey。
    response = _post(client, "card_version", "k3", "t3")
    assert response.status_code == 200, response.text
    assert {"kind": "card_version", "id": "k3", "versionKey": "t3"} in client.get("/work").json()["locks"]


@pytest.mark.parametrize(("body", "status"), [
    ({"kind": "chapterz", "id": "c3"}, 422),
    ({"kind": "chapter", "id": ""}, 422),
    ({"kind": "card_version", "id": "k1"}, 422),
    ({"kind": "chapter", "id": "c3", "versionKey": "t3"}, 422),
    ({"kind": "chapter", "id": "c3", "extra": 1}, 422),
    ({"kind": "chapter", "id": "gone"}, 404),
    ({"kind": "card_version", "id": "k1", "versionKey": "t9"}, 404),
])
def test_toggle_refuses_a_malformed_or_missing_target_and_writes_nothing(client: TestClient, body: dict[str, Any], status: int) -> None:
    before = client.get("/work").json()
    response = client.post("/locks/toggle", json=body)
    assert response.status_code == status, response.text
    after = client.get("/work").json()
    assert (after["locks"], after["revision"]) == ([], before["revision"])


def test_one_toggle_is_one_transaction(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """情况 3 先删 A 的锁、再给兄弟加：加到一半出了错，删掉的那一把也回来，revision 不动。"""
    toggle_lock(seeded, "chapter", "c3")
    revision = load_work(seeded)["revision"]

    def broken() -> str:
        raise RuntimeError("写到一半")

    monkeypatch.setattr(locks_module, "_now", broken)
    with pytest.raises(RuntimeError):
        toggle_lock(seeded, "beat", "b5")
    work = load_work(seeded)
    assert work["locks"] == [{"kind": "chapter", "id": "c3", "versionKey": None}]
    assert work["revision"] == revision


# ---------------------------------------------------------------------------
# 删掉目标，它和它子孙的显式锁一起删（触发器，不管走哪条删除的路）
# ---------------------------------------------------------------------------


def _locks(package: Path) -> set[LockRef]:
    return set(_refs(load_work(package)["locks"]))


def _lock_all(package: Path, *refs: LockRef) -> None:
    for ref in refs:
        toggle_lock(package, ref.kind, ref.id, ref.version)
    assert _locks(package) == set(refs)


def test_deleting_chapters_beats_and_volumes_takes_their_locks_along(seeded: Path) -> None:
    _lock_all(seeded, _ref("beat", "b1"), _ref("chapter", "c2"), _ref("volume", "v2"), _ref("material", "m2"))
    manuscript.delete_chapter(str(seeded), "c2")
    assert _ref("chapter", "c2") not in _locks(seeded)
    manuscript.delete_chapter(str(seeded), "c1")  # 外键级联删掉它的节拍 b1
    assert _ref("beat", "b1") not in _locks(seeded)
    manuscript.delete_volume(str(seeded), "v2", merge_chapters=True)  # 作者那颗 ×：卷里的章交给前一卷，章本身不删
    assert _locks(seeded) == {_ref("material", "m2")}
    materials.delete_material(str(seeded), "m2")
    assert _locks(seeded) == set()


def test_deleting_a_chapter_with_a_locked_beat_inside_leaves_no_orphan(seeded: Path) -> None:
    toggle_lock(seeded, "beat", "b5")
    manuscript.delete_chapter(str(seeded), "c3", tombstone=True)
    assert _locks(seeded) == set()


def test_deleting_plan_nodes_and_lines_takes_their_descendants_locks_along(seeded: Path) -> None:
    _lock_all(seeded, _ref("plan_node", "n7"), _ref("plan_node", "n4"), _ref("story_line", "l2"))
    plan.delete_plan_node(seeded, "n1")  # n1 → n2 → n7：子孙那一把也删
    assert _locks(seeded) == {_ref("plan_node", "n4"), _ref("story_line", "l2")}
    plan.delete_plan_node(seeded, "n3")
    plan.delete_plan_node(seeded, "n5")
    plan.delete_plan_node(seeded, "n8")
    plan.delete_story_line(seeded, "l2")
    assert _locks(seeded) == set()


def test_deleting_a_time_point_takes_its_lock_and_every_cards_version_there(seeded: Path) -> None:
    _lock_all(seeded, _ref("time_point", "t3"), _ref("card_version", "k3", "t3"), _ref("card_version", "k1", "t3"),
              _ref("time_point", "sf4"))
    timeline.delete_time_node(seeded, "t3")
    assert _locks(seeded) == {_ref("time_point", "sf4")}


def test_dissolving_a_group_takes_only_the_groups_lock(seeded: Path) -> None:
    _lock_all(seeded, _ref("time_point", "sf3"), _ref("time_point", "t0"))
    toggle_lock(seeded, "time_point", "t4")  # 情况 3：sf3 开，t3、t5 补上
    assert _locks(seeded) == {_ref("time_point", "t3"), _ref("time_point", "t5"), _ref("time_point", "t0")}
    toggle_lock(seeded, "time_point", "sf3")  # 再把分组锁上：t3、t5 多余了，规整掉
    timeline.dissolve_folder(seeded, "sf3")
    assert _locks(seeded) == {_ref("time_point", "t0")}


def test_deleting_cards_takes_the_card_its_versions_and_its_relations_along(seeded: Path) -> None:
    _lock_all(seeded, _ref("card", "rel1"), _ref("card_version", "k1", "t3"), _ref("card", "k2"), _ref("card_version", "k3", "origin"))
    cards.delete_card(seeded, "concept", "k1")  # 关系卡 rel1（k1—k5）外键级联跟着删
    assert _locks(seeded) == {_ref("card", "k2"), _ref("card_version", "k3", "origin")}
    cards.delete_card(seeded, "concept", "k3")
    cards.delete_card(seeded, "concept", "k2")
    assert _locks(seeded) == set()


def test_a_cards_version_lock_goes_only_when_the_version_itself_is_gone(seeded: Path) -> None:
    """一版 = 那一刻的描述快照 + 字段值。删了快照、字段值还在，那一版还在，锁不动；两样都没了才删。"""
    toggle_lock(seeded, "card_version", "k1", "t3")
    with closing(sqlite3.connect(seeded / "work.sqlite3")) as conn, conn:
        conn.execute("INSERT INTO card_field_value VALUES ('k1', 'concept', 'fx', 't3', '\"x\"')")
    cards.delete_card_snapshot(seeded, "concept", "k1", "t3")
    assert _locks(seeded) == {_ref("card_version", "k1", "t3")}
    with closing(sqlite3.connect(seeded / "work.sqlite3")) as conn, conn:
        conn.execute("DELETE FROM card_field_value WHERE card_id='k1' AND time_point_id='t3'")
    assert _locks(seeded) == set()


# ---------------------------------------------------------------------------
# 历史快照：存档带着锁，还原以后锁回到当时的样子
# ---------------------------------------------------------------------------


def test_restoring_a_history_version_brings_the_locks_back_to_that_moment(seeded: Path) -> None:
    toggle_lock(seeded, "chapter", "c3")
    toggle_lock(seeded, "card_version", "k3", "t3")
    saved = history.create_version(seeded, label="锁了第三章")
    toggle_lock(seeded, "chapter", "c3")
    toggle_lock(seeded, "material", "m1")
    assert _locks(seeded) == {_ref("card_version", "k3", "t3"), _ref("material", "m1")}
    history.restore_version(seeded, saved["id"])
    assert _locks(seeded) == {_ref("chapter", "c3"), _ref("card_version", "k3", "t3")}


# ---------------------------------------------------------------------------
# 旧书：v12 打开升到 v13，只多一张空表和它的触发器
# ---------------------------------------------------------------------------


def _dump(package: Path) -> dict[str, Any]:
    with closing(sqlite3.connect(package / "work.sqlite3")) as conn:
        objects = {(kind, name): sql for kind, name, sql in conn.execute(
            "SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'")}
        tables = sorted(name for kind, name in objects if kind == "table")
        rows = {table: sorted(conn.execute(f"SELECT * FROM {table}").fetchall(), key=repr) for table in tables}
    return {"objects": objects, "rows": rows}


@pytest.fixture
def v12_book(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """**只用迁移 1–12 真建**的样例书。"""
    package = tmp_path / "v12.navelstar"
    with monkeypatch.context() as patch:
        patch.setattr(storage, "CURRENT_SCHEMA_VERSION", 12)
        patch.setattr(storage, "MIGRATIONS", {step: run for step, run in storage.MIGRATIONS.items() if step <= 12})
        create_package(package, sample_seed())
    with closing(sqlite3.connect(package / "work.sqlite3")) as conn:
        assert conn.execute("SELECT schema_version FROM work").fetchone()[0] == 12
        assert conn.execute("SELECT name FROM sqlite_master WHERE name = 'content_lock'").fetchone() is None
    return package


def test_a_v12_book_opens_as_v13_adding_only_the_lock_table_and_its_triggers(
    v12_book: Path, seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    before = _dump(v12_book)
    # 只看迁移 13 这一步：第 14 版（守则的适用范围）起打开旧书会接着升，那一步另由 `test_rule_scopes` 钉。只在打开这本 v12 书那一下钉住
    # 13——后面拿来比的新建样例书是第 14 版的，钉着它就读不了。
    with monkeypatch.context() as patch:
        patch.setattr(storage, "CURRENT_SCHEMA_VERSION", 13)
        work = load_work(v12_book)
    after = _dump(v12_book)
    added = set(after["objects"]) - set(before["objects"])
    assert added == {("table", "content_lock")} | {("trigger", f"content_lock_gone_{table}") for table in (
        "volume", "chapter", "beat", "story_line", "plan_node", "time_node", "material", "concept", "relation",
        "card_snapshot", "card_field_value")}
    assert set(before["objects"]) - set(after["objects"]) == set()
    assert all(after["objects"][key] == sql for key, sql in before["objects"].items())
    for table, rows in before["rows"].items():
        if table == "work":
            assert [row[:2] + row[3:] for row in after["rows"]["work"]] == [row[:2] + row[3:] for row in rows]
        elif table == "schema_migration":
            assert [row[0] for row in set(after["rows"][table]) - set(rows)] == [13]
        else:
            assert after["rows"][table] == rows, table
    assert after["rows"]["content_lock"] == []
    # 一把锁都没有，读出来的作品和一本新建的 v13 样例书一样（`packageName`、建书时现铸的分类 id 不比）。
    def comparable(book: dict[str, Any]) -> dict[str, Any]:
        return {**book, "packageName": "", "cardCategories": [{**row, "id": ""} for row in book["cardCategories"]]}

    assert work["locks"] == []
    assert comparable(work) == comparable(load_work(seeded))


def test_a_v13_book_is_not_migrated_again(v12_book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """迁移 13 自己是幂等的（`IF NOT EXISTS`）——库答不出「重跑了没有」，另数它被调了几次。"""
    load_work(v12_book)
    once = _dump(v12_book)
    calls: list[int] = []
    original = storage.MIGRATIONS[13]

    def counted(conn: sqlite3.Connection) -> None:
        calls.append(13)
        original(conn)

    monkeypatch.setitem(storage.MIGRATIONS, 13, counted)
    load_work(v12_book)
    TestClient(create_app(v12_book)).get("/work")
    assert calls == []
    assert _dump(v12_book) == once


def test_a_new_book_and_a_migrated_one_end_up_with_the_same_lock_table_and_triggers(v12_book: Path, seeded: Path) -> None:
    load_work(v12_book)

    def lock_objects(package: Path) -> dict[tuple[str, str], str]:
        return {key: sql for key, sql in _dump(package)["objects"].items() if key[1].startswith("content_lock")}

    assert lock_objects(v12_book) == lock_objects(seeded)
    assert len(lock_objects(seeded)) == 12
