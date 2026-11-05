"""同一条对话，新一轮的第一次请求要吃得到上一轮写下的缓存（作者 10-11：「同一个对话thread里，我发一次新的回复，竟然没有缓存吗？」）。

真书那条对话（`gemini-3.8-flash-n`，走 OpenAI 兼容的中转）：同一轮里工具来回那几次，前缀九成五以上命中；新一轮第一次请求只中开头约
1.86 万（总说明、工具、技能那一截），有两次是 0。我们发出去的那一串本身是稳的（`test_prompt_cache.py`）：「这一轮会变的那一段」挪到了
历史之后、作者这一轮的话前面。**毛病在它是一条 system**：中转把 OpenAI 的请求转成 Gemini / Claude 原生格式时，消息里所有的 system
不论排在哪都收进开头那一段（new-api `relaykit/relayconvert/internal/oai_chat/to_gemini_chat_req.go`：`systemInstruction`，用换行拼；
`to_claude_messages_req.go`：顶层 `system`）——挪到后面的这一段又排回整段历史前面，每一轮一变，后面的历史全按原价重算。

这里**走产品入口**（`POST /agent/chat`），用产品的模型类（`EffortRetryModel`，名字和真书那条一样），只在最底层（httpx 的 transport）
把发出去的请求体原样记下来；照真书那条对话的形状造：整本书焦点、开场盘点、上下文清单、思考、并排的工具调用、提议、选方向、点名技能。
比两种先后，**断字节**：

- 原样：我们发出去的那一串；
- 中转转过之后：所有 system 用换行拼成开头一段，再是工具，再是其余消息照原来的先后（`_as_relay_sends`）。

两种都要：第 N+1 轮第一次请求和第 N 轮最后一次请求的公共前缀，至少一直到第 N 轮作者那句话那一条的开头（它前面就是第 N 轮之前那几轮
的整段历史）。

挪过去之后**和作者这一轮的话合成一条 user**（CONTROL 10-12）：开头 `ROUND_TEXT_LEAD`，原来那一段，空一行，单起一行 `AUTHOR_WORDS_LEAD`，
作者原话一字不差在最后。~~单独一条 user、排在作者那句前面~~：两条 user 挨着，new-api 转 Claude 时用一个空格拼成一条，作者的话粘在
「本轮开场」末尾；`deepseek-reasoner` 2025 年对挨着的 user 回 400。只在发出去的这一串里合：存下的照旧是作者原话，下一轮重放原话那一条。
"""
from __future__ import annotations

import json
import sqlite3
from collections.abc import Callable
from pathlib import Path
from typing import Any

import httpx2
import pytest
from fastapi.testclient import TestClient

import backend.agent as agent_module
import backend.settings as settings_module
from backend.app import create_app
from backend.settings import AUTHOR_WORDS_LEAD, OPENING_LEAD, ROUND_TEXT_LEAD, app_data_dir
from backend.skills import FORCED_SKILLS_LEAD
from backend.tests.test_history_pointers import POINTER_NEEDLE

MODEL = "gemini-3.8-flash-n"
THREAD = "work~01CACHECROSSROUND00000001"
FOCUS = {"kind": "work"}
ROUND_MARK = "本轮开场上下文清单"
SKILL_BODY = "起名先看时代和身份，再看读起来顺不顺。"

CARD = {"action": "set_description", "id": "k1", "at": "origin", "description": "换了一版的描述。",
        "exists_from": "unchanged", "exists_until": "unchanged", "rationale": "第一版"}
DIRECTIONS = {"directions": [{"id": "d1", "title": "收得更冷", "note": "少写心理"}, {"id": "d2", "title": "放出火气", "note": ""}]}

