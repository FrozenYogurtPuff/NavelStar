"""Export and import helpers for complete ``.navelstar`` packages."""

from __future__ import annotations

import os
import sqlite3
import tempfile
import zipfile
from pathlib import Path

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


__all__ = ["PackageError", "export_package"]
