"""智能体人设（作者 11-12；单子 orders/order-be-persona.md，合同 contracts/persona.json，`backend/persona.py`）。

作者要的是「严禁、绝对绝对不允许这个扮演污染文章的修改，在proposal中出现」：人设只在主请求跑完以后的「回复改写」那一次出现。这里每一条都走产品入口
（`POST /agent/chat`、`/settings/personas…`、`/agent/threads/{id}/auto-step`、压缩、整理器），模型是产品的那一类（`EffortRetryModel`，OpenAI 协议，
`settings.with_auto_retry` 打开重试，同 `configured_model`），服务商在 httpx 那一层造：**每一次请求的原样字节都记下来**。认法：messages 里带着人设改写
那段说明（`REWRITE_INSTRUCTIONS` 头一行）的是人设改写那一次；带 `tools` 的是主请求（每一步）/ 替身那一次；别的（交接写正文、压缩摘要……）各自那一路。

判据（单子「判据」1–8）：
1. 关着、开着没选：发给模型的请求和没有人设那一格时逐字节相同、次数相同，事件流里没有人设那一条，`round_persona` 没写。
2. 开着选了一个：主请求（每一步、含调工具那几步）里人设的名称和描述一个字都找不到；改写那一次里都在，且不带 tools（作者 11-12 改：人设只有名称 + 人设描述两格）。
3. 下一轮的历史里是原回复，改写的字找不到。
4. 主请求提了提议：开人设和关人设各跑一遍，存下的提议逐字相同。
5. 引文守卫：改写把「」里的字改了 → 显示原回复、状态 quote_changed。
6. 改写两次都 503 → 显示原回复、状态 failed，这一轮其它照常。（另：等不到下一块字算超时，同样 failed。）
7. 压缩摘要、替身、交接写正文、整理索引那几路请求里找不到人设的字（连改写出来的字也找不到）。
8. 接口：上限、重名 422；删正在用的那一个 → activeId null；关开关不删人设。

单子 orders/order-persona-3.md（作者 11-12「先显示原回复，改写好了再换掉」）：
9. 开着人设：主请求的回复文字照常以 TEXT_MESSAGE 推，和关着人设时逐条一样，拼起来是原回复；改写的 delta 照旧。
10. 设置多一格 `showOriginalWhileRewriting`：缺省 true、能改、读回来对，GET 和所有写入的回包都带。
11. waiting 那一块带开跑那一刻的 `showOriginalWhileRewriting`：跑的途中改设置，这一轮那一格不变，下一轮起用新的。
"""
from __future__ import annotations

import asyncio
import json
import re
import sqlite3
from collections.abc import AsyncIterator, Callable
from contextlib import closing
from pathlib import Path
from typing import Any

import httpx2
import pytest
from fastapi.testclient import TestClient

import backend.agent as agent_module
import backend.settings as settings_module
from backend import auto_retry, persona
from backend.app import create_app
from backend.settings import user_settings_path
from backend.storage import seed_package

ROOT = Path(__file__).resolve().parents[2]
CONTRACT: dict[str, Any] = json.loads((ROOT / "contracts" / "persona.json").read_text(encoding="utf-8"))
THREAD = "persona-thread"
CHAT = "gemini-4-argon"
REWRITE_HEAD = persona.REWRITE_INSTRUCTIONS.splitlines()[0]
# 一个人设两格：名称、人设描述（作者 11-12 改：不分固定字段）。描述里写了性格、语气、口头禅、称呼。
PERSONA: dict[str, Any] = {"name": "星野编辑",
                           "description": "嘴硬心软的老编辑，挑刺很准。说话慢悠悠，爱用反问句。口头禅：且听我一言、妙哉妙哉；称呼作者为掌柜。"}
# 人设那几格（判据 2：主请求里一个都找不到，改写那一次里都在）。
# 判据 2「主请求里找不到名称和描述」：名称、整段描述，再加描述里的几截（只塞进去一部分也认得出）。
PERSONA_WORDS: list[str] = [str(PERSONA["name"]), str(PERSONA["description"]), "嘴硬心软的老编辑", "爱用反问句", "且听我一言",
                            "称呼作者为掌柜"]
AUTHOR = "看看第三章的节奏"
# 原回复两块：调工具那一次回复里先说的一句、拿到结果以后那一段（引文、> 开头的行各一处）。
BEFORE_TOOL = "我先翻一下章节清单。"
AFTER_TOOL = "第三章那句「灯先别吹」可以留着，中段节奏偏慢。\n> 雨声一阵紧一阵"
ORIGINAL = f"{BEFORE_TOOL}\n\n{AFTER_TOOL}"
# 改写成了的那一份：带着人设的口头禅、称呼，引文和 > 那一行原样。
REWRITTEN = "且听我一言，掌柜：章节清单翻过了。那句「灯先别吹」留着便是，中段嘛，是不是慢了些？\n> 雨声一阵紧一阵\n妙哉妙哉。"
# 只在改写出来的字里有的记号（判据 3、7：改写的字不能进历史、不能进别的那几路）。人设描述里那一处后面是「；」，这一串只有改写里有。
MARK = "妙哉妙哉。"


def _chunk(delta: dict[str, Any] | None, finish: str | None = None, usage: dict[str, Any] | None = None) -> str:
    payload: dict[str, Any] = {"id": "c", "object": "chat.completion.chunk", "created": 0, "model": CHAT,
                               "choices": [] if delta is None else [{"index": 0, "delta": delta, "finish_reason": finish}]}
    if usage is not None:
        payload["usage"] = usage
    return "data: " + json.dumps(payload, ensure_ascii=False) + "\n\n"


def _sse(text: str) -> httpx2.Response:
    return httpx2.Response(200, headers={"content-type": "text/event-stream"}, content=text.encode())


def _text_reply(text: str, usage: dict[str, Any] | None = None) -> httpx2.Response:
    """一段话，五个字一块地流（改写那一次就是一条条 delta），最后一块带用量（给了才带）。"""
    pieces = [text[at:at + 5] for at in range(0, len(text), 5)] or [""]
    body = _chunk({"role": "assistant", "content": ""}) + "".join(_chunk({"content": one}) for one in pieces)
    return _sse(body + _chunk({}, "stop") + (_chunk(None, usage=usage) if usage else "") + "data: [DONE]\n\n")


def _status(status: int) -> httpx2.Response:
    return httpx2.Response(status, json={"error": {"message": f"status {status}"}})


class _Stalls(httpx2.AsyncByteStream):
    """流了一块以后停 `STALL_SECONDS` 秒才把剩下的流完（超时那一条：等待时间调到比它短，等不到就算超时；不设超时的话会等到它流完、改写成了）。"""

    def __init__(self, first: str, rest: str) -> None:
        self.first, self.rest = first, rest

    async def __aiter__(self) -> AsyncIterator[bytes]:
        yield self.first.encode()
        await asyncio.sleep(STALL_SECONDS)
        yield self.rest.encode()


STALL_SECONDS = 5.0


def _stalls_after(text: str, rest: str) -> httpx2.Response:
    first = _chunk({"role": "assistant", "content": ""}) + _chunk({"content": text})
    tail = _chunk({"content": rest}) + _chunk({}, "stop") + "data: [DONE]\n\n"
    return httpx2.Response(200, headers={"content-type": "text/event-stream"}, stream=_Stalls(first, tail))


# 一次回复：一句话（str）/ 一次调几个工具（list[(名, 参数)]）/ 先说一句再调工具（(str, list)）/ 原样回（httpx2.Response）/ 照请求体现算（callable）。
Reply = Any


