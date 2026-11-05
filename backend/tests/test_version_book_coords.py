"""同一家几版都对着书里的原文记（单子 order-be-version-book-coords，CONTROL 10-29 定；be 10-29 在 ai-sees-versions 报告里发现，514bda6 几版并行留下的）。

继续抽卡那一轮 read_chapter 叠着这一家最新的那一版，AI 照它给段号：换段那一类换掉的是前一版换进去的那一段、`head` 是前一版的开头。照原样记，
作者挑这一版时书里那一处还是原文、落不进去。现在记下那一刻换算到「不叠这一家」的那一份（书 + 别家待定提议）上：每一版都是「把书里原来那几段
换成 X」，挑哪一版都落得进；read_chapter 照旧叠最新那一版。

- 继续抽卡那一轮走产品入口 `agent.dispatch`（`conftest.run_agui_dispatch`，带 `forwardedProps.derivedFromItemId`），模型是脚本化的 `FunctionModel`；
  别的几条直接在 `change_set.derived_from_item` / `version_of` 里调提议（`derived_from_item` 就是那一轮设的那一格）。
- 每一条提议的段号、`head` 照那一刻 read_chapter 给 AI 的那一份（`_seen`），同真模型看到的一样；走工具的那几条按段号换之前同一轮先 read_chapter
  读过那一章（这一轮没读过的那几段退回，CONTROL 11-03 堵 H1 口子 1）。
- 采纳照前端点「应用」那一路（`_adopt`）：按记下的段号、`head` 叠到书里现在那一章上（`agent_tools._land_paragraphs`，前端 `landParagraphs` 的
  后端双胞胎），写进书、记成已采纳；撤销照前端那一路：原文写回去、`POST …/revert`。前端那一侧真走一遍在 `e2e/version-book-coords.spec.ts`。
"""
from __future__ import annotations

import asyncio
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient

import backend.agent as agent_module
from backend import agent_tools
from backend.agent_tools import FAMILY_FREE_NOTE
from backend.app import create_app
from backend.change_set import (
    append_item,
    derived_from_item,
    get_item,
    proposal_base,
    version_of_item,
)
from backend.storage import create_package, load_work

from .conftest import run_agui_dispatch
from .test_ai_sees_versions import _call, _script

THREAD = "coords-thread"
P = [f"第{number}段，雨落在巷口的青石上，沈砚停了一停。" for number in range(1, 7)]
V1, V2, V3 = "第一版：沈砚收住脚，雨声压过了巷子。", "第二版：沈砚站定，听见身后的木屐声。", "第三版：沈砚回头，巷口空无一人。"
AUTO = "选了版本 {number}，自动拒绝"


@pytest.fixture
def book(tmp_path: Path) -> Path:
    package = tmp_path / "对回书里.navelstar"
    create_package(package, {"title": "对回书里", "volumes": [], "timeNodes": [], "lines": [], "nodes": [], "concepts": [], "relations": [],
                             "materials": [], "chapters": [{"id": "c1", "position": 0, "title": "第1回", "outline": "", "text": "\n".join(P), "beats": []}]})
    return package


def _seen(book: Path) -> list[str]:
    """read_chapter 此刻给 AI 的第 1 回（叠着这条对话里还待定的提议，同一家只叠最新那一版）。"""
    merged, _ = agent_tools._merged_work(load_work(book), str(book), THREAD)
    return agent_tools._addressable_paragraphs(next(one for one in merged["chapters"] if one["id"] == "c1")["text"])


def _book(book: Path) -> list[str]:
    return agent_tools._addressable_paragraphs(next(one for one in load_work(book)["chapters"] if one["id"] == "c1")["text"])


def _replace(book: Path, round_id: str, number: int, text: str, last: int | None = None) -> dict[str, Any]:
    """照 read_chapter 此刻那一份换掉第 `number`（到 `last`）段。"""
    return agent_tools.propose_text_change(str(book), THREAD, round_id, "c1", rationale="改", replace_from=number,
                                           replace_to=number if last is None else last, head=_seen(book)[number - 1][:12], new_text=text)


def _insert(book: Path, round_id: str, after: int, text: str) -> dict[str, Any]:
    return agent_tools.propose_text_change(str(book), THREAD, round_id, "c1", rationale="补", after_paragraph=after,
                                           head=_seen(book)[after - 1][:12], new_text=text)


def _recorded(result: dict[str, Any]) -> dict[str, Any]:
    assert "error" not in result, result
    return cast(dict[str, Any], result["item"])


