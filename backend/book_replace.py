"""全书替换（EXP-BATCH11 单 30，作者 11-10「做，替换里面可以选择都替换哪些部分」；单子 orders/order-be-book-replace.md，合同 contracts/book-replace.json）。

- **八类，作者自己勾**（fe 11-11 提议、CONTROL 转；`PARTS`）：正文 / 章名 / 章纲 / 卷（卷名 + 卷纲）/ 计划节点（名字、正文、任意值字段）/ 设定卡（卡名、别名、
  说明、各刻说明、任意值字段）/ 关系（值、别名、说明、各刻说明、任意值字段）/ 参考资料（标题、什么时候用、正文）。缺省只勾正文（前端）。
- **一样一行**（`ReplaceRow`）：一章的正文、一张卡的别名、一张卡某一刻的说明、一格字段某一刻的值……各是一行，带 `key`；替换时前端回传取消勾的那几行
  （`excluded`）和勾上的锁着那几行（`lockedIncluded`）——锁着的缺省不换。
- **比对只有一个函数**（`find_matches`）：预览、替换、撤回核对都用它。纯子串、从前往后不重叠、扫的始终是同一份原文（「老鸦」→「老鸦儿」不越换越多）；
  不区分大小写时逐字比（同前端 `findReplace.ts` 的 `matchesAt`：`lower()` 不保长度，不能整串折了再找）。下标是 Python 的码点；节拍范围是 UTF-16，
  挪节拍时换算（`manuscript_structure.utf16_len`）。
- **字段值**：只换任意值（`type == "text"`）；单选 / 多选存的是选项 id，选项文字归分类字段表——命中了只报数（`choiceHits`），不换。
"""
from __future__ import annotations

from typing import Any, Literal

from pydantic import Field

from .app_requests import StrictRequest
from .response_models import ResponseModel

ReplacePart = Literal["text", "chapterTitle", "chapterOutline", "volume", "planNode", "concept", "relation", "material"]
# 八类各管哪几格（`search.SEARCH_FIELDS` 那几格分了组）。
PARTS: dict[str, tuple[str, tuple[str, ...]]] = {
    "text": ("chapter", ("text",)),
    "chapterTitle": ("chapter", ("title",)),
    "chapterOutline": ("chapter", ("outline",)),
    "volume": ("volume", ("title", "outline")),
    "planNode": ("planNode", ("title", "body", "fieldValue")),
    "concept": ("concept", ("title", "aliases", "description", "snapshot", "fieldValue")),
    "relation": ("relation", ("value", "aliases", "description", "snapshot", "fieldValue")),
    "material": ("material", ("title", "useWhen", "body")),
}
# 每一行最多带几段片段（`count` 是全部处数）；片段前后各几个字。
SNIPPETS_PER_ROW = 5
SNIPPET_CONTEXT = 12

RowKind = Literal["chapter", "volume", "planNode", "concept", "relation", "material"]
SkipReason = Literal["chapter_title_invalid", "alias_blank", "alias_duplicate"]


class BookReplaceQuery(StrictRequest):
    find: str = Field(min_length=1, description="要找的字（纯子串，不认正则）")
    replace: str = Field(description="换成什么（可以是空串：删掉）")
    caseSensitive: bool = Field(description="区分大小写；不区分时逐字比")
    parts: list[ReplacePart] = Field(min_length=1, description="勾了哪几类（八类，见合同 parts）")


class BookReplaceBody(BookReplaceQuery):
    revision: int = Field(description="预览回包里的 revision；书在那之后变过 → 409 book_changed")
    excluded: list[str] = Field(description="作者取消勾的那几行的 key（没锁的）")
    lockedIncluded: list[str] = Field(description="锁着、作者勾上的那几行的 key；锁着的不在这里就不换")


class ReplaceSnippet(ResponseModel):
    before: str
    match: str
    after: str


class ReplaceRow(ResponseModel):
    """预览里的一行：一样东西的一格（一章的正文、一张卡的别名、一张卡某一刻的说明、一格任意值字段某一刻的值……）。"""

    key: str
    part: ReplacePart
    kind: RowKind
    id: str
    title: str
    path: str
    field: str
    timePointId: str | None
    slotId: str | None
    slotName: str | None
    count: int
    snippets: list[ReplaceSnippet]
    locked: bool
    skipReason: SkipReason | None


class ChoiceHit(ResponseModel):
    """单选 / 多选那一格的选项文字里命中了（存的是选项 id，不换，只报数）。"""

    kind: RowKind
    id: str
    title: str
    slotId: str
    slotName: str
    timePointId: str | None
    count: int


class BookReplacePreview(ResponseModel):
    revision: int
    rows: list[ReplaceRow]
    choiceHits: list[ChoiceHit]
    counts: dict[str, int]


class BookReplaceResult(ResponseModel):
    revision: int
    replaceId: str
    beforeVersionId: str
    counts: dict[str, int]
    rows: int


class BookReplaceStale(ResponseModel):
    """预览之后书变过（`POST /book-replace` 的 409）：书一格不动，前端重新预览。"""

    error: Literal["book_changed"]
    detail: str
    revision: int


class ReplaceRowRef(ResponseModel):
    key: str
    part: ReplacePart
    kind: RowKind
    id: str
    title: str
    field: str
    timePointId: str | None
    slotId: str | None


class BookReplaceUndone(ResponseModel):
    revision: int
    restored: int
    alreadyModified: list[ReplaceRowRef]


class BookReplaceMissing(ResponseModel):
    """撤回时认不得这个 replaceId（`POST /book-replace/{replace_id}/undo` 的 404），或已经撤回过（409）。"""

    error: Literal["replace_not_found", "already_undone"]
    detail: str


def find_matches(text: str, needle: str, case_sensitive: bool) -> list[tuple[int, int]]:
    """`needle` 在 `text` 里的每一处（码点下标，左闭右开），从前往后、互不重叠；扫的始终是同一份原文。预览、替换、撤回都用这一个。"""
    if not needle:
        return []
    out: list[tuple[int, int]] = []
    size, at = len(needle), 0
    while at + size <= len(text):
        if case_sensitive:
            hit = text.startswith(needle, at)
        else:
            hit = all(text[at + index] == needle[index] or text[at + index].lower() == needle[index].lower() for index in range(size))
        if hit:
            out.append((at, at + size))
            at += size
        else:
            at += 1
    return out


def replaced(text: str, matches: list[tuple[int, int]], replacement: str) -> str:
    """把 `matches` 那几处（`find_matches` 给的）都换成 `replacement`；不再在换出来的字里找。"""
    pieces: list[str] = []
    cursor = 0
    for start, end in matches:
        pieces += [text[cursor:start], replacement]
        cursor = end
    pieces.append(text[cursor:])
    return "".join(pieces)


def _not_ready() -> Any:
    # IFACE 那一笔的占位（单子「实现可以半成品」）：形状先定、合同和 schema.ts 先交给前端；实现在后面几笔。
    from fastapi.responses import JSONResponse

    return JSONResponse(status_code=501, content={"error": "not_ready", "detail": "全书替换还在做"})


def preview(package: str, query: BookReplaceQuery) -> Any:
    return _not_ready()


def replace_book(package: str, body: BookReplaceBody) -> Any:
    return _not_ready()


def undo_replace(package: str, replace_id: str) -> Any:
    return _not_ready()
