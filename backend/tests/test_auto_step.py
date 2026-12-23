"""自动模式（作者 10-21）的后端：「替作者走下一步」`POST /agent/threads/{thread_id}/auto-step`、自动那几轮的记账（`forwardedProps.auto`）、
开跑前的快照（`POST /history` 的 `before-auto`）。

对话用真的 `dispatch` 跑出来（方向是模型真调 `offer_directions` 给的），待处理提议走注册的 propose 工具记进清单，替身那一次换成 `FunctionModel`
（数它被问了几次）。
"""
from __future__ import annotations

import json
from collections.abc import AsyncIterator
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest
from pydantic_ai.exceptions import ModelHTTPError
from pydantic_ai.messages import (
    ModelMessage,
    ModelRequest,
    ModelResponse,
    ToolCallPart,
    ToolReturnPart,
    UserPromptPart,
)
from pydantic_ai.models.function import AgentInfo, DeltaToolCall, FunctionModel
from starlette.testclient import TestClient

import backend.agent as agent_module
from backend.app import create_app
from backend.auto_step import (
    AI_LIMIT,
    AUTHOR_LIMIT,
    INSTRUCTIONS_PATH,
    RECENT_ROUNDS,
    SILENT_REASON,
)
from backend.collab import set_global_lock
from backend.history import BEFORE_AUTO_LABEL
from backend.locks import toggle_lock
from backend.run_errors import RUN_ERROR_SENTENCES

THREAD = "auto-thread"
GOAL = "把第一章写完：沈砚夜巡遇到青绫纸那一段补出来"
DIRECTIONS = [{"id": "d1", "title": "先写巷口那人", "note": "从递信的人起笔"}, {"id": "d2", "title": "先写沈砚的犹豫", "note": ""}]


def _chat_model(*, offer_directions: bool = False) -> FunctionModel:
    """协作那一侧的模型：说一句话；`offer_directions` 时先给两个方向（真的工具调用），拿到结果再说话。"""

    async def stream(messages: list[ModelMessage], _info: AgentInfo) -> AsyncIterator[Any]:
        returned = any(isinstance(part, ToolReturnPart) for message in messages if isinstance(message, ModelRequest)
                       for part in message.parts)
        if offer_directions and not returned:
            yield {0: DeltaToolCall(name="offer_directions", json_args=json.dumps({"directions": DIRECTIONS}, ensure_ascii=False),
                                    tool_call_id="call-directions")}
            return
        yield "第一章还差巷口那一段。"

    return FunctionModel(stream_function=stream)


def _chat(client: TestClient, message: str, *, run_id: str, forwarded: dict[str, Any] | None = None) -> Any:
    body = {
        "threadId": THREAD, "runId": run_id, "messages": [{"id": f"m-{run_id}", "role": "user", "content": message}],
        "tools": [], "context": [], "forwardedProps": {"contextText": "", **(forwarded or {})},
    }
    headers = {"x-agent-thread-id": THREAD, "x-agent-focus": "{}", "content-type": "application/json"}
    return client.post("/agent/chat", headers=headers, content=json.dumps(body, ensure_ascii=False).encode())


class _Registry:
    def __init__(self) -> None:
        self.tools: dict[str, Any] = {}

    def tool(self, function: Any, *, name: str, sequential: bool = False, **_: Any) -> None:
        self.tools[name] = function


def _propose(package: Path, tool: str, **kwargs: Any) -> str:
    """走注册的 propose 工具记一条进这条对话的清单，回它的 id。"""
    registry = _Registry()
    agent_module._register_tools(registry)
    from backend.storage import load_work
    deps = agent_module.AgentDeps(work=load_work(package), now_time_id="t2", focus={}, package=str(package), thread_id=THREAD,
                                  round_id="round-proposals")
    result = registry.tools[tool](cast(Any, SimpleNamespace(deps=deps)), **{"rationale": "补齐第一章", **kwargs})
    assert "error" not in result, result
    return str(result["item"]["id"])


