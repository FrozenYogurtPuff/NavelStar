"""本地更新包自动升级（`backend/updater.py`；作者 10-27：「用户可以自行放入更新的包（需要你检查是否有效），有效则在启动脚本程序时进行检测与自动升级。
注意请保留备份文件，一旦升级失败则回退到旧版本。」；单子 order-fe-auto-update 判据那一节）。

小假包（`updatekit.py`，测试钥匙签）、隔离的运行文件夹（tmp_path），不起真浏览器。试跑是真起一个子进程：新版本的「Python」换成跑测试的这一个，
「程序」是假包里那个小 `backend.launcher`。
"""
from __future__ import annotations

import dataclasses
import http.server
import json
import os
import shutil
import stat
import subprocess
import sys
import tempfile
import threading
import time
import zipfile
from collections import namedtuple
from collections.abc import Callable, Iterator
from pathlib import Path

import pytest

from backend import release_manifest as manifests
from backend import updater

from .updatekit import OTHER_SECRET, TEST_SECRET, Spec, install, keys_text, package, tree

OLD = Spec("20261020-aaaaaaa", "2026-10-20T10:00:00+08:00")
NEW = Spec("20261101-bbbbbbb", "2026-11-01T10:00:00+08:00", launcher_script=b"#!/bin/bash\necho new launcher\n")
BOOK = {"巡夜录.navelstar/work.sqlite3": b"book bytes", "settings.json": b'{"apiKey": "fake"}', "skills/a.md": b"x"}

posix_only = pytest.mark.skipif(sys.platform == "win32", reason="符号链接、可执行位要 POSIX")


@pytest.fixture(autouse=True)
def runs_with_this_python(monkeypatch: pytest.MonkeyPatch) -> None:
    """新版本的「Python」换成跑测试的这一个（假包里没有真的 Python）；子进程从 PYTHONPATH 找到假包里的 backend。"""
    monkeypatch.setattr(updater, "version_python", lambda _version_dir: Path(sys.executable))
    monkeypatch.setattr(updater, "TRIAL_TIMEOUT", 60.0)


@pytest.fixture
def home(tmp_path: Path) -> Path:
    root = tmp_path / "NavelStar 运行"
    install(root, OLD)
    for name, data in BOOK.items():
        target = root / "data" / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
    (root / "data" / "logs").mkdir()
    (root / "data" / "logs" / "navelstar.log").write_text("old log\n", encoding="utf-8")
    (root / "data" / "tmp").mkdir()
    (root / "data" / "tmp" / "scratch").write_text("tmp", encoding="utf-8")
    return root


def running(home: Path, spec: Spec = OLD) -> Path:
    return home / manifests.VERSIONS / spec.version


def drop(home: Path, spec: Spec = NEW, name: str | None = None, **options: object) -> Path:
    return package(home / manifests.UPDATE / (name or f"NavelStar-{spec.target}-{spec.version}.zip"), spec, **options)  # type: ignore[arg-type]


def current(home: Path) -> str:
    return (home / manifests.VERSIONS / manifests.CURRENT).read_text(encoding="utf-8").strip()


def unused_reason(home: Path, zip_name: str) -> str:
    folder = home / manifests.UPDATE / updater.UNUSED
    assert (folder / zip_name).is_file(), sorted(path.name for path in folder.iterdir()) if folder.is_dir() else "没有 没用上/"
    return (folder / zip_name).with_suffix(".txt").read_text(encoding="utf-8-sig")


def result(home: Path) -> dict[str, object] | None:
    return updater.read_result(home / "data")


def book_files(home: Path) -> dict[str, bytes]:
    return {name: data for name, data in tree(home / "data").items() if name in BOOK}


# --------------------------------------------------------------------------- 没有包、开发时


def test_nothing_in_update_starts_as_usual(home: Path) -> None:
    assert updater.before_start(home, running=running(home)) is None
    assert current(home) == OLD.version
    assert result(home) is None


def test_outside_the_new_layout_nothing_happens(tmp_path: Path) -> None:
    # 开发时（仓库里直接跑）、老布局：这份代码不在 <home>/versions/<版本>/ 里。
    assert updater.Layout.of(tmp_path) is None
    assert updater.before_start(tmp_path) is None


# --------------------------------------------------------------------------- 核包：每一种都不用，写着为什么


def _rename(old: str, new: str):  # type: ignore[no-untyped-def]
    def mutate(entries: dict[str, tuple[bytes, int]]) -> None:
        entries[new] = entries.pop(old)
    return mutate


