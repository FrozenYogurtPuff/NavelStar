"""协作对话的标题（作者 11-18；单子 orders/order-ai-thread-title.md，CONTROL 定的 5 条）。

作者原话：「协作的当前会话自动使用AI生成和维护标题，每轮之后要求AI重写标题或维持原状（可能有两个字段，一个是是否保持，如果不保持另一个字段不留空要输出新标题）」。

- **哪些轮之后问**（`after_round`）：这一轮**正常结束**才问——作者自己发的、全自动连跑的每一轮都算。停掉的、半路出错的不问（没有完整的回答）；「继续抽卡」
  「使用新版重做」那种只换一张卡的轮（请求里带 `derivedFromItemId`）不问（作者的话没变）。由 `agent.dispatch` 在这一轮记账、落盘、发完结束事件以后挂上，
  **这一轮怎么结束不受它影响**：结束那一拍不等它，它出错、超时也不往这一轮报。
- **同一条对话同时只一次在飞**（`_Thread`）：上一次还没回来又有一轮结束了，等上一次回来以后只拿最新那一轮再问一次，中间的跳过。两条对话各算各的。
- **问的什么**（`title_prompt`）：现在的标题（没有写没有）+ 作者这一轮的话 + AI 这一轮的回答（原回复，不是人设改写的；两样都截短，见下面几个常数），不带整条对话。
  用这一轮作者选的那个模型（`agent.configured_model(choice)` 现建一个），不另挑模型；**思考深度固定最浅那一档**（`TITLE_EFFORT`，CONTROL 11-18 定，
  同人设改写 `persona.REWRITE_EFFORT`；服务商不认这一格照 `EffortRetryModel` 那一套去掉重发）——~~照这一轮选的那一档发（`chat_model_settings`）~~：起标题只是
  概括，深思考的模型 20 秒常常不够，超时就永远不换，还白花用量。只发一次、不挂工具、要一段字（`Agent.run`），中转那条路同对话那一次（不回传思考、
  system 收到开头都碍不着：只有 instructions + 一条 user）。
- **回什么**：一个 JSON 对象两格——布尔 `keep`（保持）+ 字符串 `title`（新标题）。**不用 Literal、不用工具**：记录里 Literal 参数让一整轮中断过，
  这里只要一段字、自己解析（`parse_answer`）。
- **后端过一遍**（`decide`）：不保持却给空标题 → 当保持；标题去首尾空白、去整句外面包着的一对引号 / 书名号、换行压成一个空格、超过 24 个字截到 24
  （按字算，`clean_title`）；还没有标题时「保持」也当成要一个新标题（第一轮跑完就要有标题），回「保持」+ 空标题就照旧没有；清理后和现在的一样算保持。
- **超时**（`TIMEOUT_SECONDS`）、出错、没按格式回：标题不变、不弹错，调试页那一条照实写出了什么错（`collab.round_title`）。
- **前端怎么知道标题变了**（`wait_title`，`GET /agent/threads/{thread_id}/runs/{run_id}/title`）：前端一轮结束以后按这一轮的 AG-UI runId 来问，后端等到管
  这一轮的那一次问完再回 `{title, titleAt, changed, pending}`。`changed` 只在 AI 真的换了标题时是 true（回保持、出错、这一轮不问都是 false），列表接口读到的
  是现在的标题、不带「换了没」。~~在这一轮的流里结束事件之后再补一条~~：前端的 AG-UI 客户端（`@ag-ui/client` 的 verifyEvents）收到 RUN_FINISHED 以后再来
  事件就报错，而且流不关 `runAgent` 就不返回——等于结束那一拍等着标题。
"""
from __future__ import annotations

import asyncio
import contextvars
import json
import logging
import re
import threading
import time
from collections import OrderedDict
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any

_LOG = logging.getLogger("uvicorn.error")

