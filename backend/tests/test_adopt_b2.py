"""采纳 / 撤回搬到后端，第 2 批（ADOPTB2：15 类新增）。

覆盖：
1. 15 类新增逐类经卡上「应用」（`POST /change-items/adopt`）与 AI（`POST /agent/chat` `decide_proposals`，不带 `canDecide`）两条路采纳、
   核对书的变化、采纳记录形状与合同字段一致、回给模型的屏显文案自然、再走 `GET /change-items/{id}/undo-check` + `POST /change-items/{id}/undo`
   无墓碑撤回并回到待处理。
2. 三类合事务写与回滚：`card.add`（带在场区间）、`volume.add`（带卷纲）、`card_category.add`（带排先后）。
3. 特殊拒绝：`beat.add` 范围落不下（`drifted` 带 `apply`：AI 拒 `needs_author`、按钮不带 `seen.drifted` 拒 `stale`）、`card_category.add`
   同类同名（`drifted` 不带 `apply`：作者和 AI 一律拒，说清已有同名）、锁定 / 只读拒写。
4. 同锚点多条新增按卡的先后落位（EXP-BATCH4 P5，`afterEarlierCards`），且采纳记录保留原 `afterId`。
5. 撤回拒绝与 `undo-check` 的 `plain` 原因（修改过、五类带自定义人话的级联非空 + 其余有级联的类）。
6. 老形状兼容：没铸 id 的 `time.point.add`、没 `value` 键的 `relation.add`、没 `scope` 键的 `writingRuleAdd` 采纳记录。
7. 批量撤回（`POST /change-items/batches/{batchId}/undo`）倒序撤新增批（先删节点再删新故事线）。
"""
from __future__ import annotations

import json
import sqlite3
import time
from collections.abc import AsyncIterator, Callable, Sequence
from pathlib import Path
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient

import backend.agent as agent_module
from backend import adopt, agent_tools, card_categories, cards
from backend.app import create_app
from backend.change_set import append_item, get_item, update_status
from backend.collab import set_global_lock
from backend.locks import toggle_lock
from backend.storage import PackageError, connect, load_work, new_ulid

THREAD = "work~01ADOPTB2BACKEND0000000001"
FOCUS = {"kind": "work"}


def _round() -> str:
    return f"round-{time.monotonic_ns()}"


def _dump(package: Path) -> list[str]:
    with connect(package) as conn:
        return list(conn.iterdump())


def _adopt(client: TestClient, *item_ids: str, **body: Any) -> dict[str, Any]:
    response = client.post("/change-items/adopt", json={"itemIds": list(item_ids), **body})
    assert response.status_code == 200, response.text
    return cast(dict[str, Any], response.json())


def _scripted(steps: Sequence[Any]) -> Any:
    from pydantic_ai.models.function import DeltaToolCall, FunctionModel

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


def _decide(*pairs: tuple[str, str]) -> list[tuple[str, dict[str, Any]]]:
    return [("decide_proposals", {"decisions": [{"item_id": item_id, "decision": decision} for item_id, decision in pairs]})]


def _say(client: TestClient, monkeypatch: pytest.MonkeyPatch, steps: Sequence[Any]) -> None:
    model = _scripted(steps)
    monkeypatch.setattr(agent_module, "configured_model", lambda: model)
    response = client.post(
        "/agent/chat",
        headers={"x-agent-thread-id": THREAD, "x-agent-focus": json.dumps(FOCUS)},
        json={
            "threadId": THREAD,
            "runId": f"run-{time.monotonic_ns()}",
            "messages": [{"id": f"m-{time.monotonic_ns()}", "role": "user", "content": "可以，照这个加上"}],
            "tools": [],
            "context": [],
            "forwardedProps": {"contextText": ""},
        },
    )
    assert response.status_code == 200, response.text
    assert "RUN_ERROR" not in response.text, response.text[-1500:]


