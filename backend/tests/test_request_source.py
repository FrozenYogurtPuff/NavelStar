"""只答本机来的请求（单子 EXP-SEC1 第一项，`backend/request_source.py`）：Host 白名单、Origin、`Sec-Fetch-Site: cross-site` 三道。

每条只坏一个头，其余都是好的；三道各有自己红的那几条（一道闸挡在另一道前面）。写的那几条落盘以后读那一格，不只看状态码。
"""

from __future__ import annotations

import asyncio
import io
import json
import sqlite3
import urllib.error
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend import data_migration, launcher
from backend.app import create_app
from backend.history import list_versions
from backend.storage import closed_after, seed_package

GOOD_HOST = "127.0.0.1:8000"


def _title(package: Path) -> str:
    with closed_after(sqlite3.connect(package / "work.sqlite3")) as connection:
        return str(connection.execute("SELECT title FROM work WHERE id=1").fetchone()[0])


def _versions(package: Path) -> list[tuple[str, str]]:
    return [(row["id"], row["source"]) for row in list_versions(package)]


def _raw_get(app: Any, headers: list[tuple[bytes, bytes]]) -> tuple[int, bytes]:
    """裸 ASGI 调一次 `GET /work`：TestClient 总会带 Host，没带 Host 的只能这样打。"""
    messages: list[dict[str, Any]] = []
    scope = {
        "type": "http", "asgi": {"version": "3.0"}, "http_version": "1.1", "method": "GET", "scheme": "http",
        "path": "/work", "raw_path": b"/work", "root_path": "", "query_string": b"", "headers": headers,
        "client": ("127.0.0.1", 50000), "server": ("127.0.0.1", 8000),
    }

    async def receive() -> dict[str, Any]:
        return {"type": "http.request", "body": b"", "more_body": False}

    async def send(message: dict[str, Any]) -> None:
        messages.append(message)

    asyncio.run(app(scope, receive, send))
    start = next(message for message in messages if message["type"] == "http.response.start")
    return start["status"], b"".join(message.get("body", b"") for message in messages if message["type"] == "http.response.body")


# ------------------------------------------------------------------------------------------------ Host


def test_a_foreign_host_reading_the_book_gets_400_and_none_of_the_book(seeded: Path) -> None:
    title = _title(seeded)
    response = TestClient(create_app(seeded)).get("/work", headers={"host": "attacker.example:8000"})
    assert response.status_code == 400
    assert response.json() == {"error": "untrusted_host"}
    assert title not in response.text


@pytest.mark.parametrize(
    "host",
    ["127.0.0.1.evil.com", "localhost.evil.com:5174", "evil.localhost", "x127.0.0.1:8000", "[::1].evil.com"],
    ids=["prefix-ip", "prefix-name", "suffix-name", "suffix-ip", "bracket-tail"],
)
def test_a_host_that_only_looks_like_loopback_is_refused(seeded: Path, host: str) -> None:
    response = TestClient(create_app(seeded)).get("/work", headers={"host": host})
    assert response.status_code == 400
    assert response.json() == {"error": "untrusted_host"}


def test_a_request_without_exactly_one_host_is_refused(seeded: Path) -> None:
    app = create_app(seeded)
    status, _ = _raw_get(app, [(b"host", GOOD_HOST.encode())])
    assert status == 200  # 这一套裸调本身打得通
    assert _raw_get(app, []) == (400, b'{"error":"untrusted_host"}')
    assert _raw_get(app, [(b"host", GOOD_HOST.encode()), (b"host", b"attacker.example")])[0] == 400


@pytest.mark.parametrize(
    "host", ["[::1]:8000", "[::1]", "127.0.0.1:8000", "localhost:5174"], ids=["ipv6-port", "ipv6", "ipv4", "localhost"],
)
def test_loopback_hosts_read_the_book_as_usual(seeded: Path, host: str) -> None:
    response = TestClient(create_app(seeded)).get("/work", headers={"host": host})
    assert response.status_code == 200
    assert response.json()["title"] == _title(seeded)


@pytest.fixture
def web_dir(tmp_path: Path) -> Path:
    root = tmp_path / "web"
    (root / "assets").mkdir(parents=True)
    (root / "index.html").write_text("<html>portable-page</html>", encoding="utf-8")
    (root / "assets" / "app.js").write_text("console.log('portable-asset')", encoding="utf-8")
    return root


