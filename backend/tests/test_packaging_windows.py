"""Windows 解压即用版的打包文件：自动打包那一单照这几份拼包，这里守住它们的形状。"""
from __future__ import annotations

import ast
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
WINDOWS = ROOT / "packaging" / "windows"


def test_the_bat_is_ascii_crlf_and_runs_the_launcher_in_its_own_console() -> None:
    # 作者改口（09-29）：小黑窗口常驻、关掉它就退出——前台跑 python.exe（~~pythonw + start 不留窗口~~）。
    raw = (WINDOWS / "NavelStar.bat").read_bytes()
    raw.decode("ascii")
    assert b"\n" not in raw.replace(b"\r\n", b"")
    assert b"title NavelStar\r\n" in raw
    assert b'\r\n"%~dp0runtime\\python\\python.exe" -m backend.launcher --home "%~dp0."\r\n' in raw
    assert b"pythonw" not in raw and b'start ""' not in raw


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
    for source in (ROOT / "backend").glob("*.py"):
        for node in ast.walk(ast.parse(source.read_text(encoding="utf-8"))):
            if isinstance(node, ast.Import):
                imported |= {alias.name.split(".")[0] for alias in node.names}
            elif isinstance(node, ast.ImportFrom) and node.module and node.level == 0:
                imported.add(node.module.split(".")[0])
    # 后端运行时 import 的第三方包（排掉标准库和后端自己），一个都不能漏在清单外。
    third_party = imported - set(sys.stdlib_module_names) - {"backend", "__future__"}
    assert {"fastapi", "uvicorn", "pydantic_ai"} <= third_party
    distribution = {"pydantic_ai": "pydantic-ai-slim"}
    assert {distribution.get(name, name) for name in third_party} <= listed, third_party
