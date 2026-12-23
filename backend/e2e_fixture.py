"""Helpers for browser/e2e fixtures; this module is not wired into the app."""
from __future__ import annotations

import argparse
import json
import os
import re
import sys
from collections.abc import AsyncIterator, Mapping, Sequence
from itertools import pairwise
from pathlib import Path
from typing import Any
from uuid import uuid4

# `backend.app` is the composition root and imports this for its registrations;
# this module is a second entry point into the same product code and never goes
# through `app.py`, so it owes the same import. Without it `cards.py` is never
# imported, `aggregate_assembler` keeps `storage.py`'s placeholder loader, and
# `load_work` reports zero concepts and zero relations — a card proposal here
# would then be built against an empty world.
from . import agent as _agent
from . import agent_tools as _agent_tools
from . import cards as _cards  # also registers the card aggregate loader

REPO_DATA_DIR = Path(__file__).resolve().parents[1] / "data"


def create_change_set_fixture(
    package: str | Path,
    *,
    target: Mapping[str, Any],
    new_description: str,
    rationale: str = "e2e fixture",
    thread_id: str | None = None,
    round_id: str | None = None,
) -> dict[str, Any]:
    """Create a real change-set fixture through the product proposal path.

    This is deliberately an e2e-only entry point and is not registered as an
    application route. It must call the same proposal function as the agent;
    it does not construct ``collab.sqlite3`` rows or SQL itself.
    """
    from pydantic_ai.models.function import DeltaToolCall, FunctionModel

    resolved_thread_id = thread_id or "chapter:c1"
    resolved_round_id = round_id or f"e2e-round-{uuid4()}"
    tool_args = {
        "action": "set_description", "id": str(target["id"]), "at": "origin",
        "description": new_description, "exists_from": "unchanged", "exists_until": "unchanged",
        "rationale": rationale,
    }
    calls = 0

    async def scripted_response(_messages: Any, _agent_info: Any) -> AsyncIterator[Any]:
        nonlocal calls
        calls += 1
        if calls == 1:
            yield {0: DeltaToolCall(
                name="propose_card",
                json_args=json.dumps(tool_args, ensure_ascii=False),
            )}
        else:
            yield "e2e fixture proposal recorded"

    model = FunctionModel(stream_function=scripted_response)
    previous_model = _agent.configured_model
    _agent.configured_model = lambda choice=None: model
    try:
        focus = {"kind": "chapter", "id": "c1"}
        with fixture_client(_agent_app(str(package))) as client:
            response = client.post(
                "/agent/chat",
                headers={
                    "x-agent-thread-id": resolved_thread_id,
                    "x-agent-focus": json.dumps(focus, separators=(",", ":")),
                    "x-agent-now-time-id": "t1",
                },
                json={
                    "threadId": resolved_thread_id, "runId": resolved_round_id,
                    "messages": [{"id": "fixture-user", "role": "user", "content": "请提出这项改动"}],
                    "tools": [], "context": [],
                    "forwardedProps": {"contextText": "e2e fixture context"},
                },
            )
            if response.status_code != 200:
                raise RuntimeError(f"fixture agent request failed: {response.status_code}")
            items = client.get("/change-items", params={"threadId": resolved_thread_id}).json()
            if len(items) != 1:
                raise RuntimeError("fixture agent request did not create exactly one change item")
            return {"item": items[0], "thread_id": resolved_thread_id}
    finally:
        _agent.configured_model = previous_model


def create_text_rounds_fixture(
    package: str | Path,
    *,
    thread_id: str,
    chapter_id: str,
    rounds: Sequence[Sequence[Mapping[str, str]]],
) -> list[list[str]]:
    """Several rounds of one conversation, each proposing exact-text replacements.

    The live-preview browser path (author 2026-09-23) needs one conversation that
    already holds N pending text proposals spread over more than one round, the
    way a real model leaves them. Like ``create_change_set_fixture`` this goes
    through ``/agent/chat`` with a scripted model calling the product tool
    (``propose_text_change``), so rounds, change sets and the tool calls the
    cards hang under are all written by the product path -- nothing here writes
    ``collab.sqlite3`` itself.

    ``rounds`` is a list of rounds; each round is a list of ``{"exact": ...,
    "text": ...}`` edits. Returns the created item ids, round by round.
    """
    return create_tool_rounds_fixture(
        package,
        thread_id=thread_id,
        chapter_id=chapter_id,
        rounds=[
            [
                {
                    "tool": "propose_text_change",
                    "args": {
                        "chapter_id": chapter_id,
                        "action": "replace_exact",
                        "exact_text": edit["exact"],
                        "new_text": edit["text"],
                        "rationale": edit.get("rationale", "e2e fixture"),
                    },
                }
                for edit in edits
            ]
            for edits in rounds
        ],
    )


def create_tool_rounds_fixture(
    package: str | Path,
    *,
    thread_id: str,
    chapter_id: str,
    rounds: Sequence[Sequence[Mapping[str, Any]]],
    focus: Mapping[str, Any] | None = None,
) -> list[list[str]]:
    """Several rounds of one conversation, each calling product propose tools.

    Same path as ``create_text_rounds_fixture`` (a scripted model through
    ``/agent/chat``), but each call names its own tool: ``{"tool": ..., "args":
    {...}}``.  The "same kind folds into one row" browser path (CONTROL
    2026-09-23) needs one round holding several proposals of one kind next to a
    couple of others, written by the product path like a real model leaves them.
    Returns the created item ids, round by round.

    ``focus`` defaults to the chapter (``{"kind": "chapter", "id": chapter_id}``).
    An empty book has no chapter to focus on, so its conversations are about the
    whole book: pass ``{"kind": "work"}`` (and a ``work~...`` thread id) there.
    """
    from pydantic_ai.models.function import DeltaToolCall, FunctionModel

    def scripted_model(index: int, calls: Sequence[Mapping[str, Any]]) -> Any:
        cursor = 0

        async def scripted_response(_messages: Any, _agent_info: Any) -> AsyncIterator[Any]:
            nonlocal cursor
            if cursor < len(calls):
                call = calls[cursor]
                cursor += 1
                yield {0: DeltaToolCall(
                    name=str(call["tool"]),
                    json_args=json.dumps(call["args"], ensure_ascii=False),
                )}
            else:
                yield f"第 {index + 1} 轮提了 {len(calls)} 处。"

        return FunctionModel(stream_function=scripted_response)

    created: list[list[str]] = []
    previous_model = _agent.configured_model
    try:
        with fixture_client(_agent_app(str(package))) as client:
            sent_focus = dict(focus) if focus is not None else {"kind": "chapter", "id": chapter_id}
            for index, calls in enumerate(rounds):
                model = scripted_model(index, calls)

                def configured(choice: dict[str, Any] | None = None, model: Any = model) -> Any:
                    return model

                _agent.configured_model = configured
                listed = client.get("/change-items", params={"threadId": thread_id}).json()
                before = {str(item["id"]) for item in listed}
                response = client.post(
                    "/agent/chat",
                    headers={
                        "x-agent-thread-id": thread_id,
                        "x-agent-focus": json.dumps(sent_focus, separators=(",", ":")),
                        "x-agent-now-time-id": "t3",
                    },
                    json={
                        "threadId": thread_id, "runId": f"e2e-text-round-{index + 1}-{uuid4()}",
                        "messages": [{
                            "id": f"fixture-user-{index + 1}", "role": "user",
                            "content": f"第 {index + 1} 轮：请改这几处",
                        }],
                        "tools": [], "context": [],
                        "forwardedProps": {"contextText": "e2e fixture context"},
                    },
                )
                if response.status_code != 200:
                    raise RuntimeError(f"fixture agent request failed: {response.status_code}")
                after = client.get("/change-items", params={"threadId": thread_id}).json()
                fresh = [str(item["id"]) for item in after if str(item["id"]) not in before]
                # 只有 `propose_*` 往清单里记东西；`offer_directions`（给方向）那一次只是一次工具调用（作者 10-11 气泡引用块的 e2e 要它）。
                proposing = sum(1 for call in calls if str(call["tool"]).startswith("propose_"))
                if len(fresh) != proposing:
                    raise RuntimeError(
                        f"round {index + 1} created {len(fresh)} items, expected {proposing}"
                    )
                created.append(fresh)
    finally:
        _agent.configured_model = previous_model
    return created


def _utf16_len(value: str) -> int:
    return len(value.encode("utf-16-le")) // 2


def _paragraphs(text: str) -> list[tuple[int, str]]:
    """Return paragraph starts in Python offsets; proposal tools convert to UTF-16."""
    result: list[tuple[int, str]] = []
    cursor = 0
    for paragraph in text.split("\n\n"):
        if paragraph:
            result.append((cursor, paragraph))
        cursor += len(paragraph) + 2
    return result


def _range_of(beat: Mapping[str, Any]) -> tuple[int, int] | None:
    value = beat.get("range")
    if not isinstance(value, Mapping):
        return None
    start = value.get("start")
    end = value.get("end")
    if not isinstance(start, int) or not isinstance(end, int):
        return None
    return start, end


def _chapter_and_beat_split_targets(
    chapters: Sequence[Mapping[str, Any]],
) -> tuple[Mapping[str, Any], str, Mapping[str, Any], str, list[Mapping[str, Any]]]:
    """Choose one rich chapter that supports both real split contracts.

    The chapter split sits on a beat boundary while the beat split sits strictly
    inside another beat.  The two merge beats are different again.  This is why
    the helper derives offsets from the seeded text instead of baking in c3/b6.
    """
    for chapter in sorted(chapters, key=lambda item: len(str(item.get("text", ""))), reverse=True):
        text = str(chapter.get("text", ""))
        paragraphs = _paragraphs(text)
        beats = [item for item in chapter.get("beats", []) if isinstance(item, Mapping)]
        for split_beat in beats:
            split_range = _range_of(split_beat)
            if split_range is None:
                continue
            beat_split_text = next((
                paragraph for offset, paragraph in paragraphs[1:]
                if split_range[0] < _utf16_len(text[:offset]) < split_range[1]
                and text.count(paragraph) == 1
            ), None)
            if beat_split_text is None:
                continue
            merge_beats = next((
                [left, right]
                for left, right in pairwise(beats)
                if left.get("id") != split_beat.get("id")
                and right.get("id") != split_beat.get("id")
                and _range_of(left) is not None
                and _range_of(right) is not None
            ), None)
            if merge_beats is None:
                continue
            chapter_split_text = next((
                paragraph for offset, paragraph in paragraphs[1:]
                if text.count(paragraph) == 1
                and not any(
                    start < _utf16_len(text[:offset]) < end
                    for beat in beats
                    if (beat_range := _range_of(beat)) is not None
                    for start, end in [beat_range]
                )
            ), None)
            if chapter_split_text is not None:
                return chapter, chapter_split_text, split_beat, beat_split_text, merge_beats
    raise RuntimeError("all-kinds fixture needs one chapter with split and merge boundaries")


def _adjacent_chapter_pair(
    chapters: Sequence[Mapping[str, Any]], excluded: set[str],
) -> list[Mapping[str, Any]]:
    candidates = [
        [left, right]
        for left, right in pairwise(chapters)
        if left.get("volumeId") == right.get("volumeId")
        and str(left.get("id")) not in excluded
        and str(right.get("id")) not in excluded
    ]
    if not candidates:
        raise RuntimeError("all-kinds fixture needs two adjacent chapters outside the split target")
    # Empty chapters carry no beat targets, so merging them keeps all fifteen
    # proposal targets independent when the fixture is exercised card by card.
    return next((
        pair for pair in candidates
        if all(not str(item.get("text", "")) and not item.get("beats") for item in pair)
    ), candidates[0])


