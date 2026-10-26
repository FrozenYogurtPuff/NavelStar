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

第 2b 步又加几张，同样只加表：未回收事项账三张（第 2b-2 步改成按章认）——`ledger_entry`（每章记过的那一行：记的时候它的整份输入是哪一份，
`fingerprint`）、`ledger_thread`（账上的每一件事：哪一章、第几段埋下的，那一句话）、`ledger_resolution`（哪一章、第几段回收了哪一件），见
`open_threads`；`map_segment`（卷 / 十章一段的摘要，出错同 `chapter_digest` 那一组）——见 `book_map`。账那一路的出错记在 `meta` 的 `ledger_*`。
2b 那一版的账（按 `seq` 认的 `thread_ledger` / `thread` 两张）是旧格式：库里还有 `thread_ledger` 这张表就整个丢掉（两张表和 `ledger_*`），账从头重记
（这一版发出去之前真书都还没指定索引模型，账是空的）。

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
CREATE TABLE IF NOT EXISTS ledger_entry (
  chapter_id TEXT PRIMARY KEY,
  fingerprint TEXT NOT NULL,
  recorded_at TEXT,
  model TEXT
);
CREATE TABLE IF NOT EXISTS ledger_thread (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL,
  chapter_id TEXT NOT NULL,
  paragraph INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS ix_ledger_thread_chapter ON ledger_thread(chapter_id);
CREATE TABLE IF NOT EXISTS ledger_resolution (
  chapter_id TEXT NOT NULL,
  thread_id INTEGER NOT NULL,
  paragraph INTEGER NOT NULL,
  PRIMARY KEY (chapter_id, thread_id)
);
CREATE TABLE IF NOT EXISTS map_segment (
  segment_id TEXT PRIMARY KEY,
  input_key TEXT,
  summary TEXT,
  model TEXT,
  built_at TEXT,
  error TEXT,
  error_detail TEXT,
  error_key TEXT,
  error_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0
);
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
        if conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name='thread_ledger'").fetchone() is not None:
            # 2b 那一版的账（模块说明）：整个丢掉重记。
            conn.execute("DROP TABLE thread_ledger")
            conn.execute("DROP TABLE IF EXISTS thread")
            conn.execute(f"DELETE FROM meta WHERE key IN ({','.join('?' * len(_LEDGER_FAILURE_KEYS))})", _LEDGER_FAILURE_KEYS)
            conn.commit()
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


# ---------------------------------------------------------------- 未回收事项账（第 2b 步，`open_threads.py`）

@dataclass(frozen=True)
class LedgerEntry:
    """一章记过的那一行：记的时候它的整份输入是哪一份（`fingerprint`，`open_threads.fingerprint`）。"""

    chapter_id: str
    fingerprint: str
    recorded_at: str | None
    model: str | None


@dataclass(frozen=True)
class StoredThread:
    """账上的一件事：哪一章、第几段埋下的，那一句话。开着没有、回收在哪，要沿书序重放才知道（`open_threads.state`）。"""

    id: int
    text: str
    chapter_id: str
    paragraph: int


@dataclass(frozen=True)
class Resolution:
    """`chapter_id` 那一章第 `paragraph` 段回收了 `thread_id` 那一件。"""

    chapter_id: str
    thread_id: int
    paragraph: int


@dataclass(frozen=True)
class Ledger:
    entries: dict[str, LedgerEntry]
    threads: list[StoredThread]
    resolutions: list[Resolution]


EMPTY_LEDGER = Ledger(entries={}, threads=[], resolutions=[])


@dataclass(frozen=True)
class Failure:
    """一路后台活上一回出错：对的是哪一份输入（`key`）、连错几次、哪一类、打过码的那一行、什么时候。"""

    key: str | None
    attempts: int
    code: str | None
    detail: str | None
    at: str | None


NO_FAILURE = Failure(key=None, attempts=0, code=None, detail=None, at=None)
_LEDGER_FAILURE_KEYS = ("ledger_key", "ledger_attempts", "ledger_error", "ledger_error_detail", "ledger_error_at")


def read_ledger(package: str | Path) -> Ledger:
    """账记过的每一章、账上的每一件事（按 id）、每一处回收。库不在是空的。"""
    try:
        with _opened(package, create=False) as conn:
            if conn is None:
                return EMPTY_LEDGER
            entries = conn.execute("SELECT chapter_id, fingerprint, recorded_at, model FROM ledger_entry").fetchall()
            threads = conn.execute("SELECT id, text, chapter_id, paragraph FROM ledger_thread ORDER BY id").fetchall()
            resolutions = conn.execute("SELECT chapter_id, thread_id, paragraph FROM ledger_resolution ORDER BY chapter_id, paragraph, thread_id"
                                       ).fetchall()
    except (NewerFormatError, sqlite3.DatabaseError):
        return EMPTY_LEDGER
    return Ledger(
        entries={str(row[0]): LedgerEntry(chapter_id=str(row[0]), fingerprint=str(row[1]), recorded_at=row[2], model=row[3]) for row in entries},
        threads=[StoredThread(id=int(row[0]), text=str(row[1]), chapter_id=str(row[2]), paragraph=int(row[3])) for row in threads],
        resolutions=[Resolution(chapter_id=str(row[0]), thread_id=int(row[1]), paragraph=int(row[2])) for row in resolutions],
    )


def record_ledger(package: str | Path, *, chapter_id: str, fingerprint: str, resolved: list[tuple[int, int]],
                  opened: list[tuple[str, int, int | None]], keep: set[str], model: str | None, at: str) -> list[int]:
    """把这一章记成这一份，一个事务：这一章原来回收的全清掉，换成 `resolved` 里的 (事的 id, 段号)；这一章原来埋下的事，`opened` 里
    (一句话, 段号, 沿用哪一件的 id) 沿用到的留着（id 和那一句话不变，段号换新的），没沿用到的删掉、别章对它们的回收一起删；没有沿用的新记一件。
    不在 `keep` 里的章（书里已经没有了）记过的东西一起清掉。账那一路的出错清掉。回 `opened` 每一条落成的那一件的 id。"""
    with _opened(package, create=True) as conn:
        assert conn is not None
        conn.execute("BEGIN IMMEDIATE")
        kept = {reuse for _text, _paragraph, reuse in opened if reuse is not None}
        known = {int(row[0]) for row in conn.execute("SELECT id FROM ledger_thread WHERE chapter_id=?", (chapter_id,))}
        gone = known - kept
        for row in conn.execute("SELECT DISTINCT chapter_id FROM ledger_entry UNION SELECT DISTINCT chapter_id FROM ledger_thread").fetchall():
            if str(row[0]) not in keep and str(row[0]) != chapter_id:
                gone |= {int(one[0]) for one in conn.execute("SELECT id FROM ledger_thread WHERE chapter_id=?", (row[0],))}
                conn.execute("DELETE FROM ledger_entry WHERE chapter_id=?", (row[0],))
                conn.execute("DELETE FROM ledger_resolution WHERE chapter_id=?", (row[0],))
        conn.executemany("DELETE FROM ledger_resolution WHERE thread_id=?", [(one,) for one in gone])
        conn.executemany("DELETE FROM ledger_thread WHERE id=?", [(one,) for one in gone])
        conn.execute("DELETE FROM ledger_resolution WHERE chapter_id=?", (chapter_id,))
        conn.executemany("INSERT OR IGNORE INTO ledger_resolution(chapter_id, thread_id, paragraph) VALUES (?,?,?)",
                         [(chapter_id, thread_id, paragraph) for thread_id, paragraph in resolved])
        ids: list[int] = []
        for text, paragraph, reuse in opened:
            if reuse is not None and reuse in known:
                conn.execute("UPDATE ledger_thread SET paragraph=? WHERE id=?", (paragraph, reuse))
                ids.append(reuse)
                continue
            cursor = conn.execute("INSERT INTO ledger_thread(text, chapter_id, paragraph) VALUES (?,?,?)", (text, chapter_id, paragraph))
            ids.append(int(cursor.lastrowid or 0))
        conn.execute("INSERT INTO ledger_entry(chapter_id, fingerprint, recorded_at, model) VALUES (?,?,?,?) ON CONFLICT(chapter_id) DO UPDATE"
                     " SET fingerprint=excluded.fingerprint, recorded_at=excluded.recorded_at, model=excluded.model",
                     (chapter_id, fingerprint, at, model))
        conn.execute(f"DELETE FROM meta WHERE key IN ({','.join('?' * len(_LEDGER_FAILURE_KEYS))})", _LEDGER_FAILURE_KEYS)
        return ids


def ledger_failure(package: str | Path) -> Failure:
    try:
        with _opened(package, create=False) as conn:
            if conn is None:
                return NO_FAILURE
            key, attempts, code, detail, at = (_meta(conn, name, "") for name in _LEDGER_FAILURE_KEYS)
    except (NewerFormatError, sqlite3.DatabaseError):
        return NO_FAILURE
    if not key:
        return NO_FAILURE
    return Failure(key=key, attempts=int(attempts or 0), code=code or None, detail=detail or None, at=at or None)


def save_ledger_failure(package: str | Path, *, key: str, code: str, detail: str, at: str) -> int:
    """记下账那一路这一次没成（`key` 是这一位、这一章、这一份索引）：回同一个 `key` 上连错了几次（换了就从 1 算）。"""
    with _opened(package, create=True) as conn:
        assert conn is not None
        conn.execute("BEGIN IMMEDIATE")
        same = _meta(conn, "ledger_key", "") == key
        attempts = (int(_meta(conn, "ledger_attempts", "0")) if same else 0) + 1
        for name, value in zip(_LEDGER_FAILURE_KEYS, (key, str(attempts), code, detail, at), strict=True):
            _set_meta(conn, name, value)
        return attempts


# ---------------------------------------------------------------- 卷 / 十章一段的摘要（第 2b 步，`book_map.py`）

@dataclass(frozen=True)
class SegmentRow:
    """一段的那一行。`summary` 是 `None`：还没做成过（只记着错）。出错那一组同 `Digest`：`error_key` 是错在哪一份输入上。"""

    segment_id: str
    input_key: str | None
    summary: str | None
    model: str | None
    built_at: str | None
    error: str | None
    error_detail: str | None
    error_key: str | None
    error_at: str | None
    attempts: int


def read_segments(package: str | Path) -> dict[str, SegmentRow]:
    try:
        with _opened(package, create=False) as conn:
            if conn is None:
                return {}
            rows = conn.execute(
                "SELECT segment_id, input_key, summary, model, built_at, error, error_detail, error_key, error_at, attempts FROM map_segment"
            ).fetchall()
    except (NewerFormatError, sqlite3.DatabaseError):
        return {}
    return {str(row[0]): SegmentRow(segment_id=str(row[0]), input_key=row[1], summary=row[2], model=row[3], built_at=row[4], error=row[5],
                                    error_detail=row[6], error_key=row[7], error_at=row[8], attempts=int(row[9] or 0))
            for row in rows}


def save_segment(package: str | Path, segment_id: str, *, input_key: str, summary: str, model: str, built_at: str,
                 keep: set[str]) -> None:
    """记下一段做成了（错和次数清掉）；书里已经没有的段（不在 `keep` 里的）顺手删掉。"""
    with _opened(package, create=True) as conn:
        assert conn is not None
        conn.execute("BEGIN IMMEDIATE")
        conn.execute(
            "INSERT INTO map_segment(segment_id, input_key, summary, model, built_at, error, error_detail, error_key, error_at, attempts)"
            " VALUES (?,?,?,?,?,NULL,NULL,NULL,NULL,0)"
            " ON CONFLICT(segment_id) DO UPDATE SET input_key=excluded.input_key, summary=excluded.summary, model=excluded.model,"
            " built_at=excluded.built_at, error=NULL, error_detail=NULL, error_key=NULL, error_at=NULL, attempts=0",
            (segment_id, input_key, summary, model, built_at),
        )
        gone = [str(row[0]) for row in conn.execute("SELECT segment_id FROM map_segment") if str(row[0]) not in keep | {segment_id}]
        conn.executemany("DELETE FROM map_segment WHERE segment_id=?", [(one,) for one in gone])


def save_segment_failure(package: str | Path, segment_id: str, *, input_key: str, code: str, detail: str, at: str) -> int:
    """记下一段这一次没做成：回这一份输入上一共错了几次（输入换过就从 1 算）。上一次做成的那一份不抹掉。"""
    with _opened(package, create=True) as conn:
        assert conn is not None
        conn.execute("BEGIN IMMEDIATE")
        row = conn.execute("SELECT error_key, attempts FROM map_segment WHERE segment_id=?", (segment_id,)).fetchone()
        attempts = (int(row[1] or 0) if row is not None and row[0] == input_key else 0) + 1
        conn.execute(
            "INSERT INTO map_segment(segment_id, error, error_detail, error_key, error_at, attempts) VALUES (?,?,?,?,?,?)"
            " ON CONFLICT(segment_id) DO UPDATE SET error=excluded.error, error_detail=excluded.error_detail,"
            " error_key=excluded.error_key, error_at=excluded.error_at, attempts=excluded.attempts",
            (segment_id, code, detail, input_key, at, attempts),
        )
        return attempts


__all__ = [
    "EMPTY_LEDGER",
    "FILENAME",
    "FORMAT_VERSION",
    "KEPT_ON_RESTORE",
    "NO_FAILURE",
    "Digest",
    "Failure",
    "Ledger",
    "LedgerEntry",
    "NewerFormatError",
    "Resolution",
    "SegmentRow",
    "StoredThread",
    "apply_name_scan",
    "clear_digests",
    "epoch",
    "is_paused",
    "ledger_failure",
    "name_group_failure",
    "path_of",
    "read_digests",
    "read_grouping",
    "read_ledger",
    "read_name_hits",
    "read_name_scan",
    "read_segments",
    "record_ledger",
    "save_digest",
    "save_failure",
    "save_grouping",
    "save_ledger_failure",
    "save_name_group_failure",
    "save_segment",
    "save_segment_failure",
    "set_paused",
]
