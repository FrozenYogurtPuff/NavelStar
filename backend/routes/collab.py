"""协作（AI 对话、交接、后台整理）的接口（EXP-BATCH46 第 6 条从 `app.py` 的 `create_app` 原样搬来）。

`app.create_app` 按顺序调各区域的 `register(app)`：路由挂上去的先后就是 OpenAPI 里的先后，别挪。
"""

from __future__ import annotations

import json
from pathlib import Path
from typing import Annotated, Any, Literal

from fastapi import FastAPI, HTTPException, Query, Request
from fastapi.responses import JSONResponse
from pydantic import BaseModel, Field, model_validator
from starlette.concurrency import run_in_threadpool

from .. import agent as _agent
from .. import auto_retry
from ..app_requests import StrictRequest
from ..collab import (
    CollaborationNotFound,
    InvalidCollaborationHistoryError,
    RoundStillRunning,
    delete_round,
    delete_thread,
    load_thread,
)
from ..response_models import (
    AdoptResult,
    BookMap,
    CollabDeleteResponse,
    CompactionStarted,
    CompactionUndone,
    IndexedNameDetail,
    IndexedNameList,
    LedgerThreadList,
    McpRefusedCall,
    ModelStatusResponse,
    OpenThreadState,
    OrganizerChapters,
    OrganizerStatus,
    ResponseModel,
    ThreadLength,
    ThreadSourceView,
    ThreadSummaryView,
)
from ..storage import package_db_path
from .common import package_selector, skips_history_point

# ~~class CollaborationSettingsBody~~（`PUT /settings/collaboration` 的「超时时间」「跨章超过超时时间时直接开新对话」）：作者 11-10「取消这个设定，只要用户
# 不换对话，就应该永远在这个对话里」（EXP-BATCH13 单 32），整条路由拿掉了，见 `settings.LEGACY_COLLAB_THREAD_KEYS`。


class OpenThreadBody(StrictRequest):
    """`PUT /agent/open-thread`（单 32）：记下开着哪条对话。`kind` 是 thread（带 `threadId`）/ list（停在对话目录）/ new（一条还没说过话的新对话）。"""

    kind: Literal["thread", "list", "new"]
    threadId: str | None = None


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


