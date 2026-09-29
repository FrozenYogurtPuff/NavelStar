"""Windows 解压即用版的启动器（作者 09-29：「自动找没被占用的端口，打开窗口，关窗口就退出」）。

开窗口、找 Edge 换成假的：假窗口进程的 `wait()` 一直等到测试把它「关掉」。启动器在后台线程里跑，
真起一个 uvicorn，在真端口上答话。
"""
from __future__ import annotations

import json
import os
import socket
import subprocess
import sys
import tempfile
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from backend import launcher


class FakeWindow:
    def __init__(self, *, closed: bool = False) -> None:
        self.closed = threading.Event()
        if closed:
            self.closed.set()
        self.returncode: int | None = None

    def wait(self) -> int:
        self.closed.wait()
        self.returncode = 0
        return 0


@pytest.fixture(autouse=True)
def restore_process_state(monkeypatch: pytest.MonkeyPatch) -> None:
    """启动器改进程环境和临时目录：先登记，测完原样还回去。"""
    for name in ("NAVELSTAR_HOME", "NAVELSTAR_CONFIG_HOME", "NAVELSTAR_WORKS_HOME", "NAVELSTAR_WEB_DIR", "TMP", "TEMP", "TMPDIR"):
        if name in os.environ:
            monkeypatch.setenv(name, os.environ[name])
        else:
            monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(tempfile, "tempdir", tempfile.tempdir)
    monkeypatch.setattr(launcher, "alert", lambda message: None)
    # 测试里的窗口开不了几秒就关：交接判定关掉（0 秒），别把「关了」当成「交接了」；交接那一条自己设回来。
    monkeypatch.setattr(launcher, "HANDOFF_SECONDS", 0.0)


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
    return thread, result


def _fake_edge(monkeypatch: pytest.MonkeyPatch, window: FakeWindow) -> list[tuple[str, str, str]]:
    opened: list[tuple[str, str, str]] = []

    def open_app_window(browser: Path, url: str, profile: Path) -> FakeWindow:
        opened.append((str(browser), url, str(profile)))
        return window

    monkeypatch.setattr(launcher, "find_app_browser", lambda env=None: Path("/fake/msedge.exe"))
    monkeypatch.setattr(launcher, "open_app_window", open_app_window)
    return opened


