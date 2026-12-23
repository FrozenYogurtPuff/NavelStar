"""「导出整书」的小框（EXPORTUSE 第 1 节）：格式 TXT / Word、范围整本 / 选卷 / 一段章、一个文件 / 每章一个。

判据：缺省那一种和原来逐字节相同；Word 用「导入」读回来卷、章、段落、正文逐项相同；macOS 的 `textutil` 打得开；只出书名、卷名、章名、正文。
"""
from __future__ import annotations

import io
import random
import shutil
import subprocess
import sys
import xml.etree.ElementTree as ET
import zipfile
from collections.abc import Mapping
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from backend.app import create_app
from backend.manuscript_export import export_manuscript, export_manuscript_text, safe_name
from backend.storage import create_package
from backend.txt_import import split_manuscript
from backend.word_import import extract_word_text

W = "{http://schemas.openxmlformats.org/wordprocessingml/2006/main}"


def _old_export_manuscript_text(work: Mapping[str, Any]) -> str:
    """6881fa2 的 `export_manuscript_text` 原样抄来当对照：缺省那一种要和它逐字节相同。"""

    def _newlines(value: str) -> str:
        return value.replace("\r\n", "\n").replace("\r", "\n")

    volumes = sorted(work.get("volumes", []), key=lambda item: item.get("position", 0))
    chapters = list(work.get("chapters", []))
    known_volume_ids = {volume.get("id") for volume in volumes}
    by_volume: dict[str, list[Mapping[str, Any]]] = {volume["id"]: [] for volume in volumes}
    unowned: list[Mapping[str, Any]] = []
    for chapter in chapters:
        volume_id = chapter.get("volumeId")
        if volume_id in known_volume_ids:
            by_volume[volume_id].append(chapter)
        else:
            unowned.append(chapter)
    blocks = [_newlines(str(work.get("title", "")))]
    chapter_index = 0

    def add_chapter(chapter: Mapping[str, Any]) -> None:
        nonlocal chapter_index
        number = f"第{chapter_index + 1}章"
        chapter_index += 1
        title = _newlines(str(chapter.get("title", "")))
        blocks.append(f"{number} {title}" if title else number)
        text = _newlines(str(chapter.get("text", "")))
        if text:
            blocks.append(text)

    for volume_index, volume in enumerate(volumes):
        volume_number = f"第{volume_index + 1}卷"
        volume_title = _newlines(str(volume.get("title", "")))
        blocks.append(f"{volume_number} {volume_title}" if volume_title else volume_number)
        for chapter in sorted(by_volume[volume["id"]], key=lambda item: item.get("position", 0)):
            add_chapter(chapter)
    for chapter in sorted(unowned, key=lambda item: item.get("position", 0)):
        add_chapter(chapter)
    return "\n\n".join(blocks) + "\n"


def _seed(title: str = "巡夜录") -> dict[str, Any]:
    return {
        "title": title,
        "volumes": [
            {"id": "v2", "position": 1, "title": "下卷", "outline": "卷纲不出"},
            {"id": "v1", "position": 0, "title": "上卷", "outline": "卷纲也不出"},
            {"id": "v3", "position": 2, "title": "", "outline": ""},
        ],
        "chapters": [
            {"id": "c2", "volumeId": "v1", "position": 1, "title": "名册", "text": "乙段一\n乙段二", "outline": "章纲乙"},
            {"id": "c1", "volumeId": "v1", "position": 0, "title": "入司", "text": "甲段一\n甲段二", "outline": "章纲甲"},
            {"id": "c3", "volumeId": "v2", "position": 0, "title": "夜巡", "text": "丙段", "outline": "章纲丙"},
            {"id": "c4", "volumeId": "v2", "position": 1, "title": "", "text": "丁段", "outline": "章纲丁"},
            {"id": "c5", "volumeId": "v3", "position": 0, "title": "空章", "text": "", "outline": "章纲戊"},
            {"id": "c6", "volumeId": None, "position": 0, "title": "番外", "text": "己段", "outline": "章纲己"},
        ],
        "timeNodes": [], "lines": [], "nodes": [], "concepts": [], "relations": [], "materials": [],
    }