def _adopt(book: Path, item: dict[str, Any]) -> str:
    """照前端点「应用」那一路采纳：按记下的段号、`head` 叠到书里现在那一章上（叠不上就是前端那一档「原文已变」），写进书、记成已采纳。
    交回采纳之前的正文（撤销时写回去）。"""
    before = next(one for one in load_work(book)["chapters"] if one["id"] == "c1")["text"]
    [form] = agent_tools._paragraph_forms(item["target"])
    landed, why = agent_tools._land_paragraphs(before, *form, item["target"].get("head"), item["payload"]["text"])
    assert landed is not None, why
    client = TestClient(create_app(book))
    assert client.put("/chapters/c1/text", json={"text": landed}).status_code == 200
    application = {"kind": "chapter", "chapterId": "c1", "before": before, "after": landed, "contextBefore": "", "contextAfter": ""}
    response = client.patch(f"/change-items/{item['id']}/status", json={"status": "adopted", "application": application})
    assert response.status_code == 200, response.text
    return str(before)


def _undo(book: Path, item: dict[str, Any], before: str) -> None:
    """照前端撤销那一路：原文写回去，记成撤回。"""
    client = TestClient(create_app(book))
    assert client.put("/chapters/c1/text", json={"text": before}).status_code == 200
    assert client.post(f"/change-items/{item['id']}/revert").status_code == 200


def _status(book: Path, item: dict[str, Any]) -> tuple[str, str | None]:
    found = get_item(book, item["id"])
    assert found is not None
    return found["status"], found["outcomeNote"]


def _two_versions(book: Path) -> tuple[dict[str, Any], dict[str, Any]]:
    """第 1 版换掉第 5 段；在第 1 版上继续抽卡（read_chapter 叠着第 1 版）照看到的换掉第 5 段，也就是第 1 版换进去的那一段。"""
    first = _recorded(_replace(book, "r1", 5, V1))
    with derived_from_item(first["id"]):
        second = _recorded(_replace(book, "r2", 5, V2))
    return first, second


# ---------------------------------------------------------------------------
# 换段那一类：后一版对回书里原来那几段
# ---------------------------------------------------------------------------


