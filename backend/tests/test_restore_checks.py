"""撤回 / 恢复要核现在的书（单子 order-be-restore-checks，EXP-BATCH3 单 9：exp 审 main 7949a71 的 T3 / T5 / T12，作者 11-03「可以，按你说的来」）。

- 一（T3）撤回 AI「删节拍」：~~只核 id 空着、次序、越界、重叠，照老偏移原样插回~~——作者在那一带打过字以后，b5 回来盖着新写的一段加旧的
  大半段、断在半句。现在墓碑存那一拍当时盖着的那段字（`coveredText`），同样的偏移上还是那段字才放回，不是就 `modified`。
- 二（T5）恢复删掉的计划节点：~~只核章在不在~~——引用两端的节拍还在、还是那一章的；节点和引用定的时间点还在、是「点」。
- 三（T12）撤回删除把锁一起建回：~~墓碑不记锁~~——删前锁着的，恢复后照旧锁着；删前没锁的，恢复后也没锁。

走真路由：提议用产品的提议函数记（`agent_tools.propose_*_remove`），采纳走卡上「应用」（`POST /change-items/adopt`），撤回走卡上的
`POST /change-items/{id}/undo`、老那一条 `POST /change-items/{id}/restore-removed`、作者自己 ⌘Z 的 `POST /tombstones/{id}/restore`；作者改字走
`PUT /chapters/{id}/text`，编辑器跟着挪节拍那一笔走 `PUT /chapters/{id}/beat-ranges`。样书是 conftest 的 `seeded`（第 3 章 b4 [0,37)、b5 [39,103)、
b6 [105,242)；n5 定在 t0，引用 c3/b5 → c3/b5，那一段也定在 t0；k1 在 t3 有一版描述）。
"""
from __future__ import annotations

import json
import sqlite3
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend import agent_tools
from backend.adopt import UNDO_MODIFIED
from backend.app import create_app
from backend.change_set import append_item, update_status
from backend.manuscript_structure import utf16_len, utf16_slice
from backend.storage import closed_after, connect, new_ulid

THREAD = "work~01RESTORECHECKS0000000001"
ADDED = "作者后来补写的一段。\n"
ROUTES = ["undo", "restore-removed"]


@pytest.fixture
def client(seeded: Path) -> TestClient:
    return TestClient(create_app(seeded))


def _round() -> str:
    return f"round-{time.monotonic_ns()}"


def _work(client: TestClient) -> dict[str, Any]:
    response = client.get("/work")
    assert response.status_code == 200, response.text
    return dict(response.json())


def _chapter(client: TestClient, chapter_id: str) -> dict[str, Any]:
    return next(one for one in _work(client)["chapters"] if one["id"] == chapter_id)


def _node(client: TestClient, node_id: str) -> dict[str, Any] | None:
    return next((one for one in _work(client)["nodes"] if one["id"] == node_id), None)


def _covered(chapter: dict[str, Any], beat_id: str) -> str | None:
    beat = next((one for one in chapter["beats"] if one["id"] == beat_id), None)
    if beat is None or beat["range"] is None:
        return None
    return utf16_slice(chapter["text"], beat["range"]["start"], beat["range"]["end"])


def _dump(package: Path) -> list[str]:
    """作品库逐行（书一个字不动、节拍表不变就是这一份一行不差）。"""
    with connect(package) as conn:
        return list(conn.iterdump())


def _adopt(client: TestClient, proposed: dict[str, Any]) -> str:
    """AI 记下的那一条，作者在卡上点「应用」（后端一趟做完、打墓碑）。"""
    assert "error" not in proposed, proposed
    item_id = str(proposed["item"]["id"])
    response = client.post("/change-items/adopt", json={"itemIds": [item_id]})
    assert response.status_code == 200 and response.json()["results"][0]["outcome"] == "adopted", response.text
    return item_id


