"""删卡时被自动拿掉的分类，撤回时照原 id、原位置放回（单子 order-be-category-restore）。

~~复原只按名字 `ensure`~~：一个分类没模板、没描述、没字段，删掉它底下唯一的那张卡，它被 `card_categories.prune` 拿掉；复原时按名字加回来，
换了新 id、排到最后（探针 `worker-out/crestore/probe-category.txt`：原来第 2 / 共 4，回来第 4）。作者 ⌘Z（`POST /tombstones/{id}/restore`）和
提议卡撤回（AI 删卡采纳后 `POST /change-items/{id}/undo`、老那一条 `restore-removed`）走的是同一份复原。现在：
- 删卡带墓碑时，删完真被拿掉的那几个分类那一行记进墓碑（`categories`）；复原照原 id、原位置放回，别的分类照原来的先后让一格；
- 中间作者又建了同名的分类：认那一个、卡挂上去，不多出一个；原 id 被别的分类占了：同 `ensure` 加到最后；
- 老墓碑（没有那一格）照旧按名字加到最后。

走真路由。样书是 conftest 的 `seeded`：设定分类 人物（k1、k5）、势力（只有 k2）、物件（只有 k3）、地点（只有 k4），依次第 1–4；
关系卡 rel1（k1–k5）、rel2（k1–k2），都未分类。
"""
from __future__ import annotations

import json
import sqlite3
import time
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend import agent_tools
from backend.app import create_app
from backend.change_set import get_item
from backend.storage import closed_after

THREAD = "work~01CATEGORYRESTORE00000001"
ROUTES = ["undo", "restore-removed"]


def u(n: int) -> str:
    """测试里的 ULID（只用数字，Crockford 字母表里都有）。"""
    return f"01JS7D{n:020d}"


def _ok(response: Any) -> Any:
    assert response.status_code == 200, (response.status_code, response.text[:400])
    return response.json()


def _round() -> str:
    return f"round-{time.monotonic_ns()}"


@pytest.fixture
def client(seeded: Path) -> TestClient:
    return TestClient(create_app(seeded))


def _categories(client: TestClient, kind: str = "concept") -> list[dict[str, Any]]:
    """这一类的分类清单（`GET /card-categories`），按先后：id、名字、位置、模板、描述、字段表，逐格。"""
    rows = [one for one in _ok(client.get("/card-categories"))["cardCategories"] if one["kind"] == kind]
    return sorted(rows, key=lambda one: one["position"])


def _category_of(client: TestClient, name: str, kind: str = "concept") -> dict[str, Any]:
    return next(one for one in _categories(client, kind) if one["name"] == name)


def _card_type(client: TestClient, card_id: str) -> str | None:
    work = _ok(client.get("/work"))
    card = next((one for one in [*work["concepts"], *work["relations"]] if one["id"] == card_id), None)
    return None if card is None else str(card["type"])


def _delete_k2(client: TestClient) -> str:
    """作者带墓碑删 k2（「势力」底下唯一的那张，连带 rel2）：「势力」被拿掉，清单剩 3 个。回墓碑 id。"""
    deleted = _ok(client.delete("/concepts/k2", params={"tombstone": 1}))
    assert [one["name"] for one in _categories(client)] == ["人物", "物件", "地点"]
    return str(deleted["tombstoneId"])


def _rewrite_tombstone(package: Path, tombstone_id: str, drop: str) -> None:
    """造一份老墓碑：把这一格从存着的 payload 里拿掉（这一单之前打的墓碑没有它）。同 `test_restore_checks._rewrite_tombstone`。"""
    with closed_after(sqlite3.connect(package / "collab.sqlite3")) as conn:
        payload = json.loads(conn.execute("SELECT payload_json FROM tombstone WHERE id=?", (tombstone_id,)).fetchone()[0])
        assert drop in payload
        payload.pop(drop)
        conn.execute("UPDATE tombstone SET payload_json=? WHERE id=?", (json.dumps(payload, ensure_ascii=False), tombstone_id))
        conn.commit()


