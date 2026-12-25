"""AI 能给概念卡改名、改别名、删卡，给关系卡改两端、方向、别名（E 单，作者 10-15「建议做的全做」；CONTROL 定删卡连带关系卡、撤回整套放回）。

同别的提议那一套：提议只记进清单。这里照当时前端采纳、撤回那几步走 HTTP：照判定调作者界面同一套写入（`PATCH /concepts`、`PATCH /relations`、
带墓碑的 `DELETE /concepts?tombstone=1`），再 PATCH 采纳记录，逐格核；撤回先写回（删卡走 `/change-items/{id}/restore-removed`，NOWRITE 起它自己打点），
再 POST revert。~~采纳是前端的、撤回也是前端先写回~~：第 6 批（order-adopt-b6）起 69 类都在后端采纳、撤回（`adopt.py`），前端那一路已经删了；
这几条路由还在，这里测的是它们各自的写法和核对。

附带（CONTROL 10-15）：改完和现在一模一样的提议一律拒、不存，在场区间那一类也补上（作者截图里那张空卡）。
"""
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

from fastapi.testclient import TestClient

from backend import agent as agent_module
from backend.app import create_app
from backend.card_categories import update_category
from backend.cards import set_card_existence, write_card_field_values, write_card_text
from backend.change_set import list_items
from backend.search import concept_mentions
from backend.storage import load_work, open_package

IDENTITY = "01M4GAP0000000000000000001"


def _ctx(package: Path, thread: str) -> Any:
    deps = agent_module.AgentDeps(
        work=load_work(package), now_time_id=None, focus={}, package=str(package), thread_id=thread, round_id=thread,
    )
    return cast(Any, SimpleNamespace(deps=deps))


def _call(package: Path, tool_name: str, defaults: dict[str, Any], thread: str, arguments: dict[str, Any]) -> dict[str, Any]:
    agent_module._agent = None
    tool = agent_module._get_agent()._function_toolset.tools[tool_name]
    ctx = _ctx(package, thread)
    result = tool.function(ctx, **{**defaults, **arguments})
    assert ctx.deps.tool_calls[-1]["name"] == tool_name
    return cast(dict[str, Any], result)


def _card(package: Path, thread: str = "gaps", **arguments: Any) -> dict[str, Any]:
    defaults = {"id": None, "at": None, "description": None, "exists_from": None, "exists_until": None, "rationale": "r",
                "title": None, "card_type": None, "fields": None, "aliases": None}
    return _call(package, "propose_card", defaults, thread, arguments)


def _relation(package: Path, thread: str = "gaps", **arguments: Any) -> dict[str, Any]:
    defaults = {"id": None, "a_id": None, "b_id": None, "value": None, "card_type": None, "description": None,
                "directed": None, "rationale": "r", "fields": None, "aliases": None}
    return _call(package, "propose_relation", defaults, thread, arguments)


def _concept(package: Path, card_id: str) -> dict[str, Any]:
    return next(row for row in load_work(package)["concepts"] if row["id"] == card_id)


def _rel(package: Path, card_id: str) -> dict[str, Any]:
    return next(row for row in load_work(package)["relations"] if row["id"] == card_id)


def _adopt(client: TestClient, item: dict[str, Any], application: dict[str, Any]) -> Any:
    return client.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": application})


def _rows(package: Path) -> dict[str, list[tuple[Any, ...]]]:
    """库里设定卡那几张表的每一行（删卡撤回逐行对账用）。"""
    with open_package(package) as conn:
        return {
            table: sorted(tuple(row) for row in conn.execute(f"SELECT * FROM {table}"))
            for table in ("concept", "relation", "card_snapshot", "card_field_value", "card_category")
        }


def _refused(result: dict[str, Any], *words: str) -> None:
    assert result.get("error") == "invalid_target", result
    for word in words:
        assert word in result["message"], (word, result["message"])


