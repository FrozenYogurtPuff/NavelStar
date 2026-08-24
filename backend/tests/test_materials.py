from __future__ import annotations

import subprocess
import sys
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from backend import materials
from backend.app import create_app
from backend.storage import load_work, stress_seed

MATERIAL_ID = "01ARZ3NDEKTSV4RRFFQ69G5FAV"


def test_material_crud_and_order_are_persisted(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    created = client.post("/materials", json={"id": MATERIAL_ID, "position": 1, "title": "新卡", "useWhen": "写作时", "body": "正文"})
    assert created.json() == {"revision": 1}
    assert [item["position"] for item in load_work(seeded)["materials"]] == [0, 1, 2]
    assert client.patch(f"/materials/{MATERIAL_ID}", json={"title": "改卡", "body": "新正文"}).json() == {"revision": 2}
    assert client.put("/materials/order", json={"materialIds": [MATERIAL_ID, "m1", "m2"]}).json() == {"revision": 3}
    assert [item["id"] for item in load_work(seeded)["materials"]] == [MATERIAL_ID, "m1", "m2"]
    assert client.delete(f"/materials/{MATERIAL_ID}").json() == {"revision": 4, "deleted": [MATERIAL_ID]}
    assert [item["position"] for item in load_work(seeded)["materials"]] == [0, 1]


def test_material_position_is_clamped_and_order_requires_complete_set(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    assert client.post("/materials", json={"id": MATERIAL_ID, "position": 99, "title": "末尾"}).status_code == 200
    assert [item["position"] for item in load_work(seeded)["materials"]] == [0, 1, 2]
    before = load_work(seeded)["materials"]
    response = client.put("/materials/order", json={"materialIds": ["m1"]})
    assert response.status_code == 422
    assert load_work(seeded)["materials"] == before


def test_material_patch_null_does_not_write_null_or_bump_revision(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    response = client.patch("/materials/m1", json={"title": None, "useWhen": None, "body": None})
    assert response.status_code == 422
    assert response.json()["error"] == "constraint_violated"
    assert client.get("/work").json()["revision"] == 0
    material = next(item for item in load_work(seeded)["materials"] if item["id"] == "m1")
    assert material["title"] and material["useWhen"] is not None and material["body"] is not None


def test_material_reorder_starts_immediate_before_sibling_read(seeded: Path, monkeypatch: Any) -> None:
    traces: list[str] = []
    original_open = materials.open_package

    @contextmanager
    def traced_open(path: str) -> Iterator[Any]:
        with original_open(path) as conn:
            conn.set_trace_callback(traces.append)
            yield conn

    monkeypatch.setattr(materials, "open_package", traced_open)
    materials.reorder_materials(str(seeded), ["m2", "m1"])
    assert traces[0].upper().startswith("BEGIN IMMEDIATE")
    assert traces[1].upper().startswith("SELECT")


def test_work_title_rejects_package_name_and_seed_cli_runs(seeded: Path, tmp_path: Path) -> None:
    client = TestClient(create_app(seeded))
    response = client.patch("/work", json={"title": "新标题", "packageName": "被拒绝"})
    assert response.status_code == 422
    empty = tmp_path / "empty.navelstar"
    subprocess.run([sys.executable, "-m", "backend.seed", str(empty)], check=True)
    assert load_work(empty)["title"] == "未命名"
    sample = tmp_path / "sample.navelstar"
    subprocess.run([sys.executable, "-m", "backend.seed", "--sample", str(sample)], check=True)
    assert load_work(sample)["title"] == "巡夜录"


def test_work_title_and_stress_seed_entrypoints(seeded: Path, tmp_path: Path) -> None:
    client = TestClient(create_app(seeded))
    assert client.patch("/work", json={"title": "新标题"}).json() == {"revision": 1}
    assert client.get("/work").json()["title"] == "新标题"
    stress = stress_seed()
    assert stress["title"] == "压力测试"
    assert sum(node["kind"] == "point" for node in stress["timeNodes"]) == 240
    assert sum(node["kind"] == "folder" for node in stress["timeNodes"]) == 30
    assert any(chapter["timePointId"] for chapter in stress["chapters"])
    assert any(node["timePointId"] for node in stress["nodes"])
    stress_path = tmp_path / "stress.navelstar"
    subprocess.run([sys.executable, "-m", "backend.seed", "--stress", str(stress_path)], check=True)
    assert len(load_work(stress_path)["timeNodes"]) == 270
