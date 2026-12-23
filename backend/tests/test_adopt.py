"""采纳 / 撤回搬到后端，第 1 批（单子 order-be-adopt-b1；设计 `docs/ai-decide/design-adopt-on-backend.md`；作者 11-01「按理说AI调用工具不需要
走前端，你这样太耦合了」）。

走两条产品入口：卡上「应用」那一路 `POST /change-items/adopt`，AI 那一路 `POST /agent/chat`（模型换成照稿子调 `decide_proposals` 的
`FunctionModel`，**不带 `canDecide`**：后端自己采纳，不等前端）。待处理的提议一律用产品的提议函数记（`agent_tools.propose_*_remove`）。

- 七类逐类采纳成：书变了、条目 `adopted`、记录和合同（`contracts/adopt-cases.json` 的 `records`）那一份逐字一样、墓碑在；撤回成：书回来了、
  条目回到待处理。
- 每一种采纳不了（不见了 / 已有结论 / 锁着 / 整本只读 / 迁移中 / 切了书 / 判不过 / 原文又变了）：书一个字不动（作品库逐行比）、一个
  「应用变更前」点都不多打、照说为什么。撤回不了（`RestoreConflict` → 已经修改）同样。
- 历史点：一个变更集里第二条起沿用；写失败再点一次，revision 没变就沿用、变了另打。
- 并发：AI 和按钮同时采纳同一条只成一次；写书和记账之间作者放弃了，不盖掉作者那一个（「只认 pending」的带条件写）。
- 一份实现：按钮路由、`decide_proposals`、`auto-step` 三条路调的都是 `adopt.adopt_items`（模块探针）。
- 不在名单里的类（`chapter.merge`，第 6 批才搬；~~`chapter.move`~~第 5 批、~~`chapter.rename`~~第 3 批搬到了后端）：`decide_proposals` 照旧走等前端那条老路，按钮路由回 `not_on_backend`。
- 老书：没有 `adopt_point` 那张表的协作库，打开采纳时自己建上。
"""
from __future__ import annotations

import json
import sqlite3
import threading
import time
from collections.abc import AsyncIterator, Callable, Sequence
from pathlib import Path
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient

import backend.agent as agent_module
from backend import adopt, agent_tools, data_migration
from backend.app import create_app
from backend.change_set import append_item, get_item, update_status
from backend.collab import set_global_lock
from backend.history import list_versions
from backend.locks import toggle_lock
from backend.manuscript import chapter_delete_impact
from backend.storage import PackageError, connect, load_work
from backend.tombstone import get as get_tombstone

ROOT = Path(__file__).resolve().parents[2]
RECORDS: list[dict[str, Any]] = json.loads((ROOT / "contracts" / "adopt-cases.json").read_text(encoding="utf-8"))["records"]
THREAD = "work~01ADOPTONBACKEND0000000001"
FOCUS = {"kind": "work"}


def _round() -> str:
    return f"round-{time.monotonic_ns()}"


# 七类各一条：（怎么提，删的那一个还在不在书里，记录里的 targetId）。
KINDS: dict[str, tuple[Callable[[Path, str], dict[str, Any]], Callable[[dict[str, Any]], bool], str]] = {
    "chapter.remove": (
        lambda package, round_id: agent_tools.propose_chapter_remove(str(package), THREAD, round_id, "c2", "r"),
        lambda work: any(one["id"] == "c2" for one in work["chapters"]), "c2"),
    "beat.remove": (
        lambda package, round_id: agent_tools.propose_beat_remove(str(package), THREAD, round_id, "b3", "r"),
        lambda work: any(beat["id"] == "b3" for one in work["chapters"] for beat in one["beats"]), "b3"),
    "time.point.remove": (
        lambda package, round_id: agent_tools.propose_time_point_remove(str(package), THREAD, round_id, "t0", "r"),
        lambda work: any(one["id"] == "t0" for one in work["timeNodes"]), "t0"),
    "plan.node.remove": (
        lambda package, round_id: agent_tools.propose_plan_node_remove(str(package), THREAD, round_id, "n3", "r"),
        lambda work: any(one["id"] == "n3" for one in work["nodes"]), "n3"),
    "relation.remove": (
        lambda package, round_id: agent_tools.propose_relation_remove(str(package), THREAD, round_id, "rel2", "r"),
        lambda work: any(one["id"] == "rel2" for one in work["relations"]), "rel2"),
    "card.remove": (
        lambda package, round_id: agent_tools.propose_card_remove(str(package), THREAD, round_id, "k1", "r"),
        lambda work: any(one["id"] == "k1" for one in work["concepts"]), "k1"),
    "plan.node.ref.remove": (
        lambda package, round_id: agent_tools.propose_text_ref_remove(str(package), THREAD, round_id, "n8", "ref-n8-2", "r"),
        lambda work: any(ref["id"] == "ref-n8-2" for one in work["nodes"] for ref in one["textRefs"]), "ref-n8-2"),
}
KIND_IDS = sorted(KINDS)


@pytest.fixture
def client(seeded: Path) -> TestClient:
    return TestClient(create_app(seeded))


def _propose(package: Path, kind: str, round_id: str | None = None) -> str:
    result = KINDS[kind][0](package, round_id or _round())
    assert "error" not in result, result
    return str(result["item"]["id"])


def _dump(package: Path) -> list[str]:
    """作品库逐行（书一个字不动就是这一份一行不差，revision 也在里面）。"""
    with connect(package) as conn:
        return list(conn.iterdump())


def _points(package: Path, source: str = "before-apply") -> list[dict[str, Any]]:
    return [one for one in list_versions(package) if one["source"] == source]


def _adopt(client: TestClient, *item_ids: str, **body: Any) -> dict[str, Any]:
    response = client.post("/change-items/adopt", json={"itemIds": list(item_ids), **body})
    assert response.status_code == 200, response.text
    return cast(dict[str, Any], response.json())


