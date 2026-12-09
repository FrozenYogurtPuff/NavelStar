"""写接口都要带自定义头（单子 WRITEHEADER，作者 12-09 批；`backend/page_key.py` 的 `WRITE_HEADER`）。

经过页面钥匙这一道的写请求（POST / PUT / PATCH / DELETE；页面钥匙的 cookie、开发钥匙两条路都算）没带 `X-NavelStar-Write` 就 403 `write_header`，
路由和依赖之前就拒，什么都不改。写接口**从 `create_app()` 的路由表现枚举**，不手写名单：以后新加的写接口自动在这里。不归这一道的只有 `/mcp`
（它自己查连接钥匙），名单写死在这里（`NOT_THIS_GATE`），`page_key.EXEMPT` 多放一条写接口，这里会红。
"""

from __future__ import annotations

import os
import re
from collections.abc import Awaitable, Callable
from pathlib import Path
from typing import Any

from fastapi import FastAPI
from fastapi.testclient import TestClient
from starlette.middleware import Middleware
from starlette.responses import PlainTextResponse

from backend.app import create_app
from backend.page_key import COOKIE, DEV_ENV, HEADER, WRITE_HEADER, WRITE_REFUSED, PageKeyGate
from backend.storage import create_package

WRITE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}
NOT_THIS_GATE = {"/mcp"}
"""不归这一道的写接口（报告里那张豁免清单）：MCP 入口自己查连接钥匙。"""
REFUSED = {"error": "write_header", "detail": WRITE_REFUSED}
PAST = 299
"""走过了这一道：插在 `PageKeyGate` 里面一层的 `_PastTheGate` 回的状态码（不是哪一条路由会回的数）。"""


def _write_routes(app: FastAPI) -> list[tuple[str, str]]:
    """路由表里每一条写接口（方法, 路径模板）：`APIRoute` 和 Starlette 自己的 `Route`（`/mcp`）都算，有 `methods` 的都看。"""
    return sorted(
        (method, str(getattr(route, "path", "")))
        for route in app.routes
        for method in set(getattr(route, "methods", None) or ()) & WRITE_METHODS
    )


def _concrete(path: str) -> str:
    return re.sub(r"\{[^}]+\}", "x", path)


class _PastTheGate:
    """插在 `PageKeyGate` 里面一层：请求走到这里就是过了页面钥匙那一道。记下来、回 `PAST`，不往里走——路由、依赖一个都不跑，书一字不动。"""

    def __init__(self, app: Any, seen: list[tuple[str, str]]) -> None:
        self.app = app
        self.seen = seen

    async def __call__(self, scope: dict[str, Any], receive: Callable[[], Awaitable[Any]], send: Callable[[Any], Awaitable[None]]) -> None:
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return
        self.seen.append((str(scope["method"]), str(scope["path"])))
        await PlainTextResponse("past the page-key gate", status_code=PAST)(scope, receive, send)


def _stopped_right_behind_the_gate(app: FastAPI) -> list[tuple[str, str]]:
    """在 `PageKeyGate` 里面一层插一个 `_PastTheGate`，交回它记下的那一份。`user_middleware` 排在前面的在外层（`add_middleware` 往 0 插）。"""
    seen: list[tuple[str, str]] = []
    gate = next(index for index, middleware in enumerate(app.user_middleware) if middleware.cls is PageKeyGate)
    app.user_middleware.insert(gate + 1, Middleware(_PastTheGate, seen=seen))
    return seen


def _tree(root: Path) -> dict[str, tuple[int, int]]:
    """一个文件夹底下的全部东西：相对路径 → (大小, 修改时间纳秒)；文件夹大小记 -1。多一个、少一个、哪个被改过都看得出来。"""
    return {
        str(path.relative_to(root)): (-1 if path.is_dir() else path.stat().st_size, path.stat().st_mtime_ns)
        for path in sorted(root.rglob("*"))
    }


