"""存正文时把节拍范围一起写进同一个事务（BEATUNDO 查因，CONTROL 11-11 定 A；order-be-text-with-ranges，合同 `contracts/text-with-ranges.json`）。

从前前端先 `PUT /chapters/{id}/text`、回来了再 `PUT …/beat-ranges`：中间那几十毫秒后端是「新正文 + 旧范围」（e2e beat-edge:194 满负载下读到「名册
18–23」落在 17 字的正文外），第二笔失败时一直留着。现在正文那一笔可以带上 `beatRanges`，和正文同一个写事务、按**新正文**核，核不过整笔不写。

都走真路由。样书第三章 303 字，三个节拍 b4 0–37、b5 39–103、b6 105–242；第二章的节拍是 b3。
"""
from __future__ import annotations

import json
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.history import list_versions
from backend.storage import load_work

CONTRACT = json.loads((Path(__file__).parents[2] / "contracts" / "text-with-ranges.json").read_text(encoding="utf-8"))
TEXT = "/chapters/c3/text"
SHORT = "夜试那一场挪到了前面。" * 3  # 33 字：比原来那一章短得多
LONG = "名册" * 200  # 400 字：比原来那一章长


def _state(package: Path) -> dict[str, Any]:
    """这一章此刻的正文、版本、每个节拍的范围，加上整本的 revision：比「什么都没动」用。"""
    work = load_work(package)
    chapter = next(one for one in work["chapters"] if one["id"] == "c3")
    return {"text": chapter["text"], "version": chapter["version"], "revision": work["revision"],
            "ranges": [(beat["id"], beat["range"]) for beat in chapter["beats"]]}


def _ranges(*spans: tuple[Any, ...]) -> list[dict[str, Any]]:
    """`("b4", 0, 11)` 是 0–11，`("b5", None)` 是这个节拍不占范围。"""
    return [{"beatId": span[0], "range": None if len(span) == 2 else {"start": span[1], "end": span[2]}} for span in spans]


def test_text_and_ranges_are_written_together(seeded: Path) -> None:
    """判据：带范围存 → 正文和范围一起变、revision 只加一次；范围按新正文核（新正文短，范围收进去；新正文长，范围伸到旧正文外也收）；
    「当天第一次改动前」那一份快照照打。变异点：按旧正文核（短的那次照收越过新正文的、长的那次拒伸出旧正文的）。"""
    client = TestClient(create_app(seeded))
    before = _state(seeded)
    assert list_versions(seeded) == []
    shortened = client.put(TEXT, json={"text": SHORT, "beatRanges": _ranges(("b4", 0, 11), ("b5", 11, 22), ("b6", 22, 33))})
    assert shortened.status_code == 200, shortened.text
    after = _state(seeded)
    assert shortened.json() == {"revision": before["revision"] + 1} and after["revision"] == before["revision"] + 1
    assert (after["text"], after["version"]) == (SHORT, before["version"] + 1)
    assert after["ranges"] == [("b4", {"start": 0, "end": 11}), ("b5", {"start": 11, "end": 22}), ("b6", {"start": 22, "end": 33})]
    assert len(list_versions(seeded)) == 1  # 同普通存正文：当天第一次改动前打一份

    lengthened = client.put(TEXT, json={"text": LONG, "beatRanges": _ranges(("b4", 0, 100), ("b5", None), ("b6", 300, 400))})
    assert lengthened.status_code == 200, lengthened.text
    assert _state(seeded)["ranges"] == [("b4", {"start": 0, "end": 100}), ("b5", None), ("b6", {"start": 300, "end": 400})]


def test_without_ranges_only_the_text_changes(seeded: Path) -> None:
    """判据：不带范围（或给 null）→ 和从前一样：只写正文，不核、不动已有的范围（落在新正文外也不夹）。"""
    client = TestClient(create_app(seeded))
    before = _state(seeded)
    assert client.put(TEXT, json={"text": SHORT}).json() == {"revision": before["revision"] + 1}
    assert client.put(TEXT, json={"text": SHORT + "。", "beatRanges": None}).json() == {"revision": before["revision"] + 2}
    after = _state(seeded)
    assert after["text"] == SHORT + "。" and after["ranges"] == before["ranges"]


def test_ranges_outside_the_new_text_reject_the_whole_save(seeded: Path) -> None:
    """判据：范围落在新正文外（旧正文里放得下）→ 422 invalid_beat_ranges，正文、版本、范围、revision 一样都不动——不许「正文写了、范围没写」。
    变异点：分两个事务写（先正文后范围，正文已经变了）；不核越界。"""
    client = TestClient(create_app(seeded))
    before = _state(seeded)
    response = client.put(TEXT, json={"text": SHORT, "beatRanges": _ranges(("b4", 0, 11), ("b5", 11, 22), ("b6", 22, 40))})
    assert response.status_code == 422
    assert response.json()["error"] == "invalid_beat_ranges"
    assert _state(seeded) == before
    # 「当天第一次改动前」那一份照普通存正文那样：`history_write_guard` 在进这条路由之前就打（存的是改动前的书），写没写成都一样，不在这里比。


@pytest.mark.parametrize("ranges", [
    pytest.param(_ranges(("b4", 0, 15), ("b5", 10, 22), ("b6", 22, 33)), id="overlap"),
    pytest.param(_ranges(("b4", 0, 11), ("b5", 11, 22), ("b3", 22, 33)), id="other-chapter-beat"),
    pytest.param(_ranges(("b4", 0, 11), ("b5", 11, 22)), id="missing-a-beat"),
    pytest.param(_ranges(("b4", 0, 11), ("b4", 11, 22), ("b6", 22, 33)), id="duplicate"),
    pytest.param(_ranges(("b4", 5, 5), ("b5", 11, 22), ("b6", 22, 33)), id="empty-range"),
])
def test_overlapping_or_foreign_ranges_reject_the_whole_save(seeded: Path, ranges: list[dict[str, Any]]) -> None:
    """判据：重叠、别章的节拍、少一个、重复、空范围 → 422 invalid_beat_ranges，什么都不动。"""
    client = TestClient(create_app(seeded))
    before = _state(seeded)
    response = client.put(TEXT, json={"text": SHORT, "beatRanges": ranges})
    assert (response.status_code, response.json()["error"]) == (422, "invalid_beat_ranges")
    assert _state(seeded) == before


def test_the_drag_route_keeps_its_own_error_name(seeded: Path) -> None:
    """现成的 `PUT …/beat-ranges`（拖节拍边界那一路）不动：核法同一个函数，核不过照旧是 422 invalid_package。"""
    response = TestClient(create_app(seeded)).put("/chapters/c3/beat-ranges", json={"ranges": _ranges(("b4", 0, 50), ("b5", 40, 103), ("b6", 105, 242))})
    assert (response.status_code, response.json()["error"]) == (422, "invalid_package")


def test_the_route_matches_the_contract(seeded: Path) -> None:
    spec = TestClient(create_app(seeded)).get("/openapi.json").json()
    save = CONTRACT["saveText"]
    operation = spec["paths"][save["path"]][save["method"]]
    body = spec["components"]["schemas"][operation["requestBody"]["content"]["application/json"]["schema"]["$ref"].rsplit("/", 1)[-1]]
    assert set(body["properties"]) == set(save["body"])
    assert body["required"] == ["text"]  # beatRanges 是真可选（生成的 schema.ts 里是 `beatRanges?:`）
    response = operation["responses"]["200"]["content"]["application/json"]["schema"]["$ref"].rsplit("/", 1)[-1]
    assert set(spec["components"]["schemas"][response]["properties"]) == set(save["response"])