def _decided(package: Path) -> list[dict[str, Any]]:
    conn = sqlite3.connect(package / "collab.sqlite3")
    try:
        row = conn.execute(
            "SELECT t.result_json FROM tool_call t JOIN round r ON r.id=t.round_id "
            "WHERE r.thread_id=? AND t.tool_name='decide_proposals' "
            "ORDER BY r.created_at DESC, r.rowid DESC, t.id DESC LIMIT 1",
            (THREAD,),
        ).fetchone()
    finally:
        conn.close()
    assert row is not None, "decide_proposals 没调到"
    return cast(list[dict[str, Any]], json.loads(row[0])["results"])


def _tombstone_count(package: Path) -> int:
    conn = sqlite3.connect(package / "collab.sqlite3")
    try:
        if conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tombstone'").fetchone() is None:
            return 0
        return int(conn.execute("SELECT COUNT(*) FROM tombstone").fetchone()[0])
    finally:
        conn.close()


def _propose_card_add(package: Path, round_id: str) -> dict[str, Any]:
    card_id = new_ulid()
    item = append_item(
        str(package),
        thread_id=THREAD,
        round_id=round_id,
        kind="card.add",
        target={"kind": "concept", "id": card_id},
        payload={
            "id": card_id,
            "title": "周掌柜",
            "type": "人物",
            "description": "渡口茶铺掌柜。",
            "exists_from": "t0",
            "exists_until": "t3",
        },
        rationale="补人物设定卡",
        base={},
    )
    return {"item": item}


