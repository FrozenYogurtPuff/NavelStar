"""Windows 解压即用版的打包文件：拼包照这几份拼，这里守住它们的形状。

``NavelStar.bat`` 在这台 Mac 上跑不了：它的几条路（75 重来、新版本第一次真启动、退回旧版本）只能在这里按字守形状，真跑要在 Windows 上
（单子 order-fe-auto-update 的报告里列着那几条只能在 Windows 上核的）。同一套逻辑在 Mac 那一份上真跑（``test_packaging_macos.py``）。
"""
from __future__ import annotations

import ast
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
WINDOWS = ROOT / "packaging" / "windows"


def _bat_lines() -> list[str]:
    return (WINDOWS / "NavelStar.bat").read_bytes().decode("ascii").split("\r\n")


def test_the_bat_is_ascii_crlf_and_runs_the_launcher_in_its_own_console() -> None:
    # 作者改口（09-29）：小黑窗口常驻、关掉它就退出——前台跑 python.exe（~~pythonw + start 不留窗口~~）。
    raw = (WINDOWS / "NavelStar.bat").read_bytes()
    raw.decode("ascii")
    assert b"\n" not in raw.replace(b"\r\n", b"")
    assert b"  title NavelStar\r\n" in raw
    assert (
        b'"!NS_HOME!versions\\!NS_RUN!\\runtime\\python\\python.exe" -m backend.launcher --home "!NS_HOME!." !NS_ARGS!\r\n' in raw
    )
    assert b"pythonw" not in raw and b'start ""' not in raw


def test_the_whole_bat_is_one_block_read_before_it_runs() -> None:
    """升级会把这个文件换成新版本的；cmd 是一行一行按位置重读 .bat 的。前面几行只是开关和记下文件夹，其余整段在一对括号里、以 exit /b 收尾：
    cmd 把整个括号读完才开始跑。"""
    lines = _bat_lines()
    assert lines[-1] == "", "最后一行也以 CRLF 结尾"
    opening = lines.index("(")
    assert [line for line in lines[:opening] if not line.startswith("rem")] == [
        "@echo off",
        "setlocal EnableExtensions DisableDelayedExpansion",
        'set "NS_HOME=%~dp0"',
        "setlocal EnableDelayedExpansion",
    ]
    assert lines[-3:] == ["  exit /b !NS_CODE!", ")", ""]
    body = "\n".join(lines[opening:])
    assert body.count("(") == body.count(")")


def test_the_folder_path_is_read_before_delayed_expansion_is_on() -> None:
    """路径里有「!」时，开着延迟展开再展开 %~dp0 会把它吃掉：%~dp0 只在关着的时候出现一次，后面一律用 !NS_HOME!。"""
    text = "\r\n".join(line for line in _bat_lines() if not line.startswith("rem"))
    assert text.count("%~dp0") == 1
    assert text.index('set "NS_HOME=%~dp0"') < text.index("setlocal EnableDelayedExpansion")


def test_the_bat_marks_the_first_real_start_and_rolls_back_with_the_old_version() -> None:
    lines = [line.strip() for line in _bat_lines()]
    started = lines.index('type nul > "!NS_HOME!versions\\trying.started"')
    run = next(i for i, line in enumerate(lines) if line.startswith('"!NS_HOME!versions\\!NS_RUN!'))
    assert started < run, "先记一笔 trying.started 再起新版本"
    assert lines.count('set "NS_ARGS=--rollback"') == 1, "上次试到一半：直接用旧版本退回"
    assert (
        '"!NS_HOME!versions\\!NS_FROM!\\runtime\\python\\python.exe" -m backend.launcher --home "!NS_HOME!." --rollback'
        in lines
    ), "新版本没清掉 trying 就退了：用旧版本退回"
    assert 'if not "!NS_CODE!"=="75" set "NS_DONE=1"' in lines, "75 = 换了版本，重读 current 再起"
    assert "for /l %%R in (1,1,10) do if not defined NS_DONE (" in lines


def test_the_guide_says_to_drop_the_zip_into_update() -> None:
    raw = (WINDOWS / "使用说明.txt").read_bytes()
    text = raw[3:].decode("utf-8")
    changing = text[text.index("三、换新版本"):text.index("四、")]
    for essential in ("「update」文件夹", "整个放进", "不用解压", "下次双击", "没用上", "backups", "这一次要手动换", "自动回到原来的版本"):
        assert essential in changing, essential


def test_the_guide_is_utf8_with_bom_and_says_the_essentials() -> None:
    raw = (WINDOWS / "使用说明.txt").read_bytes()
    assert raw.startswith(b"\xef\xbb\xbf")
    text = raw[3:].decode("utf-8")
    for essential in ("解压", "NavelStar.bat", "更多信息", "仍要运行", "小黑窗口", "关掉它，程序就退出了", "data", "密钥", "logs"):
        assert essential in text, essential


def test_the_guide_says_how_to_change_versions_without_losing_the_books() -> None:
    # 作者朋友 10-11 换新版本时出过事：旧版还开着就复制 data、或者用鼠标拖（同一个盘里拖是移动）。这三句写在「换新版本」那一节里。
    raw = (WINDOWS / "使用说明.txt").read_bytes()
    assert b"\n" not in raw.replace(b"\r\n", b""), "说明要整份 CRLF（记事本里不乱行）"
    text = raw[3:].decode("utf-8")
    changing = text[text.index("三、换新版本"):text.index("四、")]
    for sentence in (
        "先把旧版本的小黑窗口关掉，再复制。",
        "用复制、粘贴，别用鼠标拖：同一个盘里拖动是移动，不是复制。",
        "复制之前先把旧的 data 另外备份一份",
    ):
        assert sentence in changing, sentence


def test_the_embedded_python_path_file_puts_app_on_sys_path() -> None:
    lines = (WINDOWS / "python._pth.template").read_text(encoding="ascii").splitlines()
    assert "..\\..\\app" in lines and "Lib\\site-packages" in lines and "import site" in lines


def test_runtime_requirements_cover_every_third_party_import_and_no_dev_tool() -> None:
    listed = {
        line.split("==")[0].split("[")[0].strip().lower()
        for line in (ROOT / "backend" / "requirements-runtime.txt").read_text(encoding="utf-8").splitlines()
        if line.strip() and not line.startswith("#")
    }
    assert not listed & {"pytest", "ruff", "mypy", "httpx"}
    imported: set[str] = set()
    # 接口按区域拆进了 backend/routes/（SPLITROUTES），一起扫。
    for source in [*(ROOT / "backend").glob("*.py"), *(ROOT / "backend").glob("routes/*.py")]:
        for node in ast.walk(ast.parse(source.read_text(encoding="utf-8"))):
            if isinstance(node, ast.Import):
                imported |= {alias.name.split(".")[0] for alias in node.names}
            elif isinstance(node, ast.ImportFrom) and node.module and node.level == 0:
                imported.add(node.module.split(".")[0])
    # 后端运行时 import 的第三方包（排掉标准库和后端自己），一个都不能漏在清单外。
    third_party = imported - set(sys.stdlib_module_names) - {"backend", "__future__"}
    assert {"fastapi", "uvicorn", "pydantic_ai"} <= third_party
    # sse_starlette：launcher 停服务时立它的 AppStatus.should_exit（MCP 第一步 1c，fe 代做后端，CONTROL 11-27 定）。
    distribution = {"pydantic_ai": "pydantic-ai-slim", "google": "google-genai", "mcp_types": "mcp-types", "sse_starlette": "sse-starlette"}
    assert {distribution.get(name, name) for name in third_party} <= listed, third_party
