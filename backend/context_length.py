"""量长度（单 33 第一步 ②，作者 11-10 批；方案原文 `orders/exp-batch13-plan.md`「单 33」②）：一条对话现在多长、模型能接多长。

- **现在多长**（CONTROL 11-11 定的认法）= 估「下一轮第一次请求要发的那一份」：瘦身 + 指针（+ 压缩摘要）之后的历史，加上每一次请求都带的那一截
  （系统提示、工具说明、当次 instructions、作者那一句——拿最近那一轮第一次请求的那一截当它），乘校准。~~拿最近那一轮最后一次请求的真数直接当
  长度~~：最后一次带着这一轮自己读回来的大块（到下一轮才换成指针），比下一轮要发的大得多（真书 book2 thread 21 报 71 万、下一轮要发的约十几万）。
- **按字估**（`estimate_tokens`）：中日韩文字和全角标点一字算 1，别的字符三个算 1、向上取整（方案原文「服务商没报用量时中文按一字 ≥ 1 token
  估、宁多勿少」）。每一次请求发出去之前，`agent` 的 `before_model_request` 钩子按这个估一遍真发出去的整份（消息、instructions、工具说明，
  `estimate_request`），一轮存下时第一次请求那一份连同服务商给那一次报的一起记下（`collab.round_first_request`，另记其中重发的历史那一截）。
- **校准**：「同一次请求的真数 ÷ 按同样口径估的那一次整份」（最近那一轮的第一次请求），乘到估数上。没真数就不乘（1）。
- **模型能接多长**（`context_window`）：设置里作者给这个模型填的 > 内置的表（`KNOWN_CONTEXT_WINDOWS`）> 不知道按 `DEFAULT_CONTEXT_WINDOW`；
  撞过一次「太长」（`run_errors.CONTEXT_TOO_LONG`）记下那一次有多大（`settings.learn_context_window`），比上面那个小就按它。作者在设置里
  再填一次，撞过的那一下作废。
- **压缩只按能压的那几轮判断**（作者 11-14「只计算可压缩的轮次内容，固定使用的token不要算在压缩的判断里」，单子 order-compaction-fix）：
  「对话多长」（`thread_length` 的 `tokens`）只量上次摘要之后、重发的那几轮（瘦身后、乘校准）；三条线的基数是「留给历史的空间」= 窗口 −
  固定那一截（每一次请求都带的系统提示、工具说明、技能、开场上下文、作者那一句：最近那一轮第一次请求里不是历史的那一截，乘校准；没记录就按
  这一刻估一份，`agent.current_fixed_tokens`）。该不该提示看 `suggestCompress`：过提示线、真能压掉几轮（`compressibleRounds` > 0）、窗口
  不是快被固定那一截占满（`tightWindow`）三样都满足。~~tokens 是整份请求（固定那一截 + 历史）~~：固定那一截约 3.7–4.4 万、压缩又动不了它，
  窗口一被调小就每一轮都提示、点了又说「对话较短」（`worker-out/compaction-hint-be/report.md`）。整份请求挪到 `requestTokens`，只给看。
"""
from __future__ import annotations

import json
import math
from collections.abc import Iterable, Mapping, Sequence
from dataclasses import dataclass
from pathlib import Path
from typing import Any

