from __future__ import annotations

from pathlib import Path
from types import SimpleNamespace
from typing import Any

import pytest

from backend.settings import app_root, save_last_package, user_settings_path
from backend.tests import conftest
from backend.tests.conftest import _settings_guard_failure


def test_autouse_environment_isolates_production_settings_path(tmp_path: Path) -> None:
    save_last_package("fixture-probe.navelstar", 1)
    assert user_settings_path() == tmp_path / "config" / "settings.json"
    # 运行文件夹也要隔开：设置和作品的默认都在它下面的 data/，仓库那份里是作者真实的密钥。
    assert app_root() == tmp_path / "navelstar-home"


def test_settings_guard_failure_never_includes_file_contents(tmp_path: Path) -> None:
    fake_key = "test-key-" + "0" * 32
    path = tmp_path / "settings.json"
    path.write_text(fake_key, encoding="utf-8")
    message = _settings_guard_failure(
        path,
        "before-sha256",
        "after-sha256",
    )
    assert fake_key not in message
    assert "before-sha256" in message
    assert "after-sha256" in message


# ---- 并行跑（pytest-xdist）时覆盖闸照样要按整轮查 -------------------------------------------------
# 下面几条只调 conftest 里的钩子、用假的 session / worker 节点；本轮真用的几份集合先换成空的，测完 monkeypatch 换回去，
# 不会把假路由混进这一轮真正的覆盖闸。


