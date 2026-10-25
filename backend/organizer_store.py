"""整理器的派生库：`<书>/derived/organizer.sqlite3`（作者 10-26「添加一个整理模型」，单子 order-be-step1a-organizer）。

只放能从正文重算出来的东西（`derived/` 的规矩）：不进作品库、不升书的 schema，旧版程序照样打得开书。删了能重建，只是重建要花作者的
额度——所以还原历史不删它（`history.restore_version`）。

每章一行（`chapter_digest`），按正文内容的哈希认过期：`text_hash` 是整理时那一份正文（UTF-8）的 sha256，和现在的正文对得上就是这一份，
对不上就是过期了。不看 `chapter.version`：撤销能把它写回旧的数（`manuscript_structure`），还原历史能让它倒退，同一个数可以是两份不同的正文。

出错另记一组（`error` / `error_detail` / `error_hash` / `error_at` / `attempts`）：错记在「哪一份正文」上（`error_hash`），正文一变次数就从头算；
上一次整理成了的那一份（`text_hash` 那几格）不因为这一次出错被抹掉，过期了照样能翻看。

`meta`：`format_version`（这一版写的格式）、`paused`（作者点了暂停，按书记）、`epoch`（全部重建一次加一：重建那一刻还在路上的那一章，
回来时对不上就不写）；名字索引并叫法那一路的出错记账（`name_group_*`，见 `name_index`）。

名字索引（第 2a 步，`name_index.py`）另有四张：`name_grouping`（索引模型给每个送去的名字的决定：并到哪个规范名下）、`name_hit`（每个叫法
出现在哪章第几段）、`name_scanned_alias` / `name_scanned_chapter`（哪些叫法、哪一份正文已经扫过）。只加表、不改原来的，所以
`format_version` 还是 1：1a 那一版的程序打开这个库照样能用（不认得的表不碰）。

连接一次一开一关（`storage.closed_after`：Windows 上开着的文件不能改名、删除）。不开 WAL，旁边最多一个 `-journal`。
"""
from __future__ import annotations

import json
import sqlite3
from collections.abc import Iterator
from contextlib import contextmanager
from dataclasses import dataclass, field
from pathlib import Path
from typing import Any

from .storage import DERIVED_DIRNAME

FILENAME = "organizer.sqlite3"
FORMAT_VERSION = 1
# 还原历史时留下的那几个文件（`history.restore_version`）：库本身和它可能有的旁文件。
KEPT_ON_RESTORE = frozenset({FILENAME, f"{FILENAME}-journal", f"{FILENAME}-wal", f"{FILENAME}-shm"})

_SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS chapter_digest (
  chapter_id TEXT PRIMARY KEY,
  text_hash TEXT,
  paragraph_count INTEGER,
  summary TEXT,
  key_events TEXT,
  names TEXT,
  opened TEXT,
  resolved TEXT,
  model TEXT,
  built_at TEXT,
  error TEXT,
  error_detail TEXT,
  error_hash TEXT,
  error_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS name_grouping (
  name TEXT PRIMARY KEY,
  canonical TEXT NOT NULL,
  kind TEXT,
  decided_at TEXT,
  model TEXT
);
CREATE TABLE IF NOT EXISTS name_hit (
  alias TEXT NOT NULL,
  chapter_id TEXT NOT NULL,
  paragraph_no INTEGER NOT NULL,
  PRIMARY KEY (alias, chapter_id, paragraph_no)
);
CREATE INDEX IF NOT EXISTS ix_name_hit_chapter ON name_hit(chapter_id);
CREATE TABLE IF NOT EXISTS name_scanned_alias (alias TEXT PRIMARY KEY);
CREATE TABLE IF NOT EXISTS name_scanned_chapter (chapter_id TEXT PRIMARY KEY, text_hash TEXT NOT NULL);
"""


class NewerFormatError(Exception):
    """库是更新的程序写的（`format_version` 比这一版大）：这一版不读、不写、不删它——两版程序轮着开，不能互相把对方整理的结果清掉重花额度。"""


@dataclass(frozen=True)
class Digest:
    """一章的那一行。`text_hash` 是 `None`：这一章还没整理成过（只记着错）。"""

    chapter_id: str
    text_hash: str | None
    paragraph_count: int | None
    summary: str | None
    key_events: list[dict[str, Any]] = field(default_factory=list)
    names: list[dict[str, Any]] = field(default_factory=list)
    opened: list[dict[str, Any]] = field(default_factory=list)
    resolved: list[dict[str, Any]] = field(default_factory=list)
    model: str | None = None
    built_at: str | None = None
    error: str | None = None
    error_detail: str | None = None
    error_hash: str | None = None
    error_at: str | None = None
    attempts: int = 0


def path_of(package: str | Path) -> Path:
    return Path(package).expanduser() / DERIVED_DIRNAME / FILENAME


@contextmanager
def _opened(package: str | Path, *, create: bool) -> Iterator[sqlite3.Connection | None]:
    """开派生库。`create` 为假且文件不在：给 `None`，什么都不建（只读的那几条路——看进度、翻看——不该在书里留下文件）。

    建的时候 `derived/` 不在就补上（作者可以删它），书本身不在照旧抛（不用 `parents=True`：换书、删书之后晚到的一笔不能在原地凭空造出一本书来）。
    文件坏了（不是 SQLite、表不对）：它是派生的，删了重建。
    """
    path = path_of(package)
    if not create and not path.is_file():
        yield None
        return
    if create:
        path.parent.mkdir(exist_ok=True)
    try:
        conn = _connect(path)
    except sqlite3.DatabaseError:
        if not create:
            yield None
            return
        for name in KEPT_ON_RESTORE:
            (path.parent / name).unlink(missing_ok=True)
        conn = _connect(path)
    # 同 `storage.closed_after`：提交 / 回滚，然后当场关掉（写成显式的 close，`test_sqlite_connections_close` 认这种写法）。
    try:
        with conn:
            yield conn
    finally:
        conn.close()


def _connect(path: Path) -> sqlite3.Connection:
    conn = sqlite3.connect(path, timeout=10.0)
    try:
        conn.executescript(_SCHEMA)
        row = conn.execute("SELECT value FROM meta WHERE key='format_version'").fetchone()
        if row is None:
            conn.execute("INSERT INTO meta(key, value) VALUES ('format_version', ?)", (str(FORMAT_VERSION),))
            conn.commit()
        elif int(row[0]) > FORMAT_VERSION:
            raise NewerFormatError(f"organizer store format {row[0]} is newer than {FORMAT_VERSION}")
    except BaseException:
        conn.close()
        raise
    return conn


def _meta(conn: sqlite3.Connection, key: str, default: str) -> str:
    row = conn.execute("SELECT value FROM meta WHERE key=?", (key,)).fetchone()
    return str(row[0]) if row is not None else default


def _set_meta(conn: sqlite3.Connection, key: str, value: str) -> None:
    conn.execute("INSERT INTO meta(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", (key, value))


def _json_list(raw: Any) -> list[dict[str, Any]]:
    if not isinstance(raw, str) or not raw:
        return []
    try:
        value = json.loads(raw)
    except json.JSONDecodeError:
        return []
    return [item for item in value if isinstance(item, dict)] if isinstance(value, list) else []


def read_digests(package: str | Path) -> dict[str, Digest]:
    """每章那一行，按 `chapter_id`。库不在 / 坏了 / 是新版本写的：空的（不建文件）。"""
    try:
        with _opened(package, create=False) as conn:
            if conn is None:
                return {}
            rows = conn.execute(
                "SELECT chapter_id, text_hash, paragraph_count, summary, key_events, names, opened, resolved, model, built_at,"
                " error, error_detail, error_hash, error_at, attempts FROM chapter_digest"
            ).fetchall()
    except (NewerFormatError, sqlite3.DatabaseError):
        return {}
    return {
        str(row[0]): Digest(
            chapter_id=str(row[0]), text_hash=row[1], paragraph_count=row[2], summary=row[3],
            key_events=_json_list(row[4]), names=_json_list(row[5]), opened=_json_list(row[6]), resolved=_json_list(row[7]),
            model=row[8], built_at=row[9], error=row[10], error_detail=row[11], error_hash=row[12], error_at=row[13],
            attempts=int(row[14] or 0),
        )
        for row in rows
    }


def epoch(package: str | Path) -> int:
    with _opened(package, create=True) as conn:
        assert conn is not None
        return int(_meta(conn, "epoch", "0"))


def save_digest(package: str | Path, chapter_id: str, *, text_hash: str, paragraph_count: int, digest: dict[str, Any],
                model: str, built_at: str, at_epoch: int) -> bool:
    """记下一章整理成了：那几格换成这一份，错和次数清掉。`at_epoch` 对不上（这一章在路上时作者点了全部重建）就不写，回 `False`。"""
    with _opened(package, create=True) as conn:
        assert conn is not None
        conn.execute("BEGIN IMMEDIATE")
        if int(_meta(conn, "epoch", "0")) != at_epoch:
            return False
        conn.execute(
            "INSERT INTO chapter_digest(chapter_id, text_hash, paragraph_count, summary, key_events, names, opened, resolved,"
            " model, built_at, error, error_detail, error_hash, error_at, attempts)"
            " VALUES (?,?,?,?,?,?,?,?,?,?,NULL,NULL,NULL,NULL,0)"
            " ON CONFLICT(chapter_id) DO UPDATE SET text_hash=excluded.text_hash, paragraph_count=excluded.paragraph_count,"
            " summary=excluded.summary, key_events=excluded.key_events, names=excluded.names, opened=excluded.opened,"
            " resolved=excluded.resolved, model=excluded.model, built_at=excluded.built_at,"
            " error=NULL, error_detail=NULL, error_hash=NULL, error_at=NULL, attempts=0",
            (
                chapter_id, text_hash, paragraph_count, str(digest["summary"]),
                *(json.dumps(digest[key], ensure_ascii=False) for key in ("key_events", "names", "opened", "resolved")),
                model, built_at,
            ),
        )
        return True


def save_failure(package: str | Path, chapter_id: str, *, text_hash: str, code: str, detail: str, at: str,
                 at_epoch: int) -> int | None:
    """记下一章这一次没整理成：回这一份正文上一共错了几次（正文换过就从 1 算）；`at_epoch` 对不上回 `None`、不写。"""
    with _opened(package, create=True) as conn:
        assert conn is not None
        conn.execute("BEGIN IMMEDIATE")
        if int(_meta(conn, "epoch", "0")) != at_epoch:
            return None
        row = conn.execute("SELECT error_hash, attempts FROM chapter_digest WHERE chapter_id=?", (chapter_id,)).fetchone()
        attempts = (int(row[1] or 0) if row is not None and row[0] == text_hash else 0) + 1
        conn.execute(
            "INSERT INTO chapter_digest(chapter_id, error, error_detail, error_hash, error_at, attempts) VALUES (?,?,?,?,?,?)"
            " ON CONFLICT(chapter_id) DO UPDATE SET error=excluded.error, error_detail=excluded.error_detail,"
            " error_hash=excluded.error_hash, error_at=excluded.error_at, attempts=excluded.attempts",
            (chapter_id, code, detail, text_hash, at, attempts),
        )
        return attempts


def is_paused(package: str | Path) -> bool:
    """作者点了暂停没有。库不在就是没点（不为这一问建文件）。"""
    try:
        with _opened(package, create=False) as conn:
            return conn is not None and _meta(conn, "paused", "0") == "1"
    except (NewerFormatError, sqlite3.DatabaseError):
        return False


def set_paused(package: str | Path, paused: bool) -> None:
    with _opened(package, create=True) as conn:
        assert conn is not None
        _set_meta(conn, "paused", "1" if paused else "0")


def clear_digests(package: str | Path) -> None:
    """全部重建：这本书的整理结果连同错一起清掉，`epoch` 加一。暂停那一格不动。"""
    with _opened(package, create=True) as conn:
        assert conn is not None
        conn.execute("BEGIN IMMEDIATE")
        conn.execute("DELETE FROM chapter_digest")
        _set_meta(conn, "epoch", str(int(_meta(conn, "epoch", "0")) + 1))


# ---------------------------------------------------------------- 名字索引（第 2a 步，`name_index.py`）


def read_grouping(package: str | Path) -> dict[str, tuple[str, str | None]]:
    """索引模型给过决定的名字：名字 → (并到的规范名, 种类)。自己一个的规范名就是它自己。库不在是空的。"""
    try:
        with _opened(package, create=False) as conn:
            if conn is None:
                return {}
            rows = conn.execute("SELECT name, canonical, kind FROM name_grouping").fetchall()
    except (NewerFormatError, sqlite3.DatabaseError):
        return {}
    return {str(row[0]): (str(row[1]), row[2]) for row in rows}


def save_grouping(package: str | Path, decisions: dict[str, tuple[str, str | None]], *, model: str, at: str) -> None:
    with _opened(package, create=True) as conn:
        assert conn is not None
        conn.executemany(
            "INSERT INTO name_grouping(name, canonical, kind, decided_at, model) VALUES (?,?,?,?,?)"
            " ON CONFLICT(name) DO UPDATE SET canonical=excluded.canonical, kind=excluded.kind,"
            " decided_at=excluded.decided_at, model=excluded.model",
            [(name, canonical, kind, at, model) for name, (canonical, kind) in decisions.items()],
        )
        _clear_group_failure(conn)


def read_name_scan(package: str | Path) -> tuple[set[str], dict[str, str]]:
    """已经扫过的叫法、已经扫过的每一章（章 id → 扫的是哪一份正文的哈希）。库不在是两个空的。"""
    try:
        with _opened(package, create=False) as conn:
            if conn is None:
                return set(), {}
            aliases = {str(row[0]) for row in conn.execute("SELECT alias FROM name_scanned_alias")}
            chapters = {str(row[0]): str(row[1]) for row in conn.execute("SELECT chapter_id, text_hash FROM name_scanned_chapter")}
    except (NewerFormatError, sqlite3.DatabaseError):
        return set(), {}
    return aliases, chapters


def apply_name_scan(package: str | Path, *, drop_aliases: set[str], drop_chapters: set[str],
                    chapters: dict[str, tuple[str, list[tuple[str, int]]]], new_aliases: set[str],
                    new_alias_hits: list[tuple[str, str, int]]) -> None:
    """一次扫描的结果，一个事务写完：拿掉不再有的叫法和章；`chapters` 里的章整章换成这一次扫到的（章 id → (正文哈希, [(叫法, 段号)])）；
    `new_aliases` 记成扫过，它们在别的章里的那几处（`new_alias_hits`）加进去。"""
    with _opened(package, create=True) as conn:
        assert conn is not None
        conn.execute("BEGIN IMMEDIATE")
        conn.executemany("DELETE FROM name_hit WHERE alias=?", [(alias,) for alias in drop_aliases])
        conn.executemany("DELETE FROM name_scanned_alias WHERE alias=?", [(alias,) for alias in drop_aliases])
        for chapter_id in drop_chapters | set(chapters):
            conn.execute("DELETE FROM name_hit WHERE chapter_id=?", (chapter_id,))
            conn.execute("DELETE FROM name_scanned_chapter WHERE chapter_id=?", (chapter_id,))
        for chapter_id, (text_hash, hits) in chapters.items():
            conn.executemany("INSERT OR IGNORE INTO name_hit(alias, chapter_id, paragraph_no) VALUES (?,?,?)",
                             [(alias, chapter_id, number) for alias, number in hits])
            conn.execute("INSERT INTO name_scanned_chapter(chapter_id, text_hash) VALUES (?,?)", (chapter_id, text_hash))
        conn.executemany("INSERT OR IGNORE INTO name_scanned_alias(alias) VALUES (?)", [(alias,) for alias in new_aliases])
        conn.executemany("INSERT OR IGNORE INTO name_hit(alias, chapter_id, paragraph_no) VALUES (?,?,?)", new_alias_hits)


def read_name_hits(package: str | Path) -> list[tuple[str, str, int]]:
    try:
        with _opened(package, create=False) as conn:
            if conn is None:
                return []
            return [(str(row[0]), str(row[1]), int(row[2]))
                    for row in conn.execute("SELECT alias, chapter_id, paragraph_no FROM name_hit")]
    except (NewerFormatError, sqlite3.DatabaseError):
        return []


def name_group_failure(package: str | Path) -> tuple[str | None, int]:
    """并叫法那一路上一回出错是对哪一批（没归过的名字那一整串的哈希）、连错了几次。"""
    try:
        with _opened(package, create=False) as conn:
            if conn is None:
                return None, 0
            batch = _meta(conn, "name_group_batch", "")
            return (batch or None), int(_meta(conn, "name_group_attempts", "0"))
    except (NewerFormatError, sqlite3.DatabaseError):
        return None, 0


def save_name_group_failure(package: str | Path, *, batch: str, code: str, detail: str, at: str) -> int:
    with _opened(package, create=True) as conn:
        assert conn is not None
        conn.execute("BEGIN IMMEDIATE")
        same = _meta(conn, "name_group_batch", "") == batch
        attempts = (int(_meta(conn, "name_group_attempts", "0")) if same else 0) + 1
        for key, value in (("name_group_batch", batch), ("name_group_attempts", str(attempts)), ("name_group_error", code),
                           ("name_group_error_detail", detail), ("name_group_error_at", at)):
            _set_meta(conn, key, value)
        return attempts


def _clear_group_failure(conn: sqlite3.Connection) -> None:
    conn.execute("DELETE FROM meta WHERE key IN ('name_group_batch', 'name_group_attempts', 'name_group_error',"
                 " 'name_group_error_detail', 'name_group_error_at')")


__all__ = [
    "FILENAME",
    "FORMAT_VERSION",
    "KEPT_ON_RESTORE",
    "Digest",
    "NewerFormatError",
    "apply_name_scan",
    "clear_digests",
    "epoch",
    "is_paused",
    "name_group_failure",
    "path_of",
    "read_digests",
    "read_grouping",
    "read_name_hits",
    "read_name_scan",
    "save_digest",
    "save_failure",
    "save_grouping",
    "save_name_group_failure",
    "set_paused",
]
