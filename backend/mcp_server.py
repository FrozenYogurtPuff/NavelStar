"""把 AI 那一侧的工具开成 MCP，让 Claude Code / Codex / Gemini CLI 这类 AI 工具直接调（作者 11-25；设计 docs/ai-decide/design-mcp.md，第一步 1a-1）。

作者 11-25 追加的头一条原则：「尽可能保证在MCP模式下，我们目前的流程仍然受控，这些原有的提示词或者流程仍然能被harness所明确并遵从，不要让它们看不懂
随便乱搞。」所以这一层**只调网页那一路同一批工具函数**（`agent._register_tools` 登记的那一份、同一个 `FunctionSchema` 校验参数），自己只做三件事：

1. **把外面的调用接成「这一轮」**（设计第三节）：外面没有「作者发了一句」这个事件，由外面的模型调 `start_turn` 把原话交上来，后台开一轮、交回这一轮的
   开场；其余每个工具多一格必填的 `turn`（调函数之前拿掉）。按轮的状态（`seen`、读的额度、守则附过没有）挂在这一轮的 `AgentDeps` 上，同网页那一路
   「只记这一轮、不跨轮存」。新一代协议（2026-07-28）没有会话，**不拿 MCP 会话认对话**。
2. **照模式放行**（原则 P1）：每一次调用现读书里存的那一档（只读锁定时只放读的）；记提议的、`decide_proposals` 每轮一把锁按到达先后跑（网页
   那一路靠 pydantic-ai 的 `sequential=True`）；`decide_proposals` 要 `author_words` 核在这一轮原话里、全部 69 类采纳均先在外面工具里弹框请作者确认
   （作者 11-26 定 B，第六节；第 6 批收官 order-adopt-b6 后已无 `needs_web` 分流）。
3. **每一次调用当场记进协作库**（`mcp_record`，原则 P4）：参数、回包、被拒的那一句都在。

挂法（第一节）：streamable HTTP，精确路由 `/mcp`（不用 `Mount`，免得 `/mcp` 和 `/mcp/` 来回重定向），前面一层查连接钥匙（`settings.mcp_key`，
作者 11-26 定要钥匙）；会话管理器在 `app.reopen_last_package` 那个 lifespan 里起停。来源检查有两道：我们的 `LoopbackOnly` 和 SDK 自己的 Host / Origin
检查。
"""
from __future__ import annotations

import asyncio
import contextlib
import copy
import hashlib
import json
import logging
import re
import secrets
import sqlite3
import threading
import time
import uuid
from collections.abc import AsyncIterator, Mapping
from dataclasses import dataclass, field
from types import SimpleNamespace
from typing import Any
from urllib.parse import quote

from . import mcp_record, mcp_text
from . import settings as settings_module

IDLE_SECONDS = 30 * 60
"""这一轮多久没有调用就算收尾（设计第三节 3.2）。"""

CLOSED_TOOLS = frozenset({"offer_directions"})
"""登记了、不开的：`offer_directions` 在网页上画方向钮，外面没有钮（第二节）。~~`draft_handoff`~~ 1a-2 开出去了（交接单那一路，第五节）。"""

WRITING_SECONDS = 30 * 60
"""交接单批准以后外面的工具多久没交回正文，就放手回到待批准（设计第五节 5.2）。"""

_LOG = logging.getLogger(__name__)

CLIENT_LABELS: dict[str, str] = {
    "codex-mcp-client": "Codex",
    "gemini-cli-mcp-client": "Gemini CLI",
    "claude-code": "Claude Code",
    "antigravity-client": "Antigravity",
}
"""客户端自报的名字 → 协作栏里给作者看的名字（只拿来显示，绝不用于安全分支判断）。"""

CONFIRM_KEY = "navelstar-confirm-adopt"
CONFIRM_SCHEMA: dict[str, Any] = {
    "type": "object",
    "properties": {mcp_text.CONFIRM_FIELD: {"type": "boolean", "title": "同意采纳", "description": "勾上表示同意采纳上面这几条"}},
    "required": [mcp_text.CONFIRM_FIELD],
}
MODERN_PROTOCOL = "2026-07-28"
"""从这一版起弹框走 `InputRequiredResult`（客户端带着答复重调一次）；更早的那一代是工具执行中途服务端发 `elicitation/create`。"""


# ---------------------------------------------------------------------------
# 轮次
# ---------------------------------------------------------------------------


@dataclass
class Turn:
    """外面那一路的一轮（`start_turn` 开、收尾时删）。`turn_id` 就是这一轮的 round id；`thread_id` 就是对话编号（`conversation`）。"""

    turn_id: str
    thread_id: str
    package: str
    generation: int
    author_message: str
    client_name: str | None
    deps: Any
    lock: asyncio.Lock = field(default_factory=asyncio.Lock)
    calls: list[dict[str, Any]] = field(default_factory=list)
    last_at: float = field(default_factory=time.monotonic)


@dataclass
class Writing:
    """外面那一路批准了、正在写的那一张交接单（后台占着它的「正在写」，`handoff_store.start_writing` 那一下占的）。`taken`：写作要求交出去了没有
    （作者在网页上批准、外面的工具还没来拿的那一张是 `False`）。"""

    package: str
    thread_id: str
    handoff_id: str
    version: int
    via: str  # mcp：外面工具里弹框批准的；web：作者在网页上点了批准
    taken: bool = False
    since: float = field(default_factory=time.monotonic)


class Turns:
    """进程内的轮次表。程序重启就没了：外面下一次调用拿到「先调 start_turn」，`seen` 跟着清空（D-1 要的就是这样）。"""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._turns: dict[str, Turn] = {}

    def add(self, turn: Turn) -> None:
        with self._lock:
            self._turns[turn.turn_id] = turn

    def get(self, turn_id: str) -> Turn | None:
        with self._lock:
            return self._turns.get(turn_id)

    def pop(self, turn_id: str) -> Turn | None:
        with self._lock:
            return self._turns.pop(turn_id, None)

    def of_thread(self, thread_id: str) -> list[Turn]:
        with self._lock:
            return [turn for turn in self._turns.values() if turn.thread_id == thread_id]

    def idle(self, now: float) -> list[Turn]:
        with self._lock:
            return [turn for turn in self._turns.values() if now - turn.last_at > IDLE_SECONDS]


# ---------------------------------------------------------------------------
# 工具目录
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Entry:
    name: str
    schema: Any  # pydantic-ai FunctionSchema（校验 + 调用）
    tool: Any  # mcp_types.Tool（列给外面的那一份）
    read_only: bool
    sequential: bool