# 不知道的模型按这么长（方案原文「不知道的按 128k」）。
DEFAULT_CONTEXT_WINDOW = 128_000
# 常见模型能接多长：模型名去掉「厂商/」前缀、转小写以后按前缀认，先认先得（长的、细的放前面）。只放拿得准的；认不出的按 128k，作者能在设置里改。
# 宁可少报：少报只是早一点提示 / 压缩，多报会撞「太长」（撞了也会自己往下调，`settings.learn_context_window`）。
# 数是「请求最多能发多少」：官方把输入上限另写出来的（gpt-5）按输入上限，没另写的按上下文窗口。每一行的出处写在行尾，2026-11-11 对过
# （单 33 第一步返修，EXP-BATCH20）。
KNOWN_CONTEXT_WINDOWS: tuple[tuple[str, int], ...] = (
    # https://platform.claude.com/docs/en/build-with-claude/context-windows「Context window sizes by model」：这几代是 1M（不用 beta 头）；
    # 「Other Claude models … have a 200k-token context window」。只认官方 API 的写法（短横线）；中转改成点号的（claude-opus-4.6）落到下面 200k。
    ("claude-fable-5", 1_000_000),
    ("claude-mythos-5", 1_000_000),
    ("claude-opus-5", 1_000_000),
    ("claude-sonnet-5", 1_000_000),
    ("claude-haiku-5-5", 1_000_000),
    ("claude-opus-4-8", 1_000_000),
    ("claude-opus-4-7", 1_000_000),
    ("claude-opus-4-6", 1_000_000),
    ("claude-sonnet-4-6", 1_000_000),
    ("claude-", 200_000),
    # https://developers.openai.com/api/docs/models/gpt-4.1「1,047,576 context window」（gpt-4.1-mini 那一页同）。
    ("gpt-4.1", 1_047_576),
    # https://developers.openai.com/api/docs/models/gpt-4o「128,000 context window」。
    ("gpt-4o", 128_000),
    # https://developers.openai.com/api/docs/models/gpt-5「400,000 context window」「Maximum input tokens: 272,000」（gpt-5-mini 那一页同）：
    # 按输入上限。
    ("gpt-5", 272_000),
    # https://developers.openai.com/api/docs/models/o3「200,000 context window」（o3-mini 那一页同）。
    ("o3", 200_000),
    # https://developers.openai.com/api/docs/models/o4-mini「200,000 context window」。
    ("o4-mini", 200_000),
    # https://aistudio.google.com/docs/models/gemini-2.5-pro（-flash、-flash-lite 那两页同）「Input token limit 1,048,576」。
    ("gemini-2.5-", 1_048_576),
    # https://www.deepseek.com/en/news/v4-preview/「Both models support 1M context」；https://api-docs.deepseek.com/quick_start/pricing
    # deepseek-flash、deepseek-v4-pro「Context length 1M」，旧名 deepseek-v4-flash 照收。
    ("deepseek-v4", 1_000_000),
    ("deepseek-flash", 1_000_000),
    # 别的 DeepSeek（deepseek-chat、deepseek-reasoner）现在的价目页上没写，照旧 128k。
    ("deepseek-", 128_000),
)
# 设置里能填的范围（`PUT /settings/provider/profiles/{id}/context-window`）。
MIN_CONTEXT_WINDOW = 1_000
MAX_CONTEXT_WINDOW = 10_000_000
# 「现在多长」那几样读成同一刻的，最多重读几次（`thread_length`）：压一次要几秒，连着几次都撞上压完 / 撤回几乎不会有；撞满了用最后那一次。
SNAPSHOT_TRIES = 5
# 留给历史的空间不到窗口的这么多：固定那一截快把窗口占满了（常见于窗口被「请求超长」调低），回包带 `tightWindow`、不提示压缩（单子 order-compaction-fix
# 第 4 条）。
TIGHT_SHARE = 0.2


def is_wide(ch: str) -> bool:
    code = ord(ch)
    return (0x2E80 <= code <= 0x9FFF or 0xAC00 <= code <= 0xD7AF or 0xF900 <= code <= 0xFAFF or 0xFE30 <= code <= 0xFE4F
            or 0xFF00 <= code <= 0xFFEF or 0x20000 <= code <= 0x3FFFF)


def estimate_tokens(text: str) -> int:
    """按字估多少 token：中日韩文字、全角标点一字 1，别的三个字符 1（向上取整）。同第零步的量法（`worker-out/longchat/count_chat_lengths.py`）。"""
    wide = sum(1 for ch in text if is_wide(ch))
    return wide + math.ceil((len(text) - wide) / 3)


