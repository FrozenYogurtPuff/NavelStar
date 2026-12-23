"""Clean manuscript export without exposing authoring metadata.

「导出整书」（EXPORTUSE 第 1 节）：格式 TXT / Word（`.docx`），范围整本 / 选卷 / 从第几章到第几章，文件一个 / 每章一个（zip）。
缺省（TXT、整本、一个文件）就是原来那一份，逐字节不变（`export_manuscript_text`）。

只出书名、卷名、章名、正文：章纲、节拍、协作、id 一概不读。卷章的系统号按全书排布现拼（`arrange`），只导一段时章号不从 1 重来。

`.docx` 用标准库的 `zipfile` 拼 WordprocessingML，不引第三方包；读回来走 `word_import`（一段一行），和 TXT 同一套拆章。
"""
from __future__ import annotations

import io
import re
import unicodedata
import zipfile
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from typing import Any, Literal
from xml.sax.saxutils import escape

ExportFormat = Literal["txt", "docx"]
ExportFiles = Literal["one", "chapters"]
ExportScope = Literal["all", "volumes", "range"]


def _newlines(value: str) -> str:
    return value.replace("\r\n", "\n").replace("\r", "\n")


@dataclass(frozen=True)
class ExportChapter:
    number: int
    title: str
    text: str

    @property
    def heading(self) -> str:
        # 卷章的系统号都在导出时按排布现拼，不从 title 猜号或沿用存储数组序。
        # 与 context_list._chapter_label 不同，这里故意不补「未命名」：光杆
        # 「第N章」才能再导入为空名；写出「未命名」会把显示兜底固化成真名字。
        return f"第{self.number}章 {self.title}" if self.title else f"第{self.number}章"


@dataclass
class ExportVolume:
    """`number` 是 `None` 的那一组是卷外的散章：排在所有卷后面，不编「未分卷」标题。"""

    number: int | None
    id: str | None
    title: str
    chapters: list[ExportChapter] = field(default_factory=list)

    @property
    def heading(self) -> str | None:
        if self.number is None:
            return None
        # 空卷名同样不编「未命名」，避免把显示兜底写成作者起的名字。
        return f"第{self.number}卷 {self.title}" if self.title else f"第{self.number}卷"


@dataclass
class Arranged:
    title: str
    groups: list[ExportVolume]

    @property
    def chapter_count(self) -> int:
        return sum(len(group.chapters) for group in self.groups)


def arrange(work: Mapping[str, Any]) -> Arranged:
    """Volumes and their chapters follow their explicit ``position`` values. A
    chapter whose volume is missing or unknown is emitted after all known
    volumes, without inventing a user-visible "未分卷" heading. Outline,
    beats, ids, and collaboration data are intentionally not consulted.
    """
    volumes = sorted(work.get("volumes", []), key=lambda item: item.get("position", 0))
    known_volume_ids = {volume.get("id") for volume in volumes}
    by_volume: dict[str, list[Mapping[str, Any]]] = {volume["id"]: [] for volume in volumes}
    unowned: list[Mapping[str, Any]] = []
    for chapter in work.get("chapters", []):
        volume_id = chapter.get("volumeId")
        if volume_id in known_volume_ids:
            by_volume[volume_id].append(chapter)
        else:
            unowned.append(chapter)
    groups: list[ExportVolume] = []
    number = 0

    def chapters_of(items: list[Mapping[str, Any]]) -> list[ExportChapter]:
        nonlocal number
        out: list[ExportChapter] = []
        for chapter in sorted(items, key=lambda item: item.get("position", 0)):
            number += 1
            out.append(ExportChapter(number, _newlines(str(chapter.get("title", ""))), _newlines(str(chapter.get("text", "")))))
        return out

    for volume_index, volume in enumerate(volumes):
        groups.append(ExportVolume(
            volume_index + 1, volume["id"], _newlines(str(volume.get("title", ""))), chapters_of(by_volume[volume["id"]])))
    if unowned:
        groups.append(ExportVolume(None, None, "", chapters_of(unowned)))
    return Arranged(_newlines(str(work.get("title", ""))), groups)


