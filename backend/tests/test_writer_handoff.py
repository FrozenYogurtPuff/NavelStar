"""交接写正文，分两段（单子 order-be-writer-model；作者 10-26 认了 `docs/调研-正文模型与交接-20261026.md` 第六节第 1 步，又改了第九、十节）：
对话模型用 `draft_handoff` 起草 / 改交接单（不调正文模型），作者看、改（`PATCH`）、放弃；作者点批准那一轮（`forwardedProps.approveHandoff`）后端先核、
再用存下的那一版原样交给正文模型写（这一轮的过程里记成一次 `write_prose`）。

走产品入口（`POST /agent/chat`，停止那一条直接走 `agent.dispatch`），用产品的模型类（`EffortRetryModel`），只在最底层（httpx 的 transport）截：
对话模型、正文模型各一个假的服务商，记下每一次请求的原样请求体。带 `tools` 的是对话那一轮的请求；不带 `tools` 的是交接——没选正文模型时它打到
对话模型那一个服务商上（作者 10-26 改：「没有定义正文模型的时候，使用同一个模型」），选了就打到正文模型那一个上。
"""
from __future__ import annotations

import asyncio
import json
import os
import shutil
from collections.abc import AsyncIterator, Callable
from pathlib import Path
from typing import Any

import httpx2
import pytest
from fastapi.testclient import TestClient

import backend.agent as agent_module
import backend.settings as settings_module
import backend.writer as writer_module
from backend import agent_tools, handoff_store
from backend.app import create_app
from backend.change_set import list_thread_items
from backend.collab import load_thread, set_global_lock
from backend.manuscript import delete_chapter
from backend.settings import user_settings_path
from backend.storage import create_package, load_work
from backend.writing_rules import create_writing_rule

THREAD = "work~01WRITERHANDOFF000000000001"
FOCUS = {"kind": "chapter", "id": "c3"}
CHAT = "gemini-3.8-flash-n"
PEN = "pen-1"
ROOT = Path(__file__).resolve().parents[2]


def _paragraphs(number: int, count: int) -> list[str]:
    lines = []
    for p in range(1, count + 1):
        if p % 3 == 0:
            lines.append(f"「第{number}回第{p}段，灯先别吹。」沈砚把青绫纸压在名册底下，低声说。")
        else:
            lines.append(f"第{number}回第{p}段：雨声一阵紧一阵，巡夜司的灯笼在檐下晃，沈砚没有抬头。")
    return lines


CHAPTERS = {n: _paragraphs(n, 6) for n in (1, 2, 3)}
SEED: dict[str, Any] = {
    "title": "交接", "volumes": [],
    "chapters": [{"id": f"c{n}", "position": n - 1, "title": f"第{n}回", "text": "\n".join(CHAPTERS[n]), "beats": []} for n in (1, 2, 3)],
    "timeNodes": [], "lines": [], "nodes": [], "concepts": [], "relations": [], "materials": [],
}
RULES: list[tuple[str, str, list[str] | None, bool]] = [
    ("wr-all", "人物对话不加引号以外的标点。", None, True),
    ("wr-text", "正文里不写心理独白，用动作和对白带出来。", ["text"], True),
    ("wr-outline", "章纲只写事件，不写心理。", ["outline"], True),
    ("wr-off", "停用的这一条不该出现。", ["text"], False),
]
# 开场清单原样：当前章 c3 的全文在里面（前端 `renderEntry` 的 chapter 那一种：`c3 · 第3回（当前章）` 下一行是全文）。
# 正文每段行首带段号（`[N] `，前端 `numberedText`，10-27 起真发的就是这样；~~原文不带段号~~：比真发的少一样，「别重复」那一道按段号找就认不出，
# 单子 order-be-request-shape I8）。
CONTEXT = "【写作守则】\nwr-all · 人物对话不加引号以外的标点。\n【前后文】\nc3 · 第3回（当前章）\n" + agent_tools.numbered_text("\n".join(CHAPTERS[3]), 1)
AUTHOR = "接着第3回往下写一段，沈砚出门去巡夜。"
APPROVE = "就照这一版写。"
FIRST = "沈砚推门出去，雨还没停，檐下的水一串一串往下掉。\n他把灯笼提高了一点，照见巷口那块旧石碑。"
SECOND = "石碑后面有人影一闪，他没出声，脚下慢了半步。\n「谁？」他问。"


def _handoff(**changes: Any) -> dict[str, Any]:
    args: dict[str, Any] = {
        "action": "insert_after", "chapter_id": "c3", "after_paragraph": 6, "head": CHAPTERS[3][5][:12],
        "goal": "沈砚出门巡夜，收在他看见石碑后的人影。", "viewpoint": "沈砚", "characters": ["沈砚"], "length": 1200,
        "avoid": ["不写此刻之后才发生的旧案真相"],
        "refs": [{"chapter_id": "c1", "paragraph_start": 0, "paragraph_end": 2}],
        "notes": {"approach": "先写雨夜出门，再写巷口，收在人影上。", "details": ["沈砚此刻左手受了伤，提灯用右手", "巡夜司的灯笼是白纸的"],
                  "open_questions": ["人影是不是旧识，先不点破"]},
        "rationale": "接着上一段写巡夜。",
    }
    args.update(changes)
    return args


def fresh_provider_memory(monkeypatch: pytest.MonkeyPatch) -> None:
    """「哪一家点名不认哪一项」是进程里记住的；每条测试从头记。"""
    monkeypatch.setattr(settings_module, "_EFFORT_CEILING", {})
    monkeypatch.setattr(settings_module, "_CACHE_KEY_UNSUPPORTED", set())
    monkeypatch.setattr(settings_module, "_CACHE_CONTROL_UNSUPPORTED", set())
    monkeypatch.setattr(settings_module, "_CACHE_TTL_UNSUPPORTED", set())


@pytest.fixture(autouse=True)
def _fresh_provider_memory(monkeypatch: pytest.MonkeyPatch) -> None:
    fresh_provider_memory(monkeypatch)


@pytest.fixture
def book(tmp_path: Path) -> Path:
    return make_book(tmp_path)


def make_book(tmp_path: Path) -> Path:
    """三章、四条守则（全部 / 只对正文 / 只对大纲 / 停用的）、真的「续写与改写」技能。"""
    package = tmp_path / "交接.navelstar"
    create_package(package, SEED)
    for rule_id, text, scope, enabled in RULES:
        create_writing_rule(str(package), text, rule_id, scope=scope, enabled=enabled)
    # 「续写与改写」照真的那一份（测试的内置技能文件夹是空的临时目录，见 conftest）：交接包从它按标题取六节、读「文字层与 AI 味」。
    builtin = Path(os.environ["NAVELSTAR_BUILTIN_SKILLS"])
    builtin.mkdir(parents=True, exist_ok=True)
    shutil.copytree(ROOT / "backend" / "builtin_skills" / "续写与改写", builtin / "续写与改写")
    return package


