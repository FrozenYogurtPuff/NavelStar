"""数据迁移：一次导出 / 导入全部数据，换新版本用（作者 10-11）。

作者原话：「加一个迁移功能，在右上角三点中，叫做 数据迁移。点击后弹出的modal里可以打包data文件夹里的所有内容，包括现在的所有书、笔记、
交互历史、配置（不过 worksRoot 等 specified 于本次版本的倒不用照搬，需要动态调整），总之就是data文件夹中的内容。数据迁移modal中可以全部
导出，也可以全部导入，用来升级版本后迁移现有的全部数据。」起因是作者朋友 10-11 换版本时手动复制 data 出了事。

**导出的 zip**（形状定死，导入照它认）：

- ``navelstar-migration.json``：``format`` / ``formatVersion`` / ``appVersion`` / ``exportedAt`` / ``books``（名字、书名、表结构版本）/
  ``worksRootSource``（原来的作品文件夹是哪种，只作说明）；
- ``books/<名字>.navelstar/…``：当前作品文件夹里的每一本书，整个文件夹（书自己的设置、``history/``、``derived/`` 都带），不管作品文件夹在不在 data；
- ``data/…``：data 里其余的东西（全局设置、外部技能、别的文件）。作品文件夹就是 data 时书已经在 ``books/`` 里，这里不重复。

不带 ``tmp/``、``logs/``、``.running.json``、``迁移备份/`` 和系统垃圾文件。sqlite 一律 ``VACUUM INTO`` 取一致的快照（开着的书、WAL 里刚写进去
还没合的都在），旁边的 ``-wal`` / ``-shm`` / ``-journal`` 不带。全局设置去掉本机那两格（``LOCAL_SETTINGS_KEYS``），服务商档案和 Key 照带。

**导出也分两步**（10-30）：先打包、回一个编号（``prepare_export``），再按编号取那份做好的文件（``fetch_export``，保留两分钟、重复取
都是同一份）。为什么在那两个函数上面。

**导入分两步**：先看（``stage_import``：整个解开、校验，回一份摘要，什么都不动），作者点「导入」再导（``commit_import``）。也认旧版本的 data
文件夹（或者整个旧版本文件夹）压成的 zip（已经发出去的版本里没有导出这颗按钮）。合进去的口径：文件里的赢，这边另有的留着，什么都不删；同名换掉的旧东西在导入前
先存下的那一份全量备份里（``data/迁移备份/导入前-<时间>.zip``）。
"""

from __future__ import annotations

import atexit
import json
import logging
import os
import re
import secrets
import shutil
import sqlite3
import tempfile
import threading
import time
import unicodedata
import zipfile
from collections.abc import Callable, Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from datetime import datetime
from pathlib import Path
from shutil import copyfileobj
from typing import Any

from . import collab
from .data_tmp import private_tmp
from .release_manifest import CHANGELOG_NAME
from .settings import (
    LOCAL_SETTINGS_KEYS,
    USER_SETTINGS_VERSION,
    _replace_retrying,
    adopt_imported_settings,
    app_data_dir,
    app_root,
    normalize_user_settings,
    user_settings_path,
    works_root,
    works_root_missing_detail,
    works_root_source,
)
from .skills import SKILLS_DIR_NAME
from .storage import (
    CURRENT_SCHEMA_VERSION,
    DB_FILENAME,
    DERIVED_DIRNAME,
    PACKAGE_SUFFIX,
    closed_after,
    make_wal,
    package_names,
)

_LOG = logging.getLogger(__name__)

FORMAT = "navelstar-data"
FORMAT_VERSION = 1
MANIFEST_NAME = "navelstar-migration.json"
BOOKS_DIR = "books"
DATA_DIR = "data"
SETTINGS_NAME = "settings.json"
BACKUP_DIR_NAME = "迁移备份"
# 选了文件、看过摘要，过这么久还没点「导入」，暂存就作废（下一次导出 / 导入时清掉）。
STAGING_TTL_SECONDS = 30 * 60

# data 最上层不跟着走的：运行时的临时文件和日志、单实例记录、导入前的备份（不然备份里套备份，一次比一次大）。
_LEFT_OUT = frozenset({"tmp", "logs", ".running.json", BACKUP_DIR_NAME})
# 导入换东西时，新旧两份暂放的地方（作品文件夹、data 各一个，换完删掉）。点开头：书单（`package_names`）和技能都不认它。
_HOLDING_PREFIX = ".navelstar-migration-"
_JUNK = frozenset({".DS_Store", "Thumbs.db", "desktop.ini"})
_SIDECARS = ("-wal", "-shm", "-journal")
_SQLITE_MAGIC = b"SQLite format 3\x00"
_UTF8_NAME_FLAG = 0x800

NOT_A_ZIP = "选的文件不是 zip，认不出来。要选「数据迁移」导出的那个 .zip，或者旧版本的 data 文件夹压成的 .zip。"
BROKEN_ZIP = "这个 zip 坏了，解不开。"
NOT_OURS = "认不出这个 zip：它不是「数据迁移」导出的文件，也不像旧版本的 data 文件夹（里面没有 settings.json、skills 或者书）。"
UNSAFE_PATH = "这个 zip 里有不安全的路径（带 .. 或者是绝对路径），没有导入。"
NEWER_FORMAT = "这份数据迁移文件来自更新的版本，这个版本认不出来，请用新版本导入。"
NEWER_SETTINGS = "这份数据里的设置来自更新的版本，这个版本认不出来，请用新版本导入。"
BAD_SETTINGS = "这份数据里的设置文件（settings.json）读不出来，没有导入。"
BUSY = "已经有一次导出或导入正在进行，等它做完再来。"
ROUND_RUNNING = "有一轮协作还在生成，等它答完（或者停掉它）再导入。"
NOT_STAGED = "这次导入已经不在了（取消了、过期了，或者程序重启过），请重新选文件。"