class ExportSelectionError(ValueError):
    """选的范围不对（没有这一卷、章号越界、一章都没有）。`message` 原样给作者看。"""

    def __init__(self, message: str) -> None:
        super().__init__(message)
        self.message = message


EMPTY_SELECTION = "选中的范围里没有章节"


def select(
    arranged: Arranged,
    scope: ExportScope = "all",
    volume_ids: Sequence[str] = (),
    start: int | None = None,
    end: int | None = None,
) -> Arranged:
    """按范围挑。卷号、章号都还是全书里的那一个。

    - 整本：原样，空卷照出卷名（同原来）。
    - 选卷：只留勾着的那几卷（带空卷的卷名），卷外散章不在任何一卷里，不出。
    - 第几章到第几章：只留号在这一段里的章；卷名只出这一段碰到的那几卷。
    """
    if scope == "all":
        return arranged
    if scope == "volumes":
        wanted = set(volume_ids)
        known = {group.id for group in arranged.groups if group.id is not None}
        if not wanted or not wanted <= known:
            raise ExportSelectionError("选中的卷不在这本书里了")
        groups = [group for group in arranged.groups if group.id in wanted]
        return Arranged(arranged.title, groups)
    total = arranged.chapter_count
    if start is None or end is None or not 1 <= start <= end <= total:
        raise ExportSelectionError(f"章号要在 1 到 {total} 之间，前一个不大于后一个" if total else EMPTY_SELECTION)
    picked: list[ExportVolume] = []
    for group in arranged.groups:
        chapters = [chapter for chapter in group.chapters if start <= chapter.number <= end]
        if chapters:
            picked.append(ExportVolume(group.number, group.id, group.title, chapters))
    return Arranged(arranged.title, picked)


# ---------------------------------------------------------------------------
# TXT
# ---------------------------------------------------------------------------


def render_text(arranged: Arranged) -> str:
    blocks = [arranged.title]
    for group in arranged.groups:
        if group.heading is not None:
            blocks.append(group.heading)
        for chapter in group.chapters:
            blocks.append(chapter.heading)
            if chapter.text:
                blocks.append(chapter.text)
    return "\n\n".join(blocks) + "\n"


def _chapter_text(chapter: ExportChapter) -> str:
    """分章里一章一个 TXT：章名一行、空一行、正文，同整本里那一章的样子。"""
    return f"{chapter.heading}\n\n{chapter.text}\n" if chapter.text else f"{chapter.heading}\n"


def export_manuscript_text(work: Mapping[str, Any]) -> str:
    """Render only the work title, volume/chapter titles, and chapter text (the default export, byte for byte)."""
    return render_text(arrange(work))


# ---------------------------------------------------------------------------
# Word（.docx）：标准库拼 WordprocessingML
# ---------------------------------------------------------------------------

_W = "http://schemas.openxmlformats.org/wordprocessingml/2006/main"
# XML 1.0 不许的字符（除了 \t \n \r 的控制字符、代理项、U+FFFE / U+FFFF）：写进去 Word 打不开，替成 U+FFFD。
_NOT_XML = re.compile("[\x00-\x08\x0b\x0c\x0e-\x1f\ud800-\udfff\ufffe\uffff]")

_CONTENT_TYPES = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">'
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>'
    '<Default Extension="xml" ContentType="application/xml"/>'
    '<Override PartName="/word/document.xml" '
    'ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>'
    '<Override PartName="/word/styles.xml" '
    'ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>'
    '<Override PartName="/word/settings.xml" '
    'ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>'
    '<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>'
    '<Override PartName="/docProps/app.xml" '
    'ContentType="application/vnd.openxmlformats-officedocument.extended-properties+xml"/>'
    "</Types>"
)