# 问一次最多等多久（秒，CONTROL 定的 5）。到了就算超时：标题不变，调试页记 timeout。
TIMEOUT_SECONDS = 20.0
# 起标题那一次发的思考深度（CONTROL 11-18 定）：只是概括，用最浅的一档（同 `persona.REWRITE_EFFORT`），模型照旧是这一轮那一个；服务商不认这一格的照
# `EffortRetryModel` 那一套去掉重发（记住这一家，以后不发）。~~照这一轮选的那一档~~：深思考的模型 20 秒常常不够、超时就永远不换。
TITLE_EFFORT = "low"
# `wait_title` 最多等多久（秒）：管这一轮的那一次前面可能还有一次在飞（同一条对话同时只一次），最坏两次都等满，再留几秒存。过了回 `pending: true`。
WAIT_SECONDS = 2 * TIMEOUT_SECONDS + 5.0
# 给 AI 的要求（CONTROL 定的 1）：16 个字以内；后端收下的超过 24 个字截到 24（按字算）。
ASK_CHARS = 16
KEEP_CHARS = 24
# 发出去的两样截短（be 定）：作者的话留开头 400 + 结尾 100 字，AI 的回答留开头 900 + 结尾 300 字，中间写明省略了多少字。起标题看的是这一轮在谈什么，
# 开头那一段最要紧；结尾留一截是因为回答常常在最后才说「下一步」。合起来最多约 1700 字（按字估约 1 千 token），一次问的花费远小于对话那一次。
USER_HEAD, USER_TAIL = 400, 100
REPLY_HEAD, REPLY_TAIL = 900, 300
# 每条对话记住最近这么多轮的 runId（`wait_title` 按它认这一轮该等哪一次）：前端一轮结束马上就来问，多留一些只是防着连跑。
RUNS_KEPT = 64

OUTCOMES = ("changed", "kept", "failed")
FAILURES = ("timeout", "error", "bad_format")
# 调试页那一条的那一句（照实写出了什么错；不上屏给作者看）。
TIMED_OUT = f"模型在 {int(TIMEOUT_SECONDS)} 秒内没有回复。"
BAD_FORMAT = "回复不是要求的格式（要一个 JSON 对象：keep 是 true / false，title 是一段字）。"
NO_MODEL = "没有能用的模型。"

# 起标题的提示词（作者要看，报告里全文附上）。instructions 是这一段；现在的标题、作者的话、AI 的回答在 user 那一条里（`title_prompt`）。
INSTRUCTIONS = f"""你负责给写作软件里的一条协作对话起标题、维护标题。作者和 AI 助手在这条对话里商量一部小说怎么写。下面会给出这条对话现在的标题（可能还没有）、作者这一轮说的话，以及 AI 助手这一轮的回答（太长的截去了中间）。

请判断：
- 现在的标题还能概括这条对话在谈的事：保持。
- 还没有标题，或者这一轮谈的事和现在的标题已经对不上：起一个新标题。

新标题的要求：{ASK_CHARS} 个字以内；直接说在谈什么（哪一章、哪个人物、哪个设定、要做什么）；不加引号、书名号和句末标点。

只回一个 JSON 对象，不要写别的字：
保持现在的标题：{{"keep": true, "title": ""}}
换成新标题：{{"keep": false, "title": "新标题"}}"""


def _package_key(package: str) -> str:
    from .collab import _package_key as key

    return key(package)


def _clip(text: str, head: int, tail: int) -> str:
    text = text.strip()
    if len(text) <= head + tail:
        return text
    return f"{text[:head]}\n……（中间省略 {len(text) - head - tail} 字）……\n{text[-tail:]}"


def title_prompt(current: str | None, user_message: str, reply: str) -> str:
    """问的那一条 user：现在的标题、作者这一轮的话、AI 这一轮的回答（各截短）。"""
    return "\n".join([
        "【现在的标题】", current if current else "（还没有标题）", "",
        "【作者这一轮说的话】", _clip(user_message, USER_HEAD, USER_TAIL), "",
        "【AI 这一轮的回答】", _clip(reply, REPLY_HEAD, REPLY_TAIL) or "（这一轮没有文字回答）",
    ])


_FENCE = re.compile(r"^```[A-Za-z]*\s*|\s*```$")


