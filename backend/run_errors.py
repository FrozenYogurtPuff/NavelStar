"""一轮跑挂了，给作者的那一句（作者 10-21 转来的使用意见第 5 条：「出错时把原因说成人话」）。

从前协作栏不管出什么错都是「这一轮没有说完：<一行英文>」，结尾一句「一直这样就先看看后端还在不在」——后端好好的时候这句把人往错的方向引。
现在事件流（`agent._failure_logging_adapter` 的 `on_error`）先在这里认一遍：认出来的几类，`RUN_ERROR` 带上 `code` 和一句中文（`message`）；
认不出的照旧是原文、不带 `code`。不管认没认出来，原文都放进 `rawEvent.detail`（打过码的那一行，同记日志的 `describe_run_error`），
前端收进「详情」，作者截图给我们看。

只认后端这一侧看得见的：服务商回的状态码、回包里的话、模型那一层抛的错。流的格式不对（前端 `@ag-ui/client` 的校验器）、连不上后端，
在前端认（`frontend/src/agent/errors.ts`）。这几句和前端那几句同一份：`contracts/run-errors.json`，两边各有一条测试逐字比。

不重试（单子：会白花作者的额度）：模型客户端本来就是 `max_retries=0`（`settings.py`），这里只认、只说。
"""
from __future__ import annotations

import json
from typing import Any

EMPTY_REPLY = "empty_reply"
CONTEXT_TOO_LONG = "context_too_long"
PROVIDER_AUTH = "provider_auth"
PROVIDER_NOT_FOUND = "provider_not_found"
PROVIDER_RATE_LIMIT = "provider_rate_limit"
PROVIDER_UNAVAILABLE = "provider_unavailable"
# AITRUST 第 5 条（作者 12-22「全部修改。」）：~~余额不足、内容被拦、模型名写错（回 400 的那几家）都落到「请求失败，请重试。」~~、~~`insufficient_quota` 说成「稍后重试」~~、
# ~~步数到顶是库的英文原话~~。各家怎么报见 `worker-out/aitrust/provider-errors.md`（官方文档出处）。
PROVIDER_BILLING = "provider_billing"
PROVIDER_CONTENT_BLOCKED = "provider_content_blocked"
STEP_LIMIT = "step_limit"
# 一轮最多向模型发几次请求（`agent.dispatch` 的 `usage_limits`）：~~pydantic-ai 的默认 50~~，显式设 100。到顶照实说，已经提出的提议、读过的东西都留着
# （这一轮照「失败」存下来，`agent` 的 `persist_round(..., ended="failed")`），发「继续」接着做。
STEP_LIMIT_REQUESTS = 100
# 对话本身太长（单 33 第二步「太长失败那句话」）：一轮因为太长失败、而重发的历史是那一次请求的大头（`agent` 判，`THREAD_CAUSE_SHARE`；
# `run_error_code` 认不出它，是 `agent.refine_code` 把 `CONTEXT_TOO_LONG` 换成它）。不叫作者缩小范围——缩小范围没用，下一句照样失败；给「压缩」
# 「＋ 新对话」（前端那两颗按钮）。后端已经在后台开压，前端等它压完把这一句重发一次（流程在 `contracts/long-chat-2.json` 的 tooLong）。
THREAD_TOO_LONG = "thread_too_long"

RUN_ERROR_SENTENCES: dict[str, str] = {
    EMPTY_REPLY: "模型未返回回复，常见原因是读取的内容过多。请缩小范围（少读几章、先不读设定卡）后重试。",
    CONTEXT_TOO_LONG: "本轮内容超出了模型可接受的长度。请缩小范围后重试，或换用上下文更长的模型。",
    PROVIDER_AUTH: "服务商拒绝了请求：密钥可能有误或已过期，或该模型未开通。请在「设置 · 模型」中检查。",
    # 404 单独一类（CONTROL 10-21 定）：不并进密钥那一句——密钥对、模型名错了的，照那一句去换密钥是白忙。
    PROVIDER_NOT_FOUND: "服务商找不到该模型：模型名称可能有误，或该接口未开通此模型。请在「设置 · 模型」中检查。",
    # ~~「或额度已用完」~~：额度用完另是一类（`PROVIDER_BILLING`），稍后重试也没用。
    PROVIDER_RATE_LIMIT: "请求过于频繁，请稍后重试。",
    PROVIDER_BILLING: "服务商账户余额不足或额度已用完。请充值，或在「设置 · 模型」中换用其他服务商。",
    PROVIDER_CONTENT_BLOCKED: "服务商的内容审核拦截了本次请求。请修改相关内容后重试，或换用其他模型。",
    STEP_LIMIT: f"本轮已达到 {STEP_LIMIT_REQUESTS} 步上限，已停止。已提出的修改保留在提议列表中，发送「继续」可以接着做。",
    PROVIDER_UNAVAILABLE: "服务暂时无法响应，请稍后重试。",
    # 第二步时另放在 ~~`LONG_CHAT_SENTENCES`~~、只写在 long-chat-2.json，为的是不让前端那张逐字比的表先红；CONTROL 11-11：前后端一起合，挪进这一张。
    THREAD_TOO_LONG: "对话长度已超出模型的上下文窗口。请压缩之前的轮次，或新建对话继续。",
}

