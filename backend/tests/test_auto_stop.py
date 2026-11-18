"""全自动模式里点「停止」要停得住（单子 order-be-auto-stop，EXP-BATCH5 单 23 · R3）——后端那一半。

走真路由、真中间件：同一个事件循环里用 `httpx.AsyncClient` + ASGITransport 起两个请求（`auto-step` 一个、`stop` 一个）。替身模型那一次用等
`asyncio.Event` 的假模型拉长；写书那一下在 `adopt_items` 那一路的写里挂一个线程钩子卡住。不用 `asyncio.run` 收尾去判「停下以后断了」：
所有断言都在循环里、两个请求都回来以后做（规矩「asyncio.run 收尾会替产品关连接」）。

- 模型那一次途中停、取消不了（stop 够不着它，替身照样回来了）：书里一样不少、条目照旧待处理、连采纳那一趟都不进；这一步记成 `author_stopped`、拍了的两条挪进
  `dropped`；stop 回 `adopted: []`。同一个 runId 再来问：不再问模型。
- 模型那一次取消得了：stop 当场取消它，它没回来，这一步照样记成停下了。
- 还没开始就停：先 stop 再来 auto-step，假模型一次都没被调；别的 runId 照常。
- 写到一半停：替身拍了两条删除，写完第一条那一刻发 stop → 第一条写了、第二条没写；stop 等到那一步收完才回，`adopted` 是第一条。
- 聊天那一路：`decide_proposals` 正在线程里写书那一下停掉这一轮 → `GET …/runs/{runId}/settled` 等这一轮收完 → 回包里有那一条 AI 采纳。

这里的字是写死的（不读 `contracts/auto-stop.json`）：只动合同红在 `test_auto_stop_contract.py`，只动代码两边都红。
"""
from __future__ import annotations

import asyncio
import json
import threading
import time
from collections.abc import AsyncIterator, Awaitable, Callable, Coroutine, Sequence
from contextlib import suppress
from pathlib import Path
from typing import Any, TypeVar, cast

import httpx
import pytest
from pydantic_ai.messages import ModelMessage, ModelResponse, ToolCallPart
from pydantic_ai.models.function import AgentInfo, DeltaToolCall, FunctionModel

import backend.agent as agent_module
from backend import adopt, agent_tools, auto_stop
from backend.app import create_app
from backend.change_set import get_item
from backend.collab import load_thread
from backend.storage import connect, load_work

THREAD = "work~01AUTOSTOP00000000000000001"
RUN = "auto-stop-1"
STOPPED = {"kind": "author_stopped", "reason": "点了停止"}
STOPPED_WHY = "点了停止，这一条没做"
SAY = {"kind": "say", "text": "接着写第三章", "chosenDirectionId": None}

T = TypeVar("T")


def _round() -> str:
    return f"round-{time.monotonic_ns()}"


def _proposals(package: Path) -> tuple[str, str]:
    """待处理的两条删除，用产品的提议函数记：删第 2 章（c2）、删第 3 章的节拍 b4（不在 c2 里，删 c2 不连带它）。"""
    chapter = agent_tools.propose_chapter_remove(str(package), THREAD, _round(), "c2", "r")
    beat = agent_tools.propose_beat_remove(str(package), THREAD, _round(), "b4", "r")
    assert "error" not in chapter and "error" not in beat, (chapter, beat)
    return str(chapter["item"]["id"]), str(beat["item"]["id"])


def _dump(package: Path) -> list[str]:
    """作品库逐行（书一个字不动就是这一份一行不差，revision 也在里面）。"""
    with connect(package) as conn:
        return list(conn.iterdump())


def _status(package: Path, item_id: str) -> str:
    item = get_item(package, item_id)
    assert item is not None
    return str(item["status"])


def _has(package: Path) -> tuple[bool, bool]:
    """（第 2 章还在不在，节拍 b4 还在不在）。"""
    work = load_work(package)
    return (any(one["id"] == "c2" for one in work["chapters"]),
            any(beat["id"] == "b4" for one in work["chapters"] for beat in one["beats"]))


def _last_step(package: Path, step: int | None = None) -> dict[str, Any]:
    """读对话时带回去的替身那几步里最后一步（给了 `step` 就是第几步的最后那一行）。"""
    thread = load_thread(package, THREAD)
    assert thread is not None
    steps = [one for round_ in thread["rounds"] for one in round_["autoSteps"] if step is None or one["step"] == step]
    assert steps, "一步都没记"
    return cast(dict[str, Any], steps[-1])