def _settings(*, writer: dict[str, Any] | None = None, pen_enabled: bool = True) -> None:
    """对话模型选着档案甲的 `CHAT`（思考深度 high）；`writer` 给了就是正文模型那一格（档案乙的 `PEN`）。"""
    path = user_settings_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    value: dict[str, Any] = {
        "version": 3,
        "profiles": [
            {"id": "a", "name": "档案甲", "baseUrl": "http://chat/v1", "apiKey": "sk-chat-000000", "enabled": True, "enabledModels": [CHAT]},
            {"id": "b", "name": "档案乙", "baseUrl": "http://pen/v1", "apiKey": "sk-pen-0000000", "enabled": pen_enabled, "enabledModels": [PEN]},
        ],
        "agent": {"profileId": "a", "profileName": "档案甲", "model": CHAT, "reasoningEffort": "high"},
    }
    if writer is not None:
        value["writer"] = writer
    path.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")


PEN_WRITER = {"profileId": "b", "profileName": "档案乙", "model": PEN, "reasoningEffort": "xhigh"}


def _chunk(model: str, delta: dict[str, Any] | None, finish: str | None = None, usage: dict[str, Any] | None = None) -> str:
    payload: dict[str, Any] = {"id": "c", "object": "chat.completion.chunk", "created": 0, "model": model,
                               "choices": [] if delta is None else [{"index": 0, "delta": delta, "finish_reason": finish}]}
    if usage is not None:
        payload["usage"] = usage
    return "data: " + json.dumps(payload, ensure_ascii=False) + "\n\n"


def _sse(text: str) -> httpx2.Response:
    return httpx2.Response(200, headers={"content-type": "text/event-stream"}, content=text.encode())


WRITER_USAGE: dict[str, Any] = {"prompt_tokens": 9000, "completion_tokens": 300, "prompt_tokens_details": {"cached_tokens": 6000}}


def _prose_sse(model: str, prose: str) -> str:
    """正文模型回的一次：先「好的，以下是……：」一行开场白和一个空行（`clean_prose` 要去掉的），正文十几个字一块地流，最后一块带用量。"""
    text = "好的，以下是这一段：\n\n" + prose
    pieces = [text[at:at + 12] for at in range(0, len(text), 12)]
    out = _chunk(model, {"role": "assistant", "content": ""})
    out += "".join(_chunk(model, {"content": piece}) for piece in pieces)
    out += _chunk(model, {}, "stop") + _chunk(model, None, usage=WRITER_USAGE) + "data: [DONE]\n\n"
    return out


Reply = list[tuple[str, dict[str, Any]]] | str


class Providers:
    """两个假的服务商。`chat` 收对话那几轮（带 tools，照 `script` 按先后回，几轮连着数）和没选正文模型时的交接（不带 tools，照 `prose` 回）；`pen` 收选了
    正文模型时的交接。`before_reply(n)`：回第 n 次对话请求之前做的事（跑到一半打开全局锁定那一条用）。"""

    def __init__(self, script: list[Reply], prose: list[str], *, before_reply: Callable[[int], None] | None = None,
                 chat_usage: dict[str, Any] | None = None) -> None:
        self.script, self.prose = script, list(prose)
        # 对话那一轮每一次回包最后带的用量（给了才带）：`usage` 只算这几次、不算交接那一次（用量那几条测试用）。
        self.chat_usage = chat_usage
        self.chat: list[dict[str, Any]] = []
        self.chat_handoffs: list[dict[str, Any]] = []
        self.pen: list[dict[str, Any]] = []
        self.built: list[tuple[str, str]] = []
        self.before_reply = before_reply
        # 正文模型回正文之前做的事（「写的这一阵书改了」那几条用，单子 order-be-keep-unrecorded-prose）。
        self.before_prose: Callable[[], None] | None = None
        self.calls = 0

    def _handoff(self, model: str, body: dict[str, Any]) -> httpx2.Response:
        if self.before_prose is not None:
            self.before_prose()
        return _sse(_prose_sse(model, self.prose.pop(0)))

    def chat_handler(self, request: httpx2.Request) -> httpx2.Response:
        body = json.loads(request.content)
        if "tools" not in body:
            self.chat_handoffs.append(body)
            return self._handoff(CHAT, body)
        self.chat.append(body)
        if self.before_reply is not None:
            self.before_reply(len(self.chat))
        reply = self.script[min(len(self.chat) - 1, len(self.script) - 1)]
        tail = (_chunk(CHAT, None, usage=self.chat_usage) if self.chat_usage is not None else "") + "data: [DONE]\n\n"
        if isinstance(reply, str):
            return _sse(_chunk(CHAT, {"role": "assistant", "content": reply}) + _chunk(CHAT, {}, "stop") + tail)
        calls = []
        for index, (name, args) in enumerate(reply):
            self.calls += 1
            calls.append({"index": index, "id": f"call-{self.calls:04d}", "type": "function",
                          "function": {"name": name, "arguments": json.dumps(args, ensure_ascii=False)}})
        return _sse(_chunk(CHAT, {"role": "assistant", "tool_calls": calls}) + _chunk(CHAT, {}, "tool_calls") + tail)

    def pen_handler(self, request: httpx2.Request) -> httpx2.Response:
        body = json.loads(request.content)
        self.pen.append(body)
        return self._handoff(PEN, body)

    @staticmethod
    def model(name: str, handler: Callable[[httpx2.Request], Any], base: str) -> Any:
        from openai import AsyncOpenAI
        from pydantic_ai.providers.openai import OpenAIProvider

        client = AsyncOpenAI(base_url=base, api_key="sk-test", http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)))
        return settings_module.EffortRetryModel(name, provider=OpenAIProvider(openai_client=client))

    def install(self, monkeypatch: pytest.MonkeyPatch) -> None:
        monkeypatch.setattr(agent_module, "configured_model", lambda *args: self.model(CHAT, self.chat_handler, "http://chat/v1"))

        def build(provider: dict[str, Any], model_name: str) -> Any:
            self.built.append((str(provider.get("id")), model_name))
            return self.model(model_name, self.pen_handler, str(provider.get("baseUrl")))

        monkeypatch.setattr(settings_module, "build_model", build)

    @property
    def handoffs(self) -> list[dict[str, Any]]:
        return self.chat_handoffs + self.pen

    def tool_names(self) -> list[list[str]]:
        """发给对话模型那个服务商的每一次请求（带 tools 的）的工具清单。"""
        return [[tool["function"]["name"] for tool in body["tools"]] for body in self.chat]


