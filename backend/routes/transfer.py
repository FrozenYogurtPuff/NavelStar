"""导入导出与作品包的接口（EXP-BATCH46 第 6 条从 `app.py` 的 `create_app` 原样搬来）。

`app.create_app` 按顺序调各区域的 `register(app)`：路由挂上去的先后就是 OpenAPI 里的先后，别挪。
"""

from __future__ import annotations

import logging
import os
import sqlite3
from pathlib import Path
from typing import Annotated, Any, Literal
from urllib.parse import quote

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import FileResponse, JSONResponse, Response
from pydantic import Field, model_validator
from starlette.background import BackgroundTask

from .. import auto_backup, backup_restore
from ..app_requests import StrictRequest
from ..data_migration import (
    MigrationRefused,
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
from ..history import before_import
from ..manuscript_export import (
    ExportFiles,
    ExportFormat,
    ExportScope,
    ExportSelectionError,
    export_manuscript,
)
from ..package_transfer import ExportChoice, export_package, export_parts
from ..response_models import (
    BackupCopyFacts,
    BackupListResponse,
    DataExportPrepared,
    DataImportCancelled,
    DataImported,
    DataImportSummary,
    PackageListResponse,
    PackageNameResponse,
    PackageSelectionResponse,
    ResponseModel,
    SamplePackageResponse,
    TxtImportResponse,
    TxtPreviewResponse,
    WordExtractResponse,
)
from ..sample_book import open_sample_book
from ..settings import (
    backup_root,
    save_last_package,
    works_root,
    works_root_missing_detail,
    works_root_source,
)
from ..storage import (
    PACKAGE_SUFFIX,
    PackageError,
    create_package,
    load_package_detail,
    load_work,
    open_package,
    package_db_path,
    package_names,
)
from ..txt_import import has_loose_chapters, import_manuscript, place_in_book
from .common import (
    NoPackageSelectedError,
    package_selector,
    skips_history_point,
    takes_history_point,
)


class PackageNameBody(StrictRequest):
    name: str


class RestoreBody(StrictRequest):
    """`POST /packages/restore`（书架上「从备份恢复」）：备份文件夹里哪一份（子文件夹名、文件名，同 `GET /packages/backups` 回的），恢复成叫什么的新书
    （不带后缀，同新建作品）。"""

    folder: str
    file: str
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


def register(app: FastAPI) -> None:
    """导入导出与作品包：挂到 `app` 上（`create_app` 调；`selected_package` 同原来 `create_app` 里那一个）。"""
    selected_package = package_selector(app)

    # 两处导出都回 `no-store`（同数据迁移导出，CONTROL 10-30）：整书 TXT 是整本书的正文、作品包连历史版本，别进浏览器的缓存。
    # 写成注释不写 docstring：docstring 会进 OpenAPI 的说明、schema.ts 跟着变。
    @app.get("/export/manuscript", response_model=None)
    def export_current_manuscript(
        package: str | None = None,
        format: ExportFormat = "txt",
        files: ExportFiles = "one",
        scope: ExportScope = "all",
        volumes: Annotated[list[str] | None, Query()] = None,
        start: int | None = None,
        end: int | None = None,
    ) -> Response:
        # 「导出整书」那个小框（EXPORTUSE）：格式 / 范围 / 一个还是每章一个。什么都不带就是原来那一份 TXT，逐字节不变。
        selected = selected_package(package)
        work = load_work(selected)
        try:
            artifact = export_manuscript(work, format, files, scope, volumes or [], start, end)
        except ExportSelectionError as refused:
            return JSONResponse(status_code=400, content={"error": "bad_selection", "detail": refused.message})
        disposition = (
            f'attachment; filename="{artifact.ascii_filename}"; '
            f"filename*=UTF-8''{quote(artifact.filename)}"
        )
        return Response(
            content=artifact.content,
            media_type=artifact.media_type,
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
    @skips_history_point  # 数据迁移：选文件那一步什么都不许写（取消了 data 要原样）；导入换掉的是整个 data，导入前另存的是一份全量备份，不往开着的那本里打存档点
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
    @skips_history_point  # 数据迁移：选文件那一步什么都不许写（取消了 data 要原样）；导入换掉的是整个 data，导入前另存的是一份全量备份，不往开着的那本里打存档点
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
    @skips_history_point  # 数据迁移：选文件那一步什么都不许写（取消了 data 要原样）；导入换掉的是整个 data，导入前另存的是一份全量备份，不往开着的那本里打存档点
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
    @skips_history_point  # 数据迁移：选文件那一步什么都不许写（取消了 data 要原样）；导入换掉的是整个 data，导入前另存的是一份全量备份，不往开着的那本里打存档点
    def cancel_data_import(token: str) -> dict[str, bool]:
        with one_at_a_time():
            cancel_import(token)
        return {"cancelled": True}

    @app.post("/packages", response_model=None, responses={200: {"model": PackageNameResponse}})
    @skips_history_point  # 新建一本书（SWITCHPOINT）：建的是另一本，开着的那一本一个字不动，~~替它打「当天第一次改动前」的点、记今日起点、算一笔写入~~（打开示例书、切书同）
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
    @skips_history_point  # 打开示例书（SWITCHPOINT）：在作品文件夹里造另一本，开着的那一本一个字不动，不替它打点、记今日起点、算写入（同新建）
    def open_sample_package_route() -> dict[str, Any]:
        """书架上「打开示例书」（EXP-BATCH46 第 2 条，作者 12-08 批）：作品文件夹里造一本《巡夜录》、回它的名字，前端接着 `POST /packages/select`。
        已经有同名的回那一本、不覆盖；作品文件夹不在同上一条回 409 `works_root_missing`。见 `backend/sample_book.py`。"""
        name, created = open_sample_book()
        return {"name": name, "created": created}

    # 书架上「从备份恢复」（RESTORE，`backend/backup_restore.py`）：列备份文件夹里的书和各份、看一份里有什么、恢复成一本新书。
    # 只读备份文件夹；恢复不碰开着的那一本、不打开新书，不打点（`skips_history_point`）。和数据迁移同一时刻只做一件（迁移导入整个换掉作品文件夹）。
    @app.get("/packages/backups", response_model=None, responses={200: {"model": BackupListResponse}})
    def list_backups_route() -> dict[str, Any]:
        return backup_restore.list_backups(works_root().expanduser().resolve())

    @app.get("/packages/backups/copy", response_model=None, responses={200: {"model": BackupCopyFacts}})
    def backup_copy_route(folder: str, file: str) -> dict[str, Any] | JSONResponse:
        try:
            return backup_restore.copy_facts(folder, file)
        except backup_restore.RestoreRefused as refused:
            return JSONResponse(status_code=refused.status, content={"error": refused.code, "detail": refused.detail})

    @app.post("/packages/restore", response_model=None, responses={200: {"model": PackageNameResponse}})
    @skips_history_point  # 从备份恢复：在作品文件夹里另建一本新书，开着的那一本一个字不动，不往它里面打存档点
    def restore_backup_route(body: RestoreBody) -> dict[str, str] | JSONResponse:
        name = validate_package_name(body.name)
        with one_at_a_time():
            works = checked_works_root("恢复")
            works.mkdir(parents=True, exist_ok=True)
            try:
                restored = backup_restore.restore_copy(body.folder, body.file, name, works)
            except backup_restore.RestoreRefused as refused:
                return JSONResponse(status_code=refused.status, content={"error": refused.code, "detail": refused.detail})
        return {"name": restored.name}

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
                {"state": "off", "at": None, "failure": None, "failedAt": None}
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
    @skips_history_point  # 切书（SWITCHPOINT）：换的是开着哪一本，两本都一个字不写。~~替换下来的那本打点、记今日起点（切回来显示「今日 0」）~~；那一下 `backups.touch` 换成下面的 `leave`
    def select_package_route(body: PackageNameBody) -> dict[str, Any]:
        name = validate_package_name(body.name, require_suffix=True)
        root = works_root().expanduser().resolve()
        candidate = (root / name).resolve()
        if candidate.parent != root:
            raise HTTPException(status_code=400, detail="package name escapes works root")
        package_db_path(candidate)
        generation = app.state.package_generation + 1
        save_last_package(name, generation)
        previous = app.state.default_package
        app.state.default_package = candidate
        app.state.package_generation = generation
        app.state.events.publish("package", generation=generation)
        # 换下来的那本：告诉自动备份它要走了（`auto_backup.Watcher.leave`），有没备到的下一眼就补，刚打开、后台还没看过它的也不漏。
        # 放在换书之后（换之前那一本取自上面）；同一本、之前没开书不调。这一句出错不挡切书（书在盘上没了也要能切到别的书）。
        backups = getattr(app.state, "backups", None)
        if backups is not None and previous is not None:
            try:
                if Path(previous).expanduser().resolve() != candidate:
                    backups.leave(previous)
            except (OSError, RuntimeError, ValueError) as exc:
                logging.getLogger(__name__).warning("backup leave skipped reason=%s", type(exc).__name__)
        return {"name": name, "generation": generation}

    @app.post("/packages/import", response_model=None, responses={200: {"model": PackageImported}})
    @takes_history_point
    async def import_current_package(request: Request, package: str | None = None) -> dict[str, Any]:
        from ..package_transfer import import_package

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
    @skips_history_point  # 把包里的模型设置加到这台电脑上（单 34）：只动全局设置，不碰书
    def add_imported_model_settings_route(body: ModelSettingsTokenBody) -> dict[str, Any] | JSONResponse:
        # 作者点了「把包里的模型设置加到这台电脑上」（单 34）：加，不覆盖已有档案（同 id 换新 id）。领取码不认得 / 过期 / 用过 404。只动全局设置。
        from ..settings import add_imported_model_settings
        value = app.state.pending_model_settings.take(body.token)
        if value is None:
            return JSONResponse(status_code=404, content={"error": "model_settings_expired",
                                                          "detail": "包里的模型设置已经过期了，重新导入一次再加"})
        return add_imported_model_settings(value)

    @app.post("/import/manuscript/preview", response_model=None, responses={200: {"model": TxtPreviewResponse}})
    @skips_history_point  # 预览：只算会导成什么样，一个字不写（Preview and collaboration-only actions must not create work history.）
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
    @skips_history_point  # Extract only turns a Word file into text (nothing is written); the import that follows takes its own point.
    async def extract_manuscript(request: Request, filename: str = "未命名.docx") -> Any:
        """Word 文档（.docx / .doc / 金山 .wps）→ 纯文本。请求体是文件的原始字节（同 `/packages/import`）。

        只读不写：拿回来的 `text` 接着走 `/import/manuscript/preview` 与 `/import/manuscript`，拆章一套（`word_import.py` 头上）。
        认不出、读不了的回 400，`detail` 是给作者看的那句话。解析是纯计算，放进线程池，不卡住别的请求。
        """
        from starlette.concurrency import run_in_threadpool

        from ..word_import import WordImportError, extract_word_text

        payload = b"".join([chunk async for chunk in request.stream()])
        try:
            return await run_in_threadpool(extract_word_text, payload, filename)
        except WordImportError as exc:
            return JSONResponse(status_code=400, content={"error": exc.code, "detail": exc.message})

    @app.post("/import/manuscript", response_model=None, responses={200: {"model": TxtImportResponse}})
    @takes_history_point
    def import_manuscript_route(body: ManuscriptImportBody, package: str | None = None) -> dict[str, Any]:
        target = str(selected_package(package))
        before_import(target)
        return import_manuscript(target, body.text, body.overrides, body.filename)
