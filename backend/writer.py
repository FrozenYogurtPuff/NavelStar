"""交接写正文（作者 10-26 认了 `docs/调研-正文模型与交接-20261026.md` 第六节第 1 步，又改了第九、十节；单子 order-be-writer-model）。

分两段（作者 10-26 再改：「首先打磨并呈现handoff，可以多轮细化修改，用户可以查看和编辑；接着调用正文模型进行正文撰写」）：对话模型用 `draft_handoff`
（`agent.draft_handoff_tool`）起草 / 改交接单（交接单那几格 + 交接笔记，存进 `handoff_store`，不调正文模型）；作者看、改、批准；批准那一轮
`agent.write_prose_tool`（屏幕上叫「交给正文模型写」）用存下的那一版原样写。这里管两段共用的几样：

1. **先查，一个请求都不发**（`check_fields` + `check_spot`，起草、作者改、批准之后调正文模型之前各查一遍）：交接笔记写了没有、写的位置对不对（段号 +
   `head`，同 `propose_text_change`；新的一章同 `propose_chapter` 的 add）、要照应的前文在不在、这一处锁没锁（同 `locks.check_proposal`）。正文模型能不能用
   （`choose_writer`：选了却用不了就回那句话，**不悄悄换成对话模型**）批准那一轮查。不行就回一句人话，不花钱。段号、`head` 只在起草（对话模型自己数的段号）
   和改「写在哪」那一下核死；之后书改了对不上的不拦，对着现在的书放（`placed_on_book`，单子 order-be-writer-auto-resolve）。
2. **拼交接包**（`build_package`）：调研报告第三节那张表，**不变的在前、会变的在后**——说明、写法要点、「文字层与 AI 味」放进 system（三样换书都不变，
   接连交好几次时进得了正文模型自己的缓存）；守则、开场清单（批准那一轮的）、写的位置前后、要照应的前文、说话的样子、交接单、交接笔记、作者起草到批准
   那几轮的原话放进那一条 user。正文一律现读、叠上这条对话里还没采纳的提议（`agent_tools._merged_work`）：分几块写，后一块看得见前一块。
3. **调正文模型**：选了就用它（`settings.writer_selection` + `settings.build_model`，思考深度那一格照 `organizer.model_settings` 发）；**没选就用这一轮的
   对话模型**（作者 10-26：「没有定义正文模型的时候，使用同一个模型，也建议使用相同的handoff方法」），同一个模型对象、同一档思考深度。不带工具，
   输出是文字，流式收（`stream_prose`）。`write_prose` 是 `async` 的：作者点停止、连接断了，这一次请求跟着取消。
4. **回来的文字**（`clean_prose`）：去掉首尾空白、段与段之间的空行，第一行像开场白的去掉，行首照抄进来的段号标记摘掉；剩下是空的算出错。

每一轮开场那一段里这条对话还待批准的交接单原样（`pending_text`）：对话模型看得到作者改过的字。

**用量另记**（`WriterTally`）：这一轮交接了几次、正文模型的四样 token、花了多久，存进 `collab.round_writer`；进行中那一行（`agent.LIVE_USAGE_EVENT`）
带 `writer` 那一格。对话模型自己的 `usage` 不算它（TPS 混两个模型没意义）。

**日志**：只记数（这一轮、这一次交接、交接包多少字、写回多少字、几秒）和打过码的错误类型；交接包里的正文、作者的话、密钥都不进日志。
"""
from __future__ import annotations

import logging
import re
import time
from collections.abc import Awaitable, Callable, Collection, Mapping, Sequence
from dataclasses import dataclass, field, replace
from difflib import SequenceMatcher
from typing import Any

from . import settings as _settings
from .agent_tools import (
    PARAGRAPH_MARKER,
    PARAGRAPH_TEXTS,
    TEXT_PROPOSAL_HEAD_LENGTH,
    TextAddress,
    _addressable_paragraphs,
    _merged_work,
    chapter_add_title,
    head_matches,
    mark_paragraph,
    numbered_text,
    propose_chapter_add,
    propose_text_change,
    text_address,
    without_marker,
)
from .change_set import InvalidTarget
from .collab import round_token_usage
from .handoff_store import TARGET_TEXT
from .rule_scopes import rule_is_ticked, rule_line, rule_scope
from .run_errors import (
    CONTEXT_TOO_LONG,
    EMPTY_REPLY,
    PROVIDER_AUTH,
    PROVIDER_NOT_FOUND,
    PROVIDER_RATE_LIMIT,
    PROVIDER_UNAVAILABLE,
    run_error_code,
)
from .skills import read_skill
from .story_position import StoryClock, StoryCut
from .style_examples import find_style_examples

_LOG = logging.getLogger("uvicorn.error")

# 写的位置前后取多少（单子：数由 be 定、写进报告）。调研报告第三节量的「上一章结尾、要照应的那几段原文」是 40 段约 1,100 字：前面最多 30 段、
# 后面最多 10 段；段落长的书按字数截（前 3,000、后 1,000 字，离写的位置近的先留，至少留一段）。插在这一章开头几段（前面不到 30 段）时，
# 再带上一章最后 10 段（最多 1,500 字）：动笔前要读上一章结尾（「续写与改写」的「动笔前」）。
AROUND_BEFORE_PARAGRAPHS = 30
AROUND_BEFORE_CHARS = 3_000
AROUND_AFTER_PARAGRAPHS = 10
AROUND_AFTER_CHARS = 1_000
PREVIOUS_TAIL_PARAGRAPHS = 10
PREVIOUS_TAIL_CHARS = 1_500
# 要照应的前文：最多几处、每处最多多少字（多的截掉、写明）。
REFS_LIMIT = 5
REF_CHARS = 3_000
# 说话的样子：`characters` 里的人一共最多几条（单子：be 定）。调研报告第三节估的是 3 条 1,000–2,000 字。每人先给一条，轮着来。
STYLE_EXAMPLES_LIMIT = 3

# 交接包各块，屏幕上的词（回给对话模型的 `package` 那一格、过程那一栏用的就是这几个名字）。
INSTRUCTIONS_LABEL = "给正文模型的说明"
SKILL_LABEL = "写法要点"
TEXT_LAYER_LABEL = "文字层与 AI 味"
RULES_LABEL = "写正文的守则"
OPENING_LABEL = "这一轮的开场清单"
AROUND_LABEL = "写的位置前后"
REFS_LABEL = "要照应的前文"
STYLE_LABEL = "说话的样子"
FORM_LABEL = "交接单"
NOTES_LABEL = "交接笔记"
# 作者 10-26 再改：交接包里的「作者这一轮的原话」换成这张交接单起草到批准那几轮作者的原话，原样。
AUTHOR_LABEL = "作者的原话"
AUTHOR_WORD_KINDS = {"draft": "起草那一轮", "approve": "批准那一轮"}

# 交接单「写在哪」那三种（`draft_handoff` 的 action，工具说明和「action 无效」那一句都从它出）。
ACTIONS: dict[str, str] = {
    "insert_after": f"要填 chapter_id、after_paragraph、head；after_paragraph 为 0 表示插在最前，head 是第 after_paragraph 段开头 {TEXT_PROPOSAL_HEAD_LENGTH} 个字，为 0 时给空串",
    "replace_range": f"要填 chapter_id、from_paragraph、to_paragraph、head；段号 1 起、含两端，head 是第 from_paragraph 段开头 {TEXT_PROPOSAL_HEAD_LENGTH} 个字",
    "new_chapter": "要填 title；不填 chapter_id；volume_id、after_id 定落点，after_id 为空排在卷首",
}
NO_NOTES = (
    "交接笔记没写：notes.approach 写这一段怎么写，notes.details 至少写一条要保持一致的细节（人物此刻的状态、彼此怎么叫对方、物件和位置、时间天气、"
    "前文写过的事实、埋着的伏笔）。正文模型只看得到交接包，看不到对话和你读过的东西；先把笔记写好。"
)

# 写法要点：「续写与改写」`SKILL.md` 里管写正文的那六节，按标题取（标题开头对上就算：「写之前先定这一段的目的（宝剑）」），从技能文件现读、
# 不另抄一份——作者改了技能文件就跟着变。作者自己那份（`data/skills`）同名时读作者那份，同 `read_skill`。
SKILL_NAME = "续写与改写"
SKILL_SECTIONS = ("态度", "写之前先定这一段的目的", "总原则", "别写出 AI 味", "三种活怎么做", "自检")
TEXT_LAYER_PATH = "refs/文字层与AI味.md"

INSTRUCTIONS = """你是这本小说的正文写手。对话那一头的写作助手已经读过书、和作者商量过，把这一段要写什么写在了下面的交接单和交接笔记里；你只负责把这一段正文写出来。

规矩：
- 只写正文本身：不加开场白（「好的」「以下是」之类），不加标题、说明、总结、批注，不复述交接单。
- 一个换行就是一段：段与段之间只用一个换行，不空行，不用 Markdown 符号。
- 照交接单和交接笔记写：要完成的、视点、出场的人、大约多少字、不许写的，一样不落；笔记里的「写法」「要保持一致的细节」化进动作、对白和场景（不照抄笔记原话）。交接单、交接笔记、设定和前文里没有的人、设定、走向，一律不加。
- 拿不准的照交接单和交接笔记写，不自己定；笔记里「拿不准的」那几条，挑最稳妥、最不改动前文的写法，不替作者拍板。
- 学作者的文风：句式、用词、段落长短、人称、叙述距离照前文和「说话的样子」来，不换成你的；样子只是参照，不照抄原句。
- 照下面的「写法要点」和「文字层与 AI 味」写。
- 前后连续性要对上：物件此刻在谁手里、是什么样，时间词（「今天/昨天/两天前」等）和前文的时间点，数字和账目，人物此刻的伤势体力与能力掌握程度，都要和交接笔记、所附前文一致。
- 此刻之后才发生的事，不写成已经发生。
- 「写的位置前后」「要照应的前文」里每段行首的 [12] 这样的是段号，只是给你认位置的，不是正文，写的时候不带。
- 写完就停，不写「未完待续」。"""

