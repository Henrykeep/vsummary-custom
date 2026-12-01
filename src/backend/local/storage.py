"""Local storage visibility and conservative, previewed cache maintenance."""

from __future__ import annotations

from dataclasses import dataclass
from hashlib import sha256
import json
import os
from pathlib import Path
import shutil
import stat
import time

from backend.shared.cache_safety import checkpoint_directory_lock, require_cache_path, require_unredirected
from backend.shared.huggingface_env import HUGGINGFACE_PATH_ENV_KEYS, plan_huggingface_paths, refresh_loaded_huggingface_paths


@dataclass(frozen=True)
class StorageLocation:
    key: str
    label: str
    path: Path
    kind: str


def require_data_drive(path: Path, *, windows: bool | None = None) -> Path:
    resolved = path.resolve()
    if (os.name == "nt" if windows is None else windows) and resolved.drive.upper() == "C:":
        raise ValueError(f"为保护系统盘，禁止在 C 盘创建应用数据：{resolved}。请显式指定 D 盘目录。")
    return resolved


def prepare_local_storage(root_dir: Path, data_root: Path | None) -> Path | None:
    if os.name != "nt":
        return data_root
    root = require_data_drive(root_dir)
    configured_data = os.environ.get("VSUMMARY_DATA")
    selected_data = data_root if data_root is not None else Path(configured_data) if configured_data else root / ".vsummary"
    if not selected_data.is_absolute():
        raise ValueError("VSUMMARY_DATA 必须是非系统盘的绝对路径。")
    data = require_data_drive(selected_data)
    cache = require_data_drive(Path(os.environ.get("VSUMMARY_CACHE") or root / ".cache"))
    hf_home = Path(os.environ.get("HF_HOME") or data / "cache" / "huggingface")
    hf_hub = Path(os.environ.get("HF_HUB_CACHE") or os.environ.get("HUGGINGFACE_HUB_CACHE") or hf_home / "hub")
    hf_assets = Path(os.environ.get("HF_ASSETS_CACHE") or os.environ.get("HUGGINGFACE_ASSETS_CACHE") or hf_home / "assets")
    paths = {
        "VSUMMARY_DATA": data, "VSUMMARY_CACHE": cache,
        "TEMP": cache / "tmp", "TMP": cache / "tmp",
        "PIP_CACHE_DIR": cache / "pip", "UV_CACHE_DIR": cache / "uv", "NPM_CONFIG_CACHE": cache / "npm",
        "HF_HOME": hf_home, "HUGGINGFACE_HUB_CACHE": hf_hub, "HF_HUB_CACHE": hf_hub,
        "HUGGINGFACE_ASSETS_CACHE": hf_assets, "HF_ASSETS_CACHE": hf_assets,
        "HF_XET_CACHE": hf_home / "xet", "HF_TOKEN_PATH": hf_home / "token", "TORCH_HOME": cache / "torch",
        "XDG_CACHE_HOME": cache / "xdg",
        "CUDA_CACHE_PATH": cache / "cuda", "TRITON_CACHE_DIR": cache / "triton",
        "NUMBA_CACHE_DIR": cache / "numba", "MPLCONFIGDIR": cache / "matplotlib",
    }
    selected_paths = {}
    for name, default_path in paths.items():
        selected = Path(os.environ.get(name) or default_path)
        if name in {"VSUMMARY_DATA", "VSUMMARY_CACHE", "TEMP", "TMP"}:
            selected = default_path
        if not selected.is_absolute():
            raise ValueError(f"{name} 必须是非系统盘的绝对路径。")
        require_data_drive(selected)
        selected_paths[name] = str(require_data_drive(selected))
    hf_paths = plan_huggingface_paths({**os.environ, **selected_paths})
    selected_paths.update({name: hf_paths[name] for name in HUGGINGFACE_PATH_ENV_KEYS})
    os.environ.setdefault("LITELLM_LOCAL_MODEL_COST_MAP", "True")
    os.environ.update(selected_paths)
    refresh_loaded_huggingface_paths(hf_paths)
    os.environ["PYTHONDONTWRITEBYTECODE"] = "1"
    (cache / "tmp").mkdir(parents=True, exist_ok=True)
    return data


def storage_locations(root_dir: Path, workspace) -> list[StorageLocation]:
    root = root_dir.resolve()
    cache = workspace.cache_root.resolve()
    blob_root = getattr(workspace.blob_store, "root", None)
    locations = [
        StorageLocation("models", "本地语音与检索模型", root / "data" / "models", "models"),
        StorageLocation("workspace_cache", "工作区缓存与生成中间产物", cache, "cache"),
        StorageLocation("runtime_cache", "运行缓存与临时下载", Path(os.environ.get("VSUMMARY_CACHE") or root / ".cache"), "cache"),
        StorageLocation("downloads", "媒体下载与续传文件", root / "data" / "downloads", "downloads"),
        StorageLocation("study_packs", "摘录学习包（可重建导出）", root / "data" / "exports" / "study-packs", "exports"),
        StorageLocation("logs", "应用日志", root / "logs", "logs"),
        StorageLocation("runtime", "项目内置运行时", root / "runtime", "runtime"),
    ]
    if blob_root is not None:
        locations.insert(0, StorageLocation("media", "课程媒体与持久制品", Path(blob_root), "data"))
        locations.insert(1, StorageLocation("database", "数据库与学习记录", Path(blob_root).parent / "mysql", "database"))
    for name in ("HF_HOME", "HUGGINGFACE_HUB_CACHE", "HF_HUB_CACHE", "HUGGINGFACE_ASSETS_CACHE", "HF_ASSETS_CACHE", "HF_TOKEN_PATH", "HF_XET_CACHE", "TORCH_HOME", "PIP_CACHE_DIR", "UV_CACHE_DIR", "NPM_CONFIG_CACHE", "CUDA_CACHE_PATH", "TRITON_CACHE_DIR", "NUMBA_CACHE_DIR", "MPLCONFIGDIR", "TEMP", "TMP"):
        value = os.environ.get(name)
        if value:
            locations.append(StorageLocation(f"env:{name}", name, Path(value), "environment"))
    return locations