# ---------------------------------------------------------------------------
# 改名
# ---------------------------------------------------------------------------
def test_rename_changes_only_that_card_and_undo_puts_the_name_back(seeded: Path) -> None:
    titles = {row["id"]: row["title"] for row in load_work(seeded)["concepts"]}
    proposed = _card(seeded, action="rename", id="k1", title=" 沈既白 ")
    item = proposed["item"]
    assert (item["kind"], item["target"], item["payload"]) == ("card.fields", {"kind": "concept", "id": "k1"}, {"title": "沈既白"})
    assert item["base"]["title"] == "沈砚" and item["base"]["aliases"] == []
    # 旧名不自动进别名（作者界面改名时也不放），回包说一句。
    assert "旧名「沈砚」不会自动进别名" in proposed["message"]

    client = TestClient(create_app(seeded))
    assert client.patch("/concepts/k1", json={"title": "沈既白"}).status_code == 200
    application = {"kind": "cardFields", "cardKind": "concept", "cardId": "k1", "before": {"title": "沈砚"}, "after": {"title": "沈既白"}}
    assert _adopt(client, item, application).status_code == 200
    assert {row["id"]: row["title"] for row in load_work(seeded)["concepts"]} == {**titles, "k1": "沈既白"}
    assert _concept(seeded, "k1")["aliases"] == []

    assert client.patch("/concepts/k1", json={"title": "沈砚"}).status_code == 200
    assert client.post(f"/change-items/{item['id']}/revert").status_code == 200
    assert {row["id"]: row["title"] for row in load_work(seeded)["concepts"]} == titles


def test_a_record_that_wrote_another_card_is_refused(seeded: Path) -> None:
    """「改名改到了别的卡」：采纳记录要对得上这一条提议——同一张卡、写的就是提议那几格（E 单补上：原来 `cardFields` 一格都没核）。"""
    item = _card(seeded, action="rename", id="k1", title="沈既白")["item"]
    client = TestClient(create_app(seeded))
    elsewhere = {"kind": "cardFields", "cardKind": "concept", "cardId": "k2", "before": {"title": "巡夜司"}, "after": {"title": "沈既白"}}
    # 变异点：不核 cardId，这一条照收。
    assert _adopt(client, item, elsewhere).status_code == 422
    other_name = {"kind": "cardFields", "cardKind": "concept", "cardId": "k1", "before": {"title": "沈砚"}, "after": {"title": "沈三"}}
    assert _adopt(client, item, other_name).status_code == 422
    assert list_items(seeded)[0]["status"] == "pending"


def test_rename_refuses_what_changes_nothing_and_what_is_not_a_concept(seeded: Path) -> None:
    _refused(_card(seeded, action="rename", id="k1", title="沈砚"), "本来就叫「沈砚」", "不用提")
    _refused(_card(seeded, action="rename", id="rel1", title="旧识"), "关系卡没有名字", "set_value")
    _refused(_card(seeded, action="rename", id="k1", title=None), "要给 title")
    _refused(_card(seeded, action="rename", id="k1", title="  "), "要给 title")
    assert list_items(seeded) == []


# ---------------------------------------------------------------------------
# 别名
# ---------------------------------------------------------------------------
def test_set_aliases_on_a_concept_cleans_the_list_and_undo_restores_it(seeded: Path) -> None:
    item = _card(seeded, action="set_aliases", id="k1", aliases=[" 阿砚 ", "阿砚", "", "沈大人"])["item"]
    assert (item["kind"], item["target"], item["payload"]) == ("card.fields", {"kind": "concept", "id": "k1"}, {"aliases": ["阿砚", "沈大人"]})

    client = TestClient(create_app(seeded))
    assert client.patch("/concepts/k1", json={"aliases": ["阿砚", "沈大人"]}).status_code == 200
    application = {"kind": "cardFields", "cardKind": "concept", "cardId": "k1", "before": {"aliases": []}, "after": {"aliases": ["阿砚", "沈大人"]}}
    assert _adopt(client, item, application).status_code == 200
    assert _concept(seeded, "k1")["aliases"] == ["阿砚", "沈大人"]

    assert client.patch("/concepts/k1", json={"aliases": []}).status_code == 200
    assert client.post(f"/change-items/{item['id']}/revert").status_code == 200
    assert _concept(seeded, "k1")["aliases"] == []


def test_set_aliases_refuses_the_same_list(seeded: Path) -> None:
    _refused(_card(seeded, action="set_aliases", id="k1", aliases=[]), "别名本来就是这样（没有别名）", "不用提")
    client = TestClient(create_app(seeded))
    assert client.patch("/concepts/k1", json={"aliases": ["阿砚"]}).status_code == 200
    _refused(_card(seeded, action="set_aliases", id="k1", aliases=["阿砚", " 阿砚"]), "（阿砚）")
    _refused(_card(seeded, action="set_aliases", id="k1", aliases=None), "要给 aliases")
    assert list_items(seeded) == []


