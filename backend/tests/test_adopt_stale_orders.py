"""整组先后 / 整章范围那几笔，前端拿着一份过时的整组发过来会怎样（设计 `docs/ai-decide/design-adopt-on-backend.md` 4.2 第 7 步；单子
order-be-adopt-b1 第 6 条）。

AI 那一路在后端写书，页面上那一份整组可能落后：

- **多了一行**（`extra`）：后端刚删掉的那一行还在前端的整组里（第 1 批那七类删除会撞上的）；
- **少了一行**（`missing`）：后端刚加的那一行不在前端的整组里（第 2 批的新增会撞上的）。

逐个接口打这两种：前端那一份整组在后端改之前抄下来（换了个先后，是一次真的挪动），后端那一侧删一行 / 加一行，再把抄下来的那一份发过去。钉住
它现在是**拒收**（4xx，书一个字不动）还是**收下**（照前端那一份写了）。收下的那几种归 2½ 底稿校验那一单（CONTROL 11-01 定），这里只钉现状。
清点：`app.py` 里请求体收一整组 id 的写接口（`…/order`、`…/location`、`beat-ranges`）。挪计划节点（`POST /plan-nodes/{id}/move`）收的是
「排在谁后面」、不是整组，不在这里。
"""
from __future__ import annotations

from collections.abc import Callable
from dataclasses import dataclass
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.storage import connect, new_ulid

Request = tuple[str, str, dict[str, Any]]


def _ok(response: Any) -> Any:
    assert response.status_code == 200, response.text
    return response.json()


@dataclass(frozen=True)
class Probe:
    route: str
    snapshot: Callable[[TestClient], Request]
    """前端那一份整组（后端改之前抄下来，换了个先后）。"""
    remove: Callable[[TestClient], None]
    """后端那一侧刚删掉的那一行（在抄下来的整组里）。"""
    add: Callable[[TestClient, str], None]
    """后端那一侧刚加的那一行（id 是给的那一个 ULID，不在抄下来的整组里）。"""
    prepare: Callable[[TestClient], None] = lambda client: None


def _concept_categories(client: TestClient) -> list[str]:
    return [one["id"] for one in _ok(client.get("/card-categories"))["cardCategories"] if one["kind"] == "concept"]


SPARE = new_ulid()
"""删分类那一种：先建一个没有卡用着的，抄进整组，再删掉它。"""

