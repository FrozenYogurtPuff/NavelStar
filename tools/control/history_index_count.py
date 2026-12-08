"""只读数每本书历史索引里有几份、version 表的 CHECK 里有没有 hourly（immutable=1，不写、不打印书的内容）。参数是仓库根（脚本自己拼 data/）。"""
import glob
import os
import sqlite3
import sys

root = sys.argv[1]
for i, book in enumerate(sorted(glob.glob(os.path.join(root, "data", "*.navelstar"))), 1):
    path = os.path.join(book, "history", "index.sqlite3")
    if not os.path.exists(path):
        print(f"book{i}: no index")
        continue
    conn = sqlite3.connect(f"file:{os.path.abspath(path)}?immutable=1", uri=True)
    count = conn.execute("SELECT COUNT(*) FROM version").fetchone()[0]
    sql = conn.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='version'").fetchone()[0]
    leftover = conn.execute(
        "SELECT COUNT(*) FROM sqlite_master WHERE name='version_before_source_migration'"
    ).fetchone()[0]
    check = conn.execute("PRAGMA quick_check").fetchone()[0]
    conn.close()
    print(f"book{i}: versions={count} hourly_in_check={'hourly' in sql} leftover_tmp={leftover} quick_check={check}")