class _Provider:
    """假服务商：主请求照 `main`、改写那一次照 `rewrite` 按先后回（用完了主请求回「好的。」、改写回 `REWRITTEN`），别的那几路照 `other`。
    `log` 是每一次请求的（类别，原样字节），按先后。`before_main(n)`：回第 n 次主请求之前做的事。"""

    def __init__(self, main: list[Reply] | None = None, rewrite: list[Reply] | None = None,
                 other: Callable[[dict[str, Any]], httpx2.Response] | None = None,
                 before_main: Callable[[int], None] | None = None) -> None:
        self.main_script, self.rewrite_script = list(main or []), list(rewrite or [])
        self.other = other
        self.before_main = before_main
        self.log: list[tuple[str, bytes]] = []
        self.calls = 0

    @staticmethod
    def kind(body: dict[str, Any]) -> str:
        if any(REWRITE_HEAD in str(message.get("content")) for message in body.get("messages", [])):
            return "rewrite"
        return "main" if "tools" in body else "other"

    def raw(self, kind: str) -> list[bytes]:
        return [raw for one, raw in self.log if one == kind]

    def bodies(self, kind: str) -> list[dict[str, Any]]:
        return [json.loads(raw) for raw in self.raw(kind)]

    def texts(self, kind: str) -> list[str]:
        """一次请求发出去的原样（解开 JSON 转义的那一层再比：中文在请求体里是原字，换行是 \\n）。"""
        return [json.dumps(json.loads(raw), ensure_ascii=False) for raw in self.raw(kind)]

    def _calls(self, calls: list[tuple[str, dict[str, Any]]]) -> list[dict[str, Any]]:
        out = []
        for index, (name, args) in enumerate(calls):
            self.calls += 1
            out.append({"index": index, "id": f"call-{self.calls:04d}", "type": "function",
                        "function": {"name": name, "arguments": json.dumps(args, ensure_ascii=False)}})
        return out

    def _answer(self, reply: Reply, body: dict[str, Any]) -> httpx2.Response:
        if isinstance(reply, httpx2.Response):
            return reply
        if callable(reply):
            return self._answer(reply(body), body)
        if not body.get("stream"):
            # 不流的那一次（替身那一步走 `Agent.run`）：回一整条 JSON。
            message: dict[str, Any] = ({"role": "assistant", "content": reply} if isinstance(reply, str)
                                       else {"role": "assistant", "content": None, "tool_calls": [
                                           {key: value for key, value in one.items() if key != "index"} for one in self._calls(reply)]})
            return httpx2.Response(200, json={"id": "c", "object": "chat.completion", "created": 0, "model": CHAT, "choices": [
                {"index": 0, "message": message, "finish_reason": "stop" if isinstance(reply, str) else "tool_calls"}]})
        if isinstance(reply, str):
            return _text_reply(reply)
        if isinstance(reply, tuple):
            text, calls = reply
            return _sse(_chunk({"role": "assistant", "content": text}) + _chunk({"tool_calls": self._calls(calls)})
                        + _chunk({}, "tool_calls") + "data: [DONE]\n\n")
        return _sse(_chunk({"role": "assistant", "tool_calls": self._calls(reply)}) + _chunk({}, "tool_calls") + "data: [DONE]\n\n")

    def handler(self, request: httpx2.Request) -> httpx2.Response:
        body = json.loads(request.content)
        kind = self.kind(body)
        self.log.append((kind, bytes(request.content)))
        if kind == "rewrite":
            return self._answer(self.rewrite_script.pop(0) if self.rewrite_script else REWRITTEN, body)
        if kind == "main":
            if self.before_main is not None:
                self.before_main(len(self.raw("main")))
            return self._answer(self.main_script.pop(0) if self.main_script else "好的。", body)
        return self.other(body) if self.other is not None else _text_reply("好的。")

    def model(self, name: str = CHAT) -> Any:
        from openai import AsyncOpenAI
        from pydantic_ai.providers.openai import OpenAIProvider

        client = AsyncOpenAI(base_url="http://chat/v1", api_key="sk-persona-test", max_retries=0,
                             http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(self.handler)))
        return settings_module.with_auto_retry(settings_module.EffortRetryModel(name, provider=OpenAIProvider(openai_client=client)))

    def install(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(agent_module, "configured_model", lambda *_args: self.model())


@pytest.fixture(autouse=True)
def _fresh_provider_memory(monkeypatch: pytest.MonkeyPatch) -> None:
    """「哪一家点名不认哪一项」是进程里记住的；每条测试从头记。"""
    monkeypatch.setattr(settings_module, "_EFFORT_CEILING", {})
    monkeypatch.setattr(settings_module, "_CACHE_KEY_UNSUPPORTED", set())
    monkeypatch.setattr(settings_module, "_CACHE_CONTROL_UNSUPPORTED", set())
    monkeypatch.setattr(settings_module, "_CACHE_TTL_UNSUPPORTED", set())


@pytest.fixture(autouse=True)
def waits(monkeypatch: pytest.MonkeyPatch) -> list[float]:
    """自动重试那一下不真等，记下要等多久。"""
    slept: list[float] = []

    async def record(seconds: float) -> None:
        slept.append(seconds)

    monkeypatch.setattr(auto_retry, "sleep", record)
    return slept


def _model_settings() -> None:
    """对话模型选着档案甲的 `CHAT`。人设那一格不写（同这个功能出现之前的设置文件）。"""
    path = user_settings_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({
        "version": 3,
        "profiles": [{"id": "a", "name": "档案甲", "baseUrl": "http://chat/v1", "apiKey": "sk-persona-test", "enabled": True,
                      "enabledModels": [CHAT]}],
        "agent": {"profileId": "a", "profileName": "档案甲", "model": CHAT, "reasoningEffort": "high"},
    }, ensure_ascii=False), encoding="utf-8")


def _book(root: Path) -> Path:
    root.mkdir(parents=True, exist_ok=True)
    package = root / "巡夜录.navelstar"
    seed_package(package)
    return package


def _use_persona(client: TestClient, *, enabled: bool = True, active: bool = True) -> str:
    created = client.post("/settings/personas", json=PERSONA)
    assert created.status_code == 200, created.text
    persona_id = str(created.json()["id"])
    if active:
        assert client.put("/settings/personas/active", json={"activeId": persona_id}).status_code == 200
    assert client.put("/settings/personas/enabled", json={"enabled": enabled}).status_code == 200
    return persona_id


def _chat(client: TestClient, words: str = AUTHOR, run: str = "run-1", forwarded: dict[str, Any] | None = None,
          thread: str = THREAD) -> list[dict[str, Any]]:
    response = client.post("/agent/chat", headers={"x-agent-thread-id": thread, "x-agent-focus": "{}", "content-type": "application/json"},
                           content=json.dumps({"threadId": thread, "runId": run, "messages": [{"id": f"m-{run}", "role": "user", "content": words}],
                                               "tools": [], "context": [], "forwardedProps": {"contextText": "", **(forwarded or {})}},
                                              ensure_ascii=False).encode())
    assert response.status_code == 200, response.text
    return [json.loads(line[len("data: "):]) for line in response.text.splitlines() if line.startswith("data: ")]


def _persona_events(events: list[dict[str, Any]]) -> list[dict[str, Any]]:
    return [event["value"] for event in events if event["type"] == "CUSTOM" and event.get("name") == persona.PERSONA_EVENT]


def _text_messages(events: list[dict[str, Any]]) -> list[str]:
    """流里每一条回复文字消息（TEXT_MESSAGE_START 开、按 messageId 收 CONTENT）的全文，按开头的先后。START / END 要成对。"""
    order = [event["messageId"] for event in events if event["type"] == "TEXT_MESSAGE_START"]
    assert order == [event["messageId"] for event in events if event["type"] == "TEXT_MESSAGE_END"]
    return ["".join(event["delta"] for event in events if event["type"] == "TEXT_MESSAGE_CONTENT" and event["messageId"] == one)
            for one in order]


def _kinds(events: list[dict[str, Any]]) -> list[str]:
    return [event["type"] if event["type"] != "CUSTOM" else f"{event.get('name')}:{event['value'].get('phase', '')}" for event in events]


def _stored(package: Path) -> list[dict[str, Any]]:
    with closing(sqlite3.connect(package / "collab.sqlite3")) as conn:
        conn.row_factory = sqlite3.Row
        return [dict(row) for row in conn.execute("SELECT * FROM round_persona ORDER BY created_at")]


def _rounds(client: TestClient, thread: str = THREAD) -> list[dict[str, Any]]:
    response = client.get(f"/agent/threads/{thread}")
    assert response.status_code == 200, response.text
    return list(response.json()["rounds"])


def _found(text: str, words: list[str]) -> list[str]:
    return [one for one in words if one in text]


def _tool_then_text() -> list[Reply]:
    """主请求两步：先说一句、调一次工具；拿到结果以后说一段。"""
    return [(BEFORE_TOOL, [("list_chapters", {})]), AFTER_TOOL]


# ---------------------------------------------------------------------------
# 判据 1：关着、开着没选
# ---------------------------------------------------------------------------


def _one_round(root: Path, monkeypatch: pytest.MonkeyPatch, set_up: Callable[[TestClient], object]) -> tuple[_Provider, list[dict[str, Any]], Path]:
    package = _book(root)
    client = TestClient(create_app(package))
    set_up(client)
    provider = _Provider(_tool_then_text())
    provider.install(monkeypatch)
    return provider, _chat(client), package


