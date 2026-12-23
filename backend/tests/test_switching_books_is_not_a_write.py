"""切书、新建、打开示例书不算改开着的那一本（SWITCHPOINT 第 1 节，`routes/transfer.py`）。

~~三条标着 `takes_history_point`~~：`history_write_guard` 替开着的那一本打「当天第一次改动前」的点、记今日起点（`daily_words`）——
开着甲、一个字没写，切到乙：甲多一份历史版本，切回甲章字数旁显示「今日 0」（单子定的是「今天没改过不显示」）。
现在三条都标 `skips_history_point`；写过的照旧有点、有起点，数对。备份那一半（换下来的那本照旧补）在 `test_auto_backup.py`。
都走真路由；作品文件夹由 conftest 隔离到临时目录，本地日历钉成 UTC。
"""
from __future__ import annotations

import os
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend import daily_words
from backend.app import create_app
from backend.history import list_versions
from backend.storage import seed_package
from backend.text_metrics import manuscript_character_count

A = "甲.navelstar"
B = "乙.navelstar"


@pytest.fixture
def works() -> Path:
    path = Path(os.environ["NAVELSTAR_WORKS_HOME"])
    path.mkdir(parents=True, exist_ok=True)
    return path


@pytest.fixture
def client(works: Path) -> TestClient:
    seed_package(works / A)
    seed_package(works / B)
    return TestClient(create_app(works / A))


def _ok(response: Any) -> Any:
    assert response.status_code == 200, response.text
    return response.json()


def _today(client: TestClient) -> dict[str, Any]:
    return dict(_ok(client.get("/today-words")))


def _text(client: TestClient, chapter_id: str) -> str:
    return str(next(one for one in _ok(client.get("/work"))["chapters"] if one["id"] == chapter_id)["text"])


def _select(client: TestClient, name: str) -> None:
    assert _ok(client.post("/packages/select", json={"name": name}))["name"] == name


SWITCHES = {
    "切到另一本": lambda client: _select(client, B),
    "新建一本": lambda client: _ok(client.post("/packages", json={"name": "丙"})),
    "打开示例书": lambda client: _ok(client.post("/packages/sample")),
}


@pytest.mark.parametrize("switch", list(SWITCHES))
def test_leaving_an_untouched_book_adds_no_history_version_and_no_today_baseline(works: Path, client: TestClient, switch: str) -> None:
    """判据一：开甲不写 → 切乙 / 新建 / 打开示例书：甲的历史版本条数不变、没有今日起点（切回甲 `baseline` 是 null）。"""
    before = list_versions(works / A)
    SWITCHES[switch](client)
    assert list_versions(works / A) == before
    assert not (works / A / daily_words.FILENAME).exists()
    _select(client, A)
    assert _today(client)["baseline"] is None
    assert list_versions(works / A) == before


def test_a_book_written_in_keeps_its_point_and_baseline_across_switching_away_and_back(works: Path, client: TestClient) -> None:
    """判据二：开甲写一笔 → 切乙 → 切回甲：甲的「当天第一次改动前」那一份、今日起点照旧在，数对；乙没改过，也没有。"""
    total = _today(client)["total"]
    _ok(client.put("/chapters/c1/text", json={"text": _text(client, "c1") + "夜里起风了，  他没回头。"}))
    versions = list_versions(works / A)
    assert [version["source"] for version in versions] == ["session"]
    _select(client, B)
    assert _today(client)["baseline"] is None
    assert not (works / B / daily_words.FILENAME).exists()
    _select(client, A)
    today = _today(client)
    assert today["baseline"] == total
    assert today["total"] - today["baseline"] == manuscript_character_count("夜里起风了，他没回头。") == 11
    assert list_versions(works / A) == versions
    assert list_versions(works / B) == []
