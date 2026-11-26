"""两条对话同时回答（单子 order-dual-run 的 be 那一节；作者 11-16：「同一时间只有一条对话在回答：不可以。」）——后端那一半。

后端「在跑的轮」本来就按（书，对话）记（`collab.running_rounds`），`POST /agent/chat` 开跑前只等**同一条对话**的上一轮（`agent._settle_previous_rounds`）。
这里验两条对话**真同时跑**（盘点见 `worker-out/dualrun-be/audit.md`）：

- 两轮叠着跑都跑完，各自的消息、工具调用、提议落在各自的对话里；叠着的那一段 `running_rounds` 两边各一；
- 任一边停掉（作者点停止 = 掐断那一次请求），另一边照常答完；
- 两条都在「允许修改 · 连贯」下往同一章写：两个正文模型叠着写，各记各的提议、各收各的交接单，书一个字不动（提议要采纳才进书）；
- 另一条对话的改动写进了书（作者在卡上点了「应用」）以后，这一条照旧稿提的「替换第 N 段」退回、给现在的全文（`SeenParagraphs`），照退回重提才记，
  书里一个字不丢、不串；
- 两条对话同时采纳删同一个节拍：按书的采纳锁（`adopt.book_lock`）一条一条来，后到的那一条回「没采纳」，书只删一次；锁只管写书那一下——一条对话卡在
  写书里，另一条照常读、提议、答完（不是整本一次一轮）。

走真 app、真中间件、真 `agent.dispatch`：同一个事件循环里 `httpx.AsyncClient` + ASGITransport 起几个请求。模型是按对话分稿子的 `FunctionModel`
（作者那句话带「【A】」「【B】」，照它认是哪条对话的；正文模型那一次没有工具，同一份稿子里的 `prose`），吐到一半停在 `asyncio.Event` 上等放行——
靠它把两轮叠在一起，不靠 sleep 碰运气。断言都在循环里、请求都回来以后做（规矩「asyncio.run 收尾会替产品关连接」），读回来走真接口。
"""
from __future__ import annotations

import asyncio
import json
import threading
import time
from collections.abc import AsyncIterator, Callable, Coroutine, Mapping, Sequence
from contextlib import suppress
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any, TypeVar

import httpx
import pytest
from pydantic_ai.messages import ModelMessage, ModelRequest, ToolReturnPart, UserPromptPart
from pydantic_ai.models.function import AgentInfo, DeltaToolCall, FunctionModel

import backend.agent as agent_module
from backend import adopt, agent_tools
from backend.agent_tools import PARAGRAPH_TEXTS
from backend.app import create_app
from backend.collab import running_rounds
from backend.storage import load_work

from .conftest import page_key_headers

A = "dual~A00000000000000000000001"
B = "dual~B00000000000000000000002"
FOCUS = {"kind": "chapter", "id": "c3"}
T = TypeVar("T")

Step = Callable[[list[ModelMessage]], AsyncIterator[Any]]


# —— 稿子 ——

def _who(messages: Sequence[ModelMessage]) -> str:
    """这一次请求是哪条对话的：作者那句话（正文模型那一次是交接包里的作者原话）里带的「【A】」/「【B】」。"""
    for message in messages:
        if isinstance(message, ModelRequest):
            for part in message.parts:
                if isinstance(part, UserPromptPart) and isinstance(part.content, str):
                    for name in ("A", "B"):
                        if f"【{name}】" in part.content:
                            return name
    raise AssertionError("认不出是哪条对话的请求")


def _last_return(messages: Sequence[ModelMessage]) -> Any:
    for message in reversed(messages):
        if isinstance(message, ModelRequest):
            for part in message.parts:
                if isinstance(part, ToolReturnPart):
                    return part.content
    return None


@dataclass
class Script:
    """一条对话的稿子：对话模型第 i 次被问出 `steps[i]`（用完了说一句收尾）；正文模型那一次出 `prose`（吐完第一块停在 `prose_hold` 上）。"""

    steps: list[Step]
    prose: list[str] = field(default_factory=list)
    prose_reached: asyncio.Event | None = None
    prose_hold: asyncio.Event | None = None
    asked: int = 0
    seen: list[Any] = field(default_factory=list)


