from __future__ import annotations

import asyncio
import codecs
import json
import os
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.settings import (
    ModelUnavailableError,
    configured_model,
    user_settings,
    user_settings_path,
    works_root,
    write_provider,
)
from backend.storage import seed_package


@pytest.fixture(autouse=True)
def clear_effort_memory(tmp_path: Path, monkeypatch):
    fake_home = tmp_path / "fake-home"
    monkeypatch.setenv("HOME", str(fake_home))
    monkeypatch.setattr(Path, "home", staticmethod(lambda: fake_home))
    from backend.settings import _EFFORT_CEILING
    _EFFORT_CEILING.clear()
    yield
    _EFFORT_CEILING.clear()


def test_v1_settings_preserve_works_root(tmp_path: Path, monkeypatch) -> None:
    config = tmp_path / "config"
    config.mkdir()
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(config))
    monkeypatch.delenv("NAVELSTAR_WORKS_HOME", raising=False)
    settings = {"provider": {"baseUrl": "http://localhost"}, "worksRoot": str(tmp_path / "works")}
    (config / "settings.json").write_text(json.dumps(settings), encoding="utf-8")
    assert user_settings()["worksRoot"] == settings["worksRoot"]
    assert works_root() == tmp_path / "works"


def test_works_root_environment_precedes_settings_and_defaults_are_safe(tmp_path: Path, monkeypatch) -> None:
    config = tmp_path / "config"
    config.mkdir()
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(config))
    settings_root = tmp_path / "settings-works"
    (config / "settings.json").write_text(json.dumps({"version": 3, "worksRoot": str(settings_root)}), encoding="utf-8")
    env_root = tmp_path / "env-works"
    monkeypatch.setenv("NAVELSTAR_WORKS_HOME", str(env_root))
    assert works_root() == env_root
    monkeypatch.delenv("NAVELSTAR_WORKS_HOME")
    assert works_root() == settings_root
    (config / "settings.json").write_text(json.dumps({"version": 3}), encoding="utf-8")
    # ~~默认 `~/NavelStar`~~：作品默认放在运行文件夹下的 data/（作者 09-29），不在用户目录。
    run_folder = tmp_path / "run-folder"
    monkeypatch.setenv("NAVELSTAR_HOME", str(run_folder))
    assert works_root() == run_folder / "data"
    assert not (run_folder / "data").exists()


def test_settings_for_write_preserves_last_package_and_works_root(tmp_path: Path, monkeypatch) -> None:
    config = tmp_path / "config"
    works = tmp_path / "works"
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(config))
    config.mkdir()
    (config / "settings.json").write_text(json.dumps({
        "version": 3, "worksRoot": str(works), "lastPackage": "one.navelstar",
        "profiles": [],
    }), encoding="utf-8")
    write_provider("http://one", None, [], "second", name="第二")
    saved = json.loads((config / "settings.json").read_text(encoding="utf-8"))
    assert saved["worksRoot"] == str(works)
    assert saved["lastPackage"] == "one.navelstar"


def test_settings_for_write_provider_null_preserves_works_root(tmp_path: Path, monkeypatch) -> None:
    config = tmp_path / "config"
    works = tmp_path / "works"
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(config))
    monkeypatch.delenv("NAVELSTAR_WORKS_HOME", raising=False)
    config.mkdir()
    (config / "settings.json").write_text(
        json.dumps({"provider": None, "worksRoot": str(works)}), encoding="utf-8"
    )
    from backend.settings import write_provider

    write_provider("http://one", None, [], "second", name="第二")
    saved = json.loads((config / "settings.json").read_text(encoding="utf-8"))
    assert saved["worksRoot"] == str(works)
    assert works_root() == works


def test_settings_use_override_home_and_mask_key(tmp_path: Path, monkeypatch) -> None:
    config = tmp_path / "config"
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(config))
    package = tmp_path / "book.navelstar"
    seed_package(package)
    client = TestClient(create_app(package))
    response = client.put("/settings/provider", json={"profileId": "default", "baseUrl": "http://localhost:9999/v1", "apiKey": "secret-key-1234", "enabledModels": ["demo"]})
    assert response.status_code == 200
    assert "secret-key-1234" not in response.text
    assert user_settings_path() == config / "settings.json"
    if os.name != "nt":  # Windows 没有 Unix 权限位，那边 os.fchmod 也不存在（settings._write 跳过它）
        assert (config / "settings.json").stat().st_mode & 0o777 == 0o600
    client.put("/settings/agent", json={"model": "demo", "reasoningEffort": "medium"})
    body = client.get("/settings/model").json()
    assert body["profiles"][0]["apiKey"] == {"configured": True, "hint": "…1234"}
    assert body["model"] == "default:demo"
    assert body["profileName"] == "新档案"
    assert body["configPath"] == str(user_settings_path())
    assert "secret-key-1234" not in response.text


def test_model_settings_are_available_without_selected_package(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    config = tmp_path / "config"; config.mkdir()
    (config / "settings.json").write_text(json.dumps({
        "version": 3,
        "profiles": [{
            "id": "a", "name": "档案甲", "baseUrl": "http://a/v1",
            "apiKey": "", "enabled": True, "enabledModels": ["demo"],
        }],
    }), encoding="utf-8")
    body = TestClient(create_app()).get("/settings/model")
    assert body.status_code == 200
    payload = body.json()
    assert payload["profiles"][0]["id"] == "a"
    assert payload["models"][0]["qualified"] == "a:demo"
    assert payload["configPath"] == str(config / "settings.json")
    assert payload["settingsRecovery"] is None
    assert payload["model"] is None
    assert payload["reasoningEffort"] is None
    assert payload["embeddingModel"] is None
    assert payload["modelStatus"] == {"usable": False, "reason": "还没选过模型"}
    assert payload["embeddingModelStatus"] == {"usable": False, "reason": "还没有选择作品"}


def _embedding_profiles(config: Path) -> None:
    config.mkdir()
    (config / "settings.json").write_text(json.dumps({
        "version": 3,
        "profiles": [{
            "id": "a", "name": "档案甲", "baseUrl": "http://a/v1",
            "apiKey": "", "enabled": True, "enabledModels": ["demo", "embed"],
        }],
    }), encoding="utf-8")


def test_embedding_reason_when_the_open_book_has_no_embedding_model(tmp_path: Path, monkeypatch) -> None:
    # 书开着、只是这本书没选嵌入模型：从前回的是「还没有选择作品」，作者读到的是书没打开（CONTROL 09-29）。
    # 走作者真走的那条路：从书架打开一本（`/packages/select`），不是起 app 时直接塞一个包。
    root = tmp_path / "works"
    fake_home = tmp_path / "fake-home"
    monkeypatch.setenv("HOME", str(fake_home))
    monkeypatch.setattr(Path, "home", staticmethod(lambda: fake_home))
    monkeypatch.setenv("NAVELSTAR_WORKS_HOME", str(root))
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    _embedding_profiles(tmp_path / "config")
    root.mkdir()
    client = TestClient(create_app())
    assert client.post("/packages", json={"name": "巡夜录"}).status_code == 200

    before = client.get("/settings/model").json()
    assert before["embeddingModelStatus"] == {"usable": False, "reason": "还没有选择作品"}

    assert client.post("/packages/select", json={"name": "巡夜录.navelstar"}).status_code == 200
    opened = client.get("/settings/model").json()
    assert opened["embeddingModel"] is None
    assert opened["embeddingModelStatus"] == {"usable": False, "reason": "这本书还没选嵌入模型"}


def test_embedding_reason_after_choosing_then_clearing_the_books_embedding_model(tmp_path: Path, monkeypatch) -> None:
    # 选过、又改回「不用嵌入」（包里那一格 model 是 null）：和从没选过是同一件事，说同一句。
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    _embedding_profiles(tmp_path / "config")
    package = tmp_path / "book.navelstar"
    seed_package(package)
    client = TestClient(create_app(package))

    assert client.put("/settings/embedding", json={"model": "a:embed"}).status_code == 200
    chosen = client.get("/settings/model").json()
    assert chosen["embeddingModel"] == "a:embed"
    assert chosen["embeddingModelStatus"] == {"usable": True, "reason": None}

    assert client.put("/settings/embedding", json={"model": None}).status_code == 200
    cleared = client.get("/settings/model").json()
    assert cleared["embeddingModel"] is None
    assert cleared["embeddingModelStatus"] == {"usable": False, "reason": "这本书还没选嵌入模型"}


def test_embedding_reason_when_the_books_embedding_model_is_unusable(tmp_path: Path, monkeypatch) -> None:
    # 开了书、选过、但那个模型此刻用不了：照旧是后端分得清的那一句（这一改只动了「没选」那一支）。
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    _embedding_profiles(tmp_path / "config")
    package = tmp_path / "book.navelstar"
    seed_package(package)
    client = TestClient(create_app(package))
    assert client.put("/settings/embedding", json={"model": "a:embed"}).status_code == 200
    settings_file = tmp_path / "config" / "settings.json"
    stored = json.loads(settings_file.read_text(encoding="utf-8"))
    stored["profiles"][0]["enabledModels"] = ["demo"]
    settings_file.write_text(json.dumps(stored), encoding="utf-8")

    status = client.get("/settings/model").json()["embeddingModelStatus"]
    assert status == {"usable": False, "reason": "模型“embed”在档案“档案甲”中未启用"}


def test_model_settings_survive_reopening_the_app(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"
    seed_package(package)
    config = tmp_path / "config"; config.mkdir()
    (config / "settings.json").write_text(json.dumps({
        "version": 3,
        "profiles": [{
            "id": "a", "name": "档案甲", "baseUrl": "http://a/v1",
            "apiKey": "", "enabled": True, "enabledModels": ["demo"],
        }],
    }), encoding="utf-8")
    first = TestClient(create_app(package))
    assert first.put("/settings/agent", json={"model": "a:demo", "reasoningEffort": "high"}).status_code == 200
    reopened = TestClient(create_app(package))
    body = reopened.get("/settings/model").json()
    assert body["model"] == "a:demo"
    assert body["profileName"] == "档案甲"
    assert body["reasoningEffort"] == "high"


def test_collaboration_settings_defaults_and_round_trip(tmp_path: Path, monkeypatch) -> None:
    config = tmp_path / "config"
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(config))
    first = TestClient(create_app())
    assert first.get("/settings/collaboration").json() == {
        "collabNewThreadTimeoutMinutes": 30,
        "collabNewThreadOnCrossChapterTimeout": True,
        "liveModeEnabled": True,
    }
    assert first.put(
        "/settings/collaboration",
        json={
            "collabNewThreadTimeoutMinutes": 75,
            "collabNewThreadOnCrossChapterTimeout": False,
            "liveModeEnabled": False,
        },
    ).json() == {"saved": True}
    assert TestClient(create_app()).get("/settings/collaboration").json() == {
        "collabNewThreadTimeoutMinutes": 75,
        "collabNewThreadOnCrossChapterTimeout": False,
        "liveModeEnabled": False,
    }
    assert first.put(
        "/settings/collaboration",
        json={
            "collabNewThreadTimeoutMinutes": 75,
            "collabNewThreadOnCrossChapterTimeout": False,
            "liveModeEnabled": True,
        },
    ).json() == {"saved": True}
    assert TestClient(create_app()).get("/settings/collaboration").json()["liveModeEnabled"] is True
    saved = json.loads((config / "settings.json").read_text(encoding="utf-8"))
    assert saved["collabNewThreadTimeoutMinutes"] == 75
    assert saved["collabNewThreadOnCrossChapterTimeout"] is False
    assert saved["liveModeEnabled"] is True


@pytest.mark.parametrize("bad_value", ["yes", 1, 0, None])
def test_collaboration_live_mode_falls_back_for_non_boolean_stored_values(
    tmp_path: Path, monkeypatch, bad_value: object,
) -> None:
    config = tmp_path / "config"
    config.mkdir()
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(config))
    (config / "settings.json").write_text(
        json.dumps({"version": 3, "liveModeEnabled": bad_value}), encoding="utf-8",
    )

    assert TestClient(create_app()).get("/settings/collaboration").json()["liveModeEnabled"] is True


