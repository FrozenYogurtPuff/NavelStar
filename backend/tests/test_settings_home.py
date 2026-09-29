"""程序设置（含 AI 密钥）和作品默认都放在运行文件夹下的 data/，不落用户目录。

作者 09-29：「书依旧是存在运行路径的data文件夹下。……AI key 现在存储在哪里，不会在 user 目录吧，如果是的话，
你最好移动到在同文件夹下。」运行文件夹 = `NAVELSTAR_HOME`，没设就是仓库根（便携版的启动器会设它）。
`NAVELSTAR_CONFIG_HOME` 仍然最优先（测试和 e2e 在用）；`XDG_CONFIG_HOME` 和 `~/.config` 那两支去掉。
"""
from __future__ import annotations

import os
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.settings import app_root, user_settings_path, works_root
from backend.storage import seed_package

REPO_ROOT = Path(__file__).resolve().parents[2]
if os.name == "nt":
    REAL_HOME = Path(os.environ["USERPROFILE"])  # 收集时 conftest 还没把它指到临时目录
else:
    import pwd

    REAL_HOME = Path(pwd.getpwuid(os.getuid()).pw_dir)


def _outside_home(path: Path) -> bool:
    return all(not path.resolve().is_relative_to(home.resolve()) for home in (REAL_HOME, Path.home()))


def test_with_nothing_set_settings_and_works_live_in_the_repo_data_folder(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    for name in ("NAVELSTAR_CONFIG_HOME", "NAVELSTAR_WORKS_HOME", "NAVELSTAR_HOME", "XDG_CONFIG_HOME"):
        monkeypatch.delenv(name, raising=False)
    assert app_root() == REPO_ROOT
    assert user_settings_path() == REPO_ROOT / "data" / "settings.json"
    # 作品文件夹的默认要读一次设置（看有没有 worksRoot）；指到一份空的，别去读仓库里那份真的。
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "empty-config"))
    assert works_root() == REPO_ROOT / "data"
    assert _outside_home(REPO_ROOT / "data" / "settings.json") and _outside_home(works_root())


def test_navelstar_home_moves_both_to_its_own_data_folder(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    for name in ("NAVELSTAR_CONFIG_HOME", "NAVELSTAR_WORKS_HOME", "XDG_CONFIG_HOME"):
        monkeypatch.delenv(name, raising=False)
    home = tmp_path / "portable"
    monkeypatch.setenv("NAVELSTAR_HOME", str(home))
    assert app_root() == home
    assert user_settings_path() == home / "data" / "settings.json"
    assert works_root() == home / "data"


def test_config_home_still_wins_and_xdg_does_not_pull_settings_back_home(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    home = tmp_path / "portable"
    monkeypatch.setenv("NAVELSTAR_HOME", str(home))
    monkeypatch.setenv("XDG_CONFIG_HOME", str(tmp_path / "xdg"))
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    assert user_settings_path() == tmp_path / "config" / "settings.json"
    monkeypatch.delenv("NAVELSTAR_CONFIG_HOME")
    assert user_settings_path() == home / "data" / "settings.json"


def test_saving_a_model_setting_writes_the_run_folders_data_settings(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # 不设 NAVELSTAR_CONFIG_HOME，照产品默认写。运行文件夹由 conftest 指到临时目录——漏了那一句，
    # 这一条就会写进仓库的 data/settings.json，由 conftest 的设置守卫在收场时喊出来。
    monkeypatch.delenv("NAVELSTAR_CONFIG_HOME", raising=False)
    monkeypatch.delenv("XDG_CONFIG_HOME", raising=False)
    package = tmp_path / "book.navelstar"
    seed_package(package)
    response = TestClient(create_app(package)).put(
        "/settings/provider", json={"profileId": "default", "baseUrl": "http://fake/v1", "apiKey": "test-key", "enabledModels": []},
    )
    assert response.status_code == 200
    written = app_root() / "data" / "settings.json"
    assert written.is_file()
    assert "test-key" in written.read_text(encoding="utf-8")
    assert not (Path.home() / ".config").exists()


def test_saving_settings_works_on_a_python_without_fchmod(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # Windows 上的 Python 3.11 没有 os.fchmod（3.13 才有）：解压即用版在 Windows 上存任何设置（选书、存模型配置）
    # 都会 500。在这里把它拿掉，重现那边的样子。
    monkeypatch.delattr(os, "fchmod", raising=False)
    monkeypatch.delenv("NAVELSTAR_CONFIG_HOME", raising=False)
    package = tmp_path / "book.navelstar"
    seed_package(package)
    response = TestClient(create_app(package)).put(
        "/settings/provider", json={"profileId": "default", "baseUrl": "http://fake/v1", "apiKey": "test-key", "enabledModels": []},
    )
    assert response.status_code == 200, response.text
    assert "test-key" in (app_root() / "data" / "settings.json").read_text(encoding="utf-8")


def test_saved_settings_are_the_exact_bytes_on_every_system(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # os.open 在 Windows 上缺省是文本模式，写进去的 \n 会被悄悄换成 \r\n。Mac 上这一条恒真；守的是 Windows 那一轮。
    monkeypatch.delenv("NAVELSTAR_CONFIG_HOME", raising=False)
    package = tmp_path / "book.navelstar"
    seed_package(package)
    TestClient(create_app(package)).put(
        "/settings/provider", json={"profileId": "default", "baseUrl": "http://fake/v1", "apiKey": "test-key", "enabledModels": []},
    )
    raw = (app_root() / "data" / "settings.json").read_bytes()
    assert b"\n" in raw and b"\r" not in raw
