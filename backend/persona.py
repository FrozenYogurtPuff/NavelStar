"""AI 人设（作者 11-12；单子 orders/order-be-persona.md，合同 contracts/persona.json）。

作者原话：「该人设功能会注入提示词，在协作输出的内容中进行一定程度的角色扮演（如口头禅、性格、语气等），但严禁、绝对绝对不允许这个扮演污染文章的修改，
在proposal中出现等。」

**人设只在「回复改写」那一步出现**（CONTROL 定的做法）：这一轮主请求照现在一模一样（instructions、历史、工具都不变，人设一个字都不进），提议、交接写正文、
全自动替身、压缩摘要、整理索引各走各的那一路，都见不到人设。主请求跑完以后，开着人设且选了一个，另发一次「人设改写」请求（`PersonaRound.rewrite`）：
不挂任何工具，输入只有人设、作者这一轮那句话、这一轮的原回复，让它用人设的口吻把原回复说一遍。屏幕上「回复」那一栏显示改写后的；存进历史、下一轮发给
AI、压缩摘要用的一律是原回复（`round.messages_json` 一个字不动，改写的字另存在 `collab.round_persona`）。

- **存哪**：这台电脑的全局设置里 `personas` 那一格（`settings.update_personas`，同模型档案，跟着人走、不跟着书走），不进书、不进作品包导出。
- **一轮里**：开跑那一刻取一次（`active_persona`），整轮用这一份；关着、开着没选、选的那一个找不到：`None`，这一轮和没有这个功能时完全一样
  （不多发请求、主请求一字不变、不写 `round_persona`）。
- **引文守卫**（`missing_quotes`）：原回复里「」『』“”里的字、以 > 开头的行，改写里必须一字不差都在；少了或改了 → 这一轮显示原回复，状态 `quote_changed`。
- **改写没生成出来**（服务商出错——自动重试那一套照用、重试后还失败——、超时、交回来是空的、作者停在这一下）：显示原回复，状态 `failed`。主请求成功的这一轮
  照样算成功。
"""
from __future__ import annotations

import asyncio
import contextlib
import logging
import time
import uuid
from collections.abc import AsyncIterator, Mapping, Sequence
from dataclasses import dataclass, field
from datetime import UTC, datetime
from functools import cache
from typing import Any

from . import settings as settings_module

_LOG = logging.getLogger("uvicorn.error")

# 事件流里那一条 CUSTOM 事件的名字（合同 `event.name`）：`value.phase` 是 waiting / writing / delta / done。
PERSONA_EVENT = "navelstar.persona"

# 上限（单子「存储和接口」）：超了 422 `invalid_persona`。按字数（Python 的字符个数）算，前后空白不算。
NAME_MAX = 20
PERSONALITY_MAX = 200
TONE_MAX = 200
CATCHPHRASES_MAX = 10
CATCHPHRASE_MAX = 30
NOTES_MAX = 1000

# 一轮的人设改写落库的状态（`collab.round_persona.status`）。`skipped` 只在事件里出现：这一轮没有回复文字、或者主请求出错了，不改写、不落库。
OK = "ok"
QUOTE_CHANGED = "quote_changed"
FAILED = "failed"
SKIPPED = "skipped"
STORED_STATUSES = (OK, QUOTE_CHANGED, FAILED)

# 上屏的那一句（`message`）：只有显示的是原回复的那两种才有。
STATUS_MESSAGES: dict[str, str] = {
    QUOTE_CHANGED: "人设回复改动了引用的原文，已显示原回复。",
    FAILED: "人设回复生成失败，已显示原回复。",
}

