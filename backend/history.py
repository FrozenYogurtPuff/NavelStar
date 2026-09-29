"""Linear history snapshots for a NavelStar package.

Edits are always persisted by the normal write paths.  This module only adds
recoverable points at selected event boundaries; it is not an edit-saving
mechanism.  The history index is deliberately outside every work snapshot.
"""
from __future__ import annotations

import logging
import secrets
import shutil
import sqlite3
import threading
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import Any, Literal, get_args

from .storage import DERIVED_DIRNAME, NotFoundError, PackageError, closed_after, package_db_path
from .text_metrics import manuscript_character_count

RequestableHistorySource = Literal["manual", "before-apply", "before-import", "before-restore", "before-revert", "session"]
# 「删除……前」那一份只由删的那条路自己打（`before_delete_folder`：标签里带着删的是哪个文件夹），`POST /history` 造不出来。
HistorySource = Literal[RequestableHistorySource, "before-delete"]
HISTORY_DIRNAME = "history"
INDEX_FILENAME = "index.sqlite3"
SOURCES = set(get_args(HistorySource))
AUTOMATIC_SOURCES = SOURCES - {"manual"}
SERVER_LABEL_SOURCES = {"before-apply", "before-import", "before-restore", "before-revert"}
# 「删除……前」那一份整整留多久才归 `_cleanup` 管（CONTROL 09-30 定，照 Apple Notes「最近删除」的 30 天）。
BEFORE_DELETE_RETENTION = timedelta(days=30)
_SESSION_LOCK = threading.Lock()
_LOG = logging.getLogger(__name__)


class HistoryError(PackageError):
    """Invalid history request or damaged history store."""


class InvalidSnapshotError(HistoryError):
    """A history file is not a usable work database."""


def _history_dir(package: str | Path) -> Path:
    root = package_db_path(package).parent / HISTORY_DIRNAME
    root.mkdir(exist_ok=True)
    return root


def _source_check_sql() -> str:
    values = ",".join("'" + source.replace("'", "''") + "'" for source in sorted(SOURCES))
    return f"CHECK(source IN ({values}))"


def _create_version_table(conn: sqlite3.Connection) -> None:
    conn.execute(
        f"""CREATE TABLE IF NOT EXISTS version (
          id TEXT PRIMARY KEY, created_at TEXT NOT NULL, label TEXT NOT NULL,
          package_title TEXT NOT NULL DEFAULT '',
          source TEXT NOT NULL {_source_check_sql()}
        )"""
    )


def _source_values_from_schema(sql: str | None) -> set[str]:
    if sql is None or "CHECK(source IN (" not in sql:
        return set()
    fragment = sql.split("CHECK(source IN (", 1)[1].split(")", 1)[0]
    return {value.strip().strip("'") for value in fragment.split(",")}


def _migrate_source_check(conn: sqlite3.Connection) -> None:
    row = conn.execute(
        "SELECT sql FROM sqlite_master WHERE type='table' AND name='version'"
    ).fetchone()
    if _source_values_from_schema(row[0] if row else None) == SOURCES:
        return
    conn.execute("ALTER TABLE version RENAME TO version_before_source_migration")
    _create_version_table(conn)
    conn.execute(
        """INSERT INTO version(id, created_at, label, package_title, source)
           SELECT id, created_at, label, package_title, source
           FROM version_before_source_migration"""
    )
    conn.execute("DROP TABLE version_before_source_migration")


def _index(package: str | Path) -> sqlite3.Connection:
    path = _history_dir(package) / INDEX_FILENAME
    conn = sqlite3.connect(path)
    conn.row_factory = sqlite3.Row
    _create_version_table(conn)
    columns = {row[1] for row in conn.execute("PRAGMA table_info(version)")}
    if "package_title" not in columns:
        conn.execute("ALTER TABLE version ADD COLUMN package_title TEXT NOT NULL DEFAULT ''")
    _migrate_source_check(conn)
    conn.commit()
    return conn


def _timestamp(value: datetime | None = None) -> datetime:
    return (value or datetime.now(UTC)).astimezone(UTC)


def _new_id() -> str:
    return datetime.now(UTC).strftime("%Y%m%d%H%M%S") + secrets.token_hex(8)


