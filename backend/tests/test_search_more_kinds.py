"""全书搜索补的四类（单子 SEARCHALL，EXP-BATCH46 第 3 条，作者 12-08 批）：故事线、时间轴、写作守则、笔记。

每一类一条：搜得到；回包带得出前端跳过去要的那几格——`kind`（和前端卡的类名同名，`cardDirectory.ts` 的 `hitCard` 直接当卡的类）、`id`、
`field`、`title`（守则、笔记是正文第一行）、`path`（时间轴、笔记是所在的文件夹一层层往下）。最后一条走真路由、真包：`load_work` 交给
`search_work` 的键名（`timeNodes`、`writingRules`、`notes`、`noteFolders`、`folderId`）和这里手写的那一份对得上。
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from backend.app import create_app
from backend.search import search_work
from backend.storage import create_package

STAMP = "2026-12-08T00:00:00Z"
LATER = "2026-12-08T01:00:00Z"


def _book() -> dict[str, Any]:
    """六类老的各一条带「青绫」，四类新的也各带——次序那一条要看新四类排在老六类后面。"""
    return {
        "title": "搜索四类",
        "volumes": [{"id": "v1", "title": "卷一", "outline": ""}],
        "chapters": [{"id": "c1", "volumeId": "v1", "title": "第一章", "text": "他摸到青绫纸。", "outline": ""}],
        "timeNodes": [
            {"id": "tf", "parentId": None, "position": 0, "kind": "folder", "title": "卷一时间", "description": "青绫入京那几天"},
            {"id": "tp", "parentId": "tf", "position": 0, "kind": "point", "title": "青绫抵司", "description": "信到北衙"},
            {"id": "tq", "parentId": None, "position": 1, "kind": "point", "title": "雨夜", "description": "青绫纸受潮"},
        ],
        "lines": [
            {"id": "l2", "position": 1, "title": "暗线", "color": "#000000", "description": "记青绫纸的来龙去脉"},
            {"id": "l1", "position": 0, "title": "青绫主线", "color": "#000000"},
        ],
        "nodes": [],
        "concepts": [],
        "relations": [],
        "materials": [{"id": "m1", "title": "笺纸", "useWhen": "", "body": "青绫纸多用于密笺。"}],
        "noteFolders": [
            {"id": "f1", "parentId": None, "title": "伏笔"},
            {"id": "f2", "parentId": "f1", "title": "第三章"},
        ],
        "notes": [
            {"id": "n1", "body": "\n  信没拆  \n青绫纸上有水渍", "createdAt": STAMP, "updatedAt": STAMP, "folderId": "f2"},
            {"id": "n2", "body": "青绫的颜色要前后一致", "createdAt": STAMP, "updatedAt": LATER, "folderId": None},
        ],
        "writingRules": [
            {"id": "r1", "text": "不写青绫以外的纸名\n第二行说明", "enabled": True, "createdAt": STAMP, "updatedAt": STAMP},
            {"id": "r2", "text": "对话少用感叹号", "enabled": True, "createdAt": STAMP, "updatedAt": STAMP},
        ],
    }


def _hits(work: dict[str, Any], query: str, kind: str) -> list[dict[str, Any]]:
    return [hit for hit in search_work(work, query, 200)["hits"] if hit["kind"] == kind]


def _shape(hit: dict[str, Any]) -> tuple[Any, ...]:
    return (hit["kind"], hit["id"], hit["field"], hit["title"], hit["path"], hit["timePointId"], hit["count"])


def test_story_line_name_and_description_are_searched_in_line_order() -> None:
    hits = _hits(_book(), "青绫", "line")
    # 按线的先后（`position`），不是按 `GET /work` 里排的先后；一条线里先名字、后作用描述。
    assert [_shape(hit) for hit in hits] == [
        ("line", "l1", "title", "青绫主线", "", None, 1),
        ("line", "l2", "description", "暗线", "", None, 1),
    ]
    assert hits[1]["excerpt"] == "记青绫纸的来龙去脉"


def test_time_node_title_and_description_are_searched_with_folder_path() -> None:
    hits = _hits(_book(), "青绫", "timeNode")
    assert [_shape(hit) for hit in hits] == [
        # 名字对得上的排在这一类最前（FINDWRITE 第 1 节）。文件夹里的时间点：`path` 是「文件夹 / 自己」，同计划节点「线 / 上层 / 自己」那一种写法。
        ("timeNode", "tp", "title", "青绫抵司", "卷一时间 / 青绫抵司", None, 1),
        ("timeNode", "tf", "description", "卷一时间", "", None, 1),
        ("timeNode", "tq", "description", "雨夜", "", None, 1),
    ]
    # 时间轴自己不是「某一刻的那一份」：`timePointId` 是 null（前端不写「在某一刻」）。
    assert all(hit["timePointId"] is None for hit in hits)


def test_writing_rule_text_is_searched_and_titled_by_its_first_line() -> None:
    hits = _hits(_book(), "青绫", "writingRule")
    assert [_shape(hit) for hit in hits] == [("writingRule", "r1", "text", "不写青绫以外的纸名", "", None, 1)]
    assert _hits(_book(), "感叹号", "writingRule")[0]["title"] == "对话少用感叹号"


def test_note_body_is_searched_with_first_line_title_and_folder_path() -> None:
    hits = _hits(_book(), "青绫", "note")
    assert [_shape(hit) for hit in hits] == [
        # 第一行（笔记的名字）对得上的排前面（FINDWRITE 第 1 节）。
        ("note", "n2", "body", "青绫的颜色要前后一致", "", None, 1),
        # 标题是第一行不空的那一行、去掉两头空白（同前端 `noteTitle`）；`path` 是外层文件夹 / 里层文件夹 / 自己。
        ("note", "n1", "body", "信没拆", "伏笔 / 第三章 / 信没拆", None, 1),
    ]
    assert hits[1]["excerpt"] == "\n  信没拆  \n青绫纸上有水渍"


def test_kinds_with_a_name_match_come_first_then_the_rest_each_in_the_fixed_order() -> None:
    """~~新四类排在老六类后面，次序固定~~：FINDWRITE 第 1 节起有名字对得上的那几类在前（故事线「青绫主线」、时间点「青绫抵司」、
    笔记第一行「青绫的颜色…」），再是别的（章、资料、守则）；两段里各照 `SEARCH_FIELDS` 的次序。"""
    result = search_work(_book(), "青绫", 200)
    kinds = [hit["kind"] for hit in result["hits"]]
    assert kinds == [
        "line", "line", "timeNode", "timeNode", "timeNode", "note", "note",
        "chapter", "material", "writingRule",
    ]
    assert [group["kind"] for group in result["groups"]] == ["line", "timeNode", "note", "chapter", "material", "writingRule"]


def test_search_route_finds_the_four_kinds_in_a_real_package(tmp_path: Path) -> None:
    package = tmp_path / "search-kinds.navelstar"
    create_package(package, _book())
    with TestClient(create_app(package)) as client:
        response = client.get("/search", params={"q": "青绫", "limit": 200})
    assert response.status_code == 200
    hits = response.json()["hits"]
    shapes = [_shape(hit) for hit in hits if hit["kind"] in {"line", "timeNode", "writingRule", "note"}]
    assert shapes == [
        ("line", "l1", "title", "青绫主线", "", None, 1),
        ("line", "l2", "description", "暗线", "", None, 1),
        ("timeNode", "tp", "title", "青绫抵司", "卷一时间 / 青绫抵司", None, 1),
        ("timeNode", "tf", "description", "卷一时间", "", None, 1),
        ("timeNode", "tq", "description", "雨夜", "", None, 1),
        # n2 第一行对得上、排在笔记这一类前面（n2 也改得晚，`GET /work` 本来就排在前）。
        ("note", "n2", "body", "青绫的颜色要前后一致", "", None, 1),
        ("note", "n1", "body", "信没拆", "伏笔 / 第三章 / 信没拆", None, 1),
        ("writingRule", "r1", "text", "不写青绫以外的纸名", "", None, 1),
    ]
