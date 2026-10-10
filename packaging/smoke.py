"""解压即用版的冒烟测试（Windows / Mac 同一份）：把 zip 解压到带中文和空格的路径，照作者的用法跑一遍。

    python packaging/smoke.py dist/NavelStar-<目标>-<版本>.zip [--dest <解压到哪>] [--logs-out <日志放哪>]

一步一步来，哪一步不对就停下、写明是第几步、为什么（``[smoke] ✗ 第 N 步「……」``），退出码 1：

  1 解压            Windows 用 Expand-Archive、Mac 用 ditto（和双击解压同一套），核中文文件名、可执行位
  2 起服务          <运行时 python> -m backend.launcher --home <根> --no-browser → 等 data/.running.json
  3 页面和接口      GET / 出 index.html（连它引的脚本）、GET /api/work 答话（没开书 409 也算）、
                    GET /api/skills 列出仓库 backend/builtin_skills 里的每个内置技能（data/ 是空的，只能是包里带的）
  4 建书            用接口建一本中文名的书 → data/<书名>.navelstar；选中它、GET /api/work 出这本书
  5 存模型配置      存一个假密钥的模型配置 → data/settings.json 里有；用户目录下什么都没多
  6 单实例          服务开着再起一次 → 很快退出、端口不变、还是原来那一个服务
  7 停              Windows 发 CTRL_BREAK_EVENT、Mac 发 SIGTERM → 退出码 0、.running.json 删掉、端口不再监听
  8 Windows 额外    NavelStar.bat 在新控制台里起 → 关掉那个窗口（WM_CLOSE，等于点右上角的叉）→ 5 秒内退出、收尾
  8 Mac 额外        整个文件夹打上隔离标记 → 跑真的 NavelStar.command → 标记被去掉 → SIGTERM 停
  9 用户目录        全程结束再核一次：用户目录下什么都没多

浏览器：``BROWSER`` 指到一个只记地址的小脚本，不真开浏览器；第 8 步顺带核「启动后打开了页面地址」。
"""
from __future__ import annotations

import argparse
import ctypes
import json
import os
import re
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request
import zipfile
from pathlib import Path
from typing import Any

REPO = Path(__file__).resolve().parents[1]
WINDOWS = sys.platform == "win32"
MACOS = sys.platform == "darwin"
BOOK = "冒烟 测试之书"
FAKE_KEY = "smoke-fake-key-0000"  # 假的：长得不像任何一家的密钥
PROFILE = "smoke-profile"
QUARANTINE = "com.apple.quarantine"

OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))  # 本机回环，不走任何代理


class SmokeFailure(AssertionError):
    pass


def say(message: str) -> None:
    print(f"[smoke] {message}", flush=True)


def check(condition: object, message: str) -> None:
    if not condition:
        raise SmokeFailure(message)


# --------------------------------------------------------------------------- 小工具


def http(method: str, url: str, body: Any = None, timeout: float = 30.0) -> tuple[int, str, bytes]:
    data = None if body is None else json.dumps(body, ensure_ascii=False).encode("utf-8")
    headers = {} if data is None else {"Content-Type": "application/json"}
    request = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with OPENER.open(request, timeout=timeout) as response:
            return response.status, response.headers.get("Content-Type", ""), response.read()
    except urllib.error.HTTPError as exc:
        return exc.code, exc.headers.get("Content-Type", ""), exc.read()


def port_listening(port: int) -> bool:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.settimeout(2.0)
        return sock.connect_ex(("127.0.0.1", port)) == 0


def pid_alive(pid: int) -> bool:
    if WINDOWS:
        kernel32 = ctypes.windll.kernel32  # type: ignore[attr-defined]
        handle = kernel32.OpenProcess(0x1000, False, pid)
        if not handle:
            return False
        code = ctypes.c_ulong()
        ok = kernel32.GetExitCodeProcess(handle, ctypes.byref(code))
        kernel32.CloseHandle(handle)
        return bool(ok) and code.value == 259
    try:
        os.kill(pid, 0)
    except ProcessLookupError:
        return False
    except PermissionError:
        return True
    return True


