"""设置文件同时读写（10-05：fe 的 e2e 并行跑起来后读到过后端写了一半的 settings.json）。

两件事：
- 写是原子的：同目录写临时文件、fsync、再 `os.replace` 换上去——旁人读到的不是旧的一整份就是新的一整份，
  从不空、从不半截；写到一半出事，原文件一个字节不动、临时文件不留。
- 「读 → 改 → 写」整段在同一把锁里：界面一次连发几个保存（档案、当前模型、思考深度……），后端同步路由在线程池里并发跑，
  谁也不会拿着别人写之前的那一份改一格写回去、把别人刚改的格子（最坏是作者的服务商档案和 key）盖掉。
- 本进程里读设置也拿那把锁（10-05 出包 CI 的 pytest-windows）：Windows 上开着的读句柄挡得住换名、换名那一瞬去开也被拒；
  读被拒不许当成空的——短重试，还不行就抛。下面 `_WindowsSharing` 在 mac / Linux 上照着 Windows 的规矩模拟这一层。
"""
from __future__ import annotations

import functools
import inspect
import json
import os
import re
import threading
import time
from collections import Counter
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


class _ReaderThreads:
    """几个线程不停地读，直到 `with` 结束。`read_once` 回 ``None`` 是读到了完整的一份、回 ``""`` 是这一次不算
    （外面的程序在 Windows 上换名那一瞬被拒，得自己再读）、回别的字是毛病。抛出来的也记成毛病。"""

    def __init__(self, read_once: Callable[[], str | None], count: int = 3) -> None:
        self._read_once = read_once
        self.stop = threading.Event()
        self.bad: list[str] = []
        self.reads: list[int] = []
        self.threads = [threading.Thread(target=self._loop) for _ in range(count)]

    def _loop(self) -> None:
        reads = 0
        while not self.stop.is_set():
            try:
                problem = self._read_once()
            except Exception as exc:  # noqa: BLE001 — 收起来在主线程里断言
                problem = f"{type(exc).__name__}: {exc}"
            if problem is None:
                reads += 1
            elif problem:
                self.bad.append(problem)
        self.reads.append(reads)

    def __enter__(self) -> Self:
        for thread in self.threads:
            thread.start()
        return self

    def __exit__(self, *exc: object) -> None:
        self.stop.set()
        for thread in self.threads:
            thread.join()


def _outside_reader(path: Path) -> Callable[[], str | None]:
    """另一个进程（fe 的 e2e、作者的编辑器）读原样字节：不拿锁，只看读到的是不是完整的一份。

    Windows 上换名那一瞬去开会被拒，外面的程序得自己再读一次，不算毛病。每读一次歇 5ms：不歇的话三个线程轮番开着它，
    在 Windows 上就是一个一直不放手的外部进程，换名永远换不上（10-05 CI 那两条就红在这：测试自己把写饿死了）。
    """

    def read_once() -> str | None:
        try:
            raw = path.read_bytes()
        except PermissionError:
            return ""
        finally:
            time.sleep(0.005)
        try:
            value = json.loads(raw)
        except ValueError:
            return f"半截：{len(raw)} 字节"
        if not isinstance(value, dict) or not value.get("profiles"):
            return f"没有档案：{sorted(value) if isinstance(value, dict) else type(value).__name__}"
        return None

    return read_once


def _in_process_reader(path: Path) -> Callable[[], str | None]:
    """本进程里别的请求读设置（`GET /settings/model` 那种）：走产品那一条 `settings._read`。不许抛、不许回空的。"""

    def read_once() -> str | None:
        return None if settings._read(path).get("profiles") else "settings._read 回了空的"

    return read_once


def _key(path: Any) -> str:
    return os.path.normcase(os.path.abspath(os.fspath(path)))


class _Held:
    """开着的一个句柄：读的时候多占一会儿（`hold` 秒），关掉时从「开着」里除名。"""

    def __init__(self, handle: Any, release: Callable[[], None], hold: float) -> None:
        self._handle = handle
        self._release = release
        self._hold = hold
        self._closed = False

    def read(self, *args: Any) -> Any:
        time.sleep(self._hold)
        return self._handle.read(*args)

    def close(self) -> None:
        if not self._closed:
            self._closed = True
            self._handle.close()
            self._release()

    def __enter__(self) -> Self:
        return self

    def __exit__(self, *exc: object) -> None:
        self.close()

    def __getattr__(self, name: str) -> Any:
        return getattr(self._handle, name)


