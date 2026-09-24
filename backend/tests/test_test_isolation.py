from __future__ import annotations

from pathlib import Path

from backend.settings import save_last_package, user_settings_path
from backend.tests.conftest import _settings_guard_failure


def test_autouse_environment_isolates_production_settings_path(tmp_path: Path) -> None:
    save_last_package("fixture-probe.navelstar", 1)
    assert user_settings_path() == tmp_path / "config" / "settings.json"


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
