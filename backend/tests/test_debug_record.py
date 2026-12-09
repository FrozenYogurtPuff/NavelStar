"""调试页要的「每一轮真正发出去的那一份」（作者 11-15 开发者模式，单子 order-debug-mode 第 3 节；`request_record.py` 记、`debug_view.py` 读）。

走产品入口（`POST /agent/chat`）、产品的模型类（`EffortRetryModel`），只在最底层（httpx 的 transport）当服务商，把收到的请求体原样留下；读走
`GET /agent/debug/*`。判据：

- 记下的就是发出去的那一份：系统提示、instructions、工具、这一轮那一段、重发的历史，和假服务商收到的逐字一样；发完以后改了工具说明，读出来的
  照旧是发的那一刻的（刀：读的时候照现在的代码重拼 → 红）。
- 同一份固定内容只存一份；重发的历史按消息去重。
- 压缩过的对话，历史那一截是摘要不是原文。
- 这一层之前的旧轮照实说「记录之前」。
- 回包、新表、日志里没有 key：档案里的假 key 作者贴进了对话、上下文里也有，逐字扫（刀：去掉换 key → 红）。
"""
from __future__ import annotations

import json
import logging
import sqlite3
from contextlib import closing
from pathlib import Path
from typing import Any

import httpx2
import pytest
from fastapi.testclient import TestClient

import backend.agent as agent_module
import backend.settings as settings_module
from backend.app import create_app
from backend.collab import SUMMARY_LEAD, save_round
from backend.request_record import KEY_MASK
from backend.routes.collab import DebugRound, DebugRounds, DebugThreads
from backend.settings import app_data_dir, user_settings_path

MODEL = "fake-model-1"
THREAD = "work~01DEBUGRECORD00000000001"
FOCUS = {"kind": "work"}
# 假 key（测试里起的，不是谁的真 key）：够长，不会和正文里的字撞上。
FAKE_KEY = "sk-debug-fake-" + "9c41e0b7" * 4
CONTEXT = "【写作守则 —— 全书通用，每一条都要照做】\n第三人称\n\n【正文】\n第3章 青绫纸\n雨落到第三更才停。"
SKILL_BODY = "起名先看时代和身份，再看读起来顺不顺。"
Step = list[tuple[str, dict[str, Any]]] | str


@pytest.fixture(autouse=True)
def _fresh_provider_memory(monkeypatch: pytest.MonkeyPatch) -> None:
    """「哪一家点名不认哪一项」是进程里记住的；每条测试从头记。"""
    monkeypatch.setattr(settings_module, "_EFFORT_CEILING", {})
    monkeypatch.setattr(settings_module, "_CACHE_KEY_UNSUPPORTED", set())


