"""共享视频帧池：均匀采样、相邻去重并拼成九宫格视觉输入。"""

from __future__ import annotations

from contextlib import nullcontext
from dataclasses import dataclass
from collections.abc import Callable
from hashlib import sha256
import json
import logging
import math
import os
from pathlib import Path
import shutil
from threading import BoundedSemaphore, Lock
from uuid import uuid4

from PIL import Image, ImageChops, ImageDraw, ImageFont, ImageStat

from backend.core.errors import UserVisibleError
from backend.shared.cache_safety import require_cache_path, require_unredirected
from backend.shared.filesystem import atomic_write_text
from backend.video_summary.generation.ports import NoVideoFramesError
from backend.video_summary.generation.stage_cache import video_fingerprint
from backend.video_summary.infrastructure.media_tools import FfmpegMediaProcessor


GRID_COLUMNS = 3
GRID_ROWS = 3
TILES_PER_GRID = GRID_COLUMNS * GRID_ROWS
FRAME_POOL_VERSION = 2
TILE_MAX_EDGE = 1280
TILE_MAX_PIXELS = 1280 * 720
LABEL_HEIGHT = 28
MODEL_INPUT_MAX_EDGE = 2560
MODEL_INPUT_JPEG_QUALITY = 88
MODEL_INPUT_JPEG_SUBSAMPLING = 2
MODEL_INPUT_CACHE_DIR_NAME = "model-inputs-v1"
LOGGER = logging.getLogger(__name__)
_POOL_LOCKS: dict[Path, Lock] = {}
_POOL_LOCKS_GUARD = Lock()
# Sampling a pool runs dozens of ffmpeg decodes back to back. Small servers set
# VSUMMARY_FRAME_EXTRACTION_CONCURRENCY (Cloud uses 1) so videos take turns instead of saturating the
# CPU together; unset means no limit. Cached pools never wait.
_EXTRACTION_LIMIT = os.environ.get("VSUMMARY_FRAME_EXTRACTION_CONCURRENCY", "").strip()
_EXTRACTION_SLOTS = BoundedSemaphore(max(1, int(_EXTRACTION_LIMIT))) if _EXTRACTION_LIMIT else nullcontext()


@dataclass(frozen=True)
class VisualFramePool:
    """同一视频、同一预算下可复用的九宫格视觉输入。"""

    image_paths: list[Path]
    timestamps_by_image: list[list[float]]


def prepare_model_input_image(image_path: Path) -> Path:
    """Return a safe, cached whole-image derivative suitable for model upload.

    The source image is never modified and no tile is cropped or omitted. The
    derivative preserves aspect ratio, never upscales, and is encoded as JPEG
    q88 with 4:2:0 subsampling to keep provider request bodies bounded.
    """

    source = require_unredirected(image_path)
    if not source.is_file():
        raise FileNotFoundError(f"多模态截图不存在：{source.name}")
    if source.suffix.lower() not in {".jpg", ".jpeg"}:
        raise ValueError(f"多模态输入只支持 JPEG：{source.name}")
    if source.drive.upper() == "C:":
        raise ValueError("拒绝在系统盘创建多模态模型输入缓存。")

    cache_dir = source.parent / MODEL_INPUT_CACHE_DIR_NAME
    require_cache_path(source.parent, cache_dir)
    cache_dir.mkdir(parents=True, exist_ok=True)
    cache_dir = require_unredirected(cache_dir)

    digest = sha256()
    with source.open("rb") as stream:
        for block in iter(lambda: stream.read(1024 * 1024), b""):
            digest.update(block)
    cache_path = cache_dir / f"{source.stem}-{digest.hexdigest()[:20]}.jpg"
    require_cache_path(source.parent, cache_path)

    with Image.open(source) as image:
        width, height = image.size
    expected_size = _model_input_size(width, height)
    if _valid_model_input_image(cache_path, expected_size):
        return cache_path

    temporary = cache_dir / f".{uuid4().hex[:16]}.tmp.jpg"
    temporary.parent.mkdir(parents=True, exist_ok=True)
    temporary = require_cache_path(source.parent, temporary)
    try:
        with Image.open(source) as image:
            image.load()
            derivative = image.convert("RGB")
            if derivative.size != expected_size:
                derivative = derivative.resize(expected_size, Image.Resampling.LANCZOS)
            derivative.save(
                temporary,
                format="JPEG",
                quality=MODEL_INPUT_JPEG_QUALITY,
                subsampling=MODEL_INPUT_JPEG_SUBSAMPLING,
                optimize=True,
            )
        if not _valid_model_input_image(temporary, expected_size):
            raise OSError("多模态模型输入缓存写入后校验失败。")
        os.replace(temporary, cache_path)
        require_cache_path(source.parent, cache_path)
        if not _valid_model_input_image(cache_path, expected_size):
            raise OSError("多模态模型输入缓存替换后校验失败。")
        return cache_path
    finally:
        temporary.unlink(missing_ok=True)


