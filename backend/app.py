"""FastAPI application factory. Package path remains request/runtime state."""

from __future__ import annotations

import argparse
import asyncio
import gc
import logging
import os
import re
import sqlite3
from collections.abc import AsyncIterator, Mapping
from contextlib import asynccontextmanager, suppress
from email.utils import parsedate
from pathlib import Path
from typing import Annotated, Any, Literal, cast, get_args
from uuid import uuid4

from fastapi import Body, Depends, FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from pydantic import Field, model_validator
from starlette.concurrency import run_in_threadpool
from starlette.staticfiles import NotModifiedResponse

from . import auto_backup, autosave

# This module is the composition root. Modules that register aggregate loaders
# or cascade actions do so at import, so every one of them must be imported
# here — a module nobody imports would have its cleanup silently skipped during
# a cascade. `08-15` adds its card module to this list.
from . import cards as _cards  # noqa: F401  (imported for registrations)
from . import manuscript as _manuscript
from . import (
    writing_rules as _writing_rules,  # noqa: F401  # noqa: F401  (imported for its registrations)
)
from .app_requests import StrictRequest
from .card_categories import (
    CategoryConflictError,
    FieldValuesWouldDropError,
    create_category,
    delete_category,
    delete_impact,
    fields_impact,
    load_card_categories,
    reorder_categories,
    update_category,
)
from .cards import (
    CardConstraintError,
    CardKind,
    CardTimePointGoneError,
    card_existence_impact,
    concept_delete_impact,
    create_concept,
    create_relation,
    delete_card,
    delete_card_snapshot,
    set_card_existence,
    update_concept,
    update_relation,
    write_card_field_values,
    write_card_text,
)
from .change_set import (
    TOMBSTONE_APPLICATION_KINDS,
    BadPayload,
    ChangeApplicationError,
    ChangeStatus,
    PayloadNotEditable,
    ProposalNotPending,
    revert_status,
)
from .collab import (
    read_ai_mode,
    set_ai_mode,
)
from .data_migration import (
    app_version,
)
from .events import Broadcaster
from .events import parse_last_id as parse_last_event_id
from .events import stream as event_stream
from .history import (
    ITEM_SOURCES,
    MAX_ITEM_ID_LENGTH,
    MAX_ITEM_IDS,
    SERVER_LABEL_SOURCES,
    HistorySource,
    RequestableHistorySource,
    SummaryStatus,
    before_apply,
    before_auto,
    before_import,
    before_restore,
    before_revert,
    compare_entry,
    compare_versions,
    create_version,
    current_summary,
    delete_version,
    ensure_session_snapshot,
    get_chapter_history,
    list_chapter_history,
    list_history,
    rename_version,
    restore_impact,
    restore_version,
)
from .history_compare import HistoryField, HistoryKind
from .locks import toggle_lock
from .manuscript import (
    chapter_delete_impact,
    create_chapter,
    create_volume,
    delete_chapter,
    delete_volume,
    relocate_chapter,
    reorder_volumes,
    update_chapter,
    update_volume,
)
from .manuscript_structure import (
    merge_beats,
    merge_chapters,
    split_beat,
    split_chapter,
    split_into_next,
)
from .materials import (
    create_material,
    delete_material,
    reorder_materials,
    update_material,
    update_work_title,
)
from .mcp_server import install as install_mcp
from .notes import (
    create_note,
    create_note_folder,
    delete_note,
    delete_note_folder,
    move_note,
    move_note_folder,
    rename_note_folder,
    update_note,
)
from .organizer import OrganizerSupervisor
from .package_transfer import PendingModelSettings
from .page_key import PageKeyGate
from .plan import (
    create_plan_node,
    create_story_line,
    create_text_ref,
    delete_plan_node,
    delete_story_line,
    delete_text_ref,
    move_plan_node,
    reorder_plan_nodes,
    reorder_story_lines,
    reorder_text_refs,
    story_line_delete_impact,
    story_line_fields_impact,
    update_plan_node,
    update_story_line,
    update_text_ref,
)
from .plan_request_models import (
    BASE_DESCRIPTION,
    FieldDefBody,
    FieldValueBody,
    PlanNodeCreate,
    PlanNodeMove,
    PlanNodeOrder,
    PlanNodePatch,
    StoryLineCreate,
    StoryLineFieldsBody,
    StoryLineOrder,
    StoryLinePatch,
    TextRefCreate,
    TextRefOrder,
    TextRefPatch,
)
from .request_source import LoopbackOnly
from .response_models import (
    AdoptBatchUndoResponse,
    AdoptResponse,
    AiModeState,
    AppVersionResponse,
    BatchDeletionImpactResponse,
    BatchDeletionKind,
    BatchDeletionResponse,
    BatchDeletionRestoreResponse,
    BeatDeletionResponse,
    BeatStructureChange,
    BeatTextRange,
    CardCategories,
    CardCategoryCreated,
    CardCategoryDeleted,
    CardCategoryDeleteImpact,
    CardCategoryFieldsImpact,
    CardExistenceImpact,
    CardExistenceInvertedRefusal,
    CardTextTargetMissing,
    CascadeDeletionResponse,
    ChangeItemView,
    ChangeSetView,
    ChapterCascadeDeletionResponse,
    ChapterDeleteImpact,
    ChapterPairStructure,
    ChapterSplitIntoNextChange,
    ChapterStructure,
    ChapterStructureChange,
    ChapterStructureUndoResponse,
    ConceptDeleteImpact,
    ConceptDeletionResponse,
    DeleteImpact,
    LockToggleResponse,
    NoNextChapter,
    NoteFolderDeletionResponse,
    PlanDeletionResponse,
    RejectVersionsResponse,
    RelationDeletionResponse,
    ResponseModel,
    RestoreRemovedResponse,
    RestoreStructureResponse,
    RevisionResponse,
    StoryLineDeleteImpact,
    StoryLineFieldsImpact,
    StructureAlreadyModified,
    TextRefDeletionResponse,
    TimeNodeLocationImpact,
    TombstonedDeletionResponse,
    TombstonedRevisionResponse,
    TombstoneView,
    UndoResponse,
    UpdateSeenResponse,
    UpdateStatus,
    Work,
    WorkRevisionResponse,
)
from .routes import collab, errors, search_replace, settings, transfer
from .routes.common import (
    PackageGenerationConflict,
    PackageNotInWorksRootError,
    TitleBase,
    _base_of,
    package_selector,
)
from .settings import (
    clear_last_package,
    last_package_generation,
    user_settings,
    works_root,
)
from .storage import (
    CURRENT_SCHEMA_VERSION,
    NotFoundError,
    PackageError,
    PackageNotFoundError,
    load_work,
    package_names,
    package_schema_version,
    read_revision,
)
from .take_back import take_back_chapter
from .timeline import (
    CardExistenceInverted,
    create_time_node,
    delete_time_node,
    dissolve_folder,
    location_impact,
    regroup_folder,
    relocate_time_node,
    time_node_impact,
    update_time_node,
)
from .txt_import import (
    ManuscriptPreviewCache,
)
from .writing_rules import create_writing_rule, delete_writing_rule, update_writing_rule


class TextBase(StrictRequest):
    text: str


class OutlineBody(StrictRequest):
    """`PUT /chapters/{id}/outline`、`PUT /volumes/{id}/outline`：整格换掉章纲 / 卷纲。"""

    text: str
    base: TextBase | None = Field(default=None, description=BASE_DESCRIPTION)


class ChapterSplitBody(StrictRequest):
    """拆分内容独立成章。`offset` 只能落在两段之间（前一个字是换行），否则 422 `not_paragraph_start`。拆在一个节拍中间：带了 `newBeatId`
    就把那一拍拆成两段（上半留原名，下半「{原名}（续）」用这个 id、跟着去新章）；没带 422 `beat_crosses_offset`（AI 提议拆章那一路不带）。"""

    newChapterId: str
    offset: int
    newTitle: str
    newBeatId: str | None = None


class ChapterSplitIntoNextBody(StrictRequest):
    """拆分内容并入下一章（作者 11-12 拆章重做）：`offset` 之后的正文挪到全书顺序的下一章开头。`offset`、`newBeatId` 的规矩同
    `ChapterSplitBody`。"""

    offset: int
    newBeatId: str | None = None


class ChapterMergeBody(StrictRequest):
    chapterIds: list[str]
    keepChapterId: str


class ChapterStructureUndoBody(StrictRequest):
    """`POST /chapters/structure-undo`（EXP-BATCH10 单 29）：撤回作者自己拆 / 合的那一下。`before` / `after` 原样带拆 / 合那一下回包
    （`ChapterStructureChange`）里的两格。"""

    kind: Literal["chapterSplit", "chapterMerge"]
    before: ChapterStructure
    after: ChapterStructure


class ChapterSplitIntoNextUndoBody(StrictRequest):
    """撤销一下「拆分内容并入下一章」：`before` / `after` 原样带那一下回包（`ChapterSplitIntoNextChange`）里的两格。"""

    kind: Literal["chapterSplitIntoNext"]
    before: ChapterPairStructure
    after: ChapterPairStructure


class BeatSplitBody(StrictRequest):
    newBeatId: str
    offset: int
    newTitle: str


class BeatMergeBody(StrictRequest):
    beatIds: list[str]
    keepBeatId: str


class ChapterCreate(StrictRequest):
    id: str
    volumeId: str | None = None
    position: int = Field(ge=0)
    title: str
    text: str | None = None
    outline: str | None = None


class VolumeCreate(StrictRequest):
    id: str
    position: int = Field(ge=0)
    title: str


class VolumePatch(StrictRequest):
    title: str
    base: TitleBase | None = Field(default=None, description=BASE_DESCRIPTION)


class VolumeOrder(StrictRequest):
    volumeIds: list[str]


class ChapterPatch(StrictRequest):
    title: str | None = None
    base: TitleBase | None = Field(default=None, description=BASE_DESCRIPTION)


class BeatBody(StrictRequest):
    id: str
    position: int
    title: str
    range: dict[str, int] | None = None
    color: str = "#64748b"
    tailFollowing: bool = False


class BeatBase(StrictRequest):
    """节拍改之前的名字 / 颜色 / 末尾跟着；范围不收底稿（整组那几笔归第 5 批）。"""

    title: str | None = None
    color: str | None = None
    tailFollowing: bool | None = None


class BeatPatch(StrictRequest):
    title: str | None = None
    range: dict[str, int] | None = None
    color: str | None = None
    tailFollowing: bool | None = None
    base: BeatBase | None = Field(default=None, description=BASE_DESCRIPTION)


class BeatOrder(StrictRequest):
    beatIds: list[str]


class BeatRangeUpdate(StrictRequest):
    beatId: str
    range: dict[str, int] | None = None


class BeatRanges(StrictRequest):
    ranges: list[BeatRangeUpdate]


class ChapterTextBody(StrictRequest):
    """`PUT /chapters/{chapter_id}/text`：存一章正文；`beatRanges` 可选（BEATUNDO，order-be-text-with-ranges）。"""

    text: str
    beatRanges: list[BeatRangeUpdate] | None = Field(
        default=None,
        description="这一章全部节拍按新正文的范围（每一项同 PUT /chapters/{chapter_id}/beat-ranges 的 ranges 那一项）。带了就和正文在同一个写事务里"
                    "写完；按新正文核，越界、重叠、不是恰好这一章的那几个节拍 → 422 invalid_beat_ranges，正文、范围都不动。不带只写正文（照旧）。",
    )
    base: TextBase | None = Field(default=None, description=BASE_DESCRIPTION + "范围不进底稿。")


class TimeNodeCreate(StrictRequest):
    id: str
    parentId: str | None = None
    position: int = Field(ge=0)
    kind: str
    title: str
    description: str = ""


class TimeNodeBase(StrictRequest):
    title: str | None = None
    description: str | None = None


class TimeNodePatch(StrictRequest):
    title: str | None = None
    description: str | None = None
    base: TimeNodeBase | None = Field(default=None, description=BASE_DESCRIPTION)


class ChapterLocation(StrictRequest):
    volumeId: str | None
    orderedSiblingIds: list[str]


class TimeNodeLocation(StrictRequest):
    parentId: str | None
    orderedSiblingIds: list[str]
    # 作者确认过、挪了以后在场区间会颠倒的那几张卡的 id（EXP-BATCH3 单 10 · T6，`GET …/location-impact` / 409 点名的那几张）：会颠倒的没被它
    # 全盖住就 409、书不动。不带 = 一张都没确认（老前端、AI / 替身替作者按的那只手一律不带）。
    confirmInverted: list[str] | None = None


class TimeNodeRegroup(StrictRequest):
    """把解散的分组放回去（H 单，撤回 AI 提议的「解散分组」，`timeline.regroup_folder`）：分组原来在哪一层（`parentId`，null = 最上层）、
    第几个（`position`）、名字、说明，原来里面按先后的那几个（`childIds`）。前端照采纳记录 `timeFolderDissolve` 那几格原样发。"""

    parentId: str | None
    position: int = Field(ge=0)
    title: str
    description: str
    childIds: list[str] = Field(min_length=1)


class WritingRuleCreate(StrictRequest):
    """建一条写作守则。~~启用、时间都由后端记~~：撤回 AI 提议的「删守则」要一样不少地放回（F 单，作者 10-15）——同启用、同建的时间、
    同最后改的时间（守则按建的时间排，记成现在它就跑到最后去了）。所以多三格可选的 `enabled` / `createdAt` / `updatedAt`，**只有撤回
    删守则时前端带**（照 `NoteCreate`）；不给照旧是启用、现在。"""

    text: str
    id: str | None = None
    sourceChangeItemId: str | None = None
    enabled: bool | None = None
    createdAt: str | None = None
    updatedAt: str | None = None
    # 适用范围（作者 10-21 使用意见第 8 条，`rule_scopes`）：text / outline / plan / setting 多选，不给 / 空 = 全部。
    scope: list[str] | None = None

class WritingRuleBase(StrictRequest):
    text: str | None = None
    enabled: bool | None = None
    scope: list[str] | None = None


class WritingRulePatch(StrictRequest):
    """改守则的正文 / 启用。`updatedAt`（F 单）：**只有撤回 AI 提议的「改守则一格」时前端带**，连最后修改时间一起写回去（照 `NotePatch`）；
    不给照旧是现在。"""

    text: str | None = None
    enabled: bool | None = None
    updatedAt: str | None = None
    # 改适用范围：整份替换，空 = 全部（`rule_scopes`）。
    scope: list[str] | None = None
    base: WritingRuleBase | None = Field(default=None, description=BASE_DESCRIPTION + "`updatedAt` 不收底稿。")


class AiModeBody(StrictRequest):
    """换档（作者 10-26，单子 order-be-ai-modes）：readonly / review / continuous。全自动模式不存（它是「跑一次」），不收。"""

    mode: Literal["readonly", "review", "continuous"]


class LockToggle(StrictRequest):
    """点一下锁（作者 10-21「锁定」）：锁的哪一种、哪一个；卡的某一版另带 versionKey（时间点 id，最初那一版写 origin）。规矩见 `locks.toggled_locks`。"""

    kind: Literal["volume", "chapter", "beat", "story_line", "plan_node", "time_point", "card", "card_version", "material"]
    id: str = Field(min_length=1)
    versionKey: str | None = None


class MaterialCreate(StrictRequest):
    id: str
    position: int = Field(ge=0)
    title: str
    useWhen: str = ""
    body: str = ""


class MaterialBase(StrictRequest):
    title: str | None = None
    useWhen: str | None = None
    body: str | None = None


class MaterialPatch(StrictRequest):
    title: str | None = None
    useWhen: str | None = None
    body: str | None = None
    base: MaterialBase | None = Field(default=None, description=BASE_DESCRIPTION)


