import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { createPracticeIssueApi } from "@workspace/workspace/model/practiceIssueApi";
import { comparePracticeIssuePositions, normalizePracticeIssueInboxItem, normalizePracticeIssueInboxPage,
  normalizePracticeIssueInboxQuery, practiceIssueNavigation, practiceIssueTimestamp } from "@workspace/workspace/model/practiceIssueInbox";

const workspaceRoot = path.resolve(process.cwd(), "../..");
const owner = { workspace_id: "workspace-1", actor_id: "student-1" };
const summaryKeys = ["id", "set_id", "question_id", "attempt_id", "series_id", "video_id", "source_version", "target", "state", "version", "reason",
  "created_at", "updated_at", "resolution_authority", "reference_visible", "navigation_status", "answer_status",
  "series_title", "video_title", "practice_title", "question_excerpt", "question_type", "question_number"];
const envelopeKeys = ["scope", "items", "limit", "has_more", "next_cursor"];
const backendReplaySource = String.raw`
import hashlib
import json
from datetime import timedelta
from pathlib import Path
from unittest.mock import patch
from backend.core.context import WorkspaceContext
from backend.video_summary.infrastructure.persistence.models import Series, Video
from backend.video_summary.practice.issue_contracts import PracticeIssueCollectionQuery
from tests import test_practice_issue_collection as fixtures

def blocked_network(*arguments, **keywords):
    raise AssertionError("Contract replay cannot use network HTTP transports.")

fixture = fixtures.PracticeIssueCollectionApiTests("test_default_empty_and_safe_original_navigation_response")
fixture.setUp()
scenarios = []
errors = []
try:
    fixture._add_course()
    questions = [{"id": fixture.identifier(), "type": "short_answer", "prompt": "原始历史题目。"} for _ in range(25)]
    original_prompt = "😀" * 261
    questions[24]["prompt"] = original_prompt
    original = fixture._seed_practice(questions=questions, title="😀" * 512, source_version=2)
    queued_attempt = fixture._seed_attempt(original, status="queued")
    unicode_issue = fixture._seed_issue(original, question_index=24, created_at=fixtures.RECORD_TIME + timedelta(microseconds=3))
    queued_issue = fixture._seed_issue(original, question_index=24, attempt_id=queued_attempt["id"], reference_visible=False,
        created_at=fixtures.RECORD_TIME + timedelta(microseconds=2))
    regular = fixture._seed_practice(questions=[{"id": fixture.identifier(), "type": "single_choice", "prompt": "  原始\n\t题面   依据。  "}], source_version=7)
    newest_issue = fixture._seed_issue(regular, created_at=fixtures.RECORD_TIME + timedelta(microseconds=1))
    precise = fixture._seed_practice(questions=[{"id": fixture.identifier(), "type": "multiple_choice", "prompt": "核对两个课程依据。"}])
    micro_issues = [fixture._seed_issue(precise, created_at=fixtures.RECORD_TIME - timedelta(microseconds=number)) for number in range(3)]
    finished = fixture._seed_attempt(regular)
    confirmed = fixture._seed_issue(regular, attempt_id=finished["id"], target="reference", state="confirmed",
        created_at=fixtures.RECORD_TIME - timedelta(seconds=1))
    dismissed = fixture._seed_issue(regular, attempt_id=finished["id"], target="grading", state="dismissed",
        created_at=fixtures.RECORD_TIME - timedelta(seconds=2))
    other_course = fixture._seed_practice(series_id="series-2", video_id="video-2")
    other_issue = fixture._seed_issue(other_course, created_at=fixtures.RECORD_TIME - timedelta(seconds=3))
    with fixture.sessions.begin() as session:
        session.get(Series, "series-1").title = "😀" * 512
        video = session.get(Video, "video-1")
        video.title = "😀" * 1024
        video.content_version = 7

    def capture(name, **changes):
        query = PracticeIssueCollectionQuery(expected_workspace_id=fixture.context.workspace_id,
            expected_actor_id=fixture.context.actor_id, **changes)
        before = fixture._all_counts()
        with fixture._read_statements() as statements:
            response = fixture._list(**changes)
        if response.status_code != 200:
            raise AssertionError((name, response.status_code, response.text))
        if fixture._all_counts() != before or any(not statement.lstrip().upper().startswith("SELECT") for statement in statements):
            raise AssertionError("Collection replay must remain read-only.")
        value = {"name": name, "query": query.model_dump(mode="json", exclude_none=True),
            "response": response.json(), "select_count": len(statements)}
        scenarios.append(value)
        return value

    with patch("httpx.HTTPTransport.handle_request", side_effect=blocked_network), patch("httpx.AsyncHTTPTransport.handle_async_request", side_effect=blocked_network):
        first = capture("all-first", state="all", limit=2)
        second = capture("all-second", state="all", limit=2, cursor=first["response"]["next_cursor"])
        capture("all-last", state="all", limit=50, cursor=second["response"]["next_cursor"])
        capture("pending", limit=50)
        capture("confirmed", state="confirmed", limit=50)
        capture("dismissed", state="dismissed", limit=50)
        capture("series-target-date", state="all", series_id="series-1", target="question", limit=50,
            created_from="2026-11-20T08:00:00.123455Z", created_to="2026-11-20T08:00:00.123456+00:00")
        capture("series-2", state="all", series_id="series-2", limit=50)
        capture("empty", created_from="2026-12-01T00:00:00Z")
        for name, changes in (("cursor-invalid", {"cursor": "tampered"}), ("scope-changed", {"expected_actor_id": "other-student"})):
            with fixture._read_statements() as statements:
                response = fixture._list(**changes)
            errors.append({"name": name, "status": response.status_code, "body": response.json(), "select_count": len(statements)})

        unicode_actor = "😀" * 128
        fixture.context = WorkspaceContext("workspace-1", unicode_actor, "unicode-owner")
        actor_practice = fixture._seed_practice(actor_id=unicode_actor)
        fixture._seed_issue(actor_practice)
        capture("unicode-actor-owner")
        unicode_workspace, unicode_series, unicode_video = "😀" * 26, "📚" * 26, "📹" * 26
        fixture._add_course(workspace_id=unicode_workspace, series_id=unicode_series, video_id=unicode_video)
        fixture.issue_services[unicode_workspace].repository.collection_cursor = fixture.codec
        fixture.context = WorkspaceContext(unicode_workspace, "student-1", "unicode-navigation-identities")
        identity_practice = fixture._seed_practice(workspace_id=unicode_workspace, series_id=unicode_series, video_id=unicode_video)
        fixture._seed_issue(identity_practice)
        capture("unicode-navigation-identities", series_id=unicode_series)

    calls = {"generate": fixture.generator.generate.await_count, "grade": fixture.generator.grade.await_count}
    if calls != {"generate": 0, "grade": 0}:
        raise AssertionError("Contract replay cannot invoke a model.")
    root = Path.cwd()
    source_paths = ["src/backend/video_summary/infrastructure/persistence/practice_issue_repository.py",
        "src/backend/video_summary/practice/issue_contracts.py", "src/backend/video_summary/practice/issue_collection_cursor.py",
        "src/backend/api/routes/practice_issues.py"]
    artifact = {"metadata": {"method": "Current FastAPI TestClient GET /api/practice/issues using the real SqlPracticeIssueRepository.list_collection/_summary and synthetic SQLite records",
            "generator": "Embedded backendReplaySource in tests/frontend/workspace-practice-inbox-contract.test.js",
            "python_arguments": ["runtime/python.exe", "-B", "-X", "utf8", "-c", "backendReplaySource"],
            "database_url": str(fixture.engine.url), "network_guard": "Both httpx network transports blocked; TestClient transport only",
            "model_calls": calls, "formatter_sha256": {name: hashlib.sha256((root / name).read_bytes()).hexdigest() for name in source_paths}},
        "original": {"unicode_issue_id": unicode_issue["id"], "queued_issue_id": queued_issue["id"], "queued_attempt_id": queued_attempt["id"],
            "unicode_prompt": original_prompt, "original_set_id": original["id"], "source_version": 2, "current_video_version": 7,
            "question_number": 25, "newest_issue_id": newest_issue["id"], "micro_issue_ids": [item["id"] for item in micro_issues],
            "confirmed_issue_id": confirmed["id"], "dismissed_issue_id": dismissed["id"], "other_course_issue_id": other_issue["id"]},
        "scenarios": scenarios, "errors": errors}
    print(json.dumps(artifact, ensure_ascii=False, sort_keys=True, separators=(",", ":")))
finally:
    fixture.doCleanups()
`;

