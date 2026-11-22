"""历史记录像 Time Machine 的第一步（单 31 ① ④；order-be-history-tm，合同 `contracts/history-timeline.json`）：删什么都找得回、一条时间线、每小时存一份。

都走真路由（样例书：时间段 sf1–sf4、k1 在 t3 有一版说明、关系 rel1 / rel2、故事线 l1 / l2、卷 v1 / v2、两份资料）。
"""
from __future__ import annotations

import json
import sqlite3
import time
from collections.abc import Callable
from contextlib import closing
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend import autosave
from backend.app import create_app
from backend.history import list_versions


def u(n: int) -> str:
    return f"01ARZ3NDEKTSV4RRFFQ69H{n:04d}"


def _ok(response: Any) -> Any:
    assert response.status_code == 200, (response.status_code, response.text[:400])
    return response.json()


def _work(client: TestClient) -> dict[str, Any]:
    work = _ok(client.get("/work"))
    work.pop("revision", None)
    return work


def _timeline(client: TestClient, **params: Any) -> list[dict[str, Any]]:
    return list(_ok(client.get("/history/timeline", params=params))["entries"])


def _deletion(client: TestClient, tombstone_id: str) -> dict[str, Any]:
    return next(one for one in _timeline(client, show="deleted") if one["tombstoneId"] == tombstone_id)


def _restore(client: TestClient, tombstone_id: str) -> Any:
    return client.post(f"/tombstones/{tombstone_id}/restore")


@pytest.fixture
def client(seeded: Path) -> TestClient:
    return TestClient(create_app(seeded))


# —— 九种新的：作者删（带 ?tombstone=1）→ 时间线上一条删除 → 通用口子拿回 → 回到删之前 ——

def _category(client: TestClient) -> str:
    # 种子书里已经有「人物」（同名再建是 409 category_exists），另起一个。
    _ok(client.post("/card-categories", json={"id": u(1), "kind": "concept", "name": "密探", "fields": []}))
    _ok(client.patch("/concepts/k1", json={"type": "密探"}))
    _ok(client.patch("/concepts/k5", json={"type": "密探"}))
    return f"/card-categories/{u(1)}"


def _note(client: TestClient) -> str:
    _ok(client.post("/notes", json={"id": u(2), "body": "青绫纸的来历\n第二行"}))
    return f"/notes/{u(2)}"


def _folder(client: TestClient) -> str:
    _ok(client.post("/note-folders", json={"id": u(3), "title": "人物小传"}))
    _ok(client.post("/note-folders", json={"id": u(4), "title": "沈砚", "parentId": u(3)}))
    _ok(client.post("/notes", json={"id": u(5), "body": "沈砚小时候", "folderId": u(4)}))
    _ok(client.post("/notes", json={"id": u(6), "body": "程录事", "folderId": u(3)}))
    return f"/note-folders/{u(3)}"


def _rule(client: TestClient) -> str:
    made = _ok(client.post("/writing-rules", json={"id": u(7), "text": "对话里不用书面语"}))
    return f"/writing-rules/{made.get('id', u(7))}"


def _material(client: TestClient) -> str:
    return f"/materials/{_work(client)['materials'][0]['id']}"


CASES: list[tuple[str, str, Callable[[TestClient], str], str, str]] = [
    ("volumeDissolve", "delete", lambda _c: "/volumes/v2?merge=1", "卷二 · 未名", ""),
    ("timeFolderDissolve", "post", lambda _c: "/time-nodes/sf3/dissolve", "青绫案发", ""),
    ("cardVersionClear", "delete", lambda _c: "/cards/concept/k1/snapshots/t3", "设定卡「沈砚」（时间点：青绫抵司）", ""),
    ("cardCategoryRemove", "delete", _category, "密探", ""),
    ("storyLineRemove", "delete", lambda _c: "/story-lines/l2", "北衙旧案", "planNode"),
    ("materialRemove", "delete", _material, "", ""),
    ("noteRemove", "delete", _note, "青绫纸的来历", ""),
    ("noteFolderRemove", "delete", _folder, "人物小传", "note"),
    ("writingRuleRemove", "delete", _rule, "对话里不用书面语", ""),
]


