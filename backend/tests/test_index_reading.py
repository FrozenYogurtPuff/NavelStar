"""AI 那一侧用上索引层（作者 10-26 定 0–3 都做，第 1b 步，单子 order-be-step1b-use-index）。

索引直接写进派生库（`organizer_store.save_digest`，同 1a 的索引器存的那一份）——索引器怎么做出来的归 `test_organizer.py`，这里只问协作那一侧
怎么读它：前情提要、`read_chapter` 附的摘要、新工具 `read_chapter_index`。
"""
from __future__ import annotations

import asyncio
import json
import sqlite3
from collections.abc import AsyncIterator, Sequence
from pathlib import Path
from types import SimpleNamespace
from typing import Any, cast

import pytest
from pydantic_ai.messages import ModelMessage, ModelRequest, SystemPromptPart, ToolReturnPart
from pydantic_ai.models.function import AgentInfo, DeltaToolCall, FunctionModel

import backend.agent as agent_module
from backend import organizer_store
from backend.agent_tools import _addressable_paragraphs, without_marker
from backend.locks import toggle_lock
from backend.manuscript import save_chapter_text
from backend.organizer import text_hash
from backend.settings import user_settings_path
from backend.storage import closed_after, connect, create_package, load_work, save_chapter_summary

from .conftest import run_agui_dispatch

TEXTS = {
    "c1": "沈砚入司的那个晚上没有月亮。\n门房递给他一盏灯。\n灯罩上有一道裂纹。",
    "c2": "名册上第三十七行被墨点过。\n沈砚把名册合上。",
    "c3": "雨落到第三更才停。\n信没有拆。",
    "c4": "南市起了火。\n火班赶到时只剩灰。",
    "c5": "",
    "c6": "对质那天，沈砚把名册摊在案上。",
}
TITLES = {"c1": "入司", "c2": "名册", "c3": "青绫纸", "c4": "南市", "c5": "火班", "c6": "对质"}


def _settings(*, index_model: bool) -> None:
    path = user_settings_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    value: dict[str, Any] = {
        "version": 3,
        "profiles": [{"id": "a", "name": "档案甲", "baseUrl": "http://a/v1", "apiKey": "sk-a-0123456789",
                      "enabled": True, "enabledModels": ["chat", "tidy"]}],
        "agent": {"profileId": "a", "profileName": "档案甲", "model": "chat", "reasoningEffort": "high"},
    }
    if index_model:
        value["organizer"] = {"profileId": "a", "profileName": "档案甲", "model": "tidy", "reasoningEffort": None}
    path.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")


def _book(tmp_path: Path, chapters: dict[str, str] | None = None) -> Path:
    texts = TEXTS if chapters is None else chapters
    package = tmp_path / "巡夜录.navelstar"
    create_package(package, {
        "title": "巡夜录",
        "volumes": [{"id": "v1", "position": 0, "title": "卷一"}, {"id": "v2", "position": 1, "title": "卷二"}],
        "chapters": [
            {"id": chapter_id, "volumeId": "v1" if index < 3 else "v2", "position": index if index < 3 else index - 3,
             "title": TITLES.get(chapter_id, chapter_id), "text": text}
            for index, (chapter_id, text) in enumerate(texts.items())
        ],
    })
    return package


def _index(package: Path, chapter_id: str, text: str, summary: str, *,
           events: Sequence[tuple[int, int]] = ((1, 1),), opened: Sequence[int] = (), resolved: Sequence[int] = ()) -> None:
    """照 `text` 那一份正文存一份索引：事件、埋下、回收的那一句就是那几段原文（拿来和 `read_chapter` 读回来的逐字比）。"""
    paragraphs = _addressable_paragraphs(text)

    def span(start: int, end: int) -> str:
        return "｜".join(paragraphs[start - 1:end])

    organizer_store.save_digest(
        package, chapter_id, text_hash=text_hash(text), paragraph_count=len(paragraphs),
        digest={
            "summary": summary,
            "key_events": [{"from_paragraph": a, "to_paragraph": b, "text": span(a, b)} for a, b in events],
            "names": [{"name": "沈砚", "kind": "人物"}, {"name": "巡夜司", "kind": "其他"}, {"name": "南市", "kind": "地点"}],
            "opened": [{"text": span(p, p), "paragraph": p} for p in opened],
            "resolved": [{"text": span(p, p), "paragraph": p} for p in resolved],
        },
        model="a:tidy", built_at="2026-10-26T00:00:00+00:00", at_epoch=organizer_store.epoch(package),
    )