def _model_input_size(width: int, height: int) -> tuple[int, int]:
    if width <= 0 or height <= 0:
        raise ValueError("图片尺寸必须为正数。")
    scale = min(1.0, MODEL_INPUT_MAX_EDGE / max(width, height))
    return max(1, round(width * scale)), max(1, round(height * scale))


def _valid_model_input_image(path: Path, expected_size: tuple[int, int]) -> bool:
    try:
        with Image.open(path) as image:
            if image.format != "JPEG" or image.size != expected_size:
                return False
            image.verify()
        return True
    except (OSError, ValueError, TypeError):
        return False


def build_or_load_visual_frame_pool(
    *,
    video_path: Path,
    output_dir: Path,
    max_input_images: int,
    media_processor: FfmpegMediaProcessor | None = None,
    on_progress: Callable[[int, int], None] | None = None,
) -> VisualFramePool:
    """构建或复用按视频时间均匀覆盖的九宫格帧池。"""
    if max_input_images <= 0:
        raise ValueError("max_input_images 必须是正整数。")
    processor = media_processor or FfmpegMediaProcessor()
    pool_dir = output_dir / "visual_frame_pool" / f"grid-v{FRAME_POOL_VERSION}-{max_input_images}"
    require_cache_path(output_dir, pool_dir)
    lock = _pool_lock(pool_dir)
    with lock:
        return _build_or_load_visual_frame_pool(
            video_path=video_path,
            pool_dir=pool_dir,
            max_input_images=max_input_images,
            processor=processor,
            on_progress=on_progress,
        )


def _build_or_load_visual_frame_pool(
    *,
    video_path: Path,
    pool_dir: Path,
    max_input_images: int,
    processor: FfmpegMediaProcessor,
    on_progress: Callable[[int, int], None] | None = None,
) -> VisualFramePool:
    manifest_path = pool_dir / "manifest.json"
    raw_dir = pool_dir / "raw"
    fingerprint = video_fingerprint(video_path)
    cached = _load_pool(manifest_path, pool_dir, fingerprint, max_input_images=max_input_images)
    if cached is not None:
        _remove_raw_frames(raw_dir)
        return cached

    with _EXTRACTION_SLOTS:
        return _sample_visual_frame_pool(
            video_path=video_path,
            pool_dir=pool_dir,
            max_input_images=max_input_images,
            processor=processor,
            fingerprint=fingerprint,
            on_progress=on_progress,
        )