def _expected_record(kind: str, target_id: str, tombstone_id: str) -> dict[str, Any]:
    """合同里这一类「拿到墓碑」那一条记录，换上这一次真的 id：后端记的要和它逐字一样（键、先后都一样）。"""
    case = next(one for one in RECORDS if one["expect"] is not None and adopt.adopt_undo.TOMBSTONE_UNDO_KINDS[one["apply"]["to"]] == kind)
    return {**case["expect"], "targetId": target_id, "tombstoneId": tombstone_id}


def _assert_adopted(package: Path, item_id: str, kind: str) -> dict[str, Any]:
    item = get_item(package, item_id)
    assert item is not None and item["status"] == "adopted"
    application = item["application"]
    target_id = KINDS[kind][2]
    assert json.dumps(application, ensure_ascii=False) == json.dumps(
        _expected_record(kind, target_id, application["tombstoneId"]), ensure_ascii=False,
    )
    tombstone = get_tombstone(str(package), application["tombstoneId"])
    assert tombstone is not None and (tombstone["kind"], tombstone["targetId"]) == (application["kind"], target_id)
    assert not KINDS[kind][1](load_work(package)), "删的那一个还在书里"
    return item


# —— 卡上「应用」那一路 ——

@pytest.mark.parametrize("kind", KIND_IDS)
def test_the_button_adopts_each_kind_on_the_backend_and_undoes_it(kind: str, seeded: Path, client: TestClient) -> None:
    item_id = _propose(seeded, kind)
    assert KINDS[kind][1](load_work(seeded))

    body = _adopt(client, item_id)
    [one] = body["results"]
    assert (one["outcome"], one["code"], one["why"]) == ("adopted", None, None)
    assert body["stoppedAt"] is None and body["revision"] == load_work(seeded)["revision"]
    assert one["item"] == _assert_adopted(seeded, item_id, kind)
    [point] = _points(seeded)
    assert body["historyVersionId"] == point["id"]
    # 当天第一次改动前那个点由入口自己打（中间件不管这条路由），打在「应用变更前」之前。
    assert [one["source"] for one in list_versions(seeded)][-2:] in (["session", "before-apply"], ["before-apply", "session"])

    undone = client.post(f"/change-items/{item_id}/undo")
    assert undone.status_code == 200, undone.text
    answer = undone.json()
    assert (answer["outcome"], answer["code"], answer["why"]) == ("reverted", None, None)
    assert KINDS[kind][1](load_work(seeded)), "撤回以后删的那一个回来了"
    assert answer["item"]["status"] == "pending" and get_item(seeded, item_id)["status"] == "pending"  # type: ignore[index]
    [revert_point] = _points(seeded, "before-revert")
    assert answer["historyVersionId"] == revert_point["id"]


# —— AI 那一路（`decide_proposals`） ——

def _scripted(steps: Sequence[Any], before: Callable[[], None] | None = None) -> Any:
    """每被问一次按次序出一步：一组工具调用或一句话；稿子用完了说「好的。」。`before`：出第一步之前先做的那件事（切书……）。"""
    from pydantic_ai.models.function import DeltaToolCall, FunctionModel

    cursor = 0

    async def stream(_messages: Any, _info: Any) -> AsyncIterator[Any]:
        nonlocal cursor
        if cursor == 0 and before is not None:
            before()
        step = steps[cursor] if cursor < len(steps) else "好的。"
        cursor += 1
        if isinstance(step, str):
            yield step
            return
        yield {index: DeltaToolCall(name=name, json_args=json.dumps(args, ensure_ascii=False)) for index, (name, args) in enumerate(step)}

    return FunctionModel(stream_function=stream)


def _decide(*pairs: tuple[str, str]) -> list[tuple[str, dict[str, Any]]]:
    return [("decide_proposals", {"decisions": [{"item_id": item_id, "decision": decision} for item_id, decision in pairs]})]


def _say(client: TestClient, monkeypatch: pytest.MonkeyPatch, steps: Sequence[Any], *, can_decide: bool = False,
         before: Callable[[], None] | None = None) -> None:
    model = _scripted(steps, before)
    monkeypatch.setattr(agent_module, "configured_model", lambda: model)
    forwarded: dict[str, Any] = {"contextText": "", **({"canDecide": True} if can_decide else {})}
    response = client.post(
        "/agent/chat", headers={"x-agent-thread-id": THREAD, "x-agent-focus": json.dumps(FOCUS)},
        json={"threadId": THREAD, "runId": f"run-{time.monotonic_ns()}",
              "messages": [{"id": f"m-{time.monotonic_ns()}", "role": "user", "content": "可以，就这个"}],
              "tools": [], "context": [], "forwardedProps": forwarded},
    )
    assert response.status_code == 200, response.text
    assert "RUN_ERROR" not in response.text, response.text[-1500:]


def _decided(package: Path) -> list[dict[str, Any]]:
    """这条对话里最后那一次 `decide_proposals` 回给模型的每一条。"""
    conn = sqlite3.connect(package / "collab.sqlite3")
    try:
        row = conn.execute(
            "SELECT t.result_json FROM tool_call t JOIN round r ON r.id=t.round_id WHERE r.thread_id=? AND t.tool_name='decide_proposals' "
            "ORDER BY r.created_at DESC, r.rowid DESC, t.id DESC LIMIT 1", (THREAD,),
        ).fetchone()
    finally:
        conn.close()
    assert row is not None, "decide_proposals 没调到"
    return cast(list[dict[str, Any]], json.loads(row[0])["results"])


ADOPTED_LINES = {
    "beat.remove": "已采纳：删掉了节拍「旧档」（正文不动；能撤回）",
    # 删时间点连带的数（单 18 fe 报的后端那一处，H1 跟进单顺带）：「三年前」上钉着一个计划节点、一处对应正文。~~None~~：原来只说「删掉了时间点「X」（能撤回）」。
    "time.point.remove": "已采纳：删掉了时间点「三年前」（连带清空 1 个计划节点的对应时间、1 处对应正文的对应时间；能撤回）",
    "plan.node.remove": "（连带 1 个下级节点、2 处对应正文；能撤回）",
    "relation.remove": None,
    "card.remove": "（连带 2 张关系卡；能撤回）",
    "plan.node.ref.remove": "的一处对应正文（能撤回）",
}


