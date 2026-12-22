"""正文没写完，不当成写完了（AITRUST 第 2 条；`writer.stream_prose`、`agent._record_written`、`auto_step.adopt_on_backend`）。

~~没有一处看 finish_reason~~：因为长度上限、内容拦截断掉的正文，照样当完整的一段进清单。现在：
- 长度断了从断口接着写一次，接上去（前一次的回复原样带在历史里）；还是没写完，已经写出来的字一个不丢，照样进清单，卡上的理由和回给对话模型的那一句都写明
  「正文未写完：已达到模型的输出长度上限。」；内容被拦不接着写，另写一句；
- 全自动模式不采纳没写完的那一条（后端自己挡）。

三种协议（OpenAI / Anthropic / Gemini）各用自己的流格式：OpenAI `finish_reason: length` / `content_filter`，Anthropic `stop_reason: max_tokens` / `refusal`，
Gemini `finishReason: MAX_TOKENS` / `SAFETY`。全程假服务商。
"""
from __future__ import annotations

import asyncio
import json
from pathlib import Path
from typing import Any

import httpx2
import pytest

from backend import auto_step, handoff_store
from backend import writer as writer_module
from backend.change_set import list_thread_items
from backend.tests.test_anthropic_protocol import CLAUDE, _claude, _end, _start, _text
from backend.tests.test_gemini_protocol import _fake_gemini, _sse_chunk
from backend.tests.test_writer_handoff import (
    APPROVE,
    CHAT,
    THREAD,
    Providers,
    _chunk,
    _handoff,
    _handoffs,
    _post,
    _results,
    _settings,
    _sse,
    make_book,
)
from backend.writer import CONTINUE_PROMPT, CUT_SENTENCES, Block, Package, WriterChoice, WriterTally

FIRST_HALF = "沈砚推门出去，雨还没停，檐下的水一串一串往下掉。他提着灯笼"
SECOND_HALF = "走到巷口，照见那块旧石碑。"


def _package() -> Package:
    return Package(blocks=(Block("写法", "照前文的样子写。"), Block("交接单", "写沈砚出门巡夜。")), system_labels=frozenset({"写法"}))


def _write(model: Any) -> tuple[str, WriterTally]:
    tally = WriterTally()

    async def progress(_: bool) -> None:
        return None

    choice = WriterChoice(model=model, effort=None, profile_name="甲", model_name="m", uses_chat_model=False)
    text = asyncio.run(writer_module.stream_prose(choice, _package(), tally, progress))
    return text, tally


def _openai(replies: list[Any], seen: list[dict[str, Any]]) -> Any:
    from openai import AsyncOpenAI
    from pydantic_ai.providers.openai import OpenAIProvider

    from backend.settings import EffortRetryModel

    def handler(request: httpx2.Request) -> httpx2.Response:
        seen.append(json.loads(request.content))
        one: Any = replies[min(len(seen), len(replies)) - 1]
        return one if isinstance(one, httpx2.Response) else _sse(one)

    client = AsyncOpenAI(base_url="http://pen/v1", api_key="sk-test", max_retries=0,
                         http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)))
    return EffortRetryModel("pen-1", provider=OpenAIProvider(openai_client=client))


def _openai_reply(words: str, finish: str) -> str:
    return _chunk("pen-1", {"role": "assistant", "content": words}) + _chunk("pen-1", {}, finish) + "data: [DONE]\n\n"


def _claude_reply(words: str, stop: str) -> str:
    return _start(CLAUDE, None) + _text(0, words) + _end(stop)


def _gemini_reply(words: str, finish: str) -> str:
    return _sse_chunk([{"text": words}], finish=finish)


def _sent_text(body: dict[str, Any]) -> str:
    return json.dumps(body, ensure_ascii=False)


PROTOCOLS = {
    "openai": (lambda replies, seen: _openai(replies, seen), _openai_reply, "length", "stop", "content_filter"),
    "anthropic": (lambda replies, seen: _claude(seen, turns=replies), _claude_reply, "max_tokens", "end_turn", "refusal"),
    "gemini": (lambda replies, seen: _fake_gemini(seen, turns=replies), _gemini_reply, "MAX_TOKENS", "STOP", "SAFETY"),
}


