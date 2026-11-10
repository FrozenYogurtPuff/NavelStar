from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest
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
    assert client.patch(f"/concepts/{CONCEPT_ID}", json={"title": "改名", "aliases": ["  沈砚  ", "沈砚"]}).json() == {"revision": 2}
    assert client.put(f"/cards/concept/{CONCEPT_ID}/text", json={"timePointId": "t3", "text": "版本一"}).json() == {"revision": 3}
    assert client.put(f"/cards/concept/{CONCEPT_ID}/text", json={"timePointId": "t3", "text": "版本二"}).json() == {"revision": 4}
    assert client.patch(f"/cards/concept/{CONCEPT_ID}/existence", json={"existsFrom": "t1", "existsUntil": "t3"}).json() == {"revision": 5}
    work = load_work(seeded)
    card = next(item for item in work["concepts"] if item["id"] == CONCEPT_ID)
    assert card == {
        "id": CONCEPT_ID, "title": "改名", "type": "人物", "description": "初始",
        "aliases": ["沈砚"], "snapshots": {"t3": "版本二"}, "existsFrom": "t1", "existsUntil": "t3", "fieldValues": {},
    }
    assert client.delete(f"/cards/concept/{CONCEPT_ID}/snapshots/t3").json() == {"revision": 6}
    assert next(item for item in load_work(seeded)["concepts"] if item["id"] == CONCEPT_ID)["snapshots"] == {}


def test_concept_patch_rejects_address_forms_and_empty_aliases(seeded: Path) -> None:
    """~~称谓~~（作者 10-06 删掉了这一格）：概念卡的写入不再认 `addressForms`，带了 422、一笔不写。"""
    client = TestClient(create_app(seeded))
    before = client.get("/work").json()
    response = client.patch("/concepts/k1", json={"addressForms": [{"speakerCardId": None, "addresseeCardId": None, "form": "称呼", "note": ""}]})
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


# ---------------------------------------------------------------------------
# 卡描述写到的时间点书里没有了（EXP-BATCH8 单 26 · R6，作者 11-10）：作者停在一张卡的某个时间点上打字，AI 在后端把这个时间点删了。
# ~~那一笔回 422 `constraint_violated`~~——前端只认 404 才把这一笔扔掉、把字摆出来，422 走通用失败：横条收不掉、重试又 422、关页一直问。
# 现在回 404，error 名跟卡不在的 `not_found` 分开（前端要说「这个时间点不在书里了」，别说成卡不在了）。都走真路由。
# ---------------------------------------------------------------------------

CARD_TEXT_MISSING_TIME_POINT = "time_point_not_found"


def _snapshot_rows(package: Path) -> list[tuple[str, str, str, str]]:
    with connect(package) as conn:
        rows = conn.execute("SELECT card_id, card_kind, time_point_id, text FROM card_snapshot ORDER BY card_id, card_kind, time_point_id")
        return [tuple(row) for row in rows.fetchall()]


@pytest.mark.parametrize(("kind", "card_id"), [("concept", "k1"), ("relation", "rel2")])
def test_card_text_to_a_deleted_time_point_is_a_404_that_names_the_time_point(seeded: Path, kind: str, card_id: str) -> None:
    """设定卡、关系卡各一条：时间点先删掉（同 exp 探针，`DELETE /time-nodes/{id}?tombstone=1`），再写那一刻的描述 → 404 + 新 error 名，一笔不写。"""
    client = TestClient(create_app(seeded))
    assert client.delete("/time-nodes/t3", params={"tombstone": 1}).status_code == 200
    assert "t3" not in {node["id"] for node in client.get("/work").json()["timeNodes"]}
    before = (client.get("/work").json()["revision"], _snapshot_rows(seeded))

    response = client.put(f"/cards/{kind}/{card_id}/text", json={"timePointId": "t3", "text": "停在删掉的那一刻打的字"})

    assert response.status_code == 404, response.text
    assert response.json()["error"] == CARD_TEXT_MISSING_TIME_POINT
    assert (client.get("/work").json()["revision"], _snapshot_rows(seeded)) == before


