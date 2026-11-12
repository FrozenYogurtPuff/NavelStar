"""作者自己删设定卡也能 ⌘Z（单子 order-be-concept-restore，EXP-BATCH4 单 20 · B7 后端那一半）。

~~通用复原口子只收 `planNodeRemove`~~：设定页带墓碑删卡（`DELETE /concepts/{id}?tombstone=1`，墓碑 `conceptRemove`）之后，⌘Z 走的
`POST /tombstones/{id}/restore` 回 409 `unsupported_kind`，卡和连带删掉的关系卡（描述、各版描述、字段值）拿不回来。现在：
- 作者自己删的那一份照收：卡、各版描述、字段值、锁，连带的 2 条关系卡各自那一套，和删之前逐格一样；
- 采纳 AI 提议时打的那一份（有一条提议的采纳记录指着它；`planNodeRemove` 今天同一个洞，一起堵）一律 409 `adopted_proposal`、一个字
  不写——从这里复原会绕过那张提议卡（卡上照旧「已采纳」，再去卡上撤回撞 409）；
- 复原前核对不过（卡 / 关系卡的 id 被占、另一头的卡没了、时间点没了）409，`detail` 是人话。

走真路由：写卡、删卡、复原都走 HTTP；AI 那一路用产品的提议函数记（`agent_tools.propose_*_remove`），采纳走卡上「应用」
（`POST /change-items/adopt`），或者前端那一路（带墓碑删 + `PATCH /change-items/{id}/status` 记采纳记录）。样书是 conftest 的 `seeded`：
k1「沈砚」（人物，t3 有一版描述）两条关系 rel1（k1–k5，t3 起，t3、t5 各一版描述）、rel2（k1–k2，t1 起）；时间点 t0、t1、t2、t3、t4、t5。
"""
from __future__ import annotations

import inspect
import re
import sqlite3
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend import agent_tools, tombstone
from backend.app import create_app
from backend.change_set import get_item
from backend.storage import LOCK_TABLE, closed_after, connect

THREAD = "work~01CONCEPTRESTORE000000001"
REFUSED = {"error": "adopted_proposal", "detail": "这条删除来自采纳的 AI 提议，请在那张提议卡上撤回。"}


def u(n: int) -> str:
    """测试里的 ULID（只用数字，Crockford 字母表里都有）。"""
    return f"01JS7C{n:020d}"


REALM, MOOD = u(1), u(2)
NEW, NEW_RELATION = u(11), u(12)
CARD_TABLES = ("concept", "relation", "card_snapshot", "card_field_value", "card_category", LOCK_TABLE)


def _ok(response: Any) -> Any:
    assert response.status_code == 200, (response.status_code, response.text[:400])
    return response.json()


def _round() -> str:
    return f"round-{time.monotonic_ns()}"


@pytest.fixture
def client(seeded: Path) -> TestClient:
    """样例书上用真路由补齐 k1 和它两条关系卡的那几样：
    - 「人物」加一个字段「境界」：k1 最初「练气」、t4 那一刻「筑基」；
    - 关系分类「暗线」（字段「心绪」），rel1、rel2 归它：rel1 最初心绪「如鲠在喉」；rel2 最初一段描述、t2 那一版描述、t2 那一刻心绪「敬畏」。
    锁不在这里落：锁着的卡 AI 提不了删（`locks.LockedTarget`），第二节要 AI 提议删 k1。
    """
    client = TestClient(create_app(seeded))
    people = next(
        one for one in _ok(client.get("/card-categories"))["cardCategories"] if (one["kind"], one["name"]) == ("concept", "人物")
    )
    _ok(client.patch(f"/card-categories/{people['id']}", json={"fields": [{"id": REALM, "name": "境界", "type": "text", "options": []}]}))
    _ok(client.put("/cards/concept/k1/field-values", json={"timePointId": None, "values": {REALM: "练气"}}))
    _ok(client.put("/cards/concept/k1/field-values", json={"timePointId": "t4", "values": {REALM: "筑基"}}))
    _ok(client.post("/card-categories", json={"kind": "relation", "name": "暗线", "fields": [
        {"id": MOOD, "name": "心绪", "type": "text", "options": []},
    ]}))
    for relation_id in ("rel1", "rel2"):
        _ok(client.patch(f"/relations/{relation_id}", json={"type": "暗线"}))
    _ok(client.put("/cards/relation/rel1/field-values", json={"timePointId": None, "values": {MOOD: "如鲠在喉"}}))
    _ok(client.put("/cards/relation/rel2/text", json={"timePointId": None, "text": "沈砚挂名在巡夜司底下。"}))
    _ok(client.put("/cards/relation/rel2/text", json={"timePointId": "t2", "text": "沈砚在巡夜司里升了一级。"}))
    _ok(client.put("/cards/relation/rel2/field-values", json={"timePointId": "t2", "values": {MOOD: "敬畏"}}))
    return client