class _WindowsSharing:
    """在 mac / Linux 上照 Windows 的规矩模拟文件共享（Python 的 open 不带 FILE_SHARE_DELETE）：

    - 有句柄开着这个文件时，换名换不上它（源或目标都算）：``PermissionError [WinError 5] Access is denied``；
    - 正在换名的那一瞬去开它：``PermissionError [Errno 13] Permission denied``。

    拦的是 ``Path.open``（`Path.read_text` / `read_bytes` 都经过它，改之前、改之后的读设置都走这里）和 settings 模块看到的
    ``os.replace``。`collisions` 记本进程里自己撞上的；`deny_open` / `deny_replace` 假装外面的进程占着，记进 `outside`。
    """

    def __init__(self, monkeypatch: pytest.MonkeyPatch, hold: float = 0.002, swap: float = 0.002) -> None:
        self._lock = threading.Lock()
        self._holders: Counter[str] = Counter()
        self._swapping: set[str] = set()
        self._deny_open: dict[str, int] = {}
        self._deny_replace: dict[str, int] = {}
        self.collisions: list[str] = []
        self.outside: list[str] = []
        real_open = Path.open
        real_replace = os.replace

        def release(key: str) -> None:
            with self._lock:
                self._holders[key] -= 1

        def fake_open(path: Path, *args: Any, **kwargs: Any) -> Any:
            key = _key(path)
            with self._lock:
                if key in self._swapping:
                    self.collisions.append(f"开 {path.name} 撞上换名")
                    raise PermissionError(13, "Permission denied", str(path))
                if self._take(self._deny_open, key):
                    self.outside.append(f"外面的进程独占着 {path.name}")
                    raise PermissionError(13, "Permission denied", str(path))
                self._holders[key] += 1
            try:
                handle = real_open(path, *args, **kwargs)
            except BaseException:
                release(key)
                raise
            return _Held(handle, functools.partial(release, key), hold)

        def fake_replace(source: Any, target: Any) -> None:
            keys = (_key(source), _key(target))
            with self._lock:
                if any(self._holders[key] > 0 for key in keys):
                    self.collisions.append(f"换名撞上开着的 {Path(target).name}")
                    raise PermissionError(13, "Access is denied", str(target))
                if any(self._take(self._deny_replace, key) for key in keys):
                    self.outside.append(f"外面的进程开着 {Path(target).name}")
                    raise PermissionError(13, "Access is denied", str(target))
                self._swapping.update(keys)
            try:
                time.sleep(swap)
                real_replace(source, target)
            finally:
                with self._lock:
                    self._swapping.difference_update(keys)

        monkeypatch.setattr(Path, "open", fake_open)
        _patch_os(monkeypatch, replace=fake_replace)

    @staticmethod
    def _take(denials: dict[str, int], key: str) -> bool:
        remaining = denials.get(key, 0)
        if remaining == 0:
            return False
        if remaining > 0:
            denials[key] = remaining - 1
        return True

    def deny_open(self, path: Path, times: int) -> None:
        """外面的进程独占地开着它 `times` 次（-1：一直不放）。"""
        with self._lock:
            self._deny_open[_key(path)] = times

    def deny_replace(self, path: Path, times: int) -> None:
        """外面的进程开着它，换名换不上 `times` 次。"""
        with self._lock:
            self._deny_replace[_key(path)] = times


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
    with _ReaderThreads(_outside_reader(path)) as outside, _ReaderThreads(_in_process_reader(path)) as inside:
        for minutes in range(20):
            settings.save_last_package(f"book-{minutes}.navelstar", minutes)
    assert outside.bad == []
    assert inside.bad == []
    assert sum(outside.reads) > 0
    assert sum(inside.reads) > 0
    assert settings.user_settings()["lastPackage"] == "book-19.navelstar"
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
        lambda: settings.save_last_package("book.navelstar", 7),
    ]
    with _ReaderThreads(_outside_reader(path)) as outside, _ReaderThreads(_in_process_reader(path)) as inside:
        errors = _all_at_once(jobs)

    assert errors == []
    assert outside.bad == []
    assert inside.bad == []
    saved = json.loads(path.read_text(encoding="utf-8"))
    profiles = {item["id"]: item for item in saved["profiles"]}
    assert sorted(profiles) == ["base", "p0", "p1", "p2", "p3"]
    assert profiles["base"]["apiKey"] == "base-key"  # 作者原来那一档和它的 key 没被谁拿着旧的一份盖掉
    assert [profiles[f"p{i}"]["apiKey"] for i in range(4)] == ["key-0", "key-1", "key-2", "key-3"]
    assert saved["agent"]["model"] == "m1"
    assert saved["agent"]["reasoningEffort"] == "high"
    assert saved["skills"]["disabled"] == ["outline"]
    assert saved["lastPackage"] == "book.navelstar"
    assert json.loads((book / "settings.json").read_text(encoding="utf-8"))["agent"]["modelName"] == "m1"
    assert _leftovers(path.parent) == []
    assert _leftovers(book) == []


