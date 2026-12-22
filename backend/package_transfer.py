"""Export and import helpers for complete ``.navelstar`` packages.

Import validates the staged archive before moving the old package aside as a
filesystem backup. The validated portable assets become the new live package;
the old package's settings file is copied forward, while history and derived
files remain with the backup or are rebuilt respectively.

索引器的结果（`derived/organizer.sqlite3`）是 `derived/` 里唯一跟着作品包走的（CONTROL 10-26 替作者定）：它只有字、很小，
重做一本要几百次调用、花作者的额度；导入以后照样按正文哈希认过期，对得上的不重做、改过的过期。向量索引照旧不带。
它坏了不挡导出也不挡导入：导出时不带、导入时不装，那边从头索引（派生的，删了能重建）。

**导出时勾选带哪几样**（单 34，作者 11-10 批，合同 `contracts/export-pick.json`）：正文和设定（`work.sqlite3`）必带；协作对话（显示中、已归档的）、
已删除的协作对话（单 35）、历史版本、索引、模型设置各一个勾（`ExportChoice`）。不带的从**导出时的副本**里去掉（`VACUUM INTO` 到临时目录那一套，
在线的书一个字不动）：
- 不带协作对话 / 不带已删除的：副本里的协作库删掉那几轮 / 那几条连同它们的提议、提议指着的墓碑、AI 原稿、采纳打的点、挂在那几轮上的记录、交接单、
  替身那几步（`_strip_conversations`，照单 35 之前真删一轮那一套），压进过那几轮的压缩摘要整份去掉（`_drop_summaries`），沾了那几轮的交接单整张去掉
  （`_drop_handoffs`），全自动里产出那几轮的那几步、目标那一轮去掉了的那一次全自动整行去掉（`_drop_auto_steps`）；作者自己删东西留的
  墓碑、全局锁定、AI 模式这几样不是对话，照带。删完再 `VACUUM` 一遍：SQLite 删掉的行原样留在空闲页里，不 VACUUM 的话 zip 里照样翻得出那几轮的原文。
- 调试页那一份记录（`DEBUG_RECORD_TABLES`）：**一律不带**，几个勾怎么选都清空（`_strip_copy`），见那一格的说明。
- 不带历史：`history/` 整个不进包（索引库和每一份快照）；不带索引：`derived/organizer.sqlite3` 不进包。
- 带模型设置：包里多一份 `model-settings.json`（这台电脑上全部档案，连 API 密钥，`settings.model_settings_for_export`）。密钥不进日志、
  不进报错、不进回包。导入时不自动加：回包只说包里有几个档案（`modelSettings`），作者点了才调「加进来」那一条（`settings.add_imported_model_settings`，
  不覆盖已有的）；包里那一份在这之前只放在进程里（`PendingModelSettings`），不写进书。
"""

from __future__ import annotations

import io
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
import zipfile
import zlib
from collections.abc import Callable, Sequence
from dataclasses import dataclass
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
# 勾了「包含模型设置」时包里多的那一份（见模块说明）。
MODEL_SETTINGS_FILE = "model-settings.json"
# 调试页那一份记录（`request_record`：每一轮第一次请求真发给 AI 的系统提示、工具、重发的历史、这一轮那几条，`collab` 里这三张）：作品包里**一律
# 不带**，几个勾怎么选都清空，连「全都带」也清（作者 11-18 选「先修再发」，单子 order-export-debug-records）。只按轮次删不够：`request_message` /
# `request_fixed` 按内容的哈希存、没有轮次那一列；留下来的轮次的 `history_json` 还指着被去掉那几轮的消息（第 N+1 轮重发的历史里带着第 N 轮）。
# 表本身留着（导入的那一头照常打开），那边调试页这几轮照实说「记录之前」。
DEBUG_RECORD_TABLES = ("round_request", "request_message", "request_fixed")


class ArchiveDamaged(PackageError):
    """包本身坏了：不是 zip、解压校验不过、里面的库打不开或校验不过、条目名不合法。导入照旧回 422 `invalid_package`（`PackageError` 那一支）；
    书架上「从备份恢复」（`backup_restore`）按类认，各说各的原因。"""


