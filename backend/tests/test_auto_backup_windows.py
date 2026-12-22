"""Windows 上备得出来（BACKUP2 第 3 条；CONTROL 的模拟 `probe-be-data/test_probe_win.py` 收进来）。

按 Windows 的规矩模拟两样，别的一样不改：
- `FlushFileBuffers` 要可写的句柄：只读打开的文件 `os.fsync` 报 EBADF（~~`open(partial, "rb")` 再 fsync~~，Windows 上每一份都备不出）；
- 杀毒、网盘正占着那个文件：头两次 `os.replace` 报 PermissionError（~~裸 `os.replace`~~，撞上一下就这一份没了）。
自动（后台看一眼）和手动（「立即备份」）两条路都要备得出来。
"""
from __future__ import annotations

import errno
import os
import sys
from collections import Counter
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend import auto_backup, updater
from backend.app import create_app
from backend.storage import seed_package


@pytest.fixture
def windows_rules(monkeypatch: pytest.MonkeyPatch) -> Counter[str]:
    real_fsync = os.fsync
    real_replace = os.replace
    refused: Counter[str] = Counter()

    def fsync(fd: int) -> None:
        import fcntl

        if fcntl.fcntl(fd, fcntl.F_GETFL) & os.O_ACCMODE == os.O_RDONLY:
            raise OSError(errno.EBADF, "Bad file descriptor")
        real_fsync(fd)

    def replace(source: str | os.PathLike[str], target: str | os.PathLike[str]) -> None:
        name = Path(target).name
        if refused[name] < 2:
            refused[name] += 1
            raise PermissionError(errno.EACCES, "The process cannot access the file because it is being used by another process")
        real_replace(source, target)

    if sys.platform != "win32":  # 真 Windows 上不用模拟：那边的 fsync 本来就是这个规矩
        monkeypatch.setattr(os, "fsync", fsync)
    monkeypatch.setattr(os, "replace", replace)
    return refused


@pytest.fixture(autouse=True)
def settle() -> object:
    auto_backup.forget()
    yield
    assert auto_backup.wait_idle()
    auto_backup.forget()


def test_both_the_automatic_and_the_manual_backup_come_out_under_windows_rules(tmp_path: Path, windows_rules: Counter[str]) -> None:
    """判据：照 Windows 的规矩，后台那一份和「立即备份」都备得出来、书架上写「上次备份」；换名被占的那两下等一等再试。
    变异点：只读句柄 fsync；换名不重试。"""
    works = Path(os.environ["NAVELSTAR_WORKS_HOME"])
    works.mkdir(parents=True, exist_ok=True)
    book = works / "巡夜录.navelstar"
    seed_package(book)
    app = create_app(book)
    client = TestClient(app)
    folder = tmp_path / "bk"
    folder.mkdir()
    assert client.put("/settings/backup-root", json={"backupRoot": str(folder)}).status_code == 200
    assert client.put("/chapters/c4/text", json={"text": "Windows 上写的。"}).status_code == 200

    app.state.backups.tick(app.state.default_package)
    assert auto_backup.wait_idle()
    [made] = list((folder / "巡夜录").glob("*.zip"))
    assert windows_rules[made.name] == 2
    assert client.get("/packages").json()["details"][0]["backup"]["state"] == "done"

    windows_rules.clear()
    ran = client.post("/backups/run").json()["results"]
    assert [(one["ok"], one["reason"]) for one in ran] == [(True, None)]
    assert windows_rules[made.name] == 2
    assert not list((folder / "巡夜录").glob("*.tmp"))


def test_the_launcher_and_updater_writes_retry_a_busy_file_too(tmp_path: Path, windows_rules: Counter[str]) -> None:
    """判据：同类写法（启动器记端口、升级器写小文件）换名被占一下也等一等再试（BACKUP2 第 3 条「同类写法全仓库再找一遍」）。"""
    target = tmp_path / "current"
    updater._write_atomic(target, b"1.2.3\n")
    assert target.read_bytes() == b"1.2.3\n" and windows_rules["current"] == 2
