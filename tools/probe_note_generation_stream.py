"""One explicitly authorized streaming diagnostic; never changes production settings."""

from __future__ import annotations

import argparse
import asyncio
from dataclasses import dataclass
from datetime import datetime, timezone
import hashlib
import json
import math
import os
from pathlib import Path
import sys
import time
import uuid

import httpx
from pydantic import ValidationError


ROOT = Path(__file__).resolve().parents[1]
OUTPUT_ROOT = Path("D:/event/vsummary/.cache/quality-tests")
ENDPOINT = "https://api.mistral.ai/v1"
MODEL = "deepseek-v4-1-flash-1017"
KEY_ENVIRONMENT_VARIABLE = "COOKIE_PROVIDER_TEST_KEY"
MAX_TIMEOUT_SECONDS = 300.0
sys.dont_write_bytecode = True
if str(ROOT / "src") not in sys.path:
    sys.path.insert(0, str(ROOT / "src"))

from backend.core.errors import UserVisibleError
from backend.shared.llm.mistral_transport import MistralHTTPError, MistralHTTPTransport
from backend.video_summary.infrastructure.llm.sectioned_note_generator import (
    SectionedLearningNotePayload, learning_sources, render_sectioned_note, sectioned_note_request,
)
from backend.video_summary.library.models import TranscriptSegmentDTO, VideoTranscriptDTO


class ProbeFailure(RuntimeError):
    def __init__(self, code: str):
        self.code = code
        super().__init__(code)


@dataclass(frozen=True)
class ProbeResult:
    output_directory: Path
    diagnostics: dict