def test_relation_set_aliases_adopt_and_undo_and_only_takes_relations(seeded: Path) -> None:
    _refused(_relation(seeded, action="set_aliases", id="k1", aliases=["阿砚"]), "只改关系卡")
    item = _relation(seeded, action="set_aliases", id="rel1", aliases=["旧案牵连"])["item"]
    assert (item["kind"], item["target"], item["payload"]) == ("card.fields", {"kind": "relation", "id": "rel1"}, {"aliases": ["旧案牵连"]})
    client = TestClient(create_app(seeded))
    assert client.patch("/relations/rel1", json={"aliases": ["旧案牵连"]}).status_code == 200
    application = {"kind": "cardFields", "cardKind": "relation", "cardId": "rel1", "before": {"aliases": []}, "after": {"aliases": ["旧案牵连"]}}
    assert _adopt(client, item, application).status_code == 200
    assert _rel(seeded, "rel1")["aliases"] == ["旧案牵连"]
    assert client.patch("/relations/rel1", json={"aliases": []}).status_code == 200
    assert client.post(f"/change-items/{item['id']}/revert").status_code == 200
    assert _rel(seeded, "rel1")["aliases"] == []


# ---------------------------------------------------------------------------
# 关系卡两端、方向
# ---------------------------------------------------------------------------
def test_set_ends_adopt_and_undo(seeded: Path) -> None:
    before = _rel(seeded, "rel1")
    assert (before["aId"], before["bId"]) == ("k1", "k5")
    item = _relation(seeded, action="set_ends", id="rel1", a_id="k3", b_id="k5")["item"]
    assert (item["kind"], item["target"], item["payload"]) == ("card.fields", {"kind": "relation", "id": "rel1"}, {"aId": "k3", "bId": "k5"})
    assert (item["base"]["aId"], item["base"]["bId"], item["base"]["directed"]) == ("k1", "k5", before["directed"])

    client = TestClient(create_app(seeded))
    assert client.patch("/relations/rel1", json={"aId": "k3", "bId": "k5"}).status_code == 200
    application = {"kind": "cardFields", "cardKind": "relation", "cardId": "rel1",
                   "before": {"aId": "k1", "bId": "k5"}, "after": {"aId": "k3", "bId": "k5"}}
    assert _adopt(client, item, application).status_code == 200
    assert (_rel(seeded, "rel1")["aId"], _rel(seeded, "rel1")["bId"]) == ("k3", "k5")

    assert client.patch("/relations/rel1", json={"aId": "k1", "bId": "k5"}).status_code == 200
    assert client.post(f"/change-items/{item['id']}/revert").status_code == 200
    assert (_rel(seeded, "rel1")["aId"], _rel(seeded, "rel1")["bId"]) == ("k1", "k5")


def test_set_ends_checks_both_ends_exist(seeded: Path) -> None:
    # 变异点：不查两端存不存在，这一条记进了清单。
    _refused(_relation(seeded, action="set_ends", id="rel1", a_id="k9", b_id="k5"), "查不到概念卡 k9")
    _refused(_relation(seeded, action="set_ends", id="rel1", a_id="k1", b_id="k404"), "查不到概念卡 k404")
    _refused(_relation(seeded, action="set_ends", id="rel1", a_id="k5", b_id="k5"), "不能是同一张")
    _refused(_relation(seeded, action="set_ends", id="rel1", a_id="k1", b_id="k5"), "本来就是「沈砚」和「程录事」", "不用提")
    _refused(_relation(seeded, action="set_ends", id="rel1", a_id="k1", b_id=None), "要给 a_id、b_id")
    _refused(_relation(seeded, action="set_ends", id="k1", a_id="k1", b_id="k2"), "查不到关系卡 k1")
    assert list_items(seeded) == []


def test_set_ends_to_a_card_still_waiting_to_be_adopted_says_so(seeded: Path) -> None:
    new_card = _card(seeded, action="add", title="T新人")["item"]
    new_id = new_card["payload"]["id"]
    _refused(_relation(seeded, action="set_ends", id="rel1", a_id=new_id, b_id="k5"), "还没采纳的新卡「T新人」", "采纳之后")
    assert [item["kind"] for item in list_items(seeded)] == ["card.add"]