def _swap_descriptions(value: Any) -> Any:
    """schema 里每一格字符串，「见系统提示」那几种换成能单独读懂的那一句（`mcp_text.DESCRIPTION_SWAPS`）；`"default": null` 那一格拿掉（只是注解：
    不在 `required` 里就是可以不填，校验照旧是网页那一路同一个 `FunctionSchema`，不填、填 null 都收）。1a-2 起 `draft_handoff` 那 13 个可不填的格
    每格省 17 字节，整份参数结构压回 5000 字节以内（Codex 超了会压缩）。不是 null 的缺省值（`[]` 之类）照留。"""
    if isinstance(value, dict):
        return {key: _swap_descriptions(one) for key, one in value.items() if not (key == "default" and one is None)}
    if isinstance(value, list):
        return [_swap_descriptions(one) for one in value]
    if isinstance(value, str):
        return mcp_text.DESCRIPTION_SWAPS.get(value, value)
    return value


def _with_field(schema: dict[str, Any], name: str, description: str) -> dict[str, Any]:
    """schema 里加一格必填的字符串（`turn`、`author_words`）。"""
    result = copy.deepcopy(schema)
    result.setdefault("properties", {})[name] = {"type": "string", "description": description}
    required = list(result.get("required", []))
    if name not in required:
        required.append(name)
    result["required"] = required
    return result


def _tool_description(name: str, description: str) -> str:
    text = description
    for old, new in mcp_text.TOOL_DESCRIPTION_SWAPS.get(name, ()):
        if text.count(old) != 1:
            raise RuntimeError(f"{name} 的说明对不上了：{old[:30]}…")
        text = text.replace(old, new)
    return text


START_TURN_SCHEMA: dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "author_message": {"type": "string", "description": "作者这一轮说的那句话，原样交上来（不要改写、不要概括）。"},
        "conversation": {"anyOf": [{"type": "string"}, {"type": "null"}], "default": None,
                         "description": "接着哪一条对话：上一次 start_turn 回给你的 conversation，原样填；不填就新开一条（作者说换个话题、新开一个时不填）。"},
        "chapter_id": {"anyOf": [{"type": "string"}, {"type": "null"}], "default": None,
                       "description": "作者这一轮说的是哪一章（章 id，list_chapters 查）；不填是整本书。此刻按这一章的故事时间算。"},
        "time_point_id": {"anyOf": [{"type": "string"}, {"type": "null"}], "default": None,
                          "description": "作者明确指定的此刻（时间点 id，read_timeline 查）；不填按 chapter_id 那一章的故事时间，都不填是初始。"},
    },
    "required": ["author_message"],
}
START_TURN_DESCRIPTION = (
    "作者每说一句话，先调它：把作者这句话原样交上来，开新的一轮。回包里有这一轮的编号 turn（之后每个工具都要带）、对话编号 conversation（下一句接着聊时带回来）、"
    "这一轮的开场（这本书现在是哪一档模式、书名、锁定、写作守则、可用技能、还待处理的提议和上一轮之后的结局）。只读，不改书。"
)
END_TURN_SCHEMA: dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "reply": {
            "type": "string",
            "description": "你给作者看的完整回复，原样传入（保留分段、列表、分析、结论和不确定处，不要概括、缩写或只留摘要）；会原样同步存进网页协作记录。",
        },
    },
    "required": ["reply"],
}
END_TURN_DESCRIPTION = (
    "这一轮做完务必调它收尾：把你给作者看的完整回复原样传进 reply（保留分段、列表、分析与结论，不要概括、缩写或只留摘要），"
    "完整同步存成网页协作记录里这一轮的回复；之后作者再说话就调 start_turn。只读，不改书。"
)


START_WRITING_SCHEMA: dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "handoff_id": {"type": "string", "description": "要照着写的那张交接单（draft_handoff 回给你的、或 start_turn 开场「还在等作者批准的交接单」里写着的 id）。"},
        "version": {"type": "integer", "description": "作者批准的是第几版（draft_handoff 回给你的 version；作者在网页上改过就变了，照开场里那一版）。"},
    },
    "required": ["handoff_id", "version"],
}
START_WRITING_DESCRIPTION = (
    "作者批准了一张交接单以后调它，开始照它写：后台先核（还待批准、版本对得上、不是只读锁定、写的位置还对得上、锁），再请作者批准——作者那边会弹一个框写着这张交接单写什么、"
    "写在哪；作者已经在网页上点了批准就不弹。批准了，回包里的 requirements 就是这一段的写作要求（同程序交给正文模型的那一份：写法要点、守则、写的位置前后的原文、要照应的前文、"
    "出场的人以前怎么说话、交接单、交接笔记、作者原话），照它写，写完用 submit_prose 交回。作者没批准就别写。不改书。"
)
SUBMIT_PROSE_SCHEMA: dict[str, Any] = {
    "type": "object",
    "additionalProperties": False,
    "properties": {
        "handoff_id": {"type": "string", "description": "照着写的那张交接单（start_writing 批准过的那一张）。"},
        "prose": {"type": "string", "description": "写好的正文，只交正文：不加开场白、不带段号标记；段落之间换一行分开。"},
    },
    "required": ["handoff_id", "prose"],
}
SUBMIT_PROSE_DESCRIPTION = (
    "照交接单写好的正文交回：记成一条正文提议（同 propose_text_change，新的一章同 propose_chapter 的 add），作者采纳才改书。不受 propose_text_change 那 800 字的限，"
    "锁、此刻还没登场的人和物、写的位置照旧查；写在哪和书对不上就对着现在的书放，理由末尾说一句。一次批准只收一次。记不进去：交接单回到待批准、正文留着，照回的那句话告诉作者。"
)


