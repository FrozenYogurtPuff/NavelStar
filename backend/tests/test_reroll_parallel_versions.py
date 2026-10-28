"""重新抽卡出来的几版并行，不再自动拒掉前一版（作者 2026-10-28：「新版本与旧版本是并行的，而不是替代关系，改名叫版本1、版本2」），
推翻 10-15 那一句「点击重新抽卡后，默认拒绝旧版本」。

- 新版本记进清单，前一版照旧待处理；每一条回包带 `versionRootId`（这一家最早那一版）、`versionNumber`（按记下的先后，1 起）。
- 采纳一版（「应用本版」），同一家别的待处理的记成已拒绝、理由「选了版本 N，自动拒绝」（~~作废~~，作者 10-28 接着说的那一句）；撤销那一次
  采纳，因它被拒掉的那几版回到待处理，作者自己拒的不回来。同一轮的候选（同一组、不是一家）照旧作废。
- 「舍弃全部」：`POST /change-items/{id}/reject-versions`，一家待处理的全拒，已采纳、作者自己拒过的不动；同现有拒绝口，不看只读锁定。
- AI 那一侧：叠加正文同一家只叠最新那一版；交给模型的待处理那几条写「版本 N / 共 M 版」；重新抽卡那一轮说清这一条是哪一条的另一个版本。
- 旧书里那时候被自动拒掉的那几版（`REROLL_REJECT_NOTE`）不迁移，照样有版本号。

重新抽卡那几条走产品入口 `agent.dispatch`（`conftest.run_agui_dispatch`，这一轮带 `forwardedProps.derivedFromItemId`），模型是脚本化的 `FunctionModel`。
"""
from __future__ import annotations

import json
import sqlite3
from collections.abc import Iterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic_ai.models.function import DeltaToolCall, FunctionModel

import backend.agent as agent_module
import backend.change_set as change_set_module
from backend import agent_tools
from backend.agent_tools import propose_writing_rule
from backend.app import create_app
from backend.auto_step import brief, pending_proposals
from backend.change_set import (
    REJECT_VERSIONS_NOTE,
    REROLL_REJECT_NOTE,
    append_item,
    derived_from_item,
    get_item,
    list_items,
    list_thread_items,
    revert_status,
    update_status,
)
from backend.storage import create_package, load_work

from .conftest import run_agui_dispatch
from .test_partial_round import _openai_model_capturing

THREAD = "reroll-thread"


def _propose(call_id: str, title: str) -> DeltaToolCall:
    return DeltaToolCall(
        name="propose_beat",
        json_args=json.dumps({
            "action": "add", "id": None, "chapter_id": "c1", "after_id": None, "title": title,
            "range_text": None, "color": None, "tail_following": None, "rationale": "重新抽卡验收",
        }, ensure_ascii=False),
        tool_call_id=call_id,
    )


def _script(*turns: list[Any]) -> FunctionModel:
    """一次请求一段：每一段是这一次要吐的东西（字、或者一批工具调用）。吐完了就说一句收尾。"""
    calls = 0

    async def stream_function(_messages: Any, _agent_info: Any):
        nonlocal calls
        calls += 1
        for chunk in turns[calls - 1] if calls <= len(turns) else ["好了。"]:
            yield chunk

    return FunctionModel(stream_function=stream_function)


def _first_round(package: Path, monkeypatch: pytest.MonkeyPatch) -> str:
    """第一轮提一条「节拍甲」，回它的 id。"""
    monkeypatch.setattr(agent_module, "configured_model", lambda: _script([{0: _propose("p-1", "节拍甲")}]))
    status, _ = run_agui_dispatch(package, THREAD, "run-1", "提一条节拍")
    assert status == 200
    [item] = list_items(package)
    return str(item["id"])


