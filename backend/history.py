"""Linear history snapshots for a NavelStar package.

Edits are always persisted by the normal write paths.  This module only adds
recoverable points at selected event boundaries; it is not an edit-saving
mechanism.  The history index is deliberately outside every work snapshot.
"""
from __future__ import annotations

import json
import logging
import secrets
import shutil
import sqlite3
import threading
from collections.abc import Sequence
from datetime import UTC, date, datetime, timedelta, tzinfo
from pathlib import Path
from typing import Any, Literal, get_args

from .fulltext_index import KEPT_ON_RESTORE as FULLTEXT_KEPT_ON_RESTORE
from .history_compare import (
    CURRENT,
    BookState,
    HistoryKind,
    SnapshotUnavailable,
    compare_states,
    entry_detail,
    load_current_state,
    load_snapshot_state,
    summarize,
)
from .history_labels import items_label
from .organizer_store import KEPT_ON_RESTORE
from .storage import (
    DERIVED_DIRNAME,
    NotFoundError,
    PackageError,
    closed_after,
    make_wal,
    package_db_path,
)
from .text_metrics import manuscript_character_count

RequestableHistorySource = Literal["manual", "before-apply", "before-import", "before-restore", "before-revert", "session", "before-auto"]
# 「删除……前」那一份只由删的那条路自己打（`before_delete_folder`：标签里带着删的是哪个文件夹），`POST /history` 造不出来。
# 「每小时自动存档」（单 31 第一步 ④，`hourly`）：写作中隔 `AUTOSAVE_INTERVAL_SECONDS` 自动存一份，那一段时间没改就不存；也只由后台那一处打。
HistorySource = Literal[RequestableHistorySource, "before-delete", "hourly"]
HOURLY_SOURCE = "hourly"
AUTOSAVE_INTERVAL_SECONDS = 3600
HISTORY_DIRNAME = "history"
INDEX_FILENAME = "index.sqlite3"
SOURCES = set(get_args(HistorySource))
AUTOMATIC_SOURCES = SOURCES - {"manual"}
# 「全自动模式开始前」（作者 10-21 自动模式；10-28 跟着模式改名，~~自动模式开始前~~）：作者开全自动模式、发出目标之前前端打的那一份，标签由这里出。
# 标签是打快照那一刻存进去的：旧书里已经存下的那几份照旧是旧字，不迁移。历史面板这一种不印存下的标签、按 source 印前端 `history/versions.ts`
# 的 `AUTOMATIC_REASON`，所以屏幕上新旧几份都是新名；旧字只在 `GET /history` 回包的 `label` 里。
SERVER_LABEL_SOURCES = {"before-apply", "before-import", "before-restore", "before-revert", "before-auto"}
# 带得了 `itemIds`（这一次动的是哪几条提议）的那两种：名字里接上那几条的说法（`history_labels`）。
ITEM_SOURCES = {"before-apply", "before-revert"}
# 一次最多带几条 id、每个 id 最长多少：只是拿去查的，超出的请求直接 422，不去逐个查一大串。
MAX_ITEM_IDS = 500
MAX_ITEM_ID_LENGTH = 64
# 「删除……前」那一份整整留多久才归 `_cleanup` 管（CONTROL 09-30 定，照 Apple Notes「最近删除」的 30 天）。
BEFORE_DELETE_RETENTION = timedelta(days=30)
# 「同一天」「同一周」按哪个时区的日历切（`ensure_session_snapshot` 的「当天第一次」、`_cleanup` 的每天 / 每周留一份）。
# `None` 是这台机器的本地时区——作者看的是墙上的日历，面板按日期分段也是前端按本机时区切的；每一刻按它自己那一刻的偏移换
# （`datetime.astimezone(None)`，夏令时前后也对）。存下的 `created_at` 照旧是 UTC 的 ISO 串，只有「是不是同一天」换成本地日期。
# 测试把它钉成固定时区，不跟着跑测试那台机器走。
LOCAL_ZONE: tzinfo | None = None
_SESSION_LOCK = threading.Lock()
_LOG = logging.getLogger(__name__)


class HistoryError(PackageError):
    """Invalid history request or damaged history store."""


