"""拆章 / 合章的引用、合章丢章纲和粘段、拖时间点把在场区间弄反（单子 order-be-structure-ops，EXP-BATCH3 单 10 · T4 / T6 + EXP-BATCH4 P3）——后端那一半。

走真路由（`POST /chapters/{id}/split`、`POST /chapters/merge`、`GET` / `PUT /time-nodes/{id}/location…`、`/agent/chat`）。这里的字和格子写死、不读
合同（只动合同红在 `test_structure_ops_contract.py`，只动代码两边都红）。

- 一（T4）：拆 c3（b6 挪走）后，整章引用盖住两半、「从 b6 到章尾」不反、只盖它原来盖的那些字；合 c2 + c3（保留 c3）后，原来整个 c2、整个 c3 的
  两条引用只盖原来那一章那一截。
- 二（T6）：k3、rel1 在场 t1 → t3，把 t1 挪到 sf3 最后（t5 后面）：问出来是这两张；不确认 409（那一句说清确认后对调成什么样）、书逐行不变；只确认
  一张也 409；全确认才挪，那两张登场 / 退场对调、不再颠倒、原样再存一次区间能存（作者 11-05 定 ③ 起止对调）。不会颠倒的直接挪。采纳记录（timePointMove）可以多带一格 `swapped`（当场对调了哪几张卡，撤回那一次挪时前端照它带确认），不带的老记录照旧收，别的多余键照旧 422。AI 那只手（扮前端：不带确认去挪，拿 409 报 needs_author）——不挪，回给模型的是 needs_author 那一句。
- 三（P3）：合 c1 + c2（保留 c1）：交界是两段、c2 的章纲接在 c1 后面、提议的预览说出会去掉 t2、写进书的那一份和预览一样；左边本来以换行结尾的不多补。
"""
from __future__ import annotations

import json
import sqlite3
import threading
import time
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient

import backend.agent as agent_module
from backend import agent_tools, ai_decisions
from backend.adopt import NEEDS_AUTHOR
from backend.app import create_app
from backend.change_set import get_item
from backend.manuscript_structure import utf16_len, utf16_slice
from backend.storage import connect

# 合法的 ULID（Crockford 那一套，没有 I / L / O / U）。
NEW = "01JQ0000000000000000000011"
REF = "01JQ0000000000000000000012"


@pytest.fixture
def client(seeded: Path) -> TestClient:
    return TestClient(create_app(seeded))


def _work(client: TestClient) -> dict[str, Any]:
    response = client.get("/work")
    assert response.status_code == 200, response.text
    return cast(dict[str, Any], response.json())


def _refs(work: dict[str, Any]) -> dict[str, dict[str, Any]]:
    return {ref["id"]: ref for node in work["nodes"] for ref in node["textRefs"]}


def _covered(work: dict[str, Any], ref: dict[str, Any]) -> str:
    """一条对应正文盖住的字：从 from 那一端（那一拍的开头 / 章首）到 to 那一端（那一拍的末尾 / 章尾），跨章就按章的先后接起来（同前端
    `model.spanRange` 照章的先后取的那一段；头尾反了的取不出字）。"""
    chapters = work["chapters"]
    order = [chapter["id"] for chapter in chapters]

    def at(end: str) -> tuple[int, int]:
        chapter = chapters[order.index(ref[end]["chapterId"])]
        beat_id = ref[end]["beatId"]
        if beat_id is None:
            return order.index(chapter["id"]), 0 if end == "from" else utf16_len(chapter["text"])
        beat = next(one for one in chapter["beats"] if one["id"] == beat_id)
        return order.index(chapter["id"]), beat["range"]["start" if end == "from" else "end"]

    (first, start), (last, stop) = at("from"), at("to")
    if first > last:
        return ""
    pieces = []
    for index in range(first, last + 1):
        text = chapters[index]["text"]
        pieces.append(utf16_slice(text, start if index == first else 0, stop if index == last else utf16_len(text)))
    return "".join(pieces)


def _dump(package: Path) -> list[str]:
    with connect(package) as conn:
        return list(conn.iterdump())


# —— 一、拆章 / 合章的引用（T4） ——