class BookIncomplete(PackageError):
    """包里没有 work.sqlite3，或者它里面没有作品记录（`NOT_A_WHOLE_BOOK`）。"""


class BookTooNew(PackageError):
    """包里的书是比这个程序新的版本写的（`FROM_A_NEWER_VERSION`）。`title`：那本书的书名（读得出来的话）。"""

    def __init__(self, message: str, title: str | None) -> None:
        super().__init__(message)
        self.title = title


_ZIP_BROKEN = (zipfile.BadZipFile, zlib.error, EOFError)
"""读 zip 时「这份文件坏了」的那几种：CRC 对不上是 `BadZipFile`，压缩流坏了是 `zlib.error`，截断在一个条目中间是 `EOFError`。"""


@dataclass(frozen=True)
class ExportChoice:
    """导出带哪几样（单 34）。缺省照 exp 的建议：协作对话带、已删除的不带、历史带、索引带、模型设置不带（作者看截图定）。`deleted_collab` 只在
    `collab` 带的时候才有意思：不带协作对话就一条都不带。"""

    collab: bool = True
    deleted_collab: bool = False
    history: bool = True
    index: bool = True
    model_settings: bool = False


def _connect_copy(path: Path) -> sqlite3.Connection:
    connection = sqlite3.connect(path)
    connection.row_factory = sqlite3.Row
    return connection


def _columns(connection: sqlite3.Connection, table: str) -> set[str]:
    return {str(row[1]) for row in connection.execute(f"PRAGMA table_info({table})")}


def _marks(count: int) -> str:
    return ",".join("?" for _ in range(count))