def _undo(client: TestClient, item_id: str, route: str) -> bool:
    """卡上撤回（`undo`）或者老那一条（`restore-removed`）。撤成了回 True；没撤成照各自的说法（「已经修改，无法撤回」/ 409 `already_modified`）。"""
    if route == "undo":
        answer = client.post(f"/change-items/{item_id}/undo").json()
        if answer["outcome"] == "reverted":
            return True
        assert (answer["outcome"], answer["code"], answer["why"]) == ("refused", "modified", UNDO_MODIFIED), answer
        return False
    response = client.post(f"/change-items/{item_id}/restore-removed")
    if response.status_code == 200:
        return True
    assert response.status_code == 409 and response.json()["error"] == "already_modified", response.text
    return False


def _rewrite_tombstone(package: Path, tombstone_id: str, drop: str) -> None:
    """造一份老墓碑：把这一格从存着的 payload 里拿掉（这一单之前打的墓碑没有它）。"""
    with closed_after(sqlite3.connect(package / "collab.sqlite3")) as conn:
        payload = json.loads(conn.execute("SELECT payload_json FROM tombstone WHERE id=?", (tombstone_id,)).fetchone()[0])
        assert drop in payload
        payload.pop(drop)
        conn.execute("UPDATE tombstone SET payload_json=? WHERE id=?", (json.dumps(payload, ensure_ascii=False), tombstone_id))
        conn.commit()


def _tombstone_of(package: Path, item_id: str) -> str:
    from backend.change_set import get_item

    item = get_item(package, item_id)
    assert item is not None
    return str(item["application"]["tombstoneId"])


# ---------------------------------------------------------------------------
# 一、撤回 AI「删节拍」核那一段字
# ---------------------------------------------------------------------------


def _author_inserts(client: TestClient, at: int, added: str = ADDED) -> None:
    """作者在第 3 章 UTF-16 偏移 `at` 处补写 `added`（`PUT /chapters/c3/text`），编辑器照常把落在后面的节拍往后挪（`PUT /chapters/c3/beat-ranges`）。"""
    chapter = _chapter(client, "c3")
    text = chapter["text"]
    assert utf16_len(text) == len(text)  # 样书第 3 章没有两个单元的字：偏移就是下标
    assert client.put("/chapters/c3/text", json={"text": text[:at] + added + text[at:]}).status_code == 200
    shift = utf16_len(added)
    ranges = [{"beatId": beat["id"], "range": {"start": beat["range"]["start"] + (shift if beat["range"]["start"] >= at else 0),
                                                "end": beat["range"]["end"] + (shift if beat["range"]["end"] > at else 0)}}
              for beat in chapter["beats"] if beat["range"] is not None]
    assert client.put("/chapters/c3/beat-ranges", json={"ranges": ranges}).status_code == 200


@pytest.mark.parametrize("route", ROUTES)
@pytest.mark.parametrize(("at", "added"), [(39, ADDED), (0, "又，")], ids=["at-b5", "before-b4"])
def test_undoing_a_beat_removal_is_refused_once_the_author_wrote_there(
    seeded: Path, client: TestClient, route: str, at: int, added: str,
) -> None:
    """AI 删 b5 → 采纳 → 作者在 b5 开头那一带补写一段（at-b5，exp 复现的那一种），或者在这一章最前面补两个字、b5 那段字整段往后挪两格（before-b4，
    单子说挪到别处的拒就行）→ 撤回：拒（`modified`），书一个字不动、节拍表不变，b5 照旧不在。刀：`validate_beat` 不核那一段字 → 这四条红。

    before-b4 只补两个字：b4 挪到 [2,39)，和放回的 b5 [39,103) 不重叠，只剩那一段字这一道拦它。~~补一整段~~：b4 挪过来压在 b5 上，「重叠」那一道
    先拒，刀砍掉这一道照样拒、查不出来（70fb622 上 K1 的 before-b4 两条没红）。"""
    item_id = _adopt(client, agent_tools.propose_beat_remove(str(seeded), THREAD, _round(), "b5", "删掉这一拍"))
    _author_inserts(client, at, added)
    before = _dump(seeded)

    assert _undo(client, item_id, route) is False

    assert _dump(seeded) == before
    assert all(beat["id"] != "b5" for beat in _chapter(client, "c3")["beats"])


