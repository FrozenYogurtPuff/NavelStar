"""采纳 / 撤回搬到后端，第 5 批 · 设置 / 删除那十类（单子 order-adopt-b5；agent-rest 那一半）。

提议一律用 `agent_tools.propose_*` 记（AI 那几个提议工具背后就是它们，存下来的就是真实形状）；另有几类走 `POST /agent/chat` 让照稿子的模型真调提议工具、
再调 `decide_proposals`（CONTROL 11-25，memory「动采纳这条路要跑跨层回归」）。

覆盖：
1. 八类删除逐类走卡上「应用」和 AI 两条路：书里没了、条目 `adopted`、记录是墓碑形状 `{kind, targetId, tombstoneId}`（CONTROL 11-27 定 ①）、撤得回（原样回来）；
   回给模型的那一句照屏幕上的叫法。
2. 采纳不了的：那一样不在了、里面现在有东西（不给采纳），书一字不动。
3. 判定之后、写之前作者那一笔落库（作者的保存不走采纳锁）：线挂上了节点、文件夹放进了笔记、分类有卡用了、卷里有了章、分组被掏空、笔记正文改了 →
   一字不写，作者那一路 `stale`、AI `needs_author`。
4. 撤不回的：原来的文件夹删了、同一类里又有了同名分类、分组里那几个挪过了（`undo-check` 的 `plain` 说为什么）。
5. 样例书那种不是 ULID 的 id（线 `l2`、卷 `v2`、资料 `m1`、分组 `sf1`）删了照样撤得回（墓碑；~~照记录重建要 ULID~~）。
6. 历史页：AI 采纳的删除在「删除」那一列里，拿回走那张提议卡的撤回（`POST /change-items/{id}/undo`），拿回以后那一条记着拿回过。
7. 前端老路记的照记录重建那一种（老形状）后端照样撤得回。
8. 两类设置：改描述 / 模板 / 字段表；会清值的 AI 回 needs_author、作者没确认回 stale、作者确认了才清，记录的 `droppedValues` 就是清掉的那几格；撤回一个事务写回
   模板和清掉的值，挂到别的线上的节点、换到别的分类的卡上那几格也写回（CONTROL 11-27 定 ③）；撤回途中作者又填了那一格 → 「已经修改」、一字不写。
"""
from __future__ import annotations

import json
import sqlite3
import time
from collections.abc import AsyncIterator, Callable, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient

import backend.agent as agent_module
from backend import adopt, adopt_judge, adopt_rest5, adopt_undo, agent_tools
from backend.app import create_app
from backend.card_categories import create_category, delete_category, update_category
from backend.cards import update_concept, write_card_field_values
from backend.change_set import append_item, get_item, update_status
from backend.manuscript import create_chapter, create_volume, delete_chapter, delete_volume
from backend.materials import create_material, delete_material
from backend.notes import (
    create_note,
    create_note_folder,
    delete_note,
    delete_note_folder,
    update_note,
)
from backend.plan import (
    create_plan_node,
    create_story_line,
    delete_plan_node,
    delete_story_line,
    move_plan_node,
    update_plan_node,
    update_story_line,
)
from backend.storage import connect, load_work, new_ulid
from backend.timeline import delete_time_node, dissolve_folder
from backend.writing_rules import create_writing_rule, delete_writing_rule

THREAD = "work~01ADOPTB5REST000000000001"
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
    """照稿子的模型：一步是一句话、一组工具调用，或一个看着前面几条消息现拼工具调用的函数（拿刚记下的提议 id）。"""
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


def _item_id_from_last_tool_return(messages: Any) -> str:
    from pydantic_ai.messages import ToolReturnPart

    for message in reversed(messages):
        for part in getattr(message, "parts", []):
            if isinstance(part, ToolReturnPart):
                content = part.content if isinstance(part.content, dict) else json.loads(str(part.content))
                return str(content["item"]["id"])
    raise AssertionError("没找到提议工具的回包")


def _maybe(rows: Any, item_id: str) -> dict[str, Any] | None:
    return next((dict(row) for row in rows if row.get("id") == item_id), None)


def _find(rows: Any, item_id: str) -> dict[str, Any]:
    found = _maybe(rows, item_id)
    assert found is not None, item_id
    return found


def _judged_then(monkeypatch: pytest.MonkeyPatch, save: Callable[[], Any]) -> None:
    """判定照常读书、判成能采纳，判完那一刻作者那边的保存落库（作者的保存不走采纳锁，真会插进这一下）。"""
    real = adopt_judge.judge

    def judged_then_saved(item: Any, work: Any) -> Any:
        verdict = real(item, work)
        save()
        return verdict

    monkeypatch.setattr(adopt_judge, "judge", judged_then_saved)


# ---------------------------------------------------------------------------
# 书：样书《巡夜录》上补几样（一条守则、一份新资料、两个笔记文件夹和一条笔记、一条空线、一个没卡用的分类、一个空卷、主线的节点模板、人物分类的字段表）
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class Ids:
    rule: str
    material: str
    folder: str
    note: str
    empty: str
    line: str
    category: str
    volume: str
    mood: str
    tense: str
    calm: str
    remark: str
    people: str
    camp: str
    good: str
    bad: str
    card_note: str


