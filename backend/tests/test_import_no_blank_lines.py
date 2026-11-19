"""导入以后段与段之间不留空行（作者 11-19：「现在文本导入后有时候会手动在两段中添加空行，不要这样做；取而代之地，在文本设置中可以勾选（段落间显示空行）
代替」；单子 order-1119-layout-text E）。~~连续空行压成一个、留着一个空行~~。

都走真路由：拆章预览（`POST /import/manuscript/preview`）、Word 读成字（`POST /import/manuscript/extract`）、真导入（`POST /import/manuscript`），
导进去以后从 `GET /work` 读回正文。每一份都比：
- 正文里没有空行，每一行一段，就是期望那几段，一段不多、一段不少；
- 章名、预览里的第一行、字数，预览和导进去的一样，字数和原稿那一块一样（字数本来就不算空白）；
- 原稿里确实有空行（不然「没有空行」是白测）。

Word 两份是 LibreOffice 生成的真文档（`fixtures/word/blank.docx` / `blank.doc`，`make_fixtures.py blank`），另有一份当场拼的 docx。
已经导进书里的不动（作者 11-19 选「不动已有的书」）：这里只管导入那一下。
"""
from __future__ import annotations

from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.storage import create_package
from backend.text_metrics import manuscript_character_count

from .test_word_import import _docx

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "word"
FULL = "　"  # 全角空格
NBSP = chr(0xA0)
ZERO_WIDTH = chr(0x200B)

# 名字 → （原稿，每一章的期望：章名、那几段）。没有章名的那一份拆成一章，章名是文件名去掉扩展名。
TXT_CASES: dict[str, tuple[str, list[tuple[str, list[str]]]]] = {
    "段间空一行": (
        "第一章 入司\n第一段，雨还没停。\n\n第二段，沈砚出门。\n\n第三段，巡夜司的灯笼。\n\n第二章 点卯\n\n第四段，巷口那块石碑。\n\n第五段。\n",
        [("入司", ["第一段，雨还没停。", "第二段，沈砚出门。", "第三段，巡夜司的灯笼。"]), ("点卯", ["第四段，巷口那块石碑。", "第五段。"])],
    ),
    "段间空两行": (
        "第一章 入司\n\n\n第一段，雨还没停。\n\n\n第二段，沈砚出门。\n\n\n\n第二章 点卯\n\n\n第三段，巡夜司的灯笼。\n\n\n",
        [("入司", ["第一段，雨还没停。", "第二段，沈砚出门。"]), ("点卯", ["第三段，巡夜司的灯笼。"])],
    ),
    "全角空格行": (
        (f"第一章 入司\n{FULL * 2}第一段，雨还没停。\n{FULL * 2}\n{FULL * 2}第二段，沈砚出门。\n{FULL} \t{FULL}\n"
         f"第二章 点卯\n{FULL * 2}第三段，巡夜司的灯笼。\n{NBSP}{NBSP}\n{FULL}{ZERO_WIDTH}\n{FULL * 2}第四段。\n"),
        [("入司", ["第一段，雨还没停。", "第二段，沈砚出门。"]), ("点卯", ["第三段，巡夜司的灯笼。", "第四段。"])],
    ),
    "只有一段": (
        f"\n\n{FULL * 2}只有这一段，没有章名。\n\n\n",
        [("只有一段", ["只有这一段，没有章名。"])],
    ),
    "Windows 换行": (
        "第一章 入司\r\n第一段，雨还没停。\r\n\r\n第二段，沈砚出门。\r\n\r\n\r\n第三段。\r\n",
        [("入司", ["第一段，雨还没停。", "第二段，沈砚出门。", "第三段。"])],
    ),
}
# 段中的空白照留，行首行尾的空格、全角空格照旧去掉（改之前就是这样）。
INNER = ("第一章 入司\n　　他说：「走。」　她没动。\n\n第二段\t中间有制表符。\n", [("入司", ["他说：「走。」　她没动。", "第二段\t中间有制表符。"])])
# 两份真文档（LibreOffice 生成）的期望：段落见 `make_fixtures.BLANK_PARAGRAPHS`。
WORD_EXPECTED = [("入司", ["第一段，雨还没停。", "第二段，沈砚出门。", "第三段，巡夜司的灯笼。", "第四段，巷口那块石碑。"]), ("点卯", ["只有这一段。"])]


@pytest.fixture
def client(tmp_path: Path) -> TestClient:
    package = tmp_path / "导入.navelstar"
    create_package(package)
    return TestClient(create_app(package))


def _has_blank_line(text: str) -> bool:
    lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    return any(not line.strip(ZERO_WIDTH).strip() for line in lines[1:-1])


