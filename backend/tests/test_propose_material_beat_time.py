"""AI 能提议给参考资料改标题、挪、删，给节拍改标题、颜色、接着写，在时间轴上新建分组、解散分组（H 单，作者 10-15：「建议做的全做」）。

~~propose_material 只有 add / edit（只改正文、使用提示），propose_beat 改不了标题、颜色、接着写，propose_time_point 建不了分组、解散不了分组~~。
现在三个工具各加了 action，照卷、笔记那几个：只记进变更清单；作者点「应用」时前端照作者界面那几条路写（`PUT /materials/order`、
`DELETE /materials/{id}`、`PATCH /beats/{id}`、`POST /time-nodes`、`POST /time-nodes/{id}/dissolve` …），再把采纳记录 PATCH 上来，这里
逐格核；撤回 = 前端照记录写回去（解散分组的撤回走新接口 `POST /time-nodes/{id}/regroup`）、再 `POST /change-items/{id}/revert`。下面每个
动作走一遍「提 → 照作者那条路写 → 采纳 → 写回去 → 撤回」，每一步对一次书里的样子。

判据里的刀（共用规矩「每张单子至少三把」，单子点了前三把）：
- 删资料撤回不放回：`test_remove_a_material_then_undo_puts_it_back_in_place` 红；
- 解散分组撤回不还原原来的层级：`test_dissolve_a_folder_then_undo_restores_the_hierarchy[*]` 红；
- 节拍改色写进了别的节拍：`test_every_field_of_the_undo_record_is_checked[beatFields]` 红在 another beat 那一句；
- 另加：regroup 前提不满足照写（`test_regroup_refuses_when_the_timeline_moved_on[*]` 红）、接着写开给不是最后一个有范围的节拍
  （`test_refusals_say_what_is_wrong[set_tail_following 不是最后一个有范围的]` 红）。
"""
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient

from backend import agent as agent_module
from backend.app import create_app
from backend.change_set import get_item, list_items
from backend.storage import load_work

# 样例书：参考资料 m1、m2（不是 ULID）；c1 的节拍 b1（有范围、不接着写）、b2（没范围、接着写）；c3 的 b4、b5、b6（都有范围，b6 是最后一个、
# 接着写）。时间轴：最上层 sf1（里面 t0）、sf2（里面 t1、t2、sf3，sf3 里面 t3、t4、t5）、sf4（空的）。
MATERIAL = "01JH00000000000000000000M1"  # 夹具里加的一份，排在 m1、m2 中间：删了撤回要回到第二个
MATERIAL_ROW = {"id": MATERIAL, "title": "城门规矩", "useWhen": "写到城门时", "body": "三更闭门，五更开门。"}
MISSING = "01JH00000000000000000000Z9"


@pytest.fixture
def book(seeded: Path) -> Path:
    # 先排在最后、再整串排成 m1、它、m2：夹具不靠「建在第几格」那一道（删资料撤回放回原位靠的正是它，刀要红在那一条上，不红在夹具上）。
    client = TestClient(create_app(seeded))
    assert client.post("/materials", json={**MATERIAL_ROW, "position": 2}).status_code == 200
    assert client.put("/materials/order", json={"materialIds": ["m1", MATERIAL, "m2"]}).status_code == 200
    assert [material["id"] for material in _materials(seeded)] == ["m1", MATERIAL, "m2"]
    return seeded


def _ctx(package: Path, thread: str) -> Any:
    deps = agent_module.AgentDeps(
        work=load_work(package), now_time_id=None, focus={}, package=str(package),
        thread_id=thread, round_id=thread,
    )
    return cast(Any, SimpleNamespace(deps=deps))


_EMPTY: dict[str, dict[str, Any]] = {
    "propose_material": {"id": None, "title": None, "body": None, "use_when": None, "after_id": None},
    "propose_beat": {"id": None, "chapter_id": None, "after_id": None, "title": None, "range_text": None, "color": None, "tail_following": None},
    "propose_time_point": {"id": None, "parent_id": None, "after_id": None, "title": None, "description": None},
}


def _propose(package: Path, tool_name: str, thread: str = "h", **arguments: Any) -> dict[str, Any]:
    """打注册的那一个工具（不打底下的函数）。"""
    agent_module._agent = None
    tool = agent_module._get_agent()._function_toolset.tools[tool_name]
    ctx = _ctx(package, thread)
    result = tool.function(ctx, **{**_EMPTY[tool_name], "rationale": "r", **arguments})
    assert ctx.deps.tool_calls[-1]["name"] == tool_name
    return cast(dict[str, Any], result)


def _adopt(client: TestClient, item: dict[str, Any], application: dict[str, Any]) -> Any:
    return client.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": application})


def _revert(client: TestClient, item: dict[str, Any]) -> None:
    response = client.post(f"/change-items/{item['id']}/revert")
    assert response.status_code == 200, response.text
    assert response.json()["status"] == "pending"


