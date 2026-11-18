"""重新生成这一目录里的 Word 样本（`test_word_import.py` 用）。平时不用跑，样本已经提交；改了内容才跑一次。

    python3 backend/tests/fixtures/word/make_fixtures.py

用 LibreOffice（`/opt/homebrew/bin/soffice`）把一份平面 ODT 转成真的 .docx / .doc，同一份内容再写一份 .txt 当期望：

- `sample.docx`：卷名、带括号的章名、普通段落、段内手动换行、一个表格、一个页码字段、中文标点，外加一处**删除的修订**
  （docx 里是 `w:del` / `w:delText`，读的时候不该算进正文）；
- `sample.doc`：同样的内容，**不带**那处修订（.doc 的删除修订要读字符属性才分得出来，这一单不读，见 `word_import.py`）；
- `sample.txt`：期望——两份 Word 读出来的字走 `split_manuscript`，和它走 `split_manuscript` 逐项一样；
- `latin.doc` / `latin.txt`：只有西文的一份。LibreOffice 写 .doc 一律用 Unicode 分段；8 位压缩分段那条路由测试把它当场改写出来。

- `blank.docx` / `blank.doc`：段与段之间夹着空段落（空一个、空两个、只有全角空格的一段），`test_import_no_blank_lines.py` 用（作者 11-19：导入以后
  段与段之间不留空行；单子 order-1119-layout-text E）。只重新生成这两份：`python3 backend/tests/fixtures/word/make_fixtures.py blank`
  （别的样本不动，LibreOffice 每转一次字节都会变）。

金山 WPS 的 .wps 这台机器上生成不了：它和 .doc 是同一个格式，测试拿 `sample.doc` 的字节换个名字当 .wps。
"""
from __future__ import annotations

import pathlib
import shutil
import subprocess
import sys
import tempfile

HERE = pathlib.Path(__file__).resolve().parent
SOFFICE = "/opt/homebrew/bin/soffice"
NS = (
    'xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" '
    'xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0" '
    'xmlns:table="urn:oasis:names:tc:opendocument:xmlns:table:1.0" '
    'xmlns:dc="http://purl.org/dc/elements/1.1/"'
)
DELETED = "被删掉的一句，不该出现在正文里。"

SAMPLE_TXT = """第一卷 雨夜
第一章 青绫纸
雨落到第三更才停。沈砚站在巡夜司廊下，手里那封未拆的信已经被潮气浸透一角。
信是用旧年的青绫纸封的——这种纸只在北衙内库里有。
外面仿得再像，浆色也对不上。
名目
数目
青绫纸
三刀
（本页是第1页）
第十二章 逃（上）
“走！”伍长压低声音，“先报火班，再报我。”
他问：“为什么？”……没人回答。
第二卷 火起
第十三章 逃（下）
南市方向有火光。《巡夜录》里没写这一段；她说：“不急。”
"""

LATIN_TXT = "Chapter One\nPlain Latin text only: café, naïve, “quoted”.\n"

# `blank.docx` / `blank.doc` 的段落，`None` 是一个空段落，「　　」是只有两个全角空格的一段。
BLANK_PARAGRAPHS: list[str | None] = [
    "第一章 入司", None, "第一段，雨还没停。", None, "第二段，沈砚出门。", None, None, "第三段，巡夜司的灯笼。", "　　",
    "第四段，巷口那块石碑。", "第二章 点卯", None, "只有这一段。", None,
]


def cell(text: str) -> str:
    return f'<table:table-cell office:value-type="string"><text:p>{text}</text:p></table:table-cell>'