def read_json(path: Path) -> dict[str, Any] | None:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None
    return value if isinstance(value, dict) else None


def snapshot(roots: list[Path]) -> dict[str, tuple[int, int]]:
    """用户目录那几处的全部文件：相对路径 → (大小, 修改时间)。目录本身不存在也记一笔。"""
    seen: dict[str, tuple[int, int]] = {}
    for root in roots:
        if not root.exists():
            continue
        seen[str(root)] = (-1, 0)
        for dirpath, _dirnames, filenames in os.walk(root):
            for name in filenames:
                path = Path(dirpath, name)
                try:
                    info = path.stat()
                except OSError:
                    continue
                seen[str(path)] = (info.st_size, info.st_mtime_ns)
    return seen


def user_dirs() -> list[Path]:
    home = Path(os.environ["USERPROFILE"]) if WINDOWS else Path.home()
    return [home / ".config" / "navelstar", home / "NavelStar"]


def child_env(extra: dict[str, str]) -> dict[str, str]:
    """像一台干净的机器：去掉会改 Python 行为和把书、设置引到别处的变量。"""
    env = {
        key: value
        for key, value in os.environ.items()
        if not key.upper().startswith(("NAVELSTAR_", "PYTHON", "VIRTUAL_ENV", "CONDA", "__PYVENV"))
    }
    env.update(extra)
    return env


# --------------------------------------------------------------------------- 冒烟


