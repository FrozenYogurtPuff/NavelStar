"""读一条对话时发的每一句都走索引（EXP-BATCH45 第 4 条，外部审查报：500 轮、7500 次工具调用回读一次 6003 句 SELECT）。

~~tool_call、context_snapshot、round_forced_skill 的 round_id 不是主键也没有索引~~：每一轮把整张表扫一遍；~~round 按 thread_id、mode_change
按时间~~（CONTROL 11-23「凡是还有 SCAN 的都补上」）扫的是整本书。`load_thread` 发的每一句现在跑出来逐句 EXPLAIN QUERY PLAN（不是手抄一份
语句清单：以后 `load_thread` / `_round_view` 加一句没索引的查询，这里就红）。不量墙钟（全量跑时负载高，墙钟会偶发红）；500 轮前后的耗时写在
报告里。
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
    "round": "ix_round_thread",  # 下面两处是按对话的（一次读一句），CONTROL 11-23 补
    "mode_change": "ix_mode_change_at",
}


def _thread(package: Path) -> None:
    for n in range(3):
        collab.save_round(package, thread_id="t1", round_id=f"r{n}", focus={}, user_message=f"第 {n} 句", context_text=f"第 {n} 轮的上下文",
                          messages=[], tool_calls=[{"name": "read_card", "arguments": {"id": f"k{n}"}, "result": {"ok": True}}] * 2,
                          forced_skills=[{"id": "s1", "name": "技能"}])
        if n == 0:  # 第一轮和最后一轮之间换两回档（缺省是哪一档都至少记下一行 mode_change）
            collab.set_ai_mode(package, "readonly")
            collab.set_ai_mode(package, "continuous")
    collab.record_auto_step(package, thread_id="t1", after_round_id="r1", run_id="run", step=1, goal="目标", decisions=[], dropped=[],
                            next_step={"say": "下一句"})


def _load_thread_selects(package: Path, monkeypatch: pytest.MonkeyPatch, *, include_deleted: bool) -> list[str]:
    """load_thread 打开库以后发出去的每一句 SELECT（绑好值的样子，去重、按先后；`_connect` 里建表那几句不算）。"""
    seen: dict[str, None] = {}
    real_connect = collab._connect

    def connect(target: str | Path) -> sqlite3.Connection:
        conn = real_connect(target)
        conn.set_trace_callback(lambda sql: seen.setdefault(sql, None) if sql.lstrip().upper().startswith("SELECT") else None)
        return conn

    with monkeypatch.context() as patched:  # 只撤自己这一处（~~`monkeypatch.undo()`~~，CONTROL 11-26）
        patched.setattr(collab, "_connect", connect)
        thread = collab.load_thread(package, "t1", include_deleted=include_deleted)
    assert thread is not None and len(thread["rounds"]) == 3
    assert thread["rounds"][1]["autoSteps"] and thread["rounds"][2]["toolCalls"] and thread["modeChanges"], "夹具没铺到那几张表，下面查的是空表"
    return list(seen)


def _plan(package: Path, sql: str) -> list[str]:
    with closed_after(sqlite3.connect(package / "collab.sqlite3")) as conn:
        return [str(row[3]) for row in conn.execute("EXPLAIN QUERY PLAN " + sql)]


@pytest.mark.parametrize("include_deleted", [False, True], ids=["collab-panel", "manage"])
def test_every_query_in_load_thread_searches_an_index_and_scans_nothing(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, include_deleted: bool
) -> None:
    package = tmp_path / "书.navelstar"
    _thread(package)
    statements = _load_thread_selects(package, monkeypatch, include_deleted=include_deleted)
    plans = {sql: _plan(package, sql) for sql in statements}
    scans = {sql: plan for sql, plan in plans.items() if any(step.startswith("SCAN") for step in plan)}
    assert scans == {}, "load_thread 里还有整张表扫的语句"
    for table, index in NEW_INDEXES.items():
        mine = [plan for sql, plan in plans.items() if f" FROM {table} " in f" {sql} "]
        assert mine, f"{table} 那一句没跑到"
        assert all(any(f"USING INDEX {index} " in f"{step} " for step in plan) for plan in mine), (table, mine)
    for table in ("round", "mode_change"):  # 按索引的顺序读出来就是要的先后，不另排
        mine = [plan for sql, plan in plans.items() if f" FROM {table} " in f" {sql} "]
        assert not [plan for plan in mine if any("TEMP B-TREE" in step for step in plan)], (table, mine)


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
            # IF EXISTS：哪天建索引那一句丢了，这条要红在下面「开一次就建上」，不是红在这里拿不掉（11-23 刀 K4 / K5 打出来的）。
            conn.execute(f"DROP INDEX IF EXISTS {index}")
    assert not _indexes(package) & set(NEW_INDEXES.values())
    before = _rows(package)
    assert all(before[table] for table in NEW_INDEXES), {table: len(before[table]) for table in NEW_INDEXES}
    with closed_after(collab._connect(package)):
        pass
    assert set(NEW_INDEXES.values()) <= _indexes(package)
    assert _rows(package) == before, "建索引动了数据"
    with closed_after(sqlite3.connect(package / "collab.sqlite3")) as conn:
        assert conn.execute("PRAGMA integrity_check").fetchone() == ("ok",)