def _cleanup(conn: sqlite3.Connection, now: datetime) -> list[str]:
    """Keep manual rows, recent automatic rows, daily and weekly sentinels.

    「删除……前」（`before-delete`）那一份 30 天之内一份都不清（`BEFORE_DELETE_RETENTION`，照 Apple Notes「最近删除」）：
    作者删错了文件夹，往往过了一两个星期才发现少了东西，而那一天要是还有别的自动存档，按下面的规则第 8 天起那一天只留最晚的
    一份，删文件夹之前那一份就没了。30 天之后它和别的自动存档一样走下面的规则。

    **它照样参加每天 / 每周那一份的挑选**，只是多一道「30 天内留着」：别的自动存档留哪一份和从前一模一样（同一天它要是最晚的
    那一份，别的照旧被它顶掉，不会因为它另外被留着就多留一份）。
    """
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
        if row[2] == "before-delete" and age <= BEFORE_DELETE_RETENTION:
            keep.add(row[0])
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
    removed = [row[0] for row in rows if row[0] not in keep]
    if keep:
        marks = ",".join("?" for _ in keep)
        conn.execute(
            f"DELETE FROM version WHERE source <> 'manual' AND id NOT IN ({marks})",
            tuple(keep),
        )
    elif rows:
        conn.execute("DELETE FROM version WHERE source <> 'manual'")
    # Delete the index rows first. If the process dies while unlinking, the
    # result is only an orphan file, which can be cleaned later; the inverse
    # order would leave an index row pointing at an unusable snapshot.
    return removed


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
        title_conn = sqlite3.connect(db)
        try:
            title_row = title_conn.execute("SELECT title FROM work WHERE id=1").fetchone()
        finally:
            title_conn.close()
        package_title = str(title_row[0]) if title_row else ""
        conn.execute(
            "INSERT INTO version(id, created_at, label, package_title, source) VALUES (?, ?, ?, ?, ?)",
            (version_id, stamp.isoformat().replace("+00:00", "Z"), label, package_title, source),
        )
        # Retention is evaluated against the newest stored edit time, which
        # keeps deterministic historical imports from making newer rows look
        # like future data during a batch cleanup.
        newest = conn.execute(
            "SELECT max(created_at) FROM version WHERE source <> 'manual'"
        ).fetchone()[0]
        try:
            cleanup_at = _timestamp(datetime.fromisoformat(newest)) if newest else stamp
        except ValueError:
            # A damaged index timestamp must not turn the history fallback into
            # a write blocker; _cleanup already skips that malformed row.
            cleanup_at = stamp
        removed = _cleanup(conn, cleanup_at)
        conn.commit()
    except Exception:
        conn.rollback()
        output.unlink(missing_ok=True)
        raise
    finally:
        conn.close()
    # Cleanup follows the committed index transaction. A crash leaves orphan
    # files, while an unlink failure must not delete the newly indexed file.
    for removed_id in removed:
        try:
            (history / f"{removed_id}.sqlite3").unlink(missing_ok=True)
        except OSError as exc:
            _LOG.warning(
                "history snapshot cleanup skipped: id=%s reason=%s",
                removed_id,
                type(exc).__name__,
            )
    return {
        "id": version_id,
        "createdAt": stamp.isoformat().replace("+00:00", "Z"),
        "label": label,
        "packageTitle": package_title,
        "source": source,
    }


def list_versions(package: str | Path) -> list[dict[str, str]]:
    conn = _index(package)
    try:
        rows = conn.execute(
            "SELECT id, created_at, label, package_title, source FROM version ORDER BY created_at DESC"
        ).fetchall()
        return [
            {"id": r[0], "createdAt": r[1], "label": r[2], "packageTitle": r[3], "source": r[4]}
            for r in rows
        ]
    finally:
        conn.close()