def _undo(client: TestClient, item_id: str, route: str) -> None:
    """提议卡上撤回：卡上那一条（`undo`）或老那一条（`restore-removed`）。"""
    if route == "undo":
        answer = _ok(client.post(f"/change-items/{item_id}/undo"))
        assert answer["outcome"] == "reverted", answer
    else:
        _ok(client.post(f"/change-items/{item_id}/restore-removed"))


def _adopt(seeded: Path, client: TestClient, proposed: dict[str, Any]) -> str:
    """AI 记下的那一条，作者在卡上点「应用」（后端一趟做完、打墓碑）。"""
    assert "error" not in proposed, proposed
    item_id = str(proposed["item"]["id"])
    answer = _ok(client.post("/change-items/adopt", json={"itemIds": [item_id]}))
    assert answer["results"][0]["outcome"] == "adopted", answer
    item = get_item(seeded, item_id)
    assert item is not None and item["status"] == "adopted"
    return item_id


# ---------------------------------------------------------------------------
# 一、探针那个场景：同 id、回到第 2
# ---------------------------------------------------------------------------


def test_the_authors_undo_puts_the_category_back_with_its_id_in_second_place(client: TestClient) -> None:
    """作者删 k2 → ⌘Z（通用口子）：「势力」同一个 id 回到第 2，清单逐格和删之前一样，k2 挂在它上面。"""
    before = _categories(client)
    assert [one["name"] for one in before] == ["人物", "势力", "物件", "地点"]
    tombstone_id = _delete_k2(client)

    _ok(client.post(f"/tombstones/{tombstone_id}/restore"))

    assert _categories(client) == before
    assert _category_of(client, "势力")["position"] == 1
    assert _card_type(client, "k2") == "势力"


@pytest.mark.parametrize("route", ROUTES)
def test_undoing_the_ais_card_delete_puts_the_category_back_with_its_id_in_second_place(
    seeded: Path, client: TestClient, route: str
) -> None:
    """AI 提议删 k2，作者采纳（「势力」跟着被拿掉）→ 提议卡上撤回：同上，同 id、回到第 2。"""
    before = _categories(client)
    item_id = _adopt(seeded, client, agent_tools.propose_card_remove(str(seeded), THREAD, _round(), "k2", "删掉这张卡"))
    assert [one["name"] for one in _categories(client)] == ["人物", "物件", "地点"]

    _undo(client, item_id, route)

    assert _categories(client) == before
    assert _card_type(client, "k2") == "势力"


# ---------------------------------------------------------------------------
# 二、关系卡的分类：删关系卡、删概念卡连带的关系卡，几个一起回来各回各的位置
# ---------------------------------------------------------------------------


def _relation_categories(client: TestClient) -> list[str]:
    """关系分类 甲、乙、丙、丁 依次第 1–4：rel1 归「乙」、rel2 归「丙」（各是那一类唯一的一张），甲、丁没卡（作者手建的，不会被拿掉）。"""
    ids = [u(1), u(2), u(3), u(4)]
    for category_id, name in zip(ids, ["甲线", "乙线", "丙线", "丁线"], strict=True):
        _ok(client.post("/card-categories", json={"id": category_id, "kind": "relation", "name": name}))
    _ok(client.patch("/relations/rel1", json={"type": "乙线"}))
    _ok(client.patch("/relations/rel2", json={"type": "丙线"}))
    return ids


@pytest.mark.parametrize("route", ROUTES)
def test_undoing_the_ais_relation_delete_puts_its_category_back_in_place(seeded: Path, client: TestClient, route: str) -> None:
    """AI 提议删 rel1（「乙线」跟着被拿掉）→ 提议卡上撤回：「乙线」同 id 回到第 2。"""
    _relation_categories(client)
    before = _categories(client, "relation")
    item_id = _adopt(seeded, client, agent_tools.propose_relation_remove(str(seeded), THREAD, _round(), "rel1", "删掉这条关系"))
    assert [one["name"] for one in _categories(client, "relation")] == ["甲线", "丙线", "丁线"]

    _undo(client, item_id, route)

    assert _categories(client, "relation") == before
    assert _card_type(client, "rel1") == "乙线"


