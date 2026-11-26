"""协作对话的标题（作者 11-18；单子 order-ai-thread-title 的 be 那一节，`backend/thread_title.py`）。

作者原话：「协作的当前会话自动使用AI生成和维护标题，每轮之后要求AI重写标题或维持原状（可能有两个字段，一个是是否保持，如果不保持另一个字段不留空要输出新标题）」。

走真 app、真中间件、真 `agent.dispatch`：同一个事件循环里 `httpx.AsyncClient` + ASGITransport 发 `POST /agent/chat`，一轮正常结束以后后端在同一个循环上
另问一次标题；前端那一头按这一轮的 runId 问 `GET /agent/threads/{id}/runs/{runId}/title`。模型是 `FunctionModel`：对话那一次流式（`stream_function`），
起标题那一次不流式、不带工具（`function`，user 那一条里有「【现在的标题】」），按这里给的回法回；要卡住就停在 `asyncio.Event` 上。读回来走真接口。
"""
from __future__ import annotations

import asyncio
import json
import sqlite3
import time
from collections.abc import AsyncIterator, Callable, Coroutine
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, TypeVar

import httpx
import pytest
from pydantic_ai.messages import ModelMessage, ModelRequest, ModelResponse, TextPart, UserPromptPart
from pydantic_ai.models.function import AgentInfo, DeltaToolCall, FunctionModel
from starlette.testclient import TestClient

import backend.agent as agent_module
from backend import settings as settings_module
from backend import thread_title
from backend.app import create_app
from backend.collab import list_thread_summaries, running_rounds
from backend.request_record import KEY_MASK
from backend.settings import user_settings_path

from .conftest import page_key_headers

# 缺省整套测试不问标题（`conftest.no_thread_titles_unless_asked`）：这一份要它照常问。
pytestmark = pytest.mark.thread_titles

THREAD = "title~T00000000000000000000001"
OTHER = "title~U00000000000000000000002"
FOCUS = {"kind": "chapter", "id": "c3"}
FAKE_KEY = "sk-title-fake-" + "5d20a9c3" * 4
T = TypeVar("T")

# 起标题那一次怎么回：一段字、抛一个错、或者一个协程（卡住 / 慢）。
Answer = str | BaseException | Callable[[str], Coroutine[Any, Any, str]]


def _json(keep: bool, title: str) -> str:
    return json.dumps({"keep": keep, "title": title}, ensure_ascii=False)