def build_catalog() -> dict[str, Entry]:
    """网页那一路登记的工具（`agent._register_tools`）去掉这一步不开的（`CLOSED_TOOLS`），说明换成能单独读懂的、每个加一格 `turn`；再加 `start_turn` /
    `end_turn`。参数结构是 pydantic-ai 生成的那一份原样（MCP 的 inputSchema 就是 JSON Schema）。"""
    from mcp_types import Tool, ToolAnnotations
    from pydantic_ai.toolsets.function import FunctionToolset

    from . import agent as agent_module

    agent_module._get_agent()  # 往模块里放 RunContext（工具签名里的前向引用要它），同产品开跑那一下
    toolset: Any = FunctionToolset()
    agent_module._register_tools(toolset)
    catalog: dict[str, Entry] = {}
    for name, registered in toolset.tools.items():
        if name in CLOSED_TOOLS:
            continue
        definition = registered.tool_def
        read_only = bool((definition.metadata or {}).get(agent_module.GLOBAL_LOCK_OK_KEY))
        schema = _with_field(_swap_descriptions(definition.parameters_json_schema), mcp_text.TURN_FIELD, mcp_text.TURN_DESCRIPTION)
        if name == "decide_proposals":
            schema = _with_field(schema, mcp_text.AUTHOR_WORDS_FIELD, mcp_text.AUTHOR_WORDS_DESCRIPTION)
        annotations = ToolAnnotations(
            read_only_hint=read_only, destructive_hint=name == "decide_proposals", open_world_hint=False,
        )
        tool = Tool(name=name, description=_tool_description(name, str(definition.description or "")), input_schema=schema, annotations=annotations)
        catalog[name] = Entry(name=name, schema=registered.function_schema, tool=tool, read_only=read_only, sequential=bool(definition.sequential))
    plain = ToolAnnotations(read_only_hint=True, destructive_hint=False, open_world_hint=False)
    catalog["start_turn"] = Entry("start_turn", None, Tool(name="start_turn", description=START_TURN_DESCRIPTION, input_schema=START_TURN_SCHEMA,
                                                             annotations=plain), True, False)
    catalog["end_turn"] = Entry("end_turn", None, Tool(name="end_turn", description=END_TURN_DESCRIPTION,
                                                         input_schema=_with_field(END_TURN_SCHEMA, mcp_text.TURN_FIELD, mcp_text.TURN_DESCRIPTION),
                                                         annotations=plain), True, False)
    writes = ToolAnnotations(read_only_hint=False, destructive_hint=False, open_world_hint=False)
    for name, description, schema in (("start_writing", START_WRITING_DESCRIPTION, START_WRITING_SCHEMA),
                                      ("submit_prose", SUBMIT_PROSE_DESCRIPTION, SUBMIT_PROSE_SCHEMA)):
        catalog[name] = Entry(name, None, Tool(name=name, description=description,
                                               input_schema=_with_field(schema, mcp_text.TURN_FIELD, mcp_text.TURN_DESCRIPTION),
                                               annotations=writes), False, True)
    return catalog


# ---------------------------------------------------------------------------
# 回包
# ---------------------------------------------------------------------------


def _text_result(result: Mapping[str, Any]) -> Any:
    from mcp_types import CallToolResult, TextContent

    payload = dict(result)
    return CallToolResult(content=[TextContent(text=json.dumps(payload, ensure_ascii=False, default=str))], structured_content=payload,
                          is_error="error" in payload)


def _refusal(code: str, message: str) -> dict[str, Any]:
    return {"error": code, "message": message}


def _normalized(text: str) -> str:
    return re.sub(r"\s+", "", text)


def client_label(name: str | None) -> str | None:
    if not name:
        return None
    return CLIENT_LABELS.get(name, name)


# ---------------------------------------------------------------------------
# 入口
# ---------------------------------------------------------------------------