class MaterialOrder(StrictRequest):
    materialIds: list[str]


class NoteCreate(StrictRequest):
    """笔记：只有 id 和正文（照 `MaterialCreate`）。没有标题（正文第一行就是）、没有位置（按最后修改时间排）、时间由后端记。

    可以直接建在某个文件夹里（`folderId`；不给 = 最外层）。

    ~~时间不能从请求里写~~：撤回 AI 提议的「删笔记」要一样不少地放回（G 单，作者 10-15），连建的时间、最后改的时间——列表按最后修改
    时间排，记成现在它就跳到最前面。所以多两格可选的 `createdAt` / `updatedAt`，**只有撤回删笔记时前端带**；不给照旧是现在。
    """

    id: str
    body: str = ""
    folderId: str | None = None
    createdAt: str | None = None
    updatedAt: str | None = None


class NoteBase(StrictRequest):
    body: str


class NotePatch(StrictRequest):
    """改笔记正文。`updatedAt`（G 单）：**只有撤回 AI 提议的「改正文」时前端带**，连最后修改时间一起写回去——笔记按它排，记成现在它就
    跳到最前面，不是原样。不给照旧是现在。"""

    body: str | None = None
    updatedAt: str | None = None
    base: NoteBase | None = Field(default=None, description=BASE_DESCRIPTION + "`updatedAt` 不收底稿。")


class NoteLocation(StrictRequest):
    """挪一张笔记：放进哪个文件夹。**必填**，`null` 就是挪回最外层（不给和给 `null` 不是一回事，同 `ChapterLocation`）。"""

    folderId: str | None


class NoteFolderCreate(StrictRequest):
    """笔记文件夹：id（前端铸的 ULID）、名字、放在哪个文件夹底下（不给 = 最外层）。没有位置：同一层按名字排。"""

    id: str
    title: str
    parentId: str | None = None


class NoteFolderPatch(StrictRequest):
    """改文件夹只改名字；挪它走 `PUT /note-folders/{id}/location`。"""

    title: str | None = None
    base: TitleBase | None = Field(default=None, description=BASE_DESCRIPTION)


class NoteFolderLocation(StrictRequest):
    """挪一个文件夹：挂到哪个文件夹底下。必填，`null` 就是挪回最外层。"""

    parentId: str | None


class WorkPatch(StrictRequest):
    # The sole editable work field is intentionally required; an empty body
    # should be rejected rather than bumping the revision for no change.
    title: str
    base: TitleBase | None = Field(default=None, description=BASE_DESCRIPTION)


# 一格字段值（C2）：任意值是字符串，单选是选项 id 或 null，多选是选项 id 的数组。按卡的分类的字段表校验（`field_templates`）。


class ConceptCreate(StrictRequest):
    id: str
    title: str
    # 分类名；空串 = 未分类（作者 10-06 定的第 4 条）。清单里没有的名字后端自动加进清单。
    type: str
    description: str = ""
    # 最初那一份字段值（字段 id → 值），按 `type` 那个分类的字段表校验；不带 = 一格都没填。
    fieldValues: dict[str, FieldValueBody] | None = None


class ConceptBase(StrictRequest):
    title: str | None = None
    type: str | None = None
    aliases: list[str] | None = None


class ConceptPatch(StrictRequest):
    title: str | None = None
    type: str | None = None
    aliases: list[str] | None = None
    base: ConceptBase | None = Field(default=None, description=BASE_DESCRIPTION)


class RelationCreate(StrictRequest):
    id: str
    aId: str
    bId: str
    # 分类（卡上的小标签，可空）和值（关系线上的字，可空）分开两格（作者 10-06）。
    type: str
    value: str = ""
    directed: bool = False
    description: str = ""
    fieldValues: dict[str, FieldValueBody] | None = None


class RelationBase(StrictRequest):
    aId: str | None = None
    bId: str | None = None
    type: str | None = None
    value: str | None = None
    directed: bool | None = None
    aliases: list[str] | None = None


class RelationPatch(StrictRequest):
    aId: str | None = None
    bId: str | None = None
    type: str | None = None
    value: str | None = None
    directed: bool | None = None
    aliases: list[str] | None = None
    base: RelationBase | None = Field(default=None, description=BASE_DESCRIPTION)


class CardCategoryCreate(StrictRequest):
    kind: Literal["concept", "relation"]
    name: str
    template: str = ""
    description: str | None = None
    fields: list[FieldDefBody] | None = None
    # 照这个 id 建（AI 提议新建分类、撤回删分类时用，作者 10-14 分类工具）；不给后端铸。
    id: str | None = None


class CardCategoryBase(StrictRequest):
    name: str | None = None
    template: str | None = None
    description: str | None = None


class CardCategoryPatch(StrictRequest):
    name: str | None = None
    template: str | None = None
    description: str | None = None
    # 整份换。删掉的字段 / 选项在卡上有值时要带 `dropValues: true`（作者在确认框里点了），不然 409。
    fields: list[FieldDefBody] | None = None
    dropValues: bool | None = None
    base: CardCategoryBase | None = Field(default=None, description=BASE_DESCRIPTION + "字段表不收底稿。")


class CardCategoryFieldsBody(StrictRequest):
    fields: list[FieldDefBody]


class CardFieldValuesBase(StrictRequest):
    values: dict[str, FieldValueBody] = Field(default_factory=dict)
    unset: list[str] = Field(default_factory=list)


class CardFieldValuesBody(StrictRequest):
    """从某一刻起改卡上的几格（C2）：`timePointId` 空 = 最初那一份；`unset` 撤掉那一刻自己的几格（回到接着用前面的值）。"""

    timePointId: str | None = None
    values: dict[str, FieldValueBody]
    unset: list[str] | None = None
    base: CardFieldValuesBase | None = Field(
        default=None,
        description=BASE_DESCRIPTION + "`values` 是那一刻原来有自己那一格的（值可以是空的），`unset` 是那一刻原来没有自己那一格的。",
    )


class CardCategoryOrder(StrictRequest):
    kind: Literal["concept", "relation"]
    ids: list[str]


class CardTextBase(StrictRequest):
    # 写某一刻那一版时 null = 那一刻原来没有自己那一版（和存了一份空的分开）。
    text: str | None


class CardTextBody(StrictRequest):
    timePointId: str | None = None
    text: str
    base: CardTextBase | None = Field(default=None, description=BASE_DESCRIPTION)


class CardExistenceBase(StrictRequest):
    existsFrom: str | None = None
    existsUntil: str | None = None


class CardExistencePatch(StrictRequest):
    existsFrom: str | None = None
    existsUntil: str | None = None
    base: CardExistenceBase | None = Field(default=None, description=BASE_DESCRIPTION)


class HistoryCreate(StrictRequest):
    label: str | None = Field(default=None, min_length=1)
    # 「删除文件夹「X」前」那一种（`before-delete`）不在这里：只有删的那条路自己打，前端造不出来。
    source: RequestableHistorySource = "manual"
    # 应用 / 撤回之前那一份：这一次动的是哪几条提议（只收 id，名字由后端去协作记录里查、自己拼，`history_labels`）。别的来源带了 422。
    itemIds: (
        Annotated[list[Annotated[str, Field(min_length=1, max_length=MAX_ITEM_ID_LENGTH)]], Field(max_length=MAX_ITEM_IDS)]
        | None
    ) = None

    @model_validator(mode="after")
    def validate_label_source(self) -> HistoryCreate:
        if self.source not in SERVER_LABEL_SOURCES and self.label is None:
            raise ValueError("manual and session history snapshots require a non-empty label")
        if self.source in SERVER_LABEL_SOURCES and self.label is not None:
            # These labels have one source of truth in history.py; accepting a client label
            # would create a second wording source that can silently diverge.
            raise ValueError("automatic history snapshot labels are server-owned")
        if self.source not in ITEM_SOURCES and self.itemIds is not None:
            raise ValueError("only before-apply and before-revert points take itemIds")
        return self


# 读回来的那一份是哪一种：放宽成字符串（CONTROL 11-12 退回旧版本不坏）。~~`HistorySource` 那几种~~——更新的版本可能往索引里写进这一版
# 不认识的种类，退回这一版时照样列出来（`history._needs_rebuild` 不迁移、`_cleanup` 不删），前端认不出的兜底一个名字。
# 这一版自己写下的只有 `HistorySource` 那几种；`POST /history` 收哪几种见 `HistoryCreate`。
StoredHistorySource = Annotated[
    str,
    Field(description=" / ".join(get_args(HistorySource)) + "；更新的版本写下的别的种类也照样列出来。"),
]


class HistoryVersion(ResponseModel):
    id: str
    created_at: str
    label: str
    package_title: str
    source: StoredHistorySource


class HistoryKindCount(ResponseModel):
    """一类里新增 / 删掉 / 改了各几条。"""

    kind: HistoryKind
    added: int
    deleted: int
    changed: int


class HistorySummary(ResponseModel):
    """一份相比 `baseId` 那一份改了什么（`GET /history` 每一行、「当前」那一行）。

    `status`：`ok` 比出来了；`first` 下面没有更早的了（`baseId` 为空）；`base-missing` 下面那一份（`baseId`）的文件没了 / 读不了；
    `missing` 这一份自己的文件没了 / 读不了。后三种 `counts` 为空、字数为 0。`counts` 只列有变化的那几类，先后同清单；
    `plus` / `minus` 是正文（`chapter` 那一类）逐字对照里加的、删的字数合计；`chapterIds` 是 `chapter` 那一类的每一条（「本章」筛选用）。
    """

    status: SummaryStatus
    base_id: str | None
    counts: list[HistoryKindCount]
    plus: int
    minus: int
    chapter_ids: list[str]


class HistoryListEntry(HistoryVersion):
    summary: HistorySummary


# —— 历史面板那一条时间线（单 31 第一步，CONTROL 11-10 改：「最近删除」并进时间线、不过期；合同 contracts/history-timeline.json） ——

class TimelineSnapshot(ResponseModel):
    """时间线上的一份存档（同 `GET /history` 的一行）。"""

    type: Literal["snapshot"]
    at: str
    version: HistoryListEntry


class TimelineCarried(ResponseModel):
    """那一次删除连带删掉的一类：几样、叫什么（最多列几个名字）。"""

    kind: str
    count: int
    names: list[str]


class TimelineProposal(ResponseModel):
    """AI 提议、作者采纳的那一次删除：提议卡（拿回走卡上的「撤回」）、哪一条对话（点开协作对话管理里那一条）。"""

    item_id: str
    thread_id: str | None
    thread_title: str | None


class TimelineDependency(ResponseModel):
    """拿回这一条之前得先拿回的另一块墓碑（依赖也被删了，CONTROL 11-11 补）：作者勾上、先拿回它。"""

    tombstone_id: str
    kind: str
    title: str
    restorable: bool


class TimelineDeletion(ResponseModel):
    """时间线上的一次删除（一块墓碑）。`restorable` / `why`：现在拿不拿得回、拿不回的一句人话；`restored_at`：已经拿回过。"""

    type: Literal["deletion"]
    at: str
    tombstone_id: str
    kind: str
    title: str
    carried: list[TimelineCarried]
    by: Literal["author", "proposal"]
    proposal: TimelineProposal | None
    restorable: bool
    why: str | None
    restored_at: str | None
    depends_on: list[TimelineDependency]
    batch_id: str | None = Field(
        default=None,
        description="一批删除合成的那一条（`kind` 是 `batch`）：批号，「拿回」走 `POST /deletions/{batchId}/restore`；单个删除是 null。",
    )
    deleted: list[TimelineCarried] | None = Field(
        default=None,
        description="一批删除合成的那一条（`kind` 是 `batch`）：这一批自己删的每一类（几样、头几个名字），先后同 `title`；`carried` 只放连带删掉的。"
        "单个删除是 null（删的就是 `title` 那一样）。",
    )


class HistoryTimeline(ResponseModel):
    """按 (时刻, 条目类型, id) 倒排（新的在前；同一毫秒的几条先后固定，EXP-BATCH45 第 2 条）。`next_before`：还有更早的，下一页带
    `before=<它>`（不透明的字串，原样带回）；没有了是空。"""

    entries: list[Annotated[TimelineSnapshot | TimelineDeletion, Field(discriminator="type")]]
    next_before: str | None


class HistoryCurrent(ResponseModel):
    """「当前」：现在的书相比最近一份（`latestId`）。一份都没存过时 `latestId` 为空、摘要 `first`。"""

    latest_id: str | None
    identical: bool
    summary: HistorySummary


class HistoryChange(ResponseModel):
    """清单里的一条。`fields` 是改了的那几格（`changed` 才有；`location` = 位置：换了卷 / 文件夹 / 父节点 / 章；
    `order` = 同一组里的先后被挪过）。`plus` / `minus` 只有正文（`chapter`）有：逐字对照里加的、删的字数，新增整章 = 全文字数。
    `number` 只有 `chapter` / `chapterOutline` 有：这一章在它那一边的书里是第几章。"""

    kind: HistoryKind
    id: str
    name: str
    number: int | None
    change: Literal["added", "deleted", "changed"]
    fields: list[HistoryField]
    plus: int | None
    minus: int | None


class HistoryComparison(ResponseModel):
    """`from` → `to` 的逐条清单。**方向：`added` 是 `to` 有、`from` 没有的；`deleted` 反过来。**"""

    from_: str
    to: str
    changes: list[HistoryChange]
    counts: list[HistoryKindCount]
    plus: int
    minus: int
    chapter_ids: list[str]


class HistoryDiffPart(ResponseModel):
    """和前端 `diff.ts` 的 `DiffPart` 同形。"""

    text: str
    kind: Literal["same", "added", "removed"]


class HistorySpanEnd(ResponseModel):
    chapter_id: str | None
    chapter_name: str | None
    chapter_number: int | None
    beat_id: str | None
    beat_name: str | None


class HistorySpan(ResponseModel):
    """计划节点的一条正文引用：从哪一章（哪一拍）到哪一章（哪一拍），名字按它那一边的书翻好。"""

    from_: HistorySpanEnd
    to: HistorySpanEnd
    time_point_id: str | None
    time_point_name: str | None


class HistoryFieldValue(ResponseModel):
    """一格在一边的值。按格子的种类只填一两样，其余为空：

    - 文字格（名字、正文、纲、描述、颜色、分类、关系线上的字……）：`text`；
    - 指着别处的（`location`、`timePointId`、`existsFrom` / `existsUntil`、`aId` / `bId`）：`ref` 是 id，`text` 是它的名字；
    - 是 / 否（`enabled`、`directed`）：`flag`；别名（`aliases`）：`items`；
    - `order`：`number`，同一组里第几个（从 1 数）；
    - 节拍的 `range`：`range`（UTF-16 偏移，同存的），`text` 是它圈住的那一段正文；
    - `textRefs`：`spans`。
    """

    text: str | None
    ref: str | None
    flag: bool | None
    items: list[str] | None
    number: int | None
    range: BeatTextRange | None
    spans: list[HistorySpan] | None


class HistoryFieldDetail(ResponseModel):
    """一格的前后。`before` / `after` 为空 = 这一边没有这一条。`long` 的格子另给逐字对照和它加、删的字数（同一个函数出的）。
    设定卡 / 关系卡随时间点变的描述一个时间点一格（`field` 是 `snapshots`，`timePointId` / `timePointName` 说是哪个时间点）。"""

    field: HistoryField
    time_point_id: str | None
    time_point_name: str | None
    changed: bool
    long: bool
    before: HistoryFieldValue | None
    after: HistoryFieldValue | None
    diff: list[HistoryDiffPart] | None
    plus: int | None
    minus: int | None