_ROOT_RELS = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    '<Relationship Id="rId1" '
    'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" '
    'Target="word/document.xml"/>'
    '<Relationship Id="rId2" '
    'Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" '
    'Target="docProps/core.xml"/>'
    '<Relationship Id="rId3" '
    'Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/extended-properties" '
    'Target="docProps/app.xml"/>'
    "</Relationships>"
)

_DOCUMENT_RELS = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'
    '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" '
    'Target="styles.xml"/>'
    '<Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/settings" '
    'Target="settings.xml"/>'
    "</Relationships>"
)

_SETTINGS = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    f'<w:settings xmlns:w="{_W}"><w:defaultTabStop w:val="420"/>'
    '<w:characterSpacingControl w:val="compressPunctuation"/>'
    '<w:themeFontLang w:val="en-US" w:eastAsia="zh-CN"/></w:settings>'
)

_APP = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    '<Properties xmlns="http://schemas.openxmlformats.org/officeDocument/2006/extended-properties">'
    "<Application>NavelStar</Application></Properties>"
)


def _heading_style(style_id: str, name: str, level: int, size: int, *, center: bool = False) -> str:
    """Word 自己的标题样式：名字用内置的英文名（`heading 1`、`Title`），中文 Word 里显示成「标题 1」「标题」；带大纲级别，导航窗格里看得到。"""
    justify = '<w:jc w:val="center"/>' if center else ""
    return (
        f'<w:style w:type="paragraph" w:styleId="{style_id}"><w:name w:val="{name}"/>'
        '<w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:uiPriority w:val="9"/><w:qFormat/>'
        f'<w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="{size * 12}" w:after="{size * 8}"/>'
        f'<w:ind w:firstLine="0" w:firstLineChars="0"/>{justify}<w:outlineLvl w:val="{level}"/></w:pPr>'
        f'<w:rPr><w:b/><w:bCs/><w:sz w:val="{size}"/><w:szCs w:val="{size}"/></w:rPr></w:style>'
    )


_STYLES = (
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
    f'<w:styles xmlns:w="{_W}">'
    "<w:docDefaults><w:rPrDefault><w:rPr>"
    '<w:rFonts w:ascii="Times New Roman" w:hAnsi="Times New Roman" w:eastAsia="宋体" w:cs="Times New Roman"/>'
    '<w:sz w:val="24"/><w:szCs w:val="24"/><w:lang w:val="en-US" w:eastAsia="zh-CN" w:bidi="ar-SA"/>'
    '</w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="0" w:line="360" w:lineRule="auto"/></w:pPr>'
    "</w:pPrDefault></w:docDefaults>"
    # 正文：首行缩进两个字（按字算，换字号也是两个字）。
    '<w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/>'
    '<w:pPr><w:ind w:firstLineChars="200" w:firstLine="480"/><w:jc w:val="both"/></w:pPr></w:style>'
    + _heading_style("Title", "Title", 0, 44, center=True)
    + _heading_style("Heading1", "heading 1", 0, 36, center=True)
    + _heading_style("Heading2", "heading 2", 1, 30)
    + "</w:styles>"
)


def _run_xml(text: str) -> str:
    """一段里的字：制表符写成 `w:tab`（`word_import` 读回 `\\t`），别的原样放进 `w:t`（留着首尾空格、全角空格）。"""
    parts: list[str] = []
    for index, piece in enumerate(_NOT_XML.sub("\ufffd", text).split("\t")):
        if index:
            parts.append("<w:tab/>")
        if piece:
            parts.append(f'<w:t xml:space="preserve">{escape(piece)}</w:t>')
    return f"<w:r>{''.join(parts)}</w:r>" if parts else ""


def _paragraph(text: str, style: str | None = None) -> str:
    props = f'<w:pPr><w:pStyle w:val="{style}"/></w:pPr>' if style else ""
    return f"<w:p>{props}{_run_xml(text)}</w:p>"


def _body_paragraphs(text: str) -> list[str]:
    """正文：编辑器里一段一个 `w:p`，空段落就是一个空的 `w:p`，不多补、不少给。空章一段都不出（同 TXT 里不出空行）。"""
    if not text:
        return []
    return [_paragraph(line) for line in text.split("\n")]


