"""只读：每本书里每个 .sqlite3 跑 PRAGMA quick_check（immutable=1，不写、不打印书的内容和书名）。"""
import glob
import os
import pathlib
import sqlite3
import sys

root = sys.argv[1]
bad = 0
for i, book in enumerate(sorted(glob.glob(os.path.join(root, "data", "*.navelstar"))), 1):
    parts = []
    for db in sorted(pathlib.Path(book).rglob("*.sqlite3")):
        conn = sqlite3.connect(f"file:{db.resolve()}?immutable=1", uri=True)
        try:
            r = conn.execute("PRAGMA quick_check").fetchone()[0]
        finally:
            conn.close()
        rel = db.relative_to(book)
        parts.append(f"{rel}={r}")
        if r != "ok":
            bad += 1
    print(f"book{i}: " + "  ".join(parts))
print("ALL_OK" if bad == 0 else f"BAD={bad}")