class HistoryChangeDetail(ResponseModel):
    """一条在 `from` / `to` 两边的内容（方向同 `HistoryComparison`）。`change` 多一种 `unchanged`：这一条两边一样。"""

    from_: str
    to: str
    kind: HistoryKind
    id: str
    name: str
    number: int | None
    change: Literal["added", "deleted", "changed", "unchanged"]
    fields: list[HistoryFieldDetail]


class HistoryRename(StrictRequest):
    label: str = Field(min_length=1)


class HistoryDeletion(ResponseModel):
    deleted: str


class HistoryRestoreImpact(ResponseModel):
    package_title: str
    created_at: str
    integrity_ok: bool


class ChapterHistoryEntry(ResponseModel):
    version_id: str
    created_at: str
    label: str
    source: StoredHistorySource
    presence: Literal["present", "absent"]
    title: str | None
    length: int | None
    readable: bool


class ChapterHistoryDetail(ChapterHistoryEntry):
    text: str | None


class HistoryRestoreResponse(ResponseModel):
    revision: int
    before_restore_id: str
    package_title: str


class ChapterTakeBackResponse(ResponseModel):
    """「只拿回这一章」（`take_back.take_back_chapter`）：正文和节拍一趟写回那一份的样子。"""

    revision: int
    before_restore_id: str = Field(description="拿回之前先存的那一份「还原前」的 id（同整本还原）。")
    unplaced_beat_ids: list[str] = Field(
        description="这一次变成没落位的节拍（拿回之前在正文里有范围、之后没有了）：那一份之后才建、圈的字在那一份里没有了或者那几段那时归别的节拍。按节拍的先后。"
    )


# —— 单 31 第二步（order-be-history-tm ② ③，合同 contracts/history-item.json）：比对里每一条都能「只拿回这一样」、按样东西查 ——


class HistoryItemRef(StrictRequest):
    kind: HistoryKind
    id: str = Field(min_length=1)


class HistoryTakeBackRequest(StrictRequest):
    """「只拿回这一样」：那一份里的 `kind` / `id` 那一条。`also`：作者在预览里勾上的牵连（`needs` 里的几条），一起拿回。"""

    kind: HistoryKind
    id: str = Field(min_length=1)
    also: list[HistoryItemRef] | None = None


class HistoryItemKey(ResponseModel):
    kind: HistoryKind
    id: str


class HistoryTakeBackNeed(ResponseModel):
    """拿回这一样之前得先有的另一样（现在书里没有了）：关系卡的一头、章在的那一卷、卡某一刻的那个时间点、时间点在的文件夹……
    `why` 是为什么要它（一句人话）；`available` 为假 = 那一份里也没有它，这一次拿不回。牵连的牵连也列在这里（摊平，不重复）。"""

    kind: HistoryKind
    id: str
    name: str
    why: str
    available: bool


class HistoryTakeBackPreview(ResponseModel):
    """`GET /history/{version_id}/take-back`：只拿回这一样会怎样，不写。

    `action`：`replace` 现在还在、换回那一份里的样子；`putBack` 现在没了、放回原来的位置；`none` 没什么可拿回（和现在一样，或者那一份里
    还没有它）。`detail` 是会变的那几格（同 `GET /history/compare/entry?from=current&to=<version_id>`：`before` 是现在、`after` 是那一份）。
    `canTakeBack` 为假时 `why` 是一句人话。"""

    version_id: str
    kind: HistoryKind
    id: str
    name: str
    action: Literal["replace", "putBack", "none"]
    detail: HistoryChangeDetail
    needs: list[HistoryTakeBackNeed]
    can_take_back: bool
    why: str | None


class HistoryTakeBackResponse(ResponseModel):
    """`POST /history/{version_id}/take-back`：拿回了。先存的那一份「还原前」从历史里能退回去。"""

    revision: int
    before_restore_id: str = Field(description="拿回之前先存的那一份「还原前」的 id（同「只拿回这一章」、整本还原）。")
    restored: list[HistoryItemKey] = Field(description="这一次拿回的每一样：这一条在前，勾上的牵连在后。")
    unplaced_beat_ids: list[str] = Field(description="这一次变成没落位的节拍（拿回章、节拍时才可能有，规矩同「只拿回这一章」）。")


class HistoryItemChange(ResponseModel):
    """这一样在一份里相比更早那一份：`added` 那一份里才有 / `deleted` 那一份里没了 / `changed` 改了 `fields` 那几格 / `unchanged`；
    最早那一份、或者两边有一边读不了，为空。`plus` / `minus` 只有正文（`chapter`）有。"""

    change: Literal["added", "deleted", "changed", "unchanged"] | None
    fields: list[HistoryField]
    plus: int | None
    minus: int | None


class HistoryItemVersion(HistoryItemChange):
    """这一样在一份存档里的样子（同 `GET /history` 那一行的几格，加这一样在不在、叫什么、相比列表里紧挨在下面那一份怎么了）。"""

    version_id: str
    created_at: str
    label: str
    source: StoredHistorySource
    readable: bool
    presence: Literal["present", "absent"] | None = Field(description="读不了为空。")
    name: str | None = Field(description="这一份里它叫什么；那一份里没有它、或者读不了，为空。")


class HistoryItemCurrent(HistoryItemChange):
    """「现在」那一行：现在的书里它在不在、叫什么，相比最近一份怎么了。"""

    presence: Literal["present", "absent"]
    name: str | None


class HistoryItemHistory(ResponseModel):
    """`GET /history/item`：这一样（章、卡、时间点……比对那 15 类）在各份存档里的样子，新的在前。拿回某一版走
    `POST /history/{versionId}/take-back`，先看会怎样走 `GET` 同一条。"""

    kind: HistoryKind
    id: str
    name: str = Field(description="现在的名字；现在没了，取最近一份里有它的那一份里的名字。")
    current: HistoryItemCurrent
    versions: list[HistoryItemVersion]


class UndoCheck(ResponseModel):
    """这一条现在撤不撤得回（`GET /change-items/{id}/undo-check`，只问不写）。`canUndo`：true 撤得回；false 撤不回——`code` / `why` 同真点「撤回」时回的
    那一句，`reasons` 是哪几样变了、`plain` 是它们说成的一句人话（`tombstone.plain_reasons`）；`null` 是这一类不归后端撤回（`not_on_backend`），
    照卡上原来那一路。"""

    can_undo: bool | None
    code: str | None
    why: str | None
    reasons: list[str]
    plain: str | None
    batch_id: str | None = Field(default=None, description="这一条是哪一趟一起采纳的（「撤回这一批」认它，单子 order-batch-delete-be）；不在哪一批是 null。")
    batch_size: int = Field(default=0, description="那一批一共几条；不在哪一批是 0。")


class ChangeStatusBody(StrictRequest):
    status: ChangeStatus
    application: dict[str, Any] | None = None
    outcomeNote: str | None = None


class ChangePayloadBody(StrictRequest):
    payload: dict[str, Any]


class AdoptSeen(StrictRequest):
    """作者按下「应用」那一刻卡上是哪一种（设计 2.2）：后端照它重判，取代前端的 `applyNow`。

    后端此刻判成 `ready` 照写；`drifted` 只在这里也是 `drifted` 时写（作者对着「原文已变」按的「覆盖应用」），这里是 `ready` 就不写、回 `stale`；
    `ambiguous` 只在这里也是 `ambiguous`、带着作者指的第几处、而且那一章正文的指纹没变时，照那一处写。"""
    outcome: Literal["ready", "drifted", "ambiguous"]
    occurrence: int | None = Field(default=None, ge=0, strict=True, description="ambiguous：作者指的是同一章里第几处（从 0 数，按在正文里的先后）。")
    textHash: str | None = Field(default=None, max_length=128, description="ambiguous：按下那一刻那一章正文的 sha256（UTF-8，十六进制小写）。")
    confirmInverted: list[str] | None = Field(
        default=None, max_length=500,
        description="挪时间点（第 5 批）：作者确认过、挪了以后在场区间会颠倒的那几张卡的 id（前端先问 location-impact、弹框）。照这一刻的书会颠倒的没被它全盖住就不写、回 stale。",
    )
    dropValues: bool | None = Field(
        default=None, strict=True,
        description="换故事线节点模板 / 分类字段表（第 5 批）：作者认了清掉填过的值（前端先问 fields-impact、弹框）。照这一刻的书会清值而这里不是 true 就不写、回 stale。",
    )


class AdoptBody(StrictRequest):
    """卡上「应用」那一路（`POST /change-items/adopt`）。前端逐条调，`batch` 给这一趟剩下的那几条（只拿来给「应用变更前」那个点起名字）。"""
    itemIds: list[str] = Field(min_length=1, max_length=50, description="按先后逐条采纳；一条不成就停，前面写成的不回滚。")
    seen: dict[str, AdoptSeen] | None = Field(default=None, description="按条目 id：按下那一刻卡上是哪一种。没给的那一条当 ready 看（最严的那一档）。")
    batch: list[str] | None = Field(default=None, max_length=200, description="这一趟要应用的那几条（从这一条起还没走的）；不给就是 itemIds。")
    batchId: str | None = Field(
        default=None, min_length=1, max_length=64,
        description="这一趟一起采纳的批号（单子 order-batch-delete-be）：「全部应用」逐条调时每一次带同一个，「撤回这一批」认它。一次给了好几条又没带，后端自己起一个；单采纳一条不带就不记批。",
    )


class UndoBody(StrictRequest):
    """卡上「撤回」那一路（`POST /change-items/{id}/undo`）可选体：撤回挪时间点时若采纳之后又有别的卡改成了撤回会颠倒、作者在确认框里点了仍然挪，带确认过会颠倒的卡 id。"""
    confirmInverted: list[str] | None = Field(
        default=None, max_length=500,
        description="撤回挪时间点（第 5 批，CONTROL 11-05 FSTRUCT-Q1）：作者在确认框里认了撤回时会颠倒的那几张卡的 id；未带时仅当会颠倒的卡恰好等于采纳记录里的 swapped 才自动对调回去。",
    )


class DeletionItem(StrictRequest):
    """批量删除里的一样（单子 order-batch-delete-be）：哪一类、哪一个。"""
    kind: BatchDeletionKind
    id: str = Field(min_length=1, max_length=64)


class DeletionImpactBody(StrictRequest):
    """`POST /deletions/impact`：要删的那几样，可以混好几类。"""
    items: list[DeletionItem] = Field(min_length=1, max_length=5000)


class DeletionBody(StrictRequest):
    """`POST /deletions`：作者自己多选删除那一批，一个事务全写或全不写。"""
    items: list[DeletionItem] = Field(min_length=1, max_length=5000)


async def package_generation_guard(request: Request) -> None:
    """Reject stale frontend writes while leaving package-management requests free.

    Missing headers intentionally pass through for curl, tests, and older clients;
    the guard protects cooperating frontend tabs that send the generation header.
    """
    if request.method not in {"POST", "PUT", "PATCH", "DELETE"}:
        return
    # 数据迁移管的是整个程序、不是开着的那一本：同切书、建书，不看代次（导入自己会关掉开着的书、把代次加一）。
    # ~~作品包导入也不看~~（单子 order-fix-readonly-import，CONTROL 11-27）：它换的是**后台此刻选中的那一本**——别的标签页刚切到另一本时，这一页
    # （还以为开着原来那本）一导入盖的是另一本。照写接口查代次。
    if request.url.path.startswith(("/packages", "/data-migration")) and request.url.path != "/packages/import":
        return
    raw = request.headers.get("X-NavelStar-Package-Generation")
    if raw is None:
        return
    try:
        generation = int(raw)
    except ValueError as exc:
        raise PackageGenerationConflict(400, "invalid_request", "package generation must be an integer") from exc
    expected = request.app.state.package_generation
    if generation != expected:
        raise PackageGenerationConflict(
            409,
            "package_switched",
            "别的地方已经切换了作品，这一笔没有写下去，请刷新后再来。",
        )


# 撤回一条（`/change-items/{id}/undo`）、「撤回这一批」（`/change-items/batches/{batchId}/undo`，单子 order-batch-delete-be）：自己打点，不走这一层。
_CHANGE_ITEM_UNDO = re.compile(r"/change-items/(batches/)?[^/]+/undo/?")


async def history_write_guard(request: Request) -> None:
    """Take the once-per-local-day session point before the first content write.

    「当天」按这台机器的本地日历（`history.LOCAL_ZONE`，CONTROL 09-30；~~按 UTC 日子~~）：和面板按日期分段是同一把尺。
    History endpoints themselves are excluded because they are metadata actions.
    """
    if request.url.path.rstrip("/") in ("/import/manuscript/preview", "/import/manuscript/extract", "/book-replace/preview", "/change-items/adopt", "/deletions/impact", "/agent/open-thread", "/packages/import/model-settings", "/backups/run", "/settings/backup-root") or request.url.path.endswith(("/restore-removed", "/restore-structure", "/revert", "/fields-impact", "/auto-step/stop", "/compress", "/compress/undo")) or _CHANGE_ITEM_UNDO.fullmatch(request.url.path) or request.url.path.startswith(("/data-migration", "/organizer/", "/agent/manage/")):
        # 全自动模式点了停止（`/agent/threads/{id}/auto-step/stop`，单子 order-be-auto-stop）：只记下「这一次停了」、等在跑的那一步收完，一个字不写。
        # 采纳 / 撤回搬到后端那两条（`adopt.py`）：判过了才打点，「当天第一次改动前」那个点由入口自己打（三条路一份），判不过的一个点都不多打。
        # Preview and collaboration-only actions must not create work history.
        # 「协作对话管理」（`/agent/manage/...`，单 35）：归档、撤回删除只动协作库，不打「当天第一次改动前」那个点。
        # 开着哪条对话（`/agent/open-thread`，EXP-BATCH13 单 32）：切一下对话就写一次，只进协作库、不碰书，不打「当天第一次改动前」那个点。
        # Extract only turns a Word file into text (nothing is written); the import that follows takes its own point.
        # The frontend creates the 「撤回变更前」 point before reverting; these routes do not.
        # `/card-categories/{id}/fields-impact` only counts what a field-table change would clear (POST for the body); nothing is written.
        # 数据迁移：选文件那一步什么都不许写（取消了 data 要原样）；导入换掉的是整个 data，导入前另存的是一份全量备份，不往开着的那本里打存档点。
        # 自动备份（`auto_backup`，EXP-BATCH46 第 1 条）：「立即备份」只读书、写到备份文件夹；设备份文件夹只动这台电脑的设置。两条都不算书的写入：
        # 不打「当天第一次改动前」那个点，也不走下面的 `after_write`（不然点一下「立即备份」会顺带算成一笔写入、触发每小时自动保存和下一次备份）。
        return
    if request.method in {"POST", "PUT", "PATCH", "DELETE"} and not request.url.path.startswith("/history"):
        # 走到这里的 `?package=` 已经过了 `package_param_guard`（app 级依赖的第一个）：作品文件夹里的书，或者开着的那一本。
        package = request.query_params.get("package") or request.app.state.default_package
        if package is not None:
            try:
                ensure_session_snapshot(package)
            except (OSError, sqlite3.DatabaseError, ValueError) as exc:
                logging.getLogger(__name__).warning(
                    "session history snapshot skipped for package=%s reason=%s",
                    Path(package).name,
                    type(exc).__name__,
                )
            # 写作中每小时自动存一份（单 31 第一步 ④，`autosave`）：只看一眼时间，要存就另起线程等这一笔写完再存，不挡这一笔。
            autosave.after_write(package)
            # 每小时备份到作者指定的另一个文件夹（`auto_backup`）：同一处、同一个口径，这里只看内存，读设置、打包都在它自己的线程里。
            auto_backup.after_write(package)


