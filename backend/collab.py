"""Persistence for agent collaboration records, outside the authoritative work DB."""
from __future__ import annotations

import json
import re
import sqlite3
import threading
from collections.abc import Iterator, Mapping, Sequence
from contextlib import contextmanager
from contextvars import ContextVar
from dataclasses import replace
from datetime import UTC, datetime
from functools import lru_cache
from pathlib import Path
from typing import Any, NamedTuple, cast

from .history_pointers import (
    SUMMARY_LEAD,
    ItemState,
    ReplayLedger,
    replay_round,
    skill_reads_to_keep,
)
from .storage import closed_after


class InvalidCollaborationHistoryError(Exception):
    """Stored collaboration messages cannot be decoded by this build."""


class CollaborationNotFound(Exception):
    """要删的对话 / 那一轮不在协作库里。"""


class RoundStillRunning(Exception):
    """要删的那一轮（或那条对话里的某一轮）还在跑。`str(exc)` 是给作者看的那句话。"""


# ---------------------------------------------------------------------------
# 正在跑的那几轮
# ---------------------------------------------------------------------------
#
# 一轮**跑完才存进 `round`**（`agent.dispatch` 的 `persist_round`），可它跑的时候提的改动已经一条条写进了 `change_set` / `change_item`
# （`append_item`）。所以「这一轮还在跑」库里看不出来，得在这个进程里记一笔：`agent.dispatch` 开跑前记上、流结束（跑完、出错、连接断）
# 时划掉。删一轮 / 删整条对话先问这里（作者 10-07：「正在跑的那一轮（还在生成）不能删」）——不拦的话，删整条对话之后那一轮跑完，
# `save_round` 会把这条对话原样建回来，还带着刚删掉的提议。
#
# 只记在内存里：进程重启了就没有在跑的了，和真实情况一致。键用解析过的包路径，同一本书从不同写法的路径进来也认得出。

_running_lock = threading.Lock()
_running: dict[tuple[str, str], set[str]] = {}
# 在跑的那几轮前端发出去时带的 AG-UI runId → 这一轮的 id（`round.id` 是后端起的，前端只知道 runId；`GET …/runs/{run_id}/settled` 按它问）。
_running_runs: dict[tuple[str, str, str], str] = {}


def _package_key(package: str | Path) -> str:
    return str(Path(package).expanduser().resolve())


def mark_round_running(package: str | Path, thread_id: str, round_id: str, run_id: str | None = None) -> None:
    with _running_lock:
        _running.setdefault((_package_key(package), thread_id), set()).add(round_id)
        if run_id is not None:
            _running_runs[(_package_key(package), thread_id, run_id)] = round_id


def clear_round_running(package: str | Path, thread_id: str, round_id: str) -> None:
    with _running_lock:
        key = (_package_key(package), thread_id)
        for run_key in [one for one, held_round in _running_runs.items() if held_round == round_id and one[:2] == key]:
            del _running_runs[run_key]
        held = _running.get(key)
        if held is None:
            return
        held.discard(round_id)
        if not held:
            del _running[key]


def run_running(package: str | Path, thread_id: str, run_id: str) -> bool:
    """前端带着 `run_id` 发的那一轮还在跑吗（还没收完：连同作者停下时还在线程里写书的那一笔，见 `agent.AgentDeps.hold`）。"""
    with _running_lock:
        return (_package_key(package), thread_id, run_id) in _running_runs


def running_rounds(package: str | Path, thread_id: str) -> frozenset[str]:
    with _running_lock:
        return frozenset(_running.get((_package_key(package), thread_id), ()))


def any_round_running() -> bool:
    """哪一本书的哪一轮还在跑。数据迁移导入前问（作者 10-11）：导入换的是整个 data，跑完的那一轮会把记录存回一本已经换掉的书。"""
    with _running_lock:
        return bool(_running)


def _now() -> str:
    return datetime.now(UTC).isoformat()


@lru_cache(maxsize=1)
def _schema_objects(schema: str) -> frozenset[str]:
    """建表那一串里的表和索引的名字：都在库里 = 建全了。"""
    return frozenset(re.findall(r"CREATE (?:UNIQUE )?(?:TABLE|INDEX) IF NOT EXISTS (\w+)", schema))


def _add_column(conn: sqlite3.Connection, table: str, column: str, definition: str) -> None:
    """旧书上补一列。**同时打开会撞**（10-05 8000：刚重启时 `/change-items`、`/change-sets` 两个请求同时第一次打开这本书，都看到「没这一
    列」、都去加，后加的那个 `duplicate column name`，各 500 一次）：看和加之间别人先加好了，就当它已经在——要的那一列在了，和自己加的一样。
    别的错照常往上抛。跨进程也成立（不靠进程里的锁）。"""
    if column in {row[1] for row in conn.execute(f"PRAGMA table_info({table})")}:
        return
    try:
        conn.execute(f"ALTER TABLE {table} ADD COLUMN {column} {definition}")
    except sqlite3.OperationalError as exc:
        if "duplicate column name" not in str(exc).lower():
            raise


