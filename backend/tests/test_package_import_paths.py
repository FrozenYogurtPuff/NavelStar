"""作品包导入的解包路径（单子 EXP-SEC1 第二项）：条目名先全部过一遍再写、`/` 和 `\\` 都算分隔符，写之前再核一次落点。

~~`Path(member.filename).is_absolute()` + `".." in parts`~~：跟着平台走。Mac 上放过去的 `\\x`、`C:x`、`a\\..\\..\\x`，到了 Windows
分别是 `D:\\x`、`C:x`、`..` 生效，逃出解包的目录；而且是边解边判，前面的条目已经写下去了才轮到后面那条坏的；书里还先打了导入前的点。
条目名用 `ZipInfo.filename` 直接写进去，不经 `writestr` 的换分隔符：Windows CI 上也是这几个字节。
"""

from __future__ import annotations

import io
import sqlite3
import tempfile
import zipfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend import daily_words, package_transfer
from backend.app import create_app
from backend.history import create_version, ensure_session_snapshot, list_versions
from backend.package_transfer import _extract_zip_safely, import_package
from backend.storage import PackageError, closed_after, seed_package

ESCAPING_NAMES = ["\\x", "C:x", "a\\..\\..\\x", "/x", "../x", "a/../../x"]
_IDS = ["backslash-root", "drive-relative", "backslash-dotdot", "slash-root", "dotdot", "nested-dotdot"]


def _zip(entries: list[tuple[str, bytes]]) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for name, content in entries:
            info = zipfile.ZipInfo("placeholder")
            info.filename = name
            archive.writestr(info, content)
    with zipfile.ZipFile(io.BytesIO(buffer.getvalue())) as check:
        assert [member.orig_filename for member in check.infolist()] == [name for name, _ in entries]
    return buffer.getvalue()


def _files(root: Path) -> dict[str, bytes]:
    return {path.relative_to(root).as_posix(): path.read_bytes() for path in sorted(root.rglob("*")) if path.is_file()}


def _title(package: Path) -> str:
    with closed_after(sqlite3.connect(package / "work.sqlite3")) as connection:
        return str(connection.execute("SELECT title FROM work WHERE id=1").fetchone()[0])


@pytest.fixture
def scratch(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """导入的暂存目录落在 tmp_path 里：旧判法放过去的条目写到哪儿都看得见、也不落到系统临时目录。"""
    root = tmp_path / "临时"
    root.mkdir()
    monkeypatch.setattr(tempfile, "tempdir", str(root))
    return root


@pytest.mark.parametrize("name", ESCAPING_NAMES, ids=_IDS)
def test_an_entry_name_that_escapes_on_some_platform_is_refused_and_nothing_is_extracted(tmp_path: Path, name: str) -> None:
    artifact = tmp_path / "upload.zip"
    artifact.write_bytes(_zip([(name, b"must not land")]))
    destination = tmp_path / "box" / "contents"
    destination.mkdir(parents=True)
    with pytest.raises(PackageError, match="导入产物包含非法路径"):
        _extract_zip_safely(artifact, destination)
    assert _files(tmp_path / "box") == {}
    assert not (tmp_path / "x").exists()


@pytest.mark.parametrize("name", ESCAPING_NAMES, ids=_IDS)
def test_importing_a_package_with_an_escaping_entry_leaves_the_book_exactly_as_it_was(
    tmp_path: Path, scratch: Path, name: str,
) -> None:
    source = tmp_path / "source.navelstar"
    target = tmp_path / "target.navelstar"
    seed_package(source)
    seed_package(target)
    # 否则包除了这一条都是好的：旧判法下 Mac 上就整本换掉。
    payload = _zip([(name, b"must not land"), ("work.sqlite3", (source / "work.sqlite3").read_bytes())])
    # 当天第一次改动前那一份（`history_write_guard`，同所有写）先打掉：要比的是导入这一下有没有往书里写。
    ensure_session_snapshot(target)
    # 今天写了多少字的起点同是「当天第一次改书之前」那一下记的（`daily_words.ensure_today`，CHAPTERSTATE 第 2 节）：一起先记掉。
    daily_words.ensure_today(target)
    before_points = [row["id"] for row in list_versions(target) if row["source"] == "before-import"]
    before_files = _files(target)

    response = TestClient(create_app(target)).post("/packages/import", content=payload, headers={"content-type": "application/zip"})

    assert response.status_code == 422
    assert response.json() == {"error": "invalid_package", "detail": "导入产物包含非法路径"}
    assert [row["id"] for row in list_versions(target) if row["source"] == "before-import"] == before_points
    assert sorted(tmp_path.glob("target.navelstar_backup-*")) == []
    assert _files(target) == before_files
    assert list(scratch.iterdir()) == []


def test_a_bad_entry_after_a_good_one_refuses_the_whole_package_before_writing_the_good_one(tmp_path: Path) -> None:
    """钉的是「先过一遍再写」：边解边判的话，排在前面的那一条已经写下去了。坏的那条用 `../x`，新旧判法都拒，红只看先后。"""
    artifact = tmp_path / "upload.zip"
    artifact.write_bytes(_zip([("history/good.sqlite3", b"written first"), ("../x", b"bad")]))
    destination = tmp_path / "contents"
    destination.mkdir()
    with pytest.raises(PackageError, match="导入产物包含非法路径"):
        _extract_zip_safely(artifact, destination)
    assert _files(destination) == {}


def test_the_landing_check_refuses_an_escape_even_if_the_name_pass_lets_it_through(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    """名单那一遍挡在前面，不把它换成全放行，落点那一道永远红不了。"""
    monkeypatch.setattr(package_transfer, "_member_parts", lambda name: name.replace("\\", "/").split("/"))
    artifact = tmp_path / "upload.zip"
    artifact.write_bytes(_zip([("../x", b"must not land")]))
    destination = tmp_path / "box" / "contents"
    destination.mkdir(parents=True)
    with pytest.raises(PackageError, match="导入产物包含非法路径"):
        _extract_zip_safely(artifact, destination)
    assert not (tmp_path / "box" / "x").exists()
    assert _files(tmp_path / "box") == {}


def test_a_package_with_folders_and_dot_segments_still_imports(tmp_path: Path, scratch: Path) -> None:
    source = tmp_path / "source.navelstar"
    target = tmp_path / "target.navelstar"
    seed_package(source)
    seed_package(target)
    with closed_after(sqlite3.connect(source / "work.sqlite3")) as connection:
        connection.execute("UPDATE work SET title = '导入的新书' WHERE id = 1")
        connection.commit()
    version = create_version(source, label="跟着包走的那一份")
    with TestClient(create_app(source)) as client:
        exported = client.get("/packages/export").content
    with zipfile.ZipFile(io.BytesIO(exported)) as archive:
        entries = {name: archive.read(name) for name in archive.namelist()}
    assert f"history/{version['id']}.sqlite3" in entries
    # 显式的目录条目、`./` 开头、`history//x` 的空段，都照常解到原位。
    rebuilt = [("history/", b""), ("./work.sqlite3", entries.pop("work.sqlite3"))]
    rebuilt += [(name.replace("history/", "history//", 1), content) for name, content in entries.items()]

    assert import_package(target, _zip(rebuilt)) == {"imported": True, "modelSettings": None}  # 单 34：包里没带模型设置是 null
    assert _title(target) == "导入的新书"
    assert (target / "history" / f"{version['id']}.sqlite3").is_file()
    assert version["id"] in {row["id"] for row in list_versions(target)}
    assert list(scratch.iterdir()) == []
