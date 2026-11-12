"""历史记录像 Time Machine 的第二步（单 31 ② ③；order-be-history-tm 第二步，合同 `contracts/history-item.json`）：只拿回这一样、按样东西查。

都走真路由（样例书：k1 是「沈砚」）。
"""
from __future__ import annotations

import json
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend import history_item
from backend.app import create_app


def u(n: int) -> str:
    return f"01ARZ3NDEKTSV4RRFFQ69J{n:04d}"


def _ok(response: Any) -> Any:
    assert response.status_code == 200, (response.status_code, response.text[:400])
    return response.json()


@pytest.fixture
def client(seeded: Path) -> TestClient:
    return TestClient(create_app(seeded))


def _work(client: TestClient) -> dict[str, Any]:
    work = _ok(client.get("/work"))
    work.pop("revision", None)
    return dict(work)


def _version(client: TestClient, label: str = "早上那一份") -> str:
    return str(_ok(client.post("/history", json={"label": label, "source": "manual"}))["id"])


def _entry(client: TestClient, version: str, kind: str, item_id: str) -> dict[str, Any]:
    """这一样现在 → 那一份（同预览的 detail）：`unchanged` 就是拿回来了。"""
    return dict(_ok(client.get("/history/compare/entry", params={"from": "current", "to": version, "kind": kind, "id": item_id})))


def _preview(client: TestClient, version: str, kind: str, item_id: str) -> dict[str, Any]:
    return dict(_ok(client.get(f"/history/{version}/take-back", params={"kind": kind, "id": item_id})))


def _take_back(client: TestClient, version: str, kind: str, item_id: str, also: list[dict[str, str]] | None = None) -> Any:
    return client.post(f"/history/{version}/take-back", json={"kind": kind, "id": item_id, **({"also": also} if also is not None else {})})


def _text(client: TestClient, chapter_id: str) -> str:
    return str(next(one for one in _work(client)["chapters"] if one["id"] == chapter_id)["text"])


# —— ② 每一类挑一条代表：还在的换回、删了的放回 ——

def _rewrite_c3(client: TestClient) -> None:
    _ok(client.put("/chapters/c3/text", json={"text": "新加的开头一段。\n\n" + _text(client, "c3")}))
    _ok(client.patch("/chapters/c3", json={"title": "青绫纸（改）"}))


def _category(client: TestClient) -> None:
    people = next(one for one in _ok(client.get("/card-categories"))["cardCategories"] if one["name"] == "人物")
    _ok(client.patch(f"/card-categories/{people['id']}", json={"description": "改过的说明"}))


Step = Callable[[TestClient], Any]
CASES: list[tuple[str, str, str, Step | None, Step]] = [
    ("work", "work", "replace", None, lambda c: _ok(c.patch("/work", json={"title": "巡夜录（改）"}))),
    ("chapter", "c3", "replace", None, _rewrite_c3),
    ("chapter", "c5", "putBack", None, lambda c: _ok(c.delete("/chapters/c5"))),
    ("volume", "v2", "putBack", None, lambda c: _ok(c.delete("/volumes/v2?merge=1"))),
    ("chapterOutline", "c2", "putBack", lambda c: _ok(c.put("/chapters/c2/outline", json={"text": "这一章写名册"})),
     lambda c: _ok(c.put("/chapters/c2/outline", json={"text": ""}))),
    ("beat", "b5", "replace", None, lambda c: _ok(c.patch("/beats/b5", json={"title": "改过的信"}))),
    ("beat", "b2", "putBack", None, lambda c: _ok(c.delete("/beats/b2"))),
    ("storyLine", "l2", "putBack", None, lambda c: _ok(c.delete("/story-lines/l2"))),
    ("planNode", "n6", "replace", None, lambda c: _ok(c.patch("/plan-nodes/n6", json={"title": "当众揭穿（改）"}))),
    ("timeNode", "t2", "putBack", None, lambda c: _ok(c.delete("/time-nodes/t2"))),
    ("concept", "k3", "replace", None, lambda c: _ok(c.patch("/concepts/k3", json={"title": "青绫笺", "aliases": ["笺"]}))),
    ("relation", "rel1", "putBack", None, lambda c: _ok(c.delete("/relations/rel1"))),
    ("cardCategory", "concept:人物", "replace", None, _category),
    ("material", "m1", "replace", None, lambda c: _ok(c.patch("/materials/m1", json={"title": "改过的摘录"}))),
    ("material", "m2", "putBack", None, lambda c: _ok(c.delete("/materials/m2"))),
    ("note", u(1), "replace", lambda c: _ok(c.post("/notes", json={"id": u(1), "body": "青绫纸的来历\n第二行"})),
     lambda c: _ok(c.patch(f"/notes/{u(1)}", json={"body": "改过的笔记"}))),
    ("noteFolder", u(2), "putBack", lambda c: _ok(c.post("/note-folders", json={"id": u(2), "title": "人物小传"})),
     lambda c: _ok(c.delete(f"/note-folders/{u(2)}"))),
    ("writingRule", u(3), "putBack", lambda c: _ok(c.post("/writing-rules", json={"id": u(3), "text": "对话里不用书面语"})),
     lambda c: _ok(c.delete(f"/writing-rules/{u(3)}"))),
]