# 15 类新增：（提议函数，判断新建实体在不在书里，预期回给模型消息包含的子串，采纳记录的 kind）。
ADD_KINDS: dict[
    str,
    tuple[
        Callable[[Path, str], dict[str, Any]],
        Callable[[dict[str, Any], dict[str, Any]], bool],
        str,
        str,
    ],
] = {
    "time.point.add": (
        lambda p, r: agent_tools.propose_time_point_add(str(p), THREAD, r, "sf3", "t3", "子时雾起", "码头起雾。", "补时间点"),
        lambda w, item: any(n["id"] == item["payload"]["id"] and n["title"] == "子时雾起" for n in w["timeNodes"]),
        "已采纳：新增了时间点「子时雾起」（能撤回）",
        "timePointAdd",
    ),
    "time.folder.add": (
        lambda p, r: agent_tools.propose_time_folder_add(str(p), THREAD, r, None, None, "雨夜卷", "一夜之事。", "补时间分组"),
        lambda w, item: any(n["id"] == item["payload"]["folderId"] and n["kind"] == "folder" for n in w["timeNodes"]),
        "已采纳：新增了时间分组「雨夜卷」（能撤回）",
        "timeFolderAdd",
    ),
    "plan.node.add": (
        lambda p, r: agent_tools.propose_plan_node_add(str(p), THREAD, r, "l1", None, "n1", "夜探渡口", "查旧信。", "补计划节点"),
        lambda w, item: any(n["id"] == item["payload"]["id"] and n["title"] == "夜探渡口" for n in w["nodes"]),
        "已采纳：新增了计划节点「夜探渡口」（能撤回）",
        "planNodeAdd",
    ),
    "plan.node.ref.add": (
        lambda p, r: agent_tools.propose_text_ref_add(str(p), THREAD, r, "n3", "c1", None, "c2", None, "t3", "挂对应正文"),
        lambda w, item: any(
            ref["id"] == item["payload"]["id"] and ref["timePointId"] == "t3"
            for n in w["nodes"] if n["id"] == "n3" for ref in n["textRefs"]
        ),
        "已采纳：给计划节点「",
        "planNodeRefAdd",
    ),
    "chapter.add": (
        lambda p, r: agent_tools.propose_chapter_add(str(p), THREAD, r, "v1", "c1", "夜雾码头", "雾起来了。", "起雾。", "新添一章"),
        lambda w, item: any(
            c["id"] == item["payload"]["chapterId"] and c["text"] == "雾起来了。" and c["outline"] == "起雾。"
            for c in w["chapters"]
        ),
        "已采纳：新增了章节「夜雾码头」（能撤回）",
        "chapterAdd",
    ),
    "beat.add": (
        lambda p, r: agent_tools.propose_beat_add(str(p), THREAD, r, "c3", "b4", "暗灯初亮", None, "#64748b", False, "新添节拍"),
        lambda w, item: any(
            b["id"] == item["payload"]["beatId"] and b["title"] == "暗灯初亮"
            for c in w["chapters"] if c["id"] == "c3" for b in c["beats"]
        ),
        "里新增了节拍「暗灯初亮」（能撤回）",
        "beatAdd",
    ),
    "volume.add": (
        lambda p, r: agent_tools.propose_volume(str(p), THREAD, r, "add", None, "第三卷", "雾散之后。", "v1", "新添一卷"),
        lambda w, item: any(
            v["id"] == item["payload"]["volumeId"] and v["outline"] == "雾散之后。"
            for v in w["volumes"]
        ),
        "已采纳：新增了卷「第三卷」（能撤回）",
        "volumeAdd",
    ),
    "story_line.add": (
        lambda p, r: agent_tools.propose_story_line(str(p), THREAD, r, "add", None, "暗线", "#2563eb", "l1", "新添故事线", description="查旧案。"),
        lambda w, item: any(
            line["id"] == item["payload"]["id"] and line["description"] == "查旧案。"
            for line in w["lines"]
        ),
        "已采纳：新增了故事线「暗线」（能撤回）",
        "storyLineAdd",
    ),
    "relation.add": (
        lambda p, r: agent_tools.propose_relation_add(str(p), THREAD, r, "k1", "k3", "", "追查", "一路查到底。", "补关系", directed=True),
        lambda w, item: any(
            rel["id"] == item["payload"]["id"] and rel["value"] == "追查" and rel["directed"] is True
            for rel in w["relations"]
        ),
        "已采纳：新建了关系「",
        "relationAdd",
    ),
    "card.add": (
        _propose_card_add,
        lambda w, item: any(
            c["id"] == item["payload"]["id"] and c["existsFrom"] == "t0" and c["existsUntil"] == "t3"
            for c in w["concepts"]
        ),
        "已采纳：新建了设定卡「周掌柜」（能撤回）",
        "cardAdd",
    ),
    "card_category.add": (
        lambda p, r: agent_tools.propose_card_category(str(p), THREAD, r, "add", "concept", None, "器物", None, "补分类", description="关键物件。", template="来历："),
        lambda w, item: any(
            cat["id"] == item["payload"]["id"] and cat["name"] == "器物" and cat["position"] == 0 and cat["template"] == "来历："
            for cat in w["cardCategories"]
        ),
        "已采纳：新建了分类「器物」（能撤回）",
        "cardCategoryAdd",
    ),
    "material.add": (
        lambda p, r: agent_tools.propose_material_add(str(p), THREAD, r, "潮汐表", "初一十五大潮。", "写渡口时看", "m1", "补参考资料"),
        lambda w, item: any(m["id"] == item["payload"]["materialId"] and m["title"] == "潮汐表" for m in w["materials"]),
        "已采纳：新增了参考资料「潮汐表」（能撤回）",
        "materialAdd",
    ),
    "writing.rule.add": (
        lambda p, r: agent_tools.propose_writing_rule(str(p), THREAD, r, "对白不加多余说明。", "补写作守则", scope=["text", "outline"]),
        lambda w, item: any(
            r["id"] == item["payload"]["ruleId"] and r["scope"] == ["text", "outline"]
            for r in w["writingRules"]
        ),
        "已采纳：新增了写作守则「对白不加多余说明。」（能撤回）",
        "writingRuleAdd",
    ),
    "note.add": (
        lambda p, r: agent_tools.propose_note_add(str(p), THREAD, r, "码头雨声\n记一笔细节。", None, "记笔记"),
        lambda w, item: any(n["id"] == item["payload"]["noteId"] and n["body"].startswith("码头雨声") for n in w["notes"]),
        "已采纳：新增了笔记「码头雨声」（能撤回）",
        "noteAdd",
    ),
    "note.folder.add": (
        lambda p, r: agent_tools.propose_note_folder_add(str(p), THREAD, r, "人物碎片", None, "建笔记文件夹"),
        lambda w, item: any(f["id"] == item["payload"]["folderId"] and f["title"] == "人物碎片" for f in w["noteFolders"]),
        "已采纳：新增了笔记文件夹「人物碎片」（能撤回）",
        "noteFolderAdd",
    ),
}
ADD_KIND_IDS = sorted(ADD_KINDS)


