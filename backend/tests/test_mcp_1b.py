"""MCP 第一步 1b 页面那一半要的三处后台（fe 代做后端，CONTROL 11-26 定；设计 docs/ai-decide/design-mcp.md 第一节、4.3、原则 P2）。

- 对话来源：`GET /agent/threads` 每一行、`GET /agent/threads/{id}` 带 `source`（外面的 AI 工具开的对话带客户端名字和版本，网页里开的是 null）——页面靠它标「来自 …」、
  把输入框换成只读那一句；
- `GET /agent/mcp-refused`：外面的工具没开轮就调的那本账（`mcp_refused`），「协作对话管理」里看；
- `GET /settings/mcp` / `POST /settings/mcp/key` 多 `url`（照这一次请求进来的监听地址拼）、`dataDir`（设置所在的文件夹），设置页照它生成各家的连接命令和权限配置。

外面那一路照旧拿官方 SDK 的客户端在内存里打（`test_mcp._run`）。
"""
from __future__ import annotations

import os
import signal
import site
import socket
import subprocess
import sys
import time
from pathlib import Path
from typing import Any

import httpx
import pytest
from fastapi.testclient import TestClient
from mcp import Client

from backend import collab, mcp_text
from backend import events as events_module
from backend.app import create_app
from backend.settings import user_settings_path

from .test_mcp import CHAPTER, _call, _run, _start


@pytest.fixture
def app(seeded: Path) -> Any:
    return create_app(seeded)


def test_external_threads_carry_their_source_and_web_threads_do_not(app: Any, seeded: Path) -> None:
    collab.save_round(seeded, thread_id="web-1", round_id="r1", focus={}, user_message="网页里说的一句", context_text="", messages=[], tool_calls=[])

    async def body(client: Client) -> Any:
        return await _start(client, "把第3章收一收")

    started, _ = _run(app, body, client_name="claude-code")
    external = started["conversation"]
    client = TestClient(app)
    rows = {row["threadId"]: row for row in client.get("/agent/threads").json()}
    assert rows[external]["source"] == {"clientName": "Claude Code", "clientVersion": "9.9"}
    assert rows["web-1"]["source"] is None
    assert client.get(f"/agent/threads/{external}").json()["source"] == {"clientName": "Claude Code", "clientVersion": "9.9"}
    assert client.get("/agent/threads/web-1").json()["source"] is None


def test_the_refused_ledger_lists_calls_made_without_a_turn_newest_first(app: Any, seeded: Path) -> None:
    client = TestClient(app)
    assert client.get("/agent/mcp-refused").json() == []

    async def body(client: Client) -> Any:
        await _call(client, "read_chapter", chapter_id=CHAPTER)
        await _call(client, "list_chapters", turn="nope")

    _run(app, body, client_name="claude-code")
    listed = client.get("/agent/mcp-refused").json()
    assert [(one["toolName"], one["why"], one["clientName"]) for one in listed] == [
        ("list_chapters", mcp_text.TURN_GONE, "Claude Code"), ("read_chapter", mcp_text.NO_TURN, "Claude Code")]
    assert listed[1]["arguments"] == {"chapter_id": CHAPTER}
    assert all(one["at"] for one in listed)


def test_settings_mcp_gives_the_whole_address_and_the_settings_folder(app: Any) -> None:
    # 地址照这一次请求进来的那个监听地址拼：开发版页面在 5174、经 vite 反代进来，后台看到的仍是自己那个端口（这里 TestClient 装成 127.0.0.1:8123）。
    with TestClient(app, base_url="http://127.0.0.1:8123") as client:
        got = client.get("/settings/mcp").json()
        assert got["url"] == "http://127.0.0.1:8123/mcp"
        assert got["path"] == "/mcp"
        assert got["dataDir"] == str(user_settings_path().parent.resolve())
        assert got["confirmElicit"] is False
        rotated = client.post("/settings/mcp/key").json()
        assert rotated["key"] != got["key"]
        assert (rotated["url"], rotated["dataDir"], rotated["confirmElicit"]) == (got["url"], got["dataDir"], False)


# ---------------------------------------------------------------------------------------------------------------------------------------
# 开着的推送流不挡 uvicorn 退出（MCP 第一步 1b 门槛 @bd9430e 红 5 条查出来的，fe 代做后端，CONTROL 11-27 定；`events._hook_server_exit` / `server_exiting`）。
# 退出的三条路各起一次真的 uvicorn：命令行起的收 SIGTERM（同 `stopBackend()`）、命令行 `--reload` 改一个文件（同开发版 8000）、便携版启动器线程里起的
# `Service.stop()`。信号那两条起子进程：uvicorn 只在主线程里装信号处理。
# ---------------------------------------------------------------------------------------------------------------------------------------

REPO = Path(__file__).resolve().parents[2]


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return int(sock.getsockname()[1])


