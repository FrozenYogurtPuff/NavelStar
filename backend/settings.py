"""User and package model settings, kept outside the authoritative work database."""
from __future__ import annotations

import codecs
import functools
import json
import logging
import os
import re
import secrets
import threading
import time
import uuid
from collections.abc import Callable, Collection, Iterator, Mapping
from contextlib import contextmanager
from contextvars import ContextVar
from datetime import UTC, datetime
from pathlib import Path
from typing import TYPE_CHECKING, Any, Literal, ParamSpec, TypeVar
from urllib.parse import urlparse

import httpx2
from openai import AsyncOpenAI
from pydantic_ai.messages import ModelMessage
from pydantic_ai.models import ModelRequestParameters
from pydantic_ai.models.anthropic import AnthropicModel, AnthropicStreamedResponse
from pydantic_ai.models.openai import (
    OpenAIChatModel,
    OpenAIChatModelSettings,
    OpenAIStreamedResponse,
)
from pydantic_ai.profiles import ModelProfile, merge_profile
from pydantic_ai.providers.openai import OpenAIProvider

from . import auto_retry
from .history_pointers import SUMMARY_LEAD

if TYPE_CHECKING:
    from .gemini_model import GeminiModel

_PACKAGE: ContextVar[str | None] = ContextVar("settings_package", default=None)

# 一轮进行中正在流的那一次模型请求（作者 10-16：「加载的时候……能不能一直更新呢」）：`agent.dispatch` 读回包那一段挂上一个收件的（`live_stream_sink`），
# 两条流式响应（`_RelayStreamedResponse` / `_ClaudeStreamedResponse`）一开始流就把自己交过去，事件流那一层照它读这一步服务商中途给的用量
# （Anthropic 开头那一块就带输入、缓存）。没挂（读章顺手写摘要那一下、测试直接打模型）就不交。
_LIVE_STREAM: ContextVar[Callable[[Any], None] | None] = ContextVar("settings_live_stream", default=None)


@contextmanager
def live_stream_sink(sink: Callable[[Any], None]) -> Iterator[None]:
    token = _LIVE_STREAM.set(sink)
    try:
        yield
    finally:
        _LIVE_STREAM.reset(token)


def _announce_stream(streamed: Any) -> None:
    sink = _LIVE_STREAM.get()
    if sink is not None:
        sink(streamed)
_LOG = logging.getLogger(__name__)

# 设置的「读 → 改 → 写」一次只走一个（全局那份和书里那份同一把）。界面一次操作常连发几个保存（档案、当前模型、思考深度），
# 同步路由在线程池里并发跑（`/settings/provider/models` 是 async 的，在事件循环线程上）：不排队的话，两个保存拿到同一份旧的、
# 各改一格写回去，后写的把先写的那一格盖掉——拿到的若是空的，盖掉的就是作者整份服务商档案和 key。可重入：一个写入口里
# 再调另一个也不会自己卡死。只管本进程；同一份设置不会有两个后端同时开着写。
# 读设置（`_read_settings_bytes`）和换名（`write_file_atomically`）也拿这一把：Windows 上开着的读句柄挡得住 os.replace、
# 换名那一瞬去开也会被拒（10-05 出包 CI 的 pytest-windows），同进程里读和换名错开，就只剩外面的进程（杀毒、记事本）会挡。
_SETTINGS_LOCK = threading.RLock()
_P = ParamSpec("_P")
_R = TypeVar("_R")


def _one_writer_at_a_time(write: Callable[_P, _R]) -> Callable[_P, _R]:
    """包住一个读改写设置的入口：从读到写完都拿着 `_SETTINGS_LOCK`。新加的写设置的函数也要挂上它（有测试数）。"""

    @functools.wraps(write)
    def serialized(*args: _P.args, **kwargs: _P.kwargs) -> _R:
        with _SETTINGS_LOCK:
            return write(*args, **kwargs)

    return serialized


def set_package(package: str | None) -> Any:
    return _PACKAGE.set(package)


def reset_package(token: Any) -> None:
    _PACKAGE.reset(token)


def app_root() -> Path:
    """运行文件夹：`NAVELSTAR_HOME`，没设就是仓库根（`backend/` 的上一层）。便携版的启动器会设它。

    程序自己的数据（书、设置里的 AI 密钥）都放在它下面的 `data/`，不落用户目录（作者 09-29：
    「AI key ……不会在 user 目录吧，如果是的话，你最好移动到在同文件夹下」）。
    """
    override = os.getenv("NAVELSTAR_HOME")
    if override:
        return Path(override).expanduser()
    return Path(__file__).resolve().parents[1]


def app_data_dir() -> Path:
    return app_root() / "data"


def user_settings_path() -> Path:
    # ~~`XDG_CONFIG_HOME` → `~/.config/navelstar/settings.json`~~：作者要的是不落用户目录，两支都去掉。
    override = os.getenv("NAVELSTAR_CONFIG_HOME")
    if override:
        return Path(override).expanduser() / "settings.json"
    return app_data_dir() / "settings.json"


def works_root() -> Path:
    """Return the configured fixed root for user work packages."""
    override = os.getenv("NAVELSTAR_WORKS_HOME")
    if override:
        return Path(override).expanduser()
    configured = user_settings().get("worksRoot")
    if isinstance(configured, str) and configured.strip():
        return Path(configured).expanduser()
    return app_data_dir()


def works_root_source() -> str:
    """作品文件夹是谁指定的：``env``（环境变量）/ ``settings``（设置里填的）/ ``default``（运行文件夹的 data）。"""
    override = os.getenv("NAVELSTAR_WORKS_HOME")
    if override and override.strip():
        return "env"
    stored = user_settings().get("worksRoot")
    if isinstance(stored, str) and stored.strip():
        return "settings"
    return "default"


def works_root_missing_detail(root: Path, source: str, then: str) -> str:
    """指定出来的作品文件夹不在时那句话（``works_root_missing``）。``then``：要做的那件事（新建、导入……），落在句尾「再{then}」。"""
    if source == "settings":
        return f"作品文件夹 {root} 找不到了。请前往「设置 · 作品文件夹」换一个已有的文件夹，或者改回用 data，再{then}。"
    return f"作品文件夹 {root} 找不到了（是环境变量 NAVELSTAR_WORKS_HOME 指的）。先把这个文件夹建好，再{then}。"


def works_root_setting() -> dict[str, Any]:
    """Describe the stored works root and the effective configured location.

    ``defaultPackageCount``：不填作品文件夹时用的那个（运行文件夹的 ``data/``）里有几本书。作者朋友 10-11 换版本：
    旧设置里的作品文件夹是一条绝对路径，跟着 data 复制过来，指的地方没了，选书那一页一本都没有；书其实就在新版的
    data 里。选书那一页拿它说「data 里有 N 本书，要改回用 data 吗？」，改不改由作者点，这里不动设置。
    """
    from .storage import package_names

    stored = user_settings().get("worksRoot")
    stored_text = stored if isinstance(stored, str) else ""
    effective = works_root().expanduser().resolve()
    return {
        "worksRoot": stored_text,
        "effective": str(effective),
        "source": works_root_source(),
        "exists": effective.is_dir(),
        "defaultPackageCount": len(package_names(app_data_dir().expanduser().resolve())),
    }


@_one_writer_at_a_time
def save_works_root(value: str) -> dict[str, Any]:
    """Persist the author's original works-root text, or clear it when blank."""
    existing = user_settings()
    if value.strip():
        existing["worksRoot"] = value
    else:
        existing.pop("worksRoot", None)
    _write(user_settings_path(), _canonical_settings(existing, _profile_list(existing)))
    return works_root_setting()


def backup_root() -> Path | None:
    """备份文件夹（`auto_backup`，EXP-BATCH46 第 1 条）：作者在「作品文件夹」那一页填的，没填是 ``None``（不备份）。

    和作品文件夹同一处（这台电脑的全局设置 ``backupRoot``），不进书、不进作品包；数据迁移时算本机那几格（``LOCAL_SETTINGS_KEYS``）。
    不替作者建这个文件夹：不在就照实说「找不到」。
    """
    stored = user_settings().get("backupRoot")
    if isinstance(stored, str) and stored.strip():
        return Path(stored).expanduser()
    return None


def backup_root_setting() -> dict[str, Any]:
    """设置里那一格要的：作者填的原文、展开以后的绝对路径（没填是空串）、在不在。"""
    stored = user_settings().get("backupRoot")
    stored_text = stored if isinstance(stored, str) else ""
    root = backup_root()
    effective = root.resolve() if root is not None else None
    return {
        "backupRoot": stored_text,
        "effective": str(effective) if effective is not None else "",
        "exists": effective is not None and effective.is_dir(),
    }


@_one_writer_at_a_time
def save_backup_root(value: str) -> dict[str, Any]:
    """存备份文件夹的原文；空的就删掉这一项（不备份）。同 `save_works_root`。"""
    existing = user_settings()
    if value.strip():
        existing["backupRoot"] = value
    else:
        existing.pop("backupRoot", None)
    _write(user_settings_path(), _canonical_settings(existing, _profile_list(existing)))
    return backup_root_setting()


@_one_writer_at_a_time
def save_last_package(name: str, generation: int) -> None:
    """Persist the package name selected from the configured works root.

    The selection's generation goes with it: a restart that reopens this
    package keeps the number the open tabs hold, and a later selection counts
    on from it instead of from 0.
    """
    existing = user_settings()
    existing["lastPackage"] = name
    existing["packageGeneration"] = generation
    _write(user_settings_path(), _canonical_settings(existing, _profile_list(existing)))


def last_package_generation() -> int:
    """The generation of the last selection, or 0 when none was recorded."""
    stored = user_settings().get("packageGeneration")
    return stored if isinstance(stored, int) and not isinstance(stored, bool) and stored >= 0 else 0


@_one_writer_at_a_time
def clear_last_package() -> None:
    """Forget the last selected package; a missing record is left untouched."""
    existing = user_settings()
    if existing.pop("lastPackage", None) is None:
        return
    _write(user_settings_path(), _canonical_settings(existing, _profile_list(existing)))


# 全局设置里只在这台机器、这一次运行才有意义的格子：作品文件夹是一条本机的绝对路径（作者朋友 10-11 换版本：跟着 data 复制过去，
# 指的地方没了，书单就空了），切书的代次是运行时的计数。数据迁移导出时去掉、导入时留这边原来的（作者 10-11：「worksRoot 等 specified
# 于本次版本的倒不用照搬，需要动态调整」）。`lastPackage` 不在这里：它是作品文件夹里的一个名字，导入后那本还在就留（`adopt_imported_settings`）。
# 备份文件夹（`backupRoot`，EXP-BATCH46 第 1 条）同作品文件夹：一条本机的绝对路径。
LOCAL_SETTINGS_KEYS: tuple[str, ...] = ("worksRoot", "packageGeneration", "backupRoot")
# 本机那几格里导入时留这边原来那一份的（代次另算，写导入时的那一个）。
_KEPT_LOCAL_PATHS: tuple[str, ...] = ("worksRoot", "backupRoot")


@_one_writer_at_a_time
def adopt_imported_settings(incoming: dict[str, Any] | None, generation: int, books: Collection[str]) -> None:
    """数据迁移导入：全局设置换成文件里的那一份（``incoming``；文件里没有就是 ``None``，留这边的）。

    本机那几格（``LOCAL_SETTINGS_KEYS``）不用文件里的：作品文件夹、备份文件夹留这边原来的（这边没有就没有，书就在 data），代次写导入时的这一个
    （``generation``，导入关掉了开着的书、加了一）。``lastPackage`` 指的那本在 ``books``（导入之后作品文件夹里的书）里才留。
    """
    current = _read(user_settings_path())
    merged = dict(current if incoming is None else incoming)
    for key in LOCAL_SETTINGS_KEYS:
        merged.pop(key, None)
    for key in _KEPT_LOCAL_PATHS:
        kept = current.get(key)
        if isinstance(kept, str) and kept.strip():
            merged[key] = kept
    merged["packageGeneration"] = generation
    last = merged.get("lastPackage")
    if not (isinstance(last, str) and last in books):
        merged.pop("lastPackage", None)
    _write(user_settings_path(), merged)


def package_settings_path(package: str | Path) -> Path:
    return Path(package).expanduser() / "settings.json"


