"""拼包脚本 packaging/build.py：锁文件跟着依赖清单走；zip 打完的自查真能拦住丢了可执行位、改了换行的包。

真拼一个包要下载运行时、装依赖、构建前端，放在本机出包（``tools/control/local-release.zsh``）和冒烟里做；这里只守
脚本里不联网的那几段（下载运行时用假的 urlopen：下坏了删掉重下、坏文件不用不留）。

本地更新包自动升级那一单起：新布局（``versions/<版本>/``）、清单和签名用真的 ``write_manifest`` 写，自查照升级时核包那一套
（``release_manifest.inspect_zip``）再核一遍；签名二选一，都不给就不拼。
"""
from __future__ import annotations

import base64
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

from backend import ed25519
from backend import release_manifest as manifests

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


# --------------------------------------------------------------------------- 新布局 + 清单 + 签名（本地更新包自动升级那一单）

VERSION = "20261027-0000000"
COMMITTED = "2026-10-27T10:00:00+08:00"
SECRET = bytes(range(32))
OTHER = bytes(range(1, 33))
V = f"versions/{VERSION}"


def _signing(secret: bytes = SECRET) -> Any:
    return build.Signing(secret, f"# 测试\n{ed25519.public_key(secret).hex()}\n", "测试")


def _launcher_bytes(target: str) -> bytes:
    spec = build.TARGETS[target]
    return (ROOT / "packaging" / spec.system / spec.launcher).read_bytes()


def _stage(
    root: Path, target: str, *, signing: Any = None, launcher: bytes | None = None, changelog: bytes | None = None,
) -> Any:
    """照 ``build.stage`` 的布局摆一个小的运行文件夹（运行时是假的几个字节），清单和签名用真的 ``write_manifest`` 写。
    ``changelog``：同 ``build.stage``，在写清单之前放进版本文件夹。"""
    spec = build.TARGETS[target]
    signing = signing or _signing()
    top = root / "NavelStar"
    version_dir = top / V
    staged = build.Staged(root=top, modes={spec.launcher: stat.S_IFREG | 0o755}, links={})
    if spec.system == "macos":
        (version_dir / "runtime" / "python" / "bin").mkdir(parents=True)
        (version_dir / "runtime" / "python" / "bin" / "python3.11").write_bytes(b"\xcf\xfa\xed\xfe fake mach-o")
        (version_dir / "runtime" / "python" / "bin" / "python3").symlink_to("python3.11")
        staged.modes[f"{V}/runtime/python/bin/python3.11"] = stat.S_IFREG | 0o755
        staged.modes[f"{V}/runtime/python/bin/python3"] = stat.S_IFLNK | 0o777
        staged.links[f"{V}/runtime/python/bin/python3"] = "python3.11"
    else:
        (version_dir / "runtime" / "python").mkdir(parents=True)
        (version_dir / "runtime" / "python" / "python.exe").write_bytes(b"MZ")
        (version_dir / "runtime" / "python" / "python311._pth").write_bytes(b"python311.zip\r\n")
    (version_dir / "app" / "web").mkdir(parents=True)
    (version_dir / "app" / "web" / "index.html").write_text("<!doctype html>", encoding="utf-8")
    (version_dir / "app" / "backend").mkdir(parents=True)
    for name in ("launcher.py", "updater.py"):
        (version_dir / "app" / "backend" / name).write_text("", encoding="utf-8")
    # 示例书的种子（EXP-BATCH46 第 2 条，自查要它在）。
    (version_dir / "app" / "backend" / "seed").mkdir()
    (version_dir / "app" / "backend" / "seed" / "sample_work.json").write_text("{}", encoding="utf-8")
    (version_dir / "app" / "backend" / "seed" / "sample_book.json").write_text("{}", encoding="utf-8")
    build.copy_tree(build.BUILTIN_SKILLS, version_dir / "app" / "backend" / "builtin_skills", build.BACKEND_SKIP_DIRS)
    (version_dir / "VERSION").write_text(VERSION + "\n", encoding="utf-8")
    (version_dir / "update-signing.pub").write_text(signing.keys_text, encoding="utf-8")
    if changelog is not None:
        (version_dir / "CHANGELOG.md").write_bytes(changelog)
    (top / spec.launcher).write_bytes(launcher if launcher is not None else _launcher_bytes(target))
    (top / "使用说明.txt").write_text("说明", encoding="utf-8")
    (top / "update").mkdir()
    newline = b"\r\n" if spec.system == "windows" else b"\n"
    (top / "versions" / "current").write_bytes(VERSION.encode() + newline)
    build.write_manifest(staged, spec, VERSION, COMMITTED, signing)
    return staged


