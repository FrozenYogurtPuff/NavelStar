"""Word 文档（.docx / .doc / 金山 WPS 的 .wps）读成纯文本，一段一行。

作者 2026-09-29：「做一个从word文档导入的功能，解析方案可以和txt保持类似。word文档包括doc、docx和wps」。

**这里只负责变成纯文本。** 拆卷拆章、预览、改判、导入全走 TXT 那一条路（`txt_import.split_manuscript`），不另写一套：
Word 里的「第十二章 逃（上）」和 TXT 里的同一行，认不认、怎么认，只该有一种说法。

**按文件内容认格式，不按扩展名**：

- zip、里面有 `word/document.xml` → docx；
- OLE 复合文件、里面有 `WordDocument` 流 → Word 97–2003 的 .doc。金山 WPS 的 .wps 也是这个格式，走同一条路；
- OLE、没有 `WordDocument`、有 `CONTENTS` → Microsoft Works 的 .wps，读不了；
- OLE、有 `EncryptedPackage` → 设了密码的 docx；
- 别的一律「不是 Word 文档」。

只用标准库（`zipfile`、`xml.etree`、`struct`）：便携版里原生依赖越少越好，OLE 也自己读，不引 `olefile`。

认不出、或者认得出但读不了的，抛 `WordImportError`（`code` + 一句人话），路由翻成 400。
"""
from __future__ import annotations

import io
import struct
import xml.etree.ElementTree as ET
import zipfile
from collections.abc import Callable
from typing import Literal

WordFormat = Literal["docx", "doc"]

NOT_WORD = "这个文件不是 Word 文档，换成 TXT，或者在 Word / WPS 里另存为 docx 再导入。"
ENCRYPTED = "这份文档设了打开密码，读不了。先在 Word / WPS 里去掉密码（或者另存一份不带密码的 docx）再导入。"
OLD_WORD = "这是 Word 95 或更早的老格式，读不了。在 Word / WPS 里打开、另存为 docx 再导入。"
WORKS = "这是 Microsoft Works 的 .wps 文档，不是 Word 格式，读不了。在 Works 或 Word 里另存为 docx 再导入。"
EMPTY = "这份文档里一个字都没读出来（可能全是图片），没有可以导入的正文。"
BROKEN = "这份 Word 文档读到一半读不下去了，可能文件不完整或者已经损坏。在 Word / WPS 里打开、另存为 docx 再导入。"
TOO_LARGE = "这份 Word 文档解开之后太大了（正文部分超过 512 MB），读不了。"


class WordImportError(ValueError):
    """认不出、或者读不了。`code` 给程序认，`message` 原样给作者看。"""

    def __init__(self, code: str, message: str) -> None:
        super().__init__(message)
        self.code = code
        self.message = message


def extract_word_text(data: bytes, filename: str) -> dict[str, str]:
    """文件字节 → `{text, filename, format}`。`text` 一段一行，交给 `split_manuscript`。"""
    fmt: WordFormat
    if data[:4] == b"PK\x03\x04":
        text = _docx_text(data)
        fmt = "docx"
    elif data[:8] == _CFB_SIGNATURE:
        cfb = _CompoundFile(data)
        if cfb.has("EncryptedPackage") or cfb.has("EncryptionInfo"):
            raise WordImportError("encrypted", ENCRYPTED)
        if cfb.has("WordDocument"):
            text = _doc_text(cfb)
            fmt = "doc"
        elif cfb.has("CONTENTS"):
            raise WordImportError("works", WORKS)
        else:
            raise WordImportError("not_word", NOT_WORD)
    else:
        raise WordImportError("not_word", NOT_WORD)
    if not text.strip():
        raise WordImportError("empty", EMPTY)
    return {"text": text, "filename": filename, "format": fmt}


# ---------------------------------------------------------------------------
# docx：zip + document.xml
# ---------------------------------------------------------------------------

_W_NAMESPACES = {
    "http://schemas.openxmlformats.org/wordprocessingml/2006/main",
    # ISO/IEC 29500 Strict 那一版的命名空间，Word「另存为严格 Open XML」出来的就是它。
    "http://purl.oclc.org/ooxml/wordprocessingml/main",
}
_MC_NAMESPACE = "http://schemas.openxmlformats.org/markup-compatibility/2006"
_MAX_DOCUMENT_XML = 512 * 1024 * 1024


