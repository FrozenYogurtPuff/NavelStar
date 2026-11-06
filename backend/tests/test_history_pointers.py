"""长对话重发历史时，旧轮次的长读取结果换成指针（第 3 步，单子 order-fe-step3-history-pointers；`backend/history_pointers.py`）。

**头一条判据是前缀稳定**（真书那条对话缓存命中 76%，不能弄丢）：走产品入口（`POST /agent/chat`），用产品的模型类，只在最底层（httpx 的
transport）把发出去的请求体原样记下来，连跑几轮，比第 N 轮最后一次和第 N+1 轮第一次请求的公共前缀（字节）。OpenAI 兼容、Anthropic 两种协议
各一条。

轮的编号照对话：第 r 轮的请求带着第 1…r−1 轮的历史，第 i 轮离现在 r−1−i 轮，满 `KEEP_RECENT_ROUNDS`（K）轮的换成指针。所以第 N+1 轮比
第 N 轮多换成指针的只有第 N−K 轮；公共前缀要一直到下面两处里靠前的那一处，**而且正好断在那里**：

- 第 N−K 轮里第一个被换成指针的回包（这一轮刚满岁数）；
- 第 N 轮作者那句话那一条（本轮那一段不存进历史，下一轮重放时不在了，从前就断在这里，`test_cache_cross_round.py`）。

K = 0 时第 N−K 轮就是第 N 轮，排在它作者那句话后面，前缀断的地方和换指针之前一样。
"""
from __future__ import annotations

import json
import sqlite3
from collections.abc import Callable
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import httpx2
import pytest
from fastapi.testclient import TestClient

import backend.agent as agent_module
import backend.history_pointers as pointers_module
import backend.settings as settings_module
from backend.app import create_app
from backend.collab import _clean_tool_history, load_history
from backend.history_pointers import (
    POINTER_KEY,
    POINTER_MIN_CHARS,
    POINTER_NOTE,
    pointer_for,
    pointerize_round,
)
from backend.storage import create_package, load_work
from backend.tests.test_anthropic_protocol import _block, _end, _start, _text

THREAD = "work~01HISTORYPOINTERS000000001"
FOCUS = {"kind": "work"}
GEMINI = "gemini-3.8-flash-n"
CLAUDE = "claude-opus-4-8"
# 一章 14 段、每段 100 来字：整章读回来连 JSON 外壳一千五六百字，过 `POINTER_MIN_CHARS`。
PARAGRAPHS = 14


def _chapter_text(number: int) -> str:
    return "\n".join(f"第{number}章第{p}段：沈砚把青绫纸压在名册底下，" + "雨声一阵紧一阵，灯芯爆了一下，" * 5 + "他没有抬头。"
                     for p in range(1, PARAGRAPHS + 1))


SEED: dict[str, Any] = {
    "title": "长对话", "volumes": [],
    "chapters": [{"id": f"c{n}", "position": n - 1, "title": f"第{n}回", "text": _chapter_text(n), "beats": []} for n in range(1, 9)],
    "timeNodes": [], "lines": [], "nodes": [], "concepts": [], "relations": [], "materials": [],
}


@pytest.fixture(autouse=True)
def _fresh_provider_memory(monkeypatch: pytest.MonkeyPatch) -> None:
    """「哪一家点名不认哪一项」是进程里记住的；每条测试从头记。"""
    monkeypatch.setattr(settings_module, "_EFFORT_CEILING", {})
    monkeypatch.setattr(settings_module, "_CACHE_KEY_UNSUPPORTED", set())
    monkeypatch.setattr(settings_module, "_CACHE_CONTROL_UNSUPPORTED", set())
    monkeypatch.setattr(settings_module, "_CACHE_TTL_UNSUPPORTED", set())


@pytest.fixture
def book(tmp_path: Path) -> Path:
    package = tmp_path / "长对话.navelstar"
    create_package(package, SEED)
    return package


# 每一轮：假模型每一次被问时回什么——一组工具（可以并排几个），或者一句话收尾。第 r 轮读第 r 章（长）、看一眼时间轴（短），第 1 轮另搜一次。
Reply = list[tuple[str, dict[str, Any]]] | str