def _status(package: Path, item: dict[str, Any]) -> str:
    stored = get_item(package, item["id"])
    assert stored is not None
    return str(stored["status"])


def _materials(package: Path) -> list[dict[str, Any]]:
    return [dict(material) for material in load_work(package)["materials"]]


def _beats(package: Path) -> dict[str, dict[str, Any]]:
    """全书每个节拍（连同在哪一章）：改一格只许动那一个节拍的那一格。"""
    return {
        str(beat["id"]): {**beat, "chapterId": chapter["id"]}
        for chapter in load_work(package)["chapters"] for beat in chapter.get("beats", [])
    }


def _timeline(package: Path) -> list[tuple[Any, ...]]:
    """整条时间轴：每个节点的上级、位置、种类、名字、说明。层级和先后都在里面。"""
    return sorted(
        (node["id"], node["parentId"], node["position"], node["kind"], node["title"], node["description"])
        for node in load_work(package)["timeNodes"]
    )


def _layer(package: Path, parent_id: str | None) -> list[str]:
    nodes = [node for node in load_work(package)["timeNodes"] if node["parentId"] == parent_id]
    return [node["id"] for node in sorted(nodes, key=lambda node: (node["position"], node["id"]))]


# ---------------------------------------------------------------------------
# 每个动作：提 → 采 → 撤
# ---------------------------------------------------------------------------


def test_edit_a_material_title_then_undo(book: Path) -> None:
    before = _materials(book)
    item = _propose(book, "propose_material", action="edit", id="m1", title="  巡夜职掌（节选）  ")["item"]
    current = {"title": "唐代巡夜职掌摘录", "body": before[0]["body"], "useWhen": before[0]["useWhen"]}
    assert (item["kind"], item["target"], item["payload"], item["base"]) == (
        "material.edit", {"materialId": "m1", "fields": ["title"]},
        {"materialId": "m1", "before": current, "after": {"title": "巡夜职掌（节选）"}},
        {"materialId": "m1", "before": current},
    )
    assert _materials(book) == before, "提议只记进清单，不写进作品"

    client = TestClient(create_app(book))
    assert client.patch("/materials/m1", json={"title": "巡夜职掌（节选）"}).status_code == 200
    application = {"kind": "materialEdit", "materialId": "m1", "before": {"title": "唐代巡夜职掌摘录"}, "after": {"title": "巡夜职掌（节选）"}}
    assert _adopt(client, item, application).status_code == 200
    assert _materials(book)[0]["title"] == "巡夜职掌（节选）"

    assert client.patch("/materials/m1", json={"title": "唐代巡夜职掌摘录"}).status_code == 200
    _revert(client, item)
    assert _materials(book) == before


def test_edit_a_material_title_and_body_together(book: Path) -> None:
    item = _propose(book, "propose_material", action="edit", id=MATERIAL, title="城门旧规", body="二更闭门。")["item"]
    assert item["payload"]["after"] == {"title": "城门旧规", "body": "二更闭门。"}
    assert item["target"]["fields"] == ["body", "title"]


def test_move_a_material_then_undo(book: Path) -> None:
    before = _materials(book)
    item = _propose(book, "propose_material", action="move", id="m2")["item"]
    order = ["m1", MATERIAL, "m2"]
    assert (item["kind"], item["target"], item["payload"], item["base"]) == (
        "material.move", {"materialId": "m2"}, {"materialId": "m2", "afterId": None}, {"exists": True, "siblings": order},
    )

    client = TestClient(create_app(book))
    moved = ["m2", "m1", MATERIAL]
    assert client.put("/materials/order", json={"materialIds": moved}).status_code == 200
    application = {"kind": "materialMove", "materialId": "m2", "before": {"siblings": order}, "after": {"siblings": moved}}
    assert _adopt(client, item, application).status_code == 200
    assert [material["id"] for material in _materials(book)] == moved

    assert client.put("/materials/order", json={"materialIds": order}).status_code == 200
    _revert(client, item)
    assert _materials(book) == before


def test_move_a_material_after_another(book: Path) -> None:
    item = _propose(book, "propose_material", action="move", id="m1", after_id="m2")["item"]
    assert item["payload"] == {"materialId": "m1", "afterId": "m2"}


def test_remove_a_material_then_undo_puts_it_back_in_place(book: Path) -> None:
    before = _materials(book)
    item = _propose(book, "propose_material", action="remove", id=MATERIAL)["item"]
    assert (item["kind"], item["target"], item["payload"]) == ("material.remove", {"materialId": MATERIAL}, {"materialId": MATERIAL})
    assert item["base"] == {"exists": True, "title": "城门规矩", "body": "三更闭门，五更开门。", "useWhen": "写到城门时", "position": 1}

    client = TestClient(create_app(book))
    assert client.delete(f"/materials/{MATERIAL}").status_code == 200
    application = {"kind": "materialRemove", "materialId": MATERIAL, "title": "城门规矩", "body": "三更闭门，五更开门。",
                   "useWhen": "写到城门时", "position": 1}
    assert _adopt(client, item, application).status_code == 200
    assert [material["id"] for material in _materials(book)] == ["m1", "m2"]

    # 撤回：照采纳记录一样不少地建回来——同 id、同标题、同正文、同提示、同位置。
    restored = {key: application[key] for key in ("title", "body", "useWhen", "position")}
    assert client.post("/materials", json={"id": MATERIAL, **restored}).status_code == 200
    _revert(client, item)
    assert _materials(book) == before


