"""RAG 系列问答所需的本地模型（embedding / reranker）的元数据与下载管理。

业务目的：让 Agent RAG（`SeriesRetrievalService`）所需的 fastembed 模型具备
"是否已下载 / 当前进度 / 主动下载"等可视化能力，并把 fastembed 的目录命名
约定集中到一处，避免上层业务感知快照来源差异。
"""

from __future__ import annotations

from dataclasses import dataclass
from hashlib import sha1, sha256
import json
import os
from pathlib import Path
import shutil
from threading import Lock, Thread
from time import monotonic
from typing import Callable, Literal

from backend.video_summary.generation.ports import ProgressReporter
from backend.video_summary.infrastructure.asr.huggingface_model_downloader import (
    HuggingFaceCacheWarmSpec,
    HuggingFaceDownloadCancelled,
    HuggingFaceModelDownloader,
)
from backend.video_summary.infrastructure.in_memory_progress_tracker import InMemoryProgressTracker
from backend.video_summary.infrastructure.config.settings import apply_runtime_env_overrides


_FASTEMBED_BASE_ALLOW_PATTERNS = (
    "config.json",
    "tokenizer.json",
    "tokenizer_config.json",
    "special_tokens_map.json",
    "preprocessor_config.json",
)
_HF_CACHE_DIR_PREFIX = "models--"
_READINESS_CACHE_SECONDS = 60.0
_READINESS_SMALL_FILE_BYTES = 64 * 1024


RAG_MODEL_DOWNLOAD_MESSAGE = "正在下载 RAG 模型，请等待下载完成后再提问。"
RAG_EMBEDDING_REQUIRED_MESSAGE = "向量检索模型尚未下载，请先到设置中下载 RAG 向量模型后再使用系列问答。"
RAG_RERANKER_REQUIRED_MESSAGE = "重排序模型尚未下载，请先到设置中下载后再开启重排序。"


def rag_index_embedding_required_message() -> str:
    """索引任务缺少向量模型时给用户的提示；模型名取自当前的 embedding 规格。"""
    model = RAG_MODEL_SPECS["embedding"].model_name.split("/")[-1]
    return (f"RAG 索引未建立：未检测到向量模型 {model}。请到设置中下载 RAG 向量模型；"
        "下载失败时检查 Hugging Face 镜像或代理配置。")


@dataclass(frozen=True)
class RagModelSpec:
    """单个 RAG 模型的元信息（用于 UI 展示与下载器选型）。

    Attributes:
        key: 业务键（`embedding` / `reranker`）。
        label: 面向用户的中文显示名。
        model_name: FastEmbed / HuggingFace 仓库 ID。
        model_kind: 模型用途，取值 `embedding` 或 `reranker`。
        purpose: 人类可读的一句话用途说明（用于设置页 / 前端展示）。
    """

    key: str
    label: str
    model_name: str
    model_kind: Literal["embedding", "reranker"]
    purpose: str


@dataclass(frozen=True)
class RagModelStatus:
    """单条 RAG 模型在前端的展示快照。

    Attributes:
        key: 与 `RagModelSpec.key` 对齐。
        label: 展示名。
        repo_id: 模型仓库 ID（即 `model_name`）。
        local_path: 当前选定的本地缓存目录。
        purpose: 用途描述。
        downloaded: 是否已完整下载到本地。
        status: 当前下载/校验阶段（`idle` / `running` / `completed` / `failed` 等）。
        progress: 进度百分比，区间 `[0, 100]`。
        detail: 人类可读的当前阶段描述。
        error: 失败原因消息；非 `failed` 时为 `None`。
    """

    key: str
    label: str
    repo_id: str
    local_path: str
    purpose: str
    downloaded: bool
    status: str
    progress: float | None
    detail: str | None
    error: str | None


@dataclass(frozen=True)
class _ReadinessCheck:
    signature: tuple
    ready: bool
    detail: str
    validated_at: float