def _reroll(package: Path, monkeypatch: pytest.MonkeyPatch, run_id: str, parent: str, *titles: str) -> list[str]:
    """在 `parent` 那张卡上点「重新抽卡」（没写字，替作者说那一句），这一轮 AI 照 `titles` 一条一条提。回新记下的那几条 id，按先后。"""
    before = {str(item["id"]) for item in list_items(package)}
    turns = [[{0: _propose(f"{run_id}-{at}", title)}] for at, title in enumerate(titles)]
    monkeypatch.setattr(agent_module, "configured_model", lambda: _script(*turns))
    status, _ = run_agui_dispatch(package, THREAD, run_id, "换一种写法，重新出一版。", derived_from_item_id=parent)
    assert status == 200
    return [str(item["id"]) for item in list_thread_items(package, THREAD) if str(item["id"]) not in before]


def _three_versions(package: Path, monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """第 1 轮提「节拍甲」，在它上面重新抽卡出第 2 版，再在第 2 版上重新抽卡出第 3 版。回三版的 id，按先后。"""
    ids = [_first_round(package, monkeypatch)]
    for number in (2, 3):
        [fresh] = _reroll(package, monkeypatch, f"run-{number}", ids[-1], f"节拍甲（第 {number} 版）")
        ids.append(fresh)
    return ids


def _item(package: Path, item_id: str) -> dict[str, Any]:
    item = get_item(package, item_id)
    assert item is not None
    return item


def _status(package: Path, item_id: str) -> tuple[str, str | None]:
    item = _item(package, item_id)
    return item["status"], item["outcomeNote"]


def _versions(items: list[dict[str, Any]], ids: list[str]) -> list[tuple[str, int]]:
    by_id = {str(item["id"]): item for item in items}
    return [(by_id[one]["versionRootId"], by_id[one]["versionNumber"]) for one in ids]


def test_a_new_version_leaves_the_earlier_ones_pending_and_every_view_says_which_version(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    ids = _three_versions(seeded, monkeypatch)
    # 变异点：新版本到了照旧拒前一版，这里前两版是 ("rejected", 重新抽卡后自动拒绝)。
    assert [_status(seeded, one) for one in ids] == [("pending", None)] * 3
    assert [_item(seeded, one)["derivedFromItemId"] for one in ids] == [None, ids[0], ids[1]]
    # 三版一家：根是第 1 版，按记下的先后 1、2、3。读清单的几条路（整份、一轮、一条、这条对话）都带。
    expected = [(ids[0], 1), (ids[0], 2), (ids[0], 3)]
    assert _versions(list_items(seeded), ids) == expected
    assert _versions(list_thread_items(seeded, THREAD), ids) == expected
    client = TestClient(create_app(seeded))
    assert _versions(client.get("/change-items").json(), ids) == expected
    assert _versions([client.get(f"/change-items/{one}").json() for one in ids], ids) == expected
    rounds = {str(item["setId"]) for item in list_items(seeded)}
    assert _versions([one for set_id in rounds for one in client.get(f"/change-sets/{set_id}/items").json()], ids) == expected


def test_two_new_versions_of_the_same_one_in_one_round_are_versions_2_and_3(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """一轮里改自同一条的新版本有两个：三条都待处理，是同一家的 1、2、3（~~旧的拒一次~~）。"""
    old = _first_round(seeded, monkeypatch)
    second, third = _reroll(seeded, monkeypatch, "run-2", old, "节拍甲（第 2 版）", "节拍甲（第 3 版）")
    assert [_status(seeded, one) for one in (old, second, third)] == [("pending", None)] * 3
    assert _versions(list_items(seeded), [old, second, third]) == [(old, 1), (old, 2), (old, 3)]


def test_a_reroll_round_without_a_new_version_leaves_the_old_pending_and_alone(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """这一轮 AI 没给新版本（只说了话）：旧的照旧待处理、还是自己一家的第 1 版。"""
    old = _first_round(seeded, monkeypatch)
    monkeypatch.setattr(agent_module, "configured_model", lambda: _script(["这一处我觉得不用改。"]))
    status, _ = run_agui_dispatch(seeded, THREAD, "run-2", "重新抽卡", derived_from_item_id=old)
    assert status == 200
    [item] = list_items(seeded)
    assert (item["status"], item["outcomeNote"], item["versionRootId"], item["versionNumber"]) == ("pending", None, old, 1)


@pytest.mark.parametrize("decided", ["adopted", "rejected"])
def test_an_old_version_already_decided_is_left_alone(seeded: Path, monkeypatch: pytest.MonkeyPatch, decided: str) -> None:
    """旧的已经有结论（采纳了 / 作者自己放弃了，理由写着他的话）：新版本到了一个字不动，新的是第 2 版。"""
    old = _first_round(seeded, monkeypatch)
    if decided == "adopted":
        update_status(seeded, old, "adopted")
    else:
        update_status(seeded, old, "rejected", outcome_note="作者自己写的理由")
    before = _status(seeded, old)
    [fresh] = _reroll(seeded, monkeypatch, "run-2", old, "节拍甲（第 2 版）")
    assert _status(seeded, old) == before
    assert _versions(list_items(seeded), [old, fresh]) == [(old, 1), (old, 2)]


@pytest.fixture
def descending_ids(monkeypatch: pytest.MonkeyPatch) -> Iterator[None]:
    """后记下的那一条 id 排在前面：照 id 排、照记下的先后倒着排都会把版本号排错（版本号要照记下的先后）。"""
    names = iter([f"z-{index:03d}" for index in range(999, 0, -1)])
    monkeypatch.setattr(change_set_module, "uuid4", lambda: next(names))
    yield


def _text_item(package: Path, round_id: str, text: str, anchor: str = "x") -> dict[str, Any]:
    return append_item(package, thread_id=THREAD, round_id=round_id, kind="text.replace", target={"chapter_id": "c1", "anchor": anchor},
                       payload={"text": text}, rationale="r", base={"text": anchor})


def test_version_numbers_follow_the_order_they_were_recorded(seeded: Path, descending_ids: None) -> None:
    """两版都改自第 1 版、一版改自第 2 版：照记下的先后是 1、2、3、4（不按 id、不按改自谁）；不相干的那一条自己一家。"""
    first = _text_item(seeded, "r1", "一")
    with derived_from_item(first["id"]):
        second = _text_item(seeded, "r2", "二")
    with derived_from_item(first["id"]):
        third = _text_item(seeded, "r3", "三")
    with derived_from_item(second["id"]):
        fourth = _text_item(seeded, "r4", "四")
    alone = _text_item(seeded, "r4", "别处", anchor="y")
    ids = [first["id"], second["id"], third["id"], fourth["id"], alone["id"]]
    assert ids == sorted(ids, reverse=True)  # 造出来的 id 确实是倒着的
    expected = [(first["id"], 1), (first["id"], 2), (first["id"], 3), (first["id"], 4), (alone["id"], 1)]
    # 变异点：照 id 排（`ORDER BY i.id`），这里是 4、3、2、1。
    assert _versions(list_items(seeded), ids) == expected
    # 记进清单那一刻回的那一份也已经是这一版的号。
    assert [(one["versionRootId"], one["versionNumber"]) for one in (first, second, third, fourth, alone)] == [
        (first["id"], 1), (first["id"], 2), (first["id"], 3), (first["id"], 4), (alone["id"], 1)]


def test_a_version_auto_rejected_in_an_old_book_still_has_its_number(seeded: Path) -> None:
    """旧书：10-15 那时候重新抽卡把第 1 版自动拒了（理由那一格 `REROLL_REJECT_NOTE`），不迁移。照样是第 1 版、状态照旧；告诉模型照实说是重新抽卡拒的。"""
    first = _text_item(seeded, "r1", "一")
    with derived_from_item(first["id"]):
        second = _text_item(seeded, "r2", "二")
    with sqlite3.connect(seeded / "collab.sqlite3") as conn:
        conn.execute("UPDATE change_item SET status='rejected', outcome_note=? WHERE id=?", (REROLL_REJECT_NOTE, first["id"]))
        conn.commit()
    assert _versions(list_items(seeded), [first["id"], second["id"]]) == [(first["id"], 1), (first["id"], 2)]
    assert _status(seeded, first["id"]) == ("rejected", REROLL_REJECT_NOTE)
    outcomes = agent_module._proposal_outcomes(load_work(seeded), str(seeded), THREAD)
    assert outcomes is not None
    recent = outcomes.split("\n这条对话里还在待定的提议")[0]
    assert [line.split("｜")[3:] for line in recent.splitlines()[1:]] == [
        ["版本 1 / 共 2 版", REROLL_REJECT_NOTE], ["版本 2 / 共 2 版", "还在待定"]]
    assert "作者理由" not in outcomes


# ---------------------------------------------------------------------------
# 应用本版：同一家别的版本自动拒绝；撤销放回来
# ---------------------------------------------------------------------------


def _rule_versions(package: Path, thread: str, count: int) -> list[dict[str, Any]]:
    """一家 `count` 版守则（第 n 版改自第 n−1 版）。守则那一类采纳记录好造（`writingRuleAdd`），撤销要有记录。"""
    # 一轮一份清单（`change_set.id` 就是轮次 id）：轮次 id 带上对话，几家各在各的对话里。
    versions = [propose_writing_rule(str(package), thread, f"{thread}-v1", f"{thread} 守则第 1 版", "r")["item"]]
    for number in range(2, count + 1):
        with derived_from_item(versions[-1]["id"]):
            versions.append(propose_writing_rule(str(package), thread, f"{thread}-v{number}", f"{thread} 守则第 {number} 版", "r")["item"])
    return versions


def _adopt(package: Path, item: dict[str, Any]) -> None:
    update_status(package, item["id"], "adopted", {"kind": "writingRuleAdd", "ruleId": item["payload"]["ruleId"], "text": item["payload"]["text"]})


def test_adopting_one_version_rejects_the_other_pending_ones_and_undoing_it_brings_them_back(seeded: Path) -> None:
    one, two, three = _rule_versions(seeded, "pick-one", 3)
    _adopt(seeded, two)
    # 变异点：采纳后别的版本照旧记成 superseded（~~作废~~）。拒了还点得开、看得到 diff（作者 10-28），卡上写着为什么。
    assert [_status(seeded, item["id"]) for item in (one, two, three)] == [
        ("rejected", "选了版本 2，自动拒绝"), ("adopted", None), ("rejected", "选了版本 2，自动拒绝")]

    revert_status(seeded, two["id"])

    assert [_status(seeded, item["id"]) for item in (one, two, three)] == [("pending", None)] * 3


def test_undoing_the_adoption_leaves_a_version_the_author_rejected_by_hand_rejected(seeded: Path) -> None:
    """作者先「舍弃本版」拒了第 3 版，再采纳第 2 版、再撤销：只有第 1 版回到待处理，第 3 版还是作者拒的那样。"""
    one, two, three = _rule_versions(seeded, "hand-rejected", 3)
    update_status(seeded, three["id"], "rejected")
    _adopt(seeded, two)
    assert _status(seeded, one["id"]) == ("rejected", "选了版本 2，自动拒绝")
    assert _status(seeded, three["id"]) == ("rejected", None)

    revert_status(seeded, two["id"])

    # 变异点：撤销时把作者手动拒的也放回来，第 3 版成了 ("pending", None)。
    assert [_status(seeded, item["id"]) for item in (one, two, three)] == [("pending", None), ("pending", None), ("rejected", None)]


def test_an_auto_rejected_version_the_author_undoes_by_hand_does_not_come_back_twice(seeded: Path) -> None:
    """自动拒掉的第 1 版，作者在它卡上「撤回」又「舍弃本版」：这时它是作者自己拒的，撤销第 2 版的采纳不把它放回来。"""
    one, two = _rule_versions(seeded, "hand-again", 2)
    _adopt(seeded, two)
    revert_status(seeded, one["id"])  # 第 2 版还采纳着：撤回落成作废（`_revert_rejection` 照旧）
    update_status(seeded, one["id"], "rejected")
    revert_status(seeded, two["id"])
    assert _status(seeded, one["id"]) == ("rejected", None)


def test_candidates_of_the_same_round_are_still_superseded_and_versions_in_the_same_group_rejected(seeded: Path) -> None:
    """同一处（同一组）有两版一家、一条另起的：采纳第 2 版，第 1 版是已拒绝（一家），另起的那一条照旧作废（同一轮的候选那一路）。"""
    first = _text_item(seeded, "r1", "一")
    with derived_from_item(first["id"]):
        second = _text_item(seeded, "r2", "二")
    other = _text_item(seeded, "r3", "另起的")
    assert first["variantGroup"] == second["variantGroup"] == other["variantGroup"]
    update_status(seeded, second["id"], "adopted")
    assert _status(seeded, first["id"]) == ("rejected", "选了版本 2，自动拒绝")
    assert _status(seeded, other["id"]) == ("superseded", None)


def test_the_model_hears_auto_rejected_and_discard_all_as_what_they_are_not_as_author_reasons(seeded: Path) -> None:
    _, two = _rule_versions(seeded, "heard", 2)
    _adopt(seeded, two)
    three, _ = _rule_versions(seeded, "heard-2", 2)
    client = TestClient(create_app(seeded))
    assert client.post(f"/change-items/{three['id']}/reject-versions").json()["count"] == 2
    for thread, expected in (("heard", [["版本 1 / 共 2 版", "选了版本 2，自动拒绝"], ["版本 2 / 共 2 版", "已采纳"]]),
                             ("heard-2", [["版本 1 / 共 2 版", "放弃（舍弃全部）"], ["版本 2 / 共 2 版", "放弃（舍弃全部）"]])):
        outcomes = agent_module._proposal_outcomes(load_work(seeded), str(seeded), thread)
        assert outcomes is not None
        assert [line.split("｜")[3:] for line in outcomes.splitlines()[1:]] == expected
        assert "作者理由" not in outcomes


# ---------------------------------------------------------------------------
# 舍弃全部
# ---------------------------------------------------------------------------


def _family_with_every_status(package: Path) -> dict[str, str]:
    """一家四版：第 1 版采纳了、第 2 / 3 版待处理、第 4 版作者自己拒过（写了理由）；另有同一处一条不相干的待处理（同一组、不同家）。"""
    adopted = _text_item(package, "r1", "一")
    update_status(package, adopted["id"], "adopted")
    with derived_from_item(adopted["id"]):
        second = _text_item(package, "r2", "二")
    with derived_from_item(second["id"]):
        third = _text_item(package, "r3", "三")
    with derived_from_item(adopted["id"]):
        mine = _text_item(package, "r4", "四")
    update_status(package, mine["id"], "rejected", outcome_note="作者自己写的理由")
    other = _text_item(package, "r5", "别家的")
    assert other["variantGroup"] == adopted["variantGroup"] and other["versionRootId"] == other["id"]
    return {"adopted": adopted["id"], "second": second["id"], "third": third["id"], "mine": mine["id"], "other": other["id"]}


def test_reject_versions_rejects_every_pending_version_of_the_family_and_nothing_else(seeded: Path) -> None:
    ids = _family_with_every_status(seeded)
    client = TestClient(create_app(seeded))

    response = client.post(f"/change-items/{ids['third']}/reject-versions")

    assert response.status_code == 200
    body = response.json()
    # 回改了几条、改的是哪几条（按第几版排），每一条照回包的样子、带版本号。
    assert body["count"] == 2
    assert [(one["id"], one["status"], one["outcomeNote"], one["versionNumber"]) for one in body["items"]] == [
        (ids["second"], "rejected", REJECT_VERSIONS_NOTE, 2), (ids["third"], "rejected", REJECT_VERSIONS_NOTE, 3)]
    # 变异点：不只认待处理的（连已采纳的也拒），第 1 版成了 ("rejected", 舍弃全部)；作者自己拒的那一版理由被盖掉。
    assert _status(seeded, ids["adopted"]) == ("adopted", None)
    assert _status(seeded, ids["mine"]) == ("rejected", "作者自己写的理由")
    assert _status(seeded, ids["other"]) == ("pending", None)
    # 再点一次：一条待处理的都没了，什么都不改。
    again = client.post(f"/change-items/{ids['adopted']}/reject-versions")
    assert again.status_code == 200 and again.json() == {"count": 0, "items": []}
    # 每一条照旧能单独撤回（`_revert_rejection` 不动）：第 1 版还采纳着，撤回落成作废，不和采纳着的那一版并排待处理。
    assert client.post(f"/change-items/{ids['second']}/revert").json()["status"] == "superseded"


def test_reject_versions_on_a_proposal_without_other_versions_rejects_just_that_one(seeded: Path) -> None:
    alone = _text_item(seeded, "r1", "一")
    body = TestClient(create_app(seeded)).post(f"/change-items/{alone['id']}/reject-versions").json()
    assert body["count"] == 1 and body["items"][0]["id"] == alone["id"]
    assert _status(seeded, alone["id"]) == ("rejected", REJECT_VERSIONS_NOTE)


def test_reject_versions_of_an_unknown_proposal_is_404(seeded: Path) -> None:
    response = TestClient(create_app(seeded)).post("/change-items/nope/reject-versions")
    assert response.status_code == 404


def test_reject_versions_under_readonly_rejects_like_the_existing_reject(seeded: Path) -> None:
    """只读锁定只挡「应用」（前端 `GLOBAL_LOCK_PROPOSAL_TITLE`）、不挡放弃：拒绝不碰作品，`PATCH …/status` 拒绝那一路后端也不看它。照那一路。"""
    first = _text_item(seeded, "r1", "一")
    with derived_from_item(first["id"]):
        second = _text_item(seeded, "r2", "二")
    single = _text_item(seeded, "r3", "别处", anchor="y")
    client = TestClient(create_app(seeded))
    assert client.put("/ai-mode", json={"mode": "readonly"}).status_code == 200

    assert client.patch(f"/change-items/{single['id']}/status", json={"status": "rejected"}).status_code == 200
    response = client.post(f"/change-items/{first['id']}/reject-versions")

    assert response.status_code == 200 and response.json()["count"] == 2
    assert [_status(seeded, one) for one in (first["id"], second["id"])] == [("rejected", REJECT_VERSIONS_NOTE)] * 2


# ---------------------------------------------------------------------------
# AI 那一侧
# ---------------------------------------------------------------------------


def _para(number: int) -> str:
    return f"第{number}段，雨落在巷口的青石上，沈砚停了一停。"


P = [_para(number) for number in range(1, 7)]


@pytest.fixture
def book(tmp_path: Path) -> Path:
    package = tmp_path / "几版并行.navelstar"
    create_package(package, {"title": "几版并行", "volumes": [], "timeNodes": [], "lines": [], "nodes": [], "concepts": [], "relations": [],
                             "materials": [], "chapters": [{"id": "c1", "position": 0, "title": "第1回", "outline": "", "text": "\n".join(P), "beats": []}]})
    return package


def _insert_after_3(book: Path, round_id: str, text: str) -> dict[str, Any]:
    return agent_tools.propose_text_change(str(book), THREAD, round_id, "c1", rationale="测试", after_paragraph=3, head=P[2][:12], new_text=text)["item"]


def _merged(book: Path) -> tuple[list[str], dict[str, Any]]:
    work, view = agent_tools._merged_work(load_work(book), str(book), THREAD)
    return str(next(one for one in work["chapters"] if one["id"] == "c1")["text"]).split("\n"), view


def test_the_merged_text_lays_only_the_newest_pending_version_of_a_family(book: Path) -> None:
    """两版都是「第 3 段后插入」（同一处、同一组）：叠完只多一段，是最新那一版；作者拒了最新那一版，叠的就是剩下的里最新那一版。"""
    first = _insert_after_3(book, "r1", "第一版插的一段。")
    with derived_from_item(first["id"]):
        second = _insert_after_3(book, "r2", "第二版插的一段。")
    assert second["variantGroup"] == first["variantGroup"] and second["versionNumber"] == 2

    text, view = _merged(book)
    # 变异点：同一家几版全叠，多出两段；~~同一组几条一律不叠~~（按条数数候选），一段都不多。
    assert text == [*P[:3], "第二版插的一段。", *P[3:]]
    assert [(one["item_id"], one["reason"]) for one in view["skipped"]] == [(first["id"], "older_version")]
    assert "版本 1" in view["skipped"][0]["detail"] and "版本 2" in view["skipped"][0]["detail"]

    update_status(book, second["id"], "rejected")
    text, _ = _merged(book)
    assert text == [*P[:3], "第一版插的一段。", *P[3:]]


def test_two_families_at_the_same_place_are_still_candidates_the_model_cannot_pick(book: Path) -> None:
    """同一处另有一条不是重新抽卡出来的（不同家）：照旧是「几个候选，没法替作者选」，一条都不叠——组里按「几家」数。"""
    first = _insert_after_3(book, "r1", "第一版插的一段。")
    with derived_from_item(first["id"]):
        _insert_after_3(book, "r2", "第二版插的一段。")
    _insert_after_3(book, "r3", "另起的一段。")
    text, view = _merged(book)
    assert text == P
    assert {one["reason"] for one in view["skipped"]} == {"variants"}
    assert all(one["detail"] == "这一处有 2 个候选，没法替作者选" for one in view["skipped"])


def test_the_pending_proposals_handed_to_the_model_say_which_version_of_how_many(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    ids = _three_versions(seeded, monkeypatch)
    alone = _text_item(seeded, "r9", "别处", anchor="y")
    outcomes = agent_module._proposal_outcomes(load_work(seeded), str(seeded), THREAD)
    assert outcomes is not None
    recent, pending = outcomes.split("\n这条对话里还在待定的提议")
    # 开场「还在待定的提议」那一段（带 id，decide_proposals 认它）：同一家的写清是第几版、作者会挑一版，行尾说各版内容用哪个工具看（单子
    # order-be-ai-sees-versions）；只有一版的不写。
    lines = {line.split("｜")[0].removeprefix("id："): line for line in pending.splitlines()[1:]}
    for number, one in enumerate(ids, start=1):
        assert lines[one].endswith(f"｜版本 {number} / 共 3 版，作者会挑一版{agent_module.VERSIONS_HINT}"), lines[one]
    assert "版本" not in lines[alone["id"]]
    # 「最近的提议结局」那一段：结局前面写第几版。
    assert [line.split("｜")[3:] for line in recent.splitlines()[1:]] == [
        ["版本 1 / 共 3 版", "还在待定"], ["版本 2 / 共 3 版", "还在待定"], ["版本 3 / 共 3 版", "还在待定"], ["还在待定"]]
    # 自动模式交给替身的那一张表：同一处的几个版本、只采纳其中一版。
    listed = {one["id"]: one for one in pending_proposals(str(seeded), THREAD)}
    assert [listed[one]["version"] for one in ids] == ["版本 1 / 共 3 版", "版本 2 / 共 3 版", "版本 3 / 共 3 版"]
    assert listed[alone["id"]]["version"] is None
    text = brief(goal="写完这一章", step=1, max_steps=3, rounds=[], directions=[], pending=list(listed.values()))
    assert f"id={ids[1]}；类：beat.add；动的是：" in text and "版本 2 / 共 3 版（同一处的几个版本，只采纳其中一版）" in text


def _sent_text(package: Path, monkeypatch: pytest.MonkeyPatch, run_id: str, derived: str | None) -> str:
    """这一轮发给服务商的整份请求里所有文字（system 和 user 都算：每一轮那一段放哪一条看设置）。"""
    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _openai_model_capturing(requests))
    status, _ = run_agui_dispatch(package, THREAD, run_id, "换一种写法，重新出一版。", derived_from_item_id=derived)
    assert status == 200
    [sent] = requests
    return "\n".join(str(message.get("content")) for message in sent["messages"])


def test_a_reroll_round_tells_the_model_which_proposal_the_new_one_is_another_version_of(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    old = _first_round(seeded, monkeypatch)
    sent = _sent_text(seeded, monkeypatch, "run-2", old)
    assert agent_module.REROLL_LINE.format(item_id=old) in sent
    assert "另一个版本，和前面几版并列，作者挑一版；前面那几版不用拒" in sent
    # 不是重新抽卡的那一轮没有这一句。
    assert "点的「重新抽卡」" not in _sent_text(seeded, monkeypatch, "run-3", None)
