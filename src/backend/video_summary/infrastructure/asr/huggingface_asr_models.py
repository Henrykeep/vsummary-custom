"""本地 HuggingFace ASR 模型的通用目录、状态与下载管理。"""

from __future__ import annotations

from dataclasses import dataclass
import os
from pathlib import Path
from typing import Callable

from backend.shared.cache_safety import require_unredirected
from backend.video_summary.infrastructure.asr.huggingface_model_downloader import (
    HuggingFaceDownloadSpec,
    HuggingFaceModelDownloader,
)
from backend.video_summary.infrastructure.config.settings import apply_runtime_env_overrides
from backend.video_summary.infrastructure.asr.model_validation import (
    MODEL_MANIFEST, ModelValidation, ModelValidationCache, model_file, read_manifest, verify_manifest,
)


@dataclass(frozen=True)
class AsrModelSpec:
    """一个 ASR provider 可下载模型的不可变规格。"""

    id: str
    label: str
    repo_id: str | None
    required_files: tuple[str, ...]
    allow_patterns: tuple[str, ...]
    recommended: bool = False
    required_file_patterns: tuple[str, ...] = ()


@dataclass(frozen=True)
class AsrModelInfo:
    """单个 ASR 模型在 API 与设置页展示用的状态快照。"""

    id: str
    label: str
    downloaded: bool
    current: bool
    recommended: bool
    validation_detail: str = ""


class HuggingFaceAsrModelManager:
    """复用下载器管理某个本地 ASR provider 的模型目录。"""

    def __init__(
        self,
        models_dir: Path,
        *,
        specs: tuple[AsrModelSpec, ...],
        downloader: HuggingFaceModelDownloader | None = None,
        offline_validator: Callable[[Path], None] | None = None,
        validation_clock: Callable[[], float] | None = None,
    ) -> None:
        self._models_dir = models_dir
        self._specs = {spec.id: spec for spec in specs}
        self._root_dir = models_dir.parents[2]
        self._downloader = downloader or HuggingFaceModelDownloader()
        self._offline_validator = offline_validator or (lambda path: None)
        self._validation = ModelValidationCache(**({"clock": validation_clock} if validation_clock is not None else {}))

    def list_models(self, current_model: str) -> list[AsrModelInfo]:
        models = []
        for spec in self._specs.values():
            status = self.model_status(spec.id)
            models.append(AsrModelInfo(
                id=spec.id,
                label=spec.label,
                downloaded=status.ready,
                current=spec.id == current_model,
                recommended=spec.recommended,
                validation_detail=status.detail,
            ))
        return models

    def is_supported(self, model_id: str) -> bool:
        return model_id in self._specs

    def is_downloaded(self, model_id: str, *, force_validate: bool = False) -> bool:
        return self.model_status(model_id, force_validate=force_validate).ready

    def model_status(self, model_id: str, *, force_validate: bool = False) -> ModelValidation:
        spec = self._get_spec(model_id)
        model_dir = self.resolve_model_dir(model_id)

        def files():
            selected = self._model_files(spec, model_dir)
            manifest = read_manifest(model_dir)
            if manifest is not None:
                selected.extend(model_file(model_dir, item["path"]) for item in manifest["files"])
                selected.append(model_file(model_dir, MODEL_MANIFEST))
            return list(dict.fromkeys(selected))

        def validate():
            selected = self._model_files(spec, model_dir)
            self._validate_local_model(spec, model_dir)
            manifest = read_manifest(model_dir)
            if manifest is not None:
                if manifest["repo_id"] != self.download_spec(model_id).repo_id:
                    raise ValueError("校验清单与当前ASR模型仓库不匹配")
                verify_manifest(model_dir, manifest, expected_files=selected)
                return ModelValidation(True, True, "全部文件已与下载时的仓库校验值核对，并通过离线格式检查；实际推理在使用时初始化。")
            return ModelValidation(True, False, "旧版模型已通过本地文件与格式检查，可离线使用；无仓库校验清单，尚未核验远端哈希，不代表完整推理已验证。")

        return self._validation.check(model_id, files=files, validate=validate, force=force_validate)

    def _validate_local_model(self, spec: AsrModelSpec, root: Path) -> None:
        self._offline_validator(root)

    def _model_files(self, spec: AsrModelSpec, root: Path) -> list[Path]:
        require_unredirected(root)
        if not root.is_absolute() or (os.name == "nt" and root.drive.casefold() == "c:"):
            raise ValueError("ASR模型必须位于D盘或其它非系统盘的绝对目录")
        paths = [model_file(root, filename) for filename in spec.required_files]
        for pattern in spec.required_file_patterns:
            matches = list(root.glob(pattern))
            if not matches:
                raise ValueError(f"缺少模型依赖：{pattern}")
            paths.extend(require_unredirected(path) for path in matches)
        for pattern in spec.allow_patterns:
            paths.extend(require_unredirected(path) for path in root.glob(pattern))
        paths = list(dict.fromkeys(paths))
        for path in paths:
            if not path.is_file() or path.stat().st_size == 0:
                raise ValueError(f"模型文件缺失或为空：{path.name}")
        return paths

    def resolve_model_dir(self, model_id: str) -> Path:
        self._get_spec(model_id)
        return self._models_dir / model_id

    def resolve_model_path(self, model_id: str) -> Path:
        spec = self._get_spec(model_id)
        return self.resolve_model_dir(model_id) / spec.required_files[0]

    def download(self, model_id: str, progress_reporter=None) -> Path:
        spec = self.download_spec(model_id)
        if not spec.repo_id:
            raise RuntimeError(f"ASR 模型 '{model_id}' 未提供 Hugging Face 仓库。")
        reporter = progress_reporter or _NullProgressReporter()
        target_dir = self.resolve_model_dir(model_id)
        status = self.model_status(model_id, force_validate=True)
        if status.ready and status.verified:
            reporter.update("download", 100.0, status.detail)
            reporter.completed("模型已校验并准备就绪")
            return target_dir

        self._validation.invalidate(model_id)
        apply_runtime_env_overrides(self._root_dir)
        self._downloader.download(
            HuggingFaceDownloadSpec(
                repo_id=spec.repo_id,
                target_dir=target_dir,
                endpoint=os.environ.get("HF_ENDPOINT", "").strip() or None,
                allow_patterns=spec.allow_patterns,
                required_files=spec.required_files,
                required_file_patterns=spec.required_file_patterns,
                offline_validator=lambda root: self._validate_local_model(spec, root),
            ),
            reporter,
        )
        self._validation.invalidate(model_id)
        status = self.model_status(model_id, force_validate=True)
        if not status.ready or not status.verified:
            raise RuntimeError(f"ASR模型下载后校验失败：{status.detail}")
        reporter.completed("模型下载完成且校验通过")
        return target_dir

    def _get_spec(self, model_id: str) -> AsrModelSpec:
        try:
            return self._specs[model_id]
        except KeyError as error:
            raise ValueError(f"unsupported ASR model '{model_id}'") from error

    def download_spec(self, model_id: str) -> AsrModelSpec:
        """返回下载时使用的模型规格；provider 可覆写以解析运行时仓库映射。"""
        return self._get_spec(model_id)


class _NullProgressReporter:
    def update(self, stage: str, progress: float | None = None, detail: str | None = None) -> None:
        del stage, progress, detail

    def completed(self, detail: str | None = None) -> None:
        del detail

    def is_cancel_requested(self) -> bool:
        return False

    def raise_if_cancelled(self) -> None:
        return None