def _client(tmp_path: Path, seed: dict[str, Any]) -> TestClient:
    package = tmp_path / "book.navelstar"
    create_package(package, seed)
    return TestClient(create_app(package))


def _random_work(rng: random.Random) -> dict[str, Any]:
    alphabet = "甲乙丙丁　 <&>\"'😀\t\r\nab第章卷1"
    def text(limit: int) -> str:
        return "".join(rng.choice(alphabet) for _ in range(rng.randint(0, limit)))
    volumes = [{"id": f"v{i}", "position": rng.randint(0, 9), "title": text(6)} for i in range(rng.randint(0, 4))]
    chapters = [
        {"id": f"c{i}", "volumeId": rng.choice([*(v["id"] for v in volumes), None, "missing"]),
         "position": rng.randint(0, 9), "title": text(8), "text": text(40), "outline": "不出"}
        for i in range(rng.randint(0, 12))
    ]
    return {"title": text(8), "volumes": volumes, "chapters": chapters}


# ---------------------------------------------------------------------------
# 缺省那一种逐字节不变
# ---------------------------------------------------------------------------


def test_default_text_export_matches_the_old_renderer_byte_for_byte() -> None:
    rng = random.Random(20261223)
    for _ in range(300):
        work = _random_work(rng)
        assert export_manuscript_text(work) == _old_export_manuscript_text(work)
        artifact = export_manuscript(work)
        assert artifact.content == _old_export_manuscript_text(work).encode("utf-8")


def test_default_route_is_unchanged_with_and_without_spelled_out_defaults(tmp_path: Path) -> None:
    seed = _seed()
    with _client(tmp_path, seed) as client:
        bare = client.get("/export/manuscript")
        spelled = client.get("/export/manuscript", params={"format": "txt", "files": "one", "scope": "all"})
        work = client.get("/work").json()
    expected = _old_export_manuscript_text(work).encode("utf-8")
    for response in (bare, spelled):
        assert response.status_code == 200
        assert response.content == expected
        assert response.headers["content-type"] == "text/plain; charset=utf-8"
        assert response.headers["content-disposition"] == (
            "attachment; filename=\"manuscript.txt\"; filename*=UTF-8''%E5%B7%A1%E5%A4%9C%E5%BD%95.txt"
        )
        assert response.headers["cache-control"] == "no-store"


# ---------------------------------------------------------------------------
# Word
# ---------------------------------------------------------------------------


def _docx_paragraphs(data: bytes) -> list[tuple[str | None, str]]:
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        root = ET.fromstring(archive.read("word/document.xml"))
    out: list[tuple[str | None, str]] = []
    for paragraph in root.iter(f"{W}p"):
        style = paragraph.find(f"{W}pPr/{W}pStyle")
        text = "".join(
            (node.text or "") if node.tag == f"{W}t" else "\t" for node in paragraph.iter() if node.tag in (f"{W}t", f"{W}tab")
        )
        out.append((style.get(f"{W}val") if style is not None else None, text))
    return out