def _post(package: Path, words: str = AUTHOR, context: str = CONTEXT, run: str = "run-1",
          approve: dict[str, Any] | None = None) -> Any:
    client = TestClient(create_app(package))
    forwarded: dict[str, Any] = {"contextText": context}
    if approve is not None:
        forwarded["approveHandoff"] = approve
    response = client.post("/agent/chat", headers={"x-agent-thread-id": THREAD, "x-agent-focus": json.dumps(FOCUS)}, json={
        "threadId": THREAD, "runId": run, "messages": [{"id": f"m-{run}", "role": "user", "content": words}],
        "tools": [], "context": [], "forwardedProps": forwarded,
    })
    assert response.status_code == 200, response.text
    assert "RUN_ERROR" not in response.text, response.text[-1500:]
    return response


def _results(package: Path, tool: str) -> list[dict[str, Any]]:
    thread = load_thread(package, THREAD)
    assert thread is not None
    return [call["result"] for one in thread["rounds"] for call in one["toolCalls"] if call["name"] == tool]


def _handoffs(package: Path) -> list[dict[str, Any]]:
    response = TestClient(create_app(package)).get(f"/agent/threads/{THREAD}/handoffs")
    assert response.status_code == 200, response.text
    return list(response.json())


def _sent(body: dict[str, Any]) -> str:
    """一次交接请求里发出去的字（system 和 user 连起来，同交接包里块与块之间的空一行）。"""
    return "\n\n".join(str(message.get("content")) for message in body["messages"])


def _block(sent: str, label: str) -> str:
    """交接包里 `【label】` 那一块的正文。块与块之间空一行、下一块以「【名字】」起头；块里每段行首的段号是「[12] 」（~~【12】~~，单子 order-be-paragraph-markers）、前面只有一个换行，不会被切开。"""
    for part in f"\n\n{sent}".split("\n\n【"):
        if part.startswith(f"{label}】\n"):
            return part[len(label) + 2:]
    raise AssertionError(f"交接包里没有「{label}」那一块")


def _opening_block(sent: str) -> str:
    """交接包里【这一轮的开场清单】那一块：一直到交接包里排在它后面的那一块为止。清单自己里面就有「空一行、【正文】」这种小标题（前端真发的
    就是这样，照写的那一处现算的那一份也是，`writer.target_opening`），`_block` 按「空一行、【」切会只切到第一个小标题前面。"""
    start = sent.index(f"【{writer_module.OPENING_LABEL}】\n") + len(writer_module.OPENING_LABEL) + 3
    later = (writer_module.AROUND_LABEL, writer_module.REFS_LABEL, writer_module.STYLE_LABEL, writer_module.FORM_LABEL,
             writer_module.NOTES_LABEL, writer_module.AUTHOR_LABEL)
    ends = [at for at in (sent.find(f"\n\n【{label}】\n", start) for label in later) if at != -1]
    return sent[start:min(ends)] if ends else sent[start:]


def _draft_and_approve(package: Path, monkeypatch: pytest.MonkeyPatch, args: dict[str, Any], prose: list[str], *,
                       chat_usage: dict[str, Any] | None = None) -> Providers:
    """第 1 轮：对话模型起草交接单；第 2 轮：作者批准那一版、正文模型写。交回假的服务商（看请求）。"""
    providers = Providers([[("draft_handoff", args)], "交接单起草好了，请看一眼。", "写好了，请看。"], prose, chat_usage=chat_usage)
    providers.install(monkeypatch)
    _post(package, run="run-1")
    drafted = _results(package, "draft_handoff")[0]
    assert drafted["status"] == "pending", drafted
    _post(package, APPROVE, run="run-2", approve={"id": drafted["handoff_id"], "version": drafted["version"]})
    return providers


# ---------------------------------------------------------------------------
# 第一段：起草、改、放弃
# ---------------------------------------------------------------------------


