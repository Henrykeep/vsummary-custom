"""基于 ffprobe / ffmpeg 的轻量媒体工具。

为 ASR 流程提供两件事：
- `probe_duration`：读出视频/音频的总时长（秒），用于转写进度比例；
- `extract_audio`：把任意媒体抽成 16kHz 单声道 WAV（whisper 推荐输入格式），
  并通过 `GenerationCancellationContext` 支持中途取消（终止 ffmpeg 子进程）。
"""

from __future__ import annotations

from functools import lru_cache
import logging
import subprocess
from pathlib import Path
from typing import NamedTuple
from uuid import uuid4

from backend.video_summary.generation.cancellation import GenerationCancellationContext, ProcessHandle
from backend.video_summary.generation.ports import NoTranscribableAudioError, NoVideoFramesError
from backend.shared.subprocess_flags import no_window_flags


LOGGER = logging.getLogger(__name__)

_BROWSER_VIDEO_CODECS = frozenset({"h264"})
_MAX_PREVIEW_INDEX_BYTES = 256 * 1024
_INDEXED_FRAGMENT_FLAGS = "+frag_keyframe+delay_moov+default_base_moof+global_sidx"


class _Mp4PlaybackLayout(NamedTuple):
    faststart: bool | None
    moov_bytes: int = 0
    fragmented: bool = False
    indexed_fragments: bool = False


