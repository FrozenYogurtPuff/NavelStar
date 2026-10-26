"""交接写正文那一轮的历史重放（单子 order-be-writer-model 第 5 节、「10-26 补二」第 3 条）。

作者批准交接单那一轮，历史里留着一次本地替对话模型发的 `write_prose` 调用和它的回包。下一轮起重放时：
- 写回来的那一段正文（回包的 `prose`、提议里 `item.payload.text`）缩成位置（`history_pointers._prose_pointer`），交接单（那一次调用的参数）原样；
- 两种协议都照样发得出去（`write_prose` 不在那一次的工具清单里也不出错），每一次发给服务商的工具清单里都没有它；
- 前缀稳定：第 N+1 轮第一次请求和第 N 轮最后一次请求的公共前缀正好断在第 N 轮作者那句话（换指针之前也断在这里，`test_history_pointers.py`）。

造法同 `test_history_pointers.py`：走产品入口，用产品的模型类，只在 httpx 那一层截下原样的请求体。
"""
from __future__ import annotations

import json
from collections.abc import Callable
from pathlib import Path
from typing import Any, cast

import httpx2
import pytest
from fastapi.testclient import TestClient

import backend.agent as agent_module
import backend.settings as settings_module
from backend.app import create_app
from backend.collab import load_history
from backend.history_pointers import POINTER_KEY, PROSE_POINTER_NOTE, PROSE_SHRUNK
from backend.tests.test_anthropic_protocol import _block, _end, _start, _text
from backend.tests.test_history_pointers import _as_cached, _author_start, _common_prefix

from .test_writer_handoff import (
    CHAT,
    CONTEXT,
    FOCUS,
    THREAD,
    _handoff,
    _settings,
    fresh_provider_memory,
    make_book,
)

CLAUDE = "claude-opus-4-8"
WORDS = ["第1轮：起草一张交接单", "第2轮：就照这一版写", "第3轮：写得不错", "第4轮：再看一眼"]
# 正文模型写回来的那一段：20 段、六百来字（真写的一段多是两三千字）。位置那一格比它短得多，才换得成（换出来不比原来短的照留）。
PARAGRAPHS = [f"第{number}段新写的：沈砚往巷子深处走，雨打在灯笼上，纸面一点点湿透。" for number in range(1, 21)]
LONG = "\n".join(PARAGRAPHS)


@pytest.fixture(autouse=True)
def _fresh_provider_memory(monkeypatch: pytest.MonkeyPatch) -> None:
    fresh_provider_memory(monkeypatch)


@pytest.fixture
def book(tmp_path: Path) -> Path:
    return make_book(tmp_path)


# 每一轮对话模型被问时回什么：一组工具，或者一句话收尾。第 2 轮是批准那一轮：第一步是本地发的 write_prose，服务商只被问写完之后那一次。
SCRIPT: list[list[list[tuple[str, dict[str, Any]]] | str]] = [
    [[("draft_handoff", _handoff())], "起草好了，请看。"],
    ["写好了，请看。"],
    ["好。"],
    ["好的。"],
]


def _openai_sse(model: str, reply: Any, calls: list[int]) -> httpx2.Response:
    def chunk(delta: dict[str, Any] | None, finish: str | None = None) -> str:
        payload = {"id": "c", "object": "chat.completion.chunk", "created": 0, "model": model,
                   "choices": [] if delta is None else [{"index": 0, "delta": delta, "finish_reason": finish}]}
        return "data: " + json.dumps(payload, ensure_ascii=False) + "\n\n"

    if isinstance(reply, str):
        text = chunk({"role": "assistant", "content": reply}) + chunk({}, "stop")
    else:
        tool_calls = []
        for index, (name, args) in enumerate(reply):
            calls[0] += 1
            tool_calls.append({"index": index, "id": f"call-{calls[0]:04d}", "type": "function",
                               "function": {"name": name, "arguments": json.dumps(args, ensure_ascii=False)}})
        text = chunk({"role": "assistant", "tool_calls": tool_calls}) + chunk({}, "tool_calls")
    return httpx2.Response(200, headers={"content-type": "text/event-stream"}, content=(text + "data: [DONE]\n\n").encode())


def _claude_sse(reply: Any, calls: list[int]) -> httpx2.Response:
    if isinstance(reply, str):
        body = _start(CLAUDE, None) + _text(0, reply) + _end("end_turn")
    else:
        blocks = ""
        for index, (name, args) in enumerate(reply):
            calls[0] += 1
            blocks += _block(index, {"type": "tool_use", "id": f"toolu_{calls[0]:04d}", "name": name, "input": {}},
                             [{"type": "input_json_delta", "partial_json": json.dumps(args, ensure_ascii=False)}])
        body = _start(CLAUDE, None) + blocks + _end("tool_use")
    return httpx2.Response(200, headers={"content-type": "text/event-stream"}, content=body.encode())


