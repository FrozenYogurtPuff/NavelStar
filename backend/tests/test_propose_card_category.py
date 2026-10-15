"""AI 能提议增删改设定卡的分类：新建、改名、挪动、删除（只对没卡在用的），改描述、正文模板、字段表（作者 10-14：「现在工具能增删改查
分类卡的分类包括模板吗，不能的话加对应工具」）。

同故事线那一套：提议只记进清单；采纳是前端的——照采纳记录调 `/card-categories`（新建带提议铸的 id），再 PATCH 采纳记录，这里逐格核；
撤回也是前端先写回（改字段表清掉的值照时间点写回 `/cards/{kind}/{id}/field-values`），再 POST revert。这里照前端那几步走 HTTP。
"""
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

from fastapi.testclient import TestClient

from backend import agent as agent_module
from backend.app import create_app
from backend.card_categories import update_category
from backend.cards import write_card_field_values
from backend.change_set import list_items
from backend.storage import load_work, open_package

IDENTITY = "01M4CAT0000000000000000001"
CAMP = "01M4CAT0000000000000000002"
NORTH = "01M4CAT0000000000000000003"
SOUTH = "01M4CAT0000000000000000004"


def _ctx(package: Path, thread: str) -> Any:
    deps = agent_module.AgentDeps(
        work=load_work(package), now_time_id=None, focus={}, package=str(package), thread_id=thread, round_id=thread,
    )
    return cast(Any, SimpleNamespace(deps=deps))


def _propose(package: Path, thread: str = "categories", **arguments: Any) -> dict[str, Any]:
    agent_module._agent = None
    tool = agent_module._get_agent()._function_toolset.tools["propose_card_category"]
    ctx = _ctx(package, thread)
    filled = {"kind": None, "id": None, "name": None, "after_id": None, "rationale": "r",
              "description": None, "template": None, "fields": None, **arguments}
    result = tool.function(ctx, **filled)
    assert ctx.deps.tool_calls[-1]["name"] == "propose_card_category"
    return cast(dict[str, Any], result)


def _categories(package: Path, kind: str = "concept") -> list[dict[str, Any]]:
    return sorted((row for row in load_work(package)["cardCategories"] if row["kind"] == kind), key=lambda row: row["position"])


def _named(package: Path, name: str) -> dict[str, Any]:
    return next(row for row in _categories(package) if row["name"] == name)


def _adopt(client: TestClient, item: dict[str, Any], application: dict[str, Any]) -> Any:
    return client.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": application})


def _values(package: Path) -> list[tuple[str, str, str, str, str]]:
    with open_package(package) as conn:
        return sorted(
            (str(row["card_kind"]), str(row["card_id"]), str(row["field_id"]), str(row["time_point_id"]), str(row["value_json"]))
            for row in conn.execute("SELECT card_kind, card_id, field_id, time_point_id, value_json FROM card_field_value")
        )


def _order(client: TestClient, kind: str, ids: list[str]) -> None:
    assert client.put("/card-categories/order", json={"kind": kind, "ids": ids}).status_code == 200


def test_list_card_categories_gives_each_category_its_id(seeded: Path) -> None:
    listed = agent_module.list_card_categories(load_work(seeded))
    assert [(row["id"], row["name"]) for row in listed["concept"]["categories"]] == [(row["id"], row["name"]) for row in _categories(seeded)]


