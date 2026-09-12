from __future__ import annotations

import subprocess
import sys
from collections.abc import Iterator
from contextlib import contextmanager
from pathlib import Path
from typing import Any

import pytest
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


@pytest.mark.parametrize("operation", ["create", "update", "delete", "reorder"])
def test_material_writes_begin_immediate_before_first_read(
    seeded: Path, monkeypatch: Any, operation: str
) -> None:
    from backend.storage import open_package as original_open

    traces: list[str] = []

    @contextmanager
    def traced_open(path: str) -> Iterator[Any]:
        with original_open(path) as conn:
            conn.set_trace_callback(traces.append)
            yield conn

    monkeypatch.setattr(materials, "open_package", traced_open)
    if operation == "create":
        materials.create_material(
            str(seeded),
            {"id": MATERIAL_ID, "position": 1, "title": "新卡"},
        )
    elif operation == "update":
        materials.update_material(str(seeded), "m1", {"title": "改卡"})
    elif operation == "delete":
        materials.delete_material(str(seeded), "m1")
    else:
        materials.reorder_materials(str(seeded), ["m2", "m1"])
    assert traces[0].upper().startswith("BEGIN IMMEDIATE")
    assert traces[1].upper().startswith("SELECT")


def test_material_id_position_and_unknown_entity_validation(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    for invalid_id in ("short", "01arz3ndektsv4rrffq69g5fav"):
        response = client.post(
            "/materials",
            json={"id": invalid_id, "position": 0, "title": "坏 id"},
        )
        assert response.status_code == 422
        assert response.json()["detail"] == "id must be a valid ULID"

    valid_material = {
        "id": "01ARZ3NDEKTSV4RRFFQ69G5FAV",
        "position": 0,
        "title": "重复",
    }
    assert client.post("/materials", json=valid_material).status_code == 200
    duplicate = client.post("/materials", json=valid_material)
    assert duplicate.status_code == 409
    assert duplicate.json()["error"] == "duplicate_id"

    negative = client.post(
        "/materials",
        json={"id": MATERIAL_ID, "position": -1, "title": "负位置"},
    )
    assert negative.status_code == 422

    assert client.patch("/materials/missing", json={"title": "不存在"}).status_code == 404
    assert client.delete("/materials/missing").status_code == 404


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
    children: dict[str | None, list[dict[str, Any]]] = {}
    for node in stress["timeNodes"]:
        children.setdefault(node["parentId"], []).append(node)
    roots = children[None]
    folders = [node for node in stress["timeNodes"] if node["kind"] == "folder"]
    assert len(roots) == 6
    assert len(roots) < 240
    assert all(children.get(folder["id"]) for folder in folders)
    assert any(node["parentId"] is not None and children.get(node["parentId"]) for node in stress["timeNodes"])
    referenced = {
        chapter["timePointId"]
        for chapter in stress["chapters"]
        if chapter["timePointId"] is not None
    }
    referenced.update(
        node["timePointId"]
        for node in stress["nodes"]
        if node["timePointId"] is not None
    )
    referenced.update(
        ref["timePointId"]
        for node in stress["nodes"]
        for ref in node["textRefs"]
        if ref["timePointId"] is not None
    )
    parent_by_id = {node["id"]: node["parentId"] for node in stress["timeNodes"]}
    volume_ids = set()
    for point_id in referenced:
        ancestor = point_id
        while parent_by_id[ancestor] is not None:
            ancestor = parent_by_id[ancestor]
        volume_ids.add(ancestor)
    assert len(referenced) >= 15
    assert len(volume_ids) == 6
    stress_path = tmp_path / "stress.navelstar"
    subprocess.run([sys.executable, "-m", "backend.seed", "--stress", str(stress_path)], check=True)
    assert len(load_work(stress_path)["timeNodes"]) == 270