def _model(scripts: Mapping[str, Script]) -> FunctionModel:
    """一轮一个（同 `configured_model` 每一轮现建一个）。"""

    async def stream(messages: list[ModelMessage], info: AgentInfo) -> AsyncIterator[Any]:
        who = _who(messages)
        script = scripts[who]
        if not info.function_tools:
            # 正文模型那一次（`writer.stream_prose`：没选正文模型就用这一轮的对话模型，不带工具）。
            for index, piece in enumerate(script.prose):
                yield piece
                if index == 0:
                    if script.prose_reached is not None:
                        script.prose_reached.set()
                    if script.prose_hold is not None:
                        await script.prose_hold.wait()
            return
        at = script.asked
        script.asked += 1
        script.seen.append(_last_return(messages))
        if at >= len(script.steps):
            yield f"{who} 好了。"
            return
        async for chunk in script.steps[at](messages):
            yield chunk

    return FunctionModel(stream_function=stream)


def _call(call_id: str, name: str, **args: Any) -> Step:
    async def step(_messages: list[ModelMessage]) -> AsyncIterator[Any]:
        yield {0: DeltaToolCall(name=name, json_args=json.dumps(args, ensure_ascii=False), tool_call_id=call_id)}
    return step


def _say(*chunks: str, reached: asyncio.Event | None = None, hold: asyncio.Event | None = None) -> Step:
    """一句话分几块吐：吐完第一块报 `reached`，等 `hold` 放行再吐后面的。"""
    async def step(_messages: list[ModelMessage]) -> AsyncIterator[Any]:
        for index, chunk in enumerate(chunks):
            yield chunk
            if index == 0:
                if reached is not None:
                    reached.set()
                if hold is not None:
                    await hold.wait()
    return step


def _after(gate: asyncio.Event, step: Step, reached: asyncio.Event | None = None) -> Step:
    """开口之前先报 `reached`、等 `gate`（模型慢，第一个字迟迟不来）。"""
    async def wrapped(messages: list[ModelMessage]) -> AsyncIterator[Any]:
        if reached is not None:
            reached.set()
        await gate.wait()
        async for chunk in step(messages):
            yield chunk
    return wrapped


# —— 请求 ——

def _run(scenario: Callable[[httpx.AsyncClient], Coroutine[Any, Any, T]], package: Path) -> T:
    """真 app（真中间件）挂在 ASGITransport 上，整段在一个事件循环里跑完。"""
    app = create_app(package)

    async def main() -> T:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver", timeout=30, headers=page_key_headers()) as client:
            return await scenario(client)

    return asyncio.run(main())


def _ask(client: httpx.AsyncClient, thread: str, run_id: str, said: str) -> asyncio.Task[httpx.Response]:
    body = {"threadId": thread, "runId": run_id, "messages": [{"id": f"m-{run_id}", "role": "user", "content": said}],
            "tools": [], "context": [], "forwardedProps": {"contextText": ""}}
    headers = {"x-agent-thread-id": thread, "x-agent-focus": json.dumps(FOCUS), "content-type": "application/json"}
    return asyncio.create_task(client.post("/agent/chat", headers=headers, json=body))


async def _until(check: Callable[[], bool], what: str, timeout: float = 10.0) -> None:
    deadline = time.monotonic() + timeout
    while not check():
        assert time.monotonic() < deadline, f"等了 {timeout:g} 秒还没等到：{what}"
        await asyncio.sleep(0.01)


def _running(package: Path) -> tuple[int, int]:
    return len(running_rounds(package, A)), len(running_rounds(package, B))


async def _thread(client: httpx.AsyncClient, thread: str) -> dict[str, Any]:
    response = await client.get(f"/agent/threads/{thread}")
    assert response.status_code == 200, response.text
    found: dict[str, Any] = response.json()
    return found


async def _items(client: httpx.AsyncClient, thread: str) -> list[dict[str, Any]]:
    """这条对话的提议（`GET /change-sets?threadId=` 再 `GET /change-sets/{id}/items`，协作栏读的那两条）。"""
    sets = (await client.get("/change-sets", params={"threadId": thread})).json()
    found: list[dict[str, Any]] = []
    for one in sets:
        found.extend((await client.get(f"/change-sets/{one['id']}/items")).json())
    return found