Extra = Callable[[int], list[tuple[str, dict[str, Any]]]]


def _script(rounds: int, extra: Extra | None = None) -> list[list[Reply]]:
    """`extra(r)`：第 r 轮再并排调的几个工具（be 2b 加的那两个读工具用它）。"""
    script: list[list[Reply]] = []
    for r in range(1, rounds + 1):
        calls: list[tuple[str, dict[str, Any]]] = [("read_chapter", {"chapter_id": f"c{r}"}), ("read_timeline", {})]
        if r == 1:
            calls.append(("search_manuscript", {"query": "青绫纸 名册"}))
        calls.extend(extra(r) if extra is not None else [])
        script.append([calls, f"第 {r} 轮看过了。"])
    return script


def _openai_chunk(delta: dict[str, Any] | None, finish: str | None = None) -> str:
    payload = {"id": "c", "object": "chat.completion.chunk", "created": 0, "model": GEMINI,
               "choices": [] if delta is None else [{"index": 0, "delta": delta, "finish_reason": finish}]}
    return "data: " + json.dumps(payload, ensure_ascii=False) + "\n\n"


def _sse(text: str) -> httpx2.Response:
    return httpx2.Response(200, headers={"content-type": "text/event-stream"}, content=text.encode())


def _openai_model(script: list[list[Reply]], sent: list[list[bytes]]) -> Callable[[], Any]:
    calls = 0

    def handler(request: httpx2.Request) -> httpx2.Response:
        nonlocal calls
        if "tools" not in json.loads(request.content):
            return _sse(_openai_chunk({"role": "assistant", "content": "摘要。"}) + _openai_chunk({}, "stop") + "data: [DONE]\n\n")
        replies = script[len(sent) - 1]
        reply = replies[min(len(sent[-1]), len(replies) - 1)]
        sent[-1].append(request.content)
        if isinstance(reply, str):
            text = _openai_chunk({"role": "assistant", "content": reply}) + _openai_chunk({}, "stop")
        else:
            tool_calls = []
            for index, (name, args) in enumerate(reply):
                calls += 1
                tool_calls.append({"index": index, "id": f"call-{calls:04d}", "type": "function",
                                   "function": {"name": name, "arguments": json.dumps(args, ensure_ascii=False)}})
            text = _openai_chunk({"role": "assistant", "tool_calls": tool_calls}) + _openai_chunk({}, "tool_calls")
        return _sse(text + "data: [DONE]\n\n")

    def model() -> Any:
        from openai import AsyncOpenAI
        from pydantic_ai.providers.openai import OpenAIProvider

        client = AsyncOpenAI(base_url="http://fake/v1", api_key="sk-test",
                             http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)))
        return settings_module.EffortRetryModel(GEMINI, provider=OpenAIProvider(openai_client=client))

    return model


def _claude_model(script: list[list[Reply]], sent: list[list[bytes]]) -> Callable[[], Any]:
    calls = 0

    def handler(request: httpx2.Request) -> httpx2.Response:
        nonlocal calls
        body = json.loads(request.content)
        if "tools" not in body:
            return _sse(_start(CLAUDE, None) + _text(0, "摘要") + _end("end_turn"))
        replies = script[len(sent) - 1]
        reply = replies[min(len(sent[-1]), len(replies) - 1)]
        sent[-1].append(request.content)
        if isinstance(reply, str):
            return _sse(_start(CLAUDE, None) + _text(0, reply) + _end("end_turn"))
        blocks = ""
        for index, (name, args) in enumerate(reply):
            calls += 1
            blocks += _block(index, {"type": "tool_use", "id": f"toolu_{calls:04d}", "name": name, "input": {}},
                             [{"type": "input_json_delta", "partial_json": json.dumps(args, ensure_ascii=False)}])
        return _sse(_start(CLAUDE, None) + blocks + _end("tool_use"))

    def model() -> Any:
        from anthropic import AsyncAnthropic
        from pydantic_ai.providers.anthropic import AnthropicProvider

        client = AsyncAnthropic(base_url="https://fake", api_key="sk-test", max_retries=0,
                                http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)))
        return settings_module.ClaudeModel(CLAUDE, provider=AnthropicProvider(anthropic_client=client))

    return model