def _zip(tmp_path: Path, staged: Any, target: str) -> Path:
    out = tmp_path / f"NavelStar-{target}.zip"
    build.write_zip(staged, out)
    return out


@pytest.mark.skipif(sys.platform == "win32", reason="造符号链接要权限；Mac 包在 Mac 上拼")
def test_a_mac_zip_keeps_the_launcher_executable_and_the_python_link(tmp_path: Path) -> None:
    out = _zip(tmp_path, _stage(tmp_path, "macos-arm64"), "macos-arm64")
    build.check_zip(out, build.TARGETS["macos-arm64"], _launcher_bytes("macos-arm64"), _signing().keys_text)
    with zipfile.ZipFile(out) as zf:
        modes = {info.filename: info.external_attr >> 16 for info in zf.infolist()}
        assert modes["NavelStar/NavelStar.command"] == stat.S_IFREG | 0o755
        assert modes[f"NavelStar/{V}/runtime/python/bin/python3"] == stat.S_IFLNK | 0o777
        assert zf.read(f"NavelStar/{V}/runtime/python/bin/python3") == b"python3.11"
        assert modes[f"NavelStar/{V}/runtime/python/bin/python3.11"] == stat.S_IFREG | 0o755
        assert zf.getinfo("NavelStar/使用说明.txt").flag_bits & 0x800
        assert zf.read("NavelStar/versions/current") == VERSION.encode() + b"\n"
        assert "NavelStar/update/" in zf.namelist()
        assert not any(name.split("/")[1] in ("data", "backups") for name in zf.namelist())


@pytest.mark.skipif(sys.platform == "win32", reason="造符号链接要权限；Mac 包在 Mac 上拼")
def test_the_manifest_lists_every_file_with_its_mode_and_link_and_is_signed(tmp_path: Path) -> None:
    staged = _stage(tmp_path, "macos-arm64")
    version_dir = staged.root / V
    data = (version_dir / "MANIFEST.json").read_bytes()
    manifest = manifests.parse(data)
    assert (manifest.target, manifest.version, manifest.commit_time) == ("macos-arm64", VERSION, COMMITTED)
    by_path = {entry.path: entry for entry in manifest.files}
    on_disk = sorted(
        path.relative_to(version_dir).as_posix() for path in version_dir.rglob("*")
        if (path.is_file() or path.is_symlink()) and path.name not in ("MANIFEST.json", "MANIFEST.sig")
    )
    assert sorted(by_path) == on_disk
    assert by_path["runtime/python/bin/python3"].link == "python3.11"
    assert by_path["runtime/python/bin/python3.11"].mode == 0o755
    assert by_path["VERSION"].sha256 == hashlib.sha256((VERSION + "\n").encode()).hexdigest()
    assert [entry.path for entry in manifest.outside] == ["NavelStar.command", "使用说明.txt"]
    assert manifest.outside[0].mode == 0o755
    assert manifests.verify_signature(data, (version_dir / "MANIFEST.sig").read_bytes(), [ed25519.public_key(SECRET)])
    assert not manifests.verify_signature(data, (version_dir / "MANIFEST.sig").read_bytes(), [ed25519.public_key(OTHER)])


