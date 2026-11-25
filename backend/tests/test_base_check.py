"""保存时检查内容有没有过时（BASECHECK，合同 `contracts/base-check.json`；单子 orders/order-base-check.md，CONTROL 11-25 定）。

整格保存带 `base`（这一笔是从哪一份改来的，原值）。后端在写之前、同一个写事务里比：规整（底稿）等于库里的 → 写；不等但规整（来的值）已经等于库里的
→ 也写；都不等 → 409 `base_changed`、一个字不写。都走真路由（TestClient），样书《巡夜录》加上合同 `fixture` 里那几样。
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.base_check import E2E_LOG_ENV
from backend.storage import load_work

CONTRACT = json.loads((Path(__file__).parents[2] / "contracts" / "base-check.json").read_text(encoding="utf-8"))
FIXTURE = CONTRACT["fixture"]


def _ok(response: Any) -> Any:
    assert response.status_code == 200, (response.request.method, response.request.url, response.text)
    return response.json()


@pytest.fixture
def book(seeded: Path) -> tuple[Path, TestClient]:
    """样书 + 合同 `fixture` 里说的那几样（字段、对应正文、守则、笔记、文件夹）。"""
    client = TestClient(create_app(seeded))
    people = next(one for one in _ok(client.get("/card-categories"))["cardCategories"] if one["name"] == "人物")
    options = [{"id": option_id, "label": label} for option_id, label in zip(FIXTURE["cardOptions"], ["沉稳", "多疑", "急躁"], strict=True)]
    _ok(client.patch(f"/card-categories/{people['id']}", json={"fields": [
        {"id": FIXTURE["cardMultiField"], "name": "性格", "type": "multi", "options": options},
        {"id": FIXTURE["cardTextField"], "name": "备注", "type": "text", "options": []},
    ]}))
    line_options = [{"id": option_id, "label": label} for option_id, label in zip(FIXTURE["lineOptions"], ["伏笔", "回收"], strict=True)]
    _ok(client.patch("/story-lines/l1", json={"fields": [
        {"id": FIXTURE["lineMultiField"], "name": "作用", "type": "multi", "options": line_options},
        {"id": FIXTURE["lineTextField"], "name": "备注", "type": "text", "options": []},
    ]}))
    _ok(client.post("/plan-nodes/n7/text-refs", json={"id": FIXTURE["textRef"], "position": 0, "from": {"chapterId": "c1"}, "to": {"chapterId": "c1"}}))
    _ok(client.post("/writing-rules", json={"id": FIXTURE["rule"], "text": "少用比喻"}))
    _ok(client.post("/notes", json={"id": FIXTURE["note"], "body": "旧笔记"}))
    _ok(client.post("/note-folders", json={"id": FIXTURE["folder"], "title": "旧文件夹"}))
    return seeded, client


def _path(client: TestClient, template: str) -> str:
    """合同里路径的占位：`{category:人物}` 换成那个分类的 id（分类 id 是建书时铸的）。"""
    if "{category:" not in template:
        return template
    head, rest = template.split("{category:", 1)
    name, tail = rest.split("}", 1)
    found = next(one for one in _ok(client.get("/card-categories"))["cardCategories"] if one["name"] == name)
    return f"{head}{found['id']}{tail}"


def _read(work: Any, path: list[Any]) -> Any:
    """照合同 `read` 走到那一格：字符串是键；`{键: 值}` 是在一张表里找那一行。"""
    here = work
    for step in path:
        if isinstance(step, dict):
            (key, value), = step.items()
            here = next(one for one in here if one[key] == value)
        else:
            here = here[step]
    return here


def _send(client: TestClient, method: str, path: str, body: Any) -> Any:
    return client.request(method.upper(), _path(client, path), json=body)


@pytest.mark.parametrize("case", CONTRACT["cases"], ids=[case["id"] for case in CONTRACT["cases"]])
def test_contract_cases(book: tuple[Path, TestClient], case: dict[str, Any]) -> None:
    """判据：合同每一条——`saved` 存上、那一格是 `after`；`base_changed` 回 409、那一格还是 `after`（准备那一笔写的那一份）、整本 revision
    不动、回包 `current` 带着那一格现在的值。变异点：后端不比底稿（`base_changed` 那几条变成 200）；不先规整底稿（换顺序 / 去空白那几条变 409）；
    不认「来的值等于存着的」。"""
    package, client = book
    for method, path, body in case["prep"]:
        _ok(_send(client, method, path, body))
    before = load_work(package)
    response = _send(client, case["method"] if "method" in case else CONTRACT["endpoints"][case["endpoint"]]["method"], case["path"], case["body"])
    after = load_work(package)
    if case["expect"] == "saved":
        assert response.status_code == 200, response.text
        assert after["revision"] == before["revision"] + 1
    else:
        assert response.status_code == 409, response.text
        answered = response.json()
        assert answered["error"] == "base_changed"
        assert set(answered) == set(CONTRACT["error"]["body"])
        assert answered["fields"], answered
        assert after == before  # 一个字不写，revision 也不动
    assert _read(after, case["read"]) == case["after"]


def test_every_endpoint_has_a_refusing_case() -> None:
    """合同里每个接口都至少有一条「底稿旧 → 409」：少了就是那个接口的比对没人试过。"""
    refusing = {case["endpoint"] for case in CONTRACT["cases"] if case["expect"] == "base_changed"}
    assert refusing == set(CONTRACT["endpoints"])


def test_openapi_base_matches_the_contract(book: tuple[Path, TestClient]) -> None:
    """判据：每个接口的请求体都有可选的 `base`，里面的格恰好是合同 `endpoints[*].base`（不多不少），而且不是必填（老页面不带照收）。"""
    _, client = book
    spec = _ok(client.get("/openapi.json"))
    schemas = spec["components"]["schemas"]

    def resolve(node: dict[str, Any]) -> dict[str, Any]:
        if "$ref" in node:
            return resolve(schemas[node["$ref"].rsplit("/", 1)[1]])
        for option in node.get("anyOf", []):
            if option.get("type") != "null":
                return resolve(option)
        return node

    for name, endpoint in CONTRACT["endpoints"].items():
        operation = spec["paths"][endpoint["path"]][endpoint["method"]]
        body = resolve(operation["requestBody"]["content"]["application/json"]["schema"])
        assert "base" in body["properties"], name
        assert "base" not in body.get("required", []), name
        base = resolve(body["properties"]["base"])
        assert sorted(base["properties"]) == sorted(endpoint["base"]), name
        for left_out in endpoint.get("notInBase", []):
            assert left_out not in base["properties"], (name, left_out)


def test_base_cells_this_write_does_not_touch_are_not_compared(book: tuple[Path, TestClient]) -> None:
    """判据：`base` 里有、这一笔不写的那一格不比——不写就盖不掉谁（只改标题，正文的底稿旧了照存）。"""
    package, client = book
    _ok(client.patch("/plan-nodes/n7", json={"body": "别处改的正文"}))
    response = client.patch("/plan-nodes/n7", json={"title": "只改标题", "base": {"title": "墨点是谁点的", "body": "旧正文"}})
    assert response.status_code == 200, response.text
    node = _read(load_work(package), ["nodes", {"id": "n7"}])
    assert (node["title"], node["body"]) == ("只改标题", "别处改的正文")


def test_one_stale_cell_refuses_the_whole_write(book: tuple[Path, TestClient]) -> None:
    """判据：几格一起写、只有一格过时 → 整笔 409，对得上的那几格也不写；`fields` 只点名过时的那一格。"""
    package, client = book
    _ok(client.patch("/materials/m1", json={"body": "别处改的资料"}))
    before = load_work(package)
    response = client.patch("/materials/m1", json={
        "title": "我改的名字", "body": "我改的资料",
        "base": {"title": "唐代巡夜职掌摘录", "body": "旧资料"},
    })
    assert response.status_code == 409
    assert response.json()["fields"] == ["body"]
    assert response.json()["current"] == {"body": "别处改的资料"}
    assert load_work(package) == before


def test_field_value_conflicts_name_the_field(book: tuple[Path, TestClient]) -> None:
    """判据：字段值那一种过时，`fields` 写成 `values.字段 id`，`current` 照请求的形状（`values` + `unset`），页面拿它把那一格读回来。"""
    _, client = book
    text_field = FIXTURE["cardTextField"]
    _ok(client.put("/cards/concept/k1/field-values", json={"timePointId": "t3", "values": {text_field: "别处填的"}}))
    response = client.put("/cards/concept/k1/field-values", json={
        "timePointId": "t3", "values": {text_field: "我填的"}, "base": {"unset": [text_field]},
    })
    assert response.status_code == 409
    assert response.json()["fields"] == [f"values.{text_field}"]
    assert response.json()["current"] == {"values": {text_field: "别处填的"}, "unset": []}

    node_field = FIXTURE["lineTextField"]
    _ok(client.patch("/plan-nodes/n7", json={"fieldValues": {node_field: "别处填的"}}))
    refused = client.patch("/plan-nodes/n7", json={"fieldValues": {node_field: "我填的"}, "base": {"fieldValues": {node_field: None}}})
    assert refused.status_code == 409
    assert refused.json()["fields"] == [f"fieldValues.{node_field}"]
    assert refused.json()["current"] == {"fieldValues": {node_field: "别处填的"}}


def test_text_base_is_checked_with_ranges_too(book: tuple[Path, TestClient]) -> None:
    """判据：正文带范围那一笔（BEATUNDO 那一种）也比底稿；过时了正文、范围都不写。"""
    package, client = book
    _ok(client.put("/chapters/c3/text", json={"text": "别处改的正文"}))
    before = load_work(package)
    ranges = [{"beatId": beat_id, "range": None} for beat_id in ("b4", "b5", "b6")]
    response = client.put("/chapters/c3/text", json={"text": "我打的正文", "beatRanges": ranges, "base": {"text": "旧正文"}})
    assert response.status_code == 409
    assert load_work(package) == before


def test_unknown_base_cells_are_rejected(book: tuple[Path, TestClient]) -> None:
    """判据：`base` 里写了这个接口不收底稿的格（范围、`updatedAt`、字段表）→ 422，不是悄悄不比。"""
    _, client = book
    assert client.patch("/beats/b4", json={"title": "x", "base": {"range": None}}).status_code == 422
    assert client.patch(f"/notes/{FIXTURE['note']}", json={"body": "x", "base": {"body": "旧笔记", "updatedAt": "2026-01-01T00:00:00Z"}}).status_code == 422
    assert client.patch("/story-lines/l1", json={"title": "x", "base": {"fields": []}}).status_code == 422


def test_e2e_log_records_each_refusal(book: tuple[Path, TestClient], tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """判据：设了 `NAVELSTAR_E2E_BASE_CHANGED_LOG`，每回一次 `base_changed` 记一行（方法、路径、过时的格）；存上的不记。e2e 防误报守卫读它。"""
    _, client = book
    log = tmp_path / "base-changed.log"
    monkeypatch.setenv(E2E_LOG_ENV, str(log))
    _ok(client.put("/chapters/c2/outline", json={"text": "别处改的", "base": {"text": ""}}))
    assert not log.exists()
    assert client.put("/chapters/c2/outline", json={"text": "我打的", "base": {"text": ""}}).status_code == 409
    lines = [json.loads(line) for line in log.read_text(encoding="utf-8").splitlines()]
    assert lines == [{"method": "PUT", "path": "/chapters/c2/outline", "fields": ["text"]}]


def test_gone_time_point_wins_over_a_stale_base(book: tuple[Path, TestClient]) -> None:
    """判据：那一刻的描述那一笔在路上、那个时间点连同那一版被删了 → 照旧 404 `time_point_not_found`（页面认得出「时间点不在了」、把字摆出来），
    不是 409 `base_changed`（删的时候那一版跟着没了，先比底稿就会说成「被别处改过」，按「保留我的修改」又是 404）。字段值那一刻同理照旧 422。
    gate-1 的 e2e card-time-gone 撞出来的。"""
    package, client = book
    _ok(client.put("/cards/concept/k1/text", json={"timePointId": "t3", "text": "那一刻原来那一版"}))
    _ok(client.delete("/time-nodes/t3"))
    before = load_work(package)
    gone = client.put("/cards/concept/k1/text", json={"timePointId": "t3", "text": "补一句", "base": {"text": "那一刻原来那一版"}})
    assert (gone.status_code, gone.json()["error"]) == (404, "time_point_not_found")
    values = client.put(
        "/cards/concept/k1/field-values",
        json={"timePointId": "t3", "values": {FIXTURE["cardTextField"]: "x"}, "base": {"unset": [FIXTURE["cardTextField"]]}},
    )
    assert values.status_code == 422
    assert load_work(package) == before