@pytest.mark.parametrize(("kind", "method", "setup", "title", "carried"), [pytest.param(*case, id=case[0]) for case in CASES])
def test_each_new_kind_deleted_with_a_tombstone_comes_back(client: TestClient, kind: str, method: str, setup: Callable[[TestClient], str],
                                                             title: str, carried: str) -> None:
    """判据：表里补了的每一种：作者删（带 ?tombstone=1）→ 时间线上有那一条删除（谁删的、名字、连带的）→ 通用口子拿回 → 回到删之前。
    变异点：那一种删不带墓碑；通用口子不放进新的几种。"""
    path = setup(client)
    before = _work(client)
    joiner = "&" if "?" in path else "?"
    deleted = _ok(getattr(client, method)(f"{path}{joiner}tombstone=1"))
    tombstone_id = deleted["tombstoneId"]
    assert isinstance(tombstone_id, str) and _work(client) != before
    entry = _deletion(client, tombstone_id)
    assert (entry["kind"], entry["by"], entry["proposal"], entry["restorable"], entry["why"]) == (kind, "author", None, True, None)
    if title:
        assert entry["title"] == title
    if carried:
        assert any(one["kind"] == carried and one["count"] >= 1 for one in entry["carried"]), entry["carried"]
    _ok(_restore(client, tombstone_id))
    assert _work(client) == before
    again = _deletion(client, tombstone_id)
    assert (again["restorable"], again["why"], again["restoredAt"] is not None) == (False, "这条删除已撤回。", True)


def test_without_the_flag_nothing_is_recorded(client: TestClient) -> None:
    """不带 ?tombstone=1 照旧：回包里没有 tombstoneId（同原来那几种，`cards.delete_card`），时间线上没有那一条。"""
    path = _material(client)
    assert _ok(client.delete(path)).get("tombstoneId") is None
    assert _timeline(client, show="deleted") == []


# —— 原来那几种（api 已收、前端没传的）也进通用口子 ——

def test_probe_b_a_new_chapter_with_text_and_a_beat_comes_back(client: TestClient) -> None:
    """探针 B：新建一章、写字、加一个节拍、删掉 → 时间线上有它 → 拿回，字和节拍都在。"""
    _ok(client.post("/chapters", json={"id": u(10), "volumeId": "v2", "position": 2, "title": "新的一章"}))
    _ok(client.put(f"/chapters/{u(10)}/text", json={"text": "第一段。\n\n第二段。"}))
    _ok(client.post(f"/chapters/{u(10)}/beats", json={"id": u(11), "position": 0, "title": "开头", "range": {"start": 0, "end": 4}}))
    before = _work(client)
    tombstone_id = _ok(client.delete(f"/chapters/{u(10)}?tombstone=1"))["tombstoneId"]
    entry = _deletion(client, tombstone_id)
    assert (entry["kind"], entry["title"]) == ("chapterRemove", "新的一章")
    assert [(one["kind"], one["count"], one["names"]) for one in entry["carried"]][:1] == [("beat", 1, ["开头"])]
    _ok(_restore(client, tombstone_id))
    after = _work(client)
    chapter = next(one for one in after["chapters"] if one["id"] == u(10))
    assert chapter["text"] == "第一段。\n\n第二段。" and [beat["id"] for beat in chapter["beats"]] == [u(11)]
    assert after == before


def test_probe_c_a_deleted_time_point_brings_the_card_description_at_it_back(client: TestClient) -> None:
    """探针 C：删时间点 t3 → 拿回 → k1 在 t3 的说明回来了。"""
    k1 = next(one for one in _work(client)["concepts"] if one["id"] == "k1")
    said = k1["snapshots"]["t3"]
    tombstone_id = _ok(client.delete("/time-nodes/t3?tombstone=1"))["tombstoneId"]
    assert "t3" not in next(one for one in _work(client)["concepts"] if one["id"] == "k1").get("snapshots", {})
    assert _deletion(client, tombstone_id)["title"] == "青绫抵司"
    _ok(_restore(client, tombstone_id))
    assert next(one for one in _work(client)["concepts"] if one["id"] == "k1")["snapshots"]["t3"] == said


