"""设置文件同时读写（10-05：fe 的 e2e 并行跑起来后读到过后端写了一半的 settings.json）。

两件事：
- 写是原子的：同目录写临时文件、fsync、再 `os.replace` 换上去——旁人读到的不是旧的一整份就是新的一整份，
  从不空、从不半截；写到一半出事，原文件一个字节不动、临时文件不留。
- 「读 → 改 → 写」整段在同一把锁里：界面一次连发几个保存（档案、当前模型、思考深度……），后端同步路由在线程池里并发跑，
  谁也不会拿着别人写之前的那一份改一格写回去、把别人刚改的格子（最坏是作者的服务商档案和 key）盖掉。
"""
from __future__ import annotations

import functools
import inspect
import json
import os
import re
import threading
import time
from collections.abc import Callable
from pathlib import Path
from typing import Any, Self

import pytest

from backend import settings


class _OsWith:
    """只换 `settings` 模块看到的那几个 os 函数，别的照转真 os——不去动整个进程的 os（并行跑时 worker 里还有别的线程）。"""

    def __init__(self, **overrides: Callable[..., Any]) -> None:
        self._overrides = overrides

    def __getattr__(self, name: str) -> Any:
        return self._overrides[name] if name in self._overrides else getattr(os, name)


def _patch_os(monkeypatch: pytest.MonkeyPatch, **overrides: Callable[..., Any]) -> None:
    monkeypatch.setattr(settings, "os", _OsWith(**overrides))


def _seed() -> Path:
    settings.write_provider("http://base/v1", "base-key", ["m1"], "base", name="底")
    return settings.user_settings_path()


def _leftovers(directory: Path) -> list[str]:
    """写完之后目录里不该多出来的东西：临时文件、把半截文件当「坏了」挪走的备份。"""
    return sorted(item.name for item in directory.iterdir() if item.name.endswith((".tmp", ".backup")))


def _halt_mid_write(monkeypatch: pytest.MonkeyPatch) -> None:
    """每次落盘写到一半停一下：直接截断目标文件再写的话，旁人这时读到的就是半截。"""
    real = settings._write_all

    def halting(fd: int, data: bytes) -> None:
        half = len(data) // 2
        real(fd, data[:half])
        time.sleep(0.01)
        real(fd, data[half:])

    monkeypatch.setattr(settings, "_write_all", halting)


def _slow_read_modify_write(monkeypatch: pytest.MonkeyPatch) -> None:
    """读到设置之后、写回之前停一下：不加锁的话，几个并发的保存都拿到同一份旧的、各改一格写回去，只剩最后一个的。"""
    real = settings.user_settings

    def slow() -> dict[str, Any]:
        value = real()
        time.sleep(0.02)
        return value

    monkeypatch.setattr(settings, "user_settings", slow)


class _Readers:
    """几个线程不停地读设置文件：原样读字节 json.loads 一遍，也走产品读设置的那一条（`settings._read`）。"""

    def __init__(self, path: Path, count: int = 3) -> None:
        self.path = path
        self.stop = threading.Event()
        self.bad: list[str] = []
        self.reads: list[int] = []
        self.threads = [threading.Thread(target=self._loop) for _ in range(count)]

    def _loop(self) -> None:
        reads = 0
        while not self.stop.is_set():
            raw = self.path.read_bytes()
            try:
                value = json.loads(raw)
            except ValueError:
                self.bad.append(f"半截：{len(raw)} 字节")
                continue
            if not isinstance(value, dict) or not value.get("profiles"):
                self.bad.append(f"没有档案：{sorted(value) if isinstance(value, dict) else type(value).__name__}")
            if not settings._read(self.path).get("profiles"):
                self.bad.append("settings._read 回了空的")
            reads += 1
        self.reads.append(reads)

    def __enter__(self) -> Self:
        for thread in self.threads:
            thread.start()
        return self

    def __exit__(self, *exc: object) -> None:
        self.stop.set()
        for thread in self.threads:
            thread.join()


def _all_at_once(jobs: list[Callable[[], object]]) -> list[BaseException]:
    barrier = threading.Barrier(len(jobs))
    errors: list[BaseException] = []

    def run(job: Callable[[], object]) -> None:
        barrier.wait()
        try:
            job()
        except BaseException as exc:  # noqa: BLE001 — 收起来在主线程里断言
            errors.append(exc)

    threads = [threading.Thread(target=run, args=(job,)) for job in jobs]
    for thread in threads:
        thread.start()
    for thread in threads:
        thread.join()
    return errors


