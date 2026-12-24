"""设置的接口（EXP-BATCH46 第 6 条从 `app.py` 的 `create_app` 原样搬来）。

`app.create_app` 按顺序调各区域的 `register(app)`：路由挂上去的先后就是 OpenAPI 里的先后，别挪。
"""

from __future__ import annotations

import sqlite3
from collections.abc import Callable
from pathlib import Path
from typing import Any, Literal

from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from pydantic import Field

from .. import auto_backup
from ..app_requests import StrictRequest
from ..context_length import MAX_CONTEXT_WINDOW, MIN_CONTEXT_WINDOW
from ..response_models import (
    BackupRootResponse,
    BackupRunResponse,
    McpConnectionResponse,
    ModelSettingsResponse,
    PersonaCreatedResponse,
    PersonaSettingsResponse,
    ProfileDeletedResponse,
    ProviderModelsResponse,
    SettingsSavedResponse,
    SkillDetailResponse,
    SkillListResponse,
    SkillSummary,
    WorksRootResponse,
)
from ..settings import (
    backup_root_setting,
    mcp_confirm_elicit,
    mcp_key,
    rotate_mcp_key,
    save_backup_root,
    save_works_root,
    set_mcp_confirm_elicit,
    works_root,
    works_root_setting,
)
from ..skills import (
    SkillNotFound,
    SkillNotToggleable,
    set_skill_enabled,
    skill_detail,
    skills_listing,
)
from ..storage import (
    PACKAGE_SUFFIX,
    FutureSchemaError,
    PackageError,
    PackageNotFoundError,
    load_package_detail,
    load_writing_rules,
    package_names,
)
from .common import package_selector, skips_history_point


class WorksRootBody(StrictRequest):
    worksRoot: str


class BackupRootBody(StrictRequest):
    backupRoot: str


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