def test_a_new_version_written_on_the_stacked_one_is_recorded_against_the_paragraph_in_the_book(
    book: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """第 1 版换第 5 段 → 继续抽卡那一轮 read_chapter 叠着第 1 版，AI 照看到的给 replace 5–5、head 是第 1 版的开头 → 记下的第 2 版 head 是书里
    第 5 段原文的开头、范围是书里的 5–5，回给 AI 的那一句说清；read_chapter 照旧叠最新那一版（第 2 版叠得上，不再 drifted）。
    读各版：两版都是换掉书里第 5 段。刀：拿掉换算 → 红；换算对着叠着这一家的那一份（等于没换）→ 红；head 不跟着换 → 红。"""
    monkeypatch.setattr(agent_module, "configured_model", lambda: _script([{0: _call("r-1", "read_chapter", chapter_id="c1")}], [{0: _call(
                        "c-1", "propose_text_change", chapter_id="c1",
                        action="replace_range", from_paragraph=5, to_paragraph=5, head=P[4][:12], new_text=V1, rationale="改第五段")}]))
    assert run_agui_dispatch(book, THREAD, "run-1", "把第五段写紧一点", now_time_id=None)[0] == 200
    [first] = agent_tools.list_pending_thread_items(str(book), THREAD)
    assert _seen(book)[4] == V1

    monkeypatch.setattr(agent_module, "configured_model", lambda: _script([{0: _call("r-2", "read_chapter", chapter_id="c1")}], [{0: _call(
                        "c-2", "propose_text_change", chapter_id="c1",
                        action="replace_range", from_paragraph=5, to_paragraph=5, head=V1[:12], new_text=V2, rationale="再狠一点")}]))
    assert run_agui_dispatch(book, THREAD, "run-2", "再狠一点", derived_from_item_id=first["id"], now_time_id=None)[0] == 200

    [_, second] = agent_tools.list_pending_thread_items(str(book), THREAD)
    assert (second["kind"], second["derivedFromItemId"], second["versionNumber"]) == ("text.replace", first["id"], 2)
    assert (second["target"]["replace_from"], second["target"]["replace_to"], second["target"]["head"]) == (5, 5, P[4][:12])
    assert second["variantGroup"] == first["variantGroup"]
    merged, view = agent_tools._merged_work(load_work(book), str(book), THREAD)
    assert agent_tools._addressable_paragraphs(merged["chapters"][0]["text"]) == [*P[:4], V2, P[5]]
    assert [(one["item_id"], one["reason"]) for one in view["skipped"]] == [(first["id"], "older_version")]
    read = agent_module.read_proposal_versions(load_work(book), str(book), THREAD, second["id"], None)
    assert [one["content"]["changes"] for one in read["versions"]] == [
        {"where": "换掉书里第 5 段", "before": [f"[5] {P[4]}"], "after": [f"[5] {text}"]} for text in (V1, V2)]


def test_the_ai_is_told_the_new_version_was_moved_back_onto_the_book(book: Path) -> None:
    first = _recorded(_replace(book, "r1", 5, V1))
    with derived_from_item(first["id"]):
        result = _replace(book, "r2", 5, V2)
    assert result["message"] == f"已记入清单第 1 条{FAMILY_FREE_NOTE}"


def test_adopting_the_second_version_lands_it_in_the_book_rejects_the_first_and_undo_brings_both_back(book: Path) -> None:
    """采纳第 2 版 → 书里第 5 段是第 2 版的字，第 1 版自动拒；撤销 → 回原文、两版待处理。"""
    first, second = _two_versions(book)

    before = _adopt(book, second)

    assert _book(book) == [*P[:4], V2, P[5]]
    assert (_status(book, first), _status(book, second)) == (("rejected", AUTO.format(number=2)), ("adopted", None))
    _undo(book, second, before)
    assert _book(book) == P
    assert (_status(book, first), _status(book, second)) == (("pending", None), ("pending", None))


def test_adopting_the_first_version_still_lands(book: Path) -> None:
    first, second = _two_versions(book)
    _adopt(book, first)
    assert _book(book) == [*P[:4], V1, P[5]]
    assert (_status(book, first), _status(book, second)) == (("adopted", None), ("rejected", AUTO.format(number=1)))


def test_a_third_version_written_on_the_second_is_against_the_book_too(book: Path) -> None:
    _, second = _two_versions(book)
    with derived_from_item(second["id"]):
        third = _recorded(_replace(book, "r3", 5, V3))
    assert (third["target"]["replace_from"], third["target"]["replace_to"], third["target"]["head"], third["versionNumber"]) == (5, 5, P[4][:12], 3)
    _adopt(book, third)
    assert _book(book) == [*P[:4], V3, P[5]]


def test_version_of_is_recorded_against_the_book_the_same_way(book: Path) -> None:
    """`version_of` 那一路同样：AI 自己标成第 1 版的新版本，照 read_chapter 看到的（叠着第 1 版）换掉第 5 段 → 记下的是书里的 5–5，挑它落得进。"""
    first = _recorded(_replace(book, "r1", 5, V1))
    deps = agent_module.AgentDeps(work=load_work(book), now_time_id=None, focus={}, package=str(book), thread_id=THREAD, round_id="r2")
    asyncio.run(agent_module.read_chapter_tool(cast(Any, SimpleNamespace(deps=deps)), "c1"))
    result = agent_module.propose_text_change_tool(cast(Any, SimpleNamespace(deps=deps)), chapter_id="c1", action="replace_range",
                                                   from_paragraph=5, to_paragraph=5, head=_seen(book)[4][:12], new_text=V2,
                                                   rationale="融合", version_of=first["id"])
    second = _recorded(result)
    assert (second["target"]["head"], second["derivedFromItemId"], second["versionNumber"]) == (P[4][:12], first["id"], 2)
    _adopt(book, second)
    assert _book(book) == [*P[:4], V2, P[5]]


def test_a_wider_first_version_maps_the_new_one_back_to_the_same_paragraphs(book: Path) -> None:
    """第 1 版把第 4–5 段换成一段：read_chapter 里那一处只剩一段（第 4 段）。继续抽卡换掉第 4 段 → 记下的是书里的 4–5。"""
    first = _recorded(_replace(book, "r1", 4, V1, last=5))
    with derived_from_item(first["id"]):
        second = _recorded(_replace(book, "r2", 4, V2))
    assert (second["target"]["replace_from"], second["target"]["replace_to"], second["target"]["head"]) == (4, 5, P[3][:12])
    _adopt(book, second)
    assert _book(book) == [*P[:3], V2, P[5]]


def test_numbers_moved_by_another_proposal_still_map_back(book: Path) -> None:
    """中间叠着别家一条插入提议（第 1 段后面插一段，待处理）：read_chapter 里原来的第 5 段成了第 6 段，第 1 版在那里。继续抽卡换掉第 6 段 →
    记下的是「书 + 那一条插入」那一份的第 6 段（原书第 5 段的开头）；那一条插入先采纳、再挑第 2 版，落得进（段号照先后采纳的口径）。"""
    first = _recorded(_replace(book, "r1", 5, V1))
    other = _recorded(_insert(book, "r2", 1, "插在第一段后面的一段。"))
    assert _seen(book)[5] == V1
    with derived_from_item(first["id"]):
        second = _recorded(_replace(book, "r3", 6, V2))
    assert (second["target"]["replace_from"], second["target"]["replace_to"], second["target"]["head"]) == (6, 6, P[4][:12])
    _adopt(book, other)
    _adopt(book, second)
    assert _book(book) == [P[0], "插在第一段后面的一段。", *P[1:4], V2, P[5]]


# ---------------------------------------------------------------------------
# 插在某段后面那一类、旧数据
# ---------------------------------------------------------------------------


def test_inserted_versions_stay_as_they_were(book: Path) -> None:
    """插在某段后面那一类不变（回归）：几版用的是同一个 head，照原样记、不加那一句；挑第 2 版落得进。"""
    first = _recorded(_insert(book, "r1", 3, V1))
    with derived_from_item(first["id"]):
        result = _insert(book, "r2", 3, V2)
    second = _recorded(result)
    assert second["target"] == first["target"] and result["message"] == "已记入清单第 1 条"
    _adopt(book, second)
    assert _book(book) == [*P[:3], V2, *P[3:]]


def test_an_insert_after_what_an_inserted_version_put_in_maps_back_to_the_same_spot(book: Path) -> None:
    """第 1 版插在第 3 段后面；继续抽卡那一轮 read_chapter 里它是第 4 段，AI 插在它后面（第 4 段后）→ 书里是同一个地方：插在第 3 段后面，
    回给 AI 的那一句说对回了书里。"""
    first = _recorded(_insert(book, "r1", 3, V1))
    with derived_from_item(first["id"]):
        result = _insert(book, "r2", 4, V2)
    second = _recorded(result)
    assert second["target"] == first["target"] and result["message"].endswith(FAMILY_FREE_NOTE)
    _adopt(book, second)
    assert _book(book) == [*P[:3], V2, *P[3:]]


def test_replacing_what_an_inserted_version_put_in_becomes_an_insert_at_that_spot(book: Path) -> None:
    """第 1 版是插进去的；继续抽卡换掉的是它插进去的那一段：书里没有那一段，记成插在同一个地方（kind 换成插入），挑它落得进。"""
    first = _recorded(_insert(book, "r1", 3, V1))
    with version_of_item(first["id"]):
        second = _recorded(_replace(book, "r2", 4, V2))
    assert (second["kind"], second["target"]["after_paragraph"], second["target"]["head"]) == ("text.insert", 3, P[2][:12])
    _adopt(book, second)
    assert _book(book) == [*P[:3], V2, *P[3:]]


def test_an_old_version_written_on_the_stacked_one_still_reads_but_does_not_land(book: Path) -> None:
    """旧数据（这一单以前记下的）：第 2 版的 head 是第 1 版的开头。不迁移——照旧落不进书（前端「原文已变」）；读各版照旧还原得出它改的是书里第 5 段。"""
    first = _recorded(_replace(book, "r1", 5, V1))
    target = {"chapter_id": "c1", "anchor": "", "replace_from": 5, "replace_to": 5, "head": V1[:12]}
    with derived_from_item(first["id"]):
        old = append_item(book, thread_id=THREAD, round_id="r2", kind="text.replace", target=target, payload={"text": V2, "draftIssues": []},
                          rationale="旧", base=proposal_base(book, "text.replace", {"chapter_id": "c1"}))
    landed, _ = agent_tools._land_paragraphs("\n".join(P), "replace", 5, 5, old["target"]["head"], V2)
    assert landed is None
    read = agent_module.read_proposal_versions(load_work(book), str(book), THREAD, old["id"], None)
    assert read["versions"][1]["content"]["changes"] == {"where": "换掉书里第 5 段", "before": [f"[5] {P[4]}"], "after": [f"[5] {V2}"]}
