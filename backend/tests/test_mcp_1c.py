"""便携版关程序时开着外面的 AI 工具那条 GET /mcp 长连接（MCP 第一步 1c 查出来的，fe 代做后端，CONTROL 11-27 定；`launcher._sse_streams_exiting`）。

Claude Code、Gemini CLI 用的 TypeScript SDK 握手完就开一条 GET /mcp 等服务端推消息，这条流是 MCP SDK 经 sse-starlette 发的。便携版的 uvicorn 在
启动器的线程里跑（`launcher.Service`），停它是直接立 `should_exit`，sse-starlette 认不出来，流不收尾：`stop()` 等满 15 秒才放手，线程被丢下、
lifespan 收尾（关 MCP 会话管理器、停后台整理器）不跑。真包上的判据在 `packaging/smoke.py` 第 8 步（开着 /events 和 GET /mcp 停）。
"""
from __future__ import annotations

import json
import logging
import socket
import time
from pathlib import Path
from typing import Any

import httpx
import pytest
from sse_starlette.sse import AppStatus

from backend.app import create_app
from backend.launcher import Service
from backend.settings import mcp_key

PROTOCOL = "2025-06-18"


def _serve(app: Any) -> tuple[Service, str]:
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    sock.listen()
    service = Service(app, sock)
    service.start()
    deadline = time.monotonic() + 20
    while not service.server.started:
        assert service.alive() and time.monotonic() < deadline, "uvicorn 没起来"
        time.sleep(0.05)
    return service, f"http://127.0.0.1:{sock.getsockname()[1]}"


def _handshake(client: httpx.Client, key: str) -> dict[str, str]:
    """照 MCP 的 HTTP 传法握手（同外面的工具）；交回之后每一下都带的那几个头。"""
    headers = {"Authorization": f"Bearer {key}", "Accept": "application/json, text/event-stream", "Content-Type": "application/json"}
    hello = client.post("/mcp", headers=headers, json={
        "jsonrpc": "2.0", "id": 1, "method": "initialize",
        "params": {"protocolVersion": PROTOCOL, "capabilities": {}, "clientInfo": {"name": "claude-code", "version": "1c"}},
    })
    assert hello.status_code == 200, hello.text
    data = next(line[5:].strip() for line in hello.text.splitlines() if line.startswith("data:"))
    session = {
        "Authorization": f"Bearer {key}", "Mcp-Session-Id": hello.headers["mcp-session-id"],
        "MCP-Protocol-Version": json.loads(data)["result"]["protocolVersion"],
    }
    initialized = client.post(
        "/mcp", headers={**session, "Accept": "application/json, text/event-stream", "Content-Type": "application/json"},
        json={"jsonrpc": "2.0", "method": "notifications/initialized"},
    )
    assert initialized.status_code == 202, initialized.text
    return session


def _drained_by_the_server(lines: Any) -> None:
    """剩下的读完：是服务端把流收了（读得完），不是一直开着读到超时。迭代器要留在调用的那一头——丢了它，httpx 回收时把连接关掉，等于客户端先走了。"""
    try:
        for _ in lines:
            pass
    except httpx.RemoteProtocolError:
        pass


def test_the_portable_launcher_stops_with_get_mcp_and_events_open_and_runs_the_lifespan_shutdown(
    seeded: Path, caplog: pytest.LogCaptureFixture,
) -> None:
    caplog.set_level(logging.INFO, logger="uvicorn.error")
    app = create_app(seeded)
    service, base = _serve(app)
    try:
        assert app.state.mcp.session_manager is not None  # lifespan 起了 MCP 会话管理器
        with httpx.Client(base_url=base, timeout=10, trust_env=False) as client:
            session = _handshake(client, mcp_key())
            with client.stream("GET", "/mcp", headers={**session, "Accept": "text/event-stream"}) as mcp_stream, \
                    client.stream("GET", "/events") as events_stream:
                assert mcp_stream.status_code == 200
                assert mcp_stream.headers["content-type"].startswith("text/event-stream")
                mcp_lines = mcp_stream.iter_lines()
                events_lines = events_stream.iter_lines()
                assert next(line for line in events_lines if line.startswith("event: ")) == "event: ready"
                started = time.monotonic()
                service.stop(timeout=8)
                elapsed = time.monotonic() - started
                assert not service.alive(), "开着 GET /mcp 和 /events 关便携版，uvicorn 8 秒没停（sse-starlette 的流没收尾）"
                assert elapsed < 5, f"停了 {elapsed:.1f} 秒"
                _drained_by_the_server(mcp_lines)
                _drained_by_the_server(events_lines)
        # lifespan 收尾跑了：uvicorn 那一句、MCP 会话管理器关了。线程被丢下的话这两样都不会有。
        assert "Application shutdown complete." in caplog.messages
        assert app.state.mcp.session_manager is None
        # 那个全局 join 完放回去了：进程里以后起的服务（pytest 里下一条用例）不受牵连。
        assert AppStatus.should_exit is False
    finally:
        service.stop(timeout=1)