def _connect(package: str | Path) -> sqlite3.Connection:
    root = Path(package).expanduser().resolve()
    root.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(root / "collab.sqlite3")
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    # 只补已经有的表（新书的表由下面 `CREATE TABLE IF NOT EXISTS` 一次建全）。
    tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if "round" in tables:
        _add_column(conn, "round", "focus_json", "TEXT NOT NULL DEFAULT '{}'")
        # 单删的一轮挪进「已删除」那一刻（作者 11-10「删对话不再真删」，EXP-BATCH15 单 35）：`NULL` = 显示中。只加一列、不升版本号；
        # 老库补上这一列，原有的轮次都是显示中；上线之前真删掉的那几轮库里本来就没有了，不显示。
        _add_column(conn, "round", "deleted_at", "TEXT")
    # 第 2 版（2026-10-05）：`thread.opening_text`，这条对话第一轮那一份开场盘点（`agent.opening_inventory`）。打开旧书时补上这一格，
    # 旧对话这一格是空的——它们开始的时候没有盘点，照旧聊、不补（作者定的「只放开场那一份」）。只加一列、不动别的行，一个字不丢。
    if "thread" in tables:
        _add_column(conn, "thread", "opening_text", "TEXT")
        # 整条对话的状态（单 35）：shown（显示中）/ archived（已归档）/ deleted（已删除），`status_at` 是最近一次换状态那一刻。同上只加两列；
        # 老库补上以后原有的对话都是显示中。
        _add_column(conn, "thread", "status", "TEXT NOT NULL DEFAULT 'shown'")
        _add_column(conn, "thread", "status_at", "TEXT")
        # AI 起的标题（作者 11-18，单子 order-ai-thread-title，`thread_title.py`）：`title` 是现在的标题，`title_at` 是最近一次换标题那一刻。同上只加两列；
        # 老库补上以后原有的对话都没有标题（不一次性补），列表照旧写第一句。
        _add_column(conn, "thread", "title", "TEXT")
        _add_column(conn, "thread", "title_at", "TEXT")
    # 交接单是谁批的（单子 order-be-ai-modes：作者 / 允许修改·连贯 / 全自动模式）：只加一列，旧的几张是空的（= 还没写）。
    if "handoff" in tables:
        _add_column(conn, "handoff", "approved_by", "TEXT")
        # 正文模型写好了、加入提议列表失败时那一份正文（单子 order-be-keep-unrecorded-prose）：同 `approved_by`，只加一列、不升版本号，旧的几张是空的。
        _add_column(conn, "handoff", "unrecorded_prose", "TEXT")
        # 写回来的正文没写完（AITRUST 第 2 条，`writer.CUT_SENTENCES` 的键：length / content_filter）：全自动模式不采纳它那一条（`auto_step.adopt_on_backend`）。同上只加一列。
        _add_column(conn, "handoff", "prose_cut", "TEXT")
    # 自动压缩连着失败几次、最后一次失败时能压的那几轮多长（AITRUST 第 4 条，`compaction.auto_allowed`）：只加两列，旧的那几行是 0 次。
    if "thread_compaction" in tables:
        _add_column(conn, "thread_compaction", "auto_failures", "INTEGER NOT NULL DEFAULT 0")
        _add_column(conn, "thread_compaction", "auto_failed_tokens", "INTEGER")
    # 人设改写那一次没生成出来的原因（单子 order-be-persona 作者 11-12 补：选的改写模型用不了）：这一张还没进 main 时开过的库补上这一列。
    if "round_persona" in tables:
        _add_column(conn, "round_persona", "failure_reason", "TEXT")
        # 改写请求发出去了没有（CONTROL 11-12：选的改写模型用不了时根本没发，用量那一格是 null、不是 0 秒）。
        _add_column(conn, "round_persona", "sent", "INTEGER NOT NULL DEFAULT 1")
    # 只在不是 2 的时候写（11-02 门槛开头那几个 500）：~~每连一次都 `PRAGMA user_version = 2`~~——同一个值也是一次写、要整库的独占锁，
    # 协作库是回滚日志模式，于是每一笔读都得等所有别的连接读完、写完；排过 5 秒（sqlite3 默认忙等）就 `database is locked`。
    # 下面那一串 `CREATE … IF NOT EXISTS` 表都在的时候不拿写锁。
    if conn.execute("PRAGMA user_version").fetchone()[0] != 2:
        conn.execute("PRAGMA user_version = 2")
    schema = (
        """
        CREATE TABLE IF NOT EXISTS thread (
          id TEXT PRIMARY KEY, focus_json TEXT NOT NULL, created_at TEXT NOT NULL,
          updated_at TEXT NOT NULL, opening_text TEXT,
          status TEXT NOT NULL DEFAULT 'shown', status_at TEXT,
          title TEXT, title_at TEXT
        );
        CREATE TABLE IF NOT EXISTS round (
          id TEXT PRIMARY KEY, thread_id TEXT NOT NULL REFERENCES thread(id),
          created_at TEXT NOT NULL, user_message TEXT NOT NULL,
          messages_json TEXT NOT NULL, focus_json TEXT NOT NULL,
          deleted_at TEXT
        );
        CREATE TABLE IF NOT EXISTS context_snapshot (
          id INTEGER PRIMARY KEY AUTOINCREMENT, round_id TEXT NOT NULL REFERENCES round(id),
          context_text TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS tool_call (
          id INTEGER PRIMARY KEY AUTOINCREMENT, round_id TEXT NOT NULL REFERENCES round(id),
          tool_name TEXT NOT NULL, arguments_json TEXT NOT NULL, result_json TEXT NOT NULL
        );
        -- 这一轮作者在「上下文」里点名直接带上的技能（作者 10-10）：按点名的先后。只加一张表，旧书打开时建好、一行不动，
        -- 不用升版本号（旧版本程序不认它也照样读得动这本书）。
        CREATE TABLE IF NOT EXISTS round_forced_skill (
          id INTEGER PRIMARY KEY AUTOINCREMENT, round_id TEXT NOT NULL REFERENCES round(id),
          skill_id TEXT NOT NULL, name TEXT NOT NULL
        );
        -- 读一条对话时每一轮都按 round_id 查这三张（`_round_view`）：~~round_id 不是主键、没有索引，每一轮把整张表扫一遍~~（EXP-BATCH45 第 4 条，
        -- 外部审查报：500 轮、7500 次工具调用回读一次 6003 句 SELECT）。带上 id 是因为都按 id 排（context_snapshot 取最后一份）。
        -- 同 round_forced_skill：老库打开时建上、一行数据不动，不升版本号；建好以后这几句不拿写锁（`test_collab_reads_take_no_write_lock`）。
        CREATE INDEX IF NOT EXISTS ix_context_snapshot_round ON context_snapshot(round_id, id);
        CREATE INDEX IF NOT EXISTS ix_tool_call_round ON tool_call(round_id, id);
        CREATE INDEX IF NOT EXISTS ix_round_forced_skill_round ON round_forced_skill(round_id, id);
        -- 这一轮作者那句话引用的是上文哪一块（作者 10-11）：一轮最多一条。`kind` 是 card（指一条提议，`target_id` 是 change_item 的 id）
        -- 或 direction（指一次 offer_directions，`target_id` 是那一次的 tool_call_id）；`label` 是气泡上显示的那几个字，存当时的快照；
        -- `choice` 只给 direction：点的是 AI 给的哪一个方向（id），「其他：我自己说」是 NULL。同 round_forced_skill：只加一张表、不升版本号。
        CREATE TABLE IF NOT EXISTS round_quote (
          round_id TEXT PRIMARY KEY REFERENCES round(id),
          kind TEXT NOT NULL, target_id TEXT NOT NULL, label TEXT NOT NULL, choice TEXT
        );
        -- 这一轮作者那句话里用 @ 点名的几样（作者 11-21，单子 order-mention-link）：一轮可以几条，`seq` 是先后。`kind` 是 concept / relation /
        -- chapter / planNode / material / note，`target_id` 是那一样的 id，`label` 是当时的名字（以后改名也照旧显示当时的），`start` / `end` 是
        -- `round.user_message` 里那一截的 UTF-16 下标（左闭右开，含「@」）。同 round_quote：只加一张表、不升版本号；这一张出现之前的旧轮没有这一行。
        CREATE TABLE IF NOT EXISTS round_mention (
          round_id TEXT NOT NULL REFERENCES round(id), seq INTEGER NOT NULL,
          kind TEXT NOT NULL, target_id TEXT NOT NULL, label TEXT NOT NULL, start INTEGER NOT NULL, "end" INTEGER NOT NULL,
          PRIMARY KEY (round_id, seq)
        );
        -- 这一轮真用的是哪个模型（作者 2026-10-15：「看似生效实则还在用之前模型」）：`source` 是 request（这一轮请求里带了作者在界面上选的
        -- 那一个）或 settings（没带，读的全局设置）；`profile_id` / `profile_name` / `model` / `reasoning_effort` 是选的那一个（思考深度是照
        -- 合同读出来、要发的那一档）；`sent_efforts_json` 是每一次请求真发出去的那一档（服务商认不到这么高、退过一档的就是退之后的，整格
        -- 不发是 null），按先后；`responded_json` 是服务商回包里说的模型名，一次请求一个、按先后。同 round_forced_skill：只加一张表、不升版本号。
        CREATE TABLE IF NOT EXISTS round_model (
          round_id TEXT PRIMARY KEY REFERENCES round(id),
          source TEXT NOT NULL, profile_id TEXT, profile_name TEXT, model TEXT, reasoning_effort TEXT,
          sent_efforts_json TEXT NOT NULL, responded_json TEXT NOT NULL
        );
        -- 这一轮没有好好说完（作者 2026-10-15 停止回复）：`ended` 是 stopped（作者点了停止、连接断了）或 failed（流到半路出错，没等到
        -- 跑完）。好好跑完的轮没有这一行。同 round_forced_skill：只加一张表、不升版本号。
        CREATE TABLE IF NOT EXISTS round_end (
          round_id TEXT PRIMARY KEY REFERENCES round(id),
          ended TEXT NOT NULL
        );
        -- 这一轮用了多少（作者 2026-10-15：「气泡最下侧显示使用的↑ ↓ token 数量、缓存、耗时、TPS等信息」）：`requests` 这一轮向模型发了几次；
        -- 四样 token 是几次请求加总，**NULL = 不知道**（服务商 / 中转没回这一格，一次都没回），不是 0；`elapsed_ms` 从收到这一轮到存下这一轮，
        -- `first_token_ms` 从收到这一轮到模型吐出第一块（字、思考、工具调用），一块都没吐是 NULL。停掉、出错的轮照样记到停下那一刻。
        -- `run_id` 是这一轮请求里前端带的 AG-UI runId（`round.id` 是后端自己起的，前端不知道）：本次会话里刚回完的那一轮，前端按它来要这一份。
        -- 同 round_forced_skill：只加一张表、不升版本号；这一张出现之前的旧轮没有这一行。
        -- 全局锁定（作者 10-21：「只审不改干脆叫全局锁定（只读模式）吧……全局锁定不会更改现在的锁定条目」）：整本书、所有对话一个开关。至多一行
        -- （id = 1），`enabled` 是 0 / 1；没有这一行 = 关着。存在书里（不在浏览器本地：包版的端口会变，localStorage 会丢）。放协作库：同
        -- round_forced_skill，只加一张表、不升版本号，旧版本程序不认它也照样读得动这本书；作品库那边加表就要升版本、带迁移。和作品库的
        -- `content_lock` 无关：开关一个字不动它（`read_global_lock` 是另一道「或」）。
        CREATE TABLE IF NOT EXISTS global_lock (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          enabled INTEGER NOT NULL,
          updated_at TEXT NOT NULL
        );
        CREATE TABLE IF NOT EXISTS round_usage (
          round_id TEXT PRIMARY KEY REFERENCES round(id),
          run_id TEXT,
          requests INTEGER NOT NULL,
          input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER,
          elapsed_ms INTEGER NOT NULL, first_token_ms INTEGER
        );
        -- 这一轮交接写正文用了多少（作者 10-26，单子 order-be-writer-model：`write_prose`，作者 10-15「看似生效实则还在用之前模型」——要让作者
        -- 看得出用了两个模型）：交给谁写（`profile_name` / `model` / `reasoning_effort`，`uses_chat_model` 是 1 = 没选正文模型、用的是这一轮的
        -- 对话模型），交接了几次（`calls`），正文模型那几次的四样 token 加总（同 round_usage：NULL = 不知道），交接花了多久（`elapsed_ms`，
        -- 几次加总）。`round_usage` 照旧只算对话模型自己的。没交接过的轮没有这一行。同 round_forced_skill：只加一张表、不升版本号。
        CREATE TABLE IF NOT EXISTS round_writer (
          round_id TEXT PRIMARY KEY REFERENCES round(id),
          profile_name TEXT, model TEXT, reasoning_effort TEXT, uses_chat_model INTEGER NOT NULL,
          calls INTEGER NOT NULL,
          input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER,
          elapsed_ms INTEGER NOT NULL
        );
        -- 这一轮第一次请求有多大（单 33 ②「量长度」；CONTROL 11-11 定的认法）：`estimated_tokens` 是发出去那一刻按字估的整份（消息、
        -- instructions、工具说明，`context_length.estimate_request`），`history_tokens` 是其中重发的历史那一截（`load_history` 那一份按字估），
        -- `fixed_tokens` 是 instructions + 工具说明那一截；`input_tokens` / `output_tokens` 是服务商给**这一次**报的，**NULL = 没报**（同 round_usage）。
        -- 「真数 ÷ 同一次按字估的整份」就是校准；「现在多长」估的是下一轮第一次请求（`context_length.thread_length`）。~~round_request_size 记最后
        -- 一次请求~~：最后一次带着这一轮自己读回来的大块，不是下一轮发的样子，拿它的真数当长度会报大（CONTROL 11-11 在真书上核过）。
        -- 一次请求都没发出去的轮没有这一行。同 round_forced_skill：只加一张表、不升版本号。
        CREATE TABLE IF NOT EXISTS round_first_request (
          round_id TEXT PRIMARY KEY REFERENCES round(id),
          estimated_tokens INTEGER NOT NULL, history_tokens INTEGER NOT NULL, fixed_tokens INTEGER NOT NULL,
          input_tokens INTEGER, output_tokens INTEGER
        );
        -- 调试页（作者 11-15 开发者模式，单子 order-debug-mode 第 3 节，`request_record.py`）：这一轮**第一次请求真发出去的那一份**，发的那一刻记下，
        -- 不是事后照现在的代码重拼。三张，都同 round_forced_skill：只加表、不升版本号；这一层之前的旧轮没有 `round_request` 那一行（调试页照实说
        -- 「记录之前」）。存之前服务商密钥一律换成 `request_record.KEY_MASK`（长度也不留）。
        -- `request_fixed`：每一次请求都带的那一截——系统提示（`system_prompt_json`，按先后）、不随轮变的 instructions（`instructions_json`，
        -- 「可用技能」那一段）、工具清单（`tools_json`，名字、说明、参数，照发出去的先后）。按内容的哈希只存一份：工具说明约 2.6 万 token，
        -- 每一轮都存一份太大；技能、工具、系统提示不变的轮次都指向同一行。
        CREATE TABLE IF NOT EXISTS request_fixed (
          hash TEXT PRIMARY KEY,
          system_prompt_json TEXT NOT NULL, instructions_json TEXT NOT NULL, tools_json TEXT NOT NULL,
          created_at TEXT NOT NULL
        );
        -- `request_message`：第一次请求里的一条消息（pydantic-ai 的消息，`ModelMessagesTypeAdapter` 那个形状；系统提示另在 `request_fixed`），
        -- 按内容的哈希只存一份。每一轮都重发前面整段历史：一轮存一整份是平方增长，按消息去重以后前几轮那几条都指向同一行。
        CREATE TABLE IF NOT EXISTS request_message (
          hash TEXT PRIMARY KEY,
          message_json TEXT NOT NULL
        );
        -- `round_request`：这一轮用的是哪一份固定的（`fixed_hash`）、这一轮随轮变的那一段 instructions（`round_instructions_json`：焦点、
        -- 上下文清单、方向……，`agent.dispatch` 的 `round_text`；`round_parts_json` 是它按哪几块拼的，`[{id, text}]`）、重发的历史（`history_json`：`[{roundId, messages: [哈希…]}]`，按轮分开，
        -- 第一段前面带着开场盘点和压缩摘要；`roundId` 是 null 时分不出轮）、这一轮自己的那几条（`request_json`：`[哈希…]`）、压缩摘要是哪一份
        -- （`summary_id`，`thread_summary.id`）。`sent`：1 记下了；0 这一轮一次请求都没发出去、2 发了但记的时候出错了（这两种那几格是空的）。
        CREATE TABLE IF NOT EXISTS round_request (
          round_id TEXT PRIMARY KEY REFERENCES round(id),
          sent INTEGER NOT NULL, fixed_hash TEXT,
          round_instructions_json TEXT NOT NULL, round_parts_json TEXT NOT NULL,
          history_json TEXT NOT NULL, request_json TEXT NOT NULL,
          summary_id TEXT, recorded_at TEXT NOT NULL
        );
        -- 长对话压缩（单 33 第二步 ⑤）：一条对话压过的摘要。`covered_json` 是压进去的那几轮（round id，按先后，显示中的）；`first_round` /
        -- `last_round` 是它们在压的那一刻是第几轮（显示中的轮次从 1 数）；摘要两块：`program_block`（程序写的，作者原话逐字、读过什么、提议现读……）
        -- 和 `ai_block`（这条对话的模型归纳的）。`status`：active 正在用 / undone 作者撤回了 / invalid 压进去的某一轮被删了（或撤回删除了它前面的
        -- 一轮）/ replaced 再压一次换掉了。同一条对话至多一份 active。压那一下用了多少（`input_tokens` 那三格，NULL = 没报）、用的哪个模型照记。
        -- messages_json 一个字不动：摘要另存，屏幕上照旧显示全部轮次。只加表、不升版本号。
        CREATE TABLE IF NOT EXISTS thread_summary (
          id TEXT PRIMARY KEY, thread_id TEXT NOT NULL REFERENCES thread(id), status TEXT NOT NULL,
          covered_json TEXT NOT NULL, first_round INTEGER NOT NULL, last_round INTEGER NOT NULL,
          program_block TEXT NOT NULL, ai_block TEXT NOT NULL, reason TEXT NOT NULL, model TEXT,
          input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER,
          created_at TEXT NOT NULL, status_at TEXT
        );
        CREATE INDEX IF NOT EXISTS ix_thread_summary_thread ON thread_summary(thread_id, status);
        -- 这条对话最近一次压缩试了什么结果（单 33 第二步：没明显变短 / 条号章名对不上 / 失败 / 期间作者又发了一句 → 不换，提示里说一句）：
        -- `outcome` 是 replaced / nothing（没什么可压）/ not_shorter / mismatch / failed / interrupted；`detail` 是给作者看的那一句。只留最近一次。
        CREATE TABLE IF NOT EXISTS thread_compaction (
          thread_id TEXT PRIMARY KEY REFERENCES thread(id),
          outcome TEXT NOT NULL, reason TEXT NOT NULL, detail TEXT, at TEXT NOT NULL,
          auto_failures INTEGER NOT NULL DEFAULT 0, auto_failed_tokens INTEGER
        );
        -- 交接单（作者 10-26 再改，调研报告第十节：「首先打磨并呈现handoff，可以多轮细化修改，用户可以查看和编辑；接着调用正文模型进行正文撰写。
        -- 这个过程可以由用户审阅并批准」）：对话模型用 `draft_handoff` 起草 / 改，作者在界面上看、改、放弃，点批准那一轮才交给正文模型写
        -- （`handoff_store`）。`version` 每改一次加一；`edited_by` 是 ai / author；`status` 是 pending（待批准）/ writing（正在写）/ written（写成、
        -- 记成了提议，`proposal_item_id`）/ discarded（作者放弃，能撤回到 pending，作者 10-28）；`handoff_json` 是交接单那几格；`author_words_json` 是起草到
        -- 批准那几轮作者的原话（`[{roundId, kind, text}]`，kind 是 draft / approve）；`last_error` 是上一次没写成的那句话；`unrecorded_prose` 是正文模型写好了、
        -- 没加入提议列表的那一份正文（只有加成了才清空；~~作者不要了也清~~——作者 10-28 要能撤回放弃，不要了不再清；改交接单不清）。不写外键：第一轮起草时这条
        -- 对话还没存下来。
        -- 同 round_forced_skill：只加一张表、不升版本号。
        CREATE TABLE IF NOT EXISTS handoff (
          id TEXT PRIMARY KEY,
          thread_id TEXT NOT NULL,
          created_round_id TEXT NOT NULL, updated_round_id TEXT,
          version INTEGER NOT NULL, edited_by TEXT NOT NULL, status TEXT NOT NULL,
          handoff_json TEXT NOT NULL, author_words_json TEXT NOT NULL,
          proposal_item_id TEXT, last_error TEXT,
          created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
          approved_by TEXT, unrecorded_prose TEXT, prose_cut TEXT
        );
        -- 三个模式（作者 10-26，调研报告第十一节；单子 order-be-ai-modes）：整本书一个档，替掉 `global_lock` 那一格的意思（`read_ai_mode`）。
        -- 至多一行（id = 1）：`mode` 是 readonly（只读锁定）/ review（允许修改·复核）/ continuous（允许修改·连贯）；`edit_mode` 是上一次选的
        -- 「允许修改」子选项（review / continuous），直接点「允许修改」沿用它。全自动模式不存：它是「跑一次」，跑的那几轮请求里带着。没有这一行
        -- = 还没换过档，照 `global_lock` 升上来。`global_lock` 照旧跟着写（只读锁定是 1，别的是 0），旧版本程序只认它。同 global_lock：只加表、
        -- 不升版本号。
        CREATE TABLE IF NOT EXISTS ai_mode (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          mode TEXT NOT NULL, edit_mode TEXT NOT NULL,
          updated_at TEXT NOT NULL
        );
        -- 换档那一刻（作者 10-26「换档那一刻在对话里留一行『从 A 换到 B』」）：整本书的，读对话时只带这条对话第一轮到最后一轮之间的。
        CREATE TABLE IF NOT EXISTS mode_change (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          changed_at TEXT NOT NULL, from_mode TEXT NOT NULL, to_mode TEXT NOT NULL
        );
        -- 这一轮开跑时是哪一档（作者 10-26「每一轮记下当时是哪一档」）：readonly / review / continuous / auto（带 `forwardedProps.auto` 的那几轮，
        -- 不管书里存的是哪一档）。这一张出现之前的旧轮没有这一行。同 round_forced_skill：只加一张表、不升版本号。
        CREATE TABLE IF NOT EXISTS round_mode (
          round_id TEXT PRIMARY KEY REFERENCES round(id),
          mode TEXT NOT NULL
        );
        -- 这一轮是自动模式替作者发的（作者 10-21「ai回复的气泡颜色要与用户有所差异 并且注明是 AI 自动」）：请求里 `forwardedProps.auto`
        -- 的那两格，`run_id` 是这一次自动跑的 id（前端起的），`step` 是第几步（从 1 起；第 0 步是作者自己写目标的那一轮，不带这一格）。
        -- 作者自己发的轮没有这一行。同 round_forced_skill：只加一张表、不升版本号。
        CREATE TABLE IF NOT EXISTS round_auto (
          round_id TEXT PRIMARY KEY REFERENCES round(id),
          run_id TEXT NOT NULL, step INTEGER NOT NULL
        );
        -- 自动模式里替身每走一步（`POST /agent/threads/{id}/auto-step`）的那一次：读的是哪一轮之后（`after_round_id`，那一刻这条对话最后
        -- 一轮），拍板了哪几条（`decisions_json`）、滤掉了哪几条和为什么（`dropped_json`）、下一步说什么或为什么停（`next_json`）；
        -- 替身那一次出错的，`next_json` 是 NULL、`error_json` 是 `{code, message, detail}`。读对话时挂在 `after_round_id` 那一轮上带回去。
        CREATE TABLE IF NOT EXISTS auto_step (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          thread_id TEXT NOT NULL REFERENCES thread(id),
          after_round_id TEXT NOT NULL REFERENCES round(id),
          run_id TEXT NOT NULL, step INTEGER NOT NULL, goal TEXT NOT NULL,
          decisions_json TEXT NOT NULL, dropped_json TEXT NOT NULL, next_json TEXT, error_json TEXT,
          created_at TEXT NOT NULL
        );
        -- `_round_view` 每一轮也按 after_round_id 查它（EXP-BATCH45 第 4 条跑 EXPLAIN QUERY PLAN 查出来的那一处 SCAN）：同上。
        CREATE INDEX IF NOT EXISTS ix_auto_step_after_round ON auto_step(after_round_id, id);
        -- `load_thread` 按对话的那两句（EXP-BATCH45 第 4 条，CONTROL 11-23「凡是还有 SCAN 的都补上」）：~~round 按 thread_id 扫的是全书所有
        -- 对话的轮、mode_change 按时间整张扫，各自还要临时排一次序~~。round 这个也给对话目录、时间线、瘦身那几句按 thread_id 查的用；
        -- 带上 created_at（mode_change 带上 id）是因为都按它排，排好的索引顺着读、不用另排。同上：老库打开时建上、一行数据不动、不升版本号。
        CREATE INDEX IF NOT EXISTS ix_round_thread ON round(thread_id, created_at);
        CREATE INDEX IF NOT EXISTS ix_mode_change_at ON mode_change(changed_at, id);
        -- 这本书上次开着哪条对话（作者 11-10「刷新后，停在原来开着的那一条」；单子 order-be-thread-stay，EXP-BATCH13 单 32）：整本书一个，同 `ai_mode`
        -- 至多一行（id = 1）。`kind` 是 thread（`thread_id` 那一条）/ list（停在对话目录）/ new（一条还没说过话的新对话）。没有这一行 = 停在目录。
        -- 同 ai_mode：只加表、不升版本号。
        CREATE TABLE IF NOT EXISTS open_thread (
          id INTEGER PRIMARY KEY CHECK (id = 1),
          kind TEXT NOT NULL, thread_id TEXT,
          updated_at TEXT NOT NULL
        );
        -- 智能体人设（作者 11-12，单子 order-be-persona，`persona.py`）：这一轮主请求跑完以后按人设改写的那一次。`persona_id` / `name` 是开跑那一刻用的那一个
        -- （以后改名、删掉照旧显示当时的）；`status` 是 ok / quote_changed（引文被改，显示原回复）/ failed（没生成出来，显示原回复）；`rewritten_text`
        -- 是改写交回来的字（没生成出来的是到断掉为止那一截，可能是空的），`original_text` 是改写时用的原回复（这一轮所有回复文字按先后拼起来）。
        -- 用量单记（同 round_writer：四样 token NULL = 不知道），`round_usage` 照旧只算主请求。**`round.messages_json` 一个字不动**：存进历史、下一轮
        -- 发给 AI、压缩摘要用的都是原回复。关着人设、开着没选的轮、没有回复文字的轮没有这一行。同 round_forced_skill：只加一张表、不升版本号。
        CREATE TABLE IF NOT EXISTS round_persona (
          round_id TEXT PRIMARY KEY REFERENCES round(id),
          thread_id TEXT NOT NULL,
          persona_id TEXT NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL,
          rewritten_text TEXT NOT NULL, original_text TEXT NOT NULL,
          profile_name TEXT, model TEXT,
          input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER,
          elapsed_ms INTEGER NOT NULL,
          created_at TEXT NOT NULL,
          failure_reason TEXT,
          sent INTEGER NOT NULL DEFAULT 1
        );
        -- 这一轮之后起标题的那一次（作者 11-18，单子 order-ai-thread-title，`thread_title.py`）：调试页那一轮下面单独那一段「标题」。`outcome` 是
        -- changed（换了）/ kept（保持，含「不保持」却给了空标题、清理以后和现在一样）/ failed（`failure` 是 timeout / error / bad_format，`error` 是那一句）；
        -- `previous_title` 是发的时候的标题（没有是 NULL），`new_title` 是这一次以后的标题；`instructions` / `prompt` 是真发出去的那两段，`response` 是模型交回来的
        -- 原文（出错、超时是 NULL）；用量单记（四样 token NULL = 不知道），**不算进 `round_usage`**。连着几轮结束时中间跳过的那几轮、停掉 / 出错 / 只换一张卡
        -- 的轮没有这一行。同 round_forced_skill：只加一张表、不升版本号。
        CREATE TABLE IF NOT EXISTS round_title (
          round_id TEXT PRIMARY KEY REFERENCES round(id),
          thread_id TEXT NOT NULL,
          outcome TEXT NOT NULL, failure TEXT, error TEXT,
          previous_title TEXT, new_title TEXT,
          instructions TEXT NOT NULL, prompt TEXT NOT NULL, response TEXT,
          profile_name TEXT, model TEXT, reasoning_effort TEXT,
          input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER,
          elapsed_ms INTEGER NOT NULL,
          created_at TEXT NOT NULL
        );
        -- 外面的 AI 工具经 MCP 开的对话（作者 11-25 / 11-26，设计 docs/ai-decide/design-mcp.md 第三节，`mcp_record.py`）：这条对话从哪个客户端来
        -- （`clientInfo` 自报的名字和版本，只拿来显示，规范也说不许拿它做安全判断；没报是 NULL）。有这一行的就是外部对话：网页上只读，MCP 那一路
        -- 只许接这种对话。同 round_forced_skill：只加一张表、不升版本号。
        CREATE TABLE IF NOT EXISTS thread_source (
          thread_id TEXT PRIMARY KEY REFERENCES thread(id),
          client_name TEXT, client_version TEXT,
          created_at TEXT NOT NULL
        );
        -- 外面的 AI 工具没先开一轮就调别的工具、或者带了认不得的轮次（设计第三节 3.2）：没有对话可挂，记进这本账（参数、退回的那一句、哪个客户端），
        -- 「协作对话管理」里看得到它试过。同上，只加一张表。
        CREATE TABLE IF NOT EXISTS mcp_refused (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          at TEXT NOT NULL, tool_name TEXT NOT NULL, arguments_json TEXT NOT NULL, why TEXT NOT NULL,
          client_name TEXT
        );
        -- 用量（EXPORTUSE，设置里「用量」那一页，`usage_summary.py`）：对话、写正文、按人设改写、起标题各有自己那张表（上面），这里记别的花钱的那几次：
        -- `kind` 是 compaction（压缩，每一次问了模型都记，不管换没换上）/ auto_step（全自动替身那一步）/ organizer_digest、organizer_names、
        -- organizer_map、organizer_ledger（整理层：章摘要、名字索引、全书地图、伏笔账）。整理层的库在 `derived/`、坏了整个重建，所以记在这里不记在那里。
        -- `model` 是发请求的那个模型名（同 `round_model.model`），`profile_id` 是哪一档（知道才记）；四样 token NULL = 服务商没回（不知道）；`ended_at` 是
        -- 那一次回来的时刻（UTC，`_now()`）。不挂对话（没有 thread_id / round_id）：导出作品包时删掉的对话那一刀不碰它。同 round_forced_skill：只加一张表、不升版本号。
        CREATE TABLE IF NOT EXISTS spend_record (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          kind TEXT NOT NULL,
          model TEXT, profile_id TEXT,
          calls INTEGER NOT NULL,
          input_tokens INTEGER, output_tokens INTEGER, cache_read_tokens INTEGER, cache_write_tokens INTEGER,
          ended_at TEXT NOT NULL
        );
        """
    )
    # **没建全的一笔事务写完**（12-23 三单合一的门槛 gate-2 红过一次）：~~一句一句各自提交~~——新书第一次打开要建三十几张表和索引，回滚日志模式下
    # 每一句都要整库的独占锁、都要落一次盘；开页那一刻同时进来的七八个请求排在后面，盘正忙时等满 5 秒（sqlite3 默认忙等）就是 503 `write_busy`。
    # 先拿写锁再建：同时打开的几个里只有一个真写，别的等它这一笔提交完，看到都在、什么都不写。都在的（平常每一次）照旧原样跑一遍，不拿写锁。
    present = {row[0] for row in conn.execute("SELECT name FROM sqlite_master")}
    if _schema_objects(schema) <= present:
        conn.executescript(schema)
    else:
        try:
            conn.executescript(f"BEGIN IMMEDIATE;{schema}COMMIT;")
        except BaseException:
            conn.close()  # 没提交的那一笔跟着撤掉，不留半套表
            raise
    conn.commit()
    return conn


