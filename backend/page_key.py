"""页面钥匙：网页用的那套接口只认网页（作者 11-26 定「挡」；设计 docs/ai-decide/design-mcp.md 原则 P1 最后一行、第十三节第 2 条；MCP 第一步 1a-2）。

本机上任何程序都能调网页用的接口（`request_source.LoopbackOnly` 只挡浏览器跨站）：外面的 AI 工具会跑命令，不走 MCP、`curl` 一下就能改书，我们的规矩全都
管不到它。这一道挡的是「看不懂乱搞」，不是存心破解（设计原话）：存心的话它能先装成浏览器去拿页面、再拿 cookie——那一步在它自己的记录里看得见。

- **钥匙**：存在这台电脑的全局设置里（`settings.page_key`，同 MCP 连接钥匙，CONTROL 11-26 定：重启不变——不然开发版 8000 一重载，作者开着的页面下一次存稿就
  被拒）。**只有浏览器打开页面、要发 cookie 那一下才生成、才写设置**；核钥匙只读（`settings.stored_page_key`）：被拒的请求、带开发钥匙的请求一字不碰设置文件
  （「被拒什么都不改」那几条测试比的是设置文件的字节）。还没生成过就没有哪一把 cookie 对得上，照拒。
- **发**：GET / HEAD 请求像浏览器发的（`Sec-Fetch-Site` 是 same-origin / none、带着 `Sec-Fetch-Mode`；这几个头浏览器自己带、页面里的脚本改不了）、手上没有对的
  cookie 时，回包里带上 `Set-Cookie`（HttpOnly、SameSite=Strict、Path=/）。页面一打开第一次 GET 就拿到了：便携版是页面本身那一下，开发版是经 vite 反代的头一个
  接口（cookie 不分端口）。前端不用改。
- **查**：写接口（POST / PUT / PATCH / DELETE）、会交出密钥的读接口（`GUARDED_READS`）不带对的 cookie → 403 `{"error": "page_key", "detail": REFUSED}`，书一字不动。
  `/mcp` 自己有连接钥匙，不归这一道。
- **写接口都要带自定义头**（`WRITE_HEADER`，单子 WRITEHEADER，作者 12-09 批；EXP-BATCH46 第 5 条只管了读原始字节的三条上传，这一单推到全部写接口）：
  经过这一道的写请求（页面钥匙、开发钥匙两条路都算）还要带 `X-NavelStar-Write` 头，没带 403 `{"error": "write_header"}`，路由、依赖都不进，书一字不动。
  cookie 挡得住别的网站，挡不住同一台机器上开在别的端口的网页（浏览器认它是同一个站点，`SameSite=Strict` 照带；`request_source.LoopbackOnly` 认任何
  端口的本机 Origin）；网页里的脚本跨源加自定义头要先过预检，后端不答预检就发不出来。没有请求体的写接口（删一样东西、撤回、恢复那一类）原来什么都
  挡不住它，收 JSON 的那些原来靠 FastAPI 的 `strict_content_type`（`test_harden_1103.py` 逐条钉着），现在统一靠这一个头。开发钥匙那一条也要带：e2e 的
  浏览器带的是开发钥匙（`playwright.config.ts` 的 `extraHTTPHeaders` 里**没有**这个头），这样它才验得到前端自己真带了。前端在 `api/writes.ts` 的
  `attempt` 和几处不经它的请求上带（`api/writeHeader.ts`）。被拒那一句和页面上「版本不对」那一条同一句（`frontend/src/staleVersion.ts` 的
  `STALE_PAGE_TEXT`）：会收到它的网页只有这一版之前就开着、没刷新的老页面，老页面把后端这一句原样摆在「没存上」那一条里。
- **开发钥匙**（`DEV_ENV`）：只给测试自己起的后端（e2e 的 world、pytest 里直接建的）：起服务时给了这个环境变量，带着同一串的 `X-NavelStar-Page-Key` 头也算。
  共用的开发版 8000 和便携版都不设它（CONTROL 11-26 定：设在起服务那条命令的环境里，同一个用户的程序 `ps eww` 就读得到），没设就没有这条路。
"""
from __future__ import annotations

import os
import secrets
from collections.abc import Awaitable, Callable
from http.cookies import CookieError, SimpleCookie
from typing import Any

COOKIE = "navelstar_page"
HEADER = b"x-navelstar-page-key"
DEV_ENV = "NAVELSTAR_DEV_PAGE_KEY"
WRITE_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})
GUARDED_READS = frozenset({"/settings/mcp", "/packages/export"})
"""会交出密钥的读接口：MCP 连接钥匙（`GET /settings/mcp`）；整本书的 zip，带模型设置时连这台电脑全部服务商档案和 API Key（`GET /packages/export`）。
全仓查过的别的读接口见 MCP1A2 报告那张表。"""
GUARDED_READ_PREFIXES = ("/data-migration/export/",)
"""带编号的那一种：数据迁移导出的下载（`GET /data-migration/export/{token}`，zip 里是全部书和设置、连服务商 Key）。编号要先 `POST /data-migration/export`
才有（POST 已经要钥匙），这里再加一道。"""
EXEMPT = frozenset({"/mcp"})
"""不归这一道的：MCP 入口自己查连接钥匙。"""
REFUSED = "这是网页用的接口；AI 工具请走 MCP（设置 · 在 AI 工具里连接）。"
WRITE_HEADER = b"x-navelstar-write"
"""写接口都要带的头（`X-NavelStar-Write`；值是什么不看，带了、不是空的就行）。三条上传原来的 `X-NavelStar-Upload` 并进来了，名字换成管全部写接口的这一个。"""
WRITE_REFUSED = "页面不是最新版本，请刷新页面。"
"""没带头时回包的 `detail`：同前端 `staleVersion.ts` 的 `STALE_PAGE_TEXT`。会收到它的网页只有升级前就开着的老页面，它把这一句原样摆在「没存上」那一条里。"""
BROWSER_SITES = frozenset({b"same-origin", b"none"})


