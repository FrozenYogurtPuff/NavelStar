"""11-03 延后的三条加固（EXP-BATCH46 第 5 条，单子 order-be-harden-1103）。

1. `?package=` 只收作品文件夹里的书和开着的那一本（`app.package_param_guard`）；别的回 409，拒之前什么都不建。
2. 读原始字节的三条上传要带 `X-NavelStar-Upload` 头（`page_key.RAW_UPLOADS`）：页面钥匙的 cookie 挡不住同一台机器上开在别的端口的网页。
3. 收 JSON 的写接口只认 `application/json`。这一条不是我们写的检查，是 FastAPI 的 `strict_content_type`（默认开）；这里逐条钉着，以后谁关了它、
   或者加了一条收字符串请求体的路由，这里会红。
"""

from __future__ import annotations

import inspect
import os
import re
import shutil
from pathlib import Path
from typing import Any

import pytest
from fastapi import FastAPI
from fastapi.routing import APIRoute
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.package_transfer import ExportChoice, export_package
from backend.page_key import COOKIE, DEV_ENV, HEADER, RAW_UPLOADS, UPLOAD_HEADER
from backend.routes.errors import PACKAGE_NOT_IN_WORKS_ROOT
from backend.storage import create_package

WRITE_METHODS = {"POST", "PUT", "PATCH", "DELETE"}
REFUSED = {"error": "package_not_in_works_root", "detail": PACKAGE_NOT_IN_WORKS_ROOT}


def _works() -> Path:
    """conftest 把作品文件夹指到这条测试自己的临时目录（`NAVELSTAR_WORKS_HOME`）。"""
    root = Path(os.environ["NAVELSTAR_WORKS_HOME"])
    root.mkdir(parents=True, exist_ok=True)
    return root


def _book(folder: Path, title: str) -> Path:
    """一本真书，交回书的文件夹（`create_package` 交回的是里面的 `work.sqlite3`）。"""
    package = folder / f"{title}.navelstar"
    create_package(package, {"title": title})
    return package


def _tree(root: Path) -> dict[str, tuple[int, int]]:
    """一个文件夹底下的全部东西：相对路径 → (大小, 修改时间纳秒)；文件夹大小记 -1。多一个、少一个、哪个被改过都看得出来。"""
    return {
        str(path.relative_to(root)): (-1 if path.is_dir() else path.stat().st_size, path.stat().st_mtime_ns)
        for path in sorted(root.rglob("*"))
    }


def _concrete(path: str) -> str:
    return re.sub(r"\{[^}]+\}", "x", path)


def _routes(app: FastAPI) -> list[APIRoute]:
    return [route for route in app.routes if isinstance(route, APIRoute)]


def _taking_package(app: FastAPI) -> list[tuple[str, str]]:
    """声明了 `?package=` 的每一条（方法, 路径）。"""
    return [
        (method, route.path)
        for route in _routes(app)
        if any(param.name == "package" for param in route.dependant.query_params)
        for method in sorted(set(route.methods or ()) - {"HEAD"})
    ]


def _title(client: TestClient, package: Path | None = None) -> str:
    response = client.get("/work", params={} if package is None else {"package": str(package)})
    assert response.status_code == 200, response.text
    return str(response.json()["title"])


# ── 1. ?package= ─────────────────────────────────────────────────────────────


def test_every_route_that_takes_a_package_refuses_one_outside_the_works_folder_and_creates_nothing(tmp_path: Path) -> None:
    """作品文件夹外面的一本真书、一个不存在的路径：每一条带 `?package=` 的路由（读的、写的、协作的、历史的）都回 409，那本书一个文件都没多、没改，
    不存在的路径还是不存在（读接口不在那里建协作库，写接口不在那里打「当天第一次改动前」的点）。"""
    shelf = _book(_works(), "书架上的")
    outside = tmp_path / "别处"
    elsewhere = _book(outside, "别处的")
    missing = outside / "没有的" / "不存在.navelstar"
    before = _tree(outside)
    app = create_app(default_package=shelf)
    client = TestClient(app)
    routes = _taking_package(app)
    assert len(routes) > 150  # c6927b3 上清点是 177 条（155 个路径）；少一大截说明上面那个筛法不灵了，不是路由少了
    wrong: list[tuple[str, str, str, int]] = []
    for method, path in routes:
        for given in (elsewhere, missing):
            response = client.request(method, _concrete(path), params={"package": str(given)})
            if response.status_code != 409 or response.json() != REFUSED:
                wrong.append((method, path, given.name, response.status_code))
    assert wrong == []
    assert _tree(outside) == before
    assert not missing.parent.exists()
    assert _title(client) == "书架上的"


