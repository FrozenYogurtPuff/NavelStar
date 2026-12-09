"""拆章 / 合章的引用、合章丢章纲和粘段、拖时间点把在场区间弄反（单子 order-be-structure-ops，EXP-BATCH3 单 10 · T4 / T6 + EXP-BATCH4 P3）：
后端这几处等于 `contracts/structure-ops.json`。

前端那一半（挪时间点之前问、弹确认、带 `confirmInverted`；AI / 替身那只手收到 409 报 needs_author；合章卡上写去掉的时间点）照同一份认。
这里每一条都拿代码真造的东西比合同那一行（OpenAPI 里的路由和模型、真路由打出来的回包、真记下的提议），不拿合同比合同。
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any, get_args

from fastapi.testclient import TestClient

from backend import adopt, agent_tools, change_set, timeline
from backend.app import create_app
from backend.change_set import get_item
from backend.response_models import CardExistenceInvertedRefusal
from backend.routes.timeline import TimeNodeLocation

ROOT = Path(__file__).resolve().parents[2]
CONTRACT: dict[str, Any] = json.loads((ROOT / "contracts" / "structure-ops.json").read_text(encoding="utf-8"))
TIME = CONTRACT["timeMove"]
MERGE = CONTRACT["chapterMerge"]


def _schema(spec: dict[str, Any], ref: dict[str, Any]) -> dict[str, Any]:
    return dict(spec["components"]["schemas"][ref["$ref"].rsplit("/", 1)[-1]])


def _operation(client: TestClient, part: dict[str, Any]) -> tuple[dict[str, Any], dict[str, Any]]:
    spec = client.app.openapi()  # type: ignore[attr-defined]
    assert part["path"] in spec["paths"], f"OpenAPI 里没有 {part['path']}"
    assert part["method"] in spec["paths"][part["path"]], f"{part['path']} 没有 {part['method']}"
    return spec, spec["paths"][part["path"]][part["method"]]


def test_the_inversion_question_takes_the_query_and_answers_the_shape_in_the_contract(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    spec, op = _operation(client, TIME["impact"])
    assert set(TIME["impact"]["query"]) <= {one["name"] for one in op["parameters"] if one["in"] == "query"}
    response = _schema(spec, op["responses"]["200"]["content"]["application/json"]["schema"])
    assert set(response["properties"]) == set(TIME["impact"]["response"])
    card = _schema(spec, response["properties"]["invertedCards"]["items"])
    assert set(card["properties"]) == set(TIME["impact"]["card"])
    answer = client.request(TIME["impact"]["method"], TIME["impact"]["path"].format(node_id="t1"),
                            params={"parentId": "sf3", "orderedSiblingIds": ["t3", "t4", "t5", "t1"]})
    assert answer.status_code == 200, answer.text
    assert set(answer.json()) == set(TIME["impact"]["response"])


def test_the_move_takes_the_confirm_field_and_refuses_with_the_shape_in_the_contract(seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    spec, op = _operation(client, TIME["move"])
    field = TimeNodeLocation.model_fields[TIME["move"]["confirmField"]]
    assert not field.is_required(), "确认那一格得是可省的（老前端、AI 那只手不带）"
    body = _schema(spec, op["requestBody"]["content"]["application/json"]["schema"])
    assert TIME["move"]["confirmField"] in body["properties"] and TIME["move"]["confirmField"] not in body.get("required", [])
    refusal = TIME["refusal"]
    schema = _schema(spec, op["responses"][str(refusal["status"])]["content"]["application/json"]["schema"])
    assert set(schema["properties"]) == set(refusal["fields"])
    assert get_args(CardExistenceInvertedRefusal.model_fields["error"].annotation) == (refusal["error"],)
    assert timeline.INVERTED_DETAIL == refusal["detail"]
    assert timeline.SWAP_LINE == TIME["afterConfirm"]["line"]
    exc = timeline.CardExistenceInverted([{"kind": "concept", "id": "k3", "title": "青绫纸", "fromTitle": "甲", "untilTitle": "乙"}])
    swaps = TIME["afterConfirm"]["line"].format(title="青绫纸", start="乙", end="甲")
    assert str(exc) == refusal["detail"].format(names="「青绫纸」", swaps=swaps)
    assert exc.cards == [{"kind": "concept", "id": "k3", "title": "青绫纸"}]


def test_what_happens_after_the_confirm_is_the_one_in_the_contract() -> None:
    after = TIME["afterConfirm"]
    assert timeline.INVERTED_AFTER_CONFIRM == after["value"]
    assert after["value"] in after["options"]


def test_a_move_application_takes_the_swapped_cell_in_the_contract(seeded: Path) -> None:
    """照合同 `timeMove.application` 那一格的名字、每张卡的格子造一条采纳记录，真记一次（PATCH …/status）：收下、原样存着。"""
    application = TIME["application"]
    assert change_set.OPTIONAL_APPLICATION_FIELDS[application["kind"]] == {application["field"]}
    assert change_set.SWAPPED_CARD_FIELDS == set(application["card"])
    client = TestClient(create_app(seeded))
    item = agent_tools.propose_time_point_move(str(seeded), "structure-contract", "round-move", "t5", "sf3", "t3", "r")
    card = dict(zip(application["card"], ("concept", "k3"), strict=True))
    record = {"kind": application["kind"], "timeNodeId": "t5", "before": {"parentId": "sf3", "siblings": ["t3", "t4", "t5"]},
              "after": {"parentId": "sf3", "siblings": ["t3", "t5", "t4"]}, application["field"]: [card]}
    adopted = client.patch(f"/change-items/{item['item']['id']}/status", json={"status": "adopted", "application": record})
    assert adopted.status_code == 200, adopted.text
    stored = get_item(seeded, str(item["item"]["id"]))
    assert stored is not None and stored["application"] == record


def test_a_real_merge_joins_text_and_outlines_with_the_joiners_in_the_contract(seeded: Path) -> None:
    """真合一次 c1 + c2（两章都不以换行结尾、都有章纲）：合出来的正文、章纲照合同那两格接。"""
    client = TestClient(create_app(seeded))
    for chapter_id in ("c1", "c2"):
        assert client.put(f"/chapters/{chapter_id}/outline", json={"text": f"{chapter_id} 的章纲"}).status_code == 200
    chapters = {one["id"]: one for one in client.get("/work").json()["chapters"]}
    assert client.post("/chapters/merge", json={"chapterIds": ["c1", "c2"], "keepChapterId": "c1"}).status_code == 200
    kept = next(one for one in client.get("/work").json()["chapters"] if one["id"] == "c1")
    assert kept["text"] == chapters["c1"]["text"] + MERGE["textJoiner"] + chapters["c2"]["text"]
    assert kept["outline"] == "c1 的章纲" + MERGE["outlineJoiner"] + "c2 的章纲"


def test_a_merge_proposal_carries_the_preview_cells_in_the_contract(seeded: Path) -> None:
    """真记一条合章提议（c1 钉 t1、c2 钉 t2，保留 c1）：预览那几格、会去掉的时间点那一格的样子同合同。"""
    result = agent_tools.propose_chapter_merge(str(seeded), "structure-contract", "round-1", ["c1", "c2"], "c1", "r")
    item = get_item(seeded, str(result["item"]["id"]))
    assert item is not None
    preview = item["payload"]["preview"]
    assert set(preview) == set(MERGE["preview"]["keys"])
    assert preview["droppedTimePoints"], "样例书 c1、c2 钉的时间点不一样，得有一个会去掉"
    assert all(set(one) == set(MERGE["preview"]["droppedTimePoint"]) for one in preview["droppedTimePoints"])


def test_the_sentence_the_ai_hand_gets_for_a_time_move_is_the_one_in_the_contract() -> None:
    """AI / 替身替作者按 time.point.move 的「应用」被挡下、报 needs_author：回给模型的那一句等于合同 timeMove.aiHandWhy（按条目的类挑的那个函数真挑出来的）；
    别的类照旧 no-overwrite.json 的 needsAuthor.why。"""
    assert timeline.INVERTED_NEEDS_AUTHOR == TIME["aiHandWhy"]
    assert adopt.needs_author_why("time.point.move") == TIME["aiHandWhy"]
    h1 = json.loads((ROOT / "contracts" / "no-overwrite.json").read_text(encoding="utf-8"))["needsAuthor"]["why"]
    assert adopt.needs_author_why("time.point.rename") == h1 and adopt.needs_author_why(None) == h1
