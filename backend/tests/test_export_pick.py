"""导出作品包勾选带哪几样（order-be-export-pick，EXP-BATCH15 单 34；`package_transfer`，合同 `contracts/export-pick.json`）。

都走真路由（`GET /packages/export`、`GET /packages/export/parts`、`POST /packages/import`、`POST /packages/import/model-settings`）。一书里有：
显示中的一条对话（第二轮单删了、带着一条采纳过的删除提议和它的墓碑、一句只在那一轮里的原话记号）、整条删了的一条、归档的一条、作者自己删东西留的
墓碑、历史快照、索引库；这台电脑上一个带**假**密钥的档案（设置路径由 conftest 隔离到临时目录，不读真设置、不碰 ./data）。
"""
from __future__ import annotations

import hashlib
import io
import json
import logging
import sqlite3
import tempfile
import zipfile
from contextlib import closing
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient
from pydantic_ai.messages import ModelResponse, TextPart

from backend import settings
from backend.app import create_app
from backend.change_set import append_item
from backend.collab import save_round
from backend.storage import seed_package

from .conftest import book_in_works_root

CONTRACT = json.loads((Path(__file__).parents[2] / "contracts" / "export-pick.json").read_text(encoding="utf-8"))
FAKE_KEY = "sk-test-FAKE-KEY-9f8e7d6c5b4a"
OTHER_KEY = "sk-test-OTHER-KEY-0a1b2c3d"
GONE_WORDS = "被删掉的那一轮的原话记号ZQX"


def _say(package: Path, thread: str, round_id: str, words: str) -> None:
    save_round(package, thread_id=thread, round_id=round_id, focus={"kind": "chapter", "id": "c3"}, user_message=words,
               context_text=f"{words}的上下文", messages=[ModelResponse(parts=[TextPart(f"{words}的回答")])],
               tool_calls=[{"name": "read_card", "arguments": {"id": "k1"}, "result": {"title": "沈砚"}}])


@pytest.fixture
def book(seeded: Path) -> dict[str, Any]:
    client = TestClient(create_app(seeded))
    _say(seeded, "m", "m1", "第一轮：还在")
    _say(seeded, "m", "m2", GONE_WORDS)
    _say(seeded, "gone", "g1", "整条删掉的那一条")
    _say(seeded, "kept", "k1r", "归档的那一条")
    # m2 提的「删节点 n6」，采纳时真删了（带墓碑）；作者自己删 n4 留的墓碑（不是哪张卡的）。删节点那一下打了当天第一份历史快照。
    deleted = client.delete("/plan-nodes/n6?tombstone=1")
    assert deleted.status_code == 200, deleted.text
    adopted_tombstone = str(deleted.json()["tombstoneId"])
    adopted = append_item(seeded, thread_id="m", round_id="m2", kind="plan.node.remove", target={"id": "n6"}, payload={},
                          rationale="删掉这一节", base={"exists": True, "id": "n6"})
    status = client.patch(f"/change-items/{adopted['id']}/status", json={"status": "adopted", "application": {
        "kind": "planNodeRemove", "targetId": "n6", "tombstoneId": adopted_tombstone}})
    assert status.status_code == 200, status.text
    own = client.delete("/plan-nodes/n4?tombstone=1")
    assert own.status_code == 200, own.text
    assert client.delete("/agent/threads/m/rounds/m2").status_code == 200
    assert client.delete("/agent/threads/gone").status_code == 200
    assert client.post("/agent/manage/threads/kept/archive").status_code == 200
    # 索引库：一份打得开的就行（派生的，内容不要紧）。
    (seeded / "derived").mkdir(exist_ok=True)
    with closing(sqlite3.connect(seeded / "derived" / "organizer.sqlite3")) as conn:
        conn.execute("CREATE TABLE probe(value TEXT)")
        conn.execute("INSERT INTO probe VALUES ('索引')")
        conn.commit()
    settings.write_provider("http://relay.invalid/v1", FAKE_KEY, ["m-one"], "p1", name="甲")
    settings.write_agent(None, profile_id="p1", model="m-one", reasoning_effort="high")
    # 索引模型也选上：包里才有这一格，「另一台电脑上已经选了的不被盖」那一支才走得到（knives-1 K11 NO-RED 时没选）。
    settings.write_organizer("p1", "m-one", "low")
    assert list((seeded / "history").glob("*.sqlite3"))
    return {"client": client, "item": str(adopted["id"]), "adopted_tombstone": adopted_tombstone,
            "own_tombstone": str(own.json()["tombstoneId"])}