def register(app: FastAPI) -> None:
    """协作（AI 对话、交接、后台整理）：挂到 `app` 上（`create_app` 调；`selected_package` 同原来 `create_app` 里那一个）。"""
    selected_package = package_selector(app)

    # ~~`POST /search/index/rebuild`、`GET /search/index`（语义索引的重建和状态）~~：第 2f 步删了，`vector_index.py` 整个删了。老书 `derived/` 里的
    # `index.sqlite3` 留着不碍事：没有谁再读它，也不删它（还原历史清 `derived/` 时照旧清掉，同别的派生物）。

    # 后台整理器（作者 10-26，`organizer.py`）：进度、只读翻看、暂停 / 继续 / 全部重建。只读写 `derived/organizer.sqlite3`，不碰书，
    # 所以锁定、只读锁定都不挡它，也不打「当天第一次改动前」的存档点（`history_write_guard`）。
    @app.get("/organizer/status", response_model=None, responses={200: {"model": OrganizerStatus}})
    def get_organizer_status(package: str | None = None) -> dict[str, Any]:
        from ..organizer import organizer_status
        chosen = selected_package(package)
        return organizer_status(chosen, app.state.organizer.worker_for(chosen))

    @app.get("/organizer/chapters", response_model=None, responses={200: {"model": OrganizerChapters}})
    def get_organizer_chapters(
        package: str | None = None,
        first: Annotated[int | None, Query(alias="from", ge=1)] = None,
        last: Annotated[int | None, Query(alias="to", ge=1)] = None,
    ) -> dict[str, Any]:
        from ..organizer import organizer_chapters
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
        from ..name_index import names_page, view
        return names_page(view(selected_package(package)), kind, q, offset, limit)

    @app.get("/organizer/names/{name_id}", response_model=None, responses={200: {"model": IndexedNameDetail}})
    def get_organizer_name(
        name_id: str,
        package: str | None = None,
        offset: Annotated[int, Query(ge=0)] = 0,
        limit: Annotated[int, Query(ge=1, le=200)] = 50,
    ) -> dict[str, Any]:
        from ..name_index import name_detail, view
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
        from ..organizer import organizer_threads
        return organizer_threads(selected_package(package), status, before, offset, limit)

    @app.get("/organizer/map", response_model=None, responses={200: {"model": BookMap}})
    def get_organizer_map(package: str | None = None) -> dict[str, Any]:
        from ..organizer import organizer_map
        return organizer_map(selected_package(package))

    @app.post("/organizer/pause", response_model=None, responses={200: {"model": OrganizerStatus}})
    @skips_history_point  # 后台整理（`organizer.py`）的暂停 / 继续 / 重建：只管整理器自己，不碰书
    def post_organizer_pause(package: str | None = None) -> dict[str, Any]:
        from ..organizer import organizer_status, pause
        chosen = selected_package(package)
        pause(chosen)
        return organizer_status(chosen, app.state.organizer.worker_for(chosen))

    @app.post("/organizer/resume", response_model=None, responses={200: {"model": OrganizerStatus}})
    @skips_history_point  # 后台整理（`organizer.py`）的暂停 / 继续 / 重建：只管整理器自己，不碰书
    def post_organizer_resume(package: str | None = None) -> dict[str, Any]:
        from ..organizer import organizer_status, resume
        chosen = selected_package(package)
        worker = app.state.organizer.worker_for(chosen)
        resume(chosen, worker)
        return organizer_status(chosen, worker)

    @app.post("/organizer/rebuild", response_model=None, responses={200: {"model": OrganizerStatus}})
    @skips_history_point  # 后台整理（`organizer.py`）的暂停 / 继续 / 重建：只管整理器自己，不碰书
    def post_organizer_rebuild(package: str | None = None) -> dict[str, Any]:
        from ..organizer import organizer_status, rebuild
        chosen = selected_package(package)
        rebuild(chosen)
        return organizer_status(chosen, app.state.organizer.worker_for(chosen))

    # 页面探模型配没配（BACKUP2 第 2 条，`agent.model_readiness`）：只读的 GET，不碰书、不打点、不算写入。~~空的 `POST /agent/chat`~~：
    # 那条标着打点，打开书就多一份「当天第一次改动前」。配好了 200，没配 / 暂时用不了 503（回包同 `/agent/chat`，前端的话一字不变）。
    @app.get("/agent/model-status", response_model=None, responses={200: {"model": ModelStatusResponse}})
    def get_agent_model_status(package: str | None = None) -> Any:
        refusal = _agent.model_readiness(str(selected_package(package)))
        if refusal is not None:
            return JSONResponse(status_code=503, content=refusal)
        return {"configured": True}

    @app.post("/agent/chat", response_model=None, responses={409: {"model": ThreadDeletedRefusal}})
    @skips_history_point  # 聊一轮不算改书（NOWRITE，作者 12-25）：对话、提议都记在协作库；这一轮里 AI 采纳（`decide_proposals` → `adopt.adopt_items`）在写之前自己打点、记起点、看每小时那一份（`adopt._session_point`）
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
        from ..collab import read_open_thread
        return read_open_thread(str(selected_package(package)))

    @app.put("/agent/open-thread", response_model=None, responses={200: {"model": OpenThreadState}})
    @skips_history_point  # 开着哪条对话（EXP-BATCH13 单 32）：切一下对话就写一次，只进协作库、不碰书
    def put_open_thread(body: OpenThreadBody, package: str | None = None) -> dict[str, Any] | JSONResponse:
        """记下开着哪条对话：thread 要带 `threadId`（第一轮还没跑完、库里还没有这一条的也收，读的时候才看在不在），list / new 不带——不合 422。
        几个标签页各写各的，后写的算。交回存下的那一份。"""
        from ..collab import set_open_thread
        try:
            return set_open_thread(str(selected_package(package)), body.kind, body.threadId)
        except ValueError as exc:
            return JSONResponse(status_code=422, content={"error": "invalid_request", "detail": str(exc)})

    @app.get("/agent/threads", response_model=None, responses={200: {"model": list[AgentThreadSummary]}})
    def list_agent_threads(package: str | None = None) -> list[dict[str, Any]]:
        from ..collab import list_thread_summaries
        selected = selected_package(package)
        package_db_path(selected)
        return list_thread_summaries(str(selected))

    # 外面的 AI 工具没先开一轮就调别的工具的那本账（`mcp_refused`，设计第三节 3.2；MCP 第一步 1b，fe 代做后端，CONTROL 11-26 定）：「协作对话管理」里给作者看。
    # 只读，同别的读接口不要页面钥匙（里面没有密钥：工具名、参数、退回的那一句、客户端名字）。新的在前，最多 50 条；书里还没有协作库是空的。
    @app.get("/agent/mcp-refused", response_model=None, responses={200: {"model": list[McpRefusedCall]}})
    def list_mcp_refused(package: str | None = None) -> list[dict[str, Any]]:
        from ..mcp_record import refused_calls
        selected = selected_package(package)
        package_db_path(selected)
        return refused_calls(str(selected))

    # 这条对话现在多长、模型能接多长（单 33 第一步 ②，`context_length.thread_length`）：只读。没有这条对话、整条已删除 404。
    @app.get("/agent/threads/{thread_id}/length", response_model=None, responses={200: {"model": ThreadLength}})
    def get_agent_thread_length(thread_id: str, package: str | None = None) -> dict[str, Any]:
        from ..collab import CollaborationNotFound
        from ..context_length import thread_length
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
        from ..collab import thread_status
        if thread_status(str(selected), thread_id) in (None, "deleted"):
            raise HTTPException(status_code=404, detail="thread not found")

    @app.post("/agent/threads/{thread_id}/compress", response_model=None,
              responses={200: {"model": CompactionStarted}, 409: {"model": CompactionRefusal}})
    @skips_history_point  # 压缩对话：只动协作库，不碰书（Preview and collaboration-only actions must not create work history.）
    def compress_agent_thread(thread_id: str, package: str | None = None) -> dict[str, Any] | JSONResponse:
        # 作者点「压缩」：后台压一次（`compaction.start`），回包不等它；前端照 `GET …/length` 的 `compaction` 看在不在压、最近一次的结果。
        # 正在回答时不行（409 `round_running`）。
        from .. import compaction
        from ..collab import running_rounds
        selected = selected_package(package)
        package_db_path(selected)
        _shown_thread(selected, thread_id)
        if running_rounds(str(selected), thread_id):
            return JSONResponse(status_code=409, content={"error": "round_running", "detail": "这条对话还在回答，等它说完再压缩"})
        return {"status": "started" if compaction.start(str(selected), thread_id, "manual") else "running"}

    @app.post("/agent/threads/{thread_id}/compress/undo", response_model=None,
              responses={200: {"model": CompactionUndone}, 409: {"model": CompactionRefusal}})
    @skips_history_point  # 压缩对话：只动协作库，不碰书（Preview and collaboration-only actions must not create work history.）
    def undo_agent_thread_compress(thread_id: str, package: str | None = None) -> dict[str, Any] | JSONResponse:
        # 撤回压缩：正在用的那一份不用了，下一轮又整段发（屏幕上本来就是全部轮次）。没压过 409 `not_compressed`。
        from .. import compaction
        selected = selected_package(package)
        package_db_path(selected)
        _shown_thread(selected, thread_id)
        if not compaction.undo(str(selected), thread_id):
            return JSONResponse(status_code=409, content={"error": "not_compressed", "detail": "这条对话现在没有压缩"})
        return {"undone": True}

    @app.get("/agent/threads/{thread_id}/summary", response_model=None, responses={200: {"model": ThreadSummaryView}})
    def get_agent_thread_summary(thread_id: str, package: str | None = None) -> dict[str, Any]:
        # 查看摘要（只读）：正在用的那一份；没有 404。
        from .. import compaction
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
        from ..handoff_store import list_handoffs
        from ..mcp_record import thread_source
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
        from ..handoff_store import list_handoffs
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
    @skips_history_point  # 批准交接单不算改书（NOWRITE，作者 12-25）：只改交接单的状态、让正文模型写出提议，都在协作库；采纳另走 `adopt.adopt_items`、自己打点
    async def approve_external_handoff(thread_id: str, handoff_id: str, body: HandoffApproveBody, package: str | None = None) -> Any:
        """作者在网页上批准**外部对话**（外面的 AI 工具经 MCP 开的）里的那张交接单（作者 11-26 定：外面那一路也走交接单；设计第五节 5.2）：核的几道同外面那一路
        `start_writing`（还待批准、版本对得上、不是只读锁定、交接笔记、写在哪 / 锁 / 照应的前文），过了就改成正在写、后台占着，等外面的工具来拿写作要求
        （不再弹框）；30 分钟没来拿回到待批准。网页里自己的对话照旧在对话里点批准（`forwardedProps.approveHandoff`），不走这一条。
        - 不是外部对话、没有这一张：404；不是待批准、版本对不上：409 `handoff_conflict`（带现在那一份）；只读锁定、写在哪对不上、锁着：409 `handoff_refused`。"""
        from .. import handoff_store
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
    @skips_history_point  # 只动协作库、不碰书（COLLABPOINT，作者 12-24）：作者改交接单只写协作库里那一行（`handoff_store.author_edit`）；`check_spot`、`target_text` 只读书
    def patch_agent_handoff(thread_id: str, handoff_id: str, body: HandoffPatchBody, package: str | None = None) -> Any:
        """作者改交接单：整份替换，查法同 `draft_handoff`（写在哪、锁、段号、交接笔记必填；「写在哪」没动的不核死段号）。`version` 不是现在那一版、或者它已经不是待批准的了：409，
        带上现在那一份（`current`）。成了版本加一、`editedBy: author`，回新的那一份。"""
        from .. import handoff_store
        from .. import writer as writer_module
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
    @skips_history_point  # 只动协作库、不碰书（COLLABPOINT，作者 12-24）：放弃交接单只改它的状态（`handoff_store.discard`）
    def discard_agent_handoff(thread_id: str, handoff_id: str, package: str | None = None) -> Any:
        """作者放弃这一张：待批准 → 放弃了，能撤回（`…/restore`，作者 10-28）；写好了没加入提议列表的内容照留（~~跟着清空~~）。不是待批准的：409，带上现在那一份。"""
        from .. import handoff_store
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
    @skips_history_point  # 只动协作库、不碰书（COLLABPOINT，作者 12-24）：撤回放弃只改它的状态（`handoff_store.restore`）
    def restore_agent_handoff(thread_id: str, handoff_id: str, package: str | None = None) -> Any:
        """作者撤回放弃（作者 10-28「交接单放弃后，应该支持撤回（撤回放弃）」）：放弃了 → 待批准，版本号不变，写好了没加入提议列表的内容（有的话）还在。
        不是放弃了的：409 `handoff_conflict`，带上现在那一份。只读锁定同放弃那一路：不拦（只是改这张交接单的状态，不碰作品、不调模型）。"""
        from .. import handoff_store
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
    @skips_history_point  # 加入提议列表不算改书（NOWRITE，作者 12-25）：把写好的那一份记成一条提议，在协作库；采纳另走 `adopt.adopt_items`、自己打点
    def record_agent_handoff(thread_id: str, handoff_id: str, package: str | None = None) -> Any:
        """作者点「加入提议列表」（~~「再记一次」~~，作者 10-28 改名；单子 order-be-keep-unrecorded-prose）：正文模型写好了、没加入提议列表的那一份
        （`unrecordedProse`），照这张交接单**现在**的位置再加一次（锁照查，写在哪和书对不上的对着现在的书放，`writer.record_prose`），不调正文模型、不花钱。加进最近一次起草 / 改
        这张交接单的那一轮（卡就画在那一轮）。
        - 加成了：写好了、挂上那条提议、`unrecordedProse` 清空，回那一份；
        - 加不进去：422 `{error, detail, current}`，原因记进 `lastError`，正文照留；
        - 只读锁定：409 `{error: "readonly", detail, current}`；不是待批准（放弃了的先撤回）、手上没有没加进去的正文：409 `handoff_conflict`。"""
        from .. import handoff_store
        from .. import writer as writer_module
        from ..collab import read_global_lock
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
        from ..collab import load_round_meta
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
    @skips_history_point  # 全自动一步不算改书（NOWRITE，作者 12-25）：拍「拒绝」只改提议状态；拍「采纳」走 `adopt.adopt_items`，在写之前自己打点、记起点、看每小时那一份
    async def post_auto_step(thread_id: str, body: AutoStepBody, request: Request, package: str | None = None) -> Any:
        from fastapi.responses import JSONResponse

        from ..auto_step import (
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
    @skips_history_point  # 全自动模式点了停止（单子 order-be-auto-stop）：只记下「这一次停了」、等在跑的那一步收完，一个字不写
    async def post_auto_step_stop(thread_id: str, body: AutoStepStopBody, package: str | None = None) -> dict[str, Any]:
        from ..auto_stop import stop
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
        from ..thread_title import wait_title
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
    @skips_history_point  # 只动协作库、不碰书（COLLABPOINT，作者 12-24）：删整条对话连同它待处理的提议，都在协作库里（`collab.delete_thread`）
    def delete_agent_thread(thread_id: str, package: str | None = None) -> dict[str, Any]:
        from ..adopt import book_lock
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
    @skips_history_point  # 只动协作库、不碰书（COLLABPOINT，作者 12-24）：删一轮连同那一轮的提议，都在协作库里（`collab.delete_round`）
    def delete_agent_round(thread_id: str, round_id: str, package: str | None = None) -> dict[str, Any]:
        from ..adopt import book_lock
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
        from ..debug_view import debug_threads
        selected = selected_package(package)
        package_db_path(selected)
        return debug_threads(str(selected))

    @app.get("/agent/debug/rounds", response_model=None, responses={200: {"model": DebugRounds}})
    def get_debug_rounds(thread: str, package: str | None = None) -> dict[str, Any]:
        """一条对话的全部轮次（含已删除的）。没有这条对话 404。"""
        from ..debug_view import debug_rounds
        selected = selected_package(package)
        package_db_path(selected)
        try:
            return debug_rounds(str(selected), thread)
        except CollaborationNotFound as exc:
            raise HTTPException(status_code=404, detail="没有这条对话") from exc

    @app.get("/agent/debug/round", response_model=None, responses={200: {"model": DebugRound}})
    def get_debug_round(round_id: Annotated[str, Query(alias="id")], package: str | None = None) -> dict[str, Any]:
        """一轮发给 AI 的全部内容，分七块。没有这一轮 404；存下的消息读不出来 422。"""
        from ..debug_view import debug_round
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
        from ..collab import list_managed_threads
        selected = selected_package(package)
        package_db_path(selected)
        return list_managed_threads(str(selected), status, q)

    @app.get("/agent/manage/threads/{thread_id}", response_model=None, responses={200: {"model": ManagedThread}})
    def get_managed_agent_thread(thread_id: str, package: str | None = None) -> dict[str, Any]:
        """读一条对话（什么状态都行，时间线上点对话名也开这里）：全部轮次，已删除的 `deleted: true`；全部交接单。没有这条对话 404。"""
        from ..handoff_store import list_handoffs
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
        from ..collab import WrongThreadStatus, move_thread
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
    @skips_history_point  # 「协作对话管理」（单 35）：归档、撤回删除只动协作库
    def archive_agent_thread(thread_id: str, package: str | None = None) -> dict[str, Any] | JSONResponse:
        """归档：显示中 → 已归档（不在协作栏列表里，内容一样不少；接着说就自动回到显示中）。不是显示中的 409 `wrong_status`。"""
        return moved_thread(selected_package(package), thread_id, "archive")

    @app.post(
        "/agent/manage/threads/{thread_id}/unarchive", response_model=None,
        responses={200: {"model": ManagedThreadSummary}, 409: {"model": ThreadStatusRefusal}},
    )
    @skips_history_point  # 「协作对话管理」（单 35）：归档、撤回删除只动协作库
    def unarchive_agent_thread(thread_id: str, package: str | None = None) -> dict[str, Any] | JSONResponse:
        """取消归档：已归档 → 显示中（不自动钉成开着的那一条）。不是已归档的 409。"""
        return moved_thread(selected_package(package), thread_id, "unarchive")

    @app.post(
        "/agent/manage/threads/{thread_id}/restore", response_model=None,
        responses={200: {"model": ManagedThreadSummary}, 409: {"model": ThreadStatusRefusal}},
    )
    @skips_history_point  # 「协作对话管理」（单 35）：归档、撤回删除只动协作库
    def restore_agent_thread(thread_id: str, package: str | None = None) -> dict[str, Any] | JSONResponse:
        """撤回删除整条：已删除 → 显示中（不自动钉）；单删过的那几轮照旧是已删除。不是已删除的 409。"""
        return moved_thread(selected_package(package), thread_id, "restore")

    @app.post(
        "/agent/manage/threads/{thread_id}/rounds/{round_id}/restore", response_model=None,
        responses={200: {"model": ManagedThreadSummary}, 409: {"model": ThreadStatusRefusal}},
    )
    @skips_history_point  # 「协作对话管理」（单 35）：归档、撤回删除只动协作库
    def restore_agent_round(thread_id: str, round_id: str, package: str | None = None) -> dict[str, Any] | JSONResponse:
        """撤回删除一轮：回到原来的位置，下一轮又发给模型；这条对话整条删了的话一起回到显示中。回这一条对话。没有这一轮 404；这一轮没删 409。"""
        from ..collab import WrongThreadStatus, restore_round
        selected = selected_package(package)
        try:
            return restore_round(str(selected), thread_id, round_id)
        except CollaborationNotFound as exc:
            raise HTTPException(status_code=404, detail=str(exc)) from exc
        except WrongThreadStatus as exc:
            return JSONResponse(status_code=409, content={"error": "wrong_status", "detail": str(exc)})