@pytest.mark.parametrize("protocol", list(PROTOCOLS))
def test_prose_cut_by_the_length_limit_is_continued_once_and_joined(protocol: str) -> None:
    """判据：长度断了从断口接着写一次，两截接起来；第二次请求带着前一截（原样）和「接着写」那一句；写完了就不算没写完。
    变异点：~~不看 finish_reason~~（第一截当成整段）。"""
    make, reply, cut, done, _ = PROTOCOLS[protocol]
    seen: list[dict[str, Any]] = []
    text, tally = _write(make([reply(FIRST_HALF, cut), reply(SECOND_HALF, done)], seen))
    assert text == FIRST_HALF + SECOND_HALF
    assert tally.last_cut is None and tally.calls == 2 and len(seen) == 2
    assert FIRST_HALF in _sent_text(seen[1]) and CONTINUE_PROMPT in _sent_text(seen[1])


@pytest.mark.parametrize("protocol", list(PROTOCOLS))
def test_prose_still_cut_after_continuing_keeps_every_word_and_says_so(protocol: str) -> None:
    """判据：接着写还是被长度断了：两截一个字不丢，记下「没写完：长度」；只接一次（不无限接下去花作者的钱）。"""
    make, reply, cut, _, _ = PROTOCOLS[protocol]
    seen: list[dict[str, Any]] = []
    text, tally = _write(make([reply(FIRST_HALF, cut), reply(SECOND_HALF, cut)], seen))
    assert text == FIRST_HALF + SECOND_HALF
    assert tally.last_cut == writer_module.PROSE_CUT_LENGTH and len(seen) == 2


@pytest.mark.parametrize("protocol", list(PROTOCOLS))
def test_prose_cut_by_content_moderation_keeps_what_was_written_and_is_not_retried(protocol: str) -> None:
    """判据：内容审核拦了后面的：已经写出来的照留，记下「没写完：内容拦截」；不接着写（同样的东西再发一次还是拦）。"""
    make, reply, _, _, blocked = PROTOCOLS[protocol]
    seen: list[dict[str, Any]] = []
    text, tally = _write(make([reply(FIRST_HALF, blocked)], seen))
    assert text == FIRST_HALF
    assert tally.last_cut == writer_module.PROSE_CUT_FILTER and len(seen) == 1


SERVER_ERRORS: dict[str, tuple[int, dict[str, Any]]] = {
    "openai": (500, {"error": {"message": "The server had an error while processing your request.", "type": "server_error"}}),
    "anthropic": (500, {"type": "error", "error": {"type": "api_error", "message": "Internal server error"}}),
    "gemini": (500, {"error": {"code": 500, "message": "An internal error has occurred.", "status": "INTERNAL"}}),
}


def _cut_then_500(protocol: str, seen: list[dict[str, Any]]) -> Any:
    """第一次写到一半被长度断（FIRST_HALF），接着写那一次服务商回 500。"""
    _, reply, cut, _, _ = PROTOCOLS[protocol]
    status, body = SERVER_ERRORS[protocol]
    if protocol == "openai":
        return _openai([reply(FIRST_HALF, cut), httpx2.Response(status, json=body)], seen)
    if protocol == "anthropic":
        return _claude(seen, turns=[reply(FIRST_HALF, cut)], reject=lambda _: (status, body) if len(seen) == 2 else None)
    return _fake_gemini(seen, turns=[reply(FIRST_HALF, cut)], reject=lambda _, n: (status, body) if n == 2 else None)


@pytest.mark.parametrize("protocol", list(PROTOCOLS))
def test_continuing_fails_with_a_server_error_and_the_first_part_is_kept(protocol: str) -> None:
    """判据（CONTROL 12-23 返修第 1 条）：第一次长度断、接着写那一次报 500：~~异常出去、第一次写好的字跟着丢~~ 第一次的字照样交回来，记成「没写完：长度」；
    两次请求都算（`tally.calls`，第一次的回复进了用量）。变异点：拿掉接住异常那一段。"""
    seen: list[dict[str, Any]] = []
    text, tally = _write(_cut_then_500(protocol, seen))
    assert text == FIRST_HALF
    assert tally.last_cut == writer_module.PROSE_CUT_LENGTH
    assert len(seen) == 2 and tally.calls == 2 and len(tally.responses) == 1