def test_a_book_in_the_works_folder_and_the_open_one_are_still_taken_however_the_path_is_written(tmp_path: Path) -> None:
    """收的两种：作品文件夹里已有的书；开着的那一本（启动时指定的，可以在作品文件夹外面）。同一本换个写法（`..`、末尾斜杠）照认；空的当没带。"""
    works = _works()
    shelf = _book(works, "书架上的")
    started = _book(tmp_path / "启动时指定", "指定的")
    client = TestClient(create_app(default_package=started))
    assert _title(client, started) == "指定的"
    assert _title(client, shelf) == "书架上的"
    assert client.get("/work", params={"package": f"{works}/../{works.name}/书架上的.navelstar/"}).json()["title"] == "书架上的"
    assert client.get("/work?package=").json()["title"] == "指定的"
    assert client.patch("/work", params={"package": str(shelf)}, json={"title": "改过名"}).status_code == 200
    assert _title(client, shelf) == "改过名"


def test_once_another_book_is_opened_the_one_given_at_startup_is_refused(tmp_path: Path) -> None:
    """「开着的那一本」跟着切书走：切到作品文件夹里的另一本以后，启动时指定的那本（在作品文件夹外面）就不收了。"""
    _book(_works(), "书架上的")
    started = _book(tmp_path / "启动时指定", "指定的")
    client = TestClient(create_app(default_package=started))
    assert _title(client, started) == "指定的"
    assert client.post("/packages/select", json={"name": "书架上的.navelstar"}).status_code == 200
    refused = client.get("/work", params={"package": str(started)})
    assert (refused.status_code, refused.json()) == (409, REFUSED)


def test_a_package_folder_that_is_not_a_book_on_the_shelf_or_sits_one_level_down_is_refused(tmp_path: Path) -> None:
    """只认书单上那几本（`storage.package_names`：作品文件夹里直接的、以 `.navelstar` 结尾的文件夹）：还没建的、作品文件夹的子文件夹里的、
    名字不对的都不收，也都不建。"""
    works = _works()
    shelf = _book(works, "书架上的")
    nested = _book(works / "子文件夹", "藏着的")
    odd = works / "不是书"
    odd.mkdir()
    client = TestClient(create_app(default_package=shelf))
    before = _tree(works)
    for given in (works / "还没建.navelstar", nested, odd, works, works.parent / "works.navelstar"):
        response = client.put("/chapters/x/text", params={"package": str(given)}, json={"text": "字"})
        assert (response.status_code, response.json()) == (409, REFUSED), given
    assert _tree(works) == before


def test_when_the_same_parameter_is_given_twice_both_have_to_pass(tmp_path: Path) -> None:
    """`?package=书架上的&package=别处的`：FastAPI 取最后一个，`history_write_guard` 也取一个；两个都得过，哪个顺序都拒。"""
    shelf = _book(_works(), "书架上的")
    elsewhere = _book(tmp_path / "别处", "别处的")
    client = TestClient(create_app(default_package=shelf))
    for pair in ((shelf, elsewhere), (elsewhere, shelf)):
        response = client.get("/work", params=[("package", str(pair[0])), ("package", str(pair[1]))])
        assert (response.status_code, response.json()) == (409, REFUSED)


# ── 2. 读原始字节的上传要带自定义头 ─────────────────────────────────────────────


def test_every_write_route_that_reads_raw_bytes_is_on_the_upload_list() -> None:
    """名单（`RAW_UPLOADS`）对着路由表查：不收 JSON 请求体、自己读 `request.stream()` / `request.body()` / `request.form()` 的写接口一条不漏，
    名单上也没有多出来的。"""
    raw = {
        route.path
        for route in _routes(create_app())
        if set(route.methods or ()) & WRITE_METHODS
        and route.body_field is None
        and any(read in inspect.getsource(route.endpoint) for read in ("request.stream()", "request.body()", "request.form()"))
    }
    assert raw == set(RAW_UPLOADS) == {"/packages/import", "/data-migration/import", "/import/manuscript/extract"}


def _bare_with_page_key(client: TestClient) -> dict[str, str]:
    """不让 conftest 自动加头（`bare`），自己只带开发钥匙：页面钥匙那一道过得去，上传那个头没带。"""
    client.bare = True  # type: ignore[attr-defined]
    return {HEADER.decode("latin-1"): os.environ[DEV_ENV]}


def test_the_three_raw_uploads_without_the_upload_header_are_refused_before_anything_is_touched(tmp_path: Path) -> None:
    """带着页面钥匙、没带 `X-NavelStar-Upload`：三条都 403 `upload_header`，作品文件夹里一个文件都没动（导入前的点也没打）。带上那个头就进得了路由
    （各回各的：坏的 zip、认不出的 Word），不再是 403。"""
    works = _works()
    book = _book(works, "书")
    client = TestClient(create_app(default_package=book))
    key_only = _bare_with_page_key(client)
    before = _tree(works)
    for path in sorted(RAW_UPLOADS):
        for content_type in ("text/plain", "application/zip", None):
            headers = key_only if content_type is None else {**key_only, "Content-Type": content_type}
            response = client.post(path, content=b"PK\x03\x04 not really a zip", headers=headers)
            assert response.status_code == 403, (path, content_type, response.text)
            assert response.json()["error"] == "upload_header"
    assert _tree(works) == before
    for path in sorted(RAW_UPLOADS):
        response = client.post(path, content=b"not a zip", headers={**key_only, UPLOAD_HEADER.decode("latin-1"): "1"})
        assert response.status_code != 403, (path, response.text)


