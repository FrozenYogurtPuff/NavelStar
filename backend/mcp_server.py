"""把 AI 那一侧的工具开成 MCP，让 Claude Code / Codex / Gemini CLI 这类 AI 工具直接调（作者 11-25；设计 docs/ai-decide/design-mcp.md，第一步 1a-1）。

作者 11-25 追加的头一条原则：「尽可能保证在MCP模式下，我们目前的流程仍然受控，这些原有的提示词或者流程仍然能被harness所明确并遵从，不要让它们看不懂
随便乱搞。」所以这一层**只调网页那一路同一批工具函数**（`agent._register_tools` 登记的那一份、同一个 `FunctionSchema` 校验参数），自己只做三件事：

1. **把外面的调用接成「这一轮」**（设计第三节）：外面没有「作者发了一句」这个事件，由外面的模型调 `start_turn` 把原话交上来，后台开一轮、交回这一轮的
   开场；其余每个工具多一格必填的 `turn`（调函数之前拿掉）。按轮的状态（`seen`、读的额度、守则附过没有）挂在这一轮的 `AgentDeps` 上，同网页那一路
   「只记这一轮、不跨轮存」。新一代协议（2026-07-28）没有会话，**不拿 MCP 会话认对话**。
2. **照模式和名单放行**（原则 P1）：每一次调用现读书里存的那一档（只读锁定时只放读的）；记提议的、`decide_proposals` 每轮一把锁按到达先后跑（网页
   那一路靠 pydantic-ai 的 `sequential=True`）；`decide_proposals` 要 `author_words` 核在这一轮原话里、名单内的先在外面工具里弹框请作者确认（作者
   11-26 定 B，第六节），名单外的回 `needs_web`。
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

CLOSED_TOOLS = frozenset({"offer_directions", "draft_handoff"})
"""登记了、这一步不开的：`offer_directions` 在网页上画方向钮，外面没有钮（第二节）；`draft_handoff` 跟交接单那一路在 1a-2。"""

CLIENT_LABELS: dict[str, str] = {"codex-mcp-client": "Codex", "gemini-cli-mcp-client": "Gemini CLI", "claude-code": "Claude Code"}
"""客户端自报的名字 → 协作栏里给作者看的名字（只拿来显示）。Codex、Gemini CLI 的照它们的源码；Claude Code 报什么文档没写，接上以后看到了再补。"""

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
    """schema 里每一格字符串，「见系统提示」那两种换成能单独读懂的那一句（`mcp_text.DESCRIPTION_SWAPS`）。"""
    if isinstance(value, dict):
        return {key: _swap_descriptions(one) for key, one in value.items()}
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
        "reply": {"type": "string", "description": "给作者看的一两句：这一轮做了什么、为什么这样提、有没有不确定。"},
    },
    "required": ["reply"],
}
END_TURN_DESCRIPTION = "这一轮做完了：留一两句给作者看（存成这一轮的回复，作者在网页协作栏里看得到），这一轮收尾。之后作者再说话就调 start_turn。只读，不改书。"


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
            await _plain(send, 401, {"error": "mcp_key", "detail": "连接钥匙不对：照设置里「在 AI 工具里连接」那一页的钥匙配进 AI 工具（Authorization: Bearer <钥匙>）。"})
            return
        handler = self._handler
        if handler is None:
            await _plain(send, 503, {"error": "mcp_not_running", "detail": "MCP 入口还没起来，稍后再试。"})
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
        turn.deps.mode, turn.deps.global_lock = mode, mode == "readonly"
        if mode == "readonly" and not entry.read_only:
            result = _refusal("readonly", mcp_text.READONLY_REFUSED)
            await self._record(turn, name, args, result, call_id)
            return _text_result(result)
        guard = turn.lock if entry.sequential else contextlib.nullcontext()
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
        if name == "decide_proposals":
            result = _tag_needs_web(result)
        await self._record(turn, name, args, result, call_id)
        return _text_result(result)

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

    async def _finish(self, turn: Turn, reply: str | None) -> None:
        """一轮收尾：从表里拿掉，最后那一份模型消息写回（没留话是 `NO_REPLY`）。"""
        if self.turns.pop(turn.turn_id) is None:
            return
        messages = mcp_record.messages_for(turn.calls, reply if reply is not None else mcp_record.NO_REPLY, client=turn.client_name)
        await asyncio.to_thread(mcp_record.close_round, turn.package, round_id=turn.turn_id, messages=messages)

    async def _close_idle(self) -> None:
        for turn in self.turns.idle(time.monotonic()):
            await self._finish(turn, None)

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
            can_decide=False, off_page_why=mcp_text.NEEDS_WEB, still_open=lambda: bool(state.package_generation == generation),
            global_lock=mode == "readonly", mode=mode, rule_scopes=(), work_marks=await asyncio.to_thread(book_marks, package),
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
                  "message": "这一轮开好了：之后每个工具都带 turn；作者说新的一句话时再调 start_turn（带上 conversation 就是接着聊）。"}
        await self._record(turn, "start_turn", args, result, f"mcp-{uuid.uuid4().hex[:12]}")
        return result

    async def _end_turn(self, turn: Turn, args: dict[str, Any]) -> dict[str, Any]:
        reply = args.get("reply")
        if not isinstance(reply, str) or not reply.strip():
            return _refusal("invalid_arguments", "reply 要填一两句给作者看的话。")
        await self._finish(turn, reply.strip())
        return {"message": "这一轮收尾了；作者说新的一句话时再调 start_turn。"}

    # —— 采纳确认（作者 11-26 定 B） ——

    async def _confirm_adoption(self, ctx: Any, params: Any, turn: Turn, args: dict[str, Any]) -> dict[str, Any] | Any | None:
        """`decide_proposals` 调之前：`author_words` 核在这一轮原话里；要采纳的里有名单内的，先请作者确认（框里是后台照库里写的那几条）。
        交回 `None` = 往下调工具；`dict` = 退回那一句（不调工具）；`InputRequiredResult` = 新一代协议，交给客户端去问作者。
        客户端没声明会弹框（Gemini CLI）就不弹，靠它自己调工具前那一下许可（设计第六节；后台看不见作者点没点）。"""
        words = args.get(mcp_text.AUTHOR_WORDS_FIELD)
        if not isinstance(words, str) or not _normalized(words) or _normalized(words) not in _normalized(turn.author_message):
            return _refusal("author_words", mcp_text.AUTHOR_WORDS_MISSING)
        lines = await asyncio.to_thread(_confirm_lines, turn, args.get("decisions"))
        if not lines:
            return None
        if not _can_elicit(ctx):
            return None
        message = "要采纳这几条（采纳以后写进书里，能撤回）：\n" + "\n".join(f"{index}. {line}" for index, line in enumerate(lines, 1))
        digest = hashlib.sha256(f"{turn.turn_id}\n{message}".encode()).hexdigest()[:16]
        if str(getattr(ctx, "protocol_version", "") or "") >= MODERN_PROTOCOL:
            from mcp_types import ElicitRequest, ElicitRequestFormParams, InputRequiredResult

            answers = getattr(params, "input_responses", None) or {}
            answer = answers.get(CONFIRM_KEY)
            if answer is None or getattr(params, "request_state", None) != digest:
                return InputRequiredResult(
                    input_requests={CONFIRM_KEY: ElicitRequest(params=ElicitRequestFormParams(message=message, requested_schema=CONFIRM_SCHEMA))},
                    request_state=digest,
                )
        else:
            answer = await ctx.session.elicit_form(message=message, requested_schema=CONFIRM_SCHEMA)
        content = getattr(answer, "content", None) or {}
        if getattr(answer, "action", None) == "accept" and content.get(mcp_text.CONFIRM_FIELD) is True:
            return None
        return _refusal("not_confirmed", mcp_text.CONFIRM_DECLINED)


def _can_elicit(ctx: Any) -> bool:
    """客户端声明了会弹表单框（`elicitation: {}` 光秃秃的也算，规范里那是只有表单那时候的写法；只声明 url 的不算）。"""
    capabilities = getattr(getattr(ctx, "session", None), "client_capabilities", None)
    elicitation = getattr(capabilities, "elicitation", None)
    return elicitation is not None and (getattr(elicitation, "form", None) is not None or getattr(elicitation, "url", None) is None)


def _confirm_lines(turn: Turn, decisions: Any) -> list[str]:
    """要采纳的里名单内、在这条对话里、还待处理的那几条，一条一行（照采纳成功时回给模型的那一句，换成还没做的说法）。名单外的、不在的、已经有结论的
    不进框：工具自己会照实回（名单外回 needs_web）。"""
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


def _tag_needs_web(result: dict[str, Any]) -> dict[str, Any]:
    """`decide_proposals` 的结果里，名单外那几条（回的是 `mcp_text.NEEDS_WEB` 那一句）带上 `code: needs_web`。"""
    rows = result.get("results")
    if not isinstance(rows, list):
        return result
    tagged = [{**row, "code": "needs_web"} if isinstance(row, dict) and row.get("message") == mcp_text.NEEDS_WEB else row for row in rows]
    return {**result, "results": tagged}


def _stored_mode(package: str) -> str:
    from .collab import read_ai_mode

    return str(read_ai_mode(package)["mode"])


MODE_LINES: dict[str, str] = {
    "readonly": mcp_text.READONLY_REFUSED,
    "review": "这本书现在是「允许修改·复核」：可以提议；作者明确说了采纳哪几条才调 decide_proposals，采纳前作者那边会弹框确认。",
    "continuous": "这本书现在是「允许修改·连贯」：外面这一路和「复核」一样——可以提议；作者明确说了采纳哪几条才调 decide_proposals，采纳前作者那边会弹框确认。",
}


def _opening(work: dict[str, Any], package: str, thread_id: str, focus: dict[str, Any], now_time_id: str | None, mode: str,
             inventory: str | None) -> str:
    """这一轮的开场（同网页那一路每轮现拼的那一段，`agent.dispatch` 的 `round_pieces`，挑外面那一路有的那几块；设计第七节）。"""
    from .agent import _focus_line, _pending_with_ids, _proposal_outcomes, _work_title_line
    from .locks import lock_line
    from .rule_scopes import rule_line
    from .skills import skills_prompt_section

    point = next((one for one in work.get("timeNodes", []) if one.get("id") == now_time_id), None) if now_time_id else None
    now_line = f"此刻：时间点「{point.get('title') or now_time_id}」（此刻之后的事还没发生）" if point is not None else "此刻：初始（没指定章或时间点）"
    rules = [rule for rule in work.get("writingRules") or [] if rule.get("enabled")]
    rules_text = ("写作守则（启用的那几条；只对某一类的只列开头，写到那一类内容时回包会附上全文；每一条都要照做）：\n"
                  + "\n".join(rule_line(rule, ()) for rule in rules)) if rules else None
    pieces = [
        MODE_LINES.get(mode, f"这本书现在的模式：{mode}"),
        _work_title_line(work),
        _focus_line(focus, work),
        now_line,
        lock_line(work),
        rules_text,
        skills_prompt_section(),
        _pending_with_ids(work, package, thread_id),
        _proposal_outcomes(work, package, thread_id),
        inventory,
    ]
    return "\n\n".join(piece for piece in pieces if piece)


async def _plain(send: Any, status: int, body: Mapping[str, Any]) -> None:
    data = json.dumps(dict(body), ensure_ascii=False).encode()
    await send({"type": "http.response.start", "status": status,
                "headers": [(b"content-type", b"application/json; charset=utf-8"), (b"content-length", str(len(data)).encode())]})
    await send({"type": "http.response.body", "body": data})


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