# ---- Windows 的文件共享规矩（mac / Linux 上用 `_WindowsSharing` 模拟；Windows 上真规矩外面再套一层，一样要过）----------


def test_on_windows_in_process_reads_never_collide_with_the_swap(monkeypatch: pytest.MonkeyPatch) -> None:
    # 10-05 CI：本进程里三个线程不停地读，os.replace 次次撞上开着的句柄、10 次重试用完；换名那一瞬去开的被拒、旧的 `_read`
    # 当成空的。读和换名拿同一把锁，两边就碰不上。
    path = _seed()
    sharing = _WindowsSharing(monkeypatch)
    with _ReaderThreads(_in_process_reader(path)) as inside:
        for minutes in range(20):
            settings.save_last_package(f"book-{minutes}.navelstar", minutes)
    assert sharing.collisions == []
    assert inside.bad == []
    assert sum(inside.reads) > 0
    assert settings.user_settings()["lastPackage"] == "book-19.navelstar"


def test_on_windows_concurrent_saves_beside_in_process_reads_keep_every_field(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path,
) -> None:
    path = _seed()
    book = tmp_path / "book.navelstar"
    _slow_read_modify_write(monkeypatch)
    sharing = _WindowsSharing(monkeypatch)
    jobs: list[Callable[[], object]] = [
        functools.partial(settings.write_provider, f"http://p{i}/v1", f"key-{i}", [f"m{i}"], f"p{i}", name=f"档{i}")
        for i in range(4)
    ]
    jobs += [
        lambda: settings.write_agent(book, profile_id="base", model="m1", reasoning_effort="high"),
        lambda: settings.set_skill_disabled("outline", True),
        lambda: settings.save_last_package("book.navelstar", 7),
    ]
    with _ReaderThreads(_in_process_reader(path)) as inside:
        errors = _all_at_once(jobs)
    assert errors == []
    assert sharing.collisions == []
    assert inside.bad == []
    saved = settings.user_settings()
    assert sorted(item["id"] for item in saved["profiles"]) == ["base", "p0", "p1", "p2", "p3"]
    assert saved["agent"]["model"] == "m1"
    assert saved["skills"]["disabled"] == ["outline"]
    assert saved["lastPackage"] == "book.navelstar"


def test_on_windows_a_bare_atomic_write_also_waits_for_in_process_reads(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path,
) -> None:
    # 导入书时带过去的那一份不走读改写的入口，直接 `write_file_atomically`：它也得和本进程读书里那份设置的请求错开。
    book = tmp_path / "book.navelstar"
    book.mkdir()
    target = settings.package_settings_path(book)
    settings.write_file_atomically(target, b'{"version": 1}\n')
    sharing = _WindowsSharing(monkeypatch)

    def read_book() -> str | None:
        return None if settings.package_settings(book).get("version") == 1 else "书里那份读成了空的"

    with _ReaderThreads(read_book) as inside:
        for index in range(20):
            settings.write_file_atomically(target, json.dumps({"version": 1, "n": index}).encode())
    assert sharing.collisions == []
    assert inside.bad == []
    assert settings.package_settings(book)["n"] == 19


def test_a_read_another_process_refuses_briefly_is_retried(monkeypatch: pytest.MonkeyPatch) -> None:
    path = _seed()
    sharing = _WindowsSharing(monkeypatch)
    sharing.deny_open(path, 2)
    assert [item["id"] for item in settings.user_settings()["profiles"]] == ["base"]
    assert len(sharing.outside) == 2


