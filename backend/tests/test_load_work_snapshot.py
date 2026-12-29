"""整书读取一次只看一个版本（EXP-BATCH45 第 1 条，外部审查报、exp 复现 `.worktree/exp-runtime/gptprobe/p1_mixed.py`）。

`load_work` 依次跑十几个 loader，每个自己发 SELECT。不包事务时每一句各看各的快照：中途别的连接提交一笔，同一份回包里版本号是旧的、
卷名和设定卡却是新的。这里不靠线程碰运气，直接在 `_load_meta` 后面插一个 loader，用另一条连接改完提交。
"""
from __future__ import annotations

import sqlite3
from pathlib import Path
from typing import Any

import pytest

from backend import (
    app,  # noqa: F401  卡的 loader 随 backend.app 登记（只 import storage 会缺设定卡）
)
from backend.aggregate import aggregate_assembler
from backend.storage import _load_meta, closed_after, load_work, package_db_path


def _picture(work: dict[str, Any], volume_id: str, concept_id: str) -> tuple[int, str, str]:
    volume = next(v for v in work["volumes"] if v["id"] == volume_id)
    concept = next(c for c in work["concepts"] if c["id"] == concept_id)
    return work["revision"], volume["title"], concept["title"]


def test_a_write_committed_between_two_loaders_shows_up_whole_on_the_next_read_and_not_at_all_in_this_one(
        seeded: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    before = load_work(seeded)
    volume_id = before["volumes"][0]["id"]
    concept_id = before["concepts"][-1]["id"]
    old = _picture(before, volume_id, concept_id)
    new = (old[0] + 1, f"{old[1]}改", f"{old[2]}改")

    with closed_after(sqlite3.connect(package_db_path(seeded), timeout=1.0)) as other:
        def commit_from_another_connection(_: sqlite3.Connection) -> dict[str, Any]:
            # 卷在 `_load_meta` 后面第一个读，设定卡是最后一个 loader 读：一前一后都改，整段都在同一个快照里才对得上。
            other.execute("UPDATE volume SET title=? WHERE id=?", (new[1], volume_id))
            other.execute("UPDATE concept SET title=? WHERE id=?", (new[2], concept_id))
            other.execute("UPDATE work SET revision=revision+1 WHERE id=1")
            other.commit()  # WAL：读事务开着，这一笔照样提交得上（timeout 1 秒，被卡住就会抛 database is locked）
            return {}

        loaders = list(aggregate_assembler.loaders)
        loaders.insert(loaders.index(_load_meta) + 1, commit_from_another_connection)
        with monkeypatch.context() as patched:  # 只撤自己这一处（~~`monkeypatch.undo()`~~，CONTROL 11-26）
            patched.setattr(aggregate_assembler, "loaders", loaders)
            during = load_work(seeded)

    assert _picture(during, volume_id, concept_id) == old, "这一份回包里混进了中途提交的那一笔"
    assert _picture(load_work(seeded), volume_id, concept_id) == new, "下一次读要整体是改之后的"


def test_every_registered_loader_only_reads_so_ending_the_read_transaction_with_a_rollback_drops_nothing(seeded: Path,
                                                                                                         monkeypatch: pytest.MonkeyPatch) -> None:
    """`load_work` 用回滚结束读事务，前提是登记的 loader 都只读。哪天加了写库的 loader，这条红，回去重新想收尾用 commit 还是 rollback。"""
    statements: list[str] = []
    assemble = aggregate_assembler.assemble

    def traced(conn: sqlite3.Connection, base: dict[str, Any]) -> dict[str, Any]:
        conn.set_trace_callback(statements.append)
        try:
            return assemble(conn, base)
        finally:
            conn.set_trace_callback(None)

    monkeypatch.setattr(aggregate_assembler, "assemble", traced)
    work = load_work(seeded)
    assert work["chapters"] and work["concepts"], "示例书没读出东西，下面那句等于没查"
    assert len(statements) >= len(aggregate_assembler.loaders)
    assert [sql for sql in statements if not sql.lstrip().upper().startswith("SELECT")] == []


def test_chapter_load_keeps_volume_order_without_sorting_full_text_in_sqlite(seeded: Path) -> None:
    from backend.storage import _load_chapters, open_package

    with open_package(seeded) as conn:
        conn.execute("INSERT INTO volume(id, position, title) VALUES ('a-last', 80, '尾卷')")
        conn.executemany(
            "INSERT INTO chapter(id, volume_id, position, title, text) VALUES (?, ?, ?, '章', ?)",
            [('free', None, 0, '未分卷'), ('late', 'a-last', 1, '后'), ('early', 'a-last', 0, '前文' * 3000)],
        )
        statements: list[str] = []
        conn.set_trace_callback(statements.append)
        chapters = _load_chapters(conn)["chapters"]
        conn.set_trace_callback(None)
        assert [ch["id"] for ch in chapters if ch["id"] in {"c1", "free", "late", "early"}] == ["c1", "early", "late", "free"]
        assert next(ch["wordCount"] for ch in chapters if ch["id"] == "early") == 6000
        reads = [sql for sql in statements if "FROM chapter " in sql]
        assert len(reads) == 1
        plan = [row[3] for row in conn.execute("EXPLAIN QUERY PLAN " + reads[0])]
        assert not any("TEMP B-TREE" in step for step in plan), plan
