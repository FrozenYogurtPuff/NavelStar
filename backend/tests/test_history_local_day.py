"""「当天第一次改动前」和清理规则的每天 / 每周一份按**本地日历**切（CONTROL 09-30；~~按 UTC 日子~~）。

作者在东八区：早上 8 点前后各写一笔，按 UTC 日子就打出两份「当天第一次改动前」，面板「今天」那一段里两份。这里的时刻都写成
东八区的墙上时间（`east8`），本地时区钉成 UTC+8（`history.LOCAL_ZONE`），不跟着跑测试那台机器走；最后一条不钉，改设进程的
`TZ`，证明默认（`None`）跟的是这台机器的时区。

每一条都挑「UTC 和本地切法答案不一样」的时刻：变异「照旧按 UTC 日子」（`ensure_session_snapshot` 比 `createdAt[:10]`、
`_cleanup` 拿 UTC 日期当键）至少红一条。
"""
from __future__ import annotations

import os
import sqlite3
import time
from collections.abc import Generator
from datetime import UTC, datetime, timedelta, timezone
from pathlib import Path

import pytest

from backend import history
from backend.history import create_version, ensure_session_snapshot, list_versions
from backend.storage import closed_after, create_package

EAST8 = timezone(timedelta(hours=8))


@pytest.fixture
def east8(monkeypatch: pytest.MonkeyPatch) -> None:
    monkeypatch.setattr(history, "LOCAL_ZONE", EAST8)


def wall(year: int, month: int, day: int, hour: int, minute: int) -> datetime:
    """东八区墙上的某一刻。"""
    return datetime(year, month, day, hour, minute, tzinfo=EAST8)


def package(tmp_path: Path) -> Path:
    path = tmp_path / "day.navelstar"
    create_package(path, {"title": "初稿", "chapters": [{"id": "c", "position": 0, "title": "章", "text": ""}]})
    return path


def session_points(path: Path) -> list[str]:
    return [row["createdAt"] for row in list_versions(path) if row["source"] == "session"]


def test_two_writes_in_one_local_morning_take_one_session_point(tmp_path: Path, east8: None) -> None:
    """07:30、08:30 同一个本地日子：一份。UTC 上是 29 日 23:30 和 30 日 00:30，按 UTC 切会打两份。"""
    path = package(tmp_path)
    assert ensure_session_snapshot(path, now=wall(2026, 9, 30, 7, 30)) is not None
    assert ensure_session_snapshot(path, now=wall(2026, 9, 30, 8, 30)) is None
    assert len(session_points(path)) == 1


def test_crossing_utc_midnight_but_not_local_midnight_is_still_one(tmp_path: Path, east8: None) -> None:
    """07:50 → 08:10（正是 UTC 的 23:50 → 00:10）：本地没跨日子，一份。"""
    path = package(tmp_path)
    assert ensure_session_snapshot(path, now=wall(2026, 9, 30, 7, 50)) is not None
    assert ensure_session_snapshot(path, now=wall(2026, 9, 30, 8, 10)) is None
    assert len(session_points(path)) == 1


def test_crossing_local_midnight_takes_a_second_session_point(tmp_path: Path, east8: None) -> None:
    """23:50 → 次日 00:10：本地跨了午夜，两份。UTC 上两刻都在 15、16 点，按 UTC 切只打一份。"""
    path = package(tmp_path)
    assert ensure_session_snapshot(path, now=wall(2026, 9, 29, 23, 50)) is not None
    assert ensure_session_snapshot(path, now=wall(2026, 9, 30, 0, 10)) is not None
    assert len(session_points(path)) == 2


def test_stored_time_stays_utc(tmp_path: Path, east8: None) -> None:
    """只换「是不是同一天」的比法，存下的 `createdAt` 照旧是 UTC 的 ISO 串（前端按 `Z` 读、按本机时区显示）。"""
    path = package(tmp_path)
    ensure_session_snapshot(path, now=wall(2026, 9, 30, 7, 30))
    assert session_points(path) == ["2026-09-29T23:30:00Z"]


def test_a_damaged_session_time_does_not_count_as_today(tmp_path: Path, east8: None) -> None:
    """索引里一行时间读不出来：不算「今天打过」，照打一份，不报错（宁可多一份）。"""
    path = package(tmp_path)
    create_version(path, source="session", label="当天第一次改动前", created_at=wall(2026, 9, 30, 7, 0))
    with closed_after(sqlite3.connect(path / "history" / "index.sqlite3")) as conn:
        conn.execute("UPDATE version SET created_at = 'not-a-time' WHERE source = 'session'")
        conn.commit()
    assert ensure_session_snapshot(path, now=wall(2026, 9, 30, 9, 0)) is not None