@pytest.mark.skipif(sys.platform == "win32", reason="造符号链接要权限；Mac 包在 Mac 上拼")
@pytest.mark.parametrize("dropped", ["NavelStar.command", f"{V}/runtime/python/bin/python3.11"])
def test_the_self_check_rejects_a_mac_zip_that_lost_an_executable_bit(tmp_path: Path, dropped: str) -> None:
    staged = _stage(tmp_path, "macos-arm64")
    staged.modes[dropped] = stat.S_IFREG | 0o644
    out = _zip(tmp_path, staged, "macos-arm64")
    with pytest.raises(build.BuildError, match="0755|可执行"):
        build.check_zip(out, build.TARGETS["macos-arm64"], _launcher_bytes("macos-arm64"))


def test_the_self_check_rejects_a_windows_zip_whose_bat_lost_its_crlf(tmp_path: Path) -> None:
    raw = _launcher_bytes("windows-x64")
    assert b"\r\n" in raw
    staged = _stage(tmp_path, "windows-x64", launcher=raw.replace(b"\r\n", b"\n"))
    out = _zip(tmp_path, staged, "windows-x64")
    with pytest.raises(build.BuildError, match="字节不一样"):
        build.check_zip(out, build.TARGETS["windows-x64"], raw)


def test_a_good_windows_zip_passes_and_its_current_is_crlf(tmp_path: Path) -> None:
    out = _zip(tmp_path, _stage(tmp_path, "windows-x64"), "windows-x64")
    build.check_zip(out, build.TARGETS["windows-x64"], _launcher_bytes("windows-x64"), _signing().keys_text)
    with zipfile.ZipFile(out) as zf:
        assert zf.read("NavelStar/versions/current") == VERSION.encode() + b"\r\n"


def test_the_self_check_rejects_a_windows_current_without_crlf(tmp_path: Path) -> None:
    staged = _stage(tmp_path, "windows-x64")
    (staged.root / "versions" / "current").write_bytes(VERSION.encode() + b"\n")
    out = _zip(tmp_path, staged, "windows-x64")
    with pytest.raises(build.BuildError, match="versions/current 不是 CRLF"):
        build.check_zip(out, build.TARGETS["windows-x64"], _launcher_bytes("windows-x64"))


@pytest.mark.skipif(sys.platform == "win32", reason="造符号链接要权限；Mac 包在 Mac 上拼")
@pytest.mark.parametrize(
    ("spoil", "message"),
    [
        (lambda top: (top / V / "app" / "web" / "index.html").write_text("<!doctype html><!-- 改过 -->", encoding="utf-8"),
         "照升级时核包那一套没核过：文件和清单对不上"),
        (lambda top: (top / V / "MANIFEST.sig").write_bytes(manifests.sign(OTHER, (top / V / "MANIFEST.json").read_bytes())),
         "照升级时核包那一套没核过：.*签名对不上"),
        (lambda top: (top / V / "app" / "web" / "extra.js").write_text("", encoding="utf-8"), "多了清单上没有的文件"),
        (lambda top: (top / "versions" / "20261001-1111111").mkdir() or (top / "versions" / "20261001-1111111" / "VERSION").write_text(""),
         "版本文件夹不止一个"),
        (lambda top: (top / "data").mkdir() or (top / "data" / "settings.json").write_text("{}"), "包里带了 data/"),
        (lambda top: (top / "update").rmdir(), "缺空文件夹 NavelStar/update/"),
        (lambda top: (top / "versions" / "current").unlink(), "缺 NavelStar/versions/current"),
        (lambda top: (top / V / "app" / "backend" / "updater.py").unlink(), f"缺 NavelStar/{V}/app/backend/updater.py"),
    ],
    ids=["改了一个文件", "别的钥匙签的", "多一个文件", "两个版本文件夹", "带了 data", "没有 update", "没有 current", "没有 updater"],
)
def test_the_self_check_rejects_a_zip_the_updater_would_refuse(tmp_path: Path, spoil: Any, message: str) -> None:
    staged = _stage(tmp_path, "macos-arm64")
    spoil(staged.root)
    out = _zip(tmp_path, staged, "macos-arm64")
    with pytest.raises(build.BuildError, match=message):
        build.check_zip(out, build.TARGETS["macos-arm64"], _launcher_bytes("macos-arm64"))