class McpHost:
    """一个 app 一个：低层 `Server`、轮次表、工具目录、HTTP 那一层（会话管理器跟着 lifespan 起停）。"""

    def __init__(self, app: Any) -> None:
        from mcp.server import Server

        self.app = app
        self.turns = Turns()
        self.writing: dict[tuple[str, str], Writing] = {}
        self.catalog = build_catalog()
        self.server: Any = Server(
            "navelstar", version="1", instructions=mcp_text.INSTRUCTIONS,
            on_list_tools=self._list_tools, on_call_tool=self._call_tool,
            on_list_prompts=self._list_prompts, on_get_prompt=self._get_prompt,
        )
        self.session_manager: Any = None
        self._handler: Any = None

    # —— HTTP ——

    @contextlib.asynccontextmanager
    async def running(self) -> AsyncIterator[None]:
        """app 的 lifespan 里包着：起一个新的会话管理器（每次起服务一个，`run()` 一个实例只能跑一次）。"""
        from mcp.server.streamable_http_manager import (
            StreamableHTTPASGIApp,
            StreamableHTTPSessionManager,
        )
        from mcp.server.transport_security import TransportSecuritySettings

        security = TransportSecuritySettings(
            enable_dns_rebinding_protection=True,
            allowed_hosts=["127.0.0.1:*", "localhost:*", "[::1]:*"],
            allowed_origins=["http://127.0.0.1:*", "http://localhost:*", "http://[::1]:*"],
        )
        manager = StreamableHTTPSessionManager(app=self.server, security_settings=security)
        self.session_manager = manager
        self._handler = StreamableHTTPASGIApp(manager)
        try:
            async with manager.run():
                yield
        finally:
            self._handler = None
            self.session_manager = None

    async def asgi(self, scope: Any, receive: Any, send: Any) -> None:
        """`/mcp` 那一条路由：先查钥匙（`Authorization: Bearer <钥匙>`，不对 401），再交给 SDK 的 HTTP 那一层。服务没起（lifespan 没跑）回 503。"""
        if scope.get("type") != "http":
            return
        headers = {key.lower(): value for key, value in scope.get("headers", [])}
        given = headers.get(b"authorization", b"").decode("latin-1")
        expected = f"Bearer {await asyncio.to_thread(settings_module.mcp_key)}"
        if not secrets.compare_digest(given.encode(), expected.encode()):
            await _plain(scope, receive, send, 401, {"error": "mcp_key", "detail": "连接钥匙不对：照设置里「在 AI 工具里连接」那一页的钥匙配进 AI 工具（Authorization: Bearer <钥匙>）。"})
            return
        handler = self._handler
        if handler is None:
            await _plain(scope, receive, send, 503, {"error": "mcp_not_running", "detail": "MCP 入口还没起来，稍后再试。"})
            return
        await handler(scope, receive, send)

    # —— MCP 处理 ——

    async def _list_tools(self, ctx: Any, params: Any) -> Any:
        from mcp_types import ListToolsResult

        return ListToolsResult(tools=[entry.tool for entry in self.catalog.values()])

    async def _list_prompts(self, ctx: Any, params: Any) -> Any:
        from mcp_types import ListPromptsResult, Prompt

        return ListPromptsResult(prompts=[Prompt(name=mcp_text.START_PROMPT_NAME, description=mcp_text.START_PROMPT_DESCRIPTION)])

    async def _get_prompt(self, ctx: Any, params: Any) -> Any:
        from mcp_types import GetPromptResult, PromptMessage, TextContent

        if params.name != mcp_text.START_PROMPT_NAME:
            raise ValueError(f"没有这个 prompt：{params.name}")
        return GetPromptResult(description=mcp_text.START_PROMPT_DESCRIPTION,
                               messages=[PromptMessage(role="user", content=TextContent(text=mcp_text.INSTRUCTIONS))])

    def _client(self, ctx: Any) -> tuple[str | None, str | None]:
        params = getattr(getattr(ctx, "session", None), "client_params", None)
        info = getattr(params, "client_info", None)
        if info is None:
            return None, None
        return client_label(getattr(info, "name", None)), getattr(info, "version", None)

    def _open_package(self) -> tuple[str | None, int]:
        state = self.app.state
        package = state.default_package
        return (str(package) if package is not None else None), int(state.package_generation)

    async def _call_tool(self, ctx: Any, params: Any) -> Any:
        name = str(params.name)
        args = dict(params.arguments or {})
        client, version = self._client(ctx)
        await self._close_idle()
        if name == "start_turn":
            return _text_result(await self._start_turn(args, client, version))
        entry = self.catalog.get(name)
        if entry is None:
            return _text_result(_refusal("unknown_tool", f"没有这个工具：{name}"))
        turn_id = args.pop(mcp_text.TURN_FIELD, None)
        turn = self.turns.get(turn_id) if isinstance(turn_id, str) and turn_id else None
        if turn is None:
            why = mcp_text.NO_TURN if not turn_id else mcp_text.TURN_GONE
            package, _ = self._open_package()
            if package is not None:
                await asyncio.to_thread(mcp_record.record_refused, package, tool_name=name, arguments=args, why=why, client_name=client)
                self._publish("refused", tool=name)
            return _text_result(_refusal("no_turn", why))
        turn.last_at = time.monotonic()
        if name == "end_turn":
            return _text_result(await self._end_turn(turn, args))
        call_id = f"mcp-{uuid.uuid4().hex[:12]}"
        if not self._still_open(turn):
            result = _refusal("book_switched", mcp_text.BOOK_SWITCHED)
            await self._record(turn, name, args, result, call_id)
            await self._finish(turn, None)
            return _text_result(result)
        mode = await asyncio.to_thread(_stored_mode, turn.package)
        turn.deps.mode, turn.deps.global_lock = _deps_mode(mode), mode == "readonly"
        if mode == "readonly" and not entry.read_only:
            result = _refusal("readonly", mcp_text.READONLY_REFUSED)
            await self._record(turn, name, args, result, call_id)
            return _text_result(result)
        guard = turn.lock if entry.sequential else contextlib.nullcontext()
        if name in ("start_writing", "submit_prose"):
            async with guard:
                await asyncio.to_thread(turn.deps.refresh_work)  # 写作要求照现在的书拼（同别的工具调之前那一下）
                outcome = await (self._start_writing(ctx, params, turn, args) if name == "start_writing" else self._submit_prose(turn, args))
            if not isinstance(outcome, dict):
                return outcome  # InputRequiredResult：新一代协议，客户端问过作者以后带着答复重调
            await self._record(turn, name, args, outcome, call_id)
            return _text_result(outcome)
        async with guard:
            if name == "decide_proposals":
                gate = await self._confirm_adoption(ctx, params, turn, args)
                if gate is not None:
                    if isinstance(gate, dict):
                        await self._record(turn, name, args, gate, call_id)
                        return _text_result(gate)
                    return gate  # InputRequiredResult：新一代协议，客户端问过作者以后带着答复重调
                args.pop(mcp_text.AUTHOR_WORDS_FIELD, None)
            await asyncio.to_thread(turn.deps.refresh_work)
            result = await self._run(entry, turn, args, call_id)
        await self._record(turn, name, args, result, call_id)
        await self._announce(turn, name, result)
        return _text_result(result)

    async def _announce(self, turn: Turn, name: str, result: Mapping[str, Any]) -> None:
        """记提议、采纳、交接单起草这几样做成了，推一条（设计第四节）：清单变了推 `items`，书被写了另推 `book`（带写完那一刻的 revision），交接单推 `handoffs`。"""
        from .storage import read_revision

        if "error" in result:
            return
        if name.startswith("propose_"):
            self._publish("items", turn=turn)
        elif name == "draft_handoff":
            self._publish("handoffs", turn=turn, handoffId=result.get("handoff_id"), status="pending")
        elif name == "decide_proposals":
            rows = [row for row in result.get("results") or [] if isinstance(row, Mapping)]
            if any(row.get("outcome") == "adopted" for row in rows):
                revision = await asyncio.to_thread(read_revision, turn.package)
                self._publish("book", turn=turn, revision=revision)
            if any(row.get("outcome") in ("adopted", "rejected") for row in rows):
                self._publish("items", turn=turn)

    async def _run(self, entry: Entry, turn: Turn, args: dict[str, Any], call_id: str) -> dict[str, Any]:
        """调网页那一路同一个工具函数：同一个 `FunctionSchema` 校验参数（校验没过回那一句，同 pydantic-ai 交给模型的重试提示那一类）。"""
        from pydantic import ValidationError

        try:
            validated = entry.schema.validator.validate_python(args)
        except ValidationError as exc:
            problems = "；".join(f"{'.'.join(str(part) for part in one['loc'])}：{one['msg']}" for one in exc.errors()[:5])
            return _refusal("invalid_arguments", f"参数不对，一个字没动：{problems}。照工具说明改了再调。")
        result = await entry.schema.call(validated, SimpleNamespace(deps=turn.deps, tool_call_id=call_id))
        return dict(result) if isinstance(result, Mapping) else {"result": result}

    def _publish(self, kind: str, *, generation: int | None = None, turn: Turn | None = None, **fields: Any) -> None:
        """推一条给开着的页面（`events.Broadcaster`，设计第四节）：只带编号。app 上没装广播站（直接建 `McpHost` 的测试）就不推。"""
        events = getattr(self.app.state, "events", None)
        if events is None:
            return
        if turn is not None:
            fields.setdefault("threadId", turn.thread_id)
            generation = turn.generation if generation is None else generation
        events.publish(kind, generation=generation if generation is not None else int(self.app.state.package_generation), **fields)

    def _still_open(self, turn: Turn) -> bool:
        package, generation = self._open_package()
        return package == turn.package and generation == turn.generation

    async def _record(self, turn: Turn, name: str, args: Mapping[str, Any], result: Mapping[str, Any], call_id: str) -> None:
        """一次调用当场记进协作库（`mcp_record.record_call`）：书被切走、挪走，库打不开就算了（下一次调用照「换了书」退回）。"""
        call = {"name": name, "arguments": dict(args), "result": dict(result), "call_id": call_id}
        turn.calls.append(call)
        messages = mcp_record.messages_for(turn.calls, None, client=turn.client_name)
        with contextlib.suppress(sqlite3.Error, OSError):
            await asyncio.to_thread(mcp_record.record_call, turn.package, thread_id=turn.thread_id, round_id=turn.turn_id, call=call, messages=messages)
        self._publish("rounds", turn=turn, roundId=turn.turn_id, state="open" if name == "start_turn" else "call", tool=name,
                      refused=True if "error" in result else None)

    async def _finish(self, turn: Turn, reply: str | None) -> None:
        """一轮收尾：从表里拿掉，最后那一份模型消息写回（没调 `end_turn` 是 `NO_REPLY`）；显式调 `end_turn` 写入回复时同步更新对话 `updated_at`。"""
        if self.turns.pop(turn.turn_id) is None:
            return
        messages = mcp_record.messages_for(turn.calls, reply if reply is not None else mcp_record.NO_REPLY, client=turn.client_name)
        await asyncio.to_thread(
            mcp_record.close_round, turn.package, round_id=turn.turn_id, messages=messages, touch_thread=reply is not None,
        )
        self._publish("rounds", turn=turn, roundId=turn.turn_id, state="closed")

    async def _close_idle(self) -> None:
        now = time.monotonic()
        for turn in self.turns.idle(now):
            await self._finish(turn, None)
        for key, held in list(self.writing.items()):
            if now - held.since > WRITING_SECONDS:
                await self._release_writing(held, mcp_text.WRITING_TIMED_OUT)

    async def _release_writing(self, held: Writing, message: str, prose: str | None = None) -> None:
        """放手：交接单回到待批准（记下那一句，正文有就留着），后台不再占着它。"""
        from . import handoff_store

        self.writing.pop((held.package, held.handoff_id), None)
        await asyncio.to_thread(handoff_store.back_to_pending, held.package, held.handoff_id, message, prose)
        self._publish("handoffs", generation=None, threadId=held.thread_id, handoffId=held.handoff_id, status="pending")

    # —— start_turn / end_turn ——

    async def _start_turn(self, args: dict[str, Any], client: str | None, version: str | None) -> dict[str, Any]:
        from .agent import AgentDeps, book_marks
        from .collab import begin_round_on_thread
        from .storage import load_work, new_ulid
        from .story_position import StoryClock

        author_message = args.get("author_message")
        if not isinstance(author_message, str) or not author_message.strip():
            return _refusal("invalid_arguments", "author_message 要填作者这一轮说的那句话，原样交上来。")
        unknown = sorted(set(args) - {"author_message", "conversation", "chapter_id", "time_point_id"})
        if unknown:
            return _refusal("invalid_arguments", f"start_turn 不认这几格：{'、'.join(unknown)}。")
        package, generation = self._open_package()
        if package is None:
            return _refusal("no_book", "程序里还没开着书：请作者先在网页上打开一本书。")
        work = await asyncio.to_thread(load_work, package)
        chapter_id = args.get("chapter_id") or None
        if chapter_id is not None and not any(str(one.get("id")) == chapter_id for one in work.get("chapters", [])):
            return _refusal("invalid_target", f"没有这一章：{chapter_id}（用 list_chapters 查章 id）。")
        time_point_id = args.get("time_point_id") or None
        if time_point_id is not None and not any(one.get("id") == time_point_id and one.get("kind") == "point" for one in work.get("timeNodes", [])):
            return _refusal("invalid_target", f"没有这个时间点：{time_point_id}（用 read_timeline 查；要的是时间点，不是分组）。")
        conversation = args.get("conversation") or None
        if conversation is not None:
            if await asyncio.to_thread(mcp_record.thread_source, package, conversation) is None:
                return _refusal("invalid_conversation", "这条对话不是外面的工具开的（或者不存在），接不上；不带 conversation 新开一条。")
            if await asyncio.to_thread(begin_round_on_thread, package, conversation) == "deleted":
                return _refusal("thread_deleted", "这条对话作者已经删除了；不带 conversation 新开一条。")
            for previous in self.turns.of_thread(conversation):
                await self._finish(previous, None)
            thread_id = conversation
        else:
            prefix = f"chapter:{quote(chapter_id, safe='')}" if chapter_id is not None else "work"
            thread_id = f"{prefix}~{new_ulid()}"
        focus: dict[str, Any] = {"kind": "chapter", "id": chapter_id} if chapter_id is not None else {"kind": "work"}
        now_time_id = time_point_id or (StoryClock(work).time_of(chapter_id) if chapter_id is not None else None)
        mode = await asyncio.to_thread(_stored_mode, package)
        turn_id = str(uuid.uuid4())
        state = self.app.state
        deps = AgentDeps(
            work=work, now_time_id=now_time_id, focus=focus, package=package, thread_id=thread_id, round_id=turn_id,
            still_open=lambda: bool(state.package_generation == generation),
            global_lock=mode == "readonly", mode=_deps_mode(mode), rule_scopes=(), work_marks=await asyncio.to_thread(book_marks, package),
            user_message=author_message,
        )
        opening_text = None
        if conversation is None:
            from .agent import opening_inventory

            opening_text = opening_inventory(work)
        await asyncio.to_thread(
            mcp_record.open_round, package, thread_id=thread_id, round_id=turn_id, focus=focus, user_message=author_message,
            opening_text=opening_text, mode=mode, client_name=client, client_version=version,
        )
        turn = Turn(turn_id=turn_id, thread_id=thread_id, package=package, generation=generation, author_message=author_message,
                    client_name=client, deps=deps)
        self.turns.add(turn)
        opening = await asyncio.to_thread(_opening, work, package, thread_id, focus, now_time_id, mode, opening_text)
        result = {"conversation": thread_id, "turn": turn_id, "mode": mode, "opening": opening,
                  "message": "这一轮开好了：之后每个工具都带 turn；这一轮做完务必调 end_turn，把你给作者看的完整回复原样传进 reply 同步进协作记录；作者说新的一句话时再调 start_turn（带上 conversation 就是接着聊）。"}
        await self._record(turn, "start_turn", args, result, f"mcp-{uuid.uuid4().hex[:12]}")
        return result

    async def _end_turn(self, turn: Turn, args: dict[str, Any]) -> dict[str, Any]:
        reply = args.get("reply")
        if not isinstance(reply, str) or not reply.strip():
            return _refusal("invalid_arguments", "reply 不能为空：请把你给作者看的完整回复原样传进来。")
        await self._finish(turn, reply.strip())
        return {"message": "这一轮收尾了；作者说新的一句话时再调 start_turn。"}

    # —— 采纳确认（作者 11-26 定 B） ——

    async def _confirm_adoption(self, ctx: Any, params: Any, turn: Turn, args: dict[str, Any]) -> dict[str, Any] | Any | None:
        """`decide_proposals` 调之前：无论是否开启弹框确认，必须先核对 `author_words` 在这一轮作者原话里；
        要采纳的条里有后端可采纳类且全局设置开启了 `mcpConfirmElicit` 且客户端声明支持表单弹框时，才调 `_ask_author` 请客户端弹框；
        否则交回 `None` 直接按作者原话放行进入 `adopt_items(by="ai")`（只读锁定、章节锁、BASECHECK、历史可撤回照旧生效）。"""
        words = args.get(mcp_text.AUTHOR_WORDS_FIELD)
        if not isinstance(words, str) or not _normalized(words) or _normalized(words) not in _normalized(turn.author_message):
            return _refusal("author_words", mcp_text.AUTHOR_WORDS_MISSING)
        lines = await asyncio.to_thread(_confirm_lines, turn, args.get("decisions"))
        if not lines:
            return None
        confirm_elicit = await asyncio.to_thread(settings_module.mcp_confirm_elicit)
        if not confirm_elicit or not _can_elicit(ctx):
            return None
        message = "要采纳这几条（采纳以后写进书里，能撤回）：\n" + "\n".join(f"{index}. {line}" for index, line in enumerate(lines, 1))
        return await self._ask_author(ctx, params, turn, message, refused=_refusal("not_confirmed", mcp_text.CONFIRM_DECLINED))

    async def _ask_author(self, ctx: Any, params: Any, turn: Turn, message: str, *, refused: dict[str, Any]) -> dict[str, Any] | Any | None:
        """在外面工具里弹框请作者确认（框里的字是后台写的）：同意交回 `None`；不同意 / 取消交回 `refused`；新一代协议第一次来交回 `InputRequiredResult`
        （客户端问过作者、带着答复重调，`request_state` 核问的还是这一句）；老一代在这一次调用里带 `related_request_id=ctx.request_id` 经当前 POST SSE 流等作者答。"""
        digest = hashlib.sha256(f"{turn.turn_id}\n{message}".encode()).hexdigest()[:16]
        protocol_version = str(getattr(ctx, "protocol_version", "") or "")
        if protocol_version >= MODERN_PROTOCOL:
            from mcp_types import ElicitRequest, ElicitRequestFormParams, InputRequiredResult

            answers = getattr(params, "input_responses", None) or {}
            answer = answers.get(CONFIRM_KEY)
            if answer is None or getattr(params, "request_state", None) != digest:
                return InputRequiredResult(
                    input_requests={CONFIRM_KEY: ElicitRequest(params=ElicitRequestFormParams(message=message, requested_schema=CONFIRM_SCHEMA))},
                    request_state=digest,
                )
        else:
            answer = await ctx.session.elicit_form(
                message=message,
                requested_schema=CONFIRM_SCHEMA,
                related_request_id=ctx.request_id,
            )
        content = getattr(answer, "content", None) or {}
        action = getattr(answer, "action", None)
        if action == "accept" and content.get(mcp_text.CONFIRM_FIELD) is True:
            return None
        _LOG.warning(
            "MCP confirmation refused: protocol_version=%s client_name=%s action=%s confirm_present=%s",
            protocol_version or "unknown",
            turn.client_name or "unknown",
            action,
            mcp_text.CONFIRM_FIELD in content,
        )
        return refused

    # —— 交接单那一路（作者 11-26 定：长正文外面那一路也走交接单，设计第五节） ——

    async def _start_writing(self, ctx: Any, params: Any, turn: Turn, args: dict[str, Any]) -> dict[str, Any] | Any:
        """批准、开写、交写作要求。核的几道同 `agent._approve`（还待批准、版本对得上、只读锁定在外层已经挡了、`check_fields`、`check_spot(follow_book=True)`），
        不核正文模型（外面那一路由外面的模型自己写）。作者已经在网页上批准的那一张（`Writing.via == "web"`、还没交出去）不弹框，直接交写作要求。"""
        from . import handoff_store
        from . import writer as writer_module

        handoff_id, version = args.get("handoff_id"), args.get("version")
        unknown = sorted(set(args) - {"handoff_id", "version"})
        if not isinstance(handoff_id, str) or not handoff_id or not isinstance(version, int) or isinstance(version, bool) or unknown:
            return _refusal("invalid_arguments", "start_writing 要填 handoff_id（交接单 id）和 version（作者批准的第几版，整数）。")
        try:
            stored = await asyncio.to_thread(handoff_store.get_handoff, turn.package, turn.thread_id, handoff_id)
        except handoff_store.HandoffNotFound as exc:
            return _refusal("handoff_not_found", f"{exc}（只认这条对话里的交接单）。")
        key = (turn.package, handoff_id)
        held = self.writing.get(key)
        approved_on_web = held is not None and held.via == "web" and held.thread_id == turn.thread_id and not held.taken
        if not approved_on_web:
            if stored["status"] != handoff_store.PENDING:
                word = handoff_store.STATUS_WORDS.get(stored["status"], stored["status"])
                return _refusal("handoff_conflict", f"这张交接单{word}，不能再批准开写。")
            if stored["version"] != version:
                return _refusal("handoff_conflict", f"作者要批准的是第 {version} 版，可这张交接单现在是第 {stored['version']} 版（作者在网页上改过）：先看开场里那一版。")
            handoff = writer_module.handoff_from_dict(await asyncio.to_thread(handoff_store.sheet, turn.package, turn.thread_id, handoff_id))
            missing = writer_module.check_fields(handoff)
            if missing is not None:
                return _refusal(str(missing["error"]), str(missing["message"]))
            placed: dict[str, Any] = await asyncio.to_thread(writer_module.check_spot, turn.package, turn.thread_id, handoff, follow_book=True)
            if "error" in placed:
                return _refusal(str(placed["error"]), str(placed["message"]))
            confirm_elicit = await asyncio.to_thread(settings_module.mcp_confirm_elicit)
            if confirm_elicit and _can_elicit(ctx):
                where = writer_module.where_text(placed["handoff"], placed["book"])
                asked = await self._ask_author(ctx, params, turn, _handoff_confirm_text(stored, where),
                                               refused=_refusal("not_approved", mcp_text.HANDOFF_NOT_APPROVED))
                if asked is not None:
                    return asked
            try:
                await asyncio.to_thread(handoff_store.start_writing, turn.package, turn.thread_id, handoff_id, version, turn.turn_id,
                                        turn.author_message, "author")
            except (handoff_store.HandoffNotFound, handoff_store.HandoffConflict) as exc:
                return _refusal("handoff_conflict", str(exc))
            held = Writing(package=turn.package, thread_id=turn.thread_id, handoff_id=handoff_id, version=version, via="mcp")
            self.writing[key] = held
        assert held is not None
        built = await asyncio.to_thread(_writing_requirements, turn, handoff_id)
        if "error" in built:
            await self._release_writing(held, str(built["message"]))
            return built
        held.taken = True
        self._publish("handoffs", turn=turn, handoffId=handoff_id, status="writing")
        return {"handoff_id": handoff_id, "version": held.version, "requirements": built["requirements"], "message": mcp_text.WRITING_STARTED}

    async def _submit_prose(self, turn: Turn, args: dict[str, Any]) -> dict[str, Any]:
        """交回正文：`clean_prose` + `record_prose`（同网页那一路正文模型写回来那一下，不经 800 字闸；锁、此刻没登场的人和物、落点照旧）。一次批准只收一次。"""
        from . import handoff_store
        from . import writer as writer_module

        handoff_id, prose = args.get("handoff_id"), args.get("prose")
        unknown = sorted(set(args) - {"handoff_id", "prose"})
        if not isinstance(handoff_id, str) or not handoff_id or not isinstance(prose, str) or unknown:
            return _refusal("invalid_arguments", "submit_prose 要填 handoff_id 和 prose（写好的正文）。")
        held = self.writing.get((turn.package, handoff_id))
        if held is None or held.thread_id != turn.thread_id or not held.taken:
            return _refusal("not_writing", mcp_text.NOT_WRITING)
        cleaned = writer_module.clean_prose(prose)
        if not cleaned:
            return _refusal("empty_prose", "交上来的正文是空的（去掉开场白、空行、段号标记以后什么都没剩）：只交正文，再调一次。")
        handoff = writer_module.handoff_from_dict(await asyncio.to_thread(handoff_store.sheet, turn.package, turn.thread_id, handoff_id))
        recorded = await asyncio.to_thread(writer_module.record_prose, turn.package, turn.thread_id, turn.turn_id, turn.deps.now_time_id, handoff, cleaned)
        if "error" in recorded:
            reason = str(recorded.get("message") or recorded["error"])
            await self._release_writing(held, writer_module.author_reason(reason if reason.endswith("。") else f"{reason}。", written=True), cleaned)
            return {**recorded, "message": f"{reason} {mcp_text.PROSE_NOT_RECORDED}"}
        item_id = str(recorded["item"]["id"])
        self.writing.pop((turn.package, handoff_id), None)
        await asyncio.to_thread(handoff_store.finish_writing, turn.package, handoff_id, item_id)
        self._publish("handoffs", turn=turn, handoffId=handoff_id, status="written")
        self._publish("items", turn=turn)
        return recorded

    def approve_from_web(self, package: str, thread_id: str, handoff_id: str, version: int) -> dict[str, Any]:
        """作者在网页上批准外部对话里的那张交接单（`POST /agent/threads/{id}/handoffs/{id}/approve`，设计第五节 5.2）：核的几道同 `start_writing`，
        过了就改成正在写、后台占着，等外面的工具来 `start_writing` 拿写作要求（不再弹框）；30 分钟没来拿就放手。交回改过以后的那一份；不行抛
        `handoff_store.HandoffConflict` / `HandoffNotFound`、或 `ValueError`（那一句给作者看）。在线程里调。"""
        from . import handoff_store
        from . import writer as writer_module
        from .collab import read_global_lock

        if mcp_record.thread_source(package, thread_id) is None:
            raise handoff_store.HandoffNotFound("这条对话不是外面的工具开的：网页里的对话照旧在对话里点批准")
        stored = handoff_store.get_handoff(package, thread_id, handoff_id)
        if read_global_lock(package):
            raise ValueError(mcp_text.READONLY_REFUSED)
        handoff = writer_module.handoff_from_dict(handoff_store.sheet(package, thread_id, handoff_id))
        problem = writer_module.check_fields(handoff) or writer_module.check_spot(package, thread_id, handoff, follow_book=True)
        if "error" in problem:
            raise ValueError(str(problem["message"]))
        round_id = str(stored.get("updatedRoundId") or stored.get("createdRoundId") or "")
        started = handoff_store.start_writing(package, thread_id, handoff_id, version, round_id, mcp_text.APPROVED_ON_WEB_WORDS, "author")
        self.writing[(package, handoff_id)] = Writing(package=package, thread_id=thread_id, handoff_id=handoff_id, version=version, via="web")
        self._publish("handoffs", threadId=thread_id, handoffId=handoff_id, status="approved")
        return started


