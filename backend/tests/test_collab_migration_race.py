"""旧书第一次被打开时补列，**几个请求同时打开**不撞车（10-05 8000：刚重启时 `/change-items`、`/change-sets` 两个请求同时第一次打开
《魔法少女放送中》的 collab 库，都判「没 `opening_text` 这一列」、都去加，后加的那个 `duplicate column name`，各 500 一次）。

撞车靠运气复现不稳：这里让每个连接**看完「有没有这一列」就停在一道栅栏上**，等大家都看完了再一起往下走——都看到「没有」、都去加，
是最坏的那种交错，每次都一样。栅栏等不齐（比如加列被锁排成一个一个来）就超时放行，不会卡死。
"""
from __future__ import annotations

import sqlite3
import threading
from pathlib import Path
from typing import Any, cast

import pytest

from backend import collab

OPENERS = 6


def _old_book(root: Path) -> None:
    """第 1 版之前的 collab 库：`round` 没有 `focus_json`、`thread` 没有 `opening_text`，各有一行旧数据。"""
    root.mkdir(parents=True)
    conn = sqlite3.connect(root / "collab.sqlite3")
    conn.executescript(
        """
        CREATE TABLE thread (id TEXT PRIMARY KEY, focus_json TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
        CREATE TABLE round (id TEXT PRIMARY KEY, thread_id TEXT NOT NULL REFERENCES thread(id), created_at TEXT NOT NULL,
                            user_message TEXT NOT NULL, messages_json TEXT NOT NULL);
        INSERT INTO thread VALUES ('t-old', '{}', '2026-09-01', '2026-09-01');
        INSERT INTO round VALUES ('r-old', 't-old', '2026-09-01', '旧的一轮', '[]');
        """
    )
    conn.commit()
    conn.close()


def _all_look_before_anyone_adds(monkeypatch: pytest.MonkeyPatch) -> None:
    barrier = threading.Barrier(OPENERS, timeout=2)
    real_connect = cast(Any, sqlite3.connect)

    class LookThenWait(sqlite3.Connection):
        def execute(self, sql: str, *args: Any) -> sqlite3.Cursor:  # type: ignore[override]
            cursor = super().execute(sql, *args)
            if sql.startswith("PRAGMA table_info("):
                rows = cursor.fetchall()
                try:
                    barrier.wait()
                except threading.BrokenBarrierError:
                    pass
                return _Rows(rows)  # type: ignore[return-value]
            return cursor

    def connect(*args: Any, **kwargs: Any) -> sqlite3.Connection:
        return real_connect(*args, factory=LookThenWait, timeout=10, **kwargs)

    monkeypatch.setattr(collab.sqlite3, "connect", connect)


class _Rows:
    """`PRAGMA table_info` 的结果先读出来再交回（栅栏前读的那一份，就是这个连接「看到」的样子）。"""

    def __init__(self, rows: list[Any]) -> None:
        self._rows = rows

    def __iter__(self) -> Any:
        return iter(self._rows)

    def fetchall(self) -> list[Any]:
        return list(self._rows)


def test_books_opened_by_several_requests_at_once_all_open_and_get_each_column_once(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    book = tmp_path / "book"
    _old_book(book)
    errors: list[BaseException] = []

    def open_it() -> None:
        try:
            collab._connect(book).close()
        except BaseException as exc:  # noqa: BLE001 - 收起来在主线程里断
            errors.append(exc)

    with monkeypatch.context() as patched:  # 只撤自己这一处（~~`monkeypatch.undo()`~~ 会连 conftest 的环境一起撤，CONTROL 11-26）
        _all_look_before_anyone_adds(patched)
        threads = [threading.Thread(target=open_it) for _ in range(OPENERS)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join(timeout=30)
    assert errors == []
    conn = sqlite3.connect(book / "collab.sqlite3")
    thread_columns = [row[1] for row in conn.execute("PRAGMA table_info(thread)")]
    round_columns = [row[1] for row in conn.execute("PRAGMA table_info(round)")]
    assert thread_columns.count("opening_text") == 1
    assert round_columns.count("focus_json") == 1
    # 旧数据一行不丢：旧对话的开场盘点是空的，旧轮次的焦点是补列时的默认值。
    assert conn.execute("SELECT id, opening_text FROM thread").fetchall() == [("t-old", None)]
    assert conn.execute("SELECT id, user_message, focus_json FROM round").fetchall() == [("r-old", "旧的一轮", "{}")]
    assert conn.execute("PRAGMA user_version").fetchone() == (2,)


def test_a_failure_that_is_not_a_duplicate_column_still_surfaces(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    """只把「别人已经加好了」当成功：别的错（比如盘满、库坏）照常往上抛。"""
    book = tmp_path / "book"
    _old_book(book)
    real_connect = cast(Any, sqlite3.connect)

    class FailingAlter(sqlite3.Connection):
        def execute(self, sql: str, *args: Any) -> sqlite3.Cursor:  # type: ignore[override]
            if sql.startswith("ALTER TABLE"):
                raise sqlite3.OperationalError("database or disk is full")
            return super().execute(sql, *args)

    monkeypatch.setattr(collab.sqlite3, "connect", lambda *a, **k: real_connect(*a, factory=FailingAlter, **k))
    with pytest.raises(sqlite3.OperationalError, match="disk is full"):
        collab._connect(book)