# 每一轮作者说的话、前端交的那几格，和假模型每一次被问时回什么（每一次都先来一段思考）：一组工具（可以并排几个），或者一句话收尾。
ROUNDS: list[dict[str, Any]] = [
    {"text": "帮我看看第三章，给几个改法",
     "forwarded": {"contextText": "【写作守则】第三人称\n【当前章】第3章 青绫纸\n【选区】雨落到第三更", "includeRecap": True},
     "replies": [[("read_chapter", {"chapter_id": "c3"}), ("read_skill", {"skill": "文风"})],
                 [("propose_card", CARD)],
                 [("offer_directions", DIRECTIONS)],
                 "给了两个方向，你挑一个。"]},
    {"text": "按「收得更冷」这个方向写",
     "forwarded": {"contextText": "【写作守则】第三人称\n【当前章】第3章 青绫纸", "includeRecap": True,
                   "chosenDirectionId": "d1", "forcedSkillIds": ["names"]},
     "replies": [[("read_card", {"id": "k3", "at": "now"})], "照「收得更冷」提了。"]},
    {"text": "再看看目录",
     "forwarded": {"contextText": "【写作守则】第三人称\n【笔记】第三轮多带的一张", "includeRecap": True},
     "replies": [[("list_chapters", {}), ("read_timeline", {})], "看过目录了。"]},
]


@pytest.fixture(autouse=True)
def _fresh_provider_memory(monkeypatch: pytest.MonkeyPatch) -> None:
    """「哪一家点名不认哪一项」是进程里记住的；每条测试从头记。"""
    monkeypatch.setattr(settings_module, "_EFFORT_CEILING", {})
    monkeypatch.setattr(settings_module, "_CACHE_KEY_UNSUPPORTED", set())


def _chunk(delta: dict[str, Any] | None, finish: str | None = None, usage: dict[str, Any] | None = None) -> str:
    payload: dict[str, Any] = {"id": "c", "object": "chat.completion.chunk", "created": 0, "model": MODEL,
                               "choices": [] if delta is None else [{"index": 0, "delta": delta, "finish_reason": finish}]}
    if usage is not None:
        payload["usage"] = usage
    return "data: " + json.dumps(payload, ensure_ascii=False) + "\n\n"


def _stream(text: str) -> httpx2.Response:
    return httpx2.Response(200, headers={"content-type": "text/event-stream"}, content=(text + "data: [DONE]\n\n").encode())


def _three_rounds(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> list[list[bytes]]:
    """连发三轮，交回每一轮对话那几次请求（带着工具的那几次）的原样字节。读章时顺手写摘要那一下不带工具，不算。"""
    for folder, name, description, body in (("style", "文风", "写打斗时看", "一招一行。"),
                                            ("names", "起名", "给新人物起名时看", SKILL_BODY)):
        skill = app_data_dir() / "skills" / folder
        skill.mkdir(parents=True)
        (skill / "SKILL.md").write_text(f"---\nname: {name}\ndescription: {description}\n---\n{body}", encoding="utf-8")
    sent: list[list[bytes]] = []
    calls = 0

    def handler(request: httpx2.Request) -> httpx2.Response:
        nonlocal calls
        if "tools" not in json.loads(request.content):
            return _stream(_chunk({"role": "assistant", "content": "摘要。"}) + _chunk({}, "stop"))
        replies = ROUNDS[len(sent) - 1]["replies"]
        step = len(sent[-1])
        sent[-1].append(request.content)
        reply = replies[min(step, len(replies) - 1)]
        text = _chunk({"role": "assistant", "content": None, "reasoning_content": f"（第 {len(sent)} 轮第 {step + 1} 次的思考）"})
        if isinstance(reply, str):
            text += _chunk({"content": reply}) + _chunk({}, "stop")
        else:
            tool_calls = []
            for index, (name, args) in enumerate(reply):
                calls += 1
                tool_calls.append({"index": index, "id": f"function-call-{calls:04d}", "type": "function",
                                   "function": {"name": name, "arguments": json.dumps(args, ensure_ascii=False)}})
            text += _chunk({"tool_calls": tool_calls}) + _chunk({}, "tool_calls")
        return _stream(text + _chunk(None, usage={"prompt_tokens": 1000, "completion_tokens": 10, "total_tokens": 1010}))

    def model() -> Any:
        from openai import AsyncOpenAI
        from pydantic_ai.providers.openai import OpenAIProvider

        client = AsyncOpenAI(base_url="http://fake/v1", api_key="sk-test",
                             http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)))
        return settings_module.EffortRetryModel(MODEL, provider=OpenAIProvider(openai_client=client))

    monkeypatch.setattr(agent_module, "configured_model", model)
    client = TestClient(create_app(seeded))
    for at, spec in enumerate(ROUNDS, start=1):
        sent.append([])
        response = client.post("/agent/chat", headers={"x-agent-thread-id": THREAD, "x-agent-focus": json.dumps(FOCUS)}, json={
            "threadId": THREAD, "runId": f"run-{at}",
            "messages": [{"id": f"m-{at}", "role": "user", "content": spec["text"]}],
            "tools": [], "context": [], "forwardedProps": spec["forwarded"],
        })
        assert response.status_code == 200, response.text
        assert "RUN_ERROR" not in response.text, response.text[-1500:]
        assert len(sent[-1]) == len(spec["replies"]), (at, len(sent[-1]))
    return sent