@pytest.mark.parametrize(("kind", "item_id", "action", "prepare", "change"),
                         [pytest.param(*case, id=f"{case[0]}-{case[2]}") for case in CASES])
def test_each_kind_comes_back_from_that_version_on_its_own(client: TestClient, kind: str, item_id: str, action: str,
                                                           prepare: Step | None, change: Step) -> None:
    """判据（②）：每一类挑一条代表，还在的换回、删了的放回——拿回以后这一条和那一份里一样（同一个比法），先存了一份「还原前」。"""
    if prepare is not None:
        prepare(client)
    version = _version(client)
    change(client)
    assert _entry(client, version, kind, item_id)["change"] != "unchanged"
    preview = _preview(client, version, kind, item_id)
    assert (preview["action"], preview["canTakeBack"], preview["why"], preview["needs"]) == (action, True, None, [])
    assert preview["detail"]["change"] == _entry(client, version, kind, item_id)["change"]
    done = _ok(_take_back(client, version, kind, item_id))
    assert done["restored"] == [{"kind": kind, "id": item_id}]
    assert _entry(client, version, kind, item_id)["change"] == "unchanged"
    saved = {one["id"]: one["source"] for one in _ok(client.get("/history"))}
    assert saved[done["beforeRestoreId"]] == "before-restore"


def test_probe_a_a_chapter_deleted_today_comes_back_and_todays_edit_stays(client: TestClient) -> None:
    """探针 A：从早上那一份「只拿回」c5（现在已经删了）→ 回来（字、节拍都在），今天 c1 那一笔还在。
    样书里 c5 是空章、一个节拍都没有，原样比是空对空：存早上那一份之前先给它写两段、在第二段挂一个节拍（变异点：放回一章不带节拍）。"""
    _ok(client.put("/chapters/c5/text", json={"text": "第一段。\n第二段在这里。"}))
    _ok(client.post("/chapters/c5/beats", json={"id": u(51), "position": 0, "title": "第二段那一拍", "range": {"start": 5, "end": 12}}))
    morning = _version(client, "早上那一份")
    c5 = next(one for one in _work(client)["chapters"] if one["id"] == "c5")
    assert (c5["text"], [(beat["id"], beat["range"]) for beat in c5["beats"]]) == ("第一段。\n第二段在这里。", [(u(51), {"start": 5, "end": 12})])
    today = _text(client, "c1") + "今天加的一句。"
    _ok(client.put("/chapters/c1/text", json={"text": today}))
    _ok(client.delete("/chapters/c5"))
    assert (_preview(client, morning, "chapter", "c5")["action"], _preview(client, morning, "chapter", "c5")["needs"]) == ("putBack", [])
    _ok(_take_back(client, morning, "chapter", "c5"))
    back = next(one for one in _work(client)["chapters"] if one["id"] == "c5")
    assert (back["title"], back["text"], back["beats"]) == (c5["title"], c5["text"], c5["beats"])
    assert _text(client, "c1") == today


# —— 牵连 ——

def test_a_relation_whose_card_is_gone_needs_the_card_ticked(client: TestClient) -> None:
    """判据（②）：有牵连的不勾时说清、勾了一起回——关系卡的一头（巡夜司）后来删了（它是「势力」里最后一张卡，分类跟着没了）：只拿关系卡
    → 409 needs_more 说清、书一个字不动；牵连的牵连（那张卡的分类）也列出来；勾上 → 三样一起回、都和那一份一样。变异点：牵连不查就放回。"""
    version = _version(client)
    _ok(client.delete("/concepts/k2"))
    assert "rel2" not in {one["id"] for one in _work(client)["relations"]}
    needs = [{"kind": "concept", "id": "k2", "name": "巡夜司", "why": "关系卡一端的设定卡", "available": True},
             {"kind": "cardCategory", "id": "concept:势力", "name": "势力", "why": "所属的分类", "available": True}]
    preview = _preview(client, version, "relation", "rel2")
    assert (preview["action"], preview["needs"], preview["canTakeBack"]) == ("putBack", needs, True)
    before, saved = _work(client), len(_ok(client.get("/history")))
    refused = _take_back(client, version, "relation", "rel2")
    assert refused.status_code == 409 and refused.json()["error"] == "needs_more" and refused.json()["needs"] == needs
    assert "关系卡一端的设定卡「巡夜司」、所属的分类「势力」" in refused.json()["detail"]
    partly = _take_back(client, version, "relation", "rel2", [{"kind": "concept", "id": "k2"}])
    assert (partly.status_code, partly.json()["error"]) == (409, "needs_more") and "「巡夜司」" not in partly.json()["detail"]
    assert (_work(client), len(_ok(client.get("/history")))) == (before, saved)
    done = _ok(_take_back(client, version, "relation", "rel2", [{"kind": str(one["kind"]), "id": str(one["id"])} for one in needs]))
    assert done["restored"] == [{"kind": "relation", "id": "rel2"}, {"kind": "cardCategory", "id": "concept:势力"}, {"kind": "concept", "id": "k2"}]
    for kind, item_id in (("relation", "rel2"), ("concept", "k2"), ("cardCategory", "concept:势力")):
        assert _entry(client, version, kind, item_id)["change"] == "unchanged", kind