def _fail_three_times(package: Path, chapter_id: str, text: str) -> None:
    for _ in range(3):
        organizer_store.save_failure(package, chapter_id, text_hash=text_hash(text), code="bad_output",
                                     detail="error=UnexpectedModelBehavior", at="2026-10-26T00:00:00+00:00",
                                     at_epoch=organizer_store.epoch(package))


def _indexed_book(tmp_path: Path) -> Path:
    """第一章已索引；第二章索引的是改之前的正文（过期）；第三章没索引；第四章索引连错三次（失败）；第五章空章；第六章是此刻在写的。"""
    package = _book(tmp_path)
    _index(package, "c1", TEXTS["c1"], "沈砚无月之夜入巡夜司，拿到一盏有裂纹的灯。", events=[(1, 2), (3, 3)], opened=[3])
    _index(package, "c2", "名册上第三十七行。", "改之前：名册被墨点过。")
    _fail_three_times(package, "c4", TEXTS["c4"])
    return package


def _deps(package: Path, **extra: Any) -> agent_module.AgentDeps:
    return agent_module.AgentDeps(work=load_work(package), now_time_id=None, focus={}, package=str(package),
                                  thread_id="index-thread", round_id="index-round", **extra)


def _ctx(deps: agent_module.AgentDeps) -> Any:
    return cast(Any, SimpleNamespace(deps=deps))


def _summary_rows(package: Path) -> int:
    with closed_after(connect(package)) as conn:
        return int(conn.execute("SELECT COUNT(*) FROM chapter_summary").fetchone()[0])


# ---------------------------------------------------------------- 前情提要


def test_recap_uses_the_index_summary(tmp_path: Path) -> None:
    _settings(index_model=True)
    package = _indexed_book(tmp_path)
    recap = agent_module._chapter_recap(load_work(package), str(package), "c6")
    assert recap is not None
    assert "入司：沈砚无月之夜入巡夜司，拿到一盏有裂纹的灯。" in recap.splitlines()


def test_recap_marks_a_chapter_changed_since_it_was_indexed(tmp_path: Path) -> None:
    _settings(index_model=True)
    package = _indexed_book(tmp_path)
    recap = agent_module._chapter_recap(load_work(package), str(package), "c6")
    assert recap is not None
    assert "名册：（这一章改过了，摘要是改之前的）改之前：名册被墨点过。" in recap.splitlines()


def test_recap_says_there_is_no_summary_for_a_chapter_not_indexed_yet(tmp_path: Path) -> None:
    # 指定了索引模型：没索引过的章就是「还没有摘要」，不拿作品库里旧表的那一份（它按版本号判新旧，靠不住；这一章迟早会被索引）。
    _settings(index_model=True)
    package = _indexed_book(tmp_path)
    work = load_work(package)
    third = next(chapter for chapter in work["chapters"] if chapter["id"] == "c3")
    save_chapter_summary(package, "c3", int(third["version"]), "旧表里的摘要不该出现")
    recap = agent_module._chapter_recap(work, str(package), "c6")
    assert recap is not None
    lines = recap.splitlines()
    assert "青绫纸：这一章还没有摘要" in lines
    assert "南市：这一章还没有摘要" in lines  # 索引失败的，同没索引
    assert "旧表里的摘要不该出现" not in recap


def test_recap_falls_back_to_the_old_table_when_no_index_model_is_chosen(tmp_path: Path) -> None:
    _settings(index_model=False)
    package = _book(tmp_path)
    work = load_work(package)
    versions = {chapter["id"]: int(chapter["version"]) for chapter in work["chapters"]}
    save_chapter_summary(package, "c1", versions["c1"], "旧表里第一章的摘要")
    save_chapter_summary(package, "c2", versions["c2"] - 1, "旧表里过期的摘要")
    before = _summary_rows(package)
    recap = agent_module._chapter_recap(work, str(package), "c6")
    assert recap is not None
    lines = recap.splitlines()
    assert "入司：旧表里第一章的摘要" in lines
    assert "名册：这一章还没有摘要" in lines
    assert "旧表里过期的摘要" not in recap
    assert _summary_rows(package) == before