def _chunk(delta: dict[str, Any], finish: str | None = None) -> str:
    payload = {"id": "c", "object": "chat.completion.chunk", "created": 0, "model": MODEL,
               "choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}
    return "data: " + json.dumps(payload, ensure_ascii=False) + "\n\n"


class _Provider:
    """假服务商：对话那几次（带工具的）照这一轮的脚本回、请求体原样留下（`sent[第几轮][第几次]`）；别的（压缩摘要、读章时写摘要）回一句。"""

    def __init__(self) -> None:
        self.script: list[list[Step]] = []
        self.sent: list[list[dict[str, Any]]] = []
        self.calls = 0

    def handler(self, request: httpx2.Request) -> httpx2.Response:
        body = json.loads(request.content)
        if not body.get("stream"):
            # 压缩摘要那一下（`compaction._ai_block`）不是流式的：回一整条。
            return httpx2.Response(200, json={
                "id": "c", "object": "chat.completion", "created": 0, "model": MODEL,
                "choices": [{"index": 0, "finish_reason": "stop", "message": {"role": "assistant", "content": "这几轮谈的是第三章的改法。"}}],
                "usage": {"prompt_tokens": 100, "completion_tokens": 10, "total_tokens": 110}})
        if "tools" not in body:
            text = _chunk({"role": "assistant", "content": "这几轮谈的是第三章的改法。"}) + _chunk({}, "stop")
        else:
            steps = self.script[len(self.sent) - 1]
            step = steps[min(len(self.sent[-1]), len(steps) - 1)]
            self.sent[-1].append(body)
            if isinstance(step, str):
                text = _chunk({"role": "assistant", "content": step}) + _chunk({}, "stop")
            else:
                calls = []
                for index, (name, args) in enumerate(step):
                    self.calls += 1
                    calls.append({"index": index, "id": f"call-{self.calls:04d}", "type": "function",
                                  "function": {"name": name, "arguments": json.dumps(args, ensure_ascii=False)}})
                text = _chunk({"role": "assistant", "content": None, "tool_calls": calls}) + _chunk({}, "tool_calls")
        return httpx2.Response(200, headers={"content-type": "text/event-stream"}, content=(text + "data: [DONE]\n\n").encode())

    def model(self, *_args: Any, **_kwargs: Any) -> Any:
        from openai import AsyncOpenAI
        from pydantic_ai.providers.openai import OpenAIProvider

        client = AsyncOpenAI(base_url="http://fake.invalid/v1", api_key=FAKE_KEY,
                             http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(self.handler)))
        return settings_module.EffortRetryModel(MODEL, provider=OpenAIProvider(openai_client=client))


@pytest.fixture
def provider(monkeypatch: pytest.MonkeyPatch) -> _Provider:
    """带假 key 的档案（全局设置里，同作者在设置里填的那一份）+ 一个技能（「可用技能」那一段不空），对话模型换成走假服务商的那一个。"""
    path = user_settings_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"version": 3, "profiles": [{
        "id": "fake", "name": "假档案", "baseUrl": "http://fake.invalid/v1", "apiKey": FAKE_KEY, "enabled": True,
        "enabledModels": [MODEL], "availableModels": [MODEL], "keyless": False,
    }], "agent": {"profileId": "fake", "profileName": "假档案", "model": MODEL}}, ensure_ascii=False), encoding="utf-8")
    skill = app_data_dir() / "skills" / "names"
    skill.mkdir(parents=True)
    (skill / "SKILL.md").write_text(f"---\nname: 起名\ndescription: 给新人物起名时看\n---\n{SKILL_BODY}", encoding="utf-8")
    one = _Provider()
    monkeypatch.setattr(agent_module, "configured_model", one.model)
    return one


def _say(client: TestClient, provider: _Provider, text: str, steps: list[Step], forwarded: dict[str, Any] | None = None) -> None:
    provider.script.append(steps)
    provider.sent.append([])
    at = len(provider.sent)
    response = client.post("/agent/chat", headers={"x-agent-thread-id": THREAD, "x-agent-focus": json.dumps(FOCUS)}, json={
        "threadId": THREAD, "runId": f"run-{at}", "messages": [{"id": f"m-{at}", "role": "user", "content": text}],
        "tools": [], "context": [], "forwardedProps": {"contextText": CONTEXT, "includeRecap": True, **(forwarded or {})},
    })
    assert response.status_code == 200, response.text
    assert "RUN_ERROR" not in response.text, response.text[-1500:]


def _rounds(client: TestClient) -> list[dict[str, Any]]:
    response = client.get("/agent/debug/rounds", params={"thread": THREAD})
    assert response.status_code == 200, response.text
    DebugRounds.model_validate(response.json())  # OpenAPI 里写的那个形状就是真回包的形状
    return list(response.json()["rounds"])


def _round(client: TestClient, round_id: str) -> dict[str, Any]:
    response = client.get("/agent/debug/round", params={"id": round_id})
    assert response.status_code == 200, response.text
    DebugRound.model_validate(response.json())
    return dict(response.json())