@dataclass
class Bench:
    """对话那一次说什么（按这一轮作者的话认）、起标题那一次怎么回（按先后，用完了回「保持」+ 空）；记下每一次起标题问的那一条 user。"""

    answers: list[Answer] = field(default_factory=list)
    asked: list[str] = field(default_factory=list)
    chat_hold: asyncio.Event | None = None
    chat_reached: asyncio.Event | None = None
    chat_fails: bool = False
    proposes: bool = False

    def model(self) -> FunctionModel:
        async def stream(messages: list[ModelMessage], info: AgentInfo) -> AsyncIterator[Any]:
            assert info.function_tools, "对话那一次应该带着工具"
            said = _last_user(messages)
            if self.proposes and not _answered(messages):
                yield {0: DeltaToolCall(name="propose_note", json_args=json.dumps(
                    {"action": "add", "body": "一条笔记\n记一笔", "rationale": "记一笔"}, ensure_ascii=False), tool_call_id="call-note")}
                return
            yield f"关于「{said[-12:]}」，"
            if self.chat_reached is not None:
                self.chat_reached.set()
            if self.chat_hold is not None:
                await self.chat_hold.wait()
            if self.chat_fails:
                raise RuntimeError("模型半路断了")
            yield "我想好了。"

        async def answer(messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
            assert not info.function_tools, "起标题那一次不该带工具"
            prompt = _last_user(messages)
            assert "【现在的标题】" in prompt
            self.asked.append(prompt)
            got = self.answers.pop(0) if self.answers else _json(True, "")
            if isinstance(got, BaseException):
                raise got
            text = got if isinstance(got, str) else await got(prompt)
            return ModelResponse(parts=[TextPart(text)])

        return FunctionModel(function=answer, stream_function=stream)


def _last_user(messages: list[ModelMessage]) -> str:
    for message in reversed(messages):
        if isinstance(message, ModelRequest):
            for part in reversed(message.parts):
                if isinstance(part, UserPromptPart) and isinstance(part.content, str):
                    return part.content
    return ""


def _answered(messages: list[ModelMessage]) -> bool:
    return any(isinstance(message, ModelRequest) and any(part.part_kind == "tool-return" for part in message.parts) for message in messages)


@pytest.fixture
def bench(monkeypatch: pytest.MonkeyPatch) -> Bench:
    one = Bench()
    monkeypatch.setattr(agent_module, "configured_model", lambda choice=None: one.model())
    return one


def _run(scenario: Callable[[httpx.AsyncClient], Coroutine[Any, Any, T]], package: Path) -> T:
    app = create_app(package)

    async def main() -> T:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver", timeout=60, headers=page_key_headers()) as client:
            return await scenario(client)

    return asyncio.run(main())


def _ask(client: httpx.AsyncClient, thread: str, run_id: str, said: str, **props: Any) -> asyncio.Task[httpx.Response]:
    body = {"threadId": thread, "runId": run_id, "messages": [{"id": f"m-{run_id}", "role": "user", "content": said}],
            "tools": [], "context": [], "forwardedProps": {"contextText": "", **props}}
    headers = {"x-agent-thread-id": thread, "x-agent-focus": json.dumps(FOCUS), "content-type": "application/json"}
    return asyncio.create_task(client.post("/agent/chat", headers=headers, json=body))


async def _say(client: httpx.AsyncClient, thread: str, run_id: str, said: str, **props: Any) -> httpx.Response:
    response = await _ask(client, thread, run_id, said, **props)
    assert response.status_code == 200, response.text
    assert "RUN_FINISHED" in response.text and "RUN_ERROR" not in response.text, response.text[-1500:]
    return response


async def _title(client: httpx.AsyncClient, thread: str, run_id: str) -> dict[str, Any]:
    response = await client.get(f"/agent/threads/{thread}/runs/{run_id}/title")
    assert response.status_code == 200, response.text
    found: dict[str, Any] = response.json()
    return found


async def _until(check: Callable[[], bool], what: str, timeout: float = 10.0) -> None:
    deadline = time.monotonic() + timeout
    while not check():
        assert time.monotonic() < deadline, f"等了 {timeout:g} 秒还没等到：{what}"
        await asyncio.sleep(0.01)


async def _debug_title(client: httpx.AsyncClient, thread: str, number: int) -> dict[str, Any] | None:
    rounds = (await client.get("/agent/debug/rounds", params={"thread": thread})).json()["rounds"]
    round_id = next(one["roundId"] for one in rounds if one["number"] == number)
    found: dict[str, Any] | None = (await client.get("/agent/debug/round", params={"id": round_id})).json()["titleRequest"]
    return found


def _rows(package: Path) -> list[tuple[str, str]]:
    with sqlite3.connect(f"file:{package / 'collab.sqlite3'}?mode=ro", uri=True) as conn:
        rows = conn.execute("SELECT r.user_message, t.outcome FROM round_title t JOIN round r ON r.id=t.round_id ORDER BY r.created_at").fetchall()
    conn.close()
    return [(str(said), str(outcome)) for said, outcome in rows]


# —— 一轮正常结束以后 ——

def test_the_first_round_gets_a_title_that_every_list_and_the_debug_page_show(seeded: Path, bench: Bench) -> None:
    """第一轮跑完就有标题：AI 回「不保持」+ 标题（外面包着书名号、带换行）→ 清理后存下；`…/title` 说换了；协作主页、对话本身、管理页（搜得到）、调试页那一段
    都是它。问的那一条只有现在的标题（还没有）、作者的话、AI 的回答。"""
    bench.answers = [_json(False, "「雨夜来信\n与旧账」")]

    async def scenario(client: httpx.AsyncClient) -> Any:
        await _say(client, THREAD, "run-1", "第三章那封信要不要早点拆开？")
        news = await _title(client, THREAD, "run-1")
        listed = (await client.get("/agent/threads")).json()
        thread = (await client.get(f"/agent/threads/{THREAD}")).json()
        managed = (await client.get("/agent/manage/threads", params={"query": "旧账"})).json()
        debug = await _debug_title(client, THREAD, 1)
        return news, listed, thread, managed, debug

    news, listed, thread, managed, debug = _run(scenario, seeded)
    assert (news["title"], news["changed"], news["pending"]) == ("雨夜来信 与旧账", True, False)
    assert news["titleAt"] is not None
    assert [(one["title"], one["titleAt"], one["firstMessage"], one["lastMessage"]) for one in listed] == [
        ("雨夜来信 与旧账", news["titleAt"], "第三章那封信要不要早点拆开？", "第三章那封信要不要早点拆开？")]
    assert (thread["title"], thread["titleAt"]) == ("雨夜来信 与旧账", news["titleAt"])
    assert [one["threadId"] for one in managed] == [THREAD] and managed[0]["title"] == "雨夜来信 与旧账"
    [prompt] = bench.asked
    said = "第三章那封信要不要早点拆开？"
    assert prompt == thread_title.title_prompt(None, said, f"关于「{said[-12:]}」，我想好了。")
    assert prompt.startswith("【现在的标题】\n（还没有标题）\n")
    assert debug is not None
    assert (debug["outcome"], debug["failure"], debug["error"], debug["previousTitle"], debug["newTitle"]) == (
        "changed", None, None, None, "雨夜来信 与旧账")
    assert (debug["instructions"], debug["prompt"], debug["response"]) == (thread_title.INSTRUCTIONS, prompt, _json(False, "「雨夜来信\n与旧账」"))
    assert debug["usage"]["elapsedMs"] >= 0 and debug["usage"]["inputTokens"] is not None


@pytest.mark.parametrize(("second", "title", "changed", "outcome"), [
    pytest.param(_json(True, "完全不同的标题"), "雨夜来信", False, "kept", id="keep"),
    pytest.param(_json(False, "拆信的时机"), "拆信的时机", True, "changed", id="new-title"),
    pytest.param(_json(False, "  \n "), "雨夜来信", False, "kept", id="not-keep-but-empty-is-keep"),
    pytest.param(_json(False, "《雨夜来信》"), "雨夜来信", False, "kept", id="same-after-cleaning-is-keep"),
])
def test_after_the_second_round_the_title_is_kept_or_changed_as_the_ai_says(
    seeded: Path, bench: Bench, second: str, title: str, changed: bool, outcome: str,
) -> None:
    """有标题以后：回「保持」不动（`title` 那一格不看）；「不保持」+ 新标题就换；「不保持」+ 空标题当保持；清理以后和现在一样也算保持。保持的那一次
    `changed` 是 false、`titleAt` 不动——前端只在真的换了时动。"""
    bench.answers = [_json(False, "雨夜来信"), second]

    async def scenario(client: httpx.AsyncClient) -> Any:
        await _say(client, THREAD, "run-1", "第三章那封信要不要早点拆开？")
        first = await _title(client, THREAD, "run-1")
        await _say(client, THREAD, "run-2", "那就放到第五章拆")
        news = await _title(client, THREAD, "run-2")
        return first, news, await _debug_title(client, THREAD, 2)

    first, news, debug = _run(scenario, seeded)
    assert (news["title"], news["changed"], news["pending"]) == (title, changed, False)
    assert (news["titleAt"] == first["titleAt"]) is not changed
    assert bench.asked[1].startswith("【现在的标题】\n雨夜来信\n\n【作者这一轮说的话】\n那就放到第五章拆\n")
    assert debug is not None and (debug["outcome"], debug["previousTitle"], debug["newTitle"]) == (outcome, "雨夜来信", title)


def test_the_first_round_answering_keep_with_a_title_still_gets_it_and_keep_with_nothing_stays_untitled(seeded: Path, bench: Bench) -> None:
    """还没有标题时「保持」也当成要一个新标题（第一轮跑完就要有）：「保持」+ 标题就用它；「保持」+ 空标题照旧没有标题，列表照旧写第一句。"""
    bench.answers = [_json(True, "旧账"), _json(True, "")]

    async def scenario(client: httpx.AsyncClient) -> Any:
        await _say(client, THREAD, "run-1", "第一条对话")
        await _say(client, OTHER, "run-2", "第二条对话")
        return await _title(client, THREAD, "run-1"), await _title(client, OTHER, "run-2")

    titled, untitled = _run(scenario, seeded)
    assert (titled["title"], titled["changed"]) == ("旧账", True)
    assert (untitled["title"], untitled["titleAt"], untitled["changed"]) == (None, None, False)
    assert {one["threadId"]: one["title"] for one in list_thread_summaries(seeded)} == {THREAD: "旧账", OTHER: None}


@pytest.mark.parametrize("how", ["timeout", "error", "bad_format", "not_an_object", "keep_not_bool"])
def test_a_title_request_that_times_out_fails_or_answers_badly_changes_nothing_and_the_round_ends_as_usual(
    seeded: Path, bench: Bench, monkeypatch: pytest.MonkeyPatch, how: str,
) -> None:
    """超时（20 秒，这里调成 0.3 秒）、服务商报错、没按格式回：标题不变、`changed` false、不弹错（这一轮的回包里没有 RUN_ERROR）；调试页那一条照实写
    出了什么错（出错那一句里没有服务商的 key）。"""
    path = user_settings_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps({"version": 3, "profiles": [{
        "id": "fake", "name": "假档案", "baseUrl": "http://fake.invalid/v1", "apiKey": FAKE_KEY, "enabled": True,
        "enabledModels": ["m"], "availableModels": ["m"], "keyless": False}]}), encoding="utf-8")
    monkeypatch.setattr(thread_title, "TIMEOUT_SECONDS", 0.3)
    never = asyncio.Event()

    async def stuck(_prompt: str) -> str:
        await never.wait()
        return _json(False, "不该到这里")

    answers: dict[str, Answer] = {"timeout": stuck, "error": RuntimeError(f"upstream said no, key={FAKE_KEY}"), "bad_format": "标题：雨夜来信",
                   "not_an_object": "[\"雨夜来信\"]", "keep_not_bool": '{"keep": "false", "title": "雨夜来信"}'}
    bad = answers[how]
    bench.answers = [_json(False, "雨夜来信"), bad]

    async def scenario(client: httpx.AsyncClient) -> Any:
        await _say(client, THREAD, "run-1", "第三章那封信")
        await _title(client, THREAD, "run-1")
        await _say(client, THREAD, "run-2", "换个话题")
        news = await _title(client, THREAD, "run-2")
        return news, await _debug_title(client, THREAD, 2)

    news, debug = _run(scenario, seeded)
    assert (news["title"], news["changed"], news["pending"]) == ("雨夜来信", False, False)
    assert debug is not None
    failure = {"timeout": "timeout", "error": "error"}.get(how, "bad_format")
    assert (debug["outcome"], debug["failure"], debug["newTitle"]) == ("failed", failure, "雨夜来信")
    assert debug["error"] == {"timeout": thread_title.TIMED_OUT, "bad_format": thread_title.BAD_FORMAT}.get(failure, debug["error"])
    if how == "error":
        assert "RuntimeError: upstream said no" in debug["error"] and FAKE_KEY not in debug["error"] and KEY_MASK in debug["error"]
        assert FAKE_KEY not in (seeded / "collab.sqlite3").read_bytes().decode("utf-8", "replace")
    assert debug["response"] == (None if failure != "bad_format" else bad)