def test_a_split_keeps_chapter_end_references_on_the_text_they_covered(seeded: Path, client: TestClient) -> None:
    # n5 上加一条「从 b6 到 c3 章尾」（b6 是 c3 最后一拍，它后面还有一截字不在任何一拍里）。
    added = client.post("/plan-nodes/n5/text-refs", json={"id": REF, "position": 1, "from": {"chapterId": "c3", "beatId": "b6"},
                                                          "to": {"chapterId": "c3", "beatId": None}})
    assert added.status_code == 200, added.text
    before = _work(client)
    covered = {ref_id: _covered(before, _refs(before)[ref_id]) for ref_id in ("ref-n3-1", REF)}
    split = client.post("/chapters/c3/split", json={"offset": 105, "newChapterId": NEW, "newTitle": "第3回 后半"})
    assert split.status_code == 200, split.text
    after = _work(client)
    refs = _refs(after)
    # 整章引用：盖住两半（变异点：照旧只挪节拍那一端，这里还是 c3 → c3，丢了后半章）。
    assert (refs["ref-n3-1"]["from"], refs["ref-n3-1"]["to"]) == ({"chapterId": "c3", "beatId": None}, {"chapterId": NEW, "beatId": None})
    assert _covered(after, refs["ref-n3-1"]) == covered["ref-n3-1"]
    # 「从 b6 到章尾」：不反，只盖它原来盖的那些字（变异点：成了 (新章, b6) → (c3, 章尾)，头尾反了）。
    assert (refs[REF]["from"], refs[REF]["to"]) == ({"chapterId": NEW, "beatId": "b6"}, {"chapterId": NEW, "beatId": None})
    assert _covered(after, refs[REF]) == covered[REF]


def test_a_merge_keeps_chapter_level_references_on_their_own_chapter(seeded: Path, client: TestClient) -> None:
    before = _work(client)
    covered = {ref_id: _covered(before, _refs(before)[ref_id]) for ref_id in ("ref-n2-1", "ref-n3-1")}
    merged = client.post("/chapters/merge", json={"chapterIds": ["c2", "c3"], "keepChapterId": "c3"})
    assert merged.status_code == 200, merged.text
    after = _work(client)
    refs = _refs(after)
    # 原来整个 c2：到 c2 章尾那一端锚到 c2 最后一拍 b3；原来整个 c3：从 c3 章首那一端锚到 c3 第一拍 b4（变异点：不处理这两端，各盖整个合出来的章）。
    assert (refs["ref-n2-1"]["from"], refs["ref-n2-1"]["to"]) == ({"chapterId": "c3", "beatId": None}, {"chapterId": "c3", "beatId": "b3"})
    assert (refs["ref-n3-1"]["from"], refs["ref-n3-1"]["to"]) == ({"chapterId": "c3", "beatId": "b4"}, {"chapterId": "c3", "beatId": None})
    assert _covered(after, refs["ref-n2-1"]) == covered["ref-n2-1"]
    assert _covered(after, refs["ref-n3-1"]) == covered["ref-n3-1"]


# —— 二、拖时间点把在场区间弄反（T6） ——

def _bounded(client: TestClient) -> None:
    """k3（青绫纸）和 rel1 都在场 t1 → t3。"""
    for kind, card_id in (("concept", "k3"), ("relation", "rel1")):
        response = client.patch(f"/cards/{kind}/{card_id}/existence", json={"existsFrom": "t1", "existsUntil": "t3"})
        assert response.status_code == 200, response.text


# 入司夜（t1）挪到青绫案发（sf3）最后、结案前夜（t5）后面：t1 排到 t3 后面。
INVERTING = {"parentId": "sf3", "orderedSiblingIds": ["t3", "t4", "t5", "t1"]}


def _relation_title(client: TestClient) -> str:
    work = _work(client)
    names = {one["id"]: one["title"] for one in work["concepts"]}
    relation = next(one for one in work["relations"] if one["id"] == "rel1")
    return f"{names[relation['aId']]} {'→' if relation['directed'] else '—'} {names[relation['bId']]}"