# 回来的文字第一行像开场白的去掉（单子：规则由 be 定、写进报告）：只看第一行，而且只去这一行；带引号的不算（那是对白）。
# - 冒号收尾、40 字以内的（「以下是续写的正文：」「好的，按交接单写如下：」）；
# - 以下面这几个词开头、40 字以内的（「好的。」「明白，开始写。」「以下是第三段」）。
PREAMBLE_MAX = 40
PREAMBLE_STARTS = ("好的", "好，", "好。", "明白", "收到", "当然", "以下是", "下面是", "这是", "遵照", "按照交接", "根据交接")
_QUOTES = "「」『』“”\"'‘’"
_BLANK_LINES = re.compile(r"\n(?:[\t ]*\n)+")

# 回给对话模型的话（单子：照 `run_errors` 的说法，主语写「正文模型」）。键同 `run_errors`，外加这里自己认的几样。
EMPTY_PROSE = "empty_prose"
MODEL_MISSING = "writer_model_missing"
UNKNOWN = "unknown"
ERROR_SENTENCES: dict[str, str] = {
    EMPTY_REPLY: "正文模型没有交回内容。",
    CONTEXT_TOO_LONG: "交给正文模型的超过了它能接受的长度：少附几处要照应的前文、把交接笔记写短一点，或者换一个长上下文的正文模型。",
    PROVIDER_AUTH: "服务商拒绝了正文模型的请求：密钥可能不对、过期，或这个模型没开通。请前往「设置 · 模型」检查正文模型。",
    PROVIDER_NOT_FOUND: "服务商找不到这个正文模型：模型名可能不对，或者这个接口没开通它。请前往「设置 · 模型」检查正文模型。",
    PROVIDER_RATE_LIMIT: "正文模型的请求太频繁或额度用完了，稍等再试。",
    PROVIDER_UNAVAILABLE: "正文模型的服务商那边出错或超时了，稍后再试。",
    EMPTY_PROSE: "正文模型交回来的只有开场白、没有正文。",
    MODEL_MISSING: "正文模型所在的档案没填地址。",
    UNKNOWN: "交给正文模型写的时候出错了。",
}
# 作者看得到（交接单上的 `lastError`）：说屏幕上的「提议列表」（~~「记进清单」~~，作者 10-28：「看不懂，不是人话，改」）。
NOT_WRITTEN = "这一段没写，也没加入提议列表。"


def error_sentence(code: str) -> str:
    return ERROR_SENTENCES.get(code, ERROR_SENTENCES[UNKNOWN])


def error_code(error: BaseException) -> str:
    """这一次的错认成哪一类：先照「出错说人话」（`run_error_code`），认不出的是 `unknown`。"""
    code = run_error_code(error)
    if code is not None:
        return code
    if isinstance(error, WriterModelMissing):
        return MODEL_MISSING
    return UNKNOWN


class WriterModelMissing(Exception):
    """正文模型那一档没填地址（`settings.build_model` 回 `None`）。"""


# ---------------------------------------------------------------------------
# 交接给谁
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class WriterChoice:
    """这一次交接给哪个模型写。`uses_chat_model`：没选正文模型，用的是这一轮的对话模型（作者 10-26 改）。"""

    model: Any
    effort: str | None
    profile_name: str | None
    model_name: str | None
    uses_chat_model: bool
    api_key: str = ""


def choose_writer(chat_model: Any, chat_selection: Mapping[str, Any] | None) -> WriterChoice:
    """选了正文模型就是它（档案删了 / 停用了 / 模型没勾抛 `settings.ModelUnavailableError`，**不退回对话模型**）；没选就是这一轮的对话模型：
    同一个模型对象（同档案、同模型、同一份「这一家不认哪一档」的记忆），思考深度是这一轮要发的那一档（`chat_selection`，同 `round_model` 记的）。"""
    selected = _settings.writer_selection()
    if selected is None:
        chosen = dict(chat_selection or {})
        effort = chosen.get("reasoningEffort")
        name = chosen.get("model") or getattr(chat_model, "model_name", None)
        key = getattr(getattr(chat_model, "client", None), "api_key", None)
        return WriterChoice(chat_model, effort if isinstance(effort, str) else None, chosen.get("profileName"),
                            name if isinstance(name, str) else None, True, key if isinstance(key, str) else "")
    provider, model_name, effort = selected
    # 正文模型也是「临时出错自动重试一次」那几路之一（`auto_retry`，作者 11-11）；整理索引不是。
    model = _settings.with_auto_retry(_settings.build_model(provider, model_name))
    if model is None:
        raise WriterModelMissing("writer profile has no base url")
    key = provider.get("apiKey")
    return WriterChoice(model, effort, str(provider.get("name", "")) or None, model_name, False, key if isinstance(key, str) else "")


# ---------------------------------------------------------------------------
# 用量（这一轮的 `writer` 那一格、进行中那一行）
# ---------------------------------------------------------------------------


@dataclass
class WriterTally:
    """这一轮交接写正文用了多少（几次交接加总）。没交接过（`calls == 0`、也没在写）的轮：回包、进行中那一行都是 `null`。

    - `responses`：正文模型每一次的回复（`ModelResponse`），四样 token 照 `collab.round_token_usage` 算，口径同 `usage`（`None` = 不知道）。停掉、出错的
      那一次照样算一次：流到一半就停的，记下那时服务商已经给了的用量。
    - 进行中：`writing` 正在写；`chars` 是这一次已经收到的字；`streaming` 是这一次正在流的那一条（`settings.live_stream_sink` 交过来的，读服务商
      中途给的输出数）。
    """

    calls: int = 0
    profile_name: str | None = None
    model: str | None = None
    reasoning_effort: str | None = None
    uses_chat_model: bool = False
    elapsed_ms: int = 0
    responses: list[Any] = field(default_factory=list)
    # 写完了的那几次里服务商一个输出数都没报的：按收到的字估的输出 token（只给进行中那一行；进库的只有真数），有过一次就记 `estimated`。
    estimated: bool = False
    estimated_output: int = 0
    writing: bool = False
    chars: int = 0
    streaming: Any | None = None
    # 最近这一次交接写回来的正文是不是没写完（AITRUST 第 2 条，`stream_prose`）：`length` / `content_filter`，写完了是 `None`。
    last_cut: str | None = None

    def start(self, choice: WriterChoice) -> None:
        self.calls += 1
        self.profile_name, self.model = choice.profile_name, choice.model_name
        self.reasoning_effort, self.uses_chat_model = choice.effort, choice.uses_chat_model
        self.writing, self.chars, self.streaming = True, 0, None

    def finish(self, responses: Sequence[Any], elapsed_ms: int) -> None:
        """这一次交接收尾（写完、出错、停掉都走这里）：回复并进来；没有回复（停在半路）就拿正在流的那一条那时的用量顶上。"""
        from pydantic_ai.messages import ModelResponse

        got = [one for one in responses if isinstance(one, ModelResponse)]
        if not got and self.streaming is not None:
            got = [ModelResponse(parts=[], usage=self.streaming.usage)]
        reported = sum(int(one.usage.output_tokens or 0) for one in got)
        if not reported and self.chars:
            # 服务商一个输出数都没报：按字估的那一份记下（只给进行中那一行），记一笔「是估的」。
            self.estimated = True
            self.estimated_output += round(self.chars * _estimate_ratio())
        self.responses.extend(got)
        self.elapsed_ms += elapsed_ms
        self.writing, self.streaming = False, None

    def _done_output(self) -> int | None:
        tokens = round_token_usage(self.responses)["outputTokens"]
        if tokens is None and not self.estimated_output:
            return None
        return int(tokens or 0) + self.estimated_output

    def live_view(self) -> dict[str, Any] | None:
        """进行中那一行的 `writer`：`{profileName, model, usesChatModel, writing, chars, outputTokens, outputEstimated}`；没交接过是 `None`。

        `outputTokens`：写完的那几次的真数（没报的按字估）加上正在写的这一次——服务商流里给了、追得上已经收到的字就用真数，追不上就按字估，
        这时 `outputEstimated` 是 `True`（同 `agent.live_round_usage`）。"""
        if not self.calls:
            return None
        output = self._done_output()
        estimated = self.estimated
        if self.writing:
            reported = int(getattr(getattr(self.streaming, "usage", None), "output_tokens", 0) or 0)
            guess = round(self.chars * _estimate_ratio())
            current = max(reported, guess)
            estimated = estimated or current > reported
            output = (output or 0) + current
        return {
            "profileName": self.profile_name, "model": self.model, "usesChatModel": self.uses_chat_model,
            "writing": self.writing, "chars": self.chars, "outputTokens": output, "outputEstimated": estimated,
        }

    def record(self) -> dict[str, Any] | None:
        """这一轮存进 `collab.round_writer` 的那一行（形状同回包里的 `writer`）；没交接过是 `None`。"""
        if not self.calls:
            return None
        # 进库的只有服务商报的真数（`None` = 不知道，同 `usage`）；按字估的那一份不进。
        tokens = round_token_usage(self.responses)
        return {
            "profileName": self.profile_name, "model": self.model, "reasoningEffort": self.reasoning_effort,
            "usesChatModel": self.uses_chat_model, "calls": self.calls,
            "inputTokens": tokens["inputTokens"], "outputTokens": tokens["outputTokens"],
            "cacheReadTokens": tokens["cacheReadTokens"], "cacheWriteTokens": tokens["cacheWriteTokens"],
            "elapsedMs": self.elapsed_ms,
        }