# 接口上屏的话（422 / 404 的 detail）。
NAME_EMPTY = "请输入人设名称。"
NAME_TOO_LONG = f"人设名称不能超过 {NAME_MAX} 个字。"
NAME_TAKEN = "已有同名的人设。"
PERSONALITY_TOO_LONG = f"性格不能超过 {PERSONALITY_MAX} 个字。"
TONE_TOO_LONG = f"语气不能超过 {TONE_MAX} 个字。"
TOO_MANY_CATCHPHRASES = f"口头禅最多 {CATCHPHRASES_MAX} 条。"
CATCHPHRASE_TOO_LONG = f"每条口头禅不能超过 {CATCHPHRASE_MAX} 个字。"
NOTES_TOO_LONG = f"补充说明不能超过 {NOTES_MAX} 个字。"
NOT_FOUND = "找不到这个人设，可能已被删除。"

# 改写那一次：等服务商开口、等下一块字，各最多等这么久（秒），过了算超时（`failed`）。不设总时长：原回复长、改写也长，只要一直在出字就等。
IDLE_TIMEOUT_SECONDS = 60.0
# 改写那一次发的思考深度：只换说法，用最浅的一档（服务商不认这一格的照 `EffortRetryModel` 那一套去掉重发）。
REWRITE_EFFORT = "low"

# 人设改写的提示词（作者要看，报告里全文附上）。instructions 是这一段；作者那句话、原回复、人设放在 user 那一条里（`rewrite_prompt`）。
REWRITE_INSTRUCTIONS = """你负责给写作软件里的 AI 协作助手换一种说话方式。作者为助手设定了一个人设。下面会给出这个人设、作者这一轮说的话，以及助手这一轮已经写好的回复（原回复）。请用这个人设的口吻，把原回复重新说一遍。

必须遵守：
1. 只改说法，不改内容。原回复里的事实、判断、建议、步骤、数字、人名、地名、章节名和段号，一样都不能增加、删去或改动；原回复没说的事不要补，原回复没说做过的事不要说成做过。
2. 原回复里用「」『』“”括起来的文字，以及以 > 开头的行，是引用的原文或界面上的名称，必须一字不差地照抄，连标点都不能改。
3. 不要写作品正文，不要替作者改稿。原回复里如果有作品正文的片段，照原样保留。
4. 口头禅自然地用上一两处即可，不要每句都加；性格和语气体现在措辞和语气上。
5. 不要提到人设、扮演或改写这件事，不要加开场白或结束语，直接给出改写后的回复。
6. 沿用原回复的格式（分段、列表、标题）。"""


class PersonaError(ValueError):
    """校验没过（422 `invalid_persona`），`str()` 是上屏的那一句。"""


class PersonaNotFound(LookupError):
    """没有这个 id 的人设（404 `persona_not_found`）。"""


# ---------------------------------------------------------------------------
# 存着的那一块
# ---------------------------------------------------------------------------


def _now() -> str:
    return datetime.now(UTC).isoformat()


def _text(value: Any) -> str:
    return value.strip() if isinstance(value, str) else ""


def _stored_item(raw: Any) -> dict[str, Any] | None:
    """存着的一个人设，只留认得的几格（手改坏了的、缺 id / 名称的整个不要）。"""
    if not isinstance(raw, Mapping) or not isinstance(raw.get("id"), str) or not raw["id"] or not _text(raw.get("name")):
        return None
    phrases = raw.get("catchphrases")
    return {
        "id": raw["id"], "name": _text(raw.get("name")),
        "personality": _text(raw.get("personality")), "tone": _text(raw.get("tone")),
        "catchphrases": [one.strip() for one in phrases if isinstance(one, str) and one.strip()] if isinstance(phrases, list) else [],
        "notes": _text(raw.get("notes")),
        "updatedAt": raw["updatedAt"] if isinstance(raw.get("updatedAt"), str) else "",
    }