@pytest.mark.skipif(sys.platform == "win32", reason="造符号链接要权限；Mac 包在 Mac 上拼")
def test_the_self_check_wants_the_public_keys_this_build_signed_with(tmp_path: Path) -> None:
    out = _zip(tmp_path, _stage(tmp_path, "macos-arm64"), "macos-arm64")
    with pytest.raises(build.BuildError, match="不是这一次签名用的那一份公钥清单"):
        build.check_zip(out, build.TARGETS["macos-arm64"], _launcher_bytes("macos-arm64"), _signing(OTHER).keys_text)


# --------------------------------------------------------------------------- 签名二选一

def test_the_official_public_key_file_holds_the_one_key_control_generated() -> None:
    assert manifests.read_keys(build.OFFICIAL_KEY.read_text(encoding="utf-8")) == [
        bytes.fromhex("09f3f02670186ed6c3b5f1c1fc373a79acd07af2ca9f2fc8c90ab838fe39f76e")
    ]
    assert manifests.read_keys(build.official_keys_text()) == manifests.read_keys(build.OFFICIAL_KEY.read_text(encoding="utf-8"))


def test_building_without_saying_how_to_sign_is_refused(capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(build, "build_web", lambda **_kwargs: pytest.fail("不签就不该走到构建前端"))
    assert build.main(["--target", "macos-arm64"]) == 1
    err = capsys.readouterr().err
    assert "--sign-key" in err and "--test-signing" in err


def test_a_private_key_that_is_not_the_official_one_is_refused(tmp_path: Path) -> None:
    key_file = tmp_path / "not-official.key"
    key_file.write_text(SECRET.hex() + "\n", encoding="ascii")
    with pytest.raises(build.BuildError, match="对不上 packaging/update-signing.pub"):
        build.official_signing(key_file)


def test_the_private_key_file_formats_that_are_read(tmp_path: Path) -> None:
    public = ed25519.public_key(SECRET)
    pem = (
        "-----BEGIN PRIVATE KEY-----\n"
        + base64.b64encode(bytes.fromhex("302e020100300506032b657004220420") + SECRET).decode()
        + "\n-----END PRIVATE KEY-----\n"
    )
    for raw in (SECRET, SECRET + public, SECRET.hex().encode(), (SECRET + public).hex().encode() + b"\n", pem.encode()):
        assert build.read_secret(raw) == SECRET
    for broken in (b"", SECRET[:31], SECRET + OTHER, b"-----BEGIN PRIVATE KEY-----\n!!!\n-----END PRIVATE KEY-----\n"):
        with pytest.raises(build.BuildError) as raised:
            build.read_secret(broken)
        assert SECRET.hex() not in str(raised.value)


def test_a_test_key_file_is_made_once_kept_private_and_reused(tmp_path: Path) -> None:
    key_file = tmp_path / "keys" / "test.key"
    first = build.test_signing(key_file)
    assert stat.S_IMODE(key_file.stat().st_mode) == 0o600 or sys.platform == "win32"
    again = build.test_signing(key_file)
    assert again.public == first.public and again.kind == "测试"
    assert manifests.read_keys(first.keys_text) == [first.public]
    assert build.test_signing(None).public != first.public, "不给钥匙文件：每一次现生成一把"
    assert first.public not in manifests.read_keys(build.official_keys_text())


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
    staged = _stage(tmp_path, "macos-arm64")
    dropped = next(name for name in build.builtin_skill_files() if PurePosixPath(name).name == "SKILL.md")
    (staged.root / V / "app" / "backend" / "builtin_skills" / dropped).unlink()
    out = _zip(tmp_path, staged, "macos-arm64")
    with pytest.raises(build.BuildError, match=f"缺内置技能的文件 backend/builtin_skills/{dropped}"):
        build.check_zip(out, build.TARGETS["macos-arm64"], _launcher_bytes("macos-arm64"))


@pytest.mark.skipif(sys.platform == "win32", reason="造符号链接要权限；Mac 包在 Mac 上拼")
@pytest.mark.parametrize("seed", ["sample_work.json", "sample_book.json"])
def test_the_self_check_rejects_a_zip_without_the_sample_book_seed(tmp_path: Path, seed: str) -> None:
    # 书架上「打开示例书」造书用的种子（EXP-BATCH46 第 2 条；CHAPTERSTATE 第 3 节起书架上用 sample_book.json，命令行照旧 sample_work.json）：
    # 包里没有它，那颗按钮一点就 500。
    staged = _stage(tmp_path, "macos-arm64")
    (staged.root / V / "app" / "backend" / "seed" / seed).unlink()
    out = _zip(tmp_path, staged, "macos-arm64")
    with pytest.raises(build.BuildError, match=f"缺 NavelStar/versions/[^/]+/app/backend/seed/{seed}"):
        build.check_zip(out, build.TARGETS["macos-arm64"], _launcher_bytes("macos-arm64"))


# --------------------------------------------------------------------------- 更新说明（EXP-BATCH46 第 2 条，作者 12-08 批）
# 出包时这一版的 CHANGELOG.md 在签名之前进包（``versions/<版本>/CHANGELOG.md``），程序里「关于」、升级提示的「看看改了什么」读它。

NOTES = "# 这一版\n\n- 书架上可以**打开示例书**了\n- 设置里多了「关于」\n".encode()


def _fake_runtime(target: Any, archive: Path, runtime_dir: Path, staged: Any) -> None:
    """代替 ``build.unpack_runtime``：不下载、不解 tar，摆一份和 ``_stage`` 一样的假 Mac 运行时（可执行的 python3.11 + 指向它的 python3）。"""
    base = runtime_dir.relative_to(staged.root).as_posix()
    bin_dir = runtime_dir / "python" / "bin"
    bin_dir.mkdir(parents=True)
    (bin_dir / "python3.11").write_bytes(b"\xcf\xfa\xed\xfe fake mach-o")
    (bin_dir / "python3").symlink_to("python3.11")
    staged.modes[f"{base}/python/bin/python3.11"] = stat.S_IFREG | 0o755
    staged.modes[f"{base}/python/bin/python3"] = stat.S_IFLNK | 0o777
    staged.links[f"{base}/python/bin/python3"] = "python3.11"


@pytest.mark.skipif(sys.platform == "win32", reason="造符号链接要权限；Mac 包在 Mac 上拼")
@pytest.mark.parametrize("notes", [NOTES, None], ids=["with-changelog", "test-build-without"])
def test_build_puts_the_changelog_into_the_version_folder_before_signing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, notes: bytes | None,
) -> None:
    """走真的 ``build.build``（``stage`` → 写清单、签名 → 打 zip → 自查），只把下载运行时、装依赖换成假的：说明在清单里、签名核得过；
    测试包不给说明，包里就没有这个文件。"""
    monkeypatch.setattr(build, "BUILD", tmp_path / "build")
    monkeypatch.setattr(build, "DIST", tmp_path / "dist")
    monkeypatch.setattr(build, "fetch", lambda _runtime: tmp_path / "runtime.tar.gz")
    monkeypatch.setattr(build, "unpack_runtime", _fake_runtime)
    monkeypatch.setattr(build, "install_dependencies", lambda _target, site: site.mkdir(parents=True, exist_ok=True))
    monkeypatch.delenv("GITHUB_OUTPUT", raising=False)  # CI 上别往流水线的输出文件里写这个假包
    web = tmp_path / "web"
    web.mkdir()
    (web / "index.html").write_text("<!doctype html>", encoding="utf-8")

    out = build.build(build.TARGETS["macos-arm64"], web, VERSION, COMMITTED, _signing(), notes)

    notes_name = f"NavelStar/{V}/CHANGELOG.md"
    with zipfile.ZipFile(out) as zf:
        names = set(zf.namelist())
        shipped = zf.read(notes_name) if notes_name in names else None
        manifest = manifests.parse(zf.read(f"NavelStar/{V}/MANIFEST.json"))
    listed = {entry.path: entry for entry in manifest.files}
    if notes is None:
        assert shipped is None and "CHANGELOG.md" not in listed
        return
    assert shipped == notes
    assert listed["CHANGELOG.md"].sha256 == hashlib.sha256(notes).hexdigest()
    # 升级时核包那一套：说明是签过名的清单里的一个文件（拼完再往 zip 里塞的不在清单里，这里就不认）。
    manifests.inspect_zip(out, keys=[ed25519.public_key(SECRET)], target="macos-arm64")