def test_two_relation_categories_taken_with_the_card_come_back_each_in_its_own_place(client: TestClient) -> None:
    """作者删 k1（连带 rel1、rel2，「乙线」「丙线」都被拿掉，剩甲、丁）→ ⌘Z：两个都同 id 回到第 2、第 3，丁照旧第 4。
    几个一起放回要按原来的先后从小到大放：倒着放，丙先落到「丁」前面那一格、乙再插进来，丁就跑到丙前面了。"""
    _relation_categories(client)
    before, concepts = _categories(client, "relation"), _categories(client)
    deleted = _ok(client.delete("/concepts/k1", params={"tombstone": 1}))
    assert [one["name"] for one in _categories(client, "relation")] == ["甲线", "丁线"]

    _ok(client.post(f"/tombstones/{deleted['tombstoneId']}/restore"))

    assert _categories(client, "relation") == before
    assert _categories(client) == concepts  # 「人物」还有 k5，没被拿掉，也就没动
    assert (_card_type(client, "rel1"), _card_type(client, "rel2")) == ("乙线", "丙线")


# ---------------------------------------------------------------------------
# 三、中间清单变过：认现有的，不报错
# ---------------------------------------------------------------------------


def test_a_same_name_category_made_in_between_is_the_one_the_card_goes_back_to(client: TestClient) -> None:
    """删 k2 之后作者又建了一个「势力」（新 id、排最后）→ ⌘Z：认作者建的那一个（id、位置都不动），k2 挂上去，清单不多出一个。"""
    original = _category_of(client, "势力")["id"]
    tombstone_id = _delete_k2(client)
    made = _ok(client.post("/card-categories", json={"kind": "concept", "name": "势力"}))["id"]
    assert made != original
    between = _categories(client)

    _ok(client.post(f"/tombstones/{tombstone_id}/restore"))

    assert _categories(client) == between
    assert [one["id"] for one in _categories(client) if one["name"] == "势力"] == [made]
    assert _card_type(client, "k2") == "势力"


def test_when_the_old_id_is_taken_by_another_category_it_is_added_like_before(client: TestClient) -> None:
    """删 k2 之后作者用「势力」原来那个 id 建了别的分类「门派」→ ⌘Z：「门派」一格不动，「势力」同 `ensure` 加到最后（新 id），k2 挂上去。"""
    original = _category_of(client, "势力")["id"]
    tombstone_id = _delete_k2(client)
    _ok(client.post("/card-categories", json={"id": original, "kind": "concept", "name": "门派"}))
    between = _categories(client)

    _ok(client.post(f"/tombstones/{tombstone_id}/restore"))

    after = _categories(client)
    assert after[:-1] == between
    assert after[-1]["name"] == "势力" and after[-1]["id"] != original and after[-1]["position"] == len(between)
    assert _card_type(client, "k2") == "势力"


# ---------------------------------------------------------------------------
# 四、老墓碑照旧
# ---------------------------------------------------------------------------


def test_an_old_tombstone_without_categories_restores_like_before(seeded: Path, client: TestClient) -> None:
    """这一单之前打的墓碑没有 `categories`：照旧复原，「势力」按名字加回来（新 id、排最后），k2 挂上去、不崩。"""
    original = _category_of(client, "势力")["id"]
    tombstone_id = _delete_k2(client)
    _rewrite_tombstone(seeded, tombstone_id, "categories")

    _ok(client.post(f"/tombstones/{tombstone_id}/restore"))

    after = _categories(client)
    assert [one["name"] for one in after] == ["人物", "物件", "地点", "势力"]
    assert after[-1]["id"] != original
    assert _card_type(client, "k2") == "势力"


def test_a_delete_that_takes_no_category_leaves_the_tombstone_as_before(client: TestClient) -> None:
    """删 k1（「人物」还有 k5，一个分类都没被拿掉）：墓碑里不加 `categories` 这一格，和这一单之前打的一样。"""
    deleted = _ok(client.delete("/concepts/k1", params={"tombstone": 1}))
    assert "categories" not in _ok(client.get(f"/tombstones/{deleted['tombstoneId']}"))["payload"]