let replay;

function scenario(name) {
  const value = replay.scenarios.find(entry => entry.name === name);
  if (!value) throw new Error(`Missing real backend replay scenario: ${name}`);
  return value;
}

function backendError(name) {
  const value = replay.errors.find(entry => entry.name === name);
  return Object.assign(new Error(value.body.detail.message), { status: value.status, code: value.body.detail.code, detail: structuredClone(value.body.detail) });
}

function item(id) {
  return scenario("pending").response.items.find(value => value.id === id);
}

beforeAll(() => {
  const environment = { ...process.env };
  for (const name of Object.keys(environment)) if (name.startsWith("VSUMMARY_") || ["DATABASE_URL", "DB_URL"].includes(name)) delete environment[name];
  const temporary = path.join(workspaceRoot, ".cache", "tmp");
  Object.assign(environment, { TEMP: temporary, TMP: temporary, TMPDIR: temporary, PYTHONPATH: path.join(workspaceRoot, "src"),
    PYTHONDONTWRITEBYTECODE: "1", NPM_CONFIG_CACHE: "D:\\cache\\npm", NODE_DISABLE_COMPILE_CACHE: "1",
    VSUMMARY_DATA: path.join(workspaceRoot, ".cache", "quality-tests", "cookie-practice-inbox-20261122-v1", "contract", "unused-data") });
  const stdout = execFileSync(path.join(workspaceRoot, "runtime", "python.exe"), ["-B", "-X", "utf8", "-c", backendReplaySource],
    { cwd: workspaceRoot, env: environment, encoding: "utf8", windowsHide: true, timeout: 60000, maxBuffer: 4 * 1024 * 1024 });
  replay = JSON.parse(stdout);
  const frontendHashes = Object.fromEntries(["practiceIssueInbox.js", "practiceIssueApi.js", "practiceIssues.js"].map(name => [name,
    createHash("sha256").update(readFileSync(path.join(workspaceRoot, "src/frontend/packages/workspace-ui/src/workspace/model", name))).digest("hex")]));
  console.info("BACKEND_CONTRACT_REPLAY", JSON.stringify({ ...replay.metadata,
    payload_sha256: createHash("sha256").update(stdout).digest("hex"), frontend_sha256: frontendHashes, scenarios: replay.scenarios.length }));
}, 60000);