def _linked(path: Path) -> bool:
    return path.is_symlink() or bool(getattr(path.lstat(), "st_file_attributes", 0) & stat.FILE_ATTRIBUTE_REPARSE_POINT)


def _directory_size(path: Path, *, deadline: float, limit: int = 100000) -> tuple[int, int, bool]:
    size = 0
    count = 0
    if not path.exists():
        return 0, 0, True
    pending = [path]
    complete = True
    while pending:
        current = pending.pop()
        if time.monotonic() >= deadline or count >= limit:
            return size, count, False
        try:
            if _linked(current):
                complete = False
                continue
            if current.is_file():
                size += current.stat().st_size
                count += 1
            elif current.is_dir():
                with os.scandir(current) as entries:
                    for entry in entries:
                        if time.monotonic() >= deadline:
                            return size, count, False
                        pending.append(Path(entry.path))
        except OSError:
            complete = False
    return size, count, complete


def inspect_storage(root_dir: Path, workspace) -> dict:
    entries = []
    volumes = {}
    measured = []
    for location in storage_locations(root_dir, workspace):
        path = location.path.resolve()
        overlaps = next((key for key, previous in measured if path == previous or path.is_relative_to(previous)), None)
        size, count, complete = _directory_size(path, deadline=time.monotonic() + 0.5) if overlaps is None else (None, None, True)
        if overlaps is None:
            measured.append((location.key, path))
        system_drive = os.name == "nt" and path.drive.upper() == "C:"
        entries.append({"id": location.key, "label": location.label, "path": str(path), "kind": location.kind, "exists": path.exists(), "bytes": size, "files": count, "complete": complete, "included_in": overlaps, "system_drive": system_drive})
        existing = path
        while not existing.exists() and existing != existing.parent:
            existing = existing.parent
        volume = path.anchor
        if volume not in volumes:
            try:
                usage = shutil.disk_usage(existing)
                volumes[volume] = {"path": volume, "free_bytes": usage.free, "total_bytes": usage.total, "low_space": usage.free < 5 * 1024 ** 3}
            except OSError:
                pass
    return {"locations": entries, "volumes": list(volumes.values()), "warnings": [f"{entry['label']} 位于系统盘：{entry['path']}" for entry in entries if entry["system_drive"]], "scanned_at": time.time(), "note": "统计为逻辑文件大小；硬链接可能重复计数。扫描限时或无权限时显示已统计下限。外部引用媒体不包含在这些目录中。"}


def _cleanup_candidates(cache_root: Path) -> list[dict]:
    root = require_unredirected(cache_root)
    result = []
    cutoff = time.time() - 7 * 24 * 60 * 60
    stage_root = root / "generation-stages"
    if not stage_root.is_dir() or _linked(stage_root):
        return result
    for video_dir in stage_root.iterdir():
        if not video_dir.is_dir() or _linked(video_dir):
            continue
        checkpoint_root = video_dir / "llm-checkpoints"
        if not checkpoint_root.is_dir() or _linked(checkpoint_root):
            continue
        for filename in ("summary.json", "ai-summary.json"):
            path = checkpoint_root / filename
            if not path.is_file() or _linked(path):
                continue
            try:
                resolved = require_cache_path(root, path)
            except (OSError, ValueError):
                continue
            metadata = path.stat()
            if metadata.st_mtime < cutoff:
                result.append({"path": str(resolved), "bytes": metadata.st_size, "mtime_ns": metadata.st_mtime_ns})
    return sorted(result, key=lambda item: item["path"])


def preview_cleanup(cache_root: Path) -> dict:
    candidates = _cleanup_candidates(cache_root)
    digest = sha256(json.dumps(candidates, sort_keys=True).encode("utf-8")).hexdigest()
    return {"token": digest, "files": candidates, "bytes": sum(item["bytes"] for item in candidates), "policy": "只清理超过 7 天的成功步骤检查点；不删除原视频、模型、字幕、笔记、数据库或下载续传文件。"}


def apply_cleanup(cache_root: Path, token: str) -> dict:
    preview = preview_cleanup(cache_root)
    if token != preview["token"]:
        raise ValueError("缓存清单已改变，请重新预览再确认。")
    root = require_unredirected(cache_root)
    removed = 0
    freed = 0
    for candidate in preview["files"]:
        path = Path(candidate["path"])
        require_cache_path(root, path)
        with checkpoint_directory_lock(path.parent):
            require_cache_path(root, path)
            metadata = path.stat()
            if metadata.st_mtime_ns != candidate["mtime_ns"] or metadata.st_size != candidate["bytes"]:
                raise ValueError("缓存文件已改变，请重新预览。")
            path.unlink()
            removed += 1
            freed += metadata.st_size
    return {"removed_files": removed, "freed_bytes": freed}