@pytest.mark.skipif(sys.platform == "win32", reason="造符号链接要权限；Mac 包在 Mac 上拼")
def test_the_self_check_wants_the_changelog_it_was_given_byte_for_byte(tmp_path: Path) -> None:
    target = build.TARGETS["macos-arm64"]
    launcher, keys = _launcher_bytes("macos-arm64"), _signing().keys_text
    good = _zip(tmp_path / "good", _stage(tmp_path / "good", "macos-arm64", changelog=NOTES), "macos-arm64")
    build.check_zip(good, target, launcher, keys, NOTES)
    missing = _zip(tmp_path / "missing", _stage(tmp_path / "missing", "macos-arm64"), "macos-arm64")
    with pytest.raises(build.BuildError, match="缺 NavelStar/versions/[^/]+/CHANGELOG.md"):
        build.check_zip(missing, target, launcher, keys, NOTES)
    other = _zip(tmp_path / "other", _stage(tmp_path / "other", "macos-arm64", changelog=b"# old\n"), "macos-arm64")
    with pytest.raises(build.BuildError, match="和 --changelog 给的那一份不一样"):
        build.check_zip(other, target, launcher, keys, NOTES)


def test_an_official_build_without_a_changelog_is_refused_before_the_key_is_read(
    tmp_path: Path, capsys: pytest.CaptureFixture[str], monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(build, "official_signing", lambda _path: pytest.fail("没给更新说明就不该去读私钥"))
    monkeypatch.setattr(build, "build_web", lambda **_kwargs: pytest.fail("没给更新说明就不该走到构建前端"))
    assert build.main(["--target", "macos-arm64", "--sign-key", str(tmp_path / "any.key")]) == 1
    err = capsys.readouterr().err
    assert "正式包要带这一版的更新说明" in err and "--changelog" in err


@pytest.mark.parametrize(
    ("raw", "message"),
    [(b"", "是空的"), (b" \n\t\n", "是空的"), ("# 这一版\n\n- 待填\n".encode(), "待填"), (b"\xff\xfe#", "不是 UTF-8")],
    ids=["empty", "blank", "unfinished", "not-utf8"],
)
def test_a_changelog_that_is_blank_unfinished_or_not_utf8_is_refused(tmp_path: Path, raw: bytes, message: str) -> None:
    notes = tmp_path / "CHANGELOG.md"
    notes.write_bytes(raw)
    with pytest.raises(build.BuildError, match=message):
        build.read_changelog(notes)


def test_a_changelog_that_is_not_there_is_refused(tmp_path: Path) -> None:
    with pytest.raises(build.BuildError, match="读不到更新说明"):
        build.read_changelog(tmp_path / "CHANGELOG.md")
    (tmp_path / "CHANGELOG.md").write_bytes(NOTES)
    assert build.read_changelog(tmp_path / "CHANGELOG.md") == NOTES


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
