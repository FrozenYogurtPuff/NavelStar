"""书架上「从备份恢复」（RESTORE，作者 12-22「全部修改。」清单第 21 条，单子 order-be-restore）。

为什么要有：自动备份（`auto_backup`）有了，可恢复要自己去文件夹里找 zip、再走「导入作品包」，而导入是**覆盖当前那本**。这里在书架上选一本、
选一份，直接恢复成**一本新书**。

- **列什么**（`list_backups`，`GET /packages/backups`）：备份文件夹里每个子文件夹算一本（里面至少有一份认得的 `<子文件夹名>-<年月日>.zip`，
  同 `auto_backup._dated`），各份按文件名上的日子新的在前，带备份那一刻（zip 的修改时间，`_write_backup` 设的）和大小。书架上还有没有这一本：
  对书架上每一本问 `auto_backup._folder_for(claim=False)`（同书架上「上次备份」那一行的认法），认到的那个子文件夹就是它的；没人认的标「书架上没有」。
  书名读最新那一份里的作品库（读不出来用子文件夹名）。
- **看一份**（`copy_facts`，`GET /packages/backups/copy`）：那一份里几卷几章、多少字（字数同书架上那个数，`manuscript_character_count`）。
- **恢复**（`restore_copy`，`POST /packages/restore`）：**任何情况都不覆盖、不改动现有的书**——
  1. 名字（作者改过的，默认「<书名>（<月>-<日> 备份）」由前端拼）对应的包已经在了就拒（`name_taken`，同新建作品那一句）；
  2. 先把那份 zip 拷进作品文件夹里一个隐藏的临时目录（`STAGING_PREFIX`，书单只认 `.navelstar` 结尾的，看不见它），之后只碰这一份拷贝；
  3. 解包、验过走 `package_transfer` 现有那一套（`precheck_archive` + `unpack_checked`：条目名、这个程序打不打得开、安全解包、integrity_check、
     装哪几样——模型设置那一份不装），~~另写一份~~；
  4. **换新身份**：协作库里 `book_identity` 那一行换成新发的（`auto_backup._store_book_id(fresh=True)`）。备份里带着原书的身份；不换的话原书删掉以后，
     恢复出来的书下一次自动备份会认成原书、写进原书的子文件夹（保留规则还会删原书的旧备份）。书名改成恢复时起的名字（同新建作品：名字就是书名）；
  5. 都成了才**一次换名**进作品文件夹（`settings._replace_retrying`：Windows 上杀毒、索引占着那一下会失败，重试几次）。半路任何一步不成，临时目录
     整个删掉，书架上什么都不多出来；进程被杀留下的临时目录，下一次恢复时清掉（`_sweep`，只清放了一小时以上的）。
- **只读备份文件夹**：只列目录、读 zip（注释、作品库），拷那一份时只读打开；不改、不删、不改名里面任何文件，修改时间也不动。
- **各说各的原因**（`RestoreRefused` 的 `detail`，常见软件的说法，不带书里的字）：备份坏了、书不完整、比这个程序新、磁盘满了、备份盘拔掉了、
  换名换不上、重名。
- **和开着的那本书**：恢复不打开、不选中、不碰开着的那一本（`app.state.default_package`、代次都不动），路由不打「当天第一次改动前」的点
  （`skips_history_point`）。同一时刻只做一件：和数据迁移共用 `data_migration.one_at_a_time`（迁移导入会整个换掉作品文件夹）。
"""
from __future__ import annotations

import errno
import logging
import os
import re
import secrets
import shutil
import sqlite3
import tempfile
import time
import zipfile
from contextlib import suppress
from dataclasses import dataclass
from datetime import UTC, datetime
from pathlib import Path
from shutil import copyfileobj
from typing import Any

from . import auto_backup
from .data_migration import BookRefused, book_record
from .package_transfer import (
    _ZIP_BROKEN,
    ArchiveDamaged,
    BookIncomplete,
    BookTooNew,
    precheck_archive,
    unpack_checked,
)
from .storage import (
    DB_FILENAME,
    DERIVED_DIRNAME,
    PACKAGE_SUFFIX,
    PackageError,
    closed_after,
    load_package_detail,
    package_db_path,
    package_names,
)
from .text_metrics import manuscript_character_count

_LOG = logging.getLogger(__name__)

STAGING_PREFIX = ".navelstar-restore-"
"""作品文件夹里那个临时目录的名字开头：隐藏的、不以 `.navelstar` 结尾，书单（`storage.package_names`）、数据迁移都看不见它。"""
STALE_STAGING_SECONDS = 3600.0
"""上一次恢复半路被杀留下的临时目录，放了多久才清（`_sweep`）。别的进程（另一个版本开着同一个作品文件夹）正在用的那一个不会这么旧。"""
_CHUNK = 1024 * 1024