def test_a_move_that_would_invert_existence_is_named_and_refused_until_confirmed(seeded: Path, client: TestClient) -> None:
    _bounded(client)
    expected = [{"kind": "concept", "id": "k3", "title": "青绫纸"}, {"kind": "relation", "id": "rel1", "title": _relation_title(client)}]
    asked = client.get("/time-nodes/t1/location-impact", params=INVERTING)
    assert asked.status_code == 200, asked.text
    assert asked.json() == {"invertedCards": expected}
    book = _dump(seeded)
    times = {one["id"]: one["title"] for one in _work(client)["timeNodes"]}
    # 不确认：409、书一行不动（变异点：挪时间点不查颠倒，这里 200、t1 挪过去了）。
    refused = client.put("/time-nodes/t1/location", json=INVERTING)
    assert refused.status_code == 409, refused.text
    swapped = "；".join(f"「{card['title']}」的在场区间改成从「{times['t3']}」到「{times['t1']}」" for card in expected)
    assert refused.json() == {
        "error": "card_existence_inverts",
        "detail": f"挪了以后，这几张卡的登场时间会排到退场时间后面（在场区间颠倒）：「青绫纸」、「{expected[1]['title']}」。要挪先确认；确认后{swapped}。",
        "cards": expected,
    }
    assert _dump(seeded) == book
    # 只确认一张：照样 409，书照样不动。
    partly = client.put("/time-nodes/t1/location", json={**INVERTING, "confirmInverted": ["k3"]})
    assert partly.status_code == 409 and partly.json()["cards"] == expected
    assert _dump(seeded) == book
    # 全确认：挪了。
    confirmed = client.put("/time-nodes/t1/location", json={**INVERTING, "confirmInverted": ["k3", "rel1"]})
    assert confirmed.status_code == 200, confirmed.text
    work = _work(client)
    t1 = next(one for one in work["timeNodes"] if one["id"] == "t1")
    assert (t1["parentId"], t1["position"]) == ("sf3", 3)
    # 确认以后那两张登场 / 退场对调：从 t3 到 t1，不再颠倒（变异点：确认后不对调，这里还是 t1 → t3）。
    bounds = {card["id"]: (card["existsFrom"], card["existsUntil"]) for card in [*work["concepts"], *work["relations"]] if card["id"] in {"k3", "rel1"}}
    assert bounds == {"k3": ("t3", "t1"), "rel1": ("t3", "t1")}
    # 原样再存一次区间能存（原来颠倒的时候这里 422「start must not follow its end」）。
    for kind, card_id in (("concept", "k3"), ("relation", "rel1")):
        again = client.patch(f"/cards/{kind}/{card_id}/existence", json={"existsFrom": "t3", "existsUntil": "t1"})
        assert again.status_code == 200, again.text


def test_a_move_that_inverts_nothing_goes_straight_through(seeded: Path, client: TestClient) -> None:
    _bounded(client)
    # t5 挪到 t4 前面：t1 还在 t3 前面，什么都不颠倒。
    move = {"parentId": "sf3", "orderedSiblingIds": ["t3", "t5", "t4"]}
    assert client.get("/time-nodes/t5/location-impact", params=move).json() == {"invertedCards": []}
    moved = client.put("/time-nodes/t5/location", json=move)
    assert moved.status_code == 200, moved.text
    assert next(one for one in _work(client)["timeNodes"] if one["id"] == "t5")["position"] == 1


# 采纳记录（CONTROL 11-05 插的一小笔）：挪的时候当场对调了哪几张卡，撤回那一次挪时前端照它带 confirmInverted、不再弹框。
MOVE_APPLICATION: dict[str, Any] = {
    "kind": "timePointMove", "timeNodeId": "t1",
    "before": {"parentId": "sf2", "siblings": ["t1", "t2", "sf3"]},
    "after": {"parentId": "sf3", "siblings": ["t3", "t4", "t5", "t1"]},
}
SWAPPED = [{"kind": "concept", "id": "k3"}, {"kind": "relation", "id": "rel1"}]


def _confirmed_move_item(seeded: Path, client: TestClient) -> str:
    """一条 time.point.move 提议（t1 挪到 sf3 最后），作者在卡上确认、挪了（两张卡当场对调）：交回提议 id，等着记采纳。"""
    _bounded(client)
    item = agent_tools.propose_time_point_move(str(seeded), "structure-move", "round-move", "t1", "sf3", "t5", "挪到结案前夜后面")
    moved = client.put("/time-nodes/t1/location", json={**INVERTING, "confirmInverted": ["k3", "rel1"]})
    assert moved.status_code == 200, moved.text
    return str(item["item"]["id"])


