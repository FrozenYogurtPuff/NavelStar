"""解压即用版的冒烟测试（Windows / Mac 同一份）：把 zip 解压到带中文和空格的路径，照作者的用法跑一遍。

    python packaging/smoke.py dist/NavelStar-<目标>-<版本>.zip [--dest <解压到哪>] [--logs-out <日志放哪>] [--signing-key <测试钥匙文件>]

一步一步来，哪一步不对就停下、写明是第几步、为什么（``[smoke] ✗ 第 N 步「……」``），退出码 1：

  1 解压            Windows 用 Expand-Archive、Mac 用 ditto（和双击解压同一套），核中文文件名、可执行位、新布局（versions/current、
                    版本文件夹里的清单和签名、空的 update/）
  2 起服务          versions/<current>/ 里的 python -m backend.launcher --home <根> --no-browser → 等 data/.running.json
  3 页面和接口      GET / 出 index.html（连它引的脚本）、GET /api/work 答话（没开书 409 也算）、
                    GET /api/skills 列出仓库 backend/builtin_skills 里的每个内置技能（data/ 是空的，只能是包里带的）
  4 建书            用接口建一本中文名的书 → data/<书名>.navelstar；选中它、GET /api/work 出这本书
  5 存模型配置      存一个假密钥的模型配置 → data/settings.json 里有；用户目录下什么都没多
  6 外面的 AI 工具  从设置拿连接地址和钥匙（要页面钥匙）→ 不带钥匙、钥匙不对连 /mcp 都 401 → 照 MCP 的 HTTP 传法握手、列工具、
                    start_turn 再 end_turn → 网页的对话列表里有这条外部对话（MCP 第一步 1c）
  7 单实例          服务开着再起一次 → 很快退出、端口不变、还是原来那一个服务
  8 停              开着 /events（每个网页都连着）和外面的工具那条 GET /mcp，Windows 发 CTRL_BREAK_EVENT、Mac 发 SIGTERM →
                    8 秒内退出（流挡住退出时启动器要等满 15 秒）、退出码 0、.running.json 删掉、端口不再监听、两条流跟着收掉
  9 Windows 额外    NavelStar.bat 在新控制台里起（端口还是第 2 步那个）→ 关掉那个窗口（WM_CLOSE，等于点右上角的叉）→ 5 秒内退出、收尾
  9 Mac 额外        整个文件夹打上隔离标记 → 跑真的 NavelStar.command（端口还是第 2 步那个）→ 标记被去掉、python 是它起的 → SIGTERM 停
  升级那几步        给了 ``--signing-key``（拼包时 ``--test-signing <钥匙文件>`` 存下的那一把）才跑：从拼好的包改出「新包」——版本文件夹改名、
                    current / VERSION / 清单跟着改、用同一把测试钥匙重签——放进 update/，每一次都跑真的启动脚本（.command / .bat）：
                    试跑到一半断电（Mac：整组 SIGKILL）下次从头再来；合格的换过去（端口不变、data 备份、书还在、页面提示一次）；
                    改过的、旧的、别的平台的、别的钥匙签的都不用（挪进「没用上」、写为什么）；
                    试跑起不来的不换；第一次真启动起不来的由旧版本退回；第一次真启动时断电（整组 SIGKILL）的下一次启动退回
  最后 用户目录     全程结束再核一次：用户目录下什么都没多

浏览器：``BROWSER`` 指到一个只记地址的小脚本，不真开浏览器；第 8 步顺带核「启动后打开了页面地址」。
"""
from __future__ import annotations

import argparse
import ctypes
import dataclasses
import hashlib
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
from datetime import timedelta
from http.cookiejar import CookieJar
from pathlib import Path
from typing import Any

REPO = Path(__file__).resolve().parents[1]
if str(REPO) not in sys.path:
    sys.path.insert(0, str(REPO))  # 改出「新包」用程序里同一份清单和签名（backend/release_manifest.py、backend/ed25519.py），只用标准库

from backend import release_manifest as manifests

WINDOWS = sys.platform == "win32"
MACOS = sys.platform == "darwin"
BOOK = "冒烟 测试之书"
FAKE_KEY = "smoke-fake-key-0000"  # 假的：长得不像任何一家的密钥
PROFILE = "smoke-profile"
QUARANTINE = "com.apple.quarantine"

# 本机回环，不走任何代理。带一个 cookie 罐：页面钥匙（`backend/page_key.py`，MCP 第一步 1a-2）——写接口只认网页带的那一把 cookie，冒烟照浏览器
# 那样先打开页面拿到它（`step_page_and_api`），之后的写接口自动带着。
COOKIES = CookieJar()
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}), urllib.request.HTTPCookieProcessor(COOKIES))
# 浏览器打开页面那一下自己带的几个头（页面里的脚本改不了）：后台认它们才发页面钥匙。
BROWSER_PAGE_HEADERS = {"Sec-Fetch-Site": "none", "Sec-Fetch-Mode": "navigate", "Sec-Fetch-Dest": "document"}
# 写接口还要带这个头（`backend/page_key.py` 的 `WRITE_HEADER`，单子 WRITEHEADER）：网页每一笔写请求都带着它，冒烟扮网页，`http` 给写请求一律带上。
WRITE_HEADER = {"X-NavelStar-Write": "1"}
WRITE_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})
PAGE_KEY_COOKIE = "navelstar_page"


class SmokeFailure(AssertionError):
    pass


def say(message: str) -> None:
    print(f"[smoke] {message}", flush=True)


def check(condition: object, message: str) -> None:
    if not condition:
        raise SmokeFailure(message)


# --------------------------------------------------------------------------- 小工具