def _export(client: TestClient, **query: bool) -> bytes:
    response = client.get("/packages/export", params={key: str(value).lower() for key, value in query.items()})
    assert response.status_code == 200, response.text
    return response.content


def _names(payload: bytes) -> set[str]:
    with zipfile.ZipFile(io.BytesIO(payload)) as archive:
        return set(archive.namelist())


def _collab_in(payload: bytes, sql: str) -> list[tuple[Any, ...]]:
    with zipfile.ZipFile(io.BytesIO(payload)) as archive, tempfile.TemporaryDirectory() as folder:
        path = Path(folder) / "collab.sqlite3"
        path.write_bytes(archive.read("collab.sqlite3"))
        with closing(sqlite3.connect(path)) as conn:
            return [tuple(row) for row in conn.execute(sql)]


def _collab_bytes(payload: bytes) -> bytes:
    with zipfile.ZipFile(io.BytesIO(payload)) as archive:
        return archive.read("collab.sqlite3")


def test_each_part_left_out_is_missing_from_the_zip_and_the_others_stay(book: dict[str, Any]) -> None:
    """判据：每一样单独不带各导一次 → zip 里那一样没有、别的照旧；全带 → 都在。不带已删除的：副本里那一轮、那一条连同它们的提议、墓碑都没有，
    那一轮的原话在副本的字节里也搜不到（删完 VACUUM 过）；作者自己删东西的墓碑照带。变异点：去掉勾以后照旧带（历史）；不 VACUUM。"""
    client = book["client"]
    every = _export(client, collab=True, deletedCollab=True, history=True, index=True, modelSettings=True)
    names = _names(every)
    snapshots = {name for name in names if name.startswith("history/") and name != "history/index.sqlite3"}
    assert {"work.sqlite3", "collab.sqlite3", "history/index.sqlite3", "derived/organizer.sqlite3", "model-settings.json"} <= names and snapshots
    assert sorted(row[0] for row in _collab_in(every, "SELECT id FROM round")) == ["g1", "k1r", "m1", "m2"]
    assert GONE_WORDS.encode() in _collab_bytes(every)

    rest = names - snapshots - {"history/index.sqlite3"}
    assert _names(_export(client, deletedCollab=True, history=False, modelSettings=True)) == rest
    assert _names(_export(client, deletedCollab=True, index=False, modelSettings=True)) == names - {"derived/organizer.sqlite3"}
    assert _names(_export(client, deletedCollab=True)) == names - {"model-settings.json"}

    shown = _export(client)  # 缺省：已删除的不带
    assert _names(shown) == names - {"model-settings.json"}
    assert sorted(row[0] for row in _collab_in(shown, "SELECT id FROM round")) == ["k1r", "m1"]
    assert sorted(row[0] for row in _collab_in(shown, "SELECT id FROM thread")) == ["kept", "m"]
    assert _collab_in(shown, f"SELECT id FROM change_item WHERE id='{book['item']}'") == []
    tombstones = {row[0] for row in _collab_in(shown, "SELECT id FROM tombstone")}
    assert book["adopted_tombstone"] not in tombstones and book["own_tombstone"] in tombstones
    assert GONE_WORDS.encode() not in _collab_bytes(shown)

    none = _export(client, collab=False, deletedCollab=True)
    assert "collab.sqlite3" in _names(none)
    assert _collab_in(none, "SELECT COUNT(*) FROM round") == [(0,)] and _collab_in(none, "SELECT COUNT(*) FROM thread") == [(0,)]
    assert {row[0] for row in _collab_in(none, "SELECT id FROM tombstone")} == {book["own_tombstone"]}


