"""User and package model settings, kept outside the authoritative work database."""
from __future__ import annotations

import json
import os
import uuid
from contextvars import ContextVar
from pathlib import Path
from typing import Any

from openai import AsyncOpenAI
from pydantic_ai.messages import ModelMessage
from pydantic_ai.models import ModelRequestParameters
from pydantic_ai.models.openai import OpenAIChatModel, OpenAIChatModelSettings
from pydantic_ai.providers.openai import OpenAIProvider

_PACKAGE: ContextVar[str | None] = ContextVar("settings_package", default=None)


def set_package(package: str | None) -> Any:
    return _PACKAGE.set(package)


def reset_package(token: Any) -> None:
    _PACKAGE.reset(token)


def user_settings_path() -> Path:
    override = os.getenv("NAVELSTAR_CONFIG_HOME")
    if override:
        return Path(override).expanduser() / "settings.json"
    root = os.getenv("XDG_CONFIG_HOME")
    base = Path(root).expanduser() if root else Path.home() / ".config"
    return base / "navelstar" / "settings.json"


def package_settings_path(package: str | Path) -> Path:
    return Path(package).expanduser() / "settings.json"


def _read(path: Path) -> dict[str, Any]:
    try:
        value = json.loads(path.read_text(encoding="utf-8"))
    except (OSError, UnicodeDecodeError, json.JSONDecodeError):
        return {}
    return value if isinstance(value, dict) else {}


def normalize_user_settings(value: dict[str, Any]) -> dict[str, Any]:
    """Normalize legacy provider settings without writing them back to disk.

    This is deliberately a pure, idempotent read-side migration.  Invalid
    profile-shaped data is returned unchanged so callers cannot mistake a
    damaged file for a valid, empty configuration.
    """
    version = value.get("version", 1)
    if version == 1:
        raw_provider = value.get("provider")
        if raw_provider is not None and not isinstance(raw_provider, dict):
            return value
        provider = raw_provider if isinstance(raw_provider, dict) else {}
        # UUID5 makes the migration deterministic while remaining independent
        # of the profile name and base URL as identity semantics.
        profile_id = uuid.uuid5(uuid.NAMESPACE_URL, json.dumps(value, sort_keys=True, ensure_ascii=False)).hex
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
        return {"version": 2, "activeProfile": profile_id, "profiles": [profile]}
    if version == 2:
        profiles = value.get("profiles")
        if not isinstance(profiles, list) or not profiles or not all(isinstance(item, dict) for item in profiles):
            return value
        normalized_profiles: list[dict[str, Any]] = []
        for item in profiles:
            profile = dict(item)
            profile.setdefault("keyless", False)
            normalized_profiles.append(profile)
        result = dict(value)
        result["profiles"] = normalized_profiles
        active = result.get("activeProfile")
        ids = {item.get("id") for item in normalized_profiles}
        if active not in ids:
            # Keep the data usable, while retaining the original shape and
            # making the fallback explicit for callers that inspect it.
            result["activeProfile"] = normalized_profiles[0].get("id")
            result["activeProfileFallback"] = True
        return result
    return value


def user_settings() -> dict[str, Any]:
    normalized = normalize_user_settings(_read(user_settings_path()))
    # Keep the legacy top-level projection for the pre-profile model-list route
    # (wave 1 intentionally does not change app.py), while all settings logic
    # below consumes the normalized profile representation.
    profiles = normalized.get("profiles")
    active = normalized.get("activeProfile")
    if isinstance(profiles, list):
        profile = next(
            (item for item in profiles if isinstance(item, dict) and item.get("id") == active),
            None,
        )
        if isinstance(profile, dict):
            normalized = dict(normalized)
            normalized["provider"] = {
                "baseUrl": profile.get("baseUrl", ""),
                "apiKey": profile.get("apiKey", ""),
            }
            normalized["enabledModels"] = profile.get("enabledModels", [])
            normalized["availableModels"] = profile.get("availableModels", [])
            normalized["availableModelsBaseUrl"] = profile.get("availableModelsBaseUrl")
    return normalized


def package_settings(package: str | Path | None = None) -> dict[str, Any]:
    selected = package if package is not None else _PACKAGE.get()
    return _read(package_settings_path(selected)) if selected else {}