@pytest.mark.parametrize("route", ROUTES)
def test_undoing_a_beat_removal_with_the_text_untouched_puts_it_back_over_the_same_words(seeded: Path, client: TestClient, route: str) -> None:
    """不改字就撤回：照旧放回，盖的字和删之前一字不差，节拍表和删之前一样。"""
    before = _chapter(client, "c3")
    item_id = _adopt(client, agent_tools.propose_beat_remove(str(seeded), THREAD, _round(), "b5", "删掉这一拍"))

    assert _undo(client, item_id, route) is True

    after = _chapter(client, "c3")
    assert _covered(after, "b5") == _covered(before, "b5") is not None
    assert after["beats"] == before["beats"]


def test_an_old_beat_tombstone_without_its_words_still_goes_back_like_before(seeded: Path, client: TestClient) -> None:
    """老墓碑（这一单之前打的，没存那一段字）：照旧行为——只核 id、次序、越界、重叠，作者在那一带打过字也放回，不崩。"""
    item_id = _adopt(client, agent_tools.propose_beat_remove(str(seeded), THREAD, _round(), "b5", "删掉这一拍"))
    _rewrite_tombstone(seeded, _tombstone_of(seeded, item_id), "coveredText")
    _author_inserts(client, 39)

    assert _undo(client, item_id, "restore-removed") is True
    assert any(beat["id"] == "b5" for beat in _chapter(client, "c3")["beats"])


# ---------------------------------------------------------------------------
# 二、恢复删掉的计划节点核节拍和时间点
# ---------------------------------------------------------------------------


def _split_b5_away(client: TestClient) -> None:
    """从 b5 开头拆开第 3 章（`POST /chapters/c3/split`）：b5、b6 挪到新的一章。"""
    response = client.post("/chapters/c3/split", json={"newChapterId": new_ulid(), "offset": 39, "newTitle": "后半"})
    assert response.status_code == 200, response.text
    assert all(beat["id"] != "b5" for beat in _chapter(client, "c3")["beats"])


def _delete_t0(client: TestClient) -> None:
    assert client.delete("/time-nodes/t0").status_code == 200


CHANGES: dict[str, tuple[Callable[[TestClient], None], str]] = {
    # 拆章把 b5 挪到了新的一章：n5 那一段引用说的是（c3, b5），放回来什么都没盖住。
    "moved-beat": (_split_b5_away, "节拍"),
    # 删掉了 t0：n5 和它那一段引用定的时间点没了，放回来 `GET /work` 里是 t0、PATCH 同一个值回 404。
    "deleted-t0": (_delete_t0, "时间点"),
}


def _delete_node(client: TestClient, node_id: str) -> str:
    """作者自己删节点（大纲上删，带墓碑好 ⌘Z）。"""
    response = client.delete(f"/plan-nodes/{node_id}", params={"tombstone": 1})
    assert response.status_code == 200, response.text
    return str(response.json()["tombstoneId"])


@pytest.mark.parametrize("change", list(CHANGES))
def test_the_authors_undo_of_a_node_delete_is_refused_when_its_beat_moved_or_its_time_point_is_gone(
    seeded: Path, client: TestClient, change: str,
) -> None:
    """删 n5 → 拆章把 b5 挪走 / 删 t0 → ⌘Z（`POST /tombstones/{id}/restore`）：409，人话里说是节拍 / 时间点，书一个字不动、n5 照旧不在。
    刀：`validate_plan` 不核节拍 → moved-beat 红；不核时间点 → deleted-t0 红。"""
    tombstone_id = _delete_node(client, "n5")
    CHANGES[change][0](client)
    before = _dump(seeded)

    response = client.post(f"/tombstones/{tombstone_id}/restore")

    assert response.status_code == 409 and response.json()["error"] == "already_modified", response.text
    assert CHANGES[change][1] in response.json()["detail"], response.json()
    assert _dump(seeded) == before and _node(client, "n5") is None