@pytest.fixture
def client(seeded: Path) -> TestClient:
    return TestClient(create_app(seeded))


def _propose(package: Path, kind: str, round_id: str | None = None) -> dict[str, Any]:
    result = ADD_KINDS[kind][0](package, round_id or _round())
    assert "error" not in result, result
    return cast(dict[str, Any], result["item"])


@pytest.mark.parametrize("kind", ADD_KIND_IDS)
def test_button_adopts_and_undoes_each_add_kind_without_tombstone(kind: str, seeded: Path, client: TestClient) -> None:
    item = _propose(seeded, kind)
    item_id = str(item["id"])
    present = ADD_KINDS[kind][1]
    assert not present(load_work(seeded), item)

    body = _adopt(client, item_id)
    [one] = body["results"]
    assert (one["outcome"], one["code"], one["why"]) == ("adopted", None, None), one
    assert body["stoppedAt"] is None
    assert present(load_work(seeded), item)
    stored = get_item(seeded, item_id)
    assert stored is not None and stored["status"] == "adopted"
    assert stored["application"]["kind"] == ADD_KINDS[kind][3]

    check = client.get(f"/change-items/{item_id}/undo-check")
    assert check.status_code == 200 and check.json()["canUndo"] is True, check.text

    undone = client.post(f"/change-items/{item_id}/undo")
    assert undone.status_code == 200, undone.text
    answer = undone.json()
    assert (answer["outcome"], answer["code"], answer["why"]) == ("reverted", None, None), answer
    assert not present(load_work(seeded), item), "撤回后新增项应当已删掉"
    assert get_item(seeded, item_id)["status"] == "pending"  # type: ignore[index]
    assert _tombstone_count(seeded) == 0, "新增类撤回不留墓碑"