def _card_tables(package: Path) -> dict[str, list[tuple[Any, ...]]]:
    """卡那几张表逐行（卡、关系卡、各版描述、字段值、分类、锁）：「逐格一样」就是这一份一格不差。"""
    with closed_after(connect(package)) as conn:
        return {table: sorted((tuple(row) for row in conn.execute(f"SELECT * FROM {table}")), key=repr) for table in CARD_TABLES}


def _on_screen(client: TestClient) -> dict[str, Any]:
    """`GET /work` 里作者看得到的卡、关系卡、锁。"""
    work = _ok(client.get("/work"))
    return {key: work[key] for key in ("concepts", "relations", "locks")}


def _revision(package: Path) -> int:
    with closed_after(connect(package)) as conn:
        return int(conn.execute("SELECT revision FROM work WHERE id=1").fetchone()[0])


def _dump(package: Path) -> list[str]:
    """作品库逐行（书一个字不动就是这一份一行不差）。"""
    with closed_after(connect(package)) as conn:
        return list(conn.iterdump())


def _collab_dump(package: Path) -> list[str]:
    """协作库逐行（提议、采纳记录、墓碑、「复原过了」那一笔）。"""
    with closed_after(sqlite3.connect(package / "collab.sqlite3")) as conn:
        return list(conn.iterdump())


def _of(rows: list[tuple[Any, ...]], *ids: str) -> list[tuple[Any, ...]]:
    return [row for row in rows if row[0] in ids]


def _delete_with_tombstone(client: TestClient, path: str) -> str:
    deleted = _ok(client.delete(path, params={"tombstone": 1}))
    tombstone_id = deleted["tombstoneId"]
    assert isinstance(tombstone_id, str) and tombstone_id
    return tombstone_id


# ---------------------------------------------------------------------------
# 一、作者自己删的那一份：逐格回来
# ---------------------------------------------------------------------------


def test_the_authors_own_card_delete_comes_back_cell_for_cell(seeded: Path, client: TestClient) -> None:
    """作者带墓碑删 k1（连带 rel1、rel2）→ ⌘Z：卡、各版描述、字段值、两条关系卡各自那一套、分类、锁，和删之前逐格一样，revision 往前一格。
    锁两把：k1 在 t3 那一版、整张 rel2（作者自己删锁着的卡照删，锁随行删掉、复原照原样建回）。"""
    _ok(client.post("/locks/toggle", json={"kind": "card_version", "id": "k1", "versionKey": "t3"}))
    _ok(client.post("/locks/toggle", json={"kind": "card", "id": "rel2"}))
    before, shown = _card_tables(seeded), _on_screen(client)
    # 夹具真把要比的那几样都备齐了：k1 和两条关系卡各有描述、至少一版描述、至少一格字段值；锁两把。
    assert {row[0] for row in _of(before["concept"], "k1")} == {"k1"}
    assert {row[0] for row in _of(before["relation"], "rel1", "rel2")} == {"rel1", "rel2"}
    for card_id in ("k1", "rel1", "rel2"):
        table = "concept" if card_id == "k1" else "relation"
        with closed_after(connect(seeded)) as conn:
            assert conn.execute(f"SELECT description FROM {table} WHERE id=?", (card_id,)).fetchone()[0], card_id
        assert _of(before["card_snapshot"], card_id), card_id
        assert _of(before["card_field_value"], card_id), card_id
    assert len(before[LOCK_TABLE]) == 2

    response = _ok(client.delete("/concepts/k1", params={"tombstone": 1}))
    assert response["deleted"] == ["k1", "rel1", "rel2"]
    gone = _card_tables(seeded)
    assert not _of(gone["concept"], "k1") and not _of(gone["relation"], "rel1", "rel2")
    assert not _of(gone["card_snapshot"], "k1", "rel1", "rel2") and not _of(gone["card_field_value"], "k1", "rel1", "rel2")
    assert gone[LOCK_TABLE] == []
    revision = _revision(seeded)

    restored = client.post(f"/tombstones/{response['tombstoneId']}/restore")
    assert restored.status_code == 200, restored.text
    assert restored.json() == {"revision": revision + 1}
    assert _card_tables(seeded) == before
    assert _on_screen(client) == shown