def _run(package: Path, monkeypatch: pytest.MonkeyPatch, rounds: int, protocol: str = "openai",
         extra: Extra | None = None) -> list[list[bytes]]:
    """连发几轮，交回每一轮对话那几次请求（带着工具的）的原样字节。"""
    sent: list[list[bytes]] = []
    script = _script(rounds, extra)
    factory = _openai_model(script, sent) if protocol == "openai" else _claude_model(script, sent)
    monkeypatch.setattr(agent_module, "configured_model", factory)
    client = TestClient(create_app(package))
    for r in range(1, rounds + 1):
        sent.append([])
        response = client.post("/agent/chat", headers={"x-agent-thread-id": THREAD, "x-agent-focus": json.dumps(FOCUS)}, json={
            "threadId": THREAD, "runId": f"run-{r}", "messages": [{"id": f"m-{r}", "role": "user", "content": _words(r)}],
            "tools": [], "context": [], "forwardedProps": {"contextText": f"【第{r}轮带的】一张笔记"},
        })
        assert response.status_code == 200, response.text
        assert "RUN_ERROR" not in response.text, response.text[-1500:]
        assert len(sent[-1]) == 2, (r, len(sent[-1]))
    return sent


def _words(r: int) -> str:
    return f"第{r}轮：接着看下一回"


# ---------------------------------------------------------------------------
# 前缀稳定（头一条判据）
# ---------------------------------------------------------------------------


def _bare(value: Any) -> Any:
    """去掉缓存断点标记（`cache_control`）之后的样子：断点每一轮挪到历史末尾，不算内容。"""
    if isinstance(value, dict):
        return {k: _bare(v) for k, v in value.items() if k != "cache_control"}
    if isinstance(value, list):
        return [_bare(v) for v in value]
    return value


def _as_cached(raw: bytes, protocol: str) -> bytes:
    """服务商拿来比前缀的那一串：OpenAI 兼容是原样的请求体；Anthropic 去掉断点标记，按工具 → system → 消息的先后排（缓存的先后）。"""
    if protocol == "openai":
        return raw
    body = _bare(json.loads(raw))
    return json.dumps({"tools": body["tools"], "system": body["system"], "messages": body["messages"]},
                      ensure_ascii=False, separators=(",", ":")).encode()


# 指针在请求体里的样子：工具回包是一段 JSON 字符串（OpenAI 的 tool 消息 / Anthropic 的 tool_result），里面的引号转义过。
POINTER_NEEDLE = json.dumps(json.dumps({POINTER_KEY: POINTER_NOTE}, ensure_ascii=False, separators=(",", ":"))[:-1], ensure_ascii=False)[1:-1].encode()


def _common_prefix(left: bytes, right: bytes) -> int:
    return next((at for at, (one, other) in enumerate(zip(left, right, strict=False)) if one != other), min(len(left), len(right)))


def _author_start(serialized: bytes, words: str) -> int:
    """作者那句话（重放时的原话）在请求体里的位置：OpenAI 是 `"content":"…"` 那一条，Anthropic 是 `"text":"…"` 那一块。第一轮那句话在 OpenAI
    那条路上和开场盘点合成了一条（单子 order-be-request-shape I5）：那一条里「作者这一轮的话：」那一行起就是它（第一轮发出去时那里是「本轮开场」）。"""
    for key in ("content", "text"):
        needle = json.dumps({key: words}, ensure_ascii=False, separators=(",", ":"))[1:-1].encode()
        if needle in serialized:
            assert serialized.count(needle) == 1, (words, serialized.count(needle))
            return serialized.index(needle)
    merged = json.dumps(f"作者这一轮的话：\n{words}", ensure_ascii=False)[1:-1].encode()
    if merged in serialized:
        assert serialized.count(merged) == 1, (words, serialized.count(merged))
        return serialized.index(merged)
    raise AssertionError(f"请求里没有作者那句话：{words}")


