"""读过的技能，后面几轮也照着做（AITRUST 第 1 条，`history_pointers.skill_reads_to_keep`）。

~~`read_skill` 的正文下一轮就换成一行指针~~（同读章那些，`KEEP_RECENT_ROUNDS = 0`），系统提示却说「读过的技能不用重读」。现在：
同一个技能只留最近一次读的那份全文，更早的换指针；留着的加起来不超过 `SKILL_KEEP_CHARS`，超了从最早读的那份起换；读章那些照旧下一轮就换。
都走 `save_round` → `load_history`（重发给模型的那一份）。
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from pydantic_ai.messages import (
    ModelMessagesTypeAdapter,
    ModelRequest,
    ModelResponse,
    TextPart,
    ToolCallPart,
    ToolReturnPart,
)

from backend import history_pointers
from backend.collab import load_history, save_round
from backend.history_pointers import POINTER_KEY, SKILL_KEEP_CHARS
from backend.skills import SKILLS_RULE_TAIL


def _round(book: Path, index: int, reads: list[tuple[str, str, Any]]) -> None:
    """一轮：AI 调了 `reads` 里那几个工具（工具名、调用 id、回包），再回一句。"""
    calls = [ToolCallPart(tool, {"skill": content.get("name")} if tool == "read_skill" else {"chapter_id": "c3"}, tool_call_id=call_id)
             for tool, call_id, content in reads]
    returns = [ToolReturnPart(tool, content, tool_call_id=call_id) for tool, call_id, content in reads]
    messages: list[Any] = []
    if calls:
        messages += [ModelResponse(parts=calls), ModelRequest(parts=returns)]
    messages.append(ModelResponse(parts=[TextPart(f"第 {index} 轮回完了。")]))
    save_round(book, thread_id="t", round_id=f"r{index}", focus={"kind": "chapter", "id": "c3"}, user_message=f"第 {index} 轮",
               context_text="", messages=messages, tool_calls=[])


def _skill(name: str, size: int) -> dict[str, Any]:
    return {"found": True, "name": name, "body": f"【{name}的做法】" + "照这样写。" * (size // 5)}


def _sent(book: Path) -> dict[str, Any]:
    """重发给模型的那一份里，每一次调用的回包（按调用 id）。"""
    out: dict[str, Any] = {}
    for message in load_history(book, "t"):
        if isinstance(message, ModelRequest):
            for part in message.parts:
                if isinstance(part, ToolReturnPart):
                    out[part.tool_call_id] = part.content
    return out


def _whole(content: Any) -> bool:
    return isinstance(content, dict) and POINTER_KEY not in content and "body" in content


def test_a_skill_read_once_stays_whole_in_the_following_rounds_while_chapters_turn_into_pointers(seeded: Path) -> None:
    """判据：第 1 轮读了一个技能、一章，后面第 2–6 轮重发时技能还是全文，读章照旧是指针（`KEEP_RECENT_ROUNDS` 不动）。
    变异点：~~技能和读章一样下一轮就换指针~~。"""
    chapter = {"chapter_id": "c3", "chapter_title": "第3章", "paragraphs": [{"no": n, "text": "雨落到第三更才停。" * 20} for n in range(1, 8)], "total": 7}
    _round(seeded, 1, [("read_skill", "s1", _skill("章纲", 3400)), ("read_chapter", "c1", chapter)])
    for index in range(2, 7):
        _round(seeded, index, [])
        sent = _sent(seeded)
        assert _whole(sent["s1"]), index
        assert POINTER_KEY in sent["c1"]


def test_only_the_latest_read_of_the_same_skill_is_kept_whole(seeded: Path) -> None:
    """判据：同一个技能读了两次（第 1、3 轮），只留第 3 轮那份全文，第 1 轮那份换指针；别的技能不受影响。"""
    _round(seeded, 1, [("read_skill", "a1", _skill("章纲", 3400)), ("read_skill", "b1", _skill("人设", 5400))])
    _round(seeded, 2, [])
    _round(seeded, 3, [("read_skill", "a3", _skill("章纲", 3400))])
    sent = _sent(seeded)
    assert POINTER_KEY in sent["a1"]
    assert _whole(sent["a3"]) and _whole(sent["b1"])


def test_when_the_kept_skills_go_over_the_cap_the_earliest_turn_into_pointers(seeded: Path) -> None:
    """判据：留着的技能正文加起来不超过上限，超了从最早读的那份起换指针（最近读的几份照留）。"""
    size = SKILL_KEEP_CHARS // 3
    for index, name in enumerate(["开篇", "人设", "章纲", "感情线"], start=1):
        _round(seeded, index, [("read_skill", f"k{index}", _skill(name, size))])
    sent = _sent(seeded)
    assert [_whole(sent[f"k{index}"]) for index in range(1, 5)] == [False, False, True, True]
    kept = sum(len(json.dumps(sent[f"k{index}"], ensure_ascii=False)) for index in (3, 4))
    assert kept <= SKILL_KEEP_CHARS


def test_a_failed_or_refused_read_is_not_counted_and_the_history_replays_byte_for_byte(seeded: Path) -> None:
    """判据：没读成的（关掉的技能、找不到）不占名额；同一份历史两次重发逐字节一样（服务商的前缀缓存）。"""
    _round(seeded, 1, [("read_skill", "ok", _skill("章纲", 3400)), ("read_skill", "no", {"found": False, "message": "技能「起名」作者关掉了，这一轮别用它。"})])
    _round(seeded, 2, [])
    sent = _sent(seeded)
    assert _whole(sent["ok"]) and sent["no"]["found"] is False
    first = ModelMessagesTypeAdapter.dump_json(load_history(seeded, "t"))
    assert ModelMessagesTypeAdapter.dump_json(load_history(seeded, "t")) == first


def test_the_prompt_says_what_is_true(monkeypatch: pytest.MonkeyPatch) -> None:
    """判据：提示词和事实一致——上面看得到全文的不用重读，只剩位置的要照着做就重读。~~读过的技能不用重读~~。"""
    assert "已经读过的技能不用重读" not in SKILLS_RULE_TAIL
    assert "看得到全文的不用重读" in SKILLS_RULE_TAIL and "只剩位置" in SKILLS_RULE_TAIL
    assert history_pointers.KEEP_RECENT_ROUNDS == 0