def _deps_mode(mode: str) -> str:
    """外面那一路交给工具函数的模式：「允许修改·连贯」同「复核」（连贯只比复核多「起草了交接单就接着写」，外面没有正文模型可接，一律等作者批准）。"""
    return "review" if mode == "continuous" else mode


def _handoff_confirm_text(stored: Mapping[str, Any], where: str) -> str:
    """交接单批准那一个框里的字（后台照库里那一份写）：写在哪（照书现在的样子说，`writer.where_text`）、要写什么、大约多少字、视点、出场的人、思路；
    完整的在网页协作栏里。"""
    sheet = stored.get("handoff") or {}
    notes = sheet.get("notes") or {}
    lines = [f"批准这张交接单（第 {stored.get('version')} 版）、开始照它写？"]
    for label, value in (("写在哪", where), ("要写什么", sheet.get("goal")), ("大约多少字", sheet.get("length")), ("视点", sheet.get("viewpoint")),
                         ("出场的人", "、".join(sheet.get("characters") or []) or None), ("思路", notes.get("approach") if isinstance(notes, Mapping) else None)):
        if value:
            lines.append(f"{label}：{value}")
    lines.append("完整的交接单在网页协作栏里。")
    return "\n".join(lines)


def _writing_requirements(turn: Turn, handoff_id: str) -> dict[str, Any]:
    """写作要求：`writer.build_package` 那一份原样（同程序交给正文模型的：`system` 那几块 + `prompt` 那几块，同一个框法），前面加外面那一路的一句话。
    写的位置照现在的书放（`check_spot(follow_book=True)`，同网页那一路批准之后开写之前）。在线程里调。"""
    from . import handoff_store
    from . import writer as writer_module

    handoff = writer_module.handoff_from_dict(handoff_store.sheet(turn.package, turn.thread_id, handoff_id))
    placed = writer_module.check_spot(turn.package, turn.thread_id, handoff, follow_book=True)
    if "error" in placed:
        return _refusal(str(placed["error"]), str(placed["message"]))
    package = writer_module.build_package(
        placed["handoff"], package=turn.package, thread_id=turn.thread_id, work=turn.deps.work, book=placed["book"], context_text="",
        author_words=handoff_store.author_words(turn.package, turn.thread_id, handoff_id), focus=turn.deps.focus,
    )
    return {"requirements": f"{mcp_text.REQUIREMENTS_HEAD}\n\n{package.system}\n\n{package.prompt}"}