def test_docx_uses_word_heading_styles_with_outline_levels_and_two_character_indent() -> None:
    artifact = export_manuscript(_seed(), "docx")
    assert artifact.filename == "巡夜录.docx"
    assert artifact.media_type == "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    paragraphs = _docx_paragraphs(artifact.content)
    assert paragraphs == [
        ("Title", "巡夜录"),
        ("Heading1", "第1卷 上卷"), ("Heading2", "第1章 入司"), (None, "甲段一"), (None, "甲段二"),
        ("Heading2", "第2章 名册"), (None, "乙段一"), (None, "乙段二"),
        ("Heading1", "第2卷 下卷"), ("Heading2", "第3章 夜巡"), (None, "丙段"), ("Heading2", "第4章"), (None, "丁段"),
        ("Heading1", "第3卷"), ("Heading2", "第5章 空章"),
        ("Heading1", "第6章 番外"), (None, "己段"),
    ]
    with zipfile.ZipFile(io.BytesIO(artifact.content)) as archive:
        styles = ET.fromstring(archive.read("word/styles.xml"))
        assert archive.testzip() is None
    by_id = {style.get(f"{W}styleId"): style for style in styles.iter(f"{W}style")}
    # 名字用 Word 内置的那几个（中文 Word 里是「标题」「标题 1」「标题 2」），带大纲级别：导航窗格里看得到。
    assert {sid: by_id[sid].find(f"{W}name").get(f"{W}val") for sid in ("Normal", "Title", "Heading1", "Heading2")} == {  # type: ignore[union-attr]
        "Normal": "Normal", "Title": "Title", "Heading1": "heading 1", "Heading2": "heading 2"}
    levels = {sid: by_id[sid].find(f"{W}pPr/{W}outlineLvl").get(f"{W}val") for sid in ("Title", "Heading1", "Heading2")}  # type: ignore[union-attr]
    assert levels == {"Title": "0", "Heading1": "0", "Heading2": "1"}
    indent = by_id["Normal"].find(f"{W}pPr/{W}ind")
    assert indent is not None and indent.get(f"{W}firstLineChars") == "200"
    for sid in ("Title", "Heading1", "Heading2"):
        heading_indent = by_id[sid].find(f"{W}pPr/{W}ind")
        assert heading_indent is not None and heading_indent.get(f"{W}firstLineChars") == "0"


ROUND_TRIP_TEXTS = {
    "angle": "他写下 <b>粗体</b> 和 a<b 这样的字。\n第二段 <<>>",
    "ampersand": "甲 & 乙 &amp; 丙 &#20013; &lt;\n&",
    "fullwidth_space": "　　首行两个全角空格。\n段中　全角　空格\n　",
    "emoji": "😀开头 中间🧑‍🚀 结尾🀄\n👨‍👩‍👧‍👦",
    "blank_lines": "第一段\n\n\n第二段（前面两个空段落）\n\n第三段\n",
}


@pytest.mark.parametrize("case", sorted(ROUND_TRIP_TEXTS))
def test_docx_reads_back_through_word_import_like_the_txt_does(case: str) -> None:
    body = ROUND_TRIP_TEXTS[case]
    work = {
        "title": "往返",
        "volumes": [{"id": "v1", "position": 0, "title": "卷 <一> & 二"}],
        "chapters": [
            {"id": "c1", "volumeId": "v1", "position": 0, "title": "带 & 的 <章>", "text": body},
            {"id": "c2", "volumeId": "v1", "position": 1, "title": "对照", "text": "平常的一段。"},
        ],
    }
    data = export_manuscript(work, "docx").content
    extracted = extract_word_text(data, "往返.docx")
    assert extracted["format"] == "docx"
    # 第一层（Word → 纯文本）：编辑器里一段一个段落，空段落、全角空格、表情、尖括号、& 一个不多一个不少。
    assert extracted["text"].split("\n") == [
        "往返", "第1卷 卷 <一> & 二", "第1章 带 & 的 <章>", *body.split("\n"), "第2章 对照", "平常的一段。",
    ]
    # 第二层（拆章）：和导出的 TXT 拆出来的逐项相同。
    from_word = split_manuscript(extracted["text"], filename="往返.docx")
    from_txt = split_manuscript(export_manuscript_text(work), filename="往返.txt")
    assert from_word["volumes"] and from_word["chapters"]
    for key in ("title",):
        assert [v[key] for v in from_word["volumes"]] == [v[key] for v in from_txt["volumes"]] == ["卷 <一> & 二"]
    for key in ("title", "text", "volumeIndex", "wordCount"):
        assert [c[key] for c in from_word["chapters"]] == [c[key] for c in from_txt["chapters"]]
    assert [c["title"] for c in from_word["chapters"]] == ["带 & 的 <章>", "对照"]
    if case in ("angle", "ampersand", "emoji"):
        # 没有空段落、段首段尾空白的：正文和书里一字不差。
        assert [c["text"] for c in from_word["chapters"]] == [body, "平常的一段。"]


