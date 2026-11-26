"""conftest 那几条 autouse 的环境撤不掉（CONTROL 11-26：测试自己调 `monkeypatch.undo()` 曾经会连 HOME / 设置目录隔离一起撤掉，之后再写设置就落到
没隔离的路径上——`test_adopt_b3` 那一条在工作树自己的 `data/settings.json` 生成过一份）。

conftest 的隔离各用自己的 `pytest.MonkeyPatch`：测试的 `monkeypatch.undo()` 只撤它自己打的补丁。这一份钉住。
"""
from __future__ import annotations

import os
from pathlib import Path

import pytest

ISOLATED_ENV = ("HOME", "USERPROFILE", "NAVELSTAR_HOME", "NAVELSTAR_CONFIG_HOME", "NAVELSTAR_WORKS_HOME", "NAVELSTAR_BUILTIN_SKILLS",
                "NAVELSTAR_DEFAULT_PORT")


def _environment() -> dict[str, object]:
    from starlette.testclient import TestClient

    from backend import history, thread_title
    from backend.page_key import DEV_ENV

    return {
        **{name: os.environ.get(name) for name in (*ISOLATED_ENV, DEV_ENV)},
        "TestClient.build_request": TestClient.build_request,  # 页面钥匙（开发钥匙头）
        "TestClient.request": TestClient.request,  # 回包形状守卫
        "history.LOCAL_ZONE": history.LOCAL_ZONE,  # UTC 日历
        "thread_title.after_round": thread_title.after_round,  # 缺省不问标题
    }


def test_a_tests_own_monkeypatch_undo_leaves_the_conftest_environment_in_place(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    from backend import history
    from backend.settings import user_settings_path

    before = _environment()
    assert all(str(tmp_path) in str(before[name]) for name in ("HOME", "NAVELSTAR_HOME", "NAVELSTAR_CONFIG_HOME")), before
    assert before["NAVELSTAR_DEFAULT_PORT"] == "0" and before["NAVELSTAR_DEV_PAGE_KEY"]
    # 测试自己打的补丁（压在 conftest 那几条上面）：undo 只撤这几处，回到 conftest 设的值。
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", "/nowhere")
    monkeypatch.delenv("HOME")
    monkeypatch.setattr(history, "LOCAL_ZONE", None)
    monkeypatch.undo()
    assert _environment() == before
    assert Path(user_settings_path()).is_relative_to(tmp_path)  # 设置照旧写在这一条测试的临时目录里


def test_an_undo_without_any_patch_of_its_own_also_leaves_it_in_place(monkeypatch: pytest.MonkeyPatch) -> None:
    before = _environment()
    monkeypatch.undo()
    assert _environment() == before
