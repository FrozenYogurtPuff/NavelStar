"""Pydantic-AI agent loop and its request-scoped read tools."""
from __future__ import annotations

import os
from dataclasses import dataclass, field
from typing import Any
from uuid import uuid4

from pydantic_ai import Agent, RunContext

from .agent_tools import read_chapter, read_material, read_plan_node, read_setting_card, search_text
from .collab import load_history, save_round
from .storage import load_work


@dataclass
class AgentDeps:
    work: dict[str, Any]
    now_time_id: str | None
    focus: dict[str, Any]
    tool_calls: list[dict[str, Any]] = field(default_factory=list)

    def call(self, name: str, arguments: dict[str, Any], result: dict[str, Any]) -> dict[str, Any]:
        self.tool_calls.append({"name": name, "arguments": arguments, "result": result})
        return result


agent = Agent(
    defer_model_check=True,
    deps_type=AgentDeps,
    system_prompt=(
        "你是 NavelStar 写作协作助手。你只能读取作品并分析；不要声称已修改作品。"
        "需要事实时使用工具，严格依据工具返回，不猜测不存在的内容。"
    ),
)


@agent.tool
def search_text_tool(ctx: RunContext[AgentDeps], keyword: str, chapter_ids: list[str] | None = None) -> dict[str, Any]:
    args = {"keyword": keyword, "chapter_ids": chapter_ids}
    return ctx.deps.call("search_text", args, search_text(ctx.deps.work, keyword, ctx.deps.now_time_id, chapter_ids))


@agent.tool
def read_chapter_tool(ctx: RunContext[AgentDeps], chapter_id: str, paragraph_start: int | None = None, paragraph_end: int | None = None) -> dict[str, Any]:
    paragraph_range = None if paragraph_start is None and paragraph_end is None else (paragraph_start or 0, paragraph_end or 0)
    args = {"chapter_id": chapter_id, "paragraph_start": paragraph_start, "paragraph_end": paragraph_end}
    return ctx.deps.call("read_chapter", args, read_chapter(ctx.deps.work, chapter_id, ctx.deps.now_time_id, paragraph_range))


@agent.tool
def read_setting_card_tool(ctx: RunContext[AgentDeps], title_or_id: str) -> dict[str, Any]:
    args = {"title_or_id": title_or_id}
    return ctx.deps.call("read_setting_card", args, read_setting_card(ctx.deps.work, title_or_id, ctx.deps.now_time_id))


@agent.tool
def read_plan_node_tool(ctx: RunContext[AgentDeps], id_or_keyword: str) -> dict[str, Any]:
    args = {"id_or_keyword": id_or_keyword}
    return ctx.deps.call("read_plan_node", args, read_plan_node(ctx.deps.work, id_or_keyword, ctx.deps.now_time_id))


@agent.tool
def read_material_tool(ctx: RunContext[AgentDeps], id_or_keyword: str) -> dict[str, Any]:
    args = {"id_or_keyword": id_or_keyword}
    return ctx.deps.call("read_material", args, read_material(ctx.deps.work, id_or_keyword, ctx.deps.now_time_id))


def configured_model() -> str | None:
    """Return the configured model name; absence is a normal disabled state."""
    return os.getenv("NAVELSTAR_AGENT_MODEL") or os.getenv("OPENAI_MODEL")


async def dispatch(request: Any, package: str, *, thread_id: str, now_time_id: str | None,
                  focus: dict[str, Any], context_text: str = "") -> Any:
    from pydantic_ai.ui.ag_ui import AGUIAdapter

    model = configured_model()
    if not model:
        from fastapi.responses import JSONResponse
        return JSONResponse(status_code=503, content={"error": "model_not_configured", "detail": "未配置模型"})
    work = load_work(package)
    deps = AgentDeps(work=work, now_time_id=now_time_id, focus=focus)
    history = load_history(package, thread_id)
    round_id = str(uuid4())

    async def on_complete(result: Any) -> None:
        save_round(package, thread_id=thread_id, round_id=round_id, focus=focus,
                   user_message="", context_text=context_text,
                   messages=list(result.new_messages()), tool_calls=deps.tool_calls)

    return await AGUIAdapter.dispatch_request(
        request, agent=agent, model=model, message_history=history, deps=deps,
        on_complete=on_complete, conversation_id=thread_id,
    )
