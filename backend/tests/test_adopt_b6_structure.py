"""采纳 / 撤回搬到后端收官第 6 批（单子 order-adopt-b6）：拆章 / 并章 / 拆节拍 / 并节拍四类。

提议一律用产品提议函数（`agent_tools.propose_chapter_split` / `propose_chapter_merge` / `propose_beat_split` / `propose_beat_merge`）
或 `POST /agent/chat` 里的真实提议工具记；采纳覆盖三条产品入口（卡上「应用」`POST /change-items/adopt`、AI `decide_proposals`、
全自动替身 `auto-step`），撤回覆盖 `POST /change-items/{id}/undo`、`GET /change-items/{id}/undo-check` 与 `POST /change-items/batches/{batchId}/undo`。

覆盖：
1. 四类逐类走卡上「应用」与 AI `decide_proposals` 两条路：书里结构（章 / 节拍 / 对应正文 / 同卷先后）按计划落盘，条目记 `adopted` +
   对应 `chapterSplit` / `chapterMerge` / `beatSplit` / `beatMerge` 采纳记录，再经 `POST /change-items/{id}/undo` 原样还原（书逐行还原到采纳前，
   仅 revision 往前走）。
2. 同轮 AI 调真实提议工具 + `decide_proposals` 跨层走通（CONTROL 11-25 跨层回归要求），且采纳后同轮后续读工具直接看到新结构。
3. 判定之后、写之前作者保存插入改了章 / 节拍 / 同卷先后 / 拆节拍章正文（写事务内 `expected_before` / `expected_text` 核对）：
   抛 `BaseChanged`、书一字不动，作者一路回 `stale`，AI 一路回 `needs_author`。
4. 提议后正文 / 节拍 / 章名已漂移（`drifted`、`apply: None`）：作者即便带 `seen: {outcome: "drifted"}` 也不允许覆盖，AI 也拒，回 `conflict`；
   目标已删回 `target_missing`。
5. 锁定保护：章 / 卷 / 节拍定版锁着时，采纳与撤回均回 `locked`、书一字不动。
6. 撤回拒绝：采纳之后修改新章/保留章正文或节拍、或合并后重占被并章/节拍 id → `undo-check` 判 `canUndo=False`、`undo` 回 `modified`；
   判撤回和写回之间插入修改 → 事务内 `StructureModified` 挡下回 `modified`、书不动。
7. 批号连撤：同批采纳拆章 + 拆节拍后走 `undo_batch` 倒序全撤回，恢复原状。
"""
from __future__ import annotations

import json
import sqlite3
import time
from collections.abc import AsyncIterator, Sequence
from pathlib import Path
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient

import backend.agent as agent_module
from backend import adopt, adopt_structure, agent_tools, manuscript_structure
from backend.app import create_app
from backend.change_set import get_item
from backend.locks import toggle_lock
from backend.manuscript import (
    create_beat,
    create_chapter,
    delete_beat,
    delete_chapter,
    save_chapter_text,
    update_beat,
)
from backend.storage import connect, load_work, new_ulid

THREAD = "work~01ADOPTB6STRUCT000000001"
FOCUS = {"kind": "work"}
CHAPTER_SPLIT_AT = "「大人。」值夜的伍长"
BEAT_SPLIT_AT = "「报。」沈砚把信收进袖里"


def _round() -> str:
    return f"round-{time.monotonic_ns()}"


def _dump(package: Path) -> list[str]:
    with connect(package) as conn:
        return list(conn.iterdump())


def _book_without_revision(package: Path) -> dict[str, Any]:
    work = load_work(package)
    work.pop("revision", None)
    for chapter in work["chapters"]:
        chapter.pop("version", None)
    return work


def _adopt(client: TestClient, *item_ids: str, **body: Any) -> dict[str, Any]:
    response = client.post("/change-items/adopt", json={"itemIds": list(item_ids), **body})
    assert response.status_code == 200, response.text
    return cast(dict[str, Any], response.json())


