"""提议与采纳（含删除与恢复）的接口（EXP-BATCH46 第 6 条从 `app.py` 的 `create_app` 原样搬来）。

`app.create_app` 按顺序调各区域的 `register(app)`：路由挂上去的先后就是 OpenAPI 里的先后，别挪。
"""

from __future__ import annotations

from collections.abc import Mapping
from typing import Annotated, Any, Literal
from uuid import uuid4

from fastapi import Body, FastAPI, HTTPException
from fastapi.responses import JSONResponse
from pydantic import Field

from ..app_requests import StrictRequest
from ..change_set import (
    TOMBSTONE_APPLICATION_KINDS,
    BadPayload,
    ChangeApplicationError,
    ChangeStatus,
    PayloadNotEditable,
    ProposalNotPending,
    revert_status,
)
from ..response_models import (
    AdoptBatchUndoResponse,
    AdoptResponse,
    BatchDeletionImpactResponse,
    BatchDeletionKind,
    BatchDeletionResponse,
    BatchDeletionRestoreResponse,
    ChangeItemView,
    ChangeSetView,
    ChapterPairStructure,
    ChapterStructure,
    ChapterStructureUndoResponse,
    RejectVersionsResponse,
    ResponseModel,
    RestoreRemovedResponse,
    RestoreStructureResponse,
    RevisionResponse,
    StructureAlreadyModified,
    TombstoneView,
    UndoResponse,
)
from ..storage import NotFoundError
from .common import package_selector, skips_history_point, takes_history_point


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