def package_param_allowed(value: str, current: Path | None) -> bool:
    """`?package=` 收不收：开着的那一本（`app.state.default_package`：启动时指定的，或者切书切到的），或者作品文件夹里已有的书（和书单同一个判定，
    `storage.package_names`）。路径解不开（空字节、太长、转圈的链接）一律不收。"""
    try:
        candidate = Path(value).expanduser().resolve()
        if current is not None and candidate == Path(current).expanduser().resolve():
            return True
        root = works_root().expanduser().resolve()
    except (OSError, RuntimeError, ValueError):
        return False
    return candidate.parent == root and candidate.name in package_names(root)


def package_param_guard(request: Request) -> None:
    """`?package=` 限到作品文件夹（EXP-BATCH46 第 5 条；11-03 EXP-SEC1 延后的那一条）。

    ~~什么路径都收~~：`selected_package` 和下面的 `history_write_guard` 拿到就用，指一个不存在的路径，读接口会在那里建出协作库、写接口会先在那里打
    「当天第一次改动前」的点。前端从来不传这个参数（开着哪本由切书那一条说了算），只有测试和手打的请求会带。

    排在 app 级依赖的**第一个**：被拒的请求不进别的依赖、不进路由，什么目录都不建。同名参数带了几个就看几个（FastAPI 取最后一个，别的也不放过）；
    空的照旧当没带（下游 `package or default_package`）。
    """
    given = [value for value in request.query_params.getlist("package") if value]
    if not given:
        return
    current = request.app.state.default_package
    if not all(package_param_allowed(value, current) for value in given):
        raise PackageNotInWorksRootError


def startup_package() -> Path | None:
    """Resolve the last package saved under works root, if it can open unattended.

    A package at an older schema is left for the author to select: opening it
    migrates it, and that write is theirs to start. A record whose package is
    gone is cleared.
    """
    stored = user_settings().get("lastPackage")
    if not isinstance(stored, str) or not stored:
        return None
    root = works_root().expanduser().resolve()
    candidate = (root / stored).resolve()
    if candidate.parent != root:
        return None
    log = logging.getLogger(__name__)
    try:
        version = package_schema_version(candidate)
    except PackageNotFoundError:
        clear_last_package()
        log.info("startup: last package is gone; cleared the record")
        return None
    except (PackageError, OSError, sqlite3.Error) as exc:
        log.warning("startup: last package not reopened reason=%s", type(exc).__name__)
        return None
    if version != CURRENT_SCHEMA_VERSION:
        log.info(
            "startup: last package not reopened schema_version=%s current=%s",
            version,
            CURRENT_SCHEMA_VERSION,
        )
        return None
    return candidate


_startup_heap_frozen = False
"""这个进程启动时冻过没有（`freeze_startup_heap`）：一个进程只冻一次。`uvicorn --reload` 每次重起是新进程，照样冻；测试里一个进程起很多次 app，只冻第一次。"""


def freeze_startup_heap() -> None:
    """启动时就有的那一大批对象（导入的库、FastAPI 应用、pydantic 模型，约 29 万个）挪出垃圾回收的范围（单 7 · L7 收尾，CONTROL 11-07 定 A）：
    先 `gc.collect()` 把已经是垃圾的收掉，再 `gc.freeze()`。~~不冻~~：第 2 代整堆回收每一次都要把它们扫一遍，大书上每几轮一次，一次 40–50 ms，
    期间拿着 GIL、整个服务都停着（`worker-out/l7b/report-be-l7b.md`）。冻住以后照旧靠引用计数释放，只是成了环的那几个再也不收——启动时那一批
    基本活到进程结束，冻之前先收一遍，不把已经是垃圾的冻进去。"""
    global _startup_heap_frozen
    if _startup_heap_frozen:
        return
    gc.collect()
    gc.freeze()
    _startup_heap_frozen = True


@asynccontextmanager
async def reopen_last_package(app: FastAPI) -> AsyncIterator[None]:
    """Runs at server startup, including every `uvicorn --reload` restart.

    Not at import: importing this module (pytest collection does) must never
    read or clear the author's settings.
    """
    if app.state.default_package is None:
        # Generations stay monotonic across restarts: the reopened package keeps
        # the one open tabs hold, and a tab from before can never match a later pick.
        app.state.package_generation = last_package_generation()
        app.state.default_package = startup_package()
    # 后台整理器（`organizer.py`）跟着开着的那本书起停：开书起、换书换、关程序停。没指定索引模型时它什么都不读、不写。
    supervising = asyncio.create_task(app.state.organizer.run(lambda: app.state.default_package), name="organizer-supervisor")
    # 路由、模型都装好了，开始接请求之前：启动时那一批冻住（`freeze_startup_heap`）。
    freeze_startup_heap()
    try:
        # MCP 的会话管理器（`mcp_server.McpHost.running`）：挂进来的子应用自己的 lifespan 不会跑，由这里起停。
        async with app.state.mcp.running():
            yield
    finally:
        supervising.cancel()
        with suppress(asyncio.CancelledError):
            await supervising


# 同源出界面时，从 /api/... 进来的请求在 scope 里带这一格：接口没有这条路就回 404，不回落 index.html。
_API_SCOPE_KEY = "navelstar.api"


class _StripApiPrefix:
    """把 `/api/...` 剥成 `/...` 再交给路由（前端生产构建一律打 `/api`，见 `frontend/src/api/client.ts`）。

    开发时这件事由 vite 的反代做；同源出界面时后端自己做。纯 ASGI，流式回答照样过。
    """

    def __init__(self, app: Any) -> None:
        self.app = app

    async def __call__(self, scope: Any, receive: Any, send: Any) -> None:
        if scope["type"] in {"http", "websocket"}:
            path = scope["path"]
            if path == "/api" or path.startswith("/api/"):
                raw = scope.get("raw_path") or path.encode()
                scope = {
                    **scope,
                    "path": path[len("/api"):] or "/",
                    "raw_path": raw[len(b"/api"):] or b"/",
                    _API_SCOPE_KEY: True,
                }
        await self.app(scope, receive, send)


def _portable_web_dir(web_dir: str | Path | None) -> Path | None:
    chosen = web_dir if web_dir is not None else os.getenv("NAVELSTAR_WEB_DIR")
    if not chosen:
        return None
    root = Path(chosen).expanduser().resolve()
    return root if (root / "index.html").is_file() else None


# 页面怎么缓存（作者 11-13「为什么20261113的版本，朋友用的时候发现没有智能体人设？」，单子 order-stale-page-cache）。~~只带 last-modified + etag~~：
# 浏览器按「文件年龄的 10%」自己估一段新鲜期，这段时间里直接用缓存、不问服务；升级后端口不变 → 同一个缓存条目 → 还是旧页面，时有时无。
# index.html 和别的文件每次都问服务（etag 对得上回 304）；`assets/` 下是 vite 产物，文件名带内容哈希，内容变了文件名就变，放心久存。
WEB_NO_CACHE = "no-cache"
WEB_IMMUTABLE = "public, max-age=31536000, immutable"


def _not_modified(request: Request, response: FileResponse) -> bool:
    """浏览器手里那一份还是这一份（同 Starlette `StaticFiles.is_not_modified`：先比 etag，没带 etag 再比 last-modified）。"""
    tags = request.headers.get("if-none-match")
    if tags:
        return response.headers["etag"] in [tag.strip().removeprefix("W/") for tag in tags.split(",")]
    since = parsedate(request.headers.get("if-modified-since") or "")
    modified = parsedate(response.headers.get("last-modified") or "")
    return since is not None and modified is not None and since >= modified


def _serve_web(app: FastAPI, root: Path) -> None:
    """Windows 解压即用版：后端同源出前端产物（作者 09-29）。只在给了产物目录时装上。

    接口的路由先匹配；接口没有的 GET，是文件就出文件，不认识的一律回落 index.html（前端自己管路由）。
    缓存（单子 order-stale-page-cache）：`assets/` 下的文件 `WEB_IMMUTABLE`；index.html（`/`、`/index.html`、回落的那些路径）和别的文件
    `WEB_NO_CACHE`，浏览器带着 etag 来问、没变就回 304。
    """
    app.add_middleware(_StripApiPrefix)
    index = root / "index.html"
    assets = root / "assets"

    @app.api_route("/{path:path}", methods=["GET", "HEAD"], include_in_schema=False)
    async def web_page(path: str, request: Request) -> Response:
        if request.scope.get(_API_SCOPE_KEY):
            raise HTTPException(status_code=404, detail="Not Found")
        candidate = (root / path).resolve()
        found = candidate if path and candidate.is_relative_to(root) and candidate.is_file() else index
        hashed = found != index and found.is_relative_to(assets)
        response = FileResponse(found, headers={"Cache-Control": WEB_IMMUTABLE if hashed else WEB_NO_CACHE}, stat_result=found.stat())
        if _not_modified(request, response):
            return NotModifiedResponse(response.headers)
        return response


