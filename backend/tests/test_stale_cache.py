"""升级后浏览器还在用旧页面（作者 11-13，单子 orders/order-stale-page-cache.md，合同 contracts/app-version.json）。

作者原话：「为什么20261113的版本，朋友用的时候发现没有智能体人设？」「看着好像回到了一个更早的版本，但是versions里current确实是最新版本」。
原因是浏览器缓存：便携版后端出页面只带 last-modified + etag，浏览器自己估一段新鲜期、这段时间里不问服务。

判据（单子 be 第 5 条，pytest 那一半；启动器开的地址那两处在 test_launcher.py，真浏览器那一步在 worker-out/stale-cache-be/）：
1. `/`、回落路径、`/assets/<文件>`、其余文件四种回包的 Cache-Control；no-cache 的那几种浏览器带 etag 来问、没变回 304。
2. `GET /app/version`：便携版是这份代码所在版本文件夹的版本号，开发时是 `dev`。
3. packaging/build.py 构建前端时设 `VITE_APP_VERSION`。
"""
from __future__ import annotations

import importlib.util
import json
import sys
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend import data_migration
from backend.app import WEB_IMMUTABLE, WEB_NO_CACHE, create_app

ROOT = Path(__file__).resolve().parents[2]
CONTRACT: dict[str, Any] = json.loads((ROOT / "contracts" / "app-version.json").read_text(encoding="utf-8"))
INDEX = "<!doctype html><title>NavelStar</title><script type=module src=/assets/index-abc.js></script><div id=root></div>"
SCRIPT = "console.log('navelstar')"
ICON = "<svg xmlns='http://www.w3.org/2000/svg'/>"
VERSION = "20261113-abc1234"


def _web(tmp_path: Path) -> Path:
    web = tmp_path / "web"
    (web / "assets").mkdir(parents=True)
    (web / "index.html").write_text(INDEX, encoding="utf-8")
    (web / "assets" / "index-abc.js").write_text(SCRIPT, encoding="utf-8")
    (web / "favicon.svg").write_text(ICON, encoding="utf-8")
    return web