def test_the_round_ends_without_waiting_for_its_title(seeded: Path, bench: Bench) -> None:
    """起标题那一次挡不住这一轮结束：它卡着的时候，这一轮的回包已经整个回来了（有 RUN_FINISHED、流关了）、「在跑」已经划掉，标题请求才刚发出去；放行以后
    `…/title` 回新标题。"""
    asked, release = asyncio.Event(), asyncio.Event()

    async def slow(_prompt: str) -> str:
        asked.set()
        await release.wait()
        return _json(False, "雨夜来信")

    bench.answers = [slow]

    async def scenario(client: httpx.AsyncClient) -> Any:
        try:
            # 标题还卡着：这一轮要是等它，这里就等不到回包（放行在后面）。
            await asyncio.wait_for(_say(client, THREAD, "run-1", "第三章那封信"), 5)
        except TimeoutError:
            release.set()
            raise AssertionError("这一轮的回包等着标题请求，没有自己结束") from None
        ended = (len(running_rounds(seeded, THREAD)), asked.is_set())
        await _until(asked.is_set, "标题请求发出去")
        waiting = asyncio.create_task(_title(client, THREAD, "run-1"))
        await asyncio.sleep(0.2)
        mid = (waiting.done(), list_thread_summaries(seeded)[0]["title"])
        release.set()
        return ended, mid, await waiting

    ended, mid, news = _run(scenario, seeded)
    # 回包回来的那一刻：在跑的已经划掉；标题请求还没开始（在事件循环的下一拍才起）或者刚起、没回来。
    assert ended[0] == 0
    assert mid == (False, None)
    assert (news["title"], news["changed"]) == ("雨夜来信", True)