def _adopt(client: TestClient, item_id: str, application: dict[str, Any]) -> Any:
    return client.patch(f"/change-items/{item_id}/status", json={"status": "adopted", "application": application})


def test_a_move_application_records_the_swapped_cards_and_an_old_one_without_them_still_adopts(seeded: Path, client: TestClient) -> None:
    item_id = _confirmed_move_item(seeded, client)
    # 变异点：采纳记录照旧卡死四格，这里 422 bad_application。
    adopted = _adopt(client, item_id, {**MOVE_APPLICATION, "swapped": SWAPPED})
    assert adopted.status_code == 200, adopted.text
    assert adopted.json()["application"]["swapped"] == SWAPPED
    stored = get_item(seeded, item_id)
    assert stored is not None and stored["status"] == "adopted" and stored["application"]["swapped"] == SWAPPED
    # 老记录（这一格出现之前记的）、没对调的（[]）照旧收。
    for application in (MOVE_APPLICATION, {**MOVE_APPLICATION, "swapped": []}):
        other = agent_tools.propose_time_point_move(str(seeded), "structure-move", "round-old", "t2", "sf3", "t5", "老记录")
        old = _adopt(client, str(other["item"]["id"]), application)
        assert old.status_code == 200, old.text
        assert old.json()["application"] == application


# 多余的那一格给字符串：给真假的话「字符串格」那一道也会拦（`string_fields`），挡不住「多余键一律放行」那一刀。
@pytest.mark.parametrize("bad", [
    {"unexpected": "x"},
    {"swapped": SWAPPED, "unexpected": "x"},
    {"swapped": [{"kind": "concept", "id": "k3", "title": "带名字"}]},
    {"swapped": [{"kind": "plan.node", "id": "n1"}]},
    {"swapped": [{"kind": "concept", "id": ""}]},
    {"swapped": [{"kind": "concept", "id": "k3"}, {"kind": "concept", "id": "k3"}]},
    {"swapped": {"kind": "concept", "id": "k3"}},
    {"swapped": None},
], ids=["extra", "extra-with-swapped", "title", "kind", "empty-id", "duplicate", "not-a-list", "null"])
def test_any_other_extra_key_or_a_bad_swapped_cell_is_still_refused(seeded: Path, client: TestClient, bad: dict[str, Any]) -> None:
    item_id = _confirmed_move_item(seeded, client)
    # 变异点：多余键一律放行（不只放 swapped），「extra」那两种这里 200。
    refused = _adopt(client, item_id, {**MOVE_APPLICATION, **bad})
    assert refused.status_code == 422, refused.text
    stored = get_item(seeded, item_id)
    assert stored is not None and stored["status"] == "pending"


THREAD = "work~01STRUCTUREOPS000000000001"


def _ai_hand_round(seeded: Path, client: TestClient, monkeypatch: pytest.MonkeyPatch, item_id: str,
                   act: Callable[[], None] | None = None) -> tuple[str, int]:
    """AI 照作者的话采纳 `item_id`（名单外的类，前端那只手替它按「应用」）：这里扮那只手——先做 `act`（替它按「应用」那一下），再照 H1 报没成、
    code `needs_author`。交回 decide_proposals 回给模型的那一句和报没成那一次的状态码。"""
    seen: dict[str, Any] = {}

    def frontend() -> None:
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            calls = [call for (_, thread, call) in ai_decisions.waiting_calls() if thread == THREAD]
            if calls:
                if act is not None:
                    act()
                reported = client.post(f"/agent/threads/{THREAD}/decisions/{calls[0]}",
                                       json={"itemId": item_id, "why": "卡上那一句", "code": "needs_author"})
                seen["report"] = reported.status_code
                return
            time.sleep(0.01)

    worker = threading.Thread(target=frontend, daemon=True)
    worker.start()
    from pydantic_ai.models.function import DeltaToolCall, FunctionModel

    turns: Iterator[Any] = iter([[("decide_proposals", {"decisions": [{"item_id": item_id, "decision": "adopt"}]})], "好的。"])

    async def stream(_messages: Any, _info: Any) -> Any:
        step = next(turns, "好的。")
        if isinstance(step, str):
            yield step
            return
        yield {index: DeltaToolCall(name=name, json_args=json.dumps(args, ensure_ascii=False)) for index, (name, args) in enumerate(step)}

    monkeypatch.setattr(agent_module, "configured_model", lambda *_: FunctionModel(stream_function=stream))
    response = client.post("/agent/chat", headers={"x-agent-thread-id": THREAD, "x-agent-focus": "{}", "content-type": "application/json"},
                           json={"threadId": THREAD, "runId": f"run-ai-{item_id}", "messages": [{"id": "m1", "role": "user", "content": "可以，就这样"}],
                                 "tools": [], "context": [], "forwardedProps": {"contextText": "", "canDecide": True}})
    worker.join(15)
    assert response.status_code == 200 and "RUN_ERROR" not in response.text, response.text[-800:]
    conn = sqlite3.connect(seeded / "collab.sqlite3")
    try:
        [result_json] = [row[0] for row in conn.execute(
            "SELECT t.result_json FROM tool_call t JOIN round r ON r.id=t.round_id WHERE r.thread_id=? AND t.tool_name='decide_proposals'",
            (THREAD,))]
    finally:
        conn.close()
    return str(json.loads(result_json)["results"][0]["message"]), int(seen.get("report", 0))


