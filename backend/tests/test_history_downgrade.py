"""历史索引换种类时退回旧版本不坏（CONTROL 11-12，local-40 发包前实测：orders/order-be-history-downgrade-safe.md）。

local-40 的 `version` 表 CHECK 多了 `hourly`。退回 local-39（86730bb）时它的 `_migrate_source_check` 见 CHECK 不一样就
RENAME → 建旧表 → 搬行，搬到 hourly 那几行撞 CHECK；RENAME / CREATE 已经各自提交（Python sqlite3 不给 DDL 开事务），
结果 `version` 是空的、行全在 `version_before_source_migration`。再升回来 RENAME 撞「已有同名表」，历史面板打不开。

判据：① 照这个现场造（空 version + 9 行在中转表）→ 打开后 9 行都回来、中转表没了；② 迁移中途出错 → 原表原样；
③ CHECK 多一种（更新的版本建的表）→ 不迁移、照常读写。另两条是这一回自己加的：重建时不认识的种类一行不丢；清理不删不认识的种类。
"""
from __future__ import annotations

import sqlite3
from collections.abc import Callable
from contextlib import closing
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend import autosave, history
from backend.app import create_app
from backend.history import SOURCES, create_version, list_versions
from backend.storage import create_package

LEFTOVER = "version_before_source_migration"
# local-39 认的种类：local-40 加的 hourly 它不认识（单 31 第一步 ④）。
LOCAL_39_SOURCES = SOURCES - {"hourly"}
# 更新的版本写下的、这一版不认识的一种。
NEWER_KIND = "from-a-newer-version"
CORE = "id, created_at, label, package_title, source"


def _check(sources: set[str]) -> str:
    return "CHECK(source IN (" + ",".join(f"'{source}'" for source in sorted(sources)) + "))"


def _table(name: str, sources: set[str], *, summary: bool = True) -> str:
    extra = ", summary_json TEXT, summary_base_id TEXT" if summary else ""
    return f"""CREATE TABLE IF NOT EXISTS {name} (
          id TEXT PRIMARY KEY, created_at TEXT NOT NULL, label TEXT NOT NULL,
          package_title TEXT NOT NULL DEFAULT '',
          source TEXT NOT NULL {_check(sources)}{extra}
        )"""


def _check_values(sql: str) -> set[str]:
    fragment = sql.split("CHECK(source IN (", 1)[1].split(")", 1)[0]
    return {value.strip().strip("'") for value in fragment.split(",")}


def _local_39_opens(index: Path) -> None:
    """照 local-39（86730bb）的 `history._index` 一步步走，用的也是 Python sqlite3 的缺省事务（DDL 当场提交，INSERT 才开事务）。"""
    conn = sqlite3.connect(index)
    try:
        conn.execute(_table("version", LOCAL_39_SOURCES, summary=False))
        sql = conn.execute("SELECT sql FROM sqlite_master WHERE type='table' AND name='version'").fetchone()[0]
        if _check_values(sql) != LOCAL_39_SOURCES:
            conn.execute(f"ALTER TABLE version RENAME TO {LEFTOVER}")
            conn.execute(_table("version", LOCAL_39_SOURCES, summary=False))
            conn.execute(f"INSERT INTO version({CORE}) SELECT {CORE} FROM {LEFTOVER}")
            conn.execute(f"DROP TABLE {LEFTOVER}")
        columns = {row[1] for row in conn.execute("PRAGMA table_info(version)")}
        for column in ("summary_json", "summary_base_id"):
            if column not in columns:
                conn.execute(f"ALTER TABLE version ADD COLUMN {column} TEXT")
        conn.commit()
    finally:
        conn.close()


def _package(tmp_path: Path) -> Path:
    path = tmp_path / "history.navelstar"
    create_package(path, {"title": "初稿", "chapters": [{"id": "c", "position": 0, "title": "章", "text": "第一句。"}]})
    return path


def _index_path(path: Path) -> Path:
    return path / "history" / "index.sqlite3"