# 重发的历史占失败那一次请求按字估的整份多少以上，就算「对话本身太长」。
THREAD_CAUSE_SHARE = 0.5

# 模型那一层流完了一块都没有（pydantic-ai 各家模型类抛的原话，`UnexpectedModelBehavior`）。作者那一轮读了 10 章、13 张卡之后就是它。
EMPTY_REPLY_TEXT = "ended without content or tool calls"

# 各家说「带的内容太长」的原话（小写比）：OpenAI / DeepSeek / 走 OpenAI 协议的中转「maximum context length」「context_length_exceeded」，
# Anthropic「prompt is too long」，Gemini「input token count … exceeds the maximum number of tokens」，还有中转常见的「too many tokens」
# 「context window」「reduce the length」。~~`max_tokens`~~：那是输出上限设得太大，缩小范围没用，不算这一类。
CONTEXT_TOO_LONG_TEXTS: tuple[str, ...] = (
    "context length", "context_length", "maximum context", "context window", "too many tokens", "prompt is too long",
    "input is too long", "exceeds the maximum number of tokens", "token count exceeds", "reduce the length",
)


# 余额不足 / 额度用完 / 欠费（小写比；状态码 402 另认）：OpenAI 429 `insufficient_quota`、`credit_balance_exhausted`、`*_spend_limit_exceeded`、
# `usage_limit_exceeded`；Anthropic 402 `billing_error`、余额 400「credit balance is too low」、额度上限 `enforced_spend_limit_reached`、自设上限
# 「reached your specified api usage limits」；Gemini 402 `payment_required`、「prepay credit balance is depleted」、日额度 `quota_exceeded`；
# DeepSeek 402「Insufficient Balance」；通义 `Arrearage`「account is in good standing」、`AllocationQuota.FreeTierOnly`「free tier of the model has been exhausted」。
BILLING_TEXTS: tuple[str, ...] = (
    "insufficient_quota", "credit_balance_exhausted", "spend_limit_exceeded", "spend_limit_reached", "usage_limit_exceeded",
    "billing_error", "credit balance is too low", "reached your specified api usage limits", "reached your api usage limits",
    "payment_required", "credit balance is depleted", "quota_exceeded", "insufficient balance", "arrearage",
    "account is in good standing", "freetieronly", "free tier of the model has been exhausted", "exceeded your current quota",
)
# 通义的 `Throttling.AllocationQuota/insufficient_quota` 是每分钟 token 数限流（文档：「每秒钟或每分钟消耗Token数（TPS/TPM）触发限流」），不是欠费：
# 带「throttling」的先认成请求太频繁。
RATE_LIMIT_TEXTS: tuple[str, ...] = ("throttling", "rate_limit_exceeded", "rate limit reached", "too_many_requests", "limit_requests")
# 请求被服务商的内容审核拦下：DeepSeek 400「Content Exists Risk」；通义 400 `DataInspectionFailed`「inappropriate content」；Gemini
# `promptFeedback.blockReason`、`content_blocked`；OpenAI Responses 的 `invalid_prompt` 不认（也可能是输入格式错）。流里 `content_filter` 而且一个字都没有，
# pydantic-ai 抛 `ContentFilterError`，同一类。
CONTENT_BLOCKED_TEXTS: tuple[str, ...] = (
    "content exists risk", "datainspectionfailed", "data_inspection_failed", "inappropriate content", "content_blocked",
    "prohibited_content", "blockreason",
)
# 模型名写错、却回 400 的那几家（404 本来就认）：DeepSeek 400「Model Not Exist」（官方错误码表没写这句，实测回包）、通义 400 `InvalidParameter`
# 「Model not exist.」、`model_not_found` / 「Model can not be found.」、OpenAI 兼容中转常见的「model ... does not exist」「invalid model」。
MODEL_NOT_FOUND_TEXTS: tuple[str, ...] = (
    "model not exist", "model_not_found", "model not found", "model can not be found", "invalid model", "unknown model", "no such model",
)
_MODEL_DOES_NOT_EXIST = ("model", "does not exist")


