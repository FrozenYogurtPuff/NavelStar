"""批量删除（单子 order-batch-delete-be；PLAN `worker-out/batch-delete/plan.md` 第 3、5 节）。样书里的东西：

- 第 3 章（c3）、第 4 章（c4）同在卷一；节点 n8 上的对应正文 `ref-n8-3` 从第 3 章跨到第 4 章——逐章加会数两回（PLAN 实测 108 章逐章加 119、去重 108）。
- 节点 n3 下面挂着 n4，n3 / n4 各有一段对应正文落在第 3、4 章。
- 文件夹 sf2 里有 t1、t2 和下级文件夹 sf3（里面 t3、t4、t5）。
- 概念卡 k1 两端连着关系卡 rel1、rel2。

接口说明（给 fe）在 `worker-out/batch-delete/report-be.md`。
"""
from __future__ import annotations

import json
import sqlite3
import time
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend import adopt, agent_tools, batch_delete, tombstone
from backend.app import create_app
from backend.change_set import get_item
from backend.manuscript import chapter_delete_impact
from backend.storage import connect, load_work


@pytest.fixture
def client(seeded: Path) -> TestClient:
    return TestClient(create_app(seeded))


def _items(*pairs: tuple[str, str]) -> list[dict[str, str]]:
    return [{"kind": kind, "id": item_id} for kind, item_id in pairs]


def _impact(client: TestClient, *pairs: tuple[str, str]) -> dict[str, Any]:
    response = client.post("/deletions/impact", json={"items": _items(*pairs)})
    assert response.status_code == 200, response.text
    return {one["kind"]: one for one in response.json()["sections"]} | {"missing": response.json()["missing"]}


def _dump(package: Path) -> list[str]:
    """作品库逐行，排好序，revision 那一行拿掉（拿回会让 revision 往前走）。排序：放回去的行拿到的是新的行号，`iterdump` 照行号出、先后会变，
    比的是「每一行一字不差、一行不多一行不少」，不比物理先后（章、节拍、节点在书里的先后是 `position` 那一格，在行里，照样比得出来）。"""
    with connect(package) as conn:
        return sorted(line for line in conn.iterdump() if not line.startswith('INSERT INTO "work"'))


def _revision(package: Path) -> int:
    return int(load_work(package)["revision"])


def _stones(package: Path) -> list[tuple[str, str, str | None, int | None]]:
    with sqlite3.connect(package / "collab.sqlite3") as conn:
        try:
            return [(str(r[0]), str(r[1]), r[2], r[3]) for r in conn.execute("SELECT kind, target_id, batch_id, batch_seq FROM tombstone ORDER BY batch_seq, id")]
        except sqlite3.OperationalError:
            return []


# ---------------------------------------------------------------------------
# 影响面
# ---------------------------------------------------------------------------

def test_impact_counts_a_text_reference_spanning_two_chapters_once(client: TestClient, seeded: Path) -> None:
    sections = _impact(client, ("chapter", "c3"), ("chapter", "c4"))
    chapter = sections["chapter"]
    assert chapter["count"] == 2
    # 逐章加：c3 三段（ref-n3-1、ref-n5-1、ref-n8-3）+ c4 两段（ref-n4-1、ref-n8-3）= 5，跨章那一段数了两回。
    each = [chapter_delete_impact(seeded, chapter_id) for chapter_id in ("c3", "c4")]
    assert sum(one["textRefs"] for one in each) == 5
    assert sum(one["planNodes"] for one in each) == 5
    # 去重：4 段对应正文、4 个计划节点（n3、n4、n5、n8）。
    assert chapter["impact"]["textRefs"] == 4
    assert chapter["impact"]["planNodes"] == 4
    assert chapter["impact"]["beats"] == sum(one["beats"] for one in each)
    assert sections["missing"] == []