def test_writing_live_mode_preserves_other_collaboration_settings(tmp_path: Path, monkeypatch) -> None:
    config = tmp_path / "config"
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(config))
    client = TestClient(create_app())

    response = client.put(
        "/settings/collaboration",
        json={
            "collabNewThreadTimeoutMinutes": 17,
            "collabNewThreadOnCrossChapterTimeout": False,
            "liveModeEnabled": False,
        },
    )

    assert response.status_code == 200
    assert client.get("/settings/collaboration").json() == {
        "collabNewThreadTimeoutMinutes": 17,
        "collabNewThreadOnCrossChapterTimeout": False,
        "liveModeEnabled": False,
    }


def test_collaboration_timeout_rejects_a_negative_value(tmp_path: Path, monkeypatch) -> None:
    config = tmp_path / "config"
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(config))
    client = TestClient(create_app())
    assert client.put(
        "/settings/collaboration",
        json={
            "collabNewThreadTimeoutMinutes": 75,
            "collabNewThreadOnCrossChapterTimeout": False,
            "liveModeEnabled": True,
        },
    ).status_code == 200

    assert client.put(
        "/settings/collaboration",
        json={
            "collabNewThreadTimeoutMinutes": -5,
            "collabNewThreadOnCrossChapterTimeout": False,
            "liveModeEnabled": True,
        },
    ).status_code == 422

    # This is the load-bearing half.  Asserting only the 422 stays green for a backend
    # that writes the value and *then* rejects the request; asserting the default (30)
    # cannot tell "nothing was written" from "-5 was written and the read side clamped
    # it".  Asserting the previous good value catches both.
    assert client.get("/settings/collaboration").json()["collabNewThreadTimeoutMinutes"] == 75
    saved = json.loads((config / "settings.json").read_text(encoding="utf-8"))
    assert saved["collabNewThreadTimeoutMinutes"] == 75


def test_collaboration_timeout_falls_back_when_the_stored_value_is_negative(
    tmp_path: Path, monkeypatch,
) -> None:
    """A value already on disk — written before the constraint, or typed in by hand."""
    config = tmp_path / "config"
    config.mkdir()
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(config))
    (config / "settings.json").write_text(
        json.dumps({"version": 3, "collabNewThreadTimeoutMinutes": -5}), encoding="utf-8",
    )
    body = TestClient(create_app()).get("/settings/collaboration").json()
    assert body["collabNewThreadTimeoutMinutes"] == 30


def test_collaboration_settings_follow_the_author_not_the_book(
    tmp_path: Path, monkeypatch,
) -> None:
    config = tmp_path / "config"
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(config))
    first_package = tmp_path / "first.navelstar"
    second_package = tmp_path / "second.navelstar"
    seed_package(first_package)
    seed_package(second_package)
    first = TestClient(create_app(first_package))
    second = TestClient(create_app(second_package))
    assert first.put(
        "/settings/collaboration",
        json={
            "collabNewThreadTimeoutMinutes": 12,
            "collabNewThreadOnCrossChapterTimeout": False,
            "liveModeEnabled": True,
        },
    ).status_code == 200
    assert second.get("/settings/collaboration").json() == {
        "collabNewThreadTimeoutMinutes": 12,
        "collabNewThreadOnCrossChapterTimeout": False,
        "liveModeEnabled": True,
    }
    assert first.put(
        "/settings/provider",
        json={
            "profileId": "default",
            "baseUrl": "http://localhost/v1",
            "enabledModels": [],
        },
    ).status_code == 200
    assert second.get("/settings/collaboration").json() == {
        "collabNewThreadTimeoutMinutes": 12,
        "collabNewThreadOnCrossChapterTimeout": False,
        "liveModeEnabled": True,
    }
    for package in (first_package, second_package):
        assert not (package / "settings.json").exists()


def test_provider_profile_rename_only_changes_name(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"
    seed_package(package)
    client = TestClient(create_app(package))
    client.put("/settings/provider", json={"profileId": "default", "baseUrl": "http://one", "apiKey": "secret", "enabledModels": ["a"], "name": "旧"})
    before = json.loads(user_settings_path().read_text(encoding="utf-8"))
    profile_id = before["profiles"][0]["id"]
    assert client.patch(f"/settings/provider/profiles/{profile_id}", json={"name": "新"}).status_code == 200
    after = json.loads(user_settings_path().read_text(encoding="utf-8"))
    assert after["profiles"][0]["name"] == "新"
    for key in ("baseUrl", "apiKey", "enabledModels", "keyless"):
        assert after["profiles"][0][key] == before["profiles"][0][key]
    assert client.patch(f"/settings/provider/profiles/{profile_id}", json={"name": "  "}).status_code == 400
    assert client.patch("/settings/provider/profiles/missing", json={"name": "x"}).status_code == 404


def test_settings_writes_preserve_works_root_across_profile_mutations(tmp_path: Path, monkeypatch) -> None:
    config = tmp_path / "config"
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(config))
    monkeypatch.delenv("NAVELSTAR_WORKS_HOME", raising=False)
    works = tmp_path / "configured-works"
    config.mkdir()
    (config / "settings.json").write_text(
        json.dumps({
            "version": 3,
            "worksRoot": str(works),
            "profiles": [{"id": "a", "name": "旧", "baseUrl": "http://one", "enabled": True}],
        }),
        encoding="utf-8",
    )
    from backend.settings import delete_provider, rename_provider

    assert rename_provider("a", "新") == {"saved": True}
    assert json.loads((config / "settings.json").read_text(encoding="utf-8"))["worksRoot"] == str(works)
    assert works_root() == works
    assert delete_provider("a")["saved"] is False
    assert json.loads((config / "settings.json").read_text(encoding="utf-8"))["worksRoot"] == str(works)
    assert works_root() == works