def _backend_decide_round(seeded: Path, client: TestClient, monkeypatch: pytest.MonkeyPatch, item_id: str) -> str:
    """AI 照作者的话采纳名单内的 `item_id`（第 5 批起 `time.point.move` 搬到后端，`decide_proposals` 自己调后端采纳、不等前端那只手）。"""
    from pydantic_ai.models.function import DeltaToolCall, FunctionModel

    turns: Iterator[Any] = iter([[("decide_proposals", {"decisions": [{"item_id": item_id, "decision": "adopt"}]})], "好的。"])

    async def stream(_messages: Any, _info: Any) -> Any:
        step = next(turns, "好的。")
        if isinstance(step, str):
            yield step
            return
        yield {index: DeltaToolCall(name=name, json_args=json.dumps(args, ensure_ascii=False)) for index, (name, args) in enumerate(step)}

    monkeypatch.setattr(agent_module, "configured_model", lambda *_: FunctionModel(stream_function=stream))
    response = client.post("/agent/chat", headers={"x-agent-thread-id": THREAD, "x-agent-focus": "{}", "content-type": "application/json"},
                           json={"threadId": THREAD, "runId": f"run-ai-{item_id}", "messages": [{"id": "m1", "role": "user", "content": "可以，就这样"}],
                                 "tools": [], "context": [], "forwardedProps": {"contextText": "", "canDecide": True}})
    assert response.status_code == 200 and "RUN_ERROR" not in response.text, response.text[-800:]
    conn = sqlite3.connect(seeded / "collab.sqlite3")
    try:
        [result_json] = [row[0] for row in conn.execute(
            "SELECT t.result_json FROM tool_call t JOIN round r ON r.id=t.round_id WHERE r.thread_id=? AND t.tool_name='decide_proposals'",
            (THREAD,))]
    finally:
        conn.close()
    return str(json.loads(result_json)["results"][0]["message"])


# 挪时间点被挡下时回给模型的那一句（CONTROL 11-06；同合同 timeMove.aiHandWhy，这里写死、不读合同）。
TIME_MOVE_WHY = "挪这个时间点会让几张卡的在场区间颠倒（登场时间排到退场时间后面），要作者自己确认；这一条没有写进作品，留给作者"


