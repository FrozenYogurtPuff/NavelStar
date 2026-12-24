"""改设置不算改书（SETPOINT，作者 12-24「1 修」）。

~~`routes/settings.py` 里的写接口、`POST /update/seen` 标着 `takes_history_point`~~：当天还没写字就去改模型、人设、作品文件夹这类设置，
`history_write_guard` 替开着的那一本打「当天第一次改动前」的点、记今日起点（`daily_words`），章字数旁显示「今日 0」。
现在都标 `skips_history_point`；改完设置再写字，点和起点照旧在写之前那一下记上，数对。

清单从路由表里取（`routes/settings.py` 里登记的写路由 + `POST /update/seen`）：下面 `CALLS` 少一条、多一条，
`test_every_settings_write_route_is_called_below` 会点名红。每一条都要真回 2xx：设置没存上就谈不上「存上了也不打点」。
都走真路由；全局设置、作品文件夹、技能文件夹由 conftest 隔离到临时目录。探模型那一条用桩（`list_anthropic_models`），不联网。
"""
from __future__ import annotations

import itertools
import os
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient

from backend import auto_backup, daily_words
from backend import settings as settings_module
from backend.app import create_app
from backend.history import list_versions
from backend.skills import skills_root
from backend.storage import seed_package
from backend.text_metrics import manuscript_character_count

BOOK = "甲.navelstar"
WRITE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}
SETTINGS_ROUTES_MODULE = "backend.routes.settings"
# 不在 `routes/settings.py` 里、也只写这台电脑的那几条（单子 order-be-setpoint）。
ELSEWHERE = {("POST", "/update/seen")}
PROFILE = "p1"


@pytest.fixture
def works() -> Path:
    path = Path(os.environ["NAVELSTAR_WORKS_HOME"])
    path.mkdir(parents=True, exist_ok=True)
    return path


@pytest.fixture
def client(works: Path, monkeypatch: pytest.MonkeyPatch) -> TestClient:
    async def listed(base_url: str, api_key: str | None) -> list[str]:
        return ["m1", "m2"]

    monkeypatch.setattr(settings_module, "list_anthropic_models", listed)
    seed_package(works / BOOK)
    return TestClient(create_app(works / BOOK))


def _ok(response: Any) -> Any:
    assert 200 <= response.status_code < 300, response.text
    body = response.json()
    assert not (isinstance(body, dict) and body.get("error")), body  # 探模型失败也回 200、带 error：那不算存上了
    return body


def _today(client: TestClient) -> dict[str, Any]:
    return dict(_ok(client.get("/today-words")))


def _text(client: TestClient, chapter_id: str) -> str:
    return str(next(one for one in _ok(client.get("/work"))["chapters"] if one["id"] == chapter_id)["text"])


# —— 准备：各条要的那一样先有（档案、人设、技能、备份文件夹）。准备本身也只走不打点的路由。 ——


def _profile(client: TestClient) -> str:
    _ok(client.put("/settings/provider", json={
        "profileId": PROFILE, "name": "桩", "baseUrl": "http://127.0.0.1:9/v1", "keyless": True, "enabledModels": ["m1"],
    }))
    return PROFILE


def _persona(client: TestClient) -> str:
    """人设不许重名：一圈调下来要建好几个。"""
    return str(_ok(client.post("/settings/personas", json={"name": f"编辑{next(_NAMES)}", "description": "说话直"}))["id"])


def _skill() -> str:
    folder = skills_root() / "fight-scenes"
    folder.mkdir(parents=True)
    (folder / "SKILL.md").write_bytes("---\nname: 打斗\ndescription: 写打斗场面\n---\n正文\n".encode())
    return "fight-scenes"


def _set_backup_root(client: TestClient, works: Path, name: str) -> Any:
    root = works.parent / name
    root.mkdir(exist_ok=True)
    return client.put("/settings/backup-root", json={"backupRoot": str(root)})


def _run_backups(client: TestClient, works: Path) -> Any:
    _ok(_set_backup_root(client, works, "backups"))
    return client.post("/backups/run")


_NAMES = itertools.count(1)
Call = Callable[[TestClient, Path], Any]
PERSONA = {"name": "毒舌编辑", "description": "说话更直"}
MODEL_CHOICE = {"profileId": PROFILE, "model": "m1", "reasoningEffort": "medium"}

