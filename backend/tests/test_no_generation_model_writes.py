from pathlib import Path

from fastapi.testclient import TestClient

from backend.app import create_app
from backend.storage import load_work, seed_package


def test_manuscript_writes_history_import_and_export_succeed_without_generation_models(
    tmp_path: Path, monkeypatch
) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    package = tmp_path / "book.navelstar"
    seed_package(package)

    with TestClient(create_app(package)) as client:
        provider = client.put(
            "/settings/provider",
            json={
                "profileId": "default",
                "baseUrl": "http://localhost:9/v1",
                "apiKey": "",
                "enabledModels": [],
            },
        )
        agent = client.put(
            "/settings/agent", json={"model": None, "reasoningEffort": None}
        )
        assert provider.status_code == 200
        assert agent.status_code == 200
        assert client.get("/settings/model").json()["models"] == []

        written = client.put("/chapters/c1/text", json={"text": "无模型也能保存的正文。"})
        assert written.status_code == 200
        assert written.json()["revision"] > 0
        saved_chapter = next(
            chapter for chapter in load_work(package)["chapters"] if chapter["id"] == "c1"
        )
        assert saved_chapter["text"] == "无模型也能保存的正文。"

        history = client.post("/history", json={"label": "无模型历史版本"})
        assert history.status_code == 200
        assert history.json()["label"] == "无模型历史版本"

        imported = client.post(
            "/import/manuscript",
            json={"text": "第一章 导入章节\n无模型也能导入。", "overrides": {}},
        )
        assert imported.status_code == 200
        assert imported.json()["chapters"] == 1

        exported = client.get("/export/manuscript")
        assert exported.status_code == 200
        assert "无模型也能导入。" in exported.text