def _spawn(tmp_path: Path, *extra: str) -> tuple[subprocess.Popen[bytes], str, Path]:
    """照开发版 8000 那条命令起一个 uvicorn（`python -m uvicorn backend.app:app`），设置、运行文件夹、作品、HOME 都隔离到 `tmp_path`（同 e2e 的 world）；
    输出落到 `tmp_path/uvicorn.log`（红的时候附上）；等它答得上 `GET /work/revision`。"""
    port = _free_port()
    home = tmp_path / "home"
    home.mkdir()
    env = {
        **os.environ,
        "HOME": str(home),
        "NAVELSTAR_CONFIG_HOME": str(tmp_path / "config"),
        "NAVELSTAR_HOME": str(tmp_path / "run"),
        "NAVELSTAR_WORKS_HOME": str(tmp_path / "run" / "data"),
        "NAVELSTAR_BUILTIN_SKILLS": str(tmp_path / "builtin-skills"),
        # 隔离了 HOME，用户那一层装的库要另外指回去（memory：隔离 HOME 起 uvicorn 要带 PYTHONUSERBASE）。
        "PYTHONUSERBASE": site.getuserbase(),
        "NO_PROXY": "127.0.0.1,localhost",
    }
    for name in ("HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy"):
        env.pop(name, None)
    log = tmp_path / "uvicorn.log"
    with log.open("wb") as out:
        proc = subprocess.Popen(
            [sys.executable, "-m", "uvicorn", "backend.app:app", "--host", "127.0.0.1", "--port", str(port), *extra],
            cwd=REPO, env=env, stdout=out, stderr=subprocess.STDOUT, start_new_session=True,
        )
    base = f"http://127.0.0.1:{port}"
    deadline = time.monotonic() + 60
    while True:
        assert proc.poll() is None, f"uvicorn 没起来就退出了：\n{_log_tail(log)}"
        try:
            if httpx.get(f"{base}/work/revision", timeout=1, trust_env=False).status_code < 500:
                return proc, base, log
        except httpx.HTTPError:
            pass
        assert time.monotonic() < deadline, f"uvicorn 60 秒没起来：\n{_log_tail(log)}"
        time.sleep(0.2)


def _log_tail(log: Path) -> str:
    return "\n".join(log.read_text(encoding="utf-8", errors="replace").splitlines()[-30:])


