"""Export and import helpers for complete ``.navelstar`` packages.

Import validates the staged archive before moving the old package aside as a
filesystem backup. The validated portable assets become the new live package;
the old package's settings file is copied forward, while history and derived
files remain with the backup or are rebuilt respectively.
"""

from __future__ import annotations

import os
import shutil
import sqlite3
import tempfile
import zipfile
from collections.abc import Callable
from datetime import datetime
from pathlib import Path
from shutil import copyfileobj
from typing import Any

from .history import before_import
from .settings import write_file_atomically
from .storage import PackageError, closed_after, make_wal, package_db_path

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
        with closed_after(sqlite3.connect(work)) as connection:
            valid = connection.execute("PRAGMA integrity_check").fetchone()
    except sqlite3.Error as exc:
        raise PackageError("导入产物中的 work.sqlite3 无法打开") from exc
    if valid != ("ok",):
        raise PackageError("导入产物中的 work.sqlite3 校验失败")
    for relative in ("collab.sqlite3", "history/index.sqlite3"):
        candidate = staging / relative
        if candidate.is_file():
            try:
                with closed_after(sqlite3.connect(candidate)) as connection:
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


def _repair_dangling_card_existence_bounds(staging: Path) -> int:
    """Clear card bounds that refer to no imported time point.

    The concept/relation × exists_from/exists_until four cells are pinned by T16/T15.
    """
    work = staging / "work.sqlite3"
    repaired = 0
    with closed_after(sqlite3.connect(work)) as connection:
        for table in ("concept", "relation"):
            for column in ("exists_from", "exists_until"):
                cursor = connection.execute(
                    f"""UPDATE {table} SET {column}=NULL
                        WHERE {column} IS NOT NULL
                          AND NOT EXISTS (
                              SELECT 1 FROM time_node WHERE time_node.id={table}.{column}
                          )"""
                )
                repaired += cursor.rowcount
        connection.commit()
    if repaired:
        import logging

        logging.getLogger(__name__).warning(
            "Cleared %d dangling card existence bounds from imported work", repaired
        )
    return repaired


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


def _backup_path(root: Path) -> Path:
    stamp = datetime.now().astimezone().strftime("%Y%m%d-%H%M%S")
    candidate = root.with_name(f"{root.name}_backup-{stamp}")
    suffix = 2
    while candidate.exists():
        candidate = root.with_name(f"{root.name}_backup-{stamp}-{suffix}")
        suffix += 1
    return candidate


def import_package(
    package: str | Path,
    payload: bytes,
    *,
    before_import_hook: Callable[[str | Path], dict[str, Any]] = before_import,
) -> dict[str, Any]:
    """Save the old package, then replace it with the validated imported package.

    The before-import snapshot is created before staging validation so it travels
    with the old package into its filesystem backup. The live package is rebuilt
    from portable assets only; settings are the one package-local file copied
    forward, while derived data remains solely in the backup.
    """
    root = package_db_path(package).parent
    before_import_hook(package)
    backup: Path | None = None
    try:
        with tempfile.TemporaryDirectory(prefix="navelstar-import-") as staging_name:
            staging = Path(staging_name)
            artifact = staging / "upload.zip"
            artifact.write_bytes(payload)
            contents = staging / "contents"
            _extract_zip_safely(artifact, contents)
            _validate_import_staging(contents)
            _repair_dangling_card_existence_bounds(contents)
            # Export wrote work.sqlite3 with VACUUM INTO (rollback-journal mode); go live already in WAL,
            # same as a restore (`make_wal`).
            make_wal(contents / "work.sqlite3")
            incoming = _portable_import_files(contents)
            backup = _backup_path(root)
            os.rename(root, backup)
            try:
                root.mkdir()
                for relative, source in incoming.items():
                    destination = root / relative
                    destination.parent.mkdir(parents=True, exist_ok=True)
                    # The staging directory may be on another filesystem; move
                    # falls back to copy-and-remove where os.replace would fail.
                    shutil.move(str(source), str(destination))
                old_settings = backup / "settings.json"
                if old_settings.is_file():
                    # This small non-database JSON is deliberately copied as bytes,
                    # keeping the module-wide SQLite export guard precise.  Written the
                    # same atomic way as every other settings save: never half a file.
                    write_file_atomically(root / "settings.json", old_settings.read_bytes())
            except BaseException:
                if root.exists():
                    shutil.rmtree(root)
                os.rename(backup, root)
                backup = None
                raise
            return {"imported": True}
    except PackageError:
        raise
    except OSError as exc:
        raise PackageError("导入产物覆盖失败") from exc


__all__ = ["PackageError", "export_package", "import_package"]
