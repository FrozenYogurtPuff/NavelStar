"""AI 读的就是现在的书（EXP-BATCH2 单 2 · H1 第 (b) 条，作者 11-03 定 D-1）。

~~一轮开始读一份书进 `deps.work`，读工具全用它；记提议时却拿最新的书核~~：作者在 AI 回答的那几十秒里接着写同一章，段号挪了的退回叫它重读、
重读还是旧的，白绕到请求上限；段号没挪的照旧稿改写，采纳时盖掉作者刚写的。现在：

- 每次调工具前书改过就重读（`agent._fresh_book` → `AgentDeps.refresh_work`），read_chapter 读到的是现在的；
- 记「替换 / 删除第 N–M 段」时拿 AI 读到的那几段比现在的（`agent_tools.SeenParagraphs`），不一样退回、给这几段现在的全文；这一轮没读到那几段的
  （上一轮读的）也退回、给全文（CONTROL 11-03，~~这一轮没读过这一章的不比~~）；段号挪了（开头对不上）
  的退回也给全文。照退回重提就记得进去，记下的原文那一格是现在的全文。

走真 `POST /agent/chat`，模型是照稿子调工具的 `FunctionModel`；作者改字在两步之间直接调 `manuscript.save_chapter_text`（同编辑器那一笔
`PUT /chapters/{id}/text`；一轮还在跑，不能从同一个 TestClient 再发请求）。
"""
from __future__ import annotations

import json
from collections.abc import AsyncIterator, Callable
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic_ai.messages import ModelMessage, ModelRequest, ToolReturnPart
from pydantic_ai.models.function import AgentInfo, DeltaToolCall, FunctionModel

import backend.agent as agent_module
from backend import manuscript
from backend.agent_tools import PARAGRAPH_TEXTS
from backend.app import create_app
from backend.change_set import list_pending_thread_items
from backend.storage import create_package

THREAD = "live-book-thread"
FOCUS = {"kind": "chapter", "id": "c1"}
P = [f"第{number}段，雨落在巷口的青石上，沈砚停了一停。" for number in range(1, 7)]
AUTHOR = "作者这一轮里接着写的一句。"
REWRITE = "AI 照它读到的改写的第三段。"


@pytest.fixture
def book(tmp_path: Path) -> Path:
    package = tmp_path / "读现在的书.navelstar"
    create_package(package, {"title": "读现在的书", "volumes": [], "timeNodes": [], "lines": [], "nodes": [], "concepts": [], "relations": [],
                             "materials": [], "chapters": [{"id": "c1", "position": 0, "title": "第1回", "outline": "", "text": "\n".join(P), "beats": []}]})
    return package


def _call(call_id: str, name: str, **args: Any) -> dict[int, DeltaToolCall]:
    return {0: DeltaToolCall(name=name, json_args=json.dumps(args, ensure_ascii=False), tool_call_id=call_id)}


def _replace_3(call_id: str, head: str) -> dict[int, DeltaToolCall]:
    return _call(call_id, "propose_text_change", chapter_id="c1", action="replace_range", from_paragraph=3, to_paragraph=3,
                 head=head[:12], new_text=REWRITE, rationale="改紧凑")


def _last_return(messages: list[ModelMessage]) -> Any:
    for message in reversed(messages):
        if isinstance(message, ModelRequest):
            for part in message.parts:
                if isinstance(part, ToolReturnPart):
                    return part.content
    return None


Step = Callable[[list[ModelMessage]], Any]


def _chat(book: Path, monkeypatch: pytest.MonkeyPatch, steps: list[Step], run_id: str = "run-1", said: str = "改一下第三段") -> list[Any]:
    """跑一轮：第 i 次请求调 `steps[i]`（拿到这一次之前的消息，回这一次要吐的东西；可以在里面替作者改字），吐完了说一句收尾。
    回每一次请求看到的上一个工具回包。同一条对话再跑一轮换个 `run_id`。"""
    seen: list[Any] = []

    async def stream(messages: list[ModelMessage], _info: AgentInfo) -> AsyncIterator[Any]:
        seen.append(_last_return(messages))
        at = len(seen) - 1
        yield steps[at](messages) if at < len(steps) else "好了。"

    model = FunctionModel(stream_function=stream)
    monkeypatch.setattr(agent_module, "configured_model", lambda *_: model)
    response = TestClient(create_app(book)).post(
        "/agent/chat", headers={"x-agent-thread-id": THREAD, "x-agent-focus": json.dumps(FOCUS)},
        json={"threadId": THREAD, "runId": run_id, "messages": [{"id": f"m-{run_id}", "role": "user", "content": said}],
              "tools": [], "context": [], "forwardedProps": {"contextText": ""}},
    )
    assert response.status_code == 200, response.text
    assert "RUN_ERROR" not in response.text, response.text[-1500:]
    return seen


def _author_writes(book: Path, paragraphs: list[str]) -> None:
    manuscript.save_chapter_text(str(book), "c1", "\n".join(paragraphs))