# 给作者看的那几句（常见软件的说法；不带书里的字）。
NOT_FOUND = "找不到这份备份，可能已被移动或删除。"
NAME_TAKEN = "这个名字已经有一部作品了，换一个。"
DAMAGED = "备份文件已损坏，无法恢复。"
INCOMPLETE = "这份备份里的书不完整，无法恢复。"
TOO_NEW = "这份备份来自更新的版本，当前版本无法打开。请用新版本恢复。"
DISK_FULL = "作品文件夹所在的磁盘空间不足，无法恢复。"
UNREADABLE = "无法读取备份文件。请确认备份所在的磁盘已连接。"
LOCKED = "无法完成恢复：作品文件夹被其他程序占用或没有写入权限。请稍后再试。"
WRITE_FAILED = "写入作品文件夹失败，无法恢复。"


class RestoreRefused(Exception):
    """恢复做不了：`status` / `code` 进回包，`detail` 是给作者看的那一句。"""

    def __init__(self, status: int, code: str, detail: str) -> None:
        super().__init__(code)
        self.status = status
        self.code = code
        self.detail = detail


def _refused_root(refused: auto_backup.BackupRefused) -> RestoreRefused:
    return RestoreRefused(409, refused.code, refused.detail)


def _iso(moment: float) -> str:
    return datetime.fromtimestamp(moment, UTC).isoformat(timespec="seconds").replace("+00:00", "Z")


# —— 一份备份里是什么 ——


@dataclass(frozen=True)
class Facts:
    title: str | None
    volumes: int
    chapters: int
    words: int


_FACTS: dict[tuple[str, int, int], Facts | RestoreRefused] = {}
"""按（路径、大小、修改时间）记着：同一份不重读（打开框、点来点去）。读不出来的那一句也记。"""


