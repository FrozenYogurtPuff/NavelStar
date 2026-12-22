"""长对话第一步 ① 瘦身（order-be-long-chat 第一步，EXP-BATCH13 单 33；`history_pointers.replay_round`）：重发给模型的那一份里，处理完的提议换成
一行、待定的不动、撤回回到待定的恢复原样、最近 2 轮不动、没成的几次只留「第 k 次没成：为什么」、没选的方向只留标题；part 数、tool_call_id
不变；同一份历史两次读出逐字节一样。

都走产品入口（`agent.dispatch`，`run_agui_dispatch`），模型是脚本：每一轮第一次被问时记下它收到的全部文字（`seen`）；作者那一侧（采纳、
放弃、撤回、点方向）走真路由。比「发出去的是什么」看两处：`collab.load_history_rounds`（重发的那一份，按轮分开）和脚本模型收到的。
"""
from __future__ import annotations

import json
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic_ai.messages import (
    ModelMessagesTypeAdapter,
    ModelRequest,
    ModelResponse,
    RetryPromptPart,
    ToolCallPart,
    ToolReturnPart,
)
from pydantic_ai.models.function import DeltaToolCall, FunctionModel

import backend.agent as agent_module
import backend.collab as collab_module
from backend import history_pointers
from backend.app import create_app
from backend.tests.conftest import run_agui_dispatch

# 这一单新加的名字用到时才从模块上取（`collab_module.load_history_rounds`、`history_pointers.SLIM_…`）：刀 K0 把改过的文件换回改前，
# 这一份照样收得起来、每一条各自红，不是整份 import 不进来。

T = "slim-thread"
# 比 `SLIM_ARG_MAX_CHARS`（40）长：处理完以后参数里这一格换成「N 字，已省」。
LONG_WHY = "这个时间点和后面那几章的情节对不上，" * 4
CARD_TEXT = "她总是先看门口再看人，说话前要停半拍。" * 6
Step = list[tuple[str, dict[str, Any]]] | str


def _said(messages: Any) -> str:
    out: list[str] = []
    for message in messages:
        instructions = getattr(message, "instructions", None)
        if instructions:
            out.append(str(instructions))
        for part in getattr(message, "parts", []):
            for name in ("content", "args"):
                value = getattr(part, name, None)
                if value is not None:
                    out.append(value if isinstance(value, str) else json.dumps(value, ensure_ascii=False, default=str))
    return "\n".join(out)


class _Script:
    """每一轮一份脚本：第 i 次被问照第 i 步走（一组工具调用，或者一句话收尾），步走完了说「好的。」；第一次被问时记下收到的（`seen`）。"""

    def __init__(self) -> None:
        self.rounds: list[list[Step]] = []
        self.seen: list[str] = []

    def model(self, *_args: Any) -> FunctionModel:
        steps = self.rounds.pop(0) if self.rounds else []
        turn = 0

        async def stream(messages: Any, _info: Any) -> AsyncIterator[Any]:
            nonlocal turn
            if turn == 0:
                self.seen.append(_said(messages))
            step = steps[turn] if turn < len(steps) else "好的。"
            turn += 1
            if isinstance(step, str):
                yield step
                return
            yield {index: DeltaToolCall(name=name, json_args=json.dumps(args, ensure_ascii=False),
                                        tool_call_id=f"call-{len(self.seen)}-{turn}-{index}")
                   for index, (name, args) in enumerate(step)}

        return FunctionModel(stream_function=stream)


@pytest.fixture
def script(monkeypatch: pytest.MonkeyPatch) -> _Script:
    one = _Script()
    monkeypatch.setattr(agent_module, "configured_model", one.model)
    return one


def _say(package: Path, script: _Script, words: str, steps: list[Step] | None = None, forwarded: dict[str, Any] | None = None) -> None:
    script.rounds.append(steps or ["好的。"])
    status, body = run_agui_dispatch(package, T, f"run-{len(script.seen)}-{words[:4]}", words, forwarded=forwarded)
    assert status == 200, body


