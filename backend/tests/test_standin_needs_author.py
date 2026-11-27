"""全自动替身拍板前就知道哪几条要作者自己定（H1 跟进单 order-be-standin-needs-author）——走真路由 `POST /agent/threads/{id}/auto-step`。

- 前端那一格（`AutoStepBody.needsAuthor`）里的条目，简报里那一条挂「要作者自己定」那一行、带上卡上那一句。
- 后端自己判得了的不被它改：原文已变（名单内的类）、挪了会让在场区间颠倒（单 10）、会清掉作者填的值（单 11）照后端；那一格只能加标、不能去标。
- 不在待处理清单里的 id 不认；不带这一格的老请求照旧。
- 这一格不是一道闸：替身拍了 adopt 一条带标的，名单内的照旧由后端挡（needs_author），名单外的照旧交给前端那只手（后端不写）。

顺带两处（单 18 fe 报的后端的事，同一条 AI 采纳那一路）：
- 删时间点 / 文件夹采纳成了，回给模型那一句带上连带的数（同作者自己删时框里那几个数；样书的数同 exp 夹具 `f/tp_remove.out.json`）。
- 删时间点的提议 base 记下是不是文件夹（`isGroup`，合同 `contracts/proposal-payloads.json` 的 `bases`）。
"""
from __future__ import annotations

import json
import time
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

import backend.agent as agent_module
from backend import adopt, agent_tools
from backend.app import create_app
from backend.auto_step import DRIFTED_LINE, NEEDS_AUTHOR_LINE
from backend.change_set import get_item, list_pending_thread_items
from backend.storage import load_work
from backend.timeline import INVERTED_NEEDS_AUTHOR, time_node_impact

from .test_adopt import THREAD as ADOPT_THREAD
from .test_adopt import _decide, _decided, _say
from .test_auto_step import GOAL, SAY, THREAD, _chat, _chat_model, _stand_in, _StandIn, _step
from .test_field_drop import CARD, JIAN, MO, NOTE, TAGS, _category, _fields, _put

ROOT = Path(__file__).resolve().parents[2]
BASES: dict[str, Any] = json.loads((ROOT / "contracts" / "proposal-payloads.json").read_text(encoding="utf-8"))["bases"]


