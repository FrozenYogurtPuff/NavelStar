"""`check_draft` 给提议编号（AITRUST 第 6 条）：~~要 AI 把整段草稿再抄一遍~~，给提议列表里那一条的 `item_id`，后端自己取字；原来传全文的照旧收。"""
from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import Any

from backend import agent_tools
from backend.agent import check_draft_tool
from backend.collab import save_round
from backend.storage import load_work

THREAD = "t-check"


def _ctx(book: Path, thread: str = THREAD) -> Any:
    calls: list[tuple[str, dict[str, Any]]] = []

    def call(name: str, args: dict[str, Any], result: Any) -> Any:
        calls.append((name, args))
        return result

    deps = SimpleNamespace(package=str(book), thread_id=thread, work=load_work(book), now_time_id=None, call=call)
    return SimpleNamespace(deps=deps), calls


def test_giving_the_proposal_id_checks_the_text_the_backend_takes_from_it(seeded: Path) -> None:
    """判据：给 item_id：后端取那一条提议写的正文来查，结果和把同一段全文抄进 draft_text 一模一样；调用记录里记的是编号（不用抄全文）。
    不是这条对话里的、没有正文的那几类，说清楚。变异点：不认 item_id（还要全文）。"""
    save_round(seeded, thread_id=THREAD, round_id="r1", focus={"kind": "chapter", "id": "c3"}, user_message="续写", context_text="",
               messages=[], tool_calls=[])
    chapter = next(one for one in load_work(seeded)["chapters"] if one["id"] == "c3")
    head = next(line for line in chapter["text"].split("\n") if line.strip())[: agent_tools.TEXT_PROPOSAL_HEAD_LENGTH]
    words = "沈砚推门出去，雨还没停。他想起青绫纸上那行字。"
    item = agent_tools.propose_text_change(str(seeded), THREAD, "r1", "c3", "", words, "续一段", after_paragraph=1, head=head)["item"]["id"]
    removal = agent_tools.propose_time_point_remove(str(seeded), THREAD, "r1", "t0", "用不上了")["item"]["id"]

    ctx, calls = _ctx(seeded)
    by_id = check_draft_tool(ctx, chapter_id="c3", item_id=item)
    by_text = check_draft_tool(ctx, chapter_id="c3", draft_text=words)
    assert by_id == by_text and by_id.get("found") is not False
    assert calls[0] == ("check_draft", {"chapter_id": "c3", "draft_text": None, "at": None, "card_ids": None, "item_id": item})

    assert check_draft_tool(ctx, chapter_id="c3", item_id=removal)["found"] is False
    other, _ = _ctx(seeded, thread="另一条")
    assert "没有提议" in check_draft_tool(other, chapter_id="c3", item_id=item)["reason"]
    assert check_draft_tool(ctx, chapter_id="c3")["found"] is False