def _split_tag(tag: str) -> tuple[str, str]:
    if tag.startswith("{"):
        namespace, _, local = tag[1:].partition("}")
        return namespace, local
    return "", tag


def _docx_text(data: bytes) -> str:
    try:
        archive = zipfile.ZipFile(io.BytesIO(data))
    except zipfile.BadZipFile as exc:
        raise WordImportError("not_word", NOT_WORD) from exc
    with archive:
        try:
            info = archive.getinfo("word/document.xml")
        except KeyError as exc:
            raise WordImportError("not_word", NOT_WORD) from exc
        if info.file_size > _MAX_DOCUMENT_XML:
            raise WordImportError("too_large", TOO_LARGE)
        try:
            root = ET.fromstring(archive.read(info))
        except (zipfile.BadZipFile, ET.ParseError, EOFError, OSError) as exc:
            raise WordImportError("broken", BROKEN) from exc
    body = next((child for child in root if _split_tag(child.tag)[1] == "body"), None)
    if body is None:
        raise WordImportError("broken", BROKEN)
    walker = _DocxWalker()
    walker.block(body)
    return "\n".join(walker.lines)


class _DocxWalker:
    """按阅读顺序走 `document.xml` 的正文。

    - 每个 `w:p` 一行；段内 `w:br` / `w:cr` 换行，`w:tab` 是一个制表符（`split_manuscript` 会把行首空白去掉，段中的照留）。
    - 删除的修订（`w:del`、`w:moveFrom`）整块不要；插入的修订（`w:ins`、`w:moveTo`）照读。
    - 域：`w:instrText`（域代码）不要，域结果要。复杂域靠 `w:fldChar` 的 begin / separate / end 记一个栈——只有所有外层都走到
      「结果」那一半时，字才算正文；`w:fldSimple` 里面本来就只有结果。
    - 表格：每个单元格里的段落按阅读顺序各成一行（嵌套表格同理）。
    - 文本框：`mc:AlternateContent` 只取第一个 `mc:Choice`（没有才取 `mc:Fallback`），同一个框不读两遍；框里的段落接在它所在那一段后面。
    - 页眉页脚、脚注尾注、批注在别的部件里，根本不读；正文里那几个引用记号跳过。注音（`w:rt`）不要，只留被注的字。
    """

    def __init__(self) -> None:
        self.lines: list[str] = []
        self.fields: list[str] = []

    def _in_code(self) -> bool:
        return any(state == "code" for state in self.fields)

    def block(self, container: ET.Element) -> None:
        for child in container:
            namespace, name = _split_tag(child.tag)
            if namespace == _MC_NAMESPACE and name == "AlternateContent":
                chosen = _alternate(child)
                if chosen is not None:
                    self.block(chosen)
                continue
            if namespace not in _W_NAMESPACES:
                continue
            if name == "p":
                self.paragraph(child)
            elif name in ("tbl", "tr", "tc", "sdtContent", "customXml", "ins", "moveTo"):
                self.block(child)
            elif name == "sdt":
                content = next((one for one in child if _split_tag(one.tag)[1] == "sdtContent"), None)
                if content is not None:
                    self.block(content)
            # sectPr、bookmarkStart、tblPr、trPr、tcPr、del、moveFrom……：不是正文。

    def paragraph(self, paragraph: ET.Element) -> None:
        buffer: list[str] = []
        boxes: list[str] = []
        self.inline(paragraph, buffer, boxes)
        self.lines.append("".join(buffer))
        self.lines.extend(boxes)

    def inline(self, element: ET.Element, buffer: list[str], boxes: list[str]) -> None:
        for child in element:
            namespace, name = _split_tag(child.tag)
            if namespace == _MC_NAMESPACE:
                if name == "AlternateContent":
                    chosen = _alternate(child)
                    if chosen is not None:
                        self.inline(chosen, buffer, boxes)
                continue
            if namespace in _W_NAMESPACES:
                if name in ("del", "moveFrom", "pPr", "rPr", "instrText", "delText", "delInstrText", "rt"):
                    continue
                if name in ("footnoteReference", "endnoteReference", "commentReference", "annotationRef", "softHyphen"):
                    continue
                if name == "fldChar":
                    kind = _w_attr(child, "fldCharType")
                    if kind == "begin":
                        self.fields.append("code")
                    elif kind == "separate" and self.fields:
                        self.fields[-1] = "result"
                    elif kind == "end" and self.fields:
                        self.fields.pop()
                    continue
                if name == "t":
                    if not self._in_code():
                        buffer.append(child.text or "")
                    continue
                if name == "tab":
                    if not self._in_code():
                        buffer.append("\t")
                    continue
                if name in ("br", "cr"):
                    if not self._in_code():
                        buffer.append("\n")
                    continue
                if name == "noBreakHyphen":
                    if not self._in_code():
                        buffer.append("-")
                    continue
                if name == "txbxContent":
                    held = self.lines
                    self.lines = []
                    self.block(child)
                    boxes.extend(self.lines)
                    self.lines = held
                    continue
                if name == "p":
                    # 段落里又套了段落（少见，比如内容控件里的整段）：各成一行，接在后面。
                    held = self.lines
                    self.lines = []
                    self.paragraph(child)
                    boxes.extend(self.lines)
                    self.lines = held
                    continue
            self.inline(child, buffer, boxes)