# 删线、删卷只对空的开放，种子书里的线和卷都不空：create_all_kinds_fixture 先建这一条空线、
# 这一卷空卷，调用表里的删除就指向它们（纯种子上生成调用表时它们还不存在，只是 id）。
EMPTY_STORY_LINE_ID = "01M3T11000000000000000000A"
EMPTY_VOLUME_ID = "01M3T11000000000000000000B"
# 「势力」分类上的一个任意值字段「驻地」（C2）：给巡夜司（k2）提一条「从某一刻起改字段值」（`card.field_values`）用。
FACTION_BASE_FIELD_ID = "01M3T11000000000000000000C"
# 笔记、笔记文件夹那八类（G 单，10-15）：样例书里一条笔记、一个文件夹都没有，create_all_kinds_fixture 先建这几样（同上面那条空线）。
# 各落各的，采纳撤回互不牵连：新笔记放进、挪笔记挪进、新文件夹挂在「T11笔记文件夹」下，改名也改它；挪文件夹挪的是另一个；删文件夹删的是
# 空的那一个（只对空文件夹开放）；删笔记删的那一条在「T11笔记文件夹」里，撤回要放回那里。
NOTE_FOLDER_ID = "01M3T11000000000000000000D"
NOTE_FOLDER_TO_MOVE_ID = "01M3T11000000000000000000E"
EMPTY_NOTE_FOLDER_ID = "01M3T11000000000000000000F"
NOTE_TO_EDIT_ID = "01M3T11000000000000000000G"
NOTE_TO_MOVE_ID = "01M3T11000000000000000000H"
NOTE_TO_REMOVE_ID = "01M3T11000000000000000000J"
ALL_KINDS_NOTE_FOLDERS: tuple[dict[str, Any], ...] = (
    {"id": NOTE_FOLDER_ID, "title": "T11笔记文件夹", "parentId": None},
    {"id": NOTE_FOLDER_TO_MOVE_ID, "title": "T11要挪的文件夹", "parentId": None},
    {"id": EMPTY_NOTE_FOLDER_ID, "title": "T11待删的文件夹", "parentId": None},
)
ALL_KINDS_NOTES: tuple[dict[str, Any], ...] = (
    {"id": NOTE_TO_EDIT_ID, "body": "T11要改的笔记\n原来的正文。", "folderId": None},
    {"id": NOTE_TO_MOVE_ID, "body": "T11要挪的笔记\n放在最外层。", "folderId": None},
    {"id": NOTE_TO_REMOVE_ID, "body": "T11要删的笔记\n删了撤回要放回文件夹里。", "folderId": NOTE_FOLDER_ID},
)
# 设定卡的分类（作者 10-14 分类工具）：改名、挪动、删除、改正文模板各落在一个专用的空分类上（概念卡那一类，create_all_kinds_fixture 先建），
# 逐类「应用 → 撤回」互不牵连，也不碰别的样例占着的「人物」「嫌疑人」「势力」。新建的那一个另起名字。
T11_CATEGORIES: tuple[tuple[str, str], ...] = (
    ("01M3T110000000000000000CA0", "T11待改名的分类"),
    ("01M3T110000000000000000CA1", "T11待挪的分类"),
    ("01M3T110000000000000000CA2", "T11待删的分类"),
    ("01M3T110000000000000000CA3", "T11待改模板的分类"),
)
# 参考资料挪 / 删、时间轴解散分组（H 单，10-15）：create_all_kinds_fixture 先建这几样（同上面笔记那几样），各落各的、采纳撤回互不牵连：
# - 两份 T11 资料排在样例那两份后面：挪的那一份挪到最前；删的那一份是 ULID（样例自带的 m1 / m2 不是，删了撤回建不回同一个 id，
#   提议那一刻就拒，见 `agent_tools.propose_material_remove`）；改资料（m1）、新增资料（排在 m2 后面）都不碰它们。
# - 要解散的分组放在时间轴最上层最后（卷二 · 未名 sf4 后面），里面两个时间点；新建分组放进 sf4 里（空的那个分组），不挪动最上层，
#   解散的撤回（`regroup`）照位置放回去不受它牵连。改节拍一格用样书里现成的 b1（改颜色，它有范围，正文上那一段色带看得见）。
MATERIAL_TO_MOVE_ID = "01M3T11000000000000000000K"
MATERIAL_TO_REMOVE_ID = "01M3T11000000000000000000M"
TIME_FOLDER_TO_DISSOLVE_ID = "01M3T11000000000000000000N"
TIME_FOLDER_CHILD_IDS = ("01M3T11000000000000000000P", "01M3T11000000000000000000Q")
ALL_KINDS_MATERIALS: tuple[dict[str, Any], ...] = (
    {"id": MATERIAL_TO_MOVE_ID, "title": "T11要挪的资料", "useWhen": "T11 挪动验收时", "body": "挪到最前，撤回回到原位。"},
    {"id": MATERIAL_TO_REMOVE_ID, "title": "T11要删的资料", "useWhen": "T11 删除验收时", "body": "删了撤回要一样不少地放回。"},
)
ALL_KINDS_TIME_FOLDER: dict[str, Any] = {"id": TIME_FOLDER_TO_DISSOLVE_ID, "title": "T11要解散的分组", "description": "解散了撤回要原样放回。"}
ALL_KINDS_TIME_FOLDER_CHILDREN: tuple[dict[str, Any], ...] = (
    {"id": TIME_FOLDER_CHILD_IDS[0], "title": "T11分组里的时刻一", "description": ""},
    {"id": TIME_FOLDER_CHILD_IDS[1], "title": "T11分组里的时刻二", "description": ""},
)
_ALL_KINDS_OWN_MATERIAL_IDS = {MATERIAL_TO_MOVE_ID, MATERIAL_TO_REMOVE_ID}
# 改节拍那一格：样例里的 b1（夜试）换成调色板里这一章还没用过的颜色。
BEAT_TO_RECOLOR_ID = "b1"
BEAT_NEW_COLOR = "#d4679a"
# 新建分组放进的那个分组：样例里空着的「卷二 · 未名」。
TIME_FOLDER_ADD_PARENT_ID = "sf4"
# 删概念卡（E 单）：落在一张专用的概念卡上，外加一张挂在它身上的关系卡（连带删除那一支；另一端是青绫纸 k3），create_all_kinds_fixture 先建。
# 不碰别的样例占着的 k1–k5、rel1 / rel2：删 k1 会连带删掉「关系删除」那一条指着的 rel1。
T11_DOOMED_CONCEPT_ID = "01M3T110000000000000000CC0"
T11_DOOMED_RELATION_ID = "01M3T110000000000000000CC1"
# 写作守则改字 / 删、改书名（F 单，10-15）：样例书里一条守则都没有，create_all_kinds_fixture 先建两条（同上面那几样），时间写死，各落各的：
# - 要删的那一条是**停用的**、排在前面（建的时间早）：删了撤回要一样不少地放回——同 id、同正文、停用、同两个时间，回到要改的那一条前面；
# - 要改的那一条启用、排在后面：改正文。
# 改书名落在样例的书名（巡夜录）上。
RULE_TO_REMOVE_ID = "01M3T110000000000000000WR0"
RULE_TO_EDIT_ID = "01M3T110000000000000000WR1"
ALL_KINDS_RULES: tuple[dict[str, Any], ...] = (
    {"id": RULE_TO_REMOVE_ID, "text": "T11要删的守则：停用着，删了撤回要原样放回。", "enabled": False,
     "createdAt": "2026-10-15T00:00:00.000001Z", "updatedAt": "2026-10-15T00:00:01.000001Z"},
    {"id": RULE_TO_EDIT_ID, "text": "T11要改的守则：对白不加引号。", "enabled": True,
     "createdAt": "2026-10-15T00:00:02.000001Z", "updatedAt": "2026-10-15T00:00:02.000001Z"},
)
RULE_EDITED_TEXT = "T11要改的守则：对白一律加引号。"
WORK_NEW_TITLE = "T11巡夜录（新）"