def _write(path: Path, value: dict[str, Any]) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    data = (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
    fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    try:
        os.fchmod(fd, 0o600)
        os.write(fd, data)
    finally:
        os.close(fd)


def safe_api_key(key: Any) -> str:
    return key if isinstance(key, str) and key else "-"


def masked_key(key: Any) -> dict[str, Any]:
    text = key if isinstance(key, str) else ""
    return {"configured": bool(text), "hint": f"…{text[-4:]}" if len(text) >= 5 else None}


def _profile_list(user: dict[str, Any]) -> list[dict[str, Any]]:
    profiles = user.get("profiles")
    if isinstance(profiles, list) and all(isinstance(item, dict) for item in profiles):
        return [item for item in profiles if isinstance(item, dict)]
    return []


def _active_profile(user: dict[str, Any]) -> dict[str, Any]:
    profiles = _profile_list(user)
    active = user.get("activeProfile")
    return next((item for item in profiles if item.get("id") == active), profiles[0] if profiles else {})


def model_view(package: str | Path) -> dict[str, Any]:
    user = user_settings()
    profiles = _profile_list(user)
    active_profile = _active_profile(user)
    raw_provider = user.get("provider")
    provider: dict[str, Any] = raw_provider if isinstance(raw_provider, dict) else active_profile
    raw_agent = package_settings(package).get("agent")
    agent: dict[str, Any] = raw_agent if isinstance(raw_agent, dict) else {}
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
        }
        for item in profiles
    ]
    # Keep the current projection during the backend-only wave; the profile
    # collection is the new source consumed by the next frontend wave.
    enabled = active_profile.get("enabledModels", user.get("enabledModels", []))
    available = active_profile.get("availableModels", user.get("availableModels", []))
    return {
        "baseUrl": provider.get("baseUrl", ""),
        "apiKey": masked_key(provider.get("apiKey")),
        "enabledModels": enabled if isinstance(enabled, list) else [],
        "model": agent.get("model"),
        "embeddingModel": (
            package_settings(package).get("embedding", {}).get("model")
            if isinstance(package_settings(package).get("embedding"), dict)
            else None
        ),
        "reasoningEffort": agent.get("reasoningEffort"),
        "configPath": str(user_settings_path()),
        "availableModels": available if provider.get("baseUrl") == active_profile.get("availableModelsBaseUrl") and isinstance(available, list) else [],
        "profiles": views,
        "activeProfile": user.get("activeProfile"),
        "activeProfileFallback": bool(user.get("activeProfileFallback", False)),
    }


def _canonical_settings(existing: dict[str, Any], profiles: list[dict[str, Any]]) -> dict[str, Any]:
    return {
        "version": 2,
        "activeProfile": existing.get("activeProfile") or profiles[0].get("id"),
        "profiles": profiles,
    }


def _settings_for_write() -> tuple[dict[str, Any], list[dict[str, Any]]]:
    existing = user_settings()
    profiles = _profile_list(existing)
    if profiles:
        return existing, profiles
    # Compatibility for a fresh/legacy v1 file whose read projection has no
    # profiles (normalization normally creates this profile already).
    raw_provider = existing.get("provider")
    provider: dict[str, Any] = raw_provider if isinstance(raw_provider, dict) else {}
    profile_id = uuid.uuid4().hex
    profile = {
        "id": profile_id, "name": "默认", "baseUrl": provider.get("baseUrl", ""),
        "apiKey": provider.get("apiKey", ""),
        "enabledModels": existing.get("enabledModels", []) if isinstance(existing.get("enabledModels", []), list) else [],
        "availableModels": existing.get("availableModels", []) if isinstance(existing.get("availableModels", []), list) else [],
        "availableModelsBaseUrl": existing.get("availableModelsBaseUrl"), "keyless": False,
    }
    return {"version": 2, "activeProfile": profile_id}, [profile]


def save_available_models(models: list[str], base_url: str, profile_id: str | None = None) -> None:
    existing, profiles = _settings_for_write()
    target = next((item for item in profiles if item.get("id") == profile_id), None) if profile_id else _active_profile(existing)
    if target is None:
        target = profiles[0]
    target["availableModels"] = list(models)
    target["availableModelsBaseUrl"] = base_url
    _write(user_settings_path(), _canonical_settings(existing, profiles))


def write_provider(base_url: str, api_key: str | None, enabled_models: list[str], profile_id: str | None = None,
                   name: str | None = None, keyless: bool = False) -> dict[str, Any]:
    existing, profiles = _settings_for_write()
    target = next((item for item in profiles if item.get("id") == profile_id), None) if profile_id else _active_profile(existing)
    if target is None and profile_id:
        target = {"id": profile_id, "name": name or "新档案", "apiKey": "", "enabledModels": [], "availableModels": [], "keyless": False}
        profiles.append(target)
    if target is None:
        target = profiles[0]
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