def normalized(raw: Any) -> dict[str, Any]:
    """`personas` 那一格整理成认得的形状：`{enabled, activeId, items}`。没存过、存坏了：关着、一个都没有。`activeId` 指的那一个不在了：`None`。"""
    block = raw if isinstance(raw, Mapping) else {}
    items = [one for one in (_stored_item(item) for item in block.get("items", []) if isinstance(block.get("items"), list)) if one]
    active = block.get("activeId")
    return {
        "enabled": block.get("enabled") is True,
        "activeId": active if isinstance(active, str) and any(one["id"] == active for one in items) else None,
        "items": items,
    }


def view_of(block: Mapping[str, Any]) -> dict[str, Any]:
    """接口回的那一份（`GET /settings/personas`，合同 `settings.response`）。"""
    return {"enabled": block["enabled"], "activeId": block["activeId"], "personas": [dict(one) for one in block["items"]]}


def personas_view() -> dict[str, Any]:
    return view_of(normalized(settings_module.stored_personas()))


def active_persona() -> dict[str, Any] | None:
    """这一轮用哪一个：开着、选了、选的那一个还在才有；否则 `None`（这一轮和没有这个功能时完全一样）。"""
    block = normalized(settings_module.stored_personas())
    if not block["enabled"] or block["activeId"] is None:
        return None
    return next((dict(one) for one in block["items"] if one["id"] == block["activeId"]), None)


def checked_fields(fields: Mapping[str, Any]) -> dict[str, Any]:
    """新建 / 编辑时作者填的那几格：去掉前后空白、口头禅去掉空的那几条，再核上限。不过关抛 `PersonaError`（上屏的那一句）。"""
    name = _text(fields.get("name"))
    phrases = [one.strip() for one in fields.get("catchphrases") or [] if isinstance(one, str) and one.strip()]
    values = {"name": name, "personality": _text(fields.get("personality")), "tone": _text(fields.get("tone")),
              "catchphrases": phrases, "notes": _text(fields.get("notes"))}
    if not name:
        raise PersonaError(NAME_EMPTY)
    if len(name) > NAME_MAX:
        raise PersonaError(NAME_TOO_LONG)
    if len(values["personality"]) > PERSONALITY_MAX:
        raise PersonaError(PERSONALITY_TOO_LONG)
    if len(values["tone"]) > TONE_MAX:
        raise PersonaError(TONE_TOO_LONG)
    if len(phrases) > CATCHPHRASES_MAX:
        raise PersonaError(TOO_MANY_CATCHPHRASES)
    if any(len(one) > CATCHPHRASE_MAX for one in phrases):
        raise PersonaError(CATCHPHRASE_TOO_LONG)
    if len(values["notes"]) > NOTES_MAX:
        raise PersonaError(NOTES_TOO_LONG)
    return values


def _name_taken(items: Sequence[Mapping[str, Any]], name: str, except_id: str | None = None) -> bool:
    return any(one["name"] == name and one["id"] != except_id for one in items)


def create_persona(fields: Mapping[str, Any]) -> dict[str, Any]:
    """新建一个（不自动选用、不动开关）。回 `{id, ...接口那一份}`。"""
    values = checked_fields(fields)
    persona_id = uuid.uuid4().hex

    def change(raw: Any) -> dict[str, Any]:
        block = normalized(raw)
        if _name_taken(block["items"], values["name"]):
            raise PersonaError(NAME_TAKEN)
        block["items"].append({"id": persona_id, **values, "updatedAt": _now()})
        return block

    return {"id": persona_id, **view_of(settings_module.update_personas(change))}


def update_persona(persona_id: str, fields: Mapping[str, Any]) -> dict[str, Any]:
    """编辑一个：整份换成这一次填的（id 不变）。正在用的那一个改了，下一轮起用改过的。"""
    values = checked_fields(fields)

    def change(raw: Any) -> dict[str, Any]:
        block = normalized(raw)
        target = next((one for one in block["items"] if one["id"] == persona_id), None)
        if target is None:
            raise PersonaNotFound(persona_id)
        if _name_taken(block["items"], values["name"], except_id=persona_id):
            raise PersonaError(NAME_TAKEN)
        target.update({**values, "updatedAt": _now()})
        return block

    return view_of(settings_module.update_personas(change))