def test_readers_never_see_an_empty_or_half_written_settings_file(monkeypatch: pytest.MonkeyPatch) -> None:
    path = _seed()
    _halt_mid_write(monkeypatch)
    with _Readers(path) as readers:
        for minutes in range(20):
            settings.write_collaboration_settings(minutes, True, True)
    assert readers.bad == []
    assert sum(readers.reads) > 0
    assert settings.collaboration_settings()["collabNewThreadTimeoutMinutes"] == 19
    assert _leftovers(path.parent) == []


def test_concurrent_saves_keep_every_field_each_of_them_changed(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path,
) -> None:
    path = _seed()
    book = tmp_path / "book.navelstar"
    _halt_mid_write(monkeypatch)
    _slow_read_modify_write(monkeypatch)
    jobs: list[Callable[[], object]] = [
        functools.partial(settings.write_provider, f"http://p{i}/v1", f"key-{i}", [f"m{i}"], f"p{i}", name=f"档{i}")
        for i in range(4)
    ]
    jobs += [
        lambda: settings.write_agent(book, profile_id="base", model="m1", reasoning_effort="high"),
        lambda: settings.set_skill_disabled("outline", True),
        lambda: settings.write_collaboration_settings(45, False, True),
        lambda: settings.save_last_package("book.navelstar", 7),
    ]
    with _Readers(path) as readers:
        errors = _all_at_once(jobs)

    assert errors == []
    assert readers.bad == []
    saved = json.loads(path.read_text(encoding="utf-8"))
    profiles = {item["id"]: item for item in saved["profiles"]}
    assert sorted(profiles) == ["base", "p0", "p1", "p2", "p3"]
    assert profiles["base"]["apiKey"] == "base-key"  # 作者原来那一档和它的 key 没被谁拿着旧的一份盖掉
    assert [profiles[f"p{i}"]["apiKey"] for i in range(4)] == ["key-0", "key-1", "key-2", "key-3"]
    assert saved["agent"]["model"] == "m1"
    assert saved["agent"]["reasoningEffort"] == "high"
    assert saved["skills"]["disabled"] == ["outline"]
    assert saved["collabNewThreadTimeoutMinutes"] == 45
    assert saved["lastPackage"] == "book.navelstar"
    assert json.loads((book / "settings.json").read_text(encoding="utf-8"))["agent"]["modelName"] == "m1"
    assert _leftovers(path.parent) == []
    assert _leftovers(book) == []


