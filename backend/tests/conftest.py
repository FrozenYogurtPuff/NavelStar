from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
from collections.abc import Generator
from pathlib import Path
from typing import Any

import pytest

from backend.storage import sample_seed, seed_package

RUNTIME_RESPONSE_SHAPE_CHECKS = 0
RUNTIME_AUDITED_ROUTES: set[str] = set()
RUNTIME_TYPED_ROUTES: set[str] = set()
# 标着打点（`takes_history_point`）的写接口里，整轮见过它回 2xx、真改了书的内容的那几条（`history_point_routes_change_the_book`，NOWRITE）。
RUNTIME_BOOK_WRITING_ROUTES: set[str] = set()
CURRENT_SESSION: pytest.Session | None = None
_SETTINGS_GUARD_PATH: Path | None = None
_SETTINGS_GUARD_SHA256: str | None = None
# 并行跑（`-n auto`）时每个 worker 交回的「本轮是不是全量运行」（`_coverage_gate_state` 在 worker 里的结论）；串行时一直是空的。
WORKER_COVERAGE_GATE_STATES: list[tuple[bool, str]] = []


def _unoverridden_user_settings_path() -> Path:
    """Ask the production resolver for its path with config overrides removed.

    That is the run folder's `data/settings.json` in this checkout — where the author's real
    AI keys live — so `NAVELSTAR_HOME` is dropped as well.
    """
    from backend.settings import user_settings_path

    saved = {name: os.environ.pop(name, None) for name in ("NAVELSTAR_CONFIG_HOME", "NAVELSTAR_HOME")}
    try:
        return user_settings_path()
    finally:
        for name, value in saved.items():
            if value is not None:
                os.environ[name] = value


def _settings_sha256(path: Path) -> str | None:
    if not path.is_file():
        return None
    return hashlib.sha256(path.read_bytes()).hexdigest()


def _settings_guard_failure(path: Path, before: str | None, after: str | None) -> str:
    """Describe a settings mutation without reading or printing its contents."""
    return f"作者设置文件被测试修改：{path}（sha256 {before!r} -> {after!r}）"


def pytest_sessionstart(session: pytest.Session) -> None:
    global CURRENT_SESSION, _SETTINGS_GUARD_PATH, _SETTINGS_GUARD_SHA256
    CURRENT_SESSION = session
    _SETTINGS_GUARD_PATH = _unoverridden_user_settings_path()
    _SETTINGS_GUARD_SHA256 = _settings_sha256(_SETTINGS_GUARD_PATH)


def _coverage_gate_state(session: pytest.Session) -> tuple[bool, str]:
    terminalreporter = session.config.pluginmanager.get_plugin("terminalreporter")
    if terminalreporter is None:
        return False, "没有 terminalreporter，无法确认本轮是否全量运行"

    args = list(session.config.args)
    if len(args) != 1:
        return False, "目标不是 backend/tests 目录（命令包含多个路径或筛选参数）"
    candidate = Path(args[0]).resolve()
    expected = Path(__file__).parent.resolve()
    if candidate != expected:
        return False, f"目标不是 {expected} 目录"

    deselected = len(terminalreporter.stats.get("deselected", []))
    if deselected:
        return False, f"有 {deselected} 条测试被筛掉了"
    # 并行跑时 `-k` / `--deselect` 是在各个 worker 里筛的，主进程的 terminalreporter 一条 deselected 都看不到，
    # 只看上面那一格会把筛过的一轮当成全量、按整套路由去查而假红——所以还要每个 worker 都说「我这边也没筛」。
    for enabled, reason in WORKER_COVERAGE_GATE_STATES:
        if not enabled:
            return False, reason
    return True, ""


def pytest_configure(config: pytest.Config) -> None:
    config.addinivalue_line("markers", "thread_titles: 这一份测试要后端照常在一轮结束以后另问一次标题（`no_thread_titles_unless_asked`）")


# 下面几条 autouse 的环境（隔离 HOME / 设置目录、开发钥匙、UTC 日历、不问标题、回包形状守卫）各用**自己的** `pytest.MonkeyPatch`，不用测试那一个
# `monkeypatch`：测试自己调 `monkeypatch.undo()` 只撤它自己打的补丁，撤不掉这几条（CONTROL 11-26：撤掉 HOME / 设置目录隔离会碰到真设置文件）。
# 收场时每条在自己那一段结束时还原；测试的 `monkeypatch` 后起、先收，还原到的正是这几条设的值。`test_conftest_isolation.py` 钉着。