def _decode_messages(messages_json: str) -> list[Any]:
    from pydantic_ai.messages import ModelMessagesTypeAdapter

    try:
        return list(ModelMessagesTypeAdapter.validate_json(messages_json))
    except ValueError as exc:
        raise InvalidCollaborationHistoryError(
            "协作历史无法读取；请保留作品包并联系支持人员"
        ) from exc


def _project_response(messages_json: str) -> tuple[list[dict[str, Any]], bool]:
    """Project stored model messages into one ordered, UI-safe segment stream."""
    try:
        messages = _decode_messages(messages_json)
    except InvalidCollaborationHistoryError:
        return [], True

    segments: list[dict[str, Any]] = []
    tool_returns: dict[str, Any] = {}
    for message in messages:
        for part in getattr(message, "parts", []):
            part_kind = getattr(part, "part_kind", None)
            if part_kind == "tool-return":
                call_id = getattr(part, "tool_call_id", None)
                if isinstance(call_id, str):
                    tool_returns[call_id] = getattr(part, "content", None)

    for message in messages:
        for part in getattr(message, "parts", []):
            part_kind = getattr(part, "part_kind", None)
            if part_kind == "thinking":
                content = getattr(part, "content", None)
                if isinstance(content, str):
                    segments.append({"kind": "thinking", "text": content})
            elif part_kind == "text":
                content = getattr(part, "content", None)
                if isinstance(content, str):
                    segments.append({"kind": "text", "text": content})
            elif part_kind == "tool-call":
                call_id = getattr(part, "tool_call_id", None)
                args: dict[str, Any] | None = getattr(part, "args", None)
                if isinstance(args, str):
                    try:
                        decoded = json.loads(args)
                    except (TypeError, ValueError):
                        decoded = None
                    args = decoded if isinstance(decoded, dict) else None
                elif not isinstance(args, dict):
                    args = None
                segments.append({
                    "kind": "tool",
                    "name": getattr(part, "tool_name", ""),
                    "args": args,
                    "result": tool_returns.get(call_id) if isinstance(call_id, str) else None,
                    "callId": call_id if isinstance(call_id, str) else None,
                })
    return segments, False


def _segments_projections(segments: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], str]:
    tools: list[dict[str, Any]] = []
    text_parts: list[str] = []
    for segment in segments:
        if segment.get("kind") == "text":
            text = segment.get("text")
            if isinstance(text, str):
                text_parts.append(text)
        elif segment.get("kind") == "tool":
            tools.append({
                "name": segment.get("name", ""),
                "args": segment.get("args"),
                "result": segment.get("result"),
            })
    return tools, "".join(text_parts)


def list_thread_summaries(package: str | Path) -> list[dict[str, Any]]:
    """协作栏的对话列表：只列显示中的（单 35：~~全部~~，已归档、已删除的在「协作对话管理」里，`list_managed_threads`）；轮数、第一句、最新一句只算显示中的轮次。

    `lastMessage`（多标签页第二期要的，CONTROL 11-16）：最新一轮没单删的作者原话，截 200 字，一轮都没有是 None——同「协作对话管理」那一份（单 37，
    `_MANAGED_SELECT` 的 `last_message`）。只有一轮的也给（作者 11-18 第二行要写）。

    `title` / `titleAt`（作者 11-18，单子 order-ai-thread-title）：AI 起的标题、最近一次换标题那一刻；还没起过（第一轮的还没回来、老对话）是 None。

    `source`（MCP 第一步 1b，fe 代做后端，CONTROL 11-26 定）：外面的 AI 工具开的对话（`thread_source` 有这一行）带客户端自报的名字和版本，网页里开的是 None。"""
    with closed_after(_connect(package)) as conn:
        rows = conn.execute("""
            SELECT t.id, t.focus_json, t.created_at, t.updated_at, t.title, t.title_at,
                   s.thread_id AS source_thread, s.client_name AS source_name, s.client_version AS source_version,
                   COUNT(r.id) AS round_count,
                   (SELECT user_message FROM round r2 WHERE r2.thread_id=t.id AND r2.deleted_at IS NULL
                    ORDER BY r2.created_at, r2.rowid LIMIT 1) AS first_message,
                   (SELECT user_message FROM round r3 WHERE r3.thread_id=t.id AND r3.deleted_at IS NULL
                    ORDER BY r3.created_at DESC, r3.rowid DESC LIMIT 1) AS last_message
            FROM thread t LEFT JOIN round r ON r.thread_id=t.id AND r.deleted_at IS NULL
            LEFT JOIN thread_source s ON s.thread_id=t.id
            WHERE t.status='shown'
            GROUP BY t.id ORDER BY t.updated_at DESC, t.rowid DESC
        """).fetchall()
    return [{"threadId": row["id"], "focus": json.loads(row["focus_json"]),
             "createdAt": row["created_at"], "updatedAt": row["updated_at"],
             "roundCount": row["round_count"],
             "firstMessage": row["first_message"][:200] if row["first_message"] is not None else None,
             "lastMessage": row["last_message"][:200] if row["last_message"] is not None else None,
             "title": row["title"], "titleAt": row["title_at"],
             "source": None if row["source_thread"] is None else {"clientName": row["source_name"], "clientVersion": row["source_version"]}}
            for row in rows]


# 读命中数时 pydantic-ai 没映射的那几个名字，按先后取第一个有的（`details` 里那份由 `settings._with_cache_usage` / pydantic-ai 从原始用量补齐，
# 嵌着的用点连名字）：DeepSeek 的顶层 `prompt_cache_hit_tokens`；Anthropic 原生的 `cache_read_input_tokens`——中转原样转回来时在顶层，有的
# 塞进 `prompt_tokens_details` 里；Gemini 原生的 `cachedContentTokenCount`（pydantic-ai 记进 `details.cached_content_tokens`）。
CACHE_HIT_FIELDS = (
    "prompt_cache_hit_tokens",
    "cache_read_input_tokens",
    "prompt_tokens_details.cache_read_input_tokens",
    "cached_content_tokens",
)

# 一轮的用量（`round_usage`，作者 2026-10-15：「气泡最下侧显示使用的↑ ↓ token 数量、缓存、耗时、TPS等信息」）里缓存读 / 写那两格
# 「服务商回没回」认这几个原始名字（`details` 里那份，`settings._with_cache_usage` / pydantic-ai 补进去的）：回了，哪怕是 0，就是知道；一个都没有、
# pydantic-ai 映射出来的那一格也是 0，就是不知道。读：OpenAI 的 `prompt_tokens_details.cached_tokens` + `CACHE_HIT_FIELDS`；写：Anthropic 的
# `cache_creation_input_tokens`（原生，或中转原样转回来在顶层 / 塞进 `prompt_tokens_details`）。OpenAI 不回写缓存，那一格就是不知道。
_READ_FIELDS = ("prompt_tokens_details.cached_tokens", *CACHE_HIT_FIELDS)
_WRITE_FIELDS = ("cache_creation_input_tokens", "prompt_tokens_details.cache_creation_input_tokens")


def _reported(mapped: int, details: dict[str, Any], names: tuple[str, ...]) -> int | None:
    """一次请求里缓存读 / 写那一格：pydantic-ai 映射出来的不是 0 就是它；否则看 `details` 里有没有那几个原始名字（有就是回了，取第一个）；
    都没有是 `None`（不知道）。"""
    if mapped:
        return mapped
    for name in names:
        value = details.get(name)
        if isinstance(value, int):
            return value
    return None


def round_token_usage(messages: list[Any]) -> dict[str, Any]:
    """这一轮用了多少 token：`round_usage` 里和计时无关的那几格。新轮次存进库（`agent.round_usage` 加上耗时、首字）、旧轮次读的时候从存档推
    （`load_thread`）都是这一份，口径只有一处。

    - `requests`：这一轮的模型回复有几条（一次请求一条；停掉时说到一半的那一条也算；批准交接单那一轮本地发的那一步不算，`model_replies`）。
    - 四样 token 是几次请求**加总**，每一格只加「这一次回了」的；一次都没回是 `None`（不知道），不是 0。「回了用量」认法：输入、输出有一个不是 0，
      或者 `details` 里有东西——服务商不回用量时 pydantic-ai 给的是全 0、`details` 空（停掉时说到一半的那一次，OpenAI 的用量在最后一块，也是这样）。
    """
    totals: dict[str, int | None] = {"inputTokens": None, "outputTokens": None, "cacheReadTokens": None, "cacheWriteTokens": None}

    def add(name: str, value: int | None) -> None:
        if value is not None:
            totals[name] = (totals[name] or 0) + value

    responses = model_replies(messages)
    for response in responses:
        usage = response.usage
        details = dict(getattr(usage, "details", None) or {})
        if not (usage.input_tokens or usage.output_tokens or details):
            continue
        add("inputTokens", int(usage.input_tokens or 0))
        add("outputTokens", int(usage.output_tokens or 0))
        add("cacheReadTokens", _reported(int(usage.cache_read_tokens or 0), details, _READ_FIELDS))
        add("cacheWriteTokens", _reported(int(usage.cache_write_tokens or 0), details, _WRITE_FIELDS))
    return {"requests": len(responses), **totals}


def responded_models(messages: list[Any]) -> list[str]:
    """服务商回包里说的模型名，这一轮一次请求一个、按先后（pydantic-ai 的 `ModelResponse.model_name` 就是回包里那个 `model`）。没说的不记。
    新轮次记进 `round_model.responded_json`、旧轮次从存档推（`load_thread`）都是这一份。"""
    return [message.model_name for message in model_replies(messages)
            if isinstance(getattr(message, "model_name", None), str) and message.model_name]


# 作者批准交接单那一轮（作者 10-26 再改）：开头那一步「替对话模型发一次 write_prose」是本地做的（`agent.ApprovedHandoffModel`），不打服务商，
# 那一条回复的 `model_name` 是这个记号。它不算这一轮的请求、用量、回包里说的模型（`model_replies`）；存档里照样留着（过程那一栏、重放要它）。
APPROVED_HANDOFF_STEP = "navelstar:approved-handoff"


def model_replies(messages: Sequence[Any]) -> list[Any]:
    """这一轮服务商真回的那几条回复（`ModelResponse`），去掉批准交接单那一轮本地发的那一步（`APPROVED_HANDOFF_STEP`）。"""
    from pydantic_ai.messages import ModelResponse

    return [message for message in messages
            if isinstance(message, ModelResponse) and message.model_name != APPROVED_HANDOFF_STEP]