describe("real SQLite backend to frontend practice issue inbox contract", () => {
  it("uses real formatter output, no persistent database, no model calls, and only SELECT reads", () => {
    expect(replay.metadata.database_url).toBe("sqlite://");
    expect(replay.metadata.model_calls).toEqual({ generate: 0, grade: 0 });
    expect(replay.metadata.method).toContain("SqlPracticeIssueRepository.list_collection/_summary");
    expect(Object.values(replay.metadata.formatter_sha256).every(value => /^[a-f0-9]{64}$/.test(value))).toBe(true);
    expect(replay.scenarios.every(value => [1, 3, 4].includes(value.select_count))).toBe(true);
    expect(replay.errors.every(value => value.select_count === 0)).toBe(true);
  });

  it.each(["all-first", "all-second", "all-last", "pending", "confirmed", "dismissed", "series-target-date", "series-2", "empty",
    "unicode-actor-owner", "unicode-navigation-identities"])("normalizes the native backend %s page without modifying its records", name => {
    const value = scenario(name);
    const before = structuredClone(value);
    const normalized = normalizePracticeIssueInboxPage(value.response, value.query);
    expect(normalized).toEqual(value.response);
    expect(value).toEqual(before);
    expect(Object.keys(normalized).sort()).toEqual([...envelopeKeys].sort());
    for (const entry of normalized.items) expect(Object.keys(entry).sort()).toEqual([...summaryKeys].sort());
  });

  it("does not introduce totals, offsets, snapshots, events, references, answers, or results", () => {
    for (const value of replay.scenarios) {
      const serialized = JSON.stringify(value.response);
      for (const hidden of ["COLLECTION_PRIVATE_REFERENCE_RUBRIC_SOURCE_ANSWER_RESULT", '"total"', '"offset"', '"snapshot"', '"events"',
        '"answers"', '"result"', '"source_snapshot"', '"reference_answer"', '"correct_option_ids"', '"rubric"']) expect(serialized).not.toContain(hidden);
    }
  });

  it("keeps the historical source and exact null or queued original attempt rather than the latest record", () => {
    const original = normalizePracticeIssueInboxItem(item(replay.original.unicode_issue_id), owner);
    const queued = normalizePracticeIssueInboxItem(item(replay.original.queued_issue_id), owner);
    expect(replay.original.current_video_version).toBe(7);
    expect(original.source_version).toBe(2);
    expect(original.set_id).toBe(replay.original.original_set_id);
    expect(original.attempt_id).toBeNull();
    expect(queued.attempt_id).toBe(replay.original.queued_attempt_id);
    expect(queued.reference_visible).toBe(false);
    expect(original.question_number).toBe(25);
    for (const entry of [original, queued]) {
      const navigation = practiceIssueNavigation(entry, owner);
      expect(navigation.practiceEntry).toMatchObject({ strict: true, mode: "history", scope: owner, setId: entry.set_id,
        questionId: entry.question_id, attemptId: entry.attempt_id, sourceVersion: 2, issueId: entry.id });
    }
  });

  it("uses Unicode codepoints for real database title limits and the 240-character preview including ellipsis", () => {
    const original = item(replay.original.unicode_issue_id);
    expect(Array.from(original.series_title)).toHaveLength(512);
    expect(Array.from(original.video_title)).toHaveLength(1024);
    expect(Array.from(original.practice_title)).toHaveLength(512);
    expect(original.series_title.length).toBe(1024);
    expect(Array.from(replay.original.unicode_prompt)).toHaveLength(261);
    expect(original.question_excerpt).toBe(Array.from(replay.original.unicode_prompt).slice(0, 239).join("") + "…");
    expect(Array.from(original.question_excerpt)).toHaveLength(240);
    expect(normalizePracticeIssueInboxItem(original, owner).question_excerpt).toBe(original.question_excerpt);
    expect(item(replay.original.newest_issue_id).question_excerpt).toBe("原始 题面 依据。");
  });

  it("sorts microseconds lexically instead of rounding them through JavaScript milliseconds", () => {
    const entries = replay.original.micro_issue_ids.map(identifier => item(identifier));
    expect(new Set(entries.map(entry => Date.parse(entry.created_at))).size).toBe(1);
    expect(comparePracticeIssuePositions(entries[0], entries[1])).toBe(-1);
    expect(comparePracticeIssuePositions(entries[1], entries[2])).toBe(-1);
    expect(practiceIssueTimestamp(entries[0].created_at)).toBe("2026-11-20T08:00:00.123456Z");
    expect(practiceIssueTimestamp(entries[1].created_at)).toBe("2026-11-20T08:00:00.123455Z");
    expect(scenario("series-target-date").response.items.map(entry => entry.id)).toEqual([entries[1].id]);
  });

  it("joins native pages with a legal limit change without losing or duplicating records", () => {
    const pages = ["all-first", "all-second", "all-last"].map(name => scenario(name));
    expect(pages[0].response.limit).toBe(2);
    expect(pages[2].response.limit).toBe(50);
    expect(pages[1].query.cursor).toBe(pages[0].response.next_cursor);
    expect(pages[2].query.cursor).toBe(pages[1].response.next_cursor);
    const entries = pages.flatMap(value => normalizePracticeIssueInboxPage(value.response, value.query).items);
    expect(new Set(entries.map(entry => entry.id)).size).toBe(entries.length);
    expect(entries).toEqual([...entries].sort(comparePracticeIssuePositions));
    expect(pages[2].response.next_cursor).toBeNull();
  });

  it("only omitted or undefined state and limit use defaults", () => {
    const minimal = { expected_workspace_id: owner.workspace_id, expected_actor_id: owner.actor_id };
    expect(normalizePracticeIssueInboxQuery(minimal)).toEqual({ ...minimal, state: "pending", limit: 20 });
    expect(normalizePracticeIssueInboxQuery({ ...minimal, state: undefined, limit: undefined, target: undefined, cursor: undefined }))
      .toEqual({ ...minimal, state: "pending", limit: 20 });
  });

  it.each([
    ["explicit null state", query => ({ ...query, state: null })], ["explicit null limit", query => ({ ...query, limit: null })],
    ["boxed state", query => ({ ...query, state: new String("pending") })],
    ["coercible state", query => ({ ...query, state: { toString: () => "pending" } })],
    ["boxed target", query => ({ ...query, target: new String("question") })],
    ["coercible target", query => ({ ...query, target: { toString: () => "question" } })],
    ["unknown parameter", query => ({ ...query, offset: 0 })], ["single-question binding as collection query", query => ({ ...query, question_id: replay.original.unicode_issue_id })],
    ["missing owner", query => ({ ...query, expected_actor_id: undefined })], ["blank owner", query => ({ ...query, expected_actor_id: "" })],
    ["owner whitespace", query => ({ ...query, expected_actor_id: " student-1" })], ["unknown state", query => ({ ...query, state: "queued" })],
    ["unknown target", query => ({ ...query, target: "answer" })], ["string limit", query => ({ ...query, limit: "20" })],
    ["boolean limit", query => ({ ...query, limit: true })], ["fractional limit", query => ({ ...query, limit: 1.2 })],
    ["zero limit", query => ({ ...query, limit: 0 })], ["over-limit", query => ({ ...query, limit: 51 })],
    ["series null", query => ({ ...query, series_id: null })], ["series whitespace", query => ({ ...query, series_id: " series-1" })],
    ["timezone-less date", query => ({ ...query, created_from: "2026-11-20T08:00:00" })],
    ["non-UTC date", query => ({ ...query, created_from: "2026-11-20T08:00:00+08:00" })],
    ["over-precise date", query => ({ ...query, created_from: "2026-11-20T08:00:00.1234567Z" })],
    ["impossible calendar", query => ({ ...query, created_from: "2026-11-31T08:00:00Z" })],
    ["reversed dates", query => ({ ...query, created_from: "2026-11-21T00:00:00Z", created_to: "2026-11-20T00:00:00Z" })],
    ["empty interval", query => ({ ...query, created_from: "2026-11-20T00:00:00Z", created_to: "2026-11-20T00:00:00Z" })],
    ["null cursor", query => ({ ...query, cursor: null })], ["blank cursor", query => ({ ...query, cursor: "" })],
    ["cursor whitespace", query => ({ ...query, cursor: "token " })], ["oversized cursor", query => ({ ...query, cursor: "a".repeat(2049) })],
    ["unsafe cursor delimiter", query => ({ ...query, cursor: "token/other" })],
  ])("rejects %s before starting a GET", async (_name, mutate) => {
    const fetchJson = vi.fn();
    const api = createPracticeIssueApi(fetchJson);
    const changed = mutate(scenario("pending").query);
    expect(() => normalizePracticeIssueInboxQuery(changed)).toThrow();
    await expect(api.loadPracticeIssueInbox(changed)).rejects.toBeInstanceOf(Error);
    expect(fetchJson).not.toHaveBeenCalled();
  });

  it.each([
    ["unknown envelope field", page => ({ ...page, total: page.items.length })],
    ["missing scope", page => { const value = { ...page }; delete value.scope; return value; }],
    ["array instead of record", page => [page]], ["unknown scope field", page => ({ ...page, scope: { ...page.scope, request_id: "extra" } })],
    ["wrong actor", page => ({ ...page, scope: { ...page.scope, actor_id: "another-student" } })],
    ["wrong workspace", page => ({ ...page, scope: { ...page.scope, workspace_id: "workspace-2" } })],
    ["wrong limit", page => ({ ...page, limit: page.limit + 1 })], ["string limit", page => ({ ...page, limit: String(page.limit) })],
    ["non-array rows", page => ({ ...page, items: {} })], ["too many rows", page => ({ ...page, items: [...page.items, page.items[0]] })],
    ["non-boolean continuation", page => ({ ...page, has_more: "true" })], ["partial continuation", page => ({ ...page, items: page.items.slice(0, 1) })],
    ["missing continuation", page => ({ ...page, next_cursor: null })], ["malformed continuation", page => ({ ...page, next_cursor: "not safe" })],
    ["duplicate ids", page => ({ ...page, items: [page.items[0], page.items[0]] })],
    ["reversed UTC/id order", page => ({ ...page, items: [...page.items].reverse() })],
  ])("rejects native page corrupted with %s rather than partially rendering it", (_name, mutate) => {
    const value = scenario("all-first");
    expect(() => normalizePracticeIssueInboxPage(mutate(structuredClone(value.response)), value.query)).toThrow();
  });

  it.each([
    ["private snapshot", entry => ({ ...entry, snapshot: {} })], ["private answer", entry => ({ ...entry, answers: [] })],
    ["private result", entry => ({ ...entry, result: {} })], ["extra owner tuple", entry => ({ ...entry, scope: owner })],
    ["missing attempt field", entry => { const value = { ...entry }; delete value.attempt_id; return value; }],
    ["empty attempt instead of null", entry => ({ ...entry, attempt_id: "" })],
    ["unsafe id", entry => ({ ...entry, id: "not-a-uuid" })], ["unsafe set", entry => ({ ...entry, set_id: "not-a-uuid" })],
    ["zero source", entry => ({ ...entry, source_version: 0 })], ["string source", entry => ({ ...entry, source_version: "2" })],
    ["fractional version", entry => ({ ...entry, version: 1.2 })], ["unknown target", entry => ({ ...entry, target: "answer" })],
    ["unknown state", entry => ({ ...entry, state: "running" })], ["foreign resolution authority", entry => ({ ...entry, resolution_authority: "model" })],
    ["reference flag without attempt", entry => ({ ...entry, reference_visible: true })],
    ["grading target without original visibility", entry => ({ ...entry, target: "grading" })],
    ["string visibility", entry => ({ ...entry, reference_visible: "false" })], ["blank reason", entry => ({ ...entry, reason: " " })],
    ["non-string title", entry => ({ ...entry, series_title: {} })], ["over-codepoint series title", entry => ({ ...entry, series_title: "😀".repeat(513) })],
    ["over-codepoint video title", entry => ({ ...entry, video_title: "😀".repeat(1025) })],
    ["over-codepoint practice title", entry => ({ ...entry, practice_title: "😀".repeat(513) })],
    ["over-codepoint excerpt", entry => ({ ...entry, question_excerpt: "😀".repeat(241) })],
    ["empty excerpt", entry => ({ ...entry, question_excerpt: "  " })], ["object type", entry => ({ ...entry, question_type: {} })],
    ["unknown type", entry => ({ ...entry, question_type: "essay" })], ["zero question number", entry => ({ ...entry, question_number: 0 })],
    ["fractional question number", entry => ({ ...entry, question_number: 1.2 })],
    ["unsafe question number", entry => ({ ...entry, question_number: Number.MAX_SAFE_INTEGER + 1 })],
    ["non-UTC saved timestamp", entry => ({ ...entry, created_at: "2026-11-20T16:00:00.123459+08:00" })],
    ["impossible saved calendar", entry => ({ ...entry, created_at: "2026-11-31T08:00:00.123459Z" })],
    ["over-precise saved timestamp", entry => ({ ...entry, created_at: "2026-11-20T08:00:00.1234597Z" })],
    ["updated one microsecond before created", entry => ({ ...entry, updated_at: "2026-11-20T08:00:00.123458+00:00" })],
    ["unknown navigation status", entry => ({ ...entry, navigation_status: "fallback" })],
    ["unavailable status with question excerpt", entry => ({ ...entry, navigation_status: "unavailable" })],
    ["submitted answer status without attempt", entry => ({ ...entry, answer_status: "submitted" })],
    ["unavailable answer status on available item", entry => ({ ...entry, answer_status: "unavailable" })],
    ["missing answer status only", entry => { const value = { ...entry }; delete value.answer_status; return value; }],
  ])("rejects native item corrupted with %s", (_name, mutate) => {
    expect(() => normalizePracticeIssueInboxItem(mutate(structuredClone(item(replay.original.unicode_issue_id))), owner)).toThrow();
  });

  it("checks state, course, target, and both half-open UTC boundaries against the expected query", () => {
    const value = scenario("series-target-date");
    for (const changed of [{ ...value.query, state: "confirmed" }, { ...value.query, series_id: "series-2" }, { ...value.query, target: "reference" },
      { ...value.query, created_from: "2026-11-20T08:00:00.123456Z", created_to: "2026-11-21T00:00:00Z" },
      { ...value.query, created_from: "2026-11-20T00:00:00Z", created_to: "2026-11-20T08:00:00.123455Z" }]) {
      expect(() => normalizePracticeIssueInboxPage(value.response, changed)).toThrow();
    }
  });

  it("rejects looped or terminal cursors rather than restarting at the first page", () => {
    const value = scenario("all-second");
    const looped = { ...value.response, next_cursor: value.query.cursor };
    expect(() => normalizePracticeIssueInboxPage(looped, value.query)).toThrow();
    const terminal = scenario("empty");
    expect(() => normalizePracticeIssueInboxPage({ ...terminal.response, next_cursor: value.query.cursor }, terminal.query)).toThrow();
  });

  it("builds a GET with exactly one of each normalized parameter, keeps AbortSignal, and never posts", async () => {
    const value = scenario("all-second");
    const controller = new AbortController();
    const options = { signal: controller.signal, method: "POST", credentials: "same-origin" };
    const fetchJson = vi.fn().mockResolvedValue(structuredClone(value.response));
    const api = createPracticeIssueApi(fetchJson);
    const result = await api.loadPracticeIssueInbox(value.query, options);
    expect(result).toEqual(value.response);
    expect(fetchJson).toHaveBeenCalledTimes(1);
    const [address, sent] = fetchJson.mock.calls[0];
    const url = new URL(address, "http://contract.invalid");
    expect(url.pathname).toBe("/api/practice/issues");
    const normalized = normalizePracticeIssueInboxQuery(value.query);
    expect([...url.searchParams.keys()].sort()).toEqual(Object.keys(normalized).sort());
    for (const [key, entry] of Object.entries(normalized)) expect(url.searchParams.getAll(key)).toEqual([String(entry)]);
    expect(sent).toMatchObject({ method: "GET", credentials: "same-origin" });
    expect(sent.signal).toBe(controller.signal);
    expect(sent).not.toHaveProperty("body");
    expect(sent).not.toHaveProperty("headers");
    expect(options.method).toBe("POST");
  });

  it("sends exact canonical UTC microseconds without timezone guessing or precision loss", async () => {
    const value = scenario("series-target-date");
    const fetchJson = vi.fn().mockResolvedValue(value.response);
    await createPracticeIssueApi(fetchJson).loadPracticeIssueInbox(value.query);
    const url = new URL(fetchJson.mock.calls[0][0], "http://contract.invalid");
    expect(url.searchParams.get("created_from")).toBe("2026-11-20T08:00:00.123455Z");
    expect(url.searchParams.get("created_to")).toBe("2026-11-20T08:00:00.123456Z");
  });

  it.each(["cursor-invalid", "scope-changed"])("propagates the real backend %s 409 without retry, rebinding, or first-page fallback", async name => {
    const failure = backendError(name);
    expect(failure.status).toBe(409);
    const fetchJson = vi.fn().mockRejectedValue(failure);
    const query = { ...scenario("pending").query, cursor: "tampered" };
    const controller = new AbortController();
    await expect(createPracticeIssueApi(fetchJson).loadPracticeIssueInbox(query, { signal: controller.signal })).rejects.toBe(failure);
    expect(fetchJson).toHaveBeenCalledTimes(1);
    const [address, options] = fetchJson.mock.calls[0];
    expect(new URL(address, "http://contract.invalid").searchParams.get("cursor")).toBe("tampered");
    expect(options.method).toBe("GET");
    expect(options.signal).toBe(controller.signal);
  });

  it("propagates cancellation without retrying or issuing a POST", async () => {
    const controller = new AbortController();
    controller.abort();
    const failure = Object.assign(new Error("Cancelled contract request"), { name: "AbortError" });
    const fetchJson = vi.fn(async (_address, options) => {
      if (options.signal.aborted) throw failure;
      throw new Error("An aborted request must not proceed.");
    });
    await expect(createPracticeIssueApi(fetchJson).loadPracticeIssueInbox(scenario("pending").query, { signal: controller.signal })).rejects.toBe(failure);
    expect(fetchJson).toHaveBeenCalledTimes(1);
    expect(fetchJson.mock.calls[0][1].method).toBe("GET");
  });

  it("rejects a malformed successful response as a whole and leaves the supplied records unchanged", async () => {
    const value = scenario("all-first");
    const malformed = { ...structuredClone(value.response), items: [value.response.items[0], { ...value.response.items[1], snapshot: {} }] };
    const before = structuredClone(malformed);
    const fetchJson = vi.fn().mockResolvedValue(malformed);
    await expect(createPracticeIssueApi(fetchJson).loadPracticeIssueInbox(value.query)).rejects.toBeInstanceOf(Error);
    expect(fetchJson).toHaveBeenCalledTimes(1);
    expect(malformed).toEqual(before);
  });

  it("does not relax the old question-scoped endpoint into a collection or latest-record lookup", async () => {
    const original = item(replay.original.unicode_issue_id);
    const fetchJson = vi.fn();
    await expect(createPracticeIssueApi(fetchJson).loadPracticeIssues(original.series_id, original.video_id, original.set_id,
      scenario("pending").query)).rejects.toBeInstanceOf(Error);
    expect(fetchJson).not.toHaveBeenCalled();
  });
});