def sample_fodt(with_deletion: bool) -> str:
    tracked = (
        '<text:tracked-changes><text:changed-region text:id="ct1"><text:deletion><office:change-info>'
        "<dc:creator>作者</dc:creator><dc:date>2026-09-29T10:00:00</dc:date></office:change-info>"
        f"<text:p>{DELETED}</text:p></text:deletion></text:changed-region></text:tracked-changes>"
        if with_deletion
        else ""
    )
    mark = '<text:change text:change-id="ct1"/>' if with_deletion else ""
    body = (
        tracked
        + "<text:p>第一卷 雨夜</text:p>"
        + "<text:p>第一章 青绫纸</text:p>"
        + "<text:p>雨落到第三更才停。沈砚站在巡夜司廊下，手里那封未拆的信已经被潮气浸透一角。</text:p>"
        + "<text:p>信是用旧年的青绫纸封的——这种纸只在北衙内库里有。<text:line-break/>外面仿得再像，浆色也对不上。</text:p>"
        + '<table:table table:name="表1"><table:table-column table:number-columns-repeated="2"/>'
        + f"<table:table-row>{cell('名目')}{cell('数目')}</table:table-row>"
        + f"<table:table-row>{cell('青绫纸')}{cell('三刀')}</table:table-row></table:table>"
        + '<text:p>（本页是第<text:page-number text:select-page="current">1</text:page-number>页）</text:p>'
        + "<text:p>第十二章 逃（上）</text:p>"
        + "<text:p>“走！”伍长压低声音，“先报火班，再报我。”</text:p>"
        + f"<text:p>他问：“为什么？”……没人回答。{mark}</text:p>"
        + "<text:p>第二卷 火起</text:p>"
        + "<text:p>第十三章 逃（下）</text:p>"
        + "<text:p>南市方向有火光。《巡夜录》里没写这一段；她说：“不急。”</text:p>"
    )
    return document(body)


def document(body: str) -> str:
    return (
        '<?xml version="1.0" encoding="UTF-8"?>\n'
        f'<office:document {NS} office:version="1.3" office:mimetype="application/vnd.oasis.opendocument.text">'
        f"<office:body><office:text>{body}</office:text></office:body></office:document>\n"
    )


def convert(work: pathlib.Path, source: str, extension: str, filter_name: str, target: str) -> None:
    profile = (work / "lo-profile").as_uri()
    subprocess.run(
        [SOFFICE, f"-env:UserInstallation={profile}", "--headless", "--convert-to", f"{extension}:{filter_name}",
         "--outdir", str(work), str(work / source)],
        check=True,
        capture_output=True,
    )
    shutil.copyfile(work / f"{pathlib.Path(source).stem}.{extension}", HERE / target)


def blank_fodt() -> str:
    return document("".join("<text:p/>" if one is None else f"<text:p>{one}</text:p>" for one in BLANK_PARAGRAPHS))


def main(only: str | None = None) -> None:
    with tempfile.TemporaryDirectory() as raw:
        work = pathlib.Path(raw)
        (work / "blank.fodt").write_text(blank_fodt(), encoding="utf-8")
        convert(work, "blank.fodt", "docx", "MS Word 2007 XML", "blank.docx")
        convert(work, "blank.fodt", "doc", "MS Word 97", "blank.doc")
        if only == "blank":
            return
        (work / "revised.fodt").write_text(sample_fodt(True), encoding="utf-8")
        (work / "plain.fodt").write_text(sample_fodt(False), encoding="utf-8")
        latin_body = "".join(f"<text:p>{line}</text:p>" for line in LATIN_TXT.splitlines())
        (work / "latin.fodt").write_text(document(latin_body), encoding="utf-8")
        convert(work, "revised.fodt", "docx", "MS Word 2007 XML", "sample.docx")
        convert(work, "plain.fodt", "doc", "MS Word 97", "sample.doc")
        convert(work, "latin.fodt", "doc", "MS Word 97", "latin.doc")
    (HERE / "sample.txt").write_text(SAMPLE_TXT, encoding="utf-8")
    (HERE / "latin.txt").write_text(LATIN_TXT, encoding="utf-8")


if __name__ == "__main__":
    main(sys.argv[1] if len(sys.argv) > 1 else None)
