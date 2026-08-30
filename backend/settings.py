"""User and package model settings, kept outside the authoritative work database."""
from __future__ import annotations

import json
import os
from contextvars import ContextVar
from pathlib import Path
from typing import Any

from pydantic_ai.models.openai import OpenAIChatModel
from pydantic_ai.providers.openai import OpenAIProvider

_PACKAGE: ContextVar[str | None] = ContextVar("settings_package", default=None)


def set_package(package: str | None) -> Any:
    return _PACKAGE.set(package)


def reset_package(token: Any) -> None:
    _PACKAGE.reset(token)


def user_settings_path() -> Path:
    root = os.getenv("NAVELSTAR_CONFIG_HOME") or os.getenv("XDG_CONFIG_HOME")
    return (Path(root).expanduser() if root else Path.home() / ".config" / "navelstar") / "settings.json"


def package_settings_path(package: str | Path) -> Path:
    return Path(package).expanduser() / "settings.json"


def _read(path: Path) -> dict[str, Any]:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return {}
    return value if isinstance(value, dict) else {}


def user_settings() -> dict[str, Any]:
    return _read(user_settings_path())


def package_settings(package: str | Path | None = None) -> dict[str, Any]:
    selected = package if package is not None else _PACKAGE.get()
    return _read(package_settings_path(selected)) if selected else {}


def _write(path: Path, value: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    os.chmod(path, 0o600)


def masked_key(key: Any) -> dict[str, Any]:
    text = key if isinstance(key, str) else ""
    return {"configured": bool(text), "hint": f"…{text[-4:]}" if text else None}


def model_view(package: str | Path) -> dict[str, Any]:
    user = user_settings()
    raw_provider = user.get("provider")
    provider: dict[str, Any] = raw_provider if isinstance(raw_provider, dict) else {}
    raw_agent = package_settings(package).get("agent")
    agent: dict[str, Any] = raw_agent if isinstance(raw_agent, dict) else {}
    return {
        "baseUrl": provider.get("baseUrl", ""),
        "apiKey": masked_key(provider.get("apiKey")),
        "enabledModels": user.get("enabledModels", []) if isinstance(user.get("enabledModels", []), list) else [],
        "model": agent.get("model"),
        "reasoningEffort": agent.get("reasoningEffort"),
        "availableModels": user.get("enabledModels", []) if isinstance(user.get("enabledModels", []), list) else [],
    }


def write_provider(base_url: str, api_key: str, enabled_models: list[str]) -> dict[str, Any]:
    _write(user_settings_path(), {"version": 1, "provider": {"baseUrl": base_url, "apiKey": api_key}, "enabledModels": enabled_models})
    return {"saved": True}


def write_agent(package: str | Path, model: str | None, reasoning_effort: str | None) -> dict[str, Any]:
    _write(package_settings_path(package), {"version": 1, "agent": {"model": model, "reasoningEffort": reasoning_effort}})
    return {"saved": True}


class ModelUnavailableError(Exception):
    """The package model is configured but not enabled on this machine."""


def reasoning_effort(package: str | Path | None = None) -> str | None:
    raw = package_settings(package).get("agent")
    agent = raw if isinstance(raw, dict) else {}
    value = agent.get("reasoningEffort")
    return value if value in {"none", "low", "medium", "high"} else None


def configured_model(package: str | Path | None = None) -> OpenAIChatModel | None:
    selected = package_settings(package)
    raw_agent = selected.get("agent")
    agent: dict[str, Any] = raw_agent if isinstance(raw_agent, dict) else {}
    model = agent.get("model")
    user = user_settings()
    raw_provider = user.get("provider")
    provider: dict[str, Any] = raw_provider if isinstance(raw_provider, dict) else {}
    base_url = provider.get("baseUrl")
    enabled = user.get("enabledModels")
    if not isinstance(base_url, str) or not base_url or not isinstance(model, str) or not model:
        return None
    if not isinstance(enabled, list) or model not in enabled:
        raise ModelUnavailableError("这本书指定的模型本机没有，去设置里选")
    key = provider.get("apiKey")
    return OpenAIChatModel(model, provider=OpenAIProvider(base_url=base_url, api_key=key or "-"))