def http(method: str, url: str, body: Any = None, timeout: float = 30.0, headers: dict[str, str] | None = None) -> tuple[int, str, bytes]:
    data = None if body is None else json.dumps(body, ensure_ascii=False).encode("utf-8")
    headers = {
        **({} if data is None else {"Content-Type": "application/json"}),
        **(WRITE_HEADER if method.upper() in WRITE_METHODS else {}),
        **(headers or {}),
    }
    request = urllib.request.Request(url, data=data, method=method, headers=headers)
    try:
        with OPENER.open(request, timeout=timeout) as response:
            return response.status, response.headers.get("Content-Type", ""), response.read()
    except urllib.error.HTTPError as exc:
        return exc.code, exc.headers.get("Content-Type", ""), exc.read()


# 外面的 AI 工具那一路（`/mcp`，MCP 第一步 1c）：照 MCP 的 HTTP 传法（Streamable HTTP）手写最小的那几下，只用标准库——冒烟在 Windows 机器上也跑同一份，
# 不往那边装 SDK。不带页面 cookie（外面的工具不是网页），只带连接钥匙。
MCP_OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}))
MCP_PROTOCOL = "2025-06-18"  # 握手时报的协议版本：Claude Code / Codex / Gemini CLI 现在都认这一版，服务端回它自己定的那一版
MCP_CLIENT = "navelstar-smoke"
STOP_WITH_STREAMS_SECONDS = 8.0
"""开着长连接发停止信号，几秒内要退出。启动器停服务最多等 15 秒（`launcher.Service.stop`），流挡住退出时正好卡在 15 秒上，定在它下面才咬得住。"""


def mcp_messages(kind: str, body: bytes) -> list[dict[str, Any]]:
    """`/mcp` 回的消息：SSE（`text/event-stream`，SDK 默认）一段一条 `data:`；也认直接回 JSON 的。"""
    text = body.decode("utf-8", errors="replace")
    if "text/event-stream" in kind:
        found = []
        for block in re.split(r"\r?\n\r?\n", text):
            data = "\n".join(line[5:].lstrip() for line in block.splitlines() if line.startswith("data:"))
            if data.strip():
                found.append(json.loads(data))
        return found
    return [json.loads(text)] if text.strip() else []