def _packaged(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """便携版的新布局：运行文件夹 `NavelStar/`（根上没有 VERSION，启动器把 NAVELSTAR_HOME 设成它），代码在 `versions/<版本>/app/`。"""
    root = tmp_path / "NavelStar"
    app_dir = root / "versions" / VERSION / "app"
    app_dir.mkdir(parents=True)
    (app_dir.parent / "VERSION").write_text(VERSION + "\n", encoding="utf-8")
    monkeypatch.setenv("NAVELSTAR_HOME", str(root))
    monkeypatch.setattr(data_migration, "_APP_DIR", app_dir)
    return root


# ---------------------------------------------------------------------------
# 判据 1：缓存
# ---------------------------------------------------------------------------


def test_each_kind_of_page_file_says_how_long_the_browser_may_keep_it(seeded: Path, tmp_path: Path) -> None:
    """index.html（`/`、`/index.html`、前端自己的路由）、其余文件（图标）每次都问；`assets/` 下的久存。`assets/` 下找不到的文件回的是
    index.html，照 index 那样每次都问——不能让一份 HTML 顶着「一年不变」进缓存。变异点：index.html 不带 no-cache（照旧只有 etag）。"""
    client = TestClient(create_app(seeded, web_dir=_web(tmp_path)))
    cases = {
        "/": (INDEX, WEB_NO_CACHE),
        "/index.html": (INDEX, WEB_NO_CACHE),
        "/some/unknown/page": (INDEX, WEB_NO_CACHE),
        "/assets/index-gone.js": (INDEX, WEB_NO_CACHE),
        "/assets/index-abc.js": (SCRIPT, WEB_IMMUTABLE),
        "/favicon.svg": (ICON, WEB_NO_CACHE),
    }
    for path, (body, cache) in cases.items():
        response = client.get(path)
        assert (response.status_code, response.text, response.headers["cache-control"]) == (200, body, cache), path
        assert "etag" in response.headers and "last-modified" in response.headers, path
        head = client.head(path)
        assert (head.status_code, head.headers["cache-control"]) == (200, cache), path
    assert (WEB_NO_CACHE, WEB_IMMUTABLE) == ("no-cache", "public, max-age=31536000, immutable")
    assert CONTRACT["cache"]["index"] == CONTRACT["cache"]["other"] == WEB_NO_CACHE and CONTRACT["cache"]["assets"] == WEB_IMMUTABLE
    # 接口照旧不带（只管页面那几样）。
    assert "cache-control" not in client.get("/api/app/version").headers


def test_a_page_the_browser_already_has_is_answered_304_and_a_changed_one_in_full(seeded: Path, tmp_path: Path) -> None:
    """no-cache 是「每次都问」，不是「每次都整份重下」：带着 etag（或 last-modified）来问，还是这一份就回 304、不带内容，回包照旧带
    Cache-Control 和 etag。页面换了（升级）：同一个 etag 来问，回整份新的。"""
    web = _web(tmp_path)
    client = TestClient(create_app(seeded, web_dir=web))
    for path in ("/", "/some/unknown/page", "/favicon.svg"):
        first = client.get(path)
        etag = first.headers["etag"]
        for headers in ({"If-None-Match": etag}, {"If-None-Match": f'"nope", W/{etag}'}, {"If-Modified-Since": first.headers["last-modified"]}):
            again = client.get(path, headers=headers)
            assert (again.status_code, again.content) == (304, b""), (path, headers)
            assert again.headers["cache-control"] == WEB_NO_CACHE and again.headers["etag"] == etag, (path, headers)
        assert client.get(path, headers={"If-None-Match": '"nope"'}).status_code == 200, path
    old = client.get("/")
    (web / "index.html").write_text(INDEX.replace("index-abc.js", "index-def456.js"), encoding="utf-8")
    fresh = client.get("/", headers={"If-None-Match": old.headers["etag"]})
    assert fresh.status_code == 200 and "index-def456.js" in fresh.text and fresh.headers["etag"] != old.headers["etag"]


# ---------------------------------------------------------------------------
# 判据 2：GET /app/version
# ---------------------------------------------------------------------------


def test_app_version_in_a_portable_build_is_the_version_folder_of_the_running_code(
    seeded: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """便携版新布局：运行文件夹根上没有 VERSION，版本号在 `versions/<版本>/VERSION`。页面在便携版里走 `/api` 前缀。
    变异点：照旧只看运行文件夹根上的 VERSION——local-41 的包里实测读出来是 dev。"""
    _packaged(tmp_path, monkeypatch)
    client = TestClient(create_app(seeded, web_dir=_web(tmp_path)))
    for path in ("/app/version", "/api/app/version"):
        response = client.get(path)
        assert response.status_code == 200 and response.json() == {"version": VERSION}, path
        assert set(response.json()) == set(CONTRACT["response"])
    assert data_migration.app_version() == VERSION
    # 老布局（app/ 直接在运行文件夹下）：VERSION 在根上。
    old = tmp_path / "Old"
    (old / "app").mkdir(parents=True)
    (old / "VERSION").write_text("20260929-0000000\n", encoding="utf-8")
    monkeypatch.setenv("NAVELSTAR_HOME", str(old))
    monkeypatch.setattr(data_migration, "_APP_DIR", old / "app")
    assert client.get("/app/version").json() == {"version": "20260929-0000000"}


def test_app_version_in_development_is_dev(seeded: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """开发：代码不在 `app/` 下（就是这一份仓库），运行文件夹里也没有 VERSION → `dev`。运行文件夹里有 VERSION（测试、旧的手搭布局）照读；空的算没有。"""
    assert data_migration._APP_DIR.name != "app"
    home = tmp_path / "home"
    home.mkdir()
    monkeypatch.setenv("NAVELSTAR_HOME", str(home))
    client = TestClient(create_app(seeded))
    assert client.get("/app/version").json() == {"version": "dev"}
    (home / "VERSION").write_text("  \n", encoding="utf-8")
    assert client.get("/app/version").json() == {"version": "dev"}
    (home / "VERSION").write_text("20261001-1111111\n", encoding="utf-8")
    assert client.get("/app/version").json() == {"version": "20261001-1111111"}


# ---------------------------------------------------------------------------
# 判据 3：页面自己知道是哪一版
# ---------------------------------------------------------------------------


def _build_module() -> Any:
    spec = importlib.util.spec_from_file_location("navelstar_packaging_build_stale", ROOT / "packaging" / "build.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


def test_the_packaged_page_is_built_knowing_its_version(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """构建前端那一下设 `VITE_APP_VERSION` = 这一包的版本号（同 VERSION），同源出界面照旧不设 `VITE_API_BASE`。不真跑 npm：记下命令和环境。"""
    build = _build_module()
    (tmp_path / "frontend" / "dist").mkdir(parents=True)
    (tmp_path / "frontend" / "dist" / "index.html").write_text(INDEX, encoding="utf-8")
    ran: list[tuple[list[str], dict[str, str]]] = []
    monkeypatch.setattr(build, "ROOT", tmp_path)
    monkeypatch.setattr(build, "tool", lambda name: name)
    monkeypatch.setattr(build, "run", lambda cmd, *, cwd=None, env=None: ran.append((cmd, dict(env or {}))))
    monkeypatch.setenv("VITE_API_BASE", "http://127.0.0.1:8000")
    assert build.build_web(npm_ci=False, build_version=VERSION) == tmp_path / "frontend" / "dist"
    [(cmd, env)] = ran
    assert cmd == ["npm", "run", "build"]
    assert env["VITE_APP_VERSION"] == VERSION and "VITE_API_BASE" not in env
    assert CONTRACT["pageVersion"]["env"] == "VITE_APP_VERSION"
