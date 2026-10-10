"""AI 提议的节拍不给颜色时，从节拍调色板里随机挑一个，不再一律灰（作者 09-28：「为什么现在ai提议的节奏，
应用后不是随机颜色了？继续随机颜色。」）。

先避开这一章已有节拍和本轮已提的同章节拍用过的颜色；8 色都用过了，只避开本轮这一章上一条的颜色。
调色板和前端 `manuscript.ts` 的 DEFAULT_BEAT_COLORS 是同一套、同一顺序（作者手动加节拍按下标轮用它）。
"""
from __future__ import annotations

import copy
import random
import re
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest

from backend import agent as agent_module
from backend import agent_tools
from backend.agent_tools import BEAT_PALETTE
from backend.storage import create_package, load_work, sample_seed

GRAY = "#64748b"
ROOT = Path(__file__).resolve().parents[2]


class _Pick:
    """定住的随机源：总挑候选里的第 index 个。"""

    def __init__(self, index: int) -> None:
        self.index = index

    def choice(self, seq: list[str]) -> str:
        return seq[self.index]


def _book(tmp_path: Path, colors: list[str]) -> Path:
    seed = copy.deepcopy(sample_seed())
    chapter = next(c for c in seed["chapters"] if c["id"] == "c1")
    template = chapter["beats"][0]
    chapter["beats"] = [
        {**template, "id": f"old{index}", "title": f"已有{index}", "range": None, "color": color, "position": index}
        for index, color in enumerate(colors)
    ]
    package = tmp_path / f"color-{len(list(tmp_path.iterdir()))}.navelstar"
    create_package(package, seed)
    return package


def _add(package: Path, title: str, color: str | None = None, round_id: str = "r", chapter_id: str = "c1") -> dict[str, Any]:
    ctx = cast(Any, SimpleNamespace(deps=agent_module.AgentDeps(
        work=load_work(package), now_time_id="t1", focus={}, package=str(package), thread_id="t", round_id=round_id,
    )))
    return agent_module.propose_beat_tool(ctx, "add", id=None, chapter_id=chapter_id, after_id=None, title=title, range_text=None, color=color, tail_following=None, rationale="配色")


def _colors(package: Path, count: int, chapter_id: str = "c1") -> list[str]:
    return [_add(package, f"新节拍{index}", chapter_id=chapter_id)["item"]["payload"]["color"] for index in range(count)]


def test_backend_palette_is_the_frontend_default_beat_colors() -> None:
    source = (ROOT / "frontend/src/manuscript.ts").read_text(encoding="utf-8")
    block = re.search(r"const DEFAULT_BEAT_COLORS = \[(.*?)\] as const;", source, re.DOTALL)
    assert block is not None
    assert BEAT_PALETTE == tuple(re.findall(r'"(#[0-9a-fA-F]{6})"', block.group(1)))


def test_a_beat_without_a_color_gets_a_palette_color_not_gray(tmp_path: Path) -> None:
    color = _add(_book(tmp_path, []), "开场")["item"]["payload"]["color"]
    assert color in BEAT_PALETTE and color != GRAY


def test_eight_beats_in_one_round_all_get_different_colors(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(agent_tools, "_beat_color_random", _Pick(0))
    assert sorted(_colors(_book(tmp_path, []), 8)) == sorted(BEAT_PALETTE)


def test_colors_already_in_the_chapter_are_skipped(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(agent_tools, "_beat_color_random", _Pick(0))
    # 已有节拍用了第 1 色和第 4 色（第 4 色写成大写，颜色不分大小写）。
    package = _book(tmp_path, [BEAT_PALETTE[0], BEAT_PALETTE[3].upper()])
    picked = _colors(package, 6)
    assert picked[0] == BEAT_PALETTE[1]
    assert sorted(picked) == sorted(set(BEAT_PALETTE) - {BEAT_PALETTE[0], BEAT_PALETTE[3]})


def test_once_the_palette_is_used_up_the_next_differs_from_the_previous_one(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(agent_tools, "_beat_color_random", _Pick(-1))
    package = _book(tmp_path, list(BEAT_PALETTE[:7]))
    first, ninth = _colors(package, 2)
    assert first == BEAT_PALETTE[7]
    assert ninth != first and ninth in BEAT_PALETTE


def test_a_color_the_model_gives_is_kept_and_a_bad_one_is_refused(tmp_path: Path) -> None:
    package = _book(tmp_path, [])
    assert _add(package, "开场", "#EF4444")["item"]["payload"]["color"] == "#EF4444"
    refused = _add(package, "收尾", "red")
    assert refused["error"] == "invalid_target" and refused["message"] == "颜色格式无效"


def test_the_pick_is_really_random_not_the_first_unused(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    sequences = []
    for seed in (1, 2):
        monkeypatch.setattr(agent_tools, "_beat_color_random", random.Random(seed))
        sequences.append(_colors(_book(tmp_path, []), 8))
    assert all(sorted(sequence) == sorted(BEAT_PALETTE) for sequence in sequences)
    assert sequences[0] != sequences[1]


def test_beats_proposed_for_another_chapter_in_the_round_do_not_use_up_this_chapters_colors(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    # 只数本章：同一轮先给 A 章（c1）连提 8 条用满调色板，再给 B 章（c4，样本书里没有节拍）提。
    # 要是把 A 章的算进「已用」，B 章头一条就当成调色板已用完、去避开 A 章最后那一色。
    package = _book(tmp_path, [])
    monkeypatch.setattr(agent_tools, "_beat_color_random", _Pick(0))
    assert _colors(package, 8) == list(BEAT_PALETTE)
    monkeypatch.setattr(agent_tools, "_beat_color_random", _Pick(-1))
    chapter_b = _colors(package, 8, chapter_id="c4")
    assert chapter_b[0] == BEAT_PALETTE[7]
    assert sorted(chapter_b) == sorted(BEAT_PALETTE)