@pytest.mark.parametrize(
    ("beat_id", "action", "argument", "cell", "old", "new"),
    [
        pytest.param("b1", "rename", {"title": " 夜试（改） "}, "title", "夜试", "夜试（改）", id="rename"),
        pytest.param("b1", "set_color", {"color": "#d4679a"}, "color", "#5b8def", "#d4679a", id="set_color"),
        # 接着写：c1 只有 b1 有范围，它就是最后一个有范围的；c3 的 b6 是最后一个、现在开着，关掉它不限。
        pytest.param("b1", "set_tail_following", {"tail_following": True}, "tailFollowing", False, True, id="set_tail_following 开"),
        pytest.param("b6", "set_tail_following", {"tail_following": False}, "tailFollowing", True, False, id="set_tail_following 关"),
    ],
)
def test_change_one_cell_of_a_beat_then_undo(
    book: Path, beat_id: str, action: str, argument: dict[str, Any], cell: str, old: Any, new: Any,
) -> None:
    before = _beats(book)
    item = _propose(book, "propose_beat", action=action, id=beat_id, **argument)["item"]
    chapter_id = before[beat_id]["chapterId"]
    assert (item["kind"], item["target"], item["payload"], item["base"]) == (
        "beat.fields", {"beatId": beat_id}, {"beatId": beat_id, "before": {cell: old}, "after": {cell: new}},
        {"chapterId": chapter_id, "before": {cell: old}},
    )
    assert _beats(book) == before

    client = TestClient(create_app(book))
    assert client.patch(f"/beats/{beat_id}", json={cell: new}).status_code == 200
    application = {"kind": "beatFields", "beatId": beat_id, "before": {cell: old}, "after": {cell: new}}
    assert _adopt(client, item, application).status_code == 200
    after = _beats(book)
    assert after[beat_id] == {**before[beat_id], cell: new}
    assert {key: value for key, value in after.items() if key != beat_id} == {
        key: value for key, value in before.items() if key != beat_id
    }, "只动这一个节拍的这一格"

    assert client.patch(f"/beats/{beat_id}", json={cell: old}).status_code == 200
    _revert(client, item)
    assert _beats(book) == before


def test_add_a_folder_then_undo(book: Path) -> None:
    before = _timeline(book)
    item = _propose(book, "propose_time_point", action="add_folder", title="  旁支  ", parent_id="sf2", after_id="t1", description="另一条线上的事")["item"]
    folder_id = item["payload"]["folderId"]
    assert (item["kind"], item["target"], item["payload"], item["base"]) == (
        "time.folder.add", {"parentId": "sf2", "afterId": "t1"},
        {"folderId": folder_id, "parentId": "sf2", "afterId": "t1", "title": "旁支", "description": "另一条线上的事"},
        {"exists": False, "folderId": folder_id, "siblings": ["t1", "t2", "sf3"]},
    )
    assert _timeline(book) == before

    client = TestClient(create_app(book))
    created = client.post("/time-nodes", json={
        "id": folder_id, "parentId": "sf2", "position": 1, "kind": "folder", "title": "旁支", "description": "另一条线上的事",
    })
    assert created.status_code == 200, created.text
    application = {"kind": "timeFolderAdd", "folderId": folder_id, "parentId": "sf2", "afterId": "t1", "title": "旁支",
                   "description": "另一条线上的事"}
    assert _adopt(client, item, application).status_code == 200, "采纳记录逐格对得上提议"
    assert _layer(book, "sf2") == ["t1", folder_id, "t2", "sf3"]

    assert client.delete(f"/time-nodes/{folder_id}").status_code == 200
    _revert(client, item)
    assert _timeline(book) == before


def test_add_a_folder_at_the_top_without_a_description(book: Path) -> None:
    item = _propose(book, "propose_time_point", action="add_folder", title="卷三")["item"]
    assert (item["target"], item["payload"]["description"], item["base"]["siblings"]) == (
        {"parentId": None, "afterId": None}, "", ["sf1", "sf2", "sf4"],
    )