RAG_MODEL_SPECS: dict[str, RagModelSpec] = {
    "embedding": RagModelSpec(
        key="embedding",
        label="bge-small-zh-v1.5 (FastEmbed)",
        model_name="BAAI/bge-small-zh-v1.5",
        model_kind="embedding",
        purpose="向量化检索候选内容",
    ),
    "reranker": RagModelSpec(
        key="reranker",
        label="bge-reranker-base (FastEmbed)",
        model_name="BAAI/bge-reranker-base",
        model_kind="reranker",
        purpose="对检索候选内容进行重排序",
    ),
}


class RagModelManager:
    """RAG 模型的"是否下载 / 下载进度 / 启动下载"门面。

    主要职责：
    - 暴露 `list_models` / `get_status` 给前端拉取状态；
    - 通过 `start_download` 在后台线程里下载模型，并把进度写入
      `InMemoryProgressTracker`，方便 SSE 推送；
    - 通过 `_get_fastembed_metadata` 探测 FastEmbed 实际缓存目录，
      兼容 `models--owner--name/` 与 `fast-xxx/` 两种命名。
    """

    def __init__(
        self,
        *,
        root_dir: Path,
        progress_tracker: InMemoryProgressTracker,
        downloader: Callable[[RagModelSpec, ProgressReporter], None] | None = None,
        on_download_completed: Callable[[str], None] | None = None,
        model_downloader: HuggingFaceModelDownloader | None = None,
        offline_validator: Callable[[Path, str], None] | None = None,
        validation_clock: Callable[[], float] | None = None,
    ) -> None:
        """注入项目根目录、进度跟踪器与可选的自定义下载器 / 完成回调。

        Args:
            root_dir: 项目根目录；模型缓存目录解析为 `root_dir/data/models/fastembed/`。
            progress_tracker: 用于写入下载进度并被前端 SSE 订阅的 `InMemoryProgressTracker`。
            downloader: 可选的自定义下载器；为 `None` 时使用默认的
                `_download_from_huggingface` 实现。整条下载流程都被替换。
            on_download_completed: 下载完成后的回调（接收模型 key），
                为 `None` 时不通知。
            model_downloader: 可选的 HF 下载器实现；为 `None` 时新建
                `HuggingFaceModelDownloader`。与 `downloader` 的区别是这里只替换
                "真正下字节"的那一层，仓库 ID 推导与 `allow_patterns` 拼装仍然照常执行。
        """
        self._root_dir = root_dir
        self._models_root = root_dir / "data" / "models" / "fastembed"
        self._progress_tracker = progress_tracker
        self._downloader_impl = model_downloader or HuggingFaceModelDownloader()
        self._downloader = downloader or self._download_from_huggingface
        self._on_download_completed = on_download_completed
        self._lock = Lock()
        self._active_keys: set[str] = set()
        self._offline_validator = offline_validator or _validate_offline_model
        self._readiness_cache: dict[str, _ReadinessCheck] = {}
        self._validation_clock = validation_clock or monotonic
        self._validation_lock = Lock()

    def list_models(self) -> list[RagModelStatus]:
        """枚举所有 RAG 模型的状态快照（按 `RAG_MODEL_SPECS` 注册顺序）。"""
        return [self.get_status(key) for key in RAG_MODEL_SPECS]

    @property
    def progress_tracker(self) -> InMemoryProgressTracker:
        """对外暴露底层进度跟踪器，便于上层直接订阅 SSE。"""
        return self._progress_tracker

    def get_status(self, key: str) -> RagModelStatus:
        """读取指定模型的状态快照：合并磁盘检查与进度 tracker 的最新事件。"""
        spec = self._get_spec(key)
        snapshot = self._progress_tracker.get_snapshot(self._task_id(spec.key))
        downloaded = self.is_downloaded(spec.key)
        detail = snapshot.detail
        if snapshot.status not in {"running", "cancelling"}:
            cached = self._readiness_cache.get(spec.key)
            detail = ("全部必需文件与离线分词器已校验；首次检索时初始化推理引擎。" if downloaded
                      else cached.detail if cached is not None else "模型尚未下载。")
        return RagModelStatus(
            key=spec.key,
            label=spec.label,
            repo_id=spec.model_name,
            local_path=str(self.local_model_dir(spec.key)),
            purpose=spec.purpose,
            downloaded=downloaded,
            status=snapshot.status,
            progress=snapshot.progress,
            detail=detail,
            error=snapshot.error,
        )

    def start_download(self, key: str) -> RagModelStatus:
        """在后台线程里启动一次模型下载。

        去重语义：若已下载 / 已有进行中的任务 / 进度 tracker 报 `running`，均直接
        返回当前状态而不重复触发。

        Args:
            key: 业务键（`embedding` / `reranker`）。

        Returns:
            下载触发后（或被去重后）的当前状态快照。
        """
        spec = self._get_spec(key)
        if self.is_downloaded(spec.key, force_validate=True):
            return self.get_status(spec.key)
        with self._lock:
            if spec.key in self._active_keys:
                return self.get_status(spec.key)
            snapshot = self._progress_tracker.get_snapshot(self._task_id(spec.key))
            if snapshot.status == "running":
                return self.get_status(spec.key)
            self._active_keys.add(spec.key)
            reporter = self._progress_tracker.create_reporter(self._task_id(spec.key))
            reporter.update("download", 0.0, f"正在下载 RAG 模型：{spec.label}")
        Thread(target=self._run_download, args=(spec, reporter), daemon=True).start()
        return self.get_status(spec.key)

    def download(self, key: str, *, progress_reporter: ProgressReporter) -> None:
        """在调用方持有的 Job 租约内执行一次模型准备。

        生命周期、重试和取消权属于持久 Job；该方法只做文件下载、校验与完成后的
        索引失效通知，因此不创建线程也不写进程内进度 tracker。
        """
        spec = self._get_spec(key)
        if self.is_downloaded(spec.key, force_validate=True):
            progress_reporter.update("download", 100.0, "模型已存在于项目目录")
            return
        self._cleanup_incomplete_model_cache(spec)
        self._downloader(spec, progress_reporter)
        if not self.is_downloaded(spec.key, force_validate=True):
            raise RuntimeError(f"RAG 模型下载后校验失败：{spec.label}")
        if self._on_download_completed is not None:
            self._on_download_completed(spec.key)

    def has_active_download(self) -> bool:
        """判断是否存在进行中的下载（同时检查本地活动集合与 tracker 状态）。"""
        with self._lock:
            if self._active_keys:
                return True
        return any(
            self._progress_tracker.get_snapshot(self._task_id(key)).status == "running"
            for key in RAG_MODEL_SPECS
        )

    def all_downloaded(self) -> bool:
        """所有 RAG 模型是否都已下载完成。"""
        return all(self.is_downloaded(key) for key in RAG_MODEL_SPECS)

    def is_downloaded(self, key: str, *, force_validate: bool = False) -> bool:
        """离线校验同一快照；大文件完整校验结果最多缓存60秒。

        普通轮询只检查文件标识/时间/大小及小文件内容；大文件若所有stat
        均未变化，下一次TTL到期查询或强制校验才重新读取，不承诺实时防篡改。
        """
        spec = self._get_spec(key)
        metadata = self._get_fastembed_metadata(spec)
        with self._validation_lock:
            failures = []
            failed_check = None
            for model_dir in self._candidate_model_dirs(spec, metadata):
                try:
                    snapshot_dir = _local_snapshot(model_dir)
                except (OSError, UnicodeError):
                    snapshot_dir = None
                if snapshot_dir is None:
                    failures.append("模型尚未下载，或当前版本快照不完整；点击下载可续传/修复。")
                    continue
                try:
                    signature = ()
                    required = _required_model_files(metadata, snapshot_dir)
                    paths = [snapshot_dir / name for name in required]
                    manifest_path = snapshot_dir / ".vsummary-manifest.json"
                    if manifest_path.is_file():
                        paths.append(manifest_path)
                    signature = tuple(_readiness_file_signature(path) for path in paths)
                    cached = self._readiness_cache.get(spec.key)
                    if (not force_validate and cached is not None and cached.signature == signature
                            and 0 <= self._validation_clock() - cached.validated_at < _READINESS_CACHE_SECONDS):
                        if cached.ready:
                            return True
                        failures.append(cached.detail)
                        failed_check = failed_check or cached
                        continue
                    _validate_model_files(snapshot_dir, required)
                    _validate_manifest_hashes(snapshot_dir)
                    self._offline_validator(snapshot_dir, _metadata_model_file(metadata))
                    if signature != tuple(_readiness_file_signature(path) for path in paths):
                        raise ValueError("模型文件在校验期间发生变化，请重新校验")
                    self._readiness_cache[spec.key] = _ReadinessCheck(signature, True, "", self._validation_clock())
                    return True
                except (OSError, ValueError, RuntimeError, ImportError) as error:
                    detail = f"模型尚未通过完整性检查：{error}；点击下载修复，仅补齐缺失或损坏文件。"
                    failures.append(detail)
                    if signature:
                        failed_check = failed_check or _ReadinessCheck(signature, False, detail, self._validation_clock())
            self._readiness_cache[spec.key] = failed_check or _ReadinessCheck(
                (), False, failures[0] if failures else "模型尚未下载。", self._validation_clock(),
            )
            return False

    def local_model_dir(self, key: str) -> Path:
        """返回模型缓存位置，不在状态轮询中反复解析分词器 JSON。"""
        spec = self._get_spec(key)
        metadata = self._get_fastembed_metadata(spec)
        candidates = self._candidate_model_dirs(spec, metadata)
        cached = self._readiness_cache.get(spec.key)
        if cached is not None and cached.ready and cached.signature:
            first_file = Path(cached.signature[0][0])
            for model_dir in candidates:
                if first_file.is_relative_to(model_dir):
                    return model_dir
        for model_dir in candidates:
            if model_dir.is_dir():
                return model_dir
        return candidates[0]

    def _run_download(self, spec: RagModelSpec, reporter: ProgressReporter) -> None:
        """后台线程的下载主循环：调用注入的下载器，校验完成后通知回调。

        取消与失败必须分开上报：预热链路会抛 `HuggingFaceDownloadCancelled`，
        若混进下面的 `except Exception` 会被当成 `failed`，前端显示成"下载出错"，
        而用户明明是自己点的取消。取消路径也不做清理——保留半成品才能续传。
        """
        try:
            self._cleanup_incomplete_model_cache(spec)
            self._downloader(spec, reporter)
            if not self.is_downloaded(spec.key, force_validate=True):
                raise RuntimeError(f"RAG 模型下载后校验失败：{spec.label}")
            reporter.completed(f"RAG 模型已下载：{spec.label}")
            if self._on_download_completed is not None:
                self._on_download_completed(spec.key)
        except HuggingFaceDownloadCancelled:
            reporter.cancelled(f"RAG 模型下载已取消：{spec.label}")
        except Exception as error:
            cleanup_error = self._try_cleanup_incomplete_model_cache(spec)
            if cleanup_error is None:
                reporter.failed(str(error))
            else:
                reporter.failed(f"{error}；失败缓存清理失败：{cleanup_error}")
        finally:
            with self._lock:
                self._active_keys.discard(spec.key)

    def _try_cleanup_incomplete_model_cache(self, spec: RagModelSpec) -> Exception | None:
        """清理目标模型未完成缓存；失败时返回异常供调用方显式上报。"""
        try:
            self._cleanup_incomplete_model_cache(spec)
        except Exception as error:
            return error
        return None

    def _cleanup_incomplete_model_cache(self, spec: RagModelSpec) -> None:
        """仅失效验证快照；保留半成品和文件锁，下载器逐文件校验并修复。"""
        self.invalidate_readiness(spec.key)

    def invalidate_readiness(self, key: str) -> None:
        """应用主动修改模型后立即失效；下次查询不复用此前的校验结果。"""
        self._get_spec(key)
        with self._validation_lock:
            self._readiness_cache.pop(key, None)

    def _download_from_huggingface(self, spec: RagModelSpec, reporter: ProgressReporter) -> None:
        """默认下载实现：自己把 HF 缓存预热好，再让 fastembed 离线加载。

        为什么不直接构造 `TextEmbedding` / `TextCrossEncoder` 让 fastembed 自己下载：

        1. **镜像被绕过**。fastembed 内部对 GCS tarball 的回退走的是自己拼的
           `storage.googleapis.com` 直链，`HF_ENDPOINT` 完全不参与；一旦 HF 直连
           失败就会静默转向 GCS，用户配的镜像形同虚设。磁盘上遗留的
           `fast-bge-small-zh-v1.5/` 目录就是这条回退路径留下的痕迹。
        2. **无进度、无取消**。fastembed 只在构造函数里闷头下载，既不回调进度也
           不响应取消。
        3. **`bge-reranker-base` 没有 GCS 回退**（`sources.url` 为 `None`），HF
           直连失败就彻底没得下。

        预热后 fastembed 的 `download_model()` 会在第一步就用
        `local_files_only=True` 命中本地缓存并直接返回，不再触碰网络。
        """
        apply_runtime_env_overrides(self._root_dir)
        metadata = self._get_fastembed_metadata(spec)
        repo_id = _hf_source_repo(metadata)
        if repo_id is None:
            self._download_via_fastembed(spec, reporter)
            return

        self._downloader_impl.warm_cache(
            HuggingFaceCacheWarmSpec(
                repo_id=repo_id,
                cache_dir=self._models_root,
                allow_patterns=_fastembed_allow_patterns(metadata),
                endpoint=os.environ.get("HF_ENDPOINT", "").strip() or None,
            ),
            reporter,
        )
        reporter.update("validate", 95.0, f"正在校验 RAG 模型：{spec.label}")

    def _download_via_fastembed(self, spec: RagModelSpec, reporter: ProgressReporter) -> None:
        """兜底下载实现：交给 fastembed 自己下载（仅用于没有 HF 源的模型）。

        这条路没有进度与取消，也不保证走镜像；只在 fastembed 元数据未提供
        `sources.hf` 时使用，避免这类模型完全无法下载。
        """
        reporter.update("download", 5.0, f"正在下载模型文件：{spec.model_name}")
        if spec.model_kind == "embedding":
            from fastembed import TextEmbedding

            TextEmbedding(model_name=spec.model_name, cache_dir=str(self._models_root))
        elif spec.model_kind == "reranker":
            from fastembed.rerank.cross_encoder import TextCrossEncoder

            TextCrossEncoder(model_name=spec.model_name, cache_dir=str(self._models_root))
        else:
            raise ValueError(f"unsupported RAG model '{spec.key}'")
        reporter.update("validate", 95.0, f"正在校验 RAG 模型：{spec.label}")

    def stream_task_id(self, key: str) -> str:
        """返回该模型在进度 tracker 中对应的任务 ID（供 SSE 端点订阅）。"""
        spec = self._get_spec(key)
        return self._task_id(spec.key)

    def _get_spec(self, key: str) -> RagModelSpec:
        """按 key（大小写不敏感）查找 `RagModelSpec`；找不到时抛 `ValueError`。"""
        normalized = key.strip().lower()
        if normalized not in RAG_MODEL_SPECS:
            raise ValueError(f"unsupported RAG model '{key}'")
        return RAG_MODEL_SPECS[normalized]

    def _get_fastembed_metadata(self, spec: RagModelSpec) -> dict:
        """从 FastEmbed 的 `list_supported_models()` 中找出当前模型对应的元数据。"""
        if spec.model_kind == "embedding":
            from fastembed import TextEmbedding

            models = TextEmbedding.list_supported_models()
        elif spec.model_kind == "reranker":
            from fastembed.rerank.cross_encoder import TextCrossEncoder

            models = TextCrossEncoder.list_supported_models()
        else:
            raise ValueError(f"unsupported RAG model '{spec.key}'")
        for model in models:
            if str(model.get("model", "")).lower() == spec.model_name.lower():
                return model
        raise RuntimeError(f"当前 FastEmbed 不支持 RAG 模型：{spec.model_name}")

    def _candidate_model_dirs(self, spec: RagModelSpec, metadata: dict) -> list[Path]:
        """根据 FastEmbed 元数据推导候选缓存目录列表。

        - `sources.hf`：HuggingFace 缓存样式 `models--owner--name/`；
        - `sources.url`：tarball 缓存样式 `fast-<basename>/` 或 `<basename>/`。
        """
        sources = metadata.get("sources")
        if not isinstance(sources, dict):
            raise RuntimeError(f"FastEmbed 模型元数据缺少 sources：{spec.model_name}")

        candidates: list[Path] = []
        hf_source = sources.get("hf")
        if isinstance(hf_source, str) and hf_source.strip():
            candidates.append(self._models_root / f"models--{hf_source.strip().replace('/', '--')}")

        url_source = sources.get("url")
        if isinstance(url_source, str) and url_source.strip():
            model_basename = spec.model_name.split("/")[-1]
            prefix = "fast-" if bool(sources.get("_deprecated_tar_struct")) else ""
            candidates.append(self._models_root / f"{prefix}{model_basename}")

        if not candidates:
            raise RuntimeError(f"FastEmbed 模型元数据缺少可用缓存来源：{spec.model_name}")
        return candidates

    @staticmethod
    def _task_id(key: str) -> str:
        """生成进度 tracker 中的 task_id：`rag-model-download/<key>`。"""
        return f"rag-model-download/{key}"


