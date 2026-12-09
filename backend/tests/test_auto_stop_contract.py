"""全自动模式里点「停止」要停得住（单子 order-be-auto-stop，EXP-BATCH5 单 23 · R3）：后端这几处等于 `contracts/auto-stop.json`。

前端那一半（点停止时发 stop、停下的那一步怎么认、聊天停下以后等这一轮收完再接书）照同一份认。这里只钉后端，而且每一条都拿代码真造的东西比
合同那一行（OpenAPI 里的路由和模型、真路由打出来的回包、真记下的那一步），不拿合同比合同。行为本身（停得住、等不等、记成什么）由
`test_auto_stop.py` 用写死的字守：只动合同红在这里，只动代码两边都红。
"""
from __future__ import annotations

import json
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any, get_args

import pytest
from fastapi.testclient import TestClient

import backend.agent as agent_module
from backend import auto_stop
from backend.app import create_app
from backend.routes.collab import AgentAutoStep, AutoStepAuthorStopped, AutoStepResponse

ROOT = Path(__file__).resolve().parents[2]
CONTRACT: dict[str, Any] = json.loads((ROOT / "contracts" / "auto-stop.json").read_text(encoding="utf-8"))
THREAD = "auto-stop-contract"


def _fields(spec: dict[str, Any], schema: dict[str, Any]) -> set[str]:
    name = schema["$ref"].rsplit("/", 1)[-1]
    return set(spec["components"]["schemas"][name]["properties"])


def _operation(client: TestClient, part: dict[str, Any]) -> dict[str, Any]:
    spec = client.app.openapi()  # type: ignore[attr-defined]
    assert part["path"] in spec["paths"], f"OpenAPI 里没有 {part['path']}"
    assert part["method"] in spec["paths"][part["path"]], f"{part['path']} 没有 {part['method']}"
    return {"spec": spec, "op": spec["paths"][part["path"]][part["method"]]}


def _chat_once(client: TestClient, monkeypatch: pytest.MonkeyPatch, run_id: str) -> None:
    """这条对话先有一轮（协作库建起来、`round_usage` 里有这一轮的 runId）。"""
    from pydantic_ai.models.function import FunctionModel

    async def stream(_messages: Any, _info: Any) -> AsyncIterator[str]:
        yield "好的。"

    monkeypatch.setattr(agent_module, "configured_model", lambda *_: FunctionModel(stream_function=stream))
    response = client.post(
        "/agent/chat", headers={"x-agent-thread-id": THREAD, "x-agent-focus": "{}", "content-type": "application/json"},
        content=json.dumps({"threadId": THREAD, "runId": run_id, "messages": [{"id": "m1", "role": "user", "content": "说一句"}],
                            "tools": [], "context": [], "forwardedProps": {"contextText": ""}}).encode(),
    )
    assert response.status_code == 200, response.text


def test_the_stop_route_takes_the_body_and_answers_the_shape_in_the_contract(seeded: Path) -> None:
    stop = CONTRACT["stop"]
    client = TestClient(create_app(seeded))
    found = _operation(client, stop)
    spec, op = found["spec"], found["op"]
    assert _fields(spec, op["requestBody"]["content"]["application/json"]["schema"]) == set(stop["body"])
    assert _fields(spec, op["responses"]["200"]["content"]["application/json"]["schema"]) == set(stop["response"])
    answer = client.request(stop["method"], stop["path"].format(thread_id=THREAD), json={"runId": "auto-contract"})
    assert answer.status_code == 200, answer.text
    assert set(answer.json()) == set(stop["response"])
    assert answer.json()["stopped"] is True and answer.json()["adopted"] == []
    assert auto_stop.STOP_WAIT_SECONDS == stop["waitSeconds"]


def test_the_stopped_step_kind_and_sentences_are_the_ones_in_the_contract() -> None:
    step = CONTRACT["stoppedStep"]
    assert get_args(AutoStepAuthorStopped.model_fields["kind"].annotation) == (step["nextKind"],)
    assert (auto_stop.STOPPED_KIND, auto_stop.STOPPED_REASON, auto_stop.STOPPED_WHY) == (step["nextKind"], step["reason"], step["droppedWhy"])
    # auto-step 回包和读对话那一份的 `next` 都认这一种（判别字段是 kind）。
    stopped = {"kind": step["nextKind"], "reason": step["reason"]}
    reply = AutoStepResponse.model_validate({"runId": "r", "step": 1, "decisions": [], "dropped": [], "next": stopped, "autoRetry": None})
    record = AgentAutoStep.model_validate({"runId": "r", "step": 1, "goal": "g", "decisions": [], "dropped": [], "next": stopped,
                                          "error": None, "createdAt": "2026-11-05T00:00:00+00:00"})
    assert isinstance(reply.next, AutoStepAuthorStopped) and isinstance(record.next, AutoStepAuthorStopped)


def test_a_step_asked_after_the_stop_is_answered_and_recorded_the_way_the_contract_says(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """真停一次、真来问一次：回包的 `next` 和读对话时带回去的那一步，都是合同里那一种（`sameRunAgain`：不问模型，decisions、dropped 都是空的）。"""
    step = CONTRACT["stoppedStep"]
    client = TestClient(create_app(seeded))
    _chat_once(client, monkeypatch, "run-contract")
    asked: list[int] = []

    def stand_in(_messages: Any, _info: Any) -> Any:
        asked.append(1)
        raise AssertionError("停了以后不该再问模型")

    from pydantic_ai.models.function import FunctionModel
    monkeypatch.setattr(agent_module, "configured_model", lambda *_: FunctionModel(function=stand_in))
    stop = CONTRACT["stop"]
    assert client.request(stop["method"], stop["path"].format(thread_id=THREAD), json={"runId": "auto-contract-2"}).status_code == 200
    answer = client.post(f"/agent/threads/{THREAD}/auto-step",
                         json={"goal": "g", "runId": "auto-contract-2", "step": 1, "maxSteps": None, "agentChoice": None})
    assert answer.status_code == 200, answer.text
    stopped = {"kind": step["nextKind"], "reason": step["reason"]}
    assert (answer.json()["next"], answer.json()["decisions"], answer.json()["dropped"]) == (stopped, [], [])
    [recorded] = [one for round_ in client.get(f"/agent/threads/{THREAD}").json()["rounds"] for one in round_["autoSteps"]]
    assert (recorded["next"], recorded["decisions"], recorded["dropped"]) == (stopped, [], [])
    assert asked == []


def test_the_settled_route_answers_the_shape_in_the_contract(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    settled = CONTRACT["settled"]
    client = TestClient(create_app(seeded))
    found = _operation(client, settled)
    assert _fields(found["spec"], found["op"]["responses"]["200"]["content"]["application/json"]["schema"]) == set(settled["response"])
    _chat_once(client, monkeypatch, "run-contract")
    answer = client.request(settled["method"], settled["path"].format(thread_id=THREAD, run_id="run-contract"))
    assert answer.status_code == 200, answer.text
    assert set(answer.json()) == set(settled["response"])
    assert answer.json()["runId"] == "run-contract" and answer.json()["settled"] is True
    assert agent_module.RUN_SETTLE_SECONDS == settled["waitSeconds"]