@pytest.mark.parametrize(
    ("folder_id", "parent_id", "position", "children"),
    [
        # 最上层的 sf2：里面有时间点，也有一个带着三个时间点的分组 sf3——解散只拿掉 sf2，sf3 连同里面的原样接出来。
        pytest.param("sf2", None, 1, ["t1", "t2", "sf3"], id="最上层、里面套着分组"),
        # 套在 sf2 里的 sf3：接到 sf2 里 t2 后面。
        pytest.param("sf3", "sf2", 2, ["t3", "t4", "t5"], id="套在分组里"),
    ],
)
def test_dissolve_a_folder_then_undo_restores_the_hierarchy(
    book: Path, folder_id: str, parent_id: str | None, position: int, children: list[str],
) -> None:
    before = _timeline(book)
    folder = next(node for node in load_work(book)["timeNodes"] if node["id"] == folder_id)
    item = _propose(book, "propose_time_point", action="dissolve", id=folder_id)["item"]
    titles = {node["id"]: node["title"] for node in load_work(book)["timeNodes"]}
    assert (item["kind"], item["target"], item["payload"]) == ("time.folder.dissolve", {"folderId": folder_id}, {"folderId": folder_id})
    assert item["base"] == {
        "exists": True, "title": folder["title"], "description": folder["description"], "parentId": parent_id, "position": position,
        "childIds": children, "children": [{"id": child, "title": titles[child]} for child in children],
    }

    client = TestClient(create_app(book))
    layer = _layer(book, parent_id)
    assert client.post(f"/time-nodes/{folder_id}/dissolve").status_code == 200
    application = {"kind": "timeFolderDissolve", "folderId": folder_id, "title": folder["title"], "description": folder["description"],
                   "parentId": parent_id, "position": position, "childIds": children}
    assert _adopt(client, item, application).status_code == 200
    assert _layer(book, parent_id) == [*layer[:position], *children, *layer[position + 1:]]
    assert folder_id not in {row[0] for row in _timeline(book)}

    # 撤回：新接口一个事务放回去，层级、先后和解散之前一模一样（孩子底下的照旧跟着它们）。
    regrouped = client.post(f"/time-nodes/{folder_id}/regroup", json={
        key: application[key] for key in ("parentId", "position", "title", "description", "childIds")
    })
    assert regrouped.status_code == 200, regrouped.text
    _revert(client, item)
    assert _timeline(book) == before