def _readiness_file_signature(path: Path) -> tuple:
    metadata = path.stat()
    content_digest = None
    if metadata.st_size <= _READINESS_SMALL_FILE_BYTES:
        with path.open("rb") as source:
            content = source.read(_READINESS_SMALL_FILE_BYTES + 1)
        content_digest = sha256(content).hexdigest()
    return (str(path), metadata.st_size, metadata.st_mtime_ns, metadata.st_ctime_ns,
            metadata.st_dev, metadata.st_ino, content_digest)


def _local_snapshot(model_dir: Path) -> Path | None:
    if not model_dir.is_dir():
        return None
    if not _is_hf_cache_dir(model_dir):
        return model_dir
    reference = model_dir / "refs" / "main"
    if not reference.is_file():
        return None
    revision = reference.read_text(encoding="utf-8").strip()
    import re
    if re.fullmatch(r"[0-9a-fA-F]{40,64}", revision) is None:
        return None
    snapshot = model_dir / "snapshots" / revision
    return snapshot if snapshot.is_dir() else None


def _required_model_files(metadata: dict, snapshot: Path) -> tuple[str, ...]:
    names = ["config.json", "tokenizer.json", "tokenizer_config.json", "special_tokens_map.json", _metadata_model_file(metadata)]
    names.extend(str(item) for item in metadata.get("additional_files", []))
    manifest = snapshot / ".vsummary-manifest.json"
    if manifest.is_file():
        payload = json.loads(manifest.read_text(encoding="utf-8"))
        files = payload.get("files") if isinstance(payload, dict) else None
        if not isinstance(files, list) or not files:
            raise ValueError("文件清单无效")
        for item in files:
            if not isinstance(item, dict) or not isinstance(item.get("path"), str):
                raise ValueError("文件清单无效")
            filename = item["path"]
            if Path(filename).is_absolute() or ".." in Path(filename).parts or "\\" in filename or ":" in filename:
                raise ValueError("文件清单路径无效")
            path = snapshot / filename
            if not path.is_file() or path.stat().st_size != item.get("size"):
                raise ValueError(f"文件缺失或大小不符：{filename}")
            names.append(filename)
    return tuple(dict.fromkeys(names))