def responded_view(names: list[str]) -> list[dict[str, Any]]:
    """`responded` 那一格：每个模型名用了几次，**按次数排**，次数一样按先出现的先。"""
    counts: dict[str, int] = {}
    for name in names:
        counts[name] = counts.get(name, 0) + 1
    # `sorted` 是稳定的：次数一样的照 `counts` 里的先后（先出现的先）。
    return [{"name": name, "requests": counts[name]} for name in sorted(counts, key=lambda name: -counts[name])]


def _archived_usage_view(messages: list[Any]) -> dict[str, Any] | None:
    """没有 `round_usage` 那一行的旧轮次（这张表 10-15 才有，作者那之前的对话都没记，作者 10-16：「为什么现在的 5174，对话里还是没有显示模型、
    tps 数据信息等？？」）：读的时候从这一轮存下的消息推 token（`round_token_usage`，和新轮次一个口径），**不写回库**。

    耗时、首字、TPS 不推：存档里只有每条回复的 `timestamp`，不是首字、也不是这一轮从哪一刻算起，推出来是错的数——三格 `None`，界面不画。
    四样 token 一样都不知道（服务商一次都没回用量）就没有可画的：`None`，整行不画。
    """
    tokens = round_token_usage(messages)
    if all(tokens[name] is None for name in ("inputTokens", "outputTokens", "cacheReadTokens", "cacheWriteTokens")):
        return None
    return {**tokens, "elapsedMs": None, "firstTokenMs": None, "tps": None}


def _archived_model_view(messages: list[Any]) -> dict[str, Any] | None:
    """没有 `round_model` 那一行的旧轮次：读的时候从存档推回包里说的模型名（`responded_models`，和新轮次一个口径），**不写回库**。

    存档里没有作者当时选的哪个档案、哪个模型、思考深度发的哪一档：`source` 记 `archive`，那几格空着（模型那一格只写回包里说的模型名，降档那一段不画）。
    `profileName` 不拿回包里的 `provider_name` 顶：那是协议名（openai / anthropic），不是作者起的档案名。回包一个模型名都没说：`None`，模型那一格不画。
    """
    names = responded_models(messages)
    if not names:
        return None
    return {"source": "archive", "profileName": None, "model": None, "reasoningEffort": None, "sentEfforts": [],
            "responded": responded_view(names)}


def _usage_view(conn: sqlite3.Connection, round_id: str) -> dict[str, Any] | None:
    """这一轮用了多少（`round_usage`），给气泡最下面那一行（作者 2026-10-15）。这一张出现之前的旧轮没有这一行：`None`（`load_thread` 再从存档推，`_archived_usage_view`）。

    token 那四格 `None` = 不知道（服务商没回），照原样给，不补 0。`tps` 在这里算、只算这一处：**输出 token ÷ 出字那一段**（从首字到这一轮存下），
    不是 ÷ 总耗时——等模型开口的那一段（排队、读上下文）不算进生成速度。输出不知道、没吐过字、出字那一段是 0 的，`None`。
    """
    row = conn.execute(
        "SELECT requests, input_tokens, output_tokens, cache_read_tokens, cache_write_tokens, elapsed_ms, first_token_ms "
        "FROM round_usage WHERE round_id=?", (round_id,)
    ).fetchone()
    if row is None:
        return None
    output, elapsed, first = row["output_tokens"], row["elapsed_ms"], row["first_token_ms"]
    speaking = None if first is None else elapsed - first
    tps = round(output / (speaking / 1000), 1) if output is not None and speaking is not None and speaking > 0 else None
    return {
        "requests": row["requests"],
        "inputTokens": row["input_tokens"],
        "outputTokens": output,
        "cacheReadTokens": row["cache_read_tokens"],
        "cacheWriteTokens": row["cache_write_tokens"],
        "elapsedMs": elapsed,
        "firstTokenMs": first,
        "tps": tps,
    }


def _model_view(conn: sqlite3.Connection, round_id: str) -> dict[str, Any] | None:
    """这一轮选的哪个模型、真用的哪个（`round_model`，model-switch 那一单记的），给气泡上模型那一格（作者 2026-10-15；10-16 起在抬头那一行右边）。旧轮没有：`None`（`load_thread` 再从存档推，`_archived_model_view`）。

    `responded`：服务商回包里说的模型名，**按用了几次排**（一轮里几次请求、用到不止一个时都列），次数一样按先出现的先。`sentEfforts`：每一次请求
    真发出去的那一档（被服务商退过档的是退之后的，整格不发是 `null`），按先后。
    """
    row = conn.execute(
        "SELECT source, profile_name, model, reasoning_effort, sent_efforts_json, responded_json FROM round_model WHERE round_id=?",
        (round_id,),
    ).fetchone()
    if row is None:
        return None
    return {
        "source": row["source"],
        "profileName": row["profile_name"],
        "model": row["model"],
        "reasoningEffort": row["reasoning_effort"],
        "sentEfforts": json.loads(row["sent_efforts_json"]),
        "responded": responded_view(json.loads(row["responded_json"])),
    }


def _writer_view(conn: sqlite3.Connection, round_id: str) -> dict[str, Any] | None:
    """这一轮交接写正文用了多少（`round_writer`，作者 10-26）：`{profileName, model, reasoningEffort, usesChatModel, calls, inputTokens,
    outputTokens, cacheReadTokens, cacheWriteTokens, elapsedMs}`；没交接过（以及这一张出现之前的旧轮）是 `None`。token 那四格 `None` = 不知道。"""
    row = conn.execute(
        "SELECT profile_name, model, reasoning_effort, uses_chat_model, calls, input_tokens, output_tokens, cache_read_tokens, "
        "cache_write_tokens, elapsed_ms FROM round_writer WHERE round_id=?", (round_id,)
    ).fetchone()
    if row is None:
        return None
    return {
        "profileName": row["profile_name"], "model": row["model"], "reasoningEffort": row["reasoning_effort"],
        "usesChatModel": bool(row["uses_chat_model"]), "calls": row["calls"],
        "inputTokens": row["input_tokens"], "outputTokens": row["output_tokens"],
        "cacheReadTokens": row["cache_read_tokens"], "cacheWriteTokens": row["cache_write_tokens"],
        "elapsedMs": row["elapsed_ms"],
    }


def _persona_view(conn: sqlite3.Connection, round_id: str) -> dict[str, Any] | None:
    """这一轮按人设改写的那一次（`round_persona`，`persona.round_view` 那个形状）；没改写过（关着、没选、没有回复文字、这一张出现之前的旧轮）是 `None`。"""
    from .persona import round_view

    return round_view(conn.execute("SELECT * FROM round_persona WHERE round_id=?", (round_id,)).fetchone())


def save_round_persona(package: str | Path, *, thread_id: str, round_id: str, persona_id: str, name: str, status: str,
                       rewritten_text: str, original_text: str, usage: Mapping[str, Any] | None, reason: str | None = None) -> dict[str, Any]:
    """记下这一轮按人设改写的那一次（主请求那一轮已经存进 `round` 以后），回读一轮时那一格（`persona.round_view`）。同一轮只记一次。
    `usage` 是 `None` = 改写请求根本没发（选的改写模型用不了）：`sent` 记 0，读出来的 `usage` 是 null。"""
    sent = usage is not None
    usage = usage or {}
    with closed_after(_connect(package)) as conn:
        conn.execute(
            "INSERT OR REPLACE INTO round_persona(round_id,thread_id,persona_id,name,status,rewritten_text,original_text,profile_name,model,"
            "input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,elapsed_ms,created_at,failure_reason,sent) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (round_id, thread_id, persona_id, name, status, rewritten_text, original_text, usage.get("profileName"), usage.get("model"),
             usage.get("inputTokens"), usage.get("outputTokens"), usage.get("cacheReadTokens"), usage.get("cacheWriteTokens"),
             int(usage.get("elapsedMs") or 0), _now(), reason, 1 if sent else 0),
        )
        conn.commit()
        view = _persona_view(conn, round_id)
    assert view is not None
    return view


def read_thread_title(package: str | Path, thread_id: str) -> tuple[str | None, str | None] | None:
    """这条对话现在的标题和最近一次换标题那一刻（`thread.title` / `title_at`，作者 11-18）；没有这条对话（还没存下、协作库都没有）是 `None`。**读不建库**。"""
    if not (Path(package).expanduser().resolve() / "collab.sqlite3").is_file():
        return None
    with closed_after(_connect(package)) as conn:
        row = conn.execute("SELECT title, title_at FROM thread WHERE id=?", (thread_id,)).fetchone()
    return None if row is None else (row["title"], row["title_at"])


def save_round_title(package: str | Path, *, thread_id: str, round_id: str, record: Mapping[str, Any]) -> bool:
    """记下这一轮之后起标题的那一次（`round_title`，`thread_title._ask` 那一份），`outcome` 是 changed 的同一个事务里把这条对话的标题换成 `newTitle`、
    `title_at` 记这一刻。协作库没了（换了书、整个 data 换了）、这一轮不在了：什么都不写、不建库，回 `False`。同一轮只记一次（后记的替掉先记的）。"""
    if not (Path(package).expanduser().resolve() / "collab.sqlite3").is_file():
        return False
    usage = record.get("usage") or {}
    with closed_after(_connect(package)) as conn:
        conn.execute("BEGIN IMMEDIATE")
        if conn.execute("SELECT 1 FROM round WHERE id=? AND thread_id=?", (round_id, thread_id)).fetchone() is None:
            conn.rollback()
            return False
        now = _now()
        conn.execute(
            "INSERT OR REPLACE INTO round_title(round_id,thread_id,outcome,failure,error,previous_title,new_title,instructions,prompt,response,"
            "profile_name,model,reasoning_effort,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,elapsed_ms,created_at) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (round_id, thread_id, record["outcome"], record.get("failure"), record.get("error"), record.get("previousTitle"),
             record.get("newTitle"), record["instructions"], record["prompt"], record.get("response"),
             usage.get("profileName"), usage.get("model"), usage.get("reasoningEffort"),
             usage.get("inputTokens"), usage.get("outputTokens"), usage.get("cacheReadTokens"), usage.get("cacheWriteTokens"),
             int(usage.get("elapsedMs") or 0), now),
        )
        if record["outcome"] == "changed":
            conn.execute("UPDATE thread SET title=?, title_at=? WHERE id=?", (record["newTitle"], now, thread_id))
        conn.commit()
    return True


def title_request_view(conn: sqlite3.Connection, round_id: str) -> dict[str, Any] | None:
    """调试页那一轮下面单独那一段「标题」（`round_title` 一行，作者 11-18）；这一轮之后没起过标题（停掉、出错、只换一张卡、连着几轮时被跳过的、这一张
    出现之前的旧轮）是 `None`。"""
    row = conn.execute("SELECT * FROM round_title WHERE round_id=?", (round_id,)).fetchone()
    if row is None:
        return None
    return {
        "outcome": row["outcome"], "failure": row["failure"], "error": row["error"],
        "previousTitle": row["previous_title"], "newTitle": row["new_title"],
        "instructions": row["instructions"], "prompt": row["prompt"], "response": row["response"],
        "usage": {"profileName": row["profile_name"], "model": row["model"], "reasoningEffort": row["reasoning_effort"],
                  "inputTokens": row["input_tokens"], "outputTokens": row["output_tokens"],
                  "cacheReadTokens": row["cache_read_tokens"], "cacheWriteTokens": row["cache_write_tokens"],
                  "elapsedMs": row["elapsed_ms"]},
        "at": row["created_at"],
    }


def load_round_meta(package: str | Path, thread_id: str, run_id: str) -> dict[str, Any] | None:
    """这一条对话里前端带着 `run_id` 发的那一轮存下了没有、用了多少、用的哪个模型、怎么结束的（`GET /agent/threads/{thread_id}/runs/{run_id}/meta`）。

    给本次会话里刚回完的那一轮用：它的气泡是流过来的消息拼的，不重读整条对话；这一轮一结束，前端按自己发出去时带的 AG-UI runId 来要这一份
    （`round.id` 是后端自己起的、前端不知道，所以按 `round_usage.run_id` 找）。还没存下（停掉的那一轮正在存）、不在这条对话里：`None`。
    """
    with closed_after(_connect(package)) as conn:
        found = conn.execute(
            "SELECT r.id FROM round r JOIN round_usage u ON u.round_id = r.id WHERE r.thread_id=? AND u.run_id=?",
            (thread_id, run_id),
        ).fetchone()
        if found is None:
            return None
        round_id = found["id"]
        ended = conn.execute("SELECT ended FROM round_end WHERE round_id=?", (round_id,)).fetchone()
        return {
            "usage": _usage_view(conn, round_id),
            "model": _model_view(conn, round_id),
            "ended": None if ended is None else ended["ended"],
            # 交接写正文（作者 10-26）：同整条对话里那一轮的 `writer`（气泡底下读这一份，不重读整条对话）。
            "writer": _writer_view(conn, round_id),
            # 这一轮开跑时是哪一档（单子 order-be-ai-modes）：同整条对话里那一轮的 `mode`。
            "mode": _round_mode_view(conn, round_id),
            # 按人设改写的那一次（作者 11-12，单子 order-be-persona）：同整条对话里那一轮的 `persona`，用量在它的 `usage` 里、和上面那一份分开。
            "persona": _persona_view(conn, round_id),
        }


def round_ai_adopted(package: str | Path, thread_id: str, run_id: str) -> list[str]:
    """前端带着 `run_id` 发的那一轮里 AI 照作者的话采纳成了的条目 id（`decide_proposals` 每一次的结果里 `outcome` 是 `adopted` 的，按先后；
    作者停下时还在线程里写的那一笔补记进这一轮之后也在里面）。这一轮没存下、不在这条对话里是 `[]`（`GET …/runs/{run_id}/settled`）。"""
    if not (Path(package).expanduser().resolve() / "collab.sqlite3").is_file():
        return []
    with closed_after(_connect(package)) as conn:
        rows = conn.execute(
            "SELECT t.result_json FROM tool_call t JOIN round r ON r.id = t.round_id JOIN round_usage u ON u.round_id = r.id "
            "WHERE r.thread_id=? AND u.run_id=? AND t.tool_name='decide_proposals' ORDER BY t.id",
            (thread_id, run_id),
        ).fetchall()
    adopted: list[str] = []
    for row in rows:
        result = json.loads(row["result_json"])
        given = result.get("results") if isinstance(result, dict) else None
        for one in given if isinstance(given, list) else []:
            if isinstance(one, dict) and one.get("outcome") == "adopted" and isinstance(one.get("item_id"), str):
                adopted.append(one["item_id"])
    return adopted


def _round_mode_view(conn: sqlite3.Connection, round_id: str) -> str | None:
    """这一轮开跑时是哪一档（`round_mode`）；这一张出现之前的旧轮是 `None`。"""
    row = conn.execute("SELECT mode FROM round_mode WHERE round_id=?", (round_id,)).fetchone()
    return None if row is None else str(row["mode"])


