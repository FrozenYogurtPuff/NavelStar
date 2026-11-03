"""只答本机来的请求（单子 EXP-SEC1，作者 11-03 批）：`create_app` 最后一个 add 的纯 ASGI 中间件，排在 `_StripApiPrefix` 外面——接口、
同源出的静态页面、404 都先过它；被拒的不进任何路由、不跑任何依赖。

~~谁来都答~~：外来 Host 的读照回整本书（DNS 重绑定以后对方网页等于同源，能取走全部书和服务商 Key），外来 Origin 的写照做
（任意网页发一个 text/plain 的 POST 就能把开着的书整本换掉）；10-30 起便携版端口固定，对方不用扫。三道，按顺序：

1. Host 的主机名（去掉端口）只认 `127.0.0.1` / `localhost` / `::1` / `testserver`（TestClient），整名相等；没带、带了两个也拒。
   400 `untrusted_host`。~~Starlette 的 `TrustedHostMiddleware`~~：1.6.0 是 `headers.get("host","").split(":")[0]`，`[::1]:8000`
   切出来是 `[`，IPv6 这里按方括号自己拆。
2. 带了 Origin 就必须是 `http(s)://` + 上面三个回环名之一（端口随意）；`null` 也拒。不带的照常放行（启动器探活、e2e 里 node /
   python 直接打、curl）。所有方法都查（CONTROL 定）：有的 GET 当场干活，跨域的 CORS GET 会带 Origin；同源的 GET 浏览器要么
   不带、要么带的就是回环。403 `untrusted_origin`。
3. `Sec-Fetch-Site: cross-site` 一律拒（所有方法）：`<img src>`、no-cors 的 GET 不带 Origin，现代浏览器都带这个头。
   `same-origin` / `same-site` / `none` / 不带照常。代价：从别的网站上点链接打开本机页面会被拒（启动器 `webbrowser.open` 是 `none`）。
   403 `untrusted_origin`。

回包体只有那一格 `error`：不带路径、不带书的任何东西。开发那一对过得去：vite 反代 `changeOrigin: true`，到后端时 Host 是
`127.0.0.1:8000`、Origin 是 `http://127.0.0.1:5174`（或 `localhost`）。
"""

from __future__ import annotations

import re
from typing import Any

from starlette.responses import JSONResponse

LOOPBACK_NAMES = frozenset({"127.0.0.1", "localhost", "::1"})
# `testserver`：TestClient 缺省的 Host。只进 Host 这一道，Origin 不认它。
_TRUSTED_HOST_NAMES = LOOPBACK_NAMES | {"testserver"}
_PORT = re.compile(r"[0-9]{1,5}")
# Origin 只有「scheme://host[:port]」三段，没有路径、没有 userinfo；IPv6 带方括号。
_ORIGIN = re.compile(r"(?:http|https)://(\[[^\[\]/]*\]|[^\[\]/:@?#]+)(?::[0-9]{1,5})?")


def host_name(value: str) -> str | None:
    """Host 头里的主机名（小写、去掉端口；IPv6 去掉方括号）。拆不出来回 ``None``：`[::1`、`a:b:c`、端口不是数字。"""
    if value.startswith("["):
        end = value.find("]")
        if end < 0:
            return None
        name, rest = value[1:end], value[end + 1:]
    else:
        name, colon, port = value.partition(":")
        rest = colon + port
    if rest and not (rest.startswith(":") and _PORT.fullmatch(rest[1:])):
        return None
    return name.lower()


def loopback_origin(value: str) -> bool:
    """Origin 是 `http(s)://` + 回环名（端口随意）。`null`、`http://127.0.0.1.evil.com`、`http://localhost.evil.com` 都不是。"""
    matched = _ORIGIN.fullmatch(value.strip().lower())
    if matched is None:
        return False
    name = matched.group(1)
    if name.startswith("["):
        name = name[1:-1]
    return name in LOOPBACK_NAMES


def _values(headers: list[tuple[bytes, bytes]], key: bytes) -> list[str]:
    return [value.decode("latin-1") for name, value in headers if name.lower() == key]


def refusal(headers: list[tuple[bytes, bytes]]) -> tuple[int, str] | None:
    """三道按顺序看；过得去回 ``None``，过不去回（状态码，`error`）。"""
    hosts = _values(headers, b"host")
    if len(hosts) != 1 or host_name(hosts[0].strip()) not in _TRUSTED_HOST_NAMES:
        return 400, "untrusted_host"
    origins = _values(headers, b"origin")
    if len(origins) > 1 or (origins and not loopback_origin(origins[0])):
        return 403, "untrusted_origin"
    if any(site.strip().lower() == "cross-site" for site in _values(headers, b"sec-fetch-site")):
        return 403, "untrusted_origin"
    return None


class LoopbackOnly:
    """见模块说明。纯 ASGI：流式回答照样过；lifespan 不看。"""

    def __init__(self, app: Any) -> None:
        self.app = app

    async def __call__(self, scope: Any, receive: Any, send: Any) -> None:
        if scope["type"] in {"http", "websocket"}:
            refused = refusal(list(scope.get("headers") or []))
            if refused is not None:
                if scope["type"] == "websocket":
                    # 握手之前关掉，服务器回 403；今天没有 websocket 路由，这一支是给以后加的那条留的门。
                    await send({"type": "websocket.close", "code": 1008})
                    return
                status, error = refused
                await JSONResponse(status_code=status, content={"error": error})(scope, receive, send)
                return
        await self.app(scope, receive, send)