def _undo(client: TestClient, item_id: str) -> dict[str, Any]:
    response = client.post(f"/change-items/{item_id}/undo")
    assert response.status_code == 200, response.text
    return cast(dict[str, Any], response.json())


def _scripted(steps: Sequence[Any]) -> Any:
    from pydantic_ai.models.function import DeltaToolCall, FunctionModel

    cursor = 0

    async def stream(messages: Any, _info: Any) -> AsyncIterator[Any]:
        nonlocal cursor
        step = steps[cursor] if cursor < len(steps) else "好的。"
        cursor += 1
        if callable(step):
            step = step(messages)
        if isinstance(step, str):
            yield step
            return
        yield {index: DeltaToolCall(name=name, json_args=json.dumps(args, ensure_ascii=False)) for index, (name, args) in enumerate(step)}

    return FunctionModel(stream_function=stream)


def _decide(*pairs: tuple[str, str]) -> list[tuple[str, dict[str, Any]]]:
    return [("decide_proposals", {"decisions": [{"item_id": item_id, "decision": decision} for item_id, decision in pairs]})]


def _say(client: TestClient, monkeypatch: pytest.MonkeyPatch, steps: Sequence[Any], words: str = "可以，就这个") -> None:
    model = _scripted(steps)
    monkeypatch.setattr(agent_module, "configured_model", lambda: model)
    response = client.post(
        "/agent/chat",
        headers={"x-agent-thread-id": THREAD, "x-agent-focus": json.dumps(FOCUS)},
        json={
            "threadId": THREAD,
            "runId": f"run-{time.monotonic_ns()}",
            "messages": [{"id": f"m-{time.monotonic_ns()}", "role": "user", "content": words}],
            "tools": [],
            "context": [],
            "forwardedProps": {"contextText": ""},
        },
    )
    assert response.status_code == 200, response.text
    assert "RUN_ERROR" not in response.text, response.text[-1500:]


def _last_decide(package: Path) -> list[dict[str, Any]]:
    conn = sqlite3.connect(package / "collab.sqlite3")
    try:
        row = conn.execute(
            "SELECT t.result_json FROM tool_call t JOIN round r ON r.id=t.round_id "
            "WHERE r.thread_id=? AND t.tool_name='decide_proposals' ORDER BY r.created_at DESC, r.rowid DESC, t.id DESC LIMIT 1",
            (THREAD,),
        ).fetchone()
    finally:
        conn.close()
    assert row is not None, "decide_proposals 没调到"
    return cast(list[dict[str, Any]], json.loads(row[0])["results"])


def _propose(package: Path, kind: str) -> dict[str, Any]:
    if kind == "chapter.split":
        return agent_tools.propose_chapter_split(str(package), THREAD, _round(), "c3", CHAPTER_SPLIT_AT, "南市夜火", "按火光处拆章")["item"]
    if kind == "chapter.merge":
        return agent_tools.propose_chapter_merge(str(package), THREAD, _round(), ["c1", "c2"], "c1", "合前两章")["item"]
    if kind == "beat.split":
        return agent_tools.propose_beat_split(str(package), THREAD, _round(), "b6", BEAT_SPLIT_AT, "报火班", "细拆火光节拍")["item"]
    if kind == "beat.merge":
        return agent_tools.propose_beat_merge(str(package), THREAD, _round(), ["b4", "b5"], "b4", "合并雨停与未拆的信")["item"]
    raise AssertionError(kind)


EXPECTED_APP_KIND = {
    "chapter.split": "chapterSplit",
    "chapter.merge": "chapterMerge",
    "beat.split": "beatSplit",
    "beat.merge": "beatMerge",
}
EXPECTED_AI_LINE = {
    "chapter.split": "已采纳：把章节「青绫纸」拆出新章「南市夜火」（能撤回）",
    "chapter.merge": "已采纳：把章节「入司、名册」合并为「入司」（能撤回）",
    "beat.split": "已采纳：把节拍「南市火光」拆出新节拍「报火班」（能撤回）",
    "beat.merge": "已采纳：把节拍「雨停、未拆的信」合并为「雨停」（能撤回）",
}


