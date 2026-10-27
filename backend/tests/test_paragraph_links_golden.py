"""回复里的「第N章第a—b段」点一下跳到正文那几段（作者 10-21 转来的使用意见第 7 条）：段号口径后端这一侧。

模型从 `read_chapter` 读到的第 a 段，就是前端跳过去的第 a 段。同一份用例 `contracts/paragraph-links-golden.json` 前端那一侧在
`frontend/src/paragraphLinks.golden.test.ts` 跑（`manuscript.ts` 的 `paragraphSpanByNumber`）；哪一边改了分段，另一边没跟上，就红。
"""
from __future__ import annotations

import asyncio
import json
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest

from backend import agent as agent_module
from backend.agent_tools import _paragraph_spans
from backend.manuscript import save_chapter_text
from backend.storage import load_work

GOLDEN = json.loads((Path(__file__).resolve().parents[2] / "contracts" / "paragraph-links-golden.json").read_text(encoding="utf-8"))
CASES = GOLDEN["cases"]


def _read(package: Path) -> dict[str, Any]:
    deps = agent_module.AgentDeps(work=load_work(package), now_time_id="t3", focus={}, package=str(package),
                                  thread_id="links", round_id="links")
    return cast(dict[str, Any], asyncio.run(agent_module.read_chapter_tool(cast(Any, SimpleNamespace(deps=deps)), "c1")))


@pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])
def test_read_chapter_numbers_paragraphs_the_way_the_golden_says(seeded: Path, case: dict[str, Any]) -> None:
    """真走 `read_chapter`：模型看到的第 k 段就是用例里的第 k 段，一段不多一段不少。"""
    save_chapter_text(str(seeded), "c1", case["text"])
    read = _read(seeded)
    assert read["paragraphs"] == [f"[{k}] {paragraph['text']}" for k, paragraph in enumerate(case["paragraphs"], start=1)]
    assert read["total"] == len(case["paragraphs"])


@pytest.mark.parametrize("case", CASES, ids=[case["name"] for case in CASES])
def test_paragraph_spans_are_the_golden_utf16_ranges(case: dict[str, Any]) -> None:
    """每一段在正文里的位置（UTF-16，同前端的字符串下标）。"""
    assert _paragraph_spans(case["text"]) == [(paragraph["start"], paragraph["end"]) for paragraph in case["paragraphs"]]


def test_the_golden_covers_what_the_order_asks_for() -> None:
    names = {case["name"] for case in CASES}
    texts = [case["text"] for case in CASES]
    assert any("\n\n" in text for text in texts), "空行"
    assert any("\n\n\n" in text for text in texts), "连续空行"
    assert any(text.startswith("\n") and text.endswith("\n") for text in texts), "首尾空行"
    assert any(any(ord(char) > 0xFFFF for char in text) for text in texts), "辅助平面的字（UTF-16 两格）"
    assert len(names) == len(CASES)
