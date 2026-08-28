"""Linear history snapshots for a NavelStar package.

Edits are always persisted by the normal write paths.  This module only adds
recoverable points at selected event boundaries; it is not an edit-saving
mechanism.  The history index is deliberately outside every work snapshot.
"""
from __future__ import annotations

import secrets
import shutil
import sqlite3
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any

from .storage import DERIVED_DIRNAME, NotFoundError, PackageError, package_db_path

HISTORY_DIRNAME = "history"
INDEX_FILENAME = "index.sqlite3"
AUTOMATIC_SOURCES = {"before-apply", "before-import", "before-restore", "session"}
SOURCES = AUTOMATIC_SOURCES | {"manual"}


class HistoryError(PackageError):
    """Invalid history request or damaged history store."""


def _history_dir(package: str | Path) -> Path:
    root = package_db_path(package).parent / HISTORY_DIRNAME
    root.mkdir(exist_ok=True)
    return root


def _index(package: str | Path) -> sqlite3.Connection:
    path = _history_dir(package) / INDEX_FILENAME
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    conn.execute(
        """CREATE TABLE IF NOT EXISTS version (
          id TEXT PRIMARY KEY, created_at TEXT NOT NULL, label TEXT NOT NULL,
          source TEXT NOT NULL CHECK(source IN ('manual','before-apply',
            'before-import','before-restore','session'))
        )"""
    )
    conn.commit()
    return conn


def _timestamp(value: datetime | None = None) -> datetime:
    return (value or datetime.now(UTC)).astimezone(UTC)


def _new_id() -> str:
    return datetime.now(UTC).strftime("%Y%m%d%H%M%S") + secrets.token_hex(8)


def _cleanup(conn: sqlite3.Connection, now: datetime) -> None:
    """Keep manual rows, recent automatic rows, daily and weekly sentinels."""
    rows = conn.execute(
        "SELECT id, created_at, source FROM version WHERE source <> 'manual' ORDER BY created_at DESC"
    ).fetchall()
    keep: set[str] = set()
    daily: dict[str, str] = {}
    weekly: dict[str, str] = {}
    for row in rows:
        try:
            created = datetime.fromisoformat(row[1]).astimezone(UTC)
        except ValueError:
            continue
        age = now - created
        if age <= timedelta(days=7):
            keep.add(row[0])
        elif age <= timedelta(days=30):
            key = created.date().isoformat()
            daily.setdefault(key, row[0])
        else:
            iso = created.isocalendar()
            key = f"{iso.year}-{iso.week}"
            weekly.setdefault(key, row[0])
    keep.update(daily.values())
    keep.update(weekly.values())
    if keep:
        marks = ",".join("?" for _ in keep)
        conn.execute(
            f"DELETE FROM version WHERE source <> 'manual' AND id NOT IN ({marks})",
            tuple(keep),
        )
    elif rows:
        conn.execute("DELETE FROM version WHERE source <> 'manual'")


def create_version(
    package: str | Path,
    *,
    label: str = "",
    source: str = "manual",
    created_at: datetime | None = None,
) -> dict[str, str]:
    """Create a consistent SQLite snapshot using VACUUM INTO, never a copy."""
    if source not in SOURCES:
        raise HistoryError(f"unknown history source: {source}")
    if source == "manual" and not label.strip():
        raise HistoryError("manual history label is required")
    db = package_db_path(package)
    stamp = _timestamp(created_at)
    version_id = _new_id()
    history = _history_dir(package)
    output = history / f"{version_id}.sqlite3"
    source_conn = sqlite3.connect(db)
    try:
        # VACUUM INTO sees committed content in WAL, unlike shutil.copy(db).
        source_conn.execute("VACUUM INTO ?", (str(output),))
    finally:
        source_conn.close()
    conn = _index(package)
    try:
        conn.execute(
            "INSERT INTO version(id, created_at, label, source) VALUES (?, ?, ?, ?)",
            (version_id, stamp.isoformat().replace("+00:00", "Z"), label, source),
        )
        # Retention is evaluated against the newest stored edit time, which
        # keeps deterministic historical imports from making newer rows look
        # like future data during a batch cleanup.
        newest = conn.execute("SELECT max(created_at) FROM version").fetchone()[0]
        cleanup_at = _timestamp(datetime.fromisoformat(newest)) if newest else stamp
        _cleanup(conn, cleanup_at)
        conn.commit()
    except Exception:
        conn.rollback()
        output.unlink(missing_ok=True)
        raise
    finally:
        conn.close()
    return {"id": version_id, "createdAt": stamp.isoformat().replace("+00:00", "Z"), "label": label, "source": source}


def list_versions(package: str | Path) -> list[dict[str, str]]:
    conn = _index(package)
    try:
        rows = conn.execute(
            "SELECT id, created_at, label, source FROM version ORDER BY created_at DESC"
        ).fetchall()
        return [{"id": r[0], "createdAt": r[1], "label": r[2], "source": r[3]} for r in rows]
    finally:
        conn.close()


def restore_version(package: str | Path, version_id: str) -> dict[str, Any]:
    """Save before restoring, then replace only work.sqlite3 and clear derived."""
    conn = _index(package)
    try:
        row = conn.execute("SELECT id FROM version WHERE id = ?", (version_id,)).fetchone()
    finally:
        conn.close()
    if row is None:
        raise NotFoundError(f"history version does not exist: {version_id}")
    snapshot = _history_dir(package) / f"{version_id}.sqlite3"
    if not snapshot.is_file():
        raise NotFoundError(f"history snapshot is missing: {version_id}")
    # This must complete before touching the authoritative database.
    before = create_version(package, source="before-restore", label="还原前")
    db = package_db_path(package)
    replacement = db.with_name(f".{db.name}.{secrets.token_hex(8)}.tmp")
    try:
        shutil.copyfile(snapshot, replacement)
        replacement.replace(db)
        for sidecar in (Path(f"{db}-wal"), Path(f"{db}-shm")):
            sidecar.unlink(missing_ok=True)
        shutil.rmtree(db.parent / DERIVED_DIRNAME, ignore_errors=True)
        (db.parent / DERIVED_DIRNAME).mkdir(exist_ok=True)
    except Exception:
        replacement.unlink(missing_ok=True)
        raise
    restored_conn = sqlite3.connect(db)
    try:
        revision = int(restored_conn.execute("SELECT revision FROM work WHERE id=1").fetchone()[0])
    finally:
        restored_conn.close()
    return {"revision": revision, "beforeRestoreId": before["id"]}


def ensure_session_snapshot(package: str | Path, *, now: datetime | None = None) -> dict[str, str] | None:
    """Create at most one session snapshot per UTC day."""
    stamp = _timestamp(now)
    rows = list_versions(package)
    for row in rows:
        if row["source"] == "session" and row["createdAt"][:10] == stamp.date().isoformat():
            return None
    return create_version(package, source="session", label="会话开始前", created_at=stamp)


def before_apply(package: str | Path) -> dict[str, str]:
    return create_version(package, source="before-apply", label="应用变更前")


def before_import(package: str | Path) -> dict[str, str]:
    return create_version(package, source="before-import", label="导入前")


def before_restore(package: str | Path) -> dict[str, Any]:
    return create_version(package, source="before-restore", label="还原前")