def delete_persona(persona_id: str) -> dict[str, Any]:
    """删一个；删的是正在用的那一个，`activeId` 变 `None`（开关不动）。"""

    def change(raw: Any) -> dict[str, Any]:
        block = normalized(raw)
        if not any(one["id"] == persona_id for one in block["items"]):
            raise PersonaNotFound(persona_id)
        block["items"] = [one for one in block["items"] if one["id"] != persona_id]
        if block["activeId"] == persona_id:
            block["activeId"] = None
        return block

    return view_of(settings_module.update_personas(change))


def set_enabled(enabled: bool) -> dict[str, Any]:
    """开关：关掉不删人设、不清 `activeId`，再打开还是原来那一个。"""

    def change(raw: Any) -> dict[str, Any]:
        block = normalized(raw)
        block["enabled"] = enabled
        return block

    return view_of(settings_module.update_personas(change))


def set_active(persona_id: str | None) -> dict[str, Any]:
    """选用哪一个（同一时间只用一个）；`None` = 不用任何一个。"""

    def change(raw: Any) -> dict[str, Any]:
        block = normalized(raw)
        if persona_id is not None and not any(one["id"] == persona_id for one in block["items"]):
            raise PersonaNotFound(persona_id)
        block["activeId"] = persona_id
        return block

    return view_of(settings_module.update_personas(change))


# ---------------------------------------------------------------------------
# 引文守卫
# ---------------------------------------------------------------------------

QUOTE_PAIRS: tuple[tuple[str, str], ...] = (("「", "」"), ("『", "』"), ("“", "”"))


def quoted_spans(text: str) -> list[str]:
    """原回复里要一字不差留着的那几段：「」『』“”里的字（套着的按最外层那一对取，里面那一层另算一次），以 > 开头的行（去掉 > 和前后空白）。空的不算。"""
    spans: list[str] = []
    for opening, closing in QUOTE_PAIRS:
        depth, start = 0, 0
        for index, char in enumerate(text):
            if char == opening:
                if depth == 0:
                    start = index + 1
                depth += 1
            elif char == closing and depth:
                depth -= 1
                if depth == 0 and text[start:index].strip():
                    spans.append(text[start:index])
    for line in text.splitlines():
        stripped = line.lstrip()
        if stripped.startswith(">"):
            body = stripped.lstrip(">").strip()
            if body:
                spans.append(body)
    return spans


def missing_quotes(original: str, rewritten: str) -> list[str]:
    """原回复里要留着的那几段，改写里找不到的（少了、改了一个字都算）。"""
    return [one for one in quoted_spans(original) if one not in rewritten]


# ---------------------------------------------------------------------------
# 改写那一次
# ---------------------------------------------------------------------------


def rewrite_prompt(persona: Mapping[str, Any], user_message: str, original: str) -> str:
    """改写那一次 user 那一条：人设（空的那几格不写）、作者这一轮那句话、原回复。"""
    lines = ["【人设】", f"名称：{persona['name']}"]
    if persona.get("personality"):
        lines.append(f"性格：{persona['personality']}")
    if persona.get("tone"):
        lines.append(f"语气：{persona['tone']}")
    if persona.get("catchphrases"):
        lines.append("口头禅：" + "；".join(persona["catchphrases"]))
    if persona.get("notes"):
        lines.append(f"补充说明：{persona['notes']}")
    lines += ["", "【作者这一轮说的话】", user_message, "", "【原回复】", original]
    return "\n".join(lines)


@cache
def _event_class() -> Any:
    """pydantic-ai 自己的 CUSTOM 事件（同 `auto_retry._event_class`）：AG-UI 那一层把 `to_payload()` 原样放进 `value`。只造一次：同一个名字只许登记一回。"""
    from pydantic_ai.messages import CustomEvent

    @dataclass(kw_only=True)
    class PersonaEvent(CustomEvent, name=PERSONA_EVENT):
        payload: dict[str, Any] = field(default_factory=dict)

        def to_payload(self) -> Any:
            return self.payload

    return PersonaEvent