class Smoke:
    def __init__(self, zip_path: Path, dest: Path, logs: Path) -> None:
        self.zip_path = zip_path.resolve()
        self.dest = dest
        self.home = dest / "NavelStar"
        self.logs = logs
        self.processes: list[subprocess.Popen[bytes]] = []
        self.handles: list[Any] = []
        self.user_before: dict[str, tuple[int, int]] = {}
        self.browser_log = logs / "browser-opened.txt"
        self.browser_cmd = self._write_browser_recorder()

    # ---------------------------------------------------------------- 准备

    def _write_browser_recorder(self) -> str:
        """``BROWSER`` 指向它：launcher 调「打开默认浏览器」时只把地址记下来。"""
        self.logs.mkdir(parents=True, exist_ok=True)
        if WINDOWS:
            script = self.logs / "record-browser.cmd"
            script.write_text(f'@echo %~1>>"{self.browser_log}"\r\n', encoding="utf-8")
        else:
            script = self.logs / "record-browser.sh"
            script.write_text(f"#!/bin/sh\nprintf '%s\\n' \"$1\" >> '{self.browser_log}'\n", encoding="utf-8")
            script.chmod(0o755)
        return str(script)

    @property
    def data(self) -> Path:
        return self.home / "data"

    @property
    def running(self) -> Path:
        return self.data / ".running.json"

    @property
    def python(self) -> Path:
        return self.home / ("runtime/python/python.exe" if WINDOWS else "runtime/python/bin/python3")

    def launcher_env(self) -> dict[str, str]:
        extra = {"BROWSER": self.browser_cmd}
        if not WINDOWS:
            # Mac 的 NavelStar.command 就是这么设的（Windows 靠 ._pth，不认 PYTHONPATH）。
            extra.update({"PYTHONPATH": str(self.home / "app"), "PYTHONNOUSERSITE": "1"})
        return child_env(extra)

    def spawn(self, args: list[str], log_name: str, env: dict[str, str], **kwargs: Any) -> subprocess.Popen[bytes]:
        log = (self.logs / log_name).open("wb")
        process = subprocess.Popen(
            args, cwd=self.dest, env=env, stdin=subprocess.DEVNULL, stdout=log, stderr=subprocess.STDOUT, **kwargs
        )
        log.close()
        self.processes.append(process)
        return process

    def launch(self, log_name: str) -> subprocess.Popen[bytes]:
        flags = subprocess.CREATE_NEW_PROCESS_GROUP if WINDOWS else 0  # type: ignore[attr-defined]
        return self.spawn(
            [str(self.python), "-m", "backend.launcher", "--home", str(self.home), "--no-browser"],
            log_name, self.launcher_env(), creationflags=flags,
        )

    def log_text(self, log_name: str) -> str:
        path = self.logs / log_name
        return path.read_text(encoding="utf-8", errors="replace") if path.is_file() else ""

    def wait_running(self, process: subprocess.Popen[bytes] | None, log_name: str, timeout: float = 180.0) -> dict[str, Any]:
        deadline = time.monotonic() + timeout
        while time.monotonic() < deadline:
            record = read_json(self.running)
            if record is not None and isinstance(record.get("port"), int):
                return record
            if process is not None and process.poll() is not None:
                raise SmokeFailure(
                    f"launcher 没写 .running.json 就退出了（退出码 {process.returncode}）：\n{self.log_text(log_name)}"
                )
            time.sleep(0.2)
        raise SmokeFailure(f"{int(timeout)} 秒内没等到 {self.running}：\n{self.log_text(log_name)}")

    def stop_signal(self, process: subprocess.Popen[bytes]) -> None:
        if WINDOWS:
            process.send_signal(signal.CTRL_BREAK_EVENT)  # type: ignore[attr-defined]
        else:
            process.send_signal(signal.SIGTERM)

    def wait_gone(self, record: dict[str, Any], seconds: float) -> None:
        deadline = time.monotonic() + seconds
        while time.monotonic() < deadline and (self.running.exists() or port_listening(record["port"])):
            time.sleep(0.1)
        check(not self.running.exists(), f"{seconds:g} 秒后 .running.json 还在：{self.running}")
        check(not port_listening(record["port"]), f"{seconds:g} 秒后端口 {record['port']} 还在监听")

    # ---------------------------------------------------------------- 步骤

    def step_extract(self) -> None:
        if self.home.exists():
            # 只清自己上一次解压出来的那一份。
            check((self.home / "VERSION").is_file(), f"{self.home} 已存在、又不像上一次冒烟解压的：不动它，换个 --dest")
            shutil.rmtree(self.home)
        self.dest.mkdir(parents=True, exist_ok=True)
        if WINDOWS:
            env = child_env({"SMOKE_ZIP": str(self.zip_path), "SMOKE_DEST": str(self.dest)})
            command = "$ErrorActionPreference='Stop'; Expand-Archive -LiteralPath $env:SMOKE_ZIP -DestinationPath $env:SMOKE_DEST -Force"
            result = subprocess.run(["powershell", "-NoProfile", "-NonInteractive", "-Command", command], env=env, check=False)
        elif MACOS:
            result = subprocess.run(["ditto", "-x", "-k", str(self.zip_path), str(self.dest)], check=False)
        else:
            with zipfile.ZipFile(self.zip_path) as zf:
                zf.extractall(self.dest)
            result = subprocess.CompletedProcess([], 0)
        check(result.returncode == 0, f"解压失败（退出码 {result.returncode}）")
        launcher = self.home / ("NavelStar.bat" if WINDOWS else "NavelStar.command")
        for required in (launcher, self.home / "使用说明.txt", self.home / "VERSION", self.python):
            check(required.exists(), f"解压后没有 {required}")
        check(not self.data.exists(), "包里不该带 data/")
        if not WINDOWS:
            check(os.access(launcher, os.X_OK), f"解压后 {launcher.name} 没有可执行权限")
            check(os.access(self.python.resolve(), os.X_OK), f"解压后 {self.python} 没有可执行权限")
        say(f"  解压到 {self.home}（{(self.home / 'VERSION').read_text(encoding='utf-8').strip()}）")

    def step_start(self) -> None:
        self.first = self.launch("launcher-1.log")
        self.record = self.wait_running(self.first, "launcher-1.log")
        check(self.record.get("pid") == self.first.pid,
              f".running.json 的 pid {self.record.get('pid')} 不是起的那个进程 {self.first.pid}")
        check(Path(str(self.record.get("home"))).resolve() == self.home.resolve(),
              f".running.json 的 home 是 {self.record.get('home')}")
        self.url = str(self.record["url"])
        say(f"  服务在 {self.url}（pid {self.first.pid}）")

    def step_page_and_api(self) -> None:
        status, kind, body = http("GET", self.url)
        text = body.decode("utf-8", errors="replace")
        check(status == 200 and "text/html" in kind and "<html" in text.lower(), f"GET / 回 {status} {kind}：{text[:200]}")
        script = re.search(r'<script[^>]*\bsrc="([^"]+)"', text)
        check(script, "index.html 里没有 <script src=…>")
        asset = script.group(1) if script else ""
        status, kind, _ = http("GET", self.url.rstrip("/") + "/" + asset.lstrip("/"))
        check(status == 200 and "javascript" in kind, f"GET {asset} 回 {status} {kind}")
        status, _, body = http("GET", self.url + "api/work")
        check(status in (200, 409), f"GET /api/work 回 {status}：{body[:200]!r}")
        say(f"  GET / → 200 html，{asset} → 200，GET /api/work → {status}")
        # 内置技能：data/ 刚建、里面没有 skills/，列得出来的只能是包里 app/backend/builtin_skills 带的那几个。
        expected = sorted(
            entry.name for entry in (REPO / "backend" / "builtin_skills").iterdir()
            if entry.is_dir() and not entry.name.startswith(".")
        )
        status, _, body = http("GET", self.url + "api/skills")
        check(status == 200, f"GET /api/skills 回 {status}：{body.decode('utf-8', errors='replace')[:300]}")
        skills = json.loads(body).get("skills", [])
        usable = sorted(
            str(skill.get("id")) for skill in skills
            if skill.get("source") == "builtin" and skill.get("error") is None and skill.get("enabled") is True
        )
        check(usable == expected, f"GET /api/skills 列出的内置技能是 {usable}，仓库里是 {expected}：{skills}")
        say(f"  GET /api/skills 列出内置技能 {'、'.join(usable)}")

    def step_create_book(self) -> None:
        status, _, body = http("POST", self.url + "api/packages", {"name": BOOK})
        check(status == 200, f"建书回 {status}：{body.decode('utf-8', errors='replace')[:300]}")
        name = json.loads(body)["name"]
        check(name == f"{BOOK}.navelstar", f"建书回的名字是 {name!r}")
        package = self.data / name
        check((package / "work.sqlite3").is_file(), f"{package} 里没有 work.sqlite3")
        status, _, body = http("POST", self.url + "api/packages/select", {"name": name})
        check(status == 200, f"选中这本书回 {status}：{body.decode('utf-8', errors='replace')[:300]}")
        status, _, body = http("GET", self.url + "api/work")
        check(status == 200, f"选中之后 GET /api/work 回 {status}：{body.decode('utf-8', errors='replace')[:300]}")
        title = json.loads(body).get("title")
        check(title == BOOK, f"GET /api/work 的书名是 {title!r}")
        say(f"  {package.relative_to(self.home)} 建好、选中，GET /api/work 出《{title}》")

    def step_save_model(self) -> None:
        status, _, body = http("PUT", self.url + "api/settings/provider", {
            "baseUrl": "https://example.invalid/v1", "apiKey": FAKE_KEY, "enabledModels": ["smoke-model"],
            "profileId": PROFILE, "name": "冒烟",
        })
        check(status == 200, f"存模型配置回 {status}：{body.decode('utf-8', errors='replace')[:300]}")
        settings = read_json(self.data / "settings.json")
        check(settings is not None, f"{self.data / 'settings.json'} 不存在或读不出来")
        profiles = [p for p in (settings or {}).get("profiles", []) if isinstance(p, dict) and p.get("id") == PROFILE]
        check(profiles and profiles[0].get("apiKey") == FAKE_KEY, f"data/settings.json 里没有刚存的配置：{settings}")
        check((settings or {}).get("lastPackage") == f"{BOOK}.navelstar", "data/settings.json 没记上一次打开的书")
        self.check_user_dirs()
        say("  data/settings.json 里有刚存的配置和上一次打开的书；用户目录下什么都没多")

    def check_user_dirs(self) -> None:
        after = snapshot(user_dirs())
        added = sorted(set(after) - set(self.user_before))
        changed = sorted(key for key in set(after) & set(self.user_before) if after[key] != self.user_before[key])
        check(not added and not changed, f"用户目录下多了 / 改了东西：多了 {added}，改了 {changed}")

    def step_single_instance(self) -> None:
        second = self.launch("launcher-2.log")
        try:
            code = second.wait(timeout=30)
        except subprocess.TimeoutExpired:
            raise SmokeFailure(f"第二次启动 30 秒还没退出（又常驻了一个？）：\n{self.log_text('launcher-2.log')}") from None
        check(code == 0, f"第二次启动退出码 {code}：\n{self.log_text('launcher-2.log')}")
        check("已经在运行" in self.log_text("launcher-2.log"), f"第二次启动没说「已经在运行」：\n{self.log_text('launcher-2.log')}")
        now = read_json(self.running)
        check(now == self.record, f".running.json 变了：{now}，原来是 {self.record}")
        check(self.first.poll() is None, "第二次启动之后，原来那个服务没了")
        status, _, _ = http("GET", self.url + "api/work")
        check(status == 200, f"第二次启动之后，原来那个服务回 {status}")
        say(f"  第二次启动退出码 0、说「已经在运行」；还是 pid {self.first.pid}、端口 {self.record['port']}")

    def step_stop(self) -> None:
        self.stop_signal(self.first)
        try:
            code = self.first.wait(timeout=30)
        except subprocess.TimeoutExpired:
            raise SmokeFailure("发了停止信号 30 秒还没退出") from None
        check(code == 0, f"停止后退出码 {code}：\n{self.log_text('launcher-1.log')}")
        self.wait_gone(self.record, 5.0)
        output = self.log_text("launcher-1.log")
        check("正在运行" in output and "正在退出" in output, f"窗口里的字不对：\n{output}")
        say(f"  {'CTRL_BREAK_EVENT' if WINDOWS else 'SIGTERM'} → 退出码 0、.running.json 删掉、端口不再监听")

    def step_windows_console(self) -> None:
        self.browser_log.unlink(missing_ok=True)
        bat = self.home / "NavelStar.bat"
        console = subprocess.Popen(
            ["cmd.exe", "/c", str(bat)], cwd=self.home, env=child_env({"BROWSER": self.browser_cmd}),
            creationflags=subprocess.CREATE_NEW_CONSOLE,  # type: ignore[attr-defined]
        )
        self.processes.append(console)
        record = self.wait_running(console, "(新控制台，输出在那个窗口里)")
        pid = int(record["pid"])
        kernel32 = win32()
        handle = kernel32.OpenProcess(0x00100000 | 0x1000, False, pid)  # SYNCHRONIZE | QUERY_LIMITED_INFORMATION
        check(handle, f"打不开 launcher 进程 {pid}")
        self.handles.append(handle)
        self.wait_browser(str(record["url"]))
        window = find_console_window({console.pid, pid})
        say(f"  NavelStar.bat 起来了（cmd {console.pid} → python {pid}），窗口「{window[1]}」；发 WM_CLOSE")
        post_close(window[0])
        started = time.monotonic()
        waited = kernel32.WaitForSingleObject(handle, 5000)
        elapsed = time.monotonic() - started
        check(waited == 0, "关掉控制台窗口 5 秒后 launcher 进程还在")
        check(not self.running.exists(), f"关掉控制台窗口后 .running.json 还在（没收尾）：{read_json(self.running)}")
        check(not port_listening(int(record["port"])), "关掉控制台窗口后端口还在监听")
        say(f"  关窗口后 {elapsed:.1f} 秒进程退出，.running.json 删掉、端口不再监听")

    def step_macos_command(self) -> None:
        self.browser_log.unlink(missing_ok=True)
        value = f"0081;{int(time.time()):08x};Safari;"
        result = subprocess.run(["xattr", "-w", "-r", QUARANTINE, value, str(self.home)], check=False)
        check(result.returncode == 0, "打隔离标记失败")
        real_python = self.python.resolve()
        check(has_quarantine(real_python), f"{real_python} 上没打上隔离标记，这一步验不了")
        command = self.home / "NavelStar.command"
        process = self.spawn([str(command)], "command.log", child_env({"BROWSER": self.browser_cmd}))
        record = self.wait_running(process, "command.log")
        check(record.get("pid") == process.pid, f"python 不是 exec 起来的：.running.json 的 pid {record.get('pid')}，command 的 pid {process.pid}")
        self.wait_browser(str(record["url"]))
        still = [str(p) for p in (real_python, self.python, command, self.home) if has_quarantine(p)]
        check(not still, f"NavelStar.command 跑过之后这些还带着隔离标记：{still}")
        process.send_signal(signal.SIGTERM)
        code = process.wait(timeout=30)
        check(code == 0, f"SIGTERM 后退出码 {code}：\n{self.log_text('command.log')}")
        self.wait_gone(record, 5.0)
        say("  NavelStar.command 去掉了隔离标记、打开了页面地址；SIGTERM → 退出码 0、收尾")

    def wait_browser(self, url: str) -> None:
        deadline = time.monotonic() + 15
        while time.monotonic() < deadline:
            if self.browser_log.is_file() and url in self.browser_log.read_text(encoding="utf-8", errors="replace"):
                return
            time.sleep(0.2)
        opened = self.browser_log.read_text(encoding="utf-8", errors="replace") if self.browser_log.is_file() else "（没调）"
        raise SmokeFailure(f"启动后没用浏览器打开 {url}；BROWSER 记到的：{opened!r}")

    # ---------------------------------------------------------------- 收尾

    def cleanup(self) -> None:
        for process in self.processes:
            if process.poll() is None:
                process.kill()
        record = read_json(self.running)
        if record is not None and isinstance(record.get("pid"), int) and pid_alive(record["pid"]):
            try:
                os.kill(record["pid"], signal.SIGTERM)
            except OSError:
                pass
        if WINDOWS:
            for handle in self.handles:
                win32().CloseHandle(handle)
        logs = self.data / "logs"
        if logs.is_dir():
            shutil.copytree(logs, self.logs / "data-logs", dirs_exist_ok=True)