def _can_elicit(ctx: Any) -> bool:
    """客户端声明了会弹表单框（`elicitation: {}` 光秃秃的也算，规范里那是只有表单那时候的写法；只声明 url 的不算）。"""
    capabilities = getattr(getattr(ctx, "session", None), "client_capabilities", None)
    elicitation = getattr(capabilities, "elicitation", None)
    return elicitation is not None and (getattr(elicitation, "form", None) is not None or getattr(elicitation, "url", None) is None)


def _confirm_lines(turn: Turn, decisions: Any) -> list[str]:
    """要采纳的里在这条对话里、还待处理且归后端采纳（全部 69 类）的那几条，一条一行（照采纳成功时回给模型的那一句，换成还没做的说法）。
    不在的、已经有结论的、老库未知类不进框：工具自己会照实回。"""
    from .adopt import ADOPT_KINDS
    from .agent import _adopted_line, _proposal_target_name
    from .change_set import get_item_in_thread

    lines: list[str] = []
    if not isinstance(decisions, list):
        return lines
    seen: set[str] = set()
    for one in decisions:
        if not isinstance(one, Mapping) or one.get("decision") != "adopt":
            continue
        item_id = str(one.get("item_id") or one.get("itemId") or "").strip()
        if not item_id or item_id in seen:
            continue
        seen.add(item_id)
        found = get_item_in_thread(turn.package, item_id)
        if found is None:
            continue
        item, owner = found
        if owner != turn.thread_id or item.get("status") != "pending" or str(item.get("kind")) not in ADOPT_KINDS:
            continue
        title = _proposal_target_name(turn.deps.work, item)
        try:
            line = _adopted_line(str(item["kind"]), title, {}, item=item, work=turn.deps.work)
            line = re.sub(r"^(新建|新增|改|删|删掉)了", r"\1", line.removeprefix("已采纳：").removesuffix("（能撤回）"))
        except (KeyError, TypeError, ValueError):
            line = f"「{title}」（{item['kind']}）"
        lines.append(line)
    return lines


