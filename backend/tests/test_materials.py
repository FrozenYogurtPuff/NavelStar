from __future__ import annotations

from pathlib import Path

from fastapi.testclient import TestClient

from backend.app import create_app
from backend.storage import load_work, stress_seed

MATERIAL_ID = "01ARZ3NDEKTSV4RRFFQ69G5FAV"


def test_material_crud_and_order_are_persisted(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    created = client.post("/materials", json={"id": MATERIAL_ID, "position": 2, "title": "新卡", "useWhen": "写作时", "body": "正文"})
    assert created.json() == {"revision": 1}
    assert client.patch(f"/materials/{MATERIAL_ID}", json={"title": "改卡", "body": "新正文"}).json() == {"revision": 2}
    assert client.put("/materials/order", json={"materialIds": [MATERIAL_ID, "m1", "m2"]}).json() == {"revision": 3}
    assert [item["id"] for item in load_work(seeded)["materials"]] == [MATERIAL_ID, "m1", "m2"]
    assert client.delete(f"/materials/{MATERIAL_ID}").json() == {"revision": 4, "deleted": [MATERIAL_ID]}
    assert MATERIAL_ID not in {item["id"] for item in load_work(seeded)["materials"]}


def test_work_title_and_seed_entrypoints(seeded: Path, tmp_path: Path) -> None:
    client = TestClient(create_app(seeded))
    assert client.patch("/work", json={"title": "新标题"}).json() == {"revision": 1}
    assert client.get("/work").json()["title"] == "新标题"
    stress = stress_seed()
    assert stress["title"] == "压力测试"
    assert sum(node["kind"] == "point" for node in stress["timeNodes"]) == 240
    assert sum(node["kind"] == "folder" for node in stress["timeNodes"]) == 30
    assert len({node["parentId"] for node in stress["timeNodes"] if node["kind"] == "point"}) < 240
