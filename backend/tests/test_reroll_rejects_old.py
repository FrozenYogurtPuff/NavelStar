"""点「重新抽卡」后，新版本一记进清单就把旧版本记成已拒绝（作者 2026-10-15：「点击重新抽卡后，默认拒绝旧版本」）。

时机 CONTROL 定：**新版本记进清单的那一刻**，不是点下去那一刻——这一轮出错、被停掉、AI 没给新版本，旧的照旧待处理。只动还待处理的；一轮里
改自同一条的新版本不止一个时只拒一次；走正常「拒绝」那一套（状态、理由那一格写明是重新抽卡拒的、能撤回回到待处理）。

走产品入口 `agent.dispatch`（`conftest.run_agui_dispatch`，这一轮带 `forwardedProps.derivedFromItemId`），模型是脚本化的 `FunctionModel`。
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from pydantic_ai.models.function import DeltaToolCall, FunctionModel

import backend.agent as agent_module
from backend.change_set import (
    REROLL_REJECT_NOTE,
    get_item,
    list_items,
    revert_status,
    update_status,
)
from backend.storage import load_work

from .conftest import run_agui_dispatch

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


def _status(package: Path, item_id: str) -> tuple[str, str | None]:
    item = get_item(package, item_id)
    assert item is not None
    return item["status"], item["outcomeNote"]


def test_the_new_version_arriving_rejects_the_old_and_the_rejection_can_be_undone(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    old = _first_round(seeded, monkeypatch)
    monkeypatch.setattr(agent_module, "configured_model", lambda: _script([{0: _propose("p-2", "节拍甲（第 2 版）")}]))
    status, _ = run_agui_dispatch(seeded, THREAD, "run-2", "重新抽卡", derived_from_item_id=old)
    assert status == 200
    new = [item for item in list_items(seeded) if item["id"] != old]
    assert [(item["payload"]["title"], item["status"], item["derivedFromItemId"]) for item in new] == [
        ("节拍甲（第 2 版）", "pending", old)]
    # 变异点：新版本到了不拒旧的，这里还是 ("pending", None)。
    assert _status(seeded, old) == ("rejected", REROLL_REJECT_NOTE)
    # 下一轮听到的结局：照实说是重新抽卡拒的，那一句不当「作者理由」（不是作者写的）。
    outcomes = agent_module._proposal_outcomes(load_work(seeded), str(seeded), THREAD)
    assert outcomes is not None
    # 两条各是自己那一轮的「第 1 条」，按创建先后：旧的、新的。
    lines = [line for line in outcomes.splitlines() if line.startswith("第 1 条｜")]
    assert [line.rsplit("｜", 1)[1] for line in lines] == [REROLL_REJECT_NOTE, "还在待定"]
    assert "作者理由" not in outcomes
    # 走的是正常「拒绝」那一套：卡上「撤回」能把它放回待处理，理由那一格跟着清掉。
    revert_status(seeded, old)
    assert _status(seeded, old) == ("pending", None)


def test_a_reroll_round_without_a_new_version_leaves_the_old_pending(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """这一轮 AI 没给新版本（只说了话）：旧的照旧待处理——不在点下去那一刻拒，不会两头落空。"""
    old = _first_round(seeded, monkeypatch)
    monkeypatch.setattr(agent_module, "configured_model", lambda: _script(["这一处我觉得不用改。"]))
    status, _ = run_agui_dispatch(seeded, THREAD, "run-2", "重新抽卡", derived_from_item_id=old)
    assert status == 200
    assert len(list_items(seeded)) == 1
    # 变异点：点下去（这一轮一开跑）就拒，这里是 ("rejected", …)。
    assert _status(seeded, old) == ("pending", None)


@pytest.mark.parametrize("decided", ["adopted", "rejected"])
def test_an_old_version_already_decided_is_left_alone(seeded: Path, monkeypatch: pytest.MonkeyPatch, decided: str) -> None:
    """旧的已经有结论（采纳了 / 作者自己放弃了，理由写着他的话）：新版本到了一个字不动。"""
    old = _first_round(seeded, monkeypatch)
    if decided == "adopted":
        update_status(seeded, old, "adopted")
    else:
        update_status(seeded, old, "rejected", outcome_note="作者自己写的理由")
    before = _status(seeded, old)
    monkeypatch.setattr(agent_module, "configured_model", lambda: _script([{0: _propose("p-2", "节拍甲（第 2 版）")}]))
    status, _ = run_agui_dispatch(seeded, THREAD, "run-2", "重新抽卡", derived_from_item_id=old)
    assert status == 200
    assert len(list_items(seeded)) == 2
    # 变异点：不看原来是什么状态，已采纳的也拒，这里成了 ("rejected", 重新抽卡后自动拒绝)。
    assert _status(seeded, old) == before


def test_two_new_versions_of_the_same_old_one_reject_it_once(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """一轮里改自同一条的新版本有两个：旧的拒一次，理由那一格就是那一句，第二个到的时候什么都不改。"""
    old = _first_round(seeded, monkeypatch)
    monkeypatch.setattr(agent_module, "configured_model", lambda: _script(
        [{0: _propose("p-2", "节拍甲（第 2 版）")}],
        [{0: _propose("p-3", "节拍甲（第 3 版）")}],
    ))
    status, _ = run_agui_dispatch(seeded, THREAD, "run-2", "重新抽卡两版", derived_from_item_id=old)
    assert status == 200
    items = {item["payload"]["title"]: item for item in list_items(seeded)}
    assert sorted(items) == ["节拍甲", "节拍甲（第 2 版）", "节拍甲（第 3 版）"]
    assert items["节拍甲（第 2 版）"]["status"] == items["节拍甲（第 3 版）"]["status"] == "pending"
    assert _status(seeded, old) == ("rejected", REROLL_REJECT_NOTE)
    # 撤回一次就回到待处理：没有第二笔「拒绝」等着再把它拒回去。
    revert_status(seeded, old)
    assert _status(seeded, old) == ("pending", None)