def _part_text(part: Any) -> str:
    """一个 part 发给模型时大约是什么字：工具调用是名字 + 参数，回包是名字 + 发出去的那一串，校验没过是那一段提示，别的是它的文字。"""
    kind = getattr(part, "part_kind", None)
    try:
        if kind == "tool-call":
            return f"{part.tool_name}{part.args_as_json_str()}"
        if kind == "tool-return":
            return f"{part.tool_name}{part.model_response_str()}"
        if kind == "retry-prompt":
            return str(part.model_response())
    except (TypeError, ValueError):
        return ""
    content = getattr(part, "content", None)
    if isinstance(content, str):
        return content
    if isinstance(content, Sequence):
        return "".join(one for one in content if isinstance(one, str))
    return ""


def estimate_messages(messages: Iterable[Any]) -> int:
    return sum(estimate_tokens(_part_text(part)) for message in messages for part in getattr(message, "parts", ()))


@dataclass(frozen=True)
class RequestSize:
    """一次请求按字估有多大：`total` 是整份，`fixed` 是其中系统提示 + instructions + 工具说明（每一次请求都带、不在历史里的那一截）。"""

    total: int
    fixed: int


def estimate_request(messages: Sequence[Any], instruction_parts: Iterable[Any], tools: Iterable[Any],
                     system_prompts: Iterable[str] = ()) -> RequestSize:
    """真发出去的那一份（`before_model_request` 看到的 `ModelRequestContext`）按字估。

    `system_prompts`：agent 自己的系统提示（`Agent(system_prompt=…)` 那两段，约 2.5k）。钩子看到的 `messages` 里没有它们——AG-UI 那一路是服务商
    那一侧才放回去的（`ReinjectSystemPrompt`）——可每一次请求都真发了（单子 order-compaction-fix 第 5 条，COMPACTHINT 拿服务商收到的请求体核过）。
    ~~只算 instructions + 工具说明~~：漏了这两段，没报用量时长度少估约 2.5k。"""
    fixed = sum(estimate_tokens(str(prompt or "")) for prompt in system_prompts)
    fixed += sum(estimate_tokens(str(getattr(part, "content", "") or "")) for part in instruction_parts)
    for tool in tools:
        schema = json.dumps(getattr(tool, "parameters_json_schema", {}) or {}, ensure_ascii=False, separators=(",", ":"))
        fixed += estimate_tokens(f"{getattr(tool, 'name', '')}{getattr(tool, 'description', '') or ''}{schema}")
    return RequestSize(total=fixed + estimate_messages(messages), fixed=fixed)


def _bare(model: str) -> str:
    return model.rsplit("/", 1)[-1].strip().lower()


def known_context_window(model: str | None) -> int | None:
    if not model:
        return None
    name = _bare(model)
    return next((tokens for prefix, tokens in KNOWN_CONTEXT_WINDOWS if name.startswith(prefix)), None)


def _positive(value: Any) -> int | None:
    return value if isinstance(value, int) and not isinstance(value, bool) and value > 0 else None


def effective_context_window(profile: Mapping[str, Any] | None, model: str | None) -> dict[str, Any]:
    """这个档案里这个模型能接多长：`{tokens, source}`，`source` 是 setting（作者填的）/ table（内置的表）/ default（不知道，128k）/ learned（撞过
    「太长」记下的比上面那个小）。档案、模型都可以不给（测试换成桩的模型时没有），就是 default。"""
    from .settings import CONTEXT_WINDOWS_KEY, LEARNED_CONTEXT_WINDOWS_KEY

    authored = learned = None
    if profile is not None and model:
        windows = profile.get(CONTEXT_WINDOWS_KEY)
        authored = _positive(windows.get(model)) if isinstance(windows, Mapping) else None
        hits = profile.get(LEARNED_CONTEXT_WINDOWS_KEY)
        learned = _positive(hits.get(model)) if isinstance(hits, Mapping) else None
    known = known_context_window(model)
    tokens, source = (authored, "setting") if authored else (known, "table") if known else (DEFAULT_CONTEXT_WINDOW, "default")
    if learned is not None and learned < tokens:
        return {"tokens": learned, "source": "learned"}
    return {"tokens": tokens, "source": source}