def _validate_model_files(snapshot: Path, required: tuple[str, ...]) -> None:
    for filename in required:
        relative = Path(filename)
        if relative.is_absolute() or ".." in relative.parts or "\\" in filename or ":" in filename:
            raise ValueError("模型文件路径无效")
        path = snapshot / relative
        if not path.is_file() or path.stat().st_size == 0:
            raise ValueError(f"缺少必需文件：{filename}")
        if path.suffix == ".json":
            if path.stat().st_size > 64 * 1024 * 1024:
                raise ValueError(f"配置文件异常过大：{filename}")
            payload = json.loads(path.read_text(encoding="utf-8"))
            if not isinstance(payload, dict):
                raise ValueError(f"配置文件结构无效：{filename}")


def _validate_manifest_hashes(snapshot: Path) -> None:
    manifest = snapshot / ".vsummary-manifest.json"
    if not manifest.is_file():
        return
    payload = json.loads(manifest.read_text(encoding="utf-8"))
    for item in payload["files"]:
        expected = item.get("digest")
        if not isinstance(expected, str) or len(expected) not in {40, 64}:
            raise ValueError("模型文件清单缺少有效校验值")
        path = snapshot / item["path"]
        digest = sha256() if len(expected) == 64 else sha1()
        if len(expected) == 40:
            digest.update(f"blob {path.stat().st_size}\0".encode("ascii"))
        with path.open("rb") as source:
            while block := source.read(1024 * 1024):
                digest.update(block)
        if digest.hexdigest() != expected:
            raise ValueError(f"文件校验值不符：{item['path']}")