def test_card_text_to_a_folder_is_still_a_constraint_violation(seeded: Path) -> None:
    """时间点 id 在、但它是文件夹：照旧 422 `constraint_violated`（作者打字碰不上这种，是填错了，不是被删了）。"""
    client = TestClient(create_app(seeded))
    folder = next(node for node in client.get("/work").json()["timeNodes"] if node["id"] == "sf3")
    assert folder["kind"] == "folder"
    before = (client.get("/work").json()["revision"], _snapshot_rows(seeded))

    response = client.put("/cards/concept/k1/text", json={"timePointId": "sf3", "text": "写进文件夹"})

    assert response.status_code == 422, response.text
    assert response.json()["error"] == "constraint_violated"
    assert (client.get("/work").json()["revision"], _snapshot_rows(seeded)) == before


@pytest.mark.parametrize("time_point_id", ["t3", None])
def test_card_text_for_a_missing_card_says_the_card_is_gone_first(seeded: Path, time_point_id: str | None) -> None:
    """卡不在 → 照旧 404 `not_found`：时间点也删掉了（两样都不在）还是说卡不在——先查卡、后查时间点；不带时间点也一样。"""
    client = TestClient(create_app(seeded))
    assert client.delete("/time-nodes/t3", params={"tombstone": 1}).status_code == 200
    before = (client.get("/work").json()["revision"], _snapshot_rows(seeded))

    response = client.put(f"/cards/concept/{CONCEPT_ID}/text", json={"timePointId": time_point_id, "text": "没有这张卡"})

    assert response.status_code == 404, response.text
    assert response.json()["error"] == "not_found"
    assert (client.get("/work").json()["revision"], _snapshot_rows(seeded)) == before


@pytest.mark.parametrize(("kind", "card_id"), [("concept", "k1"), ("relation", "rel2")])
def test_card_text_to_a_live_time_point_still_lands(seeded: Path, kind: str, card_id: str) -> None:
    """时间点在 → 照常写进那一刻、revision 加一（别的时间点删过也一样）。"""
    client = TestClient(create_app(seeded))
    assert client.delete("/time-nodes/t3", params={"tombstone": 1}).status_code == 200
    revision = client.get("/work").json()["revision"]

    response = client.put(f"/cards/{kind}/{card_id}/text", json={"timePointId": "t4", "text": "那一刻的描述"})

    assert response.status_code == 200, response.text
    assert response.json() == {"revision": revision + 1}
    assert (card_id, kind, "t4", "那一刻的描述") in _snapshot_rows(seeded)


def test_card_text_route_documents_both_404s(seeded: Path) -> None:
    """OpenAPI 里这条路由的 404 写明两种 error：卡不在、时间点不在（`schema.ts` 从这里生成，前端照它分开两种）。"""
    spec = TestClient(create_app(seeded)).get("/openapi.json").json()
    responses = spec["paths"]["/cards/{kind}/{card_id}/text"]["put"]["responses"]
    ref = responses["404"]["content"]["application/json"]["schema"]["$ref"]
    schema = spec["components"]["schemas"][ref.rsplit("/", 1)[-1]]
    assert set(schema["properties"]["error"]["enum"]) == {"not_found", CARD_TEXT_MISSING_TIME_POINT}
    assert set(schema["required"]) == {"error", "detail"}


@pytest.mark.parametrize(("method", "path", "body"), [
    ("PUT", "/cards/concept/k1/field-values", {"timePointId": "t3", "values": {"x": "y"}}),
    ("PATCH", "/cards/concept/k1/existence", {"existsFrom": "t3"}),
    ("PATCH", "/cards/concept/k1/existence", {"existsUntil": ""}),
])
def test_other_card_writes_to_a_missing_time_point_stay_422(seeded: Path, method: str, path: str, body: dict[str, object]) -> None:
    """只有卡描述那一笔改成 404：字段值、出场区间碰上不在的时间点照旧 422 `constraint_violated`（共用的 `_require_time_point` 不动；
    出场区间 `until` 传空串那一种，前端 `writes.ts` 那条注释写着靠它）。detail 也核：是时间点那一句，不是别的校验先拦下的。"""
    client = TestClient(create_app(seeded))
    assert client.delete("/time-nodes/t3", params={"tombstone": 1}).status_code == 200

    response = client.request(method, path, json=body)

    assert response.status_code == 422, response.text
    assert response.json() == {"error": "constraint_violated", "detail": "card time reference must name a time point"}