def test_model_settings_ride_only_when_ticked_and_the_key_never_reaches_a_log_or_a_response(
    book: dict[str, Any], caplog: pytest.LogCaptureFixture, tmp_path: Path,
) -> None:
    """判据：勾模型设置 → 包里有这台电脑上的档案和（假）密钥、对话模型那个选择；不勾 → 没有；列项、导出、导入、加进来的回包和日志里都搜不到那把密钥。
    变异点：不勾也带模型设置；密钥进日志。"""
    caplog.set_level(logging.DEBUG)
    client = book["client"]
    with_settings = _export(client, modelSettings=True)
    with zipfile.ZipFile(io.BytesIO(with_settings)) as archive:
        carried = json.loads(archive.read("model-settings.json"))
    assert [(one["id"], one["apiKey"], one["enabledModels"]) for one in carried["profiles"]] == [("p1", FAKE_KEY, ["m-one"])]
    assert carried["agent"]["model"] == "m-one" and carried["agent"]["reasoningEffort"] == "high"
    without = _export(client)
    assert "model-settings.json" not in _names(without)
    assert all(FAKE_KEY.encode() not in archive_bytes for archive_bytes in _member_bytes(without))

    parts = client.get("/packages/export/parts")
    assert parts.json()["modelSettings"] == {"profiles": 1, "withKey": 1}
    target = book_in_works_root("another.navelstar")  # `?package=` 只收书单上的书（EXP-BATCH46 第 5 条）：另一本建在作品文件夹里
    seed_package(target)
    imported = client.post("/packages/import", params={"package": str(target)}, content=with_settings)
    added = client.post("/packages/import/model-settings", json={"token": imported.json()["modelSettings"]["token"]})
    for text in (parts.text, imported.text, added.text, caplog.text):
        assert FAKE_KEY not in text


def _member_bytes(payload: bytes) -> list[bytes]:
    with zipfile.ZipFile(io.BytesIO(payload)) as archive:
        return [archive.read(name) for name in archive.namelist()]


def test_importing_into_a_new_book_keeps_exactly_what_was_ticked(book: dict[str, Any], tmp_path: Path) -> None:
    """判据：导入到一个新的作品文件夹 → 对话 / 历史 / 索引在不在和勾的一致（包里没有的，导入后就是没有）。"""
    client = book["client"]
    lean = _export(client, collab=False, history=False, index=False)
    full = _export(client, deletedCollab=True)
    for payload, expect in ((lean, False), (full, True)):
        target = book_in_works_root(f"new-{expect}.navelstar")  # `?package=` 只收书单上的书（EXP-BATCH46 第 5 条）：另一本建在作品文件夹里
        seed_package(target)
        response = client.post("/packages/import", params={"package": str(target)}, content=payload)
        assert response.status_code == 200, response.text
        assert response.json()["modelSettings"] is None
        with closing(sqlite3.connect(target / "collab.sqlite3")) as conn:
            rounds = conn.execute("SELECT COUNT(*) FROM round").fetchone()[0]
        assert (rounds > 0) is expect
        assert bool(list((target / "history").glob("*.sqlite3"))) is expect
        assert (target / "derived" / "organizer.sqlite3").is_file() is expect


