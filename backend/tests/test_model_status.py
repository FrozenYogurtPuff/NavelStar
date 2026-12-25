"""页面探模型配没配（BACKUP2 第 2 条，`GET /agent/model-status`，`agent.model_readiness`）。

~~打开书时发一次空的 `POST /agent/chat`~~：那条路由标着打点，打开书、什么都不做就多一份「当天第一次改动前」（和前一版没有差别），还顺带把这本书算成
写过一笔。改成只读的 GET：不碰书、不打点、不算写入；三种结果（配好了 / 没配 / 暂时用不了）和原来那次探测回的一字不差。
"""
from __future__ import annotations

import os
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic_ai.messages import ModelMessage, ModelResponse, TextPart
from pydantic_ai.models.function import AgentInfo, FunctionModel

from backend import agent as agent_module
from backend import auto_backup
from backend.app import create_app
from backend.history import create_version, list_versions
from backend.settings import ModelUnavailableError
from backend.storage import package_updated_at, seed_package


def _reply(_messages: list[ModelMessage], _info: AgentInfo) -> ModelResponse:
    return ModelResponse(parts=[TextPart("好")])


@pytest.fixture
def book() -> Path:
    works = Path(os.environ["NAVELSTAR_WORKS_HOME"])
    works.mkdir(parents=True, exist_ok=True)
    path = works / "巡夜录.navelstar"
    seed_package(path)
    return path


@pytest.fixture
def client(book: Path) -> TestClient:
    return TestClient(create_app(book))


def _old_probe(client: TestClient) -> Any:
    """原来页面打开书时发的那一次：空请求体的 POST /agent/chat。"""
    return client.post("/agent/chat", headers={"x-agent-thread-id": "model-probe"})


@pytest.mark.parametrize("state", ["configured", "not_configured", "unavailable"])
def test_the_three_answers_are_the_ones_the_old_probe_gave(client: TestClient, monkeypatch: pytest.MonkeyPatch, state: str) -> None:
    """判据：三种结果和给作者看的话一字不变——没配 / 暂时用不了回 503，回包和原来那次探测（空 POST）的一模一样；配好了回 200（原来是 400）。"""
    def unavailable() -> Any:
        raise ModelUnavailableError("这本书指定的模型「甲 · m-one」没有启用；请到「设置 · 模型」里启用它，或者换一个。")

    chosen: dict[str, Any] = {
        "configured": lambda: FunctionModel(_reply),
        "not_configured": lambda: None,
        "unavailable": unavailable,
    }
    monkeypatch.setattr(agent_module, "configured_model", chosen[state])
    answer = client.get("/agent/model-status")
    old = _old_probe(client)
    if state == "configured":
        assert answer.status_code == 200 and answer.json() == {"configured": True}
        assert old.status_code == 400
    else:
        assert answer.status_code == 503 == old.status_code
        assert answer.json() == old.json()
        assert answer.json()["error"] == {"not_configured": "model_not_configured", "unavailable": "model_unavailable"}[state]


def test_opening_a_book_and_doing_nothing_adds_no_history_version_today_or_on_another_day(
    client: TestClient, book: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """判据：打开书（页面打开时读的那几样，连同探模型）、什么都不做、关掉：历史版本数不变；换一天（昨天打过「当天第一次改动前」，今天还没有）
    再开一次也不变、书的修改时间不变；真改一个字，「当天第一次改动前」照旧打。
    变异点：探模型还走打点的那条（`takes_history_point`）。"""
    monkeypatch.setattr(agent_module, "configured_model", lambda: FunctionModel(_reply))
    create_version(book, source="session", label="当天第一次改动前", created_at=datetime.now(UTC) - timedelta(days=1))
    before = list_versions(book)
    updated = package_updated_at(book)

    for _ in range(2):  # 开一次、关掉、再开一次
        for path in ("/work", "/agent/model-status", "/agent/open-thread", "/agent/threads", "/ai-mode", "/settings/model"):
            assert client.get(path).status_code == 200, path
    assert auto_backup.wait_idle()
    assert list_versions(book) == before
    assert package_updated_at(book) == updated

    assert client.put("/chapters/c4/text", json={"text": "改一个字。"}).status_code == 200
    after = list_versions(book)
    assert len(after) == len(before) + 1
    assert after[0]["source"] == "session" and after[0]["label"] == "当天第一次改动前"


def test_sending_a_real_message_takes_no_point(client: TestClient, book: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """`POST /agent/chat` 真发一条消息也不打点（NOWRITE，作者 12-25；~~真发消息那条路的打点照旧~~）：聊天只动协作库，这一轮里 AI 采纳写书时
    采纳那一路自己打（`adopt._session_point`，完整一轮见 `test_chat_is_not_a_write.py`）。"""
    monkeypatch.setattr(agent_module, "configured_model", lambda: FunctionModel(_reply))
    assert list_versions(book) == []
    body = {"threadId": "t1", "runId": "r1", "state": {}, "tools": [], "context": [], "forwardedProps": {},
            "messages": [{"id": "u1", "role": "user", "content": "你好"}]}
    answer = client.post("/agent/chat", json=body, headers={"x-agent-thread-id": "t1", "accept": "text/event-stream",
                                                            "x-agent-focus": '{"kind":"chapter","id":"c4"}'})
    assert answer.status_code == 200, answer.text
    assert list_versions(book) == []
