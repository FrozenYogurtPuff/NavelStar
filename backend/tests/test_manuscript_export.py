from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from backend.app import create_app
from backend.context_list import build_context_list
from backend.manuscript_export import export_manuscript_text
from backend.storage import create_package, load_work
from backend.txt_import import split_manuscript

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

第1卷 第一卷

第1章 第一卷第一章

甲正文

第2章 第一卷第二章

乙正文

第2卷 第二卷

第3章 第二卷空章

第4章 换行章

甲
乙
丙

第5章 无卷章

丙正文
"""


def _package(tmp_path: Path) -> Path:
    package = tmp_path / "book.navelstar"
    create_package(package, SEED)
    return package


def test_export_manuscript_is_exactly_clean_and_position_ordered(tmp_path: Path) -> None:
    assert export_manuscript_text(SEED) == EXPECTED


def test_export_then_split_preserves_volumes_and_chapters_including_unnamed() -> None:
    work = {
        "title": "巡夜录",
        "volumes": [
            {"id": "v1", "position": 0, "title": "旧档"},
            {"id": "v2", "position": 1, "title": ""},
        ],
        "chapters": [
            {
                "id": "c1",
                "volumeId": "v1",
                "position": 0,
                "title": "入司",
                "text": "甲的正文。",
            },
            {
                "id": "c2",
                "volumeId": "v1",
                "position": 1,
                "title": "名册",
                "text": "乙的正文。",
            },
            {
                "id": "c3",
                "volumeId": "v2",
                "position": 0,
                "title": "",
                "text": "丙的正文。",
            },
        ],
    }

    parsed = split_manuscript(export_manuscript_text(work), filename="巡夜录.txt")
    volumes = parsed["volumes"]
    chapters = parsed["chapters"]

    # split_manuscript 按设计退回第一个标题之前的书名，不把书名列入往返断言。
    assert len(volumes) == 2
    assert volumes[0]["title"] == "旧档"
    # 光杆卷号与光杆章号目前不对称：710244a 在 txt_import.py 的非章标题
    # `or line` 兜底会让
    # 无名卷回来时名为「第2卷」。已报调度员；这里仅钉住实测行为。
    assert volumes[1]["title"] == "第2卷"
    assert len(chapters) == 3
    assert [chapter["title"] for chapter in chapters[:2]] == ["入司", "名册"]
    assert chapters[2]["title"] == ""
    assert [chapter["volumeIndex"] for chapter in chapters] == [0, 0, 1]
    assert [chapter["text"] for chapter in chapters] == [
        "甲的正文。",
        "乙的正文。",
        "丙的正文。",
    ]


def test_export_then_split_records_unowned_chapter_under_last_volume() -> None:
    work = {
        "title": "散章在后",
        "volumes": [{"id": "v1", "position": 0, "title": "旧档"}],
        "chapters": [
            {
                "id": "c1",
                "volumeId": "v1",
                "position": 0,
                "title": "入司",
                "text": "甲的正文。",
            },
            {
                "id": "c2",
                "volumeId": None,
                "position": 0,
                "title": "番外一则",
                "text": "乙的正文。",
            },
        ],
    }

    parsed = split_manuscript(export_manuscript_text(work))

    assert [chapter["title"] for chapter in parsed["chapters"]] == [
        "入司",
        "番外一则",
    ]
    # TXT 没有“回到卷外”的标记，散章会落进最后一卷；已报调度员。
    assert [chapter["volumeIndex"] for chapter in parsed["chapters"]] == [0, 0]


def test_export_then_split_preserves_unowned_chapters_when_there_are_no_volumes() -> None:
    work = {
        "title": "全是散章",
        "volumes": [],
        "chapters": [
            {
                "id": "c1",
                "volumeId": None,
                "position": 0,
                "title": "入司",
                "text": "甲的正文。",
            },
            {
                "id": "c2",
                "volumeId": None,
                "position": 1,
                "title": "番外一则",
                "text": "乙的正文。",
            },
        ],
    }

    parsed = split_manuscript(export_manuscript_text(work))
    chapters = parsed["chapters"]

    assert parsed["volumes"] == []
    assert len(chapters) == 2
    assert [chapter["title"] for chapter in chapters] == ["入司", "番外一则"]
    assert [chapter["volumeIndex"] for chapter in chapters] == [None, None]
    assert [chapter["text"] for chapter in chapters] == [
        "甲的正文。",
        "乙的正文。",
    ]


def test_export_chapter_number_matches_context_label_for_loaded_package(
    tmp_path: Path,
) -> None:
    work = load_work(_package(tmp_path))
    exported_lines = export_manuscript_text(work).splitlines()
    context = build_context_list(
        work, {"at": {"chapterId": "c3", "beatId": None}}, None
    )
    entry = next(
        item
        for section in context["sections"]
        for item in section["entries"]
        if item["id"] == "text:c3"
    )
    exported_title = next(
        line for line in exported_lines if line.endswith("第二卷空章")
    )

    assert exported_title == entry["sendTitle"] == "第3章 第二卷空章"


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


def test_the_manuscript_export_stays_out_of_the_browser_cache(tmp_path: Path) -> None:
    """整本书的正文：回包 `no-store`，不进浏览器的缓存（同数据迁移导出，CONTROL 10-30）。"""
    with TestClient(create_app(_package(tmp_path))) as client:
        response = client.get("/export/manuscript")
    assert response.status_code == 200
    assert response.headers["cache-control"] == "no-store"