@pytest.fixture
def ids(seeded: Path) -> Ids:
    package = str(seeded)
    rule, material, folder, note, empty, line, category, volume = (new_ulid() for _ in range(8))
    create_writing_rule(package, "少用形容词。", rule)
    create_material(package, {"id": material, "position": 2, "title": "旧档目录", "body": "卷宗编号。", "useWhen": "查旧档时"})
    create_note_folder(package, {"id": folder, "parentId": None, "title": "灵感"})
    create_note(package, {"id": note, "folderId": folder, "body": "第一条笔记。"})
    create_note_folder(package, {"id": empty, "parentId": None, "title": "空夹"})
    create_story_line(package, {"id": line, "position": 2, "title": "空线", "color": "#3cb371"})
    create_category(package, "concept", "法器", category_id=category)
    create_volume(package, {"id": volume, "position": 2, "title": "卷三", "outline": ""})
    mood, tense, calm, remark = new_ulid(), new_ulid(), new_ulid(), new_ulid()
    update_story_line(package, "l1", {"fields": [
        {"id": mood, "name": "情绪", "type": "single", "options": [{"id": tense, "label": "紧张"}, {"id": calm, "label": "松弛"}]},
        {"id": remark, "name": "备注", "type": "text", "options": []},
    ]})
    update_plan_node(package, "n1", {"fieldValues": {mood: tense}})
    update_plan_node(package, "n3", {"fieldValues": {remark: "要快", mood: calm}})
    people = next(one["id"] for one in load_work(seeded)["cardCategories"] if one["kind"] == "concept" and one["name"] == "人物")
    camp, good, bad, card_note = new_ulid(), new_ulid(), new_ulid(), new_ulid()
    update_category(package, people, {"fields": [
        {"id": camp, "name": "阵营", "type": "single", "options": [{"id": good, "label": "正派"}, {"id": bad, "label": "反派"}]},
        {"id": card_note, "name": "备注", "type": "text", "options": []},
    ]})
    write_card_field_values(package, "concept", "k1", time_point_id=None, values={camp: good, card_note: "主角"})
    write_card_field_values(package, "concept", "k1", time_point_id="t3", values={camp: bad})
    write_card_field_values(package, "concept", "k5", time_point_id=None, values={camp: bad})
    return Ids(rule, material, folder, note, empty, line, category, volume, mood, tense, calm, remark, people, camp, good, bad, card_note)


@pytest.fixture
def client(seeded: Path, ids: Ids) -> TestClient:
    return TestClient(create_app(seeded))


# ---------------------------------------------------------------------------
# 八类删除：怎么提、删的是哪一样、记录的类 / 墓碑的种类、回给模型那一句
# ---------------------------------------------------------------------------

Propose = Callable[[str, Ids, str], dict[str, Any]]
There = Callable[[dict[str, Any], Ids], Any]


@dataclass(frozen=True)
class Removal:
    propose: Propose
    there: There
    record: str
    tomb: str
    target: Callable[[Ids], str]
    says: str


def _p(fn: Callable[..., dict[str, Any]], *args: Any, **kwargs: Any) -> Propose:
    def propose(package: str, ids: Ids, round_id: str) -> dict[str, Any]:
        resolved = [arg(ids) if callable(arg) else arg for arg in args]
        result = fn(package, THREAD, round_id, *resolved, **kwargs)
        assert "error" not in result, result
        return cast(dict[str, Any], result["item"])
    return propose


def _folder_and_child(work: dict[str, Any], ids: Ids) -> Any:
    folder = _maybe(work["timeNodes"], "sf1")
    return folder, _find(work["timeNodes"], "t0")["parentId"]


REMOVALS: dict[str, Removal] = {
    "writing.rule.remove": Removal(_p(agent_tools.propose_writing_rule_remove, lambda i: i.rule, "删守则"),
                                   lambda w, i: _maybe(w["writingRules"], i.rule), "writingRuleRemove", "writingRuleRemove",
                                   lambda i: i.rule, "删掉了写作守则「少用形容词。」"),
    "material.remove": Removal(_p(agent_tools.propose_material_remove, lambda i: i.material, "删资料"),
                               lambda w, i: _maybe(w["materials"], i.material), "materialRemove", "materialRemove",
                               lambda i: i.material, "删掉了参考资料「旧档目录」"),
    "note.remove": Removal(_p(agent_tools.propose_note_remove, lambda i: i.note, "删笔记"),
                           lambda w, i: _maybe(w["notes"], i.note), "noteRemove", "noteRemove", lambda i: i.note, "删掉了笔记「"),
    "note.folder.remove": Removal(_p(agent_tools.propose_note_folder_remove, lambda i: i.empty, "删空文件夹"),
                                  lambda w, i: _maybe(w["noteFolders"], i.empty), "noteFolderRemove", "noteFolderRemove",
                                  lambda i: i.empty, "删掉了笔记文件夹「空夹」"),
    "story_line.remove": Removal(_p(agent_tools.propose_story_line, "remove", lambda i: i.line, None, None, None, "删空线"),
                                 lambda w, i: _maybe(w["lines"], i.line), "storyLineRemove", "storyLineRemove",
                                 lambda i: i.line, "删掉了故事线「空线」"),
    "card_category.remove": Removal(_p(agent_tools.propose_card_category, "remove", "concept", lambda i: i.category, None, None, "删分类"),
                                    lambda w, i: _maybe(w["cardCategories"], i.category), "cardCategoryRemove", "cardCategoryRemove",
                                    lambda i: i.category, "删掉了分类「法器」"),
    "volume.remove": Removal(_p(agent_tools.propose_volume, "remove", lambda i: i.volume, None, None, None, "删空卷"),
                             lambda w, i: _maybe(w["volumes"], i.volume), "volumeRemove", "volumeDissolve",
                             lambda i: i.volume, "删掉了卷「卷三」"),
    # 样例书自带的分组 `sf1`（不是 ULID），里面一个时间点 t0。
    "time.folder.dissolve": Removal(_p(agent_tools.propose_time_folder_dissolve, "sf1", "解散"),
                                    _folder_and_child, "timeFolderDissolve", "timeFolderDissolve",
                                    lambda i: "sf1", "解散了时间分组「入司之前」"),
}
assert sorted(REMOVALS) == sorted(adopt_rest5.WRITES.keys() - {"story_line.settings", "card_category.settings"})