def _estimate_ratio() -> float:
    from .agent import ESTIMATE_TOKENS_PER_CHAR

    return ESTIMATE_TOKENS_PER_CHAR


# ---------------------------------------------------------------------------
# 交接单
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Handoff:
    """对话模型填的交接单（`write_prose` 的参数，已经核过形状）。段号同 `propose_text_change`（1 起）；`refs` 的区间同 `read_chapter`（0 起、左闭右开）。
    `target_text` 是后端自己留的底（`target_text()`，不是模型给的参数）：没留过（新的一章、这一格加上之前起草的）是 `None`。"""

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
    characters: tuple[str, ...]
    length: int | None
    avoid: tuple[str, ...]
    refs: tuple[tuple[str, int, int], ...]
    approach: str
    details: tuple[str, ...]
    open_questions: tuple[str, ...]
    rationale: str
    target_text: tuple[str, ...] | None = None


# 交接单在库里、接口里的样子（`handoff_store`，单子第 5 条的 `handoff` 那一格）：参数名原样，snake_case。
FIELDS = ("action", "chapter_id", "after_paragraph", "from_paragraph", "to_paragraph", "head", "volume_id", "after_id", "title",
          "goal", "viewpoint", "characters", "length", "avoid", "refs", "notes", "rationale")


def handoff_dict(handoff: Handoff) -> dict[str, Any]:
    return {
        "action": handoff.action, "chapter_id": handoff.chapter_id, "after_paragraph": handoff.after_paragraph,
        "from_paragraph": handoff.from_paragraph, "to_paragraph": handoff.to_paragraph, "head": handoff.head,
        "volume_id": handoff.volume_id, "after_id": handoff.after_id, "title": handoff.title, "goal": handoff.goal,
        "viewpoint": handoff.viewpoint, "characters": list(handoff.characters), "length": handoff.length, "avoid": list(handoff.avoid),
        "refs": [{"chapter_id": chapter_id, "paragraph_start": start, "paragraph_end": end} for chapter_id, start, end in handoff.refs],
        "notes": {"approach": handoff.approach, "details": list(handoff.details), "open_questions": list(handoff.open_questions)},
        "rationale": handoff.rationale,
    }


def handoff_from_dict(value: Mapping[str, Any]) -> Handoff:
    """库里那一份（或者接口收的那一份，已经核过形状）变回 `Handoff`。空串当没填，同 `draft_handoff` 收参数时。"""
    def text(key: str) -> str | None:
        raw = value.get(key)
        return raw if isinstance(raw, str) and raw else None

    raw_notes = value.get("notes")
    notes: Mapping[str, Any] = raw_notes if isinstance(raw_notes, Mapping) else {}
    refs = value.get("refs") or []
    target = value.get(TARGET_TEXT)
    return Handoff(
        action=str(value.get("action") or ""), chapter_id=text("chapter_id"), after_paragraph=value.get("after_paragraph"),
        from_paragraph=value.get("from_paragraph"), to_paragraph=value.get("to_paragraph"),
        head=value.get("head") if isinstance(value.get("head"), str) else None,
        volume_id=text("volume_id"), after_id=text("after_id"), title=text("title"), goal=str(value.get("goal") or ""),
        viewpoint=text("viewpoint"), characters=tuple(str(one) for one in value.get("characters") or ()),
        length=value.get("length"), avoid=tuple(str(one) for one in value.get("avoid") or ()),
        refs=tuple((str(one["chapter_id"]), int(one["paragraph_start"]), int(one["paragraph_end"])) for one in refs),
        approach=str(notes.get("approach") or ""), details=tuple(str(one) for one in notes.get("details") or ()),
        open_questions=tuple(str(one) for one in notes.get("open_questions") or ()), rationale=str(value.get("rationale") or ""),
        target_text=tuple(str(one) for one in target) if isinstance(target, list) else None,
    )


def stored_sheet(handoff: Handoff, target: Sequence[str] | None) -> dict[str, Any]:
    """存进交接单的那一份：那几格（`handoff_dict`，同模型给的参数）加上留底（`handoff_store.TARGET_TEXT`，没有就不带这一格）。"""
    body = handoff_dict(handoff)
    if target is not None:
        body[TARGET_TEXT] = list(target)
    return body


def _merged_paragraphs(package: str, thread_id: str, chapter_id: str) -> list[str] | None:
    """这一章叠上这条对话里还没采纳的提议以后的段（read_chapter 给的那一份，段号核对也核它）；章找不到是 `None`。"""
    from .storage import load_work

    merged, _ = _merged_work(load_work(package), package, thread_id)
    chapter = next((one for one in merged.get("chapters") or [] if one.get("id") == chapter_id), None)
    return None if chapter is None else _addressable_paragraphs(str(chapter.get("text", "")))


def target_text(package: str, thread_id: str, handoff: Handoff) -> list[str] | None:
    """留底（单子 order-be-writer-auto-resolve）：写在哪那几段此刻的原文，叠着这条对话里还没采纳的提议（同 read_chapter）。insert_after N 是第 N 段
    （插在最前是空的），replace_range a–b 是第 a 到 b 段；新的一章、章找不到是 `None`。起草、改「写在哪」那一下核过位置以后记，之后书改了靠它分清
    那一段是挪了、改了还是删了（`placed_on_book`）。"""
    if handoff.action not in ("insert_after", "replace_range") or not handoff.chapter_id:
        return None
    paragraphs = _merged_paragraphs(package, thread_id, handoff.chapter_id)
    if paragraphs is None:
        return None
    if handoff.action == "insert_after":
        after = int(handoff.after_paragraph or 0)
        return paragraphs[after - 1:after] if after > 0 else []
    return paragraphs[int(handoff.from_paragraph or 1) - 1:int(handoff.to_paragraph or 0)]


def same_spot(one: Handoff, other: Handoff) -> bool:
    """写在哪那几格（章、段号、head）一样不一样：作者 PATCH 时没动它们，就照旧不核死段号、留底照旧（改了才重核、重记）。"""
    keys = ("action", "chapter_id", "after_paragraph", "from_paragraph", "to_paragraph", "head")
    return all(getattr(one, key) == getattr(other, key) for key in keys)


def check_fields(handoff: Handoff) -> dict[str, str] | None:
    """交接单那几格自己对不对（不碰书）：写在哪认得出、goal 写了、交接笔记写了。不对回报错那一格，对了是 `None`。"""
    if handoff.action not in ACTIONS:
        listed = "；".join(f"{name}（{need}）" for name, need in ACTIONS.items())
        return {"error": "invalid_target", "message": f"写在哪的 action 无效：「{handoff.action}」不认识。合法的只有这几种，括号里是各自要填的参数：{listed}"}
    if not handoff.goal.strip():
        return {"error": "invalid_target", "message": "goal 要写这一段要完成什么（几个信息团、几拍、情绪怎么起落、收在哪）。"}
    if missing_notes(handoff):
        return {"error": "missing_notes", "message": NO_NOTES}
    return None


# 交接单上存给作者看的那一句（`lastError`，卡上「正文写好了，没加入提议列表：…」「上一次没写成：…」；单子 order-be-keep-unrecorded-prose-fix1；
# ~~「记不进去」~~ 作者 10-28 起说「加不进提议列表」，照屏幕上那颗「加入提议列表」）。回给
# 对话模型的那几句照旧（「和你给的『…』不一样，先重读这一章」那种是对 AI 说的），这里换成作者口吻：不带「你」、不叫谁重读。认得出的几种照情形说；
# 别的本来就是说给人听的（服务商出错、停掉、正文模型用不了……）原样；剩下带「你」「重读」的换成一句通用的。认的是这几处的原句：
# `agent_tools._paragraph_address_target`（段号核对）、`locks.LockState.message` / `GLOBAL_LOCK_MESSAGE` / `unmapped_text_lock_message`（锁）、
# `agent_tools.marked_prose_message`（段号标记）、`agent_tools._text_chapter`（章没了）、`check_refs`、`check_fields`。改了那几句，这里跟着改
# （`test_unrecorded_prose.py` 那几条照真走一遍，认不出就落到通用那一句、测试红）。段号对不上、段数不够、段号标记那几句以后正文模型那一路基本不会出了
# （对着现在的书放、标记摘掉再记，单子 order-be-writer-auto-resolve），留着：旧交接单上存着的、开写之前形状不对的，照旧认得。
MARKED_REASON = "正文里有几行开头带着段号标记，加不进提议列表。"
_HEAD_CHANGED = re.compile(r"第 (\d+) 段现在开头是『")
_TOO_FEW = re.compile(r"这一章只有 (\d+) 段")
_LOCKED_INSIDE = re.compile(r"『(.+?)』在作者锁定（定版）的『(.+?)』里")
_LOCKED = re.compile(r"『(.+?)』已经由作者锁定")
_REF_WRONG = re.compile(r"refs 第 (\d+) 处")
_FIELDS = ("写在哪的 action 无效", "goal 要写", NO_NOTES)


