"""设置里「用量」那一页的接口（EXPORTUSE 第 2 节，口径在 `backend/usage_summary.py` 头上）。

页面先要书单（`GET /usage/books`，只列名字、不开任何一本），把框画出来；再一本一本要数（`GET /usage/book`），哪一本先回先填哪一行。
一本读不出来只那一本回 `unreadable`，不让整页失败。单价是全局设置（`GET` / `PUT /usage/prices`），金额由页面照单价现算。
"""

from __future__ import annotations

import re
import sqlite3
from typing import Any

from fastapi import FastAPI, HTTPException
from pydantic import Field

from ..app_requests import StrictRequest
from ..response_models import ResponseModel
from ..settings import set_usage_price, usage_prices, works_root
from ..storage import PACKAGE_SUFFIX, PackageError, load_package_detail, package_names
from ..usage_summary import UsageUnreadable, book_usage, this_month
from .common import skips_history_point

_MONTH = re.compile(r"\d{4}-(0[1-9]|1[0-2])")


class UsageBookName(ResponseModel):
    name: str = Field(description="作品文件夹里的名字（带 .navelstar），同 `GET /packages`。")
    title: str = Field(description="先给文件夹名去掉后缀；真书名在 `GET /usage/book` 回来时换上。")


class UsageBooks(ResponseModel):
    month: str = Field(description="这台机器本地日历上的这个月（YYYY-MM），页面缺省选它。")
    books: list[UsageBookName]


class UsageCell(ResponseModel):
    total: int = Field(description="服务商回了的那几轮加起来。")
    unknown_rounds: int = Field(description="几轮服务商没回这一格（不知道，没当 0 加）。")


class UsageModelRow(ResponseModel):
    model: str = Field(description="模型名（同气泡底下那个）；空串是不知道用的哪个模型（很早的旧轮次）。")
    rounds: int = Field(description="几轮：一轮对话、一次写正文 / 改写 / 起标题 / 压缩 / 替身 / 整理各算一轮。")
    unrecorded_rounds: int = Field(description="其中几轮四样 token 服务商一样都没回（没有记录）。")
    input_tokens: UsageCell = Field(description="输入（服务商报的总数，含缓存读、缓存写的那部分）。")
    output_tokens: UsageCell
    cache_read_tokens: UsageCell
    cache_write_tokens: UsageCell
    kinds: dict[str, int] = Field(description="几轮各是哪一步：chat / writer / persona / title / compaction / auto_step / organizer。")


class UsageBook(ResponseModel):
    name: str
    title: str
    month: str
    unreadable: bool = Field(description="这一本的协作库读不出来：`rows` 是空的，那一行说读不出来。")
    rows: list[UsageModelRow]


class UsagePrice(ResponseModel):
    input: float | None = Field(description="每百万 token 的单价；空着是没填。")
    output: float | None
    cache_read: float | None
    cache_write: float | None
    currency: str = Field(description="货币，作者自己写的（USD、CNY、¥……），空串是没写。")


class UsagePriceEntry(UsagePrice):
    model: str


class UsagePrices(ResponseModel):
    prices: list[UsagePriceEntry]


class UsagePriceInput(StrictRequest):
    input: float | None = Field(default=None, ge=0, le=1_000_000)
    output: float | None = Field(default=None, ge=0, le=1_000_000)
    cacheRead: float | None = Field(default=None, ge=0, le=1_000_000)
    cacheWrite: float | None = Field(default=None, ge=0, le=1_000_000)
    currency: str = Field(default="", max_length=8)


class UsagePriceBody(StrictRequest):
    model: str = Field(min_length=1, max_length=200)
    price: UsagePriceInput | None = None


def _prices_view() -> dict[str, Any]:
    return {"prices": [{"model": model, **price} for model, price in sorted(usage_prices().items())]}


def _month(value: str | None) -> str:
    if value is None:
        return this_month()
    if not _MONTH.fullmatch(value):
        raise HTTPException(status_code=400, detail="month must be YYYY-MM")
    return value


def register(app: FastAPI) -> None:
    @app.get("/usage/books", response_model=None, responses={200: {"model": UsageBooks}})
    def usage_books() -> dict[str, Any]:
        # 只列作品文件夹里的名字，不开任何一本：页面先把框画出来（书多时也不卡）。
        root = works_root().expanduser().resolve()
        names = package_names(root) if root.is_dir() else []
        return {"month": this_month(), "books": [{"name": name, "title": name.removesuffix(PACKAGE_SUFFIX)} for name in names]}

    @app.get("/usage/book", response_model=None, responses={200: {"model": UsageBook}})
    def usage_book(name: str, month: str | None = None) -> dict[str, Any]:
        # 一本书这个月的数：协作库只读打开（不建表、不升级、不改修改时间）。读不出来回 `unreadable`，不是 500。
        picked = _month(month)
        root = works_root().expanduser().resolve()
        if not root.is_dir() or name not in package_names(root):
            raise HTTPException(status_code=404, detail="book not found")
        package = root / name
        title = name.removesuffix(PACKAGE_SUFFIX)
        try:
            title = str(load_package_detail(package)["title"]) or title
        except (OSError, PackageError, KeyError, ValueError, sqlite3.Error):
            pass  # 书名读不出来不拦用量，照文件夹名
        try:
            rows = book_usage(package, picked)
        except UsageUnreadable:
            return {"name": name, "title": title, "month": picked, "unreadable": True, "rows": []}
        return {"name": name, "title": title, "month": picked, "unreadable": False, "rows": rows}

    @app.get("/usage/prices", response_model=None, responses={200: {"model": UsagePrices}})
    def get_usage_prices() -> dict[str, Any]:
        return _prices_view()

    @app.put("/usage/prices", response_model=None, responses={200: {"model": UsagePrices}})
    @skips_history_point  # 单价：只动这台电脑的设置，不碰书
    def put_usage_price(body: UsagePriceBody) -> dict[str, Any]:
        # 填 / 改一个模型的单价；`price: null` 或输入输出都空着 = 清掉。用量记录一笔不动。
        set_usage_price(body.model, None if body.price is None else body.price.model_dump())
        return _prices_view()


__all__ = ["register"]
