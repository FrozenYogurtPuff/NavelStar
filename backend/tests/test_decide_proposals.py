"""AI 照作者的话采纳 / 拒绝之前的提议（作者 10-11；设计 `docs/ai-decide/design-be-ai-decide.md`，第 6 批收官 order-adopt-b6 后全部 69 类直走后端采纳）。

每一路都走产品入口（`POST /agent/chat`），模型换成照稿子出工具调用的 `FunctionModel`。待定的提议用产品的提议工具造（`propose_card_tool`、
`propose_chapter_structure_tool`）。过渡期等前端采纳（`ai_decisions.py` / `POST /agent/threads/{id}/decisions/{call}` / `canDecide`）已随第 6 批删除，
这里保留并迁移全部业务守卫：拒绝、后端直接采纳、采纳后同轮后续工具读到新书、`sequential=True` 串行等待、工作线程不阻塞其他请求、原文已变不覆盖、单次多条、
空/超限拒收、开场待定提议清单。
"""
from __future__ import annotations

import json
import sqlite3
import threading
import time
from collections.abc import AsyncIterator, Sequence
from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest
from fastapi.testclient import TestClient

import backend.agent as agent_module
from backend import adopt as adopt_module
from backend.adopt import NEEDS_AUTHOR
from backend.app import create_app
from backend.change_set import append_item, get_item, reject_if_pending, update_status
from backend.storage import load_work

THREAD = "work~01DECIDEPROPOSALS00000001"
FOCUS = {"kind": "work"}
OLD = "沈砚原来的样子。"
NEW = "照这条提议改过的沈砚。"

Step = Sequence[tuple[str, dict[str, Any]]] | str


@pytest.fixture
def client(seeded: Path) -> TestClient:
    return TestClient(create_app(seeded))


def _scripted(steps: Sequence[Step], seen: list[Any] | None = None) -> Any:
    """每被问一次按次序出一步：一组工具调用（并排几个）或一句话；稿子用完了说「好的。」。`seen` 收下每一次问的时候模型拿到的消息。"""
    from pydantic_ai.models.function import DeltaToolCall, FunctionModel

    cursor = 0

    async def stream(messages: Any, _info: Any) -> AsyncIterator[Any]:
        nonlocal cursor
        if seen is not None:
            seen.append(list(messages))
        step: Step = steps[cursor] if cursor < len(steps) else "好的。"
        cursor += 1
        if isinstance(step, str):
            yield step
            return
        yield {index: DeltaToolCall(name=name, json_args=json.dumps(args, ensure_ascii=False))
               for index, (name, args) in enumerate(step)}

    return FunctionModel(stream_function=stream)


def _say(client: TestClient, monkeypatch: pytest.MonkeyPatch, steps: Sequence[Step], *,
         seen: list[Any] | None = None, text: str = "可以，就这个") -> None:
    model = _scripted(steps, seen)
    monkeypatch.setattr(agent_module, "configured_model", lambda: model)
    response = client.post(
        "/agent/chat",
        headers={"x-agent-thread-id": THREAD, "x-agent-focus": json.dumps(FOCUS)},
        json={"threadId": THREAD, "runId": f"run-{time.monotonic_ns()}",
              "messages": [{"id": f"m-{time.monotonic_ns()}", "role": "user", "content": text}],
              "tools": [], "context": [], "forwardedProps": {"contextText": ""}},
    )
    assert response.status_code == 200, response.text
    assert "RUN_ERROR" not in response.text, response.text[-1500:]


def _propose(seeded: Path, description: str = NEW, card: str = "k1", thread: str = THREAD) -> str:
    """走产品的提议工具，在这条对话里记一条待定的「改卡面描述」。"""
    deps = agent_module.AgentDeps(work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded),
                                  thread_id=thread, round_id=f"prior-{time.monotonic_ns()}")
    result = agent_module.propose_card_tool(
        SimpleNamespace(deps=deps), action="set_description", id=card, at="origin", description=description,  # type: ignore[arg-type]
        exists_from="unchanged", exists_until="unchanged", rationale="r",
    )
    return str(result["item"]["id"])


# 合章那一条：「入司」(c1) 与「名册」(c2) 合并留 c1，合完卷一里的前两章是 c1、c3。
MERGED = ["c1", "c3"]