def event(payload: dict[str, Any]) -> Any:
    return _event_class()(payload=payload)


@dataclass
class PersonaRound:
    """这一轮的人设（开跑那一刻取的那一份，`active_persona`）和改写要用的几样。主请求的回复文字由事件流那一层交过来（`take_text`），不推给前端。"""

    persona: dict[str, Any]
    model: Any
    user_message: str
    package: str
    thread_id: str
    round_id: str
    selection: Mapping[str, Any]
    # 主请求这一轮的回复文字，一块（AG-UI 的一条消息）一段，按先后。
    pieces: list[str] = field(default_factory=list)
    # 改写那一次正在流的那一条（`settings.live_stream_sink` 交过来的）：停在半路时拿它那时的用量。
    streaming: Any | None = None

    def take_text(self, text: str, *, new: bool) -> None:
        if new or not self.pieces:
            self.pieces.append("")
        self.pieces[-1] += text

    def original(self) -> str:
        """原回复：这一轮所有回复文字按先后拼起来（一块一段，块与块之间空一行）。"""
        return "\n\n".join(one.strip() for one in self.pieces if one.strip())

    def waiting(self) -> Any:
        """开跑那一下：这一轮的回复按人设生成，主请求的回复文字不会以 TEXT_MESSAGE 推过来。"""
        return event({"phase": "waiting", "personaId": self.persona["id"], "personaName": self.persona["name"]})

    def skipped(self) -> Any:
        """不改写的这一轮（没有回复文字、主请求出错了）：前端照原回复显示。不落库。"""
        original = self.original()
        return event({"phase": "done", "personaId": self.persona["id"], "name": self.persona["name"], "status": SKIPPED,
                      "text": original, "originalText": original, "message": None, "usage": None})

    def _usage(self, responses: Sequence[Any], elapsed_ms: int) -> dict[str, Any]:
        from pydantic_ai.messages import ModelResponse

        from .collab import round_token_usage

        got = [one for one in responses if isinstance(one, ModelResponse)]
        if not got and self.streaming is not None:
            got = [ModelResponse(parts=[], usage=self.streaming.usage)]
        tokens = round_token_usage(got)
        return {"profileName": self.selection.get("profileName"), "model": self.selection.get("model"),
                "inputTokens": tokens["inputTokens"], "outputTokens": tokens["outputTokens"],
                "cacheReadTokens": tokens["cacheReadTokens"], "cacheWriteTokens": tokens["cacheWriteTokens"],
                "elapsedMs": elapsed_ms}

    def _record(self, status: str, rewritten: str, original: str, usage: dict[str, Any]) -> dict[str, Any]:
        from .collab import save_round_persona

        return save_round_persona(self.package, thread_id=self.thread_id, round_id=self.round_id, persona_id=self.persona["id"],
                                  name=self.persona["name"], status=status, rewritten_text=rewritten, original_text=original,
                                  usage=usage)

    async def rewrite(self) -> AsyncIterator[Any]:
        """主请求跑完以后的改写那一次（事件流在 RUN_FINISHED 之前接着推）：writing → delta…… → done。不挂工具、输出是文字。

        服务商出错（`settings.with_auto_retry` 那一套照用：重试那一下的提示由事件流那一层的旁路推出去，`source` 是 persona）、超时、交回来是空的：
        `failed`；引文守卫没过：`quote_changed`；这两种显示原回复。作者停在这一下（连接断了）：记 `failed`，`CancelledError` 照抛。"""
        from pydantic_ai import Agent

        from .organizer import model_settings

        original = self.original()
        if not original:
            yield self.skipped()
            return
        yield event({"phase": "writing"})
        writer = Agent(self.model, instructions=REWRITE_INSTRUCTIONS, output_type=str, retries=0)
        # 用的是这一轮的对话模型：这一次真发出去的思考深度不记进对话那一轮的 `round_model`（同 `writer.stream_prose`）。
        efforts = self.model.__dict__.setdefault("sent_efforts", []) if hasattr(self.model, "__dict__") else None
        sent_before = len(efforts) if efforts is not None else 0
        started = time.monotonic()
        pieces: list[str] = []
        responses: list[Any] = []
        status = FAILED
        try:
            with settings_module.live_stream_sink(lambda streamed: setattr(self, "streaming", streamed)):
                async with contextlib.AsyncExitStack() as stack:
                    async with asyncio.timeout(IDLE_TIMEOUT_SECONDS):
                        result = await stack.enter_async_context(writer.run_stream(
                            rewrite_prompt(self.persona, self.user_message, original), model_settings=model_settings(REWRITE_EFFORT)))
                    chunks = result.stream_text(delta=True, debounce_by=None).__aiter__()
                    while True:
                        try:
                            async with asyncio.timeout(IDLE_TIMEOUT_SECONDS):
                                delta = await anext(chunks)
                        except StopAsyncIteration:
                            break
                        pieces.append(delta)
                        yield event({"phase": "delta", "delta": delta})
                    responses = list(result.new_messages())
            rewritten = "".join(pieces).strip()
            status = (FAILED if not rewritten else QUOTE_CHANGED if missing_quotes(original, rewritten) else OK)
        except asyncio.CancelledError:
            self._finish(efforts, sent_before)
            self._record(FAILED, "".join(pieces).strip(), original, self._usage(responses, _ms(started)))
            raise
        except Exception as error:  # noqa: BLE001 —— 服务商报的错、超时、回得不合格的，一律当没生成出来、显示原回复
            from .run_errors import run_error_code

            _LOG.warning("persona rewrite failed: thread=%s round=%s code=%s error=%s", self.thread_id, self.round_id,
                         run_error_code(error), type(error).__name__)
            status = FAILED
        self._finish(efforts, sent_before)
        view = self._record(status, "".join(pieces).strip(), original, self._usage(responses, _ms(started)))
        yield event({"phase": "done", **view})

    @staticmethod
    def _finish(efforts: list[Any] | None, sent_before: int) -> None:
        if efforts is not None:
            del efforts[sent_before:]