def test_set_directed_with_the_start_on_the_b_end_swaps_the_ends_and_undo_puts_them_back(seeded: Path) -> None:
    # 样书里 rel1 是有方向的：沈砚（k1）→ 程录事（k5）。起点给 k5 = 反过来。
    now = _rel(seeded, "rel1")
    assert (now["directed"], now["aId"], now["bId"]) == (True, "k1", "k5")
    item = _relation(seeded, action="set_directed", id="rel1", directed=True, a_id="k5")["item"]
    assert (item["kind"], item["payload"]) == ("card.fields", {"directed": True, "aId": "k5", "bId": "k1"})

    client = TestClient(create_app(seeded))
    assert client.patch("/relations/rel1", json={"directed": True, "aId": "k5", "bId": "k1"}).status_code == 200
    application = {"kind": "cardFields", "cardKind": "relation", "cardId": "rel1",
                   "before": {"directed": True, "aId": "k1", "bId": "k5"}, "after": {"directed": True, "aId": "k5", "bId": "k1"}}
    assert _adopt(client, item, application).status_code == 200
    now = _rel(seeded, "rel1")
    assert (now["directed"], now["aId"], now["bId"]) == (True, "k5", "k1")

    assert client.patch("/relations/rel1", json={"directed": True, "aId": "k1", "bId": "k5"}).status_code == 200
    assert client.post(f"/change-items/{item['id']}/revert").status_code == 200
    now = _rel(seeded, "rel1")
    assert (now["directed"], now["aId"], now["bId"]) == (True, "k1", "k5")


def test_set_directed_without_a_start_keeps_the_ends(seeded: Path) -> None:
    item = _relation(seeded, action="set_directed", id="rel1", directed=False)["item"]
    assert item["payload"] == {"directed": False}
    client = TestClient(create_app(seeded))
    assert client.patch("/relations/rel1", json={"directed": False}).status_code == 200
    application = {"kind": "cardFields", "cardKind": "relation", "cardId": "rel1", "before": {"directed": True}, "after": {"directed": False}}
    assert _adopt(client, item, application).status_code == 200
    assert _rel(seeded, "rel1")["directed"] is False


def test_set_directed_refuses_what_changes_nothing(seeded: Path) -> None:
    _refused(_relation(seeded, action="set_directed", id="rel1", directed=True), "本来就是从「沈砚」指向「程录事」", "不用提")
    _refused(_relation(seeded, action="set_directed", id="rel1", directed=True, a_id="k1"), "本来就是从「沈砚」指向「程录事」")
    _refused(_relation(seeded, action="set_directed", id="rel1", directed=False, a_id="k1"), "不用给 a_id")
    _refused(_relation(seeded, action="set_directed", id="rel1", directed=True, a_id="k3"), "现在的一端")
    _refused(_relation(seeded, action="set_directed", id="rel1", directed=None), "要给 directed")
    client = TestClient(create_app(seeded))
    assert client.patch("/relations/rel1", json={"directed": False}).status_code == 200
    _refused(_relation(seeded, action="set_directed", id="rel1", directed=False), "本来就是没有方向")
    assert list_items(seeded) == []


def test_record_shapes_for_the_new_cells_are_checked(seeded: Path) -> None:
    """`cardFields` 的新格照形状核：别名是字符串数组、方向是真假值；概念卡没有两端 / 方向，关系卡没有名字；两端总一起带。"""
    client = TestClient(create_app(seeded))
    aliases = _card(seeded, action="set_aliases", id="k1", aliases=["阿砚"])["item"]
    ends = _relation(seeded, action="set_ends", id="rel1", a_id="k3", b_id="k5")["item"]
    bad = [
        (aliases, {"kind": "cardFields", "cardKind": "concept", "cardId": "k1", "before": {"aliases": ""}, "after": {"aliases": "阿砚"}}),
        (aliases, {"kind": "cardFields", "cardKind": "concept", "cardId": "k1", "before": {"aliases": []}, "after": {"aliases": [1]}}),
        (ends, {"kind": "cardFields", "cardKind": "relation", "cardId": "rel1", "before": {"aId": "k1"}, "after": {"aId": "k3"}}),
        (ends, {"kind": "cardFields", "cardKind": "concept", "cardId": "rel1", "before": {"aId": "k1", "bId": "k5"}, "after": {"aId": "k3", "bId": "k5"}}),
        (ends, {"kind": "cardFields", "cardKind": "relation", "cardId": "rel1", "before": {"title": "a"}, "after": {"title": "b"}}),
    ]
    for item, application in bad:
        assert _adopt(client, item, application).status_code == 422, application


