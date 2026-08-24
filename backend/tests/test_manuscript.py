from pathlib import Path

from fastapi.testclient import TestClient

from backend.app import create_app
from backend.storage import load_work

ULID_A = "01ARZ3NDEKTSV4RRFFQ69G5FAV"
ULID_B = "01ARZ3NDEKTSV4RRFFQ69G5FAW"


def test_write_routes_persist_and_return_revision_only(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    assert client.put("/chapters/c4/text", json={"text": "abcdef"}).json() == {"revision": 1}
    created = client.post(
        "/chapters/c4/beats",
        json={"id": ULID_A, "position": 0, "title": "一", "range": {"start": 0, "end": 3}},
    )
    assert created.status_code == 200 and created.json() == {"revision": 2}
    updated = client.patch(f"/beats/{ULID_A}", json={"range": None, "tailFollowing": True})
    assert updated.json() == {"revision": 3}
    assert client.delete(f"/beats/{ULID_A}").json() == {"revision": 4, "deleted": [ULID_A]}
    assert next(c for c in load_work(seeded)["chapters"] if c["id"] == "c4")["text"] == "abcdef"


def test_duplicate_id_is_a_409_not_a_write_conflict(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    body = {"id": ULID_A, "position": 0, "title": "一"}
    assert client.post("/chapters/c4/beats", json=body).status_code == 200
    response = client.post("/chapters/c4/beats", json=body)
    assert response.status_code == 409
    assert response.json()["error"] == "id_conflict"


def test_overlapping_beat_ranges_are_rejected_by_server(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    client.put("/chapters/c4/text", json={"text": "abcdefghij"})
    base = {"position": 0, "title": "一", "range": {"start": 0, "end": 5}}
    assert client.post("/chapters/c4/beats", json={**base, "id": ULID_A}).status_code == 200
    response = client.post(
        "/chapters/c4/beats",
        json={**base, "id": ULID_B, "position": 1, "range": {"start": 4, "end": 8}},
    )
    assert response.status_code == 422
    assert response.json()["detail"] == "beat ranges must not overlap"