def _stored_mode(package: str) -> str:
    from .collab import read_ai_mode

    return str(read_ai_mode(package)["mode"])


def _mode_line(mode: str, confirm_elicit: bool) -> str:
    """按当前书模式与全局 `mcpConfirmElicit` 开关生成开场模式提示。"""
    if mode == "readonly":
        return mcp_text.READONLY_REFUSED
    if mode == "review":
        if confirm_elicit:
            return "这本书现在是「允许修改·复核」：可以提议；作者明确说了采纳哪几条才调 decide_proposals，采纳前作者那边会弹框确认；交接单批准前作者那边也会弹框确认。"
        return "这本书现在是「允许修改·复核」：可以提议；作者明确说了采纳哪几条才调 decide_proposals（按作者原话直接采纳、能撤回）；交接单等作者批准后再调 start_writing。"
    if mode == "continuous":
        if confirm_elicit:
            return ("这本书现在是「允许修改·连贯」：外面这一路和「复核」一样——可以提议；作者明确说了采纳哪几条才调 decide_proposals，采纳前作者那边会弹框确认；"
                    "起草了交接单也一样等作者批准（批准前作者那边会弹框确认）。")
        return ("这本书现在是「允许修改·连贯」：外面这一路和「复核」一样——可以提议；作者明确说了采纳哪几条才调 decide_proposals（按作者原话直接采纳、能撤回）；"
                "起草了交接单也一样等作者批准后再调 start_writing。")
    return f"这本书现在的模式：{mode}"