# —— 哪些轮不问 ——

def test_stopped_and_failed_rounds_do_not_ask_and_a_later_normal_round_does(seeded: Path, bench: Bench) -> None:
    """停掉的（作者点停止 = 掐断那一次请求）、半路出错的轮不问（没有完整的回答），这条对话照旧没有标题；下一轮正常跑完才问、才有。"""
    bench.answers = [_json(False, "雨夜来信")]

    async def scenario(client: httpx.AsyncClient) -> Any:
        bench.chat_reached, bench.chat_hold = asyncio.Event(), asyncio.Event()
        stopping = _ask(client, THREAD, "run-stop", "第三章那封信")
        await _until(bench.chat_reached.is_set, "第一轮吐到一半")
        stopping.cancel()
        await asyncio.gather(stopping, return_exceptions=True)
        await _until(lambda: not running_rounds(seeded, THREAD), "停掉那一轮收完")
        stopped = await _title(client, THREAD, "run-stop")
        bench.chat_reached = bench.chat_hold = None
        bench.chat_fails = True
        failed_response = await _ask(client, THREAD, "run-fail", "再说一次")
        failed = await _title(client, THREAD, "run-fail")
        asked_before = len(bench.asked)
        bench.chat_fails = False
        await _say(client, THREAD, "run-ok", "好好说一次")
        return stopped, failed_response, failed, asked_before, await _title(client, THREAD, "run-ok")

    stopped, failed_response, failed, asked_before, news = _run(scenario, seeded)
    assert (stopped["title"], stopped["changed"], stopped["pending"]) == (None, False, False)
    assert "RUN_ERROR" in failed_response.text
    assert (failed["title"], failed["changed"]) == (None, False)
    assert asked_before == 0
    assert (news["title"], news["changed"]) == ("雨夜来信", True)
    assert len(bench.asked) == 1 and "好好说一次" in bench.asked[0]