def _items(client: TestClient, round_index: int) -> list[str]:
    round_id = client.get(f"/agent/threads/{T}").json()["rounds"][round_index]["id"]
    return [str(one["id"]) for one in client.get(f"/change-sets/{round_id}/items").json()]


def _answers(round_messages: list[Any]) -> list[Any]:
    """一轮里工具那一侧的回话（回包、校验没过的提示），按先后。"""
    return [part for message in round_messages if isinstance(message, ModelRequest) for part in message.parts
            if isinstance(part, (ToolReturnPart, RetryPromptPart))]


def _calls(round_messages: list[Any]) -> list[ToolCallPart]:
    return [part for message in round_messages if isinstance(message, ModelResponse) for part in message.parts if isinstance(part, ToolCallPart)]


def _shape(rounds: list[list[Any]]) -> list[list[tuple[str, list[tuple[str, str | None]]]]]:
    """每一轮每一条消息：哪一种、每个 part 是哪一种 + tool_call_id（比 part 数、配对）。"""
    return [[(message.kind, [(part.part_kind, getattr(part, "tool_call_id", None)) for part in message.parts]) for message in one]
            for one in rounds]


def _unslimmed(package: Path, monkeypatch: pytest.MonkeyPatch) -> list[list[Any]]:
    """同一份历史不瘦身（只有指针）的样子：比 part 数、tool_call_id 用。"""
    with monkeypatch.context() as patch:
        patch.setattr(collab_module, "replay_round", lambda messages, age, ledger=None, keep_ids=frozenset():
                      history_pointers.replay_round(messages, age, None, keep_ids=keep_ids))
        return collab_module.load_history_rounds(package, T)


def _three_proposals(seeded: Path, script: _Script, client: TestClient) -> tuple[str, str, str]:
    """第 1 轮提议删 t0（作者采纳）、第 2 轮提议改 t1 的名（作者带理由放弃）、第 3 轮提议改卡的描述（一直待定），再说两轮。回三条的编号。"""
    _say(seeded, script, "三年前那个点删掉", [[("propose_time_point", {"action": "remove", "id": "t0", "rationale": LONG_WHY})], "提了。"])
    _say(seeded, script, "入司夜改个名", [[("propose_time_point", {"action": "edit", "id": "t1", "title": "入司那一夜", "rationale": LONG_WHY + "改名"})],
                                       "提了。"])
    _say(seeded, script, "第一张卡的描述换一版", [[("propose_card", {
        "action": "set_description", "id": "k1", "at": "origin", "description": CARD_TEXT, "exists_from": "unchanged",
        "exists_until": "unchanged", "rationale": LONG_WHY + "卡"})], "提了。"])
    [removal], [rename], [card] = _items(client, 0), _items(client, 1), _items(client, 2)
    assert client.post("/change-items/adopt", json={"itemIds": [removal]}).json()["results"][0]["outcome"] == "adopted"
    rejected = client.patch(f"/change-items/{rename}/status", json={"status": "rejected", "outcomeNote": "名字还是原来的好"})
    assert rejected.status_code == 200, rejected.text
    _say(seeded, script, "接着说")
    _say(seeded, script, "再说一句")
    return removal, rename, card