def _round_view(conn: sqlite3.Connection, row: sqlite3.Row, *, thread_status: str, include_deleted: bool) -> dict[str, Any]:
    """一轮的投影（`load_thread` 每一轮那一份；调试页单读一轮也用它，`debug_view`）。`row` 是 `round` 那一行（id、created_at、user_message、
    messages_json、focus_json、deleted_at）。"""
    context = conn.execute(
        "SELECT context_text FROM context_snapshot WHERE round_id=? "
        "ORDER BY id DESC LIMIT 1", (row["id"],)
    ).fetchone()
    tool_rows = conn.execute(
        "SELECT tool_name, arguments_json, result_json FROM tool_call "
        "WHERE round_id=? ORDER BY id", (row["id"],)
    ).fetchall()
    table_tools: list[dict[str, Any]] = []
    for tool in tool_rows:
        table_tools.append({
            "name": tool["tool_name"],
            "args": json.loads(tool["arguments_json"]),
            "result": json.loads(tool["result_json"]),
        })
    forced = conn.execute(
        "SELECT skill_id, name FROM round_forced_skill WHERE round_id=? ORDER BY id", (row["id"],)
    ).fetchall()
    quote = conn.execute(
        "SELECT kind, target_id, label, choice FROM round_quote WHERE round_id=?", (row["id"],)
    ).fetchone()
    mentions = conn.execute(
        'SELECT kind, target_id, label, start, "end" FROM round_mention WHERE round_id=? ORDER BY seq', (row["id"],)
    ).fetchall()
    ended = conn.execute("SELECT ended FROM round_end WHERE round_id=?", (row["id"],)).fetchone()
    auto = conn.execute("SELECT run_id, step FROM round_auto WHERE round_id=?", (row["id"],)).fetchone()
    auto_steps = [_auto_step_view(step) for step in conn.execute(
        "SELECT * FROM auto_step WHERE after_round_id=? ORDER BY id", (row["id"],)
    )]
    segments, assistant_text_unavailable = _project_response(row["messages_json"])
    if assistant_text_unavailable or (not segments and table_tools):
        segments = [
            {"kind": "tool", "name": tool["name"], "args": tool["args"],
             "result": tool["result"], "callId": None}
            for tool in table_tools
        ]
    tools, assistant_text = _segments_projections(segments)
    # 用了多少、用的哪个模型（作者 2026-10-15）：表里有那一行的以表为准；这两张表出现之前的旧轮没有，读的时候从这一轮存下的消息推
    # （`_archived_usage_view` / `_archived_model_view`，不写回库）。存档读不出来的轮次不推。
    usage = _usage_view(conn, row["id"])
    model = _model_view(conn, row["id"])
    if (usage is None or model is None) and not assistant_text_unavailable:
        archived = _decode_messages(row["messages_json"])
        usage = usage if usage is not None else _archived_usage_view(archived)
        model = model if model is not None else _archived_model_view(archived)
    return {
        "id": row["id"],
        "createdAt": row["created_at"],
        "focus": json.loads(row["focus_json"]),
        "userMessage": row["user_message"],
        "contextText": context["context_text"] if context is not None else "",
        "segments": segments,
        "toolCalls": tools,
        "assistantText": assistant_text,
        "assistantTextUnavailable": assistant_text_unavailable,
        "forcedSkills": [{"id": one["skill_id"], "name": one["name"]} for one in forced],
        # 旧轮、普通输入框发的轮没有这一行：`None`，不补。
        "quote": None if quote is None else {
            "kind": quote["kind"], "targetId": quote["target_id"],
            "label": quote["label"], "choice": quote["choice"],
        },
        # 作者那句话里 @ 点名的几样（作者 11-21，单子 order-mention-link）：按先后；旧轮、没点名的轮是 `[]`。
        "mentions": [
            {"kind": one["kind"], "targetId": one["target_id"], "label": one["label"], "start": one["start"], "end": one["end"]}
            for one in mentions
        ],
        # 这一轮没有好好说完：stopped（作者停掉）/ failed（半路出错）；跑完的轮、这一格出现之前的旧轮是 `None`。
        "ended": None if ended is None else ended["ended"],
        # 推不出来的（存档里一个用量、一个模型名都没有）是 `None`，气泡上不画。
        "usage": usage,
        "model": model,
        # 这一轮交接写正文用了多少（作者 10-26，`round_writer`）；没交接过是 `None`。`usage` 照旧只算对话模型自己的。
        "writer": _writer_view(conn, row["id"]),
        # 自动模式替作者发的这一轮：`{runId, step}`；作者自己发的是 `None`（气泡上「AI 自动」读它）。
        "auto": None if auto is None else {"runId": auto["run_id"], "step": auto["step"]},
        # 这一轮之后替身走的那几步（一般一次；前端只在一轮收尾后问一次）：拍板、滤掉、下一步 / 为什么停、出错。
        "autoSteps": auto_steps,
        # 这一轮开跑时是哪一档（单子 order-be-ai-modes，气泡上标出来）；旧轮是 `None`。
        "mode": _round_mode_view(conn, row["id"]),
        # 按人设改写的那一次（作者 11-12，单子 order-be-persona）：显示用的字、人设名字、原回复（「查看原回复」）、状态、上屏那一句、单记的用量；
        # 没改写过的轮是 `None`。`segments` / `assistantText` 照旧是原回复（替身、压缩读的都是它们）。
        "persona": _persona_view(conn, row["id"]),
        # 「协作对话管理」才带（单 35）：这一轮看不见（单删的，或者整条已删除）；`deletedAt` 是单删那一刻，整条删的是 `None`、看 `status`。
        **({"deleted": row["deleted_at"] is not None or thread_status == "deleted", "deletedAt": row["deleted_at"]}
           if include_deleted else {}),
    }


def load_thread(package: str | Path, thread_id: str, *, include_deleted: bool = False) -> dict[str, Any] | None:
    """Return the UI projection of one collaboration thread.

    单 35：缺省（协作栏）只带显示中的轮次，整条已删除的是 `None`（同没有）；已归档的照常读（在管理里点开、接着说）。`include_deleted`（「协作对话
    管理」）：全部轮次都在，每一轮多 `deleted`（单删的、或者整条已删除）、`deletedAt` 两格，回包多 `status` / `statusAt`。"""
    with closed_after(_connect(package)) as conn:
        thread = conn.execute(
            "SELECT id, focus_json, status, status_at, title, title_at FROM thread WHERE id=?", (thread_id,)
        ).fetchone()
        if thread is None or (thread["status"] == "deleted" and not include_deleted):
            return None
        try:
            focus = json.loads(thread["focus_json"])
            if not isinstance(focus, dict):
                raise TypeError
            rounds = conn.execute(
                "SELECT id, created_at, user_message, messages_json, focus_json, deleted_at FROM round "
                "WHERE thread_id=?" + ("" if include_deleted else " AND deleted_at IS NULL") + " ORDER BY created_at, rowid",
                (thread_id,),
            ).fetchall()
            result: list[dict[str, Any]] = []
            for row in rounds:
                result.append(_round_view(conn, row, thread_status=thread["status"], include_deleted=include_deleted))
            # 换档那几刻（作者 10-26「换档那一刻在对话里留一行」）：只带这条对话第一轮到最后一轮之间的，前端按时间插在气泡之间。
            mode_changes = mode_changes_between(conn, rounds[0]["created_at"], rounds[-1]["created_at"]) if rounds else []
        except InvalidCollaborationHistoryError:
            raise
        except (TypeError, ValueError) as exc:
            raise InvalidCollaborationHistoryError(
                "协作历史无法读取；请保留作品包并联系支持人员"
            ) from exc
    # 标题（作者 11-18，单子 order-ai-thread-title）：开标签、刷新以后读这一份就是现在的标题；没有是 None。
    view = {"threadId": thread["id"], "focus": focus, "rounds": result, "modeChanges": mode_changes,
            "title": thread["title"], "titleAt": thread["title_at"]}
    return {**view, "status": thread["status"], "statusAt": thread["status_at"]} if include_deleted else view


def _auto_step_view(row: sqlite3.Row) -> dict[str, Any]:
    next_step = None if row["next_json"] is None else json.loads(row["next_json"])
    error = None if row["error_json"] is None else json.loads(row["error_json"])
    return {
        "runId": row["run_id"], "step": row["step"], "goal": row["goal"],
        "decisions": json.loads(row["decisions_json"]), "dropped": json.loads(row["dropped_json"]),
        "next": next_step, "error": error, "createdAt": row["created_at"],
    }


def last_round_id(package: str | Path, thread_id: str) -> str | None:
    """这条对话此刻最后一轮的 id（同 `load_thread` 的先后，单 35 起只认显示中的轮次）；没有这条对话、一轮都没有是 `None`。"""
    if not (Path(package).expanduser().resolve() / "collab.sqlite3").is_file():
        return None
    with closed_after(_connect(package)) as conn:
        found = conn.execute(
            "SELECT id FROM round WHERE thread_id=? AND deleted_at IS NULL ORDER BY created_at DESC, rowid DESC LIMIT 1", (thread_id,)
        ).fetchone()
    return None if found is None else str(found["id"])


def round_user_messages(package: str | Path, thread_id: str, round_ids: Sequence[str]) -> dict[str, str]:
    """这条对话里这几轮作者那句话（`round.user_message`，点「继续抽卡」时框里写的那句也是它），按轮的 id。还没存下的（正在跑的这一轮）、
    不在这条对话里的不在回包里。"""
    if not round_ids or not (Path(package).expanduser().resolve() / "collab.sqlite3").is_file():
        return {}
    with closed_after(_connect(package)) as conn:
        rows = conn.execute(
            f"SELECT id, user_message FROM round WHERE thread_id=? AND id IN ({','.join('?' for _ in round_ids)})",
            (thread_id, *round_ids),
        ).fetchall()
    return {str(row["id"]): str(row["user_message"]) for row in rows}


def record_auto_step(package: str | Path, *, thread_id: str, after_round_id: str, run_id: str, step: int, goal: str,
                     decisions: Sequence[Mapping[str, Any]], dropped: Sequence[Mapping[str, Any]],
                     next_step: Mapping[str, Any] | None, error: Mapping[str, Any] | None = None) -> None:
    """记下替身这一步（`auto_step`）：成了的 `next_step` 是那一份 `next`、`error` 是 `None`；出错的反过来。"""
    with closed_after(_connect(package)) as conn:
        conn.execute(
            "INSERT INTO auto_step(thread_id,after_round_id,run_id,step,goal,decisions_json,dropped_json,next_json,error_json,created_at) "
            "VALUES(?,?,?,?,?,?,?,?,?,?)",
            (thread_id, after_round_id, run_id, step, goal,
             json.dumps(list(decisions), ensure_ascii=False), json.dumps(list(dropped), ensure_ascii=False),
             None if next_step is None else json.dumps(dict(next_step), ensure_ascii=False),
             None if error is None else json.dumps(dict(error), ensure_ascii=False), _now()),
        )
        conn.commit()


def _clean_tool_history(messages: list[Any]) -> list[Any]:
    """Drop tool exchanges that are not complete and adjacent before replay.

    A partially persisted/cancelled stream can leave a ``tool-call`` without its
    matching return. OpenAI-compatible APIs also reject a return that precedes
    its call, a duplicate id, or a system/user part inserted before the returns.
    This last-mile guard keeps only one-to-one exchanges whose tool response is
    in the immediately following request and precedes every non-tool part there.
    """
    from pydantic_ai.messages import ModelRequest, ModelResponse

    response_kinds = {"tool-return", "retry-prompt"}
    calls: dict[str, list[tuple[int, int]]] = {}
    returns: dict[str, list[tuple[int, int]]] = {}
    for message_index, message in enumerate(messages):
        for part_index, part in enumerate(getattr(message, "parts", [])):
            call_id = getattr(part, "tool_call_id", None)
            if not isinstance(call_id, str):
                continue
            part_kind = getattr(part, "part_kind", None)
            if part_kind == "tool-call":
                calls.setdefault(call_id, []).append((message_index, part_index))
            elif part_kind in response_kinds:
                returns.setdefault(call_id, []).append((message_index, part_index))

    complete: set[str] = set()
    for call_id, call_positions in calls.items():
        return_positions = returns.get(call_id, [])
        if len(call_positions) != 1 or len(return_positions) != 1:
            continue
        call_message_index, _ = call_positions[0]
        return_message_index, return_part_index = return_positions[0]
        if return_message_index != call_message_index + 1:
            continue
        return_message = messages[return_message_index]
        if not isinstance(return_message, ModelRequest):
            continue
        preceding_parts = return_message.parts[:return_part_index]
        if any(getattr(part, "part_kind", None) not in response_kinds for part in preceding_parts):
            continue
        complete.add(call_id)

    cleaned: list[Any] = []
    guarded_kinds = {"tool-call", *response_kinds}
    for message in messages:
        original_parts = getattr(message, "parts", [])
        parts = [
            part for part in original_parts
            if not (
                getattr(part, "part_kind", None) in guarded_kinds
                and isinstance(getattr(part, "tool_call_id", None), str)
                and part.tool_call_id not in complete
            )
        ]
        if isinstance(message, (ModelRequest, ModelResponse)) and not parts:
            continue
        cleaned.append(replace(message, parts=parts) if len(parts) != len(original_parts) else message)
    return cleaned


def _restore_user_prompt(messages: list[Any], user_message: str, opening: str | None = None) -> list[Any]:
    """Put the persisted author turn back before its model response.

    AG-UI's ``result.new_messages()`` starts at the first model response, while
    the author message is stored in ``round.user_message``.  If replay starts
    with that response, AG-UI's server-owned ``ReinjectSystemPrompt`` prepends
    the system prompt to the following tool-return request, placing a ``system``
    message between an assistant tool call and its required ``tool`` messages.

    ``opening``：这条对话的开场盘点（只给第一轮）。它当时就在作者那句话前面、同一条请求里发出去的，这里放回同一个位置，好让以后
    每一轮发出去的开头和第一轮那一截逐字一样（`agent.dispatch` 那一段）。
    """
    from pydantic_ai.messages import ModelRequest, UserPromptPart

    first = messages[0] if messages else None
    if isinstance(first, ModelRequest) and any(
        isinstance(part, UserPromptPart) for part in first.parts
    ):
        if opening is None:
            return messages
        at, author = next((index, part) for index, part in enumerate(first.parts) if isinstance(part, UserPromptPart))
        lead = UserPromptPart(opening, timestamp=author.timestamp)
        return [replace(first, parts=[*first.parts[:at], lead, *first.parts[at:]]), *messages[1:]]
    timestamp = getattr(first, "timestamp", None)
    part = (
        UserPromptPart(user_message, timestamp=timestamp)
        if isinstance(timestamp, datetime)
        else UserPromptPart(user_message)
    )
    lead_parts = [] if opening is None else [
        UserPromptPart(opening, timestamp=timestamp) if isinstance(timestamp, datetime) else UserPromptPart(opening)
    ]
    request = ModelRequest(
        parts=[*lead_parts, part],
        timestamp=timestamp if isinstance(timestamp, datetime) else None,
        run_id=getattr(first, "run_id", None),
        conversation_id=getattr(first, "conversation_id", None),
    )
    return [request, *messages]


# 三个模式（作者 10-26，调研报告第十一节；单子 order-be-ai-modes）。书里存的那三档；一轮记的多一档 auto（全自动模式跑的那几轮）。
MODES = ("readonly", "review", "continuous")
EDIT_MODES = ("review", "continuous")
ROUND_MODES = (*MODES, "auto")
DEFAULT_EDIT_MODE = "review"


def _mode_view(row: sqlite3.Row | None, lock: sqlite3.Row | None) -> dict[str, Any]:
    """`{mode, editMode, updatedAt}`。

    - 还没换过档（没有 `ai_mode` 那一行）：照 `global_lock` 升上来——开着的是只读锁定，别的是允许修改·复核（作者 10-26「现在开着只读锁定的书是
      「只读锁定」，其余是「允许修改 · 正文需复核」」）；
    - 旧版本程序只认 `global_lock`：它在这一行之后又开 / 关过（`global_lock.updated_at` 比这一行新），照它——开着是只读锁定；关着的话，原来是
      只读锁定的回到上一次选的「允许修改」子选项，原来是允许修改的不动。新程序两格同一刻一起写，时间一样，照这一行。"""
    edit = str(row["edit_mode"]) if row is not None else DEFAULT_EDIT_MODE
    if row is None:
        on = lock is not None and bool(lock["enabled"])
        return {"mode": "readonly" if on else DEFAULT_EDIT_MODE, "editMode": edit, "updatedAt": None if lock is None else lock["updated_at"]}
    mode, at = str(row["mode"]), str(row["updated_at"])
    if lock is not None and str(lock["updated_at"]) > at:
        mode = "readonly" if lock["enabled"] else (edit if mode == "readonly" else mode)
        at = str(lock["updated_at"])
    return {"mode": mode, "editMode": edit, "updatedAt": at}


def _read_mode_rows(conn: sqlite3.Connection) -> dict[str, Any]:
    return _mode_view(conn.execute("SELECT * FROM ai_mode WHERE id = 1").fetchone(),
                      conn.execute("SELECT enabled, updated_at FROM global_lock WHERE id = 1").fetchone())


