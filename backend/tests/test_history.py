from __future__ import annotations

import importlib
import shutil
import sqlite3
from datetime import UTC, datetime, timedelta
from pathlib import Path
from typing import get_args, get_type_hints
from unittest.mock import patch

import pytest
from fastapi.testclient import TestClient
from pytest import mark

from backend import autosave
from backend.app import create_app
from backend.history import (
    AUTOMATIC_SOURCES,
    SOURCES,
    InvalidSnapshotError,
    before_apply,
    before_auto,
    before_delete_folder,
    before_import,
    before_restore,
    before_revert,
    create_version,
    ensure_session_snapshot,
    list_chapter_history,
    list_versions,
    restore_impact,
    restore_version,
)
from backend.routes.history import HistoryCreate, HistoryVersion
from backend.storage import closed_after, connect, create_package


def test_chapter_history_length_uses_javascript_whitespace(tmp_path: Path) -> None:
    path = package(tmp_path)
    with closed_after(connect(path)) as conn:
        conn.execute(
            "UPDATE chapter SET text = ? WHERE id = ?",
            ("甲\n\u3000乙\n", "c"),
        )
        conn.commit()
    version = create_version(path, label="含空白")
    row = next(
        item for item in list_chapter_history(path, "c")
        if item["versionId"] == version["id"]
    )
    assert row["length"] == 2


def test_uncovered_history_routes_round_trip(tmp_path: Path) -> None:
    path = package(tmp_path)
    client = TestClient(create_app(path))
    created = client.post("/history", json={"source": "manual", "label": "覆盖历史"})
    assert created.status_code == 200
    listed = client.get("/history")
    assert listed.status_code == 200
    version_id = next(item["id"] for item in listed.json() if item["label"] == "覆盖历史")
    restored = client.post(f"/history/{version_id}/restore")
    assert restored.status_code == 200
    assert restored.json()["beforeRestoreId"]
    assert restored.json()["packageTitle"] == "初稿"


def test_manual_history_survives_reopening_the_app(tmp_path: Path) -> None:
    path = package(tmp_path)
    first_client = TestClient(create_app(path))

    response = first_client.post("/history", json={"source": "manual", "label": "重开仍在"})

    assert response.status_code == 200
    reopened_client = TestClient(create_app(path))
    listed = reopened_client.get("/history")

    assert listed.status_code == 200
    assert any(row["label"] == "重开仍在" for row in listed.json())


# 只由后端某一条写入路自己打、`POST /history` 造不出来的那几种（标签里带着那一刻的事实，前端给不了）。
# 「每小时自动保存」（单 31 第一步 ④；~~「每小时自动存档」~~，文案单 B 段）也只由后台那一处打（`autosave`），`POST /history` 造不出来。
SERVER_ONLY_SOURCES = {"before-delete", "hourly"}


def test_history_source_models_share_one_runtime_type() -> None:
    create_source = get_type_hints(HistoryCreate)["source"]
    version_source = get_type_hints(HistoryVersion)["source"]
    # 请求能要的是全部减去只由后端打的那几种（2026-09-29 删文件夹之前那一份起）。
    assert frozenset(get_args(create_source)) == SOURCES - SERVER_ONLY_SOURCES
    # 读回来的是字符串（CONTROL 11-12 退回旧版本不坏：更新的版本写下的种类照样列出来，`test_history_downgrade`）；~~认全部 SOURCES 那几种~~。
    assert version_source is str
    assert SERVER_ONLY_SOURCES < SOURCES
    assert AUTOMATIC_SOURCES == SOURCES - {"manual"}


def test_history_source_check_is_derived_from_runtime_sources() -> None:
    history = importlib.import_module("backend.history")
    assert history.__file__ is not None
    source = Path(history.__file__).read_text(encoding="utf-8")
    assert "_source_check_sql" in source
    assert "_create_version_table" in source