def author_reason(message: str, *, written: bool) -> str:
    """回给对话模型的那一句 → 交接单上给作者看的那一句。`written`：正文写好了、是加入提议列表那一步没成（「写的这段时间」「加不进提议列表」）；不是的话是
    开写之前那一道核对没过（「没写」）。"""
    tail = "加不进提议列表。" if written else "没写。"
    if (found := _HEAD_CHANGED.match(message)) is not None:
        return f"写的这段时间，第 {found[1]} 段改过了，位置对不上。" if written else f"第 {found[1]} 段改过了，位置对不上，没写。"
    if (found := _TOO_FEW.match(message)) is not None:
        return f"那一章现在只有 {found[1]} 段，位置对不上。"
    if message.startswith("这一章的段落范围倒置了"):
        return "交接单上写的段落范围前后倒了，位置对不上。"
    if (found := _LOCKED_INSIDE.match(message)) is not None:
        return f"那一处锁着（在『{found[2]}』里）。"
    if (found := _LOCKED.match(message)) is not None:
        return f"那一处锁着（『{found[1]}』）。"
    if message.startswith("只读锁定中"):
        return f"只读锁定中，{tail}"
    if "开头是段号标记" in message:
        return MARKED_REASON
    if message.startswith("找不到章节"):
        return f"要写进的那一章找不到了，{tail}"
    if (found := _REF_WRONG.match(message)) is not None:
        return f"要照应的前文第 {found[1]} 处对不上了（那一章改过了），没写。"
    if message.startswith(_FIELDS):
        return "交接单上有几格不全，没开写。"
    if "你" in message or "重读" in message:
        return f"书里那一处和交接单对不上了，{tail}"
    return message


# 正文模型写好的那一段，写在哪和书对不上时（单子 order-be-writer-auto-resolve；作者 10-28：「冲突自动解决，有问题的话，提议的时候直接忽视掉，直接覆盖
# 原文如何呢。用户可以在diff界面自己发现有差异的。」又说：「段落已经被删掉当然不是放到章末，而是插入到该段，让其它段落整体后移」）：~~退回、正文留在
# 交接单上~~ 不退回，对着现在的书放（`placed_on_book`），提议的理由末尾加一句给作者看（字是作者定的）。锁着、章没了、只读照旧挡。对话模型自己调
# `propose_text_change`、起草交接单（`draft_handoff`）那一下照旧核死 head：那是防它数错段号。
#
# 只看第 N 段（insert_after N）/ 第 a 段（replace_range a–b），按先后判：
# - **挪了**：起草时留的底（`target_text`；没留过的旧交接单用 head 找）在这一章里恰好另一段 k 有一处 → 跟着它走（插在第 k 段后 / 从第 k 段起换同样段数）；
# - **改了**：没找到，第 N 段还在、和留底的还像（`SIMILAR_RATIO`；没留底的不比，当它改了）→ 按段号覆盖；
# - **删了**：没找到也不像，或者这一章已经不到 N 段 → 插回原来的位置（第 N−1 段后面，段数不够就是章末），replace 也不删任何一段，后面的整体后移。
# 第 a 段没动、是这一章不到 b 段了：换到最后一段为止（`SHORTENED_NOTE`，这一句是 be 照作者那几句的口气补的）。
# 段号、head 都对得上的 replace_range 也拿整份留底逐段比第 a 到 b 段（`_changed_inside`，作者 11-03 定 D-1）：中间有一段改过，照「改了」那一支按段号
# 覆盖、加 `CHANGED_NOTE`（说改过的第一段）。
SIMILAR_RATIO = 0.5
MOVED_NOTE = "原第 {old} 段现为第 {new} 段，请注意核对。"
CHANGED_NOTE = "第 {old} 段此前已改动，请注意核对。"
DELETED_NOTE = "第 {old} 段已删除，已插入原位置，请注意核对。"
SHORTENED_NOTE = "第 {old} 段已不在，已换到本章最后一段为止，请注意核对。"
# 记成了，回给对话模型的那一句接在「已记入清单第 N 条」后面（单子第 6 条：照实说放在了哪、是不是自动对的位置，好跟作者交代）。
AUTO_PLACED_LINE = "交接单上写的位置和书里现在的对不上，是自动对的位置：{note}这一句已经加在提议的理由末尾；跟作者说一声，请他在 diff 里看一眼。"
_SENTENCE_ENDS = ("。", "！", "？", "!", "?", "…")


def _text_address(package: str, thread_id: str, handoff: Handoff) -> TextAddress | dict[str, str]:
    """按交接单上的段号、`head` 核死的那一道（同 `propose_text_change`）。章找不到抛 `InvalidTarget`。"""
    if handoff.action == "insert_after":
        return text_address(package, thread_id, str(handoff.chapter_id), after_paragraph=handoff.after_paragraph, head=handoff.head)
    return text_address(package, thread_id, str(handoff.chapter_id), replace_from=handoff.from_paragraph, replace_to=handoff.to_paragraph,
                        head=handoff.head)


def _placeable(handoff: Handoff) -> bool:
    """段号、`head` 的形状本身对（对不上的只是书）：有 head；insert_after 的段号不是负的，replace_range 从第 1 段起、不倒置。形状不对的照旧退回。"""
    if handoff.head is None:
        return False
    if handoff.action == "insert_after":
        return handoff.after_paragraph is not None and handoff.after_paragraph >= 0
    start, end = handoff.from_paragraph, handoff.to_paragraph
    return start is not None and end is not None and 1 <= start <= end


def _alike(current: str, original: str) -> bool:
    return SequenceMatcher(None, current, original, autojunk=False).ratio() >= SIMILAR_RATIO


def _placed(handoff: Handoff, paragraphs: Sequence[str]) -> tuple[Handoff, str]:
    """对着这一章现在的段（`paragraphs`）放好的那一份交接单和理由末尾那一句（见上面那一段）。只在段号核对没过、形状本身对的时候用。"""
    count = len(paragraphs)
    replacing = handoff.action == "replace_range"
    old = int((handoff.from_paragraph if replacing else handoff.after_paragraph) or 0)
    span = int(handoff.to_paragraph or old) - old if replacing else 0
    head = str(handoff.head)

    def head_of(number: int) -> str:
        return "" if number == 0 else paragraphs[number - 1][:TEXT_PROPOSAL_HEAD_LENGTH]

    def at(start: int) -> Handoff:
        """插在第 `start` 段后面 / 从第 `start` 段起换同样段数（换不满就到最后一段为止）。`head` 换成那一段现在的开头：前端 live 预览、采纳那一道
        （`headFits`）照它认。"""
        if not replacing:
            return replace(handoff, after_paragraph=start, head=head_of(start))
        return replace(handoff, from_paragraph=start, to_paragraph=min(start + span, count), head=head_of(start))

    shortened = SHORTENED_NOTE.format(old=old + span) if replacing and old + span > count else ""
    if old <= count and head_matches(head, head_of(old)):
        # 第 a 段没动，是这一章不到 b 段了（插在第 N 段后面、head 对得上的，段号核对那一道就过了，走不到这里）。
        return at(old), shortened
    original = handoff.target_text[0] if handoff.target_text else None
    found = [number for number, text in enumerate(paragraphs, start=1)
             if (text == original if original is not None else head_matches(head, text[:TEXT_PROPOSAL_HEAD_LENGTH]))]
    if len(found) == 1:
        return at(found[0]), MOVED_NOTE.format(old=old, new=found[0])
    if old <= count and (original is None or _alike(paragraphs[old - 1], original)):
        return at(old), CHANGED_NOTE.format(old=old) + shortened
    spot = min(old - 1, count)
    return (replace(handoff, action="insert_after", after_paragraph=spot, from_paragraph=None, to_paragraph=None, head=head_of(spot)),
            DELETED_NOTE.format(old=old))


def _changed_inside(handoff: Handoff, addressed: TextAddress) -> str:
    """段号、`head` 都对得上的 replace_range：起草时留的底（`target_text`，第 a 到 b 段）逐段比现在的这几段（`addressed` 记下的原文那一格），
    有一段不一样就是作者在起草之后改过它——照「改了」那一支（`CHANGED_NOTE`）按段号覆盖、理由末尾加那一句，说的是改过的第一段（作者 11-03 定
    D-1）。~~开头对上就不比 `target_text`~~：作者只改了中间那一段、开头没动，正文模型照旧稿写的那几段就悄悄盖掉了他的字。没留底的老交接单、
    插入那一种（不换掉哪一段）照旧不比。"""
    now = addressed.target.get(PARAGRAPH_TEXTS)
    if handoff.action != "replace_range" or handoff.target_text is None or not isinstance(now, list):
        return ""
    start = int(handoff.from_paragraph or 1)
    pairs = list(zip(handoff.target_text, now, strict=False))
    changed = next((start + at for at, (old, new) in enumerate(pairs) if old != new), None)
    if changed is None and len(handoff.target_text) != len(now):
        changed = start + len(pairs)
    return "" if changed is None else CHANGED_NOTE.format(old=changed)


def placed_on_book(package: str, thread_id: str, handoff: Handoff) -> tuple[Handoff, str] | dict[str, str]:
    """正文模型那一路的写在哪（作者批准、开写之前、记成提议、作者点「加入提议列表」）：对着现在的书（叠着这条对话里还没采纳的提议）放好的那一份交接单
    （段号、`head` 都是现在的；判成删了的 replace 换成 insert_after）和理由末尾那一句（对得上是原样、空串）。只管 insert_after / replace_range。章找不到抛
    `InvalidTarget`（同 `text_address`）；形状不对（没给 head、范围倒了……）回报错那一格。"""
    addressed = _text_address(package, thread_id, handoff)
    if not isinstance(addressed, dict):
        return handoff, _changed_inside(handoff, addressed)
    if not _placeable(handoff):
        return addressed
    return _placed(handoff, _merged_paragraphs(package, thread_id, str(handoff.chapter_id)) or [])