def _document_xml(paragraphs: list[str]) -> str:
    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
        f'<w:document xmlns:w="{_W}"><w:body>'
        + "".join(paragraphs)
        + '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/>'
        '<w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800" w:header="851" w:footer="992" w:gutter="0"/>'
        "</w:sectPr></w:body></w:document>"
    )


def _core_xml(title: str) -> str:
    return (
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n'
        '<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" '
        'xmlns:dc="http://purl.org/dc/elements/1.1/">'
        f"<dc:title>{escape(_NOT_XML.sub('', title))}</dc:title></cp:coreProperties>"
    )


# 固定的修改时间：同一份书导两次字节一样（zip 里每个文件都记时间，不固定的话每次都不同）。
_ZIP_TIME = (2026, 1, 1, 0, 0, 0)


def _write(archive: zipfile.ZipFile, name: str, data: str | bytes) -> None:
    info = zipfile.ZipInfo(name, date_time=_ZIP_TIME)
    info.compress_type = zipfile.ZIP_DEFLATED
    # 文件名里有中文：置 UTF-8 标志位，解压软件按 UTF-8 认名字。
    info.flag_bits |= 0x800
    archive.writestr(info, data)


def _docx(title: str, paragraphs: list[str]) -> bytes:
    buffer = io.BytesIO()
    with zipfile.ZipFile(buffer, "w") as archive:
        _write(archive, "[Content_Types].xml", _CONTENT_TYPES)
        _write(archive, "_rels/.rels", _ROOT_RELS)
        _write(archive, "word/document.xml", _document_xml(paragraphs))
        _write(archive, "word/_rels/document.xml.rels", _DOCUMENT_RELS)
        _write(archive, "word/styles.xml", _STYLES)
        _write(archive, "word/settings.xml", _SETTINGS)
        _write(archive, "docProps/core.xml", _core_xml(title))
        _write(archive, "docProps/app.xml", _APP)
    return buffer.getvalue()


def render_docx(arranged: Arranged) -> bytes:
    """一整份 Word：书名用「标题」，卷名「标题 1」；章名在有卷的书里是「标题 2」、卷外的散章和没有卷的书是「标题 1」（导航窗格里不挂到最后一卷下面）。"""
    paragraphs = [_paragraph(arranged.title, "Title")]
    for group in arranged.groups:
        if group.heading is not None:
            paragraphs.append(_paragraph(group.heading, "Heading1"))
        chapter_style = "Heading2" if group.heading is not None else "Heading1"
        for chapter in group.chapters:
            paragraphs.append(_paragraph(chapter.heading, chapter_style))
            paragraphs.extend(_body_paragraphs(chapter.text))
    return _docx(arranged.title, paragraphs)


def _chapter_docx(title: str, chapter: ExportChapter) -> bytes:
    return _docx(title, [_paragraph(chapter.heading, "Heading1"), *_body_paragraphs(chapter.text)])


# ---------------------------------------------------------------------------
# 每章一个文件：一个 zip
# ---------------------------------------------------------------------------

# Windows / macOS 文件名里不许的字符，加上控制字符：替成「_」。
_BAD_NAME = re.compile(r'[\\/:*?"<>|\x00-\x1f\x7f]')
_NAME_LIMIT = 80


def safe_name(value: str) -> str:
    """章名、卷名做文件名：不许的字符替掉，首尾的空白和句点去掉（Windows 会自己吃掉末尾的句点），太长的截短。"""
    cleaned = _BAD_NAME.sub("_", unicodedata.normalize("NFC", value)).strip().strip(".").strip()
    return cleaned[:_NAME_LIMIT].rstrip(" .")


def _numbered(kind: str, number: int, width: int, title: str) -> str:
    name = safe_name(title)
    label = f"第{number:0{width}d}{kind}"
    return f"{label} {name}" if name else label