class FfmpegMediaProcessor:
    """对 ffprobe / ffmpeg 命令行的薄封装，配合取消上下文一起使用。"""

    def probe_duration(self, video_path: Path) -> float:
        """调用 ffprobe 读取媒体时长。

        Args:
            video_path: 任意 ffprobe 可识别的媒体文件。

        Returns:
            总时长（秒，`float`）。

        Raises:
            subprocess.CalledProcessError: ffprobe 命令失败。
            ValueError: ffprobe 输出无法解析为浮点。
        """
        result = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                str(video_path),
            ],
            check=True,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            creationflags=no_window_flags(),
        )
        return float(result.stdout.strip())

    def extract_audio(
        self,
        video_path: Path,
        audio_path: Path,
        cancellation: GenerationCancellationContext | None = None,
    ) -> Path:
        """把媒体抽成 16kHz 单声道 PCM s16le WAV（whisper 推荐输入）。

        关键行为：
        - 通过 `-y` 强制覆盖目标输出；
        - 关闭 stdout/stderr，避免子进程输出阻塞管道；
        - 若提供 `cancellation`，会注册 `ProcessHandle` 使取消时自动 `terminate`
          子进程；取消成功后即便 returncode 非 0 也不会抛 `CalledProcessError`。

        Args:
            video_path: 输入媒体路径。
            audio_path: 目标 WAV 路径，父目录会自动创建。
            cancellation: 可选的取消上下文；为 `None` 时同步等待 ffmpeg 完成。

        Returns:
            写入后的 `audio_path`。

        Raises:
            NoTranscribableAudioError: 输入媒体不含音频流。
            subprocess.CalledProcessError: ffmpeg 退出码非 0 且非取消导致时抛出。
        """
        audio_path.parent.mkdir(parents=True, exist_ok=True)
        if not self._has_audio_stream(video_path):
            raise NoTranscribableAudioError(f"媒体文件不含音频流：{video_path.name}")
        command = [
            "ffmpeg",
            "-v",
            "error",
            "-nostdin",
            "-y",
            "-i",
            str(video_path),
            "-vn",
            "-ac",
            "1",
            "-ar",
            "16000",
            "-c:a",
            "pcm_s16le",
            str(audio_path),
        ]
        proc = subprocess.Popen(
            command,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            creationflags=no_window_flags(),
        )
        stderr = b""
        if cancellation is not None:
            handle = ProcessHandle(_proc=proc)
            cancellation.register(handle)
            try:
                _, stderr = proc.communicate()
            finally:
                cancellation.unregister(handle)
        else:
            _, stderr = proc.communicate()

        if proc.returncode != 0 and not (cancellation is not None and cancellation.cancel_requested):
            _raise_ffmpeg_failure(
                operation="audio extraction",
                command=command,
                returncode=proc.returncode,
                stderr=stderr,
                video_path=video_path,
            )
        return audio_path

    def extract_frame(
        self,
        video_path: Path,
        timestamp_seconds: float,
        output_path: Path,
        cancellation: GenerationCancellationContext | None = None,
    ) -> Path:
        """用 ffmpeg 在指定时间点抽取 JPEG 图片。"""
        if timestamp_seconds < 0:
            raise ValueError("截图时间不能小于 0")
        if not _cached_has_video_stream(video_path):
            raise NoVideoFramesError(f"媒体不含可供截图的视频流：{video_path.name}")
        output_path.parent.mkdir(parents=True, exist_ok=True)
        command = [
            "ffmpeg",
            "-v",
            "error",
            "-nostdin",
            "-y",
            "-threads",
            "1",
            "-ss",
            f"{timestamp_seconds:.3f}",
            "-i",
            str(video_path),
            "-frames:v",
            "1",
            "-update",
            "1",
            "-q:v",
            "3",
            str(output_path),
        ]
        proc = subprocess.Popen(
            command,
            stdin=subprocess.DEVNULL,
            stdout=subprocess.DEVNULL,
            stderr=subprocess.PIPE,
            creationflags=no_window_flags(),
        )
        stderr = b""
        if cancellation is not None:
            handle = ProcessHandle(_proc=proc)
            cancellation.register(handle)
            try:
                _, stderr = proc.communicate()
            finally:
                cancellation.unregister(handle)
        else:
            _, stderr = proc.communicate()
        if proc.returncode != 0 and not (cancellation is not None and cancellation.cancel_requested):
            _raise_ffmpeg_failure(
                operation="frame extraction",
                command=command,
                returncode=proc.returncode,
                stderr=stderr,
                video_path=video_path,
                timestamp_seconds=timestamp_seconds,
            )
        if cancellation is not None and cancellation.cancel_requested:
            raise InterruptedError("生成已取消")
        if not output_path.is_file():
            raise RuntimeError(f"ffmpeg 未生成截图：{output_path.name}")
        return output_path

    def ensure_browser_playable_mp4(
        self, video_path: Path, *, allow_transcode: bool = False, optimize_startup: bool = False,
    ) -> Path:
        """将 MP4 整理为浏览器可直接播放的文件。

        默认只将尾部索引或碎片化 MP4 无损重封装。派生浏览器预览可显式开启
        ``allow_transcode``，将 AV1 / HEVC 等编码转换为兼容旧版 Safari 的
        H.264 + AAC。调用方必须传入独立副本；处理成功后原子替换该副本。
        ``optimize_startup`` 仅用于派生预览，将大索引改为带全局定位索引的
        单文件分片 MP4，避免起播前下载整个课程的逐帧索引。
        """
        transcode = allow_transcode and self.needs_browser_playback_transcode(video_path)
        layout = _mp4_playback_layout(video_path) if optimize_startup else None
        if layout is not None and layout.indexed_fragments and not transcode:
            return video_path
        fragment = layout is not None and (
            transcode or layout.fragmented or layout.moov_bytes > _MAX_PREVIEW_INDEX_BYTES
        )
        if not transcode and not fragment and not self.needs_browser_playback_optimization(video_path):
            return video_path

        temporary_path = video_path.with_name(
            f".{video_path.stem}.{uuid4().hex}.faststart{video_path.suffix}"
        )
        command = [
            "ffmpeg",
            "-v",
            "error",
            "-nostdin",
            "-y",
            "-i",
            str(video_path),
            *(
                [
                    "-map",
                    "0:v:0",
                    "-map",
                    "0:a:0?",
                    "-c:v",
                    "libx264",
                    "-preset",
                    "veryfast",
                    "-crf",
                    "24",
                    "-pix_fmt",
                    "yuv420p",
                    "-c:a",
                    "aac",
                    "-b:a",
                    "128k",
                ]
                if transcode
                else ["-map", "0", "-c", "copy"]
            ),
            "-movflags",
            _INDEXED_FRAGMENT_FLAGS if fragment else "+faststart",
            str(temporary_path),
        ]
        try:
            result = subprocess.run(
                command,
                check=False,
                capture_output=True,
                creationflags=no_window_flags(),
            )
            if result.returncode != 0:
                _raise_ffmpeg_failure(
                    operation="browser playback preparation",
                    command=command,
                    returncode=result.returncode,
                    stderr=result.stderr,
                    video_path=video_path,
                )
            if not temporary_path.is_file():
                raise RuntimeError(f"ffmpeg 未生成浏览器播放文件：{temporary_path.name}")
            temporary_path.replace(video_path)
        finally:
            temporary_path.unlink(missing_ok=True)
        return video_path

    def needs_browser_playback_optimization(self, video_path: Path) -> bool:
        """返回媒体是否需要无损重封装才能被浏览器快速起播。"""
        if video_path.suffix.lower() not in {".mp4", ".m4v", ".mov"}:
            return False
        return _is_browser_playable_mp4(video_path) is False

    def needs_browser_playback_transcode(self, video_path: Path) -> bool:
        """返回媒体是否需要转为 H.264 以兼容旧版 Safari。"""
        if video_path.suffix.lower() not in {".mp4", ".m4v", ".mov"}:
            return False
        codec = _cached_video_codec(video_path)
        return codec is not None and codec not in _BROWSER_VIDEO_CODECS

    def needs_browser_preview_optimization(self, video_path: Path) -> bool:
        """派生预览接受可定位分片；原件导入仍使用无损 faststart 判定。"""
        if video_path.suffix.lower() not in {".mp4", ".m4v", ".mov"}:
            return False
        layout = _mp4_playback_layout(video_path)
        if not layout.indexed_fragments and (
            layout.faststart is False or layout.moov_bytes > _MAX_PREVIEW_INDEX_BYTES
        ):
            return True
        return self.needs_browser_playback_transcode(video_path)

    @staticmethod
    def _has_audio_stream(video_path: Path) -> bool:
        result = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-select_streams",
                "a:0",
                "-show_entries",
                "stream=index",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                str(video_path),
            ],
            check=True,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            creationflags=no_window_flags(),
        )
        return bool(result.stdout.strip())

    @staticmethod
    def _has_video_stream(video_path: Path) -> bool:
        result = subprocess.run(
            [
                "ffprobe",
                "-v",
                "error",
                "-select_streams",
                "v:0",
                "-show_entries",
                "stream=index",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                str(video_path),
            ],
            check=True,
            capture_output=True,
            text=True,
            encoding="utf-8",
            errors="replace",
            creationflags=no_window_flags(),
        )
        return bool(result.stdout.strip())


