"""空书也能协作（2026-10-01）：书里一章都没有时，协作钉在整本书上（焦点 ``{"kind": "work"}``）。

作者原话：「刚创建的书为什么不显示协作框，要求允许显示协作框进行协作哈，包括没有章节的时候，右侧也应该有协作侧边栏。
没有上下文嵌入的条目你就留空」。后端这一侧要守住的是三件事：

1. 焦点是整本书时，上下文清单（``build_context_list`` / ``read_context_list``）**不抛、不编章**——跟着「这一章」走的
   那几段空着，守则、设定、资料照常；
2. 各工具在没章时说得通：列章节回空、要一章做目标的那几个回一句人话（``NO_CHAPTERS_MESSAGE``），能做的照常做；
3. 一条对话可以跨焦点：空书里说两轮、建了第一章接着说第三轮，三轮各带各的焦点落库、读得回来。
"""
from __future__ import annotations

import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest
from fastapi.testclient import TestClient
from pydantic_ai.messages import ModelRequest, UserPromptPart
from pydantic_ai.models.function import FunctionModel

import backend.agent as agent_module
from backend.agent_tools import NO_CHAPTERS_MESSAGE, _new_ulid, read_context_list
from backend.app import create_app
from backend.context_list import build_context_list
from backend.storage import create_package, load_work

WORK_FOCUS = {"kind": "work"}


@pytest.fixture
def empty_book(tmp_path: Path) -> Path:
    """刚新建的一本书：和书架上「新建作品」、e2e 的 ``backend.seed`` 同一个起点。"""
    package = tmp_path / "空书.navelstar"
    create_package(package, {"title": "未命名"})
    return package


def _sections(result: dict[str, Any]) -> dict[str, list[dict[str, Any]]]:
    return {section["id"]: section["entries"] for section in result["sections"]}


def _ctx(package: Path, *, focus: dict[str, Any] | None = None) -> Any:
    deps = agent_module.AgentDeps(
        work=load_work(package), now_time_id=None, focus=focus or WORK_FOCUS,
        package=str(package), thread_id="work~probe", round_id="r1",
    )
    return cast(Any, SimpleNamespace(deps=deps))


# ---------------------------------------------------------------------------
# 1. 上下文清单：不抛、不编章
# ---------------------------------------------------------------------------


def test_whole_book_focus_on_an_empty_book_builds_an_empty_list_without_raising(empty_book: Path) -> None:
    """变异「整本书焦点也去找章、找不到就抛」（把 ``_current_story_time`` 那道 ``if ch`` 拿掉）：这一条当场红。"""
    result = build_context_list(load_work(empty_book), {"at": {"chapterId": None, "beatId": None}}, None)
    sections = _sections(result)
    assert sections["selection"] == []
    assert sections["text"] == []
    assert sections["plan"] == []
    assert "未知章节" not in json.dumps(result, ensure_ascii=False)


def test_whole_book_focus_keeps_rules_settings_and_materials_and_drops_chapter_bound_sections(seeded: Path) -> None:
    """有设定、有守则、有资料的书上把焦点放到整本书：不跟章走的照常带，跟章走的一条都不编。"""
    # 样例书里没有写作守则：补一条，好问「守则照常带」。
    work = {**load_work(seeded), "writingRules": [{"id": "r-person", "text": "第三人称", "enabled": True, "position": 0}]}
    whole = _sections(build_context_list(work, {"at": {"chapterId": None, "beatId": None}}, None))
    on_chapter = _sections(build_context_list(work, {"at": {"chapterId": "c1", "beatId": None}}, None))
    # 地基：同一本书落在第一章上时，跟章走的那几段是有东西的——不然下面那几个空问的不是「整本书就空」。
    assert on_chapter["selection"] and on_chapter["text"]
    assert whole["selection"] == []
    assert whole["text"] == []
    assert all(entry["detail"]["kind"] != "outline" for entry in whole["plan"])
    # 不跟章走的照常带。
    assert whole["rule"] == on_chapter["rule"] and whole["rule"]
    assert whole["setting"], "设定卡不依赖章，整本书照样带"
    assert whole["material"], "参考资料不依赖章，整本书照样带"