# ---------------------------------------------------------------- read_chapter 附的摘要


@pytest.mark.parametrize(
    ("index_model", "chapter_id", "expected"),
    [
        (True, "c1", "沈砚无月之夜入巡夜司，拿到一盏有裂纹的灯。"),
        (True, "c2", "（这一章改过了，摘要是改之前的）改之前：名册被墨点过。"),
        (True, "c3", "这一章还没有摘要"),
        (False, "c3", "旧表里第三章的摘要"),
    ],
    ids=["indexed", "stale", "not-indexed", "old-table-without-index-model"],
)
def test_read_chapter_attaches_the_index_summary_without_writing_the_old_table(
    tmp_path: Path, index_model: bool, chapter_id: str, expected: str,
) -> None:
    _settings(index_model=index_model)
    package = _indexed_book(tmp_path)
    third = next(chapter for chapter in load_work(package)["chapters"] if chapter["id"] == "c3")
    save_chapter_summary(package, "c3", int(third["version"]), "旧表里第三章的摘要")
    before = _summary_rows(package)
    result = asyncio.run(agent_module.read_chapter_tool(_ctx(_deps(package)), chapter_id))
    assert result["found"] is True
    assert result["chapter_summary"] == expected
    assert _summary_rows(package) == before


def test_read_chapter_in_a_round_never_asks_a_model_for_a_summary(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """从前：读到的章没有摘要或摘要过期，就拿对话模型当场现写一份、写进作品库。现在：一次都不问，作品库那张表一行不加。"""
    _settings(index_model=True)
    package = _indexed_book(tmp_path)
    calls: list[list[ModelMessage]] = []

    async def stream(messages: list[ModelMessage], _info: AgentInfo) -> AsyncIterator[Any]:
        calls.append(messages)
        returned = any(isinstance(part, ToolReturnPart) for message in messages if isinstance(message, ModelRequest)
                       for part in message.parts)
        if not returned:
            yield {
                0: DeltaToolCall(name="read_chapter", json_args=json.dumps({"chapter_id": "c2"}), tool_call_id="read-c2"),
                1: DeltaToolCall(name="read_chapter", json_args=json.dumps({"chapter_id": "c3"}), tool_call_id="read-c3"),
            }
            return
        yield "读完了。"

    monkeypatch.setattr(agent_module, "configured_model", lambda *_: FunctionModel(stream_function=stream))
    before = _summary_rows(package)
    status, _ = run_agui_dispatch(package, "index-round", "index-run", "看看第二、三章", focus={"kind": "chapter", "id": "c6"})
    assert status == 200
    assert len(calls) == 2  # 一次要工具、一次说话，没有第三次
    prompts = [str(part.content) for messages in calls for message in messages if isinstance(message, ModelRequest)
               for part in message.parts if isinstance(part, SystemPromptPart)]
    assert not any("只总结这一章" in prompt for prompt in prompts)
    assert _summary_rows(package) == before
    with closed_after(sqlite3.connect(package / "collab.sqlite3")) as conn:
        # 两个 read_chapter 是并行跑的，落表先后不定：按读的是哪一章认。
        summaries = {json.loads(arguments)["chapter_id"]: json.loads(result)["chapter_summary"] for arguments, result in conn.execute(
            "SELECT arguments_json, result_json FROM tool_call WHERE tool_name='read_chapter'")}
    assert summaries == {"c2": "（这一章改过了，摘要是改之前的）改之前：名册被墨点过。", "c3": "这一章还没有摘要"}


# ---------------------------------------------------------------- read_chapter_index


def test_chapter_index_gives_every_chapter_in_range_with_its_state(tmp_path: Path) -> None:
    _settings(index_model=True)
    package = _indexed_book(tmp_path)
    result = agent_module.read_chapter_index_tool(_ctx(_deps(package)), from_chapter=1, to_chapter=6)
    assert (result["found"], result["from_chapter"], result["to_chapter"], result["total_chapters"]) == (True, 1, 6, 6)
    assert result["truncated"] is False
    assert "不当证据" in result["usage_note"] and "read_chapter" in result["usage_note"]
    rows = result["chapters"]
    assert [(row["number"], row["chapter_id"], row["title"], row["state"]) for row in rows] == [
        (1, "c1", "入司", "已索引"), (2, "c2", "名册", "过期"), (3, "c3", "青绫纸", "待索引"),
        (4, "c4", "南市", "失败"), (5, "c5", "火班", "空章"), (6, "c6", "对质", "待索引"),
    ]
    assert result["counts"] == {"已索引": 1, "过期": 1, "待索引": 2, "失败": 1, "空章": 1}
    first, stale, pending, failed, empty, _ = rows
    assert first["volume_title"] == "卷一" and rows[3]["volume_title"] == "卷二"
    assert first["summary"] == "沈砚无月之夜入巡夜司，拿到一盏有裂纹的灯。"
    assert first["paragraph_count"] == 3
    assert first["names"] == {"人物": ["沈砚"], "地点": ["南市"], "物品": [], "其他": ["巡夜司"]}
    assert "state_note" not in first
    assert stale["summary"] == "改之前：名册被墨点过。" and "改过了" in stale["state_note"]
    assert "read_chapter" in pending["state_note"] and "summary" not in pending
    assert "格式不对" in failed["state_note"] and "summary" not in failed
    assert empty["state_note"] == "这一章没有正文"
    # 章 id 只是给参数用的；不该在别处冒出作者看不懂的东西（摘要、名字原样）。
    assert all("locked" not in row for row in rows)


def test_chapter_index_paragraph_numbers_read_back_the_same_paragraphs(tmp_path: Path) -> None:
    """事件、埋下、回收各带「第 a—b 段」（1 起，同 propose_text_change）和 read_from / read_to：拿后两个真去 read_chapter 读，读回来的就是那几段。"""
    _settings(index_model=True)
    package = _indexed_book(tmp_path)
    deps = _deps(package)
    first = agent_module.read_chapter_index_tool(_ctx(deps), from_chapter=1, to_chapter=1)["chapters"][0]
    assert [(one["paragraphs"], one["read_from"], one["read_to"]) for one in first["key_events"]] == [
        ("第 1—2 段", 0, 2), ("第 3 段", 2, 3),
    ]
    assert [(one["paragraph"], one["read_from"], one["read_to"]) for one in first["opened"]] == [("第 3 段", 2, 3)]
    for one in [*first["key_events"], *first["opened"]]:
        read = asyncio.run(agent_module.read_chapter_tool(
            _ctx(deps), "c1", paragraph_start=one["read_from"], paragraph_end=one["read_to"]))
        assert read["paragraphs"][0].startswith(f"[{one['read_from'] + 1}] ")
        assert "｜".join(without_marker(line) for line in read["paragraphs"]) == one["text"]


def test_chapter_index_reads_at_most_thirty_chapters_and_says_where_to_go_on(tmp_path: Path) -> None:
    _settings(index_model=True)
    package = _book(tmp_path, {f"k{n:02d}": f"第{n}章的正文。" for n in range(1, 36)})
    deps = _deps(package)
    first = agent_module.read_chapter_index_tool(_ctx(deps), from_chapter=1, to_chapter=35)
    assert agent_module.CHAPTER_INDEX_LIMIT == 30
    assert (first["from_chapter"], first["to_chapter"], first["total_chapters"], len(first["chapters"])) == (1, 30, 35, 30)
    assert first["truncated"] is True
    assert "最多 30 章" in first["truncation_note"] and "from_chapter=31" in first["truncation_note"]
    rest = agent_module.read_chapter_index_tool(_ctx(deps), from_chapter=31)
    assert ([row["number"] for row in rest["chapters"]], rest["truncated"]) == ([31, 32, 33, 34, 35], False)
    default = agent_module.read_chapter_index_tool(_ctx(deps))
    assert (default["from_chapter"], default["to_chapter"]) == (1, 30)


def test_chapter_index_rejects_a_range_outside_the_book(tmp_path: Path) -> None:
    _settings(index_model=True)
    package = _indexed_book(tmp_path)
    deps = _deps(package)
    for kwargs in ({"from_chapter": 0}, {"from_chapter": 7}, {"from_chapter": 3, "to_chapter": 2}):
        result = agent_module.read_chapter_index_tool(_ctx(deps), **kwargs)
        assert result["error"] == "invalid_target", kwargs
    assert "一共 6 章" in agent_module.read_chapter_index_tool(_ctx(deps), from_chapter=7)["message"]


def test_chapter_index_marks_locked_chapters(tmp_path: Path) -> None:
    _settings(index_model=True)
    package = _indexed_book(tmp_path)
    toggle_lock(package, "chapter", "c2")
    rows = agent_module.read_chapter_index_tool(_ctx(_deps(package)), from_chapter=1, to_chapter=3)["chapters"]
    assert [(row["chapter_id"], row.get("locked"), row.get("locked_note")) for row in rows] == [
        ("c1", None, None), ("c2", True, "定版，只读"), ("c3", None, None),
    ]


def test_chapter_index_is_a_read_tool_given_under_the_global_lock(tmp_path: Path) -> None:
    _settings(index_model=True)
    package = _indexed_book(tmp_path)
    registered = agent_module._get_agent()._function_toolset.tools["read_chapter_index"]
    assert (registered.metadata or {}).get(agent_module.GLOBAL_LOCK_OK_KEY) is True
    assert "read_chapter_index" in agent_module.READ_BUDGET_TOOLS
    deps = _deps(package, global_lock=True)
    result = agent_module.read_chapter_index_tool(_ctx(deps), from_chapter=1, to_chapter=2)
    assert result["found"] is True and len(result["chapters"]) == 2
    assert deps.read_chars > 0  # 算进这一轮的读预算
    assert deps.tool_calls[-1]["name"] == "read_chapter_index"


def test_chapter_index_says_so_when_this_thread_has_a_pending_change_to_the_text(tmp_path: Path) -> None:
    _settings(index_model=True)
    package = _indexed_book(tmp_path)
    deps = _deps(package)
    proposed = agent_module.propose_text_change_tool(
        _ctx(deps), chapter_id="c1", action="replace_exact", new_text="灯罩上没有裂纹。", rationale="r",
        exact_text="灯罩上有一道裂纹。",
    )
    assert "error" not in proposed, proposed
    rows = agent_module.read_chapter_index_tool(_ctx(_deps(package)), from_chapter=1, to_chapter=2)["chapters"]
    assert "待定" in rows[0]["pending_changes_note"] and "read_chapter" in rows[0]["pending_changes_note"]
    assert "pending_changes_note" not in rows[1]


def test_chapter_index_without_an_index_model_says_how_to_find_things(tmp_path: Path) -> None:
    _settings(index_model=False)
    package = _book(tmp_path)
    result = agent_module.read_chapter_index_tool(_ctx(_deps(package)), from_chapter=1, to_chapter=6)
    assert "还没指定索引模型" in result["index_note"]
    assert {row["state"] for row in result["chapters"]} == {"待索引", "空章"}
    # 指定了的，就不说这一句。
    _settings(index_model=True)
    assert "index_note" not in agent_module.read_chapter_index_tool(_ctx(_deps(package)), from_chapter=1, to_chapter=6)


def test_an_edit_after_indexing_shows_up_as_stale_in_the_index_tool(tmp_path: Path) -> None:
    _settings(index_model=True)
    package = _indexed_book(tmp_path)
    save_chapter_text(str(package), "c1", TEXTS["c1"] + "\n又写了一段。")
    first = agent_module.read_chapter_index_tool(_ctx(_deps(package)), from_chapter=1, to_chapter=1)["chapters"][0]
    assert first["state"] == "过期" and first["summary"] == "沈砚无月之夜入巡夜司，拿到一盏有裂纹的灯。"