@pytest.fixture(autouse=True)
def no_thread_titles_unless_asked(request: pytest.FixtureRequest) -> Generator[None, None, None]:
    """一轮正常结束以后后端另问一次标题（作者 11-18，`thread_title.after_round`）：缺省不问，标了 `thread_titles` 的测试才问。

    起标题那一次在这一轮结束以后的下一拍才发、不流式、不带工具，问的是那一刻的 `configured_model`。别的测试里那几个假服务商把「不带工具」的请求都当成
    交接写正文 / 读章顺手写摘要（`test_writer_handoff.Providers` 之类十来处），它就混进去、吃掉一份稿子；什么时候混进去看时机——同一份
    `test_writer_handoff.py` 那三条在 ab5ec04 的全量里过了、在 5c71b16 的门槛里红了（单子 order-ai-thread-title 报告第 8 节）。
    起标题自己的规矩在 `test_thread_title.py`（标了 `thread_titles`）里守；e2e 照常问（假服务商认得它）。"""
    with pytest.MonkeyPatch.context() as patched:
        if request.node.get_closest_marker("thread_titles") is None:
            from backend import thread_title

            patched.setattr(thread_title, "after_round", lambda *_args, **_kwargs: None)
        yield


@pytest.fixture(autouse=True)
def isolate_user_environment(tmp_path: Path) -> Generator[None, None, None]:
    """Make even tests that forget their own settings override harmless."""
    with pytest.MonkeyPatch.context() as patched:
        yield from _isolated(tmp_path, patched)