def with_note(rationale: str, note: str) -> str:
    """提议的理由末尾加上那一句。理由没收尾的先补一个句号，免得两句粘在一起。"""
    if not note:
        return rationale
    text = rationale.rstrip()
    return f"{text}{'' if not text or text.endswith(_SENTENCE_ENDS) else '。'}{note}"


def unmarked(text: str) -> str:
    """每一行开头的段号标记（`[N] `，认法同 `agent_tools.marked_lines`：去掉首尾空白再看）摘掉，行首的空白和别的字一个不动（单子
    order-be-writer-auto-resolve：那是我们给模型认位置加的，~~带着就退回、正文留在交接单上~~）。"""
    lines = text.split("\n")
    for index, line in enumerate(lines):
        while PARAGRAPH_MARKER.match(line.strip()):
            body = line.lstrip()
            line = line[:len(line) - len(body)] + without_marker(body)
        lines[index] = line
    return "\n".join(lines)


def record_prose(package: str, thread_id: str, round_id: str, now_time_id: str | None, handoff: Handoff, prose: str) -> dict[str, Any]:
    """写好的正文照 `propose_text_change`（新的一章照 `propose_chapter` 的 add 带 `text`）记进清单：锁、此刻还没登场的人和物照旧查。记进 `round_id`
    那一轮的变更集。正文模型写回来那一下（`agent._record_prose`）和作者点「加入提议列表」（~~「再记一次」~~；`POST …/handoffs/{id}/record`，照交接单现在的位置，单子
    order-be-keep-unrecorded-prose）走同一份。写在哪和书对不上不退回，对着现在的书放、理由末尾加一句（`placed_on_book`）；行首的段号标记摘掉再记
    （`unmarked`）。记成了，`message` 照实说放在了哪、是不是自动对的位置；记不进去回 `{error, message}`（同 `propose_*` 工具接住 `InvalidTarget` 那样）。"""
    from .storage import load_work

    prose = unmarked(prose)
    spot, note = handoff, ""
    try:
        if handoff.action == "new_chapter":
            recorded = propose_chapter_add(package, thread_id, round_id, handoff.volume_id, handoff.after_id, str(handoff.title), prose, "",
                                           handoff.rationale)
        else:
            placed = placed_on_book(package, thread_id, handoff)
            if isinstance(placed, dict):
                return placed
            spot, note = placed
            rationale = with_note(handoff.rationale, note)
            if spot.action == "insert_after":
                recorded = propose_text_change(package, thread_id, round_id, str(spot.chapter_id), "", prose, rationale, now_time_id,
                                               after_paragraph=spot.after_paragraph, head=spot.head)
            else:
                recorded = propose_text_change(package, thread_id, round_id, str(spot.chapter_id), "", prose, rationale, now_time_id,
                                               replace_from=spot.from_paragraph, replace_to=spot.to_paragraph, head=spot.head)
    except InvalidTarget as exc:
        return {"error": "invalid_target", "message": str(exc)}
    if "error" in recorded:
        return recorded
    line = f"{recorded['message']}：{where_text(spot, load_work(package))}。"
    return {**recorded, "message": line + (AUTO_PLACED_LINE.format(note=note) if note else "")}


def check_spot(package: str, thread_id: str, handoff: Handoff, *, follow_book: bool = False) -> dict[str, Any]:
    """写的位置对不对、锁没锁、要照应的前文在不在（碰书和清单，在线程里跑）。都过了交回现读的书和照着放的那一份交接单（`{"book": …, "handoff": …}`），
    不过交回报错那一格。同 `propose_text_change` / `propose_chapter` 的 add 那几道核对、同 `locks.check_proposal`（全局锁定开着也挡）——起草、作者改、
    批准之后调正文模型之前各查一遍，不白花钱。

    `follow_book`：正文模型那一路（作者批准、开写之前、作者改交接单时没动「写在哪」）——段号、`head` 和书对不上不拦，对着现在的书放（`placed_on_book`），
    交回的 `handoff` 是放好的那一份（交接包照它拼，锁照它量）。锁着、章没了、只读照旧拦。起草、改「写在哪」那一下核死（对话模型自己数的段号）。"""
    from .locks import check_proposal
    from .storage import load_work

    spot = handoff
    try:
        if handoff.action == "new_chapter":
            if handoff.chapter_id:
                raise InvalidTarget("new_chapter 不填 chapter_id：新的一章用 volume_id、after_id 定落点、title 起名")
            if not (handoff.title or "").strip():
                raise InvalidTarget("new_chapter 要填 title")
            title = chapter_add_title(package, handoff.volume_id, handoff.after_id, str(handoff.title))
            check_proposal(package, "chapter.add", {"volumeId": handoff.volume_id, "afterId": handoff.after_id}, {"title": title, "text": ""})
        else:
            if not handoff.chapter_id:
                raise InvalidTarget(f"{handoff.action} 要填 chapter_id")
            if follow_book:
                placed = placed_on_book(package, thread_id, handoff)
                if isinstance(placed, dict):
                    return placed
                spot = placed[0]
            addressed = _text_address(package, thread_id, spot)
            if isinstance(addressed, dict):
                return addressed
            check_proposal(package, addressed.kind, addressed.lock_target, {"text": ""}, unmapped=addressed.lock_unmapped)
    except InvalidTarget as exc:
        return {"error": "invalid_target", "message": str(exc)}
    book = load_work(package)
    merged, _ = _merged_work(book, package, thread_id)
    problem = check_refs(handoff, merged)
    if problem is not None:
        return {"error": "invalid_target", "message": problem}
    return {"book": book, "handoff": spot}


def missing_notes(handoff: Handoff) -> bool:
    """交接笔记写了没有（作者 10-26 改：必填）：思路空着、或者要保持一致的细节一条都没有，就是没写。"""
    return not handoff.approach.strip() or not any(one.strip() for one in handoff.details)


def _lines(items: Sequence[str]) -> str:
    kept = [one.strip() for one in items if one.strip()]
    return "\n".join(f"- {one}" for one in kept) if kept else "（没写）"


def form_text(handoff: Handoff, where: str) -> str:
    """交接单原样（一格一行，对话模型写的字一个不改）。"""
    refs = "；".join(f"{chapter_id} 第 {start + 1}–{end} 段" for chapter_id, start, end in handoff.refs) or "（没写）"
    return "\n".join([
        f"写在哪：{where}",
        f"这一段要完成什么：{handoff.goal.strip()}",
        f"视点人物：{(handoff.viewpoint or '').strip() or '（没写）'}",
        f"出场的人：{'、'.join(one.strip() for one in handoff.characters if one.strip()) or '（没写）'}",
        f"大约多少字：{handoff.length if handoff.length else '（没写）'}",
        f"不许写的：\n{_lines(handoff.avoid)}",
        f"要照应的前文：{refs}",
        f"为什么这样写（给作者看的理由）：{handoff.rationale.strip()}",
    ])


def notes_text(handoff: Handoff) -> str:
    return "\n".join([
        f"思路：{handoff.approach.strip()}",
        f"要保持一致的细节：\n{_lines(handoff.details)}",
        f"拿不准的：\n{_lines(handoff.open_questions)}",
    ])


# ---------------------------------------------------------------------------
# 交接包
# ---------------------------------------------------------------------------


@dataclass(frozen=True)
class Block:
    label: str
    text: str


@dataclass(frozen=True)
class Package:
    """拼好的交接包：`system`（不变的那几块）、`prompt`（会变的那几块），`blocks` 按先后，回给对话模型的 `package` 那一格从它数字数。"""

    blocks: tuple[Block, ...]
    system_labels: frozenset[str]

    @property
    def system(self) -> str:
        return "\n\n".join(_framed(block) for block in self.blocks if block.label in self.system_labels)

    @property
    def prompt(self) -> str:
        return "\n\n".join(_framed(block) for block in self.blocks if block.label not in self.system_labels)

    def sizes(self) -> list[dict[str, Any]]:
        return [{"label": block.label, "chars": len(block.text)} for block in self.blocks]


def _framed(block: Block) -> str:
    return f"【{block.label}】\n{block.text}"


def skill_sections(body: str) -> str:
    """「续写与改写」正文里那六节（`SKILL_SECTIONS`），按文件里的先后连起来。一节从它那一行 `## 标题` 起，到下一个 `#` / `##` 标题之前；
    `###` 小标题算在节里。"""
    picked: list[list[str]] = []
    keep = False
    for line in body.split("\n"):
        heading = re.match(r"^#{1,2} (.*)$", line)
        if heading is not None:
            title = heading.group(1).strip()
            keep = line.startswith("## ") and any(title.startswith(want) for want in SKILL_SECTIONS)
            if keep:
                picked.append([])
        if keep:
            picked[-1].append(line)
    return "\n\n".join("\n".join(lines).strip() for lines in picked)


def _skill_blocks() -> list[Block]:
    """写法要点、「文字层与 AI 味」：从技能文件现读。作者关掉了这个技能、文件读不了的，那一块就不带（不报错：交接照样能写）。"""
    blocks: list[Block] = []
    read = read_skill(None, SKILL_NAME)
    if read.get("found") is True:
        sections = skill_sections(str(read.get("body", "")))
        if sections:
            blocks.append(Block(SKILL_LABEL, sections))
        layer = read_skill(None, SKILL_NAME, TEXT_LAYER_PATH)
        if layer.get("found") is True and str(layer.get("body", "")).strip():
            blocks.append(Block(TEXT_LAYER_LABEL, str(layer["body"]).strip()))
    return blocks