def _finished(response: httpx.Response) -> None:
    assert response.status_code == 200, response.text
    assert "RUN_FINISHED" in response.text and "RUN_ERROR" not in response.text, response.text[-1500:]


def _note(call_id: str, who: str) -> Step:
    return _call(call_id, "propose_note", action="add", body=f"{who} 的笔记\n{who} 这条对话记的", rationale=f"{who} 记一笔")


# —— 两轮叠着跑 ——

def test_two_threads_answer_at_the_same_time_and_each_keeps_its_own_round(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """A 吐到一半停着，B 开一轮：B 不等 A（不撞 `_settle_previous_rounds` 那 10 秒），也吐到一半停着——这时两边各一轮在跑；B 先答完、A 还在跑；
    A 再答完。两边的话、工具调用、提议各在各的对话里，一个字不串。"""

    async def scenario(client: httpx.AsyncClient) -> dict[str, Any]:
        a_mid, a_go, b_mid, b_go = asyncio.Event(), asyncio.Event(), asyncio.Event(), asyncio.Event()
        scripts = {
            "A": Script([_note("a-note", "A"), _say("A 说第一句。", "A 说第二句。", reached=a_mid, hold=a_go)]),
            "B": Script([_note("b-note", "B"), _say("B 说第一句。", "B 说第二句。", reached=b_mid, hold=b_go)]),
        }
        monkeypatch.setattr(agent_module, "configured_model", lambda *_: _model(scripts))
        a = _ask(client, A, "run-a", "【A】记一条笔记")
        await _until(a_mid.is_set, "A 吐到一半")
        only_a = _running(seeded)
        started = time.monotonic()
        b = _ask(client, B, "run-b", "【B】也记一条")
        await _until(b_mid.is_set, "B 吐到一半（A 还停在一半）")
        b_waited = time.monotonic() - started
        both = (running_rounds(seeded, A), running_rounds(seeded, B))
        b_go.set()
        b_answer = await asyncio.wait_for(b, 20)
        a_still = (a.done(), _running(seeded))
        a_go.set()
        a_answer = await asyncio.wait_for(a, 20)
        return {"only_a": only_a, "b_waited": b_waited, "both": both, "a_still": a_still, "a": a_answer, "b": b_answer,
                "after": _running(seeded), "threads": {one: await _thread(client, one) for one in (A, B)},
                "items": {one: await _items(client, one) for one in (A, B)},
                "sets": {one: (await client.get("/change-sets", params={"threadId": one})).json() for one in (A, B)}}

    out = _run(scenario, seeded)
    assert out["only_a"] == (1, 0)
    assert out["b_waited"] < 5, "B 等了 A（`_settle_previous_rounds` 只该等同一条对话）"
    a_rounds, b_rounds = out["both"]
    assert len(a_rounds) == 1 and len(b_rounds) == 1 and a_rounds != b_rounds, out["both"]
    # 变异点：B 答完时把 A 那一轮也划掉了（按书、不按对话记），这里是 (False, (0, 0))。
    assert out["a_still"] == (False, (1, 0))
    assert out["after"] == (0, 0)
    for who, thread, answer, other in (("A", A, out["a"], "B"), ("B", B, out["b"], "A")):
        _finished(answer)
        assert f"{who} 说第一句。" in answer.text and f"{other} 说" not in answer.text
        [round_] = out["threads"][thread]["rounds"]
        assert round_["userMessage"] == ("【A】记一条笔记" if who == "A" else "【B】也记一条")
        assert round_["ended"] is None
        assert f"{who} 说第一句。{who} 说第二句。" in round_["assistantText"] and f"{other} 说" not in round_["assistantText"]
        assert [(one["name"], one["args"]["body"]) for one in round_["toolCalls"]] == [("propose_note", f"{who} 的笔记\n{who} 这条对话记的")]
        assert [one["payload"]["body"] for one in out["items"][thread]] == [f"{who} 的笔记\n{who} 这条对话记的"]
        assert [one["roundId"] for one in out["sets"][thread]] == [round_["id"]]


@pytest.mark.parametrize("stopped", ["A", "B"])
def test_stopping_one_thread_leaves_the_other_answering(seeded: Path, monkeypatch: pytest.MonkeyPatch, stopped: str) -> None:
    """两边都吐到一半，作者在其中一边点了停止（掐断那一次请求）：那一边收尾、存成「已停止」；另一边照旧在跑，放行后照常答完。先开的、后开的各停一次。"""
    kept = "B" if stopped == "A" else "A"

    async def scenario(client: httpx.AsyncClient) -> dict[str, Any]:
        mid = {"A": asyncio.Event(), "B": asyncio.Event()}
        go = {"A": asyncio.Event(), "B": asyncio.Event()}
        scripts = {who: Script([_note(f"{who.lower()}-note", who), _say(f"{who} 说第一句。", f"{who} 说第二句。", reached=mid[who], hold=go[who])])
                   for who in ("A", "B")}
        monkeypatch.setattr(agent_module, "configured_model", lambda *_: _model(scripts))
        tasks = {"A": _ask(client, A, "run-a", "【A】记一条笔记")}
        await _until(mid["A"].is_set, "A 吐到一半")
        tasks["B"] = _ask(client, B, "run-b", "【B】也记一条")
        await _until(mid["B"].is_set, "B 吐到一半")
        tasks[stopped].cancel()
        with suppress(asyncio.CancelledError):
            await tasks[stopped]
        ids = {"A": A, "B": B}
        await _until(lambda: not running_rounds(seeded, ids[stopped]), "停掉的那一轮收尾")
        kept_running = (tasks[kept].done(), len(running_rounds(seeded, ids[kept])))
        go[kept].set()
        answer = await asyncio.wait_for(tasks[kept], 20)
        return {"kept_running": kept_running, "answer": answer, "after": _running(seeded),
                "threads": {who: await _thread(client, ids[who]) for who in ("A", "B")},
                "items": {who: await _items(client, ids[who]) for who in ("A", "B")}}

    out = _run(scenario, seeded)
    # 变异点：停一边时把这本书在跑的轮都划掉 / 取消掉，这里是 (True, 0) 或 (False, 0)。
    assert out["kept_running"] == (False, 1)
    _finished(out["answer"])
    assert f"{kept} 说第一句。" in out["answer"].text and f"{kept} 说第二句。" in out["answer"].text
    assert out["after"] == (0, 0)
    [stopped_round] = out["threads"][stopped]["rounds"]
    [kept_round] = out["threads"][kept]["rounds"]
    assert stopped_round["ended"] == "stopped"
    assert stopped_round["assistantText"] == f"{stopped} 说第一句。"
    assert kept_round["ended"] is None
    assert kept_round["assistantText"] == f"{kept} 说第一句。{kept} 说第二句。"
    for who, round_ in ((stopped, stopped_round), (kept, kept_round)):
        assert [one["name"] for one in round_["toolCalls"]] == ["propose_note"]
        assert [one["payload"]["body"] for one in out["items"][who]] == [f"{who} 的笔记\n{who} 这条对话记的"]


# —— 允许修改 · 连贯：两条对话往同一章写 ——

def _paragraphs(package: Path, chapter_id: str = "c3") -> list[str]:
    """这一章的段（空行不算段，同 read_chapter 的段号）。样书第三章段与段之间隔一个空行。"""
    chapter = next(one for one in load_work(package)["chapters"] if one["id"] == chapter_id)
    return [one for one in str(chapter["text"]).split("\n") if one.strip()]


def _handoff_args(head: str) -> dict[str, Any]:
    return {
        "action": "insert_after", "chapter_id": "c3", "after_paragraph": 6, "head": head,
        "goal": "沈砚出门巡夜，收在他看见石碑后的人影。", "viewpoint": "沈砚", "characters": ["沈砚"], "length": 1200,
        "notes": {"approach": "先写雨夜出门，再写巷口，收在人影上。", "details": ["巡夜司的灯笼是白纸的"], "open_questions": []},
        "rationale": "接着第六段写巡夜。",
    }


def test_two_threads_in_continuous_mode_write_prose_into_one_chapter_at_once(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """书设成「允许修改 · 连贯」，A、B 各起草一张「接在第 6 段后」的交接单、起草了就写（`_write_on_draft`）。A 的正文模型写到一半停着，B 的正文模型
    整段写完、记成提议；A 再写完、记成提议。两张交接单各连着自己那一条，两条提议各在各的对话里、正文各是各的，一个字不串；书一个字没动（提议要采纳才进书）。"""
    before = _paragraphs(seeded)
    prose = {"A": ["A 写的第一句，雨还没停。", "A 写的第二句，沈砚提灯出门。"], "B": ["B 写的第一句，巷口没有人。", "B 写的第二句，石碑后有影子。"]}

    async def scenario(client: httpx.AsyncClient) -> dict[str, Any]:
        assert (await client.put("/ai-mode", json={"mode": "continuous"})).status_code == 200
        a_writing, a_go = asyncio.Event(), asyncio.Event()
        scripts = {
            "A": Script([_call("a-read", "read_chapter", chapter_id="c3"), _call("a-draft", "draft_handoff", **_handoff_args(before[5][:12]))],
                        prose=prose["A"], prose_reached=a_writing, prose_hold=a_go),
            "B": Script([_call("b-read", "read_chapter", chapter_id="c3"), _call("b-draft", "draft_handoff", **_handoff_args(before[5][:12]))],
                        prose=prose["B"]),
        }
        monkeypatch.setattr(agent_module, "configured_model", lambda *_: _model(scripts))
        a = _ask(client, A, "run-a", "【A】接着第六段写")
        await _until(a_writing.is_set, "A 的正文模型写到一半")
        b = _ask(client, B, "run-b", "【B】也接着第六段写")
        b_answer = await asyncio.wait_for(b, 20)
        a_still = (a.done(), _running(seeded))
        a_go.set()
        a_answer = await asyncio.wait_for(a, 20)
        handoffs = {who: (await client.get(f"/agent/threads/{thread}/handoffs")).json() for who, thread in (("A", A), ("B", B))}
        return {"a": a_answer, "b": b_answer, "a_still": a_still, "handoffs": handoffs,
                "threads": {"A": await _thread(client, A), "B": await _thread(client, B)},
                "items": {"A": await _items(client, A), "B": await _items(client, B)}}

    out = _run(scenario, seeded)
    _finished(out["a"])
    _finished(out["b"])
    assert out["a_still"] == (False, (1, 0)), "B 写完、记完时 A 应该还在写"
    for who in ("A", "B"):
        [round_] = out["threads"][who]["rounds"]
        assert round_["mode"] == "continuous"
        assert [one["name"] for one in round_["toolCalls"]] == ["read_chapter", "draft_handoff", "write_prose"]
        [item] = out["items"][who]
        assert item["kind"] == "text.insert" or item["kind"].startswith("text."), item["kind"]
        # 接在第 6 段后面、c3 段间空一行：记下的那一份头上一个换行，落进书里第 6 段和它之间正好一个空行（AINOBLANK，作者 11-19「看这一章原来的样子」）。
        assert item["payload"]["text"] == "\n" + "".join(prose[who]), item["payload"]
        [sheet] = out["handoffs"][who]
        assert (sheet["status"], sheet["approvedBy"], sheet["proposalItemId"]) == ("written", "continuous", item["id"])
    # 书一个字没动：两段正文都还在提议里。
    assert _paragraphs(seeded) == before


def test_a_rewrite_after_the_other_thread_changed_the_paragraph_is_sent_back_and_lands_on_the_new_text(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A、B 都读了第三章；A 提了「替换第 3 段」（段尾补一句、开头不动——最险的那一种：只核开头的话 B 照旧稿改写的就记进去了，采纳时盖掉 A 补的那句）、
    作者在卡上点了「应用」（前端那一笔 `PUT /chapters/c3/text`）。这时 B 还在跑、照它读到的旧稿提「替换第 3 段」→ 退回、给第 3 段现在的全文（带着 A 补的
    那一句），没记；B 照退回重提 → 记进去，原文那一格是 A 写进去的那一段。书是原样加 A 那一句，B 的还在提议里。"""
    before = _paragraphs(seeded)
    a_text, b_text = before[2] + "A 补的一句，雨声压着檐角。", "B 改写的第三段，灯影晃了一晃。"

    def replace_3(call_id: str, head: str, text: str) -> Step:
        return _call(call_id, "propose_text_change", chapter_id="c3", action="replace_range", from_paragraph=3, to_paragraph=3,
                     head=head[:12], new_text=text, rationale="改紧凑")

    async def scenario(client: httpx.AsyncClient) -> dict[str, Any]:
        b_read, b_go = asyncio.Event(), asyncio.Event()
        scripts = {
            "A": Script([_call("a-read", "read_chapter", chapter_id="c3"), replace_3("a-3", before[2], a_text), _say("A 改好了第三段。")]),
            "B": Script([_call("b-read", "read_chapter", chapter_id="c3"), _after(b_go, replace_3("b-3", before[2], b_text), reached=b_read),
                         replace_3("b-3-again", a_text, b_text), _say("B 照现在的第三段改了。")]),
        }
        monkeypatch.setattr(agent_module, "configured_model", lambda *_: _model(scripts))
        b = _ask(client, B, "run-b", "【B】改一下第三段")
        await _until(b_read.is_set, "B 读完第三章、正要提")
        a_answer = await asyncio.wait_for(_ask(client, A, "run-a", "【A】改一下第三段"), 20)
        [a_item] = await _items(client, A)
        applied = await client.put("/chapters/c3/text", json={"text": "\n\n".join([*before[:2], a_text, *before[3:]])})
        marked = await client.patch(f"/change-items/{a_item['id']}/status", json={"status": "adopted"})
        b_go.set()
        b_answer = await asyncio.wait_for(b, 20)
        return {"a": a_answer, "b": b_answer, "applied": applied.status_code, "marked": marked.status_code, "a_item": a_item,
                "b_items": await _items(client, B), "b_seen": scripts["B"].seen, "a_after": await _items(client, A)}

    out = _run(scenario, seeded)
    _finished(out["a"])
    _finished(out["b"])
    assert (out["applied"], out["marked"]) == (200, 200)
    assert out["a_item"]["target"][PARAGRAPH_TEXTS] == [before[2]]
    # B 照旧稿提的那一次：退回，给的是第 3 段现在的全文（A 写进去的），一个字没记。
    refused = out["b_seen"][2]
    assert refused["error"] == "invalid_target", refused
    assert "在你读过之后改过了" in refused["message"] and f"[3] {a_text}" in refused["message"], refused["message"]
    # 改的不是作者是别的对话（`agent_tools.STALE_SPAN` 括号里那半句）：别让模型跟作者说「你刚改了这一段」。
    assert "或者别的对话里的提议写进了作品" in refused["message"], refused["message"]
    # 照退回重提：记进 B 这条对话，原文那一格是现在的（A 那一句）。
    [b_item] = out["b_items"]
    assert b_item["payload"]["text"] == b_text and b_item["target"][PARAGRAPH_TEXTS] == [a_text]
    assert b_item["status"] == "pending"
    assert [one["id"] for one in out["a_after"]] == [out["a_item"]["id"]]
    # 书：原样加 A 那一句，一个字不丢、不串。
    assert _paragraphs(seeded) == [*before[:2], a_text, *before[3:]]


# —— 写书那一下：按书的采纳锁 ——

def _beat_removal(package: Path, thread: str) -> str:
    """这条对话里一条待处理的「删节拍 b5」（用产品的提议函数记，同 `test_auto_stop._proposals`）。"""
    proposed = agent_tools.propose_beat_remove(str(package), thread, f"setup-{thread}-{time.monotonic_ns()}", "b5", "不要这一拍")
    assert "error" not in proposed, proposed
    return str(proposed["item"]["id"])


def _beats(package: Path) -> list[str]:
    return [beat["id"] for chapter in load_work(package)["chapters"] for beat in chapter["beats"]]


def _decided(response_text: str) -> list[tuple[str, str]]:
    """回包里 `decide_proposals` 那一次的结果（工具回包那一条事件）：[(outcome, message)]。"""
    for line in response_text.splitlines():
        if not line.startswith("data: "):
            continue
        event = json.loads(line[len("data: "):])
        if event.get("type") == "TOOL_CALL_RESULT":
            content = json.loads(event["content"]) if isinstance(event.get("content"), str) else event.get("content")
            if isinstance(content, dict) and "results" in content:
                return [(one["outcome"], one["message"]) for one in content["results"]]
    raise AssertionError("回包里没有 decide_proposals 的结果")


def test_one_thread_held_inside_a_book_write_does_not_hold_up_the_other_and_the_late_removal_of_the_same_beat_is_refused(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """A、B 各有一条待处理的「删节拍 b5」。A 那一轮采纳，写书那一下卡住（还拿着这本书的采纳锁）：

    - B 照常开一轮读章、记提议、答完——锁只管写书，不是整本一次一轮；
    - B 再开一轮采纳它那一条：进了采纳那一趟、排在锁后面；A 放行写完，B 拿到锁，节拍已经不在了，回「没采纳」，书不动第二次。"""
    a_item, b_item = _beat_removal(seeded, A), _beat_removal(seeded, B)
    entered, release = threading.Event(), threading.Event()
    real = adopt.ADOPT_KINDS["beat.remove"]

    def held_write(package: str, apply: Any) -> Any:
        receipt = real.write(package, apply)
        entered.set()
        assert release.wait(20), "钩子没等到放行"
        return receipt

    monkeypatch.setitem(adopt.ADOPT_KINDS, "beat.remove", adopt.AdoptKind(held_write, real.impact))
    adopting: list[tuple[str, float]] = []
    real_adopt = adopt.adopt_items

    def spy(package: Any, thread_id: Any, item_ids: Sequence[str], **kwargs: Any) -> adopt.AdoptOutcome:
        adopting.append((thread_id, time.monotonic()))
        return real_adopt(package, thread_id, item_ids, **kwargs)

    monkeypatch.setattr(adopt, "adopt_items", spy)

    def decide(item_id: str) -> Step:
        return _call(f"decide-{item_id}", "decide_proposals", decisions=[{"item_id": item_id, "decision": "adopt"}])

    async def scenario(client: httpx.AsyncClient) -> dict[str, Any]:
        scripts = {
            "A": Script([decide(a_item), _say("A 删好了。")]),
            "B": Script([_call("b-read", "read_chapter", chapter_id="c3"), _note("b-note", "B"), _say("B 先记了一笔。"),
                         decide(b_item), _say("B 那一拍没删成。")]),
        }
        monkeypatch.setattr(agent_module, "configured_model", lambda *_: _model(scripts))
        a = _ask(client, A, "run-a", "【A】可以，删掉那一拍")
        assert await asyncio.to_thread(entered.wait, 10), "A 写书那一下没到"
        first = await asyncio.wait_for(_ask(client, B, "run-b1", "【B】记一条笔记"), 20)
        a_held = (a.done(), _running(seeded))
        second = _ask(client, B, "run-b2", "【B】可以，删掉那一拍")
        await _until(lambda: len(adopting) == 2, "B 进了采纳那一趟")
        await asyncio.sleep(0.2)
        b_waiting = not second.done()
        released_at = time.monotonic()
        release.set()
        a_answer, b_answer = await asyncio.wait_for(asyncio.gather(a, second), 20)
        statuses = {who: (await client.get(f"/change-items/{item}")).json()["status"] for who, item in (("A", a_item), ("B", b_item))}
        return {"first": first, "a_held": a_held, "b_waiting": b_waiting, "released_at": released_at, "a": a_answer, "b": b_answer,
                "statuses": statuses, "b_items": await _items(client, B)}

    out = _run(scenario, seeded)
    _finished(out["first"])
    # 变异点：写书时拿的是整本一次一轮的锁（或把锁拿在整轮上），B 那一轮等不完，这里超时；或者 A 跟着收尾了。
    assert out["a_held"] == (False, (1, 0)), "B 答完第一轮时 A 应该还卡在写书里"
    assert [one["payload"]["body"] for one in out["b_items"] if one["kind"] == "note.add"] == ["B 的笔记\nB 这条对话记的"]
    assert [who for who, _ in adopting] == [A, B]
    assert adopting[1][1] < out["released_at"] and out["b_waiting"], "B 应该在 A 放行之前就进了采纳、排在锁后面"
    _finished(out["a"])
    _finished(out["b"])
    assert _decided(out["a"].text) == [("adopted", "已采纳：删掉了节拍「未拆的信」（正文不动；能撤回）")]
    [(outcome, message)] = _decided(out["b"].text)
    assert outcome == "not_adopted" and message.startswith("没采纳："), message
    assert out["statuses"] == {"A": "adopted", "B": "pending"}
    assert "b5" not in _beats(seeded) and {"b4", "b6"} <= set(_beats(seeded))
