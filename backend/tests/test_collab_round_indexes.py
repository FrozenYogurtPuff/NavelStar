"""读一条对话时每一轮的查询都走索引（EXP-BATCH45 第 4 条，外部审查报：500 轮、7500 次工具调用回读一次 6003 句 SELECT）。

~~tool_call、context_snapshot、round_forced_skill 的 round_id 不是主键也没有索引~~：每一轮把整张表扫一遍。`_round_view` 每一轮发的每一句
现在跑出来逐句 EXPLAIN QUERY PLAN（不是手抄一份语句清单：以后 `_round_view` 加一张按轮查的表，没索引这里就红）。不量墙钟（全量跑时负载高，
墙钟会偶发红）；500 轮前后的耗时写在报告里。
"""
from __future__ import annotations

import sqlite3
from pathlib import Path
from typing import Any

import pytest

from backend import collab
from backend.storage import closed_after

NEW_INDEXES = {
    "context_snapshot": "ix_context_snapshot_round",
    "tool_call": "ix_tool_call_round",
    "round_forced_skill": "ix_round_forced_skill_round",
    "auto_step": "ix_auto_step_after_round",  # EXPLAIN QUERY PLAN 查出来的第四处
}


def _thread(package: Path) -> None:
    for n in range(3):
        collab.save_round(package, thread_id="t1", round_id=f"r{n}", focus={}, user_message=f"第 {n} 句", context_text=f"第 {n} 轮的上下文",
                          messages=[], tool_calls=[{"name": "read_card", "arguments": {"id": f"k{n}"}, "result": {"ok": True}}] * 2,
                          forced_skills=[{"id": "s1", "name": "技能"}])
    collab.record_auto_step(package, thread_id="t1", after_round_id="r1", run_id="run", step=1, goal="目标", decisions=[], dropped=[],
                            next_step={"say": "下一句"})


def _per_round_statements(package: Path, monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """load_thread 里 `_round_view` 那一段发出去的每一句（绑好值的样子，去重、按先后）。"""
    seen: dict[str, None] = {}
    inside = [False]
    real_view, real_connect = collab._round_view, collab._connect

    def view(*args: Any, **kwargs: Any) -> dict[str, Any]:
        inside[0] = True
        try:
            return real_view(*args, **kwargs)
        finally:
            inside[0] = False

    def connect(target: str | Path) -> sqlite3.Connection:
        conn = real_connect(target)
        conn.set_trace_callback(lambda sql: seen.setdefault(sql, None) if inside[0] else None)
        return conn

    monkeypatch.setattr(collab, "_round_view", view)
    monkeypatch.setattr(collab, "_connect", connect)
    thread = collab.load_thread(package, "t1")
    monkeypatch.undo()
    assert thread is not None and len(thread["rounds"]) == 3
    assert thread["rounds"][1]["autoSteps"] and thread["rounds"][2]["toolCalls"], "夹具没铺到那几张表，下面查的是空表"
    return list(seen)


def _plan(package: Path, sql: str) -> list[str]:
    with closed_after(sqlite3.connect(package / "collab.sqlite3")) as conn:
        return [str(row[3]) for row in conn.execute("EXPLAIN QUERY PLAN " + sql)]


def test_every_per_round_query_in_load_thread_searches_an_index_and_scans_nothing(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    package = tmp_path / "书.navelstar"
    _thread(package)
    statements = _per_round_statements(package, monkeypatch)
    plans = {sql: _plan(package, sql) for sql in statements}
    scans = {sql: plan for sql, plan in plans.items() if any(step.startswith("SCAN") for step in plan)}
    assert scans == {}, "按轮查的语句还在整张表扫"
    for table, index in NEW_INDEXES.items():
        mine = [plan for sql, plan in plans.items() if f" FROM {table} " in f" {sql} "]
        assert mine, f"{table} 那一句没跑到"
        assert all(any(f"USING INDEX {index} " in f"{step} " for step in plan) for plan in mine), (table, mine)


def _rows(package: Path) -> dict[str, list[tuple[Any, ...]]]:
    with closed_after(sqlite3.connect(package / "collab.sqlite3")) as conn:
        tables = [row[0] for row in conn.execute("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")]
        return {table: list(conn.execute(f'SELECT * FROM "{table}" ORDER BY rowid')) for table in tables}


def _indexes(package: Path) -> set[str]:
    with closed_after(sqlite3.connect(package / "collab.sqlite3")) as conn:
        return {str(row[0]) for row in conn.execute("SELECT name FROM sqlite_master WHERE type='index'")}


def test_an_old_collab_database_gets_the_indexes_when_opened_and_keeps_every_row(tmp_path: Path) -> None:
    package = tmp_path / "旧书.navelstar"
    _thread(package)
    with closed_after(sqlite3.connect(package / "collab.sqlite3")) as conn:  # 这几个索引出现之前的库
        for index in NEW_INDEXES.values():
            conn.execute(f"DROP INDEX {index}")
    assert not _indexes(package) & set(NEW_INDEXES.values())
    before = _rows(package)
    assert before["tool_call"] and before["context_snapshot"] and before["round_forced_skill"] and before["auto_step"]
    with closed_after(collab._connect(package)):
        pass
    assert set(NEW_INDEXES.values()) <= _indexes(package)
    assert _rows(package) == before, "建索引动了数据"
    with closed_after(sqlite3.connect(package / "collab.sqlite3")) as conn:
        assert conn.execute("PRAGMA integrity_check").fetchone() == ("ok",)
