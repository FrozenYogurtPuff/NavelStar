from __future__ import annotations

from pathlib import Path

from backend.settings import app_root, save_last_package, user_settings_path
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