def mcp_post(
    url: str, message: dict[str, Any], key: str | None, session: str | None = None, protocol: str | None = None,
) -> tuple[int, dict[str, str], list[dict[str, Any]]]:
    """POST 一条 JSON-RPC 到 `/mcp`，回（状态码、回包头（小写）、回来的消息）。"""
    headers = {"Content-Type": "application/json", "Accept": "application/json, text/event-stream"}
    if key is not None:
        headers["Authorization"] = f"Bearer {key}"
    if session is not None:
        headers["Mcp-Session-Id"] = session
    if protocol is not None:
        headers["MCP-Protocol-Version"] = protocol
    request = urllib.request.Request(url, data=json.dumps(message, ensure_ascii=False).encode("utf-8"), method="POST", headers=headers)
    try:
        with MCP_OPENER.open(request, timeout=60) as response:
            got = {name.lower(): value for name, value in response.headers.items()}
            return response.status, got, mcp_messages(got.get("content-type", ""), response.read())
    except urllib.error.HTTPError as exc:
        got = {name.lower(): value for name, value in exc.headers.items()}
        return exc.code, got, mcp_messages(got.get("content-type", ""), exc.read())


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
    def __init__(self, zip_path: Path, dest: Path, logs: Path, signing_key: Path | None = None) -> None:
        self.zip_path = zip_path.resolve()
        self.signing_key = signing_key
        self.dest = dest
        self.home = dest / "NavelStar"
        self.logs = logs
        self.processes: list[subprocess.Popen[bytes]] = []
        self.handles: list[Any] = []
        self.user_before: dict[str, tuple[int, int]] = {}
        self.browser_log = logs / "browser-opened.txt"
        self.browser_cmd = self._write_browser_recorder()
        self.mcp_url = ""
        self.mcp_key = ""
        self.mcp_session = ""
        self.mcp_protocol = ""
        self.streams: list[tuple[str, Any]] = []  # 停那一步开着的长连接（回包对象要留在手上：丢了它，连接跟着被关掉，等于页面先走了）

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
    def versions(self) -> Path:
        return self.home / "versions"

    def current(self) -> str:
        return (self.versions / "current").read_text(encoding="utf-8").strip()

    @property
    def version_dir(self) -> Path:
        return self.versions / self.current()

    @property
    def python(self) -> Path:
        return self.version_dir / ("runtime/python/python.exe" if WINDOWS else "runtime/python/bin/python3")

    def launcher_env(self) -> dict[str, str]:
        extra = {"BROWSER": self.browser_cmd}
        if not WINDOWS:
            # Mac 的 NavelStar.command 就是这么设的（Windows 靠 ._pth，不认 PYTHONPATH）。
            extra.update({"PYTHONPATH": str(self.version_dir / "app"), "PYTHONNOUSERSITE": "1"})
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
            check((self.versions / "current").is_file() or (self.home / "VERSION").is_file(),
                  f"{self.home} 已存在、又不像上一次冒烟解压的：不动它，换个 --dest")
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
        check((self.versions / "current").is_file(), "解压后没有 versions/current")
        self.built_version = self.current()
        version_dir = self.version_dir
        for required in (
            launcher, self.home / "使用说明.txt", version_dir / "VERSION", version_dir / "MANIFEST.json",
            version_dir / "MANIFEST.sig", version_dir / "update-signing.pub", self.python,
        ):
            check(required.exists(), f"解压后没有 {required}")
        check((self.home / "update").is_dir() and not any((self.home / "update").iterdir()), "解压后没有空的 update/ 文件夹")
        check(not self.data.exists(), "包里不该带 data/")
        check(not (self.home / "backups").exists(), "包里不该带 backups/")
        if not WINDOWS:
            check(os.access(launcher, os.X_OK), f"解压后 {launcher.name} 没有可执行权限")
            check(os.access(self.python.resolve(), os.X_OK), f"解压后 {self.python} 没有可执行权限")
        say(f"  解压到 {self.home}（versions/{self.built_version}）")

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
        # 页面钥匙：还没打开页面就写 → 403 `page_key`，什么都没建（外面的 AI 工具不走 MCP、直接调网页接口的样子）。
        status, _, body = http("POST", self.url + "api/packages", {"name": "冒烟-没开页面"})
        check(status == 403 and json.loads(body).get("error") == "page_key", f"没开页面就建书回 {status}：{body[:200]!r}")
        check(not (self.data / "冒烟-没开页面.navelstar").exists(), "没开页面就建书，书却建出来了")
        status, kind, body = http("GET", self.url, headers=BROWSER_PAGE_HEADERS)
        check(any(cookie.name == PAGE_KEY_COOKIE for cookie in COOKIES), f"打开页面以后没拿到页面钥匙（{PAGE_KEY_COOKIE}）")
        text = body.decode("utf-8", errors="replace")
        check(status == 200 and "text/html" in kind and "<html" in text.lower(), f"GET / 回 {status} {kind}：{text[:200]}")
        script = re.search(r'<script[^>]*\bsrc="([^"]+)"', text)
        check(script, "index.html 里没有 <script src=…>")
        asset = script.group(1) if script else ""
        status, kind, _ = http("GET", self.url.rstrip("/") + "/" + asset.lstrip("/"))
        check(status == 200 and "javascript" in kind, f"GET {asset} 回 {status} {kind}")
        status, _, body = http("GET", self.url + "api/work")
        check(status in (200, 409), f"GET /api/work 回 {status}：{body[:200]!r}")
        say(f"  没开页面就写 → 403；GET / → 200 html（发了页面钥匙），{asset} → 200，GET /api/work → {status}")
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

    def step_mcp(self) -> None:
        """外面的 AI 工具连 `/mcp`（MCP 第一步 1c）：钥匙从设置里拿（读它要页面钥匙，第 3 步拿到的 cookie 带着）；不带钥匙、钥匙不对都 401；
        握手、列工具、开一轮再收尾；网页那一边的对话列表里有这一条，标着来自外面的工具。"""
        status, _, body = http("GET", self.url + "api/settings/mcp")
        check(status == 200, f"GET /api/settings/mcp 回 {status}：{body.decode('utf-8', errors='replace')[:300]}")
        info = json.loads(body)
        key, url = info.get("key"), info.get("url")
        expected = f"http://127.0.0.1:{self.record['port']}/mcp"
        check(isinstance(key, str) and len(key) >= 16, f"设置里没有像样的连接钥匙：{info}")
        check(url == expected, f"设置里给的连接地址是 {url!r}，服务在 {expected}")
        hello = {
            "jsonrpc": "2.0", "id": 1, "method": "initialize",
            "params": {"protocolVersion": MCP_PROTOCOL, "capabilities": {}, "clientInfo": {"name": MCP_CLIENT, "version": "1"}},
        }
        for label, wrong in (("不带钥匙", None), ("钥匙不对", f"x{key}")):
            status, _, messages = mcp_post(expected, hello, wrong)
            check(status == 401 and messages and messages[0].get("error") == "mcp_key", f"{label}连 /mcp 回 {status}：{messages}")
        status, headers, messages = mcp_post(expected, hello, key)
        reply = next((one for one in messages if one.get("id") == 1), None)
        check(status == 200 and reply is not None and "result" in reply, f"握手回 {status}：{messages}")
        result = (reply or {}).get("result", {})
        self.mcp_url, self.mcp_key = expected, str(key)
        self.mcp_session = headers.get("mcp-session-id", "")
        self.mcp_protocol = str(result.get("protocolVersion", ""))
        check(self.mcp_session and self.mcp_protocol, f"握手没给会话编号 / 协议版本：{headers}，{result}")
        status, _, _ = mcp_post(expected, {"jsonrpc": "2.0", "method": "notifications/initialized"}, key, self.mcp_session, self.mcp_protocol)
        check(status == 202, f"握手完的通知回 {status}")
        tools = sorted(str(tool.get("name")) for tool in self.mcp_call(2, "tools/list", {}).get("tools", []))
        must = {"start_turn", "end_turn", "start_writing", "submit_prose", "list_chapters", "read_chapter", "decide_proposals"}
        check(must <= set(tools), f"工具清单少了 {sorted(must - set(tools))}：{tools}")
        started = self.mcp_tool(3, "start_turn", {"author_message": "冒烟：看一眼目录"})
        turn, conversation = started.get("turn"), started.get("conversation")
        check(isinstance(turn, str) and isinstance(conversation, str), f"start_turn 没回这一轮和这条对话的编号：{started}")
        ended = self.mcp_tool(4, "end_turn", {"turn": turn, "reply": "冒烟：只看了看，没改。"})
        status, _, body = http("GET", self.url + "api/agent/threads")
        check(status == 200, f"GET /api/agent/threads 回 {status}")
        rows = {str(row.get("threadId")): row for row in json.loads(body)}
        row = rows.get(str(conversation))
        check(row is not None and isinstance(row.get("source"), dict), f"网页的对话列表里没有这条外部对话（{conversation}）：{list(rows)}")
        say(f"  设置里的地址 {expected}；不带钥匙 / 钥匙不对 → 401；握手（协议 {self.mcp_protocol}）、{len(tools)} 个工具；"
            f"start_turn → end_turn（{sorted(ended)}）；网页对话列表里有这一条，来源 {row['source'] if row else None}")

    def mcp_call(self, rpc_id: int, method: str, params: dict[str, Any]) -> dict[str, Any]:
        status, _, messages = mcp_post(
            self.mcp_url, {"jsonrpc": "2.0", "id": rpc_id, "method": method, "params": params}, self.mcp_key, self.mcp_session, self.mcp_protocol,
        )
        reply = next((one for one in messages if one.get("id") == rpc_id), None)
        check(status == 200 and reply is not None and isinstance(reply.get("result"), dict), f"{method} 回 {status}：{messages}")
        return dict((reply or {})["result"])

    def mcp_tool(self, rpc_id: int, name: str, arguments: dict[str, Any]) -> dict[str, Any]:
        result = self.mcp_call(rpc_id, "tools/call", {"name": name, "arguments": arguments})
        text = next((part.get("text") for part in result.get("content", []) if part.get("type") == "text"), None)
        check(not result.get("isError") and isinstance(text, str), f"{name} 回了错：{result}")
        value = json.loads(str(text))
        check(isinstance(value, dict) and "error" not in value, f"{name} 被后台退回：{value}")
        return dict(value)

    def hold_streams(self) -> list[str]:
        """停之前开着的长连接：每个网页都连着的 `/events`（读到 `ready`），外面的 AI 工具握手后开的那条 GET `/mcp`（Claude Code、Gemini CLI 用的
        TypeScript SDK 收到握手完那条通知的 202 就开它）。回包对象留在 `self.streams` 里。"""
        response = OPENER.open(urllib.request.Request(self.url + "api/events"), timeout=15)
        check(response.status == 200, f"GET /api/events 回 {response.status}")
        while True:
            line = response.readline()
            check(line, "/events 没发 ready 就断了")
            if line.strip() == b"event: ready":
                break
        self.streams.append(("/events", response))
        if self.mcp_session:
            headers = {
                "Authorization": f"Bearer {self.mcp_key}", "Accept": "text/event-stream",
                "Mcp-Session-Id": self.mcp_session, "MCP-Protocol-Version": self.mcp_protocol,
            }
            response = MCP_OPENER.open(urllib.request.Request(self.mcp_url, headers=headers), timeout=15)
            check(response.status == 200 and "text/event-stream" in response.headers.get("Content-Type", ""),
                  f"GET /mcp 回 {response.status} {response.headers.get('Content-Type')}")
            self.streams.append(("GET /mcp", response))
        return [name for name, _ in self.streams]

    def streams_closed_by_server(self) -> None:
        """服务退出时把这几条流收掉了：剩下的读得完（读到头），不是一直开着。"""
        for name, response in self.streams:
            try:
                response.read()
            except (OSError, ValueError):
                pass  # 服务那头断开连接也算收掉了
            response.close()
            say(f"  {name} 跟着收掉了")
        self.streams.clear()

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

    def step_sample_and_changelog(self) -> None:
        """书架上「打开示例书」、这一版的更新说明（EXP-BATCH46 第 2 条，作者 12-08 批），在包里的程序上真走一遍：

        - ``GET /api/app/changelog`` 回的就是版本文件夹里那份 ``CHANGELOG.md``（出包时签名之前放进去的；测试包没给就没有，回空串）、版本号同
          ``versions/current``；
        - ``POST /api/packages/sample`` 在 data 里造得出《巡夜录》（种子 ``app/backend/seed/sample_book.json`` 跟着进了包，CHAPTERSTATE 第 3 节起
          连那一条现成的协作对话一起：书里有 ``collab.sqlite3``），再点一次回同一本、不另造。

        放在「单实例」之后、「停」之前：它不选书，「存模型配置」那一步核的上一次打开的书不受影响。"""
        notes_path = self.version_dir / "CHANGELOG.md"
        expected = notes_path.read_text(encoding="utf-8") if notes_path.is_file() else ""
        status, _, body = http("GET", self.url + "api/app/changelog")
        check(status == 200, f"GET /api/app/changelog 回 {status}：{body.decode('utf-8', errors='replace')[:300]}")
        answered = json.loads(body)
        check(answered.get("version") == self.current(), f"GET /api/app/changelog 的版本是 {answered.get('version')!r}，versions/current 是 {self.current()}")
        shown = str(answered.get("changelog"))
        check(shown == expected, f"GET /api/app/changelog 的说明（{len(shown)} 字）和包里的 CHANGELOG.md（{len(expected)} 字）不一样")
        sample = "巡夜录.navelstar"
        status, _, body = http("POST", self.url + "api/packages/sample")
        check(status == 200 and json.loads(body) == {"name": sample, "created": True},
              f"打开示例书回 {status}：{body.decode('utf-8', errors='replace')[:300]}")
        check((self.data / sample / "work.sqlite3").is_file(), f"打开示例书以后 data/{sample} 里没有 work.sqlite3")
        check((self.data / sample / "collab.sqlite3").is_file(), f"打开示例书以后 data/{sample} 里没有 collab.sqlite3（那一条现成的协作对话）")
        status, _, body = http("POST", self.url + "api/packages/sample")
        check(status == 200 and json.loads(body) == {"name": sample, "created": False},
              f"再点一次打开示例书回 {status}：{body.decode('utf-8', errors='replace')[:300]}")
        say(f"  GET /api/app/changelog：版本 {self.current()}、说明 {len(shown)} 字（{'包里有 CHANGELOG.md' if expected else '包里没有 CHANGELOG.md，回空串'}）；"
            f"打开示例书造出 data/{sample}，再点一次回同一本")

    def step_stop(self) -> None:
        # 开着长连接停（MCP 第一步 1b 修的那一处，`backend/events.py`）：流不自己收尾的话，启动器要等满 15 秒才退。
        held = self.hold_streams()
        started = time.monotonic()
        self.stop_signal(self.first)
        try:
            code = self.first.wait(timeout=30)
        except subprocess.TimeoutExpired:
            raise SmokeFailure("发了停止信号 30 秒还没退出") from None
        elapsed = time.monotonic() - started
        check(code == 0, f"停止后退出码 {code}：\n{self.log_text('launcher-1.log')}")
        check(elapsed < STOP_WITH_STREAMS_SECONDS,
              f"开着 {'、'.join(held)} 发停止信号，{elapsed:.1f} 秒才退出（长连接挡住了退出，启动器等满 15 秒才走）：\n{self.log_text('launcher-1.log')}")
        self.wait_gone(self.record, 5.0)
        self.streams_closed_by_server()
        output = self.log_text("launcher-1.log")
        check("正在运行" in output and "正在退出" in output, f"窗口里的字不对：\n{output}")
        say(f"  开着 {'、'.join(held)} 发 {'CTRL_BREAK_EVENT' if WINDOWS else 'SIGTERM'} → {elapsed:.1f} 秒退出、退出码 0、.running.json 删掉、端口不再监听")

    def same_port(self, record: dict[str, Any], when: str) -> None:
        """端口跟着运行文件夹走（``data/port.txt``）：浏览器里存的排版按端口分家，换了端口就回到默认（单子 order-be-stable-port）。"""
        check(record.get("port") == self.record.get("port"),
              f"{when}换了端口：{self.record.get('port')} → {record.get('port')}（浏览器里存的排版会跟着丢）")

    def step_windows_console(self) -> None:
        self.browser_log.unlink(missing_ok=True)
        bat = self.home / "NavelStar.bat"
        console = subprocess.Popen(
            ["cmd.exe", "/c", str(bat)], cwd=self.home, env=child_env({"BROWSER": self.browser_cmd}),
            creationflags=subprocess.CREATE_NEW_CONSOLE,  # type: ignore[attr-defined]
        )
        self.processes.append(console)
        record = self.wait_running(console, "(新控制台，输出在那个窗口里)")
        self.same_port(record, "第 7 步停了再用 NavelStar.bat 起")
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
        process = self.start_script("command.log")
        record = self.wait_running(process, "command.log")
        self.same_port(record, "第 7 步停了再用 NavelStar.command 起")
        # 小启动脚本不再 exec（要看启动器的退出码：75 = 换了版本再起一次）：python 是它的子进程。
        check(parent_pid(int(record["pid"])) == process.pid,
              f"python 不是 NavelStar.command 起的：.running.json 的 pid {record.get('pid')} 的父进程不是 {process.pid}")
        self.wait_browser(str(record["url"]))
        still = [str(p) for p in (real_python, self.python, command, self.home) if has_quarantine(p)]
        check(not still, f"NavelStar.command 跑过之后这些还带着隔离标记：{still}")
        self.stop_script(process, record, "command.log")
        say("  NavelStar.command 去掉了隔离标记、起了 python、打开了页面地址；SIGTERM → 脚本退出码 0、收尾")

    # ---------------------------------------------------------------- 升级（本地更新包自动升级那一单）

    def start_script(self, log_name: str) -> subprocess.Popen[bytes]:
        """照作者的用法起真的启动脚本。Mac 放进自己的进程组（「断电」那一步整组 SIGKILL）；Windows 在新控制台里起（输出在那个窗口里）。"""
        env = child_env({"BROWSER": self.browser_cmd})
        if WINDOWS:
            console = subprocess.Popen(
                ["cmd.exe", "/c", str(self.home / "NavelStar.bat")], cwd=self.home, env=env,
                creationflags=subprocess.CREATE_NEW_CONSOLE,  # type: ignore[attr-defined]
            )
            self.processes.append(console)
            return console
        return self.spawn([str(self.home / "NavelStar.command")], log_name, env, start_new_session=True)

    def stop_script(self, process: subprocess.Popen[bytes], record: dict[str, Any], log_name: str) -> None:
        """像作者那样停：Mac 给启动器发 SIGTERM（脚本跟着以 0 退出），Windows 关掉那个控制台窗口。"""
        if WINDOWS:
            post_close(find_console_window({process.pid, int(record["pid"])})[0])
        else:
            os.kill(int(record["pid"]), signal.SIGTERM)
        try:
            code = process.wait(timeout=60)
        except subprocess.TimeoutExpired:
            raise SmokeFailure(f"停了 60 秒启动脚本还没退出：\n{self.log_text(log_name)}") from None
        check(WINDOWS or code == 0, f"停下后启动脚本退出码 {code}：\n{self.log_text(log_name)}")
        self.wait_gone(record, 10.0)

    def trial_pids(self) -> list[int]:
        """正在试跑的那个新版本（它在自己的进程组里，杀启动脚本那一组杀不到它）：命令行里带着 update/.trial-home 的那几个。"""
        marker = str(self.home / "update" / ".trial-home")
        listing = subprocess.run(["/bin/ps", "-axo", "pid=,command="], capture_output=True, text=True, check=False).stdout
        found = []
        for line in listing.splitlines():
            pid, _, command = line.strip().partition(" ")
            if marker in command and pid.isdigit() and int(pid) != os.getpid():
                found.append(int(pid))
        return found

    def kill_script(self, process: subprocess.Popen[bytes]) -> None:
        """断电：启动脚本连同它起的 python（还有正在试跑的那一个）一下子全没了，谁都来不及收尾。"""
        if WINDOWS:
            subprocess.run(["taskkill", "/F", "/T", "/PID", str(process.pid)], capture_output=True, check=False)
        else:
            trial = self.trial_pids()
            os.killpg(process.pid, signal.SIGKILL)
            for pid in trial:
                try:
                    os.kill(pid, signal.SIGKILL)
                except OSError:
                    pass
        process.wait(timeout=30)
        self.running.unlink(missing_ok=True)  # 断电后留下的记录：下一次启动看 pid 不在会自己清，这里先清掉免得 wait_running 读到它

    def secret(self) -> bytes:
        assert self.signing_key is not None
        return bytes.fromhex(self.signing_key.read_text(encoding="ascii").strip())

    def derive(
        self, version: str, commit_time: str, *, target: str | None = None, patch: dict[str, bytes] | None = None,
        outside: dict[str, bytes] | None = None, tamper: dict[str, bytes] | None = None, secret: bytes | None = None,
    ) -> Path:
        """从拼好的包改出一个「新包」放进 update/：版本文件夹改名、current / VERSION / 清单跟着改，``patch`` 里的文件（相对版本文件夹）、
        ``outside`` 里的文件（相对 NavelStar/）换内容、清单跟着改，再签名（缺省同一把测试钥匙）。``tamper``：签完名之后才改的文件
        （清单不跟着改——「内容被改过」的包）。"""
        source_prefix = f"NavelStar/versions/{self.built_version}/"
        prefix = f"NavelStar/versions/{version}/"
        patch = {"VERSION": f"{version}\n".encode(), **(patch or {})}
        outside = outside or {}
        out = self.home / "update" / f"NavelStar-{target or self.target}-{version}.zip"
        with zipfile.ZipFile(self.zip_path) as source:
            manifest = manifests.parse(source.read(source_prefix + "MANIFEST.json"))

            def fresh(entry: manifests.Entry, data: bytes | None) -> manifests.Entry:
                if data is None:
                    return entry
                return dataclasses.replace(entry, size=len(data), sha256=hashlib.sha256(data).hexdigest())

            manifest = dataclasses.replace(
                manifest, version=version, commit_time=commit_time, target=target or manifest.target,
                files=tuple(fresh(entry, patch.get(entry.path)) for entry in manifest.files),
                outside=tuple(fresh(entry, outside.get(entry.path)) for entry in manifest.outside),
            )
            listed = manifests.dumps(manifest)
            signature = manifests.sign(secret or self.secret(), listed)
            ending = b"\r\n" if source.read("NavelStar/versions/current").endswith(b"\r\n") else b"\n"
            with zipfile.ZipFile(out, "w", compression=zipfile.ZIP_DEFLATED) as target_zip:
                for info in source.infolist():
                    name = info.filename
                    inside = name[len(source_prefix):] if name.startswith(source_prefix) else None
                    renamed = prefix + inside if inside is not None else name
                    copy = zipfile.ZipInfo(renamed, date_time=info.date_time)
                    copy.create_system, copy.external_attr, copy.compress_type = info.create_system, info.external_attr, info.compress_type
                    if info.is_dir():
                        target_zip.writestr(copy, b"")
                        continue
                    if name == "NavelStar/versions/current":
                        data = version.encode() + ending
                    elif inside == "MANIFEST.json":
                        data = listed
                    elif inside == "MANIFEST.sig":
                        data = signature
                    elif inside is not None and inside in (tamper or {}):
                        data = (tamper or {})[inside]
                    elif inside is not None and inside in patch:
                        data = patch[inside]
                    elif name.startswith("NavelStar/") and name[len("NavelStar/"):] in outside:
                        data = outside[name[len("NavelStar/"):]]
                    else:
                        data = source.read(info)
                    target_zip.writestr(copy, data)
        return out

    @property
    def target(self) -> str:
        return manifests.parse((self.versions / self.built_version / "MANIFEST.json").read_bytes()).target

    def built_time(self, hours: float) -> str:
        """拼好的包的提交时间往后（负数往前）挪几个钟头。"""
        built = manifests.parse((self.versions / self.built_version / "MANIFEST.json").read_bytes()).committed_at
        return (built + timedelta(hours=hours)).isoformat()

    def launcher_with(self, injected: str) -> bytes:
        """拼好的包里的 backend/launcher.py，在 ``if __name__ == "__main__":`` 前面插一段：让新版本在试跑 / 真启动时出事。"""
        with zipfile.ZipFile(self.zip_path) as source:
            text = source.read(f"NavelStar/versions/{self.built_version}/app/backend/launcher.py").decode("utf-8")
        marker = '\nif __name__ == "__main__":\n'
        check(text.count(marker) == 1, "launcher.py 里找不到唯一的 if __name__ == \"__main__\":")
        return text.replace(marker, "\n" + injected.strip() + "\n" + marker).encode("utf-8")

    def status(self, url: str) -> dict[str, Any] | None:
        status, _, body = http("GET", url + "api/update/status")
        check(status == 200, f"GET /api/update/status 回 {status}：{body[:300]!r}")
        result = json.loads(body).get("result")
        return result if isinstance(result, dict) else None

    def notice_once(self, url: str, kind: str, *contains: str) -> dict[str, Any]:
        """页面上提示一次：最近一次的结果是这一种、没看过、话里有这几段；记成看过以后再读是看过了。"""
        result = self.status(url)
        check(result is not None and result.get("kind") == kind and result.get("seen") is False,
              f"GET /api/update/status 不是没看过的 {kind}：{result}")
        reason = str((result or {}).get("reason"))
        for part in contains:
            check(part in reason, f"提示的原因里没有「{part}」：{reason}")
        status, _, body = http("POST", url + "api/update/seen")
        check(status == 200 and json.loads(body) == {"seen": True}, f"POST /api/update/seen 回 {status}：{body[:200]!r}")
        check((self.status(url) or {}).get("seen") is True, "记成看过以后再读还是没看过")
        return result or {}

    def book_is_there(self, url: str) -> None:
        status, _, body = http("GET", url + "api/work")
        check(status == 200 and json.loads(body).get("title") == BOOK, f"GET /api/work 回 {status}：{body[:200]!r}（书不在了？）")
        settings = read_json(self.data / "settings.json") or {}
        check(any(p.get("apiKey") == FAKE_KEY for p in settings.get("profiles", []) if isinstance(p, dict)), "模型配置不在了")

    def unused(self, zip_path: Path) -> str:
        moved = self.home / "update" / "没用上" / zip_path.name
        check(moved.is_file() and not zip_path.exists(), f"{zip_path.name} 没挪进 update/没用上/")
        return moved.with_suffix(".txt").read_text(encoding="utf-8-sig")

    def run_until_serving(self, log_name: str) -> tuple[subprocess.Popen[bytes], dict[str, Any]]:
        process = self.start_script(log_name)
        return process, self.wait_running(process, log_name, timeout=900)  # 核包、解压、试跑、备份都在起服务之前

    def step_upgrade_good(self) -> None:
        self.up1 = f"{self.built_version}-up1"
        guide = (self.home / "使用说明.txt").read_bytes() + "（冒烟：新版本的使用说明）".encode()
        package = self.derive(self.up1, self.built_time(1), outside={"使用说明.txt": guide})
        if not WINDOWS:
            # 先在试跑到一半时断电：什么都还没换，下一次启动从头再来（versions/ 里不能留一个没试过的版本）。
            process = self.start_script("upgrade-trial-cut.log")
            deadline = time.monotonic() + 900
            while not self.trial_pids():
                check(time.monotonic() < deadline and process.poll() is None,
                      f"等不到新版本试跑：\n{self.log_text('upgrade-trial-cut.log')}")
                time.sleep(0.1)
            time.sleep(1)
            self.kill_script(process)
            check(self.current() == self.built_version and not (self.versions / self.up1).exists(),
                  "试跑到一半断电：current 应该还是原来的、versions/ 里不该有没试过的新版本")
            check(package.is_file() and not (self.versions / "trying").exists(), "试跑到一半断电：包应该还在 update/、不该有「正在试」")
            gone = time.monotonic() + 5
            while self.trial_pids() and time.monotonic() < gone:
                time.sleep(0.1)
            check(not self.trial_pids(), "试跑的那个新版本 5 秒后还在（没杀掉）")
        process, record = self.run_until_serving("upgrade-good.log")
        check(self.current() == self.up1, f"versions/current 是 {self.current()}，没换到 {self.up1}")
        self.same_port(record, f"升级到 {self.up1} 以后")
        # 收尾（confirm）紧跟在写 .running.json 后面：等它一下。
        deadline = time.monotonic() + 30
        while (self.versions / "trying").exists() and time.monotonic() < deadline:
            time.sleep(0.2)
        check(not (self.versions / "trying").exists(), "服务答话了 30 秒「正在试」还在（没收尾）")
        check(not package.exists(), "用过的包还在 update/ 里")
        check((self.home / "使用说明.txt").read_bytes() == guide, "新包里的使用说明没换上")
        backups = sorted((self.home / "backups").glob(f"data-{self.built_version}-*"))
        check(len(backups) == 1, f"backups/ 里没有升级前 data 的那一份：{sorted(p.name for p in (self.home / 'backups').iterdir())}")
        check(any(backups[0].glob("*.navelstar/work.sqlite3")) and (backups[0] / "settings.json").is_file(), f"{backups[0]} 里没有书和设置")
        check(not (backups[0] / "logs").exists() and not (backups[0] / "tmp").exists(), "备份带了 logs/ 或 tmp/")
        self.book_is_there(str(record["url"]))
        result = self.notice_once(str(record["url"]), "upgraded")
        check((result.get("fromVersion"), result.get("toVersion")) == (self.built_version, self.up1), f"提示的版本不对：{result}")
        log = (self.data / "logs" / "update.log").read_text(encoding="utf-8")
        check(f"升级成功：{self.built_version} → {self.up1}" in log, f"update.log 里没记升级成功：\n{log}")
        check(not any(self.versions.glob(".incoming-*")) and not (self.home / "update" / ".trial-home").exists(),
              "上一次试跑到一半留下的 .incoming-* / .trial-home 没清掉")
        self.stop_script(process, record, "upgrade-good.log")
        say(f"  {self.built_version} → {self.up1}：data 备份在 {backups[0].name}、书和设置都在、使用说明换上了、页面提示一次")

    def step_upgrade_rejected(self) -> None:
        index = f"NavelStar/versions/{self.built_version}/app/web/index.html"
        with zipfile.ZipFile(self.zip_path) as source:
            page = source.read(index)
        other = "windows-x64" if not WINDOWS else "macos-arm64"
        bad = {
            # 一样长、改了一个字：过得了大小那一关，拦在 sha256 上。
            "改过的": (self.derive(f"{self.built_version}-bad1", self.built_time(5), tamper={"app/web/index.html": page.replace(b"<", b"(", 1)}),
                     "内容被改过或者坏了"),
            "旧的": (self.derive(f"{self.built_version}-bad2", self.built_time(-24)), "比现在用的版本旧"),
            "别的平台": (self.derive(f"{self.built_version}-bad3", self.built_time(5), target=other), "这是给"),
            "别的钥匙": (self.derive(f"{self.built_version}-bad4", self.built_time(5), secret=os.urandom(32)), "签名对不上"),
        }
        process, record = self.run_until_serving("upgrade-rejected.log")
        check(self.current() == self.up1, f"不合格的包换上了：versions/current 是 {self.current()}")
        for label, (package, reason) in bad.items():
            written = self.unused(package)
            check(reason in written, f"{label}的包没用上的原因不对：{written}")
        check(not any(self.versions.glob(f"{self.built_version}-bad*")), "不合格的包被解压了")
        self.notice_once(str(record["url"]), "unused", "另外还有 3 个")
        self.book_is_there(str(record["url"]))
        self.stop_script(process, record, "upgrade-rejected.log")
        say("  改过的、旧的、别的平台的、别的钥匙签的四个包都挪进「没用上」、各写了为什么；还是 " + self.up1)

    def step_upgrade_trial_fails(self) -> None:
        broken = self.launcher_with('raise SystemExit("smoke: this version never starts")')
        package = self.derive(f"{self.built_version}-up2", self.built_time(2), patch={"app/backend/launcher.py": broken})
        process, record = self.run_until_serving("upgrade-trial.log")
        check(self.current() == self.up1, f"试跑没起来的版本换上了：{self.current()}")
        check(not (self.versions / f"{self.built_version}-up2").exists(), "试跑没起来的版本文件夹没删")
        check("试跑没起来" in self.unused(package), "没用上的原因不是试跑没起来")
        self.notice_once(str(record["url"]), "unused", "试跑没起来")
        self.stop_script(process, record, "upgrade-trial.log")
        say("  试跑起不来的新版本：不换、解出来的文件夹删掉、包挪进「没用上」")

    def step_upgrade_first_start_fails(self) -> None:
        version = f"{self.built_version}-up3"
        guide = (self.home / "使用说明.txt").read_bytes()
        broken = self.launcher_with(
            'if ".trial-home" not in " ".join(sys.argv) and "--rollback" not in sys.argv:\n'
            '    raise SystemExit("smoke: passes the trial, fails the real start")'
        )
        package = self.derive(version, self.built_time(3), patch={"app/backend/launcher.py": broken},
                              outside={"使用说明.txt": guide + "（冒烟：起不来的版本的说明）".encode()})
        process, record = self.run_until_serving("upgrade-first-start.log")
        check(self.current() == self.up1, f"第一次真启动起不来，没退回：versions/current 是 {self.current()}")
        check(not (self.versions / version).exists(), "起不来的版本文件夹没删")
        check(not (self.versions / "trying").exists(), "退回以后「正在试」还在")
        check((self.home / "使用说明.txt").read_bytes() == guide, "使用说明没换回旧的")
        check(any((self.home / "backups").glob(f"failed-data-{version}-*")), "试新版本时的那一份 data 没留在 backups/")
        check("没有起来" in self.unused(package), "没用上的原因没说起不来")
        self.notice_once(str(record["url"]), "rolled_back", version)
        self.book_is_there(str(record["url"]))
        self.stop_script(process, record, "upgrade-first-start.log")
        say(f"  {version} 试跑过了、第一次真启动起不来：启动脚本用 {self.up1} 退回，书、设置、使用说明都回到原样")

    def step_upgrade_power_cut(self) -> None:
        version = f"{self.built_version}-up4"
        hanging = self.launcher_with(
            'if ".trial-home" not in " ".join(sys.argv) and "--rollback" not in sys.argv:\n'
            '    import time as _smoke_time\n'
            '    _smoke_time.sleep(600)'
        )
        package = self.derive(version, self.built_time(4), patch={"app/backend/launcher.py": hanging})
        process = self.start_script("upgrade-power-1.log")
        started = self.versions / "trying.started"
        deadline = time.monotonic() + 900
        while not started.exists():
            check(time.monotonic() < deadline and process.poll() is None,
                  f"等不到新版本第一次真启动（trying.started）：\n{self.log_text('upgrade-power-1.log')}")
            time.sleep(0.2)
        time.sleep(3)
        self.kill_script(process)
        check(self.current() == version and (self.versions / "trying").exists(), "断电时应该正停在新版本第一次真启动上")
        process, record = self.run_until_serving("upgrade-power-2.log")
        check(self.current() == self.up1, f"断电后再启动没退回：versions/current 是 {self.current()}")
        check(not (self.versions / version).exists() and not started.exists(), "退回以后新版本文件夹、trying.started 还在")
        check("断电" in self.unused(package), "没用上的原因没说被关掉、断电")
        self.notice_once(str(record["url"]), "rolled_back", "断电")
        self.book_is_there(str(record["url"]))
        others = sorted(path.name for path in self.versions.iterdir() if path.is_dir() and not path.name.startswith("."))
        check(others == sorted([self.built_version, self.up1]), f"versions/ 里应该只剩现在用的和上一个：{others}")
        self.stop_script(process, record, "upgrade-power-2.log")
        say(f"  {version} 第一次真启动时整组 SIGKILL（断电）：下一次双击由 {self.up1} 退回，书和设置都在")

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
        for _name, response in self.streams:
            response.close()
        self.streams.clear()
        for process in self.processes:
            if process.poll() is None:
                process.kill()
            if not WINDOWS:
                try:
                    os.killpg(process.pid, signal.SIGKILL)  # 启动脚本起的 python 在它的进程组里
                except OSError:
                    pass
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