PREFIX = f"NavelStar/versions/{NEW.version}/"
Case = namedtuple("Case", "spec options reason")
REJECTED = {
    "坏 zip": None,
    "顶层不对": Case(NEW, {"mutate": lambda entries: [entries.__setitem__("Other/x", (b"x", 0o100644))]}, "不在 NavelStar/ 下"),
    "缺清单": Case(NEW, {"mutate": lambda entries: entries.pop(PREFIX + "MANIFEST.json")}, "没有对应的版本文件夹和清单"),
    "平台不对": Case(Spec(NEW.version, NEW.commit_time, target="windows-x64"), {}, "这是给 Windows 的包"),
    "一样新": Case(Spec(NEW.version, OLD.commit_time), {}, "一样新"),
    "更旧": Case(Spec(NEW.version, "2026-10-01T10:00:00+08:00"), {}, "比现在用的版本旧"),
    "多一个文件": Case(NEW, {"mutate": lambda entries: entries.__setitem__(PREFIX + "app/extra.py", (b"x", 0o100644))}, "多了清单上没有的文件"),
    "少一个文件": Case(NEW, {"mutate": lambda entries: entries.pop(PREFIX + "app/web/index.html")}, "少了清单上有的文件"),
    "改过一个文件": Case(
        NEW,
        {"mutate": lambda entries: entries.__setitem__(
            PREFIX + "app/web/index.html", (b"<!doctype html><HTML></HTML>", 0o100644))},
        "内容被改过或者坏了",
    ),
    "签名不对": Case(NEW, {"secret": OTHER_SECRET}, "签名对不上"),
    "路径带 ..": Case(NEW, {"mutate": lambda entries: entries.__setitem__("NavelStar/../evil.py", (b"x", 0o100644))}, "往外跳的路径"),
    # 签名对得上也不行：清单里的符号链接往版本文件夹外面指，或者有文件放在链接下面（解压时顺着链接写到别处）。
    "链接往外指": Case(Spec(NEW.version, NEW.commit_time, links={"runtime/escape": "../../../../../outside"}), {},
                    "指到版本文件夹外面的符号链接"),
    "链接下面放文件": Case(
        Spec(NEW.version, NEW.commit_time, links={"runtime/through": "python"}, files={"runtime/through/planted.py": b"x"}), {},
        "放在符号链接下面的文件",
    ),
    "带 data/": Case(NEW, {"mutate": lambda entries: entries.__setitem__("NavelStar/data/settings.json", (b"{}", 0o100644))}, "带了 data 文件夹"),
}


@pytest.mark.parametrize("label", sorted(REJECTED))
def test_a_bad_package_is_not_used_and_says_why(home: Path, label: str) -> None:
    case = REJECTED[label]
    if case is None:
        bad = home / manifests.UPDATE / "NavelStar-macos-arm64-broken.zip"
        bad.write_bytes(b"PK\x03\x04 not really a zip")
        reason_word, zip_name = "不是一个完整的压缩包", bad.name
    else:
        zip_name = drop(home, case.spec, **case.options).name
        reason_word = case.reason
    before = tree(home / "data")
    assert updater.before_start(home, running=running(home)) is None
    assert reason_word in unused_reason(home, zip_name)
    assert not (home / manifests.UPDATE / zip_name).exists()
    assert current(home) == OLD.version
    assert sorted(path.name for path in (home / manifests.VERSIONS).iterdir()) == [OLD.version, manifests.CURRENT]
    assert not (home / "backups").exists()
    assert tree(home / "data") == before | {"update-result.json": (home / "data" / "update-result.json").read_bytes(),
                                              "logs/update.log": (home / "data" / "logs" / "update.log").read_bytes()}
    recorded = result(home)
    assert recorded is not None and recorded["kind"] == "unused" and reason_word in str(recorded["reason"])


def test_a_test_signed_package_is_refused_by_a_version_that_trusts_the_official_key(tmp_path: Path) -> None:
    official_only = Spec(OLD.version, OLD.commit_time, keys="# 正式公钥\n" + "09f3f02670186ed6c3b5f1c1fc373a79acd07af2ca9f2fc8c90ab838fe39f76e\n")
    root = tmp_path / "NavelStar"
    install(root, official_only)
    drop(root, NEW)  # 测试钥匙签的
    assert updater.before_start(root, running=running(root)) is None
    assert "签名对不上" in unused_reason(root, f"NavelStar-macos-arm64-{NEW.version}.zip")