def _alternate(element: ET.Element) -> ET.Element | None:
    """`mc:AlternateContent` 里取一份：第一个 `mc:Choice`，没有才取 `mc:Fallback`。两份说的是同一个东西。"""
    fallback = None
    for child in element:
        namespace, name = _split_tag(child.tag)
        if namespace != _MC_NAMESPACE:
            continue
        if name == "Choice":
            return child
        if name == "Fallback" and fallback is None:
            fallback = child
    return fallback


def _w_attr(element: ET.Element, name: str) -> str | None:
    for namespace in _W_NAMESPACES:
        value = element.get(f"{{{namespace}}}{name}")
        if value is not None:
            return value
    return None


# ---------------------------------------------------------------------------
# OLE 复合文件（[MS-CFB]），标准库自己读
# ---------------------------------------------------------------------------

_CFB_SIGNATURE = b"\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1"
_MAXREGSECT = 0xFFFFFFFA
_ENDOFCHAIN = 0xFFFFFFFE
_FREESECT = 0xFFFFFFFF


class _CompoundFile:
    """只读、只认按名字取流。坏文件（越界、链成环）一律 `BROKEN`，不让 Python 的异常漏给作者。"""

    def __init__(self, data: bytes) -> None:
        self.data = data
        if len(data) < 512:
            raise WordImportError("broken", BROKEN)
        sector_shift, mini_shift = struct.unpack_from("<HH", data, 0x1E)
        if not 7 <= sector_shift <= 16 or not 1 <= mini_shift < sector_shift:
            raise WordImportError("broken", BROKEN)
        self.sector_size = 1 << sector_shift
        self.mini_size = 1 << mini_shift
        (fat_count, dir_start, _transaction, self.mini_cutoff, minifat_start, minifat_count, difat_start, difat_count) = (
            struct.unpack_from("<IIIIIIII", data, 0x2C)
        )
        difat = list(struct.unpack_from("<109I", data, 0x4C))
        seen: set[int] = set()
        sector = difat_start
        per_sector = self.sector_size // 4
        for _ in range(difat_count):
            if sector >= _MAXREGSECT or sector in seen:
                break
            seen.add(sector)
            entries = struct.unpack_from(f"<{per_sector}I", self._sector(sector))
            difat.extend(entries[:-1])
            sector = entries[-1]
        fat_sectors = [one for one in difat if one < _MAXREGSECT][:fat_count]
        self.fat: list[int] = []
        for one in fat_sectors:
            self.fat.extend(struct.unpack_from(f"<{per_sector}I", self._sector(one)))
        directory = self._chain_bytes(dir_start, self.fat, self._sector)
        self.entries: dict[str, tuple[int, int, int]] = {}
        root: tuple[int, int, int] | None = None
        for offset in range(0, len(directory) - 127, 128):
            name_length = struct.unpack_from("<H", directory, offset + 64)[0]
            kind = directory[offset + 66]
            if kind not in (1, 2, 5) or not 2 <= name_length <= 64:
                continue
            name = directory[offset : offset + name_length - 2].decode("utf-16-le", errors="replace")
            start = struct.unpack_from("<I", directory, offset + 116)[0]
            size = struct.unpack_from("<Q", directory, offset + 120)[0]
            if self.sector_size == 512:
                size &= 0xFFFFFFFF
            entry = (kind, start, size)
            if kind == 5 and root is None:
                root = entry
            else:
                # 名字不分大小写（[MS-CFB] 2.6.4）；同名的只认先出现的那一个（正文流都在根下，排在前面）。
                self.entries.setdefault(name.lower(), entry)
        if root is None:
            raise WordImportError("broken", BROKEN)
        # mini 流本身挂在根目录那条链上。
        self.root_start = root[1]
        self.ministream = self._chain_bytes(root[1], self.fat, self._sector)[: root[2]]
        self.minifat: list[int] = []
        if minifat_count:
            raw = self._chain_bytes(minifat_start, self.fat, self._sector)
            self.minifat = list(struct.unpack_from(f"<{len(raw) // 4}I", raw))

    def _sector(self, index: int) -> bytes:
        start = (index + 1) * self.sector_size
        end = start + self.sector_size
        if index >= _MAXREGSECT or end > len(self.data):
            raise WordImportError("broken", BROKEN)
        return self.data[start:end]

    def _mini_sector(self, index: int) -> bytes:
        start = index * self.mini_size
        end = start + self.mini_size
        if end > len(self.ministream):
            raise WordImportError("broken", BROKEN)
        return self.ministream[start:end]

    @staticmethod
    def _chain_bytes(start: int, table: list[int], read: Callable[[int], bytes]) -> bytes:
        """顺着分配表（FAT 或 mini FAT）把一条链读出来。链成环、指到表外，都算坏文件。"""
        chunks: list[bytes] = []
        seen: set[int] = set()
        sector = start
        while sector < _MAXREGSECT:
            if sector in seen or sector >= len(table):
                raise WordImportError("broken", BROKEN)
            seen.add(sector)
            chunks.append(read(sector))
            sector = table[sector]
        if sector not in (_ENDOFCHAIN, _FREESECT):
            raise WordImportError("broken", BROKEN)
        return b"".join(chunks)

    def has(self, name: str) -> bool:
        return name.lower() in self.entries

    def stream(self, name: str) -> bytes | None:
        entry = self.entries.get(name.lower())
        if entry is None or entry[0] != 2:
            return None
        _kind, start, size = entry
        if size < self.mini_cutoff:
            raw = self._chain_bytes(start, self.minifat, self._mini_sector)
        else:
            raw = self._chain_bytes(start, self.fat, self._sector)
        if len(raw) < size:
            raise WordImportError("broken", BROKEN)
        return raw[:size]


