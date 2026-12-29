"""全书搜索与替换的接口（EXP-BATCH46 第 6 条从 `app.py` 的 `create_app` 原样搬来）。

`app.create_app` 按顺序调各区域的 `register(app)`：路由挂上去的先后就是 OpenAPI 里的先后，别挪。
"""

from __future__ import annotations

from typing import Annotated, Any

from fastapi import FastAPI, Query

from .. import book_replace as _book_replace
from ..book_replace import (
    BookReplaceBody,
    BookReplaceMissing,
    BookReplacePreview,
    BookReplaceQuery,
    BookReplaceResult,
    BookReplaceStale,
    BookReplaceUndone,
)
from ..daily_words import not_writing
from ..response_models import SearchResults
from ..search import DEFAULT_SEARCH_LIMIT, MAX_SEARCH_RESULTS, search_work
from ..storage import load_search_work
from .common import package_selector, skips_history_point, takes_history_point


def register(app: FastAPI) -> None:
    """全书搜索与替换：挂到 `app` 上（`create_app` 调；`selected_package` 同原来 `create_app` 里那一个）。"""
    selected_package = package_selector(app)

    @app.get(
        "/search", response_model=None, responses={200: {"model": SearchResults}}
    )
    def search_current_work(
        q: str = "",
        # 每一类最多几条（单子 FINDWRITE 第 1 节；~~整次一共几条~~）。
        limit: Annotated[int, Query(ge=1, le=MAX_SEARCH_RESULTS)] = DEFAULT_SEARCH_LIMIT,
        package: str | None = None,
    ) -> dict[str, Any]:
        target = selected_package(package)
        if not q.strip():
            # 空词不读整本书（EXP-BATCH45 第 3 条）：每次打开搜索面板都是空词。回包和 search_work 碰到空词时一样。
            return search_work({}, q, limit)
        return search_work(load_search_work(target), q, limit)

    # ~~`GET /search/semantic`（按意思找）~~：作者 10-26 定删掉嵌入模型（第 2f 步，`docs/调研-分层索引替换上下文检索-20261025.md` 第八节）。

    # 全书替换（EXP-BATCH11 单 30，合同 contracts/book-replace.json，`book_replace.py`）：预览只读（`history_write_guard` 跳过）；替换一个写事务、先存「替换前」；
    # 撤回只撤那一次换掉的、之后改过的列出来。注释不写 docstring：docstring 进 OpenAPI。
    @app.post("/book-replace/preview", response_model=None, responses={200: {"model": BookReplacePreview}})
    @skips_history_point  # 预览：只算会换掉哪些，一个字不写（Preview and collaboration-only actions must not create work history.）
    def post_book_replace_preview(body: BookReplaceQuery, package: str | None = None) -> Any:
        return _book_replace.preview(str(selected_package(package)), body)

    @app.post("/book-replace", response_model=None, responses={200: {"model": BookReplaceResult}, 409: {"model": BookReplaceStale}})
    @takes_history_point
    def post_book_replace(body: BookReplaceBody, package: str | None = None) -> Any:
        # 全书替换不算今天写的字（CHAPTERSTATE 第 2 节）：换完前后全书差多少，「今日」的起点挪多少；撤销同。
        target = str(selected_package(package))
        with not_writing(target):
            return _book_replace.replace_book(target, body)

    @app.post(
        "/book-replace/{replace_id}/undo", response_model=None,
        responses={200: {"model": BookReplaceUndone}, 404: {"model": BookReplaceMissing}, 409: {"model": BookReplaceMissing}},
    )
    @takes_history_point
    def post_book_replace_undo(replace_id: str, package: str | None = None) -> Any:
        target = str(selected_package(package))
        with not_writing(target):
            return _book_replace.undo_replace(target, replace_id)