def automatic(path: Path, at: datetime, label: str) -> str:
    return create_version(path, source="session", label=label, created_at=at)["id"]


def kept(path: Path) -> set[str]:
    return {row["id"] for row in list_versions(path)}


def test_daily_sentinel_is_one_per_local_day(tmp_path: Path, east8: None) -> None:
    """十来天前同一个本地早上的两份（07:50、08:10，UTC 上分属两天）：每天只留最晚那一份。按 UTC 切会两份都留。"""
    path = package(tmp_path)
    early = automatic(path, wall(2026, 9, 1, 7, 50), "早")
    late = automatic(path, wall(2026, 9, 1, 8, 10), "晚")
    automatic(path, wall(2026, 9, 12, 12, 0), "现在")  # 清理按最新那一份的时刻算「现在」
    assert late in kept(path)
    assert early not in kept(path)


def test_daily_sentinels_split_at_local_midnight(tmp_path: Path, east8: None) -> None:
    """23:50 和次日 00:10（UTC 上同一天）：本地是两天，各留一份。按 UTC 切只留一份。"""
    path = package(tmp_path)
    night = automatic(path, wall(2026, 9, 1, 23, 50), "夜里")
    morning = automatic(path, wall(2026, 9, 2, 0, 10), "零点后")
    automatic(path, wall(2026, 9, 12, 12, 0), "现在")
    assert {night, morning} <= kept(path)


def test_weekly_sentinel_is_one_per_local_week(tmp_path: Path, east8: None) -> None:
    """一个多月前，本地星期一 07:50 和 09:00（UTC 上前一刻还是星期天）：同一周，只留最晚那一份。按 UTC 周切会两份都留。"""
    path = package(tmp_path)
    monday = wall(2026, 7, 6, 7, 50)
    assert monday.weekday() == 0
    sunday_in_utc = automatic(path, monday, "周一清早")
    later = automatic(path, monday.replace(hour=9, minute=0), "周一上午")
    automatic(path, wall(2026, 9, 12, 12, 0), "现在")
    assert later in kept(path)
    assert sunday_in_utc not in kept(path)


def test_weekly_sentinels_split_at_local_week_boundary(tmp_path: Path, east8: None) -> None:
    """本地星期天 23:50 和星期一 00:10（UTC 上都是星期天）：两周，各留一份。按 UTC 周切只留一份。"""
    path = package(tmp_path)
    sunday = automatic(path, wall(2026, 7, 5, 23, 50), "周日夜里")
    monday = automatic(path, wall(2026, 7, 6, 0, 10), "周一零点后")
    automatic(path, wall(2026, 9, 12, 12, 0), "现在")
    assert {sunday, monday} <= kept(path)


@pytest.fixture
def machine_in_east8(monkeypatch: pytest.MonkeyPatch) -> Generator[None, None, None]:
    """把这个进程的本地时区换成 UTC+8（POSIX 的 `TZ` 串，不靠时区库），收尾换回去。"""
    if not hasattr(time, "tzset"):
        pytest.skip("time.tzset 只在 POSIX 上有：Windows 换不了进程的本地时区")
    monkeypatch.setattr(history, "LOCAL_ZONE", None)
    saved = os.environ.get("TZ")
    os.environ["TZ"] = "CST-8"
    time.tzset()
    try:
        yield
    finally:
        if saved is None:
            os.environ.pop("TZ", None)
        else:
            os.environ["TZ"] = saved
        time.tzset()


def test_default_local_zone_is_this_machines_zone(tmp_path: Path, machine_in_east8: None) -> None:
    """不钉时区（`LOCAL_ZONE = None`，生产上就是这样）：跟着这台机器的时区走——07:50、08:10 一份，23:50 → 00:10 两份。"""
    path = package(tmp_path)
    assert ensure_session_snapshot(path, now=wall(2026, 9, 30, 7, 50).astimezone(UTC)) is not None
    assert ensure_session_snapshot(path, now=wall(2026, 9, 30, 8, 10).astimezone(UTC)) is None
    assert ensure_session_snapshot(path, now=wall(2026, 9, 30, 23, 50).astimezone(UTC)) is None
    assert ensure_session_snapshot(path, now=wall(2026, 10, 1, 0, 10).astimezone(UTC)) is not None
    assert len(session_points(path)) == 2