def read_ai_mode(package: str | Path) -> dict[str, Any]:
    """这本书现在是哪一档（`GET /ai-mode`）：`{mode, editMode, updatedAt}`，见 `_mode_view`。这本书还没有协作库（一轮没聊过、没换过档）就是
    允许修改·复核、`updatedAt` 是 `None`——**读不建库**。"""
    if not (Path(package).expanduser().resolve() / "collab.sqlite3").is_file():
        return {"mode": DEFAULT_EDIT_MODE, "editMode": DEFAULT_EDIT_MODE, "updatedAt": None}
    with closed_after(_connect(package)) as conn:
        return _read_mode_rows(conn)


def set_ai_mode(package: str | Path, mode: str) -> dict[str, Any]:
    """换档（`PUT /ai-mode`）：`mode` 是 `MODES` 里的一个（全自动模式不存，`ValueError`）。是 review / continuous 时 `editMode` 跟着改；
    `global_lock` 跟着写（只读锁定是 1，别的是 0：旧版本程序打开这本书看到的「锁没锁」和这里一致）；档真变了记一行 `mode_change`。
    别的一样不碰（作品库的 `content_lock`、清单、对话、还在等批准的交接单都不动——换到连贯修改，它们也不会自己开写）。交回换完的那一份。"""
    if mode not in MODES:
        raise ValueError(f"mode 只能是 {' / '.join(MODES)}")
    now = _now()
    with closed_after(_connect(package)) as conn:
        conn.execute("BEGIN IMMEDIATE")
        before = _read_mode_rows(conn)
        edit = mode if mode in EDIT_MODES else str(before["editMode"])
        conn.execute(
            "INSERT INTO ai_mode(id, mode, edit_mode, updated_at) VALUES (1, ?, ?, ?) "
            "ON CONFLICT(id) DO UPDATE SET mode = excluded.mode, edit_mode = excluded.edit_mode, updated_at = excluded.updated_at",
            (mode, edit, now),
        )
        conn.execute(
            "INSERT INTO global_lock(id, enabled, updated_at) VALUES (1, ?, ?) "
            "ON CONFLICT(id) DO UPDATE SET enabled = excluded.enabled, updated_at = excluded.updated_at",
            (1 if mode == "readonly" else 0, now),
        )
        if before["mode"] != mode:
            conn.execute("INSERT INTO mode_change(changed_at, from_mode, to_mode) VALUES (?, ?, ?)", (now, before["mode"], mode))
        conn.commit()
        return _read_mode_rows(conn)


def read_global_lock(package: str | Path) -> bool:
    """这本书现在是不是只读锁定（`read_ai_mode` 的 `mode`）。~~`global_lock` 那一行~~：10-27 起三个模式替掉它（单子 order-be-ai-modes），
    这一格照旧跟着写、给旧版本程序看，读以 `ai_mode` 为准（旧版本后来又开关过的照它，见 `_mode_view`）。**读不建库**。"""
    return read_ai_mode(package)["mode"] == "readonly"


# 这本书上次开着哪条对话（`open_thread`，单子 order-be-thread-stay，EXP-BATCH13 单 32）：thread（那一条）/ list（停在对话目录）/ new（一条还没说过话
# 的新对话）。整本书一个、存在协作库：同 `ai_mode`，**不动书的 revision、不打「当天第一次改动前」那一份快照**（`app.history_write_guard` 跳过这条路由）、
# 不进历史。几个标签页各写各的，后写的算。
OPEN_THREAD_KINDS = ("thread", "list", "new")
OPEN_THREAD_LIST: dict[str, Any] = {"kind": "list", "threadId": None}


def _thread_still_there(conn: sqlite3.Connection, package: str | Path, thread_id: str) -> bool:
    """这条对话还在：对话目录里列得出来（`thread` 那一行在、是显示中——单 35 起删了、归档了都算不在，恢复、取消归档不自动钉上），或者它的第一轮
    还在跑（跑完才写 `thread` 那一行，这时候刷新不该被甩回目录）。"""
    return (conn.execute("SELECT 1 FROM thread WHERE id=? AND status='shown'", (thread_id,)).fetchone() is not None
            or bool(running_rounds(package, thread_id)))


def read_open_thread(package: str | Path) -> dict[str, Any]:
    """这本书上次开着哪条对话（`GET /agent/open-thread`）：`{kind, threadId}`，`threadId` 只有 thread 那一种有。
    记着的那一条已经不在了（另一个标签页删了、删掉了最后一轮）→ 停在目录（`OPEN_THREAD_LIST`），不报错；这里只回、不改存着的那一行。
    还没记过、这本书还没有协作库 → 停在目录。**读不建库**（同 `read_ai_mode`）。"""
    if not (Path(package).expanduser().resolve() / "collab.sqlite3").is_file():
        return dict(OPEN_THREAD_LIST)
    with closed_after(_connect(package)) as conn:
        row = conn.execute("SELECT kind, thread_id FROM open_thread WHERE id = 1").fetchone()
        if row is None or row["kind"] not in OPEN_THREAD_KINDS:
            return dict(OPEN_THREAD_LIST)
        if row["kind"] != "thread":
            return {"kind": str(row["kind"]), "threadId": None}
        thread_id = row["thread_id"]
        if not thread_id or not _thread_still_there(conn, package, str(thread_id)):
            return dict(OPEN_THREAD_LIST)
        return {"kind": "thread", "threadId": str(thread_id)}


def set_open_thread(package: str | Path, kind: str, thread_id: str | None) -> dict[str, Any]:
    """记下开着哪条对话（`PUT /agent/open-thread`）：thread 要带 `thread_id`（还没写进库的也收——第一轮跑完才有 `thread` 那一行，前端钉上就写；
    读的时候才看它在不在）；list / new 不带。不合这几种 `ValueError`。交回存下的那一份（同 `read_open_thread` 的形状，不另核在不在）。"""
    if kind not in OPEN_THREAD_KINDS:
        raise ValueError(f"kind 只能是 {' / '.join(OPEN_THREAD_KINDS)}")
    if kind == "thread" and not thread_id:
        raise ValueError("kind 是 thread 时要带 threadId")
    if kind != "thread" and thread_id is not None:
        raise ValueError("kind 是 list / new 时不带 threadId")
    with closed_after(_connect(package)) as conn:
        conn.execute(
            "INSERT INTO open_thread(id, kind, thread_id, updated_at) VALUES (1, ?, ?, ?) "
            "ON CONFLICT(id) DO UPDATE SET kind = excluded.kind, thread_id = excluded.thread_id, updated_at = excluded.updated_at",
            (kind, thread_id, _now()),
        )
        conn.commit()
    return {"kind": kind, "threadId": thread_id}


def set_global_lock(package: str | Path, on: bool) -> None:
    """开 / 关只读锁定：开 = 换到只读锁定；关 = 换到上一次选的「允许修改」子选项。照 `set_ai_mode` 写（`global_lock` 跟着写、换档记一行）。
    ~~`PUT /global-lock` 走的就是它~~：10-27 那两条接口随下拉拿掉（单子 order-fe-ai-modes），留给测试当开关用。"""
    set_ai_mode(package, "readonly" if on else str(read_ai_mode(package)["editMode"]))


_ROUND_MODE: ContextVar[str | None] = ContextVar("round_ai_mode", default=None)


@contextmanager
def round_mode(mode: str | None) -> Iterator[None]:
    """一轮里那几次记提议（工具在线程里跑）照这一轮开跑时定的那一档挡不挡（`readonly_now`）。`agent.dispatch` 包着跑那一轮、读回包那一段。"""
    token = _ROUND_MODE.set(mode)
    try:
        yield
    finally:
        _ROUND_MODE.reset(token)


def readonly_now(package: str | Path) -> bool:
    """记一条提议那一刻挡不挡（`locks.check_proposal`）：一轮里照这一轮开跑时定的那一档（全自动模式那几轮是 auto，书里存的是只读锁定也照常记；
    跑到一半作者换了档，这一轮照旧），一轮以外照书里存的（`read_global_lock`）。"""
    mode = _ROUND_MODE.get()
    return mode == "readonly" if mode is not None else read_global_lock(package)


def mode_changes_between(conn: sqlite3.Connection, start: str, end: str) -> list[dict[str, str]]:
    """这一段时间里换过的档（含两头）：`[{at, from, to}]`，按时间。"""
    rows = conn.execute(
        "SELECT changed_at, from_mode, to_mode FROM mode_change WHERE changed_at >= ? AND changed_at <= ? ORDER BY changed_at, id",
        (start, end),
    ).fetchall()
    return [{"at": row["changed_at"], "from": row["from_mode"], "to": row["to_mode"]} for row in rows]


def thread_opening(package: str | Path, thread_id: str) -> tuple[bool, str | None]:
    """这条对话存下过没有、它的开场盘点是什么（旧对话、没有盘点的是 `None`）。没存下过的那一轮就是它的第一轮。"""
    with closed_after(_connect(package)) as conn:
        row = conn.execute("SELECT opening_text FROM thread WHERE id=?", (thread_id,)).fetchone()
    if row is None:
        return False, None
    return True, row["opening_text"]


def _replay_ledger(conn: sqlite3.Connection, thread_id: str) -> ReplayLedger:
    """瘦身要读的现状（`history_pointers.ReplayLedger`）：这条对话每条提议现在的状态，每次给方向作者点了哪个。只读，表还没有就是空的。"""
    tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    items: dict[str, ItemState] = {}
    if {"change_item", "change_set"} <= tables:
        items = {
            str(row["id"]): ItemState(str(row["status"]), bool(row["edited_by_author"]), row["outcome_note"])
            for row in conn.execute(
                "SELECT i.id, i.status, i.edited_by_author, i.outcome_note FROM change_item i JOIN change_set s ON s.id=i.set_id "
                "WHERE s.thread_id=?", (thread_id,),
            )
        }
    # 点方向那一轮被删了：那一下就当没点过（删了就不给 AI 看，单 35）。同一次给的方向引用过几回（先点了一个，后来又「其他：我自己说」）：
    # 按轮次先后读，点过哪个就是哪个（几回都点了的，认最后点的那个）；「其他」不盖掉点过的。按先后读，同一份库每次读出一样。
    directions: dict[str, str | None] = {}
    for row in conn.execute(
        "SELECT q.target_id, q.choice FROM round_quote q JOIN round r ON r.id=q.round_id "
        "WHERE r.thread_id=? AND r.deleted_at IS NULL AND q.kind='direction' ORDER BY r.created_at, r.rowid", (thread_id,),
    ):
        if row["choice"] is not None:
            directions[str(row["target_id"])] = str(row["choice"])
        else:
            directions.setdefault(str(row["target_id"]), None)
    return ReplayLedger(items=items, directions=directions)


def summary_text(first_round: int, last_round: int, program_block: str, ai_block: str) -> str:
    """压缩摘要重发时的那一段（单 33 第二步 ⑤）：开头一行 `SUMMARY_LEAD`，写明前面第几到第几轮压了、细节用 `read_earlier_rounds` 读；程序写的那块，
    再是 AI 归纳的那块。只看存下的这几样，同一份摘要每次拼出来一样。"""
    return (f"{SUMMARY_LEAD}\n前面第 {first_round}–{last_round} 轮已压缩，下面是那几轮的摘要；细节用 read_earlier_rounds 按轮号读原话"
            f"（作者的话、AI 的话、调了什么工具）。\n\n{program_block}\n\n"
            f"【归纳（这条对话的模型写的；拿不准的写了「不确定」，对书的判断只记第几轮谈过、不当事实）】\n{ai_block}")


def active_summary(conn: sqlite3.Connection, thread_id: str) -> sqlite3.Row | None:
    """这条对话正在用的那份摘要（`thread_summary` 里 status = active 的那一行）；没有是 `None`。"""
    return cast(sqlite3.Row | None, conn.execute(
        "SELECT * FROM thread_summary WHERE thread_id=? AND status='active' ORDER BY created_at DESC, rowid DESC LIMIT 1", (thread_id,),
    ).fetchone())


def load_history_rounds(package: str | Path, thread_id: str, *, with_summary: bool = True) -> list[list[Any]]:
    """发给模型的历史，按轮分开（显示中的轮次，按先后）：每一轮是重发的那一份（指针 + 瘦身，`history_pointers.replay_round`），第一轮前面
    带着开场盘点。`load_history` 是它摊平；量每一轮多大（`context_length`）用分开的这一份。

    压过的（单 33 第二步 ⑤，这条对话有一份 active 的摘要）：压进去的那几轮不发，留下的第一轮作者那句话前面是开场盘点 + 摘要（`summary_text`），
    之后照常。`with_summary=False` 是不管摘要、整段（切哪、撤回压缩以后都是这一份）。摘要管的那几轮和现在显示中的对不上（作废的钩子没来得及
    划掉）就当没压过。"""
    return _history_rounds(package, thread_id, with_summary=with_summary).rounds


class HistoryLayout(NamedTuple):
    """重发的历史按轮分开（`rounds`），每一段是哪一轮（`round_ids`，同 `rounds` 一一对应），用的是哪一份压缩摘要（`summary_id`，没压过是 None）。
    `agent.dispatch` 拿它发、调试页记下第一次请求时按它分轮（`request_record`）。"""

    rounds: list[list[Any]]
    round_ids: list[str]
    summary_id: str | None

    @property
    def messages(self) -> list[Any]:
        return [message for one in self.rounds for message in one]


def load_history_layout(package: str | Path, thread_id: str) -> HistoryLayout:
    """同 `load_history`，多交回每一段是哪一轮、用的哪一份摘要（调试页，单子 order-debug-mode 第 3 节）。"""
    return _history_rounds(package, thread_id, with_summary=True)


def _history_rounds(package: str | Path, thread_id: str, *, with_summary: bool) -> HistoryLayout:
    from pydantic_ai.messages import ModelMessagesTypeAdapter
    with closed_after(_connect(package)) as conn:
        # 已删除的轮次不发给模型（单 35「删了就不给 AI 看」，哪怕这条对话后来接着说）：撤回删除以后才回来。开场盘点照旧放回剩下的第一轮。
        rows = conn.execute(
            "SELECT id, user_message, messages_json FROM round WHERE thread_id=? AND deleted_at IS NULL ORDER BY created_at, rowid",
            (thread_id,),
        ).fetchall()
        thread = conn.execute("SELECT opening_text FROM thread WHERE id=?", (thread_id,)).fetchone()
        ledger = _replay_ledger(conn, thread_id)
        summary = active_summary(conn, thread_id) if with_summary else None
    opening = None if thread is None else thread["opening_text"]
    covered: list[str] = json.loads(summary["covered_json"]) if summary is not None else []
    ids = [str(row["id"]) for row in rows]
    if summary is not None and (len(covered) >= len(ids) or ids[:len(covered)] != covered):
        summary, covered = None, []
    skip = len(covered)
    rounds: list[list[Any]] = []
    sent_ids: list[str] = []
    try:
        cleaned = [(index, row, _clean_tool_history(list(ModelMessagesTypeAdapter.validate_json(row["messages_json"]))))
                   for index, row in enumerate(rows) if index >= skip]
        # 读过的技能留哪几份全文（AITRUST 第 1 条，`history_pointers.skill_reads_to_keep`）：要看完发出去的每一轮才定得下来。
        keep_skills = skill_reads_to_keep([messages for _, _, messages in cleaned])
        for index, row, round_messages in cleaned:
            # 旧轮次的长读取结果换成指针（第 3 步）、处理完的提议 / 没成的几次 / 没选的方向瘦身（单 33 第一步）：都在 `history_pointers.py`，
            # 只改重发的这一份，存下的 `messages_json` 不动；`age` 0 是最近那一轮（压过的照样按全部显示中的轮次数）。
            round_messages = replay_round(round_messages, age=len(rows) - 1 - index, ledger=ledger, keep_ids=keep_skills)
            lead: str | None = None
            if index == skip:
                # 开场盘点只放回发出去的第一轮：它当时就只在第一轮作者那句话前面。压过的，摘要接在它后面、同一段（中转把挨着的两条 user 拼起来）。
                pieces = [one for one in (opening, None if summary is None else summary_text(
                    int(summary["first_round"]), int(summary["last_round"]), str(summary["program_block"]), str(summary["ai_block"])))
                    if one]
                lead = "\n\n".join(pieces) or None
            rounds.append(_restore_user_prompt(round_messages, str(row["user_message"]), lead))
            sent_ids.append(str(row["id"]))
    except ValueError as exc:
        raise InvalidCollaborationHistoryError(
            "协作历史无法读取；请保留作品包并联系支持人员"
        ) from exc
    return HistoryLayout(rounds, sent_ids, None if summary is None else str(summary["id"]))


