"""全书替换那一下把同一次替换也做在索引上，不让整本书重新索引（CONTROL 11-10 补，EXP-BATCH14 R12；单子 order-be-book-replace 末尾那一节）。

给主角改名，改到的每一章哈希都变，后台会一章一章再问索引模型、账再记一遍，撤回再来一遍；补完之前前情提要里都是旧名字。这里在书提交以后
（`book_replace.replace_book`）把同一次替换（同一个串、同样区分大小写、从前往后不重叠：`book_replace.find_matches`）做在那几章的索引上：

- **章索引**（`chapter_digest`）：摘要、关键事件、出场名字、埋下 / 回收里的每一串字；`text_hash` 换成新正文的。段数不变（段号照用）。
- **账**：那几章埋下的事（`ledger_thread.text`）换字；原来记好的那一段（`open_threads.state` 的 `valid`）按新内容重放一遍，各章的指纹
  （`ledger_entry.fingerprint`）换成新算的（`_refingerprint`）。
- **段摘要**（`map_segment`）：原来做好了的、含改到的章的那几段，摘要换字、`input_key` 按新的章索引重算。
- **名字并法**（`name_grouping`）：名字里有那个串的，给换出来的新名字补一条同样的决定（规范名同样换），旧的留着——没换的章里旧名字还在；
  新名字不用再拿去问模型。出现在哪（`name_hit`）不花额度，照旧按正文哈希重扫。

改不了的那几章什么都不动，照现在的规矩排队重新索引：替换串（找的或换成的）带换行（段号会变）；这一章索引本来就过期、失败、没做；换完段数
对不上。锁着、没勾的章正文没换，不在 `changed` 里，索引也不动。

**顺序**：书先提交、成功以后再改索引；索引库不在书的写事务里。改索引出任何错都只记日志、整笔不动（那几章照旧排队重做）——**不许因为索引
让替换失败或回滚**。

**撤回**（CONTROL 定，`restore`）：不反着替换一遍（索引里原本就有新名字的地方会被一起改回去）。替换那一下把改到的那几行原样（连同原来的
`text_hash`）记进索引库的 `replace_backup`（按替换的 id）；撤回以后哪一章正文的哈希又等于原来那一个，就把那一章原来那几行放回去，0 次调用；
几章都放回去了，账的指纹、段摘要也整份放回去。对不上的（撤回时有几处没撤成）照旧排队重新索引。
"""
from __future__ import annotations

import json
import logging
from collections.abc import Mapping, Sequence
from dataclasses import replace
from datetime import UTC, datetime
from pathlib import Path
from typing import Any

_LOG = logging.getLogger(__name__)
BACKUP_TABLE = "replace_backup"
_DIGEST_TEXT_FIELDS = ("key_events", "names", "opened", "resolved")


class _Swap:
    def __init__(self, find: str, replacement: str, case_sensitive: bool) -> None:
        self.find, self.replacement, self.case_sensitive = find, replacement, case_sensitive

    def text(self, value: str) -> str:
        from .book_replace import find_matches, replaced

        return replaced(value, find_matches(value, self.find, self.case_sensitive), self.replacement)

    def deep(self, value: Any) -> Any:
        """一份索引里的每一串字都换（字典的键不动：那是格子名）。"""
        if isinstance(value, str):
            return self.text(value)
        if isinstance(value, list):
            return [self.deep(one) for one in value]
        if isinstance(value, dict):
            return {key: self.deep(one) for key, one in value.items()}
        return value


def _refingerprint(book: Sequence[Any], digests: Mapping[str, Any], ledger: Any, recorded: set[str]) -> dict[str, str]:
    """原来记好的那一段（`recorded`，书序连着的那几章）按新内容重放（同 `open_threads.state` 的那一圈，只是不比指纹）：每章此刻的指纹。"""
    from . import open_threads

    stored: dict[str, list[Any]] = {}
    for one in ledger.threads:
        stored.setdefault(one.chapter_id, []).append(one)
    resolutions: dict[str, list[Any]] = {}
    for done in ledger.resolutions:
        resolutions.setdefault(done.chapter_id, []).append(done)
    still_open = open_threads._OpenSet()
    out: dict[str, str] = {}
    for link in open_threads.chain(book):
        chapter_id = link.chapter.id
        digest = digests.get(chapter_id)
        if chapter_id not in recorded or digest is None or not open_threads.index_ready(link.chapter, digest):
            break
        found = still_open.candidates(open_threads.sentences(digest))
        out[chapter_id] = open_threads.fingerprint(link.chapter, digest, found)
        allowed = {one.id for one in found}
        for done in resolutions.get(chapter_id, []):
            if done.thread_id in allowed and done.thread_id in still_open.threads:
                still_open.remove(done.thread_id)
        for one in sorted(stored.get(chapter_id, []), key=lambda one: (one.paragraph, one.id)):
            still_open.add(open_threads.Thread(id=one.id, text=one.text, opened_seq=link.seq, opened_chapter_id=chapter_id,
                                               opened_paragraph=one.paragraph))
    return out