def _strip_copy(collab: Path, *, keep_shown: bool, keep_deleted: bool) -> None:
    """导出那一份副本（`collab`，已经 VACUUM INTO 到临时目录的那一个）里去掉不带的：不带的对话（`_strip_conversations`），和调试页那一份记录
    （`DEBUG_RECORD_TABLES`，一律清空，「全都带」也清）。删完 `VACUUM`：删掉的行原样留在空闲页里，不 VACUUM 的话 zip 里照样翻得出原文。
    **只碰这一份副本**；在线的书由调用方保证一个字不动。"""
    with closed_after(_connect_copy(collab)) as connection:
        tables = {str(row[0]) for row in connection.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        _strip_conversations(connection, tables, keep_shown=keep_shown, keep_deleted=keep_deleted)
        for table in DEBUG_RECORD_TABLES:
            if table in tables:
                connection.execute(f"DELETE FROM {table}")
        connection.commit()
        connection.execute("VACUUM")


def _strip_conversations(connection: sqlite3.Connection, tables: set[str], *, keep_shown: bool, keep_deleted: bool) -> None:
    """副本里去掉不带的对话：`keep_shown` False 是全部对话都去掉（显示中、已归档、已删除）；`keep_deleted` False 是去掉已删除的（单删的轮次、
    整条删的对话）。一起去掉的：那几轮的提议（`change_set` / `change_item`）、提议的采纳记录指着的墓碑（`tombstone` / `tombstone_spent`）、
    AI 原稿（`change_item_original`）、采纳打的点（`adopt_point`）、所有挂着 `round_id` 的记录、替身挂在那几轮后面的那几步（`auto_step`）、
    沾了那几轮的交接单（`_drop_handoffs`；整条去掉的连同这条对话的全部，所有挂着 `thread_id` 的）、压进过那几轮的压缩摘要（`_drop_summaries`）、
    全自动里产出那几轮的那几步和目标那一轮去掉了的那一次全自动（`_drop_auto_steps`）。
    不提交、不 VACUUM（`_strip_copy` 收尾）。"""
    if keep_shown and keep_deleted:
        return
    if "thread" not in tables or "round" not in tables:
        return
    thread_cols, round_cols = _columns(connection, "thread"), _columns(connection, "round")
    if not keep_shown:
        threads = [str(row[0]) for row in connection.execute("SELECT id FROM thread")]
    else:
        threads = [str(row[0]) for row in connection.execute("SELECT id FROM thread WHERE status='deleted'")] if "status" in thread_cols else []
    rounds = [str(row[0]) for row in connection.execute(
        f"SELECT id FROM round WHERE thread_id IN ({_marks(len(threads))})", threads)] if threads else []
    if keep_shown and "deleted_at" in round_cols:
        rounds += [str(row[0]) for row in connection.execute("SELECT id FROM round WHERE deleted_at IS NOT NULL")]
    rounds = sorted(set(rounds))
    if not threads and not rounds:
        return
    _drop_proposals(connection, tables, threads, rounds)
    _drop_summaries(connection, tables, rounds)
    # 这两样要在下面按轮次删之前判：要读 `round_auto`、`auto_step` 里挂在被去掉那几轮上的行。
    _drop_handoffs(connection, tables, rounds)
    _drop_auto_steps(connection, tables, rounds)
    for table in sorted(tables - {"round", "thread", "change_set", "change_item"}):
        columns = _columns(connection, table)
        if rounds and "round_id" in columns:
            connection.execute(f"DELETE FROM {table} WHERE round_id IN ({_marks(len(rounds))})", rounds)
        if rounds and "after_round_id" in columns:
            connection.execute(f"DELETE FROM {table} WHERE after_round_id IN ({_marks(len(rounds))})", rounds)
        if rounds and "created_round_id" in columns:
            connection.execute(f"DELETE FROM {table} WHERE created_round_id IN ({_marks(len(rounds))})", rounds)
        if threads and "thread_id" in columns:
            connection.execute(f"DELETE FROM {table} WHERE thread_id IN ({_marks(len(threads))})", threads)
    if rounds:
        connection.execute(f"DELETE FROM round WHERE id IN ({_marks(len(rounds))})", rounds)
    if threads:
        connection.execute(f"DELETE FROM thread WHERE id IN ({_marks(len(threads))})", threads)


def _drop_summaries(connection: sqlite3.Connection, tables: set[str], rounds: Sequence[str]) -> None:
    """压缩摘要（`thread_summary`）只挂着 `thread_id`，可 `program_block` 里是压进去那几轮作者的原话逐字（`ai_block` 是模型归纳的那几轮）：
    压进去的轮次（`covered_json`）里有一轮这次去掉了，整份摘要去掉，那条对话本身留着。作废了的（删了压进去的那一轮就作废，`collab.
    _rounds_visibility_changed`，行还在）、换掉的、撤回的一样。读不出压了哪几轮的也去掉。整条去掉的对话按 `thread_id` 那一支走。"""
    if not rounds or "thread_summary" not in tables:
        return
    dropped = set(rounds)
    doomed: list[str] = []
    for row in connection.execute("SELECT id, covered_json FROM thread_summary"):
        try:
            covered = json.loads(row["covered_json"])
        except (TypeError, ValueError):
            covered = None
        if not isinstance(covered, list) or dropped & {str(one) for one in covered}:
            doomed.append(str(row["id"]))
    if doomed:
        connection.execute(f"DELETE FROM thread_summary WHERE id IN ({_marks(len(doomed))})", doomed)


def _drop_handoffs(connection: sqlite3.Connection, tables: set[str], rounds: Sequence[str]) -> None:
    """交接单（`handoff`）沾了这次去掉的轮次就整张去掉（CONTROL 11-18 定，单子 order-export-deleted-leftovers）：`created_round_id`、
    `updated_round_id`、`author_words_json` 里任一条的 `roundId`（起草到批准那几轮作者的原话）是去掉的轮次。不只删那几条原话：`handoff_json`
    只存最后一版，退不回被去掉那一轮之前的样子。原话那几条要一条条看：中间一轮改过、后来又被留下的一轮改了，`updated_round_id` 是留下的那一轮。
    读不出 `author_words_json` 的也去掉。整条去掉的对话按 `thread_id` 那一支走。"""
    if not rounds or "handoff" not in tables:
        return
    dropped = set(rounds)
    doomed: list[str] = []
    for row in connection.execute("SELECT id, created_round_id, updated_round_id, author_words_json FROM handoff"):
        touched = {str(one) for one in (row["created_round_id"], row["updated_round_id"]) if one is not None}
        try:
            words = json.loads(row["author_words_json"])
        except (TypeError, ValueError):
            words = None
        if isinstance(words, list):
            touched |= {str(one.get("roundId")) for one in words if isinstance(one, dict) and one.get("roundId") is not None}
        if not isinstance(words, list) or touched & dropped:
            doomed.append(str(row["id"]))
    if doomed:
        connection.execute(f"DELETE FROM handoff WHERE id IN ({_marks(len(doomed))})", doomed)


def _drop_auto_steps(connection: sqlite3.Connection, tables: set[str], rounds: Sequence[str]) -> None:
    """全自动的替身那几步（`auto_step`）里留着的被去掉那几轮的原话，整行去掉（CONTROL 11-18 定，单子 order-export-deleted-leftovers）：
    - 被去掉的一轮是替身说的（`round_auto` 有它：`run_id`、`step` = k）：产出它的那一行（同一条对话、同一个 `run_id`、`step` = k，`next_json` 里
      那句就是这一轮作者那一栏的原话）去掉。按 `run_id` + `step` 对，不按 `after_round_id` 往后数（停过、出过错的步数对不齐）。
    - 一次全自动（`run_id`）里 `step` 最小那一行的 `after_round_id` 是第 0 步那一轮（作者写目标的那一轮，前端 `startAuto` 发的就是目标；每一行的
      `goal` 都存着这句话）：它被去掉，这一次全自动的 `auto_step` 全部去掉。
    挂在被去掉那几轮后面的（`after_round_id`）照下面通用那一支去掉。不清成 null / 空串：前端没走过那种形状。"""
    if not rounds or "auto_step" not in tables:
        return
    dropped = sorted(set(rounds))
    marks = _marks(len(dropped))
    # 先认哪几次全自动的目标那一轮去掉了，再删产出那几轮的行：先删的话，`step` 最小那一行可能已经不在了，换成挂在被去掉那一轮后面的下一行，
    # 整次全自动就被误删（单删的是第 1 步替身说的那一轮时）。
    runs = connection.execute(
        f"SELECT DISTINCT a.thread_id, a.run_id FROM auto_step a WHERE a.after_round_id IN ({marks}) AND a.step=("
        f"SELECT MIN(b.step) FROM auto_step b WHERE b.thread_id=a.thread_id AND b.run_id=a.run_id)", dropped).fetchall()
    if {"round_auto", "round"} <= tables:
        connection.execute(
            f"DELETE FROM auto_step WHERE id IN (SELECT a.id FROM auto_step a JOIN round_auto r ON r.run_id=a.run_id AND r.step=a.step "
            f"JOIN round o ON o.id=r.round_id AND o.thread_id=a.thread_id WHERE r.round_id IN ({marks}))", dropped)
    for thread_id, run_id in runs:
        connection.execute("DELETE FROM auto_step WHERE thread_id=? AND run_id=?", (thread_id, run_id))


def _drop_proposals(connection: sqlite3.Connection, tables: set[str], threads: Sequence[str], rounds: Sequence[str]) -> None:
    """去掉这几轮 / 这几条对话提的提议，连同它们指着的墓碑、AI 原稿、采纳打的点（照单 35 之前 `collab._delete_proposals` 那一套）。"""
    if not {"change_set", "change_item"} <= tables:
        return
    clauses, params = [], []
    if threads:
        clauses.append(f"thread_id IN ({_marks(len(threads))})")
        params += list(threads)
    if rounds:
        clauses.append(f"round_id IN ({_marks(len(rounds))})")
        params += list(rounds)
    set_ids = [str(row[0]) for row in connection.execute(f"SELECT id FROM change_set WHERE {' OR '.join(clauses)}", params)]
    if not set_ids:
        return
    tombstones: list[str] = []
    for row in connection.execute(f"SELECT application_json FROM change_item WHERE set_id IN ({_marks(len(set_ids))})", set_ids):
        try:
            application = json.loads(row["application_json"]) if row["application_json"] else None
        except (TypeError, ValueError):
            application = None
        tombstone = application.get("tombstoneId") if isinstance(application, dict) else None
        if isinstance(tombstone, str) and tombstone:
            tombstones.append(tombstone)
    if tombstones and "tombstone" in tables:
        connection.execute(f"DELETE FROM tombstone WHERE id IN ({_marks(len(tombstones))})", tombstones)
    if tombstones and "tombstone_spent" in tables:
        connection.execute(f"DELETE FROM tombstone_spent WHERE tombstone_id IN ({_marks(len(tombstones))})", tombstones)
    if "change_item_original" in tables:
        connection.execute(
            f"DELETE FROM change_item_original WHERE item_id IN (SELECT id FROM change_item WHERE set_id IN ({_marks(len(set_ids))}))", set_ids)
    if "adopt_point" in tables:
        connection.execute(f"DELETE FROM adopt_point WHERE set_id IN ({_marks(len(set_ids))})", set_ids)
    connection.execute(f"DELETE FROM change_item WHERE set_id IN ({_marks(len(set_ids))})", set_ids)
    connection.execute(f"DELETE FROM change_set WHERE id IN ({_marks(len(set_ids))})", set_ids)


def _vacuum_into(source: Path, destination: Path) -> None:
    destination.parent.mkdir(parents=True, exist_ok=True)
    connection = sqlite3.connect(source)
    try:
        connection.execute("VACUUM INTO ?", (str(destination),))
    finally:
        connection.close()


def export_package(package: str | Path, choice: ExportChoice | None = None) -> Path:
    """Create a zip artifact containing all portable package assets.

    `choice`（单 34）：带哪几样；不给是 `ExportChoice()` 的缺省。不带的从副本里去掉，见模块说明。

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
            choice = choice or ExportChoice()
            for relative in _SQLITE_ASSETS:
                source = root / relative
                if relative.startswith("history/") and not choice.history:
                    continue
                if source.is_file():
                    _vacuum_into(source, staging / relative)
            if (staging / "collab.sqlite3").is_file():
                _strip_copy(staging / "collab.sqlite3", keep_shown=choice.collab, keep_deleted=choice.collab and choice.deleted_collab)
            organizer = root / _ORGANIZER_ASSET
            if organizer.is_file() and choice.index:
                try:
                    _vacuum_into(organizer, staging / _ORGANIZER_ASSET)
                except sqlite3.Error as exc:
                    (staging / _ORGANIZER_ASSET).unlink(missing_ok=True)
                    _LOG.warning("export: organizer store skipped reason=%s", type(exc).__name__)
            history_dir = root / "history"
            if history_dir.is_dir() and choice.history:
                for source in history_dir.glob("*.sqlite3"):
                    if source.name == "index.sqlite3":
                        continue
                    destination = staging / "history" / source.name
                    destination.parent.mkdir(parents=True, exist_ok=True)
                    destination.write_bytes(source.read_bytes())
            if choice.model_settings:
                from .settings import model_settings_for_export
                # 里面有 API 密钥：只写进包，不进日志、不进报错。
                (staging / MODEL_SETTINGS_FILE).write_bytes(json.dumps(model_settings_for_export(), ensure_ascii=False).encode("utf-8"))
            with zipfile.ZipFile(artifact, "w", compression=zipfile.ZIP_DEFLATED) as archive:
                for source in staging.rglob("*"):
                    if source.is_file():
                        archive.write(source, source.relative_to(staging).as_posix())
        return artifact
    except BaseException:
        artifact.unlink(missing_ok=True)
        raise


def _file_bytes(path: Path) -> int:
    """一个库在盘上占多少（连同还没收进主文件的 `-wal`）。"""
    total = 0
    for one in (path, path.with_name(path.name + "-wal")):
        if one.is_file():
            total += one.stat().st_size
    return total


def export_parts(package: str | Path) -> dict[str, Any]:
    """导出前那一问（`GET /packages/export/parts`，单 34）：每一样多大（字节，进包之前、没压缩的大小）。

    - `core`（正文和设定，必带）：作品库，加上协作库里不是对话的那一截（作者自己删东西留的墓碑、全局锁定……）；
    - `collab` / `deletedCollab`：协作库**真做一份副本**量的——整份副本、去掉已删除以后、去掉全部对话以后各 VACUUM 一次，两两相减（量的副本
      512 字节一页，颗粒细一点；真进包的那一份页大小照原来的，所以差个几百字节）。三份都先清掉调试页的记录，同真进包的（`DEBUG_RECORD_TABLES`）；
    - `history`：`history/` 下每一个库的大小（索引 + 每一份快照）；`index`：索引库的大小；
    - `modelSettings`：写进包的那一份有多大，另回几个档案、几个带着 API 密钥（`modelSettings`）——不回任何一格的内容。
    只读，在线的书一个字不动。"""
    from .settings import model_settings_for_export, model_settings_summary

    root = package_db_path(package).parent
    base = shown = full = 0
    collab = root / "collab.sqlite3"
    if collab.is_file():
        with tempfile.TemporaryDirectory(prefix="navelstar-export-size-") as folder:
            copies = {name: Path(folder) / f"{name}.sqlite3" for name in ("full", "shown", "base")}
            _vacuum_into(collab, copies["full"])
            # 量的这几份换成 512 字节一页：一页 4096 时删掉几百字节可能一页都不少，相减就成了 0。之后的副本（`VACUUM INTO`）照这一份的页大小。
            with closed_after(sqlite3.connect(copies["full"])) as connection:
                connection.execute("PRAGMA page_size=512")
                connection.execute("VACUUM")
            # 「全都带」那一份也先清掉调试页的记录：它从不进包（`DEBUG_RECORD_TABLES`），不清的话它全算进「已删除的协作对话」那一格。
            _strip_copy(copies["full"], keep_shown=True, keep_deleted=True)
            _vacuum_into(copies["full"], copies["shown"])
            _vacuum_into(copies["full"], copies["base"])
            _strip_copy(copies["shown"], keep_shown=True, keep_deleted=False)
            _strip_copy(copies["base"], keep_shown=False, keep_deleted=False)
            full, shown, base = (copies[name].stat().st_size for name in ("full", "shown", "base"))
    history = sum(_file_bytes(one) for one in (root / "history").glob("*.sqlite3")) if (root / "history").is_dir() else 0
    settings = model_settings_for_export()
    summary = model_settings_summary(settings)
    default = ExportChoice()
    parts = [
        ("core", _file_bytes(root / "work.sqlite3") + base, True, True),
        ("collab", max(0, shown - base), False, default.collab),
        ("deletedCollab", max(0, full - shown), False, default.deleted_collab),
        ("history", history, False, default.history),
        ("index", _file_bytes(root / _ORGANIZER_ASSET), False, default.index),
        ("modelSettings", len(json.dumps(settings, ensure_ascii=False).encode("utf-8")) if summary["profiles"] else 0, False,
         default.model_settings),
    ]
    return {"parts": [{"key": key, "bytes": size, "required": required, "defaultIncluded": included} for key, size, required, included in parts],
            "modelSettings": summary}


class PendingModelSettings:
    """导入的包里带着的模型设置，等作者点「加进来」（单 34）：只放在这个进程里（里面有 API 密钥，不写进书、不进日志），一份一个领取码，
    `TTL_SECONDS` 秒以后作废，领一次就没。"""

    TTL_SECONDS = 1800.0

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self._items: dict[str, tuple[float, dict[str, Any]]] = {}

    def put(self, value: dict[str, Any]) -> str:
        token = secrets.token_urlsafe(16)
        now = time.monotonic()
        with self._lock:
            self._items = {key: item for key, item in self._items.items() if item[0] > now}
            self._items[token] = (now + self.TTL_SECONDS, value)
        return token

    def take(self, token: str) -> dict[str, Any] | None:
        with self._lock:
            item = self._items.pop(token, None)
        if item is None or item[0] <= time.monotonic():
            return None
        return item[1]


def _read_model_settings(contents: Path) -> dict[str, Any] | None:
    """包里那一份模型设置（`MODEL_SETTINGS_FILE`）；没有、读不出来、形状不对是 `None`（不挡导入；日志里只记读不出来，不记内容）。"""
    candidate = contents / MODEL_SETTINGS_FILE
    if not candidate.is_file():
        return None
    try:
        value = json.loads(candidate.read_bytes().decode("utf-8"))
    except (UnicodeDecodeError, ValueError):
        _LOG.warning("import: model settings in the package are unreadable; ignored")
        return None
    if not isinstance(value, dict) or not isinstance(value.get("profiles"), list):
        _LOG.warning("import: model settings in the package have an unknown shape; ignored")
        return None
    return value


def _validate_import_staging(staging: Path) -> None:
    work = staging / "work.sqlite3"
    if not work.is_file():
        raise BookIncomplete("导入产物缺少 work.sqlite3")
    try:
        with closed_after(sqlite3.connect(work)) as connection:
            valid = connection.execute("PRAGMA integrity_check").fetchone()
    except sqlite3.Error as exc:
        raise ArchiveDamaged("导入产物中的 work.sqlite3 无法打开") from exc
    if valid != ("ok",):
        raise ArchiveDamaged("导入产物中的 work.sqlite3 校验失败")
    for relative in ("collab.sqlite3", "history/index.sqlite3"):
        candidate = staging / relative
        if candidate.is_file():
            try:
                with closed_after(sqlite3.connect(candidate)) as connection:
                    valid = connection.execute("PRAGMA integrity_check").fetchone()
            except sqlite3.Error as exc:
                raise ArchiveDamaged(f"导入产物中的 {relative} 无法打开") from exc
            if valid != ("ok",):
                raise ArchiveDamaged(f"导入产物中的 {relative} 校验失败")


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
                raise BookTooNew(FROM_A_NEWER_VERSION.format(title=f"（书「{exc.title}」）" if exc.title else ""), exc.title) from exc
            raise BookIncomplete(NOT_A_WHOLE_BOOK) from exc


def _member_parts(name: str) -> list[str]:
    """一个条目名拆成几段（单子 EXP-SEC1，照 `data_migration._safe_parts`）。`/` 和 `\\` 都算分隔符；`/` 或 `\\` 开头、盘符开头、
    哪一段是 `..` 都拒；空段和 `.` 段丢掉。~~`Path(name).is_absolute()` + `".." in parts`~~：跟着平台走，Mac 上放过去的
    `\\x`、`C:x`、`a\\..\\b` 到了 Windows 是 `D:\\x`、`C:x`、`..` 生效，逃出解包的目录。"""
    unified = name.replace("\\", "/")
    if unified.startswith("/") or re.match(r"^[A-Za-z]:", unified):
        raise ArchiveDamaged(_UNSAFE_PATH)
    parts = [part for part in unified.split("/") if part not in ("", ".")]
    if ".." in parts:
        raise ArchiveDamaged(_UNSAFE_PATH)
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
                    raise ArchiveDamaged(_UNSAFE_PATH)
                target = destination.joinpath(*parts)
                if not target.resolve().is_relative_to(inside):
                    raise ArchiveDamaged(_UNSAFE_PATH)
                planned.append((member, target, is_dir))
            for member, target, is_dir in planned:
                if is_dir:
                    target.mkdir(parents=True, exist_ok=True)
                    continue
                target.parent.mkdir(parents=True, exist_ok=True)
                with archive.open(member) as source, target.open("wb") as sink:
                    copyfileobj(source, sink)
    except _ZIP_BROKEN as exc:
        # ~~只认 `BadZipFile`~~：压缩流坏了（`zlib.error`）、截在一个条目中间（`EOFError`）原样冒出去，回 500。
        raise ArchiveDamaged("导入产物不是合法 zip") from exc
    except OSError as exc:
        # 写不进解包的目录（盘满了……）：`__cause__` 是那个 OSError，「从备份恢复」看它的 errno 说原因。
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


def precheck_archive(archive: zipfile.ZipFile) -> None:
    """写任何东西之前的那一遍（导入、书架上「从备份恢复」共用）：条目名都合法（`_checked_members`）、包里那本书这个程序打得开
    （`_refuse_a_book_this_program_cannot_open`）。不是 zip、库是坏的不在这里拒，交给 `unpack_checked`。"""
    _checked_members(archive)
    _refuse_a_book_this_program_cannot_open(archive)


def unpack_checked(artifact: Path, contents: Path) -> dict[str, Path]:
    """把一份作品包解到 `contents`（安全解包 `_extract_zip_safely`）、验过（`_validate_import_staging`）、修掉悬空的卡片起止
    （`_repair_dangling_card_existence_bounds`）、作品库换成 WAL（`make_wal`），交回要装进书里的那几样（`_portable_import_files`：
    模型设置那一份 `MODEL_SETTINGS_FILE` 不在里面）。导入（`import_package`）、书架上「从备份恢复」（`backup_restore.restore_copy`）共用这一份。"""
    _extract_zip_safely(artifact, contents)
    _validate_import_staging(contents)
    _repair_dangling_card_existence_bounds(contents)
    # Export wrote work.sqlite3 with VACUUM INTO (rollback-journal mode); go live already in WAL,
    # same as a restore (`make_wal`).
    make_wal(contents / "work.sqlite3")
    return _portable_import_files(contents)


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
    keep_model_settings: Callable[[dict[str, Any]], str] | None = None,
) -> dict[str, Any]:
    """Save the old package, then replace it with the validated imported package.

    The before-import snapshot is created before staging validation so it travels
    with the old package into its filesystem backup. The live package is rebuilt
    from portable assets only; settings are the one package-local file copied
    forward, while derived data remains solely in the backup.

    包里带着模型设置（单 34）：不装进书、不加到这台电脑上；交给 `keep_model_settings` 暂存（回一个领取码），回包里 `modelSettings` 写
    几个档案、几个带密钥、领取码（`{profiles, withKey, token}`），作者点了「加进来」才拿领取码去加。没带是 `null`。
    """
    root = package_db_path(package).parent
    # 条目名那一遍放在打导入前的点之前（单子 EXP-SEC1）：路径不合法的包，书里什么都不留。不是 zip 的照旧先打点、解包时再拒
    # （`test_import_calls_before_import_even_for_invalid_zip`）。
    # 这本书这个程序打不打得开也在这一遍里看（EXP-BATCH2 单 6 · M8）：打不开的，书里同样什么都不留。
    try:
        with zipfile.ZipFile(io.BytesIO(payload)) as archive:
            precheck_archive(archive)
    except (*_ZIP_BROKEN, OSError):
        pass
    before_import_hook(package)
    backup: Path | None = None
    try:
        with tempfile.TemporaryDirectory(prefix="navelstar-import-") as staging_name:
            staging = Path(staging_name)
            artifact = staging / "upload.zip"
            artifact.write_bytes(payload)
            contents = staging / "contents"
            incoming = unpack_checked(artifact, contents)
            carried = _read_model_settings(contents)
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
            offer = None
            if carried is not None and keep_model_settings is not None:
                from .settings import model_settings_summary
                offer = {**model_settings_summary(carried), "token": keep_model_settings(carried)}
            return {"imported": True, "modelSettings": offer}
    except PackageError:
        raise
    except OSError as exc:
        raise PackageError("导入产物覆盖失败") from exc


__all__ = [
    "ArchiveDamaged",
    "BookIncomplete",
    "BookTooNew",
    "ExportChoice",
    "PackageError",
    "PendingModelSettings",
    "export_package",
    "export_parts",
    "import_package",
    "precheck_archive",
    "unpack_checked",
]