def test_impact_across_kinds_counts_each_thing_under_the_kind_that_takes_it_first(client: TestClient) -> None:
    sections = _impact(client, ("chapter", "c3"), ("chapter", "c4"), ("planNode", "n3"), ("timePoint", "sf2"), ("timePoint", "t3"),
                       ("concept", "k1"), ("relation", "rel2"), ("material", "m1"), ("chapter", "c3"))
    # 节点 n3 连同下级 n4 一起删，n3 / n4 那两段对应正文跟节点走；章那一节只剩 ref-n5-1、ref-n8-3 两段、n5 / n8 两个节点。
    assert sections["planNode"]["impact"] == {"children": 1, "textRefs": 2}
    assert sections["chapter"]["count"] == 2  # 重复勾的 c3 只算一次
    assert sections["chapter"]["impact"]["textRefs"] == 2
    assert sections["chapter"]["impact"]["planNodes"] == 2
    # sf2 是文件夹、t3 本来就在它里面：里面一起删的是 t1、t2、t4、t5 四个点和 sf3 一个文件夹（勾了的 t3 不算「里面的」）。
    time_impact = sections["timePoint"]["impact"]
    assert sections["timePoint"]["count"] == 2
    assert (time_impact["isGroup"], time_impact["points"], time_impact["folders"]) == (1, 4, 1)
    # k1 两端的 rel1、rel2：rel2 本身就勾了，连带的只算 rel1。
    assert sections["concept"]["impact"] == {"relations": 1}
    assert sections["relation"]["count"] == 1
    assert sections["material"]["count"] == 1


def test_impact_lists_what_is_already_gone(client: TestClient) -> None:
    sections = _impact(client, ("chapter", "c3"), ("chapter", "01NOSUCHCHAPTER00000000000"), ("material", "nope"))
    assert sections["missing"] == _items(("chapter", "01NOSUCHCHAPTER00000000000"), ("material", "nope"))
    assert sections["chapter"]["count"] == 1


# ---------------------------------------------------------------------------
# 删一批
# ---------------------------------------------------------------------------

MIXED = (("chapter", "c2"), ("chapter", "c3"), ("chapter", "c4"), ("planNode", "n3"), ("timePoint", "sf2"), ("timePoint", "t3"),
         ("concept", "k1"), ("relation", "rel2"), ("material", "m1"), ("storyLine", "l2"))


def test_one_batch_is_one_transaction_one_revision_and_one_batch_of_tombstones(client: TestClient, seeded: Path) -> None:
    before = _revision(seeded)
    response = client.post("/deletions", json={"items": _items(*MIXED)})
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["revision"] == before + 1
    work = load_work(seeded)
    assert not {"c2", "c3", "c4"} & {one["id"] for one in work["chapters"]}
    assert not {"n3", "n4"} & {one["id"] for one in work["nodes"]}
    assert not {"sf2", "t1", "t3", "sf3"} & {one["id"] for one in work["timeNodes"]}
    assert not {"k1"} & {one["id"] for one in work["concepts"]}
    assert not {"rel1", "rel2"} & {one["id"] for one in work["relations"]}
    assert "m1" not in {one["id"] for one in work["materials"]}
    assert "l2" not in {one["id"] for one in work["lines"]}
    # t3 在 sf2 里头：跟着 sf2 一起没了，不单另记一块墓碑。
    assert body["skipped"] == _items(("timePoint", "t3"))
    stones = _stones(seeded)
    assert {batch for _kind, _target, batch, _seq in stones} == {body["batchId"]}
    assert [seq for *_rest, seq in stones] == list(range(len(stones)))
    # 删的先后：故事线、节点、章、时间点、关系卡、概念卡、资料。
    assert [(kind, target) for kind, target, _b, _s in stones] == [
        ("storyLineRemove", "l2"), ("planNodeRemove", "n3"), ("chapterRemove", "c2"), ("chapterRemove", "c3"), ("chapterRemove", "c4"),
        ("timePointRemove", "sf2"), ("relationRemove", "rel2"), ("conceptRemove", "k1"), ("materialRemove", "m1"),
    ]


