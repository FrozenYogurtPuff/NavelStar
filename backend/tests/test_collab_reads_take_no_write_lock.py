"""开页那几笔读不拿协作库的写锁（11-02 fe 总门槛 @ b1c2b82：e2e 刚开跑那一分钟 `GET /change-sets?threadId=…`、`/agent/threads`、
`/change-items` 回 500，回包体只有 Internal Server Error）。

~~`collab._connect` 每连一次都 `PRAGMA user_version = 2`~~：同一个值也是一次写，要整库的独占锁；协作库是回滚日志模式，独占锁要等所有别的
连接读完、写完。于是一笔纯读也得排在任何一个开着的读、任何一个写事务后面，排过 5 秒（sqlite3 默认忙等）就 `database is locked` → 500。
排着的那一笔还先占了 PENDING，后来的读连 `SELECT` 都开不了，一起等满 5 秒。

这里让另一条连接攥着协作库不放（一个开着的读 / 一个写到一半的事务），开页那几笔读挨个打过去：照样都是 200。攥着的那一条在请求期间一直
不放，所以「把忙等调长」等不过去，只有读那一路不写才过得去。
"""
from __future__ import annotations

import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app

# 开页时读协作库的那几条（前端 `CollabHistory` / 侧栏 / 模式按钮），`threadId` 那一条是 ai-decide 红的那一笔。
PAGE_OPEN_READS = ("/change-items", "/change-sets", "/change-sets?threadId=t-none", "/agent/threads", "/ai-mode")


@pytest.mark.parametrize("hold", ["open_read", "write_transaction"])
def test_page_open_reads_answer_while_another_connection_holds_the_collab_database(seeded: Path, hold: str) -> None:
    client = TestClient(create_app(seeded))
    assert client.get("/change-items").status_code == 200  # 协作库这时才建出来
    holder = sqlite3.connect(seeded / "collab.sqlite3", isolation_level=None)
    try:
        if hold == "open_read":
            holder.execute("BEGIN")
            holder.execute("SELECT COUNT(*) FROM sqlite_master").fetchall()
        else:
            holder.execute("BEGIN IMMEDIATE")
        for path in PAGE_OPEN_READS:
            response = client.get(path)
            assert response.status_code == 200, (path, response.text)
    finally:
        holder.rollback()
        holder.close()