def parse_answer(text: str) -> tuple[bool, str] | None:
    """模型交回来的那段字 → （保持，新标题）；不是要求的格式是 `None`。外面包着 ``` 代码块、前后多几句话都认（取第一个 { 到最后一个 }）；
    `keep` 必须是 JSON 的 true / false，`title` 是字符串（缺了、null 当空）。"""
    body = _FENCE.sub("", text.strip())
    start, end = body.find("{"), body.rfind("}")
    if start < 0 or end < start:
        return None
    try:
        data = json.loads(body[start:end + 1])
    except ValueError:
        return None
    if not isinstance(data, dict):
        return None
    keep, title = data.get("keep"), data.get("title")
    if not isinstance(keep, bool):
        return None
    if title is None:
        title = ""
    if not isinstance(title, str):
        return None
    return keep, title


# 整句外面包着的一对（CONTROL 定的 1）：只在里面没有同一种符号时才去，「《甲》和《乙》」不动。
_WRAPS = (("“", "”"), ("‘", "’"), ('"', '"'), ("'", "'"), ("「", "」"), ("『", "』"), ("《", "》"), ("〈", "〉"), ("【", "】"))
_NEWLINES = re.compile(r"\s*[\r\n]+\s*")


def clean_title(raw: str) -> str:
    """去首尾空白、换行压成一个空格、去整句外面包着的引号 / 书名号（一层层去），超过 `KEEP_CHARS` 个字截到它（按字算，不按字节）。"""
    text = _NEWLINES.sub(" ", raw).strip()
    stripped = True
    while stripped:
        stripped = False
        for left, right in _WRAPS:
            inner = text[len(left):-len(right)] if len(text) >= len(left) + len(right) else None
            if inner is not None and text.startswith(left) and text.endswith(right) and left not in inner and right not in inner:
                text, stripped = inner.strip(), True
                break
    return text[:KEEP_CHARS].strip()


def decide(current: str | None, answer: tuple[bool, str] | None) -> tuple[str, str | None]:
    """（outcome，这一次以后的标题）。`answer` 是 `None`：没按格式回，`failed`、标题不变。"""
    if answer is None:
        return "failed", current
    keep, raw = answer
    cleaned = clean_title(raw)
    # 还没有标题时「保持」也当成要一个新标题（第一轮跑完就要有）；有标题时回保持就不看 `title` 那一格。不保持却给了空的：当保持。
    wanted = cleaned if current is None or not keep else ""
    if not wanted or wanted == current:
        return "kept", current
    return "changed", wanted


@dataclass(frozen=True)
class TitleAsk:
    """一轮结束时交过来的：哪本书哪条对话哪一轮、作者的话、AI 的回答（原回复）、这一轮作者选的模型（`choice`，同 `agent.configured_model`）和记账用的那一份
    （`selection`：profileName / model / reasoningEffort）。"""

    package: str
    thread_id: str
    round_id: str
    user_message: str
    reply: str
    choice: Mapping[str, Any] | None
    selection: Mapping[str, Any]


@dataclass
class _Thread:
    """一条对话的标题那一摊（进程里，重启就没了——在飞的那一次跟着进程一起没了，标题不变）。"""

    flying: bool = False
    # 还没问的最新那一轮（第几个交过来的，那一份）；新的一轮交过来就替掉它（中间的跳过）。
    queued: tuple[int, TitleAsk] | None = None
    seq: int = 0
    # 问完的那一次是第几个交过来的：`wait_title` 等到它不小于这一轮的号就是管这一轮的那一次问完了。
    done_seq: int = 0
    # 这条对话的标题在这个进程里被 AI 换过几次：`wait_title` 拿这一轮交过来那一刻的数比，大了就是这一轮之后换过。
    changes: int = 0
    # runId → （这一轮的号，交过来那一刻的 `changes`）。
    runs: OrderedDict[str, tuple[int, int]] = field(default_factory=OrderedDict)


_LOCK = threading.Lock()
_THREADS: dict[tuple[str, str], _Thread] = {}
# 在跑的那几个任务（事件循环只留弱引用，不攥着会被回收）。
_TASKS: set[asyncio.Task[None]] = set()