class _StandIn:
    """替身那一次的模型：回 `output`（交给 final_result 那个输出工具的参数）或者抛 `error`；记下每一次被问到的简报和说明。"""

    def __init__(self, output: dict[str, Any] | None = None, error: Exception | None = None) -> None:
        self.output, self.error = output, error
        self.briefs: list[str] = []
        self.instructions: list[str | None] = []

    def __call__(self, messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        request = messages[-1]
        assert isinstance(request, ModelRequest)
        self.briefs.append("".join(str(part.content) for part in request.parts if isinstance(part, UserPromptPart)))
        self.instructions.append(request.instructions)
        if self.error is not None:
            raise self.error
        return ModelResponse(parts=[ToolCallPart(tool_name=info.output_tools[0].name, args=self.output)])


@pytest.fixture
def book(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> tuple[Path, TestClient]:
    """一条对话：作者写了目标（第 0 步），AI 给了两个方向；清单里两条待处理（改第 1 章名、改第 3 章名），第 3 章随后被作者锁上。"""
    monkeypatch.setattr(agent_module, "configured_model", lambda *_: _chat_model(offer_directions=True))
    client = TestClient(create_app(seeded))
    assert _chat(client, GOAL, run_id="run-goal").status_code == 200
    return seeded, client


def _stand_in(monkeypatch: pytest.MonkeyPatch, model: _StandIn) -> list[int]:
    calls: list[int] = []

    def counted(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        calls.append(1)
        return model(messages, info)

    monkeypatch.setattr(agent_module, "configured_model", lambda *_: FunctionModel(function=counted))
    return calls


def _step(client: TestClient, step: int = 1, **extra: Any) -> Any:
    body = {"goal": GOAL, "runId": "auto-1", "step": step, "maxSteps": None, "agentChoice": None, **extra}
    return client.post(f"/agent/threads/{THREAD}/auto-step", json=body)


def _rounds(client: TestClient) -> list[dict[str, Any]]:
    response = client.get(f"/agent/threads/{THREAD}")
    assert response.status_code == 200
    return cast(list[dict[str, Any]], response.json()["rounds"])


SAY = {"kind": "say", "text": "按「先写巷口那人」这个方向写", "chosenDirectionId": "d1"}


def test_the_stand_in_sees_the_locked_proposal_marked_and_what_it_adopts_there_is_dropped(
    book: tuple[Path, TestClient], monkeypatch: pytest.MonkeyPatch,
) -> None:
    package, client = book
    # 全部 69 类收官（order-adopt-b6）：合章也在后端当场写，回包带 result，记进对话的那一份不带 result；锁着的照旧滤进 dropped。
    free = _propose(package, "propose_chapter_structure", action="merge", ids=["c1", "c2"], keep_id="c1")
    locked = _propose(package, "propose_chapter_structure", action="merge", ids=["c3", "c4"], keep_id="c3")
    toggle_lock(package, "chapter", "c3")
    stand_in = _StandIn({"decisions": [{"itemId": free, "decision": "adopt"}, {"itemId": locked, "decision": "adopt"},
                                       {"itemId": "no-such-item", "decision": "reject"}], "next": SAY})
    calls = _stand_in(monkeypatch, stand_in)

    response = _step(client)
    assert response.status_code == 200, response.text
    body = response.json()
    # 变异点：锁着的不滤，这里多一条锁着的那一个 id。
    recorded_decisions = [{k: v for k, v in one.items() if k != "result"} for one in body["decisions"]]
    assert recorded_decisions == [{"itemId": free, "decision": "adopt"}]
    assert body["decisions"][0]["result"]["outcome"] == "adopted"
    dropped = {one["itemId"]: one["why"] for one in body["dropped"]}
    assert set(dropped) == {locked, "no-such-item"}
    assert "『第3章「青绫纸」』已经由作者锁定（定版）" in dropped[locked]
    assert dropped["no-such-item"] == "不在这条对话的待处理清单里"
    assert body["next"] == SAY and body["runId"] == "auto-1" and body["step"] == 1
    assert len(calls) == 1

    # 交给模型的：替身说明是那个文本文件，简报里锁着的那一条标着锁、没锁的标没锁，方向带 id 和说法，目标在。
    assert stand_in.instructions == [INSTRUCTIONS_PATH.read_text(encoding="utf-8").strip()]
    brief = stand_in.briefs[0]
    lines = {line.split("；")[0]: line for line in brief.splitlines() if line.startswith("- id=")}
    assert lines[f"- id={locked}"].endswith("锁着（不能采纳、也不能放弃）：『第3章「青绫纸」』已经由作者锁定（定版），只能读，不能改；别再对它提议。")
    assert lines[f"- id={free}"].endswith("；没锁")
    assert "- id=d1：先写巷口那人——从递信的人起笔" in brief and "- id=d2：先写沈砚的犹豫" in brief
    assert GOAL in brief and "现在是第 1 步，不限步数。" in brief

    # 读对话时这一步挂在最后一轮后面，存盘的 decisions 不带 result；未锁的 free 已在后端采纳，锁着的 locked 仍待处理。
    steps = _rounds(client)[-1]["autoSteps"]
    assert [(one["decisions"], one["dropped"], one["next"], one["error"]) for one in steps] == [
        (recorded_decisions, body["dropped"], SAY, None),
    ]
    from backend.change_set import list_pending_thread_items
    assert {item["id"] for item in list_pending_thread_items(str(package), THREAD)} == {locked}


def test_the_same_item_decided_twice_keeps_only_the_first(book: tuple[Path, TestClient], monkeypatch: pytest.MonkeyPatch) -> None:
    """模型对同一条先采纳、再放弃：只认第一次（采纳），第二次进 `dropped`。"""
    package, client = book
    item = _propose(package, "propose_chapter_structure", action="merge", ids=["c1", "c2"], keep_id="c1")
    _stand_in(monkeypatch, _StandIn({"decisions": [{"itemId": item, "decision": "adopt"}, {"itemId": item, "decision": "reject"}],
                                     "next": SAY}))
    body = _step(client).json()
    # 变异点：去掉「同一条拍了两次只认第一次」，这里 adopt、reject 两条都在。
    assert [{k: v for k, v in one.items() if k != "result"} for one in body["decisions"]] == [{"itemId": item, "decision": "adopt"}]
    assert body["decisions"][0]["result"]["outcome"] == "adopted"
    assert body["dropped"] == [{"itemId": item, "why": "同一条拍了两次，只认第一次"}]


def test_a_stored_read_only_mode_no_longer_holds_the_stand_in_back(
    book: tuple[Path, TestClient], monkeypatch: pytest.MonkeyPatch,
) -> None:
    """~~全局锁定开着：采纳的一律进 `dropped`（「只读锁定中」），简报里多那一句~~：10-27 起全自动模式是三个模式里的一档（单子 order-be-ai-modes），
    它跑的时候不管书里存的是哪一档都照允许修改·连贯放行，「自动 + 只读」这个组合没了。书里存着只读锁定：替身简报与 settle 照常放行、只滤逐条锁着的（报它自己那一句），
    简报里没有「只读锁定中」那一句（注：全部 69 类走后端后，`adopt_items` 写前闸门仍守 `readonly`，因此第一趟 `free` 未落盘，换回允许修改后再跑同一步简报逐字一样并真采纳）。"""
    package, client = book
    free = _propose(package, "propose_chapter_structure", action="merge", ids=["c1", "c2"], keep_id="c1")
    other = _propose(package, "propose_chapter_structure", action="merge", ids=["c5", "c6"], keep_id="c5")
    locked = _propose(package, "propose_chapter_structure", action="merge", ids=["c3", "c4"], keep_id="c3")
    toggle_lock(package, "chapter", "c3")
    decisions = [{"itemId": free, "decision": "adopt"}, {"itemId": other, "decision": "reject"},
                 {"itemId": locked, "decision": "reject"}]
    locked_why = "『第3章「青绫纸」』已经由作者锁定（定版），只能读，不能改；别再对它提议。"

    set_global_lock(package, True)
    on = _StandIn({"decisions": decisions, "next": SAY})
    _stand_in(monkeypatch, on)
    body = _step(client).json()
    assert [{k: v for k, v in one.items() if k != "result"} for one in body["decisions"]] == [
        {"itemId": free, "decision": "adopt"}, {"itemId": other, "decision": "reject"},
    ]
    assert body["decisions"][0]["result"]["code"] == "readonly"
    assert body["dropped"] == [{"itemId": locked, "why": locked_why}]
    assert "只读锁定" not in on.briefs[0]
    lines = {line.split("；")[0]: line for line in on.briefs[0].splitlines() if line.startswith("- id=")}
    assert lines[f"- id={locked}"].endswith(f"锁着（不能采纳、也不能放弃）：{locked_why}")
    assert lines[f"- id={free}"].endswith("；没锁")

    set_global_lock(package, False)
    off = _StandIn({"decisions": decisions, "next": SAY})
    _stand_in(monkeypatch, off)
    body = _step(client).json()
    assert [{k: v for k, v in one.items() if k != "result"} for one in body["decisions"]] == [
        {"itemId": free, "decision": "adopt"}, {"itemId": other, "decision": "reject"},
    ]
    assert body["decisions"][0]["result"]["outcome"] == "adopted"
    assert body["dropped"] == [{"itemId": locked, "why": locked_why}]
    assert off.briefs[0] == on.briefs[0]


@pytest.mark.parametrize(("next_step", "expected"), [
    (SAY, SAY),
    ({"kind": "say", "text": "先写沈砚的犹豫，短一点", "chosenDirectionId": "d9"},
     {"kind": "say", "text": "先写沈砚的犹豫，短一点", "chosenDirectionId": None}),  # 不是上一轮给的方向：当没点
    ({"kind": "stop", "reason": "第一章补完了"}, {"kind": "stop", "reason": "第一章补完了"}),
    ({"kind": "say", "text": "  \n ", "chosenDirectionId": "d1"}, {"kind": "stop", "reason": SILENT_REASON}),
    ({"kind": "say", "text": None}, {"kind": "stop", "reason": SILENT_REASON}),
], ids=["say-with-direction", "say-unknown-direction", "stop-with-reason", "blank-text-stops", "no-text-stops"])
def test_the_next_step_is_say_with_a_direction_or_stop_with_a_reason(
    book: tuple[Path, TestClient], monkeypatch: pytest.MonkeyPatch, next_step: dict[str, Any], expected: dict[str, Any],
) -> None:
    _, client = book
    _stand_in(monkeypatch, _StandIn({"decisions": [], "next": next_step}))
    response = _step(client)
    assert response.status_code == 200, response.text
    # 变异点：空 text 不当停，这里是一条 say。
    assert response.json()["next"] == expected
    assert _rounds(client)[-1]["autoSteps"][-1]["next"] == expected


@pytest.mark.parametrize("output", [
    {"decisions": [], "next": {"kind": "go", "text": "继续"}},
    {"decisions": []},
    {"decisions": "adopt all", "next": SAY},
], ids=["unknown-kind", "no-next", "decisions-not-a-list"])
def test_a_malformed_reply_is_a_failure_and_the_model_is_asked_once(
    book: tuple[Path, TestClient], monkeypatch: pytest.MonkeyPatch, output: dict[str, Any],
) -> None:
    _, client = book
    calls = _stand_in(monkeypatch, _StandIn(output))
    response = _step(client)
    assert response.status_code == 502, response.text
    body = response.json()
    assert body["error"] == "auto_step_failed" and body["code"] is None and body["message"] is None
    assert "UnexpectedModelBehavior" in body["detail"] and "Exceeded maximum output retries (0)" in body["detail"]
    # 不重试：第一次不合格就停，模型只被问了一次。
    assert len(calls) == 1
    recorded = _rounds(client)[-1]["autoSteps"][-1]
    assert recorded["next"] is None and recorded["error"] == {key: body[key] for key in ("code", "message", "detail")}


def test_a_provider_error_says_the_friendly_sentence(book: tuple[Path, TestClient], monkeypatch: pytest.MonkeyPatch) -> None:
    _, client = book
    calls = _stand_in(monkeypatch, _StandIn(error=ModelHTTPError(401, "m", {"error": {"message": "invalid api key"}})))
    response = _step(client)
    assert response.status_code == 502, response.text
    body = response.json()
    assert body["code"] == "provider_auth" and body["message"] == RUN_ERROR_SENTENCES["provider_auth"]
    assert "status=401" in body["detail"]
    assert len(calls) == 1


def test_past_the_last_step_it_stops_without_asking_the_model(book: tuple[Path, TestClient], monkeypatch: pytest.MonkeyPatch) -> None:
    _, client = book
    calls = _stand_in(monkeypatch, _StandIn({"decisions": [], "next": SAY}))
    response = _step(client, step=4, maxSteps=3)
    assert response.status_code == 200, response.text
    assert response.json()["next"] == {"kind": "stop", "reason": "已经走满 3 步"}
    assert calls == []
    assert _step(client, step=3, maxSteps=3).json()["next"] == SAY
    assert len(calls) == 1


def test_the_brief_keeps_the_recent_rounds_clipped(book: tuple[Path, TestClient], monkeypatch: pytest.MonkeyPatch) -> None:
    """最近 4 轮；作者的话只留前 300 字，AI 的回复只留最后 1200 字。"""
    _, client = book
    long_reply = "前" * 500 + "尾" * AI_LIMIT

    async def stream(messages: list[ModelMessage], _info: AgentInfo) -> AsyncIterator[Any]:
        yield long_reply

    monkeypatch.setattr(agent_module, "configured_model", lambda *_: FunctionModel(stream_function=stream))
    for number in range(RECENT_ROUNDS):
        assert _chat(client, f"第{number}句" + "长" * AUTHOR_LIMIT, run_id=f"run-{number}").status_code == 200
    stand_in = _StandIn({"decisions": [], "next": SAY})
    _stand_in(monkeypatch, stand_in)
    assert _step(client).status_code == 200
    brief = stand_in.briefs[0]
    assert GOAL not in brief.split("最近", 1)[1]  # 第 0 步那一轮已经不在最近 4 轮里
    assert brief.count("【第 ") == 2 * RECENT_ROUNDS
    assert f"【第 5 轮 · 作者】第3句{'长' * (AUTHOR_LIMIT - 3)}…" in brief
    assert f"【第 5 轮 · AI】…{'尾' * AI_LIMIT}" in brief and "前前" not in brief
    assert "AI 上一轮没有给方向。" in brief


def test_the_request_is_checked(book: tuple[Path, TestClient], monkeypatch: pytest.MonkeyPatch) -> None:
    _, client = book
    calls = _stand_in(monkeypatch, _StandIn({"decisions": [], "next": SAY}))
    for bad in ({"goal": "  "}, {"step": 0}, {"step": True}, {"step": "1"}, {"maxSteps": 0}, {"runId": ""}, {"extra": 1},
                {"agentChoice": {"model": ""}}, {"agentChoice": {"model": None, "reasoningEffort": "huge"}}):
        assert _step(client, **bad).status_code == 422, bad
    assert client.post("/agent/threads/no-such-thread/auto-step",
                       json={"goal": GOAL, "runId": "a", "step": 1}).status_code == 404
    assert calls == []
    # 带了开跑那一刻选的模型：照它（`configured_model(choice)`）。
    assert _step(client, agentChoice={"model": None, "reasoningEffort": None}).status_code == 200


@pytest.mark.parametrize("auto", [
    {"runId": "auto-1"}, {"step": 1}, {"runId": "auto-1", "step": 0}, {"runId": "auto-1", "step": True},
    {"runId": "", "step": 1}, {"runId": "auto-1", "step": "1"}, {"runId": "auto-1", "step": 1, "by": "ai"}, "auto-1", None,
], ids=lambda value: json.dumps(value))
def test_an_auto_mark_of_the_wrong_shape_is_refused(book: tuple[Path, TestClient], auto: Any) -> None:
    _, client = book
    response = _chat(client, "接着写", run_id="run-bad", forwarded={"auto": auto})
    assert response.status_code == 422, response.text
    assert "forwardedProps.auto" in response.json()["detail"]
    assert len(_rounds(client)) == 1


def test_an_auto_round_is_stored_and_read_back_and_an_author_round_is_not_marked(
    book: tuple[Path, TestClient], monkeypatch: pytest.MonkeyPatch,
) -> None:
    _, client = book
    _stand_in(monkeypatch, _StandIn({"decisions": [], "next": SAY}))
    assert _step(client).status_code == 200
    monkeypatch.setattr(agent_module, "configured_model", lambda *_: _chat_model())
    response = _chat(client, SAY["text"], run_id="run-auto-1",
                     forwarded={"auto": {"runId": "auto-1", "step": 1}, "chosenDirectionId": "d1"})
    assert response.status_code == 200, response.text
    rounds = _rounds(client)
    # 变异点：auto 不存，这里第二轮是 None。
    assert [one["auto"] for one in rounds] == [None, {"runId": "auto-1", "step": 1}]
    assert [len(one["autoSteps"]) for one in rounds] == [1, 0]
    assert rounds[1]["userMessage"] == SAY["text"]


def test_deleting_rounds_and_threads_that_carry_auto_records_hides_them(
    book: tuple[Path, TestClient], monkeypatch: pytest.MonkeyPatch,
) -> None:
    _, client = book
    _stand_in(monkeypatch, _StandIn({"decisions": [], "next": SAY}))
    assert _step(client).status_code == 200
    monkeypatch.setattr(agent_module, "configured_model", lambda *_: _chat_model())
    assert _chat(client, SAY["text"], run_id="run-auto-1", forwarded={"auto": {"runId": "auto-1", "step": 1}}).status_code == 200
    first, second = (one["id"] for one in _rounds(client))
    # 替身那一步挂在第一轮上、自动那一格挂在第二轮上。~~删哪一轮都得先删它们（外键）~~：单 35 起删一轮 / 整条是挪进「已删除」、一样不删，
    # 这几行跟着留着；协作栏里看不见。
    assert client.delete(f"/agent/threads/{THREAD}/rounds/{first}").status_code == 200
    assert [one["id"] for one in _rounds(client)] == [second]
    assert client.delete(f"/agent/threads/{THREAD}").status_code == 200
    assert client.get(f"/agent/threads/{THREAD}").status_code == 404


def test_the_before_auto_snapshot_is_labelled_by_the_backend(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    response = client.post("/history", json={"source": "before-auto"})
    assert response.status_code == 200, response.text
    assert response.json()["label"] == BEFORE_AUTO_LABEL == "全自动模式开始前"
    assert client.post("/history", json={"source": "before-auto", "label": "我自己起的名"}).status_code == 422
    assert [row["label"] for row in client.get("/history").json()] == ["全自动模式开始前"]


def test_the_stand_in_call_is_counted_in_usage(book: tuple[Path, TestClient], monkeypatch: pytest.MonkeyPatch) -> None:
    """用量（EXPORTUSE）：替身问一次模型记一行 `spend_record`（auto_step）；失败的那一次没回用量、不记。变异点：替身那一次不记。"""
    import sqlite3

    package, client = book
    _stand_in(monkeypatch, _StandIn({"decisions": [], "next": SAY}))
    assert _step(client).status_code == 200
    failing = _StandIn({"decisions": [], "next": SAY})
    failing.error = ModelHTTPError(status_code=500, model_name="x")
    _stand_in(monkeypatch, failing)
    assert _step(client, step=2).status_code == 502
    conn = sqlite3.connect(package / "collab.sqlite3")
    try:
        rows = conn.execute("SELECT kind, model, calls, input_tokens, output_tokens FROM spend_record").fetchall()
    finally:
        conn.close()
    assert len(rows) == 1
    kind, model, calls, input_tokens, output_tokens = rows[0]
    assert (kind, model, calls) == ("auto_step", "function:counted:", 1)
    assert input_tokens > 0 and output_tokens > 0