# ---------------------------------------------------------------------------
# 提议那一刻就拒
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("tool", "arguments", "fragment"),
    [
        # 参考资料
        pytest.param("propose_material", {"action": "edit", "id": "m1", "title": "唐代巡夜职掌摘录"}, "一字不差，没有改动", id="edit 没改"),
        pytest.param("propose_material", {"action": "edit", "id": "m1", "title": "   "}, "参考资料标题不能为空", id="edit 标题空白"),
        pytest.param("propose_material", {"action": "edit", "id": "m1"}, "至少要改标题、正文或使用提示", id="edit 什么都没给"),
        pytest.param("propose_material", {"action": "edit", "id": MISSING, "title": "新"}, f"找不到参考资料「{MISSING}」", id="edit 查不到"),
        pytest.param("propose_material", {"action": "move", "id": "m1", "after_id": "m1"}, "不能排在自己后面", id="move 排在自己后面"),
        pytest.param("propose_material", {"action": "move", "id": "m1", "after_id": MISSING}, f"找不到要排在它后面的参考资料「{MISSING}」", id="move after 查不到"),
        pytest.param("propose_material", {"action": "move", "id": "m1"}, "挪完顺序没有变化", id="move 已经在最前"),
        pytest.param("propose_material", {"action": "move", "id": MATERIAL, "after_id": "m1"}, "挪完顺序没有变化", id="move 已经在它后面"),
        pytest.param("propose_material", {"action": "move", "id": MISSING}, f"找不到参考资料「{MISSING}」", id="move 查不到"),
        pytest.param("propose_material", {"action": "move"}, "挪参考资料必须提供 id", id="move 没给 id"),
        pytest.param("propose_material", {"action": "remove", "id": MISSING}, f"找不到参考资料「{MISSING}」", id="remove 查不到"),
        pytest.param("propose_material", {"action": "remove", "id": "m1"}, "是样例书自带的", id="remove 老格式 id"),
        pytest.param("propose_material", {"action": "remove"}, "删参考资料必须提供 id", id="remove 没给 id"),
        # 节拍
        pytest.param("propose_beat", {"action": "rename", "id": "b1", "title": "  "}, "节拍标题不能为空", id="rename 标题空白"),
        pytest.param("propose_beat", {"action": "rename", "id": "b1", "title": "夜试"}, "标题已经是这样了", id="rename 没改"),
        pytest.param("propose_beat", {"action": "rename", "id": "b1"}, "改节拍标题必须提供 title", id="rename 没给 title"),
        pytest.param("propose_beat", {"action": "rename", "title": "新"}, "改节拍标题必须提供 id", id="rename 没给 id"),
        pytest.param("propose_beat", {"action": "rename", "id": MISSING, "title": "新"}, f"找不到节拍「{MISSING}」", id="rename 查不到"),
        pytest.param("propose_beat", {"action": "set_color", "id": "b1", "color": "#12345"}, "颜色格式无效", id="set_color 不是 RRGGBB"),
        pytest.param("propose_beat", {"action": "set_color", "id": "b1", "color": "red"}, "颜色格式无效", id="set_color 颜色名"),
        pytest.param("propose_beat", {"action": "set_color", "id": "b1", "color": "#5B8DEF"}, "已经是这个颜色了", id="set_color 没改（大小写不同）"),
        pytest.param("propose_beat", {"action": "set_color", "id": "b1"}, "改节拍颜色必须提供 color", id="set_color 没给 color"),
        pytest.param("propose_beat", {"action": "set_tail_following", "id": "b4", "tail_following": True},
                     "这一章最后一个有范围的是「南市火光」，不是「雨停」", id="set_tail_following 不是最后一个有范围的"),
        pytest.param("propose_beat", {"action": "set_tail_following", "id": "b6", "tail_following": True}, "已经开着接着写了", id="set_tail_following 没改"),
        pytest.param("propose_beat", {"action": "set_tail_following", "id": "b1"}, "开关接着写必须提供 tail_following", id="set_tail_following 没给"),
        # 分组
        pytest.param("propose_time_point", {"action": "add_folder", "title": "  "}, "分组名字不能为空", id="add_folder 名字空白"),
        pytest.param("propose_time_point", {"action": "add_folder"}, "新建分组必须提供 title", id="add_folder 没给 title"),
        pytest.param("propose_time_point", {"action": "add_folder", "id": "sf9", "title": "新"}, "新建分组不接受 id", id="add_folder 给了 id"),
        pytest.param("propose_time_point", {"action": "add_folder", "title": "新", "parent_id": "t1"}, "是时间点，不是分组", id="add_folder 上级是时间点"),
        pytest.param("propose_time_point", {"action": "add_folder", "title": "新", "parent_id": MISSING}, "时间轴上没有这个分组", id="add_folder 上级查不到"),
        pytest.param("propose_time_point", {"action": "add_folder", "title": "新", "parent_id": "sf2", "after_id": "t3"}, "不在新分组要放的那一层", id="add_folder after 不在这一层"),
        pytest.param("propose_time_point", {"action": "add_folder", "title": "新", "after_id": MISSING}, "时间轴上没有这个时间点或分组", id="add_folder after 查不到"),
        pytest.param("propose_time_point", {"action": "dissolve", "id": "t1"}, "是时间点，不是分组：dissolve 只对分组", id="dissolve 时间点"),
        pytest.param("propose_time_point", {"action": "dissolve", "id": "sf4"}, "空分组用 remove 删掉", id="dissolve 空分组"),
        pytest.param("propose_time_point", {"action": "dissolve", "id": MISSING}, "时间轴上没有这个时间点 / 分组", id="dissolve 查不到"),
        pytest.param("propose_time_point", {"action": "dissolve"}, "解散分组必须提供 id", id="dissolve 没给 id"),
    ],
)
def test_refusals_say_what_is_wrong(book: Path, tool: str, arguments: dict[str, Any], fragment: str) -> None:
    result = _propose(book, tool, **arguments)
    assert result.get("error") == "invalid_target", result
    assert fragment in result["message"], result["message"]
    assert list_items(book) == []


def test_tail_following_needs_a_ranged_beat_in_the_chapter(book: Path) -> None:
    """这一章一个有范围的节拍都没有：说清先定范围。（样例里没有这种章：清掉 c2 唯一那个节拍 b3 的范围。）"""
    client = TestClient(create_app(book))
    assert client.patch("/beats/b3", json={"range": None, "tailFollowing": False}).status_code == 200
    result = _propose(book, "propose_beat", action="set_tail_following", id="b3", tail_following=True)
    assert result.get("error") == "invalid_target"
    assert "这一章还没有定了范围的节拍" in result["message"]