def test_the_ai_hand_does_not_confirm_and_reports_needs_author(seeded: Path, client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    """AI 照作者的话采纳一条会颠倒的 `time.point.move`（第 5 批搬到后端）：后端不替作者确认，直接拒掉、书不动；回给模型的是挪时间点那一句
    （会让在场区间颠倒、要作者确认），~~H1 那一句（「覆盖应用」）~~。"""
    _bounded(client)
    proposed = agent_tools.propose_time_point_move(str(seeded), THREAD, "round-0", "t1", "sf3", "t5", "挪到案发之后")
    item_id = str(proposed["item"]["id"])
    book = _dump(seeded)
    message = _backend_decide_round(seeded, client, monkeypatch, item_id)
    assert _dump(seeded) == book
    item = get_item(seeded, item_id)
    assert item is not None and item["status"] == "pending"
    # 变异点：time.point.move 照旧回 H1 那一句，这里是「作者在提议之后改过这一处……「覆盖应用」」。
    assert message == f"没采纳：{TIME_MOVE_WHY}"
    assert "覆盖应用" not in message


def test_another_kind_reported_needs_author_still_gets_the_h1_sentence(seeded: Path, client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    """别的类（这里是合章，第 6 批才搬、仍由前端那只手替它按；~~挪章~~第 5 批、~~改时间点的名字~~第 3 批搬到了后端）报 needs_author：照旧回 H1 那一句。"""
    proposed = agent_tools.propose_chapter_merge(str(seeded), THREAD, "round-0", ["c1", "c2"], "c1", "合一下")
    message, reported = _ai_hand_round(seeded, client, monkeypatch, str(proposed["item"]["id"]))
    assert reported == 200
    assert message == f"没采纳成：{NEEDS_AUTHOR}"


# —— 三、合章丢章纲、两章粘成一段（P3） ——

def _set_outline(client: TestClient, chapter_id: str, text: str) -> None:
    response = client.put(f"/chapters/{chapter_id}/outline", json={"text": text})
    assert response.status_code == 200, response.text


def _chapter(client: TestClient, chapter_id: str) -> dict[str, Any]:
    return next(one for one in _work(client)["chapters"] if one["id"] == chapter_id)


def test_a_merge_keeps_both_paragraphs_both_outlines_and_names_the_dropped_time_point(seeded: Path, client: TestClient) -> None:
    _set_outline(client, "c1", "c1 的章纲：入司夜。")
    _set_outline(client, "c2", "c2 的章纲：名册被点。")
    c1, c2 = _chapter(client, "c1"), _chapter(client, "c2")
    assert not c1["text"].endswith("\n"), "前提：样例书的章不以换行结尾"
    proposed = agent_tools.propose_chapter_merge(str(seeded), "structure-merge", "round-1", ["c1", "c2"], "c1", "r")
    item = get_item(seeded, str(proposed["item"]["id"]))
    assert item is not None
    preview = item["payload"]["preview"]
    # 会去掉的时间点：c2 钉的 t2（c1 钉 t1，留着）。变异点：不报，这里是空的。
    assert preview["droppedTimePoints"] == [{"chapterId": "c2", "timePointId": "t2"}]
    merged = client.post("/chapters/merge", json={"chapterIds": ["c1", "c2"], "keepChapterId": "c1"})
    assert merged.status_code == 200, merged.text
    kept = _chapter(client, "c1")
    # 交界是两段（变异点：不补换行，c1 最后一段和 c2 第一段粘成一段）。
    assert kept["text"] == c1["text"] + "\n" + c2["text"]
    # c2 的章纲接在 c1 后面（变异点：照旧只留 c1 的）。
    assert kept["outline"] == "c1 的章纲：入司夜。\nc2 的章纲：名册被点。"
    assert kept["timePointId"] == "t1"
    # 写进书里的那一份就是预览里那一份。
    after = preview["after"]["chapters"][0]
    assert (after["text"], after["outline"], after["timePointId"]) == (kept["text"], kept["outline"], kept["timePointId"])
    assert [beat["range"] for beat in kept["beats"] if beat["id"] == "b3"] == [{"start": utf16_len(c1["text"]) + 1, "end": utf16_len(c1["text"]) + 1 + 13}]


def test_a_merge_after_a_chapter_that_already_ends_with_a_newline_adds_nothing(seeded: Path, client: TestClient) -> None:
    c1 = _chapter(client, "c1")
    saved = client.put("/chapters/c1/text", json={"text": c1["text"] + "\n"})
    assert saved.status_code == 200, saved.text
    c1, c2 = _chapter(client, "c1"), _chapter(client, "c2")
    merged = client.post("/chapters/merge", json={"chapterIds": ["c1", "c2"], "keepChapterId": "c1"})
    assert merged.status_code == 200, merged.text
    # 变异点：左边以换行结尾也补，这里多一个空段。
    assert _chapter(client, "c1")["text"] == c1["text"] + c2["text"]