@pytest.mark.parametrize("change", list(CHANGES))
def test_undoing_the_ais_node_delete_is_refused_the_same_way(seeded: Path, client: TestClient, change: str) -> None:
    """AI 删 n5 → 采纳 → 拆章 / 删 t0 → 卡上撤回（`plan.node.remove` 的 undo）：「已经修改，无法撤回」，书一个字不动。"""
    item_id = _adopt(client, agent_tools.propose_plan_node_remove(str(seeded), THREAD, _round(), "n5", "删掉这个节点"))
    CHANGES[change][0](client)
    before = _dump(seeded)

    assert _undo(client, item_id, "undo") is False

    assert _dump(seeded) == before and _node(client, "n5") is None


def test_a_node_delete_with_nothing_changed_comes_back_on_both_paths(seeded: Path, client: TestClient) -> None:
    """正常删了再恢复：⌘Z、卡上撤回都照旧，回来的 n5 和删之前一样（引用 c3/b5、定在 t0）。"""
    before = _node(client, "n5")
    assert before is not None and before["timePointId"] == "t0"

    assert client.post(f"/tombstones/{_delete_node(client, 'n5')}/restore").status_code == 200
    assert _node(client, "n5") == before

    item_id = _adopt(client, agent_tools.propose_plan_node_remove(str(seeded), THREAD, _round(), "n5", "删掉这个节点"))
    assert _undo(client, item_id, "undo") is True
    assert _node(client, "n5") == before


# ---------------------------------------------------------------------------
# 三、撤回删除把锁一起建回
# ---------------------------------------------------------------------------


Lock = tuple[str, str, str | None]


def _lock(client: TestClient, kind: str, target_id: str, version: str | None = None) -> None:
    body: dict[str, Any] = {"kind": kind, "id": target_id}
    if version is not None:
        body["versionKey"] = version
    response = client.post("/locks/toggle", json=body)
    assert response.status_code == 200, response.text


def _locks(client: TestClient) -> list[dict[str, Any]]:
    return list(_work(client)["locks"])


def _as_json(lock: Lock) -> dict[str, Any]:
    return {"kind": lock[0], "id": lock[1], "versionKey": lock[2]}


@pytest.mark.parametrize("locked", ["n1", "n7"], ids=["the-node", "a-child"])
def test_the_authors_undo_of_a_node_delete_brings_its_locks_back(seeded: Path, client: TestClient, locked: str) -> None:
    """锁计划节点 n1（或它底下的 n7）→ 删 n1（连 n2、n7）→ ⌘Z：`GET /work` 的 `locks` 和删之前一样。删的时候锁跟着没了（触发器，本意）。"""
    _lock(client, "plan_node", locked)
    before = _locks(client)
    assert _as_json(("plan_node", locked, None)) in before

    tombstone_id = _delete_node(client, "n1")
    assert _as_json(("plan_node", locked, None)) not in _locks(client)

    assert client.post(f"/tombstones/{tombstone_id}/restore").status_code == 200
    assert _locks(client) == before


def test_a_node_that_was_not_locked_comes_back_unlocked(seeded: Path, client: TestClient) -> None:
    """删前没锁的，恢复后也没锁：别处那一把（n5）照旧，回来的 n1、n2、n7 一把锁都没有。"""
    _lock(client, "plan_node", "n5")
    before = _locks(client)

    assert client.post(f"/tombstones/{_delete_node(client, 'n1')}/restore").status_code == 200

    assert _locks(client) == before == [_as_json(("plan_node", "n5", None))]