def test_a_relation_whose_card_is_gone_points_at_the_card_to_bring_back_first(client: TestClient) -> None:
    """判据（CONTROL 11-11 补）：删关系卡、再删它一头的卡 → 只拿关系卡 → 拿不回（说清一端的卡没了），dependsOn 指着那张卡的墓碑（时间线上和
    409 回包里一样）；先拿卡、再拿关系卡 → 成。每条墓碑整块拿回。变异点：不列 dependsOn。
    直接删的关系卡不说「连带删掉的关系卡，……」（单 COPYA A 段 1，~~「另一头的卡已经没了」只比子串~~：整句比）。"""
    relation = _ok(client.delete("/relations/rel2?tombstone=1"))["tombstoneId"]
    card = _ok(client.delete("/concepts/k2?tombstone=1"))["tombstoneId"]
    refused = _restore(client, relation)
    assert (refused.status_code, refused.json()["detail"]) == (409, "这张关系卡另一端的设定卡已被删除。")
    pointed = [{"tombstoneId": card, "kind": "conceptRemove", "title": "巡夜司", "restorable": True}]
    assert refused.json()["dependsOn"] == pointed
    entry = _deletion(client, relation)
    assert (entry["restorable"], entry["dependsOn"], entry["why"]) == (False, pointed, refused.json()["detail"])
    assert _deletion(client, card)["dependsOn"] == []
    _ok(_restore(client, card))
    _ok(_restore(client, relation))
    assert "rel2" in {one["id"] for one in _work(client)["relations"]}


@pytest.mark.parametrize(("child", "parent", "kind", "title", "detail"), [
    pytest.param("/beats/b1", "/chapters/c1", "chapterRemove", "入司", "节拍原来所在的章已被删除。", id="beat-needs-its-chapter"),
    pytest.param("/text-refs/ref-n1-1", "/plan-nodes/n1", "planNodeRemove", "沈砚入巡夜司", "对应正文所属的计划节点已被删除。",
                 id="text-ref-needs-its-plan-node"),
])
def test_a_beat_or_text_ref_whose_parent_is_gone_points_at_the_parent(client: TestClient, child: str, parent: str, kind: str, title: str,
                                                                      detail: str) -> None:
    """章、节拍、对应正文那几种墓碑存的是合同的驼峰写法（`chapterId`、`nodeId`……），关系卡存的是表里原样的下划线：dependsOn 两种都要认。
    先删节拍（对应正文）、再删它在的章（节点）→ 只拿节拍 → 拿不回、一句人话、dependsOn 指着章那一块；先拿章再拿节拍 → 整份回到删之前。
    变异点：只认下划线（这两种的 dependsOn 永远是空的）；人话表缺这一句。"""
    before = _work(client)
    child_id = _ok(client.delete(f"{child}?tombstone=1"))["tombstoneId"]
    parent_id = _ok(client.delete(f"{parent}?tombstone=1"))["tombstoneId"]
    refused = _restore(client, child_id)
    pointed = [{"tombstoneId": parent_id, "kind": kind, "title": title, "restorable": True}]
    assert (refused.status_code, refused.json()["detail"], refused.json()["dependsOn"]) == (409, detail, pointed)
    assert (_deletion(client, child_id)["why"], _deletion(client, child_id)["dependsOn"]) == (detail, pointed)
    _ok(_restore(client, parent_id))
    _ok(_restore(client, child_id))
    assert _work(client) == before


def _refusal_reasons() -> tuple[set[str], set[str], set[str]]:
    """`tombstone` / `tombstone_more` 里 `validate` 能报的每一条原因：写死的那几句、拼出来的模板、`_check_ids_absent` 核的那几张表。"""
    import ast

    from backend import tombstone, tombstone_more

    literals: set[str] = set()
    templates: set[str] = set()
    tables: set[str] = set()
    for module in (tombstone, tombstone_more):
        tree = ast.parse(Path(str(module.__file__)).read_text(encoding="utf-8"))
        for node in ast.walk(tree):
            if not isinstance(node, ast.Call):
                continue
            func = node.func
            if isinstance(func, ast.Attribute) and func.attr == "append" and isinstance(func.value, ast.Name) and func.value.id == "reasons":
                arg = node.args[0]
                if isinstance(arg, ast.Constant) and isinstance(arg.value, str):
                    literals.add(arg.value)
                else:
                    templates.add(ast.unparse(arg))
            elif isinstance(func, ast.Name) and func.id == "_check_ids_absent" and isinstance(node.args[1], ast.Constant):
                tables.add(str(node.args[1].value))
    return literals, templates, tables