def test_a_round_that_only_redoes_one_card_does_not_ask(seeded: Path, bench: Bench) -> None:
    """「继续抽卡」「使用新版重做」那种只换一张卡的轮（请求里带 `derivedFromItemId`）不问：作者的话没变。"""
    bench.proposes = True
    bench.answers = [_json(False, "记一笔")]

    async def scenario(client: httpx.AsyncClient) -> Any:
        await _say(client, THREAD, "run-1", "记一条笔记")
        first = await _title(client, THREAD, "run-1")
        sets = (await client.get("/change-sets", params={"threadId": THREAD})).json()
        item_id = (await client.get(f"/change-sets/{sets[0]['id']}/items")).json()[0]["id"]
        await _say(client, THREAD, "run-2", "再来一版", derivedFromItemId=item_id)
        return first, await _title(client, THREAD, "run-2")

    first, again = _run(scenario, seeded)
    assert (first["title"], first["changed"]) == ("记一笔", True)
    assert (again["title"], again["changed"], again["pending"]) == ("记一笔", False, False)
    assert len(bench.asked) == 1


# —— 同时 ——

def test_two_threads_answering_at_the_same_time_each_get_their_own_title(seeded: Path, bench: Bench) -> None:
    """两条对话叠着跑：各问各的标题、各存各的。"""
    async def by_thread(prompt: str) -> str:
        return _json(False, "甲的标题" if "【甲】" in prompt else "乙的标题")

    bench.answers = [by_thread, by_thread]

    async def scenario(client: httpx.AsyncClient) -> Any:
        bench.chat_reached, bench.chat_hold = asyncio.Event(), asyncio.Event()
        one = _ask(client, THREAD, "run-a", "【甲】第三章")
        await _until(bench.chat_reached.is_set, "甲吐到一半")
        two = _ask(client, OTHER, "run-b", "【乙】第五章")
        await asyncio.sleep(0.1)
        bench.chat_hold.set()
        await asyncio.gather(one, two)
        return await _title(client, THREAD, "run-a"), await _title(client, OTHER, "run-b")

    a, b = _run(scenario, seeded)
    assert (a["title"], a["changed"], b["title"], b["changed"]) == ("甲的标题", True, "乙的标题", True)
    assert {one["threadId"]: one["title"] for one in list_thread_summaries(seeded)} == {THREAD: "甲的标题", OTHER: "乙的标题"}