def _propose_merge(seeded: Path) -> str:
    """走产品的提议工具，在这条对话里记一条待定的「合章」（第 6 批起直走后端采纳）。"""
    deps = agent_module.AgentDeps(work=load_work(seeded), now_time_id="t3", focus={}, package=str(seeded),
                                  thread_id=THREAD, round_id=f"prior-{time.monotonic_ns()}")
    result = agent_module.propose_chapter_structure_tool(
        SimpleNamespace(deps=deps), action="merge", ids=["c1", "c2"], keep_id="c1", rationale="r",  # type: ignore[arg-type]
    )
    assert result["item"]["kind"] == "chapter.merge", result
    return str(result["item"]["id"])


def _results(seeded: Path, tool: str = "decide_proposals") -> list[dict[str, Any]]:
    """这条对话里 `tool` 每一次调用回给模型的那一份（按先后）。"""
    conn = sqlite3.connect(seeded / "collab.sqlite3")
    try:
        rows = conn.execute(
            "SELECT t.result_json FROM tool_call t JOIN round r ON r.id=t.round_id WHERE r.thread_id=? AND t.tool_name=? "
            "ORDER BY r.created_at, r.rowid, t.id", (THREAD, tool),
        ).fetchall()
    finally:
        conn.close()
    return [json.loads(row[0]) for row in rows]


def _card_text(seeded: Path, card: str = "k1") -> str:
    return str(next(one for one in load_work(seeded)["concepts"] if one["id"] == card)["description"])


def _decide(*pairs: tuple[str, str]) -> tuple[str, dict[str, Any]]:
    return ("decide_proposals", {"decisions": [{"item_id": item_id, "decision": decision} for item_id, decision in pairs]})


@pytest.fixture(autouse=True)
def _seed_old_card_text(seeded: Path, client: TestClient) -> None:
    assert client.put("/cards/concept/k1/text", json={"timePointId": None, "text": OLD}).status_code == 200


# —— 拒绝 ——