def test_a_failure_in_the_middle_writes_nothing(client: TestClient, seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    before = _dump(seeded)
    revision = _revision(seeded)
    real = batch_delete._deleters

    def failing() -> dict[str, Any]:
        table = dict(real())
        seen = {"count": 0}
        chapter = table["chapter"]

        def chapter_then_fail(conn: sqlite3.Connection, item_id: str) -> Any:
            seen["count"] += 1
            if seen["count"] == 2:
                raise sqlite3.OperationalError("disk I/O error")
            return chapter(conn, item_id)

        table["chapter"] = chapter_then_fail
        return table

    monkeypatch.setattr(batch_delete, "_deleters", failing)
    with pytest.raises(sqlite3.OperationalError):
        batch_delete.delete_batch(seeded, _items(*MIXED))
    assert _dump(seeded) == before
    assert _revision(seeded) == revision
    assert _stones(seeded) == []


def test_a_missing_item_refuses_the_whole_batch(client: TestClient, seeded: Path) -> None:
    before = _dump(seeded)
    response = client.post("/deletions", json={"items": _items(("chapter", "c2"), ("chapter", "01NOSUCHCHAPTER00000000000"))})
    assert response.status_code == 409
    assert response.json()["error"] == "changed"
    assert response.json()["missing"] == _items(("chapter", "01NOSUCHCHAPTER00000000000"))
    # 只说原因、不带动作（「删除失败：」前端加，PLAN 3.2 那一句的口径）。
    assert response.json()["detail"] == "要删除的内容里有 1 章已经不在了。"
    assert _dump(seeded) == before


# ---------------------------------------------------------------------------
# 整批拿回
# ---------------------------------------------------------------------------

def test_restoring_the_batch_puts_back_every_row_exactly(client: TestClient, seeded: Path) -> None:
    before = _dump(seeded)
    revision = _revision(seeded)
    batch_id = client.post("/deletions", json={"items": _items(*MIXED)}).json()["batchId"]
    response = client.post(f"/deletions/{batch_id}/restore")
    assert response.status_code == 200, response.text
    assert response.json()["revision"] == revision + 2
    # 倒着放：最后删的资料最先回来，故事线最后回来。
    assert response.json()["restored"][0]["kind"] == "materialRemove"
    assert [one["kind"] for one in response.json()["restored"]][-1] == "storyLineRemove"
    assert _dump(seeded) == before
    again = client.post(f"/deletions/{batch_id}/restore")
    assert again.status_code == 409 and again.json()["error"] == "already_restored"
    assert again.json()["detail"] == "这一批删除已撤回。"


def test_restoring_chapters_of_one_volume_needs_the_reverse_order(seeded: Path) -> None:
    """同一卷里连着删的几章：正着放第一块就撞同级顺序（PLAN 第 6 节），倒着放才放得回——整批拿回走倒序。"""
    batch = batch_delete.delete_batch(seeded, _items(("chapter", "c2"), ("chapter", "c3"), ("chapter", "c4")))
    rows = batch_delete.batch_rows(seeded, batch["batchId"])
    with connect(seeded) as conn:
        with pytest.raises(tombstone.RestoreConflict):
            tombstone.restore(conn, rows[0]["kind"], rows[0]["payload"])
        conn.rollback()
    batch_delete.restore_batch(seeded, batch["batchId"])
    assert [one["id"] for one in load_work(seeded)["chapters"]][:6] == ["c1", "c2", "c3", "c4", "c5", "c6"]


def test_a_batch_that_no_longer_fits_comes_back_not_at_all(client: TestClient, seeded: Path) -> None:
    title = next(one["title"] for one in load_work(seeded)["chapters"] if one["id"] == "c3")
    assert title
    batch_id = client.post("/deletions", json={"items": _items(("chapter", "c2"), ("chapter", "c3"))}).json()["batchId"]
    # 卷一剩下的几章换了先后（直接改库，只为造出「对不上」）：最先要放回的第 3 章那一块核同级顺序就对不上。
    _reorder(seeded, ["c6", "c5", "c4", "c1"])
    before = _dump(seeded)
    entry = next(one for one in client.get("/history/timeline", params={"show": "deleted"}).json()["entries"] if one.get("batchId") == batch_id)
    response = client.post(f"/deletions/{batch_id}/restore")
    assert response.status_code == 409
    assert response.json()["error"] == "already_modified"
    # `detail` 只是原因句，同单个拿回、同时间线上这一批那一条的 why（都是 `plain_reasons`，CONTROL 11-12：前缀前端加）；
    # ~~「这一批里有一章章拿不回：……」~~。是哪一样在 `item`。
    assert entry["restorable"] is False
    assert response.json()["detail"] == entry["why"]
    assert response.json()["item"] == {"kind": "chapter", "id": "c3", "title": title}
    assert _dump(seeded) == before


def test_a_single_tombstone_of_a_batch_cannot_be_restored_on_its_own(client: TestClient, seeded: Path) -> None:
    batch_id = client.post("/deletions", json={"items": _items(("chapter", "c2"), ("chapter", "c3"))}).json()["batchId"]
    stone_id = batch_delete.batch_rows(seeded, batch_id)[-1]["id"]
    before = _dump(seeded)
    response = client.post(f"/tombstones/{stone_id}/restore")
    assert response.status_code == 409
    assert response.json()["error"] == "in_batch"
    assert response.json()["batchId"] == batch_id
    assert _dump(seeded) == before


def _reorder(package: Path, chapter_ids: list[str]) -> None:
    """把卷一剩下的几章换成这个先后（直接改库：先挪到负数位置再落位，避开同卷位置唯一的约束）。"""
    with connect(package) as conn:
        for position, chapter_id in enumerate(chapter_ids):
            conn.execute("UPDATE chapter SET position=? WHERE id=?", (-100 - position, chapter_id))
        for position, chapter_id in enumerate(chapter_ids):
            conn.execute("UPDATE chapter SET position=? WHERE id=?", (position, chapter_id))
        conn.commit()


def test_history_shows_one_entry_per_batch_and_its_take_back_is_the_whole_batch(client: TestClient, seeded: Path) -> None:
    batch_id = client.post("/deletions", json={"items": _items(("chapter", "c2"), ("chapter", "c3"), ("timePoint", "t0"))}).json()["batchId"]
    entries = [one for one in client.get("/history/timeline", params={"show": "deleted"}).json()["entries"] if one["type"] == "deletion"]
    batches = [one for one in entries if one.get("batchId") == batch_id]
    assert len(batches) == 1
    assert len(entries) == 1
    entry = batches[0]
    assert entry["kind"] == "batch"
    assert entry["title"] == "2 章、1 个时间点"
    assert entry["restorable"] is True
    assert [one["kind"] for one in entry["deleted"]] == ["chapter", "timePoint"]
    assert not {"chapter", "timePoint"} & {one["kind"] for one in entry["carried"]}
    client.post(f"/deletions/{batch_id}/restore")
    entry = next(one for one in client.get("/history/timeline", params={"show": "deleted"}).json()["entries"] if one.get("batchId") == batch_id)
    assert entry["restorable"] is False and entry["restoredAt"] is not None


def _batch_entry(client: TestClient, batch_id: str, q: str | None = None) -> dict[str, Any] | None:
    params = {"show": "deleted", **({"q": q} if q is not None else {})}
    return next((one for one in client.get("/history/timeline", params=params).json()["entries"] if one.get("batchId") == batch_id), None)


def test_a_batch_entry_lists_what_it_deleted_apart_from_what_went_with_it(client: TestClient, seeded: Path) -> None:
    """单 order-batch-own-vs-carried：`deleted` 是这一批自己删的（按类、头几个名字，先后同标题），`carried` 只放连带删掉的。
    ~~自己删的也在 `carried` 头上~~：历史页照它印「连带删除：2 个章……」，读着像那两章是被连带删的。"""
    beats = sum(chapter_delete_impact(seeded, chapter_id)["beats"] for chapter_id in ("c2", "c3"))
    assert beats > 0
    batch_id = client.post("/deletions", json={"items": _items(("chapter", "c3"), ("chapter", "c2"))}).json()["batchId"]
    entry = _batch_entry(client, batch_id)
    assert entry is not None
    assert entry["title"] == "2 章"
    # 同一类里的名字照删的先后（这一批墓碑的 seq，= 请求里的先后：先 c3「青绫纸」、再 c2「名册」），同拆开之前。
    assert entry["deleted"] == [{"kind": "chapter", "count": 2, "names": ["青绫纸", "名册"]}]
    carried = {one["kind"]: one for one in entry["carried"]}
    assert "chapter" not in carried
    assert carried["beat"]["count"] == beats
    assert carried["textRef"]["count"] > 0


def test_a_batch_that_carried_nothing_has_an_empty_carried_list(client: TestClient, seeded: Path) -> None:
    batch_id = client.post("/deletions", json={"items": _items(("timePoint", "t0"))}).json()["batchId"]
    entry = _batch_entry(client, batch_id)
    assert entry is not None
    assert entry["deleted"] == [{"kind": "timePoint", "count": 1, "names": ["三年前"]}]
    assert entry["carried"] == []


def test_deleted_follows_the_title_order_not_the_order_things_were_deleted_in(client: TestClient, seeded: Path) -> None:
    batch_id = client.post("/deletions", json={"items": _items(("timePoint", "t0"), ("chapter", "c2"))}).json()["batchId"]
    entry = _batch_entry(client, batch_id)
    assert entry is not None
    assert entry["title"] == "1 章、1 个时间点"
    assert [one["kind"] for one in entry["deleted"]] == ["chapter", "timePoint"]


def test_a_single_deletion_has_no_deleted_list_and_keeps_its_carried(client: TestClient, seeded: Path) -> None:
    tombstone_id = client.delete("/story-lines/l2?tombstone=1").json()["tombstoneId"]
    entry = next(one for one in client.get("/history/timeline", params={"show": "deleted"}).json()["entries"] if one["tombstoneId"] == tombstone_id)
    assert entry["batchId"] is None and entry["deleted"] is None
    assert (entry["kind"], entry["title"]) == ("storyLineRemove", "北衙旧案")
    assert any(one["kind"] == "planNode" and one["count"] >= 1 for one in entry["carried"])


def test_searching_by_name_finds_a_batch_by_what_it_deleted_and_by_what_went_with_it(client: TestClient, seeded: Path) -> None:
    batch_id = client.post("/deletions", json={"items": _items(("chapter", "c2"), ("chapter", "c3"))}).json()["batchId"]
    entry = _batch_entry(client, batch_id)
    assert entry is not None
    beat_name = next(one for one in entry["carried"] if one["kind"] == "beat")["names"][0]
    # 「青绫纸」只在 `deleted` 里（标题是「2 章」）；节拍的名字只在 `carried` 里。
    assert _batch_entry(client, batch_id, q="青绫纸") is not None
    assert _batch_entry(client, batch_id, q=beat_name) is not None
    assert _batch_entry(client, batch_id, q="没有这个名字") is None


# ---------------------------------------------------------------------------
# 迁移
# ---------------------------------------------------------------------------

def test_an_old_collab_database_without_the_batch_columns_still_reads_and_gains_them_on_the_next_save(client: TestClient, seeded: Path) -> None:
    path = seeded / "collab.sqlite3"
    with sqlite3.connect(path) as conn:
        conn.execute("DROP TABLE IF EXISTS tombstone")
        conn.execute("CREATE TABLE tombstone (id TEXT PRIMARY KEY, kind TEXT NOT NULL, target_id TEXT NOT NULL, created_at TEXT NOT NULL, payload_json TEXT NOT NULL)")
        conn.execute("INSERT INTO tombstone VALUES ('old1', 'materialRemove', 'mX', '2026-10-01T00:00:00+00:00', '{\"v\":1,\"material\":{\"id\":\"mX\"}}')")
        conn.commit()
        old_row = conn.execute("SELECT * FROM tombstone WHERE id='old1'").fetchone()
        assert not tombstone.has_batch_columns(conn)
    # 只读的那几处照旧读得动（当单个删除），不改表。
    assert tombstone.get(str(seeded), "old1") is not None
    assert tombstone.batch_of(str(seeded), "old1") is None
    client.get("/history/timeline", params={"show": "deleted"})
    with sqlite3.connect(path) as conn:
        assert not tombstone.has_batch_columns(conn)
    # 下一次存墓碑时补上两列，老那一行内容一个字不动、两格是 NULL。
    client.delete("/materials/m2", params={"tombstone": 1})
    with sqlite3.connect(path) as conn:
        assert tombstone.has_batch_columns(conn)
        row = conn.execute("SELECT id, kind, target_id, created_at, payload_json, batch_id, batch_seq FROM tombstone WHERE id='old1'").fetchone()
    assert tuple(row[:5]) == tuple(old_row) and row[5:] == (None, None)
    assert set(tombstone.get(str(seeded), "old1") or {}) == {"id", "kind", "targetId", "createdAt", "payload"}


# ---------------------------------------------------------------------------
# 撤回这一批（提议那一路）
# ---------------------------------------------------------------------------

THREAD = "work~01BATCHUNDO000000000000001"


def _propose_chapter_removals(package: Path, *chapter_ids: str) -> list[str]:
    round_id = f"round-{time.monotonic_ns()}"
    ids = []
    for chapter_id in chapter_ids:
        result = agent_tools.propose_chapter_remove(str(package), THREAD, round_id, chapter_id, "r")
        assert "error" not in result, result
        ids.append(str(result["item"]["id"]))
    return ids


def _adopt_one_by_one(client: TestClient, item_ids: list[str], batch_id: str) -> None:
    for at, item_id in enumerate(item_ids):
        response = client.post("/change-items/adopt", json={"itemIds": [item_id], "batch": item_ids[at:], "batchId": batch_id})
        assert response.status_code == 200, response.text
        assert response.json()["batchId"] == batch_id
        assert response.json()["results"][0]["outcome"] == "adopted", response.json()


def test_undo_this_batch_reverts_every_card_of_the_run_in_reverse(client: TestClient, seeded: Path) -> None:
    before = _dump(seeded)
    items = _propose_chapter_removals(seeded, "c2", "c3", "c4")
    _adopt_one_by_one(client, items, "run-1")
    check = client.get(f"/change-items/{items[0]}/undo-check").json()
    assert (check["batchId"], check["batchSize"]) == ("run-1", 3)
    response = client.post("/change-items/batches/run-1/undo")
    assert response.status_code == 200, response.text
    body = response.json()
    assert body["undone"] == list(reversed(items))
    assert body["stoppedAt"] is None and body["skipped"] == []
    assert all((get_item(seeded, item_id) or {}).get("status") == "pending" for item_id in items)
    assert _dump(seeded) == before


def test_undo_this_batch_skips_cards_already_undone_on_their_own(client: TestClient, seeded: Path) -> None:
    items = _propose_chapter_removals(seeded, "c2", "c3", "c4")
    _adopt_one_by_one(client, items, "run-2")
    assert client.post(f"/change-items/{items[-1]}/undo").json()["outcome"] == "reverted"
    body = client.post("/change-items/batches/run-2/undo").json()
    assert body["skipped"] == [items[-1]]
    assert body["undone"] == [items[1], items[0]]


def test_undo_this_batch_stops_at_the_card_that_no_longer_fits(client: TestClient, seeded: Path) -> None:
    items = _propose_chapter_removals(seeded, "c2", "c3", "c4")
    _adopt_one_by_one(client, items, "run-3")
    # 卷一剩下的几章换了先后：最先要撤的（最后采纳的第 4 章）就对不上。
    _reorder(seeded, ["c6", "c5", "c1"])
    body = client.post("/change-items/batches/run-3/undo").json()
    assert body["stoppedAt"] == items[-1]
    assert body["code"] == "modified" and body["plain"]
    assert body["undone"] == []
    assert all((get_item(seeded, item_id) or {}).get("status") == "adopted" for item_id in items)


def test_adopting_several_items_in_one_call_without_a_batch_id_gets_one(client: TestClient, seeded: Path) -> None:
    items = _propose_chapter_removals(seeded, "c7", "c8")
    response = client.post("/change-items/adopt", json={"itemIds": items})
    assert response.status_code == 200, response.text
    batch_id = response.json()["batchId"]
    assert batch_id
    assert adopt.batch_members(seeded, batch_id) == items


def test_a_single_adoption_without_a_batch_id_is_in_no_batch(client: TestClient, seeded: Path) -> None:
    items = _propose_chapter_removals(seeded, "c7")
    response = client.post("/change-items/adopt", json={"itemIds": items})
    assert response.json()["batchId"] is None
    check = client.get(f"/change-items/{items[0]}/undo-check").json()
    assert (check["batchId"], check["batchSize"]) == (None, 0)
    assert client.post("/change-items/batches/nope/undo").status_code == 404


def test_the_single_routes_still_answer_as_before(client: TestClient, seeded: Path) -> None:
    """拆出「在给定事务里删」以后，单条口子的回包形状照旧（老测试全量在门槛里跑）。"""
    response = client.delete("/chapters/c2", params={"tombstone": 1})
    assert response.status_code == 200
    assert set(response.json()) == {"revision", "deleted", "cleared", "tombstoneId"}
    assert json.loads(json.dumps(response.json()["cleared"])) == {"textRefs": ["ref-n2-1", "ref-n7-1", "ref-n8-2"], "beats": response.json()["cleared"]["beats"]}
