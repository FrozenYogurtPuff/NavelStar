from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from backend.app import create_app
from backend.manuscript_export import export_manuscript_text
from backend.storage import create_package, load_work

SEED: dict[str, Any] = {
    "title": "干净之书",
    "volumes": [
        {"id": "v2", "position": 1, "title": "第二卷", "outline": "不要导出卷纲"},
        {"id": "v1", "position": 0, "title": "第一卷", "outline": "内部安排"},
    ],
    "chapters": [
        {"id": "c2", "volumeId": "v1", "position": 1, "title": "第一卷第二章", "text": "乙正文", "outline": "章纲乙"},
        {"id": "c1", "volumeId": "v1", "position": 0, "title": "第一卷第一章", "text": "甲正文", "outline": "章纲甲"},
        {"id": "c4", "volumeId": None, "position": 0, "title": "无卷章", "text": "丙正文", "outline": "不导出"},
        {"id": "c3", "volumeId": "v2", "position": 0, "title": "第二卷空章", "text": "", "outline": "空章纲"},
        {"id": "c5", "volumeId": "v2", "position": 1, "title": "换行章", "text": "甲\r\n乙\r丙", "outline": "换行纲"},
    ],
    "timeNodes": [],
    "lines": [],
    "nodes": [],
    "concepts": [],
    "relations": [],
    "materials": [],
}

EXPECTED = """干净之书

第一卷

第一卷第一章

甲正文

第一卷第二章

乙正文

第二卷

第二卷空章

换行章

甲
乙
丙

无卷章

丙正文
"""


def _package(tmp_path: Path) -> Path:
    package = tmp_path / "book.navelstar"
    create_package(package, SEED)
    return package


def test_export_manuscript_is_exactly_clean_and_position_ordered(tmp_path: Path) -> None:
    assert export_manuscript_text(SEED) == EXPECTED


def test_export_manuscript_has_no_real_internal_ids(tmp_path: Path) -> None:
    package = _package(tmp_path)
    output = export_manuscript_text(load_work(package))
    ids = {item["id"] for item in SEED["volumes"]} | {
        item["id"] for item in SEED["chapters"]
    }
    assert all(identifier not in output for identifier in ids)


def test_export_manuscript_route_is_plain_text_with_book_filename(tmp_path: Path) -> None:
    package = _package(tmp_path)
    with TestClient(create_app(package)) as client:
        response = client.get("/export/manuscript")
    assert response.status_code == 200
    assert response.text == EXPECTED
    assert response.headers["content-type"].startswith("text/plain")
    assert response.headers["content-disposition"] == (
        'attachment; filename="manuscript.txt"; filename*=UTF-8\'\'%E5%B9%B2%E5%87%80%E4%B9%8B%E4%B9%A6.txt'
    )