def _isolated(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Generator[None, None, None]:
    monkeypatch.setenv("HOME", str(tmp_path / "home"))
    monkeypatch.setenv("USERPROFILE", str(tmp_path / "home"))  # Windows 上 Path.home() 看的是它，不看 HOME
    # 运行文件夹：设置和作品的默认都在它下面的 data/。不指到临时目录，一条忘了设 NAVELSTAR_CONFIG_HOME
    # 的测试就会写进仓库的 data/settings.json（作者真实的密钥），收场时由设置守卫喊出来。
    monkeypatch.setenv("NAVELSTAR_HOME", str(tmp_path / "navelstar-home"))
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    monkeypatch.setenv("NAVELSTAR_WORKS_HOME", str(tmp_path / "works"))
    # 内置技能（`backend/builtin_skills`）缺省一个都没有：仓库里那几个加了、改了字，别的用例看到的技能清单和系统提示
    # 都不跟着变。要内置技能的用例自己往这里放，或者 delenv 读仓库里那一份（`test_skills.py`）。
    monkeypatch.setenv("NAVELSTAR_BUILTIN_SKILLS", str(tmp_path / "builtin-skills"))
    # 启动器第一次启动先试的那个端口：测试里一律不碰（设成 0 = 直接让系统给）。这台机器上可能正开着便携版、CONTROL 在跑升级演练，
    # 测试抢了它，那边就换了端口、浏览器里的排版跟着丢。要测缺省端口的用例自己设成一个空的。子进程起的启动器也继承它。
    monkeypatch.setenv("NAVELSTAR_DEFAULT_PORT", "0")
    yield


@pytest.fixture(autouse=True)
def page_key_on_test_clients(isolate_user_environment: None) -> Generator[None, None, None]:
    """页面钥匙（`backend/page_key.py`，作者 11-26 定「挡」；MCP 第一步 1a-2）：写接口、会交出密钥的读接口只认网页带的那一把 cookie，或者起服务时
    给了开发钥匙（`NAVELSTAR_DEV_PAGE_KEY`）、请求带着同一串的头。测试里直接建的 `TestClient`（九百多处）扮的就是网页，走开发钥匙那一条（CONTROL 11-26：
    开发钥匙只给测试自己起的后端，world.ts / conftest）：每条测试现生成一串放进环境变量，每一次发请求之前（`build_request`，`request` 和 `stream`
    都经过它）在要钥匙的那几种请求上带上那个头。不走 cookie：cookie 要先有设置里那一把（`settings.page_key` 会生成、写设置文件），「被拒什么都不改」
    那几条测试比的是设置文件的字节。专门测「不带钥匙」的那几条把 `client.bare = True`，就不带。只在测试里。

    写接口另带 `X-NavelStar-Write` 头（`page_key.WRITE_HEADER`，单子 WRITEHEADER）：网页每一笔写请求都带着它（`frontend/src/api/writeHeader.ts`）；
    `bare` 的也不带。"""
    import secrets
    from urllib.parse import urlsplit

    from starlette.testclient import TestClient

    from backend.page_key import DEV_ENV, HEADER, WRITE_HEADER, WRITE_METHODS, guarded

    original = TestClient.build_request

    def build_request(self: Any, method: str, url: Any, *args: Any, **kwargs: Any) -> Any:
        request = original(self, method, url, *args, **kwargs)
        path = urlsplit(str(request.url)).path
        path = (path[len("/api"):] if path == "/api" or path.startswith("/api/") else path).rstrip("/") or "/"
        key = os.environ.get(DEV_ENV)
        if key and not getattr(self, "bare", False) and guarded(str(method).upper(), path):
            request.headers[HEADER.decode("latin-1")] = key
        if not getattr(self, "bare", False) and str(method).upper() in WRITE_METHODS:
            request.headers[WRITE_HEADER.decode("latin-1")] = "1"
        return request

    with pytest.MonkeyPatch.context() as patched:
        patched.setenv(DEV_ENV, secrets.token_urlsafe(24))
        patched.setattr(TestClient, "build_request", build_request)
        yield


def book_in_works_root(name: str) -> Path:
    """作品文件夹里一本书的路径（书还没建，作品文件夹先建好）。`?package=` 只收书单上的书和开着的那一本（`app.package_param_guard`，EXP-BATCH46
    第 5 条）：测试要用 `?package=` 指另一本书时，把那本书建在这里——conftest 每条测试都把作品文件夹指到它自己的临时目录（`NAVELSTAR_WORKS_HOME`）。"""
    root = Path(os.environ["NAVELSTAR_WORKS_HOME"])
    root.mkdir(parents=True, exist_ok=True)
    return root / name


def page_key_headers() -> dict[str, str]:
    """不经 `TestClient`、直接拿 `httpx.AsyncClient(transport=ASGITransport(app=…))` 打 app 的那几份测试（并发、停一轮那几种要异步客户端）：建客户端时
    `headers=page_key_headers()`，扮网页带上开发钥匙和写接口要的那个头（同上面那一条；读接口多带一个头不碍事）。不全局改 `AsyncClient`：同一批测试里
    它还打假服务商，那几笔请求的头要原样。"""
    from backend.page_key import DEV_ENV, HEADER, WRITE_HEADER

    return {HEADER.decode("latin-1"): os.environ[DEV_ENV], WRITE_HEADER.decode("latin-1"): "1"}


@pytest.fixture(autouse=True)
def history_calendar_in_utc() -> Generator[None, None, None]:
    """「当天第一次改动前」、清理规则的每天 / 每周一份按本地日历切（`history.LOCAL_ZONE`，默认是这台机器的时区）。

    整套测试钉成 UTC：同一条测试在哪台机器上跑都是同一个答案（造的时刻离 UTC 午夜只差几个钟头的那几条，换到东八区或西十一区
    就会切到另一天）。要试本地日历的那几条自己再换（`test_history_local_day.py`）。
    """
    from datetime import UTC

    from backend import history

    with pytest.MonkeyPatch.context() as patched:
        patched.setattr(history, "LOCAL_ZONE", UTC)
        yield


@pytest.fixture(autouse=True)
def runtime_response_shape_guard() -> Generator[None, None, None]:
    """Audit every JSON 200 response against the app's published OpenAPI model."""
    from starlette.testclient import TestClient

    from backend.aggregate import aggregate_assembler

    original = TestClient.request
    schemas: dict[str, tuple[set[str], set[str]]] = {}
    resolving = False
    loader_snapshot = list(aggregate_assembler.loaders)

    def request(self, method: str, url: str, *args: Any, **kwargs: Any) -> Any:
        nonlocal resolving, loader_snapshot
        global RUNTIME_RESPONSE_SHAPE_CHECKS
        response = original(self, method, url, *args, **kwargs)
        if resolving or response.status_code != 200 or response.headers.get("content-type", "").split(";", 1)[0] != "application/json":
            return response
        path = url.split("?", 1)[0]
        if path == "/openapi.json":
            return response
        if not schemas:
            resolving = True
            try:
                doc = original(self, "GET", "/openapi.json").json()
                for route, methods in doc.get("paths", {}).items():
                    for verb, operation in methods.items():
                        if verb not in {"get", "post", "put", "patch", "delete"}:
                            continue
                        body = operation.get("responses", {}).get("200", {}).get("content", {}).get("application/json", {}).get("schema", {})
                        ref = body.get("$ref") or body.get("items", {}).get("$ref")
                        if ref:
                            name = ref.rsplit("/", 1)[-1]
                            model = doc["components"]["schemas"][name]
                            schemas[f"{verb} {route}"] = (set(model.get("properties", {})), set(model.get("required", [])))
                RUNTIME_TYPED_ROUTES.update(schemas)
            finally:
                resolving = False
        key = f"{method.lower()} {path}"
        promised = schemas.get(key)
        if promised is None:
            from fastapi.routing import APIRoute
            for route in self.app.routes:
                if isinstance(route, APIRoute) and method.upper() in (route.methods or set()) and route.path_regex.fullmatch(path):
                    key = f"{method.lower()} {route.path_format}"
                    promised = schemas.get(key)
                    break
        if promised is None:
            from fastapi.routing import APIRoute
            matched = any(
                isinstance(route, APIRoute)
                and method.upper() in (route.methods or set())
                and route.path_regex.fullmatch(path)
                for route in self.app.routes
            )
            if not matched:
                raise AssertionError((method, path, "没有任何路由匹配"))
            return response
        # The extension-point test adds a loader to this app instance; its /work
        # response is intentionally outside the published Work model.
        if aggregate_assembler.loaders != loader_snapshot:
            return response
        rows = response.json()
        rows = rows if isinstance(rows, list) else [rows]
        RUNTIME_AUDITED_ROUTES.add(key)
        for row in rows:
            if isinstance(row, dict):
                RUNTIME_RESPONSE_SHAPE_CHECKS += 1
                props, required = promised
                assert set(row) <= props, (key, "undeclared", sorted(set(row) - props))
                assert required <= set(row), (key, "missing", sorted(required - set(row)))
        return response

    with pytest.MonkeyPatch.context() as patched:
        patched.setattr(TestClient, "request", request)
        yield
    print(f"runtime response shape checks: {RUNTIME_RESPONSE_SHAPE_CHECKS}")


# 书的内容（NOWRITE，作者 12-25「没动书的操作一律不打点」）：作品库里除锁（`content_lock`）、库版本（`schema_migration`）以外的表，
# 去掉 `revision` 和 `*_at` 那几列——只动了这几样的写请求不算改书。
_NOT_BOOK_CONTENT_TABLES = frozenset({"content_lock", "schema_migration"})


def book_content_digest(package: Path) -> str | None:
    """这本书此刻的内容（见上）摘成一串；没有这本书回 `None`。

    读的是拷到临时目录的那一份（`work.sqlite3` 连同 `-wal`）：直接在书里开 WAL 库会建、删 `-shm` / `-wal`，书的文件夹修改时间跟着变，
    「被拒的写什么都不改」那几条（`test_harden_1103`、`test_write_header`）比的就是它。"""
    import shutil
    import sqlite3
    import tempfile
    from contextlib import closing

    db = package / "work.sqlite3"
    if not db.is_file():
        return None
    digest = hashlib.sha256()
    with tempfile.TemporaryDirectory(prefix="book-digest-") as scratch:
        copy = Path(scratch) / "work.sqlite3"
        shutil.copyfile(db, copy)
        wal = db.with_name(db.name + "-wal")
        if wal.is_file():
            shutil.copyfile(wal, copy.with_name(copy.name + "-wal"))
        with closing(sqlite3.connect(copy, timeout=10)) as conn:
            names = [row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table' ORDER BY name")]
            for name in names:
                if name in _NOT_BOOK_CONTENT_TABLES or name.startswith("sqlite_"):
                    continue
                columns = [row[1] for row in conn.execute(f'PRAGMA table_info("{name}")')
                           if row[1] != "revision" and not str(row[1]).endswith("_at")]
                if not columns:
                    continue
                listed = ", ".join(f'"{column}"' for column in columns)
                digest.update(f"{name}\0".encode())
                for row in conn.execute(f'SELECT {listed} FROM "{name}" ORDER BY {listed}'):
                    digest.update(repr(row).encode())
    return digest.hexdigest()


@pytest.fixture(autouse=True)
def history_point_routes_change_the_book() -> Generator[None, None, None]:
    """标着打点的写接口真改书（NOWRITE 判据 5，防再犯）：每一次经 `TestClient` 打到这种路由、回 2xx 的，比一下前后书的内容（`book_content_digest`），
    改了就把这条路由记进 `RUNTIME_BOOK_WRITING_ROUTES`。整轮跑完由「打点闸」查：标着打点的每一条都得至少有一次真改了书——没有就是不改书却打点
    （该标 `skips_history_point`），或者还没有一条测试让它真改一次书（补一条）。"""
    from urllib.parse import parse_qs, urlsplit

    from fastapi.routing import APIRoute
    from starlette.testclient import TestClient

    from backend.routes.common import history_point_of

    original = TestClient.request

    def request(self: Any, method: str, url: Any, *args: Any, **kwargs: Any) -> Any:
        verb = str(method).upper()
        if verb not in {"POST", "PUT", "PATCH", "DELETE"}:
            return original(self, method, url, *args, **kwargs)
        parts = urlsplit(str(url))
        route = next((one for one in getattr(self.app, "routes", []) if isinstance(one, APIRoute)
                      and verb in (one.methods or set()) and one.path_regex.fullmatch(parts.path)), None)
        if route is None or history_point_of(route) is not True:
            return original(self, method, url, *args, **kwargs)
        query = {**parse_qs(parts.query), **{key: [str(value)] for key, value in (kwargs.get("params") or {}).items()}}
        chosen = next(iter(query.get("package") or []), None) or getattr(self.app.state, "default_package", None)
        package = Path(str(chosen)).expanduser().resolve() if chosen else None
        before = book_content_digest(package) if package is not None else None
        response = original(self, method, url, *args, **kwargs)
        if package is not None and 200 <= response.status_code < 300 and book_content_digest(package) != before:
            RUNTIME_BOOK_WRITING_ROUTES.add(f"{verb} {route.path}")
        return response

    with pytest.MonkeyPatch.context() as patched:
        patched.setattr(TestClient, "request", request)
        yield


def history_point_routes() -> list[str]:
    """路由表里标着打点的全部写接口（`METHOD /path`）。"""
    from fastapi.routing import APIRoute

    from backend.app import create_app
    from backend.routes.common import history_point_of

    return sorted(f"{method} {route.path}" for route in create_app().routes if isinstance(route, APIRoute)
                  and history_point_of(route) is True for method in sorted((route.methods or set()) & {"POST", "PUT", "PATCH", "DELETE"}))


@pytest.hookimpl(optionalhook=True)
def pytest_testnodedown(node: Any, error: Any) -> None:
    """并行跑（pytest-xdist，`-n auto`）时，主进程收下每个 worker 那一份「有哪些带类型的路由、审计过哪些、本轮筛没筛」。

    覆盖闸要的是**整轮**审计过的路由，可并行时测试分在各个 worker 里跑，主进程自己一条都不跑、两份集合都是空的，
    `pytest_sessionfinish` 那一句 `not RUNTIME_TYPED_ROUTES` 就悄悄放行——不并起来，闸在并行下整个失效（10-05 量过：
    故意漏审一条 `get /work`，串行红、并行照绿）。所以 worker 收尾时把这几样交出来（`workeroutput`），主进程在这里并起来，
    收尾时照旧查一次。
    """
    output = getattr(node, "workeroutput", None) or {}
    RUNTIME_TYPED_ROUTES.update(output.get("runtime_typed_routes", []))
    RUNTIME_AUDITED_ROUTES.update(output.get("runtime_audited_routes", []))
    RUNTIME_BOOK_WRITING_ROUTES.update(output.get("runtime_book_writing_routes", []))
    state = output.get("coverage_gate_state")
    if state is None:
        WORKER_COVERAGE_GATE_STATES.append((False, f"{node.gateway.id} 中途退出，没交回它那一份"))
    else:
        WORKER_COVERAGE_GATE_STATES.append((bool(state[0]), str(state[1])))


def pytest_sessionfinish(session: pytest.Session, exitstatus: int) -> None:
    workeroutput = getattr(session.config, "workeroutput", None)
    if workeroutput is not None:
        # 并行跑时的 worker：两份集合交给主进程（`pytest_testnodedown`），覆盖闸和设置守卫都由主进程按整轮查。
        workeroutput["runtime_typed_routes"] = sorted(RUNTIME_TYPED_ROUTES)
        workeroutput["runtime_audited_routes"] = sorted(RUNTIME_AUDITED_ROUTES)
        workeroutput["runtime_book_writing_routes"] = sorted(RUNTIME_BOOK_WRITING_ROUTES)
        workeroutput["coverage_gate_state"] = list(_coverage_gate_state(session))
        return
    if _SETTINGS_GUARD_PATH is not None:
        after = _settings_sha256(_SETTINGS_GUARD_PATH)
        if after != _SETTINGS_GUARD_SHA256:
            session.exitstatus = 1
            terminalreporter = session.config.pluginmanager.get_plugin("terminalreporter")
            if terminalreporter is not None:
                terminalreporter.write_sep("!", _settings_guard_failure(
                    _SETTINGS_GUARD_PATH, _SETTINGS_GUARD_SHA256, after
                ))

    enabled, _ = _coverage_gate_state(session)
    if not enabled:
        return
    # 打点闸（NOWRITE 判据 5）：标着打点的写接口，整轮至少有一次真改了书的内容（`history_point_routes_change_the_book`）。
    idle = sorted(set(history_point_routes()) - RUNTIME_BOOK_WRITING_ROUTES)
    if idle:
        session.exitstatus = 1
        terminalreporter = session.config.pluginmanager.get_plugin("terminalreporter")
        if terminalreporter is not None:
            terminalreporter.write_sep("!", "打点闸失败：标着 takes_history_point，整轮没有一次真改了书的内容")
            for route in idle:
                terminalreporter.write_line(f"没见改书：{route}（不改书就标 @skips_history_point；改书就补一条让它真改一次书的测试）")
    if not RUNTIME_TYPED_ROUTES:
        return
    missing = sorted(RUNTIME_TYPED_ROUTES - RUNTIME_AUDITED_ROUTES)
    if missing:
        session.exitstatus = 1
        terminalreporter = session.config.pluginmanager.get_plugin("terminalreporter")
        if terminalreporter is not None:
            terminalreporter.write_sep("!", "运行时响应覆盖闸失败")
            for route in missing:
                terminalreporter.write_line(f"未审计：{route}")


def pytest_terminal_summary(terminalreporter: Any, exitstatus: int, config: pytest.Config) -> None:
    # Reuse the exact same decision as pytest_sessionfinish.  The reporter's
    # deselected stats are the result-level proof that this was not filtered.
    if CURRENT_SESSION is None:
        terminalreporter.write_line("覆盖闸未启用：这次不是全量运行（没有 pytest session）")
        return
    enabled, reason = _coverage_gate_state(CURRENT_SESSION)
    if not enabled:
        terminalreporter.write_line(f"覆盖闸未启用：这次不是全量运行（{reason}）")

REPO_ROOT = Path(__file__).resolve().parents[2]
TYPES_TS = REPO_ROOT / "frontend" / "src" / "types.ts"


@pytest.fixture
def seeded(tmp_path: Path) -> Path:
    """A package holding the checked-in 《巡夜录》 sample."""
    package = tmp_path / "巡夜录.navelstar"
    seed_package(package)
    return package


@pytest.fixture
def seed() -> dict[str, Any]:
    return sample_seed()


@pytest.fixture
def usual_umask() -> Generator[None, None, None]:
    """umask 022（Mac / Linux 的缺省）：不给权限建的目录就是 0755。测「建成 0700」用它：umask 077 的机器上不给权限也是 0700，
    改回不给权限那一刀就打不红。"""
    previous = os.umask(0o022)
    try:
        yield
    finally:
        os.umask(previous)


def run_agui_dispatch(package: Path, thread_id: str, run_id: str, user_message: str,
                      context_text: str = "", focus: dict[str, Any] | None = None,
                      derived_from_item_id: str | None = None, now_time_id: str | None = "t1",
                      forwarded: dict[str, Any] | None = None) -> tuple[int, str]:
    """Drive one AG-UI round through the production dispatch path and return the stream.

    Keep the receive callable alive after the body; disconnect truncates the stream.
    A fake ``http.disconnect`` is interpreted as a cancelled client by AG-UI and
    yields only RUN_STARTED, so the second receive deliberately waits instead.
    """
    import backend.agent as agent_module

    forwarded_props = {"contextText": context_text}
    if derived_from_item_id is not None:
        forwarded_props["derivedFromItemId"] = derived_from_item_id
    # 别的 forwardedProps 格子（「只审不改」的 `reviewOnly` 之类）原样并进去。
    forwarded_props.update(forwarded or {})
    body = json.dumps({
        "threadId": thread_id, "runId": run_id,
        "messages": [{"id": "msg", "role": "user", "content": user_message}],
        "tools": [], "context": [], "forwardedProps": forwarded_props,
    }, ensure_ascii=False).encode()
    receive_count = 0

    async def receive() -> dict[str, object]:
        nonlocal receive_count
        receive_count += 1
        if receive_count == 1:
            return {"type": "http.request", "body": body, "more_body": False}
        await asyncio.sleep(3600)
        return {"type": "http.request", "body": b"", "more_body": False}

    async def run() -> tuple[int, str]:
        from starlette.requests import Request
        request = Request({"type": "http", "method": "POST", "path": "/agent/chat",
                           "headers": [(b"content-type", b"application/json")], "query_string": b""}, receive)
        response = await agent_module.dispatch(request, str(package), thread_id=thread_id,
                                               now_time_id=now_time_id, focus=focus if focus is not None else {})
        if not hasattr(response, "body_iterator"):  # 没开跑就回了的（没配模型 503、往已删除的对话里接着说 409……）
            return response.status_code, bytes(response.body).decode()
        chunks: list[str] = []
        async for chunk in response.body_iterator:
            chunks.append(chunk.decode() if isinstance(chunk, bytes) else chunk)
        return response.status_code, "".join(chunks)

    return asyncio.run(run())


# ~~`rerolled_from`：`derived_from_item` 加一步，把记派生版那一刻被自动拒掉的父版撤回待处理（作者 10-15 重新抽卡拒旧版）~~——作者 10-28
# 起几版并行、不再自动拒，父版本来就还待处理，那几条测试直接用 `derived_from_item`。


def work_keys_from_types_ts() -> set[str]:
    """The field names of `Work` in `frontend/src/types.ts`.

    Parsed rather than copied so the contract test fails when the front end
    changes the aggregate's shape without the backend following.
    """
    if not TYPES_TS.is_file():
        pytest.skip("frontend/src/types.ts is not present in this checkout")
    block = re.search(r"export type Work = \{(.*?)\n\};", TYPES_TS.read_text(encoding="utf-8"), re.DOTALL)
    assert block is not None, "could not find `export type Work` in types.ts"
    return set(re.findall(r"^\s*(\w+)\??:", block.group(1), re.MULTILINE))


def paragraph_ranges(text: str) -> list[tuple[int, int]]:
    """Mirror of `manuscriptParagraphRanges` (`frontend/src/manuscript.ts:39`).

    换行即分段——单个 `\n` 也算分隔。跟前端那条 `separator` 一起改的。
    """
    if not text:
        return []
    ranges: list[tuple[int, int]] = []
    start = 0
    for match in re.finditer(r"\n(?:[\t ]*\n)*", text):
        if match.start() > start:
            ranges.append((start, match.start()))
        start = match.end()
    if start < len(text):
        ranges.append((start, len(text)))
    return ranges
