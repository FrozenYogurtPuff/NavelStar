"""Word 文档（.docx / .doc / 金山 .wps）→ 纯文本 → 和 TXT 同一套拆章（作者 2026-09-29）。

样本在 `fixtures/word/`，由 `make_fixtures.py` 用 LibreOffice 生成（真的 .docx / .doc），旁边的 .txt 是同内容的期望。判据落在
`extract → split_manuscript` 的卷、章、章名、正文**逐项**和 .txt 走 `split_manuscript` 一样——Word 只负责变成字，拆章不另起一套。

LibreOffice 生成不了的几种（8 位压缩分段、设了密码、Word 95、Works 的 .wps、别的 OLE），从真的 .doc 就地改几个字节、或者用
下面那个小写入器造一份 OLE：改的是哪几个字节、为什么这样就是那一种，都写在各自那一条上。**真的金山 .wps 没验过**：它和 .doc
是同一个格式，这里拿 .doc 的字节换个名字当 .wps。
"""
from __future__ import annotations

import io
import struct
import zipfile
from pathlib import Path

import pytest
from fastapi.testclient import TestClient

from backend import word_import
from backend.app import create_app
from backend.storage import create_package
from backend.txt_import import split_manuscript
from backend.word_import import WordImportError, extract_word_text

FIXTURES = Path(__file__).resolve().parent / "fixtures" / "word"


def fixture(name: str) -> bytes:
    return (FIXTURES / name).read_bytes()


def expected(name: str) -> str:
    return (FIXTURES / name).read_text(encoding="utf-8")


# ---------------------------------------------------------------------------
# 在 OLE 里就地改字节：流里第几个字节在文件里的哪一格
# ---------------------------------------------------------------------------


def _chain(start: int, table: list[int]) -> list[int]:
    out: list[int] = []
    sector = start
    while sector < 0xFFFFFFFA:
        out.append(sector)
        sector = table[sector]
    return out