def switch_provider(profile_id: str) -> dict[str, Any]:
    existing = user_settings()
    profiles = _profile_list(existing)
    if not any(item.get("id") == profile_id for item in profiles):
        return {"saved": False}
    _write(user_settings_path(), {"version": 2, "activeProfile": profile_id, "profiles": profiles})
    return {"saved": True}


def delete_provider(profile_id: str) -> dict[str, Any]:
    """Drop one profile, keeping every other profile byte-for-byte.

    The last profile is never deletable: every read path below assumes one
    active profile exists, and an empty ``profiles`` list is the damaged shape
    that ``normalize_user_settings`` refuses to touch.
    """
    existing = user_settings()
    profiles = _profile_list(existing)
    if not any(item.get("id") == profile_id for item in profiles):
        return {"saved": False, "reason": "找不到这个档案"}
    if len(profiles) <= 1:
        return {"saved": False, "reason": "至少要留一个档案"}
    remaining = [item for item in profiles if item.get("id") != profile_id]
    active = existing.get("activeProfile")
    # Deleting the current profile moves the pointer rather than leaving it
    # dangling, so the caller learns the new active id from this response.
    if active == profile_id:
        active = remaining[0].get("id")
    _write(user_settings_path(), {"version": 2, "activeProfile": active, "profiles": remaining})
    return {"saved": True, "activeProfile": active}


_EFFORT_UNSUPPORTED: set[tuple[str, str]] = set()


def should_retry_reasoning_effort(exc: Exception, model_settings: Any) -> bool:
    """Retry only when the provider explicitly names the unsupported parameter."""
    return "reasoning_effort" in str(exc).lower() and "openai_reasoning_effort" in model_settings


class EffortRetryModel(OpenAIChatModel):
    async def _completions_create(self, messages: list[ModelMessage], stream: bool,
                                  model_settings: OpenAIChatModelSettings,
                                  model_request_parameters: ModelRequestParameters) -> Any:
        key = (str(getattr(getattr(self.provider, "client", None), "base_url", "")), self.model_name)
        if key in _EFFORT_UNSUPPORTED:
            model_settings = dict(model_settings)  # type: ignore[assignment]
            model_settings.pop("openai_reasoning_effort", None)
        try:
            return await super()._completions_create(messages, stream, model_settings, model_request_parameters)  # type: ignore[call-overload]
        except Exception as exc:
            if not should_retry_reasoning_effort(exc, model_settings):
                raise
            _EFFORT_UNSUPPORTED.add(key)
            retry_settings = dict(model_settings)
            retry_settings.pop("openai_reasoning_effort", None)
            return await super()._completions_create(messages, stream, retry_settings, model_request_parameters)  # type: ignore[call-overload]


def write_agent(package: str | Path, model: str | None, reasoning_effort: str | None) -> dict[str, Any]:
    existing = package_settings(package)
    existing.update({"version": 1, "agent": {"model": model, "reasoningEffort": reasoning_effort}})
    _write(package_settings_path(package), existing)
    return {"saved": True}


def write_embedding(package: str | Path, model: str | None) -> dict[str, Any]:
    existing = package_settings(package)
    existing.update({"version": 1, "embedding": {"model": model}})
    _write(package_settings_path(package), existing)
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
    profiles = user.get("profiles")
    active = user.get("activeProfile")
    provider: dict[str, Any] = {}
    if isinstance(profiles, list):
        provider = next((item for item in profiles if isinstance(item, dict) and item.get("id") == active), {})
    raw_provider = user.get("provider")
    if not provider and isinstance(raw_provider, dict):
        provider = raw_provider
    base_url = provider.get("baseUrl")
    enabled = provider.get("enabledModels", user.get("enabledModels"))
    if not isinstance(base_url, str) or not base_url or not isinstance(model, str) or not model:
        return None
    if not isinstance(enabled, list) or model not in enabled:
        raise ModelUnavailableError("这本书指定的模型本机没有，去设置里选")
    key = provider.get("apiKey")
    safe_key = safe_api_key(key)
    client = AsyncOpenAI(base_url=base_url, api_key=safe_key, timeout=10.0, max_retries=0)
    return EffortRetryModel(model, provider=OpenAIProvider(openai_client=client))
