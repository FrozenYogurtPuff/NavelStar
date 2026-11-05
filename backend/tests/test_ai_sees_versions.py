"""AI 能看到同一处的每一版内容，也能把自己的新提议标成那一家的下一版（作者 10-28：「AI工具应当能看到不同版本。比如用户说，版本2的xx点和上一版的yy
融合一下，AI应该能知道不同版本的内容，取长补短。」；单子 order-be-ai-sees-versions）。

- `read_proposal_versions(item_id)`：这一家每一版（已拒绝、已采纳的也在），按第几版排；正文类带 `new_text` 和改动前后那几段（书里的段号，
  `[N] ` 标法同 read_chapter），带那一轮作者的话。不在这条对话里的：同别的读工具，`found: false`。
- 开场「还在待定的提议」：有几版的那一家行尾提示用它看，一版的不提。
- 记成提议的 propose_* 带可选的 `version_of`：记成那一家的下一版（同作者点「继续抽卡」）；要这条对话里的、同一种改动、同一处（正文按原书的段
  重不重叠，别的 target 一字不差），对不上退回；这一轮作者点了「继续抽卡」，`version_of` 只能是同一家的一版（以作者点的为准）。

三版那一家走产品入口 `agent.dispatch`（`conftest.run_agui_dispatch`，后两版那一轮带 `forwardedProps.derivedFromItemId`），模型是脚本化的 `FunctionModel`。
每一条提议的段号、`head` 照那一刻 read_chapter 给 AI 的那一份（`_seen`，叠着这条对话里还待定的提议），同真模型看到的一样；按段号换之前同一轮先
read_chapter 读过那一章（这一轮没读过的那几段退回，CONTROL 11-03 堵 H1 口子 1）。
"""
from __future__ import annotations

import asyncio
import json
import sqlite3
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest
from pydantic_ai.models.function import DeltaToolCall, FunctionModel

import backend.agent as agent_module
from backend import agent_tools
from backend.agent_tools import VERSION_OF_OTHER_SPOT
from backend.change_set import (
    VERSION_OF_NOT_HERE,
    VERSION_OF_OTHER_CHAPTER,
    VERSION_OF_OTHER_FAMILY,
    VERSION_OF_OTHER_KIND,
    VERSION_OF_OTHER_TARGET,
    get_item,
    list_thread_items,
    update_status,
)
from backend.storage import create_package, load_work

from .conftest import run_agui_dispatch

THREAD = "versions-thread"
P = [f"第{number}段，雨落在巷口的青石上，沈砚停了一停。" for number in range(1, 7)]
Q = [f"另一章第{number}段，灯笼在风里晃。" for number in range(1, 4)]
V1, V2, V3 = "第一版：沈砚收住脚，雨声压过了巷子。", "第二版：沈砚站定，听见身后的木屐声。", "第三版：沈砚回头，巷口空无一人。"
ASKED = ["把第三段写紧一点", "再狠一点", "换个角度写"]


@pytest.fixture
def book(tmp_path: Path) -> Path:
    package = tmp_path / "几版.navelstar"
    create_package(package, {"title": "几版", "volumes": [], "timeNodes": [], "lines": [], "nodes": [], "concepts": [], "relations": [],
                             "materials": [], "chapters": [
                                 {"id": "c1", "position": 0, "title": "第1回", "outline": "", "text": "\n".join(P), "beats": []},
                                 {"id": "c2", "position": 1, "title": "第2回", "outline": "", "text": "\n".join(Q), "beats": []}]})
    return package


def _call(call_id: str, name: str, **args: Any) -> DeltaToolCall:
    return DeltaToolCall(name=name, json_args=json.dumps(args, ensure_ascii=False), tool_call_id=call_id)


def _replace_3(call_id: str, head: str, text: str, **more: Any) -> DeltaToolCall:
    return _call(call_id, "propose_text_change", chapter_id="c1", action="replace_range", from_paragraph=3, to_paragraph=3,
                 head=head[:12], new_text=text, rationale="改第三段", **more)


def _read_c1(call_id: str) -> DeltaToolCall:
    return _call(call_id, "read_chapter", chapter_id="c1")


def _script(*turns: list[Any]) -> FunctionModel:
    """一次请求一段：每一段是这一次要吐的东西（一批工具调用）。吐完了就说一句收尾。"""
    calls = 0

    async def stream_function(_messages: Any, _agent_info: Any):
        nonlocal calls
        calls += 1
        for chunk in turns[calls - 1] if calls <= len(turns) else ["好了。"]:
            yield chunk

    return FunctionModel(stream_function=stream_function)


