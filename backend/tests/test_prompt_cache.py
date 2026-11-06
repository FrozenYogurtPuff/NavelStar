"""让对话吃得到服务商的提示词缓存（作者 2026-10-05：「检查现在ai交互过程中是否设置了prompt caching，如果没有请进行配置」）。

几家服务商都按「请求开头一模一样的那一段」自动缓存，吃不吃得到全看每一轮发出去的开头稳不稳。这里**走产品入口**（`agent.dispatch`，
AG-UI 那一层的 `ReinjectSystemPrompt` 照样在），用产品的模型类（`EffortRetryModel`），只在最底层（`/chat/completions` 那一下）把发出去
的请求原样记下来——不直接调 `_map_messages` 下结论。

排法：总说明、工具 → 技能清单 → 整段历史 → **这一轮会变的那一段**（焦点、前情提要、本轮上下文清单、方向、提议结局）→ 作者这一轮的话。

这里比的是**我们发出去的那一串**；中转转成 Gemini / Claude 原生格式之后服务商看到的那一串（所有 system 收回开头），由
`test_cache_cross_round.py` 比——这里拦不住 10-11 那一回：发出去的逐字稳，到了中转那边本轮那一段又排回了开头。
"""
from __future__ import annotations

import asyncio
import json
import logging
from pathlib import Path
from typing import Any

import httpx2
import pytest

import backend.agent as agent_module
import backend.settings as settings_module
from backend.history_pointers import POINTER_NOTE
from backend.settings import AUTHOR_WORDS_LEAD, OPENING_LEAD, ROUND_TEXT_LEAD, app_data_dir
from backend.skills import SKILLS_OVERVIEW_HINT, SKILLS_RULE_HEAD, SKILLS_RULE_TAIL

THREAD = "cache-thread"
ROUND_MARK = "本轮开场上下文清单"
SECRET = "sk-test-secret-must-not-reach-the-log-7f3a"


@pytest.fixture(autouse=True)
def _fresh_provider_memory(monkeypatch: pytest.MonkeyPatch) -> None:
    """「哪一家点名不认哪一项」是进程里记住的；每条测试从头记。"""
    monkeypatch.setattr(settings_module, "_EFFORT_CEILING", {})
    monkeypatch.setattr(settings_module, "_CACHE_KEY_UNSUPPORTED", set())


def _chunk(delta: dict[str, Any] | None, finish: str | None = None, usage: dict[str, Any] | None = None) -> str:
    payload: dict[str, Any] = {"id": "c", "object": "chat.completion.chunk", "created": 0, "model": "demo",
                               "choices": [] if delta is None else [{"index": 0, "delta": delta, "finish_reason": finish}]}
    if usage is not None:
        payload["usage"] = usage
    return "data: " + json.dumps(payload) + "\n\n"


def _model(requests: list[dict[str, Any]], *, read_first: bool = False, usage: dict[str, Any] | None = None,
           reject_cache_key: bool = False) -> Any:
    """一个假服务商：记下每一次请求的请求体，按次序回话。

    - `read_first`：第一次请求回一个 `read_chapter(c3)` 的工具调用（历史里有一大段工具回来的正文，和真聊天一个体量）；
    - `usage`：每一次回话最后带一段用量（服务商在 `stream_options.include_usage` 下就是这么给的）；
    - `reject_cache_key`：请求里带了 `prompt_cache_key` 就 400，错误里点名它（不认这个参数的兼容服务商就这么回）。
    """
    from openai import AsyncOpenAI
    from pydantic_ai.providers.openai import OpenAIProvider

    def handler(request: httpx2.Request) -> httpx2.Response:
        body = json.loads(request.content)
        requests.append(body)
        if reject_cache_key and "prompt_cache_key" in body:
            return httpx2.Response(400, json={"error": {"message": "Unrecognized request argument supplied: prompt_cache_key",
                                                        "type": "invalid_request_error"}})
        if read_first and len(requests) == 1:
            call = {"index": 0, "id": "call-read", "type": "function",
                    "function": {"name": "read_chapter", "arguments": json.dumps({"chapter_id": "c3"})}}
            text = _chunk({"role": "assistant", "tool_calls": [call]}) + _chunk({}, "tool_calls")
        else:
            text = _chunk({"role": "assistant", "content": f"第 {len(requests)} 次回答"}) + _chunk({}, "stop")
        if usage is not None:
            text += _chunk(None, usage=usage)
        return httpx2.Response(200, headers={"content-type": "text/event-stream"}, content=(text + "data: [DONE]\n\n").encode())

    client = AsyncOpenAI(base_url="http://fake/v1", api_key=SECRET,
                         http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)))
    return settings_module.EffortRetryModel("demo", provider=OpenAIProvider(openai_client=client))