def test_what_cannot_be_taken_back_says_why(client: TestClient) -> None:
    """那一份里还没有的（那之后新加的）、和现在一样的：预览说清、拿回 409 cannot_take_back，书不动。"""
    version = _version(client)
    _ok(client.post("/writing-rules", json={"id": u(9), "text": "新加的守则"}))
    added = _preview(client, version, "writingRule", u(9))
    assert (added["action"], added["canTakeBack"], added["why"]) == ("none", False, history_item.NOT_IN_VERSION)
    same = _preview(client, version, "concept", "k3")
    assert (same["action"], same["canTakeBack"], same["why"]) == ("none", False, history_item.UNCHANGED)
    before = _work(client)
    for kind, item_id in (("writingRule", u(9)), ("concept", "k3")):
        refused = _take_back(client, version, kind, item_id)
        assert (refused.status_code, refused.json()["error"]) == (409, "cannot_take_back")
    assert _work(client) == before
    assert client.get(f"/history/{version}/take-back", params={"kind": "concept", "id": "nope"}).status_code == 404
    assert _take_back(client, "no-such-version", "concept", "k3").status_code == 404


# —— 一个事务、能退回去 ——

def test_the_take_back_itself_can_be_undone_from_history(client: TestClient) -> None:
    """判据（②）：做完多一份「还原前」、从它能退回去（整本还原到那一份 → 回到拿回之前）。变异点：拿回前不存「还原前」。"""
    version = _version(client)
    _ok(client.patch("/concepts/k3", json={"title": "青绫笺"}))
    before = _work(client)
    done = _ok(_take_back(client, version, "concept", "k3"))
    assert _work(client) != before
    _ok(client.post(f"/history/{done['beforeRestoreId']}/restore"))
    assert _work(client) == before


