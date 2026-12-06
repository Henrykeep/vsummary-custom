"""Measure real local import and first-preview work without any provider calls.

Run this script against two --repo roots with the same --inputs directory.
Inputs are generated locally once; SQL/blob/ffmpeg code is real in both runs.
"""

import argparse
from contextlib import ExitStack
import gc
from hashlib import sha256
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from time import perf_counter
from unittest.mock import patch


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--repo", type=Path, default=Path(__file__).resolve().parents[1])
    parser.add_argument("--inputs", required=True, type=Path)
    parser.add_argument("--output-root", required=True, type=Path)
    parser.add_argument("--rounds", type=int, default=3)
    parser.add_argument("--native-model", type=Path,
        help="Measure constructor-only CPU/int8/accurate preparation of existing local weights; no recognition")
    args = parser.parse_args()
    if args.rounds < 1:
        parser.error("--rounds must be positive")
    for directory in (args.inputs, args.output_root):
        if not directory.is_absolute() or directory.resolve().drive.casefold() == "c:":
            parser.error("inputs and output-root must be absolute non-system-drive paths")
        directory.mkdir(parents=True, exist_ok=True)
    os.environ.update(TEMP=str(args.output_root), TMP=str(args.output_root),
        VSUMMARY_DATA=str(args.output_root / "data"), VSUMMARY_CACHE=str(args.output_root / "cache"),
        HF_HOME=str(args.output_root / "models"), HF_HUB_OFFLINE="1", TRANSFORMERS_OFFLINE="1",
        LITELLM_LOCAL_MODEL_COST_MAP="True")
    sys.dont_write_bytecode = True
    sys.path.insert(0, str(args.repo.resolve() / "src"))

    from sqlalchemy import create_engine, event, select, text
    from sqlalchemy.orm import sessionmaker
    from backend.shared.subprocess_flags import no_window_flags
    from backend.video_summary.infrastructure.media_tools import FfmpegMediaProcessor
    from backend.video_summary.infrastructure.persistence import file_blob_store, sql_video_workspace
    from backend.video_summary.infrastructure.persistence.models import Base, Series, Video, Workspace

    def offline(event_name, _arguments):
        if event_name == "socket.connect":
            raise RuntimeError("This benchmark must not contact a service")

    sys.addaudithook(offline)

    if args.native_model is not None:
        from backend.video_summary.infrastructure.asr.faster_whisper_transcriber import FasterWhisperTranscriber
        results = []
        for _ in range(args.rounds):
            started = perf_counter()
            transcriber = FasterWhisperTranscriber(str(args.native_model), "cpu", "int8", "accurate", language="en")
            results.append({"seconds": perf_counter() - started, "native_loaded": transcriber._model is not None})
            del transcriber
            gc.collect()
        print(json.dumps({"repo": str(args.repo.resolve()), "model_bytes": (args.native_model / "model.bin").stat().st_size,
            "device": "cpu", "compute_type": "int8", "mode": "accurate", "transcribe_calls": 0, "results": results}, indent=2))
        return

    def command(arguments):
        return subprocess.run(arguments, check=True, capture_output=True, text=True,
            encoding="utf-8", errors="replace", creationflags=no_window_flags()).stdout

    video = args.inputs / "tail-h264-60s.mp4"
    audio = args.inputs / "audio-120s.wav"
    if not video.exists():
        command(["ffmpeg", "-v", "error", "-nostdin", "-f", "lavfi", "-i",
            "testsrc2=size=1280x720:rate=30", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000",
            "-t", "60", "-c:v", "libx264", "-preset", "ultrafast", "-crf", "25", "-pix_fmt", "yuv420p",
            "-c:a", "aac", str(video)])
    if not audio.exists():
        command(["ffmpeg", "-v", "error", "-nostdin", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=16000",
            "-t", "120", "-ac", "1", "-c:a", "pcm_s16le", str(audio)])
    source_digests = {path: sha256(path.read_bytes()).hexdigest() for path in (video, audio)}
    def decoded_hash(path):
        return command(["ffmpeg", "-v", "error", "-nostdin", "-i", str(path),
            "-map", "0:v?", "-map", "0:a?", "-f", "streamhash", "-hash", "sha256", "-"])

    decoded_sources = {path: decoded_hash(path) for path in (video, audio)}
    if not FfmpegMediaProcessor().needs_browser_playback_optimization(video):
        raise RuntimeError("Video fixture must have a tail index; use an untouched generated fixture")

    results = []
    for round_index in range(args.rounds):
        for source in (video, audio):
            for mode in ("copy", "hardlink", "external_reference"):
                with tempfile.TemporaryDirectory(dir=args.output_root, prefix="media-") as temporary:
                    root = Path(temporary)
                    engine = create_engine(f"sqlite:///{root / 'workspace.db'}")
                    try:
                        event.listen(engine, "connect", lambda connection, _: connection.execute("PRAGMA foreign_keys=ON"))
                        Base.metadata.create_all(engine)
                        with engine.begin() as connection:
                            connection.execute(text("CREATE TABLE linked_series_metadata (series_id VARCHAR(26) PRIMARY KEY, payload JSON NOT NULL)"))
                        sessions = sessionmaker(engine, expire_on_commit=False)
                        with sessions.begin() as session:
                            session.add(Workspace(id="workspace", owner_scope_id="benchmark", title="Offline"))
                            session.flush()
                            session.add(Series(id="series", workspace_id="workspace", title="Offline", position=0, storage_mode=mode))
                        processor = FfmpegMediaProcessor()
                        blobs = file_blob_store.FileBlobStore(root / "blobs")
                        workspace = sql_video_workspace.SqlVideoWorkspace(session_factory=sessions, blob_store=blobs,
                            cache_root=root / "cache", workspace_id="workspace", media_processor=processor)
                        counts = {"private_copy_bytes": 0, "staged_bytes": 0, "prepare_calls": 0}
                        copyfile = sql_video_workspace.shutil.copyfile
                        stage = blobs.put_staging
                        prepare = processor.ensure_browser_playable_mp4

                        def copy(source_path, target_path, **options):
                            counts["private_copy_bytes"] += Path(source_path).stat().st_size
                            return copyfile(source_path, target_path, **options)

                        def put(**options):
                            staged = stage(**options)
                            counts["staged_bytes"] += staged.byte_size
                            return staged

                        def prepare_preview(*arguments, **options):
                            counts["prepare_calls"] += 1
                            return prepare(*arguments, **options)

                        with ExitStack() as stack:
                            stack.enter_context(patch.object(sql_video_workspace.shutil, "copyfile", side_effect=copy))
                            stack.enter_context(patch.object(blobs, "put_staging", side_effect=put))
                            stack.enter_context(patch.object(processor, "ensure_browser_playable_mp4", side_effect=prepare_preview))
                            started = perf_counter()
                            workspace._import_paths("series", [source], storage_mode=mode)
                            imported_seconds = perf_counter() - started
                            import_counts = dict(counts)
                            with sessions() as session:
                                video_id = session.scalar(select(Video.id))
                            started = perf_counter()
                            imported = workspace.get_video_source("series", video_id)
                            source_read_seconds = perf_counter() - started
                            imported_sha = sha256(imported.source_path.read_bytes()).hexdigest()
                            started = perf_counter()
                            preview = workspace.get_video_preview_source("series", video_id)
                            preview_seconds = perf_counter() - started
                            first_preview_counts = dict(counts)
                            started = perf_counter()
                            repeated = workspace.get_video_preview_source("series", video_id)
                            repeat_preview_seconds = perf_counter() - started
                            if repeated.source_path != preview.source_path or counts != first_preview_counts:
                                raise AssertionError("Repeated preview must reuse the same prepared artifact")
                            if sha256(source.read_bytes()).hexdigest() != source_digests[source]:
                                raise AssertionError("Input bytes changed")
                            if mode != "copy" and not imported.source_path.samefile(source):
                                raise AssertionError("Reference/hardlink semantics changed")
                            if decoded_hash(preview.source_path) != decoded_sources[source]:
                                raise AssertionError("Decoded preview video/audio differs from the input")
                            results.append({"round": round_index + 1, "input": source.name, "bytes": source.stat().st_size,
                                "sha256": source_digests[source], "storage_mode": mode,
                                "import_seconds": imported_seconds, "source_read_seconds": source_read_seconds,
                                "first_preview_seconds": preview_seconds, "repeat_preview_seconds": repeat_preview_seconds,
                                "import_counts": import_counts, "through_preview_counts": dict(counts),
                                "stored_bytes_match_input": imported_sha == source_digests[source],
                                "decoded_preview_matches_input": True,
                                "duration_seconds": processor.probe_duration(preview.source_path)})
                    finally:
                        engine.dispose()
    print(json.dumps({"repo": str(args.repo.resolve()), "ffmpeg": command(["ffmpeg", "-version"]).splitlines()[0],
        "kind": "real SQL/blob/ffmpeg, no model/provider calls", "results": results}, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
