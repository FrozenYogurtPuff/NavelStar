"""Windows 解压即用版的启动器：起服务、开一个独立窗口，关窗口就退出（作者 09-29）。

    runtime\\python\\pythonw.exe -m backend.launcher --home <运行文件夹>

书、设置（含 AI 密钥）、窗口配置、日志、临时文件都在 ``<运行文件夹>/data`` 下，不写用户目录。

- 端口：绑 127.0.0.1:0 让系统给一个空闲的，同一个套接字直接交给 uvicorn（没有「挑完端口又被人占了」的空档）。
- 窗口：先找 Edge，再找 Chrome，用 ``--app`` 开独立窗口、窗口配置放 ``data/.window``；等这个浏览器进程退出 =
  作者关了窗口 → 停服务 → 启动器退出。两个都没有就用默认浏览器打开，``IDLE_SECONDS`` 没有请求就自己退出。
- 单实例：``data/.running.json`` 记 pid 和端口；再双击时那个还活着、也答话，就只再开一个窗口。
- ``--no-window``：只起服务（给自动打包的冒烟测试用），收到终止信号退出。
"""
from __future__ import annotations

import argparse
import json
import logging
import logging.handlers
import os
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
import webbrowser
from collections.abc import Mapping
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

LOG = logging.getLogger("navelstar.launcher")

RUNNING_FILE = ".running.json"
WINDOW_PROFILE = ".window"
READY_TIMEOUT = 60.0
# 用默认浏览器开的时候看不见窗口什么时候关。前端开着时不定时发请求（协作栏是事件驱动刷新），
# 所以这个时长要比「作者只是在读」长得多。
IDLE_SECONDS = 2 * 60 * 60
# 独立窗口的进程这么快就退出，当它是把窗口交给了已经在跑的浏览器（同一个窗口配置），窗口其实还开着。
HANDOFF_SECONDS = 5.0

EDGE = ("msedge.exe", ("Microsoft", "Edge", "Application", "msedge.exe"))
CHROME = ("chrome.exe", ("Google", "Chrome", "Application", "chrome.exe"))

stop_requested = threading.Event()


class LaunchError(RuntimeError):
    """启动失败，要告诉作者的那种。"""


# --------------------------------------------------------------------------- 运行文件夹


def data_dir(home: Path) -> Path:
    return home / "data"


def prepare_environment(home: Path) -> Path:
    """设 NAVELSTAR_HOME；去掉会把设置、书引到别处的变量；临时目录指到 data/tmp 并清空。"""
    os.environ["NAVELSTAR_HOME"] = str(home)
    for name in ("NAVELSTAR_CONFIG_HOME", "NAVELSTAR_WORKS_HOME"):
        os.environ.pop(name, None)
    tmp = data_dir(home) / "tmp"
    shutil.rmtree(tmp, ignore_errors=True)
    tmp.mkdir(parents=True, exist_ok=True)
    for name in ("TMP", "TEMP", "TMPDIR"):
        os.environ[name] = str(tmp)
    tempfile.tempdir = str(tmp)
    return tmp


def start_logging(home: Path) -> logging.Handler:
    logs = data_dir(home) / "logs"
    logs.mkdir(parents=True, exist_ok=True)
    handler = logging.handlers.RotatingFileHandler(
        logs / "navelstar.log", maxBytes=1_000_000, backupCount=3, encoding="utf-8",
    )
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
    root = logging.getLogger()
    root.addHandler(handler)
    if root.level == logging.NOTSET or root.level > logging.INFO:
        root.setLevel(logging.INFO)
    return handler


def stop_logging(handler: logging.Handler) -> None:
    logging.getLogger().removeHandler(handler)
    handler.close()


# --------------------------------------------------------------------------- 单实例


def running_path(home: Path) -> Path:
    return data_dir(home) / RUNNING_FILE