def _three_rounds(client: TestClient, provider: _Provider) -> list[str]:
    _say(client, provider, "帮我看看第三章", [[("read_chapter", {"chapter_id": "c3"})], "读过了，记号 A1。"])
    _say(client, provider, "再看看目录", [[("list_chapters", {})], "看过目录了，记号 A2。"], {"forcedSkillIds": ["names"]})
    _say(client, provider, "给第三章提个改法", [[("propose_card", {
        "action": "set_description", "id": "k1", "at": "origin", "description": "换了一版的描述。",
        "exists_from": "unchanged", "exists_until": "unchanged", "rationale": "试一版"})], "提了一条，记号 A3。"])
    return [one["roundId"] for one in _rounds(client)]


def _provider_strings(body: dict[str, Any]) -> list[str]:
    """服务商收到的消息里所有的字：每条消息的 content（字符串，或内容块里的 text）、工具调用的参数。"""
    out: list[str] = []
    for message in body["messages"]:
        content = message.get("content")
        if isinstance(content, str):
            out.append(content)
        elif isinstance(content, list):
            out.extend(str(block.get("text", "")) for block in content if isinstance(block, dict))
        out.extend(call["function"]["arguments"] for call in message.get("tool_calls") or [])
    return out


def _assert_history_is_what_was_sent(history: dict[str, Any], body: dict[str, Any]) -> int:
    """重发的历史里每一块的字都在服务商收到的那一份里：作者的话、开场、回复逐字是某一条消息的一截；工具回包解开以后和某一条 tool 消息一样；工具参数
    解开以后和某一次工具调用的参数一样。回比了几块（不许是 0）。"""
    strings = _provider_strings(body)
    joined = "\n".join(strings)
    returns = [json.loads(message["content"]) for message in body["messages"] if message["role"] == "tool"]
    calls = [json.loads(call["function"]["arguments"]) for message in body["messages"] for call in message.get("tool_calls") or []]
    checked = 0
    for group in history["rounds"]:
        for message in group["messages"]:
            for part in message["parts"]:
                if part["kind"] in ("user-prompt", "text"):
                    assert part["content"] in joined, part["content"][:80]
                elif part["kind"] == "tool-return":
                    assert part["content"] in returns, str(part["content"])[:80]
                elif part["kind"] == "tool-call":
                    args = part["args"]
                    assert (json.loads(args) if isinstance(args, str) else args) in calls
                else:
                    continue
                checked += 1
    return checked