def test_a_read_another_process_keeps_refusing_raises_and_never_counts_as_empty(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    # ~~读不出来就当空的~~：读改写拿着 {} 改一格写回去，作者的档案和 key 整份没了。抛出去，这一次失败、作者看得到。
    path = _seed()
    before = path.read_bytes()
    monkeypatch.setattr(settings, "_READ_RETRY_SECONDS", 0.001, raising=False)
    sharing = _WindowsSharing(monkeypatch)
    sharing.deny_open(path, -1)
    with pytest.raises(PermissionError):
        settings.user_settings()
    with pytest.raises(PermissionError):
        settings.set_skill_disabled("outline", True)
    with pytest.raises(PermissionError):
        settings.write_provider("http://other/v1", "other-key", [], "other")
    sharing.deny_open(path, 0)
    assert path.read_bytes() == before
    assert _leftovers(path.parent) == []


def test_moving_a_damaged_settings_file_aside_is_retried_while_another_process_holds_it(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    path = settings.user_settings_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text("{作者手改坏了", encoding="utf-8")
    sharing = _WindowsSharing(monkeypatch)
    sharing.deny_replace(path, 2)
    settings.write_provider("http://base/v1", "base-key", [], "base")
    assert len(sharing.outside) == 2
    backups = sorted(path.parent.glob("settings_*.json.backup"))
    assert [item.read_text(encoding="utf-8") for item in backups] == ["{作者手改坏了"]
    assert settings.user_settings()["profiles"][0]["apiKey"] == "base-key"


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


def test_each_save_writes_its_own_temp_file_named_after_the_process(monkeypatch: pytest.MonkeyPatch) -> None:
    # 本进程里写同一个文件已经被锁排成先后；临时文件名带 pid + 随机，防的是锁管不到的：另一个进程同时写同一份、上一次崩在
    # 换名之前留下的临时文件——用一个固定的名字，O_EXCL 会让以后每一次保存都撞上那个残留、再也存不进去。
    _seed()
    opened: list[str] = []

    def recording_open(file: Any, flags: int, mode: int = 0o777, **kwargs: Any) -> int:
        opened.append(Path(file).name)
        return os.open(file, flags, mode, **kwargs)

    _patch_os(monkeypatch, open=recording_open)
    settings.set_skill_disabled("outline", True)
    settings.set_skill_disabled("outline", False)
    assert len(opened) == 2
    assert len(set(opened)) == 2
    assert all(name.startswith(f".settings.json.{os.getpid()}.") for name in opened)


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
    # 备份文件夹（EXP-BATCH46 第 1 条，`auto_backup`）。
    "save_backup_root": lambda book: settings.save_backup_root(str(book.parent / "backup")),
    "save_last_package": lambda book: settings.save_last_package("book.navelstar", 3),
    "clear_last_package": lambda book: settings.clear_last_package(),
    "save_available_models": lambda book: settings.save_available_models(["m9"], "http://base/v1", "base"),
    # ~~write_collaboration_settings~~：作者 11-10 取消「跨章 + 超时另开」（EXP-BATCH13 单 32），这一个写入口拿掉了。
    "set_skill_disabled": lambda book: settings.set_skill_disabled("outline", True),
    "write_provider": lambda book: settings.write_provider("http://base/v1", None, ["m1"], "base"),
    "rename_provider": lambda book: settings.rename_provider("base", "改名"),
    "set_profile_enabled": lambda book: settings.set_profile_enabled("spare", False),
    "delete_provider": lambda book: settings.delete_provider("spare"),
    "write_agent": lambda book: settings.write_agent(book, profile_id="base", model="m1", reasoning_effort="high"),
    # ~~write_embedding~~：第 2f 步删了（作者 10-26 定删掉嵌入模型）。
    # 索引模型（作者 10-26，单子 order-be-step1a-organizer）。
    "write_organizer": lambda book: settings.write_organizer("base", "m1", "low"),
    # 正文模型（作者 10-26，单子 order-be-writer-model）。
    "write_writer": lambda book: settings.write_writer("base", "m1", "high"),
    "adopt_imported_settings": lambda book: settings.adopt_imported_settings({"version": 3, "profiles": []}, 4, {"book.navelstar"}),
    # 每个模型能接多长（单 33 第一步 ②）：作者填的、撞过「太长」记下的。
    "set_context_window": lambda book: settings.set_context_window("base", "m1", 64_000),
    "learn_context_window": lambda book: settings.learn_context_window("base", "m1", 30_000),
    # 导入作品包、作者点了「把包里的模型设置加进来」（单 34）。
    "add_imported_model_settings": lambda book: settings.add_imported_model_settings({"profiles": [{"id": "base", "name": "包里的"}]}),
    # 智能体人设（作者 11-12，单子 order-be-persona）：新建 / 编辑 / 删 / 开关 / 选用都走这一个。
    "update_personas": lambda book: settings.update_personas(lambda raw: {"enabled": True, "activeId": None, "items": []}),
    # 外面的 AI 工具经 MCP 连进来用的钥匙（作者 11-26 定要钥匙，设计 docs/ai-decide/design-mcp.md 第一节）：第一次读时现生成、存进去；换钥匙；弹框确认开关（11-29）。
    "mcp_key": lambda book: settings.mcp_key(),
    "rotate_mcp_key": lambda book: settings.rotate_mcp_key(),
    "set_mcp_confirm_elicit": lambda book: settings.set_mcp_confirm_elicit(True),
    # 页面钥匙（作者 11-26 定「挡」、CONTROL 定存设置文件，`backend/page_key.py`）：第一次要时现生成、存进去。
    "page_key": lambda book: settings.page_key(),
    # 用量那一页的单价（EXPORTUSE 第 2 节）：按模型名，所有书一份。
    "set_usage_price": lambda book: settings.set_usage_price("m1", {"input": 3, "output": 15, "currency": "USD"}),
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