@pytest.mark.parametrize("kind", sorted(REMOVALS))
def test_button_adopts_and_undoes_each_removal_through_a_tombstone(kind: str, seeded: Path, ids: Ids, client: TestClient) -> None:
    spec = REMOVALS[kind]
    before = spec.there(load_work(seeded), ids)
    item = spec.propose(str(seeded), ids, _round())
    assert item["kind"] == kind and item["status"] == "pending"

    [one] = _adopt(client, str(item["id"]))["results"]
    assert (one["outcome"], one["code"], one["why"]) == ("adopted", None, None), one
    gone = spec.there(load_work(seeded), ids)
    assert gone != before and (gone is None or kind == "time.folder.dissolve"), gone
    stored = get_item(seeded, str(item["id"]))
    assert stored is not None and stored["status"] == "adopted"
    application = stored["application"]
    assert set(application) == {"kind", "targetId", "tombstoneId"} and application["kind"] == spec.record, application
    assert application["targetId"] == spec.target(ids)
    tombstone = client.get(f"/tombstones/{application['tombstoneId']}").json()
    assert (tombstone["kind"], tombstone["targetId"]) == (spec.tomb, spec.target(ids)), tombstone

    check = client.get(f"/change-items/{item['id']}/undo-check")
    assert check.status_code == 200 and check.json()["canUndo"] is True, check.text
    undone = client.post(f"/change-items/{item['id']}/undo")
    assert undone.status_code == 200, undone.text
    assert (undone.json()["outcome"], undone.json()["code"]) == ("reverted", None), undone.json()
    assert spec.there(load_work(seeded), ids) == before, "撤回要原样放回"
    assert get_item(seeded, str(item["id"]))["status"] == "pending"  # type: ignore[index]