def _as_sent(raw: bytes) -> bytes:
    return raw


def _as_relay_sends(raw: bytes) -> bytes:
    """中转转成 Gemini / Claude 原生格式之后服务商看到的先后：消息里所有 system / developer（不论排在哪）用换行拼成开头一段，再是工具，
    再是其余消息照原来的先后（new-api `oai_chat/to_gemini_chat_req.go`、`to_claude_messages_req.go`）。"""
    body = json.loads(raw)
    hoisted = ("system", "developer")
    system = "\n".join(str(one["content"]) for one in body["messages"] if one["role"] in hoisted)
    rest = [one for one in body["messages"] if one["role"] not in hoisted]
    return json.dumps({"system": system, "tools": body["tools"], "messages": rest}, ensure_ascii=False, separators=(",", ":")).encode()


def _message_start(serialized: bytes, words: str) -> int:
    """作者那句话（`words`）那一条消息开头的字节位置：`{"role":"user","content":"…"}` 的那个 `{`。

    第一轮那句话重放时和开场盘点合成了一条（单子 order-be-request-shape I5，`settings.opening_with_first_words`）：盘点逐字不变在前、空一行，
    「作者这一轮的话：」那一行起才是第一轮作者那一段——它的开头就是那一行的第一个字（第一轮发出去时那里是「本轮开场」，两轮从这里分开）。"""
    needle = json.dumps({"role": "user", "content": words}, ensure_ascii=False, separators=(",", ":")).encode()
    if serialized.count(needle) == 1:
        return serialized.index(needle)
    merged = json.dumps(f"{AUTHOR_WORDS_LEAD}\n{words}", ensure_ascii=False)[1:-1].encode()
    assert serialized.count(merged) == 1, (words, serialized.count(needle), serialized.count(merged))
    return serialized.index(merged)


def _common_prefix(left: bytes, right: bytes) -> int:
    return next((at for at, (one, other) in enumerate(zip(left, right, strict=False)) if one != other), min(len(left), len(right)))


def _around(serialized: bytes, at: int) -> str:
    return serialized[max(0, at - 90):at].decode("utf-8", "replace") + "⟦" + serialized[at:at + 90].decode("utf-8", "replace")