def _rows(conn: Any, sql: str, params: Sequence[Any]) -> list[dict[str, Any]]:
    cursor = conn.execute(sql, params)
    names = [column[0] for column in cursor.description]
    return [dict(zip(names, row, strict=True)) for row in cursor.fetchall()]


def _marks(count: int) -> str:
    return ",".join("?" * count)


def patch(package: str | Path, replace_id: str, changed: Mapping[str, tuple[str, str]], find: str, replacement: str,
          case_sensitive: bool) -> None:
    """`changed`：这一次正文换了的那几章，章 id → (换前, 换后)。改索引出任何错都只记日志、整笔不动（`replace_book` 照样成功）。"""
    from . import organizer_store

    if not changed or not organizer_store.path_of(package).exists():
        return
    try:
        _patch(package, replace_id, changed, _Swap(find, replacement, case_sensitive))
    except Exception as error:  # noqa: BLE001 - 见模块说明「顺序」：索引改不成，那几章照旧排队重新索引
        _LOG.warning("book replace: index not patched (chapters requeue): %s", type(error).__name__)


def _patch(package: str | Path, replace_id: str, changed: Mapping[str, tuple[str, str]], swap: _Swap) -> None:
    from . import book_map, open_threads, organizer, organizer_store

    book = organizer.read_book(package, migrate=False)
    if book is None:
        return
    digests = organizer_store.read_digests(package)
    ledger = organizer_store.read_ledger(package)
    segment_rows = organizer_store.read_segments(package)
    volumes = book_map.read_volumes(package)
    old_book = [organizer.chapter_text(one.id, one.title, changed[one.id][0]) if one.id in changed else one for one in book]
    before = open_threads.state(old_book, digests, ledger)
    recorded = {link.chapter.id for link in before.links[:before.valid]}
    done_segments = {segment.id for segment in book_map.segments(old_book, volumes)
                     if (row := segment_rows.get(segment.id)) is not None and row.summary
                     and row.input_key is not None and row.input_key == book_map.input_key(segment, digests)}

    multiline = "\n" in swap.find or "\n" in swap.replacement
    now = {one.id: one for one in book}
    patched: dict[str, Any] = {}
    for chapter_id, (old_text, _new_text) in changed.items():
        digest, chapter = digests.get(chapter_id), now.get(chapter_id)
        if (multiline or digest is None or chapter is None or not digest.summary or digest.text_hash != organizer.text_hash(old_text)
                or digest.paragraph_count != len(chapter.paragraphs)):
            continue
        patched[chapter_id] = replace(digest, text_hash=chapter.hash, summary=swap.text(digest.summary),
                                      **{name: swap.deep(getattr(digest, name)) for name in _DIGEST_TEXT_FIELDS})
    if not patched:
        return
    new_digests = {**digests, **patched}
    threads = [replace(one, text=swap.text(one.text)) if one.chapter_id in patched else one for one in ledger.threads]
    fingerprints = _refingerprint(book, new_digests, replace(ledger, threads=threads), recorded)
    segments = {}
    for segment in book_map.segments(book, volumes):
        if segment.id in done_segments and any(chapter.id in patched for _, chapter in segment.chapters):
            key = book_map.input_key(segment, new_digests)
            if key is not None:
                segments[segment.id] = (swap.text(str(segment_rows[segment.id].summary)), key)

    with organizer_store._opened(package, create=False) as conn:
        if conn is None:
            return
        conn.execute("BEGIN IMMEDIATE")
        try:
            ids = list(patched)
            backup = {
                "digests": _rows(conn, f"SELECT * FROM chapter_digest WHERE chapter_id IN ({_marks(len(ids))})", ids),
                "threads": _rows(conn, f"SELECT * FROM ledger_thread WHERE chapter_id IN ({_marks(len(ids))})", ids),
                "entries": _rows(conn, f"SELECT * FROM ledger_entry WHERE chapter_id IN ({_marks(len(fingerprints))})", list(fingerprints))
                if fingerprints else [],
                "segments": _rows(conn, f"SELECT * FROM map_segment WHERE segment_id IN ({_marks(len(segments))})", list(segments))
                if segments else [],
            }
            for chapter_id, digest in patched.items():
                conn.execute(
                    "UPDATE chapter_digest SET text_hash=?, summary=?, key_events=?, names=?, opened=?, resolved=? WHERE chapter_id=?",
                    (digest.text_hash, digest.summary, *(json.dumps(getattr(digest, name), ensure_ascii=False) for name in _DIGEST_TEXT_FIELDS),
                     chapter_id))
            for one in threads:
                if one.chapter_id in patched:
                    conn.execute("UPDATE ledger_thread SET text=? WHERE id=?", (one.text, one.id))
            for chapter_id, value in fingerprints.items():
                conn.execute("UPDATE ledger_entry SET fingerprint=? WHERE chapter_id=?", (value, chapter_id))
            for segment_id, (summary, key) in segments.items():
                conn.execute("UPDATE map_segment SET summary=?, input_key=? WHERE segment_id=?", (summary, key, segment_id))
            for name, canonical, kind, decided_at, model in conn.execute(
                    "SELECT name, canonical, kind, decided_at, model FROM name_grouping").fetchall():
                renamed = swap.text(str(name))
                if renamed != name:
                    conn.execute("INSERT OR IGNORE INTO name_grouping(name, canonical, kind, decided_at, model) VALUES (?,?,?,?,?)",
                                 (renamed, swap.text(str(canonical)), kind, decided_at, model))
            conn.execute(f"CREATE TABLE IF NOT EXISTS {BACKUP_TABLE} (replace_id TEXT PRIMARY KEY, created_at TEXT NOT NULL, payload_json TEXT NOT NULL)")
            conn.execute(f"INSERT OR REPLACE INTO {BACKUP_TABLE}(replace_id, created_at, payload_json) VALUES (?,?,?)",
                         (replace_id, datetime.now(UTC).isoformat(), json.dumps(backup, ensure_ascii=False)))
            conn.commit()
        except Exception:
            conn.rollback()
            raise


