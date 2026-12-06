# Primary-summary HTTP 524 follow-up

The primary `SummaryPayload` request now uses the existing structured streaming
path. Direct summaries, combined chunk summaries, and batched final documents
all use `_complete_document`, so they receive the same transport change.
Prompts, input coverage, schemas, model, reasoning effort, temperature, output
policy, request-window validation, cancellation, and publication rules stay
the same. No retry count, timeout, or model cooldown was increased.

This follows the import/ASR/retry optimization in `5468f08`. That earlier change
does not address model response timeouts.

## Incident evidence

The reported job made three nonstreaming `SummaryPayload` requests, across
three durable attempts, and failed after about 718 seconds. Existing diagnostic
metadata identifies all three failures as schema-mode primary summaries using
`gpt-6-luna` with high reasoning effort:

| Request | Prompt bytes | Provider wait | Result |
| --- | ---: | ---: | --- |
| 1 | 362720 | 137.000 s | HTTP 524, Retry-After 120 s |
| 2 | 362710 | 126.188 s | HTTP 524, Retry-After 120 s |
| 3 | 362710 | 134.500 s | HTTP 524, Retry-After 120 s |

Each was physical attempt 1; no inner retry or schema-repair round occurred.
The 120-second Retry-After exceeds the gateway's 75-second intentional-backoff
budget, so that call fails. Transient failure feedback still starts the shared
model cooldown. The next durable attempts, after 15 and 30 seconds, waited
another 103.627 and 88.920 seconds for model admission. Provider execution time
is excluded from the backoff budget.

Fourteen visual streams completed concurrently. The last `understand_frames`
progress event therefore did not identify the failing request. No result was
published. The pinned cache held six visual groups with twelve images and a
transcript-enhancement checkpoint, but no successful summary checkpoint.
Logs showed no visual-group restoration and repeated batch starts. The reason
those groups were not reused remains unresolved; this change does not bypass
their validation or promise recovery of every completed group.

Only sanitized existing metadata was examined. No prompts, images, credentials,
provider URLs, or model output from the incident were exported or replayed.

## Why the gateway also changes

Testing the installed LiteLLM 1.74.0 / OpenAI 3.46.0 / httpx 0.28.1 route found
that LiteLLM's `CustomStreamWrapper` synthesizes `finish_reason="stop"` when
the underlying stream ends without a provider finish marker. Complete JSON
followed by EOF or `[DONE]` could therefore become a successful checkpoint.
An explicit stop followed by empty choice heartbeats could also exhaust that
wrapper before the underlying SDK finished reading its response. When content
and stop share an upstream chunk, LiteLLM removes that chunk's normalized finish
reason, allowing later content to appear before its synthesized terminal chunk.

For asynchronous structured requests only, the gateway recognizes an actual
loaded `CustomStreamWrapper` whose provider is `openai`. Before accepting its
normalized stop, it requires the wrapper's `received_finish_reason` to be
exactly `stop`; this field records the upstream choice rather than the EOF
fallback. Before terminal validation and admission-success accounting it also
requires the underlying OpenAI response to be closed by normal stream
exhaustion. The check occurs before cleanup closes it. Missing or ambiguous
evidence raises the existing `LLMStreamIncompleteError`.
The request records the first observed upstream stop, accepts content on that
same chunk, and rejects later answer, reasoning, or tool-call deltas. Usage-only
tails remain valid.

The gateway explicitly closes that wrapper's per-request SDK stream on
rejection or cancellation, without closing its shared client. Explicit
provider stop followed by either `[DONE]` or clean EOF remains valid; normal
usage tails remain supported. Length, filter, tool, and provider errors keep
their existing failure paths. Validation still happens before the request
limiter records success.

This compatibility guard depends on the tested LiteLLM/OpenAI wrapper
behavior. SDK upgrades must rerun the installed-route tests. It does not
inspect similarly named attributes on arbitrary injected streams, import
LiteLLM for those streams, replace the provider transport, or impose SDK
internals on the separate Mistral route. Synchronous and plain-text streams
are outside this change.

## Reproduction and verification

