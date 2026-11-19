"""AI 提议删段（`delete_range`）：连着一处接缝一起删，删完这一章还是原来的样子（DELBLANK；作者 11-19「看这一章原来的样子」，单子
order-1119-followups-be 第 ② 节和它末尾的「DELBLANK PLAN 回复」）。

- 后面还有段：删到下一段开头；删的是最后一段：从上一段末尾删起，章尾原来有的照留；整章删光同从前。前端 `changeList.ts` 的 `deletedSpan`（采纳改字、
  live 影子、采纳记录、撤回共用那一对数）定口径，后端 `agent_tools._deleted_span`（AI 读正文时叠待定提议）是它的镜像，两边对拍
  `contracts/paragraph-overlay-golden.json`。
- ~~只连着后面那一个换行一起删~~：段间空一行的章删中间一段留两个空行、删第一段章首留空行、删最后一段章尾留空行；不空行的章删最后一段章尾多一个换行。
- 都走产品入口（`POST /agent/chat`）、真工具、真存储。采纳照前端那条路（`test_ai_text_no_blank_lines._adopt`：按落点写这一章，再记成已采纳——点号的
  kind `text.replace` + 驼峰的 application `chapter`，`before` 里带着那一处接缝），`GET /work` 读回整章逐字比；采纳之前 AI 叠着这一条待定提议
  看到的那一章（`_merged_work`）也逐字比。
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest

from backend import agent_tools
from backend.agent_tools import chapter_spaced
from backend.storage import load_work

from .test_ai_text_no_blank_lines import (
    P,
    _adopt,
    _change,
    _read,
    _recorded,
    _round,
    _start,
    _text,
    _write,
)
from .test_writer_handoff import THREAD, _settings, fresh_provider_memory, make_book

SEAMS = {"c1": "\n\n\n", "c2": "\n\n", "c3": "\n"}
"""样书三章各一种样子：c1 段间空两行、c2 段间空一行、c3 段间不空行（样书原样）。"""


@pytest.fixture(autouse=True)
def _fresh_memory(monkeypatch: pytest.MonkeyPatch) -> None:
    fresh_provider_memory(monkeypatch)


@pytest.fixture
def book(tmp_path: Path) -> Path:
    package = make_book(tmp_path)
    _settings()
    for chapter_id, seam in SEAMS.items():
        _write(package, chapter_id, seam.join(P[int(chapter_id[1:])]))
    return package


def _overlaid(book: Path, chapter_id: str) -> str:
    """AI 这会儿读这一章看到的整章（叠着这条对话里还没采纳的提议）；每一条都叠上了。"""
    work, view = agent_tools._merged_work(load_work(book), str(book), THREAD)
    assert view["skipped"] == [], view["skipped"]
    return str(next(one for one in work["chapters"] if one["id"] == chapter_id)["text"])


def _delete(chapter_id: str, low: int, high: int, paragraphs: list[str]) -> tuple[str, dict[str, Any]]:
    return _change(chapter_id, "delete_range", "", from_paragraph=low, to_paragraph=high, head=paragraphs[low - 1][:12])


@pytest.mark.parametrize("chapter_id", ["c2", "c1", "c3"], ids=["段间空一行", "段间空两行", "段间不空行"])
@pytest.mark.parametrize(("low", "high"), [(1, 1), (3, 3), (6, 6), (5, 6), (2, 4)],
                         ids=["删第一段", "删中间一段", "删最后一段", "删到最后", "删中间几段"])
def test_deleting_paragraphs_leaves_the_chapter_in_its_own_shape(
    book: Path, monkeypatch: pytest.MonkeyPatch, chapter_id: str, low: int, high: int,
) -> None:
    """删完剩下的段与段之间还是这一章原来那一种接缝：不多留空行，章首章尾不留空行、不多换行。AI 叠着待定提议看到的、作者采纳以后书里的，逐字一样
    （刀：删中间一段还留两个空行 / 删最后一段章尾多一个换行 → 红；后端没跟前端 → `_adopt` 里那一句和叠出来的那一章红）。"""
    paragraphs = P[int(chapter_id[1:])]
    seam = SEAMS[chapter_id]
    before = _text(book, chapter_id)
    assert before == seam.join(paragraphs)
    providers = _start(monkeypatch)
    [item] = _recorded(_round(book, providers, [_read(chapter_id)], [_delete(chapter_id, low, high, paragraphs)]))
    assert item["kind"] == "text.replace" and item["payload"]["text"] == ""
    expected = seam.join([*paragraphs[:low - 1], *paragraphs[high:]])
    assert _overlaid(book, chapter_id) == expected
    adopted = _adopt(book, item)
    assert adopted == expected
    assert chapter_spaced(adopted) is chapter_spaced(before)


def test_deleting_the_last_paragraph_keeps_what_trailed_the_chapter(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """章尾本来有一个换行：删最后一段从上一段末尾删起，章尾那个换行照留（不是连着它一起删掉、也不多留一个空行）。"""
    _write(book, "c2", "\n\n".join(P[2]) + "\n")
    providers = _start(monkeypatch)
    [item] = _recorded(_round(book, providers, [_read("c2")], [_delete("c2", 6, 6, P[2])]))
    expected = "\n\n".join(P[2][:5]) + "\n"
    assert _overlaid(book, "c2") == expected
    assert _adopt(book, item) == expected


def test_a_delete_then_an_insert_where_it_was_adopt_in_order(book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """段间空一行的章：先删第 2 段，再（对着删完的样子）插在第 1 段后面。AI 看到的叠完那一章、照先后采纳以后的那一章逐字一样，插进去的前后各空一行。"""
    providers = _start(monkeypatch)
    results = _round(book, providers, [_read("c2")], [_delete("c2", 2, 2, P[2])],
                     [_change("c2", "insert_after", "新写的一段，窗外起了风。", after_paragraph=1, head=P[2][0][:12])])
    removal, insertion = _recorded(results)
    expected = "\n\n".join([P[2][0], "新写的一段，窗外起了风。", *P[2][2:]])
    assert _overlaid(book, "c2") == expected
    _adopt(book, removal)
    assert _adopt(book, insertion) == expected