def test_targets_proposed_but_not_adopted_cannot_be_used_yet(book: Path) -> None:
    """改 / 挪 / 删刚提议的新资料、改刚提议的新节拍、把东西放进刚提议的新分组、解散它：说清是清单第几条、先请作者采纳那一条，不做链。"""
    new_material = _propose(book, "propose_material", thread="pending", action="add", title="舆图", body="长安坊市。", use_when="写到坊市时")
    new_material_id = new_material["item"]["payload"]["materialId"]
    for arguments in (
        {"action": "edit", "id": new_material_id, "title": "新舆图"},
        {"action": "move", "id": new_material_id},
        {"action": "remove", "id": new_material_id},
        {"action": "move", "id": "m1", "after_id": new_material_id},
    ):
        result = _propose(book, "propose_material", thread="pending", **arguments)
        assert "清单第 1 条「新增参考资料：舆图」" in result["message"] and "先请作者采纳那一条" in result["message"], (arguments, result)

    new_beat_id = _propose(book, "propose_beat", thread="pending", action="add", chapter_id="c2", title="补一拍")["item"]["payload"]["beatId"]
    result = _propose(book, "propose_beat", thread="pending", action="set_color", id=new_beat_id, color="#d4679a")
    assert "清单第 2 条「新增节拍：补一拍」" in result["message"] and "先请作者采纳那一条" in result["message"], result

    new_folder_id = _propose(book, "propose_time_point", thread="pending", action="add_folder", title="旁支")["item"]["payload"]["folderId"]
    for arguments in (
        {"action": "add_folder", "title": "旁支里的", "parent_id": new_folder_id},
        {"action": "add_folder", "title": "排在旁支后面", "after_id": new_folder_id},
        {"action": "add", "title": "旁支里的时刻", "parent_id": new_folder_id},
        {"action": "move", "id": "t1", "parent_id": new_folder_id},
        {"action": "dissolve", "id": new_folder_id},
        {"action": "remove", "id": new_folder_id},
    ):
        result = _propose(book, "propose_time_point", thread="pending", **arguments)
        assert result.get("error") == "invalid_target", arguments
        assert "清单第 3 条「新建分组：旁支」" in result["message"] and "先请作者采纳那一条" in result["message"], (arguments, result)

    # 新分组也不排在这一轮刚提议的新时间点后面（不做链）。
    new_point_id = _propose(book, "propose_time_point", thread="pending", action="add", title="新时刻")["item"]["payload"]["id"]
    result = _propose(book, "propose_time_point", thread="pending", action="add_folder", title="新分组", after_id=new_point_id)
    assert result.get("error") == "invalid_target" and "「新增时间点：新时刻」" in result["message"], result
    assert [item["kind"] for item in list_items(book)] == ["material.add", "beat.add", "time.folder.add", "time.point.add"]


# ---------------------------------------------------------------------------
# 采纳记录逐格核
# ---------------------------------------------------------------------------


ORDER = ["m1", MATERIAL, "m2"]


def _cases() -> dict[str, tuple[str, dict[str, Any], dict[str, Any], list[tuple[str, dict[str, Any]]]]]:
    """每一类：工具、提议的参数、对的采纳记录、一串错的（各错一格）。对的那一条最后也要过——错的被拒是因为那一格，不是因为别的。"""
    return {
        "materialEdit": (
            "propose_material", {"action": "edit", "id": "m1", "title": "新名", "body": "新正文"},
            {"kind": "materialEdit", "materialId": "m1", "before": {"title": "唐代巡夜职掌摘录", "body": "旧"}, "after": {"title": "新名", "body": "新正文"}},
            [
                ("another material", {"materialId": "m2"}),
                ("after is not the proposal", {"after": {"title": "新名", "body": "别的"}}),
                ("after drops a cell", {"after": {"title": "新名"}, "before": {"title": "唐代巡夜职掌摘录"}}),
                ("before and after differ in keys", {"before": {"title": "唐代巡夜职掌摘录"}}),
                ("an unknown cell", {"before": {"title": "旧", "body": "旧", "position": "0"}, "after": {"title": "新名", "body": "新正文", "position": "0"}}),
                ("blank title", {"after": {"title": " ", "body": "新正文"}}),
            ],
        ),
        "materialMove": (
            "propose_material", {"action": "move", "id": "m2"},
            {"kind": "materialMove", "materialId": "m2", "before": {"siblings": ORDER}, "after": {"siblings": ["m2", "m1", MATERIAL]}},
            [
                ("another material", {"materialId": "m1"}),
                ("after is not moved to the proposal's place", {"after": {"siblings": ["m1", "m2", MATERIAL]}}),
                ("after reorders the others too", {"after": {"siblings": ["m2", MATERIAL, "m1"]}}),
                ("after drops a material", {"after": {"siblings": ["m2", "m1"]}}),
                ("before missing its key", {"before": {}}),
                ("siblings repeat", {"after": {"siblings": ["m2", "m2", "m1"]}}),
            ],
        ),
        "materialRemove": (
            "propose_material", {"action": "remove", "id": MATERIAL},
            {"kind": "materialRemove", "materialId": MATERIAL, "title": "城门规矩", "body": "三更闭门，五更开门。", "useWhen": "写到城门时", "position": 1},
            [
                ("another material", {"materialId": "m2"}),
                ("position negative", {"position": -1}),
                ("position of a wrong type", {"position": "1"}),
                ("body of a wrong type", {"body": None}),
            ],
        ),
        "beatFields": (
            "propose_beat", {"action": "set_color", "id": "b1", "color": "#d4679a"},
            {"kind": "beatFields", "beatId": "b1", "before": {"color": "#5b8def"}, "after": {"color": "#d4679a"}},
            [
                # 刀「节拍改色写进了别的节拍」：记录说写的是 b2，绑定要拒。
                ("another beat", {"beatId": "b2"}),
                ("after is not the proposal", {"after": {"color": "#000000"}}),
                ("after is another cell", {"before": {"title": "夜试"}, "after": {"title": "#d4679a"}}),
                ("two cells", {"before": {"color": "#5b8def", "title": "夜试"}, "after": {"color": "#d4679a", "title": "夜试"}}),
                ("before another cell", {"before": {"title": "夜试"}}),
                ("color not RRGGBB", {"before": {"color": "blue"}}),
            ],
        ),
        "timeFolderAdd": (
            "propose_time_point", {"action": "add_folder", "title": "旁支", "parent_id": "sf2", "after_id": "t1"},
            {"kind": "timeFolderAdd", "parentId": "sf2", "afterId": "t1", "title": "旁支", "description": ""},
            [
                ("title is not the proposal", {"title": "别的"}),
                ("parent is not the proposal", {"parentId": None}),
                ("after is not the proposal", {"afterId": "t2"}),
                ("description is not the proposal", {"description": "多写了一句"}),
                ("folder id missing", {"folderId": ""}),
            ],
        ),
        "timeFolderDissolve": (
            "propose_time_point", {"action": "dissolve", "id": "sf3"},
            {"kind": "timeFolderDissolve", "folderId": "sf3", "title": "青绫案发", "description": "", "parentId": "sf2", "position": 2,
             "childIds": ["t3", "t4", "t5"]},
            [
                ("another folder", {"folderId": "sf2", "parentId": None, "position": 1, "childIds": ["t1", "t2", "sf3"]}),
                ("no children", {"childIds": []}),
                ("children repeat", {"childIds": ["t3", "t3"]}),
                ("child is itself", {"childIds": ["t3", "sf3"]}),
                ("position of a wrong type", {"position": None}),
            ],
        ),
    }