def _chain(error: BaseException) -> list[BaseException]:
    """它自己，再往里找它是因为谁（`raise … from`、处理时又抛的），不绕圈。"""
    out: list[BaseException] = []
    current: BaseException | None = error
    while current is not None and current not in out:
        out.append(current)
        current = current.__cause__ or current.__context__
    return out


def _text(error: BaseException) -> str:
    """一个错能读出来的字：异常本身的字，加上服务商回包（`ModelHTTPError.body`、`UnexpectedModelBehavior.body`），小写。"""
    parts = [str(error)]
    body: Any = getattr(error, "body", None)
    if body is not None:
        parts.append(body if isinstance(body, str) else json.dumps(body, ensure_ascii=False, default=str))
    message = getattr(error, "message", None)
    if isinstance(message, str):
        parts.append(message)
    return " ".join(parts).lower()


def run_error_code(error: BaseException) -> str | None:
    """这一轮的错认成哪一类（`RUN_ERROR_SENTENCES` 的键）；认不出是 None（照旧原文）。

    先后有讲究：空回、超长先认（中转常把超长报成 400、500，甚至流里的一条错误），再按状态码（401 / 403、404、429、5xx），最后是连不上、超时那一类
    （`ModelAPIError` 没有状态码的那种：连不上服务商、读超时、流里一条错误对象）。
    """
    from pydantic_ai.exceptions import (
        ContentFilterError,
        ModelAPIError,
        ModelHTTPError,
        UnexpectedModelBehavior,
        UsageLimitExceeded,
    )

    chain = _chain(error)
    # 步数到顶（`STEP_LIMIT_REQUESTS`）：pydantic-ai 抛 `UsageLimitExceeded`「would exceed the request_limit」。token 上限那几种不设，不会撞上。
    if any(isinstance(one, UsageLimitExceeded) and "request_limit" in _text(one) for one in chain):
        return STEP_LIMIT
    if any(isinstance(one, ContentFilterError) for one in chain):
        return PROVIDER_CONTENT_BLOCKED
    if any(isinstance(one, UnexpectedModelBehavior) and EMPTY_REPLY_TEXT in _text(one) for one in chain):
        return EMPTY_REPLY
    text = " ".join(_text(one) for one in chain)
    if any(phrase in text for phrase in CONTEXT_TOO_LONG_TEXTS):
        return CONTEXT_TOO_LONG
    status = next((one.status_code for one in chain if isinstance(one, ModelHTTPError)), None)
    if status is not None and any(phrase in text for phrase in RATE_LIMIT_TEXTS):
        return PROVIDER_RATE_LIMIT
    if status == 402 or (status is not None and any(phrase in text for phrase in BILLING_TEXTS)):
        return PROVIDER_BILLING
    if status is not None and any(phrase in text for phrase in CONTENT_BLOCKED_TEXTS):
        return PROVIDER_CONTENT_BLOCKED
    if status == 400 and (any(phrase in text for phrase in MODEL_NOT_FOUND_TEXTS) or all(word in text for word in _MODEL_DOES_NOT_EXIST)):
        return PROVIDER_NOT_FOUND
    if status == 413:
        return CONTEXT_TOO_LONG
    if status in (401, 403):
        return PROVIDER_AUTH
    # Gemini 密钥不对回的是 400（回包 `API_KEY_INVALID`），不是 401（GEMINIPROTO，作者 11-24 加的第三种协议）。
    if status == 400 and "api_key_invalid" in text:
        return PROVIDER_AUTH
    if status == 404:
        return PROVIDER_NOT_FOUND
    if status == 429:
        return PROVIDER_RATE_LIMIT
    if status is not None and status >= 500:
        return PROVIDER_UNAVAILABLE
    if status is None and any(isinstance(one, ModelAPIError) or "timeout" in type(one).__name__.lower() for one in chain):
        return PROVIDER_UNAVAILABLE
    return None