@pytest.mark.parametrize("kind", KIND_IDS)
def test_decide_proposals_adopts_each_kind_on_the_backend_without_the_page(
    kind: str, seeded: Path, client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    item_id = _propose(seeded, kind)
    impact = chapter_delete_impact(seeded, "c2") if kind == "chapter.remove" else None

    # 不带 `canDecide`：老路在这里当场回「这一轮不是从界面上发的」；名单里的类不走老路。
    _say(client, monkeypatch, [_decide((item_id, "adopt"))])

    [one] = _decided(seeded)
    assert one["outcome"] == "adopted", one
    message = str(one["message"])
    assert message.startswith("已采纳：删掉了") and message.endswith("能撤回）"), message
    if impact is not None:
        parts = [f"{impact['beats']} 个节拍"] if impact["beats"] else []
        parts += [f"{impact['textRefs']} 处对应正文"] if impact["textRefs"] else []
        assert f"（连带 {'、'.join(parts)}；能撤回）" in message, message
    elif ADOPTED_LINES[kind] is not None:
        assert str(ADOPTED_LINES[kind]) in message, message
    _assert_adopted(seeded, item_id, kind)
    assert len(_points(seeded)) == 1


def _stand_in_adopts(client: TestClient, monkeypatch: pytest.MonkeyPatch, item_id: str) -> dict[str, Any]:
    """全自动替身走一步（真 `POST …/auto-step`，替身是照稿子回的 `FunctionModel`），拍板「采纳 `item_id`」；回那一条的结局（`AdoptResult` 的形状）。"""
    from pydantic_ai.messages import ModelMessage, ModelResponse, ToolCallPart
    from pydantic_ai.models.function import AgentInfo, FunctionModel

    output = {"decisions": [{"itemId": item_id, "decision": "adopt"}], "next": {"kind": "stop", "reason": "做完了"}}

    def stand_in(_messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        return ModelResponse(parts=[ToolCallPart(tool_name=info.output_tools[0].name, args=output)])

    monkeypatch.setattr(agent_module, "configured_model", lambda *_: FunctionModel(function=stand_in))
    response = client.post(f"/agent/threads/{THREAD}/auto-step",
                           json={"goal": "删掉旧交那条关系", "runId": f"auto-{time.monotonic_ns()}", "step": 1, "maxSteps": None, "agentChoice": None})
    assert response.status_code == 200, response.text
    [decision] = response.json()["decisions"]
    return cast(dict[str, Any], decision["result"])


def _drift_relation(client: TestClient, seeded: Path) -> tuple[str, list[str]]:
    """提议删掉关系 rel2，之后作者给它改了分类：后端判成 drifted。回（那一条，改完那一刻的作品库）。"""
    item_id = _propose(seeded, "relation.remove")
    assert client.patch("/relations/rel2", json={"type": "旧交"}).status_code == 200
    return item_id, _dump(seeded)


def test_the_button_needs_the_author_to_have_seen_a_drifted_one(seeded: Path, client: TestClient) -> None:
    first, before = _drift_relation(client, seeded)
    # 按钮那一路，按下那一刻卡上是「能应用」：不写，回 stale（同前端 STALE_SENTENCE）。
    stale = _adopt(client, first, seen={first: {"outcome": "ready"}})
    assert (stale["results"][0]["code"], stale["results"][0]["why"]) == ("stale", adopt.STALE)
    # 没给 seen 的当 ready 看。
    assert _adopt(client, first)["results"][0]["code"] == "stale"
    assert _dump(seeded) == before and _points(seeded) == []


def test_ai_does_not_adopt_a_drifted_one_and_says_the_author_has_to_look(
    seeded: Path, client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """作者 11-03 定 D-1：AI 替作者采纳时「原文已变」的不写，回 `needs_author` 那一句，模型原样收到；书一个字不动、条目照旧待处理。之后作者自己对着
    「原文已变」按「覆盖应用」照写。~~AI 那一路照写，回给模型那一句说「原文已变，照现在的原文写了」（CONTROL 11-01 定第 5 条）~~。"""
    first, before = _drift_relation(client, seeded)
    _say(client, monkeypatch, [_decide((first, "adopt"))])
    [one] = _decided(seeded)
    assert (one["outcome"], one["message"]) == ("not_adopted", f"没采纳：{adopt.NEEDS_AUTHOR}"), one
    assert _dump(seeded) == before and _points(seeded) == []
    item = get_item(seeded, first)
    assert item is not None and item["status"] == "pending"

    pressed = _adopt(client, first, seen={first: {"outcome": "drifted"}})
    assert pressed["results"][0]["outcome"] == "adopted", pressed
    _assert_adopted(seeded, first, "relation.remove")


def test_the_stand_in_does_not_adopt_a_drifted_one_either(
    seeded: Path, client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """替身（`by="auto"`）同 AI：「原文已变」的不写、回 `needs_author`；之后作者按「覆盖应用」照写。没改过的照旧采纳（`test_auto_step_calls_adopt_items…`）。"""
    _say(client, monkeypatch, ["先说一句。"])  # 这条对话得先有一轮
    first, before = _drift_relation(client, seeded)
    result = _stand_in_adopts(client, monkeypatch, first)
    assert (result["outcome"], result["code"], result["why"]) == ("refused", "needs_author", adopt.NEEDS_AUTHOR), result
    assert _dump(seeded) == before and _points(seeded) == []
    item = get_item(seeded, first)
    assert item is not None and item["status"] == "pending"

    pressed = _adopt(client, first, seen={first: {"outcome": "drifted"}})
    assert pressed["results"][0]["outcome"] == "adopted", pressed
    _assert_adopted(seeded, first, "relation.remove")


def test_the_stand_in_list_says_which_ones_drifted_and_null_where_the_backend_cannot_tell(seeded: Path, client: TestClient) -> None:
    """替身的待处理清单那一格 `drifted`：全部 69 类收官（order-adopt-b6）后，所有提议类（含 `chapter.merge`）照后端判的给真值（改过的 True、没改的 False），
    只剩老库未知类给 `None`；简报里改过的那一条带「原文已变」那一句（`auto_step.DRIFTED_LINE`）。"""
    from backend import auto_step

    drifted, _ = _drift_relation(client, seeded)
    untouched = _propose(seeded, "chapter.remove")
    merged = str(agent_tools.propose_chapter_merge(str(seeded), THREAD, _round(), ["c1", "c2"], "c1", "r")["item"]["id"])
    legacy = str(append_item(seeded, thread_id=THREAD, round_id=_round(), kind="legacy.unknown", target={}, payload={}, rationale="r", base={})["id"])
    pending = {one["id"]: one for one in auto_step.pending_proposals(str(seeded), THREAD)}
    assert (pending[drifted]["drifted"], pending[untouched]["drifted"], pending[merged]["drifted"], pending[legacy]["drifted"]) == (True, False, False, None)
    lines = auto_step.brief(goal="g", step=1, max_steps=None, rounds=[], directions=[], pending=list(pending.values())).splitlines()
    assert [line for line in lines if auto_step.DRIFTED_LINE in line] == [line for line in lines if f"id={drifted}" in line]


def test_the_stand_in_still_adopts_one_that_did_not_change(seeded: Path, client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    _say(client, monkeypatch, ["先说一句。"])
    item_id = _propose(seeded, "relation.remove")
    assert _stand_in_adopts(client, monkeypatch, item_id)["outcome"] == "adopted"
    _assert_adopted(seeded, item_id, "relation.remove")


def test_the_button_writes_a_drifted_one_when_the_author_pressed_it_on_the_drifted_card(seeded: Path, client: TestClient) -> None:
    item_id = _propose(seeded, "relation.remove")
    assert client.patch("/relations/rel2", json={"type": "旧交"}).status_code == 200
    body = _adopt(client, item_id, seen={item_id: {"outcome": "drifted"}})
    assert body["results"][0]["outcome"] == "adopted", body
    _assert_adopted(seeded, item_id, "relation.remove")


# —— 采纳不了：书一个字不动 ——

def _refusal_case(name: str, package: Path, client: TestClient) -> tuple[str, Callable[[], None] | None]:
    """造出 `name` 那一种采纳不了的情形，回（要采纳的那一条，撤掉情形的那一下）。"""
    item_id = _propose(package, "chapter.remove")
    if name == "missing":
        return "no-such-item", None
    if name == "not_pending":
        update_status(package, item_id, "rejected")
        return item_id, None
    if name == "locked":
        toggle_lock(package, "chapter", "c2")
        return item_id, None
    if name == "readonly":
        set_global_lock(package, True)
        return item_id, None
    if name == "migration_busy":
        assert data_migration._RUN_LOCK.acquire(blocking=False)
        return item_id, data_migration._RUN_LOCK.release
    if name == "target_missing":
        assert client.delete("/chapters/c2").status_code == 200
        return item_id, None
    raise AssertionError(name)


REFUSALS = {
    "missing": adopt.MISSING,
    "not_pending": "已经有结论了（已拒绝）",
    "locked": "已经由作者锁定（定版）",
    "readonly": adopt.READONLY,
    "migration_busy": adopt.MIGRATION_BUSY,
    "target_missing": "这一章已经不在了",
}


@pytest.mark.parametrize("name", sorted(REFUSALS))
def test_a_refused_adoption_on_the_button_route_leaves_the_book_untouched_and_says_why(
    name: str, seeded: Path, client: TestClient,
) -> None:
    item_id, undo = _refusal_case(name, seeded, client)
    before, points = _dump(seeded), len(list_versions(seeded))
    try:
        [one] = _adopt(client, item_id)["results"]
    finally:
        if undo is not None:
            undo()
    assert (one["outcome"], one["code"]) == ("refused", name)
    assert REFUSALS[name] in str(one["why"]), one["why"]
    assert _dump(seeded) == before, "采纳不了，书一个字都不许动"
    assert len(list_versions(seeded)) == points, "判不过的一个点都不多打（连当天第一次改动前那个也不打）"
    if name != "missing":
        assert get_item(seeded, item_id)["status"] == ("rejected" if name == "not_pending" else "pending")  # type: ignore[index]


# AI 那一路：找不到、已经有结论、锁着这三种 `decide_proposals` 自己先挡（`_decide_one`，同老路），说的是它那一句；迁移中、判不过是
# `adopt_items` 挡的，说的是入口那一句。只读锁定那一轮根本不给这个工具（`_global_lock_tools`），入口那一道给替身那一路（全自动的几轮
# 不管书里存的是哪一档），见 `test_the_stand_in_path_refuses_in_readonly`。
AI_REFUSALS = {
    "missing": "找不到这一条提议",
    "not_pending": "这一条已经有结论了（已拒绝）",
    "locked": "已经由作者锁定（定版）",
    "migration_busy": f"没采纳：{adopt.MIGRATION_BUSY}",
    "target_missing": "没采纳：这一章已经不在了",
}


@pytest.mark.parametrize("name", sorted(AI_REFUSALS))
def test_a_refused_adoption_through_decide_proposals_leaves_the_book_untouched_and_says_why(
    name: str, seeded: Path, client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    item_id, undo = _refusal_case(name, seeded, client)
    before = _dump(seeded)
    try:
        _say(client, monkeypatch, [_decide((item_id, "adopt"))])
    finally:
        if undo is not None:
            undo()
    [one] = _decided(seeded)
    assert one["outcome"] in {"not_adopted", "skipped"} and AI_REFUSALS[name] in str(one["message"]), one
    assert _dump(seeded) == before, "采纳不了，书一个字都不许动"
    assert _points(seeded) == []


def test_the_stand_in_path_refuses_in_readonly(seeded: Path) -> None:
    item_id = _propose(seeded, "chapter.remove")
    set_global_lock(seeded, True)
    before = _dump(seeded)
    one = adopt.adopt_items(seeded, THREAD, [item_id], by="auto").results[0]
    assert (one.outcome, one.code, one.why) == ("refused", "readonly", adopt.READONLY)
    assert _dump(seeded) == before and _points(seeded) == []


def test_the_ai_round_refuses_when_the_author_switched_books_meanwhile(
    seeded: Path, client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    item_id = _propose(seeded, "chapter.remove")
    before = _dump(seeded)

    def switch() -> None:
        # 这一轮跑着的时候别的标签页切了书（`POST /packages/select` 会把代次加一）。
        app = cast(Any, client.app)
        app.state.package_generation += 1

    _say(client, monkeypatch, [_decide((item_id, "adopt"))], before=switch)
    [one] = _decided(seeded)
    assert one["outcome"] == "not_adopted" and adopt.PACKAGE_SWITCHED in str(one["message"]), one
    assert _dump(seeded) == before and get_item(seeded, item_id)["status"] == "pending"  # type: ignore[index]


def test_an_unrecognised_one_is_refused_on_both_paths(seeded: Path, client: TestClient) -> None:
    # 认不出的形状（chapterId 空串）：判定交 unrecognised，不写。记清单那一道不管 payload 的形状，直接记一条。
    from backend.change_set import append_item
    item = append_item(seeded, thread_id=THREAD, round_id=_round(), kind="chapter.remove", target={"chapterId": "c2"},
                       payload={"chapterId": ""}, rationale="r", base={"title": "x", "volumeId": "v1"})
    before = _dump(seeded)
    [one] = _adopt(client, str(item["id"]))["results"]
    assert (one["code"], one["why"]) == ("unrecognised", adopt.UNRECOGNISED)
    assert _dump(seeded) == before


# —— 撤回不了 ——

def test_undo_is_refused_when_the_spot_changed_after_the_adoption(seeded: Path, client: TestClient) -> None:
    item_id = _propose(seeded, "chapter.remove")
    assert _adopt(client, item_id)["results"][0]["outcome"] == "adopted"
    # 采纳之后作者把 c3 挪到了第二卷：第一卷那一组的先后和墓碑记的不一样了（`tombstone.validate_chapter`）。
    assert client.put("/chapters/c3/location", json={"volumeId": "v2", "orderedSiblingIds": ["c7", "c8", "c3"]}).status_code == 200
    before, points = _dump(seeded), len(list_versions(seeded))

    answer = client.post(f"/change-items/{item_id}/undo").json()
    assert (answer["outcome"], answer["code"], answer["why"]) == ("refused", "modified", adopt.UNDO_MODIFIED)
    assert answer["historyVersionId"] is None
    assert _dump(seeded) == before and len(list_versions(seeded)) == points
    assert get_item(seeded, item_id)["status"] == "adopted"  # type: ignore[index]


def test_undo_says_modified_when_the_restore_itself_conflicts(seeded: Path, client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    """判过了、写回那一步在自己的事务里又判出对不上（`RestoreConflict`）：照样是「已经修改」，书不动。"""
    item_id = _propose(seeded, "beat.remove")
    assert _adopt(client, item_id)["results"][0]["outcome"] == "adopted"
    from backend import tombstone as tombstone_module

    def conflict(*_: Any) -> Any:
        raise tombstone_module.RestoreConflict(["sibling order changed"])

    monkeypatch.setattr(tombstone_module, "restore_tombstone", conflict)
    before = _dump(seeded)
    answer = client.post(f"/change-items/{item_id}/undo").json()
    assert (answer["outcome"], answer["code"]) == ("refused", "modified")
    assert _dump(seeded) == before and get_item(seeded, item_id)["status"] == "adopted"  # type: ignore[index]


# —— 历史点 ——

def test_the_second_item_of_a_set_reuses_the_point(seeded: Path, client: TestClient) -> None:
    round_id = _round()
    first = _propose(seeded, "chapter.remove", round_id)
    second = _propose(seeded, "relation.remove", round_id)  # 不挑 c2 里的节拍：删 c2 时它跟着没了
    assert get_item(seeded, first)["setId"] == get_item(seeded, second)["setId"]  # type: ignore[index]

    one = _adopt(client, first, batch=[first, second])
    two = _adopt(client, second, batch=[second])
    assert one["results"][0]["outcome"] == two["results"][0]["outcome"] == "adopted"
    [point] = _points(seeded)
    assert one["historyVersionId"] == two["historyVersionId"] == point["id"]
    # 名字照这一趟要应用的那几条拼（「……等 2 条」）。
    assert "等 2 条" in point["label"], point["label"]


def _fail_once(monkeypatch: pytest.MonkeyPatch, kind: str) -> None:
    real = adopt.ADOPT_KINDS[kind]
    calls = {"n": 0}

    def write(package: str, apply: Any) -> Any:
        calls["n"] += 1
        if calls["n"] == 1:
            raise PackageError("disk said no")
        return real.write(package, apply)

    monkeypatch.setitem(adopt.ADOPT_KINDS, kind, adopt.AdoptKind(write, real.impact))


def test_a_failed_write_retried_on_an_unchanged_book_reuses_the_point(seeded: Path, client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    item_id = _propose(seeded, "chapter.remove")
    _fail_once(monkeypatch, "chapter.remove")
    before = _dump(seeded)
    failed = _adopt(client, item_id)
    assert (failed["results"][0]["code"], failed["results"][0]["why"]) == ("write_failed", adopt.WRITE_FAILED)
    assert _dump(seeded) == before and get_item(seeded, item_id)["status"] == "pending"  # type: ignore[index]
    [point] = _points(seeded)

    again = _adopt(client, item_id)
    assert again["results"][0]["outcome"] == "adopted"
    assert [one["id"] for one in _points(seeded)] == [point["id"]] and again["historyVersionId"] == point["id"]


def test_a_failed_write_retried_after_another_change_takes_a_new_point(seeded: Path, client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    item_id = _propose(seeded, "chapter.remove")
    _fail_once(monkeypatch, "chapter.remove")
    assert _adopt(client, item_id)["results"][0]["code"] == "write_failed"
    [first] = _points(seeded)
    # 两次之间作者改了一处不相干的地方：revision 动了，另打一个（宁可多存一份，设计 5.1）。
    assert client.put("/cards/concept/k3/text", json={"timePointId": None, "text": "又改了一句。"}).status_code == 200

    again = _adopt(client, item_id)
    assert again["results"][0]["outcome"] == "adopted"
    points = _points(seeded)
    assert len(points) == 2 and again["historyVersionId"] == points[0]["id"] != first["id"]  # `list_versions` 新的在前


# —— 并发 ——

def test_ai_and_the_button_adopting_the_same_item_at_once_adopt_it_once(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    item_id = _propose(seeded, "chapter.remove")
    real = adopt.ADOPT_KINDS["chapter.remove"]
    entered = threading.Event()

    def slow(package: str, apply: Any) -> Any:
        entered.set()
        time.sleep(0.3)  # 第一条在写的这一阵，第二条到了
        return real.write(package, apply)

    monkeypatch.setitem(adopt.ADOPT_KINDS, "chapter.remove", adopt.AdoptKind(slow, real.impact))
    outcomes: dict[str, adopt.AdoptOutcome] = {}

    def run(by: adopt.By) -> None:
        outcomes[by] = adopt.adopt_items(seeded, THREAD if by == "ai" else None, [item_id], by=by)

    ai = threading.Thread(target=run, args=("ai",))
    ai.start()
    assert entered.wait(5)
    button = threading.Thread(target=run, args=("author",))
    button.start()
    ai.join(60)
    button.join(60)
    assert outcomes["ai"].results[0].outcome == "adopted"
    late = outcomes["author"].results[0]
    assert (late.outcome, late.code, late.why) == ("refused", "not_pending", "已经有结论了（已采纳）")
    assert len(_points(seeded)) == 1


def test_a_write_that_skips_the_lock_and_lands_between_the_write_and_the_record_is_not_overwritten(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """不经过采纳锁的一笔改结论（11-02 起产品里改待处理条目的写都拿锁，见下一条；还剩的是另一个进程开着同一本书——锁是进程内的——或者以后
    哪一条路忘了拿锁）恰好落在后端写完书、还没记账的那一下：记账只认 pending，那一个不被盖掉，照实回 `record_failed`。这里直接调
    `update_status` 扮那一笔。"""
    item_id = _propose(seeded, "chapter.remove")
    real = adopt.ADOPT_KINDS["chapter.remove"]

    def write_then_author_rejects(package: str, apply: Any) -> Any:
        receipt = real.write(package, apply)
        update_status(package, item_id, "rejected")
        return receipt

    monkeypatch.setitem(adopt.ADOPT_KINDS, "chapter.remove", adopt.AdoptKind(write_then_author_rejects, real.impact))
    outcome = adopt.adopt_items(seeded, THREAD, [item_id], by="ai")
    one = outcome.results[0]
    assert (one.outcome, one.code) == ("refused", "record_failed")
    assert one.why == "作品已经改了，可没记成已采纳：作者那边刚好先有了结论（已拒绝）"
    item = get_item(seeded, item_id)
    assert item is not None and item["status"] == "rejected" and item["application"] is None


def test_a_write_from_outside_the_lock_inside_the_record_step_is_caught_by_the_conditional_update(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """「只认 pending」的两道：`update_status` 开头先看现状，再是 `UPDATE … AND status='pending'`。后一道管的是开头那一下读完、真改之前那一点
    空当——一笔不经锁的写（另一个进程开着同一本书）恰好落在这里。删除类在这两步之间要读一次墓碑（核记录里的墓碑对不对），就在那一下插进
    那一笔：带条件写一个字不动，照实回 `record_failed`，那一个不被盖掉。"""
    from backend import tombstone as tombstone_module

    item_id = _propose(seeded, "chapter.remove")
    real_get = tombstone_module.get

    def get_and_someone_rejects(package: str, tombstone_id: str) -> Any:
        found = real_get(package, tombstone_id)
        update_status(package, item_id, "rejected")
        return found

    monkeypatch.setattr(tombstone_module, "get", get_and_someone_rejects)
    one = adopt.adopt_items(seeded, None, [item_id], by="author").results[0]
    assert (one.outcome, one.code) == ("refused", "record_failed"), one
    item = get_item(seeded, item_id)
    assert item is not None and item["status"] == "rejected" and item["application"] is None


def _while_adopting(seeded: Path, monkeypatch: pytest.MonkeyPatch, act: Callable[[str], Any]) -> tuple[str, adopt.AdoptOutcome, dict[str, Any]]:
    """后端采纳一条删章；写书那一下，另一个线程做 `act(条目 id)`（作者那边的一笔），给它 1 秒。拿采纳锁的写这 1 秒里进不来，要等这一趟走完。
    回（条目 id，采纳的结局，{"early": act 是不是在采纳走完之前就做完了, "answer": act 的回包}）。"""
    item_id = _propose(seeded, "chapter.remove")
    real = adopt.ADOPT_KINDS["chapter.remove"]
    box: dict[str, Any] = {}

    def write(package: str, apply: Any) -> Any:
        worker = threading.Thread(target=lambda: box.__setitem__("answer", act(item_id)))
        worker.start()
        worker.join(1.0)
        box["early"], box["worker"] = not worker.is_alive(), worker
        return real.write(package, apply)

    monkeypatch.setitem(adopt.ADOPT_KINDS, "chapter.remove", adopt.AdoptKind(write, real.impact))
    outcome = adopt.adopt_items(seeded, None, [item_id], by="author")
    # 只防挂死，不是量快慢：机器忙时（整套 pytest 比平时慢五倍，12-23）~~10 秒~~ 等不到那一笔走完。
    box["worker"].join(60)
    assert not box["worker"].is_alive()
    return item_id, outcome, box


def test_the_author_rejecting_while_the_ai_adopts_waits_and_hears_it_was_adopted(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """CONTROL 11-02：作者点「放弃」（`PATCH …/status`）落在采纳写书和记账之间——排在这一趟后面，拿到「已经有结论了（已采纳）」，条目已采纳、
    书里那一章删了，两边对得上。"""
    client = TestClient(create_app(seeded))
    item_id, outcome, box = _while_adopting(seeded, monkeypatch, lambda one: client.patch(f"/change-items/{one}/status", json={"status": "rejected"}))
    assert not box["early"], "放弃没等那一趟采纳走完就做完了"
    assert outcome.results[0].outcome == "adopted"
    answer = box["answer"]
    assert answer.status_code == 409 and answer.json() == {"error": "not_pending", "detail": "已经有结论了（已采纳）"}
    _assert_adopted(seeded, item_id, "chapter.remove")


def _decide_reject(seeded: Path, item_id: str) -> Any:
    deps = agent_module.AgentDeps(work=load_work(seeded), now_time_id=None, focus={}, package=str(seeded), thread_id=THREAD, round_id=_round())
    import asyncio
    return asyncio.run(agent_module._decide_one(deps, agent_module.DecisionArg(item_id=item_id, decision="reject"), set()))


# 别的拿采纳锁的写：一样排在那一趟后面（`adopt.book_lock` 上那张单子）。每一条：（怎么做那一笔，做完之后这一条该是什么样）。
LOCKED_WRITERS: dict[str, Callable[[TestClient, Path, str], Any]] = {
    "patch-adopted": lambda client, seeded, one: client.patch(f"/change-items/{one}/status", json={"status": "adopted"}),
    "reject-versions": lambda client, seeded, one: client.post(f"/change-items/{one}/reject-versions"),
    "revert": lambda client, seeded, one: client.post(f"/change-items/{one}/revert"),
    "payload": lambda client, seeded, one: client.patch(f"/change-items/{one}/payload", json={"payload": {"chapterId": "c2"}}),
    "payload-reset": lambda client, seeded, one: client.post(f"/change-items/{one}/payload/reset"),
    "delete-thread": lambda client, seeded, one: client.delete(f"/agent/threads/{THREAD}"),
    "decide-reject": lambda client, seeded, one: _decide_reject(seeded, one),
}


@pytest.mark.parametrize("name", sorted(LOCKED_WRITERS))
def test_every_other_writer_of_pending_items_waits_for_the_adoption(name: str, seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    client = TestClient(create_app(seeded))
    item_id, outcome, box = _while_adopting(seeded, monkeypatch, lambda one: LOCKED_WRITERS[name](client, seeded, one))
    assert not box["early"], f"{name} 没等那一趟采纳走完就做完了"
    assert outcome.results[0].outcome == "adopted", outcome.results[0]
    item = get_item(seeded, item_id)
    if name == "revert":
        # 撤回那一笔排在后面，见到的已经是已采纳：照老路把条目放回待处理（书由前端那一步写回，这里不管）。
        assert item is not None and item["status"] == "pending"
    elif name == "delete-thread":
        assert box["answer"].status_code in {200, 404}
    else:
        assert item is not None and item["status"] == "adopted", (name, item)
    if name == "decide-reject":
        assert box["answer"]["outcome"] == "skipped" and "已采纳" in box["answer"]["message"], box["answer"]


# —— 一份实现（模块探针） ——

@pytest.fixture
def adopt_spy(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, str]]:
    """把真的 `adopt.adopt_items` 包一层：谁调了（by），调的哪一条。三条路调的要是这一个函数，不是一份副本。"""
    calls: list[tuple[str, str]] = []
    real = adopt.adopt_items

    def spy(package: Any, thread_id: Any, item_ids: Sequence[str], **kwargs: Any) -> adopt.AdoptOutcome:
        calls.extend((str(kwargs["by"]), item_id) for item_id in item_ids)
        return real(package, thread_id, item_ids, **kwargs)

    monkeypatch.setattr(adopt, "adopt_items", spy)
    return calls


def test_the_button_route_calls_adopt_items(seeded: Path, client: TestClient, adopt_spy: list[tuple[str, str]]) -> None:
    item_id = _propose(seeded, "beat.remove")
    assert _adopt(client, item_id)["results"][0]["outcome"] == "adopted"
    assert adopt_spy == [("author", item_id)]


def test_decide_proposals_calls_adopt_items(
    seeded: Path, client: TestClient, monkeypatch: pytest.MonkeyPatch, adopt_spy: list[tuple[str, str]],
) -> None:
    item_id = _propose(seeded, "beat.remove")
    _say(client, monkeypatch, [_decide((item_id, "adopt"))])
    assert _decided(seeded)[0]["outcome"] == "adopted"
    assert adopt_spy == [("ai", item_id)]


@pytest.fixture
def writes_spy(monkeypatch: pytest.MonkeyPatch) -> list[tuple[str, str]]:
    """把真的 `adopt._writes` 包一层：谁问的（by），判成什么。AI、替身两条路挡「原文已变」的要是这一道，不是各写一份（作者 11-03 定 D-1）。"""
    calls: list[tuple[str, str]] = []
    real = adopt._writes

    def spy(verdict: Any, seen: Any, by: Any, kind: str) -> tuple[bool, str | None, str | None]:
        answer = real(verdict, seen, by, kind)
        calls.append((str(by), str(answer[1])))
        return answer

    monkeypatch.setattr(adopt, "_writes", spy)
    return calls


def test_ai_and_the_stand_in_are_both_stopped_by_the_one_writes_gate(
    seeded: Path, client: TestClient, monkeypatch: pytest.MonkeyPatch, writes_spy: list[tuple[str, str]],
) -> None:
    _say(client, monkeypatch, ["先说一句。"])
    first, _ = _drift_relation(client, seeded)
    _say(client, monkeypatch, [_decide((first, "adopt"))])
    assert _stand_in_adopts(client, monkeypatch, first)["code"] == "needs_author"
    assert writes_spy == [("ai", "needs_author"), ("auto", "needs_author")]


def test_auto_step_calls_adopt_items_and_hands_the_result_back(
    seeded: Path, client: TestClient, monkeypatch: pytest.MonkeyPatch, adopt_spy: list[tuple[str, str]],
) -> None:
    from pydantic_ai.messages import ModelMessage, ModelResponse, ToolCallPart
    from pydantic_ai.models.function import AgentInfo, FunctionModel

    _say(client, monkeypatch, ["先说一句。"])  # 这条对话得先有一轮
    item_id = _propose(seeded, "chapter.remove")
    # 第 6 批收官（order-adopt-b6）：chapter.merge 也归后端采纳；选在另一卷 v2、不与删 v1 的 c2 冲突的 c7、c8 合并，两条都在回包前经 adopt_items 写完。
    merged = agent_tools.propose_chapter_merge(str(seeded), THREAD, _round(), ["c7", "c8"], "c7", "r")
    merged_id = str(merged["item"]["id"])
    output = {"decisions": [{"itemId": item_id, "decision": "adopt"}, {"itemId": merged_id, "decision": "adopt"}],
              "next": {"kind": "stop", "reason": "做完了"}}

    def stand_in(_messages: list[ModelMessage], info: AgentInfo) -> ModelResponse:
        return ModelResponse(parts=[ToolCallPart(tool_name=info.output_tools[0].name, args=output)])

    monkeypatch.setattr(agent_module, "configured_model", lambda *_: FunctionModel(function=stand_in))
    response = client.post(f"/agent/threads/{THREAD}/auto-step",
                           json={"goal": "删掉第二章并合并七八章", "runId": "auto-1", "step": 1, "maxSteps": None, "agentChoice": None})
    assert response.status_code == 200, response.text
    decisions = {one["itemId"]: one for one in response.json()["decisions"]}
    assert adopt_spy == [("auto", item_id), ("auto", merged_id)]
    assert decisions[item_id]["result"]["outcome"] == "adopted" and decisions[item_id]["result"]["item"]["status"] == "adopted"
    assert decisions[merged_id]["result"]["outcome"] == "adopted" and decisions[merged_id]["result"]["item"]["status"] == "adopted"
    _assert_adopted(seeded, item_id, "chapter.remove")
    merged_stored = get_item(seeded, merged_id)
    assert merged_stored is not None and merged_stored["status"] == "adopted" and merged_stored["application"]["kind"] == "chapterMerge"
    assert "c8" not in {c["id"] for c in load_work(seeded)["chapters"]}
    # 记进对话的那一份不带 result。
    [step] = client.get(f"/agent/threads/{THREAD}").json()["rounds"][-1]["autoSteps"]
    assert all("result" not in one or one["result"] is None for one in step["decisions"])


# —— 老库未知 kind 兜底 ——

def test_an_unknown_kind_in_an_old_db_is_refused_immediately_without_waiting(
    seeded: Path, client: TestClient, monkeypatch: pytest.MonkeyPatch, adopt_spy: list[tuple[str, str]],
) -> None:
    """全部 69 类已归后端采纳（order-adopt-b6）；老库里若残存不在 ADOPT_KINDS 里的未知类，按钮路由与 decide_proposals 均立即拒绝、不等前端、不改书。"""
    assert len(adopt.ADOPT_KINDS) == 69
    item = append_item(seeded, thread_id=THREAD, round_id=_round(), kind="legacy.unknown", target={}, payload={}, rationale="r", base={})
    item_id = str(item["id"])
    before = _dump(seeded)

    [one] = _adopt(client, item_id)["results"]
    assert (one["code"], one["why"]) == ("not_on_backend", adopt.NOT_ON_BACKEND)
    _say(client, monkeypatch, [_decide((item_id, "adopt"))])
    [decided] = _decided(seeded)
    assert (decided["outcome"], decided["message"]) == ("not_adopted", f"没采纳：{adopt.NOT_ON_BACKEND}")
    assert _dump(seeded) == before
    assert adopt_spy == [("author", item_id), ("ai", item_id)]


# —— 老书 ——

def test_an_old_collab_database_without_the_point_table_gets_it_on_adoption(seeded: Path, client: TestClient) -> None:
    """11-02 之前那一版建的协作库没有 `adopt_point`（这一批只加这一张表，别的表一样）：采纳时打开就建上，原有的行一个不动。"""
    item_id = _propose(seeded, "chapter.remove")
    path = seeded / "collab.sqlite3"
    old = sqlite3.connect(path)
    old.execute("DROP TABLE adopt_point")
    old.commit()
    tables = [row[0] for row in old.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")]
    rows = old.execute("SELECT id, status FROM change_item ORDER BY id").fetchall()
    old.close()
    assert "adopt_point" not in tables

    assert _adopt(client, item_id)["results"][0]["outcome"] == "adopted"
    after = sqlite3.connect(path)
    try:
        assert after.execute("SELECT COUNT(*) FROM adopt_point").fetchone()[0] == 1
        assert [(row[0], "adopted" if row[0] == item_id else row[1]) for row in rows] == after.execute(
            "SELECT id, status FROM change_item ORDER BY id").fetchall()
    finally:
        after.close()