# ---------------------------------------------------------------------------
# .doc / 金山 .wps：[MS-DOC] 的分段表
# ---------------------------------------------------------------------------

_FIB_IDENT = 0xA5EC
# Word 97 起 FibBase.nFib 都是 0x00C1（后来的版本另在 FibRgCswNew 里记）；Word 6 / 95 是 0x0065–0x0069。
_NFIB_WORD97 = 0x00C1
_FLAG_ENCRYPTED = 0x0100
_FLAG_TABLE_1 = 0x0200
_FLAG_OBFUSCATED = 0x8000
# FibRgFcLcb97 里 fcClx / lcbClx 是第 34 对（下标 33）。
_CLX_PAIR = 33
# FibRgLw97 里 ccpText 是第 4 个（下标 3）：主文档有几个字符。脚注、页眉、批注、文本框的字符排在它后面，不取。
_CCP_TEXT = 3


def _doc_text(cfb: _CompoundFile) -> str:
    word = cfb.stream("WordDocument")
    if word is None or len(word) < 0x22:
        raise WordImportError("broken", BROKEN)
    ident, nfib = struct.unpack_from("<HH", word, 0)
    if ident != _FIB_IDENT:
        raise WordImportError("broken", BROKEN)
    flags = struct.unpack_from("<H", word, 0x0A)[0]
    if nfib < _NFIB_WORD97:
        raise WordImportError("word95", OLD_WORD)
    if flags & (_FLAG_ENCRYPTED | _FLAG_OBFUSCATED):
        raise WordImportError("encrypted", ENCRYPTED)
    try:
        at = 0x20
        csw = struct.unpack_from("<H", word, at)[0]
        at += 2 + csw * 2
        cslw = struct.unpack_from("<H", word, at)[0]
        lw = at + 2
        ccp_text = struct.unpack_from("<i", word, lw + _CCP_TEXT * 4)[0]
        at = lw + cslw * 4
        cb_fclcb = struct.unpack_from("<H", word, at)[0]
        if cb_fclcb <= _CLX_PAIR:
            raise WordImportError("broken", BROKEN)
        fc_clx, lcb_clx = struct.unpack_from("<II", word, at + 2 + _CLX_PAIR * 8)
    except struct.error as exc:
        raise WordImportError("broken", BROKEN) from exc
    table = cfb.stream("1Table" if flags & _FLAG_TABLE_1 else "0Table")
    if table is None or fc_clx + lcb_clx > len(table) or ccp_text < 0:
        raise WordImportError("broken", BROKEN)
    pieces = _pieces(table[fc_clx : fc_clx + lcb_clx])
    chars: list[str] = []
    for cp_start, cp_end, fc_raw in pieces:
        if cp_start >= ccp_text:
            break
        cp_end = min(cp_end, ccp_text)
        count = cp_end - cp_start
        if count <= 0:
            continue
        fc = fc_raw & 0x3FFFFFFF
        if fc_raw & 0x40000000:
            # 压缩分段：一个字一个字节（8 位），偏移要除以 2。中文不会在这种分段里。
            start = fc // 2
            raw = word[start : start + count]
            if len(raw) < count:
                raise WordImportError("broken", BROKEN)
            chars.append(_decode_compressed(raw))
        else:
            raw = word[fc : fc + count * 2]
            if len(raw) < count * 2:
                raise WordImportError("broken", BROKEN)
            chars.append(raw.decode("utf-16-le", errors="replace"))
    return _clean_doc_text("".join(chars))


