"""时间点的挪动 / 改名 / 删除在提议那一刻就核（单子 fe-tp-validate，接 fe-tp-chain「顺带看到的」第 2、3 条）。

~~照收不误~~：目标不在、parent_id 填时间点、after_id 填别一层的、分组挪进自己里面、挪完没变、改完没变，全都「已记入清单」，作者那边是一张
点不动的卡。规矩同计划节点那一段「提之前就核」：采纳不了的提议不许进清单，每一种错一句模型改得了的话。

另一半：叠加视图里待定的删除，read_timeline 标「待删除」（`pending_removal` + `removal_list_position`，连同分组里面的；CONTROL 10-10
更正定的形状），次序、计数照旧。

提议全走 `agent.dispatch` 真入口（同 `test_pending_time_points.py`）。样例书《巡夜录》的时间轴：
sf1「入司之前」[t0 三年前]、sf2「卷一 · 青绫」[t1 入司夜、t2 名册被点、sf3「青绫案发」[t3 青绫抵司、t4 南市火后、t5 结案前夜]]、
sf4「卷二 · 未名」。
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from backend.change_set import list_items
from backend.storage import create_package, sample_seed

from .test_pending_plan_layers import Call, _ask

WHY = "理一理第一卷的时间"
FOLDER_HINT = "（kind 是 folder 的是分组；这条对话里刚提议、还没采纳的新时间点也查得到，标着待定）"


def _call(action: str, **fields: Any) -> Call:
    return ("call", "propose_time_point", {"action": action, **fields, "rationale": WHY})


def _refused(package: Path, monkeypatch: pytest.MonkeyPatch, action: str, **fields: Any) -> str:
    """提一条，回的是 invalid_target，清单里一条不记；交回那句话。"""
    round_ = _ask(package, monkeypatch, [lambda r: [_call(action, **fields)]])
    result = round_.returns["call"]
    assert result.get("error") == "invalid_target", result
    assert list_items(package) == []
    return str(result["message"])


# ---- 目标不在 ----

@pytest.mark.parametrize("action", ["move", "edit", "remove"])
def test_a_target_not_on_the_timeline_is_refused(seeded: Path, monkeypatch: pytest.MonkeyPatch, action: str) -> None:
    extra = {"move": {"parent_id": "sf2"}, "edit": {"title": "新名字"}, "remove": {}}[action]
    assert _refused(seeded, monkeypatch, action, id="nope", **extra) == "时间轴上没有这个时间点 / 分组：id 填的「nope」，先用 read_timeline 查。"


# ---- move 的落点 ----

def test_move_into_a_point_is_refused(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    assert _refused(seeded, monkeypatch, "move", id="t3", parent_id="t1") == (
        "parent_id 填的「入司夜」是时间点：时间点底下不能再挂时间点，parent_id 要填分组。"
        "要排在它后面，after_id 填 t1，parent_id 填它所在的分组「卷一 · 青绫」（sf2）。"
    )


def test_move_into_a_folder_not_on_the_timeline_is_refused(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    assert _refused(seeded, monkeypatch, "move", id="t3", parent_id="nope") == (
        f"parent_id 填的「nope」：书里的时间轴上没有这个分组，这条对话里也没有提议过它。先用 read_timeline 查{FOLDER_HINT}。"
    )


def test_move_after_one_in_another_layer_is_refused(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    assert _refused(seeded, monkeypatch, "move", id="t3", parent_id="sf2", after_id="t4") == (
        "after_id 填的「南市火后」在分组「青绫案发」里，「青绫抵司」却要挪到分组「卷一 · 青绫」里："
        "after_id 要填挪过去那一层里排在前面的那一个（时间点或分组）；排最前就不填。"
    )


def test_move_after_one_not_on_the_timeline_is_refused(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    assert _refused(seeded, monkeypatch, "move", id="t3", parent_id="sf2", after_id="nope") == (
        f"after_id 填的「nope」：书里的时间轴上没有这个时间点或分组，这条对话里也没有提议过它。先用 read_timeline 查{FOLDER_HINT}。"
    )


def test_move_after_itself_is_refused(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    assert _refused(seeded, monkeypatch, "move", id="t3", parent_id="sf3", after_id="t3") == (
        "「青绫抵司」不能排在它自己后面：after_id 填挪过去那一层里排在前面的那一个；排最前就不填。"
    )


@pytest.mark.parametrize(("folder", "into", "says"), [
    ("sf2", "sf3", "不能把分组「卷一 · 青绫」挪进它里面的「青绫案发」里：分组连同里面的一起挪，上级不能是它自己或它里面的分组。"),
    ("sf3", "sf3", "不能把分组「青绫案发」挪进它自己里：分组连同里面的一起挪，上级不能是它自己或它里面的分组。"),
], ids=["into-its-subfolder", "into-itself"])
def test_move_a_folder_into_itself_is_refused(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, folder: str, into: str, says: str,
) -> None:
    assert _refused(seeded, monkeypatch, "move", id=folder, parent_id=into) == says


@pytest.mark.parametrize(("node", "parent", "after", "title"), [
    ("t2", "sf2", "t1", "名册被点"), ("t1", "sf2", None, "入司夜"), ("sf4", None, "sf2", "卷二 · 未名"),
], ids=["after-its-previous", "first-stays-first", "top-level-folder"])
def test_a_move_that_changes_nothing_is_refused(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, node: str, parent: str | None, after: str | None, title: str,
) -> None:
    assert _refused(seeded, monkeypatch, "move", id=node, parent_id=parent, after_id=after) == (
        f"「{title}」挪完和现在的位置一模一样，没有要改的。"
    )


def test_a_real_move_is_recorded(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """守卫别守过头：挪到别的分组、同一层换先后、挪到最上层都照常记。"""
    round_ = _ask(seeded, monkeypatch, [lambda r: [
        ("into", "propose_time_point", {"action": "move", "id": "t1", "parent_id": "sf3", "after_id": "t3", "rationale": WHY}),
        ("reorder", "propose_time_point", {"action": "move", "id": "t5", "parent_id": "sf3", "rationale": WHY}),
        ("top", "propose_time_point", {"action": "move", "id": "sf3", "after_id": "sf4", "rationale": WHY}),
    ]])
    assert all("error" not in round_.returns[name] for name in ("into", "reorder", "top")), round_.returns
    assert sorted(item["kind"] for item in list_items(seeded)) == ["time.point.move"] * 3


# ---- edit（rename） ----

@pytest.mark.parametrize("fields", [
    {"title": "入司夜"}, {"title": "  入司夜 "}, {"description": "沈砚第一次值夜。世界按旧例运转。"},
    {"title": "入司夜", "description": "沈砚第一次值夜。世界按旧例运转。"},
], ids=["same-title", "same-title-padded", "same-description", "both-same"])
def test_an_edit_that_changes_nothing_is_refused(seeded: Path, monkeypatch: pytest.MonkeyPatch, fields: dict[str, str]) -> None:
    assert _refused(seeded, monkeypatch, "edit", id="t1", **fields) == (
        "时间点「入司夜」改完和现在一样（名字、说明都已经是这样了），没有要改的。"
    )


def test_an_edit_to_a_blank_title_is_refused(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    assert _refused(seeded, monkeypatch, "edit", id="t1", title="   ") == "名字不能是空的：title 写改完之后的整个名字；不改名就不填。"


def test_a_real_edit_is_recorded_with_the_title_trimmed(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    round_ = _ask(seeded, monkeypatch, [lambda r: [
        ("title", "propose_time_point", {"action": "edit", "id": "t1", "title": "  初雪那夜 ", "rationale": WHY}),
        ("folder", "propose_time_point", {"action": "edit", "id": "sf3", "description": "青绫一案从头到尾。", "rationale": WHY}),
    ]])
    assert all("error" not in round_.returns[name] for name in ("title", "folder")), round_.returns
    payloads = {item["target"]["id"]: item["payload"] for item in list_items(seeded)}
    assert payloads == {"t1": {"title": "初雪那夜"}, "sf3": {"description": "青绫一案从头到尾。"}}


def test_an_edit_with_a_blank_description_clears_it(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """单子 fe-deferred-batch 第 3 条：description 给空串是清掉说明（~~工具层 `or None` 把它当没给，说明永远清不掉~~）。"""
    round_ = _ask(seeded, monkeypatch, [lambda r: [_call("edit", id="t1", description="")]])
    assert "error" not in round_.returns["call"], round_.returns["call"]
    assert [(item["target"], item["payload"]) for item in list_items(seeded)] == [({"id": "t1"}, {"description": ""})]


def test_clearing_a_description_that_is_already_blank_is_refused(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """「改完没变」那道核照旧：说明本来就是空的又给空串，算没变。"""
    seed = sample_seed()
    for node in seed["timeNodes"]:
        if node["id"] == "t1":
            node["description"] = ""
    package = tmp_path / "空说明.navelstar"
    create_package(package, seed)
    assert _refused(package, monkeypatch, "edit", id="t1", description="") == (
        "时间点「入司夜」改完和现在一样（名字、说明都已经是这样了），没有要改的。"
    )


# ---- read_timeline 标待删除 ----

def _listing(round_: Any, call_id: str = "timeline") -> dict[str, dict[str, Any]]:
    return {entry["id"]: entry for entry in round_.returns[call_id]["timeline"]}


def test_a_pending_removal_is_marked_with_everything_inside_it_and_nothing_else_moves(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    before = _ask(seeded, monkeypatch, [lambda r: [("timeline", "read_timeline", {})]], thread="before")
    after = _ask(seeded, monkeypatch, [
        lambda r: [("rm", "propose_time_point", {"action": "remove", "id": "sf3", "rationale": WHY})],
        lambda r: [("timeline", "read_timeline", {})],
    ])
    assert "error" not in after.returns["rm"]
    number = list_items(seeded)[0]["position"] + 1
    entries = _listing(after)
    assert {entry_id: (entry.get("pending_removal"), entry.get("removal_list_position")) for entry_id, entry in entries.items()
            if "pending_removal" in entry} == {name: (True, number) for name in ("sf3", "t3", "t4", "t5")}
    # 次序、计数照旧：它还在书里，只是标着待删除。拿掉那两格，和没提这一条时一模一样。
    plain = [{key: value for key, value in entry.items() if key not in ("pending_removal", "removal_list_position")}
             for entry in after.returns["timeline"]["timeline"]]
    assert plain == before.returns["timeline"]["timeline"]
    # 不复用待定新添那两格。
    assert not any("pending" in entry or "list_position" in entry for entry in entries.values())


def test_reading_a_point_pending_removal_says_so(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    after = _ask(seeded, monkeypatch, [
        lambda r: [("rm_t2", "propose_time_point", {"action": "remove", "id": "t2", "rationale": WHY}),
                   ("rm_sf3", "propose_time_point", {"action": "remove", "id": "sf3", "rationale": WHY})],
        lambda r: [("at_t2", "read_timeline", {"at": "t2"}), ("at_t4", "read_timeline", {"at": "t4"})],
    ])
    numbers = {item["target"]["id"]: item["position"] + 1 for item in list_items(seeded)}
    at_t2, at_t4 = after.returns["at_t2"], after.returns["at_t4"]
    assert (at_t2["at"]["pending_removal"], at_t2["at"]["removal_list_position"]) == (True, numbers["t2"])
    assert at_t2["message"] == f"这是清单第 {numbers['t2']} 条提议要删掉的时间点，作者还没采纳（待删除）：它现在还在时间轴上。"
    assert (at_t4["at"]["pending_removal"], at_t4["at"]["removal_list_position"]) == (True, numbers["sf3"])
    assert at_t4["message"] == (
        f"它所在的分组「青绫案发」是清单第 {numbers['sf3']} 条提议要删掉的（连同里面的一起删），作者还没采纳（待删除）：它现在还在时间轴上。"
    )


def test_a_point_moved_into_a_folder_pending_removal_is_marked_too(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """按读的那一刻的树往上找：同一轮里先提删 sf3、再提把 t1 挪进 sf3，t1 也跟着 sf3 标待删除。"""
    after = _ask(seeded, monkeypatch, [
        lambda r: [("rm", "propose_time_point", {"action": "remove", "id": "sf3", "rationale": WHY})],
        lambda r: [("mv", "propose_time_point", {"action": "move", "id": "t1", "parent_id": "sf3", "after_id": "t5", "rationale": WHY})],
        lambda r: [("timeline", "read_timeline", {})],
    ])
    assert "error" not in after.returns["mv"]
    entries = _listing(after)
    assert entries["t1"]["parent_id"] == "sf3" and entries["t1"]["pending_removal"] is True
    assert entries["t1"]["removal_list_position"] == entries["sf3"]["removal_list_position"]
    assert "pending_removal" not in entries["t2"]