def test_the_recorded_request_is_what_the_provider_received_even_after_the_code_changes(
    seeded: Path, provider: _Provider, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """判据「记下的就是发出去的那一份」：第 3 轮（带工具调用、前面两轮历史、点过名的技能）第一次请求——系统提示、不随轮变的 instructions 是服务商收到的
    那几条 system，逐字、按先后；工具逐个一样（名字、说明、参数）；这一轮那一段逐字在作者那一条 user 里，按块拆开拼回去就是它；历史每一块都在。
    发完以后改了一个工具的说明，读出来的照旧是发的那一刻的那一份（刀：读的时候照现在的代码重拼 → 工具那一条红）。"""
    client = TestClient(create_app(seeded))
    ids = _three_rounds(client, provider)
    tool = agent_module._get_agent()._function_toolset.tools["list_chapters"]
    sent_description = tool.description
    monkeypatch.setattr(tool, "description", "改过的说明：发完以后才改的。")
    assert agent_module._get_agent()._function_toolset.tools["list_chapters"].tool_def.description != sent_description

    view = _round(client, ids[2])
    body = provider.sent[2][0]
    assert view["recorded"] == "recorded" and view["recordNote"] is None
    system = [message["content"] for message in body["messages"] if message["role"] == "system"]
    recorded = [one["text"] for one in view["systemPrompt"]["fixed"]] + [one["text"] for one in view["systemPrompt"]["instructions"]]
    assert recorded == system
    assert any(SKILL_BODY not in one and "起名" in one for one in system)  # 「可用技能」那一段在 system 里（不点名时只列名字）
    assert [{key: one[key] for key in ("name", "description", "parameters")} for one in view["tools"]] == \
        [{key: entry["function"][key] for key in ("name", "description", "parameters")} for entry in body["tools"]]
    assert next(one["description"] for one in view["tools"] if one["name"] == "list_chapters") == sent_description
    [round_text] = [one["text"] for one in view["systemPrompt"]["roundInstructions"]]
    last_user = next(message["content"] for message in reversed(body["messages"]) if message["role"] == "user")
    assert round_text in last_user and "给第三章提个改法" in last_user
    parts = view["raw"]["request"]["roundParts"]
    assert "\n".join(one["text"] for one in parts) == round_text
    assert [one["id"] for one in parts][:2] == ["title", "focus"] and any(one["id"] == "context" for one in parts)
    assert _assert_history_is_what_was_sent(view["history"], body) >= 8
    assert [one["roundId"] for one in view["history"]["rounds"]] == ids[:2]
    assert [one["number"] for one in view["history"]["rounds"]] == [1, 2]
    assert view["history"]["opening"] is not None and view["history"]["opening"]["text"] in "\n".join(_provider_strings(body))
    assert view["history"]["summary"] is None
    # 第 2 轮点名的技能：在第 2 轮那一段里（上下文那一块分出来的「点名的技能」），正文整段，和发出去的一样。
    second = _round(client, ids[1])
    [forced] = [one for one in second["context"]["roundParts"] if one["id"] == "forced_skills"]
    assert SKILL_BODY in forced["text"] and forced["text"] in next(
        message["content"] for message in reversed(provider.sent[1][0]["messages"]) if message["role"] == "user")
    # 上下文清单按抬头分段，字和存下的一样。
    assert [(one["id"], one["title"]) for one in view["context"]["sections"]] == [("rule", "写作守则"), ("text", "正文")]
    assert "\n\n".join(one["text"] for one in view["context"]["sections"]) == CONTEXT == view["context"]["text"]
    # 这一轮：作者那一条是发出去的样子；模型每一步、提了哪一条。
    assert [part["kind"] for message in view["thisRound"]["request"] for part in message["parts"]] == ["user-prompt"]
    assert [one["kind"] for one in view["thisRound"]["segments"]] == ["tool", "text"]
    assert [one["tool"] for one in view["thisRound"]["proposals"]] == ["propose_card"]
    assert view["overview"]["model"]["model"] == MODEL and view["overview"]["firstRequest"]["estimatedTokens"] > 0


def test_the_fixed_part_is_stored_once_and_history_messages_are_shared(seeded: Path, provider: _Provider) -> None:
    """判据「同一份固定内容只存一份」：三轮系统提示、技能、工具都没变 → `request_fixed` 一行，三轮指着它；重发的历史按消息去重：第 1 轮那几条在第 2、3 轮
    发的时候是同一份，存一份。"""
    client = TestClient(create_app(seeded))
    ids = _three_rounds(client, provider)
    with closing(sqlite3.connect(seeded / "collab.sqlite3")) as conn:
        assert conn.execute("SELECT COUNT(*) FROM request_fixed").fetchone()[0] == 1
        hashes = [row[0] for row in conn.execute("SELECT fixed_hash FROM round_request ORDER BY recorded_at")]
        histories = {row[0]: json.loads(row[1]) for row in conn.execute("SELECT round_id, history_json FROM round_request")}
        stored = conn.execute("SELECT COUNT(*) FROM request_message").fetchone()[0]
    assert len(hashes) == 3 and len(set(hashes)) == 1
    first_in_second = histories[ids[1]][0]["messages"]
    first_in_third = histories[ids[2]][0]["messages"]
    assert first_in_second and first_in_second == first_in_third
    references = sum(len(group["messages"]) for history in histories.values() for group in history)
    assert stored < references


def test_a_compressed_thread_records_the_summary_not_the_covered_rounds(
    seeded: Path, provider: _Provider, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """判据「压缩过的对话，历史那一截是摘要不是原文」：前两轮压掉以后，第 4 轮记下的历史第一段前面是摘要（发出去的那一段从 `SUMMARY_LEAD` 起，程序写的、
    模型归纳的两块和库里那一份一样，压的是第 1–2 轮），压掉的那两轮不在历史里、它们的回复记号也不在（压之前那一轮的历史里在）。"""
    from backend import compaction, context_length
    from backend.collab import load_history_rounds
    from backend.context_length import estimate_messages

    monkeypatch.setattr(context_length, "calibration", lambda _record: 1.0)
    monkeypatch.setattr(compaction, "calibration", lambda _record: 1.0)
    client = TestClient(create_app(seeded))
    _say(client, provider, "第一轮：" + "她推门进来，雨水顺着伞骨往下淌。" * 60, ["第一轮回答记号 Z1。"])
    _say(client, provider, "第二轮：接着说", ["第二轮回答记号 Z2。"])
    _say(client, provider, "第三轮：再说一句", ["第三轮回答记号 Z3。"])
    sizes = [estimate_messages(one) for one in load_history_rounds(seeded, THREAD, with_summary=False)]
    monkeypatch.setenv("NAVELSTAR_CHAT_LINES", f"{10**9},{10**9},{sizes[-1]}")
    compacted = compaction.compact_now(seeded, THREAD, "manual")
    assert compacted["outcome"] == "replaced", compacted
    _say(client, provider, "第四轮：压完以后", ["第四轮回答记号 Z4。"])
    ids = [one["roundId"] for one in _rounds(client)]
    assert [one["compressed"] for one in _rounds(client)] == [True, True, False, False]

    before = _round(client, ids[2])
    assert "第一轮回答记号 Z1" in json.dumps(before["history"], ensure_ascii=False)
    after = _round(client, ids[3])
    body = provider.sent[3][0]
    with closing(sqlite3.connect(seeded / "collab.sqlite3")) as conn:
        conn.row_factory = sqlite3.Row
        row = conn.execute("SELECT * FROM thread_summary WHERE status='active'").fetchone()
    summary = after["history"]["summary"]
    assert summary["summaryId"] == row["id"] and (summary["firstRound"], summary["lastRound"]) == (1, 2)
    assert summary["coveredRoundIds"] == ids[:2]
    assert summary["programBlock"]["text"] == row["program_block"] and summary["aiBlock"]["text"] == row["ai_block"]
    assert summary["sent"]["text"].startswith(SUMMARY_LEAD) and summary["sent"]["text"] in "\n".join(_provider_strings(body))
    assert [one["roundId"] for one in after["history"]["rounds"]] == ids[2:3]
    recorded_history = json.dumps(after["history"]["rounds"], ensure_ascii=False)
    for marker in ("第一轮回答记号 Z1", "第二轮回答记号 Z2"):
        assert marker not in recorded_history and marker not in json.dumps(body, ensure_ascii=False)
    assert "第三轮回答记号 Z3" in recorded_history
    _assert_history_is_what_was_sent(after["history"], body)


def test_a_round_from_before_the_record_says_so_and_does_not_rebuild_it(seeded: Path, provider: _Provider) -> None:
    """判据「旧轮回『记录之前』」：没有 `round_request` 那一行的轮（这一层之前存的，同旧书）照实说，系统提示词、工具、历史都是 null（不拿现在的代码补拼）；
    上下文、这一轮照旧读得到。同一条对话里后来的新轮照常记。"""
    client = TestClient(create_app(seeded))
    from pydantic_ai.messages import ModelResponse, TextPart
    save_round(seeded, thread_id=THREAD, round_id="01OLDROUND0000000000000001", focus=FOCUS, user_message="旧的一轮",
               context_text=CONTEXT, messages=[ModelResponse(parts=[TextPart("旧回答。")])], tool_calls=[])
    _say(client, provider, "新的一轮", ["新回答。"])
    rows = _rounds(client)
    assert [(one["recorded"], one["recordNote"]) for one in rows] == [
        ("before", "这一轮在记录之前，只有上下文和消息"), ("recorded", None)]
    old = _round(client, "01OLDROUND0000000000000001")
    assert (old["recorded"], old["recordNote"]) == ("before", "这一轮在记录之前，只有上下文和消息")
    assert old["systemPrompt"] is None and old["tools"] is None and old["history"] is None and old["thisRound"]["request"] is None
    assert old["context"]["text"] == CONTEXT and old["thisRound"]["assistantText"] == "旧回答。"
    assert old["raw"]["request"] is None


def _scan_tables(package: Path, tables: tuple[str, ...]) -> str:
    with closing(sqlite3.connect(package / "collab.sqlite3")) as conn:
        return "\n".join(str(value) for table in tables for row in conn.execute(f"SELECT * FROM {table}") for value in row)


def test_no_key_in_the_new_tables_the_responses_or_the_log(
    seeded: Path, provider: _Provider, caplog: pytest.LogCaptureFixture,
) -> None:
    """判据「回包和新表里没有 key」：档案里那把假 key，作者贴进了对话、上下文清单里也有，服务商收到的请求体里确实有它（先核这一点，不然是空对空）；
    记下的三张表、调试页三个接口的回包、这一轮的日志里一处都没有，换成了 `KEY_MASK`（长度不留）。旧表里作者的原话照存（不归这一单），读出来也换掉。"""
    caplog.set_level(logging.DEBUG)
    client = TestClient(create_app(seeded))
    _say(client, provider, f"我的 key 是 {FAKE_KEY}，帮我看看第三章", [[("read_chapter", {"chapter_id": "c3"})], "读过了。"],
         {"contextText": f"{CONTEXT}\n备忘：{FAKE_KEY}"})
    _say(client, provider, "接着说", ["好的。"])
    assert FAKE_KEY in json.dumps(provider.sent[0][0], ensure_ascii=False) and FAKE_KEY in json.dumps(provider.sent[1][0], ensure_ascii=False)
    assert FAKE_KEY in _scan_tables(seeded, ("round",))
    stored = _scan_tables(seeded, ("request_fixed", "request_message", "round_request"))
    assert FAKE_KEY not in stored and KEY_MASK in stored
    for half in (FAKE_KEY[:len(FAKE_KEY) // 2], FAKE_KEY[len(FAKE_KEY) // 2:]):
        assert half not in stored
    ids = [one["roundId"] for one in _rounds(client)]
    DebugThreads.model_validate(client.get("/agent/debug/threads").json())
    texts = [client.get("/agent/debug/threads").text, client.get("/agent/debug/rounds", params={"thread": THREAD}).text,
             *(client.get("/agent/debug/round", params={"id": one}).text for one in ids)]
    for text in texts:
        assert FAKE_KEY not in text
    assert all(KEY_MASK in text for text in texts)
    assert FAKE_KEY not in caplog.text


def test_unknown_thread_and_round_are_404_and_a_book_without_collab_is_empty(seeded: Path) -> None:
    """没有这条对话 / 这一轮 404；还没聊过的书（没有协作库）对话列表是空的，读也不建库。"""
    client = TestClient(create_app(seeded))
    listing = client.get("/agent/debug/threads")
    assert listing.status_code == 200 and listing.json()["threads"] == [] and listing.json()["info"]["roundCount"] == 0
    assert not (seeded / "collab.sqlite3").exists()
    assert client.get("/agent/debug/rounds", params={"thread": "nope"}).status_code == 404
    assert client.get("/agent/debug/round", params={"id": "nope"}).status_code == 404