def create_app(default_package: str | Path | None = None, web_dir: str | Path | None = None) -> FastAPI:
    app = FastAPI(
        title="NavelStar Backend",
        version="0.1.0",
        dependencies=[Depends(package_param_guard), Depends(package_generation_guard), Depends(history_write_guard)],
        lifespan=reopen_last_package,
    )
    app.state.default_package = Path(default_package).expanduser() if default_package else None
    app.state.package_generation = 0
    app.state.manuscript_preview_cache = ManuscriptPreviewCache()
    app.state.pending_model_settings = PendingModelSettings()
    app.state.organizer = OrganizerSupervisor()
    # 后台 → 页面的推送（`events.py`，设计 docs/ai-decide/design-mcp.md 第四节）：外面的 AI 工具经 MCP 改了、提了，开着的页面经 `GET /events` 知道。
    app.state.events = Broadcaster()

    @app.middleware("http")
    async def add_package_generation_header(request: Request, call_next: Any) -> Response:
        response = await call_next(request)
        response.headers["X-NavelStar-Package-Generation"] = str(request.app.state.package_generation)
        return cast(Response, response)

    selected_package = package_selector(app)

    errors.register(app)

    search_replace.register(app)

    transfer.register(app)

    settings.register(app)

    collab.register(app)

    @app.get("/history", response_model=list[HistoryListEntry], responses={200: {"model": list[HistoryListEntry]}})
    def get_history(
        package: Annotated[str | None, Query(description="Path to a .navelstar package")] = None,
    ) -> list[dict[str, Any]]:
        return list_history(selected_package(package))

    # 历史面板那一条时间线（单 31 第一步 ①，CONTROL 11-10 改）：存档、删除两种条目按时间倒排；`show` 筛「全部 / 只看删除 / 只看手动保存」，
    # `q` 按名字搜（存档的标签、删除的名字和连带删掉的名字），`before` + `limit` 往前翻页。删除条目不过期。
    @app.get("/history/timeline", response_model=None, responses={200: {"model": HistoryTimeline}})
    def get_history_timeline(
        show: Literal["all", "deleted", "manual"] = "all",
        q: str | None = None,
        before: Annotated[str | None, Query(description="往前翻页：上一页回包的 nextBefore，原样带回（不透明的字串，不是时刻）")] = None,
        limit: Annotated[int, Query(ge=1, le=500)] = 100,
        package: str | None = None,
    ) -> dict[str, Any]:
        from .history_timeline import BadCursor, timeline

        try:
            return timeline(str(selected_package(package)), show=show, q=q, before=before, limit=limit)
        except BadCursor as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    @app.get("/history/current", response_model=None, responses={200: {"model": HistoryCurrent}})
    def get_history_current(package: str | None = None) -> dict[str, Any]:
        return current_summary(selected_package(package))

    @app.get("/history/compare", response_model=None, responses={200: {"model": HistoryComparison}})
    def get_history_compare(
        from_: Annotated[str, Query(alias="from", description="一份的 id，或 current（现在的书）")],
        to: Annotated[str, Query(description="一份的 id，或 current。added = to 有、from 没有")],
        q: Annotated[str | None, Query(description="按名字搜（子串，不分大小写）；单 31 第二步 ③")] = None,
        change: Annotated[list[Literal["added", "deleted", "changed"]] | None, Query(description="只看这几种（可以给几次）")] = None,
        kind: Annotated[list[HistoryKind] | None, Query(description="只看这几类（可以给几次）")] = None,
        package: str | None = None,
    ) -> dict[str, Any]:
        """不带 q / change / kind 同从前。带了：`changes` 只剩对得上的那几条；`counts` / `plus` / `minus` / `chapterIds` 照旧是整份清单的（筛选旁边的数）。"""
        from .history_item import filter_comparison

        return filter_comparison(compare_versions(selected_package(package), from_, to), q=q, change=change, kind=kind)

    @app.get("/history/item", response_model=None, responses={200: {"model": HistoryItemHistory}})
    def get_history_item(
        kind: HistoryKind,
        entry_id: Annotated[str, Query(alias="id", description="同 /history/compare 清单里那一条的 id")],
        package: str | None = None,
    ) -> dict[str, Any]:
        """这一样在各份存档里的样子（单 31 第二步 ③）。哪一份里都没有、现在也没有：404。"""
        from .history_item import item_history

        return item_history(str(selected_package(package)), kind, entry_id)

    @app.get("/history/{version_id}/take-back", response_model=None, responses={200: {"model": HistoryTakeBackPreview}})
    def get_history_take_back(
        version_id: str,
        kind: HistoryKind,
        entry_id: Annotated[str, Query(alias="id", description="同 /history/compare 清单里那一条的 id")],
        package: str | None = None,
    ) -> dict[str, Any]:
        """「只拿回这一样」的预览（单 31 第二步 ②），不写：会变什么、有哪些牵连要一起拿回、拿不拿得回。"""
        from .history_item import take_back_preview

        return take_back_preview(str(selected_package(package)), version_id, kind, entry_id)

    @app.post("/history/{version_id}/take-back", response_model=None, responses={200: {"model": HistoryTakeBackResponse}})
    def post_history_take_back(version_id: str, body: HistoryTakeBackRequest, package: str | None = None) -> Any:
        """「只拿回这一样」（单 31 第二步 ②）：先存「还原前」，再在一个事务里把这一条（和勾上的牵连）换回 / 放回那一份里的样子。
        牵连没勾全 409 `needs_more`（带 `needs`）；拿不回 409 `cannot_take_back`（`detail` 一句人话）。规矩见 `history_item.py` 文件头。"""
        from .history_item import TakeBackRefused, take_back_item

        try:
            return take_back_item(str(selected_package(package)), version_id, body.kind, body.id,
                                  [(one.kind, one.id) for one in body.also or []])
        except TakeBackRefused as refused:
            return JSONResponse(status_code=409, content=refused.body())

    @app.get("/history/compare/entry", response_model=None, responses={200: {"model": HistoryChangeDetail}})
    def get_history_compare_entry(
        from_: Annotated[str, Query(alias="from", description="一份的 id，或 current")],
        to: Annotated[str, Query(description="一份的 id，或 current")],
        kind: HistoryKind,
        entry_id: Annotated[str, Query(alias="id")],
        package: str | None = None,
    ) -> dict[str, Any]:
        return compare_entry(selected_package(package), from_, to, kind, entry_id)

    @app.patch("/history/{version_id}", response_model=None, responses={200: {"model": HistoryVersion}})
    def patch_history(version_id: str, body: HistoryRename, package: str | None = None) -> dict[str, str]:
        return rename_version(selected_package(package), version_id, body.label)

    @app.delete("/history/{version_id}", response_model=None, responses={200: {"model": HistoryDeletion}})
    def delete_history(version_id: str, package: str | None = None) -> dict[str, str]:
        return delete_version(selected_package(package), version_id)

    @app.get(
        "/history/{version_id}/restore-impact",
        response_model=None,
        responses={200: {"model": HistoryRestoreImpact}},
    )
    def get_history_restore_impact(version_id: str, package: str | None = None) -> dict[str, Any]:
        return restore_impact(str(selected_package(package)), version_id)

    @app.get(
        "/chapters/{chapter_id}/history",
        response_model=None,
        responses={200: {"model": list[ChapterHistoryEntry]}},
    )
    def get_chapter_history_route(chapter_id: str, package: str | None = None) -> list[dict[str, Any]]:
        return list_chapter_history(str(selected_package(package)), chapter_id)

    @app.get(
        "/chapters/{chapter_id}/history/{version_id}",
        response_model=None,
        responses={200: {"model": ChapterHistoryDetail}},
    )
    def get_chapter_history_detail_route(
        chapter_id: str, version_id: str, package: str | None = None
    ) -> dict[str, Any]:
        return get_chapter_history(str(selected_package(package)), chapter_id, version_id)

    @app.post(
        "/history/{version_id}/chapters/{chapter_id}/take-back",
        response_model=None,
        responses={200: {"model": ChapterTakeBackResponse}},
    )
    def post_chapter_take_back(version_id: str, chapter_id: str, package: str | None = None) -> dict[str, Any]:
        """「只拿回这一章」：先存「还原前」，再把这一章的正文和节拍一趟换回那一份的样子（规矩见 `take_back.py` 文件头）。"""
        return take_back_chapter(str(selected_package(package)), chapter_id, version_id)

    @app.post("/history", response_model=None, responses={200: {"model": HistoryVersion}})
    def post_history(body: HistoryCreate, package: str | None = None) -> dict[str, Any]:
        pkg = str(selected_package(package))
        if body.source == "before-apply":
            return before_apply(pkg, body.itemIds or ())
        if body.source == "before-import":
            return before_import(pkg)
        if body.source == "before-restore":
            return before_restore(pkg)
        if body.source == "before-auto":
            return before_auto(pkg)
        if body.source == "before-revert":
            return before_revert(pkg, body.itemIds or ())
        if body.label is None:
            raise HTTPException(status_code=422, detail="history label is required for this source")
        return create_version(pkg, label=body.label, source=body.source)

    @app.post(
        "/history/{version_id}/restore",
        response_model=None,
        responses={200: {"model": HistoryRestoreResponse}},
    )
    def post_history_restore(version_id: str, package: str | None = None) -> dict[str, Any]:
        return restore_version(str(selected_package(package)), version_id)

    # 单 35：缺省不带已删除的轮次 / 整条里的（协作栏、页边卡、「待处理 N 条」、历史红点都读这两条）；`includeDeleted=true`（「协作对话管理」）全带，
    # 每一组都带 `deleted`（缺省那一份全是 false）。
    @app.get("/change-sets", response_model=None, responses={200: {"model": list[ChangeSetView]}})
    def get_change_sets(threadId: str | None = None, includeDeleted: bool = False, package: str | None = None) -> list[dict[str, Any]]:
        from .change_set import list_change_sets
        return list_change_sets(str(selected_package(package)), threadId, include_deleted=includeDeleted)

    @app.get("/change-sets/{set_id}/items", response_model=None, responses={200: {"model": list[ChangeItemView]}})
    def get_change_set_items(set_id: str, includeDeleted: bool = False, package: str | None = None) -> list[dict[str, Any]]:
        from .change_set import list_items
        return list_items(str(selected_package(package)), set_id, include_deleted=includeDeleted)

    @app.get("/change-items", response_model=None, responses={200: {"model": list[ChangeItemView]}})
    def get_change_items(
        status: ChangeStatus | None = None, package: str | None = None
    ) -> list[dict[str, Any]]:
        from .change_set import list_items
        return list_items(str(selected_package(package)), status=status)

    @app.get("/change-items/{item_id}", response_model=None, responses={200: {"model": ChangeItemView}})
    def get_change_item(item_id: str, package: str | None = None) -> dict[str, Any]:
        from .change_set import get_item
        item = get_item(str(selected_package(package)), item_id)
        if item is None:
            raise HTTPException(status_code=404, detail="change item not found")
        return item

    @app.patch("/change-items/{item_id}/status", response_model=None, responses={200: {"model": ChangeItemView}})
    def patch_change_item_status(
        item_id: str, body: ChangeStatusBody, package: str | None = None
    ) -> dict[str, Any] | JSONResponse:
        from .adopt import STATUS_WORDS, book_lock
        from .change_set import _UNSET, ProposalNotPending, get_item, update_status
        selected = str(selected_package(package))
        try:
            outcome_note = body.outcomeNote if "outcomeNote" in body.model_fields_set else _UNSET
            # 改待处理条目的结论（CONTROL 11-02）：拿按书的采纳锁、只认 pending。作者点「放弃」落在 AI 采纳中途，就排在那一趟后面，
            # 拿到「已经有结论了（已采纳）」（409 `not_pending`），书和条目对得上；不再后写的赢。
            with book_lock(selected):
                return update_status(selected, item_id, body.status, body.application, outcome_note, require_pending=True)
        except ProposalNotPending:
            now = get_item(selected, item_id)
            status = "missing" if now is None else str(now["status"])
            return JSONResponse(status_code=409, content={
                "error": "not_pending", "detail": f"已经有结论了（{STATUS_WORDS.get(status, status)}）",
            })
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="change item not found") from exc
        except ChangeApplicationError as exc:
            return JSONResponse(status_code=422, content={"error": str(exc), "detail": str(exc)})
        except ValueError as exc:
            return JSONResponse(status_code=422, content={"error": "bad_application", "detail": str(exc)})
        except RuntimeError as exc:
            if str(exc) == "already_reverted":
                return JSONResponse(
                    status_code=409,
                    content={"error": "already_reverted", "detail": "already_reverted"},
                )
            raise

    @app.post("/change-items/{item_id}/revert", response_model=None, responses={200: {"model": ChangeItemView}})
    def post_change_item_revert(item_id: str, package: str | None = None) -> dict[str, Any] | JSONResponse:
        from .adopt import book_lock
        selected = str(selected_package(package))
        try:
            # 把一条放回待处理（连同它顶掉、自动拒掉的那几版）：同上拿采纳锁。
            with book_lock(selected):
                return revert_status(selected, item_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="change item not found") from exc
        except RuntimeError as exc:
            return JSONResponse(status_code=409, content={"error": str(exc), "detail": str(exc)})

    # 「舍弃全部」（作者 10-28 几版并行）：这一条那一家还待处理的几版一起拒，已采纳的不动；同 `PATCH …/status` 拒绝那一路，不看只读锁定。
    @app.post("/change-items/{item_id}/reject-versions", response_model=None, responses={200: {"model": RejectVersionsResponse}})
    def post_change_item_reject_versions(item_id: str, package: str | None = None) -> dict[str, Any]:
        from .adopt import book_lock
        from .change_set import reject_versions
        selected = str(selected_package(package))
        try:
            with book_lock(selected):
                rejected = reject_versions(selected, item_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="change item not found") from exc
        return {"count": len(rejected), "items": rejected}

    @app.get("/tombstones/{tombstone_id}", response_model=None, responses={200: {"model": TombstoneView}})
    def get_tombstone(tombstone_id: str, package: str | None = None) -> dict[str, Any]:
        from .tombstone import get
        tombstone = get(str(selected_package(package)), tombstone_id)
        if tombstone is None:
            raise HTTPException(status_code=404, detail="tombstone not found")
        return tombstone

    @app.post("/change-items/{item_id}/restore-removed", response_model=None, responses={200: {"model": RestoreRemovedResponse}})
    def post_restore_removed(item_id: str, package: str | None = None) -> dict[str, Any] | JSONResponse:
        from .change_set import get_item
        from .tombstone import RestoreConflict, get, restore_tombstone
        selected = str(selected_package(package))
        item = get_item(selected, item_id)
        if item is None:
            raise HTTPException(status_code=404, detail="change item not found")
        if item["status"] == "reverted":
            return JSONResponse(status_code=409, content={"error":"already_reverted", "detail":"already_reverted"})
        if item["status"] != "adopted":
            return JSONResponse(status_code=409, content={"error":"not_adopted", "detail":"not_adopted"})
        application = item.get("application")
        if not isinstance(application, dict):
            return JSONResponse(status_code=409, content={"error":"no_application", "detail":"no_application"})
        kind = application.get("kind")
        if kind not in TOMBSTONE_APPLICATION_KINDS:
            return JSONResponse(status_code=409, content={"error":"unsupported_kind", "detail":"unsupported_kind"})
        tombstone = get(selected, str(application.get("tombstoneId")))
        if tombstone is None or tombstone["kind"] != kind or tombstone["targetId"] != application.get("targetId"):
            return JSONResponse(status_code=422, content={"error":"bad_application", "detail":"bad_application"})
        # 校验 + 复原 + revision 一个事务（和通用口子 `/tombstones/{id}/restore` 共用 `restore_tombstone`）；原因照旧是那几条短语。
        try:
            revision, restored = restore_tombstone(selected, tombstone)
        except RestoreConflict as exc:
            return JSONResponse(status_code=409, content={"error": "already_modified", "detail": exc.reasons})
        return {"revision": revision, "restored": restored}

    @app.post("/deletions/impact", response_model=None, responses={200: {"model": BatchDeletionImpactResponse}})
    def post_deletion_impact(body: DeletionImpactBody, package: str | None = None) -> dict[str, Any]:
        """批量删除的影响面（单子 order-batch-delete-be，PLAN 3.1）：只读。按类合起来的数，每样只数一次（`batch_delete.impact`）；批里已经不在的列在 `missing`。"""
        from .batch_delete import impact

        return impact(selected_package(package), [item.model_dump() for item in body.items])

    @app.post("/deletions", response_model=None, responses={200: {"model": BatchDeletionResponse}})
    def post_deletions(body: DeletionBody, package: str | None = None) -> dict[str, Any] | JSONResponse:
        """作者自己多选删除那一批（PLAN 3.2）：一个事务全写或全不写，墓碑同一个批号。有一样已经不在：409 `changed`，一个字不写，`missing` 是哪几样。
        锁、只读锁定不拦（只管 AI）。"""
        from .batch_delete import BatchChanged, delete_batch

        try:
            return delete_batch(selected_package(package), [item.model_dump() for item in body.items])
        except BatchChanged as exc:
            return JSONResponse(status_code=409, content={"error": "changed", "detail": exc.detail, "missing": exc.missing})

    @app.post("/deletions/{batch_id}/restore", response_model=None, responses={200: {"model": BatchDeletionRestoreResponse}})
    def post_deletion_batch_restore(batch_id: str, package: str | None = None) -> dict[str, Any] | JSONResponse:
        """整批拿回（PLAN 3.3、5.1）：倒着逐块放回、一个事务。没有这一批 404；拿回过 409 `already_restored`；书变了、哪一块对不上 409 `already_modified`
        （`detail` 人话，整批一个字不写）。"""
        from .batch_delete import BatchNotFound, BatchRestoreConflict, restore_batch

        try:
            return restore_batch(selected_package(package), batch_id)
        except BatchNotFound:
            raise NotFoundError("这一批删除不存在。") from None
        except BatchRestoreConflict as exc:
            # `already_modified` 另带 `item`：对不上的是哪一样（`{kind, id, title}`），`detail` 只是原因句（同单个拿回）。
            body: dict[str, Any] = {"error": exc.code, "detail": exc.detail}
            if exc.item is not None:
                body["item"] = exc.item
            return JSONResponse(status_code=409, content=body)

    @app.post("/tombstones/{tombstone_id}/restore", response_model=None, responses={200: {"model": RevisionResponse}})
    def post_tombstone_restore(tombstone_id: str, package: str | None = None) -> dict[str, Any] | JSONResponse:
        """通用的墓碑复原口子（CONTROL 10-06）：作者自己删了之后的 ⌘Z——大纲上删节点（`DELETE /plan-nodes/{id}?tombstone=1`）、
        设定页删概念卡（`DELETE /concepts/{id}?tombstone=1`，连带删掉的关系卡一起回来）。

        墓碑不存在 404；409 的 `error` 分得开、`detail` 都是人话：种类不是这两种 `unsupported_kind`；已经复原过 `already_restored`；
        采纳 AI 提议时删的（有提议的采纳记录指着这一份，撤回在那张提议卡上）`adopted_proposal`；状态对不上 `already_modified`。
        收哪几种、为什么写在 `tombstone.GENERIC_RESTORE_KINDS` 头上。
        """
        from .tombstone import (
            ADOPTED_BY_PROPOSAL,
            GENERIC_RESTORE_KINDS,
            RestoreConflict,
            adopted_by,
            get,
            is_spent,
            plain_reasons,
            restore_tombstone,
        )

        selected = str(selected_package(package))
        tombstone = get(selected, tombstone_id)
        if tombstone is None:
            # ~~没有这一份墓碑~~：「墓碑」是内部词，不上屏（单 COPYA A 段 2）。
            raise NotFoundError("这条删除记录不存在。")
        if tombstone["kind"] not in GENERIC_RESTORE_KINDS:
            return JSONResponse(status_code=409, content={"error": "unsupported_kind", "detail": "这类删除不支持撤回。"})
        if is_spent(selected, tombstone_id):
            return JSONResponse(status_code=409, content={"error": "already_restored", "detail": "这条删除已撤回。"})
        # 批量删除里的一块（单子 order-batch-delete-be）：整批一起拿回（`POST /deletions/{batchId}/restore`），不单拿其中一样——作者 11-21 选「整批一起
        # 回来就够」，单拿一章前后的章都不在时也会撞同级顺序。一个字不写，回批号给前端改走整批那一路。
        from .tombstone import batch_of
        in_batch = batch_of(selected, tombstone_id)
        if in_batch is not None:
            return JSONResponse(status_code=409, content={"error": "in_batch", "detail": "这条删除是一批删除里的一项，请整批撤回。", "batchId": in_batch})
        # 采纳 AI 提议时打的那一份归那张提议卡（`GENERIC_RESTORE_KINDS` 头上）：一个字不写。排在「复原过了」后面：卡上撤回过的照旧说复原过了。
        if adopted_by(selected, tombstone_id) is not None:
            return JSONResponse(status_code=409, content={"error": "adopted_proposal", "detail": ADOPTED_BY_PROPOSAL})
        try:
            revision, _ = restore_tombstone(selected, tombstone)
        except RestoreConflict as exc:
            # 拿不回是因为依赖也被删了（单 31 第一步，CONTROL 11-11 补）：列出得先拿回的那几块墓碑（`history_timeline.depends_on`），没有是空。
            from .history_timeline import depends_on

            return JSONResponse(status_code=409, content={"error": "already_modified",
                                                          "detail": plain_reasons(str(tombstone["kind"]), exc.reasons),
                                                          "dependsOn": depends_on(str(selected), tombstone_id)})
        return {"revision": revision}

    def restored_structure(selected: str, application: Mapping[str, Any]) -> dict[str, Any] | JSONResponse:
        """撤回一下拆 / 合、翻成回包：下面两条路由（AI 采纳的撤回、作者自己拆合的撤回）共用这一份（EXP-BATCH10 单 29，~~派发和这两种错各写一份~~）。
        书在那之后被动过 409 `already_modified`（`detail` 是原因那几句）；写完读回来对不上 500。"""
        from .manuscript_structure import StructureModified, restore_structure

        try:
            return restore_structure(selected, application)
        except RuntimeError as exc:
            return JSONResponse(status_code=500, content={"error": "internal_server_error", "detail": str(exc)})
        except StructureModified as exc:
            return JSONResponse(status_code=409, content={"error": "already_modified", "detail": exc.reasons})

    @app.post("/change-items/{item_id}/restore-structure", response_model=None, responses={200: {"model": RestoreStructureResponse}})
    def post_restore_structure(item_id: str, package: str | None = None) -> dict[str, Any] | JSONResponse:
        from .change_set import get_item

        selected = str(selected_package(package))
        item = get_item(selected, item_id)
        if item is None:
            raise HTTPException(status_code=404, detail="change item not found")
        if item["status"] == "reverted":
            return JSONResponse(status_code=409, content={"error": "already_reverted", "detail": "already_reverted"})
        if item["status"] != "adopted":
            return JSONResponse(status_code=409, content={"error": "not_adopted", "detail": "not_adopted"})
        application = item.get("application")
        if not isinstance(application, dict):
            return JSONResponse(status_code=409, content={"error": "no_application", "detail": "no_application"})
        kind = application.get("kind")
        if kind not in {"chapterSplit", "beatSplit", "chapterMerge", "beatMerge"}:
            return JSONResponse(status_code=409, content={"error": "unsupported_kind", "detail": "unsupported_kind"})
        return restored_structure(selected, application)

    # 作者自己拆章 / 合章之后撤回一步（EXP-BATCH10 单 29，作者 11-10「允许作者自己合拆章」）：~~只有上面那一条能撤，要一条 AI 采纳记录~~——作者自己拆合
    # 没有采纳记录。前端把拆 / 合那一下的回包（`ChapterStructureChange`）里的 `before` / `after` 原样带回来，后端先核两份是同一下拆合的前后
    # （`chapter_change_application`），再走上面那一份还原。路径不以 `/restore-structure` 结尾：照普通写入打「当天第一次改动前」那个点（`history_write_guard`）。
    @app.post(
        "/chapters/structure-undo", response_model=None,
        responses={200: {"model": ChapterStructureUndoResponse}, 409: {"model": StructureAlreadyModified}},
    )
    def post_chapter_structure_undo(
        body: Annotated[ChapterStructureUndoBody | ChapterSplitIntoNextUndoBody, Body(discriminator="kind")],
        package: str | None = None,
    ) -> dict[str, Any] | JSONResponse:
        """撤回作者自己拆的一章 / 合的几章 / 并入下一章的那一下：`kind` 是 `chapterSplit`（拆分内容独立成章）、`chapterMerge`（合）或
        `chapterSplitIntoNext`（拆分内容并入下一章），`before` / `after` 原样带那一下回包里的两格。回包 `ChapterStructureUndoResponse`（新的 revision、
        还原后的那一份结构，等于 `before`；~~同 AI 采纳的撤回 `RestoreStructureResponse`~~，那一条不回并入下一章那一种）。书在那之后被动过（那几章、它们的节拍、对应正文、同卷的先后，哪一样不再是 `after`）→
        409 `already_modified`，一笔不写。`before` / `after` 不是同一下拆合的前后 → 422 `constraint_violated`（`detail` 是 `not_this_change`），一笔不写。"""
        from .manuscript_structure import chapter_change_application

        application = chapter_change_application(
            body.kind, body.before.model_dump(by_alias=True), body.after.model_dump(by_alias=True),
        )
        return restored_structure(str(selected_package(package)), application)

    # 采纳 / 撤回搬到后端（作者 11-01「按理说AI调用工具不需要走前端，你这样太耦合了」，设计 `docs/ai-decide/design-adopt-on-backend.md` 3.1、
    # 第七节）：卡上「应用」那一路。`decide_proposals`、全自动替身在进程里直接调同一个 `adopt.adopt_items`，不走这两条路由。
    # 只收 `contracts/adopt-on-backend.json` 里的类，别的类一条一条回 `not_on_backend`、一个字不写（前端照旧走自己那条路）。
    # 判过了的结局（采纳成、没采纳成、为什么）一律 200，各条写在 `results` 里；请求体不对 422，别的标签页切了书 409（中间件）。
    @app.post("/change-items/adopt", response_model=None, responses={200: {"model": AdoptResponse}})
    def post_change_items_adopt(body: AdoptBody, package: str | None = None) -> dict[str, Any]:
        from . import adopt as adopt_module
        seen = None if body.seen is None else {item_id: one.model_dump() for item_id, one in body.seen.items()}
        # 一次给了好几条又没带批号：这几条是一起采纳的，后端起一个（单子 order-batch-delete-be）。
        batch_id = body.batchId if body.batchId is not None else (uuid4().hex if len(body.itemIds) > 1 else None)
        return adopt_module.adopt_items(
            str(selected_package(package)), None, body.itemIds, by="author", seen=seen, batch=body.batch, batch_id=batch_id,
        ).public()

    @app.post("/change-items/batches/{batch_id}/undo", response_model=None, responses={200: {"model": AdoptBatchUndoResponse}})
    def post_change_item_batch_undo(batch_id: str, package: str | None = None) -> dict[str, Any]:
        """「撤回这一批」（单子 order-batch-delete-be 第 4 条）：这一趟一起采纳的倒着逐条撤回；撞上撤不回的停在那儿，前面撤回的照旧撤回了（`adopt.undo_batch`）。
        没有这一批 404。"""
        from . import adopt as adopt_module

        try:
            return adopt_module.undo_batch(str(selected_package(package)), batch_id)
        except adopt_module.AdoptBatchNotFound:
            raise NotFoundError("这一批采纳不存在。") from None

    # 撤得回吗（单 35「协作对话管理」：已删除那几轮里已采纳的，撤不回的灰着「已无法撤回」加一句为什么）：同真点「撤回」那一份判法（`adopt._plan_undo`），
    # 只问不写、不拿采纳锁。没有这一条也是 200（`canUndo: false`、`code: missing`）。
    @app.get("/change-items/{item_id}/undo-check", response_model=None, responses={200: {"model": UndoCheck}})
    def get_change_item_undo_check(item_id: str, package: str | None = None) -> dict[str, Any]:
        from . import adopt as adopt_module
        return adopt_module.undo_check(str(selected_package(package)), item_id)

    @app.post("/change-items/{item_id}/undo", response_model=None, responses={200: {"model": UndoResponse}})
    def post_change_item_undo(item_id: str, body: UndoBody | None = None, package: str | None = None) -> dict[str, Any]:
        from . import adopt as adopt_module
        confirm = None if body is None else body.confirmInverted
        return adopt_module.undo_item(str(selected_package(package)), item_id, confirm_inverted=confirm).public()

    # 作者直接改提议（作者 10-15 第 4 条）：存改过的那一份、留 AI 原稿（`originalPayload`），采纳用改过的。只对待处理的。
    @app.patch("/change-items/{item_id}/payload", response_model=None, responses={200: {"model": ChangeItemView}})
    def patch_change_item_payload(
        item_id: str, body: ChangePayloadBody, package: str | None = None
    ) -> dict[str, Any] | JSONResponse:
        from .adopt import book_lock
        from .change_set import update_payload
        selected = str(selected_package(package))
        try:
            # 改的是待处理那一条要写进书的那一份：采纳正在判 / 写它的时候改，写进去的就不是判过的那一份。同上拿采纳锁。
            with book_lock(selected):
                return update_payload(selected, item_id, body.payload)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="change item not found") from exc
        except PayloadNotEditable as exc:
            return JSONResponse(
                status_code=422,
                content={"error": "payload_not_editable", "detail": str(exc)},
            )
        except ProposalNotPending as exc:
            return JSONResponse(status_code=409, content={"error": "not_pending", "detail": str(exc)})
        except BadPayload as exc:
            return JSONResponse(status_code=422, content={"error": "bad_payload", "detail": str(exc)})

    # 恢复 AI 原稿：payload 换回原稿、`editedByAuthor` 回 false、`originalPayload` 回 null；没改过照样 200、什么都不动。
    @app.post("/change-items/{item_id}/payload/reset", response_model=None, responses={200: {"model": ChangeItemView}})
    def post_change_item_payload_reset(item_id: str, package: str | None = None) -> dict[str, Any] | JSONResponse:
        from .adopt import book_lock
        from .change_set import reset_payload
        selected = str(selected_package(package))
        try:
            with book_lock(selected):
                return reset_payload(selected, item_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="change item not found") from exc
        except ProposalNotPending as exc:
            return JSONResponse(status_code=409, content={"error": "not_pending", "detail": str(exc)})

    @app.get("/work", response_model=None, responses={200: {"model": Work}})
    def get_work(
        package: Annotated[str | None, Query(description="Path to a .navelstar package")] = None,
    ) -> dict[str, Any]:
        return load_work(selected_package(package))

    # 推送那一头的两条（设计 docs/ai-decide/design-mcp.md 第四节）：`/events` 是流，`/work/revision` 是断线重连、切回前台时比一次用的小接口
    # （整本 `GET /work` 太重：最大那本书读一次约 80 ms）。
    @app.get("/work/revision", response_model=None, responses={200: {"model": WorkRevisionResponse}})
    def get_work_revision(package: str | None = None) -> dict[str, int]:
        """书现在的 revision 和开着的书的代次：页面拿它和手上的比，变了才整本重读。"""
        return {"revision": read_revision(selected_package(package)), "generation": int(app.state.package_generation)}

    @app.get("/events", response_model=None, include_in_schema=False)
    async def get_events(request: Request) -> StreamingResponse:
        """后台 → 页面的推送（`events.py`）：先 `ready`（代次、revision），再补发 `Last-Event-ID` 之后漏掉的，之后来一条推一条。只推编号，不推内容。"""
        package = app.state.default_package
        revision = None
        if package is not None:
            with suppress(PackageError, sqlite3.Error, OSError):  # 书刚被挪走、打不开：照样连上，revision 空着（页面拿 GET /work 的结果为准）
                revision = await run_in_threadpool(read_revision, package)
        ready = {"generation": int(app.state.package_generation), "revision": revision}
        last_id = parse_last_event_id(request.headers.get("last-event-id") or request.query_params.get("lastEventId"))
        return StreamingResponse(
            event_stream(app.state.events, last_id, ready, request.is_disconnected),
            media_type="text/event-stream",
            headers={"Cache-Control": "no-store", "X-Accel-Buffering": "no"},
        )

    # ~~全局锁定一个开关（`GET` / `PUT /global-lock`）~~：10-26 起是三个模式（作者 10-26，调研报告第十一节；单子 order-be-ai-modes），界面换成
    # 下拉以后前端不再调它，10-27 拿掉（单子 order-fe-ai-modes）。书里那一格 `global_lock` 照旧跟着写（`collab.set_ai_mode`），旧版本程序认它。

    @app.get("/app/version", response_model=None, responses={200: {"model": AppVersionResponse}})
    def get_app_version() -> dict[str, Any]:
        """服务这边是哪一版（单子 order-stale-page-cache）：便携版是版本号（如 `20261113-1a89081`），开发时是 `dev`。页面拿它和自己打包时记下的版本比，
        对不上就是浏览器给的旧页面，刷新一次。"""
        return {"version": app_version()}

    # 本地更新包自动升级（作者 10-27，`backend/updater.py`）：页面打开后读最近一次的结果，作者还没看过就提示一次；关掉提示记成看过了。
    # 结果在运行文件夹的 data/update-result.json（跟人走，不跟书走）；开发时没有这个文件，读出来是 null、记看过什么都不写。
    @app.get("/update/status", response_model=None, responses={200: {"model": UpdateStatus}})
    def get_update_status() -> dict[str, Any]:
        from .settings import app_data_dir
        from .updater import read_result

        found = read_result(app_data_dir())
        if found is None:
            return {"result": None}
        return {"result": {
            "kind": found["kind"], "fromVersion": found["from"], "toVersion": found["to"], "reason": found["reason"],
            "at": found["at"], "seen": found["seen"],
        }}

    @app.post("/update/seen", response_model=None, responses={200: {"model": UpdateSeenResponse}})
    def post_update_seen() -> dict[str, Any]:
        from .settings import app_data_dir
        from .updater import mark_seen

        return {"seen": mark_seen(app_data_dir())}

    @app.get("/ai-mode", response_model=None, responses={200: {"model": AiModeState}})
    def get_ai_mode(package: str | None = None) -> dict[str, Any]:
        """这本书现在是哪一档（作者 10-26：只读锁定 / 允许修改·复核 / 允许修改·连贯；全自动模式是「跑一次」，不在这里）。没换过档的照旧的只读锁定升上来。"""
        return read_ai_mode(selected_package(package))

    @app.put("/ai-mode", response_model=None, responses={200: {"model": AiModeState}})
    def put_ai_mode(body: AiModeBody, package: str | None = None) -> dict[str, Any]:
        """换档：整本书、所有对话一个档。review / continuous 时「允许修改」的子选项跟着记下；只读锁定那一格（`global_lock`）跟着写，旧版本程序认它。
        档真变了记一行换档（对话里「从 A 换到 B」）。还在等批准的交接单不动：换到连贯修改，它们也不会自己开写。回换完的那一份。"""
        return set_ai_mode(selected_package(package), body.mode)

    @app.post("/locks/toggle", response_model=None, responses={200: {"model": LockToggleResponse}})
    def post_lock_toggle(body: LockToggle, package: str | None = None) -> dict[str, Any]:
        """点一下（层次多选那一套，`locks.toggled_locks`）：一个事务里写完，回新的 revision 和这一下之后的显式锁。作者从界面点，不经过 AI。"""
        try:
            return toggle_lock(str(selected_package(package)), body.kind, body.id, body.versionKey)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    @app.exception_handler(CardConstraintError)
    async def card_constraint_handler(_: Any, exc: CardConstraintError) -> JSONResponse:
        return JSONResponse(
            status_code=422, content={"error": "constraint_violated", "detail": str(exc)}
        )

    @app.exception_handler(CardTimePointGoneError)
    async def card_time_point_gone_handler(_: Any, exc: CardTimePointGoneError) -> JSONResponse:
        """卡描述要写进的那个时间点书里没有了（EXP-BATCH8 单 26 · R6）：404，error 名跟卡不在的 `not_found` 分开，前端靠它说清是哪一样不在了。"""
        return JSONResponse(status_code=404, content={"error": "time_point_not_found", "detail": str(exc)})

    @app.post("/concepts", response_model=None, responses={200: {"model": RevisionResponse}})
    def post_concept(body: ConceptCreate, package: str | None = None) -> dict[str, int]:
        return create_concept(str(selected_package(package)), body.model_dump())

    @app.patch("/concepts/{concept_id}", response_model=None, responses={200: {"model": RevisionResponse}})
    def patch_concept(concept_id: str, body: ConceptPatch, package: str | None = None) -> dict[str, int]:
        changes = body.model_dump(exclude_unset=True, exclude={"base"})
        return update_concept(str(selected_package(package)), concept_id, changes, _base_of(body))

    @app.delete("/concepts/{concept_id}", response_model=None, responses={200: {"model": ConceptDeletionResponse}})
    def remove_concept(concept_id: str, tombstone: int = Query(0, ge=0, le=1), package: str | None = None) -> dict[str, Any]:
        return delete_card(str(selected_package(package)), "concept", concept_id, tombstone=bool(tombstone))

    @app.get("/concepts/{concept_id}/delete-impact", response_model=None, responses={200: {"model": ConceptDeleteImpact}})
    def get_concept_delete_impact(concept_id: str, package: str | None = None) -> dict[str, int]:
        return concept_delete_impact(str(selected_package(package)), concept_id)

    @app.post("/relations", response_model=None, responses={200: {"model": RevisionResponse}})
    def post_relation(body: RelationCreate, package: str | None = None) -> dict[str, int]:
        return create_relation(str(selected_package(package)), body.model_dump())

    @app.patch("/relations/{relation_id}", response_model=None, responses={200: {"model": RevisionResponse}})
    def patch_relation(relation_id: str, body: RelationPatch, package: str | None = None) -> dict[str, int]:
        changes = body.model_dump(exclude_unset=True, exclude={"base"})
        return update_relation(str(selected_package(package)), relation_id, changes, _base_of(body))

    @app.delete("/relations/{relation_id}", response_model=None, responses={200: {"model": RelationDeletionResponse}})
    def remove_relation(relation_id: str, tombstone: int = Query(0, ge=0, le=1), package: str | None = None) -> dict[str, Any]:
        return delete_card(str(selected_package(package)), "relation", relation_id, tombstone=bool(tombstone))

    @app.exception_handler(CategoryConflictError)
    async def category_conflict_handler(_: Any, exc: CategoryConflictError) -> JSONResponse:
        return JSONResponse(status_code=409, content={"error": "category_exists", "detail": str(exc)})

    @app.get("/card-categories", response_model=None, responses={200: {"model": CardCategories}})
    def get_card_categories(package: str | None = None) -> dict[str, Any]:
        return load_card_categories(str(selected_package(package)))

    @app.exception_handler(FieldValuesWouldDropError)
    async def field_values_would_drop_handler(_: Any, exc: FieldValuesWouldDropError) -> JSONResponse:
        return JSONResponse(
            status_code=409, content={"error": "field_values_would_drop", "detail": str(exc), "impact": exc.impact}
        )

    @app.post("/card-categories", response_model=None, responses={200: {"model": CardCategoryCreated}})
    def post_card_category(body: CardCategoryCreate, package: str | None = None) -> dict[str, Any]:
        return create_category(
            str(selected_package(package)), body.kind, body.name, body.template, body.description or "",
            [field.model_dump() for field in body.fields or []], category_id=body.id,
        )

    @app.post(
        "/card-categories/{category_id}/fields-impact", response_model=None,
        responses={200: {"model": CardCategoryFieldsImpact}},
    )
    def post_card_category_fields_impact(category_id: str, body: CardCategoryFieldsBody, package: str | None = None) -> dict[str, Any]:
        """把这个分类的字段表换成 `fields`，会清掉几张卡上的值（只算，不写）。删字段 / 删选项的确认框用。"""
        return fields_impact(str(selected_package(package)), category_id, [field.model_dump() for field in body.fields])

    # 先后那一条写在 `/{category_id}` 前面：方法不同（PUT / PATCH）本来就不会认错，写在前面读的人也不用想。
    @app.put("/card-categories/order", response_model=None, responses={200: {"model": RevisionResponse}})
    def put_card_category_order(body: CardCategoryOrder, package: str | None = None) -> dict[str, int]:
        return reorder_categories(str(selected_package(package)), body.kind, body.ids)

    @app.patch("/card-categories/{category_id}", response_model=None, responses={200: {"model": RevisionResponse}})
    def patch_card_category(category_id: str, body: CardCategoryPatch, package: str | None = None) -> dict[str, int]:
        changes = body.model_dump(exclude_unset=True, exclude={"base"})
        return update_category(str(selected_package(package)), category_id, changes, _base_of(body))

    @app.get(
        "/card-categories/{category_id}/delete-impact", response_model=None,
        responses={200: {"model": CardCategoryDeleteImpact}},
    )
    def get_card_category_delete_impact(category_id: str, package: str | None = None) -> dict[str, Any]:
        """删这个分类会怎样：几张卡会变成未分类，其中几张卡上的几格字段值会一起清掉（只算，不写）。删分类确认框用。"""
        return delete_impact(str(selected_package(package)), category_id)

    @app.delete("/card-categories/{category_id}", response_model=None, responses={200: {"model": CardCategoryDeleted}})
    def remove_card_category(category_id: str, package: str | None = None, tombstone: int = Query(0, ge=0, le=1)) -> dict[str, Any]:
        return delete_category(str(selected_package(package)), category_id, tombstone=bool(tombstone))

    @app.put(
        "/cards/{kind}/{card_id}/text", response_model=None,
        responses={200: {"model": RevisionResponse}, 404: {"model": CardTextTargetMissing}},
    )
    def put_card_text(kind: CardKind, card_id: str, body: CardTextBody, package: str | None = None) -> dict[str, int]:
        """写卡描述：`timePointId` 为空写最初那一份，否则整份换掉那个时间点的那一版。卡不在 404 `not_found`；卡在、那个时间点书里已经没有了
        404 `time_point_not_found`（先查卡，两样都不在时说卡不在）；时间点是文件夹 422 `constraint_violated`。"""
        return write_card_text(
            str(selected_package(package)), kind, card_id, time_point_id=body.timePointId, text=body.text, base=_base_of(body),
        )

    @app.put("/cards/{kind}/{card_id}/field-values", response_model=None, responses={200: {"model": RevisionResponse}})
    def put_card_field_values(kind: CardKind, card_id: str, body: CardFieldValuesBody, package: str | None = None) -> dict[str, int]:
        return write_card_field_values(
            str(selected_package(package)), kind, card_id, time_point_id=body.timePointId, values=dict(body.values),
            unset=list(body.unset or []), base=None if body.base is None else body.base.model_dump(),
        )

    @app.delete("/cards/{kind}/{card_id}/snapshots/{time_point_id}", response_model=None, responses={200: {"model": TombstonedRevisionResponse}})
    def remove_card_snapshot(kind: CardKind, card_id: str, time_point_id: str, package: str | None = None, tombstone: int = Query(0, ge=0, le=1)) -> dict[str, Any]:
        return delete_card_snapshot(str(selected_package(package)), kind, card_id, time_point_id, tombstone=bool(tombstone))

    @app.get("/cards/{kind}/{card_id}/existence-impact", response_model=None, responses={200: {"model": CardExistenceImpact}})
    def get_card_existence_impact(kind: CardKind, card_id: str, exists_from: str | None = None, exists_until: str | None = None, package: str | None = None) -> dict[str, int]:
        return card_existence_impact(str(selected_package(package)), kind, card_id, exists_from, exists_until)

    @app.patch("/cards/{kind}/{card_id}/existence", response_model=None, responses={200: {"model": RevisionResponse}})
    def patch_card_existence(kind: CardKind, card_id: str, body: CardExistencePatch, package: str | None = None) -> dict[str, int]:
        return set_card_existence(
            str(selected_package(package)), kind, card_id, body.model_dump(exclude_unset=True, exclude={"base"}), _base_of(body),
        )

    @app.patch("/work", response_model=None, responses={200: {"model": RevisionResponse}})
    def patch_work(body: WorkPatch, package: str | None = None) -> dict[str, int]:
        return update_work_title(str(selected_package(package)), body.title, _base_of(body))

    @app.post("/writing-rules", response_model=None, responses={200: {"model": RevisionResponse}})
    def post_writing_rule(body: WritingRuleCreate, package: str | None = None) -> dict[str, int]:
        return create_writing_rule(
            str(selected_package(package)), body.text, body.id, body.sourceChangeItemId,
            enabled=body.enabled, created_at=body.createdAt, updated_at=body.updatedAt, scope=body.scope,
        )

    @app.patch("/writing-rules/{rule_id}", response_model=None, responses={200: {"model": RevisionResponse}})
    def patch_writing_rule(rule_id: str, body: WritingRulePatch, package: str | None = None) -> dict[str, int]:
        return update_writing_rule(
            str(selected_package(package)), rule_id, body.model_dump(exclude_unset=True, exclude={"base"}), _base_of(body),
        )

    @app.delete("/writing-rules/{rule_id}", response_model=None, responses={200: {"model": TombstonedDeletionResponse}})
    def remove_writing_rule(rule_id: str, package: str | None = None, tombstone: int = Query(0, ge=0, le=1)) -> dict[str, Any]:
        return delete_writing_rule(str(selected_package(package)), rule_id, tombstone=bool(tombstone))

    @app.post("/materials", response_model=None, responses={200: {"model": RevisionResponse}})
    def post_material(body: MaterialCreate, package: str | None = None) -> dict[str, int]:
        return create_material(str(selected_package(package)), body.model_dump())

    @app.patch("/materials/{material_id}", response_model=None, responses={200: {"model": RevisionResponse}})
    def patch_material(material_id: str, body: MaterialPatch, package: str | None = None) -> dict[str, int]:
        return update_material(
            str(selected_package(package)), material_id, body.model_dump(exclude_unset=True, exclude={"base"}), _base_of(body),
        )

    @app.delete("/materials/{material_id}", response_model=None, responses={200: {"model": TombstonedDeletionResponse}})
    def remove_material(material_id: str, package: str | None = None, tombstone: int = Query(0, ge=0, le=1)) -> dict[str, Any]:
        return delete_material(str(selected_package(package)), material_id, tombstone=bool(tombstone))

    @app.put("/materials/order", response_model=None, responses={200: {"model": RevisionResponse}})
    def put_material_order(body: MaterialOrder, package: str | None = None) -> dict[str, int]:
        return reorder_materials(str(selected_package(package)), body.materialIds)

    # 笔记（照上面参考资料那三条；没有排序接口——按最后修改时间排，不手排）。
    @app.post("/notes", response_model=None, responses={200: {"model": RevisionResponse}})
    def post_note(body: NoteCreate, package: str | None = None) -> dict[str, int]:
        return create_note(str(selected_package(package)), body.model_dump())

    @app.patch("/notes/{note_id}", response_model=None, responses={200: {"model": RevisionResponse}})
    def patch_note(note_id: str, body: NotePatch, package: str | None = None) -> dict[str, int]:
        return update_note(str(selected_package(package)), note_id, body.model_dump(exclude_unset=True, exclude={"base"}), _base_of(body))

    @app.delete("/notes/{note_id}", response_model=None, responses={200: {"model": TombstonedDeletionResponse}})
    def remove_note(note_id: str, package: str | None = None, tombstone: int = Query(0, ge=0, le=1)) -> dict[str, Any]:
        return delete_note(str(selected_package(package)), note_id, tombstone=bool(tombstone))

    # 挪一张笔记（照 `PUT /chapters/{id}/location`：挪和改分开——挪不算改了它，`updatedAt` 不动）。
    @app.put("/notes/{note_id}/location", response_model=None, responses={200: {"model": RevisionResponse}})
    def put_note_location(note_id: str, body: NoteLocation, package: str | None = None) -> dict[str, int]:
        return move_note(str(selected_package(package)), note_id, body.folderId)

    # 笔记文件夹：建、改名、挪（照时间轴文件夹，只是没有位置）、删（连里面的一起删，里面有东西先存一份）。
    @app.post("/note-folders", response_model=None, responses={200: {"model": RevisionResponse}})
    def post_note_folder(body: NoteFolderCreate, package: str | None = None) -> dict[str, int]:
        return create_note_folder(str(selected_package(package)), body.model_dump())

    @app.patch("/note-folders/{folder_id}", response_model=None, responses={200: {"model": RevisionResponse}})
    def patch_note_folder(folder_id: str, body: NoteFolderPatch, package: str | None = None) -> dict[str, int]:
        return rename_note_folder(
            str(selected_package(package)), folder_id, body.model_dump(exclude_unset=True, exclude={"base"}), _base_of(body),
        )

    @app.put("/note-folders/{folder_id}/location", response_model=None, responses={200: {"model": RevisionResponse}})
    def put_note_folder_location(folder_id: str, body: NoteFolderLocation, package: str | None = None) -> dict[str, int]:
        return move_note_folder(str(selected_package(package)), folder_id, body.parentId)

    @app.delete("/note-folders/{folder_id}", response_model=None, responses={200: {"model": NoteFolderDeletionResponse}})
    def remove_note_folder(folder_id: str, package: str | None = None, tombstone: int = Query(0, ge=0, le=1)) -> dict[str, Any]:
        return delete_note_folder(str(selected_package(package)), folder_id, tombstone=bool(tombstone))

    @app.post("/volumes", response_model=None, responses={200: {"model": RevisionResponse}})
    def post_volume(body: VolumeCreate, package: str | None = None) -> dict[str, int]:
        return create_volume(str(selected_package(package)), body.model_dump())

    @app.patch("/volumes/{volume_id}", response_model=None, responses={200: {"model": RevisionResponse}})
    def patch_volume(volume_id: str, body: VolumePatch, package: str | None = None) -> dict[str, int]:
        return update_volume(str(selected_package(package)), volume_id, body.title, _base_of(body))

    @app.put("/volumes/order", response_model=None, responses={200: {"model": RevisionResponse}})
    def put_volume_order(body: VolumeOrder, package: str | None = None) -> dict[str, int]:
        return reorder_volumes(str(selected_package(package)), body.volumeIds)

    # `merge=1`：连卷里的章一起交给相邻那一卷（侧栏卷上那颗 ×，作者 09-30）；不带就只删空卷（采纳 AI「删卷」那条路）。
    # 单 31 第一步 ①：作者从界面删的每一样都能带 `?tombstone=1`（墓碑记在协作库，拿回走 `POST /tombstones/{id}/restore`，时间线上一条删除）。
    @app.delete("/volumes/{volume_id}", response_model=None, responses={200: {"model": TombstonedRevisionResponse}})
    def remove_volume(
        volume_id: str,
        package: str | None = None,
        merge: int = Query(0, ge=0, le=1),
        tombstone: int = Query(0, ge=0, le=1),
    ) -> dict[str, Any]:
        return delete_volume(str(selected_package(package)), volume_id, merge_chapters=bool(merge), tombstone=bool(tombstone))

    @app.post("/chapters", response_model=None, responses={200: {"model": RevisionResponse}})
    def post_chapter(body: ChapterCreate, package: str | None = None) -> dict[str, int]:
        return create_chapter(str(selected_package(package)), body.model_dump())

    @app.post("/chapters/merge", response_model=None, responses={200: {"model": ChapterStructureChange}})
    def post_chapter_merge(body: ChapterMergeBody, package: str | None = None) -> dict[str, Any]:
        return merge_chapters(str(selected_package(package)), body.chapterIds, body.keepChapterId)

    @app.post("/chapters/{chapter_id}/split", response_model=None, responses={200: {"model": ChapterStructureChange}})
    def post_chapter_split(chapter_id: str, body: ChapterSplitBody, package: str | None = None) -> dict[str, Any]:
        """拆分内容独立成章（作者 11-12 拆章重做；合同 contracts/structure-ops.json `chapterSplit`）。只拆在两段之间；拆在节拍中间时带了
        `newBeatId` 就把那一拍拆成两段。撤销把回包的 `before` / `after` 带给 `POST /chapters/structure-undo`（kind `chapterSplit`）。"""
        return split_chapter(
            str(selected_package(package)), chapter_id, body.offset, body.newChapterId, body.newTitle, body.newBeatId,
        )

    @app.post(
        "/chapters/{chapter_id}/split-into-next", response_model=None,
        responses={200: {"model": ChapterSplitIntoNextChange}, 409: {"model": NoNextChapter}},
    )
    def post_chapter_split_into_next(chapter_id: str, body: ChapterSplitIntoNextBody, package: str | None = None) -> dict[str, Any]:
        """拆分内容并入下一章（作者 11-12 拆章重做；合同 contracts/structure-ops.json `chapterSplitIntoNext`）：`offset` 之后的正文挪到全书顺序的
        下一章开头（可以是下一卷第一章），两章正文、节拍、对应正文一个事务改完。全书最后一章 409 `no_next_chapter`。撤销把回包的 `before` /
        `after` 带给 `POST /chapters/structure-undo`（kind `chapterSplitIntoNext`）。"""
        return split_into_next(str(selected_package(package)), chapter_id, body.offset, body.newBeatId)

    @app.post("/beats/merge", response_model=None, responses={200: {"model": BeatStructureChange}})
    def post_beat_merge(body: BeatMergeBody, package: str | None = None) -> dict[str, Any]:
        return merge_beats(str(selected_package(package)), body.beatIds, body.keepBeatId)

    @app.post("/beats/{beat_id}/split", response_model=None, responses={200: {"model": BeatStructureChange}})
    def post_beat_split(beat_id: str, body: BeatSplitBody, package: str | None = None) -> dict[str, Any]:
        return split_beat(str(selected_package(package)), beat_id, body.offset, body.newBeatId, body.newTitle)

    @app.get("/chapters/{chapter_id}/delete-impact", response_model=None, responses={200: {"model": ChapterDeleteImpact}})
    def get_chapter_delete_impact(chapter_id: str, package: str | None = None) -> dict[str, int]:
        return chapter_delete_impact(selected_package(package), chapter_id)

    @app.delete("/chapters/{chapter_id}", response_model=None, responses={200: {"model": ChapterCascadeDeletionResponse}})
    def remove_chapter(
        chapter_id: str,
        package: str | None = None,
        tombstone: int = Query(0, ge=0, le=1),
    ) -> dict[str, Any]:
        return delete_chapter(str(selected_package(package)), chapter_id, tombstone=bool(tombstone))

    @app.patch("/chapters/{chapter_id}", response_model=None, responses={200: {"model": RevisionResponse}})
    def patch_chapter(chapter_id: str, body: ChapterPatch, package: str | None = None) -> dict[str, Any]:
        return update_chapter(
            str(selected_package(package)), chapter_id, body.model_dump(exclude_unset=True, exclude={"base"}), _base_of(body),
        )

    @app.put("/chapters/{chapter_id}/location", response_model=None, responses={200: {"model": RevisionResponse}})
    def put_chapter_location(chapter_id: str, body: ChapterLocation, package: str | None = None) -> dict[str, int]:
        return relocate_chapter(str(selected_package(package)), chapter_id, volume_id=body.volumeId, ordered_sibling_ids=body.orderedSiblingIds)

    # 422 不另声明模型：声明了 FastAPI 就不再给这条记参数校验那一种 422（HTTPValidationError），可那一种照样会回。invalid_beat_ranges 那一种写在
    # `ChapterTextBody.beatRanges` 的说明和合同 `contracts/text-with-ranges.json` 里。
    @app.put("/chapters/{chapter_id}/text", response_model=None, responses={200: {"model": RevisionResponse}})
    def put_chapter_text(
        chapter_id: str, body: ChapterTextBody, package: str | None = None
    ) -> dict[str, Any]:
        ranges = None if body.beatRanges is None else [item.model_dump() for item in body.beatRanges]
        return _manuscript.save_chapter_text(str(selected_package(package)), chapter_id, body.text, ranges, _base_of(body))

    @app.put("/volumes/{volume_id}/outline", response_model=None, responses={200: {"model": RevisionResponse}})
    def put_volume_outline(
        volume_id: str, body: OutlineBody, package: str | None = None
    ) -> dict[str, Any]:
        return _manuscript.save_outline(str(selected_package(package)), "volume", volume_id, body.text, _base_of(body))

    @app.put("/chapters/{chapter_id}/outline", response_model=None, responses={200: {"model": RevisionResponse}})
    def put_chapter_outline(
        chapter_id: str, body: OutlineBody, package: str | None = None
    ) -> dict[str, Any]:
        return _manuscript.save_outline(str(selected_package(package)), "chapter", chapter_id, body.text, _base_of(body))

    @app.post("/chapters/{chapter_id}/beats", response_model=None, responses={200: {"model": RevisionResponse}})
    def post_beat(chapter_id: str, body: BeatBody, package: str | None = None) -> dict[str, Any]:
        return _manuscript.create_beat(
            str(selected_package(package)), chapter_id, body.model_dump()
        )

    @app.patch("/beats/{beat_id}", response_model=None, responses={200: {"model": RevisionResponse}})
    def patch_beat(beat_id: str, body: BeatPatch, package: str | None = None) -> dict[str, Any]:
        return _manuscript.update_beat(
            str(selected_package(package)), beat_id, body.model_dump(exclude_unset=True, exclude={"base"}), _base_of(body),
        )

    @app.delete("/beats/{beat_id}", response_model=None, responses={200: {"model": BeatDeletionResponse}})
    def remove_beat(
        beat_id: str,
        package: str | None = None,
        tombstone: int = Query(0, ge=0, le=1),
    ) -> dict[str, Any]:
        return _manuscript.delete_beat(str(selected_package(package)), beat_id, tombstone=bool(tombstone))

    @app.put("/chapters/{chapter_id}/beats/order", response_model=None, responses={200: {"model": RevisionResponse}})
    def put_beat_order(
        chapter_id: str, body: BeatOrder, package: str | None = None
    ) -> dict[str, Any]:
        return _manuscript.reorder_beats(str(selected_package(package)), chapter_id, body.beatIds)

    @app.put("/chapters/{chapter_id}/beat-ranges", response_model=None, responses={200: {"model": RevisionResponse}})
    def put_beat_ranges(
        chapter_id: str, body: BeatRanges, package: str | None = None
    ) -> dict[str, Any]:
        return _manuscript.update_beat_ranges(
            str(selected_package(package)),
            chapter_id,
            [item.model_dump() for item in body.ranges],
        )

    @app.post("/story-lines", response_model=None, responses={200: {"model": RevisionResponse}})
    def post_story_line(data: StoryLineCreate, package: str | None = None) -> dict[str, Any]:
        return create_story_line(selected_package(package), data.model_dump())

    @app.patch("/story-lines/{line_id}", response_model=None, responses={200: {"model": RevisionResponse}})
    def patch_story_line(
        line_id: str, data: StoryLinePatch, package: str | None = None
    ) -> dict[str, Any]:
        return update_story_line(
            selected_package(package), line_id, data.model_dump(exclude_unset=True, exclude={"base"}), _base_of(data),
        )

    @app.post(
        "/story-lines/{line_id}/fields-impact", response_model=None,
        responses={200: {"model": StoryLineFieldsImpact}},
    )
    def post_story_line_fields_impact(line_id: str, body: StoryLineFieldsBody, package: str | None = None) -> dict[str, Any]:
        """把这条线的节点模板换成 `fields`，会清掉几个节点上的值（只算，不写）。删字段 / 删选项的确认框用（C2 B 步）。"""
        return story_line_fields_impact(selected_package(package), line_id, [field.model_dump() for field in body.fields])

    @app.get("/story-lines/{line_id}/delete-impact", response_model=None, responses={200: {"model": StoryLineDeleteImpact}})
    def get_story_line_delete_impact(line_id: str, package: str | None = None) -> dict[str, int]:
        return story_line_delete_impact(selected_package(package), line_id)

    @app.delete("/story-lines/{line_id}", response_model=None, responses={200: {"model": TombstonedDeletionResponse}})
    def remove_story_line(line_id: str, package: str | None = None, tombstone: int = Query(0, ge=0, le=1)) -> dict[str, Any]:
        return delete_story_line(selected_package(package), line_id, tombstone=bool(tombstone))

    @app.put("/story-lines/order", response_model=None, responses={200: {"model": RevisionResponse}})
    def put_story_line_order(
        data: StoryLineOrder, package: str | None = None
    ) -> dict[str, Any]:
        return reorder_story_lines(selected_package(package), data.lineIds)

    @app.post("/plan-nodes", response_model=None, responses={200: {"model": RevisionResponse}})
    def post_plan_node(data: PlanNodeCreate, package: str | None = None) -> dict[str, Any]:
        return create_plan_node(selected_package(package), data.model_dump())

    @app.patch("/plan-nodes/{node_id}", response_model=None, responses={200: {"model": RevisionResponse}})
    def patch_plan_node(
        node_id: str, data: PlanNodePatch, package: str | None = None
    ) -> dict[str, Any]:
        return update_plan_node(
            selected_package(package), node_id, data.model_dump(exclude_unset=True, exclude={"base"}), _base_of(data),
        )

    @app.delete("/plan-nodes/{node_id}", response_model=None, responses={200: {"model": PlanDeletionResponse}})
    def remove_plan_node(node_id: str, tombstone: int = Query(0, ge=0, le=1), package: str | None = None) -> dict[str, Any]:
        return delete_plan_node(selected_package(package), node_id, tombstone=bool(tombstone))

    @app.post("/plan-nodes/{node_id}/move", response_model=None, responses={200: {"model": RevisionResponse}})
    def post_plan_node_move(
        node_id: str, data: PlanNodeMove, package: str | None = None
    ) -> dict[str, Any]:
        # 换上级、换位置、换线一步完成（大纲里的缩进 / 提级 / 拖动，CONTROL 10-06）。
        return move_plan_node(selected_package(package), node_id, data.lineId, data.parentId, data.afterId)

    @app.put("/story-lines/{line_id}/node-order", response_model=None, responses={200: {"model": RevisionResponse}})
    def put_node_order(
        line_id: str, data: PlanNodeOrder, package: str | None = None
    ) -> dict[str, Any]:
        return reorder_plan_nodes(selected_package(package), line_id, data.parentId, data.nodeIds)

    @app.post("/plan-nodes/{node_id}/text-refs", response_model=None, responses={200: {"model": RevisionResponse}})
    def post_text_ref(
        node_id: str, data: TextRefCreate, package: str | None = None
    ) -> dict[str, Any]:
        return create_text_ref(selected_package(package), node_id, data.domain_data())

    @app.patch("/text-refs/{ref_id}", response_model=None, responses={200: {"model": RevisionResponse}})
    def patch_text_ref(
        ref_id: str, data: TextRefPatch, package: str | None = None
    ) -> dict[str, Any]:
        return update_text_ref(selected_package(package), ref_id, data.domain_data(), data.base_data())

    @app.delete("/text-refs/{ref_id}", response_model=None, responses={200: {"model": TextRefDeletionResponse}})
    def remove_text_ref(ref_id: str, tombstone: int = Query(0, ge=0, le=1), package: str | None = None) -> dict[str, Any]:
        return delete_text_ref(selected_package(package), ref_id, tombstone=bool(tombstone))

    @app.put("/plan-nodes/{node_id}/text-refs/order", response_model=None, responses={200: {"model": RevisionResponse}})
    def put_text_ref_order(
        node_id: str, data: TextRefOrder, package: str | None = None
    ) -> dict[str, Any]:
        return reorder_text_refs(selected_package(package), node_id, data.textRefIds)

    @app.post("/time-nodes", response_model=None, responses={200: {"model": RevisionResponse}})
    def post_time_node(body: TimeNodeCreate, package: str | None = None) -> dict[str, int]:
        selected = selected_package(package)
        return create_time_node(
            selected,
            node_id=body.id,
            kind=body.kind,
            parent_id=body.parentId,
            position=body.position,
            title=body.title,
            description=body.description,
        )

    @app.patch("/time-nodes/{node_id}", response_model=None, responses={200: {"model": RevisionResponse}})
    def patch_time_node(
        node_id: str, body: TimeNodePatch, package: str | None = None
    ) -> dict[str, int]:
        return update_time_node(
            selected_package(package), node_id, title=body.title, description=body.description, base=_base_of(body),
        )

    # 挪时间点会让设定卡的在场区间颠倒（EXP-BATCH3 单 10 · T6）：会颠倒、作者没确认（`confirmInverted` 没盖住）的，409 `card_existence_inverts`
    # 带那几张卡，书不动；挪之前前端先问 `GET …/location-impact`。
    @app.put(
        "/time-nodes/{node_id}/location", response_model=None,
        responses={200: {"model": RevisionResponse}, 409: {"model": CardExistenceInvertedRefusal}},
    )
    def put_time_node_location(
        node_id: str, body: TimeNodeLocation, package: str | None = None
    ) -> Any:
        try:
            return relocate_time_node(
                selected_package(package),
                node_id,
                parent_id=body.parentId,
                ordered_sibling_ids=body.orderedSiblingIds,
                confirm_inverted=body.confirmInverted,
            )
        except CardExistenceInverted as exc:
            return JSONResponse(status_code=409, content={"error": "card_existence_inverts", "detail": str(exc), "cards": exc.cards})

    # 照这一份最终先后（同 `PUT …/location` 的两格）挪以后，在场区间会颠倒的那几张卡（EXP-BATCH3 单 10 · T6，照 `…/existence-impact` 那一种只问
    # 不写）：前端挪之前问，有就弹确认，作者确认了才带 `confirmInverted` 去挪。`parentId` 不带 = 最上层。
    @app.get(
        "/time-nodes/{node_id}/location-impact", response_model=None,
        responses={200: {"model": TimeNodeLocationImpact}},
    )
    def get_time_node_location_impact(
        node_id: str, orderedSiblingIds: Annotated[list[str], Query()], parentId: str | None = None, package: str | None = None,
    ) -> dict[str, Any]:
        return location_impact(
            selected_package(package), node_id, parent_id=parentId, ordered_sibling_ids=orderedSiblingIds,
        )

    @app.post("/time-nodes/{node_id}/dissolve", response_model=None, responses={200: {"model": TombstonedRevisionResponse}})
    def post_time_node_dissolve(node_id: str, package: str | None = None, tombstone: int = Query(0, ge=0, le=1)) -> dict[str, Any]:
        return dissolve_folder(selected_package(package), node_id, tombstone=bool(tombstone))

    # 解散的反过来（H 单）：一个事务里照原 id、名字、说明、位置把分组建回来，再把原来的孩子按原先后挪回去。时间轴已经不是解散之后那个
    # 样子（id 又被占了、上级不在了、孩子不在那一格连着、先后不一样）就 409 `regroup_mismatch`，一笔都不写。
    @app.post("/time-nodes/{node_id}/regroup", response_model=None, responses={200: {"model": RevisionResponse}})
    def post_time_node_regroup(node_id: str, body: TimeNodeRegroup, package: str | None = None) -> dict[str, int]:
        return regroup_folder(
            selected_package(package), node_id, parent_id=body.parentId, position=body.position,
            title=body.title, description=body.description, child_ids=body.childIds,
        )

    @app.get("/time-nodes/{node_id}/delete-impact", response_model=None, responses={200: {"model": DeleteImpact}})
    def get_time_node_impact(node_id: str, package: str | None = None) -> dict[str, int]:
        return time_node_impact(selected_package(package), node_id)

    @app.delete("/time-nodes/{node_id}", response_model=None, responses={200: {"model": CascadeDeletionResponse}})
    def remove_time_node(node_id: str, tombstone: int = Query(0, ge=0, le=1), package: str | None = None) -> dict[str, Any]:
        return delete_time_node(selected_package(package), node_id, tombstone=bool(tombstone))

    # 外面的 AI 工具经 MCP 连进来（作者 11-25 / 11-26，设计 docs/ai-decide/design-mcp.md 第一节，`mcp_server.py`）：`/mcp` 一条精确路由，排在静态页兜底
    # 那一条之前；会话管理器跟着 `reopen_last_package` 起停。
    install_mcp(app)
    # 放在所有接口之后：兜底的那条只接住接口都不认识的 GET。
    web_root = _portable_web_dir(web_dir)
    if web_root is not None:
        _serve_web(app, web_root)
    # 页面钥匙（`page_key.py`，作者 11-26 定「挡」）：写接口、会交出密钥的读接口只认网页；排在 `LoopbackOnly` 里面一层（外来 Host / Origin 先被那一道拒）。
    app.add_middleware(PageKeyGate)
    # 最后一个 add（Starlette 后 add 的在外层）：排在 `_StripApiPrefix` 外面，接口、静态页面、404 都先过它（`request_source.py`）。
    app.add_middleware(LoopbackOnly)
    return app


def main() -> None:
    import uvicorn

    parser = argparse.ArgumentParser(description="Serve a NavelStar package")
    parser.add_argument("package", nargs="?", type=Path, help="path ending in .navelstar")
    parser.add_argument("--host", default="127.0.0.1")
    parser.add_argument("--port", default=8000, type=int)
    args = parser.parse_args()
    uvicorn.run(create_app(args.package), host=args.host, port=args.port)


app = create_app()

if __name__ == "__main__":
    main()