def after_round(ask: TitleAsk, run_id: str | None, loop: asyncio.AbstractEventLoop) -> None:
    """一轮正常结束（`agent.dispatch` 的 `cleared`，记账、落盘、发完结束事件以后，划掉「在跑」之前）：记下这一轮要问一次标题。这条对话没有在飞的就在事件循环上
    起一个任务去问（下一拍才开始，这一下不碰网络、不碰库）；有在飞的就排着，替掉还没问的那一轮。哪个线程调都行。"""
    key = (_package_key(ask.package), ask.thread_id)
    with _LOCK:
        state = _THREADS.setdefault(key, _Thread())
        state.seq += 1
        state.queued = (state.seq, ask)
        if run_id is not None:
            state.runs[run_id] = (state.seq, state.changes)
            state.runs.move_to_end(run_id)
            while len(state.runs) > RUNS_KEPT:
                state.runs.popitem(last=False)
        if state.flying:
            return
        state.flying = True
    loop.call_soon_threadsafe(_start, key, loop)


def _start(key: tuple[str, str], loop: asyncio.AbstractEventLoop) -> None:
    # 一份空的上下文：这一轮的那几个 ContextVar（进行中那一行的收件处、自动重试的旁路、这一轮的模式……）都不带过去，问标题那一次的事不往那一轮里报。
    task = loop.create_task(_drain(key), context=contextvars.Context())
    _TASKS.add(task)
    task.add_done_callback(_TASKS.discard)


async def _drain(key: tuple[str, str]) -> None:
    """问到这条对话没有排着的为止，一次一个。"""
    while True:
        with _LOCK:
            state = _THREADS[key]
            if state.queued is None:
                state.flying = False
                return
            seq, ask = state.queued
            state.queued = None
        changed = False
        try:
            changed = await _ask(ask)
        except asyncio.CancelledError:
            # 服务在关：这一次和排着的都不问了，等着的那几个放掉（标题不变）。
            with _LOCK:
                state.done_seq = state.seq
                state.queued = None
                state.flying = False
            raise
        except Exception:  # noqa: BLE001 —— 记账那一下出的错（库没了之类）：标题不变，接着问下一个；这一轮早结束了，不往那里报
            _LOG.exception("thread title failed: thread=%s round=%s", ask.thread_id, ask.round_id)
        with _LOCK:
            state.done_seq = seq
            if changed:
                state.changes += 1


def _usage(messages: Sequence[Any]) -> dict[str, Any]:
    from pydantic_ai.messages import ModelResponse

    from .collab import round_token_usage

    return round_token_usage([one for one in messages if isinstance(one, ModelResponse)])


def _error_text(error: BaseException, package: str) -> str:
    """出错那一句（调试页照实写）：认得出的那几类同「出错说人话」，后面带上原文（服务商 key 换掉、长的截短）。"""
    from .request_record import known_keys, mask_keys
    from .run_errors import RUN_ERROR_SENTENCES, run_error_code

    code = run_error_code(error) if isinstance(error, Exception) else None
    sentence = RUN_ERROR_SENTENCES.get(code or "", "模型返回错误。")
    detail = mask_keys(f"{type(error).__name__}: {error}", known_keys(package))
    return f"{sentence}（{str(detail)[:500]}）"