@pytest.mark.parametrize("kind", list(_cases()))
def test_every_field_of_the_undo_record_is_checked(book: Path, kind: str) -> None:
    tool, arguments, good, wrongs = _cases()[kind]
    item = _propose(book, tool, **arguments)["item"]
    if kind == "timeFolderAdd":
        good = {**good, "folderId": item["payload"]["folderId"]}
    other_kind = (
        {"kind": "materialRemove", "materialId": MATERIAL, "title": "城门规矩", "body": "", "useWhen": "", "position": 1}
        if kind != "materialRemove"
        else {"kind": "materialMove", "materialId": MATERIAL, "before": {"siblings": ORDER}, "after": {"siblings": [MATERIAL, "m1", "m2"]}}
    )
    missing_key = next(key for key in good if key != "kind")
    client = TestClient(create_app(book))
    for label, application in [
        *((label, {**good, **change}) for label, change in wrongs),
        ("extra field", {**good, "chapterId": "c1"}),
        ("missing field", {key: value for key, value in good.items() if key != missing_key}),
        ("other kind", other_kind),
    ]:
        response = _adopt(client, item, application)
        assert response.status_code == 422, (label, response.text)
        assert response.json()["error"] == "bad_application", label
        assert _status(book, item) == "pending", label
    adopted = _adopt(client, item, good)
    assert adopted.status_code == 200, adopted.text
    assert _status(book, item) == "adopted"


@pytest.mark.parametrize(
    ("tool", "arguments", "remove", "application", "error"),
    [
        pytest.param(
            "propose_material", {"action": "edit", "id": MATERIAL, "title": "新"}, f"/materials/{MATERIAL}",
            {"kind": "materialEdit", "materialId": MATERIAL, "before": {"title": "城门规矩"}, "after": {"title": "新"}},
            "material_missing", id="改的资料被作者删了",
        ),
        pytest.param(
            "propose_material", {"action": "move", "id": MATERIAL}, f"/materials/{MATERIAL}",
            {"kind": "materialMove", "materialId": MATERIAL, "before": {"siblings": ORDER}, "after": {"siblings": [MATERIAL, "m1", "m2"]}},
            "material_missing", id="挪的资料被作者删了",
        ),
        pytest.param(
            "propose_material", {"action": "move", "id": "m1", "after_id": MATERIAL}, f"/materials/{MATERIAL}",
            {"kind": "materialMove", "materialId": "m1", "before": {"siblings": ORDER}, "after": {"siblings": [MATERIAL, "m1", "m2"]}},
            "material_missing", id="排在它后面的那一份没了",
        ),
        pytest.param(
            "propose_beat", {"action": "rename", "id": "b1", "title": "新"}, "/beats/b1",
            {"kind": "beatFields", "beatId": "b1", "before": {"title": "夜试"}, "after": {"title": "新"}},
            "beat_missing", id="改的节拍被作者删了",
        ),
        pytest.param(
            "propose_time_point", {"action": "add_folder", "title": "旁支", "parent_id": "sf3"}, "/time-nodes/sf3",
            {"kind": "timeFolderAdd", "parentId": "sf3", "afterId": None, "title": "旁支", "description": ""},
            "time_node_missing", id="放进的分组没了",
        ),
        pytest.param(
            "propose_time_point", {"action": "add_folder", "title": "旁支", "parent_id": "sf2", "after_id": "t2"}, "/time-nodes/t2",
            {"kind": "timeFolderAdd", "parentId": "sf2", "afterId": "t2", "title": "旁支", "description": ""},
            "time_node_missing", id="排在它后面的那一个没了",
        ),
        pytest.param(
            "propose_time_point", {"action": "dissolve", "id": "sf3"}, "/time-nodes/t4",
            {"kind": "timeFolderDissolve", "folderId": "sf3", "title": "青绫案发", "description": "", "parentId": "sf2", "position": 2,
             "childIds": ["t3", "t4", "t5"]},
            "time_node_missing", id="解散的分组里的一个没了",
        ),
    ],
)
def test_adopting_when_the_thing_is_gone_is_refused(
    book: Path, tool: str, arguments: dict[str, Any], remove: str, application: dict[str, Any], error: str,
) -> None:
    item = _propose(book, tool, **arguments)["item"]
    if application["kind"] == "timeFolderAdd":
        application = {**application, "folderId": item["payload"]["folderId"]}
    client = TestClient(create_app(book))
    assert client.delete(remove).status_code == 200
    refused = _adopt(client, item, application)
    assert refused.status_code == 422, refused.text
    assert refused.json()["error"] == error
    assert _status(book, item) == "pending"