def _recorded(step: dict[str, Any]) -> dict[str, Any]:
    return {key: step[key] for key in ("runId", "decisions", "dropped", "next", "error")}


async def _until(check: Callable[[], bool], what: str, timeout: float = 10.0) -> None:
    deadline = time.monotonic() + timeout
    while not check():
        assert time.monotonic() < deadline, f"等了 {timeout:g} 秒还没等到：{what}"
        await asyncio.sleep(0.01)


async def _timed(work: Awaitable[T]) -> tuple[T, float]:
    """等它回来，连回来那一刻一起交（判「stop 等到那一步收完才回」）。"""
    answer = await work
    return answer, time.monotonic()


def _run(scenario: Callable[[httpx.AsyncClient], Coroutine[Any, Any, T]], package: Path) -> T:
    """真 app（真中间件）挂在 ASGITransport 上，整段在一个事件循环里跑完。"""
    app = create_app(package)

    async def main() -> T:
        async with httpx.AsyncClient(transport=httpx.ASGITransport(app=app), base_url="http://testserver") as client:
            return await scenario(client)

    return asyncio.run(main())


def _chat_body(run_id: str, message: str) -> dict[str, Any]:
    return {"threadId": THREAD, "runId": run_id, "messages": [{"id": f"m-{run_id}", "role": "user", "content": message}],
            "tools": [], "context": [], "forwardedProps": {"contextText": ""}}


CHAT_HEADERS = {"x-agent-thread-id": THREAD, "x-agent-focus": json.dumps({"kind": "work"}), "content-type": "application/json"}


def _scripted(steps: Sequence[Any]) -> FunctionModel:
    """聊天那一侧：每被问一次按次序出一步（一组工具调用或一句话），稿子用完了说「好的。」。"""
    cursor = 0

    async def stream(_messages: Any, _info: Any) -> AsyncIterator[Any]:
        nonlocal cursor
        step = steps[cursor] if cursor < len(steps) else "好的。"
        cursor += 1
        if isinstance(step, str):
            yield step
            return
        yield {index: DeltaToolCall(name=name, json_args=json.dumps(args, ensure_ascii=False)) for index, (name, args) in enumerate(step)}

    return FunctionModel(stream_function=stream)


async def _first_round(client: httpx.AsyncClient, monkeypatch: pytest.MonkeyPatch) -> None:
    """这条对话先有一轮（作者写下目标那一轮）。"""
    model = _scripted(["第三章还差一段。"])
    monkeypatch.setattr(agent_module, "configured_model", lambda *_: model)
    response = await client.post("/agent/chat", headers=CHAT_HEADERS, json=_chat_body("run-goal", "把第三章写完"))
    assert response.status_code == 200, response.text
    # 这一轮正常结束以后后端另问一次标题（作者 11-18，`thread_title`），问的是那一刻的 `configured_model`：等它问完再往下，不然紧接着换上的替身
    # 会被它问到一次、`calls` 多数一次。
    titled = await client.get(f"/agent/threads/{THREAD}/runs/run-goal/title")
    assert titled.status_code == 200 and not titled.json()["pending"], titled.text