def register(app: FastAPI) -> None:
    """提议与采纳（含删除与恢复）：挂到 `app` 上（`create_app` 调；`selected_package` 同原来 `create_app` 里那一个）。"""
    selected_package = package_selector(app)

    # 单 35：缺省不带已删除的轮次 / 整条里的（协作栏、页边卡、「待处理 N 条」、历史红点都读这两条）；`includeDeleted=true`（「协作对话管理」）全带，
    # 每一组都带 `deleted`（缺省那一份全是 false）。
    @app.get("/change-sets", response_model=None, responses={200: {"model": list[ChangeSetView]}})
    def get_change_sets(
        threadId: str | None = None, includeDeleted: bool = False, includeItems: bool = False, package: str | None = None,
    ) -> list[dict[str, Any]]:
        from ..change_set import list_change_sets
        return list_change_sets(str(selected_package(package)), threadId, include_deleted=includeDeleted, include_items=includeItems)

    @app.get("/change-sets/{set_id}/items", response_model=None, responses={200: {"model": list[ChangeItemView]}})
    def get_change_set_items(set_id: str, includeDeleted: bool = False, package: str | None = None) -> list[dict[str, Any]]:
        from ..change_set import list_items
        return list_items(str(selected_package(package)), set_id, include_deleted=includeDeleted)

    @app.get("/change-items", response_model=None, responses={200: {"model": list[ChangeItemView]}})
    def get_change_items(
        status: ChangeStatus | None = None, package: str | None = None
    ) -> list[dict[str, Any]]:
        from ..change_set import list_items
        return list_items(str(selected_package(package)), status=status)

    @app.get("/change-items/{item_id}", response_model=None, responses={200: {"model": ChangeItemView}})
    def get_change_item(item_id: str, package: str | None = None) -> dict[str, Any]:
        from ..change_set import get_item
        item = get_item(str(selected_package(package)), item_id)
        if item is None:
            raise HTTPException(status_code=404, detail="change item not found")
        return item

    @app.patch("/change-items/{item_id}/status", response_model=None, responses={200: {"model": ChangeItemView}})
    @skips_history_point  # 只动协作库、不碰书（COLLABPOINT，作者 12-24）：改提议的结论只记账（`change_set.update_status`）；采纳、撤回写书走 `adopt.py`，那里自己先记点和今日起点（`adopt._session_point`）；前端只用它发「放弃」
    def patch_change_item_status(
        item_id: str, body: ChangeStatusBody, package: str | None = None
    ) -> dict[str, Any] | JSONResponse:
        from ..adopt import STATUS_WORDS, book_lock
        from ..change_set import _UNSET, ProposalNotPending, get_item, update_status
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
    @skips_history_point  # 只动协作库、不碰书（NOWRITE 清点，12-25）：把一条放回待处理只改条目的状态（`change_set.revert_status`）；~~前端先打「撤回变更前」~~
    def post_change_item_revert(item_id: str, package: str | None = None) -> dict[str, Any] | JSONResponse:
        from ..adopt import book_lock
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
    @skips_history_point  # 只动协作库、不碰书（COLLABPOINT，作者 12-24）：「舍弃全部」只把那几版记成已拒绝（`change_set.reject_versions`）
    def post_change_item_reject_versions(item_id: str, package: str | None = None) -> dict[str, Any]:
        from ..adopt import book_lock
        from ..change_set import reject_versions
        selected = str(selected_package(package))
        try:
            with book_lock(selected):
                rejected = reject_versions(selected, item_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="change item not found") from exc
        return {"count": len(rejected), "items": rejected}

    @app.get("/tombstones/{tombstone_id}", response_model=None, responses={200: {"model": TombstoneView}})
    def get_tombstone(tombstone_id: str, package: str | None = None) -> dict[str, Any]:
        from ..tombstone import get
        tombstone = get(str(selected_package(package)), tombstone_id)
        if tombstone is None:
            raise HTTPException(status_code=404, detail="tombstone not found")
        return tombstone

    @app.post("/change-items/{item_id}/restore-removed", response_model=None, responses={200: {"model": RestoreRemovedResponse}})
    @takes_history_point  # 把删掉的放回书里（`tombstone.restore_tombstone`），改的是书（NOWRITE 清点，12-25）：~~标 skips、说前端先打「撤回变更前」~~，前端那条老路已经删了，写之前谁都没记点
    def post_restore_removed(item_id: str, package: str | None = None) -> dict[str, Any] | JSONResponse:
        from ..change_set import get_item
        from ..tombstone import RestoreConflict, get, restore_tombstone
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
    @skips_history_point  # 批量删除的影响面：只读
    def post_deletion_impact(body: DeletionImpactBody, package: str | None = None) -> dict[str, Any]:
        """批量删除的影响面（单子 order-batch-delete-be，PLAN 3.1）：只读。按类合起来的数，每样只数一次（`batch_delete.impact`）；批里已经不在的列在 `missing`。"""
        from ..batch_delete import impact

        return impact(selected_package(package), [item.model_dump() for item in body.items])

    @app.post("/deletions", response_model=None, responses={200: {"model": BatchDeletionResponse}})
    @takes_history_point
    def post_deletions(body: DeletionBody, package: str | None = None) -> dict[str, Any] | JSONResponse:
        """作者自己多选删除那一批（PLAN 3.2）：一个事务全写或全不写，墓碑同一个批号。有一样已经不在：409 `changed`，一个字不写，`missing` 是哪几样。
        锁、只读锁定不拦（只管 AI）。"""
        from ..batch_delete import BatchChanged, delete_batch

        try:
            return delete_batch(selected_package(package), [item.model_dump() for item in body.items])
        except BatchChanged as exc:
            return JSONResponse(status_code=409, content={"error": "changed", "detail": exc.detail, "missing": exc.missing})

    @app.post("/deletions/{batch_id}/restore", response_model=None, responses={200: {"model": BatchDeletionRestoreResponse}})
    @takes_history_point
    def post_deletion_batch_restore(batch_id: str, package: str | None = None) -> dict[str, Any] | JSONResponse:
        """整批拿回（PLAN 3.3、5.1）：倒着逐块放回、一个事务。没有这一批 404；拿回过 409 `already_restored`；书变了、哪一块对不上 409 `already_modified`
        （`detail` 人话，整批一个字不写）。"""
        from ..batch_delete import BatchNotFound, BatchRestoreConflict, restore_batch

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
    @takes_history_point
    def post_tombstone_restore(tombstone_id: str, package: str | None = None) -> dict[str, Any] | JSONResponse:
        """通用的墓碑复原口子（CONTROL 10-06）：作者自己删了之后的 ⌘Z——大纲上删节点（`DELETE /plan-nodes/{id}?tombstone=1`）、
        设定页删概念卡（`DELETE /concepts/{id}?tombstone=1`，连带删掉的关系卡一起回来）。

        墓碑不存在 404；409 的 `error` 分得开、`detail` 都是人话：种类不是这两种 `unsupported_kind`；已经复原过 `already_restored`；
        采纳 AI 提议时删的（有提议的采纳记录指着这一份，撤回在那张提议卡上）`adopted_proposal`；状态对不上 `already_modified`。
        收哪几种、为什么写在 `tombstone.GENERIC_RESTORE_KINDS` 头上。
        """
        from ..tombstone import (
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
        from ..tombstone import batch_of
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
            from ..history_timeline import depends_on

            return JSONResponse(status_code=409, content={"error": "already_modified",
                                                          "detail": plain_reasons(str(tombstone["kind"]), exc.reasons),
                                                          "dependsOn": depends_on(str(selected), tombstone_id)})
        return {"revision": revision}

    def restored_structure(selected: str, application: Mapping[str, Any]) -> dict[str, Any] | JSONResponse:
        """撤回一下拆 / 合、翻成回包：下面两条路由（AI 采纳的撤回、作者自己拆合的撤回）共用这一份（EXP-BATCH10 单 29，~~派发和这两种错各写一份~~）。
        书在那之后被动过 409 `already_modified`（`detail` 是原因那几句）；写完读回来对不上 500。"""
        from ..manuscript_structure import StructureModified, restore_structure

        try:
            return restore_structure(selected, application)
        except RuntimeError as exc:
            return JSONResponse(status_code=500, content={"error": "internal_server_error", "detail": str(exc)})
        except StructureModified as exc:
            return JSONResponse(status_code=409, content={"error": "already_modified", "detail": exc.reasons})

    @app.post("/change-items/{item_id}/restore-structure", response_model=None, responses={200: {"model": RestoreStructureResponse}})
    @takes_history_point  # 撤回 AI 的拆章 / 合章，改的是书（`restored_structure`，NOWRITE 清点，12-25）：~~标 skips、说前端先打「撤回变更前」~~，前端那条老路已经删了，写之前谁都没记点
    def post_restore_structure(item_id: str, package: str | None = None) -> dict[str, Any] | JSONResponse:
        from ..change_set import get_item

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
    # （`chapter_change_application`），再走上面那一份还原。照普通写入打「当天第一次改动前」那个点（标 `takes_history_point`；~~路径不以 `/restore-structure` 结尾~~）。
    @app.post(
        "/chapters/structure-undo", response_model=None,
        responses={200: {"model": ChapterStructureUndoResponse}, 409: {"model": StructureAlreadyModified}},
    )
    @takes_history_point
    def post_chapter_structure_undo(
        body: Annotated[ChapterStructureUndoBody | ChapterSplitIntoNextUndoBody, Body(discriminator="kind")],
        package: str | None = None,
    ) -> dict[str, Any] | JSONResponse:
        """撤回作者自己拆的一章 / 合的几章 / 并入下一章的那一下：`kind` 是 `chapterSplit`（拆分内容独立成章）、`chapterMerge`（合）或
        `chapterSplitIntoNext`（拆分内容并入下一章），`before` / `after` 原样带那一下回包里的两格。回包 `ChapterStructureUndoResponse`（新的 revision、
        还原后的那一份结构，等于 `before`；~~同 AI 采纳的撤回 `RestoreStructureResponse`~~，那一条不回并入下一章那一种）。书在那之后被动过（那几章、它们的节拍、对应正文、同卷的先后，哪一样不再是 `after`）→
        409 `already_modified`，一笔不写。`before` / `after` 不是同一下拆合的前后 → 422 `constraint_violated`（`detail` 是 `not_this_change`），一笔不写。"""
        from ..manuscript_structure import chapter_change_application

        application = chapter_change_application(
            body.kind, body.before.model_dump(by_alias=True), body.after.model_dump(by_alias=True),
        )
        return restored_structure(str(selected_package(package)), application)

    # 采纳 / 撤回搬到后端（作者 11-01「按理说AI调用工具不需要走前端，你这样太耦合了」，设计 `docs/ai-decide/design-adopt-on-backend.md` 3.1、
    # 第七节）：卡上「应用」那一路。`decide_proposals`、全自动替身在进程里直接调同一个 `adopt.adopt_items`，不走这两条路由。
    # 只收 `contracts/adopt-on-backend.json` 里的类，别的类一条一条回 `not_on_backend`、一个字不写（前端照旧走自己那条路）。
    # 判过了的结局（采纳成、没采纳成、为什么）一律 200，各条写在 `results` 里；请求体不对 422，别的标签页切了书 409（中间件）。
    @app.post("/change-items/adopt", response_model=None, responses={200: {"model": AdoptResponse}})
    @skips_history_point  # 采纳 / 撤回搬到后端那几条（`adopt.py`）：判过了才打点，「当天第一次改动前」那个点由入口自己打（三条路一份），判不过的一个点都不多打
    def post_change_items_adopt(body: AdoptBody, package: str | None = None) -> dict[str, Any]:
        from .. import adopt as adopt_module
        seen = None if body.seen is None else {item_id: one.model_dump() for item_id, one in body.seen.items()}
        # 一次给了好几条又没带批号：这几条是一起采纳的，后端起一个（单子 order-batch-delete-be）。
        batch_id = body.batchId if body.batchId is not None else (uuid4().hex if len(body.itemIds) > 1 else None)
        return adopt_module.adopt_items(
            str(selected_package(package)), None, body.itemIds, by="author", seen=seen, batch=body.batch, batch_id=batch_id,
        ).public()

    @app.post("/change-items/batches/{batch_id}/undo", response_model=None, responses={200: {"model": AdoptBatchUndoResponse}})
    @skips_history_point  # 采纳 / 撤回搬到后端那几条（`adopt.py`）：判过了才打点，「当天第一次改动前」那个点由入口自己打（三条路一份），判不过的一个点都不多打
    def post_change_item_batch_undo(batch_id: str, package: str | None = None) -> dict[str, Any]:
        """「撤回这一批」（单子 order-batch-delete-be 第 4 条）：这一趟一起采纳的倒着逐条撤回；撞上撤不回的停在那儿，前面撤回的照旧撤回了（`adopt.undo_batch`）。
        没有这一批 404。"""
        from .. import adopt as adopt_module

        try:
            return adopt_module.undo_batch(str(selected_package(package)), batch_id)
        except adopt_module.AdoptBatchNotFound:
            raise NotFoundError("这一批采纳不存在。") from None

    # 撤得回吗（单 35「协作对话管理」：已删除那几轮里已采纳的，撤不回的灰着「已无法撤回」加一句为什么）：同真点「撤回」那一份判法（`adopt._plan_undo`），
    # 只问不写、不拿采纳锁。没有这一条也是 200（`canUndo: false`、`code: missing`）。
    @app.get("/change-items/{item_id}/undo-check", response_model=None, responses={200: {"model": UndoCheck}})
    def get_change_item_undo_check(item_id: str, package: str | None = None) -> dict[str, Any]:
        from .. import adopt as adopt_module
        return adopt_module.undo_check(str(selected_package(package)), item_id)

    @app.post("/change-items/{item_id}/undo", response_model=None, responses={200: {"model": UndoResponse}})
    @skips_history_point  # 采纳 / 撤回搬到后端那几条（`adopt.py`）：判过了才打点，「当天第一次改动前」那个点由入口自己打（三条路一份），判不过的一个点都不多打
    def post_change_item_undo(item_id: str, body: UndoBody | None = None, package: str | None = None) -> dict[str, Any]:
        from .. import adopt as adopt_module
        confirm = None if body is None else body.confirmInverted
        return adopt_module.undo_item(str(selected_package(package)), item_id, confirm_inverted=confirm).public()

    # 作者直接改提议（作者 10-15 第 4 条）：存改过的那一份、留 AI 原稿（`originalPayload`），采纳用改过的。只对待处理的。
    @app.patch("/change-items/{item_id}/payload", response_model=None, responses={200: {"model": ChangeItemView}})
    @skips_history_point  # 只动协作库、不碰书（COLLABPOINT，作者 12-24）：作者就地改提议内容只改条目那一格、留原稿（`change_set.update_payload`）
    def patch_change_item_payload(
        item_id: str, body: ChangePayloadBody, package: str | None = None
    ) -> dict[str, Any] | JSONResponse:
        from ..adopt import book_lock
        from ..change_set import update_payload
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
    @skips_history_point  # 只动协作库、不碰书（COLLABPOINT，作者 12-24）：换回原稿只改条目那一格（`change_set.reset_payload`）
    def post_change_item_payload_reset(item_id: str, package: str | None = None) -> dict[str, Any] | JSONResponse:
        from ..adopt import book_lock
        from ..change_set import reset_payload
        selected = str(selected_package(package))
        try:
            with book_lock(selected):
                return reset_payload(selected, item_id)
        except KeyError as exc:
            raise HTTPException(status_code=404, detail="change item not found") from exc
        except ProposalNotPending as exc:
            return JSONResponse(status_code=409, content={"error": "not_pending", "detail": str(exc)})
