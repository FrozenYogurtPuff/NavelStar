"""通用的墓碑复原口子：`POST /tombstones/{tombstone_id}/restore`（CONTROL 10-06：大纲里作者删节点之后的 ⌘Z）。

`DELETE /plan-nodes/{id}?tombstone=1` 把整棵子树、对应正文、时间点记成一份墓碑（`planNodeRemove`），回包里带 `tombstoneId`。
从前复原只开在提议卡上（`/change-items/{id}/restore-removed`，绑着一张已采纳的 AI 提议），作者自己删的节点没有口子。这一个口子：
- 无请求体；成功回 `RevisionResponse`（一个事务：校验 + 复原 + revision 往前走一格，和提议卡撤回共用 `tombstone.restore_tombstone`）；
- 墓碑不存在 404；
- 已经复原过 409；状态对不上（id 被占、上级没了、线没了、兄弟次序变过……）409，`detail` 是人话；
- ~~先只开放 `planNodeRemove`~~ 收 `planNodeRemove`、`conceptRemove`（作者在设定页删卡，单子 order-be-concept-restore，那一份的判据在
  `test_concept_restore.py`），别的种类 409「这类删除不支持撤回。」；采纳 AI 提议时打的墓碑一律 409 `adopted_proposal`。

样例书《巡夜录》：l1「主线」n1（底下 n2，n2 底下 n7）、n3（底下 n4）、n6。
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.change_set import append_item
from backend.storage import connect, load_work


def _rows(package: Path, table: str) -> list[tuple[Any, ...]]:
    with connect(package) as conn:
        return [tuple(row) for row in conn.execute(f"SELECT * FROM {table} ORDER BY id")]


def _revision(package: Path) -> int:
    with connect(package) as conn:
        return int(conn.execute("SELECT revision FROM work WHERE id=1").fetchone()[0])


def _dump(package: Path) -> list[str]:
    with connect(package) as conn:
        return list(conn.iterdump())


@pytest.fixture
def client(seeded: Path) -> TestClient:
    return TestClient(create_app(seeded))


def _delete_with_tombstone(client: TestClient, node_id: str) -> str:
    response = client.delete(f"/plan-nodes/{node_id}?tombstone=1")
    assert response.status_code == 200, response.text
    tombstone_id = response.json()["tombstoneId"]
    assert isinstance(tombstone_id, str) and tombstone_id
    return str(tombstone_id)


def test_delete_with_tombstone_then_restore_brings_every_row_back(seeded: Path, client: TestClient) -> None:
    # n1 带着一棵子树（n2、n7）、三段对应正文、三个时间点。
    with connect(seeded) as conn:
        assert conn.execute("SELECT COUNT(*) FROM text_ref WHERE node_id IN ('n1','n2','n7')").fetchone()[0] == 3
        assert conn.execute("SELECT COUNT(*) FROM plan_node WHERE id IN ('n1','n2') AND time_point_id IS NOT NULL").fetchone()[0] == 2
    nodes_before, refs_before = _rows(seeded, "plan_node"), _rows(seeded, "text_ref")
    tombstone_id = _delete_with_tombstone(client, "n1")
    with connect(seeded) as conn:
        assert conn.execute("SELECT COUNT(*) FROM plan_node WHERE id IN ('n1','n2','n7')").fetchone()[0] == 0
    revision = _revision(seeded)

    response = client.post(f"/tombstones/{tombstone_id}/restore")
    assert response.status_code == 200, response.text
    assert response.json() == {"revision": revision + 1}
    assert _revision(seeded) == revision + 1
    # 逐行和删之前一样：节点（连兄弟的 position）、对应正文、时间点那一格。
    assert _rows(seeded, "plan_node") == nodes_before
    assert _rows(seeded, "text_ref") == refs_before


def test_restoring_twice_is_409(seeded: Path, client: TestClient) -> None:
    tombstone_id = _delete_with_tombstone(client, "n6")
    assert client.post(f"/tombstones/{tombstone_id}/restore").status_code == 200
    before = _dump(seeded)
    again = client.post(f"/tombstones/{tombstone_id}/restore")
    assert again.status_code == 409
    assert again.json() == {"error": "already_restored", "detail": "这条删除已撤回。"}
    assert _dump(seeded) == before


def test_a_restored_tombstone_stays_spent_even_after_the_node_is_deleted_again(seeded: Path, client: TestClient) -> None:
    # 复原过、作者又把它删了（这一次没要墓碑）：那一份旧墓碑的条件又都对得上了，照样不许再用——用过就是用过，不然一次 ⌘Z
    # 能在很久以后把一个作者后来亲手删掉的节点悄悄复活。
    tombstone_id = _delete_with_tombstone(client, "n6")
    assert client.post(f"/tombstones/{tombstone_id}/restore").status_code == 200
    assert client.delete("/plan-nodes/n6").status_code == 200
    before = _dump(seeded)
    again = client.post(f"/tombstones/{tombstone_id}/restore")
    assert again.status_code == 409
    assert again.json()["error"] == "already_restored"
    assert _dump(seeded) == before


def test_parent_deleted_afterwards_is_409_in_plain_words(seeded: Path, client: TestClient) -> None:
    tombstone_id = _delete_with_tombstone(client, "n2")
    assert client.delete("/plan-nodes/n1").status_code == 200  # 后来作者把它原来的上级删了
    before = _dump(seeded)
    response = client.post(f"/tombstones/{tombstone_id}/restore")
    assert response.status_code == 409
    assert response.json() == {"error": "already_modified", "detail": "原来的上级节点已被删除。", "dependsOn": []}
    assert _dump(seeded) == before


def test_sibling_order_changed_afterwards_is_409_in_plain_words(seeded: Path, client: TestClient) -> None:
    tombstone_id = _delete_with_tombstone(client, "n3")
    moved = client.put("/story-lines/l1/node-order", json={"parentId": None, "nodeIds": ["n6", "n1"]})
    assert moved.status_code == 200
    response = client.post(f"/tombstones/{tombstone_id}/restore")
    assert response.status_code == 409
    assert response.json() == {"error": "already_modified", "detail": "同级节点的顺序已被修改。", "dependsOn": []}


def test_missing_tombstone_is_404(seeded: Path, client: TestClient) -> None:
    """~~「没有这一份墓碑」~~：「墓碑」是内部词，不上屏（单 COPYA A 段 2）。"""
    before = _dump(seeded)
    response = client.post("/tombstones/no-such-tombstone/restore")
    assert response.status_code == 404
    assert response.json() == {"error": "not_found", "detail": "这条删除记录不存在。"}
    assert _dump(seeded) == before


def test_an_author_deleted_text_ref_now_comes_back_here_too(seeded: Path, client: TestClient) -> None:
    # 单 31 第一步 ①（作者 11-10 批）：作者从界面删的每一种都进这个口子——这里是删一段对应正文那一种。~~先不从这里复原（只在采纳 AI 提议
    # 时打）~~：采纳时打的那一块照旧拒（`adopted_by`，下面几条），作者自己删的照收。
    with connect(seeded) as conn:
        ref_id = str(conn.execute("SELECT id FROM text_ref ORDER BY id LIMIT 1").fetchone()[0])
    # 按内容比（排过序、去掉作品修订号那一行）：放回来的那一行 rowid 是新的，dump 里排的位置不同；删、拿回各让修订号 +1，那是记账的格子。
    def content() -> list[str]:
        return sorted(line for line in _dump(seeded) if not line.startswith('INSERT INTO "work"'))

    before = content()
    deleted = client.delete(f"/text-refs/{ref_id}?tombstone=1")
    assert deleted.status_code == 200
    tombstone_id = deleted.json()["tombstoneId"]
    assert content() != before
    response = client.post(f"/tombstones/{tombstone_id}/restore")
    assert response.status_code == 200, response.text
    assert content() == before


def test_restoring_from_a_proposal_card_takes_the_point_and_baseline_before_it_writes(seeded: Path, client: TestClient) -> None:
    """提议卡上撤回删除（`POST /change-items/{id}/restore-removed`）改的是书：今天还没打点，这一下之前打上「当天第一次改动前」、记今日起点，
    那一份是复原之前（节点还删着）的书（NOWRITE，作者 12-25；~~标 skips、说前端先打「撤回变更前」~~：前端那条老路已经删了）。"""
    import sqlite3

    from backend import autosave, daily_words
    from backend.history import list_versions

    tombstone_id = _delete_with_tombstone(client, "n6")
    item = append_item(seeded, thread_id="t", round_id="r", kind="planNodeRemove", target={}, payload={}, rationale="r", base={})
    application = {"kind": "planNodeRemove", "targetId": "n6", "tombstoneId": tombstone_id}
    assert client.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": application}).status_code == 200
    with sqlite3.connect(seeded / "history" / "index.sqlite3") as conn:  # 删那一下打的点、记的起点抹掉：当成今天还没写过字
        conn.execute("DELETE FROM version WHERE source='session'")
        conn.commit()
    (seeded / daily_words.FILENAME).unlink()
    deleted_total = client.get("/today-words").json()["total"]
    (seeded / daily_words.FILENAME).unlink(missing_ok=True)

    restored = client.post(f"/change-items/{item['id']}/restore-removed")

    assert restored.status_code == 200, restored.text
    assert "n6" in {node["id"] for node in load_work(seeded)["nodes"]}
    autosave.wait_idle()
    [session] = [row for row in list_versions(seeded) if row["source"] == "session"]
    with sqlite3.connect(seeded / "history" / f"{session['id']}.sqlite3") as conn:
        assert conn.execute("SELECT 1 FROM plan_node WHERE id='n6'").fetchone() is None  # 点是复原之前那一刻的书
    assert daily_words.baseline(seeded) == deleted_total


def test_proposal_card_restore_and_this_route_share_one_spent_mark(seeded: Path, client: TestClient) -> None:
    # 采纳「删节点」那一笔留的墓碑，从提议卡上撤回过了：这一个口子再拿它复原是 409「已经复原过」，不是又复原一遍。
    tombstone_id = _delete_with_tombstone(client, "n6")
    item = append_item(seeded, thread_id="t", round_id="r", kind="planNodeRemove", target={}, payload={}, rationale="r", base={})
    application = {"kind": "planNodeRemove", "targetId": "n6", "tombstoneId": tombstone_id}
    assert client.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": application}).status_code == 200
    restored = client.post(f"/change-items/{item['id']}/restore-removed")
    assert restored.status_code == 200, restored.text
    assert set(restored.json()) == {"revision", "restored"}
    again = client.post(f"/tombstones/{tombstone_id}/restore")
    assert again.status_code == 409
    assert again.json()["error"] == "already_restored"
