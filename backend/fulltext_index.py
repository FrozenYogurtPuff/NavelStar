"""AI 关键词搜索用的全文索引：`<书>/derived/fulltext.sqlite3`（单子 order-fe-step2c-fulltext；作者 10-26 定 0–3 都做、删掉语义索引）。

一段一行，段就是 `read_chapter` 的段（`agent_tools._addressable_paragraphs`：一个换行一段，空行不算一段），段号 1 起。表是 SQLite 自带的 FTS5，
分词用 trigram（`case_sensitive 1`：和原来的逐段子串一样分大小写）：三个字以上的词能当短语 MATCH、按 bm25 排相关度；不到三个字的词 MATCH
不了（trigram 至少要三个字），在同一张表上逐段 `instr` 比字面——和原来 Python 里 `keyword in paragraph` 是同一个判法，不用 LIKE（LIKE 不分 ASCII
大小写，`%` `_` 还得转义）。

**派生、能重建**：不进作品库、不升书的 schema；还原历史不删它（`history._clear_derived` 留 `KEPT_ON_RESTORE`），因为它按内容认过期：

- **随用随补，不要后台任务**：每次搜之前，把这一次要搜的每章正文算一遍 sha256，和 `chapter` 表里记的对一遍；变了的章删掉它那几行、重切重写，
  新章写进来，书里已经没有的章删掉。搜的是哪一份正文就补成哪一份（`search_text` 搜的是作品叠上这一轮还没采纳的提议那一份，`_merged_work`）。
- **补和查在同一个 `BEGIN IMMEDIATE` 事务里**：两次搜索同时进来（两个对话各自在跑），一个补完、查完、提交了，另一个才开始补——不会查到别人刚补成
  另一份正文的行。
- 一章占一个槽位（`chapter.slot`），那一章第 n 段的 rowid 是 `slot << SLOT_BITS | n`：删一章的行按 rowid 区间删，不用扫整张表。

连接一次一开一关（`storage.closed_after`：Windows 上开着的文件不能改名、删除）。没有书（`package` 是 `None`，测试里直接拿一份 work 搜）就在内存里
建一份用完扔掉，走的是同一条路。

用不了时（这台机器的 SQLite 没有 FTS5 或 trigram，建表就报错）抛 `Unavailable`，调用的一方退回逐段子串，并在回包里照实说 `mode`。
文件坏了（不是 SQLite）：是派生的，删了重建；格式版本对不上：整张表重建（一本 160 万字的书建一遍一两秒，不花额度）。
"""
from __future__ import annotations

import hashlib
import sqlite3
from collections.abc import Sequence
from dataclasses import dataclass
from pathlib import Path

from .storage import DERIVED_DIRNAME, closed_after

FILENAME = "fulltext.sqlite3"
FORMAT_VERSION = 1
# 还原历史时留下的那几个文件（`history._clear_derived`）：库本身和它可能有的旁文件。
KEPT_ON_RESTORE = frozenset({FILENAME, f"{FILENAME}-journal", f"{FILENAME}-wal", f"{FILENAME}-shm"})
# rowid = 槽位 << SLOT_BITS | 段号：一章最多 2**20 - 1 段（一百万段），一本书的槽位用不完。
SLOT_BITS = 20
# trigram 要三个字才能 MATCH；更短的词逐段 instr。
MIN_MATCH_CHARS = 3
# 建全文表那一句。单列出来：测试拿一个不存在的分词器换掉它，走的就是「这台机器没有 trigram」那条真报错的路。
PARAGRAPH_TABLE = "CREATE VIRTUAL TABLE IF NOT EXISTS paragraph USING fts5(body, tokenize='trigram case_sensitive 1')"

_SCHEMA = """
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS chapter (chapter_id TEXT PRIMARY KEY, slot INTEGER NOT NULL UNIQUE, text_hash TEXT NOT NULL, paragraphs INTEGER NOT NULL);
"""


class Unavailable(Exception):
    """全文索引用不了（SQLite 没有 FTS5 / trigram，或者别的 SQLite 报错）：调用的一方退回逐段子串，回包照实说。"""


@dataclass(frozen=True)
class Match:
    """一段命中：哪一章、第几段（1 起，同 `read_chapter`）、bm25（越小越相关；只有不到三个字的词时没有相关度，是 `None`）。"""

    chapter_id: str
    paragraph_no: int
    rank: float | None


@dataclass(frozen=True)
class Synced:
    """这一次补了多少：重写了几章、写了几行（几段）、删了几章（书里已经没有的）。"""

    chapters_written: int
    rows_written: int
    chapters_removed: int


def path_of(package: str | Path) -> Path:
    return Path(package).expanduser() / DERIVED_DIRNAME / FILENAME


def text_hash(text: str) -> str:
    """一章正文的哈希：UTF-8 的 sha256（同整理器的 `organizer.text_hash`）。"""
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


def _connect(target: str) -> sqlite3.Connection:
    """开库、建表。FTS5 / trigram 建不起来抛 `Unavailable`；别的 SQLite 报错原样往外抛（文件坏了由 `_open` 删了重来）。"""
    conn = sqlite3.connect(target, timeout=10.0)
    try:
        conn.executescript(_SCHEMA)
        row = conn.execute("SELECT value FROM meta WHERE key='format_version'").fetchone()
        if row is not None and row[0] != str(FORMAT_VERSION):
            # 别的版本写的格式：整张重建，便宜（不花额度）。两版程序轮着开会轮着重建，结果都是对的。
            conn.executescript("DROP TABLE IF EXISTS paragraph; DELETE FROM chapter;")
        try:
            conn.execute(PARAGRAPH_TABLE)
        except sqlite3.OperationalError as error:
            raise Unavailable(f"这台机器的 SQLite 建不了全文索引（{error}）") from error
        conn.execute("INSERT INTO meta(key, value) VALUES ('format_version', ?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
                     (str(FORMAT_VERSION),))
        conn.commit()
    except BaseException:
        conn.close()
        raise
    return conn