def context_window(profile_id: str | None, model: str | None) -> dict[str, Any]:
    """同 `effective_context_window`，档案按 id 从全局设置里现读。"""
    from .settings import profile_by_id

    return effective_context_window(profile_by_id(profile_id) if profile_id else None, model)


def calibration(record: Mapping[str, Any] | None) -> float:
    """「真数 ÷ 按字估」：同一次请求（最近那一轮的第一次）服务商报的输入，除以那一次按字估的整份。没有真数、没估过是 1（不校准）。"""
    if record is None:
        return 1.0
    reported, estimated = record.get("inputTokens"), record.get("estimatedTokens")
    if not isinstance(reported, int) or reported <= 0 or not isinstance(estimated, int) or estimated <= 0:
        return 1.0
    return reported / estimated


def history_budget(window: Mapping[str, Any], record: Mapping[str, Any] | None, factor: float) -> dict[str, Any]:
    """窗口里留给历史多少（单子 order-compaction-fix 第 2、4 条）：`{fixed, space, lines, tight}`。

    - `fixed`：固定那一截——最近那一轮第一次请求里不是历史的那一截（整份 − 重发的历史：系统提示、工具说明、技能、开场上下文、作者那一句），乘校准；
      最近那一轮没记（新对话、旧轮次、夹具）就按这一刻估一份（`agent.current_fixed_tokens`：系统提示、技能、全部工具说明；开场上下文和作者那一句
      这时还不知道，不算）。
    - `space` = 窗口 − `fixed`（不小于 0）；`lines`：三条线照原比例和上限、基数换成 `space`（`compaction.lines_for`）。
    - `tight`：`space` 不到窗口的 `TIGHT_SHARE` → `{limit, fixed, limitSource}`（给前端出「留给对话的空间很少」那一句），否则 `None`。"""
    from .compaction import lines_for

    limit = int(window["tokens"])
    if record is not None:
        fixed = math.ceil(factor * max(0, int(record["estimatedTokens"]) - int(record["historyTokens"])))
    else:
        from .agent import current_fixed_tokens
        fixed = current_fixed_tokens()
    space = max(0, limit - fixed)
    tight = {"limit": limit, "fixed": fixed, "limitSource": window["source"]} if space < TIGHT_SHARE * limit else None
    return {"fixed": fixed, "space": space, "lines": lines_for(space), "tight": tight}