def test_v1_compatibility_keys_are_not_written_back_as_a_default_profile(
    tmp_path: Path, monkeypatch,
) -> None:
    config = tmp_path / "config"
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(config))
    config.mkdir()
    works = tmp_path / "configured-works"
    (config / "settings.json").write_text(
        json.dumps({
            "provider": {"baseUrl": "http://one"},
            "enabledModels": ["old"],
            "availableModels": ["old"],
            "availableModelsBaseUrl": "http://one",
            "activeProfile": "old",
            "activeProfileFallback": "old",
            "worksRoot": str(works),
        }),
        encoding="utf-8",
    )
    from backend.settings import _canonical_settings, user_settings, write_provider

    write_provider("http://one", None, [], "second", name="第二")
    saved = json.loads((config / "settings.json").read_text(encoding="utf-8"))
    assert saved["worksRoot"] == str(works)
    assert {item.get("name") for item in saved["profiles"]} == {"默认", "第二"}
    assert not any(key in saved for key in (
        "provider", "enabledModels", "availableModels", "availableModelsBaseUrl",
        "activeProfile", "activeProfileFallback",
    ))
    empty = _canonical_settings(user_settings(), [])
    assert empty["profiles"] == []
    assert empty["worksRoot"] == str(works)
    assert "provider" not in empty


def test_api_key_never_enters_package_tree(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"
    seed_package(package)
    secret = "secret-key-1234"
    client = TestClient(create_app(package))
    client.put("/settings/provider", json={"profileId": "default", "baseUrl": "http://localhost/v1", "apiKey": secret, "enabledModels": []})
    client.put("/settings/agent", json={"model": None, "reasoningEffort": None})
    client.put("/chapters/c4/text", json={"text": "正文守卫测试内容"})
    client.post("/history", json={"label": "守卫测试"})
    assert all(secret not in path.read_text(encoding="utf-8", errors="ignore") for path in package.rglob("*") if path.is_file())


def test_empty_key_is_shown_as_unconfigured_even_when_environment_has_a_key(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    monkeypatch.setenv("OPENAI_API_KEY", "environment-secret-000000000000000000000000")
    package = tmp_path / "book.navelstar"
    seed_package(package)
    config = tmp_path / "config"; config.mkdir()
    (config / "settings.json").write_text(json.dumps({
        "version": 3,
        "profiles": [{
            "id": "a", "name": "档案甲", "baseUrl": "http://localhost/v1",
            "apiKey": "", "enabled": True, "enabledModels": ["demo"],
        }],
    }), encoding="utf-8")
    (package / "settings.json").write_text(json.dumps({"agent": {"model": "a:demo"}}), encoding="utf-8")
    response = TestClient(create_app(package)).get("/settings/model")
    assert response.status_code == 200
    profile = response.json()["profiles"][0]
    assert profile["apiKey"] == {"configured": False, "hint": None}
    assert "environment-secret-000000000000000000000000" not in response.text


def test_empty_key_never_reads_environment(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    monkeypatch.setenv("OPENAI_API_KEY", "leaked")
    package = tmp_path / "book.navelstar"
    seed_package(package)
    config = tmp_path / "config"; config.mkdir()
    (config / "settings.json").write_text(json.dumps({"provider": {"profileId": "default", "baseUrl": "http://localhost/v1", "apiKey": ""}, "enabledModels": ["demo"]}), encoding="utf-8")
    (config / "settings.json").write_text(json.dumps({"provider": {"profileId": "default", "baseUrl": "http://localhost/v1", "apiKey": ""}, "enabledModels": ["demo"], "agent": {"profileId": "default", "model": "demo"}}), encoding="utf-8")
    from pydantic_ai.models.openai import OpenAIChatModel

    model = configured_model(package); assert isinstance(model, OpenAIChatModel) and model.provider is not None
    assert model.client.api_key == "-"


def test_unavailable_model_is_distinct(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"; seed_package(package)
    config = tmp_path / "config"; config.mkdir()
    (config / "settings.json").write_text(json.dumps({"provider": {"baseUrl": "http://localhost/v1"}, "enabledModels": ["other"]}), encoding="utf-8")
    (config / "settings.json").write_text(json.dumps({"provider": {"baseUrl": "http://localhost/v1"}, "enabledModels": ["other"], "agent": {"profileId": "default", "model": "demo"}}), encoding="utf-8")
    try: configured_model(package)
    except ModelUnavailableError: return
    raise AssertionError("expected ModelUnavailableError")


def test_config_path_precedence_and_short_hint(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.delenv("NAVELSTAR_CONFIG_HOME", raising=False)
    # ~~XDG_CONFIG_HOME → xdg/navelstar/settings.json~~：设置不落用户目录，XDG 不再管用（作者 09-29）。
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "xdg"))
    monkeypatch.setenv("NAVELSTAR_HOME", str(tmp_path / "run-folder"))
    assert user_settings_path() == tmp_path / "run-folder" / "data" / "settings.json"
    from backend.settings import masked_key
    assert masked_key("abcd")["hint"] is None


def test_provider_key_round_trip_semantics(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"; seed_package(package)
    client = TestClient(create_app(package))
    client.put("/settings/provider", json={"profileId": "default", "baseUrl": "http://one", "apiKey": "keep-me", "enabledModels": []})
    client.put("/settings/provider", json={"profileId": "default", "baseUrl": "http://two", "enabledModels": ["m"]})
    assert client.get("/settings/model").json()["profiles"][0]["apiKey"] == {"configured": False, "hint": None}
    client.put("/settings/provider", json={"profileId": "default", "baseUrl": "http://two", "apiKey": "", "enabledModels": ["m"]})
    assert client.get("/settings/model").json()["profiles"][0]["apiKey"]["configured"] is False


def test_missing_and_malformed_settings_are_disabled(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"; seed_package(package)
    assert configured_model(package) is None
    config = tmp_path / "config"; config.mkdir()
    (config / "settings.json").write_text("{broken", encoding="utf-8")
    (package / "settings.json").write_text("{}", encoding="utf-8")
    assert configured_model(package) is None


def test_damaged_settings_is_previewed_without_moving_then_backed_up_on_write(
    tmp_path: Path, monkeypatch, caplog,
) -> None:
    from datetime import UTC, datetime

    from backend.settings import write_provider

    config = tmp_path / "config"
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(config))
    config.mkdir()
    path = config / "settings.json"
    original = b'{"provider":'
    path.write_bytes(original)
    stamp = datetime(2020, 1, 2, 3, 4, 5, tzinfo=UTC).timestamp()
    import os
    os.utime(path, (stamp, stamp))
    package = tmp_path / "book.navelstar"
    seed_package(package)
    client = TestClient(create_app(package))

    preview = client.get("/settings/model").json()["settingsRecovery"]
    assert preview == {"damagedPath": str(path), "backupName": "settings_20200102.json.backup"}
    assert path.read_bytes() == original

    with caplog.at_level("WARNING", logger="backend.settings"):
        write_provider("http://one", "secret", [], "a")
    backup = config / preview["backupName"]
    assert backup.read_bytes() == original
    assert json.loads(path.read_text(encoding="utf-8"))["profiles"][0]["apiKey"] == "secret"
    assert preview["damagedPath"] in caplog.text
    assert preview["backupName"] in caplog.text
    assert "secret" not in caplog.text


def test_damaged_settings_backup_avoids_existing_name(tmp_path: Path, monkeypatch) -> None:
    import os
    from datetime import UTC, datetime

    from backend.settings import write_provider

    config = tmp_path / "config"
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(config))
    config.mkdir()
    path = config / "settings.json"
    path.write_text("{broken", encoding="utf-8")
    stamp = datetime(2020, 1, 2, tzinfo=UTC).timestamp()
    os.utime(path, (stamp, stamp))
    first = config / "settings_20200102.json.backup"
    first.write_bytes(b"keep me")
    write_provider("http://one", None, [], "a")
    assert first.read_bytes() == b"keep me"
    assert (config / "settings_20200102-2.json.backup").read_text(encoding="utf-8") == "{broken"


def test_non_object_json_settings_is_backed_up(tmp_path: Path, monkeypatch) -> None:
    from backend.settings import write_provider

    config = tmp_path / "config"
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(config))
    config.mkdir()
    (config / "settings.json").write_text("[]", encoding="utf-8")
    write_provider("http://one", None, [], "a")
    backups = list(config.glob("settings_*.json.backup"))
    assert len(backups) == 1
    assert backups[0].read_text(encoding="utf-8") == "[]"


def test_settings_write_does_not_backup_missing_blank_or_valid_files(tmp_path: Path, monkeypatch) -> None:
    from backend.settings import write_provider

    # 带 BOM 的两种是记事本存成 UTF-8 的样子：只剩一个 BOM 的空文件和空白一样，带 BOM 的合法 JSON 和不带的一样。
    for name, content in (
        ("missing", None), ("blank", b"  \n"), ("valid", b"{}"),
        ("bom-blank", codecs.BOM_UTF8 + b"\r\n"), ("bom-valid", codecs.BOM_UTF8 + b"{}\r\n"),
    ):
        config = tmp_path / name
        monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(config))
        config.mkdir()
        if content is not None:
            (config / "settings.json").write_bytes(content)
        write_provider("http://one", None, [], "a")
        assert not list(config.glob("*.backup")), name
        assert (config / "settings.json").is_file()


NOTEPAD_SETTINGS = {
    "version": 3,
    "profiles": [{"id": "p1", "name": "档案一", "baseUrl": "https://x", "apiKey": "sk-test", "enabled": True,
                  "enabledModels": ["m"], "availableModels": [], "keyless": False}],
    "agent": {"profileId": "p1", "profileName": "档案一", "model": "m", "reasoningEffort": "low"},
    "worksRoot": "/书",
}


def _plain_bytes(value: dict[str, Any]) -> bytes:
    return json.dumps(value, ensure_ascii=False, indent=2).encode("utf-8")


def _notepad_bytes(value: dict[str, Any]) -> bytes:
    """作者用记事本手改、「另存为 UTF-8」的样子：开头一个 BOM，换行是 CRLF。"""
    return codecs.BOM_UTF8 + json.dumps(value, ensure_ascii=False, indent=2).replace("\n", "\r\n").encode("utf-8")


def test_global_settings_saved_by_notepad_with_a_bom_read_the_same_and_survive_the_next_save(
    tmp_path: Path, monkeypatch,
) -> None:
    """带 BOM + CRLF 的合法全局设置：读回来和不带 BOM 的一样、不判坏；存一次设置之后不被挪成 .backup，存下来的也一样。"""
    from backend.settings import set_skill_disabled

    package = tmp_path / "book.navelstar"
    seed_package(package)
    seen: dict[str, dict[str, Any]] = {}
    for name, encode in (("plain", _plain_bytes), ("notepad", _notepad_bytes)):
        config = tmp_path / name
        monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(config))
        config.mkdir()
        (config / "settings.json").write_bytes(encode(NOTEPAD_SETTINGS))
        body = TestClient(create_app(package)).get("/settings/model").json()
        settings = user_settings()
        set_skill_disabled("某个技能", True)
        seen[name] = {
            "settings": settings, "recovery": body["settingsRecovery"], "view": {**body, "configPath": None},
            "backups": sorted(path.name for path in config.glob("*.backup")),
            "saved": json.loads((config / "settings.json").read_text(encoding="utf-8")),
        }
    plain, notepad = seen["plain"], seen["notepad"]
    assert notepad["settings"] == plain["settings"]
    assert notepad["settings"]["worksRoot"] == "/书"  # 两边读到的是那份内容，不是一样的空
    assert notepad["recovery"] is None
    assert notepad["view"] == plain["view"]
    assert notepad["backups"] == plain["backups"] == []
    assert notepad["saved"] == plain["saved"]
    assert notepad["saved"]["profiles"][0]["apiKey"] == "sk-test"


