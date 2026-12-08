"""书架上「打开示例书」、这一版的更新说明（EXP-BATCH46 第 2 条，作者 12-08 批；单子 order-fe-sample-changelog）。

- ``POST /packages/sample``（``backend/sample_book.py``）：作品文件夹里造一本《巡夜录》；已经有同名的回那一本、不覆盖不另造；作品文件夹不在时
  同「新建作品」回 409 ``works_root_missing``、不建文件夹；页面钥匙、来源检查照写接口那样挡。
- ``GET /app/changelog``（``data_migration.app_changelog``）：便携版读版本文件夹里那份 ``CHANGELOG.md``，开发时没有就是空串。
"""
from __future__ import annotations

import json
import sqlite3
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend import data_migration
from backend.app import create_app
from backend.storage import closed_after, load_work, package_names, sample_seed

SAMPLE = "巡夜录.navelstar"
GOOD_HOST = "127.0.0.1:8000"


def _client(tmp_path: Path, monkeypatch: pytest.MonkeyPatch, *, root: Path | None) -> TestClient:
    """作品文件夹由环境变量指（``root``），不给就用默认的（运行文件夹的 ``data/``）。全局设置落在 ``tmp_path/config``。"""
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    monkeypatch.setenv("NAVELSTAR_HOME", str(tmp_path / "run"))
    if root is None:
        monkeypatch.delenv("NAVELSTAR_WORKS_HOME", raising=False)
    else:
        monkeypatch.setenv("NAVELSTAR_WORKS_HOME", str(root))
    return TestClient(create_app())


def _title(package: Path) -> str:
    with closed_after(sqlite3.connect(package / "work.sqlite3")) as connection:
        return str(connection.execute("SELECT title FROM work WHERE id=1").fetchone()[0])


# ---------------------------------------------------------------------------------------------- 示例书