def _round(package: Path, run_id: str, user_message: str, context_text: str) -> None:
    """走产品入口发一轮（焦点在第 3 章、带前情提要），把回包读完。"""
    from starlette.requests import Request

    body = json.dumps({
        "threadId": THREAD, "runId": run_id,
        "messages": [{"id": run_id, "role": "user", "content": user_message}],
        "tools": [], "context": [], "forwardedProps": {"contextText": context_text, "includeRecap": True},
    }, ensure_ascii=False).encode()
    count = 0

    async def receive() -> dict[str, object]:
        nonlocal count
        count += 1
        if count == 1:
            return {"type": "http.request", "body": body, "more_body": False}
        await asyncio.sleep(3600)
        return {"type": "http.request", "body": b"", "more_body": False}

    async def run() -> None:
        request = Request({"type": "http", "method": "POST", "path": "/agent/chat", "headers": [(b"content-type", b"application/json")], "query_string": b""}, receive)
        response = await agent_module.dispatch(request, str(package), thread_id=THREAD, now_time_id="t3",
                                               focus={"kind": "chapter", "id": "c3"})
        chunks = [chunk async for chunk in response.body_iterator]
        assert "RUN_ERROR" not in "".join(c.decode() if isinstance(c, bytes) else c for c in chunks)

    asyncio.run(run())


def _put_skills() -> None:
    for folder, name, description in (("style", "文风", "写打斗时看"), ("names", "起名", "给新人物起名时看")):
        skill = app_data_dir() / "skills" / folder
        skill.mkdir(parents=True)
        (skill / "SKILL.md").write_text(f"---\nname: {name}\ndescription: {description}\n---\n正文", encoding="utf-8")


def _main(requests: list[dict[str, Any]]) -> list[list[dict[str, Any]]]:
    """对话那几次请求（带着工具的）。读章时顺手写摘要那一下是另一次请求、不带工具，不算。"""
    return [request["messages"] for request in requests if "tools" in request]


def _is_round_text(message: dict[str, Any]) -> bool:
    """这一轮那一段：和作者这一轮的话合成的那一条 user，开头写明 `ROUND_TEXT_LEAD`。~~一条 system~~：转 Gemini / Claude 原生格式的中转
    把所有 system 收回开头（作者 10-11）；~~单独一条 user~~：两条 user 挨着（CONTROL 10-12）。见 `test_cache_cross_round.py`。
    第 1 轮那一条前面还有开场盘点（合成了一条，单子 order-be-request-shape I5）：盘点开头、空一行接着「本轮开场」的也算。"""
    content = str(message.get("content"))
    opens = content.startswith(ROUND_TEXT_LEAD) or (content.startswith(OPENING_LEAD) and f"\n\n{ROUND_TEXT_LEAD}" in content)
    return message["role"] == "user" and opens and ROUND_MARK in content


def _as_replayed(messages: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """下一轮重放时这一串的样子：这一轮那一段不存进历史，合成的那一条换回作者原话（`round.user_message`）。第 1 轮那一条重放时开场盘点还在、
    后面是「作者这一轮的话：」那一行和原话（I5，`settings.opening_with_first_words`）。"""
    lead = f"\n\n{AUTHOR_WORDS_LEAD}\n"
    replayed: list[dict[str, Any]] = []
    for message in messages:
        if not _is_round_text(message):
            replayed.append(message)
            continue
        content = str(message["content"])
        words = content.split(lead, 1)[1]
        if content.startswith(OPENING_LEAD):
            opening = content.split("\n\n" + ROUND_TEXT_LEAD, 1)[0]
            replayed.append({"role": "user", "content": f"{opening}{lead}{words}"})
        else:
            replayed.append({"role": "user", "content": words})
    return replayed


CONTEXTS = ["【当前章】第3章 青绫纸（第一轮）", "【当前章】第3章 青绫纸\n【选区】雨落到第三更", "【当前章】第3章 青绫纸\n【笔记】第三轮多带的一张"]


def _three_rounds(package: Path, monkeypatch: pytest.MonkeyPatch) -> list[list[dict[str, Any]]]:
    _put_skills()
    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _model(requests, read_first=True))
    for at, context in enumerate(CONTEXTS, start=1):
        _round(package, f"run-{at}", f"第{at}轮：请看看这一章", context)
    main = _main(requests)
    # 第 1 轮两次（读章前、读章回来之后），第 2、3 轮各一次。
    assert len(main) == 4
    return main


