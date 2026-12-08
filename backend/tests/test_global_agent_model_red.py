from __future__ import annotations

import json
import os
from pathlib import Path

from fastapi.testclient import TestClient

from backend.app import create_app
from backend.storage import seed_package


def _profiles_config(path: Path, profiles: list[dict]) -> None:
    path.mkdir(parents=True, exist_ok=True)
    (path / "settings.json").write_text(
        json.dumps({"version": 3, "profiles": profiles}, ensure_ascii=False),
        encoding="utf-8",
    )


def test_agent_choice_is_global_and_package_snapshot_is_only_display_record(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    first = tmp_path / "first.navelstar"
    second = tmp_path / "second.navelstar"
    seed_package(first)
    seed_package(second)
    _profiles_config(tmp_path / "config", [{
        "id": "profile-a", "name": "甲", "baseUrl": "http://a", "enabled": True,
        "enabledModels": ["global-model"], "availableModels": ["global-model"],
    }])
    one = TestClient(create_app(first))
    two = TestClient(create_app(second))
    assert one.put("/settings/agent?package=" + str(first), json={
        "profileId": "profile-a", "model": "global-model", "reasoningEffort": "high",
    }).status_code == 200
    assert two.get("/settings/model?package=" + str(second)).json()["model"] == "profile-a:global-model"
    view = two.get("/settings/model?package=" + str(second)).json()
    assert view["reasoningEffort"] == "high"
    assert view["modelStatus"] == {"usable": True, "reason": None}
    assert view["profileName"] == "甲"
    assert view["modelName"] == "global-model"
    package_data = json.loads((first / "settings.json").read_text(encoding="utf-8"))
    assert package_data["agent"] == {
        "profileId": "profile-a", "profileName": "甲", "modelName": "global-model", "reasoningEffort": "high",
    }
    assert not (second / "settings.json").exists()


def test_legacy_package_query_is_ignored_for_the_snapshot_target(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    current = tmp_path / "current.navelstar"
    # 另一本放在作品文件夹里：`?package=` 只收书单上的书和开着的那一本（EXP-BATCH46 第 5 条），放在别处会被 409 拒掉、根本走不到下面要看的那一处。
    # 这里要看的是：收下了，也不拿它当存设置的目标。
    works = Path(os.environ["NAVELSTAR_WORKS_HOME"])
    works.mkdir(parents=True, exist_ok=True)
    other = works / "other.navelstar"
    seed_package(current)
    seed_package(other)
    _profiles_config(tmp_path / "config", [{
        "id": "profile-a", "name": "甲", "baseUrl": "http://a", "enabled": True,
        "enabledModels": ["chosen"], "availableModels": ["chosen"],
    }])
    client = TestClient(create_app(current))
    assert client.put("/settings/agent", params={"package": str(other)}, json={
        "profileId": "profile-a", "model": "chosen", "reasoningEffort": "low",
    }).status_code == 200
    assert json.loads((current / "settings.json").read_text(encoding="utf-8"))["agent"]["modelName"] == "chosen"
    assert not (other / "settings.json").exists()


def test_agent_request_ignores_legacy_package_query_and_snapshot_does_not_authorize(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"
    seed_package(package)
    _profiles_config(tmp_path / "config", [{
        "id": "profile-a", "name": "甲", "baseUrl": "http://a", "enabled": True,
        "enabledModels": ["new-model"], "availableModels": ["new-model"],
    }])
    (package / "settings.json").write_text(json.dumps({
        "agent": {"profileName": "旧", "model": "old-model", "reasoningEffort": "low"},
    }), encoding="utf-8")
    client = TestClient(create_app(package))
    assert client.put("/settings/agent", params={"package": str(package)}, json={
        "profileId": "profile-a", "model": "new-model", "reasoningEffort": "medium",
    }).status_code == 200
    # The package snapshot is not consulted after it diverges from global settings.
    body = client.get("/settings/model", params={"package": str(package)}).json()
    assert body["model"] == "profile-a:new-model"
    assert body["reasoningEffort"] == "medium"
    assert body["modelStatus"]["usable"] is True


def test_model_status_has_distinct_profile_reasons_and_unselected_wording(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"
    seed_package(package)
    config = tmp_path / "config"
    _profiles_config(config, [{
        "id": "profile-a", "name": "甲", "baseUrl": "http://a", "enabled": True,
        "enabledModels": ["selected", "ambiguous"], "availableModels": ["selected", "unchecked", "ambiguous", "disabled"],
    }, {
        "id": "profile-b", "name": "乙", "baseUrl": "http://b", "enabled": True,
        "enabledModels": ["ambiguous"], "availableModels": ["ambiguous"],
    }])
    client = TestClient(create_app(package))
    assert client.get("/settings/model").json()["modelStatus"]["reason"] == "还没选过模型"
    cases = [
        ({"profileId": "missing", "model": "selected"}, "删除"),
        ({"profileId": "profile-a", "model": "unchecked"}, "未启用"),
        ({"profileId": "profile-a", "model": "disabled"}, "停用"),
        ({"profileId": "profile-a", "model": "selected"}, None),
    ]
    for choice, fragment in cases:
        if choice["profileId"] == "missing":
            raw = json.loads((config / "settings.json").read_text(encoding="utf-8"))
            raw["agent"] = {**choice, "profileName": "甲", "reasoningEffort": None}
            (config / "settings.json").write_text(json.dumps(raw), encoding="utf-8")
        else:
            client.put("/settings/agent", json={**choice, "reasoningEffort": None})
            if fragment == "停用":
                raw = json.loads((config / "settings.json").read_text(encoding="utf-8"))
                raw["profiles"][0]["enabled"] = False
                (config / "settings.json").write_text(json.dumps(raw), encoding="utf-8")
        reason = client.get("/settings/model").json()["modelStatus"]["reason"]
        if fragment == "停用":
            raw = json.loads((config / "settings.json").read_text(encoding="utf-8"))
            raw["profiles"][0]["enabled"] = True
            (config / "settings.json").write_text(json.dumps(raw), encoding="utf-8")
        if fragment is None:
            assert reason is None
        else:
            assert fragment in reason
    raw = json.loads((config / "settings.json").read_text(encoding="utf-8"))
    raw["agent"] = {"profileName": "甲", "model": "ambiguous", "reasoningEffort": None}
    (config / "settings.json").write_text(json.dumps(raw), encoding="utf-8")
    reason = client.get("/settings/model").json()["modelStatus"]["reason"]
    assert "多个档案" in reason


import pytest


@pytest.mark.parametrize("model_name", ["high", "none", "low", "medium"])
def test_write_agent_accepts_reasoning_like_model_names_as_new_signature(
    tmp_path: Path, monkeypatch, model_name: str,
) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"
    seed_package(package)
    _profiles_config(tmp_path / "config", [{
        "id": "p1", "name": "档案甲", "baseUrl": "http://a", "enabled": True,
        "enabledModels": [model_name], "availableModels": [model_name],
    }])
    client = TestClient(create_app(package))

    response = client.put("/settings/agent", json={
        "profileId": "p1", "model": model_name, "reasoningEffort": None,
    })
    assert response.status_code == 200
    body = client.get("/settings/model").json()
    assert body["model"] == f"p1:{model_name}"
    assert body["reasoningEffort"] is None
    assert body["modelStatus"] == {"usable": True, "reason": None}


def test_write_agent_preserves_colons_inside_new_signature_model_name(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"
    seed_package(package)
    model_name = "qwen3-embedding:0.6b"
    _profiles_config(tmp_path / "config", [{
        "id": "p1", "name": "档案甲", "baseUrl": "http://a", "enabled": True,
        "enabledModels": [model_name], "availableModels": [model_name],
    }])
    client = TestClient(create_app(package))

    response = client.put("/settings/agent", json={
        "profileId": "p1", "model": model_name, "reasoningEffort": None,
    })
    assert response.status_code == 200
    body = client.get("/settings/model").json()
    assert body["model"] == "p1:qwen3-embedding:0.6b"
    assert body["modelName"] == model_name
    assert body["profileName"] == "档案甲"
    assert body["reasoningEffort"] is None
    assert body["modelStatus"] == {"usable": True, "reason": None}
    user_settings = json.loads((tmp_path / "config" / "settings.json").read_text(encoding="utf-8"))
    assert user_settings["agent"] == {
        "profileId": "p1",
        "profileName": "档案甲",
        "model": model_name,
        "reasoningEffort": None,
    }


def test_model_settings_contract_matches_global_agent_storage_and_api() -> None:
    contract_path = Path(__file__).parents[2] / "contracts" / "model-settings.json"
    contract = json.loads(contract_path.read_text(encoding="utf-8"))
    assert set(contract) == {"agent", "getModel", "putAgent", "packageSnapshot", "embedding", "reasoningEffort", "protocol", "anthropicThinking", "promptCache"}
    assert set(contract["agent"]) == {"profileId", "profileName", "model", "reasoningEffort"}
    assert set(contract["getModel"]) == {
        "model", "profileName", "modelName", "reasoningEffort", "modelStatus",
    }
    assert set(contract["getModel"]["modelStatus"]) == {"usable", "reason"}
    assert set(contract["putAgent"]["request"]) == {
        "profileId", "profileName", "model", "reasoningEffort",
    }
    assert contract["putAgent"]["legacyPackageQuery"] == "ignored"
    assert contract["packageSnapshot"]["authority"] == "display and provenance only"
    # ~~"unchanged"~~：第 2f 步删了嵌入模型（作者 10-26），书里那一格不读不删。
    assert contract["embedding"] == "removed"


def test_agent_selection_survives_profile_rename_by_id(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"
    seed_package(package)
    _profiles_config(tmp_path / "config", [{
        "id": "profile-a", "name": "旧名", "baseUrl": "http://a", "enabled": True,
        "enabledModels": ["demo"], "availableModels": ["demo"],
    }])
    client = TestClient(create_app(package))
    client.put("/settings/agent", json={"profileId": "profile-a", "model": "demo", "reasoningEffort": "low"})
    client.patch("/settings/provider/profiles/profile-a", json={"name": "新名"})
    body = client.get("/settings/model").json()
    assert body["modelStatus"] == {"usable": True, "reason": None}
    assert body["profileName"] == "新名"


def test_put_agent_takes_the_five_levels_and_refuses_the_rest(tmp_path: Path, monkeypatch) -> None:
    """五档（作者 10-05）：收 xhigh / max，原样存、原样回；~~none~~、屏幕上的标签 mid、认不出的值一律 422，盘上不动。"""
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"
    seed_package(package)
    _profiles_config(tmp_path / "config", [{
        "id": "profile-a", "name": "甲", "baseUrl": "http://a", "enabled": True,
        "enabledModels": ["m"], "availableModels": ["m"],
    }])
    client = TestClient(create_app(package))
    for level in ["low", "medium", "high", "xhigh", "max"]:
        assert client.put("/settings/agent", json={"profileId": "profile-a", "model": "m", "reasoningEffort": level}).status_code == 200
        assert client.get("/settings/model").json()["reasoningEffort"] == level
        stored = json.loads((tmp_path / "config" / "settings.json").read_text(encoding="utf-8"))["agent"]
        assert stored["reasoningEffort"] == level
    before = (tmp_path / "config" / "settings.json").read_text(encoding="utf-8")
    for refused in ["none", "mid", "ultra", "MAX"]:
        response = client.put("/settings/agent", json={"profileId": "profile-a", "model": "m", "reasoningEffort": refused})
        assert response.status_code == 422, refused
    assert (tmp_path / "config" / "settings.json").read_text(encoding="utf-8") == before
    # null 照旧收（接口调用、旧前端都在发）：存 null，读的时候当 medium（见 test_settings 的合同那一条）。
    assert client.put("/settings/agent", json={"profileId": "profile-a", "model": "m", "reasoningEffort": None}).status_code == 200
    assert client.get("/settings/model").json()["reasoningEffort"] is None