def test_docx_is_valid_xml_even_with_control_characters_and_is_deterministic() -> None:
    work = {"title": "怪\x01字", "volumes": [], "chapters": [
        {"id": "c1", "volumeId": None, "position": 0, "title": "a\x0bb", "text": "前\x00后\x1f\ufffe\n正常"}]}
    first = export_manuscript(work, "docx").content
    assert first == export_manuscript(work, "docx").content
    with zipfile.ZipFile(io.BytesIO(first)) as archive:
        for name in archive.namelist():
            if name.endswith((".xml", ".rels")):
                ET.fromstring(archive.read(name))
    assert extract_word_text(first, "x.docx")["text"].split("\n")[-2:] == ["前\ufffd后\ufffd\ufffd", "正常"]


@pytest.mark.skipif(sys.platform != "darwin" or shutil.which("textutil") is None, reason="macOS 自带的 textutil")
def test_macos_textutil_opens_the_docx(tmp_path: Path) -> None:
    target = tmp_path / "巡夜录.docx"
    target.write_bytes(export_manuscript(_seed(), "docx").content)
    out = subprocess.run(["textutil", "-convert", "txt", "-stdout", str(target)], capture_output=True, check=True, timeout=60)
    lines = [line for line in out.stdout.decode("utf-8").split("\n") if line != ""]
    assert lines == [
        "巡夜录", "第1卷 上卷", "第1章 入司", "甲段一", "甲段二", "第2章 名册", "乙段一", "乙段二",
        "第2卷 下卷", "第3章 夜巡", "丙段", "第4章", "丁段", "第3卷", "第5章 空章", "第6章 番外", "己段",
    ]


def test_nothing_but_titles_and_prose_leaves_the_book() -> None:
    seed = _seed()
    secrets = {"卷纲不出", "卷纲也不出", "章纲甲", "章纲乙", "章纲丙", "章纲丁", "章纲戊", "章纲己"} | {
        item["id"] for item in seed["volumes"] + seed["chapters"]}
    for fmt in ("txt", "docx"):
        for files in ("one", "chapters"):
            artifact = export_manuscript(seed, fmt, files)  # type: ignore[arg-type]
            blobs = [artifact.content]
            if artifact.content[:2] == b"PK":
                with zipfile.ZipFile(io.BytesIO(artifact.content)) as archive:
                    blobs = [archive.read(name) for name in archive.namelist()] + [n.encode() for n in archive.namelist()]
                    for name in archive.namelist():
                        if name.endswith(".docx"):
                            with zipfile.ZipFile(io.BytesIO(archive.read(name))) as inner:
                                blobs += [inner.read(n) for n in inner.namelist()]
            for blob in blobs:
                text = blob.decode("utf-8", errors="ignore")
                # id 是 v1 / c1 这种短串，会撞上 XML 里的 rId1：按词边界找不到它就算没漏。
                for secret in secrets:
                    if secret.startswith(("v", "c")):
                        assert f">{secret}<" not in text and f" {secret}\n" not in text and f"\n{secret}\n" not in text
                    else:
                        assert secret not in text


# ---------------------------------------------------------------------------
# 范围：章号照全书排布，不从 1 重来
# ---------------------------------------------------------------------------


def test_range_keeps_book_chapter_numbers_and_only_the_volumes_it_touches() -> None:
    artifact = export_manuscript(_seed(), "txt", "one", "range", start=2, end=4)
    assert artifact.filename == "巡夜录（第2-4章）.txt"
    assert artifact.content.decode() == (
        "巡夜录\n\n第1卷 上卷\n\n第2章 名册\n\n乙段一\n乙段二\n\n第2卷 下卷\n\n第3章 夜巡\n\n丙段\n\n第4章\n\n丁段\n"
    )
    single = export_manuscript(_seed(), "txt", "one", "range", start=6, end=6)
    assert single.filename == "巡夜录（第6章）.txt"
    assert single.content.decode() == "巡夜录\n\n第6章 番外\n\n己段\n"


def test_volumes_scope_keeps_book_numbers_including_an_empty_volume_and_skips_loose_chapters() -> None:
    artifact = export_manuscript(_seed(), "txt", "one", "volumes", ["v3", "v2"])
    assert artifact.filename == "巡夜录（第2、3卷）.txt"
    assert artifact.content.decode() == (
        "巡夜录\n\n第2卷 下卷\n\n第3章 夜巡\n\n丙段\n\n第4章\n\n丁段\n\n第3卷\n\n第5章 空章\n"
    )