class _StandIn:
    """替身那一次：回 `output`。`gated` 时先等 `release`（把这一次拉长）；被取消了记一笔。"""

    def __init__(self, output: dict[str, Any], *, gated: bool = False) -> None:
        self.output, self.gated = output, gated
        self.entered = asyncio.Event()
        self.release = asyncio.Event()
        self.calls = 0
        self.cancelled = 0

    async def __call__(self, _messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        self.calls += 1
        self.entered.set()
        if self.gated:
            try:
                await self.release.wait()
            except asyncio.CancelledError:
                self.cancelled += 1
                raise
        return ModelResponse(parts=[ToolCallPart(tool_name=info.output_tools[0].name, args=self.output)])


def _use(monkeypatch: pytest.MonkeyPatch, stand_in: _StandIn) -> None:
    monkeypatch.setattr(agent_module, "configured_model", lambda *_: FunctionModel(function=stand_in))


def _uncancellable(monkeypatch: pytest.MonkeyPatch) -> None:
    """模型那一次取消不了：stop 在登记处拿不到它（`Flight.model_call` 记不进去），照样等它回来。

    ~~替身被取消时吞掉、照样等完~~：pydantic-ai 把模型那一次放在子任务里，取消落在外面那一层，替身吞了外面照样取消（11-05 头一遍就红在这里）。
    取消不了的样子只能在「stop 够不着它」这一层造：真服务商那一次也可能正好已经回来、还没轮到 `run_auto_step` 往下走。"""
    monkeypatch.setattr(auto_stop.Flight, "model_call", property(lambda _self: None, lambda _self, _value: None))


def _step(client: httpx.AsyncClient, run_id: str = RUN, step: int = 1) -> Coroutine[Any, Any, httpx.Response]:
    return client.post(f"/agent/threads/{THREAD}/auto-step",
                       json={"goal": "把第三章写完", "runId": run_id, "step": step, "maxSteps": None, "agentChoice": None})


def _stop(client: httpx.AsyncClient, run_id: str = RUN) -> Coroutine[Any, Any, httpx.Response]:
    return client.post(f"/agent/threads/{THREAD}/auto-step/stop", json={"runId": run_id})


@pytest.fixture
def adopt_spy(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """包一层真的 `adopt.adopt_items`：进没进采纳那一趟、进了几条。"""
    calls: list[str] = []
    real = adopt.adopt_items

    def spy(package: Any, thread_id: Any, item_ids: Sequence[str], **kwargs: Any) -> adopt.AdoptOutcome:
        calls.extend(item_ids)
        return real(package, thread_id, item_ids, **kwargs)

    monkeypatch.setattr(adopt, "adopt_items", spy)
    return calls


def _hold_after_first_write(monkeypatch: pytest.MonkeyPatch) -> tuple[threading.Event, threading.Event]:
    """删章那一笔写进书以后卡住（还没记成已采纳）：回（写完了、放行）两个线程事件。"""
    entered, release = threading.Event(), threading.Event()
    real = adopt.ADOPT_KINDS["chapter.remove"]

    def write(package: str, apply: Any) -> Any:
        receipt = real.write(package, apply)
        entered.set()
        assert release.wait(20), "钩子没等到放行"
        return receipt

    monkeypatch.setitem(adopt.ADOPT_KINDS, "chapter.remove", adopt.AdoptKind(write, real.impact))
    return entered, release


# —— 全自动那一步 ——

def test_stopping_while_the_stand_in_is_answering_writes_nothing_and_records_the_step_as_stopped(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, adopt_spy: list[str],
) -> None:
    chapter, beat = _proposals(seeded)
    output = {"decisions": [{"itemId": chapter, "decision": "adopt"}, {"itemId": beat, "decision": "adopt"}], "next": SAY}
    stand_in = _StandIn(output, gated=True)
    _uncancellable(monkeypatch)

    async def scenario(client: httpx.AsyncClient) -> dict[str, Any]:
        await _first_round(client, monkeypatch)
        before = _dump(seeded)
        _use(monkeypatch, stand_in)
        step = asyncio.create_task(_step(client))
        await asyncio.wait_for(stand_in.entered.wait(), 10)
        stop = asyncio.create_task(_stop(client))
        await _until(lambda: auto_stop.is_stopped(seeded, THREAD, RUN), "stop 记下这一次停了")
        # 这一次取消不了：stop 记下停了，替身照样拍完两条删除、回来了——回来以后那一道得挡住。
        stand_in.release.set()
        stepped, stopped = await asyncio.wait_for(asyncio.gather(step, stop), 20)
        again = await asyncio.wait_for(_step(client, step=2), 20)
        return {"before": before, "step": stepped, "stop": stopped, "again": again}

    out = _run(scenario, seeded)
    assert out["stop"].status_code == 200, out["stop"].text
    assert out["stop"].json() == {"stopped": True, "adopted": []}
    assert (stand_in.calls, stand_in.cancelled) == (1, 0)
    assert _dump(seeded) == out["before"], "停了以后书被改了"
    assert (_status(seeded, chapter), _status(seeded, beat)) == ("pending", "pending")
    # 模型回来以后看见停了：连采纳那一趟都不进（变异点：只靠每一条之前那一道挡，这里是那两条）。
    assert adopt_spy == []
    reply = out["step"].json()
    assert out["step"].status_code == 200 and reply["next"] == STOPPED and reply["decisions"] == []
    dropped = [{"itemId": chapter, "why": STOPPED_WHY}, {"itemId": beat, "why": STOPPED_WHY}]
    assert reply["dropped"] == dropped
    # 记成停下了（变异点：照平常记，这里是替身拍的那两条和它说的下一句）。
    assert _recorded(_last_step(seeded, 1)) == {"runId": RUN, "decisions": [], "dropped": dropped, "next": STOPPED, "error": None}
    # 停下以后同一个 runId 再来问：不问模型，照停下了记一行。
    assert out["again"].status_code == 200 and out["again"].json()["next"] == STOPPED
    assert _recorded(_last_step(seeded, 2)) == {"runId": RUN, "decisions": [], "dropped": [], "next": STOPPED, "error": None}
    assert stand_in.calls == 1


def test_stopping_cancels_a_stand_in_call_that_can_be_cancelled(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, adopt_spy: list[str],
) -> None:
    chapter, _ = _proposals(seeded)
    output = {"decisions": [{"itemId": chapter, "decision": "adopt"}], "next": SAY}
    stand_in = _StandIn(output, gated=True)

    async def scenario(client: httpx.AsyncClient) -> dict[str, Any]:
        await _first_round(client, monkeypatch)
        before = _dump(seeded)
        _use(monkeypatch, stand_in)
        step = asyncio.create_task(_step(client))
        await asyncio.wait_for(stand_in.entered.wait(), 10)
        stepped, stopped = await asyncio.wait_for(asyncio.gather(step, _stop(client)), 20)
        return {"before": before, "step": stepped, "stop": stopped}

    out = _run(scenario, seeded)
    assert out["stop"].json() == {"stopped": True, "adopted": []}
    # 没放行就回来了：是 stop 当场取消了它。
    assert (stand_in.cancelled, stand_in.release.is_set()) == (1, False)
    assert _dump(seeded) == out["before"] and adopt_spy == []
    assert out["step"].status_code == 200 and out["step"].json()["next"] == STOPPED
    assert _recorded(_last_step(seeded)) == {"runId": RUN, "decisions": [], "dropped": [], "next": STOPPED, "error": None}


def test_a_stop_that_comes_first_means_the_stand_in_is_never_asked(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    chapter, _ = _proposals(seeded)
    stand_in = _StandIn({"decisions": [{"itemId": chapter, "decision": "reject"}], "next": {"kind": "stop", "reason": "做完了"}})

    async def scenario(client: httpx.AsyncClient) -> dict[str, Any]:
        await _first_round(client, monkeypatch)
        _use(monkeypatch, stand_in)
        stopped = await _stop(client)
        stepped = await _step(client)
        recorded = _recorded(_last_step(seeded))
        asked = stand_in.calls
        other = await _step(client, run_id="auto-stop-other")
        return {"stop": stopped, "step": stepped, "recorded": recorded, "asked": asked, "other": other}

    out = _run(scenario, seeded)
    # 变异点：一进来不看，这里替身被问了一次。
    assert out["asked"] == 0, "停了以后还去问了模型"
    assert out["stop"].json() == {"stopped": True, "adopted": []}
    assert out["step"].status_code == 200
    # 回包多一格 autoRetry（单子 order-auto-retry-once：替身那一次没重试过是 null）。
    assert out["step"].json() == {"runId": RUN, "step": 1, "decisions": [], "dropped": [], "next": STOPPED, "autoRetry": None}
    assert out["recorded"] == {"runId": RUN, "decisions": [], "dropped": [], "next": STOPPED, "error": None}
    # 停的是那一次（runId）：别的一次照常问模型、照常回。
    assert out["other"].status_code == 200 and out["other"].json()["next"] == {"kind": "stop", "reason": "做完了"}
    assert stand_in.calls == 1


def test_stopping_between_two_writes_keeps_the_first_and_skips_the_second(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    chapter, beat = _proposals(seeded)
    stand_in = _StandIn({"decisions": [{"itemId": chapter, "decision": "adopt"}, {"itemId": beat, "decision": "adopt"}], "next": SAY})
    entered, release = _hold_after_first_write(monkeypatch)

    async def scenario(client: httpx.AsyncClient) -> dict[str, Any]:
        await _first_round(client, monkeypatch)
        _use(monkeypatch, stand_in)
        step = asyncio.create_task(_step(client))
        assert await asyncio.to_thread(entered.wait, 10), "删章那一笔没写到"
        stop = asyncio.create_task(_timed(_stop(client)))
        await _until(lambda: auto_stop.is_stopped(seeded, THREAD, RUN), "stop 记下这一次停了")
        released_at = time.monotonic()
        release.set()
        (stopped, stopped_at), stepped = await asyncio.wait_for(asyncio.gather(stop, step), 20)
        return {"stop": stopped, "stopped_at": stopped_at, "released_at": released_at, "step": stepped}

    out = _run(scenario, seeded)
    # 变异点：stop 不等在跑的那一步、马上回，这里是 []（第一条还卡在写完、记账之前）。
    assert out["stop"].json() == {"stopped": True, "adopted": [chapter]}
    assert out["stopped_at"] >= out["released_at"], "stop 没等那一步收完就回了"
    # 第一条写了、第二条没写（变异点：每写一条之前不看，b4 也删了）。
    assert _has(seeded) == (False, True)
    assert (_status(seeded, chapter), _status(seeded, beat)) == ("adopted", "pending")
    reply = out["step"].json()
    assert reply["next"] == STOPPED
    assert [(one["itemId"], one["result"]["outcome"]) for one in reply["decisions"]] == [(chapter, "adopted")]
    assert reply["dropped"] == [{"itemId": beat, "why": STOPPED_WHY}]
    assert _recorded(_last_step(seeded)) == {
        "runId": RUN, "decisions": [{"itemId": chapter, "decision": "adopt"}], "dropped": [{"itemId": beat, "why": STOPPED_WHY}],
        "next": STOPPED, "error": None,
    }


# —— 聊天那一路 ——

def test_stopping_a_chat_round_while_decide_proposals_writes_the_book_can_wait_for_the_round_to_settle(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    chapter, beat = _proposals(seeded)
    entered, release = _hold_after_first_write(monkeypatch)
    decide = [("decide_proposals", {"decisions": [{"item_id": chapter, "decision": "adopt"}, {"item_id": beat, "decision": "adopt"}]})]

    async def scenario(client: httpx.AsyncClient) -> dict[str, Any]:
        await _first_round(client, monkeypatch)
        model = _scripted([decide])
        monkeypatch.setattr(agent_module, "configured_model", lambda *_: model)
        chat = asyncio.create_task(client.post("/agent/chat", headers=CHAT_HEADERS, json=_chat_body("run-decide", "可以，两条都删")))
        assert await asyncio.to_thread(entered.wait, 10), "删章那一笔没写到"
        # 作者点了停止回复：掐断这一次请求。
        chat.cancel()
        with suppress(asyncio.CancelledError):
            await chat
        settled = asyncio.create_task(_timed(client.get(f"/agent/threads/{THREAD}/runs/run-decide/settled")))
        await asyncio.sleep(0.2)
        released_at = time.monotonic()
        release.set()
        answer, answered_at = await asyncio.wait_for(settled, 20)
        return {"answer": answer, "answered_at": answered_at, "released_at": released_at}

    out = _run(scenario, seeded)
    assert out["answer"].status_code == 200, out["answer"].text
    # 变异点：这一笔没写完就算这一轮收完了，这里是 []（那一次结果还没补记进这一轮）。
    assert out["answer"].json() == {"runId": "run-decide", "settled": True, "adopted": [chapter]}
    assert out["answered_at"] >= out["released_at"], "没等那一笔写完就回了"
    # 停在第一条：第一条写完了，第二条没做。
    assert _has(seeded) == (False, True)
    assert (_status(seeded, chapter), _status(seeded, beat)) == ("adopted", "pending")
    thread = load_thread(seeded, THREAD)
    assert thread is not None
    last = thread["rounds"][-1]
    assert last["ended"] == "stopped"
    [decided] = [one for one in last["toolCalls"] if one["name"] == "decide_proposals"]
    assert [(one["item_id"], one["outcome"]) for one in decided["result"]["results"]] == [(chapter, "adopted"), (beat, "skipped")]
    assert decided["result"]["results"][1]["message"] == "这一轮停了，这一条没做"