def test_the_sample_is_made_in_the_works_root_and_opening_it_again_returns_that_same_book(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    root = tmp_path / "works"
    root.mkdir()
    client = _client(tmp_path, monkeypatch, root=root)

    first = client.post("/packages/sample")
    assert first.status_code == 200
    assert first.json() == {"name": SAMPLE, "created": True}
    work = load_work(root / SAMPLE)
    seed = sample_seed()
    assert work["title"] == "巡夜录"
    assert [chapter["title"] for chapter in work["chapters"]] == [chapter["title"] for chapter in seed["chapters"]]

    # 作者打开它、改了书名：再点一次「打开示例书」，回的是这一本，改过的还在（不覆盖），书架上也只有这一本（不另造）。
    assert client.post("/packages/select", json={"name": SAMPLE}).status_code == 200
    assert client.patch("/work", json={"title": "巡夜录（我改过）"}).status_code == 200
    again = client.post("/packages/sample")
    assert again.status_code == 200
    assert again.json() == {"name": SAMPLE, "created": False}
    assert _title(root / SAMPLE) == "巡夜录（我改过）"
    assert package_names(root) == [SAMPLE]
    assert client.get("/packages").json()["packages"] == [SAMPLE]


def test_a_works_root_that_is_not_there_is_refused_like_new_work_and_no_folder_is_made(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    # 设置里填的作品文件夹不在了（作者朋友 10-11 换版本那一种）：同「新建作品」回 409，不在那条路径上建文件夹。
    gone = tmp_path / "旧版" / "data"
    client = _client(tmp_path, monkeypatch, root=None)
    (tmp_path / "config").mkdir()
    (tmp_path / "config" / "settings.json").write_text(json.dumps({"version": 3, "worksRoot": str(gone)}), encoding="utf-8")

    refused = client.post("/packages/sample")
    assert refused.status_code == 409
    body = refused.json()
    assert body["error"] == "works_root_missing"
    assert body["detail"] == (
        f"作品文件夹 {gone.resolve()} 找不到了。请前往「设置 · 作品文件夹」换一个已有的文件夹，或者改回用 data，再打开示例书。"
    )
    # 和「新建作品」那一条是同一个口径：同一种情形它也回 409 works_root_missing。
    assert client.post("/packages", json={"name": "新书"}).json()["error"] == "works_root_missing"
    assert not gone.exists() and not gone.parent.exists()
    assert not (tmp_path / "run" / "data").exists()


def test_a_works_root_named_by_the_environment_that_is_not_there_is_refused_too(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    root = tmp_path / "works"
    refused = _client(tmp_path, monkeypatch, root=root).post("/packages/sample")
    assert refused.status_code == 409
    assert refused.json()["error"] == "works_root_missing"
    assert refused.json()["detail"].endswith("先把这个文件夹建好，再打开示例书。")
    assert not root.exists()


def test_the_default_data_folder_is_made_on_first_use_like_new_work(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # 默认的 data 不在是还没建过（09-02 设计 §8.1）：照「新建作品」那样建出来。
    client = _client(tmp_path, monkeypatch, root=None)
    data = tmp_path / "run" / "data"
    assert not data.exists()
    made = client.post("/packages/sample")
    assert made.json() == {"name": SAMPLE, "created": True}
    assert (data / SAMPLE / "work.sqlite3").is_file()


def test_without_the_page_key_or_from_a_foreign_origin_nothing_is_made(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    root = tmp_path / "works"
    root.mkdir()
    client = _client(tmp_path, monkeypatch, root=root)
    client.bare = True  # type: ignore[attr-defined]  # 不带开发钥匙（conftest 的 page_key_on_test_clients）
    refused = client.post("/packages/sample")
    assert refused.status_code == 403
    assert refused.json()["error"] == "page_key"
    assert list(root.iterdir()) == []

    client.bare = False  # type: ignore[attr-defined]
    foreign = client.post("/packages/sample", headers={"host": GOOD_HOST, "origin": "https://attacker.example"})
    assert foreign.status_code == 403
    assert foreign.json() == {"error": "untrusted_origin"}
    assert list(root.iterdir()) == []


# ---------------------------------------------------------------------------------------------- 更新说明

VERSION = "20261209-abcdef1"
NOTES = "# 这一版\n\n- 书架上可以**打开示例书**了\n- 设置里多了「关于」\n"


def _packaged(tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> Path:
    """便携版的新布局（同 ``test_stale_cache._packaged``）：代码在 ``versions/<版本>/app/``，``VERSION``、``CHANGELOG.md`` 在它上一层。"""
    root = tmp_path / "NavelStar"
    app_dir = root / "versions" / VERSION / "app"
    app_dir.mkdir(parents=True)
    (app_dir.parent / "VERSION").write_text(VERSION + "\n", encoding="utf-8")
    monkeypatch.setenv("NAVELSTAR_HOME", str(root))
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    monkeypatch.setattr(data_migration, "_APP_DIR", app_dir)
    return root


def test_a_portable_build_serves_the_changelog_from_its_version_folder(
    seeded: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch,
) -> None:
    root = _packaged(tmp_path, monkeypatch)
    (root / "versions" / VERSION / "CHANGELOG.md").write_text(NOTES, encoding="utf-8")
    # 运行文件夹根上另有一份（不该有，有也不认）：版本文件夹里那份是签过名、跟着这一版走的。
    (root / "CHANGELOG.md").write_text("# 别的\n", encoding="utf-8")
    answered = TestClient(create_app(seeded)).get("/app/changelog")
    assert answered.status_code == 200
    assert answered.json() == {"version": VERSION, "changelog": NOTES}


def test_in_development_there_is_no_changelog(seeded: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    assert data_migration._APP_DIR.name != "app"
    monkeypatch.setenv("NAVELSTAR_HOME", str(tmp_path / "run"))
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    assert TestClient(create_app(seeded)).get("/app/changelog").json() == {"version": "dev", "changelog": ""}


def test_in_development_a_changelog_in_the_run_folder_is_served(seeded: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch) -> None:
    # e2e 的世界照这样放一份（运行文件夹里），升级提示、「关于」那一页才有东西可看。
    run = tmp_path / "run"
    run.mkdir()
    (run / "CHANGELOG.md").write_text(NOTES, encoding="utf-8")
    monkeypatch.setenv("NAVELSTAR_HOME", str(run))
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    assert TestClient(create_app(seeded)).get("/app/changelog").json() == {"version": "dev", "changelog": NOTES}


@pytest.mark.parametrize("raw", [b"  \n\t\n", b"\xff\xfe not utf-8 \x80"], ids=["blank", "not-utf8"])
def test_a_blank_or_unreadable_changelog_counts_as_none(
    seeded: Path, tmp_path: Path, monkeypatch: pytest.MonkeyPatch, raw: bytes,
) -> None:
    root = _packaged(tmp_path, monkeypatch)
    (root / "versions" / VERSION / "CHANGELOG.md").write_bytes(raw)
    assert TestClient(create_app(seeded)).get("/app/changelog").json() == {"version": VERSION, "changelog": ""}