@pytest.fixture
def fresh_gate(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(conftest, "RUNTIME_TYPED_ROUTES", set())
    monkeypatch.setattr(conftest, "RUNTIME_AUDITED_ROUTES", set())
    monkeypatch.setattr(conftest, "WORKER_COVERAGE_GATE_STATES", [])
    monkeypatch.setattr(conftest, "_SETTINGS_GUARD_PATH", None)  # 设置守卫是这一轮真的那一道，不在这里跑
    # 打点闸（NOWRITE）在同一个收尾里查：这几条测的是覆盖闸，标着打点的路由都当见过真改书；打点闸自己的在下面几条。
    monkeypatch.setattr(conftest, "RUNTIME_BOOK_WRITING_ROUTES", set(conftest.history_point_routes()))


def _fake_session(*, workeroutput: dict[str, Any] | None = None, deselected: int = 0) -> Any:
    lines: list[str] = []
    reporter = SimpleNamespace(
        stats={"deselected": [object()] * deselected} if deselected else {},
        lines=lines,
        write_sep=lambda sep, title: lines.append(title),
        write_line=lines.append,
    )
    config = SimpleNamespace(
        pluginmanager=SimpleNamespace(get_plugin=lambda name: reporter if name == "terminalreporter" else None),
        args=[str(Path(conftest.__file__).parent)],
    )
    if workeroutput is not None:
        config.workeroutput = workeroutput
    return SimpleNamespace(config=config, exitstatus=0)


def _worker_finishes(
    monkeypatch: pytest.MonkeyPatch, typed: set[str], audited: set[str], *, deselected: int = 0
) -> dict[str, Any]:
    """一个 worker 跑完自己那一份、收尾：交出去的就是 xdist 送回主进程的 `workeroutput`。"""
    monkeypatch.setattr(conftest, "RUNTIME_TYPED_ROUTES", set(typed))
    monkeypatch.setattr(conftest, "RUNTIME_AUDITED_ROUTES", set(audited))
    output: dict[str, Any] = {}
    conftest.pytest_sessionfinish(_fake_session(workeroutput=output, deselected=deselected), 0)
    return output


def _controller_receives(monkeypatch: pytest.MonkeyPatch, *outputs: dict[str, Any]) -> None:
    monkeypatch.setattr(conftest, "RUNTIME_TYPED_ROUTES", set())
    monkeypatch.setattr(conftest, "RUNTIME_AUDITED_ROUTES", set())
    for index, output in enumerate(outputs):
        conftest.pytest_testnodedown(SimpleNamespace(workeroutput=output, gateway=SimpleNamespace(id=f"gw{index}")), None)


@pytest.mark.usefixtures("fresh_gate")
def test_parallel_controller_gates_the_union_of_every_workers_routes(monkeypatch: pytest.MonkeyPatch) -> None:
    first = _worker_finishes(monkeypatch, {"get /a", "get /b"}, {"get /a"})
    second = _worker_finishes(monkeypatch, {"get /a", "get /b", "get /c"}, {"get /b"})
    _controller_receives(monkeypatch, first, second)

    assert conftest.RUNTIME_TYPED_ROUTES == {"get /a", "get /b", "get /c"}
    assert conftest.RUNTIME_AUDITED_ROUTES == {"get /a", "get /b"}
    controller = _fake_session()
    assert conftest._coverage_gate_state(controller) == (True, "")
    conftest.pytest_sessionfinish(controller, 0)
    assert controller.exitstatus == 1  # get /c 哪个 worker 都没审计到：并起来照样红
    reporter = controller.config.pluginmanager.get_plugin("terminalreporter")
    assert reporter.lines == ["运行时响应覆盖闸失败", "未审计：get /c"]


@pytest.mark.usefixtures("fresh_gate")
def test_parallel_controller_passes_when_the_workers_together_audited_everything(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    first = _worker_finishes(monkeypatch, {"get /a", "get /b"}, {"get /a"})
    second = _worker_finishes(monkeypatch, {"get /a", "get /b"}, {"get /b"})
    _controller_receives(monkeypatch, first, second)

    controller = _fake_session()
    conftest.pytest_sessionfinish(controller, 0)
    assert controller.exitstatus == 0


@pytest.mark.usefixtures("fresh_gate")
def test_parallel_filter_seen_only_by_a_worker_turns_the_gate_off(monkeypatch: pytest.MonkeyPatch) -> None:
    # `-k` / `--deselect` 是 worker 各自筛的，主进程的 terminalreporter 里一条 deselected 都没有。
    first = _worker_finishes(monkeypatch, {"get /a", "get /b"}, {"get /a"}, deselected=7)
    second = _worker_finishes(monkeypatch, {"get /a", "get /b"}, set(), deselected=7)
    _controller_receives(monkeypatch, first, second)

    controller = _fake_session()
    assert conftest._coverage_gate_state(controller) == (False, "有 7 条测试被筛掉了")
    conftest.pytest_sessionfinish(controller, 0)
    assert controller.exitstatus == 0  # 筛过的一轮不按整套路由查，不假红


@pytest.mark.usefixtures("fresh_gate")
def test_parallel_worker_that_died_without_its_share_turns_the_gate_off(monkeypatch: pytest.MonkeyPatch) -> None:
    first = _worker_finishes(monkeypatch, {"get /a", "get /b"}, {"get /a", "get /b"})
    _controller_receives(monkeypatch, first, {})

    enabled, reason = conftest._coverage_gate_state(_fake_session())
    assert enabled is False
    assert "gw1" in reason


@pytest.mark.usefixtures("fresh_gate")
def test_parallel_worker_hands_its_share_over_instead_of_gating_alone(monkeypatch: pytest.MonkeyPatch) -> None:
    session = _fake_session(workeroutput={})
    monkeypatch.setattr(conftest, "RUNTIME_TYPED_ROUTES", {"get /a", "get /b"})
    monkeypatch.setattr(conftest, "RUNTIME_AUDITED_ROUTES", {"get /a"})
    monkeypatch.setattr(conftest, "RUNTIME_BOOK_WRITING_ROUTES", {"PUT /chapters/{chapter_id}/text"})
    conftest.pytest_sessionfinish(session, 0)

    # 一个 worker 只跑了一部分，它自己那份缺 get /b 是正常的：不在 worker 里判红，交给主进程并起来再查。
    assert session.exitstatus == 0
    assert session.config.workeroutput == {
        "runtime_typed_routes": ["get /a", "get /b"],
        "runtime_audited_routes": ["get /a"],
        "runtime_book_writing_routes": ["PUT /chapters/{chapter_id}/text"],
        "coverage_gate_state": [True, ""],
    }


# ---- 打点闸（NOWRITE 判据 5）：标着打点的写接口整轮至少真改一次书的内容，各个 worker 的并起来算 ------------------------------


def _book_writing_share(monkeypatch: pytest.MonkeyPatch, seen: set[str]) -> dict[str, Any]:
    """一个 worker 跑完、交出它见过真改书的那几条（`workeroutput`）。"""
    monkeypatch.setattr(conftest, "RUNTIME_TYPED_ROUTES", set())
    monkeypatch.setattr(conftest, "RUNTIME_AUDITED_ROUTES", set())
    monkeypatch.setattr(conftest, "RUNTIME_BOOK_WRITING_ROUTES", set(seen))
    output: dict[str, Any] = {}
    conftest.pytest_sessionfinish(_fake_session(workeroutput=output), 0)
    return output


def _controller_finishes(monkeypatch: pytest.MonkeyPatch, *outputs: dict[str, Any]) -> Any:
    monkeypatch.setattr(conftest, "RUNTIME_BOOK_WRITING_ROUTES", set())
    _controller_receives(monkeypatch, *outputs)
    controller = _fake_session()
    conftest.pytest_sessionfinish(controller, 0)
    return controller


@pytest.mark.usefixtures("fresh_gate")
def test_history_point_gate_names_a_takes_route_no_worker_saw_change_the_book(monkeypatch: pytest.MonkeyPatch) -> None:
    takes = conftest.history_point_routes()
    assert len(takes) > 60 and "PATCH /work" in takes and "PUT /ai-mode" not in takes  # 筛法没坏
    half = len(takes) // 2
    first = _book_writing_share(monkeypatch, set(takes[:half]) - {"PATCH /work"})
    second = _book_writing_share(monkeypatch, set(takes[half:]) - {"PATCH /work"})
    controller = _controller_finishes(monkeypatch, first, second)
    assert controller.exitstatus == 1
    assert controller.config.pluginmanager.get_plugin("terminalreporter").lines == [
        "打点闸失败：标着 takes_history_point，整轮没有一次真改了书的内容",
        "没见改书：PATCH /work（不改书就标 @skips_history_point；改书就补一条让它真改一次书的测试）",
    ]


@pytest.mark.usefixtures("fresh_gate")
def test_history_point_gate_passes_when_the_workers_together_saw_every_takes_route_change_the_book(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    takes = conftest.history_point_routes()
    first = _book_writing_share(monkeypatch, set(takes[::2]))
    second = _book_writing_share(monkeypatch, set(takes[1::2]))
    controller = _controller_finishes(monkeypatch, first, second)
    assert controller.exitstatus == 0
    assert controller.config.pluginmanager.get_plugin("terminalreporter").lines == []


def test_book_content_digest_ignores_revision_timestamps_and_locks_but_not_the_title(seeded: Path) -> None:
    """改书名算改了书；只动 revision、`*_at`、锁不算（`book_content_digest`）。摘的时候不碰书的文件夹（读的是拷出去的那一份）。"""
    import sqlite3
    from contextlib import closing

    from backend.locks import toggle_lock

    listing = sorted((p.name, p.stat().st_mtime_ns) for p in seeded.iterdir())
    folder = seeded.stat().st_mtime_ns
    before = conftest.book_content_digest(seeded)
    assert before is not None and conftest.book_content_digest(seeded) == before
    assert seeded.stat().st_mtime_ns == folder and sorted((p.name, p.stat().st_mtime_ns) for p in seeded.iterdir()) == listing
    toggle_lock(str(seeded), "chapter", "c3")  # 锁 + revision 加一
    with closing(sqlite3.connect(seeded / "work.sqlite3")) as conn, conn:
        conn.execute("UPDATE writing_rule SET updated_at = 'x'")
    assert conftest.book_content_digest(seeded) == before
    with closing(sqlite3.connect(seeded / "work.sqlite3")) as conn, conn:
        conn.execute("UPDATE work SET title = title || '（改）'")
    assert conftest.book_content_digest(seeded) != before