def _install(monkeypatch: pytest.MonkeyPatch, protocol: str, sent: list[list[bytes]], handoffs: list[bytes]) -> None:
    """一个假服务商：带 tools 的是对话（照 `SCRIPT` 那一轮回、原样记进 `sent[-1]`），不带的是交接（没选正文模型：打到对话模型这一个上，回 `LONG`）。"""
    calls = [0]

    def handler(request: httpx2.Request) -> httpx2.Response:
        body = json.loads(request.content)
        if "tools" not in body:
            handoffs.append(request.content)
            return _openai_sse(CHAT, LONG, calls) if protocol == "openai" else _claude_sse(LONG, calls)
        replies = SCRIPT[len(sent) - 1]
        reply = replies[min(len(sent[-1]), len(replies) - 1)]
        sent[-1].append(request.content)
        return _openai_sse(CHAT, reply, calls) if protocol == "openai" else _claude_sse(reply, calls)

    def model() -> Any:
        if protocol == "openai":
            from openai import AsyncOpenAI
            from pydantic_ai.providers.openai import OpenAIProvider

            client = AsyncOpenAI(base_url="http://chat/v1", api_key="sk-test",
                                 http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)))
            return settings_module.EffortRetryModel(CHAT, provider=OpenAIProvider(openai_client=client))
        from anthropic import AsyncAnthropic
        from pydantic_ai.providers.anthropic import AnthropicProvider

        anthropic = AsyncAnthropic(base_url="https://fake", api_key="sk-test", max_retries=0,
                                   http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)))
        return settings_module.ClaudeModel(CLAUDE, provider=AnthropicProvider(anthropic_client=anthropic))

    factory: Callable[..., Any] = lambda *args: model()
    monkeypatch.setattr(agent_module, "configured_model", factory)


def _rounds(package: Path, monkeypatch: pytest.MonkeyPatch, protocol: str) -> tuple[list[list[bytes]], list[bytes]]:
    sent: list[list[bytes]] = []
    handoffs: list[bytes] = []
    _install(monkeypatch, protocol, sent, handoffs)
    client = TestClient(create_app(package))
    for number, words in enumerate(WORDS, start=1):
        forwarded: dict[str, Any] = {"contextText": CONTEXT}
        if number == 2:
            handoff_id = client.get(f"/agent/threads/{THREAD}/handoffs").json()[0]["id"]
            forwarded["approveHandoff"] = {"id": handoff_id, "version": 1}
        sent.append([])
        response = client.post("/agent/chat", headers={"x-agent-thread-id": THREAD, "x-agent-focus": json.dumps(FOCUS)}, json={
            "threadId": THREAD, "runId": f"run-{number}", "messages": [{"id": f"m-{number}", "role": "user", "content": words}],
            "tools": [], "context": [], "forwardedProps": forwarded,
        })
        assert response.status_code == 200, response.text
        assert "RUN_ERROR" not in response.text, response.text[-1500:]
    return sent, handoffs


def _tool_names(raw: bytes) -> list[str]:
    body = json.loads(raw)
    return [tool["function"]["name"] if "function" in tool else tool["name"] for tool in body["tools"]]


@pytest.mark.parametrize("protocol", ["openai", "anthropic"])
def test_the_approved_write_replays_shrunk_and_the_prefix_still_breaks_at_the_authors_words(
    book: Path, monkeypatch: pytest.MonkeyPatch, protocol: str,
) -> None:
    _settings()
    sent, handoffs = _rounds(book, monkeypatch, protocol)
    assert [len(one) for one in sent] == [2, 1, 1, 1]
    assert len(handoffs) == 1
    # 每一次发给服务商的工具清单里都没有 write_prose（第 2 轮那一次也没有）。
    assert all("write_prose" not in _tool_names(raw) and "draft_handoff" in _tool_names(raw) for one in sent for raw in one)
    # 前缀稳定：第 N+1 轮第一次和第 N 轮最后一次，公共前缀正好断在第 N 轮作者那句话那一条里头几个字节。
    for n in range(1, len(sent)):
        last, first = _as_cached(sent[n - 1][-1], protocol), _as_cached(sent[n][0], protocol)
        same = _common_prefix(last, first)
        author = _author_start(first, WORDS[n - 1])
        assert author <= same <= author + 16, (protocol, n, same, author)
    # 第 3 轮起重放：write_prose 那一次的回包里正文缩成了位置，交接单（参数）原样；第 2 轮自己那一次（写完之后那一次请求）还是全文。
    third = sent[2][0].decode()
    assert PARAGRAPHS[7] not in third
    assert PROSE_POINTER_NOTE in third
    assert "沈砚出门巡夜，收在他看见石碑后的人影。" in third
    assert PARAGRAPHS[7] in sent[1][0].decode()


def test_the_replayed_write_points_at_where_the_paragraphs_land(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """位置：插在第 6 段后面、写了 20 段 → 采纳以后在 0 起的 [6, 26)，同 read_chapter；提议里的 text 换成一句话、id 照留。"""
    from pydantic_ai.messages import ModelRequest, ToolReturnPart

    _settings()
    _rounds(book, monkeypatch, "openai")
    returns = [part for message in load_history(book, THREAD) if isinstance(message, ModelRequest)
               for part in message.parts if isinstance(part, ToolReturnPart) and part.tool_name == "write_prose"]
    assert len(returns) == 1
    content = cast(dict[str, Any], returns[0].content)
    assert content["prose"] == {POINTER_KEY: PROSE_POINTER_NOTE, "chapter_id": "c3", "paragraph_start": 6, "paragraph_end": 26,
                                "chars": len(LONG), "item_id": content["item"]["id"]}
    assert content["item"]["payload"]["text"] == PROSE_SHRUNK
    assert content["writer"]["usesChatModel"] is True and content["package"]


def test_writing_is_not_counted_as_reading() -> None:
    """「本轮已读多少字」那一笔是读的预算（`agent.READ_BUDGET_TOOLS`），不管写的：起草交接单、交接写正文都不算。"""
    assert not {"draft_handoff", "write_prose"} & agent_module.READ_BUDGET_TOOLS
