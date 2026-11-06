"""TXT 导入以后章的先后和预览一样（单子 order-be-txt 二，EXP-BATCH3 单 8 · T2；作者 11-06 定 TXT PLAN「甲甲甲」）。

全书的次序是先按卷的先后、每卷里按章的先后，「未分卷」那一组永远排最后（不动）。~~第一卷之前的章存成不分卷~~：预览里第一个的楔子导进去成了
全书最后一章；~~书里原有的章都在「未分卷」、再导一份带卷的稿子照旧建卷~~：新卷排到原有的章前面，和按钮「把这 N 章接在现有的 M 章后面」相反。

现在：第一卷之前的章放进这一次导进来的第一卷最前面；书里已有「未分卷」的章时这一次不建卷、章接在它们后面，预览回包说哪几卷没建
（`skippedVolumes`）。判据：两种情形导入后 `GET /work` 的顺序 = 预览画出来的顺序 / 按钮说的顺序。

「预览画出来的顺序」照前端 `txtImport.ts` 的 `previewRows`：没有卷的章画在最前、再一卷一卷画。比的是（卷名, 章名）一对一对，不只是章名。
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

from fastapi.testclient import TestClient

from backend.app import create_app
from backend.storage import create_package

PROLOGUE_FIRST = (
    "楔子\n那一夜，长街尽头起了火。\n"
    "第一卷 风起\n"
    "第一章 入司\n林七第一次走进巡夜司。\n"
    "第二章 点卯\n点卯的鼓声响了三遍。\n"
    "第二卷 云涌\n"
    "第三章 夜奔\n城门在身后合上。"
)
OLD_LOOSE = "第一章 旧一\n旧正文一。\n第二章 旧二\n旧正文二。"
NEW_WITH_VOLUME = "第一卷 新卷\n第三章 新三\n新正文三。\n第四章 新四\n新正文四。"


def _book(tmp_path: Path, volumes: list[dict[str, Any]] | None = None, chapters: list[dict[str, Any]] | None = None) -> TestClient:
    package = tmp_path / "书.navelstar"
    create_package(package, {
        "title": "书", "volumes": volumes or [], "chapters": chapters or [], "timeNodes": [], "lines": [], "nodes": [],
        "concepts": [], "relations": [], "materials": [],
    })
    return TestClient(create_app(package))


def _preview(client: TestClient, text: str) -> dict[str, Any]:
    answer = client.post("/import/manuscript/preview", json={"text": text, "overrides": {}})
    assert answer.status_code == 200, answer.text
    return dict(answer.json())


def _drawn(preview: dict[str, Any]) -> list[tuple[str | None, str]]:
    """前端 `previewRows` 画出来的章的先后，带它画在哪一卷下面。"""
    titles = [str(volume["title"]) for volume in preview["volumes"]]
    rows: list[tuple[str | None, str]] = [(None, str(chapter["title"])) for chapter in preview["chapters"] if chapter.get("volumeIndex") is None]
    for index, volume in enumerate(titles):
        rows += [(volume, str(chapter["title"])) for chapter in preview["chapters"] if chapter.get("volumeIndex") == index]
    return rows


def _book_order(client: TestClient) -> list[tuple[str | None, str]]:
    work = client.get("/work").json()
    volumes = {volume["id"]: volume["title"] for volume in work["volumes"]}
    return [(volumes.get(chapter["volumeId"]), chapter["title"]) for chapter in work["chapters"]]


def _import(client: TestClient, text: str) -> dict[str, Any]:
    answer = client.post("/import/manuscript", json={"text": text, "overrides": {}})
    assert answer.status_code == 200, answer.text
    return dict(answer.json())


def test_a_prologue_before_the_first_volume_lands_where_the_preview_drew_it(tmp_path: Path) -> None:
    client = _book(tmp_path)
    preview = _preview(client, PROLOGUE_FIRST)
    drawn = _drawn(preview)
    assert drawn == [("风起", "楔子"), ("风起", "入司"), ("风起", "点卯"), ("云涌", "夜奔")]
    assert preview["skippedVolumes"] == []
    assert _import(client, PROLOGUE_FIRST) == {"revision": 1, "volumes": 2, "chapters": 4}
    # 变异点：导入照旧把第一卷之前的章存成不分卷——楔子跑到全书最后（「未分卷」那一组）。
    assert _book_order(client) == drawn


def test_appending_a_manuscript_with_volumes_to_a_book_of_loose_chapters_lands_after_them(tmp_path: Path) -> None:
    client = _book(tmp_path)
    _import(client, OLD_LOOSE)
    existing = _book_order(client)
    assert existing == [(None, "旧一"), (None, "旧二")]
    preview = _preview(client, NEW_WITH_VOLUME)
    # 这一次不建卷：树里不画卷那一行，回包说哪一卷没建（预览上那一句照它说）。
    assert preview["volumes"] == [] and preview["skippedVolumes"] == [{"line": 1, "title": "新卷"}]
    drawn = _drawn(preview)
    assert drawn == [(None, "新三"), (None, "新四")]
    assert _import(client, NEW_WITH_VOLUME)["volumes"] == 0
    # 按钮说「把这 2 章接在现有的 2 章后面」。变异点：照旧建卷，新卷排到原有的「未分卷」前面。
    assert _book_order(client) == existing + drawn


def test_a_book_with_volumes_and_loose_chapters_also_takes_the_new_chapters_after_the_loose_ones(tmp_path: Path) -> None:
    client = _book(
        tmp_path,
        volumes=[{"id": "v1", "title": "旧卷", "position": 0, "outline": ""}],
        chapters=[
            {"id": "c1", "volumeId": "v1", "position": 0, "title": "卷里一", "text": "正文。"},
            {"id": "c2", "volumeId": None, "position": 0, "title": "散章", "text": "正文。"},
        ],
    )
    existing = _book_order(client)
    assert existing == [("旧卷", "卷里一"), (None, "散章")]
    preview = _preview(client, NEW_WITH_VOLUME)
    assert preview["volumes"] == [] and [one["title"] for one in preview["skippedVolumes"]] == ["新卷"]
    _import(client, NEW_WITH_VOLUME)
    assert _book_order(client) == existing + _drawn(preview)


def test_a_book_with_only_volumes_takes_the_prologue_inside_the_first_new_volume_after_the_old_ones(tmp_path: Path) -> None:
    client = _book(
        tmp_path,
        volumes=[{"id": "v1", "title": "旧卷", "position": 0, "outline": ""}],
        chapters=[{"id": "c1", "volumeId": "v1", "position": 0, "title": "卷里一", "text": "正文。"}],
    )
    existing = _book_order(client)
    preview = _preview(client, PROLOGUE_FIRST)
    assert preview["skippedVolumes"] == []
    _import(client, PROLOGUE_FIRST)
    assert _book_order(client) == existing + _drawn(preview)
    assert _book_order(client)[1] == ("风起", "楔子")


def test_a_manuscript_without_volumes_still_goes_after_everything_unchanged(tmp_path: Path) -> None:
    client = _book(
        tmp_path,
        volumes=[{"id": "v1", "title": "旧卷", "position": 0, "outline": ""}],
        chapters=[{"id": "c1", "volumeId": "v1", "position": 0, "title": "卷里一", "text": "正文。"}],
    )
    existing = _book_order(client)
    preview = _preview(client, OLD_LOOSE)
    assert preview["volumes"] == [] and preview["skippedVolumes"] == []
    _import(client, OLD_LOOSE)
    assert _book_order(client) == existing + _drawn(preview) == [("旧卷", "卷里一"), (None, "旧一"), (None, "旧二")]