def text_rules(rules: Sequence[Mapping[str, Any]] | None, included_rule_ids: Collection[str] | None = None) -> str:
    """写正文那一类守则的全文：启用的、范围是「全部」或者勾了正文的、作者在批准那一轮的上下文里勾着的（`rule_is_ticked`，单子
    order-be-unticked-rules；~~全部启用的~~：同一份里【这一轮的开场清单】没有它，两块对不上），按书里的先后，一条一行（同开场清单那一行，
    `rule_scopes.rule_line`）。`included_rule_ids` 是 `None`（前端没说）就都当勾着。"""
    picked = [rule for rule in rules or [] if rule.get("enabled") and (not rule_scope(rule) or "text" in rule_scope(rule))
              and rule_is_ticked(rule, included_rule_ids)]
    return "\n".join(rule_line(rule, None) for rule in picked)


def _numbered(paragraphs: Sequence[str], first: int) -> list[str]:
    """`first` 是第一段的段号（1 起）。标记同 read_chapter、开场材料（`agent_tools.mark_paragraph`，单子 order-be-paragraph-markers）；~~【N】~~。"""
    return [mark_paragraph(first + index, text) for index, text in enumerate(paragraphs)]


def _tail(paragraphs: Sequence[str], count: int, chars: int) -> int:
    """从后往前留几段（不超过 `count` 段、`chars` 字，至少一段）：交回起点下标。"""
    start, used = len(paragraphs), 0
    while start > 0 and len(paragraphs) - start < count:
        size = len(paragraphs[start - 1])
        if start < len(paragraphs) and used + size > chars:
            break
        used += size
        start -= 1
    return start


def _head(paragraphs: Sequence[str], count: int, chars: int) -> int:
    """从前往后留几段（不超过 `count` 段、`chars` 字，至少一段）：交回终点下标（不含）。"""
    end, used = 0, 0
    while end < len(paragraphs) and end < count:
        size = len(paragraphs[end])
        if end > 0 and used + size > chars:
            break
        used += size
        end += 1
    return end


def _chapter_name(chapter: Mapping[str, Any]) -> str:
    return f"{chapter.get('id')}《{chapter.get('title') or '未命名章节'}》"


def where_text(handoff: Handoff, book: Mapping[str, Any]) -> str:
    """交接单里「写在哪」那一格，照书里现在的样子说（章名、段号、那一段的开头；段号是叠着这条对话里还没采纳的提议的那一份，同 read_chapter）。"""
    chapters = book.get("chapters") or []
    if handoff.action == "new_chapter":
        after = next((one for one in chapters if one.get("id") == handoff.after_id), None)
        spot = f"排在 {_chapter_name(after)}后面" if after is not None else "排在这一卷最前面"
        return f"新的一章《{(handoff.title or '').strip()}》，{spot}"
    chapter = next((one for one in chapters if one.get("id") == handoff.chapter_id), None)
    name = _chapter_name(chapter) if chapter is not None else str(handoff.chapter_id)
    # `head` 照 read_chapter 那一条连行首的 `[N] ` 抄进来的（段号核对那一道摘掉再比，见 `_paragraph_address_target`）：这一句里也不带它。
    head = without_marker(handoff.head or "")
    if handoff.action == "insert_after":
        if not handoff.after_paragraph:
            return f"{name}，插在这一章最前面"
        return f"{name}，插在第 {handoff.after_paragraph} 段（开头「{head}」）后面"
    return f"{name}，换掉第 {handoff.from_paragraph}–{handoff.to_paragraph} 段（第 {handoff.from_paragraph} 段开头「{head}」）"


def _previous_chapter(merged: Mapping[str, Any], handoff: Handoff) -> Mapping[str, Any] | None:
    """新的一章接在哪一章后面：给了 `after_id` 就是它；排在卷首就是书序里这一卷第一章前面那一章（没有就是 `None`）。"""
    chapters = list(merged.get("chapters") or [])
    if handoff.after_id is not None:
        return next((one for one in chapters if one.get("id") == handoff.after_id), None)
    first = next((index for index, one in enumerate(chapters) if one.get("volumeId", one.get("volume_id")) == handoff.volume_id), None)
    if first is None:
        return chapters[-1] if chapters else None
    return chapters[first - 1] if first > 0 else None


def around_text(handoff: Handoff, book: Mapping[str, Any], merged: Mapping[str, Any], context_text: str) -> str | None:
    """写的位置前后（叠上这条对话里还没采纳的提议现读）。

    写的那一章就是开场清单里的当前章、叠完和书里一样（这条对话没有对它待定的提议）、开场清单里正好带着它的全文时，不重复附：只说写在哪、
    那一段开头是什么。另附时写明「以这一份为准」。段号是叠完那一份的（同 read_chapter）：还没采纳的续写照段号叠在它落的地方（`_merged_work`），
    接着第一块往下写的第二块（插在第一块最后一段后面）看得见第一块。"""
    if handoff.action == "new_chapter":
        previous = _previous_chapter(merged, handoff)
        if previous is None:
            return None
        paragraphs = _addressable_paragraphs(str(previous.get("text", "")))
        if not paragraphs:
            return None
        start = _tail(paragraphs, AROUND_BEFORE_PARAGRAPHS, AROUND_BEFORE_CHARS)
        return "\n".join([
            f"以这一份为准：新的一章接在 {_chapter_name(previous)}后面，这是那一章现在的结尾（叠上了这条对话里还没采纳的提议）。",
            *_numbered(paragraphs[start:], start + 1),
            "（新的一章从这里开始）",
        ])
    book_chapter = next((one for one in book.get("chapters") or [] if one.get("id") == handoff.chapter_id), None)
    chapter = next((one for one in merged.get("chapters") or [] if one.get("id") == handoff.chapter_id), None)
    if chapter is None or book_chapter is None:
        return None
    text = str(chapter.get("text", ""))
    # 段号就是叠完这一份的（同 propose_text_change、read_chapter）。~~插在书里最后一段后面 = 插在叠完之后的末尾~~：从前叠法把按段号插的
    # 待定提议贴在章末，段号只好照书、这里特判一下；叠法照段号落以后（单子 order-be-merged-paragraph-proposals）这一句反而会把插在中间的挪到章末。
    paragraphs = _addressable_paragraphs(text)
    if handoff.action == "insert_after":
        cut = int(handoff.after_paragraph or 0)
        replaced: list[str] = []
        rest = cut
    else:
        cut = int(handoff.from_paragraph or 1) - 1
        rest = int(handoff.to_paragraph or cut + 1)
        replaced = paragraphs[cut:rest]
    marker = f"{handoff.chapter_id} · " if handoff.chapter_id else ""
    # 开场清单里的正文每段行首带段号（`[N] `，前端 `numberedText`，10-27 起）：拿带段号的那一份去找（`numbered_text`，同前端对拍 golden 的
    # `numberedCase`）。~~拿原文直接找~~：多段的章永远对不上，整章已经在开场里照样又附一遍（单子 order-be-request-shape，EXP-BATCH4 单 17 · I8）。
    if (text == str(book_chapter.get("text", "")) and text.strip() and numbered_text(text, 1) in context_text
            and marker and marker in context_text):
        return f"写的这一章就是开场清单里的当前章 {_chapter_name(chapter)}，以开场清单那一份为准，这里不重复附。{where_text(handoff, book)}。"
    start = _tail(paragraphs[:cut], AROUND_BEFORE_PARAGRAPHS, AROUND_BEFORE_CHARS)
    end = rest + _head(paragraphs[rest:], AROUND_AFTER_PARAGRAPHS, AROUND_AFTER_CHARS)
    lines = [f"以这一份为准：{_chapter_name(chapter)}现在的正文（叠上了这条对话里还没采纳的提议），每段行首的 [n] 是段号。"]
    if start == 0 and cut < AROUND_BEFORE_PARAGRAPHS:
        previous = _chapter_before(merged, str(handoff.chapter_id))
        tail = _addressable_paragraphs(str(previous.get("text", ""))) if previous is not None else []
        if previous is not None and tail:
            begin = _tail(tail, PREVIOUS_TAIL_PARAGRAPHS, PREVIOUS_TAIL_CHARS)
            lines += [f"（上一章 {_chapter_name(previous)}的结尾）", *_numbered(tail[begin:], begin + 1), f"（{_chapter_name(chapter)}从这里开始）"]
    lines += _numbered(paragraphs[start:cut], start + 1)
    if handoff.action == "insert_after":
        lines.append("（新写的这一段插在这里）")
    else:
        lines += ["（下面这几段要换掉，新写的这一段换进来）", *_numbered(replaced, cut + 1), "（要换掉的到这里为止）"]
    lines += _numbered(paragraphs[rest:end], rest + 1)
    if end == len(paragraphs) and paragraphs:
        lines.append("（这一章到这里为止）")
    return "\n".join(lines)


def _chapter_before(merged: Mapping[str, Any], chapter_id: str) -> Mapping[str, Any] | None:
    chapters = list(merged.get("chapters") or [])
    index = next((at for at, one in enumerate(chapters) if one.get("id") == chapter_id), None)
    return chapters[index - 1] if index else None