def test_rounds_that_end_while_a_title_is_in_flight_only_ask_again_for_the_latest(seeded: Path, bench: Bench) -> None:
    """同一条对话同时只一次在飞：第一轮的标题还没回来，第二、三轮又结束了——等第一次回来以后只拿第三轮再问一次，第二轮跳过（调试页第二轮没有那一段）。
    等第二轮的那一个等到管它的那一次（第三轮那一次）问完才回；同一次换标题，第二、三轮问到的 `titleAt` 一样。"""
    asked, release = asyncio.Event(), asyncio.Event()

    async def slow(_prompt: str) -> str:
        asked.set()
        await release.wait()
        return _json(False, "第一版标题")

    bench.answers = [slow, _json(False, "第三轮的标题")]

    async def scenario(client: httpx.AsyncClient) -> Any:
        await _say(client, THREAD, "run-1", "第一轮")
        await _until(asked.is_set, "第一轮的标题请求发出去")
        await _say(client, THREAD, "run-2", "第二轮")
        await _say(client, THREAD, "run-3", "第三轮")
        waits = [asyncio.create_task(_title(client, THREAD, run)) for run in ("run-1", "run-2", "run-3")]
        await asyncio.sleep(0.2)
        held = [one.done() for one in waits]
        release.set()
        return held, await asyncio.gather(*waits), await _debug_title(client, THREAD, 2)

    held, (one, two, three), skipped = _run(scenario, seeded)
    assert held == [False, False, False]
    assert len(bench.asked) == 2
    assert "第一轮" in bench.asked[0] and "【作者这一轮说的话】\n第三轮\n" in bench.asked[1]
    assert bench.asked[1].startswith("【现在的标题】\n第一版标题\n")
    assert (one["changed"], two["title"], two["changed"], three["title"], three["changed"]) == (True, "第三轮的标题", True, "第三轮的标题", True)
    assert two["titleAt"] == three["titleAt"]
    assert skipped is None
    assert _rows(seeded) == [("第一轮", "changed"), ("第三轮", "changed")]


def test_asking_for_a_run_this_process_never_saw_answers_at_once(seeded: Path, bench: Bench) -> None:
    """进程重启过、不认得的 runId：马上回现在的标题，`changed` false、`pending` false。没有协作库 404。"""
    async def scenario(client: httpx.AsyncClient) -> Any:
        missing = await client.get(f"/agent/threads/{THREAD}/runs/nope/title")
        await _say(client, THREAD, "run-1", "第一轮")
        await _title(client, THREAD, "run-1")
        started = time.monotonic()
        news = await _title(client, THREAD, "never-sent")
        return missing.status_code, news, time.monotonic() - started

    missing, news, took = _run(scenario, seeded)
    assert missing == 404
    assert (news["changed"], news["pending"]) == (False, False)
    assert took < 2


def test_the_title_route_through_the_test_client_has_the_declared_shape(seeded: Path, bench: Bench) -> None:
    """同一个接口走 starlette `TestClient`（整套 pytest 收尾的「运行时响应覆盖闸」只认它打的请求，回包逐格比 OpenAPI 里登记的 `AgentRunTitle`）：一轮正常结束
    以后问 `…/title`，回这一轮之后的标题。`with` 着用同一个事件循环：起标题那一次在这个循环上跑，`…/title` 等到它问完。"""
    bench.answers = [_json(False, "雨夜来信")]
    body = {"threadId": THREAD, "runId": "run-1", "messages": [{"id": "m-1", "role": "user", "content": "第三章那封信"}],
            "tools": [], "context": [], "forwardedProps": {"contextText": ""}}
    headers = {"x-agent-thread-id": THREAD, "x-agent-focus": json.dumps(FOCUS), "content-type": "application/json"}
    with TestClient(create_app(seeded)) as client:
        chat = client.post("/agent/chat", headers=headers, json=body)
        assert chat.status_code == 200 and "RUN_FINISHED" in chat.text, chat.text[-1500:]
        news = client.get(f"/agent/threads/{THREAD}/runs/run-1/title")
    assert news.status_code == 200, news.text
    found = news.json()
    assert isinstance(found.pop("titleAt"), str)
    assert found == {"threadId": THREAD, "runId": "run-1", "title": "雨夜来信", "changed": True, "pending": False}


