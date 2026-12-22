from __future__ import annotations

import json
import os
import sqlite3
from datetime import UTC, datetime, timedelta
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app, startup_package
from backend.storage import create_package, load_work, sample_seed


def client_for(root: Path, monkeypatch) -> TestClient:
    fake_home = root.parent / "fake-home"
    monkeypatch.setenv("HOME", str(fake_home))
    monkeypatch.setattr(Path, "home", staticmethod(lambda: fake_home))
    monkeypatch.setenv("NAVELSTAR_WORKS_HOME", str(root))
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(root.parent / "config"))
    return TestClient(create_app())


def test_create_package_validates_names_and_has_no_side_effect(tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "works"
    client = client_for(root, monkeypatch)
    before = list(root.iterdir()) if root.exists() else []
    for name in ["..", ".", "/", "\\", "../evil", "/etc/x", "", "  ", ".hidden", "book.navelstar"]:
        response = client.post("/packages", json={"name": name})
        assert response.status_code == 400, name
    after = list(root.iterdir()) if root.exists() else []
    assert after == before


def test_create_and_list_packages_are_root_bounded(tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "works"
    client = client_for(root, monkeypatch)
    assert client.get("/packages").json() == {"packages": [], "current": None, "details": []}
    assert not root.exists()
    # 环境变量指的作品文件夹还不在：新建拒绝，不替作者把它建出来（CONTROL 10-11）。建好了才能新建。
    refused = client.post("/packages", json={"name": "巡夜录"})
    assert refused.status_code == 409 and refused.json()["error"] == "works_root_missing"
    assert not root.exists()
    root.mkdir()
    assert client.post("/packages", json={"name": "巡夜录"}).json() == {"name": "巡夜录.navelstar"}
    (root / "nested").mkdir()
    (root / "nested" / "deep.navelstar").mkdir()
    (root / "plain").mkdir()
    (root / "x.navelstar").write_text("not a package", encoding="utf-8")
    listed = client.get("/packages", params={"path": "/etc"}).json()
    assert listed["packages"] == ["巡夜录.navelstar"]
    assert listed["current"] is None
    assert [detail["name"] for detail in listed["details"]] == listed["packages"]
    assert client.post("/packages/select", json={"name": "巡夜录.navelstar"}).status_code == 200
    listed = client.get("/packages").json()
    assert listed["packages"] == ["巡夜录.navelstar"]
    assert listed["current"] == "巡夜录.navelstar"
    assert [detail["name"] for detail in listed["details"]] == listed["packages"]


def test_created_package_is_titled_with_the_name_the_author_typed(tmp_path: Path, monkeypatch) -> None:
    # 作者 09-26：「点击新建作品，输入作品名后，作品名没应用」——名字只拿去当了文件夹名，
    # 作品里记的一直是「未命名」，顶栏和书架印的都是后者。
    root = tmp_path / "works"
    root.mkdir()
    client = client_for(root, monkeypatch)
    created = client.post("/packages", json={"name": "从魔法少女开始独断万古"})
    assert created.json() == {"name": "从魔法少女开始独断万古.navelstar"}
    selected = client.post("/packages/select", json={"name": "从魔法少女开始独断万古.navelstar"})
    assert selected.status_code == 200
    assert client.get("/work").json()["title"] == "从魔法少女开始独断万古"
    assert client.get("/packages").json()["details"][0]["title"] == "从魔法少女开始独断万古"


def test_created_package_title_drops_surrounding_spaces_but_folder_keeps_them(
    tmp_path: Path, monkeypatch
) -> None:
    # 文件夹名照 `validate_package_name`（前后空格不挡、不去，见前端 `packageNameProblem`）；
    # 作品标题去掉首尾空白，和顶栏改名 `setWorkTitle` 的 trim 同一条规矩。
    root = tmp_path / "works"
    root.mkdir()
    client = client_for(root, monkeypatch)
    created = client.post("/packages", json={"name": "  巡夜录 "})
    assert created.json() == {"name": "  巡夜录 .navelstar"}
    assert client.post("/packages/select", json={"name": "  巡夜录 .navelstar"}).status_code == 200
    assert client.get("/work").json()["title"] == "巡夜录"


def test_package_details_match_work_word_count_and_preserve_order(tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "works"
    client = client_for(root, monkeypatch)
    first = root / "zeta.navelstar"
    second = root / "alpha.navelstar"
    create_package(first, {**sample_seed(), "title": "Zeta"})
    create_package(second, {**sample_seed(), "title": "Alpha"})
    listed = client.get("/packages").json()
    assert listed["packages"] == ["alpha.navelstar", "zeta.navelstar"]
    assert [detail["name"] for detail in listed["details"]] == listed["packages"]
    detail = next(item for item in listed["details"] if item["name"] == "alpha.navelstar")
    work = TestClient(create_app(second)).get("/work").json()
    assert detail["title"] == "Alpha"
    assert detail["chapterCount"] == len(work["chapters"])
    assert detail["wordCount"] == sum(chapter["wordCount"] for chapter in work["chapters"])
    assert detail["updatedAt"] is not None


def test_package_details_are_read_only_and_ignore_collab_mtime(tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "works"
    client = client_for(root, monkeypatch)
    package = root / "book.navelstar"
    create_package(package, sample_seed())
    work_db = package / "work.sqlite3"
    collab_db = package / "collab.sqlite3"
    fixed_work_time = 1_700_000_000
    os.utime(work_db, (fixed_work_time, fixed_work_time))
    collab_db.write_bytes(b"collaboration metadata")
    os.utime(collab_db, (fixed_work_time + 100_000, fixed_work_time + 100_000))
    before = {
        path.relative_to(package): (path.read_bytes(), path.stat().st_mtime_ns)
        for path in package.rglob("*")
        if path.is_file()
    }
    response = client.get("/packages")
    assert response.status_code == 200
    after = {
        path.relative_to(package): (path.read_bytes(), path.stat().st_mtime_ns)
        for path in package.rglob("*")
        if path.is_file()
    }
    assert after == before
    detail = response.json()["details"][0]
    assert detail["updatedAt"] == datetime.fromtimestamp(fixed_work_time, UTC).isoformat().replace("+00:00", "Z")


def test_package_details_read_uncheckpointed_wal_without_touching_package(tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "works"
    client = client_for(root, monkeypatch)
    package = root / "wal-book.navelstar"
    create_package(package, sample_seed())
    db = package / "work.sqlite3"
    baseline = TestClient(create_app(package)).get("/work").json()
    from backend.text_metrics import manuscript_character_count
    old_count = manuscript_character_count(next(chapter["text"] for chapter in baseline["chapters"] if chapter["id"] == "c1"))
    new_count = manuscript_character_count("甲 \n乙")
    writer = sqlite3.connect(db)
    writer.execute("PRAGMA journal_mode=WAL")
    writer.execute("UPDATE chapter SET text = ? WHERE id = 'c1'", ("甲 \n乙",))
    writer.commit()
    wal = package / "work.sqlite3-wal"
    assert wal.is_file()
    wal_mtime = wal.stat().st_mtime_ns
    before = {
        path.relative_to(package): (path.read_bytes(), path.stat().st_mtime_ns)
        for path in package.rglob("*")
        if path.is_file()
    }
    listed = client.get("/packages")
    assert listed.status_code == 200
    detail = listed.json()["details"][0]
    baseline_count = sum(chapter["wordCount"] for chapter in baseline["chapters"])
    assert detail["wordCount"] == baseline_count - old_count + new_count
    updated_at = datetime.fromisoformat(detail["updatedAt"])
    epoch = datetime(1970, 1, 1, tzinfo=UTC)
    updated_at_us = (updated_at - epoch) // timedelta(microseconds=1)
    assert updated_at_us >= wal_mtime // 1_000
    after = {
        path.relative_to(package): (path.read_bytes(), path.stat().st_mtime_ns)
        for path in package.rglob("*")
        if path.is_file()
    }
    assert after == before
    writer.close()


def test_package_detail_falls_back_to_folder_name_for_empty_title(tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "works"
    client = client_for(root, monkeypatch)
    package = root / "empty-title.navelstar"
    create_package(package, sample_seed())
    with sqlite3.connect(package / "work.sqlite3") as connection:
        connection.execute("UPDATE work SET title = '' WHERE id = 1")
    detail = client.get("/packages").json()["details"][0]
    assert detail["title"] == "empty-title"


def test_broken_package_gets_fallback_detail_without_breaking_listing(tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "works"
    client = client_for(root, monkeypatch)
    package = root / "broken.navelstar"
    package.mkdir(parents=True)
    (package / "work.sqlite3").write_bytes(b"not a sqlite database")
    response = client.get("/packages")
    assert response.status_code == 200
    assert response.json() == {
        "packages": ["broken.navelstar"],
        "current": None,
        "details": [{
            "name": "broken.navelstar", "title": "broken",
            "chapterCount": None, "wordCount": None, "updatedAt": None,
            # 书架上「上次备份」那一行（EXP-BATCH46 第 1 条，`auto_backup`）：没设备份文件夹是 off；读不出的书也照带。
            # 最近一次没备成（BACKUP2 第 5 条）：没有就是两格空的。
            "backup": {"state": "off", "at": None, "failure": None, "failedAt": None},
        }],
    }


def test_details_fallback_title_uses_package_name_when_work_title_is_unreadable(tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "works"
    client = client_for(root, monkeypatch)
    package = root / "book.navelstar"
    package.mkdir(parents=True)
    (package / "work.sqlite3").write_bytes(b"not a sqlite database")
    assert client.get("/packages").json()["details"][0]["title"] == "book"


def test_duplicate_package_returns_existing_package_error_without_modifying_it(tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "works"
    root.mkdir()
    client = client_for(root, monkeypatch)
    assert client.post("/packages", json={"name": "巡夜录"}).status_code == 200
    package = root / "巡夜录.navelstar"
    before_title = load_work(package)["title"]
    before_mtime = (package / "work.sqlite3").stat().st_mtime_ns
    duplicate = client.post("/packages", json={"name": "巡夜录"})
    assert duplicate.status_code == 422
    assert duplicate.json()["error"] == "invalid_package"
    assert load_work(package)["title"] == before_title
    assert (package / "work.sqlite3").stat().st_mtime_ns == before_mtime


def test_symlink_package_name_is_rejected(tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "works"; outside = tmp_path / "outside"
    root.mkdir(); outside.mkdir(); (root / "link.navelstar").symlink_to(outside, target_is_directory=True)
    client = client_for(root, monkeypatch)
    before = list(outside.iterdir())
    assert client.post("/packages", json={"name": "link"}).status_code == 400
    assert client.post("/packages/select", json={"name": "link.navelstar"}).status_code == 400
    assert list(outside.iterdir()) == before


def test_select_changes_default_and_does_not_create_missing(tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "works"; root.mkdir()
    first = root / "one.navelstar"; second = root / "two.navelstar"
    create_package(first, {**sample_seed(), "title": "第一部"})
    create_package(second, {**sample_seed(), "title": "第二部"})
    client = client_for(root, monkeypatch)
    assert client.post("/packages/select", json={"name": "two.navelstar"}).json() == {"name": "two.navelstar", "generation": 1}
    saved = json.loads((tmp_path / "config" / "settings.json").read_text(encoding="utf-8"))
    assert saved["lastPackage"] == "two.navelstar"
    assert client.get("/work").json()["title"] == "第二部"
    before = sorted(p.name for p in root.iterdir())
    assert client.post("/packages/select", json={"name": "missing.navelstar"}).status_code == 404
    assert sorted(p.name for p in root.iterdir()) == before


def test_package_list_hides_current_package_outside_works_root(tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "works"; outside = tmp_path / "outside.navelstar"
    root.mkdir(); create_package(outside, sample_seed())
    monkeypatch.setenv("NAVELSTAR_WORKS_HOME", str(root))
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    assert TestClient(create_app(outside)).get("/packages").json() == {
        "packages": [], "current": None, "details": [],
    }


def test_startup_rejects_existing_package_outside_works_root(tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "works"; outside = tmp_path / "outside.navelstar"
    root.mkdir(); create_package(outside, sample_seed())
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    monkeypatch.delenv("NAVELSTAR_WORKS_HOME", raising=False)
    (tmp_path / "config").mkdir()
    (tmp_path / "config" / "settings.json").write_text(
        json.dumps({"version": 3, "worksRoot": str(root), "lastPackage": "../outside.navelstar"}), encoding="utf-8",
    )
    assert startup_package() is None


def test_startup_uses_last_package_only_when_it_is_a_real_root_package(tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "works"; root.mkdir()
    package = root / "one.navelstar"
    create_package(package, sample_seed())
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    monkeypatch.delenv("NAVELSTAR_WORKS_HOME", raising=False)
    (tmp_path / "config").mkdir()
    (tmp_path / "config" / "settings.json").write_text(
        json.dumps({"version": 3, "worksRoot": str(root), "lastPackage": "one.navelstar"}), encoding="utf-8",
    )
    assert startup_package() == package
    (tmp_path / "config" / "settings.json").write_text(
        json.dumps({"version": 3, "worksRoot": str(root), "lastPackage": "missing.navelstar"}), encoding="utf-8",
    )
    assert startup_package() is None
    assert sorted(p.name for p in root.iterdir()) == ["one.navelstar"]


def test_no_package_selected_is_typed_conflict(tmp_path: Path, monkeypatch) -> None:
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    response = TestClient(create_app(), raise_server_exceptions=False).get("/work")
    assert response.status_code == 409
    assert response.json() == {"error": "no_package_selected", "detail": "还没有选择作品"}


def test_generation_blocks_stale_writes_and_allows_current(tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "works"; root.mkdir()
    one = root / "one.navelstar"; two = root / "two.navelstar"
    create_package(one, {**sample_seed(), "title": "第一部"})
    create_package(two, {**sample_seed(), "title": "第二部"})
    app = create_app(one); monkeypatch.setenv("NAVELSTAR_WORKS_HOME", str(root)); monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config")); client = TestClient(app)
    generation = int(client.get("/work").headers["X-NavelStar-Package-Generation"])
    assert client.post("/packages/select", json={"name": "two.navelstar"}).headers["X-NavelStar-Package-Generation"] == "1"
    before_one = load_work(one)["title"]; before_two = load_work(two)["title"]
    stale = client.patch("/work", json={"title": "不应落盘"}, headers={"X-NavelStar-Package-Generation": str(generation)})
    assert stale.status_code == 409 and stale.json()["error"] == "package_switched"
    assert load_work(one)["title"] == before_one and load_work(two)["title"] == before_two
    assert client.patch("/work", json={"title": "第二部已改"}, headers={"X-NavelStar-Package-Generation": "1"}).status_code == 200
    assert load_work(two)["title"] == "第二部已改"
    assert client.post("/packages/select", json={"name": "one.navelstar"}, headers={"X-NavelStar-Package-Generation": "0"}).status_code == 200
    assert client.patch("/work", json={"title": "bad"}, headers={"X-NavelStar-Package-Generation": "not-int"}).status_code == 400


def test_generation_exempts_package_routes_but_not_settings(tmp_path: Path, monkeypatch) -> None:
    root = tmp_path / "works"; root.mkdir(); package = root / "one.navelstar"
    create_package(package, sample_seed())
    monkeypatch.setenv("NAVELSTAR_WORKS_HOME", str(root)); monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    client = TestClient(create_app(package))
    assert client.post("/packages/select", json={"name": "one.navelstar"}, headers={"X-NavelStar-Package-Generation": "99"}).status_code == 200
    response = client.put("/settings/agent", json={"model": None, "reasoningEffort": None}, headers={"X-NavelStar-Package-Generation": "99"})
    assert response.status_code == 409


def works_root_client(tmp_path: Path, monkeypatch) -> TestClient:
    fake_home = tmp_path / "fake-home"
    monkeypatch.setenv("HOME", str(fake_home))
    monkeypatch.setattr(Path, "home", staticmethod(lambda: fake_home))
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    monkeypatch.delenv("NAVELSTAR_WORKS_HOME", raising=False)
    return TestClient(create_app())


def test_works_root_routes_preserve_original_text_and_clear_without_mkdir(tmp_path: Path, monkeypatch) -> None:
    fake_home = tmp_path / "fake-home"
    monkeypatch.setenv("HOME", str(fake_home))
    monkeypatch.setattr(Path, "home", staticmethod(lambda: fake_home))
    client = works_root_client(tmp_path, monkeypatch)
    initial = client.get("/settings/works-root")
    assert initial.status_code == 200
    assert initial.json() == {
        "worksRoot": "",
        # ~~`~/NavelStar`~~：作品默认在运行文件夹下的 data/（作者 09-29）；运行文件夹由 conftest 指到临时目录。
        "effective": str((Path(os.environ["NAVELSTAR_HOME"]) / "data").resolve()),
        "source": "default",
        "exists": False,
        "defaultPackageCount": 0,
    }
    raw = "~/书"
    response = client.put("/settings/works-root", json={"worksRoot": raw})
    assert response.status_code == 200
    body = response.json()
    assert body["worksRoot"] == raw
    assert body["effective"] == str(Path(raw).expanduser().resolve())
    assert body["source"] == "settings"
    assert body["exists"] is False
    assert not Path(raw).expanduser().exists()
    saved = json.loads((tmp_path / "config" / "settings.json").read_text(encoding="utf-8"))
    assert saved["worksRoot"] == raw
    cleared = client.put("/settings/works-root", json={"worksRoot": "  "})
    assert cleared.status_code == 200
    assert cleared.json()["source"] == "default"
    assert "worksRoot" not in json.loads((tmp_path / "config" / "settings.json").read_text(encoding="utf-8"))


def test_a_works_root_that_is_gone_says_so_and_counts_the_books_in_data(tmp_path: Path, monkeypatch) -> None:
    # 作者朋友 10-11 换版本：设置里的作品文件夹是旧版那边的一条绝对路径，跟着 data 复制过来，那个地方已经没了；
    # 书其实就在新版的 data 里。接口得说得出两件事：找不到了（exists 假、effective 是那条路径），data 里有几本。
    client = works_root_client(tmp_path, monkeypatch)
    data = Path(os.environ["NAVELSTAR_HOME"]) / "data"
    data.mkdir(parents=True)
    create_package(data / "甲.navelstar", sample_seed())
    create_package(data / "乙.navelstar", sample_seed())
    # 不是书的不数：别的文件夹（日志）、名字像书的文件。
    (data / "logs").mkdir()
    (data / "丙.navelstar").write_text("一个文件，不是书", encoding="utf-8")
    gone = tmp_path / "旧版" / "NavelStar" / "data"
    assert client.put("/settings/works-root", json={"worksRoot": str(gone)}).status_code == 200
    assert client.get("/settings/works-root").json() == {
        "worksRoot": str(gone),
        "effective": str(gone.resolve()),
        "source": "settings",
        "exists": False,
        "defaultPackageCount": 2,
    }
    assert client.get("/packages").json()["packages"] == []
    # 只回话，不替作者改设置、不建文件夹。
    saved = json.loads((tmp_path / "config" / "settings.json").read_text(encoding="utf-8"))
    assert saved["worksRoot"] == str(gone)
    assert not gone.exists()
    # 作者点了「改回用 data」（PUT 传空）：书单就是 data 里那两本——数的和书单是同一把尺。
    cleared = client.put("/settings/works-root", json={"worksRoot": ""}).json()
    assert cleared["source"] == "default" and cleared["exists"] is True and cleared["defaultPackageCount"] == 2
    assert client.get("/packages").json()["packages"] == sorted(["甲.navelstar", "乙.navelstar"])


@pytest.mark.parametrize("source", ["settings", "env"])
def test_a_specified_works_root_that_is_gone_refuses_a_new_book_and_is_not_made(
    tmp_path: Path, monkeypatch, source: str,
) -> None:
    # 作者朋友 10-11 换版本：设置里的作品文件夹是旧版那边的路径，那儿已经没了。点新建要是把那条路径建出来、新书放进去，
    # 作者只会更糊涂（CONTROL 10-11 定）。设置里填的、环境变量指的都算「指定出来的」：拒绝，409，不建。
    client = works_root_client(tmp_path, monkeypatch)
    gone = tmp_path / "旧版" / "NavelStar" / "data"
    if source == "settings":
        assert client.put("/settings/works-root", json={"worksRoot": str(gone)}).status_code == 200
    else:
        monkeypatch.setenv("NAVELSTAR_WORKS_HOME", str(gone))
    assert client.get("/settings/works-root").json()["source"] == source
    refused = client.post("/packages", json={"name": "新书"})
    assert refused.status_code == 409
    body = refused.json()
    assert body["error"] == "works_root_missing"
    assert f"作品文件夹 {gone.resolve()} 找不到了" in body["detail"]
    if source == "settings":
        assert "改回用 data" in body["detail"]
    assert not gone.exists()
    assert not (Path(os.environ["NAVELSTAR_HOME"]) / "data" / "新书.navelstar").exists()


def test_the_first_book_makes_the_default_data_folder(tmp_path: Path, monkeypatch) -> None:
    # 默认的 data 不在是还没建过，不是「找不到了」：新建照旧把它建出来（09-02 设计 §8.1「首次使用时 mkdir -p」）。
    # 开发时新克隆的仓库靠这一条；便携版启动器每次先建 data，碰不到。
    client = works_root_client(tmp_path, monkeypatch)
    data = Path(os.environ["NAVELSTAR_HOME"]) / "data"
    assert not data.exists()
    assert client.get("/settings/works-root").json()["source"] == "default"
    assert client.post("/packages", json={"name": "巡夜录"}).json() == {"name": "巡夜录.navelstar"}
    assert (data / "巡夜录.navelstar" / "work.sqlite3").is_file()


def test_works_root_rejects_relative_path_without_side_effect(tmp_path: Path, monkeypatch) -> None:
    client = works_root_client(tmp_path, monkeypatch)
    response = client.put("/settings/works-root", json={"worksRoot": "书/我的"})
    assert response.status_code == 400
    assert not (tmp_path / "config" / "settings.json").exists()


def test_works_root_env_overrides_saved_setting_and_put_still_persists(tmp_path: Path, monkeypatch) -> None:
    env_root = tmp_path / "env-works"
    settings_root = tmp_path / "settings-works"
    monkeypatch.setenv("NAVELSTAR_CONFIG_HOME", str(tmp_path / "config"))
    monkeypatch.setenv("NAVELSTAR_WORKS_HOME", str(env_root))
    client = TestClient(create_app())
    response = client.put("/settings/works-root", json={"worksRoot": str(settings_root)})
    assert response.status_code == 200
    body = response.json()
    assert body["worksRoot"] == str(settings_root)
    assert body["effective"] == str(env_root.resolve())
    assert body["source"] == "env"
    assert body["exists"] is False
    assert json.loads((tmp_path / "config" / "settings.json").read_text(encoding="utf-8"))["worksRoot"] == str(settings_root)


def test_works_root_generation_header_is_not_exempt(tmp_path: Path, monkeypatch) -> None:
    client = works_root_client(tmp_path, monkeypatch)
    response = client.put(
        "/settings/works-root",
        json={"worksRoot": str(tmp_path / "works")},
        headers={"X-NavelStar-Package-Generation": "99"},
    )
    assert response.status_code == 409
    assert response.json()["error"] == "package_switched"