def _ms(started: float) -> int:
    return round((time.monotonic() - started) * 1000)


def persona_round(*, model: Any, user_message: str, package: str, thread_id: str, round_id: str,
                  selection: Mapping[str, Any]) -> PersonaRound | None:
    """开跑那一刻取一次人设：没开、没选就是 `None`（这一轮照没有这个功能走）。"""
    persona = active_persona()
    if persona is None:
        return None
    return PersonaRound(persona=persona, model=model, user_message=user_message, package=package, thread_id=thread_id,
                        round_id=round_id, selection=selection)


def round_view(row: Mapping[str, Any] | None) -> dict[str, Any] | None:
    """读一轮时那一格（`collab.round_persona` 一行 → 合同 `round`）：显示用的字（改写成了是改写的，不然是原回复）、人设名字、原回复、状态、上屏那一句、用量。"""
    if row is None:
        return None
    status = str(row["status"])
    original = str(row["original_text"])
    return {
        "personaId": row["persona_id"], "name": row["name"], "status": status,
        "text": str(row["rewritten_text"]) if status == OK else original,
        "originalText": original, "message": STATUS_MESSAGES.get(status),
        "usage": {"profileName": row["profile_name"], "model": row["model"],
                  "inputTokens": row["input_tokens"], "outputTokens": row["output_tokens"],
                  "cacheReadTokens": row["cache_read_tokens"], "cacheWriteTokens": row["cache_write_tokens"],
                  "elapsedMs": row["elapsed_ms"]},
    }
