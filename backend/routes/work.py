"""整本书与应用状态的接口（EXP-BATCH46 第 6 条从 `app.py` 的 `create_app` 原样搬来）。

`app.create_app` 按顺序调各区域的 `register(app)`：路由挂上去的先后就是 OpenAPI 里的先后，别挪。
"""

from __future__ import annotations

import sqlite3
from contextlib import suppress
from typing import Annotated, Any, Literal

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import JSONResponse, StreamingResponse
from pydantic import Field
from starlette.concurrency import run_in_threadpool

from ..app_requests import StrictRequest
from ..collab import read_ai_mode, set_ai_mode
from ..daily_words import today as today_words
from ..data_migration import app_changelog, app_version
from ..events import parse_last_id as parse_last_event_id
from ..events import stream as event_stream
from ..locks import toggle_lock
from ..materials import update_work_title
from ..plan_request_models import BASE_DESCRIPTION
from ..response_models import (
    AiModeState,
    AppChangelogResponse,
    AppVersionResponse,
    LockToggleResponse,
    RevisionResponse,
    TodayWords,
    UpdateSeenResponse,
    UpdateStatus,
    Work,
    WorkRevisionResponse,
)
from ..storage import PackageError, load_work, read_revision
from .common import TitleBase, _base_of, package_selector, skips_history_point, takes_history_point


class AiModeBody(StrictRequest):
    """换档（作者 10-26，单子 order-be-ai-modes）：readonly / review / continuous。全自动模式不存（它是「跑一次」），不收。"""

    mode: Literal["readonly", "review", "continuous"]


class LockToggle(StrictRequest):
    """点一下锁（作者 10-21「锁定」）：锁的哪一种、哪一个；卡的某一版另带 versionKey（时间点 id，最初那一版写 origin）。规矩见 `locks.toggled_locks`。"""

    kind: Literal["volume", "chapter", "beat", "story_line", "plan_node", "time_point", "card", "card_version", "material"]
    id: str = Field(min_length=1)
    versionKey: str | None = None


class WorkPatch(StrictRequest):
    # The sole editable work field is intentionally required; an empty body
    # should be rejected rather than bumping the revision for no change.
    title: str
    base: TitleBase | None = Field(default=None, description=BASE_DESCRIPTION)


def register(app: FastAPI) -> None:
    """整本书与应用状态：挂到 `app` 上（`create_app` 调；`selected_package` 同原来 `create_app` 里那一个）。"""
    selected_package = package_selector(app)

    @app.get("/work", response_model=None, responses={200: {"model": Work}})
    def get_work(
        package: Annotated[str | None, Query(description="Path to a .navelstar package")] = None,
    ) -> JSONResponse:
        # 各节已经是 JSON 数据，直接编码，避免 FastAPI 先把整本书（含每个节拍）递归复制一遍。
        return JSONResponse(load_work(selected_package(package)))

    @app.get("/today-words", response_model=None, responses={200: {"model": TodayWords}})
    def get_today_words(package: str | None = None) -> dict[str, Any]:
        """今天写了多少字（CHAPTERSTATE 第 2 节，`daily_words`）：今天的起点和此刻的全书字数。只读：今天还没改过书就是 `baseline: null`，不替它记。"""
        return today_words(selected_package(package))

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
        from ..settings import app_data_dir
        from ..updater import read_result

        found = read_result(app_data_dir())
        if found is None:
            return {"result": None}
        return {"result": {
            "kind": found["kind"], "fromVersion": found["from"], "toVersion": found["to"], "reason": found["reason"],
            "at": found["at"], "seen": found["seen"],
        }}

    @app.post("/update/seen", response_model=None, responses={200: {"model": UpdateSeenResponse}})
    @skips_history_point  # 改设置不算改书（SETPOINT，作者 12-24）：记在运行文件夹（`mark_seen(app_data_dir())`），不碰书
    def post_update_seen() -> dict[str, Any]:
        from ..settings import app_data_dir
        from ..updater import mark_seen

        return {"seen": mark_seen(app_data_dir())}

    @app.get("/ai-mode", response_model=None, responses={200: {"model": AiModeState}})
    def get_ai_mode(package: str | None = None) -> dict[str, Any]:
        """这本书现在是哪一档（作者 10-26：只读锁定 / 允许修改·复核 / 允许修改·连贯；全自动模式是「跑一次」，不在这里）。没换过档的照旧的只读锁定升上来。"""
        return read_ai_mode(selected_package(package))

    @app.put("/ai-mode", response_model=None, responses={200: {"model": AiModeState}})
    @skips_history_point  # 换档不算改书（NOWRITE，作者 12-25；~~SETPOINT 当成写这本书~~）：`collab.set_ai_mode` 只写协作库（`ai_mode`、`global_lock`、`mode_change`）
    def put_ai_mode(body: AiModeBody, package: str | None = None) -> dict[str, Any]:
        """换档：整本书、所有对话一个档。review / continuous 时「允许修改」的子选项跟着记下；只读锁定那一格（`global_lock`）跟着写，旧版本程序认它。
        档真变了记一行换档（对话里「从 A 换到 B」）。还在等批准的交接单不动：换到连贯修改，它们也不会自己开写。回换完的那一份。"""
        return set_ai_mode(selected_package(package), body.mode)

    @app.post("/locks/toggle", response_model=None, responses={200: {"model": LockToggleResponse}})
    @skips_history_point  # 锁不是书的内容（NOWRITE，CONTROL 12-25 定）：写作品库的 `content_lock` 和 `revision`，历史对比里看不出；还原一份历史时锁跟着那一份走，还原前另存「还原前」
    def post_lock_toggle(body: LockToggle, package: str | None = None) -> dict[str, Any]:
        """点一下（层次多选那一套，`locks.toggled_locks`）：一个事务里写完，回新的 revision 和这一下之后的显式锁。作者从界面点，不经过 AI。"""
        try:
            return toggle_lock(str(selected_package(package)), body.kind, body.id, body.versionKey)
        except ValueError as exc:
            raise HTTPException(status_code=422, detail=str(exc)) from exc

    @app.patch("/work", response_model=None, responses={200: {"model": RevisionResponse}})
    @takes_history_point
    def patch_work(body: WorkPatch, package: str | None = None) -> dict[str, int]:
        return update_work_title(str(selected_package(package)), body.title, _base_of(body))