def test_add_with_template_and_fields_then_new_cards_take_the_template_then_undo(seeded: Path) -> None:
    people = _named(seeded, "人物")
    result = _propose(
        seeded, action="add", kind="concept", name="门派", after_id=people["id"], description="江湖上的门派",
        template="开山祖师：\n镇派绝学：", fields=[agent_module.TemplateFieldArg(name="立派年份", type="text")],
    )
    item = result["item"]
    new_id = item["payload"]["id"]
    assert (item["kind"], item["target"]) == ("card_category.add", {"card_kind": "concept", "after_id": people["id"]})
    [field] = item["payload"]["fields"]
    assert item["payload"] == {"id": new_id, "name": "门派", "description": "江湖上的门派", "template": "开山祖师：\n镇派绝学：", "fields": [field]}
    assert (field["name"], field["type"]) == ("立派年份", "text")
    assert item["base"] == {"siblings": [row["id"] for row in _categories(seeded)]}
    assert new_id in result["message"]

    # 采纳：照提议铸的 id 建、排到「人物」后面，再 PATCH 采纳记录。
    client = TestClient(create_app(seeded))
    created = client.post("/card-categories", json={
        "kind": "concept", "name": "门派", "template": "开山祖师：\n镇派绝学：", "description": "江湖上的门派", "fields": [field], "id": new_id,
    })
    assert created.status_code == 200, created.text
    assert created.json()["id"] == new_id
    ids = [row["id"] for row in _categories(seeded) if row["id"] != new_id]
    _order(client, "concept", [*ids[: ids.index(people["id"]) + 1], new_id, *ids[ids.index(people["id"]) + 1:]])
    application = {"kind": "cardCategoryAdd", "categoryId": new_id, "cardKind": "concept", "afterId": people["id"], "name": "门派"}
    adopted = _adopt(client, item, application)
    assert adopted.status_code == 200, adopted.text
    names = [row["name"] for row in _categories(seeded)]
    assert names[names.index("人物") + 1] == "门派"
    assert _named(seeded, "门派")["template"] == "开山祖师：\n镇派绝学："

    # 带了模板以后新建这一类卡：正文照模板填（AI 提一张「门派」的卡、没写正文，记进清单的正文就是模板）。
    card = agent_module._get_agent()._function_toolset.tools["propose_card"].function(
        _ctx(seeded, "card"), action="add", title="青城派", card_type="门派", rationale="r",
    )
    assert card["item"]["payload"]["description"] == "开山祖师：\n镇派绝学："

    # 撤回：删掉它，提议回到待处理。
    assert client.delete(f"/card-categories/{new_id}").status_code == 200
    assert client.post(f"/change-items/{item['id']}/revert").json()["status"] == "pending"
    assert "门派" not in [row["name"] for row in _categories(seeded)]


def test_rename_renames_the_cards_and_undo_renames_them_back(seeded: Path) -> None:
    people = _named(seeded, "人物")
    holders = sorted(card["id"] for card in load_work(seeded)["concepts"] if card["type"] == "人物")
    item = _propose(seeded, action="rename", id=people["id"], name="角色")["item"]
    assert (item["kind"], item["target"], item["payload"]) == ("card_category.rename", {"id": people["id"], "card_kind": "concept"}, {"name": "角色"})
    assert item["base"] == {"exists": True, "name": "人物", "cards": len(holders)}

    client = TestClient(create_app(seeded))
    assert client.patch(f"/card-categories/{people['id']}", json={"name": "角色"}).status_code == 200
    application = {"kind": "cardCategoryRename", "categoryId": people["id"], "before": {"name": "人物"}, "after": {"name": "角色"}}
    assert _adopt(client, item, application).status_code == 200
    # 变异点：改名不改卡，这里卡上还是「人物」。
    assert sorted(card["id"] for card in load_work(seeded)["concepts"] if card["type"] == "角色") == holders

    assert client.patch(f"/card-categories/{people['id']}", json={"name": "人物"}).status_code == 200
    assert client.post(f"/change-items/{item['id']}/revert").status_code == 200
    assert sorted(card["id"] for card in load_work(seeded)["concepts"] if card["type"] == "人物") == holders
    assert _named(seeded, "人物")["id"] == people["id"]


def test_move_then_undo(seeded: Path) -> None:
    before = [row["id"] for row in _categories(seeded)]
    first, second = before[0], before[1]
    item = _propose(seeded, action="move", id=first, after_id=second)["item"]
    assert (item["kind"], item["payload"]) == ("card_category.move", {"after_id": second})
    assert item["base"] == {"siblings": before, "name": _categories(seeded)[0]["name"]}

    client = TestClient(create_app(seeded))
    after = [second, first, *before[2:]]
    _order(client, "concept", after)
    application = {"kind": "cardCategoryMove", "categoryId": first, "before": {"siblings": before}, "after": {"siblings": after}}
    assert _adopt(client, item, application).status_code == 200
    assert [row["id"] for row in _categories(seeded)] == after
    _order(client, "concept", before)
    assert client.post(f"/change-items/{item['id']}/revert").status_code == 200
    assert [row["id"] for row in _categories(seeded)] == before


def test_remove_is_refused_while_a_card_uses_the_category(seeded: Path) -> None:
    faction = _named(seeded, "势力")
    refused = _propose(seeded, action="remove", id=faction["id"])
    # 变异点：不查有没有卡在用，这一条记进了清单。
    assert refused["error"] == "invalid_target"
    assert "还有 1 张卡在用「势力」" in refused["message"] and "set_type" in refused["message"]
    assert list_items(seeded) == []


