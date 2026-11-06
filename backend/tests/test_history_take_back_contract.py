"""`contracts/history-take-back.json` 和后端代码对得上（单子 order-be-history）：拿真路由、真读出来的东西比合同，前端那一半照合同认。"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any, get_args

from fastapi.routing import APIRoute
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.history import create_version
from backend.history_compare import (
    FIELDS,
    LONG_FIELDS,
    HistoryField,
    HistoryKind,
    load_current_state,
)

CONTRACT: dict[str, Any] = json.loads(
    (Path(__file__).resolve().parents[2] / "contracts" / "history-take-back.json").read_text(encoding="utf-8")
)


def test_the_take_back_route_and_its_answer_are_the_ones_in_the_contract(seeded: Path) -> None:
    spec = CONTRACT["takeBack"]
    app = create_app(seeded)
    routes = {(method.lower(), route.path) for route in app.routes if isinstance(route, APIRoute) for method in route.methods or set()}
    assert (spec["method"], spec["path"]) in routes
    schema = app.openapi()
    model = schema["paths"][spec["path"]][spec["method"]]["responses"]["200"]["content"]["application/json"]["schema"]["$ref"]
    assert set(schema["components"]["schemas"][model.rsplit("/", 1)[-1]]["properties"]) == set(spec["response"])
    saved = create_version(seeded, label="那时")
    client = TestClient(app)
    path = spec["path"].replace("{version_id}", saved["id"]).replace("{chapter_id}", "c3")
    answer = client.post(path)
    assert answer.status_code == 200, answer.text
    assert sorted(answer.json()) == sorted(spec["response"])
    assert answer.json()["unplacedBeatIds"] == []
    missing = client.post(spec["path"].replace("{version_id}", "nope").replace("{chapter_id}", "c3"))
    assert missing.status_code == 404


def test_the_new_kinds_and_fields_are_the_ones_in_the_contract(seeded: Path) -> None:
    compare = CONTRACT["compare"]
    kinds = set(get_args(HistoryKind))
    fields = set(get_args(HistoryField))
    for kind, spec in compare["newKinds"].items():
        assert kind in kinds
        assert list(FIELDS[kind]) == spec["fields"]
    for field, spec in compare["newFields"].items():
        assert field in fields
        for kind in spec["kinds"]:
            assert field in FIELDS[kind], (field, kind)
        assert (field in LONG_FIELDS) is spec["long"], field
    # 分类按「哪一串:名字」认（合同 newKinds.cardCategory.id）。
    state = load_current_state(seeded)
    assert state.items["cardCategory"]
    for key, item in state.items["cardCategory"].items():
        prefix, _, name = key.partition(":")
        assert prefix in {"concept", "relation"}
        assert name == item.name