CALLS: dict[tuple[str, str], Call] = {
    ("PUT", "/settings/works-root"): lambda c, w: c.put("/settings/works-root", json={"worksRoot": str(w)}),
    ("PUT", "/settings/backup-root"): lambda c, w: _set_backup_root(c, w, "b"),
    ("POST", "/backups/run"): _run_backups,
    ("PUT", "/settings/provider"): lambda c, w: c.put("/settings/provider", json={
        "profileId": PROFILE, "name": "桩", "baseUrl": "http://127.0.0.1:9/v1", "keyless": True, "enabledModels": ["m1"],
    }),
    ("PUT", "/settings/provider/profiles/{profile_id}/enabled"):
        lambda c, w: c.put(f"/settings/provider/profiles/{_profile(c)}/enabled", json={"enabled": False}),
    ("PUT", "/settings/provider/profiles/{profile_id}/context-window"):
        lambda c, w: c.put(f"/settings/provider/profiles/{_profile(c)}/context-window", json={"model": "m1", "tokens": 200_000}),
    ("PATCH", "/settings/provider/profiles/{profile_id}"): lambda c, w: c.patch(f"/settings/provider/profiles/{_profile(c)}", json={"name": "改名"}),
    ("DELETE", "/settings/provider/profiles/{profile_id}"): lambda c, w: c.delete(f"/settings/provider/profiles/{_profile(c)}"),
    ("POST", "/settings/provider/models"): lambda c, w: c.post("/settings/provider/models", json={
        "profileId": _profile(c), "baseUrl": "http://127.0.0.1:9", "keyless": True, "protocol": "anthropic",
    }),
    ("PUT", "/settings/agent"): lambda c, w: _profile(c) and c.put("/settings/agent", json=MODEL_CHOICE),
    ("PUT", "/settings/organizer"): lambda c, w: _profile(c) and c.put("/settings/organizer", json=MODEL_CHOICE),
    ("PUT", "/settings/writer"): lambda c, w: _profile(c) and c.put("/settings/writer", json=MODEL_CHOICE),
    ("POST", "/settings/mcp/key"): lambda c, w: c.post("/settings/mcp/key"),
    ("PUT", "/settings/mcp/confirm"): lambda c, w: c.put("/settings/mcp/confirm", json={"confirmElicit": True}),
    ("POST", "/settings/personas"): lambda c, w: c.post("/settings/personas", json=PERSONA),
    ("PUT", "/settings/personas/enabled"): lambda c, w: c.put("/settings/personas/enabled", json={"enabled": True}),
    ("PUT", "/settings/personas/active"): lambda c, w: c.put("/settings/personas/active", json={"activeId": _persona(c)}),
    ("PUT", "/settings/personas/model"): lambda c, w: _profile(c) and c.put("/settings/personas/model", json={"profileId": PROFILE, "model": "m1"}),
    ("PUT", "/settings/personas/show-original"): lambda c, w: c.put("/settings/personas/show-original", json={"showOriginalWhileRewriting": True}),
    ("PUT", "/settings/personas/{persona_id}"): lambda c, w: c.put(f"/settings/personas/{_persona(c)}", json={"name": "改过名的编辑", "description": "说话更直"}),
    ("DELETE", "/settings/personas/{persona_id}"): lambda c, w: c.delete(f"/settings/personas/{_persona(c)}"),
    ("PUT", "/skills/{skill_id}/enabled"): lambda c, w: c.put(f"/skills/{_skill()}/enabled", json={"enabled": False}),
    ("POST", "/update/seen"): lambda c, w: c.post("/update/seen"),
}


def _settings_write_routes() -> set[tuple[str, str]]:
    found = {
        (method, route.path)
        for route in create_app().routes
        if isinstance(route, APIRoute) and route.endpoint.__module__ == SETTINGS_ROUTES_MODULE
        for method in (route.methods or set()) & WRITE_METHODS
    }
    assert len(found) > 15  # 筛法没坏：db18dc9 上 `routes/settings.py` 有 22 条写路由
    return found | ELSEWHERE


def test_every_settings_write_route_is_called_below() -> None:
    """清单从路由表里取：`routes/settings.py` 加了一条写接口、下面没调到，这里点名红（`缺`）；改了路径没跟上也红（`多`）。"""
    table = _settings_write_routes()
    assert {"缺": sorted(table - set(CALLS)), "多": sorted(set(CALLS) - table)} == {"缺": [], "多": []}


@pytest.mark.parametrize("call", sorted(CALLS), ids=lambda key: f"{key[0]} {key[1]}")
def test_changing_a_setting_on_an_untouched_book_adds_no_history_version_and_no_today_baseline(
    works: Path, client: TestClient, call: tuple[str, str],
) -> None:
    """判据一：开着一本今天没写过字的书，每一条各调一次（真回 2xx）：历史版本条数不变、今日起点还是空的。"""
    before = list_versions(works / BOOK)
    _ok(CALLS[call](client, works))
    assert auto_backup.wait_idle()
    assert list_versions(works / BOOK) == before
    assert not (works / BOOK / daily_words.FILENAME).exists()
    assert _today(client)["baseline"] is None


def _change_every_setting(client: TestClient, works: Path) -> None:
    for key in sorted(CALLS):  # 每条一次（技能的准备只能做一次）
        _ok(CALLS[key](client, works))
    assert auto_backup.wait_idle()


def test_writing_after_changing_settings_takes_the_point_and_baseline_before_that_write(works: Path, client: TestClient) -> None:
    """判据二：改了一圈设置、再写一笔正文：历史版本里有「当天第一次改动前」那一份，今日起点是写之前的字数，「今日 +N」对。"""
    _change_every_setting(client, works)
    assert list_versions(works / BOOK) == []
    total = _today(client)["total"]
    _ok(client.put("/chapters/c1/text", json={"text": _text(client, "c1") + "夜里起风了，  他没回头。"}))
    assert [version["source"] for version in list_versions(works / BOOK)] == ["session"]
    today = _today(client)
    assert today["baseline"] == total
    assert today["total"] - today["baseline"] == manuscript_character_count("夜里起风了，他没回头。") == 11


def test_changing_settings_after_writing_leaves_the_point_and_baseline_as_they_were(works: Path, client: TestClient) -> None:
    """判据三：写过字之后再改一圈设置：点和起点都不变，不多不少。"""
    _ok(client.put("/chapters/c1/text", json={"text": _text(client, "c1") + "夜里起风了。"}))
    versions = list_versions(works / BOOK)
    assert [version["source"] for version in versions] == ["session"]
    today = _today(client)
    _change_every_setting(client, works)
    assert list_versions(works / BOOK) == versions
    assert _today(client) == today