class MigrationRefused(Exception):
    """这一次导出 / 导入不做（或者没做成）。``detail`` 是给作者看的那句话，``error`` 是回包里的 ``error``。"""

    def __init__(self, status: int, error: str, detail: str) -> None:
        super().__init__(detail)
        self.status = status
        self.error = error
        self.detail = detail


def _invalid(detail: str) -> MigrationRefused:
    return MigrationRefused(422, "invalid_migration", detail)


# ---------------------------------------------------------------------------
# 同时只做一件
# ---------------------------------------------------------------------------

_RUN_LOCK = threading.Lock()


@contextmanager
def one_at_a_time() -> Iterator[None]:
    """导出、选文件、导入、取消：同一时刻只有一件在做。在做就当场回 409，不排队（作者看到的是一句话，不是一个转不完的圈）。"""
    if not _RUN_LOCK.acquire(blocking=False):
        raise MigrationRefused(409, "migration_busy", BUSY)
    try:
        yield
    finally:
        _RUN_LOCK.release()


def busy() -> bool:
    """这一刻有没有一次导出 / 导入在做（不拿锁、只看）。采纳那一路（`adopt.py`）在写书之前问它：在做就不写，同作者那边看到的那一句。"""
    return _RUN_LOCK.locked()


def checked_works_root(then: str) -> Path:
    """这个版本当前的作品文件夹。设置 / 环境变量指定的、而它不在：不做，口径同 ``POST /packages`` 的 ``works_root_missing``。"""
    root = works_root().expanduser().resolve()
    source = works_root_source()
    if source != "default" and not root.is_dir():
        raise MigrationRefused(409, "works_root_missing", works_root_missing_detail(root, source, then))
    return root


# 这份代码所在的 ``app/`` 文件夹（便携版：``…/app/backend/data_migration.py`` 的上两层）。测试换成造出来的布局。
_APP_DIR = Path(__file__).resolve().parents[1]


def app_version() -> str:
    """这一份程序是哪一版（便携版，如 ``20260929-0000000``）；开发时没有，是 ``dev``。

    便携版的代码在 ``…/app/backend/``，``VERSION`` 在 ``app`` 的上一层：新布局是 ``versions/<版本>/VERSION``，老布局（``app/`` 直接在运行文件夹下）
    就是运行文件夹根上那一份。代码不在 ``app/`` 下（开发、测试）就看运行文件夹（``NAVELSTAR_HOME``）里的 ``VERSION``。
    ~~只看运行文件夹里的 ``VERSION``~~：新布局的运行文件夹根上没有 ``VERSION``（启动器把 ``NAVELSTAR_HOME`` 设成根），便携版一直读出 ``dev``——
    11-13 拿 local-41 的包实测（单子 order-stale-page-cache）；数据迁移导出里的 ``appVersion`` 也跟着一直是 ``dev``。"""
    for place in _release_places("VERSION"):
        try:
            text = place.read_text(encoding="utf-8").strip()
        except OSError:
            continue
        if text:
            return text
    return "dev"


def app_changelog() -> str:
    """这一版的更新说明（EXP-BATCH46 第 2 条，作者 12-08 批）：Markdown 原文；开发时没有，是空串。

    出包时在签名之前写进 ``versions/<版本>/CHANGELOG.md``（``packaging/build.py --changelog``），和 ``VERSION`` 同一个文件夹，所以找的地方同
    ``app_version``；开发、测试看运行文件夹（``NAVELSTAR_HOME``）里的那一份（e2e 照这样放一份）。读不出来、不是 UTF-8、只有空白都当没有：
    这一页可有可无，读不到不该报错，也不该画一段乱码。"""
    for place in _release_places(CHANGELOG_NAME):
        try:
            text = place.read_text(encoding="utf-8-sig")
        except (OSError, UnicodeDecodeError):
            continue
        if text.strip():
            return text
    return ""


def _release_places(name: str) -> list[Path]:
    """跟着这一版走的文件（``VERSION``、``CHANGELOG.md``）去哪儿找：便携版是 ``app/`` 的上一层（新布局 ``versions/<版本>/``），再是运行文件夹。"""
    return ([_APP_DIR.parent / name] if _APP_DIR.name == "app" else []) + [app_root() / name]


def _is_junk(name: str) -> bool:
    return name in _JUNK or name.startswith("._")


def _is_sqlite(path: Path) -> bool:
    try:
        with path.open("rb") as handle:
            return handle.read(len(_SQLITE_MAGIC)) == _SQLITE_MAGIC
    except OSError:
        return False


def _reason(exc: BaseException) -> str:
    return str(exc) or type(exc).__name__


# ---------------------------------------------------------------------------
# 导出
# ---------------------------------------------------------------------------


def _snapshot(source: Path, destination: Path) -> None:
    """一份一致的快照（``VACUUM INTO``）：WAL 里已经提交、还没合进主文件的也在。源文件只读着用。"""
    destination.unlink(missing_ok=True)
    with closed_after(sqlite3.connect(source)) as connection:
        connection.execute("VACUUM INTO ?", (str(destination),))


def _files(root: Path, skip: frozenset[Path] = frozenset()) -> Iterator[tuple[Path, str]]:
    """一个文件夹底下要带走的文件，连同相对路径（用 / 连）。符号链接不跟、不带；系统垃圾文件、sqlite 旁边的 -wal / -shm / -journal 不带。

    ``skip``：整个跳过的文件夹（作品文件夹就在 data 里时，那几本书已经在 ``books/`` 里了）。
    """
    for directory, folders, files in os.walk(root):
        here = Path(directory)
        folders[:] = sorted(
            name for name in folders
            if not _is_junk(name) and not (here / name).is_symlink() and (here / name).resolve() not in skip
        )
        for name in sorted(files):
            path = here / name
            if _is_junk(name) or name.endswith(_SIDECARS) or path.is_symlink():
                continue
            yield path, path.relative_to(root).as_posix()