@pytest.mark.parametrize("view", [_as_sent, _as_relay_sends], ids=["as-sent", "as-relay-sends"])
def test_the_next_rounds_first_request_repeats_the_last_one_up_to_where_that_round_began(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, view: Callable[[bytes], bytes],
) -> None:
    """判据：第 N+1 轮第一次请求和第 N 轮最后一次请求的公共前缀（字节），至少一直到第 N 轮作者那句话那一条的开头。

    第 N 轮那一段开场不存进历史（`save_round` 只存模型的回复起那几条），下一轮重放时不在了——公共前缀到它为止是设计如此；它前面那一截
    （总说明、工具、技能、开场盘点、第 N 轮之前那几轮的整段历史）要逐字一样，上一轮写下的缓存这一轮才读得到。

    第 3 步（历史指针）起，这一截里**这一轮刚满岁数的那一轮**（离现在满 `KEEP_RECENT_ROUNDS` 轮）的长读取结果换成了指针：公共前缀到它第一个
    换掉的回包为止。K = 0（CONTROL 10-26 定）时刚满岁数的就是上一轮，换掉的回包排在上一轮作者那句话后面，这一截和换指针之前一样长。
    断在哪里由 `test_history_pointers.py` 按字节钉死，这里照旧只问「至少到这儿」。
    """
    rounds = _three_rounds(seeded, monkeypatch)
    for number in (1, 2):
        last, first = view(rounds[number - 1][-1]), view(rounds[number][0])
        same = _common_prefix(last, first)
        need = _message_start(first, ROUNDS[number - 1]["text"])
        # 上一次里已经有的指针这一次在同样的位置；多出来的第一个（这一轮刚满岁数的那一轮换的）之前要一样。
        in_last, in_first = last.count(POINTER_NEEDLE), first.count(POINTER_NEEDLE)
        if in_first > in_last:
            fresh = [at for at in range(len(first)) if first.startswith(POINTER_NEEDLE, at)][in_last]
            need = min(need, fresh)
        assert same >= need, (
            f"第 {number + 1} 轮第一次请求和第 {number} 轮最后一次只有前 {same} 字节一样，要到 {need}（第 {number} 轮作者那句话那一条）。"
            f"\n第 {number} 轮最后一次：…{_around(last, same)}\n第 {number + 1} 轮第一次：…{_around(first, same)}"
        )


