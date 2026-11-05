"""Export and import helpers for complete ``.navelstar`` packages.

Import validates the staged archive before moving the old package aside as a
filesystem backup. The validated portable assets become the new live package;
the old package's settings file is copied forward, while history and derived
files remain with the backup or are rebuilt respectively.

索引器的结果（`derived/organizer.sqlite3`）是 `derived/` 里唯一跟着作品包走的（CONTROL 10-26 替作者定）：它只有字、很小，
重做一本要几百次调用、花作者的额度；导入以后照样按正文哈希认过期，对得上的不重做、改过的过期。向量索引照旧不带。
它坏了不挡导出也不挡导入：导出时不带、导入时不装，那边从头索引（派生的，删了能重建）。
"""

from __future__ import annotations

import io
import logging
import os
import re
import shutil
import sqlite3
import tempfile
import zipfile
from collections.abc import Callable
from datetime import datetime
from pathlib import Path
from shutil import copyfileobj
from typing import Any

from .data_migration import BookRefused, book_record
from .history import before_import
from .organizer_store import FILENAME as ORGANIZER_FILENAME
from .settings import write_file_atomically
from .storage import DERIVED_DIRNAME, PackageError, closed_after, make_wal, package_db_path

_SQLITE_ASSETS = ("work.sqlite3", "collab.sqlite3", "history/index.sqlite3")
# 跟着作品包走的那一份派生物（见模块说明）。不进 `_SQLITE_ASSETS`：它坏了要跳过，不能让整次导出 / 导入失败。
_ORGANIZER_ASSET = f"{DERIVED_DIRNAME}/{ORGANIZER_FILENAME}"
_UNSAFE_PATH = "导入产物包含非法路径"
_LOG = logging.getLogger(__name__)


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
    is included. ``derived/`` is intentionally omitted because it is rebuildable —
    except the organizer's results (``derived/organizer.sqlite3``, see the module
    docstring), which are snapshotted the same way and skipped if unreadable.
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
            organizer = root / _ORGANIZER_ASSET
            if organizer.is_file():
                try:
                    _vacuum_into(organizer, staging / _ORGANIZER_ASSET)
                except sqlite3.Error as exc:
                    (staging / _ORGANIZER_ASSET).unlink(missing_ok=True)
                    _LOG.warning("export: organizer store skipped reason=%s", type(exc).__name__)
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


# 单本导入时包里那本书这个程序打不开（EXP-BATCH2 单 6 · M8，`_refuse_a_book_this_program_cannot_open`）：回 422 `invalid_package`，`detail` 是这一句。
NOT_A_WHOLE_BOOK = "这份文件里的书不完整（work.sqlite3 里没有作品记录），没有导入。"
FROM_A_NEWER_VERSION = "这份文件来自更新的版本{title}，这个版本打不开，没有导入；请用新版本导入。"


def _refuse_a_book_this_program_cannot_open(archive: zipfile.ZipFile) -> None:
    """单本导入（EXP-BATCH2 单 6 · M8）：包里那本书这个程序打不开——没有作品记录、表结构比这个程序新（`data_migration.book_record`，同整份迁移
    那一道、同一个函数）——就在打「导入前」那个点、挪走旧书之前拒，旧书一个字节不动、不留 `_backup-…`。~~只跑 integrity_check~~：新版本导出的书
    拿到旧版本导入，回 imported、旧书挪成 `_backup-…`，然后 `GET /work` 409 unsupported_schema，书打不开。

    包里没有 work.sqlite3、那一份库是坏的（`integrity_check` 不过、打不开）：这里不管，照旧交给后面那一道（`_validate_import_staging`，打过点之后拒）。"""
    try:
        member = archive.getinfo("work.sqlite3")
    except KeyError:
        return
    with tempfile.TemporaryDirectory(prefix="navelstar-import-check-") as folder:
        work = Path(folder) / "work.sqlite3"
        with archive.open(member) as source, work.open("wb") as target:
            copyfileobj(source, target)
        try:
            with closed_after(sqlite3.connect(work)) as connection:
                intact = connection.execute("PRAGMA integrity_check").fetchone() == ("ok",)
        except sqlite3.Error:
            intact = False
        if not intact:
            return
        try:
            book_record(work)
        except BookRefused as exc:
            if exc.code == "too_new":
                raise PackageError(FROM_A_NEWER_VERSION.format(title=f"（书「{exc.title}」）" if exc.title else "")) from exc
            raise PackageError(NOT_A_WHOLE_BOOK) from exc