def test_off_or_on_without_a_pick_sends_byte_for_byte_the_same_requests_and_writes_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """判据 1。三本一样的书、同一条对话、同一份脚本：设置里没有人设那一格（这个功能出现之前）/ 有人设、选了、开关关着 / 开着、没选。
    发出去的每一次请求逐字节相同、次数相同，事件流里没有人设那一条、回复文字照常推，`round_persona` 没写。变异点：关着也发人设改写。"""
    _model_settings()

    def on_without_a_pick(client: TestClient) -> None:
        # 人设还在（上一本那一步建的），开关打开、不选。
        assert client.put("/settings/personas/active", json={"activeId": None}).status_code == 200
        assert client.put("/settings/personas/enabled", json={"enabled": True}).status_code == 200
        assert len(client.get("/settings/personas").json()["personas"]) == 1

    runs = {
        "no-setting": _one_round(tmp_path / "a", monkeypatch, lambda client: None),
        "off": _one_round(tmp_path / "b", monkeypatch, lambda client: _use_persona(client, enabled=False)),
        "on-without-a-pick": _one_round(tmp_path / "c", monkeypatch, on_without_a_pick),
    }
    baseline = runs["no-setting"][0].log
    assert [kind for kind, _ in baseline] == ["main", "main"]
    for name, (provider, events, package) in runs.items():
        assert provider.log == baseline, name
        assert _persona_events(events) == [], name
        assert events[-1]["type"] == "RUN_FINISHED", name
        # 回复文字照常以 TEXT_MESSAGE 推（两块）。
        assert "".join(event["delta"] for event in events if event["type"] == "TEXT_MESSAGE_CONTENT") == BEFORE_TOOL + AFTER_TOOL, name
        assert _stored(package) == [], name
        assert _rounds(TestClient(create_app(package)))[0]["persona"] is None, name


# ---------------------------------------------------------------------------
# 判据 2：主请求里一个字都没有，改写那一次里都在、不带工具
# ---------------------------------------------------------------------------


