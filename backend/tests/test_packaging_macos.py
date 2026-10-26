"""Mac 解压即用版（作者 09-29：「windows启动器做了的话，也可以补个同样功能的mac启动器」）。

`NavelStar.command` 双击会在「终端」里打开，关掉那个终端窗口就退出。它先去掉整个文件夹的隔离标记
（作者第一次放行之后，里面自带的 Python 才不会再被拦一次），再用自带的 Python 起启动器。

本地更新包自动升级那一单起（10-27）：程序在 ``versions/<版本>/``，``versions/current`` 写着用哪一个；启动器以 75 退出就重读
``current`` 再起一次；升级以后新版本第一次真启动没起来（或者上次试到一半被关掉），由这个脚本改用旧版本带 ``--rollback`` 起一次。
这里用假的 ``python3``（每个版本一个小 bash 脚本：记一笔、照这一条要的退出）把这几条路真跑一遍；真包由冒烟（``packaging/smoke.py``）跑。
"""
from __future__ import annotations

import os
import re
import shutil
import stat
import subprocess
import sys
from pathlib import Path

import pytest

ROOT = Path(__file__).resolve().parents[2]
MACOS = ROOT / "packaging" / "macos"
COMMAND = MACOS / "NavelStar.command"

# 这几条要 bash 和可执行位：Windows 上没有，Mac 包也不在 Windows 上跑。
posix_only = pytest.mark.skipif(sys.platform == "win32", reason="Mac 启动器要 bash 和可执行位")

OLD, NEW = "20261026-aaaaaaa", "20261101-bbbbbbb"

# 每个假 python3 先记一笔：哪个版本、带了什么参数、PYTHONPATH、PYTHONNOUSERSITE、这一刻 trying.started 在不在。
FAKE_HEAD = """#!/bin/bash
printf '%s %s|PYTHONPATH=%s|NOUSERSITE=%s|started=%s\\n' "{version}" "$*" "$PYTHONPATH" "$PYTHONNOUSERSITE" \
  "$([ -f "$NS/versions/trying.started" ] && echo y || echo n)" >> "$CALLS"
"""
CONFIRM = 'rm -f "$NS/versions/trying" "$NS/versions/trying.started"'
# 旧版本带 --rollback：把 current 改回自己、清掉 trying，以 75 退出（真的那一份是 backend/updater.py 的 rollback）。
ROLLBACK_THEN_RUN = (
    'if [ "$5" = "--rollback" ]; then printf "%s\\n" "{version}" > "$NS/versions/current"; '
    + CONFIRM + "; exit 75; fi\nexit 0"
)


def _run_dir(tmp_path: Path, versions: dict[str, str], current: str | None = None, *, manifest: bool = True) -> Path:
    run_dir = tmp_path / "NavelStar 运行"
    (run_dir / "versions").mkdir(parents=True)
    for version, body in versions.items():
        bin_dir = run_dir / "versions" / version / "runtime" / "python" / "bin"
        bin_dir.mkdir(parents=True)
        if manifest:
            (run_dir / "versions" / version / "MANIFEST.json").write_text("{}", encoding="utf-8")
        python = bin_dir / "python3"
        python.write_text(FAKE_HEAD.format(version=version) + body.format(version=version) + "\n", encoding="utf-8")
        python.chmod(0o755)
    shutil.copy2(COMMAND, run_dir / "NavelStar.command")
    if current is not None:
        (run_dir / "versions" / "current").write_text(current + "\n", encoding="utf-8")
    return run_dir


def _start(tmp_path: Path, run_dir: Path) -> tuple[subprocess.CompletedProcess[str], list[str]]:
    record = tmp_path / "calls.txt"
    record.write_text("", encoding="utf-8")
    fake_bin = tmp_path / "bin"
    fake_bin.mkdir(exist_ok=True)
    (fake_bin / "xattr").write_text('#!/bin/bash\nprintf "xattr %s\\n" "$*" >> "$CALLS"\n', encoding="utf-8")
    (fake_bin / "xattr").chmod(0o755)
    env = {**os.environ, "PATH": f"{fake_bin}{os.pathsep}{os.environ['PATH']}", "CALLS": str(record), "NS": str(run_dir)}
    finished = subprocess.run(
        ["bash", str(run_dir / "NavelStar.command")], env=env, input="\n", capture_output=True, text=True,
        encoding="utf-8", timeout=30, check=False,
    )
    return finished, record.read_text(encoding="utf-8").splitlines()