def test_a_save_that_fails_before_the_rename_leaves_the_old_file_and_no_temp_file(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path = _seed()
    before = path.read_bytes()
    listing = sorted(os.listdir(path.parent))

    def disk_full(fd: int) -> None:
        raise OSError(28, "No space left on device")

    _patch_os(monkeypatch, fsync=disk_full)
    with pytest.raises(OSError, match="No space left"):
        settings.write_provider("http://new/v1", "new-key", [], "base")
    assert path.read_bytes() == before
    assert sorted(os.listdir(path.parent)) == listing


def test_a_briefly_locked_settings_file_is_retried_until_the_rename_goes_through(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # Windows：目标文件正被别人开着（杀毒、记事本，也包括本进程里同时在读设置的那个请求）时，os.replace 报 PermissionError。
    path = _seed()
    real_replace = os.replace
    targets: list[str] = []

    def locked_twice(source: Any, target: Any) -> None:
        targets.append(Path(target).name)
        if len(targets) <= 2:
            raise PermissionError(13, "The process cannot access the file because it is being used by another process")
        real_replace(source, target)

    _patch_os(monkeypatch, replace=locked_twice)
    settings.write_provider("http://new/v1", None, ["m2"], "base")
    assert targets == ["settings.json"] * 3
    saved = json.loads(path.read_text(encoding="utf-8"))
    assert saved["profiles"][0]["baseUrl"] == "http://new/v1"
    assert _leftovers(path.parent) == []


def test_a_settings_file_that_stays_locked_gives_up_and_keeps_the_old_file(monkeypatch: pytest.MonkeyPatch) -> None:
    path = _seed()
    before = path.read_bytes()
    attempts: list[str] = []

    def always_locked(source: Any, target: Any) -> None:
        attempts.append(Path(target).name)
        raise PermissionError(13, "being used by another process")

    _patch_os(monkeypatch, replace=always_locked)
    with pytest.raises(PermissionError):
        settings.write_provider("http://new/v1", "new-key", [], "base")
    assert attempts == ["settings.json"] * settings._REPLACE_ATTEMPTS
    assert path.read_bytes() == before
    assert _leftovers(path.parent) == []


def test_a_short_os_write_is_continued_until_the_whole_file_is_written(monkeypatch: pytest.MonkeyPatch) -> None:
    # os.write 可以只写进去一部分、返回写了几个字节；只写一次的话，换上去的就是半截。
    path = _seed()

    def seven_bytes_at_a_time(fd: int, data: Any) -> int:
        return os.write(fd, bytes(data[:7]))

    _patch_os(monkeypatch, write=seven_bytes_at_a_time)
    settings.write_provider("http://new/v1", "new-key", ["m1", "m2"], "base")
    saved = json.loads(path.read_text(encoding="utf-8"))
    assert saved["profiles"][0]["apiKey"] == "new-key"


def test_two_atomic_writes_to_one_file_at_once_never_share_a_temp_file(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path,
) -> None:
    # 锁只管读改写的入口；导入书时带过去的设置走同一个原子写、不进那把锁。两个同时写同一个文件，临时文件名也不能撞
    # （O_EXCL：撞了就报错，不去写别人的）。
    path = tmp_path / "book.navelstar" / "settings.json"
    path.parent.mkdir()
    _halt_mid_write(monkeypatch)
    payloads = [json.dumps({"writer": i}).encode() for i in range(4)]
    errors = _all_at_once([functools.partial(settings.write_file_atomically, path, data) for data in payloads])
    assert errors == []
    assert path.read_bytes() in payloads
    assert _leftovers(path.parent) == []


@pytest.mark.skipif(os.name == "nt", reason="Windows 上建软链要管理员权限")
def test_saving_through_a_symlinked_settings_file_keeps_the_link(tmp_path: Path) -> None:
    real = tmp_path / "synced" / "settings.json"
    real.parent.mkdir()
    real.write_text("{}\n", encoding="utf-8")
    link = settings.user_settings_path()
    link.parent.mkdir(parents=True, exist_ok=True)
    link.symlink_to(real)
    settings.write_provider("http://base/v1", "base-key", [], "base")
    assert link.is_symlink()
    assert json.loads(real.read_text(encoding="utf-8"))["profiles"][0]["apiKey"] == "base-key"


# ---- 每一个「读 → 改 → 写」设置的入口都在那把锁里 ----------------------------------------------------

_WRITERS: dict[str, Callable[[Path], object]] = {
    "save_works_root": lambda book: settings.save_works_root(str(book.parent / "works")),
    "save_last_package": lambda book: settings.save_last_package("book.navelstar", 3),
    "clear_last_package": lambda book: settings.clear_last_package(),
    "save_available_models": lambda book: settings.save_available_models(["m9"], "http://base/v1", "base"),
    "write_collaboration_settings": lambda book: settings.write_collaboration_settings(10, True, False),
    "set_skill_disabled": lambda book: settings.set_skill_disabled("outline", True),
    "write_provider": lambda book: settings.write_provider("http://base/v1", None, ["m1"], "base"),
    "rename_provider": lambda book: settings.rename_provider("base", "改名"),
    "set_profile_enabled": lambda book: settings.set_profile_enabled("spare", False),
    "delete_provider": lambda book: settings.delete_provider("spare"),
    "write_agent": lambda book: settings.write_agent(book, profile_id="base", model="m1", reasoning_effort="high"),
    "write_embedding": lambda book: settings.write_embedding(book, None),
}


def test_the_writer_list_covers_every_function_that_writes_settings() -> None:
    # `\b`：`_settings_for_write(` 里也有「_write(」这几个字，它只读不写。
    calls_write = re.compile(r"\b_write\(")
    writes = sorted(
        name for name, member in inspect.getmembers(settings, inspect.isfunction)
        if member.__module__ == settings.__name__ and name != "_write"
        and calls_write.search(inspect.getsource(inspect.unwrap(member)))
    )
    assert writes == sorted(_WRITERS)


@pytest.mark.parametrize("name", sorted(_WRITERS))
def test_every_settings_writer_reads_and_writes_inside_the_lock(
    name: str, monkeypatch: pytest.MonkeyPatch, tmp_path: Path,
) -> None:
    _seed()
    settings.write_provider("http://spare/v1", "spare-key", [], "spare", name="备用")
    settings.save_last_package("book.navelstar", 1)
    seen: list[tuple[str, bool]] = []
    real_read, real_write = settings._read, settings._write

    def watched_read(path: Path) -> dict[str, Any]:
        seen.append(("read", settings._SETTINGS_LOCK._is_owned()))  # type: ignore[attr-defined]
        return real_read(path)

    def watched_write(path: Path, value: dict[str, Any]) -> None:
        seen.append(("write", settings._SETTINGS_LOCK._is_owned()))  # type: ignore[attr-defined]
        real_write(path, value)

    monkeypatch.setattr(settings, "_read", watched_read)
    monkeypatch.setattr(settings, "_write", watched_write)
    _WRITERS[name](tmp_path / "book.navelstar")
    assert {kind for kind, _ in seen} == {"read", "write"}
    assert [kind for kind, owned in seen if not owned] == []