def test_settled_proposals_are_sent_as_one_line_and_pending_ones_stay_whole(seeded: Path, script: _Script) -> None:
    """判据：处理完的提议（已采纳、放弃）→ 重发时一行，带编号、结局、放弃的带作者理由原话、「要看原文用 read_proposal_versions」；调用参数里
    长的那一格换成「N 字，已省」。还在待定的那条原样（回包是整条条目、参数一字不少）。下一轮脚本模型收到的就是这样。
    变异点：处理完的提议不瘦；待定也瘦。"""
    client = TestClient(create_app(seeded))
    removal, rename, card = _three_proposals(seeded, script, client)
    rounds = collab_module.load_history_rounds(seeded, T)
    [adopted], [dropped], [pending] = _answers(rounds[0]), _answers(rounds[1]), _answers(rounds[2])

    assert isinstance(adopted.content, str) and adopted.content.startswith(f"{history_pointers.SLIM_LINE_HEAD}｜第 1 条｜time.point.remove｜")
    assert "｜已采纳｜" in adopted.content and f"编号 {removal}" in adopted.content and adopted.content.endswith(history_pointers.SLIM_LINE_TAIL)
    assert isinstance(dropped.content, str) and "｜放弃｜作者理由：名字还是原来的好｜" in dropped.content and f"编号 {rename}" in dropped.content
    assert "入司那一夜" in dropped.content  # 改的是什么：从这条提议自己记下的取
    [first_call], [second_call] = _calls(rounds[0]), _calls(rounds[1])
    assert first_call.args_as_dict()["rationale"].endswith("字，已省") and second_call.args_as_dict()["id"] == "t1"

    # 待定的那条：回包是整条条目，参数一字不少。
    assert isinstance(pending.content, dict) and pending.content["item"]["id"] == card
    assert pending.content["item"]["payload"]["description"] == CARD_TEXT
    [card_call] = _calls(rounds[2])
    assert card_call.args_as_dict()["description"] == CARD_TEXT and card_call.args_as_dict()["rationale"] == LONG_WHY + "卡"

    # 下一轮发给模型的就是这一份：处理完那两条的长理由一个字都不在，那一行在。
    _say(seeded, script, "看看现在")
    sent = script.seen[-1]
    assert adopted.content in sent and dropped.content in sent
    assert LONG_WHY not in sent.replace(LONG_WHY + "卡", "")


def test_an_undo_back_to_pending_brings_the_original_back(seeded: Path, script: _Script) -> None:
    """判据：撤回已采纳的那条（回到待定）→ 重发时又是原样（只看现在的状态）。"""
    client = TestClient(create_app(seeded))
    removal, _, _ = _three_proposals(seeded, script, client)
    assert isinstance(_answers(collab_module.load_history_rounds(seeded, T)[0])[0].content, str)
    undone = client.post(f"/change-items/{removal}/undo").json()
    assert undone["outcome"] == "reverted", undone
    [back] = _answers(collab_module.load_history_rounds(seeded, T)[0])
    assert isinstance(back.content, dict) and back.content["item"]["id"] == removal
    [call] = _calls(collab_module.load_history_rounds(seeded, T)[0])
    assert call.args_as_dict()["rationale"] == LONG_WHY


def test_the_latest_two_rounds_are_left_whole_even_when_settled(seeded: Path, script: _Script) -> None:
    """判据：最近 2 轮里的提议不动（作者刚放弃、接着「按我的理由再改一版」最常见），哪怕已经处理完；再往后说两轮才瘦。变异点：最近 2 轮也瘦。"""
    assert history_pointers.SLIM_KEEP_RECENT_ROUNDS == 2
    client = TestClient(create_app(seeded))
    _say(seeded, script, "三年前那个点删掉", [[("propose_time_point", {"action": "remove", "id": "t0", "rationale": LONG_WHY})], "提了。"])
    [removal] = _items(client, 0)
    assert client.post("/change-items/adopt", json={"itemIds": [removal]}).json()["results"][0]["outcome"] == "adopted"
    first = lambda: _answers(collab_module.load_history_rounds(seeded, T)[0])[0].content
    assert isinstance(first(), dict)  # 它是最近那一轮
    _say(seeded, script, "接着说")
    assert isinstance(first(), dict)  # 最近第 2 轮
    _say(seeded, script, "再说一句")
    assert isinstance(first(), str) and f"编号 {removal}" in first()