def test_every_reason_a_restore_can_be_refused_for_reads_as_plain_words() -> None:
    """通用口子收了全部十六种：哪一种拿不回，409 和时间线上那一句都是人话，不漏英文短语（CONTROL 10-06 那条规矩）。原因按 AST 收齐，
    新加一条原因忘了配人话这里就红。变异点：人话表缺一句。
    单 COPYA 起按种类挑句子：十六种 × 每一条原因都过一遍；按种类另写的那几句，种类和原因都得是真有的（写错一个字就永远轮不到）。"""
    import re

    from backend import tombstone
    from backend.tombstone import GENERIC_RESTORE_KINDS, plain_reasons

    literals, templates, tables = _refusal_reasons()
    assert templates == {"f'{table} ids are no longer absent'", "f'{table} reference changed'"}
    # 「…reference changed」那一个模板拼的是删时间点那一条里的三张表（`validate_time_point` 的 references 那一圈）。
    reasons = literals | {f"{table} ids are no longer absent" for table in tables} | {
        f"{table} reference changed" for table in ("plan_node", "text_ref", "chapter")}
    assert len(reasons) >= 40 and {"time_node", "plan_node", "chapter", "beat", "text_ref"} <= tables
    english = {(kind, reason): plain_reasons(kind, [reason]) for kind in sorted(GENERIC_RESTORE_KINDS) for reason in sorted(reasons)
               if re.search(r"[A-Za-z]", plain_reasons(kind, [reason]).replace("id", ""))}
    assert english == {}
    by_kind = tombstone._PLAIN_REASONS_BY_KIND
    assert set(by_kind) <= GENERIC_RESTORE_KINDS
    assert {reason for table in by_kind.values() for reason in table} <= reasons


# —— 时间线 ——

def _age_tombstone(package: Path, tombstone_id: str, days: int) -> None:
    from datetime import UTC, datetime, timedelta

    with closing(sqlite3.connect(package / "collab.sqlite3")) as conn:
        conn.execute("UPDATE tombstone SET created_at=? WHERE id=?", ((datetime.now(UTC) - timedelta(days=days)).isoformat(), tombstone_id))
        conn.commit()


def test_deletions_never_expire(client: TestClient, seeded: Path) -> None:
    """判据：删除条目过了 30 天照样在（不过期、不设清空）。变异点：过期就清。"""
    tombstone_id = _ok(client.delete(f"{_material(client)}?tombstone=1"))["tombstoneId"]
    _age_tombstone(seeded, tombstone_id, 400)
    entry = _deletion(client, tombstone_id)
    assert entry["restorable"] is True
    _ok(_restore(client, tombstone_id))


def test_filters_search_and_order(client: TestClient) -> None:
    """判据：「只看删除」只剩删除条目；「只看手动保存」只剩手动的那几份；按名字搜得到删掉的名字和连带删掉的名字；新的在前。"""
    _ok(client.post("/history", json={"label": "动笔前", "source": "manual"}))
    material = _ok(client.delete(f"{_material(client)}?tombstone=1"))["tombstoneId"]
    line = _ok(client.delete("/story-lines/l2?tombstone=1"))["tombstoneId"]
    every = _timeline(client)
    assert {one["type"] for one in every} == {"snapshot", "deletion"}
    assert [one["at"] for one in every] == sorted((one["at"] for one in every), reverse=True)
    assert {one["type"] for one in _timeline(client, show="deleted")} == {"deletion"}
    manual = _timeline(client, show="manual")
    assert manual and all(one["type"] == "snapshot" and one["version"]["source"] == "manual" for one in manual)
    assert [one["tombstoneId"] for one in _timeline(client, q="北衙旧案")] == [line]
    node_title = next(one for one in _deletion(client, line)["carried"] if one["kind"] == "planNode")["names"][0]
    assert line in [one.get("tombstoneId") for one in _timeline(client, q=node_title)]
    assert material in [one["tombstoneId"] for one in _timeline(client, show="deleted")]
    page = _ok(client.get("/history/timeline", params={"limit": 1}))
    # 游标是不透明的字串（EXP-BATCH45 第 2 条，~~就是上一页最后那一条的 at~~）；翻下去接得上、一条不重，细的在 test_history_timeline_paging.py。
    assert len(page["entries"]) == 1 and isinstance(page["nextBefore"], str)
    rest = _timeline(client, before=page["nextBefore"])
    ident = [(one["type"], one.get("tombstoneId") or one["version"]["id"]) for one in [*page["entries"], *rest]]
    assert ident == [(one["type"], one.get("tombstoneId") or one["version"]["id"]) for one in every]


# —— ④ 每小时自动存一份 ——