# ---------------------------------------------------------------------------
# 二、采纳 AI 提议时打的那一份：一律拒，一个字不写
# ---------------------------------------------------------------------------

REMOVALS = {
    # 墓碑种类：（提议函数，删的那一个，作者那一侧带墓碑删的路由）
    "conceptRemove": (agent_tools.propose_card_remove, "k1", "/concepts/k1"),
    "planNodeRemove": (agent_tools.propose_plan_node_remove, "n6", "/plan-nodes/n6"),
}


def _adopt_removal(seeded: Path, client: TestClient, kind: str, how: str) -> tuple[str, str]:
    """AI 提议删，作者采纳；回（提议 id，那一笔的墓碑 id）。`card-apply`：卡上「应用」（后端一趟做完）；`frontend-record`：前端那一路——
    先带墓碑删，再把采纳记录（`{kind, targetId, tombstoneId}`）记到那张卡上。"""
    propose, target, path = REMOVALS[kind]
    proposed = propose(str(seeded), THREAD, _round(), target, "删掉它")
    assert "error" not in proposed, proposed
    item_id = str(proposed["item"]["id"])
    if how == "card-apply":
        answer = _ok(client.post("/change-items/adopt", json={"itemIds": [item_id]}))
        assert answer["results"][0]["outcome"] == "adopted", answer
    else:
        application = {"kind": kind, "targetId": target, "tombstoneId": _delete_with_tombstone(client, path)}
        _ok(client.patch(f"/change-items/{item_id}/status", json={"status": "adopted", "application": application}))
    item = get_item(seeded, item_id)
    assert item is not None and item["status"] == "adopted"
    return item_id, str(item["application"]["tombstoneId"])


@pytest.mark.parametrize("how", ["card-apply", "frontend-record"])
@pytest.mark.parametrize("kind", list(REMOVALS))
def test_a_tombstone_left_by_adopting_an_ai_proposal_is_refused_here(seeded: Path, client: TestClient, kind: str, how: str) -> None:
    """AI 提议删 k1（删节点 n6 同），作者采纳 → 拿那一笔的墓碑走通用口子：409 那句人话，作品库、协作库一个字不动；那张卡照旧能撤回，
    撤回过以后这里说「复原过了」。"""
    item_id, tombstone_id = _adopt_removal(seeded, client, kind, how)
    work, collab = _dump(seeded), _collab_dump(seeded)

    response = client.post(f"/tombstones/{tombstone_id}/restore")
    assert response.status_code == 409, response.text
    assert response.json() == REFUSED
    assert _dump(seeded) == work
    assert _collab_dump(seeded) == collab

    # 还是那张卡的：卡上撤回照常（`POST /change-items/{id}/undo`），撤回过的这一份从这里再拿是「复原过了」，不是又复原一遍。
    undone = _ok(client.post(f"/change-items/{item_id}/undo"))
    assert undone["outcome"] == "reverted", undone
    again = client.post(f"/tombstones/{tombstone_id}/restore")
    assert again.status_code == 409
    assert again.json()["error"] == "already_restored"


def test_the_authors_own_delete_is_still_taken_when_an_ai_adoption_sits_next_to_it(seeded: Path, client: TestClient) -> None:
    """同一本书里另有一笔采纳打的墓碑（AI 删 n6）：作者自己删 k1 那一份照收——拒的是被采纳记录指着的那一份，不是「书里有过采纳」。"""
    _adopt_removal(seeded, client, "planNodeRemove", "card-apply")
    before = _card_tables(seeded)
    tombstone_id = _delete_with_tombstone(client, "/concepts/k1")
    assert _ok(client.post(f"/tombstones/{tombstone_id}/restore")).keys() == {"revision"}
    assert _card_tables(seeded) == before