# ---------------------------------------------------------------------------
# regroup：前提不满足 409，一笔都不写
# ---------------------------------------------------------------------------


REGROUP_SF3 = {"parentId": "sf2", "position": 2, "title": "青绫案发", "description": "", "childIds": ["t3", "t4", "t5"]}


def _dissolved_sf3(book: Path) -> TestClient:
    client = TestClient(create_app(book))
    assert client.post("/time-nodes/sf3/dissolve").status_code == 200
    assert _layer(book, "sf2") == ["t1", "t2", "t3", "t4", "t5"]
    return client


@pytest.mark.parametrize(
    ("change", "setup"),
    [
        pytest.param({}, "id taken", id="那个 id 又有了"),
        pytest.param({"childIds": ["t3", "t5", "t4"]}, None, id="先后和记录不一样"),
        pytest.param({"position": 1}, None, id="不从那一格起"),
        pytest.param({"position": 9}, None, id="位置出了这一层"),
        pytest.param({"parentId": None}, None, id="不在那个上级底下"),
        pytest.param({"parentId": "t1"}, None, id="上级是时间点"),
        pytest.param({"parentId": "sf9"}, None, id="上级不在了"),
        pytest.param({}, "child moved away", id="孩子不连着了"),
    ],
)
def test_regroup_refuses_when_the_timeline_moved_on(book: Path, change: dict[str, Any], setup: str | None) -> None:
    client = _dissolved_sf3(book)
    folder_id = "sf3"
    if setup == "id taken":
        folder_id = "t1"  # 还在时间轴上的 id：放不回去
    if setup == "child moved away":
        assert client.put("/time-nodes/t4/location", json={"parentId": "sf1", "orderedSiblingIds": ["t0", "t4"]}).status_code == 200
    timeline, revision = _timeline(book), load_work(book)["revision"]
    response = client.post(f"/time-nodes/{folder_id}/regroup", json={**REGROUP_SF3, **change})
    assert response.status_code == 409, response.text
    assert response.json()["error"] == "regroup_mismatch"
    assert (_timeline(book), load_work(book)["revision"]) == (timeline, revision), "一笔都不写"


def test_regroup_rejects_a_body_without_children(book: Path) -> None:
    client = _dissolved_sf3(book)
    timeline = _timeline(book)
    response = client.post("/time-nodes/sf3/regroup", json={**REGROUP_SF3, "childIds": []})
    assert response.status_code == 422
    assert _timeline(book) == timeline


# ---------------------------------------------------------------------------
# 下一轮按名字听得到
# ---------------------------------------------------------------------------


def test_next_round_hears_them_by_name(book: Path) -> None:
    _propose(book, "propose_material", thread="names", action="move", id="m2")
    removed = _propose(book, "propose_material", thread="names", action="remove", id=MATERIAL)["item"]
    _propose(book, "propose_beat", thread="names", action="set_color", id="b1", color="#d4679a")
    _propose(book, "propose_time_point", thread="names", action="add_folder", title="旁支")
    _propose(book, "propose_time_point", thread="names", action="dissolve", id="sf3")
    client = TestClient(create_app(book))
    assert client.delete(f"/materials/{MATERIAL}").status_code == 200
    application = {"kind": "materialRemove", "materialId": MATERIAL, "title": "城门规矩", "body": "三更闭门，五更开门。", "useWhen": "写到城门时", "position": 1}
    assert _adopt(client, removed, application).status_code == 200
    text = agent_module._proposal_outcomes(load_work(book), str(book), "names")
    assert text is not None
    for line in (
        "material.move｜青绫与笺纸笔记｜还在待定", "material.remove｜城门规矩｜已采纳", "beat.fields｜夜试｜还在待定",
        "time.folder.add｜旁支｜还在待定", "time.folder.dissolve｜青绫案发｜还在待定",
    ):
        assert line in text, text