PROBES: dict[str, Probe] = {
    "volume-order": Probe(
        "PUT /volumes/order",
        lambda c: ("put", "/volumes/order", {"volumeIds": ["v2", "v1"]}),
        lambda c: _ok(c.delete("/volumes/v2?merge=1")),
        lambda c, new: _ok(c.post("/volumes", json={"id": new, "position": 2, "title": "新卷"})),
    ),
    "chapter-location": Probe(
        "PUT /chapters/{id}/location",
        lambda c: ("put", "/chapters/c1/location", {"volumeId": "v1", "orderedSiblingIds": ["c2", "c1", "c3", "c4", "c5", "c6"]}),
        lambda c: _ok(c.delete("/chapters/c6")),
        lambda c, new: _ok(c.post("/chapters", json={"id": new, "volumeId": "v1", "position": 6, "title": "新章"})),
    ),
    "beat-order": Probe(
        "PUT /chapters/{id}/beats/order",
        lambda c: ("put", "/chapters/c3/beats/order", {"beatIds": ["b5", "b4", "b6"]}),
        lambda c: _ok(c.delete("/beats/b6")),
        lambda c, new: _ok(c.post("/chapters/c3/beats", json={"id": new, "position": 3, "title": "新节拍"})),
    ),
    "beat-ranges": Probe(
        "PUT /chapters/{id}/beat-ranges",
        lambda c: ("put", "/chapters/c3/beat-ranges", {"ranges": [
            {"beatId": "b4", "range": {"start": 0, "end": 30}}, {"beatId": "b5", "range": {"start": 39, "end": 103}},
            {"beatId": "b6", "range": {"start": 105, "end": 242}},
        ]}),
        lambda c: _ok(c.delete("/beats/b6")),
        lambda c, new: _ok(c.post("/chapters/c3/beats", json={"id": new, "position": 3, "title": "新节拍"})),
    ),
    "chapter-text-with-beat-ranges": Probe(
        "PUT /chapters/{id}/text (with beatRanges)",
        lambda c: ("put", "/chapters/c3/text", {
            "text": _ok(c.get("/work"))["chapters"][2]["text"] + "\n补一句。",
            "beatRanges": [
                {"beatId": "b4", "range": {"start": 0, "end": 30}}, {"beatId": "b5", "range": {"start": 39, "end": 103}},
                {"beatId": "b6", "range": {"start": 105, "end": 242}},
            ],
        }),
        lambda c: _ok(c.delete("/beats/b6")),
        lambda c, new: _ok(c.post("/chapters/c3/beats", json={"id": new, "position": 3, "title": "新节拍"})),
    ),
    "time-location": Probe(
        "PUT /time-nodes/{id}/location",
        lambda c: ("put", "/time-nodes/t3/location", {"parentId": "sf3", "orderedSiblingIds": ["t4", "t3", "t5"]}),
        lambda c: _ok(c.delete("/time-nodes/t5")),
        lambda c, new: _ok(c.post("/time-nodes", json={"id": new, "parentId": "sf3", "position": 3, "kind": "point", "title": "新时刻"})),
    ),
    "line-order": Probe(
        "PUT /story-lines/order",
        lambda c: ("put", "/story-lines/order", {"lineIds": ["l2", "l1"]}),
        lambda c: _ok(c.delete("/story-lines/l2")),
        lambda c, new: _ok(c.post("/story-lines", json={"id": new, "position": 2, "title": "新线", "color": "#64748b"})),
    ),
    "plan-node-order": Probe(
        "PUT /story-lines/{id}/node-order",
        lambda c: ("put", "/story-lines/l1/node-order", {"parentId": None, "nodeIds": ["n3", "n1", "n6"]}),
        lambda c: _ok(c.delete("/plan-nodes/n6")),
        lambda c, new: _ok(c.post("/plan-nodes", json={"id": new, "lineId": "l1", "parentId": None, "position": 3, "title": "新节点"})),
    ),
    "text-ref-order": Probe(
        "PUT /plan-nodes/{id}/text-refs/order",
        lambda c: ("put", "/plan-nodes/n8/text-refs/order", {"textRefIds": ["ref-n8-2", "ref-n8-1", "ref-n8-3", "ref-n8-4", "ref-n8-5"]}),
        lambda c: _ok(c.delete("/text-refs/ref-n8-5")),
        lambda c, new: _ok(c.post("/plan-nodes/n8/text-refs", json={
            "id": new, "position": 5, "from": {"chapterId": "c1", "beatId": None}, "to": {"chapterId": "c1", "beatId": None},
        })),
    ),
    "material-order": Probe(
        "PUT /materials/order",
        lambda c: ("put", "/materials/order", {"materialIds": ["m2", "m1"]}),
        lambda c: _ok(c.delete("/materials/m2")),
        lambda c, new: _ok(c.post("/materials", json={"id": new, "position": 2, "title": "新资料"})),
    ),
    "category-order": Probe(
        "PUT /card-categories/order",
        lambda c: ("put", "/card-categories/order", {"kind": "concept", "ids": list(reversed(_concept_categories(c)))}),
        lambda c: _ok(c.delete(f"/card-categories/{SPARE}")),
        lambda c, new: _ok(c.post("/card-categories", json={"kind": "concept", "name": "新分类", "id": new})),
        prepare=lambda c: _ok(c.post("/card-categories", json={"kind": "concept", "name": "空着的分类", "id": SPARE})),
    ),
}

# 逐个打出来的现状（11-02，main b0f3444 起的 be-adopt-b1）：十个接口两种过时都拒收——后端核「恰好是这一组」（`must contain exactly`
# 那一类 422）。没有一种是悄悄盖掉的，所以第 1 批不用等 2½；第 2 批的「少了一行」同样会被拒收（页面要重读再挪，不会丢行）。
EXPECTED: dict[tuple[str, str], tuple[str, int]] = {
    **{(name, stale): ("refused", 422) for name in PROBES for stale in ("extra", "missing")},
}


