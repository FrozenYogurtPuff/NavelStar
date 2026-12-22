"""协作库第一次建出来只写一笔（12-23 三单合一的门槛 gate-2：`reroll-versions.spec.ts` 开页那一刻 `/change-sets`、`/agent/threads` 等满 5 秒回 503）。

~~三十几张表和索引一句一句各自提交~~：回滚日志模式下每一句都要整库独占、都要落一次盘，盘正忙时同时进来的几个请求排在后面等满 5 秒。
"""
from __future__ import annotations

import sqlite3
import threading
from contextlib import closing
from pathlib import Path

import pytest

from backend import collab


def _writes(db: Path) -> int:
    """这个库提交过几次写：文件头第 24–27 字节那个计数（回滚日志模式下每一笔写事务加一）。"""
    return int.from_bytes(db.read_bytes()[24:28], "big")


def _objects(db: Path) -> set[str]:
    with closing(sqlite3.connect(db)) as conn:
        return {str(row[0]) for row in conn.execute("SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'")}


def test_a_new_collab_database_is_created_in_one_write_and_later_opens_write_nothing(tmp_path: Path) -> None:
    """变异点：建表那一串照旧一句一句提交（三十几次）；建全以后每次打开又写一次。`user_version` 那一格先写，算一次。"""
    collab._connect(tmp_path).close()
    db = tmp_path / "collab.sqlite3"
    assert len(_objects(db)) > 30
    assert _writes(db) == 2
    for _ in range(3):
        collab._connect(tmp_path).close()
    assert _writes(db) == 2


def test_a_missing_table_is_added_in_one_write_and_the_rest_is_kept(tmp_path: Path) -> None:
    """老库里少几张新表：补上，原有的行一行不动，也是一笔。变异点：只看表在不在、不看索引。"""
    with closing(collab._connect(tmp_path)) as conn:
        whole = {str(row[0]) for row in conn.execute("SELECT name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%'")}
        index = str(conn.execute("SELECT name FROM sqlite_master WHERE type='index' AND sql IS NOT NULL LIMIT 1").fetchone()[0])
        conn.execute("INSERT INTO thread(id,focus_json,created_at,updated_at) VALUES('t','{}','a','a')")
        conn.commit()
        conn.execute("DROP TABLE mcp_refused")
        conn.execute("DROP TABLE thread_source")
        conn.execute(f'DROP INDEX "{index}"')
        conn.commit()
    db = tmp_path / "collab.sqlite3"
    before = _writes(db)
    collab._connect(tmp_path).close()
    assert _objects(db) == whole
    assert _writes(db) == before + 1
    with closing(collab._connect(tmp_path)) as conn:
        assert [row[0] for row in conn.execute("SELECT id FROM thread")] == ["t"]


def test_eight_requests_opening_a_new_book_at_once_all_get_the_whole_schema(tmp_path: Path) -> None:
    """同时第一次打开：谁都不报错、都看得见全套表，只有一个真写。"""
    gate = threading.Barrier(8)
    seen: list[int] = []
    failed: list[BaseException] = []

    def go() -> None:
        gate.wait()
        try:
            with closing(collab._connect(tmp_path)) as conn:
                seen.append(int(conn.execute("SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name='mcp_refused'").fetchone()[0]))
        except BaseException as error:  # noqa: BLE001 - 线程里抛的要带回来断言
            failed.append(error)

    threads = [threading.Thread(target=go) for _ in range(8)]
    for one in threads:
        one.start()
    for one in threads:
        one.join()
    assert failed == []
    assert seen == [1] * 8


def test_a_failure_halfway_leaves_no_half_built_schema(tmp_path: Path) -> None:
    """建到一半出错：这一次一张都不留，下次打开从头建。变异点：不包在一笔事务里（前面建成的二十几张留在库里）。"""
    db = tmp_path / "collab.sqlite3"
    with closing(sqlite3.connect(db)) as conn:
        conn.execute("CREATE TABLE blocker(x)")
        conn.execute("CREATE INDEX thread_source ON blocker(x)")  # 占着后面那张表的名字：走到那一句就报错
        conn.commit()
    with pytest.raises(sqlite3.OperationalError):
        collab._connect(tmp_path)
    assert _objects(db) == {"blocker", "thread_source"}