def load_history(package: str | Path, thread_id: str) -> list[Any]:
    return [message for one in load_history_rounds(package, thread_id) for message in one]


def save_round(
    package: str | Path, *, thread_id: str, round_id: str, focus: dict[str, Any],
    user_message: str, context_text: str, messages: list[Any], tool_calls: list[dict[str, Any]],
    opening_text: str | None = None, forced_skills: Sequence[Mapping[str, str]] = (),
    quote: Mapping[str, str | None] | None = None,
    mentions: Sequence[Mapping[str, Any]] = (),
    model_record: Mapping[str, Any] | None = None,
    ended: str | None = None,
    usage_record: Mapping[str, Any] | None = None,
    auto: Mapping[str, Any] | None = None,
    writer_record: Mapping[str, Any] | None = None,
    mode: str | None = None,
    first_request: Mapping[str, Any] | None = None,
    request_record: Mapping[str, Any] | None = None,
) -> None:
    """存一轮。`opening_text` 是这条对话的开场盘点：**只在建这条对话那一次写进去**，这条对话已经在了就不动它（`ON CONFLICT` 那一支只
    改 `updated_at`）——第一轮那一份就是它一直带着的那一份。

    `quote`：这一轮引用的上文那一块（`round_quote`，`{kind, targetId, label, choice}`），已经由 `agent.dispatch` 核过指向的东西在这条对话里；
    `None` = 不引用。

    `mentions`：作者那句话里 @ 点名的几样（`round_mention`，`[{kind, targetId, label, start, end}]`，按先后），已经由 `agent._round_mentions`
    核过（书里有、下标那一截正好是「@」+ 名字、不重叠）；空 = 没点名。

    `model_record`：这一轮真用的模型（`round_model`，`{source, profileId, profileName, model, reasoningEffort, sentEfforts, responded}`，
    `agent.dispatch` 交来的）；`None` = 不记（老调用方、夹具）。

    `ended`：这一轮没有好好说完，`stopped`（作者停掉）或 `failed`（半路出错）；`None` = 跑完了（`round_end`）。

    `usage_record`：这一轮用了多少（`round_usage`，`{runId, requests, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens,
    elapsedMs, firstTokenMs}`，`agent.round_usage` 算好交来的；token 那四格 `None` = 不知道；`runId` 是请求里前端带的那一个）；`None` = 不记
    （老调用方、夹具）。

    `auto`：这一轮是自动模式替作者发的（`round_auto`，`{runId, step}`，`agent.dispatch` 核过形状交来的）；`None` = 作者自己发的。

    `writer_record`：这一轮交接写正文用了多少（`round_writer`，`writer.WriterTally.record()` 那个形状）；`None` = 没交接过。

    `mode`：这一轮开跑时是哪一档（`round_mode`，`ROUND_MODES` 里的一个，`agent.dispatch` 定的）；`None` = 不记（老调用方、夹具）。

    `first_request`：这一轮第一次请求有多大（`round_first_request`，`{estimatedTokens, historyTokens, fixedTokens, inputTokens, outputTokens}`，
    `agent.dispatch` 交来的）；`None` = 不记（老调用方、夹具、一次请求都没发出去）。

    `request_record`：这一轮第一次请求真发出去的那一份（调试页，`request_record.sent_request` 那个形状，密钥已经换掉）；进 `request_fixed` /
    `request_message` / `round_request`（`_save_request_record`）。`None` = 不记（老调用方、夹具）。"""
    from pydantic_ai.messages import ModelMessagesTypeAdapter
    message_json = ModelMessagesTypeAdapter.dump_json(messages, ensure_ascii=False).decode()
    now = _now()
    with closed_after(_connect(package)) as conn:
        focus_json = json.dumps(focus, ensure_ascii=False, sort_keys=True)
        conn.execute(
            "INSERT INTO thread(id,focus_json,created_at,updated_at,opening_text) VALUES(?,?,?,?,?) "
            "ON CONFLICT(id) DO UPDATE SET updated_at=excluded.updated_at",
            (thread_id, focus_json, now, now, opening_text),
        )
        conn.execute(
            "INSERT INTO round(id,thread_id,created_at,user_message,messages_json,focus_json) VALUES(?,?,?,?,?,?)",
            (round_id, thread_id, now, user_message, message_json,
             json.dumps(focus, ensure_ascii=False)),
        )
        conn.execute("INSERT INTO context_snapshot(round_id,context_text) VALUES(?,?)", (round_id, context_text))
        conn.executemany(
            "INSERT INTO tool_call(round_id,tool_name,arguments_json,result_json) VALUES(?,?,?,?)",
            [(round_id, item["name"], json.dumps(item["arguments"], ensure_ascii=False),
              json.dumps(item["result"], ensure_ascii=False)) for item in tool_calls],
        )
        conn.executemany(
            "INSERT INTO round_forced_skill(round_id,skill_id,name) VALUES(?,?,?)",
            [(round_id, skill["id"], skill["name"]) for skill in forced_skills],
        )
        if quote is not None:
            conn.execute(
                "INSERT INTO round_quote(round_id,kind,target_id,label,choice) VALUES(?,?,?,?,?)",
                (round_id, quote["kind"], quote["targetId"], quote["label"], quote.get("choice")),
            )
        conn.executemany(
            'INSERT INTO round_mention(round_id,seq,kind,target_id,label,start,"end") VALUES(?,?,?,?,?,?,?)',
            [(round_id, seq, one["kind"], one["targetId"], one["label"], one["start"], one["end"])
             for seq, one in enumerate(mentions)],
        )
        if model_record is not None:
            conn.execute(
                "INSERT INTO round_model(round_id,source,profile_id,profile_name,model,reasoning_effort,sent_efforts_json,responded_json) "
                "VALUES(?,?,?,?,?,?,?,?)",
                (round_id, model_record["source"], model_record.get("profileId"), model_record.get("profileName"),
                 model_record.get("model"), model_record.get("reasoningEffort"),
                 json.dumps(list(model_record.get("sentEfforts", [])), ensure_ascii=False),
                 json.dumps(list(model_record.get("responded", [])), ensure_ascii=False)),
            )
        if ended is not None:
            conn.execute("INSERT INTO round_end(round_id,ended) VALUES(?,?)", (round_id, ended))
        if usage_record is not None:
            conn.execute(
                "INSERT INTO round_usage(round_id,run_id,requests,input_tokens,output_tokens,cache_read_tokens,cache_write_tokens,"
                "elapsed_ms,first_token_ms) VALUES(?,?,?,?,?,?,?,?,?)",
                (round_id, usage_record.get("runId"), usage_record["requests"], usage_record.get("inputTokens"),
                 usage_record.get("outputTokens"),
                 usage_record.get("cacheReadTokens"), usage_record.get("cacheWriteTokens"),
                 usage_record["elapsedMs"], usage_record.get("firstTokenMs")),
            )
        if auto is not None:
            conn.execute("INSERT INTO round_auto(round_id,run_id,step) VALUES(?,?,?)", (round_id, auto["runId"], auto["step"]))
        if writer_record is not None:
            conn.execute(
                "INSERT INTO round_writer(round_id,profile_name,model,reasoning_effort,uses_chat_model,calls,input_tokens,output_tokens,"
                "cache_read_tokens,cache_write_tokens,elapsed_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?)",
                (round_id, writer_record.get("profileName"), writer_record.get("model"), writer_record.get("reasoningEffort"),
                 1 if writer_record.get("usesChatModel") else 0, writer_record["calls"], writer_record.get("inputTokens"),
                 writer_record.get("outputTokens"), writer_record.get("cacheReadTokens"), writer_record.get("cacheWriteTokens"),
                 writer_record["elapsedMs"]),
            )
        if mode is not None:
            conn.execute("INSERT INTO round_mode(round_id, mode) VALUES(?, ?)", (round_id, mode))
        if first_request is not None:
            conn.execute(
                "INSERT INTO round_first_request(round_id,estimated_tokens,history_tokens,fixed_tokens,input_tokens,output_tokens) "
                "VALUES(?,?,?,?,?,?)",
                (round_id, int(first_request["estimatedTokens"]), int(first_request["historyTokens"]), int(first_request["fixedTokens"]),
                 first_request.get("inputTokens"), first_request.get("outputTokens")),
            )
        if request_record is not None:
            _save_request_record(conn, round_id, request_record, now)
        conn.commit()


def _canonical(value: Any) -> str:
    """按内容去重用的那一份字（键排好、不转义中文、不留空格）：同样的内容每次拼出来一样。"""
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def content_hash(value: Any) -> str:
    """`request_fixed` / `request_message` 的键：内容（`_canonical`）的 sha256。"""
    import hashlib

    return hashlib.sha256(_canonical(value).encode("utf-8")).hexdigest()


def _save_request_record(conn: sqlite3.Connection, round_id: str, record: Mapping[str, Any], now: str) -> None:
    """这一轮第一次请求真发出去的那一份（调试页，单子 order-debug-mode 第 3 节）：固定的那一截、每一条消息按内容只存一份（已有的不重写），
    这一轮记引用。`sent`（`request_record.NOT_SENT` / `RECORDED` / `UNRECORDED`）：一次请求都没发出去、发了没记下的，只记一行 `sent`。"""
    sent = int(record.get("sent") or 0)
    if sent != 1:
        conn.execute(
            "INSERT OR REPLACE INTO round_request(round_id,sent,fixed_hash,round_instructions_json,round_parts_json,history_json,request_json,"
            "summary_id,recorded_at) VALUES(?,?,NULL,'[]','[]','[]','[]',NULL,?)", (round_id, 0 if sent == 0 else 2, now),
        )
        return
    fixed = {"systemPrompts": list(record["systemPrompts"]), "instructions": list(record["instructions"]), "tools": list(record["tools"])}
    fixed_hash = content_hash(fixed)
    conn.execute(
        "INSERT OR IGNORE INTO request_fixed(hash,system_prompt_json,instructions_json,tools_json,created_at) VALUES(?,?,?,?,?)",
        (fixed_hash, _canonical(fixed["systemPrompts"]), _canonical(fixed["instructions"]), _canonical(fixed["tools"]), now),
    )

    def stored(messages: Sequence[Any]) -> list[str]:
        hashes = []
        for message in messages:
            digest = content_hash(message)
            conn.execute("INSERT OR IGNORE INTO request_message(hash,message_json) VALUES(?,?)", (digest, _canonical(message)))
            hashes.append(digest)
        return hashes

    history = [{"roundId": one.get("roundId"), "messages": stored(one.get("messages", []))} for one in record.get("history", [])]
    conn.execute(
        "INSERT OR REPLACE INTO round_request(round_id,sent,fixed_hash,round_instructions_json,round_parts_json,history_json,request_json,"
        "summary_id,recorded_at) VALUES(?,1,?,?,?,?,?,?,?)",
        (round_id, fixed_hash, _canonical(list(record.get("roundInstructions", []))), _canonical(list(record.get("roundParts", []))),
         _canonical(history), _canonical(stored(record.get("request", []))), record.get("summaryId"), now),
    )


def first_request_size(package: str | Path, thread_id: str) -> dict[str, Any] | None:
    """这条对话**最近那一轮**（显示中的）第一次请求有多大（`round_first_request`）：`{roundId, estimatedTokens, historyTokens, fixedTokens,
    inputTokens, outputTokens}`，服务商没报的那两格是 `None`。最近那一轮没记（这一张表出现之前的旧轮、夹具存的轮）是 `None`。"""
    if not (Path(package).expanduser().resolve() / "collab.sqlite3").is_file():
        return None
    with closed_after(_connect(package)) as conn:
        latest = conn.execute(
            "SELECT id FROM round WHERE thread_id=? AND deleted_at IS NULL ORDER BY created_at DESC, rowid DESC LIMIT 1", (thread_id,),
        ).fetchone()
        if latest is None:
            return None
        row = conn.execute(
            "SELECT estimated_tokens, history_tokens, fixed_tokens, input_tokens, output_tokens FROM round_first_request WHERE round_id=?",
            (latest["id"],),
        ).fetchone()
    if row is None:
        return None
    return {"roundId": str(latest["id"]), "estimatedTokens": int(row["estimated_tokens"]), "historyTokens": int(row["history_tokens"]),
            "fixedTokens": int(row["fixed_tokens"]), "inputTokens": row["input_tokens"], "outputTokens": row["output_tokens"]}


def thread_status(package: str | Path, thread_id: str) -> str | None:
    """这条对话现在是哪一种（`THREAD_STATUSES`）；没有这条对话（这本书还没聊过）是 `None`。只读。"""
    if not (Path(package).expanduser().resolve() / "collab.sqlite3").is_file():
        return None
    with closed_after(_connect(package)) as conn:
        row = conn.execute("SELECT status FROM thread WHERE id=?", (thread_id,)).fetchone()
    return None if row is None else str(row["status"])


def round_model_of_latest(package: str | Path, thread_id: str) -> tuple[str | None, str | None] | None:
    """这条对话最近那一轮（显示中的）用的是哪个档案、哪个模型（`round_model`）；没记过是 `None`。"""
    if not (Path(package).expanduser().resolve() / "collab.sqlite3").is_file():
        return None
    with closed_after(_connect(package)) as conn:
        row = conn.execute(
            "SELECT m.profile_id, m.model FROM round r JOIN round_model m ON m.round_id=r.id WHERE r.thread_id=? AND r.deleted_at IS NULL "
            "ORDER BY r.created_at DESC, r.rowid DESC LIMIT 1", (thread_id,),
        ).fetchone()
    return None if row is None else (row["profile_id"], row["model"])


def append_round_tool_call(package: str | Path, round_id: str, entry: Mapping[str, Any]) -> None:
    """一轮存下去之后才落定的一次工具调用，补记进这一轮（`agent.AgentDeps.close`）：作者点停止时正在线程里写清单的那一条提议。
    那一轮已经被删了（作者刚停就删）就不记。"""
    with closed_after(_connect(package)) as conn:
        if conn.execute("SELECT 1 FROM round WHERE id=?", (round_id,)).fetchone() is None:
            return
        conn.execute(
            "INSERT INTO tool_call(round_id,tool_name,arguments_json,result_json) VALUES(?,?,?,?)",
            (round_id, entry["name"], json.dumps(entry["arguments"], ensure_ascii=False),
             json.dumps(entry["result"], ensure_ascii=False)),
        )
        conn.commit()


def thread_has_tool_call(package: str | Path, thread_id: str, call_id: str, tool_name: str) -> bool:
    """这条对话存下的某一轮里，有没有一次叫 `tool_name`、`tool_call_id` 是 `call_id` 的工具调用（引用方向块时核指向，作者 10-11）。

    先按那个 id 在 JSON 里的写法筛出可能的几轮（`instr`），再逐条解开认：不是每一次发送都把整条对话解一遍。解不动的那一轮当没有。
    """
    needle = json.dumps(call_id, ensure_ascii=False)[1:-1]
    with closed_after(_connect(package)) as conn:
        rows = conn.execute(
            "SELECT messages_json FROM round WHERE thread_id=? AND instr(messages_json, ?) > 0", (thread_id, needle)
        ).fetchall()
    for row in rows:
        try:
            messages = _decode_messages(row["messages_json"])
        except InvalidCollaborationHistoryError:
            continue
        for message in messages:
            for part in getattr(message, "parts", []):
                if (
                    getattr(part, "part_kind", None) == "tool-call"
                    and getattr(part, "tool_call_id", None) == call_id
                    and getattr(part, "tool_name", None) == tool_name
                ):
                    return True
    return False