def has_quarantine(path: Path) -> bool:
    return subprocess.run(["xattr", "-p", QUARANTINE, str(path)], capture_output=True, check=False).returncode == 0


def win32() -> Any:
    """kernel32，句柄一律按指针宽度传（默认的 int 会把 64 位句柄截断）。"""
    from ctypes import wintypes

    kernel32 = ctypes.WinDLL("kernel32", use_last_error=True)  # type: ignore[attr-defined]
    kernel32.OpenProcess.restype = wintypes.HANDLE
    kernel32.OpenProcess.argtypes = [wintypes.DWORD, wintypes.BOOL, wintypes.DWORD]
    kernel32.WaitForSingleObject.restype = wintypes.DWORD
    kernel32.WaitForSingleObject.argtypes = [wintypes.HANDLE, wintypes.DWORD]
    kernel32.CloseHandle.argtypes = [wintypes.HANDLE]
    return kernel32


def find_console_window(pids: set[int], timeout: float = 15.0) -> tuple[int, str]:
    """按标题找 NavelStar 那个控制台窗口（bat 里 ``title NavelStar``；跑命令时 cmd 会在后面接上命令行）。"""
    from ctypes import wintypes

    user32 = ctypes.WinDLL("user32", use_last_error=True)  # type: ignore[attr-defined]
    enum_proc = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)  # type: ignore[attr-defined]
    user32.EnumWindows.argtypes = [enum_proc, wintypes.LPARAM]
    user32.GetWindowTextLengthW.argtypes = [wintypes.HWND]
    user32.GetWindowTextW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    user32.GetClassNameW.argtypes = [wintypes.HWND, wintypes.LPWSTR, ctypes.c_int]
    user32.GetWindowThreadProcessId.argtypes = [wintypes.HWND, ctypes.POINTER(wintypes.DWORD)]
    found: list[tuple[int, str, int]] = []
    seen: list[str] = []

    def visit(hwnd: int, _: int) -> bool:
        length = user32.GetWindowTextLengthW(hwnd)
        buffer = ctypes.create_unicode_buffer(length + 1)
        user32.GetWindowTextW(hwnd, buffer, length + 1)
        klass = ctypes.create_unicode_buffer(256)
        user32.GetClassNameW(hwnd, klass, 256)
        owner = wintypes.DWORD()
        user32.GetWindowThreadProcessId(hwnd, ctypes.byref(owner))
        if buffer.value:
            seen.append(f"{klass.value}|{buffer.value}|{owner.value}")
        if "NavelStar" in buffer.value and klass.value in ("ConsoleWindowClass", "CASCADIA_HOSTING_WINDOW_CLASS"):
            found.append((hwnd, buffer.value, owner.value))
        return True

    callback = enum_proc(visit)
    deadline = time.monotonic() + timeout
    while time.monotonic() < deadline:
        found.clear()
        seen.clear()
        user32.EnumWindows(callback, 0)
        mine = [item for item in found if item[2] in pids] or found
        if len(mine) == 1:
            return mine[0][0], mine[0][1]
        time.sleep(0.3)
    raise SmokeFailure(f"{timeout:g} 秒内没找到唯一一个标题带 NavelStar 的控制台窗口；看得见的窗口：{seen[:40]}")


