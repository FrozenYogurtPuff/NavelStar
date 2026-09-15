from __future__ import annotations

import sqlite3
from pathlib import Path

from fastapi.testclient import TestClient

from backend.app import create_app
from backend.storage import DB_FILENAME, connect, load_work

CONCEPT_ID = "01JAAAAAAABBBBBBBBBBBBBBBB"
RELATION_ID = "01JRRRRRRRRRRRRRRRRRRRRRRR"


def test_card_existence_impact_uses_nested_point_order_and_proposed_range(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    card_id = CONCEPT_ID
    assert client.post("/concepts", json={"id": card_id, "title": "卡", "type": "人物", "description": "初始"}).status_code == 200
    for time_id in ("t1", "t2", "t3"):
        assert client.put(f"/cards/concept/{card_id}/text", json={"timePointId": time_id, "text": time_id}).status_code == 200
    response = client.get(f"/cards/concept/{card_id}/existence-impact", params={"exists_from": "t2"})
    assert response.status_code == 200
    assert response.json() == {"snapshotsOutsideRange": 1}
    assert client.get(f"/cards/concept/{card_id}/existence-impact", params={"exists_from": "missing"}).status_code == 422
    folder = client.get("/work").json()["timeNodes"][0]["id"]
    assert client.get(f"/cards/concept/{card_id}/existence-impact", params={"exists_from": folder}).status_code == 422


def test_card_existence_impact_is_read_only_and_supports_both_bounds(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    assert client.post("/concepts", json={"id": CONCEPT_ID, "title": "卡", "type": "人物", "description": "初始"}).status_code == 200
    for time_id in ("t1", "t2", "t3"):
        client.put(f"/cards/concept/{CONCEPT_ID}/text", json={"timePointId": time_id, "text": time_id})
    before = client.get("/work").content
    assert client.get(f"/cards/concept/{CONCEPT_ID}/existence-impact", params={"exists_from": "t2", "exists_until": "t2"}).json() == {"snapshotsOutsideRange": 2}
    assert client.get(f"/cards/concept/{CONCEPT_ID}/existence-impact").json() == {"snapshotsOutsideRange": 0}
    assert client.get("/work").content == before


def test_card_writes_round_trip_and_overwrite_snapshots(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    assert client.post("/concepts", json={"id": CONCEPT_ID, "title": "新概念", "type": "人物", "description": "初始"}).json() == {"revision": 1}
    assert client.patch(f"/concepts/{CONCEPT_ID}", json={"title": "改名", "aliases": ["  沈砚  ", "沈砚"], "addressForms": [{"speakerCardId": "k2", "addresseeCardId": CONCEPT_ID, "form": "沈大人", "note": "当面"}]}).json() == {"revision": 2}
    assert client.put(f"/cards/concept/{CONCEPT_ID}/text", json={"timePointId": "t3", "text": "版本一"}).json() == {"revision": 3}
    assert client.put(f"/cards/concept/{CONCEPT_ID}/text", json={"timePointId": "t3", "text": "版本二"}).json() == {"revision": 4}
    assert client.patch(f"/cards/concept/{CONCEPT_ID}/existence", json={"existsFrom": "t1", "existsUntil": "t3"}).json() == {"revision": 5}
    work = load_work(seeded)
    card = next(item for item in work["concepts"] if item["id"] == CONCEPT_ID)
    assert card == {
        "id": CONCEPT_ID, "title": "改名", "type": "人物", "description": "初始",
        "aliases": ["沈砚"], "addressForms": [{"speakerCardId": "k2", "addresseeCardId": CONCEPT_ID, "form": "沈大人", "note": "当面"}], "snapshots": {"t3": "版本二"}, "existsFrom": "t1", "existsUntil": "t3",
    }
    assert client.delete(f"/cards/concept/{CONCEPT_ID}/snapshots/t3").json() == {"revision": 6}
    assert next(item for item in load_work(seeded)["concepts"] if item["id"] == CONCEPT_ID)["snapshots"] == {}


def test_concept_patch_rejects_unknown_address_form_cards_and_empty_aliases(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    before = client.get("/work").json()
    for key in ("speakerCardId", "addresseeCardId"):
        response = client.patch(f"/concepts/{CONCEPT_ID}", json={"addressForms": [{"speakerCardId": "missing" if key == "speakerCardId" else None, "addresseeCardId": "missing" if key == "addresseeCardId" else None, "form": "称呼", "note": ""}]})
        assert response.status_code == 422
        assert client.get("/work").json() == before
    for aliases in ([""], ["   "]):
        response = client.patch(f"/concepts/{CONCEPT_ID}", json={"aliases": aliases})
        assert response.status_code == 422
        assert client.get("/work").json() == before


def test_relation_aliases_round_trip_and_address_forms_are_rejected(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    assert client.patch("/relations/rel2", json={"aliases": ["旧称", "旧称"]}).status_code == 200
    relation = next(item for item in load_work(seeded)["relations"] if item["id"] == "rel2")
    assert relation["aliases"] == ["旧称"]
    response = client.patch("/relations/rel2", json={"addressForms": []})
    assert response.status_code == 422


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
