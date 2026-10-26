"""拼包脚本 packaging/build.py：锁文件跟着依赖清单走；zip 打完的自查真能拦住丢了可执行位、改了换行的包。

真拼一个包要下载运行时、装依赖、构建前端，放在自动打包（.github/workflows/portable.yml）里做；这里只守
脚本里不联网的那几段（下载运行时用假的 urlopen：下坏了删掉重下、坏文件不用不留）。
"""
from __future__ import annotations

import hashlib
import importlib.util
import io
import stat
import sys
import zipfile
from collections.abc import Sequence
from pathlib import Path, PurePosixPath
from types import ModuleType
from typing import Any

import pytest

ROOT = Path(__file__).resolve().parents[2]


def _load() -> ModuleType:
    spec = importlib.util.spec_from_file_location("navelstar_packaging_build", ROOT / "packaging" / "build.py")
    assert spec is not None and spec.loader is not None
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module  # dataclass 要按模块名找回自己
    spec.loader.exec_module(module)
    return module


build = _load()


@pytest.mark.parametrize("name", sorted(build.TARGETS))
def test_each_target_has_a_lock_that_pins_the_runtime_requirements(name: str) -> None:
    assert build.check_lock(build.TARGETS[name]) == []


def test_a_bumped_requirement_makes_the_lock_stale(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    requirements = tmp_path / "requirements-runtime.txt"
    requirements.write_text(
        build.REQUIREMENTS.read_text(encoding="utf-8").replace("fastapi==0.141.1", "fastapi==0.999.0"), encoding="utf-8"
    )
    monkeypatch.setattr(build, "REQUIREMENTS", requirements)
    assert build.check_lock(build.TARGETS["windows-x64"]) == ["fastapi==0.999.0 在锁文件里是 0.141.1"]


def _stage_mac(root: Path) -> Any:
    top = root / "NavelStar"
    (top / "runtime" / "python" / "bin").mkdir(parents=True)
    (top / "runtime" / "python" / "bin" / "python3.11").write_bytes(b"\xcf\xfa\xed\xfe fake mach-o")
    (top / "runtime" / "python" / "bin" / "python3").symlink_to("python3.11")
    (top / "app" / "web").mkdir(parents=True)
    (top / "app" / "web" / "index.html").write_text("<!doctype html>", encoding="utf-8")
    (top / "app" / "backend").mkdir(parents=True)
    (top / "app" / "backend" / "launcher.py").write_text("", encoding="utf-8")
    build.copy_tree(build.BUILTIN_SKILLS, top / "app" / "backend" / "builtin_skills", build.BACKEND_SKIP_DIRS)
    (top / "NavelStar.command").write_bytes((ROOT / "packaging" / "macos" / "NavelStar.command").read_bytes())
    (top / "使用说明.txt").write_text("说明", encoding="utf-8")
    (top / "VERSION").write_text("20260929-0000000\n", encoding="utf-8")
    return build.Staged(
        root=top,
        modes={
            "runtime/python/bin/python3.11": stat.S_IFREG | 0o755,
            "runtime/python/bin/python3": stat.S_IFLNK | 0o777,
            "NavelStar.command": stat.S_IFREG | 0o755,
        },
        links={"runtime/python/bin/python3": "python3.11"},
    )


def _launcher_bytes(target: str) -> bytes:
    spec = build.TARGETS[target]
    return (ROOT / "packaging" / spec.system / spec.launcher).read_bytes()


@pytest.mark.skipif(sys.platform == "win32", reason="造符号链接要权限；Mac 包在 Mac 上拼")
def test_a_mac_zip_keeps_the_launcher_executable_and_the_python_link(tmp_path: Path) -> None:
    staged = _stage_mac(tmp_path)
    out = tmp_path / "NavelStar-macos-arm64.zip"
    build.write_zip(staged, out)
    build.check_zip(out, build.TARGETS["macos-arm64"], _launcher_bytes("macos-arm64"))
    with zipfile.ZipFile(out) as zf:
        modes = {info.filename: info.external_attr >> 16 for info in zf.infolist()}
        assert modes["NavelStar/NavelStar.command"] == stat.S_IFREG | 0o755
        assert modes["NavelStar/runtime/python/bin/python3"] == stat.S_IFLNK | 0o777
        assert zf.read("NavelStar/runtime/python/bin/python3") == b"python3.11"
        assert modes["NavelStar/runtime/python/bin/python3.11"] == stat.S_IFREG | 0o755
        assert zf.getinfo("NavelStar/使用说明.txt").flag_bits & 0x800


@pytest.mark.skipif(sys.platform == "win32", reason="造符号链接要权限；Mac 包在 Mac 上拼")
@pytest.mark.parametrize("dropped", ["NavelStar.command", "runtime/python/bin/python3.11"])
def test_the_self_check_rejects_a_mac_zip_that_lost_an_executable_bit(tmp_path: Path, dropped: str) -> None:
    staged = _stage_mac(tmp_path)
    staged.modes[dropped] = stat.S_IFREG | 0o644
    out = tmp_path / "NavelStar-macos-arm64.zip"
    build.write_zip(staged, out)
    with pytest.raises(build.BuildError, match="0755|可执行"):
        build.check_zip(out, build.TARGETS["macos-arm64"], _launcher_bytes("macos-arm64"))


def test_the_self_check_rejects_a_windows_zip_whose_bat_lost_its_crlf(tmp_path: Path) -> None:
    raw = _launcher_bytes("windows-x64")
    assert b"\r\n" in raw
    out = tmp_path / "NavelStar-windows-x64.zip"
    with zipfile.ZipFile(out, "w") as zf:
        for name, data in {
            "NavelStar/NavelStar.bat": raw.replace(b"\r\n", b"\n"),
            "NavelStar/使用说明.txt": "说明".encode(),
            "NavelStar/VERSION": b"20260929-0000000\n",
            "NavelStar/app/web/index.html": b"<!doctype html>",
            "NavelStar/app/backend/launcher.py": b"",
            "NavelStar/runtime/python/python.exe": b"MZ",
            "NavelStar/runtime/python/python311._pth": b"python311.zip\r\n",
        }.items():
            zf.writestr(name, data)
    with pytest.raises(build.BuildError, match="字节不一样"):
        build.check_zip(out, build.TARGETS["windows-x64"], raw)


def test_the_staged_backend_carries_every_builtin_skill_file_byte_for_byte(tmp_path: Path) -> None:
    """拼包拷后端那一步（``stage`` 调的就是 ``stage_backend``）：仓库 ``backend/builtin_skills`` 里每个文件都进了
    ``app/backend/builtin_skills``，字节一样。往 ``BACKEND_SKIP_DIRS`` 里加一个 ``builtin_skills``，这里必须红。"""
    expected = build.builtin_skill_files()
    assert any(PurePosixPath(name).name == "SKILL.md" for name in expected), expected
    app_backend = tmp_path / "app" / "backend"
    build.stage_backend(app_backend)
    for name in expected:
        shipped = app_backend / "builtin_skills" / name
        assert shipped.is_file(), f"包里没有 builtin_skills/{name}"
        assert shipped.read_bytes() == (build.BUILTIN_SKILLS / name).read_bytes(), name
    assert (app_backend / "skills.py").is_file() and not (app_backend / "tests").exists()


@pytest.mark.skipif(sys.platform == "win32", reason="造符号链接要权限；Mac 包在 Mac 上拼")
def test_the_self_check_rejects_a_zip_that_lost_a_builtin_skill_file(tmp_path: Path) -> None:
    staged = _stage_mac(tmp_path)
    dropped = next(name for name in build.builtin_skill_files() if PurePosixPath(name).name == "SKILL.md")
    (staged.root / "app" / "backend" / "builtin_skills" / dropped).unlink()
    out = tmp_path / "NavelStar-macos-arm64.zip"
    build.write_zip(staged, out)
    with pytest.raises(build.BuildError, match=f"缺内置技能的文件 backend/builtin_skills/{dropped}"):
        build.check_zip(out, build.TARGETS["macos-arm64"], _launcher_bytes("macos-arm64"))


# --------------------------------------------------------------------------- 下载运行时（假的 urlopen，不联网）

GOOD = b"the real runtime archive"


class _Body(io.BytesIO):
    """假的回应：先给出 data，读完以后要是带着 error 就抛它（下到一半断了）。"""

    def __init__(self, data: bytes, error: OSError | None = None) -> None:
        super().__init__(data)
        self.error = error

    def read(self, size: int | None = -1) -> bytes:
        chunk = super().read(size)
        if not chunk and self.error is not None:
            raise self.error
        return chunk


def _fake_downloads(
    monkeypatch: pytest.MonkeyPatch, tmp_path: Path, answers: Sequence[bytes | OSError | _Body]
) -> tuple[Any, list[str]]:
    """``fetch`` 每下一次就从 answers 里拿下一个：bytes 原样回，OSError 当场抛，_Body 下到一半再抛。"""
    cache = tmp_path / "cache"
    monkeypatch.setattr(build, "CACHE", cache)
    monkeypatch.setattr(build.time, "sleep", lambda seconds: None)
    calls: list[str] = []

    def urlopen(url: str, timeout: float) -> io.BytesIO:
        calls.append(url)
        answer = answers[len(calls) - 1]
        if isinstance(answer, OSError):
            raise answer
        return answer if isinstance(answer, _Body) else io.BytesIO(answer)

    monkeypatch.setattr(build.urllib.request, "urlopen", urlopen)
    runtime = build.Runtime(
        url="https://example.invalid/releases/cpython-3.11.16%2B20260924-test.tar.gz",
        sha256=hashlib.sha256(GOOD).hexdigest(),
        kind="pbs-tar",
    )
    return runtime, calls


def _sha(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def test_a_download_with_the_wrong_sha256_is_deleted_and_fetched_again(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> None:
    broken = GOOD[:10]  # 没下完整、又没报错
    runtime, calls = _fake_downloads(monkeypatch, tmp_path, [broken, GOOD])
    path = build.fetch(runtime)
    assert len(calls) == 2
    assert path.read_bytes() == GOOD
    assert path.name == "cpython-3.11.16+20260924-test.tar.gz"
    assert sorted(entry.name for entry in build.CACHE.iterdir()) == [path.name]
    lines = [line for line in capsys.readouterr().out.splitlines() if "sha256 不对" in line]
    assert len(lines) == 1, lines
    assert "第 1 次" in lines[0] and _sha(broken) in lines[0] and f"{len(broken)} 字节" in lines[0]


def test_three_wrong_downloads_raise_with_every_sha256_and_leave_nothing_in_the_cache(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    broken = [GOOD[:10], GOOD[:11] + b"?", b"<html>rate limited</html>"]
    runtime, calls = _fake_downloads(monkeypatch, tmp_path, broken)
    with pytest.raises(build.BuildError) as raised:
        build.fetch(runtime)
    assert len(calls) == 3
    for attempt, data in enumerate(broken, start=1):
        assert f"第 {attempt} 次：sha256 是 {_sha(data)}（{len(data)} 字节）" in str(raised.value)
    assert runtime.sha256 in str(raised.value)
    assert list(build.CACHE.iterdir()) == []


def test_a_failed_download_is_still_retried(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    runtime, calls = _fake_downloads(
        monkeypatch, tmp_path, [ConnectionResetError("reset"), _Body(GOOD[:7], TimeoutError("timed out")), GOOD]
    )
    path = build.fetch(runtime)
    assert len(calls) == 3
    assert path.read_bytes() == GOOD
    assert sorted(entry.name for entry in build.CACHE.iterdir()) == [path.name]


def test_failed_and_wrong_downloads_share_the_same_three_tries(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    broken = GOOD[:10]
    runtime, calls = _fake_downloads(
        monkeypatch, tmp_path, [ConnectionResetError("reset"), broken, _Body(GOOD[:7], TimeoutError("timed out"))]
    )
    with pytest.raises(build.BuildError) as raised:
        build.fetch(runtime)
    assert len(calls) == 3
    message = str(raised.value)
    assert "第 1 次：下载失败：reset" in message
    assert f"第 2 次：sha256 是 {_sha(broken)}（{len(broken)} 字节）" in message
    assert "第 3 次：下载失败：timed out" in message
    assert list(build.CACHE.iterdir()) == []


def test_the_cached_runtime_is_used_only_when_its_sha256_matches(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    runtime, calls = _fake_downloads(monkeypatch, tmp_path, [GOOD])
    cached = build.CACHE / "cpython-3.11.16+20260924-test.tar.gz"
    build.CACHE.mkdir(parents=True)
    cached.write_bytes(GOOD[:10])  # 缓存里留着一个坏的
    assert build.fetch(runtime) == cached
    assert len(calls) == 1 and cached.read_bytes() == GOOD
    assert build.fetch(runtime) == cached
    assert len(calls) == 1  # 对得上就不再下