@pytest.mark.parametrize("path", ["/", "/assets/app.js", "/some/page"], ids=["index", "asset", "fallback"])
def test_the_portable_static_pages_refuse_a_foreign_host(seeded: Path, web_dir: Path, path: str) -> None:
    client = TestClient(create_app(seeded, web_dir=web_dir))
    assert "portable" in client.get(path, headers={"host": "127.0.0.1:23571"}).text  # 同一个地址，本机来的照常
    response = client.get(path, headers={"host": "attacker.example:23571"})
    assert response.status_code == 400
    assert response.json() == {"error": "untrusted_host"}


def test_the_portable_api_prefix_refuses_a_foreign_host(seeded: Path, web_dir: Path) -> None:
    client = TestClient(create_app(seeded, web_dir=web_dir))
    assert client.get("/api/work", headers={"host": "127.0.0.1:23571"}).json()["title"] == _title(seeded)
    response = client.get("/api/work", headers={"host": "attacker.example:23571"})
    assert (response.status_code, response.json()) == (400, {"error": "untrusted_host"})


# ---------------------------------------------------------------------------------------------- Origin


@pytest.mark.parametrize(
    "origin",
    ["https://attacker.example", "null", "http://127.0.0.1.evil.com", "http://localhost.evil.com:5174",
     "http://evil.localhost:5174", "http://127.0.0.1:5174/path", "file://"],
    ids=["foreign", "null", "prefix-ip", "prefix-name", "suffix-name", "with-path", "file"],
)
def test_a_write_from_a_foreign_origin_gets_403_and_the_book_on_disk_is_unchanged(seeded: Path, origin: str) -> None:
    title, versions = _title(seeded), _versions(seeded)
    response = TestClient(create_app(seeded)).patch("/work", json={"title": "被换掉"}, headers={"host": GOOD_HOST, "origin": origin})
    assert response.status_code == 403
    assert response.json() == {"error": "untrusted_origin"}
    assert _title(seeded) == title
    assert _versions(seeded) == versions  # 依赖也没跑：连当天第一次改动前那一份都没打


def test_a_read_from_a_foreign_origin_is_refused_too(seeded: Path) -> None:
    """所有方法都查（CONTROL 定）：跨域的 CORS GET 会带 Origin；有的 GET 当场干活。"""
    response = TestClient(create_app(seeded)).get("/work", headers={"host": GOOD_HOST, "origin": "https://attacker.example"})
    assert (response.status_code, response.json()) == (403, {"error": "untrusted_origin"})
    assert _title(seeded) not in response.text


def test_a_foreign_origin_cannot_replace_the_open_book_through_the_package_import(seeded: Path, tmp_path: Path) -> None:
    other = tmp_path / "other.navelstar"
    seed_package(other)
    with closed_after(sqlite3.connect(other / "work.sqlite3")) as connection:
        connection.execute("UPDATE work SET title = '对方的书' WHERE id = 1")
        connection.commit()
    payload = TestClient(create_app(other)).get("/packages/export").content
    title, versions = _title(seeded), _versions(seeded)
    response = TestClient(create_app(seeded)).post(
        "/packages/import", content=payload,
        headers={"host": GOOD_HOST, "origin": "https://attacker.example", "content-type": "text/plain"},
    )
    assert (response.status_code, response.json()) == (403, {"error": "untrusted_origin"})
    assert _title(seeded) == title
    assert sorted(seeded.parent.glob(f"{seeded.name}_backup-*")) == []
    assert _versions(seeded) == versions  # 没有导入前的点，也没有当天第一次改动前那一份


def test_a_foreign_origin_cannot_stage_a_data_migration_import(seeded: Path) -> None:
    response = TestClient(create_app(seeded)).post(
        "/data-migration/import", content=b"PK\x03\x04 not really",
        headers={"host": GOOD_HOST, "origin": "https://attacker.example", "content-type": "text/plain"},
    )
    assert (response.status_code, response.json()) == (403, {"error": "untrusted_origin"})
    assert list(data_migration._staging_root().glob("migration-*")) == []