def test_package_settings_saved_by_notepad_with_a_bom_keep_their_other_fields_on_the_next_write(
    tmp_path: Path, monkeypatch,
) -> None:
    """书里那份带 BOM + CRLF：读回来和不带 BOM 的一样；下一次写（换模型）不把作者手写的那几格整份盖掉。"""
    from backend.settings import package_settings, write_agent

    config = tmp_path / "config"
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(config))
    config.mkdir()
    (config / "settings.json").write_text("{}", encoding="utf-8")
    stored = {"version": 1, "embedding": {"model": "p1:嵌入"}, "作者手写": "这一格要留着"}
    seen: dict[str, tuple[dict[str, Any], dict[str, Any]]] = {}
    for name, encode in (("plain", _plain_bytes), ("notepad", _notepad_bytes)):
        package = tmp_path / f"{name}.navelstar"
        package.mkdir()
        (package / "settings.json").write_bytes(encode(stored))
        before = package_settings(package)
        write_agent(package, None, None, None, None)
        seen[name] = (before, json.loads((package / "settings.json").read_text(encoding="utf-8")))
    assert seen["notepad"][0] == seen["plain"][0] == stored
    assert seen["notepad"][1] == seen["plain"][1]
    assert seen["notepad"][1]["作者手写"] == "这一格要留着"


def test_model_view_always_exposes_null_settings_recovery_when_file_is_healthy_or_missing(
    tmp_path: Path, monkeypatch,
) -> None:
    package = tmp_path / "book.navelstar"
    seed_package(package)
    for config in (tmp_path / "missing", tmp_path / "healthy"):
        monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(config))
        config.mkdir()
        if config.name == "healthy":
            (config / "settings.json").write_text("{}", encoding="utf-8")
        body = TestClient(create_app(package)).get("/settings/model").json()
        assert "settingsRecovery" in body
        assert body["settingsRecovery"] is None


def test_warning_never_logs_damaged_settings_bytes(tmp_path: Path, monkeypatch, caplog) -> None:
    import os
    from datetime import UTC, datetime

    from backend.settings import write_provider

    config = tmp_path / "config"
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(config))
    config.mkdir()
    path = config / "settings.json"
    secret = "sk-" + "0" * 32
    original = ('{"provider":{"baseUrl":"https://provider.example/v1",'
                f'"apiKey":"{secret}"}}').encode()
    path.write_bytes(original)
    stamp = datetime(2020, 1, 2, tzinfo=UTC).timestamp()
    os.utime(path, (stamp, stamp))

    with caplog.at_level("WARNING", logger="backend.settings"):
        write_provider("http://one", None, [], "a")

    assert "settings_20200102.json.backup" in caplog.text
    assert str(path) in caplog.text
    assert secret not in caplog.text
    assert original.decode() not in caplog.text
    assert "https://provider.example/v1" not in caplog.text


def test_package_settings_are_not_backed_up_by_user_recovery(tmp_path: Path, monkeypatch) -> None:
    from backend.settings import write_agent

    config = tmp_path / "config"
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(config))
    config.mkdir()
    user_path = config / "settings.json"
    user_path.write_text("{}", encoding="utf-8")
    package = tmp_path / "book.navelstar"
    package.mkdir()
    package_settings = package / "settings.json"
    package_settings.write_text("{broken", encoding="utf-8")

    write_agent(package, None, None, None, None)

    assert not list(package.glob("*.backup"))
    assert json.loads(package_settings.read_text(encoding="utf-8"))["agent"] == {
        "profileId": None, "profileName": None, "modelName": None, "reasoningEffort": None,
    }
    assert not list(config.glob("*.backup"))


def test_effort_retry_predicate_requires_parameter_name() -> None:
    from backend.settings import should_retry_reasoning_effort
    settings = {"openai_reasoning_effort": "medium"}
    assert not should_retry_reasoning_effort(Exception("400 model_not_found: model does not exist"), settings)
    assert should_retry_reasoning_effort(Exception("Unsupported parameter: reasoning_effort"), settings)
    from pydantic_ai.models.openai import OpenAIChatModel
    assert hasattr(OpenAIChatModel, "_completions_create")

def _model_settings_contract() -> dict:
    return json.loads((Path(__file__).parents[2] / "contracts" / "model-settings.json").read_text(encoding="utf-8"))


def test_reasoning_effort_levels_and_legacy_reads_match_the_contract() -> None:
    """五档、旧值怎么读、被拒之后退到哪一档——后端和合同是同一份（前端 `panel.test.ts` 读同一份）。"""
    from backend.settings import REASONING_EFFORTS, _effort_step_down, effective_reasoning_effort

    contract = _model_settings_contract()["reasoningEffort"]
    assert list(REASONING_EFFORTS) == contract["levels"] == ["low", "medium", "high", "xhigh", "max"]
    for level in REASONING_EFFORTS:
        assert effective_reasoning_effort(level) == level
    # 旧设置：不指定（null / 缺席）当 medium、none 当 low、认不出的同 null。
    assert effective_reasoning_effort(None) == contract["legacy"]["null"] == "medium"
    assert effective_reasoning_effort("none") == contract["legacy"]["none"] == "low"
    assert effective_reasoning_effort("ultra") == contract["legacy"]["unknown"] == "medium"
    # 「mid」只是屏幕上的字，存的、发的都不是它。
    assert effective_reasoning_effort("mid") == "medium"
    assert contract["labels"]["medium"] == "mid"
    assert {level: _effort_step_down(level) for level in REASONING_EFFORTS} == contract["stepDown"]


def test_chat_sends_the_stored_level_and_reads_legacy_without_rewriting_disk(tmp_path: Path, monkeypatch) -> None:
    """发出去的 `openai_reasoning_effort` 就是存的那一档；旧值照合同读，**盘上一个字不改**。"""
    from backend.agent import chat_model_settings

    config = tmp_path / "config"
    config.mkdir()
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(config))
    settings_file = config / "settings.json"
    for stored, sent in [("low", "low"), ("medium", "medium"), ("high", "high"), ("xhigh", "xhigh"),
                         ("max", "max"), (None, "medium"), ("none", "low")]:
        raw = json.dumps({"version": 3, "profiles": [], "agent": {
            "profileId": None, "profileName": None, "model": None, "reasoningEffort": stored,
        }}, ensure_ascii=False)
        settings_file.write_text(raw, encoding="utf-8")
        assert chat_model_settings(None) == {"openai_reasoning_effort": sent}, stored
        assert settings_file.read_text(encoding="utf-8") == raw, stored