def check_refs(handoff: Handoff, merged: Mapping[str, Any]) -> str | None:
    """要照应的前文每一处都找得到（章在、区间在这一章里）；找不到的回那一句，这一次不发请求。"""
    if len(handoff.refs) > REFS_LIMIT:
        return f"refs 一次最多 {REFS_LIMIT} 处，这一次给了 {len(handoff.refs)} 处"
    for number, (chapter_id, start, end) in enumerate(handoff.refs, start=1):
        chapter = next((one for one in merged.get("chapters") or [] if one.get("id") == chapter_id), None)
        if chapter is None:
            return f"refs 第 {number} 处：找不到章节「{chapter_id}」"
        total = len(_addressable_paragraphs(str(chapter.get("text", ""))))
        if not 0 <= start < end <= total:
            return f"refs 第 {number} 处：段落区间不对，{chapter_id} 有 {total} 段，合法的是 0 ≤ paragraph_start < paragraph_end ≤ {total}"
    return None


def refs_text(handoff: Handoff, merged: Mapping[str, Any]) -> str | None:
    blocks: list[str] = []
    for chapter_id, start, end in handoff.refs:
        chapter = next(one for one in merged.get("chapters") or [] if one.get("id") == chapter_id)
        paragraphs = _addressable_paragraphs(str(chapter.get("text", "")))[start:end]
        stop = _head(paragraphs, len(paragraphs), REF_CHARS)
        lines = [f"{_chapter_name(chapter)} 第 {start + 1}–{end} 段：", *_numbered(paragraphs[:stop], start + 1)]
        if stop < len(paragraphs):
            lines.append(f"（这一处太长，只附了前 {stop} 段）")
        blocks.append("\n".join(lines))
    return "\n\n".join(blocks) or None


def style_text(package: str, characters: Sequence[str], cut: StoryCut | None = None) -> str | None:
    """说话的样子：`characters` 里的人各找他以前的对白（`find_style_examples`），轮着取，一共最多 `STYLE_EXAMPLES_LIMIT` 条。找不到的人不带。
    `cut`：交接单写的那个位置（`style_cut`），只从它之前的章里取、近的在前（单子 order-be-no-spoilers）。"""
    found: list[tuple[str, list[Mapping[str, Any]]]] = []
    for name in dict.fromkeys(one.strip() for one in characters if one.strip()):
        result = find_style_examples(package, name=name, kind="dialogue", limit=STYLE_EXAMPLES_LIMIT, cut=cut)
        hits = [hit for hit in result.get("hits") or [] if isinstance(hit, Mapping)] if "error" not in result else []
        if hits:
            found.append((name, hits))
    picked: list[str] = []
    for turn in range(STYLE_EXAMPLES_LIMIT):
        for name, hits in found:
            if len(picked) < STYLE_EXAMPLES_LIMIT and turn < len(hits):
                hit = hits[turn]
                picked.append(f"「{name}」第 {hit.get('chapter_number')} 章《{hit.get('chapter_title')}》第 {hit.get('paragraph_no')} 段一带：\n"
                              f"{hit.get('excerpt', '')}")
    return "\n\n".join(picked) or None


def style_cut(handoff: Handoff, merged: Mapping[str, Any]) -> StoryCut:
    """交接单写的那个位置（单子 order-be-no-spoilers，EXP-BATCH4 单 15 · I4，作者 11-03 定「正文模型那一路按交接单写的位置算」）：改写、插段是写的那一章
    （它的故事时间同此刻那一套推法、它在书里的位置）；新的一章是接在它后面的那一章再往后半格（`_previous_chapter`；排在全书最前面就一章都不取）。
    `merged` 是书叠上这条对话里还没采纳的提议（同「写的位置前后」那一块），接在一章待定的新章后面也认得。"""
    clock = StoryClock(merged)
    if handoff.action == "new_chapter":
        previous = _previous_chapter(merged, handoff)
        return clock.cut_at_chapter(None if previous is None else str(previous.get("id")), after=True)
    return clock.cut_at_chapter(handoff.chapter_id)


def author_words_text(words: Sequence[Mapping[str, Any]]) -> str | None:
    """起草到批准那几轮作者的原话（`handoff_store.author_words`），一轮一段，前面一行写是哪一轮，原话一个字不改。"""
    blocks = [f"（{AUTHOR_WORD_KINDS.get(str(one.get('kind')), '那一轮')}）\n{one.get('text')}" for one in words if one.get("text")]
    return "\n\n".join(blocks) or None


def pending_text(handoffs: Sequence[Mapping[str, Any]], book: Mapping[str, Any]) -> str | None:
    """每一轮开场那一段里（作者 10-26 再改：「对话模型看得到」）这条对话里还待批准的交接单，原样：第几版、最后是谁改的、交接单和交接笔记那几格
    （作者改过的字一个不差）。一张都没有是 `None`。"""
    waiting = [one for one in handoffs if one.get("status") == "pending"]
    if not waiting:
        return None
    blocks = ["还在等作者批准的交接单（作者批准了才交给正文模型写，批准之前不要自己写这一段正文；要改就用 draft_handoff 带 handoff_id 改同一张）："]
    for one in waiting:
        handoff = handoff_from_dict(one["handoff"])
        who = "作者" if one.get("editedBy") == "author" else "你"
        blocks.append(f"【交接单 {one['id']} · 第 {one['version']} 版 · 最后是{who}改的】\n{form_text(handoff, where_text(handoff, book))}\n"
                      f"{notes_text(handoff)}")
    return "\n".join(blocks)


# 交接单写的那一处不是作者点「开始撰写」时所在的那一章、照那一处现算的清单（`target_opening`）头上那一行。
TARGET_OPENING_LEAD = "这一份是照交接单写的那一处（{chapter}）现算的上下文清单，不是作者点「开始撰写」时所在那一页的；守则另见【写正文的守则】。"


def target_chapter(handoff: Handoff, book: Mapping[str, Any]) -> str | None:
    """交接单写的那一章：改写、插段是写的那一章；新的一章是它接在后面的那一章（`_previous_chapter`；排在全书最前面就没有）。"""
    if handoff.action != "new_chapter":
        return None if handoff.chapter_id is None else str(handoff.chapter_id)
    previous = _previous_chapter(book, handoff)
    return None if previous is None else str(previous.get("id"))


def target_opening(handoff: Handoff, book: Mapping[str, Any], context_text: str, focus: Mapping[str, Any] | None,
                   context_included: Mapping[str, bool] | None = None) -> str:
    """交接包里【这一轮的开场清单】那一块（单子 order-be-request-shape，EXP-BATCH4 单 17 · I6）：照交接单写的那一处。

    - 作者就在写的那一章（批准那一轮的焦点是那一章；新的一章是它接在后面的那一章）点的「开始撰写」：前端发来的那一份就是那一处的（作者勾过、
      加过的都在），原样用。
    - 在别处点的（对话可以跨章，卡片在哪一章都点得到）：~~照样用发送那一刻的清单~~——在第 8 章点批准写第 3 章，第 8 章此刻的卡和正文进了写
      第 3 章的那一份。照写的那一处现算一份（`context_list.build_context_list`，和前端对拍的那一份，焦点是那一章、时刻是那一章的故事时间——
      同此刻那一套推法），拼成字（`render_context_list`，同前端），头上一行说清是怎么来的。**守则那一段不放**：交接包里另有【写正文的守则】，
      勾没勾照批准那一轮作者勾的（单 16），不在这里另算一份。作者手动加的、只有前端才拼的那几块（选区邻近、节拍进度、此刻在场的人）这一份里没有。
      **作者这一轮取消勾的照样不给**（BINT，CONTROL 11-06）：`context_included` 是批准那一轮前端发的 `contextIncluded`，现算的那一份里同 id 的条目
      照它（`context_list.apply_ticks`）；~~现算的一律照后端自己算的~~——作者在第 8 章取消勾了一张卡、批准写第 3 章，那张卡又进了正文模型那一份。
      作者那一份里没有的条目（只在写的那一处才有的）照后端算的。「关联正文」那一段不照它（`PAGE_TICKED_SECTIONS`）：那几章的勾是照作者那一章往前数
      字数预算勾的，第 3 章自己在第 8 章那一份里可能正好「超出字数预算」。
    - 没有焦点（直接调、测试）或者没有写的那一章（新的一章排在全书最前面）：原样用。"""
    from .context_list import (
        PAGE_TICKED_SECTIONS,
        _current_story_time,
        apply_ticks,
        build_context_list,
        render_context_list,
    )

    target = target_chapter(handoff, book)
    if focus is None or target is None:
        return context_text
    if focus.get("kind") == "chapter" and str(focus.get("id")) == target:
        return context_text
    chapter = next((one for one in book.get("chapters") or [] if str(one.get("id")) == target), None)
    if chapter is None:
        return context_text
    at = {"chapterId": target, "beatId": None}
    listing = dict(build_context_list(book, {"at": at}, _current_story_time(book, at)["id"]))
    listing = apply_ticks(listing, None, context_included, page_sections=PAGE_TICKED_SECTIONS)
    listing["sections"] = [section for section in listing.get("sections", []) if section.get("id") != "rule"]
    rendered = render_context_list(listing)
    return f"{TARGET_OPENING_LEAD.format(chapter=_chapter_name(chapter).strip())}\n{rendered}" if rendered else ""