class InvalidSnapshotError(HistoryError):
    """A history file is not a usable work database."""


class HistoryConstraintError(HistoryError):
    """改名、删除只收作者手动存下的那几份；名字不能是空的（422）。"""


def _history_dir(package: str | Path) -> Path:
    root = package_db_path(package).parent / HISTORY_DIRNAME
    root.mkdir(exist_ok=True)
    return root


def _source_check_sql(sources: set[str] | None = None) -> str:
    values = ",".join("'" + source.replace("'", "''") + "'" for source in sorted(SOURCES if sources is None else sources))
    return f"CHECK(source IN ({values}))"


def _version_table_sql(name: str, sources: set[str] | None = None, *, if_not_exists: bool = True) -> str:
    guard = "IF NOT EXISTS " if if_not_exists else ""
    return f"""CREATE TABLE {guard}{name} (
          id TEXT PRIMARY KEY, created_at TEXT NOT NULL, label TEXT NOT NULL,
          package_title TEXT NOT NULL DEFAULT '',
          source TEXT NOT NULL {_source_check_sql(sources)}
        )"""


def _create_version_table(conn: sqlite3.Connection) -> None:
    conn.execute(_version_table_sql("version"))


def _source_values_from_schema(sql: str | None) -> set[str]:
    if sql is None or "CHECK(source IN (" not in sql:
        return set()
    fragment = sql.split("CHECK(source IN (", 1)[1].split(")", 1)[0]
    return {value.strip().strip("'") for value in fragment.split(",")}


# 换 CHECK 时老版本用过的中转表（local-39 及以前：RENAME 成它 → 建新表 → 搬行 → DROP 它，**不在一个事务里**——Python 的 sqlite3 不给
# DDL 开事务，RENAME / CREATE 各自当场提交）。搬行半路撞了 CHECK，它就留下来，行全在它里面、`version` 是空的（CONTROL 11-12 实测：
# local-40 的索引多了 hourly，退回 local-39 时 hourly 那几行搬不进它的 CHECK；再升回来 RENAME 撞「已有同名表」，历史打不开）。
# 见到它就把行并回 `version` 再删掉它（`_rebuild_version_table`）。
LEFTOVER_TABLE = "version_before_source_migration"
# 这一版自己重建时先建的新表：整段在一个事务里（`_migrate_source_check`），提交之后它已改名成 `version`，中途出错整段回滚、它也不在。
_REBUILD_TABLE = "version_rebuilding"
_CORE_COLUMNS = ("id", "created_at", "label", "package_title", "source")


def _table_sql(conn: sqlite3.Connection, name: str) -> str | None:
    row = conn.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name=?", (name,)).fetchone()
    return None if row is None else str(row[0])


def _needs_rebuild(conn: sqlite3.Connection) -> bool:
    """上一回换 CHECK 半路坏了、留下了中转表；或者 CHECK 里**缺**这一版要写的种类。

    CHECK **多**出来几种不算缺（更新的版本建的表）：照用、不迁移——~~CHECK 和这一版的种类不一样就重建~~，重建成这一版的窄 CHECK，
    更新的版本写下的那几种就搬不进来（local-39 坏的正是这一步）。不认识的种类照样列出来，回包里 `source` 是字符串（`app.HistoryVersion`）。
    """
    if _table_sql(conn, LEFTOVER_TABLE) is not None:
        return True
    return not SOURCES <= _source_values_from_schema(_table_sql(conn, "version"))


def _move_rows(conn: sqlite3.Connection, table: str) -> None:
    """一张旧表（`version`，或老版本留下的中转表）的行搬进新表（`_REBUILD_TABLE`；id 新表里已经有的跳过：先搬的 `version` 那一行算数），
    搬完删掉这张旧表。

    只搬那五格：摘要缓存（`summary_json` / `summary_base_id`）跟着丢掉，`_add_summary_columns` 补回空的两格，下回列出来重算——
    并回来几行之后「紧挨在下面的那一份」也变了，旧缓存本来就不能用。
    """
    # 老版本留下的中转表一定有这五格：换 CHECK 的迁移（09-04 起）从第一版起就从它里面选 `package_title`，那一格 08-28 就有了。
    columns = ", ".join(_CORE_COLUMNS)
    conn.execute(
        f"""INSERT INTO {_REBUILD_TABLE}({columns})
            SELECT {columns} FROM {table} WHERE id NOT IN (SELECT id FROM {_REBUILD_TABLE})"""
    )
    conn.execute(f"DROP TABLE {table}")