def _validate_offline_model(snapshot: Path, model_file: str) -> None:
    """验证 ONNX 外层完整结构与分词器；不创建推理会话或加载权重到内存。"""
    _validate_onnx_container(snapshot / model_file)
    from fastembed.common.preprocessor_utils import load_tokenizer
    try:
        tokenizer, _ = load_tokenizer(snapshot)
        encoded = tokenizer.encode("模型离线检查")
    except Exception as error:
        raise ValueError("分词器无法离线加载或编码，请修复模型文件") from error
    if not encoded.ids:
        raise ValueError("分词器离线检查没有产生有效输入")


def _validate_onnx_container(path: Path) -> None:
    size = path.stat().st_size
    seen_version = False
    seen_graph = False
    with path.open("rb") as source:
        def varint() -> int:
            value = 0
            for shift in range(0, 70, 7):
                byte = source.read(1)
                if not byte:
                    raise ValueError("ONNX 文件已截断")
                value |= (byte[0] & 127) << shift
                if byte[0] < 128:
                    return value
            raise ValueError("ONNX 字段编码无效")
        while source.tell() < size:
            tag = varint()
            field, wire_type = tag >> 3, tag & 7
            if field == 0:
                raise ValueError("ONNX 字段编号无效")
            if wire_type == 0:
                value = varint()
                seen_version = seen_version or (field == 1 and value > 0)
            elif wire_type in {1, 2, 5}:
                length = varint() if wire_type == 2 else (8 if wire_type == 1 else 4)
                if source.tell() + length > size:
                    raise ValueError("ONNX 文件已截断")
                seen_graph = seen_graph or (field == 7 and wire_type == 2 and length > 0)
                source.seek(length, 1)
            else:
                raise ValueError("ONNX 文件编码无效")
    if not seen_version or not seen_graph:
        raise ValueError("ONNX 缺少版本或模型图")