def test_a_page_on_another_local_port_that_holds_the_page_cookie_cannot_replace_the_book_without_the_header(tmp_path: Path) -> None:
    """同一台机器上开在别的端口的网页：浏览器认它和这里是同一个站点，页面钥匙的 cookie 照带，Origin 是本机——前两道（`LoopbackOnly`、页面钥匙）都过。
    它发不了自定义头（要预检），所以只差这一道：没带就 403、书还是原来那本；同一个请求带上这个头就真换掉了（证明挡下它的确实是这个头）。"""
    from backend.settings import page_key

    works = _works()
    book = _book(works, "原来的书")
    other = export_package(_book(tmp_path / "别处", "换进来的书"), ExportChoice(history=False))
    payload = other.read_bytes()
    other.unlink()
    client = TestClient(create_app(default_package=book))
    client.bare = True  # type: ignore[attr-defined]
    like_that_page = {
        "Cookie": f"{COOKIE}={page_key()}",
        "Origin": "http://127.0.0.1:3000",
        "Sec-Fetch-Site": "same-site",
        "Content-Type": "text/plain",
    }
    refused = client.post("/packages/import", content=payload, headers=like_that_page)
    assert (refused.status_code, refused.json()["error"]) == (403, "upload_header")
    assert _title(client) == "原来的书"
    taken = client.post("/packages/import", content=payload, headers={**like_that_page, UPLOAD_HEADER.decode("latin-1"): "1"})
    assert taken.status_code == 200, taken.text
    assert _title(client) == "换进来的书"


# ── 3. 收 JSON 的写接口只认 application/json（FastAPI 自己挡的，钉住它） ──────────────


def _json_write_routes(app: FastAPI) -> list[tuple[str, str]]:
    return [
        (method, route.path)
        for route in _routes(app)
        if route.body_field is not None
        for method in sorted(set(route.methods or ()) & WRITE_METHODS)
    ]


@pytest.mark.parametrize("content_type", [None, "text/plain", "application/x-www-form-urlencoded", "multipart/form-data; boundary=x"])
def test_json_write_routes_do_not_read_a_body_sent_as_anything_but_application_json(content_type: str | None) -> None:
    """这几种 Content-Type（包括不带）是浏览器不用预检就能跨源发的。收 JSON 的每一条写接口：请求体整个不当 JSON 读，校验在「整个请求体」那一格
    （`loc == ["body"]`）就拒了，进不了路由。要是被当成 JSON 读了，`{}` 会报到具体哪一格缺了（`["body", "title"]` 那种）或者干脆过了。"""
    app = create_app()
    client = TestClient(app)
    routes = _json_write_routes(app)
    assert len(routes) > 90  # c6927b3 上清点是 98 条
    headers: dict[str, Any] = {} if content_type is None else {"Content-Type": content_type}
    wrong: list[tuple[str, str, int, Any]] = []
    for method, path in routes:
        response = client.request(method, _concrete(path), content=b"{}", headers=headers)
        detail = response.json().get("detail") if response.status_code == 422 else None
        whole_body = isinstance(detail, list) and any(error.get("loc") == ["body"] for error in detail)
        if not whole_body:
            wrong.append((method, path, response.status_code, detail))
    assert wrong == []


def test_a_json_write_sent_as_application_json_needs_no_upload_header() -> None:
    """反过来核一下：收 JSON 的写接口带对了 `application/json` 照常进得去，不用上传那个头（`application/json` 本身跨源就要预检）。拿改书名那一条看。"""
    works = _works()
    book = _book(works, "书")
    client = TestClient(create_app(default_package=book))
    assert client.patch("/work", json={"title": "改过"}).status_code == 200
    assert _title(client) == "改过"


def test_moving_a_book_copy_outside_and_back_in_follows_the_shelf(tmp_path: Path) -> None:
    """同一份书挪到作品文件夹外面就不收、挪回来又收：判的是「现在在不在书单上」，不是进程里记过什么。"""
    works = _works()
    shelf = _book(works, "书架上的")
    roaming = _book(works, "挪来挪去")
    client = TestClient(create_app(default_package=shelf))
    assert _title(client, roaming) == "挪来挪去"
    away = tmp_path / "挪走" / roaming.name
    away.parent.mkdir()
    shutil.move(str(roaming), str(away))
    response = client.get("/work", params={"package": str(away)})
    assert (response.status_code, response.json()) == (409, REFUSED)
    response = client.get("/work", params={"package": str(roaming)})
    assert (response.status_code, response.json()) == (409, REFUSED)
    shutil.move(str(away), str(roaming))
    assert _title(client, roaming) == "挪来挪去"

