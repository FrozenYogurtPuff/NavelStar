"""交接写正文的用量和模型（单子 order-be-writer-model 第 4 节；作者 10-15「看似生效实则还在用之前模型」——这一处要让作者看得出来）。

- 这一轮的 `writer`（`GET /agent/threads/{id}` 每一轮、`GET …/runs/{run_id}/meta`）是正文模型那几次的真数；`usage` 照旧只算对话模型自己的。
- 进行中那一行（`LIVE_USAGE_EVENT`）带 `writer`：正文模型写的那一会儿接着报（`writing` 先真后假），不是等工具回来才一次报完。

造法同 `test_writer_handoff.py`：走产品入口，用产品的模型类，只在 httpx 那一层截。
"""
from __future__ import annotations

import asyncio
import json
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import httpx2
import pytest
from fastapi.testclient import TestClient

import backend.agent as agent_module
from backend.app import create_app
from backend.collab import load_thread

from .test_writer_handoff import (
    AUTHOR,
    CHAT,
    PEN,
    THREAD,
    WRITER_USAGE,
    Providers,
    _chunk,
    _handoff,
    _post,
    _settings,
    _sse,
    fresh_provider_memory,
    make_book,
)

CHAT_USAGE: dict[str, Any] = {"prompt_tokens": 1000, "completion_tokens": 40, "prompt_tokens_details": {"cached_tokens": 800}}


@pytest.fixture(autouse=True)
def _fresh_provider_memory(monkeypatch: pytest.MonkeyPatch) -> None:
    fresh_provider_memory(monkeypatch)


@pytest.fixture
def book(tmp_path: Path) -> Path:
    return make_book(tmp_path)


def _round(package: Path) -> dict[str, Any]:
    thread = load_thread(package, THREAD)
    assert thread is not None and len(thread["rounds"]) == 1
    return thread["rounds"][0]


def _meta(package: Path, run: str = "run-1") -> dict[str, Any]:
    response = TestClient(create_app(package)).get(f"/agent/threads/{THREAD}/runs/{run}/meta")
    assert response.status_code == 200, response.text
    return response.json()


@pytest.mark.parametrize("chosen", [True, False], ids=["writer-chosen", "chat-model-writes"])
def test_the_rounds_writer_is_the_writer_models_own_numbers_and_usage_stays_the_chat_models(
    book: Path, monkeypatch: pytest.MonkeyPatch, chosen: bool,
) -> None:
    _settings(writer={"profileId": "b", "profileName": "档案乙", "model": PEN, "reasoningEffort": "xhigh"} if chosen else None)
    providers = Providers([[("write_prose", _handoff())], "写好了。"], ["沈砚推门出去。"], chat_usage=CHAT_USAGE)
    providers.install(monkeypatch)
    _post(book)
    one = _round(book)
    writer = one["writer"]
    assert writer["calls"] == 1 and writer["elapsedMs"] >= 0
    assert (writer["inputTokens"], writer["outputTokens"], writer["cacheReadTokens"], writer["cacheWriteTokens"]) == (
        WRITER_USAGE["prompt_tokens"], WRITER_USAGE["completion_tokens"], WRITER_USAGE["prompt_tokens_details"]["cached_tokens"], None,
    )
    if chosen:
        assert (writer["profileName"], writer["model"], writer["reasoningEffort"], writer["usesChatModel"]) == ("档案乙", PEN, "xhigh", False)
    else:
        assert (writer["profileName"], writer["model"], writer["reasoningEffort"], writer["usesChatModel"]) == ("档案甲", CHAT, "high", True)
    # `usage` 只算对话模型那两次（没交接时也是这个口径）：交接那一次的 9000 / 300 不算进去。
    usage = one["usage"]
    assert usage["requests"] == 2
    assert (usage["inputTokens"], usage["outputTokens"], usage["cacheReadTokens"]) == (2000, 80, 1600)
    # 气泡底下读的 meta 和整条对话里那一轮一样。
    meta = _meta(book)
    assert meta["writer"] == writer and meta["usage"] == usage


