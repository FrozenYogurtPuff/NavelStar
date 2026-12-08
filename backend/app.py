"""FastAPI application factory. Package path remains request/runtime state."""

from __future__ import annotations

import argparse
import asyncio
import gc
import json
import logging
import os
import re
import sqlite3
from collections.abc import AsyncIterator, Callable, Mapping
from contextlib import asynccontextmanager, suppress
from email.utils import parsedate
from pathlib import Path
from typing import Annotated, Any, Literal, cast, get_args
from urllib.parse import quote
from uuid import uuid4

from fastapi import Body, Depends, FastAPI, HTTPException, Query, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, Field, model_validator
from starlette.background import BackgroundTask
from starlette.concurrency import run_in_threadpool
from starlette.staticfiles import NotModifiedResponse

from . import agent as _agent
from . import auto_backup, auto_retry, autosave, base_check
from . import book_replace as _book_replace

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
from .book_replace import (
    BookReplaceBody,
    BookReplaceMissing,
    BookReplacePreview,
    BookReplaceQuery,
    BookReplaceResult,
    BookReplaceStale,
    BookReplaceUndone,
)
from .card_categories import (
    CategoryConflictError,
    CategoryConstraintError,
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
    CollaborationNotFound,
    InvalidCollaborationHistoryError,
    RoundStillRunning,
    delete_round,
    delete_thread,
    load_thread,
    read_ai_mode,
    set_ai_mode,
)
from .context_length import MAX_CONTEXT_WINDOW, MIN_CONTEXT_WINDOW
from .data_migration import (
    MigrationRefused,
    app_changelog,
    app_version,
    begin_upload,
    cancel_import,
    checked_works_root,
    commit_import,
    discard_upload,
    fetch_export,
    one_at_a_time,
    prepare_export,
    stage_import,
)
from .events import Broadcaster
from .events import parse_last_id as parse_last_event_id
from .events import stream as event_stream
from .field_templates import FieldTemplateError
from .history import (
    ITEM_SOURCES,
    MAX_ITEM_ID_LENGTH,
    MAX_ITEM_IDS,
    SERVER_LABEL_SOURCES,
    HistoryConstraintError,
    HistorySource,
    InvalidSnapshotError,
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
    DuplicateIdError,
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
from .manuscript_export import export_manuscript_text
from .manuscript_structure import (
    NoNextChapterError,
    merge_beats,
    merge_chapters,
    split_beat,
    split_chapter,
    split_into_next,
)
from .materials import (
    MaterialConstraintError,
    create_material,
    delete_material,
    reorder_materials,
    update_material,
    update_work_title,
)
from .mcp_server import install as install_mcp
from .notes import (
    NoteConstraintError,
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
from .package_transfer import ExportChoice, PendingModelSettings, export_package, export_parts
from .page_key import PageKeyGate
from .plan import (
    DuplicatePlanIdError,
    PlanConstraintError,
    WriteBusyError,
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
    AdoptResult,
    AiModeState,
    AppChangelogResponse,
    AppVersionResponse,
    BackupRootResponse,
    BackupRunResponse,
    BatchDeletionImpactResponse,
    BatchDeletionKind,
    BatchDeletionResponse,
    BatchDeletionRestoreResponse,
    BeatDeletionResponse,
    BeatStructureChange,
    BeatTextRange,
    BookMap,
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
    CollabDeleteResponse,
    CompactionStarted,
    CompactionUndone,
    ConceptDeleteImpact,
    ConceptDeletionResponse,
    DataExportPrepared,
    DataImportCancelled,
    DataImported,
    DataImportSummary,
    DeleteImpact,
    IndexedNameDetail,
    IndexedNameList,
    LedgerThreadList,
    LockToggleResponse,
    McpConnectionResponse,
    McpRefusedCall,
    ModelSettingsResponse,
    NoNextChapter,
    NoteFolderDeletionResponse,
    OpenThreadState,
    OrganizerChapters,
    OrganizerStatus,
    PackageListResponse,
    PackageNameResponse,
    PackageSelectionResponse,
    PersonaCreatedResponse,
    PersonaSettingsResponse,
    PlanDeletionResponse,
    ProfileDeletedResponse,
    ProviderModelsResponse,
    RejectVersionsResponse,
    RelationDeletionResponse,
    ResponseModel,
    RestoreRemovedResponse,
    RestoreStructureResponse,
    RevisionResponse,
    SamplePackageResponse,
    SearchResults,
    SettingsSavedResponse,
    SkillDetailResponse,
    SkillListResponse,
    SkillSummary,
    StoryLineDeleteImpact,
    StoryLineFieldsImpact,
    StructureAlreadyModified,
    TextRefDeletionResponse,
    ThreadLength,
    ThreadSourceView,
    ThreadSummaryView,
    TimeNodeLocationImpact,
    TombstonedDeletionResponse,
    TombstonedRevisionResponse,
    TombstoneView,
    TxtImportResponse,
    TxtPreviewResponse,
    UndoResponse,
    UpdateSeenResponse,
    UpdateStatus,
    WordExtractResponse,
    Work,
    WorkRevisionResponse,
    WorksRootResponse,
)
from .sample_book import open_sample_book
from .search import DEFAULT_SEARCH_LIMIT, MAX_SEARCH_RESULTS, search_work
from .settings import (
    ModelUnavailableError,
    backup_root,
    backup_root_setting,
    clear_last_package,
    last_package_generation,
    mcp_confirm_elicit,
    mcp_key,
    rotate_mcp_key,
    save_backup_root,
    save_last_package,
    save_works_root,
    set_mcp_confirm_elicit,
    user_settings,
    works_root,
    works_root_missing_detail,
    works_root_setting,
    works_root_source,
)
from .skills import (
    SkillNotFound,
    SkillNotToggleable,
    set_skill_enabled,
    skill_detail,
    skills_listing,
)
from .storage import (
    CURRENT_SCHEMA_VERSION,
    PACKAGE_SUFFIX,
    FutureSchemaError,
    NotFoundError,
    PackageError,
    PackageNotFoundError,
    create_package,
    load_package_detail,
    load_work,
    load_writing_rules,
    open_package,
    package_db_path,
    package_names,
    package_schema_version,
    read_revision,
)
from .take_back import take_back_chapter
from .timeline import (
    CardExistenceInverted,
    DuplicateTimeNodeError,
    TimeNodeConstraintError,
    TimeNodeNotFoundError,
    TimeNodeRegroupMismatch,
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
    PreviewTextMissingError,
    has_loose_chapters,
    import_manuscript,
    place_in_book,
)
from .writing_rules import create_writing_rule, delete_writing_rule, update_writing_rule


class TextBody(StrictRequest):
    text: str


class TextBase(StrictRequest):
    text: str


class OutlineBody(StrictRequest):
    """`PUT /chapters/{id}/outline`、`PUT /volumes/{id}/outline`：整格换掉章纲 / 卷纲。"""

    text: str
    base: TextBase | None = Field(default=None, description=BASE_DESCRIPTION)


class PackageNameBody(StrictRequest):
    name: str


class ModelSettingsTokenBody(StrictRequest):
    """`POST /packages/import/model-settings`（单 34）：导入回包里给的那个领取码。"""

    token: str = Field(min_length=1)


class ExportPart(ResponseModel):
    key: Literal["core", "collab", "deletedCollab", "history", "index", "modelSettings"] = Field(
        description="core 正文和设定（必带）/ collab 协作对话（显示中、已归档的）/ deletedCollab 已删除的协作对话 / history 历史版本 / index 索引 / modelSettings 模型设置")
    bytes: int = Field(description="这一样进包之前多大（字节，没压缩）；协作对话那两样是拿副本真删一遍量的，别的是盘上的文件大小。")
    required: bool = Field(description="必带（灰着不能取消）：只有 core。")
    default_included: bool = Field(description="缺省勾不勾（exp 建议：协作对话勾、已删除的不勾、历史勾、索引勾、模型设置不勾）。")


class ModelSettingsCount(ResponseModel):
    profiles: int = Field(description="这台电脑上（导出时）/ 包里（导入时）几个模型档案。")
    with_key: int = Field(description="其中几个带着 API 密钥。")


class ExportParts(ResponseModel):
    """导出前那一问（`GET /packages/export/parts`，单 34）：每一样多大；模型设置那一样另说几个档案、几个带密钥——不回任何一格的内容。"""

    parts: list[ExportPart]
    model_settings: ModelSettingsCount


class ImportedModelSettingsOffer(ModelSettingsCount):
    token: str = Field(description="作者点了「加进来」时交回 `POST /packages/import/model-settings` 的领取码；只在这个进程里、30 分钟内、用一次。")


class PackageImported(ResponseModel):
    imported: bool
    generation: int | None = Field(
        default=None,
        description="导进开着的那一本以后的新代次（同切书加一；导进别的那本不加，是 null）。页面记下它，别的标签页手里的旧代次再写被挡下（单子 order-fix-readonly-import）。")
    model_settings: ImportedModelSettingsOffer | None = Field(
        description="包里带着模型设置：几个档案、几个带密钥、领取码（单 34，先问作者、点了才加）；没带是 null。")


class ModelSettingsExpired(ResponseModel):
    error: Literal["model_settings_expired"]
    detail: str


class ImportedModelSettingsAdded(ResponseModel):
    added: int = Field(description="加了几个档案。")
    renamed: int = Field(description="其中几个和这台电脑上的档案同 id，换了新 id（名字照旧，已有的一个不动）。")
    choices: list[Literal["agent", "organizer", "writer"]] = Field(
        description="补上了哪几个选择（对话 / 索引 / 正文模型）：只补这台电脑上还空着的那几格。")


class WorksRootBody(StrictRequest):
    worksRoot: str


class BackupRootBody(StrictRequest):
    backupRoot: str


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


class TitleBase(StrictRequest):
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


class ProviderSettingsBody(StrictRequest):
    baseUrl: str
    apiKey: str | None = None
    enabledModels: list[str] = Field(default_factory=list)
    profileId: str
    name: str | None = None
    keyless: bool = False
    # 协议（作者 10-05）。存档时不给就保留这一档原来的、新建的档就是 openai；拉模型列表时给的是编辑里还没存的草稿，不给就用存着的。
    protocol: Literal["openai", "anthropic", "gemini"] | None = None


class ProviderProfileRenameBody(StrictRequest):
    name: str


class ProviderEnabledBody(StrictRequest):
    enabled: bool


class ContextWindowBody(StrictRequest):
    """`PUT /settings/provider/profiles/{profile_id}/context-window`（单 33 第一步 ②）：这一档里哪个模型（同 `enabledModels` 里那一个名字），
    能接多长（token）；`null` 清掉。"""

    model: str = Field(min_length=1)
    tokens: int | None = Field(ge=MIN_CONTEXT_WINDOW, le=MAX_CONTEXT_WINDOW)


class SkillEnabledBody(StrictRequest):
    enabled: bool


class PersonaBody(StrictRequest):
    """新建 / 编辑一个人设（`persona.checked_fields`）：名称、人设描述两格都给。前后空白去掉再核：空着、名称超上限 422 `invalid_persona`（合同 `settings.limits`；人设描述不设上限）。"""

    name: str
    description: str


class PersonaEnabledBody(StrictRequest):
    enabled: bool


class McpConfirmBody(StrictRequest):
    """外部 AI 工具采纳 / 批准交接单前是否要求客户端弹框确认（全局开关）。"""

    confirmElicit: bool


class PersonaActiveBody(StrictRequest):
    """选用哪一个；`null` = 不用任何一个。"""

    activeId: str | None


class PersonaModelBody(StrictRequest):
    """改写用哪一个模型（作者 11-12 补，认法同 `PUT /settings/writer`）：档案 id + 模型名，或者限定名（`档案 id:模型名`）放在 `model`；`model` 空着 /
    `null` = 不指定，改写用这一轮的对话模型。"""

    profileId: str | None = None
    model: str | None = None


class PersonaShowOriginalBody(StrictRequest):
    """「未改写完成前显示原文」（作者 11-12，单子 order-persona-3）：格名同 `GET /settings/personas` 回包里那一格。"""

    showOriginalWhileRewriting: bool


class AgentSettingsBody(StrictRequest):
    profileId: str | None = None
    profileName: str | None = None
    model: str | None = None
    # 五档（`settings.REASONING_EFFORTS`，合同 contracts/model-settings.json）。~~`"none"`~~ 不再收：界面上没有这一档了，存着
    # 的旧 `"none"` 读的时候当 `low`（`settings.effective_reasoning_effort`）。`null` 照旧收（读的时候当 `medium`）。
    reasoningEffort: Literal["low", "medium", "high", "xhigh", "max"] | None = None


class OrganizerSettingsBody(StrictRequest):
    """索引模型（`settings.write_organizer`）。`model` 空着 = 不指定、不整理；思考深度 `null` = 不指定（那一格不发）。"""
    profileId: str | None = None
    model: str | None = None
    reasoningEffort: Literal["low", "medium", "high", "xhigh", "max"] | None = None


class WriterSettingsBody(StrictRequest):
    """正文模型（`settings.write_writer`）。`model` 空着 = 不指定（交接写正文时用这一轮的对话模型）；思考深度 `null` = 不指定（那一格不发）。"""
    profileId: str | None = None
    model: str | None = None
    reasoningEffort: Literal["low", "medium", "high", "xhigh", "max"] | None = None


# ~~class CollaborationSettingsBody~~（`PUT /settings/collaboration` 的「超时时间」「跨章超过超时时间时直接开新对话」）：作者 11-10「取消这个设定，只要用户
# 不换对话，就应该永远在这个对话里」（EXP-BATCH13 单 32），整条路由拿掉了，见 `settings.LEGACY_COLLAB_THREAD_KEYS`。


class OpenThreadBody(StrictRequest):
    """`PUT /agent/open-thread`（单 32）：记下开着哪条对话。`kind` 是 thread（带 `threadId`）/ list（停在对话目录）/ new（一条还没说过话的新对话）。"""

    kind: Literal["thread", "list", "new"]
    threadId: str | None = None


class ManuscriptImportBody(StrictRequest):
    text: str
    filename: str | None = None
    overrides: dict[int, Literal["volume", "chapter", "prose"]] = Field(default_factory=dict)


class ManuscriptPreviewBody(StrictRequest):
    text: str | None = None
    textHash: str | None = None
    filename: str | None = None
    overrides: dict[int, Literal["volume", "chapter", "prose"]] = Field(default_factory=dict)

    @model_validator(mode="after")
    def require_text_or_hash(self) -> ManuscriptPreviewBody:
        if self.text is None and self.textHash is None:
            raise ValueError("text or textHash is required")
        if self.text is not None and self.textHash is not None:
            raise ValueError("text and textHash are mutually exclusive")
        return self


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


class AgentToolCall(ResponseModel):
    name: str
    args: dict[str, Any] | None
    result: Any


class AgentSegment(ResponseModel):
    kind: Literal["thinking", "tool", "text"]
    text: str | None = None
    name: str | None = None
    args: dict[str, Any] | None = None
    result: Any = None
    call_id: str | None = None


class AgentForcedSkill(ResponseModel):
    """这一轮作者在「上下文」里点名直接带上的一项技能（作者 10-10）。"""

    id: str
    name: str


class AgentRoundQuote(ResponseModel):
    """这一轮作者那句话引用的上文那一块（作者 10-11）：气泡顶上那一条引用块，点了跳回上文。

    `kind`：`card` 指一条提议（`targetId` 是它的 id），`direction` 指一次 `offer_directions`（`targetId` 是那一次的工具调用 id）。
    `label` 是存下时的那几个字（卡以后改名也照旧显示当时的）。`choice` 只给 `direction`：点的是哪一个方向的 id，「其他：我自己说」是 `null`。
    """

    kind: Literal["card", "direction"]
    target_id: str
    label: str
    choice: str | None


class AgentRoundMention(ResponseModel):
    """作者那句话里用 @ 点名的一样（作者 11-21，单子 order-mention-link；合同 `contracts/round-mentions.json`）：气泡上那一截画成带图标的链接，点了
    打开那一样。

    `kind` 是哪一类，`targetId` 是那一样的 id，`label` 是存下时的名字（以后改名也照旧显示当时的）。`start` / `end` 是 `userMessage` 里那一截的
    UTF-16 下标（左闭右开，含「@」，那一截就是「@」+ `label`）。
    """

    kind: Literal["concept", "relation", "chapter", "planNode", "material", "note"]
    target_id: str
    label: str
    start: int
    end: int


class AgentRoundUsage(ResponseModel):
    """这一轮用了多少（`collab.round_usage`，作者 2026-10-15：气泡最下面那一行 ↑ ↓ token、缓存、耗时、TPS）。

    token 那四格 `null` = 不知道（服务商 / 中转没回），不是 0，界面上不画那一格。`elapsedMs` 从收到这一轮到存下；`firstTokenMs` 到模型吐出第一块，
    没吐过是 `null`。`tps` = 输出 token ÷ 出字那一段（首字到结束），不是 ÷ 总耗时；算不出是 `null`。

    这张表出现之前的旧轮次（作者 10-16）：读的时候从存档推 token（`collab._archived_usage_view`），`elapsedMs` / `firstTokenMs` / `tps` 三格是 `null`
    （存档里没有首字、起点），界面不画。
    """

    requests: int
    input_tokens: int | None
    output_tokens: int | None
    cache_read_tokens: int | None
    cache_write_tokens: int | None
    elapsed_ms: int | None
    first_token_ms: int | None
    tps: float | None


class AgentRespondedModel(ResponseModel):
    """服务商回包里说的一个模型名，这一轮里用了几次。"""

    name: str
    requests: int


class AgentRoundModel(ResponseModel):
    """这一轮选的哪个模型、真用的哪个（`collab.round_model`，作者 2026-10-15：气泡上模型那一格，10-16 起在抬头那一行右边）。

    `source`：`request`（这一轮请求里带了作者在界面上选的那一个）/ `settings`（没带，读的设置）/ `archive`（这张表出现之前的旧轮次，读的时候从
    存档推的回包模型名，`collab._archived_model_view`；选的哪个、思考深度都不知道，`model` / `reasoningEffort` 是 `null`、`sentEfforts` 是空的）。`model` / `reasoningEffort` 是选的那一个、
    照合同要发的那一档；`sentEfforts` 是每一次请求真发出去的那一档（服务商退过档的是退之后的，整格不发是 `null`）；`responded` 按用了几次排。
    """

    source: Literal["request", "settings", "archive"]
    profile_name: str | None
    model: str | None
    reasoning_effort: str | None
    sent_efforts: list[str | None]
    responded: list[AgentRespondedModel]


class AgentRoundWriter(ResponseModel):
    """这一轮交接写正文用了多少（`collab.round_writer`，作者 10-26，单子 order-be-writer-model）：交给谁写、交接了几次、正文模型那几次的四样
    token（`null` = 不知道，同 `usage`）、交接花了多久（几次加总）。`usesChatModel`：`true` = 没选正文模型，用的是这一轮的对话模型。
    `usage` 照旧只算对话模型自己的，两样分开画、作者看得出这一轮用了两个模型。"""

    profile_name: str | None
    model: str | None
    reasoning_effort: str | None
    uses_chat_model: bool
    calls: int
    input_tokens: int | None
    output_tokens: int | None
    cache_read_tokens: int | None
    cache_write_tokens: int | None
    elapsed_ms: int


class AgentRoundPersonaUsage(ResponseModel):
    """按人设改写那一次用了多少（`collab.round_persona`）：用的是这一轮的对话模型（`profileName` / `model` 同 `model` 那一格选的那一个），四样 token
    `null` = 不知道（同 `usage`），`elapsedMs` 是改写那一次花了多久。`usage` 照旧只算主请求，两样分开画、作者看得出多花了多少。"""

    profile_name: str | None
    model: str | None
    input_tokens: int | None
    output_tokens: int | None
    cache_read_tokens: int | None
    cache_write_tokens: int | None
    elapsed_ms: int


class AgentRoundPersona(ResponseModel):
    """这一轮按人设改写的那一次（作者 11-12，单子 order-be-persona，合同 contracts/persona.json `round`）。

    `text` 是「回复」那一栏显示的字：`status` 是 `ok` 时是改写的，`quote_changed`（引文被改）/ `failed`（没生成出来）时是原回复，`message` 是那一句
    上屏的话（`ok` 是 `null`）。`originalText` 是原回复（这一轮所有回复文字按先后拼起来，「查看原回复」）。`name` 是开跑那一刻用的那个人设的名字
    （以后改名、删掉照旧显示当时的）。`segments` / `assistantText` 照旧是原回复。"""

    persona_id: str
    name: str
    status: Literal["ok", "quote_changed", "failed"]
    text: str
    original_text: str
    message: str | None
    # 改写请求根本没发（选的改写模型用不了）是 `null`（CONTROL 11-12）；发了就有，四样 token 照旧 `null` = 不知道。
    usage: AgentRoundPersonaUsage | None


# 一轮开跑时是哪一档（单子 order-be-ai-modes，`collab.round_mode`）：书里存的那三档，加全自动模式那几轮的 auto。
RoundMode = Literal["readonly", "review", "continuous", "auto"]


class AgentRoundMeta(ResponseModel):
    """本次会话里刚回完的那一轮（`GET /agent/threads/{thread_id}/runs/{run_id}/meta`）：用了多少、用的哪个模型、怎么结束的、交接写正文用了多少。"""

    usage: AgentRoundUsage | None
    model: AgentRoundModel | None
    ended: Literal["stopped", "failed"] | None
    # 交接写正文（作者 10-26）：同整条对话里那一轮的 `writer`；没交接过是 `null`。
    writer: AgentRoundWriter | None
    # 这一轮开跑时是哪一档（单子 order-be-ai-modes）：同整条对话里那一轮的 `mode`。
    mode: RoundMode | None
    # 按人设改写的那一次（单子 order-be-persona）：同整条对话里那一轮的 `persona`；没改写过是 `null`。
    persona: AgentRoundPersona | None


class AgentRoundAuto(ResponseModel):
    """这一轮是自动模式替作者发的（`forwardedProps.auto`，作者 10-21）：第几次自动跑（`runId`，前端起的）的第几步（从 1 起）。"""

    run_id: str
    step: int


class AutoStepDecision(ResponseModel):
    """替身拍板的一条（全部 69 类收官，order-adopt-b6）：

    采纳全部由后端在回包之前直接做（`adopt.adopt_items(by="auto")`），结局在 `result`，前端照 `result` 把书接进来；
    `result` 是 `null` 的仅为放弃（`decision == "reject"`），由前端调 `rejectForAi`。记进对话的那一份不带 `result`。"""

    item_id: str
    decision: Literal["adopt", "reject"]
    result: AdoptResult | None = Field(
        default=None, description="后端已经做了的那一条采纳的结局（同 POST /change-items/adopt 的一条）；null = 放弃（由前端走 rejectForAi）。",
    )


class AutoStepDropped(ResponseModel):
    """替身拍了、后端滤掉的一条：不在这条对话的待处理清单里、锁着、拍板不认识、拍了两次。`why` 是给人看的一句。"""

    item_id: str
    why: str


class AutoStepSay(ResponseModel):
    """接下来作者说这一句：前端照作者发话那样发一轮（带 `forwardedProps.auto`），`chosenDirectionId` 不是 `null` 的照点方向那样带上。"""

    kind: Literal["say"]
    text: str
    chosen_direction_id: str | None


class AutoStepStop(ResponseModel):
    """替身说停：做完了、连着没进展、要作者本人拿主意，或者没说话（「替身没说话」）。"""

    kind: Literal["stop"]
    reason: str


class AutoStepAuthorStopped(ResponseModel):
    """作者点了停止（`POST …/auto-step/stop`，单子 order-be-auto-stop）：这一步停在半路。`reason` 是给人看的一句（`auto_stop.STOPPED_REASON`）。

    这一步的 `decisions` 只留停下生效之前已经写进书的那几条；拍了没做的挪进 `dropped`（`why` 是 `auto_stop.STOPPED_WHY`），条目照旧待处理。
    替身自己说停是 `stop`，不是这一种。"""

    kind: Literal["author_stopped"]
    reason: str


class AutoStepStopResponse(ResponseModel):
    """`POST /agent/threads/{thread_id}/auto-step/stop` 的回包：`stopped` 恒为 `true`；`adopted` 是停下那一刻在后端跑着的那一步停下生效之前
    已经写进书的条目 id（按写的先后），没有在跑的是 `[]`。"""

    stopped: Literal[True]
    adopted: list[str]


class AgentRunSettled(ResponseModel):
    """`GET /agent/threads/{thread_id}/runs/{run_id}/settled` 的回包：等这一轮（前端发出去时带的 AG-UI runId）在后端收完——连同作者停下时
    还在线程里写书的那一笔（`decide_proposals`）——再回。`settled` 是 `false`：等满 `agent.RUN_SETTLE_SECONDS` 秒它还在跑（另一个标签页那一轮
    真的还在跑）。`adopted`：这一轮 AI 照作者的话采纳成了的条目 id（`decide_proposals` 结果里 `outcome` 是 `adopted` 的，按先后）；这一轮没存下
    （什么都没跑出来就停了）、不在这条对话里是 `[]`。"""

    run_id: str
    settled: bool
    adopted: list[str]


class AgentRunTitle(ResponseModel):
    """`GET /agent/threads/{thread_id}/runs/{run_id}/title`（作者 11-18，单子 order-ai-thread-title）：一轮结束以后前端按这一轮发出去时带的 AG-UI runId
    来问，后端等这一轮收完、再等管这一轮的那一次起标题问完（最多 `thread_title.WAIT_SECONDS` 秒）才回。

    - `title` / `titleAt`：这条对话现在的标题、最近一次换标题那一刻（没有是 null）。
    - `changed`：**这一轮结束以后 AI 真的换了标题**——前端只在它是 true 时做换标题的动效。回保持、超时、出错、没按格式回、这一轮根本不问（停掉的、出错的、
      继续抽卡 / 使用新版重做那种只换一张卡的）都是 false。连着两轮结束、中间那一轮跳过时，同一次换标题两轮问都是 true、`titleAt` 一样：按 `titleAt` 认
      是不是同一次。
    - `pending`：等满了管这一轮的那一次还没问完（前端可以再问一次）；进程重启过、不认得这个 runId 是 false、`changed` false。"""

    thread_id: str
    run_id: str
    title: str | None
    title_at: str | None
    changed: bool
    pending: bool


class AutoStepError(ResponseModel):
    """替身那一次调用出错：`code` / `message` 同「出错说人话」那几类（`run_errors`，认不出的两格都是 `null`），`detail` 是打过码的原文。"""

    code: str | None
    message: str | None
    detail: str


class AutoRetryNote(ResponseModel):
    """临时出错自动重试的那一次（`auto_retry`）：第一次失败的那一类（run_errors 的 code）、那一句、等了几秒。"""

    code: str
    message: str
    wait_seconds: float


class AutoStepResponse(ResponseModel):
    """`POST /agent/threads/{thread_id}/auto-step` 的回包：替身这一步拍板了什么、滤掉了什么、下一步。"""

    run_id: str
    step: int
    decisions: list[AutoStepDecision]
    dropped: list[AutoStepDropped]
    next: Annotated[AutoStepSay | AutoStepStop | AutoStepAuthorStopped, Field(discriminator="kind")]
    # 替身那一次调用临时出错、自动重试过一次才成的（`auto_retry`，作者 11-11，合同 contracts/auto-retry.json）：第一次失败的那一类和那一句；没重试过是 null。
    auto_retry: AutoRetryNote | None


class AutoStepFailure(ResponseModel):
    """替身那一次调用出错（502）：`error` 恒为 `auto_step_failed`，其余同 `AutoStepError`；`autoRetried`：失败之前已经自动重试过一次（`auto_retry`）。
    前端停下、把这一句摆出来。"""

    error: Literal["auto_step_failed"]
    code: str | None
    message: str | None
    detail: str
    auto_retried: bool


class AgentAutoStep(ResponseModel):
    """读对话时挂在一轮后面的替身那一步（`collab.auto_step`）：成了的 `next` 有值、`error` 是 `null`；出错的反过来。"""

    run_id: str
    step: int
    goal: str
    decisions: list[AutoStepDecision]
    dropped: list[AutoStepDropped]
    next: Annotated[AutoStepSay | AutoStepStop | AutoStepAuthorStopped, Field(discriminator="kind")] | None
    error: AutoStepError | None
    created_at: str


class AgentRound(ResponseModel):
    id: str
    created_at: str
    focus: dict[str, Any]
    user_message: str
    context_text: str
    segments: list[AgentSegment]
    tool_calls: list[AgentToolCall]
    assistant_text: str
    assistant_text_unavailable: bool
    forced_skills: list[AgentForcedSkill]
    # 没有引用的轮（旧轮、底下输入框发的）是 `null`，格子照在。
    quote: AgentRoundQuote | None
    # 作者那句话里 @ 点名的几样（作者 11-21，单子 order-mention-link），按先后；旧轮、没点名的轮是 `[]`，格子照在。
    mentions: list[AgentRoundMention]
    # 这一轮没有好好说完（作者 2026-10-15 停止回复）：`stopped` 作者点了停止（连接断了），`failed` 流到半路出错；跑完的轮、这一格出现
    # 之前的旧轮是 `null`。气泡上「已停止」读它。
    ended: Literal["stopped", "failed"] | None
    # 用了多少、用的哪个模型（作者 2026-10-15）：这两样记下来之前的旧轮从存档推（作者 10-16，不写回库）；存档里也推不出来的是 `null`，
    # 气泡上整行不画、模型那一格不画。
    usage: AgentRoundUsage | None
    model: AgentRoundModel | None
    # 交接写正文用了多少（作者 10-26，`collab.round_writer`）：没交接过的轮是 `null`。
    writer: AgentRoundWriter | None
    # 自动模式（作者 10-21）：这一轮是替作者发的那一格（作者自己发的是 `null`，气泡上「AI 自动」读它），和这一轮之后替身走的那几步。
    auto: AgentRoundAuto | None
    auto_steps: list[AgentAutoStep]
    # 这一轮开跑时是哪一档（单子 order-be-ai-modes，气泡上标出来）：readonly / review / continuous / auto（全自动模式那几轮，不管书里存的是哪一档）；
    # 这一格出现之前的旧轮是 `null`。
    mode: RoundMode | None
    # 按人设改写的那一次（作者 11-12，单子 order-be-persona）：「回复」那一栏显示它的 `text`、「查看原回复」读 `originalText`；关着人设、没选、没有回复
    # 文字的轮、这一格出现之前的旧轮是 `null`。
    persona: AgentRoundPersona | None


class HandoffRefShape(BaseModel):
    """交接单里要照应的一处前文（0 起、左闭右开，同 `read_chapter`）。名字照工具参数原样（snake_case），不改成驼峰。"""

    chapter_id: str
    paragraph_start: int
    paragraph_end: int


class HandoffNotesShape(BaseModel):
    approach: str
    details: list[str]
    open_questions: list[str]


class HandoffShape(BaseModel):
    """交接单那几格（`draft_handoff` 的参数，snake_case 原样，作者 10-26 再改、单子第 5 条）。"""

    action: str
    chapter_id: str | None
    after_paragraph: int | None
    from_paragraph: int | None
    to_paragraph: int | None
    head: str | None
    volume_id: str | None
    after_id: str | None
    title: str | None
    goal: str
    viewpoint: str | None
    characters: list[str]
    length: int | None
    avoid: list[str]
    refs: list[HandoffRefShape]
    notes: HandoffNotesShape
    rationale: str


class HandoffLastError(ResponseModel):
    message: str


# 「加入提议列表」（~~「再记一次」~~，作者 10-28：「看不懂，不是人话，改」；单子 order-be-keep-unrecorded-prose）：只读锁定时不加（同卡上那颗按钮悬停
# 那一句）；加的那一下后端崩了时交接单上留的那一句。作者看得到，说的是屏幕上那颗按钮的名字。
RECORD_READONLY = "只读锁定中，换到「允许修改」才能加入提议列表。"
RECORD_CRASHED = "加入提议列表的时候后端出错了，没加进去；写好的内容还在，可以再点一次。"


class AgentHandoff(ResponseModel):
    """一张交接单（`handoff_store`，作者 10-26 再改：交接分两段）。`status`：pending 待批准 / writing 正在写 / written 写成（`proposalItemId` 是记成的那一条提议）/
    discarded 作者放弃了（能撤回到 pending，作者 10-28）；`editedBy`：最后是 ai 还是 author 改的；`version` 每改一次加一，作者改、批准都要带着它；`lastError`
    是上一次没写成的那句话。"""

    id: str
    # 这张交接单是哪条对话的（单子 order-be-keep-unrecorded-prose）：卡自己点「加入提议列表」（~~「再记一次」~~）时照它拼 `…/threads/{threadId}/handoffs/{id}/record`。
    thread_id: str
    version: int
    edited_by: Literal["ai", "author"]
    status: Literal["pending", "writing", "written", "discarded"]
    created_round_id: str
    updated_round_id: str | None
    handoff: HandoffShape
    proposal_item_id: str | None
    last_error: HandoffLastError | None
    # 谁让它开写的（单子 order-be-ai-modes）：author 作者批准 / continuous 允许修改·连贯起草了就写 / auto 全自动模式；还没写的是 `null`。
    approved_by: Literal["author", "continuous", "auto"] | None
    # 正文模型写好了、没加入提议列表的那一份正文（单子 order-be-keep-unrecorded-prose）：卡上能看、能「复制」、能「加入提议列表」。加成了是 `null`；改交接单不清；
    # ~~不要了是 `null`~~——作者 10-28 要能撤回放弃，放弃了的照样带着（前端放弃了的不画那一块）。
    unrecorded_prose: str | None


class AgentModeChange(ResponseModel):
    """换档那一刻（作者 10-26「换档那一刻在对话里留一行『从 A 换到 B』」）。全自动模式不存，`from` / `to` 只会是书里存的那三档。"""

    at: str
    from_: Literal["readonly", "review", "continuous"] = Field(alias="from")
    to: Literal["readonly", "review", "continuous"]


class AgentThread(ResponseModel):
    thread_id: str
    focus: dict[str, Any]
    rounds: list[AgentRound]
    # 这条对话的全部交接单（作者 10-26 再改），同 `GET /agent/threads/{thread_id}/handoffs`。
    handoffs: list[AgentHandoff]
    # 换档那几刻（单子 order-be-ai-modes）：只带这条对话第一轮到最后一轮之间的，按时间；前端插在气泡之间。
    mode_changes: list[AgentModeChange]
    # AI 起的标题（作者 11-18）：同 `AgentThreadSummary` 的 `title` / `titleAt`——开标签、刷新以后读这一份就是现在的标题。
    title: str | None = None
    title_at: str | None = None
    # 外部对话的来源（MCP 第一步 1b，fe 代做后端，CONTROL 11-26 定）：同 `AgentThreadSummary` 的 `source`，网页里开的对话是 null。
    source: ThreadSourceView | None = None


# 「协作对话管理」（作者 11-10，EXP-BATCH15 单 35；合同 `contracts/collab-manage.json`）：显示中 / 已归档 / 已删除三种，全部对话都在。
ThreadStatus = Literal["shown", "archived", "deleted"]


class ManagedThreadSummary(ResponseModel):
    """管理里的一条对话。`roundCount` 显示中的轮次、`deletedRoundCount` 单删的轮次；`firstMessage` 是最早那一轮作者的话（含已删除的那一轮）。"""

    thread_id: str
    status: ThreadStatus
    status_at: str | None
    focus: dict[str, Any]
    created_at: str
    updated_at: str
    round_count: int
    deleted_round_count: int
    first_message: str | None
    # 最新一轮没单删的作者原话（单 37，作者 11-11「小字……可能是最新一轮用户输入的截断」）：截 200 字；一轮都没有是 null。
    last_message: str | None
    # AI 起的标题（作者 11-18）：同 `AgentThreadSummary` 的 `title` / `titleAt`；`query` 也搜它。
    title: str | None = None
    title_at: str | None = None


class ManagedRound(AgentRound):
    """管理里读一条对话的一轮：同协作栏那一轮，多两格。`deleted` 这一轮看不见（单删的，或者整条已删除）；`deletedAt` 单删那一刻，整条删的是 `null`。"""

    deleted: bool
    deleted_at: str | None


class ManagedThread(ResponseModel):
    """管理里读一条对话：全部轮次都在（已删除的也在、标出来），全部交接单都在。"""

    thread_id: str
    status: ThreadStatus
    status_at: str | None
    focus: dict[str, Any]
    rounds: list[ManagedRound]
    handoffs: list[AgentHandoff]
    mode_changes: list[AgentModeChange]
    title: str | None = None
    title_at: str | None = None


# 调试页（作者 11-15「开发者模式……调试界面会显示现在的技术信息，包括执行过的轮次，AI上下文包括的所有内容，按照系统提示词、上下文部分、轮次等进行
# 分割」，单子 order-debug-mode 第 3 节，`debug_view.py`）：只读。系统提示词、工具、历史是发的那一刻记下的那一份（`request_record`），这一层之前的
# 旧轮是 `recorded: "before"`、那几格 `null`，不拿现在的代码补拼。回包里没有任何服务商密钥（换成 `request_record.KEY_MASK`）。
# 发出去的那一份记下了没有：recorded 记下了 / before 这一层之前的旧轮 / not_sent 一次请求都没发出去 / unrecorded 发了、当时没记下来。
DebugRecordState = Literal["recorded", "before", "not_sent", "unrecorded"]


class DebugSized(ResponseModel):
    """一块字：原文、字数、按字估的 token（`context_length.estimate_tokens`）。"""

    text: str
    chars: int
    tokens: int


class DebugNamedBlock(DebugSized):
    """有名字的一块：上下文清单的一段（`id` 如 rule / passage / cast，`other` 是第一个抬头之前的字），或这一轮那一段 instructions 里的一块（focus / recap / forced_skills……）。"""

    id: str
    title: str


class DebugInfo(ResponseModel):
    """页面最上面那一行：程序版本（同 `GET /app/version`）、这本书（文件夹名）、协作记录一共几条对话、几轮、其中几轮记下了发出去的那一份。"""

    version: str
    book: str
    thread_count: int
    round_count: int
    recorded_round_count: int


class DebugThreads(ResponseModel):
    """`GET /agent/debug/threads`：这本书的全部对话（显示中、已归档、已删除，最近说过的在前，同「协作对话管理」那一份）。"""

    info: DebugInfo
    threads: list[ManagedThreadSummary]


class DebugRoundRow(ResponseModel):
    """列表栏里的一轮。`number` 是显示中的第几轮（从 1 数，单删的是 `null`）；`userMessage` 截前 80 字；`compressed` 压进了正在用的那份摘要。"""

    round_id: str
    number: int | None
    created_at: str
    user_message: str
    ended: Literal["stopped", "failed"] | None
    deleted: bool
    compressed: bool
    recorded: DebugRecordState
    record_note: str | None


class DebugRounds(ResponseModel):
    """`GET /agent/debug/rounds?thread=…`：一条对话的全部轮次（含已删除的），按先后。"""

    thread_id: str
    status: ThreadStatus
    rounds: list[DebugRoundRow]


class DebugFirstRequest(ResponseModel):
    """这一轮第一次请求多大（`round_first_request`）：按字估的整份、其中历史那一截、固定那一截；服务商报的输入 / 输出，没报是 `null`。"""

    estimated_tokens: int
    history_tokens: int
    fixed_tokens: int
    input_tokens: int | None
    output_tokens: int | None


class DebugOverview(ResponseModel):
    """第 1 块「概览」：模型、模式、用量、交接写正文、人设改写、自动模式、没说完的、第一次请求多大（各同协作栏那一轮的那一格）。"""

    created_at: str
    model: AgentRoundModel | None
    mode: RoundMode | None
    usage: AgentRoundUsage | None
    writer: AgentRoundWriter | None
    persona: AgentRoundPersona | None
    auto: AgentRoundAuto | None
    ended: Literal["stopped", "failed"] | None
    first_request: DebugFirstRequest | None


class DebugSystemPrompt(ResponseModel):
    """第 2 块「系统提示词」：系统提示（`fixed`，按先后）、不随轮变的 instructions（「可用技能」那一段）、这一轮的 instructions，分开列。"""

    fixed: list[DebugSized]
    instructions: list[DebugSized]
    round_instructions: list[DebugSized]


class DebugTool(ResponseModel):
    """第 3 块「工具」的一项：发给模型的名字、说明、参数（JSON Schema 原样），`strict` 发了才有。"""

    name: str
    description: str
    parameters: dict[str, Any]
    strict: bool | None = None
    chars: int
    tokens: int


class DebugPart(ResponseModel):
    """一条消息里的一块（pydantic-ai 的 `part_kind`：user-prompt / text / thinking / tool-call / tool-return / retry-prompt……）。`lead` 是历史第一段
    作者那句话前面那一块（开场盘点，压过的接着摘要）。"""

    kind: str
    content: Any | None = None
    tool_name: str | None = None
    args: Any | None = None
    call_id: str | None = None
    lead: bool | None = None
    chars: int
    tokens: int


class DebugMessage(ResponseModel):
    """一条消息（`kind` 是 request / response）。"""

    kind: str | None
    parts: list[DebugPart]
    chars: int
    tokens: int


class DebugHistoryRound(ResponseModel):
    """重发的历史里的一轮（`roundId` 是 `null` 时分不出轮，整段一块）。"""

    round_id: str | None
    number: int | None
    messages: list[DebugMessage]
    chars: int
    tokens: int


class DebugSummary(ResponseModel):
    """这一轮发的时候用的那份压缩摘要：压进去的是第几到第几轮、哪几轮；程序写的、模型归纳的两块原文；`sent` 是发出去的那一段（摘要那一行起）。"""

    summary_id: str
    first_round: int
    last_round: int
    covered_round_ids: list[str]
    program_block: DebugSized
    ai_block: DebugSized
    sent: DebugSized | None


class DebugHistory(ResponseModel):
    """第 5 块「历史」：开场盘点、压缩摘要（没压过是 `null`）单列，重发的前几轮按轮分开。"""

    opening: DebugSized | None
    summary: DebugSummary | None
    rounds: list[DebugHistoryRound]
    chars: int
    tokens: int


class DebugContext(DebugSized):
    """第 4 块「上下文」：这一轮的上下文清单（`text` 整份），按抬头分段（`sections`）；这一轮那一段 instructions 里别的几块（`roundParts`：焦点、
    前情提要、点名的技能、选定的方向……，旧轮是空的）。"""

    sections: list[DebugNamedBlock]
    round_parts: list[DebugNamedBlock]


class DebugProposal(ResponseModel):
    """这一轮提进清单的一条：哪个工具、哪一条（id、种类）、回包那一句。"""

    tool: str
    item_id: str | None
    kind: str | None
    message: str | None


class DebugThisRound(ResponseModel):
    """第 6 块「这一轮」：作者的话（原话、引用、点名的技能；`request` 是第一次请求里发出去的那一条，旧轮是 `null`），模型每一步按先后（同协作栏的
    `segments`：思考、工具调用和回包、回复文字），交接写正文那一块，提了哪几条。"""

    user_message: str
    quote: AgentRoundQuote | None
    forced_skills: list[AgentForcedSkill]
    request: list[DebugMessage] | None
    segments: list[AgentSegment]
    assistant_text: str
    writer: AgentRoundWriter | None
    proposals: list[DebugProposal]


class DebugTitleUsage(ResponseModel):
    """起标题那一次用了多少（`collab.round_title`）：用的是这一轮作者选的那个模型（`profileName` / `model` 同这一轮 `model` 那一格）；`reasoningEffort` 是
    真发出去的那一档——固定最浅的 `low`（CONTROL 11-18），服务商不认、去掉重发的是 `null`。四样 token `null` = 不知道（同 `usage`），`elapsedMs` 是那一次
    花了多久（超时的是等满的那么久）。**不算进这一轮的 `usage`**。"""

    profile_name: str | None
    model: str | None
    reasoning_effort: str | None
    input_tokens: int | None
    output_tokens: int | None
    cache_read_tokens: int | None
    cache_write_tokens: int | None
    elapsed_ms: int


class DebugTitleRequest(ResponseModel):
    """调试页那一轮下面单独那一段「标题」（作者 11-18，单子 order-ai-thread-title；`collab.round_title`）：这一轮结束以后问 AI 起标题的那一次。

    `outcome`：changed 换了 / kept 保持（含「不保持」却给了空标题、清理以后和现在一样）/ failed 没成，`failure` 是 timeout（超时）/ error（服务商报错、
    没有能用的模型）/ bad_format（没按格式回），`error` 是照实写的那一句（只在调试页，不上屏）。`previousTitle` 是问的时候的标题（没有是 null），`newTitle`
    是这一次以后的标题。`instructions` / `prompt` 是真发出去的那两段（system、user），`response` 是模型交回来的原文（超时、出错是 null）。"""

    outcome: Literal["changed", "kept", "failed"]
    failure: Literal["timeout", "error", "bad_format"] | None
    error: str | None
    previous_title: str | None
    new_title: str | None
    instructions: str
    prompt: str
    response: str | None
    usage: DebugTitleUsage
    at: str


class DebugRound(ResponseModel):
    """`GET /agent/debug/round?id=…`：一轮发给 AI 的全部内容，分七块。`systemPrompt` / `tools` / `history` 只在 `recorded` 是 recorded 时有，别的是
    `null`、`recordNote` 是给作者看的那一句。`raw` 是这一轮整份（存下的各行原样，第 7 块「原始数据」）。"""

    round_id: str
    thread_id: str
    number: int | None
    deleted: bool
    recorded: DebugRecordState
    record_note: str | None
    overview: DebugOverview
    system_prompt: DebugSystemPrompt | None
    tools: list[DebugTool] | None
    context: DebugContext
    history: DebugHistory | None
    this_round: DebugThisRound
    raw: dict[str, Any]
    # 这一轮之后起标题的那一次（作者 11-18）：没问过（停掉、出错、只换一张卡、连着几轮时被跳过的、这一张出现之前的旧轮）是 null，调试页不画那一段。
    title_request: DebugTitleRequest | None = None


class ThreadStatusRefusal(ResponseModel):
    """要换的状态跟它现在的对不上（409）：`detail` 是给作者的那一句。"""

    error: Literal["wrong_status"]
    detail: str


class ThreadDeletedRefusal(ResponseModel):
    """往一条已删除的对话里接着说（`POST /agent/chat`，409）：先在「协作对话管理」里撤回删除。"""

    error: Literal["thread_deleted"]
    detail: str


class CompactionRefusal(ResponseModel):
    """压缩 / 撤回压缩不行（409，单 33 第二步）：`round_running` 这条对话还在回答；`not_compressed` 现在没有压缩可撤回。"""

    error: Literal["round_running", "not_compressed"]
    detail: str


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


class HandoffRefBody(StrictRequest):
    chapter_id: str
    paragraph_start: int
    paragraph_end: int


class HandoffNotesBody(StrictRequest):
    approach: str
    details: list[str]
    open_questions: list[str] = Field(default_factory=list)


class HandoffBody(StrictRequest):
    """作者改交接单（`PATCH …/handoffs/{id}`）：整份替换，那几格同 `draft_handoff` 的参数。"""

    action: str
    chapter_id: str | None = None
    after_paragraph: int | None = None
    from_paragraph: int | None = None
    to_paragraph: int | None = None
    head: str | None = None
    volume_id: str | None = None
    after_id: str | None = None
    title: str | None = None
    goal: str
    viewpoint: str | None = None
    characters: list[str] = Field(default_factory=list)
    length: int | None = None
    avoid: list[str] = Field(default_factory=list)
    refs: list[HandoffRefBody] = Field(default_factory=list)
    notes: HandoffNotesBody
    rationale: str = ""


class HandoffPatchBody(StrictRequest):
    version: int
    handoff: HandoffBody


class HandoffApproveBody(StrictRequest):
    """作者在网页上批准外部对话里的交接单（MCP 那一路，设计 docs/ai-decide/design-mcp.md 第五节）：批准的是第几版。"""

    version: int


class AgentThreadSummary(ResponseModel):
    threadId: str
    focus: dict[str, Any]
    createdAt: str
    updatedAt: str
    roundCount: int
    firstMessage: str | None
    # 最新一轮没单删的作者原话（多标签页第二期，CONTROL 11-16；同「协作对话管理」的 `lastMessage`，单 37）：截 200 字；一轮都没有是 null。
    # 真可选（`X | None = None`）：生成的 schema.ts 里是可选的一格，旧前端不认它也照样读得动。
    lastMessage: str | None = None
    # AI 起的标题（作者 11-18，单子 order-ai-thread-title，`thread_title.py`）：还没起过（第一轮的还没回来、老对话从没生成过）是 null，前端照旧写第一句。
    # `titleAt` 是最近一次换标题那一刻。读到的是现在的标题，不说「刚换了」——刚换了没有看 `GET …/runs/{run_id}/title` 的 `changed`。真可选，同 `lastMessage`。
    title: str | None = None
    titleAt: str | None = None
    # 外部对话的来源（MCP 第一步 1b，fe 代做后端，CONTROL 11-26 定）：外面的 AI 工具开的对话带客户端自报的名字和版本，网页里开的对话是 null。真可选，同 `lastMessage`。
    source: ThreadSourceView | None = None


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


AUTO_NEEDS_AUTHOR_LIMIT = 200
"""`AutoStepBody.needsAuthor` 最多几条（同 `AdoptBody.batch`）。同 `contracts/no-overwrite.json` 的 `autoStep.needsAuthor.maxItems`。"""
AUTO_NEEDS_AUTHOR_WHY_LIMIT = 500
"""那一格里每一条 `why` 最多几个字。同合同的 `autoStep.needsAuthor.maxWhy`。"""


class AutoStepNeedsAuthor(StrictRequest):
    """前端这一刻判成「要作者自己定」的一条：替作者按的那只手会挡下、报 `needs_author` 的（原文已变、挪了会让在场区间颠倒、会清掉作者填的值）。
    `why` 是卡上那一句，替身说给作者时说得出是哪一处。"""
    itemId: str = Field(min_length=1, max_length=200)
    why: str = Field(min_length=1, max_length=AUTO_NEEDS_AUTHOR_WHY_LIMIT)


class AutoStepBody(StrictRequest):
    """替作者走下一步（自动模式，作者 10-21）：目标、这一次自动跑的 id、这一步是第几步（从 1 起）、最多几步（`null` 不限）、开跑那一刻选择器上的
    模型（同 `forwardedProps.agentChoice`，`null` / 不带读设置）。对话里说过什么、还待处理什么，后端自己从协作记录里读。

    `needsAuthor`（可不带，H1 跟进单）：这一刻这条对话待处理的提议里，前端判成「要作者自己定」的那几条（`AutoStepNeedsAuthor`）。这不是协作记录里有的
    东西，是前端对「此刻能不能照原样采纳」的判断（同 `decisions/{call_id}` 那一笔带 `code`）：后端自己判不了的那几类，替身拍板之前就知道要留给作者。
    怎么并进简报见 `auto_step.pending_proposals`；合同 `contracts/no-overwrite.json` 的 `autoStep.needsAuthor`。"""
    goal: str = Field(min_length=1, max_length=4000)
    runId: str = Field(min_length=1, max_length=_agent.AUTO_RUN_ID_LIMIT)
    step: int = Field(ge=1, strict=True)
    maxSteps: int | None = Field(default=None, ge=1, strict=True)
    agentChoice: dict[str, Any] | None = None
    needsAuthor: list[AutoStepNeedsAuthor] | None = Field(
        default=None, max_length=AUTO_NEEDS_AUTHOR_LIMIT,
        description="这一刻前端判成「要作者自己定」的那几条待处理提议：替作者按的那只手会挡下、报 needs_author 的都算。"
                    "只能加标、不能去标：后端自己判成要作者定的，不带也照旧；不在这条对话待处理清单里的 id 不认。",
    )

    @model_validator(mode="after")
    def goal_is_not_blank(self) -> AutoStepBody:
        if not self.goal.strip():
            raise ValueError("goal must not be blank")
        return self


class AutoStepStopBody(StrictRequest):
    """作者点了停止（单子 order-be-auto-stop）：停的是哪一次全自动（同 `auto-step` 体里的 `runId`）。"""
    runId: str = Field(min_length=1, max_length=_agent.AUTO_RUN_ID_LIMIT)


class PackageGenerationConflict(Exception):
    def __init__(self, status_code: int, error: str, detail: str) -> None:
        self.status_code = status_code
        self.error = error
        self.detail = detail


def validate_package_name(name: str, *, require_suffix: bool = False) -> str:
    if not name.strip() or name in {".", ".."} or name.startswith("."):
        raise HTTPException(status_code=400, detail="package name must be a visible name")
    separators = {"/", "\\", os.sep}
    if os.altsep:
        separators.add(os.altsep)
    if any(separator in name for separator in separators):
        raise HTTPException(status_code=400, detail="package name must not contain a path separator")
    if require_suffix and not name.endswith(PACKAGE_SUFFIX):
        raise HTTPException(status_code=400, detail="package name must end in .navelstar")
    if not require_suffix and PACKAGE_SUFFIX in name:
        raise HTTPException(status_code=400, detail="后缀由程序加上，不用自己写")
    return name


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


class NoPackageSelectedError(Exception):
    """The process is running without a currently selected work package."""


class PackageNotInWorksRootError(Exception):
    """`?package=` 指的既不是作品文件夹里的书，也不是开着的那一本（`package_param_guard`）。"""


PACKAGE_NOT_IN_WORKS_ROOT = "这本书不在作品文件夹里。"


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


def _base_of(body: BaseModel) -> dict[str, Any] | None:
    """请求体里的 `base`（BASECHECK）：只要作者那一页真给了的那几格（`exclude_unset`），`null` 照原样留着（「原来没有」）。没带 = `None`。"""
    held = getattr(body, "base", None)
    if held is None:
        return None
    return cast(dict[str, Any], held.model_dump(exclude_unset=True))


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

    def selected_package(package: str | None) -> Path:
        selected = Path(package).expanduser() if package else app.state.default_package
        if selected is None:
            raise NoPackageSelectedError
        return selected

    # Validation details are reduced to safe structural fields. In particular,
    # Pydantic's raw `input` value is never returned because it may contain text.
    @app.exception_handler(RequestValidationError)
    async def request_validation_handler(_: Request, exc: RequestValidationError) -> JSONResponse:
        detail = [
            {"type": error.get("type"), "loc": error.get("loc"), "msg": error.get("msg")}
            for error in exc.errors()
        ]
        return JSONResponse(status_code=422, content={"error": "invalid_request", "detail": detail})

    @app.exception_handler(NoPackageSelectedError)
    async def no_package_selected_handler(_: Any, __: NoPackageSelectedError) -> JSONResponse:
        return JSONResponse(
            status_code=409,
            content={"error": "no_package_selected", "detail": "还没有选择作品"},
        )

    @app.exception_handler(PackageNotInWorksRootError)
    async def package_not_in_works_root_handler(_: Any, __: PackageNotInWorksRootError) -> JSONResponse:
        return JSONResponse(
            status_code=409,
            content={"error": "package_not_in_works_root", "detail": PACKAGE_NOT_IN_WORKS_ROOT},
        )

    @app.exception_handler(FutureSchemaError)
    async def future_schema_handler(_: Any, exc: FutureSchemaError) -> JSONResponse:
        return JSONResponse(
            status_code=409, content={"error": "unsupported_schema", "detail": str(exc)}
        )

    @app.exception_handler(PackageNotFoundError)
    async def package_missing_handler(_: Any, exc: PackageNotFoundError) -> JSONResponse:
        return JSONResponse(
            status_code=404, content={"error": "package_not_found", "detail": str(exc)}
        )

    @app.exception_handler(NotFoundError)
    async def not_found_handler(_: Any, exc: NotFoundError) -> JSONResponse:
        return JSONResponse(status_code=404, content={"error": "not_found", "detail": str(exc)})

    @app.exception_handler(DuplicateIdError)
    async def duplicate_id_handler(_: Any, exc: DuplicateIdError) -> JSONResponse:
        return JSONResponse(status_code=409, content={"error": "duplicate_id", "detail": str(exc)})

    # BASECHECK：整格保存带的底稿对不上（`base_check`）。一个字没写；`current` 是那几格库里现在的值，页面拿它把那一格读回来。
    @app.exception_handler(base_check.BaseChanged)
    async def base_changed_handler(request: Request, exc: base_check.BaseChanged) -> JSONResponse:
        base_check.note_for_e2e(request.method, request.url.path, exc)
        return JSONResponse(status_code=409, content=base_check.response_body(exc))

    @app.exception_handler(NoNextChapterError)
    async def no_next_chapter_handler(_: Any, exc: NoNextChapterError) -> JSONResponse:
        return JSONResponse(status_code=409, content={"error": "no_next_chapter", "detail": str(exc)})

    @app.exception_handler(DuplicateTimeNodeError)
    @app.exception_handler(DuplicatePlanIdError)
    async def duplicate_entity_handler(_: Any, exc: PackageError) -> JSONResponse:
        return JSONResponse(status_code=409, content={"error": "duplicate_id", "detail": str(exc)})

    @app.exception_handler(TimeNodeNotFoundError)
    async def time_node_missing_handler(_: Any, exc: TimeNodeNotFoundError) -> JSONResponse:
        return JSONResponse(status_code=404, content={"error": "not_found", "detail": str(exc)})

    @app.exception_handler(TimeNodeRegroupMismatch)
    async def time_node_regroup_mismatch_handler(_: Any, exc: TimeNodeRegroupMismatch) -> JSONResponse:
        return JSONResponse(status_code=409, content={"error": "regroup_mismatch", "detail": str(exc)})

    @app.exception_handler(TimeNodeConstraintError)
    @app.exception_handler(CategoryConstraintError)
    @app.exception_handler(FieldTemplateError)
    @app.exception_handler(HistoryConstraintError)
    @app.exception_handler(PlanConstraintError)
    @app.exception_handler(MaterialConstraintError)
    @app.exception_handler(NoteConstraintError)
    async def constraint_handler(_: Any, exc: PackageError) -> JSONResponse:
        return JSONResponse(
            status_code=422, content={"error": "constraint_violated", "detail": str(exc)}
        )

    @app.exception_handler(PreviewTextMissingError)
    async def preview_text_missing_handler(_: Any, __: PreviewTextMissingError) -> JSONResponse:
        return JSONResponse(
            status_code=404,
            content={
                "error": "preview_text_not_found",
                "detail": "预览原文已不在服务进程中，请重新上传原文",
            },
        )

    @app.exception_handler(ModelUnavailableError)
    async def model_unavailable_handler(_: Any, exc: ModelUnavailableError) -> JSONResponse:
        return JSONResponse(
            status_code=422, content={"error": "model_unavailable", "detail": str(exc)}
        )

    @app.exception_handler(WriteBusyError)
    async def write_busy_handler(_: Any, exc: WriteBusyError) -> JSONResponse:
        return JSONResponse(status_code=503, content={"error": "write_busy", "detail": str(exc)})

    @app.exception_handler(sqlite3.OperationalError)
    async def database_locked_handler(_: Any, exc: sqlite3.OperationalError) -> JSONResponse:
        """撞上别的写入、等满 `storage.WRITE_BUSY_TIMEOUT_SECONDS` 还拿不到锁（`database is locked`）：统一回 503 `write_busy`，同 plan.py 的
        `WriteBusyError`（EXP-BATCH2 单 7 · L6）。~~只有 plan.py 那几条翻~~：正文、卡、时间轴、墓碑、锁那几处撞上了是 500，前端当成「存不进去」。
        别的 `OperationalError`（表坏了、磁盘满了……）照旧往外抛、500。"""
        if "locked" not in str(exc).lower():
            raise exc
        return JSONResponse(status_code=503, content={"error": "write_busy", "detail": "package is busy; retry the request"})

    @app.exception_handler(InvalidSnapshotError)
    async def invalid_snapshot_handler(_: Any, exc: InvalidSnapshotError) -> JSONResponse:
        return JSONResponse(status_code=422, content={"error": "invalid_snapshot", "detail": str(exc)})

    @app.exception_handler(_manuscript.BeatRangesRejected)
    async def beat_ranges_rejected_handler(_: Any, exc: _manuscript.BeatRangesRejected) -> JSONResponse:
        return JSONResponse(status_code=422, content={"error": "invalid_beat_ranges", "detail": str(exc)})

    @app.exception_handler(PackageError)
    async def package_handler(_: Any, exc: PackageError) -> JSONResponse:
        if str(exc) == "rule_exists":
            return JSONResponse(status_code=409, content={"error": "rule_exists", "detail": str(exc)})
        return JSONResponse(
            status_code=422, content={"error": "invalid_package", "detail": str(exc)}
        )

    @app.exception_handler(PackageGenerationConflict)
    async def package_generation_handler(_: Any, exc: PackageGenerationConflict) -> JSONResponse:
        return JSONResponse(status_code=exc.status_code, content={"error": exc.error, "detail": exc.detail})

    @app.exception_handler(ChangeApplicationError)
    async def change_application_handler(_: Any, exc: ChangeApplicationError) -> JSONResponse:
        return JSONResponse(status_code=422, content={"error": "bad_application", "detail": str(exc)})

    @app.get(
        "/search", response_model=None, responses={200: {"model": SearchResults}}
    )
    def search_current_work(
        q: str = "",
        limit: Annotated[int, Query(ge=1, le=MAX_SEARCH_RESULTS)] = DEFAULT_SEARCH_LIMIT,
        package: str | None = None,
    ) -> dict[str, Any]:
        target = selected_package(package)
        if not q.strip():
            # 空词不读整本书（EXP-BATCH45 第 3 条）：每次打开搜索面板都是空词。回包和 search_work 碰到空词时一样。
            return search_work({}, q, limit)
        return search_work(load_work(target), q, limit)

    # ~~`GET /search/semantic`（按意思找）~~：作者 10-26 定删掉嵌入模型（第 2f 步，`docs/调研-分层索引替换上下文检索-20261025.md` 第八节）。

    # 全书替换（EXP-BATCH11 单 30，合同 contracts/book-replace.json，`book_replace.py`）：预览只读（`history_write_guard` 跳过）；替换一个写事务、先存「替换前」；
    # 撤回只撤那一次换掉的、之后改过的列出来。注释不写 docstring：docstring 进 OpenAPI。
    @app.post("/book-replace/preview", response_model=None, responses={200: {"model": BookReplacePreview}})
    def post_book_replace_preview(body: BookReplaceQuery, package: str | None = None) -> Any:
        return _book_replace.preview(str(selected_package(package)), body)

    @app.post("/book-replace", response_model=None, responses={200: {"model": BookReplaceResult}, 409: {"model": BookReplaceStale}})
    def post_book_replace(body: BookReplaceBody, package: str | None = None) -> Any:
        return _book_replace.replace_book(str(selected_package(package)), body)

    @app.post(
        "/book-replace/{replace_id}/undo", response_model=None,
        responses={200: {"model": BookReplaceUndone}, 404: {"model": BookReplaceMissing}, 409: {"model": BookReplaceMissing}},
    )
    def post_book_replace_undo(replace_id: str, package: str | None = None) -> Any:
        return _book_replace.undo_replace(str(selected_package(package)), replace_id)

    # 两处导出都回 `no-store`（同数据迁移导出，CONTROL 10-30）：整书 TXT 是整本书的正文、作品包连历史版本，别进浏览器的缓存。
    # 写成注释不写 docstring：docstring 会进 OpenAPI 的说明、schema.ts 跟着变。
    @app.get("/export/manuscript", response_model=None)
    def export_current_manuscript(package: str | None = None) -> Response:
        selected = selected_package(package)
        work = load_work(selected)
        content = export_manuscript_text(work)
        filename = f"{work['title']}.txt"
        ascii_filename = "manuscript.txt"
        disposition = (
            f'attachment; filename="{ascii_filename}"; '
            f"filename*=UTF-8''{quote(filename)}"
        )
        return Response(
            content=content,
            media_type="text/plain",
            headers={"Content-Disposition": disposition, "Cache-Control": "no-store"},
        )

    # 导出带哪几样（单 34，合同 contracts/export-pick.json）：正文和设定必带；五个勾的缺省照 exp 的建议（`ExportChoice`）。
    @app.get("/packages/export", response_model=None)
    def export_current_package(package: str | None = None, collab: bool = True, deletedCollab: bool = False, history: bool = True,
                               index: bool = True, modelSettings: bool = False) -> FileResponse:
        artifact = export_package(selected_package(package), ExportChoice(
            collab=collab, deleted_collab=deletedCollab, history=history, index=index, model_settings=modelSettings))
        return FileResponse(
            artifact,
            media_type="application/zip",
            filename="package.navelstar.zip",
            headers={"Cache-Control": "no-store"},
            background=BackgroundTask(artifact.unlink, missing_ok=True),
        )

    @app.get("/packages/export/parts", response_model=None, responses={200: {"model": ExportParts}})
    def export_current_package_parts(package: str | None = None) -> dict[str, Any]:
        # 导出前那一问（单 34）：每一样多大。只读，在线的书一个字不动；模型设置只回个数。
        return export_parts(selected_package(package))

    @app.exception_handler(MigrationRefused)
    async def migration_refused_handler(_: Any, exc: MigrationRefused) -> JSONResponse:
        return JSONResponse(status_code=exc.status, content={"error": exc.error, "detail": exc.detail})

    # 数据迁移（作者 10-11）：一次导出 / 导入全部数据，换新版本用。做法和口径在 `backend/data_migration.py` 头上。
    @app.post("/data-migration/export", response_model=None, responses={200: {"model": DataExportPrepared}})
    def prepare_data_export() -> dict[str, str]:
        """导出第一步：打包（这一阵拿着「同时只做一件」那把锁），回取文件用的编号。"""
        return {"token": prepare_export()}

    @app.get("/data-migration/export/{token}", response_model=None)
    def download_data_export(token: str) -> FileResponse:
        """导出第二步：发那份做好的 zip。两分钟里同一个编号重复取都是这一份、发完不删（到点、下一次导出、程序退出时删）；不拿锁、不再打包。
        `no-store`：里面有服务商的 Key 和全部的书，别进浏览器的缓存。"""
        artifact, filename = fetch_export(token)
        return FileResponse(
            artifact,
            media_type="application/zip",
            headers={
                "Content-Disposition": (
                    f'attachment; filename="NavelStar-data.zip"; filename*=UTF-8\'\'{quote(filename)}'
                ),
                "Cache-Control": "no-store",
            },
        )

    @app.post("/data-migration/import", response_model=None, responses={200: {"model": DataImportSummary}})
    async def stage_data_import(request: Request) -> dict[str, Any]:
        """第一步：请求体是 zip 的原始字节（同 `/packages/import`），边收边写盘。解开、校验放进线程池，不卡住别的请求。"""
        from starlette.concurrency import run_in_threadpool

        with one_at_a_time():
            # 作品文件夹找不到了就先说：别让作者传完一两百 M 才听到。
            checked_works_root("导入")
            token, upload = begin_upload()
            try:
                with upload.open("wb") as sink:
                    async for chunk in request.stream():
                        sink.write(chunk)
            except BaseException:
                discard_upload(token)
                raise
            return await run_in_threadpool(stage_import, token)

    @app.post(
        "/data-migration/import/{token}", response_model=None, responses={200: {"model": DataImported}}
    )
    def commit_data_import(token: str) -> dict[str, Any]:
        def close_current() -> int:
            # 关掉开着的那本书：之后 `GET /work` 回 409 `no_package_selected`，前端回选书页；代次加一，别的标签页手里的旧代次再写会被
            # `package_generation_guard` 挡下（「别的地方已经切换了作品」）。
            generation = int(app.state.package_generation) + 1
            app.state.default_package = None
            app.state.package_generation = generation
            app.state.events.publish("package", generation=generation)
            return generation

        with one_at_a_time():
            return commit_import(token, close_current)

    @app.delete(
        "/data-migration/import/{token}", response_model=None, responses={200: {"model": DataImportCancelled}}
    )
    def cancel_data_import(token: str) -> dict[str, bool]:
        with one_at_a_time():
            cancel_import(token)
        return {"cancelled": True}

    @app.post("/packages", response_model=None, responses={200: {"model": PackageNameResponse}})
    def create_package_route(body: PackageNameBody) -> dict[str, str] | JSONResponse:
        name = validate_package_name(body.name)
        root = works_root().expanduser().resolve()
        candidate = (root / f"{name}{PACKAGE_SUFFIX}").resolve()
        if candidate.parent != root:
            raise HTTPException(status_code=400, detail="package name escapes works root")
        # 指定出来的作品文件夹（设置里填的、环境变量指的）不在：不建它，拒绝（CONTROL 10-11 定，接作者朋友换版本那件事）。
        # 旧设置里那条路径跟着 data 复制到新版，指的地方没了；在那儿建出文件夹、把新书放进去，作者只会更糊涂。
        # 和设置那一格「不建任何文件夹」（作者 09-08）一个口径。默认的 data 不在是还没建过：照旧首次建出来（09-02 设计 §8.1）。
        source = works_root_source()
        if source != "default" and not root.is_dir():
            return JSONResponse(status_code=409, content={
                "error": "works_root_missing", "detail": works_root_missing_detail(root, source, "新建"),
            })
        root.mkdir(parents=True, exist_ok=True)
        # 作者打的名字也是作品标题：不带 seed 的话标题是「未命名」，顶栏和书架印的都是它。
        # 文件夹名照 `validate_package_name` 原样用；标题去掉首尾空白（同顶栏改名）。
        create_package(candidate, {"title": body.name.strip()})
        return {"name": candidate.name}

    @app.post("/packages/sample", response_model=None, responses={200: {"model": SamplePackageResponse}})
    def open_sample_package_route() -> dict[str, Any]:
        """书架上「打开示例书」（EXP-BATCH46 第 2 条，作者 12-08 批）：作品文件夹里造一本《巡夜录》、回它的名字，前端接着 `POST /packages/select`。
        已经有同名的回那一本、不覆盖；作品文件夹不在同上一条回 409 `works_root_missing`。见 `backend/sample_book.py`。"""
        name, created = open_sample_book()
        return {"name": name, "created": created}

    @app.get("/packages", response_model=None, responses={200: {"model": PackageListResponse}})
    def list_packages_route() -> dict[str, Any]:
        root = works_root().expanduser().resolve()
        packages = package_names(root)
        current = None
        selected = app.state.default_package
        if selected is not None:
            candidate = Path(selected).expanduser().resolve()
            if candidate.parent == root and candidate.name in packages:
                try:
                    package_db_path(candidate)
                except PackageError:
                    pass
                else:
                    current = candidate.name
        details: list[dict[str, Any]] = []
        # 书架上「上次备份」那一行（`auto_backup.backup_status`）：设置读一次、备份文件夹在不在看一次；只看备份文件夹，不碰书。
        backups_to = backup_root()
        backups_there = backups_to is not None and backups_to.is_dir()
        for name in packages:
            package_path = root / name
            backup = (
                {"state": "off", "at": None}
                if backups_to is None
                else auto_backup.backup_status(package_path, backups_to, root_exists=backups_there)
            )
            try:
                details.append({**load_package_detail(package_path), "backup": backup})
            except (OSError, PackageError, sqlite3.Error):
                details.append({
                    "name": name,
                    "title": name.removesuffix(PACKAGE_SUFFIX),
                    "chapterCount": None,
                    "wordCount": None,
                    "updatedAt": None,
                    "backup": backup,
                })
        return {"packages": packages, "current": current, "details": details}

    @app.post("/packages/select", response_model=None, responses={200: {"model": PackageSelectionResponse}})
    def select_package_route(body: PackageNameBody) -> dict[str, Any]:
        name = validate_package_name(body.name, require_suffix=True)
        root = works_root().expanduser().resolve()
        candidate = (root / name).resolve()
        if candidate.parent != root:
            raise HTTPException(status_code=400, detail="package name escapes works root")
        package_db_path(candidate)
        generation = app.state.package_generation + 1
        save_last_package(name, generation)
        app.state.default_package = candidate
        app.state.package_generation = generation
        app.state.events.publish("package", generation=generation)
        return {"name": name, "generation": generation}

    @app.post("/packages/import", response_model=None, responses={200: {"model": PackageImported}})
    async def import_current_package(request: Request, package: str | None = None) -> dict[str, Any]:
        from .package_transfer import import_package

        payload = b"".join([chunk async for chunk in request.stream()])
        target = selected_package(package)
        # 包里带着模型设置（单 34）：暂存在这个进程里，回包只说几个档案和一个领取码；作者点了才调下面那一条加进来。
        result = import_package(str(target), payload, keep_model_settings=app.state.pending_model_settings.put)
        current = app.state.default_package
        if current is None or Path(target).resolve() != Path(current).resolve():
            return {**result, "generation": None}
        # 导进开着的那一本 = 整本换成了另一份：代次加一（同切书，单子 order-fix-readonly-import）。别的标签页手里的旧代次再写被
        # `package_generation_guard` 挡下、说「别的地方已经切换了作品」，不会照旧往换掉之前的那一份上写。开着的页面经推送知道（`package` 事件）。
        generation = int(app.state.package_generation) + 1
        save_last_package(Path(current).name, generation)
        app.state.package_generation = generation
        app.state.events.publish("package", generation=generation)
        return {**result, "generation": generation}

    @app.post("/packages/import/model-settings", response_model=None,
              responses={200: {"model": ImportedModelSettingsAdded}, 404: {"model": ModelSettingsExpired}})
    def add_imported_model_settings_route(body: ModelSettingsTokenBody) -> dict[str, Any] | JSONResponse:
        # 作者点了「把包里的模型设置加到这台电脑上」（单 34）：加，不覆盖已有档案（同 id 换新 id）。领取码不认得 / 过期 / 用过 404。只动全局设置。
        from .settings import add_imported_model_settings
        value = app.state.pending_model_settings.take(body.token)
        if value is None:
            return JSONResponse(status_code=404, content={"error": "model_settings_expired",
                                                          "detail": "包里的模型设置已经过期了，重新导入一次再加"})
        return add_imported_model_settings(value)

    @app.post("/import/manuscript/preview", response_model=None, responses={200: {"model": TxtPreviewResponse}})
    def preview_manuscript(body: ManuscriptPreviewBody, package: str | None = None) -> dict[str, Any]:
        """拆一份稿子给作者看，**照导进去以后的样子摆**（T2，`txt_import.place_in_book`，同导入那一份）：要看一眼书里现在有没有「未分卷」的章，
        所以和导入一样认开着的那本书（`package` 不给就是它）；一本书都没开时当空书摆。只读，不写。"""
        text_hash, split = app.state.manuscript_preview_cache.preview(
            text=body.text,
            text_hash=body.textHash,
            overrides=body.overrides,
            filename=body.filename,
        )
        try:
            selected: Path | None = selected_package(package)
        except NoPackageSelectedError:
            selected = None
        loose = False
        if selected is not None:
            with open_package(selected) as conn:
                loose = has_loose_chapters(conn)
        result = place_in_book(split, loose_chapters=loose)
        # Keep chapter bodies in the in-process preview cache for import/reparse, but
        # do not send manuscript text back to the browser.  The preview only needs
        # metadata; rejected rows intentionally retain their existing shape.
        def preview_chapter(chapter: dict[str, Any]) -> dict[str, Any]:
            return {key: value for key, value in chapter.items() if key != "text"}

        preview = {
            **result,
            "volumes": [
                {
                    **volume,
                    "chapters": [preview_chapter(chapter) for chapter in volume["chapters"]],
                }
                for volume in result["volumes"]
            ],
            "chapters": [preview_chapter(chapter) for chapter in result["chapters"]],
            "textHash": text_hash,
        }
        return preview

    @app.post("/import/manuscript/extract", response_model=None, responses={200: {"model": WordExtractResponse}})
    async def extract_manuscript(request: Request, filename: str = "未命名.docx") -> Any:
        """Word 文档（.docx / .doc / 金山 .wps）→ 纯文本。请求体是文件的原始字节（同 `/packages/import`）。

        只读不写：拿回来的 `text` 接着走 `/import/manuscript/preview` 与 `/import/manuscript`，拆章一套（`word_import.py` 头上）。
        认不出、读不了的回 400，`detail` 是给作者看的那句话。解析是纯计算，放进线程池，不卡住别的请求。
        """
        from starlette.concurrency import run_in_threadpool

        from .word_import import WordImportError, extract_word_text

        payload = b"".join([chunk async for chunk in request.stream()])
        try:
            return await run_in_threadpool(extract_word_text, payload, filename)
        except WordImportError as exc:
            return JSONResponse(status_code=400, content={"error": exc.code, "detail": exc.message})

    @app.post("/import/manuscript", response_model=None, responses={200: {"model": TxtImportResponse}})
    def import_manuscript_route(body: ManuscriptImportBody, package: str | None = None) -> dict[str, Any]:
        target = str(selected_package(package))
        before_import(target)
        return import_manuscript(target, body.text, body.overrides, body.filename)

    @app.get("/settings/works-root", response_model=None, responses={200: {"model": WorksRootResponse}})
    def get_works_root() -> dict[str, Any]:
        return works_root_setting()

    @app.put("/settings/works-root", response_model=None, responses={200: {"model": WorksRootResponse}})
    def put_works_root(body: WorksRootBody) -> dict[str, Any]:
        if body.worksRoot.strip() and not Path(body.worksRoot).expanduser().is_absolute():
            raise HTTPException(status_code=400, detail="请填完整路径，比如 /Users/你/书 或 ~/书")
        return save_works_root(body.worksRoot)

    # 备份文件夹（`auto_backup`，EXP-BATCH46 第 1 条，单子 order-be-auto-backup）：同作品文件夹那一格的口径——完整路径、不替作者建、不在就照实说。
    # 这两条和「立即备份」都不算书的写入（`history_write_guard` 跳过）。
    @app.get("/settings/backup-root", response_model=None, responses={200: {"model": BackupRootResponse}})
    def get_backup_root() -> dict[str, Any]:
        return backup_root_setting()

    @app.put("/settings/backup-root", response_model=None, responses={200: {"model": BackupRootResponse}})
    def put_backup_root(body: BackupRootBody) -> dict[str, Any]:
        if body.backupRoot.strip() and not Path(body.backupRoot).expanduser().is_absolute():
            raise HTTPException(status_code=400, detail="请填完整路径，比如 /Volumes/备份盘/书 或 ~/Dropbox/书")
        saved = save_backup_root(body.backupRoot)
        # 换了文件夹：下一笔写入就去看新文件夹里是什么样，不等上一个文件夹算出来的那一小时。
        auto_backup.forget()
        return saved

    @app.post("/backups/run", response_model=None, responses={200: {"model": BackupRunResponse}})
    def run_backups_route() -> dict[str, Any] | JSONResponse:
        """「立即备份」：书架上的每一本都备一次（不看有没有写入、不看过没过一小时），回每一本成没成、没成的为什么。"""
        try:
            target = auto_backup.checked_root()
        except auto_backup.BackupRefused as refused:
            return JSONResponse(status_code=409, content={"error": refused.code, "detail": refused.detail})
        root = works_root().expanduser().resolve()
        books: list[tuple[str, str, Path]] = []
        for name in package_names(root):
            try:
                title = str(load_package_detail(root / name)["title"])
            except (OSError, PackageError, sqlite3.Error):
                title = name.removesuffix(PACKAGE_SUFFIX)
            books.append((name, title, root / name))
        results = auto_backup.backup_books(books, target)
        return {"results": [{"name": one.name, "title": one.title, "ok": one.ok, "reason": one.reason} for one in results]}

    @app.get("/settings/model", response_model=None, responses={200: {"model": ModelSettingsResponse}})
    def get_model_settings(package: str | None = None) -> dict[str, Any]:
        from .settings import model_view
        selected = selected_package(package) if package is not None or app.state.default_package is not None else None
        return model_view(str(selected) if selected is not None else None)

    # ~~`GET` / `PUT /settings/collaboration`~~（「超时时间（分钟）」「跨章超过超时时间时，直接开新对话」两项）：作者 11-10「取消这个设定，只要用户不换对话，
    # 就应该永远在这个对话里。因为现在对话不以章节为锚定了」（EXP-BATCH13 单 32）。这一条里只有那两项，整条拿掉，~~留一个空壳~~：前端那一半把
    # 读它的地方一起拿掉；还没跟上的老前端读到 404，照它原来「读不回来」那一路退回默认，行为跟从前一样。老设置文件里那两个键照样能读，见
    # `settings.LEGACY_COLLAB_THREAD_KEYS`。

    @app.put("/settings/provider", response_model=None, responses={200: {"model": SettingsSavedResponse}})
    def put_provider_settings(body: ProviderSettingsBody) -> dict[str, Any]:
        from .settings import write_provider
        return write_provider(body.baseUrl, body.apiKey, body.enabledModels, body.profileId, body.name, body.keyless, body.protocol)

    @app.put("/settings/provider/profiles/{profile_id}/enabled", response_model=None, responses={200: {"model": SettingsSavedResponse}})
    def set_provider_enabled(profile_id: str, body: ProviderEnabledBody) -> dict[str, Any]:
        from .settings import set_profile_enabled
        try:
            return set_profile_enabled(profile_id, body.enabled)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail="profile not found") from exc

    # 这一档的这个模型能接多长（单 33 第一步 ②）：作者填的数；`tokens: null` 清掉，回到内置的表 / 128k。撞过「太长」记下的那一下跟着作废。
    # 只动全局设置，不碰书。没有这一档 404；这一档里没有这个模型 400。
    @app.put("/settings/provider/profiles/{profile_id}/context-window", response_model=None,
             responses={200: {"model": SettingsSavedResponse}})
    def set_provider_context_window(profile_id: str, body: ContextWindowBody) -> dict[str, Any]:
        from .settings import set_context_window
        try:
            return set_context_window(profile_id, body.model, body.tokens)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail="profile not found") from exc

    @app.patch("/settings/provider/profiles/{profile_id}", response_model=None, responses={200: {"model": SettingsSavedResponse}})
    def rename_provider_profile(profile_id: str, body: ProviderProfileRenameBody) -> dict[str, Any]:
        from .settings import rename_provider
        try:
            return rename_provider(profile_id, body.name)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail="profile not found") from exc

    @app.delete("/settings/provider/profiles/{profile_id}", response_model=None, responses={200: {"model": ProfileDeletedResponse}})
    def delete_provider_profile(profile_id: str) -> dict[str, Any]:
        from .settings import delete_provider
        return delete_provider(profile_id)

    @app.post("/settings/provider/models", response_model=None, responses={200: {"model": ProviderModelsResponse}})
    async def post_provider_models(body: ProviderSettingsBody) -> dict[str, Any]:
        from openai import AsyncOpenAI
        try:
            from .settings import safe_api_key, user_settings
            saved = user_settings()
            profiles = saved.get("profiles")
            target = None
            if isinstance(profiles, list):
                target = next((item for item in profiles if isinstance(item, dict) and item.get("id") == body.profileId), None)
            if not isinstance(target, dict):
                return {"models": [], "error": "model_list_failed", "reason": "找不到这个服务商档案"}
            saved_provider = target
            saved_base = saved_provider.get("baseUrl")
            saved_key = saved_provider.get("apiKey") if isinstance(saved_provider, dict) else None
            keyless = bool(saved_provider.get("keyless", False)) if isinstance(saved_provider, dict) else False
            same_base = isinstance(saved_base, str) and saved_base.rstrip("/") == body.baseUrl.rstrip("/")
            if body.apiKey is None and not same_base and not keyless:
                return {"models": [], "error": "model_list_failed", "reason": "这个地址还没有密钥，请先填写"}
            request_key = None if keyless else (body.apiKey if body.apiKey is not None else saved_key)
            from .settings import (
                MODEL_LIST_NOT_A_LIST,
                list_anthropic_models,
                list_gemini_models,
                profile_protocol,
            )
            protocol = body.protocol or profile_protocol(saved_provider)
            if protocol == "anthropic":
                # Anthropic 协议：`GET {根}/v1/models`，带 `x-api-key`（无需 key 的不带）和 `anthropic-version`。
                try:
                    models = await list_anthropic_models(body.baseUrl, request_key if isinstance(request_key, str) else None)
                except TypeError:
                    return {"models": [], "error": "model_list_failed", "reason": MODEL_LIST_NOT_A_LIST}
            elif protocol == "gemini":
                # Gemini 协议（作者 11-24）：`GET {根}/v1beta/models`，key 放 `x-goog-api-key`（无需 key 的不带），只列能生成内容的。
                try:
                    models = await list_gemini_models(body.baseUrl, request_key if isinstance(request_key, str) else None)
                except TypeError:
                    return {"models": [], "error": "model_list_failed", "reason": MODEL_LIST_NOT_A_LIST}
            else:
                client = AsyncOpenAI(base_url=body.baseUrl, api_key=safe_api_key(request_key), timeout=10.0, max_retries=0)
                result = await client.models.list()
                if not isinstance(result.data, list):
                    return {"models": [], "error": "model_list_failed", "reason": MODEL_LIST_NOT_A_LIST}
                models = [item.id for item in result.data]
            from .settings import save_available_models
            save_available_models(models, body.baseUrl, body.profileId)
            return {"models": models}
        except Exception as exc:  # noqa: BLE001 - provider SDK errors vary by transport
            # 按状态码说（单子 order-be-request-shape I7，`settings.model_list_failure_reason`）；~~除了 401 和超时一律「无法连接」~~。
            from .settings import model_list_failure_reason
            return {"models": [], "error": "model_list_failed", "reason": model_list_failure_reason(exc)}

    @app.put("/settings/agent", response_model=None, responses={200: {"model": SettingsSavedResponse}})
    def put_agent_settings(body: AgentSettingsBody, package: str | None = None) -> dict[str, Any]:
        from .settings import write_agent
        selected = app.state.default_package
        return write_agent(
            str(selected) if selected is not None else None,
            body.profileId,
            body.model,
            body.reasoningEffort,
            body.profileName,
        )

    # ~~`PUT /settings/embedding`（这本书用哪个嵌入模型）~~：第 2f 步删了。老书 `settings.json` 里的 `embedding` 那一格不读、不删，照常打开。

    @app.put("/settings/organizer", response_model=None, responses={200: {"model": SettingsSavedResponse}})
    def put_organizer_settings(body: OrganizerSettingsBody) -> dict[str, Any]:
        from .settings import write_organizer
        return write_organizer(body.profileId, body.model, body.reasoningEffort)

    @app.put("/settings/writer", response_model=None, responses={200: {"model": SettingsSavedResponse}})
    def put_writer_settings(body: WriterSettingsBody) -> dict[str, Any]:
        from .settings import write_writer
        return write_writer(body.profileId, body.model, body.reasoningEffort)

    # 智能体人设（作者 11-12，单子 order-be-persona，合同 contracts/persona.json）：存在这台电脑的全局设置里（同模型档案），不碰书。写入一律回整份
    # （新建另带 `id`）。没有这个 id 404 `persona_not_found`；名称空着 / 重名 / 超上限、描述空着 422 `invalid_persona`（描述不设上限），detail 是上屏的那一句。
    def persona_write(write: Callable[[], dict[str, Any]]) -> dict[str, Any] | JSONResponse:
        from . import persona
        try:
            return write()
        except persona.PersonaNotFound:
            return JSONResponse(status_code=404, content={"error": "persona_not_found", "detail": persona.NOT_FOUND})
        except persona.PersonaError as exc:
            return JSONResponse(status_code=422, content={"error": "invalid_persona", "detail": str(exc)})

    # 外面的 AI 工具经 MCP 连进来用的那把钥匙（设计 docs/ai-decide/design-mcp.md 第一节；作者 11-26 定要钥匙）：设置里「在 AI 工具里连接」那一页看、换。
    # 存在这台电脑的全局设置里（`settings.mcp_key`），不动书；换钥匙那一下同别的设置写入一样过 `history_write_guard`（当天第一次写会打那个点，没写书）。
    def mcp_connection(request: Request, key: str) -> dict[str, Any]:
        """钥匙、入口路径，加 MCP 第一步 1b 那两格（fe 代做后端，CONTROL 11-26 定）：`url` 照这一次请求进来的那个监听地址拼（开发版页面在 5174、经 vite
        反代进来，`scope["server"]` 仍是后台自己的 127.0.0.1:8000；便携版同一个端口）；`dataDir` 是设置（连服务商 API Key）所在的文件夹；`confirmElicit`
        是采纳和批准交接单前是否要求外部工具弹框确认的全局开关（作者 2026-11-29 拍板默认关闭）。"""
        from .settings import user_settings_path
        server = request.scope.get("server")
        url = None if not server else f"http://{server[0]}:{server[1]}/mcp"
        return {
            "key": key,
            "path": "/mcp",
            "url": url,
            "dataDir": str(user_settings_path().parent.resolve()),
            "confirmElicit": mcp_confirm_elicit(),
        }

    @app.get("/settings/mcp", response_model=None, responses={200: {"model": McpConnectionResponse}})
    def get_mcp_connection(request: Request) -> dict[str, Any]:
        """连接钥匙（没有就现生成一把）、入口路径 `/mcp`、整条地址、设置所在的文件夹与弹框确认开关。"""
        return mcp_connection(request, mcp_key())

    @app.post("/settings/mcp/key", response_model=None, responses={200: {"model": McpConnectionResponse}})
    def post_mcp_key(request: Request) -> dict[str, Any]:
        """换一把新钥匙：旧的当场作废，已经连着的 AI 工具下一次调用就连不上，要照新钥匙重新配。"""
        return mcp_connection(request, rotate_mcp_key())

    @app.put("/settings/mcp/confirm", response_model=None, responses={200: {"model": McpConnectionResponse}})
    def put_mcp_confirm(request: Request, body: McpConfirmBody) -> dict[str, Any]:
        """切换「采纳和批准交接单前要求外部 AI 工具弹框确认」全局开关；实时生效，无需重启或重连 MCP。"""
        set_mcp_confirm_elicit(body.confirmElicit)
        return mcp_connection(request, mcp_key())

    @app.get("/settings/personas", response_model=None, responses={200: {"model": PersonaSettingsResponse}})
    def get_personas() -> dict[str, Any]:
        from .persona import personas_view
        return personas_view()

    @app.post("/settings/personas", response_model=None, responses={200: {"model": PersonaCreatedResponse}})
    def post_persona(body: PersonaBody) -> dict[str, Any] | JSONResponse:
        from .persona import create_persona
        return persona_write(lambda: create_persona(body.model_dump()))

    @app.put("/settings/personas/enabled", response_model=None, responses={200: {"model": PersonaSettingsResponse}})
    def put_personas_enabled(body: PersonaEnabledBody) -> dict[str, Any] | JSONResponse:
        """开关：关掉不删人设、不清选用的那一个。关着时协作那一轮和没有这个功能时完全一样。"""
        from .persona import set_enabled
        return persona_write(lambda: set_enabled(body.enabled))

    @app.put("/settings/personas/active", response_model=None, responses={200: {"model": PersonaSettingsResponse}})
    def put_personas_active(body: PersonaActiveBody) -> dict[str, Any] | JSONResponse:
        """选用哪一个（同一时间只用一个；`null` = 不用）。正在回答的那一轮照开跑时那一个，下一轮起用新的。"""
        from .persona import set_active
        return persona_write(lambda: set_active(body.activeId))

    @app.put("/settings/personas/model", response_model=None, responses={200: {"model": PersonaSettingsResponse}})
    def put_personas_model(body: PersonaModelBody) -> dict[str, Any] | JSONResponse:
        """改写用哪一个模型（作者 11-12 补）。档案不在 422 `invalid_persona`；停用了、模型没勾的照存，回包的 `rewriteModelStatus` 说（同正文模型）。"""
        from .persona import set_rewrite_model
        from .settings import ModelUnavailableError
        try:
            return persona_write(lambda: set_rewrite_model(body.profileId, body.model))
        except ModelUnavailableError as exc:
            return JSONResponse(status_code=422, content={"error": "invalid_persona", "detail": f"{exc}。"})

    @app.put("/settings/personas/show-original", response_model=None, responses={200: {"model": PersonaSettingsResponse}})
    def put_personas_show_original(body: PersonaShowOriginalBody) -> dict[str, Any] | JSONResponse:
        """「未改写完成前显示原文」（作者 11-12，单子 order-persona-3）：开着时主请求期间前端先显示原回复，改写一开始换成人设回复；关着时主请求期间只说
        「正在生成回复…」。后端两种都照常推原回复。正在回答的那一轮照开跑时那一份（`navelstar.persona` 的 waiting 里带着），下一轮起用新的。"""
        from .persona import set_show_original
        return persona_write(lambda: set_show_original(body.showOriginalWhileRewriting))

    @app.put("/settings/personas/{persona_id}", response_model=None, responses={200: {"model": PersonaSettingsResponse}})
    def put_persona(persona_id: str, body: PersonaBody) -> dict[str, Any] | JSONResponse:
        from .persona import update_persona
        return persona_write(lambda: update_persona(persona_id, body.model_dump()))

    @app.delete("/settings/personas/{persona_id}", response_model=None, responses={200: {"model": PersonaSettingsResponse}})
    def delete_persona_route(persona_id: str) -> dict[str, Any] | JSONResponse:
        """删一个；删的是正在用的那一个，`activeId` 变 `null`（开关不动）。"""
        from .persona import delete_persona
        return persona_write(lambda: delete_persona(persona_id))

    # 技能（`docs/skills-design.md` §5）。技能跟着人走（`data/skills` + 全局设置），写作守则那一项跟着书走：
    # 开着书才有，主页上要不要露出来由前端定（后端手里还开着刚才那一本时照样回）。
    def skill_writing_rules(package: str | None) -> list[dict[str, Any]] | None:
        selected = Path(package).expanduser() if package else app.state.default_package
        if selected is None:
            return None
        try:
            return load_writing_rules(selected)
        except (PackageNotFoundError, FutureSchemaError):
            # 书挪走了 / 是新版本的书：书那边各处自己会说；技能清单照样列文件技能，只是没有写作守则那一项。
            return None

    @app.get("/skills", response_model=None, responses={200: {"model": SkillListResponse}})
    def get_skills(package: str | None = None) -> dict[str, Any]:
        return skills_listing(skill_writing_rules(package))

    @app.get("/skills/{skill_id}", response_model=None, responses={200: {"model": SkillDetailResponse}})
    def get_skill(skill_id: str, package: str | None = None) -> dict[str, Any]:
        try:
            return skill_detail(skill_id, skill_writing_rules(package))
        except SkillNotFound as exc:
            # 普通的 404（不带 `error`）：前端按 `http_404` 认，说它自己那一句。
            raise HTTPException(status_code=404, detail="没有这个技能") from exc

    @app.put("/skills/{skill_id}/enabled", response_model=None, responses={200: {"model": SkillSummary}})
    def put_skill_enabled(skill_id: str, body: SkillEnabledBody) -> dict[str, Any]:
        try:
            return set_skill_enabled(skill_id, body.enabled)
        except SkillNotToggleable as exc:
            # detail 是给作者的话，前端原样上屏。
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except SkillNotFound as exc:
            raise HTTPException(status_code=404, detail="没有这个技能") from exc

    # ~~`POST /search/index/rebuild`、`GET /search/index`（语义索引的重建和状态）~~：第 2f 步删了，`vector_index.py` 整个删了。老书 `derived/` 里的
    # `index.sqlite3` 留着不碍事：没有谁再读它，也不删它（还原历史清 `derived/` 时照旧清掉，同别的派生物）。

    # 后台整理器（作者 10-26，`organizer.py`）：进度、只读翻看、暂停 / 继续 / 全部重建。只读写 `derived/organizer.sqlite3`，不碰书，
    # 所以锁定、只读锁定都不挡它，也不打「当天第一次改动前」的存档点（`history_write_guard`）。
    @app.get("/organizer/status", response_model=None, responses={200: {"model": OrganizerStatus}})
    def get_organizer_status(package: str | None = None) -> dict[str, Any]:
        from .organizer import organizer_status
        chosen = selected_package(package)
        return organizer_status(chosen, app.state.organizer.worker_for(chosen))

    @app.get("/organizer/chapters", response_model=None, responses={200: {"model": OrganizerChapters}})
    def get_organizer_chapters(
        package: str | None = None,
        first: Annotated[int | None, Query(alias="from", ge=1)] = None,
        last: Annotated[int | None, Query(alias="to", ge=1)] = None,
    ) -> dict[str, Any]:
        from .organizer import organizer_chapters
        chosen = selected_package(package)
        return organizer_chapters(chosen, first, last, app.state.organizer.worker_for(chosen))

    # 名字索引（第 2a 步，`name_index.py`）：名字表和一个「谁」的出现位置，只读。用之前先补扫变了的（`name_index.view`）。
    @app.get("/organizer/names", response_model=None, responses={200: {"model": IndexedNameList}})
    def get_organizer_names(
        package: str | None = None,
        kind: Literal["人物", "地点", "物品", "其他"] | None = None,
        q: str | None = None,
        offset: Annotated[int, Query(ge=0)] = 0,
        limit: Annotated[int, Query(ge=1, le=200)] = 50,
    ) -> dict[str, Any]:
        from .name_index import names_page, view
        return names_page(view(selected_package(package)), kind, q, offset, limit)

    @app.get("/organizer/names/{name_id}", response_model=None, responses={200: {"model": IndexedNameDetail}})
    def get_organizer_name(
        name_id: str,
        package: str | None = None,
        offset: Annotated[int, Query(ge=0)] = 0,
        limit: Annotated[int, Query(ge=1, le=200)] = 50,
    ) -> dict[str, Any]:
        from .name_index import name_detail, view
        detail = name_detail(view(selected_package(package)), name_id, offset, limit)
        if detail is None:
            raise HTTPException(status_code=404, detail="名字表里没有这个名字")
        return detail

    # 未回收事项账、全书地图（第 2b 步，`open_threads.py`、`book_map.py`）：只读。`before` 是「到第几章为止（含）」，不填是账记到的那一章。
    @app.get("/organizer/threads", response_model=None, responses={200: {"model": LedgerThreadList}})
    def get_organizer_threads(
        package: str | None = None,
        status: Literal["open", "resolved", "all"] = "open",
        before: Annotated[int | None, Query(ge=1)] = None,
        offset: Annotated[int, Query(ge=0)] = 0,
        limit: Annotated[int, Query(ge=1, le=200)] = 50,
    ) -> dict[str, Any]:
        from .organizer import organizer_threads
        return organizer_threads(selected_package(package), status, before, offset, limit)

    @app.get("/organizer/map", response_model=None, responses={200: {"model": BookMap}})
    def get_organizer_map(package: str | None = None) -> dict[str, Any]:
        from .organizer import organizer_map
        return organizer_map(selected_package(package))

    @app.post("/organizer/pause", response_model=None, responses={200: {"model": OrganizerStatus}})
    def post_organizer_pause(package: str | None = None) -> dict[str, Any]:
        from .organizer import organizer_status, pause
        chosen = selected_package(package)
        pause(chosen)
        return organizer_status(chosen, app.state.organizer.worker_for(chosen))

    @app.post("/organizer/resume", response_model=None, responses={200: {"model": OrganizerStatus}})
    def post_organizer_resume(package: str | None = None) -> dict[str, Any]:
        from .organizer import organizer_status, resume
        chosen = selected_package(package)
        worker = app.state.organizer.worker_for(chosen)
        resume(chosen, worker)
        return organizer_status(chosen, worker)

    @app.post("/organizer/rebuild", response_model=None, responses={200: {"model": OrganizerStatus}})
    def post_organizer_rebuild(package: str | None = None) -> dict[str, Any]:
        from .organizer import organizer_status, rebuild
        chosen = selected_package(package)
        rebuild(chosen)
        return organizer_status(chosen, app.state.organizer.worker_for(chosen))

    @app.post("/agent/chat", response_model=None, responses={409: {"model": ThreadDeletedRefusal}})
    async def post_agent_chat(request: Request, package: str | None = None) -> Any:
        """Dispatch an AG-UI request using server-owned conversation history.

        往一条已删除的对话里接着说：409 `thread_deleted`，不开跑（单 35）；已归档的接着说就回到显示中。"""
        selected = selected_package(package)
        thread_id = request.headers.get("x-agent-thread-id") or request.query_params.get("threadId")
        if not thread_id:
            raise HTTPException(status_code=422, detail="thread id is required")
        now_time_id = request.headers.get("x-agent-now-time-id") or request.query_params.get("nowTimeId")
        focus_raw = request.headers.get("x-agent-focus") or request.query_params.get("focus") or "{}"
        try:
            focus = json.loads(focus_raw)
        except json.JSONDecodeError:
            raise HTTPException(status_code=422, detail="invalid focus") from None
        if not isinstance(focus, dict):
            raise HTTPException(status_code=422, detail="invalid focus")
        try:
            return await _agent.dispatch(request, str(selected), thread_id=thread_id,
                                         now_time_id=now_time_id, focus=focus)
        except InvalidCollaborationHistoryError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    # 这本书上次开着哪条对话（作者 11-10「刷新后，停在原来开着的那一条」；EXP-BATCH13 单 32）：整本书一个，存在协作库（同 `/ai-mode`），刷新、重开书、
    # 重启程序以后前端照它回到那一条。写**不动书的 revision、不打「当天第一次改动前」那一份快照**（`history_write_guard` 跳过）、不进历史。
    @app.get("/agent/open-thread", response_model=None, responses={200: {"model": OpenThreadState}})
    def get_open_thread(package: str | None = None) -> dict[str, Any]:
        """上次开着哪条对话：`kind` 是 thread（`threadId` 那一条）/ list（停在对话目录）/ new（一条还没说过话的新对话）。记着的那一条已经不在了
        （删了、删掉了最后一轮）→ list，不报错；还没记过也是 list。"""
        from .collab import read_open_thread
        return read_open_thread(str(selected_package(package)))

    @app.put("/agent/open-thread", response_model=None, responses={200: {"model": OpenThreadState}})
    def put_open_thread(body: OpenThreadBody, package: str | None = None) -> dict[str, Any] | JSONResponse:
        """记下开着哪条对话：thread 要带 `threadId`（第一轮还没跑完、库里还没有这一条的也收，读的时候才看在不在），list / new 不带——不合 422。
        几个标签页各写各的，后写的算。交回存下的那一份。"""
        from .collab import set_open_thread
        try:
            return set_open_thread(str(selected_package(package)), body.kind, body.threadId)
        except ValueError as exc:
            return JSONResponse(status_code=422, content={"error": "invalid_request", "detail": str(exc)})

    @app.get("/agent/threads", response_model=None, responses={200: {"model": list[AgentThreadSummary]}})
    def list_agent_threads(package: str | None = None) -> list[dict[str, Any]]:
        from .collab import list_thread_summaries
        selected = selected_package(package)
        package_db_path(selected)
        return list_thread_summaries(str(selected))

    # 外面的 AI 工具没先开一轮就调别的工具的那本账（`mcp_refused`，设计第三节 3.2；MCP 第一步 1b，fe 代做后端，CONTROL 11-26 定）：「协作对话管理」里给作者看。
    # 只读，同别的读接口不要页面钥匙（里面没有密钥：工具名、参数、退回的那一句、客户端名字）。新的在前，最多 50 条；书里还没有协作库是空的。
    @app.get("/agent/mcp-refused", response_model=None, responses={200: {"model": list[McpRefusedCall]}})
    def list_mcp_refused(package: str | None = None) -> list[dict[str, Any]]:
        from .mcp_record import refused_calls
        selected = selected_package(package)
        package_db_path(selected)
        return refused_calls(str(selected))

    # 这条对话现在多长、模型能接多长（单 33 第一步 ②，`context_length.thread_length`）：只读。没有这条对话、整条已删除 404。
    @app.get("/agent/threads/{thread_id}/length", response_model=None, responses={200: {"model": ThreadLength}})
    def get_agent_thread_length(thread_id: str, package: str | None = None) -> dict[str, Any]:
        from .collab import CollaborationNotFound
        from .context_length import thread_length
        selected = selected_package(package)
        package_db_path(selected)
        try:
            return thread_length(str(selected), thread_id)
        except CollaborationNotFound as exc:
            raise HTTPException(status_code=404, detail="thread not found") from exc
        except InvalidCollaborationHistoryError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    # 压缩（单 33 第二步 ⑤，合同 contracts/long-chat-2.json）：只动协作库（`history_write_guard` 跳过），不碰书；只读锁定、全局锁定不影响。
    def _shown_thread(selected: Path, thread_id: str) -> None:
        from .collab import thread_status
        if thread_status(str(selected), thread_id) in (None, "deleted"):
            raise HTTPException(status_code=404, detail="thread not found")

    @app.post("/agent/threads/{thread_id}/compress", response_model=None,
              responses={200: {"model": CompactionStarted}, 409: {"model": CompactionRefusal}})
    def compress_agent_thread(thread_id: str, package: str | None = None) -> dict[str, Any] | JSONResponse:
        # 作者点「压缩」：后台压一次（`compaction.start`），回包不等它；前端照 `GET …/length` 的 `compaction` 看在不在压、最近一次的结果。
        # 正在回答时不行（409 `round_running`）。
        from . import compaction
        from .collab import running_rounds
        selected = selected_package(package)
        package_db_path(selected)
        _shown_thread(selected, thread_id)
        if running_rounds(str(selected), thread_id):
            return JSONResponse(status_code=409, content={"error": "round_running", "detail": "这条对话还在回答，等它说完再压缩"})
        return {"status": "started" if compaction.start(str(selected), thread_id, "manual") else "running"}

    @app.post("/agent/threads/{thread_id}/compress/undo", response_model=None,
              responses={200: {"model": CompactionUndone}, 409: {"model": CompactionRefusal}})
    def undo_agent_thread_compress(thread_id: str, package: str | None = None) -> dict[str, Any] | JSONResponse:
        # 撤回压缩：正在用的那一份不用了，下一轮又整段发（屏幕上本来就是全部轮次）。没压过 409 `not_compressed`。
        from . import compaction
        selected = selected_package(package)
        package_db_path(selected)
        _shown_thread(selected, thread_id)
        if not compaction.undo(str(selected), thread_id):
            return JSONResponse(status_code=409, content={"error": "not_compressed", "detail": "这条对话现在没有压缩"})
        return {"undone": True}

    @app.get("/agent/threads/{thread_id}/summary", response_model=None, responses={200: {"model": ThreadSummaryView}})
    def get_agent_thread_summary(thread_id: str, package: str | None = None) -> dict[str, Any]:
        # 查看摘要（只读）：正在用的那一份；没有 404。
        from . import compaction
        selected = selected_package(package)
        package_db_path(selected)
        _shown_thread(selected, thread_id)
        view = compaction.summary_view(str(selected), thread_id)
        if view is None:
            raise HTTPException(status_code=404, detail="summary not found")
        return view

    @app.get(
        "/agent/threads/{thread_id}", response_model=None,
        responses={200: {"model": AgentThread}},
    )
    def get_agent_thread(thread_id: str, package: str | None = None) -> dict[str, Any]:
        selected = selected_package(package)
        package_db_path(selected)
        if not (selected / "collab.sqlite3").is_file():
            raise HTTPException(status_code=404, detail="thread not found")
        try:
            thread = load_thread(str(selected), thread_id)
        except InvalidCollaborationHistoryError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        if thread is None:
            raise HTTPException(status_code=404, detail="thread not found")
        from .handoff_store import list_handoffs
        from .mcp_record import thread_source
        # 这条对话的交接单（作者 10-26 再改）：顶层也带一份，同 `GET …/handoffs`。外部对话另带来源（MCP 第一步 1b）：页面靠它换成只读、标「来自 …」。
        source = thread_source(str(selected), thread_id)
        return {
            **thread,
            "handoffs": list_handoffs(str(selected), thread_id),
            "source": None if source is None else {"clientName": source["clientName"], "clientVersion": source["clientVersion"]},
        }

    # 交接单（作者 10-26 再改：交接分两段——对话模型起草、作者看、改、放弃，批准那一轮才交给正文模型写；`handoff_store`）。
    @app.get(
        "/agent/threads/{thread_id}/handoffs", response_model=None,
        responses={200: {"model": list[AgentHandoff]}},
    )
    def get_agent_handoffs(thread_id: str, package: str | None = None) -> list[dict[str, Any]]:
        from .handoff_store import list_handoffs
        selected = selected_package(package)
        package_db_path(selected)
        if not (selected / "collab.sqlite3").is_file():
            return []
        return list_handoffs(str(selected), thread_id)

    def handoff_conflict(exc: Any) -> JSONResponse:
        return JSONResponse(status_code=409, content={"error": "handoff_conflict", "detail": str(exc), "current": exc.current})

    @app.post(
        "/agent/threads/{thread_id}/handoffs/{handoff_id}/approve", response_model=None,
        responses={200: {"model": AgentHandoff}},
    )
    async def approve_external_handoff(thread_id: str, handoff_id: str, body: HandoffApproveBody, package: str | None = None) -> Any:
        """作者在网页上批准**外部对话**（外面的 AI 工具经 MCP 开的）里的那张交接单（作者 11-26 定：外面那一路也走交接单；设计第五节 5.2）：核的几道同外面那一路
        `start_writing`（还待批准、版本对得上、不是只读锁定、交接笔记、写在哪 / 锁 / 照应的前文），过了就改成正在写、后台占着，等外面的工具来拿写作要求
        （不再弹框）；30 分钟没来拿回到待批准。网页里自己的对话照旧在对话里点批准（`forwardedProps.approveHandoff`），不走这一条。
        - 不是外部对话、没有这一张：404；不是待批准、版本对不上：409 `handoff_conflict`（带现在那一份）；只读锁定、写在哪对不上、锁着：409 `handoff_refused`。"""
        from . import handoff_store
        selected = selected_package(package)
        package_db_path(selected)
        if not (selected / "collab.sqlite3").is_file():
            raise HTTPException(status_code=404, detail="handoff not found")
        try:
            return await run_in_threadpool(app.state.mcp.approve_from_web, str(selected), thread_id, handoff_id, body.version)
        except handoff_store.HandoffNotFound as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except handoff_store.HandoffConflict as exc:
            return handoff_conflict(exc)
        except ValueError as exc:
            return JSONResponse(status_code=409, content={"error": "handoff_refused", "detail": str(exc)})

    @app.patch(
        "/agent/threads/{thread_id}/handoffs/{handoff_id}", response_model=None,
        responses={200: {"model": AgentHandoff}},
    )
    def patch_agent_handoff(thread_id: str, handoff_id: str, body: HandoffPatchBody, package: str | None = None) -> Any:
        """作者改交接单：整份替换，查法同 `draft_handoff`（写在哪、锁、段号、交接笔记必填；「写在哪」没动的不核死段号）。`version` 不是现在那一版、或者它已经不是待批准的了：409，
        带上现在那一份（`current`）。成了版本加一、`editedBy: author`，回新的那一份。"""
        from . import handoff_store
        from . import writer as writer_module
        selected = selected_package(package)
        package_db_path(selected)
        if not (selected / "collab.sqlite3").is_file():
            raise HTTPException(status_code=404, detail="handoff not found")
        try:
            current = handoff_store.get_handoff(str(selected), thread_id, handoff_id)
        except handoff_store.HandoffNotFound as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        # 先核状态、版本再查内容：作者改的要是旧的那一份，查它对不对没有意义。
        if current["status"] != handoff_store.PENDING:
            return handoff_conflict(handoff_store.HandoffConflict(
                f"这张交接单{handoff_store.STATUS_WORDS.get(current['status'], current['status'])}，不能再改", current))
        if current["version"] != body.version:
            return handoff_conflict(handoff_store.HandoffConflict(
                f"这张交接单现在是第 {current['version']} 版，改的是第 {body.version} 版：先看一眼现在这一份", current))
        handoff = writer_module.handoff_from_dict(body.handoff.model_dump())
        # 「写在哪」没动（卡上只改得了要写什么、笔记那几格）：起草之后书改了也不拦、留底照旧（单子 order-be-writer-auto-resolve：开写、记的时候对着现在的书放）；
        # 动了才照起草那样核死段号、head，重记留底。
        before = writer_module.handoff_from_dict(handoff_store.sheet(str(selected), thread_id, handoff_id))
        kept = writer_module.same_spot(handoff, before)
        problem = writer_module.check_fields(handoff) or writer_module.check_spot(str(selected), thread_id, handoff, follow_book=kept)
        if "error" in problem:
            return JSONResponse(status_code=422, content={"error": "invalid_handoff", "detail": problem["message"]})
        target = before.target_text if kept else writer_module.target_text(str(selected), thread_id, handoff)
        try:
            return handoff_store.author_edit(str(selected), thread_id, handoff_id, body.version, writer_module.stored_sheet(handoff, target))
        except handoff_store.HandoffConflict as exc:
            return handoff_conflict(exc)

    @app.post(
        "/agent/threads/{thread_id}/handoffs/{handoff_id}/discard", response_model=None,
        responses={200: {"model": AgentHandoff}},
    )
    def discard_agent_handoff(thread_id: str, handoff_id: str, package: str | None = None) -> Any:
        """作者放弃这一张：待批准 → 放弃了，能撤回（`…/restore`，作者 10-28）；写好了没加入提议列表的内容照留（~~跟着清空~~）。不是待批准的：409，带上现在那一份。"""
        from . import handoff_store
        selected = selected_package(package)
        package_db_path(selected)
        if not (selected / "collab.sqlite3").is_file():
            raise HTTPException(status_code=404, detail="handoff not found")
        try:
            return handoff_store.discard(str(selected), thread_id, handoff_id)
        except handoff_store.HandoffNotFound as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except handoff_store.HandoffConflict as exc:
            return handoff_conflict(exc)

    @app.post(
        "/agent/threads/{thread_id}/handoffs/{handoff_id}/restore", response_model=None,
        responses={200: {"model": AgentHandoff}},
    )
    def restore_agent_handoff(thread_id: str, handoff_id: str, package: str | None = None) -> Any:
        """作者撤回放弃（作者 10-28「交接单放弃后，应该支持撤回（撤回放弃）」）：放弃了 → 待批准，版本号不变，写好了没加入提议列表的内容（有的话）还在。
        不是放弃了的：409 `handoff_conflict`，带上现在那一份。只读锁定同放弃那一路：不拦（只是改这张交接单的状态，不碰作品、不调模型）。"""
        from . import handoff_store
        selected = selected_package(package)
        package_db_path(selected)
        if not (selected / "collab.sqlite3").is_file():
            raise HTTPException(status_code=404, detail="handoff not found")
        try:
            return handoff_store.restore(str(selected), thread_id, handoff_id)
        except handoff_store.HandoffNotFound as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except handoff_store.HandoffConflict as exc:
            return handoff_conflict(exc)

    @app.post(
        "/agent/threads/{thread_id}/handoffs/{handoff_id}/record", response_model=None,
        responses={200: {"model": AgentHandoff}},
    )
    def record_agent_handoff(thread_id: str, handoff_id: str, package: str | None = None) -> Any:
        """作者点「加入提议列表」（~~「再记一次」~~，作者 10-28 改名；单子 order-be-keep-unrecorded-prose）：正文模型写好了、没加入提议列表的那一份
        （`unrecordedProse`），照这张交接单**现在**的位置再加一次（锁照查，写在哪和书对不上的对着现在的书放，`writer.record_prose`），不调正文模型、不花钱。加进最近一次起草 / 改
        这张交接单的那一轮（卡就画在那一轮）。
        - 加成了：写好了、挂上那条提议、`unrecordedProse` 清空，回那一份；
        - 加不进去：422 `{error, detail, current}`，原因记进 `lastError`，正文照留；
        - 只读锁定：409 `{error: "readonly", detail, current}`；不是待批准（放弃了的先撤回）、手上没有没加进去的正文：409 `handoff_conflict`。"""
        from . import handoff_store
        from . import writer as writer_module
        from .collab import read_global_lock
        selected = selected_package(package)
        package_db_path(selected)
        if not (selected / "collab.sqlite3").is_file():
            raise HTTPException(status_code=404, detail="handoff not found")
        try:
            current = handoff_store.get_handoff(str(selected), thread_id, handoff_id)
        except handoff_store.HandoffNotFound as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        if read_global_lock(selected):
            return JSONResponse(status_code=409, content={"error": "readonly", "detail": RECORD_READONLY, "current": current})
        try:
            claimed = handoff_store.start_recording(str(selected), thread_id, handoff_id)
        except handoff_store.HandoffConflict as exc:
            return handoff_conflict(exc)
        # 存着的那一份（连留底一起，`handoff_store.sheet`）：写在哪和书对不上的对着现在的书放（`writer.record_prose`）。
        handoff = writer_module.handoff_from_dict(handoff_store.sheet(str(selected), thread_id, handoff_id))
        round_id = str(claimed["updatedRoundId"] or claimed["createdRoundId"])
        recorded: dict[str, Any] | None = None
        try:
            recorded = writer_module.record_prose(str(selected), thread_id, round_id, None, handoff, str(claimed["unrecordedProse"]))
        finally:
            if recorded is None:
                # 加的那一下崩了：别让它一直占着「正在写」，回到待批准、正文照留。
                handoff_store.back_to_pending(str(selected), handoff_id, RECORD_CRASHED)
        if "error" in recorded:
            # 给作者看的那一句（`writer.author_reason`，单子 order-be-keep-unrecorded-prose-fix1）：记进交接单、也是回包里那一句。
            reason = str(recorded["message"])
            reason = writer_module.author_reason(reason if reason.endswith("。") else f"{reason}。", written=True)
            handoff_store.back_to_pending(str(selected), handoff_id, reason)
            return JSONResponse(status_code=422, content={
                "error": recorded["error"], "detail": reason,
                "current": handoff_store.get_handoff(str(selected), thread_id, handoff_id),
            })
        handoff_store.finish_writing(str(selected), handoff_id, str(recorded["item"]["id"]))
        return handoff_store.get_handoff(str(selected), thread_id, handoff_id)

    # 本次会话里刚回完的那一轮用了多少、用的哪个模型（作者 2026-10-15）：它的气泡是流过来的消息拼的，前端按自己发出去时带的 AG-UI runId 来要这一份，
    # 不重读整条对话（`collab.load_round_meta`）。还没存下（停掉的那一轮正在存）、不在这条对话里：404，前端过一会儿再要。
    @app.get(
        "/agent/threads/{thread_id}/runs/{run_id}/meta", response_model=None,
        responses={200: {"model": AgentRoundMeta}},
    )
    def get_agent_round_meta(thread_id: str, run_id: str, package: str | None = None) -> dict[str, Any]:
        from .collab import load_round_meta
        selected = selected_package(package)
        package_db_path(selected)
        if not (selected / "collab.sqlite3").is_file():
            raise HTTPException(status_code=404, detail="round not found")
        meta = load_round_meta(str(selected), thread_id, run_id)
        if meta is None:
            raise HTTPException(status_code=404, detail="round not found")
        return meta

    # ~~POST /agent/threads/{thread_id}/decisions/{call_id}~~：第 6 批收官（order-adopt-b6）后全部 69 类均由后端直接采纳，等待前端报没成的过渡桥已删。

    # 自动模式（作者 10-21）：每一轮正常收尾，前端来问「替作者走下一步」——还待处理的那几条怎么拍板、接下来作者说什么或停下（`auto_step`）。
    # 只问一次模型、不循环、不重试。没有这条对话 404；模型没配好 503（同 `/agent/chat`）；替身那一次出错 502 `auto_step_failed`。
    @app.post(
        "/agent/threads/{thread_id}/auto-step", response_model=None,
        responses={200: {"model": AutoStepResponse}, 502: {"model": AutoStepFailure}},
    )
    async def post_auto_step(thread_id: str, body: AutoStepBody, request: Request, package: str | None = None) -> Any:
        from fastapi.responses import JSONResponse

        from .auto_step import (
            AutoStepFailed,
            AutoStepModelMissing,
            AutoStepThreadMissing,
            run_auto_step,
        )
        selected = selected_package(package)
        package_db_path(selected)
        choice: dict[str, Any] | None = None
        if body.agentChoice is not None:
            try:
                choice = _agent._agent_choice(json.dumps({"forwardedProps": {"agentChoice": body.agentChoice}}).encode())
            except ValueError as exc:
                raise HTTPException(status_code=422, detail=str(exc).replace("forwardedProps.", "")) from exc
        try:
            # 替身那一次调用不走事件流：临时出错自动重试过的（`auto_retry`，作者 11-11）记在这一张里，成了的回包带 `autoRetry`。
            with auto_retry.collecting_notes() as retries:
                stepped = await run_auto_step(str(selected), thread_id, goal=body.goal.strip(), run_id=body.runId, step=body.step,
                                              max_steps=body.maxSteps, choice=choice, still_open=_agent.package_still_open(request),
                                              needs_author=[(one.itemId, one.why) for one in body.needsAuthor or ()])
            return {**stepped, "autoRetry": retries[0] if retries else None}
        except AutoStepThreadMissing as exc:
            raise HTTPException(status_code=404, detail="thread not found") from exc
        except AutoStepModelMissing as exc:
            return JSONResponse(status_code=503, content={"error": exc.error, "detail": exc.detail})
        except AutoStepFailed as exc:
            return JSONResponse(status_code=502, content={"error": "auto_step_failed", **exc.failure})

    # 全自动模式里作者点了停止（单子 order-be-auto-stop，EXP-BATCH5 单 23 · R3）：前端掐断 `auto-step` 那一次请求，后端不会因为断开停下
    # （uvicorn h11 只置 disconnected、BaseHTTPMiddleware 不听断开），所以前端另发这一条明说。记下这一次全自动（`thread_id` + `runId`）停了；
    # 这一次有一步正在后端跑的，等它收完再回（`auto_stop.stop`），`adopted` 是那一步停下生效之前已经写进书的条目 id；没有在跑的马上回 `[]`。
    # 之后同一个 `runId` 再来问 `auto-step`：不问模型、照停下了记一行回包（`next.kind` 是 `author_stopped`）。只记在进程里：进程重启了就忘了，
    # 在路上的那一步跟着进程一起没了。
    @app.post(
        "/agent/threads/{thread_id}/auto-step/stop", response_model=None,
        responses={200: {"model": AutoStepStopResponse}},
    )
    async def post_auto_step_stop(thread_id: str, body: AutoStepStopBody, package: str | None = None) -> dict[str, Any]:
        from .auto_stop import stop
        selected = selected_package(package)
        package_db_path(selected)
        return {"stopped": True, "adopted": await stop(str(selected), thread_id, body.runId)}

    # 等这一轮在后端收完（单子 order-be-auto-stop 第二条）：聊天里点「停止回复」恰好落在 `decide_proposals` 正在线程里写书那一下，书改了、流里
    # 那次工具结果没到前端。前端停下以后按这一轮发出去时带的 AG-UI runId 来问这一条：这一轮还在跑（连同那一笔还在线程里写）就等它收完，最多
    # `agent.RUN_SETTLE_SECONDS` 秒；回 `adopted`（这一轮 AI 采纳成了的条目 id），前端照它接一次书。没有这条对话的协作库 404（同 `…/meta`）。
    @app.get(
        "/agent/threads/{thread_id}/runs/{run_id}/settled", response_model=None,
        responses={200: {"model": AgentRunSettled}},
    )
    async def get_agent_run_settled(thread_id: str, run_id: str, package: str | None = None) -> dict[str, Any]:
        selected = selected_package(package)
        package_db_path(selected)
        if not (selected / "collab.sqlite3").is_file():
            raise HTTPException(status_code=404, detail="thread not found")
        return await _agent.wait_run_settled(str(selected), thread_id, run_id)

    # 这一轮之后 AI 起的标题（作者 11-18，单子 order-ai-thread-title；`thread_title.wait_title`）：等这一轮收完、再等管这一轮的那一次起标题问完才回，
    # `changed` 说 AI 换没换。只读。没有这条对话的协作库 404（同 `…/settled`）。
    @app.get(
        "/agent/threads/{thread_id}/runs/{run_id}/title", response_model=None,
        responses={200: {"model": AgentRunTitle}},
    )
    async def get_agent_run_title(thread_id: str, run_id: str, package: str | None = None) -> dict[str, Any]:
        from .thread_title import wait_title
        selected = selected_package(package)
        package_db_path(selected)
        if not (selected / "collab.sqlite3").is_file():
            raise HTTPException(status_code=404, detail="thread not found")
        return await wait_title(str(selected), thread_id, run_id)

    # 删整条对话 / 删一轮（作者 10-07：「历史协作可以删除单轮，或删除整个thread」）：单 35 起~~真删~~挪进「已删除」，一样不删，在「协作对话管理」
    # 里找得回、撤回删除（`/agent/manage/...`）；规矩写在 `collab.delete_round` 上头。只动协作库。不在（或已经删了）404；那一轮（或这条对话里
    # 某一轮）还在跑 409，detail 是给作者看的那句话。回包照旧 `{deletedRounds, deletedItems}`：挪进已删除的轮次、提议条数。
    @app.delete(
        "/agent/threads/{thread_id}", response_model=None,
        responses={200: {"model": CollabDeleteResponse}},
    )
    def delete_agent_thread(thread_id: str, package: str | None = None) -> dict[str, Any]:
        from .adopt import book_lock
        selected = selected_package(package)
        package_db_path(selected)
        try:
            # 连这条对话里待处理的提议一起删：拿采纳锁，排在正在走的那一趟采纳后面（CONTROL 11-02，见 `adopt.book_lock`）。
            with book_lock(selected):
                return delete_thread(str(selected), thread_id)
        except CollaborationNotFound as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except RoundStillRunning as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    @app.delete(
        "/agent/threads/{thread_id}/rounds/{round_id}", response_model=None,
        responses={200: {"model": CollabDeleteResponse}},
    )
    def delete_agent_round(thread_id: str, round_id: str, package: str | None = None) -> dict[str, Any]:
        from .adopt import book_lock
        selected = selected_package(package)
        package_db_path(selected)
        try:
            with book_lock(selected):
                return delete_round(str(selected), thread_id, round_id)
        except CollaborationNotFound as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except RoundStillRunning as exc:
            raise HTTPException(status_code=409, detail=str(exc)) from exc

    # 调试页（作者 11-15 开发者模式，单子 order-debug-mode 第 3 节，`debug_view.py`）：只读、不建库；分段在后端做；回包里没有任何服务商密钥。
    # 开发者模式只是前端的显示开关，这几个接口照常回。
    @app.get("/agent/debug/threads", response_model=None, responses={200: {"model": DebugThreads}})
    def get_debug_threads(package: str | None = None) -> dict[str, Any]:
        """这本书的全部对话和「技术信息」那一行要的几个数。"""
        from .debug_view import debug_threads
        selected = selected_package(package)
        package_db_path(selected)
        return debug_threads(str(selected))

    @app.get("/agent/debug/rounds", response_model=None, responses={200: {"model": DebugRounds}})
    def get_debug_rounds(thread: str, package: str | None = None) -> dict[str, Any]:
        """一条对话的全部轮次（含已删除的）。没有这条对话 404。"""
        from .debug_view import debug_rounds
        selected = selected_package(package)
        package_db_path(selected)
        try:
            return debug_rounds(str(selected), thread)
        except CollaborationNotFound as exc:
            raise HTTPException(status_code=404, detail="没有这条对话") from exc

    @app.get("/agent/debug/round", response_model=None, responses={200: {"model": DebugRound}})
    def get_debug_round(round_id: Annotated[str, Query(alias="id")], package: str | None = None) -> dict[str, Any]:
        """一轮发给 AI 的全部内容，分七块。没有这一轮 404；存下的消息读不出来 422。"""
        from .debug_view import debug_round
        selected = selected_package(package)
        package_db_path(selected)
        try:
            return debug_round(str(selected), round_id)
        except CollaborationNotFound as exc:
            raise HTTPException(status_code=404, detail="没有这一轮") from exc
        except InvalidCollaborationHistoryError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    # 「协作对话管理」（作者 11-10，EXP-BATCH15 单 35；合同 `contracts/collab-manage.json`）：这本书所有的协作对话——显示中、已归档、已删除——按状态筛、
    # 按第一句搜；点进一条全部轮次都在（已删除的标出来）；归档、取消归档、撤回删除（整条 / 一轮）。没有「彻底删除」、不过期。只动协作库，不打
    # 「当天第一次改动前」那个点（`history_write_guard` 跳过 `/agent/manage/`）。
    @app.get("/agent/manage/threads", response_model=None, responses={200: {"model": list[ManagedThreadSummary]}})
    def list_managed_agent_threads(
        status: ThreadStatus | None = None, q: str | None = None, package: str | None = None,
    ) -> list[dict[str, Any]]:
        """全部对话，最近说过的在前。`status` 只看那一种；`q` 按第一句搜（最早那一轮作者的话，含已删除的那一轮，不分大小写）。"""
        from .collab import list_managed_threads
        selected = selected_package(package)
        package_db_path(selected)
        return list_managed_threads(str(selected), status, q)

    @app.get("/agent/manage/threads/{thread_id}", response_model=None, responses={200: {"model": ManagedThread}})
    def get_managed_agent_thread(thread_id: str, package: str | None = None) -> dict[str, Any]:
        """读一条对话（什么状态都行，时间线上点对话名也开这里）：全部轮次，已删除的 `deleted: true`；全部交接单。没有这条对话 404。"""
        from .handoff_store import list_handoffs
        selected = selected_package(package)
        package_db_path(selected)
        if not (selected / "collab.sqlite3").is_file():
            raise HTTPException(status_code=404, detail="没有这条对话")
        try:
            thread = load_thread(str(selected), thread_id, include_deleted=True)
        except InvalidCollaborationHistoryError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        if thread is None:
            raise HTTPException(status_code=404, detail="没有这条对话")
        return {**thread, "handoffs": list_handoffs(str(selected), thread_id, include_deleted=True)}

    def moved_thread(selected: Path, thread_id: str, action: str) -> dict[str, Any] | JSONResponse:
        from .collab import WrongThreadStatus, move_thread
        try:
            return move_thread(str(selected), thread_id, action)
        except CollaborationNotFound as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except WrongThreadStatus as exc:
            return JSONResponse(status_code=409, content={"error": "wrong_status", "detail": str(exc)})

    @app.post(
        "/agent/manage/threads/{thread_id}/archive", response_model=None,
        responses={200: {"model": ManagedThreadSummary}, 409: {"model": ThreadStatusRefusal}},
    )
    def archive_agent_thread(thread_id: str, package: str | None = None) -> dict[str, Any] | JSONResponse:
        """归档：显示中 → 已归档（不在协作栏列表里，内容一样不少；接着说就自动回到显示中）。不是显示中的 409 `wrong_status`。"""
        return moved_thread(selected_package(package), thread_id, "archive")

    @app.post(
        "/agent/manage/threads/{thread_id}/unarchive", response_model=None,
        responses={200: {"model": ManagedThreadSummary}, 409: {"model": ThreadStatusRefusal}},
    )
    def unarchive_agent_thread(thread_id: str, package: str | None = None) -> dict[str, Any] | JSONResponse:
        """取消归档：已归档 → 显示中（不自动钉成开着的那一条）。不是已归档的 409。"""
        return moved_thread(selected_package(package), thread_id, "unarchive")

    @app.post(
        "/agent/manage/threads/{thread_id}/restore", response_model=None,
        responses={200: {"model": ManagedThreadSummary}, 409: {"model": ThreadStatusRefusal}},
    )
    def restore_agent_thread(thread_id: str, package: str | None = None) -> dict[str, Any] | JSONResponse:
        """撤回删除整条：已删除 → 显示中（不自动钉）；单删过的那几轮照旧是已删除。不是已删除的 409。"""
        return moved_thread(selected_package(package), thread_id, "restore")

    @app.post(
        "/agent/manage/threads/{thread_id}/rounds/{round_id}/restore", response_model=None,
        responses={200: {"model": ManagedThreadSummary}, 409: {"model": ThreadStatusRefusal}},
    )
    def restore_agent_round(thread_id: str, round_id: str, package: str | None = None) -> dict[str, Any] | JSONResponse:
        """撤回删除一轮：回到原来的位置，下一轮又发给模型；这条对话整条删了的话一起回到显示中。回这一条对话。没有这一轮 404；这一轮没删 409。"""
        from .collab import WrongThreadStatus, restore_round
        selected = selected_package(package)
        try:
            return restore_round(str(selected), thread_id, round_id)
        except CollaborationNotFound as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except WrongThreadStatus as exc:
            return JSONResponse(status_code=409, content={"error": "wrong_status", "detail": str(exc)})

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

    @app.get("/app/changelog", response_model=None, responses={200: {"model": AppChangelogResponse}})
    def get_app_changelog() -> dict[str, Any]:
        """这一版的更新说明（EXP-BATCH46 第 2 条）：设置里「关于」那一页、升级提示的「看看改了什么」读它。只读；开发时没有说明，`changelog` 是空串。"""
        return {"version": app_version(), "changelog": app_changelog()}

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