def _tables(index: Path) -> dict[str, str]:
    with closing(sqlite3.connect(index)) as conn:
        return {str(name): str(sql) for name, sql in conn.execute("SELECT name, sql FROM sqlite_master WHERE type='table'")}


def _rows(index: Path, table: str = "version") -> list[tuple[str, ...]]:
    with closing(sqlite3.connect(index)) as conn:
        return [tuple(row) for row in conn.execute(f"SELECT {CORE} FROM {table} ORDER BY id")]


def _nine_versions(path: Path) -> list[dict[str, str]]:
    """local-40 那样的一本书：九份存档，其中三份每小时自动保存（local-39 的 CHECK 搬不进的那几行）。"""
    start = datetime.now(UTC) - timedelta(days=2)
    kinds = [("manual", "第一稿"), ("session", "当天第一次改动前"), (history.HOURLY_SOURCE, autosave.LABEL),
             ("before-apply", ""), (history.HOURLY_SOURCE, autosave.LABEL), ("manual", "第二稿"),
             ("session", "当天第一次改动前"), (history.HOURLY_SOURCE, autosave.LABEL), ("manual", "第三稿")]
    return [create_version(path, source=source, label=label, created_at=start + timedelta(hours=step))
            for step, (source, label) in enumerate(kinds)]


def _half_done_by_local_39(path: Path) -> list[dict[str, str]]:
    """造 CONTROL 实测的现场：local-40 存下九份 → 退回 local-39 打开（搬行撞 CHECK）→ local-39 再打开一次（照常加摘要两格）。"""
    versions = _nine_versions(path)
    index = _index_path(path)
    with pytest.raises(sqlite3.IntegrityError, match="CHECK"):
        _local_39_opens(index)
    _local_39_opens(index)
    assert _rows(index) == []
    assert len(_rows(index, LEFTOVER)) == 9
    return versions


def test_rows_left_in_the_table_of_a_half_done_older_migration_all_come_back(tmp_path: Path) -> None:
    """判据 ①：空 version + 9 行在中转表 → 打开后 9 行都回来（一格不差）、中转表没了；存档文件本来就没动，九份都还原得了。"""
    path = _package(tmp_path)
    versions = _half_done_by_local_39(path)

    listed = list_versions(path)

    assert sorted(listed, key=lambda row: row["id"]) == sorted(versions, key=lambda row: row["id"])
    tables = _tables(_index_path(path))
    assert LEFTOVER not in tables
    assert SOURCES <= _check_values(tables["version"])
    client = TestClient(create_app(path))
    response = client.get("/history")
    assert response.status_code == 200
    assert {row["id"] for row in response.json()} == {version["id"] for version in versions}
    assert {row["summary"]["status"] for row in response.json()} == {"ok", "first"}


def test_rows_written_after_the_half_done_migration_are_kept_and_an_id_in_both_is_taken_once(tmp_path: Path) -> None:
    """坏了之后 local-39 照常又存了一份（进的是空的 version）：并回来的时候两边都留；同一个 id 两边都有只留一行（version 那一行）。"""
    path = _package(tmp_path)
    versions = _half_done_by_local_39(path)
    index = _index_path(path)
    twin = versions[0]
    with closing(sqlite3.connect(index)) as conn, conn:
        conn.execute(
            f"INSERT INTO version({CORE}) VALUES ('29991231000000aaaa', '2099-12-31T00:00:00Z', '退回之后存的', '初稿', 'manual')"
        )
        conn.execute(f"INSERT INTO version({CORE}) VALUES (?, ?, '两边都有', '初稿', 'manual')", (twin["id"], twin["createdAt"]))

    listed = {row["id"]: row for row in list_versions(path)}

    assert set(listed) == {version["id"] for version in versions} | {"29991231000000aaaa"}
    assert listed[twin["id"]]["label"] == "两边都有"
    assert LEFTOVER not in _tables(index)


