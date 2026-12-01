"""Plan safe Hugging Face paths before refreshing already imported SDK values."""

from __future__ import annotations

from collections.abc import Mapping
import os
from pathlib import Path
import sys


HUGGINGFACE_PATH_ENV_KEYS = (
    "HF_HOME", "HUGGINGFACE_HUB_CACHE", "HF_HUB_CACHE",
    "HUGGINGFACE_ASSETS_CACHE", "HF_ASSETS_CACHE", "HF_TOKEN_PATH", "HF_XET_CACHE",
)
_COPIED_PATH_CONSTANTS = {
    "huggingface_hub.utils._cache_assets": "HF_ASSETS_CACHE",
    "huggingface_hub.utils._cache_manager": "HF_HUB_CACHE",
    "huggingface_hub.file_download": "HUGGINGFACE_HUB_CACHE",
}


def _absolute_cache_path(name: str, value: str) -> str:
    path = Path(value)
    if not path.is_absolute():
        raise ValueError(f"{name} 必须是显式配置的绝对路径。")
    resolved = path.resolve()
    if os.name == "nt" and resolved.drive.upper() == "C:":
        raise ValueError(f"{name} 不能指向 C 盘；请配置非系统盘目录后重启。")
    return str(resolved)


def plan_huggingface_paths(environment: Mapping[str, str]) -> dict[str, str]:
    """Validate the complete candidate environment without importing or writing.

    An explicit HF_HOME is required to derive home-relative SDK constants. Both
    modern and legacy inputs are checked even when one is shadowed, then their
    effective values are aligned so later imports and copied constants agree.
    """

    configured = {name: value.strip() for name in HUGGINGFACE_PATH_ENV_KEYS if (value := environment.get(name, "")).strip()}
    if "HF_HOME" not in configured:
        if os.name != "nt":
            return {}
        loaded = any(sys.modules.get(name) is not None for name in ("huggingface_hub.constants", *_COPIED_PATH_CONSTANTS))
        if configured or loaded:
            raise ValueError("无法完整同步 Hugging Face 缓存位置：请显式配置非系统盘绝对路径 HF_HOME 后重启。")
        return {}
    checked = {name: _absolute_cache_path(name, value) for name, value in configured.items()}
    home = Path(checked["HF_HOME"])
    hub = checked.get("HF_HUB_CACHE", checked.get("HUGGINGFACE_HUB_CACHE", str(home / "hub")))
    assets = checked.get("HF_ASSETS_CACHE", checked.get("HUGGINGFACE_ASSETS_CACHE", str(home / "assets")))
    token = checked.get("HF_TOKEN_PATH", str(home / "token"))
    paths = {
        "HF_HOME": str(home), "hf_cache_home": str(home),
        "default_cache_path": str(home / "hub"), "default_assets_cache_path": str(home / "assets"),
        "default_xet_cache_path": str(home / "xet"),
        "HUGGINGFACE_HUB_CACHE": hub, "HF_HUB_CACHE": hub,
        "HUGGINGFACE_ASSETS_CACHE": assets, "HF_ASSETS_CACHE": assets,
        "HF_TOKEN_PATH": token, "HF_STORED_TOKENS_PATH": str(Path(token).parent / "stored_tokens"),
        "HF_XET_CACHE": checked.get("HF_XET_CACHE", str(home / "xet")),
    }
    return {name: _absolute_cache_path(name, value) for name, value in paths.items()}


def refresh_loaded_huggingface_paths(paths: Mapping[str, str]) -> None:
    """Apply an already validated plan to loaded 0.36.x modules; never import SDKs."""

    if not paths:
        return
    constants = sys.modules.get("huggingface_hub.constants")
    if constants is not None:
        vars(constants).update(paths)
    for module_name, constant_name in _COPIED_PATH_CONSTANTS.items():
        module = sys.modules.get(module_name)
        if module is not None:
            vars(module)[constant_name] = paths[constant_name]