def _hourly(package: Path) -> list[dict[str, Any]]:
    return [one for one in list_versions(package) if one["source"] == "hourly"]


def test_an_hour_later_the_next_write_saves_one_and_no_write_saves_none(client: TestClient, seeded: Path,
                                                                        monkeypatch: pytest.MonkeyPatch) -> None:
    """判据：拨时钟过一小时以后再改一笔 → 多一份 hourly；只读不改 → 不多。变异点：没改也存（读的时候也存）。"""
    monkeypatch.setattr(autosave, "AFTER_WRITE_SECONDS", 0.0)
    _ok(client.put("/chapters/c4/text", json={"text": "先写一句。"}))  # 当天第一次改动前那一份打在这里
    assert autosave.wait_idle() and _hourly(seeded) == []
    later = time.time() + 3601
    monkeypatch.setattr(autosave, "clock", lambda: later)
    for _ in range(3):
        _ok(client.get("/work"))
        _ok(client.get("/history"))
    assert autosave.wait_idle() and _hourly(seeded) == []
    _ok(client.put("/chapters/c4/text", json={"text": "先写一句。又写一句。"}))
    assert autosave.wait_idle()
    [hourly] = _hourly(seeded)
    assert hourly["label"] == autosave.LABEL
    # 那一份是按真钟打的时间：钟拨回真钟（「现在」就是刚存完），再改一笔——刚存过，一小时之内不再存。
    monkeypatch.setattr(autosave, "clock", time.time)
    _ok(client.put("/chapters/c4/text", json={"text": "先写一句。又写一句。再一句。"}))
    assert autosave.wait_idle() and len(_hourly(seeded)) == 1


def test_saving_the_hourly_one_does_not_hold_up_the_write(client: TestClient, seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """判据：存那一份的时候，那一笔 PUT 不被挡住（量那一笔的时长）。变异点：在 PUT 里同步存。"""
    from backend import history

    _ok(client.put("/chapters/c4/text", json={"text": "先写一句。"}))
    assert autosave.wait_idle()
    real = history.create_version
    started: list[float] = []

    def slow(*args: Any, **kwargs: Any) -> Any:
        started.append(time.monotonic())
        time.sleep(1.5)
        return real(*args, **kwargs)

    monkeypatch.setattr(history, "create_version", slow)
    monkeypatch.setattr(autosave, "AFTER_WRITE_SECONDS", 0.0)
    later = time.time() + 3601
    monkeypatch.setattr(autosave, "clock", lambda: later)
    began = time.monotonic()
    _ok(client.put("/chapters/c4/text", json={"text": "先写一句。又写一句。"}))
    took = time.monotonic() - began
    assert took < 1.0, took
    assert autosave.wait_idle() and len(started) == 1 and len(_hourly(seeded)) == 1


def test_the_routes_match_the_contract(client: TestClient) -> None:
    contract = json.loads((Path(__file__).parents[2] / "contracts" / "history-timeline.json").read_text(encoding="utf-8"))
    spec = client.get("/openapi.json").json()
    schemas = spec["components"]["schemas"]
    assert set(schemas["HistoryTimeline"]["properties"]) == set(contract["timeline"]["response"])
    assert set(schemas["TimelineSnapshot"]["properties"]) == set(contract["timeline"]["snapshot"])
    assert set(schemas["TimelineDeletion"]["properties"]) == set(contract["timeline"]["deletion"])
    assert set(schemas["TimelineCarried"]["properties"]) == set(contract["timeline"]["carried"])
    assert set(schemas["TimelineProposal"]["properties"]) == set(contract["timeline"]["proposal"])
    assert set(schemas["TimelineDependency"]["properties"]) == set(contract["timeline"]["dependsOn"])
    # 读回来的 `source` 是字符串（CONTROL 11-12 退回旧版本不坏：更新的版本写下的种类照样列出来，`test_history_downgrade`）；这一版写的那几种列在说明里，
    # 每小时自动保存在里面。~~在 enum 里~~。
    source = schemas["HistoryVersion"]["properties"]["source"]
    assert source["type"] == "string" and "enum" not in source
    assert "hourly" in source["description"].split("；")[0].split(" / ")
    from backend.tombstone import GENERIC_RESTORE_KINDS
    kinds = {value.split("（")[0] for value in contract["tombstones"]["routes"].values()}
    assert kinds == set(GENERIC_RESTORE_KINDS)