def _positions(serialized: bytes, needle: bytes) -> list[int]:
    found, at = [], serialized.find(needle)
    while at != -1:
        found.append(at)
        at = serialized.find(needle, at + 1)
    return found


def _assert_breaks_at_the_fresh_pointer(rounds: list[list[bytes]], protocol: str, keep: int) -> None:
    """第 N+1 轮第一次请求和第 N 轮最后一次请求的公共前缀（字节）正好断在「第 N−K 轮第一个刚换成指针的回包」和「第 N 轮作者那句话」两处里靠前的
    那一处。"""
    for n in range(1, len(rounds)):
        last, first = _as_cached(rounds[n - 1][-1], protocol), _as_cached(rounds[n][0], protocol)
        same = _common_prefix(last, first)
        author = _author_start(first, _words(n))
        # 第 N 轮最后一次里已经有的指针，第 N+1 轮在同样的位置；多出来的第一个就是第 N−K 轮刚换的那一个。
        before, after = _positions(last, POINTER_NEEDLE), _positions(first, POINTER_NEEDLE)
        assert after[:len(before)] == before, (n, before, after)
        fresh = after[len(before)] if len(after) > len(before) else None
        if fresh is not None and fresh < author:
            expected, where = fresh, f"第 {n - keep} 轮刚换的指针"
        else:
            expected, where = author, f"第 {n} 轮作者那句话"
        # 正好断在那一条里头几个字节（`"content":"{\"` 之后、`"text":"` 之后）：前面一个字节都不许不一样，也不许一样过了头。
        assert expected <= same <= expected + 16, (
            f"{protocol} K={keep}：第 {n + 1} 轮第一次和第 {n} 轮最后一次只有前 {same} 字节一样，应当断在 {expected}（{where}）。"
            f"\n第 {n} 轮：…{last[max(0, same - 80):same + 80].decode('utf-8', 'replace')}"
            f"\n第 {n + 1} 轮：…{first[max(0, same - 80):same + 80].decode('utf-8', 'replace')}"
        )
        # 刚满岁数的是第 N−K 轮（K = 0 时就是第 N 轮）；没轮到的时候（N ≤ K）一个都不多。
        assert (fresh is not None) == (n - keep >= 1), (n, keep, fresh)


@pytest.mark.parametrize("keep", [0, 1, 2])
@pytest.mark.parametrize("protocol", ["openai", "anthropic"])
def test_the_next_rounds_first_request_repeats_the_last_one_up_to_the_round_that_just_turned_into_pointers(
    book: Path, monkeypatch: pytest.MonkeyPatch, protocol: str, keep: int,
) -> None:
    """判据：第 N+1 轮第一次请求和第 N 轮最后一次请求的公共前缀（字节）正好断在「第 N−K 轮第一个刚换成指针的回包」和「第 N 轮作者那句话」
    两处里靠前的那一处；前面那一截（总说明、工具、技能、第 N 轮时已经是指针的那几轮、还原样的那几轮）逐字节一样。"""
    monkeypatch.setattr(pointers_module, "KEEP_RECENT_ROUNDS", keep)
    _assert_breaks_at_the_fresh_pointer(_run(book, monkeypatch, 5, protocol), protocol, keep)