def _rebuild_version_table(conn: sqlite3.Connection) -> None:
    """`version`（和老版本留下的中转表）搬进一张 CHECK 认全的新表，再改名成 `version`。只在 `_migrate_source_check` 的事务里调。

    新 CHECK 是这一版的种类**加上两张表里已有的每一种**：更新的版本写下的、这一版不认识的那几行也搬得进来，一行不丢。
    """
    tables = [name for name in ("version", LEFTOVER_TABLE) if _table_sql(conn, name) is not None]
    sources = set(SOURCES)
    for table in tables:
        sources.update(str(row[0]) for row in conn.execute(f"SELECT DISTINCT source FROM {table}"))
    # 新表不带 IF NOT EXISTS：同名的表要是已经在（不该有），宁可这一回整段回滚报错，也不往一张来历不明的表里搬。
    conn.execute(_version_table_sql(_REBUILD_TABLE, sources, if_not_exists=False))
    for table in tables:
        _move_rows(conn, table)
    conn.execute(f"ALTER TABLE {_REBUILD_TABLE} RENAME TO version")


def _migrate_source_check(conn: sqlite3.Connection) -> None:
    """表的 CHECK 缺这一版要写的种类、或者老版本迁移半路坏了留下中转表：重建 `version`。

    **整段一个显式事务**（`BEGIN IMMEDIATE` … COMMIT，出错 ROLLBACK）：DDL 在 SQLite 里也进事务，半路出什么错（盘满、被杀）原表原样、
    中转表也不留；~~RENAME / CREATE / INSERT / DROP 一句句各自提交~~（local-39 那样，坏在半路就是空表 + 一张中转表）。
    IMMEDIATE：一开始就拿写锁，两个请求同时第一次打开旧表时后到的那个在锁上等，拿到锁再看一遍——前一个已经迁完就什么都不做。
    """
    if not _needs_rebuild(conn):
        return
    conn.execute("BEGIN IMMEDIATE")
    try:
        if _needs_rebuild(conn):
            _rebuild_version_table(conn)
    except BaseException:
        conn.rollback()
        raise
    conn.commit()


def _index(package: str | Path) -> sqlite3.Connection:
    path = _history_dir(package) / INDEX_FILENAME
    conn = sqlite3.connect(path)
    try:
        conn.row_factory = sqlite3.Row
        _create_version_table(conn)
        columns = {row[1] for row in conn.execute("PRAGMA table_info(version)")}
        if "package_title" not in columns:
            conn.execute("ALTER TABLE version ADD COLUMN package_title TEXT NOT NULL DEFAULT ''")
        _migrate_source_check(conn)
        _add_summary_columns(conn)
        conn.commit()
    except BaseException:
        # 打开半路出错（迁移失败已经回滚）：连接当场关掉，别等 GC 才放开文件和锁。
        conn.close()
        raise
    return conn


def _add_summary_columns(conn: sqlite3.Connection) -> None:
    """摘要缓存的两格（`list_history`）：**只加不改**，旧代码照样读这张表（它的 SELECT / INSERT 都点名列）。

    放在 `_migrate_source_check` 之后：那一步重建表时只搬原来那五格，缓存跟着丢掉，这里再补回空的两格，下回列出来重算。
    """
    columns = {row[1] for row in conn.execute("PRAGMA table_info(version)")}
    for column in ("summary_json", "summary_base_id"):
        if column in columns:
            continue
        try:
            conn.execute(f"ALTER TABLE version ADD COLUMN {column} TEXT")
        except sqlite3.OperationalError as exc:
            # 两个请求同时第一次打开这张旧表：后到的那一个撞上「列已经有了」，照常往下走。
            if "duplicate column" not in str(exc):
                raise


def _timestamp(value: datetime | None = None) -> datetime:
    return (value or datetime.now(UTC)).astimezone(UTC)