def _call(run_dir: Path, version: str, *, rollback: bool = False, started: bool = False) -> str:
    extra = " --rollback" if rollback else ""
    return (
        f"{version} -m backend.launcher --home {run_dir}{extra}|PYTHONPATH={run_dir}/versions/{version}/app"
        f"|NOUSERSITE=1|started={'y' if started else 'n'}"
    )


@posix_only
def test_the_command_is_valid_bash_and_executable() -> None:
    subprocess.run(["bash", "-n", str(COMMAND)], check=True)
    assert COMMAND.stat().st_mode & stat.S_IXUSR
    assert COMMAND.read_bytes().startswith(b"#!/bin/bash\n")
    assert b"\r" not in COMMAND.read_bytes()


def test_the_whole_command_is_read_before_it_runs() -> None:
    """升级会把这个文件换成新版本的；bash 是边读边执行的。整段写在函数里、最后一行调完马上 exit：顶层除了函数定义只有那一行。"""
    top_level = [
        line for line in COMMAND.read_text(encoding="utf-8").splitlines()
        if line and not line.startswith((" ", "\t", "#"))
    ]
    assert top_level[-1] == 'main "$@"; exit $?'
    assert all(re.fullmatch(r"[a-z_]+\(\) \{|\}", line) for line in top_level[:-1]), top_level


@posix_only
def test_the_command_clears_quarantine_first_then_runs_the_current_version(tmp_path: Path) -> None:
    run_dir = _run_dir(tmp_path, {OLD: "exit 0", NEW: "exit 0"}, current=OLD)
    finished, calls = _start(tmp_path, run_dir)
    assert finished.returncode == 0, finished.stdout
    assert calls == [f"xattr -dr com.apple.quarantine {run_dir}", _call(run_dir, OLD)]


@posix_only
def test_the_launchers_exit_code_is_passed_on(tmp_path: Path) -> None:
    finished, calls = _start(tmp_path, _run_dir(tmp_path, {OLD: "exit 7"}, current=OLD))
    assert finished.returncode == 7 and len(calls) == 2


@posix_only
def test_exit_75_reads_current_again_and_starts_once_more(tmp_path: Path) -> None:
    switch = f'printf "%s\\n" "{NEW}" > "$NS/versions/current"; exit 75'
    run_dir = _run_dir(tmp_path, {OLD: switch, NEW: "exit 0"}, current=OLD)
    finished, calls = _start(tmp_path, run_dir)
    assert finished.returncode == 0
    assert calls[1:] == [_call(run_dir, OLD), _call(run_dir, NEW)]


def _trying(run_dir: Path, *, started: bool = False) -> None:
    (run_dir / "versions" / "trying").write_text(f"{OLD}\nto={NEW}\n", encoding="utf-8")
    if started:
        (run_dir / "versions" / "trying.started").write_text("", encoding="utf-8")


@posix_only
def test_the_first_real_start_of_a_new_version_is_marked_before_it_runs(tmp_path: Path) -> None:
    run_dir = _run_dir(tmp_path, {OLD: ROLLBACK_THEN_RUN, NEW: CONFIRM + "\nexit 0"}, current=NEW)
    _trying(run_dir)
    finished, calls = _start(tmp_path, run_dir)
    assert finished.returncode == 0
    assert calls[1:] == [_call(run_dir, NEW, started=True)], "新版本答话了、清掉了 trying：不退回"


@posix_only
def test_a_new_version_that_exits_without_confirming_is_rolled_back_by_the_old_one(tmp_path: Path) -> None:
    run_dir = _run_dir(tmp_path, {OLD: ROLLBACK_THEN_RUN, NEW: "exit 3"}, current=NEW)
    _trying(run_dir)
    finished, calls = _start(tmp_path, run_dir)
    assert finished.returncode == 0
    assert calls[1:] == [
        _call(run_dir, NEW, started=True),
        _call(run_dir, OLD, rollback=True, started=True),
        _call(run_dir, OLD),
    ]


@posix_only
def test_a_try_that_was_cut_short_last_time_is_rolled_back_without_running_the_new_version(tmp_path: Path) -> None:
    run_dir = _run_dir(tmp_path, {OLD: ROLLBACK_THEN_RUN, NEW: "exit 0"}, current=NEW)
    _trying(run_dir, started=True)
    finished, calls = _start(tmp_path, run_dir)
    assert finished.returncode == 0
    assert calls[1:] == [_call(run_dir, OLD, rollback=True, started=True), _call(run_dir, OLD)]