@pytest.mark.parametrize("protocol", ["openai", "anthropic"])
def test_the_read_tools_be_added_in_2b_fall_back_and_stay_byte_stable(book: Path, monkeypatch: pytest.MonkeyPatch, protocol: str) -> None:
    """be 2b 加的 `read_book_map` / `read_open_threads` 没有专门那一支，走兜底；兜底的指针照样逐字节稳（CONTROL 10-26 挪到 aeb6ebe 时要的）。

    没建过索引的书上这两个回来四百来字（`_book_map_and_threads_are_short_on_an_unindexed_book`），过不了 800 那道门槛；这里把门槛压到 200，
    让它们换得成指针。兜底只看那一次调用的参数和原来多少字，都是存下来就不会再变的东西。"""
    monkeypatch.setattr(pointers_module, "POINTER_MIN_CHARS", 200)
    rounds = _run(book, monkeypatch, 4, protocol,
                  extra=lambda r: [("read_book_map", {}), ("read_open_threads", {"up_to_chapter": r})])
    _assert_breaks_at_the_fresh_pointer(rounds, protocol, pointers_module.KEEP_RECENT_ROUNDS)
    # 四轮之后重放（K = 0）：四轮里那两个都换成了兜底的指针。~~第 1–3 轮换、第 4 轮原样~~：那是 K = 1。
    returns = [part for part in _returns(load_history(book, THREAD)) if part.tool_name in ("read_book_map", "read_open_threads")]
    pointers = [part.content for part in returns if _is_pointer(part)]
    assert all(set(one) == {POINTER_KEY, "tool", "arguments", "original_chars"} for one in pointers), pointers
    assert sorted(one["arguments"]["up_to_chapter"] for one in pointers if one["tool"] == "read_open_threads") == [1, 2, 3, 4]
    assert len(pointers) == 8 and len(returns) == 8


def test_book_map_and_threads_are_short_on_an_unindexed_book(book: Path) -> None:
    """上一条把门槛压低的理由：没建过索引时这两个回包都在 800 字以下，缺省门槛下原样留着。"""
    from pydantic_ai.messages import ToolReturnPart

    ctx = _deps(book)
    for name, result in (("read_book_map", agent_module.read_book_map_tool(ctx)), ("read_open_threads", agent_module.read_open_threads_tool(ctx))):
        assert len(ToolReturnPart(name, result, tool_call_id="x").model_response_str()) <= POINTER_MIN_CHARS, name