def test_model_settings_in_a_package_are_added_only_when_asked_and_never_overwrite(book: dict[str, Any], tmp_path: Path) -> None:
    """判据：带模型设置的包导入 → 回包只说包里有几个档案，不加；调了「加进来」→ 加，不覆盖同 id 的已有档案（换新 id，已有的那把密钥照旧），
    选择只补这台电脑上空着的那一格（对话模型），已经选了的（索引模型）不动；领取码只能用一次。变异点：导入覆盖同 id 档案；不问就加；选择覆盖已有的。"""
    client = book["client"]
    payload = _export(client, modelSettings=True)
    # 换到「另一台电脑」：只有一个同 id 的档案（另一把密钥），索引模型选着它，对话模型没选。
    path = settings.user_settings_path()
    path.write_text(json.dumps({"version": 3, "profiles": [{
        "id": "p1", "name": "乙", "baseUrl": "http://other.invalid/v1", "apiKey": OTHER_KEY, "enabled": True,
        "enabledModels": ["m-two"], "availableModels": [], "keyless": False}],
        "organizer": {"profileId": "p1", "profileName": "乙", "model": "m-two", "reasoningEffort": None}}, ensure_ascii=False), encoding="utf-8")
    before = path.read_bytes()
    target = book_in_works_root("moved.navelstar")  # `?package=` 只收书单上的书（EXP-BATCH46 第 5 条）：另一本建在作品文件夹里
    seed_package(target)
    imported = client.post("/packages/import", params={"package": str(target)}, content=payload).json()
    offer = imported["modelSettings"]
    assert (offer["profiles"], offer["withKey"]) == (1, 1) and offer["token"]
    assert path.read_bytes() == before  # 不问不加

    added = client.post("/packages/import/model-settings", json={"token": offer["token"]})
    assert added.json() == {"added": 1, "renamed": 1, "choices": ["agent"]}
    stored = json.loads(path.read_text(encoding="utf-8"))
    mine, theirs = stored["profiles"]
    assert (mine["id"], mine["apiKey"], mine["name"]) == ("p1", OTHER_KEY, "乙")
    assert theirs["id"] != "p1" and (theirs["apiKey"], theirs["name"], theirs["enabledModels"]) == (FAKE_KEY, "甲", ["m-one"])
    assert stored["agent"]["profileId"] == theirs["id"] and stored["agent"]["model"] == "m-one"
    assert stored["organizer"]["profileId"] == "p1" and stored["organizer"]["model"] == "m-two"  # 包里也有索引模型那一格，照样没盖
    again = client.post("/packages/import/model-settings", json={"token": offer["token"]})
    assert again.status_code == 404 and again.json()["error"] == "model_settings_expired"


def test_leaving_deleted_conversations_out_leaves_the_live_book_alone(book: dict[str, Any], seeded: Path) -> None:
    """判据：不带已删除对话（也不带全部对话）导出以后，在线那本书里已删除的对话照样在：协作库一个字节没变。变异点：在线书被改（副本里删变成在原书上删）。"""
    client = book["client"]
    live = seeded / "collab.sqlite3"
    before = hashlib.sha256(live.read_bytes()).hexdigest()
    _export(client)
    _export(client, collab=False)
    assert hashlib.sha256(live.read_bytes()).hexdigest() == before
    deleted = client.get("/agent/manage/threads", params={"status": "deleted"}).json()
    assert [one["threadId"] for one in deleted] == ["gone"]
    rounds = client.get("/agent/manage/threads/m").json()["rounds"]
    assert [(one["id"], one["deleted"]) for one in rounds] == [("m1", False), ("m2", True)]


def test_the_parts_say_how_big_each_one_is(book: dict[str, Any]) -> None:
    """每个勾旁边那个大小：几样都在、正文和设定必带、缺省勾哪几样；协作对话那两样是拿副本真删一遍量的（都大于 0），模型设置只回个数。"""
    view = book["client"].get("/packages/export/parts").json()
    parts = {one["key"]: one for one in view["parts"]}
    assert list(parts) == CONTRACT["parts"]["keys"]
    assert [key for key, one in parts.items() if one["required"]] == ["core"]
    assert {key for key, one in parts.items() if one["defaultIncluded"]} == {"core", "collab", "history", "index"}
    assert all(one["bytes"] > 0 for one in parts.values())
    assert view["modelSettings"] == {"profiles": 1, "withKey": 1}