def test_a_foreign_origin_cannot_feed_the_word_extractor(seeded: Path) -> None:
    response = TestClient(create_app(seeded)).post(
        "/import/manuscript/extract", content=b"not a word file",
        headers={"host": GOOD_HOST, "origin": "https://attacker.example", "content-type": "text/plain"},
    )
    assert (response.status_code, response.json()) == (403, {"error": "untrusted_origin"})


# -------------------------------------------------------------------------------------- Sec-Fetch-Site


def test_a_cross_site_read_without_origin_is_refused(seeded: Path) -> None:
    """`<img src>`、no-cors 的 GET 不带 Origin，只带这个头。"""
    response = TestClient(create_app(seeded)).get("/work", headers={"host": GOOD_HOST, "sec-fetch-site": "cross-site"})
    assert (response.status_code, response.json()) == (403, {"error": "untrusted_origin"})
    assert _title(seeded) not in response.text


def test_a_cross_site_write_without_origin_is_refused_and_the_book_is_unchanged(seeded: Path) -> None:
    title, versions = _title(seeded), _versions(seeded)
    response = TestClient(create_app(seeded)).patch(
        "/work", json={"title": "被换掉"}, headers={"host": GOOD_HOST, "sec-fetch-site": "cross-site"},
    )
    assert (response.status_code, response.json()) == (403, {"error": "untrusted_origin"})
    assert _title(seeded) == title
    assert _versions(seeded) == versions


@pytest.mark.parametrize("site", ["same-origin", "same-site", "none", None])
def test_other_fetch_sites_read_as_usual(seeded: Path, site: str | None) -> None:
    headers = {"host": GOOD_HOST} | ({"sec-fetch-site": site} if site else {})
    response = TestClient(create_app(seeded)).get("/work", headers=headers)
    assert response.status_code == 200
    assert response.json()["title"] == _title(seeded)


# ------------------------------------------------------------------------------- 反面：照常写得进去


@pytest.mark.parametrize(
    ("origin", "site"),
    [("http://127.0.0.1:8000", "same-origin"), ("http://127.0.0.1:5174", "same-origin"), ("http://localhost:5174", "same-origin"),
     ("http://[::1]:5174", "same-origin"), (None, None)],
    ids=["same-origin", "vite-pair", "vite-localhost", "vite-ipv6", "no-origin"],
)
def test_loopback_origins_and_no_origin_still_write_and_read_back_the_new_value(seeded: Path, origin: str | None, site: str | None) -> None:
    """开发那一对：vite 反代 `changeOrigin: true`，到后端时 Host 是 `127.0.0.1:8000`、Origin 是 5174 那一头。"""
    headers = {"host": GOOD_HOST} | ({"origin": origin} if origin else {}) | ({"sec-fetch-site": site} if site else {})
    new_title = f"新标题 {origin}"
    client = TestClient(create_app(seeded))
    response = client.patch("/work", json={"title": new_title}, headers=headers)
    assert response.status_code == 200
    assert _title(seeded) == new_title
    assert client.get("/work", headers=headers).json()["title"] == new_title


# ------------------------------------------------------------------------------------------- 启动器探活


def test_the_launcher_probe_and_its_urllib_requests_get_through_on_a_real_socket(seeded: Path) -> None:
    """`launcher.answers` 状态码是什么都算答话，`test_launcher.py` 全绿分不出 400 和 200：真起一个服务、用它那个 opener
    （urllib 自己带的 Host 是 `127.0.0.1:端口`、不带 Origin）打，要的是 200 和书。"""
    sock = launcher.try_bind(0)
    assert sock is not None
    service = launcher.Service(create_app(seeded), sock)
    url = f"http://127.0.0.1:{sock.getsockname()[1]}/"
    service.start()
    try:
        launcher.wait_ready(url, service)
        with launcher._LOCAL.open(url + "work", timeout=10) as response:
            assert response.status == 200
            assert json.load(io.TextIOWrapper(response, encoding="utf-8"))["title"] == _title(seeded)
        with pytest.raises(urllib.error.HTTPError) as root:
            launcher._LOCAL.open(url, timeout=10)  # 没给前端产物：接口不认识的路，404 不是 400
        assert root.value.code == 404
    finally:
        service.stop()