async def _ask(ask: TitleAsk) -> bool:
    """问一次、记一行（`collab.save_round_title`）。回这一次换没换标题。"""
    from pydantic_ai import Agent

    from . import agent as agent_module
    from . import settings as settings_module
    from .collab import read_thread_title, save_round_title
    from .organizer import model_settings

    found = await asyncio.to_thread(read_thread_title, ask.package, ask.thread_id)
    if found is None:
        return False
    current = found[0]
    prompt = title_prompt(current, ask.user_message, ask.reply)
    started = time.monotonic()
    response: str | None = None
    model: Any = None
    messages: list[Any] = []
    failure: str | None = None
    error: str | None = None
    token = settings_module.set_package(ask.package)
    try:
        model = agent_module.configured_model(dict(ask.choice) if ask.choice is not None else None)
        if model is None:
            failure, error = "error", NO_MODEL
        else:
            asker = Agent(model, instructions=INSTRUCTIONS, output_type=str, retries=0)
            result = await asyncio.wait_for(asker.run(prompt, model_settings=model_settings(TITLE_EFFORT)), TIMEOUT_SECONDS)
            response = str(result.output)
            messages = list(result.new_messages())
    except TimeoutError:
        failure, error = "timeout", TIMED_OUT
    except Exception as exc:  # noqa: BLE001 —— 服务商报的错、回得不合格的：标题不变，调试页照实写
        failure, error = "error", _error_text(exc, ask.package)
    finally:
        settings_module.reset_package(token)
    elapsed_ms = round((time.monotonic() - started) * 1000)
    if failure is None:
        assert response is not None
        outcome, after = decide(current, parse_answer(response))
        if outcome == "failed":
            failure, error = "bad_format", BAD_FORMAT
    else:
        outcome, after = "failed", current
    tokens = _usage(messages)
    # 真发出去的那一档（`EffortRetryModel` 每一次请求记一笔，服务商不认、去掉重发的那一次是 None）；测试换上的桩没有这一串，记要发的那一档。
    sent = settings_module.sent_efforts(model) if model is not None else []
    effort = sent[-1] if sent else TITLE_EFFORT
    record = {
        "outcome": outcome, "failure": failure, "error": error, "previousTitle": current, "newTitle": after,
        "instructions": INSTRUCTIONS, "prompt": prompt, "response": response,
        "usage": {"profileName": ask.selection.get("profileName"), "model": ask.selection.get("model"),
                  "reasoningEffort": effort, **tokens, "elapsedMs": elapsed_ms},
    }
    if failure is not None:
        _LOG.warning("thread title not changed: thread=%s round=%s failure=%s", ask.thread_id, ask.round_id, failure)
    saved = await asyncio.to_thread(save_round_title, ask.package, thread_id=ask.thread_id, round_id=ask.round_id, record=record)
    return saved and outcome == "changed"


async def wait_title(package: str, thread_id: str, run_id: str) -> dict[str, Any]:
    """`GET /agent/threads/{thread_id}/runs/{run_id}/title`：等这一轮（前端发出去时带的 AG-UI runId）在后端收完，再等管这一轮的那一次标题问完，回
    `{threadId, runId, title, titleAt, changed, pending}`。

    - `changed`：这一轮结束以后 AI 换了标题（回保持、出错、超时、没按格式、这一轮不问——停掉、出错、只换一张卡——都是 false）。同一次换标题被两轮等着
      （连着两轮结束、中间那一轮跳过）时两边都是 true、`titleAt` 一样：前端按 `titleAt` 认是不是同一次。
    - `pending`：等满 `WAIT_SECONDS` 管这一轮的那一次还没问完（前端可以再问一次）。
    - 进程重启过、不认得这个 runId：马上回现在的标题，`changed` 是 false。"""
    from .agent import RUN_SETTLE_SECONDS
    from .collab import read_thread_title, run_running

    deadline = time.monotonic() + RUN_SETTLE_SECONDS
    while run_running(package, thread_id, run_id) and time.monotonic() < deadline:
        await asyncio.sleep(0.05)
    key = (_package_key(package), thread_id)
    with _LOCK:
        state = _THREADS.get(key)
        entry = state.runs.get(run_id) if state is not None else None
    changed = pending = False
    if state is not None and entry is not None:
        seq, before = entry
        deadline = time.monotonic() + WAIT_SECONDS
        while True:
            with _LOCK:
                done, changes = state.done_seq >= seq, state.changes
            if done or time.monotonic() >= deadline:
                pending = not done
                break
            await asyncio.sleep(0.05)
        changed = changes > before
    found = await asyncio.to_thread(read_thread_title, package, thread_id)
    title, title_at = found if found is not None else (None, None)
    return {"threadId": thread_id, "runId": run_id, "title": title, "titleAt": title_at, "changed": changed, "pending": pending}
