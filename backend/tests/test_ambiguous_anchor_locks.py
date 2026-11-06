"""抄原文改的那一句在章里不止一处时，锁按每一处量（EXP-BATCH4 单 19 · P4，CONTROL 11-07 改）——走产品入口 `/agent/chat`（`agent.dispatch`）。

- 记提议那一刻照旧不收不唯一的锚（要 AI 给只有一处的一句，`propose_text_change` 先数原书）。改的是退回的那句话：
  - 每一处都锁着 → 回锁的那一句，和锚点唯一时一字不差；
  - 一部分锁着 → 照旧「出现了不止一次，先重读这一章」，后面说第几处在锁着的哪一样里、别挑它；
  - 一处都没锁 → 照旧只说「出现了不止一次」。
- 锚点唯一、在锁着的节拍里照旧挡；没有锚的插入照旧按末段 + 章末量。
- 量法本身（每一处锁没锁、各是哪一句）由前后端共用的合同 `contracts/proposal-locks-golden.json` 钉着（`test_proposal_locks_golden.py`）。

样书第 3 章：第 1 段在节拍「雨停」里，第 2 段在「未拆的信」里，第 3–5 段在「南市火光」里，第 6、7 段不在节拍里。第 2 章只有一段，整段在节拍「旧档」里。
"""
from __future__ import annotations

import json
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import pytest
from pydantic_ai.models.function import DeltaToolCall, FunctionModel

import backend.agent as agent_module
from backend.locks import toggle_lock
from backend.storage import load_work

from .conftest import run_agui_dispatch
from .test_locks_ai import _items

THREAD = "ambiguous-anchor"
AGAIN = "当前正文里这段原文出现了不止一次，先重读这一章"


def _round(package: Path, monkeypatch: pytest.MonkeyPatch, calls: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """真走一轮：模型第一回合把 `calls` 一次发完（每一条一次 propose_text_change），第二回合收住；交回每一次调用的回包（按调用的先后）。"""
    returns: dict[str, Any] = {}
    turn = 0

    async def stream(messages: Any, _info: Any) -> AsyncIterator[Any]:
        nonlocal turn
        turn += 1
        if turn == 1:
            yield {index: DeltaToolCall(name="propose_text_change", tool_call_id=f"call-{index}",
                                        json_args=json.dumps({"rationale": "测试", "new_text": "改过的一句。", **args}, ensure_ascii=False))
                   for index, args in enumerate(calls)}
            return
        for message in messages:
            for part in getattr(message, "parts", []):
                if getattr(part, "part_kind", None) == "tool-return":
                    returns[part.tool_call_id] = part.content
        yield "好。"

    monkeypatch.setattr(agent_module, "configured_model", lambda *_args, **_kwargs: FunctionModel(stream_function=stream))
    status, body = run_agui_dispatch(package, THREAD, f"run-{len(_items(package))}-{len(calls)}", "改一句")
    assert status == 200 and "RUN_ERROR" not in body, body[:300]
    assert sorted(returns) == sorted(f"call-{index}" for index in range(len(calls))), returns
    return [returns[f"call-{index}"] for index in range(len(calls))]


def _exact(text: str, chapter_id: str = "c3") -> dict[str, Any]:
    return {"chapter_id": chapter_id, "action": "replace_exact", "exact_text": text}


def _times(package: Path, text: str, chapter_id: str = "c3") -> int:
    chapter = next(one for one in load_work(package)["chapters"] if one["id"] == chapter_id)
    return str(chapter["text"]).count(text)


def test_an_anchor_found_twice_with_one_spot_locked_is_sent_back_saying_which_spot_not_to_pick(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    toggle_lock(seeded, "beat", "b5")
    toggle_lock(seeded, "beat", "b6")
    # 「火光」：第 3 段（南市火光）、第 7 段；「北衙」：第 2 段两处（未拆的信）、第 6 段；「巡夜司」：第 1 段（雨停，没锁）、第 6 段。
    assert (_times(seeded, "火光"), _times(seeded, "北衙"), _times(seeded, "巡夜司")) == (2, 3, 2)
    one, two, none = _round(seeded, monkeypatch, [_exact("火光"), _exact("北衙"), _exact("巡夜司")])
    assert one == {"error": "invalid_target",
                   "message": f"{AGAIN}。其中第 1 处在『节拍「南市火光」』里，是作者锁定（定版）的，别挑它。"}
    assert two == {"error": "invalid_target",
                   "message": f"{AGAIN}。其中第 1 处在『节拍「未拆的信」』里、第 2 处在『节拍「未拆的信」』里，都是作者锁定（定版）的，别挑这几处。"}
    # 一处都没锁：照旧只说出现了不止一次。
    assert none == {"error": "invalid_target", "message": AGAIN}
    assert _items(seeded) == []


def test_an_anchor_found_twice_with_both_spots_locked_gets_the_same_sentence_as_a_unique_anchor(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    toggle_lock(seeded, "beat", "b4")
    toggle_lock(seeded, "beat", "b6")
    # 「廊下」：第 1 段（雨停）、第 5 段（南市火光），两处都锁着；第 7 段（章末）不在节拍里——~~照旧按章末量~~就放过去、只说「出现了不止一次」。
    assert (_times(seeded, "廊下"), _times(seeded, "沈砚站在巡夜司廊下")) == (2, 1)
    both, unique = _round(seeded, monkeypatch, [_exact("廊下"), _exact("沈砚站在巡夜司廊下")])
    locked = "『节拍「雨停」』已经由作者锁定（定版），只能读，不能改；别再对它提议。"
    # 唯一的锚在锁着的节拍里照旧挡；不止一处、每一处都锁着的，回的就是这一句（第一处那一拍），一字不差。
    assert unique == {"error": "invalid_target", "message": locked}
    assert both == unique
    assert _items(seeded) == []


def test_an_insert_without_an_anchor_is_still_measured_at_the_chapter_end(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    toggle_lock(seeded, "beat", "b3")
    toggle_lock(seeded, "beat", "b6")
    # 没锚、没段号的插入落在章末：第 2 章的章末在节拍「旧档」里，挡；第 3 章的章末（第 7 段）不在节拍里，「南市火光」锁着也放行。
    blocked, allowed = _round(seeded, monkeypatch, [
        {"chapter_id": "c2", "action": "insert_after"}, {"chapter_id": "c3", "action": "insert_after"},
    ])
    assert blocked == {"error": "invalid_target", "message": "『节拍「旧档」』已经由作者锁定（定版），只能读，不能改；别再对它提议。"}
    assert "error" not in allowed, allowed
    assert [(row["kind"], row["status"]) for row in _items(seeded)] == [("text.insert", "pending")]