def build_package(handoff: Handoff, *, package: str, thread_id: str, work: Mapping[str, Any], book: Mapping[str, Any],
                  context_text: str, author_words: Sequence[Mapping[str, Any]], focus: Mapping[str, Any] | None = None,
                  included_rule_ids: Collection[str] | None = None, context_included: Mapping[str, bool] | None = None) -> Package:
    """拼交接包（调研报告第三节那张表的先后，外加作者 10-26 改的交接笔记，排在交接单后面）。`work` 是这一轮的作品（守则读它），`book` 是
    现读的书（「写在哪」的章名照它说），前后文和要照应的前文叠上这条对话里还没采纳的提议现读（`_merged_work`；段号是叠完那一份的）。空着的块不带。
    `context_text`、`focus`、`included_rule_ids`、`context_included` 都是批准那一轮前端发的（开场清单、那一轮的焦点、那一刻勾着的守则、守则以外每一条
    勾没勾）：【这一轮的开场清单】照交接单写的那一处（`target_opening`：写的就是那一章原样用，别处现算、不带守则那一段、作者取消勾的照样不给，
    单子 order-be-request-shape + BINT），【写正文的守则】只放勾着的（单子 order-be-unticked-rules）——守则只从这一块来，两块对得上。"""
    merged, _ = _merged_work(book, package, thread_id)
    # 开场清单照交接单写的那一处（`target_opening`；`focus` 是批准那一轮的焦点，不给就照旧原样用；现算的那一份照 `context_included` 去掉作者取消勾的）。
    opening = target_opening(handoff, book, context_text, focus, context_included)
    blocks = [Block(INSTRUCTIONS_LABEL, INSTRUCTIONS), *_skill_blocks()]
    optional: list[tuple[str, str | None]] = [
        (RULES_LABEL, text_rules(work.get("writingRules") or [], included_rule_ids)),
        (OPENING_LABEL, opening.strip() or None),
        (AROUND_LABEL, around_text(handoff, book, merged, opening)),
        (REFS_LABEL, refs_text(handoff, merged)),
        (STYLE_LABEL, style_text(package, handoff.characters, style_cut(handoff, merged))),
        (FORM_LABEL, form_text(handoff, where_text(handoff, book))),
        (NOTES_LABEL, notes_text(handoff)),
        (AUTHOR_LABEL, author_words_text(author_words)),
    ]
    blocks += [Block(label, text) for label, text in optional if text]
    return Package(tuple(blocks), frozenset({INSTRUCTIONS_LABEL, SKILL_LABEL, TEXT_LAYER_LABEL}))


# ---------------------------------------------------------------------------
# 调正文模型、收字
# ---------------------------------------------------------------------------


def clean_prose(text: str) -> str:
    """回来的文字：去掉首尾空白，段与段之间的空行并成一个换行（一个换行一段），第一行像开场白的去掉（`PREAMBLE_*`），再去一次首尾空白；照着前后文抄进来的
    行首段号标记摘掉（`unmarked`，单子 order-be-writer-auto-resolve；~~带着就不记~~）。"""
    body = _BLANK_LINES.sub("\n", text.strip().replace("\r\n", "\n").replace("\r", "\n"))
    first, _, rest = body.partition("\n")
    line = first.strip()
    if len(line) <= PREAMBLE_MAX and not any(mark in line for mark in _QUOTES) and (
        line.endswith(("：", ":")) or line.startswith(PREAMBLE_STARTS)
    ):
        body = rest
    return unmarked(body).strip()


# 正文没写完（AITRUST 第 2 条，作者 12-22「全部修改。」）：~~没有一处看 finish_reason~~——因为长度上限、内容拦截断掉的正文照样当完整的一段进清单。
# 三种协议的断法 pydantic-ai 都归成同一个 `finish_reason`：OpenAI / DeepSeek / 通义 `length`、`content_filter`，Anthropic `max_tokens` → length、
# `refusal` → content_filter，Gemini `MAX_TOKENS` → length、`SAFETY` 那几种 → content_filter（出处见 AITRUST 报告第 5 节）。
# 长度断了：从断口接着写一次（`CONTINUE_PROMPT`，前一次的回复原样带在历史里），接上去；还是没写完，已经写出来的字一个不丢，照样进清单，卡上、回给对话模型的都写明
# （`CUT_SENTENCES`）。内容被拦不接着写（同样的东西再发一次还是拦）。
PROSE_CUT_LENGTH = "length"
PROSE_CUT_FILTER = "content_filter"
CUT_SENTENCES: dict[str, str] = {
    PROSE_CUT_LENGTH: "正文未写完：已达到模型的输出长度上限。",
    PROSE_CUT_FILTER: "正文未写完：服务商的内容审核拦截了后面的内容。",
}
CONTINUE_PROMPT = "上面这一段写到一半被输出长度上限截断了。从最后一个字接着往下写，直接接上，不要重复已经写出的字，不要开场白、不要解释。"


def _drop_preamble(text: str) -> str:
    """接着写回来的那一截，第一行是单独一行的开场白（「好的，接着写：」）就去掉；不是单独一行的不动（可能就是正文接着的半句）。"""
    first, newline, rest = text.lstrip("\n").partition("\n")
    line = first.strip()
    if newline and len(line) <= PREAMBLE_MAX and not any(mark in line for mark in _QUOTES) and (
        line.endswith(("：", ":")) or line.startswith(PREAMBLE_STARTS)
    ):
        return rest
    return text


async def stream_prose(choice: WriterChoice, package: Package, tally: WriterTally,
                       on_progress: Callable[[bool], Awaitable[None]]) -> str:
    """调正文模型写这一段，流式收字。不带工具，输出是文字。开写那一下报一次进行中那一行（`on_progress(True)`，`writing` 是真的），之后每收一块
    问一次 `on_progress(False)`（`tally.chars` 跟着涨，报不报、隔多久由它定）。

    正文模型那一次流式请求交到 `tally.streaming`（`settings.live_stream_sink`，盖住对话那一轮挂的那一个：对话模型的 `usage` 不算它）。被取消（作者点停止、
    连接断了）时 `CancelledError` 照样往外抛，请求跟着关掉；收尾（`tally.finish`）不管成没成都走。没选正文模型、用的是对话模型时，这一次真发出去的
    思考深度不记进对话那一轮的 `round_model`（`settings.sent_efforts` 只记对话模型自己的请求）。

    长度断了接着写一次（见 `CUT_SENTENCES` 上面那段），算第二次调用；最后还是没写完的记在 `tally.last_cut`。接着写那一次自己报错（不是取消），前面的字和它半路收到的那一截照样用，记成长度断了。"""
    from pydantic_ai import Agent
    from pydantic_ai.messages import ModelResponse

    from .organizer import model_settings

    writer = Agent(choice.model, instructions=package.system, output_type=str, retries=0)
    efforts = choice.model.__dict__.setdefault("sent_efforts", []) if choice.uses_chat_model else None
    sent_before = len(efforts) if efforts is not None else 0
    tally.last_cut = None

    async def once(prompt: str, history: list[Any] | None, pieces: list[str]) -> tuple[str | None, list[Any]]:
        # 收到的字记进调用方给的 `pieces`：这一次半路抛错，已经收到的那一截调用方手上照样有（接着写那一次要用）。
        tally.start(choice)
        started = time.monotonic()
        responses: list[Any] = []
        messages: list[Any] = []
        try:
            await on_progress(True)
            with _settings.live_stream_sink(lambda streamed: setattr(tally, "streaming", streamed)):
                async with writer.run_stream(prompt, message_history=history, model_settings=model_settings(choice.effort)) as result:
                    async for delta in result.stream_text(delta=True, debounce_by=None):
                        pieces.append(delta)
                        tally.chars += len(delta)
                        await on_progress(False)
                    responses = list(result.new_messages())
                    messages = list(result.all_messages())
        finally:
            tally.finish(responses, round((time.monotonic() - started) * 1000))
        finish = next((one.finish_reason for one in reversed(responses) if isinstance(one, ModelResponse)), None)
        return finish, messages

    try:
        first: list[str] = []
        finish, messages = await once(package.prompt, None, first)
        text = "".join(first)
        if finish == PROSE_CUT_LENGTH and text.strip():
            more: list[str] = []
            try:
                finish, _ = await once(CONTINUE_PROMPT, messages, more)
            except Exception as error:  # noqa: BLE001 - 取消（CancelledError 是 BaseException）照旧往外抛，不在这里接
                # 接着写那一次自己失败（断网、429、5xx、余额不足……，CONTROL 12-23 返修第 1 条）：~~异常直接出去，第一次写好的几千字跟着丢~~
                # 第一次的字照样用，这一次流到一半已经收到的那一截也接上；还是算长度断了没写完。只记类型，不带正文。用量两次都在 `tally.finish` 里记了。
                finish = PROSE_CUT_LENGTH
                _LOG.warning("writer: continuing after the length cut failed code=%s kept_chars=%s more_chars=%s",
                             error_code(error), len(text), sum(len(one) for one in more))
            text += _drop_preamble("".join(more))
    finally:
        if efforts is not None:
            del efforts[sent_before:]
    tally.last_cut = finish if finish in CUT_SENTENCES else None
    return text


def log_handoff(thread_id: str, round_id: str, package: Package, prose_chars: int | None, seconds: float,
                code: str | None = None, detail: str | None = None) -> None:
    """记一行：只有数（交接包多少字、写回多少字、几秒）和出错时的类型（打过码、只到 `at=` 为止，同整理器）。"""
    total = sum(len(block.text) for block in package.blocks)
    if code is None:
        _LOG.info("writer: thread=%s round=%s wrote chars=%s package_chars=%s seconds=%.1f",
                  thread_id, round_id, prose_chars, total, seconds)
    else:
        _LOG.warning("writer: thread=%s round=%s failed code=%s package_chars=%s seconds=%.1f %s",
                     thread_id, round_id, code, total, seconds, (detail or "").split(" detail=", 1)[0])