@pytest.mark.parametrize("kind", sorted(REMOVALS))
def test_decide_proposals_adopts_each_removal_and_says_what_went(
    kind: str, seeded: Path, ids: Ids, client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    spec = REMOVALS[kind]
    before = spec.there(load_work(seeded), ids)
    item = spec.propose(str(seeded), ids, _round())
    _say(client, monkeypatch, [_decide((str(item["id"]), "adopt"))])

    [one] = _decided(seeded)
    assert one["outcome"] == "adopted", one
    message = str(one["message"])
    assert message.startswith("已采纳：") and spec.says in message and message.endswith("（能撤回）"), message
    assert spec.there(load_work(seeded), ids) != before
    stored = get_item(seeded, str(item["id"]))
    assert stored is not None and stored["application"]["kind"] == spec.record and "tombstoneId" in stored["application"]


@pytest.mark.parametrize(("tool", "args", "kind"), [
    ("propose_writing_rule", lambda i: {"action": "remove", "id": i.rule, "rationale": "用不上了"}, "writing.rule.remove"),
    ("propose_note", lambda i: {"action": "remove_folder", "id": i.empty, "rationale": "空的"}, "note.folder.remove"),
    ("propose_volume", lambda i: {"action": "remove", "id": i.volume, "rationale": "空卷"}, "volume.remove"),
    ("propose_time_point", lambda i: {"action": "dissolve", "id": "sf1", "rationale": "不分组了"}, "time.folder.dissolve"),
    ("propose_story_line", lambda i: {"action": "set_description", "id": "l1", "description": "沈砚查案这一条。", "rationale": "补描述"},
     "story_line.settings"),
    ("propose_card_category", lambda i: {"action": "set_template", "id": i.people, "template": "外貌：\n来历：", "rationale": "补模板"},
     "card_category.settings"),
])
def test_ai_proposes_with_the_real_tool_then_adopts_it_in_the_same_round(
    tool: str, args: Callable[[Ids], dict[str, Any]], kind: str, seeded: Path, ids: Ids, client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """真实形状：模型真调提议工具记下一条（target / payload / base 照工具拼），同一轮里再调 `decide_proposals` 采纳它。"""
    _say(client, monkeypatch, [
        [(tool, args(ids))],
        lambda messages: _decide((_item_id_from_last_tool_return(messages), "adopt")),
    ], words="照你说的改，改完直接用")
    [one] = _decided(seeded)
    assert one["outcome"] == "adopted", one
    stored = get_item(seeded, str(one["item_id"]))
    assert stored is not None and stored["kind"] == kind and stored["status"] == "adopted"
    work = load_work(seeded)
    if kind == "story_line.settings":
        assert _find(work["lines"], "l1")["description"] == "沈砚查案这一条。"
        assert stored["application"]["kind"] == "storyLineSettings" and stored["application"]["droppedValues"] == {}
    elif kind == "card_category.settings":
        assert _find(work["cardCategories"], ids.people)["template"] == "外貌：\n来历："
        assert stored["application"]["kind"] == "cardCategorySettings" and stored["application"]["droppedValues"] == []
    else:
        assert "tombstoneId" in stored["application"], stored["application"]


# ---------------------------------------------------------------------------
# 2. 采纳不了的：一字不动
# ---------------------------------------------------------------------------

def test_target_gone_refuses_and_writes_nothing(seeded: Path, ids: Ids, client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    item = REMOVALS["material.remove"].propose(str(seeded), ids, _round())
    delete_material(str(seeded), ids.material)
    frozen = _dump(seeded)
    [one] = _adopt(client, str(item["id"]))["results"]
    assert (one["outcome"], one["code"], one["why"]) == ("refused", "target_missing", "这份参考资料已经不在了"), one
    _say(client, monkeypatch, [_decide((str(item["id"]), "adopt"))])
    [ai] = _decided(seeded)
    assert ai["outcome"] == "not_adopted" and "这份参考资料已经不在了" in ai["message"], ai
    assert _dump(seeded) == frozen


def _fill(kind: str, seeded: Path, ids: Ids) -> None:
    """提议之后作者往里放了东西（判定照前端：里面现在有东西就不给采纳）。"""
    package = str(seeded)
    if kind == "story_line.remove":
        create_plan_node(package, {"id": new_ulid(), "lineId": ids.line, "parentId": None, "position": 0, "title": "作者挂的节点", "body": ""})
    elif kind == "note.folder.remove":
        create_note(package, {"id": new_ulid(), "folderId": ids.empty, "body": "作者放进去的。"})
    elif kind == "card_category.remove":
        update_concept(package, "k3", {"type": "法器"})
    elif kind == "volume.remove":
        create_chapter(package, {"id": new_ulid(), "volumeId": ids.volume, "position": 0, "title": "新章", "text": "", "outline": ""})
    elif kind == "time.folder.dissolve":
        delete_time_node(package, "t0")
    elif kind == "note.remove":
        update_note(package, ids.note, {"body": "作者刚改的。"})
    else:
        raise AssertionError(kind)


@pytest.mark.parametrize("kind", ["story_line.remove", "note.folder.remove", "card_category.remove", "volume.remove"])
def test_something_inside_now_refuses_for_everyone(kind: str, seeded: Path, ids: Ids, client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    item = REMOVALS[kind].propose(str(seeded), ids, _round())
    _fill(kind, seeded, ids)
    frozen = _dump(seeded)
    [one] = _adopt(client, str(item["id"]), seen={str(item["id"]): {"outcome": "drifted"}})["results"]
    assert (one["outcome"], one["code"]) == ("refused", "conflict"), one
    _say(client, monkeypatch, [_decide((str(item["id"]), "adopt"))])
    [ai] = _decided(seeded)
    assert ai["outcome"] == "not_adopted", ai
    assert _dump(seeded) == frozen


# ---------------------------------------------------------------------------
# 3. 判定之后、写之前作者那一笔落库：写的那一刻仍是空的 / 正文还是判定读的那一份，不是就一字不写
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("path", ["author", "ai"])
@pytest.mark.parametrize("kind", ["story_line.remove", "note.folder.remove", "card_category.remove", "volume.remove", "time.folder.dissolve",
                                  "note.remove"])
def test_author_save_landing_between_judge_and_write_is_not_overwritten(
    kind: str, path: str, seeded: Path, ids: Ids, client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    spec = REMOVALS[kind]
    item = spec.propose(str(seeded), ids, _round())
    _judged_then(monkeypatch, lambda: _fill(kind, seeded, ids))
    if path == "author":
        [one] = _adopt(client, str(item["id"]))["results"]
        assert (one["outcome"], one["code"], one["why"]) == ("refused", "stale", adopt.STALE), one
    else:
        _say(client, monkeypatch, [_decide((str(item["id"]), "adopt"))])
        [one] = _decided(seeded)
        assert one["outcome"] == "not_adopted" and adopt.NEEDS_AUTHOR in one["message"], one
    work = load_work(seeded)
    if kind == "time.folder.dissolve":
        assert _maybe(work["timeNodes"], "sf1") is not None, "掏空了的分组不解散"
    else:
        assert spec.there(work, ids) is not None, "作者那一笔之后就不删"
    stored = get_item(seeded, str(item["id"]))
    assert stored is not None and stored["status"] == "pending"


# ---------------------------------------------------------------------------
# 4. 撤不回的：说为什么
# ---------------------------------------------------------------------------

def test_undo_refuses_and_says_why(seeded: Path, ids: Ids, client: TestClient) -> None:
    package = str(seeded)
    # 删笔记撤回：原来那个文件夹后来删了。
    note = REMOVALS["note.remove"].propose(package, ids, _round())
    _adopt(client, str(note["id"]))
    delete_note_folder(package, ids.folder)
    check = client.get(f"/change-items/{note['id']}/undo-check").json()
    assert check["canUndo"] is False and check["plain"] == "原来所在的笔记文件夹已被删除。", check
    frozen = _dump(seeded)
    undone = client.post(f"/change-items/{note['id']}/undo").json()
    assert (undone["outcome"], undone["code"]) == ("refused", "modified"), undone
    assert _dump(seeded) == frozen and get_item(seeded, str(note["id"]))["status"] == "adopted"  # type: ignore[index]

    # 删分类撤回：同一类里后来又有了同名的。
    category = REMOVALS["card_category.remove"].propose(package, ids, _round())
    _adopt(client, str(category["id"]))
    create_category(package, "concept", "法器")
    check = client.get(f"/change-items/{category['id']}/undo-check").json()
    assert check["canUndo"] is False and check["plain"] == "已有同名的分类。", check

    # 解散分组撤回：原来里面那一个后来挪走了。
    folder = REMOVALS["time.folder.dissolve"].propose(package, ids, _round())
    _adopt(client, str(folder["id"]))
    delete_time_node(package, "t0")
    check = client.get(f"/change-items/{folder['id']}/undo-check").json()
    assert check["canUndo"] is False and check["plain"] == "原来在其中的时间点已被移动或删除。", check


# ---------------------------------------------------------------------------
# 5. 样例书那种不是 ULID 的 id 删了照样撤得回（墓碑，CONTROL 11-27 定 ①）
# ---------------------------------------------------------------------------

def _sample_removal(kind: str, seeded: Path) -> dict[str, Any]:
    """样例书的线 l2、卷 v2、资料 m1：先把它们腾空（线下的节点、卷里的章删掉），再照提议工具的形状记一条删除。删资料那一个提议工具在提议那一刻就拒
    （「样例书自带的……撤回建不回同一份」，那是照记录重建那时候的理由），照它拼的形状直接记。"""
    package = str(seeded)
    if kind == "story_line.remove":
        delete_plan_node(package, "n5")
        delete_plan_node(package, "n8")
        return cast(dict[str, Any], agent_tools.propose_story_line(package, THREAD, _round(), "remove", "l2", None, None, None, "删线")["item"])
    if kind == "volume.remove":
        delete_chapter(package, "c7")
        delete_chapter(package, "c8")
        return cast(dict[str, Any], agent_tools.propose_volume(package, THREAD, _round(), "remove", "v2", None, None, None, "删卷")["item"])
    material = _find(load_work(seeded)["materials"], "m1")
    return append_item(
        package, thread_id=THREAD, round_id=_round(), kind="material.remove", target={"materialId": "m1"}, payload={"materialId": "m1"},
        rationale="删资料",
        base={"exists": True, "title": material["title"], "body": material["body"], "useWhen": material["useWhen"], "position": 0},
    )


@pytest.mark.parametrize(("kind", "section", "target"), [("story_line.remove", "lines", "l2"), ("volume.remove", "volumes", "v2"),
                                                         ("material.remove", "materials", "m1")])
def test_sample_book_ids_that_are_not_ulids_delete_and_undo(kind: str, section: str, target: str, seeded: Path, ids: Ids, client: TestClient) -> None:
    item = _sample_removal(kind, seeded)
    before = _find(load_work(seeded)[section], target)
    [one] = _adopt(client, str(item["id"]))["results"]
    assert one["outcome"] == "adopted", one
    assert _maybe(load_work(seeded)[section], target) is None
    undone = client.post(f"/change-items/{item['id']}/undo").json()
    assert undone["outcome"] == "reverted", undone
    assert _find(load_work(seeded)[section], target) == before, "同一个 id、原样回来"


# ---------------------------------------------------------------------------
# 6. 历史页：AI 采纳的删除留了墓碑，在「删除」那一列里，拿回走那张提议卡的撤回（CONTROL 11-27 定 ①，行为改了：原来不留墓碑、历史里没有）
# ---------------------------------------------------------------------------

def test_ai_adopted_delete_shows_in_history_and_comes_back_from_there(
    seeded: Path, ids: Ids, client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    item = REMOVALS["material.remove"].propose(str(seeded), ids, _round())
    _say(client, monkeypatch, [_decide((str(item["id"]), "adopt"))])
    tombstone_id = get_item(seeded, str(item["id"]))["application"]["tombstoneId"]  # type: ignore[index]

    listed = client.get("/history/timeline", params={"show": "deleted"})
    assert listed.status_code == 200, listed.text
    [entry] = [one for one in listed.json()["entries"] if one.get("tombstoneId") == tombstone_id]
    assert (entry["kind"], entry["title"], entry["by"], entry["restorable"]) == ("materialRemove", "旧档目录", "proposal", True), entry
    assert entry["proposal"]["itemId"] == item["id"], entry
    # 历史页拿回这一条就是提议卡上的「撤回」（`HistoryPanel.restoreDeletion` → `session.undoRemote`）；通用口子照旧不收提议卡的那一份。
    generic = client.post(f"/tombstones/{tombstone_id}/restore")
    assert generic.status_code == 409 and generic.json()["error"] == "adopted_proposal", generic.text
    back = client.post(f"/change-items/{entry['proposal']['itemId']}/undo")
    assert back.status_code == 200 and back.json()["outcome"] == "reverted", back.text
    assert _find(load_work(seeded)["materials"], ids.material)["title"] == "旧档目录"
    [after] = [one for one in client.get("/history/timeline", params={"show": "deleted"}).json()["entries"] if one.get("tombstoneId") == tombstone_id]
    assert after["restoredAt"] is not None and after["restorable"] is False, after


# ---------------------------------------------------------------------------
# 7. 前端老路记的照记录重建那一种（老形状）后端照样撤得回
# ---------------------------------------------------------------------------

def _position(rows: Any, item_id: str) -> int:
    ordered = sorted(rows, key=lambda row: (int(row.get("position", 0)), str(row["id"])))
    return [str(row["id"]) for row in ordered].index(item_id)


def _legacy(kind: str, seeded: Path, ids: Ids) -> dict[str, Any]:
    """照前端 `applicationOf` 那几支老写法拼的记录（按下那一刻的书），再照前端老路删（不带墓碑）。"""
    package, work = str(seeded), load_work(seeded)
    if kind == "writing.rule.remove":
        rule = _find(work["writingRules"], ids.rule)
        delete_writing_rule(package, ids.rule)
        return {"kind": "writingRuleRemove", "ruleId": ids.rule, "text": rule["text"], "enabled": rule["enabled"], "createdAt": rule["createdAt"],
                "updatedAt": rule["updatedAt"], "sourceChangeItemId": rule["sourceChangeItemId"], "scope": list(rule["scope"])}
    if kind == "material.remove":
        material = _find(work["materials"], ids.material)
        delete_material(package, ids.material)
        return {"kind": "materialRemove", "materialId": ids.material, "title": material["title"], "body": material["body"],
                "useWhen": material["useWhen"], "position": _position(work["materials"], ids.material)}
    if kind == "note.remove":
        note = _find(work["notes"], ids.note)
        delete_note(package, ids.note)
        return {"kind": "noteRemove", "noteId": ids.note, "body": note["body"], "folderId": note["folderId"], "createdAt": note["createdAt"],
                "updatedAt": note["updatedAt"]}
    if kind == "note.folder.remove":
        delete_note_folder(package, ids.empty)
        return {"kind": "noteFolderRemove", "folderId": ids.empty, "title": "空夹", "parentId": None}
    if kind == "story_line.remove":
        line = _find(work["lines"], ids.line)
        delete_story_line(package, ids.line)
        return {"kind": "storyLineRemove", "lineId": ids.line, "title": line["title"], "color": line["color"],
                "position": _position(work["lines"], ids.line), "description": line["description"], "fields": line["fields"]}
    if kind == "card_category.remove":
        category = _find(work["cardCategories"], ids.category)
        delete_category(package, ids.category)
        group = [one for one in work["cardCategories"] if one["kind"] == "concept"]
        return {"kind": "cardCategoryRemove", "categoryId": ids.category, "cardKind": "concept", "name": category["name"],
                "description": category["description"], "template": category["template"], "fields": category["fields"],
                "position": _position(group, ids.category)}
    if kind == "volume.remove":
        volume = _find(work["volumes"], ids.volume)
        delete_volume(package, ids.volume)
        return {"kind": "volumeRemove", "volumeId": ids.volume, "title": volume["title"], "outline": volume["outline"],
                "position": _position(work["volumes"], ids.volume)}
    folder = _find(work["timeNodes"], "sf1")
    dissolve_folder(package, "sf1")
    return {"kind": "timeFolderDissolve", "folderId": "sf1", "title": folder["title"], "description": folder["description"],
            "parentId": folder["parentId"], "position": _position([one for one in work["timeNodes"] if one["parentId"] is None], "sf1"),
            "childIds": ["t0"]}


@pytest.mark.parametrize("kind", sorted(REMOVALS))
def test_records_the_old_frontend_path_wrote_undo_on_the_backend(kind: str, seeded: Path, ids: Ids, client: TestClient) -> None:
    spec = REMOVALS[kind]
    item = spec.propose(str(seeded), ids, _round())
    before = spec.there(load_work(seeded), ids)
    record = _legacy(kind, seeded, ids)
    update_status(seeded, str(item["id"]), "adopted", record)
    assert adopt_undo.parse_application(get_item(seeded, str(item["id"])) or {}) is not None, "老形状照旧认得"
    undone = client.post(f"/change-items/{item['id']}/undo")
    assert undone.status_code == 200 and undone.json()["outcome"] == "reverted", undone.text
    assert spec.there(load_work(seeded), ids) == before


# ---------------------------------------------------------------------------
# 8. 两类设置
# ---------------------------------------------------------------------------

def _line_values(work: dict[str, Any], node_id: str) -> dict[str, Any]:
    return dict(_find(work["nodes"], node_id).get("fieldValues") or {})


def _card_values(work: dict[str, Any], card_id: str) -> dict[str, Any]:
    return dict(_find(work["concepts"], card_id).get("fieldValues") or {})


def _drop_line_template(seeded: Path) -> dict[str, Any]:
    """换主线的节点模板：只留「情绪」的「紧张」（「松弛」那个选项、「备注」那一格去掉）——n3 上那两格要清掉。"""
    return cast(dict[str, Any], agent_tools.propose_story_line(
        str(seeded), THREAD, _round(), "set_template", "l1", None, None, None, "换模板",
        template=[{"name": "情绪", "type": "single", "options": ["紧张"]}],
    )["item"])


def _drop_category_fields(seeded: Path, ids: Ids) -> dict[str, Any]:
    """换人物分类的字段表：只留「阵营」的「正派」——k1 的备注、k1 在 t3 那一刻的「反派」、k5 的「反派」要清掉。"""
    return cast(dict[str, Any], agent_tools.propose_card_category(
        str(seeded), THREAD, _round(), "set_fields", None, ids.people, None, None, "换字段",
        fields=[{"name": "阵营", "type": "single", "options": ["正派"]}],
    )["item"])


def test_story_line_description_adopts_and_undoes(seeded: Path, ids: Ids, client: TestClient) -> None:
    was = _find(load_work(seeded)["lines"], "l1")["description"]
    item = agent_tools.propose_story_line(str(seeded), THREAD, _round(), "set_description", "l1", None, None, None, "补描述",
                                          description="沈砚查案这一条。")["item"]
    [one] = _adopt(client, str(item["id"]))["results"]
    assert one["outcome"] == "adopted", one
    application = get_item(seeded, str(item["id"]))["application"]  # type: ignore[index]
    assert application == {"kind": "storyLineSettings", "lineId": "l1", "before": {"description": was},
                           "after": {"description": "沈砚查案这一条。"}, "droppedValues": {}}
    undone = client.post(f"/change-items/{item['id']}/undo").json()
    assert undone["outcome"] == "reverted", undone
    assert _find(load_work(seeded)["lines"], "l1")["description"] == was


def test_story_line_template_that_drops_values_needs_the_author_to_confirm(
    seeded: Path, ids: Ids, client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    item = _drop_line_template(seeded)
    before = load_work(seeded)
    frozen = _dump(seeded)
    # AI：不替作者确认清值，回给模型的那一句说清会清掉几处（`adopt._fields_drop_why`）。
    _say(client, monkeypatch, [_decide((str(item["id"]), "adopt"))])
    [ai] = _decided(seeded)
    assert ai["outcome"] == "not_adopted" and "采纳这一条会清掉作者在 1 个节点上填过的值" in ai["message"], ai
    assert _dump(seeded) == frozen
    # 作者没确认清值（seen 里没有 dropValues）：照「按下之后又被改过了」，卡上重问。
    [stale] = _adopt(client, str(item["id"]), seen={str(item["id"]): {"outcome": "ready"}})["results"]
    assert (stale["outcome"], stale["code"]) == ("refused", "stale"), stale
    assert _dump(seeded) == frozen
    # 作者确认了：清掉、记下清掉的那几格（就是写事务里前后一比的那一份，同前端 `nodeValuesDropped` 照按下那一刻的书算的）。
    [one] = _adopt(client, str(item["id"]), seen={str(item["id"]): {"outcome": "ready", "dropValues": True}})["results"]
    assert one["outcome"] == "adopted", one
    work = load_work(seeded)
    assert _line_values(work, "n3") == {} and _line_values(work, "n1") == {ids.mood: ids.tense}
    application = get_item(seeded, str(item["id"]))["application"]  # type: ignore[index]
    assert application["droppedValues"] == {"n3": {ids.remark: "要快", ids.mood: ids.calm}}
    assert application["droppedValues"] == adopt_rest5._node_values_dropped(
        ((node["id"], node.get("fieldValues") or {}) for node in before["nodes"]),
        _find(before["lines"], "l1")["fields"], application["after"]["fields"],
    )
    # 撤回：模板和清掉的值一个事务写回。
    undone = client.post(f"/change-items/{item['id']}/undo").json()
    assert undone["outcome"] == "reverted", undone
    back = load_work(seeded)
    assert _find(back["lines"], "l1")["fields"] == _find(before["lines"], "l1")["fields"]
    assert _line_values(back, "n3") == {ids.remark: "要快", ids.mood: ids.calm}


def test_card_category_fields_that_drop_values_record_and_write_them_back(seeded: Path, ids: Ids, client: TestClient) -> None:
    item = _drop_category_fields(seeded, ids)
    before = load_work(seeded)
    [stale] = _adopt(client, str(item["id"]))["results"]
    assert (stale["outcome"], stale["code"]) == ("refused", "stale"), stale
    [one] = _adopt(client, str(item["id"]), seen={str(item["id"]): {"outcome": "ready", "dropValues": True}})["results"]
    assert one["outcome"] == "adopted", one
    work = load_work(seeded)
    assert _card_values(work, "k1") == {ids.camp: {"": ids.good, "t3": None}} and _card_values(work, "k5") == {}
    application = get_item(seeded, str(item["id"]))["application"]  # type: ignore[index]
    dropped = application["droppedValues"]
    assert sorted((one["cardId"], one["fieldId"], one["timePointId"], one["value"]) for one in dropped) == sorted([
        ("k1", ids.camp, "t3", ids.bad), ("k1", ids.card_note, None, "主角"), ("k5", ids.camp, None, ids.bad),
    ])
    assert dropped == adopt_rest5._card_values_dropped(
        [card for card in before["concepts"]], "concept", _find(before["cardCategories"], ids.people)["fields"], application["after"]["fields"],
    ), "同前端 `cardValuesDropped` 照按下那一刻的书算的那一份（先后也一样）"
    undone = client.post(f"/change-items/{item['id']}/undo").json()
    assert undone["outcome"] == "reverted", undone
    back = load_work(seeded)
    assert _find(back["cardCategories"], ids.people)["fields"] == _find(before["cardCategories"], ids.people)["fields"]
    assert _card_values(back, "k1") == _card_values(before, "k1") and _card_values(back, "k5") == _card_values(before, "k5")


def test_undo_writes_back_values_on_a_node_now_on_another_line_and_a_card_now_in_another_category(
    seeded: Path, ids: Ids, client: TestClient,
) -> None:
    """CONTROL 11-27 定 ③：撤回就是放回采纳拿走的东西——挂到别的线上的节点、换到别的分类的卡上被清掉的那几格也写回（那一格还是采纳留下的样子时）。"""
    line = _drop_line_template(seeded)
    _adopt(client, str(line["id"]), seen={str(line["id"]): {"outcome": "ready", "dropValues": True}})
    move_plan_node(str(seeded), "n3", "l2", None, None)
    undone = client.post(f"/change-items/{line['id']}/undo").json()
    assert undone["outcome"] == "reverted", undone
    node = _find(load_work(seeded)["nodes"], "n3")
    assert node["lineId"] == "l2" and node["fieldValues"] == {ids.remark: "要快", ids.mood: ids.calm}

    category = _drop_category_fields(seeded, ids)
    _adopt(client, str(category["id"]), seen={str(category["id"]): {"outcome": "ready", "dropValues": True}})
    update_concept(str(seeded), "k5", {"type": "势力"})
    undone = client.post(f"/change-items/{category['id']}/undo").json()
    assert undone["outcome"] == "reverted", undone
    k5 = _find(load_work(seeded)["concepts"], "k5")
    assert k5["type"] == "势力" and k5["fieldValues"] == {ids.camp: {"": ids.bad}}


def test_settings_undo_refuses_after_the_template_changed_again(seeded: Path, ids: Ids, client: TestClient) -> None:
    item = agent_tools.propose_story_line(str(seeded), THREAD, _round(), "set_description", "l1", None, None, None, "补描述",
                                          description="沈砚查案这一条。")["item"]
    _adopt(client, str(item["id"]))
    update_story_line(str(seeded), "l1", {"description": "作者又写的。"})
    check = client.get(f"/change-items/{item['id']}/undo-check").json()
    assert check["canUndo"] is False and check["plain"] == "作用描述采纳之后又改过，所以不能撤回", check


def test_author_fill_between_undo_check_and_write_back_is_not_overwritten(
    seeded: Path, ids: Ids, client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    item = _drop_line_template(seeded)
    _adopt(client, str(item["id"]), seen={str(item["id"]): {"outcome": "ready", "dropValues": True}})
    adopted = _find(load_work(seeded)["lines"], "l1")["fields"]
    real = adopt_undo.assess

    def assessed_then_filled(*args: Any, **kwargs: Any) -> Any:
        verdict = real(*args, **kwargs)
        update_plan_node(str(seeded), "n3", {"fieldValues": {ids.mood: ids.tense}})
        return verdict

    monkeypatch.setattr(adopt_undo, "assess", assessed_then_filled)
    undone = client.post(f"/change-items/{item['id']}/undo").json()
    assert (undone["outcome"], undone["code"]) == ("refused", "modified"), undone
    work = load_work(seeded)
    assert _line_values(work, "n3") == {ids.mood: ids.tense}, "作者刚填的那一格不许被盖掉"
    assert _find(work["lines"], "l1")["fields"] == adopted, "一个事务：模板也没换回去"
    assert get_item(seeded, str(item["id"]))["status"] == "adopted"  # type: ignore[index]


@pytest.mark.parametrize("path", ["author", "ai"])
def test_template_saved_between_judge_and_write_is_not_overwritten(
    path: str, seeded: Path, ids: Ids, client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """模板那一格 HTTP 那一条不收底稿；采纳那一笔拿判定读的那一份当底稿，在写事务里比（单子 order-adopt-b5）。"""
    item = agent_tools.propose_card_category(str(seeded), THREAD, _round(), "set_fields", None, ids.people, None, None, "加一格",
                                             fields=[{"name": "阵营", "type": "single", "options": ["正派", "反派"]},
                                                     {"name": "备注", "type": "text", "options": []},
                                                     {"name": "境界", "type": "text", "options": []}])["item"]
    mine = [{"id": ids.camp, "name": "阵营", "type": "single", "options": [{"id": ids.good, "label": "正派"}, {"id": ids.bad, "label": "反派"}]}]
    _judged_then(monkeypatch, lambda: update_category(str(seeded), ids.people, {"fields": mine, "dropValues": True}))
    if path == "author":
        [one] = _adopt(client, str(item["id"]))["results"]
        assert (one["outcome"], one["code"]) == ("refused", "stale"), one
    else:
        _say(client, monkeypatch, [_decide((str(item["id"]), "adopt"))])
        [one] = _decided(seeded)
        assert one["outcome"] == "not_adopted" and adopt.NEEDS_AUTHOR in one["message"], one
    assert _find(load_work(seeded)["cardCategories"], ids.people)["fields"] == mine, "作者那一份字段表不许被盖掉"