def _has_required_file(model_dir: Path, file_name: str) -> bool:
    """判断指定目录下是否存在 `file_name`（直接存在或子路径以它结尾）。"""
    if not model_dir.is_dir():
        return False
    direct_path = model_dir / file_name
    if direct_path.is_file():
        return True
    normalized = file_name.replace("\\", "/")
    return any(path.is_file() and path.as_posix().endswith(normalized) for path in model_dir.rglob(Path(file_name).name))


def _metadata_model_file(metadata: dict) -> str:
    """从 FastEmbed 模型元数据中读取关键 `model_file` 字段（缺失时抛 `RuntimeError`）。"""
    model_file = metadata.get("model_file")
    if not isinstance(model_file, str) or not model_file.strip():
        raise RuntimeError("FastEmbed 模型元数据缺少 model_file。")
    return model_file.strip()


def _hf_source_repo(metadata: dict) -> str | None:
    """读取 FastEmbed 元数据里的 `sources.hf` 仓库 ID；没有 HF 源时返回 `None`。

    注意这里**不能**用 `RagModelSpec.model_name`：两者经常不同。例如
    `BAAI/bge-small-zh-v1.5` 的 ONNX 权重实际托管在 `Qdrant/bge-small-zh-v1.5`，
    用 `model_name` 去预热会下到错误的仓库（或 404）。
    """
    sources = metadata.get("sources")
    if not isinstance(sources, dict):
        return None
    hf_source = sources.get("hf")
    if isinstance(hf_source, str) and hf_source.strip():
        return hf_source.strip()
    return None