def test_unknown_chapter_no_longer_reads_as_a_made_up_chapter(seeded: Path) -> None:
    """``build_context_list`` 拿到一个不在书里的章 id：~~当前选区写「未知章节」~~，现在那一区空着。"""
    result = build_context_list(load_work(seeded), {"at": {"chapterId": "没有这一章", "beatId": None}}, None)
    assert _sections(result)["selection"] == []
    assert "未知章节" not in json.dumps(result, ensure_ascii=False)


def test_read_context_list_without_a_chapter_is_the_whole_book(empty_book: Path, seeded: Path) -> None:
    for package in (empty_book, seeded):
        result = read_context_list(load_work(package), None)
        assert result["focus"] == {"chapterId": None, "beatId": None}
        assert _sections(result)["selection"] == []
        assert _sections(result)["text"] == []


def test_read_context_list_answers_not_found_instead_of_inventing_a_chapter(empty_book: Path, seeded: Path) -> None:
    missing = read_context_list(load_work(seeded), "没有这一章")
    assert missing["found"] is False
    assert missing["message"] == "查不到：章节「没有这一章」"
    # 空书上说的是「这本书还没有章」，不是「你给的 id 不对」。
    empty = read_context_list(load_work(empty_book), "c1")
    assert empty["found"] is False
    assert empty["message"] == NO_CHAPTERS_MESSAGE


def test_read_context_list_accepts_an_exact_chapter_title_like_read_chapter(seeded: Path) -> None:
    """参数说明一直写着「给不出 id 时可以给准确的章名」——从前章名落到「未知章节」，现在认得出。"""
    work = load_work(seeded)
    chapter = next(item for item in work["chapters"] if item["id"] == "c1")
    by_title = read_context_list(work, str(chapter["title"]))
    by_id = read_context_list(work, "c1")
    assert by_title["sections"] == by_id["sections"]


# ---------------------------------------------------------------------------
# 2. 工具在没章时说得通
# ---------------------------------------------------------------------------


def test_list_chapters_on_an_empty_book_is_empty_with_a_hint(empty_book: Path) -> None:
    result = agent_module.list_chapters_tool(_ctx(empty_book))
    assert result["items"] == [] and result["total"] == 0 and result["volumes"] == []
    assert result["message"] == NO_CHAPTERS_MESSAGE


def test_list_chapters_on_a_book_with_chapters_has_no_empty_book_hint(seeded: Path) -> None:
    assert "message" not in agent_module.list_chapters_tool(_ctx(seeded, focus={"kind": "chapter", "id": "c1"}))


@pytest.mark.parametrize(
    ("tool", "kwargs", "key"),
    [
        ("read_chapter_tool", {"chapter_id": "c1"}, "message"),
        ("check_draft_tool", {"chapter_id": "c1", "draft_text": "他推开门。"}, "reason"),
        ("propose_text_change_tool", {
            "chapter_id": "c1", "action": "insert_after", "new_text": "他推开门。", "rationale": "r",
            "after_paragraph": 0, "head": "",
        }, "message"),
        ("propose_outline_tool", {"scope": "chapter", "id": "c1", "outline": "写什么", "rationale": "r"}, "message"),
        ("propose_beat_tool", {
            "action": "add", "id": None, "chapter_id": "c1", "after_id": None, "title": "铺垫",
            "range_text": None, "color": None, "tail_following": None, "rationale": "r",
        }, "message"),
        ("propose_beat_structure_tool", {
            "action": "merge", "ids": ["b1", "b2"], "split_at_text": None, "new_title": None, "keep_id": "b1",
            "rationale": "r",
        }, "message"),
        ("propose_chapter_structure_tool", {
            "action": "split", "ids": ["c1"], "split_at_text": "x", "new_title": "y", "keep_id": None, "rationale": "r",
        }, "message"),
        ("propose_chapter_tool", {
            "action": "rename", "id": "c1", "volume_id": None, "after_id": None, "title": "夜巡", "text": None,
            "outline": None, "rationale": "r",
        }, "message"),
    ],
)
def test_chapter_targeted_tools_say_the_book_has_no_chapters(
    empty_book: Path, tool: str, kwargs: dict[str, Any], key: str,
) -> None:
    """要一章做目标的工具：空书上不抛、不 422，回一句「这本书还没有任何章……先 propose_chapter add」。"""
    result = getattr(agent_module, tool)(_ctx(empty_book), **kwargs)
    if hasattr(result, "__await__"):
        import asyncio
        result = asyncio.run(result)
    assert result[key] == NO_CHAPTERS_MESSAGE