def test_slimming_keeps_every_part_and_call_id_and_reads_back_byte_for_byte(seeded: Path, script: _Script, monkeypatch: pytest.MonkeyPatch) -> None:
    """判据：只换 content / args——每一轮的消息条数、每条的 part 数和种类、tool_call_id 和不瘦身的那一份一样；同一份历史读两次逐字节一样
    （服务商的前缀缓存按它算）。变异点：part 数变了；两次读出不一样。"""
    client = TestClient(create_app(seeded))
    _three_proposals(seeded, script, client)
    slimmed = collab_module.load_history_rounds(seeded, T)
    assert _shape(slimmed) == _shape(_unslimmed(seeded, monkeypatch))
    assert slimmed != _unslimmed(seeded, monkeypatch)  # 真的瘦了
    once = ModelMessagesTypeAdapter.dump_json(collab_module.load_history(seeded, T))
    assert ModelMessagesTypeAdapter.dump_json(collab_module.load_history(seeded, T)) == once
    assert ModelMessagesTypeAdapter.dump_json(collab_module.load_history(seeded, T)) == once


def test_old_failed_attempts_say_why_and_unpicked_directions_keep_only_their_titles(seeded: Path, script: _Script) -> None:
    """没成的那一次（参数给错、模型改了参数重来）→「第 1 次没成：为什么」，成的那一次原样；给了两个方向、作者点了第二个 → 第一个只留 id 和标题，
    点了的那个原样。都在最近 2 轮以外。变异点：失败重试 / 方向不瘦。"""
    client = TestClient(create_app(seeded))
    _say(seeded, script, "读一下第一章", [[("read_chapter", {"chapter_id": 1})], [("read_chapter", {"chapter_id": "c1"})], "读完了。"])
    _say(seeded, script, "下一段怎么写", [[("offer_directions", {"directions": [
        {"id": "d1", "title": "收得更冷", "note": "少写心理，多写动作和停顿"}, {"id": "d2", "title": "放出火气", "note": "让她当面顶回去"}]})],
        "给了两个方向。"])
    call_id = next(segment["callId"] for one in client.get(f"/agent/threads/{T}").json()["rounds"] for segment in one["segments"]
                   if segment["kind"] == "tool" and segment["name"] == "offer_directions")
    _say(seeded, script, "按「放出火气」写", forwarded={"chosenDirectionId": "d2",
                                                     "quote": {"kind": "direction", "targetId": call_id, "label": "收得更冷 / 放出火气"}})
    _say(seeded, script, "好")

    rounds = collab_module.load_history_rounds(seeded, T)
    retry, read = _answers(rounds[0])
    assert isinstance(retry, RetryPromptPart) and isinstance(retry.content, str) and retry.content.startswith("第 1 次没成：")
    assert isinstance(read, ToolReturnPart) and read.tool_call_id == _calls(rounds[0])[1].tool_call_id
    [offer] = _calls(rounds[1])
    assert offer.args_as_dict()["directions"] == [{"id": "d1", "title": "收得更冷"},
                                                   {"id": "d2", "title": "放出火气", "note": "让她当面顶回去"}]


def test_the_latest_two_rounds_are_counted_among_the_rounds_still_shown(seeded: Path, script: _Script) -> None:
    """「最近 2 轮」只数显示中的轮次（单 35 删了就不给 AI 看）：已经瘦了的那一轮，后面那一轮被删掉以后又算进最近 2 轮、原样发；撤回删除以后又瘦。
    变异点：数轮次时把已删除的也算上。"""
    client = TestClient(create_app(seeded))
    _say(seeded, script, "三年前那个点删掉", [[("propose_time_point", {"action": "remove", "id": "t0", "rationale": LONG_WHY})], "提了。"])
    [removal] = _items(client, 0)
    assert client.post("/change-items/adopt", json={"itemIds": [removal]}).json()["results"][0]["outcome"] == "adopted"
    _say(seeded, script, "接着说")
    _say(seeded, script, "再说一句")
    first = lambda: _answers(collab_module.load_history_rounds(seeded, T)[0])[0].content
    assert isinstance(first(), str)
    latest = client.get(f"/agent/threads/{T}").json()["rounds"][2]["id"]
    assert client.delete(f"/agent/threads/{T}/rounds/{latest}").status_code == 200
    assert isinstance(first(), dict)
    assert client.post(f"/agent/manage/threads/{T}/rounds/{latest}/restore").status_code == 200
    assert isinstance(first(), str)