def test_a_leftover_table_is_merged_even_when_the_check_already_has_every_kind(tmp_path: Path) -> None:
    """中转表还在，而 `version` 的 CHECK 已经认全（单看 CHECK 不用迁移）：照样把行并回来、删掉中转表——认的是中转表在不在，不是 CHECK。"""
    path = _package(tmp_path)
    versions = _half_done_by_local_39(path)
    index = _index_path(path)
    with closing(sqlite3.connect(index)) as conn, conn:
        conn.execute("DROP TABLE version")
        conn.execute(_table("version", set(SOURCES)))

    listed = list_versions(path)

    assert {row["id"] for row in listed} == {version["id"] for version in versions}
    assert LEFTOVER not in _tables(index)


def _old_check_index(path: Path) -> None:
    """上一版程序建的索引：CHECK 里没有 hourly、before-delete（得重建）。"""
    index = _index_path(path)
    index.parent.mkdir(exist_ok=True)
    with closing(sqlite3.connect(index)) as conn, conn:
        conn.execute(_table("version", SOURCES - {"hourly", "before-delete"}))
        conn.executemany(
            f"INSERT INTO version({CORE}) VALUES (?, ?, ?, '初稿', ?)",
            [("20261101000000aaaa", "2026-11-01T00:00:00Z", "旧的一份", "manual"),
             ("20261102000000bbbb", "2026-11-02T00:00:00Z", "当天第一次改动前", "session")],
        )


SCENES: dict[str, Callable[[Path], object]] = {"old-check": _old_check_index, "left-half-done": _half_done_by_local_39}


@pytest.mark.parametrize("scene", sorted(SCENES))
def test_a_migration_that_fails_midway_leaves_the_index_exactly_as_it_was(
    tmp_path: Path, scene: str, monkeypatch: pytest.MonkeyPatch
) -> None:
    """判据 ②：整段一个事务——中途出错，每张表（连建表语句）和每一行都和出错之前一样，不多出半张表；下回打开照常迁完、一行不少。"""
    path = _package(tmp_path)
    SCENES[scene](path)
    index = _index_path(path)
    tables_before = _tables(index)
    rows_before = {name: _rows(index, name) for name in tables_before}
    original = history._move_rows

    def move_then_fail(conn: sqlite3.Connection, table: str) -> None:
        original(conn, table)
        raise sqlite3.OperationalError("disk I/O error")

    # 搬完第一张表、删掉它之后出错（盘满、被杀都在这一类）。
    monkeypatch.setattr(history, "_move_rows", move_then_fail)
    with pytest.raises(sqlite3.OperationalError, match="disk I/O error"):
        list_versions(path)

    assert _tables(index) == tables_before
    assert {name: _rows(index, name) for name in tables_before} == rows_before
    monkeypatch.setattr(history, "_move_rows", original)
    listed = list_versions(path)
    assert sorted((row["id"], row["source"]) for row in listed) == sorted(
        {(row[0], row[4]) for rows in rows_before.values() for row in rows}
    )
    assert set(_tables(index)) == {"version"}


def _newer_index(path: Path, sources: set[str], rows: list[tuple[str, str, str, str]]) -> str:
    """更新的版本建的索引：CHECK 是 `sources`，里面有一份这一版不认识的种类。回建表语句。"""
    index = _index_path(path)
    index.parent.mkdir(exist_ok=True)
    for version_id, _, _, _ in rows:
        made = create_version(path, label="占个文件")  # 存档文件要真有，摘要、一章的历史才读得到
        (index.parent / f"{made['id']}.sqlite3").rename(index.parent / f"{version_id}.sqlite3")
    with closing(sqlite3.connect(index)) as conn, conn:
        conn.execute("DROP TABLE version")
        conn.execute(_table("version", sources))
        conn.executemany(f"INSERT INTO version({CORE}) VALUES (?, ?, ?, '初稿', ?)", rows)
    return _tables(index)["version"]


