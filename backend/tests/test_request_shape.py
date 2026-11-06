"""请求的形状和正文模型那一份（单子 order-be-request-shape，EXP-BATCH4 单 17 · I5 / I6 / I7 / I8，作者 11-03「按建议派」）。

- I5：开场盘点和第 1 轮作者的话合成一条 user（`settings.opening_with_first_words`）——走 `/agent/chat`，在 httpx 的 transport 截服务商收到的请求体：
  第 1、2、3 轮都没有两条挨着的 user；作者第一句话前面单起一行「作者这一轮的话：」；第 2、3 轮发出去的开头逐字一样（缓存前缀）。
- I6：正文模型那一份的开场清单照交接单写的那一处（`writer.target_opening`）——从 c8 批准一张写 c3 的交接单：那一份里没有 c8 的正文和 t5 那一版的卡；
  在 c3 批准照旧是前端发来的那一份。
- I7：拉模型列表没成按状态码说（`settings.model_list_failure_reason`）——403 / 404 / 429 / 5xx / 回的不是模型列表各有各的话，真连不上才说「无法连接」。
- I8：「别重复」拿带段号的正文去找：开场里已有整章时不再附；没有时照旧附。
这里的字写死、不读代码里的常量（只动代码那一边要红）。
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import httpx2
import pytest
from fastapi.testclient import TestClient

import backend.agent as agent_module
import backend.settings as settings_module
import backend.writer as writer_module
from backend.agent_tools import _addressable_paragraphs, numbered_text
from backend.app import create_app
from backend.storage import load_work, seed_package

from .test_writer_handoff import (
    APPROVE,
    Providers,
    _opening_block,
    _sent,
    _settings,
    fresh_provider_memory,
)


@pytest.fixture(autouse=True)
def _fresh_provider_memory(monkeypatch: pytest.MonkeyPatch) -> None:
    fresh_provider_memory(monkeypatch)


OPENING_LEAD = "开场盘点（系统附上的，不是作者的话）"
AUTHOR_LEAD = "作者这一轮的话："
ROUND_LEAD = "本轮开场（系统附上的，不是作者的话）"


# —— I5 ——

def _capture(model_name: str) -> tuple[list[dict[str, Any]], Any]:
    sent: list[dict[str, Any]] = []

    def chunk(delta: dict[str, Any] | None, finish: str | None = None, usage: dict[str, Any] | None = None) -> str:
        payload: dict[str, Any] = {"id": "c", "object": "chat.completion.chunk", "created": 0, "model": model_name,
                                   "choices": [] if delta is None else [{"index": 0, "delta": delta, "finish_reason": finish}]}
        if usage is not None:
            payload["usage"] = usage
        return "data: " + json.dumps(payload, ensure_ascii=False) + "\n\n"

    def handler(request: httpx2.Request) -> httpx2.Response:
        sent.append(json.loads(request.content))
        text = chunk({"role": "assistant", "content": "好的。"}) + chunk({}, "stop") + chunk(None, usage={"prompt_tokens": 10, "completion_tokens": 2})
        return httpx2.Response(200, headers={"content-type": "text/event-stream"}, content=(text + "data: [DONE]\n\n").encode())

    def model(*_: Any) -> Any:
        from openai import AsyncOpenAI
        from pydantic_ai.providers.openai import OpenAIProvider

        client = AsyncOpenAI(base_url="http://fake/v1", api_key="sk-test", http_client=httpx2.AsyncClient(transport=httpx2.MockTransport(handler)))
        return settings_module.EffortRetryModel(model_name, provider=OpenAIProvider(openai_client=client))

    return sent, model


def _text(content: Any) -> str:
    """一条消息的字：字符串原样，内容块列表把每块的字连起来（打了缓存断点的那几条是列表）。"""
    if isinstance(content, str):
        return content
    return "".join(str(part.get("text", "")) for part in content or [] if isinstance(part, dict))


WORDS = ["帮我把第三章开头改得更冷一点", "再短一点", "好，就这样"]


@pytest.mark.parametrize("model_name", ["gpt-5.5", "claude-opus-4-6"], ids=["no-cache-marks", "claude-cache-marks"])
def test_the_opening_and_the_first_words_go_out_as_one_user_message(seeded: Path, monkeypatch: pytest.MonkeyPatch, model_name: str) -> None:
    sent, model = _capture(model_name)
    monkeypatch.setattr(agent_module, "configured_model", model)
    client = TestClient(create_app(seeded))
    thread = "chapter:c3~REQUESTSHAPE"
    for number, words in enumerate(WORDS, start=1):
        response = client.post("/agent/chat", headers={"x-agent-thread-id": thread, "x-agent-focus": '{"id":"c3","kind":"chapter"}',
                                                       "x-agent-now-time-id": "t3", "content-type": "application/json"},
                               content=json.dumps({"threadId": thread, "runId": f"run-{number}", "messages": [{"id": f"m-{number}", "role": "user", "content": words}],
                                                   "tools": [], "context": [], "forwardedProps": {"contextText": "【正在写的位置】\n章 c3", "canDecide": True}},
                                                  ensure_ascii=False).encode())
        assert response.status_code == 200 and "RUN_ERROR" not in response.text, response.text[-800:]
    assert len(sent) == 3
    for body in sent:
        roles = [message["role"] for message in body["messages"]]
        # 变异点：开场这一对照旧两条 user，这里挨着。
        assert not any(roles[at] == roles[at + 1] == "user" for at in range(len(roles) - 1)), roles
    users = [[_text(message["content"]) for message in body["messages"] if message["role"] == "user"] for body in sent]
    # 第 1 轮：盘点在前，本轮那一段接着，作者第一句话在「作者这一轮的话：」那一行下面。
    first = users[0][0]
    assert first.startswith(OPENING_LEAD) and f"\n\n{ROUND_LEAD}" in first and first.endswith(f"{AUTHOR_LEAD}\n{WORDS[0]}")
    # 第 2、3 轮：历史里第一轮那一条是盘点 + 「作者这一轮的话：」+ 原话，不夹本轮那一段。
    for later in users[1:]:
        assert later[0].startswith(OPENING_LEAD) and later[0].endswith(f"\n\n{AUTHOR_LEAD}\n{WORDS[0]}") and ROUND_LEAD not in later[0]
    # 缓存前缀：第 2 轮发出去的除最后一条（这一轮那一段）以外，和第 3 轮发出去的开头逐字一样。
    second, third = sent[1]["messages"], sent[2]["messages"]
    head = len(second) - 1
    assert [(one["role"], _text(one.get("content"))) for one in second[:head]] == [(one["role"], _text(one.get("content"))) for one in third[:head]]


# —— I6 ——

C8_MARK = "认纸那夜，沈砚终于看清了墨点的来路。"
T5_MARK = "结案前夜的沈砚：已经知道是谁点的墨。"
# 前端在第 8 章发的那一份（此刻 t5）：c8 的正文、k1 在 t5 那一版。
C8_OPENING = f"【正在写的位置】\n章 c8\n第8章 认纸\n\n【正文】\nc8 · 第8章 认纸（当前章）\n[1] {C8_MARK}\n\n【设定与关系】\nk1 · 沈砚 —— {T5_MARK}"
C3_OPENING = "【正在写的位置】\n章 c3\n第3章 青绫纸（作者在 c3 点的，前端发来的那一份）"


def _approve_from(seeded: Path, monkeypatch: pytest.MonkeyPatch, focus_chapter: str, opening: str,
                  ticks: dict[str, bool] | None = None) -> str:
    """第 1 轮在 c3 起草一张写 c3 的交接单；第 2 轮作者在 `focus_chapter` 那一章批准（前端发来那一章的开场清单 `opening`）。交回正文模型那一份的字。

    `ticks`：批准那一轮的 `forwardedProps.contextIncluded`（作者在那一页的清单里守则以外每一条勾没勾，单 16）；不给就不带那一格。"""
    client = TestClient(create_app(seeded))
    assert client.put("/chapters/c8/text", json={"text": C8_MARK}).status_code == 200
    assert client.put("/cards/concept/k1/text", json={"timePointId": "t5", "text": T5_MARK}).status_code == 200
    c3 = _addressable_paragraphs(next(chapter for chapter in load_work(seeded)["chapters"] if chapter["id"] == "c3")["text"])
    args = {"action": "insert_after", "chapter_id": "c3", "after_paragraph": 1, "head": c3[0][:12], "goal": "沈砚拆信",
            "viewpoint": "沈砚", "characters": ["沈砚"], "length": 400, "avoid": [], "refs": [],
            "notes": {"approach": "接着写", "details": ["沈砚手里还拿着那封没拆的信"], "open_questions": []}, "rationale": "接着写"}
    _settings()
    providers = Providers([[("draft_handoff", args)], "交接单起草好了。", "写好了。"], ["沈砚把信收好。"])
    providers.install(monkeypatch)
    thread = "work~01REQUESTSHAPEHANDOFF0001"

    def post(run: str, words: str, focus: str, context: str, approve: dict[str, Any] | None = None) -> None:
        forwarded: dict[str, Any] = {"contextText": context, **({"approveHandoff": approve} if approve else {})}
        if approve and ticks is not None:
            forwarded["contextIncluded"] = ticks
        response = client.post("/agent/chat", headers={"x-agent-thread-id": thread, "x-agent-focus": json.dumps({"kind": "chapter", "id": focus})}, json={
            "threadId": thread, "runId": run, "messages": [{"id": f"m-{run}", "role": "user", "content": words}],
            "tools": [], "context": [], "forwardedProps": forwarded})
        assert response.status_code == 200 and "RUN_ERROR" not in response.text, response.text[-1500:]

    post("run-1", "接着第三章写一段", "c3", C3_OPENING)
    from backend.collab import load_thread

    record = load_thread(seeded, thread)
    assert record is not None
    result = next(call["result"] for one in record["rounds"] for call in one["toolCalls"] if call["name"] == "draft_handoff")
    assert result.get("status") == "pending", result
    post("run-2", APPROVE, focus_chapter, opening, {"id": result["handoff_id"], "version": result["version"]})
    assert len(providers.handoffs) == 1
    return _sent(providers.handoffs[0])


def test_approving_a_handoff_for_c3_from_c8_gives_the_writer_c3s_list(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    sent = _approve_from(seeded, monkeypatch, "c8", C8_OPENING)
    opening = _opening_block(sent)
    # 变异点：照旧用发送那一刻（作者在 c8）的清单，c8 的正文、k1 在 t5 那一版都在这里。
    assert C8_MARK not in sent and T5_MARK not in sent, opening
    assert opening.startswith("这一份是照交接单写的那一处（c3《青绫纸》）现算的上下文清单，不是作者点「开始撰写」时所在那一页的")
    assert "c3 · 第3章 青绫纸（当前章）" in opening and "【写作守则" not in opening
    k1_t3 = next(card for card in load_work(seeded)["concepts"] if card["id"] == "k1")["snapshots"]["t3"]
    assert k1_t3[:16] in opening


def test_approving_a_handoff_for_c3_from_c3_keeps_the_list_the_frontend_sent(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    sent = _approve_from(seeded, monkeypatch, "c3", C3_OPENING)
    assert _opening_block(sent) == C3_OPENING


# —— BINT（单 16 × 单 17，CONTROL 11-06）：现算的那一份里，作者这一轮取消勾的照样不给 ——


def _card(seeded: Path, card_id: str) -> dict[str, Any]:
    return next(card for card in load_work(seeded)["concepts"] if card["id"] == card_id)


def test_a_card_unticked_on_c8_stays_out_of_the_list_worked_out_for_c3(seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    sent = _approve_from(seeded, monkeypatch, "c8", C8_OPENING, ticks={"card:k1": False, "card:k2": True})
    opening = _opening_block(sent)
    assert opening.startswith("这一份是照交接单写的那一处（c3《青绫纸》）现算的上下文清单"), opening
    # 变异点：现算的那一份不看 contextIncluded，k1 照后端自己算的又勾上了（作者在第 8 章取消了它）。
    assert _card(seeded, "k1")["snapshots"]["t3"][:16] not in opening, opening
    # 作者勾着的照样在；作者那一份里没有的条目（k4 这些只在第 3 章的清单里才有的）照后端算的，也在。
    assert f"k2 · {_card(seeded, 'k2')['title']}" in opening and f"k4 · {_card(seeded, 'k4')['title']}" in opening, opening


def test_the_chapters_ticked_by_c8s_word_budget_do_not_drop_c3_or_the_chapter_before_it(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    # 第 8 章那一份里，往前数字数预算数到第 3 章正好超了：text:c3、text:c2 是没勾的——那不是作者勾的，是那一章的预算。
    sent = _approve_from(seeded, monkeypatch, "c8", C8_OPENING, ticks={"text:c3": False, "text:c2": False})
    opening = _opening_block(sent)
    # 变异点：「关联正文」也照作者那一页的勾，第 3 章自己、它前一章都从正文模型那一份里掉了。
    assert "c3 · 第3章 青绫纸（当前章）" in opening and "\nc2 · " in opening, opening


def test_approving_from_c3_with_a_card_unticked_still_sends_the_frontends_list_as_it_is(
    seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    # 在写的那一章点的：前端发来的那一份已经照作者勾的拼好了，原样用，contextIncluded 不再动它。
    sent = _approve_from(seeded, monkeypatch, "c3", C3_OPENING, ticks={"card:k1": False})
    assert _opening_block(sent) == C3_OPENING


# —— I7 ——

def _provider(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"
    seed_package(package)
    client = TestClient(create_app(package))
    client.put("/settings/provider", json={"profileId": "default", "baseUrl": "http://fake/v1", "apiKey": "test-key", "enabledModels": []})
    return client


def _models(client: TestClient, monkeypatch: pytest.MonkeyPatch, handler: Any) -> str:
    """真的 OpenAI SDK、假的 transport：拉一次模型列表，交回面板上那一句。"""
    import openai

    real = openai.AsyncOpenAI

    def build(**kwargs: Any) -> Any:
        return real(**{**kwargs, "http_client": httpx2.AsyncClient(transport=httpx2.MockTransport(handler))})

    monkeypatch.setattr(openai, "AsyncOpenAI", build)
    response = client.post("/settings/provider/models", json={"profileId": "default", "baseUrl": "http://fake/v1", "apiKey": "test-key"})
    assert response.status_code == 200
    body = response.json()
    assert body["models"] == [] and body["error"] == "model_list_failed", body
    return str(body["reason"])


def _raise(error: type[Exception]) -> Any:
    def handler(request: httpx2.Request) -> httpx2.Response:
        raise error("down", request=request)  # type: ignore[call-arg]
    return handler


@pytest.mark.parametrize(("handler", "reason"), [
    (lambda r: httpx2.Response(404, text="404 page not found"), "这个服务商不提供模型列表（404），可以手动添加模型名"),
    (lambda r: httpx2.Response(403, json={"error": {"message": "forbidden"}}),
     "服务商不让这个密钥获取模型列表（403）：可能是密钥没有这个权限、或者被限制了；可以手动添加模型名"),
    (lambda r: httpx2.Response(429, json={"error": {"message": "slow"}}), "服务商说请求太多了（429），过一会儿再获取"),
    (lambda r: httpx2.Response(500, text="oops"), "服务商那边出错了（500），过一会儿再获取"),
    (lambda r: httpx2.Response(503, text="busy"), "服务商那边出错了（503），过一会儿再获取"),
    (lambda r: httpx2.Response(200, text="<html>hi</html>", headers={"content-type": "text/html"}), "服务商返回的不是模型列表"),
    (_raise(httpx2.ConnectError), "无法连接服务商，请检查域名和 Base URL"),
    (_raise(httpx2.ReadTimeout), "连接服务商超时"),
], ids=["404", "403", "429", "500", "503", "html", "connect", "timeout"])
def test_a_failed_model_list_says_what_went_wrong(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, handler: Any, reason: str) -> None:
    # 变异点：404 照旧说「无法连接服务商，请检查域名和 Base URL」。
    assert _models(_provider(tmp_path, monkeypatch), monkeypatch, handler) == reason


def test_an_anthropic_profile_without_a_model_list_says_so_too(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    client = _provider(tmp_path, monkeypatch)
    assert client.put("/settings/provider", json={"profileId": "default", "baseUrl": "https://relay.example", "apiKey": "test-key",
                                                  "enabledModels": [], "protocol": "anthropic"}).status_code == 200
    monkeypatch.setattr(settings_module, "_http_client", lambda: httpx2.AsyncClient(transport=httpx2.MockTransport(lambda r: httpx2.Response(404, text="nope"))))
    response = client.post("/settings/provider/models", json={"profileId": "default", "baseUrl": "https://relay.example"})
    assert response.json()["reason"] == "这个服务商不提供模型列表（404），可以手动添加模型名"


# —— I8 ——

def _around(seeded: Path, context_text: str) -> str:
    work = load_work(seeded)
    c3 = next(chapter for chapter in work["chapters"] if chapter["id"] == "c3")
    head = _addressable_paragraphs(c3["text"])[0][:12]
    handoff = writer_module.Handoff(
        action="insert_after", chapter_id="c3", after_paragraph=1, from_paragraph=None, to_paragraph=None, head=head, volume_id=None,
        after_id=None, title=None, goal="接着写", viewpoint=None, characters=(), length=None, avoid=(), refs=(), approach="",
        details=(), open_questions=(), rationale="",
    )
    built = writer_module.build_package(handoff, package=str(seeded), thread_id="request-around", work=work, book=work,
                                        context_text=context_text, author_words=[])
    return next(block.text for block in built.blocks if block.label == writer_module.AROUND_LABEL)


def test_a_chapter_already_in_the_opening_is_not_sent_again(seeded: Path) -> None:
    c3 = next(chapter for chapter in load_work(seeded)["chapters"] if chapter["id"] == "c3")
    assert len(_addressable_paragraphs(c3["text"])) > 1
    with_c3 = f"【正文】\nc3 · 第3章 青绫纸（当前章）\n{numbered_text(c3['text'], 1)}"
    around = _around(seeded, with_c3)
    # 变异点：「别重复」照旧拿原文直接找，多段的章对不上，又附一遍「以这一份为准」。
    assert around.startswith("写的这一章就是开场清单里的当前章 c3《青绫纸》，以开场清单那一份为准，这里不重复附。"), around
    assert "以这一份为准：" not in around
    without_c3 = "【正在写的位置】\n章 c3"
    assert _around(seeded, without_c3).startswith("以这一份为准：c3《青绫纸》现在的正文")