def parent_pid(pid: int) -> int | None:
    result = subprocess.run(["ps", "-o", "ppid=", "-p", str(pid)], capture_output=True, text=True, check=False)
    return int(result.stdout.strip()) if result.stdout.strip().isdigit() else None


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
    parser.add_argument(
        "--signing-key", type=Path, default=None,
        help="拼包时 --test-signing <钥匙文件> 存下的那把测试钥匙：给了才跑升级那几步（改出新包要用同一把重签）",
    )
    args = parser.parse_args(argv)

    smoke = Smoke(args.zip, args.dest or default_dest(), args.logs_out.resolve(), args.signing_key)
    smoke.user_before = snapshot(user_dirs())
    steps = [
        ("解压", smoke.step_extract),
        ("起服务", smoke.step_start),
        ("页面和接口", smoke.step_page_and_api),
        ("建书", smoke.step_create_book),
        ("存模型配置", smoke.step_save_model),
        ("外面的 AI 工具连 /mcp", smoke.step_mcp),
        ("单实例", smoke.step_single_instance),
        ("示例书和更新说明", smoke.step_sample_and_changelog),
        ("停（开着 /events 和 GET /mcp）", smoke.step_stop),
    ]
    if WINDOWS:
        steps.append(("Windows 额外：关控制台窗口", smoke.step_windows_console))
    elif MACOS:
        steps.append(("Mac 额外：NavelStar.command 和隔离标记", smoke.step_macos_command))
    if args.signing_key is not None:
        steps += [
            ("升级：合格的新包换过去", smoke.step_upgrade_good),
            ("升级：不合格的包都不用", smoke.step_upgrade_rejected),
            ("升级：试跑起不来的不换", smoke.step_upgrade_trial_fails),
            ("升级：第一次真启动起不来，旧版本退回", smoke.step_upgrade_first_start_fails),
            ("升级：第一次真启动时断电，下一次退回", smoke.step_upgrade_power_cut),
        ]
    else:
        say("没给 --signing-key：升级那几步不跑（改出新包要用拼包时那把测试钥匙重签）")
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
