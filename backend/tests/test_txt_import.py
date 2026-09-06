import json
from pathlib import Path

from fastapi.testclient import TestClient

from backend.app import create_app
from backend.storage import create_package, load_work
from backend.txt_import import split_manuscript

ROOT = Path(__file__).resolve().parents[2]
CASES = json.loads((ROOT / "contracts/txt-split-cases.json").read_text(encoding="utf-8"))["cases"]


def test_all_split_cases_match_line_classification_contract():
    assert len(CASES) == 30
    for name, case in CASES.items():
        result = split_manuscript(case["text"], filename=f"{name}.txt")
        accepted = {}
        for v in result["volumes"]:
            if "line" in v:
                accepted[v["line"]] = "volume"
        for ch in result["chapters"]:
            if "line" in ch:
                accepted[ch["line"]] = "chapter"
        actual = [
            {"line": x["line"], "kind": accepted.get(x["line"], "prose")} for x in case["lines"]
        ]
        assert actual == case["expectedLines"], name


def test_weak_two_chapter_case_is_not_guessed():
    r = split_manuscript(CASES["W"]["text"])
    assert len(r["chapters"]) == 1
    assert r["chapters"][0]["title"] == "未命名"


def test_only_volumes_fall_back_to_chapters():
    r = split_manuscript(CASES["X"]["text"])
    assert not r["volumes"]
    assert [x["title"] for x in r["chapters"]] == ["入司", "点卯", "夜奔"]


def test_overrides_are_last_word():
    r = split_manuscript(CASES["W"]["text"], {1: "chapter", 3: "chapter"})
    assert [x["title"] for x in r["chapters"]] == ["入司", "点卯"]


def test_long_pseudo_heading_is_rejected():
    r = split_manuscript(CASES["AD"]["text"])
    assert r["chapters"][0]["title"] == "未命名"
    assert r["chapters"][0]["text"].startswith("第一章")


def empty_package(p):
    create_package(
        p,
        {
            "title": "书",
            "volumes": [],
            "chapters": [],
            "timeNodes": [],
            "lines": [],
            "nodes": [],
            "concepts": [],
            "relations": [],
            "materials": [],
        },
    )


def test_preview_and_import_share_split_result_and_import_appends(tmp_path):
    p = tmp_path / "i.navelstar"
    empty_package(p)
    text = "第一卷 新卷\n第一章 新章\n正文导入。"
    expected = split_manuscript(text)
    with TestClient(create_app(p)) as c:
        preview = c.post("/import/manuscript/preview", json={"text": text, "overrides": {}})
        imported = c.post("/import/manuscript", json={"text": text, "overrides": {}})
    assert preview.status_code == imported.status_code == 200
    w = load_work(p)
    assert w["volumes"][-1]["title"] == expected["volumes"][0]["title"]
    assert w["chapters"][-1]["text"] == "正文导入。"


def test_import_override_is_used_for_database_write(tmp_path):
    p = tmp_path / "o.navelstar"
    empty_package(p)
    text = "第一章入司\n正文。\n第二章点卯\n正文。"
    with TestClient(create_app(p)) as c:
        response = c.post(
            "/import/manuscript", json={"text": text, "overrides": {1: "chapter", 3: "chapter"}}
        )
    assert response.status_code == 200
    assert [x["title"] for x in load_work(p)["chapters"]] == ["入司", "点卯"]


def test_import_failure_is_atomic(tmp_path, monkeypatch):
    p = tmp_path / "a.navelstar"
    empty_package(p)
    from backend import manuscript

    original = manuscript._save_chapter_text_conn
    calls = 0

    def fail(conn, chapter_id, text):
        nonlocal calls
        calls += 1
        if calls == 2:
            raise RuntimeError("injected import failure")
        return original(conn, chapter_id, text)

    monkeypatch.setattr(manuscript, "_save_chapter_text_conn", fail)
    with TestClient(create_app(p), raise_server_exceptions=False) as c:
        response = c.post(
            "/import/manuscript",
            json={"text": "第一章 一\n正文。\n第二章 二\n正文。", "overrides": {}},
        )
    assert response.status_code == 500
    assert load_work(p)["chapters"] == []


def test_import_records_before_import_before_write(tmp_path, monkeypatch):
    p = tmp_path / "b.navelstar"
    empty_package(p)
    from backend import app as m

    events = []
    before = m.before_import
    writer = m.import_manuscript
    monkeypatch.setattr(m, "before_import", lambda path: (events.append("before"), before(path))[1])
    monkeypatch.setattr(
        m,
        "import_manuscript",
        lambda path, text, overrides: (events.append("write"), writer(path, text, overrides))[1],
    )
    with TestClient(create_app(p)) as c:
        response = c.post(
            "/import/manuscript", json={"text": "第一章 入司\n正文。", "overrides": {}}
        )
    assert response.status_code == 200
    assert events == ["before", "write"]
