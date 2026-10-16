"""「给方向」自带一项「其他：我自己说」（作者 09-28：「用户可以输入自己想要的。这个参数不需要工具调用时提供，
而是自带的」）。

作者选「其他」写了一段话：前端把那段话原样当这一轮的消息发来，`forwardedProps.customDirection` 是 true。
后端在开场指令里说清：这就是作者自己的要求，照它动手，别再给方向。只认 JSON 的 true。
模型收到什么，走产品入口 `agent.dispatch`，在 httpx2 传输层截发给服务商的请求来看。
"""
from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

import pytest

import backend.agent as agent_module

from .test_partial_round import _openai_model_capturing

CUSTOM = "作者没有选 offer_directions 给的那几个方向，这一轮说的话就是作者自己的要求：照它直接动手（该提议就提议），不要再调 offer_directions 给方向。"
CHOSEN = "作者这一轮选定的方向 id："
AUTHOR_TEXT = "别给方向了，直接把第一段改成雨夜里的对峙"


def _system_text(package: Path, monkeypatch: pytest.MonkeyPatch, forwarded: dict[str, Any]) -> tuple[str, list[dict[str, Any]]]:
    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _openai_model_capturing(requests))

    async def run() -> str:
        from starlette.requests import Request

        body = json.dumps({
            "threadId": "direction-thread", "runId": "direction-run",
            "messages": [{"id": "msg", "role": "user", "content": AUTHOR_TEXT}],
            "tools": [], "context": [], "forwardedProps": {"contextText": "", **forwarded},
        }, ensure_ascii=False).encode()
        received = 0

        async def receive() -> dict[str, object]:
            nonlocal received
            received += 1
            if received == 1:
                return {"type": "http.request", "body": body, "more_body": False}
            await asyncio.sleep(3600)
            return {"type": "http.request", "body": b"", "more_body": False}

        request = Request({"type": "http", "method": "POST", "path": "/agent/chat", "headers": [(b"content-type", b"application/json")], "query_string": b""}, receive)
        response = await agent_module.dispatch(request, str(package), thread_id="direction-thread", now_time_id="t1", focus={})
        return "".join([chunk.decode() if isinstance(chunk, bytes) else chunk async for chunk in response.body_iterator])

    stream = asyncio.run(run())
    assert "RUN_FINISHED" in stream and "RUN_ERROR" not in stream
    [sent] = requests
    system = "\n".join(m["content"] for m in sent["messages"] if m["role"] == "system")
    return system, sent["messages"]


def test_custom_direction_tells_the_model_to_act_on_the_authors_own_words(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    system, messages = _system_text(seeded, monkeypatch, {"customDirection": True})
    assert CUSTOM in system
    assert CHOSEN not in system
    # 作者的话原样发出去，没被改写。~~user 消息只有这一句~~——2026-10-05 起新对话第一轮作者那句前面多一条开场盘点
    # （`agent.opening_inventory`，服务端放的，不是作者的话），这里把它单独认出来：它就是那一份盘点，其余 user 消息只有作者这一句。
    from backend.storage import load_work
    users = [m["content"] for m in messages if m["role"] == "user"]
    assert users == [agent_module.opening_inventory(load_work(seeded)), AUTHOR_TEXT]


def test_custom_direction_wins_over_a_chosen_direction_id(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    system, _ = _system_text(seeded, monkeypatch, {"customDirection": True, "chosenDirectionId": "d1"})
    assert CUSTOM in system
    assert CHOSEN not in system


@pytest.mark.parametrize("forwarded", [{}, {"customDirection": False}, {"customDirection": "true"}, {"customDirection": 1}, {"customDirection": None}],
                         ids=["absent", "false", "string-true", "one", "null"])
def test_anything_but_json_true_is_not_a_custom_direction(seeded: Path, monkeypatch: pytest.MonkeyPatch, forwarded: dict[str, Any]) -> None:
    system, _ = _system_text(seeded, monkeypatch, forwarded)
    assert CUSTOM not in system


def test_a_chosen_direction_still_reads_as_before(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    system, _ = _system_text(seeded, monkeypatch, {"chosenDirectionId": "d2"})
    assert f"{CHOSEN}d2" in system
    assert CUSTOM not in system


def test_offer_directions_says_the_author_can_write_their_own() -> None:
    agent_module._agent = None
    tool = agent_module._get_agent()._function_toolset.tools["offer_directions"].tool_def
    assert "作者也可以不选、自己写要求（界面自带这一项），所以方向给 2–3 个就够，不用凑一个「其他」。" in (tool.description or "")