def _blocks(text: str, titles: list[str]) -> list[str]:
    """原稿里每一章那一块（章名那一行之后到下一章章名之前），按章名那一行切；没有章名的那一份是全文。"""
    lines = text.replace("\r\n", "\n").replace("\r", "\n").split("\n")
    heads = [index for index, line in enumerate(lines) if any(line.startswith("第") and line.endswith(title) for title in titles)]
    if not heads:
        return [text]
    return ["\n".join(lines[start + 1: end]) for start, end in zip(heads, [*heads[1:], len(lines)], strict=True)]


def _import_and_check(client: TestClient, text: str, filename: str, expected: list[tuple[str, list[str]]]) -> None:
    preview = client.post("/import/manuscript/preview", json={"text": text, "filename": filename})
    assert preview.status_code == 200, preview.text
    shown = preview.json()["chapters"]
    titles = [title for title, _ in expected]
    assert [one["title"] for one in shown] == titles
    imported = client.post("/import/manuscript", json={"text": text, "filename": filename})
    assert imported.status_code == 200, imported.text
    assert imported.json()["chapters"] == len(expected)
    chapters = client.get("/work").json()["chapters"]
    assert [one["title"] for one in chapters] == titles
    for one, (title, paragraphs), block, preview_one in zip(chapters, expected, _blocks(text, titles), shown, strict=True):
        body = one["text"]
        assert body.split("\n") == paragraphs, (title, body)
        assert all(line.strip(ZERO_WIDTH).strip() for line in body.split("\n")), (title, body)
        assert preview_one["firstLine"] == paragraphs[0]
        assert preview_one["wordCount"] == manuscript_character_count(body) == manuscript_character_count(block.replace(ZERO_WIDTH, "")), title


@pytest.mark.parametrize("name", list(TXT_CASES))
def test_a_txt_imports_with_no_blank_line_between_paragraphs(client: TestClient, name: str) -> None:
    """段间空一行、空两行、只有全角空格（加不换行空格、零宽空格）的行、只有一段（没有章名）、Windows 换行：预览、导进去以后正文里都没有空行，每段一行；
    章名、第一行、字数照旧（刀：还留一个空行 → 前三份、Windows 换行那一份红）。"""
    text, expected = TXT_CASES[name]
    assert _has_blank_line(text)
    _import_and_check(client, text, f"{name}.txt", expected)


def test_spaces_inside_a_paragraph_stay(client: TestClient) -> None:
    """去的只是整行空白：段中的全角空格、制表符照留，行首的全角空格照旧去掉。"""
    text, expected = INNER
    _import_and_check(client, text, "段中空白.txt", expected)


def _extract(client: TestClient, data: bytes, filename: str) -> dict[str, Any]:
    response = client.post("/import/manuscript/extract", params={"filename": filename}, content=data)
    assert response.status_code == 200, response.text
    return dict(response.json())


@pytest.mark.parametrize(("source", "fmt"), [("blank.docx", "docx"), ("blank.doc", "doc")])
def test_a_word_document_with_empty_paragraphs_imports_with_no_blank_line(client: TestClient, source: str, fmt: str) -> None:
    """LibreOffice 生成的真文档：段与段之间夹着一个、两个空段落，还有一段只有全角空格。读出来的字里有空行（一段一行，空段落就是空行），导进去没有。"""
    got = _extract(client, (FIXTURES / source).read_bytes(), source)
    assert got["format"] == fmt
    assert _has_blank_line(got["text"]) and f"\n{FULL * 2}\n" in got["text"]
    _import_and_check(client, got["text"], source, WORD_EXPECTED)


def test_a_docx_with_empty_and_space_only_paragraphs_imports_with_no_blank_line(client: TestClient) -> None:
    """当场拼的 docx：空段落（`<w:p/>`）、只有一个空 run 的段落、只有全角空格的段落、段内换行（`w:br`）后面空着的那一行。"""
    def p(text: str | None) -> str:
        return "<w:p/>" if text is None else f"<w:p><w:r><w:t xml:space=\"preserve\">{text}</w:t></w:r></w:p>"

    body = "".join([
        p("第一章 入司"), p(None), p("第一段，雨还没停。"), "<w:p><w:r><w:t></w:t></w:r></w:p>", p(None),
        p("第二段，沈砚出门。"), p(FULL * 3), "<w:p><w:r><w:t>第三段。</w:t><w:br/></w:r></w:p>", p(None), p("第四段。"),
    ])
    got = _extract(client, _docx(body), "拼的.docx")
    assert _has_blank_line(got["text"])
    _import_and_check(client, got["text"], "拼的.docx", [("入司", ["第一段，雨还没停。", "第二段，沈砚出门。", "第三段。", "第四段。"])])