def _chapter_history_snapshot(
    snapshot: Path, chapter_id: str, *, include_text: bool
) -> dict[str, Any]:
    """Read one chapter from an existing snapshot without ever creating a database."""
    # The file check and read-only URI are intentional mutual fallbacks: deleting either one
    # leaves responses unchanged, while deleting both lets sqlite3 create a fake snapshot.
    # test_chapter_history_missing_snapshot_never_recreates_file guards the disk boundary.
    if not snapshot.is_file():
        raise NotFoundError("history snapshot is missing")
    conn: sqlite3.Connection | None = None
    try:
        uri = snapshot.as_uri() + "?mode=ro"
        conn = sqlite3.connect(uri, uri=True)
        row = conn.execute(
            "SELECT title, text FROM chapter WHERE id = ?", (chapter_id,)
        ).fetchone()
    except (sqlite3.DatabaseError, OSError) as exc:
        raise NotFoundError("history snapshot is unreadable") from exc
    finally:
        if conn is not None:
            conn.close()
    if row is None:
        result: dict[str, Any] = {
            "presence": "absent",
            "title": None,
            "length": None,
            "readable": True,
        }
        if include_text:
            result["text"] = None
        return result
    text = str(row[1])
    result = {
        "presence": "present",
        "title": str(row[0]),
        "length": manuscript_character_count(text),
        "readable": True,
    }
    if include_text:
        result["text"] = text
    return result


def _chapter_history_metadata(
    package: str | Path, chapter_id: str, *, include_text: bool
) -> list[dict[str, Any]]:
    rows = list_versions(package)
    history = package_db_path(package).parent / HISTORY_DIRNAME
    result: list[dict[str, Any]] = []
    for version in rows:
        entry: dict[str, Any] = {"versionId": version["id"], "createdAt": version["createdAt"],
                 "label": version["label"], "source": version["source"]}
        snapshot = history / f"{version['id']}.sqlite3"
        try:
            entry.update(_chapter_history_snapshot(snapshot, chapter_id, include_text=include_text))
        except NotFoundError:
            entry.update({"presence": "absent", "title": None, "length": None,
                          "readable": False})
        result.append(entry)
    return result


def list_chapter_history(package: str | Path, chapter_id: str) -> list[dict[str, Any]]:
    return _chapter_history_metadata(package, chapter_id, include_text=False)


def get_chapter_history(package: str | Path, chapter_id: str, version_id: str) -> dict[str, Any]:
    version = next((item for item in list_versions(package) if item["id"] == version_id), None)
    if version is None:
        raise NotFoundError(f"history version does not exist: {version_id}")
    history = package_db_path(package).parent / HISTORY_DIRNAME
    entry = {"versionId": version["id"], "createdAt": version["createdAt"],
             "label": version["label"], "source": version["source"]}
    entry.update(_chapter_history_snapshot(history / f"{version_id}.sqlite3", chapter_id, include_text=True))
    return entry