def test_a_failure_halfway_leaves_the_book_as_it_was(client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    """判据（②）：一个事务里做完——写到一半出错（注入：写关系卡那一步抛），先写下的那张卡也不留，书一个字不动。变异点：不在一个事务里。"""
    version = _version(client)
    _ok(client.delete("/concepts/k2"))
    before = _work(client)
    real = history_item._write

    def failing(conn: Any, key: tuple[str, str], raw: Any, unplaced: list[str]) -> None:
        if key[0] == "relation":
            raise RuntimeError("注入：写到一半")
        real(conn, key, raw, unplaced)

    monkeypatch.setattr(history_item, "_write", failing)
    with pytest.raises(RuntimeError, match="注入"):
        _take_back(client, version, "relation", "rel2", [{"kind": "concept", "id": "k2"}, {"kind": "cardCategory", "id": "concept:势力"}])
    assert _work(client) == before


# —— ③ 按样东西查 ——

def test_shen_yan_in_each_version_and_taking_one_version_back(client: TestClient) -> None:
    """判据（③）：沈砚在各份里的样子列得出、各份的说明对（在不在、叫什么、相比更早那一份改了哪几格）；从其中一份「只拿回这一版」。"""
    first = _version(client, "第一份")
    _ok(client.patch("/concepts/k1", json={"aliases": ["沈大人"]}))
    second = _version(client, "第二份")
    _ok(client.patch("/concepts/k1", json={"title": "沈砚之"}))
    history = _ok(client.get("/history/item", params={"kind": "concept", "id": "k1"}))
    assert (history["kind"], history["id"], history["name"]) == ("concept", "k1", "沈砚之")
    assert (history["current"]["presence"], history["current"]["name"], history["current"]["change"]) == ("present", "沈砚之", "changed")
    assert history["current"]["fields"] == ["title"]
    ids = [one["versionId"] for one in history["versions"]]
    assert ids.index(second) < ids.index(first)
    rows = {one["versionId"]: one for one in history["versions"]}
    assert (rows[second]["presence"], rows[second]["name"], rows[second]["change"], rows[second]["fields"]) == (
        "present", "沈砚", "changed", ["aliases"])
    assert (rows[first]["presence"], rows[first]["name"], rows[first]["readable"]) == ("present", "沈砚", True)
    assert rows[first]["label"] == "第一份" and rows[first]["source"] == "manual"
    _ok(_take_back(client, first, "concept", "k1"))
    assert _entry(client, first, "concept", "k1")["change"] == "unchanged"
    _ok(client.delete("/concepts/k5"))
    gone = _ok(client.get("/history/item", params={"kind": "concept", "id": "k5"}))
    assert (gone["name"], gone["current"]["presence"], gone["current"]["change"]) == ("程录事", "absent", "deleted")
    assert client.get("/history/item", params={"kind": "concept", "id": "nope"}).status_code == 404


def _contract() -> dict[str, Any]:
    return dict(json.loads((Path(__file__).parents[2] / "contracts" / "history-item.json").read_text(encoding="utf-8")))


def test_the_routes_match_the_contract(client: TestClient) -> None:
    contract = _contract()
    spec = client.get("/openapi.json").json()
    schemas = spec["components"]["schemas"]
    take_back = contract["takeBack"]
    assert set(schemas["HistoryTakeBackPreview"]["properties"]) == set(take_back["preview"]["response"])
    assert set(schemas["HistoryTakeBackPreview"]["properties"]["action"]["enum"]) == set(take_back["preview"]["action"])
    assert set(schemas["HistoryTakeBackNeed"]["properties"]) == set(take_back["preview"]["needs"])
    assert set(schemas["HistoryTakeBackResponse"]["properties"]) == set(take_back["do"]["response"])
    assert set(schemas["HistoryTakeBackRequest"]["properties"]) == set(take_back["do"]["body"])
    assert set(schemas["HistoryItemHistory"]["properties"]) == set(contract["item"]["response"])
    assert set(schemas["HistoryItemCurrent"]["properties"]) == set(contract["item"]["current"])
    assert set(schemas["HistoryItemVersion"]["properties"]) == set(contract["item"]["version"])
    for path, method in ((take_back["preview"]["path"], "get"), (take_back["do"]["path"], "post"), (contract["item"]["path"], "get")):
        assert method in spec["paths"][path], (path, method)
    compare = {one["name"] for one in spec["paths"]["/history/compare"]["get"]["parameters"]}
    assert set(contract["compareFilters"]["query"]) <= compare
    kinds = set(spec["components"]["schemas"]["HistoryChange"]["properties"]["kind"]["enum"])
    assert set(take_back["preview"]["needsByKind"]) - {"others"} <= kinds
    others = set(take_back["preview"]["needsByKind"]["others"].split("：")[0].split())
    assert others | (set(take_back["preview"]["needsByKind"]) - {"others"}) == kinds


def test_the_comparison_can_be_searched_by_name_and_narrowed_to_one_kind_of_change(client: TestClient) -> None:
    """判据（③）：比对按名字搜（「沈砚」）、只看「删掉的」、按类筛；筛了以后旁边的数照旧是整份的。"""
    version = _ok(client.post("/history", json={"label": "动笔前", "source": "manual"}))["id"]
    _ok(client.patch("/concepts/k1", json={"aliases": ["沈大人"]}))
    material = _ok(client.get("/work"))["materials"][0]["id"]
    _ok(client.delete(f"/materials/{material}"))
    _ok(client.patch("/concepts/k2", json={"aliases": ["夜司"]}))
    every = _ok(client.get("/history/compare", params={"from": version, "to": "current"}))
    assert len(every["changes"]) >= 3
    found = _ok(client.get("/history/compare", params={"from": version, "to": "current", "q": "沈砚"}))
    assert [(one["kind"], one["id"], one["change"]) for one in found["changes"]] == [("concept", "k1", "changed")]
    assert (found["counts"], found["plus"], found["minus"]) == (every["counts"], every["plus"], every["minus"])
    deleted = _ok(client.get("/history/compare", params={"from": version, "to": "current", "change": "deleted"}))
    assert [(one["kind"], one["id"]) for one in deleted["changes"]] == [("material", material)]
    concepts = _ok(client.get("/history/compare", params=[("from", version), ("to", "current"), ("kind", "concept"), ("change", "changed")]))
    assert {one["id"] for one in concepts["changes"]} == {"k1", "k2"}
    assert _ok(client.get("/history/compare", params={"from": version, "to": "current", "q": "  "}))["changes"] == every["changes"]
