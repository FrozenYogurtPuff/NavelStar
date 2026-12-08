"""作品包导入加代次（单子 order-fix-readonly-import，作者 11-27「毛病也修」；清点 `worker-out/fix-readonly-import/inventory.md` 第三节）。

导进开着的那一本 = 整本换成另一份，同切书：代次加一、记下（重启以后照这个数接着数）、发 `package` 事件，回包带新代次（页面记下）。别的标签页手里的
旧代次再写被 `package_generation_guard` 挡下、说「别的地方已经切换了作品」；拿旧代次来导入的也挡（它导的是后台此刻选中的那一本——别处刚切了书，
这一页一导入盖的就是别的那本）。不带代次头的（curl、旧客户端）照旧放行。
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from backend.app import create_app
from backend.settings import last_package_generation, save_last_package
from backend.storage import seed_package

from .conftest import book_in_works_root

GENERATION = "X-NavelStar-Package-Generation"


def _client(seeded: Path) -> tuple[Any, TestClient]:
    save_last_package(seeded.name, 4)
    app = create_app(seeded)
    app.state.package_generation = 4
    return app, TestClient(app)


def _export(client: TestClient) -> bytes:
    response = client.get("/packages/export")
    assert response.status_code == 200, response.text
    return response.content


def _first_chapter(client: TestClient) -> dict[str, Any]:
    chapters: list[dict[str, Any]] = client.get("/work").json()["chapters"]
    return chapters[0]


def test_importing_into_the_open_book_bumps_the_generation_like_a_switch(seeded: Path) -> None:
    app, client = _client(seeded)
    payload = _export(client)
    published: list[tuple[str, dict[str, Any]]] = []
    original = app.state.events.publish

    def record(kind: str, **fields: Any) -> dict[str, Any]:
        published.append((kind, fields))
        result: dict[str, Any] = original(kind, **fields)
        return result

    app.state.events.publish = record
    imported = client.post("/packages/import", content=payload, headers={GENERATION: "4"})
    assert imported.status_code == 200, imported.text
    assert imported.json()["generation"] == 5
    assert app.state.package_generation == 5
    assert last_package_generation() == 5  # 记下了：重启以后照这个数接着数
    assert client.get("/work/revision").json()["generation"] == 5
    assert ("package", {"generation": 5}) in published  # 开着的页面经推送知道换了


def test_a_tab_still_holding_the_old_generation_is_refused_and_writes_nothing(seeded: Path) -> None:
    _app, client = _client(seeded)
    chapter = _first_chapter(client)
    assert client.post("/packages/import", content=_export(client), headers={GENERATION: "4"}).status_code == 200
    stale = client.put(f"/chapters/{chapter['id']}/text", json={"text": "换书之前那一页打的字"}, headers={GENERATION: "4"})
    assert stale.status_code == 409
    assert stale.json()["error"] == "package_switched"
    assert _first_chapter(client)["text"] == chapter["text"]
    fresh = client.put(f"/chapters/{chapter['id']}/text", json={"text": "记下新代次以后打的字"}, headers={GENERATION: "5"})
    assert fresh.status_code == 200, fresh.text


def test_importing_with_a_stale_generation_is_refused_and_the_book_is_untouched(seeded: Path) -> None:
    app, client = _client(seeded)
    chapter = _first_chapter(client)
    payload = _export(client)
    assert client.put(f"/chapters/{chapter['id']}/text", json={"text": "导出以后又改了一句"}).status_code == 200
    stale = client.post("/packages/import", content=payload, headers={GENERATION: "3"})
    assert stale.status_code == 409
    assert stale.json()["error"] == "package_switched"
    assert _first_chapter(client)["text"] == "导出以后又改了一句"
    assert app.state.package_generation == 4


def test_importing_without_the_header_still_works_and_into_another_book_does_not_bump(seeded: Path, tmp_path: Path) -> None:
    app, client = _client(seeded)
    payload = _export(client)
    assert client.post("/packages/import", content=payload).json()["generation"] == 5
    other = book_in_works_root("另一本.navelstar")  # `?package=` 只收书单上的书（EXP-BATCH46 第 5 条）：另一本建在作品文件夹里
    seed_package(other)
    elsewhere = client.post("/packages/import", params={"package": str(other)}, content=payload)
    assert elsewhere.status_code == 200, elsewhere.text
    assert elsewhere.json()["generation"] is None
    assert app.state.package_generation == 5