def _pieces(clx: bytes) -> list[tuple[int, int, int]]:
    """Clx：若干个 Prc（`0x01`，跳过），然后一个 Pcdt（`0x02` + lcb + PlcPcd）。PlcPcd = n+1 个 CP + n 个 8 字节的 Pcd。"""
    at = 0
    try:
        while at < len(clx):
            if clx[at] == 0x01:
                at += 3 + struct.unpack_from("<H", clx, at + 1)[0]
                continue
            if clx[at] != 0x02:
                break
            lcb = struct.unpack_from("<I", clx, at + 1)[0]
            plc = clx[at + 5 : at + 5 + lcb]
            count = (len(plc) - 4) // 12
            if count <= 0:
                break
            cps = struct.unpack_from(f"<{count + 1}I", plc)
            base = (count + 1) * 4
            return [
                (cps[index], cps[index + 1], struct.unpack_from("<I", plc, base + index * 8 + 2)[0])
                for index in range(count)
            ]
    except struct.error as exc:
        raise WordImportError("broken", BROKEN) from exc
    raise WordImportError("broken", BROKEN)


def _decode_compressed(raw: bytes) -> str:
    """8 位分段：[MS-DOC] 2.9.73 那张表就是 Windows-1252；1252 里没定义的那几个字节按 Latin-1 原样读。"""
    out: list[str] = []
    for byte in raw:
        try:
            out.append(bytes((byte,)).decode("cp1252"))
        except UnicodeDecodeError:
            out.append(chr(byte))
    return "".join(out)


def _clean_doc_text(text: str) -> str:
    """.doc 正文里的特殊字符（[MS-DOC] 2.8.25）：

    - `\\r` 分段、`\\x0b` 手动换行、`\\x0c` 分页 / 分节 → 换行；
    - `\\x07` 单元格结束 → 换行；紧跟在单元格结束后面的那个 `\\x07` 是行结束，不再多一行（docx 那边每个单元格一段，行没有自己的一行）；
    - 域 `\\x13 代码 \\x14 结果 \\x15`：只留结果（嵌套的域照栈走，所有外层都在结果那一半才算正文）；
    - `\\x1e`（不断行连字符）→ `-`，`\\x1f`（可选连字符）删掉；
    - `\\x01` `\\x08` 等对象、图片、脚注引用的占位，以及别的控制字符，删掉（`\\t` 留着）。
    """
    out: list[str] = []
    fields: list[str] = []
    after_cell = False
    for char in text:
        code = ord(char)
        if char == "\x13":
            fields.append("code")
            continue
        if char == "\x14":
            if fields:
                fields[-1] = "result"
            continue
        if char == "\x15":
            if fields:
                fields.pop()
            continue
        if any(state == "code" for state in fields):
            continue
        if char == "\x07":
            if not after_cell:
                out.append("\n")
            after_cell = not after_cell
            continue
        after_cell = False
        if char in "\r\x0b\x0c":
            out.append("\n")
        elif char == "\x1e":
            out.append("-")
        elif char == "\t" or code >= 0x20:
            out.append(char)
        # 其余控制字符（\x01 \x08 \x02 \x05 \x1f \x00……）：占位，不是字。
    return "".join(out)