def test_an_index_built_by_a_newer_version_is_used_as_it_is(tmp_path: Path) -> None:
    """判据 ③：CHECK 多一种（更新的版本建的）→ 不迁移（建表语句一字不变），不认识的那一份照样列出来（列表 / 时间线 / 一章的历史 /
    一样东西的历史），照常存新的、改名、删。"""
    path = _package(tmp_path)
    now = datetime.now(UTC)
    stamp = (now - timedelta(hours=1)).isoformat().replace("+00:00", "Z")
    sql = _newer_index(path, SOURCES | {NEWER_KIND}, [("20261111000000cccc", stamp, "更新的版本存的", NEWER_KIND)])
    client = TestClient(create_app(path))

    listed = client.get("/history")
    created = client.post("/history", json={"source": "manual", "label": "退回之后存的"})
    hourly = create_version(path, source=history.HOURLY_SOURCE, label=autosave.LABEL)

    assert listed.status_code == 200
    assert [(row["id"], row["source"]) for row in listed.json()] == [("20261111000000cccc", NEWER_KIND)]
    assert created.status_code == 200
    assert _tables(_index_path(path))["version"] == sql
    timeline = client.get("/history/timeline")
    assert timeline.status_code == 200
    assert NEWER_KIND in {entry["version"]["source"] for entry in timeline.json()["entries"] if entry["type"] == "snapshot"}
    chapter = client.get("/chapters/c/history")
    assert chapter.status_code == 200
    assert NEWER_KIND in {row["source"] for row in chapter.json()}
    item = client.get("/history/item", params={"kind": "chapter", "id": "c"})
    assert item.status_code == 200
    assert NEWER_KIND in {row["source"] for row in item.json()["versions"]}
    renamed = client.patch(f"/history/{created.json()['id']}", json={"label": "改个名"})
    assert renamed.status_code == 200
    assert client.delete(f"/history/{created.json()['id']}").status_code == 200
    assert {row["id"] for row in list_versions(path)} == {"20261111000000cccc", hourly["id"]}
    assert _tables(_index_path(path))["version"] == sql


def test_rebuilding_never_drops_a_row_of_a_kind_this_version_does_not_know(tmp_path: Path) -> None:
    """CHECK 缺这一版的一种、又有一种这一版不认识（更新的版本去掉了一种、加了一种）：得重建，新 CHECK 把那一种也认下，那一行照样在。"""
    path = _package(tmp_path)
    stamp = datetime.now(UTC).isoformat().replace("+00:00", "Z")
    _newer_index(path, (SOURCES - {"hourly"}) | {NEWER_KIND}, [("20261111000000dddd", stamp, "更新的版本存的", NEWER_KIND)])

    listed = list_versions(path)

    assert [(row["id"], row["source"]) for row in listed] == [("20261111000000dddd", NEWER_KIND)]
    assert SOURCES | {NEWER_KIND} <= _check_values(_tables(_index_path(path))["version"])
    create_version(path, source=history.HOURLY_SOURCE, label=autosave.LABEL)


def test_cleanup_leaves_a_kind_it_does_not_know_alone(tmp_path: Path) -> None:
    """清理只管这一版认识的自动存档：同一周两份认识的，旧的那份照规矩清掉；不认识的那份（更新的版本写的）多老都不删，文件也在。"""
    path = _package(tmp_path)
    # UTC 正午起的三分钟：本地时区怎么钉都落在同一天、同一周（每周留一份按本地日历切）。
    old = datetime.now(UTC).replace(hour=12, minute=0, second=0, microsecond=0) - timedelta(days=60)
    stamps = [(old + timedelta(minutes=step)).isoformat().replace("+00:00", "Z") for step in range(3)]
    _newer_index(path, SOURCES | {NEWER_KIND}, [
        ("20260901000000eeee", stamps[0], "更新的版本存的", NEWER_KIND),
        ("20260901000001ffff", stamps[1], "当天第一次改动前", "session"),
        ("20260901000002aaaa", stamps[2], "当天第一次改动前", "session"),
    ])

    # 清理按「库里最新的那份自动存档」和现在取早的那个当现在：存一份现在的自动存档，60 天前那几份才算老。
    create_version(path, source=history.HOURLY_SOURCE, label=autosave.LABEL)

    kept = {row["id"] for row in list_versions(path)}
    assert "20260901000000eeee" in kept
    assert (path / "history" / "20260901000000eeee.sqlite3").is_file()
    assert "20260901000002aaaa" in kept
    assert "20260901000001ffff" not in kept