def test_every_write_route_needs_the_header_and_gets_past_the_gate_with_it() -> None:
    """每一条写接口（除了 `NOT_THIS_GATE`）× 两种钥匙（开发钥匙的头、页面钥匙的 cookie）× 带不带 `/api` 前缀（便携版同源出页面时前端打 `/api/...`）：
    不带这个头 → 403 `write_header`、没走过这一道；带上 → 走过这一道（后面的路由、依赖由 `_PastTheGate` 截住不跑）。`NOT_THIS_GATE` 那几条不带也走得过。"""
    from backend.settings import page_key

    app = create_app()
    routes = _write_routes(app)
    assert len(routes) > 150  # bf78430 上 155 条：APIRoute 153 条（收 JSON 的 98 条、没有请求体的 55 条）+ `/mcp` 的 POST、DELETE
    assert sum(1 for method, path in routes if path == "/mcp") == 2
    seen = _stopped_right_behind_the_gate(app)
    client = TestClient(app)
    client.bare = True  # type: ignore[attr-defined]  # 不让 conftest 自动加钥匙和这个头
    keys = {
        "开发钥匙": {HEADER.decode("latin-1"): os.environ[DEV_ENV]},
        "页面钥匙": {"Cookie": f"{COOKIE}={page_key()}"},
    }
    wrong: list[tuple[str, str, str, str, int, str]] = []
    for method, template in routes:
        for prefix in ("", "/api"):
            url = prefix + _concrete(template)
            for name, key in keys.items():
                for with_header in (False, True):
                    seen.clear()
                    headers = {**key, WRITE_HEADER.decode("latin-1"): "1"} if with_header else key
                    response = client.request(method, url, headers=headers)
                    passed = response.status_code == PAST and seen == [(method, url)]
                    if template in NOT_THIS_GATE or with_header:
                        ok = passed
                    else:
                        ok = response.status_code == 403 and response.json() == REFUSED and seen == []
                    if not ok:
                        wrong.append((method, url, name, "带头" if with_header else "不带头", response.status_code, response.text[:120]))
    assert wrong == []


def test_a_refused_write_changes_nothing_on_the_real_app(tmp_path: Path) -> None:
    """同上那一张表，打真的 app（没有截在后面的那一层）：每一条不带这个头都 403，作品文件夹、全局设置、运行文件夹里一个文件都没动。"""
    works = Path(os.environ["NAVELSTAR_WORKS_HOME"])
    works.mkdir(parents=True, exist_ok=True)
    book = works / "书.navelstar"
    create_package(book, {"title": "书"})
    watched = [works, Path(os.environ["NAVELSTAR_CONFIG_HOME"]), Path(os.environ["NAVELSTAR_HOME"])]
    for folder in watched:
        folder.mkdir(parents=True, exist_ok=True)
    app = create_app(default_package=book)
    client = TestClient(app)
    client.bare = True  # type: ignore[attr-defined]
    key_only = {HEADER.decode("latin-1"): os.environ[DEV_ENV]}
    before = [_tree(folder) for folder in watched]
    gated = [(method, path) for method, path in _write_routes(app) if path not in NOT_THIS_GATE]
    assert len(gated) > 150
    wrong = []
    for method, template in gated:
        response = client.request(method, _concrete(template), headers=key_only)
        if response.status_code != 403 or response.json() != REFUSED:
            wrong.append((method, template, response.status_code, response.text[:120]))
    assert wrong == []
    assert [_tree(folder) for folder in watched] == before


def test_the_refusal_says_the_same_sentence_as_the_stale_page_notice() -> None:
    """被拒那一句和前端「页面不是最新版本」那一条（`frontend/src/staleVersion.ts` 的 `STALE_PAGE_TEXT`）一字不差：会收到它的只有升级前就开着的老页面，
    老页面把这一句原样摆在「没存上」那一条里，作者看到的和版本不对时顶上那一条是同一句话。哪边改了字，这里红。"""
    source = (Path(__file__).resolve().parents[2] / "frontend" / "src" / "staleVersion.ts").read_text(encoding="utf-8")
    found = re.search(r'export const STALE_PAGE_TEXT = "([^"]+)";', source)
    assert found is not None
    assert found.group(1) == WRITE_REFUSED