def _all_kinds_calls(work: Mapping[str, Any]) -> list[dict[str, Any]]:
    chapters = [item for item in work.get("chapters", []) if isinstance(item, Mapping)]
    volumes = [item for item in work.get("volumes", []) if isinstance(item, Mapping)]
    # 夹具自己建的那两份（H 单）不算：改资料、新增资料的落点照旧是样例那两份。
    materials = [
        item for item in work.get("materials", [])
        if isinstance(item, Mapping) and item.get("id") not in _ALL_KINDS_OWN_MATERIAL_IDS
    ]
    lines = sorted((item for item in work.get("lines", []) if isinstance(item, Mapping)), key=lambda line: int(line.get("position", 0)))
    volumes = sorted(volumes, key=lambda volume: int(volume.get("position", 0)))
    if len(chapters) < 6 or len(volumes) < 2 or len(materials) < 2 or len(lines) < 2:
        raise RuntimeError("all-kinds fixture needs the seeded chapters, two volumes, materials, and two story lines")

    split_chapter, chapter_at, split_beat, beat_at, merge_beats = (
        _chapter_and_beat_split_targets(chapters)
    )
    split_chapter_id = str(split_chapter["id"])
    merge_chapters = _adjacent_chapter_pair(chapters, {split_chapter_id})
    occupied_chapter_ids = {split_chapter_id, *(str(item["id"]) for item in merge_chapters)}
    remaining_chapters = [
        item for item in chapters if str(item["id"]) not in occupied_chapter_ids
    ]
    empty_remaining = [
        item for item in remaining_chapters
        if not str(item.get("text", "")) and not item.get("beats")
    ]
    if len(empty_remaining) < 3:
        raise RuntimeError("all-kinds fixture needs three untouched empty chapters")
    rename_chapter, remove_chapter, move_chapter = empty_remaining[:3]

    source_volume = move_chapter.get("volumeId")
    destination_volume = next(
        (item for item in volumes if item.get("id") != source_volume), None,
    )
    if destination_volume is None:
        raise RuntimeError("all-kinds fixture needs a second volume for chapter.move")
    chapter_operation_ids = {
        *occupied_chapter_ids,
        str(rename_chapter["id"]),
        str(remove_chapter["id"]),
        str(move_chapter["id"]),
    }
    destination_chapters = [
        item for item in chapters
        if item.get("volumeId") == destination_volume.get("id")
        and str(item["id"]) not in chapter_operation_ids
    ]
    destination_after = (
        str(destination_chapters[-1]["id"]) if destination_chapters else None
    )

    merge_beat_ids = {str(item["id"]) for item in merge_beats}
    used_beat_ids = {str(split_beat["id"]), *merge_beat_ids}
    free_beats_by_chapter: list[list[Mapping[str, Any]]] = []
    for chapter in chapters:
        free = [
            item for item in chapter.get("beats", [])
            if isinstance(item, Mapping) and str(item["id"]) not in used_beat_ids
        ]
        if free:
            free_beats_by_chapter.append(free)
    move_group = next((group for group in free_beats_by_chapter if len(group) >= 2), None)
    if move_group is None:
        raise RuntimeError("all-kinds fixture needs two untouched sibling beats")
    move_beat = move_group[1]
    used_beat_ids.add(str(move_beat["id"]))
    range_beat = next((
        beat for group in free_beats_by_chapter for beat in group
        if str(beat["id"]) not in used_beat_ids and _range_of(beat) is not None
    ), None)
    if range_beat is None:
        raise RuntimeError("all-kinds fixture needs an untouched ranged beat")
    used_beat_ids.add(str(range_beat["id"]))
    remove_beat = next((
        beat for group in free_beats_by_chapter for beat in group
        if str(beat["id"]) not in used_beat_ids
    ), None)
    if remove_beat is None:
        raise RuntimeError("all-kinds fixture needs an untouched beat to remove")

    add_beat_chapter = next((
        chapter for chapter in chapters
        if str(chapter["id"]) not in chapter_operation_ids
    ), None)
    if add_beat_chapter is None:
        raise RuntimeError("all-kinds fixture needs an untouched chapter for beat.add")

    first_material, last_material = materials[0], materials[-1]
    return [
        {"tool": "propose_chapter", "kind": "chapter.rename", "args": {
            "action": "rename", "id": str(rename_chapter["id"]), "volume_id": None, "after_id": None,
            "title": f"{rename_chapter['title']}（T11）", "text": None, "outline": None, "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_chapter", "kind": "chapter.move", "args": {
            "action": "move", "id": str(move_chapter["id"]),
            "volume_id": str(destination_volume["id"]), "after_id": destination_after,
            "title": None, "text": None, "outline": None, "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_chapter", "kind": "chapter.add", "args": {
            "action": "add", "id": None, "volume_id": None, "after_id": None, "title": "T11样例新增章",
            "text": "这是一段只供撤回验收使用的样例正文。", "outline": "撤回验收", "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_chapter", "kind": "chapter.remove", "args": {
            "action": "remove", "id": str(remove_chapter["id"]), "volume_id": None, "after_id": None,
            "title": None, "text": None, "outline": None, "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_chapter_structure", "kind": "chapter.split", "args": {
            "action": "split", "ids": [split_chapter_id], "split_at_text": chapter_at,
            "new_title": "T11拆分章", "keep_id": None, "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_chapter_structure", "kind": "chapter.merge", "args": {
            "action": "merge", "ids": [str(item["id"]) for item in merge_chapters],
            "split_at_text": None, "new_title": None, "keep_id": str(merge_chapters[0]["id"]), "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_beat", "kind": "beat.add", "args": {
            "action": "add", "id": None, "chapter_id": str(add_beat_chapter["id"]), "after_id": None,
            "title": "T11新增节拍", "range_text": None, "color": None,
            "tail_following": False, "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_beat", "kind": "beat.remove", "args": {
            "action": "remove", "id": str(remove_beat["id"]), "chapter_id": None, "after_id": None,
            "title": None, "range_text": None, "color": None, "tail_following": None, "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_beat", "kind": "beat.move", "args": {
            "action": "move", "id": str(move_beat["id"]), "chapter_id": None, "after_id": None,
            "title": None, "range_text": None, "color": None, "tail_following": None, "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_beat", "kind": "beat.range", "args": {
            "action": "set_range", "id": str(range_beat["id"]), "chapter_id": None, "after_id": None,
            "title": None, "range_text": None, "color": None, "tail_following": None, "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_beat_structure", "kind": "beat.split", "args": {
            "action": "split", "ids": [str(split_beat["id"])], "split_at_text": beat_at,
            "new_title": "T11拆分节拍", "keep_id": None, "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_beat_structure", "kind": "beat.merge", "args": {
            "action": "merge", "ids": [str(item["id"]) for item in merge_beats], "split_at_text": None,
            "new_title": None, "keep_id": str(merge_beats[0]["id"]), "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_material", "kind": "material.edit", "args": {"action": "edit",
            "id": str(first_material["id"]), "title": None,
            "body": f"{first_material.get('body', '')}\nT11 撤回验收补记。",
            "use_when": first_material.get("useWhen"), "after_id": None, "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_material", "kind": "material.add", "args": {"action": "add", "id": None,
            "title": "T11撤回验收资料", "body": "只供浏览器逐类应用与撤回。",
            "use_when": "T11 真浏览器验收时", "after_id": str(last_material["id"]),
            "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_writing_rule", "kind": "writing.rule.add", "args": {
            "text": "T11 撤回验收期间保持样例目标独立。", "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_plan_node", "kind": "plan.node.add", "args": {
            "action": "add", "id": None, "line_id": "l1", "parent_id": None, "after_id": None,
            "title": "T11新增计划节点", "body": "只供逐类应用与撤回。", "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_plan_node", "kind": "plan.node.remove", "args": {
            "action": "remove", "id": "n8", "line_id": None, "parent_id": None, "after_id": None,
            "title": None, "body": None, "rationale": "T11 各类夹具",
        }},
        # ~~排在 n3 后面~~：样例书里 n6 本来就排在 n3 后面，10-07 起「挪完和现在一样」提之前就被打回，改成排到 n1 后面。
        {"tool": "propose_plan_node", "kind": "plan.node.move", "args": {
            "action": "move", "id": "n6", "line_id": None, "parent_id": None, "after_id": "n1",
            "title": None, "body": None, "rationale": "T11 各类夹具",
        }},
        # 改计划节点的几格（作者 10-07 调整大纲那一单）：给上面几条计划节点提议都没碰的 n1 改个标题。跨线挪动那一条另起一轮，见
        # `CROSS_LINE_MOVE_CALL`。
        {"tool": "propose_plan_node", "kind": "plan.node.fields", "args": {
            "action": "set_title", "id": "n1", "line_id": None, "parent_id": None, "after_id": None,
            "title": "沈砚入巡夜司（T11）", "body": None, "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_plan_node", "kind": "plan.node.body", "args": {
            "action": "edit_body", "id": "n7", "line_id": None, "parent_id": None, "after_id": None,
            "title": None, "body": "T11 计划节点正文改写。", "rationale": "T11 各类夹具",
        }},
        # 对应正文那三类（2026-10-05）。落在上面几条计划节点提议都没碰的节点上：给 n4 加一段、改 n3 那一段、删 n2 那一段。
        {"tool": "propose_text_ref", "kind": "plan.node.ref.add", "args": {
            "action": "add", "node_id": "n4", "ref_id": None, "from_chapter_id": "c1", "from_beat_id": None,
            "to_chapter_id": "c2", "to_beat_id": None, "time_point_id": "t1", "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_text_ref", "kind": "plan.node.ref.update", "args": {
            "action": "update", "node_id": "n3", "ref_id": "ref-n3-1", "from_chapter_id": "c3", "from_beat_id": "b4",
            "to_chapter_id": "c3", "to_beat_id": "b5", "time_point_id": "t3", "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_text_ref", "kind": "plan.node.ref.remove", "args": {
            "action": "remove", "node_id": "n2", "ref_id": "ref-n2-1", "from_chapter_id": None, "from_beat_id": None,
            "to_chapter_id": None, "to_beat_id": None, "time_point_id": None, "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_time_point", "kind": "time.point.add", "args": {"action": "add", "id": None,
            "parent_id": "sf2", "after_id": "t2", "title": "T11新增时刻",
            "description": "只供逐类应用与撤回。", "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_time_point", "kind": "time.point.move", "args": {"action": "move",
            "id": "t5", "parent_id": "sf3", "after_id": "t3", "title": None, "description": None, "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_time_point", "kind": "time.point.rename", "args": {"action": "edit",
            "id": "t4", "parent_id": None, "after_id": None, "title": "南市火后（T11）", "description": None, "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_time_point", "kind": "time.point.remove", "args": {"action": "remove",
            "id": "t0", "parent_id": None, "after_id": None, "title": None, "description": None, "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_card", "kind": "card.add", "args": {
            "action": "add", "id": None, "at": None, "title": "T11新人物", "card_type": "人物", "description": "新人物说明", "exists_from": None, "exists_until": None, "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_card", "kind": "card.description", "args": {
            "action": "set_description", "id": "k3", "at": "origin",
            "description": "T11 青绫纸的设定补记。", "exists_from": "unchanged", "exists_until": "unchanged", "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_card", "kind": "card.existence", "args": {
            "action": "set_existence", "id": "k4", "at": "origin", "description": None, "exists_from": "t1", "exists_until": "forever", "rationale": "T11 各类夹具",
        }},
        # 换分类（`card.fields`，作者 10-06）：落在上面几条设定卡提议都没碰的程录事（k5）上；「嫌疑人」没有模板，正文不动。
        {"tool": "propose_card", "kind": "card.fields", "args": {
            "action": "set_type", "id": "k5", "at": None, "description": None, "exists_from": None, "exists_until": None,
            "card_type": "嫌疑人", "rationale": "T11 各类夹具",
        }},
        # 改字段值（`card.field_values`，C2）：巡夜司（k2，势力）最初那一份的「驻地」；上面几条设定卡提议都没碰 k2。
        {"tool": "propose_card", "kind": "card.field_values", "args": {
            "action": "set_fields", "id": "k2", "at": "origin", "description": None, "exists_from": None, "exists_until": None,
            "card_type": None, "fields": {"驻地": "南城"}, "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_relation", "kind": "relation.add", "args": {"action": "add", "id": None,
            "a_id": "k2", "b_id": "k3", "value": "关联", "card_type": None, "description": "T11 关系新增。",
            "directed": False, "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_relation", "kind": "relation.remove", "args": {"action": "remove",
            "id": "rel1", "a_id": None, "b_id": None, "value": None, "card_type": None, "description": None, "directed": None, "rationale": "T11 各类夹具",
        }},
        # 删概念卡（E 单）：落在准备阶段建的「T11待删人物」上，连带删掉它和青绫纸之间那一张关系卡。
        {"tool": "propose_card", "kind": "card.remove", "args": {
            "action": "remove", "id": T11_DOOMED_CONCEPT_ID, "at": None, "description": None, "exists_from": None, "exists_until": None,
            "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_text_change", "kind": "text.replace", "args": {
            "chapter_id": "c3", "action": "replace_exact", "exact_text": "雨落到第三更才停。", "new_text": "雨落到第三更才停（T11）。",
            "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_text_change", "kind": "text.insert", "args": {
            "chapter_id": "c3", "action": "insert_after", "exact_text": None, "new_text": "T11 插入的正文段落。", "rationale": "T11 各类夹具",
            "after_paragraph": 0, "head": "",
        }},
        # 改章纲 / 卷纲（2026-09-24）。那一章没有别的结构提议碰它，采纳撤回互不牵连。
        {"tool": "propose_outline", "kind": "chapter.outline", "args": {
            "scope": "chapter", "id": str(add_beat_chapter["id"]), "outline": "T11样例章纲", "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_outline", "kind": "volume.outline", "args": {
            "scope": "volume", "id": str(volumes[0]["id"]), "outline": "T11样例卷纲", "rationale": "T11 各类夹具",
        }},
        # 故事线与卷（2026-09-24）。改名、挪动落在前两条线 / 前两卷上，删除落在上面那条空线、那卷空卷上。
        {"tool": "propose_story_line", "kind": "story_line.add", "args": {
            "action": "add", "id": None, "title": "T11样例故事线", "color": None, "after_id": None, "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_story_line", "kind": "story_line.rename", "args": {
            "action": "rename", "id": str(lines[0]["id"]), "title": f"{lines[0]['title']}（T11）", "color": None, "after_id": None,
            "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_story_line", "kind": "story_line.move", "args": {
            "action": "move", "id": str(lines[0]["id"]), "title": None, "color": None, "after_id": str(lines[1]["id"]),
            "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_story_line", "kind": "story_line.remove", "args": {
            "action": "remove", "id": EMPTY_STORY_LINE_ID, "title": None, "color": None, "after_id": None, "rationale": "T11 各类夹具",
        }},
        # 改故事线的设置（`story_line.settings`，C2 B 步）：给第二条线套「情绪折线」节点模板；改名、挪动只碰第一条线，删除碰的是空线。
        {"tool": "propose_story_line", "kind": "story_line.settings", "args": {
            "action": "set_template", "id": str(lines[1]["id"]), "title": None, "color": None, "after_id": None,
            "description": None, "template": "情绪折线", "rationale": "T11 各类夹具",
        }},
        # 设定卡的分类（作者 10-14）：各落在 `T11_CATEGORIES` 那几个专用空分类上（纯种子上生成调用表时它们还不存在，只是 id）。
        {"tool": "propose_card_category", "kind": "card_category.add", "args": {
            "action": "add", "kind": "concept", "id": None, "name": "T11样例分类", "after_id": None,
            "description": "T11样例分类描述", "template": "T11样例正文模板", "fields": None, "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_card_category", "kind": "card_category.rename", "args": {
            "action": "rename", "kind": None, "id": T11_CATEGORIES[0][0], "name": f"{T11_CATEGORIES[0][1]}（T11）", "after_id": None,
            "description": None, "template": None, "fields": None, "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_card_category", "kind": "card_category.move", "args": {
            "action": "move", "kind": None, "id": T11_CATEGORIES[1][0], "name": None, "after_id": None,
            "description": None, "template": None, "fields": None, "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_card_category", "kind": "card_category.remove", "args": {
            "action": "remove", "kind": None, "id": T11_CATEGORIES[2][0], "name": None, "after_id": None,
            "description": None, "template": None, "fields": None, "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_card_category", "kind": "card_category.settings", "args": {
            "action": "set_template", "kind": None, "id": T11_CATEGORIES[3][0], "name": None, "after_id": None,
            "description": None, "template": "T11样例改后的正文模板", "fields": None, "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_volume", "kind": "volume.add", "args": {
            "action": "add", "id": None, "title": "T11样例卷", "outline": "T11样例卷纲", "after_id": None, "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_volume", "kind": "volume.rename", "args": {
            "action": "rename", "id": str(volumes[0]["id"]), "title": f"{volumes[0]['title']}（T11）", "outline": None, "after_id": None,
            "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_volume", "kind": "volume.move", "args": {
            "action": "move", "id": str(volumes[0]["id"]), "title": None, "outline": None, "after_id": str(volumes[1]["id"]),
            "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_volume", "kind": "volume.remove", "args": {
            "action": "remove", "id": EMPTY_VOLUME_ID, "title": None, "outline": None, "after_id": None, "rationale": "T11 各类夹具",
        }},
        # 笔记、笔记文件夹（G 单，10-15）：落在 create_all_kinds_fixture 先建好的那几样上（见 `ALL_KINDS_NOTES` 上那一段）。
        {"tool": "propose_note", "kind": "note.add", "args": {
            "action": "add", "id": None, "body": "T11新增笔记\n只供逐类应用与撤回。", "folder_id": NOTE_FOLDER_ID,
            "title": None, "parent_id": None, "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_note", "kind": "note.edit", "args": {
            "action": "edit", "id": NOTE_TO_EDIT_ID, "body": "T11要改的笔记\n改过的正文。", "folder_id": None,
            "title": None, "parent_id": None, "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_note", "kind": "note.move", "args": {
            "action": "move", "id": NOTE_TO_MOVE_ID, "body": None, "folder_id": NOTE_FOLDER_ID,
            "title": None, "parent_id": None, "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_note", "kind": "note.remove", "args": {
            "action": "remove", "id": NOTE_TO_REMOVE_ID, "body": None, "folder_id": None,
            "title": None, "parent_id": None, "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_note", "kind": "note.folder.add", "args": {
            "action": "add_folder", "id": None, "body": None, "folder_id": None,
            "title": "T11新建文件夹", "parent_id": NOTE_FOLDER_ID, "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_note", "kind": "note.folder.rename", "args": {
            "action": "rename_folder", "id": NOTE_FOLDER_ID, "body": None, "folder_id": None,
            "title": "T11笔记文件夹（改）", "parent_id": None, "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_note", "kind": "note.folder.move", "args": {
            "action": "move_folder", "id": NOTE_FOLDER_TO_MOVE_ID, "body": None, "folder_id": None,
            "title": None, "parent_id": NOTE_FOLDER_ID, "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_note", "kind": "note.folder.remove", "args": {
            "action": "remove_folder", "id": EMPTY_NOTE_FOLDER_ID, "body": None, "folder_id": None,
            "title": None, "parent_id": None, "rationale": "T11 各类夹具",
        }},
        # 参考资料挪 / 删、节拍改一格、时间轴新建 / 解散分组（H 单，10-15）：落在 create_all_kinds_fixture 先建好的那几样、样例的 b1 和 sf4 上
        # （见 `ALL_KINDS_MATERIALS` 上那一段）。
        {"tool": "propose_material", "kind": "material.move", "args": {"action": "move",
            "id": MATERIAL_TO_MOVE_ID, "title": None, "body": None, "use_when": None, "after_id": None,
            "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_material", "kind": "material.remove", "args": {"action": "remove",
            "id": MATERIAL_TO_REMOVE_ID, "title": None, "body": None, "use_when": None, "after_id": None,
            "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_beat", "kind": "beat.fields", "args": {
            "action": "set_color", "id": BEAT_TO_RECOLOR_ID, "chapter_id": None, "after_id": None,
            "title": None, "range_text": None, "color": BEAT_NEW_COLOR, "tail_following": None, "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_time_point", "kind": "time.folder.add", "args": {"action": "add_folder", "id": None,
            "parent_id": TIME_FOLDER_ADD_PARENT_ID, "after_id": None, "title": "T11新建分组",
            "description": "只供逐类应用与撤回。", "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_time_point", "kind": "time.folder.dissolve", "args": {"action": "dissolve",
            "id": TIME_FOLDER_TO_DISSOLVE_ID, "parent_id": None, "after_id": None, "title": None, "description": None,
            "rationale": "T11 各类夹具",
        }},
        # 写作守则改正文 / 删、改书名（F 单，10-15）：落在 create_all_kinds_fixture 先建好的那两条守则、样例的书名上（见 `ALL_KINDS_RULES`
        # 上那一段）。停用 / 启用和改正文同一类（`writing.rule.edit`），同一轮放两条会合成一行，这里只放改正文那一条。
        {"tool": "propose_writing_rule", "kind": "writing.rule.edit", "args": {
            "action": "edit", "id": RULE_TO_EDIT_ID, "text": RULE_EDITED_TEXT, "enabled": None, "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_writing_rule", "kind": "writing.rule.remove", "args": {
            "action": "remove", "id": RULE_TO_REMOVE_ID, "text": None, "enabled": None, "rationale": "T11 各类夹具",
        }},
        {"tool": "propose_work_title", "kind": "work.title", "args": {"title": WORK_NEW_TITLE, "rationale": "T11 各类夹具"}},
    ]


# 调整大纲（作者 10-07）：跨线挪一棵子树——青绫私信 n3 连同南市放火 n4，主线 → 北衙旧案、排在北衙抄档旧事 n5 后面。**另起一轮**：同一轮里
# 同一类的几条提议在「回复」里合成一行（`CollabRound.groupProposals`），和上面那条同层挪动放在一轮，两张卡就收进「计划节点移动 · 2」
# 那一行里，逐类那几条 e2e 按卡找不到它、闭集那一条数「应用」也少一个。
CROSS_LINE_MOVE_CALL: dict[str, Any] = {"tool": "propose_plan_node", "kind": "plan.node.move", "args": {
    "action": "relocate", "id": "n3", "line_id": "l2", "parent_id": None, "after_id": "n5",
    "title": None, "body": None, "rationale": "T11 各类夹具 · 跨线",
}}


def _assert_all_kinds_items(
    items: Sequence[Mapping[str, Any]], calls: Sequence[Mapping[str, Any]],
) -> None:
    expected_kinds = [str(call["kind"]) for call in calls]
    actual_kinds = [str(item.get("kind")) for item in items]
    if actual_kinds != expected_kinds:
        raise RuntimeError(
            f"all-kinds fixture expected {expected_kinds!r}, got {actual_kinds!r}"
        )
    non_pending = [
        {"kind": item.get("kind"), "status": item.get("status")}
        for item in items if item.get("status") != "pending"
    ]
    if non_pending:
        raise RuntimeError(f"all-kinds fixture created non-pending items: {non_pending!r}")


def create_all_kinds_fixture(
    package: str | Path,
    *,
    thread_id: str | None = None,
    round_id: str | None = None,
) -> dict[str, Any]:
    """Create all writing-tool kinds plus a derived writing-rule pair."""
    # This helper creates real collaboration records.  Resolve before comparing
    # so an outside symlink into data/ cannot disguise the author's live book.
    resolved_package = Path(package).expanduser().resolve()
    resolved_data = REPO_DATA_DIR.expanduser().resolve()
    if resolved_package == resolved_data or resolved_data in resolved_package.parents:
        raise RuntimeError("这是作者的书，只许对副本用")
    if not os.environ.get("NAVELSTAR_CONFIG_HOME"):
        raise RuntimeError("必须设置 NAVELSTAR_CONFIG_HOME，只许使用隔离配置")

    from pydantic_ai.models.function import DeltaToolCall, FunctionModel

    from .manuscript import create_volume
    from .plan import create_story_line
    from .storage import load_work

    work = load_work(resolved_package)
    if not any(line.get("id") == EMPTY_STORY_LINE_ID for line in work.get("lines", [])):
        create_story_line(resolved_package, {"id": EMPTY_STORY_LINE_ID, "position": len(work.get("lines", [])), "title": "T11待删的线", "color": "#5b8def"})
    if not any(volume.get("id") == EMPTY_VOLUME_ID for volume in work.get("volumes", [])):
        create_volume(str(resolved_package), {"id": EMPTY_VOLUME_ID, "position": len(work.get("volumes", [])), "title": "T11待删的卷"})
    # 笔记那八类要的几样（G 单）：先建文件夹（笔记要放进去），照作者界面那两条写法。
    from .notes import create_note, create_note_folder
    existing_folders = {folder.get("id") for folder in work.get("noteFolders", [])}
    for folder in ALL_KINDS_NOTE_FOLDERS:
        if folder["id"] not in existing_folders:
            create_note_folder(str(resolved_package), dict(folder))
    existing_notes = {note.get("id") for note in work.get("notes", [])}
    for note in ALL_KINDS_NOTES:
        if note["id"] not in existing_notes:
            create_note(str(resolved_package), dict(note))
    # 参考资料挪 / 删、解散分组那三类要的几样（H 单）：照作者界面那几条写法，资料排在最后，分组放在时间轴最上层最后、里面两个时间点。
    from .materials import create_material
    from .timeline import create_time_node
    existing_materials = {material.get("id") for material in work.get("materials", [])}
    for material in ALL_KINDS_MATERIALS:
        if material["id"] not in existing_materials:
            create_material(str(resolved_package), {**material, "position": len(existing_materials)})
            existing_materials.add(material["id"])
    existing_time_nodes = {node.get("id") for node in work.get("timeNodes", [])}
    if TIME_FOLDER_TO_DISSOLVE_ID not in existing_time_nodes:
        top_level = sum(1 for node in work.get("timeNodes", []) if node.get("parentId") is None)
        create_time_node(
            resolved_package, node_id=TIME_FOLDER_TO_DISSOLVE_ID, kind="folder", parent_id=None, position=top_level,
            title=ALL_KINDS_TIME_FOLDER["title"], description=ALL_KINDS_TIME_FOLDER["description"],
        )
        for index, child in enumerate(ALL_KINDS_TIME_FOLDER_CHILDREN):
            create_time_node(
                resolved_package, node_id=child["id"], kind="point", parent_id=TIME_FOLDER_TO_DISSOLVE_ID, position=index,
                title=child["title"], description=child["description"],
            )
    # 写作守则那两类要的两条（F 单）：照作者界面那条写法（`POST /writing-rules`），时间写死，先后不靠「建得快慢」。
    from .writing_rules import create_writing_rule
    existing_rules = {rule.get("id") for rule in work.get("writingRules", [])}
    for rule in ALL_KINDS_RULES:
        if rule["id"] not in existing_rules:
            create_writing_rule(
                str(resolved_package), rule["text"], rule["id"],
                enabled=rule["enabled"], created_at=rule["createdAt"], updated_at=rule["updatedAt"],
            )
    faction = next((item for item in work.get("cardCategories", []) if item.get("kind") == "concept" and item.get("name") == "势力"), None)
    if faction is not None and not any(field.get("id") == FACTION_BASE_FIELD_ID for field in faction.get("fields", [])):
        from .card_categories import update_category
        update_category(resolved_package, str(faction["id"]), {
            "fields": [*faction.get("fields", []), {"id": FACTION_BASE_FIELD_ID, "name": "驻地", "type": "text", "options": []}],
        })
    if not any(item.get("id") == T11_DOOMED_CONCEPT_ID for item in work.get("concepts", [])):
        _cards.create_concept(str(resolved_package), {"id": T11_DOOMED_CONCEPT_ID, "title": "T11待删人物", "type": "人物", "description": "删了撤回要连关系一起回来。"})
        _cards.create_relation(str(resolved_package), {
            "id": T11_DOOMED_RELATION_ID, "aId": T11_DOOMED_CONCEPT_ID, "bId": "k3", "type": "", "value": "旧识", "directed": False, "description": "",
        })
    existing_categories = {str(item.get("id")) for item in work.get("cardCategories", [])}
    for category_id, category_name in T11_CATEGORIES:
        if category_id not in existing_categories:
            from .card_categories import create_category
            create_category(resolved_package, "concept", category_name, category_id=category_id)
    work = load_work(resolved_package)
    chapters = [item for item in work.get("chapters", []) if isinstance(item, Mapping)]
    if not chapters:
        raise RuntimeError("all-kinds fixture needs at least one chapter")
    focus_chapter_id = str(chapters[0]["id"])
    resolved_thread_id = thread_id or (
        f"chapter:{focus_chapter_id}~{_agent_tools._new_ulid()}"
    )
    # The AG-UI body calls this value runId.  The collaboration round itself is
    # minted inside the product route, so the returned round_id below is read
    # back from the created items rather than guessed from this client id.
    resolved_run_id = round_id or f"e2e-round-{_agent_tools._new_ulid()}"
    calls = _all_kinds_calls(work)
    # 同一个工具挨着的几条放进同一次回复（模型并排发几个同名工具就是这样）。~~一次回复一条~~：五十五条就要五十六次请求，撞上
    # pydantic-ai 一轮 50 次请求的默认上限，第 48 条往后没跑、整轮 `UsageLimitExceeded`（G 单加笔记那八类时撞上的）。propose_* 都是
    # sequential，同一次回复里照先后一条一条跑，清单次序和调用表一样（`_assert_all_kinds_items` 照次序核）。
    batches: list[list[tuple[int, dict[str, Any]]]] = []
    for index, call in enumerate(calls):
        if batches and batches[-1][-1][1]["tool"] == call["tool"]:
            batches[-1].append((index, call))
        else:
            batches.append([(index, call)])
    batch_index = 0

    async def scripted_response(_messages: Any, _agent_info: Any) -> AsyncIterator[Any]:
        nonlocal batch_index
        if batch_index < len(batches):
            batch = batches[batch_index]
            batch_index += 1
            yield {offset: DeltaToolCall(
                name=str(call["tool"]),
                json_args=json.dumps(call["args"], ensure_ascii=False),
                tool_call_id=f"{resolved_run_id}-call-{index}",
            ) for offset, (index, call) in enumerate(batch)}
        else:
            yield "二十九类写作提议已经逐条记入清单。"

    model = FunctionModel(stream_function=scripted_response)
    previous_model = _agent.configured_model
    _agent.configured_model = lambda choice=None: model
    try:
        focus = {"kind": "chapter", "id": focus_chapter_id}
        headers = {
            "x-agent-thread-id": resolved_thread_id,
            "x-agent-focus": json.dumps(focus, separators=(",", ":")),
        }
        time_nodes = [
            item for item in work.get("timeNodes", []) if isinstance(item, Mapping)
        ]
        if time_nodes:
            headers["x-agent-now-time-id"] = str(time_nodes[0]["id"])
        with fixture_client(_agent_app(str(resolved_package))) as client:
            response = client.post(
                "/agent/chat",
                headers=headers,
                json={
                    "threadId": resolved_thread_id, "runId": resolved_run_id,
                    "messages": [{
                        "id": "all-kinds-fixture-user", "role": "user",
                        "content": "请依次提出二十九类写作改动，供逐类应用和撤回验收。",
                    }],
                    "tools": [], "context": [],
                    "forwardedProps": {"contextText": "T11 all-kinds fixture context"},
                },
            )
            if response.status_code != 200:
                raise RuntimeError(
                    f"all-kinds fixture agent request failed: {response.status_code}"
                )
            items = client.get(
                "/change-items", params={"threadId": resolved_thread_id},
            ).json()
            _assert_all_kinds_items(items, calls)
            first_rule = next(item for item in items if item["kind"] == "writing.rule.add")

            derived_text = "T11 同一处的两版要能互相看见。"
            derived_run_id = f"e2e-derived-round-{_agent_tools._new_ulid()}"

            derived_calls = 0

            async def derived_response(_messages: Any, _agent_info: Any) -> AsyncIterator[Any]:
                nonlocal derived_calls
                derived_calls += 1
                if derived_calls == 1:
                    yield {0: DeltaToolCall(
                        name="propose_writing_rule",
                        json_args=json.dumps({
                            "text": derived_text,
                            "rationale": "T11 同一处第二版",
                        }, ensure_ascii=False),
                    )}
                else:
                    yield "在第一版基础上继续修改的第二版已经记入清单。"

            _agent.configured_model = lambda choice=None: FunctionModel(stream_function=derived_response)
            derived_response_result = client.post(
                "/agent/chat",
                headers=headers,
                json={
                    "threadId": resolved_thread_id, "runId": derived_run_id,
                    "messages": [{
                        "id": "all-kinds-derived-user", "role": "user",
                        "content": "在此基础上继续修改。",
                    }],
                    "tools": [], "context": [],
                    "forwardedProps": {
                        "contextText": "T11 all-kinds derived fixture context",
                        "derivedFromItemId": first_rule["id"],
                    },
                },
            )
            if derived_response_result.status_code != 200:
                raise RuntimeError(
                    f"all-kinds derived fixture agent request failed: {derived_response_result.status_code}"
                )
            items = client.get(
                "/change-items", params={"threadId": resolved_thread_id},
            ).json()
            if len(items) != len(calls) + 1:
                raise RuntimeError(f"all-kinds fixture expected {len(calls) + 1} items, got {len(items)}")
            derived_rule = [item for item in items if item["kind"] == "writing.rule.add" and item["id"] != first_rule["id"]]
            if len(derived_rule) != 1:
                raise RuntimeError("all-kinds fixture did not create exactly one derived writing rule")
            second_rule = derived_rule[0]
            if second_rule["derivedFromItemId"] != first_rule["id"]:
                raise RuntimeError("all-kinds fixture derived writing rule has the wrong parent")
            if second_rule["target"]["text"] == first_rule["target"]["text"]:
                raise RuntimeError("all-kinds fixture derived writing rule did not change logical target text")
            if second_rule["variantGroup"] == first_rule["variantGroup"]:
                raise RuntimeError("all-kinds fixture derived writing rules unexpectedly share a variant group")
            # ~~第二版记进清单的那一刻，第一版被自动拒了（作者 2026-10-15），这里照卡上「撤回」把它放回待处理~~：作者 10-28 起几版并行、不再
            # 自动拒，这份夹具要的「每类一条待处理、同一处两版并排」本来就是这样，这里只核一句。
            first_now = next(item for item in items if item["id"] == first_rule["id"])
            if first_now["status"] != "pending":
                raise RuntimeError(f"all-kinds fixture first writing rule is {first_now['status']}, expected pending beside its second version")

            # 第三轮：跨线挪一棵子树（`CROSS_LINE_MOVE_CALL` 上写了为什么另起一轮）。
            layout_run_id = f"e2e-layout-round-{_agent_tools._new_ulid()}"
            layout_calls = 0

            async def layout_response(_messages: Any, _agent_info: Any) -> AsyncIterator[Any]:
                nonlocal layout_calls
                layout_calls += 1
                if layout_calls == 1:
                    yield {0: DeltaToolCall(
                        name=str(CROSS_LINE_MOVE_CALL["tool"]),
                        json_args=json.dumps(CROSS_LINE_MOVE_CALL["args"], ensure_ascii=False),
                    )}
                else:
                    yield "跨线挪动已经记入清单。"

            _agent.configured_model = lambda choice=None: FunctionModel(stream_function=layout_response)
            layout_response_result = client.post(
                "/agent/chat",
                headers=headers,
                json={
                    "threadId": resolved_thread_id, "runId": layout_run_id,
                    "messages": [{
                        "id": "all-kinds-layout-user", "role": "user",
                        "content": "把青绫私信连同下面的节点挪到北衙旧案。",
                    }],
                    "tools": [], "context": [],
                    "forwardedProps": {"contextText": "T11 all-kinds layout fixture context"},
                },
            )
            if layout_response_result.status_code != 200:
                raise RuntimeError(
                    f"all-kinds layout fixture agent request failed: {layout_response_result.status_code}"
                )
            items = client.get(
                "/change-items", params={"threadId": resolved_thread_id},
            ).json()
            if len(items) != len(calls) + 2:
                raise RuntimeError(f"all-kinds fixture expected {len(calls) + 2} items, got {len(items)}")
            # 清单按轮次的先后读回来不保证（几轮之间按 set id 排）：按内容认那一条。
            layout_item = next(
                (item for item in items if item["kind"] == "plan.node.move" and item["payload"].get("line_id") == "l2"), None,
            )
            if layout_item is None:
                raise RuntimeError("all-kinds fixture cross-line move was not recorded")

            item_set_ids = {str(item["setId"]) for item in items}
            change_sets = client.get(
                "/change-sets", params={"threadId": resolved_thread_id},
            ).json()
            created_round_ids = {
                str(change_set["roundId"])
                for change_set in change_sets
                if str(change_set["id"]) in item_set_ids
            }
            if len(created_round_ids) != 3:
                raise RuntimeError(
                    f"all-kinds fixture did not create three rounds: {created_round_ids!r}"
                )

            def round_of(item: Mapping[str, Any]) -> str:
                return next(str(one["roundId"]) for one in change_sets if str(one["id"]) == str(item["setId"]))

            first_round_id = round_of(first_rule)
            second_round_id = round_of(second_rule)
            layout_round_id = round_of(layout_item)
            return {
                "thread_id": resolved_thread_id,
                "round_id": first_round_id,
                "derived_round_id": second_round_id,
                "layout_round_id": layout_round_id,
                "round_ids": [first_round_id, second_round_id, layout_round_id],
                "items": [
                    {
                        "kind": item["kind"], "id": item["id"], "status": item["status"],
                        "derivedFromItemId": item.get("derivedFromItemId"),
                        "target": item["target"], "payload": item["payload"],
                        "variantGroup": item["variantGroup"],
                    }
                    for item in items
                ],
            }
    finally:
        _agent.configured_model = previous_model


def _agent_app(package: str) -> Any:
    from .app import create_app

    return create_app(package)


def fixture_client(app: Any) -> Any:
    """造夹具时进程内打 app 的那个 `TestClient`（这里的几个夹具、e2e 几份 spec 里内嵌的 python 都用它）：带上开发钥匙（页面钥匙，`backend/page_key.py`，MCP 第一步 1a-2）。e2e 的 `lib/world.ts` 起这几个 python
    时给了 `NAVELSTAR_DEV_PAGE_KEY`（只给测试自己起的后端，CONTROL 11-26 定）；没给（手跑这个模块）就不带，写接口照样 403。写接口要的那个头
    （`page_key.WRITE_HEADER`，单子 WRITEHEADER）一起带上：这里扮的是网页，网页每一笔写请求都带它。"""
    from fastapi.testclient import TestClient

    from .page_key import DEV_ENV, HEADER, WRITE_HEADER

    key = os.environ.get(DEV_ENV)
    return TestClient(app, headers={HEADER.decode("latin-1"): key, WRITE_HEADER.decode("latin-1"): "1"} if key else None)


def _gated_model(gate_dir: str | Path) -> Any:
    """Return the deterministic mid-response model used by the browser e2e only."""
    from pydantic_ai.models.function import DeltaToolCall, FunctionModel

    root = Path(gate_dir)
    root.mkdir(parents=True, exist_ok=True)
    calls = 0

    async def scripted_response(_messages: Any, _agent_info: Any) -> AsyncIterator[Any]:
        nonlocal calls
        calls += 1
        if calls == 1:
            yield "我先把这个方向拆成两步，先处理开头的收束。"
            yield {0: DeltaToolCall(
                name="propose_card",
                json_args=json.dumps({
                    "action": "set_description", "id": "k1", "at": "origin",
                    "description": "闸前的第一条提议。", "exists_from": "unchanged", "exists_until": "unchanged",
                    "rationale": "中途换页验收第一步",
                }, ensure_ascii=False),
            )}
            return
        if calls == 2:
            (root / "paused").write_text("first proposal saved", encoding="utf-8")
            while not (root / "release").is_file():
                import asyncio
                await asyncio.sleep(0)
            yield {0: DeltaToolCall(
                name="propose_card",
                json_args=json.dumps({
                    "action": "set_description", "id": "k2", "at": "origin",
                    "description": "放行后的第二条提议。", "exists_from": "unchanged", "exists_until": "unchanged",
                    "rationale": "中途换页验收第二步",
                }, ensure_ascii=False),
            )}
            return
        yield "两条提议都已完成。"

    return FunctionModel(stream_function=scripted_response)


CAROUSEL_EDITS: tuple[tuple[str, str], ...] = (
    ("被潮气浸透一角", "被雨气浸透了半边"),
    ("浆色也对不上", "浆色怎么也仿不出来"),
    ("南市方向有火光", "南边坊里有火光"),
)
"""The live carousel browser e2e's three proposals: exact-text rewrites in chapter ``c3`` of the sample book."""

PARAGRAPH_ASK = re.compile(r"换第 (\d+) 段")
"""作者话里点名按段号换哪一段（``_revise_model`` 按段号那一路，单子 order-be-version-book-coords）。"""

CAROUSEL_FOURTH: tuple[str, str] = ("远处隐约的铜铃声", "远处一阵紧过一阵的铜铃声")
"""A fourth exact-text rewrite in ``c3``, streamed only with ``--four``.

~~Author 2026-10-14: clicking a card stops the carousel~~ -- the carousel itself is gone
(author 2026-10-15: 「live mode不自动跳转，只要用户不点击，永远停留在第一条。」) and that
spec with it.  ``live-carousel.spec.ts`` now uses the four-step round: the count goes
1/1 -> 1/4 with the cursor staying on the first one, and after the author clicks the
third one there is still a fourth to stream in, so not being pulled away shows.
"""


def _carousel_model(gate_dir: str | Path, *, four: bool = False) -> Any:
    """Deterministic model for the live carousel browser e2e (author 2026-10-11).

    One round streams three ``propose_text_change`` calls into chapter ``c3``
    (four with ``four``, adding ``CAROUSEL_FOURTH``), then a closing sentence.
    Before every step after the first the model writes ``paused-<n>`` and waits
    for ``release-<n>`` in ``gate_dir`` (steps 2 and 3 are the second and third
    proposals, step 4 the closing sentence -- or the fourth proposal, and step 5
    the closing sentence, with ``four``), so the browser can watch the live
    capsule follow each proposal as it arrives and then see what happens when
    the round finishes.
    """
    import asyncio

    from pydantic_ai.models.function import DeltaToolCall, FunctionModel

    root = Path(gate_dir)
    root.mkdir(parents=True, exist_ok=True)
    edits = (*CAROUSEL_EDITS, CAROUSEL_FOURTH) if four else CAROUSEL_EDITS
    many = "四" if four else "三"
    calls = 0

    async def gate(step: int) -> None:
        (root / f"paused-{step}").write_text("waiting", encoding="utf-8")
        while not (root / f"release-{step}").is_file():
            await asyncio.sleep(0.05)

    async def scripted_response(_messages: Any, _agent_info: Any) -> AsyncIterator[Any]:
        nonlocal calls
        calls += 1
        step = calls
        if step > 1:
            await gate(step)
        if step <= len(edits):
            exact, text = edits[step - 1]
            if step == 1:
                yield f"我分{many}处改。"
            yield {0: DeltaToolCall(
                name="propose_text_change",
                json_args=json.dumps({
                    "chapter_id": "c3", "action": "replace_exact",
                    "exact_text": exact, "new_text": text, "rationale": f"轮播验收第 {step} 处",
                }, ensure_ascii=False),
            )}
            return
        yield f"{many}处都提好了。"

    return FunctionModel(stream_function=scripted_response)


def _stop_model(gate_dir: str | Path) -> Any:
    """Deterministic model for the stop-reply browser e2e (author 2026-10-15: 「实装回答中停止功能，可以停止回复」).

    第一次请求说一句、提一条节拍（「节拍甲」）；工具回来之后那一次说到一半（「第一条提好了，」），写 ``paused-2``、停在闸上等
    ``release-2``——作者这时点「停止回复」，后端取消这一轮，这里收到取消，写 ``cancelled-2``（桩这一侧看得到这一次被断开了），
    第二条节拍永远不提。之后的每一次（下一轮）当场答一句「第二轮正常回答。」。
    """
    import asyncio

    from pydantic_ai.models.function import DeltaToolCall, FunctionModel

    root = Path(gate_dir)
    root.mkdir(parents=True, exist_ok=True)
    calls = 0

    async def scripted_response(_messages: Any, _agent_info: Any) -> AsyncIterator[Any]:
        nonlocal calls
        calls += 1
        if calls == 1:
            yield "我分两步来，先提第一条节拍。"
            yield {0: DeltaToolCall(
                name="propose_beat",
                json_args=json.dumps({
                    "action": "add", "id": None, "chapter_id": "c1", "after_id": None, "title": "节拍甲",
                    "range_text": None, "color": None, "tail_following": None, "rationale": "停止验收第一条",
                }, ensure_ascii=False),
            )}
            return
        if calls == 2:
            yield "第一条提好了，"
            (root / "paused-2").write_text("waiting", encoding="utf-8")
            try:
                while not (root / "release-2").is_file():
                    await asyncio.sleep(0.05)
            except asyncio.CancelledError:
                (root / "cancelled-2").write_text("cancelled", encoding="utf-8")
                raise
            yield "再提第二条节拍。"
            yield {0: DeltaToolCall(
                name="propose_beat",
                json_args=json.dumps({
                    "action": "add", "id": None, "chapter_id": "c1", "after_id": None, "title": "节拍乙",
                    "range_text": None, "color": None, "tail_following": None, "rationale": "停止验收第二条",
                }, ensure_ascii=False),
            )}
            return
        yield "第二轮正常回答。"

    return FunctionModel(stream_function=scripted_response)


def _revise_model() -> Any:
    """Deterministic model for the live versions-tally browser e2e (author 2026-10-11): every round proposes again.

    每一轮按作者那句话里用「」点到的那几句（``CAROUSEL_EDITS`` 那三处，第 3 章）各提一条 ``propose_text_change``；一句都没点就三处
    各提一条。同一句第 n 次提，改成的字后面带「（第 n 版）」，好让两版分得开。所以作者在一张卡上「在此基础上修改」、话里带着那一句，
    这一轮就流过来那一处的新一版（「由哪一版改出」由前端随请求带、后端记，同真模型）。工具回来之后那一次只说一句收尾。

    话里带「先别改」：这一轮只说一句「这一处先不改了。」、一条都不提（继续抽卡那一轮 AI 没给新版本，旧的要照旧待处理，
    ``e2e/reroll-parallel-versions.spec.ts``，~~``reroll-rejects-old.spec.ts``~~ 10-28 改名）。

    话里带「换第 N 段」（按段号那一路，单子 order-be-version-book-coords）：先 ``read_chapter`` 读第 3 章，再照读到的那一份（叠着这条对话里
    还待定的提议）换掉第 N 段——段号、``head`` 都照回包里那一段抄，同真模型。继续抽卡那一轮读到的第 N 段是叠上去的前一版，换掉的就是它。
    改成的字是「第 N 段改写」，第 n 次带「（第 n 版）」（``e2e/version-book-coords.spec.ts``）。
    """
    from pydantic_ai.messages import ModelRequest, ToolReturnPart, UserPromptPart
    from pydantic_ai.models.function import DeltaToolCall, FunctionModel

    edits = dict(CAROUSEL_EDITS)
    proposed: dict[str, int] = {}

    async def scripted_response(messages: Any, _agent_info: Any) -> AsyncIterator[Any]:
        latest = next((message for message in reversed(messages) if isinstance(message, ModelRequest)), None)
        parts = latest.parts if latest is not None else []
        read = next((part for part in parts if isinstance(part, ToolReturnPart) and part.tool_name == "read_chapter"), None)
        if read is not None:
            asked = next((str(part.content) for message in reversed(messages) if isinstance(message, ModelRequest)
                          for part in reversed(message.parts) if isinstance(part, UserPromptPart)), "")
            found = PARAGRAPH_ASK.search(asked)
            number = int(found.group(1)) if found is not None else 1
            content = read.content if isinstance(read.content, dict) else {}
            line = str(list(content.get("paragraphs") or [])[number - 1])
            key = f"第{number}段"
            proposed[key] = proposed.get(key, 0) + 1
            text = f"第 {number} 段改写" if proposed[key] == 1 else f"第 {number} 段改写（第 {proposed[key]} 版）"
            yield {0: DeltaToolCall(name="propose_text_change", json_args=json.dumps({
                "chapter_id": "c3", "action": "replace_range", "from_paragraph": number, "to_paragraph": number,
                "head": re.sub(r"^\[\d+\] ", "", line)[:12], "new_text": text, "rationale": f"按段号改写第 {number} 段",
            }, ensure_ascii=False))}
            return
        if any(isinstance(part, ToolReturnPart) for part in parts):
            yield "这几处都提好了。"
            return
        said = next((str(part.content) for part in reversed(parts) if isinstance(part, UserPromptPart)), "")
        if PARAGRAPH_ASK.search(said) is not None:
            yield "我先读一下这一章。"
            yield {0: DeltaToolCall(name="read_chapter", json_args=json.dumps({"chapter_id": "c3"}, ensure_ascii=False))}
            return
        if "先别改" in said:
            yield "这一处先不改了。"
            return
        named = [exact for exact in edits if f"「{exact}」" in said] or list(edits)
        calls: dict[int, Any] = {}
        for index, exact in enumerate(named):
            proposed[exact] = proposed.get(exact, 0) + 1
            times = proposed[exact]
            text = edits[exact] if times == 1 else f"{edits[exact]}（第 {times} 版）"
            calls[index] = DeltaToolCall(
                name="propose_text_change",
                json_args=json.dumps({
                    "chapter_id": "c3", "action": "replace_exact",
                    "exact_text": exact, "new_text": text, "rationale": f"版本计数验收：{exact}",
                }, ensure_ascii=False),
            )
        yield "我照这几处改。"
        yield calls

    return FunctionModel(stream_function=scripted_response)


def _decide_model() -> Any:
    """Deterministic model for the AI-decide browser e2e (author 2026-10-11: AI 照作者的话采纳 / 拒绝之前的提议).

    - 作者那句话里有「不要」「太差」：从开场「还在待定的提议」那一段（``agent._pending_with_ids``）取第一条的 id，调 ``decide_proposals`` 拒绝；
    - 有「可以」「就这个」：同样取 id，调 ``decide_proposals`` 采纳。类在 ``contracts/adopt-on-backend.json`` 里的（删章……）后端在工具里自己
      写进作品（``adopt.adopt_items``，单子 order-be-adopt-b1）；别的类照旧由前端照点「应用」那条路写进作品，后端等到 ``adopted`` 才回；
    - 别的：在第 3 章提一处正文改写（``CAROUSEL_EDITS`` 第一处）。

    工具回来之后那一次：``decide_proposals`` 回的那几句话原样说出来（浏览器里看得见后端真等到的是哪一句），别的工具说一句收尾。
    """
    from pydantic_ai.messages import ModelRequest, ToolReturnPart, UserPromptPart
    from pydantic_ai.models.function import DeltaToolCall, FunctionModel

    exact, text = CAROUSEL_EDITS[0]

    async def scripted_response(messages: Any, _agent_info: Any) -> AsyncIterator[Any]:
        latest = next((message for message in reversed(messages) if isinstance(message, ModelRequest)), None)
        parts = latest.parts if latest is not None else []
        returned = [part for part in parts if isinstance(part, ToolReturnPart)]
        if returned:
            decided = next((part.content for part in returned if part.tool_name == "decide_proposals"), None)
            if isinstance(decided, dict):
                yield "；".join(str(one.get("message", "")) for one in decided.get("results", [])) or str(decided.get("message", ""))
            else:
                yield "提好了。"
            return
        said = next((str(part.content) for part in reversed(parts) if isinstance(part, UserPromptPart)), "")
        ids = re.findall(r"^id：(\S+?)｜", (latest.instructions or "") if latest is not None else "", re.MULTILINE)
        decision = "reject" if ("不要" in said or "太差" in said) else "adopt" if ("可以" in said or "就这个" in said) else None
        if decision is not None and ids:
            yield "好，照你的话办。"
            yield {0: DeltaToolCall(
                name="decide_proposals",
                json_args=json.dumps({"decisions": [{"item_id": ids[0], "decision": decision}]}, ensure_ascii=False),
            )}
            return
        # 「把「青绫纸」这一章删掉」「把「入司」改名叫「入夜」」「把节拍「未拆的信」删掉」：照样书的名字认 id，提一条删章 / 改章名 / 删节拍
        # （采纳搬到后端第 1 批的 e2e：AI 删章 / 删节拍、名单内外混着一起采纳，单子 order-fe-adopt-b1）。一句里可以有几处，按先后各提一条。
        # 收尾那一句要带着技能「本章收尾」来（右键那一项选中的）：没带上就不提，浏览器里看得见这一句（wrap-up.spec.ts）。
        if "帮我收尾这一章" in said and "【技能：本章收尾】" not in ((latest.instructions or "") if latest is not None else ""):
            yield "没带上技能「本章收尾」。"
            return
        sample_calls = _sample_calls(said)
        if sample_calls:
            yield "好，照你的话提。"
            yield {index: DeltaToolCall(name=tool, json_args=json.dumps(args, ensure_ascii=False))
                   for index, (tool, args) in enumerate(sample_calls)}
            return
        yield "我改一处。"
        yield {0: DeltaToolCall(
            name="propose_text_change",
            json_args=json.dumps({
                "chapter_id": "c3", "action": "replace_exact", "exact_text": exact, "new_text": text, "rationale": "照作者的话拍板验收",
            }, ensure_ascii=False),
        )}

    return FunctionModel(stream_function=scripted_response)


def _sample_calls(said: str) -> list[tuple[str, dict[str, Any]]]:
    """作者那句话里的删 / 改 / 新增指令 → 照样书（``seed/sample_work.json``）的名字认 id，各拼一条
    ``propose_*``，按在句子里的先后。

    只给 AI-decide 那一份确定模型用（``_decide_model``）：e2e 里打的是作者读得懂的话，不打 id。认不出的名字不提。
    """
    sample = json.loads((Path(__file__).parent / "seed" / "sample_work.json").read_text(encoding="utf-8"))
    chapters = {str(chapter.get("title", "")): str(chapter["id"]) for chapter in sample.get("chapters", [])}
    beats = {str(beat.get("title", "")): str(beat["id"]) for chapter in sample.get("chapters", []) for beat in chapter.get("beats", [])}
    lines = {str(line.get("title", "")): str(line["id"]) for line in sample.get("lines", [])}
    blank = {"volume_id": None, "after_id": None, "title": None, "text": None, "outline": None}
    found: list[tuple[int, str, dict[str, Any]]] = []
    for match in re.finditer(r"把「([^」]+)」这一章删掉", said):
        if match.group(1) in chapters:
            found.append((match.start(), "propose_chapter",
                          {"action": "remove", "id": chapters[match.group(1)], **blank, "rationale": "照作者的话删掉这一章"}))
    for match in re.finditer(r"把「([^」]+)」改名叫「([^」]+)」", said):
        if match.group(1) in chapters:
            found.append((match.start(), "propose_chapter",
                          {"action": "rename", "id": chapters[match.group(1)], **blank, "title": match.group(2), "rationale": "照作者的话改章名"}))
    # 挪章（第 5 批搬到了后端，单子 order-adopt-b5）：adopt-b5.spec.ts 挪章 + 同卷删章挪章一起采纳用。
    chapter_volumes = {str(chapter.get("title", "")): chapter.get("volumeId") for chapter in sample.get("chapters", [])}
    for match in re.finditer(r"把「([^」]+)」挪到「([^」]+)」后面", said):
        if match.group(1) in chapters and match.group(2) in chapters:
            found.append((match.start(), "propose_chapter", {
                **blank, "action": "move", "id": chapters[match.group(1)], "volume_id": chapter_volumes[match.group(2)],
                "after_id": chapters[match.group(2)], "rationale": "照作者的话挪这一章",
            }))
    # 拆 / 合 4 类（第 6 批搬到后端，单子 order-adopt-b6）：adopt-b6.spec.ts 与 adopt-on-backend.spec.ts 用。
    for match in re.finditer(r"把「([^」]+)」从「([^」]+)」拆出新章「([^」]+)」", said):
        if match.group(1) in chapters:
            found.append((match.start(), "propose_chapter_structure", {
                "action": "split", "ids": [chapters[match.group(1)]], "keep_id": None,
                "split_at_text": match.group(2), "new_title": match.group(3), "rationale": "照作者的话拆出新章",
            }))
    for match in re.finditer(r"把「([^」]+)」和「([^」]+)」合成一章", said):
        if match.group(1) in chapters and match.group(2) in chapters:
            first, second = chapters[match.group(1)], chapters[match.group(2)]
            found.append((match.start(), "propose_chapter_structure", {
                "action": "merge", "ids": [first, second], "keep_id": first,
                "split_at_text": None, "new_title": None, "rationale": "照作者的话合成一章",
            }))
    for match in re.finditer(r"把节拍「([^」]+)」从「([^」]+)」拆出新节拍「([^」]+)」", said):
        if match.group(1) in beats:
            found.append((match.start(), "propose_beat_structure", {
                "action": "split", "ids": [beats[match.group(1)]], "keep_id": None,
                "split_at_text": match.group(2), "new_title": match.group(3), "rationale": "照作者的话拆出新节拍",
            }))
    for match in re.finditer(r"把节拍「([^」]+)」和「([^」]+)」合成一个节拍", said):
        if match.group(1) in beats and match.group(2) in beats:
            first, second = beats[match.group(1)], beats[match.group(2)]
            found.append((match.start(), "propose_beat_structure", {
                "action": "merge", "ids": [first, second], "keep_id": first,
                "split_at_text": None, "new_title": None, "rationale": "照作者的话合成一个节拍",
            }))
    for match in re.finditer(r"把节拍「([^」]+)」删掉", said):
        if match.group(1) in beats:
            found.append((match.start(), "propose_beat", {
                "action": "remove", "id": beats[match.group(1)], "chapter_id": None, "after_id": None, "title": None, "range_text": None,
                "color": None, "tail_following": None, "rationale": "照作者的话删掉这个节拍",
            }))
    # 采纳搬到后端第 2 批（新增 15 类）的 e2e：真书最多的四类新增（新建设定卡、新增节拍、新增计划节点、新增故事线）。
    for match in re.finditer(r"新建设定卡「([^」]+)」", said):
        found.append((match.start(), "propose_card", {
            "action": "add", "id": None, "at": None, "title": match.group(1), "card_type": "人物",
            "description": "巡夜司外勤档录，掌夜巡名册。", "exists_from": None, "exists_until": None,
            "rationale": "照作者的话新建设定卡",
        }))
    for match in re.finditer(r"在「([^」]+)」里新添节拍「([^」]+)」", said):
        if match.group(1) in chapters:
            found.append((match.start(), "propose_beat", {
                "action": "add", "id": None, "chapter_id": chapters[match.group(1)], "after_id": None,
                "title": match.group(2), "range_text": None, "color": None, "tail_following": False,
                "rationale": "照作者的话新添节拍",
            }))
    for match in re.finditer(r"在「([^」]+)」线上新添计划节点「([^」]+)」", said):
        if match.group(1) in lines:
            found.append((match.start(), "propose_plan_node", {
                "action": "add", "id": None, "line_id": lines[match.group(1)], "parent_id": None, "after_id": None,
                "title": match.group(2), "body": "雨夜查账，核对青绫纸出库单。",
                "rationale": "照作者的话新添计划节点",
            }))
    # 采纳搬到后端第 3 批（整格改字 20 类，单子 order-adopt-b3）的 e2e：真书最多的四类（章纲、卡片描述、计划节点几格、卷纲）。
    volumes = {str(volume.get("title", "")): str(volume["id"]) for volume in sample.get("volumes", [])}
    concepts = {str(card.get("title", "")): str(card["id"]) for card in sample.get("concepts", [])}
    nodes = {str(node.get("title", "")): str(node["id"]) for node in sample.get("nodes", [])}
    for match in re.finditer(r"把「([^」]+)」的章纲改成「([^」]+)」", said):
        if match.group(1) in chapters:
            found.append((match.start(), "propose_outline", {
                "scope": "chapter", "id": chapters[match.group(1)], "outline": match.group(2), "rationale": "照作者的话改章纲",
            }))
    for match in re.finditer(r"把「([^」]+)」的卷纲改成「([^」]+)」", said):
        if match.group(1) in volumes:
            found.append((match.start(), "propose_outline", {
                "scope": "volume", "id": volumes[match.group(1)], "outline": match.group(2), "rationale": "照作者的话改卷纲",
            }))
    for match in re.finditer(r"把设定卡「([^」]+)」的描述改成「([^」]+)」", said):
        if match.group(1) in concepts:
            found.append((match.start(), "propose_card", {
                "action": "set_description", "id": concepts[match.group(1)], "at": "origin", "description": match.group(2),
                "rationale": "照作者的话改描述",
            }))
    points = {str(node.get("title", "")): str(node["id"]) for node in sample.get("timeNodes", []) if node.get("kind") == "point"}
    for match in re.finditer(r"把设定卡「([^」]+)」的登场改到「([^」]+)」", said):
        if match.group(1) in concepts and match.group(2) in points:
            found.append((match.start(), "propose_card", {
                "action": "set_existence", "id": concepts[match.group(1)], "at": "origin", "exists_from": points[match.group(2)],
                "exists_until": "unchanged", "rationale": "照作者的话改登场",
            }))
    for match in re.finditer(r"把计划节点「([^」]+)」改名叫「([^」]+)」", said):
        if match.group(1) in nodes:
            found.append((match.start(), "propose_plan_node", {
                "action": "set_title", "id": nodes[match.group(1)], "title": match.group(2), "rationale": "照作者的话改计划节点标题",
            }))
    # 「让 AI 收尾这一章」（单子 WRAPUP）：右键那一项备好的那一句（`frontend/src/agent/wrapUp.ts` 的 `wrapUpSentence`）。照技能「本章收尾」那四样
    # 各提一条：章纲、设定卡在这一章那一刻的描述、该新建的卡、计划节点对应到这一章——wrap-up.spec.ts 逐条应用、逐条撤回。只认样书第 3 章「青绫纸」。
    for match in re.finditer(r"@(?:第\d+章 )?(\S+) 写完了，帮我收尾这一章", said):
        if match.group(1) != "青绫纸":
            continue
        at = match.start()
        found.append((at, "propose_outline", {
            "scope": "chapter", "id": chapters["青绫纸"], "outline": "雨夜收到青绫纸封的私信；南市起火，沈砚先报火班。",
            "rationale": "第 1 段「雨落到第三更才停」到末段「可火光已经亮了」：章纲空着，照正文回填。",
        }))
        found.append((at + 1, "propose_card", {
            "action": "set_description", "id": concepts["沈砚"], "at": "t3",
            "description": "巡夜司夜巡，认得北衙内库的青绫纸。",
            "rationale": "第 2 段「三年前他在北衙抄档时摸过同样的一批」：这一刻起认得青绫纸。",
        }))
        found.append((at + 2, "propose_card", {
            "action": "add", "id": None, "at": None, "title": "伍长", "card_type": "人物",
            "description": "巡夜司值夜的伍长，按旧例报火。", "exists_from": "t3", "exists_until": None,
            "rationale": "第 3 段「值夜的伍长把灯笼又举高了一寸」：有台词、推动报火，后面还用得着。",
        }))
        found.append((at + 3, "propose_text_ref", {
            "action": "add", "node_id": nodes["南市放火"], "ref_id": None, "from_chapter_id": chapters["青绫纸"], "from_beat_id": None,
            "to_chapter_id": chapters["青绫纸"], "to_beat_id": None, "time_point_id": None,
            "rationale": "第 3 段「南市方向有火光」：这一章写到了南市起火。",
        }))
    for match in re.finditer(r"新添故事线「([^」]+)」", said):
        found.append((match.start(), "propose_story_line", {
            "action": "add", "id": None, "title": match.group(1), "color": "#d9822b", "after_id": None,
            "rationale": "照作者的话新添故事线",
        }))
    return [(tool, args) for _, tool, args in sorted(found, key=lambda one: one[0])]


def _echo_model() -> Any:
    """Deterministic model for the empty-book browser e2e: every round answers with the author's own sentence.

    答话里再带一句「这一轮钉在哪」——读的是后端真拼给模型的那段开场（``_focus_line``），所以浏览器里看见
    「钉在整本书上」，说明前端发的焦点、后端拼的那一句、存下的那一轮是同一条链（2026-10-01：空书也能协作）。
    """
    from pydantic_ai.messages import ModelRequest, UserPromptPart
    from pydantic_ai.models.function import FunctionModel

    async def scripted_response(messages: Any, _agent_info: Any) -> AsyncIterator[Any]:
        requests = [message for message in messages if isinstance(message, ModelRequest)]
        latest = requests[-1] if requests else None
        prompts = [part for part in (latest.parts if latest is not None else []) if isinstance(part, UserPromptPart)]
        question = str(prompts[-1].content) if prompts else ""
        instructions = (latest.instructions or "") if latest is not None else ""
        where = (
            "这一轮钉在整本书上" if "当前焦点是整本书" in instructions
            else "这一轮钉在一章上" if "当前焦点是chapter" in instructions
            else "认不出这一轮钉在哪"
        )
        # 作者在「上下文」里点名直接带上的技能（作者 10-10）：正文真到了模型手上（这一轮那一段里的「【技能：名字】」），答话里报一句
        # 读到了哪几项。没点名时这一句不出现，别的 e2e 照旧逐字对得上。
        forced = re.findall(r"【技能：(.+?)】", instructions)
        read = f"（读到技能正文：{'、'.join(forced)}）" if forced else ""
        yield f"收到：{question}（{where}）{read}"

    return FunctionModel(stream_function=scripted_response)


def _echo_main(argv: Sequence[str]) -> None:
    import uvicorn

    parser = argparse.ArgumentParser(description="Serve a package with a deterministic echo e2e model")
    parser.add_argument("package", type=Path)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", default=8000, type=int)
    args = parser.parse_args(argv)
    previous_model = _agent.configured_model
    _agent.configured_model = lambda choice=None: _echo_model()
    try:
        uvicorn.run(_agent_app(str(args.package)), host=args.host, port=args.port)
    finally:
        _agent.configured_model = previous_model


def _revise_main(argv: Sequence[str]) -> None:
    import uvicorn

    parser = argparse.ArgumentParser(description="Serve a package with the deterministic revise e2e model")
    parser.add_argument("package", type=Path)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", default=8000, type=int)
    args = parser.parse_args(argv)
    previous_model = _agent.configured_model
    model = _revise_model()
    _agent.configured_model = lambda choice=None: model
    try:
        uvicorn.run(_agent_app(str(args.package)), host=args.host, port=args.port)
    finally:
        _agent.configured_model = previous_model


def _decide_main(argv: Sequence[str]) -> None:
    import uvicorn

    parser = argparse.ArgumentParser(description="Serve a package with the deterministic AI-decide e2e model")
    parser.add_argument("package", type=Path)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", default=8000, type=int)
    args = parser.parse_args(argv)
    previous_model = _agent.configured_model
    model = _decide_model()
    _agent.configured_model = lambda choice=None: model
    try:
        uvicorn.run(_agent_app(str(args.package)), host=args.host, port=args.port)
    finally:
        _agent.configured_model = previous_model


def _gated_main(argv: Sequence[str]) -> None:
    import uvicorn

    parser = argparse.ArgumentParser(description="Serve a package with a deterministic gated e2e model")
    parser.add_argument("package", type=Path)
    parser.add_argument("--gate-dir", required=True, type=Path)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", default=8000, type=int)
    args = parser.parse_args(argv)
    previous_model = _agent.configured_model
    _agent.configured_model = lambda choice=None: _gated_model(args.gate_dir)
    try:
        uvicorn.run(_agent_app(str(args.package)), host=args.host, port=args.port)
    finally:
        _agent.configured_model = previous_model


def _carousel_main(argv: Sequence[str]) -> None:
    import uvicorn

    parser = argparse.ArgumentParser(description="Serve a package with the deterministic live carousel e2e model")
    parser.add_argument("package", type=Path)
    parser.add_argument("--gate-dir", required=True, type=Path)
    parser.add_argument("--four", action="store_true", help="stream a fourth proposal (CAROUSEL_FOURTH) before the closing sentence")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", default=8000, type=int)
    args = parser.parse_args(argv)
    previous_model = _agent.configured_model
    _agent.configured_model = lambda choice=None: _carousel_model(args.gate_dir, four=args.four)
    try:
        uvicorn.run(_agent_app(str(args.package)), host=args.host, port=args.port)
    finally:
        _agent.configured_model = previous_model


def _slow_agent_writes(app: Any, delay: float) -> Any:
    """``PUT /settings/agent`` 先停 ``delay`` 秒再交给产品（模型切换 e2e，作者 2026-10-15）。

    作者的书和设置在外置盘上，写一次设置可能要好一会儿；选择器是先改屏幕、再排队写，那一会儿里发出去的这一轮，修之前读到的是上一个
    模型。浏览器那一路一条不拦（e2e 不许 ``page.route``）：请求原样到产品、原样写盘，只是晚一点。别的请求一概不碰。
    """
    import asyncio

    async def wrapped(scope: Any, receive: Any, send: Any) -> None:
        if scope.get("type") == "http" and scope.get("method") == "PUT" and scope.get("path") == "/settings/agent":
            await asyncio.sleep(delay)
        await app(scope, receive, send)

    return wrapped


def _slow_settings_main(argv: Sequence[str]) -> None:
    import uvicorn

    parser = argparse.ArgumentParser(description="Serve a package whose PUT /settings/agent lands late (model-switch e2e)")
    parser.add_argument("package", type=Path)
    parser.add_argument("--delay-ms", default=1500, type=int)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", default=8000, type=int)
    args = parser.parse_args(argv)
    uvicorn.run(_slow_agent_writes(_agent_app(str(args.package)), args.delay_ms / 1000), host=args.host, port=args.port)


def _organizer_main(argv: Sequence[str]) -> None:
    """产品原样的后端，只把索引器（`organizer.py`）看书的间隔和防抖调短（设置里的索引层 e2e，单子 order-fe-step1c-index-ui）。

    索引模型照旧走作者在设置里选的那一档（e2e 里是本机的假服务商，`frontend/e2e/lib/fakeChatProvider.ts`），这里不换模型、不拦请求；
    改的只有两个时长：每 10 秒看一次书、一章改完等 3 分钟没再动才重做——照原样跑，「改一章 → 过期 → 过一阵又变已索引」一条用例要等三分多钟。
    """
    import uvicorn

    from . import organizer as _organizer

    parser = argparse.ArgumentParser(description="Serve a package with a fast-polling organizer (index-layer e2e)")
    parser.add_argument("package", type=Path)
    parser.add_argument("--poll-seconds", default=0.5, type=float)
    parser.add_argument("--debounce-seconds", default=10.0, type=float)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", default=8000, type=int)
    args = parser.parse_args(argv)
    previous = (_organizer.POLL_SECONDS, _organizer.DEBOUNCE_SECONDS)
    _organizer.POLL_SECONDS = args.poll_seconds
    _organizer.DEBOUNCE_SECONDS = args.debounce_seconds
    try:
        uvicorn.run(_agent_app(str(args.package)), host=args.host, port=args.port)
    finally:
        _organizer.POLL_SECONDS, _organizer.DEBOUNCE_SECONDS = previous


def _stop_main(argv: Sequence[str]) -> None:
    import uvicorn

    parser = argparse.ArgumentParser(description="Serve a package with the deterministic stop-reply e2e model")
    parser.add_argument("package", type=Path)
    parser.add_argument("--gate-dir", required=True, type=Path)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", default=8000, type=int)
    args = parser.parse_args(argv)
    previous_model = _agent.configured_model
    # 建一次、每一轮用同一个：第几次请求的计数跨轮接着数（下一轮那一次是第 3 次）。收一个 `choice`：前端带着选的模型时照样能调。
    model = _stop_model(args.gate_dir)

    def stop_model(choice: Any = None) -> Any:
        return model

    _agent.configured_model = stop_model
    try:
        uvicorn.run(_agent_app(str(args.package)), host=args.host, port=args.port)
    finally:
        _agent.configured_model = previous_model


def _hold_after_first_chapter_remove(gate_dir: str | Path) -> None:
    """删章那一笔写进书以后停在闸上（单子 order-fe-auto-stop 的 e2e：全自动 / 聊天停在写书那一下）。

    后端照产品原样跑，模型照作者在设置里选的那一档（e2e 里是本机的假服务商）；只把采纳那一路删章那一类的写（``adopt.ADOPT_KINDS["chapter.remove"]``）包一层：
    第 1 次删章写完（书里已经没了那一章、还没记成已采纳）写 ``paused-1``、停在闸上等 ``release-1``，然后照常交回去；之后的照常。同后端
    ``tests/test_auto_stop.py`` 的 ``_hold_after_first_write``。写在线程里（``asyncio.to_thread``），闸也在线程里等。
    """
    import threading
    import time

    from . import adopt as _adopt

    root = Path(gate_dir)
    root.mkdir(parents=True, exist_ok=True)
    real = _adopt.ADOPT_KINDS["chapter.remove"]
    lock = threading.Lock()
    written = 0

    def write(package: str, apply: Mapping[str, Any]) -> dict[str, Any]:
        nonlocal written
        receipt = real.write(package, apply)
        with lock:
            written += 1
            first = written == 1
        if first:
            (root / "paused-1").write_text("waiting", encoding="utf-8")
            deadline = time.monotonic() + 120
            while not (root / "release-1").is_file() and time.monotonic() < deadline:
                time.sleep(0.05)
        return receipt

    _adopt.ADOPT_KINDS["chapter.remove"] = _adopt.AdoptKind(write, real.impact)


def _adopt_gate_main(argv: Sequence[str]) -> None:
    """产品原样的后端，删章那一笔写完第一条停在闸上（``_hold_after_first_chapter_remove``）。"""
    import uvicorn

    parser = argparse.ArgumentParser(description="Serve a package whose first adopted chapter removal pauses after writing (auto-stop e2e)")
    parser.add_argument("package", type=Path)
    parser.add_argument("--gate-dir", required=True, type=Path)
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", default=8000, type=int)
    args = parser.parse_args(argv)
    _hold_after_first_chapter_remove(args.gate_dir)
    uvicorn.run(_agent_app(str(args.package)), host=args.host, port=args.port)


def _legacy_main(argv: Sequence[str]) -> None:
    parser = argparse.ArgumentParser(description="Create a real change-set e2e fixture")
    parser.add_argument("package", type=Path)
    parser.add_argument("target", help='JSON target, e.g. {"kind":"concept","id":"k1"}')
    parser.add_argument("new_description")
    parser.add_argument("--rationale", default="e2e fixture")
    args = parser.parse_args(argv)
    result = create_change_set_fixture(
        args.package, target=json.loads(args.target),
        new_description=args.new_description, rationale=args.rationale,
    )
    print(json.dumps(result, ensure_ascii=False))


def _all_kinds_main(argv: Sequence[str]) -> None:
    parser = argparse.ArgumentParser(description="Create all writing-tool e2e fixtures")
    parser.add_argument("package", type=Path)
    parser.add_argument("--thread-id")
    parser.add_argument("--round-id")
    args = parser.parse_args(argv)
    result = create_all_kinds_fixture(
        args.package, thread_id=args.thread_id, round_id=args.round_id,
    )
    print(json.dumps(result, ensure_ascii=False))


def main() -> None:
    argv = sys.argv[1:]
    if argv and argv[0] == "all-kinds":
        _all_kinds_main(argv[1:])
    elif argv and argv[0] == "gated-server":
        _gated_main(argv[1:])
    elif argv and argv[0] == "echo-server":
        _echo_main(argv[1:])
    elif argv and argv[0] == "carousel-server":
        _carousel_main(argv[1:])
    elif argv and argv[0] == "revise-server":
        _revise_main(argv[1:])
    elif argv and argv[0] == "decide-server":
        _decide_main(argv[1:])
    elif argv and argv[0] == "slow-settings-server":
        _slow_settings_main(argv[1:])
    elif argv and argv[0] == "stop-server":
        _stop_main(argv[1:])
    elif argv and argv[0] == "adopt-gate-server":
        _adopt_gate_main(argv[1:])
    elif argv and argv[0] == "organizer-server":
        _organizer_main(argv[1:])
    else:
        # The original three-position CLI remains intentionally command-less.
        _legacy_main(argv)


if __name__ == "__main__":
    main()