def _fastembed_allow_patterns(metadata: dict) -> tuple[str, ...]:
    """拼出与 fastembed 自身完全一致的 `allow_patterns`。

    必须逐字对齐 `fastembed.common.model_management` 里的清单（5 个固定 JSON +
    `model_file` + `additional_files`）：预热多了是浪费带宽，少了会让 fastembed
    的离线加载失败并回退到 GCS，等于白预热。
    """
    patterns = list(_FASTEMBED_BASE_ALLOW_PATTERNS)
    patterns.append(_metadata_model_file(metadata))
    additional_files = metadata.get("additional_files")
    if isinstance(additional_files, list):
        patterns.extend(str(item).strip() for item in additional_files if str(item).strip())
    return tuple(dict.fromkeys(patterns))


def _is_hf_cache_dir(model_dir: Path) -> bool:
    """判断候选目录是否是 huggingface_hub 自己管理的缓存布局。

    判据是目录名前缀 `models--`，与 `_candidate_model_dirs` 里 `sources.hf`
    分支的拼法一致。这类目录里的 `blobs/*.incomplete` 是续传锚点，清理时必须
    跳过；`fast-xxx/`（GCS tarball 解压产物）则没有续传语义，可以安全删除。
    """
    return model_dir.name.startswith(_HF_CACHE_DIR_PREFIX)


def _remove_model_lock_entries(locks_root: Path, model_dirs: list[Path]) -> None:
    """删除 `.locks` 下属于目标模型候选目录的锁条目。"""
    if not locks_root.is_dir():
        return
    model_dir_names = {model_dir.name.lower() for model_dir in model_dirs}
    for entry in list(locks_root.iterdir()):
        if _is_model_lock_entry(entry, model_dir_names):
            _remove_path(entry)


def _is_model_lock_entry(entry: Path, model_dir_names: set[str]) -> bool:
    """判断锁文件/目录名是否对应某个模型缓存目录名。"""
    name = entry.name.lower()
    return name in model_dir_names or any(
        name.startswith(f"{model_dir_name}.") or name.startswith(f"{model_dir_name}-")
        for model_dir_name in model_dir_names
    )


def _remove_path(path: Path) -> None:
    """删除文件或目录；不存在则不处理。"""
    if path.is_dir():
        shutil.rmtree(path)
    elif path.exists():
        path.unlink()