def test_old_history_index_migrates_without_losing_real_rows(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    path = package(tmp_path)
    first = create_version(path, label="第一条")
    second = create_version(path, label="第二条", source="session")
    index = path / "history" / "index.sqlite3"
    history = importlib.import_module("backend.history")
    old_sources = set(history.SOURCES)
    with sqlite3.connect(index) as conn:
        conn.execute("ALTER TABLE version RENAME TO version_current")
        conn.execute("""CREATE TABLE version (
          id TEXT PRIMARY KEY, created_at TEXT NOT NULL, label TEXT NOT NULL,
          package_title TEXT NOT NULL DEFAULT '',
          source TEXT NOT NULL CHECK(source IN ('manual','before-apply',
            'before-import','before-restore','session'))
        )""")
        conn.execute("""INSERT INTO version(id, created_at, label, package_title, source)
          SELECT id, created_at, label, package_title, source FROM version_current""")
        conn.execute("DROP TABLE version_current")
        conn.commit()
    monkeypatch.setattr(history, "SOURCES", old_sources | {"before-merge"})
    rows = {row["id"]: row for row in list_versions(path)}
    assert rows[first["id"]] == first
    assert rows[second["id"]] == second
    with sqlite3.connect(index) as conn:
        sql = conn.execute(
            "SELECT sql FROM sqlite_master WHERE type='table' AND name='version'"
        ).fetchone()[0]
    assert "CHECK(source IN (" in sql
    assert set(get_args(history.HistorySource)) == old_sources
    assert "before-merge" in sql


def package(tmp_path: Path) -> Path:
    path = tmp_path / "history.navelstar"
    create_package(path, {"title": "初稿", "chapters": [{"id": "c", "position": 0, "title": "章", "text": ""}]})
    return path


def test_history_endpoint_accepts_every_runtime_source_without_5xx(tmp_path: Path) -> None:
    path = package(tmp_path)
    client = TestClient(create_app(path))
    for source in sorted(SOURCES):
        for with_label in (False, True):
            payload = {"source": source}
            if with_label:
                payload["label"] = f"{source} label"
            response = client.post("/history", json=payload)
            assert response.status_code < 500, (
                source, with_label, response.status_code, response.text
            )


def test_every_runtime_source_can_actually_create_a_version(tmp_path: Path) -> None:
    path = package(tmp_path)
    client = TestClient(create_app(path))
    for source in sorted(SOURCES):
        codes = {}
        for tag, body in (
            ("no-label", {"source": source}),
            ("with-label", {"source": source, "label": f"{source} label"}),
        ):
            codes[tag] = client.post("/history", json=body).status_code
        if source in SERVER_ONLY_SOURCES:
            # 造不出来，带不带名字都一样；它自己那条路另有测试（`before_delete_folder`，下面标签那一条也管它）。
            assert set(codes.values()) == {422}, (source, codes)
        else:
            assert any(200 <= code < 300 for code in codes.values()), (source, codes)


def test_history_endpoint_routes_before_apply_to_server_helper(tmp_path: Path) -> None:
    path = package(tmp_path)
    with patch("backend.routes.history.before_apply", return_value={  # POST /history 搬进了 routes/history.py（SPLITROUTES）
        "id": "before-apply-id", "createdAt": "now", "label": "应用变更前",
        "packageTitle": "初稿", "source": "before-apply",
    }) as before_apply:
        response = TestClient(create_app(path)).post(
            "/history", json={"source": "before-apply"}
        )
    assert response.status_code == 200
    # 没带 itemIds：名字那一截是空的，后端只写「应用变更前」（带了的那几条见 `test_history_labels.py`）。
    before_apply.assert_called_once_with(str(path), ())
    assert response.json()["source"] == "before-apply"


def test_session_history_requires_non_empty_label_and_returns_422(tmp_path: Path) -> None:
    path = package(tmp_path)
    client = TestClient(create_app(path))
    for body in ({"source": "session"}, {"source": "session", "label": ""}):
        response = client.post("/history", json=body)
        assert response.status_code == 422


def test_history_endpoint_before_apply_uses_single_server_label_source(tmp_path: Path) -> None:
    path = package(tmp_path)
    response = TestClient(create_app(path)).post(
        "/history", json={"source": "before-apply"}
    )
    assert response.status_code == 200
    assert response.json()["label"] == "应用变更前", "before-apply label must come from history.py"


def test_manual_history_requires_non_empty_label(tmp_path: Path) -> None:
    path = package(tmp_path)
    client = TestClient(create_app(path))
    for body in ({"source": "manual"}, {"source": "manual", "label": ""}):
        response = client.post("/history", json=body)
        assert response.status_code == 422


def test_automatic_history_sources_reject_client_labels(tmp_path: Path) -> None:
    path = package(tmp_path)
    client = TestClient(create_app(path))
    for source in ("before-apply", "before-import", "before-restore", "before-revert", "before-auto"):
        response = client.post("/history", json={"source": source, "label": "自编"})
        assert response.status_code == 422


def test_history_endpoint_routes_before_restore_to_server_label(tmp_path: Path) -> None:
    path = package(tmp_path)
    response = TestClient(create_app(path)).post(
        "/history", json={"source": "before-restore"}
    )
    assert response.status_code == 200
    assert response.json()["label"] == "还原前"
    assert response.json()["source"] == "before-restore"


def test_history_endpoint_routes_before_revert_to_server_label(tmp_path: Path) -> None:
    path = package(tmp_path)
    response = TestClient(create_app(path)).post(
        "/history", json={"source": "before-revert"}
    )
    assert response.status_code == 200
    assert response.json()["label"] == "撤回变更前"
    assert response.json()["source"] == "before-revert"


def test_vacuum_snapshot_includes_uncheckpointed_wal_and_restore(tmp_path: Path) -> None:
    path = package(tmp_path)
    with closed_after(connect(path)) as conn:
        conn.execute("UPDATE work SET title='WAL 内容' WHERE id=1")
        conn.commit()
    version = create_version(path, label="检查点")
    with closed_after(connect(path)) as conn:
        conn.execute("UPDATE work SET title='后来内容' WHERE id=1")
        conn.commit()
    restore_version(path, version["id"])
    with closed_after(connect(path)) as conn:
        assert conn.execute("SELECT title FROM work WHERE id=1").fetchone()[0] == "WAL 内容"


def _journal_mode_bytes(db: Path) -> tuple[int, int]:
    """SQLite 文件头第 18、19 字节：1 = 回滚日志，2 = WAL（不开连接读，开了就会被切）。"""
    header = db.read_bytes()[:20]
    return header[18], header[19]


def test_restore_swaps_in_a_database_already_in_wal_mode(tmp_path: Path) -> None:
    """满负载 e2e 偶发红（`restore-confirmed-state.spec:181`）：还原后紧跟着的 `GET /work` 500，`database is locked`。

    快照是 `VACUUM INTO` 出来的（回滚日志模式）。原样换上去，第一批同时到的请求各自在 `_open_connection` 里把它切成 WAL，
    切要排他锁，输的那个 SQLite 当场回锁住（避免死锁，不走忙等）。换上去之前就切好：还原一落定、谁都还没开它，文件头就是 WAL。
    变异：还原里不调 `make_wal` → 红在最后一句。
    """
    path = package(tmp_path)
    version = create_version(path, label="检查点")
    snapshot = path / "history" / f"{version['id']}.sqlite3"
    # 前提：快照本身是回滚日志模式——不是的话，换不换都是 WAL，这一条分不出修没修。
    assert _journal_mode_bytes(snapshot) == (1, 1)
    restore_version(path, version["id"])
    assert _journal_mode_bytes(path / "work.sqlite3") == (2, 2)
    # 内容照旧是快照那一份，临时文件和它的附属文件都没留下。
    with closed_after(connect(path)) as conn:
        assert conn.execute("SELECT title FROM work WHERE id=1").fetchone()[0] == "初稿"
    assert sorted(child.name for child in path.iterdir() if child.name.startswith(".work.sqlite3")) == []


def test_restore_returns_all_five_content_categories_to_snapshot(tmp_path: Path) -> None:
    path = tmp_path / "all-content.navelstar"
    create_package(
        path,
        {
            "title": "五类快照",
            "chapters": [{"id": "c1", "position": 0, "title": "章", "text": "正文 A"}],
            "timeNodes": [{"id": "t1", "position": 0, "kind": "point", "title": "时间 A"}],
            "lines": [{"id": "l1", "position": 0, "title": "线", "color": "#000000"}],
            "nodes": [{"id": "n1", "lineId": "l1", "position": 0, "title": "计划 A", "body": "计划正文 A"}],
            "concepts": [{"id": "k1", "title": "设定", "type": "人物", "description": "设定 A"}],
            "materials": [{"id": "m1", "position": 0, "title": "资料 A", "body": "资料正文 A"}],
        },
    )
    version = create_version(path, label="五类快照")
    with closed_after(connect(path)) as conn:
        conn.execute("UPDATE chapter SET text='正文 B' WHERE id='c1'")
        conn.execute("UPDATE plan_node SET title='计划 B' WHERE id='n1'")
        conn.execute("UPDATE time_node SET title='时间 B' WHERE id='t1'")
        conn.execute("UPDATE concept SET description='设定 B' WHERE id='k1'")
        conn.execute("UPDATE material SET title='资料 B' WHERE id='m1'")
        conn.commit()
    restore_version(path, version["id"])
    with closed_after(connect(path)) as conn:
        assert conn.execute("SELECT text FROM chapter WHERE id='c1'").fetchone()[0] == "正文 A"
        assert conn.execute("SELECT title FROM plan_node WHERE id='n1'").fetchone()[0] == "计划 A"
        assert conn.execute("SELECT title FROM time_node WHERE id='t1'").fetchone()[0] == "时间 A"
        assert conn.execute("SELECT description FROM concept WHERE id='k1'").fetchone()[0] == "设定 A"
        assert conn.execute("SELECT title FROM material WHERE id='m1'").fetchone()[0] == "资料 A"


def test_restore_can_be_undone_by_restoring_before_restore_version(tmp_path: Path) -> None:
    path = package(tmp_path)
    with closed_after(connect(path)) as conn:
        conn.execute("UPDATE chapter SET text='内容 A' WHERE id='c'")
        conn.commit()
    first = create_version(path, label="内容 A")
    with closed_after(connect(path)) as conn:
        conn.execute("UPDATE chapter SET text='内容 B' WHERE id='c'")
        conn.commit()
    restore_result = restore_version(path, first["id"])
    before_restore_id = restore_result["beforeRestoreId"]
    with closed_after(connect(path)) as conn:
        assert conn.execute("SELECT text FROM chapter WHERE id='c'").fetchone()[0] == "内容 A"
    versions_after_first_restore = list_versions(path)
    assert {row["id"] for row in versions_after_first_restore} == {first["id"], before_restore_id}
    restore_version(path, before_restore_id)
    with closed_after(connect(path)) as conn:
        assert conn.execute("SELECT text FROM chapter WHERE id='c'").fetchone()[0] == "内容 B"
    versions_after_second_restore = list_versions(path)
    assert len(versions_after_second_restore) == 3
    assert {row["id"] for row in versions_after_second_restore} >= {first["id"], before_restore_id}


def test_restore_preserves_collab_and_history_and_clears_derived(tmp_path: Path) -> None:
    path = package(tmp_path)
    collab = path / "collab.sqlite3"
    with sqlite3.connect(collab) as conn:
        conn.execute("CREATE TABLE events (id INTEGER)")
        conn.execute("INSERT INTO events VALUES (1)")
        conn.commit()
    (path / "derived" / "cache").write_text("x", encoding="utf-8")
    version = create_version(path, label="保留边界")
    restore_version(path, version["id"])
    with sqlite3.connect(collab) as conn:
        assert conn.execute("SELECT count(*) FROM events").fetchone()[0] == 1
    assert not (path / "derived" / "cache").exists()
    assert len(list_versions(path)) == 2


def test_history_survives_removing_derived_directory(tmp_path: Path) -> None:
    path = package(tmp_path)
    first = create_version(path, label="删除 derived 前")
    shutil.rmtree(path / "derived")

    assert first["id"] in {row["id"] for row in list_versions(path)}
    second = create_version(path, label="删除 derived 后")
    restore_version(path, second["id"])
    assert second["id"] in {row["id"] for row in list_versions(path)}


def test_unwritable_history_does_not_block_work_write(tmp_path: Path) -> None:
    path = package(tmp_path)
    history = path / "history"
    history.mkdir()
    history.chmod(0o500)
    try:
        response = TestClient(create_app(path)).patch("/work", json={"title": "已保存"})
    finally:
        history.chmod(0o700)
    assert response.status_code == 200
    with closed_after(connect(path)) as conn:
        assert conn.execute("SELECT title FROM work WHERE id=1").fetchone()[0] == "已保存"


def test_session_snapshot_is_once_per_day(tmp_path: Path) -> None:
    path = package(tmp_path)
    now = datetime(2026, 8, 25, 10, tzinfo=UTC)
    assert ensure_session_snapshot(path, now=now) is not None
    assert ensure_session_snapshot(path, now=now + timedelta(hours=2)) is None
    assert ensure_session_snapshot(path, now=now + timedelta(days=1)) is not None


def test_first_real_write_creates_the_session_fallback_snapshot(tmp_path: Path) -> None:
    path = package(tmp_path)
    client = TestClient(create_app(path))

    response = client.patch("/work", json={"title": "第一笔写入"})

    assert response.status_code == 200
    rows = list_versions(path)
    session_rows = [row for row in rows if row["source"] == "session"]
    assert len(session_rows) == 1
    assert session_rows[0]["label"] == "当天第一次改动前"


def test_automatic_snapshot_labels_match_their_sources(tmp_path: Path) -> None:
    path = package(tmp_path)
    expected = {
        "session": (lambda: ensure_session_snapshot(path, now=datetime(2026, 8, 25, 10, tzinfo=UTC)), "当天第一次改动前"),
        "before-apply": (lambda: before_apply(path), "应用变更前"),
        "before-import": (lambda: before_import(path), "导入前"),
        "before-restore": (lambda: before_restore(path), "还原前"),
        "before-revert": (lambda: before_revert(path), "撤回变更前"),
        "before-delete": (lambda: before_delete_folder(path, "人物"), "删除文件夹「人物」前"),
        # 自动模式开跑之前那一份（作者 10-21）。
        "before-auto": (lambda: before_auto(path), "全自动模式开始前"),
        # 每小时自动保存（单 31 第一步 ④，`autosave._save` 打的就是这一句，文案单 B 段改名）。
        "hourly": (lambda: create_version(path, source="hourly", label=autosave.LABEL), "每小时自动保存"),
    }
    assert set(expected) == set(AUTOMATIC_SOURCES)
    for source, (create, label) in expected.items():
        row = create()
        assert row is not None
        stored = next(item for item in list_versions(path) if item["id"] == row["id"])
        assert (stored["source"], stored["label"]) == (source, label)


def test_manual_never_cleaned_and_automatic_retention(tmp_path: Path) -> None:
    path = package(tmp_path)
    now = datetime(2026, 8, 25, 12, tzinfo=UTC)
    create_version(path, label="手动保留", created_at=now - timedelta(days=100))
    for days in range(40):
        create_version(path, source="session", label="自动", created_at=now - timedelta(days=days))
    rows = list_versions(path)
    assert any(row["label"] == "手动保留" for row in rows)
    automatic = [row for row in rows if row["source"] != "manual"]
    # The seven-day window is inclusive, so days 0..7 are retained.
    assert len(automatic) == 8 + 23 + 2
    # Two rows on day 8 distinguish the latest daily sentinel from the first.
    # Use a fresh package because each save prunes immediately.
    path = package(tmp_path / "daily")
    create_version(path, source="session", label="现在", created_at=now)
    day8 = now - timedelta(days=8)
    old = create_version(path, source="session", label="旧", created_at=day8 - timedelta(minutes=1))
    new = create_version(path, source="session", label="新", created_at=day8)
    rows = list_versions(path)
    assert old["id"] not in {row["id"] for row in rows}
    assert new["id"] in {row["id"] for row in rows}
    # Two automatic rows inside the recent window must both survive; this
    # catches a retention window that is accidentally tightened.
    recent_a = create_version(path, source="session", label="近期较早", created_at=now - timedelta(days=6))
    recent_b = create_version(path, source="session", label="近期较晚", created_at=now - timedelta(days=6) + timedelta(minutes=1))
    # Day 7 is recent while day 8 is in the daily bucket.
    day7 = create_version(path, source="session", label="第7天", created_at=now - timedelta(days=7))
    day8b = create_version(path, source="session", label="第8天", created_at=now - timedelta(days=8) + timedelta(minutes=1))
    rows = list_versions(path)
    assert day7["id"] in {row["id"] for row in rows}
    assert day8b["id"] in {row["id"] for row in rows}
    assert recent_a["id"] in {row["id"] for row in rows}
    assert recent_b["id"] in {row["id"] for row in rows}


def test_before_delete_point_is_kept_thirty_days_then_follows_the_usual_rule(tmp_path: Path) -> None:
    """删文件夹之前那一份 30 天之内一份都不清（CONTROL 09-30，照 Apple Notes「最近删除」），别的自动存档照旧。

    同一天里各跟一份更晚的「当天第一次改动前」：按原规则第 8 天起那一天只留最晚那一份，所以第 29 天还在的只能是这道新规矩留的——
    同样处境的「应用变更前」第 29 天就没了，说明放宽的只有 `before-delete` 这一种。第 31 天那一周最晚的是别的存档，它按原规则清掉。
    """
    path = package(tmp_path)
    start = datetime(2026, 9, 1, 10, tzinfo=UTC)
    deleted = create_version(path, source="before-delete", label="删除文件夹「人物」前", created_at=start)
    applied = create_version(path, source="before-apply", label="应用变更前", created_at=start + timedelta(minutes=5))
    create_version(path, source="session", label="当天第一次改动前", created_at=start + timedelta(hours=1))

    def kept() -> set[str]:
        return {row["id"] for row in list_versions(path)}

    # 下一份自动存档的时刻就是清理按的「现在」（`create_version` 里 `cleanup_at` 取最新那一份）。
    create_version(path, source="session", label="当天第一次改动前", created_at=start + timedelta(days=29))
    assert deleted["id"] in kept()
    assert (path / "history" / f"{deleted['id']}.sqlite3").is_file()
    assert applied["id"] not in kept()

    create_version(path, source="session", label="当天第一次改动前", created_at=start + timedelta(days=31))
    assert deleted["id"] not in kept()
    assert not (path / "history" / f"{deleted['id']}.sqlite3").exists()


def test_chapter_history_lists_indexed_versions_and_reads_presence_and_text(tmp_path: Path) -> None:
    path = package(tmp_path)
    with closed_after(connect(path)) as conn:
        conn.execute("UPDATE chapter SET title='第一章', text='正文 A' WHERE id='c'")
        conn.commit()
    present = create_version(path, label="有正文")
    with closed_after(connect(path)) as conn:
        conn.execute("UPDATE chapter SET text='' WHERE id='c'")
        conn.commit()
    empty = create_version(path, label="空正文")
    with closed_after(connect(path)) as conn:
        conn.execute("DELETE FROM chapter WHERE id='c'")
        conn.commit()
    absent = create_version(path, label="未建此章")

    client = TestClient(create_app(path))
    response = client.get("/chapters/c/history")
    assert response.status_code == 200
    rows = {row["versionId"]: row for row in response.json()}
    assert rows[present["id"]] == {
        "versionId": present["id"], "createdAt": present["createdAt"],
        "label": "有正文", "source": "manual", "presence": "present",
        "title": "第一章", "length": 3, "readable": True,
    }
    assert rows[empty["id"]]["presence"] == "present"
    assert rows[empty["id"]]["title"] == "第一章"
    assert rows[empty["id"]]["length"] == 0
    assert rows[absent["id"]]["presence"] == "absent"
    assert rows[absent["id"]]["title"] is None
    assert rows[absent["id"]]["length"] is None
    assert rows[absent["id"]]["readable"] is True

    detail = client.get(f"/chapters/c/history/{present['id']}")
    assert detail.status_code == 200
    assert detail.json()["text"] == "正文 A"
    assert detail.json()["presence"] == "present"
    empty_detail = client.get(f"/chapters/c/history/{empty['id']}").json()
    assert empty_detail["presence"] == "present"
    assert empty_detail["text"] == ""
    assert client.get(f"/chapters/c/history/{absent['id']}").json()["text"] is None


def test_chapter_history_uses_index_not_orphan_snapshot_files(tmp_path: Path) -> None:
    path = package(tmp_path)
    version = create_version(path, label="索引版本")
    orphan = path / "history" / "orphan.sqlite3"
    orphan.write_bytes((path / "history" / f"{version['id']}.sqlite3").read_bytes())
    rows = list_chapter_history(path, "c")
    assert [row["versionId"] for row in rows] == [version["id"]]


def test_chapter_history_missing_snapshot_never_recreates_file(tmp_path: Path) -> None:
    path = package(tmp_path)
    with closed_after(connect(path)) as conn:
        conn.execute("DELETE FROM chapter WHERE id='c'")
        conn.commit()
    absent = create_version(path, label="章不在")
    missing = create_version(path, label="快照丢失")
    snapshot = path / "history" / f"{missing['id']}.sqlite3"
    snapshot.unlink()
    client = TestClient(create_app(path))

    listed = client.get("/chapters/c/history")
    assert listed.status_code == 200
    rows = {row["versionId"]: row for row in listed.json()}
    assert rows[absent["id"]]["presence"] == "absent"
    assert rows[absent["id"]]["readable"] is True
    assert rows[missing["id"]]["presence"] == "absent"
    assert rows[missing["id"]]["readable"] is False
    assert not snapshot.exists()

    detail = client.get(f"/chapters/c/history/{missing['id']}")
    assert detail.status_code == 404
    assert detail.json()["error"] == "not_found"
    assert not snapshot.exists()


def test_chapter_history_damaged_snapshot_is_unreadable_and_detail_404(
    tmp_path: Path,
) -> None:
    path = package(tmp_path)
    version = create_version(path, label="损坏")
    snapshot = path / "history" / f"{version['id']}.sqlite3"
    snapshot.write_bytes(b"not sqlite")
    client = TestClient(create_app(path))

    listed = client.get("/chapters/c/history")
    assert listed.status_code == 200
    assert listed.json()[0]["readable"] is False
    detail = client.get(f"/chapters/c/history/{version['id']}")
    assert detail.status_code == 404
    assert detail.json()["error"] == "not_found"


def test_chapter_history_snapshot_closes_connection(tmp_path: Path) -> None:
    path = package(tmp_path)
    version = create_version(path, label="关闭连接")
    snapshot = path / "history" / f"{version['id']}.sqlite3"
    history_module = importlib.import_module("backend.history")

    class FakeConnection:
        closed = False

        def execute(self, _: str, __: tuple[str]) -> object:
            class Result:
                @staticmethod
                def fetchone() -> tuple[str, str]:
                    return ("章", "正文")

            return Result()

        def close(self) -> None:
            self.closed = True

    fake = FakeConnection()
    with patch.object(history_module.sqlite3, "connect", return_value=fake):
        result = history_module._chapter_history_snapshot(
            snapshot, "c", include_text=True
        )
    assert result["text"] == "正文"
    assert fake.closed is True


def test_chapter_history_detail_rejects_unknown_version(tmp_path: Path) -> None:
    path = package(tmp_path)
    response = TestClient(create_app(path)).get("/chapters/c/history/missing")
    assert response.status_code == 404
    assert response.json()["error"] == "not_found"


def test_history_restore_impact_reads_snapshot_identity(tmp_path: Path) -> None:
    path = package(tmp_path)
    version = create_version(path, label="查看")
    client = TestClient(create_app(path))
    response = client.get(f"/history/{version['id']}/restore-impact")
    assert response.status_code == 200
    impact = response.json()
    assert impact == {
        "packageTitle": "初稿",
        "createdAt": version["createdAt"],
        "integrityOk": True,
    }


@mark.parametrize("kind", ["garbage", "empty", "unreadable", "permission"])
def test_restore_impact_reports_read_failures_without_raising(
    tmp_path: Path, kind: str
) -> None:
    path = package(tmp_path)
    version = create_version(path, label=kind)
    snapshot = path / "history" / f"{version['id']}.sqlite3"
    if kind == "garbage":
        snapshot.write_bytes(b"not sqlite")
    elif kind == "empty":
        snapshot.write_bytes(b"")
    else:
        # Inject the snapshot-open failure directly; this is portable when the
        # suite runs as root, where chmod(000) may still be readable.
        real_connect = sqlite3.connect
        with patch(
            "backend.history.sqlite3.connect",
            side_effect=[
                real_connect(path / "history" / "index.sqlite3"),
                OSError(kind),
            ],
        ):
            impact = restore_impact(path, version["id"])
        assert impact["integrityOk"] is False
        return
    impact = restore_impact(path, version["id"])
    assert impact == {
        "packageTitle": "",
        "createdAt": version["createdAt"],
        "integrityOk": False,
    }


def test_restore_impact_reports_directory_as_missing(tmp_path: Path) -> None:
    path = package(tmp_path)
    version = create_version(path, label="目录")
    snapshot = path / "history" / f"{version['id']}.sqlite3"
    snapshot.unlink()
    snapshot.mkdir()
    response = TestClient(create_app(path)).get(f"/history/{version['id']}/restore-impact")
    assert response.status_code == 404
    assert response.json()["error"] == "not_found"


def test_restore_impact_reports_missing_snapshot_as_not_found(tmp_path: Path) -> None:
    path = package(tmp_path)
    version = create_version(path, label="缺失")
    (path / "history" / f"{version['id']}.sqlite3").unlink()
    response = TestClient(create_app(path)).get(f"/history/{version['id']}/restore-impact")
    assert response.status_code == 404
    assert response.json()["error"] == "not_found"


def test_restore_snapshot_validation_happens_before_replacement(tmp_path: Path) -> None:
    path = package(tmp_path)
    version = create_version(path, label="有效")
    snapshot = path / "history" / f"{version['id']}.sqlite3"
    snapshot.write_bytes(b"not sqlite")
    before = (path / "work.sqlite3").read_bytes()
    try:
        restore_version(path, version["id"])
    except InvalidSnapshotError:
        pass
    else:
        raise AssertionError("damaged snapshot unexpectedly restored")
    assert (path / "work.sqlite3").read_bytes() == before
    assert len(list_versions(path)) == 1
    assert list_versions(path)[0]["packageTitle"] == "初稿"


def test_bad_history_timestamp_does_not_block_work_write(tmp_path: Path) -> None:
    path = package(tmp_path)
    create_version(path, source="session", label="基准")
    index = path / "history" / "index.sqlite3"
    with sqlite3.connect(index) as conn:
        conn.execute("UPDATE version SET created_at='not-a-date'")
        conn.commit()
    response = TestClient(create_app(path)).patch("/work", json={"title": "时间损坏仍保存"})
    assert response.status_code == 200
    with closed_after(connect(path)) as conn:
        assert conn.execute("SELECT title FROM work WHERE id=1").fetchone()[0] == "时间损坏仍保存"


def test_snapshot_integrity_failure_is_rejected(tmp_path: Path) -> None:
    path = package(tmp_path)
    version = create_version(path, label="完整性")
    snapshot = path / "history" / f"{version['id']}.sqlite3"
    with sqlite3.connect(snapshot) as conn:
        conn.execute("CREATE TABLE broken (value INTEGER CHECK(value > 0))")
        conn.execute("PRAGMA ignore_check_constraints=ON")
        conn.execute("INSERT INTO broken VALUES (-1)")
        conn.commit()
    try:
        restore_version(path, version["id"])
    except InvalidSnapshotError as exc:
        assert "integrity" in str(exc)
    else:
        raise AssertionError("integrity failure unexpectedly restored")


def test_snapshot_without_work_table_is_rejected(tmp_path: Path) -> None:
    path = package(tmp_path)
    version = create_version(path, label="空结构")
    snapshot = path / "history" / f"{version['id']}.sqlite3"
    snapshot.unlink()
    with sqlite3.connect(snapshot) as conn:
        conn.execute("CREATE TABLE other (id INTEGER)")
        conn.commit()
    try:
        restore_version(path, version["id"])
    except InvalidSnapshotError as exc:
        assert "work table" in str(exc)
    else:
        raise AssertionError("snapshot without work table unexpectedly restored")


def test_snapshot_without_work_row_is_rejected(tmp_path: Path) -> None:
    path = package(tmp_path)
    version = create_version(path, label="空行")
    snapshot = path / "history" / f"{version['id']}.sqlite3"
    with sqlite3.connect(snapshot) as conn:
        conn.execute("DELETE FROM work WHERE id=1")
        conn.commit()
    try:
        restore_version(path, version["id"])
    except InvalidSnapshotError as exc:
        assert "work row" in str(exc)
    else:
        raise AssertionError("snapshot without work row unexpectedly restored")


def test_cleanup_unlink_failure_keeps_new_index_and_file(tmp_path: Path) -> None:
    path = package(tmp_path)
    now = datetime(2026, 8, 25, 12, tzinfo=UTC)
    old = create_version(path, source="session", label="旧", created_at=now - timedelta(days=8))
    create_version(path, source="session", label="同日新", created_at=now - timedelta(days=8) + timedelta(minutes=1))
    old_path = path / "history" / f"{old['id']}.sqlite3"
    old_path.unlink()
    old_path.mkdir()
    new = create_version(path, source="session", label="新", created_at=now)
    assert new["id"] in {row["id"] for row in list_versions(path)}
    assert (path / "history" / f"{new['id']}.sqlite3").is_file()


def test_restore_stops_when_before_snapshot_fails(tmp_path: Path) -> None:
    path = package(tmp_path)
    version = create_version(path, label="目标")
    before = (path / "work.sqlite3").read_bytes()
    with patch("backend.history.before_restore", side_effect=OSError("disk full")):
        try:
            restore_version(path, version["id"])
        except OSError:
            pass
        else:
            raise AssertionError("failed before snapshot unexpectedly continued")
    assert (path / "work.sqlite3").read_bytes() == before
    assert len(list_versions(path)) == 1
