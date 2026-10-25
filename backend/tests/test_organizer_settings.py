"""索引模型的设置（作者 10-26：「添加一个整理模型，在设置里需要指定」，单子 order-be-step1a-organizer）。

存在全局设置的 `organizer` 那一格，形状同 `agent`；`GET /settings/model` 多三格（`organizerModel` / `organizerReasoningEffort` /
`organizerModelStatus`），`PUT /settings/organizer` 写。**没指定就是没指定**：对话模型选着也不顶替（`organizer_selection` 回 `None`）。
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.settings import ModelUnavailableError, organizer_selection, user_settings_path
from backend.storage import seed_package


def _profiles(*, agent: bool = True) -> None:
    """档案甲开着两个模型：`chat`（对话用）和 `tidy`（拿来当索引模型）；`agent` 为真时对话模型选着 `a:chat`。"""
    path = user_settings_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    value: dict[str, object] = {
        "version": 3,
        "profiles": [
            {"id": "a", "name": "档案甲", "baseUrl": "http://a/v1", "apiKey": "sk-a-0123456789",
             "enabled": True, "enabledModels": ["chat", "tidy"]},
            {"id": "b", "name": "档案乙", "baseUrl": "http://b/v1", "apiKey": "",
             "enabled": True, "enabledModels": ["other"]},
        ],
    }
    if agent:
        value["agent"] = {"profileId": "a", "profileName": "档案甲", "model": "chat", "reasoningEffort": "high"}
    path.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")


def _stored() -> dict[str, object]:
    value = json.loads(user_settings_path().read_text(encoding="utf-8"))
    assert isinstance(value, dict)
    return value


def test_nothing_chosen_means_no_organizer_even_with_a_chat_model(tmp_path: Path) -> None:
    _profiles(agent=True)
    body = TestClient(create_app()).get("/settings/model").json()
    assert body["model"] == "a:chat"
    assert body["organizerModel"] is None
    assert body["organizerReasoningEffort"] is None
    assert body["organizerModelStatus"] == {"usable": False, "reason": "还没指定索引模型"}
    # 后台整理器认的就是这一个：没指定是 None，不回落到对话模型。
    assert organizer_selection() is None


def test_choosing_an_organizer_model_round_trips_and_leaves_the_chat_model_alone(tmp_path: Path) -> None:
    _profiles(agent=True)
    package = tmp_path / "book.navelstar"
    seed_package(package)
    client = TestClient(create_app(package))
    before_agent = _stored()["agent"]

    saved = client.put("/settings/organizer", json={"model": "a:tidy", "reasoningEffort": "low"})
    assert saved.status_code == 200
    assert saved.json() == {"saved": True}
    body = client.get("/settings/model").json()
    assert body["organizerModel"] == "a:tidy"
    assert body["organizerReasoningEffort"] == "low"
    assert body["organizerModelStatus"] == {"usable": True, "reason": None}
    assert body["model"] == "a:chat"
    stored = _stored()
    assert stored["organizer"] == {"profileId": "a", "profileName": "档案甲", "model": "tidy", "reasoningEffort": "low"}
    assert stored["agent"] == before_agent
    # 全局设置：书里那一份不记它。
    book_settings = package / "settings.json"
    assert not book_settings.exists() or "organizer" not in json.loads(book_settings.read_text(encoding="utf-8"))

    selection = organizer_selection()
    assert selection is not None
    provider, model_name, effort = selection
    assert (provider["id"], model_name, effort) == ("a", "tidy", "low")


def test_profile_id_with_a_bare_name_and_no_effort(tmp_path: Path) -> None:
    # 思考深度可以不指定：存 null、发的时候那一格不带（`organizer.model_settings`）。
    _profiles(agent=False)
    client = TestClient(create_app())
    assert client.put("/settings/organizer", json={"profileId": "b", "model": "other"}).status_code == 200
    body = client.get("/settings/model").json()
    assert body["organizerModel"] == "b:other"
    assert body["organizerReasoningEffort"] is None
    assert organizer_selection() is not None
    assert organizer_selection()[2] is None  # type: ignore[index]


def test_clearing_the_organizer_model_turns_organizing_off(tmp_path: Path) -> None:
    _profiles(agent=True)
    client = TestClient(create_app())
    assert client.put("/settings/organizer", json={"model": "a:tidy"}).status_code == 200
    assert client.put("/settings/organizer", json={"model": None}).status_code == 200
    assert "organizer" not in _stored()
    body = client.get("/settings/model").json()
    assert body["organizerModel"] is None
    assert body["organizerModelStatus"] == {"usable": False, "reason": "还没指定索引模型"}
    assert organizer_selection() is None


def test_an_unknown_profile_is_refused(tmp_path: Path) -> None:
    _profiles(agent=True)
    client = TestClient(create_app())
    refused = client.put("/settings/organizer", json={"model": "gone:tidy"})
    assert refused.status_code == 422
    assert refused.json()["error"] == "model_unavailable"
    assert "organizer" not in _stored()


@pytest.mark.parametrize(
    ("change", "reason"),
    [
        (lambda value: value["profiles"][0].update(enabled=False), "索引模型“tidy”所在的档案“档案甲”已停用"),
        (lambda value: value["profiles"][0].update(enabledModels=["chat"]), "索引模型“tidy”在档案“档案甲”中未启用"),
        (lambda value: value.update(profiles=value["profiles"][1:]), "索引模型所在的档案已删除"),
    ],
    ids=["profile-disabled", "model-unchecked", "profile-deleted"],
)
def test_a_chosen_but_unusable_organizer_model_says_why(tmp_path: Path, change, reason: str) -> None:
    _profiles(agent=True)
    client = TestClient(create_app())
    assert client.put("/settings/organizer", json={"model": "a:tidy"}).status_code == 200
    value = _stored()
    change(value)
    user_settings_path().write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")

    status = client.get("/settings/model").json()["organizerModelStatus"]
    assert status["usable"] is False
    with pytest.raises(ModelUnavailableError) as raised:
        organizer_selection()
    assert str(raised.value) == reason