def test_the_same_history_replays_byte_for_byte(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """同一份历史读两遍，换出来逐字节一样（只看回包自己和它离现在第几轮，不看时间、计数器、书现在的正文）。"""
    from pydantic_ai.messages import ModelMessagesTypeAdapter

    _run(book, monkeypatch, 3)
    once = ModelMessagesTypeAdapter.dump_json(load_history(book, THREAD))
    # 书里的正文改了：指针照旧指原来那个位置，不跟着变。
    assert TestClient(create_app(book)).put("/chapters/c1/text", json={"text": "改过的第一回。"}).status_code == 200
    assert load_work(book)["chapters"][0]["text"] == "改过的第一回。"
    assert ModelMessagesTypeAdapter.dump_json(load_history(book, THREAD)) == once
    assert POINTER_NOTE.encode() in once


# ---------------------------------------------------------------------------
# 换哪些、换成什么
# ---------------------------------------------------------------------------


def _returns(history: list[Any]) -> list[Any]:
    from pydantic_ai.messages import ToolReturnPart

    return [part for message in history for part in getattr(message, "parts", []) if isinstance(part, ToolReturnPart)]


def _is_pointer(part: Any) -> bool:
    return isinstance(part.content, dict) and part.content.get(POINTER_KEY) == POINTER_NOTE


def test_every_round_in_the_history_turns_into_pointers_and_this_rounds_own_reads_stay_whole(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """K = 0（缺省，CONTROL 10-26 定）：三轮之后重放，三轮的整章和搜索都换成指针（历史里最近那一轮也换）；看时间轴那种短回包哪一轮都原样。
    这一轮自己读回来的不经过 `load_history`：同一轮里第二次请求带着它的全文。~~K = 1：第 1、2 轮换、第 3 轮（最近一轮）原样~~（第 3 步交活时
    照单子写的 1）。"""
    assert pointers_module.KEEP_RECENT_ROUNDS == 0
    rounds = _run(book, monkeypatch, 3)
    # 按调用 id 认（假模型按次序给：第 1 轮 0001–0003，第 2 轮 0004–0005，第 3 轮 0006–0007）：并排的几个工具回包的先后不一定照调用的先后。
    found = {part.tool_call_id: part for part in _returns(load_history(book, THREAD))}
    by_round = [[found[f"call-{n:04d}"] for n in ids] for ids in ((1, 2, 3), (4, 5), (6, 7))]
    assert [part.tool_name for part in by_round[0]] == ["read_chapter", "read_timeline", "search_manuscript"]
    for old in by_round:
        chapter, timeline = old[0], old[1]
        assert _is_pointer(chapter) and not _is_pointer(timeline)
        assert len(timeline.model_response_str()) <= POINTER_MIN_CHARS
    assert _is_pointer(by_round[0][2])
    # 第 3 轮第二次请求：它自己刚读的第 3 章是全文，第 1、2 轮读过的那两章只剩指针。
    this_round = rounds[2][-1].decode()
    assert "第3章第1段" in this_round and "第1章第1段" not in this_round and "第2章第1段" not in this_round
    # 指针本身：章 id、章名、段的区间、全章段数、原来多少字（照发给模型的那样序列化的字数）。
    pointer = by_round[0][0].content
    assert pointer == {POINTER_KEY: POINTER_NOTE, "tool": "read_chapter", "chapter_id": "c1", "chapter_title": "第1回",
                       "paragraph_start": 0, "paragraph_end": PARAGRAPHS, "total": PARAGRAPHS,
                       "original_chars": pointer["original_chars"]}
    assert pointer["original_chars"] > POINTER_MIN_CHARS


def _deps(package: Path) -> Any:
    # 此刻 t3、作者在 c3（同样例书的开场）：说话范例只从此刻之前的章里取（单子 order-be-no-spoilers），~~没有此刻~~（= 故事开始之前）时一条都没有、
    # 回包 found: false，就没有指针可看了。
    deps = agent_module.AgentDeps(work=load_work(package), now_time_id="t3", focus={"kind": "chapter", "id": "c3"}, package=str(package),
                                  thread_id="t", round_id="r")
    return cast(Any, SimpleNamespace(deps=deps))


@pytest.mark.parametrize("span", [(None, None), (3, 9)], ids=["whole-chapter", "a-range"])
def test_the_pointers_range_fed_back_into_read_chapter_reads_the_same_paragraphs(book: Path, span: tuple[int | None, int | None]) -> None:
    """指针里的 `paragraph_start` / `paragraph_end` 原样填回 `read_chapter`，读到的正是原来那几段。"""
    import asyncio

    ctx = _deps(book)
    original = asyncio.run(agent_module.read_chapter_tool(ctx, "c2", *span))
    pointer = pointer_for("read_chapter", original, {"chapter_id": "c2", "paragraph_start": span[0], "paragraph_end": span[1]}, 1)
    assert pointer is not None
    again = asyncio.run(agent_module.read_chapter_tool(ctx, pointer["chapter_id"], pointer["paragraph_start"], pointer["paragraph_end"]))
    assert again["paragraphs"] == original["paragraphs"]
    assert len(again["paragraphs"]) == (PARAGRAPHS if span == (None, None) else 6)


def test_the_book_keeps_every_stored_round_byte_for_byte(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """书里存的 `messages_json`、`tool_call` 表一个字不动：第 4 轮重放时前三轮换成了指针，存下的那几行和第 3 轮存完时逐字节一样；
    过程那一栏（`GET /agent/threads/…`）读到的照旧是原文。"""
    _run(book, monkeypatch, 3)

    def stored() -> list[tuple[Any, ...]]:
        with sqlite3.connect(book / "collab.sqlite3") as conn:
            rounds = conn.execute("SELECT id, messages_json FROM round ORDER BY created_at, rowid").fetchall()
            calls = conn.execute("SELECT round_id, tool_name, arguments_json, result_json FROM tool_call ORDER BY rowid").fetchall()
        return [*rounds, *calls]

    before = stored()
    fourth = _run(book, monkeypatch, 1)
    assert len(fourth) == 1
    after = stored()
    assert after[:3] == before[:3]
    assert [row for row in after if len(row) == 4][:len(before) - 3] == before[3:]
    assert POINTER_NOTE not in json.dumps(after, ensure_ascii=False)
    thread = TestClient(create_app(book)).get(f"/agent/threads/{THREAD}")
    assert thread.status_code == 200
    assert "第1章第1段" in thread.text and POINTER_NOTE not in thread.text


def test_every_call_still_has_exactly_one_return_right_after_it(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """换完的历史配对规矩照样成立：一个调用一个回包、回包在紧跟着的那条请求里、排在别的东西前面——`_clean_tool_history` 再过一遍一条不删。"""
    from pydantic_ai.messages import ModelRequest, ModelResponse, ToolCallPart, ToolReturnPart

    _run(book, monkeypatch, 4)
    history = load_history(book, THREAD)
    assert sum(_is_pointer(part) for part in _returns(history)) >= 4
    assert _clean_tool_history(history) == history
    for at, message in enumerate(history):
        if not isinstance(message, ModelResponse):
            continue
        calls = [part.tool_call_id for part in message.parts if isinstance(part, ToolCallPart)]
        if not calls:
            continue
        follow = history[at + 1]
        assert isinstance(follow, ModelRequest)
        answered = [part.tool_call_id for part in follow.parts if isinstance(part, ToolReturnPart)]
        assert sorted(answered) == sorted(calls)
        assert all(isinstance(part, ToolReturnPart) for part in follow.parts[:len(calls)])


def test_the_replaced_history_round_trips_through_the_type_adapter(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from pydantic_ai.messages import ModelMessagesTypeAdapter

    _run(book, monkeypatch, 3)
    history = load_history(book, THREAD)
    raw = ModelMessagesTypeAdapter.dump_json(history)
    again = ModelMessagesTypeAdapter.validate_json(raw)
    assert ModelMessagesTypeAdapter.dump_json(again) == raw
    assert again == history


def _exchange(tool_name: str, content: Any, args: dict[str, Any] | None = None, **part: Any) -> list[Any]:
    from pydantic_ai.messages import ModelRequest, ModelResponse, ToolCallPart, ToolReturnPart

    return [ModelResponse(parts=[ToolCallPart(tool_name, args or {}, tool_call_id="call-x")]),
            ModelRequest(parts=[ToolReturnPart(tool_name, content, tool_call_id="call-x", **part)])]


LONG: dict[str, Any] = {"found": True, "entries": [{"id": f"t{n}", "title": "时间点" * 20} for n in range(20)]}


def test_a_read_tool_without_its_own_shape_falls_back_and_names_that_are_not_read_tools_stay() -> None:
    """登记处里的读工具没有专门的那一支（`read_timeline`；be 新加的读工具也一样）走兜底：工具名、参数、原来多少字。
    认不得的名字（老历史里改过名的 `search_text`、提议工具）、报错、没找到、没跑成的、内容不是 dict 的，原样留着。"""
    [_, request] = pointerize_round(_exchange("read_timeline", LONG, {"at": "t3"}), age=1)
    pointer = request.parts[0].content
    assert pointer == {POINTER_KEY: POINTER_NOTE, "tool": "read_timeline", "arguments": {"at": "t3"},
                       "original_chars": len(_exchange("read_timeline", LONG)[1].parts[0].model_response_str())}
    kept = [
        _exchange("search_text", LONG),
        _exchange("propose_card", LONG),
        _exchange("read_timeline", {**LONG, "error": "invalid_target"}),
        _exchange("read_timeline", {**LONG, "found": False}),
        _exchange("read_timeline", LONG, outcome="failed"),
        _exchange("read_timeline", "很长的一段字。" * 200),
    ]
    for messages in kept:
        assert pointerize_round(messages, age=3) == messages
    # 门槛以下、可比它的指针长的那种（换了能省字）也原样：只换 800 字以上的。
    medium = _exchange("read_timeline", {"found": True, "entries": LONG["entries"][:6]})
    sent = len(medium[1].parts[0].model_response_str())
    assert len(json.dumps(pointer_for("read_timeline", medium[1].parts[0].content, {}, sent), ensure_ascii=False)) < sent <= POINTER_MIN_CHARS
    assert pointerize_round(medium, age=3) == medium
    # 2b 加的两个读工具也走兜底（登记处那份名单里有它们，没有专门那一支）。
    for name in ("read_book_map", "read_open_threads"):
        [_, request] = pointerize_round(_exchange(name, LONG, {"up_to_chapter": 3}), age=1)
        made = cast(dict[str, Any], request.parts[0].content)
        assert made["tool"] == name and made["arguments"] == {"up_to_chapter": 3}
    # 最近那几轮（age < K）一个都不换：K = 1 时 age 0 原样；缺省 K = 0 时 age 0 也换（CONTROL 10-26 定）。
    recent = _exchange("read_timeline", LONG)
    assert pointerize_round(recent, age=0, keep_recent=1) == recent
    assert _is_pointer(pointerize_round(recent, age=0)[1].parts[0])


def test_every_named_tool_gets_its_own_pointer_shape(seeded: Path) -> None:
    """单子点名的几种各自的样子（报告里贴的就是这几个）：只有位置和名字，不带原文。"""
    import asyncio

    ctx = _deps(seeded)
    shapes = {
        "search_manuscript": ({"query": "沈砚"}, agent_module.search_manuscript_tool(ctx, "沈砚")),
        "find_style_examples": ({"name": "沈砚"}, agent_module.find_style_examples_tool(ctx, name="沈砚")),
        "lookup_name": ({"name": "沈砚"}, agent_module.lookup_name_tool(ctx, "沈砚")),
        "read_card": ({"id": "k4", "at": "now"}, agent_module.read_card_tool(ctx, "k4", "now")),
        "read_plan_node": ({"title_or_id": "n1"}, agent_module.read_plan_node_tool(ctx, "n1")),
        "read_material": ({"title_or_id": "m1"}, agent_module.read_material_tool(ctx, "m1")),
        "read_chapter_index": ({}, agent_module.read_chapter_index_tool(ctx)),
        "read_chapter": ({"chapter_id": "c3"}, asyncio.run(agent_module.read_chapter_tool(ctx, "c3"))),
    }
    made = {name: pointer_for(name, result, args, 9999) for name, (args, result) in shapes.items()}
    assert all(pointer is not None and pointer[POINTER_KEY] == POINTER_NOTE and pointer["tool"] == name for name, pointer in made.items())
    search, style, name = made["search_manuscript"], made["find_style_examples"], made["lookup_name"]
    assert search is not None and style is not None and name is not None
    assert search["query"] == "沈砚" and search["chapters"][0]["places"][0].keys() == {"paragraph_no", "read_from", "read_to"}
    assert style["name"] == "沈砚" and style["chapters"]
    assert name["canonical"] == "沈砚" and name["chapters"]
    assert made["read_card"] == {POINTER_KEY: POINTER_NOTE, "tool": "read_card", "id": "k4", "title": "北衙", "original_chars": 9999}
    assert made["read_plan_node"] == {POINTER_KEY: POINTER_NOTE, "tool": "read_plan_node", "id": "n1", "title": "沈砚入巡夜司",
                                      "original_chars": 9999}
    # 不填参数列全部笔记的那种没有 id：走兜底（工具名、参数、原来多少字），不是原样留着。
    listing = agent_module.read_note_tool(ctx, None)
    assert listing["found"] is True and "id" not in listing
    assert pointer_for("read_note", listing, {"title_or_id": None}, 9999) == {
        POINTER_KEY: POINTER_NOTE, "tool": "read_note", "arguments": {"title_or_id": None}, "original_chars": 9999}
    index = made["read_chapter_index"]
    assert index is not None and index["chapter_ids"][:3] == ["c1", "c2", "c3"]
    # 不带原文：哪一个指针里都没有正文的句子。
    text = json.dumps(made, ensure_ascii=False)
    for words in ("雨落到第三更", "青绫纸的浆色"):
        assert words not in text


def test_the_system_prompt_says_the_same_thing_as_the_pointer() -> None:
    agent_module._agent = None
    prompt = "\n".join(agent_module._get_agent()._system_prompts)
    assert "前几轮读过的长内容，历史里只留了位置" in prompt and "别凭记忆引用原文" in prompt