def read_running(home: Path) -> dict[str, Any] | None:
    try:
        record = json.loads(running_path(home).read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return record if isinstance(record, dict) else None


def write_running(home: Path, port: int, url: str) -> None:
    record = {
        "pid": os.getpid(), "port": port, "url": url, "home": str(home),
        "startedAt": datetime.now(UTC).isoformat(),
    }
    running_path(home).write_text(json.dumps(record, ensure_ascii=False), encoding="utf-8")


def remove_running(home: Path) -> None:
    """只删自己写的那一份：别的实例（或者新起的那一个）写的不动。"""
    record = read_running(home)
    if record is not None and record.get("pid") == os.getpid():
        running_path(home).unlink(missing_ok=True)


def pid_alive(pid: int) -> bool:
    if pid <= 0:
        return False
    if sys.platform == "win32":
        import ctypes

        kernel32 = ctypes.windll.kernel32
        handle = kernel32.OpenProcess(0x1000, False, pid)  # PROCESS_QUERY_LIMITED_INFORMATION
        if not handle:
            return False
        code = ctypes.c_ulong()
        ok = kernel32.GetExitCodeProcess(handle, ctypes.byref(code))
        kernel32.CloseHandle(handle)
        return bool(ok) and code.value == 259  # STILL_ACTIVE
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def answers(url: str, timeout: float = 2.0) -> bool:
    """那一头有 HTTP 服务在答话（状态码是什么都算）。"""
    try:
        with urllib.request.urlopen(url, timeout=timeout):
            return True
    except urllib.error.HTTPError:
        return True
    except (urllib.error.URLError, OSError, ValueError):
        return False


def live_instance(home: Path) -> dict[str, Any] | None:
    record = read_running(home)
    if record is None:
        return None
    pid, url = record.get("pid"), record.get("url")
    if isinstance(pid, int) and isinstance(url, str) and pid_alive(pid) and answers(url):
        return record
    LOG.info("clearing a stale %s (pid=%s)", RUNNING_FILE, pid)
    running_path(home).unlink(missing_ok=True)
    return None


# --------------------------------------------------------------------------- 服务


def bind_free_port() -> socket.socket:
    sock = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    sock.bind(("127.0.0.1", 0))
    return sock


class ActivityClock:
    """记最后一次请求的时刻：用默认浏览器开时，靠它判断「没人用了」。"""

    def __init__(self, app: Any) -> None:
        self.app = app
        self.last = time.monotonic()

    async def __call__(self, scope: Any, receive: Any, send: Any) -> None:
        if scope["type"] == "http":
            self.last = time.monotonic()
        await self.app(scope, receive, send)


class Service:
    """进程内的 uvicorn（不带 reload），跑在后台线程里。"""

    def __init__(self, app: Any, sock: socket.socket) -> None:
        import uvicorn

        self.sock = sock
        self.server = uvicorn.Server(uvicorn.Config(app, log_config=None, access_log=False, lifespan="on"))
        self.thread = threading.Thread(target=self.server.run, kwargs={"sockets": [sock]}, daemon=True)

    def start(self) -> None:
        self.thread.start()

    def alive(self) -> bool:
        return self.thread.is_alive()

    def stop(self, timeout: float = 15.0) -> None:
        self.server.should_exit = True
        self.thread.join(timeout)
        self.sock.close()


def start_service(app: Any) -> tuple[Service, int, str]:
    sock = bind_free_port()
    port = int(sock.getsockname()[1])
    service = Service(app, sock)
    service.start()
    return service, port, f"http://127.0.0.1:{port}/"


def wait_ready(url: str, service: Service, timeout: float = READY_TIMEOUT) -> None:
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        if not service.alive():
            raise LaunchError("服务还没起来就退出了")
        if answers(url, timeout=1.0):
            return
        time.sleep(0.1)
    raise LaunchError(f"{int(timeout)} 秒内服务没有答话")


# --------------------------------------------------------------------------- 窗口


def _registry_app_path(exe: str) -> Path | None:
    """注册表 App Paths 里登记的那一份（只在 Windows 上有）。"""
    if sys.platform != "win32":
        return None
    import winreg

    for hive in (winreg.HKEY_LOCAL_MACHINE, winreg.HKEY_CURRENT_USER):
        try:
            with winreg.OpenKey(hive, rf"SOFTWARE\Microsoft\Windows\CurrentVersion\App Paths\{exe}") as key:
                value, _ = winreg.QueryValueEx(key, "")
        except OSError:
            continue
        if isinstance(value, str) and value:
            return Path(value.strip('"'))
    return None


def browser_candidates(env: Mapping[str, str] | None = None) -> list[Path]:
    """Edge 在前、Chrome 在后。"""
    env = os.environ if env is None else env
    found: list[Path] = []
    for (exe, parts), bases in (
        (EDGE, ("ProgramFiles(x86)", "ProgramFiles")),
        (CHROME, ("ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA")),
    ):
        found += [Path(env[base], *parts) for base in bases if env.get(base)]
        registered = _registry_app_path(exe)
        if registered is not None:
            found.append(registered)
    return found


def find_app_browser(env: Mapping[str, str] | None = None) -> Path | None:
    return next((path for path in browser_candidates(env) if path.is_file()), None)


def open_app_window(browser: Path, url: str, profile: Path) -> subprocess.Popen[bytes]:
    return subprocess.Popen([
        str(browser), f"--app={url}", f"--user-data-dir={profile}",
        "--no-first-run", "--no-default-browser-check",
    ])


def open_default_browser(url: str) -> None:
    webbrowser.open(url)


def show(url: str, home: Path, *, wait: bool, clock: ActivityClock | None = None) -> None:
    """开窗口。wait=True 时一直等到作者用完：独立窗口等进程退出；默认浏览器等到没人用。"""
    browser = find_app_browser()
    if browser is not None:
        LOG.info("opening an app window with %s", browser)
        window = open_app_window(browser, url, data_dir(home) / WINDOW_PROFILE)
        if wait:
            opened_at = time.monotonic()
            window.wait()
            if time.monotonic() - opened_at < HANDOFF_SECONDS:
                LOG.info("the window process exited at once (handed off to a running browser); waiting until idle")
                wait_until_idle(clock)
            else:
                LOG.info("the window closed (exit code %s)", window.returncode)
        return
    LOG.info("no Edge or Chrome found; opening the default browser")
    open_default_browser(url)
    if wait:
        wait_until_idle(clock)


def wait_until_idle(clock: ActivityClock | None) -> None:
    while not stop_requested.wait(1.0):
        if clock is not None and time.monotonic() - clock.last > IDLE_SECONDS:
            LOG.info("no request for %s seconds; shutting down", IDLE_SECONDS)
            return


def wait_for_stop() -> None:
    """--no-window：等终止信号（测试里直接 set ``stop_requested``）。"""
    if threading.current_thread() is threading.main_thread():
        for name in ("SIGINT", "SIGTERM", "SIGBREAK"):
            if hasattr(signal, name):
                signal.signal(getattr(signal, name), lambda *_: stop_requested.set())
    while not stop_requested.wait(0.5):
        pass


def alert(message: str) -> None:
    """启动失败时告诉作者。embeddable Python 没有 tkinter，用 Windows 自带的消息框。"""
    if sys.platform == "win32":
        import ctypes

        ctypes.windll.user32.MessageBoxW(None, message, "NavelStar", 0x10)
    elif sys.stderr is not None:
        print(message, file=sys.stderr)


# --------------------------------------------------------------------------- 主流程


def run(home: Path, *, no_window: bool = False, web_dir: Path | None = None) -> int:
    home = home.resolve()
    data_dir(home).mkdir(parents=True, exist_ok=True)
    handler = start_logging(home)
    stop_requested.clear()
    try:
        existing = live_instance(home)
        if existing is not None:
            # 已经开着一个：不起第二个服务、不动它的临时目录，只再开一个窗口。
            LOG.info("already running at %s (pid=%s)", existing["url"], existing["pid"])
            if not no_window:
                show(str(existing["url"]), home, wait=False)
            return 0
        prepare_environment(home)
        from .app import create_app

        chosen_web = web_dir if web_dir is not None else home / "app" / "web"
        clock = ActivityClock(create_app(web_dir=chosen_web if chosen_web.is_dir() else None))
        service, port, url = start_service(clock)
        try:
            wait_ready(url, service)
            write_running(home, port, url)
            LOG.info("serving %s for %s", url, home)
            if no_window:
                wait_for_stop()
            else:
                show(url, home, wait=True, clock=clock)
        finally:
            service.stop()
            remove_running(home)
            LOG.info("stopped")
        return 0
    except Exception as exc:
        LOG.exception("launch failed")
        alert(f"NavelStar 启动失败：{exc}\n\n日志在 data\\logs\\navelstar.log")
        return 1
    finally:
        stop_logging(handler)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="backend.launcher", description="Start NavelStar from a portable folder")
    parser.add_argument("--home", type=Path, required=True, help="运行文件夹：书、设置、日志都在它下面的 data/")
    parser.add_argument("--no-window", action="store_true", help="只起服务、不开窗口（冒烟测试用）")
    parser.add_argument("--web-dir", type=Path, default=None, help="前端产物目录，缺省 <home>/app/web")
    args = parser.parse_args(argv)
    if sys.stdout is None or sys.stderr is None:
        # pythonw 没有控制台：别让哪一句 print 把进程带崩，写进日志文件夹。
        logs = data_dir(args.home.resolve()) / "logs"
        logs.mkdir(parents=True, exist_ok=True)
        stream = (logs / "console.log").open("a", encoding="utf-8")
        sys.stdout = sys.stdout or stream
        sys.stderr = sys.stderr or stream
    return run(args.home, no_window=args.no_window, web_dir=args.web_dir)


if __name__ == "__main__":
    sys.exit(main())