@posix_only
@pytest.mark.parametrize("current", [None, "20261231-gone000"], ids=["没有 current", "current 指向不在的版本"])
def test_without_a_usable_current_the_newest_complete_version_is_used(tmp_path: Path, current: str | None) -> None:
    run_dir = _run_dir(tmp_path, {OLD: "exit 0", NEW: "exit 0"}, current=current)
    half = run_dir / "versions" / "20261215-halfway"  # 有 python 没有清单：不完整，不用
    shutil.copytree(run_dir / "versions" / NEW / "runtime", half / "runtime", symlinks=True)
    finished, calls = _start(tmp_path, run_dir)
    assert finished.returncode == 0
    assert calls[1:] == [_call(run_dir, NEW)]


@posix_only
def test_no_version_at_all_is_explained_instead_of_flashing_away(tmp_path: Path) -> None:
    run_dir = _run_dir(tmp_path, {})
    finished, calls = _start(tmp_path, run_dir)
    assert finished.returncode == 1
    assert "找不到可以用的版本" in finished.stdout and "解压" in finished.stdout
    assert calls[1:] == []


@posix_only
def test_switching_versions_forever_stops_after_ten_rounds(tmp_path: Path) -> None:
    finished, calls = _start(tmp_path, _run_dir(tmp_path, {OLD: "exit 75"}, current=OLD))
    assert finished.returncode == 1
    assert len(calls[1:]) == 10
    assert "换了太多次版本" in finished.stdout


@posix_only
def test_overwriting_the_command_in_place_while_it_runs_changes_nothing_for_this_run(tmp_path: Path) -> None:
    """升级换外面的启动脚本是改名换上去的（``updater._swap_outside``），连原地写坏也要扛得住：这一次照旧跑完读进来的那一份。"""
    hijack = 'for i in $(seq 1 200); do printf "echo HIJACKED >> \\"\\$CALLS\\"\\n"; done > "$NS/NavelStar.command"'
    switch = hijack + f'\nprintf "%s\\n" "{NEW}" > "$NS/versions/current"; exit 75'
    run_dir = _run_dir(tmp_path, {OLD: switch, NEW: "exit 0"}, current=OLD)
    finished, calls = _start(tmp_path, run_dir)
    assert "HIJACKED" in (run_dir / "NavelStar.command").read_text(encoding="utf-8")
    assert finished.returncode == 0, finished.stdout + finished.stderr
    assert calls[1:] == [_call(run_dir, OLD), _call(run_dir, NEW)]


def _changing(text: str) -> str:
    return text[text.index("三、换新版本"):text.index("四、")]


def test_the_mac_guide_says_how_to_change_versions_without_losing_the_books() -> None:
    # 作者朋友 10-11 换新版本时出过事：旧版还开着就复制 data、或者用鼠标拖（同一个盘里拖是移动）。这三句写在「换新版本」那一节里——
    # 手动换（10-27 起是退路）照样要。
    changing = _changing((MACOS / "使用说明.txt").read_text(encoding="utf-8"))
    for sentence in (
        "先把旧版本的终端窗口关掉，再复制。",
        "用复制、粘贴，别用鼠标拖：同一个盘里拖动是移动，不是复制。",
        "复制之前先把旧的 data 另外备份一份",
    ):
        assert sentence in changing, sentence


def test_the_mac_guide_says_to_drop_the_zip_into_update() -> None:
    changing = _changing((MACOS / "使用说明.txt").read_text(encoding="utf-8"))
    for essential in ("「update」文件夹", "整个放进", "不用解压", "下次双击", "没用上", "backups", "这一次要手动换", "自动回到原来的版本"):
        assert essential in changing, essential


def test_the_mac_guide_says_how_to_let_it_open_the_first_time() -> None:
    text = (MACOS / "使用说明.txt").read_text(encoding="utf-8")
    for essential in (
        "NavelStar.command", "macOS 14 及更早", "右键", "「打开」",
        "macOS 15 及以后", "系统设置 → 隐私与安全性", "仍要打开",
        "终端", "关掉它，程序就退出了", "data", "密钥", "logs",
    ):
        assert essential in text, essential