def test_the_persona_reaches_only_the_rewrite_request_which_carries_no_tools(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """判据 2。变异点：人设塞进主请求的 instructions；改写请求挂上工具。"""
    _model_settings()
    package = _book(tmp_path)
    client = TestClient(create_app(package))
    persona_id = _use_persona(client)
    provider = _Provider(_tool_then_text())
    provider.install(monkeypatch)
    events = _chat(client)

    assert [kind for kind, _ in provider.log] == ["main", "main", "rewrite"]
    for sent in provider.texts("main"):
        assert _found(sent, PERSONA_WORDS) == []
        assert REWRITE_HEAD not in sent
    [rewrite] = provider.bodies("rewrite")
    [rewrite_text] = provider.texts("rewrite")
    assert _found(rewrite_text, PERSONA_WORDS) == PERSONA_WORDS
    assert "tools" not in rewrite and "tool_choice" not in rewrite
    # 输入只有人设、作者这一轮那句话、原回复：一条说明、一条 user。
    assert [message["role"] for message in rewrite["messages"]] == ["system", "user"]
    assert rewrite["messages"][0]["content"] == persona.REWRITE_INSTRUCTIONS
    assert rewrite["messages"][1]["content"] == persona.rewrite_prompt(
        {**PERSONA, "id": persona_id}, AUTHOR, ORIGINAL)
    assert rewrite["reasoning_effort"] == persona.REWRITE_EFFORT

    # 事件：主请求的回复文字照常以 TEXT_MESSAGE 推，两块、拼起来就是原回复（单子 order-persona-3；~~一个字都没以 TEXT_MESSAGE 推~~）；waiting 紧跟着
    # 开头那一份进行中，带开跑那一刻的「未改写完成前显示原文」（缺省开着）；改写的字一块块推，在原回复的字都推完以后，done 在 RUN_FINISHED 之前。
    assert _text_messages(events) == [BEFORE_TOOL, AFTER_TOOL]
    kinds = _kinds(events)
    assert kinds[:3] == ["RUN_STARTED", "navelstar.round_live:", f"{persona.PERSONA_EVENT}:waiting"]
    assert kinds[-2:] == [f"{persona.PERSONA_EVENT}:done", "RUN_FINISHED"]
    assert kinds.index(f"{persona.PERSONA_EVENT}:writing") > kinds.index("TOOL_CALL_RESULT")
    assert kinds.index(f"{persona.PERSONA_EVENT}:writing") > max(index for index, kind in enumerate(kinds) if kind == "TEXT_MESSAGE_END")
    values = _persona_events(events)
    assert values[0] == {"phase": "waiting", "personaId": persona_id, "personaName": PERSONA["name"], "showOriginalWhileRewriting": True}
    assert "".join(one["delta"] for one in values if one["phase"] == "delta") == REWRITTEN
    done = values[-1]
    assert {key: done[key] for key in ("status", "text", "originalText", "message", "name")} == {
        "status": "ok", "text": REWRITTEN, "originalText": ORIGINAL, "message": None, "name": PERSONA["name"]}

    # 读一轮：显示用的是改写的，原回复（segments / assistantText）一个字不动；用量单记，这一轮的 usage 只算主请求那两次。
    [stored_round] = _rounds(client)
    assert stored_round["assistantText"] == BEFORE_TOOL + AFTER_TOOL
    assert [one["text"] for one in stored_round["segments"] if one["kind"] == "text"] == [BEFORE_TOOL, AFTER_TOOL]
    assert stored_round["persona"]["text"] == REWRITTEN and stored_round["persona"]["originalText"] == ORIGINAL
    assert stored_round["persona"]["status"] == "ok"
    assert stored_round["usage"]["requests"] == 2
    meta = client.get(f"/agent/threads/{THREAD}/runs/run-1/meta").json()
    assert meta["persona"] == stored_round["persona"]
    assert meta["persona"]["usage"]["profileName"] == "档案甲" and meta["persona"]["usage"]["model"] == CHAT
    # 这一轮记的「每一次请求真发出去的思考深度」只有主请求那两次（改写那一次的 low 不算进去）。
    assert stored_round["model"]["sentEfforts"] == ["high", "high"]


def test_the_rewrite_usage_is_recorded_apart_from_the_round(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """单子「用量」：改写那一次单独记一份，和主请求分得开。"""
    _model_settings()
    package = _book(tmp_path)
    client = TestClient(create_app(package))
    _use_persona(client)
    usage = {"prompt_tokens": 1200, "completion_tokens": 80, "prompt_tokens_details": {"cached_tokens": 1000}}
    provider = _Provider(["好的，第三章读过了。"], [_text_reply(REWRITTEN.replace("「灯先别吹」", "").replace("\n> 雨声一阵紧一阵", ""), usage)])
    provider.install(monkeypatch)
    _chat(client)
    [stored_round] = _rounds(client)
    assert stored_round["persona"]["status"] == "ok"
    assert {key: stored_round["persona"]["usage"][key] for key in ("inputTokens", "outputTokens", "cacheReadTokens")} == {
        "inputTokens": 1200, "outputTokens": 80, "cacheReadTokens": 1000}
    assert stored_round["usage"]["requests"] == 1 and stored_round["usage"]["inputTokens"] is None


# ---------------------------------------------------------------------------
# 判据 3：下一轮的历史里是原回复
# ---------------------------------------------------------------------------


def test_the_next_round_is_sent_the_original_reply_and_a_mid_round_change_waits_for_the_next_round(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """判据 3。第一轮开着人设（主请求跑到一半作者关掉了开关：这一轮照开跑时那一份改写）；第二轮的主请求里是第一轮的原回复，改写的字找不到，
    也不再改写。变异点：存进历史的是改写的字。"""
    _model_settings()
    package = _book(tmp_path)
    client = TestClient(create_app(package))
    _use_persona(client)

    def switch_off(number: int) -> None:
        if number == 1:
            persona.set_enabled(False)

    provider = _Provider([*_tool_then_text(), "第二轮的回答。"], before_main=switch_off)
    provider.install(monkeypatch)
    first = _chat(client)
    assert _persona_events(first)[-1]["status"] == "ok"
    second = _chat(client, "那第四章呢", run="run-2")
    assert _persona_events(second) == []
    assert [kind for kind, _ in provider.log] == ["main", "main", "rewrite", "main"]
    next_round = provider.texts("main")[-1]
    assert BEFORE_TOOL in next_round and "第三章那句「灯先别吹」可以留着，中段节奏偏慢。" in next_round
    assert MARK not in next_round and "掌柜" not in next_round
    from backend.collab import load_history
    history = json.dumps([message.model_dump(mode="json") if hasattr(message, "model_dump") else str(message)
                          for message in load_history(str(package), THREAD)], ensure_ascii=False, default=str)
    assert AFTER_TOOL.splitlines()[0] in history and MARK not in history
    # 存下的历史里（连每一次请求记下的 instructions）也找不到人设的名称和描述。
    assert _found(history, PERSONA_WORDS) == []


# ---------------------------------------------------------------------------
# 判据 4：提议逐字相同
# ---------------------------------------------------------------------------


def _proposals(client: TestClient) -> list[dict[str, Any]]:
    keys = ("kind", "target", "payload", "rationale", "status", "base", "variantGroup", "variantIndex", "versionNumber")
    return [{key: one.get(key) for key in keys} for one in client.get("/change-items").json()]


_IDS = re.compile(rb"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|\b[0-9a-f]{32}\b")
# 每本书各自起的 id、时刻：比提议的时候去掉，别的一格不少。
_RANDOM_KEYS = {"id", "setId", "itemId", "item_id", "set_id", "createdAt", "updatedAt", "adoptedAt", "revertedAt", "versionRootId"}


def _without_ids(value: Any) -> Any:
    if isinstance(value, dict):
        return {key: _without_ids(one) for key, one in value.items() if key not in _RANDOM_KEYS}
    if isinstance(value, list):
        return [_without_ids(one) for one in value]
    return value


def _tool_calls(client: TestClient) -> list[dict[str, Any]]:
    return [_without_ids(call) for one in _rounds(client) for call in one["toolCalls"]]


def test_a_proposal_is_stored_the_same_with_the_persona_on_and_off(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """判据 4。同一份脚本（提议改书名、再说一句）两本书各跑一遍：一本关着人设、一本开着。变异点：人设塞进主请求。"""
    _model_settings()
    script: list[Reply] = [[("propose_work_title", {"title": "夜巡录", "rationale": "原名太平，换一个更贴巡夜的"})],
                           "书名的提议放进清单了，你看一眼。"]
    seen: dict[str, tuple[list[dict[str, Any]], list[dict[str, Any]], list[bytes]]] = {}
    for name, on in (("off", False), ("on", True)):
        package = _book(tmp_path / name)
        client = TestClient(create_app(package))
        if on:
            _use_persona(client)
        else:
            client.put("/settings/personas/enabled", json={"enabled": False})
        provider = _Provider(list(script))
        provider.install(monkeypatch)
        _chat(client)
        seen[name] = (_proposals(client), _tool_calls(client), provider.raw("main"))
    off, on_ = seen["off"], seen["on"]
    assert off[0] and off[0] == on_[0]
    assert [one["payload"] for one in off[0]] == [{"title": "夜巡录"}]
    assert off[1] and off[1] == on_[1]
    # 主请求也逐字节一样——除了工具结果里新记的那一条各自起的 id（uuid / 32 位十六进制）。
    assert len(off[2]) == len(on_[2]) == 2 and off[2][0] == on_[2][0]
    assert [_IDS.sub(b"<id>", one) for one in off[2]] == [_IDS.sub(b"<id>", one) for one in on_[2]]
    for one in on_[0]:
        assert _found(json.dumps(one, ensure_ascii=False), PERSONA_WORDS) == []


# ---------------------------------------------------------------------------
# 判据 5：引文守卫
# ---------------------------------------------------------------------------


def test_a_rewrite_that_changes_a_quote_shows_the_original_reply(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """判据 5。改写把「灯先别吹」改成「灯别吹」：显示原回复，状态 quote_changed、上屏那一句，记下改写交回来的字。变异点：引文守卫不查。"""
    _model_settings()
    package = _book(tmp_path)
    client = TestClient(create_app(package))
    _use_persona(client)
    changed = REWRITTEN.replace("「灯先别吹」", "「灯别吹」")
    provider = _Provider(_tool_then_text(), [changed])
    provider.install(monkeypatch)
    events = _chat(client)
    done = _persona_events(events)[-1]
    assert (done["status"], done["text"], done["message"]) == ("quote_changed", ORIGINAL, persona.STATUS_MESSAGES["quote_changed"])
    assert events[-1]["type"] == "RUN_FINISHED"
    [stored_round] = _rounds(client)
    assert (stored_round["persona"]["status"], stored_round["persona"]["text"]) == ("quote_changed", ORIGINAL)
    [row] = _stored(package)
    assert (row["status"], row["rewritten_text"], row["original_text"]) == ("quote_changed", changed, ORIGINAL)


def test_a_rewrite_that_drops_a_quoted_line_shows_the_original_reply(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """判据 5（> 开头的行）：改写把那一行丢了 → quote_changed。"""
    _model_settings()
    package = _book(tmp_path)
    client = TestClient(create_app(package))
    _use_persona(client)
    provider = _Provider(_tool_then_text(), [REWRITTEN.replace("\n> 雨声一阵紧一阵", "")])
    provider.install(monkeypatch)
    assert _persona_events(_chat(client))[-1]["status"] == "quote_changed"


@pytest.mark.parametrize(("original", "spans"), [
    ("那句「灯先别吹」留着", ["灯先别吹"]),
    ("「外面『里面』外面」和“另一处”", ["外面『里面』外面", "里面", "另一处"]),
    ("第一行\n  > 引的一行  \n>>套着的\n不是>开头", ["引的一行", "套着的"]),
    ("空的「」不算，「 」也不算", []),
    ("没有收尾的「半句", []),
])
def test_quoted_spans_are_what_the_guard_keeps(original: str, spans: list[str]) -> None:
    assert persona.quoted_spans(original) == spans
    assert persona.missing_quotes(original, original) == []


# ---------------------------------------------------------------------------
# 判据 6：改写没生成出来
# ---------------------------------------------------------------------------


def test_a_rewrite_that_fails_twice_shows_the_original_and_the_round_still_succeeds(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, waits: list[float],
) -> None:
    """判据 6。改写那一次 503、自动重试一次又 503：显示原回复、状态 failed；重试的提示推过（source persona），这一轮照样 RUN_FINISHED、存好、
    没有记成出错。"""
    _model_settings()
    package = _book(tmp_path)
    client = TestClient(create_app(package))
    _use_persona(client)
    provider = _Provider(_tool_then_text(), [_status(503), _status(503)])
    provider.install(monkeypatch)
    events = _chat(client)
    assert [kind for kind, _ in provider.log] == ["main", "main", "rewrite", "rewrite"]
    assert waits == [auto_retry.RETRY_WAIT_SECONDS]
    retries = [event["value"] for event in events if event["type"] == "CUSTOM" and event.get("name") == auto_retry.AUTO_RETRY_EVENT]
    assert [one["source"] for one in retries] == ["persona"]
    done = _persona_events(events)[-1]
    assert (done["status"], done["text"], done["message"]) == ("failed", ORIGINAL, persona.STATUS_MESSAGES["failed"])
    assert events[-1]["type"] == "RUN_FINISHED" and "RUN_ERROR" not in _kinds(events)
    [stored_round] = _rounds(client)
    assert stored_round["ended"] is None and stored_round["assistantText"] == BEFORE_TOOL + AFTER_TOOL
    assert (stored_round["persona"]["status"], stored_round["persona"]["text"]) == ("failed", ORIGINAL)


def test_a_rewrite_that_stops_coming_times_out_and_shows_the_original(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """判据 6（超时）：改写流了一块以后再也不来，过了等待时间算没生成出来。"""
    _model_settings()
    monkeypatch.setattr(persona, "IDLE_TIMEOUT_SECONDS", 0.3)
    package = _book(tmp_path)
    client = TestClient(create_app(package))
    _use_persona(client)
    provider = _Provider(_tool_then_text(), [_stalls_after("且听我一言", REWRITTEN.removeprefix("且听我一言"))])
    provider.install(monkeypatch)
    events = _chat(client)
    done = _persona_events(events)[-1]
    assert (done["status"], done["text"]) == ("failed", ORIGINAL)
    assert events[-1]["type"] == "RUN_FINISHED"
    [row] = _stored(package)
    assert (row["status"], row["rewritten_text"]) == ("failed", "且听我一言")


def test_stopping_during_the_rewrite_keeps_the_round_and_records_the_rewrite_as_failed(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """作者停在改写那一下（前端掐断请求 = 读回包的任务被取消，同 `test_stop_reply`）：主请求那一轮已经好好存下（不是「已停止」），改写那一次记 failed、
    读一轮显示原回复，这一轮划掉「在跑」。"""
    from starlette.requests import Request

    from backend.collab import running_rounds

    _model_settings()
    package = _book(tmp_path)
    client = TestClient(create_app(package))
    _use_persona(client)
    provider = _Provider(_tool_then_text(), [_stalls_after("且听我一言", REWRITTEN.removeprefix("且听我一言"))])
    provider.install(monkeypatch)
    body = json.dumps({"threadId": THREAD, "runId": "run-1", "messages": [{"id": "m", "role": "user", "content": AUTHOR}],
                       "tools": [], "context": [], "forwardedProps": {"contextText": ""}}, ensure_ascii=False).encode()

    async def stop_in_the_rewrite() -> str:
        received = 0

        async def receive() -> dict[str, object]:
            nonlocal received
            received += 1
            if received == 1:
                return {"type": "http.request", "body": body, "more_body": False}
            await asyncio.sleep(3600)
            return {"type": "http.request", "body": b"", "more_body": False}

        request = Request({"type": "http", "method": "POST", "path": "/agent/chat",
                           "headers": [(b"content-type", b"application/json")], "query_string": b""}, receive)
        response = await agent_module.dispatch(request, str(package), thread_id=THREAD, now_time_id="t1", focus={})
        seen: list[str] = []
        reached = asyncio.Event()

        async def read() -> None:
            async for chunk in response.body_iterator:
                seen.append(chunk.decode() if isinstance(chunk, bytes) else chunk)
                if '"delta":"且听我一言"' in "".join(seen):
                    reached.set()

        reader = asyncio.create_task(read())
        await asyncio.wait_for(reached.wait(), 10)
        reader.cancel()
        with pytest.raises(asyncio.CancelledError):
            await reader
        return "".join(seen)

    seen = asyncio.run(stop_in_the_rewrite())
    assert "RUN_FINISHED" not in seen
    [row] = _stored(package)
    assert (row["status"], row["rewritten_text"]) == ("failed", "且听我一言")
    [stored_round] = _rounds(client)
    assert stored_round["ended"] is None and stored_round["assistantText"] == BEFORE_TOOL + AFTER_TOOL
    assert (stored_round["persona"]["status"], stored_round["persona"]["text"]) == ("failed", ORIGINAL)
    assert running_rounds(str(package), THREAD) == frozenset()


def test_a_round_with_no_reply_text_is_not_rewritten(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """回复文字只有空白（调了工具、最后只回了一个换行）：原回复是空的，不发改写，done 是 skipped，不落库。"""
    _model_settings()
    package = _book(tmp_path)
    client = TestClient(create_app(package))
    _use_persona(client)
    provider = _Provider([[("list_chapters", {})], "\n"])
    provider.install(monkeypatch)
    events = _chat(client)
    assert [kind for kind, _ in provider.log] == ["main", "main"]
    assert [one["phase"] for one in _persona_events(events)] == ["waiting", "done"]
    assert _persona_events(events)[-1]["status"] == "skipped"
    assert _stored(package) == []


def test_a_main_request_that_fails_sends_what_was_said_before_the_error(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """主请求出错：不改写；RUN_ERROR 之前补一条 done（skipped），带着已经说出来的那一截。"""
    _model_settings()
    package = _book(tmp_path)
    client = TestClient(create_app(package))
    _use_persona(client)
    provider = _Provider([(BEFORE_TOOL, [("list_chapters", {})]), _status(401)])
    provider.install(monkeypatch)
    events = _chat(client)
    assert "rewrite" not in [kind for kind, _ in provider.log]
    kinds = _kinds(events)
    assert kinds[-2:] == [f"{persona.PERSONA_EVENT}:done", "RUN_ERROR"]
    done = _persona_events(events)[-1]
    assert (done["status"], done["text"]) == ("skipped", BEFORE_TOOL)
    assert _stored(package) == []


# ---------------------------------------------------------------------------
# 判据 7：别的那几路见不到人设
# ---------------------------------------------------------------------------

# 别的那几路里不该出现的：人设那几格，加上改写出来才有的字（改写的字没进历史、没进摘要）。
LEAKS = [*PERSONA_WORDS, MARK, "掌柜"]


def test_the_handoff_writer_never_sees_the_persona(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """判据 7（交接写正文）：开着人设起草交接单、批准写正文。正文模型那一次（没选正文模型，打到同一个服务商）、主请求每一步里找不到人设的字；
    写出来记进清单的那一条也没有。"""
    from .test_writer_handoff import (
        APPROVE,
        FIRST,
        _handoff,
        _post,
        _prose_sse,
        _results,
        make_book,
    )
    from .test_writer_handoff import _settings as writer_settings

    writer_settings()
    package = make_book(tmp_path)
    client = TestClient(create_app(package))
    _use_persona(client)
    prose = [FIRST]
    provider = _Provider([[("draft_handoff", _handoff())], "交接单起草好了，请看一眼。", "写好了，请看。"],
                         other=lambda body: _sse(_prose_sse(CHAT, prose.pop(0))))
    provider.install(monkeypatch)
    _post(package, run="run-1")
    drafted = _results(package, "draft_handoff")[0]
    assert drafted["status"] == "pending", drafted
    _post(package, APPROVE, run="run-2", approve={"id": drafted["handoff_id"], "version": drafted["version"]})

    kinds = [kind for kind, _ in provider.log]
    assert kinds.count("other") == 1 and kinds.count("rewrite") == 2, kinds
    for kind in ("main", "other"):
        for sent in provider.texts(kind):
            assert _found(sent, LEAKS) == [], kind
    items = client.get("/change-items").json()
    assert items and _found(json.dumps(items, ensure_ascii=False), LEAKS) == []


def _three_persona_rounds(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> tuple[Path, TestClient, _Provider]:
    _model_settings()
    package = _book(tmp_path)
    client = TestClient(create_app(package))
    _use_persona(client)
    provider = _Provider([*_tool_then_text(), "第二轮：第四章也看过了。", "第三轮：第五章还行。"])
    provider.install(monkeypatch)
    _chat(client, run="run-1")
    _chat(client, "那第四章呢", run="run-2")
    _chat(client, "第五章呢", run="run-3")
    assert [one["persona"]["status"] for one in _rounds(client)] == ["ok", "ok", "ok"]
    return package, client, provider


def test_the_compaction_summary_never_sees_the_persona(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """判据 7（压缩摘要）：三轮都按人设改写过，压掉前两轮：AI 那一块的那一次请求里、存下的摘要两块里找不到人设的字，原回复在。"""
    from backend import compaction, context_length

    package, _client, provider = _three_persona_rounds(tmp_path, monkeypatch)
    monkeypatch.setattr(context_length, "calibration", lambda _record: 1.0)
    monkeypatch.setattr(compaction, "calibration", lambda _record: 1.0)
    from backend.collab import load_history_rounds
    sizes = [context_length.estimate_messages(one) for one in load_history_rounds(package, THREAD, with_summary=False)]
    monkeypatch.setenv(compaction.LINES_ENV, f"{10**9},{10**9},{sizes[-1]}")
    before = len(provider.log)
    provider.other = lambda body: _text_reply("第 1 轮：作者要看第三章节奏。第 2 轮：作者问第四章。")
    outcome = compaction.compact_now(package, THREAD, "manual")
    asked = provider.log[before:]
    assert asked, outcome
    for _kind, raw in asked:
        sent = json.dumps(json.loads(raw), ensure_ascii=False)
        assert _found(sent, LEAKS) == []
        assert "我先翻一下章节清单。" in sent
    with closing(sqlite3.connect(package / "collab.sqlite3")) as conn:
        blocks = [row[0] + row[1] for row in conn.execute("SELECT program_block, ai_block FROM thread_summary")]
    assert _found("".join(blocks), LEAKS) == []


def test_the_auto_mode_stand_in_never_sees_the_persona_and_auto_rounds_are_still_rewritten(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """判据 7（替身）：全自动替作者走下一步那一次请求里找不到人设的字（读的是原回复）；替身说的那一句发出去的那一轮照样按人设改写。"""
    _package, client, provider = _three_persona_rounds(tmp_path, monkeypatch)
    before = len(provider.log)

    def stand_in(body: dict[str, Any]) -> Reply:
        output = body["tools"][0]["function"]["name"]
        return [(output, {"decisions": [], "next": {"kind": "say", "text": "接着看第六章", "chosenDirectionId": None}})]

    provider.main_script = [stand_in]
    response = client.post(f"/agent/threads/{THREAD}/auto-step",
                           json={"goal": "把节奏问题理一遍", "runId": "auto-1", "step": 1, "maxSteps": None, "agentChoice": None})
    assert response.status_code == 200, response.text
    assert response.json()["next"]["text"] == "接着看第六章"
    [(kind, raw)] = provider.log[before:]
    sent = json.dumps(json.loads(raw), ensure_ascii=False)
    assert kind == "main" and _found(sent, LEAKS) == []
    assert "第三章那句「灯先别吹」可以留着" in sent

    provider.main_script = ["第六章节奏还行。"]
    events = _chat(client, "接着看第六章", run="auto-run-1", forwarded={"auto": {"runId": "auto-1", "step": 1}})
    assert _persona_events(events)[-1]["status"] == "ok"
    assert _rounds(client)[-1]["auto"] == {"runId": "auto-1", "step": 1}


def test_the_organizer_never_sees_the_persona(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """判据 7（整理索引）：人设开着、选着时整理一遍，发给索引模型的每一次里找不到人设的字。"""
    from pydantic_ai.models.function import FunctionModel

    from backend import name_index
    from backend.organizer import Organizer
    from backend.storage import create_package

    from .test_organizer import _Clock, _drain, _seed, _Tidy
    from .test_organizer import _settings as organizer_settings

    monkeypatch.setattr(name_index, "next_batch", lambda *_args, **_kwargs: None)

    async def off(*_args: Any, **_kwargs: Any) -> bool:
        return False

    monkeypatch.setattr(Organizer, "_map_step", off)
    monkeypatch.setattr(Organizer, "_ledger_step", off)
    tidy = _Tidy()
    monkeypatch.setattr(settings_module, "build_model", lambda _provider, _name: FunctionModel(function=tidy))
    organizer_settings()
    created = persona.create_persona(PERSONA)
    persona.set_active(created["id"])
    persona.set_enabled(True)
    assert persona.active_persona() is not None
    package = tmp_path / "小书.navelstar"
    create_package(package, _seed())
    clock = _Clock()
    assert _drain(Organizer(package, clock=clock), clock) == 3
    assert len(tidy.prompts) == 3
    assert _found("\n".join(tidy.prompts) + "\n".join(str(one) for one in tidy.instructions), PERSONA_WORDS) == []


# ---------------------------------------------------------------------------
# 判据 8：接口
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(("change", "detail"), [
    ({"name": "   "}, persona.NAME_EMPTY),
    ({"name": "名" * 21}, persona.NAME_TOO_LONG),
    ({"description": " \n "}, persona.DESCRIPTION_EMPTY),
])
def test_a_persona_over_a_limit_is_refused_and_nothing_is_saved(tmp_path: Path, change: dict[str, Any], detail: str) -> None:
    """判据 8（上限）。变异点：不核上限。~~描述 2001 字 422~~：作者 11-12 人设描述不设上限（单子 order-persona-2）。"""
    client = TestClient(create_app(_book(tmp_path)))
    response = client.post("/settings/personas", json={**PERSONA, **change})
    assert (response.status_code, response.json()) == (422, {"error": "invalid_persona", "detail": detail})
    assert client.get("/settings/personas").json()["personas"] == []


def test_the_limits_themselves_are_accepted_and_the_edges_are_trimmed(tmp_path: Path) -> None:
    client = TestClient(create_app(_book(tmp_path)))
    response = client.post("/settings/personas", json={"name": " " + "名" * 20 + " ", "description": "\n" + "描" * 2001 + "  "})
    assert response.status_code == 200, response.text
    [saved] = response.json()["personas"]
    assert (saved["name"], saved["description"]) == ("名" * 20, "描" * 2001)
    assert set(saved) == {"id", "name", "description", "updatedAt"}
    assert CONTRACT["settings"]["limits"] == {"name": [1, persona.NAME_MAX], "description": [1, None]}
    # 合同里 422 的那几句就是后端会回的那几句：~~「人设描述不能超过 2000 个字。」~~ 去掉了（order-persona-2）。
    assert CONTRACT["settings"]["errors"]["422"]["detail"] == [
        persona.NAME_EMPTY, persona.NAME_TOO_LONG, persona.NAME_TAKEN, persona.DESCRIPTION_EMPTY]


# 十万字的人设描述（单子 order-persona-2 判据）：一段段不一样（换行、引号都在里面），截断、去掉中间的空白、改了哪一截都比得出来；末尾不是空白（不会被去前后空白吃掉）。
LONG_DESCRIPTION = "".join(f"第{index}条：说话慢条斯理，「妙」字收尾，偶尔反问一句。\n" for index in range(5000))[:99_999] + "。"


def test_a_hundred_thousand_character_description_is_kept_word_for_word_and_sent_whole(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """单子 order-persona-2 判据：10 万字的描述能存、读回逐字相同（新建、编辑都是）、改写请求里是整段；空描述照旧 422（上面那条参数化）。
    变异点：照旧按 2000 拦、存的时候截断、改写请求里截断。"""
    assert len(LONG_DESCRIPTION) == 100_000
    _model_settings()
    client = TestClient(create_app(_book(tmp_path)))
    created = client.post("/settings/personas", json={"name": "长描述", "description": LONG_DESCRIPTION[::-1]})
    assert created.status_code == 200, created.text
    persona_id = str(created.json()["id"])
    edited = client.put(f"/settings/personas/{persona_id}", json={"name": "长描述", "description": LONG_DESCRIPTION})
    assert edited.status_code == 200, edited.text
    assert client.put("/settings/personas/active", json={"activeId": persona_id}).status_code == 200
    assert client.put("/settings/personas/enabled", json={"enabled": True}).status_code == 200

    [saved] = client.get("/settings/personas").json()["personas"]
    assert saved["description"] == LONG_DESCRIPTION
    assert persona.active_persona() == {"id": persona_id, "name": "长描述", "description": LONG_DESCRIPTION,
                                        "updatedAt": saved["updatedAt"]}

    provider = _Provider()
    provider.install(monkeypatch)
    _chat(client)
    [rewrite] = provider.bodies("rewrite")
    assert f"人设描述：\n{LONG_DESCRIPTION}\n\n【作者这一轮说的话】" in rewrite["messages"][1]["content"]


def test_the_two_fields_are_both_required_and_old_fields_are_refused(tmp_path: Path) -> None:
    """名称、人设描述两格都要给；~~性格 / 语气 / 口头禅 / 补充说明~~ 那几格不收（StrictRequest，FastAPI 的 422）。"""
    client = TestClient(create_app(_book(tmp_path)))
    assert client.post("/settings/personas", json={"name": "只有名称"}).status_code == 422
    assert client.post("/settings/personas", json={**PERSONA, "tone": "慢悠悠"}).status_code == 422
    assert client.get("/settings/personas").json()["personas"] == []


def test_names_are_unique_but_a_persona_keeps_its_own_name_when_edited(tmp_path: Path) -> None:
    """判据 8（重名）。"""
    client = TestClient(create_app(_book(tmp_path)))
    first = client.post("/settings/personas", json=PERSONA).json()["id"]
    again = client.post("/settings/personas", json={"name": PERSONA["name"], "description": "另一段描述"})
    assert (again.status_code, again.json()) == (422, {"error": "invalid_persona", "detail": persona.NAME_TAKEN})
    second = client.post("/settings/personas", json={"name": "第二位", "description": "第二段描述"}).json()["id"]
    clash = client.put(f"/settings/personas/{second}", json={"name": PERSONA["name"], "description": "第二段描述"})
    assert (clash.status_code, clash.json()["detail"]) == (422, persona.NAME_TAKEN)
    kept = client.put(f"/settings/personas/{first}", json={**PERSONA, "description": "改过的描述"})
    assert kept.status_code == 200, kept.text
    assert [one["description"] for one in kept.json()["personas"]] == ["改过的描述", "第二段描述"]


def test_deleting_the_active_persona_clears_the_pick_and_switching_off_keeps_everything(tmp_path: Path) -> None:
    """判据 8（删正在用的 → activeId null；关开关不删人设）。"""
    client = TestClient(create_app(_book(tmp_path)))
    first = _use_persona(client)
    second = client.post("/settings/personas", json={"name": "第二位", "description": "第二段描述"}).json()["id"]
    off = client.put("/settings/personas/enabled", json={"enabled": False}).json()
    assert (off["enabled"], off["activeId"], [one["id"] for one in off["personas"]]) == (False, first, [first, second])
    assert persona.active_persona() is None
    on = client.put("/settings/personas/enabled", json={"enabled": True}).json()
    assert on["activeId"] == first and persona.active_persona() is not None
    deleted = client.delete(f"/settings/personas/{first}").json()
    assert (deleted["enabled"], deleted["activeId"], [one["id"] for one in deleted["personas"]]) == (True, None, [second])
    assert persona.active_persona() is None


def test_an_unknown_persona_is_404(tmp_path: Path) -> None:
    client = TestClient(create_app(_book(tmp_path)))
    for response in (client.put("/settings/personas/nope", json={"name": "甲", "description": "乙"}), client.delete("/settings/personas/nope"),
                     client.put("/settings/personas/active", json={"activeId": "nope"})):
        assert (response.status_code, response.json()) == (404, {"error": "persona_not_found", "detail": persona.NOT_FOUND})


# ---------------------------------------------------------------------------
# 作者 11-12 补：改写可以单独选模型（照正文模型那一套）
# ---------------------------------------------------------------------------

PEN = "pen-rewriter"


def _two_profiles(*, pen_enabled: bool = True) -> None:
    """档案甲开着对话模型 `CHAT`（选着），档案乙开着 `PEN`（改写用的那一个就选它）。"""
    path = user_settings_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({
        "version": 3,
        "profiles": [
            {"id": "a", "name": "档案甲", "baseUrl": "http://chat/v1", "apiKey": "sk-persona-test", "enabled": True, "enabledModels": [CHAT]},
            {"id": "b", "name": "档案乙", "baseUrl": "http://pen/v1", "apiKey": "sk-pen-test", "enabled": pen_enabled, "enabledModels": [PEN]},
        ],
        "agent": {"profileId": "a", "profileName": "档案甲", "model": CHAT, "reasoningEffort": "high"},
    }, ensure_ascii=False), encoding="utf-8")


def _pen_installed(monkeypatch: pytest.MonkeyPatch) -> tuple[_Provider, list[tuple[str, str]]]:
    """`settings.build_model` 换成档案乙那个假服务商（记下要的是哪一档的哪个模型）；对话模型照旧是 `_Provider.install` 那一个。"""
    pen = _Provider(rewrite=[REWRITTEN])
    built: list[tuple[str, str]] = []

    def build(provider: dict[str, Any], model_name: str) -> Any:
        built.append((str(provider.get("id")), model_name))
        return pen.model(model_name)

    monkeypatch.setattr(settings_module, "build_model", build)
    return pen, built


def test_without_a_rewrite_model_the_rewrite_goes_to_the_chat_model(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """判据（补 1）：不选改写模型 → 改写请求发到这一轮的对话模型，另一个档案一次都没被要过；用量记对话模型那一档。"""
    _two_profiles()
    package = _book(tmp_path)
    client = TestClient(create_app(package))
    _use_persona(client)
    view = client.get("/settings/personas").json()
    assert (view["rewriteModel"], view["rewriteModelStatus"]) == (None, {"usable": True, "reason": None})
    chat = _Provider(_tool_then_text())
    chat.install(monkeypatch)
    pen, built = _pen_installed(monkeypatch)
    _chat(client)
    assert [kind for kind, _ in chat.log] == ["main", "main", "rewrite"]
    assert (pen.log, built) == ([], [])
    usage = _rounds(client)[0]["persona"]["usage"]
    assert (usage["profileName"], usage["model"]) == ("档案甲", CHAT)


def test_a_chosen_rewrite_model_gets_the_rewrite_and_the_main_request_stays_on_the_chat_model(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """判据（补 2）：选了档案乙的 `PEN` → 改写请求发到它（思考深度照旧 low、不带工具），主请求每一步照旧是对话模型；用量记档案乙。
    变异点：选了也用对话模型。"""
    _two_profiles()
    package = _book(tmp_path)
    client = TestClient(create_app(package))
    _use_persona(client)
    chosen = client.put("/settings/personas/model", json={"profileId": "b", "model": PEN})
    assert chosen.status_code == 200, chosen.text
    assert (chosen.json()["rewriteModel"], chosen.json()["rewriteModelStatus"]) == (f"b:{PEN}", {"usable": True, "reason": None})
    chat = _Provider(_tool_then_text())
    chat.install(monkeypatch)
    pen, built = _pen_installed(monkeypatch)
    events = _chat(client)
    assert [kind for kind, _ in chat.log] == ["main", "main"]
    assert [kind for kind, _ in pen.log] == ["rewrite"] and built == [("b", PEN)]
    [sent] = pen.bodies("rewrite")
    assert (sent["model"], sent["reasoning_effort"], "tools" in sent) == (PEN, persona.REWRITE_EFFORT, False)
    assert all(body["model"] == CHAT for body in chat.bodies("main"))
    done = _persona_events(events)[-1]
    assert (done["status"], done["text"]) == ("ok", REWRITTEN)
    usage = _rounds(client)[0]["persona"]["usage"]
    assert (usage["profileName"], usage["model"]) == ("档案乙", PEN)


@pytest.mark.parametrize(("break_it", "reason"), [
    ("delete", f"{settings_module.PERSONA_MODEL_SUBJECT}所在的档案已删除"),
    ("disable", f"{settings_module.PERSONA_MODEL_SUBJECT}“{PEN}”所在的档案“档案乙”已停用"),
], ids=["profile-deleted", "profile-disabled"])
def test_a_chosen_rewrite_model_that_cannot_be_used_fails_with_the_reason_and_never_falls_back(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, break_it: str, reason: str,
) -> None:
    """判据（补 3）：选了的那一档删了 / 停用了 → 不换成对话模型、一次改写请求都不发，这一轮记 failed，上屏那一句带原因，显示原回复；
    设置里的状态也说那一句。没发请求，用量是 null（CONTROL 11-12：~~空的那一份~~，前端画出「人设回复 · 0.0 s」）。变异点：给一份空用量。"""
    _two_profiles()
    package = _book(tmp_path)
    client = TestClient(create_app(package))
    _use_persona(client)
    assert client.put("/settings/personas/model", json={"profileId": "b", "model": PEN}).status_code == 200
    if break_it == "delete":
        assert client.delete("/settings/provider/profiles/b").json() == {"saved": True}
    else:
        assert client.put("/settings/provider/profiles/b/enabled", json={"enabled": False}).json() == {"saved": True}
    view = client.get("/settings/personas").json()
    assert view["rewriteModelStatus"] == {"usable": False, "reason": reason}
    chat = _Provider(_tool_then_text())
    chat.install(monkeypatch)
    pen, built = _pen_installed(monkeypatch)
    events = _chat(client)
    assert [kind for kind, _ in chat.log] == ["main", "main"] and (pen.log, built) == ([], [])
    message = persona.FAILED_BECAUSE.format(reason=reason)
    values = _persona_events(events)
    assert [one["phase"] for one in values] == ["waiting", "done"]
    assert (values[-1]["status"], values[-1]["text"], values[-1]["message"], values[-1]["usage"]) == ("failed", ORIGINAL, message, None)
    assert events[-1]["type"] == "RUN_FINISHED"
    stored = _rounds(client)[0]["persona"]
    assert (stored["status"], stored["text"], stored["message"], stored["usage"]) == ("failed", ORIGINAL, message, None)
    assert client.get(f"/agent/threads/{THREAD}/runs/run-1/meta").json()["persona"]["usage"] is None


def test_the_rewrite_model_setting_is_set_cleared_and_kept_by_other_writes(tmp_path: Path) -> None:
    """接口：选、清（`model: null`），档案不在 422；别的人设写入（新建、开关）不动它。"""
    _two_profiles()
    client = TestClient(create_app(_book(tmp_path)))
    assert client.put("/settings/personas/model", json={"model": f"b:{PEN}"}).json()["rewriteModel"] == f"b:{PEN}"
    _use_persona(client)
    assert client.get("/settings/personas").json()["rewriteModel"] == f"b:{PEN}"
    missing = client.put("/settings/personas/model", json={"profileId": "nope", "model": PEN})
    assert (missing.status_code, missing.json()["error"]) == (422, "invalid_persona")
    assert client.get("/settings/personas").json()["rewriteModel"] == f"b:{PEN}"
    cleared = client.put("/settings/personas/model", json={"model": None}).json()
    assert (cleared["rewriteModel"], cleared["rewriteModelStatus"]) == (None, {"usable": True, "reason": None})


def test_personas_live_in_the_global_settings_and_stay_out_of_the_package_export(tmp_path: Path) -> None:
    """跟着人走：存在全局设置（别的格子原样留着），书里的设置、作品包的模型设置导出里都没有。"""
    _model_settings()
    package = _book(tmp_path)
    client = TestClient(create_app(package))
    persona_id = _use_persona(client)
    stored = json.loads(user_settings_path().read_text(encoding="utf-8"))
    assert stored["personas"]["activeId"] == persona_id and stored["agent"]["model"] == CHAT
    assert "personas" not in settings_module.model_settings_for_export()
    assert not (package / "settings.json").exists() or "personas" not in (package / "settings.json").read_text(encoding="utf-8")
    view = client.get("/settings/personas").json()
    assert set(view) == set(CONTRACT["settings"]["response"])
    assert set(view["personas"][0]) == set(CONTRACT["settings"]["persona"])


def test_the_event_and_round_shapes_match_the_contract(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """合同：事件那几步的格子、读一轮那一格的格子，拿真跑出来的比。"""
    _model_settings()
    package = _book(tmp_path)
    client = TestClient(create_app(package))
    _use_persona(client)
    _Provider(_tool_then_text()).install(monkeypatch)
    values = _persona_events(_chat(client))
    phases = CONTRACT["event"]["phases"]
    assert CONTRACT["event"]["name"] == persona.PERSONA_EVENT
    for value in values:
        assert set(value) == set(phases[value["phase"]]["value"]), value
    assert {value["phase"] for value in values} == set(phases)
    stored_round = _rounds(client)[0]["persona"]
    assert set(stored_round) == set(CONTRACT["stored"]["view"])
    assert set(stored_round["usage"]) == set(CONTRACT["stored"]["usage"])
    assert set(values[-1]) - {"phase"} == set(CONTRACT["stored"]["view"])


# ---------------------------------------------------------------------------
# 单子 order-persona-3：原回复照常推、「未改写完成前显示原文」
# ---------------------------------------------------------------------------


def _text_events(events: list[dict[str, Any]]) -> list[tuple[str, str | None]]:
    """回复文字那几条事件（类型 + 那一块字），不带 messageId（两次跑各自新铸）。"""
    return [(event["type"], event.get("delta")) for event in events if event["type"].startswith("TEXT_MESSAGE_")]


def test_with_a_persona_on_the_reply_text_streams_exactly_as_with_it_off(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """判据 9。两本一样的书、同一份脚本（先说一句再调工具、拿到结果再说一段）：人设关着 / 开着。开着时 TEXT_MESSAGE_START / CONTENT / END 和关着时
    逐条一样，两块字拼起来就是这一轮的原回复（done 里的 originalText）；改写的 delta 照旧拼出改写的字。变异点：开着人设时照旧不推原回复。"""
    _model_settings()
    _, off_events, _ = _one_round(tmp_path / "off", monkeypatch, lambda client: _use_persona(client, enabled=False))
    _, on_events, _ = _one_round(tmp_path / "on", monkeypatch, lambda client: client.put("/settings/personas/enabled", json={"enabled": True}))
    assert _persona_events(off_events) == []
    assert _text_messages(off_events) == [BEFORE_TOOL, AFTER_TOOL]
    assert _text_events(on_events) == _text_events(off_events)
    values = _persona_events(on_events)
    assert values[0]["phase"] == "waiting"
    done = values[-1]
    assert done["status"] == "ok" and done["originalText"] == ORIGINAL == "\n\n".join(_text_messages(on_events))
    assert "".join(one["delta"] for one in values if one["phase"] == "delta") == REWRITTEN == done["text"]


def test_show_original_while_rewriting_is_on_by_default_can_be_turned_off_and_reads_back(tmp_path: Path) -> None:
    """判据 10。设置文件里没有人设那一格（这个功能出现之前）：开着。改成关着：回包、读回来、设置文件里都是关着；新建 / 编辑 / 删 / 开关 / 选用 / 改写模型
    那几样写入的回包都带这一格、不把它改回去。存坏了（不是 true / false）算开着；请求体不对 422、一个字节不写。变异点：缺省关着；写入回包不带这一格。"""
    _model_settings()
    client = TestClient(create_app(_book(tmp_path)))
    assert client.get("/settings/personas").json()["showOriginalWhileRewriting"] is True
    persona_id = _use_persona(client)
    turned = client.put("/settings/personas/show-original", json={"showOriginalWhileRewriting": False})
    assert turned.status_code == 200, turned.text
    assert set(turned.json()) == set(CONTRACT["settings"]["response"])
    assert turned.json()["showOriginalWhileRewriting"] is False
    assert client.get("/settings/personas").json()["showOriginalWhileRewriting"] is False
    stored = json.loads(user_settings_path().read_text(encoding="utf-8"))
    assert stored["personas"]["showOriginalWhileRewriting"] is False
    writes = {
        "create": client.post("/settings/personas", json={"name": "另一个", "description": "话少。"}),
        "edit": client.put(f"/settings/personas/{persona_id}", json=PERSONA),
        "enabled": client.put("/settings/personas/enabled", json={"enabled": True}),
        "active": client.put("/settings/personas/active", json={"activeId": persona_id}),
        "model": client.put("/settings/personas/model", json={"model": None}),
    }
    other_id = writes["create"].json()["id"]
    writes["delete"] = client.delete(f"/settings/personas/{other_id}")
    for name, response in writes.items():
        assert response.status_code == 200, (name, response.text)
        assert response.json()["showOriginalWhileRewriting"] is False, name
    assert set(writes["create"].json()) == set(CONTRACT["settings"]["created"])
    back = client.put("/settings/personas/show-original", json={"showOriginalWhileRewriting": True})
    assert back.json()["showOriginalWhileRewriting"] is True and client.get("/settings/personas").json()["showOriginalWhileRewriting"] is True
    # 请求体不对：422，设置文件一个字节不变。
    before = user_settings_path().read_bytes()
    for body in ({}, {"showOriginalWhileRewriting": "maybe"}, {"showOriginalWhileRewriting": False, "extra": 1}, {"value": False}):
        assert client.put("/settings/personas/show-original", json=body).status_code == 422, body
    assert user_settings_path().read_bytes() == before
    # 存坏了：算开着（只有存着 false 才是关着）。
    stored = json.loads(user_settings_path().read_text(encoding="utf-8"))
    stored["personas"]["showOriginalWhileRewriting"] = "no"
    user_settings_path().write_text(json.dumps(stored, ensure_ascii=False), encoding="utf-8")
    assert client.get("/settings/personas").json()["showOriginalWhileRewriting"] is True


def test_waiting_carries_the_setting_from_when_the_round_started_and_a_change_mid_round_waits_for_the_next(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """判据 11（单子补的那一格）。第一轮开跑时关着：waiting 里是 false；主请求跑到一半作者把它打开，这一轮照旧是 false（原回复照常推、改写照常）；
    第二轮开跑时是开着：true。另：这一轮取好人设以后改设置，再出的 waiting 照旧是取的那一刻的。变异点：waiting 出的时候现读设置；取人设时不带这一格。"""
    _model_settings()
    package = _book(tmp_path)
    client = TestClient(create_app(package))
    persona_id = _use_persona(client)
    assert client.put("/settings/personas/show-original", json={"showOriginalWhileRewriting": False}).status_code == 200

    def turn_on(number: int) -> None:
        if number == 1:
            persona.set_show_original(True)

    provider = _Provider([*_tool_then_text(), "第二轮的回答。"], before_main=turn_on)
    provider.install(monkeypatch)
    first = _chat(client)
    assert client.get("/settings/personas").json()["showOriginalWhileRewriting"] is True
    [waiting] = [one for one in _persona_events(first) if one["phase"] == "waiting"]
    assert waiting == {"phase": "waiting", "personaId": persona_id, "personaName": PERSONA["name"], "showOriginalWhileRewriting": False}
    assert _text_messages(first) == [BEFORE_TOOL, AFTER_TOOL]
    assert _persona_events(first)[-1]["status"] == "ok"
    second = _chat(client, words="再看看第四章", run="run-2")
    assert [one["showOriginalWhileRewriting"] for one in _persona_events(second) if one["phase"] == "waiting"] == [True]

    # 取人设那一刻（开跑那一刻）是开着；取好以后关掉，这一轮的 waiting 照旧是开着。
    taken = persona.persona_round(model=object(), user_message=AUTHOR, package=str(package), thread_id=THREAD, round_id="r-later", selection={})
    assert taken is not None
    persona.set_show_original(False)
    assert taken.waiting().payload["showOriginalWhileRewriting"] is True
    later = persona.persona_round(model=object(), user_message=AUTHOR, package=str(package), thread_id=THREAD, round_id="r-later-2", selection={})
    assert later is not None and later.waiting().payload["showOriginalWhileRewriting"] is False
