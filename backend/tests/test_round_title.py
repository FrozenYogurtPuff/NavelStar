"""开场那一段带上书名（CONTROL 10-15，F 单报告里留的那一件）：作者说「帮我起个更好的书名」时 AI 得知道原名。~~只有改书名成功或被拒的回话里有~~。

照 `test_opening_inventory.py` 的办法**走产品入口**（`agent.dispatch`），只在最底层（`/chat/completions` 那一下）把发出去的请求原样记下来，
看作者这一轮那条 user 消息里「本轮开场」那一段。
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

import backend.agent as agent_module
import backend.settings as settings_module
from backend.materials import update_work_title
from backend.tests.test_opening_inventory import _main, _model, _round


def _round_opening(messages: list[dict[str, Any]]) -> list[str]:
    """这一轮那条 user 消息里「本轮开场」那一段，一行一项（不含开头那一句、不含作者原话）。"""
    said = str(messages[-1]["content"])
    # 第 1 轮那一条前面是开场盘点（合成了一条，单子 order-be-request-shape I5）：从「本轮开场」起。
    if said.startswith(settings_module.OPENING_LEAD):
        said = said[said.index(f"\n\n{settings_module.ROUND_TEXT_LEAD}") + 2:]
    assert said.startswith(settings_module.ROUND_TEXT_LEAD), said
    opening = said[len(settings_module.ROUND_TEXT_LEAD):].split(f"\n\n{settings_module.AUTHOR_WORDS_LEAD}\n")[0]
    return opening.strip("\n").split("\n")


def test_every_round_opening_starts_with_the_current_book_title_and_follows_a_rename(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _model(requests))
    _round(seeded, "title-1", "run-1", "第1轮：帮我起个更好的书名")
    # 作者改了书名：下一轮的开场跟着变（每一轮现读书，不是开对话那一刻记下的）。
    update_work_title(str(seeded), "青绫夜巡")
    _round(seeded, "title-1", "run-2", "第2轮")
    # 书名清空：不印一对空书名号，说清还没起名。
    update_work_title(str(seeded), "")
    _round(seeded, "title-1", "run-3", "第3轮")
    first, second, third = (_round_opening(messages) for messages in _main(requests))

    # 最前面单起一行；别的那几行（焦点、上下文清单……）照旧在后面。
    assert first[0] == "书名：《巡夜录》"
    assert second[0] == "书名：《青绫夜巡》"
    assert third[0] == agent_module.WORK_UNTITLED_LINE == "书名：这本书还没有起名"
    assert "《》" not in "\n".join(third)
    # 只加了这一行：去掉它，三轮剩下的那几行一字不差（书名没进别的行）。
    assert first[1:] == second[1:] == third[1:]
    assert "本轮开场上下文清单（作者已确认，原文如下；正文每段行首的 [N] 是那一段在那一章里的段号，说第几段照它、不要自己数，[N] 不是正文）：" in first[1:]