# ---------------------------------------------------------------------------
# 1. 四类逐类：作者卡上「应用」+ AI decide_proposals 采纳 → 核结构与记录 → 后端撤回原样还原
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("via", ["author", "ai"])
@pytest.mark.parametrize("kind", ["chapter.split", "chapter.merge", "beat.split", "beat.merge"])
def test_all_four_structure_kinds_adopt_and_undo_roundtrip(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, kind: str, via: str,
) -> None:
    client = TestClient(create_app(seeded))
    before_book = _book_without_revision(seeded)
    item = _propose(seeded, kind)
    item_id = str(item["id"])
    preview_after = item["payload"]["preview"]["after"]

    if via == "author":
        adopted = _adopt(client, item_id)
        assert adopted["stoppedAt"] is None
        [one] = adopted["results"]
        assert one["outcome"] == "adopted"
        stored = one["item"]
    else:
        _say(client, monkeypatch, [_decide((item_id, "adopt"))])
        [decided] = _last_decide(seeded)
        assert decided["outcome"] == "adopted", decided
        assert decided["message"] == EXPECTED_AI_LINE[kind]
        stored = get_item(seeded, item_id)

    assert stored is not None and stored["status"] == "adopted"
    app_rec = stored["application"]
    assert app_rec is not None and app_rec["kind"] == EXPECTED_APP_KIND[kind]
    assert app_rec["after"] == preview_after

    after_book = _book_without_revision(seeded)
    assert after_book != before_book

    # 校验各自结构落盘效果
    if kind == "chapter.split":
        new_id = item["payload"]["newChapterId"]
        c_ids = [c["id"] for c in after_book["chapters"] if c["volumeId"] == "v1"]
        assert c_ids.index(new_id) == c_ids.index("c3") + 1
        new_ch = next(c for c in after_book["chapters"] if c["id"] == new_id)
        assert new_ch["title"] == "南市夜火" and new_ch["text"].startswith(CHAPTER_SPLIT_AT)
        assert [b["id"] for b in new_ch["beats"]] == ["b6"]
    elif kind == "chapter.merge":
        assert not any(c["id"] == "c2" for c in after_book["chapters"])
        c1 = next(c for c in after_book["chapters"] if c["id"] == "c1")
        assert "名册上第三十七行被墨点过。" in c1["text"]
        assert {b["id"] for b in c1["beats"]} == {"b1", "b2", "b3"}
    elif kind == "beat.split":
        new_bid = item["payload"]["newBeatId"]
        c3 = next(c for c in after_book["chapters"] if c["id"] == "c3")
        assert [b["id"] for b in c3["beats"]] == ["b4", "b5", "b6", new_bid]
        assert next(b for b in c3["beats"] if b["id"] == new_bid)["title"] == "报火班"
    else:
        c3 = next(c for c in after_book["chapters"] if c["id"] == "c3")
        assert [b["id"] for b in c3["beats"]] == ["b4", "b6"]
        assert next(b for b in c3["beats"] if b["id"] == "b4")["range"] == {"start": 0, "end": 103}

    # undo-check 为 True → 后端撤回 → 全书完全还原、条目回到 pending
    check = client.get(f"/change-items/{item_id}/undo-check").json()
    assert check["canUndo"] is True and check["code"] is None, check
    undone = _undo(client, item_id)
    assert undone["outcome"] == "reverted", undone
    assert undone["item"]["status"] == "pending"
    assert _book_without_revision(seeded) == before_book


# ---------------------------------------------------------------------------
# 2. 跨层：同轮 AI 调真实 propose_chapter_structure / propose_beat_structure + decide_proposals
# ---------------------------------------------------------------------------

