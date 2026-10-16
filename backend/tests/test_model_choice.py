"""这一轮用的模型、思考深度，照作者**发出去那一刻**在界面上选着的那一个（作者 2026-10-15：「严格排查bug：现在对话过程中应当允许切换模型！
目前偶现切换模型不生效，或看似生效实则还在用之前模型的情况，务必严格排查。」）。

修之前每一轮现读全局设置；选择器换模型是先改屏幕、再排队 `PUT /settings/agent`，写盘慢一点时这一轮先到，读到的是上一个（真浏览器复现过：
`PUT` 慢 800ms，屏幕上 model-b，服务商收到 model-a）。现在请求里带 `forwardedProps.agentChoice`，后端照它用；没带（老前端、curl、空请求体的
探测）照旧读设置。

**走产品入口**（`agent.dispatch`），模型是产品的（`settings.configured_model` 现建的 `EffortRetryModel`），服务商是这里起的一个本机 HTTP 服务：
记下每一次 `/chat/completions` 收到的 `model` 和 `reasoning_effort`，回包里的 `model` 照请求回（`served` 给了就换成它）。不桩 `configured_model`。
"""
from __future__ import annotations

import asyncio
import json
import sqlite3
import threading
from collections.abc import Iterator
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest

import backend.agent as agent_module
import backend.settings as settings_module

THREAD = "choice-thread"
MODELS = ["model-a", "model-b", "model-c"]


class FakeProvider:
    """一个本机的 OpenAI 兼容服务商：`seen` 是每一次对话请求的 `(model, reasoning_effort)`。"""

    def __init__(self) -> None:
        self.seen: list[tuple[str, str | None]] = []
        self.served: str | None = None
        self.reject_effort_above_high = False
        provider = self

        class Handler(BaseHTTPRequestHandler):
            def log_message(self, *_args: Any) -> None:
                return

            def do_POST(self) -> None:
                body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                effort = body.get("reasoning_effort")
                if provider.reject_effort_above_high and effort in ("xhigh", "max"):
                    # 不认这么高的服务商就这么回：点名 reasoning_effort（`should_retry_reasoning_effort` 认的就是这个名字）。
                    data = json.dumps({"error": {"message": f"Unsupported value for reasoning_effort: {effort}",
                                                 "type": "invalid_request_error"}}).encode()
                    self.send_response(400)
                    self.send_header("Content-Type", "application/json")
                    self.send_header("Content-Length", str(len(data)))
                    self.end_headers()
                    self.wfile.write(data)
                    return
                provider.seen.append((body["model"], effort))
                name = provider.served or body["model"]

                def chunk(delta: dict[str, Any] | None, finish: str | None = None) -> bytes:
                    payload = {"id": "c", "object": "chat.completion.chunk", "created": 0, "model": name,
                               "choices": [] if delta is None else [{"index": 0, "delta": delta, "finish_reason": finish}]}
                    return f"data: {json.dumps(payload)}\n\n".encode()

                data = (chunk({"role": "assistant", "content": f"收到（{name}）"}) + chunk({}, "stop") + b"data: [DONE]\n\n")
                self.send_response(200)
                self.send_header("Content-Type", "text/event-stream")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers()
                self.wfile.write(data)

        self.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        self.base_url = f"http://127.0.0.1:{self.server.server_address[1]}/v1"
        self.thread = threading.Thread(target=self.server.serve_forever, daemon=True)
        self.thread.start()

    def close(self) -> None:
        self.server.shutdown()
        self.server.server_close()


