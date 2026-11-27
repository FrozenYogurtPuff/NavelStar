"""采纳 / 撤回搬到后端，第 5 批 · 挪动（ADOPTB5：章、节拍、卷、时间点、计划节点、参考资料、笔记、笔记文件夹、故事线、分类的挪动和改节拍范围，11 类，
单子 order-adopt-b5）。

提议一律用 `agent_tools.propose_*` 记（AI 那几个提议工具背后就是它们，存下来的就是真实形状）；AI 那一路走 `POST /agent/chat`，让照稿子的模型真调提议工具、
再调 `decide_proposals`（跨层，CONTROL 11-25）。

覆盖：
1. 11 类逐类走卡上「应用」（`POST /change-items/adopt`）：书变了、条目 `adopted`、记录的类对；撤得回（`undo-check` 说能、`POST …/undo` 写回原样、
   条目回待处理）；采纳之后作者又动过那一组撤不回；目标 / 落点不在了采纳不了、书一字不动。
2. 11 类逐类走 AI（`/agent/chat` 真调提议工具 → `decide_proposals`）：写进书、回给模型的那一句说挪到了哪儿、能撤回。
3. CONTROL 11-27 要钉的：采纳挪章 / 挪资料时作者正好在给同一组排先后（判定之后、写之前落库）——作者排的先后不被整组盖掉，挪的那一个照样落在 `after_id`
   后面；撤回放回作者那一份。
4. 第 3 批附带发现那一条到后端这一层：一趟一起采纳「删章 + 挪同卷章」，两条都采纳、不 422。
5. 判定读过的那几样在判定和写之间被作者的保存改掉（挪笔记那一格、挪章的落点那一章）：一个字不写，作者 `stale`、AI `needs_author`。
6. 挪时间点会让卡的在场区间颠倒：作者确认过 → 当场对调、记进 `swapped`，撤回照记录自己对调回去；没确认 → `stale`、书不动；AI → `needs_author`。
7. 判定比写宽的那几处照旧由写那一层拒（挪笔记文件夹挪进它自己底下）：`write_failed`、书不动。
（合同 `groupOrders` 逐条比移在 `test_adopt_contract.py`，同第 4 批 `chapterWrites`。）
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
from backend import adopt, adopt_judge, adopt_moves, agent_tools
from backend.app import create_app
from backend.card_categories import delete_category, reorder_categories
from backend.change_set import get_item
from backend.manuscript import (
    create_beat,
    create_volume,
    delete_beat,
    delete_chapter,
    delete_volume,
    relocate_chapter,
    reorder_beats,
    reorder_volumes,
    update_beat,
)
from backend.materials import create_material, delete_material, reorder_materials
from backend.notes import (
    create_note,
    create_note_folder,
    delete_note_folder,
    move_note,
    move_note_folder,
)
from backend.plan import delete_plan_node, delete_story_line, move_plan_node, reorder_story_lines
from backend.storage import connect, load_work, new_ulid
from backend.timeline import INVERTED_NEEDS_AUTHOR, delete_time_node, relocate_time_node

THREAD = "work~01ADOPTB5MOVESBACKEND00001"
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


def _undo(client: TestClient, item_id: str) -> dict[str, Any]:
    response = client.post(f"/change-items/{item_id}/undo")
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


def _decide(*item_ids: str) -> list[tuple[str, dict[str, Any]]]:
    return [("decide_proposals", {"decisions": [{"item_id": item_id, "decision": "adopt"} for item_id in item_ids]})]


def _say(client: TestClient, monkeypatch: pytest.MonkeyPatch, steps: Sequence[Any], words: str = "可以，就这么挪") -> None:
    model = _scripted(steps)
    monkeypatch.setattr(agent_module, "configured_model", lambda: model)
    response = client.post(
        "/agent/chat",
        headers={"x-agent-thread-id": THREAD, "x-agent-focus": json.dumps(FOCUS)},
        json={"threadId": THREAD, "runId": f"run-{time.monotonic_ns()}", "messages": [{"id": f"m-{time.monotonic_ns()}", "role": "user", "content": words}],
              "tools": [], "context": [], "forwardedProps": {"contextText": ""}},
    )
    assert response.status_code == 200, response.text
    assert "RUN_ERROR" not in response.text, response.text[-1500:]


def _decided(package: Path) -> list[dict[str, Any]]:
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


def _item_id_from_last_tool_return(messages: Any) -> str:
    """照稿子的模型下一步要用刚记下的那一条：从上一条工具回包里取 `item.id`（真提议工具回给模型的那一份）。"""
    from pydantic_ai.messages import ToolReturnPart

    for message in reversed(messages):
        for part in getattr(message, "parts", []):
            if isinstance(part, ToolReturnPart):
                content = part.content if isinstance(part.content, dict) else json.loads(str(part.content))
                return str(content["item"]["id"])
    raise AssertionError("没找到提议工具的回包")


def _ordered(rows: Any, **where: Any) -> list[str]:
    return [str(row["id"]) for row in sorted((row for row in rows if all(row.get(key) == value for key, value in where.items())),
                                             key=lambda row: (row["position"], row["id"]))]


def _chapter(work: dict[str, Any], chapter_id: str) -> dict[str, Any]:
    return next(one for one in work["chapters"] if one["id"] == chapter_id)


def _beat(work: dict[str, Any], beat_id: str) -> dict[str, Any]:
    return next(beat for chapter in work["chapters"] for beat in chapter["beats"] if beat["id"] == beat_id)


def _find(rows: Any, item_id: str) -> dict[str, Any]:
    found = next((row for row in rows if row.get("id") == item_id), None)
    assert found is not None, item_id
    return cast(dict[str, Any], found)


# ---------------------------------------------------------------------------
# 书：样书《巡夜录》上补几样它没有的（一卷空卷、c1 里一个没定范围的节拍、三个笔记文件夹、一条笔记）
# ---------------------------------------------------------------------------

@dataclass(frozen=True)
class Ids:
    volume: str
    beat: str
    folder_a: str
    folder_b: str
    folder_c: str
    note: str
    people: str
    place: str


@pytest.fixture
def ids(seeded: Path) -> Ids:
    package = str(seeded)
    volume, beat = new_ulid(), new_ulid()
    create_volume(package, {"id": volume, "position": 2, "title": "卷三 · 空着", "outline": ""})
    create_beat(package, "c1", {"id": beat, "position": 2, "title": "回司", "range": None, "color": "#5b8def", "tailFollowing": False})
    folder_a, folder_b, folder_c, note = new_ulid(), new_ulid(), new_ulid(), new_ulid()
    create_note_folder(package, {"id": folder_a, "parentId": None, "title": "人物"})
    create_note_folder(package, {"id": folder_b, "parentId": None, "title": "地点"})
    create_note_folder(package, {"id": folder_c, "parentId": folder_a, "title": "沈砚"})
    create_note(package, {"id": note, "folderId": folder_a, "body": "沈砚怕水。"})
    categories = load_work(seeded)["cardCategories"]
    people = next(one["id"] for one in categories if one["kind"] == "concept" and one["name"] == "人物")
    place = next(one["id"] for one in categories if one["kind"] == "concept" and one["name"] == "地点")
    return Ids(volume, beat, folder_a, folder_b, folder_c, note, people, place)


@pytest.fixture
def client(seeded: Path, ids: Ids) -> TestClient:
    return TestClient(create_app(seeded))


# ---------------------------------------------------------------------------
# 11 类：怎么提、看哪一组、采纳以后 / 原来是什么样、作者之后怎么再动它（撤不回）、怎么让落点没了（采纳不了）
# ---------------------------------------------------------------------------

Look = Callable[[dict[str, Any], Ids], Any]
Act = Callable[[str, Ids], Any]


@dataclass(frozen=True)
class Move:
    propose: Callable[[str, Ids, str], dict[str, Any]]
    look: Look
    adopted: Callable[[Ids], Any]
    record: str
    disturb: Act
    """采纳之后作者又动了那一组（撤不回）。"""
    remove: Act
    """采纳之前作者删掉了它或落点（采纳不了，`target_missing`）。"""
    tool: tuple[str, Callable[[Ids], dict[str, Any]]]
    """AI 那一路：提议工具名、参数。"""
    says: str
    """回给模型那一句里要有的字。"""


def _item(result: dict[str, Any]) -> dict[str, Any]:
    assert "error" not in result, result
    return cast(dict[str, Any], result["item"])


def _people_order(work: dict[str, Any], ids: Ids) -> list[str]:
    return _ordered(work["cardCategories"], kind="concept")


def _time_order(work: dict[str, Any], ids: Ids) -> list[str]:
    return _ordered(work["timeNodes"], parentId="sf2")


MOVES: dict[str, Move] = {
    "chapter.move": Move(
        propose=lambda package, ids, round_id: _item(agent_tools.propose_chapter_move(package, THREAD, round_id, "c6", "v1", "c1", "挪前")),
        look=lambda work, ids: _ordered(work["chapters"], volumeId="v1"),
        adopted=lambda ids: ["c1", "c6", "c2", "c3", "c4", "c5"],
        record="chapterMove",
        disturb=lambda package, ids: relocate_chapter(package, "c2", volume_id="v1", ordered_sibling_ids=["c2", "c1", "c6", "c3", "c4", "c5"]),
        remove=lambda package, ids: delete_chapter(package, "c1"),
        tool=("propose_chapter", lambda ids: {"action": "move", "id": "c6", "volume_id": "v1", "after_id": "c1", "rationale": "挪前"}),
        says="把章节「对质」挪到了「卷一 · 青绫」，排在「入司」后面",
    ),
    "beat.move": Move(
        propose=lambda package, ids, round_id: _item(agent_tools.propose_beat_move(package, THREAD, round_id, ids.beat, None, "排前")),
        look=lambda work, ids: [beat["id"] for beat in sorted(_chapter(work, "c1")["beats"], key=lambda one: one["position"])],
        adopted=lambda ids: [ids.beat, "b1", "b2"],
        record="beatMove",
        disturb=lambda package, ids: reorder_beats(package, "c1", [ids.beat, "b2", "b1"]),
        remove=lambda package, ids: delete_beat(package, ids.beat),
        tool=("propose_beat", lambda ids: {"action": "move", "id": ids.beat, "rationale": "排前"}),
        says="把节拍「回司」在这一章里排在最前",
    ),
    "volume.move": Move(
        propose=lambda package, ids, round_id: _item(agent_tools.propose_volume(package, THREAD, round_id, "move", "v1", None, None, ids.volume, "挪后")),
        look=lambda work, ids: _ordered(work["volumes"]),
        adopted=lambda ids: ["v2", ids.volume, "v1"],
        record="volumeMove",
        disturb=lambda package, ids: reorder_volumes(package, [ids.volume, "v2", "v1"]),
        remove=lambda package, ids: delete_volume(package, ids.volume),
        tool=("propose_volume", lambda ids: {"action": "move", "id": "v1", "after_id": ids.volume, "rationale": "挪后"}),
        says="把卷「卷一 · 青绫」挪到了「卷三 · 空着」后面",
    ),
    "story_line.move": Move(
        propose=lambda package, ids, round_id: _item(agent_tools.propose_story_line(package, THREAD, round_id, "move", "l1", None, None, "l2", "挪后")),
        look=lambda work, ids: _ordered(work["lines"]),
        adopted=lambda ids: ["l2", "l1"],
        record="storyLineMove",
        disturb=lambda package, ids: reorder_story_lines(package, ["l1", "l2"]),
        remove=lambda package, ids: delete_story_line(package, "l2"),
        tool=("propose_story_line", lambda ids: {"action": "move", "id": "l1", "after_id": "l2", "rationale": "挪后"}),
        says="把故事线「主线」挪到了「北衙旧案」后面",
    ),
    "card_category.move": Move(
        propose=lambda package, ids, round_id: _item(
            agent_tools.propose_card_category(package, THREAD, round_id, "move", None, ids.people, None, ids.place, "挪后")),
        look=_people_order,
        adopted=lambda ids: ["势力", "物件", "地点", "人物"],  # 比名字：分类 id 是建书时现铸的
        record="cardCategoryMove",
        disturb=lambda package, ids: reorder_categories(package, "concept", list(reversed(_ordered(load_work(package)["cardCategories"], kind="concept")))),
        remove=lambda package, ids: delete_category(package, ids.place),
        tool=("propose_card_category", lambda ids: {"action": "move", "id": ids.people, "after_id": ids.place, "rationale": "挪后"}),
        says="把分类「人物」挪到了分类「地点」后面",
    ),
    "material.move": Move(
        propose=lambda package, ids, round_id: _item(agent_tools.propose_material_move(package, THREAD, round_id, "m1", "m2", "挪后")),
        look=lambda work, ids: _ordered(work["materials"]),
        adopted=lambda ids: ["m2", "m1"],
        record="materialMove",
        disturb=lambda package, ids: reorder_materials(package, ["m1", "m2"]),
        remove=lambda package, ids: delete_material(package, "m2"),
        tool=("propose_material", lambda ids: {"action": "move", "id": "m1", "after_id": "m2", "rationale": "挪后"}),
        says="把参考资料「唐代巡夜职掌摘录」挪到了「青绫与笺纸笔记」后面",
    ),
    "time.point.move": Move(
        propose=lambda package, ids, round_id: _item(agent_tools.propose_time_point_move(package, THREAD, round_id, "t2", "sf2", None, "挪前")),
        look=_time_order,
        adopted=lambda ids: ["t2", "t1", "sf3"],
        record="timePointMove",
        disturb=lambda package, ids: relocate_time_node(package, "t1", parent_id="sf2", ordered_sibling_ids=["t1", "t2", "sf3"]),
        remove=lambda package, ids: delete_time_node(package, "t2"),
        tool=("propose_time_point", lambda ids: {"action": "move", "id": "t2", "parent_id": "sf2", "rationale": "挪前"}),
        says="把时间点「名册被点」挪到了分组「卷一 · 青绫」里，排在最前",
    ),
    "plan.node.move": Move(
        propose=lambda package, ids, round_id: _item(agent_tools.propose_plan_node_relocate(package, THREAD, round_id, "n6", "l2", None, "n5", "换线")),
        look=lambda work, ids: (_ordered(work["nodes"], lineId="l1", parentId=None), _ordered(work["nodes"], lineId="l2", parentId=None)),
        adopted=lambda ids: (["n1", "n3"], ["n5", "n6", "n8"]),
        record="planNodeMove",
        disturb=lambda package, ids: move_plan_node(package, "n6", "l2", None, None),
        remove=lambda package, ids: delete_plan_node(package, "n5"),
        tool=("propose_plan_node", lambda ids: {"action": "relocate", "id": "n6", "line_id": "l2", "after_id": "n5", "rationale": "换线"}),
        says="把计划节点「当众揭穿」挪到了故事线「北衙旧案」的最上层，排在「北衙抄档旧事」后面",
    ),
    "note.move": Move(
        propose=lambda package, ids, round_id: _item(agent_tools.propose_note_move(package, THREAD, round_id, ids.note, ids.folder_b, "挪")),
        look=lambda work, ids: _find(work["notes"], ids.note)["folderId"],
        adopted=lambda ids: ids.folder_b,
        record="noteMove",
        disturb=lambda package, ids: move_note(package, ids.note, None),
        remove=lambda package, ids: delete_note_folder(package, ids.folder_b),
        tool=("propose_note", lambda ids: {"action": "move", "id": ids.note, "folder_id": ids.folder_b, "rationale": "挪"}),
        says="把笔记「沈砚怕水。」挪进了文件夹「地点」",
    ),
    "note.folder.move": Move(
        propose=lambda package, ids, round_id: _item(agent_tools.propose_note_folder_move(package, THREAD, round_id, ids.folder_c, ids.folder_b, "挪")),
        look=lambda work, ids: _find(work["noteFolders"], ids.folder_c)["parentId"],
        adopted=lambda ids: ids.folder_b,
        record="noteFolderMove",
        disturb=lambda package, ids: move_note_folder(package, ids.folder_c, None),
        remove=lambda package, ids: delete_note_folder(package, ids.folder_b),
        tool=("propose_note", lambda ids: {"action": "move_folder", "id": ids.folder_c, "parent_id": ids.folder_b, "rationale": "挪"}),
        says="把笔记文件夹「沈砚」挪到了文件夹「地点」底下",
    ),
    "beat.range": Move(
        propose=lambda package, ids, round_id: _item(agent_tools.propose_beat_range(package, THREAD, round_id, "b6", None, "清范围")),
        look=lambda work, ids: _beat(work, "b6")["range"],
        adopted=lambda ids: None,
        record="beatRange",
        disturb=lambda package, ids: update_beat(package, "b6", {"range": {"start": 105, "end": 200}}),
        remove=lambda package, ids: delete_beat(package, "b6"),
        tool=("propose_beat", lambda ids: {"action": "set_range", "id": "b6", "rationale": "清范围"}),
        says="清掉了节拍「南市火光」的正文范围",
    ),
}


def _category_names(work: dict[str, Any], order: list[str]) -> list[str]:
    names = {one["id"]: one["name"] for one in work["cardCategories"]}
    return [names[one] for one in order]


def _looked(kind: str, work: dict[str, Any], ids: Ids) -> Any:
    seen = MOVES[kind].look(work, ids)
    return _category_names(work, seen) if kind == "card_category.move" else seen


def test_the_eleven_moves_are_on_the_backend() -> None:
    assert set(MOVES) == set(adopt_moves.JUDGES) <= set(adopt.ADOPT_KINDS)


@pytest.mark.parametrize("kind", sorted(MOVES))
def test_button_adopts_and_undoes_each_move(kind: str, seeded: Path, ids: Ids, client: TestClient) -> None:
    spec = MOVES[kind]
    original = _looked(kind, load_work(seeded), ids)
    item = spec.propose(str(seeded), ids, _round())
    [one] = _adopt(client, str(item["id"]))["results"]
    assert one["outcome"] == "adopted", one
    assert _looked(kind, load_work(seeded), ids) == spec.adopted(ids)
    stored = get_item(seeded, str(item["id"]))
    assert stored is not None and stored["status"] == "adopted" and stored["application"]["kind"] == spec.record, stored

    check = client.get(f"/change-items/{item['id']}/undo-check")
    assert check.status_code == 200 and check.json()["canUndo"] is True, check.json()
    undone = _undo(client, str(item["id"]))
    assert undone["outcome"] == "reverted", undone
    assert _looked(kind, load_work(seeded), ids) == original
    assert get_item(seeded, str(item["id"]))["status"] == "pending"  # type: ignore[index]


@pytest.mark.parametrize("kind", sorted(MOVES))
def test_undo_refuses_after_the_author_moved_it_again(kind: str, seeded: Path, ids: Ids, client: TestClient) -> None:
    spec = MOVES[kind]
    item = spec.propose(str(seeded), ids, _round())
    assert _adopt(client, str(item["id"]))["results"][0]["outcome"] == "adopted"
    spec.disturb(str(seeded), ids)
    before = _dump(seeded)
    check = client.get(f"/change-items/{item['id']}/undo-check")
    assert check.status_code == 200 and check.json()["canUndo"] is False, check.json()
    undone = _undo(client, str(item["id"]))
    assert (undone["outcome"], undone["code"]) == ("refused", "modified"), undone
    assert _dump(seeded) == before
    assert get_item(seeded, str(item["id"]))["status"] == "adopted"  # type: ignore[index]


@pytest.mark.parametrize("kind", sorted(MOVES))
def test_target_or_landing_gone_refuses_and_writes_nothing(kind: str, seeded: Path, ids: Ids, client: TestClient) -> None:
    spec = MOVES[kind]
    item = spec.propose(str(seeded), ids, _round())
    spec.remove(str(seeded), ids)
    before = _dump(seeded)
    [one] = _adopt(client, str(item["id"]))["results"]
    assert (one["outcome"], one["code"]) == ("refused", "target_missing"), one
    assert one["why"] == f"{adopt.TARGET_NOUNS[kind]}已经不在了"
    assert _dump(seeded) == before
    assert get_item(seeded, str(item["id"]))["status"] == "pending"  # type: ignore[index]


@pytest.mark.parametrize("kind", sorted(MOVES))
def test_ai_proposes_with_the_real_tool_then_adopts_it_in_the_same_round(
    kind: str, seeded: Path, ids: Ids, client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    spec = MOVES[kind]
    tool, args = spec.tool
    _say(client, monkeypatch, [[(tool, args(ids))], lambda messages: _decide(_item_id_from_last_tool_return(messages))],
         words="照你说的挪，挪完直接用")
    [one] = _decided(seeded)
    assert one["outcome"] == "adopted", one
    message = str(one["message"])
    assert message.startswith("已采纳：") and spec.says in message and message.endswith("（能撤回）"), message
    stored = get_item(seeded, str(one["item_id"]))
    assert stored is not None and stored["kind"] == kind and stored["status"] == "adopted" and stored["application"]["kind"] == spec.record
    assert _looked(kind, load_work(seeded), ids) == spec.adopted(ids)


# ---------------------------------------------------------------------------
# 3. CONTROL 11-27：作者同时在给同一组排先后
# ---------------------------------------------------------------------------

def _between_judge_and_write(monkeypatch: pytest.MonkeyPatch, save: Callable[[], Any]) -> None:
    """判定照常读书、判成能采纳，判完那一刻作者那边的保存落库（作者的保存不走采纳锁，真会插进这一下）。"""
    real = adopt_judge.judge

    def judged_then_saved(item: Any, work: Any) -> Any:
        verdict = real(item, work)
        save()
        return verdict

    monkeypatch.setattr(adopt_judge, "judge", judged_then_saved)


def test_adopting_a_chapter_move_while_the_author_reorders_the_same_volume_keeps_the_authors_order(
    seeded: Path, ids: Ids, client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    item = MOVES["chapter.move"].propose(str(seeded), ids, _round())  # c6 挪到 c1 后面
    real = adopt_judge.judge
    # 判定之后、写之前作者把卷一排成 c3 c2 c1 c4 c5 c6（成员没变，~~整组校验挡不住~~）。
    _between_judge_and_write(monkeypatch, lambda: relocate_chapter(
        str(seeded), "c3", volume_id="v1", ordered_sibling_ids=["c3", "c2", "c1", "c4", "c5", "c6"]))
    [one] = _adopt(client, str(item["id"]))["results"]
    assert one["outcome"] == "adopted", one
    # 作者排的先后留着，挪的那一章落在 c1 后面。
    assert _ordered(load_work(seeded)["chapters"], volumeId="v1") == ["c3", "c2", "c1", "c6", "c4", "c5"]
    record = get_item(seeded, str(item["id"]))["application"]  # type: ignore[index]
    assert record["before"] == {"volumeId": "v1", "siblings": ["c3", "c2", "c1", "c4", "c5", "c6"]}, "记录的 before 是写事务里那一刻（作者排过的）"
    assert record["after"] == {"volumeId": "v1", "siblings": ["c3", "c2", "c1", "c6", "c4", "c5"]}
    # 撤回那一趟不再插作者那一笔（~~`monkeypatch.undo()`~~：连 conftest 的隔离一起撤）。
    monkeypatch.setattr(adopt_judge, "judge", real)
    undone = _undo(client, str(item["id"]))
    assert undone["outcome"] == "reverted", undone
    assert _ordered(load_work(seeded)["chapters"], volumeId="v1") == ["c3", "c2", "c1", "c4", "c5", "c6"], "撤回放回作者那一份"


def test_adopting_a_material_move_while_the_author_reorders_keeps_the_authors_order_and_records_cleanly(
    seeded: Path, ids: Ids, client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    third = new_ulid()
    create_material(str(seeded), {"id": third, "position": 2, "title": "航线图", "body": "", "useWhen": ""})
    item = _item(agent_tools.propose_material_move(str(seeded), THREAD, _round(), "m1", "m2", "挪后"))
    _between_judge_and_write(monkeypatch, lambda: reorder_materials(str(seeded), [third, "m1", "m2"]))
    [one] = _adopt(client, str(item["id"]))["results"]
    # 挪资料那一类的绑定最严（`after == 挪(before)` 逐个对得上）：记录照写事务里那一刻拼，不会 record_failed。
    assert one["outcome"] == "adopted", one
    assert _ordered(load_work(seeded)["materials"]) == [third, "m2", "m1"]


# ---------------------------------------------------------------------------
# 4. 第 3 批附带发现：一起采纳里删章 + 挪同卷章
# ---------------------------------------------------------------------------

def test_removing_a_chapter_and_moving_another_in_the_same_volume_in_one_go_both_land(seeded: Path, ids: Ids, client: TestClient) -> None:
    removed = _item(agent_tools.propose_chapter_remove(str(seeded), THREAD, _round(), "c2", "删"))
    moved = _item(agent_tools.propose_chapter_move(str(seeded), THREAD, _round(), "c5", "v1", "c1", "挪前"))
    outcome = _adopt(client, str(removed["id"]), str(moved["id"]))
    assert [one["outcome"] for one in outcome["results"]] == ["adopted", "adopted"], outcome
    assert _ordered(load_work(seeded)["chapters"], volumeId="v1") == ["c1", "c5", "c3", "c4", "c6"]


# ---------------------------------------------------------------------------
# 5. 判定读过的那几样在判定和写之间被作者的保存改掉
# ---------------------------------------------------------------------------

@pytest.mark.parametrize("path", ["author", "ai"])
def test_author_moving_the_note_between_judge_and_write_is_not_overwritten(
    path: str, seeded: Path, ids: Ids, client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    item = MOVES["note.move"].propose(str(seeded), ids, _round())
    _between_judge_and_write(monkeypatch, lambda: move_note(str(seeded), ids.note, ids.folder_c))
    if path == "author":
        [one] = _adopt(client, str(item["id"]))["results"]
        assert (one["outcome"], one["code"], one["why"]) == ("refused", "stale", adopt.STALE), one
    else:
        _say(client, monkeypatch, [_decide(str(item["id"]))])
        [one] = _decided(seeded)
        assert one["outcome"] == "not_adopted" and adopt.NEEDS_AUTHOR in one["message"], one
    assert _find(load_work(seeded)["notes"], ids.note)["folderId"] == ids.folder_c, "作者那一笔不许被盖掉"
    assert get_item(seeded, str(item["id"]))["status"] == "pending"  # type: ignore[index]


def test_landing_chapter_removed_between_judge_and_write_writes_nothing(
    seeded: Path, ids: Ids, client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    item = MOVES["chapter.move"].propose(str(seeded), ids, _round())  # 落在 c1 后面
    _between_judge_and_write(monkeypatch, lambda: delete_chapter(str(seeded), "c1"))
    [one] = _adopt(client, str(item["id"]))["results"]
    assert (one["outcome"], one["code"]) == ("refused", "stale"), one
    assert _ordered(load_work(seeded)["chapters"], volumeId="v1") == ["c2", "c3", "c4", "c5", "c6"]


# ---------------------------------------------------------------------------
# 6. 挪时间点会让卡的在场区间颠倒
# ---------------------------------------------------------------------------

def _bounded(package: Path) -> None:
    """k1（沈砚）从 t1 登场、到 t2 退场：t1 挪到 t2 后面就颠倒了。"""
    with connect(package) as conn:
        conn.execute("UPDATE concept SET exists_from='t1', exists_until='t2' WHERE id='k1'")
        conn.commit()


def _k1(package: Path) -> tuple[Any, Any]:
    card = _find(load_work(package)["concepts"], "k1")
    return card["existsFrom"], card["existsUntil"]


def _inverting(package: Path) -> dict[str, Any]:
    _bounded(package)
    return _item(agent_tools.propose_time_point_move(str(package), THREAD, _round(), "t1", "sf2", "t2", "挪后"))


def test_author_confirmed_inversion_swaps_the_card_records_it_and_undo_swaps_it_back(seeded: Path, ids: Ids, client: TestClient) -> None:
    item = _inverting(seeded)
    seen = {str(item["id"]): {"outcome": "ready", "confirmInverted": ["k1"]}}
    [one] = _adopt(client, str(item["id"]), seen=seen)["results"]
    assert one["outcome"] == "adopted", one
    assert _time_order(load_work(seeded), ids) == ["t2", "t1", "sf3"]
    assert _k1(seeded) == ("t2", "t1"), "确认过的那一张当场对调"
    record = get_item(seeded, str(item["id"]))["application"]  # type: ignore[index]
    assert record["swapped"] == [{"kind": "concept", "id": "k1"}]
    undone = _undo(client, str(item["id"]))
    assert undone["outcome"] == "reverted", undone
    assert _time_order(load_work(seeded), ids) == ["t1", "t2", "sf3"]
    assert _k1(seeded) == ("t1", "t2"), "撤回照记录里的 swapped 自己对调回去"


def test_author_without_confirmation_gets_stale_and_the_book_does_not_move(seeded: Path, ids: Ids, client: TestClient) -> None:
    item = _inverting(seeded)
    before = _dump(seeded)
    [one] = _adopt(client, str(item["id"]))["results"]
    assert (one["outcome"], one["code"], one["why"]) == ("refused", "stale", adopt.STALE), one
    assert _dump(seeded) == before
    # 确认的不是会颠倒的那一张，同样没盖住。
    [two] = _adopt(client, str(item["id"]), seen={str(item["id"]): {"outcome": "ready", "confirmInverted": ["k2"]}})["results"]
    assert (two["outcome"], two["code"]) == ("refused", "stale"), two
    assert _dump(seeded) == before


def test_ai_leaves_an_inverting_time_move_to_the_author(seeded: Path, ids: Ids, client: TestClient, monkeypatch: pytest.MonkeyPatch) -> None:
    item = _inverting(seeded)
    before = _dump(seeded)
    _say(client, monkeypatch, [_decide(str(item["id"]))])
    [one] = _decided(seeded)
    assert one["outcome"] == "not_adopted" and INVERTED_NEEDS_AUTHOR in one["message"], one
    assert _dump(seeded) == before
    assert get_item(seeded, str(item["id"]))["status"] == "pending"  # type: ignore[index]


def test_undo_of_a_confirmed_inversion_refuses_when_other_cards_would_invert_now(seeded: Path, ids: Ids, client: TestClient) -> None:
    item = _inverting(seeded)
    _adopt(client, str(item["id"]), seen={str(item["id"]): {"outcome": "ready", "confirmInverted": ["k1"]}})
    # 采纳之后作者给 k2 也定了 t2 → t1 的区间（挪回去 t1 回到 t2 前面，k2 就颠倒了），记录里没有它：不带确认不写；作者在确认框点了仍然挪带 confirmInverted 就两张一起对调。
    with connect(seeded) as conn:
        conn.execute("UPDATE concept SET exists_from='t2', exists_until='t1' WHERE id='k2'")
        conn.commit()
    before = _dump(seeded)
    undone = _undo(client, str(item["id"]))
    assert (undone["outcome"], undone["code"]) == ("refused", "modified"), undone
    assert _dump(seeded) == before
    confirmed = client.post(f"/change-items/{item['id']}/undo", json={"confirmInverted": ["k1", "k2"]})
    assert confirmed.status_code == 200, confirmed.text
    assert confirmed.json()["outcome"] == "reverted", confirmed.json()
    assert _time_order(load_work(seeded), ids) == ["t1", "t2", "sf3"]
    assert _k1(seeded) == ("t1", "t2")
    k2 = _find(load_work(seeded)["concepts"], "k2")
    assert (k2["existsFrom"], k2["existsUntil"]) == ("t1", "t2")


# ---------------------------------------------------------------------------
# 7. 判定比写宽的那几处照旧由写那一层拒
# ---------------------------------------------------------------------------

def test_moving_a_note_folder_under_its_own_child_is_refused_by_the_write(seeded: Path, ids: Ids, client: TestClient) -> None:
    item = _item(agent_tools.propose_note_folder_move(str(seeded), THREAD, _round(), ids.folder_a, ids.folder_b, "挪"))
    move_note_folder(str(seeded), ids.folder_b, ids.folder_c)  # 落点那个文件夹后来挂到了它自己底下
    before = _dump(seeded)
    [one] = _adopt(client, str(item["id"]))["results"]
    assert (one["outcome"], one["code"], one["why"]) == ("refused", "write_failed", adopt.WRITE_FAILED), one
    assert _dump(seeded) == before
