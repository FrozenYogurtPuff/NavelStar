"""Export and import helpers for complete ``.navelstar`` packages."""

from __future__ import annotations

import os
import shutil
import sqlite3
import tempfile
import zipfile
from collections.abc import Callable
from pathlib import Path
from shutil import copyfileobj
from typing import Any

from .history import before_import
from .storage import PackageError, package_db_path

_SQLITE_ASSETS = ("work.sqlite3", "collab.sqlite3", "history/index.sqlite3")


def _vacuum_into(source: Path, destination: Path) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(source)
    try:
        connection.execute("VACUUM INTO ?", (str(destination),))
    finally:
        connection.close()


def export_package(package: str | Path) -> Path:
    """Create a zip artifact containing all portable package assets.

    SQLite assets are snapshotted with ``VACUUM INTO`` so committed WAL content
    is included. ``derived/`` is intentionally omitted because it is rebuildable.
    The returned temporary file is owned by the caller.
    """
    root = package_db_path(package).parent
    descriptor, artifact_name = tempfile.mkstemp(prefix="navelstar-export-", suffix=".zip")
    os.close(descriptor)
    artifact = Path(artifact_name)
    try:
        with tempfile.TemporaryDirectory(prefix="navelstar-export-assets-") as staging_name:
            staging = Path(staging_name)
            for relative in _SQLITE_ASSETS:
                source = root / relative
                if source.is_file():
                    _vacuum_into(source, staging / relative)
            history_dir = root / "history"
            if history_dir.is_dir():
                for source in history_dir.glob("*.sqlite3"):
                    if source.name == "index.sqlite3":
                        continue
                    destination = staging / "history" / source.name
                    destination.parent.mkdir(parents=True, exist_ok=True)
                    destination.write_bytes(source.read_bytes())
            with zipfile.ZipFile(artifact, "w", compression=zipfile.ZIP_DEFLATED) as archive:
                for source in staging.rglob("*"):
                    if source.is_file():
                        archive.write(source, source.relative_to(staging).as_posix())
        return artifact
    except BaseException:
        artifact.unlink(missing_ok=True)
        raise


def _validate_import_staging(staging: Path) -> None:
    work = staging / "work.sqlite3"
    if not work.is_file():
        raise PackageError("导入产物缺少 work.sqlite3")
    try:
        with sqlite3.connect(work) as connection:
            valid = connection.execute("PRAGMA integrity_check").fetchone()
    except sqlite3.Error as exc:
        raise PackageError("导入产物中的 work.sqlite3 无法打开") from exc
    if valid != ("ok",):
        raise PackageError("导入产物中的 work.sqlite3 校验失败")
    for relative in ("collab.sqlite3", "history/index.sqlite3"):
        candidate = staging / relative
        if candidate.is_file():
            try:
                with sqlite3.connect(candidate) as connection:
                    valid = connection.execute("PRAGMA integrity_check").fetchone()
            except sqlite3.Error as exc:
                raise PackageError(f"导入产物中的 {relative} 无法打开") from exc
            if valid != ("ok",):
                raise PackageError(f"导入产物中的 {relative} 校验失败")


def _extract_zip_safely(artifact: Path, destination: Path) -> None:
    try:
        with zipfile.ZipFile(artifact) as archive:
            for member in archive.infolist():
                relative = Path(member.filename)
                if relative.is_absolute() or ".." in relative.parts:
                    raise PackageError("导入产物包含非法路径")
                target = destination / relative
                if member.is_dir():
                    target.mkdir(parents=True, exist_ok=True)
                    continue
                target.parent.mkdir(parents=True, exist_ok=True)
                with archive.open(member) as source, target.open("wb") as sink:
                    copyfileobj(source, sink)
    except zipfile.BadZipFile as exc:
        raise PackageError("导入产物不是合法 zip") from exc
    except OSError as exc:
        raise PackageError("导入产物无法解包") from exc


def _portable_import_files(contents: Path) -> dict[str, Path]:
    files: dict[str, Path] = {}
    for relative in _SQLITE_ASSETS:
        candidate = contents / relative
        if candidate.is_file():
            files[relative] = candidate
    history = contents / "history"
    if history.is_dir():
        for candidate in history.glob("*.sqlite3"):
            if candidate.name != "index.sqlite3" and candidate.is_file():
                files[f"history/{candidate.name}"] = candidate
    return files


def _replace_portable_files(root: Path, incoming: dict[str, Path]) -> None:
    existing: dict[str, bytes] = {}
    desired = set(incoming)
    for relative in set(_SQLITE_ASSETS) | {
        path.relative_to(root).as_posix()
        for path in (root / "history").glob("*.sqlite3")
    }:
        candidate = root / relative
        if candidate.is_file():
            existing[relative] = candidate.read_bytes()

    changed: list[str] = []
    try:
        for relative, source in incoming.items():
            destination = root / relative
            destination.parent.mkdir(parents=True, exist_ok=True)
            os.replace(source, destination)
            changed.append(relative)
            for suffix in ("-wal", "-shm"):
                sidecar = Path(f"{destination}{suffix}")
                sidecar.unlink(missing_ok=True)

        for relative in set(existing) - desired:
            (root / relative).unlink(missing_ok=True)
    except OSError as exc:
        for relative in changed:
            (root / relative).unlink(missing_ok=True)
        for relative, data in existing.items():
            destination = root / relative
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_bytes(data)
        raise PackageError("导入产物覆盖失败") from exc


def import_package(
    package: str | Path,
    payload: bytes,
    *,
    before_import_hook: Callable[[str | Path], dict[str, Any]] = before_import,
) -> dict[str, Any]:
    """Record ``before_import`` first, then validate and replace portable assets."""
    root = package_db_path(package).parent
    before_import_hook(package)
    try:
        with tempfile.TemporaryDirectory(prefix="navelstar-import-") as staging_name:
            staging = Path(staging_name)
            artifact = staging / "upload.zip"
            artifact.write_bytes(payload)
            contents = staging / "contents"
            _extract_zip_safely(artifact, contents)
            _validate_import_staging(contents)
            _replace_portable_files(root, _portable_import_files(contents))
            derived = root / "derived"
            if derived.is_dir():
                shutil.rmtree(derived)
            return {"imported": True}
    except PackageError:
        raise
    except OSError as exc:
        raise PackageError("导入产物覆盖失败") from exc


__all__ = ["PackageError", "export_package", "import_package"]