def test_bad_selection_is_refused_with_a_reason(tmp_path: Path) -> None:
    with _client(tmp_path, _seed()) as client:
        cases: list[dict[str, Any]] = [
            {"scope": "range", "start": 0, "end": 2},
            {"scope": "range", "start": 4, "end": 3},
            {"scope": "range", "start": 1, "end": 7},
            {"scope": "range"},
            {"scope": "volumes"},
            {"scope": "volumes", "volumes": ["v9"]},
        ]
        for params in cases:
            response = client.get("/export/manuscript", params=params)
            assert response.status_code == 400, params
            assert response.json()["error"] == "bad_selection"
        assert client.get("/export/manuscript", params={"format": "pdf"}).status_code == 422


def test_route_serves_docx_and_zip_with_their_names(tmp_path: Path) -> None:
    with _client(tmp_path, _seed()) as client:
        docx = client.get("/export/manuscript", params={"format": "docx"})
        zipped = client.get("/export/manuscript", params={"format": "docx", "files": "chapters", "scope": "volumes", "volumes": ["v1", "v2"]})
    assert docx.status_code == 200
    assert docx.headers["content-type"] == "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
    assert docx.headers["content-disposition"].startswith('attachment; filename="manuscript.docx"; filename*=UTF-8\'\'')
    assert docx.headers["cache-control"] == "no-store"
    assert extract_word_text(docx.content, "x.docx")["text"].startswith("巡夜录\n第1卷 上卷\n第1章 入司\n")
    assert zipped.status_code == 200
    assert zipped.headers["content-type"] == "application/zip"
    assert zipped.headers["content-disposition"].startswith('attachment; filename="manuscript.zip"; filename*=UTF-8\'\'')
    with zipfile.ZipFile(io.BytesIO(zipped.content)) as archive:
        assert [n for n in archive.namelist() if not n.endswith("/")] == [
            "第1卷 上卷/第1章 入司.docx", "第1卷 上卷/第2章 名册.docx", "第2卷 下卷/第3章 夜巡.docx", "第2卷 下卷/第4章.docx"]


# ---------------------------------------------------------------------------
# 每章一个文件
# ---------------------------------------------------------------------------