def _local_day(moment: datetime) -> date:
    """这一刻在本地日历上是哪一天（`LOCAL_ZONE`）。"""
    return moment.astimezone(LOCAL_ZONE).date()


def _new_id() -> str:
    return datetime.now(UTC).strftime("%Y%m%d%H%M%S") + secrets.token_hex(8)


def _cleanup(conn: sqlite3.Connection, now: datetime) -> list[str]:
    """Keep manual rows, recent automatic rows, daily and weekly sentinels.

    「删除……前」（`before-delete`）那一份 30 天之内一份都不清（`BEFORE_DELETE_RETENTION`，照 Apple Notes「最近删除」）：
    作者删错了文件夹，往往过了一两个星期才发现少了东西，而那一天要是还有别的自动存档，按下面的规则第 8 天起那一天只留最晚的
    一份，删文件夹之前那一份就没了。30 天之后它和别的自动存档一样走下面的规则。

    **它照样参加每天 / 每周那一份的挑选**，只是多一道「30 天内留着」：别的自动存档留哪一份和从前一模一样（同一天它要是最晚的
    那一份，别的照旧被它顶掉，不会因为它另外被留着就多留一份）。

    「每天 / 每周」按**本地日历**切（`LOCAL_ZONE`，CONTROL 09-30）：~~按 UTC 日子~~，东八区早上 8 点前后存的两份算两天，面板上
    同一个日期段里却留下两份「每天一份」。几天几周的「多久以前」（`age`）是两刻之差，不看时区。

    **只清这一版认识的那几种自动存档**（`AUTOMATIC_SOURCES`，CONTROL 11-12 退回旧版本不坏）：~~除了 manual 都清~~——更新的版本写下的、
    这一版不认识的种类不知道该留多久（可能是要一直留着的那种），退回这一版时一份不删，原样列出来，升回去由认识它的版本管。
    """
    automatic = sorted(AUTOMATIC_SOURCES)
    rows = conn.execute(
        f"SELECT id, created_at, source FROM version WHERE source IN ({','.join('?' for _ in automatic)}) ORDER BY created_at DESC",
        automatic,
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
            key = _local_day(created).isoformat()
            daily.setdefault(key, row[0])
        else:
            iso = _local_day(created).isocalendar()
            key = f"{iso.year}-{iso.week}"
            weekly.setdefault(key, row[0])
    keep.update(daily.values())
    keep.update(weekly.values())
    removed = [row[0] for row in rows if row[0] not in keep]
    # 按挑出来的那几行删：~~source <> 'manual' 且不在 keep 里的全删~~，那样会连不认识的种类一起删掉。
    conn.executemany("DELETE FROM version WHERE id = ?", [(version_id,) for version_id in removed])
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
            stored = _timestamp(datetime.fromisoformat(newest)) if newest else stamp
        except ValueError:
            # A damaged index timestamp must not turn the history fallback into
            # a write blocker; _cleanup already skips that malformed row.
            stored = stamp
        # 清理按的「现在」不晚于真的现在（EXP-BATCH2 单 7 · L5）：~~就取库里最新那一份~~——电脑时钟快过的时候存下过一份「未来」的自动存档，之后
        # 每存一份都拿它当现在，今天的几份全当成几周前的、清得只剩一两份，「删除……前」那 30 天也护不住。比现在还晚的那几份照旧留着（离「现在」不到
        # 7 天）。~~不晚于这一份存档的时刻~~：给了时刻、从新往旧一份份存的（导入历史、测试），每存一份旧的就按它清，比它新的全成了「未来」、一份都不清
        # （`test_manual_never_cleaned_and_automatic_retention`）——上面那一句要防的就是这个。
        cleanup_at = min(stored, _timestamp())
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


# ---------------------------------------------------------------------------
# 每一份「改了什么」（H1：`docs/history-redesign.md` 第 5 节，以 CONTROL 09-30 的单子为准）
# ---------------------------------------------------------------------------

SummaryStatus = Literal["ok", "first", "base-missing", "missing"]
# 存进索引的摘要带着这个号；比法或形状改了就加一，旧的那些下回列出来自己重算。
_SUMMARY_FORMAT = 1
# 只记这两种：比得出来的（ok）、下面本来就没有更早的（first）。读不了的（base-missing / missing）下回再试——文件可能被同步工具放回来。
_CACHED_STATUSES = frozenset({"ok", "first"})


def _summary(status: SummaryStatus, base_id: str | None, changes: list[dict[str, Any]] | None = None) -> dict[str, Any]:
    return {"status": status, "baseId": base_id, **summarize(changes or [])}


def _ordered_rows(conn: sqlite3.Connection) -> list[sqlite3.Row]:
    """列表的先后：新的在前；同一刻存的两份按 id（id 开头就是存的时刻，后面是随机数）——「紧挨在下面的那一份」得每次都是同一份。"""
    return list(
        conn.execute(
            "SELECT id, created_at, label, package_title, source, summary_json, summary_base_id "
            "FROM version ORDER BY created_at DESC, id DESC"
        )
    )


def _cached_summary(stored: str | None, stored_base: str | None, base_id: str | None) -> dict[str, Any] | None:
    """索引里记下的摘要还能不能用：**记下时比的那一份就是现在紧挨在下面的那一份**才用，否则（被清理规则清掉、被作者删掉）重算。

    「比的是哪一份」只认 `summary_base_id` 那一格——摘要里自己也带着 `baseId`，但那是给前端的，同一刻一起写下，不另核一遍
    （两道一样的闸，拆掉一道另一道照样挡着，哪一道都测不出来）。
    """
    if stored is None or stored_base != base_id:
        return None
    try:
        payload = json.loads(stored)
    except ValueError:
        return None
    if not isinstance(payload, dict) or payload.get("v") != _SUMMARY_FORMAT:
        return None
    summary = payload.get("summary")
    return summary if isinstance(summary, dict) else None


def _compute_summary(history: Path, version_id: str, base_id: str | None) -> dict[str, Any]:
    """一份存档相比 `base_id` 那一份改了什么。只读两份存档（只读打开，文件不在不会建出空库），不碰书。

    - 下面没有更早的了：`first`；
    - 这一份自己的文件没了 / 读不了：`missing`（还原它也会 404，界面该这么说）；
    - 下面那一份的文件没了 / 读不了：`base-missing`——不报错，整张列表照常出来。
    """
    own = history / f"{version_id}.sqlite3"
    if base_id is None:
        return _summary("first" if own.is_file() else "missing", None)
    try:
        after = load_snapshot_state(own)
    except SnapshotUnavailable:
        return _summary("missing", base_id)
    try:
        before = load_snapshot_state(history / f"{base_id}.sqlite3")
    except SnapshotUnavailable:
        return _summary("base-missing", base_id)
    return _summary("ok", base_id, compare_states(before, after))


def _store_summaries(package: str | Path, fresh: list[tuple[str, str | None, str]]) -> None:
    """算好的摘要存回索引。存不进去（索引被锁、盘只读）只少一次缓存，列表照样回，下回再算。"""
    try:
        conn = _index(package)
        try:
            conn.executemany("UPDATE version SET summary_json = ?, summary_base_id = ? WHERE id = ?", fresh)
            conn.commit()
        finally:
            conn.close()
    except (sqlite3.Error, OSError) as exc:
        _LOG.warning("history summary cache not stored: reason=%s", type(exc).__name__)


def list_history(package: str | Path) -> list[dict[str, Any]]:
    """`GET /history`：一行一份，新的在前；每一行多一格 `summary`——相比**列表里紧挨在它下面（更早）的那一份**改了什么。

    **什么时候算**：第一次被列出来的时候算，算好存进索引（`summary_json`），连同「跟哪一份比的」（`summary_base_id`）。下回列出来，
    紧挨在下面的还是记下的那一份就直接用；换了（清理规则清掉了中间那一份、作者删了一份手动的）就重算、存回去。建存档那一刻不算——
    当天第一次改动前、采纳前那几份都在写入的路上。老存档第一次列出来时走的也是这一条路。
    """
    conn = _index(package)
    try:
        rows = _ordered_rows(conn)
    finally:
        conn.close()
    history = _history_dir(package)
    listed: list[dict[str, Any]] = []
    fresh: list[tuple[str, str | None, str]] = []
    for index, row in enumerate(rows):
        version_id = str(row["id"])
        base_id = str(rows[index + 1]["id"]) if index + 1 < len(rows) else None
        summary = _cached_summary(row["summary_json"], row["summary_base_id"], base_id)
        if summary is None:
            summary = _compute_summary(history, version_id, base_id)
            if summary["status"] in _CACHED_STATUSES:
                stored = json.dumps({"v": _SUMMARY_FORMAT, "summary": summary}, ensure_ascii=False)
                fresh.append((stored, base_id, version_id))
        listed.append(
            {
                "id": version_id,
                "createdAt": row["created_at"],
                "label": row["label"],
                "packageTitle": row["package_title"],
                "source": row["source"],
                "summary": summary,
            }
        )
    if fresh:
        _store_summaries(package, fresh)
    return listed


def current_summary(package: str | Path) -> dict[str, Any]:
    """「当前」那一行：现在的书相比最近一份改了什么（同一个比法，每次现算，不存）。

    - `identical`：和最近一份一模一样（作者看得见的每一类都没变；修订号这类记账的格子不算）；
    - 一份都没存过：`latestId` 为空、`identical` 为假、摘要是 `first`——没有可比的，也就说不上「一样」；
    - 最近那一份的文件读不了：摘要是 `base-missing`、`identical` 为假（说不准，按钮就别灰）。
    """
    conn = _index(package)
    try:
        rows = _ordered_rows(conn)
    finally:
        conn.close()
    if not rows:
        return {"latestId": None, "identical": False, "summary": _summary("first", None)}
    latest = str(rows[0]["id"])
    try:
        before = load_snapshot_state(_history_dir(package) / f"{latest}.sqlite3")
    except SnapshotUnavailable:
        return {"latestId": latest, "identical": False, "summary": _summary("base-missing", latest)}
    changes = compare_states(before, load_current_state(package))
    return {"latestId": latest, "identical": not changes, "summary": _summary("ok", latest, changes)}


def _state(package: str | Path, ref: str) -> BookState:
    """`current` 是现在的书；别的必须是索引里的一份（不在索引里 404，文件没了 404，读不了 422）。"""
    if ref == CURRENT:
        return load_current_state(package)
    conn = _index(package)
    try:
        row = conn.execute("SELECT id FROM version WHERE id = ?", (ref,)).fetchone()
    finally:
        conn.close()
    if row is None:
        raise NotFoundError(f"history version does not exist: {ref}")
    try:
        return load_snapshot_state(_history_dir(package) / f"{ref}.sqlite3")
    except SnapshotUnavailable as exc:
        if exc.missing:
            raise NotFoundError(f"history snapshot is missing: {ref}") from exc
        raise InvalidSnapshotError(f"history snapshot is unreadable: {ref}") from exc


def compare_versions(package: str | Path, from_ref: str, to_ref: str) -> dict[str, Any]:
    """任意两份（各是一份存档的 id 或 `current`）之间的逐条清单。**方向**：`added` 是 `to` 有、`from` 没有的。

    H2 用它画三样：「这一份相比上一份」（from = 摘要里的 `baseId`，to = 这一份）、「当前」的详情（from = 最近一份，to =
    `current`）、「还原到这一份会改掉什么」（from = `current`，to = 这一份）。
    """
    changes = compare_states(_state(package, from_ref), _state(package, to_ref))
    return {"from": from_ref, "to": to_ref, "changes": changes, **summarize(changes)}


def compare_entry(package: str | Path, from_ref: str, to_ref: str, kind: HistoryKind, entry_id: str) -> dict[str, Any]:
    """一条在 `from` / `to` 两边的内容（这一边没有这一条就是 null）+ 长文字格的逐字对照。两边都没有这一条：404。"""
    detail = entry_detail(_state(package, from_ref), _state(package, to_ref), kind, entry_id)
    return {"from": from_ref, "to": to_ref, **detail}


def _manual_row(conn: sqlite3.Connection, version_id: str) -> sqlite3.Row:
    row = conn.execute(
        "SELECT id, created_at, label, package_title, source FROM version WHERE id = ?", (version_id,)
    ).fetchone()
    if row is None:
        raise NotFoundError(f"history version does not exist: {version_id}")
    if row["source"] != "manual":
        raise HistoryConstraintError("only manually saved history versions can be renamed or deleted")
    return row


def rename_version(package: str | Path, version_id: str, label: str) -> dict[str, str]:
    """给手动存下的那一份改名。自动的（名字是存的原因，后端定的）422；空名字 422。不动快照、不动摘要。"""
    if not label.strip():
        raise HistoryConstraintError("manual history label is required")
    conn = _index(package)
    try:
        row = _manual_row(conn, version_id)
        conn.execute("UPDATE version SET label = ? WHERE id = ?", (label, version_id))
        conn.commit()
    finally:
        conn.close()
    return {
        "id": str(row["id"]),
        "createdAt": str(row["created_at"]),
        "label": label,
        "packageTitle": str(row["package_title"]),
        "source": str(row["source"]),
    }


def delete_version(package: str | Path, version_id: str) -> dict[str, str]:
    """删掉手动存下的那一份，连快照文件。自动的归清理规则管（422）。

    先删索引那一行再删文件，同 `_cleanup`：中途断了只剩一个没人指着的文件；反过来会留下一行指着没有的文件。它上面那一份的摘要比的
    正是它，下回列出来时「紧挨在下面的那一份」换了，照 `list_history` 的规矩重算。
    """
    conn = _index(package)
    try:
        _manual_row(conn, version_id)
        conn.execute("DELETE FROM version WHERE id = ?", (version_id,))
        conn.commit()
    finally:
        conn.close()
    try:
        (_history_dir(package) / f"{version_id}.sqlite3").unlink(missing_ok=True)
    except OSError as exc:
        _LOG.warning("history snapshot delete skipped: id=%s reason=%s", version_id, type(exc).__name__)
    return {"deleted": version_id}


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


def _clear_derived(derived: Path) -> None:
    """还原之后清 `derived/`，**整理器的库留着**（`organizer_store.KEPT_ON_RESTORE`，作者 10-26 那一单）：它按正文内容的哈希认过期，
    还原以后和整理时一样的章照样能用；删了就得重新整理整本书，花的是作者的额度。别的（向量索引……）照旧清掉。~~整个 `derived/` 删掉重建~~。

    **全文索引也留着**（`fulltext_index.KEPT_ON_RESTORE`，第 2c 步）：同样按每章正文的哈希认过期，下一次搜索只重切还原后变了的那几章。"""
    if derived.is_dir():
        for child in derived.iterdir():
            if child.name in KEPT_ON_RESTORE or child.name in FULLTEXT_KEPT_ON_RESTORE:
                continue
            if child.is_dir() and not child.is_symlink():
                shutil.rmtree(child, ignore_errors=True)
            else:
                try:
                    child.unlink()
                except OSError:
                    pass
    derived.mkdir(exist_ok=True)


def restore_version(package: str | Path, version_id: str) -> dict[str, Any]:
    """Save before restoring, then replace only work.sqlite3 and clear derived (except the organizer's results)."""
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
    db = package_db_path(package)
    replacement = db.with_name(f".{db.name}.{secrets.token_hex(8)}.tmp")
    try:
        # 先把要还原的那一份拷进私有的临时文件，再存「还原前」那一份（EXP-BATCH2 单 6 · M7）。~~先 `before_restore` 再拷~~：存「还原前」那一下
        # 照规矩清理（`create_version` → `_cleanup`），要还原的是 8–30 天前、不是那一天最晚的那一份（或 30 天以上、不是那一周最晚的），而且之后
        # 没存过新的，清理当场把它删了，拷的时候 FileNotFoundError → 500，它也从列表里没了。~~清理豁免这一次还原的目标~~：清理规则就得多一种例外，
        # 下一次清理照样删它；拷在前面，规则一条不改，照规矩该留的照留、该清的照清。
        shutil.copyfile(snapshot, replacement)
        # This must complete before touching the authoritative database.
        before = before_restore(package)
        # The snapshot is a VACUUM INTO file (rollback-journal mode). Switch it to WAL while it is
        # still private: requests arriving together right after the swap would otherwise race each
        # other to switch it, and the loser gets "database is locked" (`make_wal`).
        make_wal(replacement)
        replacement.replace(db)
        # Crash-window acceptance (single-user v1): a process stop between
        # rename and sidecar removal may let an old WAL replay on next open.
        # Eliminating this requires an application-wide connection registry.
        for sidecar in (Path(f"{db}-wal"), Path(f"{db}-shm")):
            sidecar.unlink(missing_ok=True)
        # Derived cleanup is best-effort in v1; there are no current readers,
        # so a locked/unwritable cache is tolerated until a rebuild consumer
        # exists and can turn this into an observable error.
        _clear_derived(db.parent / DERIVED_DIRNAME)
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


def _same_local_day(created_at: str, day: date) -> bool:
    try:
        return _local_day(datetime.fromisoformat(created_at)) == day
    except ValueError:
        # 索引里的时间损坏了：不算「今天打过」，宁可多打一份（同 `_cleanup` 跳过读不出的那一行）。
        return False


def ensure_session_snapshot(package: str | Path, *, now: datetime | None = None) -> dict[str, str] | None:
    """「当天第一次改动前」：本地日历上的每一天最多一份（`LOCAL_ZONE`，这台机器的时区）。

    ~~按 UTC 日子判~~（CONTROL 09-30 改）：作者在东八区，早上 8 点前后各写一笔就打出两份「当天第一次改动前」，面板「今天」
    那一段里两份，和名字对不上。换成本地日子之后和面板按日期分段（前端按本机时区切）是同一把尺。已知的代价照旧在：
    出门跨时区，按新的本地日历可能多打一份或少打一份。
    """
    stamp = _timestamp(now)
    today = _local_day(stamp)
    # This lock is intentionally process-local. The current uvicorn entrypoint
    # runs one process; future multi-process workers may create a few duplicate
    # session points, which is acceptable noise until a unique index is added.
    with _SESSION_LOCK:
        rows = list_versions(package)
        for row in rows:
            if row["source"] == "session" and _same_local_day(row["createdAt"], today):
                return None
        # This is one snapshot per day, not one snapshot per conversation session.
        return create_version(package, source="session", label="当天第一次改动前", created_at=stamp)


def before_apply(package: str | Path, item_ids: Sequence[str] = ()) -> dict[str, str]:
    """应用提议之前那一份。`item_ids`：这一次要应用的那几条（前端只给 id）；名字照它们拼成「应用变更前 · 第3章 正文」（`history_labels`）。"""
    return create_version(package, source="before-apply", label=items_label(package, "应用变更前", item_ids))


def before_import(package: str | Path) -> dict[str, str]:
    return create_version(package, source="before-import", label="导入前")


def before_restore(package: str | Path) -> dict[str, Any]:
    return create_version(package, source="before-restore", label="还原前")


BEFORE_AUTO_LABEL = "全自动模式开始前"


def before_auto(package: str | Path) -> dict[str, Any]:
    """全自动模式开跑之前那一份（作者 10-21）：自动那几轮替作者采纳了什么，回到这一份就都没了。"""
    return create_version(package, source="before-auto", label=BEFORE_AUTO_LABEL)


def before_revert(package: str | Path, item_ids: Sequence[str] = ()) -> dict[str, str]:
    """撤回一条已应用的提议之前那一份；`item_ids` 同 `before_apply`（撤回是一条一份，前端给的就是那一条）。"""
    return create_version(package, source="before-revert", label=items_label(package, "撤回变更前", item_ids))


def before_delete_folder(package: str | Path, title: str) -> dict[str, str]:
    """删一个**非空**的笔记文件夹之前（连里面的笔记和子文件夹一起删，同 Apple Notes）：作者删错了，从这一份找回。

    标签带上删的是哪个文件夹——同一天删过两个，历史里分得清哪一份是哪一个。没名字的文件夹照前端那句兜底叫「未命名文件夹」。
    ~~保留规则同别的自动存档点（`_cleanup`：七天内全留，之后每天、每周各留一份）~~——CONTROL 09-30 改成 30 天之内一份都不清
    （照 Apple Notes「最近删除」），之后才和别的自动存档一样每天、每周各留一份（`_cleanup` 头上）。仍然不是手动的那种永远留着。
    """
    name = title if title.strip() else "未命名文件夹"
    return create_version(package, source="before-delete", label=f"删除文件夹「{name}」前")