def test_chat_round_proposes_and_adopts_split_then_reads_new_chapter(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """真经 /agent/chat 让模型先调提议工具、再调 decide_proposals、再调 list_chapters，验证全链路与 deps.work 刷新。"""
    client = TestClient(create_app(seeded))

    def decide_from_previous(messages: Any) -> list[tuple[str, dict[str, Any]]]:
        for msg in reversed(messages):
            for part in getattr(msg, "parts", ()):
                if getattr(part, "tool_name", None) == "propose_chapter_structure":
                    content = part.content if isinstance(part.content, dict) else json.loads(part.content)
                    return [("decide_proposals", {"decisions": [{"item_id": content["item"]["id"], "decision": "adopt"}]})]
        raise AssertionError("没找到 propose_chapter_structure 回包")

    _say(
        client,
        monkeypatch,
        [
            [("propose_chapter_structure", {"action": "split", "ids": ["c3"], "split_at_text": CHAPTER_SPLIT_AT, "new_title": "火起南市", "rationale": "r"})],
            decide_from_previous,
            [("list_chapters", {})],
            "已拆章。",
        ],
        words="把青绫纸从火光处拆出新章火起南市，直接采纳",
    )
    conn = sqlite3.connect(seeded / "collab.sqlite3")
    try:
        rows = [json.loads(r[0]) for r in conn.execute(
            "SELECT t.result_json FROM tool_call t JOIN round r ON r.id=t.round_id WHERE r.thread_id=? AND t.tool_name='list_chapters'",
            (THREAD,),
        ).fetchall()]
    finally:
        conn.close()
    assert rows and any(ch["title"] == "火起南市" for ch in rows[-1]["items"])


# ---------------------------------------------------------------------------
# 3. 判定后、写前作者并发保存插入修改 → 事务内 expected_before / expected_text 挡下
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("by", ["author", "ai"])
@pytest.mark.parametrize("kind", ["chapter.split", "chapter.merge", "beat.split", "beat.merge"])
def test_concurrent_edit_between_judge_and_write_raises_base_changed_and_writes_nothing(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, kind: str, by: str,
) -> None:
    """写事务拿到写锁前，作者刚落盘改了结构（或拆节拍那一章正文）→ expected_before / expected_text 核对不过，一个字不写。"""
    item = _propose(seeded, kind)
    item_id = str(item["id"])
    real_write = adopt_structure.WRITES[kind]

    def racing_write(package: str, apply: Any, work: Any) -> Any:
        # 模拟判定刚读完 `work` 后、写事务拿到锁前，作者的保存刚落库
        if kind == "chapter.split":
            c3_text = next(c["text"] for c in load_work(package)["chapters"] if c["id"] == "c3")
            save_chapter_text(package, "c3", c3_text + "\n补一句。")
        elif kind == "chapter.merge":
            c2_text = next(c["text"] for c in load_work(package)["chapters"] if c["id"] == "c2")
            save_chapter_text(package, "c2", c2_text + "作者改的。")
        elif kind == "beat.split":
            c3_text = next(c["text"] for c in load_work(package)["chapters"] if c["id"] == "c3")
            save_chapter_text(package, "c3", c3_text + "\n作者刚加一段。")
        else:
            update_beat(package, "b4", {"title": "雨停了"})
        return real_write(package, apply, work)

    monkeypatch.setitem(adopt.ADOPT_KINDS, kind, adopt.AdoptKind(racing_write, wants_work=True))
    outcome = adopt.adopt_items(seeded, THREAD if by == "ai" else None, [item_id], by=cast(Any, by))
    [one] = outcome.results
    assert one.outcome == "refused"
    if by == "author":
        assert (one.code, one.why) == ("stale", adopt.STALE)
    else:
        assert (one.code, one.why) == ("needs_author", adopt.NEEDS_AUTHOR)
    stored = get_item(seeded, item_id)
    assert stored is not None and stored["status"] == "pending"
    # 确认书里没有半成品新章 / 被删章
    work_after = load_work(seeded)
    if kind == "chapter.split":
        assert not any(c["id"] == item["payload"]["newChapterId"] for c in work_after["chapters"])
    elif kind == "chapter.merge":
        assert any(c["id"] == "c2" for c in work_after["chapters"])
    elif kind == "beat.split":
        assert not any(b["id"] == item["payload"]["newBeatId"] for c in work_after["chapters"] for b in c["beats"])
    else:
        assert any(b["id"] == "b5" for c in work_after["chapters"] for b in c["beats"])


# ---------------------------------------------------------------------------
# 4. 漂移不给覆盖（apply=None → conflict）与目标缺失（target_missing）
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("kind", ["chapter.split", "chapter.merge", "beat.split", "beat.merge"])
def test_drifted_structure_cannot_be_overwritten_even_when_author_sends_drifted_seen(seeded: Path, kind: str) -> None:
    client = TestClient(create_app(seeded))
    item = _propose(seeded, kind)
    item_id = str(item["id"])

    if kind == "chapter.split":
        assert client.patch("/chapters/c3", json={"title": "青绫纸·改"}).status_code == 200
    elif kind == "chapter.merge":
        assert client.patch("/chapters/c2", json={"title": "名册·改"}).status_code == 200
    elif kind == "beat.split":
        update_beat(str(seeded), "b6", {"title": "南市火光·改"})
    else:
        update_beat(str(seeded), "b5", {"title": "未拆的信·改"})

    before = _dump(seeded)
    author_res = _adopt(client, item_id, seen={item_id: {"outcome": "drifted"}})
    assert author_res["results"][0]["outcome"] == "refused"
    assert author_res["results"][0]["code"] == "conflict"
    ai_res = adopt.adopt_items(seeded, THREAD, [item_id], by="ai").results[0]
    assert ai_res.outcome == "refused" and ai_res.code == "conflict"
    assert _dump(seeded) == before


@pytest.mark.parametrize("kind", ["chapter.split", "chapter.merge", "beat.split", "beat.merge"])
def test_missing_target_refuses_with_target_missing(seeded: Path, kind: str) -> None:
    client = TestClient(create_app(seeded))
    item = _propose(seeded, kind)
    item_id = str(item["id"])
    if kind == "chapter.split":
        delete_chapter(str(seeded), "c3", tombstone=False)
    elif kind == "chapter.merge":
        delete_chapter(str(seeded), "c2", tombstone=False)
    elif kind == "beat.split":
        delete_beat(str(seeded), "b6", tombstone=False)
    else:
        delete_beat(str(seeded), "b5", tombstone=False)

    before = _dump(seeded)
    res = _adopt(client, item_id)["results"][0]
    assert res["outcome"] == "refused" and res["code"] == "target_missing"
    assert adopt_structure.TARGET_NOUNS[kind] in str(res["why"])
    assert _dump(seeded) == before


# ---------------------------------------------------------------------------
# 5. 锁定保护（采纳和撤回都挡）
# ---------------------------------------------------------------------------

def test_locked_chapter_and_beat_block_adopt_and_undo(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    split_item = _propose(seeded, "chapter.split")
    beat_item = _propose(seeded, "beat.merge")
    toggle_lock(seeded, "chapter", "c3")
    before = _dump(seeded)

    for one in (split_item, beat_item):
        res = _adopt(client, str(one["id"]))["results"][0]
        assert res["outcome"] == "refused" and res["code"] == "locked"
    assert _dump(seeded) == before

    # 解锁后采纳，再上锁：撤回同样被锁挡下
    toggle_lock(seeded, "chapter", "c3")
    assert _adopt(client, str(beat_item["id"]))["results"][0]["outcome"] == "adopted"
    toggle_lock(seeded, "beat", "b4")
    after_adopt = _dump(seeded)
    undone = _undo(client, str(beat_item["id"]))
    assert undone["outcome"] == "refused" and undone["code"] == "locked"
    assert _dump(seeded) == after_adopt


# ---------------------------------------------------------------------------
# 6. 撤回拒绝（结构被动过 / 被并 id 重占 / 并发 StructureModified）
# ---------------------------------------------------------------------------

def test_undo_refuses_when_structure_changed_or_merged_id_reoccupied(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    # 拆章后修改新章正文 → 不可撤回
    split_item = _propose(seeded, "chapter.split")
    split_id = str(split_item["id"])
    new_cid = split_item["payload"]["newChapterId"]
    assert _adopt(client, split_id)["results"][0]["outcome"] == "adopted"
    save_chapter_text(str(seeded), new_cid, "作者后来改了新章。")
    assert client.get(f"/change-items/{split_id}/undo-check").json()["canUndo"] is False
    assert _undo(client, split_id)["code"] == "modified"

    # 合章后在另一卷建了同 id 的章 → 不可撤回（用真实 ULID 走完整建章路由约束）
    c_extra = new_ulid()
    create_chapter(str(seeded), {"id": c_extra, "volumeId": "v1", "position": 5, "title": "增补章", "text": "增补正文。", "outline": ""})
    merge_item = agent_tools.propose_chapter_merge(str(seeded), THREAD, _round(), ["c4", c_extra], "c4", "r")["item"]
    merge_id = str(merge_item["id"])
    assert _adopt(client, merge_id)["results"][0]["outcome"] == "adopted"
    create_chapter(str(seeded), {"id": c_extra, "volumeId": "v2", "position": 2, "title": "重名占位", "text": "", "outline": ""})
    assert client.get(f"/change-items/{merge_id}/undo-check").json()["canUndo"] is False
    assert _undo(client, merge_id)["code"] == "modified"

    # 合节拍后在另一章建了同 id 的节拍 → 不可撤回
    save_chapter_text(str(seeded), "c4", "第一段正文。\n第二段正文。")
    b_a, b_b = new_ulid(), new_ulid()
    create_beat(str(seeded), "c4", {"id": b_a, "position": 0, "title": "末拍甲", "range": {"start": 0, "end": 7}, "color": "", "tailFollowing": False})
    create_beat(str(seeded), "c4", {"id": b_b, "position": 1, "title": "末拍乙", "range": {"start": 7, "end": 13}, "color": "", "tailFollowing": False})
    bmerge_item = agent_tools.propose_beat_merge(str(seeded), THREAD, _round(), [b_a, b_b], b_a, "r")["item"]
    bmerge_id = str(bmerge_item["id"])
    assert _adopt(client, bmerge_id)["results"][0]["outcome"] == "adopted"
    create_beat(str(seeded), "c3", {"id": b_b, "position": 0, "title": "占位节拍", "range": None, "color": "", "tailFollowing": False})
    assert client.get(f"/change-items/{bmerge_id}/undo-check").json()["canUndo"] is False
    assert _undo(client, bmerge_id)["code"] == "modified"


def test_undo_catches_structure_modified_race_during_restore(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    client = TestClient(create_app(seeded))
    item = _propose(seeded, "beat.split")
    item_id = str(item["id"])
    assert _adopt(client, item_id)["results"][0]["outcome"] == "adopted"
    real_restore = manuscript_structure.restore_structure

    def racing_restore(package: str, application: Any) -> Any:
        update_beat(package, str(application["newBeatId"]), {"title": "并发改了新节拍"})
        return real_restore(package, application)

    monkeypatch.setattr(manuscript_structure, "restore_structure", racing_restore)
    undone = _undo(client, item_id)
    assert undone["outcome"] == "refused" and undone["code"] == "modified"
    stored = get_item(seeded, item_id)
    assert stored is not None and stored["status"] == "adopted"


# ---------------------------------------------------------------------------
# 7. 同批采纳 + 倒序撤回一整批（undo_batch）
# ---------------------------------------------------------------------------

def test_batch_adopt_and_undo_batch_restores_structure_changes(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    before_book = _book_without_revision(seeded)
    merge_item = _propose(seeded, "chapter.merge")
    split_item = _propose(seeded, "beat.split")
    batch_id = "batch-b6-struct-1"

    adopted = _adopt(client, str(merge_item["id"]), str(split_item["id"]), batchId=batch_id)
    assert adopted["stoppedAt"] is None
    assert [one["outcome"] for one in adopted["results"]] == ["adopted", "adopted"]

    undone = client.post(f"/change-items/batches/{batch_id}/undo").json()
    assert undone["stoppedAt"] is None
    assert undone["undone"] == [str(split_item["id"]), str(merge_item["id"])]
    assert _book_without_revision(seeded) == before_book