def test_continuing_breaks_mid_stream_and_both_parts_are_kept() -> None:
    """判据：接着写那一次流到一半连接断了：第一次的字、第二次已经收到的那一截都在，接起来；记成「没写完：长度」。"""
    received = "走到巷口，"

    async def broken() -> Any:
        yield _chunk("pen-1", {"role": "assistant", "content": received}).encode()
        raise httpx2.ReadError("connection reset")

    seen: list[dict[str, Any]] = []
    second = httpx2.Response(200, headers={"content-type": "text/event-stream"}, content=broken())
    text, tally = _write(_openai([_openai_reply(FIRST_HALF, "length"), second], seen))
    assert text == FIRST_HALF + received
    assert tally.last_cut == writer_module.PROSE_CUT_LENGTH and len(seen) == 2 and tally.calls == 2


def test_cancelling_while_continuing_still_stops_the_round() -> None:
    """判据：接着写那一次被取消（作者点停止）：照旧往外抛 CancelledError，不当成没写完交回去。"""
    class Stop(httpx2.AsyncBaseTransport):
        def __init__(self) -> None:
            self.count = 0

        async def handle_async_request(self, request: httpx2.Request) -> httpx2.Response:
            self.count += 1
            if self.count == 1:
                return _sse(_openai_reply(FIRST_HALF, "length"))
            raise asyncio.CancelledError

    from openai import AsyncOpenAI
    from pydantic_ai.providers.openai import OpenAIProvider

    from backend.settings import EffortRetryModel

    client = AsyncOpenAI(base_url="http://pen/v1", api_key="sk-test", max_retries=0, http_client=httpx2.AsyncClient(transport=Stop()))
    with pytest.raises(asyncio.CancelledError):
        _write(EffortRetryModel("pen-1", provider=OpenAIProvider(openai_client=client)))


