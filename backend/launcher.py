"""解压即用版的启动器（Windows / Mac 同一份）：起服务、用默认浏览器打开页面，然后一直常驻，
直到作者自己关掉启动器那个窗口（作者 09-29：「启动后自动打开浏览器页面，之后不需要判断关闭自动退出，
一直常驻就行，直到用户自己手动关闭」）。

    Windows：runtime\\python\\python.exe -m backend.launcher --home <运行文件夹>
    Mac：    runtime/python/bin/python3 -m backend.launcher --home <运行文件夹>

书、设置（含 AI 密钥）、日志、临时文件都在 ``<运行文件夹>/data`` 下，不写用户目录。

- 端口：绑 127.0.0.1:0 让系统给一个空闲的，同一个套接字直接交给 uvicorn（没有「挑完端口又被人占了」的空档）。
- 浏览器：服务答话之后用默认浏览器开一个普通标签页，之后不管浏览器。
- 退出：关掉启动器的窗口、Ctrl+C、或收到终止信号；退出时删 ``data/.running.json``。
- 单实例：``data/.running.json`` 记 pid、端口和运行文件夹；再双击时那个还活着、也答话，就只在浏览器里再开一次页面。
  记录里的运行文件夹不是这一个（data 从别的文件夹复制过来的），就当没有这份记录。
- ``--no-browser``：不开浏览器（给自动打包的冒烟测试用），其余一样。

~~上一版（同一天）：找 Edge / Chrome 用 ``--app`` 开独立窗口、等窗口进程退出就停服务；窗口进程一开就退当成
交接、改按空闲超时等；两个浏览器都没有就用默认浏览器 + 2 小时没请求自己退出。~~ 作者随即改口：开普通页面、
常驻、手动关。所以不再看浏览器、不看窗口、不做空闲退出——浏览器页面关了，程序还在，重新打开地址就行。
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
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.request
import webbrowser
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

LOG = logging.getLogger("navelstar.launcher")

RUNNING_FILE = ".running.json"
READY_TIMEOUT = 60.0

stop_requested = threading.Event()
stopped = threading.Event()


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


def log_path(home: Path) -> Path:
    return data_dir(home) / "logs" / "navelstar.log"


def start_logging(home: Path) -> logging.Handler:
    """服务的日志（含访问日志）只进 data/logs，不在窗口里刷屏。"""
    path = log_path(home)
    path.parent.mkdir(parents=True, exist_ok=True)
    handler = logging.handlers.RotatingFileHandler(path, maxBytes=1_000_000, backupCount=3, encoding="utf-8")
    handler.setFormatter(logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s"))
    root = logging.getLogger()
    root.addHandler(handler)
    if root.level == logging.NOTSET or root.level > logging.INFO:
        root.setLevel(logging.INFO)
    return handler


def stop_logging(handler: logging.Handler) -> None:
    logging.getLogger().removeHandler(handler)
    handler.close()


# --------------------------------------------------------------------------- 窗口里给作者看的字


def prepare_console() -> None:
    """窗口里要能显示中文：输出一律 UTF-8；Windows 控制台的代码页也切到 UTF-8。"""
    if sys.platform == "win32":
        import ctypes

        ctypes.windll.kernel32.SetConsoleOutputCP(65001)
        ctypes.windll.kernel32.SetConsoleCP(65001)
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is not None:
            reconfigure(encoding="utf-8", errors="replace")


def say(line: str = "") -> None:
    if sys.stdout is not None:
        print(line, flush=True)


def pause() -> None:
    """启动失败时别让窗口一闪就没：等作者按回车。不是交互窗口（冒烟测试）就不等。"""
    if sys.stdin is None or not sys.stdin.isatty():
        return
    try:
        input("按回车键关闭这个窗口……")
    except EOFError:
        pass


def banner(url: str, home: Path) -> None:
    say("NavelStar 正在运行")
    say(f"页面地址：{url}（浏览器页面关了，重新打开这个地址就行）")
    say(f"书和设置在：{data_dir(home)}")
    say("要退出，关掉这个窗口")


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


# 问本机回环一律不走代理：作者开着系统代理（Clash 之类）时，默认的 urlopen 会把 127.0.0.1 也交给代理，
# 服务明明起来了却判成「没答话」。
_LOCAL = urllib.request.build_opener(urllib.request.ProxyHandler({}))


def answers(url: str, timeout: float = 2.0) -> bool:
    """那一头有 HTTP 服务在答话（状态码是什么都算）。"""
    try:
        with _LOCAL.open(url, timeout=timeout):
            return True
    except urllib.error.HTTPError:
        return True
    except (urllib.error.URLError, OSError, ValueError):
        return False


def same_home(recorded: object, home: Path) -> bool:
    """记录里的运行文件夹就是这一次的（``home`` 已经 ``resolve()`` 过；Windows 上不分大小写）。"""
    if not isinstance(recorded, str) or not recorded:
        return False
    return os.path.normcase(str(Path(recorded).resolve())) == os.path.normcase(str(home))


def live_instance(home: Path) -> dict[str, Any] | None:
    record = read_running(home)
    if record is None:
        return None
    if not same_home(record.get("home"), home):
        # 别的运行文件夹写的：旧版开着时把整个 data 复制到新版，记录跟着过来了（作者朋友 10-11 换版本）。pid 活着、
        # 地址也答话，可那是旧版的服务、开的是旧版那份 data——交给它，新版就从来没起过。不清它（它说的那个实例可能
        # 真活着，只是不在这儿）；照常起自己的服务，写自己的记录。
        LOG.info("ignoring a %s written for another folder (home=%s pid=%s)", RUNNING_FILE, record.get("home"), record.get("pid"))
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


def open_browser(url: str) -> None:
    webbrowser.open(url)


# --------------------------------------------------------------------------- 退出


def install_stop_handlers() -> None:
    """关窗口 / Ctrl+C / 终止信号 → 收尾退出。只有主线程能装（测试在别的线程里跑，直接 set ``stop_requested``）。"""
    if threading.current_thread() is not threading.main_thread():
        return
    # SIGHUP：Mac 上关掉「终端」窗口；SIGBREAK：Windows 上 Ctrl+Break。
    for name in ("SIGINT", "SIGTERM", "SIGHUP", "SIGBREAK"):
        if hasattr(signal, name):
            signal.signal(getattr(signal, name), lambda *_: stop_requested.set())
    if sys.platform == "win32":
        _install_console_close_handler()


def _install_console_close_handler() -> None:
    """Windows 上关控制台窗口不是信号，是 CTRL_CLOSE_EVENT：接住它，收完尾（删 .running.json）再让系统关。"""
    if sys.platform != "win32":
        return
    import ctypes

    handler_type = ctypes.WINFUNCTYPE(ctypes.c_int, ctypes.c_uint)

    def on_console_event(event: int) -> int:
        if event in (2, 5, 6):  # CTRL_CLOSE_EVENT / CTRL_LOGOFF_EVENT / CTRL_SHUTDOWN_EVENT
            stop_requested.set()
            stopped.wait(4.0)  # 系统大约给 5 秒
            return 1
        return 0

    callback = handler_type(on_console_event)
    _CONSOLE_HANDLERS.append(callback)  # 回调对象要一直活着
    ctypes.windll.kernel32.SetConsoleCtrlHandler(callback, True)


_CONSOLE_HANDLERS: list[Any] = []


def wait_until_stopped() -> None:
    while not stop_requested.wait(0.5):
        pass


# --------------------------------------------------------------------------- 主流程


def run(home: Path, *, open_page: bool = True, web_dir: Path | None = None) -> int:
    home = home.resolve()
    data_dir(home).mkdir(parents=True, exist_ok=True)
    handler = start_logging(home)
    stop_requested.clear()
    stopped.clear()
    try:
        existing = live_instance(home)
        if existing is not None:
            # 已经开着一个：不起第二个服务、不动它的临时目录，只在浏览器里再开一次页面。
            LOG.info("already running at %s (pid=%s)", existing["url"], existing["pid"])
            say(f"NavelStar 已经在运行，页面地址：{existing['url']}")
            if open_page:
                open_browser(str(existing["url"]))
            return 0
        prepare_environment(home)
        from .app import create_app

        chosen_web = web_dir if web_dir is not None else home / "app" / "web"
        app = create_app(web_dir=chosen_web if chosen_web.is_dir() else None)
        install_stop_handlers()
        service, port, url = start_service(app)
        try:
            wait_ready(url, service)
            write_running(home, port, url)
            LOG.info("serving %s for %s", url, home)
            banner(url, home)
            if open_page:
                open_browser(url)
            wait_until_stopped()
            say("正在退出……")
        finally:
            service.stop()
            remove_running(home)
            LOG.info("stopped")
            stopped.set()
        return 0
    except Exception as exc:
        LOG.exception("launch failed")
        say(f"NavelStar 启动失败：{exc}")
        say(f"日志在：{log_path(home)}")
        pause()
        return 1
    finally:
        stop_logging(handler)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(prog="backend.launcher", description="Start NavelStar from a portable folder")
    parser.add_argument("--home", type=Path, required=True, help="运行文件夹：书、设置、日志都在它下面的 data/")
    parser.add_argument(
        "--no-browser", "--no-window", dest="no_browser", action="store_true",
        help="不开浏览器（冒烟测试用）；--no-window 是上一版的名字，照认",
    )
    parser.add_argument("--web-dir", type=Path, default=None, help="前端产物目录，缺省 <home>/app/web")
    args = parser.parse_args(argv)
    prepare_console()
    return run(args.home, open_page=not args.no_browser, web_dir=args.web_dir)


if __name__ == "__main__":
    sys.exit(main())