def test_closing_the_window_stops_the_service_and_the_launcher(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    home = tmp_path / "NavelStar"
    window = FakeWindow()
    opened = _fake_edge(monkeypatch, window)
    thread, result = _start(home)
    try:
        _wait(lambda: _running(home) is not None and bool(opened))
        record = _running(home)
        assert record is not None
        url = record["url"]
        assert record["pid"] == os.getpid() and url == f"http://127.0.0.1:{record['port']}/"
        assert opened == [("/fake/msedge.exe", url, str(home.resolve() / "data" / ".window"))]
        time.sleep(0.5)
        # 窗口还开着：启动器在等它，服务在答话。
        assert thread.is_alive()
        assert launcher.answers(url)
    finally:
        window.closed.set()
    thread.join(20)
    assert not thread.is_alive() and result == {"code": 0}
    assert not launcher.answers(url, timeout=1.0)
    assert _running(home) is None


def test_a_window_handed_off_to_a_running_browser_falls_back_to_idle(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # 同一个窗口配置已经有浏览器在跑时，新拉起的 msedge.exe 把窗口交给那个老进程、自己马上退出：
    # 窗口其实还开着，不能当作关了就停服务；改成没人用了再退。
    home = tmp_path / "NavelStar"
    _fake_edge(monkeypatch, FakeWindow(closed=True))
    monkeypatch.setattr(launcher, "HANDOFF_SECONDS", 5.0)
    monkeypatch.setattr(launcher, "IDLE_SECONDS", 2)
    thread, result = _start(home)
    _wait(lambda: _running(home) is not None)
    record = _running(home)
    assert record is not None
    time.sleep(1)
    assert thread.is_alive() and launcher.answers(record["url"])
    thread.join(30)
    assert result == {"code": 0} and not launcher.answers(record["url"], timeout=1.0)


def test_edge_first_then_chrome_then_nothing(tmp_path: Path) -> None:
    env = {name: str(tmp_path / key) for name, key in (("ProgramFiles(x86)", "pf86"), ("ProgramFiles", "pf"), ("LOCALAPPDATA", "local"))}
    edge = tmp_path / "pf86" / "Microsoft" / "Edge" / "Application" / "msedge.exe"
    chrome = tmp_path / "local" / "Google" / "Chrome" / "Application" / "chrome.exe"
    assert launcher.find_app_browser(env) is None
    chrome.parent.mkdir(parents=True)
    chrome.write_bytes(b"")
    assert launcher.find_app_browser(env) == chrome
    edge.parent.mkdir(parents=True)
    edge.write_bytes(b"")
    assert launcher.find_app_browser(env) == edge


def test_without_edge_or_chrome_the_default_browser_opens_and_the_service_quits_when_idle(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    home = tmp_path / "NavelStar"
    opened: list[str] = []
    monkeypatch.setattr(launcher, "find_app_browser", lambda env=None: None)
    monkeypatch.setattr(launcher, "open_default_browser", opened.append)
    monkeypatch.setattr(launcher, "IDLE_SECONDS", 1)
    thread, result = _start(home)
    thread.join(30)
    assert not thread.is_alive() and result == {"code": 0}
    assert len(opened) == 1 and opened[0].startswith("http://127.0.0.1:")
    assert not launcher.answers(opened[0], timeout=1.0)
    assert _running(home) is None


def test_a_second_launch_only_opens_another_window(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    home = tmp_path / "NavelStar"
    first, first_result = _start(home, no_window=True)
    try:
        _wait(lambda: _running(home) is not None)
        record = _running(home)
        assert record is not None
        started: list[str] = []
        real_start = launcher.start_service

        def counting_start(app: Any) -> Any:
            started.append("service")
            return real_start(app)

        monkeypatch.setattr(launcher, "start_service", counting_start)
        opened = _fake_edge(monkeypatch, FakeWindow(closed=True))
        assert launcher.run(home) == 0
        assert started == []
        assert [url for _, url, _ in opened] == [record["url"]]
        assert _running(home) == record
    finally:
        launcher.stop_requested.set()
    first.join(20)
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
        json.dumps({"pid": dead.pid, "port": port, "url": f"http://127.0.0.1:{port}/"}), encoding="utf-8",
    )
    thread, result = _start(home, no_window=True)
    try:
        _wait(lambda: (_running(home) or {}).get("pid") == os.getpid())
    finally:
        launcher.stop_requested.set()
    thread.join(20)
    assert result == {"code": 0} and _running(home) is None


def test_everything_stays_in_the_run_folders_data(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    home = tmp_path / "NavelStar"
    web = home / "app" / "web"
    web.mkdir(parents=True)
    (web / "index.html").write_text("<title>NavelStar</title>", encoding="utf-8")
    (home / "data" / "tmp").mkdir(parents=True)
    (home / "data" / "tmp" / "leftover.txt").write_text("上一次的", encoding="utf-8")
    user_home = Path(os.environ["HOME"])
    before = sorted(user_home.rglob("*")) if user_home.exists() else []
    window = FakeWindow()
    _fake_edge(monkeypatch, window)
    thread, result = _start(home)
    try:
        _wait(lambda: _running(home) is not None)
        record = _running(home)
        assert record is not None
        import urllib.request

        with urllib.request.urlopen(record["url"], timeout=5) as page:
            assert b"<title>NavelStar</title>" in page.read()
        request = urllib.request.Request(
            record["url"] + "api/settings/provider", method="PUT",
            data=json.dumps({"profileId": "default", "baseUrl": "http://fake/v1", "apiKey": "test-key", "enabledModels": []}).encode(),
            headers={"content-type": "application/json"},
        )
        with urllib.request.urlopen(request, timeout=5) as saved:
            assert saved.status == 200
        assert os.environ["NAVELSTAR_HOME"] == str(home.resolve())
        assert os.environ["TMP"] == str(home.resolve() / "data" / "tmp")
        assert not (home / "data" / "tmp" / "leftover.txt").exists()
    finally:
        window.closed.set()
    thread.join(20)
    assert result == {"code": 0}
    data = home / "data"
    assert "test-key" in (data / "settings.json").read_text(encoding="utf-8")
    assert (data / "logs" / "navelstar.log").is_file()
    assert (sorted(user_home.rglob("*")) if user_home.exists() else []) == before


def test_a_taken_port_is_not_handed_out_again() -> None:
    taken = socket.socket()
    taken.bind(("127.0.0.1", 0))
    taken.listen()
    try:
        fresh = launcher.bind_free_port()
        try:
            assert fresh.getsockname()[1] != taken.getsockname()[1]
            fresh.listen()
        finally:
            fresh.close()
    finally:
        taken.close()


def test_a_failed_launch_says_where_the_log_is(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    home = tmp_path / "NavelStar"
    said: list[str] = []
    monkeypatch.setattr(launcher, "alert", said.append)

    def broken(**_options: Any) -> Any:
        raise RuntimeError("起不来")

    monkeypatch.setattr("backend.app.create_app", broken)
    assert launcher.run(home) == 1
    assert len(said) == 1 and "起不来" in said[0] and "data\\logs\\navelstar.log" in said[0]
    assert "起不来" in (home / "data" / "logs" / "navelstar.log").read_text(encoding="utf-8")


@pytest.mark.skipif(sys.platform == "win32", reason="SIGTERM 的收尾在 Windows 上由自动打包那一单的冒烟测试核")
def test_the_module_entry_serves_without_a_window_and_stops_on_a_signal(tmp_path: Path) -> None:
    # 给自动打包冒烟测试用的那条路：python -m backend.launcher --home <运行文件夹> --no-window。
    import signal
    import site
    import urllib.request

    home = tmp_path / "NavelStar"
    env = {**os.environ, "PYTHONUSERBASE": site.USER_BASE or ""}
    process = subprocess.Popen(
        [sys.executable, "-m", "backend.launcher", "--home", str(home), "--no-window"],
        cwd=Path(__file__).resolve().parents[2], env=env,
    )
    try:
        _wait(lambda: _running(home) is not None or process.poll() is not None, timeout=60)
        record = _running(home)
        assert record is not None, f"启动器退出了：{process.returncode}"
        assert record["pid"] == process.pid
        with urllib.request.urlopen(record["url"] + "packages", timeout=5) as answer:
            assert answer.status == 200
        process.send_signal(signal.SIGTERM)
        assert process.wait(30) == 0
    finally:
        if process.poll() is None:
            process.kill()
    assert _running(home) is None
    assert (home / "data" / "logs" / "navelstar.log").is_file()


def test_the_last_book_opens_by_itself(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # 书在 <运行文件夹>/data 下，设置里记着上一次那本：启动器起来就是它（后端的「重启自动开书」照旧）。
    import urllib.request

    from backend.settings import save_last_package
    from backend.storage import sample_seed, seed_package

    home = tmp_path / "NavelStar"
    (home / "data").mkdir(parents=True)
    seed_package(home / "data" / "巡夜录.navelstar")
    monkeypatch.setenv("NAVELSTAR_HOME", str(home))
    monkeypatch.delenv("NAVELSTAR_CONFIG_HOME", raising=False)
    save_last_package("巡夜录.navelstar", 3)
    assert (home / "data" / "settings.json").is_file()
    window = FakeWindow()
    _fake_edge(monkeypatch, window)
    thread, result = _start(home)
    try:
        _wait(lambda: _running(home) is not None)
        record = _running(home)
        assert record is not None
        with urllib.request.urlopen(record["url"] + "work", timeout=5) as answer:
            assert json.loads(answer.read())["title"] == sample_seed()["title"]
    finally:
        window.closed.set()
    thread.join(20)
    assert result == {"code": 0}