def _sample_visual_frame_pool(
    *,
    video_path: Path,
    pool_dir: Path,
    max_input_images: int,
    processor: FfmpegMediaProcessor,
    fingerprint: str,
    on_progress: Callable[[int, int], None] | None,
) -> VisualFramePool:
    manifest_path = pool_dir / "manifest.json"
    raw_dir = pool_dir / "raw"
    try:
        duration = processor.probe_duration(video_path)
        timestamps = _candidate_timestamps(duration, max_input_images * TILES_PER_GRID)
        raw_frames: list[tuple[float, Path]] = []
        failed_timestamps: list[float] = []
        duplicate_timestamps: list[float] = []
        for index, timestamp in enumerate(timestamps, start=1):
            filename = f"{timestamp:.3f}".rstrip("0").rstrip(".") + ".jpg"
            target = raw_dir / filename
            try:
                processor.extract_frame(video_path, timestamp, target)
                if not target.is_file():
                    raise FileNotFoundError(f"未生成视频画面：{filename}")
                distinct = _is_distinct_frame(target, raw_frames[-1][1] if raw_frames else None)
                if not raw_frames:
                    with Image.open(target) as frame:
                        frame.verify()
            except NoVideoFramesError:
                LOGGER.info("visual_frame_pool_audio_only", extra={"video_path": video_path})
                return VisualFramePool(image_paths=[], timestamps_by_image=[])
            except InterruptedError:
                raise
            except Exception:
                failed_timestamps.append(timestamp)
                LOGGER.warning("visual_frame_extraction_failed", exc_info=True,
                    extra={"video_path": video_path, "timestamp_seconds": timestamp})
                continue
            finally:
                if on_progress is not None:
                    on_progress(index, len(timestamps))
            if distinct:
                raw_frames.append((timestamp, target))
            else:
                duplicate_timestamps.append(timestamp)

        if not raw_frames:
            raise UserVisibleError("visual_frame_extraction_failed",
                "未能提取任何可用视频画面，无法进行画面理解。请检查视频或重试；未将失败当作无画面成功。")

        grid_dir = pool_dir / "grids"
        image_paths: list[Path] = []
        timestamps_by_image: list[list[float]] = []
        for index in range(0, len(raw_frames), TILES_PER_GRID):
            group = raw_frames[index:index + TILES_PER_GRID]
            grid_path = grid_dir / f"grid-{index // TILES_PER_GRID + 1:02d}.jpg"
            _compose_grid(group, grid_path)
            image_paths.append(grid_path)
            timestamps_by_image.append([timestamp for timestamp, _ in group])

        pool_dir.mkdir(parents=True, exist_ok=True)
        atomic_write_text(
            manifest_path,
            json.dumps(
                {
                    "version": FRAME_POOL_VERSION,
                    "render_settings": _render_settings(),
                    "max_input_images": max_input_images,
                    "video_fingerprint": fingerprint,
                    "images": [path.name for path in image_paths],
                    "timestamps": timestamps_by_image,
                    "coverage": {
                        "candidate_count": len(timestamps),
                        "extracted_count": len(timestamps) - len(failed_timestamps),
                        "distinct_count": len(raw_frames),
                        "duplicate_timestamps": duplicate_timestamps,
                        "failed_timestamps": failed_timestamps,
                        "complete": not failed_timestamps,
                    },
                },
                ensure_ascii=False,
                indent=2,
            ),
        )
        LOGGER.log(logging.WARNING if failed_timestamps else logging.INFO,
            "visual_frame_pool_ready: %s",
            json.dumps({"candidate_count": len(timestamps), "distinct_count": len(raw_frames),
                "failed_count": len(failed_timestamps), "image_count": len(image_paths)}, ensure_ascii=False))
        return VisualFramePool(image_paths=image_paths, timestamps_by_image=timestamps_by_image)
    finally:
        _remove_raw_frames(raw_dir)


def _pool_lock(pool_dir: Path) -> Lock:
    key = pool_dir.resolve()
    with _POOL_LOCKS_GUARD:
        lock = _POOL_LOCKS.get(key)
        if lock is None:
            lock = Lock()
            _POOL_LOCKS[key] = lock
        return lock


def _candidate_timestamps(duration: float, target_count: int) -> list[float]:
    if duration <= 0:
        return [0.0]
    count = min(target_count, max(1, math.ceil(duration)))
    if count == 1:
        return [0.0]
    # The last decodable frame sits up to a frame interval before the container duration; asking for
    # duration - 0.001 yields no frame, so the final sample stays a second inside the end.
    last = max(0.0, duration - 1.0)
    return [round(index * last / (count - 1), 3) for index in range(count)]


def _is_distinct_frame(path: Path, previous_path: Path | None) -> bool:
    if previous_path is None:
        return True
    with Image.open(path) as current, Image.open(previous_path) as previous:
        if current.size != previous.size:
            return True
        current_tile = _readable_tile(current)
        previous_tile = _readable_tile(previous)
        channels = ImageChops.difference(current_tile, previous_tile).split()
        difference = ImageChops.lighter(ImageChops.lighter(channels[0], channels[1]), channels[2])
        changed_pixels = sum(difference.histogram()[16:])
        return changed_pixels >= 4 or ImageStat.Stat(difference).mean[0] >= 2.0


def _readable_tile(source: Image.Image) -> Image.Image:
    width, height = source.size
    scale = min(1.0, TILE_MAX_EDGE / max(width, height), math.sqrt(TILE_MAX_PIXELS / (width * height)))
    tile = source.convert("RGB")
    if scale < 1.0:
        tile = tile.resize((max(1, round(width * scale)), max(1, round(height * scale))), Image.Resampling.LANCZOS)
    return tile


def _render_settings() -> dict[str, object]:
    return {
        "grid_columns": GRID_COLUMNS,
        "grid_rows": GRID_ROWS,
        "tile_max_edge": TILE_MAX_EDGE,
        "tile_max_pixels": TILE_MAX_PIXELS,
        "label_height": LABEL_HEIGHT,
        "jpeg_quality": 95,
        "jpeg_subsampling": 0,
        "deduplication": "rgb-local-change-v2",
    }