def test_a_round_without_a_handoff_has_no_writer(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _settings()
    Providers(["好。"], [], chat_usage=CHAT_USAGE).install(monkeypatch)
    _post(book)
    assert _round(book)["writer"] is None
    assert _meta(book)["writer"] is None


def test_two_handoffs_add_up(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _settings()
    providers = Providers([[("write_prose", _handoff())], [("write_prose", _handoff(goal="接着写。"))], "两段。"], ["第一段。", "第二段。"])
    providers.install(monkeypatch)
    _post(book)
    writer = _round(book)["writer"]
    assert writer["calls"] == 2
    assert (writer["inputTokens"], writer["outputTokens"]) == (2 * WRITER_USAGE["prompt_tokens"], 2 * WRITER_USAGE["completion_tokens"])


# ---------------------------------------------------------------------------
# 进行中那一行
# ---------------------------------------------------------------------------


class SlowWriter:
    """没选正文模型：对话、交接都打到这一个。交接的回包一块一块流（每块 60ms、20 块，最后一块带用量），流的时候记下已经流了几块。"""

    BLOCKS = 20

    def __init__(self) -> None:
        self.sent = 0
        self.finished = False
        self.chats = 0

    async def _body(self) -> AsyncIterator[bytes]:
        yield _chunk(CHAT, {"role": "assistant", "content": ""}).encode()
        for index in range(self.BLOCKS):
            yield _chunk(CHAT, {"content": f"第{index}块，沈砚往前走了一步。"}).encode()
            self.sent += 1
            await asyncio.sleep(0.06)
        # 收尾那一块之前记「流完了」：读的那一头读到 [DONE] 就不再往下要，这个生成器不会再被唤醒。
        self.finished = True
        yield (_chunk(CHAT, {}, "stop") + _chunk(CHAT, None, usage=WRITER_USAGE) + "data: [DONE]\n\n").encode()

    def handler(self, request: httpx2.Request) -> httpx2.Response:
        body = json.loads(request.content)
        if "tools" not in body:
            return httpx2.Response(200, headers={"content-type": "text/event-stream"}, content=self._body())
        self.chats += 1
        if self.chats > 1:
            return _sse(_chunk(CHAT, {"role": "assistant", "content": "写好了。"}) + _chunk(CHAT, {}, "stop") + "data: [DONE]\n\n")
        calls = [{"index": 0, "id": "call-0001", "type": "function",
                  "function": {"name": "write_prose", "arguments": json.dumps(_handoff(), ensure_ascii=False)}}]
        return _sse(_chunk(CHAT, {"role": "assistant", "tool_calls": calls}) + _chunk(CHAT, {}, "tool_calls") + "data: [DONE]\n\n")


def test_the_live_line_keeps_moving_while_the_writer_writes(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """正文模型写的那一会儿，进行中那一行接着报：`writer.writing` 是真的、`chars` 往上涨、↓ 按字估（`outputEstimated`），而且是**流着的时候**
    就到了（那一刻服务商那头还没流完），不是等工具回来一次报完；写完那一份 `writing` 是假的、↓ 换成服务商报的真数。`usage` 里没有正文模型的字。"""
    from .test_partial_round import _response

    _settings()
    writer = SlowWriter()
    monkeypatch.setattr(agent_module, "configured_model", lambda *args: Providers.model(CHAT, writer.handler, "http://chat/v1"))
    monkeypatch.setattr(agent_module, "LIVE_USAGE_EVERY", 0.1)
    monkeypatch.setattr("backend.tests.test_partial_round.THREAD", THREAD)
    seen: list[tuple[dict[str, Any], int, bool]] = []

    async def run() -> None:
        response = await _response(book, "run-live", AUTHOR)
        buffer = ""
        async for chunk in response.body_iterator:
            buffer += chunk.decode() if isinstance(chunk, bytes) else chunk
            while "\n\n" in buffer:
                event, buffer = buffer.split("\n\n", 1)
                for line in event.splitlines():
                    if line.startswith("data: "):
                        value = json.loads(line[6:])
                        if value.get("type") == "CUSTOM" and value.get("name") == agent_module.LIVE_USAGE_EVENT:
                            seen.append((value["value"], writer.sent, writer.finished))

    asyncio.run(run())
    writing = [(snapshot["writer"], sent, finished) for snapshot, sent, finished in seen
               if snapshot["writer"] is not None and snapshot["writer"]["writing"]]
    assert seen[0][0]["writer"] is None
    # 流着的时候就到了：有几份是在服务商流完之前收到的、那时已经流过来一些字。
    midway = [(one, sent) for one, sent, finished in writing if not finished and one["chars"] > 0]
    assert len(midway) >= 3, [(one["chars"], sent, finished) for one, sent, finished in writing]
    chars = [one["chars"] for one, _ in midway]
    assert chars == sorted(chars) and chars[-1] > chars[0]
    assert all(one["outputEstimated"] and one["outputTokens"] == round(one["chars"] * agent_module.ESTIMATE_TOKENS_PER_CHAR) for one, _ in midway)
    assert all((one["profileName"], one["model"], one["usesChatModel"]) == ("档案甲", CHAT, True) for one, _ in midway)
    # 写完那一份起 `writing` 是假的，↓ 是服务商报的真数。
    after = [snapshot["writer"] for snapshot, _, finished in seen if finished and snapshot["writer"] is not None]
    assert after and not after[-1]["writing"] and after[-1]["outputTokens"] == WRITER_USAGE["completion_tokens"]
    assert after[-1]["outputEstimated"] is False
    first_false = next(at for at, (snapshot, _, _) in enumerate(seen) if snapshot["writer"] is not None and not snapshot["writer"]["writing"])
    last_true = max(at for at, (snapshot, _, _) in enumerate(seen) if snapshot["writer"] is not None and snapshot["writer"]["writing"])
    assert last_true < first_false
    # 进行中那一行的 `usage` 只是对话模型的：正文模型写的那一会儿，它和开写前那一份一样（交接那一次的字、用量不算进去）。
    tokens = ("requests", "inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens", "outputEstimated")
    first_true = next(at for at, (snapshot, _, _) in enumerate(seen) if snapshot["writer"] is not None and snapshot["writer"]["writing"])
    before = {key: seen[first_true - 1][0]["usage"][key] for key in tokens}
    assert all({key: snapshot["usage"][key] for key in tokens} == before for snapshot, _, _ in seen[first_true:first_false + 1])