def _many(count: int, volumes: int = 1, title: str = "章") -> dict[str, Any]:
    vols = [{"id": f"v{i}", "position": i, "title": f"卷{i + 1}"} for i in range(volumes)]
    per = -(-count // volumes)
    chapters = [
        {"id": f"c{i}", "volumeId": f"v{i // per}", "position": i, "title": f"{title}{i + 1}", "text": f"第{i + 1}章的正文。\n第二段"}
        for i in range(count)
    ]
    return {"title": "长书", "volumes": vols, "chapters": chapters}


def test_split_names_are_zero_padded_so_name_order_is_book_order() -> None:
    artifact = export_manuscript(_many(120), "txt", "chapters")
    assert artifact.filename == "长书.zip"
    with zipfile.ZipFile(io.BytesIO(artifact.content)) as archive:
        names = archive.namelist()
        assert names[0] == "第001章 章1.txt" and names[9] == "第010章 章10.txt" and names[-1] == "第120章 章120.txt"
        assert sorted(names) == names and len(names) == 120
        assert archive.read("第012章 章12.txt").decode() == "第12章 章12\n\n第12章的正文。\n第二段\n"
    # 只导一段：补零按这一段里最大的章号；章号还是全书的。
    part = export_manuscript(_many(120), "txt", "chapters", "range", start=5, end=12)
    with zipfile.ZipFile(io.BytesIO(part.content)) as archive:
        assert archive.namelist() == [f"第{n:02d}章 章{n}.txt" for n in range(5, 13)]


def test_split_names_replace_forbidden_characters_and_never_overwrite() -> None:
    work = {"title": "怪名", "volumes": [], "chapters": [
        {"id": "a", "volumeId": None, "position": 0, "title": 'a/b\\c:d*e?f"g<h>i|j', "text": "一"},
        {"id": "b", "volumeId": None, "position": 1, "title": "  ..尾巴..  ", "text": "二"},
        {"id": "c", "volumeId": None, "position": 2, "title": "换\n行", "text": "三"},
        {"id": "d", "volumeId": None, "position": 3, "title": "长" * 200, "text": "四"},
    ]}
    with zipfile.ZipFile(io.BytesIO(export_manuscript(work, "txt", "chapters").content)) as archive:
        names = archive.namelist()
    assert names[:3] == ["第1章 a_b_c_d_e_f_g_h_i_j.txt", "第2章 尾巴.txt", "第3章 换_行.txt"]
    assert names[3] == "第4章 " + "长" * 80 + ".txt"
    assert safe_name("...") == "" and safe_name("CON") == "CON"


def test_split_duplicate_names_get_a_counter_case_insensitively() -> None:
    from backend.manuscript_export import _unique

    taken: set[str] = set()
    assert [_unique(name, ".txt", taken) for name in ("第1章 A", "第1章 a", "第1章 A")] == [
        "第1章 A.txt", "第1章 a (2).txt", "第1章 A (3).txt"]
    # 卷名一样的两卷：文件夹不合成一个。
    work = {"title": "同名卷", "volumes": [
        {"id": "v1", "position": 0, "title": "重"}, {"id": "v2", "position": 1, "title": "重"}],
        "chapters": [{"id": "c1", "volumeId": "v1", "position": 0, "title": "甲", "text": "一"},
                     {"id": "c2", "volumeId": "v2", "position": 0, "title": "甲", "text": "二"}]}
    with zipfile.ZipFile(io.BytesIO(export_manuscript(work, "txt", "chapters").content)) as archive:
        files = [n for n in archive.namelist() if not n.endswith("/")]
        assert files == ["第1卷 重/第1章 甲.txt", "第2卷 重/第2章 甲.txt"]
        assert [archive.read(n).decode() for n in files] == ["第1章 甲\n\n一\n", "第2章 甲\n\n二\n"]


def test_split_one_volume_has_no_folder_and_many_volumes_one_folder_each() -> None:
    with zipfile.ZipFile(io.BytesIO(export_manuscript(_seed(), "txt", "chapters", "volumes", ["v2"]).content)) as archive:
        assert archive.namelist() == ["第3章 夜巡.txt", "第4章.txt"]
    with zipfile.ZipFile(io.BytesIO(export_manuscript(_seed(), "txt", "chapters").content)) as archive:
        assert archive.namelist() == [
            "第1卷 上卷/", "第1卷 上卷/第1章 入司.txt", "第1卷 上卷/第2章 名册.txt",
            "第2卷 下卷/", "第2卷 下卷/第3章 夜巡.txt", "第2卷 下卷/第4章.txt",
            "第3卷/", "第3卷/第5章 空章.txt", "第6章 番外.txt",
        ]
        assert all(info.flag_bits & 0x800 for info in archive.infolist())
    with zipfile.ZipFile(io.BytesIO(export_manuscript(_many(30, volumes=12), "txt", "chapters").content)) as archive:
        folders = [n for n in archive.namelist() if n.endswith("/")]
        assert folders[0] == "第01卷 卷1/" and folders[-1].startswith("第1") and sorted(folders) == folders


def test_split_docx_chapters_read_back_one_chapter_each() -> None:
    with zipfile.ZipFile(io.BytesIO(export_manuscript(_seed(), "docx", "chapters").content)) as archive:
        texts = {name: extract_word_text(archive.read(name), name)["text"] for name in archive.namelist() if name.endswith(".docx")}
    assert texts["第1卷 上卷/第1章 入司.docx"] == "第1章 入司\n甲段一\n甲段二"
    assert texts["第3卷/第5章 空章.docx"] == "第5章 空章"
    parsed = split_manuscript(texts["第2卷 下卷/第4章.docx"])
    assert [(c["title"], c["text"]) for c in parsed["chapters"]] == [("", "丁段")]