def test_what_the_relay_puts_at_the_top_is_the_same_bytes_in_every_request(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """中转收到开头的那一段（所有 system）和工具清单，每一轮每一次请求逐字一样：每一轮会变的东西一样都不在里面。"""
    requests = [json.loads(_as_relay_sends(raw)) for one_round in _three_rounds(seeded, monkeypatch) for raw in one_round]
    assert all(one["system"] == requests[0]["system"] for one in requests)
    assert all(one["tools"] == requests[0]["tools"] for one in requests)
    for words in ("当前焦点是", ROUND_MARK, "第三人称", FORCED_SKILLS_LEAD, "选定的方向", "提议结局"):
        assert words not in requests[0]["system"], words


def test_the_model_still_reads_the_whole_round_text_right_before_the_authors_words(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """模型看到的一样不少：焦点、本轮上下文清单、点名技能的正文、选定的方向、提议结局都在那一条里，开头写明不是作者的话，排在作者
    这一轮的话前面（同一条里）；每一次请求只有这一条。"""
    rounds = _three_rounds(seeded, monkeypatch)
    for number, one_round in enumerate(rounds, start=1):
        spec = ROUNDS[number - 1]
        for raw in one_round:
            messages = json.loads(raw)["messages"]
            marked = [at for at, one in enumerate(messages) if ROUND_MARK in str(one.get("content"))]
            assert len(marked) == 1, (number, marked)
            [at] = marked
            said = messages[at]
            assert said["role"] == "user", said
            # 第 1 轮那一条前面是开场盘点（合成了一条，单子 order-be-request-shape I5）；本轮那一段从「本轮开场」起。
            start = said["content"].index(ROUND_TEXT_LEAD + "\n")
            assert start == 0 or (number == 1 and said["content"].startswith(OPENING_LEAD) and said["content"][:start].endswith("\n\n")), said
            content = said["content"][start:].split(f"\n\n{AUTHOR_WORDS_LEAD}\n", 1)[0]
            assert "当前焦点是整本书（work），没有落在哪一章上。" in content
            assert f"{ROUND_MARK}（作者已确认，原文如下；正文每段行首的 [N] 是那一段在那一章里的段号，说第几段照它、不要自己数，[N] 不是正文）：\n{spec['forwarded']['contextText']}" in content
            if number == 2:
                assert FORCED_SKILLS_LEAD in content and SKILL_BODY in content
                assert "作者这一轮选定的方向 id：d1" in content
            else:
                assert SKILL_BODY not in content and "选定的方向" not in content
            # 第 1 轮提的那张卡：第 2、3 轮的开场里有它的结局（还在待定）。
            if number > 1:
                assert "这条对话最近的提议结局" in content and "还在待定" in content


def test_this_rounds_words_ride_in_the_same_user_message_on_their_own_line_after_the_round_text_word_for_word(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """作者这一轮那一条 user：开头「本轮开场」，之后单起一行「作者这一轮的话：」，再之后到末尾是作者原话一字不差。作者的话不另发一条，
    这一条后面也不再跟着 user（工具来回那几次后面是模型的回复和工具结果）。"""
    rounds = _three_rounds(seeded, monkeypatch)
    for number, one_round in enumerate(rounds, start=1):
        words = ROUNDS[number - 1]["text"]
        for raw in one_round:
            messages = json.loads(raw)["messages"]
            [at] = [index for index, one in enumerate(messages) if ROUND_MARK in str(one.get("content"))]
            said = messages[at]
            assert said["role"] == "user" and isinstance(said["content"], str), said
            content = said["content"]
            label = f"\n\n{AUTHOR_WORDS_LEAD}\n"
            assert content.count(label) == 1, content
            # 第 1 轮那一条以开场盘点开头（I5），本轮那一段紧跟在它后面；别的轮「本轮开场」就是开头。
            start = content.index(ROUND_TEXT_LEAD)
            assert start == 0 or (number == 1 and content.startswith(OPENING_LEAD) and content[:start].endswith("\n\n")), content
            assert start < content.index(label)
            assert content.index(ROUND_MARK) < content.index(label)
            assert content.split(label, 1)[1] == words
            # 这一轮的话只在这一条里：没有另一条 user 是它，这一条后面也不紧跟 user。
            assert {"role": "user", "content": words} not in messages
            assert at == len(messages) - 1 or messages[at + 1]["role"] != "user", messages[at + 1]


def test_the_stored_round_keeps_only_the_authors_words_and_the_next_round_replays_them_alone(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """存下的 `round.user_message` 是作者原话，不带「本轮开场」也不带「作者这一轮的话：」；下一轮重放时那一条就是原话本身。"""
    rounds = _three_rounds(seeded, monkeypatch)
    conn = sqlite3.connect(seeded / "collab.sqlite3")
    try:
        stored = [row[0] for row in conn.execute("SELECT user_message FROM round WHERE thread_id=? ORDER BY created_at, rowid", (THREAD,))]
    finally:
        conn.close()
    assert stored == [spec["text"] for spec in ROUNDS]
    for number in (1, 2):
        replayed = json.loads(rounds[number][0])["messages"]
        words = ROUNDS[number - 1]["text"]
        if number == 1:
            # 第 1 轮那句话重放时和开场盘点合成一条（I5）：盘点、空一行、「作者这一轮的话：」那一行、原话——不带本轮那一段。
            [first] = [one for one in replayed if one["role"] == "user" and words in str(one["content"])]
            assert str(first["content"]).startswith(OPENING_LEAD) and str(first["content"]).endswith(f"\n\n{AUTHOR_WORDS_LEAD}\n{words}")
            assert ROUND_TEXT_LEAD not in str(first["content"])
            continue
        assert {"role": "user", "content": words} in replayed
        for one in replayed:
            if one["role"] == "user" and words in str(one["content"]):
                assert one == {"role": "user", "content": words}, one
