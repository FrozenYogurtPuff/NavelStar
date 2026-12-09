"""通用的错误处理：领域错误翻成状态码和 `{"error", "detail"}`（EXP-BATCH46 第 6 条从 `app.py` 的 `create_app` 原样搬来）。

只属于一个区域的错误处理（数据迁移、设定卡那几个）跟着那个区域的文件走。错误处理按异常类查，挂的先后不影响结果。
"""

from __future__ import annotations

import sqlite3
from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse

from .. import base_check
from .. import manuscript as _manuscript
from ..card_categories import CategoryConstraintError
from ..change_set import ChangeApplicationError
from ..field_templates import FieldTemplateError
from ..history import HistoryConstraintError, InvalidSnapshotError
from ..manuscript import DuplicateIdError
from ..manuscript_structure import NoNextChapterError
from ..materials import MaterialConstraintError
from ..notes import NoteConstraintError
from ..plan import DuplicatePlanIdError, PlanConstraintError, WriteBusyError
from ..settings import ModelUnavailableError
from ..storage import FutureSchemaError, NotFoundError, PackageError, PackageNotFoundError
from ..timeline import (
    DuplicateTimeNodeError,
    TimeNodeConstraintError,
    TimeNodeNotFoundError,
    TimeNodeRegroupMismatch,
)
from ..txt_import import PreviewTextMissingError
from .common import NoPackageSelectedError, PackageGenerationConflict, PackageNotInWorksRootError

PACKAGE_NOT_IN_WORKS_ROOT = "这本书不在作品文件夹里。"


def register(app: FastAPI) -> None:
    """把通用的错误处理挂到 `app` 上（`create_app` 调）。"""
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
