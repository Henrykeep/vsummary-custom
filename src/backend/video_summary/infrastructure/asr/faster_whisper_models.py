"""faster-whisper 的模型规格与通用 ASR 模型管理器适配。"""

from __future__ import annotations

from dataclasses import replace
from pathlib import Path

from backend.video_summary.infrastructure.asr.huggingface_asr_models import AsrModelSpec, HuggingFaceAsrModelManager
from backend.video_summary.infrastructure.asr.huggingface_model_downloader import HuggingFaceModelDownloader
from backend.video_summary.infrastructure.asr.asr_model_validation import validate_faster_whisper
from backend.video_summary.infrastructure.asr.model_validation import read_json


_FASTER_WHISPER_FILES = (
    "config.json",
    "preprocessor_config.json",
    "model.bin",
    "tokenizer.json",
    "vocabulary.*",
)

SUPPORTED_FASTER_WHISPER_MODELS = (
    AsrModelSpec("small", "Small", None, ("model.bin", "config.json", "tokenizer.json"), _FASTER_WHISPER_FILES, required_file_patterns=("vocabulary.*",)),
    AsrModelSpec("medium", "Medium", None, ("model.bin", "config.json", "tokenizer.json"), _FASTER_WHISPER_FILES, required_file_patterns=("vocabulary.*",)),
    AsrModelSpec("large-v3", "Large V3", None, ("model.bin", "config.json", "tokenizer.json", "preprocessor_config.json"), _FASTER_WHISPER_FILES, required_file_patterns=("vocabulary.*",)),
    AsrModelSpec("large-v3-turbo", "Large V3 Turbo", None, ("model.bin", "config.json", "tokenizer.json", "preprocessor_config.json"), _FASTER_WHISPER_FILES, recommended=True, required_file_patterns=("vocabulary.*",)),
)


class FasterWhisperModelManager(HuggingFaceAsrModelManager):
    """管理 CTranslate2 格式的 faster-whisper 模型。"""

    def __init__(self, models_dir: Path, *, downloader: HuggingFaceModelDownloader | None = None, validation_clock=None) -> None:
        super().__init__(models_dir, specs=SUPPORTED_FASTER_WHISPER_MODELS, downloader=downloader,
            offline_validator=validate_faster_whisper, validation_clock=validation_clock)

    def resolve_model_source(self, model_size: str) -> str:
        """只返回已验证的本地路径，不允许远端ID触发隐式下载。"""
        if not self.is_downloaded(model_size):
            raise RuntimeError("本地语音模型不完整，请先在设置中下载或修复。")
        return str(self.resolve_model_dir(model_size))

    def _validate_local_model(self, spec: AsrModelSpec, root: Path) -> None:
        super()._validate_local_model(spec, root)
        if spec.id in {"large-v3", "large-v3-turbo"}:
            configuration = read_json(root / "preprocessor_config.json")
            if configuration.get("feature_size") != 128:
                raise ValueError("large-v3系列模型需要feature_size=128的预处理配置，不能使用默认80维")

    def download_spec(self, model_id: str) -> AsrModelSpec:
        """以当前 faster-whisper 安装包的官方仓库映射作为下载来源。"""
        try:
            from faster_whisper.utils import _MODELS
        except ImportError as error:
            raise RuntimeError("faster-whisper is not installed.") from error
        return replace(super().download_spec(model_id), repo_id=_MODELS[model_id])