def test_a_second_read_in_the_same_round_sees_what_the_author_wrote_after_the_first(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    edited = [*P[:2], P[2] + AUTHOR, *P[3:]]

    def second(_messages: list[ModelMessage]) -> Any:
        _author_writes(book, edited)
        return _call("read-2", "read_chapter", chapter_id="c1")

    seen = _chat(book, monkeypatch, [lambda _m: _call("read-1", "read_chapter", chapter_id="c1"), second])
    first_read, second_read = seen[1], seen[2]
    assert first_read["paragraphs"][2] == f"[3] {P[2]}"
    assert second_read["paragraphs"][2] == f"[3] {P[2]}{AUTHOR}"


def test_a_rewrite_of_what_the_ai_read_is_sent_back_with_the_paragraph_as_it_is_now_and_lands_when_resent(
    book: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """AI 读过之后作者改了第 3 段（段尾补一句，开头不动），AI 照旧稿提「替换第 3 段」→ 退回，退回里有第 3 段现在的全文；照退回重提 → 记进去，
    原文那一格是现在的全文。"""
    edited = [*P[:2], P[2] + AUTHOR, *P[3:]]

    def propose(_messages: list[ModelMessage]) -> Any:
        _author_writes(book, edited)
        return _replace_3("p-1", P[2])

    seen = _chat(book, monkeypatch, [lambda _m: _call("read-1", "read_chapter", chapter_id="c1"), propose,
                                     lambda _m: _replace_3("p-2", P[2])])
    refusal, recorded = seen[2], seen[3]
    assert refusal["error"] == "invalid_target", refusal
    assert f"[3] {P[2]}{AUTHOR}" in refusal["message"], refusal
    assert "error" not in recorded, recorded
    [item] = list_pending_thread_items(str(book), THREAD)
    assert item["target"][PARAGRAPH_TEXTS] == [P[2] + AUTHOR]
    assert item["payload"]["text"] == REWRITE


def test_a_rewrite_from_what_the_ai_read_last_round_is_sent_back_with_the_paragraph_as_it_is_now_and_lands_when_resent(
    book: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """上一轮读过、这一轮没读，两轮之间作者改了第 3 段（段尾补一句，开头不动）：AI 照上一轮读到的旧稿提「替换第 3 段」→ 退回，退回里有第 3 段
    现在的全文；照退回重提 → 记进去，原文那一格是现在的全文（CONTROL 11-03 堵 H1 报告「留下的口子」第 1 条）。~~这一轮没读过这一章的不比~~：
    照旧只核开头，旧稿的改写记进去，原文那一格记的是作者的新字，采纳时前端比不出。"""
    _chat(book, monkeypatch, [lambda _m: _call("read-1", "read_chapter", chapter_id="c1")], run_id="run-1", said="先看看这一章")
    _author_writes(book, [*P[:2], P[2] + AUTHOR, *P[3:]])
    seen = _chat(book, monkeypatch, [lambda _m: _replace_3("p-1", P[2]), lambda _m: _replace_3("p-2", P[2])], run_id="run-2")
    refusal, recorded = seen[1], seen[2]
    assert refusal["error"] == "invalid_target", refusal
    assert f"[3] {P[2]}{AUTHOR}" in refusal["message"], refusal
    assert "error" not in recorded, recorded
    [item] = list_pending_thread_items(str(book), THREAD)
    assert item["target"][PARAGRAPH_TEXTS] == [P[2] + AUTHOR]
    assert item["payload"]["text"] == REWRITE


def test_when_the_numbers_moved_the_refusal_gives_the_paragraph_now_at_that_number_in_full(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """段号挪了（AI 读过之后作者在最前面插了一段）：AI 照旧稿的第 3 段的开头提，开头对不上，退回里给现在第 3 段的全文（原来的第 2 段），不只给开头。"""

    def propose(_messages: list[ModelMessage]) -> Any:
        _author_writes(book, [AUTHOR, *P])
        return _replace_3("p-1", P[2])

    seen = _chat(book, monkeypatch, [lambda _m: _call("read-1", "read_chapter", chapter_id="c1"), propose])
    refusal = seen[2]
    assert refusal["error"] == "invalid_target" and refusal["message"].startswith("第 3 段现在开头是『"), refusal
    assert f"[3] {P[1]}" in refusal["message"], refusal
    assert list_pending_thread_items(str(book), THREAD) == []


def test_the_ais_own_proposals_in_the_round_do_not_send_it_back(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """AI 自己先在第 1 段后面插了一段（还没采纳，叠着）、再照叠完的段号换第 4 段（原来的第 3 段）：它知道叠完是什么样，不退回。"""
    seen = _chat(book, monkeypatch, [
        lambda _m: _call("read-1", "read_chapter", chapter_id="c1"),
        lambda _m: _call("p-1", "propose_text_change", chapter_id="c1", action="insert_after", after_paragraph=1, head=P[0][:12],
                         new_text="AI 插进来的一段。", rationale="补一段"),
        lambda _m: _call("p-2", "propose_text_change", chapter_id="c1", action="replace_range", from_paragraph=4, to_paragraph=4,
                         head=P[2][:12], new_text=REWRITE, rationale="改紧凑"),
    ])
    assert "error" not in seen[2] and "error" not in seen[3], seen[2:]
    replaced = [one for one in list_pending_thread_items(str(book), THREAD) if one["target"].get("replace_from") == 4]
    assert [one["target"][PARAGRAPH_TEXTS] for one in replaced] == [[P[2]]]