def test_effort_retry_behaviour_with_real_provider() -> None:
    from openai import AsyncOpenAI
    from pydantic_ai.messages import ModelRequest, UserPromptPart
    from pydantic_ai.models import ModelRequestParameters
    from pydantic_ai.providers.openai import OpenAIProvider

    requests: list[dict[str, object]] = []
    mode = {"value": "reject_effort"}

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self) -> None:
            size = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(size) or b"{}")
            requests.append(body)
            effort = body.get("reasoning_effort")
            rejects = (
                (mode["value"] == "reject_effort" and "reasoning_effort" in body)
                # 只认到 high：xhigh / max 被拒，high 及以下照收（「没有这么高」那一种服务商）。
                or (mode["value"] == "reject_above_high" and effort in ("xhigh", "max"))
            )
            if rejects:
                payload = json.dumps({"error": {"message": "Unsupported parameter: reasoning_effort"}}).encode()
                self.send_response(400)
            elif mode["value"] == "model_not_found":
                payload = json.dumps({"error": {"message": "The model demo does not exist"}}).encode()
                self.send_response(400)
            else:
                payload = json.dumps({
                    "id": "completion-1", "object": "chat.completion", "created": 1,
                    "model": "demo", "choices": [{
                        "index": 0,
                        "message": {"role": "assistant", "content": "hi"},
                        "finish_reason": "stop",
                    }],
                    "usage": {"prompt_tokens": 1, "completion_tokens": 1, "total_tokens": 2},
                }).encode()
                self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, *_args: object) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base_url = f"http://127.0.0.1:{server.server_address[1]}/v1"

    from backend.settings import _EFFORT_CEILING, EffortRetryModel

    def make_model() -> EffortRetryModel:
        return EffortRetryModel(
            "demo",
            provider=OpenAIProvider(openai_client=AsyncOpenAI(
                base_url=base_url, api_key="-", timeout=10.0, max_retries=0,
            )),
        )

    messages = [ModelRequest([UserPromptPart(content="hello")])]
    settings = {"openai_reasoning_effort": "medium"}

    async def run() -> None:
        _EFFORT_CEILING.clear()
        requests.clear()
        mode["value"] = "reject_effort"
        await make_model().request(messages, settings, ModelRequestParameters())  # type: ignore[arg-type]
        assert len(requests) == 2
        assert "reasoning_effort" in requests[0]
        assert "reasoning_effort" not in requests[1]

        requests.clear()
        await make_model().request(messages, settings, ModelRequestParameters())  # type: ignore[arg-type]
        assert len(requests) == 1
        assert "reasoning_effort" not in requests[0]

        _EFFORT_CEILING.clear()
        requests.clear()
        mode["value"] = "model_not_found"
        with pytest.raises(Exception, match="model demo does not exist"):
            await make_model().request(messages, settings, ModelRequestParameters())  # type: ignore[arg-type]
        assert len(requests) == 1

        # —— 五档之后：max 被拒先退到 high，不是整格扔掉；记住「最高认到 high」，下一轮直接从 high 发 ——
        # 证伪：退档写成「被拒就整格去掉」，红在第二个请求带不带 high 那一句；不记住，红在下一轮的请求数（2 而不是 1）。
        _EFFORT_CEILING.clear()
        requests.clear()
        mode["value"] = "reject_above_high"
        highest = {"openai_reasoning_effort": "max"}
        await make_model().request(messages, highest, ModelRequestParameters())  # type: ignore[arg-type]
        assert [one.get("reasoning_effort") for one in requests] == ["max", "high"]

        requests.clear()
        await make_model().request(messages, highest, ModelRequestParameters())  # type: ignore[arg-type]
        assert [one.get("reasoning_effort") for one in requests] == ["high"]

        # 比记住的那一档低的照作者选的发——记住的是上限，不是「以后一律 high」。
        requests.clear()
        await make_model().request(messages, {"openai_reasoning_effort": "low"}, ModelRequestParameters())  # type: ignore[arg-type]
        assert [one.get("reasoning_effort") for one in requests] == ["low"]

        # —— high 也被拒（这一家整个不认这一格）：max → high → 不发；下一轮直接不发 ——
        _EFFORT_CEILING.clear()
        requests.clear()
        mode["value"] = "reject_effort"
        await make_model().request(messages, highest, ModelRequestParameters())  # type: ignore[arg-type]
        assert [one.get("reasoning_effort") for one in requests] == ["max", "high", None]
        assert "reasoning_effort" not in requests[2]

        requests.clear()
        await make_model().request(messages, highest, ModelRequestParameters())  # type: ignore[arg-type]
        assert len(requests) == 1
        assert "reasoning_effort" not in requests[0]

    try:
        asyncio.run(run())
    finally:
        server.shutdown()
        server.server_close()


def test_effort_retry_behaviour_and_memory(monkeypatch) -> None:
    from pydantic_ai.messages import ModelRequest, ModelResponse, UserPromptPart
    from pydantic_ai.models import ModelRequestParameters

    from backend.settings import _EFFORT_CEILING, EffortRetryModel
    calls = []
    mode = ["not-found"]
    async def fake_create(self, messages, stream, model_settings, request_parameters):
        calls.append(dict(model_settings))
        if mode[0] == "not-found":
            raise RuntimeError("400 model_not_found: model does not exist")
        if mode[0] == "unsupported" and len(calls) == 1:
            raise RuntimeError("Unsupported parameter: reasoning_effort")
        return ModelResponse(parts=[])
    monkeypatch.setattr("pydantic_ai.models.openai.OpenAIChatModel._completions_create", fake_create)
    _EFFORT_CEILING.clear()
    from pydantic_ai.providers.openai import OpenAIProvider
    model = EffortRetryModel("demo", provider=OpenAIProvider(api_key="-"))
    messages = [ModelRequest([UserPromptPart(content="hello")])]
    settings = {"openai_reasoning_effort": "medium"}
    request_messages = messages
    async def run() -> None:
        with pytest.raises(RuntimeError, match="model_not_found"):
            await model.request(request_messages, settings, ModelRequestParameters())  # type: ignore[arg-type]
        assert len(calls) == 1
        calls.clear(); mode[0] = "unsupported"
        await model.request(request_messages, settings, ModelRequestParameters())  # type: ignore[arg-type]
        assert len(calls) == 2
        assert "openai_reasoning_effort" in calls[0]
        assert "openai_reasoning_effort" not in calls[1]
        calls.clear(); mode[0] = "memory"
        await model.request(request_messages, settings, ModelRequestParameters())  # type: ignore[arg-type]
        assert len(calls) == 1
        assert "openai_reasoning_effort" not in calls[0]
        _EFFORT_CEILING.clear()
    asyncio.run(run())

@pytest.mark.parametrize(
    ("failure", "expected"),
    [
        (RuntimeError("connection refused"), "无法连接服务商，请检查域名和 Base URL"),
        (RuntimeError("401 Unauthorized"), "服务商拒绝了请求（401）"),
        (RuntimeError("Request timed out"), "连接服务商超时"),
    ],
)
def test_provider_model_list_failure_reasons(tmp_path: Path, monkeypatch, failure: Exception, expected: str) -> None:
    import openai
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"; seed_package(package)
    TestClient(create_app(package)).put("/settings/provider", json={"profileId": "default", "baseUrl": "http://fake/v1", "apiKey": "test-key", "enabledModels": []})
    class Models:
        async def list(self): raise failure
    class FakeClient: models = Models()
    monkeypatch.setattr(openai, "AsyncOpenAI", lambda **kwargs: FakeClient())
    response = TestClient(create_app(package)).post("/settings/provider/models", json={"profileId": "default", "baseUrl": "http://fake/v1", "apiKey": "test-key"})
    assert response.status_code == 200
    assert response.json() == {"models": [], "error": "model_list_failed", "reason": expected}


def test_provider_model_list_rejects_non_list_data(tmp_path: Path, monkeypatch) -> None:
    from types import SimpleNamespace

    import openai
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"; seed_package(package)
    TestClient(create_app(package)).put("/settings/provider", json={"profileId": "default", "baseUrl": "http://fake/v1", "apiKey": "test-key", "enabledModels": []})
    class Models:
        async def list(self): return SimpleNamespace(data=None)
    class FakeClient: models = Models()
    monkeypatch.setattr(openai, "AsyncOpenAI", lambda **kwargs: FakeClient())
    response = TestClient(create_app(package)).post("/settings/provider/models", json={"profileId": "default", "baseUrl": "http://fake/v1", "apiKey": "test-key"})
    assert response.status_code == 200
    assert response.json() == {"models": [], "error": "model_list_failed", "reason": "服务商返回的不是模型列表"}


def test_default_config_path(monkeypatch) -> None:
    monkeypatch.delenv("NAVELSTAR_CONFIG_HOME", raising=False)
    monkeypatch.delenv("XDG_CONFIG_HOME", raising=False)
    monkeypatch.delenv("NAVELSTAR_HOME", raising=False)
    # ~~`~/.config/navelstar/settings.json`~~：运行文件夹（仓库根）下的 data/settings.json（作者 09-29）。
    assert user_settings_path() == Path(__file__).resolve().parents[2] / "data" / "settings.json"