@pytest.mark.parametrize("refused", [False, True], ids=["accepted", "provider-refuses-the-effort"])
def test_the_title_request_asks_with_the_lightest_effort_whatever_the_round_used(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, refused: bool,
) -> None:
    """起标题那一次固定最浅的思考深度（CONTROL 11-18 定，同人设改写）：这一轮作者选的是 xhigh，对话那几次照发 xhigh，标题那一次发 low；模型照旧是这一轮
    那一个。服务商点名不认 `reasoning_effort`：照 `EffortRetryModel` 那一套去掉这一格重发，标题照样换上，调试页记的是真发出去的那一档（没发是 null）。
    走真的 `EffortRetryModel`（OpenAI 兼容协议），服务商是 httpx 的 MockTransport，按请求带不带 tools 分对话那几次 / 起标题那一次。"""
    import httpx2
    from openai import AsyncOpenAI
    from pydantic_ai.providers.openai import OpenAIProvider

    monkeypatch.setattr(settings_module, "_EFFORT_CEILING", {})
    seen: list[tuple[str, str | None]] = []

    def reply(request: httpx2.Request) -> httpx2.Response:
        body = json.loads(request.content)
        if "tools" in body:
            seen.append(("chat", body.get("reasoning_effort")))
            chunks = [{"id": "c", "object": "chat.completion.chunk", "created": 0, "model": "m",
                       "choices": [{"index": 0, "delta": {"role": "assistant", "content": "好的。"}, "finish_reason": None}]},
                      {"id": "c", "object": "chat.completion.chunk", "created": 0, "model": "m",
                       "choices": [{"index": 0, "delta": {}, "finish_reason": "stop"}]}]
            return httpx2.Response(200, headers={"content-type": "text/event-stream"},
                                  content="".join(f"data: {json.dumps(one)}\n\n" for one in chunks) + "data: [DONE]\n\n")
        seen.append(("title", body.get("reasoning_effort")))
        if refused and "reasoning_effort" in body:
            return httpx2.Response(400, json={"error": {"message": "Unsupported parameter: reasoning_effort", "type": "invalid_request_error"}})
        return httpx2.Response(200, json={"id": "t", "object": "chat.completion", "created": 0, "model": "m", "choices": [
            {"index": 0, "finish_reason": "stop", "message": {"role": "assistant", "content": _json(False, "雨夜来信")}}],
            "usage": {"prompt_tokens": 3, "completion_tokens": 2, "total_tokens": 5}})

    def model(choice: Any = None) -> Any:
        client = AsyncOpenAI(base_url="http://fake.invalid/v1", api_key="sk-test",
                             http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(reply)))
        return settings_module.EffortRetryModel("m", provider=OpenAIProvider(openai_client=client))

    monkeypatch.setattr(agent_module, "configured_model", model)

    async def scenario(client: httpx.AsyncClient) -> Any:
        await _say(client, THREAD, "run-1", "第三章那封信", agentChoice={"model": None, "reasoningEffort": "xhigh"})
        return await _title(client, THREAD, "run-1"), await _debug_title(client, THREAD, 1)

    news, debug = _run(scenario, seeded)
    assert seen[0] == ("chat", "xhigh")
    titles = [effort for side, effort in seen if side == "title"]
    assert titles == (["low", None] if refused else ["low"])
    assert (news["title"], news["changed"]) == ("雨夜来信", True)
    assert debug is not None and debug["usage"]["reasoningEffort"] == (None if refused else "low")


# —— 老书 ——

def test_an_old_book_without_the_title_columns_opens_and_lists_with_no_title(seeded: Path) -> None:
    """只加列、照现有迁移规矩：协作库里的 thread 表还没有 `title` / `title_at` 那两列的老书，打开就补上，原有的对话都没有标题，一个字不丢。"""
    path = seeded / "collab.sqlite3"
    with sqlite3.connect(path) as conn:
        conn.executescript("""
            CREATE TABLE thread (id TEXT PRIMARY KEY, focus_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
                                 opening_text TEXT, status TEXT NOT NULL DEFAULT 'shown', status_at TEXT);
            CREATE TABLE round (id TEXT PRIMARY KEY, thread_id TEXT NOT NULL REFERENCES thread(id), created_at TEXT NOT NULL,
                                user_message TEXT NOT NULL, messages_json TEXT NOT NULL, focus_json TEXT NOT NULL, deleted_at TEXT);
            INSERT INTO thread VALUES ('old', '{"kind": "chapter", "id": "c3"}', '2026-11-01T00:00:00+00:00', '2026-11-01T00:00:00+00:00', NULL, 'shown', NULL);
            INSERT INTO round VALUES ('r1', 'old', '2026-11-01T00:00:00+00:00', '老对话的第一句', '[]', '{}', NULL);
        """)
    conn.close()
    [listed] = list_thread_summaries(seeded)
    assert (listed["threadId"], listed["firstMessage"], listed["lastMessage"], listed["title"], listed["titleAt"]) == (
        "old", "老对话的第一句", "老对话的第一句", None, None)
    with sqlite3.connect(path) as conn:
        columns = {row[1] for row in conn.execute("PRAGMA table_info(thread)")}
    conn.close()
    assert {"title", "title_at"} <= columns


