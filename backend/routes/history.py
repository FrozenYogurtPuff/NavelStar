"""历史的接口（EXP-BATCH46 第 6 条从 `app.py` 的 `create_app` 原样搬来）。

`app.create_app` 按顺序调各区域的 `register(app)`：路由挂上去的先后就是 OpenAPI 里的先后，别挪。
"""

from __future__ import annotations

from typing import Annotated, Any, Literal, get_args

from fastapi import FastAPI, HTTPException, Query
from fastapi.responses import JSONResponse
from pydantic import Field, model_validator

from ..app_requests import StrictRequest
from ..daily_words import not_writing
from ..history import (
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
    get_chapter_history,
    list_chapter_history,
    list_history,
    rename_version,
    restore_impact,
    restore_version,
)
from ..history_compare import HistoryField, HistoryKind
from ..response_models import BeatTextRange, ResponseModel
from ..take_back import take_back_chapter
from .common import package_selector, skips_history_point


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


def register(app: FastAPI) -> None:
    """历史：挂到 `app` 上（`create_app` 调；`selected_package` 同原来 `create_app` 里那一个）。"""
    selected_package = package_selector(app)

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
        from ..history_timeline import BadCursor, timeline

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
        from ..history_item import filter_comparison

        return filter_comparison(compare_versions(selected_package(package), from_, to), q=q, change=change, kind=kind)

    @app.get("/history/item", response_model=None, responses={200: {"model": HistoryItemHistory}})
    def get_history_item(
        kind: HistoryKind,
        entry_id: Annotated[str, Query(alias="id", description="同 /history/compare 清单里那一条的 id")],
        package: str | None = None,
    ) -> dict[str, Any]:
        """这一样在各份存档里的样子（单 31 第二步 ③）。哪一份里都没有、现在也没有：404。"""
        from ..history_item import item_history

        return item_history(str(selected_package(package)), kind, entry_id)

    @app.get("/history/{version_id}/take-back", response_model=None, responses={200: {"model": HistoryTakeBackPreview}})
    def get_history_take_back(
        version_id: str,
        kind: HistoryKind,
        entry_id: Annotated[str, Query(alias="id", description="同 /history/compare 清单里那一条的 id")],
        package: str | None = None,
    ) -> dict[str, Any]:
        """「只拿回这一样」的预览（单 31 第二步 ②），不写：会变什么、有哪些牵连要一起拿回、拿不拿得回。"""
        from ..history_item import take_back_preview

        return take_back_preview(str(selected_package(package)), version_id, kind, entry_id)

    @app.post("/history/{version_id}/take-back", response_model=None, responses={200: {"model": HistoryTakeBackResponse}})
    @skips_history_point  # History endpoints themselves are excluded because they are metadata actions.
    def post_history_take_back(version_id: str, body: HistoryTakeBackRequest, package: str | None = None) -> Any:
        """「只拿回这一样」（单 31 第二步 ②）：先存「还原前」，再在一个事务里把这一条（和勾上的牵连）换回 / 放回那一份里的样子。
        牵连没勾全 409 `needs_more`（带 `needs`）；拿不回 409 `cannot_take_back`（`detail` 一句人话）。规矩见 `history_item.py` 文件头。"""
        from ..history_item import TakeBackRefused, take_back_item

        # 从历史里拿回一样也是「还原旧版本」，不算今天写的字（CHAPTERSTATE 第 2 节）：前后全书差多少，起点挪多少。
        target = str(selected_package(package))
        try:
            with not_writing(target):
                return take_back_item(target, version_id, body.kind, body.id, [(one.kind, one.id) for one in body.also or []])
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
    @skips_history_point  # History endpoints themselves are excluded because they are metadata actions.
    def patch_history(version_id: str, body: HistoryRename, package: str | None = None) -> dict[str, str]:
        return rename_version(selected_package(package), version_id, body.label)

    @app.delete("/history/{version_id}", response_model=None, responses={200: {"model": HistoryDeletion}})
    @skips_history_point  # History endpoints themselves are excluded because they are metadata actions.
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
    @skips_history_point  # History endpoints themselves are excluded because they are metadata actions.
    def post_chapter_take_back(version_id: str, chapter_id: str, package: str | None = None) -> dict[str, Any]:
        """「只拿回这一章」：先存「还原前」，再把这一章的正文和节拍一趟换回那一份的样子（规矩见 `take_back.py` 文件头）。"""
        target = str(selected_package(package))
        with not_writing(target):  # 同上：拿回一章的旧正文不算今天写的字
            return take_back_chapter(target, chapter_id, version_id)

    @app.post("/history", response_model=None, responses={200: {"model": HistoryVersion}})
    @skips_history_point  # History endpoints themselves are excluded because they are metadata actions.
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
    @skips_history_point  # History endpoints themselves are excluded because they are metadata actions.
    def post_history_restore(version_id: str, package: str | None = None) -> dict[str, Any]:
        # 还原旧版本不算今天写的字（CHAPTERSTATE 第 2 节）：前后全书差多少，「今日」的起点挪多少。
        target = str(selected_package(package))
        with not_writing(target):
            return restore_version(target, version_id)