# ---------------------------------------------------------------------------
# 删一轮、删整条对话 → 挪进「已删除」；归档、撤回删除（作者 11-10，EXP-BATCH15 单 35「协作对话管理」）
# ---------------------------------------------------------------------------
#
# ~~真删（作者 10-07）：一个事务里删掉那几轮的 `round`、`tool_call`……它们提的 `change_set` / `change_item`，连同采纳记录指着的墓碑、
# `change_item_original`、`adopt_point`~~——AI 提议删了一章、作者采纳了，那一下的撤回在提议卡上（墓碑归卡，`tombstone.adopted_by`）；作者清理
# 对话列表时删掉那一轮，卡和墓碑一起没了，只剩整本还原（R13）。现在：**一样不删**，轮次记 `round.deleted_at`、整条记 `thread.status`；
# 没有「彻底删除」、不过期（作者 11-10 去掉的）。撤回照提议卡现在那条路，墓碑还归那张卡。
#
# 三种状态（`thread.status`）：shown（显示中，协作栏列表里）/ archived（已归档：不在协作栏列表里，内容一样不少，接着说就自动回到显示中）/
# deleted（已删除，整条）。轮次能单删（`round.deleted_at`）。
#
# **删了就不给 AI 看**（单 35「要守住」第一条）：已删除的轮次不进 `load_history`、不进提议结局、交接单那一行；它们（和已删除的整条）提的
# 提议不进页边卡、「待处理 N 条」、历史红点、全书提议清单——判法只此一份（`live_sets`），读提议的那几处都套它。撤回删除以后都回来。
# 已归档的照旧都在（只是不在协作栏列表里）。
#
# 删到一条对话**一个显示中的轮次都不剩**，整条挪进已删除（同从前「整条一起删」，作者 09-17「这一个空对话就不应该出现」）：那一轮本身不单记，
# 撤回整条就连它一起回来。
#
# 单 33（长对话压缩）接这里：删掉 / 撤回删除的那几轮压进过摘要的话，那份摘要要作废——钩子挂在 `_rounds_visibility_changed`（现在什么都不做）。

THREAD_STATUSES = ("shown", "archived", "deleted")


def live_sets(alias: str = "s") -> str:
    """还活着的那几组提议（`change_set {alias}`）：所在那一轮没单删、所在那一条没整条删。已归档的算活着。读提议给协作栏、给 AI 的那几处都套它
    （`change_set` 的列表、待处理、提议结局……），只此一份。"""
    return (f"{alias}.round_id NOT IN (SELECT id FROM round WHERE deleted_at IS NOT NULL) "
            f"AND {alias}.thread_id NOT IN (SELECT id FROM thread WHERE status='deleted')")


def deleted_rounds_of(conn: sqlite3.Connection, thread_id: str) -> set[str]:
    """这条对话里看不见的那几轮：单删的；整条删了的话是全部。"""
    row = conn.execute("SELECT status FROM thread WHERE id=?", (thread_id,)).fetchone()
    if row is not None and row["status"] == "deleted":
        return {str(one[0]) for one in conn.execute("SELECT id FROM round WHERE thread_id=?", (thread_id,))}
    return {str(one[0]) for one in conn.execute("SELECT id FROM round WHERE thread_id=? AND deleted_at IS NOT NULL", (thread_id,))}


class WrongThreadStatus(Exception):
    """要换的状态跟它现在的状态对不上（归档一条不是显示中的、撤回删除一条没删的……）。`str(exc)` 是给作者的那一句。"""


def _rounds_visibility_changed(conn: sqlite3.Connection, thread_id: str, round_ids: Sequence[str]) -> None:
    """这几轮挪进 / 挪出「已删除」（整条删 / 撤回整条时是这条对话的全部）。单 33 第二步接上：压进摘要的那几轮里有一轮变了，或者变的那一轮
    在摘要管的范围里（比最后压进去的那一轮早——撤回删除的、压之前就删了的），那份摘要作废（invalid）：下一轮整段发，过线了照常再压。"""
    row = active_summary(conn, thread_id)
    if row is None:
        return
    covered = [str(one) for one in json.loads(row["covered_json"])]
    changed = {str(one) for one in round_ids}
    hit = bool(changed & set(covered))
    last = conn.execute("SELECT created_at, rowid FROM round WHERE id=?", (covered[-1],)).fetchone() if covered else None
    if not hit and last is not None:
        for round_id in changed:
            one = conn.execute("SELECT created_at, rowid FROM round WHERE id=?", (round_id,)).fetchone()
            if one is not None and (one["created_at"], one["rowid"]) <= (last["created_at"], last["rowid"]):
                hit = True
                break
    if hit:
        conn.execute("UPDATE thread_summary SET status='invalid', status_at=? WHERE id=?", (_now(), row["id"]))


def _live_item_count(conn: sqlite3.Connection, where: str, params: tuple[Any, ...]) -> int:
    tables = {row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    if "change_set" not in tables or "change_item" not in tables:
        return 0
    return int(conn.execute(
        f"SELECT COUNT(*) FROM change_item i JOIN change_set s ON s.id=i.set_id WHERE {where} AND {live_sets('s')}", params,
    ).fetchone()[0])


def _thread_row(conn: sqlite3.Connection, thread_id: str) -> sqlite3.Row:
    row = conn.execute("SELECT id, status FROM thread WHERE id=?", (thread_id,)).fetchone()
    if row is None:
        raise CollaborationNotFound("没有这条对话")
    return row


def _set_status(conn: sqlite3.Connection, thread_id: str, status: str) -> None:
    conn.execute("UPDATE thread SET status=?, status_at=? WHERE id=?", (status, _now(), thread_id))


def delete_round(package: str | Path, thread_id: str, round_id: str) -> dict[str, int]:
    """删一轮（挪进「已删除」）：回 `{deletedRounds, deletedItems}`（挪进去的轮次、提议条数）。这一轮在跑抛 `RoundStillRunning`；不在、已经删了、
    整条已删除的抛 `CollaborationNotFound`。这是这条对话最后一个显示中的轮次的话，整条挪进已删除（见上面那一段）。"""
    if round_id in running_rounds(package, thread_id):
        raise RoundStillRunning("这一轮还在进行，等它结束再删")
    if not (Path(package).expanduser().resolve() / "collab.sqlite3").is_file():
        raise CollaborationNotFound("没有这一轮")
    with closed_after(_connect(package)) as conn:
        conn.execute("BEGIN IMMEDIATE")
        found = conn.execute(
            "SELECT 1 FROM round r JOIN thread t ON t.id=r.thread_id WHERE r.id=? AND r.thread_id=? AND r.deleted_at IS NULL "
            "AND t.status<>'deleted'", (round_id, thread_id),
        ).fetchone()
        if found is None:
            raise CollaborationNotFound("没有这一轮")
        others = conn.execute(
            "SELECT COUNT(*) FROM round WHERE thread_id=? AND id<>? AND deleted_at IS NULL", (thread_id, round_id)
        ).fetchone()[0]
        if others == 0 and not running_rounds(package, thread_id):
            # 最后一个显示中的轮次：整条挪进已删除（连那几组没存下轮次的提议——跑到一半断掉、一条消息都没留下的那种）。
            items = _live_item_count(conn, "s.thread_id=?", (thread_id,))
            _set_status(conn, thread_id, "deleted")
            _rounds_visibility_changed(conn, thread_id, [round_id])
        else:
            items = _live_item_count(conn, "s.thread_id=? AND s.round_id=?", (thread_id, round_id))
            conn.execute("UPDATE round SET deleted_at=? WHERE id=?", (_now(), round_id))
            _rounds_visibility_changed(conn, thread_id, [round_id])
        conn.commit()
    return {"deletedRounds": 1, "deletedItems": items}


def delete_thread(package: str | Path, thread_id: str) -> dict[str, int]:
    """删整条对话（挪进「已删除」）：回 `{deletedRounds, deletedItems}`（挪进去时显示中的轮次、提议条数）。里面有一轮在跑抛 `RoundStillRunning`；
    没有这条对话、已经删了的抛 `CollaborationNotFound`。已归档的也能删。"""
    if running_rounds(package, thread_id):
        raise RoundStillRunning("这条对话还有一轮在进行，等它结束再删")
    if not (Path(package).expanduser().resolve() / "collab.sqlite3").is_file():
        raise CollaborationNotFound("没有这条对话")
    with closed_after(_connect(package)) as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("SELECT status FROM thread WHERE id=?", (thread_id,)).fetchone()
        if row is None or row["status"] == "deleted":
            raise CollaborationNotFound("没有这条对话")
        rounds = [str(one[0]) for one in conn.execute(
            "SELECT id FROM round WHERE thread_id=? AND deleted_at IS NULL", (thread_id,)
        )]
        items = _live_item_count(conn, "s.thread_id=?", (thread_id,))
        _set_status(conn, thread_id, "deleted")
        _rounds_visibility_changed(conn, thread_id, rounds)
        conn.commit()
    return {"deletedRounds": len(rounds), "deletedItems": items}


_STATUS_MOVES = {
    # 动作：（要求现在是哪一种, 换成哪一种, 对不上时那一句）
    "archive": ("shown", "archived", "只有显示中的对话能归档"),
    "unarchive": ("archived", "shown", "这条对话没有归档"),
    "restore": ("deleted", "shown", "这条对话没有删除"),
}


def move_thread(package: str | Path, thread_id: str, action: str) -> dict[str, Any]:
    """归档（archive）/ 取消归档（unarchive）/ 撤回删除（restore）一整条：回换完的那一条（`managed_thread_summary` 的形状）。没有这条对话抛
    `CollaborationNotFound`，状态对不上抛 `WrongThreadStatus`。撤回删除回到显示中（不自动钉成开着的那一条）；单删过的那几轮照旧是已删除。"""
    need, to, refusal = _STATUS_MOVES[action]
    if not (Path(package).expanduser().resolve() / "collab.sqlite3").is_file():
        raise CollaborationNotFound("没有这条对话")
    with closed_after(_connect(package)) as conn:
        conn.execute("BEGIN IMMEDIATE")
        if _thread_row(conn, thread_id)["status"] != need:
            raise WrongThreadStatus(refusal)
        _set_status(conn, thread_id, to)
        if action == "restore":
            _rounds_visibility_changed(conn, thread_id, [str(one[0]) for one in conn.execute(
                "SELECT id FROM round WHERE thread_id=? AND deleted_at IS NULL", (thread_id,)
            )])
        conn.commit()
        return _managed_summary(conn, thread_id)


def restore_round(package: str | Path, thread_id: str, round_id: str) -> dict[str, Any]:
    """撤回删除一轮：回到原来的位置（按 `created_at` 排，本来就在那儿）。这条对话整条删了的话一起回到显示中。回这一条（`managed_thread_summary`
    的形状）。没有这一轮抛 `CollaborationNotFound`；这一轮看得见（没删、整条也没删）抛 `WrongThreadStatus`。"""
    if not (Path(package).expanduser().resolve() / "collab.sqlite3").is_file():
        raise CollaborationNotFound("没有这一轮")
    with closed_after(_connect(package)) as conn:
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute(
            "SELECT r.deleted_at, t.status FROM round r JOIN thread t ON t.id=r.thread_id WHERE r.id=? AND r.thread_id=?",
            (round_id, thread_id),
        ).fetchone()
        if row is None:
            raise CollaborationNotFound("没有这一轮")
        if row["deleted_at"] is None and row["status"] != "deleted":
            raise WrongThreadStatus("这一轮没有删除")
        conn.execute("UPDATE round SET deleted_at=NULL WHERE id=?", (round_id,))
        if row["status"] == "deleted":
            _set_status(conn, thread_id, "shown")
        _rounds_visibility_changed(conn, thread_id, [round_id])
        conn.commit()
        return _managed_summary(conn, thread_id)


_MANAGED_SELECT = """
    SELECT t.id, t.focus_json, t.created_at, t.updated_at, t.status, t.status_at, t.title, t.title_at,
           (SELECT COUNT(*) FROM round r WHERE r.thread_id=t.id AND r.deleted_at IS NULL) AS round_count,
           (SELECT COUNT(*) FROM round r WHERE r.thread_id=t.id AND r.deleted_at IS NOT NULL) AS deleted_round_count,
           (SELECT user_message FROM round r WHERE r.thread_id=t.id ORDER BY r.created_at, r.rowid LIMIT 1) AS first_message,
           (SELECT user_message FROM round r WHERE r.thread_id=t.id AND r.deleted_at IS NULL ORDER BY r.created_at DESC, r.rowid DESC LIMIT 1)
               AS last_message
    FROM thread t
"""


def _managed_view(row: sqlite3.Row) -> dict[str, Any]:
    return {"threadId": row["id"], "status": row["status"], "statusAt": row["status_at"], "focus": json.loads(row["focus_json"]),
            "createdAt": row["created_at"], "updatedAt": row["updated_at"],
            "roundCount": row["round_count"], "deletedRoundCount": row["deleted_round_count"],
            "firstMessage": row["first_message"][:200] if row["first_message"] is not None else None,
            # 最新一轮没单删的作者原话（单 37，作者 11-11：列表里那一行的小字）：同 firstMessage 截 200 字；一轮都没有是 None。
            "lastMessage": row["last_message"][:200] if row["last_message"] is not None else None,
            # AI 起的标题（作者 11-18，单子 order-ai-thread-title）：同协作主页那一份（`list_thread_summaries`），没有是 None。
            "title": row["title"], "titleAt": row["title_at"]}


def _managed_summary(conn: sqlite3.Connection, thread_id: str) -> dict[str, Any]:
    return _managed_view(conn.execute(_MANAGED_SELECT + " WHERE t.id=?", (thread_id,)).fetchone())


def list_managed_threads(package: str | Path, status: str | None = None, query: str | None = None) -> list[dict[str, Any]]:
    """「协作对话管理」里的全部对话（显示中、已归档、已删除），最近说过的在前。`status` 只看那一种；`query` 按第一句搜（这条对话最早那一轮作者的话，
    含已删除的那一轮——作者记得的就是它怎么开头的；不分大小写），也按 AI 起的标题搜（作者 11-18）。`roundCount` 是显示中的轮次，`deletedRoundCount` 是单删的轮次（整条删了的那一条，
    它的轮次算在 `roundCount` 里、看 `status`）。这本书还没有协作库就是空的，**读不建库**。"""
    if not (Path(package).expanduser().resolve() / "collab.sqlite3").is_file():
        return []
    clauses, params = [], []
    if status is not None:
        clauses.append("t.status=?")
        params.append(status)
    with closed_after(_connect(package)) as conn:
        rows = conn.execute(
            _MANAGED_SELECT + (f" WHERE {' AND '.join(clauses)}" if clauses else "") + " ORDER BY t.updated_at DESC, t.rowid DESC",
            params,
        ).fetchall()
    views = [_managed_view(row) for row in rows]
    if query:
        wanted = query.casefold()
        # 标题也搜（作者 11-18：同一条对话在哪里都叫这个名字，作者记得的可能就是它）。
        views = [view for view in views
                 if wanted in (view["firstMessage"] or "").casefold() or wanted in (view["title"] or "").casefold()]
    return views


def begin_round_on_thread(package: str | Path, thread_id: str) -> str | None:
    """一轮开跑前（`agent._dispatch`）：这条对话已删除回 `"deleted"`（调用方拒绝、不开跑）；已归档的这就回到显示中（单 35「接着说就自动取消归档」）；
    别的（显示中、还没有这一条）什么都不做、回 `None`。"""
    if not (Path(package).expanduser().resolve() / "collab.sqlite3").is_file():
        return None
    with closed_after(_connect(package)) as conn:
        row = conn.execute("SELECT status FROM thread WHERE id=?", (thread_id,)).fetchone()
        if row is None:
            return None
        if row["status"] == "deleted":
            return "deleted"
        if row["status"] == "archived":
            _set_status(conn, thread_id, "shown")
            conn.commit()
        return None