def _dump(package: Path) -> list[str]:
    with connect(package) as conn:
        return list(conn.iterdump())


@pytest.mark.parametrize("stale", ["extra", "missing"])
@pytest.mark.parametrize("name", sorted(PROBES))
def test_a_stale_whole_list_write(name: str, stale: str, seeded: Path) -> None:
    client = TestClient(create_app(seeded))
    probe = PROBES[name]
    probe.prepare(client)
    method, path, body = probe.snapshot(client)
    if stale == "extra":
        probe.remove(client)
    else:
        probe.add(client, new_ulid())
    before = _dump(seeded)
    response = client.request(method.upper(), path, json=body)
    observed = ("refused" if 400 <= response.status_code < 500 else "accepted", response.status_code)
    if observed[0] == "refused":
        assert _dump(seeded) == before, "拒收的那一笔书一个字都不许动"
    assert observed == EXPECTED[(name, stale)], (name, stale, response.text)


@pytest.mark.parametrize("name", sorted(PROBES))
def test_the_same_list_is_accepted_when_it_is_not_stale(name: str, seeded: Path) -> None:
    """对照：同一份整组、后端那一侧没动过，照收（200、书照它改了）。没有这一条，上面那张表的「拒收」可能只是请求体写错了。"""
    client = TestClient(create_app(seeded))
    probe = PROBES[name]
    probe.prepare(client)
    method, path, body = probe.snapshot(client)
    before = _dump(seeded)
    response = client.request(method.upper(), path, json=body)
    assert response.status_code == 200, (name, response.text)
    assert _dump(seeded) != before, "收下了就得真写了"


def test_note_and_folder_location_writes_do_not_drop_backend_added_rows(seeded: Path) -> None:
    """ADOPTB2 第 5 条补核：`PUT /notes/{id}/location`、`PUT /note-folders/{id}/location` 按单个实体挪动，不收整组 id。
    后端刚新增了别的笔记 / 文件夹之后，前端发挪位置请求不会把后端新加的行盖掉或丢掉。"""
    client = TestClient(create_app(seeded))
    folder_a, folder_b = new_ulid(), new_ulid()
    note_a, note_b = new_ulid(), new_ulid()
    _ok(client.post("/note-folders", json={"id": folder_a, "parentId": None, "title": "旧夹"}))
    _ok(client.post("/notes", json={"id": note_a, "folderId": None, "body": "旧笔记"}))

    # 后端刚新增的另一张笔记和另一个文件夹（前端视图还不知道）
    _ok(client.post("/note-folders", json={"id": folder_b, "parentId": None, "title": "后端新夹"}))
    _ok(client.post("/notes", json={"id": note_b, "folderId": folder_a, "body": "后端新笔记"}))

    # 前端按老视图挪旧笔记、挪旧文件夹
    _ok(client.put(f"/notes/{note_a}/location", json={"folderId": folder_a}))
    _ok(client.put(f"/note-folders/{folder_a}/location", json={"parentId": None}))

    work = _ok(client.get("/work"))
    note_ids = {one["id"] for one in work["notes"]}
    folder_ids = {one["id"] for one in work["noteFolders"]}
    assert {note_a, note_b} <= note_ids
    assert {folder_a, folder_b} <= folder_ids


def test_writing_rules_have_no_whole_list_order_route_and_edits_preserve_added_rows(seeded: Path) -> None:
    """ADOPTB2 第 5 条补核：写作守则按 created_at 排，没有整组先后接口；后端刚加一条守则后，前端改 / 删别的守则不会把新加的弄丢。"""
    client = TestClient(create_app(seeded))
    rule_old, rule_new = new_ulid(), new_ulid()
    _ok(client.post("/writing-rules", json={"id": rule_old, "text": "旧守则"}))
    _ok(client.post("/writing-rules", json={"id": rule_new, "text": "后端新守则"}))

    _ok(client.patch(f"/writing-rules/{rule_old}", json={"text": "旧守则改过"}))
    rule_ids = {one["id"] for one in _ok(client.get("/work"))["writingRules"]}
    assert {rule_old, rule_new} <= rule_ids