def test_provider_models_persist_and_retain(monkeypatch, tmp_path: Path) -> None:
    from types import SimpleNamespace

    import openai
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"; seed_package(package)
    class Models:
        async def list(self): return SimpleNamespace(data=[SimpleNamespace(id="a"), SimpleNamespace(id="b")])
    class Client: models = Models()
    monkeypatch.setattr(openai, "AsyncOpenAI", lambda **kwargs: Client())
    client = TestClient(create_app(package))
    client.put("/settings/provider", json={"profileId": "default", "baseUrl": "http://one/v1", "enabledModels": ["a"]})
    assert client.post("/settings/provider/models", json={"profileId": "default", "baseUrl": "http://one/v1"}).json()["models"] == ["a", "b"]
    body = client.get("/settings/model").json()["profiles"][0]
    assert body["availableModels"] == ["a", "b"] and body["availableModels"] != body["enabledModels"]
    client.put("/settings/provider", json={"profileId": "default", "baseUrl": "http://one/v1", "enabledModels": []})
    assert client.get("/settings/model").json()["profiles"][0]["availableModels"] == ["a", "b"]


def test_model_list_for_profile_preserves_other_profile_key(monkeypatch, tmp_path: Path) -> None:
    from types import SimpleNamespace

    import openai
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"; seed_package(package)
    client = TestClient(create_app(package))
    client.put("/settings/provider", json={"profileId": "a", "name": "A", "baseUrl": "http://same", "apiKey": "secret-a", "enabledModels": []})
    client.put("/settings/provider", json={"profileId": "b", "name": "B", "baseUrl": "http://same", "apiKey": "secret-b", "enabledModels": []})

    class Models:
        async def list(self): return SimpleNamespace(data=[SimpleNamespace(id="a-model")])
    monkeypatch.setattr(openai, "AsyncOpenAI", lambda **kwargs: type("Client", (), {"models": Models()})())

    response = client.post("/settings/provider/models", json={"profileId": "a", "baseUrl": "http://same"})
    assert response.json() == {"models": ["a-model"]}
    settings = json.loads(user_settings_path().read_text(encoding="utf-8"))
    profile_b = next(item for item in settings["profiles"] if item["id"] == "b")
    assert profile_b["apiKey"] == "secret-b"


def test_keyless_save_clears_existing_key_without_base_url_change(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"; seed_package(package)
    client = TestClient(create_app(package))
    client.put("/settings/provider", json={"profileId": "a", "baseUrl": "http://same", "apiKey": "secret-a", "enabledModels": []})
    client.put("/settings/provider", json={"profileId": "a", "baseUrl": "http://same", "apiKey": None, "enabledModels": [], "keyless": True})
    settings = json.loads(user_settings_path().read_text(encoding="utf-8"))
    profile = next(item for item in settings["profiles"] if item["id"] == "a")
    assert profile["apiKey"] == ""
    assert profile["keyless"] is True


def test_switching_profiles_does_not_change_any_key(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"; seed_package(package)
    client = TestClient(create_app(package))
    client.put("/settings/provider", json={"profileId": "a", "baseUrl": "http://same", "apiKey": "secret-a", "enabledModels": [], "name": "A"})
    client.put("/settings/provider", json={"profileId": "b", "baseUrl": "http://same", "apiKey": "secret-b", "enabledModels": [], "name": "B"})
    before = json.loads(user_settings_path().read_text(encoding="utf-8"))
    assert client.put("/settings/provider/profiles/b/enabled", json={"enabled": True}).json() == {"saved": True}
    after = json.loads(user_settings_path().read_text(encoding="utf-8"))
    assert {item["id"]: item["apiKey"] for item in after["profiles"]} == {item["id"]: item["apiKey"] for item in before["profiles"]}


def _seed_profiles(config: Path, profiles: list[dict[str, object]], active: str) -> None:
    config.mkdir(parents=True, exist_ok=True)
    (config / "settings.json").write_text(
        json.dumps({"version": 2, "activeProfile": active, "profiles": profiles}), encoding="utf-8"
    )


def _profile(pid: str, key: str) -> dict[str, object]:
    return {"id": pid, "name": pid.upper(), "baseUrl": f"http://{pid}/v1", "apiKey": key,
            "enabledModels": [pid], "availableModels": [pid], "availableModelsBaseUrl": f"http://{pid}/v1",
            "keyless": False}


def test_deleting_a_profile_keeps_every_other_profile_intact(monkeypatch, tmp_path: Path) -> None:
    config = tmp_path / "config"
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(config))
    _seed_profiles(config, [_profile("a", "secret-a"), _profile("b", "secret-b"), _profile("c", "secret-c")], "a")
    package = tmp_path / "book.navelstar"; seed_package(package)
    before = json.loads(user_settings_path().read_text(encoding="utf-8"))
    client = TestClient(create_app(package))
    response = client.delete("/settings/provider/profiles/b")
    assert response.json() == {"saved": True}
    assert "secret-b" not in response.text
    after = json.loads(user_settings_path().read_text(encoding="utf-8"))
    kept = {item["id"]: item for item in after["profiles"]}
    assert set(kept) == {"a", "c"}
    # v3 migration adds the explicit enabled flag while preserving every
    # profile value that existed before the write.
    before_by_id = {item["id"]: item for item in before["profiles"]}
    for profile_id in ("a", "c"):
        for key, value in before_by_id[profile_id].items():
            assert kept[profile_id][key] == value
        assert kept[profile_id]["enabled"] is True


def test_deleted_profile_key_is_gone_from_disk(monkeypatch, tmp_path: Path) -> None:
    config = tmp_path / "config"
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(config))
    _seed_profiles(config, [_profile("a", "secret-a"), _profile("b", "secret-b")], "a")
    package = tmp_path / "book.navelstar"; seed_package(package)
    assert TestClient(create_app(package)).delete("/settings/provider/profiles/b").json()["saved"] is True
    assert "secret-b" not in user_settings_path().read_text(encoding="utf-8")


def test_deleting_the_active_profile_moves_the_pointer(monkeypatch, tmp_path: Path) -> None:
    config = tmp_path / "config"
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(config))
    _seed_profiles(config, [_profile("a", "secret-a"), _profile("b", "secret-b")], "a")
    package = tmp_path / "book.navelstar"; seed_package(package)
    client = TestClient(create_app(package))
    assert client.delete("/settings/provider/profiles/a").json() == {"saved": True}
    view = client.get("/settings/model").json()
    assert [p["id"] for p in view["profiles"]] == ["b"]


def test_deleting_another_profile_preserves_file_order_without_active_profile(monkeypatch, tmp_path: Path) -> None:
    config = tmp_path / "config"
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(config))
    _seed_profiles(config, [_profile("a", "secret-a"), _profile("b", "secret-b"), _profile("c", "secret-c")], "c")
    package = tmp_path / "book.navelstar"; seed_package(package)
    client = TestClient(create_app(package))
    assert client.delete("/settings/provider/profiles/a").json() == {"saved": True}
    assert [p["id"] for p in client.get("/settings/model").json()["profiles"]] == ["b", "c"]


def test_last_profile_cannot_be_deleted(monkeypatch, tmp_path: Path) -> None:
    config = tmp_path / "config"
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(config))
    _seed_profiles(config, [_profile("a", "secret-a")], "a")
    package = tmp_path / "book.navelstar"; seed_package(package)
    before = user_settings_path().read_text(encoding="utf-8")
    client = TestClient(create_app(package))
    assert client.delete("/settings/provider/profiles/a").json() == {"saved": False, "reason": "至少要留一个档案"}
    assert user_settings_path().read_text(encoding="utf-8") == before
    assert [item["id"] for item in client.get("/settings/model").json()["profiles"]] == ["a"]


def test_deleting_an_unknown_profile_changes_nothing(monkeypatch, tmp_path: Path) -> None:
    config = tmp_path / "config"
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(config))
    _seed_profiles(config, [_profile("a", "secret-a"), _profile("b", "secret-b")], "a")
    package = tmp_path / "book.navelstar"; seed_package(package)
    before = user_settings_path().read_text(encoding="utf-8")
    client = TestClient(create_app(package))
    assert client.delete("/settings/provider/profiles/nope").json() == {"saved": False, "reason": "找不到这个档案"}
    assert user_settings_path().read_text(encoding="utf-8") == before