@pytest.fixture
def provider(seeded: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Iterator[FakeProvider]:
    """全局设置（`NAVELSTAR_CONFIG_HOME` 那份临时目录）里一档指着这个服务商，存着的是 `p1:model-a`、`medium`。"""
    monkeypatch.setattr(settings_module, "_EFFORT_CEILING", {})
    fake = FakeProvider()
    config = tmp_path / "config"
    config.mkdir(parents=True, exist_ok=True)
    (config / "settings.json").write_text(json.dumps({
        "version": 3,
        "profiles": [{"id": "p1", "name": "桩", "baseUrl": fake.base_url, "apiKey": "", "keyless": True,
                      "enabled": True, "enabledModels": MODELS, "availableModels": MODELS, "protocol": "openai"},
                     {"id": "p2", "name": "停用的档", "baseUrl": fake.base_url, "apiKey": "", "keyless": True,
                      "enabled": False, "enabledModels": ["model-off"], "availableModels": ["model-off"], "protocol": "openai"}],
        "agent": {"profileId": "p1", "profileName": "桩", "model": "model-a", "reasoningEffort": "medium"},
    }, ensure_ascii=False), encoding="utf-8")
    try:
        yield fake
    finally:
        fake.close()


def _dispatch(package: Path, run_id: str, forwarded: dict[str, Any]) -> tuple[int, str]:
    """同 `conftest.run_agui_dispatch`，只是 `forwardedProps` 由这里给全（要带 `agentChoice`）。503 / 422 那几种回的是整份 JSON。"""
    body = json.dumps({
        "threadId": THREAD, "runId": run_id,
        "messages": [{"id": run_id, "role": "user", "content": "说一句"}],
        "tools": [], "context": [], "forwardedProps": {"contextText": "", **forwarded},
    }, ensure_ascii=False).encode()
    count = 0

    async def receive() -> dict[str, object]:
        nonlocal count
        count += 1
        if count == 1:
            return {"type": "http.request", "body": body, "more_body": False}
        await asyncio.sleep(3600)
        return {"type": "http.request", "body": b"", "more_body": False}

    async def run() -> tuple[int, str]:
        from starlette.requests import Request
        request = Request({"type": "http", "method": "POST", "path": "/agent/chat", "headers": [(b"content-type", b"application/json")], "query_string": b""}, receive)
        response = await agent_module.dispatch(request, str(package), thread_id=THREAD, now_time_id="t1", focus={})
        iterator = getattr(response, "body_iterator", None)
        if iterator is None:
            return response.status_code, bytes(response.body).decode()
        chunks = [chunk.decode() if isinstance(chunk, bytes) else chunk async for chunk in iterator]
        return response.status_code, "".join(chunks)

    return asyncio.run(run())


def _model_rows(package: Path) -> list[dict[str, Any]]:
    """`collab.sqlite3` 里每一轮记下的那一行（`round_model`），按存的先后。轮次 id 是后端现生成的，不比。"""
    conn = sqlite3.connect(f"file:{package / 'collab.sqlite3'}?mode=ro", uri=True)
    conn.row_factory = sqlite3.Row
    try:
        rows = conn.execute(
            "SELECT m.* FROM round_model m JOIN round r ON r.id = m.round_id ORDER BY r.created_at, r.rowid"
        ).fetchall()
    finally:
        conn.close()
    return [{**{key: value for key, value in dict(row).items() if key != "round_id"},
             "sent_efforts_json": json.loads(row["sent_efforts_json"]),
             "responded_json": json.loads(row["responded_json"])} for row in rows]


def test_request_choice_wins_over_settings(seeded: Path, provider: FakeProvider) -> None:
    """设置里还是 model-a / medium（选择器那一笔 `PUT` 还没写进去），这一轮请求带着作者选的 model-b / high：服务商收到的是 model-b / high。"""
    status, stream = _dispatch(seeded, "r1", {"agentChoice": {"model": "p1:model-b", "reasoningEffort": "high"}})
    assert status == 200, stream
    assert "RUN_ERROR" not in stream
    # 变异点：后端不认 `agentChoice`、照旧读设置，这里是 [("model-a", "medium")]。
    assert provider.seen == [("model-b", "high")]
    assert _model_rows(seeded) == [{
        "source": "request", "profile_id": "p1", "profile_name": "桩", "model": "model-b",
        "reasoning_effort": "high", "sent_efforts_json": ["high"], "responded_json": ["model-b"],
    }]


def test_without_choice_reads_settings_like_before(seeded: Path, provider: FakeProvider) -> None:
    """老前端（请求里没有 `agentChoice`）：照旧读全局设置。"""
    status, stream = _dispatch(seeded, "r1", {})
    assert status == 200, stream
    assert provider.seen == [("model-a", "medium")]
    assert _model_rows(seeded) == [{
        "source": "settings", "profile_id": "p1", "profile_name": "桩", "model": "model-a",
        "reasoning_effort": "medium", "sent_efforts_json": ["medium"], "responded_json": ["model-a"],
    }]


def test_switching_between_rounds_each_round_uses_its_own_choice(seeded: Path, provider: FakeProvider) -> None:
    """同一条对话里一轮一换（模型换两次、再只换思考深度）：每一轮各用各的，记录各记各的。"""
    for run_id, model, effort in (("r1", "p1:model-b", "medium"), ("r2", "p1:model-c", "medium"), ("r3", "p1:model-c", "max")):
        status, stream = _dispatch(seeded, run_id, {"agentChoice": {"model": model, "reasoningEffort": effort}})
        assert status == 200, stream
    assert provider.seen == [("model-b", "medium"), ("model-c", "medium"), ("model-c", "max")]
    assert [(row["model"], row["reasoning_effort"]) for row in _model_rows(seeded)] == [
        ("model-b", "medium"), ("model-c", "medium"), ("model-c", "max")]


def test_unavailable_choice_is_refused_with_the_backend_reason(seeded: Path, provider: FakeProvider) -> None:
    """选的那个用不了（档案停用了）：同读设置那一路，503 带那一句，不悄悄退回设置里那个。"""
    status, body = _dispatch(seeded, "r1", {"agentChoice": {"model": "p2:model-off", "reasoningEffort": "medium"}})
    assert status == 503
    assert json.loads(body) == {"error": "model_unavailable", "detail": "模型“model-off”所在的档案“停用的档”已停用"}
    assert provider.seen == []
    # 选的是「未指定模型」：同设置里没选模型那一路。
    status, body = _dispatch(seeded, "r2", {"agentChoice": {"model": None, "reasoningEffort": "medium"}})
    assert status == 503
    assert json.loads(body)["error"] == "model_not_configured"
    assert provider.seen == []


@pytest.mark.parametrize("choice", [
    "p1:model-b",
    {"model": 3, "reasoningEffort": "high"},
    {"model": "", "reasoningEffort": "high"},
    {"model": "p1:model-b", "reasoningEffort": "huge"},
    {"model": "p1:model-b", "reasoningEffort": "high", "profileId": "p1"},
])
def test_a_malformed_choice_is_422_not_silently_the_settings(seeded: Path, provider: FakeProvider, choice: object) -> None:
    """带了一个坏的 `agentChoice` 不是「等于没带」：整轮 422，不悄悄退回读设置（那就又回到了这一单要修的那件事）。"""
    from fastapi import HTTPException
    with pytest.raises(HTTPException) as raised:
        _dispatch(seeded, "r1", {"agentChoice": choice})
    assert raised.value.status_code == 422
    assert "agentChoice" in str(raised.value.detail)
    assert provider.seen == []


def test_records_the_effort_actually_sent_and_the_model_the_provider_answered_with(
    seeded: Path, provider: FakeProvider,
) -> None:
    """作者选 xhigh、这一家只认到 high：服务商被拒一次、退到 high 重发，这一轮记的「真发出去的」是 high（界面上看不出来，记下来才查得到）。
    回包里的 model 名和请求的不一样（中转换了模型）：记回包里那个。"""
    provider.reject_effort_above_high = True
    provider.served = "model-b-20261015"
    status, stream = _dispatch(seeded, "r1", {"agentChoice": {"model": "p1:model-b", "reasoningEffort": "xhigh"}})
    assert status == 200, stream
    assert provider.seen == [("model-b", "high")]
    row = _model_rows(seeded)[0]
    assert (row["model"], row["reasoning_effort"]) == ("model-b", "xhigh")
    assert row["sent_efforts_json"] == ["high"]
    assert row["responded_json"] == ["model-b-20261015"]


def test_the_empty_probe_still_checks_the_settings_model_first(seeded: Path, provider: FakeProvider, tmp_path: Path) -> None:
    """协作框那次探测（`probeModel`，空请求体）照旧：先查设置里那个模型配没配好（停用了 → 503），配好了才是请求体的 400。"""
    from fastapi import HTTPException

    async def probe() -> int:
        from starlette.requests import Request

        async def receive() -> dict[str, object]:
            return {"type": "http.request", "body": b"", "more_body": False}
        request = Request({"type": "http", "method": "POST", "path": "/agent/chat", "headers": [(b"content-type", b"application/json")], "query_string": b""}, receive)
        response = await agent_module.dispatch(request, str(seeded), thread_id=THREAD, now_time_id="t1", focus={})
        return response.status_code

    with pytest.raises(HTTPException) as raised:
        asyncio.run(probe())
    assert raised.value.status_code == 400
    settings_file = tmp_path / "config" / "settings.json"
    stored = json.loads(settings_file.read_text(encoding="utf-8"))
    stored["agent"] = {"profileId": "p2", "profileName": "停用的档", "model": "model-off", "reasoningEffort": "medium"}
    settings_file.write_text(json.dumps(stored, ensure_ascii=False), encoding="utf-8")
    assert asyncio.run(probe()) == 503