def test_drafting_stores_the_handoff_and_sends_nothing_to_any_writer(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """`draft_handoff` 一个正文模型请求都不发（刀：起草时偷偷调了正文模型 → 这一条红）；存下来，回 `{handoff_id, version, status, message}`；
    `GET …/handoffs` 和整条对话顶层的 `handoffs` 是同一份、交接单那几格原样。"""
    _settings()
    providers = Providers([[("draft_handoff", _handoff())], "交接单起草好了。"], [])
    providers.install(monkeypatch)
    _post(book)
    assert providers.handoffs == [] and providers.built == []
    result = _results(book, "draft_handoff")[0]
    assert set(result) == {"handoff_id", "version", "status", "message"}
    assert (result["version"], result["status"]) == (1, "pending") and "作者批准之前不要写" in result["message"]
    listed = _handoffs(book)
    assert len(listed) == 1
    one = listed[0]
    assert (one["id"], one["version"], one["editedBy"], one["status"], one["proposalItemId"], one["lastError"]) == (
        result["handoff_id"], 1, "ai", "pending", None, None)
    assert one["handoff"] == {**_handoff(), "volume_id": None, "after_id": None, "title": None, "from_paragraph": None, "to_paragraph": None}
    thread = TestClient(create_app(book)).get(f"/agent/threads/{THREAD}").json()
    assert thread["handoffs"] == listed
    assert one["createdRoundId"] == one["updatedRoundId"] == thread["rounds"][0]["id"]
    assert list_thread_items(book, THREAD) == []


def test_redrafting_the_same_handoff_bumps_the_version_and_keeps_one(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _settings()
    providers = Providers([[("draft_handoff", _handoff())], "起草好了。"], [])
    providers.install(monkeypatch)
    _post(book, run="run-1")
    handoff_id = _results(book, "draft_handoff")[0]["handoff_id"]
    providers.script = [*providers.script, [("draft_handoff", _handoff(handoff_id=handoff_id, goal="改成收在推门那一下。"))], "改好了。"]
    _post(book, "收短一点", run="run-2")
    again = _results(book, "draft_handoff")[1]
    assert (again["handoff_id"], again["version"]) == (handoff_id, 2)
    listed = _handoffs(book)
    assert len(listed) == 1 and listed[0]["handoff"]["goal"] == "改成收在推门那一下。" and listed[0]["editedBy"] == "ai"
    assert listed[0]["updatedRoundId"] != listed[0]["createdRoundId"]


@pytest.mark.parametrize("notes", [
    {"approach": "  ", "details": ["沈砚左手受了伤"], "open_questions": []},
    {"approach": "先写出门。", "details": [], "open_questions": []},
    {"approach": "先写出门。", "details": ["  "]},
], ids=["no-approach", "no-details", "blank-details"])
def test_handoff_notes_left_empty_store_nothing(book: Path, monkeypatch: pytest.MonkeyPatch, notes: dict[str, Any]) -> None:
    _settings()
    providers = Providers([[("draft_handoff", _handoff(notes=notes))], "先写笔记。"], [])
    providers.install(monkeypatch)
    _post(book)
    result = _results(book, "draft_handoff")[0]
    assert result["error"] == "missing_notes" and "交接笔记没写" in result["message"]
    assert _handoffs(book) == [] and providers.handoffs == []


def _lock_c3(book: Path) -> None:
    response = TestClient(create_app(book)).post("/locks/toggle", json={"kind": "chapter", "id": "c3"})
    assert response.status_code == 200, response.text


@pytest.mark.parametrize("case", ["locked", "wrong-head", "paragraph-out-of-range", "bad-ref", "missing-chapter"])
def test_a_draft_for_a_spot_that_cannot_take_the_prose_is_refused(book: Path, monkeypatch: pytest.MonkeyPatch, case: str) -> None:
    _settings()
    args = _handoff()
    if case == "locked":
        _lock_c3(book)
    elif case == "wrong-head":
        args = _handoff(head="对不上的开头")
    elif case == "paragraph-out-of-range":
        args = _handoff(after_paragraph=9, head=CHAPTERS[3][5][:12])
    elif case == "bad-ref":
        args = _handoff(refs=[{"chapter_id": "c1", "paragraph_start": 4, "paragraph_end": 9}])
    else:
        args = _handoff(chapter_id="c9")
    providers = Providers([[("draft_handoff", args)], "没起草成。"], [])
    providers.install(monkeypatch)
    _post(book)
    result = _results(book, "draft_handoff")[0]
    assert result["error"] == "invalid_target" and result["message"], result
    assert _handoffs(book) == [] and providers.handoffs == []


def _drafted(book: Path, monkeypatch: pytest.MonkeyPatch, prose: list[str] | None = None, script_tail: list[Reply] | None = None,
             **kwargs: Any) -> tuple[Providers, dict[str, Any]]:
    providers = Providers([[("draft_handoff", _handoff())], "起草好了。", *(script_tail or ["写好了。"])], prose or [], **kwargs)
    providers.install(monkeypatch)
    _post(book, run="run-1")
    return providers, _handoffs(book)[0]


def _patch(book: Path, handoff_id: str, version: int, handoff: dict[str, Any]) -> Any:
    return TestClient(create_app(book)).patch(f"/agent/threads/{THREAD}/handoffs/{handoff_id}", json={"version": version, "handoff": handoff})


def test_the_author_edits_a_handoff_and_the_next_round_shows_the_edit_verbatim(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """作者 PATCH：版本加一、`editedBy: author`、回新的那一份；带着旧版本再改 → 409（刀：PATCH 不核版本 → 这一条红），带上现在那一份。
    下一轮对话模型的请求里原样有作者改过的字，写明第几版、最后是作者改的。"""
    _settings()
    providers, one = _drafted(book, monkeypatch)
    edited = {**one["handoff"], "goal": "作者改的：只写到推门，不写巷口。",
              "notes": {**one["handoff"]["notes"], "details": ["作者加的：沈砚这一夜没带刀"]}}
    response = _patch(book, one["id"], 1, edited)
    assert response.status_code == 200, response.text
    assert (response.json()["version"], response.json()["editedBy"], response.json()["handoff"]["goal"]) == (2, "author", edited["goal"])
    stale = _patch(book, one["id"], 1, {**edited, "goal": "又一次"})
    assert stale.status_code == 409, stale.text
    assert stale.json()["error"] == "handoff_conflict" and stale.json()["current"]["version"] == 2
    assert stale.json()["current"]["handoff"]["goal"] == edited["goal"]
    _post(book, "看过了，先别写", run="run-2")
    sent = json.dumps(providers.chat[-1]["messages"], ensure_ascii=False)
    assert f"【交接单 {one['id']} · 第 2 版 · 最后是作者改的】" in sent
    assert "作者改的：只写到推门，不写巷口。" in sent and "作者加的：沈砚这一夜没带刀" in sent


def test_a_patch_is_checked_like_a_draft(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _settings()
    _, one = _drafted(book, monkeypatch)
    response = _patch(book, one["id"], 1, {**one["handoff"], "notes": {"approach": "", "details": []}})
    assert response.status_code == 422 and response.json()["error"] == "invalid_handoff"
    assert _handoffs(book)[0]["version"] == 1


def test_discarding_and_then_approving_writes_nothing(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _settings()
    providers, one = _drafted(book, monkeypatch)
    response = TestClient(create_app(book)).post(f"/agent/threads/{THREAD}/handoffs/{one['id']}/discard")
    assert response.status_code == 200 and response.json()["status"] == "discarded"
    again = TestClient(create_app(book)).post(f"/agent/threads/{THREAD}/handoffs/{one['id']}/discard")
    assert again.status_code == 409
    _post(book, APPROVE, run="run-2", approve={"id": one["id"], "version": 1})
    assert providers.handoffs == []
    assert "这一次没有交给正文模型写" in json.dumps(providers.chat[-1]["messages"], ensure_ascii=False)


def _restore(book: Path, handoff_id: str) -> Any:
    return TestClient(create_app(book)).post(f"/agent/threads/{THREAD}/handoffs/{handoff_id}/restore")


def test_a_discarded_handoff_restored_is_pending_again_and_can_be_approved_and_written(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """作者「不要了」又撤回（作者 10-28「交接单放弃后，应该支持撤回（撤回放弃）」）：回到待批准，版本号、那几格、谁改的原样；照这一版批准，
    正文模型照写、记成提议。"""
    _settings()
    providers, one = _drafted(book, monkeypatch, prose=[FIRST])
    assert TestClient(create_app(book)).post(f"/agent/threads/{THREAD}/handoffs/{one['id']}/discard").status_code == 200

    response = _restore(book, one["id"])

    assert response.status_code == 200, response.text
    restored = response.json()
    assert (restored["status"], restored["version"], restored["handoff"], restored["editedBy"]) == ("pending", one["version"], one["handoff"], one["editedBy"])
    assert _handoffs(book) == [restored]
    _post(book, APPROVE, run="run-2", approve={"id": one["id"], "version": one["version"]})
    [written] = _handoffs(book)
    assert written["status"] == "written" and written["proposalItemId"] is not None
    assert len(providers.handoffs) == 1
    [item] = list_thread_items(book, THREAD)
    assert item["payload"]["text"] == FIRST


@pytest.mark.parametrize("status", ["pending", "writing", "written"])
def test_restoring_a_handoff_that_was_not_discarded_is_a_conflict(book: Path, monkeypatch: pytest.MonkeyPatch, status: str) -> None:
    """撤回只认放弃了的：待批准、正在写、写成了的点撤回 → 409 `handoff_conflict`，带上现在那一份，存着的一个字不动。刀：撤回不认状态 → 红。"""
    _settings()
    if status == "written":
        _draft_and_approve(book, monkeypatch, _handoff(), [FIRST])
    else:
        _, one = _drafted(book, monkeypatch)
        if status == "writing":
            handoff_store.start_writing(str(book), THREAD, one["id"], one["version"], "run-x", "批准")
    [before] = _handoffs(book)
    assert before["status"] == status

    response = _restore(book, before["id"])

    assert response.status_code == 409, response.text
    assert response.json()["error"] == "handoff_conflict" and response.json()["current"] == before
    assert _handoffs(book) == [before]


def test_restoring_a_handoff_that_does_not_exist_is_404(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _settings()
    _drafted(book, monkeypatch)
    assert _restore(book, "01JNOPE0000000000000000000").status_code == 404


@pytest.mark.parametrize("status", ["written", "discarded"])
def test_a_handoff_that_is_no_longer_pending_cannot_be_patched(book: Path, monkeypatch: pytest.MonkeyPatch, status: str) -> None:
    """写成了的、作者放弃了的交接单再 PATCH（版本对得上、内容合规）→ 409 `handoff_conflict`，带上现在那一份；存着的那一份一个字没变、版本没变
    （刀 C5b：接口那一道和 `handoff_store.author_edit` 那一道一起拿掉 → 这一条红）。"""
    _settings()
    if status == "written":
        _draft_and_approve(book, monkeypatch, _handoff(), [FIRST])
    else:
        _, one = _drafted(book, monkeypatch)
        assert TestClient(create_app(book)).post(f"/agent/threads/{THREAD}/handoffs/{one['id']}/discard").status_code == 200
    [before] = _handoffs(book)
    assert before["status"] == status
    response = _patch(book, before["id"], before["version"], {**before["handoff"], "goal": "作者又改了一遍：只写到推门。"})
    assert response.status_code == 409, response.text
    current = response.json()["current"]
    assert response.json()["error"] == "handoff_conflict"
    assert (current["status"], current["version"], current["handoff"]) == (status, before["version"], before["handoff"])
    assert _handoffs(book) == [before]


# ---------------------------------------------------------------------------
# 第二段：批准了才写
# ---------------------------------------------------------------------------


def test_approving_writes_once_with_the_approved_version_verbatim(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """批准一次，正文模型恰好被调一次（没选正文模型：打到这一轮的对话模型、不带工具），交接包里是批准那一版原样（作者改的字都在、对话模型原来那几个字
    不在——刀：交接包用了对话模型的转述、不用存下的那一版 → 这一条红）；交接包里有说明、六节、写正文的守则全文、开场清单（批准那一轮的）、作者起草到
    批准那几轮的原话、交接单、交接笔记。写成：记成提议、交接单 written、记下提议的 id；过程里这一轮恰好一次 `write_prose`。"""
    _settings()
    providers, one = _drafted(book, monkeypatch, [FIRST], script_tail=["写好了，请看。"])
    edited = {**one["handoff"], "goal": "作者改的：只写到推门。", "notes": {**one["handoff"]["notes"], "details": ["作者加的：沈砚没带刀"]}}
    assert _patch(book, one["id"], 1, edited).status_code == 200
    approve_context = CONTEXT + "\n【批准那一轮多带的一样】"
    _post(book, APPROVE, context=approve_context, run="run-2", approve={"id": one["id"], "version": 2})
    assert providers.pen == [] and len(providers.chat_handoffs) == 1
    handoff = providers.chat_handoffs[0]
    assert "tools" not in handoff and handoff["model"] == CHAT and handoff["reasoning_effort"] == "high"
    sent = _sent(handoff)
    assert writer_module.INSTRUCTIONS in sent
    for heading in ("## 态度", "## 写之前先定这一段的目的", "## 总原则", "## 别写出 AI 味", "## 三种活怎么做", "## 自检"):
        assert heading in sent, heading
    assert "## 动笔前" not in sent and "## 落到作品里" not in sent
    rules = _block(sent, writer_module.RULES_LABEL)
    assert "人物对话不加引号以外的标点。" in rules and "正文里不写心理独白，用动作和对白带出来。" in rules
    assert "章纲只写事件" not in sent and "停用的这一条不该出现。" not in sent
    assert _block(sent, writer_module.OPENING_LABEL) == approve_context.strip()
    assert _block(sent, writer_module.AUTHOR_LABEL) == f"（起草那一轮）\n{AUTHOR}\n\n（批准那一轮）\n{APPROVE}"
    form = _block(sent, writer_module.FORM_LABEL)
    assert "这一段要完成什么：作者改的：只写到推门。" in form and "沈砚出门巡夜" not in sent
    notes = _block(sent, writer_module.NOTES_LABEL)
    assert "- 作者加的：沈砚没带刀" in notes and "提灯用右手" not in notes and "- 人影是不是旧识，先不点破" in notes
    # 过程：这一轮恰好一次 write_prose，回包是 propose_text_change 那样的加上全文、写的是谁、交接包各块多少字。
    thread = load_thread(book, THREAD)
    assert thread is not None
    second = thread["rounds"][1]
    assert [call["name"] for call in second["toolCalls"]] == ["write_prose"]
    assert [segment["name"] for segment in second["segments"] if segment["kind"] == "tool"] == ["write_prose"]
    result = second["toolCalls"][0]["result"]
    assert result["prose"] == FIRST and result["item"]["payload"]["text"] == FIRST
    assert result["writer"] == {"profileName": "档案甲", "model": CHAT, "usesChatModel": True}
    labels = [part["label"] for part in result["package"]]
    assert labels == [writer_module.INSTRUCTIONS_LABEL, writer_module.SKILL_LABEL, writer_module.TEXT_LAYER_LABEL,
                      writer_module.RULES_LABEL, writer_module.OPENING_LABEL, writer_module.AROUND_LABEL, writer_module.REFS_LABEL,
                      writer_module.STYLE_LABEL, writer_module.FORM_LABEL, writer_module.NOTES_LABEL, writer_module.AUTHOR_LABEL]
    assert second["toolCalls"][0]["args"]["goal"] == edited["goal"]
    items = list_thread_items(book, THREAD)
    assert [(item["kind"], item["payload"]["text"]) for item in items] == [("text.insert", FIRST)]
    stored = _handoffs(book)[0]
    assert (stored["status"], stored["proposalItemId"], stored["lastError"]) == ("written", items[0]["id"], None)
    # 本地替对话模型发的那一步不算请求：这一轮发给服务商的对话请求只有写完之后那一次；记的思考深度也只有那一次的。
    assert second["usage"]["requests"] == 1
    assert second["model"]["sentEfforts"] == ["high"]
    assert [one["name"] for one in second["model"]["responded"]] == [CHAT]


def test_write_prose_is_never_in_a_tool_list_sent_to_the_provider(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """平常一轮、批准那一轮，发给服务商的每一次请求的工具清单里都没有 `write_prose`（刀：平常一轮也挂上它 → 这一条红），`draft_handoff` 都在；
    批准那一轮 `write_prose` 恰好执行一次。"""
    _settings()
    providers = _draft_and_approve(book, monkeypatch, _handoff(), [FIRST])
    names = providers.tool_names()
    assert len(names) == 3
    assert all("write_prose" not in one and "draft_handoff" in one for one in names), names
    assert len(_results(book, "write_prose")) == 1


def test_under_the_global_lock_neither_tool_is_offered(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _settings()
    set_global_lock(book, True)
    providers = Providers(["只读着呢。"], [])
    providers.install(monkeypatch)
    _post(book)
    names = providers.tool_names()[0]
    assert "draft_handoff" not in names and "write_prose" not in names and "read_chapter" in names


def test_a_chosen_writer_model_writes_the_approved_handoff(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _settings(writer=PEN_WRITER)
    providers = _draft_and_approve(book, monkeypatch, _handoff(), [FIRST])
    assert providers.chat_handoffs == [] and providers.built == [("b", PEN)] and len(providers.pen) == 1
    assert "tools" not in providers.pen[0] and providers.pen[0]["model"] == PEN and providers.pen[0]["reasoning_effort"] == "xhigh"
    assert _results(book, "write_prose")[0]["writer"] == {"profileName": "档案乙", "model": PEN, "usesChatModel": False}


@pytest.mark.parametrize("case", ["wrong-version", "chapter-locked", "chapter-deleted", "global-lock", "writer-unusable", "writer-deleted"])
def test_an_approval_that_does_not_hold_sends_nothing_and_leaves_the_handoff(book: Path, monkeypatch: pytest.MonkeyPatch, case: str) -> None:
    """版本对不上（刀：批准不核版本 → 这一条红）、那一章锁了 / 删了、全局锁定、选了正文模型却用不了（不许换成对话模型）：一个正文模型请求都不发，
    交接单不动，这一轮的开场告诉对话模型为什么。~~写的位置变了~~：照样开写、对着现在的书放（单子 order-be-writer-auto-resolve，见
    `test_writer_auto_resolve`）。"""
    _settings()
    providers, one = _drafted(book, monkeypatch, [FIRST])
    version = 1
    if case == "wrong-version":
        version = 2
    elif case == "chapter-locked":
        _lock_c3(book)
    elif case == "chapter-deleted":
        delete_chapter(str(book), "c3")
    elif case == "global-lock":
        set_global_lock(book, True)
    elif case == "writer-unusable":
        _settings(writer=PEN_WRITER, pen_enabled=False)
    else:
        _settings(writer={**PEN_WRITER, "profileId": "gone"})
    _post(book, APPROVE, run="run-2", approve={"id": one["id"], "version": version})
    assert providers.handoffs == [] and providers.built == []
    after = _handoffs(book)[0]
    assert (after["status"], after["version"]) == ("pending", 1)
    sent = json.dumps(providers.chat[-1]["messages"], ensure_ascii=False)
    assert f"作者点了批准交接单 {one['id']}（第 {version} 版），但这一次没有交给正文模型写" in sent
    assert _results(book, "write_prose") == [] and list_thread_items(book, THREAD) == []


def test_a_lock_set_after_the_approval_check_still_stops_the_write(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """批准那一下核过了，作者紧接着把这一章锁了（核完到开写之间）：`write_prose` 开写之前再查一遍，一个正文模型请求都不发，交接单回到待批准、记着那句话。
    刀：`write_prose` 不再查一遍（只靠批准前那一道）→ 这一条红。"""
    from backend.locks import toggle_lock

    _settings()
    providers, one = _drafted(book, monkeypatch, [FIRST])
    real_approve = agent_module._approve

    def approve_then_lock(*args: Any, **kwargs: Any) -> Any:
        checked = real_approve(*args, **kwargs)
        toggle_lock(book, "chapter", "c3")
        return checked

    monkeypatch.setattr(agent_module, "_approve", approve_then_lock)
    _post(book, APPROVE, run="run-2", approve={"id": one["id"], "version": 1})
    assert providers.handoffs == []
    result = _results(book, "write_prose")[0]
    assert result["error"] == "invalid_target" and "定版" in result["message"]
    after = _handoffs(book)[0]
    # 交接单上存的是给作者看的那一句（单子 order-be-keep-unrecorded-prose-fix1）：回给对话模型的照旧是那一句「定版」。
    assert after["status"] == "pending" and after["lastError"]["message"].startswith("那一处锁着（『")
    assert after["lastError"] == {"message": writer_module.author_reason(result["message"], written=False)}
    assert list_thread_items(book, THREAD) == []


def test_a_malformed_approval_is_refused_before_anything_runs(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _settings()
    Providers(["好。"], []).install(monkeypatch)
    client = TestClient(create_app(book))
    response = client.post("/agent/chat", headers={"x-agent-thread-id": THREAD, "x-agent-focus": json.dumps(FOCUS)}, json={
        "threadId": THREAD, "runId": "run-x", "messages": [{"id": "m", "role": "user", "content": APPROVE}],
        "tools": [], "context": [], "forwardedProps": {"approveHandoff": {"id": "h1", "version": "2"}},
    })
    assert response.status_code == 422


def test_the_second_handoff_sees_what_the_first_one_wrote(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """接着写同一章：第二张批准时第一张写的还只是提议。交接包的前文现读、叠上这条对话里还没采纳的提议（刀：交接包不叠待定提议 → 这一条红），
    写明「以这一份为准」。段号是叠完那一份的（同 read_chapter、propose_text_change）：第一张写的两段是第 7、8 段，第二张插在第 8 段后面
    （单子 order-be-merged-paragraph-proposals；刀：叠法不补换行 → 第一张写的字和第 6 段粘在一起，段号红）。"""
    _settings()
    first_lines = FIRST.split("\n")
    providers = Providers([[("draft_handoff", _handoff())], "起草好了。", "写好了。",
                           [("draft_handoff", _handoff(goal="接着写人影。", after_paragraph=8, head=first_lines[1][:12]))],
                           "第二张起草好了。", "第二段写好了。"], [FIRST, SECOND])
    providers.install(monkeypatch)
    _post(book, run="run-1")
    first = _results(book, "draft_handoff")[0]
    _post(book, APPROVE, run="run-2", approve={"id": first["handoff_id"], "version": 1})
    _post(book, "再往下写人影", run="run-3")
    second = _results(book, "draft_handoff")[1]
    assert second["status"] == "pending", second
    _post(book, APPROVE, run="run-4", approve={"id": second["handoff_id"], "version": 1})
    assert len(providers.chat_handoffs) == 2
    first_sent, second_sent = (_sent(body) for body in providers.chat_handoffs)
    around = _block(second_sent, writer_module.AROUND_LABEL)
    assert "以这一份为准" in around
    # 第一张写的是单独的两段、段号接着第 6 段往下数；新写的这一段插在它们后面，这一章到这里为止。
    order = [f"[6] {CHAPTERS[3][5]}", f"[7] {first_lines[0]}", f"[8] {first_lines[1]}", "（新写的这一段插在这里）", "（这一章到这里为止）"]
    assert [line for line in around.split("\n") if line in order] == order, around
    assert [result["item"]["target"]["after_paragraph"] for result in _results(book, "write_prose")] == [6, 8]
    first_around = _block(first_sent, writer_module.AROUND_LABEL)
    assert "就是开场清单里的当前章" in first_around and CHAPTERS[3][0] not in first_around
    assert [item["payload"]["text"] for item in list_thread_items(book, THREAD)] == [FIRST, SECOND]


def test_a_block_numbered_before_a_pending_one_is_shown_before_it(book: Path) -> None:
    """待定的第一块插在第 6 段后面（叠完是第 7、8 段）；一张插在第 6 段后面的交接单，前后文里新写的这一段就在第 6、7 段之间，不挪到章末
    （刀：留着「插在书里最后一段后面 = 插在叠完之后的末尾」那个特判 → 这一条红）。"""
    recorded = agent_tools.propose_text_change(str(book), THREAD, "r1", "c3", new_text=FIRST, rationale="测试", after_paragraph=6,
                                               head=CHAPTERS[3][5][:12])
    assert "error" not in recorded, recorded
    current = load_work(book)
    merged, _ = agent_tools._merged_work(current, str(book), THREAD)
    around = writer_module.around_text(writer_module.handoff_from_dict(_handoff()), current, merged, "")
    assert around is not None
    first_lines = FIRST.split("\n")
    order = [f"[6] {CHAPTERS[3][5]}", "（新写的这一段插在这里）", f"[7] {first_lines[0]}", f"[8] {first_lines[1]}", "（这一章到这里为止）"]
    assert [line for line in around.split("\n") if line in order] == order, around


def test_a_spot_outside_the_opening_chapter_is_attached_with_numbers(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """写在作者所在那一章（c3）以外的一章（c2 中间）：开场清单照 c2 现算（单子 order-be-request-shape I6，`writer.target_opening`），c2 全文带段号、
    上一章 c1 的结尾都在里面；所以「写的位置前后」不再重复附，只说写在哪、换掉哪几段。~~附前后几段原文、段号、要换掉的那几段~~：那是开场清单
    还是作者所在那一章（c3）的时候。写的那一章不在开场清单里照旧附，见 `test_request_shape.py` 的 I8 那一条。"""
    _settings()
    args = _handoff(action="replace_range", chapter_id="c2", after_paragraph=None, from_paragraph=3, to_paragraph=4,
                    head=CHAPTERS[2][2][:12])
    providers = _draft_and_approve(book, monkeypatch, args, [FIRST])
    sent = _sent(providers.chat_handoffs[0])
    opening = _opening_block(sent)
    assert opening.startswith("这一份是照交接单写的那一处（c2《第2回》）现算的上下文清单")
    assert "c2 · 第2章 第2回（当前章）" in opening and f"[3] {CHAPTERS[2][2]}" in opening and f"[4] {CHAPTERS[2][3]}" in opening
    assert CHAPTERS[1][5] in opening  # 上一章 c1 的结尾
    around = _block(sent, writer_module.AROUND_LABEL)
    assert around.startswith("写的这一章就是开场清单里的当前章 c2《第2回》，以开场清单那一份为准，这里不重复附。")
    assert "换掉第 3–4 段" in around
    assert _results(book, "write_prose")[0]["item"]["kind"] == "text.replace"


def test_refs_and_style_examples_are_read_from_the_book(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _settings()
    providers = _draft_and_approve(book, monkeypatch, _handoff(), [FIRST])
    sent = _sent(providers.chat_handoffs[0])
    refs = _block(sent, writer_module.REFS_LABEL)
    assert f"[1] {CHAPTERS[1][0]}" in refs and f"[2] {CHAPTERS[1][1]}" in refs and CHAPTERS[1][2] not in refs
    style = _block(sent, writer_module.STYLE_LABEL)
    assert style.count("「沈砚」") == writer_module.STYLE_EXAMPLES_LIMIT
    assert "灯先别吹" in style


def test_a_new_chapter_is_recorded_like_propose_chapter_add(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    _settings()
    args = _handoff(action="new_chapter", chapter_id=None, after_paragraph=None, head=None, after_id="c3", title="夜巡")
    providers = _draft_and_approve(book, monkeypatch, args, [FIRST])
    around = _block(_sent(providers.chat_handoffs[0]), writer_module.AROUND_LABEL)
    assert "接在 c3《第3回》后面" in around and f"[6] {CHAPTERS[3][5]}" in around
    result = _results(book, "write_prose")[0]
    assert result["item"]["kind"] == "chapter.add"
    assert result["item"]["payload"]["text"] == FIRST and result["item"]["payload"]["title"] == "夜巡"


def test_the_writer_numbers_paragraphs_with_the_same_function_as_read_chapter(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """正文模型拿到的段号和 read_chapter、开场材料同一个函数出（`agent_tools.mark_paragraph`，单子 order-be-paragraph-markers）：`writer` 里那个名字
    就是它（不是照抄的一份），交接包里每一段是经它标出来的——换成探针，前后文里的段号跟着变。"""
    assert writer_module.mark_paragraph is agent_tools.mark_paragraph
    _settings()
    calls: list[int] = []

    def spy(number: int, text: str) -> str:
        calls.append(number)
        return f"<{number}>{text}"

    monkeypatch.setattr(writer_module, "mark_paragraph", spy)
    providers = _draft_and_approve(book, monkeypatch, _handoff(), [FIRST])
    # 「要照应的前文」那一块（c1 第 1–2 段，`_numbered` 标的号）。
    refs = _block(_sent(providers.handoffs[0]), writer_module.REFS_LABEL)
    assert f"<1>{CHAPTERS[1][0]}" in refs and f"<2>{CHAPTERS[1][1]}" in refs and f"[1] {CHAPTERS[1][0]}" not in refs
    assert calls[:2] == [1, 2]


# ~~`test_prose_that_carries_a_paragraph_marker_is_sent_back`（行首带 `[8] ` 的不记、留在交接单上）~~：摘掉标记再记（单子 order-be-writer-auto-resolve），
# 见 `test_writer_auto_resolve.py::test_paragraph_markers_in_the_written_prose_are_stripped_and_recorded`。标记照旧漏不进书里。


# ---------------------------------------------------------------------------
# 停止
# ---------------------------------------------------------------------------


class SlowPen:
    """没选正文模型时的那一个服务商（对话、交接都打到它）：对话那一轮回一句话；交接的回包一块一块慢慢流（每块 50ms、最多 200 块），记下流了几块、
    有没有流完、对面是不是半路关了。"""

    def __init__(self) -> None:
        self.started = asyncio.Event()
        self.sent = 0
        self.finished = False
        self.closed = False

    async def _body(self) -> AsyncIterator[bytes]:
        try:
            yield _chunk(CHAT, {"role": "assistant", "content": ""}).encode()
            for index in range(200):
                yield _chunk(CHAT, {"content": f"第{index}块字。"}).encode()
                self.sent += 1
                if self.sent == 3:
                    self.started.set()
                await asyncio.sleep(0.05)
            self.finished = True
            yield (_chunk(CHAT, {}, "stop") + "data: [DONE]\n\n").encode()
        finally:
            if not self.finished:
                self.closed = True

    def handler(self, request: httpx2.Request) -> httpx2.Response:
        body = json.loads(request.content)
        if "tools" not in body:
            return httpx2.Response(200, headers={"content-type": "text/event-stream"}, content=self._body())
        return _sse(_chunk(CHAT, {"role": "assistant", "content": "好。"}) + _chunk(CHAT, {}, "stop") + "data: [DONE]\n\n")


def _approve_directly(package: Path, handoff_id: str, run: str) -> Any:
    """走产品入口 `agent.dispatch`（同 `test_partial_round._response`），这一轮带着批准；回包交给调用方读（读的任务一取消就是掐断）。"""
    from starlette.requests import Request

    body = json.dumps({
        "threadId": THREAD, "runId": run, "messages": [{"id": "msg", "role": "user", "content": APPROVE}],
        "tools": [], "context": [], "forwardedProps": {"contextText": CONTEXT, "approveHandoff": {"id": handoff_id, "version": 1}},
    }, ensure_ascii=False).encode()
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
    return agent_module.dispatch(request, str(package), thread_id=THREAD, now_time_id=None, focus=FOCUS)


def test_stopping_mid_write_cancels_the_writer_request_and_puts_the_handoff_back(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """作者点停止（前端掐断这一次 `POST /agent/chat`）时正文模型正流到一半：那一次请求跟着断（服务商那头的回包被关掉、没流完），清单里没有这一条，
    交接单回到待批准、记着为什么。在同一个事件循环里等（出了 `asyncio.run` 再等，循环收尾会替产品把请求关掉）。"""
    _settings()
    _, one = _drafted(book, monkeypatch)
    pen = SlowPen()
    monkeypatch.setattr(agent_module, "configured_model", lambda *args: Providers.model(CHAT, pen.handler, "http://chat/v1"))

    async def run() -> None:
        response = await _approve_directly(book, one["id"], "run-stop")

        async def read() -> None:
            async for _chunk_bytes in response.body_iterator:
                pass

        reader = asyncio.create_task(read())
        await asyncio.wait_for(pen.started.wait(), 10)
        reader.cancel()
        with pytest.raises(asyncio.CancelledError):
            await reader
        deadline = asyncio.get_running_loop().time() + 5
        while not (pen.closed or pen.finished) and asyncio.get_running_loop().time() < deadline:
            await asyncio.sleep(0.05)

    asyncio.run(run())
    assert pen.closed and not pen.finished, (pen.sent, pen.closed, pen.finished)
    assert pen.sent < 60
    assert list_thread_items(book, THREAD) == []
    after = _handoffs(book)[0]
    assert after["status"] == "pending" and after["lastError"] == {"message": agent_module.WRITE_STOPPED}
    thread = load_thread(book, THREAD)
    assert thread is not None and [one["ended"] for one in thread["rounds"]] == [None, "stopped"]


# ---------------------------------------------------------------------------
# 800 字（作者 10-26 改：一律生效，不看选没选正文模型）
# ---------------------------------------------------------------------------


def _long(count: int) -> str:
    unit = "雨声一阵紧一阵，巡夜司的灯笼在檐下晃。"
    text = (unit * (count // len(unit) + 1))[:count]
    assert agent_module.manuscript_character_count(text) == count
    return text


@pytest.mark.parametrize("writer", [None, PEN_WRITER], ids=["no-writer", "writer-chosen"])
@pytest.mark.parametrize(("tool", "make"), [
    ("propose_text_change", lambda text: {"chapter_id": "c3", "action": "insert_after", "after_paragraph": 6, "head": CHAPTERS[3][5][:12],
                                          "new_text": text, "rationale": "续写"}),
    ("propose_chapter", lambda text: {"action": "add", "title": "夜巡", "after_id": "c3", "text": text, "rationale": "新的一章"}),
], ids=["text-change", "chapter-add"])
def test_new_prose_over_800_characters_is_sent_back_to_draft_handoff(
    book: Path, monkeypatch: pytest.MonkeyPatch, tool: str, make: Callable[[str], dict[str, Any]], writer: dict[str, Any] | None,
) -> None:
    _settings(writer=writer)
    Providers([[(tool, make(_long(801)))], [(tool, make(_long(800)))], "好。"], []).install(monkeypatch)
    _post(book)
    refused, kept = _results(book, tool)
    assert refused["error"] == "too_long" and refused["message"].startswith(agent_module.DIRECT_PROSE_TOO_LONG)
    assert "draft_handoff" in refused["message"]
    assert "error" not in kept, kept
    assert [len(item["payload"]["text"]) for item in list_thread_items(book, THREAD)] == [800]


# ---------------------------------------------------------------------------
# 单元：开场白、六节
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(("raw", "kept"), [
    ("好的，以下是续写的正文：\n\n沈砚推门。\n\n雨没停。", "沈砚推门。\n雨没停。"),
    ("以下是第三段\n沈砚推门。", "沈砚推门。"),
    ("明白。\n沈砚推门。", "沈砚推门。"),
    ("  沈砚推门。\n雨没停。  ", "沈砚推门。\n雨没停。"),
    ("「好的，」他说，「以下是我要说的：」\n沈砚推门。", "「好的，」他说，「以下是我要说的：」\n沈砚推门。"),
    ("好的这一夜雨下得很大，沈砚推门出去，站在檐下看了很久很久，一直到灯芯爆了第三下，他才回头。\n雨没停。",
     "好的这一夜雨下得很大，沈砚推门出去，站在檐下看了很久很久，一直到灯芯爆了第三下，他才回头。\n雨没停。"),
    ("好的，以下是正文：", ""),
    ("好的，以下是正文：\n[7] 沈砚推门。\n  [8] 雨没停。\n他说[9] 没事。", "沈砚推门。\n  雨没停。\n他说[9] 没事。"),
], ids=["lead-and-blank-lines", "lead-without-colon", "short-ack", "whitespace", "dialogue-kept", "long-line-kept", "only-lead", "markers-stripped"])
def test_clean_prose_drops_one_leading_preamble_line(raw: str, kept: str) -> None:
    assert writer_module.clean_prose(raw) == kept


def test_the_six_sections_come_from_the_real_skill_file_by_heading() -> None:
    body = (ROOT / "backend" / "builtin_skills" / "续写与改写" / "SKILL.md").read_text(encoding="utf-8")
    picked = writer_module.skill_sections(body)
    headings = [line for line in picked.split("\n") if line.startswith("## ")]
    assert [line[3:] for line in headings] == ["态度", "写之前先定这一段的目的（宝剑）", "总原则", "别写出 AI 味", "三种活怎么做", "自检"]
    assert "### 续写 / 写下一章" in picked and "## 动笔前" not in picked and "## 参考文件" not in picked