@pytest.fixture
def book(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> tuple[Path, TestClient]:
    """同 test_auto_step 的 `book`：一条对话，作者写了目标（第 0 步），AI 给了两个方向；清单是空的，各条测试自己记。"""
    monkeypatch.setattr(agent_module, "configured_model", lambda *_: _chat_model(offer_directions=True))
    client = TestClient(create_app(seeded))
    assert _chat(client, GOAL, run_id="run-goal").status_code == 200
    return seeded, client


@pytest.fixture
def adopt_client(seeded: Path) -> TestClient:
    return TestClient(create_app(seeded))


def _round() -> str:
    return f"round-{time.monotonic_ns()}"


def _rows(brief: str) -> dict[str, str]:
    """简报里待处理那几条各一行：`{条目 id: 那一行}`（方向那几行也以「- id=」起头，不算）。"""
    return {line.split("；")[0].removeprefix("- id="): line for line in brief.splitlines() if line.startswith("- id=") and "；类：" in line}


def _lines(stand_in: _StandIn, index: int = -1) -> dict[str, str]:
    """替身第 `index` 次被问到的简报里，待处理那几条各一行。"""
    return _rows(stand_in.briefs[index])


def _ask(client: TestClient, monkeypatch: pytest.MonkeyPatch, step: int = 1, **body: Any) -> tuple[_StandIn, dict[str, Any]]:
    """替身走一步（这一步不拍板，只说下一句），交回替身那一侧和回包。"""
    stand_in = _StandIn({"decisions": [], "next": SAY})
    _stand_in(monkeypatch, stand_in)
    response = _step(client, step, **body)
    assert response.status_code == 200, response.text
    return stand_in, response.json()


def _merge(package: Path, first: str, second: str) -> str:
    """合章提议（第 6 批 order-adopt-b6 后已归后端采纳，未改过时 `_drifted` 回 False）。"""
    return str(agent_tools.propose_chapter_merge(str(package), THREAD, _round(), [first, second], first, "补齐第一章")["item"]["id"])


def _drifted_removal(client: TestClient, package: Path) -> str:
    """名单内、后端判成原文已变的一条：提议删「三年前」（t0），之后作者把它改了名。"""
    item_id = str(agent_tools.propose_time_point_remove(str(package), THREAD, _round(), "t0", "用不上")["item"]["id"])
    assert client.patch("/time-nodes/t0", json={"title": "四年前"}).status_code == 200
    return item_id


def _inverting_move(client: TestClient, package: Path) -> str:
    """单 10：k3、rel1 在场「入司夜」(t1) → 「青绫抵司」(t3)；提议把 t1 挪到「青绫案发」(sf3) 最后、「结案前夜」(t5) 后面，t1 就排到 t3 后面了。"""
    for kind, card_id in (("concept", "k3"), ("relation", "rel1")):
        assert client.patch(f"/cards/{kind}/{card_id}/existence", json={"existsFrom": "t1", "existsUntil": "t3"}).status_code == 200
    return str(agent_tools.propose_time_point_move(str(package), THREAD, _round(), "t1", "sf3", "t5", "挪到案发之后")["item"]["id"])


def _people(client: TestClient) -> None:
    """「人物」分类有境界、阵营、标签、备注四格（同 test_field_drop）；沈砚（CARD）在「青绫抵司」(t3) 那一刻标签是剑修 + 魔修。"""
    category = _category(client)
    assert client.patch(f"/card-categories/{category['id']}", json={"fields": _fields()}).status_code == 200
    created = client.post("/concepts", json={"id": CARD, "title": "沈砚", "type": "人物", "fieldValues": {TAGS: [JIAN]}})
    assert created.status_code == 200, created.text
    _put(client, CARD, "t3", {TAGS: [JIAN, MO]})


def _dropping_note(client: TestClient, package: Path) -> tuple[str, str]:
    """单 11：提议把「人物」的「备注」那一格去掉（提议那一刻谁都没填），之后作者给沈砚填了备注。交回（条目 id，后端该说的那一句）。"""
    _people(client)
    category = _category(client)
    keep = [{"name": field["name"], "type": field["type"], "options": [option["label"] for option in field["options"]]}
            for field in _fields() if field["id"] != NOTE]
    proposed = agent_tools.propose_card_category(str(package), THREAD, _round(), "set_fields", None, category["id"], None, None,
                                                 "备注用不上", fields=keep)
    _put(client, CARD, "t2", {NOTE: "这是作者后来填的"})
    return str(proposed["item"]["id"]), adopt.FIELDS_NEEDS_AUTHOR.format(count=" 1 张卡", detail="「备注」1 张")


# ---------------------------------------------------------------------------
# 前端那一格
# ---------------------------------------------------------------------------


def test_items_the_frontend_marks_carry_the_needs_author_line_and_its_why_in_the_brief(
    book: tuple[Path, TestClient], monkeypatch: pytest.MonkeyPatch,
) -> None:
    package, client = book
    marked, plain = _merge(package, "c1", "c2"), _merge(package, "c3", "c4")
    stand_in, _ = _ask(client, monkeypatch, needsAuthor=[{"itemId": marked, "why": "已经变过 · 结构"}])
    lines = _lines(stand_in)
    # 变异点：后端不读那一格，这一行没有「要作者自己定」。
    assert NEEDS_AUTHOR_LINE.format(why="已经变过 · 结构") in lines[marked], lines[marked]
    assert "要作者自己定" not in lines[plain] and DRIFTED_LINE not in lines[plain]


def test_what_the_backend_judges_is_kept_whatever_the_cell_says_and_the_cell_only_adds(
    book: tuple[Path, TestClient], monkeypatch: pytest.MonkeyPatch,
) -> None:
    package, client = book
    drifted = _drifted_removal(client, package)
    inverting = _inverting_move(client, package)
    dropping, dropping_why = _dropping_note(client, package)
    ready = str(agent_tools.propose_chapter_remove(str(package), THREAD, _round(), "c4", "空章")["item"]["id"])
    backend = {drifted: DRIFTED_LINE, inverting: NEEDS_AUTHOR_LINE.format(why=INVERTED_NEEDS_AUTHOR),
               dropping: NEEDS_AUTHOR_LINE.format(why=dropping_why)}

    # 那一格只列了别的一条（后端判成可以采纳的那一条）：后端判的三条照旧，那一条加上标。
    stand_in, _ = _ask(client, monkeypatch, 1, needsAuthor=[{"itemId": ready, "why": "卡上说要作者看"}])
    lines = _lines(stand_in)
    for item_id, line in backend.items():
        # 变异点：那一格能把后端判的去掉（给了那一格就只认那一格），这三行没了标。
        assert line in lines[item_id], (item_id, lines[item_id])
    assert NEEDS_AUTHOR_LINE.format(why="卡上说要作者看") in lines[ready]

    # 那一格是空的：后端判的照旧，没人加标的那一条不标。
    stand_in, _ = _ask(client, monkeypatch, 2, needsAuthor=[])
    lines = _lines(stand_in)
    for item_id, line in backend.items():
        assert line in lines[item_id], (item_id, lines[item_id])
    assert "要作者自己定" not in lines[ready]

    # 那一格也列了后端判的那三条：原文已变那一行后面接上卡上那一句；单 10 / 单 11 那两条照旧是后端那一句，不换成前端的。
    stand_in, _ = _ask(client, monkeypatch, 3, needsAuthor=[{"itemId": one, "why": "前端说的"} for one in (drifted, inverting, dropping)])
    lines = _lines(stand_in)
    assert f"{DRIFTED_LINE}：前端说的" in lines[drifted]
    assert backend[inverting] in lines[inverting] and backend[dropping] in lines[dropping]
    assert "前端说的" not in lines[inverting] and "前端说的" not in lines[dropping]


def test_ids_not_in_the_pending_list_are_ignored_and_the_first_why_counts(
    book: tuple[Path, TestClient], monkeypatch: pytest.MonkeyPatch,
) -> None:
    package, client = book
    marked = _merge(package, "c1", "c2")
    stand_in, body = _ask(client, monkeypatch, needsAuthor=[
        {"itemId": "no-such-item", "why": "不在清单里的那一条"}, {"itemId": marked, "why": "第一句"}, {"itemId": marked, "why": "第二句"},
    ])
    brief = stand_in.briefs[-1]
    # 变异点：认不在待处理里的 id，简报里多出一行（或那一句）。
    assert "no-such-item" not in brief and "不在清单里的那一条" not in brief
    assert list(_lines(stand_in)) == [marked]
    assert NEEDS_AUTHOR_LINE.format(why="第一句") in _lines(stand_in)[marked] and "第二句" not in brief
    assert body["decisions"] == [] and body["dropped"] == []


def test_an_old_request_without_the_cell_gets_the_same_brief_as_before(
    book: tuple[Path, TestClient], monkeypatch: pytest.MonkeyPatch,
) -> None:
    package, client = book
    plain = _merge(package, "c1", "c2")
    drifted = _drifted_removal(client, package)
    briefs = [_ask(client, monkeypatch, step, **extra)[0].briefs[-1].replace(f"现在是第 {step} 步", "现在是第 N 步")
              for step, extra in ((1, {}), (2, {"needsAuthor": None}), (3, {"needsAuthor": []}))]
    assert briefs[0] == briefs[1] == briefs[2]
    lines = _rows(briefs[0])
    assert "要作者自己定" not in lines[plain] and DRIFTED_LINE not in lines[plain]
    assert f"；{DRIFTED_LINE}；" in lines[drifted]


def test_a_marked_item_the_stand_in_adopts_is_still_stopped_by_the_usual_gates(
    book: tuple[Path, TestClient], monkeypatch: pytest.MonkeyPatch,
) -> None:
    """这一格不挡：替身照样拍 adopt。全部 69 类归后端（order-adopt-b6）后，带漂移的两条均由后端照旧闸门挡下（删时间点回 needs_author、合章回 conflict），书不动、均保持 pending。"""
    package, client = book
    drifted = _drifted_removal(client, package)
    merged = _merge(package, "c1", "c2")
    assert client.patch("/chapters/c1", json={"title": "入司·改"}).status_code == 200
    stand_in = _StandIn({"decisions": [{"itemId": drifted, "decision": "adopt"}, {"itemId": merged, "decision": "adopt"}], "next": SAY})
    _stand_in(monkeypatch, stand_in)
    response = _step(client, needsAuthor=[{"itemId": drifted, "why": "标题改过"}, {"itemId": merged, "why": "已经变过 · 结构"}])
    assert response.status_code == 200, response.text
    decisions = {one["itemId"]: one for one in response.json()["decisions"]}
    assert set(decisions) == {drifted, merged}
    assert (decisions[drifted]["result"]["outcome"], decisions[drifted]["result"]["code"]) == ("refused", "needs_author")
    assert (decisions[merged]["result"]["outcome"], decisions[merged]["result"]["code"]) == ("refused", "conflict")
    work = load_work(package)
    assert any(one["id"] == "t0" for one in work["timeNodes"])
    assert [one["id"] for one in work["chapters"] if one.get("volumeId") == "v1"][:2] == ["c1", "c2"]
    assert {item["id"] for item in list_pending_thread_items(str(package), THREAD)} == {drifted, merged}


# ---------------------------------------------------------------------------
# 顺带：删时间点回给模型那一句、提议 base 记是不是文件夹
# ---------------------------------------------------------------------------

T3_LINE = ("已采纳：删掉了时间点「青绫抵司」（连带清空 1 个计划节点的对应时间、1 处对应正文的对应时间、1 个章节钉住的时间点、2 张设定/关系卡的"
           "登场或退场时间；连带删掉 3 张设定/关系卡在这一刻的快照；能撤回）")
SF2_LINE = ("已采纳：删掉了时间分组「卷一 · 青绫」（里面 5 个时间点、1 个文件夹一起删了；连带清空 6 个计划节点的对应时间、4 处对应正文的对应时间、"
            "3 个章节钉住的时间点、3 张设定/关系卡的登场或退场时间；连带删掉 3 张设定/关系卡在这几刻的快照；能撤回）")
T3_WITH_VALUES_LINE = ("已采纳：删掉了时间点「青绫抵司」（连带清空 1 个计划节点的对应时间、1 处对应正文的对应时间、1 个章节钉住的时间点、2 张设定/关系卡的"
                       "登场或退场时间；连带删掉 3 张设定/关系卡在这一刻的快照、1 张设定/关系卡在这一刻写的 1 格字段值；能撤回）")


@pytest.mark.parametrize(("node_id", "values", "line"), [("t3", False, T3_LINE), ("sf2", False, SF2_LINE), ("t3", True, T3_WITH_VALUES_LINE)],
                         ids=["时间点", "文件夹", "时间点·有字段值"])
def test_adopting_a_time_point_removal_tells_the_model_what_went_with_it(
    node_id: str, values: bool, line: str, seeded: Path, adopt_client: TestClient, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """数同 exp 夹具（sf2 = 6 节点 / 4 处 / 3 章 / 3 快照 / 3 登场退场；t3 = 1/1/1/3/2），前三样再和后端删时间点那一套（`time_node_impact`）对一遍。"""
    if values:
        _people(adopt_client)
    counted = time_node_impact(seeded, node_id)
    item_id = str(agent_tools.propose_time_point_remove(str(seeded), ADOPT_THREAD, _round(), node_id, "用不上")["item"]["id"])
    _say(adopt_client, monkeypatch, [_decide((item_id, "adopt"))])
    [one] = _decided(seeded)
    assert one["outcome"] == "adopted", one
    # 变异点：删时间点不数连带的（照旧只说「删掉了时间点「X」（能撤回）」）。
    assert one["message"] == line
    words = {"planNodes": "个计划节点", "textRefs": "处对应正文", "chapters": "个章节"}
    for key, unit in words.items():
        assert f"{counted[key]} {unit}" in line


def test_a_time_point_removal_records_whether_it_was_a_folder(seeded: Path) -> None:
    folder = agent_tools.propose_time_point_remove(str(seeded), THREAD, _round(), "sf2", "整组用不上")["item"]
    point = agent_tools.propose_time_point_remove(str(seeded), THREAD, _round(), "t3", "用不上")["item"]
    # 变异点：base 不记 isGroup（照旧只记 exists、title）。
    assert folder["base"] == {"exists": True, "title": "卷一 · 青绫", "isGroup": True}
    assert point["base"] == {"exists": True, "title": "青绫抵司", "isGroup": False}
    stored = get_item(seeded, str(folder["id"]))
    assert stored is not None and stored["base"]["isGroup"] is True


def test_the_time_point_removal_base_has_the_keys_in_the_contract(seeded: Path) -> None:
    """拿后端真记下的一条比合同（`contracts/proposal-payloads.json` 的 `bases`）：新记的条目恒有那几格，后来加的那一格写在 `since` 里。"""
    spec = BASES["time.point.remove"]
    item = agent_tools.propose_time_point_remove(str(seeded), THREAD, _round(), "sf2", "整组用不上")["item"]
    assert sorted(item["base"]) == sorted(spec["always"])
    assert set(spec["since"]) <= set(spec["always"])