# ---------------------------------------------------------------------------
# 删概念卡
# ---------------------------------------------------------------------------
def _dress_k1(package: Path) -> None:
    """给沈砚（k1）造全一套：别名、一个时间点上的描述版本、在场区间、两个时间点的字段值（「人物」分类上加一个任意值字段）。"""
    client = TestClient(create_app(package))
    assert client.patch("/concepts/k1", json={"aliases": ["阿砚"]}).status_code == 200
    write_card_text(package, "concept", "k1", time_point_id="t2", text="沈砚到了第二个时间点。")
    set_card_existence(package, "concept", "k1", {"existsFrom": "t1"})
    people = next(row for row in load_work(package)["cardCategories"] if row["kind"] == "concept" and row["name"] == "人物")
    update_category(package, str(people["id"]), {"fields": [*people["fields"], {"id": IDENTITY, "name": "身份", "type": "text", "options": []}]})
    write_card_field_values(package, "concept", "k1", time_point_id=None, values={IDENTITY: "捕快"})
    write_card_field_values(package, "concept", "k1", time_point_id="t2", values={IDENTITY: "捕头"})


def test_remove_concept_says_what_goes_with_it_and_undo_puts_everything_back(seeded: Path) -> None:
    _dress_k1(seeded)
    work = load_work(seeded)
    k1 = _concept(seeded, "k1")
    linked = sorted(row["id"] for row in work["relations"] if "k1" in (row["aId"], row["bId"]))
    assert linked == ["rel1", "rel2"]
    mentions = concept_mentions(work, k1)
    assert mentions > 0

    proposed = _card(seeded, action="remove", id="k1")
    item = proposed["item"]
    assert (item["kind"], item["target"], item["payload"]) == ("card.remove", {"kind": "concept", "id": "k1"}, {})
    base = item["base"]
    assert (base["exists"], base["title"], base["type"], base["mentions"]) == (True, "沈砚", k1["type"], mentions)
    assert sorted(one["id"] for one in base["relations"]) == linked
    assert {(one["aTitle"], one["bTitle"]) for one in base["relations"]} == {("沈砚", "程录事"), ("沈砚", "巡夜司")}
    assert "连带删掉 2 张关系卡" in proposed["message"] and "「沈砚 — 程录事" in proposed["message"]
    assert f"正文里还有 {mentions} 处出场" in proposed["message"] and "照实告诉作者" in proposed["message"]

    before = _rows(seeded)
    client = TestClient(create_app(seeded))
    deleted = client.delete("/concepts/k1", params={"tombstone": 1})
    assert deleted.status_code == 200
    body = deleted.json()
    assert sorted(body["deleted"]) == ["k1", *linked] and body["tombstoneId"]
    application = {"kind": "conceptRemove", "targetId": "k1", "tombstoneId": body["tombstoneId"]}
    assert _adopt(client, item, application).status_code == 200
    gone = load_work(seeded)
    assert "k1" not in {row["id"] for row in gone["concepts"]}
    assert not {row["id"] for row in gone["relations"]} & set(linked)

    restored = client.post(f"/change-items/{item['id']}/restore-removed")
    assert restored.status_code == 200, restored.text
    rows = restored.json()["restored"]
    assert [row["id"] for row in rows["concepts"]] == ["k1"]
    assert sorted(row["id"] for row in rows["relations"]) == linked
    assert client.post(f"/change-items/{item['id']}/revert").status_code == 200
    # 变异点：撤回不放回关系卡（或别的哪一样），这里逐行对不上。卡、连带的关系卡、描述版本、字段值、分类一样不少。
    assert _rows(seeded) == before


def test_restore_after_the_other_end_is_gone_is_refused_and_writes_nothing(seeded: Path) -> None:
    item = _card(seeded, action="remove", id="k1")["item"]
    client = TestClient(create_app(seeded))
    tombstone = client.delete("/concepts/k1", params={"tombstone": 1}).json()["tombstoneId"]
    assert _adopt(client, item, {"kind": "conceptRemove", "targetId": "k1", "tombstoneId": tombstone}).status_code == 200
    # rel2 的另一端巡夜司（k2）后来被作者删了：放不回去，整套都不放。
    assert client.delete("/concepts/k2").status_code == 200
    after_delete = _rows(seeded)
    refused = client.post(f"/change-items/{item['id']}/restore-removed")
    assert refused.status_code == 409 and refused.json()["error"] == "already_modified"
    assert _rows(seeded) == after_delete