def test_reject_marks_the_item_rejected_and_leaves_the_work_alone(
    seeded: Path, client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    item_id = _propose(seeded)
    before = load_work(seeded)
    _say(client, monkeypatch, [[_decide((item_id, "reject"))]], text="太差了，不要这个")
    [result] = _results(seeded)
    assert result == {"results": [{"item_id": item_id, "title": "沈砚", "outcome": "rejected", "message": "已拒绝「沈砚」"}]}
    item = get_item(seeded, item_id)
    assert item is not None and item["status"] == "rejected" and item["outcomeNote"] is None
    assert load_work(seeded) == before


def test_reject_only_takes_an_item_that_is_still_pending_when_it_writes(
    seeded: Path, client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """作者刚好先采纳了（工具核过「待定」之后、写之前那一拍）：一个字不动，照实说作者那边已经有结论了。"""
    item_id = _propose(seeded)
    stale = agent_module.get_item_in_thread(str(seeded), item_id)
    assert stale is not None
    update_status(seeded, item_id, "adopted")
    monkeypatch.setattr(agent_module, "get_item_in_thread", lambda *_args: stale)
    _say(client, monkeypatch, [[_decide((item_id, "reject"))]], text="不要这个")
    [result] = _results(seeded)
    assert result["results"][0]["outcome"] == "skipped"
    assert result["results"][0]["message"] == "没拒绝：作者那边已经有结论了（已采纳）"
    item = get_item(seeded, item_id)
    assert item is not None and item["status"] == "adopted"


def test_reject_if_pending_leaves_a_decided_item_as_it_is(seeded: Path) -> None:
    item_id = _propose(seeded)
    update_status(seeded, item_id, "adopted")
    changed, now = reject_if_pending(seeded, item_id)
    assert changed is False and now["status"] == "adopted"
    with pytest.raises(KeyError):
        reject_if_pending(seeded, "no-such-item")


# —— 采纳（全部 69 类走后端直接采纳） ——


def test_adopt_runs_directly_on_the_backend_and_marks_the_item_adopted(
    seeded: Path, client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    item_id = _propose_merge(seeded)
    _say(client, monkeypatch, [[_decide((item_id, "adopt"))]])
    [result] = _results(seeded)
    assert result == {"results": [{"item_id": item_id, "title": "入司、名册", "outcome": "adopted",
                                   "message": "已采纳：把章节「入司、名册」合并为「入司」（能撤回）"}]}
    item = get_item(seeded, item_id)
    assert item is not None and item["status"] == "adopted" and item["application"]["kind"] == "chapterMerge"


def test_after_an_adoption_the_rest_of_the_round_reads_the_adopted_work(
    seeded: Path, client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """「可以，接着这个写」：采纳成了，这一轮后面那一次读拿到的是采纳之后的作品（`deps.work` 换了），不是开场那一刻的。"""
    item_id = _propose_merge(seeded)
    _say(client, monkeypatch, [[_decide((item_id, "adopt"))], [("read_chapter_index", {"from_chapter": 1, "to_chapter": 2})]])
    [read] = _results(seeded, "read_chapter_index")
    assert [one["chapter_id"] for one in read["chapters"]] == MERGED, read


def test_tools_after_decide_in_the_same_reply_wait_until_it_returns(
    seeded: Path, client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """同一次回复里排在 `decide_proposals` 后面的工具，等它回来才跑（`sequential=True`）：录一次先后——那一次读真正开始的时候，采纳那一笔
    已经写完、那一条已经记成已采纳。"""
    item_id = _propose_merge(seeded)
    order: list[tuple[str, float, str | None]] = []
    real_adopt = adopt_module.adopt_items

    def slow_adopt(*args: Any, **kwargs: Any) -> Any:
        time.sleep(0.15)
        outcome = real_adopt(*args, **kwargs)
        order.append(("backend-adopted", time.monotonic(), None))
        return outcome

    original = agent_module.read_setting_card

    def recording(*args: Any, **kwargs: Any) -> Any:
        item = get_item(seeded, item_id)
        order.append(("read_card-started", time.monotonic(), None if item is None else str(item["status"])))
        return original(*args, **kwargs)

    monkeypatch.setattr(adopt_module, "adopt_items", slow_adopt)
    monkeypatch.setattr(agent_module, "read_setting_card", recording)
    _say(client, monkeypatch, [[_decide((item_id, "adopt")), ("read_card", {"id": "k1", "at": "origin"})]])
    assert [name for name, _at, _status in order] == ["backend-adopted", "read_card-started"], order
    assert order[1][2] == "adopted"


def test_while_adopting_the_backend_keeps_answering_other_requests(
    seeded: Path, client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """后端采纳在工作线程里跑（`asyncio.to_thread`）：采纳进行期间，别的 HTTP 请求仍能及时响应。"""
    item_id = _propose_merge(seeded)
    entered, release = threading.Event(), threading.Event()
    measured: dict[str, float] = {}
    real_adopt = adopt_module.adopt_items

    def gated_adopt(*args: Any, **kwargs: Any) -> Any:
        entered.set()
        assert release.wait(10), "主线程没放行"
        return real_adopt(*args, **kwargs)

    def probe() -> None:
        assert entered.wait(10), "adopt_items 一直没进"
        started = time.monotonic()
        assert client.get("/work").status_code == 200
        measured["work"] = time.monotonic() - started
        release.set()

    monkeypatch.setattr(adopt_module, "adopt_items", gated_adopt)
    worker = threading.Thread(target=probe, daemon=True)
    worker.start()
    _say(client, monkeypatch, [[_decide((item_id, "adopt"))]])
    worker.join(5)
    assert measured["work"] < 2.0, measured


def test_a_drifted_proposal_is_not_overwritten_and_returns_needs_author(
    seeded: Path, client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """作者在提议之后改过这一处（drifted）：AI 不覆盖写，条目照旧 pending，改卡描述回 `NEEDS_AUTHOR`、合章结构冲突回 conflict。"""
    card_item = _propose(seeded, NEW, card="k1")
    assert client.put("/cards/concept/k1/text", json={"timePointId": None, "text": "作者后来自己改的"}).status_code == 200
    merge_item = _propose_merge(seeded)
    assert client.patch("/chapters/c1", json={"title": "作者改过名"}).status_code == 200

    _say(client, monkeypatch, [[_decide((card_item, "adopt"), (merge_item, "adopt"))]])
    [result] = _results(seeded)
    card_row, merge_row = result["results"]
    assert card_row["outcome"] == "not_adopted" and card_row["message"] == f"没采纳：{NEEDS_AUTHOR}"
    assert merge_row["outcome"] == "not_adopted" and "前提冲突" in merge_row["message"]
    assert _card_text(seeded) == "作者后来自己改的"
    assert (get_item(seeded, card_item) or {}).get("status") == "pending"
    assert (get_item(seeded, merge_item) or {}).get("status") == "pending"


# —— 一次几条：不行的那一条说为什么，别的照做 ——


def test_each_decision_is_answered_on_its_own(seeded: Path, client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    to_reject = _propose(seeded, "要拒绝的那一版。")
    decided = _propose(seeded, "已经采纳过的那一版。", card="k2")
    update_status(seeded, decided, "adopted")
    elsewhere = _propose(seeded, "另一条对话里的。", card="k3", thread="work~another")
    odd = _propose(seeded, "decision 写错的那一条。", card="k4")
    _say(client, monkeypatch, [[_decide(
        ("no-such-item", "adopt"), (elsewhere, "reject"), (decided, "reject"), (odd, "keep"), (to_reject, "reject"),
        (to_reject, "reject"),
    )]], text="都不要")
    [result] = _results(seeded)
    assert [(one["item_id"], one["outcome"], one["message"]) for one in result["results"]] == [
        ("no-such-item", "skipped", "找不到这一条提议"),
        (elsewhere, "skipped", "这一条不在这条对话里"),
        (decided, "skipped", "这一条已经有结论了（已采纳），没再动"),
        (odd, "skipped", "decision 只能是 adopt（采纳）或 reject（拒绝）"),
        (to_reject, "rejected", "已拒绝「沈砚」"),
        (to_reject, "skipped", "这一次里重复给了这一条，只照第一次做"),
    ]
    statuses = {item_id: (get_item(seeded, item_id) or {}).get("status") for item_id in (to_reject, decided, elsewhere, odd)}
    assert statuses == {to_reject: "rejected", decided: "adopted", elsewhere: "pending", odd: "pending"}


@pytest.mark.parametrize("count", [0, 11])
def test_none_or_more_than_ten_touches_nothing(
    seeded: Path, client: TestClient, monkeypatch: pytest.MonkeyPatch, count: int,
) -> None:
    item_id = _propose(seeded)
    _say(client, monkeypatch, [[_decide(*[(item_id, "reject")] * count)]], text="都不要")
    [result] = _results(seeded)
    assert "results" not in result and result["error"] == ("no_decisions" if count == 0 else "too_many")
    item = get_item(seeded, item_id)
    assert item is not None and item["status"] == "pending"


# —— 模型怎么拿到 id ——


def test_every_pending_proposal_is_listed_with_its_id_up_to_forty(
    seeded: Path, client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """开场「还在待定的提议」那一段：待定的每一条带 id，按创建先后，最多 40 条、多了说一句还有几条；有结论的不在这一段里。

    每一条改的是不同的一处（anchor 各不相同）：同一处的话，采纳一条会把其余的都顶成「已被同组选择取代」。"""
    pending = [
        append_item(seeded, thread_id=THREAD, round_id=f"r{index // 10}", kind="text.replace",
                    target={"chapter_id": "c1", "anchor": f"原文 {index}"}, payload={"text": f"第 {index} 版"},
                    rationale="why", base={"text": "原文"})["id"]
        for index in range(45)
    ]
    update_status(seeded, pending[44], "rejected")
    update_status(seeded, pending[43], "adopted")
    seen: list[Any] = []
    _say(client, monkeypatch, ["好的。"], seen=seen, text="看看")
    instructions = str(seen[0][-1].instructions)
    head = "这条对话里还在待定的提议（按创建顺序，最多 40 条；作者要采纳或拒绝其中哪几条时用 decide_proposals，认的是这里的 id）："
    assert head in instructions
    section = instructions.split(head, 1)[1]
    listed = [line.split("｜", 1)[0].removeprefix("id：") for line in section.strip().splitlines() if line.startswith("id：")]
    assert listed == pending[3:43]
    assert "（另有 3 条更早的待定提议没列出来）" in section
    assert f"id：{pending[3]}｜第 4 条｜text.replace｜入司" in section