def _path(scope: dict[str, Any]) -> str:
    """去掉 `/api` 前缀（便携版同源出页面时前端打 `/api/...`，`_StripApiPrefix` 在这一道里面才剥）、去掉末尾的斜杠。"""
    path = str(scope.get("path") or "/")
    if path == "/api" or path.startswith("/api/"):
        path = path[len("/api"):] or "/"
    return path.rstrip("/") or "/"


def _cookie(headers: dict[bytes, bytes]) -> str | None:
    raw = headers.get(b"cookie")
    if not raw:
        return None
    jar: SimpleCookie = SimpleCookie()
    try:
        jar.load(raw.decode("latin-1"))
    except CookieError:
        return None
    morsel = jar.get(COOKIE)
    return morsel.value if morsel is not None else None


def _same(given: str | None, expected: str | None) -> bool:
    return bool(given) and bool(expected) and secrets.compare_digest(str(given).encode(), str(expected).encode())


def _looks_like_a_browser(headers: dict[bytes, bytes]) -> bool:
    return headers.get(b"sec-fetch-site") in BROWSER_SITES and bool(headers.get(b"sec-fetch-mode"))


def guarded(method: str, path: str) -> bool:
    """这一下要不要页面钥匙。"""
    if path in EXEMPT:
        return False
    return method in WRITE_METHODS or (method in ("GET", "HEAD") and (path in GUARDED_READS or path.startswith(GUARDED_READ_PREFIXES)))


class PageKeyGate:
    """纯 ASGI 中间件（`create_app` 里排在 `LoopbackOnly` 里面一层：外来 Host / Origin 先被那一道拒）。`key_of` 交回现在的钥匙（`settings.page_key`）。"""

    def __init__(self, app: Any, key_of: Callable[[], str] | None = None, stored: Callable[[], str | None] | None = None) -> None:
        """`stored`：只读那一把（核钥匙用，不生成、不写，`settings.stored_page_key`）；`key_of`：没有就现生成存起来（只在给浏览器发 cookie 时用，
        `settings.page_key`）。被拒的请求、带开发钥匙的请求不碰设置文件。"""
        self.app = app
        if key_of is None or stored is None:
            from .settings import page_key, stored_page_key

            key_of = key_of or page_key
            stored = stored or stored_page_key
        self.key_of = key_of
        self.stored = stored
        self.known: str | None = None
        """上一次从设置里读到 / 生成的那一把：页面每一次 GET 都带着 cookie，对得上就不再读设置文件（不然每个请求一次线程 + 一次读文件）。对不上再重读
        一次，以读到的为准。设置里那一把被手改掉的话，这个进程里旧的那一把照认、重启才不认（页面钥匙没有「换一把」的功能，同 MCP 连接钥匙那样换要另做）。"""

    async def _matches(self, given: str) -> bool:
        import asyncio

        if self.known is not None and _same(given, self.known):
            return True
        self.known = await asyncio.to_thread(self.stored)
        return _same(given, self.known)

    async def __call__(self, scope: dict[str, Any], receive: Callable[[], Awaitable[Any]], send: Callable[[Any], Awaitable[None]]) -> None:
        if scope.get("type") != "http":
            await self.app(scope, receive, send)
            return
        import asyncio

        method = str(scope.get("method") or "GET").upper()
        path = _path(scope)
        headers = {key.lower(): value for key, value in scope.get("headers", [])}
        must = guarded(method, path)
        browser_get = method in ("GET", "HEAD") and _looks_like_a_browser(headers)
        if not must and not browser_get:
            await self.app(scope, receive, send)
            return
        dev = os.environ.get(DEV_ENV)
        dev_ok = _same(headers.get(HEADER, b"").decode("latin-1"), dev)
        given = _cookie(headers)
        cookie_ok = False
        if given is not None and not (must and dev_ok):  # 开发钥匙已经过了的写接口不用再核 cookie
            cookie_ok = await self._matches(given)
        if must and not (cookie_ok or dev_ok):
            from starlette.responses import JSONResponse

            await JSONResponse({"error": "page_key", "detail": REFUSED}, status_code=403)(scope, receive, send)
            return
        if must and method in WRITE_METHODS and not headers.get(WRITE_HEADER):
            from starlette.responses import JSONResponse

            await JSONResponse({"error": "write_header", "detail": WRITE_REFUSED}, status_code=403)(scope, receive, send)
            return
        if not browser_get or cookie_ok:
            await self.app(scope, receive, send)
            return
        key = await asyncio.to_thread(self.key_of)  # 浏览器打开页面、手上没有对的：这一下才生成（头一次）、存进设置
        self.known = key
        set_cookie = f"{COOKIE}={key}; Path=/; HttpOnly; SameSite=Strict".encode("latin-1")

        async def with_cookie(message: Any) -> None:
            if message.get("type") == "http.response.start":
                message = {**message, "headers": [*message.get("headers", []), (b"set-cookie", set_cookie)]}
            await send(message)

        await self.app(scope, receive, with_cookie)