def _unique(name: str, suffix: str, taken: set[str]) -> str:
    """同一个文件夹里不重名（不分大小写，macOS / Windows 默认不分）：重了的后面加「 (2)」「 (3)」。"""
    candidate = f"{name}{suffix}"
    count = 1
    while candidate.casefold() in taken:
        count += 1
        candidate = f"{name} ({count}){suffix}"
    taken.add(candidate.casefold())
    return candidate


def render_chapter_zip(arranged: Arranged, fmt: ExportFormat) -> bytes:
    """每章一个文件：「第012章 章名.txt」，章号补零到全书最大的那个章号的位数，按名字排就是书里的顺序。
    选进来的卷多于一卷时每卷一个文件夹（「第1卷 卷名」，同样补零）；卷外的散章放在最外面。"""
    numbers = [chapter.number for group in arranged.groups for chapter in group.chapters]
    if not numbers:
        raise ExportSelectionError(EMPTY_SELECTION)
    width = len(str(max(numbers)))
    volumes = [group for group in arranged.groups if group.number is not None]
    folders = len(volumes) > 1
    volume_width = len(str(max(group.number or 0 for group in volumes))) if volumes else 1
    suffix = f".{fmt}"
    buffer = io.BytesIO()
    taken_folders: set[str] = set()
    with zipfile.ZipFile(buffer, "w") as archive:
        for group in arranged.groups:
            prefix = ""
            if folders and group.number is not None:
                prefix = _unique(_numbered("卷", group.number, volume_width, group.title), "", taken_folders) + "/"
                _write(archive, prefix, b"")
            taken: set[str] = set()
            for chapter in group.chapters:
                name = prefix + _unique(_numbered("章", chapter.number, width, chapter.title), suffix, taken)
                data = _chapter_text(chapter).encode("utf-8") if fmt == "txt" else _chapter_docx(arranged.title, chapter)
                _write(archive, name, data)
    return buffer.getvalue()


@dataclass(frozen=True)
class ExportArtifact:
    content: bytes
    filename: str
    ascii_filename: str
    media_type: str


DOCX_MEDIA_TYPE = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"


def _scope_label(original: Arranged, picked: Arranged, scope: ExportScope) -> str:
    """文件名后面那一截：整本不加；选卷「（第1、3卷）」；一段章「（第3-10章）」。"""
    if scope == "volumes":
        return "（第" + "、".join(str(group.number) for group in picked.groups if group.number is not None) + "卷）"
    if scope == "range":
        numbers = [chapter.number for group in picked.groups for chapter in group.chapters]
        return f"（第{numbers[0]}章）" if numbers[0] == numbers[-1] else f"（第{numbers[0]}-{numbers[-1]}章）"
    return ""


def export_manuscript(
    work: Mapping[str, Any],
    fmt: ExportFormat = "txt",
    files: ExportFiles = "one",
    scope: ExportScope = "all",
    volume_ids: Sequence[str] = (),
    start: int | None = None,
    end: int | None = None,
) -> ExportArtifact:
    arranged = arrange(work)
    picked = select(arranged, scope, volume_ids, start, end)
    if scope != "all" and picked.chapter_count == 0 and not (scope == "volumes" and picked.groups):
        raise ExportSelectionError(EMPTY_SELECTION)
    stem = f"{arranged.title}{_scope_label(arranged, picked, scope)}"
    if files == "chapters":
        return ExportArtifact(render_chapter_zip(picked, fmt), f"{stem}.zip", "manuscript.zip", "application/zip")
    if fmt == "docx":
        return ExportArtifact(render_docx(picked), f"{stem}.docx", "manuscript.docx", DOCX_MEDIA_TYPE)
    return ExportArtifact(render_text(picked).encode("utf-8"), f"{stem}.txt", "manuscript.txt", "text/plain")


__all__ = [
    "ExportArtifact",
    "ExportSelectionError",
    "arrange",
    "export_manuscript",
    "export_manuscript_text",
    "render_chapter_zip",
    "render_docx",
    "render_text",
    "safe_name",
    "select",
]