def _count(conn: sqlite3.Connection, table: str) -> int:
    tables = {str(row[0]) for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    return int(conn.execute(f"SELECT COUNT(*) FROM {table}").fetchone()[0]) if table in tables else 0


def _read_facts(path: Path) -> Facts:
    """读那一份里的作品库（解到临时目录里读，备份文件只读着打开）：书名、几卷几章、多少字。读不出来抛 `RestoreRefused`。"""
    with tempfile.TemporaryDirectory(prefix="navelstar-restore-peek-") as scratch:
        work = Path(scratch) / DB_FILENAME
        try:
            with zipfile.ZipFile(path) as archive:
                try:
                    member = archive.getinfo(DB_FILENAME)
                except KeyError as exc:
                    raise RestoreRefused(422, "backup_incomplete", INCOMPLETE) from exc
                with archive.open(member) as source, work.open("wb") as target:
                    copyfileobj(source, target)
        except _ZIP_BROKEN as exc:
            raise RestoreRefused(422, "backup_damaged", DAMAGED) from exc
        except OSError as exc:
            if exc.errno == errno.ENOSPC:
                raise RestoreRefused(507, "disk_full", "临时文件夹所在的磁盘空间不足，无法读取这份备份。") from exc
            raise RestoreRefused(409, "backup_unavailable", UNREADABLE) from exc
        try:
            with closed_after(sqlite3.connect(work)) as conn:
                if conn.execute("PRAGMA integrity_check").fetchone() != ("ok",):
                    raise RestoreRefused(422, "backup_damaged", DAMAGED)
        except sqlite3.Error as exc:
            raise RestoreRefused(422, "backup_damaged", DAMAGED) from exc
        try:
            title, _version = book_record(work)
        except BookRefused as exc:
            if exc.code == "too_new":
                raise RestoreRefused(422, "backup_too_new", TOO_NEW) from exc
            raise RestoreRefused(422, "backup_incomplete", INCOMPLETE) from exc
        try:
            with closed_after(sqlite3.connect(work)) as conn:
                volumes = _count(conn, "volume")
                rows = conn.execute("SELECT text FROM chapter").fetchall()
        except sqlite3.Error as exc:
            raise RestoreRefused(422, "backup_damaged", DAMAGED) from exc
        return Facts(
            title=title if isinstance(title, str) and title.strip() else None,
            volumes=volumes,
            chapters=len(rows),
            words=sum(manuscript_character_count(row[0]) for row in rows),
        )


def _facts(path: Path) -> Facts:
    try:
        stat = path.stat()
    except OSError as exc:
        raise RestoreRefused(404, "backup_not_found", NOT_FOUND) from exc
    key = (str(path), stat.st_size, stat.st_mtime_ns)
    cached = _FACTS.get(key)
    if cached is None:
        try:
            cached = _read_facts(path)
        except RestoreRefused as refused:
            if refused.code not in {"backup_damaged", "backup_incomplete", "backup_too_new"}:
                raise  # 盘拔了、临时文件夹满了：下一次可能就好了，不记
            cached = refused
        _FACTS[key] = cached
    if isinstance(cached, RestoreRefused):
        raise cached
    return cached


def forget() -> None:
    """清掉记着的（测试之间不串）。"""
    _FACTS.clear()


# —— 备份文件夹里有什么 ——


def _plain_name(value: str) -> bool:
    return bool(value) and value not in {".", ".."} and not value.startswith(".") and not re.search(r"[/\\\x00]", value)


def _locate(root: Path, folder: str, file: str) -> Path:
    """备份文件夹里认得的那一份（子文件夹名 + 文件名，都只是名字、不是路径），不在 / 不认得就拒。"""
    if not (_plain_name(folder) and _plain_name(file)):
        raise RestoreRefused(404, "backup_not_found", NOT_FOUND)
    sub = root / folder
    path = sub / file
    try:
        inside = sub.resolve().parent == root and sub.is_dir() and path.is_file()
    except OSError:
        inside = False
    if not inside or auto_backup._pattern(folder).fullmatch(file) is None:
        raise RestoreRefused(404, "backup_not_found", NOT_FOUND)
    return path


def _shelf_folders(root: Path, works: Path) -> dict[str, str]:
    """子文件夹名 → 书架上认它的那一本（包名）。认法同书架上「上次备份」那一行（`auto_backup._folder_for(claim=False)`，只读）。"""
    owners: dict[str, str] = {}
    for name in package_names(works):
        try:
            folder = auto_backup._folder_for(root, works / name, claim=False)
        except (OSError, sqlite3.Error, PackageError):
            continue
        if folder is not None:
            owners.setdefault(folder.name, name)
    return owners


def list_backups(works: Path) -> dict[str, Any]:
    """`GET /packages/backups`：`state` 是 off（没设备份文件夹）/ missing（找不到）/ ok；`detail` 是前两种给作者看的那一句。"""
    try:
        root = auto_backup.checked_root()
    except auto_backup.BackupRefused as refused:
        return {"state": "off" if refused.code == "backup_root_unset" else "missing", "detail": refused.detail, "books": []}
    try:
        folders = sorted((entry for entry in root.iterdir() if entry.is_dir() and not entry.name.startswith(".")), key=lambda one: one.name)
        owners = _shelf_folders(root, works)
    except OSError:
        return {"state": "missing", "detail": UNREADABLE, "books": []}
    books: list[tuple[float, dict[str, Any]]] = []
    for folder in folders:
        copies: list[dict[str, Any]] = []
        for day, path in auto_backup._dated(folder):
            try:
                stat = path.stat()
            except OSError:
                continue
            copies.append({"file": path.name, "day": day.isoformat(), "at": _iso(stat.st_mtime), "bytes": stat.st_size, "_at": stat.st_mtime})
        if not copies:
            continue
        title: str | None = None
        with suppress(RestoreRefused):
            title = _facts(folder / str(copies[0]["file"])).title
        newest = max(float(one.pop("_at")) for one in copies)
        for one in copies:
            one.pop("_at", None)
        books.append((newest, {"folder": folder.name, "title": title or folder.name, "shelfName": owners.get(folder.name), "copies": copies}))
    books.sort(key=lambda one: (-one[0], one[1]["folder"]))
    return {"state": "ok", "detail": None, "books": [one for _, one in books]}


def copy_facts(folder: str, file: str) -> dict[str, Any]:
    """`GET /packages/backups/copy`：那一份里的书名、几卷几章、多少字。"""
    try:
        root = auto_backup.checked_root()
    except auto_backup.BackupRefused as refused:
        raise _refused_root(refused) from refused
    facts = _facts(_locate(root, folder, file))
    return {"title": facts.title or folder, "volumeCount": facts.volumes, "chapterCount": facts.chapters, "wordCount": facts.words}


# —— 恢复 ——


def _sweep(works: Path) -> None:
    """上一次恢复半路被杀留下的临时目录（`STAGING_PREFIX`，放了一小时以上的）清掉。只认这个名字开头的目录，别的一概不碰。"""
    now = time.time()
    with suppress(OSError):
        for entry in works.iterdir():
            if entry.name.startswith(STAGING_PREFIX) and entry.is_dir() and not entry.is_symlink():
                with suppress(OSError):
                    if now - entry.stat().st_mtime >= STALE_STAGING_SECONDS:
                        shutil.rmtree(entry, ignore_errors=True)


def _copy_out(source: Path, target: Path) -> None:
    """把那一份拷进临时目录。读那一头（备份文件夹）出错和写这一头（作品文件夹）出错各说各的。备份文件只读着打开，修改时间不动。"""
    try:
        reader = source.open("rb")
    except OSError as exc:
        raise RestoreRefused(409, "backup_unavailable", UNREADABLE) from exc
    with reader, target.open("wb") as sink:
        while True:
            try:
                chunk = reader.read(_CHUNK)
            except OSError as exc:
                raise RestoreRefused(409, "backup_unavailable", UNREADABLE) from exc
            if not chunk:
                break
            sink.write(chunk)
        sink.flush()
        os.fsync(sink.fileno())


def _write_failure(error: OSError) -> RestoreRefused:
    if error.errno == errno.ENOSPC:
        return RestoreRefused(507, "disk_full", DISK_FULL)
    if isinstance(error, PermissionError):
        return RestoreRefused(500, "restore_failed", LOCKED)
    return RestoreRefused(500, "restore_failed", WRITE_FAILED)


def _retitle(book: Path, title: str) -> None:
    with closed_after(sqlite3.connect(book / DB_FILENAME)) as conn:
        conn.execute("UPDATE work SET title=? WHERE id=1", (title,))
        conn.commit()


def _assemble(staging: Path, archive: Path, title: str) -> Path:
    """在临时目录里把那一份装成一本书（换好新身份、书名），交回它的路径。只碰临时目录里的东西。"""
    try:
        with zipfile.ZipFile(archive) as opened:
            precheck_archive(opened)
    except BookTooNew as exc:
        raise RestoreRefused(422, "backup_too_new", TOO_NEW) from exc
    except BookIncomplete as exc:
        raise RestoreRefused(422, "backup_incomplete", INCOMPLETE) from exc
    except (ArchiveDamaged, *_ZIP_BROKEN) as exc:
        raise RestoreRefused(422, "backup_damaged", DAMAGED) from exc
    try:
        incoming = unpack_checked(archive, staging / "contents")
    except BookIncomplete as exc:
        raise RestoreRefused(422, "backup_incomplete", INCOMPLETE) from exc
    except ArchiveDamaged as exc:
        raise RestoreRefused(422, "backup_damaged", DAMAGED) from exc
    except PackageError as exc:
        if isinstance(exc.__cause__, OSError):
            raise _write_failure(exc.__cause__) from exc
        raise RestoreRefused(422, "backup_damaged", DAMAGED) from exc
    except sqlite3.DatabaseError as exc:
        raise RestoreRefused(422, "backup_damaged", DAMAGED) from exc
    book = staging / f"book{PACKAGE_SUFFIX}"
    book.mkdir()
    (book / DERIVED_DIRNAME).mkdir()
    for relative, source in incoming.items():
        destination = book / relative
        destination.parent.mkdir(parents=True, exist_ok=True)
        os.replace(source, destination)
    archive.unlink()
    auto_backup._store_book_id(book, fresh=True)
    _retitle(book, title)
    # 打得开才换进去：同书架那一读（只读）、同打开书那一步认的库。
    package_db_path(book)
    load_package_detail(book)
    return book


def restore_copy(folder: str, file: str, name: str, works: Path) -> Path:
    """把备份文件夹里的那一份恢复成作品文件夹里的一本新书 `<name>.navelstar`（见模块说明），交回它的路径。调用方拿着 `one_at_a_time`、核过名字。"""
    from .settings import _replace_retrying

    try:
        root = auto_backup.checked_root()
    except auto_backup.BackupRefused as refused:
        raise _refused_root(refused) from refused
    source = _locate(root, folder, file)
    target = works / f"{name}{PACKAGE_SUFFIX}"
    if os.path.lexists(target):
        raise RestoreRefused(409, "name_taken", NAME_TAKEN)
    _sweep(works)
    staging = works / f"{STAGING_PREFIX}{secrets.token_hex(8)}"
    try:
        staging.mkdir()
    except OSError as exc:
        raise _write_failure(exc) from exc
    try:
        archive = staging / "backup.zip"
        try:
            _copy_out(source, archive)
            book = _assemble(staging, archive, name.strip())
            if os.path.lexists(target):
                raise RestoreRefused(409, "name_taken", NAME_TAKEN)
            _replace_retrying(book, target)
        except RestoreRefused:
            raise
        except OSError as exc:
            raise _write_failure(exc) from exc
        except sqlite3.Error as exc:
            raise RestoreRefused(500, "restore_failed", WRITE_FAILED) from exc
    except RestoreRefused as refused:
        _LOG.warning("restore refused reason=%s", refused.code)
        raise
    finally:
        shutil.rmtree(staging, ignore_errors=True)
    return target


__all__ = ["RestoreRefused", "copy_facts", "forget", "list_backups", "restore_copy"]