# —— 纯函数 ——

@pytest.mark.parametrize(("raw", "cleaned"), [
    ("  雨夜来信  ", "雨夜来信"),
    ("「雨夜来信」", "雨夜来信"),
    ("“《雨夜来信》”", "雨夜来信"),
    ('"雨夜来信"', "雨夜来信"),
    ("《甲》和《乙》", "《甲》和《乙》"),
    ("「甲」与「乙」", "「甲」与「乙」"),
    ("第一行\n\n  第二行", "第一行 第二行"),
    ("一二三四五六七八九十一二三四五六七八九十一二三四五六", "一二三四五六七八九十一二三四五六七八九十一二三四"),
    ("「" + "字" * 30 + "」", "字" * 24),
    ("", ""),
])
def test_clean_title(raw: str, cleaned: str) -> None:
    assert thread_title.clean_title(raw) == cleaned


@pytest.mark.parametrize(("text", "parsed"), [
    ('{"keep": true, "title": ""}', (True, "")),
    ('{"keep": false, "title": "新标题"}', (False, "新标题")),
    ('```json\n{"keep": false, "title": "新标题"}\n```', (False, "新标题")),
    ('好的：{"keep": false, "title": "新标题"}', (False, "新标题")),
    ('{"keep": true}', (True, "")),
    ('{"keep": false, "title": null}', (False, "")),
    ('{"keep": "true", "title": ""}', None),
    ('{"keep": 1, "title": ""}', None),
    ('{"keep": false, "title": 3}', None),
    ("保持", None),
    ("[true, \"\"]", None),
])
def test_parse_answer(text: str, parsed: tuple[bool, str] | None) -> None:
    assert thread_title.parse_answer(text) == parsed


@pytest.mark.parametrize(("current", "answer", "decided"), [
    (None, (False, "新"), ("changed", "新")),
    (None, (True, "新"), ("changed", "新")),
    (None, (True, ""), ("kept", None)),
    (None, (False, " "), ("kept", None)),
    ("旧", (True, "新"), ("kept", "旧")),
    ("旧", (False, "新"), ("changed", "新")),
    ("旧", (False, ""), ("kept", "旧")),
    ("旧", (False, "「旧」"), ("kept", "旧")),
    ("旧", None, ("failed", "旧")),
])
def test_decide(current: str | None, answer: tuple[bool, str] | None, decided: tuple[str, str | None]) -> None:
    assert thread_title.decide(current, answer) == decided


def test_the_prompt_carries_only_the_title_the_words_and_a_clipped_reply() -> None:
    """发出去的只有现在的标题 + 作者这一轮的话 + AI 这一轮的回答（截短：作者的话留头 400、尾 100 字，回答留头 900、尾 300 字，中间写省略了多少字）。"""
    said = "问" * 450 + "尾" * 100
    reply = "答" * 1000 + "末" * 300
    prompt = thread_title.title_prompt("旧", said, reply)
    assert prompt.startswith("【现在的标题】\n旧\n\n【作者这一轮说的话】\n" + "问" * 400 + "\n……（中间省略 50 字）……\n")
    assert "尾" * 100 + "\n\n【AI 这一轮的回答】\n" + "答" * 900 + "\n……（中间省略 100 字）……\n" + "末" * 300 == prompt[prompt.index("尾"):]
    assert thread_title.title_prompt(None, "短", "") == "【现在的标题】\n（还没有标题）\n\n【作者这一轮说的话】\n短\n\n【AI 这一轮的回答】\n（这一轮没有文字回答）"