def _compose_grid(group: list[tuple[float, Path]], output_path: Path) -> None:
    if not group or len(group) > TILES_PER_GRID:
        raise ValueError("每张视觉拼图必须包含 1 到 9 个画面。")
    output_path.parent.mkdir(parents=True, exist_ok=True)
    tiles = []
    for timestamp, path in group:
        with Image.open(path) as source:
            tiles.append((timestamp, _readable_tile(source)))
    tile_width = max(tile.width for _, tile in tiles)
    tile_height = max(tile.height for _, tile in tiles)
    cell_height = tile_height + LABEL_HEIGHT
    canvas = Image.new("RGB", (tile_width * GRID_COLUMNS, cell_height * GRID_ROWS), "black")
    draw = ImageDraw.Draw(canvas)
    font = ImageFont.load_default(size=18)
    for index, (timestamp, tile) in enumerate(tiles):
        left = (index % GRID_COLUMNS) * tile_width
        top = (index // GRID_COLUMNS) * cell_height
        canvas.paste(tile, (left + (tile_width - tile.width) // 2, top + (tile_height - tile.height) // 2))
        draw.text((left + 8, top + tile_height + 4), f"{index + 1}  {_format_timestamp(timestamp)}", font=font, fill="white")
    canvas.save(output_path, format="JPEG", quality=95, subsampling=0)


def _load_pool(manifest_path: Path, pool_dir: Path, fingerprint: str, *, max_input_images: int) -> VisualFramePool | None:
    if not manifest_path.is_file():
        return None
    try:
        payload = json.loads(manifest_path.read_text(encoding="utf-8"))
        if not isinstance(payload, dict) or payload.get("version") != FRAME_POOL_VERSION:
            return None
        if payload.get("render_settings") != _render_settings() or payload.get("max_input_images") != max_input_images:
            return None
        if payload.get("video_fingerprint") != fingerprint:
            return None
        names = payload.get("images")
        timestamps = payload.get("timestamps")
        if not isinstance(names, list) or not isinstance(timestamps, list) or not 0 < len(names) <= max_input_images or len(names) != len(timestamps):
            return None
        if any(not isinstance(name, str) or name != f"grid-{index:02d}.jpg" for index, name in enumerate(names, 1)):
            return None
        paths = [pool_dir / "grids" / name for name in names]
        if any(not path.resolve().is_relative_to(pool_dir.resolve()) for path in paths):
            return None
        if not all(path.is_file() for path in paths):
            return None
        if any(not isinstance(group, list) or not 0 < len(group) <= TILES_PER_GRID for group in timestamps):
            return None
        if any(not isinstance(value, (int, float)) or isinstance(value, bool) or not math.isfinite(value) or value < 0
                for group in timestamps for value in group):
            return None
        normalized_timestamps = [[float(value) for value in group] for group in timestamps]
        coverage = payload.get("coverage")
        if not isinstance(coverage, dict) or coverage.get("complete") is not True or coverage.get("failed_timestamps") != []:
            return None
        distinct_count = sum(len(group) for group in normalized_timestamps)
        duplicates = coverage.get("duplicate_timestamps")
        if not isinstance(duplicates, list) or coverage.get("distinct_count") != distinct_count:
            return None
        if coverage.get("candidate_count") != distinct_count + len(duplicates) or coverage.get("extracted_count") != coverage.get("candidate_count"):
            return None
        for path in paths:
            with Image.open(path) as image:
                if image.format != "JPEG" or image.width < GRID_COLUMNS or image.height < GRID_ROWS * LABEL_HEIGHT:
                    return None
                image.verify()
        return VisualFramePool(image_paths=paths, timestamps_by_image=normalized_timestamps)
    except (OSError, ValueError, TypeError):
        return None


def _remove_raw_frames(raw_dir: Path) -> None:
    if raw_dir.exists():
        target = require_cache_path(raw_dir.parent, raw_dir)
        if target.name != "raw":
            raise ValueError("拒绝清理帧池目录之外的临时画面。")
        shutil.rmtree(target)


def _format_timestamp(seconds: float) -> str:
    whole = max(0, int(seconds))
    minutes, second_part = divmod(whole, 60)
    hours, minutes = divmod(minutes, 60)
    return f"{hours:02d}:{minutes:02d}:{second_part:02d}" if hours else f"{minutes:02d}:{second_part:02d}"
