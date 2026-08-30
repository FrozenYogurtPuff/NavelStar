from __future__ import annotations

import json
from pathlib import Path

from fastapi.testclient import TestClient

from backend.app import create_app
from backend.settings import configured_model, user_settings_path
from backend.storage import seed_package


def test_settings_use_override_home_and_mask_key(tmp_path: Path, monkeypatch) -> None:
    config = tmp_path / "config"
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(config))
    package = tmp_path / "book.navelstar"
    seed_package(package)
    client = TestClient(create_app(package))
    response = client.put("/settings/provider", json={
        "baseUrl": "http://localhost:9999/v1", "apiKey": "secret-key-1234", "enabledModels": ["demo"]
    })
    assert response.status_code == 200
    assert "secret-key-1234" not in response.text
    assert user_settings_path() == config / "settings.json"
    assert (config / "settings.json").stat().st_mode & 0o777 == 0o600
    response = client.put("/settings/agent", json={"model": "demo", "reasoningEffort": "medium"})
    assert response.status_code == 200
    body = client.get("/settings/model").json()
    assert body["apiKey"] == {"configured": True, "hint": "…1234"}
    assert body["model"] == "demo"
    assert "secret-key-1234" not in json.dumps(body, ensure_ascii=False)


def test_api_key_never_enters_package_tree(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"
    seed_package(package)
    secret = "secret-key-1234"
    client = TestClient(create_app(package))
    client.put("/settings/provider", json={"baseUrl": "http://localhost/v1", "apiKey": secret, "enabledModels": []})
    client.put("/settings/agent", json={"model": None, "reasoningEffort": None})
    assert all(secret not in path.read_text(encoding="utf-8", errors="ignore") for path in package.rglob("*") if path.is_file())


def test_missing_and_malformed_settings_are_disabled(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"
    seed_package(package)
    assert configured_model(package) is None
    (tmp_path / "config").mkdir()
    (tmp_path / "config" / "settings.json").write_text("{broken", encoding="utf-8")
    (package / "settings.json").write_text("{}", encoding="utf-8")
    assert configured_model(package) is None