def test_rounds_after_the_first_open_with_everything_the_previous_round_sent_except_its_own_round_text(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """判据：第 2、3 轮发出去的，从开头一直到上一轮那几条（含整段历史），和上一轮发出去的逐字一样；会变的那一段只出现在历史之后。

    「上一轮那几条」不含上一轮自己那一段开场：它不存进历史（`save_round` 只存这一轮模型的回复起那几条，作者那句另存），下一轮重放时
    不在了——所以拿上一轮那一串、把合成的那一条换回作者原话（`_as_replayed`），和这一轮开头比。

    第 3 步（历史指针，`history_pointers.py`）起，**唯一的例外**是这一轮刚满岁数的那一轮：离现在满 `KEEP_RECENT_ROUNDS`（0，CONTROL 10-26 定）
    轮的长读取结果换成指针。K = 0 时那就是上一轮：第 2 轮发出去时第 1 轮读回来的那一章换成了指针，只有那一条不一样（它排在第 1 轮作者那句话
    后面，第 1 轮的开场那一段本来就到那里为止）；第 3 轮比第 2 轮一条都不多（第 2 轮没读东西）。~~K = 1：第 3 轮比第 2 轮换一条~~。
    ~~第 3 轮的开头一直对到第 1 轮读回来的那一章~~：现在一直对到那一章那一条的前面（前缀的字节比法见 `test_history_pointers.py`）。
    """
    first_before_read, first_after_read, second, third = _three_rounds(seeded, monkeypatch)

    # 同一轮里，读章回来那一次的开头就是读章前那一次的整串。
    assert first_after_read[:len(first_before_read)] == first_before_read
    for previous, current, aged in ((first_after_read, second, 1), (second, third, 0)):
        kept = _as_replayed(previous)
        assert len(current) >= len(kept)
        changed = [at for at, (one, other) in enumerate(zip(current, kept, strict=False)) if one != other]
        # 不一样的只有刚换成指针的那几条工具回包（同一条、同一个 tool_call_id，内容从原文换成指针）。
        assert len(changed) == aged, changed
        for at in changed:
            assert current[at]["role"] == kept[at]["role"] == "tool"
            assert current[at]["tool_call_id"] == kept[at]["tool_call_id"]
            assert POINTER_NOTE in current[at]["content"] and POINTER_NOTE not in kept[at]["content"]
    # 第 1 轮读章回来那一次带着那一章原文（一大段工具回来的正文，同一轮里不换）；第 2、3 轮那一条是指针，指着同一章同一段区间。
    assert "雨落到第三更才停" in next(message for message in first_after_read if message["role"] == "tool")["content"]
    for later in (second, third):
        pointer = json.loads(next(message for message in later if message["role"] == "tool")["content"])
        assert (pointer["tool"], pointer["chapter_id"], pointer["paragraph_start"]) == ("read_chapter", "c3", 0)


def test_round_text_sits_right_before_this_rounds_words_and_nowhere_else(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """语义不变：模型照样收到焦点、前情提要、本轮上下文清单，只是挪到了整段历史之后，和作者这一轮的话合成一条、排在它前面。"""
    requests = _three_rounds(seeded, monkeypatch)
    rounds = [requests[0], requests[2], requests[3]]
    for at, messages in enumerate(rounds, start=1):
        marked = [index for index, message in enumerate(messages) if _is_round_text(message)]
        assert len(marked) == 1, messages
        [where] = marked
        assert str(messages[where]["content"]).endswith(f"\n\n{AUTHOR_WORDS_LEAD}\n第{at}轮：请看看这一章")
        assert where == len(messages) - 1
        # 前面只有系统提示、技能和历史：没有哪一条带着焦点、前情提要、上下文清单。
        for earlier in messages[:where]:
            for words in ("当前焦点是", "前情提要", ROUND_MARK):
                assert words not in str(earlier.get("content")), earlier
        said = str(messages[where]["content"])
        assert "当前焦点是chapter，id 为 c3。" in said
        assert "前情提要" in said
        assert CONTEXTS[at - 1] in said
    # 读章回来那一次：那一段还和作者那句话在同一条里（同一轮里不挪）。~~`requests[1][3]` / `[4]` 按下标认~~——2026-10-05 第一轮作者那句
    # 前面多了一条开场盘点（`test_opening_inventory.py`），下标挪了一格；按「找到那一段、它带着作者这一轮的原话」认。
    after_read = requests[1]
    [where] = [index for index, message in enumerate(after_read) if _is_round_text(message)]
    assert str(after_read[where]["content"]).endswith(f"\n\n{AUTHOR_WORDS_LEAD}\n第1轮：请看看这一章")
    assert after_read[where + 1]["role"] == "assistant"


def test_skills_section_is_the_same_text_in_the_same_place_every_round(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """技能清单只在作者改了技能才变：每一轮拼出来逐字一样（按名字排、不带时间），摆在系统提示后面、历史前面。"""
    requests = _three_rounds(seeded, monkeypatch)
    skills = [messages[2] for messages in requests]
    assert skills[0]["role"] == "system"
    assert skills[0]["content"].startswith("可用技能（网文写作的专家做法和作者自己的做法说明，按需取用）：\n- 文风：写打斗时看\n- 起名：给新人物起名时看")
    # 清单里没有「内置技能总览」：段尾只有规矩前后两段（派单 C6）。
    assert skills[0]["content"].endswith(f"\n{SKILLS_RULE_HEAD}{SKILLS_RULE_TAIL}")
    assert all(one == skills[0] for one in skills)


def test_with_a_skills_overview_the_sent_skills_section_points_to_it(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """真发出去的那一条「可用技能」（服务商收到的 messages）：清单里有能用的「内置技能总览」，段尾是 HEAD → HINT → TAIL（派单 C6；10-11 改名）。"""
    _put_skills()
    overview = app_data_dir() / "skills" / "overview"
    overview.mkdir(parents=True)
    (overview / "SKILL.md").write_text("---\nname: 内置技能总览\ndescription: 各技能管哪一层\n---\n正文", encoding="utf-8")
    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _model(requests))
    _round(seeded, "run-1", "第1轮", "")
    [skills] = [message for message in _main(requests)[0] if str(message.get("content")).startswith("可用技能")]
    assert skills["role"] == "system"
    # 清单按名字排，「内置技能总览」那一行不一定在最后；段尾是那三句。
    assert "\n- 内置技能总览：各技能管哪一层\n" in skills["content"]
    assert skills["content"].endswith(f"\n{SKILLS_RULE_HEAD}{SKILLS_OVERVIEW_HINT}{SKILLS_RULE_TAIL}")


def test_every_round_carries_the_thread_id_as_the_prompt_cache_key(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _model(requests))
    _round(seeded, "run-1", "第1轮", "")
    _round(seeded, "run-2", "第2轮", "")
    assert [request.get("prompt_cache_key") for request in requests if "tools" in request] == [THREAD, THREAD]


def test_a_provider_that_names_prompt_cache_key_as_unsupported_is_retried_without_it_and_remembered(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """不认这个参数的服务商点名拒了：这一次去掉它重发（作者看不到报错），下一轮起不再带。"""
    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _model(requests, reject_cache_key=True))
    _round(seeded, "run-1", "第1轮", "")
    _round(seeded, "run-2", "第2轮", "")
    sent = [request.get("prompt_cache_key") for request in requests if "tools" in request]
    # 第 1 轮：带着被拒（400）→ 去掉重发；第 2 轮：一开始就不带。
    assert sent == [THREAD, None, None]


def test_an_error_that_does_not_name_prompt_cache_key_is_not_retried(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """只认点名：别的 400 照常往上抛，不去掉参数乱重发。"""
    from openai import AsyncOpenAI
    from pydantic_ai.providers.openai import OpenAIProvider

    requests: list[dict[str, Any]] = []

    def handler(request: httpx2.Request) -> httpx2.Response:
        requests.append(json.loads(request.content))
        return httpx2.Response(400, json={"error": {"message": "context length exceeded", "type": "invalid_request_error"}})

    client = AsyncOpenAI(base_url="http://fake/v1", api_key=SECRET, http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)))
    monkeypatch.setattr(agent_module, "configured_model",
                        lambda: settings_module.EffortRetryModel("demo", provider=OpenAIProvider(openai_client=client)))
    with pytest.raises(AssertionError):
        _round(seeded, "run-1", "第1轮", "")
    assert [request.get("prompt_cache_key") for request in requests] == [THREAD]
    assert settings_module._CACHE_KEY_UNSUPPORTED == set()


def test_effort_step_down_and_cache_key_drop_share_one_retry_loop(monkeypatch: pytest.MonkeyPatch) -> None:
    """两项都被点名（思考深度要 `max` 这家没这么高、缓存键这家不认）：`max` 先退到 `high`、缓存键整格去掉，各记各的；下一轮一次就过。

    这一个循环是两单并起来的（思考深度五档那一单的「高档先退 high、记上限」，提示词缓存这一单的「缓存键点名被拒去掉并记住」）。
    证伪：缓存键那一支丢了，红在第一轮（被拒那一下直接抛出来）；思考深度退回「被拒就整格扔掉」，红在第一轮第二次请求带的是不是 `high`。
    """
    from pydantic_ai.messages import ModelRequest, ModelResponse, UserPromptPart
    from pydantic_ai.models import ModelRequestParameters
    from pydantic_ai.providers.openai import OpenAIProvider

    calls: list[dict[str, Any]] = []

    async def fake_create(self: Any, messages: Any, stream: Any, model_settings: Any, request_parameters: Any) -> Any:
        sent = dict(model_settings)
        calls.append(sent)
        if sent.get("openai_reasoning_effort") in {"xhigh", "max"}:
            raise RuntimeError("400 invalid value for reasoning_effort: max")
        if "openai_prompt_cache_key" in sent:
            raise RuntimeError("400 Unrecognized request argument supplied: prompt_cache_key")
        return ModelResponse(parts=[])

    monkeypatch.setattr("pydantic_ai.models.openai.OpenAIChatModel._completions_create", fake_create)
    model = settings_module.EffortRetryModel("demo", provider=OpenAIProvider(api_key="-"))
    messages = [ModelRequest([UserPromptPart(content="hello")])]
    wanted = {"openai_reasoning_effort": "max", "openai_prompt_cache_key": THREAD}

    def sent() -> list[tuple[Any, Any]]:
        return [(one.get("openai_reasoning_effort"), one.get("openai_prompt_cache_key")) for one in calls]

    asyncio.run(model.request(messages, wanted, ModelRequestParameters()))  # type: ignore[arg-type]
    assert sent() == [("max", THREAD), ("high", THREAD), ("high", None)]
    calls.clear()
    asyncio.run(model.request(messages, wanted, ModelRequestParameters()))  # type: ignore[arg-type]
    assert sent() == [("high", None)]


@pytest.mark.parametrize(
    ("usage", "hit"),
    [
        # OpenAI 那种：命中数在 `prompt_tokens_details.cached_tokens`，pydantic-ai 映射成 `cache_read_tokens`。
        ({"prompt_tokens": 1200, "completion_tokens": 30, "total_tokens": 1230, "prompt_tokens_details": {"cached_tokens": 1000}}, 1000),
        # DeepSeek 那种：顶层的 `prompt_cache_hit_tokens`，pydantic-ai 没映射，从原始用量里取。
        ({"prompt_tokens": 1200, "completion_tokens": 30, "total_tokens": 1230,
          "prompt_cache_hit_tokens": 800, "prompt_cache_miss_tokens": 400}, 800),
    ],
)
def test_each_round_logs_one_usage_line_with_the_cache_hits_and_nothing_secret(
    seeded: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture, usage: dict[str, Any], hit: int,
) -> None:
    requests: list[dict[str, Any]] = []
    monkeypatch.setattr(agent_module, "configured_model", lambda: _model(requests, usage=usage))
    caplog.set_level(logging.INFO, logger="uvicorn.error")
    _round(seeded, "run-1", "作者这一轮的私话：青绫纸的来历", "【当前章】第3章 青绫纸\n【选区】雨落到第三更才停")
    lines = [record.getMessage() for record in caplog.records if record.getMessage().startswith("agent usage:")]
    assert len(lines) == 1, lines
    [line] = lines
    assert f"thread={THREAD}" in line
    assert "requests=1 input_tokens=1200" in line
    assert f"cache_hit_tokens={hit}" in line
    assert "output_tokens=30" in line
    # 只记数：key、作者的话、上下文清单、正文一个字都不进日志。
    logged = caplog.text
    for secret in (SECRET, "作者这一轮的私话", "青绫纸的来历", "雨落到第三更才停"):
        assert secret not in logged