@pytest.mark.parametrize("kind", ADD_KIND_IDS)
def test_decide_proposals_adopts_each_add_kind_without_page_and_uses_plain_wording(
    kind: str, seeded: Path, client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    item = _propose(seeded, kind)
    item_id = str(item["id"])
    _say(client, monkeypatch, [_decide((item_id, "adopt"))])

    [one] = _decided(seeded)
    assert one["outcome"] == "adopted", one
    message = str(one["message"])
    assert ADD_KINDS[kind][2] in message, message
    assert "目标名称未知" not in message, message
    assert ADD_KINDS[kind][1](load_work(seeded), item)
    stored = get_item(seeded, item_id)
    assert stored is not None and stored["status"] == "adopted"


def test_beat_add_drifted_blocks_ai_and_stale_button(seeded: Path, client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    # 提议一个带正文范围的节拍（c3 现有一段未覆盖的文字或直接造出越界范围）
    beat_id = new_ulid()
    item = append_item(
        str(seeded),
        thread_id=THREAD,
        round_id=_round(),
        kind="beat.add",
        target={"chapterId": "c3", "afterId": None},
        payload={
            "beatId": beat_id,
            "chapterId": "c3",
            "afterId": None,
            "title": "越界节拍",
            "rangeStart": 0,
            "rangeEnd": 99999,
            "color": "#64748b",
            "tailFollowing": False,
        },
        rationale="范围越界",
        base={},
    )
    item_id = str(item["id"])
    before = _dump(seeded)

    # AI 不写，回 needs_author
    _say(client, monkeypatch, [_decide((item_id, "adopt"))])
    [dec] = _decided(seeded)
    assert dec["outcome"] == "not_adopted" and adopt.NEEDS_AUTHOR in str(dec["message"]), dec
    assert _dump(seeded) == before

    # 按钮没带 seen=drifted 不写，回 stale
    res = _adopt(client, item_id)
    assert (res["results"][0]["outcome"], res["results"][0]["code"]) == ("refused", "stale")
    assert _dump(seeded) == before


def test_card_category_add_duplicate_name_is_refused_for_both_author_and_ai(
    seeded: Path, client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    item = _propose(seeded, "card_category.add")
    item_id = str(item["id"])
    # 提议之后，作者自己先建了一个同名分类「器物」
    assert client.post("/card-categories", json={"kind": "concept", "name": "器物"}).status_code == 200
    before = _dump(seeded)

    # 作者就算传了 seen=drifted 也一样拒收
    res = _adopt(client, item_id, seen={item_id: {"outcome": "drifted"}})
    one = res["results"][0]
    assert one["outcome"] == "refused" and one["code"] == "conflict"
    assert "已经有叫「器物」的了" in str(one["why"]), one
    assert _dump(seeded) == before

    # AI 同样拒收
    _say(client, monkeypatch, [_decide((item_id, "adopt"))])
    [dec] = _decided(seeded)
    assert dec["outcome"] == "not_adopted" and "已经有叫「器物」的了" in str(dec["message"]), dec
    assert _dump(seeded) == before


def test_atomic_rollback_on_card_add_bad_existence_and_category_add_bad_after(seeded: Path) -> None:
    before = _dump(seeded)
    # 登场晚于退场：create_concept 整笔回滚，不留孤立概念卡
    with pytest.raises(PackageError):
        cards.create_concept(seeded, {
            "id": new_ulid(), "title": "倒置卡", "type": "", "description": "",
            "existsFrom": "t3", "existsUntil": "t0",
        })
    assert _dump(seeded) == before

    # after_id 不存在：create_category 整笔回滚，不留孤立分类
    with pytest.raises(PackageError):
        card_categories.create_category(
            seeded, "concept", "幽灵分类", category_id=new_ulid(), after_id="not-a-category",
        )
    assert _dump(seeded) == before


def test_after_earlier_cards_keeps_card_order_for_same_anchor_adds(
    seeded: Path, client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """EXP-BATCH4 P5：同一锚点 c1 后依次提议甲、乙两章，无论按甲→乙还是乙→甲采纳，书里都是 c1 → 甲 → 乙，且记录保留原 afterId=c1。"""
    rid = _round()
    item_a = agent_tools.propose_chapter_add(str(seeded), THREAD, rid, "v1", "c1", "甲章", "", "", "先甲")["item"]
    item_b = agent_tools.propose_chapter_add(str(seeded), THREAD, rid, "v1", "c1", "乙章", "", "", "后乙")["item"]
    id_a, id_b = str(item_a["id"]), str(item_b["id"])
    ch_a, ch_b = str(item_a["payload"]["chapterId"]), str(item_b["payload"]["chapterId"])

    # 正序采纳（同一趟按钮）
    res = _adopt(client, id_a, id_b)
    assert [r["outcome"] for r in res["results"]] == ["adopted", "adopted"]
    v1_ids = [c["id"] for c in load_work(seeded)["chapters"] if c["volumeId"] == "v1"]
    assert v1_ids.index("c1") + 1 == v1_ids.index(ch_a)
    assert v1_ids.index(ch_a) + 1 == v1_ids.index(ch_b)
    assert get_item(seeded, id_a)["application"]["afterId"] == "c1"  # type: ignore[index]
    assert get_item(seeded, id_b)["application"]["afterId"] == "c1"  # type: ignore[index]

    # 撤回后反序经 AI 采纳（先乙后甲）：结果仍是 c1 → 甲 → 乙
    assert client.post(f"/change-items/{id_b}/undo").json()["outcome"] == "reverted"
    assert client.post(f"/change-items/{id_a}/undo").json()["outcome"] == "reverted"
    _say(client, monkeypatch, [_decide((id_b, "adopt"), (id_a, "adopt"))])
    v1_ids_after = [c["id"] for c in load_work(seeded)["chapters"] if c["volumeId"] == "v1"]
    assert v1_ids_after.index("c1") + 1 == v1_ids_after.index(ch_a)
    assert v1_ids_after.index(ch_a) + 1 == v1_ids_after.index(ch_b)


def test_undo_check_reports_custom_plain_reasons_when_cascade_non_empty(seeded: Path, client: TestClient) -> None:
    # 1. story_line.add 挂了节点
    sl_item = _propose(seeded, "story_line.add")
    _adopt(client, str(sl_item["id"]))
    sl_id = sl_item["payload"]["id"]
    assert client.post("/plan-nodes", json={"id": new_ulid(), "lineId": sl_id, "parentId": None, "position": 0, "title": "新节点"}).status_code == 200
    chk = client.get(f"/change-items/{sl_item['id']}/undo-check").json()
    assert chk["canUndo"] is False and "挂了 1 个计划节点" in str(chk["plain"])
    assert client.post(f"/change-items/{sl_item['id']}/undo").json()["outcome"] == "refused"

    # 2. volume.add 里面加了章
    vol_item = _propose(seeded, "volume.add")
    _adopt(client, str(vol_item["id"]))
    vol_id = vol_item["payload"]["volumeId"]
    assert client.post("/chapters", json={"id": new_ulid(), "volumeId": vol_id, "position": 0, "title": "卷中章"}).status_code == 200
    chk = client.get(f"/change-items/{vol_item['id']}/undo-check").json()
    assert chk["canUndo"] is False and "已经有 1 章了" in str(chk["plain"])

    # 3. card_category.add 有卡用了它
    cat_item = _propose(seeded, "card_category.add")
    _adopt(client, str(cat_item["id"]))
    assert client.post("/concepts", json={"id": new_ulid(), "title": "铜镜", "type": "器物"}).status_code == 200
    chk = client.get(f"/change-items/{cat_item['id']}/undo-check").json()
    assert chk["canUndo"] is False and "已经有 1 张卡在用了" in str(chk["plain"])

    # 4. time.folder.add 里面放了时间点
    tf_item = _propose(seeded, "time.folder.add")
    _adopt(client, str(tf_item["id"]))
    tf_id = tf_item["payload"]["folderId"]
    assert client.post("/time-nodes", json={"id": new_ulid(), "parentId": tf_id, "position": 0, "kind": "point", "title": "子刻"}).status_code == 200
    chk = client.get(f"/change-items/{tf_item['id']}/undo-check").json()
    assert chk["canUndo"] is False and "已经有 1 个了" in str(chk["plain"])

    # 5. note.folder.add 里面放了笔记
    nf_item = _propose(seeded, "note.folder.add")
    _adopt(client, str(nf_item["id"]))
    nf_id = nf_item["payload"]["folderId"]
    assert client.post("/notes", json={"id": new_ulid(), "folderId": nf_id, "body": "夹内笔记"}).status_code == 200
    chk = client.get(f"/change-items/{nf_item['id']}/undo-check").json()
    assert chk["canUndo"] is False and "1 条笔记" in str(chk["plain"])


def test_legacy_shapes_adopt_and_undo_cleanly(seeded: Path, client: TestClient) -> None:
    # 1. 老 time.point.add 没铸 id：后端现铸 ULID 并记录，可撤回
    tp_item = append_item(
        str(seeded), thread_id=THREAD, round_id=_round(), kind="time.point.add",
        target={"parent_id": None, "after_id": None}, payload={"title": "旧提议时刻"}, rationale="老形状", base={},
    )
    res = _adopt(client, str(tp_item["id"]))
    assert res["results"][0]["outcome"] == "adopted"
    minted = get_item(seeded, str(tp_item["id"]))["application"]["timeNodeId"]  # type: ignore[index]
    assert any(n["id"] == minted and n["title"] == "旧提议时刻" for n in load_work(seeded)["timeNodes"])
    assert client.post(f"/change-items/{tp_item['id']}/undo").json()["outcome"] == "reverted"
    assert not any(n["id"] == minted for n in load_work(seeded)["timeNodes"])

    # 2. 老 relation.add 没有 value 键：原 type 落入 value、分类置空
    rel_id = new_ulid()
    rel_item = append_item(
        str(seeded), thread_id=THREAD, round_id=_round(), kind="relation.add",
        target={"a_id": "k1", "b_id": "k3"},
        payload={"id": rel_id, "type": "旧仇", "directed": False, "description": "老形状关系"},
        rationale="老形状", base={},
    )
    assert _adopt(client, str(rel_item["id"]))["results"][0]["outcome"] == "adopted"
    rel = next(r for r in load_work(seeded)["relations"] if r["id"] == rel_id)
    assert rel["type"] == "" and rel["value"] == "旧仇"
    assert client.post(f"/change-items/{rel_item['id']}/undo").json()["outcome"] == "reverted"

    # 3. 老 writingRuleAdd 采纳记录没有 scope 键：可撤回
    wr_id = new_ulid()
    wr_item = append_item(
        str(seeded), thread_id=THREAD, round_id=_round(), kind="writing.rule.add",
        target={}, payload={"ruleId": wr_id, "text": "保持克制。"}, rationale="老记录", base={},
    )
    assert client.post("/writing-rules", json={"id": wr_id, "text": "保持克制。"}).status_code == 200
    update_status(seeded, str(wr_item["id"]), "adopted", {"kind": "writingRuleAdd", "ruleId": wr_id, "text": "保持克制。"})
    assert client.get(f"/change-items/{wr_item['id']}/undo-check").json()["canUndo"] is True
    assert client.post(f"/change-items/{wr_item['id']}/undo").json()["outcome"] == "reverted"
    assert not any(r["id"] == wr_id for r in load_work(seeded)["writingRules"])


def test_undo_batch_reverts_add_items_in_reverse_order(seeded: Path, client: TestClient) -> None:
    """同一批先新建故事线、再在它下面建计划节点：批量撤回按倒序先删节点、再删线，两条都撤得回。"""
    sl_item = _propose(seeded, "story_line.add")
    sl_id = sl_item["payload"]["id"]
    batch_id = new_ulid()
    assert _adopt(client, str(sl_item["id"]), batchId=batch_id)["results"][0]["outcome"] == "adopted"
    pn_item = agent_tools.propose_plan_node_add(str(seeded), THREAD, _round(), sl_id, None, None, "新线首节点", "正文。", "挂新线")["item"]
    assert _adopt(client, str(pn_item["id"]), batchId=batch_id)["results"][0]["outcome"] == "adopted"

    groups = client.get("/change-sets", params={"threadId": THREAD, "includeItems": True}).json()
    assert [(one["id"], one["batchId"], one["batchSize"]) for group in groups for one in group["items"]] == [
        (sl_item["id"], batch_id, 2), (pn_item["id"], batch_id, 2),
    ]
    undone = client.post(f"/change-items/batches/{batch_id}/undo")
    assert undone.status_code == 200, undone.text
    body = undone.json()
    assert body["stoppedAt"] is None
    assert body["undone"] == [str(pn_item["id"]), str(sl_item["id"])]
    work = load_work(seeded)
    assert not any(n["id"] == pn_item["payload"]["id"] for n in work["nodes"])
    assert not any(line["id"] == sl_id for line in work["lines"])


def test_locked_and_readonly_refuse_add_without_modifying_book(seeded: Path, client: TestClient) -> None:
    item = _propose(seeded, "chapter.add")
    item_id = str(item["id"])
    toggle_lock(seeded, "volume", "v1")
    before = _dump(seeded)
    res = _adopt(client, item_id)
    assert (res["results"][0]["outcome"], res["results"][0]["code"]) == ("refused", "locked")
    assert _dump(seeded) == before

    toggle_lock(seeded, "volume", "v1")
    set_global_lock(seeded, True)
    before2 = _dump(seeded)
    res2 = _adopt(client, item_id)
    assert (res2["results"][0]["outcome"], res2["results"][0]["code"]) == ("refused", "readonly")
    assert _dump(seeded) == before2