def test_read_context_list_tool_without_chapter_id_works_on_an_empty_book(empty_book: Path) -> None:
    """``chapter_id`` 可缺省：空书上模型手里没有章 id，不填就是整本书——不让一次参数校验失败把整轮打断。"""
    ctx = _ctx(empty_book)
    result = agent_module.read_context_list_tool(ctx)
    assert _sections(result)["selection"] == []
    assert ctx.deps.tool_calls[-1]["arguments"]["chapter_id"] is None


def test_what_does_not_need_a_chapter_still_proposes_on_an_empty_book(empty_book: Path) -> None:
    """能做的照常做：新建一章、一卷、一条线、一张设定卡、一份资料、一条守则、一个时间点，改书名（F 单，10-15）。"""
    ctx = _ctx(empty_book)
    kinds = [
        agent_module.propose_chapter_tool(
            ctx, action="add", id=None, volume_id=None, after_id=None, title="夜巡", text="开头", outline="",
            rationale="r",
        ),
        agent_module.propose_volume_tool(ctx, action="add", id=None, title="卷一", outline="", after_id=None, rationale="r"),
        agent_module.propose_story_line_tool(ctx, action="add", id=None, title="主线", color=None, after_id=None, rationale="r"),
        agent_module.propose_card_tool(
            ctx, action="add", id=None, at="origin", description="主角", exists_from="origin", exists_until=None,
            rationale="r", title="沈砚", card_type="人物",
        ),
        agent_module.propose_material_tool(
            ctx, action="add", id=None, title="职官", body="…", use_when="写官场", after_id=None, rationale="r",
        ),
        agent_module.propose_writing_rule_tool(ctx, text="第三人称", rationale="r"),
        agent_module.propose_time_point_tool(
            ctx, action="add", id=None, parent_id=None, after_id=None, title="开篇", description="", rationale="r",
        ),
        agent_module.propose_work_title_tool(ctx, title="巡夜录", rationale="r"),
    ]
    assert [result.get("error") for result in kinds] == [None] * len(kinds)
    assert [result["item"]["kind"] for result in kinds] == [
        "chapter.add", "volume.add", "story_line.add", "card.add", "material.add", "writing.rule.add",
        "time.point.add", "work.title",
    ]


def test_chapter_title_that_is_only_a_number_says_why(empty_book: Path) -> None:
    """空书上建第一章，模型最常给的就是「第一章」——号剥掉之后是空的，回话要说清为什么、该怎么给。"""
    result = agent_module.propose_chapter_tool(
        _ctx(empty_book), action="add", id=None, volume_id=None, after_id=None, title="第一章", text="", outline="",
        rationale="r",
    )
    assert result["error"] == "invalid_target"
    assert result["message"].startswith("章标题无效")
    assert "第X章" in result["message"]


# ---------------------------------------------------------------------------
# 3. 开场那几句、跨焦点的一条对话
# ---------------------------------------------------------------------------


def _instructions(messages: list[Any]) -> str:
    """模型这一轮读到的开场那几句：pydantic-ai 把 ``instructions`` 挂在**这一轮**那条请求上（最后一条），历史里的请求不带。"""
    requests = [message for message in messages if isinstance(message, ModelRequest)]
    return requests[-1].instructions or ""


def _post(client: TestClient, thread_id: str, focus: dict[str, Any], text: str, context_text: str = "") -> None:
    response = client.post(
        "/agent/chat",
        headers={"content-type": "application/json", "x-agent-thread-id": thread_id, "x-agent-focus": json.dumps(focus)},
        content=json.dumps({
            "threadId": thread_id, "runId": f"run-{text}",
            "messages": [{"id": f"m-{text}", "role": "user", "content": text}],
            "tools": [], "context": [],
            "forwardedProps": {"contextText": context_text, "includeRecap": True},
        }, ensure_ascii=False).encode(),
    )
    assert response.status_code == 200, response.text