# ---------------------------------------------------------------------------
# 三、复原前核对不过：409，人话
# ---------------------------------------------------------------------------


def _new_card_with_a_relation(client: TestClient) -> None:
    """一张新卡（id 是 ULID，删了以后能用同一个 id 再建）和它连着 k2 的一条关系卡。"""
    _ok(client.post("/concepts", json={"id": NEW, "title": "夜巡人", "type": "人物"}))
    _ok(client.post("/relations", json={"id": NEW_RELATION, "aId": NEW, "bId": "k2", "type": "", "value": "旧识"}))


Step = Callable[[TestClient], Any]

CONFLICTS: dict[str, tuple[str, Step | None, Step, str]] = {
    # 名字：（删的那一张，删之前做的，删之后作者做的，409 的那句话）
    "card-id-taken": (
        NEW, _new_card_with_a_relation,
        lambda c: _ok(c.post("/concepts", json={"id": NEW, "title": "另一个夜巡人", "type": "人物"})),
        "撤回删除失败：这张设定卡的 id 已被其他设定卡占用。",
    ),
    "relation-id-taken": (
        NEW, _new_card_with_a_relation,
        lambda c: _ok(c.post("/relations", json={"id": NEW_RELATION, "aId": "k2", "bId": "k3", "type": "", "value": "收存"})),
        "撤回删除失败：一并删除的关系卡的 id 已被其他关系卡占用。",
    ),
    "other-end-gone": ("k1", None, lambda c: _ok(c.delete("/concepts/k5")), "撤回删除失败：一并删除的关系卡另一端的设定卡已被删除。"),
    "version-time-gone": ("k1", None, lambda c: _ok(c.delete("/time-nodes/t5")), "撤回删除失败：设定卡有一个版本所在的时间点已被删除。"),
    "field-value-time-gone": ("k1", None, lambda c: _ok(c.delete("/time-nodes/t4")), "撤回删除失败：设定卡有一个字段值所在的时间点已被删除。"),
    "relation-existence-time-gone": (
        "k1", None, lambda c: _ok(c.delete("/time-nodes/t1")), "撤回删除失败：一并删除的关系卡的登场或退场时间点已被删除。",
    ),
    "card-existence-time-gone": (
        "k1", lambda c: _ok(c.patch("/cards/concept/k1/existence", json={"existsFrom": "t0"})),
        lambda c: _ok(c.delete("/time-nodes/t0")), "撤回删除失败：设定卡的登场或退场时间点已被删除。",
    ),
}


@pytest.mark.parametrize("case", list(CONFLICTS))
def test_a_card_restore_that_no_longer_fits_is_409_in_plain_words(seeded: Path, client: TestClient, case: str) -> None:
    """作者删卡之后又动了书，原样放不回去：409 `already_modified`，`detail` 说的是人话，书一个字不动。
    `dependsOn` 是空的：这几格要么是 id 被占了，要么后来删的卡 / 时间点没打墓碑——没有哪一条最近删除能先拿回来补上（单 31 第一步起 409 都带这一格）。"""
    card_id, before_delete, after_delete, words = CONFLICTS[case]
    if before_delete is not None:
        before_delete(client)
    tombstone_id = _delete_with_tombstone(client, f"/concepts/{card_id}")
    after_delete(client)
    work = _dump(seeded)

    response = client.post(f"/tombstones/{tombstone_id}/restore")
    assert response.status_code == 409, response.text
    assert response.json() == {"error": "already_modified", "detail": words, "dependsOn": []}
    assert _dump(seeded) == work


def test_every_reason_a_card_restore_can_give_has_plain_words() -> None:
    """删概念卡复原那一套（`validate_concept` 和连带关系卡的 `validate_relation`）说得出的每一条短语，`_PLAIN_REASONS` 都有一句人话——
    以后加一条核对忘了配话，这一条先红（通用口子那句 409 就会冒英文）。"""
    said: set[str] = set()
    for check in (tombstone.validate_concept, tombstone.validate_relation):
        said |= set(re.findall(r'reasons\.append\("([^"]+)"\)', inspect.getsource(check)))
    assert len(said) >= 7, said
    assert said - set(tombstone._PLAIN_REASONS) == set()