def post_close(hwnd: int) -> None:
    """WM_CLOSE：和作者点控制台窗口右上角的叉一样，conhost 收到后给里面的进程发 CTRL_CLOSE_EVENT。"""
    from ctypes import wintypes

    user32 = ctypes.WinDLL("user32", use_last_error=True)  # type: ignore[attr-defined]
    user32.PostMessageW.argtypes = [wintypes.HWND, wintypes.UINT, wintypes.WPARAM, wintypes.LPARAM]
    check(user32.PostMessageW(hwnd, 0x0010, 0, 0), f"PostMessageW 失败：{ctypes.get_last_error()}")  # type: ignore[attr-defined]


def default_dest() -> Path:
    if WINDOWS:
        return Path(os.environ.get("SystemDrive", "C:") + "\\") / "冒烟 测试"
    return Path(tempfile.gettempdir()) / "冒烟 测试"


def main(argv: list[str] | None = None) -> int:
    for stream in (sys.stdout, sys.stderr):
        reconfigure = getattr(stream, "reconfigure", None)
        if reconfigure is not None:
            reconfigure(encoding="utf-8", errors="replace")
    parser = argparse.ArgumentParser(description="NavelStar 解压即用版冒烟测试")
    parser.add_argument("zip", type=Path)
    parser.add_argument("--dest", type=Path, default=None, help="解压到这里（缺省 Windows C:\\冒烟 测试、Mac 临时目录下的「冒烟 测试」）")
    parser.add_argument("--logs-out", type=Path, default=Path("smoke-logs"), help="冒烟日志和 data/logs 的副本放这里")
    args = parser.parse_args(argv)

    smoke = Smoke(args.zip, args.dest or default_dest(), args.logs_out.resolve())
    smoke.user_before = snapshot(user_dirs())
    steps = [
        ("解压", smoke.step_extract),
        ("起服务", smoke.step_start),
        ("页面和接口", smoke.step_page_and_api),
        ("建书", smoke.step_create_book),
        ("存模型配置", smoke.step_save_model),
        ("单实例", smoke.step_single_instance),
        ("停", smoke.step_stop),
    ]
    if WINDOWS:
        steps.append(("Windows 额外：关控制台窗口", smoke.step_windows_console))
    elif MACOS:
        steps.append(("Mac 额外：NavelStar.command 和隔离标记", smoke.step_macos_command))
    steps.append(("用户目录", smoke.check_user_dirs))
    try:
        for number, (title, action) in enumerate(steps, start=1):
            say(f"▶ 第 {number} 步「{title}」")
            try:
                action()
            except SmokeFailure as exc:
                say(f"✗ 第 {number} 步「{title}」：{exc}")
                return 1
            except Exception as exc:  # noqa: BLE001 - 冒烟要把意外也归到哪一步
                say(f"✗ 第 {number} 步「{title}」出了意外：{type(exc).__name__}: {exc}")
                return 1
            say(f"✓ 第 {number} 步「{title}」")
    finally:
        smoke.cleanup()
    say(f"全部通过：{args.zip.name}")
    return 0


if __name__ == "__main__":
    sys.exit(main())
