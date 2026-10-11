"""Mac 解压即用版（作者 09-29：「windows启动器做了的话，也可以补个同样功能的mac启动器」）。

`NavelStar.command` 双击会在「终端」里打开，关掉那个终端窗口就退出。它先去掉整个文件夹的隔离标记
（作者第一次放行之后，里面自带的 Python 才不会再被拦一次），再用自带的 Python 起启动器。
"""
from __future__ import annotations

import os
import shutil
import stat
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
MACOS = ROOT / "packaging" / "macos"
COMMAND = MACOS / "NavelStar.command"

# 这三条要 bash 和可执行位：Windows 上没有，Mac 包也不在 Windows 上跑（自动打包的 Mac 冒烟会真跑一遍 .command）。
posix_only = pytest.mark.skipif(sys.platform == "win32", reason="Mac 启动器要 bash 和可执行位")


@posix_only
def test_the_command_is_valid_bash_and_executable() -> None:
    subprocess.run(["bash", "-n", str(COMMAND)], check=True)
    assert COMMAND.stat().st_mode & stat.S_IXUSR
    assert COMMAND.read_bytes().startswith(b"#!/bin/bash\n")
    assert b"\r" not in COMMAND.read_bytes()


@posix_only
def test_the_command_clears_quarantine_first_then_execs_the_bundled_python(tmp_path: Path) -> None:
    run_dir = tmp_path / "NavelStar"
    (run_dir / "runtime" / "python" / "bin").mkdir(parents=True)
    shutil.copy2(COMMAND, run_dir / "NavelStar.command")
    record = tmp_path / "calls.txt"
    fake_python = run_dir / "runtime" / "python" / "bin" / "python3"
    fake_python.write_text(
        '#!/bin/bash\nprintf "python3 %s|PYTHONPATH=%s|NOUSERSITE=%s\\n" "$*" "$PYTHONPATH" "$PYTHONNOUSERSITE" >> "$CALLS"\n',
        encoding="utf-8",
    )
    fake_python.chmod(0o755)
    fake_bin = tmp_path / "bin"
    fake_bin.mkdir()
    (fake_bin / "xattr").write_text('#!/bin/bash\nprintf "xattr %s\\n" "$*" >> "$CALLS"\n', encoding="utf-8")
    (fake_bin / "xattr").chmod(0o755)
    env = {**os.environ, "PATH": f"{fake_bin}{os.pathsep}{os.environ['PATH']}", "CALLS": str(record)}
    subprocess.run(["bash", str(run_dir / "NavelStar.command")], env=env, check=True, timeout=30)
    assert record.read_text(encoding="utf-8").splitlines() == [
        f"xattr -dr com.apple.quarantine {run_dir}",
        f"python3 -m backend.launcher --home {run_dir}|PYTHONPATH={run_dir}/app|NOUSERSITE=1",
    ]


@posix_only
def test_a_missing_bundled_python_is_explained_instead_of_flashing_away(tmp_path: Path) -> None:
    run_dir = tmp_path / "NavelStar"
    run_dir.mkdir()
    shutil.copy2(COMMAND, run_dir / "NavelStar.command")
    finished = subprocess.run(
        ["bash", str(run_dir / "NavelStar.command")], input="\n", capture_output=True, text=True, timeout=30,
        check=False, encoding="utf-8",
    )
    assert finished.returncode == 1
    assert "找不到" in finished.stdout and "解压" in finished.stdout


def test_the_mac_guide_says_how_to_change_versions_without_losing_the_books() -> None:
    # 作者朋友 10-11 换新版本时出过事：旧版还开着就复制 data、或者用鼠标拖（同一个盘里拖是移动）。这三句写在「换新版本」那一节里。
    text = (MACOS / "使用说明.txt").read_text(encoding="utf-8")
    changing = text[text.index("三、换新版本"):text.index("四、")]
    for sentence in (
        "先把旧版本的终端窗口关掉，再复制。",
        "用复制、粘贴，别用鼠标拖：同一个盘里拖动是移动，不是复制。",
        "复制之前先把旧的 data 另外备份一份",
    ):
        assert sentence in changing, sentence


def test_the_mac_guide_says_how_to_let_it_open_the_first_time() -> None:
    text = (MACOS / "使用说明.txt").read_text(encoding="utf-8")
    for essential in (
        "NavelStar.command", "macOS 14 及更早", "右键", "「打开」",
        "macOS 15 及以后", "系统设置 → 隐私与安全性", "仍要打开",
        "终端", "关掉它，程序就退出了", "data", "密钥", "logs",
    ):
        assert essential in text, essential