def _opening(work: dict[str, Any], package: str, thread_id: str, focus: dict[str, Any], now_time_id: str | None, mode: str,
             inventory: str | None) -> str:
    """这一轮的开场（同网页那一路每轮现拼的那一段，`agent.dispatch` 的 `round_pieces`，挑外面那一路有的那几块；设计第七节）。"""
    from .agent import _focus_line, _proposal_outcomes, _work_title_line
    from .handoff_store import list_handoffs
    from .locks import lock_line
    from .rule_scopes import rule_line
    from .skills import skills_prompt_section
    from .writer import pending_text

    point = next((one for one in work.get("timeNodes", []) if one.get("id") == now_time_id), None) if now_time_id else None
    now_line = f"此刻：时间点「{point.get('title') or now_time_id}」（此刻之后的事还没发生）" if point is not None else "此刻：初始（没指定章或时间点）"
    rules = [rule for rule in work.get("writingRules") or [] if rule.get("enabled")]
    rules_text = ("写作守则（启用的那几条；只对某一类的只列开头，写到那一类内容时回包会附上全文；每一条都要照做）：\n"
                  + "\n".join(rule_line(rule, ()) for rule in rules)) if rules else None
    pieces = [
        _mode_line(mode, settings_module.mcp_confirm_elicit()),
        _work_title_line(work),
        _focus_line(focus, work),
        now_line,
        lock_line(work),
        rules_text,
        skills_prompt_section(),
        # 还在等作者批准的交接单（同网页那一路每轮开场那一段 `pending_text`：作者在网页上改过的字一个不差；头一句换成外面这一路的做法）。
        (pending_text(list_handoffs(package, thread_id), work) or "").replace(*mcp_text.PENDING_HANDOFFS_SWAP),
        # `_proposal_outcomes` 末尾已经附带 `_pending_with_ids`（待定提议带 id 清单），这里不重复拼接。
        _proposal_outcomes(work, package, thread_id),
        inventory,
    ]
    return "\n\n".join(piece for piece in pieces if piece)


async def _plain(scope: Any, receive: Any, send: Any, status: int, body: Mapping[str, Any]) -> None:
    from starlette.responses import JSONResponse

    await JSONResponse(dict(body), status_code=status)(scope, receive, send)


class _Endpoint:
    """`/mcp` 路由的端点。Starlette 看到函数 / 绑定方法会当成「收 Request、回 Response」那种端点；要它当 ASGI 应用，得是一个带 `__call__` 的对象。"""

    def __init__(self, host: McpHost) -> None:
        self.host = host

    async def __call__(self, scope: Any, receive: Any, send: Any) -> None:
        await self.host.asgi(scope, receive, send)


def install(app: Any) -> McpHost:
    """装到 app 上：`/mcp` 一条精确路由（GET / POST / DELETE，streamable HTTP 用到的三种），`app.state.mcp`。要在静态页兜底路由之前调。"""
    host = McpHost(app)
    app.state.mcp = host
    app.add_route("/mcp", _Endpoint(host), methods=["GET", "POST", "DELETE"], include_in_schema=False)
    return host