def _cached_has_video_stream(video_path: Path) -> bool:
    # A frame pool calls this once per frame (90 by default); probe each file version only once.
    try:
        stat = video_path.stat()
    except OSError:
        return FfmpegMediaProcessor._has_video_stream(video_path)
    return _has_video_stream_for_version(str(video_path.resolve()), stat.st_mtime_ns, stat.st_size)


@lru_cache(maxsize=256)
def _has_video_stream_for_version(path: str, _mtime_ns: int, _size: int) -> bool:
    return FfmpegMediaProcessor._has_video_stream(Path(path))


def _cached_video_codec(video_path: Path) -> str | None:
    # Range requests hit the preview route repeatedly; probe each file version once.
    try:
        stat = video_path.stat()
    except OSError:
        return None
    return _video_codec_for_version(str(video_path.resolve()), stat.st_mtime_ns, stat.st_size)


@lru_cache(maxsize=256)
def _video_codec_for_version(path: str, _mtime_ns: int, _size: int) -> str | None:
    result = subprocess.run(
        [
            "ffprobe",
            "-v",
            "error",
            "-select_streams",
            "v:0",
            "-show_entries",
            "stream=codec_name",
            "-of",
            "default=noprint_wrappers=1:nokey=1",
            path,
        ],
        check=False,
        capture_output=True,
        text=True,
        encoding="utf-8",
        errors="replace",
        creationflags=no_window_flags(),
    )
    if result.returncode != 0:
        return None
    return result.stdout.strip().lower() or None


def _raise_ffmpeg_failure(
    *,
    operation: str,
    command: list[str],
    returncode: int,
    stderr: bytes,
    video_path: Path,
    timestamp_seconds: float | None = None,
) -> None:
    """记录 FFmpeg 原始失败证据后立即抛出原始 ``CalledProcessError``。"""
    error = subprocess.CalledProcessError(returncode, command, stderr=stderr)
    try:
        raise error
    except subprocess.CalledProcessError:
        LOGGER.exception(
            "ffmpeg %s failed",
            operation,
            extra={
                "event": "ffmpeg_failed",
                "command": command,
                "returncode": returncode,
                "stderr": stderr.decode("utf-8", errors="replace"),
                "video_path": video_path,
                "timestamp_seconds": timestamp_seconds,
            },
        )
        raise


def _is_browser_playable_mp4(video_path: Path) -> bool | None:
    """判断 MP4 是否有位于媒体数据前的完整索引；非 ISO BMFF 返回 ``None``。"""
    return _mp4_playback_layout(video_path).faststart


def _mp4_playback_layout(video_path: Path) -> _Mp4PlaybackLayout:
    """Read top-level box headers only; never load a full sample table or media data."""
    file_size = video_path.stat().st_size
    offset = 0
    has_front_moov = False
    moov_bytes = 0
    fragmented = False
    has_front_sidx = False
    media_seen = False
    with video_path.open("rb") as handle:
        while offset + 8 <= file_size:
            handle.seek(offset)
            header = handle.read(8)
            box_size = int.from_bytes(header[:4], "big")
            box_type = header[4:]
            header_size = 8
            if box_size == 1:
                extended_size = handle.read(8)
                if len(extended_size) != 8:
                    return _Mp4PlaybackLayout(None)
                box_size = int.from_bytes(extended_size, "big")
                header_size = 16
            elif box_size == 0:
                box_size = file_size - offset
            if box_size < header_size or offset + box_size > file_size:
                return _Mp4PlaybackLayout(None)
            if box_type == b"moof":
                fragmented = True
            if box_type == b"moov":
                if media_seen:
                    return _Mp4PlaybackLayout(False, box_size, fragmented)
                has_front_moov = True
                moov_bytes += box_size
            if box_type == b"sidx" and not fragmented:
                has_front_sidx = True
            if box_type == b"mdat":
                if has_front_moov or fragmented:
                    return _Mp4PlaybackLayout(
                        has_front_moov and not fragmented, moov_bytes, fragmented,
                        has_front_moov and has_front_sidx and fragmented,
                    )
                media_seen = True
            offset += box_size
    return _Mp4PlaybackLayout(False if fragmented or media_seen else True if has_front_moov else None, moov_bytes, fragmented)