def test_remove_an_unused_category_and_undo_rebuilds_it_with_the_same_id_in_place(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    created = client.post("/card-categories", json={"kind": "concept", "name": "空分类", "template": "空模板", "description": "没卡"})
    empty_id = created.json()["id"]
    people = _named(seeded, "人物")
    ids = [row["id"] for row in _categories(seeded) if row["id"] != empty_id]
    _order(client, "concept", [people["id"], empty_id, *[one for one in ids if one != people["id"]]])
    position = _named(seeded, "空分类")["position"]

    item = _propose(seeded, action="remove", id=empty_id)["item"]
    assert (item["kind"], item["target"], item["payload"]) == ("card_category.remove", {"id": empty_id, "card_kind": "concept"}, {})
    assert item["base"] == {"exists": True, "name": "空分类", "description": "没卡", "template": "空模板", "fields": [], "position": position}
    order_before = [row["id"] for row in _categories(seeded)]

    assert client.delete(f"/card-categories/{empty_id}").status_code == 200
    application = {"kind": "cardCategoryRemove", "categoryId": empty_id, "cardKind": "concept", "name": "空分类",
                   "description": "没卡", "template": "空模板", "fields": [], "position": position}
    assert _adopt(client, item, application).status_code == 200
    assert "空分类" not in [row["name"] for row in _categories(seeded)]

    # 撤回：照原 id、原样建回来，再放回原位。
    rebuilt = client.post("/card-categories", json={"kind": "concept", "name": "空分类", "template": "空模板", "description": "没卡", "fields": [], "id": empty_id})
    assert rebuilt.status_code == 200 and rebuilt.json()["id"] == empty_id
    _order(client, "concept", order_before)
    assert client.post(f"/change-items/{item['id']}/revert").status_code == 200
    back = _named(seeded, "空分类")
    assert (back["id"], back["position"], back["template"], back["description"]) == (empty_id, position, "空模板", "没卡")


def test_undo_remove_after_the_cards_moved_away_keeps_their_values(seeded: Path) -> None:
    """最常见的走法：AI 先用 set_type 把卡挪走（卡上这个分类的字段值照旧留着、不显示），再删分类，作者再撤回——照原 id、原字段建回来
    不许被「字段 id 已经有值」挡掉（那些值就是它自己的），卡换回来值还在（前端子代理报的那一处，10-15）。"""
    client = TestClient(create_app(seeded))
    created = client.post("/card-categories", json={
        "kind": "concept", "name": "门派", "template": "", "fields": [{"id": IDENTITY, "name": "身份", "type": "text", "options": []}],
    })
    sect = created.json()["id"]
    assert client.patch("/concepts/k3", json={"type": "门派"}).status_code == 200
    write_card_field_values(seeded, "concept", "k3", time_point_id=None, values={IDENTITY: "掌门"})
    assert client.patch("/concepts/k3", json={"type": "物件"}).status_code == 200
    item = _propose(seeded, action="remove", id=sect)["item"]
    base = item["base"]
    assert client.delete(f"/card-categories/{sect}").status_code == 200
    application = {"kind": "cardCategoryRemove", "categoryId": sect, "cardKind": "concept", "name": "门派", "description": "",
                   "template": "", "fields": base["fields"], "position": base["position"]}
    assert _adopt(client, item, application).status_code == 200

    # 变异点：照原 id 建回来照旧查「字段 id 已经有值」，这里 422。
    rebuilt = client.post("/card-categories", json={"kind": "concept", "name": "门派", "template": "", "fields": base["fields"], "id": sect})
    assert rebuilt.status_code == 200, rebuilt.text
    assert client.post(f"/change-items/{item['id']}/revert").status_code == 200
    assert client.patch("/concepts/k3", json={"type": "门派"}).status_code == 200
    k3 = next(card for card in load_work(seeded)["concepts"] if card["id"] == "k3")
    assert k3["fieldValues"][IDENTITY] == {"": "掌门"}
    # 别的分类在用这几个字段 id：照旧拒（放过的只是「卡上留着它自己的值」）。
    clash = client.post("/card-categories", json={"kind": "concept", "name": "宗门", "template": "",
                                                 "fields": base["fields"], "id": "01M4CAT00000000000000000ZZ"})
    assert clash.status_code == 422


def _people_with_fields(package: Path) -> dict[str, Any]:
    """「人物」先有两格字段（任意值「身份」、单选「阵营」北衙 / 南市），k1 在最初那一份和 t1 各填了身份、k5 填了阵营北衙。"""
    people = _named(package, "人物")
    update_category(package, people["id"], {"fields": [
        {"id": IDENTITY, "name": "身份", "type": "text", "options": []},
        {"id": CAMP, "name": "阵营", "type": "single", "options": [{"id": NORTH, "label": "北衙"}, {"id": SOUTH, "label": "南市"}]},
    ]})
    write_card_field_values(package, "concept", "k1", time_point_id=None, values={IDENTITY: "捕快"})
    write_card_field_values(package, "concept", "k1", time_point_id="t1", values={IDENTITY: "捕头"})
    write_card_field_values(package, "concept", "k5", time_point_id=None, values={CAMP: NORTH})
    return _named(package, "人物")


def test_set_fields_clears_dropped_values_and_undo_writes_them_back(seeded: Path) -> None:
    people = _people_with_fields(seeded)
    old_fields = people["fields"]
    values_before = _values(seeded)

    # 删掉「身份」、阵营只留「南市」：k1 两个时间点的身份、k5 的阵营北衙都要清掉。
    result = _propose(seeded, action="set_fields", id=people["id"], fields=[
        agent_module.TemplateFieldArg(name="阵营", type="single", options=["南市"]),
    ])
    item = result["item"]
    new_fields = item["payload"]["fields"]
    assert item["kind"] == "card_category.settings" and set(item["payload"]) == {"fields"}
    # 同名同类型的字段、同样文字的选项原样沿用 id：阵营还是 CAMP，南市还是 SOUTH。
    assert [(field["id"], [option["id"] for option in field["options"]]) for field in new_fields] == [(CAMP, [SOUTH])]
    impact = item["base"]["impact"]
    assert impact["cards"] == 2
    assert {field["id"] for field in impact["fields"]} == {IDENTITY}
    assert [(option["fieldId"], option["optionId"]) for option in impact["options"]] == [(CAMP, NORTH)]
    assert "采纳后会清掉 2 张卡上的值" in result["message"]

    client = TestClient(create_app(seeded))
    # 前端采纳之前从作品里抄下要清掉的值（每张卡、每个时间点），再带 dropValues 写。
    dropped: list[dict[str, Any]] = [
        {"cardKind": "concept", "cardId": "k1", "fieldId": IDENTITY, "timePointId": None, "value": "捕快"},
        {"cardKind": "concept", "cardId": "k1", "fieldId": IDENTITY, "timePointId": "t1", "value": "捕头"},
        {"cardKind": "concept", "cardId": "k5", "fieldId": CAMP, "timePointId": None, "value": NORTH},
    ]
    assert client.patch(f"/card-categories/{people['id']}", json={"fields": new_fields, "dropValues": True}).status_code == 200
    application = {"kind": "cardCategorySettings", "categoryId": people["id"], "before": {"fields": old_fields},
                   "after": {"fields": new_fields}, "droppedValues": dropped}
    adopted = _adopt(client, item, application)
    assert adopted.status_code == 200, adopted.text
    assert _values(seeded) == []

    # 撤回：先把字段表写回，再照时间点把清掉的值写回去。
    assert client.patch(f"/card-categories/{people['id']}", json={"fields": old_fields}).status_code == 200
    for one in dropped:
        put = client.put(f"/cards/{one['cardKind']}/{one['cardId']}/field-values",
                         json={"timePointId": one["timePointId"], "values": {one["fieldId"]: one["value"]}})
        assert put.status_code == 200, put.text
    assert client.post(f"/change-items/{item['id']}/revert").status_code == 200
    assert _values(seeded) == values_before


def test_set_template_and_set_description_adopt_and_undo(seeded: Path) -> None:
    people = _named(seeded, "人物")
    client = TestClient(create_app(seeded))
    for action, key, value in (("set_template", "template", "出身：\n性格："), ("set_description", "description", "书里有名有姓的人")):
        item = _propose(seeded, thread=action, action=action, id=people["id"], **{key: value})["item"]
        assert (item["kind"], item["payload"]) == ("card_category.settings", {key: value})
        assert item["base"]["exists"] is True and item["base"][key] == people[key]
        assert client.patch(f"/card-categories/{people['id']}", json={key: value}).status_code == 200
        application = {"kind": "cardCategorySettings", "categoryId": people["id"], "before": {key: people[key]},
                       "after": {key: value}, "droppedValues": []}
        assert _adopt(client, item, application).status_code == 200
        assert _named(seeded, "人物")[key] == value
        assert client.patch(f"/card-categories/{people['id']}", json={key: people[key]}).status_code == 200
        assert client.post(f"/change-items/{item['id']}/revert").status_code == 200
        assert _named(seeded, "人物")[key] == people[key]


def test_every_cell_of_the_record_is_checked_against_the_proposal(seeded: Path) -> None:
    people = _named(seeded, "人物")
    client = TestClient(create_app(seeded))
    settings = _propose(seeded, action="set_description", id=people["id"], description="新描述")["item"]
    good = {"kind": "cardCategorySettings", "categoryId": people["id"], "before": {"description": ""},
            "after": {"description": "新描述"}, "droppedValues": []}
    for bad in (
        {**good, "after": {"description": "别的描述"}},
        {**good, "categoryId": _named(seeded, "势力")["id"]},
        {**good, "droppedValues": [{"cardKind": "concept", "cardId": "k1", "fieldId": IDENTITY, "timePointId": None, "value": "x"}]},
        {**good, "before": {"template": ""}, "after": {"template": ""}},
    ):
        assert _adopt(client, settings, bad).status_code == 422
    add = _propose(seeded, thread="add", action="add", kind="concept", name="门派")["item"]
    add_good = {"kind": "cardCategoryAdd", "categoryId": add["payload"]["id"], "cardKind": "concept", "afterId": None, "name": "门派"}
    for bad in ({**add_good, "categoryId": "别的"}, {**add_good, "name": "宗门"}, {**add_good, "cardKind": "relation"}, {**add_good, "afterId": people["id"]}):
        assert _adopt(client, add, bad).status_code == 422
    # 分类没了：改它的设置的记录收不下。
    created = client.post("/card-categories", json={"kind": "concept", "name": "临时"}).json()["id"]
    gone = _propose(seeded, thread="gone", action="set_template", id=created, template="模板")["item"]
    assert client.delete(f"/card-categories/{created}").status_code == 200
    refused = _adopt(client, gone, {"kind": "cardCategorySettings", "categoryId": created, "before": {"template": ""},
                                    "after": {"template": "模板"}, "droppedValues": []})
    assert (refused.status_code, refused.json()["error"]) == (422, "card_category_missing")


def test_bad_arguments_say_what_is_wrong(seeded: Path) -> None:
    people = _named(seeded, "人物")
    cases = [
        ({"action": "add", "name": "门派"}, "要给 kind"),
        ({"action": "add", "kind": "concept", "name": "人物"}, "已经有「人物」"),
        ({"action": "rename", "id": people["id"], "name": "人物"}, "没有变化"),
        ({"action": "rename", "id": people["id"], "name": "势力"}, "已经有「势力」"),
        ({"action": "move", "id": people["id"], "after_id": people["id"]}, "不能排在自己后面"),
        ({"action": "set_template", "id": people["id"]}, "要给 template"),
        ({"action": "set_fields", "id": people["id"]}, "要给 fields"),
        ({"action": "set_fields", "id": people["id"], "fields": []}, "没有变化"),
        ({"action": "rename", "id": "不存在", "name": "x"}, "找不到这个分类"),
        ({"action": "rename", "name": "x"}, "都要给 id"),
        ({"action": "rename", "id": people["id"], "name": "x", "kind": "relation"}, "kind 不用给"),
    ]
    for arguments, words in cases:
        result = _propose(seeded, thread=f"bad-{len(words)}", **arguments)
        assert result.get("error") == "invalid_target", (arguments, result)
        assert words in result["message"], (arguments, result["message"])
    assert list_items(seeded) == []


def test_next_round_hears_the_category_by_name(seeded: Path) -> None:
    people = _named(seeded, "人物")
    _propose(seeded, thread="names", action="add", kind="concept", name="门派")
    _propose(seeded, thread="names", action="set_template", id=people["id"], template="出身：")
    text = agent_module._proposal_outcomes(load_work(seeded), str(seeded), "names")
    assert text is not None
    assert "card_category.add｜分类「门派」｜还在待定" in text
    assert "card_category.settings｜分类「人物」｜还在待定" in text