def _new_output_directory() -> Path:
    expected = OUTPUT_ROOT.absolute()
    if expected.drive.casefold() != "d:" or expected.resolve() != expected:
        raise ProbeFailure("unsafe_output_directory")
    expected.mkdir(parents=True, exist_ok=True)
    directory = expected / ("note-stream-" + datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S") + "-" + uuid.uuid4().hex)
    directory.mkdir(exist_ok=False)
    if directory.resolve().parent != expected:
        raise ProbeFailure("unsafe_output_directory")
    return directory


def _write_diagnostics(directory: Path, diagnostics: dict) -> None:
    temporary = directory / ".diagnostics.tmp"
    temporary.write_text(json.dumps(diagnostics, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    temporary.replace(directory / "diagnostics.json")


def _safe_usage(value) -> dict:
    if not isinstance(value, dict):
        return {}
    result = {}
    for key in ("prompt_tokens", "completion_tokens", "total_tokens"):
        amount = value.get(key)
        if isinstance(amount, int) and not isinstance(amount, bool) and amount >= 0:
            result[key] = amount
    for key, allowed in {
        "prompt_tokens_details": ("cached_tokens", "audio_tokens"),
        "completion_tokens_details": ("reasoning_tokens", "audio_tokens", "accepted_prediction_tokens", "rejected_prediction_tokens"),
    }.items():
        details = value.get(key)
        if isinstance(details, dict):
            safe = {name: details[name] for name in allowed if isinstance(details.get(name), int)
                and not isinstance(details[name], bool) and details[name] >= 0}
            if safe:
                result[key] = safe
    return result


def _source_manifest(transcript: VideoTranscriptDTO) -> dict:
    material = {"title": transcript.title, "duration_seconds": transcript.duration_seconds,
        "segments": [{"start_seconds": segment.start_seconds, "end_seconds": segment.end_seconds,
            "text": segment.text} for segment in transcript.segments]}
    serialized = json.dumps(material, ensure_ascii=False, sort_keys=True, separators=(",", ":"), allow_nan=False)
    return {"source_segments": len(transcript.segments),
        "source_characters": sum(len(segment.text) for segment in transcript.segments),
        "full_source_sha256": hashlib.sha256(serialized.encode("utf-8")).hexdigest()}


def _error_metadata(error: BaseException) -> dict:
    if isinstance(error, ProbeFailure):
        code = error.code
    elif isinstance(error, asyncio.CancelledError):
        code = "cancelled"
    elif isinstance(error, (TimeoutError, httpx.TimeoutException)):
        code = "timeout"
    elif isinstance(error, MistralHTTPError):
        code = "http_error"
    elif isinstance(error, (ConnectionError, httpx.TransportError)):
        code = "stream_interrupted"
    elif isinstance(error, (ValidationError, json.JSONDecodeError)):
        code = "invalid_payload"
    elif isinstance(error, UserVisibleError):
        code = error.code if error.code in {"learning_note_source_invalid", "learning_note_coverage_missing",
            "learning_note_markdown_invalid", "transcript_required"} else "render_validation_failed"
    elif isinstance(error, OSError):
        code = "file_io_error"
    else:
        code = "probe_error"
    return {"code": code, "type": type(error).__name__}


async def run_probe(transcript: VideoTranscriptDTO, *, live: bool = False,
                    timeout_seconds: float = MAX_TIMEOUT_SECONDS, transport_factory=MistralHTTPTransport,
                    async_client_factory=httpx.AsyncClient, on_progress=None) -> ProbeResult:
    if not live:
        raise ProbeFailure("explicit_live_required")
    api_key = os.environ.get(KEY_ENVIRONMENT_VARIABLE, "").strip()
    if not api_key:
        raise ProbeFailure("test_key_required")
    if not math.isfinite(timeout_seconds) or not 0 < timeout_seconds <= MAX_TIMEOUT_SECONDS:
        raise ProbeFailure("invalid_timeout")
    directory = _new_output_directory()
    started = time.monotonic()
    diagnostics = {
        "format_version": 1, "output_directory": str(directory), "endpoint": ENDPOINT, "model": MODEL,
        "reasoning_effort": "high", "timeout_seconds": timeout_seconds, "status": "running",
        "transport_calls": 0, "http_status": None, "header_open_seconds": None, "first_chunk_seconds": None,
        "first_reasoning_seconds": None, "first_content_seconds": None, "chunk_count": 0,
        "reasoning_characters": 0, "content_characters": 0, "usage": {}, "finish_reason": None,
        "stream_completed": False, "elapsed_seconds": 0.0, "error": None,
    }
    last_saved = started

    def publish(event):
        nonlocal last_saved
        last_saved = time.monotonic()
        diagnostics["elapsed_seconds"] = round(last_saved - started, 6)
        diagnostics["event"] = event
        _write_diagnostics(directory, diagnostics)
        if on_progress is not None:
            on_progress(json.loads(json.dumps(diagnostics)))

    async def received_headers(response):
        diagnostics["http_status"] = response.status_code
        diagnostics["header_open_seconds"] = round(time.monotonic() - started, 6)
        publish("headers_received")

    def client_factory(**kwargs):
        return async_client_factory(event_hooks={"response": [received_headers]}, **kwargs)

    candidate_paths = (directory / "candidate.json", directory / "candidate.md")
    created_candidates = []
    publish("started")
    try:
        async with asyncio.timeout(timeout_seconds):
            sources = learning_sources(transcript)
            messages = sectioned_note_request(transcript, sources)
            diagnostics["source_count"] = len(sources)
            diagnostics.update(_source_manifest(transcript))
            transport = transport_factory(async_client_factory=client_factory)
            stream = None
            content_parts = []
            try:
                diagnostics["transport_calls"] = 1
                publish("request_started")
                stream = await transport.acompletion(model=MODEL, api_key=api_key, messages=messages,
                    reasoning_effort="high", temperature=0.2, stream=True,
                    response_format=SectionedLearningNotePayload,
                    timeout=httpx.Timeout(timeout_seconds, connect=min(timeout_seconds, 15),
                        write=min(timeout_seconds, 30), pool=min(timeout_seconds, 15)))
                async for chunk in stream:
                    now = round(time.monotonic() - started, 6)
                    changed = diagnostics["first_chunk_seconds"] is None
                    if changed:
                        diagnostics["first_chunk_seconds"] = now
                    diagnostics["chunk_count"] += 1
                    if not isinstance(chunk, dict) or not isinstance(chunk.get("choices"), list):
                        raise ProbeFailure("invalid_stream_chunk")
                    diagnostics["usage"].update(_safe_usage(chunk.get("usage")))
                    choices = chunk["choices"]
                    if len(choices) > 1:
                        raise ProbeFailure("unexpected_choices")
                    for choice in choices:
                        if not isinstance(choice, dict) or choice.get("index", 0) != 0:
                            raise ProbeFailure("unexpected_choices")
                        delta = choice.get("delta")
                        if not isinstance(delta, dict):
                            raise ProbeFailure("invalid_stream_delta")
                        reasoning = delta.get("reasoning_content") or ""
                        content = delta.get("content") or ""
                        if not isinstance(reasoning, str) or not isinstance(content, str):
                            raise ProbeFailure("invalid_stream_delta")
                        if reasoning:
                            if diagnostics["first_reasoning_seconds"] is None:
                                diagnostics["first_reasoning_seconds"] = now
                                changed = True
                            diagnostics["reasoning_characters"] += len(reasoning)
                        if content:
                            if diagnostics["first_content_seconds"] is None:
                                diagnostics["first_content_seconds"] = now
                                changed = True
                            diagnostics["content_characters"] += len(content)
                            content_parts.append(content)
                        finish = choice.get("finish_reason")
                        if finish is not None:
                            safe_finish = finish if finish in {"stop", "length", "tool_calls", "content_filter", "function_call"} else "unknown"
                            if diagnostics["finish_reason"] not in (None, safe_finish):
                                raise ProbeFailure("conflicting_finish_reason")
                            diagnostics["finish_reason"] = safe_finish
                            changed = True
                    if changed or time.monotonic() - last_saved >= 1:
                        publish("stream_progress")
                diagnostics["stream_completed"] = True
                publish("stream_completed")
            finally:
                if stream is not None:
                    await stream.aclose()
            if diagnostics["finish_reason"] != "stop":
                raise ProbeFailure("missing_finish_reason" if diagnostics["finish_reason"] is None else "incomplete_finish_reason")
            payload = SectionedLearningNotePayload.model_validate_json("".join(content_parts))
            note = render_sectioned_note(payload, transcript, sources)
            await asyncio.sleep(0)
            if time.monotonic() - started >= timeout_seconds:
                raise TimeoutError()
            with candidate_paths[0].open("x", encoding="utf-8") as candidate:
                created_candidates.append(candidate_paths[0])
                candidate.write(payload.model_dump_json(indent=2) + "\n")
            with candidate_paths[1].open("x", encoding="utf-8") as candidate:
                created_candidates.append(candidate_paths[1])
                candidate.write(note.content + "\n")
            await asyncio.sleep(0)
            if time.monotonic() - started >= timeout_seconds:
                raise TimeoutError()
            diagnostics["status"] = "complete"
            publish("complete")
    except BaseException as error:
        for path in created_candidates:
            if path.parent.resolve() == directory.resolve():
                path.unlink(missing_ok=True)
        diagnostics["status"] = "cancelled" if isinstance(error, (asyncio.CancelledError, KeyboardInterrupt)) else "failed"
        diagnostics["error"] = _error_metadata(error)
        publish(diagnostics["status"])
        if isinstance(error, (asyncio.CancelledError, KeyboardInterrupt, SystemExit)):
            raise
    return ProbeResult(directory, diagnostics)


def load_transcript(path: Path) -> VideoTranscriptDTO:
    resolved = path.resolve()
    protected = (ROOT / ".vsummary", ROOT / "config")
    if resolved.suffix.casefold() != ".json" or any(resolved.is_relative_to(root.resolve()) for root in protected):
        raise ProbeFailure("transcript_file_required")
    data = json.loads(resolved.read_text(encoding="utf-8-sig"))
    if not isinstance(data, dict) or not isinstance(data.get("title"), str) or not isinstance(data.get("segments"), list):
        raise ProbeFailure("invalid_transcript")
    duration = data.get("duration_seconds")
    if duration is not None and (isinstance(duration, bool) or not isinstance(duration, (int, float))
            or not math.isfinite(duration) or duration < 0):
        raise ProbeFailure("invalid_transcript")
    segments = []
    for segment in data["segments"]:
        if not isinstance(segment, dict) or not isinstance(segment.get("text"), str):
            raise ProbeFailure("invalid_transcript")
        for key in ("start_seconds", "end_seconds"):
            if isinstance(segment.get(key), bool) or not isinstance(segment.get(key), (int, float)):
                raise ProbeFailure("invalid_transcript")
        segments.append(TranscriptSegmentDTO(segment["start_seconds"], segment["end_seconds"], segment["text"]))
    transcript = VideoTranscriptDTO("quality-audit", "note-stream-probe", data["title"], duration, segments)
    learning_sources(transcript)
    return transcript


def main(argv=None) -> int:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--live", action="store_true", help="Authorize exactly one potentially billed provider call.")
    parser.add_argument("--transcript", type=Path, required=True, help="Explicit local full transcript JSON, never production settings.")
    parser.add_argument("--timeout-seconds", type=float, default=MAX_TIMEOUT_SECONDS, help="Wall/read timeout, at most 300 seconds.")
    arguments = parser.parse_args(argv)
    if not arguments.live:
        parser.error("--live is required; no request was sent")
    try:
        if not os.environ.get(KEY_ENVIRONMENT_VARIABLE, "").strip():
            raise ProbeFailure("test_key_required")
        transcript = load_transcript(arguments.transcript)
        result = asyncio.run(run_probe(transcript, live=True, timeout_seconds=arguments.timeout_seconds,
            on_progress=lambda event: print(json.dumps(event, ensure_ascii=False), flush=True)))
        return 0 if result.diagnostics["status"] == "complete" else 1
    except KeyboardInterrupt:
        print(json.dumps({"status": "cancelled", "error": {"code": "cancelled", "type": "KeyboardInterrupt"}}), flush=True)
        return 130
    except Exception as error:
        print(json.dumps({"status": "failed", "error": _error_metadata(error)}), flush=True)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
