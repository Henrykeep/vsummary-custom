import asyncio
import contextlib
from dataclasses import replace
import io
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import Mock, patch

import httpx

from backend.video_summary.library.models import TranscriptSegmentDTO, VideoTranscriptDTO
from tools import probe_note_generation_stream as probe


SECRET = "synthetic-test-key-never-save"
REASONING = "独立推理只计数不能持久化"


def _transcript():
    return VideoTranscriptDTO("synthetic", "synthetic", "合成课程", 100, [
        TranscriptSegmentDTO(0, 20, " 首段概念与完整参数。 "),
        TranscriptSegmentDTO(75, 100, "最后独有的限制条件。"),
    ])


def _payload(**changes):
    data = {"title": "完整讲义", "sections": [{"title": "原理与限制", "blocks": [
        {"role": "explanation", "markdown_lines": ["解释完整参数，并保留最后的限制条件。"],
            "source_ids": ["source-1", "source-2"]},
    ]}], "excluded_sources": []}
    data.update(changes)
    return json.dumps(data, ensure_ascii=False)


def _chunk(content="", *, reasoning=None, finish=None):
    delta = {"content": content}
    if reasoning is not None:
        delta["reasoning_content"] = reasoning
    return {"choices": [{"index": 0, "delta": delta, "finish_reason": finish}]}


def _event(chunk):
    return ("data: " + json.dumps(chunk, ensure_ascii=False) + "\n\n").encode("utf-8")


class _Body(httpx.AsyncByteStream):
    def __init__(self, chunks, *, failure=None, wait=None, reached=None, done=True):
        self.chunks, self.failure, self.wait, self.reached, self.done = chunks, failure, wait, reached, done
        self.closed = False

    async def __aiter__(self):
        for chunk in self.chunks:
            await asyncio.sleep(0)
            yield _event(chunk)
        if self.reached is not None:
            self.reached.set()
        if self.wait is not None:
            await self.wait.wait()
        if self.failure is not None:
            raise self.failure
        if self.done:
            yield b"data: [DONE]\n\n"

    async def aclose(self):
        self.closed = True


class NoteStreamProbeTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.temporary_root = (probe.ROOT / ".cache" / "tmp").absolute()
        self.assertEqual(self.temporary_root.drive.casefold(), "d:")
        self.assertEqual(self.temporary_root.resolve(), self.temporary_root)
        self.temporary_root.mkdir(parents=True, exist_ok=True)
        self.output_directory = tempfile.TemporaryDirectory(dir=self.temporary_root, prefix="note-stream-test-")
        self.output_directory._finalizer.detach()
        self.addCleanup(self._cleanup_output_directory)
        self.output_patch = patch.object(probe, "OUTPUT_ROOT", Path(self.output_directory.name))
        self.output_patch.start()
        self.addCleanup(self.output_patch.stop)
        self.environment = patch.dict("os.environ", {probe.KEY_ENVIRONMENT_VARIABLE: SECRET})
        self.environment.start()
        self.addCleanup(self.environment.stop)
        self.requests = []
        self.clients = []
        self.client_options = []
        self.progress = []

    def _cleanup_output_directory(self):
        directory = Path(self.output_directory.name).absolute()
        self.assertEqual(self.temporary_root.resolve(), self.temporary_root)
        self.assertEqual(directory.resolve(), directory)
        self.assertEqual(directory.resolve().parent, self.temporary_root)
        self.output_directory.cleanup()

    def _factory(self, body, *, status=200):
        def handler(request):
            self.requests.append(request)
            return httpx.Response(status, stream=body, headers={"x-request-id": SECRET, "authorization": SECRET})

        def factory(**kwargs):
            self.client_options.append(kwargs)
            client = httpx.AsyncClient(transport=httpx.MockTransport(handler), **kwargs)
            self.clients.append(client)
            return client
        return factory

    async def _run(self, body, **kwargs):
        return await probe.run_probe(_transcript(), live=True, async_client_factory=self._factory(body),
            on_progress=self.progress.append, **kwargs)

    def _assert_failed(self, result, code):
        self.assertEqual(result.diagnostics["status"], "failed")
        self.assertEqual(result.diagnostics["error"]["code"], code)
        self.assertFalse((result.output_directory / "candidate.json").exists())
        self.assertFalse((result.output_directory / "candidate.md").exists())
        self.assertEqual(json.loads((result.output_directory / "diagnostics.json").read_text(encoding="utf-8")), result.diagnostics)
        self.assertEqual(result.output_directory.resolve().parent, probe.OUTPUT_ROOT.resolve())
        self._assert_private(result.output_directory)

    def _assert_private(self, directory):
        for path in directory.iterdir():
            text = path.read_text(encoding="utf-8")
            for private in (SECRET, REASONING, "raw-error-secret", "x-request-id", "authorization"):
                self.assertNotIn(private, text)

    async def test_success_progress_full_source_reasoning_separation_usage_and_single_call(self):
        content = _payload()
        chunks = [_chunk(reasoning=REASONING), _chunk(content[:80]), _chunk(content[80:], finish="stop"),
            {"choices": [], "usage": {"prompt_tokens": 123, "completion_tokens": 456, "total_tokens": 579,
                "completion_tokens_details": {"reasoning_tokens": 200, "unsafe": SECRET}, "unsafe": SECRET}}]
        body = _Body(chunks)
        result = await self._run(body)
        self.assertEqual(result.diagnostics["status"], "complete")
        self.assertEqual(len(self.requests), 1)
        self.assertEqual(result.diagnostics["transport_calls"], 1)
        request = self.requests[0]
        self.assertEqual(str(request.url), probe.ENDPOINT + "/chat/completions")
        sent = json.loads(request.content)
        self.assertEqual(sent["model"], probe.MODEL)
        self.assertTrue(sent["stream"])
        self.assertEqual(sent["reasoning_effort"], "high")
        self.assertNotIn("max_tokens", sent)
        self.assertTrue(sent["response_format"]["json_schema"]["strict"])
        for segment in _transcript().segments:
            self.assertIn(segment.text, sent["messages"][0]["content"])
        self.assertEqual(self.client_options[0]["timeout"].read, 300)
        self.assertFalse(self.client_options[0]["follow_redirects"])
        self.assertEqual(result.diagnostics["reasoning_characters"], len(REASONING))
        self.assertEqual(result.diagnostics["content_characters"], len(content))
        self.assertEqual(result.diagnostics["usage"]["completion_tokens_details"], {"reasoning_tokens": 200})
        self.assertEqual(result.diagnostics["usage"]["total_tokens"], 579)
        timing = [result.diagnostics[key] for key in ("header_open_seconds", "first_chunk_seconds", "first_reasoning_seconds", "first_content_seconds")]
        self.assertEqual(timing, sorted(timing))
        self.assertEqual(result.diagnostics["http_status"], 200)
        self.assertTrue(result.diagnostics["stream_completed"])
        self.assertEqual(result.diagnostics["finish_reason"], "stop")
        self.assertTrue(body.closed)
        self.assertTrue(all(client.is_closed for client in self.clients))
        self.assertEqual(json.loads((result.output_directory / "candidate.json").read_text(encoding="utf-8")), json.loads(content))
        self.assertIn("[1] [2]", (result.output_directory / "candidate.md").read_text(encoding="utf-8"))
        self.assertIn("headers_received", [event["event"] for event in self.progress])
        counts = [event["content_characters"] for event in self.progress]
        self.assertEqual(counts, sorted(counts))
        self._assert_private(result.output_directory)

    async def test_length_finish_does_not_publish_even_complete_json(self):
        result = await self._run(_Body([_chunk(_payload(), finish="length")]))
        self._assert_failed(result, "incomplete_finish_reason")
        self.assertEqual(result.diagnostics["finish_reason"], "length")
        self.assertEqual(len(self.requests), 1)

    async def test_done_without_finish_is_not_accepted(self):
        result = await self._run(_Body([_chunk(_payload())]))
        self._assert_failed(result, "missing_finish_reason")
        self.assertTrue(result.diagnostics["stream_completed"])

    async def test_premature_eof_without_terminal_is_not_accepted(self):
        result = await self._run(_Body([_chunk(_payload())], done=False))
        self._assert_failed(result, "stream_interrupted")
        self.assertFalse(result.diagnostics["stream_completed"])

    async def test_stop_followed_by_network_failure_never_publishes(self):
        result = await self._run(_Body([_chunk(_payload(), finish="stop")],
            failure=httpx.ReadError("raw-error-secret " + SECRET)))
        self._assert_failed(result, "stream_interrupted")
        self.assertEqual(result.diagnostics["finish_reason"], "stop")
        self.assertFalse(result.diagnostics["stream_completed"])
        self.assertEqual(len(self.requests), 1)

    async def test_read_timeout_preserves_safe_diagnostics_without_retry(self):
        result = await self._run(_Body([_chunk(reasoning=REASONING)], failure=httpx.ReadTimeout("raw-error-secret")))
        self._assert_failed(result, "timeout")
        self.assertEqual(len(self.requests), 1)
        self.assertEqual(result.diagnostics["reasoning_characters"], len(REASONING))
        self.assertTrue(all(client.is_closed for client in self.clients))

    async def test_wall_timeout_closes_stream_and_does_not_extend(self):
        body = _Body([_chunk(reasoning=REASONING)], wait=asyncio.Event())
        result = await self._run(body, timeout_seconds=0.05)
        self._assert_failed(result, "timeout")
        self.assertEqual(self.client_options[0]["timeout"].read, 0.05)
        self.assertLess(result.diagnostics["elapsed_seconds"], 1)
        self.assertTrue(body.closed)
        self.assertEqual(len(self.requests), 1)

    async def test_cancellation_saves_metadata_propagates_and_closes_without_candidate(self):
        reached = asyncio.Event()
        body = _Body([_chunk(_payload())], wait=asyncio.Event(), reached=reached)
        task = asyncio.create_task(self._run(body))
        await asyncio.wait_for(reached.wait(), timeout=1)
        task.cancel("raw-error-secret")
        with self.assertRaises(asyncio.CancelledError):
            await task
        directory = Path(self.progress[-1]["output_directory"])
        diagnostics = json.loads((directory / "diagnostics.json").read_text(encoding="utf-8"))
        self.assertEqual(diagnostics["status"], "cancelled")
        self.assertEqual(diagnostics["error"]["code"], "cancelled")
        self.assertFalse((directory / "candidate.md").exists())
        self.assertFalse((directory / "candidate.json").exists())
        self.assertTrue(body.closed)
        self.assertEqual(len(self.requests), 1)
        self._assert_private(directory)

    async def test_schema_and_rendering_guards_reject_output(self):
        bad_reference = json.loads(_payload())
        bad_reference["sections"][0]["blocks"][0]["source_ids"] = ["source-1"]
        malformed_markdown = json.loads(_payload())
        malformed_markdown["sections"][0]["blocks"][0]["markdown_lines"] = ["正文", "```python", "print(1)"]
        for content, code in (("{broken", "invalid_payload"), (_payload(sections=[]), "invalid_payload"),
                (json.dumps(bad_reference), "learning_note_coverage_missing"),
                (json.dumps(malformed_markdown), "learning_note_markdown_invalid")):
            with self.subTest(code=code):
                result = await self._run(_Body([_chunk(content, finish="stop")]))
                self._assert_failed(result, code)

    async def test_explicit_live_environment_key_and_timeout_are_required_before_call(self):
        factory = Mock()
        with self.assertRaises(probe.ProbeFailure) as caught:
            await probe.run_probe(_transcript(), async_client_factory=factory)
        self.assertEqual(caught.exception.code, "explicit_live_required")
        with patch.dict("os.environ", {probe.KEY_ENVIRONMENT_VARIABLE: ""}):
            with self.assertRaises(probe.ProbeFailure) as caught:
                await probe.run_probe(_transcript(), live=True, async_client_factory=factory)
            self.assertEqual(caught.exception.code, "test_key_required")
        for timeout in (0, -1, 301, float("inf"), float("nan")):
            with self.subTest(timeout=timeout), self.assertRaises(probe.ProbeFailure) as caught:
                await probe.run_probe(_transcript(), live=True, timeout_seconds=timeout, async_client_factory=factory)
            self.assertEqual(caught.exception.code, "invalid_timeout")
        factory.assert_not_called()
        with contextlib.redirect_stderr(io.StringIO()), self.assertRaises(SystemExit):
            probe.main(["--transcript", "does-not-exist.json"])

    async def test_source_manifest_covers_every_segment_and_trailing_whitespace(self):
        original = _transcript()
        modified = replace(original, segments=[*original.segments, TranscriptSegmentDTO(100, 100, " \n ")])
        results = []
        for transcript in (original, modified):
            body = _Body([_chunk(_payload(), finish="stop")])
            results.append(await probe.run_probe(transcript, live=True, async_client_factory=self._factory(body)))
        first, second = results
        self.assertEqual(first.diagnostics["status"], "complete")
        self.assertEqual(second.diagnostics["status"], "complete")
        self.assertEqual(first.diagnostics["source_segments"], 2)
        self.assertEqual(second.diagnostics["source_segments"], 3)
        self.assertEqual(second.diagnostics["source_characters"] - first.diagnostics["source_characters"], 3)
        self.assertRegex(first.diagnostics["full_source_sha256"], r"^[0-9a-f]{64}$")
        self.assertNotEqual(first.diagnostics["full_source_sha256"], second.diagnostics["full_source_sha256"])
        self.assertNotEqual(first.output_directory, second.output_directory)
        local_transcript = first.output_directory / "synthetic-input.json"
        local_transcript.write_text(json.dumps({"title": modified.title, "duration_seconds": modified.duration_seconds,
            "segments": [{"start_seconds": segment.start_seconds, "end_seconds": segment.end_seconds,
                "text": segment.text} for segment in modified.segments]}, ensure_ascii=False), encoding="utf-8")
        loaded = probe.load_transcript(local_transcript)
        self.assertEqual(loaded.segments, modified.segments)
        self.assertEqual(probe._source_manifest(loaded), probe._source_manifest(modified))
        for protected in (probe.ROOT / ".env", probe.ROOT / ".vsummary" / "production.json", probe.ROOT / "config" / "settings.json"):
            with self.subTest(protected=protected), self.assertRaises(probe.ProbeFailure) as caught:
                probe.load_transcript(protected)
            self.assertEqual(caught.exception.code, "transcript_file_required")
        for changed in (replace(original, title="不同标题"), replace(original, duration_seconds=101),
                replace(original, segments=[replace(original.segments[0], end_seconds=19), original.segments[1]]),
                replace(original, segments=[*original.segments[:-1], replace(original.segments[-1], text=original.segments[-1].text + " ")])):
            self.assertNotEqual(probe._source_manifest(original)["full_source_sha256"], probe._source_manifest(changed)["full_source_sha256"])
        self.assertEqual(len(self.requests), 2)

    async def test_http_error_saves_only_status_and_safe_type_with_one_request(self):
        body = _Body([], failure=None, done=False)
        result = await probe.run_probe(_transcript(), live=True,
            async_client_factory=self._factory(body, status=429), on_progress=self.progress.append)
        self._assert_failed(result, "http_error")
        self.assertEqual(result.diagnostics["http_status"], 429)
        self.assertIsNotNone(result.diagnostics["header_open_seconds"])
        self.assertIsNone(result.diagnostics["first_chunk_seconds"])
        self.assertEqual(len(self.requests), 1)
        self.assertTrue(all(client.is_closed for client in self.clients))


if __name__ == "__main__":
    unittest.main()
