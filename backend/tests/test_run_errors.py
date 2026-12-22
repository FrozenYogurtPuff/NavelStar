"""一轮出错时说人话、一轮读太多时提醒先出结论（作者 10-21 转来的使用意见第 5 条）。

> 第一次让它审第 41—46 章时，它连读了 10 章正文、13 张卡、4 个节点（34 次工具调用，446 秒），最后 `RUN_ERROR: Streamed response ended without
> content or tool calls`，一个字没出……建议：每轮给模型一个读取预算的提示（已读多少字、还剩多少），超预算时先让它出一版结论；出错时把原因说成人话。

- 出错：走产品入口（`agent.dispatch` → 我们自己的 adapter），模型是产品的那一类（`EffortRetryModel`，OpenAI 协议），服务商回包在 httpx 那一层
  造（空流、带 context length 的 400、401、403、429、500、503、读超时、连不上）。RUN_ERROR 的 `code` 和那一句中文对得上；原文（打过码）在
  `rawEvent.detail`；认不出的照旧原文、不带 code。
- 读预算：`FunctionModel` 连读几章大章，到门槛以前的返回没有那一句，到了以后每一次都有，N 对得上。
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any, cast

import httpx2
import pytest
from pydantic_ai.exceptions import ModelAPIError, ModelHTTPError, UnexpectedModelBehavior
from pydantic_ai.messages import ModelRequest
from pydantic_ai.models.function import AgentInfo, DeltaToolCall, FunctionModel

import backend.agent as agent_module
import backend.settings as settings_module
from backend.run_errors import RUN_ERROR_SENTENCES, run_error_code
from backend.storage import create_package, sample_seed

from .conftest import run_agui_dispatch

ROOT = Path(__file__).resolve().parents[2]
THREAD = "run-errors-thread"
MODEL = "gemini-4-argon"
SECRET = "sk-run-errors-secret-0123456789"
# 单 copy-pass B 段（CONTROL 11-12 让 fe 和合同 frontend 那几句同一笔改）：~~后端还在不在~~
BACKEND_SAYS_CHECK = "本机服务是否在运行"


@pytest.fixture(autouse=True)
def _fresh_provider_memory(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(settings_module, "_EFFORT_CEILING", {})
    monkeypatch.setattr(settings_module, "_CACHE_KEY_UNSUPPORTED", set())
    monkeypatch.setattr(settings_module, "_CACHE_CONTROL_UNSUPPORTED", set())
    monkeypatch.setattr(settings_module, "_CACHE_TTL_UNSUPPORTED", set())


def test_the_sentences_are_the_shared_contract_word_for_word() -> None:
    contract = json.loads((ROOT / "contracts" / "run-errors.json").read_text(encoding="utf-8"))
    assert RUN_ERROR_SENTENCES == contract["backend"]
    # 「看看后端还在不在」只给连不上后端那一类（前端认），后端那几句一句都不说。
    assert all(BACKEND_SAYS_CHECK not in sentence for sentence in RUN_ERROR_SENTENCES.values())
    assert BACKEND_SAYS_CHECK in contract["frontend"]["backend_unreachable"]["remedy"]


# ---------------------------------------------------------------------------
# 出错：产品入口 + 产品的模型类，服务商回包在 httpx 那一层造
# ---------------------------------------------------------------------------


def _sse(text: str) -> httpx2.Response:
    return httpx2.Response(200, headers={"content-type": "text/event-stream"}, content=text.encode())


def _status(status: int, body: Any) -> httpx2.Response:
    return httpx2.Response(status, json=body)


def _raise(error: Any) -> Any:
    """httpx 那一层就断了（读超时、连不上）：`error` 是 httpx 的那一类异常。"""
    def answer(request: httpx2.Request) -> httpx2.Response:
        raise error("服务商那边没动静", request=request)
    return answer


def _model(answer: Any) -> Any:
    from openai import AsyncOpenAI
    from pydantic_ai.providers.openai import OpenAIProvider

    def handler(request: httpx2.Request) -> httpx2.Response:
        if "tools" not in json.loads(request.content):  # 读章顺手写摘要那一下不算
            return _sse('data: {"id":"s","object":"chat.completion.chunk","created":0,"model":"m","choices":[{"index":0,"delta":'
                        '{"role":"assistant","content":"摘要"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n')
        return answer(request) if callable(answer) else answer

    client = AsyncOpenAI(base_url="https://relay.example/v1", api_key=SECRET, max_retries=0,
                         http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)))
    return settings_module.EffortRetryModel(MODEL, provider=OpenAIProvider(openai_client=client))


def _events(stream: str) -> list[dict[str, Any]]:
    return [json.loads(line[len("data: "):]) for line in stream.splitlines() if line.startswith("data: ")]


def _run_error(seeded: Path, monkeypatch: pytest.MonkeyPatch, answer: Any) -> dict[str, Any]:
    monkeypatch.setattr(agent_module, "configured_model", lambda: _model(answer))
    status, streamed = run_agui_dispatch(seeded, THREAD, "run-1", "审一下第三章", "", {"kind": "chapter", "id": "c3"})
    assert status == 200, streamed
    events = _events(streamed)
    assert events[-1]["type"] == "RUN_ERROR", [event["type"] for event in events]
    return events[-1]


CONTEXT_BODY = {"error": {"message": "This model's maximum context length is 128000 tokens. However, your messages resulted in 131072 tokens.",
                          "type": "invalid_request_error", "code": "context_length_exceeded"}}


@pytest.mark.parametrize(("answer", "code", "raw"), [
    pytest.param(_sse("data: [DONE]\n\n"), "empty_reply", "Streamed response ended without content or tool calls", id="empty-stream"),
    pytest.param(_status(400, CONTEXT_BODY), "context_too_long", "maximum context length", id="400-context-length"),
    pytest.param(_status(401, {"error": {"message": f"Incorrect API key provided: {SECRET}", "code": "invalid_api_key"}}),
                 "provider_auth", "status=401", id="401"),
    pytest.param(_status(403, {"error": {"message": "This model is not enabled for your account"}}), "provider_auth", "status=403", id="403"),
    # 404 单独一类（CONTROL 10-21 定），不并进密钥那一句。
    pytest.param(_status(404, {"error": {"message": f"The model `{MODEL}` does not exist", "code": "model_not_found"}}),
                 "provider_not_found", "status=404", id="404"),
    pytest.param(_status(429, {"error": {"message": "Rate limit reached for requests"}}), "provider_rate_limit", "status=429", id="429"),
    pytest.param(_status(500, {"error": {"message": "upstream exploded"}}), "provider_unavailable", "status=500", id="500"),
    pytest.param(_status(503, {"error": {"message": "overloaded"}}), "provider_unavailable", "status=503", id="503"),
    pytest.param(_raise(httpx2.ReadTimeout), "provider_unavailable", "timed out", id="read-timeout"),
    pytest.param(_raise(httpx2.ConnectError), "provider_unavailable", "Connection error", id="connect-error"),
])
def test_each_known_failure_becomes_a_code_and_the_sentence_with_the_raw_text_in_detail(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, answer: Any, code: str, raw: str,
) -> None:
    event = _run_error(seeded, monkeypatch, answer)
    # 变异点：不归类，这里 code 不在、message 是原文。
    assert (event.get("code"), event["message"]) == (code, RUN_ERROR_SENTENCES[code])
    detail = event["rawEvent"]["detail"]
    assert raw in detail, detail
    assert SECRET not in detail and SECRET not in json.dumps(event, ensure_ascii=False)


def test_an_unknown_failure_keeps_its_raw_text_and_has_no_code(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    event = _run_error(seeded, monkeypatch, _status(400, {"error": {"message": "Unsupported parameter: 'top_k'"}}))
    assert "code" not in event
    assert "Unsupported parameter: 'top_k'" in event["message"]
    assert BACKEND_SAYS_CHECK not in event["message"]
    assert "Unsupported parameter" in event["rawEvent"]["detail"]


@pytest.mark.parametrize(("error", "code"), [
    pytest.param(UnexpectedModelBehavior("Streamed response ended without content or tool calls"), "empty_reply", id="empty"),
    pytest.param(ModelHTTPError(400, MODEL, {"error": {"type": "invalid_request_error", "message": "prompt is too long: 210000 tokens > 200000 maximum"}}),
                 "context_too_long", id="anthropic-prompt-too-long"),
    pytest.param(ModelHTTPError(400, MODEL, {"error": {"message": "The input token count (1234567) exceeds the maximum number of tokens allowed (1048576)."}}),
                 "context_too_long", id="gemini-input-token-count"),
    pytest.param(ModelHTTPError(500, MODEL, {"error": {"message": "context window exceeded"}}), "context_too_long", id="relay-500-context-window"),
    pytest.param(ModelAPIError(MODEL, "too many tokens in this request"), "context_too_long", id="stream-error-too-many-tokens"),
    pytest.param(ModelHTTPError(413, MODEL, "Request Entity Too Large"), "context_too_long", id="413"),
    pytest.param(ModelHTTPError(400, MODEL, {"error": {"message": "max_tokens is too large: 200000. This model supports at most 8192 completion tokens"}}),
                 None, id="max-tokens-is-not-context"),
    pytest.param(ModelHTTPError(404, MODEL, {"error": {"message": "model not found"}}), "provider_not_found", id="404"),
    pytest.param(ModelHTTPError(400, MODEL, {"error": {"message": "Unsupported parameter: 'top_k'"}}), None, id="400-bad-parameter"),
    pytest.param(UnexpectedModelBehavior("Tool 'read_chapter' exceeded max retries count of 3"), None, id="tool-retries"),
    pytest.param(RuntimeError("我们自己的代码抛了"), None, id="our-own-bug"),
    # —— AITRUST 第 5 条：余额不足 / 额度用完 / 欠费（出处见 worker-out/aitrust/provider-errors.md）——
    pytest.param(ModelHTTPError(402, MODEL, {"message": "Insufficient Balance", "type": "unknown_error", "code": "invalid_request_error"}),
                 "provider_billing", id="deepseek-402-insufficient-balance"),
    pytest.param(ModelHTTPError(429, MODEL, {"message": "You exceeded your current quota, please check your plan and billing details.",
                                             "type": "insufficient_quota", "code": "insufficient_quota"}), "provider_billing", id="openai-429-insufficient-quota"),
    pytest.param(ModelHTTPError(429, MODEL, {"message": "The balance for this request is depleted.", "type": "insufficient_quota",
                                             "code": "credit_balance_exhausted"}), "provider_billing", id="openai-429-credit-balance-exhausted"),
    pytest.param(ModelHTTPError(400, MODEL, {"type": "invalid_request_error", "message": "Your credit balance is too low to access the Anthropic API."}),
                 "provider_billing", id="anthropic-400-credit-balance"),
    pytest.param(ModelHTTPError(402, MODEL, {"type": "billing_error", "message": "There's an issue with your billing or payment information."}),
                 "provider_billing", id="anthropic-402-billing-error"),
    pytest.param(ModelHTTPError(429, MODEL, {"type": "rate_limit_error", "message": "You have reached your API usage limits: ...",
                                             "details": {"error_code": "enforced_spend_limit_reached"}}), "provider_billing", id="anthropic-429-spend-limit"),
    pytest.param(ModelHTTPError(402, MODEL, {"error": {"code": 402, "message": "Your Prepay credit balance is depleted.", "status": "payment_required"}}),
                 "provider_billing", id="gemini-402-prepay"),
    pytest.param(ModelHTTPError(400, MODEL, {"code": "Arrearage", "message": "Access denied, please make sure your account is in good standing."}),
                 "provider_billing", id="qwen-arrearage"),
    # —— 真的只是太频繁：通义的 `Throttling.AllocationQuota/insufficient_quota` 是每分钟 token 数限流，不是欠费 ——
    pytest.param(ModelHTTPError(429, MODEL, {"error": {"message": "Rate limit reached for requests", "code": "rate_limit_exceeded"}}),
                 "provider_rate_limit", id="openai-429-rate"),
    pytest.param(ModelHTTPError(429, MODEL, {"code": "Throttling.AllocationQuota", "message": "Allocated quota exceeded, please increase your quota limit.",
                                             "type": "insufficient_quota"}), "provider_rate_limit", id="qwen-429-tpm-throttling"),
    pytest.param(ModelHTTPError(429, MODEL, {"message": "Rate Limit Reached"}), "provider_rate_limit", id="deepseek-429"),
    # —— 内容被拦 ——
    pytest.param(ModelHTTPError(400, MODEL, {"message": "Content Exists Risk", "type": "invalid_request_error", "code": "invalid_request_error"}),
                 "provider_content_blocked", id="deepseek-400-content-risk"),
    pytest.param(ModelHTTPError(400, MODEL, {"code": "DataInspectionFailed", "message": "Input or output data may contain inappropriate content."}),
                 "provider_content_blocked", id="qwen-data-inspection"),
    # —— 模型名错、却回 400 的 ——
    pytest.param(ModelHTTPError(400, MODEL, {"message": "Model Not Exist", "type": "invalid_request_error", "code": "invalid_request_error"}),
                 "provider_not_found", id="deepseek-400-model-not-exist"),
    pytest.param(ModelHTTPError(400, MODEL, {"code": "InvalidParameter", "message": "Model not exist."}), "provider_not_found", id="qwen-400-model-not-exist"),
    pytest.param(ModelHTTPError(400, MODEL, {"error": {"message": "The model `gpt-9` does not exist or you do not have access to it."}}),
                 "provider_not_found", id="relay-400-model-does-not-exist"),
])
def test_how_each_providers_wording_is_classified(error: BaseException, code: str | None) -> None:
    assert run_error_code(error) == code


def test_a_stream_cut_by_moderation_with_nothing_written_and_the_step_limit_are_their_own_kinds() -> None:
    """判据：流里 content_filter 一个字都没有（pydantic-ai 抛 `ContentFilterError`）→ 内容被拦；一轮请求数到顶（`UsageLimitExceeded`
    request_limit）→ 步数到顶那一句，写的是 100 步。"""
    from pydantic_ai.exceptions import ContentFilterError, UsageLimitExceeded

    from backend.run_errors import STEP_LIMIT, STEP_LIMIT_REQUESTS

    assert run_error_code(ContentFilterError("Content filter triggered. Finish reason: 'content_filter'", body="[]")) == "provider_content_blocked"
    assert run_error_code(UsageLimitExceeded("The next request would exceed the request_limit of 100")) == STEP_LIMIT
    assert STEP_LIMIT_REQUESTS == 100 and "100 步" in RUN_ERROR_SENTENCES[STEP_LIMIT]


# ---------------------------------------------------------------------------
# 读预算
# ---------------------------------------------------------------------------


class _Registry:
    def __init__(self) -> None:
        self.tools: dict[str, bool] = {}

    def tool(self, function: Any, *, name: str, sequential: bool = False, **_: Any) -> None:
        self.tools[name] = sequential


def test_the_read_budget_counts_every_read_only_tool_from_the_registry() -> None:
    """名单从登记处对：只读的（不是 sequential 的）都算，只有 `offer_directions`（不读东西）不算。新加一个读工具不进名单就红。"""
    registry = _Registry()
    agent_module._register_tools(registry)
    assert agent_module.READ_BUDGET_TOOLS | {"offer_directions"} == {name for name, sequential in registry.tools.items() if not sequential}


@pytest.fixture
def big_book(tmp_path: Path) -> Path:
    """第 1–4 章各 30 段、每段 700 字（一章读回来两万多字），别的同样例书。"""
    seed = sample_seed()
    for chapter in seed["chapters"][:4]:
        chapter["text"] = "\n\n".join(f"{chapter['id']}第{number}段" + "字" * 700 for number in range(30))
        chapter["beats"] = []
    package = tmp_path / "大章.navelstar"
    create_package(package, seed)
    return package


def _read_round(package: Path, monkeypatch: pytest.MonkeyPatch, reads: list[tuple[str, dict[str, Any]]],
                thread: str = THREAD) -> list[dict[str, Any]]:
    """模型一步读一样（`reads` 的先后），读完说一句。交回每一次工具返回给模型的那一份（按先后）。每一次另起一条对话（`thread`）：同一条对话
    下一轮的消息里带着上一轮的工具返回。"""
    returns: list[dict[str, Any]] = []
    step = 0

    async def stream(messages: list[Any], info: AgentInfo):
        nonlocal step
        if not info.function_tools:  # 读章顺手写摘要那一下
            yield "摘要"
            return
        if step < len(reads):
            name, args = reads[step]
            step += 1
            yield {0: DeltaToolCall(name=name, json_args=json.dumps(args, ensure_ascii=False), tool_call_id=f"read-{step}")}
            return
        returns.extend(cast(dict[str, Any], part.content) for message in messages if isinstance(message, ModelRequest)
                       for part in message.parts if part.part_kind == "tool-return")
        yield "读完了。"

    monkeypatch.setattr(agent_module, "configured_model", lambda: FunctionModel(stream_function=stream))
    status, streamed = run_agui_dispatch(package, thread, "run-1", "审第一到四章", "", {"kind": "chapter", "id": "c1"})
    assert status == 200 and "RUN_ERROR" not in streamed, streamed[-600:]
    assert len(returns) == len(reads)
    return returns


def test_past_the_read_budget_every_read_ends_with_the_reminder_and_not_before(big_book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    reads = [("list_chapters", {}), *[("read_chapter", {"chapter_id": f"c{number}"}) for number in range(1, 5)],
             ("read_material", {"title_or_id": "m1"})]
    returns = _read_round(big_book, monkeypatch, reads)
    total = 0
    crossed = False
    for content in returns:
        note = content.pop(agent_module.READ_BUDGET_KEY, None)
        total += len(json.dumps(content, ensure_ascii=False, default=str))
        crossed = crossed or total >= agent_module.READ_BUDGET_CHARS
        # 变异点：门槛前就加，前两次这里不是 None；门槛后不加，后几次这里是 None。
        assert note == (agent_module.read_budget_note(total) if crossed else None), (total, note)
    # 这本书读到第 3 章过的门槛（列目录 + 两章两万多字），之后第 3、4 章、那一份资料都带着。
    assert [agent_module.READ_BUDGET_KEY in content for content in _read_round(big_book, monkeypatch, reads, f"{THREAD}-2")] == [
        False, False, False, True, True, True,
    ]


def test_the_reminder_reads_the_total_in_wan_rounded_half_up_to_one_place() -> None:
    sentence = "（本轮已读约 {} 万字，内容已经很多。先根据已经读到的给出结论；确实还要再读，先说要读什么、为什么。）"
    assert agent_module.read_budget_note(50_000) == sentence.format("5")
    assert agent_module.read_budget_note(52_345) == sentence.format("5.2")
    assert agent_module.read_budget_note(52_500) == sentence.format("5.3")
    assert agent_module.read_budget_note(59_999) == sentence.format("6")
    assert agent_module.read_budget_note(123_456) == sentence.format("12.3")


def test_proposals_are_not_reads_and_get_no_reminder(big_book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """过了门槛以后提议照旧，回包里没有那一句（只提醒读，不拦、不碰别的工具）。"""
    reads: list[tuple[str, dict[str, Any]]] = [*[("read_chapter", {"chapter_id": f"c{number}"}) for number in range(1, 4)],
                                               ("propose_outline", {"scope": "chapter", "id": "c1", "outline": "新章纲", "rationale": "试"})]
    returns = _read_round(big_book, monkeypatch, reads)
    assert agent_module.READ_BUDGET_KEY in returns[2]
    assert "error" not in returns[3] and agent_module.READ_BUDGET_KEY not in returns[3]


def test_hitting_the_step_limit_says_so_keeps_what_was_done_and_carry_on_continues(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """判据（AITRUST 第 5 条）：一轮的步数显式是 100（~~库默认 50~~）；到顶说「本轮已达到 100 步上限……发送「继续」可以接着做。」；这一轮已经提出的提议
    留在提议列表里、读过的东西留在历史里；作者发「继续」，下一轮真能接着做（历史里有上一轮的读和提议）。变异点：不设 usage_limits；到顶不存这一轮。"""
    from backend.change_set import list_thread_items
    from backend.collab import load_history
    from backend.run_errors import STEP_LIMIT, STEP_LIMIT_REQUESTS

    asked = {"n": 0}
    seen_second: list[str] = []

    async def stream(messages: list[Any], _info: AgentInfo) -> Any:
        from pydantic_ai.messages import UserPromptPart

        asked["n"] += 1
        said = json.dumps([getattr(part, "content", None) for message in messages for part in getattr(message, "parts", [])],
                          ensure_ascii=False, default=str)
        prompts = [part.content for message in messages for part in getattr(message, "parts", [])
                   if isinstance(part, UserPromptPart) and isinstance(part.content, str)]
        if prompts and prompts[-1].rstrip().endswith("继续") and "第一步提的" in said:
            seen_second.append(said)
            yield "接着做完了。"
            return
        if asked["n"] == 1:
            args = {"action": "remove", "id": "t0", "rationale": "第一步提的：用不上了"}
            yield {0: DeltaToolCall(name="propose_time_point", json_args=json.dumps(args, ensure_ascii=False), tool_call_id="c-propose")}
            return
        yield {0: DeltaToolCall(name="read_chapter", json_args=json.dumps({"chapter_id": "c3"}), tool_call_id=f"c-read-{asked['n']}")}

    monkeypatch.setattr(agent_module, "configured_model", lambda *a: FunctionModel(stream_function=stream))
    status, streamed = run_agui_dispatch(seeded, THREAD, "run-1", "把设定卡都核一遍", "", {"kind": "chapter", "id": "c3"})
    assert status == 200
    events = _events(streamed)
    assert events[-1]["type"] == "RUN_ERROR" and events[-1]["code"] == STEP_LIMIT
    assert events[-1]["message"] == RUN_ERROR_SENTENCES[STEP_LIMIT]
    assert asked["n"] == STEP_LIMIT_REQUESTS == 100
    [item] = list_thread_items(seeded, THREAD)
    assert item["status"] == "pending"
    history = json.dumps([getattr(part, "content", None) for message in load_history(seeded, THREAD) for part in getattr(message, "parts", [])],
                         ensure_ascii=False, default=str)
    assert "第一步提的" in history

    status, streamed = run_agui_dispatch(seeded, THREAD, "run-2", "继续", "", {"kind": "chapter", "id": "c3"})
    assert status == 200 and "RUN_ERROR" not in streamed
    assert seen_second and "接着做完了。" in streamed
