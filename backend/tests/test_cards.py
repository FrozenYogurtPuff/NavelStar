from __future__ import annotations

import sqlite3
from pathlib import Path

from fastapi.testclient import TestClient

from backend.app import create_app
from backend.storage import DB_FILENAME, connect, load_work

CONCEPT_ID = "01JAAAAAAABBBBBBBBBBBBBBBB"
RELATION_ID = "01JRRRRRRRRRRRRRRRRRRRRRRR"


def test_card_writes_round_trip_and_overwrite_snapshots(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    assert client.post("/concepts", json={"id": CONCEPT_ID, "title": "新概念", "type": "人物", "description": "初始"}).json() == {"revision": 1}
    assert client.patch(f"/concepts/{CONCEPT_ID}", json={"title": "改名"}).json() == {"revision": 2}
    assert client.put(f"/cards/concept/{CONCEPT_ID}/text", json={"timePointId": "t3", "text": "版本一"}).json() == {"revision": 3}
    assert client.put(f"/cards/concept/{CONCEPT_ID}/text", json={"timePointId": "t3", "text": "版本二"}).json() == {"revision": 4}
    assert client.patch(f"/cards/concept/{CONCEPT_ID}/existence", json={"existsFrom": "t1", "existsUntil": "t3"}).json() == {"revision": 5}
    work = load_work(seeded)
    card = next(item for item in work["concepts"] if item["id"] == CONCEPT_ID)
    assert card == {
        "id": CONCEPT_ID, "title": "改名", "type": "人物", "description": "初始",
        "snapshots": {"t3": "版本二"}, "existsFrom": "t1", "existsUntil": "t3",
    }
    assert client.delete(f"/cards/concept/{CONCEPT_ID}/snapshots/t3").json() == {"revision": 6}
    assert next(item for item in load_work(seeded)["concepts"] if item["id"] == CONCEPT_ID)["snapshots"] == {}


def test_relation_update_delete_and_initial_text_round_trip(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    assert client.patch("/relations/rel2", json={"type": "更新关系", "directed": True}).json() == {"revision": 1}
    assert client.put("/cards/relation/rel2/text", json={"timePointId": "t3", "text": "关系时点版本"}).json() == {"revision": 2}
    assert client.put("/cards/relation/rel2/text", json={"timePointId": None, "text": "新的关系初始描述"}).json() == {"revision": 3}
    relation = next(item for item in load_work(seeded)["relations"] if item["id"] == "rel2")
    assert relation["type"] == "更新关系"
    assert relation["directed"] is True
    assert relation["description"] == "新的关系初始描述"
    assert client.delete("/relations/rel2").json()["deleted"] == ["rel2"]
    assert not any(item["id"] == "rel2" for item in load_work(seeded)["relations"])
    with connect(seeded) as conn:
        assert conn.execute("SELECT 1 FROM card_snapshot WHERE card_id=?", ("rel2",)).fetchone() is None


def test_relation_create_delete_impact_and_concept_cascade(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    assert client.get("/concepts/k1/delete-impact").json() == {"relations": 2}
    assert client.post("/relations", json={"id": RELATION_ID, "aId": "k1", "bId": "k3", "type": "关联", "directed": False, "description": "新关系"}).json() == {"revision": 1}
    assert client.get("/concepts/k1/delete-impact").json() == {"relations": 3}
    assert client.put(f"/cards/relation/{RELATION_ID}/text", json={"timePointId": "t5", "text": "关系版本"}).json() == {"revision": 2}
    deleted = client.delete("/concepts/k1")
    assert deleted.json()["deleted"] == ["k1", RELATION_ID, "rel1", "rel2"]
    assert len(load_work(seeded)["relations"]) == 0
    with connect(seeded) as conn:
        assert conn.execute("SELECT 1 FROM card_snapshot WHERE card_id=?", (RELATION_ID,)).fetchone() is None


def test_loading_relations_keeps_damaged_orphan_rows_visible(seeded: Path) -> None:
    raw = sqlite3.connect(seeded / DB_FILENAME)
    raw.execute("PRAGMA foreign_keys=OFF")
    raw.execute("DELETE FROM concept WHERE id='k1'")
    raw.commit()
    raw.close()

    relations = load_work(seeded)["relations"]
    assert {relation["id"] for relation in relations} == {"rel1", "rel2"}


def test_deleting_card_cleans_snapshots_and_prevents_orphan_impact(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    assert client.put("/cards/concept/k1/text", json={"timePointId": "t5", "text": "临时版本"}).status_code == 200
    assert client.delete("/concepts/k1").status_code == 200
    assert client.get("/time-nodes/t5/delete-impact").json()["cards"] == 0
    assert client.post("/concepts", json={"id": CONCEPT_ID, "title": "重建概念", "type": "人物"}).status_code == 200
    assert client.put(f"/cards/concept/{CONCEPT_ID}/text", json={"timePointId": "t3", "text": "不应诈尸"}).status_code == 200
    assert client.delete(f"/concepts/{CONCEPT_ID}").status_code == 200
    assert client.post("/concepts", json={"id": CONCEPT_ID, "title": "再次重建", "type": "人物"}).status_code == 200
    rebuilt = next(item for item in load_work(seeded)["concepts"] if item["id"] == CONCEPT_ID)
    assert rebuilt["snapshots"] == {}