def _stream_offsets(data: bytes, name: str) -> list[int]:
    cfb = word_import._CompoundFile(data)
    _kind, start, size = cfb.entries[name.lower()]
    offsets: list[int] = []
    if size < cfb.mini_cutoff:
        root = _chain(cfb.root_start, cfb.fat)
        for mini in _chain(start, cfb.minifat):
            for index in range(cfb.mini_size):
                at = mini * cfb.mini_size + index
                sector = root[at // cfb.sector_size]
                offsets.append((sector + 1) * cfb.sector_size + at % cfb.sector_size)
    else:
        for sector in _chain(start, cfb.fat):
            offsets.extend(range((sector + 1) * cfb.sector_size, (sector + 2) * cfb.sector_size))
    return offsets[:size]


def _patch(data: bytes, stream: str, at: int, new: bytes) -> bytes:
    offsets = _stream_offsets(data, stream)
    out = bytearray(data)
    for index, byte in enumerate(new):
        out[offsets[at + index]] = byte
    return bytes(out)


def _word_stream(data: bytes) -> bytes:
    stream = word_import._CompoundFile(data).stream("WordDocument")
    assert stream is not None
    return stream


def _pcd_offset(data: bytes) -> tuple[str, int, int, int, int]:
    """(表流名, 第一个 Pcd 的 fc 在表流里的位置, fc, 这一段的字符数, 这份文档的 CP 数)。样本都只有一段（LibreOffice 这样写）。"""
    cfb = word_import._CompoundFile(data)
    word = _word_stream(data)
    flags = struct.unpack_from("<H", word, 0x0A)[0]
    table_name = "1Table" if flags & 0x0200 else "0Table"
    table = cfb.stream(table_name)
    assert table is not None
    at = 0x20
    csw = struct.unpack_from("<H", word, at)[0]
    at += 2 + csw * 2
    cslw = struct.unpack_from("<H", word, at)[0]
    at += 2 + cslw * 4
    fc_clx, _lcb = struct.unpack_from("<II", word, at + 2 + 33 * 8)
    cursor = fc_clx
    while table[cursor] == 0x01:
        cursor += 3 + struct.unpack_from("<H", table, cursor + 1)[0]
    assert table[cursor] == 0x02
    lcb = struct.unpack_from("<I", table, cursor + 1)[0]
    count = (lcb - 4) // 12
    assert count == 1, "样本应当只有一段"
    plc = cursor + 5
    cp_start, cp_end = struct.unpack_from("<II", table, plc)
    fc_at = plc + (count + 1) * 4 + 2
    fc = struct.unpack_from("<I", table, fc_at)[0]
    return table_name, fc_at, fc, cp_end - cp_start, cp_end


# ---------------------------------------------------------------------------
# 一个只够用的 OLE 写入器：几个流、一张 FAT、一个目录扇区
# ---------------------------------------------------------------------------


def _ole(streams: dict[str, bytes]) -> bytes:
    """512 字节扇区；每个流放在自己的几个扇区里（mini 截断写成 0，读的那一侧照头里写的认，不走 mini 流）。最多三个流。"""
    assert len(streams) <= 3
    sector_size = 512
    fat: list[int] = [0xFFFFFFFD, 0xFFFFFFFE]  # 0 号是 FAT 自己，1 号是目录
    bodies: list[bytes] = []
    entries: list[tuple[str, int, int]] = []
    next_sector = 2
    for name, body in streams.items():
        count = max(1, -(-len(body) // sector_size))
        chain = list(range(next_sector, next_sector + count))
        fat.extend(chain[1:] + [0xFFFFFFFE])
        entries.append((name, next_sector, len(body)))
        bodies.append(body.ljust(count * sector_size, b"\0"))
        next_sector += count
    fat.extend([0xFFFFFFFF] * (128 - len(fat)))

    def entry(name: str, kind: int, start: int, size: int, child: int = 0xFFFFFFFF, right: int = 0xFFFFFFFF) -> bytes:
        raw = (name + "\0").encode("utf-16-le")
        return (
            raw.ljust(64, b"\0")
            + struct.pack("<HBB", len(raw), kind, 1)
            + struct.pack("<III", 0xFFFFFFFF, right, child)
            + b"\0" * 16
            + b"\0" * 4
            + b"\0" * 16
            + struct.pack("<IQ", start, size)
        )

    directory = entry("Root Entry", 5, 0xFFFFFFFE, 0, child=1)
    for index, (name, start, size) in enumerate(entries):
        directory += entry(name, 2, start, size, right=index + 2 if index + 1 < len(entries) else 0xFFFFFFFF)
    directory = directory.ljust(sector_size, b"\0")
    header = (
        b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"
        + b"\0" * 16
        + struct.pack("<HHHHH", 0x3E, 3, 0xFFFE, 9, 6)
        + b"\0" * 6
        + struct.pack("<IIIIIIIII", 0, 1, 1, 0, 0, 0xFFFFFFFE, 0, 0xFFFFFFFE, 0)
        + struct.pack("<I", 0)
        + struct.pack("<108I", *([0xFFFFFFFF] * 108))
    )
    assert len(header) == 512
    return header + struct.pack("<128I", *fat) + directory + b"".join(bodies)


# ---------------------------------------------------------------------------
# 样本：extract → split_manuscript 和 .txt 逐项一样
# ---------------------------------------------------------------------------


def _split(text: str, filename: str) -> dict:
    result = split_manuscript(text, filename=filename)
    return {"volumes": result["volumes"], "chapters": result["chapters"], "rejected": result["rejected"]}


@pytest.mark.parametrize(
    ("source", "filename", "fmt"),
    [
        ("sample.docx", "sample.docx", "docx"),
        ("sample.doc", "sample.doc", "doc"),
        # 金山 WPS 的 .wps 和 .doc 是同一个格式：.doc 的字节换个名字。按内容认，不按扩展名（换名字也照样读）。
        ("sample.doc", "sample.wps", "doc"),
    ],
)
def test_word_samples_split_like_the_txt(source: str, filename: str, fmt: str) -> None:
    got = extract_word_text(fixture(source), filename)
    assert got["format"] == fmt
    assert got["filename"] == filename
    want = _split(expected("sample.txt"), "sample.txt")
    assert _split(got["text"], filename) == want
    # 样本真的拆出了两卷三章（`split_manuscript` 把「第一卷」「第十二章」这类前缀去掉，只留名字），带括号的章名原样。
    assert [volume["title"] for volume in want["volumes"]] == ["雨夜", "火起"]
    assert [len(volume["chapters"]) for volume in want["volumes"]] == [2, 1]
    assert [chapter["title"] for chapter in want["chapters"]] == ["青绫纸", "逃（上）", "逃（下）"]


def test_docx_sample_really_has_a_deletion_and_a_field_code_and_neither_reaches_the_text() -> None:
    """docx 样本里真的有一处删除的修订、一个页码域——不然下面两条问的事不存在。删掉的那句、域代码（PAGE）都不进正文，域结果（1）进。"""
    xml = zipfile.ZipFile(io.BytesIO(fixture("sample.docx"))).read("word/document.xml").decode("utf-8")
    assert "<w:delText>被删掉的一句，不该出现在正文里。</w:delText>" in xml
    assert "<w:instrText" in xml and " PAGE " in xml
    text = extract_word_text(fixture("sample.docx"), "sample.docx")["text"]
    assert "被删掉的一句" not in text
    assert "PAGE" not in text
    assert "（本页是第1页）" in text
    # 段内手动换行、表格每格一行。
    assert "这种纸只在北衙内库里有。\n外面仿得再像" in text
    assert "\n名目\n数目\n青绫纸\n三刀\n" in text


def test_doc_sample_field_is_read_as_its_result() -> None:
    """.doc 里页码域是 `\\x13 PAGE \\x14 1 \\x15`：只留结果。"""
    table, _fc_at, fc, count, _cp = _pcd_offset(fixture("sample.doc"))
    del table
    raw = _word_stream(fixture("sample.doc"))[fc : fc + count * 2].decode("utf-16-le")
    assert "\x13 PAGE \x14" in raw
    text = extract_word_text(fixture("sample.doc"), "sample.doc")["text"]
    assert "PAGE" not in text and "（本页是第1页）" in text


def test_doc_compressed_piece_is_read_as_8_bit() -> None:
    """8 位压缩分段：LibreOffice 写 .doc 一律用 Unicode 分段，这里把 `latin.doc` 那一段就地改成 8 位——字节换成 Windows-1252 写在
    原来的起点上，Pcd 的 fc 置上 fCompressed、偏移乘 2（[MS-DOC] 2.9.73）。读出来和 `latin.txt` 一样，引号（1252 的 0x93 / 0x94）也对。"""
    data = fixture("latin.doc")
    table, fc_at, fc, count, _cp = _pcd_offset(data)
    text = _word_stream(data)[fc : fc + count * 2].decode("utf-16-le")
    compressed = _patch(data, "WordDocument", fc, text.encode("cp1252"))
    compressed = _patch(compressed, table, fc_at, struct.pack("<I", (fc * 2) | 0x40000000))
    got = extract_word_text(compressed, "latin.doc")["text"]
    assert got == expected("latin.txt")
    assert "“quoted”" in got
    # 改之前那一份（Unicode 分段）读出来也一样。
    assert extract_word_text(data, "latin.doc")["text"] == expected("latin.txt")


# ---------------------------------------------------------------------------
# 读不了的，用人话说
# ---------------------------------------------------------------------------


def _refused(data: bytes, filename: str) -> WordImportError:
    with pytest.raises(WordImportError) as caught:
        extract_word_text(data, filename)
    return caught.value


def test_doc_with_password_is_refused_in_plain_words() -> None:
    """FibBase 那一格旗标里 fEncrypted（0x0100）置上 = 设了打开密码。从真 .doc 改这一位。"""
    data = fixture("sample.doc")
    flags = struct.unpack_from("<H", _word_stream(data), 0x0A)[0]
    locked = _patch(data, "WordDocument", 0x0A, struct.pack("<H", flags | 0x0100))
    error = _refused(locked, "有密码.doc")
    assert (error.code, error.message) == ("encrypted", word_import.ENCRYPTED)
    assert "密码" in error.message


def test_docx_with_password_is_refused_in_plain_words() -> None:
    """设了密码的 docx 不是 zip，是一个装着 `EncryptionInfo` / `EncryptedPackage` 的 OLE。"""
    error = _refused(_ole({"EncryptionInfo": b"\x04\x00\x04\x00", "EncryptedPackage": b"\0" * 64}), "有密码.docx")
    assert (error.code, error.message) == ("encrypted", word_import.ENCRYPTED)


def test_word_95_is_refused_in_plain_words() -> None:
    """Word 6 / 95：FibBase.nFib 小于 Word 97 的 0x00C1。从真 .doc 把它改成 0x0068。"""
    old = _patch(fixture("sample.doc"), "WordDocument", 2, struct.pack("<H", 0x0068))
    error = _refused(old, "老稿子.doc")
    assert (error.code, error.message) == ("word95", word_import.OLD_WORD)
    assert "另存为 docx" in error.message


def test_works_wps_is_refused_in_plain_words() -> None:
    """Microsoft Works 的 .wps：OLE，没有 `WordDocument`，有 `CONTENTS`。"""
    error = _refused(_ole({"CONTENTS": b"works" * 20, "SPELLING": b"\0" * 8}), "旧稿.wps")
    assert (error.code, error.message) == ("works", word_import.WORKS)
    assert "Microsoft Works" in error.message


def test_not_word_is_refused_in_plain_words() -> None:
    for data, filename in [
        ("第一章 这其实是一份 TXT".encode(), "稿子.docx"),
        (_zip({"content.xml": b"<x/>"}), "别的.docx"),
        (_ole({"Workbook": b"\0" * 64}), "表格.doc"),
        (b"", "空.docx"),
    ]:
        error = _refused(data, filename)
        assert (error.code, error.message) == ("not_word", word_import.NOT_WORD), filename
        assert "不是 Word 文档" in error.message


def test_word_with_no_words_is_refused_in_plain_words() -> None:
    error = _refused(_docx("<w:p><w:r><w:drawing/></w:r></w:p><w:p/>"), "全是图.docx")
    assert (error.code, error.message) == ("empty", word_import.EMPTY)


def test_broken_doc_is_refused_instead_of_crashing() -> None:
    data = fixture("sample.doc")
    error = _refused(data[: len(data) // 2], "半截.doc")
    assert error.code == "broken"


# ---------------------------------------------------------------------------
# docx 的几种标签（手写一份最小的 document.xml）
# ---------------------------------------------------------------------------

W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
MC = "http://schemas.openxmlformats.org/markup-compatibility/2006"
WPS = "http://schemas.microsoft.com/office/word/2010/wordprocessingShape"


def _zip(files: dict[str, bytes]) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        for name, body in files.items():
            archive.writestr(name, body)
    return buffer.getvalue()


def _docx(body: str) -> bytes:
    xml = f'<w:document xmlns:w="{W}" xmlns:mc="{MC}" xmlns:wps="{WPS}"><w:body>{body}<w:sectPr/></w:body></w:document>'
    return _zip({"word/document.xml": xml.encode("utf-8"), "[Content_Types].xml": b"<Types/>"})


def _docx_text(body: str) -> str:
    return extract_word_text(_docx(body), "x.docx")["text"]


def test_docx_revisions_insertions_in_deletions_out() -> None:
    body = (
        "<w:p><w:r><w:t>留下</w:t></w:r><w:ins><w:r><w:t>插进来的</w:t></w:r></w:ins>"
        "<w:del><w:r><w:delText>删掉的</w:delText></w:r></w:del>"
        "<w:moveFrom><w:r><w:t>挪走的</w:t></w:r></w:moveFrom><w:moveTo><w:r><w:t>挪来的</w:t></w:r></w:moveTo></w:p>"
    )
    assert _docx_text(body) == "留下插进来的挪来的"


def test_docx_fields_keep_results_only_nested_too() -> None:
    body = (
        "<w:p><w:r><w:t>第</w:t></w:r>"
        '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r>'
        '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>7</w:t></w:r>'
        '<w:r><w:fldChar w:fldCharType="end"/></w:r><w:r><w:t>页，</w:t></w:r>'
        # 嵌套：外层 IF 的代码里套着一个 PAGE 域——它的结果属于外层的代码，不是正文。
        '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> IF </w:instrText></w:r>'
        '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText> PAGE </w:instrText></w:r>'
        '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>7</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>'
        '<w:r><w:instrText> = 7 "是" "否" </w:instrText></w:r>'
        '<w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>是</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>'
        '<w:fldSimple w:instr=" DATE "><w:r><w:t>，今天</w:t></w:r></w:fldSimple></w:p>'
    )
    assert _docx_text(body) == "第7页，是，今天"


def test_docx_table_cells_each_a_line_and_breaks_and_tabs() -> None:
    body = (
        "<w:p><w:r><w:t>上一行</w:t><w:br/><w:t>下一行</w:t><w:tab/><w:t>隔一格</w:t></w:r></w:p>"
        "<w:tbl><w:tr><w:tc><w:p><w:r><w:t>甲</w:t></w:r></w:p><w:p><w:r><w:t>甲二</w:t></w:r></w:p></w:tc>"
        "<w:tc><w:tbl><w:tr><w:tc><w:p><w:r><w:t>里层</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:tc></w:tr></w:tbl>"
    )
    assert _docx_text(body) == "上一行\n下一行\t隔一格\n甲\n甲二\n里层"


def test_docx_textbox_read_once_and_references_and_ruby_skipped() -> None:
    box = '<w:txbxContent><w:p><w:r><w:t>框里的字</w:t></w:r></w:p></w:txbxContent>'
    body = (
        "<w:p><w:r><w:t>正文</w:t></w:r>"
        f"<mc:AlternateContent><mc:Choice Requires=\"wps\"><w:r><w:drawing><wps:txbx>{box}</wps:txbx></w:drawing></w:r></mc:Choice>"
        f"<mc:Fallback><w:r><w:pict>{box}</w:pict></w:r></mc:Fallback></mc:AlternateContent>"
        '<w:r><w:footnoteReference w:id="1"/></w:r>'
        "<w:r><w:ruby><w:rt><w:r><w:t>ㄓㄨˋ</w:t></w:r></w:rt><w:rubyBase><w:r><w:t>注</w:t></w:r></w:rubyBase></w:ruby></w:r></w:p>"
    )
    assert _docx_text(body) == "正文注\n框里的字"


# ---------------------------------------------------------------------------
# 书名、路由
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("filename", ["稿子.docx", "稿子.doc", "稿子.wps"])
def test_book_title_drops_the_word_extension(filename: str) -> None:
    """一个章名都没认出来时，那一章叫文件名去掉最后一个扩展名（`split_manuscript` 本来就这么做）。"""
    result = split_manuscript("只有一段正文，没有章名。", filename=filename)
    assert [chapter["title"] for chapter in result["chapters"]] == ["稿子"]


def _client(tmp_path: Path) -> TestClient:
    package = tmp_path / "word.navelstar"
    create_package(package)
    return TestClient(create_app(package))


def test_extract_route_returns_text_and_takes_no_history_point(tmp_path: Path) -> None:
    with _client(tmp_path) as client:
        before = client.get("/history").json()
        response = client.post(
            "/import/manuscript/extract",
            params={"filename": "巡夜录.docx"},
            content=fixture("sample.docx"),
        )
        after = client.get("/history").json()
    assert response.status_code == 200
    body = response.json()
    assert body["format"] == "docx" and body["filename"] == "巡夜录.docx"
    assert _split(body["text"], "巡夜录.docx") == _split(expected("sample.txt"), "sample.txt")
    # 只读：不像别的 POST 那样先给作品存一个当天的点。
    assert after == before


def test_extract_route_answers_400_with_the_sentence(tmp_path: Path) -> None:
    with _client(tmp_path) as client:
        response = client.post(
            "/import/manuscript/extract",
            params={"filename": "旧稿.wps"},
            content=_ole({"CONTENTS": b"works" * 20}),
        )
    assert response.status_code == 400
    assert response.json() == {"error": "works", "detail": word_import.WORKS}
