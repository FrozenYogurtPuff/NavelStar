"""几个区域共用的：类、`_base_of`、按 `?package=` 取书的 `package_selector`（EXP-BATCH46 第 6 条从 `app.py` 原样搬来）。

这里不许 import `backend.app`（`app.py` 要 import 这里）。
"""

from __future__ import annotations

from collections.abc import Callable
from pathlib import Path
from typing import Any, cast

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