def _round(book: Path, monkeypatch: pytest.MonkeyPatch, run_id: str, said: str, *turns: list[Any], derived: str | None = None) -> list[str]:
    """跑一轮（`turns` 一次请求一段），回这一轮新记下的那几条 id，按先后。"""
    before = {str(item["id"]) for item in list_thread_items(book, THREAD, limit=100)}
    monkeypatch.setattr(agent_module, "configured_model", lambda: _script(*turns))
    status, _ = run_agui_dispatch(book, THREAD, run_id, said, derived_from_item_id=derived, now_time_id=None)
    assert status == 200
    return [str(item["id"]) for item in list_thread_items(book, THREAD, limit=100) if str(item["id"]) not in before]


def _seen(book: Path, number: int = 3) -> str:
    """read_chapter 此刻给 AI 的第 1 回第 `number` 段（叠着这条对话里还待定的提议）：提议照它抄 `head`。"""
    merged, _ = agent_tools._merged_work(load_work(book), str(book), THREAD)
    return agent_tools._addressable_paragraphs(next(one for one in merged["chapters"] if one["id"] == "c1")["text"])[number - 1]


def _three_versions(book: Path, monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """第 1 轮换掉第 3 段（第 1 版）；在第 1 版上点「继续抽卡」出第 2 版、在第 2 版上出第 3 版：每一版换掉的是那一轮 read_chapter 里的第 3 段
    （第 2 版那一轮叠着第 1 版，换掉的是第 1 版换进去的那一段）。作者再把第 1 版拒掉、写了理由。回三版的 id。"""
    [first] = _round(book, monkeypatch, "run-1", ASKED[0], [{0: _read_c1("r-1")}], [{0: _replace_3("c-1", _seen(book), V1)}])
    [second] = _round(book, monkeypatch, "run-2", ASKED[1], [{0: _read_c1("r-2")}], [{0: _replace_3("c-2", _seen(book), V2)}], derived=first)
    [third] = _round(book, monkeypatch, "run-3", ASKED[2], [{0: _read_c1("r-3")}], [{0: _replace_3("c-3", _seen(book), V3)}], derived=second)
    update_status(book, first, "rejected", outcome_note="太啰嗦")
    return [first, second, third]


def _deps(book: Path, run: str = "tool-run") -> agent_module.AgentDeps:
    return agent_module.AgentDeps(work=load_work(book), now_time_id=None, focus={}, package=str(book), thread_id=THREAD, round_id=run)


def _read(book: Path, item_id: str) -> dict[str, Any]:
    return cast(dict[str, Any], agent_module.read_proposal_versions_tool(cast(Any, SimpleNamespace(deps=_deps(book))), item_id=item_id))


def _propose(book: Path, tool: Any, run: str = "tool-run", **args: Any) -> dict[str, Any]:
    """正文改动之前同一份 deps 先读那一章（同真模型）。"""
    context = cast(Any, SimpleNamespace(deps=_deps(book, run)))
    if tool is agent_module.propose_text_change_tool:
        asyncio.run(agent_module.read_chapter_tool(context, args["chapter_id"]))
    return cast(dict[str, Any], tool(context, **{"rationale": "试", **args}))


# ---------------------------------------------------------------------------
# read_proposal_versions
# ---------------------------------------------------------------------------


def test_reading_the_versions_gives_every_version_in_order_with_its_status_text_changes_and_the_authors_words(
    book: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """三版（第 1 版作者拒了）：给第 2 版的 id，回三版、按 1 / 2 / 3，状态和结局对，拒的那一版带作者的理由；正文类带 `new_text` 和和书里比
    改了什么——三版都是换掉书里第 3 段（后两版对着叠上去的前一版写，换算回书里）；带那一轮作者的话、在第几版上出的。刀：不回已拒绝的 → 红。"""
    ids = _three_versions(book, monkeypatch)

    result = _read(book, ids[1])

    assert (result["found"], result["item_id"], result["total"]) == (True, ids[1], 3)
    versions = result["versions"]
    assert [(one["item_id"], one["version"], one["status"]) for one in versions] == [
        (ids[0], 1, "rejected"), (ids[1], 2, "pending"), (ids[2], 3, "pending")]
    assert [one["outcome"] for one in versions] == ["放弃", "还在待定", "还在待定"]
    assert versions[0]["author_reason"] == "太啰嗦" and "author_reason" not in versions[1]
    assert [(one["kind"], one["target"]) for one in versions] == [("text.replace", "第1回")] * 3
    for one, text in zip(versions, (V1, V2, V3)):
        assert one["content"]["new_text"] == text and "truncated" not in one["content"]
        assert one["content"]["changes"] == {"where": "换掉书里第 3 段", "before": [f"[3] {P[2]}"], "after": [f"[3] {text}"]}
    assert [one["author_said"] for one in versions] == ASKED
    assert [one.get("based_on_version") for one in versions] == [None, 1, 2]
    assert "共 3 版" in result["message"] and "version_of" in result["message"] and "书里现在的段号" in result["message"]


def test_an_insert_shows_the_paragraphs_around_it_and_long_text_is_cut(book: Path) -> None:
    """插进去的那一版：改动前是书里前后那两段，改动后夹着插进去的那几段，书里的段号；正文太长截断、标 `truncated`。只有一版也照样读。
    （长的那一段字中间夹着空格：空白不算字数，过得了一次 800 字那一道，长度过了截断那一道。）"""
    long_text = "长 " * (agent_module.VERSION_TEXT_LIMIT // 2 + 20)
    recorded = _propose(book, agent_module.propose_text_change_tool, chapter_id="c1", action="insert_after", after_paragraph=2,
                        head=P[1][:12], new_text=f"插进去的一段。\n{long_text}", rationale="补一段")
    item_id = recorded["item"]["id"]

    result = _read(book, item_id)

    assert (result["total"], result["message"].startswith("这一条只有这一版")) == (1, True)
    [one] = result["versions"]
    assert one["content"]["truncated"] is True and len(one["content"]["new_text"]) == agent_module.VERSION_TEXT_LIMIT + 1
    changes = one["content"]["changes"]
    assert changes["where"] == "插在书里第 2 段后面"
    assert changes["before"] == [f"[2] {P[1]}", f"[3] {P[2]}"]
    assert changes["after"][:2] == [f"[2] {P[1]}", "[3] 插进去的一段。"] and changes["after"][3] == f"[5] {P[2]}"


def test_a_version_of_another_kind_shows_its_readable_fields_without_ids(book: Path) -> None:
    """别的类：给提议里作者看得懂的那几格，不给 id 那几格；回包里没有书里的 id。"""
    first = _propose(book, agent_module.propose_chapter_tool, action="rename", id="c1", title="雨巷")["item"]["id"]
    second = _propose(book, agent_module.propose_chapter_tool, action="rename", id="c1", title="巷口", version_of=first)["item"]["id"]

    result = _read(book, first)

    assert [(one["item_id"], one["version"], one["content"]) for one in result["versions"]] == [
        (first, 1, {"fields": {"title": "雨巷"}}), (second, 2, {"fields": {"title": "巷口"}})]
    assert '"c1"' not in json.dumps(result, ensure_ascii=False)


def test_an_id_not_in_this_thread_is_not_found_like_the_other_read_tools(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    ids = _three_versions(book, monkeypatch)
    elsewhere = cast(dict[str, Any], agent_module.read_proposal_versions_tool(
        cast(Any, SimpleNamespace(deps=agent_module.AgentDeps(work=load_work(book), now_time_id=None, focus={}, package=str(book),
                                                             thread_id="another-thread", round_id="r"))), item_id=ids[0]))
    for result in (_read(book, "missing"), elsewhere):
        assert result["found"] is False and result["message"].startswith("查不到：") and "versions" not in result


def test_the_opening_pending_list_points_to_the_tool_only_for_families_with_several_versions(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """开场「还在待定的提议」：有几版的那一家行尾「作者会挑一版」后面接那一句；只有一版的不接。刀：一版的也加 → 红。"""
    ids = _three_versions(book, monkeypatch)
    alone = _propose(book, agent_module.propose_chapter_tool, action="rename", id="c2", title="灯笼")["item"]["id"]

    pending = agent_module._pending_with_ids(load_work(book), str(book), THREAD)

    assert pending is not None
    lines = {line.split("｜")[0].removeprefix("id："): line for line in pending.splitlines()[1:]}
    assert lines[ids[1]].endswith("｜版本 2 / 共 3 版，作者会挑一版（各版内容用 read_proposal_versions 看）")
    assert lines[ids[2]].endswith("｜版本 3 / 共 3 版，作者会挑一版（各版内容用 read_proposal_versions 看）")
    assert "read_proposal_versions" not in lines[alone] and "版本" not in lines[alone]


# ---------------------------------------------------------------------------
# version_of
# ---------------------------------------------------------------------------


def test_version_of_records_the_next_version_of_that_family_and_leaves_the_others_as_they_were(
    book: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """`propose_text_change(version_of=第 2 版)`：新的一条是第 4 版、同一家（根是第 1 版、改自第 2 版），前几版照旧（第 2、3 版待处理，第 1 版
    还是已拒绝）；回包带 `versionRootId` / `versionNumber`；落表的参数里有 `version_of`。"""
    ids = _three_versions(book, monkeypatch)
    deps = _deps(book)
    asyncio.run(agent_module.read_chapter_tool(cast(Any, SimpleNamespace(deps=deps)), "c1"))

    result = agent_module.propose_text_change_tool(cast(Any, SimpleNamespace(deps=deps)), chapter_id="c1", action="replace_range",
                                                   from_paragraph=3, to_paragraph=3, head=_seen(book)[:12], new_text="融合的一版。",
                                                   rationale="第二版的脚步声加第三版的回头", version_of=ids[1])

    assert "error" not in result, result
    item = result["item"]
    assert (item["versionRootId"], item["versionNumber"], item["derivedFromItemId"]) == (ids[0], 4, ids[1])
    assert [(get_item(book, one) or {}).get("status") for one in ids] == ["rejected", "pending", "pending"]
    assert deps.tool_calls[-1]["arguments"]["version_of"] == ids[1]


def test_version_of_on_a_non_text_proposal_needs_the_same_target(book: Path) -> None:
    """别的类：target 一字不差才算同一处（改第 1 回的名字的新版本还是改第 1 回的名字）。改第 2 回的名字指着它 → 退回、一条不记。"""
    first = _propose(book, agent_module.propose_chapter_tool, action="rename", id="c1", title="雨巷")["item"]["id"]
    before = len(list_thread_items(book, THREAD, limit=100))

    refused = _propose(book, agent_module.propose_chapter_tool, action="rename", id="c2", title="巷口", version_of=first)

    assert refused == {"error": "invalid_target", "message": VERSION_OF_OTHER_TARGET}
    assert len(list_thread_items(book, THREAD, limit=100)) == before


@pytest.mark.parametrize("args, message", [
    ({"chapter_id": "c2", "action": "replace_range", "from_paragraph": 1, "to_paragraph": 1, "head": Q[0][:12]}, VERSION_OF_OTHER_CHAPTER),
    ({"chapter_id": "c1", "action": "insert_after", "after_paragraph": 2, "head": P[1][:12]}, VERSION_OF_OTHER_KIND.format(
        parent_kind="text.replace", kind="text.insert")),
    ({"chapter_id": "c1", "action": "replace_range", "from_paragraph": 5, "to_paragraph": 5, "head": P[4][:12]}, VERSION_OF_OTHER_SPOT),
], ids=["other-chapter", "other-kind", "other-paragraphs"])
def test_version_of_pointing_somewhere_else_is_sent_back_and_nothing_is_recorded(
    book: Path, monkeypatch: pytest.MonkeyPatch, args: dict[str, Any], message: str,
) -> None:
    """`version_of` 指着第 2 版（换掉第 3 段），这一条改的是别的章 / 是另一种改动 / 是同一章的第 5 段：退回、说清为什么，清单里一条不多。
    刀：`version_of` 不校验同一处 → 「other-paragraphs」红。"""
    ids = _three_versions(book, monkeypatch)
    before = len(list_thread_items(book, THREAD, limit=100))

    refused = _propose(book, agent_module.propose_text_change_tool, new_text="新的一段。", rationale="试", version_of=ids[1], **args)

    assert refused == {"error": "invalid_target", "message": message}
    assert len(list_thread_items(book, THREAD, limit=100)) == before


def test_version_of_counts_the_same_place_in_the_book_even_when_other_proposals_moved_the_numbers(
    book: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """同一处按原书的段比，不按段号：三版之后这条对话里又在第 1 段后面插了一段（待处理），read_chapter 里原来的第 3 段成了第 4 段——换掉第 4 段
    指着第 2 版照记（第 4 版）；换掉第 3 段（现在是原书第 2 段）退回。"""
    ids = _three_versions(book, monkeypatch)
    _propose(book, agent_module.propose_text_change_tool, chapter_id="c1", action="insert_after", after_paragraph=1, head=P[0][:12],
             new_text="插在第一段后面的一段。", rationale="补一段")

    shifted = _propose(book, agent_module.propose_text_change_tool, chapter_id="c1", action="replace_range", from_paragraph=4,
                       to_paragraph=4, head=_seen(book, 4)[:12], new_text="融合的一版。", rationale="融合", version_of=ids[1])
    wrong = _propose(book, agent_module.propose_text_change_tool, chapter_id="c1", action="replace_range", from_paragraph=3,
                     to_paragraph=3, head=_seen(book, 3)[:12], new_text="融合的一版。", rationale="融合", version_of=ids[1])

    assert "error" not in shifted and shifted["item"]["versionNumber"] == 4, shifted
    assert wrong == {"error": "invalid_target", "message": VERSION_OF_OTHER_SPOT}


def test_version_of_not_in_this_thread_is_sent_back(book: Path) -> None:
    """不存在的、别的对话里的（同一处、同一种改动也不行）：退回，一条不记。"""
    other = agent_module.AgentDeps(work=load_work(book), now_time_id=None, focus={}, package=str(book), thread_id="another-thread", round_id="r")
    elsewhere = agent_module.propose_chapter_tool(cast(Any, SimpleNamespace(deps=other)), action="rename", id="c1", title="雨巷", rationale="试")
    for wanted in ("missing", elsewhere["item"]["id"]):
        refused = _propose(book, agent_module.propose_chapter_tool, action="rename", id="c1", title="巷口", version_of=wanted)
        assert refused == {"error": "invalid_target", "message": VERSION_OF_NOT_HERE.format(item_id=wanted)}
    assert list_thread_items(book, THREAD, limit=100) == []


def test_in_a_reroll_round_the_authors_click_wins_and_version_of_must_be_the_same_family(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """这一轮作者在第 3 版上点了「继续抽卡」（`derivedFromItemId`）：`version_of` 给了别的一家 → 退回；给了同一家的第 2 版 → 照记，改自作者点的
    第 3 版（以作者点的为准）。"""
    ids = _three_versions(book, monkeypatch)
    other = _propose(book, agent_module.propose_chapter_tool, action="rename", id="c1", title="雨巷")["item"]["id"]

    recorded = _round(book, monkeypatch, "run-4", "两版融合一下", [
        {0: _call("c-4", "propose_chapter", action="rename", id="c1", title="巷口", rationale="另一家", version_of=other)},
    ], [{0: _read_c1("r-5")}], [{0: _replace_3("c-5", _seen(book), "融合的一版。", version_of=ids[1])}], derived=ids[2])

    [item] = [get_item(book, one) for one in recorded]
    assert item is not None and (item["kind"], item["derivedFromItemId"], item["versionNumber"]) == ("text.replace", ids[2], 4)
    [refusal] = [json.loads(row[0]) for row in _tool_results(book, "propose_chapter")]
    assert refusal == {"error": "invalid_target", "message": VERSION_OF_OTHER_FAMILY.format(derived=ids[2], item_id=other)}


def _tool_results(book: Path, name: str) -> list[tuple[str, str]]:
    with sqlite3.connect(book / "collab.sqlite3") as conn:
        return conn.execute(
            "SELECT tool_call.result_json, tool_call.arguments_json FROM tool_call JOIN round ON round.id = tool_call.round_id "
            "WHERE round.thread_id=? AND tool_call.tool_name=? ORDER BY tool_call.rowid", (THREAD, name),
        ).fetchall()


def test_a_real_round_reads_the_versions_then_proposes_a_merged_one_as_the_next_version(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """真走一遍：作者说「第 2 版和第 3 版融合一下」，模型先 `read_proposal_versions`、再 `propose_text_change(version_of=…)`：清单里多一版，回包
    `versionNumber` 是 4（卡上那一家多一页），读到的是三版。"""
    ids = _three_versions(book, monkeypatch)

    recorded = _round(book, monkeypatch, "run-5", "第2版和第3版融合一下", [
        {0: _call("c-6", "read_proposal_versions", item_id=ids[2]), 1: _read_c1("r-6")},
    ], [{0: _replace_3("c-7", _seen(book), "沈砚站定，听见木屐声，回头时巷口空无一人。", version_of=ids[2])}])

    assert len(recorded) == 1
    [(read_json, _)] = _tool_results(book, "read_proposal_versions")
    assert [one["version"] for one in json.loads(read_json)["versions"]] == [1, 2, 3]
    propose_json, propose_args = _tool_results(book, "propose_text_change")[-1]
    assert json.loads(propose_args)["version_of"] == ids[2]
    proposed = json.loads(propose_json)["item"]
    assert (proposed["id"], proposed["versionRootId"], proposed["versionNumber"]) == (recorded[0], ids[0], 4)