def test_the_routes_match_the_contract(seeded: Path) -> None:
    spec = TestClient(create_app(seeded)).get("/openapi.json").json()
    schemas = spec["components"]["schemas"]

    def fields(method: str, path: str) -> set[str]:
        schema = spec["paths"][path][method]["responses"]["200"]["content"]["application/json"]["schema"]
        return set(schemas[schema["$ref"].rsplit("/", 1)[-1]]["properties"])

    assert {one["name"] for one in spec["paths"]["/packages/export"]["get"]["parameters"]} >= set(CONTRACT["export"]["query"])
    assert fields("get", CONTRACT["parts"]["path"]) == set(CONTRACT["parts"]["response"])
    assert set(schemas["ExportPart"]["properties"]) == set(CONTRACT["parts"]["part"])
    assert set(schemas["ExportPart"]["properties"]["key"]["enum"]) == set(CONTRACT["parts"]["keys"])
    assert fields("post", CONTRACT["import"]["path"]) == set(CONTRACT["import"]["response"])
    assert set(schemas["ImportedModelSettingsOffer"]["properties"]) == set(CONTRACT["import"]["modelSettings"])
    assert fields("post", CONTRACT["addModelSettings"]["path"]) == set(CONTRACT["addModelSettings"]["response"])
    assert "404" in spec["paths"][CONTRACT["addModelSettings"]["path"]]["post"]["responses"]


def test_author_context_windows_ride_along_and_never_cover_what_this_machine_already_has(book: dict[str, Any], tmp_path: Path) -> None:
    """判据（CONTROL 11-11）：勾模型设置 → 作者给每个模型填的「能接多长」（contextWindows）跟着档案走，撞「太长」自动往下调的那一份（learned）不带；
    导入到另一台电脑、加进来 → 新加的那一档带着它，这台电脑上已有档案填过的一格不动。变异点：不带 contextWindows。"""
    client = book["client"]
    settings.write_provider("http://relay.invalid/v1", FAKE_KEY, ["m-one", "m-three"], "p1", name="甲")
    settings.set_context_window("p1", "m-one", 64_000)
    settings.learn_context_window("p1", "m-three", 30_000)
    payload = _export(client, modelSettings=True)
    with zipfile.ZipFile(io.BytesIO(payload)) as archive:
        [carried] = json.loads(archive.read("model-settings.json"))["profiles"]
    assert carried["contextWindows"] == {"m-one": 64_000} and "learnedContextWindows" not in carried

    path = settings.user_settings_path()
    path.write_text(json.dumps({"version": 3, "profiles": [{
        "id": "p1", "name": "乙", "baseUrl": "http://other.invalid/v1", "apiKey": OTHER_KEY, "enabled": True, "enabledModels": ["m-one"],
        "availableModels": [], "keyless": False, "contextWindows": {"m-one": 32_000}}]}, ensure_ascii=False), encoding="utf-8")
    target = book_in_works_root("moved.navelstar")  # `?package=` 只收书单上的书（EXP-BATCH46 第 5 条）：另一本建在作品文件夹里
    seed_package(target)
    token = client.post("/packages/import", params={"package": str(target)}, content=payload).json()["modelSettings"]["token"]
    assert client.post("/packages/import/model-settings", json={"token": token}).json()["added"] == 1
    mine, theirs = json.loads(path.read_text(encoding="utf-8"))["profiles"]
    assert (mine["id"], mine["contextWindows"]) == ("p1", {"m-one": 32_000})
    assert theirs["id"] != "p1" and theirs["contextWindows"] == {"m-one": 64_000} and "learnedContextWindows" not in theirs
    windows = {(one["profileId"], one["model"]): one["contextWindow"] for one in client.get("/settings/model").json()["models"]}
    assert windows[("p1", "m-one")] == 32_000 and windows[(theirs["id"], "m-one")] == 64_000