def _open(package: str | Path | None) -> sqlite3.Connection:
    """有书：开 `derived/fulltext.sqlite3`（`derived/` 不在就补上；书本身不在照旧抛）；文件坏了删了重建一次。没有书：内存里一份。"""
    if package is None:
        return _connect(":memory:")
    path = path_of(package)
    path.parent.mkdir(exist_ok=True)
    try:
        return _connect(str(path))
    except Unavailable:
        raise
    except sqlite3.OperationalError as error:
        raise Unavailable(f"全文索引打不开（{error}）") from error
    except sqlite3.DatabaseError:
        for name in KEPT_ON_RESTORE:
            (path.parent / name).unlink(missing_ok=True)
        try:
            return _connect(str(path))
        except sqlite3.DatabaseError as error:
            raise Unavailable(f"全文索引坏了、重建也不成（{error}）") from error


def _sync(conn: sqlite3.Connection, chapters: Sequence[tuple[str, str]]) -> Synced:
    """把索引补成 `chapters` 这一份（章 id, 正文）：按正文哈希认，变了的、新的章重切重写，书里已经没有的章删掉。"""
    from .agent_tools import _addressable_paragraphs

    held = {str(row[0]): (int(row[1]), str(row[2])) for row in conn.execute("SELECT chapter_id, slot, text_hash FROM chapter")}
    next_slot = max((slot for slot, _ in held.values()), default=0) + 1
    written = rows = 0
    for chapter_id, text in chapters:
        digest = text_hash(text)
        known = held.get(chapter_id)
        if known is not None and known[1] == digest:
            continue
        if known is None:
            slot = next_slot
            next_slot += 1
        else:
            slot = known[0]
            conn.execute("DELETE FROM paragraph WHERE rowid BETWEEN ? AND ?", (slot << SLOT_BITS, ((slot + 1) << SLOT_BITS) - 1))
        paragraphs = _addressable_paragraphs(text)
        conn.executemany("INSERT INTO paragraph(rowid, body) VALUES (?, ?)",
                         [((slot << SLOT_BITS) | number, body) for number, body in enumerate(paragraphs, start=1)])
        conn.execute("INSERT INTO chapter(chapter_id, slot, text_hash, paragraphs) VALUES (?, ?, ?, ?) "
                     "ON CONFLICT(chapter_id) DO UPDATE SET text_hash=excluded.text_hash, paragraphs=excluded.paragraphs",
                     (chapter_id, slot, digest, len(paragraphs)))
        written += 1
        rows += len(paragraphs)
    current = {chapter_id for chapter_id, _ in chapters}
    gone = [(chapter_id, slot) for chapter_id, (slot, _) in held.items() if chapter_id not in current]
    for chapter_id, slot in gone:
        conn.execute("DELETE FROM paragraph WHERE rowid BETWEEN ? AND ?", (slot << SLOT_BITS, ((slot + 1) << SLOT_BITS) - 1))
        conn.execute("DELETE FROM chapter WHERE chapter_id=?", (chapter_id,))
    return Synced(chapters_written=written, rows_written=rows, chapters_removed=len(gone))


def _phrase(term: str) -> str:
    """一个词当一整个短语交给 MATCH：双引号包起来，词里的双引号写两遍（FTS5 的转义）。"""
    return '"' + term.replace('"', '""') + '"'


def search(package: str | Path | None, chapters: Sequence[tuple[str, str]], terms: Sequence[str]) -> tuple[list[Match], Synced]:
    """先把索引补成 `chapters` 这一份，再找同一段里 `terms` 每一个词都有的那几段（不排序：排序看调用的一方要相关度还是书序）。

    三个字以上的词并成一句 MATCH（`"甲乙丙" AND "丁戊己"`）先挑，每个词再逐段 `instr` 核一遍字面——不到三个字的词只靠这一道；三个字以上的词
    这一道和 MATCH 是同一个答案，核一遍是为了「和逐段子串的答案集合一致」这件事不靠 trigram 的细节成立。
    """
    words = [term for term in terms if term]
    long_words = [term for term in words if len(term) >= MIN_MATCH_CHARS]
    try:
        with closed_after(_open(package)) as conn:
            conn.execute("BEGIN IMMEDIATE")
            synced = _sync(conn, chapters)
            if not words:
                return [], synced
            slots = {int(row[0]): str(row[1]) for row in conn.execute("SELECT slot, chapter_id FROM chapter")}
            literal = " AND ".join("instr(body, ?) > 0" for _ in words)
            if long_words:
                rows = conn.execute(f"SELECT rowid, bm25(paragraph) FROM paragraph WHERE paragraph MATCH ? AND {literal}",
                                    (" AND ".join(_phrase(term) for term in long_words), *words)).fetchall()
            else:
                rows = conn.execute(f"SELECT rowid, NULL FROM paragraph WHERE {literal}", tuple(words)).fetchall()
    except Unavailable:
        raise
    except sqlite3.DatabaseError as error:
        raise Unavailable(f"全文索引出错（{error}）") from error
    mask = (1 << SLOT_BITS) - 1
    found = [Match(chapter_id=slots[int(rowid) >> SLOT_BITS], paragraph_no=int(rowid) & mask, rank=None if rank is None else float(rank))
             for rowid, rank in rows]
    return found, synced


__all__ = ["FILENAME", "KEPT_ON_RESTORE", "MIN_MATCH_CHARS", "Match", "Synced", "Unavailable", "path_of", "search", "text_hash"]
