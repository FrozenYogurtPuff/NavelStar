"""解压即用版的启动器（作者 09-29：「启动后自动打开浏览器页面，之后不需要判断关闭自动退出，一直常驻就行，
直到用户自己手动关闭」）。

「打开默认浏览器」换成记下地址；启动器在后台线程里跑，真起一个 uvicorn、在真端口上答话；「作者关窗口」
在线程里就是 set ``stop_requested``（信号处理只能装在主线程，真信号由起子进程的那几条测）。
"""
from __future__ import annotations

import http.client
import http.cookiejar
import http.server
import json
import os
import signal
import site
import socket
import stat
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from backend import data_migration, launcher


@pytest.fixture(autouse=True)
def restore_process_state(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """启动器改进程环境和临时目录：先登记，测完原样还回去。浏览器和「等回车」都换成记账。"""
    for name in ("NAVELSTAR_HOME", "NAVELSTAR_CONFIG_HOME", "NAVELSTAR_WORKS_HOME", "NAVELSTAR_WEB_DIR", "TMP", "TEMP", "TMPDIR"):
        if name in os.environ:
            monkeypatch.setenv(name, os.environ[name])
        else:
            monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(tempfile, "tempdir", tempfile.tempdir)
    opened: list[str] = []
    monkeypatch.setattr(launcher, "open_browser", opened.append)
    monkeypatch.setattr(launcher, "pause", lambda: pytest.fail("只有启动失败才该等回车"))
    return opened


@pytest.fixture
def opened(restore_process_state: list[str]) -> list[str]:
    return restore_process_state


def _page(url: str) -> str:
    """浏览器打开的是带版本号的地址（单子 order-stale-page-cache，`launcher.page_url`）；这里不是便携版的布局，版本号是 `dev`。
    带真版本号的那两处在 test_stale_cache.py。"""
    return f"{url}?v=dev"


def _wait(condition: Callable[[], bool], timeout: float = 20.0) -> None:
    deadline = time.monotonic() + timeout
    while not condition():
        assert time.monotonic() < deadline, "等了 20 秒还没到"
        time.sleep(0.05)


def _running(home: Path) -> dict[str, Any] | None:
    return launcher.read_running(home)


def _start(home: Path, **options: Any) -> tuple[threading.Thread, dict[str, int]]:
    result: dict[str, int] = {}
    thread = threading.Thread(target=lambda: result.setdefault("code", launcher.run(home, **options)), daemon=True)
    thread.start()
    _wait(lambda: _running(home) is not None or "code" in result)
    return thread, result


def _stop(thread: threading.Thread) -> None:
    launcher.stop_requested.set()
    thread.join(20)


def test_it_opens_the_page_once_and_stays_up_however_long_nobody_asks(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, opened: list[str], capsys: pytest.CaptureFixture[str],
) -> None:
    # 空闲时长桩到极短：要是哪天又加回「没人用就退」，这里立刻红。
    monkeypatch.setattr(launcher, "IDLE_SECONDS", 0.2, raising=False)
    home = tmp_path / "NavelStar"
    thread, result = _start(home)
    try:
        record = _running(home)
        assert record is not None
        url = record["url"]
        assert record["pid"] == os.getpid() and url == f"http://127.0.0.1:{record['port']}/"
        _wait(lambda: bool(opened))
        assert opened == [_page(url)]
        time.sleep(1.5)  # 这段时间里一个请求都不发
        assert thread.is_alive() and "code" not in result
        assert launcher.answers(url)
        assert opened == [_page(url)]
    finally:
        _stop(thread)
    assert result == {"code": 0}
    assert not launcher.answers(url, timeout=1.0)
    assert _running(home) is None
    shown = capsys.readouterr().out
    for line in (
        "NavelStar 正在运行",
        f"页面地址：{url}（浏览器页面关了，重新打开这个地址就行）",
        f"书和设置在：{home.resolve() / 'data'}",
        "要退出，关掉这个窗口",
    ):
        assert line in shown, line
    assert "GET /" not in shown and "HTTP/1.1" not in shown  # 访问日志不进窗口


def test_a_system_proxy_does_not_hide_the_local_service(monkeypatch: pytest.MonkeyPatch) -> None:
    # 作者开着系统代理（Clash 之类）时 urllib 会把 127.0.0.1 也交给代理；代理不在或不转回环，服务明明起来了
    # 也判成「没答话」，60 秒后报启动失败。代理指到一个没人听的端口，本机的服务照样得答话。
    import http.server

    server = http.server.HTTPServer(("127.0.0.1", 0), http.server.SimpleHTTPRequestHandler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        for name in ("no_proxy", "NO_PROXY"):
            monkeypatch.delenv(name, raising=False)
        dead = socket.socket()
        dead.bind(("127.0.0.1", 0))
        proxy = f"http://127.0.0.1:{dead.getsockname()[1]}"
        dead.close()
        for name in ("http_proxy", "HTTP_PROXY", "all_proxy", "ALL_PROXY"):
            monkeypatch.setenv(name, proxy)
        # urlopen 缓存第一次建的 opener（连同那时的代理设置）：前面的测试调过它，这里再设代理就看不见了。
        # 清掉，像作者那边新起的进程一样从头建。
        monkeypatch.setattr(urllib.request, "_opener", None)
        assert launcher.answers(f"http://127.0.0.1:{server.server_address[1]}/")
    finally:
        server.shutdown()
        server.server_close()


@pytest.mark.skipif(sys.platform == "win32", reason="Windows 上关窗口是 CTRL_CLOSE_EVENT，由自动打包那一单的冒烟测试核")
@pytest.mark.parametrize("signal_name", ["SIGTERM", "SIGHUP", "SIGINT"])
def test_a_termination_signal_stops_the_service_and_clears_the_record(tmp_path: Path, signal_name: str) -> None:
    # 真起一个子进程：python -m backend.launcher --home <运行文件夹> --no-browser（冒烟测试走的那条路）。
    # SIGHUP 是 Mac 上关掉「终端」窗口，SIGINT 是 Ctrl+C。
    home = tmp_path / "NavelStar"
    env = {**os.environ, "PYTHONUSERBASE": site.USER_BASE or ""}
    process = subprocess.Popen(
        [sys.executable, "-m", "backend.launcher", "--home", str(home), "--no-browser"],
        cwd=Path(__file__).resolve().parents[2], env=env, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
        stdin=subprocess.DEVNULL,
    )
    try:
        _wait(lambda: _running(home) is not None or process.poll() is not None, timeout=60)
        record = _running(home)
        assert record is not None, f"启动器退出了：{process.returncode}"
        assert record["pid"] == process.pid
        with urllib.request.urlopen(record["url"] + "packages", timeout=5) as answer:
            assert answer.status == 200
        process.send_signal(getattr(signal, signal_name))
        assert process.wait(30) == 0
    finally:
        if process.poll() is None:
            process.kill()
    assert not launcher.answers(record["url"], timeout=1.0)
    assert _running(home) is None
    assert process.stdout is not None
    shown = process.stdout.read().decode("utf-8")
    assert "NavelStar 正在运行" in shown and "正在退出" in shown
    assert (home / "data" / "logs" / "navelstar.log").is_file()


def test_a_second_launch_only_opens_the_page_again(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, opened: list[str]) -> None:
    home = tmp_path / "NavelStar"
    first, first_result = _start(home, open_page=False)
    try:
        record = _running(home)
        assert record is not None
        started: list[str] = []
        real_start = launcher.start_service

        def counting_start(*args: Any) -> Any:
            started.append("service")
            return real_start(*args)

        monkeypatch.setattr(launcher, "start_service", counting_start)
        # 第二次也放进线程：要是它又起了一个服务，就会常驻不返回——等 10 秒判红，别把测试挂死。
        second_result: dict[str, int] = {}
        second = threading.Thread(target=lambda: second_result.setdefault("code", launcher.run(home)), daemon=True)
        second.start()
        second.join(10)
        assert not second.is_alive(), "第二次启动又常驻了一个服务"
        assert second_result == {"code": 0}
        assert started == []
        assert opened == [_page(record["url"])]
        assert _running(home) == record
    finally:
        _stop(first)
    assert first_result == {"code": 0} and _running(home) is None


def test_a_leftover_record_of_a_dead_instance_is_cleared(tmp_path: Path) -> None:
    home = tmp_path / "NavelStar"
    (home / "data").mkdir(parents=True)
    dead = subprocess.Popen([sys.executable, "-c", "pass"])
    dead.wait()
    closed = socket.socket()
    closed.bind(("127.0.0.1", 0))
    port = closed.getsockname()[1]
    closed.close()
    (home / "data" / ".running.json").write_text(
        json.dumps({"pid": dead.pid, "port": port, "url": f"http://127.0.0.1:{port}/", "home": str(home.resolve())}),
        encoding="utf-8",
    )
    thread, result = _start(home, open_page=False)
    try:
        _wait(lambda: (_running(home) or {}).get("pid") == os.getpid())
    finally:
        _stop(thread)
    assert result == {"code": 0} and _running(home) is None


def test_a_record_whose_pid_lives_but_whose_address_is_silent_is_cleared(tmp_path: Path) -> None:
    # 硬杀之后 pid 可能被别的进程复用：pid 还活着不等于还是那个服务，地址不答话就当残留清掉、自己起服务。
    # 这里记下的 pid 就是测试进程自己（一定活着），端口没人监听。
    home = tmp_path / "NavelStar"
    (home / "data").mkdir(parents=True)
    silent = socket.socket()
    silent.bind(("127.0.0.1", 0))
    stale_port = silent.getsockname()[1]
    silent.close()
    (home / "data" / ".running.json").write_text(
        json.dumps({
            "pid": os.getpid(), "port": stale_port, "url": f"http://127.0.0.1:{stale_port}/", "home": str(home.resolve()),
        }),
        encoding="utf-8",
    )
    thread, result = _start(home, open_page=False)
    try:
        # 等到新记录真写出来（先删残留、后写新的，中间有一段是空的）。
        _wait(lambda: (_running(home) or {}).get("port") not in (None, stale_port) or "code" in result)
        record = _running(home)
        assert "code" not in result, "当成活实例、没起服务就退了"
        assert record is not None and record["port"] != stale_port
        assert launcher.answers(record["url"])
    finally:
        _stop(thread)
    assert result == {"code": 0} and _running(home) is None


class _Answers(http.server.BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        self.send_response(200)
        self.end_headers()

    def log_message(self, *_args: Any) -> None:
        pass


def _answering_server() -> http.server.HTTPServer:
    """一个真在答话的服务（站在「旧版那个还开着的 NavelStar」的位置上）。"""
    server = http.server.HTTPServer(("127.0.0.1", 0), _Answers)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    return server


@pytest.mark.parametrize("recorded_home", ["elsewhere", "missing"])
def test_a_live_record_copied_over_from_another_folder_does_not_get_the_page(
    tmp_path: Path, opened: list[str], recorded_home: str,
) -> None:
    # 作者朋友 10-11 换版本：旧版还开着，就把整个 data 复制进了新版。记录跟着过来，pid 活着、地址也答话——可那是
    # 旧版的服务、开的是旧版那份 data。交给它，浏览器开到旧版那里，新版从来没起过。要：照常起自己的服务、写自己的
    # 记录、开自己的页面。记录里没写运行文件夹的（出过的版本都写，只有手造的才缺）同样认不出是这儿的。
    home = tmp_path / "新版" / "NavelStar"
    (home / "data").mkdir(parents=True)
    old = _answering_server()
    try:
        old_url = f"http://127.0.0.1:{old.server_address[1]}/"
        assert launcher.answers(old_url)
        record: dict[str, Any] = {"pid": os.getpid(), "port": old.server_address[1], "url": old_url}
        if recorded_home == "elsewhere":
            record["home"] = str((tmp_path / "旧版" / "NavelStar").resolve())
        (home / "data" / ".running.json").write_text(json.dumps(record), encoding="utf-8")
        thread, result = _start(home)
        try:
            _wait(lambda: (_running(home) or {}).get("url") not in (None, old_url) or "code" in result)
            assert "code" not in result, "把页面交给了别的文件夹的那个服务，自己没起"
            mine = _running(home)
            assert mine is not None and mine["home"] == str(home.resolve())
            assert launcher.answers(mine["url"])
            _wait(lambda: bool(opened))
            assert opened == [_page(mine["url"])]
        finally:
            _stop(thread)
        assert result == {"code": 0} and _running(home) is None
    finally:
        old.shutdown()
        old.server_close()
    assert "written for another folder" in (home / "data" / "logs" / "navelstar.log").read_text(encoding="utf-8")


def test_a_record_of_this_same_folder_spelled_another_way_still_gets_the_page(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, opened: list[str],
) -> None:
    # 同一个文件夹照旧只开一个服务：记录里的运行文件夹换个写法（这里带一段「data/..」），解析之后是同一个，就交给它。
    home = tmp_path / "NavelStar"
    (home / "data").mkdir(parents=True)
    running = _answering_server()
    try:
        url = f"http://127.0.0.1:{running.server_address[1]}/"
        record = {"pid": os.getpid(), "port": running.server_address[1], "url": url, "home": str(home / "data" / "..")}
        (home / "data" / ".running.json").write_text(json.dumps(record), encoding="utf-8")
        started: list[str] = []
        monkeypatch.setattr(launcher, "start_service", lambda *args: started.append("service"))
        assert launcher.run(home) == 0
        assert started == []
        assert opened == [_page(url)]
        assert _running(home) == record
    finally:
        running.shutdown()
        running.server_close()


def test_the_no_browser_switch_opens_nothing(tmp_path: Path, opened: list[str]) -> None:
    home = tmp_path / "NavelStar"
    thread, result = _start(home, open_page=False)
    try:
        assert _running(home) is not None
        time.sleep(0.3)
    finally:
        _stop(thread)
    assert result == {"code": 0} and opened == []


def test_a_failed_launch_says_why_and_waits_for_the_author(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str],
) -> None:
    home = tmp_path / "NavelStar"
    paused: list[str] = []
    monkeypatch.setattr(launcher, "pause", lambda: paused.append("pause"))

    def broken(**_options: Any) -> Any:
        raise RuntimeError("起不来")

    monkeypatch.setattr("backend.app.create_app", broken)
    assert launcher.run(home) == 1
    assert paused == ["pause"]
    shown = capsys.readouterr().out
    assert "NavelStar 启动失败：起不来" in shown
    assert f"日志在：{home.resolve() / 'data' / 'logs' / 'navelstar.log'}" in shown
    assert "起不来" in (home / "data" / "logs" / "navelstar.log").read_text(encoding="utf-8")


def test_everything_stays_in_the_run_folders_data(tmp_path: Path) -> None:
    home = tmp_path / "NavelStar"
    web = home / "app" / "web"
    web.mkdir(parents=True)
    (web / "index.html").write_text("<title>NavelStar</title>", encoding="utf-8")
    (home / "data" / "tmp").mkdir(parents=True)
    (home / "data" / "tmp" / "leftover.txt").write_text("上一次的", encoding="utf-8")
    user_home = Path(os.environ["HOME"])
    before = sorted(user_home.rglob("*")) if user_home.exists() else []
    thread, result = _start(home, open_page=False)
    try:
        record = _running(home)
        assert record is not None
        # 照浏览器那样打开页面（带浏览器自己加的那几个头）：拿到页面钥匙的 cookie（`backend/page_key.py`），之后存设置带着它。
        jar = http.cookiejar.CookieJar()
        opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), urllib.request.HTTPCookieProcessor(jar))
        browser = {"Sec-Fetch-Site": "none", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document"}
        with opener.open(urllib.request.Request(record["url"], headers=browser), timeout=5) as page:
            assert b"<title>NavelStar</title>" in page.read()
        assert [cookie.name for cookie in jar] == ["navelstar_page"]
        request = urllib.request.Request(
            record["url"] + "api/settings/provider", method="PUT",
            data=json.dumps({"profileId": "default", "baseUrl": "http://fake/v1", "apiKey": "test-key", "enabledModels": []}).encode(),
            headers={"content-type": "application/json", "X-NavelStar-Write": "1"},  # 网页的写请求都带这个头（`page_key.WRITE_HEADER`，单子 WRITEHEADER）
        )
        with opener.open(request, timeout=5) as saved:
            assert saved.status == 200
        assert os.environ["NAVELSTAR_HOME"] == str(home.resolve())
        assert os.environ["TMP"] == str(home.resolve() / "data" / "tmp")
        assert not (home / "data" / "tmp" / "leftover.txt").exists()
    finally:
        _stop(thread)
    assert result == {"code": 0}
    data = home / "data"
    assert "test-key" in (data / "settings.json").read_text(encoding="utf-8")
    assert '"pageKey"' in (data / "settings.json").read_text(encoding="utf-8")  # 打开页面那一下生成的页面钥匙也落在这里
    assert (data / "logs" / "navelstar.log").is_file()
    assert (sorted(user_home.rglob("*")) if user_home.exists() else []) == before


@pytest.mark.skipif(sys.platform == "win32", reason="Windows 不看这几位：权限跟着上一层文件夹的 ACL 走")
@pytest.mark.parametrize("before", ["还没有", "老版本建的 0755"], ids=["absent", "old-0755"])
@pytest.mark.usefixtures("usual_umask")
def test_the_temporary_folder_is_only_for_the_owner(tmp_path: Path, before: str) -> None:
    """data/tmp 里会有带服务商 Key 的数据迁移导出、整本书的作品包：目录只给本人进（0700），同一台机器上别的用户连文件名都看不见。
    老版本建的是 0755、里面还有上一次的：启动时照旧清空，重建出来是 0700。"""
    home = tmp_path / "NavelStar"
    if before == "老版本建的 0755":
        old = home / "data" / "tmp"
        old.mkdir(parents=True)
        old.chmod(0o755)
        (old / "上一次的.zip").write_bytes(b"x")
    tmp = launcher.prepare_environment(home)
    assert tmp == home / "data" / "tmp"
    assert list(tmp.iterdir()) == []
    assert stat.S_IMODE(tmp.stat().st_mode) == 0o700


@pytest.mark.skipif(sys.platform == "win32", reason="Windows 不看这几位：权限跟着上一层文件夹的 ACL 走")
def test_an_old_temporary_folder_that_cannot_be_emptied_is_still_closed_to_others(tmp_path: Path) -> None:
    """启动时清空 data/tmp 没清干净（里面有删不掉的）：目录还是老的那个，照样收到 0700，照样往下起。"""
    home = tmp_path / "NavelStar"
    old = home / "data" / "tmp"
    stuck = old / "删不掉"
    stuck.mkdir(parents=True)
    (stuck / "上一次的.zip").write_bytes(b"x")
    old.chmod(0o755)
    stuck.chmod(0o500)
    try:
        tmp = launcher.prepare_environment(home)
        assert (stuck / "上一次的.zip").exists()  # 真没清掉：走的是「已经在」那一支，不是重建
        assert stat.S_IMODE(tmp.stat().st_mode) == 0o700
        assert os.environ["TMPDIR"] == str(tmp)
    finally:
        stuck.chmod(0o700)


# ---- 端口跟着运行文件夹走（单子 order-be-stable-port）：浏览器里的排版存在 localStorage，按「协议 + 主机 + 端口」分家。
# conftest 把 NAVELSTAR_DEFAULT_PORT 设成了 0（不碰真的缺省端口）；要测缺省端口的用例自己指一个空的。


def _free_port() -> int:
    probe = socket.socket()
    probe.bind(("127.0.0.1", 0))
    port = int(probe.getsockname()[1])
    probe.close()
    return port


def _listening(host: str) -> socket.socket:
    """别的程序：在 ``host`` 上听一个系统给的端口（``::`` 是双栈，IPv4 也收）。"""
    if ":" in host:
        holder = socket.socket(socket.AF_INET6, socket.SOCK_STREAM)
        holder.setsockopt(socket.IPPROTO_IPV6, socket.IPV6_V6ONLY, 0)
    else:
        holder = socket.socket(socket.AF_INET, socket.SOCK_STREAM)
    holder.bind((host, 0))
    holder.listen()
    return holder


def test_the_second_start_comes_back_on_the_port_of_the_first(tmp_path: Path) -> None:
    """关掉马上再开：还是那个端口（浏览器里存的排版就还在）。像浏览器那样留一条 keep-alive 连接到关的时候：服务这一头先关，
    这条连接在服务的端口上进 TIME_WAIT，照样要绑得回去。（urllib 发 ``Connection: close``、多半是它自己先关，TIME_WAIT 落在它那头，
    测不到这一下。）"""
    home = tmp_path / "NavelStar"
    first, result = _start(home, open_page=False)
    browser: http.client.HTTPConnection | None = None
    try:
        record = _running(home)
        assert record is not None
        browser = http.client.HTTPConnection("127.0.0.1", record["port"], timeout=5)
        browser.request("GET", "/packages")
        answer = browser.getresponse()
        answer.read()
        assert answer.status == 200 and not answer.will_close
    finally:
        _stop(first)
        if browser is not None:
            browser.close()
    assert result == {"code": 0}
    assert launcher.port_path(home).read_text(encoding="ascii") == f"{record['port']}\n"
    second, again = _start(home, open_page=False)
    try:
        assert "code" not in again
        assert (_running(home) or {}).get("port") == record["port"]
    finally:
        _stop(second)
    assert again == {"code": 0}


def test_the_first_start_tries_the_default_port_first(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    default = _free_port()
    monkeypatch.setenv("NAVELSTAR_DEFAULT_PORT", str(default))
    home = tmp_path / "NavelStar"
    thread, result = _start(home, open_page=False)
    try:
        assert (_running(home) or {}).get("port") == default
    finally:
        _stop(thread)
    assert result == {"code": 0}
    assert launcher.recorded_port(home) == default


@pytest.mark.parametrize("host", ["127.0.0.1", "0.0.0.0", "::"])
def test_a_recorded_port_another_program_listens_on_is_left_to_it(tmp_path: Path, host: str) -> None:
    """记下的那个端口别的程序在听：照旧起来、换一个、记下新的。别的程序听的是 ``0.0.0.0`` / ``[::]`` 时，Mac 上带 SO_REUSEADDR
    绑 127.0.0.1 是绑得上的（两个服务占着同一个端口，浏览器的请求到这边）——也得换。"""
    holder = _listening(host)
    taken = int(holder.getsockname()[1])
    home = tmp_path / "NavelStar"
    (home / "data").mkdir(parents=True)
    launcher.port_path(home).write_text(f"{taken}\n", encoding="ascii")
    try:
        thread, result = _start(home, open_page=False)
        try:
            record = _running(home)
            assert record is not None and "code" not in result
            assert record["port"] != taken
            assert launcher.answers(record["url"])
        finally:
            _stop(thread)
    finally:
        holder.close()
    assert result == {"code": 0}
    assert launcher.recorded_port(home) == record["port"]


@pytest.mark.parametrize(
    "content", [b"", b"   \n", b"abc", b"12a", b"-1", b"0", b"70000", b"123456", b"\xff\xfe1\x00"],
    ids=["empty", "blank", "letters", "digits-then-letters", "negative", "zero", "too-big", "too-long", "binary"],
)
def test_a_broken_port_file_counts_as_none(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, content: bytes) -> None:
    default = _free_port()
    monkeypatch.setenv("NAVELSTAR_DEFAULT_PORT", str(default))
    home = tmp_path / "NavelStar"
    (home / "data").mkdir(parents=True)
    launcher.port_path(home).write_bytes(content)
    thread, result = _start(home, open_page=False)
    try:
        assert (_running(home) or {}).get("port") == default
    finally:
        _stop(thread)
    assert result == {"code": 0}
    assert launcher.port_path(home).read_text(encoding="ascii") == f"{default}\n"


def test_a_port_file_that_cannot_be_read_or_written_does_not_stop_the_start(tmp_path: Path) -> None:
    home = tmp_path / "NavelStar"
    launcher.port_path(home).mkdir(parents=True)  # port.txt 是个文件夹：读不了、也换不上
    thread, result = _start(home, open_page=False)
    try:
        record = _running(home)
        assert record is not None and launcher.answers(record["url"])
    finally:
        _stop(thread)
    assert result == {"code": 0}
    assert launcher.port_path(home).is_dir() and not list((home / "data").glob(".port.txt.*"))


def test_two_run_folders_open_at_once_each_come_up_on_their_own_port(tmp_path: Path) -> None:
    """旧版、新版各一份同时开（data 是从旧版整个复制过去的，记着同一个端口）：后开的那个照旧起来、换一个，不抢前一个的。"""
    old_home, new_home = tmp_path / "旧版 NavelStar", tmp_path / "新版 NavelStar"
    port = _free_port()
    for home in (old_home, new_home):
        (home / "data").mkdir(parents=True)
        launcher.port_path(home).write_text(f"{port}\n", encoding="ascii")
    old, old_result = _start(old_home, open_page=False)
    process: subprocess.Popen[bytes] | None = None
    try:
        old_record = _running(old_home)
        assert old_record is not None and old_record["port"] == port
        env = {**os.environ, "PYTHONUSERBASE": site.USER_BASE or ""}
        process = subprocess.Popen(
            [sys.executable, "-m", "backend.launcher", "--home", str(new_home), "--no-browser"],
            cwd=Path(__file__).resolve().parents[2], env=env, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
            stdin=subprocess.DEVNULL,
        )
        _wait(lambda: _running(new_home) is not None or process.poll() is not None, timeout=60)
        new_record = _running(new_home)
        assert new_record is not None, f"后开的那个退出了：{process.returncode}"
        assert new_record["pid"] == process.pid and new_record["port"] != port
        assert launcher.answers(new_record["url"])
        assert launcher.answers(old_record["url"]) and _running(old_home) == old_record
        assert launcher.recorded_port(new_home) == new_record["port"]
    finally:
        if process is not None:
            process.terminate()
            process.wait(30)
        _stop(old)
    assert old_result == {"code": 0}
    assert launcher.recorded_port(old_home) == port


@pytest.mark.skipif(sys.platform == "win32", reason="Windows 不看这几位：权限跟着上一层文件夹的 ACL 走")
@pytest.mark.parametrize("before", ["还没有", "老版本建的 0755"], ids=["absent", "old-0755"])
@pytest.mark.usefixtures("usual_umask")
def test_the_data_folder_is_only_for_the_owner(tmp_path: Path, before: str) -> None:
    """书、设置、日志都在 data/：启动以后只给本人进（0700），书文件不用一个个改（上一层进不来就读不到）。"""
    home = tmp_path / "NavelStar"
    data = home / "data"
    if before == "老版本建的 0755":
        data.mkdir(parents=True)
        data.chmod(0o755)
    thread, result = _start(home, open_page=False)
    try:
        assert _running(home) is not None
        assert stat.S_IMODE(data.stat().st_mode) == 0o700
    finally:
        _stop(thread)
    assert result == {"code": 0}


def test_the_last_book_opens_by_itself(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # 书在 <运行文件夹>/data 下，设置里记着上一次那本：启动器起来就是它（后端的「重启自动开书」照旧）。
    from backend.settings import save_last_package
    from backend.storage import sample_seed, seed_package

    home = tmp_path / "NavelStar"
    (home / "data").mkdir(parents=True)
    seed_package(home / "data" / "巡夜录.navelstar")
    monkeypatch.setenv("NAVELSTAR_HOME", str(home))
    monkeypatch.delenv("NAVELSTAR_CONFIG_HOME", raising=False)
    save_last_package("巡夜录.navelstar", 3)
    thread, result = _start(home, open_page=False)
    try:
        record = _running(home)
        assert record is not None
        with urllib.request.urlopen(record["url"] + "work", timeout=5) as answer:
            assert json.loads(answer.read())["title"] == sample_seed()["title"]
    finally:
        _stop(thread)
    assert result == {"code": 0}


# ---------------------------------------------------------------------------
# 升级后浏览器还在用旧页面（作者 11-13，单子 order-stale-page-cache）：开浏览器的地址带 ?v=<版本>，两处都带；窗口里那行地址照旧不带。
# ---------------------------------------------------------------------------
STALE_VERSION = "20261113-abc1234"


def _packaged_version(home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """便携版的新布局：代码在 `<home>/versions/<版本>/app/`，VERSION 在 `versions/<版本>/`，运行文件夹根上没有。"""
    app_dir = home / "versions" / STALE_VERSION / "app"
    app_dir.mkdir(parents=True)
    (app_dir.parent / "VERSION").write_text(STALE_VERSION + "\n", encoding="utf-8")
    monkeypatch.setattr(data_migration, "_APP_DIR", app_dir)


def test_a_fresh_launch_opens_the_page_at_an_address_with_this_version_and_shows_the_plain_one(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, opened: list[str], capsys: pytest.CaptureFixture[str],
) -> None:
    """新起服务那一处。从 local-41（含）以前升上来的那一次：旧页面在缓存里没有 no-cache，同一个地址照旧拿缓存，换一个地址才绕得开。
    记下的地址（.running.json）、窗口里那行照旧不带。变异点：开浏览器不带 ?v=。"""
    home = tmp_path / "NavelStar"
    _packaged_version(home, monkeypatch)
    thread, result = _start(home)
    try:
        record = _running(home)
        assert record is not None
        url = record["url"]
        assert url == f"http://127.0.0.1:{record['port']}/"
        _wait(lambda: bool(opened))
        assert opened == [f"{url}?v={STALE_VERSION}"]
    finally:
        _stop(thread)
    assert result == {"code": 0}
    shown = capsys.readouterr().out
    assert f"页面地址：{url}（" in shown and "?v=" not in shown


def test_a_second_launch_opens_the_running_one_at_an_address_with_this_version_too(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, opened: list[str], capsys: pytest.CaptureFixture[str],
) -> None:
    """「已经开着一个」那一处：不起服务，只开页面，地址同样带 ?v=；窗口里那句照旧不带。变异点：这一处漏了。"""
    home = tmp_path / "NavelStar"
    (home / "data").mkdir(parents=True)
    _packaged_version(home, monkeypatch)
    running = _answering_server()
    try:
        url = f"http://127.0.0.1:{running.server_address[1]}/"
        record = {"pid": os.getpid(), "port": running.server_address[1], "url": url, "home": str(home.resolve())}
        (home / "data" / ".running.json").write_text(json.dumps(record), encoding="utf-8")
        monkeypatch.setattr(launcher, "start_service", lambda *args: pytest.fail("已经开着一个，不该再起服务"))
        assert launcher.run(home) == 0
        assert opened == [f"{url}?v={STALE_VERSION}"]
        assert _running(home) == record
    finally:
        running.shutdown()
        running.server_close()
    shown = capsys.readouterr().out
    assert f"页面地址：{url}" in shown and "?v=" not in shown


@pytest.mark.parametrize(("url", "expected"), [
    ("http://127.0.0.1:7461/", "http://127.0.0.1:7461/?v=dev"),
    ("http://127.0.0.1:7461/?from=launcher", "http://127.0.0.1:7461/?from=launcher&v=dev"),
])
def test_the_version_is_added_to_whatever_address_was_recorded(url: str, expected: str) -> None:
    assert launcher.page_url(url) == expected