def thread_length(package: str | Path, thread_id: str, *, profile_id: str | None = None, model: str | None = None) -> dict[str, Any]:
    """这条对话现在多长（`GET /agent/threads/{thread_id}/length`）：

    - `tokens`：**能压的那几轮**一共多大——上次摘要之后、重发的那几轮（瘦身、指针之后），乘 `calibration`（单子 order-compaction-fix）。三条线
      都拿它比。~~下一轮第一次请求的整份~~：那一份挪到 `requestTokens`。`source` 是 reported（校准用的真数有：最近那一轮第一次请求服务商报了）/
      estimated（没真数，按字估、不乘）。
    - `estimatedTokens`：`tokens` 没乘校准的那一份。
    - `roundTokens`：现在重发的历史里每一轮多大（发出去的那几轮、按先后；压过的，第一轮里带着摘要），乘过校准。
    - `requestTokens`：下一轮第一次请求大约多大（固定那一截 + 现在重发的历史，乘校准），只给看，不拿它判断。
    - `fixedTokens` / `historySpace`：固定那一截、窗口里留给历史的空间（`history_budget`）。
    - `limit` / `limitSource`：模型能接多长（`context_window`）。档案、模型不给就用这条对话最近那一轮记下的（`round_model`）。
    - `lines`：三条线，基数是 `historySpace`（`compaction.lines_for`）。
    - `compressibleRounds`：现在按控制线切（`compaction.choose_cut`）会压掉几轮；0 就是没什么可压。
    - `suggestCompress`：该不该提示「这条对话已经很长了」——`tokens` 过提示线、`compressibleRounds` > 0、不是 `tightWindow` 三样都满足。
    - `tightWindow`：固定那一截快把窗口占满了（留给历史的空间不到窗口的 `TIGHT_SHARE`）→ `{limit, fixed, limitSource}`，否则 `null`。
    - `compaction`：压缩的状态（`compaction.state`：在不在压、正在用的那一份、最近一次试的结果）。
    """
    from .collab import (
        CollaborationNotFound,
        first_request_size,
        load_history_rounds,
        round_model_of_latest,
        thread_status,
    )
    from .compaction import choose_cut, state

    # 已删除的整条不发给模型，也就没有「现在多长」（单 35）；已归档的照常量。
    if thread_status(package, thread_id) in (None, "deleted"):
        raise CollaborationNotFound("没有这条对话")
    # 轮次、第一次请求那一份、压缩状态要是同一刻的（LENFIX，CONTROL 11-11）：压完正好落在几次读之间，回包会是「active 有了、数还是压之前的」，
    # 后台判「要不要再压」（`compaction.after_round` 也读这一个函数）会压完又压。先读压缩状态、读轮次、再读一次压缩状态：正在用的那一份摘要和
    # 最近一次结果两次一样，中间那一次读到的轮次就是按它切的；不一样（压完 / 撤回落在中间）就重读。
    # 能压的那几轮（`whole` 里摘要管的那几轮之后）：整段读一份（`with_summary=False`，同 `compaction._compact` 切的那一份）；有正在用的摘要时另读
    # 发出去的那一份（摘要管的不发、留下的第一轮带着摘要），两份差几轮就是摘要管了几轮。没压过的两份一样，只读一次。
    for _ in range(SNAPSHOT_TRIES):
        before = state(package, thread_id)
        whole = load_history_rounds(package, thread_id, with_summary=False)
        rounds = load_history_rounds(package, thread_id) if before["active"] is not None else whole
        record = first_request_size(package, thread_id)
        compaction = state(package, thread_id)
        if (before["active"], before["last"]) == (compaction["active"], compaction["last"]):
            break
    factor = calibration(record)
    sizes = [estimate_messages(one) for one in rounds]
    open_sizes = [estimate_messages(one) for one in whole[max(0, len(whole) - len(rounds)):]]
    history = [math.ceil(factor * size) for size in open_sizes]
    around = max(0, record["estimatedTokens"] - record["historyTokens"]) if record is not None else 0
    reported = record is not None and isinstance(record.get("inputTokens"), int) and record["inputTokens"] > 0
    if profile_id is None and model is None:
        used = round_model_of_latest(package, thread_id)
        if used is not None:
            profile_id, model = used
    window = context_window(profile_id, model)
    budget = history_budget(window, record, factor)
    tokens = sum(history)
    cut = choose_cut(history, budget["lines"]["control"])
    return {
        "tokens": tokens, "source": "reported" if reported else "estimated", "estimatedTokens": sum(open_sizes),
        "calibration": round(factor, 4), "roundTokens": [math.ceil(factor * size) for size in sizes],
        "requestTokens": math.ceil(factor * (around + sum(sizes))), "fixedTokens": budget["fixed"], "historySpace": budget["space"],
        "limit": window["tokens"], "limitSource": window["source"], "lines": budget["lines"],
        "compressibleRounds": cut, "suggestCompress": tokens >= budget["lines"]["prompt"] and cut > 0 and budget["tight"] is None,
        "tightWindow": budget["tight"], "compaction": compaction,
    }