def restore_impact(package: str | Path, version_id: str) -> dict[str, Any]:
    """Inspect the actual snapshot for the restore confirmation dialog."""
    # The preview is intentionally not a reservation: external file changes
    # are out of scope for the single-user app, and retention may still remove
    # the version before restore, which then correctly returns 404.
    conn = _index(package)
    try:
        row = conn.execute(
            "SELECT created_at FROM version WHERE id = ?", (version_id,)
        ).fetchone()
    finally:
        conn.close()
    if row is None:
        raise NotFoundError(f"history version does not exist: {version_id}")
    snapshot = _history_dir(package) / f"{version_id}.sqlite3"
    if not snapshot.is_file():
        raise NotFoundError(f"history snapshot is missing: {version_id}")
    try:
        with closed_after(sqlite3.connect(snapshot)) as check:
            integrity = check.execute("PRAGMA integrity_check").fetchone() == ("ok",)
            title_row = check.execute("SELECT title FROM work WHERE id=1").fetchone()
            package_title = str(title_row[0]) if title_row else ""
    except (sqlite3.DatabaseError, OSError):
        # The impact endpoint is a best-effort confirmation preview; malformed
        # snapshot contents are reported as integrityOk=false. A missing file
        # remains a clean 404 above, matching restore_version without creating it.
        integrity = False
        package_title = ""
    return {
        "packageTitle": package_title,
        "createdAt": row[0],
        "integrityOk": integrity,
    }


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
    # Validate before touching the authoritative database: external sync tools
    # can leave a truncated or non-SQLite snapshot behind.
    try:
        check = sqlite3.connect(snapshot)
        try:
            integrity = check.execute("PRAGMA integrity_check").fetchone()
            if integrity != ("ok",):
                raise InvalidSnapshotError(f"history snapshot failed integrity check: {version_id}")
            table = check.execute(
                "SELECT name FROM sqlite_master WHERE type='table' AND name='work'"
            ).fetchone()
            if table is None:
                raise InvalidSnapshotError(f"history snapshot has no work table: {version_id}")
            work = check.execute("SELECT revision, title FROM work WHERE id=1").fetchone()
            if work is None:
                raise InvalidSnapshotError(f"history snapshot has no work row: {version_id}")
            restored_revision = int(work[0])
            restored_title = str(work[1])
        finally:
            check.close()
    except InvalidSnapshotError:
        raise
    except (sqlite3.DatabaseError, OSError) as exc:
        raise InvalidSnapshotError(f"history snapshot is damaged: {version_id}") from exc
    # This must complete before touching the authoritative database.
    before = before_restore(package)
    db = package_db_path(package)
    replacement = db.with_name(f".{db.name}.{secrets.token_hex(8)}.tmp")
    try:
        shutil.copyfile(snapshot, replacement)
        replacement.replace(db)
        # Crash-window acceptance (single-user v1): a process stop between
        # rename and sidecar removal may let an old WAL replay on next open.
        # Eliminating this requires an application-wide connection registry.
        for sidecar in (Path(f"{db}-wal"), Path(f"{db}-shm")):
            sidecar.unlink(missing_ok=True)
        # Derived cleanup is best-effort in v1; there are no current readers,
        # so a locked/unwritable cache is tolerated until a rebuild consumer
        # exists and can turn this into an observable error.
        shutil.rmtree(db.parent / DERIVED_DIRNAME, ignore_errors=True)
        (db.parent / DERIVED_DIRNAME).mkdir(exist_ok=True)
    except Exception:
        replacement.unlink(missing_ok=True)
        raise
    # `revision` is the snapshot's counter: restore can move it backward, and
    # later writes can reuse the same number for different content. Do not use
    # it alone to decide staleness. A successful restore is the signal to
    # re-GET /work and replace writeQueue's entire confirmed state. The backend
    # does not block pre-restore queued writes: a concurrent write can return
    # 200 and commit successfully, yet its content is discarded into the old
    # inode after replacement because revision never blocks writes.
    return {
        "revision": restored_revision,
        "beforeRestoreId": before["id"],
        "packageTitle": restored_title,
    }


def ensure_session_snapshot(package: str | Path, *, now: datetime | None = None) -> dict[str, str] | None:
    """Create at most one session snapshot per UTC day.

    UTC is intentional; the known trade-off is that travel across time zones
    can yield duplicate or missing snapshots relative to a local calendar day.
    """
    stamp = _timestamp(now)
    # This lock is intentionally process-local. The current uvicorn entrypoint
    # runs one process; future multi-process workers may create a few duplicate
    # session points, which is acceptable noise until a unique index is added.
    with _SESSION_LOCK:
        rows = list_versions(package)
        for row in rows:
            if row["source"] == "session" and row["createdAt"][:10] == stamp.date().isoformat():
                return None
        # This is one snapshot per day, not one snapshot per conversation session.
        return create_version(package, source="session", label="当天第一次改动前", created_at=stamp)


def before_apply(package: str | Path) -> dict[str, str]:
    return create_version(package, source="before-apply", label="应用变更前")


def before_import(package: str | Path) -> dict[str, str]:
    return create_version(package, source="before-import", label="导入前")


def before_restore(package: str | Path) -> dict[str, Any]:
    return create_version(package, source="before-restore", label="还原前")


def before_revert(package: str | Path) -> dict[str, str]:
    return create_version(package, source="before-revert", label="撤回变更前")


def before_delete_folder(package: str | Path, title: str) -> dict[str, str]:
    """删一个**非空**的笔记文件夹之前（连里面的笔记和子文件夹一起删，同 Apple Notes）：作者删错了，从这一份找回。

    标签带上删的是哪个文件夹——同一天删过两个，历史里分得清哪一份是哪一个。没名字的文件夹照前端那句兜底叫「未命名文件夹」。
    ~~保留规则同别的自动存档点（`_cleanup`：七天内全留，之后每天、每周各留一份）~~——CONTROL 09-30 改成 30 天之内一份都不清
    （照 Apple Notes「最近删除」），之后才和别的自动存档一样每天、每周各留一份（`_cleanup` 头上）。仍然不是手动的那种永远留着。
    """
    name = title if title.strip() else "未命名文件夹"
    return create_version(package, source="before-delete", label=f"删除文件夹「{name}」前")