def _member_parts(name: str) -> list[str]:
    """一个条目名拆成几段（单子 EXP-SEC1，照 `data_migration._safe_parts`）。`/` 和 `\\` 都算分隔符；`/` 或 `\\` 开头、盘符开头、
    哪一段是 `..` 都拒；空段和 `.` 段丢掉。~~`Path(name).is_absolute()` + `".." in parts`~~：跟着平台走，Mac 上放过去的
    `\\x`、`C:x`、`a\\..\\b` 到了 Windows 是 `D:\\x`、`C:x`、`..` 生效，逃出解包的目录。"""
    unified = name.replace("\\", "/")
    if unified.startswith("/") or re.match(r"^[A-Za-z]:", unified):
        raise PackageError(_UNSAFE_PATH)
    parts = [part for part in unified.split("/") if part not in ("", ".")]
    if ".." in parts:
        raise PackageError(_UNSAFE_PATH)
    return parts


def _checked_members(archive: zipfile.ZipFile) -> list[tuple[zipfile.ZipInfo, list[str]]]:
    """全部条目名先过一遍，写任何东西之前：有一条不过整包拒。`orig_filename`：Windows 上 `zipfile` 会把 `\\` 换成 `/`，Mac 上不换。"""
    return [(member, _member_parts(member.orig_filename)) for member in archive.infolist()]


def _extract_zip_safely(artifact: Path, destination: Path) -> None:
    try:
        with zipfile.ZipFile(artifact) as archive:
            members = _checked_members(archive)
            # 写之前每一条再核一次落点：拼出来、resolve 以后还在解包的目录里面。上面那一遍拦在前面，这一道是兜底。
            inside = destination.resolve()
            planned: list[tuple[zipfile.ZipInfo, Path, bool]] = []
            for member, parts in members:
                is_dir = member.orig_filename.endswith(("/", "\\"))
                if not parts:
                    if is_dir:
                        continue
                    raise PackageError(_UNSAFE_PATH)
                target = destination.joinpath(*parts)
                if not target.resolve().is_relative_to(inside):
                    raise PackageError(_UNSAFE_PATH)
                planned.append((member, target, is_dir))
            for member, target, is_dir in planned:
                if is_dir:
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


def _usable_organizer_store(candidate: Path) -> bool:
    """包里那一份索引库打得开、校验过得去。新版本程序写的照样装（这一版不动它，见 `organizer_store.NewerFormatError`）。"""
    try:
        with closed_after(sqlite3.connect(candidate)) as connection:
            return connection.execute("PRAGMA integrity_check").fetchone() == ("ok",)
    except sqlite3.Error:
        return False


def _portable_import_files(contents: Path) -> dict[str, Path]:
    files: dict[str, Path] = {}
    for relative in _SQLITE_ASSETS:
        candidate = contents / relative
        if candidate.is_file():
            files[relative] = candidate
    organizer = contents / _ORGANIZER_ASSET
    if organizer.is_file():
        if _usable_organizer_store(organizer):
            files[_ORGANIZER_ASSET] = organizer
        else:
            _LOG.warning("import: organizer store in the package is unreadable; not installed")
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
    # 条目名那一遍放在打导入前的点之前（单子 EXP-SEC1）：路径不合法的包，书里什么都不留。不是 zip 的照旧先打点、解包时再拒
    # （`test_import_calls_before_import_even_for_invalid_zip`）。
    # 这本书这个程序打不打得开也在这一遍里看（EXP-BATCH2 单 6 · M8）：打不开的，书里同样什么都不留。
    try:
        with zipfile.ZipFile(io.BytesIO(payload)) as archive:
            _checked_members(archive)
            _refuse_a_book_this_program_cannot_open(archive)
    except (zipfile.BadZipFile, OSError):
        pass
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