@pytest.mark.parametrize("protocol", list(PROTOCOLS))
def test_continuing_fails_and_the_first_part_still_goes_into_the_list_marked_and_full_auto_will_not_adopt_it(
    protocol: str, tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """判据（从交接到清单，三种协议的正文模型各一条）：批准那一轮正文模型第一次长度断、接着写那一次报 500——清单里有第一次的全文，卡上写
    「正文未写完：已达到模型的输出长度上限。」，回给对话模型的那一句也写了；全自动拍「采纳」后端挡下。"""
    book = make_book(tmp_path)
    _settings()
    seen: list[dict[str, Any]] = []
    model = _cut_then_500(protocol, seen)
    monkeypatch.setattr(writer_module, "choose_writer", lambda *_: WriterChoice(
        model=model, effort=None, profile_name="甲", model_name="m", uses_chat_model=False))
    providers = Providers([[("draft_handoff", _handoff())], "交接单起草好了，请看一眼。", "写好了，请看。"], [])
    providers.install(monkeypatch)
    _post(book, run="run-1")
    drafted = _results(book, "draft_handoff")[0]
    _post(book, APPROVE, run="run-2", approve={"id": drafted["handoff_id"], "version": drafted["version"]})
    assert len(seen) == 2

    [result] = _results(book, "write_prose")
    sentence = CUT_SENTENCES[writer_module.PROSE_CUT_LENGTH]
    assert result["incomplete"] == {"reason": "length", "message": sentence} and result["message"].endswith(sentence)
    [item] = list_thread_items(book, THREAD)
    assert item["status"] == "pending" and item["rationale"].endswith(sentence)
    assert FIRST_HALF in item["payload"]["text"]
    decided = auto_step.adopt_on_backend(str(book), THREAD, [{"itemId": item["id"], "decision": "adopt"}], [], None)
    assert decided[item["id"]]["outcome"] == "refused" and decided[item["id"]]["code"] == auto_step.PROSE_INCOMPLETE
    assert list_thread_items(book, THREAD)[0]["status"] == "pending"

class CutProviders(Providers):
    """正文模型每一次都被长度断（OpenAI 那一路）。"""

    def _handoff(self, model: str, body: dict[str, Any]) -> httpx2.Response:
        words = FIRST_HALF if not getattr(self, "_once", False) else SECOND_HALF
        self._once = True
        return _sse(_openai_reply(words, "length"))


def test_unfinished_prose_goes_into_the_list_marked_on_the_card_and_in_the_reply_and_full_auto_will_not_adopt_it(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """判据（从交接到清单）：批准那一轮正文模型两次都被长度断——字一个不丢进了清单（照常是一条待定的提议）；卡上的理由、回给对话模型的那一句都写明
    「正文未写完：已达到模型的输出长度上限。」；全自动模式拍「采纳」那一条，后端挡下（`prose_incomplete`），提议还在、书没动。
    变异点：没写完的照常记、什么都不说；全自动照样采纳。"""
    book = make_book(tmp_path)
    _settings()
    providers = CutProviders([[("draft_handoff", _handoff())], "交接单起草好了，请看一眼。", "写好了，请看。"], [])
    providers.install(monkeypatch)
    _post(book, run="run-1")
    drafted = _results(book, "draft_handoff")[0]
    _post(book, APPROVE, run="run-2", approve={"id": drafted["handoff_id"], "version": drafted["version"]})
    assert len(providers.chat_handoffs) == 2 and providers.chat_handoffs[0]["model"] == CHAT

    [result] = _results(book, "write_prose")
    sentence = CUT_SENTENCES[writer_module.PROSE_CUT_LENGTH]
    assert result["incomplete"] == {"reason": "length", "message": sentence}
    assert result["message"].endswith(sentence)
    [item] = list_thread_items(book, THREAD)
    assert item["status"] == "pending" and item["rationale"].endswith(sentence)
    assert FIRST_HALF + SECOND_HALF in item["payload"]["text"]
    [handoff] = _handoffs(book)
    assert handoff["status"] == "written"
    assert handoff_store.prose_cut_of(book, item["id"]) == "length"

    decided = auto_step.adopt_on_backend(str(book), THREAD, [{"itemId": item["id"], "decision": "adopt"}], [], None)
    assert decided[item["id"]]["outcome"] == "refused" and decided[item["id"]]["code"] == auto_step.PROSE_INCOMPLETE
    assert list_thread_items(book, THREAD)[0]["status"] == "pending"


@pytest.mark.parametrize(("finish", "note"), [("length", "（回复未写完：已达到模型的输出长度上限。）"),
                                             ("content_filter", "（回复未写完：服务商的内容审核拦截了后面的内容。）")])
def test_a_chat_reply_cut_short_says_so_at_the_end_of_the_round(seeded: Path, monkeypatch: pytest.MonkeyPatch, finish: str, note: str) -> None:
    """判据：对话模型自己的回复被长度截断 / 内容拦截断了：这一轮照常收尾（不是出错），末尾另起一段说明；存下的那一轮、下一轮重发给模型的历史里也有这一句。
    变异点：~~断了照样当说完了~~。"""
    import backend.agent as agent_module
    from backend.collab import load_history
    from backend.tests.conftest import run_agui_dispatch

    seen: list[dict[str, Any]] = []
    model = _openai([_openai_reply("这一章的问题有三处：第一，", finish)], seen)
    monkeypatch.setattr(agent_module, "configured_model", lambda *args: model)
    status, streamed = run_agui_dispatch(seeded, "t-cut", "run-1", "看看这一章", "", {"kind": "chapter", "id": "c3"})
    assert status == 200 and "RUN_ERROR" not in streamed and "RUN_FINISHED" in streamed
    assert json.dumps(note, ensure_ascii=False)[1:-1] in streamed
    replayed = json.dumps([getattr(part, "content", None) for message in load_history(seeded, "t-cut") for part in getattr(message, "parts", [])],
                          ensure_ascii=False, default=str)
    assert note in replayed and "这一章的问题有三处：第一，" in replayed