def test_writing_profile_preserves_other_profile_fields(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"; seed_package(package)
    client = TestClient(create_app(package))
    client.put("/settings/provider", json={"profileId": "a", "baseUrl": "http://a", "apiKey": "secret-a", "enabledModels": ["a"], "name": "A"})
    client.put("/settings/provider", json={"profileId": "b", "baseUrl": "http://b", "apiKey": "secret-b", "enabledModels": ["b"], "name": "B"})
    before = json.loads(user_settings_path().read_text(encoding="utf-8"))
    client.put("/settings/provider", json={"profileId": "a", "baseUrl": "http://a-new", "apiKey": "secret-a-new", "enabledModels": ["a-new"], "name": "A-new"})
    after = json.loads(user_settings_path().read_text(encoding="utf-8"))
    before_b = next(item for item in before["profiles"] if item["id"] == "b")
    after_b = next(item for item in after["profiles"] if item["id"] == "b")
    assert after_b == before_b


def test_profiles_same_base_url_keep_distinct_keys(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"; seed_package(package)
    client = TestClient(create_app(package))
    client.put("/settings/provider", json={"profileId": "a", "baseUrl": "http://same", "apiKey": "secret-a", "enabledModels": []})
    client.put("/settings/provider", json={"profileId": "b", "baseUrl": "http://same", "apiKey": "secret-b", "enabledModels": []})
    settings = json.loads(user_settings_path().read_text(encoding="utf-8"))
    keys = {item["id"]: item["apiKey"] for item in settings["profiles"]}
    assert {keys["a"], keys["b"]} == {"secret-a", "secret-b"}


def test_model_settings_masks_every_profile_key_in_response(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"; seed_package(package)
    client = TestClient(create_app(package))
    client.put("/settings/provider", json={"profileId": "a", "name": "A", "baseUrl": "http://a", "apiKey": "secret-a-key", "enabledModels": []})
    client.put("/settings/provider", json={"profileId": "b", "name": "B", "baseUrl": "http://b", "apiKey": "secret-b-key", "enabledModels": []})
    response = client.get("/settings/model")
    assert "secret-a-key" not in response.text
    assert "secret-b-key" not in response.text
    profiles = {item["id"]: item for item in response.json()["profiles"]}
    assert profiles["a"]["apiKey"] == {"configured": True, "hint": "…-key"}
    assert profiles["b"]["apiKey"] == {"configured": True, "hint": "…-key"}


def test_non_keyless_profile_without_key_is_blocked_before_network_request(monkeypatch, tmp_path: Path) -> None:
    from types import SimpleNamespace

    import openai
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"; seed_package(package)
    client = TestClient(create_app(package))
    client.put("/settings/provider", json={"profileId": "plain", "baseUrl": "http://fake/v1", "enabledModels": []})
    seen = {"factory": 0, "list": 0}

    class Models:
        async def list(self):
            seen["list"] += 1
            return SimpleNamespace(data=[])

    def factory(**_kwargs):
        seen["factory"] += 1
        return type("Client", (), {"models": Models()})()

    monkeypatch.setattr(openai, "AsyncOpenAI", factory)
    response = client.post(
        "/settings/provider/models",
        json={"profileId": "plain", "baseUrl": "http://other/v1"},
    )
    assert response.json() == {
        "models": [], "error": "model_list_failed", "reason": "这个地址还没有密钥，请先填写",
    }
    assert seen == {"factory": 0, "list": 0}


def test_keyless_profile_without_key_still_fetches_models(monkeypatch, tmp_path: Path) -> None:
    from types import SimpleNamespace

    import openai
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"; seed_package(package)
    client = TestClient(create_app(package))
    client.put("/settings/provider", json={"profileId": "keyless", "baseUrl": "http://fake/v1", "enabledModels": [], "keyless": True})
    seen: dict[str, Any] = {"factory": 0, "list": 0}

    class Models:
        async def list(self):
            seen["list"] += 1
            return SimpleNamespace(data=[SimpleNamespace(id="local")])

    def factory(**kwargs):
        seen["factory"] += 1
        seen.update(kwargs)
        return type("Client", (), {"models": Models()})()

    monkeypatch.setattr(openai, "AsyncOpenAI", factory)
    response = client.post(
        "/settings/provider/models",
        json={"profileId": "keyless", "baseUrl": "http://other/v1"},
    )
    assert response.json() == {"models": ["local"]}
    assert seen["api_key"] == "-"
    assert seen["factory"] == 1
    assert seen["list"] == 1


def test_keyless_profile_can_fetch_models_without_key(monkeypatch, tmp_path: Path) -> None:
    from types import SimpleNamespace

    import openai
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"; seed_package(package)
    client = TestClient(create_app(package))
    client.put("/settings/provider", json={"profileId": "ollama", "baseUrl": "http://ollama/v1", "apiKey": "secret", "enabledModels": [], "keyless": True})
    seen: dict[str, Any] = {"count": 0}

    class Models:
        async def list(self):
            seen["count"] += 1
            return SimpleNamespace(data=[SimpleNamespace(id="local")])

    def factory(**kwargs):
        seen.update(kwargs)
        return type("Client", (), {"models": Models()})()

    monkeypatch.setattr(openai, "AsyncOpenAI", factory)
    response = client.post("/settings/provider/models", json={"profileId": "ollama", "baseUrl": "http://new-ollama/v1"})
    assert response.json() == {"models": ["local"]}
    assert seen["api_key"] == "-"
    assert seen["count"] == 1


def test_keyless_profile_model_fetch_never_uses_environment_key(monkeypatch, tmp_path: Path) -> None:
    from types import SimpleNamespace

    import openai
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    monkeypatch.setenv("OPENAI_API_KEY", "leaked")
    package = tmp_path / "book.navelstar"; seed_package(package)
    client = TestClient(create_app(package))
    client.put("/settings/provider", json={"profileId": "ollama", "baseUrl": "http://ollama/v1", "apiKey": "secret", "enabledModels": [], "keyless": True})
    seen: dict[str, object] = {}
    class Models:
        async def list(self): return SimpleNamespace(data=[])
    def factory(**kwargs):
        seen.update(kwargs)
        return type("Client", (), {"models": Models()})()
    monkeypatch.setattr(openai, "AsyncOpenAI", factory)
    assert client.post("/settings/provider/models", json={"profileId": "ollama", "baseUrl": "http://new-ollama/v1"}).json() == {"models": []}
    assert seen["api_key"] == "-"
    assert all("leaked" not in repr(value) for value in seen.values())
    assert "Authorization" not in repr(seen)


def test_keyless_profile_never_sends_stored_key_from_disk(monkeypatch, tmp_path: Path) -> None:
    from types import SimpleNamespace

    import openai
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"; seed_package(package)
    config = tmp_path / "config"; config.mkdir()
    (config / "settings.json").write_text(json.dumps({
        "version": 2,
        "activeProfile": "ollama",
        "profiles": [{
            "id": "ollama", "name": "Ollama", "baseUrl": "http://ollama/v1",
            "apiKey": "sk-stored", "keyless": True, "enabledModels": [],
        }],
    }), encoding="utf-8")
    seen: dict[str, object] = {}
    class Models:
        async def list(self): return SimpleNamespace(data=[])
    def factory(**kwargs):
        seen.update(kwargs)
        return type("Client", (), {"models": Models()})()
    monkeypatch.setattr(openai, "AsyncOpenAI", factory)
    response = TestClient(create_app(package)).post(
        "/settings/provider/models", json={"profileId": "ollama", "baseUrl": "http://ollama/v1"},
    )
    assert response.json() == {"models": []}
    assert seen["api_key"] == "-"
    assert "sk-stored" not in repr(seen)


def test_keyless_profile_survives_app_restart(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"; seed_package(package)
    client = TestClient(create_app(package))
    client.put("/settings/provider", json={"profileId": "ollama", "baseUrl": "http://ollama/v1", "apiKey": "secret", "enabledModels": [], "keyless": True})
    restarted = TestClient(create_app(package))
    profiles = {item["id"]: item for item in restarted.get("/settings/model").json()["profiles"]}
    assert profiles["ollama"]["keyless"] is True


def test_models_request_uses_saved_key_when_omitted(monkeypatch, tmp_path: Path) -> None:
    from types import SimpleNamespace

    import openai
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"; seed_package(package)
    client = TestClient(create_app(package))
    client.put("/settings/provider", json={"profileId": "default", "baseUrl": "http://fake/v1", "apiKey": "saved-secret", "enabledModels": []})
    seen = {}
    class Models:
        async def list(self): return SimpleNamespace(data=[])
    def factory(**kwargs): seen.update(kwargs); return type("Client", (), {"models": Models()})()
    monkeypatch.setattr(openai, "AsyncOpenAI", factory)
    assert client.post("/settings/provider/models", json={"profileId": "default", "baseUrl": "http://fake/v1"}).json() == {"models": []}
    assert seen["api_key"] == "saved-secret"


def test_switching_base_url_without_key_clears_old_key(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"; seed_package(package)
    client = TestClient(create_app(package))
    client.put("/settings/provider", json={"profileId": "default", "baseUrl": "https://a.example/v1", "apiKey": "sk-A-PROVIDER-SECRET", "enabledModels": []})
    client.put("/settings/provider", json={"profileId": "default", "baseUrl": "https://b.example/v1", "apiKey": None, "enabledModels": []})
    assert client.get("/settings/model").json()["profiles"][0]["apiKey"] == {"configured": False, "hint": None}


@pytest.mark.parametrize("saved_key", [12345, ["a", "b"], {"k": "v"}, True, None])
def test_non_string_saved_key_uses_safe_placeholder_on_wire(
    monkeypatch, tmp_path: Path, saved_key: object,
) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    monkeypatch.setenv("OPENAI_API_KEY", "env-leaked-key")
    package = tmp_path / "book.navelstar"
    seed_package(package)
    config = tmp_path / "config"
    config.mkdir()
    seen: list[str | None] = []

    class Handler(BaseHTTPRequestHandler):
        def do_GET(self) -> None:
            seen.append(self.headers.get("Authorization"))
            payload = json.dumps({"object": "list", "data": []}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(payload)))
            self.end_headers()
            self.wfile.write(payload)

        def log_message(self, *_args: object) -> None:
            pass

    server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    base_url = f"http://127.0.0.1:{server.server_address[1]}/v1"
    (config / "settings.json").write_text(json.dumps({
        "version": 1,
        "provider": {"baseUrl": base_url, "apiKey": saved_key},
        "enabledModels": [],
    }), encoding="utf-8")
    try:
        response = TestClient(create_app(package)).post(
            "/settings/provider/models", json={"profileId": "default", "baseUrl": base_url},
        )
        assert response.json() == {"models": []}
        assert seen == ["Bearer -"]
    finally:
        server.shutdown()
        server.server_close()


def test_models_after_switch_without_key_never_send_old_key(monkeypatch, tmp_path: Path) -> None:
    import openai
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"; seed_package(package)
    client = TestClient(create_app(package))
    old_key = "sk-A-PROVIDER-SECRET"
    client.put("/settings/provider", json={"profileId": "default", "baseUrl": "https://a.example/v1", "apiKey": old_key, "enabledModels": []})
    client.put("/settings/provider", json={"profileId": "default", "baseUrl": "https://b.example/v1", "apiKey": None, "enabledModels": []})
    seen: dict[str, object] = {}
    class Models:
        async def list(self): return type("R", (), {"data": []})()
    def factory(**kwargs): seen.update(kwargs); return type("C", (), {"models": Models()})()
    monkeypatch.setattr(openai, "AsyncOpenAI", factory)
    response = client.post("/settings/provider/models", json={"profileId": "default", "baseUrl": "https://b.example/v1"})
    assert response.json() == {"models": []}
    assert seen["api_key"] == "-"
    assert seen["api_key"] != old_key
    assert all(old_key not in repr(v) for v in seen.values())


def test_models_on_new_base_url_do_not_use_old_key(monkeypatch, tmp_path: Path) -> None:
    import openai
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"; seed_package(package)
    client = TestClient(create_app(package))
    client.put("/settings/provider", json={"profileId": "default", "baseUrl": "https://a.example/v1", "apiKey": "sk-A-PROVIDER-SECRET", "enabledModels": []})
    seen: dict[str, Any] = {"count": 0, "key": None}
    class Models:
        async def list(self): seen["count"] += 1; return type("R", (), {"data": []})()
    def factory(**kwargs): seen["key"] = kwargs["api_key"]; return type("C", (), {"models": Models()})()
    monkeypatch.setattr(openai, "AsyncOpenAI", factory)
    response = client.post("/settings/provider/models", json={"profileId": "default", "baseUrl": "https://b.example/v1"})
    assert response.json() == {"models": [], "error": "model_list_failed", "reason": "这个地址还没有密钥，请先填写"}
    assert seen["count"] == 0 and seen["key"] is None


def test_trailing_slash_base_url_keeps_key(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"; seed_package(package)
    client = TestClient(create_app(package))
    client.put("/settings/provider", json={"profileId": "default", "baseUrl": "https://x.example/v1", "apiKey": "sk-X-SECRET", "enabledModels": []})
    client.put("/settings/provider", json={"profileId": "default", "baseUrl": "https://x.example/v1/", "apiKey": None, "enabledModels": []})
    assert client.get("/settings/model").json()["profiles"][0]["apiKey"]["configured"] is True


def test_normalize_legacy_provider_settings_preserves_provider_data_and_is_idempotent() -> None:
    from backend.settings import normalize_user_settings

    legacy = {
        "version": 1,
        "provider": {"baseUrl": "https://api.example/v1", "apiKey": "legacy-secret"},
        "enabledModels": ["gpt-4o"],
        "availableModels": ["gpt-4o", "gpt-4.1"],
        "availableModelsBaseUrl": "https://api.example/v1",
    }
    normalized = normalize_user_settings(legacy)
    assert normalized["version"] == 3
    profile = normalized["profiles"][0]
    old_provider = legacy["provider"]
    assert isinstance(profile, dict) and isinstance(old_provider, dict)
    assert profile["baseUrl"] == old_provider["baseUrl"]
    assert profile["apiKey"] == old_provider["apiKey"]
    assert profile["enabledModels"] == legacy["enabledModels"]
    assert profile["availableModels"] == legacy["availableModels"]
    assert profile["availableModelsBaseUrl"] == legacy["availableModelsBaseUrl"]
    assert profile["keyless"] is False
    assert normalize_user_settings(normalized) == normalized


def test_normalize_does_not_write_legacy_file_or_add_fields_to_disk(tmp_path: Path) -> None:
    from backend.settings import normalize_user_settings

    legacy = {
        "version": 1,
        "provider": {"baseUrl": "https://api.example/v1", "apiKey": "legacy-secret"},
        "enabledModels": ["gpt-4o"],
        "availableModels": ["gpt-4o"],
        "availableModelsBaseUrl": "https://api.example/v1",
    }
    path = tmp_path / "settings.json"
    original = json.dumps(legacy, ensure_ascii=False, indent=2) + "\n"
    path.write_text(original, encoding="utf-8")
    normalized = normalize_user_settings(json.loads(path.read_text(encoding="utf-8")))
    assert normalized["profiles"][0]["keyless"] is False
    assert path.read_text(encoding="utf-8") == original


def test_model_view_reports_active_profile_fallback(monkeypatch, tmp_path: Path) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"; seed_package(package)
    config = tmp_path / "config"; config.mkdir()
    (config / "settings.json").write_text(json.dumps({
        "version": 2,
        "activeProfile": "missing",
        "profiles": [{"id": "first", "name": "First", "baseUrl": "http://first", "apiKey": "", "enabledModels": []}],
    }), encoding="utf-8")
    body = TestClient(create_app(package)).get("/settings/model").json()
    assert "activeProfile" not in body
    assert "activeProfileFallback" not in body


@pytest.mark.parametrize(
    "damaged",
    [
        {"version": 1, "provider": "not-an-object"},
        {"version": 2, "profiles": {"id": "not-a-list"}},
        {"version": 2, "profiles": [{"id": "real"}], "activeProfile": "missing"},
    ],
)
def test_normalize_damaged_profile_shapes_are_not_silently_empty(damaged: dict[str, object]) -> None:
    from backend.settings import normalize_user_settings

    normalized = normalize_user_settings(damaged)
    if damaged.get("provider") == "not-an-object" or isinstance(damaged.get("profiles"), dict):
        assert normalized == damaged
    else:
        assert normalized["profiles"][0]["id"] == "real"
        assert "activeProfile" not in normalized
        assert "activeProfileFallback" not in normalized


def test_normalize_v2_keyless_defaults_and_preserves_true() -> None:
    from backend.settings import normalize_user_settings

    defaulted = normalize_user_settings({"version": 2, "activeProfile": "a", "profiles": [{"id": "a"}]})
    assert defaulted["profiles"][0]["keyless"] is False
    keyless = normalize_user_settings({"version": 2, "activeProfile": "a", "profiles": [{"id": "a", "keyless": True}]})
    assert keyless["profiles"][0]["keyless"] is True


@pytest.mark.parametrize("route", ["/settings/agent", "/settings/embedding"])
def test_model_write_returns_human_error_when_model_is_not_available(
    tmp_path: Path, monkeypatch, route: str,
) -> None:
    config = tmp_path / "config"
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(config))
    config.mkdir()
    (config / "settings.json").write_text(json.dumps({
        "version": 3,
        "profiles": [{
            "id": "a", "name": "档案甲", "baseUrl": "http://a/v1",
            "apiKey": "", "enabled": True, "enabledModels": ["known-model"],
        }],
    }), encoding="utf-8")
    package = tmp_path / "book.navelstar"
    seed_package(package)

    body: dict[str, Any] = {"model": "不存在的模型"}
    if route == "/settings/agent":
        body["reasoningEffort"] = None
    response = TestClient(create_app(package), raise_server_exceptions=False).put(route, json=body)

    assert response.status_code < 500
    assert response.status_code == 422
    assert response.json() == {
        "error": "model_unavailable",
        "detail": "模型所在的档案已删除" if route == "/settings/agent" else "这本书指定的模型本机没有，去设置里选",
    }


@pytest.mark.parametrize("route", ["/settings/agent", "/settings/embedding"])
def test_model_write_returns_both_profile_names_for_ambiguous_bare_model(
    tmp_path: Path, monkeypatch, route: str,
) -> None:
    config = tmp_path / "config"
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(config))
    config.mkdir()
    (config / "settings.json").write_text(json.dumps({
        "version": 3,
        "profiles": [
            {"id": "a", "name": "档案甲", "baseUrl": "http://a/v1", "apiKey": "", "enabled": True, "enabledModels": ["shared-model"]},
            {"id": "b", "name": "档案乙", "baseUrl": "http://b/v1", "apiKey": "", "enabled": True, "enabledModels": ["shared-model"]},
        ],
    }), encoding="utf-8")
    package = tmp_path / "book.navelstar"
    seed_package(package)

    body: dict[str, Any] = {"model": "shared-model"}
    if route == "/settings/agent":
        body["reasoningEffort"] = None
    response = TestClient(create_app(package), raise_server_exceptions=False).put(route, json=body)

    assert 400 <= response.status_code < 500
    assert response.json()["error"] == "model_unavailable"
    detail = response.json()["detail"]
    assert "档案甲" in detail
    assert "档案乙" in detail
