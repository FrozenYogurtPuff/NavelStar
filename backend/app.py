"""FastAPI application factory. Package path remains request/runtime state."""

from __future__ import annotations

import argparse
import asyncio
import gc
import logging
import os
import re
import sqlite3
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager, suppress
from email.utils import parsedate
from pathlib import Path
from typing import Annotated, Any, Literal, cast

from fastapi import Depends, FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from pydantic import Field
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
    ensure_session_snapshot,
)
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
    AiModeState,
    AppVersionResponse,
    BeatDeletionResponse,
    BeatStructureChange,
    CardCategories,
    CardCategoryCreated,
    CardCategoryDeleted,
    CardCategoryDeleteImpact,
    CardCategoryFieldsImpact,
    CardExistenceImpact,
    CardExistenceInvertedRefusal,
    CardTextTargetMissing,
    CascadeDeletionResponse,
    ChapterCascadeDeletionResponse,
    ChapterDeleteImpact,
    ChapterSplitIntoNextChange,
    ChapterStructureChange,
    ConceptDeleteImpact,
    ConceptDeletionResponse,
    DeleteImpact,
    LockToggleResponse,
    NoNextChapter,
    NoteFolderDeletionResponse,
    PlanDeletionResponse,
    RelationDeletionResponse,
    RevisionResponse,
    StoryLineDeleteImpact,
    StoryLineFieldsImpact,
    TextRefDeletionResponse,
    TimeNodeLocationImpact,
    TombstonedDeletionResponse,
    TombstonedRevisionResponse,
    UpdateSeenResponse,
    UpdateStatus,
    Work,
    WorkRevisionResponse,
)
from .routes import collab, errors, history, proposals, search_replace, settings, transfer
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
    PackageError,
    PackageNotFoundError,
    load_work,
    package_names,
    package_schema_version,
    read_revision,
)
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

    history.register(app)

    proposals.register(app)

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