`tests/test_summary_structured_stream.py` uses the actual summarizer, gateway,
installed LiteLLM and OpenAI SDK. Only the HTTP boundary is replaced with
`httpx.MockTransport`; socket connections are forbidden. It uses synthetic
credentials and the installed LiteLLM tokenizer cache without downloading.
Wire bodies split SSE events across UTF-8 boundaries, carry separate reasoning
and content, and exercise actual SDK model objects and exception conversion.

Red observations before the corresponding edits:

- Without the summarizer's stream opt-in, the timeout regression failed with
  the real SDK's HTTP 524 error. The same complete request with streaming
  succeeds in the timely-SSE fixture.
- With only the stream opt-in, both missing-stop cases were incorrectly
  accepted and checkpointed; the second invocation reused that false success.
  The unread-tail case also succeeded and leaked its response. The gateway
  guard makes all three fail before checkpoint/admission success and closes
  their response streams.
- With the earlier guard but no upstream-stop boundary tracking, the SDK accepted
  valid JSON completed by a later content chunk after a coalesced stop, then
  cached it. The added regression rejects that case and subsequent reasoning or
  tool-call deltas before admission success, without leaking the response.

The tests check full request equality except `stream`/`stream_options`, exact
payload content and fractional timestamps, reasoning exclusion, one usage
record, and zero-call successful checkpoint reuse. They also cover direct,
combined, and batched documents; late batch failure; 524/401/429 with one
physical attempt each; missing stop; length/filter/tool/error termination;
empty/heartbeat/reasoning-only streams; content after a coalesced stop;
interrupted reads; schema repair and
format negotiation; pre-send request budgets; and deterministic cancellation.
Failed or incomplete results never write the summary checkpoint. Existing
generation/publication and note/card/mindmap regressions cover adjacent callers.

From the isolated worktree, reusing the installed D: runtime and pytest:

```powershell
$env:PYTHONPATH = 'src;D:\cache\pytest311'
$env:PYTHONDONTWRITEBYTECODE = '1'
$env:TEMP = 'D:\event\vsummary\.cache\deploy\import-processing-20261206\tmp'
$env:TMP = $env:TEMP
D:\event\vsummary\runtime\python.exe -B -m pytest -q --tb=short --disable-warnings tests/test_summary_structured_stream.py tests/test_summary_context_budget.py tests/test_structured_stream_output.py tests/test_structured_request_budget.py tests/test_mistral_transport.py tests/test_generation_checkpoints.py tests/test_job_retry.py tests/test_llm_retry_policy.py tests/test_local_llm_gateway_admission.py tests/test_llm_stream_lifecycle.py tests/test_note_structured_stream_integration.py tests/test_mindmap_structured_stream.py tests/test_knowledge_cards_stream_checkpoints.py tests/test_ai_summary_publish_workflow.py tests/test_ai_summary_pipeline_and_resume.py -o cache_dir=D:/event/vsummary/.cache/deploy/import-processing-20261206/pytest-cache
```

The original focused baseline was 145 tests and 192 subtests passing. The
expanded command above passed 235 tests and 255 subtests in 25.71 seconds,
including 17 installed-route tests. `git diff --check` also passed.
Existing SDK deprecation/serialization warnings are visible in the warning
count; `--disable-warnings` only omits their repeated summary from the terminal.

## Limits

Streaming keeps a response active only when the upstream provider sends timely
chunks. A silent or failing provider can still return HTTP 524. The offline
fixtures prove request and failure behavior, not real provider speed, semantic
quality, or an availability guarantee. No paid provider request was made.

Existing streaming budgets remain 180 seconds to the first signal, 360 seconds
from reasoning to content, and 600 seconds per admitted attempt. Queue waits,
transport retries, format negotiation, validation repairs, multiple documents,
and durable job attempts are distinct; these are not a whole-job deadline.
Long-input text-chunk summaries and transcript enhancement retain their prior
nonstreaming paths.

Changing the summarizer file naturally changes its existing implementation
fingerprint, invalidating older successful summary checkpoints. The incident
had none. Current user checkpoints are neither edited nor deleted, and no
identity checks are weakened. Deployment needs a normal idle restart, with no
database migration or frontend build for this patch.
