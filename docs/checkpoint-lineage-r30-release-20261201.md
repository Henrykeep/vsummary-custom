# Checkpoint Lineage r30 Release

Released locally on 2026-12-01 Asia/Shanghai.

## Production

- Website and API: `http://127.0.0.1:4173`
- Backend mode: managed local MySQL; sources verified before startup
- API PID: `30224`
- Managed MySQL port: `62701`
- MySQL PID: `25452`
- MySQL launcher PID: `4256`
- Health: `ok`
- Active jobs after startup: `0`
- Frontend entry: `/assets/index-ButG_nBA.js`
- Schema revision: `0030_practice_issues`
- Tables checked: `48`
- Database row counts before/after restart: identical
- Pending outbox events after restart: `0`

## Generation Reliability

The generation path now:

- streams structured output and validates `stop`, JSON schema, citations, and
  business acceptance before publishing;
- keeps completed, non-degraded visual and text steps in job-scoped
  checkpoints;
- reuses predecessor checkpoints when a failed attempt is retried;
- runs one bounded backup request when a primary request has not produced
  content by the absolute 180-second soft deadline;
- gives a late valid primary response priority and cancels the unfinished
  backup;
- splits a stalled two-image visual request into per-image backup work;
- keeps old content when a candidate fails, truncates, is cancelled, is
  degraded, or fails validation;
- reports queue cancellation, interruption, and requeue as technical state
  instead of falsely telling the user that they cancelled the job.

External provider latency and HTTP 524 responses cannot be eliminated
locally. The implemented recovery path prevents them from publishing partial
content and avoids discarding successfully completed steps.

## Citation Rendering

The Markdown renderer now converts only declared numeric citation markers.
Unknown numeric markers stay plain text and are not rendered as broken links.
Code, math, links, image aliases, and declaration-protected spans are kept
unchanged.

## Existing Successful Handout Repair

The successful job `01M8PYXQ45F18PM9JNE39SR3KW` produced content version 4.
Its semantic review found several concrete issues, which were repaired
offline without another paid model call:

- removed the four undeclared markers `[220]` through `[223]`;
- corrected Internal RAM to `18 KB / 992 KB (1.76%)` and Internal Flash to
  `38 KB / 128 KB (29.93%)`;
- synchronized visual citation `167` with those readings;
- added the complete CMake source, include, library, and `m` link
  configuration;
- added the complete H750 UART receive call and corrected PB8/PB9 roles;
- added the 36-class post-processing implementation;
- replaced the ambiguous alignment note with `.text ALIGN(4) :` and
  `. = ALIGN(4);`;
- moved the generated input/output buffer screenshot before the UART call
  section;
- closed previously unresolved terminology without adding unsupported
  citations.

The stored handout now has 17,094 characters, 229 valid citation objects,
and 30 image markers. Content SHA-256:

`94e59d86fbdaab543483158b3fd6a76de175166fec6888acb40ab70264dc1628`

The earlier reviewed version remains in
`live-summary-before-write.json` for rollback. No model was called during the
repair or release.

## Verification

- Backend offline full regression: `1779/1779` passed.
- Generation-focused backend suite: `194/194` passed.
- Citation-focused frontend suite after deployment: `38/38` passed.
- Workspace UI boundary check: passed.
- Candidate and published Edge audits:
  - 229/229 declared citation IDs render as links;
  - zero `[220]` through `[223]` visible markers;
  - 30/30 screenshot requests return HTTP 200 and decode;
  - desktop 1440 and mobile 390 have no horizontal overflow;
  - zero page errors, console errors, API failures, external requests, or
    business-write attempts.
- Published DOM audit confirms the CMake, UART, and linker code blocks render,
  the corrected RAM/Flash values are visible, and the generated-buffer image
  precedes the UART section.
- The frontend publisher verified 119 files by HTTP bytes after the atomic
  index switch; all 1,036 prior hashed assets were retained for rollback.

## Backups and Evidence

- Post-repair private database backup:
  `D:\backups\vsummary\checkpoint-lineage-20261201-r30-postrepair`
- Release artifacts:
  `D:\event\vsummary\.cache\deploy\checkpoint-lineage-20261201-r30`
- Original repaired content snapshot:
  `live-summary-v4.json`
- Repaired content snapshot:
  `live-summary-repaired.json`
- Published browser audit:
  `frontend-published\validation-report.json`
- Published content/code audit:
  `frontend-published-content\validation-report.json`