def test_one_thread_spans_whole_book_then_the_first_chapter(empty_book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """空书里说两轮 → 建第一章 → 同一条接着说第三轮：三轮各带各的焦点落库，读回来一轮不差；开场那句跟着焦点说。"""
    seen: list[list[Any]] = []

    async def stream_function(messages: list[Any], _agent_info: Any):
        seen.append(list(messages))
        yield "好的"

    monkeypatch.setattr(agent_module, "configured_model", lambda: FunctionModel(stream_function=stream_function))
    client = TestClient(create_app(empty_book))
    thread = "work~01K0000000000000000000000"
    _post(client, thread, WORK_FOCUS, "一")
    _post(client, thread, WORK_FOCUS, "二")
    first_chapter = _new_ulid()
    created = client.post("/chapters", json={"id": first_chapter, "volumeId": None, "position": 0, "title": "夜巡"})
    assert created.status_code == 200, created.text
    _post(client, thread, {"kind": "chapter", "id": first_chapter}, "三")

    rounds = client.get(f"/agent/threads/{thread}").json()["rounds"]
    assert [(item["userMessage"], item["focus"]) for item in rounds] == [
        ("一", WORK_FOCUS), ("二", WORK_FOCUS), ("三", {"kind": "chapter", "id": first_chapter}),
    ]
    # 目录那一行认的是第一轮的焦点（`thread.focus_json`）：整本书。
    summary = next(item for item in client.get("/agent/threads").json() if item["threadId"] == thread)
    assert summary["focus"] == WORK_FOCUS and summary["roundCount"] == 3

    first, third = _instructions(seen[0]), _instructions(seen[2])
    assert "当前焦点是整本书（work）：这本书还没有任何章" in first
    # ~~「当前焦点是work，id 为 未知。」~~：一个叫「未知」的 id，模型会去找它。
    assert "未知" not in first
    assert f"当前焦点是chapter，id 为 {first_chapter}。" in third


def test_whole_book_focus_on_a_book_with_chapters_does_not_claim_there_are_none(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """整本书焦点落在有章的书上（建第一章那一拍前端还没换过来）：只说钉在整本书，不说「还没有章」。"""
    seen: list[list[Any]] = []

    async def stream_function(messages: list[Any], _agent_info: Any):
        seen.append(list(messages))
        yield "好的"

    monkeypatch.setattr(agent_module, "configured_model", lambda: FunctionModel(stream_function=stream_function))
    _post(TestClient(create_app(seeded)), "work~race", WORK_FOCUS, "问")
    said = _instructions(seen[0])
    assert "当前焦点是整本书（work），没有落在哪一章上。" in said
    assert "还没有任何章" not in said
    # 前情提要只跟着章走：整本书焦点上 includeRecap 为真也不拼。
    assert "前情提要" not in said


def test_user_prompt_survives_on_whole_book_focus(empty_book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """地基：上面那几条读的「开场那几句」确实是这一轮请求里的，作者那一句也在同一条请求上。"""
    seen: list[list[Any]] = []

    async def stream_function(messages: list[Any], _agent_info: Any):
        seen.append(list(messages))
        yield "好的"

    monkeypatch.setattr(agent_module, "configured_model", lambda: FunctionModel(stream_function=stream_function))
    _post(TestClient(create_app(empty_book)), "work~ground", WORK_FOCUS, "帮我想想开头")
    first = next(message for message in seen[0] if isinstance(message, ModelRequest))
    assert any(isinstance(part, UserPromptPart) and part.content == "帮我想想开头" for part in first.parts)


def test_e2e_echo_model_reports_the_focus_the_backend_actually_framed(
    empty_book: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """e2e 那个回声模型（``e2e_fixture.echo-server``）读的是后端真拼的开场：整本书 / 一章，各说各的。"""
    from backend import e2e_fixture

    monkeypatch.setattr(agent_module, "configured_model", e2e_fixture._echo_model)
    client = TestClient(create_app(empty_book))
    response = client.post(
        "/agent/chat",
        headers={"content-type": "application/json", "x-agent-thread-id": "work~echo", "x-agent-focus": json.dumps(WORK_FOCUS)},
        content=json.dumps({
            "threadId": "work~echo", "runId": "echo-1",
            "messages": [{"id": "m1", "role": "user", "content": "先理一理"}],
            "tools": [], "context": [], "forwardedProps": {},
        }, ensure_ascii=False).encode(),
    )
    assert response.status_code == 200, response.text
    rounds = client.get("/agent/threads/work~echo").json()["rounds"]
    assert rounds[0]["assistantText"] == "收到：先理一理（这一轮钉在整本书上）"