# 别的几种（单子：时间点含 `card_version` 锁、章、节拍、卡）：（落哪几把锁，删的路由，墓碑种类，删的那一个，提议类）。删用作者那一侧带墓碑的
# 删除路由，复原走卡上那一条（`restore-removed`，同 `test_tombstone._adopt_for_restore` 把那一笔记成已采纳的删除提议）——锁着的东西 AI 提不了删、
# 采纳也挡（`adopt._locked`），经 AI 卡删掉锁着的这几种今天走不到；复原是两条路共用的那一份（`tombstone.restore_tombstone`）。
LOCK_CASES: dict[str, tuple[list[Lock], str, str, str, str]] = {
    # 时间点自己的锁，加上 k1 在 t3 那一版的锁（删 t3 时那一版的描述快照跟着清掉，锁跟着没）。
    "time-point": ([("time_point", "t3", None), ("card_version", "k1", "t3")], "/time-nodes/t3", "timePointRemove", "t3", "time.point.remove"),
    # 删一个分组：底下那几个时间点的锁、卡在那几刻的那一版的锁（sf3 底下是 t3、t4、t5）。
    "time-folder": ([("time_point", "t4", None), ("card_version", "k1", "t3")], "/time-nodes/sf3", "timePointRemove", "sf3", "time.point.remove"),
    "chapter": ([("chapter", "c2", None)], "/chapters/c2", "chapterRemove", "c2", "chapter.remove"),
    # 删章连带删掉的节拍上的锁。
    "chapter-beats": ([("beat", "b4", None), ("beat", "b6", None)], "/chapters/c3", "chapterRemove", "c3", "chapter.remove"),
    "beat": ([("beat", "b5", None)], "/beats/b5", "beatRemove", "b5", "beat.remove"),
    # 删概念卡连带删掉的关系卡上的锁也在。
    "card": ([("card", "k1", None), ("card", "rel1", None)], "/concepts/k1", "conceptRemove", "k1", "card.remove"),
    # 只锁了卡的某一版（整张没锁）：删卡把它的每一版一起删掉。
    "card-version": ([("card_version", "k1", "t3")], "/concepts/k1", "conceptRemove", "k1", "card.remove"),
    "relation": ([("card", "rel2", None)], "/relations/rel2", "relationRemove", "rel2", "relation.remove"),
}


def _record_adopted(package: Path, item_kind: str, kind: str, target_id: str, tombstone_id: str) -> str:
    item = append_item(package, thread_id=THREAD, round_id=_round(), kind=item_kind, target={"id": target_id}, payload={}, rationale="r", base={})
    update_status(package, item["id"], "adopted", {"kind": kind, "targetId": target_id, "tombstoneId": tombstone_id})
    return str(item["id"])


@pytest.mark.parametrize("case", list(LOCK_CASES))
def test_undoing_a_removal_brings_back_the_locks_it_took(seeded: Path, client: TestClient, case: str) -> None:
    """删前锁着 → 删（锁跟着没了）→ 卡上复原：`locks` 和删之前一样，删前没锁的照旧没锁。刀：墓碑不记锁 / 记了不建 → 这几条红。"""
    locks, path, kind, target_id, item_kind = LOCK_CASES[case]
    for lock in locks:
        _lock(client, *lock)
    before = _locks(client)
    assert all(_as_json(lock) in before for lock in locks), before

    deleted = client.delete(path, params={"tombstone": 1})
    assert deleted.status_code == 200, deleted.text
    assert not any(_as_json(lock) in _locks(client) for lock in locks)
    item_id = _record_adopted(seeded, item_kind, kind, target_id, str(deleted.json()["tombstoneId"]))

    assert client.post(f"/change-items/{item_id}/restore-removed").status_code == 200
    assert _locks(client) == before


def test_an_old_tombstone_without_locks_restores_like_before(seeded: Path, client: TestClient) -> None:
    """老墓碑（这一单之前打的，没记锁）：照旧复原，一把锁不建，不崩。"""
    _lock(client, "plan_node", "n1")
    tombstone_id = _delete_node(client, "n1")
    _rewrite_tombstone(seeded, tombstone_id, "locks")

    assert client.post(f"/tombstones/{tombstone_id}/restore").status_code == 200
    assert _node(client, "n1") is not None and _locks(client) == []