def register(app: FastAPI) -> None:
    """设置：挂到 `app` 上（`create_app` 调；`selected_package` 同原来 `create_app` 里那一个）。"""
    selected_package = package_selector(app)

    @app.get("/settings/works-root", response_model=None, responses={200: {"model": WorksRootResponse}})
    def get_works_root() -> dict[str, Any]:
        return works_root_setting()

    @app.put("/settings/works-root", response_model=None, responses={200: {"model": WorksRootResponse}})
    @skips_history_point  # 改设置不算改书（SETPOINT，作者 12-24）：只写这台电脑的全局设置。开着的那一本照旧开着（`package_param_allowed` 认开着的那本、前端不切书），不用告诉自动备份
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
    @skips_history_point  # 设备份文件夹只动这台电脑的设置。自动备份（`auto_backup`，EXP-BATCH46 第 1 条）：不算书的写入，不打点、也不走 `after_write`（不然会顺带算成一笔写入、触发每小时自动保存和下一次备份）
    def put_backup_root(body: BackupRootBody) -> dict[str, Any]:
        if body.backupRoot.strip() and not Path(body.backupRoot).expanduser().is_absolute():
            raise HTTPException(status_code=400, detail="请填完整路径，比如 /Volumes/备份盘/书 或 ~/Dropbox/书")
        saved = save_backup_root(body.backupRoot)
        # 换了文件夹：下一笔写入就去看新文件夹里是什么样，不等上一个文件夹算出来的那一小时。
        auto_backup.forget()
        return saved

    @app.post("/backups/run", response_model=None, responses={200: {"model": BackupRunResponse}})
    @skips_history_point  # 「立即备份」只读书、写到备份文件夹。自动备份（`auto_backup`，EXP-BATCH46 第 1 条）：不算书的写入，不打点、也不走 `after_write`（不然会顺带算成一笔写入、触发每小时自动保存和下一次备份）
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
        from ..settings import model_view
        selected = selected_package(package) if package is not None or app.state.default_package is not None else None
        return model_view(str(selected) if selected is not None else None)

    # ~~`GET` / `PUT /settings/collaboration`~~（「超时时间（分钟）」「跨章超过超时时间时，直接开新对话」两项）：作者 11-10「取消这个设定，只要用户不换对话，
    # 就应该永远在这个对话里。因为现在对话不以章节为锚定了」（EXP-BATCH13 单 32）。这一条里只有那两项，整条拿掉，~~留一个空壳~~：前端那一半把
    # 读它的地方一起拿掉；还没跟上的老前端读到 404，照它原来「读不回来」那一路退回默认，行为跟从前一样。老设置文件里那两个键照样能读，见
    # `settings.LEGACY_COLLAB_THREAD_KEYS`。

    @app.put("/settings/provider", response_model=None, responses={200: {"model": SettingsSavedResponse}})
    @skips_history_point  # 改设置不算改书（SETPOINT，作者 12-24）：模型档案只写这台电脑的全局设置，不碰书
    def put_provider_settings(body: ProviderSettingsBody) -> dict[str, Any]:
        from ..settings import write_provider
        return write_provider(body.baseUrl, body.apiKey, body.enabledModels, body.profileId, body.name, body.keyless, body.protocol)

    @app.put("/settings/provider/profiles/{profile_id}/enabled", response_model=None, responses={200: {"model": SettingsSavedResponse}})
    @skips_history_point  # 改设置不算改书（SETPOINT，作者 12-24）：同上，全局设置
    def set_provider_enabled(profile_id: str, body: ProviderEnabledBody) -> dict[str, Any]:
        from ..settings import set_profile_enabled
        try:
            return set_profile_enabled(profile_id, body.enabled)
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail="profile not found") from exc

    # 这一档的这个模型能接多长（单 33 第一步 ②）：作者填的数；`tokens: null` 清掉，回到内置的表 / 128k。撞过「太长」记下的那一下跟着作废。
    # 只动全局设置，不碰书。没有这一档 404；这一档里没有这个模型 400。
    @app.put("/settings/provider/profiles/{profile_id}/context-window", response_model=None,
             responses={200: {"model": SettingsSavedResponse}})
    @skips_history_point  # 改设置不算改书（SETPOINT，作者 12-24）：同上，全局设置
    def set_provider_context_window(profile_id: str, body: ContextWindowBody) -> dict[str, Any]:
        from ..settings import set_context_window
        try:
            return set_context_window(profile_id, body.model, body.tokens)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail="profile not found") from exc

    @app.patch("/settings/provider/profiles/{profile_id}", response_model=None, responses={200: {"model": SettingsSavedResponse}})
    @skips_history_point  # 改设置不算改书（SETPOINT，作者 12-24）：同上，全局设置
    def rename_provider_profile(profile_id: str, body: ProviderProfileRenameBody) -> dict[str, Any]:
        from ..settings import rename_provider
        try:
            return rename_provider(profile_id, body.name)
        except ValueError as exc:
            raise HTTPException(status_code=400, detail=str(exc)) from exc
        except FileNotFoundError as exc:
            raise HTTPException(status_code=404, detail="profile not found") from exc

    @app.delete("/settings/provider/profiles/{profile_id}", response_model=None, responses={200: {"model": ProfileDeletedResponse}})
    @skips_history_point  # 改设置不算改书（SETPOINT，作者 12-24）：同上，全局设置
    def delete_provider_profile(profile_id: str) -> dict[str, Any]:
        from ..settings import delete_provider
        return delete_provider(profile_id)

    @app.post("/settings/provider/models", response_model=None, responses={200: {"model": ProviderModelsResponse}})
    @skips_history_point  # 改设置不算改书（SETPOINT，作者 12-24）：探服务商、模型清单记进全局设置（`save_available_models`），不碰书
    async def post_provider_models(body: ProviderSettingsBody) -> dict[str, Any]:
        from openai import AsyncOpenAI
        try:
            from ..settings import safe_api_key, user_settings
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
            from ..settings import (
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
            from ..settings import save_available_models
            save_available_models(models, body.baseUrl, body.profileId)
            return {"models": models}
        except Exception as exc:  # noqa: BLE001 - provider SDK errors vary by transport
            # 按状态码说（单子 order-be-request-shape I7，`settings.model_list_failure_reason`）；~~除了 401 和超时一律「无法连接」~~。
            from ..settings import model_list_failure_reason
            return {"models": [], "error": "model_list_failed", "reason": model_list_failure_reason(exc)}

    @app.put("/settings/agent", response_model=None, responses={200: {"model": SettingsSavedResponse}})
    @skips_history_point  # 改设置不算改书（SETPOINT，作者 12-24）：全局设置 + 书文件夹里那份 `settings.json`（只写不读）。那份不进历史版本、不进备份（`BACKUP_CHOICE` 只带库，指纹只算两个库），CONTROL 12-24 定算设置
    def put_agent_settings(body: AgentSettingsBody, package: str | None = None) -> dict[str, Any]:
        from ..settings import write_agent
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
    @skips_history_point  # 改设置不算改书（SETPOINT，作者 12-24）：全局设置
    def put_organizer_settings(body: OrganizerSettingsBody) -> dict[str, Any]:
        from ..settings import write_organizer
        return write_organizer(body.profileId, body.model, body.reasoningEffort)

    @app.put("/settings/writer", response_model=None, responses={200: {"model": SettingsSavedResponse}})
    @skips_history_point  # 改设置不算改书（SETPOINT，作者 12-24）：全局设置
    def put_writer_settings(body: WriterSettingsBody) -> dict[str, Any]:
        from ..settings import write_writer
        return write_writer(body.profileId, body.model, body.reasoningEffort)

    # 智能体人设（作者 11-12，单子 order-be-persona，合同 contracts/persona.json）：存在这台电脑的全局设置里（同模型档案），不碰书。写入一律回整份
    # （新建另带 `id`）。没有这个 id 404 `persona_not_found`；名称空着 / 重名 / 超上限、描述空着 422 `invalid_persona`（描述不设上限），detail 是上屏的那一句。
    def persona_write(write: Callable[[], dict[str, Any]]) -> dict[str, Any] | JSONResponse:
        from .. import persona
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
        from ..settings import user_settings_path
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
    @skips_history_point  # 改设置不算改书（SETPOINT，作者 12-24）：MCP 钥匙在全局设置里
    def post_mcp_key(request: Request) -> dict[str, Any]:
        """换一把新钥匙：旧的当场作废，已经连着的 AI 工具下一次调用就连不上，要照新钥匙重新配。"""
        return mcp_connection(request, rotate_mcp_key())

    @app.put("/settings/mcp/confirm", response_model=None, responses={200: {"model": McpConnectionResponse}})
    @skips_history_point  # 改设置不算改书（SETPOINT，作者 12-24）：全局设置
    def put_mcp_confirm(request: Request, body: McpConfirmBody) -> dict[str, Any]:
        """切换「采纳和批准交接单前要求外部 AI 工具弹框确认」全局开关；实时生效，无需重启或重连 MCP。"""
        set_mcp_confirm_elicit(body.confirmElicit)
        return mcp_connection(request, mcp_key())

    @app.get("/settings/personas", response_model=None, responses={200: {"model": PersonaSettingsResponse}})
    def get_personas() -> dict[str, Any]:
        from ..persona import personas_view
        return personas_view()

    @app.post("/settings/personas", response_model=None, responses={200: {"model": PersonaCreatedResponse}})
    @skips_history_point  # 改设置不算改书（SETPOINT，作者 12-24）：人设在全局设置里（`update_personas`）
    def post_persona(body: PersonaBody) -> dict[str, Any] | JSONResponse:
        from ..persona import create_persona
        return persona_write(lambda: create_persona(body.model_dump()))

    @app.put("/settings/personas/enabled", response_model=None, responses={200: {"model": PersonaSettingsResponse}})
    @skips_history_point  # 改设置不算改书（SETPOINT，作者 12-24）：同上
    def put_personas_enabled(body: PersonaEnabledBody) -> dict[str, Any] | JSONResponse:
        """开关：关掉不删人设、不清选用的那一个。关着时协作那一轮和没有这个功能时完全一样。"""
        from ..persona import set_enabled
        return persona_write(lambda: set_enabled(body.enabled))

    @app.put("/settings/personas/active", response_model=None, responses={200: {"model": PersonaSettingsResponse}})
    @skips_history_point  # 改设置不算改书（SETPOINT，作者 12-24）：同上
    def put_personas_active(body: PersonaActiveBody) -> dict[str, Any] | JSONResponse:
        """选用哪一个（同一时间只用一个；`null` = 不用）。正在回答的那一轮照开跑时那一个，下一轮起用新的。"""
        from ..persona import set_active
        return persona_write(lambda: set_active(body.activeId))

    @app.put("/settings/personas/model", response_model=None, responses={200: {"model": PersonaSettingsResponse}})
    @skips_history_point  # 改设置不算改书（SETPOINT，作者 12-24）：同上
    def put_personas_model(body: PersonaModelBody) -> dict[str, Any] | JSONResponse:
        """改写用哪一个模型（作者 11-12 补）。档案不在 422 `invalid_persona`；停用了、模型没勾的照存，回包的 `rewriteModelStatus` 说（同正文模型）。"""
        from ..persona import set_rewrite_model
        from ..settings import ModelUnavailableError
        try:
            return persona_write(lambda: set_rewrite_model(body.profileId, body.model))
        except ModelUnavailableError as exc:
            return JSONResponse(status_code=422, content={"error": "invalid_persona", "detail": f"{exc}。"})

    @app.put("/settings/personas/show-original", response_model=None, responses={200: {"model": PersonaSettingsResponse}})
    @skips_history_point  # 改设置不算改书（SETPOINT，作者 12-24）：同上
    def put_personas_show_original(body: PersonaShowOriginalBody) -> dict[str, Any] | JSONResponse:
        """「未改写完成前显示原文」（作者 11-12，单子 order-persona-3）：开着时主请求期间前端先显示原回复，改写一开始换成人设回复；关着时主请求期间只说
        「正在生成回复…」。后端两种都照常推原回复。正在回答的那一轮照开跑时那一份（`navelstar.persona` 的 waiting 里带着），下一轮起用新的。"""
        from ..persona import set_show_original
        return persona_write(lambda: set_show_original(body.showOriginalWhileRewriting))

    @app.put("/settings/personas/{persona_id}", response_model=None, responses={200: {"model": PersonaSettingsResponse}})
    @skips_history_point  # 改设置不算改书（SETPOINT，作者 12-24）：同上
    def put_persona(persona_id: str, body: PersonaBody) -> dict[str, Any] | JSONResponse:
        from ..persona import update_persona
        return persona_write(lambda: update_persona(persona_id, body.model_dump()))

    @app.delete("/settings/personas/{persona_id}", response_model=None, responses={200: {"model": PersonaSettingsResponse}})
    @skips_history_point  # 改设置不算改书（SETPOINT，作者 12-24）：同上
    def delete_persona_route(persona_id: str) -> dict[str, Any] | JSONResponse:
        """删一个；删的是正在用的那一个，`activeId` 变 `null`（开关不动）。"""
        from ..persona import delete_persona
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
    @skips_history_point  # 改设置不算改书（SETPOINT，作者 12-24）：关掉的技能记在全局设置（`set_skill_disabled`）
    def put_skill_enabled(skill_id: str, body: SkillEnabledBody) -> dict[str, Any]:
        try:
            return set_skill_enabled(skill_id, body.enabled)
        except SkillNotToggleable as exc:
            # detail 是给作者的话，前端原样上屏。
            raise HTTPException(status_code=422, detail=str(exc)) from exc
        except SkillNotFound as exc:
            raise HTTPException(status_code=404, detail="没有这个技能") from exc