def test_not_enough_disk_space_is_said_in_megabytes(home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    drop(home)
    monkeypatch.setattr(updater.shutil, "disk_usage", lambda _path: shutil._ntuple_diskusage(100, 99, 1))  # type: ignore[attr-defined]
    assert updater.before_start(home, running=running(home)) is None
    assert "磁盘空间不够" in unused_reason(home, f"NavelStar-macos-arm64-{NEW.version}.zip")
    assert sorted(path.name for path in (home / manifests.VERSIONS).iterdir()) == [OLD.version, manifests.CURRENT]


def test_of_several_good_packages_only_the_newest_is_used(home: Path) -> None:
    middle = Spec("20261025-ccccccc", "2026-10-25T10:00:00+08:00")
    drop(home, middle)
    drop(home, NEW)
    assert updater.before_start(home, running=running(home)) == updater.RESTART
    assert current(home) == NEW.version
    assert "有更新的包" in unused_reason(home, f"NavelStar-macos-arm64-{middle.version}.zip")


# --------------------------------------------------------------------------- 合格的：解压、核过、试跑、备份、换过去、第一次真启动以后清掉


def test_a_good_package_is_unpacked_tried_backed_up_and_switched_to(home: Path) -> None:
    zip_path = drop(home)
    before = tree(home / "data")
    assert updater.before_start(home, running=running(home)) == updater.RESTART

    new_folder = home / manifests.VERSIONS / NEW.version
    # 试跑时新版本 import 自己的 backend，Python 会在版本文件夹里写 __pycache__（真包也一样，之后不再按清单核这个文件夹）：比的是解压出来的那些。
    unpacked = {name: data for name, data in tree(new_folder).items() if "__pycache__/" not in name}
    assert unpacked == {**{name: data for name, data in NEW.files.items()},
                        "MANIFEST.json": manifests.dumps(NEW.manifest()),
                        "MANIFEST.sig": (new_folder / "MANIFEST.sig").read_bytes()}
    assert current(home) == NEW.version
    assert (running(home) / "VERSION").is_file(), "旧版本文件夹原样留着"
    trying = updater.read_trying(updater.Layout.of(home, running(home)))  # type: ignore[arg-type]
    assert trying is not None and (trying.from_version, trying.to_version, trying.package) == (OLD.version, NEW.version, zip_path.name)
    backup = home / trying.backup
    assert tree(backup) == {name: data for name, data in before.items() if not name.startswith(("logs/", "tmp/"))}
    assert not (backup / "tmp").exists() and not (backup / "logs").exists()
    assert tree(home / "data").items() >= {name: data for name, data in before.items()}.items(), "作者的 data 一个字没动"
    assert (home / "NavelStar.command").read_bytes() == NEW.launcher_script, "新包的启动脚本不一样：换过去"
    assert (home / manifests.VERSIONS / updater.TRYING_OUTSIDE / "NavelStar.command").read_bytes() == OLD.launcher_script
    assert zip_path.exists(), "包要等新版本真起来了才删"
    assert not list((home / manifests.VERSIONS).glob(".incoming-*")) and not (home / manifests.UPDATE / ".trial-home").exists()

    # 新版本第一次真启动、服务答话了：
    new_running = running(home, NEW)
    assert updater.trial_pending(home, new_running)
    assert updater.before_start(home, running=new_running) is None, "第一次真启动不再看 update/"
    assert not (home / manifests.UPDATE / updater.UNUSED).exists(), "第一次真启动认得「正在试」：不把还没删的包当成「一样新」挪走"
    updater.confirm(home, running=new_running)
    assert not (home / manifests.VERSIONS / updater.TRYING).exists()
    assert not (home / manifests.VERSIONS / updater.TRYING_OUTSIDE).exists()
    assert not zip_path.exists()
    assert result(home) == {"kind": "upgraded", "from": OLD.version, "to": NEW.version, "reason": None,
                            "at": result(home)["at"], "seen": False}  # type: ignore[index]
    assert "升级成功" in (home / "data" / "logs" / "update.log").read_text(encoding="utf-8")
    assert book_files(home) == BOOK


@posix_only
def test_while_the_trial_runs_the_new_version_is_not_in_versions_yet(home: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # 试跑、备份时被关掉、断电：versions/ 里不能已经有一个没试过的版本（current 坏了时小启动脚本会挑最新的那个）。
    seen: list[tuple[bool, str]] = []
    real = updater.trial_run

    def watched(layout: updater.Layout, version_dir: Path, *args: object, **kwargs: object) -> str | None:
        seen.append(((home / manifests.VERSIONS / NEW.version).exists(), version_dir.name))
        return real(layout, version_dir, *args, **kwargs)  # type: ignore[arg-type]

    monkeypatch.setattr(updater, "trial_run", watched)
    drop(home)
    assert updater.before_start(home, running=running(home)) == updater.RESTART
    assert seen == [(False, f".incoming-{NEW.version}")]
    assert (home / manifests.VERSIONS / NEW.version).is_dir() and not list((home / manifests.VERSIONS).glob(".incoming-*"))


def test_executable_bits_and_symlinks_come_back_after_unpacking(home: Path) -> None:
    drop(home)
    assert updater.before_start(home, running=running(home)) == updater.RESTART
    python = home / manifests.VERSIONS / NEW.version / "runtime/python/bin"
    assert (python / "python3").is_symlink() and os.readlink(python / "python3") == "python3.11"
    assert stat.S_IMODE((python / "python3.11").stat().st_mode) == 0o755
    assert stat.S_IMODE((home / "NavelStar.command").stat().st_mode) == 0o755


@posix_only
def test_unpacking_never_writes_through_a_symlink_even_if_the_check_before_missed_it(home: Path, tmp_path: Path) -> None:
    # 核包那一道（「放在符号链接下面的文件」）漏了也不许写到外面：清单里链接排在前面、指到外面，后面那个文件顺着它走。
    outside = tmp_path / "outside"
    outside.mkdir()
    spec = Spec(NEW.version, NEW.commit_time, links={"runtime/through": str(outside)}, files={"runtime/through/planted.py": b"x"})
    zip_path = drop(home, spec)
    listed = spec.manifest()
    listed = dataclasses.replace(listed, files=tuple(sorted(listed.files, key=lambda entry: (entry.link is None, entry.path))))
    inspection = manifests.Inspection(listed, manifests.dumps(listed), b"", f"NavelStar/versions/{spec.version}/", 0)
    with pytest.raises(manifests.PackageRejected, match="版本文件夹外面"):
        updater._extract(zip_path, inspection, home / manifests.VERSIONS / f".incoming-{spec.version}")
    assert list(outside.iterdir()) == []


# --------------------------------------------------------------------------- 回退


def test_a_new_version_that_fails_its_trial_run_is_not_switched_to(home: Path) -> None:
    broken = Spec(NEW.version, NEW.commit_time, fail=True)
    zip_path = drop(home, broken)
    before = tree(home / "data")
    assert updater.before_start(home, running=running(home)) is None
    assert current(home) == OLD.version
    assert not (home / manifests.VERSIONS / NEW.version).exists(), "解出来的那个文件夹删掉"
    assert not (home / "backups").exists(), "试跑没过就不备份、不换"
    reason = unused_reason(home, zip_path.name)
    assert "试跑没起来" in reason and "退出码 3" in reason and "told to fail" in reason
    assert {name: data for name, data in tree(home / "data").items() if name in before} == before
    assert (home / "NavelStar.command").read_bytes() == OLD.launcher_script


def _switch(home: Path) -> Path:
    zip_path = drop(home)
    assert updater.before_start(home, running=running(home)) == updater.RESTART
    return zip_path


def test_a_new_version_that_fails_its_first_real_start_is_rolled_back_by_the_old_one(home: Path) -> None:
    zip_path = _switch(home)
    # 新版本起来以后先动了书（迁移之类），然后没起来：
    (home / "data" / "巡夜录.navelstar" / "work.sqlite3").write_bytes(b"migrated by the broken version")
    (home / "data" / "new-file").write_text("new", encoding="utf-8")
    updater.note_trial_failure(home, "RuntimeError: boom", running(home, NEW))

    # 小启动脚本用旧版本带 --rollback 起一次：
    assert updater.rollback(home, running=running(home)) == updater.RESTART
    assert current(home) == OLD.version
    assert book_files(home) == BOOK, "书和设置换回升级前那一份"
    assert not (home / "data" / "new-file").exists()
    kept = sorted((home / "backups").glob(f"failed-data-{NEW.version}-*"))
    assert len(kept) == 1 and (kept[0] / "巡夜录.navelstar" / "work.sqlite3").read_bytes() == b"migrated by the broken version"
    assert "old log" in (home / "data" / "logs" / "navelstar.log").read_text(encoding="utf-8"), "日志接着记"
    assert not (home / manifests.VERSIONS / NEW.version).exists()
    assert (home / "NavelStar.command").read_bytes() == OLD.launcher_script, "启动脚本换回旧的"
    assert not (home / manifests.VERSIONS / updater.TRYING).exists()
    assert "boom" in unused_reason(home, zip_path.name)
    recorded = result(home)
    assert recorded is not None and recorded["kind"] == "rolled_back"
    assert (recorded["from"], recorded["to"]) == (OLD.version, NEW.version) and "boom" in str(recorded["reason"])
    # 旧版本接着照常启动：不再拿那个包升级。
    assert updater.before_start(home, running=running(home)) is None
    assert current(home) == OLD.version


def test_a_try_cut_short_rolls_back_on_the_next_start(home: Path) -> None:
    # 新版本第一次真启动到一半断电：「正在试」、trying.started 都留着，没有 trying.failed。小启动脚本看到 trying.started 就直接用旧版本回退。
    zip_path = _switch(home)
    (home / manifests.VERSIONS / updater.TRYING_STARTED).write_text("", encoding="utf-8")
    assert updater.rollback(home, running=running(home)) == updater.RESTART
    assert current(home) == OLD.version
    assert book_files(home) == BOOK
    assert "被关掉、断电" in unused_reason(home, zip_path.name)
    assert not (home / manifests.VERSIONS / updater.TRYING_STARTED).exists()


def test_a_switch_cut_short_before_current_changed_is_started_over(home: Path) -> None:
    # 「正在试」写下了、current 还没改就断了：下次还是旧版本起来，这一次升级当没发生过、从头再来。
    drop(home)
    layout = updater.Layout.of(home, running(home))
    assert layout is not None
    (home / manifests.VERSIONS / updater.TRYING).write_text(f"{OLD.version}\nto={NEW.version}\n", encoding="utf-8")
    (home / manifests.VERSIONS / NEW.version).mkdir()
    assert updater.before_start(home, running=running(home)) == updater.RESTART
    assert current(home) == NEW.version


def test_leftovers_of_an_interrupted_unpack_or_trial_run_are_cleaned_up(home: Path) -> None:
    (home / manifests.VERSIONS / f".incoming-{NEW.version}" / "app").mkdir(parents=True)
    (home / manifests.UPDATE / ".trial-home" / "data").mkdir(parents=True)
    assert updater.before_start(home, running=running(home)) is None
    assert not (home / manifests.VERSIONS / f".incoming-{NEW.version}").exists()
    assert not (home / manifests.UPDATE / ".trial-home").exists()


# --------------------------------------------------------------------------- 留多少


def test_after_three_upgrades_one_older_version_and_two_backups_are_kept(home: Path) -> None:
    versions = [OLD]
    for index, day in enumerate(("2026-11-01", "2026-11-02", "2026-11-03"), start=1):
        spec = Spec(f"{day.replace('-', '')}-{index}{index}{index}{index}{index}{index}{index}", f"{day}T10:00:00+08:00")
        drop(home, spec)
        assert updater.before_start(home, running=running(home, versions[-1])) == updater.RESTART
        updater.confirm(home, running=running(home, spec))
        versions.append(spec)
        # 备份按修改时间排：同一秒里连着三次，给它们拉开。
        for offset, backup in enumerate(sorted((home / "backups").glob("data-*"))):
            os.utime(backup, (1_700_000_000 + offset, 1_700_000_000 + offset))
    names = sorted(path.name for path in (home / manifests.VERSIONS).iterdir() if not path.name.startswith("."))
    assert names == sorted([versions[-1].version, versions[-2].version, manifests.CURRENT])
    assert len(list((home / "backups").glob("data-*"))) == 2
    assert book_files(home) == BOOK


# --------------------------------------------------------------------------- 页面那一份


def test_the_result_is_read_and_marked_seen_once(home: Path) -> None:
    data = home / "data"
    assert updater.read_result(data) is None
    assert updater.mark_seen(data) is False
    assert not (data / "update-result.json").exists(), "没有结果就一个字都不写"
    updater.write_result(home, "upgraded", from_version="a", to_version="b", reason=None)
    assert updater.read_result(data)["seen"] is False  # type: ignore[index]
    assert updater.mark_seen(data) is True
    assert updater.read_result(data)["seen"] is True  # type: ignore[index]
    (data / "update-result.json").write_text(json.dumps({"kind": "who knows"}), encoding="utf-8")
    assert updater.read_result(data) is None


def test_inspect_zip_reads_every_file_without_writing_any(home: Path, tmp_path: Path) -> None:
    zip_path = drop(home)
    before = sorted(path.as_posix() for path in tmp_path.rglob("*"))
    inspection = manifests.inspect_zip(zip_path, keys=manifests.read_keys(keys_text(TEST_SECRET)), target="macos-arm64")
    assert inspection.manifest.version == NEW.version
    # 要多大地方：版本文件夹里的每个文件，加上外面那两个（启动脚本、使用说明也要写一份）。
    assert inspection.unpacked == sum(entry.size for entry in (*NEW.manifest().files, *NEW.manifest().outside))
    assert sorted(path.as_posix() for path in tmp_path.rglob("*")) == before
    with zipfile.ZipFile(zip_path) as archive:
        assert archive.testzip() is None


def test_the_page_reads_the_last_result_and_marks_it_seen(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from fastapi.testclient import TestClient

    from backend.app import create_app

    monkeypatch.setenv("NAVELSTAR_HOME", str(tmp_path))
    client = TestClient(create_app())
    assert client.get("/update/status").json() == {"result": None}
    assert client.post("/update/seen").json() == {"seen": False}
    assert not (tmp_path / "data" / "update-result.json").exists(), "开发时（没有结果）一个字都不写"
    updater.write_result(tmp_path, "rolled_back", from_version="20261020-aaaaaaa", to_version="20261101-bbbbbbb", reason="起不来")
    body = client.get("/update/status").json()
    assert body["result"] == {
        "kind": "rolled_back", "fromVersion": "20261020-aaaaaaa", "toVersion": "20261101-bbbbbbb", "reason": "起不来",
        "at": body["result"]["at"], "seen": False,
    }
    assert client.post("/update/seen").json() == {"seen": True}
    assert client.get("/update/status").json()["result"]["seen"] is True


# --------------------------------------------------------------------------- 同一时间只许一个窗口升级、试、退回（versions/.busy）


@pytest.fixture
def other_live_pid() -> Iterator[int]:
    """另一个还活着的进程（站在「另一个窗口里正在升级的那个启动器」的位置上）。"""
    process = subprocess.Popen([sys.executable, "-c", "import time; time.sleep(60)"])
    try:
        yield process.pid
    finally:
        process.kill()
        process.wait(10)


def _lock(home: Path) -> Path:
    return home / manifests.VERSIONS / updater.BUSY


def test_the_lock_is_refused_while_another_live_process_holds_it(home: Path, other_live_pid: int) -> None:
    _lock(home).write_text(f"{other_live_pid}\n", encoding="ascii")
    assert updater.claim(home, running(home)) is False
    updater.release(home, running(home))
    assert _lock(home).read_text(encoding="ascii").strip() == str(other_live_pid), "别人的锁不动"


def test_a_stale_lock_is_taken_over(home: Path, other_live_pid: int) -> None:
    dead = subprocess.Popen([sys.executable, "-c", "pass"])
    dead.wait(10)
    _lock(home).write_text(f"{dead.pid}\n", encoding="ascii")
    assert updater.claim(home, running(home)) is True, "拿锁的进程不在了"
    assert _lock(home).read_text(encoding="ascii").strip() == str(os.getpid())
    assert updater.claim(home, running(home)) is True, "自己拿着的再拿一次"
    updater.release(home, running(home))
    assert not _lock(home).exists()

    _lock(home).write_text(f"{other_live_pid}\n", encoding="ascii")
    long_ago = time.time() - updater.BUSY_STALE - 60
    os.utime(_lock(home), (long_ago, long_ago))
    assert updater.claim(home, running(home)) is True, "一个钟头以前的锁：pid 可能被系统重新用掉了"


def test_outside_the_new_layout_the_lock_is_not_even_written(tmp_path: Path) -> None:
    assert updater.claim(tmp_path) is True
    updater.release(tmp_path)
    assert list(tmp_path.iterdir()) == []


def test_renaming_a_folder_is_tried_again_while_windows_says_it_is_in_use(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    source, target = tmp_path / "a", tmp_path / "b"
    source.mkdir()
    real_replace = os.replace
    refusals = [PermissionError(13, "in use")] * 3

    def busy_replace(src: object, dst: object) -> None:
        if refusals:
            raise refusals.pop()
        real_replace(src, dst)  # type: ignore[arg-type]

    monkeypatch.setattr(updater.os, "replace", busy_replace)
    monkeypatch.setattr(updater.time, "sleep", lambda _seconds: None)
    updater._replace_dir(source, target)
    assert target.is_dir() and not source.exists() and refusals == []

    refusals.extend([PermissionError(13, "in use")] * updater.RENAME_ATTEMPTS)
    target.rename(source)
    with pytest.raises(PermissionError):
        updater._replace_dir(source, target)


# --------------------------------------------------------------------------- 启动器那一侧（真的 launcher.run，这份代码当成装在 versions/<版本>/ 里）


@pytest.fixture
def as_installed(monkeypatch: pytest.MonkeyPatch) -> Callable[[Path], None]:
    """``launcher.run`` 跑的这份代码当成装在 ``path`` 那个版本文件夹里；它改的进程环境测完还回去，浏览器换成记账，「等回车」不许发生。"""
    from backend import launcher

    for name in ("NAVELSTAR_HOME", "NAVELSTAR_CONFIG_HOME", "NAVELSTAR_WORKS_HOME", "NAVELSTAR_WEB_DIR", "TMP", "TEMP", "TMPDIR"):
        if name in os.environ:
            monkeypatch.setenv(name, os.environ[name])
        else:
            monkeypatch.delenv(name, raising=False)
    monkeypatch.setattr(tempfile, "tempdir", tempfile.tempdir)
    monkeypatch.setattr(launcher, "open_browser", lambda _url: None)
    monkeypatch.setattr(launcher, "pause", lambda: pytest.fail("这一条不该等回车"))
    return lambda path: monkeypatch.setattr(updater, "this_version", lambda: path)


def test_a_second_window_does_not_upgrade_while_another_one_is(
    home: Path, other_live_pid: int, as_installed: Callable[[Path], None], capsys: pytest.CaptureFixture[str],
) -> None:
    from backend import launcher

    zip_path = drop(home)
    _lock(home).write_text(f"{other_live_pid}\n", encoding="ascii")
    as_installed(running(home))
    assert launcher.run(home, open_page=False) == 0
    assert launcher.BUSY_MESSAGE in capsys.readouterr().out
    assert current(home) == OLD.version and zip_path.is_file() and not (home / "backups").exists()
    assert _lock(home).read_text(encoding="ascii").strip() == str(other_live_pid)


def test_rollback_does_not_open_the_launchers_own_log(
    home: Path, monkeypatch: pytest.MonkeyPatch, as_installed: Callable[[Path], None],
) -> None:
    # Windows 上 data 里有文件开着就不让把 data 改名挪走：退回那一次不开启动器的日志。
    from backend import launcher

    _switch(home)
    (home / manifests.VERSIONS / updater.TRYING_STARTED).write_text("", encoding="utf-8")
    monkeypatch.setattr(launcher, "start_logging", lambda _home: pytest.fail("退回时开了 data/logs 里的日志"))
    as_installed(running(home))
    assert launcher.run(home, open_page=False, rollback=True) == updater.RESTART
    assert current(home) == OLD.version and book_files(home) == BOOK
    assert not _lock(home).exists()


def test_rollback_does_nothing_while_another_window_holds_the_lock(
    home: Path, other_live_pid: int, as_installed: Callable[[Path], None],
) -> None:
    from backend import launcher

    _switch(home)
    (home / manifests.VERSIONS / updater.TRYING_STARTED).write_text("", encoding="utf-8")
    _lock(home).write_text(f"{other_live_pid}\n", encoding="ascii")
    as_installed(running(home))
    assert launcher.run(home, open_page=False, rollback=True) == 0
    assert current(home) == NEW.version and (home / manifests.VERSIONS / updater.TRYING).exists(), "新版本还在起：不退回"


def test_rollback_does_nothing_once_the_new_version_answers(home: Path, as_installed: Callable[[Path], None]) -> None:
    from backend import launcher

    _switch(home)
    server = http.server.HTTPServer(("127.0.0.1", 0), _Answers)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        url = f"http://127.0.0.1:{server.server_address[1]}/"
        (home / "data" / ".running.json").write_text(json.dumps(
            {"pid": os.getpid(), "port": server.server_address[1], "url": url, "home": str(home.resolve())}
        ), encoding="utf-8")
        as_installed(running(home))
        assert launcher.run(home, open_page=False, rollback=True) == 0
    finally:
        server.shutdown()
        server.server_close()
    assert current(home) == NEW.version


def test_no_upgrade_while_this_folder_already_has_a_running_instance(home: Path, as_installed: Callable[[Path], None]) -> None:
    # 已经开着一个（再双击一次）：只在浏览器里再开一次页面，update/ 里的包不碰。
    from backend import launcher

    zip_path = drop(home)
    server = http.server.HTTPServer(("127.0.0.1", 0), _Answers)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    try:
        url = f"http://127.0.0.1:{server.server_address[1]}/"
        (home / "data" / ".running.json").write_text(json.dumps(
            {"pid": os.getpid(), "port": server.server_address[1], "url": url, "home": str(home.resolve())}
        ), encoding="utf-8")
        as_installed(running(home))
        assert launcher.run(home, open_page=False) == 0
    finally:
        server.shutdown()
        server.server_close()
    assert zip_path.is_file() and current(home) == OLD.version
    assert not (home / "backups").exists() and not (home / manifests.UPDATE / updater.UNUSED).exists()


def test_a_first_real_start_that_fails_says_why_and_does_not_wait(
    home: Path, monkeypatch: pytest.MonkeyPatch, as_installed: Callable[[Path], None],
) -> None:
    # 不等回车：小启动脚本要马上用旧版本退回（等着的话作者看到的是一个卡住的窗口）。
    from backend import launcher

    _switch(home)

    def broken(**_options: object) -> object:
        raise RuntimeError("起不来")

    monkeypatch.setattr("backend.app.create_app", broken)
    as_installed(running(home, NEW))
    assert launcher.run(home, open_page=False) == 1
    assert (home / manifests.VERSIONS / updater.TRYING_FAILED).read_text(encoding="utf-8").strip() == "RuntimeError: 起不来"
    assert (home / manifests.VERSIONS / updater.TRYING).exists(), "「正在试」留给旧版本退回时用"
    assert not _lock(home).exists()


def _serve_once(home: Path, monkeypatch: pytest.MonkeyPatch, seen: Callable[[], None], hook: str) -> int:
    """真起一次服务（后台线程），``hook`` 那一步发生时先调 ``seen``；服务答话了就停。"""
    from backend import launcher

    real = getattr(updater if hook == "confirm" else launcher, hook)

    def watched(*args: object, **kwargs: object) -> object:
        seen()
        return real(*args, **kwargs)

    monkeypatch.setattr(updater if hook == "confirm" else launcher, hook, watched)
    outcome: dict[str, int] = {}
    thread = threading.Thread(target=lambda: outcome.setdefault("code", launcher.run(home, open_page=False)), daemon=True)
    thread.start()
    deadline = time.monotonic() + 30
    while launcher.read_running(home) is None and "code" not in outcome:
        assert time.monotonic() < deadline, "30 秒还没起来"
        time.sleep(0.05)
    launcher.stop_requested.set()
    thread.join(30)
    return outcome["code"]


def test_the_first_real_start_holds_the_lock_until_it_has_answered(
    home: Path, monkeypatch: pytest.MonkeyPatch, as_installed: Callable[[Path], None],
) -> None:
    _switch(home)
    holders: list[str | None] = []
    as_installed(running(home, NEW))
    code = _serve_once(
        home, monkeypatch, lambda: holders.append(_lock(home).read_text(encoding="ascii").strip() if _lock(home).exists() else None),
        "confirm",
    )
    assert code == 0
    assert holders == [str(os.getpid())], "答话、收尾之前一直拿着：这一段里别的窗口不许退回"
    assert not _lock(home).exists()
    recorded = result(home)
    assert recorded is not None and recorded["kind"] == "upgraded"


def test_a_plain_start_lets_go_of_the_lock_before_the_service_starts(
    home: Path, monkeypatch: pytest.MonkeyPatch, as_installed: Callable[[Path], None],
) -> None:
    held: list[bool] = []
    as_installed(running(home))
    assert _serve_once(home, monkeypatch, lambda: held.append(_lock(home).exists()), "start_service") == 0
    assert held == [False], "没有升级、不是第一次真启动：不拿着锁跑服务（不然再双击一次就说「正在升级」）"


class _Answers(http.server.BaseHTTPRequestHandler):
    def do_GET(self) -> None:
        self.send_response(200)
        self.end_headers()

    def log_message(self, *_args: object) -> None:
        pass