def restore(package: str | Path, replace_id: str) -> None:
    """撤回替换以后：正文哈希又等于原来那一个的章，把原来那几行索引放回去；都放回去了，账的指纹、段摘要也放回去。出错只记日志。"""
    from . import organizer_store

    if not organizer_store.path_of(package).exists():
        return
    try:
        _restore(package, replace_id)
    except Exception as error:  # noqa: BLE001 - 同 `patch`：放不回去就照旧排队重新索引
        _LOG.warning("book replace undo: index not restored (chapters requeue): %s", type(error).__name__)


def _put(conn: Any, table: str, row: Mapping[str, Any]) -> None:
    columns = list(row)
    conn.execute(f"INSERT OR REPLACE INTO {table}({','.join(columns)}) VALUES ({_marks(len(columns))})", [row[name] for name in columns])


def _restore(package: str | Path, replace_id: str) -> None:
    from . import organizer, organizer_store

    book = organizer.read_book(package, migrate=False)
    if book is None:
        return
    hashes = {one.id: one.hash for one in book}
    with organizer_store._opened(package, create=False) as conn:
        if conn is None:
            return
        if conn.execute("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", (BACKUP_TABLE,)).fetchone() is None:
            return
        conn.execute("BEGIN IMMEDIATE")
        try:
            found = conn.execute(f"SELECT payload_json FROM {BACKUP_TABLE} WHERE replace_id=?", (replace_id,)).fetchone()
            if found is None:
                conn.rollback()
                return
            backup = json.loads(found[0])
            back = {str(row["chapter_id"]) for row in backup["digests"] if hashes.get(str(row["chapter_id"])) == row["text_hash"]}
            for row in backup["digests"]:
                if str(row["chapter_id"]) in back:
                    _put(conn, "chapter_digest", row)
            for row in backup["threads"]:
                if str(row["chapter_id"]) in back:
                    _put(conn, "ledger_thread", row)
            if len(back) == len(backup["digests"]):
                for row in backup["entries"]:
                    _put(conn, "ledger_entry", row)
                for row in backup["segments"]:
                    _put(conn, "map_segment", row)
            conn.execute(f"DELETE FROM {BACKUP_TABLE} WHERE replace_id=?", (replace_id,))
            conn.commit()
        except Exception:
            conn.rollback()
            raise