def test_remove_concept_records_are_bound_to_the_proposal(seeded: Path) -> None:
    item = _card(seeded, action="remove", id="k3")["item"]
    client = TestClient(create_app(seeded))
    other = client.delete("/concepts/k4", params={"tombstone": 1}).json()["tombstoneId"]
    # 墓碑是 k4 的、删的不是提议那一张：拒。
    assert _adopt(client, item, {"kind": "conceptRemove", "targetId": "k4", "tombstoneId": other}).status_code == 422
    relation = _relation(seeded, thread="other", action="remove", id="rel1")["item"]
    rel_tomb = client.delete("/relations/rel1", params={"tombstone": 1}).json()["tombstoneId"]
    # 删关系卡的记录交给删概念卡那一条、删概念卡的记录交给删关系卡那一条：都拒。
    assert _adopt(client, item, {"kind": "relationRemove", "targetId": "rel1", "tombstoneId": rel_tomb}).status_code == 422
    k3_tomb = client.delete("/concepts/k3", params={"tombstone": 1}).json()["tombstoneId"]
    assert _adopt(client, relation, {"kind": "conceptRemove", "targetId": "k3", "tombstoneId": k3_tomb}).status_code == 422
    assert _adopt(client, item, {"kind": "conceptRemove", "targetId": "k3", "tombstoneId": k3_tomb}).status_code == 200


def test_remove_only_takes_concepts(seeded: Path) -> None:
    _refused(_card(seeded, action="remove", id="rel1"), "删关系卡用 propose_relation 的 remove")
    _refused(_card(seeded, action="remove", id="k404"), "查不到")
    assert list_items(seeded) == []


def test_the_removed_card_keeps_its_name_in_the_next_round(seeded: Path) -> None:
    """采纳了书里就没有这张卡了：下一轮回顾之前的提议时，名字用提议那一刻记下的。"""
    item = _card(seeded, action="remove", id="k3")["item"]
    client = TestClient(create_app(seeded))
    tombstone = client.delete("/concepts/k3", params={"tombstone": 1}).json()["tombstoneId"]
    assert _adopt(client, item, {"kind": "conceptRemove", "targetId": "k3", "tombstoneId": tombstone}).status_code == 200
    adopted = next(row for row in list_items(seeded) if row["id"] == item["id"])
    assert agent_module._proposal_target_name(load_work(seeded), adopted) == "青绫纸"


def test_mentions_count_matches_what_read_card_reports(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    assert client.patch("/concepts/k1", json={"aliases": ["砚"]}).status_code == 200
    work = load_work(seeded)
    ctx = _ctx(seeded, "mentions")
    ctx.deps.work = work
    appearances = agent_module._read_appearances_result(ctx, "k1", "origin")
    # 比 `total`（一共几处）：~~`len(hits)`~~——单子 order-be-tool-caps 起 hits 一页最多 30 处。样例书上不到 30 处，这一页就是全部。
    assert concept_mentions(work, _concept(seeded, "k1")) == appearances["total"] == len(appearances["hits"]) > 0


# ---------------------------------------------------------------------------
# 附带：在场区间改完和现在一样就拒（CONTROL 10-15）
# ---------------------------------------------------------------------------
def test_set_existence_that_changes_nothing_is_refused_and_not_stored(seeded: Path) -> None:
    card = _concept(seeded, "k1")
    assert (card["existsFrom"], card["existsUntil"]) == (None, None)
    # 变异点：拿掉这道拦，这两条都记进了清单。
    _refused(_card(seeded, action="set_existence", id="k1", at="origin", exists_from="origin", exists_until="forever"),
             "这张卡本来就是这样（一开始就在、一直都在）", "不用提")
    _refused(_card(seeded, action="set_existence", id="k1", at="origin", exists_from="origin", exists_until="unchanged"), "本来就是这样")
    _refused(_card(seeded, action="set_existence", id="k1", at="origin", exists_from="unchanged", exists_until="unchanged"), "至少要改一端")
    assert list_items(seeded) == []


def test_set_existence_names_the_time_points_when_refusing(seeded: Path) -> None:
    set_card_existence(seeded, "concept", "k1", {"existsFrom": "t1", "existsUntil": "t3"})
    titles = {row["id"]: row["title"] for row in load_work(seeded)["timeNodes"]}
    _refused(_card(seeded, action="set_existence", id="k1", at="origin", exists_from="t1", exists_until="t3"),
             f"登场「{titles['t1']}」、退场「{titles['t3']}」")
    assert list_items(seeded) == []


def test_set_existence_changing_one_end_is_still_taken(seeded: Path) -> None:
    item = _card(seeded, action="set_existence", id="k1", at="origin", exists_from="t1", exists_until="unchanged")["item"]
    assert (item["kind"], item["payload"]) == ("card.existence", {"exists_from": "t1"})