def _kill(proc: subprocess.Popen[bytes]) -> None:
    if proc.poll() is None:
        try:
            os.killpg(proc.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        proc.wait(timeout=10)


def _ready(lines: Any) -> None:
    """读到 `ready`。迭代器要留在调用的那一头：丢了它，httpx 回收时把没读完的连接关掉——等于页面先走了，uvicorn 就不用等，测的那一下测不到（11-27
    SIGTERM 那条拿掉钩子照样绿，就是这个）。"""
    assert next(line for line in lines if line.startswith("event: ")) == "event: ready"


def _drained_by_the_server(lines: Any) -> None:
    """剩下的读完：是服务端把流收了（读得完），不是一直开着读到超时。"""
    try:
        for _ in lines:
            pass
    except httpx.RemoteProtocolError:
        pass


def test_the_exit_hook_sits_on_uvicorns_main_loop_tick() -> None:
    # 钉住钩子挂在哪：uvicorn 主循环每一拍现查的 `Server.on_tick`。哪天 uvicorn 改了名字 / 换了办法，这一条和下面三条会红，不会悄悄失效。
    from uvicorn.server import Server

    assert events_module.HOOKED is True
    assert getattr(Server.on_tick, "_navelstar_events_hook", False) is True
    assert events_module._hook_server_exit() is True  # 再挂一次不叠
    assert getattr(Server.on_tick, "_navelstar_events_hook", False) is True


def test_an_open_events_stream_does_not_hold_up_sigterm(tmp_path: Path) -> None:
    proc, base, log = _spawn(tmp_path)
    try:
        with httpx.Client(base_url=base, timeout=15, trust_env=False) as client, client.stream("GET", "/events") as response:
            assert response.status_code == 200
            lines = response.iter_lines()
            _ready(lines)
            started = time.monotonic()
            proc.send_signal(signal.SIGTERM)
            try:
                proc.wait(timeout=8)
            except subprocess.TimeoutExpired:
                raise AssertionError(f"连着 /events 时发 SIGTERM，8 秒没退出（推送流挡住了 uvicorn 退出）：\n{_log_tail(log)}") from None
            assert time.monotonic() - started < 5
            _drained_by_the_server(lines)
    finally:
        _kill(proc)


def test_reload_does_not_hang_on_an_open_events_stream(tmp_path: Path) -> None:
    # 开发版 8000 是 `--reload` 起的：改一个盯着的文件，重载器给旧进程发 SIGTERM、等它退出再起新的。连着 /events 时旧进程要能退出，重载不卡。
    # 这条路 uvicorn 是装完信号处理才导入 app 的——~~包 `Server.handle_exit`~~ 在这里红过（11-27），命令行不带 `--reload` 的那条反倒是绿的。
    watched = tmp_path / "watched"
    watched.mkdir()
    (watched / "touch.py").write_text("X = 1\n", encoding="utf-8")
    proc, base, log = _spawn(tmp_path, "--reload", "--reload-dir", str(watched))
    try:
        with httpx.Client(base_url=base, timeout=12, trust_env=False) as client, client.stream("GET", "/events") as response:
            lines = response.iter_lines()
            _ready(lines)
            # 每秒改一次，直到重载器说看见了，再从那一刻量旧进程收不收得掉。~~睡 1 秒、只改一次、从改的那一刻算~~：机器忙时 macOS 的文件变动通知会晚
            # 好几秒，甚至丢掉（CONTROL 12-24 只拿 watchfiles 量：旁边在猛写小文件时 16 次改动有 8 次等 40 秒都没到，外接盘、系统盘一样），重载器没去叫
            # 旧进程退出，这里却报「旧进程没把推送流收掉」（SETPOINT 那一轮门槛红的就是这个）。
            # 从连上之后数起：刚建 `touch.py` 那一下的通知也会晚到，连上之前就可能先重载过一次。
            def reloads() -> int:
                return log.read_text(encoding="utf-8", errors="replace").count("Reloading")

            before = reloads()
            deadline = time.monotonic() + 60
            count = 1
            while reloads() == before:
                assert time.monotonic() < deadline, f"改了 {count - 1} 次盯着的文件，重载器 60 秒都没看见（不是推送流的事）：\n{_log_tail(log)}"
                count += 1
                (watched / "touch.py").write_text(f"X = {count}\n", encoding="utf-8")
                time.sleep(1)
            started = time.monotonic()
            try:
                _drained_by_the_server(lines)  # 旧进程收尾时把这条流收掉；收不掉的话只剩心跳（15 秒一次），读到 12 秒超时
            except httpx.ReadTimeout:
                raise AssertionError(f"改了盯着的文件，旧进程没把推送流收掉（重载卡在等这条流）：\n{_log_tail(log)}") from None
            assert time.monotonic() - started < 10
        # 新进程起来了：再连一次照样有 ready；日志里是重载了一次，不是整个停了。
        deadline = time.monotonic() + 60
        while True:
            try:
                with httpx.Client(base_url=base, timeout=5, trust_env=False) as client, client.stream("GET", "/events") as response:
                    again = response.iter_lines()
                    _ready(again)
                    break
            except (httpx.HTTPError, StopIteration):
                assert time.monotonic() < deadline, f"重载以后 60 秒没起回来：\n{_log_tail(log)}"
                time.sleep(0.3)
        assert "Reloading" in log.read_text(encoding="utf-8", errors="replace"), _log_tail(log)
        assert proc.poll() is None
    finally:
        _kill(proc)


def test_the_portable_launcher_stops_with_a_stream_open_and_other_servers_keep_theirs(
    app: Any, seeded: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    # 便携版启动器（`launcher.Service`）在线程里起 uvicorn，关程序是直接立 `should_exit`，不经过信号。按循环记的：同一个进程里另起的 uvicorn，流照旧开着。
    from backend.launcher import Service

    monkeypatch.setattr(events_module, "HEARTBEAT_SECONDS", 0.3)

    def serve(target: Any) -> tuple[Service, str]:
        sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
        sock.bind(("127.0.0.1", 0))
        sock.listen()
        service = Service(target, sock)
        service.start()
        deadline = time.monotonic() + 20
        while not service.server.started:
            assert service.alive() and time.monotonic() < deadline, "uvicorn 没起来"
            time.sleep(0.05)
        return service, f"http://127.0.0.1:{sock.getsockname()[1]}"

    first, first_base = serve(app)
    other, other_base = serve(create_app(seeded))
    try:
        with httpx.Client(base_url=first_base, timeout=10, trust_env=False) as client, client.stream("GET", "/events") as response:
            first_lines = response.iter_lines()
            _ready(first_lines)
            started = time.monotonic()
            first.stop(timeout=8)
            assert not first.alive(), "连着 /events 时关便携版，uvicorn 8 秒没停（推送流挡住了）"
            assert time.monotonic() - started < 5
            _drained_by_the_server(first_lines)
        with httpx.Client(base_url=other_base, timeout=10, trust_env=False) as client, client.stream("GET", "/events") as response:
            lines = response.iter_lines()
            _ready(lines)
            assert next(line for line in lines if line.startswith(":")) == ": ping"  # 没被一起收掉：照旧发心跳
    finally:
        other.stop(timeout=8)
        first.stop(timeout=1)