def _damaged_settings_recovery(path: Path) -> dict[str, str] | None:
    """Describe a non-empty, unreadable settings file without changing it."""
    raw = _read_settings_bytes(path)
    if raw is None:
        return None
    # 只剩一个 BOM 的（记事本把空文件存成 UTF-8）和空白一样，不算坏。
    if not raw.removeprefix(codecs.BOM_UTF8).strip():
        return None
    try:
        # utf-8-sig：作者用记事本手改过、存成带 BOM 的 UTF-8，和不带 BOM 的是同一份（同 `_read`）。
        value = json.loads(raw.decode("utf-8-sig"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        damaged = True
    else:
        damaged = not isinstance(value, dict)
    if not damaged:
        return None
    try:
        stamp = datetime.fromtimestamp(path.stat().st_mtime, UTC).strftime("%Y%m%d")
    except OSError:
        return None
    prefix = f"settings_{stamp}"
    candidate = f"{prefix}.json.backup"
    suffix = 2
    while path.with_name(candidate).exists():
        candidate = f"{prefix}-{suffix}.json.backup"
        suffix += 1
    return {"damagedPath": str(path), "backupName": candidate}


def _backup_damaged_settings(path: Path) -> None:
    recovery = _damaged_settings_recovery(path)
    if recovery is None:
        return
    backup = path.with_name(recovery["backupName"])
    _replace_retrying(path, backup)
    _LOG.warning("Moved damaged settings %s to %s", path, backup.name)


# 读设置碰到 PermissionError（Windows：外面的进程独占地开着它）隔 50ms 再试，共 10 次，还不行就抛。
_READ_ATTEMPTS = 10
_READ_RETRY_SECONDS = 0.05


def _read_settings_bytes(path: Path) -> bytes | None:
    """一份设置文件的原样字节；文件不在回 ``None``。拿着 `_SETTINGS_LOCK` 读，不和本进程的换名撞。

    ~~读不出来就当空的~~：只有「文件不在」才是空的（还没存过）。被拒（PermissionError）短重试、还不行就抛，别的读错误也照抛
    ——当成空的往下走的话，读改写拿着 `{}` 改一格写回去，作者的服务商档案和 key 整份没了（上一单要防的那件事，在 Windows 上
    换了个入口：换名那一瞬去开会被拒）。抛出去，这一次保存 / 读取失败、作者看得到。
    """
    with _SETTINGS_LOCK:
        attempt = 1
        while True:
            try:
                return path.read_bytes()
            except (FileNotFoundError, NotADirectoryError):
                return None
            except PermissionError:
                if attempt >= _READ_ATTEMPTS:
                    raise
                attempt += 1
                time.sleep(_READ_RETRY_SECONDS)


def _read(path: Path) -> dict[str, Any]:
    # utf-8-sig：全局那份和书里那份都可能被作者用记事本手改、存成带 BOM 的 UTF-8。用 utf-8 读的话 BOM 留在字里、
    # json.loads 抛错、回 {}：全局那份会被判坏、下一次存设置时挪成 .backup；书里那份下一次写会整份盖掉。
    # 文件不在 → 空的；读不出来 → `_read_settings_bytes` 抛，不回 {}。解析不了（作者手改坏了）照旧回 {}，写之前挪成 .backup。
    raw = _read_settings_bytes(path)
    if raw is None:
        return {}
    try:
        value = json.loads(raw.decode("utf-8-sig"))
    except (UnicodeDecodeError, json.JSONDecodeError):
        return {}
    return value if isinstance(value, dict) else {}


def normalize_user_settings(value: dict[str, Any]) -> dict[str, Any]:
    """Normalize legacy provider settings without writing them back to disk.

    This is deliberately a pure, idempotent read-side migration.  Invalid
    profile-shaped data is returned unchanged.  Unreadable settings files are
    moved by ``_backup_damaged_settings`` immediately before a user-settings
    write; this function only handles data parsed as an object.
    """
    version = value.get("version", 1)
    if version == 1:
        raw_provider = value.get("provider")
        if raw_provider is None and "profiles" not in value:
            # A missing settings file (or an empty JSON object) is an empty
            # profile collection, not an implicit legacy provider.  Keeping it
            # empty is what makes the no-active-profile contract observable.
            return value
        if raw_provider is not None and not isinstance(raw_provider, dict):
            return value
        provider = raw_provider if isinstance(raw_provider, dict) else {}
        # The singleton legacy provider had no persisted profile id.  Give it
        # the stable migration id used by the explicit profileId API rather
        # than manufacturing an active-profile pointer or a random identity.
        profile_id = "default"
        profile = {
            "id": profile_id,
            "name": "默认",
            "baseUrl": provider.get("baseUrl", ""),
            "apiKey": provider.get("apiKey", ""),
            "enabledModels": value.get("enabledModels", [])
            if isinstance(value.get("enabledModels", []), list)
            else [],
            "availableModels": value.get("availableModels", [])
            if isinstance(value.get("availableModels", []), list)
            else [],
            "availableModelsBaseUrl": value.get("availableModelsBaseUrl"),
            "keyless": False,
        }
        migrated = dict(value)
        migrated.update({"version": 2, "activeProfile": profile_id, "profiles": [profile]})
        return normalize_user_settings(migrated)
    if version == 2:
        profiles = value.get("profiles")
        if not isinstance(profiles, list) or not profiles or not all(isinstance(item, dict) for item in profiles):
            return value
        normalized_profiles: list[dict[str, Any]] = []
        for item in profiles:
            profile = dict(item)
            profile.setdefault("keyless", False)
            profile.setdefault("enabled", True)
            normalized_profiles.append(profile)
        result = dict(value)
        result["version"] = 3
        result.pop("activeProfile", None)
        result.pop("activeProfileFallback", None)
        result["profiles"] = normalized_profiles
        return result
    return value


def user_settings() -> dict[str, Any]:
    return normalize_user_settings(_read(user_settings_path()))


def package_settings(package: str | Path | None = None) -> dict[str, Any]:
    selected = package if package is not None else _PACKAGE.get()
    return _read(package_settings_path(selected)) if selected else {}


def _write(path: Path, value: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    # Recovery is defined only for user settings; package settings have no UI for backup recovery.
    # 写是原子的（`write_file_atomically`），正常运行时这里不会再碰到写了一半的文件；还会判成坏的，是作者手改坏了的那一份。
    if path == user_settings_path() and path.is_file():
        _backup_damaged_settings(path)
    data = (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    write_file_atomically(path, data)


# Windows 上 os.replace 碰到目标正被别人开着（Python 的 open 不带 FILE_SHARE_DELETE）会 PermissionError。本进程里的读和
# 换名拿同一把锁、错开了；剩下的是外面的进程（杀毒、作者开着的记事本），这种占用通常一眨眼就放开：隔 50ms 再试，共 10 次，
# 还不行才抛。
_REPLACE_ATTEMPTS = 10
_REPLACE_RETRY_SECONDS = 0.05


def write_file_atomically(path: Path, data: bytes) -> None:
    """把 ``data`` 整份换上 ``path``：旁人读到的不是旧的一整份就是新的一整份。

    ~~`os.open(path, O_TRUNC)` 再 `os.write`~~：截断到写完之间别人读到的是空的 / 半截（10-05 fe 的 e2e 并行跑时读到过，
    `JSON.parse` 报 Unexpected end of JSON input），写到一半进程被杀，留下的就是半截。现在同目录写临时文件、fsync，再
    `os.replace` 换上去；任何一步出错，原文件一个字节不动、临时文件删掉。目标是软链的话换的是它指着的那个文件，链接留着。
    """
    # 拿着 `_SETTINGS_LOCK`：读改写那几个入口本来就拿着（可重入）；导入书带过去的那一份不走读改写，也得和本进程的读错开。
    with _SETTINGS_LOCK:
        target = path.resolve() if path.is_symlink() else path
        temporary = target.with_name(f".{target.name}.{os.getpid()}.{uuid.uuid4().hex[:8]}.tmp")
        # O_BINARY：Windows 上 os.open 缺省是文本模式，会把 \n 悄悄换成 \r\n。O_EXCL：名字撞了就报错，不去写别人的临时文件。
        fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_EXCL | getattr(os, "O_BINARY", 0), 0o600)
        try:
            try:
                # umask 只会收窄、不会放宽，这一刀是保险：只有自己能读。Windows 上的 Python 3.11 没有 os.fchmod
                # （那边也不认 Unix 权限位），解压即用版在那边存任何设置都崩过一次。
                if hasattr(os, "fchmod"):
                    os.fchmod(fd, 0o600)
                _write_all(fd, data)
                os.fsync(fd)
            finally:
                os.close(fd)
            _replace_retrying(temporary, target)
        except BaseException:
            temporary.unlink(missing_ok=True)
            raise


def _write_all(fd: int, data: bytes) -> None:
    # os.write 可以只写进去一部分（返回写了几个字节），写到全部进去为止。
    view = memoryview(data)
    while view:
        view = view[os.write(fd, view):]


def _replace_retrying(source: Path, target: Path) -> None:
    for attempt in range(1, _REPLACE_ATTEMPTS + 1):
        try:
            os.replace(source, target)
            return
        except PermissionError:
            if attempt == _REPLACE_ATTEMPTS:
                raise
            time.sleep(_REPLACE_RETRY_SECONDS)


def safe_api_key(key: Any) -> str:
    return key if isinstance(key, str) and key else "-"


# 档案走哪种协议（作者 10-05：「需要支持 anthropic 格式的 api，在编辑 provider 的时候加个 endpoint 格式选项，可以选择是哪种类型的协议」）。
# 合同：contracts/model-settings.json 的 `protocol`。`gemini`：作者 11-24「就是现在有openai的，anthropic的，现在再加一个gemini的」——
# 按 Gemini 自己的格式发（`GeminiModel`）；OpenAI 兼容那一路上按模型名转换的那一套（`profile_for`）照留，作者两种都可能用。
PROTOCOLS: tuple[str, ...] = ("openai", "anthropic", "gemini")


def profile_protocol(profile: dict[str, Any]) -> str:
    """这一档走哪种协议。旧档没有这一格的（以及认不出的值）当 `openai`——读的时候这么当，**不改盘**。"""
    value = profile.get("protocol")
    return value if isinstance(value, str) and value in PROTOCOLS else "openai"


def masked_key(key: Any) -> dict[str, Any]:
    text = key if isinstance(key, str) else ""
    return {"configured": bool(text), "hint": f"…{text[-4:]}" if len(text) >= 5 else None}


def _profile_list(user: dict[str, Any]) -> list[dict[str, Any]]:
    profiles = user.get("profiles")
    if isinstance(profiles, list) and all(isinstance(item, dict) for item in profiles):
        return [item for item in profiles if isinstance(item, dict)]
    return []


def _find_model(value: Any, profiles: list[dict[str, Any]]) -> tuple[dict[str, Any], str] | None:
    """Resolve one model without ever treating an unknown qualified value as bare."""
    if not isinstance(value, str) or not value:
        return None
    profile_id, separator, model = value.partition(":")
    if separator:
        # A qualified model is an explicit reference.  Partition exactly once
        # so model names containing ':' remain intact, and never silently fall
        # back to another profile when the referenced id is gone.
        profile = next((p for p in profiles if str(p.get("id")) == profile_id), None)
        if profile is None or not model:
            return None
        return profile, model
    matches = [(p, value) for p in profiles
               if p.get("enabled", True) and value in p.get("enabledModels", [])]
    if len(matches) == 1:
        return matches[0]
    if len(matches) > 1:
        names = "、".join(str(p.get("name", p.get("id", ""))) for p, _ in matches)
        raise ModelUnavailableError(f"模型“{value}”在多个服务商档案中可用：{names}，请重新选择")
    return None


def _qualified(value: Any, profiles: list[dict[str, Any]]) -> str | None:
    if value is None:
        return None
    found = _find_model(value, profiles)
    if found is None:
        raise ModelUnavailableError("这本书指定的模型本机没有，请前往设置重新选择")
    profile, model = found
    return f"{profile.get('id')}:{model}"


def resolve_model(value: Any, profiles: list[dict[str, Any]]) -> tuple[dict[str, Any], str] | None:
    """Public internal resolver shared by settings and derived search layers."""
    return _find_model(value, profiles)


def _view_model(value: Any, profiles: list[dict[str, Any]]) -> str | None:
    """Return a canonical value when resolvable, retaining unavailable values."""
    if not isinstance(value, str) or not value:
        return None
    try:
        return _qualified(value, profiles)
    except ModelUnavailableError:
        return value


def _model_status(value: Any, profiles: list[dict[str, Any]]) -> dict[str, Any]:
    if not isinstance(value, str) or not value:
        return {"usable": False, "reason": "还没选过模型"}
    head, sep, tail = value.partition(":")
    profile = next((p for p in profiles if sep and str(p.get("id")) == head), None)
    model = tail if profile is not None else value
    if profile is not None:
        name = str(profile.get("name", head))
        if not profile.get("enabled", True):
            return {"usable": False, "reason": f"模型“{model}”所在的档案“{name}”已停用"}
        if model not in profile.get("enabledModels", []):
            return {"usable": False, "reason": f"模型“{model}”在档案“{name}”中未启用"}
        return {"usable": True, "reason": None}
    matches = [p for p in profiles if p.get("enabled", True) and model in p.get("enabledModels", [])]
    if len(matches) == 1:
        return {"usable": True, "reason": None}
    if len(matches) > 1:
        names = "、".join(str(p.get("name", p.get("id", ""))) for p in matches)
        return {"usable": False, "reason": f"模型“{model}”在多个档案中可用：{names}，请重新选择"}
    known = next((p for p in profiles if model in p.get("availableModels", []) or model in p.get("enabledModels", [])), None)
    if known is not None:
        return {"usable": False, "reason": f"模型“{model}”在档案“{known.get('name', '')}”中未启用"}
    return {"usable": False, "reason": f"模型“{model}”所在的档案已删除"}


def _global_agent(user: dict[str, Any]) -> dict[str, Any]:
    raw = user.get("agent")
    return dict(raw) if isinstance(raw, dict) else {}


def _global_model_value(agent: dict[str, Any]) -> str | None:
    model = agent.get("model")
    return model if isinstance(model, str) and model else None


def model_view(package: str | Path | None = None) -> dict[str, Any]:
    user = user_settings()
    profiles = _profile_list(user)
    agent = _global_agent(user)
    # `package` 只剩接口那一侧传进来：~~读书里 `settings.json` 的 `embedding` 那一格~~（第 2f 步删了嵌入模型），这里不再读书里那一份。
    selected_model = _global_model_value(agent)
    stored_profile_id = agent.get("profileId")
    selected_profile = next((p for p in profiles if str(p.get("id")) == str(stored_profile_id)), None)
    if selected_profile is None and isinstance(selected_model, str) and ":" in selected_model:
        legacy_id, _, legacy_name = selected_model.partition(":")
        selected_profile = next((p for p in profiles if str(p.get("id")) == legacy_id), None)
        if selected_profile is not None:
            selected_model = legacy_name
    # ~~`model = selected_model`（裸名）~~：界面的下拉按 `model === models[].qualified` 认选中哪一项，裸名永远对不上，
    # 每次重启 / 刷新都多出一个不带档案名的孤儿项、得手动重选（作者 10-02）。所以 `model` 和 `qualified` 同一种值；
    # 裸名和档案名另走 `modelName` / `profileName`。
    model: str | None
    if selected_profile is not None and selected_model:
        model = f"{selected_profile.get('id')}:{selected_model}"
        model_status = _model_status(model, profiles)
    elif stored_profile_id and selected_model:
        # 档案删掉了：照存着的 id 回。回裸名的话，界面换思考深度时会把它原样发回来，`write_agent` 拿裸名去各档里认，
        # 别的档里正好有同名模型就悄悄换了一档。
        model = f"{stored_profile_id}:{selected_model}"
        model_status = {"usable": False, "reason": "模型所在的档案已删除"}
    else:
        # 没存 profileId 的旧裸名：认得出唯一一档就回那一档的限定名，认不出（没有 / 几档都有）原样回。
        model = _view_model(selected_model, profiles)
        model_status = _model_status(selected_model, profiles)

    # ~~`embeddingModel` / `embeddingModelStatus`（这本书用哪个嵌入模型、能不能用）~~：作者 10-26 定删掉嵌入模型（第 2f 步）。老书 `settings.json`
    # 里的 `embedding` 那一格不读、不删：写书里这一份的几处（`write_agent`）都是读出来整份再改自己那一格，它原样留着。
    views = [
        {
            "id": item.get("id", ""),
            "name": item.get("name", ""),
            "baseUrl": item.get("baseUrl", ""),
            "apiKey": masked_key(item.get("apiKey")),
            "enabledModels": item.get("enabledModels", []) if isinstance(item.get("enabledModels", []), list) else [],
            "availableModels": item.get("availableModels", [])
            if item.get("baseUrl") == item.get("availableModelsBaseUrl")
            and isinstance(item.get("availableModels", []), list) else [],
            "keyless": bool(item.get("keyless", False)),
            "enabled": bool(item.get("enabled", True)),
            "protocol": profile_protocol(item),
            # 作者给这一档哪几个模型填了「能接多长」（单 33 第一步 ②）；没填过是空的。
            "contextWindows": _int_map(item.get(CONTEXT_WINDOWS_KEY)),
        }
        for item in profiles
    ]
    from .context_length import effective_context_window

    def _model_option(p: dict[str, Any], model: Any) -> dict[str, Any]:
        # 这个模型能接多长、这个数是哪来的（作者填的 / 内置的表 / 不知道按 128k / 撞过「太长」记下的，`context_length.effective_context_window`）。
        window = effective_context_window(p, str(model))
        return {"qualified": f"{p.get('id')}:{model}", "profileId": str(p.get('id')), "providerName": str(p.get('name', '')), "model": str(model),
                "contextWindow": window["tokens"], "contextWindowSource": window["source"]}

    flat_models = [_model_option(p, model) for p in profiles if p.get('enabled', True) for model in p.get('enabledModels', [])]
    return {
        **_organizer_view(_organizer_setting(user), profiles),
        **_writer_view(dict(user[WRITER_KEY]) if isinstance(user.get(WRITER_KEY), dict) else {}, profiles),
        "models": flat_models,
        "model": model,
        "profileName": selected_profile.get("name") if selected_profile is not None else agent.get("profileName"),
        "modelName": selected_model,
        "reasoningEffort": agent.get("reasoningEffort"),
        "configPath": str(user_settings_path()),
        "settingsRecovery": _damaged_settings_recovery(user_settings_path()),
        "profiles": views,
        "modelStatus": model_status,
    }


# 全局设置现在的版本（`normalize_user_settings` 读得懂的最新一版）。数据迁移导入时，文件里的设置比它新就不收。
USER_SETTINGS_VERSION = 3


def _canonical_settings(existing: dict[str, Any], profiles: list[dict[str, Any]]) -> dict[str, Any]:
    result = dict(existing)
    for key in (
        "provider",
        "enabledModels",
        "availableModels",
        "availableModelsBaseUrl",
        "activeProfile",
        "activeProfileFallback",
    ):
        result.pop(key, None)
    result.update({"version": USER_SETTINGS_VERSION, "profiles": profiles})
    return result


def _settings_for_write() -> tuple[dict[str, Any], list[dict[str, Any]]]:
    existing = user_settings()
    profiles = _profile_list(existing)
    if profiles:
        return existing, profiles
    # A fresh write starts with no implicit active profile. The required
    # provider id identifies the profile that write_provider creates.
    if "provider" not in existing:
        return existing, []
    # Compatibility for a fresh/legacy v1 file whose read projection has no
    # profiles (normalization normally creates this profile already).
    raw_provider = existing.get("provider")
    provider: dict[str, Any] = raw_provider if isinstance(raw_provider, dict) else {}
    profile_id = uuid.uuid4().hex
    profile = {
        "id": profile_id, "name": "默认", "baseUrl": provider.get("baseUrl", ""),
        "enabled": True,
        "apiKey": provider.get("apiKey", ""),
        "enabledModels": existing.get("enabledModels", []) if isinstance(existing.get("enabledModels", []), list) else [],
        "availableModels": existing.get("availableModels", []) if isinstance(existing.get("availableModels", []), list) else [],
        "availableModelsBaseUrl": existing.get("availableModelsBaseUrl"), "keyless": False,
    }
    return _canonical_settings(existing, []), [profile]


@_one_writer_at_a_time
def save_available_models(models: list[str], base_url: str, profile_id: str) -> None:
    existing, profiles = _settings_for_write()
    target = next((item for item in profiles if item.get("id") == profile_id), None)
    if target is None:
        raise ValueError("provider profile not found")
    target["availableModels"] = list(models)
    target["availableModelsBaseUrl"] = base_url
    _write(user_settings_path(), _canonical_settings(existing, profiles))


# ~~DEFAULT_COLLAB_NEW_THREAD_TIMEOUT_MINUTES = 30 / DEFAULT_COLLAB_NEW_THREAD_ON_CROSS_CHAPTER_TIMEOUT = True、collaboration_settings()、
# write_collaboration_settings()~~（「跨章超过超时时间时直接开新对话 / 先问一下」，作者 09-16 定，那时对话还属于章）——作者 2026-11-10「取消这个设定，只要
# 用户不换对话，就应该永远在这个对话里。因为现在对话不以章节为锚定了」（EXP-BATCH13 单 32）。这两项不再读、不再回、不再写，`/settings/collaboration`
# 整条拿掉。老设置文件里带着它们照样能读：读设置的地方本来就不认识的键不管；存别的设置时照旧原样留着（同别的不认识的键，不另做迁移）。
LEGACY_COLLAB_THREAD_KEYS = ("collabNewThreadTimeoutMinutes", "collabNewThreadOnCrossChapterTimeout")
# ~~DEFAULT_LIVE_MODE_ENABLED = True~~ —— 作者 2026-10-15：「删除设置中的 live mode 开关。从现在开始，live mode永远不可禁用，成为程序的默认
# 启用项，不再支持禁用。」``liveModeEnabled`` 不再读、不再回；老设置文件里带着它（哪怕是 false）照样能读，前端 live 照样开着。
# ~~存协作设置时顺手拿掉它~~：存协作设置那一条（单 32）没了，它同上面两个键一样原样留着。
LEGACY_LIVE_MODE_KEY = "liveModeEnabled"


def _disabled_skill_list(raw: Any) -> list[str]:
    disabled = raw.get("disabled") if isinstance(raw, dict) else None
    return [item for item in disabled if isinstance(item, str)] if isinstance(disabled, list) else []


def disabled_skills() -> list[str]:
    """作者关掉的技能（``skills.disabled``，技能的 id = 文件夹名）。没记过、记坏了都当一个都没关：放进去默认启用。"""
    return _disabled_skill_list(user_settings().get("skills"))


@_one_writer_at_a_time
def set_skill_disabled(skill_id: str, disabled: bool) -> None:
    """关掉 / 打开一个技能。``skills`` 里别的格子、设置里别的格子原样留着。"""
    existing, profiles = _settings_for_write()
    raw = existing.get("skills")
    skills = dict(raw) if isinstance(raw, dict) else {}
    kept = [item for item in _disabled_skill_list(raw) if item != skill_id]
    skills["disabled"] = [*kept, skill_id] if disabled else kept
    existing["skills"] = skills
    _write(user_settings_path(), _canonical_settings(existing, profiles))


# 智能体人设（作者 11-12，单子 order-be-persona，合同 contracts/persona.json）：跟着人走，存在这台电脑的全局设置里（同模型档案），不进书、不进作品包导出
# （`model_settings_for_export` 只带档案和三个选择）。整块的形状、校验、上限都在 `persona.py`，这里只管读和「读 → 改 → 写」拿锁。
MCP_KEY_KEY = "mcpKey"
"""外面的 AI 工具连 `/mcp` 用的那一把钥匙（设计 docs/ai-decide/design-mcp.md 第一节；作者 11-26 定要钥匙，第十三节第 5 条）。存在这台电脑的全局设置里，
同服务商档案：跟着人走、不跟着书走，不进作品包导出。"""


def _new_mcp_key() -> str:
    return secrets.token_urlsafe(24)


@_one_writer_at_a_time
def mcp_key() -> str:
    """连接钥匙：存过就交回那一把；没存过（第一次用、旧设置文件）就现生成一把存进去再交回。设置里别的格子原样留着。"""
    existing, profiles = _settings_for_write()
    held = existing.get(MCP_KEY_KEY)
    if isinstance(held, str) and held:
        return held
    key = _new_mcp_key()
    existing[MCP_KEY_KEY] = key
    _write(user_settings_path(), _canonical_settings(existing, profiles))
    return key


@_one_writer_at_a_time
def rotate_mcp_key() -> str:
    """换一把新钥匙（设置页「换钥匙」）：旧的当场作废，已经连着的外面工具下一次调用就 401，要照新钥匙重新配。"""
    existing, profiles = _settings_for_write()
    key = _new_mcp_key()
    existing[MCP_KEY_KEY] = key
    _write(user_settings_path(), _canonical_settings(existing, profiles))
    return key


MCP_CONFIRM_ELICIT_KEY = "mcpConfirmElicit"
"""外部 AI 工具在采纳提议或批准交接单前，是否要求服务端请客户端弹框确认（作者 2026-11-29 拍板方案 A，单子 order-mcp-confirm-option）。
存在这台电脑的全局设置里（同 `mcpKey`：跟着人走、不进书、不进作品包导出），默认关闭（False）。"""


def mcp_confirm_elicit() -> bool:
    """外部 AI 工具采纳 / 批准交接单前是否要求弹框确认（只读，不写设置文件）。缺失或非法类型一律返回 False。"""
    return user_settings().get(MCP_CONFIRM_ELICIT_KEY) is True


@_one_writer_at_a_time
def set_mcp_confirm_elicit(enabled: bool) -> bool:
    """保存「采纳和批准交接单前要求外部 AI 工具弹框确认」开关（全局设置，不碰书）。"""
    existing, profiles = _settings_for_write()
    value = bool(enabled)
    existing[MCP_CONFIRM_ELICIT_KEY] = value
    _write(user_settings_path(), _canonical_settings(existing, profiles))
    return value


PAGE_KEY_KEY = "pageKey"
"""网页用的那套接口只认网页的那一把钥匙（`page_key.py`，作者 11-26 定「挡」；CONTROL 11-26 定存设置文件、重启不变）。同 `mcpKey`：跟着人走、不进书。"""


@_one_writer_at_a_time
def page_key() -> str:
    """页面钥匙：存过就交回那一把；没存过就现生成一把存进去再交回（同 `mcp_key`）。"""
    existing, profiles = _settings_for_write()
    held = existing.get(PAGE_KEY_KEY)
    if isinstance(held, str) and held:
        return held
    key = secrets.token_urlsafe(32)
    existing[PAGE_KEY_KEY] = key
    _write(user_settings_path(), _canonical_settings(existing, profiles))
    return key


def stored_page_key() -> str | None:
    """页面钥匙只读：存过的那一把；没存过、设置读不出来都是 `None`（不生成、不写）。中间件核钥匙用它（`page_key.PageKeyGate`）：被拒的请求、带着开发钥匙
    的请求一字不碰设置文件；只有浏览器打开页面那一下（要发 cookie）才走 `page_key` 现生成。"""
    try:
        held = _read(user_settings_path()).get(PAGE_KEY_KEY)
    except OSError:
        return None
    return held if isinstance(held, str) and held else None


PERSONAS_KEY = "personas"


def stored_personas() -> Any:
    """全局设置里 `personas` 那一格的原样（没存过是 `None`）；整理成认得的形状归 `persona.normalized`。"""
    return user_settings().get(PERSONAS_KEY)


@_one_writer_at_a_time
def update_personas(change: Callable[[Any], dict[str, Any]]) -> dict[str, Any]:
    """拿着锁读出 `personas` 那一格、交给 `change` 算出新的一整块、写回去；设置里别的格子原样留着。`change` 抛的错（校验没过、找不到）照抛，
    一个字节不写。回写进去的那一块。"""
    existing, profiles = _settings_for_write()
    block = change(existing.get(PERSONAS_KEY))
    existing[PERSONAS_KEY] = block
    _write(user_settings_path(), _canonical_settings(existing, profiles))
    return block


@_one_writer_at_a_time
def write_provider(base_url: str, api_key: str | None, enabled_models: list[str], profile_id: str,
                   name: str | None = None, keyless: bool = False, protocol: str | None = None) -> dict[str, Any]:
    """存一档。`protocol` 不给就保留这一档原来的（旧档没有这一格，照旧不写、读出来当 `openai`）；新建的档不给就是 `openai`。"""
    existing, profiles = _settings_for_write()
    target = next((item for item in profiles if item.get("id") == profile_id), None)
    if target is None:
        # write_provider: missing id means create; save_available_models treats it as caller error.
        target = {"id": profile_id, "name": name or "新档案", "apiKey": "", "enabled": True, "enabledModels": [], "availableModels": [], "keyless": False,
                  "protocol": "openai"}
        profiles.append(target)
    if protocol is not None:
        target["protocol"] = protocol
    old_base = target.get("baseUrl")
    same_base = isinstance(old_base, str) and old_base.rstrip("/") == base_url.rstrip("/")
    saved_key = target.get("apiKey", "") if api_key is None and same_base else (api_key or "")
    if keyless:
        saved_key = ""
    target.update({"baseUrl": base_url, "enabledModels": list(enabled_models), "apiKey": saved_key, "keyless": keyless})
    if name is not None:
        target["name"] = name
    _write(user_settings_path(), _canonical_settings(existing, profiles))
    return {"saved": True}


@_one_writer_at_a_time
def rename_provider(profile_id: str, name: str) -> dict[str, Any]:
    if not name.strip():
        raise ValueError("档案名称不能为空")
    existing, profiles = _settings_for_write()
    target = next((item for item in profiles if item.get("id") == profile_id), None)
    if target is None:
        raise FileNotFoundError(profile_id)
    target["name"] = name
    _write(user_settings_path(), _canonical_settings(existing, profiles))
    return {"saved": True}


# 每个模型能接多长（单 33 第一步 ②，`context_length.effective_context_window`）：档案里两格，键是模型名（同 `enabledModels` 里那一个）。
# 作者在设置里填的；撞过一次「太长」记下的（那一次请求有多大，`learn_context_window`）。作者再填一次，撞过的那一下作废。
CONTEXT_WINDOWS_KEY = "contextWindows"
LEARNED_CONTEXT_WINDOWS_KEY = "learnedContextWindows"


def profile_by_id(profile_id: str) -> dict[str, Any] | None:
    """全局设置里这一档（只读）；没有是 `None`。"""
    return next((item for item in _profile_list(user_settings()) if str(item.get("id")) == profile_id), None)


def _int_map(value: Any) -> dict[str, int]:
    return {str(key): one for key, one in value.items() if isinstance(one, int) and not isinstance(one, bool)} if isinstance(value, dict) else {}


@_one_writer_at_a_time
def set_context_window(profile_id: str, model: str, tokens: int | None) -> dict[str, Any]:
    """作者给这一档的这个模型填「能接多长」（`None` = 清掉、回到内置的表 / 128k）。撞过「太长」记下的那一下跟着作废。这一档里没有这个模型
    （`enabledModels`、`availableModels` 都没有）抛 `ValueError`；没有这一档抛 `FileNotFoundError`。"""
    existing, profiles = _settings_for_write()
    target = next((item for item in profiles if item.get("id") == profile_id), None)
    if target is None:
        raise FileNotFoundError(profile_id)
    if model not in target.get("enabledModels", []) and model not in target.get("availableModels", []):
        raise ValueError("这个档案里没有这个模型")
    windows = _int_map(target.get(CONTEXT_WINDOWS_KEY))
    learned = _int_map(target.get(LEARNED_CONTEXT_WINDOWS_KEY))
    if tokens is None:
        windows.pop(model, None)
    else:
        windows[model] = int(tokens)
    learned.pop(model, None)
    for key, value in ((CONTEXT_WINDOWS_KEY, windows), (LEARNED_CONTEXT_WINDOWS_KEY, learned)):
        if value:
            target[key] = value
        else:
            target.pop(key, None)
    _write(user_settings_path(), _canonical_settings(existing, profiles))
    return {"saved": True}


# 用量那一页的单价（EXPORTUSE）：按模型名（同用量里那一列，`round_model.model` 那个名字），每百万 token 输入 / 输出 / 缓存读 / 缓存写各多少、什么货币。
# 全局一份（所有书一个价），跟着这台电脑；作者没填就没有，程序不带任何现成的价格。改了单价只改这里，用量记录一笔不动，金额是页面照新单价现算的。
USAGE_PRICES_KEY = "usagePrices"
USAGE_PRICE_FIELDS = ("input", "output", "cacheRead", "cacheWrite")
_PRICE_LIMIT = 1_000_000.0


def _clean_price(value: Any) -> dict[str, Any] | None:
    """一份单价：四格各是不小于 0 的数或 `None`（缓存那两格可以空着），货币 1–8 个字。输入、输出都没填的不算一份。认不出的格当没填。"""
    if not isinstance(value, Mapping):
        return None
    price: dict[str, Any] = {}
    for name in USAGE_PRICE_FIELDS:
        number = value.get(name)
        price[name] = (float(number) if isinstance(number, (int, float)) and not isinstance(number, bool)
                       and 0 <= float(number) <= _PRICE_LIMIT else None)
    currency = value.get("currency")
    price["currency"] = currency.strip() if isinstance(currency, str) and 0 < len(currency.strip()) <= 8 else ""
    if price["input"] is None and price["output"] is None:
        return None
    return price


def usage_prices() -> dict[str, dict[str, Any]]:
    raw = user_settings().get(USAGE_PRICES_KEY)
    if not isinstance(raw, Mapping):
        return {}
    cleaned = {str(model): _clean_price(price) for model, price in raw.items() if isinstance(model, str) and model}
    return {model: price for model, price in cleaned.items() if price is not None}


@_one_writer_at_a_time
def set_usage_price(model: str, price: Mapping[str, Any] | None) -> dict[str, dict[str, Any]]:
    """填 / 改 / 清掉一个模型的单价（`price=None` 或输入输出都空 = 清掉）。回改完以后的全部单价。"""
    existing, profiles = _settings_for_write()
    prices = usage_prices()
    cleaned = _clean_price(price) if price is not None else None
    if cleaned is None:
        prices.pop(model, None)
    else:
        prices[model] = cleaned
    result = _canonical_settings(existing, profiles)
    if prices:
        result[USAGE_PRICES_KEY] = prices
    else:
        result.pop(USAGE_PRICES_KEY, None)
    _write(user_settings_path(), result)
    return prices


@_one_writer_at_a_time
def learn_context_window(profile_id: str, model: str, tokens: int) -> bool:
    """撞过一次「太长」：记下那一次请求有多大，往下调（只记更小的）。没有这一档、`tokens` 不是正数就不记。回有没有写。"""
    if tokens <= 0:
        return False
    existing = user_settings()
    profiles = _profile_list(existing)
    target = next((item for item in profiles if item.get("id") == profile_id), None)
    if target is None:
        return False
    learned = _int_map(target.get(LEARNED_CONTEXT_WINDOWS_KEY))
    if model in learned and learned[model] <= tokens:
        return False
    learned[model] = int(tokens)
    target[LEARNED_CONTEXT_WINDOWS_KEY] = learned
    _write(user_settings_path(), _canonical_settings(existing, profiles))
    return True


# 导出作品包时带上的模型设置（单 34，作者 11-10 批；CONTROL 定：模型设置是这台电脑的、不是这本书的——勾上就带**这台电脑上全部档案**，连 API 密钥）。
# 档案里只认这几格（同 `write_provider` 写的那几样），包里多出来的不收；那三个选择（对话 / 索引 / 正文模型，含思考深度）照原样带。
# 作者给每个模型填的「能接多长」（`CONTEXT_WINDOWS_KEY`，单 33 第一步）也带（CONTROL 11-11：勾模型设置就是要搬到另一台电脑上马上能用）；
# 撞「太长」自动往下调的那一份（`LEARNED_CONTEXT_WINDOWS_KEY`）不带：那是这台电脑上撞出来的，另一台从头记。
_PORTABLE_PROFILE_KEYS = ("id", "name", "baseUrl", "apiKey", "enabledModels", "availableModels", "availableModelsBaseUrl", "keyless", "enabled",
                          "protocol", CONTEXT_WINDOWS_KEY)
_PORTABLE_CHOICE_KEYS = ("agent", "organizer", "writer")


def model_settings_for_export() -> dict[str, Any]:
    """这台电脑上的模型设置（导出作品包、勾了「包含模型设置」时写进包里的 `model-settings.json`）：全部档案（地址、模型、API 密钥……）和三个选择。
    **里面有密钥**：只写进包，不进日志、不进回包。"""
    user = user_settings()
    profiles = [{key: item[key] for key in _PORTABLE_PROFILE_KEYS if key in item} for item in _profile_list(user)]
    choices = {key: dict(user[key]) for key in _PORTABLE_CHOICE_KEYS if isinstance(user.get(key), dict)}
    return {"version": 1, "profiles": profiles, **choices}


def model_settings_summary(value: dict[str, Any]) -> dict[str, int]:
    """给界面、回包看的：几个档案、其中几个带着 API 密钥。只数，不带任何一格的内容。"""
    raw = value.get("profiles")
    profiles: list[Any] = raw if isinstance(raw, list) else []
    keyed = [item for item in profiles if isinstance(item, dict) and isinstance(item.get("apiKey"), str) and item["apiKey"]]
    return {"profiles": len(profiles), "withKey": len(keyed)}


def _portable_profile(item: Any) -> dict[str, Any] | None:
    """包里的一个档案，只留认得的几格、类型对得上的（认不出来的整个不要）。"""
    if not isinstance(item, dict) or not isinstance(item.get("id"), str) or not item["id"]:
        return None
    out: dict[str, Any] = {"id": item["id"], "name": str(item.get("name") or "导入的档案"), "baseUrl": str(item.get("baseUrl") or ""),
                           "apiKey": str(item.get("apiKey") or ""), "keyless": bool(item.get("keyless", False)),
                           "enabled": bool(item.get("enabled", True))}
    for key in ("enabledModels", "availableModels"):
        value = item.get(key)
        out[key] = [str(one) for one in value if isinstance(one, str)] if isinstance(value, list) else []
    if isinstance(item.get("availableModelsBaseUrl"), str):
        out["availableModelsBaseUrl"] = item["availableModelsBaseUrl"]
    if item.get("protocol") in PROTOCOLS:
        out["protocol"] = item["protocol"]
    # 作者填的「能接多长」（单 33 第一步）：跟着这一档走；只收设置里能填的那个范围。这一档是**加**进来的（同 id 的换了新 id），这台电脑上已有的档案
    # 一格不动，所以已经填过的盖不着。
    from .context_length import MAX_CONTEXT_WINDOW, MIN_CONTEXT_WINDOW
    windows = {model: tokens for model, tokens in _int_map(item.get(CONTEXT_WINDOWS_KEY)).items()
               if MIN_CONTEXT_WINDOW <= tokens <= MAX_CONTEXT_WINDOW}
    if windows:
        out[CONTEXT_WINDOWS_KEY] = windows
    return out


@_one_writer_at_a_time
def add_imported_model_settings(value: dict[str, Any]) -> dict[str, Any]:
    """导入作品包、作者点了「把包里的模型设置加进来」（单 34）：包里的档案**加**到这台电脑上，**不覆盖**已有的——同 id 的换一个新 id（名字照旧）。
    三个选择（对话 / 索引 / 正文模型）只在这台电脑上那一格还空着时补上（指着加进来的那一档，换过 id 的跟着换）；已经选了的不动。回
    `{added, renamed, choices}`：加了几个档案、其中几个换了 id、补上了哪几个选择。不回任何一格的内容。"""
    existing, profiles = _settings_for_write()
    taken = {str(item.get("id")) for item in profiles}
    renamed: dict[str, str] = {}
    added = 0
    incoming_profiles = value.get("profiles")
    for raw in incoming_profiles if isinstance(incoming_profiles, list) else []:
        profile = _portable_profile(raw)
        if profile is None:
            continue
        if profile["id"] in taken:
            new_id = uuid.uuid4().hex
            renamed[profile["id"]] = new_id
            profile["id"] = new_id
        taken.add(profile["id"])
        profiles.append(profile)
        added += 1
    chosen: list[str] = []
    for key in _PORTABLE_CHOICE_KEYS:
        incoming, current = value.get(key), existing.get(key)
        if not isinstance(incoming, dict) or (isinstance(current, dict) and current.get("model")):
            continue
        profile_id = incoming.get("profileId")
        if not isinstance(profile_id, str) or not incoming.get("model"):
            continue
        profile_id = renamed.get(profile_id, profile_id)
        if profile_id not in taken:
            continue
        existing[key] = {**incoming, "profileId": profile_id}
        chosen.append(key)
    if added or chosen:
        _write(user_settings_path(), _canonical_settings(existing, profiles))
    return {"added": added, "renamed": len(renamed), "choices": chosen}


@_one_writer_at_a_time
def set_profile_enabled(profile_id: str, enabled: bool) -> dict[str, Any]:
    existing, profiles = _settings_for_write()
    target = next((item for item in profiles if item.get("id") == profile_id), None)
    if target is None:
        raise FileNotFoundError(profile_id)
    target["enabled"] = enabled
    _write(user_settings_path(), _canonical_settings(existing, profiles))
    return {"saved": True}


@_one_writer_at_a_time
def delete_provider(profile_id: str) -> dict[str, Any]:
    """Drop one profile, keeping every other profile byte-for-byte.

    The last profile is never deletable because this UI does not yet support
    an empty provider-profile collection.
    that ``normalize_user_settings`` refuses to touch.
    """
    existing = user_settings()
    profiles = _profile_list(existing)
    if not any(item.get("id") == profile_id for item in profiles):
        return {"saved": False, "reason": "找不到这个档案"}
    if len(profiles) <= 1:
        return {"saved": False, "reason": "至少要留一个档案"}
    remaining = [item for item in profiles if item.get("id") != profile_id]
    _write(user_settings_path(), _canonical_settings(existing, remaining))
    return {"saved": True}


# 思考深度的五档，从浅到深（作者 10-05：「low, mid, high, xhigh, max」）。存的、发给服务商的都是这五个值；屏幕上 `medium`
# 写作 `mid`——那只是前端的标签，服务商认的是 `medium`。顺序有用：退档、「最高认到哪一档」都按它比。
# 合同：contracts/model-settings.json 的 `reasoningEffort`（前端 `REASONING_EFFORTS` 读同一份）。
REASONING_EFFORTS: tuple[str, ...] = ("low", "medium", "high", "xhigh", "max")


def effective_reasoning_effort(value: object) -> str:
    """存着的那一格，这一轮按哪一档发。

    旧设置的两种写法照合同 `reasoningEffort.legacy` 读：~~不指定~~（`null`、缺席）当 `medium`，`"none"` 当 `low`。认不出的
    值同 `null`。**只在读的时候换，不改盘**——作者在滑动条上动一下，才写回五档里的一个。
    """
    if isinstance(value, str) and value in REASONING_EFFORTS:
        return value
    if value == "none":
        return "low"
    return "medium"


# 每一家（base_url）每一个模型最高认到哪一档。没有这一条 = 还没被拒过，照作者选的发；值是一档 = 最多发到这一档；`None` = 这
# 一格整个不认，不发。~~原来是一个 set：被拒一次就整格扔掉~~——五档之后 `xhigh` / `max` 被拒多半只是「没有这么高」，扔掉整格
# 等于把作者选的「想深一点」悄悄换成了服务商的默认（作者 10-05 那一单，CONTROL 定的口径：先退到 `high`）。
_EFFORT_CEILING: dict[tuple[str, str], str | None] = {}

_CACHE_KEY_UNSUPPORTED: set[tuple[str, str]] = set()
"""点名不认 `prompt_cache_key` 的那几家（`base_url`, 模型名）：此后不再带。这一格没有档可退，被拒一次就整格不发。"""


def should_retry_reasoning_effort(exc: Exception, model_settings: Any) -> bool:
    """Retry only when the provider explicitly names the unsupported parameter."""
    return "reasoning_effort" in str(exc).lower() and "openai_reasoning_effort" in model_settings


def _effort_rank(value: str) -> int:
    return REASONING_EFFORTS.index(value) if value in REASONING_EFFORTS else len(REASONING_EFFORTS)


def _effort_step_down(rejected: str) -> str | None:
    """被拒之后下一步试哪一档：`xhigh` / `max` 先退到 `high`；`high` 及以下被拒，这一格就整个不发。"""
    return "high" if _effort_rank(rejected) > _effort_rank("high") else None


def should_retry_prompt_cache_key(exc: Exception, model_settings: Any) -> bool:
    """同推理强度那一档：服务商点名不认 `prompt_cache_key`，才去掉它重发。没点名的错照常往上抛。"""
    return "prompt_cache_key" in str(exc).lower() and "openai_prompt_cache_key" in model_settings


# 显式缓存断点（作者 10-05：「你的prompt caching实现了吗……现在我这里显示好像 cache 还是有问题呢」；8000 上一轮三次请求命中全是 0）。
#
# Claude 系列不会按「开头一样的那一段」自动缓存，要在请求里写明缓存到哪儿为止（Anthropic 的 `cache_control` 断点）；走 OpenAI 兼容的中转时，
# 这个标记由中转转交上去——OpenRouter 认内容块上的（content-part 里那一格），Vercel AI Gateway 的文档写的是消息上的（和 `role` 并排），
# 所以两处都打在同一条消息上：同一条消息、同一块，算一个断点。别的家（OpenAI、DeepSeek 这些）照旧自动缓存，不打。
#
# **保留 1 小时**（作者 10-05：「缓存保留时间改成1小时」）：断点一律 `{"type": "ephemeral", "ttl": "1h"}`，两条路（OpenAI 兼容的 Claude、
# Anthropic 协议）、同一请求里的每一个断点都一样，不混用（Anthropic 要求长的排在短的前面，混用就得管先后）。价格取舍（按输入原价算）：
# 5 分钟写入约 1.25 倍、1 小时写入约 2 倍、读约 0.1 倍（Opus 5.5 读 0.05 倍）。作者常隔几分钟才发下一句：5 分钟的过期了，下一轮整段按
# 1.25 倍重写；1 小时的照样读到。多付的那 0.75 倍写入，下一轮读一次就回本。8000 上 10-05 实测：两轮隔 11.5 分钟，第二轮第一次请求读 0、
# 重写 32526。**不用 beta 头**：1 小时现在是正式功能（Anthropic 文档「No beta header is required」；anthropic SDK 1.11 的
# `CacheControlEphemeralParam.ttl` 也不在 beta 里了），以前要的 `extended-cache-ttl-2025-04-11` 不带。
# 服务商点名 `ttl` 拒了：去掉 `ttl`（退回默认的 5 分钟）重发、记进 `_CACHE_TTL_UNSUPPORTED`；点名 `cache_control` 的照旧整个断点去掉。
CACHE_TTL = "1h"

_CACHE_CONTROL_UNSUPPORTED: set[tuple[str, str]] = set()
"""点名不认 `cache_control` 的那几家（`base_url`, 模型名）：此后不再打断点。同缓存键那一格，没有档可退，被拒一次就整个不打。"""

_CACHE_TTL_UNSUPPORTED: set[tuple[str, str]] = set()
"""点名不认 `ttl` 的那几家（`base_url`, 模型名）：此后断点不带 `ttl`（5 分钟）。"""


def cache_control_marker(ttl: str | None = CACHE_TTL) -> dict[str, str]:
    """一个断点的标记：`{"type": "ephemeral", "ttl": "1h"}`；`ttl` 给 `None`（这家不认）就是不带它的那种（5 分钟）。"""
    return {"type": "ephemeral", **({"ttl": ttl} if ttl else {})}


def should_retry_cache_ttl(exc: Exception, sent: bool) -> bool:
    """这一次断点带了 `ttl`、服务商点名 `ttl`（整词：`throttled` 那种不算）：去掉 `ttl` 重发。"""
    return sent and re.search(r"\bttl\b", str(exc), re.IGNORECASE) is not None

_PROVIDER_LOG = logging.getLogger("uvicorn.error")


def wants_cache_control(model_name: str) -> bool:
    """这个模型要不要打缓存断点：模型名里带 `claude`（不分大小写）就打。

    中转上的叫法五花八门（`claude-opus-4-8`、`anthropic/claude-opus-4.6`、带日期后缀的），带 `claude` 这一条都认得。**拿不准的**：哪家
    中转给 Claude 起了不带 `claude` 的别名（比如只叫 `opus`），这里认不出、照旧不打——少打只是吃不到缓存，打错了家可能被拒（被拒也会
    去掉重发，见 `EffortRetryModel`）。
    """
    return "claude" in model_name.lower()


def should_retry_cache_control(exc: Exception, sent: bool) -> bool:
    """同缓存键那一格：这一次打了断点、服务商点名 `cache_control`（不认这个字段、断点超过上限），才去掉重发。没点名的错照常往上抛。"""
    return sent and "cache_control" in str(exc).lower()


def _with_cache_control(message: dict[str, Any], ttl: str | None = CACHE_TTL) -> dict[str, Any] | None:
    """这一条打上断点：字符串内容转成只有一块的内容列表（字一个不改），最后一块和消息本身各带一个 `cache_control`（`cache_control_marker`）。
    没有内容可挂（只有工具调用的那种助手消息）回 `None`。"""
    content = message.get("content")
    if isinstance(content, str) and content:
        parts: list[Any] = [{"type": "text", "text": content}]
    elif isinstance(content, list) and content:
        parts = [dict(part) for part in content]
    else:
        return None
    parts[-1] = {**parts[-1], "cache_control": cache_control_marker(ttl)}
    return {**message, "content": parts, "cache_control": cache_control_marker(ttl)}


def _forget_cache_ttl(key: tuple[str, str]) -> None:
    """这一家不认 `ttl`：记住，日志一行（只有主机名和模型名）。"""
    _CACHE_TTL_UNSUPPORTED.add(key)
    _PROVIDER_LOG.info("cache ttl not accepted: host=%s model=%s (5-minute cache from now on)", urlparse(key[0]).netloc, key[1])


def mark_cache_breakpoints(
    openai_messages: list[Any], messages: list[ModelMessage], parts: list[Any] | None, profile: Any, ttl: str | None = CACHE_TTL,
) -> list[Any]:
    """在发出去的那一串上打两个缓存断点（Anthropic 最多认 4 个，这里只用 2 个位置）：

    1. **开头固定那一段的最后一条**：总说明、技能那几条 system 里最后一条（这一轮会变的那一段不算：它在 `round_instructions_last` 之后
       已经不在开头了；挪不动的时候它还在开头，含着它的那几条一律不挑）。每一轮逐字一样，断点也每一轮都在它上面。
    2. **这一轮那一段之前的最后一条**：上一轮为止的历史末尾（「这一轮那一段」= 这一轮会变的开场 + 作者这一轮的话；挪过之后两样合成
       一条 user，挪不动时作者那句是原话，认法同 `round_instructions_last`）。下一轮这一条还在原处，前缀从它往前整份读缓存；同一轮里工具来回的那几次请求，前缀也是这一份。

    **不打在这一轮那一段上**：它每一轮都变，打在那里等于每一轮写一份下一轮用不上的缓存。第一轮没有历史：开场盘点和第一轮作者那一条合成了一条
    （`opening_with_first_words`，单子 order-be-request-shape I5），它带着这一轮那一段，第 2 处没有地方落、落回第 1 处，只打一个；~~第 2 处落在开场盘点那一条上~~
    （`agent.opening_inventory`，新对话第一轮作者那句前面，以后每一轮逐字在原处）；它前面连盘点都没有时落回第 1 处，只打一个。
    认不出作者这一轮的话就只打第 1 处。
    """
    from pydantic_ai.messages import ModelRequest, UserPromptPart

    dynamic = [part.content for part in parts or [] if getattr(part, "dynamic", False)]
    role = profile.get("openai_system_prompt_role", None) or "system"
    marked = list(openai_messages)

    def carries_round_text(message: Any) -> bool:
        # 挪过之后它在作者这一轮那条 user 里（`round_instructions_last`），挪不动时它还是开头那几条 system 里的一条：两种都认。
        content = message.get("content")
        return message.get("role") in (role, "user") and isinstance(content, str) and any(words in content for words in dynamic)

    # 第 1 处：开头连着的那几条 system，碰到含着这一轮那一段的就停（挪不动时它还在开头，断点打在它后面等于每一轮都变）。
    fixed: int | None = None
    for at, message in enumerate(marked):
        if message.get("role") != role or carries_round_text(message):
            break
        fixed = at

    # 第 2 处：这一轮那一段（作者这一轮的话 + 紧挨在它前面的那几条开场）之前，最后一条挂得上的。
    user_text = next(
        (part.content for message in reversed(messages) if isinstance(message, ModelRequest)
         for part in reversed(message.parts) if isinstance(part, UserPromptPart)),
        None,
    )
    history_end: int | None = None
    if isinstance(user_text, str):
        # 作者这一轮那一条：挪过之后带着本轮开场（不再等于原话），挪不动时就是原话。
        round_start = next((at for at in range(len(marked) - 1, -1, -1) if marked[at].get("role") == "user"
                            and (marked[at].get("content") == user_text or carries_round_text(marked[at]))), None)
        if round_start is not None:
            while round_start > 0 and carries_round_text(marked[round_start - 1]):
                round_start -= 1
            history_end = next((at for at in range(round_start - 1, -1, -1)
                                if _with_cache_control(marked[at]) is not None), None)
    # 它前面要是还夹着这一轮那一段（挪不动的时候），这一处每一轮都变，不打。
    if history_end is not None and any(carries_round_text(message) for message in marked[:history_end]):
        history_end = None
    for at in {at for at in (fixed, history_end) if at is not None}:
        marked[at] = _with_cache_control(marked[at], ttl) or marked[at]
    return marked


def round_instructions_last(
    openai_messages: list[Any], messages: list[ModelMessage], parts: list[Any] | None, profile: Any,
) -> list[Any]:
    """把这一轮会变的那一段开场挪到**历史之后、作者这一轮的话前面**（作者 10-05：提示词缓存）。

    pydantic-ai 把 `instructions` 的每一段各做成一条 system 消息，**一律插在开头那几条 system 后面、整段历史前面**。几家服务商都按
    「请求开头一模一样的那一段」自动缓存，而开场里焦点、前情提要、本轮上下文清单、方向、提议结局每一轮都变——留在开头的话，从它起往
    后整段历史每轮都按原价重算。

    哪一段是「这一轮会变的」由 pydantic-ai 自己记：`agent.dispatch` 把它当函数传进去，记成 `dynamic=True`（固定的「可用技能」是字面
    字符串，`dynamic=False`，照旧留在开头）。挪到的位置认的是**这一轮作者那句话**：消息里最后一个 `UserPromptPart` 的原文，在发出去的
    那一串里最后一次出现的那一条（工具来回、重试提示混在后面也认得准）。

    认不出来就原样不动：这家服务商不收多条 system（pydantic-ai 会把开头那几条并成一条，见 `openai_chat_supports_multiple_system_messages`）、
    作者那句不是一段纯文字、找不到那一条——挪错位置比不挪更糟。

    **挪过去之后和作者这一轮的话合成一条 user**（一段字符串）：开头写明 `ROUND_TEXT_LEAD`，原来那一段一个字不改，空一行，单起一行
    `AUTHOR_WORDS_LEAD`，下一行是作者原话一字不差。

    - ~~原样一条 system~~：中转把 OpenAI 的请求转成 Gemini / Claude 原生的那一种时，**消息里所有的 system 不论排在哪，都收进开头那一段**
      （new-api 的 `oai_chat/to_gemini_chat_req.go` 收进 `systemInstruction`、`to_claude_messages_req.go` 收进顶层 `system`），挪到历史后面的
      这一段又被拼回整段历史前面——每一轮新的第一次请求只中到总说明、工具、技能那一截（作者 10-11：`gemini-3.8-flash-n` 新一轮只中 1.86 万、
      两次是 0，同一轮里九成五以上）。user 消息没有哪家会挪。
    - ~~单独一条 user、排在作者那句前面~~（`81d36bb`）：两条 user 挨着。new-api 转 Claude 时把相邻的 user 字符串用一个空格拼起来，作者的话
      粘在「本轮开场」末尾、看着像附上的内容；`deepseek-reasoner` 2025 年对挨着的 user 回 400。合成一条、作者的话前面有自己那一行（CONTROL
      10-12 定）。用字符串不用内容块列表：DeepSeek 一类不一定收列表。
    - 只在发出去的这一串里合：作者那句存的照旧是原话（`round.user_message`），下一轮重放时就是原话那一条，和上一轮发出去的在这一条内容的
      第一个字分开——它前面那一截（总说明、工具、技能、开场盘点、更早几轮的历史）逐字一样。
    """
    from pydantic_ai.messages import ModelRequest, UserPromptPart

    dynamic = [part.content for part in parts or [] if getattr(part, "dynamic", False)]
    if not dynamic or not profile.get("openai_chat_supports_multiple_system_messages", True):
        return openai_messages
    user_text = next(
        (part.content for message in reversed(messages) if isinstance(message, ModelRequest)
         for part in reversed(message.parts) if isinstance(part, UserPromptPart)),
        None,
    )
    if not isinstance(user_text, str):
        return openai_messages
    role = profile.get("openai_system_prompt_role", None) or "system"
    kept = list(openai_messages)
    moved: list[str] = []
    for content in dynamic:
        at = next((i for i, one in enumerate(kept) if one.get("role") == role and one.get("content") == content), None)
        if at is None:
            return openai_messages
        moved.append(str(kept.pop(at)["content"]))
    target = next((i for i in range(len(kept) - 1, -1, -1)
                   if kept[i].get("role") == "user" and kept[i].get("content") == user_text), None)
    if target is None:
        return openai_messages
    said = "\n".join([ROUND_TEXT_LEAD, *moved]) + f"\n\n{AUTHOR_WORDS_LEAD}\n{user_text}"
    return [*kept[:target], {**kept[target], "content": said}, *kept[target + 1:]]


def cache_usage_fields(raw: Any) -> dict[str, int]:
    """服务商回报的用量里，名字（连上层名）带 `cache` 的每一个数：`prompt_tokens_details.cached_tokens`、`cache_read_input_tokens`、
    `cache_creation.ephemeral_5m_input_tokens`……嵌在里面的用点连起来。各家中转回报命中用的名字不一样，先原样都记下来，再看哪一个是。"""
    found: dict[str, int] = {}

    def walk(value: Any, path: str) -> None:
        if isinstance(value, dict):
            for name, inner in value.items():
                walk(inner, f"{path}.{name}" if path else str(name))
        elif isinstance(value, int) and not isinstance(value, bool) and "cache" in path.lower():
            found[path] = value

    walk(raw, "")
    return found


def _with_cache_usage(mapped: Any, response: Any) -> Any:
    """pydantic-ai 只把顶层的整数留在 `details` 里，`prompt_tokens_details` 那种嵌着的（除了它认得的 `cached_tokens`）整个丢掉。这里把
    原始用量里带 `cache` 的数全补进 `details`（嵌着的用点连名字），日志那一行（`agent.log_round_usage`）照名字列出来。"""
    raw = getattr(response, "usage", None)
    if raw is None:
        return mapped
    fields = cache_usage_fields(raw.model_dump(exclude_none=True))
    if fields:
        mapped.details = {**mapped.details, **fields}
    return mapped


class _RelayStreamedResponse(OpenAIStreamedResponse):
    """对话走的流式那一条。比 pydantic-ai 原来那一条多两件事：用量里带 cache 的数补齐（`_with_cache_usage`）；**工具调用、正文之后再来的
    思考另起一块**（`_map_thinking_delta`）。"""

    # 这一块思考之后有没有来过正文、工具调用；来过的话，下一段思考是新的一块（第几块记在 `_thinking_block`）。
    _other_part_since_thinking = False
    _thinking_block = 0

    def _map_usage(self, response: Any) -> Any:
        return _with_cache_usage(super()._map_usage(response), response)

    async def _get_event_iterator(self) -> Any:
        _announce_stream(self)
        async for event in super()._get_event_iterator():
            yield event

    def _map_thinking_delta(self, choice: Any) -> Any:
        """中转在工具调用之后又回一段思考（作者 10-05：聊天整轮没回应；真打 botcf 抓到的：`reasoning_content` 一个换行 → 工具调用 → 又一个
        换行）。pydantic-ai 按固定的 vendor id（字段名）把后来那一段接回最前面那一块思考上，而 AG-UI 那一层在工具调用那一块开始时已经把
        前一块收了尾，一接就 `AssertionError: handle_thinking_start must be called before handle_thinking_delta`，整轮 RUN_ERROR、一轮都
        存不下。

        这里只换 vendor id：正文、工具调用之后再来的思考用一个新的（`reasoning_content#1`…），pydantic-ai 就另起一块、AG-UI 先开头再接字。
        块的 `id` 照旧是字段名，下一轮发回去时几块照旧并进 `reasoning_content` 那一格（field 模式）。空串、不是字符串的照 pydantic-ai 原样处理。
        """
        fields = (self._model_profile.get("openai_chat_thinking_field", None), "reasoning", "reasoning_content")
        found = next(((name, value) for name in fields if name
                      for value in (getattr(choice.delta, name, None),) if isinstance(value, str) and value), None)
        if found is None:
            yield from super()._map_thinking_delta(choice)
            return
        name, content = found
        if self._other_part_since_thinking:
            self._thinking_block += 1
            self._other_part_since_thinking = False
        vendor = name if self._thinking_block == 0 else f"{name}#{self._thinking_block}"
        yield from self._parts_manager.handle_thinking_delta(
            vendor_part_id=vendor, id=name, content=content, provider_name=self.provider_name,
        )

    def _map_text_delta(self, choice: Any) -> Any:
        if choice.delta.content:
            self._other_part_since_thinking = True
        yield from super()._map_text_delta(choice)

    def _map_tool_call_delta(self, choice: Any) -> Any:
        if choice.delta.tool_calls:
            self._other_part_since_thinking = True
        yield from super()._map_tool_call_delta(choice)


def note_sent_effort(model: Any, effort: object) -> None:
    """这一次请求**真发出去的**那一档，按先后记在这个模型对象上（作者 2026-10-15：「看似生效实则还在用之前模型」——想多久也是同一件事）。

    服务商拒过、退了一档的（`_EFFORT_CEILING`）就是退之后那一档，整格不发是 `None`：作者在滑动条上选了 `xhigh`、这一家只认到 `high`，
    界面上看不出来，记下来才查得到。`configured_model` 每一轮现建一个对象，所以这一串就是这一轮的（`sent_efforts`，进 `collab.round_model`）。
    """
    model.__dict__.setdefault("sent_efforts", []).append(effort if isinstance(effort, str) else None)


def sent_efforts(model: Any) -> list[str | None]:
    """这一轮每一次请求真发出去的那一档（`note_sent_effort`）。测试里换成桩的模型没有这一串，是空的。"""
    return list(getattr(model, "__dict__", {}).get("sent_efforts", []))


async def _auto_retry_once(model: Any, error: BaseException, retried: bool) -> bool:
    """建请求那一下出了错：该自动重试的（`auto_retry.retry_code`，这一个模型打开了、这一次请求还没重试过）说一声、等一会、回 True（再发一次）。
    已经重试过一次的，把「已自动重试过」记在异常上（RUN_ERROR 的 `rawEvent.autoRetried` 照它），回 False。"""
    if retried:
        auto_retry.mark_retried(error)
        return False
    code = auto_retry.retry_code(error) if getattr(model, "auto_retry_once", False) else None
    if code is None:
        return False
    await auto_retry.before_retry(error, code)
    return True


class EffortRetryModel(OpenAIChatModel):
    def _provider_key(self) -> tuple[str, str]:
        return (str(getattr(getattr(self.provider, "client", None), "base_url", "")), self.model_name)

    def _sends_cache_control(self) -> bool:
        return wants_cache_control(self.model_name) and self._provider_key() not in _CACHE_CONTROL_UNSUPPORTED

    def _cache_ttl(self) -> str | None:
        return None if self._provider_key() in _CACHE_TTL_UNSUPPORTED else CACHE_TTL

    async def _map_messages(self, messages: Any, model_request_parameters: ModelRequestParameters, *,
                            model_settings: Any = None) -> Any:
        mapped = await super()._map_messages(messages, model_request_parameters, model_settings=model_settings)
        parts = self._get_instruction_parts(messages, model_request_parameters)
        moved = opening_with_first_words(round_instructions_last(mapped, list(messages), parts, self.profile))
        if not self._sends_cache_control():
            return moved
        return mark_cache_breakpoints(moved, list(messages), parts, self.profile, self._cache_ttl())

    def _map_usage(self, response: Any) -> Any:
        return _with_cache_usage(super()._map_usage(response), response)

    @property
    def _streamed_response_cls(self) -> type[OpenAIStreamedResponse]:
        return _RelayStreamedResponse

    # 临时出错自动重试一次（`auto_retry`）：`configured_model` / 正文模型那两路打开，整理索引不打开。提示走事件流的旁路（`auto_retry.with_side_events`）。
    auto_retry_once = False

    async def _completions_create(self, messages: list[ModelMessage], stream: bool,
                                  model_settings: OpenAIChatModelSettings,
                                  model_request_parameters: ModelRequestParameters) -> Any:
        key = self._provider_key()
        settings: dict[str, Any] = dict(model_settings)
        wanted = settings.get("openai_reasoning_effort")
        if isinstance(wanted, str) and key in _EFFORT_CEILING:
            # 记住的那一档直接用，不再每一轮先撞一次：作者要的比它高就发它，比它低就照作者的；整格不认就不发。
            ceiling = _EFFORT_CEILING[key]
            if ceiling is None:
                settings.pop("openai_reasoning_effort", None)
            elif _effort_rank(wanted) > _effort_rank(ceiling):
                settings["openai_reasoning_effort"] = ceiling
        if key in _CACHE_KEY_UNSUPPORTED:
            settings.pop("openai_prompt_cache_key", None)
        # 被点名的那一项退一步重发，并记住这一家（下一轮起照记住的发）：思考深度 `xhigh` / `max` 先退到 `high`、再被拒就整格不发；
        # 缓存键、缓存断点没有档可退，被拒就整个不发。几项都可能被点名，一次只动一项；每次重发都比上一次少一档或少一项，转不了几圈。
        # 服务商临时出错（429 / 5xx / 连不上 / 超时）另算：至多再发 1 次（`auto_retry`，作者 11-11），只在对话、正文模型上打开。
        retried = False
        while True:
            sent_cache_control = self._sends_cache_control()
            sent_ttl = sent_cache_control and self._cache_ttl() is not None
            try:
                response = await super()._completions_create(messages, stream, settings, model_request_parameters)  # type: ignore[call-overload,arg-type]
                note_sent_effort(self, settings.get("openai_reasoning_effort"))
                return response
            except Exception as exc:
                if should_retry_reasoning_effort(exc, settings):
                    lower = _effort_step_down(str(settings["openai_reasoning_effort"]))
                    _EFFORT_CEILING[key] = lower
                    if lower is None:
                        settings.pop("openai_reasoning_effort", None)
                    else:
                        settings["openai_reasoning_effort"] = lower
                    continue
                if should_retry_prompt_cache_key(exc, settings):
                    _CACHE_KEY_UNSUPPORTED.add(key)
                    settings.pop("openai_prompt_cache_key", None)
                    continue
                if should_retry_cache_ttl(exc, sent_ttl):
                    # 先退一小步：断点留着、去掉 `ttl`（5 分钟）。点名 `cache_control.ttl` 的也先走这一支，重发还被拒才整个去掉。
                    _forget_cache_ttl(key)
                    continue
                if should_retry_cache_control(exc, sent_cache_control):
                    # 断点是 `_map_messages` 照这一格打的：记进去，重发那一次就不打了。日志只记中转的主机名和模型名。
                    _CACHE_CONTROL_UNSUPPORTED.add(key)
                    _PROVIDER_LOG.info("cache_control not accepted: host=%s model=%s (no cache breakpoints from now on)",
                                       urlparse(key[0]).netloc, key[1])
                    continue
                if await _auto_retry_once(self, exc, retried):
                    retried = True
                    continue
                raise


# ---------------------------------------------------------------------------
# Anthropic 协议（Messages API）那一档：pydantic-ai 的 `AnthropicModel`，套一层 `ClaudeModel` 补四件事——思考深度、本轮那一段的位置、
# 缓存断点、被拒退一步。合同：contracts/model-settings.json 的 `protocol` / `anthropicThinking`。
# ---------------------------------------------------------------------------

ANTHROPIC_VERSION = "2023-06-01"
"""拉模型列表时的 `anthropic-version` 头（Messages API 现行的那一版；SDK 发消息时自己带同一个值）。"""

# Anthropic 每次都要给 `max_tokens`（不给 pydantic-ai 填 4096，一大段回答写到一半就截了）。32000：Claude 4 系列都至少认这么多输出
# （Opus 4 / 4.1 的上限就是 32k），够写一整章；思考也算在里面——按预算思考的那几个模型，预算最多 24000，留 8000 给回答。
ANTHROPIC_MAX_TOKENS = 32000

# 思考深度五档 → Anthropic 的思考参数（合同 `anthropicThinking`）。看模型（pydantic-ai 的 Anthropic 模型档案，按模型名认）：
# - 认「自适应思考」的（Opus 4.6+、Sonnet 4.6+）：`thinking: {type: adaptive}` + `output_config.effort` = 这一档，五档正好一一对上；
#   不认 `xhigh` 的（4.7 之前）把 `xhigh` 换成 `high`（往下退，同 `stepDown`）。
# - 只认「按预算思考」的（更早的、以及名字认不出来的）：`thinking: {type: enabled, budget_tokens: 下表}`；认 `effort` 的（Opus 4.5）
#   再带上 effort。
ANTHROPIC_THINKING_BUDGETS: dict[str, int] = {"low": 2048, "medium": 8000, "high": 16000, "xhigh": 24000, "max": 24000}

# 对话那两条客户端（OpenAI 兼容、Anthropic）的读超时（两块之间最多等多久）。~~10 秒~~：10-05 真打 botcf 的 Anthropic 协议
# （claude-opus-4-8、思考深度 high），一轮里工具来回的第二次请求 10 秒没回一个字节就 `ReadTimeout`、整轮断了——中转把思考攒着不往外吐，
# 深一点的思考就是十几秒的空等。OpenAI 兼容那条同一个中转、同一种空等（作者现在聊天走的就是它），一起放到 300 秒。连接照旧 10 秒
# （连不上早点说）。拉模型列表那几处还是 10 秒：那是一下就回的请求，等不着思考。
CHAT_READ_TIMEOUT = 300.0

ROUND_TEXT_LEAD = "本轮开场（系统附上的，不是作者的话）"
"""本轮那一段（焦点、前情提要、本轮上下文清单……）在 Anthropic 那条路上是一块文字，开头这几个字同开场盘点的写法（`agent.OPENING_LEAD`）。"""

AUTHOR_WORDS_LEAD = "作者这一轮的话："
"""OpenAI 兼容那条路上本轮那一段和作者这一轮的话合成一条 user（`round_instructions_last`）：作者原话前面单起的那一行（CONTROL 10-12）。"""

OPENING_LEAD = "开场盘点（系统附上的，不是作者的话）"
"""开场盘点那一条的开头（`agent.opening_inventory`）。OpenAI 兼容那条路上照它认出那一条，和紧跟着的作者那一条合成一条（`opening_with_first_words`）。"""


def opening_with_first_words(openai_messages: list[Any]) -> list[Any]:
    """开场盘点那一条和紧跟着的作者第一轮那一条合成一条 user（单子 order-be-request-shape，EXP-BATCH4 单 17 · I5）：盘点在前、一字不改，空一行，
    后面是作者那一条——第一轮挪过本轮那一段的（开头是 `ROUND_TEXT_LEAD`，作者原话前面已经有 `AUTHOR_WORDS_LEAD` 那一行）原样接上；重放的
    （以后每一轮历史里的第一轮）是作者原话，前面补单起的一行 `AUTHOR_WORDS_LEAD`。

    ~~两条挨着的 user~~：本轮那一段 10-12 修过同一个形状（`round_instructions_last` 那一段写着原因：new-api 转 Claude 用一个空格把相邻的 user
    字符串拼起来、`deepseek-reasoner` 对挨着的 user 回 400），开场这一对漏了——拼起来以后作者第一句话落进「开场盘点（系统附上的，不是作者的话）」
    那一条里，之后每一轮都这样。用字符串不用内容块列表（同 `round_instructions_last`）。只在发出去的这一串里合：存的照旧是盘点（`thread.opening_text`）
    和作者原话（`round.user_message`）两样。作者那一条不是一段纯文字（带图之类）就不合。

    压过的对话（单 33 第二步）：开场盘点后面接着压缩摘要、同一段，开头照旧是 `OPENING_LEAD`；没有开场盘点的旧对话，那一段开头是 `SUMMARY_LEAD`，
    同样和作者那一条合成一条。"""
    out: list[Any] = []
    at = 0
    while at < len(openai_messages):
        one = openai_messages[at]
        after = openai_messages[at + 1] if at + 1 < len(openai_messages) else None
        if (isinstance(one, dict) and one.get("role") == "user" and isinstance(one.get("content"), str)
                and one["content"].startswith((OPENING_LEAD, SUMMARY_LEAD)) and isinstance(after, dict) and after.get("role") == "user"
                and isinstance(after.get("content"), str)):
            words = after["content"]
            if not words.startswith(ROUND_TEXT_LEAD):
                words = f"{AUTHOR_WORDS_LEAD}\n{words}"
            out.append({**after, "content": f"{one['content']}\n\n{words}"})
            at += 2
            continue
        out.append(one)
        at += 1
    return out

_UNCACHEABLE_BLOCKS = frozenset({"thinking", "redacted_thinking"})
"""Anthropic 不许在思考块上直接打 `cache_control`：往前找挂得上的那一块时跳过它们。"""


def anthropic_base_url(base_url: str) -> str:
    """SDK 要的是**不带 `/v1` 的根**（它自己接 `/v1/messages`、`/v1/models`）。作者可能填 `https://api.anthropic.com`，也可能照 OpenAI
    的习惯填带 `/v1` 的，或者中转给的地址：去掉末尾的 `/`、`/messages`、`/v1`，两种写法落到同一个根上。"""
    return base_url.strip().rstrip("/").removesuffix("/messages").removesuffix("/v1")


def anthropic_thinking_settings(level: str | None, profile: Any) -> dict[str, Any]:
    """这一档思考深度发成哪几个 Anthropic 参数（见 `ANTHROPIC_THINKING_BUDGETS` 头上）。`None` = 这一格不发（被拒到底之后）。"""
    if level is None:
        return {}
    supports_xhigh = bool(profile.get("anthropic_supports_xhigh_effort", False))
    effort = "high" if level == "xhigh" and not supports_xhigh else level
    if profile.get("anthropic_supports_adaptive_thinking", False):
        return {"anthropic_thinking": {"type": "adaptive"}, "anthropic_effort": effort}
    settings: dict[str, Any] = {"anthropic_thinking": {"type": "enabled", "budget_tokens": ANTHROPIC_THINKING_BUDGETS[level]}}
    if profile.get("anthropic_supports_effort", False):
        settings["anthropic_effort"] = effort
    return settings


def should_retry_anthropic_effort(exc: Exception, settings: dict[str, Any]) -> bool:
    """服务商点名 `effort`（这一档太高、或这个模型不认）：退一档重发。"""
    return "effort" in str(exc).lower() and "anthropic_effort" in settings


def should_retry_anthropic_thinking(exc: Exception, settings: dict[str, Any]) -> bool:
    """点名 `thinking` / `budget_tokens`（这个模型不认这种思考写法）：这一格整个不发。"""
    text = str(exc).lower()
    return ("thinking" in text or "budget_tokens" in text) and "anthropic_thinking" in settings


def _anthropic_blocks(content: Any) -> list[dict[str, Any]]:
    return [{"type": "text", "text": content}] if isinstance(content, str) else [dict(block) for block in content]


def claude_round_layout(
    system: Any, anthropic_messages: list[Any], parts: list[Any] | None, messages: list[ModelMessage], *, cache: bool,
    ttl: str | None = CACHE_TTL,
) -> tuple[Any, list[Any]]:
    """Anthropic 那条路上的排法和断点（同 `round_instructions_last` + `mark_cache_breakpoints` 的规矩）。

    pydantic-ai 把「这一轮会变的那一段」（`dynamic=True` 的 instructions）做成 `system` 里静态那几块后面的一块。Anthropic 的缓存前缀是
    「工具 → system → 消息」，它留在 system 里的话，整段历史都在它后面，每一轮按原价重算。Anthropic 没有「对话中间的 system」，所以：

    - 它从 system 里拿掉，做成一块文字（开头写明 `ROUND_TEXT_LEAD`）放进**作者这一轮那句话所在的那条 user 消息**里、那句话正前面。
      不放那条消息最开头：上一轮半路断了的话，这一条以工具结果开头，Anthropic 要求工具结果排在最前。
    - 断点（`cache`，≤ 4，这里只用 2 个）：① system 最后一块（总说明、技能）；② 本轮那一段之前、最后一块挂得上的（上一轮为止的历史末尾；
      新对话第一轮就是开场盘点那一块——下一轮它照旧是第一条 user 的第一块，前缀对得上）。思考块挂不了，往前跳过。
    - 认不出作者这一轮的话（找不到那一块）就原样不动：那一段留在 system 里，只打 ①。
    """
    from pydantic_ai.messages import ModelRequest, UserPromptPart

    dynamic = [part.content for part in parts or [] if getattr(part, "dynamic", False)]
    system_blocks = _anthropic_blocks(system) if system else []
    kept = [block for block in system_blocks if block.get("text") not in dynamic]
    moved = [str(block.get("text")) for block in system_blocks if block.get("text") in dynamic]
    out = [{**message, "content": _anthropic_blocks(message["content"])} for message in anthropic_messages]

    user_text = next(
        (part.content for message in reversed(messages) if isinstance(message, ModelRequest)
         for part in reversed(message.parts) if isinstance(part, UserPromptPart)),
        None,
    )
    author: tuple[int, int] | None = None
    if isinstance(user_text, str):
        author = next(((at, index) for at in range(len(out) - 1, -1, -1) if out[at].get("role") == "user"
                       for index, block in enumerate(out[at]["content"])
                       if block.get("type") == "text" and block.get("text") == user_text), None)
    if author is None:
        kept = system_blocks
    elif moved:
        at, index = author
        out[at]["content"].insert(index, {"type": "text", "text": "\n".join([ROUND_TEXT_LEAD, *moved])})

    if cache:
        # ① 打在开头连着的那几块静态的最后一块上（挪不动时那一段还在 system 里、排在静态那几块后面，跳过它）。
        fixed = None
        for index, block in enumerate(kept):
            if block.get("text") in dynamic:
                break
            fixed = index
        if fixed is not None:
            kept[fixed] = {**kept[fixed], "cache_control": cache_control_marker(ttl)}
        if author is not None:
            at, index = author
            spots = [(at, i) for i in range(index - 1, -1, -1)] + [
                (earlier, i) for earlier in range(at - 1, -1, -1) for i in range(len(out[earlier]["content"]) - 1, -1, -1)
            ]
            spot = next(((m, i) for m, i in spots if out[m]["content"][i].get("type") not in _UNCACHEABLE_BLOCKS), None)
            if spot is not None:
                m, i = spot
                out[m]["content"][i] = {**out[m]["content"][i], "cache_control": cache_control_marker(ttl)}
    return kept, out


class ClaudeModel(AnthropicModel):
    """Anthropic 协议那一档。和 `EffortRetryModel` 同一套规矩：思考深度照存的那一档发、被拒退一步并记住（`_EFFORT_CEILING`），
    缓存断点被点名就去掉并记住（`_CACHE_CONTROL_UNSUPPORTED`），一次只动一项。

    思考深度从 `openai_reasoning_effort` 那一格读：`agent.chat_model_settings` 两条路共用一个口子，这里翻成 Anthropic 的写法。
    """

    def _provider_key(self) -> tuple[str, str]:
        return (str(self._provider.base_url), self.model_name)

    def _sends_cache_control(self) -> bool:
        return self._provider_key() not in _CACHE_CONTROL_UNSUPPORTED

    def _cache_ttl(self) -> str | None:
        return None if self._provider_key() in _CACHE_TTL_UNSUPPORTED else CACHE_TTL

    async def _map_message(self, messages: list[ModelMessage], model_request_parameters: ModelRequestParameters,
                           model_settings: Any) -> Any:
        system, anthropic_messages = await super()._map_message(messages, model_request_parameters, model_settings)
        parts = self._get_instruction_parts(messages, model_request_parameters)
        return claude_round_layout(system, anthropic_messages, parts, list(messages), cache=self._sends_cache_control(),
                                   ttl=self._cache_ttl())

    def _process_response(self, response: Any, model_request_parameters: ModelRequestParameters, model_settings: Any) -> Any:
        """不走流式的那一条：用量里嵌着的缓存数（`cache_creation.ephemeral_1h_input_tokens` 之类）补进 `details`，日志那一行列得出。"""
        processed = super()._process_response(response, model_request_parameters, model_settings)
        _add_nested_cache_fields(processed.usage, getattr(response, "usage", None))
        return processed

    async def _process_streamed_response(self, response: Any, model_request_parameters: ModelRequestParameters,
                                         model_settings: Any) -> Any:
        """流式那一条换成 `_ClaudeStreamedResponse`（同一个 dataclass、多一步：嵌着的缓存数补进 `details`）。"""
        streamed = await super()._process_streamed_response(response, model_request_parameters, model_settings)
        streamed.__class__ = _ClaudeStreamedResponse
        return streamed

    auto_retry_once = False  # 同 `EffortRetryModel.auto_retry_once`

    async def _messages_create(self, messages: list[ModelMessage], stream: bool, model_settings: Any,
                               model_request_parameters: ModelRequestParameters) -> Any:
        key = self._provider_key()
        settings: dict[str, Any] = dict(model_settings)
        settings["max_tokens"] = settings.get("max_tokens") or ANTHROPIC_MAX_TOKENS
        wanted = settings.pop("openai_reasoning_effort", None)
        settings.pop("openai_prompt_cache_key", None)
        level: str | None = wanted if isinstance(wanted, str) and wanted in REASONING_EFFORTS else None
        if level is not None and key in _EFFORT_CEILING:
            ceiling = _EFFORT_CEILING[key]
            level = None if ceiling is None else (ceiling if _effort_rank(level) > _effort_rank(ceiling) else level)
        settings.update(anthropic_thinking_settings(level, self.profile))
        retried = False  # 同 `EffortRetryModel._completions_create`：临时出错至多再发 1 次
        while True:
            sent_cache_control = self._sends_cache_control()
            sent_ttl = sent_cache_control and self._cache_ttl() is not None
            try:
                response = await super()._messages_create(messages, stream, settings, model_request_parameters)  # type: ignore[call-overload]
                note_sent_effort(self, level)
                return response
            except Exception as exc:
                if should_retry_anthropic_effort(exc, settings) and level is not None:
                    level = _effort_step_down(level)
                    _EFFORT_CEILING[key] = level
                    settings.pop("anthropic_thinking", None)
                    settings.pop("anthropic_effort", None)
                    settings.update(anthropic_thinking_settings(level, self.profile))
                    continue
                if should_retry_anthropic_thinking(exc, settings):
                    level = None
                    _EFFORT_CEILING[key] = None
                    settings.pop("anthropic_thinking", None)
                    settings.pop("anthropic_effort", None)
                    continue
                if should_retry_cache_ttl(exc, sent_ttl):
                    _forget_cache_ttl(key)
                    continue
                if should_retry_cache_control(exc, sent_cache_control):
                    _CACHE_CONTROL_UNSUPPORTED.add(key)
                    _PROVIDER_LOG.info("cache_control not accepted: host=%s model=%s (no cache breakpoints from now on)",
                                       urlparse(key[0]).netloc, key[1])
                    continue
                if await _auto_retry_once(self, exc, retried):
                    retried = True
                    continue
                raise


def _add_nested_cache_fields(usage: Any, raw: Any) -> None:
    """pydantic-ai 的 Anthropic 用量只留顶层几个数（`cache_creation_input_tokens`、`cache_read_input_tokens`）；嵌着的
    `cache_creation.ephemeral_1h_input_tokens` / `ephemeral_5m_input_tokens`（按 1 小时 / 5 分钟分开记的写入）补进 `details`，名字用点连，
    好看出是不是真按 1 小时写的。顶层那几个不动。"""
    if raw is None or usage is None:
        return
    nested = {name: value for name, value in cache_usage_fields(raw.model_dump(exclude_none=True)).items() if "." in name}
    if nested:
        usage.details = {**usage.details, **nested}


class _UsageTap:
    """包住 Anthropic 那一串原始事件：原样往下交，顺手把带用量的事件（`message_start` / `message_delta`）里的用量记下最新那一份。
    `close_stream` 要 `.source`，照样给。"""

    def __init__(self, inner: Any) -> None:
        self.inner = inner
        self.source = getattr(inner, "source", None)
        self.usage: Any = None

    def __aiter__(self) -> Any:
        return self._iterate()

    async def _iterate(self) -> Any:
        async for event in self.inner:
            message = getattr(event, "message", None)
            usage = getattr(message, "usage", None) if message is not None else getattr(event, "usage", None)
            if usage is not None and getattr(usage, "cache_creation", None) is not None:
                self.usage = usage
            yield event


class _ClaudeStreamedResponse(AnthropicStreamedResponse):
    """Anthropic 流式那一条：跑完把最后那份用量里嵌着的缓存数补进 `details`（`_add_nested_cache_fields`）。"""

    async def _get_event_iterator(self) -> Any:
        _announce_stream(self)
        tap = _UsageTap(self._response)
        self._response = tap  # type: ignore[assignment]
        try:
            async for event in super()._get_event_iterator():
                yield event
        finally:
            _add_nested_cache_fields(self._usage, tap.usage)


def _http_client() -> Any:
    """拉模型列表用的客户端（测试换成假服务商）。"""
    return httpx2.AsyncClient(timeout=10.0)


class ModelListStatusError(RuntimeError):
    """拉模型列表时服务商回了非 2xx：带着状态码（`model_list_failure_reason` 照它翻成人话）。`key_rejected`：回包点名是密钥不对
    （Gemini 密钥错回的是 400 `API_KEY_INVALID`，不是 401）。"""

    def __init__(self, status_code: int, *, key_rejected: bool = False) -> None:
        super().__init__(f"{status_code} model list failed")
        self.status_code = status_code
        self.key_rejected = key_rejected


MODEL_LIST_NOT_A_LIST = "服务商返回的不是模型列表"
MODEL_LIST_CANNOT_CONNECT = "无法连接服务商，请检查域名和 Base URL"
MODEL_LIST_TIMEOUT = "连接服务商超时"
MODEL_LIST_REFUSED = "服务商拒绝了请求（401）"
# Gemini 密钥错（`API_KEY_INVALID`）回 400：照「别的 4xx」那一句会叫作者去手动添加模型名，不会去查密钥。
MODEL_LIST_KEY_INVALID = "服务商说这个密钥无效（400），请检查密钥"


def model_list_failure_reason(exc: BaseException) -> str:
    """拉模型列表没成，面板上原样显示的那一句（`POST /settings/provider/models` 的 `reason`；单子 order-be-request-shape，EXP-BATCH4 单 17 · I7）。
    按状态码说：401 拒绝、403 这个密钥没有权限、404 这个服务商不提供模型列表（可以手动添加）、429 请求太多、5xx 服务商那边出错、别的 4xx 不接受；
    超时说超时；**真连不上**（连接错误）才说「无法连接服务商，请检查域名和 Base URL」；回的不是模型列表照说。~~除了 401 和超时一律「无法连接」~~：
    中转不提供 /models、回 404 也这么说，作者去改地址，一改地址密钥就清掉，好好的档案改坏了。屏幕上的字：按钮叫「获取模型列表」，
    手动添加那一格叫「手动添加模型名」。"""
    import openai

    status = getattr(exc, "status_code", None)
    if isinstance(status, int) and not isinstance(status, bool):
        if status == 401:
            return MODEL_LIST_REFUSED
        if status == 400 and getattr(exc, "key_rejected", False):
            return MODEL_LIST_KEY_INVALID
        if status == 403:
            return "服务商不让这个密钥获取模型列表（403）：可能是密钥没有这个权限、或者被限制了；可以手动添加模型名"
        if status == 404:
            return "这个服务商不提供模型列表（404），可以手动添加模型名"
        if status == 429:
            return "服务商说请求太多了（429），过一会儿再获取"
        if status >= 500:
            return f"服务商那边出错了（{status}），过一会儿再获取"
        return f"服务商不接受获取模型列表的请求（{status}），可以手动添加模型名"
    text = str(exc)
    lowered = text.lower()
    if isinstance(exc, (openai.APITimeoutError, httpx2.TimeoutException)) or "timeout" in lowered or "timed out" in lowered:
        return MODEL_LIST_TIMEOUT
    if isinstance(exc, (openai.APIConnectionError, httpx2.TransportError)) or "connect" in lowered or "name or service" in lowered:
        return MODEL_LIST_CANNOT_CONNECT
    if "401" in text or "unauthorized" in lowered:
        return MODEL_LIST_REFUSED
    if isinstance(exc, (TypeError, ValueError, AttributeError, openai.APIResponseValidationError)):
        # SDK 收到网页之类（不是 JSON、或者 JSON 里没有模型那一格）时抛的就是这几种。
        return MODEL_LIST_NOT_A_LIST
    return "获取模型列表时出错了，服务商回的东西认不出来；可以手动添加模型名"


async def list_anthropic_models(base_url: str, api_key: str | None) -> list[str]:
    """Anthropic 协议那一档的模型列表：`GET {根}/v1/models`，带 `x-api-key`（无需 key 的档不带）和 `anthropic-version` 头。一页最多
    1000 个，`has_more` 就接着翻（最多翻 10 页）。回非 2xx 就抛，错误里带状态码（调用处照它翻成人话）。"""
    headers = {"anthropic-version": ANTHROPIC_VERSION}
    if api_key:
        headers["x-api-key"] = api_key
    models: list[str] = []
    after: str | None = None
    async with _http_client() as client:
        for _ in range(10):
            params = {"limit": "1000", **({"after_id": after} if after else {})}
            response = await client.get(f"{anthropic_base_url(base_url)}/v1/models", headers=headers, params=params)
            if response.status_code >= 400:
                raise ModelListStatusError(response.status_code)
            try:
                body = response.json()
            except ValueError as exc:
                raise TypeError("服务商返回的不是模型列表") from exc
            data = body.get("data") if isinstance(body, dict) else None
            if not isinstance(data, list):
                raise TypeError("服务商返回的不是模型列表")
            models.extend(str(item["id"]) for item in data if isinstance(item, dict) and isinstance(item.get("id"), str))
            after = body.get("last_id") if body.get("has_more") else None
            if not isinstance(after, str) or not after:
                break
    return models


# ---------------------------------------------------------------------------
# Gemini 协议（作者 11-24）：Base URL、拉模型列表。对话那一档见 `GeminiModel`。合同：contracts/model-settings.json 的 `protocol`。
# ---------------------------------------------------------------------------

GEMINI_API_VERSION = "v1beta"
"""Gemini 缺省的接口版本那一截（官方稳定模型、`-preview` 模型和多数中转原生接口都在 `v1beta`；显式写 `/v1` 才走 `v1`）。"""


def gemini_endpoint(base_url: str) -> tuple[str, str]:
    """把作者填的 Gemini Base URL 拆成 `(根地址, api_version)`，拉模型列表（`list_gemini_models`）和发对话（`build_gemini_model`）共用这一份：

    - 末尾带 `/v1` 或 `/v1/models` → `(根, "v1")`；
    - 末尾带 `/v1beta` 或 `/v1beta/models` → `(根, "v1beta")`；
    - 只填根地址（或 `/models`）→ `(根, "v1beta")`（缺省 `v1beta`，避免 `google-genai 3.6.1` 缺省 `v1` 把 preview 模型和中转打成 404）。"""
    url = base_url.strip().rstrip("/")
    url = url.removesuffix("/models").rstrip("/")
    if url.endswith("/v1"):
        return url.removesuffix("/v1").rstrip("/"), "v1"
    if url.endswith("/v1beta"):
        return url.removesuffix("/v1beta").rstrip("/"), "v1beta"
    return url, GEMINI_API_VERSION


def gemini_base_url(base_url: str) -> str:
    """Gemini 那一档拆出来的根地址（不含 `/v1` / `/v1beta` / `/models`；版本段由 `gemini_endpoint` 一并给出）。"""
    return gemini_endpoint(base_url)[0]


def _gemini_key_rejected(response: Any) -> bool:
    """Gemini 回 400 时，回包是不是在说密钥不对（`API_KEY_INVALID`）。只看有没有那个词，回包内容不往外带。"""
    try:
        return "API_KEY_INVALID" in response.text
    except Exception:  # noqa: BLE001 - 读不出回包就当不是
        return False


async def list_gemini_models(base_url: str, api_key: str | None) -> list[str]:
    """Gemini 协议那一档的模型列表：`GET {根}/v1beta/models`，密钥放请求头 `x-goog-api-key`（无需 key 的档不带；**不放 `?key=`**，网址会进
    日志）。一页最多 1000 个，有 `nextPageToken` 就接着翻（最多翻 10 页）。只列 `supportedGenerationMethods` 里有 `generateContent` 的
    （嵌入、生成图片那些不列）；名字去掉 `models/` 那一截（`models/gemini-2.5-pro` → `gemini-2.5-pro`，SDK 两种都认）。没有
    `supportedGenerationMethods` 这一格的（中转常删掉）照列，不替作者挑。回非 2xx 就抛，错误里带状态码（调用处照它翻成人话）。"""
    headers = {"x-goog-api-key": api_key} if api_key else {}
    root, api_version = gemini_endpoint(base_url)
    models: list[str] = []
    token: str | None = None
    async with _http_client() as client:
        for _ in range(10):
            params = {"pageSize": "1000", **({"pageToken": token} if token else {})}
            response = await client.get(f"{root}/{api_version}/models", headers=headers, params=params)
            if response.status_code >= 400:
                raise ModelListStatusError(response.status_code,
                                           key_rejected=response.status_code == 400 and _gemini_key_rejected(response))
            try:
                body = response.json()
            except ValueError as exc:
                raise TypeError("服务商返回的不是模型列表") from exc
            data = body.get("models") if isinstance(body, dict) else None
            if not isinstance(data, list):
                raise TypeError("服务商返回的不是模型列表")
            for item in data:
                if not isinstance(item, dict) or not isinstance(item.get("name"), str):
                    continue
                methods = item.get("supportedGenerationMethods")
                if isinstance(methods, list) and "generateContent" not in methods:
                    continue
                models.append(item["name"].removeprefix("models/"))
            token = body.get("nextPageToken")
            if not isinstance(token, str) or not token:
                break
    return models


# 思考深度五档 → pydantic-ai 统一的 `thinking`（`GeminiModel` 读同一格 `openai_reasoning_effort`，翻成这一格再交给 `GoogleModel._translate_thinking`：
# Gemini 3+ 走 `thinking_level` LOW / MEDIUM / HIGH，2.5 走 `thinking_budget` 2048 / 8192 / 24576，均带 `include_thoughts=True`）。
GEMINI_THINKING_EFFORTS: dict[str, Literal["low", "medium", "high", "xhigh"]] = {
    "low": "low",
    "medium": "medium",
    "high": "high",
    "xhigh": "xhigh",
    "max": "xhigh",
}


def gemini_thinking_effort(level: str | None) -> Literal["low", "medium", "high", "xhigh"] | None:
    """五档思考深度翻成 pydantic-ai 统一的 `thinking` 档位。`None` = 这一格不发。"""
    if level is None:
        return None
    return GEMINI_THINKING_EFFORTS.get(level)


def should_retry_gemini_thinking(exc: Exception, sent_thinking: bool) -> bool:
    """服务商点名 `thinking` / `include_thoughts`（不支持这一档、或不认 `thinkingConfig`）：退一档或整格不发。5xx 临时错不算。"""
    if not sent_thinking:
        return False
    status = getattr(exc, "status_code", None)
    if isinstance(status, int) and not isinstance(status, bool) and status >= 500:
        return False
    text = str(exc).lower()
    return "thinking" in text or "include_thoughts" in text


def gemini_round_layout(
    system_instruction: Any,
    contents: list[Any],
    parts: list[Any] | None,
    messages: list[ModelMessage],
) -> tuple[Any, list[Any]]:
    """Gemini 原生协议那一档的排法（同 `claude_round_layout` / `round_instructions_last` 的规矩）。

    pydantic-ai 的 `GoogleModel._map_messages` 把每一轮都会变的那一段（`dynamic=True` 的 instructions）塞进 `system_instruction`；
    留在那里会让每轮前缀都变，吃不到 Gemini 2.5+ 的隐式缓存。所以把它从 `system_instruction` 拿掉，做成一块文字
    （开头写明 `ROUND_TEXT_LEAD`）插进**作者这一轮那句话所在的那条 user 消息**里、那句话正前面。找不到作者那句话就原样不动。
    """
    from pydantic_ai.messages import ModelRequest, UserPromptPart

    dynamic = [part.content for part in parts or [] if getattr(part, "dynamic", False)]
    if not dynamic or not isinstance(system_instruction, Mapping):
        return system_instruction, contents
    system_parts = list(system_instruction.get("parts") or [])
    kept = [part for part in system_parts if not (isinstance(part, Mapping) and part.get("text") in dynamic)]
    moved = [str(part["text"]) for part in system_parts if isinstance(part, Mapping) and part.get("text") in dynamic]
    if not moved:
        return system_instruction, contents

    user_text = next(
        (part.content for message in reversed(messages) if isinstance(message, ModelRequest)
         for part in reversed(message.parts) if isinstance(part, UserPromptPart)),
        None,
    )
    out: list[Any] = [
        {**item, "parts": [dict(part) if isinstance(part, Mapping) else part for part in item.get("parts") or []]}
        if isinstance(item, Mapping)
        else item
        for item in contents
    ]
    author: tuple[int, int] | None = None
    if isinstance(user_text, str):
        author = next(
            ((at, index) for at in range(len(out) - 1, -1, -1)
             if isinstance(out[at], Mapping) and out[at].get("role") == "user"
             for index in range(len(out[at]["parts"]) - 1, -1, -1)
             if isinstance(out[at]["parts"][index], Mapping)
             and out[at]["parts"][index].get("text") == user_text
             and not out[at]["parts"][index].get("thought")),
            None,
        )
    if author is None:
        return system_instruction, contents
    at, index = author
    out[at]["parts"].insert(index, {"text": "\n".join([ROUND_TEXT_LEAD, *moved])})
    new_system = {**system_instruction, "parts": kept} if kept else None
    return new_system, out


@_one_writer_at_a_time
def write_agent(package: str | Path | None = None, profile_id: str | None = None, model: str | None = None,
                reasoning_effort: str | None = None, profile_name: str | None = None) -> dict[str, Any]:
    user = user_settings()
    profiles = _profile_list(user)
    if model and profile_id is None:
        found = _find_model(model, profiles)
        if found is not None:
            found_profile, found_model = found
            model = found_model
            profile_id = str(found_profile.get("id"))
    profile = next((p for p in profiles if str(p.get("id")) == str(profile_id)), None) if profile_id else None
    if model and profile is None:
        raise ModelUnavailableError("模型所在的档案已删除")
    if model and profile is not None:
        profile_name = str(profile.get("name", profile_name or profile_id))
    existing = dict(user)
    existing["agent"] = {
        "profileId": profile_id,
        "profileName": profile_name,
        "model": model,
        "reasoningEffort": reasoning_effort,
    }
    _write(user_settings_path(), _canonical_settings(existing, profiles))
    if package is not None:
        # 书里这一份只写不读（显示与溯源，09-20 那一单），身份照全局那份按档案 id 记：只记档案名的话，档案一改名
        # 这一份就指不回去了（作者「魔女小姐」里记着一个早已不存在的档案名「11」）。
        package_existing = package_settings(package)
        package_existing.update({"version": 1, "agent": {
            "profileId": profile_id, "profileName": profile_name, "modelName": model,
            "reasoningEffort": reasoning_effort,
        }})
        _write(package_settings_path(package), package_existing)
    return {"saved": True}


# ~~`write_embedding`（`PUT /settings/embedding`，这本书用哪个嵌入模型）~~：第 2f 步删了，作者 10-26 定删掉嵌入模型。


# 索引模型（作者 10-26：「添加一个整理模型，在设置里需要指定」，发单后改名「整理模型改名叫索引模型」）：后台整理器（`organizer.py`）逐章整理正文用的那一个。存全局设置的
# `organizer` 那一格，形状同 `agent`（`profileId` / `profileName` / `model` / `reasoningEffort`），跟着人走、不跟书走。
# **没指定就不整理，不拿对话模型顶替**：整一本书是几百次调用，花的是作者的额度，用哪个模型由作者自己定（调研报告第七节）。
# 思考深度可以不指定（`null`）：那一格就不发，走服务商的默认——对话那边「界面上不再有不指定」（`reasoning_effort`）管不到这里。
ORGANIZER_KEY = "organizer"
ORGANIZER_NOT_CHOSEN = "还没指定索引模型"


def _organizer_setting(user: dict[str, Any]) -> dict[str, Any]:
    raw = user.get(ORGANIZER_KEY)
    return dict(raw) if isinstance(raw, dict) else {}


def _organizer_value(setting: dict[str, Any]) -> str | None:
    """存着的那一格写成限定名（`档案 id:模型名`，同 `models[].qualified`）；没指定是 `None`。"""
    model = setting.get("model")
    if not isinstance(model, str) or not model:
        return None
    profile_id = setting.get("profileId")
    return f"{profile_id}:{model}" if isinstance(profile_id, str) and profile_id else model


def _organizer_effort(setting: dict[str, Any]) -> str | None:
    effort = setting.get("reasoningEffort")
    return effort if isinstance(effort, str) and effort in REASONING_EFFORTS else None


def _organizer_view(setting: dict[str, Any], profiles: list[dict[str, Any]]) -> dict[str, Any]:
    """`GET /settings/model` 里索引模型那三格。"""
    value = _organizer_value(setting)
    if value is None:
        status: dict[str, Any] = {"usable": False, "reason": ORGANIZER_NOT_CHOSEN}
    else:
        try:
            _organizer_found(value, profiles)
            status = {"usable": True, "reason": None}
        except ModelUnavailableError as exc:
            status = {"usable": False, "reason": str(exc)}
    return {"organizerModel": value, "organizerReasoningEffort": _organizer_effort(setting),
            "organizerModelStatus": status}


def _organizer_found(value: str, profiles: list[dict[str, Any]], subject: str = "索引模型") -> tuple[dict[str, Any], str]:
    """限定名认到哪一档的哪个模型；用不了抛 `ModelUnavailableError`。`subject` 是那句话的主语（正文模型那一格也用它，`_writer_view`）。"""
    found = _find_model(value, profiles)
    if found is None:
        raise ModelUnavailableError(f"{subject}所在的档案已删除")
    provider, model_name = found
    if not provider.get("enabled", True):
        raise ModelUnavailableError(f"{subject}“{model_name}”所在的档案“{provider.get('name', '')}”已停用")
    if model_name not in provider.get("enabledModels", []):
        raise ModelUnavailableError(f"{subject}“{model_name}”在档案“{provider.get('name', '')}”中未启用")
    return provider, model_name


def organizer_selection() -> tuple[dict[str, Any], str, str | None] | None:
    """整理器这一次用哪一档的哪个模型、想多久：`(档案, 模型名, 思考深度或 None)`。每次现读全局设置（作者改了设置不用重启）。

    没指定是 `None`——**只认 `organizer` 那一格，不读 `agent`**。指定了却用不了（档案删了 / 停用了 / 模型没勾）抛 `ModelUnavailableError`，
    那句话进整理状态。
    """
    user = user_settings()
    setting = _organizer_setting(user)
    value = _organizer_value(setting)
    if value is None:
        return None
    provider, model_name = _organizer_found(value, _profile_list(user))
    return provider, model_name, _organizer_effort(setting)


def _with_model_slot(user: dict[str, Any], profiles: list[dict[str, Any]], key: str, profile_id: str | None,
                     model: str | None, reasoning_effort: str | None) -> dict[str, Any]:
    """全局设置里 `key` 那一格（索引模型、正文模型，形状同 `agent`）换成这一次给的，交回整份要写的设置。`model` 是空的 = 不指定，整格拿掉。
    认法同 `write_agent`：限定名或档案 id + 裸名，只给裸名就按启用池认唯一的那一档；档案不在抛 `ModelUnavailableError`（422）。"""
    existing = dict(user)
    if not model:
        existing.pop(key, None)
        return existing
    if profile_id is None:
        found = _find_model(model, profiles)
        if found is not None:
            profile_id, model = str(found[0].get("id")), found[1]
    profile = next((p for p in profiles if str(p.get("id")) == str(profile_id)), None) if profile_id else None
    if profile is None:
        raise ModelUnavailableError("模型所在的档案已删除")
    existing[key] = {
        "profileId": str(profile_id),
        "profileName": str(profile.get("name", profile_id)),
        "model": model,
        "reasoningEffort": reasoning_effort,
    }
    return existing


@_one_writer_at_a_time
def write_organizer(profile_id: str | None = None, model: str | None = None,
                    reasoning_effort: str | None = None) -> dict[str, Any]:
    """存索引模型（`PUT /settings/organizer`）。`model` 是空的 = 不指定，整格拿掉（不整理）。认法见 `_with_model_slot`。"""
    user = user_settings()
    profiles = _profile_list(user)
    existing = _with_model_slot(user, profiles, ORGANIZER_KEY, profile_id, model, reasoning_effort)
    _write(user_settings_path(), _canonical_settings(existing, profiles))
    return {"saved": True}


# 正文模型（作者 10-26 认了 `docs/调研-正文模型与交接-20261026.md` 第六节第 1 步）：对话模型写长段新正文时，交接给它写（`writer.py`、工具
# `write_prose`）。存全局设置的 `writer` 那一格，形状同 `organizer`，跟着人走、不跟书走。
# **没指定就用这一轮的对话模型写**（作者 10-26 改，调研报告第九节：「没有定义正文模型的时候，使用同一个模型，也建议使用相同的handoff方法」）：
# 照样走交接，所以没指定也是「能用」（`writerModelStatus` 是 `{usable: true, reason: null}`）。**指定了却用不了**（档案删了 / 停用了 / 模型
# 没勾）就回那句话、不写，**不悄悄换成对话模型**（作者 10-15「看似生效实则还在用之前模型」）。思考深度同索引模型：可以不指定（`null`，不发）。
WRITER_KEY = "writer"
WRITER_SUBJECT = "正文模型"


def _writer_view(setting: dict[str, Any], profiles: list[dict[str, Any]]) -> dict[str, Any]:
    """`GET /settings/model` 里正文模型那三格。没指定：`writerModel` 是 `null`、状态是能用（用这一轮的对话模型）。"""
    value = _organizer_value(setting)
    status: dict[str, Any] = {"usable": True, "reason": None}
    if value is not None:
        try:
            _organizer_found(value, profiles, WRITER_SUBJECT)
        except ModelUnavailableError as exc:
            status = {"usable": False, "reason": str(exc)}
    return {"writerModel": value, "writerReasoningEffort": _organizer_effort(setting), "writerModelStatus": status}


def writer_selection() -> tuple[dict[str, Any], str, str | None] | None:
    """交接写正文这一次用哪一档的哪个模型、想多久：`(档案, 模型名, 思考深度或 None)`。每次现读全局设置（作者改了设置不用重启）。

    没指定是 `None`（交接那一步用这一轮的对话模型）——**只认 `writer` 那一格**，不读 `agent`、不读 `organizer`。指定了却用不了（档案删了 /
    停用了 / 模型没勾）抛 `ModelUnavailableError`，那句话回给对话模型，这一次不写。
    """
    user = user_settings()
    raw = user.get(WRITER_KEY)
    setting = dict(raw) if isinstance(raw, dict) else {}
    value = _organizer_value(setting)
    if value is None:
        return None
    provider, model_name = _organizer_found(value, _profile_list(user), WRITER_SUBJECT)
    return provider, model_name, _organizer_effort(setting)


@_one_writer_at_a_time
def write_writer(profile_id: str | None = None, model: str | None = None,
                 reasoning_effort: str | None = None) -> dict[str, Any]:
    """存正文模型（`PUT /settings/writer`）。`model` 是空的 = 不指定，整格拿掉（交接时用这一轮的对话模型）。认法见 `_with_model_slot`。"""
    user = user_settings()
    profiles = _profile_list(user)
    existing = _with_model_slot(user, profiles, WRITER_KEY, profile_id, model, reasoning_effort)
    _write(user_settings_path(), _canonical_settings(existing, profiles))
    return {"saved": True}


# 人设改写用的模型（作者 11-12「AI人设的重写部分可以设置一个单独的模型，不设置的话也是用默认对话的模型」，单子 order-be-persona 末尾）：照正文模型
# 那一套——存在 `personas` 那一格里的 `rewriteModel`（`{profileId, profileName, model}`，形状同 `writer` 那一格，不带思考深度：改写照旧发 low）。
# 没指定 = 用这一轮的对话模型（能用）；指定了却用不了（档案删了 / 停用了 / 模型没勾）回那句话，**不悄悄换成对话模型**。
PERSONA_MODEL_SUBJECT = "人设改写模型"


def model_slot(profile_id: str | None, model: str | None) -> dict[str, Any] | None:
    """作者选的那一个认成要存的那一格（认法同 `_with_model_slot`：限定名或档案 id + 裸名）；`model` 空着 = 不指定，回 `None`。档案不在抛
    `ModelUnavailableError`。"""
    user = user_settings()
    return _with_model_slot(user, _profile_list(user), "slot", profile_id, model, None).get("slot")


def model_slot_view(setting: Any, subject: str) -> dict[str, Any]:
    """存着的那一格 → `{value, status}`：`value` 是限定名（没指定是 `None`），`status` 同 `writerModelStatus`（没指定也是能用）。"""
    value = _organizer_value(dict(setting) if isinstance(setting, dict) else {})
    status: dict[str, Any] = {"usable": True, "reason": None}
    if value is not None:
        try:
            _organizer_found(value, _profile_list(user_settings()), subject)
        except ModelUnavailableError as exc:
            status = {"usable": False, "reason": str(exc)}
    return {"value": value, "status": status}


def model_slot_selection(setting: Any, subject: str) -> tuple[dict[str, Any], str] | None:
    """这一次用哪一档的哪个模型：没指定是 `None`；指定了却用不了抛 `ModelUnavailableError`（那句话的主语是 `subject`）。每次现读全局设置。"""
    value = _organizer_value(dict(setting) if isinstance(setting, dict) else {})
    if value is None:
        return None
    return _organizer_found(value, _profile_list(user_settings()), subject)


class ModelUnavailableError(Exception):
    """The package model is configured but not enabled on this machine."""


def chosen_agent(choice: dict[str, Any] | None) -> dict[str, Any]:
    """这一轮用哪个模型、想多久：`_global_agent` 那个形状（`profileId` / `model` / `reasoningEffort`）。

    `choice` 是这一轮请求里带来的、作者**发出去那一刻**在界面上选着的那一个（`forwardedProps.agentChoice`，`agent._agent_choice` 核过形状；
    作者 2026-10-15：「对话过程中应当允许切换模型！目前偶现切换模型不生效，或看似生效实则还在用之前模型的情况」）。带了就照它，**不读设置**：
    选择器换模型是先改屏幕、再排队 `PUT /settings/agent`，写盘慢一点（作者的书在外置盘上）时这一轮先到，读设置读到的是上一个——复现过：
    `PUT` 慢 800ms，屏幕上 model-b，服务商收到 model-a。没带（老前端、curl、空请求体的那次探测）照旧读全局设置。

    `model` 是选择器发的那种限定名（`档案 id:模型名`，模型名自己可以带冒号，只切第一个）；裸名照全局设置里旧的裸名那样按启用池认。
    """
    if choice is None:
        return _global_agent(user_settings())
    model = choice.get("model")
    agent: dict[str, Any] = {"reasoningEffort": choice.get("reasoningEffort")}
    if not isinstance(model, str) or not model:
        agent["model"] = None
        return agent
    profile_id, separator, name = model.partition(":")
    if separator:
        agent.update({"profileId": profile_id, "model": name})
    else:
        agent["model"] = model
    return agent


def reasoning_effort(package: str | Path | None = None, choice: dict[str, Any] | None = None) -> str:
    """这一轮发给服务商的那一档：存着的那一格（这一轮请求里带了作者选的，就是那一格，见 `chosen_agent`）按 `effective_reasoning_effort` 读。

    ~~认不出（包括 `null`）就返回 `None`，这一格不发~~——界面上不再有「不指定」：屏幕上写着 `mid`，发出去却什么都没有，
    两边说的不是一回事。服务商压根不认这一格的，`EffortRetryModel` 被拒一次就记住、以后不发。
    """
    return effective_reasoning_effort(chosen_agent(choice).get("reasoningEffort"))


def _chat_profile(choice: dict[str, Any] | None) -> tuple[dict[str, Any], str] | None:
    """这一轮落在哪一档的哪个模型（`configured_model` 和 `chat_selection` 共用这一份认法）。没选模型是 `None`；选了却用不了抛
    `ModelUnavailableError`（那一档删了 / 停用了 / 模型没勾），那句话原样回给界面。"""
    agent = chosen_agent(choice)
    model = agent.get("model")
    profiles = _profile_list(user_settings())
    profile_id = agent.get("profileId")
    found = None
    if isinstance(profile_id, str) and profile_id and isinstance(model, str) and model:
        profile = next((p for p in profiles if str(p.get("id")) == profile_id), None)
        found = (profile, model) if profile is not None else None
    if found is None and not (isinstance(profile_id, str) and profile_id):
        found = _find_model(model, profiles)
    if found is None:
        if not isinstance(model, str) or not model:
            return None
        raise ModelUnavailableError("模型所在的档案已删除")
    provider, model_name = found
    if not provider.get("enabled", True):
        raise ModelUnavailableError(f"模型“{model_name}”所在的档案“{provider.get('name', '')}”已停用")
    if model_name not in provider.get("enabledModels", []):
        raise ModelUnavailableError(f"模型“{model_name}”在档案“{provider.get('name', '')}”中未启用")
    return provider, model_name


def chat_selection(choice: dict[str, Any] | None) -> dict[str, Any]:
    """这一轮选的是哪一个，记进这一轮的记录用（`collab.round_model`，作者 2026-10-15）：哪来的（请求里带的 / 读的设置）、哪一档、哪个模型、
    想多久（照 `effective_reasoning_effort` 读出来的那一档，就是要发的那一档；服务商认不到这么高、被退了一档的，另记在真发出去的那一格）。

    认不出那一档（模型没选、档案删了……）时档案那两格是 `None`：走到这里时这一轮已经过了 `configured_model` 那一道，认不出只会是测试里
    把模型换成了桩。
    """
    try:
        found = _chat_profile(choice)
    except ModelUnavailableError:
        found = None
    provider, model_name = found if found is not None else ({}, None)
    return {
        "source": "settings" if choice is None else "request",
        "profileId": str(provider["id"]) if "id" in provider else None,
        "profileName": str(provider["name"]) if "name" in provider else None,
        "model": model_name,
        "reasoningEffort": reasoning_effort(None, choice),
    }


def configured_model(package: str | Path | None = None,
                     choice: dict[str, Any] | None = None) -> OpenAIChatModel | AnthropicModel | GeminiModel | None:
    """这一轮的模型。`choice`：这一轮请求里带来的作者选的那一个，带了就照它、不读设置（`chosen_agent`）。"""
    found = _chat_profile(choice)
    if found is None:
        return None
    provider, model_name = found
    return with_auto_retry(build_model(provider, model_name))


def with_auto_retry(
    model: OpenAIChatModel | AnthropicModel | GeminiModel | None,
) -> OpenAIChatModel | AnthropicModel | GeminiModel | None:
    """对话、正文模型打开「临时出错自动重试一次」（`auto_retry`）；整理索引那一路直接用 `build_model`，不打开。"""
    if model is not None:
        model.auto_retry_once = True  # type: ignore[union-attr]
    return model


_GEMINI_NAME = re.compile(r"^(gemini|gemma)(?![a-z0-9])", re.IGNORECASE)


def is_gemini_model(model_name: str) -> bool:
    """模型名认不认得是 Google 的 Gemini / Gemma（单子 order-gemini-transform）：取最后一段（`google/gemini-2.5-flash`、`models/gemini-…`
    这种带厂商前缀、路径的只看斜杠后面那一截），不分大小写，以 `gemini` 或 `gemma` 开头、后面不是紧跟字母数字（`gemini-…`、`gemini_…`、`Gemini 2.5`
    都认；`geminix`、`my-gemini` 不认）。中转把模型改了名、名字里没有这几个字的认不出来——认不出就照通用写法发（同改之前）。"""
    last = model_name.strip().rsplit("/", 1)[-1]
    return _GEMINI_NAME.match(last) is not None


def profile_for(model_name: str, provider: OpenAIProvider) -> ModelProfile | None:
    """OpenAI 兼容那一路给这个模型名用的 profile：**Gemini 的名字**换成 pydantic-ai 自带的 `GoogleOpenAPISchemaTransformer`（工具参数转成 Gemini 函数
    声明认的 OpenAPI 3.0 子集：每一层都有 `type`、`anyOf [X, null]` 写成 `X + nullable: true`、内联 `$defs`、去 `additionalProperties`……），
    其余设定照 `OpenAIProvider` 给这个名字的缺省那一份，一样不丢；别家回 `None`（照旧用缺省，一个字不变）。

    作者 11-21：GEMINISCHEMA 合了以后又整轮 400——「`search_manuscript` functionDeclaration `parameters.chapter_ids` schema didn't specify the schema
    type field」。可空参数生成的 `anyOf` 是标准 JSON Schema（OpenAI / Anthropic 收），这条 Gemini 线路走的是 OpenAPI 子集那一版函数声明、不收；
    通用格式不改（作者问过会不会让别家不接受），只给 Gemini 那一路换写法。

    已知代价（pydantic-ai 源码注释）：`dict[str, …]` 参数的 `additionalProperties` 被去掉，Gemini 那一路这几格总是空的——`propose_card` /
    `propose_relation` / `propose_plan_node` 的 `fields`。这一单不改，见报告。"""
    if not is_gemini_model(model_name):
        return None
    from pydantic_ai.profiles.google import GoogleOpenAPISchemaTransformer

    return merge_profile(provider.model_profile(model_name), ModelProfile(json_schema_transformer=GoogleOpenAPISchemaTransformer))


def build_model(provider: dict[str, Any], model_name: str) -> OpenAIChatModel | AnthropicModel | GeminiModel | None:
    """一档的一个模型做成 pydantic-ai 的模型对象（对话那一轮 `configured_model`、后台整理器 `organizer` 共用）。档案没填地址是 `None`。"""
    base_url = provider.get("baseUrl")
    if not isinstance(base_url, str) or not base_url:
        return None
    model = model_name
    key = provider.get("apiKey")
    safe_key = safe_api_key(key)
    protocol = profile_protocol(provider)
    if protocol == "anthropic":
        # 不自动重试（失败交给 `ClaudeModel` 的退一步和 dispatch 的日志）；连接 10 秒、读 `CHAT_READ_TIMEOUT`。
        from anthropic import AsyncAnthropic
        from pydantic_ai.providers.anthropic import AnthropicProvider

        anthropic_client = AsyncAnthropic(base_url=anthropic_base_url(base_url), api_key=safe_key, max_retries=0,
                                          timeout=httpx2.Timeout(10.0, read=CHAT_READ_TIMEOUT))
        return ClaudeModel(model, provider=AnthropicProvider(anthropic_client=anthropic_client))
    if protocol == "gemini":
        # Gemini 原生协议（作者 11-24）：`GoogleProvider` + `GeminiModel`；OpenAI 兼容那一路按模型名转换（`profile_for`）照留不动。
        from .gemini_model import build_gemini_model

        return build_gemini_model(base_url, safe_key, model)
    # 同上：连接 10 秒、读 `CHAT_READ_TIMEOUT`、不自动重试。~~`timeout=10.0`~~（连读一起 10 秒，深一点的思考就掐断）。
    client = AsyncOpenAI(base_url=base_url, api_key=safe_key, max_retries=0, timeout=httpx2.Timeout(10.0, read=CHAT_READ_TIMEOUT))
    openai_provider = OpenAIProvider(openai_client=client)
    # Gemini 的名字换工具参数的写法（`profile_for`）；别家 `None` = 照 `OpenAIProvider` 的缺省，同改之前一个字不变。
    return EffortRetryModel(model, provider=openai_provider, profile=profile_for(model, openai_provider))
