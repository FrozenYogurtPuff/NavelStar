"""采纳 / 撤回搬到后端，第 3 批（ADOPTB3：整格改字 20 类，单子 order-adopt-b3）。

提议一律用 `agent_tools.propose_*` 记（AI 那几个提议工具背后就是它们，存下来的就是真实形状：kind 带点号、target / payload / base 照工具拼的）；
另有三类走 `POST /agent/chat` 让照稿子的模型真调提议工具、再调 `decide_proposals`，一份都不手搭（CONTROL 11-25，memory「动采纳这条路要跑跨层回归」）。

覆盖：
1. 20 类逐类走卡上「应用」（`POST /change-items/adopt`）和 AI（`POST /agent/chat` → `decide_proposals`）两条路：书变了、条目 `adopted`、记录的类对；
   撤得回（`undo-check` 说能、`POST …/undo` 写回原值、条目回待处理），回给模型的那一句照屏幕上的叫法。
2. 采纳不了的：那一格在提议之后被作者改过（AI 回 `needs_author`、按钮按着「应用」回 `stale`、按着「覆盖应用」照写）、目标不在、同一类里已有同名分类，
   书一字不动。
3. 判定之后、写之前作者那一笔保存落库（作者的保存不走采纳锁）：一字不写，作者那一路回 `stale`、AI 回 `needs_author`；撤回同理回「已经修改」。
4. `card.fields` 那几格和描述在一个事务里：描述那一步失败，卡上那几格也不动。
5. `card.existence`：AI 那一路不弹框照写，回给模型的那一句带落到区间外几份。
6. 撤回撤不回的：采纳之后又改过、几类带一句具体的为什么（`undo-check` 的 `plain`）。
7. 前端老路采纳出来的记录（真书里那几种：章纲、卡片描述、节点几格、卷纲、资料、节点正文、在场区间、守则、卷名）后端撤得回。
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
from backend import adopt, adopt_judge, adopt_structure, adopt_text, adopt_undo, agent_tools, cards
from backend.app import create_app
from backend.card_categories import update_category
from backend.change_set import append_item, get_item, update_status
from backend.collab import set_global_lock
from backend.locks import toggle_lock
from backend.manuscript import save_outline
from backend.notes import create_note, create_note_folder
from backend.plan import update_story_line
from backend.storage import connect, load_work, new_ulid
from backend.writing_rules import create_writing_rule

THREAD = "work~01ADOPTB3BACKEND0000000001"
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


def _find(rows: Any, item_id: str) -> dict[str, Any]:
    found = next((row for row in rows if row.get("id") == item_id), None)
    assert found is not None, item_id
    return cast(dict[str, Any], found)


def _beat(work: dict[str, Any], beat_id: str) -> dict[str, Any]:
    return next(beat for chapter in work["chapters"] for beat in chapter["beats"] if beat["id"] == beat_id)


def _ref_cells(work: dict[str, Any], node_id: str, ref_id: str) -> tuple[Any, Any, Any]:
    ref = _find(_find(work["nodes"], node_id)["textRefs"], ref_id)
    return ref["from"], ref["to"], ref["timePointId"]


# ---------------------------------------------------------------------------
# 书：样书《巡夜录》上补几样它没有的（笔记、文件夹、守则、线的节点模板、人物分类的字段表）
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class Ids:
    folder: str
    note: str
    rule: str
    camp_field: str
    camp_a: str
    node_field: str
    node_opt: str
    place_category: str


@pytest.fixture
def ids(seeded: Path) -> Ids:
    package = str(seeded)
    folder, note, rule = new_ulid(), new_ulid(), new_ulid()
    create_note_folder(package, {"id": folder, "parentId": None, "title": "灵感"})
    create_note(package, {"id": note, "folderId": folder, "body": "第一条笔记。"})
    create_writing_rule(package, "少用形容词。", rule)
    camp_field, camp_a, camp_b = new_ulid(), new_ulid(), new_ulid()
    node_field, node_opt = new_ulid(), new_ulid()
    work = load_work(seeded)
    people = next(one for one in work["cardCategories"] if one["kind"] == "concept" and one["name"] == "人物")
    update_category(package, people["id"], {"fields": [
        {"id": camp_field, "name": "阵营", "type": "single", "options": [{"id": camp_a, "label": "正派"}, {"id": camp_b, "label": "反派"}]},
    ]})
    update_story_line(package, "l1", {"fields": [{"id": node_field, "name": "情绪", "type": "single", "options": [{"id": node_opt, "label": "紧张"}]}]})
    place = next(one for one in load_work(seeded)["cardCategories"] if one["kind"] == "concept" and one["name"] == "地点")
    return Ids(folder, note, rule, camp_field, camp_a, node_field, node_opt, place["id"])


@pytest.fixture
def client(seeded: Path, ids: Ids) -> TestClient:
    return TestClient(create_app(seeded))


# ---------------------------------------------------------------------------
# 20 类：怎么提、看哪一格、提了改成什么、记录的类、回给模型那一句里要有的字
# ---------------------------------------------------------------------------

Propose = Callable[[str, Ids, str], dict[str, Any]]
Cell = Callable[[dict[str, Any], Ids], Any]


@dataclass(frozen=True)
class Kind:
    propose: Propose
    cell: Cell
    value: Any
    record: str
    says: str


def _p(fn: Callable[..., dict[str, Any]], *args: Any, **kwargs: Any) -> Propose:
    def propose(package: str, ids: Ids, round_id: str) -> dict[str, Any]:
        resolved = [arg(ids) if callable(arg) else arg for arg in args]
        result = fn(package, THREAD, round_id, *resolved, **kwargs)
        assert "error" not in result, result
        return cast(dict[str, Any], result["item"])
    return propose


KINDS: dict[str, Kind] = {
    "chapter.outline": Kind(_p(agent_tools.propose_outline, "chapter", "c1", "沈砚夜里入司，第一次见到名册。", "补章纲"),
                            lambda w, i: _find(w["chapters"], "c1")["outline"], "沈砚夜里入司，第一次见到名册。", "chapterOutline",
                            "改了章节「入司」的章纲"),
    "card.description": Kind(_p(agent_tools.propose_description_change, {"id": "k2"}, "巡夜司掌京城夜禁。", "补描述", at="origin"),
                             lambda w, i: _find(w["concepts"], "k2")["description"], "巡夜司掌京城夜禁。", "card", "改了设定卡「巡夜司」的描述"),
    "plan.node.fields": Kind(_p(agent_tools.propose_plan_node_set_title, "n2", "名册第三十七行之谜", "改标题"),
                             lambda w, i: _find(w["nodes"], "n2")["title"], "名册第三十七行之谜", "planNodeFields",
                             "改了计划节点「名册第三十七行」的几格"),
    "volume.outline": Kind(_p(agent_tools.propose_outline, "volume", "v1", "这一卷写青绫案。", "补卷纲"),
                           lambda w, i: _find(w["volumes"], "v1")["outline"], "这一卷写青绫案。", "volumeOutline", "改了「卷一 · 青绫」的卷纲"),
    "material.edit": Kind(_p(agent_tools.propose_material_edit, "m1", "改过的摘录。", None, "改正文"),
                          lambda w, i: _find(w["materials"], "m1")["body"], "改过的摘录。", "materialEdit", "改了参考资料「唐代巡夜职掌摘录」"),
    "plan.node.body": Kind(_p(agent_tools.propose_description_change, {"id": "n1", "type": "plan.node"}, "沈砚夜里进了巡夜司。", "补摘要"),
                           lambda w, i: _find(w["nodes"], "n1")["body"], "沈砚夜里进了巡夜司。", "node", "改了计划节点「沈砚入巡夜司」的正文"),
    "card.existence": Kind(_p(agent_tools.propose_card_existence, "k4", "t1", None, "北衙从入司夜起在"),
                           lambda w, i: _find(w["concepts"], "k4")["existsFrom"], "t1", "cardExistence", "改了设定卡「北衙」的在场区间"),
    "writing.rule.edit": Kind(_p(agent_tools.propose_writing_rule_edit, lambda i: i.rule, "少用形容词和副词。", "改守则"),
                              lambda w, i: _find(w["writingRules"], i.rule)["text"], "少用形容词和副词。", "writingRuleEdit",
                              "改了写作守则「少用形容词。」"),
    "volume.rename": Kind(_p(agent_tools.propose_volume, "rename", "v2", "卷二 · 南市", None, None, "改卷名"),
                          lambda w, i: _find(w["volumes"], "v2")["title"], "卷二 · 南市", "volumeRename", "把卷「卷二 · 未名」改名为「卷二 · 南市」"),
    "time.point.rename": Kind(_p(agent_tools.propose_time_point_rename, "t1", "入司那一夜", None, "改名"),
                              lambda w, i: _find(w["timeNodes"], "t1")["title"], "入司那一夜", "timePointEdit",
                              "把时间点「入司夜」改名为「入司那一夜」"),
    "chapter.rename": Kind(_p(agent_tools.propose_chapter_rename, "c4", "南市夜火", "改章名"),
                           lambda w, i: _find(w["chapters"], "c4")["title"], "南市夜火", "chapterRename", "把章节「南市」改名为「南市夜火」"),
    "card.fields": Kind(_p(agent_tools.propose_card_rename, "k4", "北衙门", "改卡名"),
                        lambda w, i: _find(w["concepts"], "k4")["title"], "北衙门", "cardFields", "改了设定卡「北衙」的几格"),
    "card.field_values": Kind(_p(agent_tools.propose_card_field_values, "k1", "origin", {"阵营": "正派"}, "填阵营"),
                              lambda w, i: (_find(w["concepts"], "k1").get("fieldValues") or {}).get(i.camp_field, {}).get(""),
                              "<camp_a>", "cardFieldValues", "改了设定卡「沈砚」的字段值"),
    "work.title": Kind(_p(agent_tools.propose_work_title, "巡夜录·新编", "改书名"),
                       lambda w, i: w["title"], "巡夜录·新编", "workTitle", "把书名「巡夜录」改成「巡夜录·新编」"),
    "note.edit": Kind(_p(agent_tools.propose_note_edit, lambda i: i.note, "改过的笔记。", "改笔记"),
                      lambda w, i: _find(w["notes"], i.note)["body"], "改过的笔记。", "noteEdit", "改了笔记「"),
    "note.folder.rename": Kind(_p(agent_tools.propose_note_folder_rename, lambda i: i.folder, "灵感碎片", "改文件夹名"),
                               lambda w, i: _find(w["noteFolders"], i.folder)["title"], "灵感碎片", "noteFolderRename",
                               "把笔记文件夹「灵感」改名为「灵感碎片」"),
    "beat.fields": Kind(_p(agent_tools.propose_beat_fields, "b1", "title", "夜入巡夜司", "改节拍名"),
                        lambda w, i: _beat(w, "b1")["title"], "夜入巡夜司", "beatFields", "改了节拍「"),
    "story_line.rename": Kind(_p(agent_tools.propose_story_line, "rename", "l1", "明线", None, None, "改线名"),
                              lambda w, i: _find(w["lines"], "l1")["title"], "明线", "storyLineRename", "把故事线「主线」改名为「明线」"),
    "card_category.rename": Kind(_p(agent_tools.propose_card_category, "rename", "concept", lambda i: i.place_category, "场所", None, "改分类名"),
                                 lambda w, i: (_find(w["cardCategories"], i.place_category)["name"], _find(w["concepts"], "k4")["type"]),
                                 ("场所", "场所"), "cardCategoryRename", "把分类「地点」改名为「场所」"),
    "plan.node.ref.update": Kind(_p(agent_tools.propose_text_ref_update, "n1", "ref-n1-1", "c1", "b1", "c1", "b2", "t1", "改对应正文"),
                                 lambda w, i: _ref_cells(w, "n1", "ref-n1-1"),
                                 ({"chapterId": "c1", "beatId": "b1"}, {"chapterId": "c1", "beatId": "b2"}, "t1"), "planNodeRefUpdate",
                                 "改了计划节点「沈砚入巡夜司」的一处对应正文"),
}
assert len(KINDS) == 20
# 名单里拿判定读的那一份书当底稿写的（`wants_work`）= 这二十类 + 第 4 批正文两类（`adopt_text`，单子 order-adopt-b4）+ 第 5 批二十一类（另带作者确认过的
# 那两样，`wants_confirm`，单子 order-adopt-b5，测试在 test_adopt_b5_*.py）+ 第 6 批拆合四类（`adopt_structure`，单子 order-adopt-b6）。
assert sorted(KINDS) == sorted(set(json.loads((Path(__file__).resolve().parents[2] / "contracts" / "adopt-on-backend.json").read_text("utf-8"))["kinds"])
                                - {k for k in adopt.ADOPT_KINDS if not adopt.ADOPT_KINDS[k].wants_work or adopt.ADOPT_KINDS[k].wants_confirm}
                                - adopt_text.TEXT_KINDS
                                - set(adopt_structure.JUDGES))


def _value(kind: str, ids: Ids) -> Any:
    value = KINDS[kind].value
    return ids.camp_a if value == "<camp_a>" else value


# ---------------------------------------------------------------------------
# 1. 两条路逐类采纳、撤回
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("kind", sorted(KINDS))
def test_button_adopts_and_undoes_each_change_kind(kind: str, seeded: Path, ids: Ids, client: TestClient) -> None:
    spec = KINDS[kind]
    before = spec.cell(load_work(seeded), ids)
    item = spec.propose(str(seeded), ids, _round())
    assert item["kind"] == kind and item["status"] == "pending"

    body = _adopt(client, str(item["id"]))
    [one] = body["results"]
    assert (one["outcome"], one["code"], one["why"]) == ("adopted", None, None), one
    assert spec.cell(load_work(seeded), ids) == _value(kind, ids)
    stored = get_item(seeded, str(item["id"]))
    assert stored is not None and stored["status"] == "adopted"
    assert stored["application"]["kind"] == spec.record, stored["application"]

    check = client.get(f"/change-items/{item['id']}/undo-check")
    assert check.status_code == 200 and check.json()["canUndo"] is True, check.text
    undone = client.post(f"/change-items/{item['id']}/undo")
    assert undone.status_code == 200, undone.text
    assert (undone.json()["outcome"], undone.json()["code"]) == ("reverted", None), undone.json()
    assert spec.cell(load_work(seeded), ids) == before, "撤回要写回采纳之前那一份"
    assert get_item(seeded, str(item["id"]))["status"] == "pending"  # type: ignore[index]


@pytest.mark.parametrize("kind", sorted(KINDS))
def test_decide_proposals_adopts_each_change_kind_and_says_what_changed(
    kind: str, seeded: Path, ids: Ids, client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    spec = KINDS[kind]
    item = spec.propose(str(seeded), ids, _round())
    _say(client, monkeypatch, [_decide((str(item["id"]), "adopt"))])

    [one] = _decided(seeded)
    assert one["outcome"] == "adopted", one
    message = str(one["message"])
    assert message.startswith("已采纳：") and spec.says in message and message.endswith("能撤回）"), message
    assert "目标名称未知" not in message, message
    assert spec.cell(load_work(seeded), ids) == _value(kind, ids)
    stored = get_item(seeded, str(item["id"]))
    assert stored is not None and stored["status"] == "adopted" and stored["application"]["kind"] == spec.record


def _item_id_from_last_tool_return(messages: Any) -> str:
    """照稿子的模型下一步要用刚记下的那一条：从上一条工具回包里取 `item.id`（真提议工具回给模型的那一份）。"""
    from pydantic_ai.messages import ToolReturnPart

    for message in reversed(messages):
        for part in getattr(message, "parts", []):
            if isinstance(part, ToolReturnPart):
                content = part.content if isinstance(part.content, dict) else json.loads(str(part.content))
                return str(content["item"]["id"])
    raise AssertionError("没找到提议工具的回包")


@pytest.mark.parametrize(("tool", "args", "kind"), [
    ("propose_outline", {"scope": "chapter", "id": "c3", "outline": "青绫纸送到巡夜司。", "rationale": "补章纲"}, "chapter.outline"),
    ("propose_card", {"action": "set_description", "id": "k3", "at": "origin", "description": "一种只在北衙用的笺纸。", "rationale": "补描述"},
     "card.description"),
    ("propose_plan_node", {"action": "set_title", "id": "n3", "title": "青绫私信到手", "rationale": "改标题"}, "plan.node.fields"),
])
def test_ai_proposes_with_the_real_tool_then_adopts_it_in_the_same_round(
    tool: str, args: dict[str, Any], kind: str, seeded: Path, ids: Ids, client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """真实形状：模型真调提议工具记下一条（kind 带点号、target / payload / base 照工具拼），同一轮里再调 `decide_proposals` 采纳它。"""
    _say(client, monkeypatch, [
        [(tool, args)],
        lambda messages: _decide((_item_id_from_last_tool_return(messages), "adopt")),
    ], words="照你说的改，改完直接用")
    [one] = _decided(seeded)
    assert one["outcome"] == "adopted", one
    stored = get_item(seeded, str(one["item_id"]))
    assert stored is not None and stored["kind"] == kind and stored["status"] == "adopted"
    assert stored["application"]["kind"] == {"chapter.outline": "chapterOutline", "card.description": "card",
                                             "plan.node.fields": "planNodeFields"}[kind]
    work = load_work(seeded)
    if kind == "chapter.outline":
        assert _find(work["chapters"], "c3")["outline"] == "青绫纸送到巡夜司。"
    elif kind == "card.description":
        assert _find(work["concepts"], "k3")["description"] == "一种只在北衙用的笺纸。"
    else:
        assert _find(work["nodes"], "n3")["title"] == "青绫私信到手"


# ---------------------------------------------------------------------------
# 2. 采纳不了的：一字不动
# ---------------------------------------------------------------------------

def test_author_edited_the_cell_after_the_proposal_ai_leaves_it_and_button_needs_override(
    seeded: Path, ids: Ids, client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    item = KINDS["chapter.outline"].propose(str(seeded), ids, _round())
    save_outline(str(seeded), "chapter", "c1", "作者自己写的章纲。")
    frozen = _dump(seeded)

    _say(client, monkeypatch, [_decide((str(item["id"]), "adopt"))])
    [one] = _decided(seeded)
    assert one["outcome"] == "not_adopted" and adopt.NEEDS_AUTHOR in one["message"], one
    assert _dump(seeded) == frozen, "AI 那一路判成原文已变一字不写（D-1）"

    [stale] = _adopt(client, str(item["id"]), seen={str(item["id"]): {"outcome": "ready"}})["results"]
    assert (stale["outcome"], stale["code"]) == ("refused", "stale"), stale
    assert _dump(seeded) == frozen

    [over] = _adopt(client, str(item["id"]), seen={str(item["id"]): {"outcome": "drifted"}})["results"]
    assert over["outcome"] == "adopted", over
    assert _find(load_work(seeded)["chapters"], "c1")["outline"] == "沈砚夜里入司，第一次见到名册。"


def test_target_gone_refuses_and_writes_nothing(seeded: Path, ids: Ids, client: TestClient) -> None:
    item = KINDS["note.edit"].propose(str(seeded), ids, _round())
    client.delete(f"/notes/{ids.note}").raise_for_status()
    frozen = _dump(seeded)
    [one] = _adopt(client, str(item["id"]))["results"]
    assert (one["outcome"], one["code"]) == ("refused", "target_missing"), one
    assert one["why"] == "这条笔记已经不在了"
    assert _dump(seeded) == frozen


def test_card_category_rename_to_a_taken_name_is_refused_for_author_and_ai(
    seeded: Path, ids: Ids, client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    item = KINDS["card_category.rename"].propose(str(seeded), ids, _round())
    # 提议之后作者把另一个分类改成了这个名字：同一类里不能重名，谁都不写。
    other = next(one for one in load_work(seeded)["cardCategories"] if one["name"] == "物件")
    client.patch(f"/card-categories/{other['id']}", json={"name": "场所"}).raise_for_status()
    frozen = _dump(seeded)
    [mine] = _adopt(client, str(item["id"]), seen={str(item["id"]): {"outcome": "drifted"}})["results"]
    assert (mine["outcome"], mine["code"]) == ("refused", "conflict"), mine
    assert "「场所」" in mine["why"], mine
    _say(client, monkeypatch, [_decide((str(item["id"]), "adopt"))])
    [ai] = _decided(seeded)
    assert ai["outcome"] == "not_adopted" and "「场所」" in ai["message"], ai
    assert _dump(seeded) == frozen


def test_locked_and_readonly_refuse_change_kinds(seeded: Path, ids: Ids, client: TestClient) -> None:
    item = KINDS["chapter.outline"].propose(str(seeded), ids, _round())
    toggle_lock(str(seeded), "chapter", "c1")
    frozen = _dump(seeded)
    [one] = _adopt(client, str(item["id"]))["results"]
    assert (one["outcome"], one["code"]) == ("refused", "locked"), one
    assert _dump(seeded) == frozen
    toggle_lock(str(seeded), "chapter", "c1")
    set_global_lock(str(seeded), True)
    unlocked = _dump(seeded)
    [two] = _adopt(client, str(item["id"]))["results"]
    assert (two["outcome"], two["code"]) == ("refused", "readonly"), two
    assert _dump(seeded) == unlocked


# ---------------------------------------------------------------------------
# 3. 判定之后、写之前作者那一笔保存落库（CONTROL 11-25 要钉的那一条）
# ---------------------------------------------------------------------------

def _save_between_judge_and_write(monkeypatch: pytest.MonkeyPatch, save: Callable[[], Any]) -> None:
    """判定照常读书、判成能采纳，判完那一刻作者那边的保存落库（作者的保存不走采纳锁，真会插进这一下）。"""
    real = adopt_judge.judge

    def judged_then_saved(item: Any, work: Any) -> Any:
        verdict = real(item, work)
        save()
        return verdict

    monkeypatch.setattr(adopt_judge, "judge", judged_then_saved)


@pytest.mark.parametrize("path", ["author", "ai"])
def test_author_save_landing_between_judge_and_write_is_not_overwritten(
    path: str, seeded: Path, ids: Ids, client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    item = KINDS["card.description"].propose(str(seeded), ids, _round())
    _save_between_judge_and_write(monkeypatch, lambda: cards.write_card_text(str(seeded), "concept", "k2", time_point_id=None, text="作者刚存上的。"))
    if path == "author":
        [one] = _adopt(client, str(item["id"]))["results"]
        assert (one["outcome"], one["code"], one["why"]) == ("refused", "stale", adopt.STALE), one
    else:
        _say(client, monkeypatch, [_decide((str(item["id"]), "adopt"))])
        [one] = _decided(seeded)
        assert one["outcome"] == "not_adopted" and adopt.NEEDS_AUTHOR in one["message"], one
    assert _find(load_work(seeded)["concepts"], "k2")["description"] == "作者刚存上的。", "作者那一笔不许被盖掉"
    assert get_item(seeded, str(item["id"]))["status"] == "pending"  # type: ignore[index]


def test_author_save_landing_between_undo_check_and_write_back_is_not_overwritten(
    seeded: Path, ids: Ids, client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    item = KINDS["chapter.outline"].propose(str(seeded), ids, _round())
    _adopt(client, str(item["id"]))
    real = adopt_undo.assess

    def assessed_then_saved(*args: Any, **kwargs: Any) -> Any:
        verdict = real(*args, **kwargs)
        save_outline(str(seeded), "chapter", "c1", "撤回途中作者又写的。")
        return verdict

    monkeypatch.setattr(adopt_undo, "assess", assessed_then_saved)
    undone = client.post(f"/change-items/{item['id']}/undo")
    assert undone.status_code == 200, undone.text
    assert (undone.json()["outcome"], undone.json()["code"]) == ("refused", "modified"), undone.json()
    assert _find(load_work(seeded)["chapters"], "c1")["outline"] == "撤回途中作者又写的。"
    assert get_item(seeded, str(item["id"]))["status"] == "adopted"  # type: ignore[index]


# ---------------------------------------------------------------------------
# 4. card.fields 一个事务
# ---------------------------------------------------------------------------

def test_card_fields_cells_and_description_land_together_or_not_at_all(seeded: Path, ids: Ids, client: TestClient,
                                                                        monkeypatch: pytest.MonkeyPatch) -> None:
    # 换分类那一种提议会把描述一起套成新分类的模板（`propose_card_type`）；这里直接记一条两样都带的。
    work = load_work(seeded)
    card = _find(work["concepts"], "k4")
    item = append_item(
        str(seeded), thread_id=THREAD, round_id=_round(), kind="card.fields", target={"kind": "concept", "id": "k4"},
        payload={"title": "北衙门", "description": "北衙旧署。"}, rationale="改名补描述",
        base={"exists": True, "kind": "concept", "id": "k4", "cardType": card["type"], "description": card["description"],
              "aliases": list(card["aliases"]), "title": card["title"]},
    )

    def broken(*args: Any, **kwargs: Any) -> None:
        raise cards.CardConstraintError("描述那一步失败")

    # 只撤自己这一处（~~`monkeypatch.undo()`~~，CONTROL 11-26）。
    with monkeypatch.context() as patched:
        patched.setattr(cards, "_write_card_text_conn", broken)
        frozen = _dump(seeded)
        [one] = _adopt(client, str(item["id"]))["results"]
        assert (one["outcome"], one["code"]) == ("refused", "write_failed"), one
        assert _dump(seeded) == frozen, "描述没写成，卡上那几格也不许留着"

    [two] = _adopt(client, str(item["id"]))["results"]
    assert two["outcome"] == "adopted", two
    k4 = _find(load_work(seeded)["concepts"], "k4")
    assert (k4["title"], k4["description"]) == ("北衙门", "北衙旧署。")


# ---------------------------------------------------------------------------
# 5. card.existence：AI 不弹框照写，回给模型那一句带数
# ---------------------------------------------------------------------------

def test_ai_narrows_existence_without_a_dialog_and_tells_how_many_versions_fall_outside(
    seeded: Path, ids: Ids, client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    # 沈砚（k1）在「青绫抵司」（t3）有一份描述；登场挪到「南市火后」（t4），那一份落到区间外。
    item = agent_tools.propose_card_existence(str(seeded), THREAD, _round(), "k1", "t4", None, "沈砚南市火后才登场")["item"]
    _say(client, monkeypatch, [_decide((str(item["id"]), "adopt"))])
    [one] = _decided(seeded)
    assert one["outcome"] == "adopted", one
    assert "有 1 份版本落到在场区间外、暂时读不到" in one["message"], one["message"]
    k1 = _find(load_work(seeded)["concepts"], "k1")
    assert k1["existsFrom"] == "t4" and "t3" in k1["snapshots"], "区间外的版本不删"
    undone = client.post(f"/change-items/{item['id']}/undo")
    assert undone.json()["outcome"] == "reverted", undone.json()
    assert _find(load_work(seeded)["concepts"], "k1")["existsFrom"] is None


# ---------------------------------------------------------------------------
# 6. 撤不回的
# ---------------------------------------------------------------------------

def test_undo_refuses_after_the_cell_changed_again(seeded: Path, ids: Ids, client: TestClient) -> None:
    item = KINDS["volume.outline"].propose(str(seeded), ids, _round())
    _adopt(client, str(item["id"]))
    save_outline(str(seeded), "volume", "v1", "又改了一遍。")
    check = client.get(f"/change-items/{item['id']}/undo-check").json()
    assert (check["canUndo"], check["code"]) == (False, "modified"), check
    frozen = _dump(seeded)
    undone = client.post(f"/change-items/{item['id']}/undo").json()
    assert (undone["outcome"], undone["code"]) == ("refused", "modified"), undone
    assert _dump(seeded) == frozen


def test_undo_says_why_for_the_named_reasons(seeded: Path, ids: Ids, client: TestClient) -> None:
    # 分类改名撤回：旧名字被同一类的另一个分类用了。
    item = KINDS["card_category.rename"].propose(str(seeded), ids, _round())
    _adopt(client, str(item["id"]))
    other = next(one for one in load_work(seeded)["cardCategories"] if one["name"] == "物件")
    client.patch(f"/card-categories/{other['id']}", json={"name": "地点"}).raise_for_status()
    check = client.get(f"/change-items/{item['id']}/undo-check").json()
    assert check["canUndo"] is False and check["plain"] == "概念分类里现在已经有叫「地点」的了，同一类里分类名不能重，所以不能撤回", check

    # 字段值撤回：那一格采纳之后又改过。
    values = KINDS["card.field_values"].propose(str(seeded), ids, _round())
    _adopt(client, str(values["id"]))
    client.put("/cards/concept/k1/field-values", json={"timePointId": None, "values": {ids.camp_field: None}}).raise_for_status()
    check = client.get(f"/change-items/{values['id']}/undo-check").json()
    assert check["canUndo"] is False and check["plain"] == "「阵营」采纳之后又改过，所以不能撤回", check


# ---------------------------------------------------------------------------
# 7. 前端老路采纳出来的记录（真书里那几种）后端撤得回
# ---------------------------------------------------------------------------

LEGACY_WRITE: dict[str, tuple[Callable[[TestClient, Ids], Any], Callable[[dict[str, Any], dict[str, Any], Ids], dict[str, Any]]]] = {
    # 真书里带记录的那几种：照前端 `applicationOf` 那一份手写记录（驼峰键），书照前端那条路写（HTTP 那几条整格保存）。
    "chapter.outline": (
        lambda c, i: c.put("/chapters/c1/outline", json={"text": "沈砚夜里入司，第一次见到名册。"}).raise_for_status(),
        lambda item, before, i: {"kind": "chapterOutline", "chapterId": "c1", "before": "", "after": "沈砚夜里入司，第一次见到名册。"},
    ),
    "volume.outline": (
        lambda c, i: c.put("/volumes/v1/outline", json={"text": "这一卷写青绫案。"}).raise_for_status(),
        lambda item, before, i: {"kind": "volumeOutline", "volumeId": "v1", "before": "", "after": "这一卷写青绫案。"},
    ),
    "card.description": (
        lambda c, i: c.put("/cards/concept/k2/text", json={"timePointId": None, "text": "巡夜司掌京城夜禁。"}).raise_for_status(),
        lambda item, before, i: {"kind": "card", "cardKind": "concept", "cardId": "k2", "at": None, "hadOwnVersion": True,
                                 "before": _find(before["concepts"], "k2")["description"], "after": "巡夜司掌京城夜禁。"},
    ),
    "plan.node.fields": (
        lambda c, i: c.patch("/plan-nodes/n2", json={"title": "名册第三十七行之谜"}).raise_for_status(),
        lambda item, before, i: {"kind": "planNodeFields", "planNodeId": "n2", "before": {"title": "名册第三十七行"},
                                 "after": {"title": "名册第三十七行之谜"}},
    ),
    "material.edit": (
        lambda c, i: c.patch("/materials/m1", json={"body": "改过的摘录。"}).raise_for_status(),
        lambda item, before, i: {"kind": "materialEdit", "materialId": "m1", "before": {"body": _find(before["materials"], "m1")["body"]},
                                 "after": {"body": "改过的摘录。"}},
    ),
    "plan.node.body": (
        lambda c, i: c.patch("/plan-nodes/n1", json={"body": "沈砚夜里进了巡夜司。"}).raise_for_status(),
        lambda item, before, i: {"kind": "node", "nodeId": "n1", "before": _find(before["nodes"], "n1")["body"], "after": "沈砚夜里进了巡夜司。"},
    ),
    "card.existence": (
        lambda c, i: c.patch("/cards/concept/k4/existence", json={"existsFrom": "t1"}).raise_for_status(),
        lambda item, before, i: {"kind": "cardExistence", "cardKind": "concept", "cardId": "k4", "before": {"existsFrom": None},
                                 "after": {"existsFrom": "t1"}},
    ),
    "writing.rule.edit": (
        lambda c, i: c.patch(f"/writing-rules/{i.rule}", json={"text": "少用形容词和副词。"}).raise_for_status(),
        lambda item, before, i: {"kind": "writingRuleEdit", "ruleId": i.rule, "before": {"text": "少用形容词。"},
                                 "after": {"text": "少用形容词和副词。"}, "updatedAt": _find(before["writingRules"], i.rule)["updatedAt"]},
    ),
    "volume.rename": (
        lambda c, i: c.patch("/volumes/v2", json={"title": "卷二 · 南市"}).raise_for_status(),
        lambda item, before, i: {"kind": "volumeRename", "volumeId": "v2", "before": {"title": "卷二 · 未名"}, "after": {"title": "卷二 · 南市"}},
    ),
}


@pytest.mark.parametrize("kind", sorted(LEGACY_WRITE))
def test_records_the_old_frontend_path_wrote_undo_on_the_backend(kind: str, seeded: Path, ids: Ids, client: TestClient) -> None:
    """过渡期任何一边都撤得了任何一条记录（设计第七节）：前端老路写书、`PATCH …/status` 记 `adopted` 那一份记录，后端照它撤。"""
    spec = KINDS[kind]
    item = spec.propose(str(seeded), ids, _round())
    before_work = load_work(seeded)
    original = spec.cell(before_work, ids)
    write, record = LEGACY_WRITE[kind]
    write(client, ids)
    update_status(seeded, str(item["id"]), "adopted", record(item, before_work, ids))

    undone = client.post(f"/change-items/{item['id']}/undo")
    assert undone.status_code == 200 and undone.json()["outcome"] == "reverted", undone.text
    assert spec.cell(load_work(seeded), ids) == original
    if kind == "writing.rule.edit":
        rule = _find(load_work(seeded)["writingRules"], ids.rule)
        assert rule["updatedAt"] == _find(before_work["writingRules"], ids.rule)["updatedAt"], "撤回连最后修改时间一起写回"
