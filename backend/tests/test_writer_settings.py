"""正文模型的设置（作者 10-26 认了 `docs/调研-正文模型与交接-20261026.md` 第六节第 1 步，单子 order-be-writer-model）。

存在全局设置的 `writer` 那一格，形状同 `organizer`；`GET /settings/model` 多三格（`writerModel` / `writerReasoningEffort` /
`writerModelStatus`），`PUT /settings/writer` 写。**没指定就用这一轮的对话模型**（作者 10-26 改，调研报告第九节）：`writer_selection` 回
`None`、状态是能用；只认 `writer` 那一格，对话模型、索引模型选着都不算数。指定了却用不了：说为什么，不顶替。
"""
from __future__ import annotations

import json
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.settings import ModelUnavailableError, user_settings_path, writer_selection
from backend.storage import seed_package


def _profiles(*, agent: bool = True, organizer: bool = False) -> None:
    """档案甲开着三个模型：`chat`（对话用）、`tidy`（索引用）、`pen`（拿来当正文模型）；`agent` / `organizer` 为真时那两格选着。"""
    path = user_settings_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    value: dict[str, object] = {
        "version": 3,
        "profiles": [
            {"id": "a", "name": "档案甲", "baseUrl": "http://a/v1", "apiKey": "sk-a-0123456789",
             "enabled": True, "enabledModels": ["chat", "tidy", "pen"]},
            {"id": "b", "name": "档案乙", "baseUrl": "http://b/v1", "apiKey": "",
             "enabled": True, "enabledModels": ["other"]},
        ],
    }
    if agent:
        value["agent"] = {"profileId": "a", "profileName": "档案甲", "model": "chat", "reasoningEffort": "high"}
    if organizer:
        value["organizer"] = {"profileId": "a", "profileName": "档案甲", "model": "tidy", "reasoningEffort": "low"}
    path.write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")


def _stored() -> dict[str, object]:
    value = json.loads(user_settings_path().read_text(encoding="utf-8"))
    assert isinstance(value, dict)
    return value


def test_nothing_chosen_means_the_chat_model_writes_and_neither_other_slot_counts(tmp_path: Path) -> None:
    _profiles(agent=True, organizer=True)
    body = TestClient(create_app()).get("/settings/model").json()
    assert body["model"] == "a:chat"
    assert body["organizerModel"] == "a:tidy"
    assert body["writerModel"] is None
    assert body["writerReasoningEffort"] is None
    # 没指定 = 交接时用这一轮的对话模型：能用（作者 10-26 改）。
    assert body["writerModelStatus"] == {"usable": True, "reason": None}
    # 只认 `writer` 那一格：对话模型、索引模型选着也是 None。
    assert writer_selection() is None


def test_choosing_a_writer_model_round_trips_and_leaves_the_other_slots_alone(tmp_path: Path) -> None:
    _profiles(agent=True, organizer=True)
    package = tmp_path / "book.navelstar"
    seed_package(package)
    client = TestClient(create_app(package))
    before = {key: _stored()[key] for key in ("agent", "organizer")}

    saved = client.put("/settings/writer", json={"model": "a:pen", "reasoningEffort": "xhigh"})
    assert saved.status_code == 200
    assert saved.json() == {"saved": True}
    body = client.get("/settings/model").json()
    assert body["writerModel"] == "a:pen"
    assert body["writerReasoningEffort"] == "xhigh"
    assert body["writerModelStatus"] == {"usable": True, "reason": None}
    assert (body["model"], body["organizerModel"]) == ("a:chat", "a:tidy")
    stored = _stored()
    assert stored["writer"] == {"profileId": "a", "profileName": "档案甲", "model": "pen", "reasoningEffort": "xhigh"}
    assert {key: stored[key] for key in ("agent", "organizer")} == before
    # 全局设置：书里那一份不记它。
    book_settings = package / "settings.json"
    assert not book_settings.exists() or "writer" not in json.loads(book_settings.read_text(encoding="utf-8"))

    selection = writer_selection()
    assert selection is not None
    provider, model_name, effort = selection
    assert (provider["id"], model_name, effort) == ("a", "pen", "xhigh")


def test_profile_id_with_a_bare_name_and_no_effort(tmp_path: Path) -> None:
    # 思考深度可以不指定：存 null、发的时候那一格不带（`organizer.model_settings`，交接同整理器那一套）。
    _profiles(agent=False)
    client = TestClient(create_app())
    assert client.put("/settings/writer", json={"profileId": "b", "model": "other"}).status_code == 200
    body = client.get("/settings/model").json()
    assert body["writerModel"] == "b:other"
    assert body["writerReasoningEffort"] is None
    selection = writer_selection()
    assert selection is not None and selection[2] is None


def test_clearing_the_writer_model_goes_back_to_the_chat_model(tmp_path: Path) -> None:
    _profiles(agent=True)
    client = TestClient(create_app())
    assert client.put("/settings/writer", json={"model": "a:pen"}).status_code == 200
    assert client.put("/settings/writer", json={"model": None}).status_code == 200
    assert "writer" not in _stored()
    body = client.get("/settings/model").json()
    assert body["writerModel"] is None
    assert body["writerModelStatus"] == {"usable": True, "reason": None}
    assert writer_selection() is None


def test_an_unknown_profile_is_refused(tmp_path: Path) -> None:
    _profiles(agent=True)
    client = TestClient(create_app())
    refused = client.put("/settings/writer", json={"model": "gone:pen"})
    assert refused.status_code == 422
    assert refused.json()["error"] == "model_unavailable"
    assert "writer" not in _stored()


@pytest.mark.parametrize(
    ("change", "reason"),
    [
        (lambda value: value["profiles"][0].update(enabled=False), "正文模型“pen”所在的档案“档案甲”已停用"),
        (lambda value: value["profiles"][0].update(enabledModels=["chat"]), "正文模型“pen”在档案“档案甲”中未启用"),
        (lambda value: value.update(profiles=value["profiles"][1:]), "正文模型所在的档案已删除"),
    ],
    ids=["profile-disabled", "model-unchecked", "profile-deleted"],
)
def test_a_chosen_but_unusable_writer_model_says_why(tmp_path: Path, change, reason: str) -> None:
    _profiles(agent=True)
    client = TestClient(create_app())
    assert client.put("/settings/writer", json={"model": "a:pen"}).status_code == 200
    value = _stored()
    change(value)
    user_settings_path().write_text(json.dumps(value, ensure_ascii=False), encoding="utf-8")

    status = client.get("/settings/model").json()["writerModelStatus"]
    assert status == {"usable": False, "reason": reason}
    # 选了却用不了：抛那句话，不回 None——回 None 就成了「用对话模型」（作者 10-26 改：不许悄悄换成对话模型）。
    with pytest.raises(ModelUnavailableError) as raised:
        writer_selection()
    assert str(raised.value) == reason
