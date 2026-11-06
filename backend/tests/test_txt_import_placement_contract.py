"""`contracts/txt-import-placement.json` 和后端代码对得上（单子 order-be-txt 二）：拿真路由、真 OpenAPI、真回包比合同，前端那一半照合同认。

成对：只动合同（改一个格子名）红在这里；只动代码（改回包的键）这里和 test_txt_import_placement.py（键名写死）一起红。
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

from fastapi.routing import APIRoute
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.storage import create_package

CONTRACT: dict[str, Any] = json.loads(
    (Path(__file__).resolve().parents[2] / "contracts" / "txt-import-placement.json").read_text(encoding="utf-8")
)


def _client(tmp_path: Path) -> TestClient:
    package = tmp_path / "书.navelstar"
    create_package(package, {
        "title": "书", "volumes": [], "chapters": [{"id": "c1", "volumeId": None, "position": 0, "title": "散章", "text": "正文。"}],
        "timeNodes": [], "lines": [], "nodes": [], "concepts": [], "relations": [], "materials": [],
    })
    return TestClient(create_app(package))


def _properties(app: Any, method: str, path: str) -> set[str]:
    schema = app.openapi()
    ref = schema["paths"][path][method]["responses"]["200"]["content"]["application/json"]["schema"]["$ref"]
    return set(schema["components"]["schemas"][ref.rsplit("/", 1)[-1]]["properties"])


def test_the_preview_and_import_routes_answer_with_the_fields_in_the_contract(tmp_path: Path) -> None:
    client = _client(tmp_path)
    app = create_app(tmp_path / "书.navelstar")
    routes = {(method.lower(), route.path): route for route in app.routes if isinstance(route, APIRoute) for method in route.methods or set()}
    for spec in (CONTRACT["preview"], CONTRACT["import"]):
        assert (spec["method"], spec["path"]) in routes
        assert _properties(app, spec["method"], spec["path"]) == set(spec["response"])
    preview_route = routes[(CONTRACT["preview"]["method"], CONTRACT["preview"]["path"])]
    assert {param.name for param in preview_route.dependant.query_params} == set(CONTRACT["preview"]["query"])
    text = "第一卷 新卷\n第二章 新二\n正文。\n第三章 新三\n正文。"
    preview = client.post(CONTRACT["preview"]["path"], json={"text": text, "overrides": {}}).json()
    assert set(preview) == set(CONTRACT["preview"]["response"])
    skipped = preview["skippedVolumes"]
    assert skipped and all(set(one) == set(CONTRACT["preview"]["skippedVolume"]) for one in skipped)
    imported = client.post(CONTRACT["import"]["path"], json={"text": text, "overrides": {}}).json()
    assert set(imported) == set(CONTRACT["import"]["response"]) and imported["volumes"] == 0


def test_the_sentences_name_the_numbers_the_preview_gives() -> None:
    sentence = CONTRACT["sentence"]
    for key in ("allLoose", "mixed"):
        assert "{volumes}" in sentence[key] and "{chapters}" in sentence[key]
