"""几个区域共用的：类、`_base_of`、按 `?package=` 取书的 `package_selector`（EXP-BATCH46 第 6 条从 `app.py` 原样搬来），
和写接口上「打不打当天第一次改动前那个点」的标记。

这里不许 import `backend.app`（`app.py` 要 import 这里）。
"""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any, TypeVar, cast

from fastapi import FastAPI
from pydantic import BaseModel

from ..app_requests import StrictRequest


class TitleBase(StrictRequest):
    title: str


class PackageGenerationConflict(Exception):
    def __init__(self, status_code: int, error: str, detail: str) -> None:
        self.status_code = status_code
        self.error = error
        self.detail = detail


class NoPackageSelectedError(Exception):
    """The process is running without a currently selected work package."""


class PackageNotInWorksRootError(Exception):
    """`?package=` 指的既不是作品文件夹里的书，也不是开着的那一本（`package_param_guard`）。"""


def _base_of(body: BaseModel) -> dict[str, Any] | None:
    """请求体里的 `base`（BASECHECK）：只要作者那一页真给了的那几格（`exclude_unset`），`null` 照原样留着（「原来没有」）。没带 = `None`。"""
    held = getattr(body, "base", None)
    if held is None:
        return None
    return cast(dict[str, Any], held.model_dump(exclude_unset=True))


def package_selector(app: FastAPI) -> Callable[[str | None], Path]:
    """原来 `create_app` 里那个 `selected_package`：`?package=` 给了就用它，没给就用开着的那一本，都没有就 `NoPackageSelectedError`。

    各区域的 `register(app)` 头一句 `selected_package = package_selector(app)`，路由里照旧调 `selected_package(package)`。
    """

    def selected_package(package: str | None) -> Path:
        selected = Path(package).expanduser() if package else app.state.default_package
        if selected is None:
            raise NoPackageSelectedError
        return selected

    return selected_package


# ── 写接口打不打「当天第一次改动前」那个点（EXP-BATCH46 第 6 条）──
# ~~`app.history_write_guard` 里一长串路径字符串~~：新加一个不改书的写接口，忘了登记就会悄悄多打一个点。改成标在路由上：
# 每一条写接口（POST / PUT / PATCH / DELETE）在 `@app.post(...)` 下面贴一个，`history_write_guard` 照它办；
# `backend/tests/test_history_point_marks.py` 列出全部写路由，有一条没标就红。
# 「打点」= 进路由之前先打那个点（打不成记一行日志、照样往下写），这一笔也算书的一笔写入（每小时自动保存、自动备份从这里起算）。
# 「不打点」= 两样都不做：预览、只读的计算、只动协作库或这台电脑的设置、历史自己的操作、自己在里面打点的那几条。为什么不打写在标记旁边。
HISTORY_POINT = "navelstar_history_point"
Endpoint = TypeVar("Endpoint", bound=Callable[..., Any])


def takes_history_point(endpoint: Endpoint) -> Endpoint:
    """这条写接口改书：进路由之前打「当天第一次改动前」那个点，也算一笔写入。函数原样交回（只加一个属性），OpenAPI 不变。"""
    setattr(endpoint, HISTORY_POINT, True)
    return endpoint


def skips_history_point(endpoint: Endpoint) -> Endpoint:
    """这条写接口不打那个点、也不算一笔写入（为什么写在标记旁边）。函数原样交回（只加一个属性），OpenAPI 不变。"""
    setattr(endpoint, HISTORY_POINT, False)
    return endpoint


def history_point_of(route: object) -> bool | None:
    """路由上标的是哪一种：`True` 打点，`False` 不打，`None` 没标（`history_write_guard` 当打点办，测试不放过）。"""
    value = getattr(getattr(route, "endpoint", None), HISTORY_POINT, None)
    return value if isinstance(value, bool) else None