def _settings_for_export(raw: bytes) -> bytes:
    """全局设置去掉本机那几格。读不出来（作者手改坏了）的原样带上：那是作者的东西，导入那边会说它读不出来。"""
    try:
        value = json.loads(raw.decode("utf-8-sig"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return raw
    if not isinstance(value, dict):
        return raw
    for key in LOCAL_SETTINGS_KEYS:
        value.pop(key, None)
    return (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode("utf-8")


def _work_record(database: Path) -> tuple[str | None, int] | None:
    """一本书的书名和表结构版本；没有作品记录是 ``None``。"""
    with closed_after(sqlite3.connect(database)) as connection:
        row = connection.execute("SELECT title, schema_version FROM work WHERE id=1").fetchone()
    if row is None:
        return None
    title = row[0] if isinstance(row[0], str) and row[0] else None
    return title, int(row[1])


class BookRefused(Exception):
    """这一本书这个程序打不开：`code` 是 ``no_work_record``（``work.sqlite3`` 里没有作品记录，或者那张表读不出来）/ ``too_new``（表结构比这个
    程序新）；`title` 是它的书名（读得出来的话）。两个调用方各说各的那一句。"""

    def __init__(self, code: str, title: str | None) -> None:
        super().__init__(code)
        self.code = code
        self.title = title


def book_record(work: Path) -> tuple[str | None, int]:
    """一本书的 ``work.sqlite3`` 这个程序打不打得开：打得开交回（书名, 表结构版本），打不开抛 `BookRefused`。整份迁移（`_check_books`）和单本导入
    （`package_transfer.import_package`，EXP-BATCH2 单 6 · M8）都过这一道，同一个函数。库是好的（`integrity_check` 过了）由调用方先核。"""
    try:
        record = _work_record(work)
    except sqlite3.Error:
        record = None
    if record is None:
        raise BookRefused("no_work_record", None)
    title, version = record
    if version > CURRENT_SCHEMA_VERSION:
        raise BookRefused("too_new", title)
    return title, version


def _rebuildable(relative: str) -> bool:
    """书里这一样是不是能重建的索引（``derived/`` 底下的，同 `docs/spec/backend` 的「能从 work.sqlite3 重建的放 derived/」）。"""
    return relative.startswith(f"{DERIVED_DIRNAME}/")


def _left_out(name: str) -> bool:
    return name in _LEFT_OUT or name.startswith(_HOLDING_PREFIX) or _is_junk(name)


def _write_export(target: Path) -> None:
    """把现在的全部数据写成一份迁移 zip（``target``）。导出和导入前的那份备份走的是这同一份。"""
    works = checked_works_root("导出")
    data = app_data_dir().expanduser().resolve()
    names = package_names(works)
    books: list[dict[str, Any]] = []
    with tempfile.TemporaryDirectory(prefix="navelstar-migration-") as scratch_name, zipfile.ZipFile(
        target, "w", compression=zipfile.ZIP_DEFLATED
    ) as archive:
        snapshot = Path(scratch_name) / "snapshot.sqlite3"
        for name in names:
            book = works / name
            entry: dict[str, Any] = {"name": name, "title": name.removesuffix(PACKAGE_SUFFIX), "schemaVersion": None}
            for path, relative in _files(book):
                arcname = f"{BOOKS_DIR}/{name}/{relative}"
                if not _is_sqlite(path):
                    archive.write(path, arcname)
                    continue
                if _rebuildable(relative):
                    # `derived/` 里的是索引（全文、整理器……），坏了能重建（BACKUP2 第 6 条）：~~拍不下来就整个导出失败~~——作者的正文、设定、对话
                    # 都导不出。拍不下来的跳过它，导回去以后那边自己重建。
                    try:
                        _snapshot(path, snapshot)
                    except sqlite3.Error as exc:
                        _LOG.warning("data migration export: skipped a damaged index in %s reason=%s", name, type(exc).__name__)
                        continue
                    archive.write(snapshot, arcname)
                    continue
                _snapshot(path, snapshot)
                if relative == DB_FILENAME:
                    record = _work_record(snapshot)
                    if record is None:
                        raise MigrationRefused(500, "export_failed", f"书「{entry['title']}」读不出来（没有作品记录）。")
                    entry["title"] = record[0] or entry["title"]
                    entry["schemaVersion"] = record[1]
                archive.write(snapshot, arcname)
            books.append(entry)
        settings_file = user_settings_path()
        if settings_file.is_file():
            archive.writestr(f"{DATA_DIR}/{SETTINGS_NAME}", _settings_for_export(settings_file.read_bytes()))
        if data.is_dir():
            in_books = frozenset((works / name).resolve() for name in names)
            for top in sorted(data.iterdir(), key=lambda path: path.name):
                # 生效的那份设置上面已经放进 `data/settings.json` 了（设置可能不在 data 里：`NAVELSTAR_CONFIG_HOME`）。
                if _left_out(top.name) or top.name == SETTINGS_NAME or top.is_symlink() or top.resolve() in in_books:
                    continue
                if top.is_file():
                    sources: Iterator[tuple[Path, str]] = iter([(top, top.name)])
                else:
                    sources = ((path, f"{top.name}/{relative}") for path, relative in _files(top, in_books))
                for path, relative in sources:
                    arcname = f"{DATA_DIR}/{relative}"
                    if _is_sqlite(path):
                        _snapshot(path, snapshot)
                        archive.write(snapshot, arcname)
                    else:
                        archive.write(path, arcname)
        manifest = {
            "format": FORMAT,
            "formatVersion": FORMAT_VERSION,
            "appVersion": app_version(),
            "exportedAt": datetime.now().astimezone().isoformat(timespec="seconds"),
            "books": books,
            "worksRootSource": works_root_source(),
        }
        archive.writestr(MANIFEST_NAME, json.dumps(manifest, ensure_ascii=False, indent=2) + "\n")


def export_all() -> tuple[Path, str]:
    """导出全部：一份临时的 zip 和下载时的文件名。zip 归调用方删：``prepare_export`` 记下它，到点 / 下一次导出 / 程序退出时删。"""
    with one_at_a_time():
        stamp = datetime.now().astimezone()
        descriptor, name = tempfile.mkstemp(prefix="navelstar-migration-", suffix=".zip")
        os.close(descriptor)
        artifact = Path(name)
        try:
            _write_export(artifact)
        except MigrationRefused:
            artifact.unlink(missing_ok=True)
            raise
        except (OSError, sqlite3.Error, zipfile.LargeZipFile) as exc:
            artifact.unlink(missing_ok=True)
            raise MigrationRefused(500, "export_failed", f"打包时出错：{_reason(exc)}") from exc
        return artifact, f"NavelStar-数据迁移-{stamp:%Y%m%d-%H%M}.zip"


# 导出也分两步（10-30）：先打包（`prepare_export`，打包这一阵拿着上面那把锁），再按编号取那份做好的文件（`fetch_export`，只是把文件
# 发过去）。~~一条 GET 当场打包、打完就发~~：同一个地址再 GET 一遍（浏览器拿缓存去重新验证、DevTools / Playwright 补取响应体）
# 后端就整份再打一遍、打的那一阵锁攥着，作者拿到文件紧跟着选文件，撞上的是这一份没人要的，被说「正在进行」（e2e 10 次红 1 次）。
# 取文件不拿锁、不再打包：做好的文件在系统临时目录里（便携版是 data/tmp），导入碰不到它，发的时候不用挡导入。
# 同一个编号在保留的这一阵里重复取，回的都是同一份（CONTROL 10-30：重取、补取响应体都是真会有的第二次 GET；~~只认一次~~ 第二次就失败）。
# 里面有服务商的 Key 和全部的书，留得尽量短（CONTROL 10-30 定 2 分钟，重复取都在几秒内）：到点删、下一次导出删、程序正常退出删。
EXPORT_TTL_SECONDS = 2 * 60
NOT_PREPARED = "这份导出已经不在了（过了两分钟、又导出过一次，或者程序重启过），请重新导出。"


@dataclass
class _Prepared:
    token: str
    artifact: Path
    filename: str
    timer: threading.Timer


# 同一时刻只留一份（新导出一份，上一份就删掉）。
_PREPARED: dict[str, _Prepared] = {}
_PREPARED_LOCK = threading.Lock()


def _remove(prepared: _Prepared) -> None:
    """删掉一份做好的导出。删不掉的（Windows 上正在发的那一份开着）记一笔、不拦：便携版下次启动时 data/tmp 整个清空。"""
    prepared.timer.cancel()
    try:
        prepared.artifact.unlink(missing_ok=True)
    except OSError as exc:
        _LOG.warning("data migration: could not remove a prepared export reason=%s", type(exc).__name__)


def _expire(token: str) -> None:
    """到点：还是这一份就删（删在锁里：取文件那边要么取到、要么回 404，不会取到一个删了一半的）。"""
    with _PREPARED_LOCK:
        prepared = _PREPARED.get(token)
        if prepared is not None:
            del _PREPARED[token]
            _remove(prepared)


def _discard_prepared() -> None:
    """程序正常退出时把手上那一份删掉。"""
    with _PREPARED_LOCK:
        for prepared in list(_PREPARED.values()):
            _remove(prepared)
        _PREPARED.clear()


atexit.register(_discard_prepared)


def prepare_export() -> str:
    """导出第一步：打包（``export_all``），回取文件用的编号。上一份这时删掉；这一份 ``EXPORT_TTL_SECONDS`` 到点删。"""
    artifact, filename = export_all()
    token = secrets.token_hex(8)
    timer = threading.Timer(EXPORT_TTL_SECONDS, _expire, (token,))
    timer.daemon = True
    with _PREPARED_LOCK:
        for stale in list(_PREPARED.values()):
            _remove(stale)
        _PREPARED.clear()
        _PREPARED[token] = _Prepared(token, artifact, filename, timer)
        timer.start()
    return token


def fetch_export(token: str) -> tuple[Path, str]:
    """导出第二步：那份做好的 zip 和下载时的文件名。保留的这一阵里同一个编号取几次都是这一份，发完不删；不拿锁，也不再打包。"""
    with _PREPARED_LOCK:
        prepared = _PREPARED.get(token)
    if prepared is None:
        raise MigrationRefused(404, "export_not_found", NOT_PREPARED)
    return prepared.artifact, prepared.filename


# ---------------------------------------------------------------------------
# 导入第一步：解开、校验、摘要
# ---------------------------------------------------------------------------


@dataclass
class _Staged:
    token: str
    directory: Path
    created: float
    summary: dict[str, Any] | None = field(default=None)

    @property
    def contents(self) -> Path:
        return self.directory / "contents"


_STAGED: dict[str, _Staged] = {}


def _staging_root() -> Path:
    """暂存放在 data 的 ``tmp/`` 底下：和 data 同一个盘，换进去是改名；导出也不带它。没有就建，只给本人进（``backend/data_tmp.py``）。"""
    return private_tmp(app_data_dir().expanduser().resolve())


def _discard(staged: _Staged) -> None:
    _STAGED.pop(staged.token, None)
    shutil.rmtree(staged.directory, ignore_errors=True)


def _sweep() -> None:
    """一次只留一份暂存：新选一个文件，上一份（连同过期的、上次程序退出时留下的）清掉。"""
    for staged in list(_STAGED.values()):
        _discard(staged)
    for leftover in _staging_root().glob("migration-*"):
        shutil.rmtree(leftover, ignore_errors=True)


def begin_upload() -> tuple[str, Path]:
    """开一份新的暂存：回它的编号和上传的字节该写到哪里（写盘，不进内存：作者一份能有一两百 M）。"""
    _sweep()
    token = secrets.token_hex(8)
    directory = _staging_root() / f"migration-{token}"
    directory.mkdir(parents=True)
    _STAGED[token] = _Staged(token, directory, time.monotonic())
    return token, directory / "upload.zip"


def discard_upload(token: str) -> None:
    staged = _STAGED.get(token)
    if staged is not None:
        _discard(staged)


def _entry_name(info: zipfile.ZipInfo) -> str:
    """一个条目的名字。没打 UTF-8 标记的（Windows 自带的「压缩到 zip」）是本机编码的字节，``zipfile`` 一律按 cp437 解成了乱码：
    还原成字节，先试 UTF-8、再试 GBK。``orig_filename``：Windows 上 ``zipfile`` 会把反斜杠换成 /，GBK 的第二个字节可能正是反斜杠。
    """
    name = info.orig_filename
    if not info.flag_bits & _UTF8_NAME_FLAG:
        raw = name.encode("cp437")
        for encoding in ("utf-8", "gbk"):
            try:
                name = raw.decode(encoding)
                break
            except UnicodeDecodeError:
                continue
    return unicodedata.normalize("NFC", name.replace("\\", "/"))


def _safe_parts(name: str) -> list[str]:
    if name.startswith("/") or re.match(r"^[A-Za-z]:", name):
        raise _invalid(UNSAFE_PATH)
    parts = [part for part in name.split("/") if part not in ("", ".")]
    if ".." in parts:
        raise _invalid(UNSAFE_PATH)
    return parts


def _read_manifest(archive: zipfile.ZipFile, info: zipfile.ZipInfo) -> dict[str, Any]:
    try:
        manifest = json.loads(archive.read(info).decode("utf-8"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise _invalid(NOT_OURS) from exc
    if not isinstance(manifest, dict) or manifest.get("format") != FORMAT:
        raise _invalid(NOT_OURS)
    version = manifest.get("formatVersion")
    if not isinstance(version, int) or isinstance(version, bool):
        raise _invalid(NOT_OURS)
    if version > FORMAT_VERSION:
        raise _invalid(NEWER_FORMAT)
    return manifest


def _destination(kind: str, data_root: list[str], parts: list[str]) -> list[str] | None:
    """zip 里一个文件落到暂存的哪里（``books/<书>/…`` 或 ``data/…``）；不要的回 ``None``。"""
    if kind == "export":
        if parts[0] == BOOKS_DIR and len(parts) >= 3 and parts[1].endswith(PACKAGE_SUFFIX):
            return parts
        if parts[0] == DATA_DIR and len(parts) >= 2 and not _left_out(parts[1]):
            return parts
        return None
    if parts[: len(data_root)] != data_root:
        return None
    relative = parts[len(data_root):]
    if not relative or _left_out(relative[0]):
        return None
    if relative[0].endswith(PACKAGE_SUFFIX):
        return [BOOKS_DIR, *relative] if len(relative) >= 2 else None
    return [DATA_DIR, *relative]


def _wrapped_data_folder(
    entries: list[tuple[zipfile.ZipInfo, list[str]]], tops: set[str], top_files: set[str],
) -> str | None:
    """最上层只有一个文件夹、它底下有 ``data/``：回那个文件夹的名字。不是这样回 ``None``。"""
    if len(tops) != 1 or top_files:
        return None
    (top,) = tops
    return top if any(len(parts) > 2 and parts[1] == DATA_DIR for _, parts in entries) else None


def _unpack(upload: Path, contents: Path) -> tuple[str, dict[str, Any] | None]:
    """整个解开到 ``contents``（``books/`` 和 ``data/`` 两格）。回是哪一种（``export`` / ``dataFolder``）和导出文件的说明。

    先把每个条目的路径都看一遍再动手：有一条不安全，一个字节都不写。
    """
    try:
        archive = zipfile.ZipFile(upload)
    except (zipfile.BadZipFile, OSError) as exc:
        raise _invalid(NOT_A_ZIP) from exc
    with archive:
        entries: list[tuple[zipfile.ZipInfo, list[str]]] = []
        for info in archive.infolist():
            name = _entry_name(info)
            parts = _safe_parts(name)
            if not parts or "__MACOSX" in parts or any(_is_junk(part) for part in parts):
                continue
            entries.append((info, parts))
        manifest_info = next((info for info, parts in entries if parts == [MANIFEST_NAME]), None)
        manifest: dict[str, Any] | None = None
        # 旧版 data 从 zip 里哪一层开始：最上层就是 data 里那些东西（[]）、最上层是 `data/`、或者整个旧版本文件夹压的（[<它>, "data"]）。
        data_root: list[str] = []
        tops = {parts[0] for _, parts in entries if len(parts) > 1}
        top_files = {parts[0] for _, parts in entries if len(parts) == 1}
        wrapper = _wrapped_data_folder(entries, tops, top_files)
        if manifest_info is not None:
            kind = "export"
            manifest = _read_manifest(archive, manifest_info)
        elif DATA_DIR in tops:
            kind, data_root = "dataFolder", [DATA_DIR]
        elif SETTINGS_NAME in top_files or SKILLS_DIR_NAME in tops or any(top.endswith(PACKAGE_SUFFIX) for top in tops):
            kind = "dataFolder"
        elif wrapper is not None:
            # 整个旧版本文件夹压的（`NavelStar-xxx/data/…` 外加程序文件，CONTROL 10-11 补）：只取它底下 `data/` 里的，程序文件一概不管。
            kind, data_root = "dataFolder", [wrapper, DATA_DIR]
        else:
            raise _invalid(NOT_OURS)
        for info, parts in entries:
            if info.orig_filename.endswith(("/", "\\")) or parts[-1].endswith("-shm"):
                continue
            landed = _destination(kind, data_root, parts)
            if landed is None:
                continue
            target = contents.joinpath(*landed)
            target.parent.mkdir(parents=True, exist_ok=True)
            try:
                with archive.open(info) as source, target.open("wb") as sink:
                    copyfileobj(source, sink)
            except (zipfile.BadZipFile, EOFError) as exc:
                raise _invalid(BROKEN_ZIP) from exc
    return kind, manifest


def _fold_sidecars(root: Path) -> None:
    """旧版本开着时压的 zip：书旁边带着 ``-wal``（或者 ``-journal``）。和库放在一起先打开一次，让 sqlite 把它合进去，再校验。不能丢。"""
    for path in sorted(root.rglob("*")):
        if not path.is_file():
            continue
        for suffix in ("-wal", "-journal"):
            if not path.name.endswith(suffix):
                continue
            base = path.with_name(path.name[: -len(suffix)])
            if base.is_file():
                with closed_after(sqlite3.connect(base)) as connection:
                    connection.execute("SELECT count(*) FROM sqlite_master").fetchone()
                    connection.execute("PRAGMA wal_checkpoint(TRUNCATE)").fetchone()
            path.unlink(missing_ok=True)
            base.with_name(f"{base.name}-shm").unlink(missing_ok=True)


def _sqlite_ok(path: Path, check: str) -> bool:
    try:
        with closed_after(sqlite3.connect(path)) as connection:
            return connection.execute(f"PRAGMA {check}").fetchone() == ("ok",)
    except sqlite3.Error:
        return False


def _check_books(contents: Path) -> list[dict[str, Any]]:
    """每一本书：名字用得了、有 ``work.sqlite3``、库是好的、表结构不比这个程序新。好的那几本切成 WAL（同 ``package_transfer``）。"""
    books: list[dict[str, Any]] = []
    root = contents / BOOKS_DIR
    if not root.is_dir():
        return books
    for book in sorted(root.iterdir(), key=lambda path: path.name):
        name = book.name
        stem = name.removesuffix(PACKAGE_SUFFIX)
        if not book.is_dir() or not stem.strip() or name.startswith("."):
            raise _invalid(f"这份文件里有一本书的文件夹名用不了：{name}")
        work = book / DB_FILENAME
        if not work.is_file():
            raise _invalid(f"书「{stem}」里没有 {DB_FILENAME}，没有导入。")
        for path in sorted(book.rglob("*")):
            check = "integrity_check" if path == work else "quick_check"
            if path.is_file() and _is_sqlite(path) and not _sqlite_ok(path, check):
                if _rebuildable(path.relative_to(book).as_posix()):
                    # 索引坏了（之前那一版导出时没跳过的）：不装它、照常导入，这边自己重建（BACKUP2 第 6 条）。
                    _LOG.warning("data migration import: dropped a damaged index in %s", name)
                    path.unlink()
                    continue
                raise _invalid(f"书「{stem}」的数据坏了（{path.relative_to(book).as_posix()} 校验不过），没有导入。")
        try:
            title, version = book_record(work)
        except BookRefused as exc:
            if exc.code == "too_new":
                raise _invalid(f"这份数据来自更新的版本（书「{exc.title or stem}」），这个版本打不开，请用新版本导入。") from exc
            raise _invalid(f"书「{stem}」不完整（{DB_FILENAME} 里没有作品记录），没有导入。") from exc
        make_wal(work)
        books.append({"name": name, "title": title or stem, "schemaVersion": version})
    return books


def _incoming_settings(contents: Path) -> dict[str, Any] | None:
    path = contents / DATA_DIR / SETTINGS_NAME
    if not path.is_file():
        return None
    try:
        value = json.loads(path.read_bytes().decode("utf-8-sig"))
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise _invalid(BAD_SETTINGS) from exc
    if not isinstance(value, dict):
        raise _invalid(BAD_SETTINGS)
    version = value.get("version", 1)
    if not isinstance(version, int) or isinstance(version, bool):
        raise _invalid(BAD_SETTINGS)
    if version > USER_SETTINGS_VERSION:
        raise _invalid(NEWER_SETTINGS)
    return value


def _check(contents: Path) -> tuple[list[dict[str, Any]], dict[str, Any] | None]:
    _fold_sidecars(contents)
    return _check_books(contents), _incoming_settings(contents)


def _is_a_data_folder(path: str) -> bool:
    """一条路径最后一段是不是 ``data``（不分大小写）：旧设置里的作品文件夹常常就指着旧版本自己的 data（作者本机就是），书就在这份
    zip 里，不能说它们不在。``/`` 和 ``\\`` 都当分隔：Windows 的路径可能拿到 Mac 上导，反过来也一样；末尾多一个分隔符也算。"""
    parts = [part for part in re.split(r"[\\/]+", path.strip()) if part]
    return bool(parts) and parts[-1].lower() == DATA_DIR


def _summary(
    staged: _Staged, kind: str, manifest: dict[str, Any] | None, books: list[dict[str, Any]],
    settings: dict[str, Any] | None,
) -> dict[str, Any]:
    works = checked_works_root("导入")
    skills_here = app_data_dir().expanduser().resolve() / SKILLS_DIR_NAME
    incoming_skills = staged.contents / DATA_DIR / SKILLS_DIR_NAME
    skills = (
        [
            {"name": entry.name, "replaces": (skills_here / entry.name).exists()}
            for entry in sorted(incoming_skills.iterdir(), key=lambda path: path.name)
            if not _is_junk(entry.name)
        ]
        if incoming_skills.is_dir()
        else []
    )
    profiles = normalize_user_settings(settings).get("profiles") if settings is not None else None
    warnings: list[str] = []
    if not books:
        warnings.append("这份文件里没有书。")
    old_root = settings.get("worksRoot") if settings is not None else None
    if kind == "dataFolder" and isinstance(old_root, str) and old_root.strip() and not _is_a_data_folder(old_root):
        # 作者朋友 10-11 那件事：书在旧设置指的那个文件夹里，不在 data 里。压 data 文件夹不会带上它们。
        warnings.append(f"旧设置里的作品文件夹是 {old_root.strip()}，那里的书不在这份文件里，这次导不进来。")
    version = manifest.get("appVersion") if manifest is not None else None
    return {
        "token": staged.token,
        "source": kind,
        "appVersion": version if isinstance(version, str) and version else None,
        "books": [
            {"name": book["name"], "title": book["title"], "replaces": (works / book["name"]).exists()} for book in books
        ],
        "hasSettings": settings is not None,
        "profileCount": len([item for item in profiles if isinstance(item, dict)]) if isinstance(profiles, list) else 0,
        "skills": skills,
        "warnings": warnings,
    }


def _unpack_and_check(upload: Path, contents: Path) -> tuple[str, dict[str, Any] | None, list[dict[str, Any]], dict[str, Any] | None]:
    """导入和「导入前那份备份」走同一套：整个解开、合 WAL、校验。不过就抛 ``MigrationRefused``（422）。"""
    try:
        kind, manifest = _unpack(upload, contents)
        books, settings = _check(contents)
    except MigrationRefused:
        raise
    except (OSError, sqlite3.Error, zipfile.BadZipFile, EOFError) as exc:
        raise _invalid(f"这份文件解不开：{_reason(exc)}") from exc
    return kind, manifest, books, settings


def stage_import(token: str) -> dict[str, Any]:
    """第一步：上传的那份整个解开、校验，放在暂存里，回一份摘要。不过就清掉暂存、回一句人话；这边的数据什么都不动。"""
    staged = _STAGED.get(token)
    if staged is None:
        raise MigrationRefused(404, "migration_not_found", NOT_STAGED)
    upload = staged.directory / "upload.zip"
    try:
        kind, manifest, books, settings = _unpack_and_check(upload, staged.contents)
        upload.unlink(missing_ok=True)
        staged.summary = _summary(staged, kind, manifest, books, settings)
    except BaseException:
        _discard(staged)
        raise
    return staged.summary


def cancel_import(token: str) -> None:
    """第二步之前取消：暂存清掉，这边什么都不变。已经不在了也算取消了。"""
    discard_upload(token)


# ---------------------------------------------------------------------------
# 导入第二步：先备份，再换进去
# ---------------------------------------------------------------------------

# Windows：文件开着时改名会被拒（杀毒、刚关的连接），通常一眨眼就放开。同 `settings._replace_retrying`。
_RENAME_ATTEMPTS = 10
_RENAME_RETRY_SECONDS = 0.05


def _rename(source: Path, target: Path) -> None:
    for attempt in range(1, _RENAME_ATTEMPTS + 1):
        try:
            os.rename(source, target)
            return
        except PermissionError:
            if attempt == _RENAME_ATTEMPTS:
                raise
            time.sleep(_RENAME_RETRY_SECONDS)


def _verify(archive: Path, scratch: Path) -> None:
    """导入前那份备份要能原样导回来：和导入一样整个解开、校验一遍。"""
    try:
        _unpack_and_check(archive, scratch)
    finally:
        shutil.rmtree(scratch, ignore_errors=True)


def _write_backup(data: Path, token: str) -> Path:
    """导入前先把现在的全部数据照导出那样存一份：``data/迁移备份/导入前-<年月日-时分秒>.zip``。写不成、校验不过，整个导入不动手。"""
    folder = data / BACKUP_DIR_NAME
    stamp = datetime.now().astimezone().strftime("%Y%m%d-%H%M%S")
    final = folder / f"导入前-{stamp}.zip"
    suffix = 2
    while final.exists():
        final = folder / f"导入前-{stamp}-{suffix}.zip"
        suffix += 1
    partial = folder / f".{final.name}.partial"
    try:
        folder.mkdir(parents=True, exist_ok=True)
        _write_export(partial)
        _verify(partial, _staging_root() / f"migration-check-{token}")
        _replace_retrying(partial, final)
    except MigrationRefused as exc:
        partial.unlink(missing_ok=True)
        raise MigrationRefused(500, "backup_failed", f"没能先把现在的数据另存一份（{exc.detail}），这次导入什么都没动。") from exc
    except (OSError, sqlite3.Error, zipfile.LargeZipFile) as exc:
        partial.unlink(missing_ok=True)
        raise MigrationRefused(500, "backup_failed", f"没能先把现在的数据另存一份（{_reason(exc)}），这次导入什么都没动。") from exc
    return final


def _plan(staged: _Staged, works: Path, data: Path) -> list[tuple[Path, Path]]:
    """要换进去的每一样：（暂存里的那一份，它要去的地方）。书进作品文件夹；技能一个一个换；data 里别的东西按最上层一项一项换。"""
    plan: list[tuple[Path, Path]] = []
    books = staged.contents / BOOKS_DIR
    if books.is_dir():
        plan += [(book, works / book.name) for book in sorted(books.iterdir(), key=lambda path: path.name)]
    taken = {destination for _, destination in plan}
    incoming = staged.contents / DATA_DIR
    if not incoming.is_dir():
        return plan
    for entry in sorted(incoming.iterdir(), key=lambda path: path.name):
        if entry.name == SETTINGS_NAME:
            continue
        if entry.name == SKILLS_DIR_NAME and entry.is_dir():
            plan += [
                (skill, data / SKILLS_DIR_NAME / skill.name)
                for skill in sorted(entry.iterdir(), key=lambda path: path.name)
            ]
            continue
        destination = data / entry.name
        # 作品文件夹在 data 里面（设置填的是 data 底下的一个文件夹）：同名那一项不换，换了就把刚放进去的书一起换走了。
        # 作品文件夹就是 data 时，和书同名的那一项让给书。
        if destination == works or destination in works.parents or destination in taken:
            continue
        plan.append((entry, destination))
    return plan


def _swap_in(staged: _Staged, works: Path, data: Path, generation: int, backup: Path) -> None:
    """换进去：先把每一样挪到它要去的那个盘上的暂放处备齐（这一步不碰现有的东西），再一口气改名换上；中途出错，照记下的改名一笔一笔倒回去。"""
    plan = _plan(staged, works, data)
    settings = _incoming_settings(staged.contents)
    holdings: dict[Path, Path] = {}

    def holding(destination: Path) -> Path:
        root = works if destination.parent == works else data
        return holdings.setdefault(root, root / f"{_HOLDING_PREFIX}{staged.token}")

    ready: list[tuple[Path, Path, Path]] = []
    try:
        for index, (incoming, destination) in enumerate(plan):
            slot = holding(destination)
            new = slot / "new" / str(index) / destination.name
            new.parent.mkdir(parents=True, exist_ok=True)
            # 作品文件夹和 data 不在一个盘上时这一步是拷，慢一点；拷完之前现有的东西一样都没动。
            shutil.move(str(incoming), str(new))
            ready.append((new, destination, slot / "old" / str(index) / destination.name))
    except OSError as exc:
        for slot in holdings.values():
            shutil.rmtree(slot, ignore_errors=True)
        raise MigrationRefused(
            500, "migration_failed", f"导入没有做成（{_reason(exc)}），现在的数据都没动。导入前的备份在 {backup}。",
        ) from exc

    journal: list[tuple[Path, Path]] = []
    try:
        for new, destination, old in ready:
            destination.parent.mkdir(parents=True, exist_ok=True)
            if destination.exists() or destination.is_symlink():
                old.parent.mkdir(parents=True, exist_ok=True)
                _rename(destination, old)
                journal.append((destination, old))
            _rename(new, destination)
            journal.append((new, destination))
        books_after = set(package_names(works))
        adopt_imported_settings(settings, generation, books_after)
    except OSError as exc:
        stuck: list[Path] = []
        for source, target in reversed(journal):
            try:
                _rename(target, source)
            except OSError:
                # 倒不回去的那一笔，说的是作者看得见的那个位置（不是暂放处里的那一份）。
                held = any(slot in source.parents for slot in holdings.values())
                stuck.append(target if held else source)
        if not stuck:
            for slot in holdings.values():
                shutil.rmtree(slot, ignore_errors=True)
            raise MigrationRefused(
                500, "migration_failed",
                f"导入中途出错（{_reason(exc)}），已经全部换回导入前的样子。导入前的备份在 {backup}。",
            ) from exc
        _LOG.error("data migration: rollback left %d item(s) in place", len(stuck))
        raise MigrationRefused(
            500, "migration_incomplete",
            f"导入中途出错（{_reason(exc)}），有几样没能换回去：{'、'.join(str(path) for path in stuck)}。"
            f"导入前的备份在 {backup}，可以拿它再导入一次换回来。",
        ) from exc
    for slot in holdings.values():
        try:
            shutil.rmtree(slot)
        except OSError as exc:
            _LOG.warning("data migration: could not remove %s reason=%s", slot.name, type(exc).__name__)


def commit_import(token: str, close_current: Callable[[], int]) -> dict[str, Any]:
    """第二步：导入。

    1. 先问：暂存还在、作品文件夹在（指定的不在就不做）、没有协作轮在跑；
    2. 照导出把现在的全部数据存一份到 ``data/迁移备份/``，校验过才往下走；
    3. 关掉开着的那本书（``close_current``：后端不再开着任何一本、代次加一，回新的代次）；
    4. 换进去：文件里的赢，这边另有的留着；同名换下来的旧东西不留在原处，它们都在第 2 步那份备份里；
    5. 全局设置换成文件里的，本机那几格留这边的（``adopt_imported_settings``）。

    第 1、2 步不做的，暂存留着，作者可以等一下再点一次；从第 3 步起，不管成没成暂存都清掉。
    """
    staged = _STAGED.get(token)
    if staged is None or staged.summary is None:
        raise MigrationRefused(404, "migration_not_found", NOT_STAGED)
    if time.monotonic() - staged.created > STAGING_TTL_SECONDS:
        _discard(staged)
        raise MigrationRefused(404, "migration_not_found", NOT_STAGED)
    works = checked_works_root("导入")
    data = app_data_dir().expanduser().resolve()
    if collab.any_round_running():
        raise MigrationRefused(409, "round_running", ROUND_RUNNING)
    # 默认的 data 不在：那是还没建过，照旧建出来（同 `POST /packages`）。
    works.mkdir(parents=True, exist_ok=True)
    data.mkdir(parents=True, exist_ok=True)
    backup = _write_backup(data, token)
    generation = close_current()
    try:
        _swap_in(staged, works, data, generation, backup)
    finally:
        _discard(staged)
    return {"books": len(staged.summary["books"]), "backup": str(backup), "generation": generation}


__all__ = [
    "MigrationRefused",
    "begin_upload",
    "busy",
    "cancel_import",
    "checked_works_root",
    "commit_import",
    "discard_upload",
    "export_all",
    "fetch_export",
    "one_at_a_time",
    "prepare_export",
    "stage_import",
]
