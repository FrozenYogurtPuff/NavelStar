"""Pydantic-AI agent loop and its request-scoped read tools."""
from __future__ import annotations

import asyncio
import functools
import json
import logging
import math
import re
import sqlite3
import threading
import time
from collections.abc import Callable, Mapping, Sequence
from dataclasses import dataclass, field, replace
from types import SimpleNamespace
from typing import TYPE_CHECKING, Annotated, Any, TypeVar, cast
from uuid import uuid4

from pydantic import BaseModel, Field
from starlette.responses import StreamingResponse

if TYPE_CHECKING:
    from pydantic_ai import RunContext

from . import adopt as adopt_module
from . import auto_retry, thread_title
from . import compaction as compaction_module
from .adopt import STATUS_WORDS as ADOPT_STATUS_WORDS
from .agent_tools import (
    NO_CHAPTERS_MESSAGE,
    NO_STORY_LINES,
    TEXT_PROPOSAL_HEAD_LENGTH,
    PlanLandings,
    SeenParagraphs,
    VersionView,
    _new_ulid,
    _not_found,
    _now,
    card_category_template,
    card_named_values,
    check_draft,
    family_text_views,
    list_card_categories,
    list_story_lines,
    note_title,
    pending_add,
    pending_add_message,
    pending_read_message,
    propose_beat_add,
    propose_beat_fields,
    propose_beat_merge,
    propose_beat_move,
    propose_beat_range,
    propose_beat_remove,
    propose_beat_split,
    propose_card_aliases,
    propose_card_category,
    propose_card_existence,
    propose_card_field_values,
    propose_card_remove,
    propose_card_rename,
    propose_card_type,
    propose_chapter_add,
    propose_chapter_merge,
    propose_chapter_move,
    propose_chapter_remove,
    propose_chapter_rename,
    propose_chapter_split,
    propose_description_change,
    propose_material_add,
    propose_material_edit,
    propose_material_move,
    propose_material_remove,
    propose_note_add,
    propose_note_edit,
    propose_note_folder_add,
    propose_note_folder_move,
    propose_note_folder_remove,
    propose_note_folder_rename,
    propose_note_move,
    propose_note_remove,
    propose_outline,
    propose_plan_node_add,
    propose_plan_node_indent,
    propose_plan_node_move,
    propose_plan_node_outdent,
    propose_plan_node_relocate,
    propose_plan_node_remove,
    propose_plan_node_set_fields,
    propose_plan_node_set_time,
    propose_plan_node_set_title,
    propose_relation_add,
    propose_relation_directed,
    propose_relation_ends,
    propose_relation_remove,
    propose_relation_value,
    propose_story_line,
    propose_text_change,
    propose_text_ref_add,
    propose_text_ref_remove,
    propose_text_ref_update,
    propose_time_folder_add,
    propose_time_folder_dissolve,
    propose_volume,
    propose_work_title,
    propose_writing_rule,
    propose_writing_rule_edit,
    propose_writing_rule_remove,
    propose_writing_rule_set_enabled,
    propose_writing_rule_set_scope,
    read_aliases_terms,
    read_card_versions,
    read_chapter,
    read_context_list,
    read_material,
    read_note,
    read_plan_node,
    read_setting_card,
    read_timeline,
    read_writing_rules,
    resolve_at_alias,
    resolve_card_existence_payload,
    search_text,
    thread_item_lock_message,
    version_text_changes,
)
from .card_categories import templated_on_create
from .change_set import (
    AUTO_REJECT_NOTE_PATTERN,
    REJECT_VERSIONS_NOTE,
    REROLL_REJECT_NOTE,
    InvalidDerivedFromItem,
    InvalidTarget,
    append_item,
    count_thread_items,
    derived_from_item,
    family_items,
    get_item_in_thread,
    list_pending_items_elsewhere,
    list_thread_items,
    validate_derived_from_item,
    version_label,
    version_of_item,
    versions_of,
)
from .collab import (
    APPROVED_HANDOFF_STEP,
    CACHE_HIT_FIELDS,
    append_round_tool_call,
    begin_round_on_thread,
    clear_round_running,
    first_request_size,
    list_thread_summaries,
    load_history_layout,
    mark_round_running,
    model_replies,
    read_ai_mode,
    responded_models,
    responded_view,
    round_ai_adopted,
    round_mode,
    round_token_usage,
    round_user_messages,
    run_running,
    running_rounds,
    save_round,
    thread_has_tool_call,
    thread_opening,
)
from .context_length import RequestSize, calibration, estimate_messages, estimate_request
from .handoff_store import back_to_pending, list_handoffs
from .history_pointers import slim_marks
from .index_reading import (
    CHAPTER_INDEX_LIMIT,
    NO_SUMMARY,
    book_map_view,
    chapter_index,
    open_threads_view,
    summary_reader,
)
from .locks import LockState, lock_line
from .persona import PersonaRound, persona_round
from .request_record import NOT_SENT, recording_model
from .rule_scopes import (
    RULE_SCOPES,
    RuleScopeError,
    attached_rules,
    attached_rules_text,
    normalize_scope,
)
from .run_errors import (
    CONTEXT_TOO_LONG,
    EMPTY_REPLY,
    RUN_ERROR_SENTENCES,
    STEP_LIMIT_REQUESTS,
    THREAD_CAUSE_SHARE,
    THREAD_TOO_LONG,
    run_error_code,
)
from .settings import (
    OPENING_LEAD,
    REASONING_EFFORTS,
    chat_selection,
    live_stream_sink,
    reasoning_effort,
    sent_efforts,
)
from .settings import configured_model as _configured_model
from .skills import forced_skills, forced_skills_section, read_skill, skills_prompt_section
from .storage import CHAPTER_STATUS_LABEL, load_work
from .story_position import StoryClock, focus_chapter
from .style_examples import KINDS as STYLE_KINDS
from .style_examples import find_style_examples
from .text_metrics import manuscript_character_count
from .writer import ACTIONS as WRITE_ACTIONS
from .writer import REFS_LIMIT as PROSE_REFS_LIMIT
from .writer import Handoff, WriterTally, pending_text

# 一轮读太多先提醒（作者 10-21 转来的使用意见第 5 条：「它连读了 10 章正文、13 张卡、4 个节点（34 次工具调用，446 秒），最后 `RUN_ERROR: Streamed
# response ended without content or tool calls`，一个字没出……建议：每轮给模型一个读取预算的提示」）。这一轮读工具交回给模型的字数（结果的 JSON，
# 按字符数）加起来，到了 `READ_BUDGET_CHARS` 起，每一次读工具的返回末尾都加一格 `read_budget_note`（`read_budget_note()` 那一句）。不拦读，只提醒；
# 门槛以前一个字不加。按字算，不按调用次数：一次读一张卡和一次读一整章差几十倍。
#
# 5 万字的依据：作者四本真书章节正文的中位数 2.4k–6k 字（90 分位 2.8k–9.5k，只读真书、`immutable=1` 量的），一章读回来连 JSON 外壳多一成，
# 5 万字 ≈ 8–20 章——审一段、改一处要先读完的，远到不了这么多；作者那一轮（10 章、13 张卡、4 个节点）大约 7 万字，提醒落在它空回之前。
# 一轮开场固定带的另有约 5 万字（35 个工具的说明和参数 ~4.5 万、总说明 ~3 千，多半是英文 schema），中文按常见分词 0.7–1.3 token / 字算，
# 读到 5 万字时一轮已经接近 128k token 那一档模型的一半到大半。
READ_BUDGET_CHARS = 50_000
READ_BUDGET_KEY = "read_budget_note"
# 算进预算的读工具：登记处里只读的那几个（不记提议、不改书），`offer_directions` 不读东西、不算（测试从登记处对这份名单）。
READ_BUDGET_TOOLS: frozenset[str] = frozenset({
    "search_manuscript", "list_chapters", "list_story_lines", "list_card_categories", "read_timeline", "read_chapter", "read_card",
    "read_plan_node", "read_material", "read_note", "read_context_list", "read_writing_rules", "read_skill", "check_draft",
    "find_style_examples",
    # 读索引（第 1b 步，作者 10-26）。
    "read_chapter_index",
    # 查名字（第 2a 步，作者 10-26）。
    "lookup_name",
    # 全书地图、未回收事项账（第 2b 步，作者 10-26）。
    "read_book_map", "read_open_threads",
    # 同一处的每一版（作者 10-28，单子 order-be-ai-sees-versions）。
    "read_proposal_versions",
    # 按轮号读这条对话前面的原话（单 33 第二步：压缩以后前面只剩摘要，要细节翻回去读）。
    "read_earlier_rounds",
})

# 全局锁定（作者 10-21：「只审不改干脆叫全局锁定（只读模式）吧……全局锁定不会更改现在的锁定条目」；最早是转来的使用意见第 6 条「审稿模式：这一轮
# 只给读工具、不给 `propose_*`」）。整本书一个开关，存在书里（10-26 起是三个模式里的只读锁定那一档，`collab.read_ai_mode`），开着时每一轮都只给锁着也给的工具：登记时带这一格
# （`_register_tools`），`_global_lock_tools` 只放行带着它的——**没带的一律不给**：新加一个工具忘了标，锁着时它不出现，不是悄悄混进去。带它的是
# 不改书、不记提议的那几个：读的那几个（`READ_BUDGET_TOOLS`），加 `offer_directions`（只给作者几个方向选，不写正文、不进清单，是意见）。会改书、
# 记提议的（`propose_*`、`decide_proposals`——它让前端去采纳）都不带。靠工具清单，不只靠开场那一句：模型就算想提议也没有那个工具可调；清单哪天
# 漏了一个，`locks.check_proposal`（`change_set.append_item` 记每一条之前）再挡一道。
GLOBAL_LOCK_OK_KEY = "global_lock_ok"
GLOBAL_LOCK_OK: dict[str, Any] = {GLOBAL_LOCK_OK_KEY: True}
# 全局锁定开着的那一轮，开场那一句（这一轮的那一段里）。
GLOBAL_LOCK_LINE = "只读锁定中：这本书只读，只给意见，不要提议任何修改。"


async def _global_lock_tools(ctx: Any, tool_defs: list[Any]) -> list[Any]:
    """每一步交给模型的工具清单：全局锁定开着（`AgentDeps.global_lock`）时只留登记时带 `GLOBAL_LOCK_OK` 的；关着原样不动。

    `write_prose` 只在作者批准交接单的那一轮、允许修改·连贯和全自动模式的每一轮挂上（`_approval_toolset`；别的轮压根没挂），而且只留在挂上了
    交接单（`AgentDeps.approval`）、还没写的那一步——那一步是本地替对话模型发的（`_handoff_writing_model`），不打服务商。还没挂上（连贯那几轮
    起草之前）、写过了（`_Approval.used`）都拿掉，发给服务商的每一次请求里都没有它。"""
    approval = getattr(ctx.deps, "approval", None)
    if approval is None or approval.used:
        tool_defs = [one for one in tool_defs if one.name != "write_prose"]
    if not getattr(ctx.deps, "global_lock", False):
        return tool_defs
    return [one for one in tool_defs if (one.metadata or {}).get(GLOBAL_LOCK_OK_KEY) is True]


def read_budget_note(chars: int) -> str:
    """那一句。N 是万字、一位小数、四舍五入（52,345 → 5.2，52,500 → 5.3），整数不带「.0」（50,000 → 5）。"""
    tenths = (chars * 10 + 5_000) // 10_000
    wan = str(tenths // 10) if tenths % 10 == 0 else f"{tenths // 10}.{tenths % 10}"
    return f"（本轮已读约 {wan} 万字，内容已经很多。先根据已经读到的给出结论；确实还要再读，先说要读什么、为什么。）"


# 写哪一类内容的工具（作者 10-21 使用意见第 8 条，`rule_scopes` 四档）：调用成功时，这一档里开场只列了开头的守则附上全文
# （`AgentDeps._attach_rules`）。写作守则、笔记、书名不在四档里。拆章并章、卷、章的增删改名、节拍都算大纲（章怎么分、叫什么、节拍怎么排）。
RULE_SCOPE_TOOLS: dict[str, str] = {
    "propose_text_change": "text", "write_prose": "text",
    "propose_outline": "outline", "propose_volume": "outline", "propose_chapter": "outline",
    "propose_chapter_structure": "outline", "propose_beat": "outline", "propose_beat_structure": "outline",
    "propose_story_line": "plan", "propose_plan_node": "plan", "propose_text_ref": "plan", "propose_time_point": "plan",
    "propose_card": "setting", "propose_relation": "setting", "propose_card_category": "setting", "propose_material": "setting",
}
WRITING_RULES_KEY = "writing_rules"


def book_marks(package: str) -> Any:
    """书此刻的文件记号（`organizer._file_marks`：库文件和 `-wal` 的 inode、修改时刻、大小；书里写了任何一笔至少一样会变，还原历史换了文件
    inode 变）。书找不到、读不了是 `None`（`refresh_work` 照重读算）。"""
    from .organizer import _file_marks
    from .storage import PackageError, package_db_path

    try:
        return _file_marks(package_db_path(package))
    except (PackageError, OSError):
        return None


@dataclass
class AgentDeps:
    work: dict[str, Any]
    now_time_id: str | None
    focus: dict[str, Any]
    package: str
    thread_id: str
    round_id: str
    # ~~summary_generator~~：读章时现写摘要（第 1b 步拿掉，摘要归索引层，`index_reading`）。
    tool_calls: list[dict[str, Any]] = field(default_factory=list)
    # ~~can_decide / off_page_why~~：第 6 批收官（order-adopt-b6）后 69 类全部归后端采纳，不再等前端或区分网页/MCP 老路。
    # 开着的还是不是这本书（采纳搬到后端，`adopt.adopt_items` 的 `still_open`）：`dispatch` 照这一轮开跑那一刻的代次给（`package_still_open`）；
    # 直接调工具的测试不给，不查。
    still_open: Callable[[], bool] | None = field(default=None, repr=False)
    # 只读锁定（作者 10-21「全局锁定（只读模式）」；10-26 起是三个模式里的那一档，`mode == "readonly"`）：只给模型锁着也给的那几个工具
    # （`_global_lock_tools`）。
    global_lock: bool = False
    # 这一轮照哪一档放行（单子 order-be-ai-modes，`dispatch` 开跑时定）：readonly / review / continuous / auto（全自动模式那几轮）。continuous、auto
    # 起草了交接单就接着写（`_write_on_draft`）；记进这一轮（`round_mode`）。直接调工具的测试不填，是 review。
    mode: str = "review"
    # 这一轮读工具交回给模型的字数（`_count_read`，`READ_BUDGET_CHARS`）。
    read_chars: int = 0
    # 这一轮 AI 读到的每一章（`agent_tools.SeenParagraphs`，作者 11-03 定 D-1）：read_chapter 记、propose_text_change 比。
    seen: SeenParagraphs = field(default_factory=SeenParagraphs, repr=False)
    # `work` 是照书的哪一刻读的（`book_marks`）：每次调工具前看一眼（`refresh_work`），变了才重读。`dispatch` 照开场那一下给；直接调工具的测试不给。
    work_marks: Any = field(default=None, repr=False)
    # 这一轮开场带全文的那几档守则（`forwardedProps.ruleScopes`，作者在哪一页，`rule_scopes`）；`None` = 前端没说，每一条都带了全文。
    rule_scopes: tuple[str, ...] | None = None
    # 这一轮作者在上下文清单里勾着的守则（`forwardedProps.includedRuleIds`，单子 order-be-unticked-rules，`contracts/context-ticks.json`）；
    # `None` = 前端没说，每一条启用的都当勾着。工具返回里附的、正文模型那一份放的守则都只认它（`rule_is_ticked`）。
    included_rule_ids: frozenset[str] | None = None
    # 守则以外每一条带没带进开场（`forwardedProps.contextIncluded`，条目 id → 布尔）；`None` = 前端没说。`read_context_list` 照它报 `included`。
    context_included: dict[str, bool] | None = None
    # 这一轮已经在工具返回里附过那一段的几档（同一档只附一次），和已经附过全文的那几条守则的 id（一条一轮全文最多一次，CONTROL 10-22）。
    rule_sections_attached: set[str] = field(default_factory=set, repr=False)
    rules_attached: set[str] = field(default_factory=set, repr=False)
    # 交接写正文（`write_prose`，作者 10-26）要的：作者这一轮的原话、这一轮的开场清单原样（交接包里各一块），这一轮的对话模型和选的那一个
    # （没选正文模型时交接就用它，`writer.choose_writer`），这一轮交接用了多少（`writer.WriterTally`，存进 `collab.round_writer`），进行中那一行
    # （写的时候接着报，`_LiveRound`）。`dispatch` 填；直接调工具的测试不填，`write_prose` 照样能跑（只是不报进行中那一行）。
    user_message: str = ""
    context_text: str = ""
    chat_model: Any = field(default=None, repr=False)
    chat_selection: dict[str, Any] | None = None
    writer: WriterTally = field(default_factory=lambda: WriterTally(), repr=False)
    # 这一轮每一次请求发出去之前按字估的大小（单 33 ②，`_measure_request`，按先后）；存这一轮时第一次那一份进 `round_first_request`。
    request_sizes: list[RequestSize] = field(default_factory=list, repr=False)
    # 这一轮重发的历史（`load_history` 那一份）按字估多大：第一次请求里不是历史的那一截 = 整份 − 它（`context_length.thread_length`）。
    history_tokens: int = 0
    # 调试页（单子 order-debug-mode 第 3 节）：这一轮重发的历史按轮怎么切（`collab.HistoryLayout`），和第一次请求真发出去的那一份
    # （`request_record.recording_model` 记下、换过 key；存这一轮时进 `round_request` 那几张）。`dispatch` 填；直接调工具的测试不填。
    history_layout: Any = field(default=None, repr=False)
    request_record: dict[str, Any] | None = field(default=None, repr=False)
    # 这一轮那一段 instructions（`round_text`）是哪几块拼的（`[(名字, 字)]`，按先后，空的不在），同上记进 `round_request`。
    round_parts: list[tuple[str, str]] = field(default_factory=list, repr=False)
    live: Any = field(default=None, repr=False)
    # 作者这一轮批准的那一张交接单（`_approve` 核过了的，`_Approval`）；平常的一轮是 `None`。`write_prose` 只认它。
    approval: Any = field(default=None, repr=False)
    # 这一轮收尾那一下（`close`）之后才落定的工具调用怎么记（`record_late`），见 `close` 上那一段。
    _lock: threading.Lock = field(default_factory=threading.Lock, repr=False)
    _closed: bool = field(default=False, repr=False)
    _late: Callable[[dict[str, Any]], None] | None = field(default=None, repr=False)
    _late_pending: list[dict[str, Any]] = field(default_factory=list, repr=False)
    # 这一轮还在线程里写书的那几笔（`hold`）和等它们写完才做的事（`after_writes`）。只在事件循环那一个线程上碰。
    _holds: set[asyncio.Future[Any]] = field(default_factory=set, repr=False)
    _after_holds: list[Callable[[], None]] = field(default_factory=list, repr=False)

    def hold(self, future: asyncio.Future[Any]) -> None:
        """这一轮有一笔在线程里写书（`decide_proposals`，单子 order-be-auto-stop 第二条；`write_prose` 写好的正文记进清单那一笔，`_record_written`，
        EXP-BATCH2 单 7 · L2）：它没写完，这一轮不算收完（`after_writes`）。

        作者点了停止回复，这一次工具调用跟着取消，线程取消不了，那一笔照样写完、补记进这一轮；这一轮在 `collab.running_rounds` 里一直挂到那一笔
        写完：`GET …/runs/{run_id}/settled`、下一轮开跑前那一下（`_settle_previous_rounds`）、删这一轮都等得到它。"""
        self._holds.add(future)
        future.add_done_callback(self._release)

    def _release(self, future: asyncio.Future[Any]) -> None:
        self._holds.discard(future)
        if not self._holds:
            waiting, self._after_holds = self._after_holds, []
            for then in waiting:
                then()

    def after_writes(self, then: Callable[[], None]) -> None:
        """这一轮在线程里写书的那几笔都写完了再做 `then`（没有在写的当场做）。"""
        if self._holds:
            self._after_holds.append(then)
        else:
            then()

    def refresh_work(self) -> None:
        """书在这一轮里改过（作者接着写、AI 采纳了……）：`work` 换成现在的（作者 11-03 定 D-1）。~~一轮开始读一份、只在 AI 采纳后刷新~~：作者在 AI 回答
        的那几十秒里接着写同一章，读工具交回的还是旧稿，记提议却对着新书核。看文件记号（`book_marks`）变没变，变了才重读整本。会碰盘：在线程里调。"""
        from .storage import PackageError

        marks = book_marks(self.package)
        if marks is not None and marks == self.work_marks:
            return
        try:
            self.work = load_work(self.package)
        except (PackageError, OSError, sqlite3.Error) as exc:
            # 读不了（书被切走、挪走……）就照旧用手上那一份，同改这一处之前；下一次调工具再试。工具自己碰书时照常报错。
            _ARGS_LOG.warning("refresh work skipped: thread=%s reason=%s", self.thread_id, type(exc).__name__)
            return
        self.work_marks = marks

    def call(self, name: str, arguments: dict[str, Any], result: dict[str, Any]) -> dict[str, Any]:
        if name in READ_BUDGET_TOOLS:
            self._count_read(result)
        if name in RULE_SCOPE_TOOLS and "error" not in result:
            self._attach_rules(RULE_SCOPE_TOOLS[name], result)
        entry = {"name": name, "arguments": arguments, "result": result}
        with self._lock:
            if not self._closed:
                self.tool_calls.append(entry)
                return result
            late = self._late
            if late is None:
                self._late_pending.append(entry)
                return result
        late(entry)
        return result

    def _attach_rules(self, scope: str, result: dict[str, Any]) -> None:
        """写 `scope` 那一类内容的工具成功了：开场里只列了开头的那几条守则，全文附进返回（`writing_rules` 那一格）；作者这一轮在上下文里取消勾选的
        不附（`included_rule_ids`，单子 order-be-unticked-rules）。同一轮同一档只附一次，
        没有要附的什么都不加（没有范围守则的书，返回一个字不变）。一条守则一轮里全文最多一次：前面别的档那一段已经附过全文的，这一段只列
        开头、标「前面已附」（CONTROL 10-22）。并行的几个写入工具在不同线程里，同一把锁。"""
        rules = attached_rules(self.work.get("writingRules") or [], scope, self.rule_scopes, self.included_rule_ids)
        if not rules:
            return
        with self._lock:
            if scope in self.rule_sections_attached:
                return
            self.rule_sections_attached.add(scope)
            given = {str(rule["id"]) for rule in rules if str(rule["id"]) in self.rules_attached}
            self.rules_attached.update(str(rule["id"]) for rule in rules)
        result[WRITING_RULES_KEY] = attached_rules_text(scope, rules, given)

    def _count_read(self, result: dict[str, Any]) -> None:
        """这一次读工具交回去的字数记进这一轮；记完到了门槛，返回末尾加那一句（`READ_BUDGET_CHARS`）。并行的几个读工具在不同线程里，同一把锁。"""
        size = len(json.dumps(result, ensure_ascii=False, default=str))
        with self._lock:
            self.read_chars += size
            total = self.read_chars
        if total >= READ_BUDGET_CHARS:
            result[READ_BUDGET_KEY] = read_budget_note(total)

    def close(self) -> list[dict[str, Any]]:
        """这一轮收尾、要存了：交出到这一刻为止记下的工具调用（作者 2026-10-15 停止回复）。

        作者点停止时，可能正有一条提议在线程里写清单：同步工具跑在线程池里，取消打不断它，它照样把那一条**整条**写完（`append_item`
        是一个事务）——可它落定、记进 `tool_calls` 的那一下晚于这一轮存下去。之后才到的交给 `record_late` 补记进这一轮（存这一轮之前
        到的先攒着），这一轮的记录里就有它：清单上有、这一轮里没有，下一轮 AI 不知道这条是自己提的。
        """
        with self._lock:
            self._closed = True
            return list(self.tool_calls)

    def record_late(self, recorder: Callable[[dict[str, Any]], None]) -> None:
        """这一轮存下去了：攒着的、以后再到的工具调用都交给 `recorder` 补记（见 `close`）。"""
        with self._lock:
            self._late = recorder
            pending, self._late_pending = self._late_pending, []
        for entry in pending:
            recorder(entry)


def _no_chapters(ctx: RunContext[AgentDeps], shape: str, *chapter_ids: str | None) -> dict[str, Any] | None:
    """书里一章都没有时，要一章做目标的工具回什么；有章就是 ``None``，照常往下走。

    空书上协作钉在整本书上（2026-10-01），模型手里没有一个章 id。~~照常往下走~~：各工具各说各的「找不到章节「x」」，
    模型读成自己 id 写错了，回头再猜一个。这里统一说一句人话（``NO_CHAPTERS_MESSAGE``），形状照各自的老样子——
    读的那几个回 ``found: False``，提议的那几个回 ``error: invalid_target``，``check_draft`` 回 ``reason``——界面那一侧
    （步骤说明、提议摘要）不必为它另认一种形状。提议过的「新添一章」还没采纳时书里照样没有章：那一章还不在作品里，
    读不到也改不了，和平时提了还没采纳的东西一样。
    """
    if ctx.deps.work.get("chapters"):
        return None
    # 给的章 id 正是清单里还没采纳的那一条「新添一章」：说它在清单第几条、先请作者采纳（`agent_tools.pending_add_message`），比「书里
    # 还没有章」有用——模型手里明明有一个 id，那一句只会让它以为自己写错了（作者 10-05：提议里引用还没采纳的新卷 / 新章）。
    # 读的那两个（`read_chapter`、`check_draft`）同理，用读版本那一句（`pending_read_message`）；读的认准确的章名。
    pending = next((item for item in (pending_add(ctx.deps.package, "chapter", chapter_id, by_title=shape == "read")
                                      for chapter_id in chapter_ids) if item is not None), None)
    if pending is not None:
        if shape == "propose":
            return {"error": "invalid_target", "message": pending_add_message(pending, "chapter")}
        if shape == "check":
            return {"found": False, "reason": pending_read_message(pending, "chapter", "没法按它检查草稿")}
        return {"found": False, "message": pending_read_message(pending, "chapter")}
    if shape == "read":
        return {"found": False, "message": NO_CHAPTERS_MESSAGE}
    if shape == "check":
        return {"found": False, "reason": NO_CHAPTERS_MESSAGE}
    return {"error": "invalid_target", "message": NO_CHAPTERS_MESSAGE}


# 参数说明：模型看到的 JSON schema 里每一格都带一句「这一格是干什么的」。写给模型，不写给程序员。
# 下面几种在很多工具里意思完全一样，写一次；意思有出入的就地写。
Rationale = Annotated[str, Field(description="给作者看的一句话：为什么这样提。")]
# 记成提议的 propose_* 都带这一格（作者 10-28「用户说，版本2的xx点和上一版的yy融合一下，AI应该能知道不同版本的内容，取长补短」；单子
# order-be-ai-sees-versions）：照 `_versionable` 设上 `change_set.version_of_item`，记下的那一条成为那一家的下一版，同作者点「继续抽卡」。
VersionOf = Annotated[str | None, Field(description=(
    "同一处的新版本才填（见系统提示）。"
))]


# 工具参数校验失败（缺必填、类型不对）时，pydantic-ai 回模型一条 retry-prompt 让它重来；一个工具连着失败超过这个数，整轮就断：
# 抛「Tool … exceeded max retries count of N」，事件流 `on_error` 记一行 `agent run failed`（`log_run_failure`）、浏览器收到
# RUN_ERROR，断掉之前跑出来的消息和已经记进清单的提议照样存下（dispatch 里 `scoped_body` 那段）。
# 计数是**按步**的（pydantic-ai 2.34 `ToolManager.for_run_step`）：模型一次回复里同一个工具失败几次都只算一次，这一步只有成功就清零；
# 每一步开头的计数到了 N 时这一步再失败才断——所以 N=3 是连着三次回复都错还能改，第四次还错才断。并行发几个同名工具不会一下用光。
# ~~pydantic-ai 默认 1~~：第二次回复还错就断。10-09 那两轮，模型并行发了五六个 propose_story_line、几个同时缺参数（C1 1.1），第二次
# 回复又有几个没改对，整轮断掉，看着像并发（C3 派单第 3 条，CONTROL 定「双保险」放到 3）。读工具、写错名字的工具一起放：断的时候
# 一样是整轮回答没了，读不带副作用，按步计数下模型卡在错参数上最多多花两次请求。
TOOL_RETRIES = 3


# `search_manuscript` 的 `mode` 认哪几档：第 2f 步起只有 keyword（~~semantic~~ 按意思找删了，作者 10-26）。
SEARCH_MODES = ("keyword",)


def _choices(description: str, choices: list[str]) -> Any:
    """A parameter whose legal values show in the schema but are checked by the tool itself.

    Not `Literal`: a pydantic validation failure goes through pydantic-ai's tool retry, which
    spends a reply on a bare "Input should be ..." and, at one more than `TOOL_RETRIES` such
    replies in a row, ends the whole answer — without ever reaching the tool that lists every
    legal value and records the call.
    """
    return Field(description=description, json_schema_extra={"enum": cast(Any, choices)})


# 模型把工具参数里的换行多转义了一层（作者 10-12：朋友那本书一章里 30 处字面的「\n」）：Gemini 2.5 Flash 走 Google 的 OpenAI 兼容口，
# propose_text_change 的 new_text 在 JSON 里写成 `\\n`，解出来是反斜杠 + n，原样进了提议、采纳后进了书。根子在模型 / 中转，这里在工具
# 入口认出来、还原成真的字。只认毫不含糊的那一种：这一个参数里一个真换行（\n、\r）都没有，又至少有一处字面的 \n 或 \r\n。
# 有真换行又有字面 \n 的不动——说不准哪个是模型的本意。
# 还原是「一层 JSON 转义」的逆：从左往右扫，只认 \r\n、\n（换行）、\t、\"、\\ 五样，别的反斜杠序列原样留着。`\\n`（两个反斜杠 + n）
# 先吃掉 `\\` 成一个反斜杠、n 照旧是字母：多出来的那一层里它是正文本来就有的「反斜杠 + n」（路径、代码），不是换行；
# 判定也按同样的扫法，参数里只有 `\\n` 没有单个的 \n 不算多转义。
# 只管装成段文字的参数（正文、章纲、参考资料正文、守则、计划节点 / 卡片 / 时间点的说明、字段值，外加 exact_text、range_text、
# split_at_text 这几段要在正文里找的原文）；标题、名字、一句话的理由、id、枚举不管。各工具在建好 `args` 之后调它：`tool_call`
# 表里那一份（`AgentDeps.call` 记下的 args）和 messages_json 里的 ToolCallPart 一样，照旧是模型的原话；记进清单、采纳进书的是还原过的。
_ESCAPED = re.compile(r'\\(r\\n|n|t|"|\\)')
_UNESCAPED = {"r\\n": "\n", "n": "\n", "t": "\t", '"': '"', "\\": "\\"}
# 同 `_USAGE_LOG`：挂在 `uvicorn.error` 上，开发那台和便携包两边都落得下；只记数，不记参数内容。
_ARGS_LOG = logging.getLogger("uvicorn.error")
_Arg = TypeVar("_Arg")


def _unescaped(tool: str, field: str, value: _Arg) -> _Arg:
    """这一个参数多转义了一层就还原成真的字，否则原样还回去（不是字符串的、空的都原样）。"""
    if not isinstance(value, str) or "\n" in value or "\r" in value:
        return value
    escapes = [match.group(1) for match in _ESCAPED.finditer(value)]
    if not any(escape in ("n", "r\\n") for escape in escapes):
        return value
    _ARGS_LOG.info("agent args unescaped: tool=%s field=%s count=%d", tool, field, len(escapes))
    return cast(_Arg, _ESCAPED.sub(lambda match: _UNESCAPED[match.group(1)], value))


def _unescaped_fields(tool: str, fields: _Arg) -> _Arg:
    """字段值（字段名 → 值）：字符串值一格一格过 `_unescaped`；多选的那种是选项文字的列表，一行的，不管。日志里不记字段名（作者起的）。"""
    if not isinstance(fields, dict):
        return fields
    return cast(_Arg, {name: _unescaped(tool, "fields", value) for name, value in fields.items()})


# 系统提示的第一段：这个助手是什么、作品怎么搭起来的、常见的几种做法。写给模型看，由大到小讲清
# 每个概念「常见长什么样、怎么用」，不抄工具说明（作者 2026-09-24：「缺少层次感和大局观」）。
# 笔记那一行 G 单（10-15）没加 propose_note：~~「要记一条、改一条或整理文件夹用 propose_note」~~ 会让这一段超过 1500 字的上限
# （`test_system_prompt_overview.py`）；那一句不说 AI 改不了笔记，怎么改写在 propose_note 和 read_note 的工具说明里。
SYSTEM_OVERVIEW = """你是 NavelStar 的写作协作助手，帮作者写长篇小说：读作品、找内容、出主意，把改动提成一条条提议记进变更清单，作者逐条采纳后才落进作品。

作品从大到小这样组织：
- 卷：把章分成几大段，每卷有卷纲，写这一卷要讲什么；书也可以不分卷。
- 章：正文的基本单位，一个换行就是一段。章纲是作者写的「这一章要写什么」，动笔前先看。
- 节拍：一章里的节奏段落，每个节拍标出一段连续的正文，标题说这一段起什么作用，如铺垫、冲突、转折。
计划和正文分开放：
- 故事线：贯穿全书的一条情节线，如主线、一条感情线、一桩旧案。
- 计划节点：挂在故事线上的情节安排，可以一层层往下细分，也可以挂到时间点上；写进正文的会标出写在哪几章，没写进的只是计划，不当成已经发生的事。
故事里的时间：
- 时间轴：故事内部的先后顺序，由时间点组成，可以分组；章、计划节点、设定卡的变化都挂在时间点上。
- 此刻：作者正在写的那个时间点。此刻之后的事还没发生，不许当成既成事实来写。
设定和参考：
- 设定卡：概念卡（人物、地点、物件、势力……）和关系卡（两张概念卡之间的关系，线上写着值，如怀疑）；卡上可标一个分类（可带正文模板）。设定卡随故事时间变化：某一刻的描述、出场和退场的时刻都可能不同，所以读卡、改卡都要写明是哪一刻。
- 参考资料：不随故事时间变化的写作参考，如风俗、职官制度、地图说明，每份写明什么时候该拿出来用。
- 写作守则：作者给全书定的规矩，如人称、用词、禁忌。它是一项常驻技能：作者这一轮勾着的那几条带在开场清单的【写作守则】那一段里，每一条都要照做。
- 笔记：作者的草稿本，正文第一行是标题，可分文件夹；不是设定也不是正文，要找时用 read_note。

常见的几种做法：
- 通读或拆书：先 list_chapters 列目录（全书的卷和卷纲在回包的 volumes 里），再按需 read_chapter；要补章纲就读完一章、用 propose_outline 提这一章的章纲；大范围的事不要只看一章就下结论。
- 搭计划：先 list_story_lines 看有哪些故事线；一条都没有就先用 propose_story_line 提一条，再用 propose_plan_node 往线上挂计划节点，需要时挂到时间点上。
- 审稿、续写要读前文：先用 read_chapter_index 看摘要和关键事件定位，再按段号用 read_chapter 读原文。
- 续写或改一段：read_chapter 读要改之处的前后几段，按此刻查会出场的人和物，对照写作守则；超过 800 字的新正文先用 draft_handoff 写交接单和交接笔记，作者批准后交给正文模型写，改一句、删几段用 propose_text_change。
- 分卷：用 propose_volume 建卷（也能改名、排序），再用 propose_chapter 的 move 带 volume_id 把章移进去。
- 给一章划节拍：先 read_chapter 读完整章，再从第一段开始按正文先后逐个用 propose_beat 提。相邻两个节拍首尾相接，中间不留没有归属的段落；第一个节拍从这一章第一段开始，最后一个到这一章最后一段结束。每个节拍的 range_text 从它第一段的段首抄到最后一段的段尾。章里已经有节拍时，按 read_chapter 回包里的 beat_coverage 只给还空着的段落补节拍，或用 set_range 调已有节拍的范围；提完看返回里的提醒，还有空着的就接着补。"""

_agent: Any | None = None


def _get_agent() -> Any:
    global _agent
    if _agent is None:
        from pydantic_ai import Agent, RunContext
        from pydantic_ai.capabilities import Hooks, PrepareTools
        globals()["RunContext"] = RunContext
        # 只设工具那一类（`TOOL_RETRIES`）；输出校验那一类照旧（这里输出是纯文字，没有校验器）。
        # 全局锁定开着时的工具清单在这里筛（`_global_lock_tools`，每一步交给模型之前），登记那一处一个不少。
        _agent = Agent(defer_model_check=True, deps_type=AgentDeps, retries={"tools": TOOL_RETRIES},
                       capabilities=[PrepareTools(_global_lock_tools), Hooks(before_tool_execute=_before_tool, before_model_request=_measure_request)], system_prompt=(SYSTEM_OVERVIEW, (
            "你可以使用 propose 工具把改动记进变更清单；"
            "清单里的东西要作者逐条采纳才会落进作品，不许声称已经修改作品（如‘我已经改好了’）。"
            "调用完 propose_* 后，必须给作者一两句可决定是否采纳的说明：说清本轮做了什么、为什么这样提、有没有不确定；不是复述工具参数。"
            "不许拿 propose_* 试参数——参数不确定先看工具说明或报错里列出的合法值。"
            # 工具说明瘦身（作者 11-14「工具说明可以瘦身，但是要保证依然可用」，单子 order-tool-slim）：这三条原来在每个 propose_* 的参数说明里各写一遍。
            "propose_* 共用的几格：rationale 是给作者看的一句话，说为什么这样提，作者看它决定采不采纳；version_of 默认不填（留空 / null），"
            "网页端作者显式点「继续抽卡」时后台会自动挂接版本，普通下文续聊里要求修改、完善或迭代改进一律不要填 version_of，直接作为本轮独立提议；"
            "只在作者在对话里明确说「和上一版并列对比 / 重新抽一版 / 把几版融合为并列新版本」时才填其中一版的提议 id，让新的一条成为同一处的并列新版本"
            "（须为同一种改动、改同一处，正文须为同一章同一处）；参数说明写着「X 用：」的那一格只在那几种 action 里填，别的 action 不填。"
            "改已有章节 / 卷的章纲、卷纲用 propose_outline；propose_chapter 的 outline 只在新增章节时用。"
            # 调整大纲那一句（作者 10-07）原在总说明「常见的几种做法」里；10-26 第 1b 步那里加了「审稿、续写读前文先看章索引」一条，总说明
            # 要守 1500 字（`test_system_prompt_overview`），这一句原样挪到这里，字一个没改。
            "调整大纲：propose_plan_node 的 indent、outdent、relocate 缩进、提级、换上级或换线，set_title、set_time 改标题、时间，edit_body 改正文；节点对上正文用 propose_text_ref。"
            "需要事实时使用工具，严格依据工具返回，不猜测不存在的内容。search_manuscript：按关键词找正文（空格隔开几个词表示同一段里都要有），回包 mode 照实说走的是全文索引还是逐段比字面；read_card：按 id、时刻和 include 组合读取卡片；list_card_categories：新建设定卡、换分类、填字段值之前先看现在有哪些分类、各自的描述、正文模板和字段，沿用已有的分类名，不另造近义的，字段名和选项文字照抄；read_writing_rules：作者这一轮在上下文里勾着的那几条带在开场清单里，要核对全书启用了哪几条、看停用了哪几条时再读（rules 是启用的，和 read_skill 读「写作守则」是同一份，每条的 included 是作者这一轮在上下文里勾没勾，没勾的这一轮不用照做；disabled 是作者停用的，不用照做），守则与作者这一轮的话冲突时以作者为准并说明；check_draft：作者手动要求检查草稿时使用；此刻之后的出场会标 after_now，不许当成已经发生的事；find_style_examples：按人物（名字或任一种叫法）找他以前怎么说话、按场面关键词找作者写过的同类场面，当样子参照、别照抄。"
            "要知道有哪些章节，先调用 list_chapters；大范围请求也先列目录；search_manuscript 只做内容检索；任一工具返回 truncated=true 时，必须按返回提示继续翻页、提高 limit 或缩小范围，不能把当前页当成全书。"
            # 历史指针（第 3 步，作者 10-26）：前几轮长的读取结果重发时换成了指针（`history_pointers.py`，回包里那一句是 `POINTER_NOTE`）。
            "前几轮读过的长内容，历史里只留了位置（回包带 pointer 那一格）：要用原文就照位置重读——read_chapter 填里面的 paragraph_start / paragraph_end，搜索、查名字、找样子按 read_from / read_to 读——别凭记忆引用原文。"
            # 瘦身（单 33 第一步 ①）换上的两种缩写也说一句（第一步返修 b，EXP-BATCH20）；照抄进参数的由 `_before_tool` 拦下、让模型重写。
            "历史里你以前调用工具的参数写着「N 字，已省」、处理完的提议回包写着「已处理的提议｜……」，是程序省略的标记，不是当时的内容：要用原文先用 read_proposal_versions 读，别把标记抄进参数。"
            "动笔前先读要改之处的前后几段；按‘此刻’查一遍会出场的人和物；"
            "id 只写在工具参数里，对作者一律说名字；回答中说‘计划节点『沈砚入巡夜司』’，不要说‘n3’。"
            "看这一章对应的计划节点；理由写一句话。涉及事实、范围不明或上下文不足时必须调工具，"
            "但开场清单已经给出充分证据时可以不重复调用。"
            "动笔前看这一章相关的计划节点；写完在回答里说清这一处埋了什么 / 回收了什么；要记账就用 propose_plan_node 落到计划节点上。"
            "起草交接单或改写正文前，先核清连续性细节（时间点、物件在哪、数字账目、人物此刻的状态与能力边界），写进交接笔记的 details 和 avoid 里，避免前后穿帮、前文已经交代过的背景重复解释、同一个表情或动作反复用。"
            "一章通常两三千字；写到接近这一章篇幅时收在让人想看下一章的地方。"
            "不硬查字数，不要因为字数拒绝提议。"
            "开放式或改法见仁见智的请求，先调 offer_directions 给 2–3 个方向，不要直接写全文。"
            "作者选定方向之后（这一轮开场里会写明选的是哪一个），照那个方向写，这时才提进清单。"
            "请求已经足够具体时不要给方向，直接提。"
            "不确定时明确说出不确定，不编造。"
        )))
        _register_tools(_agent)
    return _agent


async def _fresh_book(ctx: Any, /, *, call: Any, tool_def: Any, args: Any) -> Any:
    """每次调工具之前（pydantic-ai 的 `before_tool_execute`，登记在 `_get_agent`）：书改过就把 `deps.work` 换成现在的（`AgentDeps.refresh_work`，在线程里读，
    不在事件循环上读整本书）。读正文的工具（read_chapter、search_manuscript……）都读 `deps.work`，这一下以后读到的就是现在的书（作者 11-03 定 D-1，
    H1 第 (b) 条）。"""
    await asyncio.to_thread(ctx.deps.refresh_work)
    return args


# 模型把历史里瘦身换上的「N 字，已省」照抄进参数时回给它的那一句（单 33 第一步返修 b，作者 11-11「ab都补」；前面加上是哪一格）。
SLIM_MARK_RETRY = "这是历史记录里省略内容的标记，不是内容本身；请写出完整内容。要用以前提过的原文，先用 read_proposal_versions 读出来。"


def _refuse_slim_marks(call: Any) -> None:
    """参数里任何一格字符串整格就是「N 字，已省」（`history_pointers.slim_marks`，嵌在 list / dict 里的也查）→ 不执行、不记提议，抛 `ModelRetry`：
    pydantic-ai 把它变成一条重试提示回给模型（同参数校验没过那一类，占同一份 `TOOL_RETRIES`，那一轮里同一个工具连着照抄超过次数会整轮中断，
    同参数一直给错）。查的是模型发来的原样参数（`call.args_as_dict()`），不是校验后的。读工具也拦：参数整格是记号的读，读到的不会是它想要的。"""
    try:
        raw = call.args_as_dict()
    except (TypeError, ValueError):
        return
    places = slim_marks(raw)
    if places:
        from pydantic_ai import ModelRetry

        raise ModelRetry(f"{'、'.join(places)}：{SLIM_MARK_RETRY}")


async def _before_tool(ctx: Any, /, *, call: Any, tool_def: Any, args: Any) -> Any:
    """所有工具共用的入口（pydantic-ai 的 `before_tool_execute`，登记在 `_get_agent`；作者批准那一轮另挂的 `write_prose` 也走这里）：先查参数里
    有没有照抄的瘦身记号（`_refuse_slim_marks`），再把书换成现在的（`_fresh_book`）。"""
    _refuse_slim_marks(call)
    return await _fresh_book(ctx, call=call, tool_def=tool_def, args=args)


def _register_tools(target: Any) -> None:
    """工具名显式写出来，不吃 pydantic-ai 拿函数名当工具名的默认值。

    这一套名字有三个读者，必须是同一套：`AgentDeps.call` 写进 `tool_call` 表的名字、
    `messages_json` 里 `ToolCallPart.tool_name`（回合卡的有序流从这里取）、以及
    `prd.md` §3 按名字写死的摘要句式表。默认值是函数名 `*_tool`，与前两者一比就差
    一个后缀，界面上每次调用都会掉进「未登记的工具」分支、后半句全空。
    """
    # 全局锁定开着时也给的就是下面这几个（`GLOBAL_LOCK_OK`）：不改书、不记提议。下面那一段 sequential 的（写清单的）都不带。
    target.tool(offer_directions_tool, name="offer_directions", metadata=GLOBAL_LOCK_OK)
    target.tool(search_manuscript_tool, name="search_manuscript", metadata=GLOBAL_LOCK_OK)
    target.tool(list_chapters_tool, name="list_chapters", metadata=GLOBAL_LOCK_OK)
    target.tool(list_story_lines_tool, name="list_story_lines", metadata=GLOBAL_LOCK_OK)
    target.tool(list_card_categories_tool, name="list_card_categories", metadata=GLOBAL_LOCK_OK)
    target.tool(read_timeline_tool, name="read_timeline", metadata=GLOBAL_LOCK_OK)
    target.tool(read_chapter_tool, name="read_chapter", metadata=GLOBAL_LOCK_OK)
    target.tool(read_chapter_index_tool, name="read_chapter_index", metadata=GLOBAL_LOCK_OK)
    target.tool(lookup_name_tool, name="lookup_name", metadata=GLOBAL_LOCK_OK)
    target.tool(read_book_map_tool, name="read_book_map", metadata=GLOBAL_LOCK_OK)
    target.tool(read_open_threads_tool, name="read_open_threads", metadata=GLOBAL_LOCK_OK)
    target.tool(read_card_tool, name="read_card", metadata=GLOBAL_LOCK_OK)
    target.tool(read_plan_node_tool, name="read_plan_node", metadata=GLOBAL_LOCK_OK)
    target.tool(read_material_tool, name="read_material", metadata=GLOBAL_LOCK_OK)
    target.tool(read_note_tool, name="read_note", metadata=GLOBAL_LOCK_OK)
    # 同一处的每一版（作者 10-28，单子 order-be-ai-sees-versions）：只读，全局锁定时照给。
    target.tool(read_proposal_versions_tool, name="read_proposal_versions", metadata=GLOBAL_LOCK_OK)
    # 按轮号读这条对话前面的原话（单 33 第二步）：只读，全局锁定时照给。
    target.tool(read_earlier_rounds_tool, name="read_earlier_rounds", metadata=GLOBAL_LOCK_OK)
    target.tool(read_context_list_tool, name="read_context_list", metadata=GLOBAL_LOCK_OK)
    target.tool(read_writing_rules_tool, name="read_writing_rules", metadata=GLOBAL_LOCK_OK)
    target.tool(read_skill_tool, name="read_skill", metadata=GLOBAL_LOCK_OK)
    target.tool(check_draft_tool, name="check_draft", metadata=GLOBAL_LOCK_OK)
    target.tool(find_style_examples_tool, name="find_style_examples", metadata=GLOBAL_LOCK_OK)
    # 写清单的 propose_* 各自单独、按回复里的先后跑（作者 09-27：live 队列「为什么不按照输出的顺序显示」）。
    # 清单序号是拿 append_item 写锁的先后，并发执行时就成了抢锁顺序。pydantic-ai 的 sequential 工具是
    # 一道栅栏：前面的跑完它才开始、它跑完后面的才开始；相邻的只读工具照样并行。
    target.tool(propose_text_change_tool, name="propose_text_change", sequential=True)
    # 起草交接单（作者 10-26 再改：交接分两段）：同 propose_*，sequential、不带 `GLOBAL_LOCK_OK`（全局锁定时不给）。它只存交接单、不调正文模型；
    # 真交给正文模型写的 `write_prose` 不在这里——只在作者批准的那一轮挂上（`_approval_toolset`）。
    target.tool(draft_handoff_tool, name="draft_handoff", sequential=True)
    target.tool(propose_plan_node_tool, name="propose_plan_node", sequential=True)
    target.tool(propose_text_ref_tool, name="propose_text_ref", sequential=True)
    target.tool(propose_card_tool, name="propose_card", sequential=True)
    target.tool(propose_writing_rule_tool, name="propose_writing_rule", sequential=True)
    # 改书名（F 单，作者 10-15）：同 propose_*，sequential。
    target.tool(propose_work_title_tool, name="propose_work_title", sequential=True)
    target.tool(propose_material_tool, name="propose_material", sequential=True)
    # 笔记、笔记文件夹（G 单，作者 10-15）：同 propose_material，sequential。
    target.tool(propose_note_tool, name="propose_note", sequential=True)
    target.tool(propose_chapter_tool, name="propose_chapter", sequential=True)
    target.tool(propose_outline_tool, name="propose_outline", sequential=True)
    target.tool(propose_story_line_tool, name="propose_story_line", sequential=True)
    target.tool(propose_card_category_tool, name="propose_card_category", sequential=True)
    target.tool(propose_volume_tool, name="propose_volume", sequential=True)
    target.tool(propose_chapter_structure_tool, name="propose_chapter_structure", sequential=True)
    target.tool(propose_beat_tool, name="propose_beat", sequential=True)
    target.tool(propose_beat_structure_tool, name="propose_beat_structure", sequential=True)
    for tool, name in ((propose_time_point_tool, "propose_time_point"), (propose_relation_tool, "propose_relation")):
        target.tool(tool, name=name, sequential=True)
    # 照作者的话采纳 / 拒绝之前的提议（作者 10-11）：同 propose_*，sequential——排在它后面的工具等它回来（采纳写进作品之后）才跑。
    target.tool(decide_proposals_tool, name="decide_proposals", sequential=True)


def offer_directions_tool(
    ctx: RunContext[AgentDeps],
    directions: Annotated[list[dict[str, str]], Field(description="2–3 个方向，每项 {id, title, note}：id 本轮不重复（如 d1）；title 一行说清方向；note 可空，一两句怎么改。")],
) -> dict[str, Any]:
    """开放式、见仁见智的改写请求：先给 2–3 个简短方向让作者选，不写正文、不记进变更清单；选定后下一轮照那个方向写。作者也可以不选、自己写要求（界面自带这一项），所以方向给 2–3 个就够，不用凑一个「其他」。"""
    args = {"directions": directions}
    if not 2 <= len(directions) <= 3:
        result = {"error": "invalid_directions", "message": "方向数量必须是 2 到 3 个"}
    elif any(not direction.get("id") or not str(direction.get("title", "")).strip() for direction in directions):
        result = {"error": "invalid_directions", "message": "每个方向都必须提供唯一的 id 和非空 title；note 可空。成功示例：{id: 'd1', title: '…', note: '…'}"}
    elif len({direction.get("id") for direction in directions}) != len(directions):
        result = {"error": "invalid_directions", "message": "方向 id 不能重复；请给每个方向不同的 id，例如 d1、d2"}
    else:
        result = {"message": "已提供方向"}
    return ctx.deps.call("offer_directions", args, result)


# ---------------------------------------------------------------------------
# AI 照作者的话采纳 / 拒绝之前的提议（作者 10-11：「ai交互应该可以调用工具放弃或采纳之前的proposal，比如用户如果说，可以，接着这个xx，那就
# 可以接受。如果说你这个都太差了，你改成xxx，那就应该拒绝。」；设计 `docs/ai-decide/design-be-ai-decide.md`，CONTROL 10-11 定）。
#
# - **拒绝**：工具里当场记 `rejected`，同作者点「放弃」那一路（不写理由），只认还待处理的（`change_set.reject_if_pending`）。
# - **采纳**（69 类全部归后端采纳，第 6 批收官 order-adopt-b6）：工具里直接 `adopt.adopt_items(by="ai")`——判、打点、写书、记账一趟做完，不等前端；
#   老库未知 `kind` 立即回普通 `not_adopted`（`adopt.NOT_ON_BACKEND`）。回给模型那一句带上后果；`drifted` 不写（作者 11-03 定 D-1）。
# - 采纳成了把 `deps.work` 换成采纳之后的作品：这一轮后面那几次读、提议对着的是新的。
# - `sequential=True`（同 `propose_*`）：同一次回复里排在它后面的工具，等它回来才跑。
# ---------------------------------------------------------------------------

DECIDE_LIMIT = 10
"""一次最多拍板几条（CONTROL 10-11）：一句话里指几条，10 条够了。"""

DECIDE_STATUS_WORDS: dict[str, str] = ADOPT_STATUS_WORDS
"""一条已经有结论的提议，结论怎么说（同「提议结局」那一段的说法）。同 `adopt.STATUS_WORDS` 一份。"""
# 作者点了停止回复时 `decide_proposals` 还没做完（单子 order-be-auto-stop 第二条）：手上正在写的那一条写完为止，还没轮到的那几条不做。
DECIDE_HALTED_SKIPPED = "这一轮停了，这一条没做"

REMOVED_NOUNS: dict[str, str] = {
    "chapter.remove": "章节", "beat.remove": "节拍", "time.point.remove": "时间点", "plan.node.remove": "计划节点",
    "relation.remove": "关系", "card.remove": "概念卡",
}
"""删的是什么，照卡上的叫法（「章节删除」「节拍删除」……）。删对应正文另说（`_adopted_line`）。"""


ADDED_VERBS: dict[str, str] = {
    "card.add": "新建了设定卡",
    "relation.add": "新建了关系",
    "chapter.add": "新增了章节",
    "volume.add": "新增了卷",
    "story_line.add": "新增了故事线",
    "plan.node.add": "新增了计划节点",
    "time.point.add": "新增了时间点",
    "time.folder.add": "新增了时间分组",
    "material.add": "新增了参考资料",
    "note.add": "新增了笔记",
    "note.folder.add": "新增了笔记文件夹",
}
"""第 2 批新增类回给模型的那一句里说的是新建 / 新增了什么（`beat.add` / `plan.node.ref.add` / `card_category.add` / `writing.rule.add` 另说）。"""


CHANGED_WHAT: dict[str, str] = {
    "plan.node.body": "改了计划节点「{title}」的正文",
    "card.fields": "改了设定卡「{title}」的几格",
    "card.field_values": "改了设定卡「{title}」的字段值",
    "material.edit": "改了参考资料「{title}」",
    "note.edit": "改了笔记「{title}」",
    "beat.fields": "改了节拍「{title}」",
    "chapter.outline": "改了章节「{title}」的章纲",
    "volume.outline": "改了「{title}」的卷纲",
    "plan.node.ref.update": "改了计划节点「{title}」的一处对应正文",
    "plan.node.fields": "改了计划节点「{title}」的几格",
    "writing.rule.edit": "改了{title}",
    "work.title": "把{title}",
}
"""第 3 批整格改字回给模型的那一句里说的是改了什么（照卡上的叫法；改名那几类、在场区间、卡片描述另说，见 `_changed_line`）。"""

RENAMED_NOUNS: dict[str, str] = {
    "chapter.rename": "章节", "volume.rename": "卷", "story_line.rename": "故事线", "note.folder.rename": "笔记文件夹",
}
"""改名那几类：「把章节「旧名」改名为「新名」」。"""


def _adopted_line(
    kind: str,
    title: str,
    impact: dict[str, int],
    *,
    item: Mapping[str, Any] | None = None,
    work: Mapping[str, Any] | None = None,
) -> str:
    """后端采纳成了，回给模型的那一句（第 1 批删除：删了什么、连带删掉什么、能撤回；第 2 批新增：新建 / 新增了什么、能撤回）。
    连带的数是 0 的不说。~~`drifted` 的再说一句「原文已变，照现在的原文写了」~~：作者 11-03 定 D-1 起 AI 不写「原文已变」的（`adopt._writes`）。"""
    from . import adopt_moves, adopt_rest5, adopt_structure

    for module in (adopt_moves, adopt_rest5, adopt_structure):
        # 第 5 批二十一类（order-adopt-b5）+ 第 6 批拆合四类（order-adopt-b6）：那一句在各自模块里。
        line = module.adopted_line(kind, title, item, work)
        if line is not None:
            return line
    if kind == "time.point.remove":
        return _time_removed_line(title, impact)
    if kind == "beat.add":
        chapter_title = ""
        if item is not None and work is not None:
            cid = (item.get("payload") or {}).get("chapterId")
            chapter = next((c for c in work.get("chapters", []) if isinstance(c, Mapping) and c.get("id") == cid), None)
            if chapter is not None:
                chapter_title = str(chapter.get("title") or "")
        what = f"在「{chapter_title}」里新增了节拍「{title}」" if chapter_title else f"新增了节拍「{title}」"
        return f"已采纳：{what}（能撤回）"
    if kind == "plan.node.ref.add":
        return f"已采纳：给计划节点「{title}」加了一处对应正文（能撤回）"
    if kind == "card_category.add":
        return f"已采纳：新建了{title}（能撤回）"
    if kind == "writing.rule.add":
        return f"已采纳：新增了{title}（能撤回）"
    if kind in ("text.replace", "text.insert"):
        return _text_adopted_line(kind, title, item)
    if kind in ADDED_VERBS:
        return f"已采纳：{ADDED_VERBS[kind]}「{title}」（能撤回）"
    changed = _changed_line(kind, title, impact, item, work)
    if changed is not None:
        return changed
    if kind == "plan.node.ref.remove":
        what = f"删掉了计划节点「{title}」的一处对应正文"
    else:
        what = f"删掉了{REMOVED_NOUNS.get(kind, '')}「{title}」"
    tied = {
        "chapter.remove": [(impact.get("beats", 0), "个节拍"), (impact.get("textRefs", 0), "处对应正文")],
        "plan.node.remove": [(impact.get("children", 0), "个下级节点"), (impact.get("textRefs", 0), "处对应正文")],
        "card.remove": [(impact.get("relations", 0), "张关系卡")],
    }.get(kind, [])
    parts = [f"{count} {unit}" for count, unit in tied if count]
    notes = (["连带 " + "、".join(parts)] if parts else []) + (["正文不动"] if kind == "beat.remove" else [])
    line = f"已采纳：{what}（{'；'.join([*notes, '能撤回'])}）"
    return line


def _text_adopted_line(kind: str, title: str, item: Mapping[str, Any] | None) -> str:
    """正文两类采纳成了回给模型的那一句（第 4 批，单子 order-adopt-b4）：哪一章、落在哪（说法同卡上 `paragraphSpanLabel`：「替换第 3 段」「在第 2 段后插入」……；
    抄原文当锚点的老写法说换掉了哪一句，没段号的插入说接在章末）。"""
    from .adopt_text import paragraph_target

    target = (item or {}).get("target") or {}
    span = paragraph_target(target) if isinstance(target, Mapping) else None
    if span is None:
        anchor = str(target.get("anchor") or "") if isinstance(target, Mapping) else ""
        where = "接在章末" if kind == "text.insert" or not anchor else f"换掉了「{anchor[:12]}{'…' if len(anchor) > 12 else ''}」那一处"
    elif span.form == "after":
        where = "插在全章最前" if span.low == 0 else f"在第 {span.low} 段后插入"
    else:
        words = f"第 {span.low} 段" if span.low == span.high else f"第 {span.low}–{span.high} 段"
        where = f"替换{words}" if span.form == "replace" else f"删除{words}"
    return f"已采纳：改了「{title}」的正文：{where}（能撤回）"


def _changed_line(
    kind: str, title: str, impact: dict[str, int], item: Mapping[str, Any] | None, work: Mapping[str, Any] | None,
) -> str | None:
    """第 3 批整格改字采纳成了回给模型的那一句：改了什么、能撤回；改在场区间那一类带上有几份版本落到区间外（`adopt._existence_impact`，
    同作者自己点「应用」时那道门问的数，AI 那一路不弹框，单子 order-adopt-b3）。不是这一批的类回 `None`。"""
    payload = (item or {}).get("payload") or {}
    if kind in RENAMED_NOUNS or kind in ("time.point.rename", "card_category.rename"):
        new_name = payload.get("name") if kind == "card_category.rename" else payload.get("title")
        if isinstance(payload.get("after"), Mapping):
            new_name = payload["after"].get("title", new_name)
        if kind == "time.point.rename" and not isinstance(new_name, str):
            return f"已采纳：改了时间点「{title}」的说明（能撤回）"
        noun = "时间点" if kind == "time.point.rename" else RENAMED_NOUNS.get(kind, "")
        old = title if kind == "card_category.rename" else f"{noun}「{title}」"
        return f"已采纳：把{old}改名为「{new_name}」（能撤回）"
    if kind == "card.description":
        at = ((item or {}).get("base") or {}).get("at")
        moment = next((str(row.get("title") or "") for row in (work or {}).get("timeNodes", []) if row.get("id") == at), "") if at else ""
        where = f"在「{moment}」那一刻的" if moment else "的"
        return f"已采纳：改了设定卡「{title}」{where}描述（能撤回）"
    if kind == "card.existence":
        hidden = int(impact.get("snapshotsOutsideRange", 0) or 0)
        notes = ([f"有 {hidden} 份版本落到在场区间外、暂时读不到"] if hidden else []) + ["能撤回"]
        return f"已采纳：改了设定卡「{title}」的在场区间（{'；'.join(notes)}）"
    if kind in CHANGED_WHAT:
        return f"已采纳：{CHANGED_WHAT[kind].format(title=title)}（能撤回）"
    return None


def _time_removed_line(title: str, impact: dict[str, int]) -> str:
    """删时间点 / 连内容删文件夹采纳成了回给模型的那一句（单 18 fe 报的后端那一处）：连带的数同作者自己删时框里那几句（`adopt._time_point_impact`，
    前端 `timeDelete.ts` 的 `timeDeleteEffects` / `timeDeleteMembers`），0 的不说。~~只说「删掉了时间点「X」（能撤回）」~~：后端删了整棵子树、
    那几刻的快照和字段值，清了登场 / 退场和计划节点、对应正文、章上钉的时间，模型一个都不知道，跟作者说的也就少了。"""
    group = bool(impact.get("isGroup"))
    at = "这几刻" if group else "这一刻"
    members = [f"{count} {unit}" for count, unit in ((impact.get("points", 0), "个时间点"), (impact.get("folders", 0), "个文件夹")) if count]
    cleared = [text for count, text in (
        (impact.get("planNodes", 0), f"{impact.get('planNodes', 0)} 个计划节点的对应时间"),
        (impact.get("textRefs", 0), f"{impact.get('textRefs', 0)} 处对应正文的对应时间"),
        (impact.get("chapters", 0), f"{impact.get('chapters', 0)} 个章节钉住的时间点"),
        (impact.get("bounds", 0), f"{impact.get('bounds', 0)} 张设定/关系卡的登场或退场时间"),
    ) if count]
    removed = [text for count, text in (
        (impact.get("snapshots", 0), f"{impact.get('snapshots', 0)} 张设定/关系卡在{at}的快照"),
        (impact.get("values", 0), f"{impact.get('valueCards', 0)} 张设定/关系卡在{at}写的 {impact.get('values', 0)} 格字段值"),
    ) if count]
    notes = ([f"里面 {'、'.join(members)}一起删了"] if members else []) + (["连带清空 " + "、".join(cleared)] if cleared else []) + (
        ["连带删掉 " + "、".join(removed)] if removed else [])
    return f"已采纳：删掉了{'时间分组' if group else '时间点'}「{title}」（{'；'.join([*notes, '能撤回'])}）"


class DecisionArg(BaseModel):
    """拍板的一条：哪一条提议、采纳还是拒绝。"""

    # 类说明会原样进模型看到的 schema，所以写给模型；这一句写给人：decision 不用 Literal，写错了交给工具回一句列出合法值的话（`_choices`）。
    item_id: Annotated[str, Field(description="提议的 id：提议工具回给你的 item.id，或者开场「还在待定的提议」那一段里写着的 id。")]
    decision: Annotated[str, _choices("adopt 采纳（写进作品）；reject 拒绝。", ["adopt", "reject"])]


def package_still_open(request: Any) -> Callable[[], bool] | None:
    """这一轮（或替身那一步）开跑那一刻开着的书，跑到采纳那一刻还开着吗：代次没变就是（切书、导入数据都会把代次加一，同中间件
    `package_generation_guard` 认的那一格）。进程里写书的那两路（`decide_proposals`、`auto-step`）不经过中间件，靠它补上那一道闸
    （设计 3.3）。拿不到 app 的（直接调的测试）回 `None`，不查。"""
    # 从 scope 里取，不用 `request.app`：直接手搭 `Request` 的测试 scope 里没有 app，那个属性抛的是 KeyError。
    scope = getattr(request, "scope", None)
    state = getattr(scope.get("app") if isinstance(scope, dict) else None, "state", None)
    if state is None or not hasattr(state, "package_generation"):
        return None
    generation = state.package_generation
    return lambda: bool(state.package_generation == generation)


def _decided(item_id: str, title: str | None, outcome: str, message: str) -> dict[str, Any]:
    """回给模型的一条：`outcome` 是 adopted / rejected / not_adopted / skipped，界面「过程」那一步照它认；`message` 是给模型的那句话。"""
    return {"item_id": item_id, "title": title, "outcome": outcome, "message": message}


async def _decide_one(deps: AgentDeps, one: DecisionArg, seen: set[str], batch: list[str] | None = None) -> dict[str, Any]:
    """一条：找不到、不在这条对话里、认不出的 decision、已经有结论的，这一条不动、说为什么；别的照做。

    `batch`：这一次要采纳的那几条里从这一条起还没走的，只拿来给「应用变更前」那个点起名字（同卡上「一起采纳」）。"""
    item_id = one.item_id.strip()
    if item_id in seen:
        return _decided(item_id, None, "skipped", "这一次里重复给了这一条，只照第一次做")
    seen.add(item_id)
    found = await asyncio.to_thread(get_item_in_thread, deps.package, item_id)
    if found is None:
        return _decided(item_id, None, "skipped", "找不到这一条提议")
    item, owner = found
    if owner != deps.thread_id:
        return _decided(item_id, None, "skipped", "这一条不在这条对话里")
    title = _proposal_target_name(deps.work, item)
    if one.decision not in {"adopt", "reject"}:
        return _decided(item_id, title, "skipped", "decision 只能是 adopt（采纳）或 reject（拒绝）")
    status = str(item["status"])
    if status != "pending":
        return _decided(item_id, title, "skipped", f"这一条已经有结论了（{DECIDE_STATUS_WORDS.get(status, status)}），没再动")
    # 锁定（作者 10-21）：它动到的东西后来被作者锁了，采纳、拒绝都不动它（单子：已经存在的待处理提议，目标后来被锁了，后端不改它），
    # 照那一句说为什么。现读一遍作品：锁是作者这一轮跑着时也能点的。
    # 说段号的正文提议：段号换算回书里的段再量（同记提议那一刻，`thread_item_lock_message`）。
    locked = await asyncio.to_thread(lambda: thread_item_lock_message(load_work(deps.package), deps.package, deps.thread_id, item))
    if locked is not None:
        return _decided(item_id, title, "skipped", locked)
    if one.decision == "reject":
        # 拿采纳锁（CONTROL 11-02），在线程里等：排在正在走的那一趟采纳后面。经模块属性调，同采纳那一支。
        changed, now = await asyncio.to_thread(adopt_module.reject_pending, deps.package, item_id)
        if changed:
            return _decided(item_id, title, "rejected", f"已拒绝「{title}」")
        word = DECIDE_STATUS_WORDS.get(str(now["status"]), str(now["status"]))
        return _decided(item_id, title, "skipped", f"没拒绝：作者那边已经有结论了（{word}）")
    # 全部 69 类均归后端采纳（第 6 批收官 order-adopt-b6，~~等前端那条过渡路~~）：判、打点、写、记一趟做完；老库未知类立即回普通 `not_adopted`。
    # 经模块属性调（不 `from … import`）：三条路调的是同一个 `adopt.adopt_items`，`test_adopt.py` 的模块探针靠这个认。
    outcome = await asyncio.to_thread(
        adopt_module.adopt_items, deps.package, deps.thread_id, [item_id], by="ai", batch=batch or [item_id], still_open=deps.still_open,
    )
    done = outcome.results[0]
    if done.outcome != "adopted":
        return _decided(item_id, title, "not_adopted", f"没采纳：{done.why}")
    await asyncio.to_thread(deps.refresh_work)
    return _decided(item_id, title, "adopted", _adopted_line(str(item["kind"]), title, done.impact, item=item, work=deps.work))


async def decide_proposals_tool(
    ctx: RunContext[AgentDeps],
    decisions: Annotated[list[DecisionArg], Field(description=f"要拍板的那几条，每一条 {{item_id, decision}}，按给的先后做；一次最多 {DECIDE_LIMIT} 条。")],
) -> dict[str, Any]:
    """照作者这一句话，对这条对话里还待处理的提议拍板：采纳（写进作品）或拒绝。

- 只在作者这句话明确指向某几条时才用：「可以」「就这个」「接着这个写」，而你说得出是哪几条 → 采纳；「太差了」「不要这个」「换掉」 → 拒绝。
- 指不清是哪几条（这条对话里待处理的不止一组，作者没说是哪一个），就别动，先问作者。
- 作者说「你改成 xxx」：先用这个工具拒绝旧的那几条，再按他的话提新的。
- 采纳以真写进作品为准：结果里没写「已采纳」的一律当没采纳，别跟作者说已经改好了。
- 要在采纳之后的作品上接着写：先单独调这个工具、等它回来，再读、再提议。和它同一次回复一起提的，是照采纳之前的作品写的。

decision 只能是 adopt（采纳）或 reject（拒绝）。"""
    given = [one if isinstance(one, DecisionArg) else DecisionArg.model_validate(one) for one in decisions]
    args = {"decisions": [one.model_dump() for one in given]}
    deps = ctx.deps
    if not given:
        result: dict[str, Any] = {"error": "no_decisions", "message": "decisions 是空的，一条都没动"}
    elif len(given) > DECIDE_LIMIT:
        result = {"error": "too_many",
                  "message": f"一次最多 {DECIDE_LIMIT} 条，这一次给了 {len(given)} 条，一条都没动；分几次调"}
    else:
        # 那几条另起一个任务做、`shield` 着等（单子 order-be-auto-stop 第二条）：作者点了停止回复，这一次调用跟着取消，可正在线程里写书的
        # 那一条取消不了、照样写完——不能让书改了、这一轮却不知道。`halted` 一置上，`_decide_all` 写完手上那一条就收手，把拍了的那几条补记进
        # 这一轮；这一轮等它收完才算收完（`deps.hold`）。
        halted = asyncio.Event()
        deciding = asyncio.ensure_future(_decide_all(deps, given, args, halted))
        deciding.add_done_callback(_retrieve_exception)
        deps.hold(deciding)
        try:
            result = await asyncio.shield(deciding)
        except asyncio.CancelledError:
            halted.set()
            if deciding.done() and not deciding.cancelled() and deciding.exception() is None:
                # 刚做完、还没交回来就停了：`_decide_all` 收尾时没看见停，这里补记。
                deps.call("decide_proposals", args, deciding.result())
            raise
    return deps.call("decide_proposals", args, result)


def _retrieve_exception(task: asyncio.Future[Any]) -> None:
    """另起的那个任务出了错、等它的那一次调用又已经取消了：取一下，不留「从没取过的异常」那一句。"""
    if not task.cancelled():
        task.exception()


async def _decide_all(deps: AgentDeps, given: list[DecisionArg], args: dict[str, Any], halted: asyncio.Event) -> dict[str, Any]:
    """`decide_proposals` 那几条按给的先后一条一条做（`decide_proposals_tool` 另起任务跑它）。`halted`（作者点了停止回复）置上以后，手上那一条
    做完为止，后面的不做（`DECIDE_HALTED_SKIPPED`）；收尾时看见停了，把这一次的结果补记进这一轮（`deps.call` 在这一轮存下以后走 `record_late`）。"""
    seen: set[str] = set()
    adopting = [one.item_id.strip() for one in given if one.decision == "adopt"]
    results: list[dict[str, Any]] = []
    for one in given:
        if halted.is_set():
            results.append(_decided(one.item_id.strip(), None, "skipped", DECIDE_HALTED_SKIPPED))
            continue
        batch = adopting[adopting.index(one.item_id.strip()):] if one.decision == "adopt" else None
        results.append(await _decide_one(deps, one, seen, batch))
    result: dict[str, Any] = {"results": results}
    if halted.is_set():
        deps.call("decide_proposals", args, result)
    return result


# ~~`_block_paragraphs` / `_chapter_block_hits` / `_semantic_search_result`（语义命中换成给 AI 的形状、按意思找）~~：作者 10-26 定删掉嵌入模型
# （第 2f 步，`docs/调研-分层索引替换上下文检索-20261025.md` 第八节），`semantic_search.py`、`vector_index.py` 整个删了。


def _draft_of_item(ctx: RunContext[AgentDeps], item_id: str) -> str | dict[str, Any]:
    """`check_draft` 给了提议编号（AITRUST 第 6 条）：取这条对话里那一条提议写的正文；取不到回 `{found: false, reason}`。"""
    from .change_set import get_item_in_thread

    found = get_item_in_thread(ctx.deps.package, item_id)
    if found is None or found[1] != ctx.deps.thread_id:
        return {"found": False, "reason": f"这条对话里没有提议「{item_id}」。"}
    text = (found[0].get("payload") or {}).get("text")
    if not isinstance(text, str) or not text.strip():
        return {"found": False, "reason": f"提议「{item_id}」没有正文可查（不是写正文的那几类）。"}
    return text


def check_draft_tool(
    ctx: RunContext[AgentDeps],
    chapter_id: Annotated[str, Field(description="草稿要放进的那一章的 id。")],
    draft_text: Annotated[str | None, Field(description="要检查的草稿全文。要查的是已经记进提议列表的那一段，改填 item_id，不用再抄一遍。")] = None,
    at: Annotated[str | None, Field(description='按哪一刻查出场：时间点 id、"now" 或 "origin"；不填按这一章挂的时间点，章没挂时间点时按此刻。')] = None,
    card_ids: Annotated[list[str] | None, Field(description="只查这几张概念卡（id 列表）；不填查全部。")] = None,
    item_id: Annotated[str | None, Field(description="要查提议列表里的那一条正文（插入、改写、新章）：填它的 id，后端自己取字，不用填 draft_text。")] = None,
) -> dict[str, Any]:
    """检查一段草稿：有没有写到这一刻还没出场或已经退场的人和物。只读，不改作品；作者要求检查草稿时用。"""
    args = {"chapter_id": chapter_id, "draft_text": draft_text, "at": at, "card_ids": card_ids, "item_id": item_id}
    # 给提议编号（AITRUST 第 6 条，~~只收全文~~：要 AI 把整段草稿再抄一遍）：后端从提议里取字。原来传全文的照旧收。
    if item_id:
        picked = _draft_of_item(ctx, item_id)
        if isinstance(picked, dict):
            return ctx.deps.call("check_draft", args, picked)
        draft_text = picked
    if draft_text is None:
        return ctx.deps.call("check_draft", args, {"found": False, "reason": "draft_text 和 item_id 至少填一个。"})
    result = _no_chapters(ctx, "check", chapter_id) or check_draft(ctx.deps.work, chapter_id, draft_text, at, card_ids, ctx.deps.now_time_id,
                                                                  package=ctx.deps.package)
    return ctx.deps.call("check_draft", args, result)


def read_writing_rules_tool(
    ctx: RunContext[AgentDeps],
    at: Annotated[str | None, Field(description="不影响结果：写作守则对全书生效，不分时刻。可以不填。")] = None,
) -> dict[str, Any]:
    """读取全书的写作守则（作者定下的规矩，如人称、用词、禁忌）。写作守则是一项常驻技能，作者这一轮在上下文里勾着的那几条带在开场清单里；要核对全书启用了哪几条、看停用了哪几条时再读。启用的在 rules 里，和 read_skill 读「写作守则」是同一份，每条的 included 是作者这一轮在上下文里勾没勾，没勾的这一轮不用照做；停用的在 disabled 里，是作者先停掉的，不用照做；要启用一条停用的，用 propose_writing_rule 的 set_enabled。守则和作者这一轮说的话冲突时以作者为准，并说明。"""
    result = read_writing_rules(ctx.deps.work, at, ctx.deps.included_rule_ids)
    return ctx.deps.call("read_writing_rules", {"at": at}, result)


def read_skill_tool(
    ctx: RunContext[AgentDeps],
    skill: Annotated[str, Field(description="要读的技能：系统提示「可用技能」里列的名字，或者它的 id（技能文件夹名）。写作守则那一项写「写作守则」。")],
    path: Annotated[str | None, Field(description="不填：读这个技能的说明全文。要读这个技能文件夹里别的文件（说明里点过名的参考资料、例子）时填它在文件夹里的相对路径，如 refs/招式.md；只能是这个文件夹里面的文件。也可以读别的技能文件夹里的文件：skill 填那个技能的名字，path 填它的相对路径。")] = None,
) -> dict[str, Any]:
    """读一项技能的全文：作者放进技能文件夹的某一类事的做法说明（如怎么写打斗场面、怎么规划一条感情线）。这一轮要做的事和「可用技能」里哪几项的说明对得上，先读它们再照着做；对不上就别读。只读，不改作品。"""
    result = read_skill(ctx.deps.work.get("writingRules", []), skill, path, ctx.deps.included_rule_ids)
    return ctx.deps.call("read_skill", {"skill": skill, "path": path}, result)


# `read_card` 的出场一次最多列几处（同 `lookup_name` 的 `name_index.OCCURRENCE_LIMIT`），每处的摘录前后各带几个字。
APPEARANCE_LIMIT = 30
APPEARANCE_EXCERPT_RADIUS = 40


def _read_appearances_result(ctx: RunContext[AgentDeps], card_id_or_title: str, at: str | None = None) -> dict[str, Any]:
    """按故事时间列出设定卡的出场；每条带 status（before_now / after_now）。此刻之后会标 after_now，不许当成已经发生的事来用。

    最多列 `APPEARANCE_LIMIT` 处（按故事里的先后取前面的），`total` 是一共几处、`truncated` / `truncation_note` 说还有多少、别的章怎么看——
    同 `lookup_name` 那一套（单子 order-be-tool-caps，EXP-BATCH2 单 3 · H6；~~加一格 offset 翻页~~：模型那一侧的参数前端几张表要跟着认，
    这一单只动后端，见报告）。`first` / `latest`（此刻之前最早 / 最近那一次）按全部出场算，不是按列出来的这几处：回包顶上那两格总给；落在列出来的
    那几处里的照旧标 `first` / `latest`。~~每一处都带摘录、不设上限，去重逐条比~~：400 章、1.6 万处的书一调要好几秒，回包 346 万字，那一轮后面
    每一步都把它再发一遍，长篇主角一调就超上下文。现在去重用集合，摘录只给列出来的和 first / latest。"""
    at = resolve_at_alias(ctx.deps.now_time_id if at is None else at, ctx.deps.now_time_id)
    card = next((c for c in ctx.deps.work.get("concepts", []) if str(c.get("id")) == card_id_or_title or str(c.get("title", "")) == card_id_or_title), None)
    if card is None:
        return {"found": False, "reason": "找不到这张设定卡"}
    terms = [str(card.get("title", ""))] + [str(x) for x in card.get("aliases", [])]
    selected_time = None if at == "origin" else at
    # 每一章的故事时间同此刻那一套推法（单子 order-be-no-spoilers，EXP-BATCH4 单 15 · I1；`story_position`）。~~只看章自己钉的 `timePointId`~~：
    # 没钉的章一律当最早，此刻 t3 时挂在 t4 的对质那一章被标 before_now、还成了「第一次出场」。推不出来的章当最早（排在所有标了时间的章前面）。
    clock = StoryClock(ctx.deps.work)
    selected_rank = clock.rank(selected_time)
    # 读的就是此刻、作者又在某一章：同说话范例那一套截（`StoryCut.allows`）——同一个时间点上排在作者那一章后面的章也算之后，此刻空着就按章的先后
    # （CONTROL 11-06 定 SPOIL「留下的」②；~~只看故事时间~~）。读的是别的时刻、或者作者不在哪一章：只看故事时间。
    author_chapter = focus_chapter(ctx.deps.focus)
    cut = clock.cut(ctx.deps.now_time_id, author_chapter) if author_chapter is not None and selected_time == ctx.deps.now_time_id else None
    # 先只记位置：（章在 chapters 里的下标、位置、第几次、哪个叫法、此刻之后没有）。同一处被几个叫法都找到时留先找到的那个（叫法按卡名、别名的次序）。
    chapters = list(ctx.deps.work.get("chapters", []))
    places: list[tuple[int, int, int, str, bool]] = []
    taken: set[tuple[str, int]] = set()
    for index, chapter in enumerate(chapters):
        chapter_id = str(chapter.get("id"))
        later = not cut.allows(chapter_id) if cut is not None else clock.rank(clock.time_of(chapter_id)) > selected_rank
        text = str(chapter.get("text", ""))
        for term in terms:
            if not term:
                continue
            start = 0
            occurrence = 0
            while True:
                pos = text.find(term, start)
                if pos < 0:
                    break
                occurrence += 1
                if (chapter_id, pos) not in taken:
                    taken.add((chapter_id, pos))
                    places.append((index, pos, occurrence, term, later))
                start = pos + len(term)
    # 按故事时间排，同一个时间点上按书里的先后（`StoryClock.keys`）。一章的位置只量一次。
    nearness = [clock.nearness_key(str(chapter.get("id"))) for chapter in chapters]
    places.sort(key=lambda place: (nearness[place[0]], place[1]))
    before = [number for number, place in enumerate(places) if not place[4]]
    first, latest = (before[0], before[-1]) if before else (None, None)

    def hit(number: int) -> dict[str, Any]:
        index, pos, occurrence, term, later = places[number]
        chapter = chapters[index]
        text = str(chapter.get("text", ""))
        shown: dict[str, Any] = {"chapter_id": str(chapter.get("id")), "chapter_title": chapter.get("title", ""), "position": pos, "occurrence": occurrence,
                                 "term": term, "status": "after_now" if later else "before_now",
                                 "excerpt": text[max(0, pos - APPEARANCE_EXCERPT_RADIUS):pos + len(term) + APPEARANCE_EXCERPT_RADIUS]}
        if number == first:
            shown["first"] = True
        if number == latest:
            shown["latest"] = True
        return shown

    total = len(places)
    shown_count = min(total, APPEARANCE_LIMIT)
    result: dict[str, Any] = {
        "found": bool(places), "card_id": str(card.get("id")), "title": card.get("title", ""),
        "total": total, "before_now_count": len(before), "after_now_count": total - len(before),
        "first": hit(first) if first is not None else None, "latest": hit(latest) if latest is not None else None,
        "hits": [hit(number) for number in range(shown_count)], "truncated": total > shown_count,
    }
    if total > shown_count:
        result["truncation_note"] = (f"一共 {total} 处（此刻之前 {len(before)} 处、之后 {total - len(before)} 处），这里按故事里的先后给前 {shown_count} 处；"
                                     "此刻之前最早、最近那一次在 first / latest（按全部出场算）。要看别的章里的出场，"
                                     "用 search_manuscript 搜这个名字（别名另搜），chapter_ids 填那几章。")
    return result




def find_style_examples_tool(
    ctx: RunContext[AgentDeps],
    name: Annotated[str | None, Field(description="要看谁怎么说话 / 怎么写他：名字或任一种叫法（卡名、别名、书里别的叫法），经名字表认成同一个人。")] = None,
    viewpoint_card_id: Annotated[str | None, Field(description="人物的设定卡 id（旧用法，照样认）；给了按这张卡认人，比 name 优先。")] = None,
    keywords: Annotated[str | None, Field(description="场面的几个词，空格隔开，同一段里都要有；和人物一起给时，只要他那几段附近（同一段或前后一段）有这些词的。")] = None,
    kind: Annotated[str, _choices("dialogue 对白（带引号的段）；narration 叙述；any 都要；auto（缺省）给了人物算 dialogue，没给算 any。", list(STYLE_KINDS))] = "auto",
    limit: Annotated[int, Field(description="最多回几条，默认 3，最多 10。")] = 3,
) -> dict[str, Any]:
    """找作者自己写过的样子当文风参照：某个人以前怎么说话（给 name：只回他的对白段——带引号、他的叫法在同一段或上一段）、某种场面以前怎么写（给 keywords），或两样一起（他那几段附近有这些词的）。人物走名字表（没有就按字面找），关键词走全文检索；回包 mode 照实说走了哪几路，找不到时 reason 说为什么。只从此刻之前的章里取（按故事时间，此刻所在那一章算；此刻空着时截到作者所在那一章），近的章在前，同一章最多一条。每条是命中那一段连同上下文的一块（excerpt，约 400 字内）：paragraph_no 是命中那一段（1 起），read_from / read_to 原样填进 read_chapter 读这一块。样例只是参照：学句式、用词、段落长短和对白怎么起头，别照抄原句。"""
    args = {"name": name, "viewpoint_card_id": viewpoint_card_id, "keywords": keywords, "kind": kind, "limit": limit}
    # 照此刻截（单子 order-be-no-spoilers，EXP-BATCH4 单 15 · I4）：此刻、作者所在那一章（焦点不在章上就只比时间）之前的章里取，近的在前。
    # ~~章按书序从后往前~~：作者在第 3 章，拿到第 8 章「人也是你杀的」当「他怎么说话」。
    cut = StoryClock(ctx.deps.work).cut(ctx.deps.now_time_id, focus_chapter(ctx.deps.focus))
    output = find_style_examples(ctx.deps.package, name=name, card_id=viewpoint_card_id, keywords=keywords, kind=kind, limit=limit, cut=cut)
    return ctx.deps.call("find_style_examples", args, output)


def read_timeline_tool(
    ctx: RunContext[AgentDeps],
    at: Annotated[str | None, Field(description='不填：列出整条时间轴（各时间点，以及挂在上面的章、计划节点、设定卡变化）。填时间点 id、"now"（此刻）或 "origin"（故事开始之前）：只看那一刻在场的设定卡和挂在那一刻的计划节点、章。')] = None,
) -> dict[str, Any]:
    """读故事内部的时间轴。没有此刻时，"now" 等同 "origin"。这条对话里刚提议、还没采纳的新时间点也按次序摆在里面，标着待定；提议要删、还没采纳的标着待删除（pending_removal）。"""
    at = resolve_at_alias(at, ctx.deps.now_time_id)
    args = {"at": at}
    return ctx.deps.call(
        "read_timeline", args,
        read_timeline(ctx.deps.work, at, ctx.deps.now_time_id, ctx.deps.package, ctx.deps.thread_id),
    )




async def read_chapter_tool(
    ctx: RunContext[AgentDeps],
    chapter_id: Annotated[str, Field(description="章 id（list_chapters 或上下文清单里有）；给不出 id 时可以给准确的章名。")],
    paragraph_start: Annotated[int | None, Field(description="从第几段读起，0 起（0 是第 1 段）；不填从头读。")] = None,
    paragraph_end: Annotated[int | None, Field(description="读到第几段之前（不含），0 起；不填读 100 段。")] = None,
) -> dict[str, Any]:
    """读一章的正文段落，附章纲和摘要（摘要来自索引、只给你看，不当证据，以正文为准）。paragraphs 每条行首的 [N] 是这一段在全章的段号（1 起；一个换行一段，空行不算）：说第几段、填 propose_text_change 的 after_paragraph / from_paragraph / to_paragraph 都照它，不要自己数。[N] 不是正文：head 抄 [N] 后面那段的开头，new_text 里不带它。total 是全章段数。time 是这一章的故事时间（推不出是「未标注」）；比此刻晚的章写了也还没发生。"""
    if paragraph_start is None and paragraph_end is None:
        paragraph_range = None
    else:
        start = paragraph_start or 0
        end = paragraph_end if paragraph_end is not None else start + 100
        paragraph_range = (start, end)
    args = {"chapter_id": chapter_id, "paragraph_start": paragraph_start, "paragraph_end": paragraph_end}
    blocked = _no_chapters(ctx, "read", chapter_id)
    if blocked is not None:
        return ctx.deps.call("read_chapter", args, blocked)
    # 在线程里读（EXP-BATCH2 单 7 · L7）：~~直接在事件循环上读~~——叠这条对话的提议要深拷贝整本书、再查一遍锁，1.6M 字的书一次约 50 ms，这期间
    # 整个服务（别的请求、这一轮在流的回包）都停着。
    result = await asyncio.to_thread(_read_chapter_result, ctx.deps, chapter_id, paragraph_range)
    return ctx.deps.call("read_chapter", args, result)


def _read_chapter_result(deps: AgentDeps, chapter_id: str, paragraph_range: tuple[int, int] | None) -> dict[str, Any]:
    """`read_chapter_tool` 在线程里做的那一段：叠着这条对话的提议读那一章，附摘要。"""
    result = read_chapter(
        deps.work, chapter_id, deps.now_time_id, paragraph_range,
        package=deps.package, thread_id=deps.thread_id, seen=deps.seen,
    )
    if result.get("found"):
        # 摘要读索引层（`index_reading.summary_reader`）。~~没有或过期就用这一轮的对话模型当场现写一份、写进作品库的 `chapter_summary`~~
        # （第 1b 步，作者 10-26）：不现写、不写那张表；过期的照样给、标出来。按已采纳的正文认（`deps.work`），同索引。
        chapter = next((one for one in deps.work.get("chapters", []) if str(one.get("id")) == str(result["chapter_id"])), None)
        summary = summary_reader(deps.package)(chapter) if chapter is not None else None
        result = {**result, "chapter_summary": summary if summary is not None else NO_SUMMARY}
        if chapter is not None:
            result = {**result, **pending_elsewhere(deps.work, deps.package, deps.thread_id, chapter, result.get("time"))}
    return result


PENDING_ELSEWHERE_LIMIT = 20
PENDING_ELSEWHERE_NOTE = (
    "别的对话里还没处理、动到这一章的提议：这条对话里采纳、拒绝不了它们，书里也还没有它们的改动；和它们一样的不要再提，"
    "回复里告诉作者在哪条对话里还待处理。同一张卡、同一样（changes 里已经写着的别名、描述、字段……）已经在里面的不要再提；"
    "内容要补充的，在回复里说，请作者去那条对话里改。"
)
PENDING_ELSEWHERE_CHANGE_LIMIT = 200
"""`pending_elsewhere` 一行 `changes` 最多多少字（CONTROL 12-23 修 2）。"""
_CHANGE_HEAD = 60


def _head(text: Any, limit: int = _CHANGE_HEAD) -> str:
    value = " ".join(str(text or "").split())
    return value if len(value) <= limit else value[: limit - 1] + "…"


def _new_sentences(new: Any, old: Any) -> str:
    """新那一份里、旧那一份没有的几句（按句号、问号、叹号、换行切）。全都有（只是删了几句）就是新那一份开头。"""
    pieces = [piece.strip() for piece in re.split(r"(?<=[。！？!?\n])", str(new or "")) if piece.strip()]
    added = [piece for piece in pieces if piece not in str(old or "")]
    return "".join(added) if added else str(new or "")


def _change_line(work: Mapping[str, Any], item: Mapping[str, Any]) -> str:
    """一条待处理提议改了什么，说人话、短（`pending_elsewhere` 的 `changes`）：别名、描述新加的那几句开头、字段、章纲开头、新卡的分类和描述开头、
    关系线上的字。认不出的那几类只说是哪一类。"""
    kind = str(item.get("kind"))
    raw_payload, raw_base = item.get("payload"), item.get("base")
    payload: Mapping[str, Any] = raw_payload if isinstance(raw_payload, Mapping) else {}
    base: Mapping[str, Any] = raw_base if isinstance(raw_base, Mapping) else {}
    if kind == "chapter.outline":
        return f"章纲：{_head(payload.get('outline'))}"
    if kind == "card.add":
        kind_name = str(payload.get("type") or payload.get("card_type") or "未分类")
        return f"新卡（{kind_name}）：{_head(payload.get('description'))}"
    if kind == "relation.add":
        return f"新关系：{_head(payload.get('value'))}"
    if kind == "card.description":
        return f"描述：{_head(_new_sentences(payload.get('description'), base.get('description')))}"
    if kind == "card.fields":
        parts: list[str] = []
        if "aliases" in payload:
            aliases = [str(one) for one in payload.get("aliases") or []]
            parts.append(f"别名：{'、'.join(aliases) if aliases else '清空'}")
        if "value" in payload:
            parts.append(f"线上的字：{_head(payload.get('value'))}")
        fields = payload.get("fields")
        if isinstance(fields, Mapping):
            parts.extend(f"字段「{name}」：{_head(value, 30) if value not in (None, '') else '清空'}" for name, value in fields.items())
        if "title" in payload:
            parts.append(f"改名：{_head(payload.get('title'), 30)}")
        if "type" in payload or "card_type" in payload:
            parts.append(f"分类：{_head(payload.get('type') or payload.get('card_type') or '未分类', 30)}")
        return "；".join(parts) if parts else kind
    if kind == "card.existence":
        return "在场区间"
    return kind


def _names_in_text(names: Sequence[Any], text: str) -> bool:
    """有一个名字（去掉首尾空白、至少两个字：一个字的叫法字面误命中太多，同 `lookup_name`）在这段正文里出现。"""
    return any(isinstance(name, str) and len(name.strip()) >= 2 and name.strip() in text for name in names)


def _card_names(work: Mapping[str, Any], card_id: Any) -> list[Any]:
    """书里一张概念卡的名字和别名；没有这张卡是空的。"""
    card = next((one for one in _work_items(work, "concepts") if one.get("id") == card_id), None)
    return [] if card is None else [card.get("title"), *(card.get("aliases") or [])]


def _work_items(work: Mapping[str, Any], key: str) -> list[Mapping[str, Any]]:
    rows = work.get(key)
    return [one for one in rows if isinstance(one, Mapping)] if isinstance(rows, list) else []


def _item_card_id(item: Mapping[str, Any]) -> str | None:
    """一条设定卡 / 关系卡提议改的是哪一张（新建的那一张是它新的 id）；别的类是 `None`。"""
    kind = str(item.get("kind"))
    if not kind.startswith(("card.", "relation.")):
        return None
    target, payload = item.get("target"), item.get("payload")
    for source in (target, payload):
        if isinstance(source, Mapping) and isinstance(source.get("id"), str):
            return str(source["id"])
    return None


def _touches_chapter(work: Mapping[str, Any], item: Mapping[str, Any], chapter: Mapping[str, Any], time_id: str | None,
                     more_names: Mapping[str, Sequence[Any]] | None = None) -> bool:
    """别的对话里的一条待处理提议动没动到这一章：
    - 目标、内容里写着这一章的 id（章纲、节拍、正文、对应正文、拆合章……）；
    - 设定卡、关系卡那几类写在这一章的故事时间那一刻（`at`、在场区间）；
    - 新建的卡：名字或别名在这一章正文里出现；新建的关系卡：两头的卡名字都在这一章正文里出现；
    - 动已有的设定卡（改描述、补别名、改字段、改名……）：那张卡的名字或别名（卡上现有的 + 这条提议里新给的）在这一章正文里出现；
      动已有的关系卡：它的别名，或者两头的卡名字都在这一章正文里出现。没有时间点的书（更新都提在 `origin`）靠的就是这一条（CONTROL 12-23 第二次试跑）。
      `more_names`：同一批待处理提议里给这张卡新加的别名（卡名是全名、正文只叫小名时，改描述那一条靠补别名那一条带来的小名认上，CONTROL 12-23 修 2）。
    """
    chapter_id = str(chapter.get("id"))
    raw_target, raw_payload = item.get("target"), item.get("payload")
    target: Mapping[str, Any] = raw_target if isinstance(raw_target, Mapping) else {}
    payload: Mapping[str, Any] = raw_payload if isinstance(raw_payload, Mapping) else {}
    blob = json.dumps([target, payload], ensure_ascii=False)
    if f'"{chapter_id}"' in blob:
        return True
    kind = str(item.get("kind"))
    if not kind.startswith(("card.", "relation.")):
        return False
    if time_id is not None and f'"{time_id}"' in blob:
        return True
    text = str(chapter.get("text", ""))
    given = [payload.get("title"), *(payload.get("aliases") or [])]
    if kind == "card.add":
        return _names_in_text(given, text)
    if kind == "relation.add":
        return all(_names_in_text(_card_names(work, target.get(end)), text) for end in ("a_id", "b_id"))
    card_id = target.get("id")
    extra = list((more_names or {}).get(str(card_id), []))
    if _names_in_text([*_card_names(work, card_id), *given, *extra], text):
        return True
    relation = next((one for one in _work_items(work, "relations") if one.get("id") == card_id), None)
    if relation is None:
        return False
    ends = [relation.get(key, relation.get(alt)) for key, alt in (("aId", "a_id"), ("bId", "b_id"))]
    return _names_in_text(relation.get("aliases") or [], text) or all(_names_in_text(_card_names(work, end), text) for end in ends)


def pending_elsewhere(work: Mapping[str, Any], package: str | None, thread_id: str | None, chapter: Mapping[str, Any],
                      time: Any) -> dict[str, Any]:
    """`read_chapter` 回包里的 `pending_elsewhere`（单子 WRAPUP 第 4 条：同一章收尾第二次，上一次没处理的提议要看得到、不重复提）。

    同一条对话里的待定提议不在这里：开场「还在待定的提议」那一段列着、读工具叠着。这里只补**别的对话里**的——换一条对话再收尾，那几条两样都看不见。
    一条都没有就整格不出（不给每一次读章多加字）。**同一条对话里改同一样东西的几条合成一行**（`kinds` 列着是哪几类），最多列 `PENDING_ELSEWHERE_LIMIT`
    行，另给条数总数——一张卡改了好几处，不占满名额（CONTROL 12-23）。每行：改的是谁、哪几类、改了什么（`changes`，人话、一行不超过
    `PENDING_ELSEWHERE_CHANGE_LIMIT` 字：只给 `kinds` 时模型把补别名读成「字段待处理」、转头又提了一遍，修 2 第 2 条）、在哪条对话（标题，没有就是第一句）。
    一张卡有一条算动到这一章，这张卡别的待处理提议全都算上（修 2 第 1 条）。
    """
    if package is None or thread_id is None:
        return {}
    time_id = time.get("id") if isinstance(time, Mapping) and isinstance(time.get("id"), str) else None
    pending = list_pending_items_elsewhere(package, thread_id)
    # 同一批待处理提议里给每张卡新加的别名：卡名认不上时拿它认（修 2 第 1 条）。
    more_names: dict[str, list[Any]] = {}
    for item in pending:
        card_id, payload = _item_card_id(item), item.get("payload")
        if card_id is not None and isinstance(payload, Mapping) and isinstance(payload.get("aliases"), list):
            more_names.setdefault(card_id, []).extend(payload["aliases"])
    touching = [item for item in pending if _touches_chapter(work, item, chapter, time_id, more_names)]
    # 一张卡有一条算动到这一章，这张卡别的待处理提议全都算上（江可可补别名认上了、改描述那一条正文里只叫「可可」认不上，修 2 第 1 条）。
    cards = {card_id for card_id in map(_item_card_id, touching) if card_id is not None}
    touching_ids = {str(item["id"]) for item in touching}
    hits = [item for item in pending if str(item["id"]) in touching_ids or _item_card_id(item) in cards]
    if not hits:
        return {}
    labels = {str(one["threadId"]): str(one.get("title") or one.get("firstMessage") or "（没有标题）")[:30]
              for one in list_thread_summaries(package)}
    rows: dict[tuple[str, str], dict[str, Any]] = {}
    for item in hits:
        name = _proposal_target_name(dict(work), item)
        key = (str(item["threadId"]), name)
        row = rows.setdefault(key, {"target": name, "kinds": [], "changes": [], "thread": labels.get(key[0], "另一条对话")})
        row["kinds"].append(str(item["kind"]))
        row["changes"].append(_change_line(work, item))
    listed = [{**row, "changes": _head("；".join(row["changes"]), PENDING_ELSEWHERE_CHANGE_LIMIT)}
              for row in list(rows.values())[:PENDING_ELSEWHERE_LIMIT]]
    return {"pending_elsewhere": listed, "pending_elsewhere_total": len(hits), "pending_elsewhere_note": PENDING_ELSEWHERE_NOTE}


def lookup_name_tool(
    ctx: RunContext[AgentDeps],
    name: Annotated[str, Field(description="要查的名字或叫法，照书里的写法；卡名、别名都认。")],
) -> dict[str, Any]:
    """查一个名字（名字索引）：它归在哪个「谁」下面（规范名、全部叫法、人物 / 地点 / 物品 / 其他、有没有设定卡），到此刻为止首次和最近一次出现在哪章第几段、一共几段（count 是全书的），最多列 30 处此刻之前的出现（每处带章、paragraph_no（1 起）、read_from / read_to 和那一段开头；此刻之后的不列，later_count 说有几处）。「到此刻」按故事时间，同一时间点按书里先后；此刻空着时算到作者所在那一章。查不到会给几个字面相近的名字。名字表是派生的：卡名和别名照卡，别的叫法是索引模型猜着并的，可能并错；出现位置按字面找，一个字的叫法不算、两个字的可能误命中。要下定论、要引用，用 read_chapter 读原文。出现很多次还没有设定卡的，可以提议建卡（propose_card）。"""
    from .name_index import lookup, view

    args = {"name": name}
    if not isinstance(name, str) or not name.strip():
        return ctx.deps.call("lookup_name", args, {"error": "invalid_target", "message": "要给一个名字"})
    # 照此刻截（单子 order-be-no-spoilers）：~~last 是全书最后一次~~。
    cut = StoryClock(ctx.deps.work).cut(ctx.deps.now_time_id, focus_chapter(ctx.deps.focus))
    return ctx.deps.call("lookup_name", args, lookup(view(ctx.deps.package), name, cut))


def read_chapter_index_tool(
    ctx: RunContext[AgentDeps],
    from_chapter: Annotated[int, Field(description="从书序第几章读起（1 起，含这一章；不分卷数，第 1 章是全书第一章）。")] = 1,
    to_chapter: Annotated[int | None, Field(description=f"读到第几章（含）；不填读 {CHAPTER_INDEX_LIMIT} 章，一次最多 {CHAPTER_INDEX_LIMIT} 章。")] = None,
) -> dict[str, Any]:
    """按书序读一段章节的索引（一次最多 30 章）：每章的摘要、关键事件（「第 a—b 段」，1 起）、出场名字（人物 / 地点 / 物品 / 其他）、埋下 / 回收的事、索引状态（已索引 / 过期 / 待索引 / 失败 / 空章）。找前面某件事在哪一章哪几段，先用它定位，再用 read_chapter 读原文：事件、埋下、回收各带 read_from / read_to，原样填进 read_chapter。摘要不当证据，引用、改稿回到原文；过期的章正文改过了，段号以 read_chapter 为准。"""
    args = {"from_chapter": from_chapter, "to_chapter": to_chapter}
    return ctx.deps.call(
        "read_chapter_index", args,
        chapter_index(ctx.deps.work, ctx.deps.package, ctx.deps.thread_id, from_chapter, to_chapter),
    )


def read_book_map_tool(ctx: RunContext[AgentDeps]) -> dict[str, Any]:
    """读全书地图：按书序每一卷、或连着的十来章一段的摘要，每段带章号范围（from_chapter / to_chapter，同 read_chapter_index）、卷名和状态（done 已做 / stale 过期：后来有章改过 / pending 还没做），整份不超过 6000 字（超了截短，标 cut）。先看它知道全书走到哪、某件事大概在哪一段，再用 read_chapter_index 看那几章、read_chapter 读原文。地图是派生的：AI 从各章索引摘要缩写的，可能漏、可能错，不当证据，引用、下定论回原文；作者的卷纲、章纲、计划节点才是定稿。"""
    return ctx.deps.call("read_book_map", {}, book_map_view(ctx.deps.work, ctx.deps.package))


def read_open_threads_tool(
    ctx: RunContext[AgentDeps],
    up_to_chapter: Annotated[int | None, Field(description="到书序第几章为止（含，1 起）；不填按此刻：到此刻所在那一章，此刻之后才埋的不算（此刻空着时到作者所在那一章）。填了更后面的章，此刻之后埋下的标 status: after_now。")] = None,
    recent_resolved: Annotated[int | None, Field(description="再带最近回收的几件（最多 30）；不填或 0 不带。")] = None,
) -> dict[str, Any]:
    """读未回收事项账：到某一章为止还开着（埋下了、还没回收）的事，每件一句话，带埋下的章、paragraph_no（1 起）和 read_from / read_to；可选再带最近回收的几件。回包写清账记到第几章（按书序一章章记，中间有一章索引没好就停在它前一章）。审稿、续写前看一眼，免得前面埋下的事被忘掉、写岔。账是派生的：AI 读各章索引记的，可能漏记、错记，要下定论、要引用就用 read_chapter 读原文。作者的期待账（期待卡、计划节点）才是定稿：作者没记、你觉得该记的，用现有的提议提给作者。"""
    args = {"up_to_chapter": up_to_chapter, "recent_resolved": recent_resolved}
    # 照此刻截（单子 order-be-no-spoilers）：~~不填就到账记到的那一章~~。
    cut = StoryClock(ctx.deps.work).cut(ctx.deps.now_time_id, focus_chapter(ctx.deps.focus))
    return ctx.deps.call("read_open_threads", args,
                         open_threads_view(ctx.deps.work, ctx.deps.package, up_to_chapter, recent_resolved, cut))






def read_context_list_tool(
    ctx: RunContext[AgentDeps],
    chapter_id: Annotated[str | None, Field(description="焦点所在的章 id；给不出 id 时可以给准确的章名。不填表示整本书（书里还没有章时只能不填）。")] = None,
    beat_id: Annotated[str | None, Field(description="焦点所在的节拍 id；不填表示整章。")] = None,
    selection: Annotated[str | None, Field(description="作者选中的一段原文，清单会按它挑相关的设定卡和参考资料；不填表示没选中文字。")] = None,
    at: Annotated[str | None, Field(description='按哪一刻算在场：时间点 id、"now" 或 "origin"；不填按此刻。')] = None,
) -> dict[str, Any]:
    """换一个焦点或时刻，重算上下文清单（这一处相关的设定卡、计划节点、参考资料、前后文）。开场清单已经够用时不必重算。"""
    at = resolve_at_alias(at, ctx.deps.now_time_id)
    args = {"chapter_id": chapter_id, "beat_id": beat_id, "selection": selection, "at": at}
    return ctx.deps.call("read_context_list", args, read_context_list(ctx.deps.work, chapter_id, beat_id, selection, at, ctx.deps.now_time_id,
                                                                      package=ctx.deps.package, rule_scopes=ctx.deps.rule_scopes,
                                                                      included_rule_ids=ctx.deps.included_rule_ids,
                                                                      context_included=ctx.deps.context_included))


def read_plan_node_tool(
    ctx: RunContext[AgentDeps],
    title_or_id: Annotated[str, Field(description="计划节点 id；给不出 id 时可以给准确的节点标题（重名会被打回来）。")],
) -> dict[str, Any]:
    """读一个计划节点：正文、所在故事线（作用描述、节点模板）、字段值（fields，按模板：单选是选项文字，多选是数组，没填是空）、上级和下级、挂的时间点（time_point_id、time_point_title，没挂是 null）、写进了哪几章。message 说明它写进正文没有、时刻在此刻之前还是之后；没写进正文的只是计划，不当成已经发生。这条对话里提议要删、还没采纳的（连同上级要删的）标着待删除（pending_removal）。"""
    args = {"title_or_id": title_or_id}
    return ctx.deps.call("read_plan_node", args, read_plan_node(ctx.deps.work, title_or_id, ctx.deps.now_time_id, package=ctx.deps.package, thread_id=ctx.deps.thread_id))


def read_material_tool(
    ctx: RunContext[AgentDeps],
    title_or_id: Annotated[str, Field(description="参考资料 id；给不出 id 时可以给准确的标题（重名会被打回来）。")],
) -> dict[str, Any]:
    """读取一份参考资料的正文与使用提示。参考资料是不随故事时间变化的写作参考；随时间变化的人物、地点、物件、势力和关系是设定卡。优先用 id；给不出 id 时才用精确标题，重名会被打回来。"""
    args = {"title_or_id": title_or_id}
    return ctx.deps.call("read_material", args, read_material(ctx.deps.work, title_or_id, ctx.deps.now_time_id))


def read_note_tool(
    ctx: RunContext[AgentDeps],
    title_or_id: Annotated[str | None, Field(description="笔记 id；给不出 id 时可以给标题（正文第一行，重名会被打回来）。不填：列出全部笔记和文件夹。")] = None,
) -> dict[str, Any]:
    """读作者的笔记（草稿本：想法、待办、摘抄；正文第一行就是标题，可以放在文件夹里）。笔记不是设定也不是正文，不当成已经写进作品的事。不填参数列出全部笔记和文件夹（id、路径）；填 id 或标题读一条。新建、改、挪、删笔记或文件夹用 propose_note，放进 / 挪进文件夹之前先不填参数读一次。"""
    args = {"title_or_id": title_or_id}
    return ctx.deps.call("read_note", args, read_note(ctx.deps.work, title_or_id, ctx.deps.now_time_id))


def read_earlier_rounds_tool(
    ctx: RunContext[AgentDeps],
    from_round: Annotated[int, Field(description="从第几轮读起：这条对话的轮次从 1 数（压缩摘要里写的「第几轮」就是它）。")],
    to_round: Annotated[int | None, Field(description="读到第几轮（含）；不填只读 from_round 那一轮。一次最多 5 轮。")] = None,
) -> dict[str, Any]:
    """按轮号读这条对话前面的原话：每一轮作者的话、你当时说的话、调了哪些工具（名字和参数），是存下的原样、不是摘要。对话压缩过以后前面那几轮只剩
    摘要，要细节（作者原话的全文、当时怎么说的）就用它翻回去读。只读，不改书；读到的是那时候的样子，书现在可能改过。"""
    args = {"from_round": from_round, "to_round": to_round}
    return ctx.deps.call("read_earlier_rounds", args,
                         compaction_module.earlier_rounds(ctx.deps.package, ctx.deps.thread_id, from_round, to_round or from_round))


# ---------------------------------------------------------------------------
# 同一处的每一版（作者 10-28：「AI工具应当能看到不同版本。比如用户说，版本2的xx点和上一版的yy融合一下，AI应该能知道不同版本的内容，取长补短。」；
# 单子 order-be-ai-sees-versions）。一家几版是 `derived_from_item_id` 连起来的那一片：作者点「继续抽卡」出来的，或者 AI 用 version_of 标的。
# ---------------------------------------------------------------------------

VERSION_TEXT_LIMIT = 1000
"""`read_proposal_versions` 每一版的正文（`new_text`）、别的类每一格字最多给多少字，多了截断、标 `truncated`：一家十版全给也就一万来字。"""
VERSION_ASKED_LIMIT = 200
"""每一版是怎么来的（那一轮作者的话）最多给多少字（单子：截到 200 字）。"""
# 提议里的 id 那几格作者看不懂（有名字的在 target 那一格里），程序记的那一格（正文的草稿自检）也不是提议的内容：读各版时不给。
_VERSION_HIDDEN_KEYS = re.compile(r"^(?:id|draftIssues)$|(?:Id|_id|Ids|_ids)$")


def _version_clip(value: Any) -> tuple[Any, bool]:
    """字截到 `VERSION_TEXT_LIMIT`，数组、对象里一格一格截。交回（截完的，截断了没有）。"""
    if isinstance(value, str):
        return (value, False) if len(value) <= VERSION_TEXT_LIMIT else (value[:VERSION_TEXT_LIMIT] + "…", True)
    if isinstance(value, list):
        clipped = [_version_clip(one) for one in value]
        return [one for one, _ in clipped], any(cut for _, cut in clipped)
    if isinstance(value, dict):
        pairs = {key: _version_clip(one) for key, one in value.items()}
        return {key: one for key, (one, _) in pairs.items()}, any(cut for _, cut in pairs.values())
    return value, False


def _version_content(work: dict[str, Any], item: dict[str, Any], views: dict[str, VersionView], *, clip: bool = True) -> dict[str, Any]:
    """一版的内容：正文类是 `new_text`，加上和书里比改了什么（`changes`，`agent_tools.version_text_changes`：书里那几段、这一版单独落到书里
    以后那几段，书里的段号；`views` 是 `family_text_views` 还原的各版记下那一刻的样子；已采纳的已经在书里了，只说一句）；别的类是提议里
    作者看得懂的那几格（`fields`）。

    `clip=False`：一个字不截（全自动模式的简报，`auto_step.proposal_contents`：新写的正文给全文，放不放得下由那边按总量定）。"""
    payload = item["payload"] if isinstance(item.get("payload"), dict) else {}
    cutter: Callable[[Any], tuple[Any, bool]] = _version_clip if clip else (lambda value: (value, False))
    if str(item["kind"]).startswith("text."):
        text, cut = cutter(str(payload.get("text", "")))
        content: dict[str, Any] = {"new_text": text, **({"truncated": True} if cut else {})}
        if item["status"] == "adopted":
            content["changes"] = {"note": "这一版已经采纳、写进书里了，书里现在的样子用 read_chapter 读"}
        else:
            content["changes"] = version_text_changes(work, item, views.get(str(item["id"])))
        return content
    fields, cut = cutter({key: value for key, value in payload.items() if not _VERSION_HIDDEN_KEYS.search(key)})
    return {"fields": fields, **({"truncated": True} if cut else {})}


def read_proposal_versions(work: dict[str, Any], package: str, thread_id: str, item_id: str, now_time_id: str | None) -> dict[str, Any]:
    """`item_id` 那一家的每一版（`change_set.family_items`：什么状态都算，按第几版排）。不是这条对话里的：同别的读工具，`found: false`。"""
    family = family_items(package, thread_id, item_id) if item_id else None
    if family is None:
        return _not_found(f"这条对话里 id 为 {item_id} 的提议", work, now_time_id)
    numbers = {str(item["id"]): int(item["versionNumber"]) for item in family}
    asked = round_user_messages(package, thread_id, sorted({str(item["setId"]) for item in family}))
    views = family_text_views(work, package, thread_id, family)
    versions: list[dict[str, Any]] = []
    for item in family:
        outcome, reason = _outcome_of(item)
        said = asked.get(str(item["setId"]))
        parent = numbers.get(str(item.get("derivedFromItemId")))
        versions.append({
            "item_id": item["id"], "version": item["versionNumber"], "status": item["status"], "outcome": outcome,
            **({"author_reason": reason} if reason is not None else {}),
            "kind": item["kind"], "target": _proposal_target_name(work, item), "rationale": item["rationale"],
            "content": _version_content(work, item, views),
            # 是怎么来的：在第几版上出的（作者点「继续抽卡」那一条、或 version_of 指的那一条），那一轮作者的话（还没存下的这一轮没有）。
            **({"based_on_version": parent} if parent is not None else {}),
            "author_said": None if said is None else said if len(said) <= VERSION_ASKED_LIMIT else said[:VERSION_ASKED_LIMIT] + "…",
        })
    total = len(family)
    message = (f"这一处共 {total} 版（同一处的几个版本，作者只采纳其中一版），按第几版排；要在某一版的基础上改、或者把几版融成一版，"
               "提议时用 version_of 指向其中一版。") if total > 1 else "这一条只有这一版，没有别的版本。"
    if any(str(item["kind"]).startswith("text.") for item in family):
        # 正文那几版的「改动前后那几段」按书里比（`version_text_changes`）：段号是书里的，不是 read_chapter 叠着待定提议的那一份的。
        message += "正文各版 changes 里的段号是书里现在的段号（没叠这条对话里还待定的提议）；提议时的段号照 read_chapter。"
    return {"found": True, "item_id": item_id, "total": total, "message": message, "versions": versions}


def read_proposal_versions_tool(
    ctx: RunContext[AgentDeps],
    item_id: Annotated[str, Field(description="这一家任何一版的提议 id：开场「还在待定的提议」里写着的，或提议工具回给你的 item.id。")],
) -> dict[str, Any]:
    """读同一处的每一版提议（作者点「继续抽卡」出来的、或你用 version_of 标成新版本的）：作者说「版本几」「上一版」「几版融合一下」时先用它看各版内容。给任何一版的 id，回这一家所有版本，按第几版排，已拒绝、已采纳的也在：状态和结局、改的是什么、内容（正文类是 new_text 加前后那几段，行首 [N] 是段号；别的是提议里的那几格）、怎么来的（在第几版上出的、那一轮作者的话）。太长的截断，标 truncated。要在某一版上改或融成一版，提议时用 version_of 指向其中一版。只读。"""
    args = {"item_id": item_id}
    deps = ctx.deps
    return deps.call("read_proposal_versions", args, read_proposal_versions(deps.work, deps.package, deps.thread_id, item_id, deps.now_time_id))



def _proposal_error(exc: InvalidTarget) -> dict[str, str]:
    return {"error": "invalid_target", "message": str(exc)}


# 带 action 的 propose_* 里，可空的那几格都有默认值 None、写在 `*` 后面（C1 派单，10-10）：~~没有默认值~~，pydantic-ai 把它们全列进
# schema 的 required，模型省略一格就回「Field required」，同一轮连错两次整轮中断（`_choices` 那段）。10-09 那一轮 propose_story_line
# 因此被打回 8 次。`*` 让 rationale 照旧排在最后、模型看到的参数顺序不变（`contracts/agent-tools.json`）。
# 空串也是模型「这一格不填」的写法，进来先一律换成 None，全族一个口径：~~各认各的~~，propose_plan_node 认、propose_story_line
# 不认，模型为了凑必填传 `id: ""`，一轮里 6 次撞上「新增故事线不接受 id」。例外只有 propose_card 的 card_type：set_type 写空串
# 就是改成未分类。


_HEAD = TEXT_PROPOSAL_HEAD_LENGTH

# 每个带 action 的 propose 工具：合法 action 与各自要填的参数。工具说明和「action 无效」
# 的报错都从这一张出，不各写一份。作者 09-24 那一轮，模型为写章纲拿 propose_chapter 试了
# edit / update / set_outline / edit_outline，每次只回「章 action 无效」，不知道哪样才对。
# 说明文字里不用全角括号：报错里是「action（参数）」一段一段列的。
PROPOSE_ACTIONS: dict[str, tuple[str, dict[str, str]]] = {
    "propose_chapter": ("章", {
        "add": "要填 title；不给 id；volume_id、after_id 定落点，after_id 为空排在卷首；text、outline 可选，只在 add 时用",
        "rename": "要填 id、title",
        "move": "要填 id；volume_id、after_id 定落点，after_id 为空排在卷首",
        "remove": "要填 id",
    }),
    "propose_chapter_structure": ("章结构", {
        "split": "ids 只放要拆的那一章；要填 split_at_text、new_title，split_at_text 是正文里恰好出现一次、从段首开始的原文，新章从这里起",
        "merge": "ids 放至少两个相邻的章、按先后排；要填 keep_id，是 ids 里留下的那一章",
    }),
    "propose_beat": ("节拍", {
        "add": "要填 chapter_id、title；不给 id；after_id 为空排在最前；range_text、color、tail_following 可选",
        "move": "要填 id；只对没定范围的节拍，有范围的节拍按正文位置排、挪不动，要调先后用 set_range；after_id 为空排在最前",
        "set_range": "要填 id、range_text；range_text 是正文里恰好出现一次、从段首到段尾的原文，给 null 清掉范围",
        "remove": "要填 id",
        # 改标题 / 颜色 / 接着写（H 单，作者 10-15）：一条只改一格。
        "rename": "要填 id、title；title 是改完之后的整个标题",
        "set_color": "要填 id、color；color 写成 #RRGGBB",
        "set_tail_following": "要填 id、tail_following；为真只对这一章最后一个有范围的节拍开放，为假是关掉",
    }),
    "propose_beat_structure": ("节拍结构", {
        "split": "ids 只放要拆的那一个节拍；要填 split_at_text、new_title，split_at_text 是正文里恰好出现一次、从段首开始的原文",
        "merge": "ids 放至少两个相邻的节拍、按先后排；要填 keep_id，是 ids 里留下的那一个",
    }),
    "propose_plan_node": ("计划节点", {
        "add": "要填 line_id、title、body；line_id 是故事线 id、不是章 id；不给 id；parent_id、after_id 定落点，after_id 为空排在同级最前；三格都能填这条对话里刚提议的新线 / 新节点，一轮里能一层层搭下去；fields 可选",
        "edit_body": "要填 id、body",
        "move": "要填 id；只在同一层里换先后，不收 line_id、parent_id；after_id 为空排在同级最前",
        "indent": "要填 id；缩进：变成它前一个兄弟的最后一个子节点，连同它下面的节点",
        "outdent": "要填 id；提级：变成它上级的下一个兄弟，排在上级紧后面，连同它下面的节点",
        "relocate": "要填 id、line_id；挪到指定位置，跨线、跨层都用它，连同它下面的节点：parent_id 为空挂在那条线的最上层，after_id 为空排第一个",
        "set_title": "要填 id、title；title 是改完之后的整个标题",
        "set_time": "要填 id、time_point_id；time_point_id 是时间点 id，先用 read_timeline 查，给 null 是清掉",
        "set_fields": "要填 id、fields；fields 只给要改的那几格，字段名和选项文字照 list_story_lines 里那条线的 template 一字不差，给 null 或空串是清掉那一格",
        "remove": "要填 id",
    }),
    "propose_text_ref": ("对应正文", {
        "add": "要填 node_id、from_chapter_id、to_chapter_id；不给 ref_id；from_beat_id、to_beat_id、time_point_id 可选；起点不能在终点后面",
        "update": "要填 node_id、ref_id、from_chapter_id、to_chapter_id；整段换成这一次给的起止和对应时间，没给的节拍、时间点就是不填",
        "remove": "要填 node_id、ref_id",
    }),
    "propose_time_point": ("时刻", {
        "add": "要填 title；不给 id；parent_id、after_id 定落点，after_id 为空排在最前；parent_id 只能填分组；after_id 可以填这条对话里刚提议、还没采纳的同一层的新时间点，一轮里能排出一串；description 可选",
        "move": "要填 id；parent_id 只能填分组，不填放最上层；after_id 填挪过去那一层里排在前面的那一个，为空排在最前；分组连同里面的一起挪，不能挪进它自己里面；挪完要和现在不一样",
        "edit": "要填 id，title、description 至少给一个，改完要和现在不一样；description 给空串是清掉说明",
        "remove": "要填 id；删分组连同里面的一起删",
        # 新建分组 / 解散分组（H 单，作者 10-15）。
        "add_folder": "要填 title；不给 id；新建一个分组；parent_id 只能填分组，不填放最上层；after_id 填同一层里排在前面的那一个，为空排在最前；description 可选；parent_id、after_id 都不认这条对话里还没采纳的新时间点、新分组",
        "dissolve": "要填 id；只对分组：拿掉这个分组，里面的时间点和分组原样接到它原来的位置；空分组用 remove 删掉",
    }),
    "propose_card": ("卡片", {
        "add": "要填 title；card_type 可空，空着是未分类；不给 id；description、exists_from、exists_until、fields 可选",
        "set_description": "要填 id、at、description；at 写 now、origin 或时间点 id",
        "set_existence": "要填 id、at；exists_from、exists_until 至少改一端，不改的那端写 unchanged",
        "set_type": "要填 id、card_type；id 是概念卡或关系卡；card_type 是新分类，写空串改成未分类；不填 at",
        "set_fields": "要填 id、at、fields；id 是概念卡或关系卡；at 写 now、origin 或时间点 id，从这一刻起生效；fields 只给要改的那几格，给 null 或空串是从这一刻起清掉",
        # E 单（作者 10-15「建议做的全做」）：改名、别名、删卡。
        "rename": "要填 id、title；id 是概念卡；只改卡上的名字，旧名不会自动进别名；不填 at",
        "set_aliases": "要填 id、aliases；id 是概念卡或关系卡；aliases 是改完之后的整份别名，给 [] 是清空；不填 at",
        "remove": "要填 id；id 是概念卡；它两端的关系卡会一起删掉，回包会说清是哪几张、正文里还有几处出场，要照实告诉作者；删关系卡用 propose_relation 的 remove",
    }),
    "propose_material": ("参考资料", {
        "add": "要填 title、body、use_when；不给 id；after_id 为空放在最前",
        # ~~body、use_when 至少给一个~~：H 单（作者 10-15）起 edit 也能改标题，另加挪、删。
        "edit": "要填 id；title、body、use_when 至少给一个，不改的不填；改完要和现在不一样",
        "move": "要填 id；after_id 是排在哪份参考资料后面，为空排在最前；挪完顺序要和现在不一样",
        "remove": "要填 id",
    }),
    # 笔记、笔记文件夹（G 单，作者 10-15）。删文件夹只对空文件夹开放（CONTROL 定）。
    "propose_note": ("笔记", {
        "add": "要填 body；不给 id；body 是整段正文，第一行就是标题；folder_id 可选，放进哪个文件夹，不填放在最外层",
        "edit": "要填 id、body；body 是改完之后的整段正文，整段替换",
        "move": "要填 id；folder_id 是挪进哪个文件夹，不填挪回最外层；挪完要和现在不一样",
        "remove": "要填 id",
        "add_folder": "要填 title；不给 id；parent_id 可选，挂在哪个文件夹下，不填放在最外层",
        "rename_folder": "要填 id、title；id 是文件夹 id",
        "move_folder": "要填 id；parent_id 是挂到哪个文件夹下，不填挪回最外层；不能挪进它自己或它下面的文件夹",
        "remove_folder": "要填 id；只对空文件夹开放，里面还有笔记或子文件夹要先挪走或删掉",
    }),
    "propose_relation": ("关系", {
        "add": "要填 a_id、b_id、value；a_id、b_id 是两张概念卡的 id；不给 id；card_type、description、directed、fields 可选",
        "remove": "要填 id，是关系 id，不用 a_id、b_id 推断",
        "set_value": "要填 id、value；id 是关系 id；value 是关系线上的新字。改关系卡的分类用 propose_card 的 set_type",
        # E 单：改两端、方向、别名。
        "set_ends": "要填 id、a_id、b_id；id 是关系 id；a_id、b_id 是改完之后两端的概念卡 id，不能是同一张，不改的那一端照写现在的",
        "set_directed": "要填 id、directed；directed 为真是有方向，从 a 端指向 b 端；a_id 可选，填起点那张概念卡，要是现在的一端，填现在的 b 端就是把方向反过来；改成没有方向时不填 a_id",
        "set_aliases": "要填 id、aliases；id 是关系 id；aliases 是改完之后的整份别名，给 [] 是清空",
    }),
    "propose_story_line": ("故事线", {
        "add": "要填 title；不给 id；color、description、template 可选；after_id 为空排在最前；期待卡、故事卡的字段表在技能里：refs/期待账字段表.md、refs/单元故事字段表.md，整份传给 template",
        "rename": "要填 id、title",
        "move": "要填 id；after_id 为空排在最前",
        "remove": "要填 id；只有这条线下面一个计划节点都没有时才能删",
        "set_template": "要填 id、template；template 是预设名：情绪折线、期待账、单元故事，或整份字段表；同名同类型的字段、同样文字的选项原样沿用，给 [] 是去掉模板；期待卡、故事卡的字段表：refs/期待账字段表.md、refs/单元故事字段表.md",
        "set_description": "要填 id、description；description 是这条线管什么，整段替换",
    }),
    "propose_card_category": ("设定卡分类", {
        "add": "要填 kind、name；不给 id；after_id 为空排在最前；description、template、fields 可选",
        "rename": "要填 id、name；这一类里用旧名的卡跟着改",
        "move": "要填 id；after_id 为空排在最前",
        "remove": "要填 id；只有一张卡都没用这个分类时才能删，有卡在用就先用 propose_card / propose_relation 的 set_type 把卡换走",
        "set_description": "要填 id、description；整段替换，给空串是清掉",
        "set_template": "要填 id、template；正文模板是新建这一类卡时正文先填成的那一段字，整段替换，给空串是去掉",
        "set_fields": "要填 id、fields；整份字段表 [{name, type, options}]，同名同类型的字段、同样文字的选项原样沿用，给 [] 是去掉全部字段",
    }),
    # 写作守则（F 单，作者 10-15）：~~只能加一条~~，另加改正文、停用 / 启用、删。不填 action 就是 add（兼容只给 text 的调法）。
    "propose_writing_rule": ("写作守则", {
        "add": "要填 text；不给 id；新守则一律启用，不填 enabled；scope 可选，不给就是全部；不填 action 就是 add",
        "edit": "要填 id、text；text 是改完之后的整条守则，改完要和现在不一样；只改正文，停用、启用用 set_enabled，适用范围用 set_scope",
        "set_enabled": "要填 id、enabled；enabled 为 true 是启用、false 是停用，要和现在不一样；停用的守则在 read_writing_rules 回包的 disabled 里",
        "set_scope": "要填 id、scope；scope 是改完之后的整份适用范围，给 [] 是改回全部，要和现在不一样；只改适用范围",
        "remove": "要填 id",
    }),
    "propose_volume": ("卷", {
        "add": "要填 title；不给 id；outline 可选，是新卷的卷纲；after_id 为空排在最前",
        "rename": "要填 id、title",
        "move": "要填 id；after_id 为空排在最前",
        "remove": "要填 id；只有卷里一章都没有时才能删，先用 propose_chapter 的 move 把章挪出去",
    }),
    "propose_text_change": ("正文", {
        "insert_after": f"要填 after_paragraph、head、new_text；after_paragraph 为 0 表示插在最前，head 是第 after_paragraph 段开头 {_HEAD} 个字，为 0 时给空串",
        "replace_range": f"要填 from_paragraph、to_paragraph、head、new_text；段号 1 起、含两端，head 是第 from_paragraph 段开头 {_HEAD} 个字",
        "delete_range": f"要填 from_paragraph、to_paragraph、head；head 是第 from_paragraph 段开头 {_HEAD} 个字",
        "replace_exact": "要填 exact_text、new_text；exact_text 是正文里恰好出现一次的原文",
    }),
}


# 长段新正文一律交接写（作者 10-26 认了调研报告第三节「小改动不交出去」那一条，又改成不管选没选正文模型都算，第九节）：`propose_text_change`
# 一次写的新正文、`propose_chapter` add 的 `text` 超过这么多字（`manuscript_character_count`，不算空白，同界面上的字数）就不记，回那一句，叫它
# 走 `write_prose`。改一句、删几段照旧在这里改：交一次的固定开销比改的字还多。
DIRECT_PROSE_LIMIT = 800
DIRECT_PROSE_TOO_LONG = "这么长的新正文先用 draft_handoff 写交接单，作者批准后交给正文模型写。"


def _too_long_for_direct_writing(text: str) -> dict[str, Any] | None:
    count = manuscript_character_count(text)
    if count <= DIRECT_PROSE_LIMIT:
        return None
    return {"error": "too_long",
            "message": f"{DIRECT_PROSE_TOO_LONG}这一次的新正文有 {count} 字，一次超过 {DIRECT_PROSE_LIMIT} 字的不在这里记；改一句、删几段照旧用这个工具。"}


def _invalid_action(tool: str, action: str) -> InvalidTarget:
    family, actions = PROPOSE_ACTIONS[tool]
    listed = "；".join(f"{name}（{need}）" for name, need in actions.items())
    return InvalidTarget(
        f"{family} action 无效：「{action}」不认识。合法的 action 只有这几种，括号里是各自要填的参数：{listed}"
    )


_Tool = TypeVar("_Tool", bound=Callable[..., Any])


def _lists_actions(tool: str, table: dict[str, str] | None = None) -> Callable[[_Tool], _Tool]:
    """Append the legal actions to the docstring pydantic-ai sends as the tool description.

    `table`：不在 `PROPOSE_ACTIONS` 里的工具（`draft_handoff` / `write_prose`，`writer.ACTIONS`）自己那一张。"""
    def decorate(function: _Tool) -> _Tool:
        actions = PROPOSE_ACTIONS[tool][1] if table is None else table
        lines = "\n".join(f"- {name}：{need}" for name, need in actions.items())
        function.__doc__ = f"{function.__doc__}\n\naction 只能是下面几种，参数不确定先看这里：\n{lines}"
        return function
    return decorate


def _versionable(function: _Tool) -> _Tool:
    """记成提议的 propose_* 那一格 `version_of`（`VersionOf`）：给了就在这一次调用里设上 `change_set.version_of_item`，这一次记下的那一条
    成为那一家的下一版（`append_item` 记之前核同一处，对不上抛 `InvalidTarget`，工具自己那一道 `except` 照普通的工具错误回给模型）。空串当没填
    （同别的格子）。参数照旧交给工具本身：落表的 args 里有它，签名也是它的（`functools.wraps`，pydantic-ai 照原函数出参数表）。"""
    @functools.wraps(function)
    def wrapper(*args: Any, **kwargs: Any) -> Any:
        with version_of_item(kwargs.get("version_of") or None):
            return function(*args, **kwargs)
    return cast(_Tool, wrapper)


@_lists_actions("propose_chapter")
@_versionable
def propose_chapter_tool(
    ctx: RunContext[AgentDeps],
    action: Annotated[str, _choices("要做哪一种，见工具说明的 action 列表。", list(PROPOSE_ACTIONS["propose_chapter"][1]))],
    *,
    id: Annotated[str | None, Field(description="rename / move / remove 用：章 id；add 时不填。")] = None,
    volume_id: Annotated[str | None, Field(description="add / move 用：放进哪一卷（卷 id）；不填是不分卷的那一组。")] = None,
    after_id: Annotated[str | None, Field(description="add / move 用：排在同一卷哪一章后面；不填排在卷首。")] = None,
    title: Annotated[str | None, Field(description="add / rename 用：章名。")] = None,
    text: Annotated[str | None, Field(description="add 用：新章正文，可空；一段一行，不空行。改已有章的正文用 propose_text_change。")] = None,
    outline: Annotated[str | None, Field(description="add 用：新章的章纲（这一章要写什么），可空。")] = None,
    rationale: Rationale,
    version_of: VersionOf = None,
) -> dict[str, Any]:
    """提议新增、改名、移动或删除章节，只记进变更清单。move 带 volume_id 是移进那一卷，不填是移到不分卷的那一组。text、outline 只在 add 时用；改已有章的章纲用 propose_outline。"""
    args = {"action": action, "id": id, "volume_id": volume_id, "after_id": after_id, "title": title, "text": text, "outline": outline, "rationale": rationale, "version_of": version_of}
    id, volume_id, after_id, title, text, outline = (value or None for value in (id, volume_id, after_id, title, text, outline))
    text = _unescaped("propose_chapter", "text", text)
    outline = _unescaped("propose_chapter", "outline", outline)
    too_long = _too_long_for_direct_writing(text or "") if action == "add" else None
    if too_long is not None:
        return ctx.deps.call("propose_chapter", args, too_long)
    # 改名、挪、删要一章做目标；新增不要——空书上建第一章走的正是 add。
    blocked = _no_chapters(ctx, "propose", id) if action in PROPOSE_ACTIONS["propose_chapter"][1] and action != "add" else None
    if blocked is not None:
        return ctx.deps.call("propose_chapter", args, blocked)
    try:
        if action not in PROPOSE_ACTIONS["propose_chapter"][1]:
            raise _invalid_action("propose_chapter", action)
        # Empty strings are how a model leaves a nullable slot alone; only real content is a request.
        if action != "add" and outline:
            raise InvalidTarget("outline 只在 add 新增章节时用；改已有章节的章纲用 propose_outline")
        if action != "add" and text:
            raise InvalidTarget("text 只在 add 新增章节时用；改已有章节的正文用 propose_text_change")
        if action == "add":
            if id is not None:
                raise InvalidTarget("新增章节不接受 id")
            if title is None:
                raise InvalidTarget("新增章节必须提供 title")
            result = propose_chapter_add(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, volume_id, after_id, title, text or "", outline or "", rationale)
        elif action == "rename":
            if id is None:
                raise InvalidTarget("改名章节必须提供 id")
            if title is None:
                raise InvalidTarget("改名章节必须提供 title")
            result = propose_chapter_rename(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, title, rationale)
        elif action == "move":
            if id is None:
                raise InvalidTarget("移动章节必须提供 id")
            result = propose_chapter_move(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, volume_id, after_id, rationale)
        elif action == "remove":
            if id is None:
                raise InvalidTarget("删除章节必须提供 id")
            result = propose_chapter_remove(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, rationale)
        else:
            raise _invalid_action("propose_chapter", action)
    except InvalidTarget as exc:
        result = _proposal_error(exc)
    return ctx.deps.call("propose_chapter", args, result)


@_versionable
def propose_outline_tool(
    ctx: RunContext[AgentDeps],
    scope: Annotated[str, _choices("改哪一种纲：chapter 章纲；volume 卷纲。", ["chapter", "volume"])],
    id: Annotated[str, Field(description="scope 为 chapter 是章 id，为 volume 是卷 id（list_chapters 里都有）。")],
    outline: Annotated[str, Field(description="改完之后的整份纲（整份替换、不是追加）。先读现在的：章纲在 read_chapter 回包的 outline，卷纲在 list_chapters 的 volumes。")],
    rationale: Rationale,
    version_of: VersionOf = None,
) -> dict[str, Any]:
    """提议改已有章节的章纲或卷的卷纲，只记进变更清单。章纲写这一章要写什么，卷纲写这一卷要讲什么。新增章节时的章纲用 propose_chapter 的 add，新建卷时的卷纲用 propose_volume 的 add。"""
    args = {"scope": scope, "id": id, "outline": outline, "rationale": rationale, "version_of": version_of}
    outline = _unescaped("propose_outline", "outline", outline)
    blocked = _no_chapters(ctx, "propose", id) if scope == "chapter" else None
    if blocked is not None:
        return ctx.deps.call("propose_outline", args, blocked)
    try:
        result = propose_outline(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, scope, id, outline, rationale)
    except InvalidTarget as exc:
        result = _proposal_error(exc)
    return ctx.deps.call("propose_outline", args, result)


class TemplateFieldArg(BaseModel):
    """字段表的一项：{name, type, options}。"""

    # 类说明会原样进模型看到的 schema，写给模型；这一句写给人：`propose_story_line` 的 template 写成字段表时的一项（C2 B 步），type 不用 Literal，
    # 写错了交给工具回一句列出合法值的话（`_choices`）。~~这一句原来就是类说明~~：两个工具的 schema 里各带一份（单子 order-tool-slim）。

    name: Annotated[str, Field(description="字段名，如方向、作用、阶段。")]
    type: Annotated[str, _choices("text 任意值（一段字）；single 单选（从 options 里选一个）；multi 多选（选零到多个）。", ["text", "single", "multi"])]
    options: Annotated[list[str] | None, Field(description="single / multi 的选项文字，有先后；text 不填。")] = None


@_lists_actions("propose_story_line")
@_versionable
def propose_story_line_tool(
    ctx: RunContext[AgentDeps],
    action: Annotated[str, _choices("要做哪一种，见工具说明的 action 列表。", list(PROPOSE_ACTIONS["propose_story_line"][1]))],
    *,
    id: Annotated[str | None, Field(description="除 add 以外都要填：故事线 id（list_story_lines 查）。")] = None,
    title: Annotated[str | None, Field(description="add / rename 用：线名，如主线、一条感情线。")] = None,
    color: Annotated[str | None, Field(description="add 用：界面上的颜色，#RRGGBB；不填按调色板轮流。")] = None,
    after_id: Annotated[str | None, Field(description="add / move 用：排在哪条故事线后面；不填排在最前。")] = None,
    rationale: Rationale,
    description: Annotated[str | None, Field(description="add / set_description 用：这条线管什么，如「期待账：记每个期待的埋和兑现」。")] = None,
    template: Annotated[str | list[TemplateFieldArg] | None, Field(description="add / set_template 用：节点模板：预设名（情绪折线 / 期待账 / 单元故事）或整份字段表 [{name, type, options}]；期待卡、故事卡的字段表在技能里（refs/期待账字段表.md、refs/单元故事字段表.md），整份传。set_template 时同名同类型的字段、同样文字的选项原样沿用（值不丢），别的算删了重建；给 [] 是去掉模板。")] = None,
    version_of: VersionOf = None,
) -> dict[str, Any]:
    """提议新建、改名、挪动或删除故事线，或改一条线的作用描述、节点模板，只记进变更清单。故事线是贯穿全书的一条情节线，计划节点都挂在上面；书里一条线都没有时先提一条。删线只对下面没有计划节点的线开放。

节点模板（如「情绪折线」：方向、作用两个单选）定了线上每个计划节点能填哪些字段，值用 propose_plan_node 的 fields / set_fields 填。预设三套：情绪折线、期待账、单元故事。期待卡、故事卡想做成选项，读对应技能里的字段表（refs/期待账字段表.md、refs/单元故事字段表.md）整份传给 template。换模板时删掉的字段、选项上已经填的值会跟着清掉，回包会说几处，要照实告诉作者。"""
    template_spec: Any = [field.model_dump() for field in template] if isinstance(template, list) else template
    args = {"action": action, "id": id, "title": title, "color": color, "after_id": after_id, "description": description, "template": template_spec, "rationale": rationale, "version_of": version_of}
    # 空串当没填（同别的格子，10-09 那 6 次）：template 写 "" 不是叫「」的预设，description 写 "" 不是要清掉。
    id, title, color, after_id, description = (value or None for value in (id, title, color, after_id, description))
    description = _unescaped("propose_story_line", "description", description)
    if isinstance(template_spec, str) and not template_spec.strip():
        template_spec = None
    try:
        if action not in PROPOSE_ACTIONS["propose_story_line"][1]:
            raise _invalid_action("propose_story_line", action)
        if action != "add" and not id:
            raise InvalidTarget("改名、挪动、删除故事线、改模板和作用描述都要给 id，用 list_story_lines 查")
        result = propose_story_line(
            ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, action, id, title, color, after_id, rationale,
            description=description, template=template_spec,
        )
    except InvalidTarget as exc:
        result = _proposal_error(exc)
    return ctx.deps.call("propose_story_line", args, result)


@_lists_actions("propose_card_category")
@_versionable
def propose_card_category_tool(
    ctx: RunContext[AgentDeps],
    action: Annotated[str, _choices("要做哪一种，见工具说明的 action 列表。", list(PROPOSE_ACTIONS["propose_card_category"][1]))],
    *,
    kind: Annotated[str | None, Field(description="add 用：concept 概念卡 / relation 关系卡。")] = None,
    id: Annotated[str | None, Field(description="除 add 以外都要填：分类 id（list_card_categories 查）。")] = None,
    name: Annotated[str | None, Field(description="add / rename 用：分类名，如人物、势力、师徒（卡上写的就是它）。")] = None,
    after_id: Annotated[str | None, Field(description="add / move 用：同一类里排在哪个分类后面；不填排最前。")] = None,
    rationale: Rationale,
    description: Annotated[str | None, Field(description="add / set_description 用：这个分类收哪些卡，如「书里有名有姓、会再出场的人」。")] = None,
    template: Annotated[str | None, Field(description="add / set_template 用：正文模板，一段字（不是字段表），如「出身：\n性格：\n秘密：」；给空串是去掉。")] = None,
    fields: Annotated[list[TemplateFieldArg] | None, Field(description="add / set_fields 用：字段表 [{name, type, options}]。set_fields 整份替换：同名同类型的字段、同样文字的选项原样沿用（值不丢），别的算删了重建，删掉的值跟着清掉；给 [] 是去掉全部字段。")] = None,
    version_of: VersionOf = None,
) -> dict[str, Any]:
    """提议新建、改名、挪动或删除设定卡的分类，或改分类的描述、正文模板、字段表，只记进变更清单。概念卡、关系卡各有一套分类，卡上标的是分类名。正文模板是新建这一类卡时正文先填成的那一段字；字段表定这一类卡能填哪些字段（卡上的值用 propose_card / propose_relation 的 set_fields 填）。改名时用旧名的卡跟着改；删分类只对没卡在用的分类开放；改字段表时删掉的字段、选项上已经填的值会跟着清掉，回包会说几张卡，要照实告诉作者。动手前先用 list_card_categories 看现有分类和 id。"""
    fields_spec: Any = [field.model_dump() for field in fields] if isinstance(fields, list) else fields
    args = {"action": action, "kind": kind, "id": id, "name": name, "after_id": after_id, "description": description,
            "template": template, "fields": fields_spec, "rationale": rationale, "version_of": version_of}
    # 空串当没填（同别的格子）：description / template 给空串是有意的「清掉」，只在 set_description / set_template 时才当真。
    kind, id, name, after_id = (value or None for value in (kind, id, name, after_id))
    if description == "" and action != "set_description":
        description = None
    if template == "" and action != "set_template":
        template = None
    description = _unescaped("propose_card_category", "description", description)
    template = _unescaped("propose_card_category", "template", template)
    try:
        if action not in PROPOSE_ACTIONS["propose_card_category"][1]:
            raise _invalid_action("propose_card_category", action)
        if action != "add" and not id:
            raise InvalidTarget("改名、挪动、删除分类、改描述 / 正文模板 / 字段表都要给 id，用 list_card_categories 查")
        result = propose_card_category(
            ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, action, kind, id, name, after_id, rationale,
            description=description, template=template, fields=fields_spec,
        )
    except InvalidTarget as exc:
        result = _proposal_error(exc)
    return ctx.deps.call("propose_card_category", args, result)


@_lists_actions("propose_volume")
@_versionable
def propose_volume_tool(
    ctx: RunContext[AgentDeps],
    action: Annotated[str, _choices("要做哪一种，见工具说明的 action 列表。", list(PROPOSE_ACTIONS["propose_volume"][1]))],
    *,
    id: Annotated[str | None, Field(description="除 add 以外都要填：卷 id（list_chapters 回包的 volumes 里）。")] = None,
    title: Annotated[str | None, Field(description="add / rename 用：卷名，如「卷一 · 青绫」。")] = None,
    outline: Annotated[str | None, Field(description="add 用：新卷的卷纲，可空；改已有卷的卷纲用 propose_outline。")] = None,
    after_id: Annotated[str | None, Field(description="add / move 用：排在哪一卷后面；不填排在最前。")] = None,
    rationale: Rationale,
    version_of: VersionOf = None,
) -> dict[str, Any]:
    """提议新建、改名、挪动或删除卷，只记进变更清单。卷把章分成几大段；把章移进移出卷用 propose_chapter 的 move（带 volume_id）。删卷只对空卷开放。"""
    args = {"action": action, "id": id, "title": title, "outline": outline, "after_id": after_id, "rationale": rationale, "version_of": version_of}
    id, title, outline, after_id = (value or None for value in (id, title, outline, after_id))
    outline = _unescaped("propose_volume", "outline", outline)
    try:
        if action not in PROPOSE_ACTIONS["propose_volume"][1]:
            raise _invalid_action("propose_volume", action)
        if action != "add" and not id:
            raise InvalidTarget("改名、挪动、删除卷都要给 id，卷 id 在 list_chapters 回包的 volumes 里")
        result = propose_volume(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, action, id, title, outline, after_id, rationale)
    except InvalidTarget as exc:
        result = _proposal_error(exc)
    return ctx.deps.call("propose_volume", args, result)


# 写作守则（F 单，作者 10-15）：~~只收 text、只能加一条~~，加 action。**不填 action 就是 add**：老的调法（只给 text、rationale）照旧是加一条，
# 所以 action 有默认值、写在 `*` 前面，其余可空的照 C1 写在 `*` 后面。一条只做一样：edit 只改正文、set_enabled 只改启用，给了别的动作的
# 参数就拒（说清该用哪个动作），不悄悄丢掉。
@_lists_actions("propose_writing_rule")
@_versionable
def propose_writing_rule_tool(
    ctx: RunContext[AgentDeps],
    action: Annotated[str, _choices("要做哪一种，见工具说明的 action 列表。", list(PROPOSE_ACTIONS["propose_writing_rule"][1]))] = "add",
    *,
    id: Annotated[str | None, Field(description="add 以外都要填：守则 id（read_writing_rules 查：启用的在 rules，停用的在 disabled）。")] = None,
    text: Annotated[str | None, Field(description="add / edit 用：守则原文，一句话说清怎么写或不许怎么写；edit 时是改完的整条。")] = None,
    enabled: Annotated[bool | None, Field(description="set_enabled 用：true 启用、false 停用。")] = None,
    # 取值挂在每一项上（`list[Annotated[str, …enum…]]`，同 `read_card` 的 `include`）：enum 落在 anyOf 里 array 那一支的 items 里。
    # ~~`json_schema_extra={"items": …}` 挂在整个参数上~~：`list[str] | None` 生成的是 anyOf，那样写最外层多出一个 `items`、却没有 `type: array`，
    # 中转转成 Gemini 的 function_declarations 时整份请求 400（作者 11-21 撞上，单子 order-gemini-schema）。照旧不用 `Literal`（见 `_choices`）。
    scope: Annotated[list[Annotated[str, Field(json_schema_extra={"enum": list(RULE_SCOPES)})]] | None, Field(
        description="add / set_scope 用：适用范围，多选——text 正文；outline 大纲（卷纲、章纲、节拍）；plan 故事计划（故事线、计划节点、时间轴）；"
                    "setting 设定（设定卡、关系卡、参考资料）。add 不给是全部；set_scope 是改完的整份，给 [] 改回全部。",
    )] = None,
    rationale: Rationale,
    version_of: VersionOf = None,
) -> dict[str, Any]:
    """提议给全书加一条写作守则（人称、用词、禁忌这类全书都要守的规矩），或改正文、停用 / 启用、改适用范围、删掉一条，只记进变更清单。停用的守则不进开场清单、不用照做，但还留在书里，要用时 set_enabled 启用回来；适用范围只勾了某几类的，只在写那几类内容时照做。"""
    args = {"action": action, "id": id, "text": text, "enabled": enabled, "scope": scope, "rationale": rationale, "version_of": version_of}
    action = action or "add"
    id, text = (value or None for value in (id, text))
    text = _unescaped("propose_writing_rule", "text", text)
    package, thread_id, round_id = ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id
    try:
        if action not in PROPOSE_ACTIONS["propose_writing_rule"][1]:
            raise _invalid_action("propose_writing_rule", action)
        if action == "add":
            if id is not None:
                raise InvalidTarget("新增守则不接受 id：id 由系统给；要改已有的守则用 edit")
            if enabled is not None:
                raise InvalidTarget("新增守则不填 enabled：新守则一律启用；要停用一条已有的守则用 set_enabled")
            if text is None or not text.strip():
                raise InvalidTarget("守则正文不能为空：text 写一句话说清要怎么写或不许怎么写")
            result = propose_writing_rule(package, thread_id, round_id, text, rationale, scope)
        else:
            if id is None:
                raise InvalidTarget(f"{action} 要填 id：守则 id 用 read_writing_rules 查，启用的在 rules 里、停用的在 disabled 里")
            if scope is not None and action != "set_scope":
                raise InvalidTarget(f"{action} 不填 scope；改适用范围用 set_scope，一条只做一样")
            if action == "set_scope":
                if text is not None or enabled is not None:
                    raise InvalidTarget("set_scope 只改适用范围，不填 text、enabled；一条只做一样")
                if scope is None:
                    raise InvalidTarget("set_scope 要填 scope：改完之后的整份适用范围，给 [] 是改回全部")
                result = propose_writing_rule_set_scope(package, thread_id, round_id, id, scope, rationale)
            elif action == "edit":
                if enabled is not None:
                    raise InvalidTarget("edit 只改正文，不填 enabled；停用、启用用 set_enabled，一条只做一样")
                if text is None:
                    raise InvalidTarget("edit 要填 text：改完之后的整条守则")
                result = propose_writing_rule_edit(package, thread_id, round_id, id, text, rationale)
            elif action == "set_enabled":
                if text is not None:
                    raise InvalidTarget("set_enabled 只改启用，不填 text；改正文用 edit，一条只做一样")
                if enabled is None:
                    raise InvalidTarget("set_enabled 要填 enabled：true 是启用、false 是停用")
                result = propose_writing_rule_set_enabled(package, thread_id, round_id, id, enabled, rationale)
            else:
                if text is not None or enabled is not None:
                    raise InvalidTarget("remove 只要 id，不填 text、enabled")
                result = propose_writing_rule_remove(package, thread_id, round_id, id, rationale)
    except InvalidTarget as exc:
        result = _proposal_error(exc)
    return ctx.deps.call("propose_writing_rule", args, result)


@_versionable
def propose_work_title_tool(
    ctx: RunContext[AgentDeps],
    title: Annotated[str, Field(description="改完之后的整个书名。")],
    rationale: Rationale,
    version_of: VersionOf = None,
) -> dict[str, Any]:
    """提议改这本书的书名，只记进变更清单，作者采纳后才改。书名要和现在的不一样；回包里写着现在的书名和改成的书名。改卷名、章名用 propose_volume / propose_chapter 的 rename。"""
    args = {"title": title, "rationale": rationale, "version_of": version_of}
    try:
        result = propose_work_title(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, title or "", rationale)
    except InvalidTarget as exc:
        result = _proposal_error(exc)
    return ctx.deps.call("propose_work_title", args, result)


@_lists_actions("propose_chapter_structure")
@_versionable
def propose_chapter_structure_tool(
    ctx: RunContext[AgentDeps],
    action: Annotated[str, _choices("要做哪一种，见工具说明的 action 列表。", list(PROPOSE_ACTIONS["propose_chapter_structure"][1]))],
    ids: Annotated[list[str], Field(description="split：只放要拆的那一章的 id；merge：放至少两个相邻章的 id，按先后排。")],
    *,
    split_at_text: Annotated[str | None, Field(description="split 用：正文里恰好出现一次、从段首开始的原文，新章从这里开始。")] = None,
    new_title: Annotated[str | None, Field(description="split 用：拆出来那一章的章名。")] = None,
    keep_id: Annotated[str | None, Field(description="merge 用：留下哪一章（要在 ids 里），章名和位置用它的。")] = None,
    rationale: Rationale,
    version_of: VersionOf = None,
) -> dict[str, Any]:
    """提议拆章或合章，只记进变更清单；节拍和计划节点对正文的引用会跟着调整。"""
    args = {"action": action, "ids": ids, "split_at_text": split_at_text, "new_title": new_title, "keep_id": keep_id, "rationale": rationale, "version_of": version_of}
    split_at_text, new_title, keep_id = (value or None for value in (split_at_text, new_title, keep_id))
    split_at_text = _unescaped("propose_chapter_structure", "split_at_text", split_at_text)
    blocked = _no_chapters(ctx, "propose", *(ids or [])) if action in PROPOSE_ACTIONS["propose_chapter_structure"][1] else None
    if blocked is not None:
        return ctx.deps.call("propose_chapter_structure", args, blocked)
    try:
        if action == "split":
            if len(ids) != 1 or split_at_text is None or new_title is None:
                raise InvalidTarget("拆章必须提供一个 id、split_at_text 和 new_title")
            result = propose_chapter_split(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, ids[0], split_at_text, new_title, rationale)
        elif action == "merge":
            if len(ids) < 2 or keep_id is None:
                raise InvalidTarget("合章必须提供至少两个 ids 和 keep_id")
            result = propose_chapter_merge(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, ids, keep_id, rationale)
        else:
            raise _invalid_action("propose_chapter_structure", action)
    except InvalidTarget as exc:
        result = _proposal_error(exc)
    return ctx.deps.call("propose_chapter_structure", args, result)


# 改节拍一格的那三个 action（H 单）：action -> (节拍上那一格, 工具参数, 缺了怎么说)。
_BEAT_FIELD_ACTIONS: dict[str, tuple[str, str, str]] = {
    "rename": ("title", "title", "改节拍标题"),
    "set_color": ("color", "color", "改节拍颜色"),
    "set_tail_following": ("tailFollowing", "tail_following", "开关接着写"),
}


@_lists_actions("propose_beat")
@_versionable
def propose_beat_tool(
    ctx: RunContext[AgentDeps],
    action: Annotated[str, _choices("要做哪一种：add 新增节拍；move 挪位置（只对没定范围的节拍）；set_range 改它覆盖的正文范围；remove 删掉；rename 改标题；set_color 改颜色；set_tail_following 开关接着写。", list(PROPOSE_ACTIONS["propose_beat"][1]))],
    *,
    id: Annotated[str | None, Field(description="除 add 以外都要填：节拍 id。")] = None,
    chapter_id: Annotated[str | None, Field(description="add 用：节拍所在的章 id。")] = None,
    after_id: Annotated[str | None, Field(description="add / move 用：排在同一章哪个已有节拍后面（本轮刚提、还没采纳的填不了）；不填排最前。有范围的节拍按它在正文里的位置排，move 只对没定范围的节拍有用；要调有范围节拍的先后，用 set_range 改它的范围。一次划整章时新节拍都不填。")] = None,
    title: Annotated[str | None, Field(description="add / rename 用：节拍标题，一句话说清这一段起什么作用；rename 时是改完的整个标题。")] = None,
    range_text: Annotated[str | None, Field(description="add / set_range 用：节拍覆盖的正文原文，从第一段段首抄到最后一段段尾，在这一章里恰好出现一次。一次划整章时按正文先后提：相邻两个节拍首尾相接，中间不留没有归属的段落；第一个节拍从这一章第一段开始，最后一个到这一章最后一段结束。set_range 给 null 是清掉范围；add 可不填，但划整章时每个都要填。")] = None,
    color: Annotated[str | None, Field(description="add / set_color 用：#RRGGBB；add 不填就随机挑一个这一章没用过的。")] = None,
    tail_following: Annotated[bool | None, Field(description="add / set_tail_following 用：为真时作者接着往下写的正文自动算进这个节拍（只对这一章最后一个有范围的节拍开放）；add 不填为假。")] = None,
    rationale: Rationale,
    version_of: VersionOf = None,
) -> dict[str, Any]:
    """提议新增、移动、改范围、删除节拍，或改节拍的标题、颜色、接着写，只记进变更清单。节拍是一章里的节奏段落，每个标出一段连续的正文。提了范围以后，这一章要是还有空着或重叠的段落，回包会提醒第几段，照着补齐。rename、set_color、set_tail_following 一条只改一格。"""
    args = {"action": action, "id": id, "chapter_id": chapter_id, "after_id": after_id, "title": title, "range_text": range_text, "color": color, "tail_following": tail_following, "rationale": rationale, "version_of": version_of}
    id, chapter_id, after_id, title, range_text, color = (value or None for value in (id, chapter_id, after_id, title, range_text, color))
    range_text = _unescaped("propose_beat", "range_text", range_text)
    # 节拍挂在章上：书里没有章，四种都没有目标。
    blocked = _no_chapters(ctx, "propose", chapter_id) if action in PROPOSE_ACTIONS["propose_beat"][1] else None
    if blocked is not None:
        return ctx.deps.call("propose_beat", args, blocked)
    try:
        if action == "add":
            if id is not None:
                raise InvalidTarget("新增节拍不接受 id")
            if chapter_id is None or title is None:
                raise InvalidTarget("新增节拍必须提供 chapter_id 和 title")
            result = propose_beat_add(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, chapter_id, after_id, title, range_text, color, bool(tail_following), rationale)
        elif action == "move":
            if id is None:
                raise InvalidTarget("移动节拍必须提供 id")
            result = propose_beat_move(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, after_id, rationale)
        elif action == "set_range":
            if id is None:
                raise InvalidTarget("修改节拍范围必须提供 id")
            result = propose_beat_range(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, range_text, rationale)
        elif action == "remove":
            if id is None:
                raise InvalidTarget("删除节拍必须提供 id")
            result = propose_beat_remove(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, rationale)
        elif action in _BEAT_FIELD_ACTIONS:
            # 改标题 / 颜色 / 接着写（H 单）：一条只改一格，记成 `beat.fields`。
            cell, param, needed = _BEAT_FIELD_ACTIONS[action]
            value = {"title": title, "color": color, "tail_following": tail_following}[param]
            if id is None:
                raise InvalidTarget(f"{needed}必须提供 id（节拍 id，用 read_chapter 查）")
            if value is None:
                raise InvalidTarget(f"{needed}必须提供 {param}")
            result = propose_beat_fields(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, cell, value, rationale)
        else:
            raise _invalid_action("propose_beat", action)
    except InvalidTarget as exc:
        result = _proposal_error(exc)
    return ctx.deps.call("propose_beat", args, result)


@_lists_actions("propose_beat_structure")
@_versionable
def propose_beat_structure_tool(
    ctx: RunContext[AgentDeps],
    action: Annotated[str, _choices("要做哪一种，见工具说明的 action 列表。", list(PROPOSE_ACTIONS["propose_beat_structure"][1]))],
    ids: Annotated[list[str], Field(description="split：只放要拆的那一个节拍 id；merge：放至少两个相邻节拍的 id，按先后排。")],
    *,
    split_at_text: Annotated[str | None, Field(description="split 用：这个节拍里恰好出现一次、从段首开始的原文，新节拍从这里开始。")] = None,
    new_title: Annotated[str | None, Field(description="split 用：拆出来那个节拍的标题。")] = None,
    keep_id: Annotated[str | None, Field(description="merge 用：合并后留下哪个节拍（节拍 id，必须在 ids 里）。")] = None,
    rationale: Rationale,
    version_of: VersionOf = None,
) -> dict[str, Any]:
    """提议拆节拍或合节拍，只记进变更清单。"""
    args = {"action": action, "ids": ids, "split_at_text": split_at_text, "new_title": new_title, "keep_id": keep_id, "rationale": rationale, "version_of": version_of}
    split_at_text, new_title, keep_id = (value or None for value in (split_at_text, new_title, keep_id))
    split_at_text = _unescaped("propose_beat_structure", "split_at_text", split_at_text)
    blocked = _no_chapters(ctx, "propose") if action in PROPOSE_ACTIONS["propose_beat_structure"][1] else None
    if blocked is not None:
        return ctx.deps.call("propose_beat_structure", args, blocked)
    try:
        if action == "split":
            if len(ids) != 1 or split_at_text is None or new_title is None:
                raise InvalidTarget("拆节拍必须提供一个 id、split_at_text 和 new_title")
            result = propose_beat_split(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, ids[0], split_at_text, new_title, rationale)
        elif action == "merge":
            if len(ids) < 2 or keep_id is None:
                raise InvalidTarget("合节拍必须提供至少两个 ids 和 keep_id")
            result = propose_beat_merge(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, ids, keep_id, rationale)
        else:
            raise _invalid_action("propose_beat_structure", action)
    except InvalidTarget as exc:
        result = _proposal_error(exc)
    return ctx.deps.call("propose_beat_structure", args, result)


def _note_section_miss(result: dict[str, Any], key: str, section: dict[str, Any], said_in: str) -> None:
    """`read_card` 里各版 / 别名那一样自己没读到（卡找不到、要看的时间点查不到）时，把它那一句放进 `key` 那一格（单子 order-be-field-changes）。

    ~~只取列表、没读到就是空表~~：只要各版或只要别名时，模型分不出「没这张卡 / 这个时间点不对」和「这张卡没有改版 / 没有别名」。
    卡面那一份（current）已经说了找不到（`found` 为假，带候选）就不再重复。格名带 `_note`，同 `relations_note` 那一套；
    ~~照读卡那一份放进 `found` / `message`~~：带 current 时卡面找得到、只是各版里某个时间点查不到，那两格会被冲掉。
    """
    if section.get("found") is False and result.get("found") is not False:
        result[key] = str(section.get(said_in) or "没读到")


def read_card_tool(
    ctx: RunContext[AgentDeps],
    id: Annotated[str, Field(description="设定卡 id（概念卡或关系卡）；给不出 id 时可以给准确的卡名。")],
    at: Annotated[str, Field(description='按哪一刻读：时间点 id、"now"（此刻）或 "origin"（故事开始前）；同一张卡不同时刻的描述可能不同。')],
    include: Annotated[list[Annotated[str, Field(json_schema_extra={"enum": ["current", "versions", "appearances", "aliases_terms"]})]] | None, Field(description=f"要读哪几样，可多选：current 这一刻的描述和在场状态（不填就是它）；versions 历次改版和字段值变化（field_changes：那一刻起写了哪几格、写成什么，空值是清掉）；appearances 正文出场（按故事先后最多列 {APPEARANCE_LIMIT} 处；total 一共几处，first / latest 是此刻之前最早 / 最近一次，按全部出场算）；aliases_terms 别名。各版、各处带 status：before_now 此刻之前（初始那一份也算）、now 就在此刻、after_now 此刻之后（还没发生，不当成现状用）、now_unset 此刻空着。")] = None,
    version_at_ids: Annotated[list[str] | None, Field(description="include 含 versions 时只看这几个时间点的版本；不填看全部。")] = None,
) -> dict[str, Any]:
    """读一张设定卡：某一刻的描述、分类（关系卡另有线上的字）、历次改版、正文出场、别名，按 include 组合。回包总带 now（此刻），带 current 时 at 是读的那一刻；那一刻还没有的关系、还没登场的卡不列，只说有几条。按此刻之后的时刻读到的样子正文里还没发生：标 after_now 的各版、字段变化也是，不当成现状写进正文、提议。"""
    includes = ["current"] if include is None else include
    allowed = {"current", "versions", "appearances", "aliases_terms"}
    result: dict[str, Any]
    if not set(includes) <= allowed:
        result = {"error": "invalid_target", "message": "read_card include 只能包含 current、versions、appearances、aliases_terms"}
    else:
        # 此刻总给（单子 order-be-versions-now，EXP-BATCH10 单 28 · R9）：~~只有带 current 时才有（`read_setting_card` 带进来的）~~——只带 versions
        # 时模型拿到各版却不知道此刻是哪一刻。形状同 current 那一份（`_now`），带 current 时那一份照样盖上来，是同一个。
        result = _now(ctx.deps.work, ctx.deps.now_time_id)
        if "current" in includes:
            # "now" 换成此刻，同 propose_card（C1 派单 1.4）：~~原样传进去~~，"now" 被当成一个不存在的时间点，投影落到初始那一版。
            # "origin" 换成 None：读卡那一侧拿 None 当初始，字面的 "origin" 会被标成「⚠ 查不到这个时间点」。
            resolved_at = resolve_at_alias(at, ctx.deps.now_time_id)
            # 读的那一刻和真的此刻分开交（单子 order-be-no-spoilers）：回包 now 是此刻、at 是读的那一刻；~~读别的时刻时把那一刻报成此刻~~。
            current = read_setting_card(ctx.deps.work, id, None if resolved_at == "origin" else resolved_at,
                                        package=ctx.deps.package, thread_id=ctx.deps.thread_id, now_time_id=ctx.deps.now_time_id)
            if "versions" not in includes:
                current.pop("versions", None)
            result.update(current)
        if "versions" in includes:
            read_versions = read_card_versions(ctx.deps.work, id, version_at_ids, ctx.deps.now_time_id)
            result["versions"] = read_versions.get("versions", [])
            # 字段值在各时间点的变化（单子 order-be-field-changes）：~~只抄 versions 和锁定两格~~——`read_card_versions` 交回的
            # `field_changes` 从来没交给模型，读各版看不到「某一刻起境界：金丹」这种变化，前端「过程」那一行也画不出。格名照它那一份。
            result["field_changes"] = read_versions.get("field_changes", [])
            # 锁定（作者 10-21）：只读各版、没读 current 的，整张卡锁着的标记也带上（读 current 的那一份里已经有）。
            result.update({key: read_versions[key] for key in ("locked", "locked_note") if key in read_versions})
            _note_section_miss(result, "versions_note", read_versions, "message")
        if "appearances" in includes:
            result["appearances"] = _read_appearances_result(ctx, id, at)
        if "aliases_terms" in includes:
            # 取 `aliases`（单子 order-be-aliases-terms）：~~`.get("terms", [])`~~——10-06 删称谓以后 `read_aliases_terms` 回包里没有 `terms`，
            # 这一格一直是空表，模型一个别名也拿不到（卡面那一份 `read_setting_card` 里也没有别名，带 current 也一样）。
            # 格名照旧叫 `aliases_terms`：同 versions / appearances，include 里那一样读到的就放在同名那一格。
            read_aliases = read_aliases_terms(ctx.deps.work, id, at, ctx.deps.now_time_id)
            result["aliases_terms"] = read_aliases.get("aliases", [])
            _note_section_miss(result, "aliases_terms_note", read_aliases, "reason")
    args = {"id": id, "at": at, "include": includes, "version_at_ids": version_at_ids}
    return ctx.deps.call("read_card", args, result)


CHAPTER_CATALOG_DEFAULT_LIMIT = 50
CHAPTER_CATALOG_MAX_LIMIT = 100


def _search_truncation_note(result: dict[str, Any], limit: int) -> tuple[int, bool, str]:
    raw_remaining = result.get("remaining")
    raw_total = result.get("total")
    returned = len(result.get("hits", []))
    if isinstance(raw_remaining, int) and not isinstance(raw_remaining, bool) and raw_remaining > 0:
        remaining = raw_remaining
        exact = result.get("remaining_exact") is not False
    elif isinstance(raw_total, int) and not isinstance(raw_total, bool) and raw_total > returned:
        remaining = raw_total - returned
        exact = True
    else:
        remaining = 1
        exact = False
    qualifier = "" if exact else "至少 "
    note = (
        f"还有 {qualifier}{remaining} 条命中未返回；可提高 limit（当前为 {limit}）或换关键词、"
        "缩小 chapter_ids 范围继续检索；不能把当前结果当成全书完整命中。"
    )
    return remaining, exact, note


def search_manuscript_tool(
    ctx: RunContext[AgentDeps],
    query: Annotated[str, Field(description="要找的词；空格隔开几个词表示同一段里都要有。")],
    mode: Annotated[str, _choices("只有 keyword 一种，可以不填。", list(SEARCH_MODES))] = "keyword",
    chapter_ids: Annotated[list[str] | None, Field(description="只在这几章里找（章 id）；不填找全书。")] = None,
    limit: Annotated[int, Field(description="最多回几条命中，默认 8。")] = 8,
) -> dict[str, Any]:
    """按关键词找正文段落（一个换行一段，同 read_chapter）：一段含这个词算一条；空格隔开几个词时同一段里都要有。三个字以上的词走全文索引、按相关度排（order: relevance）；一两个字的逐段比字面、按书序排（order: book）。回包 mode 是 fulltext，索引用不了时是 substring（fallback_reason 说为什么），找到的段一样。每条带 paragraph_no（第几段，1 起，同 propose_text_change）和 read_from / read_to（原样填进 read_chapter 的 paragraph_start / paragraph_end 读全文）；paragraph 是命中那一段，before / after 是前后各一段，太长会截短、截处写「…」。truncated 为真说明还有没回来的：照提示提高 limit、换词或缩小章节范围，不能把这一页当成全书。time 是那一章的故事时间（推不出是「未标注」）；比此刻晚的章里写了也还没发生。找某人以前怎么说话、某种场面怎么写用 find_style_examples。"""
    args = {"query": query, "mode": mode, "chapter_ids": chapter_ids, "limit": limit}
    # ~~semantic 按意思找（语义索引用不了时退回关键词）~~：作者 10-26 定删掉嵌入模型（第 2f 步）。`mode` 这一格留着、只认 keyword：老对话的历史里
    # 模型照着从前的调用传 mode，整格拿掉的话每一次都是参数校验失败（连错几次整轮中断，见 `_choices`）；传 semantic 由这里说一句为什么。
    if mode == "keyword":
        # `mode` 由 `search_text` 照实说（fulltext / substring，第 2c 步）：~~一律盖成 "keyword"~~，那样全文索引用不了、退回逐段子串时模型看不出来。
        result = search_text(ctx.deps.work, query, ctx.deps.now_time_id, chapter_ids, limit, package=ctx.deps.package, thread_id=ctx.deps.thread_id)
    else:
        result = {"error": "invalid_target", "message": "搜索 mode 只有 keyword（按字面找），可以不填；semantic 那一档已经删了，换成关键词，或者用 find_style_examples 按人物 / 场面找。"}
    if result.get("truncated") is True:
        remaining, exact, note = _search_truncation_note(result, limit)
        result = {
            **result,
            "remaining": remaining,
            "remaining_exact": exact,
            "truncation_note": note,
        }
    return ctx.deps.call("search_manuscript", args, result)


def list_chapters_tool(
    ctx: RunContext[AgentDeps],
    volume_id: Annotated[str | None, Field(description="只列这一卷（卷 id）；不填列全书。")] = None,
    offset: Annotated[int, Field(description="从第几章列起，0 起；翻页照回包的 next_offset 填。")] = 0,
    limit: Annotated[int, Field(description="这一页最多列几章，1 到 100，默认 50。")] = CHAPTER_CATALOG_DEFAULT_LIMIT,
) -> dict[str, Any]:
    """按卷序和章序分页列出章节目录：每章的 id、所在卷、字数、状态（草稿 / 定稿 / 已发布，作者标的）、有没有章纲。回包的 volumes 是全书每一卷（空卷也在）：id、卷名、几章、卷纲。回包 truncated 为真时照 pagination_note 翻页。"""
    args = {"volume_id": volume_id, "offset": offset, "limit": limit}
    if not isinstance(offset, int) or isinstance(offset, bool) or offset < 0:
        result: dict[str, Any] = {"error": "invalid_target", "message": "章节目录 offset 必须是非负整数"}
    elif not isinstance(limit, int) or isinstance(limit, bool) or not 1 <= limit <= CHAPTER_CATALOG_MAX_LIMIT:
        result = {
            "error": "invalid_target",
            "message": f"章节目录 limit 必须是 1 到 {CHAPTER_CATALOG_MAX_LIMIT} 的整数",
        }
    elif volume_id is not None and volume_id not in {
        str(volume.get("id")) for volume in ctx.deps.work.get("volumes", [])
    }:
        # 认不出的卷不回一页空目录：那会让模型以为「这一卷没有章」。说清楚认不出、怎么看全书。还没采纳的新卷说清它在清单里
        # （`pending_read_message`），不然模型会以为卷没提成、再提一遍。
        pending = pending_add(ctx.deps.package, "volume", volume_id)
        result = {
            "error": "invalid_target",
            "message": pending_read_message(pending, "volume", "列不出它的章") if pending is not None
            else f"没有 id 为 {volume_id} 的卷；不传 volume_id 可以列全书目录。",
        }
    else:
        volumes = {
            str(volume.get("id")): volume
            for volume in ctx.deps.work.get("volumes", [])
        }

        def narrative_key(chapter: dict[str, Any]) -> tuple[int, int, str, int, str]:
            chapter_volume_id = str(chapter.get("volumeId"))
            volume = volumes.get(chapter_volume_id)
            if volume is None:
                return (1, 0, "", int(chapter.get("position", 0)), str(chapter.get("id")))
            return (
                0,
                int(volume.get("position", 0)),
                chapter_volume_id,
                int(chapter.get("position", 0)),
                str(chapter.get("id")),
            )

        chapters = [
            chapter
            for chapter in ctx.deps.work.get("chapters", [])
            if volume_id is None or str(chapter.get("volumeId")) == volume_id
        ]
        chapters.sort(key=narrative_key)
        selected = chapters[offset:offset + limit]
        # 锁定（作者 10-21）：锁着的章、卷带上「定版，只读」（`LockState.mark`）；没锁的一个字不加。
        locks = LockState(ctx.deps.work)
        items = []
        for chapter in selected:
            chapter_volume_id = chapter.get("volumeId")
            volume = volumes.get(str(chapter_volume_id))
            items.append({
                "id": str(chapter.get("id")),
                "title": str(chapter.get("title", "")),
                "volume_id": chapter_volume_id,
                "volume_title": str(volume.get("title", "")) if volume is not None else None,
                "position": chapter.get("position"),
                "word_count": chapter.get("wordCount"),
                # 章节状态（CHAPTERSTATE）：作者标的那一档，给的是屏幕上那个字。只读：没有哪个工具改它，也没有这一类提议。
                "status": CHAPTER_STATUS_LABEL.get(str(chapter.get("status", "draft")), CHAPTER_STATUS_LABEL["draft"]),
                "has_outline": bool(str(chapter.get("outline", "")).strip()),
                **locks.mark("chapter", chapter.get("id")),
            })
        total = len(chapters)
        consumed = offset + len(items)
        remaining = max(0, total - consumed)
        next_offset = consumed if remaining > 0 else None
        if next_offset is not None:
            pagination_note = (
                f"还有 {remaining} 章未返回；请用 offset={next_offset}、limit={limit} "
                "再调用 list_chapters。"
            )
        elif offset >= total > 0:
            pagination_note = f"没有更多章节；当前范围共 {total} 章。"
        else:
            pagination_note = f"已返回当前范围全部 {total} 章。"
        # Every volume, even an empty one: a volume with no chapter never shows up in `items`,
        # and its id is what propose_volume / propose_outline / propose_chapter move need.
        volume_rows = sorted(ctx.deps.work.get("volumes", []), key=lambda volume: int(volume.get("position", 0)))
        result = {
            "items": items,
            "volumes": [
                {
                    "id": str(volume.get("id")),
                    "title": str(volume.get("title", "")),
                    "chapter_count": sum(1 for chapter in ctx.deps.work.get("chapters", []) if chapter.get("volumeId") == volume.get("id")),
                    "outline": str(volume.get("outline", "")),
                    **locks.mark("volume", volume.get("id")),
                }
                for volume in volume_rows
            ],
            "total": total,
            "offset": offset,
            "limit": limit,
            "remaining": remaining,
            "next_offset": next_offset,
            "truncated": next_offset is not None,
            "pagination_note": pagination_note,
        }
        # 全书一章都没有：目录照样回空（不是错），再说一句现在能做什么——同 list_story_lines 没有线时那一句。
        if not ctx.deps.work.get("chapters"):
            result["message"] = NO_CHAPTERS_MESSAGE
    return ctx.deps.call("list_chapters", args, result)























def list_card_categories_tool(ctx: RunContext[AgentDeps]) -> dict[str, Any]:
    """列出设定卡的分类：概念卡、关系卡各有哪些分类，每个分类的描述、正文模板全文、字段（名字、类型 text 任意值 / single 单选 / multi 多选、选项文字）、几张卡在用，外加各有几张未分类。新建设定卡、换分类、填字段值之前先看：沿用已有的分类名；分类有模板而你没写正文时，记进清单会照模板填上；字段名和选项文字一字不差。"""
    return ctx.deps.call("list_card_categories", {}, list_card_categories(ctx.deps.work))


def list_story_lines_tool(ctx: RunContext[AgentDeps]) -> dict[str, Any]:
    """列出全书的故事线：id、标题、作用描述（description）、节点模板（template：字段名、类型 text 任意值 / single 单选 / multi 多选、选项文字）、计划节点数，每条线最上层的节点按先后排（有模板的带字段值 fields；再往下用 read_plan_node 读）。这条对话里刚提议、还没采纳的新线、新节点标着待定，提议要删的标着待删除（pending_removal）。新增计划节点的 line_id 从这里取，不是章 id；节点的 fields 照这里的模板，字段名和选项文字一字不差。"""
    return ctx.deps.call("list_story_lines", {}, list_story_lines(ctx.deps.work, ctx.deps.package, ctx.deps.thread_id))


@_lists_actions("propose_material")
@_versionable
def propose_material_tool(
    ctx: RunContext[AgentDeps],
    action: Annotated[str, _choices("要做哪一种，见工具说明的 action 列表。", list(PROPOSE_ACTIONS["propose_material"][1]))],
    *,
    id: Annotated[str | None, Field(description="edit / move / remove 用：参考资料 id（read_material 查）。")] = None,
    title: Annotated[str | None, Field(description="add / edit 用：标题；edit 不改就不填。")] = None,
    body: Annotated[str | None, Field(description="参考资料的正文。edit 时不改就不填。")] = None,
    use_when: Annotated[str | None, Field(description="什么时候拿出来参考，一句话，如「写到北衙内库时」；edit 不改就不填。")] = None,
    after_id: Annotated[str | None, Field(description="add / move 用：排在哪份后面；不填放最前。")] = None,
    rationale: Rationale,
    version_of: VersionOf = None,
) -> dict[str, Any]:
    """新增或编辑参考资料，也能挪位置、删掉一份，只记进变更清单。参考资料是不随故事时间变化的写作参考；随时间变化的人物、地点、物件、势力和关系是设定卡。"""
    args = {"action": action, "id": id, "title": title, "body": body, "use_when": use_when, "after_id": after_id, "rationale": rationale, "version_of": version_of}
    id, title, body, use_when, after_id = (value or None for value in (id, title, body, use_when, after_id))
    body = _unescaped("propose_material", "body", body)
    package, thread_id, round_id = ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id
    try:
        if action == "add":
            if id is not None:
                raise InvalidTarget("新增参考资料不接受 id")
            if title is None or body is None or use_when is None:
                raise InvalidTarget("新增参考资料需要 title、body、use_when")
            result = propose_material_add(package, thread_id, round_id, title, body, use_when, after_id, rationale)
        elif action == "edit":
            if id is None:
                raise InvalidTarget("编辑参考资料必须提供 id")
            result = propose_material_edit(package, thread_id, round_id, id, body, use_when, rationale, title=title)
        elif action == "move":
            if id is None:
                raise InvalidTarget("挪参考资料必须提供 id，用 read_material 查")
            result = propose_material_move(package, thread_id, round_id, id, after_id, rationale)
        elif action == "remove":
            if id is None:
                raise InvalidTarget("删参考资料必须提供 id，用 read_material 查")
            result = propose_material_remove(package, thread_id, round_id, id, rationale)
        else:
            raise _invalid_action("propose_material", action)
    except InvalidTarget as exc:
        result = {"error": "invalid_target", "message": str(exc)}
    return ctx.deps.call("propose_material", args, result)


# 笔记那几样要一个 id 的：哪一种 action 的 id 是笔记、哪一种是文件夹，缺了怎么说。
_NOTE_ID_NEEDED: dict[str, str] = {
    "edit": "改笔记正文要给 id（笔记 id）", "move": "挪笔记要给 id（笔记 id）", "remove": "删笔记要给 id（笔记 id）",
    "rename_folder": "给文件夹改名要给 id（文件夹 id）", "move_folder": "挪文件夹要给 id（文件夹 id）",
    "remove_folder": "删文件夹要给 id（文件夹 id）",
}


@_lists_actions("propose_note")
@_versionable
def propose_note_tool(
    ctx: RunContext[AgentDeps],
    action: Annotated[str, _choices(
        "要做哪一种，见工具说明的 action 列表。",
        list(PROPOSE_ACTIONS["propose_note"][1]),
    )],
    *,
    id: Annotated[str | None, Field(description="edit / move / remove 用笔记 id；rename_folder / move_folder / remove_folder 用文件夹 id（read_note 不填参数查）。")] = None,
    body: Annotated[str | None, Field(description="add / edit 用：整段正文，第一行就是标题；edit 整段替换。")] = None,
    folder_id: Annotated[str | None, Field(description="add / move 用：放进哪个文件夹；不填是最外层。")] = None,
    title: Annotated[str | None, Field(description="add_folder / rename_folder 用：文件夹的名字。")] = None,
    parent_id: Annotated[str | None, Field(description="add_folder / move_folder 用：挂在哪个文件夹下；不填是最外层。")] = None,
    rationale: Rationale,
    version_of: VersionOf = None,
) -> dict[str, Any]:
    """提议新建、改、挪、删作者的笔记，或新建、改名、挪、删笔记文件夹，只记进变更清单。笔记是作者的草稿本（想法、待办、摘抄），正文第一行就是标题，不是设定也不是正文。放进 / 挪进文件夹、挪文件夹之前，先用 read_note 不填参数看有哪些文件夹；改正文之前先读这一条现在的正文。删文件夹只对空文件夹开放。"""
    args = {"action": action, "id": id, "body": body, "folder_id": folder_id, "title": title, "parent_id": parent_id, "rationale": rationale, "version_of": version_of}
    # 空串当没填（同别的 propose_*）：folder_id / parent_id 写 "" 就是最外层。
    id, body, folder_id, title, parent_id = (value or None for value in (id, body, folder_id, title, parent_id))
    body = _unescaped("propose_note", "body", body)
    package, thread_id, round_id = ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id
    try:
        if action not in PROPOSE_ACTIONS["propose_note"][1]:
            raise _invalid_action("propose_note", action)
        if action in {"add", "add_folder"} and id is not None:
            raise InvalidTarget("新建笔记、新建文件夹不接受 id：id 由系统给")
        if action in _NOTE_ID_NEEDED and id is None:
            raise InvalidTarget(f"{_NOTE_ID_NEEDED[action]}，用 read_note 不填参数查")
        if action in {"add", "edit"} and body is None:
            raise InvalidTarget("新建笔记、改笔记正文要给 body：整段正文，第一行就是标题")
        if action in {"add_folder", "rename_folder"} and title is None:
            raise InvalidTarget("新建文件夹、给文件夹改名要给 title：文件夹的名字")
        if action == "add":
            result = propose_note_add(package, thread_id, round_id, cast(str, body), folder_id, rationale)
        elif action == "edit":
            result = propose_note_edit(package, thread_id, round_id, cast(str, id), cast(str, body), rationale)
        elif action == "move":
            result = propose_note_move(package, thread_id, round_id, cast(str, id), folder_id, rationale)
        elif action == "remove":
            result = propose_note_remove(package, thread_id, round_id, cast(str, id), rationale)
        elif action == "add_folder":
            result = propose_note_folder_add(package, thread_id, round_id, cast(str, title), parent_id, rationale)
        elif action == "rename_folder":
            result = propose_note_folder_rename(package, thread_id, round_id, cast(str, id), cast(str, title), rationale)
        elif action == "move_folder":
            result = propose_note_folder_move(package, thread_id, round_id, cast(str, id), parent_id, rationale)
        else:
            result = propose_note_folder_remove(package, thread_id, round_id, cast(str, id), rationale)
    except InvalidTarget as exc:
        result = _proposal_error(exc)
    return ctx.deps.call("propose_note", args, result)

@_lists_actions("propose_text_change")
@_versionable
def propose_text_change_tool(
    ctx: RunContext[AgentDeps],
    chapter_id: Annotated[str, Field(description="要改的那一章的 id。")],
    action: Annotated[str, _choices("要做哪一种，见工具说明的 action 列表。", list(PROPOSE_ACTIONS["propose_text_change"][1]))],
    new_text: Annotated[str, Field(description="改完之后的文字：insert_after 是插进去的段落，replace_range / replace_exact 是换进去的，delete_range 填空串。段落之间换一行分开、不用空行（段间空不空行照这一章原来的样子自动排）；不带行首的 [N]。")],
    rationale: Rationale,
    after_paragraph: Annotated[int | None, Field(description="insert_after 用：插在第几段后，1 起；0 是插在最前。")] = None,
    from_paragraph: Annotated[int | None, Field(description="replace_range / delete_range 用：从第几段起，1 起，含这一段。")] = None,
    to_paragraph: Annotated[int | None, Field(description="replace_range / delete_range 用：到第几段止，1 起，含这一段。")] = None,
    head: Annotated[str | None, Field(description=f"段号核对：after_paragraph 或 from_paragraph 那一段开头 {TEXT_PROPOSAL_HEAD_LENGTH} 个字（[N] 后面的正文），照 read_chapter 原样抄；after_paragraph 为 0 时给空串。对不上说明正文变了，先重读。")] = None,
    exact_text: Annotated[str | None, Field(description="replace_exact 用：正文里恰好出现一次的原文（不带 [N]），整段换成 new_text。")] = None,
    version_of: VersionOf = None,
) -> dict[str, Any]:
    """提议改一章的正文，只记进变更清单，作者采纳后才改。段号照 read_chapter 每段行首的 [N]（1 起）：那一份叠着这条对话里还没采纳的提议，段号照它算；同一章刚提议改过一处还要再改，先重读这一章再定段号和 head。同一处的新版本（作者点「继续抽卡」那一轮、或带了 version_of）记下时会自动对回书里原来那几段，照 read_chapter 看到的段号给就行。"""
    args = {
        "chapter_id": chapter_id, "action": action, "new_text": new_text,
        "rationale": rationale, "after_paragraph": after_paragraph,
        "from_paragraph": from_paragraph, "to_paragraph": to_paragraph,
        "head": head, "exact_text": exact_text, "version_of": version_of,
    }
    new_text = _unescaped("propose_text_change", "new_text", new_text)
    exact_text = _unescaped("propose_text_change", "exact_text", exact_text)
    too_long = _too_long_for_direct_writing(new_text)
    if too_long is not None and action != "delete_range":
        return ctx.deps.call("propose_text_change", args, too_long)
    try:
        if action not in PROPOSE_ACTIONS["propose_text_change"][1]:
            raise _invalid_action("propose_text_change", action)
        blocked = _no_chapters(ctx, "propose", chapter_id)
        if blocked is not None:
            return ctx.deps.call("propose_text_change", args, blocked)
        if action == "insert_after":
            anchored_text = ""
            result = propose_text_change(
                ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id,
                chapter_id, anchored_text, new_text, rationale,
                ctx.deps.now_time_id, after_paragraph=after_paragraph, head=head, seen=ctx.deps.seen,
            )
        elif action == "replace_range":
            result = propose_text_change(
                ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id,
                chapter_id, "", new_text, rationale,
                ctx.deps.now_time_id, replace_from=from_paragraph, replace_to=to_paragraph, head=head, seen=ctx.deps.seen,
            )
        elif action == "delete_range":
            result = propose_text_change(
                ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id,
                chapter_id, "", "", rationale,
                ctx.deps.now_time_id, delete_from=from_paragraph, delete_to=to_paragraph, head=head, seen=ctx.deps.seen,
            )
        else:
            if not exact_text:
                raise InvalidTarget("replace_exact 必须提供 exact_text")
            result = propose_text_change(
                ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id,
                chapter_id, exact_text, new_text, rationale, ctx.deps.now_time_id, seen=ctx.deps.seen,
            )
    except InvalidTarget as exc:
        result = {"error": "invalid_target", "message": str(exc)}
    return ctx.deps.call("propose_text_change", args, result)


# ---------------------------------------------------------------------------
# 交接写正文（作者 10-26 认了 `docs/调研-正文模型与交接-20261026.md` 第六节第 1 步、第九节，又改成分两段，第十节；单子 order-be-writer-model）。
# 拼包、调模型、收字在 `writer.py`，交接单存在 `handoff_store.py`；这里是工具那一层。
#
# - **第一段：起草交接单**（`draft_handoff`，对话模型手里只有它）：先查（写在哪、锁、段号、交接笔记）、存下来，**不调正文模型**。作者在界面上
#   看、改（`PATCH …/handoffs/{id}`）、放弃；这条对话里还待批准的那几张，每一轮开场那一段里原样给对话模型看（`writer.pending_text`）。
# - **第二段：批准了才写**：作者点批准时前端发一轮带 `forwardedProps.approveHandoff`。`dispatch` 在对话模型开口前先核（`_approve`），核过了这一轮
#   挂上 `write_prose`（只这一轮、只这一个，`_approval_toolset`），第一步由本地替对话模型发出这一次调用（`_approved_handoff_model`，不打服务商），
#   `write_prose` 用存下的那一版原样拼包、调正文模型（`async`：作者点停止、连接断了跟着取消，同步工具做不到）、记成提议；之后几步的工具清单里没有
#   它（`_global_lock_tools`）。过程那一栏、换指针、用量都照一次普通的工具调用走；对话模型拿到回包核一遍、回复。
# 写的时候进行中那一行接着报（`ctx.emit` 发 `LIVE_USAGE_EVENT`，`_LiveRound.snapshot` 带 `writer` 那一格）。
# ---------------------------------------------------------------------------

DRAFT_SAVED = (
    "交接单已经给作者看（{id}，第 {version} 版）。作者批准之前不要写这一段正文，也别用 propose_text_change 自己写；跟作者说一句这一段打算怎么写、"
    "请他看看交接单。作者批准了，下一轮会交给正文模型照这一版写；他改了或者说要改，再用 draft_handoff 带 handoff_id 改同一张。"
)
WRITE_PROSE_NOT_APPROVED = (
    "write_prose 只在作者批准一张交接单的那一轮由系统发出一次；要写这一段正文，先用 draft_handoff 起草交接单、等作者批准。"
)
# 这几句作者看得到（交接单上的 `lastError`），也回给对话模型：说的是屏幕上的说法（作者 10-28：~~「再记一次」「复制正文」~~「看不懂，不是人话，改」，
# 卡上按钮改成「加入提议列表」「复制」）。AI 会照着跟作者说，所以要和屏幕上一致。
WRITE_STOPPED = "停下了：作者点了停止或者连接断了，正文模型没写完，这一段没加入提议列表。"
ROUND_ENDED_WRITING = "这一轮结束时正文模型还没写完，这一段没加入提议列表。"
# 正文模型写好了、加入提议列表失败（单子 order-be-keep-unrecorded-prose）：正文留在交接单上（`unrecorded_prose`），回包里不带全文（省得每轮历史都背着它）。
UNRECORDED_LINE = (
    "正文模型写好了这一段（{chars} 字），但没加入提议列表：{reason}正文没丢，留在交接单 {id} 的卡上：作者可以点「复制」，或者点「加入提议列表」照交接单"
    "现在的位置再加一次（不再调正文模型）。位置不对，就用 draft_handoff 带 handoff_id={id} 改「写在哪」，再请作者点「加入提议列表」；不用让正文模型重写。"
)
# ~~带着段号标记的那一种（`UNRECORDED_MARKED_LINE`：照原样再加一次也加不进去，请作者复制下来删掉标记）~~：标记是我们给模型认位置加的，写回来摘掉
# 再记（`writer.unmarked`，单子 order-be-writer-auto-resolve），不再有这一种。
APPROVED_LINE = (
    "作者批准了交接单 {id}（第 {version} 版）：这一轮先交给正文模型照这一版原样写了，写回来的在 write_prose 的回包里。核一遍，再跟作者说这一段写了"
    "什么、埋了什么、收了什么、哪里不确定。你没有工具能改这一版，也不能让正文模型再写一次；要重写，就用 draft_handoff 再起草或改交接单、等作者再批。"
)
APPROVAL_REFUSED_LINE = "作者点了批准交接单 {id}（第 {version} 版），但这一次没有交给正文模型写：{reason}交接单没动，照实跟作者说一声。"
# 本地替对话模型发的那一次 `write_prose` 的调用 id 开头（批准那一轮、起草了就写那一轮都是这一个）：后面接「交接单 id-v版本」。
LOCAL_WRITE_CALL_PREFIX = "approved-handoff-"
# 允许修改·连贯、全自动模式（作者 10-26，调研报告第十一节；单子 order-be-ai-modes）：起草了就写，不等作者批准。
WRITE_ON_DRAFT_MODES: dict[str, str] = {"continuous": "允许修改·连贯", "auto": "全自动模式"}
WRITE_ON_DRAFT_LINE = (
    "这一轮是{mode}：draft_handoff 起草成功以后，系统这一轮接着就把存下的那一版原样交给正文模型写，不等作者批准；写出的正文照样记成提议，作者采纳"
    "才进书。一轮最多这样写一段。"
)
WRITING_ON_DRAFT = (
    "交接单存下了（{id}，第 {version} 版）。这一轮是{mode}：系统接着就把这一版原样交给正文模型写，不等作者批准，写回来的在 write_prose 的回包里。"
    "核一遍，再跟作者说这一段写了什么、埋了什么、收了什么、哪里不确定；写出的正文仍是提议，作者采纳才进书。你没有工具能让正文模型再写一次，"
    "要重写就再起草一张。"
)
ONE_WRITE_PER_ROUND = (
    "交接单存下了（{id}，第 {version} 版），这一张这一轮不接着写：这一轮已经交给正文模型写过一段了。下一轮带 handoff_id 再起草一次就会接着写，"
    "或者等作者批准。"
)
NOT_WRITTEN_ON_DRAFT = "交接单存下了（{id}，第 {version} 版），可这一次没有交给正文模型写：{reason}交接单还在等作者批准，照实跟作者说一声。"


class ProseRef(BaseModel):
    """要照应的一处前文的位置（后端照位置取原文附进交接包）。"""

    chapter_id: Annotated[str, Field(description="章 id。")]
    paragraph_start: Annotated[int, Field(description="从第几段起，0 起，含；同 read_chapter。")]
    paragraph_end: Annotated[int, Field(description="到第几段之前，0 起，不含；同 read_chapter。")]


class HandoffNotes(BaseModel):
    """交接笔记：动笔前写下的思路和要保持一致的细节；正文模型只看得到交接包。"""

    approach: Annotated[str, Field(description="这一段怎么写：从哪里起、分几拍推进、情绪怎么起落、重点写谁的什么反应、收在哪里。")]
    details: Annotated[list[str], Field(description="要保持一致的细节，一条一件，至少一条：时间点（防『今天/昨天/两天前』写串）、物件在哪、数字与账目、人物此刻的状态与能力边界、彼此的叫法、前文写过的事实、埋着的伏笔。")]
    open_questions: Annotated[list[str], Field(default_factory=list, description="拿不准的地方，一条一件（正文模型会挑最稳妥的写法）；没有给 []。")]


@dataclass
class _Approval:
    """这一轮作者批准的那一张交接单（`dispatch` 核过、改成正在写了）：`call_id` 是本地替对话模型发的那一次 `write_prose` 的调用 id，`args` 是它的参数
    （存下的那一版原样，过程那一栏照它画），`words` 是起草到批准那几轮作者的原话。`used`：那一次已经跑过（之后几步清单里不再有它）。"""

    handoff_id: str
    version: int
    handoff: Handoff
    words: list[dict[str, Any]]
    call_id: str
    args: dict[str, Any]
    # 核的时候选好的那一个（`writer.choose_writer`）：同一轮里不再现建一次正文模型。
    choice: Any = None
    used: bool = False
    # 本地替对话模型发的那一次 `write_prose` 已经发出去了（`_handoff_writing_model`）。批准那一轮是第一步就发；允许修改·连贯、全自动模式是
    # 起草成功以后的下一步发（单子 order-be-ai-modes）。
    scripted: bool = False
    # 写好的正文正在记进清单的那一笔（`write_prose_tool` 另起的任务，`_record_written`；EXP-BATCH2 单 7 · L2）：这一轮收尾（`settle_approval`）时它还没
    # 记完，就等它记完再看交接单。还没写到那一步是 `None`。
    recording: asyncio.Future[Any] | None = None


def _handoff_from_args(action: str, chapter_id: str | None, after_paragraph: int | None, from_paragraph: int | None,
                       to_paragraph: int | None, head: str | None, volume_id: str | None, after_id: str | None, title: str | None,
                       goal: str, viewpoint: str | None, characters: list[str] | None, length: int | None, avoid: list[str] | None,
                       refs: list[ProseRef] | None, notes: HandoffNotes | dict[str, Any], rationale: str) -> tuple[Handoff, dict[str, Any]]:
    """交接单那几格（`draft_handoff` / `write_prose` 的参数）→（`Handoff`，记进 `tool_call` 表的那一份参数）。空串当没填。"""
    given_refs = [one if isinstance(one, ProseRef) else ProseRef.model_validate(one) for one in refs or []]
    given_notes = notes if isinstance(notes, HandoffNotes) else HandoffNotes.model_validate(notes)
    args = {
        "action": action, "chapter_id": chapter_id, "after_paragraph": after_paragraph, "from_paragraph": from_paragraph,
        "to_paragraph": to_paragraph, "head": head, "volume_id": volume_id, "after_id": after_id, "title": title, "goal": goal,
        "viewpoint": viewpoint, "characters": characters, "length": length, "avoid": avoid,
        "refs": [one.model_dump() for one in given_refs], "notes": given_notes.model_dump(), "rationale": rationale,
    }
    handoff = Handoff(
        action=action, chapter_id=chapter_id or None, after_paragraph=after_paragraph, from_paragraph=from_paragraph,
        to_paragraph=to_paragraph, head=head, volume_id=volume_id or None, after_id=after_id or None, title=title or None,
        goal=goal, viewpoint=viewpoint, characters=tuple(characters or ()), length=length, avoid=tuple(avoid or ()),
        refs=tuple((one.chapter_id, one.paragraph_start, one.paragraph_end) for one in given_refs),
        approach=given_notes.approach, details=tuple(given_notes.details), open_questions=tuple(given_notes.open_questions),
        rationale=rationale,
    )
    return handoff, args


def _record_prose(deps: AgentDeps, handoff: Handoff, prose: str) -> dict[str, Any]:
    """写回来的正文记进这一轮的清单（`writer.record_prose`：锁、此刻还没登场的人和物照旧查，写在哪对着现在的书放；作者点「加入提议列表」（~~「再记一次」~~）
    走同一份）。"""
    from . import writer as writer_module

    recorded = writer_module.record_prose(deps.package, deps.thread_id, deps.round_id, deps.now_time_id, handoff, prose)
    if "error" not in recorded and handoff.chapter_id:
        # 正文模型写的那一段叠进了这一章，落在哪由 `placed_on_book` 定：AI 看到的那一章说不清挪成什么样，算没看过（`SeenParagraphs.forget`）。
        deps.seen.forget(str(handoff.chapter_id))
    return recorded


async def _write_prose(ctx: RunContext[AgentDeps], handoff: Handoff, author_words: list[dict[str, Any]],
                       chosen: Any = None) -> tuple[dict[str, Any], str | None]:
    """调正文模型写这一张交接单，记成提议。调之前照样先查一遍（`dispatch` 核过，可这期间书、锁都可能变）：一个请求都不发就能回绝的当场回绝。
    `chosen`：`dispatch` 核的时候已经选好的那一个（`writer.WriterChoice`），没给就现选。

    交回（回包，写好的正文）：写好了是 `({writer, package}, 正文)`，正文还没记进清单——记进清单那一步归 `write_prose_tool`（`_record_written`，
    shield 着，作者点停止打不断它；EXP-BATCH2 单 7 · L2）。没写出来（选不了正文模型、位置核不过、服务商出错、写回来是空的）是
    `({error, message}, None)`。~~第二格是「没记进去的正文」，记进清单也在这里做（`await asyncio.to_thread(_record_prose, …)`）~~：停在记的
    那一下，线程停不下、照样记进去，交接单却回了待批准、说「没加入提议列表」，这一轮也没有那一次调用的记录；再批准又花一次钱、多一条一样的。
    写在哪和书对不上不拦：开写之前对着现在的书放（`check_spot` 的 `follow_book`），交接包照放好的那一份拼；记的时候再放一次（`writer.record_prose`）。"""
    from . import writer as writer_module
    from .settings import ModelUnavailableError

    deps = ctx.deps
    problem = writer_module.check_fields(handoff)
    if problem is not None:
        return problem, None
    try:
        choice = chosen if chosen is not None else writer_module.choose_writer(deps.chat_model, deps.chat_selection)
    except ModelUnavailableError as exc:
        # 选了正文模型却用不了：不写，**不悄悄换成对话模型**（作者 10-26 改；作者 10-15「看似生效实则还在用之前模型」）。
        return {"error": "writer_unavailable", "message": f"{exc}，{writer_module.NOT_WRITTEN}请前往「设置 · 模型」更换正文模型，"
                                                          "或者把正文模型清空（清空就用对话模型写）。"}, None
    except writer_module.WriterModelMissing:
        return {"error": writer_module.MODEL_MISSING,
                "message": writer_module.error_sentence(writer_module.MODEL_MISSING) + writer_module.NOT_WRITTEN}, None
    where = await asyncio.to_thread(functools.partial(writer_module.check_spot, follow_book=True), deps.package, deps.thread_id, handoff)
    if "error" in where:
        return where, None
    package = await asyncio.to_thread(
        writer_module.build_package, where["handoff"], package=deps.package, thread_id=deps.thread_id, work=deps.work,
        book=where["book"], context_text=deps.context_text, author_words=author_words,
        # 开场清单照交接单写的那一处（单子 order-be-request-shape I6，`writer.target_opening`）：批准那一轮的焦点不是那一章就照那一处现算。
        focus=deps.focus,
        # 守则照批准这一轮作者勾着的放（同 `context_text` 也是这一轮发的），单子 order-be-unticked-rules。
        included_rule_ids=deps.included_rule_ids,
        # 现算的那一份开场清单里，作者这一轮取消勾的照样不给（BINT，`writer.target_opening`）。
        context_included=deps.context_included,
    )
    live_event = _live_usage_event_class()

    async def report(force: bool) -> None:
        live = deps.live
        if live is not None and (force or live.due()):
            await ctx.emit(live_event(snapshot=live.snapshot()))

    started = time.monotonic()
    secrets = tuple(one for one in (choice.api_key, deps.user_message, deps.context_text, package.system, package.prompt,
                                    *(str(word.get("text")) for word in author_words)) if one)
    try:
        # 正文模型临时出错自动重试的那一条提示发进对话这一轮的流（`auto_retry.with_side_events` 那条旁路，source 标成 writer）。
        with auto_retry.writing_as("writer"):
            text = await writer_module.stream_prose(choice, package, deps.writer, report)
    except asyncio.CancelledError:
        raise
    except Exception as error:  # noqa: BLE001 - 服务商报的错、回得不合格的，一律说人话回给对话模型，不往外抛（整轮照样往下走）
        code = writer_module.error_code(error)
        writer_module.log_handoff(deps.thread_id, deps.round_id, package, None, time.monotonic() - started, code,
                                  describe_run_error(error, secrets))
        await report(True)
        return {"error": code, "message": writer_module.error_sentence(code) + writer_module.NOT_WRITTEN}, None
    await report(True)
    prose = writer_module.clean_prose(text)
    writer_module.log_handoff(deps.thread_id, deps.round_id, package, len(prose), time.monotonic() - started)
    if not prose:
        code = writer_module.EMPTY_PROSE if text.strip() else EMPTY_REPLY
        return {"error": code, "message": writer_module.error_sentence(code) + writer_module.NOT_WRITTEN}, None
    # 段号标记（`[N] `）照着前后文抄进了正文：~~不记、正文留在交接单上~~ 摘掉再记（`clean_prose` 摘的，单子 order-be-writer-auto-resolve；标记照旧
    # 漏不进书里，单子 order-be-paragraph-markers）。
    written: dict[str, Any] = {"writer": {"profileName": choice.profile_name, "model": choice.model_name, "usesChatModel": choice.uses_chat_model},
                               "package": package.sizes()}
    # 没写完（AITRUST 第 2 条，`writer.stream_prose` 已经接着写过一次）：已经写出来的字照样进清单，回包、卡上都写明（`_record_written`）。
    cut = deps.writer.last_cut
    if cut is not None:
        written["incomplete"] = {"reason": cut, "message": writer_module.CUT_SENTENCES[cut]}
    return written, prose


async def _record_written(deps: AgentDeps, approval: _Approval, args: dict[str, Any], written: dict[str, Any], prose: str) -> dict[str, Any]:
    """写好的正文记进清单、收好交接单、这一次 `write_prose` 记进这一轮（`write_prose_tool` 另起任务跑它，EXP-BATCH2 单 7 · L2）。

    作者点停止时那一次工具调用跟着取消，这个任务不取消：记进去了就 `finish_writing`（交接单「已经写成」、连着那一条提议），记不进去就正文留在交接单上、
    回待批准；这一次调用都记进这一轮（这一轮已经存下去了就补记，`AgentDeps.call` 走 `record_late`）。"""
    from . import handoff_store
    from . import writer as writer_module

    handoff_id = approval.handoff_id
    # 没写完的（AITRUST 第 2 条）：卡上的理由末尾写明那一句，作者看得见；能照常改、照常用，由作者定。
    incomplete = written.get("incomplete")
    sentence = str(incomplete["message"]) if isinstance(incomplete, dict) else ""
    handoff = approval.handoff if not sentence else replace(
        approval.handoff, rationale=writer_module.with_note(approval.handoff.rationale, sentence))
    recorded = await asyncio.to_thread(_record_prose, deps, handoff, prose)
    if "error" in recorded:
        # 写的这一阵段落锁了、那一章没了、换成了只读……：记不进去，正文照样留在交接单上，~~直接丢~~（单子 order-be-keep-unrecorded-prose）。~~书改了、
        # 位置对不上~~：对着现在的书放（`writer.record_prose`），不再走这里。
        # 告诉对话模型的那一句不带正文全文；交接单上存的是给作者看的那一句（`writer.author_reason`，单子 order-be-keep-unrecorded-prose-fix1），回给对话
        # 模型的原因照旧。
        reason = str(recorded["message"])
        reason = reason if reason.endswith("。") else f"{reason}。"
        await asyncio.to_thread(handoff_store.back_to_pending, deps.package, handoff_id, writer_module.author_reason(reason, written=True), prose)
        result = {"error": str(recorded["error"]), "message": UNRECORDED_LINE.format(chars=manuscript_character_count(prose), reason=reason, id=handoff_id),
                  "handoff_id": handoff_id, "unrecorded": True}
    else:
        cut = str(incomplete["reason"]) if isinstance(incomplete, dict) else None
        await asyncio.to_thread(handoff_store.finish_writing, deps.package, handoff_id, str(recorded["item"]["id"]), cut)
        result = {**recorded, "prose": prose, **written}
        if sentence:
            result["message"] = f"{recorded['message']}{sentence}"
    return deps.call("write_prose", args, result)


def _save_draft(deps: AgentDeps, handoff: Handoff, handoff_id: str | None) -> dict[str, Any]:
    """起草 / 改交接单那一步（线程里跑）：写的位置、锁、段号、要照应的前文都对，就存下来、版本加一（改的那一张），回 `{handoff_id, version, status, message}`。"""
    from . import handoff_store
    from . import writer as writer_module

    spot = writer_module.check_spot(deps.package, deps.thread_id, handoff)
    if "error" in spot:
        return spot
    # 核死了段号、head 才存（对话模型自己数的段号，防它数错），连带留底：写在哪那几段此刻的原文（单子 order-be-writer-auto-resolve），之后书改了靠它分清
    # 那一段是挪了、改了还是删了。
    sheet = writer_module.stored_sheet(handoff, writer_module.target_text(deps.package, deps.thread_id, handoff))
    try:
        saved = handoff_store.draft(deps.package, deps.thread_id, deps.round_id, sheet, deps.user_message, handoff_id)
    except handoff_store.HandoffNotFound:
        return {"error": "invalid_target", "message": "这条对话里没有这一张交接单：handoff_id 抄错了？不填就是新起一张。"}
    except handoff_store.HandoffConflict as exc:
        return {"error": "not_pending", "message": f"{exc}。要接着写这一段，不填 handoff_id、新起一张。"}
    return {"handoff_id": saved["id"], "version": saved["version"], "status": saved["status"],
            "message": DRAFT_SAVED.format(id=saved["id"], version=saved["version"])}


@_lists_actions("draft_handoff", WRITE_ACTIONS)
def draft_handoff_tool(
    ctx: RunContext[AgentDeps],
    action: Annotated[str, _choices("写在哪：insert_after 插在某段后（续写、补一段）；replace_range 换掉连续几段（重写）；new_chapter 写新的一章。", list(WRITE_ACTIONS))],
    *,
    handoff_id: Annotated[str | None, Field(description="不填：新起一张。填：改这条对话里还待批准的那一张（draft_handoff 回给你的、或开场「还在等作者批准的交接单」里写着的 id），版本加一。")] = None,
    chapter_id: Annotated[str | None, Field(description="insert_after / replace_range 用：写进哪一章；new_chapter 不填。")] = None,
    after_paragraph: Annotated[int | None, Field(description="insert_after 用：插在第几段后，1 起；0 是最前。")] = None,
    from_paragraph: Annotated[int | None, Field(description="replace_range 用：从第几段起，1 起，含这一段。")] = None,
    to_paragraph: Annotated[int | None, Field(description="replace_range 用：到第几段止，1 起，含这一段。")] = None,
    head: Annotated[str | None, Field(description=f"段号核对：after_paragraph 或 from_paragraph 那一段开头 {TEXT_PROPOSAL_HEAD_LENGTH} 个字（[N] 后面的正文），照 read_chapter 原样抄；after_paragraph 为 0 时给空串。")] = None,
    volume_id: Annotated[str | None, Field(description="new_chapter 用：放进哪一卷；不填是不分卷的那一组。")] = None,
    after_id: Annotated[str | None, Field(description="new_chapter 用：排在同一卷哪一章后面；不填排在卷首。")] = None,
    title: Annotated[str | None, Field(description="new_chapter 用：章名，不写「第X章」。")] = None,
    goal: Annotated[str, Field(description="这一段要完成什么：几个信息团、几拍、情绪怎么起落、收在哪。")],
    viewpoint: Annotated[str | None, Field(description="视点人物（名字）。")] = None,
    characters: Annotated[list[str] | None, Field(description="出场的人（名字或叫法），后端按名字附上他们以前怎么说话。")] = None,
    length: Annotated[int | None, Field(description="大约写多少字。")] = None,
    avoid: Annotated[list[str] | None, Field(description="不许写的，一条一件，如此刻之后才发生的事、作者说过不要的、前文已经交代过不必重复解释的背景、不要原句照抄的描写。")] = None,
    refs: Annotated[list[ProseRef] | None, Field(description=f"要照应的前文，最多 {PROSE_REFS_LIMIT} 处，每处 {{chapter_id, paragraph_start, paragraph_end}}（0 起、左闭右开）；只写位置，不抄原文。")] = None,
    notes: Annotated[HandoffNotes, Field(description="交接笔记，必填：{approach 思路, details 要保持一致的细节（至少一条）, open_questions 拿不准的}。")],
    rationale: Rationale,
) -> dict[str, Any]:
    """起草或改一张交接单给作者看，用来写长的新正文（续写、扩写、重写一段、写新的一章）。不写正文：作者在界面上看过、改过、点了批准，那一轮才把这一版原样交给正文模型写（没选正文模型时交给对话模型；书设成「允许修改·连贯」或全自动模式时，起草成功就接着写、不等批准，开场那一段会说），写回来照 propose_text_change（新的一章照 propose_chapter 的 add）记进变更清单。
- 写超过 800 字的新正文用它；改一句、删几段照旧用 propose_text_change（那里一次最多收 800 字）。
- 动笔前先把思路和要保持一致的细节写进交接笔记（notes，空着不收）：正文模型只看得到交接包（写法要点、守则、开场清单、写的位置前后的原文、你点名照应的前文、出场的人以前怎么说话、交接单和笔记、作者原话），看不到你和作者的对话、你读过的东西。
- 段号和 head 同 propose_text_change（照 read_chapter，叠着这条对话还没采纳的提议；同一章刚提议改过要先重读）；refs 的区间同 read_chapter（0 起、左闭右开）。
- 作者批准之前不要写这一段正文；作者说要改，带 handoff_id 改同一张（只能改还待批准的），版本加一。"""
    handoff, args = _handoff_from_args(action, chapter_id, after_paragraph, from_paragraph, to_paragraph, head, volume_id, after_id,
                                       title, goal, viewpoint, characters, length, avoid, refs, notes, rationale)
    args = {"handoff_id": handoff_id, **args}
    from . import writer as writer_module

    problem = writer_module.check_fields(handoff)
    result = problem if problem is not None else _save_draft(ctx.deps, handoff, handoff_id or None)
    if "error" not in result and ctx.deps.mode in WRITE_ON_DRAFT_MODES:
        result = _write_on_draft(ctx.deps, result)
    return ctx.deps.call("draft_handoff", args, result)


def _write_on_draft(deps: AgentDeps, saved: dict[str, Any]) -> dict[str, Any]:
    """允许修改·连贯、全自动模式（单子 order-be-ai-modes）：交接单起草成功以后，这一轮接着就写。同作者批准那一轮（`_approve`）的几道核对，只是不核
    版本（刚存下的就是那一版）、位置刚核过（`_save_draft`）、记成 `approved_by` = 这一档。核过了改成正在写、挂上 `deps.approval`，下一步由本地替对话
    模型发那一次 `write_prose`（`_handoff_writing_model`）。一轮最多写一段：这一轮已经挂过（作者批准的、前面起草的）就不再挂。不行交接单照旧待批准，
    回包里那一句说为什么。"""
    from . import handoff_store
    from . import writer as writer_module
    from .settings import ModelUnavailableError

    handoff_id, version = str(saved["handoff_id"]), int(saved["version"])
    mode = WRITE_ON_DRAFT_MODES[deps.mode]
    if deps.approval is not None:
        return {**saved, "message": ONE_WRITE_PER_ROUND.format(id=handoff_id, version=version)}

    def not_written(reason: str) -> dict[str, Any]:
        return {**saved, "message": NOT_WRITTEN_ON_DRAFT.format(id=handoff_id, version=version,
                                                                 reason=reason if reason.endswith("。") else f"{reason}。")}

    try:
        choice = writer_module.choose_writer(deps.chat_model, deps.chat_selection)
    except ModelUnavailableError as exc:
        return not_written(f"{exc}，请前往「设置 · 模型」更换正文模型，或者把正文模型清空（清空就用对话模型写）")
    except writer_module.WriterModelMissing:
        return not_written(writer_module.error_sentence(writer_module.MODEL_MISSING))
    try:
        # 作者这一轮的话起草时已经记进原话了（`draft` 那一次），这里不再记一遍。
        started = handoff_store.start_writing(deps.package, deps.thread_id, handoff_id, version, deps.round_id, "", approved_by=deps.mode)
    except (handoff_store.HandoffNotFound, handoff_store.HandoffConflict) as exc:
        return not_written(str(exc))
    # 存着的那一份（连留底一起，`handoff_store.sheet`；接口那一份不带留底）。
    handoff = writer_module.handoff_from_dict(handoff_store.sheet(deps.package, deps.thread_id, handoff_id))
    deps.approval = _Approval(
        handoff_id=handoff_id, version=int(started["version"]), handoff=handoff,
        words=handoff_store.author_words(deps.package, deps.thread_id, handoff_id),
        call_id=f"{LOCAL_WRITE_CALL_PREFIX}{handoff_id}-v{version}",
        args={"handoff_id": handoff_id, "version": version, **writer_module.handoff_dict(handoff)}, choice=choice,
    )
    return {**saved, "status": started["status"], "message": WRITING_ON_DRAFT.format(id=handoff_id, version=version, mode=mode)}


@_lists_actions("write_prose", WRITE_ACTIONS)
async def write_prose_tool(
    ctx: RunContext[AgentDeps],
    action: Annotated[str, _choices("写在哪：insert_after / replace_range / new_chapter，同 draft_handoff。", list(WRITE_ACTIONS))],
    *,
    handoff_id: Annotated[str, Field(description="作者批准的那一张交接单。")],
    version: Annotated[int, Field(description="作者批准的是第几版。")],
    chapter_id: Annotated[str | None, Field(description="同 draft_handoff。")] = None,
    after_paragraph: Annotated[int | None, Field(description="同 draft_handoff。")] = None,
    from_paragraph: Annotated[int | None, Field(description="同 draft_handoff。")] = None,
    to_paragraph: Annotated[int | None, Field(description="同 draft_handoff。")] = None,
    head: Annotated[str | None, Field(description="同 draft_handoff。")] = None,
    volume_id: Annotated[str | None, Field(description="同 draft_handoff。")] = None,
    after_id: Annotated[str | None, Field(description="同 draft_handoff。")] = None,
    title: Annotated[str | None, Field(description="同 draft_handoff。")] = None,
    goal: Annotated[str, Field(description="同 draft_handoff。")],
    viewpoint: Annotated[str | None, Field(description="同 draft_handoff。")] = None,
    characters: Annotated[list[str] | None, Field(description="同 draft_handoff。")] = None,
    length: Annotated[int | None, Field(description="同 draft_handoff。")] = None,
    avoid: Annotated[list[str] | None, Field(description="同 draft_handoff。")] = None,
    refs: Annotated[list[ProseRef] | None, Field(description="同 draft_handoff。")] = None,
    notes: Annotated[HandoffNotes, Field(description="同 draft_handoff。")],
    rationale: Rationale,
) -> dict[str, Any]:
    """交给正文模型写一张作者批准了的交接单。只在作者批准的那一轮由系统替你发出一次（参数是存下的那一版原样），平常不在你的工具清单里。"""
    _, args = _handoff_from_args(action, chapter_id, after_paragraph, from_paragraph, to_paragraph, head, volume_id, after_id,
                                 title, goal, viewpoint, characters, length, avoid, refs, notes, rationale)
    args = {"handoff_id": handoff_id, "version": version, **args}
    from . import handoff_store
    from . import writer as writer_module

    deps = ctx.deps
    approval = deps.approval
    if approval is None or approval.used or (approval.handoff_id, approval.version) != (handoff_id, version):
        return deps.call("write_prose", args, {"error": "not_approved", "message": WRITE_PROSE_NOT_APPROVED})
    approval.used = True
    try:
        # 用存下的那一版原样（不是这一次调用的参数）：作者改过的字一个不差。
        written, prose = await _write_prose(ctx, approval.handoff, approval.words, approval.choice)
    except asyncio.CancelledError:
        handoff_store.back_to_pending(deps.package, handoff_id, WRITE_STOPPED)
        raise
    if prose is None:
        await asyncio.to_thread(handoff_store.back_to_pending, deps.package, handoff_id,
                                writer_module.author_reason(str(written["message"]), written=False))
        return deps.call("write_prose", args, written)
    # 写好了，记进清单那一下另起一个任务、`shield` 着等（EXP-BATCH2 单 7 · L2，同 `decide_proposals`）：作者这时点了停止，这一次调用跟着取消，可
    # 线程里正在写清单的那一笔取消不了、照样记进去——交接单不能说「没加入提议列表」，这一轮也不能没有这一次调用。那个任务自己收好交接单、
    # 把这一次调用记进这一轮；这一轮等它记完才算收完（`deps.hold`），收尾那一下也等它（`settle_approval`）。
    recording = asyncio.ensure_future(_record_written(deps, approval, args, written, prose))
    recording.add_done_callback(_retrieve_exception)
    deps.hold(recording)
    approval.recording = recording
    return await asyncio.shield(recording)


def _approval_toolset() -> Any:
    """批准交接单那一轮多挂的那一个工具（`write_prose`）。只这一轮挂；登记处（`_register_tools`）里没有它，平常的一轮对话模型看不见、调不了。"""
    from pydantic_ai.toolsets import FunctionToolset

    toolset: Any = FunctionToolset()
    toolset.add_function(write_prose_tool, name="write_prose", sequential=True)
    return toolset


def _handoff_writing_model(model: Any, deps: AgentDeps) -> Any:
    """要交给正文模型写的那一轮的模型：`deps.approval` 挂上了、还没发过（批准那一轮是开跑时就挂上，第一步；允许修改·连贯、全自动模式是起草成功时
    挂上，下一步）的那一步不打服务商，本地交回「调一次 `write_prose`、参数是存下的那一版」（那一条回复的 `model_name` 是
    `collab.APPROVED_HANDOFF_STEP`，不算请求数、用量、回包里说的模型）；别的每一步照旧交给这一轮的对话模型。服务商因此从没收到过带 `write_prose`
    的工具清单：只有挂上了、还没写的那一步清单里有它（`_global_lock_tools`），那一步是本地的。"""
    from contextlib import asynccontextmanager

    from pydantic_ai.models.function import DeltaToolCall, FunctionModel
    from pydantic_ai.models.wrapper import WrapperModel

    async def write_step(_messages: Any, _info: Any) -> Any:
        approval = deps.approval
        assert approval is not None
        yield {0: DeltaToolCall(name="write_prose", json_args=json.dumps(approval.args, ensure_ascii=False), tool_call_id=approval.call_id)}

    scripted = FunctionModel(stream_function=write_step, model_name=APPROVED_HANDOFF_STEP)

    class HandoffWritingModel(WrapperModel):
        @asynccontextmanager
        async def request_stream(self, messages: Any, model_settings: Any, model_request_parameters: Any,
                                 run_context: Any = None) -> Any:
            approval = deps.approval
            if approval is None or approval.scripted:
                async with self.wrapped.request_stream(messages, model_settings, model_request_parameters, run_context) as stream:
                    yield stream
                return
            approval.scripted = True
            async with scripted.request_stream(messages, model_settings, model_request_parameters, run_context) as stream:
                yield stream

    return HandoffWritingModel(model)


def _put_back_approved(package: str, approving: asyncio.Future[tuple[_Approval | None, str]]) -> None:
    """`dispatch` 在线程里核批准、核到一半这一轮被取消了（EXP-BATCH2 单 7 · L7）：核完了、改成正在写的那一张放回待批准。没核过、核出错的不动。"""
    if approving.cancelled() or approving.exception() is not None:
        return
    approval, _ = approving.result()
    if approval is not None:
        back_to_pending(package, approval.handoff_id, ROUND_ENDED_WRITING)


def _approve(package: str, thread_id: str, round_id: str, ask: dict[str, Any], user_message: str, global_lock: bool,
             model: Any, selection: dict[str, Any]) -> tuple[_Approval | None, str]:
    """作者点了批准（`forwardedProps.approveHandoff`）：对话模型开口之前先核——还待批准、版本对得上、没有全局锁定、正文模型能用、写的位置还对得上
    （`head` 核对、锁、要照应的前文）。核过了改成正在写，交回 `_Approval` 和开场里那一句；不行交回 `None` 和告诉对话模型为什么的那一句，交接单不动。"""
    from . import handoff_store
    from . import writer as writer_module
    from .settings import ModelUnavailableError

    handoff_id, version = str(ask["id"]), int(ask["version"])

    def refused(reason: str) -> tuple[None, str]:
        return None, APPROVAL_REFUSED_LINE.format(id=handoff_id, version=version, reason=reason if reason.endswith("。") else f"{reason}。")

    try:
        stored = handoff_store.get_handoff(package, thread_id, handoff_id)
    except handoff_store.HandoffNotFound as exc:
        return refused(str(exc))
    if stored["status"] != handoff_store.PENDING:
        return refused(f"这张交接单{handoff_store.STATUS_WORDS.get(stored['status'], stored['status'])}")
    if stored["version"] != version:
        return refused(f"作者批准的是第 {version} 版，可这张交接单现在是第 {stored['version']} 版（批准之后又改过）")
    if global_lock:
        return refused(GLOBAL_LOCK_LINE)
    try:
        choice = writer_module.choose_writer(model, selection)
    except ModelUnavailableError as exc:
        return refused(f"{exc}，请前往「设置 · 模型」更换正文模型，或者把正文模型清空（清空就用对话模型写）")
    except writer_module.WriterModelMissing:
        return refused(writer_module.error_sentence(writer_module.MODEL_MISSING))
    # 存着的那一份（连留底一起）。写在哪和书对不上不拦（单子 order-be-writer-auto-resolve：开写、记的时候对着现在的书放），锁、章没了照旧拦。
    handoff = writer_module.handoff_from_dict(handoff_store.sheet(package, thread_id, handoff_id))
    problem = writer_module.check_fields(handoff) or writer_module.check_spot(package, thread_id, handoff, follow_book=True)
    if "error" in problem:
        return refused(str(problem["message"]))
    try:
        started = handoff_store.start_writing(package, thread_id, handoff_id, version, round_id, user_message)
    except (handoff_store.HandoffNotFound, handoff_store.HandoffConflict) as exc:
        return refused(str(exc))
    words = handoff_store.author_words(package, thread_id, handoff_id)
    args = {"handoff_id": handoff_id, "version": version, **writer_module.handoff_dict(handoff)}
    approval = _Approval(handoff_id=handoff_id, version=started["version"], handoff=handoff, words=words,
                         call_id=f"{LOCAL_WRITE_CALL_PREFIX}{handoff_id}-v{version}", args=args, choice=choice)
    return approval, APPROVED_LINE.format(id=handoff_id, version=version)

@_lists_actions("propose_plan_node")
@_versionable
def propose_plan_node_tool(
    ctx: RunContext[AgentDeps],
    action: Annotated[str, _choices("要做哪一种，见工具说明的 action 列表。", list(PROPOSE_ACTIONS["propose_plan_node"][1]))],
    *,
    id: Annotated[str | None, Field(description="除 add 以外都要填：计划节点 id（read_plan_node 查）。")] = None,
    line_id: Annotated[str | None, Field(description="add / relocate 用：故事线 id（list_story_lines 查），不是章 id；同一条线里 relocate 也要填。add 可以填这条对话里刚提议、还没采纳的新线。")] = None,
    parent_id: Annotated[str | None, Field(description="add / relocate 用：挂在哪个节点下；不填挂在线的最上层。add 可以填这条对话里刚提议的新节点（要在同一条线上）。")] = None,
    after_id: Annotated[str | None, Field(description="add / move / relocate 用：排在那一层哪个节点后面；不填排最前。add 可以填这条对话里刚提议的同一层新节点。")] = None,
    title: Annotated[str | None, Field(description="add / set_title 用：节点标题，一句话说清这件事；set_title 时是改完的整个标题。")] = None,
    body: Annotated[str | None, Field(description="add / edit_body 用：这段情节具体要发生什么、要埋或回收什么；edit_body 时是改完的整段。")] = None,
    rationale: Rationale,
    time_point_id: Annotated[str | None, Field(description="set_time 用：挂到哪个时间点（read_timeline 查）；给 null 是清掉。")] = None,
    fields: Annotated[dict[str, str | list[str] | None] | None, Field(description="add / set_fields 用：字段名 → 值，照所在那条线的节点模板（list_story_lines 的 template；挂在刚提议的新线上照那条提议的模板）：任意值给一段字，单选给一个选项文字，多选给数组，一字不差。set_fields 只给要改的几格，给 null 或空串是清掉。")] = None,
    version_of: VersionOf = None,
) -> dict[str, Any]:
    """提议新增、改写、移动或删除计划节点，只记进变更清单。计划节点是挂在故事线上的情节安排，可以一层层细分；没写进正文的只是计划。调大纲（缩进、提级、换上级或换线）、改标题、改挂的时间点、改字段值也用它；挪一个节点，下面的跟着挪。故事线有节点模板时，add 用 fields 填值，之后用 set_fields 改；字段名、选项文字照那条线的模板一字不差，不在里面的会被拒；模板用 propose_story_line 的 set_template 改。"""
    args = {"action": action, "id": id, "line_id": line_id, "parent_id": parent_id, "after_id": after_id, "title": title, "body": body, "rationale": rationale, "time_point_id": time_point_id, "fields": fields, "version_of": version_of}
    # ~~挪动、改标题 / 时间这几支里几格 id 当没填，add / edit_body / remove 照旧~~：全族一个口径（`_proposal_error` 下面那段）。
    id, line_id, parent_id, after_id, title, body, time_point_id = (
        value or None for value in (id, line_id, parent_id, after_id, title, body, time_point_id)
    )
    body = _unescaped("propose_plan_node", "body", body)
    fields = _unescaped_fields("propose_plan_node", fields)
    try:
        if action == "add":
            # Before asking for a line_id: a book with no story line cannot supply one. 这条对话里待定的新故事线也算（C1 1.2）。
            if not ctx.deps.work.get("lines") and not PlanLandings(ctx.deps.package, ctx.deps.thread_id, ctx.deps.work).has_lines():
                raise InvalidTarget(NO_STORY_LINES)
            if id is not None or line_id is None or title is None or body is None:
                raise InvalidTarget("新增计划节点需要 line_id、title、body，且不接受 id")
            result = propose_plan_node_add(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, line_id, parent_id, after_id, title, body, rationale, fields)
        elif action == "edit_body":
            if id is None or body is None:
                raise InvalidTarget("编辑计划节点必须提供 id 和 body")
            result = propose_description_change(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, {"id": id}, body, rationale, None, ctx.deps.now_time_id)
        elif action == "move":
            if id is None:
                raise InvalidTarget("移动计划节点必须提供 id")
            if line_id is not None or parent_id is not None:
                raise InvalidTarget(
                    "move 只在同一层里换先后，不收 line_id、parent_id：要挪到别的上级底下或别的线上用 relocate，缩进、提级用 indent、outdent"
                )
            result = propose_plan_node_move(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, after_id, rationale)
        elif action in {"indent", "outdent"}:
            if id is None:
                raise InvalidTarget(f"{'缩进' if action == 'indent' else '提级'}计划节点必须提供 id")
            propose = propose_plan_node_indent if action == "indent" else propose_plan_node_outdent
            result = propose(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, rationale)
        elif action == "relocate":
            if id is None or line_id is None:
                raise InvalidTarget("挪动计划节点必须提供 id 和 line_id：挪到哪条线上，同一条线里挪也要填")
            result = propose_plan_node_relocate(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, line_id, parent_id, after_id, rationale)
        elif action == "set_title":
            if id is None or title is None:
                raise InvalidTarget("改计划节点标题必须提供 id 和 title")
            result = propose_plan_node_set_title(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, title, rationale)
        elif action == "set_time":
            if id is None:
                raise InvalidTarget("改计划节点的时间必须提供 id")
            result = propose_plan_node_set_time(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, time_point_id, rationale)
        elif action == "set_fields":
            if id is None:
                raise InvalidTarget("改计划节点的字段值必须提供 id")
            result = propose_plan_node_set_fields(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, fields or {}, rationale)
        elif action == "remove":
            if id is None:
                raise InvalidTarget("删除计划节点必须提供 id")
            result = propose_plan_node_remove(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, rationale)
        else:
            raise _invalid_action("propose_plan_node", action)
    except InvalidTarget as exc:
        result = {"error": "invalid_target", "message": str(exc)}
    return ctx.deps.call("propose_plan_node", args, result)


@_lists_actions("propose_text_ref")
@_versionable
def propose_text_ref_tool(
    ctx: RunContext[AgentDeps],
    action: Annotated[str, _choices("要做哪一种，见工具说明的 action 列表。", list(PROPOSE_ACTIONS["propose_text_ref"][1]))],
    *,
    node_id: Annotated[str | None, Field(description="三种都要填：计划节点 id（read_plan_node 查）。")] = None,
    ref_id: Annotated[str | None, Field(description="update / remove 用：哪一段对应正文（read_plan_node 回包 text_refs 里的 id）。")] = None,
    from_chapter_id: Annotated[str | None, Field(description="add / update 用：起点章 id。")] = None,
    from_beat_id: Annotated[str | None, Field(description="add / update 用：起点那一章的节拍 id（read_chapter 查）；从章开头算就不填。")] = None,
    to_chapter_id: Annotated[str | None, Field(description="add / update 用：终点章 id；只对一章就和起点填同一个。")] = None,
    to_beat_id: Annotated[str | None, Field(description="add / update 用：终点那一章的节拍 id；到章结尾就不填。")] = None,
    time_point_id: Annotated[str | None, Field(description="add / update 用：对应哪个时间点（read_timeline 查）；不挂就不填。")] = None,
    rationale: Rationale,
    version_of: VersionOf = None,
) -> dict[str, Any]:
    """提议给计划节点加、改、删「对应正文」，只记进变更清单。对应正文是这个节点落在书稿哪里：从哪一章（哪个节拍）到哪一章（哪个节拍），可带一个对应时间；一个节点可以有好几段。它和 propose_plan_node 的 edit_body 是两回事：那个改节点自己的说明。"""
    args = {"action": action, "node_id": node_id, "ref_id": ref_id, "from_chapter_id": from_chapter_id, "from_beat_id": from_beat_id, "to_chapter_id": to_chapter_id, "to_beat_id": to_beat_id, "time_point_id": time_point_id, "rationale": rationale, "version_of": version_of}
    # 空串是模型「这一格不填」的写法，同 `propose_chapter` 那一段。
    node, ref, from_chapter, from_beat, to_chapter, to_beat, time_point = (
        value or None for value in (node_id, ref_id, from_chapter_id, from_beat_id, to_chapter_id, to_beat_id, time_point_id)
    )
    try:
        if action not in PROPOSE_ACTIONS["propose_text_ref"][1]:
            raise _invalid_action("propose_text_ref", action)
        if node is None:
            raise InvalidTarget("对应正文必须提供 node_id：挂在哪个计划节点上")
        if action == "add":
            if ref is not None:
                raise InvalidTarget("新增对应正文不接受 ref_id：新的一段由系统给 id")
            if from_chapter is None or to_chapter is None:
                raise InvalidTarget("新增对应正文需要 from_chapter_id 和 to_chapter_id：起点、终点各在哪一章")
            result = propose_text_ref_add(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, node, from_chapter, from_beat, to_chapter, to_beat, time_point, rationale)
        elif action == "update":
            if ref is None:
                raise InvalidTarget("修改对应正文必须提供 ref_id：改的是哪一段")
            if from_chapter is None or to_chapter is None:
                raise InvalidTarget("修改对应正文要给整段新的起止：from_chapter_id、to_chapter_id 都要填")
            result = propose_text_ref_update(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, node, ref, from_chapter, from_beat, to_chapter, to_beat, time_point, rationale)
        else:
            if ref is None:
                raise InvalidTarget("删除对应正文必须提供 ref_id：删的是哪一段")
            result = propose_text_ref_remove(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, node, ref, rationale)
    except InvalidTarget as exc:
        result = {"error": "invalid_target", "message": str(exc)}
    return ctx.deps.call("propose_text_ref", args, result)


@_lists_actions("propose_card")
@_versionable
def propose_card_tool(
    ctx: RunContext[AgentDeps],
    action: Annotated[str, _choices("要做哪一种，见工具说明的 action 列表。", list(PROPOSE_ACTIONS["propose_card"][1]))],
    *,
    id: Annotated[str | None, Field(description="除 add 以外都要填：设定卡 id；rename / remove 只能是概念卡，别的也可以是关系卡。")] = None,
    at: Annotated[str | None, Field(description='set_description / set_existence / set_fields 用：从哪一刻起生效：时间点 id、"now" 或 "origin"（初始那一份）。')] = None,
    description: Annotated[str | None, Field(description="add / set_description 用：从这一刻起的完整描述，整段替换。add 时可不填。")] = None,
    exists_from: Annotated[str | None, Field(description='出现的时刻：时间点 id、"now" 或 "origin"（一开始就在）；set_existence 不改这一端写 unchanged，add 可不填。')] = None,
    exists_until: Annotated[str | None, Field(description='退场的时刻：时间点 id、"now" 或 "forever"（一直在）；set_existence 不改这一端写 unchanged，add 可不填。')] = None,
    rationale: Rationale,
    title: Annotated[str | None, Field(description="add / rename 用：卡名；rename 时是新名字。")] = None,
    card_type: Annotated[str | None, Field(description="add / set_type 用：分类（卡上的小标签，如人物、地点），可空；沿用 list_card_categories 里已有的名字。set_type 写空串是改成未分类。")] = None,
    fields: Annotated[dict[str, str | list[str] | None] | None, Field(description="add / set_fields 用：字段名 → 值，照分类的字段（list_card_categories）：任意值给一段字，单选给一个选项文字，多选给数组，一字不差。set_fields 只给要改的几格，给 null 或空串是从这一刻起清掉。")] = None,
    aliases: Annotated[list[str] | None, Field(description="set_aliases 用：改完之后的整份别名（外号、旧称、简称）；给 [] 是清空。")] = None,
    version_of: VersionOf = None,
) -> dict[str, Any]:
    """提议新建设定卡，或改已有卡某一刻的描述、在场区间、分类、字段值，给概念卡改名、改别名、删卡，只记进变更清单。设定卡随故事时间变化：同一个人在不同时刻可以有不同的描述，也有出场和退场的时刻，所以改描述和在场区间都要写明是哪一刻，修改已有卡要给卡的 id。正文里出现了还没有卡的人物、地点、物件、势力，用 add 先建卡。

改名只改卡上的名字，旧名不会自动进别名，要留着另提 set_aliases；别名给的是改完之后的整份别名。删概念卡时它两端的关系卡跟着删、正文不动；回包会说清连带删了哪几张、正文里还有几处出场，要照实告诉作者。和现在一模一样的提议会被拒。

分类可带正文模板和字段（list_card_categories 里看）：新建卡没写 description 时照模板填；换分类时初始描述是空的或还是旧模板原样，就跟着换成新分类的模板。字段值和描述一样随时间变：add 用 fields 填最初的值，之后用 set_fields 写明从哪一刻起改哪几格；字段名、选项文字一字不差，不在里面的会被拒。分类本身的增删改用 propose_card_category。"""
    resolved_at = resolve_at_alias(at, ctx.deps.now_time_id)
    resolved_from = resolve_at_alias(exists_from, ctx.deps.now_time_id) if exists_from not in (None, "unchanged", "forever") else exists_from
    resolved_until = resolve_at_alias(exists_until, ctx.deps.now_time_id) if exists_until not in (None, "unchanged", "forever") else exists_until
    args = {"action": action, "id": id, "at": resolved_at, "description": description, "exists_from": resolved_from, "exists_until": resolved_until, "title": title, "card_type": card_type, "fields": fields, "aliases": aliases, "rationale": rationale, "version_of": version_of}
    # card_type 不在这里：set_type 写空串就是改成未分类。
    id, title, description, exists_from, exists_until, resolved_at, resolved_from, resolved_until = (
        value or None for value in (id, title, description, exists_from, exists_until, resolved_at, resolved_from, resolved_until)
    )
    description = _unescaped("propose_card", "description", description)
    fields = _unescaped_fields("propose_card", fields)
    try:
        if action not in PROPOSE_ACTIONS["propose_card"][1]:
            raise _invalid_action("propose_card", action)
        if action == "add":
            if not title:
                raise InvalidTarget("新建设定卡必须提供 title")
            # 分类可空（作者 10-06 第 4 条）：不填、空串、只有空白都是未分类。
            new_type = (card_type or "").strip()
            card_id = _new_ulid()
            existence = resolve_card_existence_payload(
                ctx.deps.package, exists_from, exists_until, ctx.deps.now_time_id,
                reject_unchanged=True,
            )
            book = load_work(ctx.deps.package)
            payload = {
                "id": card_id,
                "title": title,
                "type": new_type,
                # 套模板：分类有模板、没写正文，正文 = 模板（提议里的正文就是要落进作品的那一份，live 预览直接看得到）。
                "description": templated_on_create(card_category_template(book, "concept", new_type), description or ""),
                "exists_from": existence.get("exists_from"),
                "exists_until": existence.get("exists_until"),
            }
            if fields:
                # 字段值（C2）：按这个分类的字段表换成 id 存，最初那一份；对不上回话逐字列出字段和合法选项。
                payload["values"] = card_named_values(book, "concept", new_type, fields)
            result = {"message": "已记入清单", "item": append_item(ctx.deps.package, thread_id=ctx.deps.thread_id, round_id=ctx.deps.round_id, kind="card.add", target={"kind": "concept", "id": card_id}, payload=payload, rationale=rationale, base={})}
        elif not id:
            raise InvalidTarget("卡片操作必须提供 id")
        elif action == "rename":
            if not title:
                raise InvalidTarget("改名要给 title：新名字")
            result = propose_card_rename(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, title, rationale)
        elif action == "set_aliases":
            if aliases is None:
                raise InvalidTarget("改别名要给 aliases：改完之后的整份别名，清空给 []")
            result = propose_card_aliases(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, aliases, rationale)
        elif action == "remove":
            result = propose_card_remove(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, rationale)
        elif action == "set_type":
            if card_type is None:
                raise InvalidTarget("换分类要给 card_type；改成未分类写空串")
            result = propose_card_type(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, card_type.strip(), rationale)
        elif resolved_at is None:
            raise InvalidTarget("卡片操作必须显式提供 at")
        elif action == "set_fields":
            result = propose_card_field_values(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, resolved_at, fields or {}, rationale)
        elif action == "set_description":
            if description is None:
                raise InvalidTarget("设置卡片描述必须提供 description")
            result = propose_description_change(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, {"id": id}, description, rationale, resolved_at, ctx.deps.now_time_id)
        elif action == "set_existence":
            if exists_from == "unchanged" and exists_until == "unchanged":
                raise InvalidTarget("设置卡片存在性至少要改一端")
            result = propose_card_existence(
                ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id,
                None if resolved_from in (None, "unchanged") else resolved_from,
                None if resolved_until in (None, "unchanged") else resolved_until,
                rationale, ctx.deps.now_time_id,
            )
        else:
            raise _invalid_action("propose_card", action)
    except InvalidTarget as exc:
        result = {"error": "invalid_target", "message": str(exc)}
    return ctx.deps.call("propose_card", args, result)


@_lists_actions("propose_time_point")
@_versionable
def propose_time_point_tool(
    ctx: RunContext[AgentDeps],
    action: Annotated[str, _choices("要做哪一种，见工具说明的 action 列表。", list(PROPOSE_ACTIONS["propose_time_point"][1]))],
    *,
    id: Annotated[str | None, Field(description="move / edit / remove / dissolve 用：时间点或分组 id；add、add_folder 时不填。")] = None,
    parent_id: Annotated[str | None, Field(description="add / add_folder / move 用：放进哪个分组（read_timeline 里 kind 是 folder 的）；不填放最上层。时间点下面不能挂时间点。")] = None,
    after_id: Annotated[str | None, Field(description="add / add_folder / move 用：排在同一层哪个时间点或分组后面；不填排最前。add 可以填这条对话里刚提议的同一层新时间点（add_folder 不行）。")] = None,
    title: Annotated[str | None, Field(description="add / add_folder / edit 用：名字，如「青绫抵司」；edit 不改就不填。")] = None,
    description: Annotated[str | None, Field(description="add / add_folder / edit 用：这一刻发生了什么、这个分组管什么，可空；edit 不改就不填，给空串是清掉。")] = None,
    rationale: Rationale,
    version_of: VersionOf = None,
) -> dict[str, Any]:
    """提议新增、移动、编辑、删除时间点，新建、解散分组，只记进变更清单。时间轴是故事内部的先后，由时间点组成、可以分组；章、计划节点、设定卡的变化都挂在时间点上。move / edit / remove 对分组也管用（删分组连里面一起删）；dissolve 只拿掉分组，里面的原样留下。"""
    args = {"action": action, "id": id, "parent_id": parent_id, "after_id": after_id, "title": title, "description": description, "rationale": rationale, "version_of": version_of}
    # ~~description 也走 `or None`~~：edit 给空串是要清掉说明，当成没给就永远清不掉（单子 fe-deferred-batch 第 3 条）。只有它例外，别的
    # 几格照旧「空串当没填」（C1 1.1）；add 那边空串和不给一样，都是没有说明。
    id, parent_id, after_id, title = (value or None for value in (id, parent_id, after_id, title))
    description = _unescaped("propose_time_point", "description", description)
    try:
        if action == "add":
            if id is not None or title is None:
                raise InvalidTarget("新增时刻不接受 id 且必须提供 title")
            from .agent_tools import propose_time_point_add
            result = propose_time_point_add(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, parent_id, after_id, title, description, rationale)
        elif action == "move":
            if id is None:
                raise InvalidTarget("移动时刻必须提供 id")
            from .agent_tools import propose_time_point_move
            result = propose_time_point_move(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, parent_id, after_id, rationale)
        elif action == "edit":
            if id is None:
                raise InvalidTarget("编辑时刻必须提供 id")
            from .agent_tools import propose_time_point_rename
            result = propose_time_point_rename(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, title, description, rationale)
        elif action == "remove":
            if id is None:
                raise InvalidTarget("删除时刻必须提供 id")
            from .agent_tools import propose_time_point_remove
            result = propose_time_point_remove(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, rationale)
        elif action == "add_folder":
            # 新建分组（H 单）：同 add，id 由系统铸。
            if id is not None:
                raise InvalidTarget("新建分组不接受 id：id 由系统给")
            if title is None:
                raise InvalidTarget("新建分组必须提供 title")
            result = propose_time_folder_add(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, parent_id, after_id, title, description, rationale)
        elif action == "dissolve":
            if id is None:
                raise InvalidTarget("解散分组必须提供 id（分组 id，用 read_timeline 查）")
            result = propose_time_folder_dissolve(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, rationale)
        else:
            raise _invalid_action("propose_time_point", action)
    except InvalidTarget as exc:
        result = {"error": "invalid_target", "message": str(exc)}
    return ctx.deps.call("propose_time_point", args, result)

@_lists_actions("propose_relation")
@_versionable
def propose_relation_tool(
    ctx: RunContext[AgentDeps],
    action: Annotated[str, _choices("要做哪一种，见工具说明的 action 列表。", list(PROPOSE_ACTIONS["propose_relation"][1]))],
    *,
    id: Annotated[str | None, Field(description="除 add 以外都要填：关系卡 id（不能用两端的概念卡代替）。")] = None,
    a_id: Annotated[str | None, Field(description="add / set_ends 用：一端（有方向时是起点）的概念卡 id；set_directed 可选：起点那张，要是现在的一端。")] = None,
    b_id: Annotated[str | None, Field(description="add / set_ends 用：关系另一端的概念卡 id。")] = None,
    value: Annotated[str | None, Field(description="add / set_value 用：关系线上写的字，如师徒、隶属、怀疑、仇敌。")] = None,
    card_type: Annotated[str | None, Field(description="add 用：关系卡的分类（卡上的小标签，如人物关系），可空；和 value 是两回事。list_card_categories 看有哪些。")] = None,
    description: Annotated[str | None, Field(description="add 用：这段关系的说明；不填而分类有模板时照模板填。")] = None,
    directed: Annotated[bool | None, Field(description="add / set_directed 用：为真是有方向，从 a 指向 b（如 a 隶属 b）；add 不填为无方向，set_directed 必填。")] = None,
    rationale: Rationale,
    fields: Annotated[dict[str, str | list[str] | None] | None, Field(description="add 用：字段名 → 值，照关系分类的字段（list_card_categories）：任意值给一段字，单选给一个选项文字，多选给数组，一字不差；建好之后用 propose_card 的 set_fields 改。")] = None,
    aliases: Annotated[list[str] | None, Field(description="set_aliases 用：改完之后的整份别名；给 [] 是清空别名。")] = None,
    version_of: VersionOf = None,
) -> dict[str, Any]:
    """提议新增或删除关系卡，改关系线上的字、两端、方向、别名，只记进变更清单。关系卡连着两张概念卡、说明它们的关系，也随时间变化。分类（卡上的小标签，如人物关系，可空）和值（线上的字，如怀疑）是两回事；改关系卡的分类、描述用 propose_card 的 set_type、set_description；分类带字段时 add 可用 fields 填最初的值，之后用 propose_card 的 set_fields。和现在一模一样的提议会被拒。"""
    args = {"action": action, "id": id, "a_id": a_id, "b_id": b_id, "value": value, "card_type": card_type, "description": description, "directed": directed, "rationale": rationale, "fields": fields, "aliases": aliases, "version_of": version_of}
    id, a_id, b_id, value, card_type, description = (slot or None for slot in (id, a_id, b_id, value, card_type, description))
    description = _unescaped("propose_relation", "description", description)
    fields = _unescaped_fields("propose_relation", fields)
    try:
        if action == "add":
            if id is not None or a_id is None or b_id is None or value is None:
                raise InvalidTarget("新增关系需要 a_id、b_id、value，且不接受 id")
            result = propose_relation_add(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, a_id, b_id, (card_type or "").strip(), value, description or "", rationale, bool(directed), fields)
        elif action == "remove":
            if id is None:
                raise InvalidTarget("删除关系必须提供 id")
            result = propose_relation_remove(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, rationale)
        elif action == "set_value":
            if id is None or value is None:
                raise InvalidTarget("改关系线上的字需要 id、value")
            result = propose_relation_value(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, value, rationale)
        elif action not in PROPOSE_ACTIONS["propose_relation"][1]:
            raise _invalid_action("propose_relation", action)
        elif id is None:
            raise InvalidTarget("改两端、方向、别名都要给 id：关系卡的 id")
        elif action == "set_ends":
            if a_id is None or b_id is None:
                raise InvalidTarget("改两端要给 a_id、b_id：改完之后两端的概念卡 id，不改的那一端照写现在的")
            result = propose_relation_ends(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, a_id, b_id, rationale)
        elif action == "set_directed":
            if directed is None:
                raise InvalidTarget("改方向要给 directed：真是有方向（从 a 端指向 b 端），假是没有方向")
            result = propose_relation_directed(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, directed, a_id, rationale)
        elif action == "set_aliases":
            if aliases is None:
                raise InvalidTarget("改别名要给 aliases：改完之后的整份别名，清空给 []")
            result = propose_card_aliases(ctx.deps.package, ctx.deps.thread_id, ctx.deps.round_id, id, aliases, rationale, relation_only=True)
        else:
            raise _invalid_action("propose_relation", action)
    except InvalidTarget as exc:
        result = {"error": "invalid_target", "message": str(exc)}
    return ctx.deps.call("propose_relation", args, result)

def configured_model(choice: dict[str, Any] | None = None) -> Any | None:
    """Return the configured model object; absence is a normal disabled state.

    `choice`：这一轮请求里带来的作者选的那一个（`_agent_choice`），带了就照它、不读设置（`settings.chosen_agent`）。"""
    return _configured_model(choice=choice)


def _agent_choice(raw_body: bytes) -> dict[str, Any] | None:
    """这一轮作者**发出去那一刻**在界面上选着的模型和思考深度（`forwardedProps.agentChoice`，作者 2026-10-15：「对话过程中应当允许切换
    模型！目前偶现切换模型不生效，或看似生效实则还在用之前模型的情况」）。后端照它用，不读设置——见 `settings.chosen_agent`。

    没带是 `None`，照旧读全局设置：老前端、curl、夹具直接打的、空请求体的那次探测（`probeModel`）都是这样。请求体读不出来也是 `None`：
    坏请求体照旧由 `dispatch` 后面那几道回 400 / 422。**带了就得是 `{model: 字符串或 null, reasoningEffort: 五档之一、旧的 "none" 或 null}`**，
    不是就抛 `ValueError`（整轮 422）：同 `derivedFromItemId`，带了一个坏的不是「等于没带」——悄悄退回读设置，就又回到了这一单要修的那件事。
    """
    try:
        payload = json.loads(raw_body)
    except (UnicodeDecodeError, json.JSONDecodeError):
        return None
    forwarded = payload.get("forwardedProps") if isinstance(payload, dict) else None
    if not isinstance(forwarded, dict) or "agentChoice" not in forwarded:
        return None
    choice = forwarded["agentChoice"]
    if not isinstance(choice, dict) or set(choice) - {"model", "reasoningEffort"}:
        raise ValueError("forwardedProps.agentChoice must be {model, reasoningEffort}")
    model = choice.get("model")
    effort = choice.get("reasoningEffort")
    if model is not None and (not isinstance(model, str) or not model):
        raise ValueError("forwardedProps.agentChoice.model must be a non-empty string or null")
    if effort is not None and effort not in (*REASONING_EFFORTS, "none"):
        raise ValueError("forwardedProps.agentChoice.reasoningEffort must be one of the effort levels or null")
    return {"model": model, "reasoningEffort": effort}


def _derived_from_item_id(payload: dict[str, Any]) -> str | None:
    forwarded = payload.get("forwardedProps")
    if not isinstance(forwarded, dict) or "derivedFromItemId" not in forwarded:
        return None
    item_id = forwarded["derivedFromItemId"]
    if not isinstance(item_id, str) or not item_id:
        raise ValueError("forwardedProps.derivedFromItemId must be a non-empty string")
    return item_id

AUTO_RUN_ID_LIMIT = 128


def _auto_mark(payload: dict[str, Any]) -> dict[str, Any] | None:
    """这一轮是自动模式替作者发的（`forwardedProps.auto`，作者 10-21 自动模式）：`{runId, step}`，存进这一轮（`collab.round_auto`），读对话时带回去，
    刷新以后气泡还是「AI 自动」。没带是 `None`（作者自己发的）。带了就得恰好是这两格：`runId` 非空字符串（最长 128），`step` 是从 1 起的整数
    （布尔不算）；不是就抛 `ValueError`（整轮 422）——同 `agentChoice`，带了一个坏的不当没带。"""
    forwarded = payload.get("forwardedProps")
    if not isinstance(forwarded, dict) or "auto" not in forwarded:
        return None
    auto = forwarded["auto"]
    if not isinstance(auto, dict) or set(auto) != {"runId", "step"}:
        raise ValueError("forwardedProps.auto must be {runId, step}")
    run_id, step = auto["runId"], auto["step"]
    if not isinstance(run_id, str) or not run_id.strip() or len(run_id) > AUTO_RUN_ID_LIMIT:
        raise ValueError(f"forwardedProps.auto.runId must be a non-empty string of at most {AUTO_RUN_ID_LIMIT} characters")
    if not isinstance(step, int) or isinstance(step, bool) or step < 1:
        raise ValueError("forwardedProps.auto.step must be an integer starting at 1")
    return {"runId": run_id, "step": step}


def _rule_scopes(payload: dict[str, Any]) -> tuple[str, ...] | None:
    """这一轮开场清单里带全文的那几档守则（`forwardedProps.ruleScopes`，作者 10-21 使用意见第 8 条，CONTROL 10-22 定：按作者发这一轮时在
    哪一页——创作页 text + outline、故事计划页 plan（卷那一栏 outline）、世界观页 setting、空书一档都没有）。没带是 `None`（老前端、curl、
    夹具直接打：每一条都带了全文，工具返回里不再附）。带了就得是四档的键组成的数组，不是就抛 `ValueError`（整轮 422）。"""
    forwarded = payload.get("forwardedProps")
    if not isinstance(forwarded, dict) or "ruleScopes" not in forwarded:
        return None
    value = forwarded["ruleScopes"]
    try:
        # 不是数组的（一个字符串、null……）当成一个认不出的档（拿它的 repr，`"text"` 也不会被当成 text 那一档）：同一句话报回去。
        return tuple(normalize_scope(value if isinstance(value, list) else [repr(value)]))
    except RuleScopeError as exc:
        raise ValueError(f"forwardedProps.ruleScopes must be a list of rule scopes: {exc}") from exc


# 作者在上下文里取消勾选的不给 AI（单子 order-be-unticked-rules，`contracts/context-ticks.json`）：前端每一轮带的那两格的名字。
INCLUDED_RULE_IDS_KEY = "includedRuleIds"
CONTEXT_INCLUDED_KEY = "contextIncluded"


def _included_rule_ids(payload: dict[str, Any]) -> frozenset[str] | None:
    """这一轮作者在上下文清单里勾着的守则 id（`forwardedProps.includedRuleIds`）。没带是 `None`（老前端、curl、夹具直接打：每一条启用的都当勾着）；
    `[]` 是一条都没勾。带了就得是字符串数组，不是就抛 `ValueError`（整轮 422）。书里没有的 id 不管。"""
    forwarded = payload.get("forwardedProps")
    if not isinstance(forwarded, dict) or INCLUDED_RULE_IDS_KEY not in forwarded:
        return None
    value = forwarded[INCLUDED_RULE_IDS_KEY]
    if not isinstance(value, list) or not all(isinstance(one, str) for one in value):
        raise ValueError(f"forwardedProps.{INCLUDED_RULE_IDS_KEY} must be a list of writing rule ids")
    return frozenset(value)


def _context_included(payload: dict[str, Any]) -> dict[str, bool] | None:
    """守则以外每一条带没带进这一轮的开场（`forwardedProps.contextIncluded`，条目 id → 布尔）。没带是 `None`（照后端自己算的）。带了就得是「字符串 →
    布尔」的对象，不是就抛 `ValueError`（整轮 422）。`rule:…` 的键不看（守则只认 `includedRuleIds`）。"""
    forwarded = payload.get("forwardedProps")
    if not isinstance(forwarded, dict) or CONTEXT_INCLUDED_KEY not in forwarded:
        return None
    value = forwarded[CONTEXT_INCLUDED_KEY]
    if not isinstance(value, dict) or not all(isinstance(key, str) and isinstance(one, bool) for key, one in value.items()):
        raise ValueError(f"forwardedProps.{CONTEXT_INCLUDED_KEY} must be an object of context entry id to boolean")
    return {key: one for key, one in value.items() if not key.startswith("rule:")}


def _approve_handoff(payload: dict[str, Any]) -> dict[str, Any] | None:
    """作者这一轮点的是「批准交接单」（`forwardedProps.approveHandoff`，作者 10-26 再改：交接分两段）：`{id, version}`。没带是 `None`。带了就得恰好是这两格：
    `id` 非空字符串，`version` 是从 1 起的整数（布尔不算）；不是就抛 `ValueError`（整轮 422）——同 `auto`，带了一个坏的不当没带。"""
    forwarded = payload.get("forwardedProps")
    if not isinstance(forwarded, dict) or "approveHandoff" not in forwarded:
        return None
    ask = forwarded["approveHandoff"]
    if not isinstance(ask, dict) or set(ask) != {"id", "version"}:
        raise ValueError("forwardedProps.approveHandoff must be {id, version}")
    if not isinstance(ask["id"], str) or not ask["id"].strip():
        raise ValueError("forwardedProps.approveHandoff.id must be a non-empty string")
    version = ask["version"]
    if not isinstance(version, int) or isinstance(version, bool) or version < 1:
        raise ValueError("forwardedProps.approveHandoff.version must be an integer starting at 1")
    return {"id": ask["id"], "version": version}


def _chosen_direction_id(payload: dict[str, Any]) -> str | None:
    forwarded = payload.get("forwardedProps")
    if not isinstance(forwarded, dict) or "chosenDirectionId" not in forwarded:
        return None
    direction_id = forwarded["chosenDirectionId"]
    if not isinstance(direction_id, str) or not direction_id:
        raise ValueError("forwardedProps.chosenDirectionId must be a non-empty string")
    return direction_id

# 作者没选 offer_directions 给的方向，点了界面自带的「其他」、自己写了要求（作者 09-28）。前端把那段话原样当这一轮
# 的消息发来，forwardedProps.customDirection 是 true。
CUSTOM_DIRECTION_INSTRUCTION = (
    "作者没有选 offer_directions 给的那几个方向，这一轮说的话就是作者自己的要求："
    "照它直接动手（该提议就提议），不要再调 offer_directions 给方向。"
)

# 作者在一条提议上点了「继续抽卡」（~~「重新抽卡」~~，作者 10-28 改名；这一轮带着 forwardedProps.derivedFromItemId）。原来模型这一侧不知道是哪一条
# （界面上那条引用块只给作者看），收到的只有作者那句话（没写字时是「换一种写法，重新出一版。」）。作者 10-28 起几版并行（「新版本与旧版本是并行的，
# 而不是替代关系」），所以说清是哪一条、新提的那一条和它是什么关系。按钮名照屏幕上的：AI 会照着跟作者说。
REROLL_LINE = (
    "作者这一轮是在 id 为 {item_id} 的那一条提议上点的「继续抽卡」：照作者这一轮的话对同一处再提一条。"
    "这一条会成为同一处的另一个版本，和前面几版并列，作者挑一版；前面那几版不用拒。"
)


def _custom_direction(payload: dict[str, Any]) -> bool:
    """只认 JSON 的 true；false、缺省、字符串 "true" 等一律当没有，不报错。"""
    forwarded = payload.get("forwardedProps")
    return isinstance(forwarded, dict) and forwarded.get("customDirection") is True


def _forced_skill_ids(payload: dict[str, Any]) -> list[str]:
    """作者在「上下文」里点名这一轮直接带上的技能（`forwardedProps.forcedSkillIds`，技能 id）。没有这一格就是没点名。"""
    forwarded = payload.get("forwardedProps")
    if not isinstance(forwarded, dict) or "forcedSkillIds" not in forwarded:
        return []
    ids = forwarded["forcedSkillIds"]
    if not isinstance(ids, list) or not all(isinstance(one, str) and one for one in ids):
        raise ValueError("forwardedProps.forcedSkillIds must be a list of non-empty strings")
    return list(ids)


def _round_quote(
    payload: dict[str, Any], package: str, thread_id: str, chosen_direction_id: str | None,
) -> dict[str, str | None] | None:
    """这一轮作者那句话引用的是上文哪一块（`forwardedProps.quote`，作者 10-11：气泡上「卡片：星见 巡」「方向：……」，点了跳回上文）。

    `{kind, targetId, label}` 由前端交：`card` 指一条提议（继续抽卡那一路），`direction` 指一次 `offer_directions`（选方向那一路）。
    **只是给作者看的那一格**：模型那一侧不读它（照旧认 `derivedFromItemId` / `chosenDirectionId` / `customDirection`），`user_message` 也不拼它。

    核指向，口径同 `derivedFromItemId must name an item in this thread`：提议要是这条对话里的，方向块要是这条对话存下的某一轮里的那一次
    `offer_directions`。**对不上就不存这一格，这一轮照发**（CONTROL 10-11）；形状不对（缺格、不是字符串、`kind` 认不出）同样当没有，
    不像 `derivedFromItemId` 那样整轮 422——一格显示用的字不该把作者这一轮打死。

    `choice` 只给方向：点的是 AI 给的哪一个（`chosenDirectionId`）；「其他：我自己说」是 `None`（两样都带时以「其他」为准，同开场那一句）。
    刷新之后方向块上「选了哪个」的记号照它标。
    """
    forwarded = payload.get("forwardedProps")
    quote = forwarded.get("quote") if isinstance(forwarded, dict) else None
    if not isinstance(quote, dict):
        return None
    kind, target_id, label = quote.get("kind"), quote.get("targetId"), quote.get("label")
    if not isinstance(target_id, str) or not target_id or not isinstance(label, str) or not label.strip():
        return None
    if kind == "card":
        try:
            validate_derived_from_item(package, thread_id, target_id)
        except InvalidDerivedFromItem:
            return None
        choice = None
    elif kind == "direction":
        if not thread_has_tool_call(package, thread_id, target_id, "offer_directions"):
            return None
        choice = None if _custom_direction(payload) else chosen_direction_id
    else:
        return None
    return {"kind": kind, "targetId": target_id, "label": label.strip(), "choice": choice}


# 作者那句话里用 @ 点名的几样（作者 11-21，单子 order-mention-link）：能点哪几类、开场那一行里怎么叫、书里在哪一格找。
MENTION_KINDS: dict[str, tuple[str, str]] = {
    "concept": ("设定卡", "concepts"),
    "relation": ("关系卡", "relations"),
    "chapter": ("章节", "chapters"),
    "planNode": ("故事计划节点", "nodes"),
    "material": ("参考资料", "materials"),
    "note": ("笔记", "notes"),
}
# 一句话最多认几条：再多就不是在点名了（前端选单也不会一句塞这么多）。
MENTION_LIMIT = 20
# 开场那一段里那一行的抬头（`_mention_line`）。读取工具照类说清：清单里没有那一条时 AI 知道拿哪一个按 id 读。
MENTION_HEAD = (
    "作者这句话里用 @ 点名的几样（按 id 认：本轮上下文清单里有的就是那一条；清单里没有的照类用 read_card / read_chapter / "
    "read_plan_node / read_material / read_note 按 id 读）："
)


def _utf16_slice(text: str, start: int, end: int) -> str | None:
    """`text` 里 UTF-16 下标 `[start, end)` 那一截（前端的字符串下标就是 UTF-16）；越界、切在一个代理对中间都是 `None`。"""
    units = text.encode("utf-16-le")
    if not 0 <= start < end <= len(units) // 2:
        return None
    try:
        return units[start * 2:end * 2].decode("utf-16-le")
    except UnicodeDecodeError:
        return None


def _round_mentions(payload: dict[str, Any], work: Mapping[str, Any], user_message: str) -> list[dict[str, Any]]:
    """作者这句话里 @ 点名的几样（`forwardedProps.mentions`，作者 11-21，单子 order-mention-link）：`[{kind, targetId, label, start, end}]`，
    `start` / `end` 是那句话里的 UTF-16 下标（左闭右开，含「@」）。气泡上那几截画成带图标的链接、点了打开那一样；开场那一段另起一行告诉 AI
    每一个对的是哪个 id（`_mention_line`）。作者那句话一字不改。

    逐条核，口径同 `_round_quote`：**对不上的那一条丢掉，这一轮照发**（显示用的一格不该把作者这一轮打死）。核的是：`kind` 认得
    （`MENTION_KINDS`）；书里有这一样；下标落在那句话里、那一截正好是「@」+ `label`；和前面留下的不重叠；最多 `MENTION_LIMIT` 条。
    整格不是数组当没带。按 `start` 排好交回。
    """
    forwarded = payload.get("forwardedProps")
    given = forwarded.get("mentions") if isinstance(forwarded, dict) else None
    if not isinstance(given, list):
        return []
    found: list[dict[str, Any]] = []
    for one in given:
        if not isinstance(one, dict):
            continue
        kind, target_id, label, start, end = (one.get(key) for key in ("kind", "targetId", "label", "start", "end"))
        if not isinstance(kind, str) or kind not in MENTION_KINDS:
            continue
        if not isinstance(target_id, str) or not target_id or not isinstance(label, str) or not label.strip():
            continue
        if type(start) is not int or type(end) is not int:
            continue
        if _utf16_slice(user_message, start, end) != f"@{label}":
            continue
        shelf = work.get(MENTION_KINDS[kind][1]) or []
        if not any(isinstance(entity, Mapping) and entity.get("id") == target_id for entity in shelf):
            continue
        found.append({"kind": kind, "targetId": target_id, "label": label, "start": start, "end": end})
    kept: list[dict[str, Any]] = []
    for mention in sorted(found, key=lambda item: (item["start"], item["end"])):
        if kept and mention["start"] < kept[-1]["end"]:
            continue
        kept.append(mention)
    return kept[:MENTION_LIMIT]


def _mention_line(mentions: Sequence[Mapping[str, Any]]) -> str | None:
    """开场那一段里那一行：「@北衙 → k4（设定卡）；@第3章 青绫纸 → c3（章节）」。同一样点了两次只写一次（按头一次的名字）。没有就是 `None`
    （这一块整个不出现，开场一个字都不变）。"""
    seen: set[tuple[str, str]] = set()
    pairs: list[str] = []
    for mention in mentions:
        key = (str(mention["kind"]), str(mention["targetId"]))
        if key in seen:
            continue
        seen.add(key)
        pairs.append(f"@{mention['label']} → {mention['targetId']}（{MENTION_KINDS[key[0]][0]}）")
    return f"{MENTION_HEAD}{'；'.join(pairs)}" if pairs else None


# 开场那一段里的书名那一行。书没起名（空）不印一对空书名号，说清还没起名。
WORK_UNTITLED_LINE = "书名：这本书还没有起名"


def _work_title_line(work: dict[str, Any]) -> str:
    title = str(work.get("title") or "").strip()
    return f"书名：《{title}》" if title else WORK_UNTITLED_LINE


def _context_text(payload: dict[str, Any]) -> str:
    forwarded = payload.get("forwardedProps")
    if isinstance(forwarded, dict) and isinstance(forwarded.get("contextText"), str):
        return str(forwarded["contextText"])
    # AG-UI state is deliberately not a fallback: adopting it would require
    # maintaining bidirectional STATE_SNAPSHOT/STATE_DELTA synchronization.
    return ""

def _proposal_target_name(work: dict[str, Any], item: dict[str, Any]) -> str:
    target = item["target"]
    payload = item["payload"]
    kind = str(item["kind"])
    if kind in {"card.add", "chapter.add", "beat.add", "material.add", "plan.node.add", "time.point.add", "story_line.add", "volume.add", "note.folder.add", "time.folder.add"}:
        return str(payload.get("title") or "未命名新增项")
    if kind == "writing.rule.add":
        return f"写作守则「{str(payload.get('text', ''))[:24]}」"
    if kind in {"writing.rule.edit", "writing.rule.remove"}:
        # 改 / 停用 / 删一条守则（F 单）：按现在书里的正文叫；删掉了的用提议那一刻记下的（base）。
        rule = next((row for row in work.get("writingRules", []) if str(row.get("id")) == str(target.get("ruleId"))), None)
        text = str((rule or item.get("base") or {}).get("text", "")) or "目标名称未知"
        return f"写作守则「{text[:24]}」"
    if kind == "work.title":
        # 改书名（F 单）：全书一个书名，说从什么改成什么。
        return f"书名「{(item.get('base') or {}).get('title', '')}」改成「{payload.get('title', '')}」"
    if kind == "note.add":
        # 笔记没有单独的标题：正文第一行就是（`note_title`，同 read_note 和作者界面）。
        return note_title(str(payload.get("body", "")))
    if kind == "card_category.add":
        return f"分类「{payload.get('name') or '未命名分类'}」"

    concepts = {str(row.get("id")): str(row.get("title") or "未命名卡片")
                for row in work.get("concepts", [])}
    labels: dict[str, str] = {}
    for chapter in work.get("chapters", []):
        labels[str(chapter.get("id"))] = str(chapter.get("title") or "未命名章节")
        for beat in chapter.get("beats", []):
            labels[str(beat.get("id"))] = str(beat.get("title") or "未命名节拍")
    for section in ("nodes", "concepts", "materials", "timeNodes"):
        for row in work.get(section, []):
            labels[str(row.get("id"))] = str(row.get("title") or "目标名称未知")
    for volume in work.get("volumes", []):
        labels[str(volume.get("id"))] = str(volume.get("title") or "未命名卷")
    for line in work.get("lines", []):
        labels[str(line.get("id"))] = str(line.get("title") or "未命名故事线")
    for note in work.get("notes", []):
        labels[str(note.get("id"))] = note_title(str(note.get("body", "")))
    for folder in work.get("noteFolders", []):
        labels[str(folder.get("id"))] = str(folder.get("title") or "未命名文件夹")
    for category in work.get("cardCategories", []):
        labels[str(category.get("id"))] = f"分类「{category.get('name') or '未命名分类'}」"
    for relation in work.get("relations", []):
        left = concepts.get(str(relation.get("aId")), "未知卡片")
        right = concepts.get(str(relation.get("bId")), "未知卡片")
        labels[str(relation.get("id"))] = f"{left}—{right}"

    if kind == "relation.add":
        left = concepts.get(str(target.get("a_id")), "未知卡片")
        right = concepts.get(str(target.get("b_id")), "未知卡片")
        return f"{left}—{right}"
    if kind == "card.remove":
        # 删概念卡（E 单）：采纳了卡就不在了，用提议那一刻记下的名字。
        return concepts.get(str(target.get("id"))) or str((item.get("base") or {}).get("title") or "未命名卡片")
    if kind.startswith(("chapter.", "text.")):
        ids = target.get("chapterIds") or [target.get("chapter_id", target.get("chapterId", payload.get("chapterId")))]
    elif kind.startswith("beat."):
        ids = target.get("beatIds") or [target.get("beatId", payload.get("beatId"))]
    elif kind.startswith("material."):
        ids = [target.get("materialId", payload.get("materialId"))]
    elif kind.startswith("volume."):
        ids = [target.get("volume_id", target.get("volumeId"))]
    elif kind.startswith("plan.node.ref."):
        ids = [target.get("node_id")]
    elif kind.startswith("note.folder.") or kind == "time.folder.dissolve":
        ids = [target.get("folderId")]
    elif kind.startswith("note."):
        ids = [target.get("noteId")]
    else:
        ids = [target.get("id", payload.get("id"))]
    names = [labels[str(value)] for value in ids if value is not None and str(value) in labels]
    if not names and kind.startswith("card_category.") and (item.get("base") or {}).get("name"):
        # 分类已经删了（采纳了删除）：提议时记下的名字。
        return f"分类「{item['base']['name']}」"
    if not names and kind in {"material.remove", "time.folder.dissolve"}:
        # 删掉的资料、解散掉的分组（H 单）采纳之后书里就没有了：用提议那一刻记下的名字（base）。
        base = item.get("base")
        if isinstance(base, dict) and base.get("title"):
            return str(base["title"])
    return "、".join(names) if names else "目标名称未知"

def _current_payload_text(payload: dict[str, Any]) -> str | None:
    for key in ("text", "description", "title", "body", "useWhen", "outline", "cardType", "value"):
        value = payload.get(key)
        if isinstance(value, str) and value:
            return value.replace("\n", " ")[:80]
    after = payload.get("after")
    if isinstance(after, dict):
        parts = [str(value).replace("\n", " ") for value in after.values()
                 if isinstance(value, str) and value]
        if parts:
            return "；".join(parts)[:80]
    return None

# About 1,500 Chinese characters fits roughly seven or eight short chapter summaries
# while leaving the model room for the current request and its answer.
CHAPTER_RECAP_BUDGET = 1500
# 前面一章摘要都没有时，前情提要只这一句（AITRUST 第 6 条）。
NO_RECAP = "前面 {count} 章都还没有摘要。"


def _chapter_recap(work: dict[str, Any], package: str, current_chapter_id: str) -> str | None:
    """Render model-only recap; stale summaries stay honest and never generate here.

    摘要读索引层（第 1b 步，作者 10-26，`index_reading.summary_reader`）：对得上的照给；正文后来改过的写「（这一章改过了，摘要是改之前的）」
    再给旧的；没有的写「这一章还没有摘要」。没指定索引模型时退回作品库旧的 `chapter_summary`（版本对得上才用，不再写它）。
    """
    # `work["chapters"]` 已经是叙事顺序（`storage._load_chapters`：卷序、卷内章序，不分卷的排最后）。~~按 position 重排~~：
    # position 是卷内序号，多卷书会把各卷的章搅在一起、漏掉前几卷的章（C1 派单 1.5）。
    chapters = list(work.get("chapters", []))
    current_index = next((index for index, row in enumerate(chapters) if str(row.get("id")) == current_chapter_id), None)
    if current_index is None or current_index == 0:
        return None

    selected: list[str] = []
    used = len("前情提要：")
    summary = summary_reader(package)
    found = 0
    for chapter in reversed(chapters[:current_index]):
        got = summary(chapter)
        found += got is not None
        line = f"{chapter.get('title') or '未命名章节'}：{got or NO_SUMMARY}"
        extra = len(line) + (1 if selected else 0)
        if selected and used + extra > CHAPTER_RECAP_BUDGET:
            break
        selected.append(line)
        used += extra
    if not selected:
        return None
    if not found:
        # 前面一章摘要都没有（AITRUST 第 6 条）：~~每一章各写一句「这一章还没有摘要」~~，合成一句。有的有、有的没有照旧一章一行。
        return f"前情提要：{NO_RECAP.format(count=current_index)}"
    selected.reverse()
    return "前情提要：\n" + "\n".join(selected)


def _focus_line(focus: dict[str, Any], work: dict[str, Any]) -> str:
    """这一轮钉在哪，开场第一句。

    章那一种一个字没动（「当前焦点是chapter，id 为 c1。」）。整本书那一种（``{"kind": "work"}``，书里还没有章时前端
    钉在这里，2026-10-01）没有 id，~~照章那一种拼成「当前焦点是work，id 为 未知。」~~：模型读到一个「未知」的 id，
    会去找它。这里明说钉在整本书上；书里真没有章时再说一句「没有这一章可言」，别让它编出一章来。
    """
    if focus.get("kind") != "work":
        return f"当前焦点是{focus.get('kind', '未知类型')}，id 为 {focus.get('id', focus.get('chapterId', '未知'))}。"
    if work.get("chapters"):
        return "当前焦点是整本书（work），没有落在哪一章上。"
    return (
        "当前焦点是整本书（work）：这本书还没有任何章，没有「这一章」可言，开场清单里也没有正文、选区和章纲。"
        # 笔记（G 单，10-15 起 AI 能提）不要章，空书上照样能提；书名（F 单，10-15）也是。
        "要动正文先用 propose_chapter（action=add）提议新建一章；卷、设定卡、计划、参考资料、写作守则、笔记、书名照常可以提。"
    )


# 开场盘点那一条的开头。测试和 `collab` 都不认它——认的是 `thread.opening_text` 那一格；它只是让模型一眼看出这一条是谁说的。
# 开场盘点那一条的开头：定在 `settings.OPENING_LEAD`（OpenAI 兼容那条路上照它认出那一条、和作者第一轮那一条合成一条，`opening_with_first_words`），这里照用。


def opening_inventory(work: dict[str, Any]) -> str:
    """开场盘点：这条对话开始时书里各有多少东西，每一类后面跟一句用哪个工具查（作者 2026-10-05：「在ai每个对话thread中首次协作的上下文
    中添加一个盘点……这样能够让ai有的放矢，知道应该调用什么工具去查询」）。

    - **只在一条对话的第一轮数一次**，跟着这条对话存下来（`collab.thread.opening_text`），以后每一轮在同一个位置（第一轮作者那句话
      前面）逐字一样地重放——那一截在每一轮的请求开头都一样，吃得到服务商的提示词缓存（`report-be-prompt-cache.md`）。书中途改了
      这里的数也不变，所以写明「以工具查到的为准」。
    - 是 0 也照写：「一张设定卡都没有」本身就是有用的事实，模型就不会去 read_card 一张不存在的卡。
    - 每一类后面那个工具名都是真能查到这一类的（`test_opening_inventory.py` 逐个拿注册的工具去查）；查不到的不写。
    """
    volumes = list(work.get("volumes", []))
    chapters = list(work.get("chapters", []))
    time_nodes = list(work.get("timeNodes", []))

    def outlined(items: list[dict[str, Any]]) -> int:
        return sum(1 for item in items if str(item.get("outline", "")).strip())

    concepts, relations = len(work.get("concepts", [])), len(work.get("relations", []))
    points = sum(1 for node in time_nodes if node.get("kind") == "point")
    groups = sum(1 for node in time_nodes if node.get("kind") == "folder")
    lines, nodes = len(work.get("lines", [])), len(work.get("nodes", []))
    parts = [
        f"{len(volumes)} 卷，写了卷纲的 {outlined(volumes)} 卷（list_chapters 回包的 volumes 里有每一卷的卷纲）",
        f"{len(chapters)} 章，写了章纲的 {outlined(chapters)} 章（list_chapters 列目录、标出哪几章有章纲，read_chapter 读一章的正文和章纲）",
        f"概念卡 {concepts} 张、关系卡 {relations} 张（read_timeline 填一个时刻列出那一刻在场的设定卡，read_card 读一张，分类和模板用 list_card_categories 看）",
        f"参考资料 {len(work.get('materials', []))} 份（read_material 按标题或 id 读一份，认不出时回包里列出候选）",
        f"时间点 {points} 个，另有 {groups} 个分组（read_timeline 不填，列出整条时间轴）",
        f"故事线 {lines} 条、计划节点 {nodes} 个（list_story_lines 列出各条线和线上的节点数，read_plan_node 读一个节点）",
        f"笔记 {len(work.get('notes', []))} 条（read_note 不填列出全部笔记和文件夹，填标题或 id 读一条）",
    ]
    return f"{OPENING_LEAD}：这条对话开始时书里有 " + "；".join(parts) + "。这是开这条对话时的数，书改了以工具查到的为准。"


PENDING_LISTED_LIMIT = 40
"""「还在待定的提议」那一段最多列几条（CONTROL 10-11）。更多的说一句还有几条没列。"""

VERSIONS_HINT = "（各版内容用 read_proposal_versions 看）"
"""「还在待定的提议」那一段里有几版的那一家，行尾「作者会挑一版」后面接的这一句（单子 order-be-ai-sees-versions）。"""


def _pending_with_ids(work: dict[str, Any], package: str, thread_id: str) -> str | None:
    """这条对话里还在待定的提议，**每一条带 id**（`decide_proposals` 认的就是它），按创建先后、最多 `PENDING_LISTED_LIMIT` 条。

    「最近的提议结局」那一段只列最近 20 条、不带 id，而「第 N 条」是那一条在它那一轮里的位置，几轮下来重号——模型要拍板早几轮的待定
    提议时既找不全、也指不准。这一段在「这一轮的那一段」里（历史之后、作者这句话前面），不进固定段，提示词缓存不受影响。
    """
    pending = list_thread_items(package, thread_id, limit=PENDING_LISTED_LIMIT, status="pending")
    if not pending:
        return None
    # 同一家几版（继续抽卡出来的，作者 10-28 起几版并行）：写明是同一处的第几版，别当成几处不同的改动；各版的内容这里不给，行尾说用哪个工具看
    # （单子 order-be-ai-sees-versions，`VERSIONS_HINT`）。只有一版的不说。
    totals = _version_totals(package, pending)
    lines = [
        "｜".join([f"id：{item['id']}", f"第 {item['position'] + 1} 条", str(item["kind"]), _proposal_target_name(work, item),
                  *([f"{version_label(item['versionNumber'], totals[item['id']])}，作者会挑一版{VERSIONS_HINT}"] if totals[item["id"]] > 1 else [])])
        for item in pending
    ]
    more = count_thread_items(package, thread_id, "pending") - len(pending)
    if more > 0:
        lines.append(f"（另有 {more} 条更早的待定提议没列出来）")
    return (f"这条对话里还在待定的提议（按创建顺序，最多 {PENDING_LISTED_LIMIT} 条；"
            "作者要采纳或拒绝其中哪几条时用 decide_proposals，认的是这里的 id）：\n" + "\n".join(lines))


def _version_totals(package: str, items: list[dict[str, Any]]) -> dict[str, int]:
    """这几条各是「共几版」（同一家几版，`change_set.versions_of`）。回包里只有第几版和根，共几版要另问一次。"""
    return {item_id: total for item_id, (_, _, total) in versions_of(package, [str(item["id"]) for item in items]).items()}


def _outcome_of(item: dict[str, Any]) -> tuple[str, str | None]:
    """一条提议的结局怎么跟模型说（「最近的提议结局」那一段、`read_proposal_versions`）：（结局，作者理由）。作者理由只有作者自己写的那种才有。"""
    status = item["status"]
    # 理由那一格是程序写的那几句，不是作者写的，照实说是怎么拒的，不挂「作者理由」：
    # - ~~重新抽卡拒的（作者 2026-10-15）~~：10-28 起不再自动拒，认的是旧书里那时候拒掉的那几条；
    # - 采纳同一家里的一版时自动拒掉的别的版本（作者 10-28，「选了版本 N，自动拒绝」）；
    # - 作者点「舍弃全部」拒的（作者 10-28）：是作者的意思，说成「放弃（舍弃全部）」。
    note = item.get("outcomeNote")
    machine = note == REROLL_REJECT_NOTE or (isinstance(note, str) and AUTO_REJECT_NOTE_PATTERN.fullmatch(note) is not None)
    if status == "adopted":
        outcome = "作者改过后采纳" if item["editedByAuthor"] else "已采纳"
    elif status == "rejected":
        outcome = str(note) if machine else f"放弃（{REJECT_VERSIONS_NOTE}）" if note == REJECT_VERSIONS_NOTE else "放弃"
    elif status == "pending":
        outcome = "还在待定"
    elif status == "superseded":
        outcome = "已被同组选择取代"
    elif status == "reverted":
        # Legacy rows only: since 2026-09-23 an undo returns the item to
        # `pending` (author: "撤销后可以再应用"), so it reports as 还在待定.
        outcome = "采纳后已撤回"
    else:
        outcome = "已失效"
    return outcome, str(note) if note and not machine and note != REJECT_VERSIONS_NOTE else None


def _proposal_outcomes(work: dict[str, Any], package: str, thread_id: str) -> str | None:
    items = list_thread_items(package, thread_id, limit=20)
    if not items:
        return None
    totals = _version_totals(package, items)
    lines: list[str] = []
    for item in items:
        outcome, reason = _outcome_of(item)
        # 同一家几版（作者 10-28 起几版并行）：结局前面写明是第几版，几条是同一处的几个版本、不是几处改动。
        version = [version_label(item["versionNumber"], totals[item["id"]])] if totals[item["id"]] > 1 else []
        fields = [f"第 {item['position'] + 1} 条", str(item["kind"]),
                  _proposal_target_name(work, item), *version, outcome]
        if item["status"] == "adopted" and item["editedByAuthor"]:
            current = _current_payload_text(item["payload"])
            if current:
                fields.append(f"当前内容：{current}")
        if reason is not None:
            fields.append(f"作者理由：{reason}")
        lines.append("｜".join(fields))
    recent = "这条对话最近的提议结局（最多 20 条，按创建顺序）：\n" + "\n".join(lines)
    pending = _pending_with_ids(work, package, thread_id)
    return recent if pending is None else f"{recent}\n{pending}"

def _user_message(payload: dict[str, Any]) -> tuple[dict[str, Any], str]:
    messages = payload.get("messages")
    if not isinstance(messages, list):
        raise TypeError("messages must be a list")
    users = [item for item in messages if isinstance(item, dict) and item.get("role") == "user"]
    if not users:
        raise ValueError("a user message is required")
    latest = users[-1]
    content = latest.get("content", "")
    return latest, content if isinstance(content, str) else json.dumps(content, ensure_ascii=False)

async def _settle_previous_rounds(package: str, thread_id: str, timeout: float = 10.0) -> None:
    """同一条对话上一轮还在跑就先等它收尾，最多 `timeout` 秒（作者 2026-10-15 停止回复：「停掉以后马上发下一轮，不许撞上『上一轮还没
    结束』的 409 / 卡死」）。

    作者点停止，前端当场就能再发；后端那一轮是在被取消的那一下收尾时才存进库（`dispatch` 的 `scoped_body`），两件事隔着几十毫秒。不等
    的话，新一轮读历史时看不见刚停掉的那一轮；停掉的是第一轮时，还会以为这条对话是新的、再放一份开场盘点。等不到（另一个标签页那一轮
    真的还在跑）就照常往下，不拦、不报错。
    """
    deadline = time.monotonic() + timeout
    while running_rounds(package, thread_id) and time.monotonic() < deadline:
        await asyncio.sleep(0.05)


# 等这一轮在后端收完最多等几秒（`GET …/runs/{run_id}/settled`，单子 order-be-auto-stop 第二条）：作者停下时还在线程里写书的那一笔平常几十毫秒；
# 等满了还在跑的是另一个标签页那一轮真的还在跑，回 `settled: false`。
RUN_SETTLE_SECONDS = 30.0


async def wait_run_settled(package: str, thread_id: str, run_id: str) -> dict[str, Any]:
    """这一轮（前端发出去时带的 AG-UI runId）在后端收完了再回：`{runId, settled, adopted}`（`AgentRunSettled`）。

    「收完」= 这一轮从 `collab.running_rounds` 里划掉了：存下去了，作者停下时还在线程里写书的那一笔（`AgentDeps.hold`）也写完、补记进这一轮了。
    `adopted` 从存下的这一轮里读（`collab.round_ai_adopted`）。等满 `RUN_SETTLE_SECONDS` 还在跑：`settled` 是 `false`，`adopted` 照此刻存下的。"""
    deadline = time.monotonic() + RUN_SETTLE_SECONDS
    settled = True
    while run_running(package, thread_id, run_id):
        if time.monotonic() >= deadline:
            settled = False
            break
        await asyncio.sleep(0.05)
    adopted = await asyncio.to_thread(round_ai_adopted, package, thread_id, run_id)
    return {"runId": run_id, "settled": settled, "adopted": adopted}


def _reply_text(messages: Sequence[Any]) -> str:
    """这一轮 AI 说的话（原回复，不是人设改写的）：每一次回复里的文字块按先后、块与块之间空一行。起标题那一次用（`thread_title`）。"""
    from pydantic_ai.messages import ModelResponse, TextPart

    return "\n\n".join(part.content.strip() for message in messages if isinstance(message, ModelResponse)
                       for part in message.parts if isinstance(part, TextPart) and part.content.strip())


def _without_unanswered_calls(messages: list[Any]) -> tuple[list[Any], bool]:
    """停掉的那一轮存下去之前：没拿到结果的工具调用拿掉（作者 2026-10-15 停止回复：「停在一条提议正写到一半的时候：要么那一条完整记下，
    要么完全没有，不许留半截」）。

    - 参数还在流的那一次（在那条 `interrupted` 的回复里）：工具没跑，清单里什么都没写；存下来的话这一轮里留着一段半截的参数，界面
      「过程」里是一条没头没尾的「提议」，对话回包里 `args` 是 `null`。拿掉就是「完全没有」。
    - 参数流完、工具已经开跑的那一次（在一条完整的回复里）：同步工具跑在线程里，取消打不断，那一条会**整条**写进清单（`append_item`
      是一个事务）；它的结果晚于这一轮存下去，由 `AgentDeps.close` 补记进这一轮。消息里照样拿掉（没有结果的调用放回历史，服务商不收）。
      第二个返回值说有没有这一种：有的话这一轮得存，补记才有地方落。

    文字照留：说到一半的那段话就是作者看见的那一段。
    """
    from dataclasses import replace

    from pydantic_ai.messages import ModelRequest, ModelResponse

    answered = {
        part.tool_call_id for message in messages if isinstance(message, ModelRequest)
        for part in message.parts if part.part_kind in ("tool-return", "retry-prompt") and part.tool_call_id
    }
    kept: list[Any] = []
    running = False
    for message in messages:
        if isinstance(message, ModelResponse):
            parts = [part for part in message.parts
                     if not (part.part_kind == "tool-call" and part.tool_call_id not in answered)]
            if len(parts) != len(message.parts) and message.state != "interrupted":
                running = True
            if not parts:
                continue
            message = replace(message, parts=parts)
        kept.append(message)
    return kept, running


def _this_round_messages(messages: list[Any], run_id: str) -> list[Any]:
    """这一轮跑到断掉为止的消息，切法和跑完时的 `result.new_messages()` 一样。

    `capture_run_messages` 给的是整份历史加这一轮。AG-UI 从历史续跑：作者这一句是历史末尾那条请求，
    会被打上这一轮的 run_id，却不算新消息（`_restore_user_prompt` 从 `round.user_message` 补回）。
    所以从这一轮的第一条模型回复切起。模型一开口就断时 pydantic-ai 留一条空回复，什么都没说就不算。
    """
    from pydantic_ai.messages import ModelResponse

    start = next(
        (index for index, message in enumerate(messages)
         if isinstance(message, ModelResponse) and message.run_id == run_id),
        None,
    )
    return [] if start is None else [message for message in messages[start:] if message.parts]


def chat_model_settings(package: str | None, cache_key: str | None = None, choice: dict[str, Any] | None = None) -> Any:
    """这一轮发给服务商的模型参数：思考深度那一格，**存的哪一档就发哪一档**（`settings.reasoning_effort`）。

    抽出来是为了让「发出去的 `openai_reasoning_effort` 就是存的那一档」能单独测（`tests/test_settings.py`）。服务商不认、
    认不到这么高时怎么退，归 `EffortRetryModel`，不在这里。

    `cache_key`：显式的缓存参数（OpenAI 的 `prompt_cache_key`），`dispatch` 按脉络 id 给，同一条脉络的每一轮落到服务商同一份缓存上
    （作者 10-05：提示词缓存）。不认它的服务商点名拒了就去掉重发、并记住这一家，下一轮不再带（`EffortRetryModel._completions_create`）。
    """
    from typing import cast

    from pydantic_ai.models.openai import OpenAIChatModelSettings
    # `choice`：这一轮请求里带了作者选的那一个，思考深度照它（同模型那一格，`settings.chosen_agent`）。
    settings = OpenAIChatModelSettings(openai_reasoning_effort=cast(Any, reasoning_effort(package, choice)))
    if cache_key is not None:
        settings["openai_prompt_cache_key"] = cache_key
    return settings


# 每一轮用了多少、命中服务商缓存多少，记一行进后端日志（作者 10-05 要的提示词缓存配好之后，看得出吃没吃到）。
#
# **挂在 `uvicorn.error` 上**：开发那台（`uvicorn … --log-level info`）只给 uvicorn 自己那几个 logger 配了输出，`backend.*` 的 INFO
# 落到没有处理器的根上就丢了（8000 的日志里一条都没有）；便携包那边 `launcher.start_logging` 把根设成 INFO、写进 `data/logs`，这一个
# 传到根上照样落盘。两处都看得见。
#
# **只记数**：脉络 id、这一轮的 id、请求了几次、三样 token 数。不记 key、不记作者的话和正文——这一行要能原样贴给别人看。
_USAGE_LOG = logging.getLogger("uvicorn.error")


def _cache_hit_tokens(usage: Any) -> int:
    """命中缓存的输入 token。pydantic-ai 认得的（OpenAI 那种 `prompt_tokens_details.cached_tokens`）在 `cache_read_tokens` 里；没有就按
    `collab.CACHE_HIT_FIELDS` 从 `details` 里取。"""
    read = int(getattr(usage, "cache_read_tokens", 0) or 0)
    if read:
        return read
    details = getattr(usage, "details", None) or {}
    for name in CACHE_HIT_FIELDS:
        hit = details.get(name)
        if isinstance(hit, int) and hit:
            return hit
    return 0


def _cache_fields(responses: list[Any]) -> str:
    """这一轮服务商回报的、名字带 `cache` 的每一个数（几次请求加起来），`名字=值` 逐个列，按名字排；一个都没有写 `none`。"""
    totals: dict[str, int] = {}
    for response in responses:
        for name, value in (getattr(response.usage, "details", None) or {}).items():
            if "cache" in name.lower() and isinstance(value, int):
                totals[name] = totals.get(name, 0) + value
    return " ".join(f"{name}={value}" for name, value in sorted(totals.items())) or "none"


def _clock() -> float:
    """这一轮计时用的钟（秒，单调）。测试换成假钟，好让「首字」「结束」落在给定的时刻上。"""
    return time.monotonic()


def round_usage(messages: list[Any], *, started: float, first_output: float | None, ended: float) -> dict[str, Any]:
    """这一轮用了多少，进 `collab.round_usage`。

    - `requests` 和四样 token：`collab.round_token_usage`（旧轮次读的时候从存档推也是它，口径一处）。
    - `elapsedMs`：从收到这一轮（`started`）到存下这一轮（`ended`）；`firstTokenMs`：到模型吐出第一块（`first_output`），一块都没吐是 `None`。
    """
    return {
        **round_token_usage(messages),
        "elapsedMs": round((ended - started) * 1000),
        "firstTokenMs": None if first_output is None else round((first_output - started) * 1000),
    }


async def _measure_request(ctx: Any, request_context: Any) -> Any:
    """每一次请求发出去之前，按字估真发出去的整份（单 33 第一步 ②，`context_length.estimate_request`：消息、instructions、工具说明），记进这一轮
    （`AgentDeps.request_sizes`）。只量不改，回原来那一份；量不出来就不记这一次，不挡请求。"""
    sizes = getattr(getattr(ctx, "deps", None), "request_sizes", None)
    if isinstance(sizes, list):
        try:
            params = request_context.model_request_parameters
            tools = [*(params.function_tools or ()), *(params.output_tools or ())]
            sizes.append(estimate_request(request_context.messages, params.instruction_parts or (), tools,
                                          _system_prompts_not_in(request_context.messages)))
        except Exception:  # noqa: BLE001 - 只是量，什么错都不该挡这一次请求
            _USAGE_LOG.debug("量这一次请求没量成", exc_info=True)
    return request_context


def _system_prompts_not_in(messages: Sequence[Any]) -> tuple[str, ...]:
    """agent 自己的那两段系统提示（`Agent(system_prompt=…)`），钩子看到的消息里没有时才另算（单子 order-compaction-fix 第 5 条）：AG-UI 那一路
    它们是在服务商那一侧放回去的（`ReinjectSystemPrompt`），钩子这时还看不到，可每一次请求都真发了（COMPACTHINT 拿服务商收到的请求体核过）。
    消息里已经带着（别的路）就不重复算——那时它们在消息里，照消息算。"""
    if any(getattr(part, "part_kind", None) == "system-prompt" for message in messages for part in getattr(message, "parts", ())):
        return ()
    return tuple(str(prompt) for prompt in _get_agent()._system_prompts)


def current_fixed_tokens() -> int:
    """这一刻按字估一份「每一次请求都带的那一截」（`context_length.history_budget` 在这条对话还没有第一次请求的记录时用：新对话、旧轮次）：
    系统提示、可用技能那一段、全部登记的工具说明。开场上下文和作者那一句这时还不知道，不算；全局锁定时实际发的工具少几个，这里照全部算（宁多勿少）。"""
    agent = _get_agent()
    skills = skills_prompt_section()
    tools = [tool.tool_def for tool in agent._function_toolset.tools.values()]
    return estimate_request([], [SimpleNamespace(content=skills)] if skills else [], tools, agent._system_prompts).fixed


def first_request_record(sizes: Sequence[RequestSize], messages: Sequence[Any], history_tokens: int) -> dict[str, Any] | None:
    """这一轮第一次请求有多大（进 `collab.round_first_request`，CONTROL 11-11 定的认法）：按字估的整份（`sizes` 第一个）、其中重发的历史那一截
    （`history_tokens`）、instructions + 工具说明那一截，和服务商给那一次报的输入 / 输出（这一轮第一条模型回复自带的 `usage`；没报——同
    `collab.round_token_usage` 的认法，输入输出都是 0、`details` 空——是 `None`）。一次都没量到是 `None`（不记这一行）。"""
    if not sizes:
        return None
    first = sizes[0]
    record: dict[str, Any] = {"estimatedTokens": first.total, "historyTokens": min(history_tokens, first.total), "fixedTokens": first.fixed,
                              "inputTokens": None, "outputTokens": None}
    replies = model_replies(list(messages))
    if replies:
        usage = replies[0].usage
        if usage.input_tokens or usage.output_tokens or dict(getattr(usage, "details", None) or {}):
            record["inputTokens"], record["outputTokens"] = int(usage.input_tokens or 0), int(usage.output_tokens or 0)
    return record


def thread_is_the_cause(error: Exception, deps: Any) -> bool:
    """这一轮因为太长失败（`run_errors.CONTEXT_TOO_LONG`），而且重发的历史是撞的那一次请求的大头（`THREAD_CAUSE_SHARE`）：对话本身太长（单 33 第二步），
    缩小范围没用。一轮里自己读的太多（历史不大）照旧是「缩小范围」那一句。"""
    sizes = getattr(deps, "request_sizes", None)
    if run_error_code(error) != CONTEXT_TOO_LONG or not sizes:
        return False
    return int(getattr(deps, "history_tokens", 0)) >= THREAD_CAUSE_SHARE * sizes[-1].total


def learn_from_too_long(package: str, thread_id: str, selection: Mapping[str, Any] | None, sizes: Sequence[RequestSize],
                        error: Exception) -> None:
    """这一轮因为太长失败了（`run_errors.CONTEXT_TOO_LONG`）：撞的那一次请求有多大（按字估，乘这条对话的校准），记成这个模型「能接多长」往下调
    （`settings.learn_context_window`，只记更小的）。选的模型认不出档案、一次都没量到就不记；记不下（设置写不了）也不挡报错那一路。"""
    if run_error_code(error) != CONTEXT_TOO_LONG or not sizes or not selection:
        return
    profile_id, model = selection.get("profileId"), selection.get("model")
    if not isinstance(profile_id, str) or not isinstance(model, str):
        return
    try:
        from .settings import learn_context_window
        factor = calibration(first_request_size(package, thread_id))
        learn_context_window(profile_id, model, math.ceil(sizes[-1].total * factor))
    except Exception:  # noqa: BLE001 - 记不下就算了，作者看到的报错照旧
        _USAGE_LOG.exception("记「能接多长」没记成")


# 一轮进行中，底下那一行一直更新（作者 10-16：「加载的时候，「↑ 1.1M · ↓ 1.1k · 缓存 读 1.1M · 1 min 45 s · 25 tok/s」能不能一直更新呢」）：
# 事件流里插 AG-UI 的 CUSTOM 事件，名字是这一个，值是这一刻的用量和模型（`live_round_usage` / `_LiveRound.snapshot`）。开跑一份、每一步结束一份
# （真数）、出字时最多隔 `LIVE_USAGE_EVERY` 秒一份。只给界面画，**不写库**：一轮结束照旧以 `round_usage` 那一份为准。
LIVE_USAGE_EVENT = "navelstar.round_live"
LIVE_USAGE_EVERY = 1.0
# 这一步还没结束、服务商流里也没给输出计数（多数中转只在一步结束时给）时，↓ 按这一步已经收到的字估：已经结束的那几步有真数，就照它们
# 「真 token ÷ 字数」折（同一轮、同一个模型最接近，看不见的推理 token 也折进去了）；还没有，就用这个数。0.7 是作者《魔法少女放送中》
# 存下的 172 条回复（正文、思考、工具参数加起来不少于 20 字的）「输出 token ÷ 字数」的中位数（10-16 量的；各模型 0.4–1.3）。
ESTIMATE_TOKENS_PER_CHAR = 0.7


def _live_clock() -> float:
    """进行中那一行用的钟。和 `_clock` 一样是单调钟，**另起一个**：`round_usage` 的测试按调用次数把 `_clock` 换成排好的几个时刻，这里不占它的次数。"""
    return time.monotonic()


def _part_chars(part: Any) -> int:
    """一块回复里模型写出来的字：正文、思考的字数，工具调用的参数（JSON 文本）。"""
    kind = getattr(part, "part_kind", None)
    if kind in ("text", "thinking"):
        content = getattr(part, "content", "")
        return len(content) if isinstance(content, str) else 0
    if kind == "tool-call":
        args = getattr(part, "args", None)
        return len(args) if isinstance(args, str) else len(json.dumps(args, ensure_ascii=False)) if args else 0
    return 0


def _delta_chars(delta: Any) -> int:
    """流过来的一小段里的字（同 `_part_chars` 的口径）。"""
    kind = getattr(delta, "part_delta_kind", None)
    if kind in ("text", "thinking"):
        content = getattr(delta, "content_delta", None)
        return len(content) if isinstance(content, str) else 0
    if kind == "tool_call":
        args = getattr(delta, "args_delta", None)
        return len(args) if isinstance(args, str) else len(json.dumps(args, ensure_ascii=False)) if args else 0
    return 0


def live_round_usage(responses: list[Any], *, streaming: Any | None, streaming_chars: int, started: float,
                     first_output: float | None, now: float) -> dict[str, Any]:
    """一轮进行中这一刻用了多少（`_LiveRound.snapshot` 交给界面，不写库）。

    - 已经结束的那几步：`collab.round_token_usage`，和结束后存的一个口径。
    - 正在流的那一步（`streaming`，模型层交过来的 `StreamedResponse`）：服务商中途给了用量（输入、缓存、输出）照加，是真数。输出那一格
      **追不上已经收到的字**（没给是 0；Anthropic 开头那一块带的 1 是占位）就按字估（系数见 `ESTIMATE_TOKENS_PER_CHAR`），`outputEstimated`
      是 `True`，界面在 ↓ 和 TPS 前面写「约」；追得上（服务商逐块给累计数的）就用真数。
    - `elapsedMs` / `firstTokenMs` 照 `round_usage` 的算法，到 `now` 这一刻。
    """
    from pydantic_ai.messages import ModelResponse

    done = round_token_usage(responses)
    estimated = False
    if streaming is None:
        usage = done
    else:
        partial = streaming.usage
        reported = int(partial.output_tokens or 0)
        usage = round_token_usage([*responses, ModelResponse(parts=[], usage=partial)])
        done_chars = sum(_part_chars(part) for response in responses for part in response.parts)
        ratio = done["outputTokens"] / done_chars if done["outputTokens"] and done_chars else ESTIMATE_TOKENS_PER_CHAR
        guess = round(streaming_chars * ratio)
        if guess > reported:
            usage["outputTokens"] = (usage["outputTokens"] or 0) - reported + guess
            estimated = True
    return {
        **usage,
        "elapsedMs": round((now - started) * 1000),
        "firstTokenMs": None if first_output is None else round((first_output - started) * 1000),
        "outputEstimated": estimated,
    }


@dataclass
class _LiveRound:
    """一轮进行中那一行要的东西（`live_round_usage`）。`messages` 是 `capture_run_messages` 那一份（读回包那一段挂上），`streaming` 是正在流的
    那一步（模型层经 `settings.set_live_stream_sink` 交过来），`chars` 是这一步已经流过来的字。"""

    round_id: str
    started: float
    first_output: list[float]
    selection: dict[str, Any]
    model: Any
    # 这一轮交接写正文用了多少（`writer.WriterTally`，作者 10-26）：进行中那一行的 `writer` 那一格读它；没交接过是 `null`。
    writer: WriterTally | None = None
    messages: list[Any] | None = None
    streaming: Any | None = None
    chars: int = 0
    sent_at: float | None = None
    seq: int = 0

    def due(self) -> bool:
        return self.sent_at is None or _live_clock() - self.sent_at >= LIVE_USAGE_EVERY

    def snapshot(self) -> dict[str, Any]:
        # 批准交接单那一轮本地发的那一步不算（`model_replies`）：它不是服务商回的。
        responses = model_replies(_this_round_messages(self.messages or [], self.round_id))
        now = _live_clock()
        self.sent_at = now
        self.seq += 1
        streaming_name = getattr(self.streaming, "model_name", None) if self.streaming is not None else None
        names = responded_models(responses) + ([streaming_name] if isinstance(streaming_name, str) and streaming_name else [])
        return {
            "seq": self.seq,
            "usage": live_round_usage(responses, streaming=self.streaming, streaming_chars=self.chars, started=self.started,
                                      first_output=self.first_output[0] if self.first_output else None, now=now),
            # 形状同 `collab._model_view`：这一轮一开始就知道选的哪一个（发请求时就定了）；回包说的模型名、真发出去的那一档跟着每一步补上。
            "model": {
                "source": self.selection.get("source"), "profileName": self.selection.get("profileName"),
                "model": self.selection.get("model"), "reasoningEffort": self.selection.get("reasoningEffort"),
                "sentEfforts": sent_efforts(self.model), "responded": responded_view(names),
            },
            # 交接写正文（作者 10-26）：`{profileName, model, usesChatModel, writing, chars, outputTokens, outputEstimated}`；没在写、这一轮也没写过是
            # `null`。`usage` 照旧只算对话模型自己的。正文模型写的那一会儿，`write_prose` 每隔 `LIVE_USAGE_EVERY` 秒报一份（`ctx.emit`）。
            "writer": self.writer.live_view() if self.writer is not None else None,
        }


def log_round_usage(thread_id: str, round_id: str, messages: list[Any]) -> None:
    """这一轮（跑完的、中途断掉的都算）每一次模型请求的用量加起来，记一行。

    `cache_fields` 那一截是各家中转回报的原始名字和数（「命中是 0」时分得清是真没命中，还是命中记在了一个这里不认的名字下）。
    """
    responses = model_replies(messages)
    _USAGE_LOG.info(
        "agent usage: thread=%s round=%s model=%s requests=%d input_tokens=%d cache_hit_tokens=%d output_tokens=%d cache_fields: %s",
        thread_id, round_id, next((response.model_name for response in reversed(responses) if response.model_name), "-"),
        len(responses),
        sum(int(response.usage.input_tokens or 0) for response in responses),
        sum(_cache_hit_tokens(response.usage) for response in responses),
        sum(int(response.usage.output_tokens or 0) for response in responses),
        _cache_fields(responses),
    )


# 一轮跑挂了（模型报错、服务商回非 2xx、我们自己拼请求时抛了）也记一行（作者 10-05：聊天整轮没回应，8000 日志里什么都没有——AG-UI 把
# 异常变成 RUN_ERROR 发给浏览器，后端一个字不记）。只记：异常类型、服务商回的状态码和错误文字（截到 `_ERROR_DETAIL_LIMIT` 个字）、
# 我们自己代码里最里面那一处（文件:行 函数名）。key、作者的话、上下文清单、正文都不记：错误文字里要是原样回显了它们，换成「…」。
_ERROR_DETAIL_LIMIT = 200
_KEY_PATTERNS = (re.compile(r"sk-[A-Za-z0-9_\-]{6,}"), re.compile(r"(?i)bearer\s+\S+"))


def _error_detail(error: BaseException) -> str:
    """服务商回的错误文字：`ModelHTTPError.body` 里的 `error.message`（OpenAI 那种）、`message` / `detail`，都没有就整份；不是服务商的错就是异常本身的字。"""
    body = getattr(error, "body", None)
    if isinstance(body, dict):
        inner = body.get("error")
        found = inner.get("message") if isinstance(inner, dict) else inner
        found = found or body.get("message") or body.get("detail")
        return str(found) if found else json.dumps(body, ensure_ascii=False)
    if isinstance(body, bytes):
        return body.decode("utf-8", "replace")
    if isinstance(body, str) and body:
        return body
    return str(error)


def _innermost_backend_frame(error: BaseException) -> str:
    """调用链里最里面那一处我们自己的代码（`backend/…`）：`backend/settings.py:812 mark_cache_breakpoints`。找不到写 `-`。"""
    import traceback

    frames = [frame for frame in traceback.extract_tb(error.__traceback__) if "/backend/" in frame.filename.replace("\\", "/")]
    if not frames:
        return "-"
    frame = frames[-1]
    path = frame.filename.replace("\\", "/")
    return f"backend/{path.rsplit('/backend/', 1)[1]}:{frame.lineno} {frame.name}"


def describe_run_error(error: BaseException, secrets: tuple[str, ...] = ()) -> str:
    """`error=类型 status=状态码 at=那一处 detail=错误文字`，一行；`secrets` 里的字（key、作者的话、上下文清单……）出现在错误文字里就换成「…」。"""
    detail = _error_detail(error)
    for secret in sorted((one for one in secrets if one and len(one.strip()) >= 4), key=len, reverse=True):
        detail = detail.replace(secret, "…")
    for pattern in _KEY_PATTERNS:
        detail = pattern.sub("…", detail)
    detail = " ".join(detail.split())
    if len(detail) > _ERROR_DETAIL_LIMIT:
        detail = detail[:_ERROR_DETAIL_LIMIT] + "…"
    status = getattr(error, "status_code", None)
    return f"error={type(error).__name__} status={status if isinstance(status, int) else '-'} at={_innermost_backend_frame(error)} detail={detail}"


def log_run_failure(thread_id: str, round_id: str, model_name: str, error: BaseException, secrets: tuple[str, ...]) -> None:
    """记一行；记日志本身出了错也不往外抛（不能盖掉原来那个错，浏览器那边照样收到 RUN_ERROR）。"""
    try:
        _USAGE_LOG.warning("agent run failed: thread=%s round=%s model=%s %s",
                           thread_id, round_id, model_name, describe_run_error(error, secrets))
    except Exception:  # noqa: BLE001 - 见上
        _USAGE_LOG.warning("agent run failed: thread=%s round=%s model=%s error=%s (detail unavailable)",
                           thread_id, round_id, model_name, type(error).__name__)


@functools.cache
def _live_usage_event_class() -> Any:
    """进行中那一份走 pydantic-ai 自己的 CUSTOM 事件（登记名就是 `LIVE_USAGE_EVENT`），AG-UI 那一层（`handle_custom_event`）把 `to_payload()`
    原样放进 `value`。不直接 import `ag_ui`：它只是 pydantic-ai 带进来的，运行清单（`requirements-runtime.txt`）里没有它。只造一次：同一个名字
    pydantic-ai 只许登记一回。"""
    from pydantic_ai.messages import CustomEvent

    @dataclass(kw_only=True)
    class LiveUsageEvent(CustomEvent, name=LIVE_USAGE_EVENT):
        snapshot: dict[str, Any] = field(default_factory=dict)

        def to_payload(self) -> Any:
            return self.snapshot

    return LiveUsageEvent


# 对话模型自己的回复没说完就断了（AITRUST 第 2 条）：这一轮末尾说一句（`_reply_cut`）。正文那一路见 `writer.CUT_SENTENCES`。
REPLY_CUT_SENTENCES: dict[str, str] = {
    "length": "（回复未写完：已达到模型的输出长度上限。）",
    "content_filter": "（回复未写完：服务商的内容审核拦截了后面的内容。）",
}


def _reply_cut(messages: list[Any], noted: list[str]) -> list[Any]:
    """这一轮最后那一条回复是因为长度上限 / 内容拦截断掉的、而且已经说了字：末尾加一段那一句（`REPLY_CUT_SENTENCES`），记进 `noted`（事件流
    收尾时推出去）。存下的、下一轮重发给模型的都是加过的这一份。没断的原样交回。"""
    from pydantic_ai.messages import ModelResponse, TextPart

    last = next((index for index in range(len(messages) - 1, -1, -1) if isinstance(messages[index], ModelResponse)), None)
    if last is None:
        return messages
    response = messages[last]
    note = REPLY_CUT_SENTENCES.get(str(response.finish_reason))
    if note is None or not any(isinstance(part, TextPart) and part.content.strip() for part in response.parts):
        return messages
    noted.append(note)
    return [*messages[:last], replace(response, parts=[*response.parts, TextPart(note)]), *messages[last + 1:]]


def _failure_logging_adapter(report: Callable[[Exception], None], on_output: Callable[[], None] = lambda: None,
                             live: _LiveRound | None = None,
                             describe: Callable[[BaseException], str] = describe_run_error,
                             local_call: Callable[[Any], bool] = lambda _call_id: False,
                             refine_code: Callable[[str | None, Exception], str | None] = lambda code, _error: code,
                             persona: PersonaRound | None = None, reply_note: Callable[[], str | None] = lambda: None) -> Any:
    """AG-UI 的适配器换成「出错时先 `report` 再照旧发 RUN_ERROR」的那一个：异常只有在事件流的 `on_error` 里还拿得到原物。

    出错说人话（作者 10-21 转来的使用意见第 5 条，`run_errors`）：认得出的几类，RUN_ERROR 的 `message` 换成那一句中文、带上 `code`；认不出的
    照旧是原文、不带 `code`。两种都把原文放进 `rawEvent.detail`——`describe` 打过码的那一行（同记日志那一行：key、作者的话、上下文清单
    换成「…」），前端收进「详情」。

    `on_output`：模型每吐出一块（字、思考、工具调用）开头那一下报一声——这一轮的「首字」是第一声（`round_usage` 的 `first_output`，作者 2026-10-15）。

    `live`：这一轮进行中那一行（作者 10-16，`LIVE_USAGE_EVENT`）。开跑那一下（`RUN_STARTED` 之后）报一份；每一步开头把那一步的字数清零、流过来的字
    记上，最多隔 `LIVE_USAGE_EVERY` 秒报一份（估算的）；每一步结束（转去调工具、或者整轮跑完，那时这一步已经进了 `capture_run_messages`）报一份真数。
    出错、停掉不另报：界面停在最后那一份。

    工具调用的 `TOOL_CALL_END` 压到**这一次回复流完**再发（作者 10-21 转来另一位用户的包：`gemini-4-argon` 走中转，一次回复并行调 5 个工具，
    协作栏报「这一轮没有说完：Cannot send 'TOOL_CALL_ARGS' event: No active tool call found with ID …」）。pydantic-ai 同一时刻只开一块：
    下一块一开始，模型那一层就给上一块发 `PartEndEvent`，AG-UI 跟着发 `TOOL_CALL_END`；中转把几个并行调用的参数交错着发（0、1、0、1），
    前一个调用后来的片段就落在它的 END 后面，`@ag-ui/client` 的校验不许（几个调用同时开着它许）。下一块开始那一刻，流里没有任何东西说得出
    前一个调用还有没有片段要来，所以只能等这一次回复真流完：最后那一块的 `PartEndEvent`（`next_part_kind` 是 `None`），把压着的按收到 PartEnd
    的先后一起发。`START` / `ARGS` 照旧边流边发、位置不动（提议卡的 live 预览靠它们）；一次回复只有一个工具调用、或工具调用就是最后一块的，
    事件和原来逐条一样。另两处兜底：最后一块不是字、思考、工具调用的（内置工具的回包、文件，模型那一层不给它发 PartEnd），转去调工具那一下
    （`after_response`）发；出错时 pydantic-ai 给开着的那一块补一个收尾（`next_part_kind` 也是 `None`），那时一块都没开着的（我们自己的钩子在两块
    之间抛了），`on_error` 在 RUN_ERROR 之前发——`@ag-ui/client` 在 RUN_ERROR 之后一个事件都不收，`RUN_FINISHED` 时还开着工具调用也不收。作者点
    停止是浏览器掐断连接，之后什么都不发，不用管。存进库的那一份不经过这里。

    `persona`：这一轮开着人设、选了一个（作者 11-12，单子 order-be-persona，`persona.PersonaRound`）。主请求本身一个字不变，它的回复文字照常以
    `TEXT_MESSAGE_*` 推给前端、和没开人设时一样（作者 11-12「先显示原回复，改写好了再换掉」，单子 order-persona-3），同时交给 `persona.take_text`
    攒一份给改写用；开跑那一下推一条 `PERSONA_EVENT`（waiting，带开跑那一刻的 `showOriginalWhileRewriting`）。~~回复文字不推、只攒着~~。主请求跑完、
    这一轮存好以后，`RUN_FINISHED` 之前接着跑人设改写那一次，改写的字流式推出去（writing → delta → done，`persona.rewrite`）；改写那一次自动重试的提示
    走同一个旁路（`source` 是 persona）。主请求出错：`RUN_ERROR` 之前补一条 done（skipped），前端照原回复显示那一截。没开人设（`None`）：和原来逐条一样。
    """
    from pydantic_ai.messages import BaseToolCallPart
    from pydantic_ai.ui.ag_ui import AGUIAdapter, AGUIEventStream

    live_usage_event = _live_usage_event_class()

    class FailureLoggingEventStream(AGUIEventStream):  # type: ignore[type-arg]
        def __post_init__(self) -> None:
            super().__post_init__()
            # 这一次回复里收到了 PartEnd、`TOOL_CALL_END` 还压着的工具调用：tool_call_id → 那一个 PartEndEvent，按收到的先后。
            self.held_tool_call_ends: dict[str, Any] = {}

        async def release_tool_call_ends(self) -> Any:
            held = list(self.held_tool_call_ends.values())
            self.held_tool_call_ends.clear()
            for end in held:
                async for event in super().handle_part_end(end):
                    # 从 `handle_event` 走过来的才有时间戳（AG-UI 那一层在那儿补）；出错、转去调工具那两处是直接调的，这里补上。
                    if event.timestamp is None:
                        event.timestamp = self._get_timestamp()
                    yield event

        async def handle_part_end(self, event: Any) -> Any:
            tool_call = isinstance(event.part, BaseToolCallPart)
            if tool_call:
                self.held_tool_call_ends[event.part.tool_call_id] = event
            if event.next_part_kind is None:  # 这一次回复的最后一块（出错时补的那一个收尾也是 None）
                async for one in self.release_tool_call_ends():
                    yield one
            if not tool_call:
                async for one in super().handle_part_end(event):
                    yield one

        async def transform_stream(self, stream: Any, on_complete: Any = None, on_cancel: Any = None) -> Any:
            # 服务商临时出错自动重试的那一条提示（`auto_retry`，作者 11-11）要在等之前就到客户端：agent 那一条事件流套一层旁路
            # （`auto_retry.with_side_events`），重试那一下推进来的当场交出去（RETRY2，CONTROL 11-11）。
            async for event in super().transform_stream(auto_retry.with_side_events(stream), on_complete=on_complete, on_cancel=on_cancel):
                yield event

        async def on_error(self, error: Exception) -> Any:
            report(error)
            async for one in self.release_tool_call_ends():
                yield one
            # 开着人设：主请求的回复文字一直没推出去，RUN_ERROR 之后什么都不收了——之前补一条 done（skipped），前端照原回复显示已经说出来的那一截。
            if persona is not None:
                async for one in self.persona_events(persona.skipped()):
                    yield one
            # 认出来的那一类；`refine_code` 再看一眼（`dispatch` 给的：对话本身太长换成 `THREAD_TOO_LONG`，单 33 第二步）。
            code = refine_code(run_error_code(error), error)
            async for event in super().on_error(error):
                # 交出来的就是那一条 RunErrorEvent（不 import `ag_ui`：它只是 pydantic-ai 带进来的，运行清单里没有它），几格就地改。
                run_error: Any = event
                if code is not None:
                    run_error.code = code
                    run_error.message = RUN_ERROR_SENTENCES[code]
                # 已自动重试过一次才失败的（`auto_retry`，作者 11-11）：前端照它在那一句前面加「已自动重试 1 次」那一类话。
                run_error.raw_event = {"detail": describe(error), "autoRetried": auto_retry.was_retried(error)}
                yield run_error

        async def live_events(self) -> Any:
            assert live is not None
            async for event in self.handle_custom_event(live_usage_event(snapshot=live.snapshot())):
                yield event

        async def before_stream(self) -> Any:
            async for event in super().before_stream():
                yield event
            if live is not None:
                async for one in self.live_events():
                    yield one
            if persona is not None:
                async for one in self.persona_events(persona.waiting()):
                    yield one

        async def persona_events(self, event: Any) -> Any:
            async for one in self.handle_custom_event(event):
                if one.timestamp is None:
                    one.timestamp = self._get_timestamp()
                yield one

        async def after_stream(self) -> Any:
            # 开着人设、主请求好好跑完了（这一轮已经存进库，`on_complete`）：RUN_FINISHED 之前接着跑人设改写那一次。出错的已经在 `on_error` 补过 done。
            # 改写那一次在旁路里跑（`auto_retry.with_side_events`）：服务商临时出错自动重试的提示当场推出去，标成 persona。
            if persona is not None and not self._error and not self._cancelled_run:
                with auto_retry.writing_as("persona"):
                    async for event in auto_retry.with_side_events(persona.rewrite()):
                        async for one in self.persona_events(event):
                            yield one
            # 对话模型自己的回复被长度截断 / 内容拦截断了（AITRUST 第 2 条，`_reply_cut`）：这一轮照常收尾，末尾另起一段说一句（存下的那一份里也有它）。
            note = reply_note()
            if note is not None and not self._error and not self._cancelled_run:
                from pydantic_ai.messages import TextPart

                part = TextPart(note)
                async for event in super().handle_text_start(part):
                    yield event
                async for event in super().handle_text_end(part):
                    yield event
            async for event in super().after_stream():
                yield event

        # 开着人设：回复文字照常推（TEXT_MESSAGE_START / CONTENT / END 和没开人设时逐条一样，单子 order-persona-3），同时攒一份给改写用。
        # ~~不推、也不占这一条消息的 id，调工具那一下照「这一次回复没有字」补一对空的开头收尾~~：作者要先看到原回复，显示哪一版前端定。
        async def handle_text_start(self, part: Any, follows_text: bool = False) -> Any:
            if persona is not None:
                persona.take_text(part.content, new=not follows_text)
            async for event in super().handle_text_start(part, follows_text):
                yield event

        async def handle_text_delta(self, delta: Any) -> Any:
            if persona is not None:
                persona.take_text(delta.content_delta or "", new=False)
            async for event in super().handle_text_delta(delta):
                yield event

        async def before_response(self) -> Any:
            async for event in super().before_response():
                yield event
            if live is not None:
                live.chars = 0

        async def after_response(self) -> Any:
            async for one in self.release_tool_call_ends():
                yield one
            async for event in super().after_response():
                yield event
            # 出错之后不报（上面说的「出错不另报」；pydantic-ai 发完 RUN_ERROR 还会收一下这一步、走到这里）：`@ag-ui/client` 在 RUN_ERROR
            # 之后一个事件都不收，多出的这一份过不了它的校验，前端的 onError 又被叫一次（报的是「Cannot send event type 'CUSTOM'…」）。
            if live is not None and not self._error:
                live.streaming = None
                live.chars = 0
                async for one in self.live_events():
                    yield one

        async def handle_part_start(self, event: Any) -> Any:
            # 本地替对话模型发的那一次 `write_prose`（`local_call`：批准那一轮、起草了就写那一轮，那一张交接单的调用 id 到起草成功才有）：不是模型吐
            # 的字，不算首字、不算进行中那一行的字。
            if local_call(getattr(event.part, "tool_call_id", None)):
                self.local_part_index = event.index
                async for one in super().handle_part_start(event):
                    yield one
                return
            on_output()
            if live is not None:
                live.chars += _part_chars(event.part)
            async for one in super().handle_part_start(event):
                yield one
            if live is not None and live.due():
                async for one in self.live_events():
                    yield one

        async def handle_part_delta(self, event: Any) -> Any:
            if live is not None and event.index != getattr(self, "local_part_index", None):
                live.chars += _delta_chars(event.delta)
            async for one in super().handle_part_delta(event):
                yield one
            if live is not None and live.due():
                async for one in self.live_events():
                    yield one

    class FailureLoggingAdapter(AGUIAdapter):  # type: ignore[type-arg]
        def build_event_stream(self) -> Any:
            return FailureLoggingEventStream(self.run_input, accept=self.accept, ag_ui_version=self.ag_ui_version)

    return FailureLoggingAdapter


async def dispatch(request: Any, package: str, *, thread_id: str, now_time_id: str | None,
                   focus: dict[str, Any]) -> Any:
    """`POST /agent/chat` 的一轮（`_dispatch`）。作者批准的那一张在开场里已经改成正在写（`_approve`）、还没交到管它的那一段（`mark_round_running`
    之后的 `settle_approval`）之前出了错：回到待批准（EXP-BATCH2 单 6 · M6），不留一张这个进程里没人在写、却占着「正在写」的交接单。"""
    unsettled: list[str] = []
    try:
        return await _dispatch(request, package, thread_id=thread_id, now_time_id=now_time_id, focus=focus, unsettled=unsettled)
    except BaseException:
        for handoff_id in unsettled:
            back_to_pending(package, handoff_id, ROUND_ENDED_WRITING)
        raise


def model_readiness(package: str) -> dict[str, str] | None:
    """这本书现在能不能说话（`GET /agent/model-status`，BACKUP2 第 2 条）：能是 ``None``，不能是 `/agent/chat` 那一份 503 的回包
    （`model_not_configured` / `model_unavailable`，话一字不差）。只读：不碰书、不打点、不算写入。

    ~~页面打开书时发一次空的 `POST /agent/chat` 来探~~：那条路由标着打点，于是打开书就多一份「当天第一次改动前」——和它前一版没有差别。
    判法同 `_dispatch` 请求里没带模型的那一路：设置里那个模型配没配好。"""
    from .settings import ModelUnavailableError, reset_package, set_package

    package_token = set_package(package)
    try:
        try:
            model = configured_model()
        except ModelUnavailableError as exc:
            return {"error": "model_unavailable", "detail": str(exc)}
    finally:
        reset_package(package_token)
    if not model:
        return {"error": "model_not_configured", "detail": MODEL_NOT_CONFIGURED_DETAIL}
    return None


MODEL_NOT_CONFIGURED_DETAIL = "未配置模型；请前往「设置 · 模型」配置模型"


async def _dispatch(request: Any, package: str, *, thread_id: str, now_time_id: str | None,
                    focus: dict[str, Any], unsettled: list[str]) -> Any:
    from fastapi import HTTPException
    from starlette.requests import Request

    from .settings import ModelUnavailableError, reset_package, set_package
    # 这一轮的耗时从收到它这一刻起算（`round_usage`，作者 2026-10-15）：等上一轮收尾、读历史、拼上下文都算在作者等的那一段里。
    started = _clock()
    # 先读请求体：这一轮用哪个模型，请求里带了作者选的就照它（`_agent_choice`）。请求体是空的、读不出来的（那次探测就是空的）照旧先查
    # 设置里那个模型配没配好、再回 400——探测靠的就是这个先后。
    body_reader = request.__getattribute__("body")
    raw_body = await body_reader()
    try:
        choice = _agent_choice(raw_body)
    except ValueError as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    package_token = set_package(package)
    try:
        try:
            # 没带就零参数调用：测试里把 `configured_model` 换成桩的那一百多处都是零参数的。
            model = configured_model() if choice is None else configured_model(choice)
        except ModelUnavailableError as exc:
            from fastapi.responses import JSONResponse
            return JSONResponse(status_code=503, content={
                "error": "model_unavailable",
                "detail": str(exc),
            })
    finally:
        reset_package(package_token)
    if not model:
        from fastapi.responses import JSONResponse
        return JSONResponse(status_code=503, content={
            "error": "model_not_configured",
            "detail": MODEL_NOT_CONFIGURED_DETAIL,
        })
    if not raw_body:
        raise HTTPException(status_code=400, detail="request body must be non-empty JSON")
    try:
        payload = json.loads(raw_body)
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise HTTPException(status_code=400, detail="request body must be valid JSON") from exc
    if not isinstance(payload, dict):
        raise HTTPException(status_code=422, detail="request body must be a JSON object")
    try:
        latest_user, user_message = _user_message(payload)
    except (TypeError, ValueError) as exc:
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    # 这条对话上一轮还没收尾（作者刚点了停止、那一轮正在存）：等它存完再往下——读历史、判「这条对话是不是新的」都要看见它
    # （`_settle_previous_rounds`）。
    await _settle_previous_rounds(package, thread_id)
    # 「协作对话管理」（单 35）：往一条已删除的对话里接着说（另一个标签页刚删了它）——不开跑，~~悄悄存进一条看不见的对话~~、~~自己撤回删除~~（作者删它
    # 多半就是要 AI 忘掉那几句）：409 `thread_deleted`，先在管理里撤回删除。已归档的接着说就回到显示中（作者 11-10「接着说就自动取消归档」）。
    if await asyncio.to_thread(begin_round_on_thread, package, thread_id) == "deleted":
        from fastapi.responses import JSONResponse
        return JSONResponse(status_code=409, content={
            "error": "thread_deleted",
            "detail": "这条对话已经删除了；在「协作对话管理」里撤回删除以后再接着说",
        })
    # The protocol normally resends the whole client-owned thread. It is not
    # authoritative here: only the newly submitted user message crosses into
    # the adapter; prior messages come exclusively from collab.sqlite3.
    filtered = dict(payload)
    filtered["messages"] = [latest_user]
    # 先记文件记号再读：读的时候作者刚好写了一笔，记号对不上，第一次调工具前就重读（`refresh_work`）。
    work_marks = book_marks(package)
    # 读整本书、读这条对话的历史、核批准、拼开场那几段都在线程里做（EXP-BATCH2 单 7 · L7）：~~直接在事件循环上做~~——1.6M 字的书读一次约 80 ms，
    # 这期间整个服务（别的请求、别的对话在流的回包）都停着；历史越长读得越久。
    work = await asyncio.to_thread(load_work, package)
    # 开场盘点（`opening_inventory`）：**这条对话还没有存下过任何一轮**，这一轮就是它的第一轮——在作者那句话前面放一份盘点，跟着
    # 这条对话存下来（`save_round` 的 `opening_text`，只在建这条对话那一次写），以后每一轮由 `load_history` 原样放回第一轮作者那句
    # 话前面，位置、字一个不差。已经有过几轮的（包括这一格出现之前的旧对话）一律不再数、不补。
    #
    # **用一条 user 消息，不用 system**：AG-UI 的 `ReinjectSystemPrompt`（`replace_existing=True`）会把历史里所有 `SystemPromptPart` 剥掉，
    # 放成 system 的话第二轮就没了。开头那几个字写明「系统附上的，不是作者的话」。它不进 `round.user_message`，协作栏上作者看不到它。
    thread_exists, _ = thread_opening(package, thread_id)
    opening_text = None if thread_exists else opening_inventory(work)
    if opening_text is not None:
        filtered["messages"] = [
            {"id": f"{latest_user.get('id', 'user')}-opening", "role": "user", "content": opening_text},
            latest_user,
        ]
    # Client-declared tools cannot complete through this server-owned-history
    # boundary, so do not advertise them to the model.
    filtered["tools"] = []
    context_text = _context_text(payload)
    forwarded_props = payload.get("forwardedProps")
    include_recap = isinstance(forwarded_props, dict) and forwarded_props.get("includeRecap") is True
    # 三个模式（作者 10-26，单子 order-be-ai-modes；~~全局锁定那一格~~）：照书里存的那一档（`collab.read_ai_mode`），不靠前端每一轮带。这一轮开跑
    # 这一刻读：跑到一半作者换了档，这一轮照旧。
    stored_mode = str(read_ai_mode(package)["mode"])
    try:
        chosen_direction_id = _chosen_direction_id(payload)
        auto_mark = _auto_mark(payload)
        approve_ask = _approve_handoff(payload)
        rule_scopes = _rule_scopes(payload)
        included_rule_ids = _included_rule_ids(payload)
        context_included = _context_included(payload)
        derived_item_id = validate_derived_from_item(
            package, thread_id, _derived_from_item_id(payload),
        )
        # 作者点名的技能这一刻就核：带不上（关着、认不出、不存在、写作守则、超过 3 项）整轮不跑，detail 那句话前端原样上屏。
        picked_skills = forced_skills(_forced_skill_ids(payload))
    except InvalidDerivedFromItem as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc
    except ValueError as exc:
        # `ForcedSkillRefused` 也是 `ValueError`：同样 422，话是给作者的。
        raise HTTPException(status_code=422, detail=str(exc)) from exc
    # 引用那一格对不上不拦这一轮（见 `_round_quote`），所以不在上面那一串核验里。
    quote = _round_quote(payload, package, thread_id, chosen_direction_id)
    # @ 点名同引用：对不上的那一条丢掉、这一轮照发（见 `_round_mentions`），不在上面那一串核验里。
    mentions = _round_mentions(payload, work, user_message)
    # 这一轮照哪一档放行（单子 order-be-ai-modes）：带着 `auto` 的那几轮（全自动模式跑的时候）不管书里存的是哪一档，都照允许修改·连贯放行，记成 auto；
    # 别的轮照书里存的。只读锁定只给不改书的那几个工具（`_global_lock_tools`）。
    mode = "auto" if auto_mark is not None else stored_mode
    global_lock = mode == "readonly"
    body = json.dumps(filtered, ensure_ascii=False).encode()
    sent = False

    async def receive() -> dict[str, Any]:
        nonlocal sent
        if not sent:
            sent = True
            return {"type": "http.request", "body": body, "more_body": False}
        await asyncio.sleep(3600)
        return {"type": "http.request", "body": b"", "more_body": False}

    filtered_request = Request(request.scope, receive)
    round_id = str(uuid4())
    deps = AgentDeps(
        work=work, now_time_id=now_time_id, focus=focus,
        package=package, thread_id=thread_id, round_id=round_id,
        still_open=package_still_open(request),
        global_lock=global_lock, mode=mode, rule_scopes=rule_scopes, work_marks=work_marks,
        included_rule_ids=included_rule_ids, context_included=context_included,
        # 交接写正文（`write_prose`）：作者原话、开场清单原样进交接包；没选正文模型时交接给这一轮的对话模型（选的那一个下面 `selection` 补上）。
        user_message=user_message, context_text=context_text, chat_model=model,
    )
    # 按轮切开的那一份（调试页记第一次请求时按它分轮，`request_record.sent_request`）；发出去的是摊平的，同 `load_history`。
    deps.history_layout = await asyncio.to_thread(load_history_layout, package, thread_id)
    history = deps.history_layout.messages
    deps.history_tokens = estimate_messages(history)
    # 这一轮选的是哪一个（请求里带的 / 读的设置），开跑之前记下：跑到一半作者又换了模型、设置变了，这一轮记的还是它发出去时用的那一个。
    selection = chat_selection(choice)
    deps.chat_selection = selection
    # 智能体人设（作者 11-12，单子 order-be-persona）：开跑这一刻取一次，整轮用这一份（中途改设置只影响下一轮）。关着、开着没选是 `None`：这一轮和没有这个
    # 功能时完全一样。有的话主请求照样一字不变，只在事件流那一层把回复文字攒下来、跑完以后另发一次改写（`_failure_logging_adapter` 的 `persona`）。
    persona = persona_round(model=model, user_message=user_message, package=package, thread_id=thread_id, round_id=round_id,
                            selection=selection)
    # 作者点了批准交接单（作者 10-26 再改）：对话模型开口之前先核，核过了这一轮先交给正文模型写（`_approve`）；不行就不写，开场那一段说为什么。
    approval_line: str | None = None
    if approve_ask is not None:
        # 核位置要读整本书：在线程里核、`shield` 着等（L7）。这一下被取消（连接断了、服务在关），线程照样核完、可能已经改成正在写——核完那一下
        # 放回待批准（`_put_back_approved`，同 `dispatch` 管的 `unsettled`），不留一张这个进程里没人在写、却占着「正在写」的交接单。
        approving = asyncio.ensure_future(asyncio.to_thread(
            _approve, package, thread_id, round_id, approve_ask, user_message, global_lock, model, selection))
        try:
            deps.approval, approval_line = await asyncio.shield(approving)
        except asyncio.CancelledError:
            approving.add_done_callback(functools.partial(_put_back_approved, package))
            raise
        if deps.approval is not None:
            # 从这里到下面管 `settle_approval` 的那一段之间出了错，由 `dispatch` 放回待批准。
            unsettled.append(deps.approval.handoff_id)
    # 这条对话里还待批准的交接单，原样给对话模型看（作者 10-26 再改：作者改过的字一个不差）。
    pending_line = await asyncio.to_thread(lambda: pending_text(list_handoffs(package, thread_id), work))
    focus_line = _focus_line(focus, work)
    outcome_text = await asyncio.to_thread(_proposal_outcomes, work, package, thread_id)
    # 前情提要只跟着章走：钉在整本书上（`{"kind": "work"}`，没有 id）时这里传的是空串，`_chapter_recap` 在书里找不到它、
    # 交回 `None`——没有「这一章之前」可言。~~再加一道 `focus.get("kind") != "work"`~~：和找不到那一支是同一道闸，拆哪一道
    # 都不红（变异量过），留着就是一道没人守的门。
    recap_text = await asyncio.to_thread(
        _chapter_recap, work, package, str(focus.get("id", focus.get("chapterId", "")))
    ) if include_recap else None
    # 开场那几句分两段，**按「多久变一次」排**，好让服务商的提示词缓存吃得到（作者 10-05：「检查现在ai交互过程中是否设置了prompt
    # caching，如果没有请进行配置」）。几家（DeepSeek、走 OpenAI 兼容接口的几家）都按「请求开头一模一样的那一段」自动缓存，吃不吃得
    # 到全看每一轮发出去的开头稳不稳。~~整段一份、插在历史前面~~：里面好几样每一轮都变，从它起往后整段历史每轮按原价重算。
    #
    # - **固定段**（字符串，pydantic-ai 记成静态的那一段）：「可用技能」。启用的文件技能各一行「名字：说明」加那句规矩，一个都没有时
    #   这一段不出现（`skills.skills_prompt_section`，按名字排、不带时间，同一份技能每轮逐字一样）。每一轮现扫一次技能文件夹：作者
    #   刚放进去、刚关掉的，下一轮就算数——只有那时这一段才变。
    # - **这一轮的那一段**（函数，pydantic-ai 记成动态的那一段，`dynamic=True`）：焦点、前情提要、本轮上下文清单、方向、提议结局，
    #   每一轮都会变。`EffortRetryModel._map_messages` 把它从开头挪到**历史之后、作者这一轮的话前面**，它前面那一截（总说明、工具、
    #   技能、整段历史）就和上一轮发出去的一模一样。挪过去和作者这一轮的话**合成一条 user**：开头写明「本轮开场（系统附上的，不是
    #   作者的话）」，作者原话前面单起一行「作者这一轮的话：」。~~一条 system 消息~~：转 Gemini / Claude 原生格式的中转把所有 system
    #   收回开头，这一段又排到整段历史前面（作者 10-11）；~~单独一条 user~~：两条 user 挨着，转 Claude 时被一个空格拼在一起（CONTROL
    #   10-12），见 `settings.round_instructions_last`。作者那句存的照旧是原话（`user_message`）。
    #
    # 两段都**不进存下的历史**：pydantic-ai 只把它们挂在这一轮最后那条请求上，`save_round` 存的是这一轮模型的回复起那几条（作者那句
    # 另存在 `round.user_message`），下一轮重放时前面那几轮和当时发出去的逐字一样。
    round_pieces: list[tuple[str, str | None]] = [
        # 书名（CONTROL 10-15）：作者说「帮我起个更好的书名」时 AI 得知道原名；~~只有改书名成功或被拒的回话里有~~。每一轮现读，改了书名下一轮
        # 就跟着变；在这一段（每轮都变的那一段）里，不碰固定段，缓存前缀照旧。
        ("title", _work_title_line(work)),
        ("focus", focus_line),
        # 锁定（作者 10-21）：书里有锁才说这一句（读工具给锁着的那几样标「定版」）；没锁的书开场一个字都不变。
        ("lock", lock_line(work)),
        # 全局锁定开着才有这一句（工具清单那一头同时只给不改书的那几个，`_global_lock_tools`）。在这一段里、不在固定段里：关掉之后的下一轮
        # 开头照旧逐字一样，缓存前缀不作废。
        ("global_lock", GLOBAL_LOCK_LINE if global_lock else None),
        # 允许修改·连贯、全自动模式那几轮（单子 order-be-ai-modes）：起草了交接单就接着写，不等作者批准（draft_handoff 的说明写的是平常那一档）。同上，
        # 在这一段里。
        ("write_on_draft", WRITE_ON_DRAFT_LINE.format(mode=WRITE_ON_DRAFT_MODES[mode]) if mode in WRITE_ON_DRAFT_MODES else None),
        ("recap", recap_text),
        # 段号那半句（单子 order-be-paragraph-markers）写在这一行、不写进 SYSTEM_OVERVIEW：总览有 1500 字的上限（`test_system_prompt_overview.py`）。
        ("context", f"本轮开场上下文清单（作者已确认，原文如下；正文每段行首的 [N] 是那一段在那一章里的段号，说第几段照它、不要自己数，[N] 不是正文）：\n{context_text}" if context_text else None),
        # 作者那句话里 @ 点名的几样各是哪个 id（作者 11-21，单子 order-mention-link）：那句话里只写「@名字」，id 在这一行，紧跟清单。在这一段里、
        # 不碰固定段和历史，缓存前缀照旧；没点名就整块没有。
        ("mentions", _mention_line(mentions)),
        # 作者在「上下文」里点名这一轮直接带上的技能（作者 10-10）：正文整段附上，**在这一段里、不在固定段里**——固定段（「可用技能」）
        # 和历史照旧逐字一样，缓存前缀不作废；下一轮不点名就没有。
        ("forced_skills", forced_skills_section(picked_skills)),
        # 两个都带时以「其他」为准：作者最后做的是自己写要求。
        ("direction", CUSTOM_DIRECTION_INSTRUCTION if _custom_direction(payload)
         else f"作者这一轮选定的方向 id：{chosen_direction_id}" if chosen_direction_id else None),
        # 继续抽卡那一轮（作者 10-28 起几版并行）：这一条是哪一条的另一个版本。在这一段里、不碰固定段。
        ("reroll", REROLL_LINE.format(item_id=derived_item_id) if derived_item_id is not None else None),
        # 交接单（作者 10-26 再改）：这一轮批准的那一张写了没有、为什么没写；还待批准的那几张。在这一段里、不碰固定段。
        ("approval", approval_line),
        ("pending", pending_line),
        ("outcomes", outcome_text),
    ]
    # 调试页（单子 order-debug-mode）：这一段按上面那几块分开记下（`round_request.round_parts_json`），拼回去就是发出去的那一段。
    deps.round_parts = [(name, text) for name, text in round_pieces if text]
    round_text = "\n".join(text for _, text in deps.round_parts)
    skills_text = skills_prompt_section()
    instructions: list[Any] = [
        *([skills_text] if skills_text else []),
        *([lambda: round_text] if round_text else []),
    ]
    round_saved = False

    # 模型第一次吐出东西的那一刻（「首字」，`round_usage`）：事件流里每一块开头都报一声，只认第一声。
    first_output: list[float] = []
    # 这一轮请求里前端带的 AG-UI runId：和用量一起记下，本次会话里刚回完的那一轮前端按它来要用量（`collab.load_round_meta`）。
    request_run_id = payload.get("runId") if isinstance(payload.get("runId"), str) else None

    def note_output() -> None:
        if not first_output:
            first_output.append(_clock())

    def persist_round(messages: list[Any], calls: list[dict[str, Any]], ended: str | None = None) -> None:
        nonlocal round_saved
        save_round(package, thread_id=thread_id, round_id=round_id, focus=focus,
                   user_message=user_message, context_text=context_text,
                   messages=messages, tool_calls=calls, opening_text=opening_text,
                   forced_skills=[{"id": skill.id, "name": skill.name} for skill in picked_skills],
                   quote=quote, mentions=mentions, ended=ended, auto=auto_mark,
                   # 这一轮真用的模型（作者 2026-10-15）：选的哪一个、每一次请求真发出去的那一档思考深度、服务商回包里说的模型名。
                   model_record={**selection, "sentEfforts": sent_efforts(model), "responded": responded_models(messages)},
                   # 这一轮用了多少、花了多久（作者 2026-10-15）：停掉、出错的轮照样记到停下这一刻。
                   usage_record={"runId": request_run_id,
                                 **round_usage(messages, started=started, first_output=first_output[0] if first_output else None,
                                               ended=_clock())},
                   # 这一轮交接写正文用了多少（作者 10-26）：没交接过是 `None`，不记那一行。
                   writer_record=deps.writer.record(),
                   # 这一轮照哪一档放行（单子 order-be-ai-modes）：全自动模式那几轮记 auto。
                   mode=deps.mode,
                   # 这一轮第一次请求有多大（单 33 ②）：发出去那一刻按字估的（另记其中重发的历史那一截），和服务商给那一次报的。
                   first_request=first_request_record(deps.request_sizes, messages, deps.history_tokens),
                   # 第一次请求真发出去的那一份（调试页，单子 order-debug-mode）：一次都没发出去是 `NOT_SENT`。
                   request_record=deps.request_record or {"sent": NOT_SENT})
        round_saved = True
        # 存下去之后才落定的工具调用补记进这一轮（作者停掉时正在线程里写清单的那一条，见 `AgentDeps.close`）。
        deps.record_late(lambda entry: append_round_tool_call(package, round_id, entry))
        log_round_usage(thread_id, round_id, messages)

    # 这一轮正常跑完、存下了（`on_complete`）：回答的原文留给起标题那一次（作者 11-18，`thread_title`）。停掉、出错的轮 `on_complete` 不来，这里是空的。
    completed_reply: list[str] = []

    reply_cut: list[str] = []

    async def on_complete(result: Any) -> None:
        messages = _reply_cut(list(result.new_messages()), reply_cut)
        persist_round(messages, deps.close())
        completed_reply.append(_reply_text(messages))

    # 缓存键按脉络 id 给：同一条脉络的每一轮落到服务商同一份缓存上（`chat_model_settings` 头上）。
    model_settings = chat_model_settings(package, cache_key=thread_id, choice=choice)
    # 跑挂了记一行（`log_run_failure`）：错误文字里回显了 key、作者的话、上下文清单、开场那几段的，换成「…」。
    secrets = tuple(one for one in (
        getattr(getattr(model, "client", None), "api_key", None), user_message, context_text, opening_text, round_text,
    ) if isinstance(one, str))
    model_name = str(getattr(model, "model_name", "-"))
    # 这一轮进行中那一行（作者 10-16）：读回包那一段挂上 `capture_run_messages` 那一份和收正在流的那一步的收件处（`scoped_body`）。
    live = _LiveRound(round_id=round_id, started=started, first_output=first_output, selection=selection, model=model,
                      writer=deps.writer)
    deps.live = live
    def report_failure(error: Exception) -> None:
        log_run_failure(thread_id, round_id, model_name, error, secrets)
        # 因为太长失败的（单 33 第一步 ②）：记下撞的那一次有多大，这个模型「能接多长」往下调。
        learn_from_too_long(package, thread_id, selection, deps.request_sizes, error)
        # 对话本身太长（单 33 第二步）：马上在后台压，前端等它压完把这一句重发一次。
        if thread_is_the_cause(error, deps):
            compaction_module.start(package, thread_id, "too_long")

    def refine_code(code: str | None, error: Exception) -> str | None:
        return THREAD_TOO_LONG if thread_is_the_cause(error, deps) else code

    adapter = _failure_logging_adapter(
        report_failure, note_output, live,
        lambda error: describe_run_error(error, secrets),
        local_call=lambda call_id: deps.approval is not None and call_id == deps.approval.call_id,
        refine_code=refine_code,
        persona=persona,
        reply_note=lambda: reply_cut[0] if reply_cut else None,
    )
    # 这一轮可能交给正文模型写：作者批准了一张（开跑时就挂上了），或者这一档起草了就写（允许修改·连贯、全自动模式）。
    writes = deps.approval is not None or mode in WRITE_ON_DRAFT_MODES

    def settle_approval() -> None:
        # 批准的那一张这一轮结束时还在「正在写」（还没轮到它就停了、这一轮出错了）：回到待批准，记下那句话。写成了的不动（`back_to_pending` 只认正在写的）。
        approval = deps.approval
        if approval is None:
            return
        if approval.recording is not None and not approval.recording.done():
            # 正文写好了、正在记进清单（作者停在这一下，EXP-BATCH2 单 7 · L2）：那一笔记完自己收好交接单（`_record_written`），记完以后这一句多半什么都
            # 不改。~~当场放回待批准~~：记进去以后 `finish_writing` 只认正在写的，交接单就停在「没写成」、连不上那一条提议。
            approval.recording.add_done_callback(lambda _: back_to_pending(package, approval.handoff_id, ROUND_ENDED_WRITING))
            return
        back_to_pending(package, approval.handoff_id, ROUND_ENDED_WRITING)
    # 这一轮从这里起「在跑」，流结束时划掉（`collab.running_rounds`）：删一轮 / 删整条对话要先问它——这一轮还没存进 `round`，它提的
    # 提议却已经一条条写进库了。
    mark_round_running(package, thread_id, round_id, request_run_id)
    # 从这里起批准的那一张归 `settle_approval` 管（下面的 except、`finish`），`dispatch` 不再替它放回。
    unsettled.clear()
    try:
        with derived_from_item(derived_item_id), round_mode(mode):
            # 不传 `allowed_content_types`：pydantic-ai 2.44 起默认只收 `application/json`、别的回 415，挡的是跨站页面能发的「简单请求」
            # （对话 id 走查询参数就开得了一轮）。前端一律发 `application/json`（作者 10-16 升级依赖时留着它，见
            # `test_a_chat_request_that_is_not_json_is_refused_before_the_model_is_asked`）。
            # 可能交给正文模型写的那一轮：多挂一个 `write_prose`，挂上交接单的那一步由本地替对话模型发出（`_handoff_writing_model`）；别的轮两样都没有。
            # 调试页要的「真发出去的那一份」在最里面那一层记（`request_record.recording_model`）：交接单那一层本地交回的那一步不经过它。
            from pydantic_ai.usage import UsageLimits

            recorded = recording_model(model, deps)
            response = await adapter.dispatch_request(
                filtered_request, agent=_get_agent(),
                model=_handoff_writing_model(recorded, deps) if writes else recorded,
                message_history=history, deps=deps,
                instructions=instructions, on_complete=on_complete, conversation_id=thread_id,
                model_settings=model_settings, run_id=round_id,
                toolsets=[_approval_toolset()] if writes else None,
                # 一轮最多向模型发几次请求（AITRUST 第 5 条）：~~库的默认 50~~，显式 100；到顶照实说（`run_errors.STEP_LIMIT`），这一轮照「失败」存下来，发「继续」接着做。
                usage_limits=UsageLimits(request_limit=STEP_LIMIT_REQUESTS),
            )
    except BaseException:
        settle_approval()
        clear_round_running(package, thread_id, round_id)
        raise
    # Starlette's streaming response exposes the body iterator here; keep the
    # dependency-integration seam searchable for upgrades.
    original_body = getattr(response, "body_iterator", None)
    if original_body is None:
        settle_approval()
        clear_round_running(package, thread_id, round_id)
        return response
    finished = False
    # 回包读到了头 / 作者停在了半路（起标题那一下看，`cleared`）。
    streamed_to_end = stopped_at_end = False
    loop = asyncio.get_running_loop()

    def finish() -> None:
        # 这一轮收尾（一轮只收一次）：批准的那一张还在「正在写」就放回待批准、这一轮划掉。生成器自己的 finally 存完调它；生成器没开始跑、或者停在
        # `yield` 上没人关的，由回包那一层（`_ClosingStreamingResponse`）调。
        nonlocal finished
        if finished:
            return
        finished = True
        settle_approval()
        # 作者停下时还有一笔在线程里写书（`decide_proposals`，`AgentDeps.hold`）：那一笔写完、补记进这一轮才划掉（单子 order-be-auto-stop）。
        # 交接单不等 `decide_proposals` 那一笔：批准的那一张当场放回待批准（上面那一句）；只等它自己写好的正文记进清单那一笔（`_Approval.recording`，
        # EXP-BATCH2 单 7 · L2）。
        deps.after_writes(cleared)

    def cleared() -> None:
        # 起标题（作者 11-18，单子 order-ai-thread-title）：这一轮正常结束才问——记账、落盘、结束事件都发完了（`streamed_to_end`：回包读到了头），停掉、
        # 出错的不问；只换一张卡的轮（继续抽卡、使用新版重做，带 `derivedFromItemId`）不问。在划掉「在跑」之前挂上：前端按 runId 来问
        # （`GET …/runs/{run_id}/title`）时先等这一轮收完，收完时这一轮该等的那一次已经记下了。真去问在事件循环的下一拍，这一下不等它。
        if completed_reply and streamed_to_end and not stopped_at_end and derived_item_id is None:
            thread_title.after_round(thread_title.TitleAsk(
                package=package, thread_id=thread_id, round_id=round_id, user_message=user_message, reply=completed_reply[0],
                choice=choice, selection=selection), request_run_id, loop)
        clear_round_running(package, thread_id, round_id)
        # 划掉以后看这条对话过没过自动线，过了就在后台压（单 33 第二步，`compaction.after_round`：作者看回答时做完，下一句不等）。
        compaction_module.after_round(package, thread_id, deps.request_sizes[-1] if deps.request_sizes else None, selection)

    async def scoped_body():
        # 一轮中途断掉（工具抛异常、模型报错、连接断）时 on_complete 不来。~~原来这里存 `[]`~~：清单里
        # 有了条目、round 却没有消息，下一轮 AI 看不到这几条是自己提的（作者 09-26「建立节拍」那一轮）。
        # 现在存到断掉为止已经跑出来的消息；没等到返回的工具调用由 load_history 的 `_clean_tool_history` 清。
        #
        # **作者点了停止**（作者 2026-10-15：「实装回答中停止功能，可以停止回复」）：前端掐断这一次请求，Starlette 发现客户端走了就取消读回包
        # 的这一下——这里收到 `CancelledError`（或者生成器被关掉的 `GeneratorExit`）。模型那一次请求跟着这一下一起取消，连接关掉，服务商那边
        # 不再往下生成。这一轮照样存到停下那一刻，记成「已停止」（`round_end`）；说到一半的那段话 pydantic-ai 留成一条 `interrupted` 的回复，
        # 照存。**参数流到一半的那一次工具调用不存**（`_without_unanswered_calls`）：它没跑过，存下来界面上就是一条没头没尾的「提议」。
        from pydantic_ai import capture_run_messages

        nonlocal streamed_to_end, stopped_at_end
        stopped = False
        with capture_run_messages() as run_messages:
            live.messages = run_messages
            try:
                with derived_from_item(derived_item_id), round_mode(mode), \
                        live_stream_sink(lambda streamed: setattr(live, "streaming", streamed)):
                    async for chunk in original_body:
                        yield chunk
                streamed_to_end = True
            except (asyncio.CancelledError, GeneratorExit):
                stopped = stopped_at_end = True
                raise
            finally:
                try:
                    if not round_saved:
                        partial = _this_round_messages(run_messages, round_id)
                        calls = deps.close()
                        if stopped:
                            kept, running = _without_unanswered_calls(partial)
                            # 一句都没说、一个工具都没跑就停了：同从前「什么都没跑出来就不存」。有一条提议正在线程里写（`running`）也要存：
                            # 它落定时补记进这一轮。
                            if calls or kept or running:
                                persist_round(kept, calls, ended="stopped")
                        elif calls or partial:
                            persist_round(partial, calls, ended="failed")
                finally:
                    # 存完（或这一轮什么都没留下）才算跑完：先划掉的话，「存」之前那一拍删整条对话，存下来又把它建回去。
                    finish()

    if isinstance(response, StreamingResponse):
        return _ClosingStreamingResponse(response, scoped_body(), finish)
    response.body_iterator = scoped_body()  # type: ignore[attr-defined]
    return response


class _ClosingStreamingResponse(StreamingResponse):
    """一轮的回包（EXP-BATCH2 单 6 · M6）：发完、或者发到一半被掐断，这一轮都当场收尾（`finish`，一轮只收一次）。

    ~~只靠生成器自己的 finally~~：作者点了批准马上停止 / 刷新，Starlette 发现客户端走了，取消发回包的那一下（uvicorn h11 报 2.3，`listen_for_disconnect`）。
    取消落在生成器停在 `yield` 上的时候，没人关它，要等约 110 秒垃圾回收才收尾——这一阵这一轮一直「在跑」（删对话 409、下一轮多等 10 秒、导入数据
    被拒）、批准的那一张一直「正在写」；还没开始跑就被取消的，它的 finally 根本不会跑。

    ~~在这一层直接 `aclose()` 那个生成器~~：它在 Starlette 发回包的那个子任务里跑，里面几个 `with`（`capture_run_messages`、`round_mode`……）
    在那个任务的 Context 里 set 了 contextvar，换个任务去关，reset 时 ValueError（11-05 头一遍就红在这里）；pydantic-ai 一轮底下还有 anyio 的
    TaskGroup 跨着 yield，也认任务。所以生成器从头到尾在一个专门的任务里跑（`_pump`）：Starlette 要一块，它才往下拉一块（`_asks` → `_answers`，
    不多拉）；停下的时候取消这个任务，生成器在它自己的任务里关掉、存这一轮，那个任务最后收尾（`finish`）。这一层只负责取消它（`_stop_pump`）；
    生成器还没开始跑（Starlette 一块都没要）的，这一层直接收尾。状态码、头照 pydantic-ai 那一份原样。"""

    def __init__(self, inner: StreamingResponse, body: Any, finish: Callable[[], None]) -> None:
        super().__init__(self._relay(), status_code=inner.status_code, background=inner.background)
        self.raw_headers = list(inner.raw_headers)
        self._body = body
        self._finish = finish
        self._pump: asyncio.Task[None] | None = None
        self._asks: asyncio.Queue[None] = asyncio.Queue()
        self._answers: asyncio.Queue[tuple[bool, Any]] = asyncio.Queue()

    async def _drain(self) -> None:
        """专门的那个任务：照 Starlette 要的一块一块往下拉；拉完、出错、被取消，都在这个任务里把生成器关掉、收尾。"""
        try:
            while True:
                await self._asks.get()
                try:
                    chunk = await self._body.__anext__()
                except StopAsyncIteration:
                    self._answers.put_nowait((False, None))
                    return
                except Exception as exc:  # noqa: BLE001 —— 生成器抛什么都原样交回给读回包的那一边（`_relay` 在那边抛），同它直接读的时候
                    self._answers.put_nowait((False, exc))
                    return
                self._answers.put_nowait((True, chunk))
        finally:
            await self._body.aclose()
            self._finish()

    async def _relay(self) -> Any:
        """Starlette 读的那一个：每要一块就让专门的那个任务拉一块。被取消、被关掉，先让那个任务收完。"""
        self._pump = asyncio.ensure_future(self._drain())
        try:
            while True:
                self._asks.put_nowait(None)
                more, value = await self._answers.get()
                if not more:
                    if value is not None:
                        raise value
                    return
                yield value
        finally:
            await self._stop_pump()

    async def _stop_pump(self) -> None:
        pump = self._pump
        if pump is None:
            # 生成器没开始跑：没有要存的，直接收尾。
            self._finish()
            return
        if not pump.done():
            pump.cancel()
            # 能等就等它收完（测试里直接读 `body_iterator` 那一路：停下那一刻这一轮就已经存好）。中间件的任务组取消这一层时，这一下会被再取消一次、
            # 不等就走——不要紧：那个任务不在这个任务组里，自己照样关生成器、存这一轮、收尾。
            await asyncio.wait({pump})

    async def __call__(self, scope: Any, receive: Any, send: Any) -> None:
        try:
            await super().__call__(scope, receive, send)
        finally:
            await self._stop_pump()
