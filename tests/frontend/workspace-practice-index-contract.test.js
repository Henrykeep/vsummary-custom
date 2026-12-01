import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createPracticeApi } from "@workspace/workspace/model/practiceApi";
import { getVideoPracticeStorageKeys, useVideoPractice } from "@workspace/workspace/model/useVideoPractice";

const workspaceRoot = path.resolve(process.cwd(), "../..");
const envelopeKeys = ["scope", "sets", "active_job_id", "supported_question_types", "supports_request_lookup"];
const summaryKeys = ["id", "title", "created_at", "submission_started_at", "submission_time_source", "question_count", "source_version",
  "question_types", "stale", "status", "job_id", "error", "is_variant"];
const successNames = ["empty-legacy", "empty-matched", "success-with-attempt", "populated", "active", "foreign-owner",
  "unicode-actor", "unicode-boundary-owner", "forged-record-owner"];
const errorNames = ["actor-scope-changed", "workspace-scope-changed", "partial-workspace", "partial-actor", "duplicate-workspace",
  "duplicate-actor", "blank-actor", "boundary-workspace", "control-actor", "overlong-workspace", "overlong-unicode-workspace",
  "overlong-unicode-actor", "unauthenticated-pair", "unauthenticated-legacy"];
const mutationMethods = ["generateVideoPractice", "generatePracticeVariants", "submitPracticeAttempt", "cancelDurableJob",
  "lookupPracticeRequest", "deletePracticeSet"];
const backendReplaySource = String.raw`
import hashlib
import json
from pathlib import Path
from unittest.mock import patch
from fastapi import HTTPException
from backend.api.dependencies import get_workspace_context
from backend.core.context import WorkspaceContext
from backend.video_summary.infrastructure.persistence.models import Series, Video, Workspace
from backend.video_summary.infrastructure.persistence.practice_models import PracticeSet
from backend.video_summary.infrastructure.persistence.practice_repository import SqlPracticeRepository
from tests import test_practice_index_scope as fixtures

fixture = fixtures.PracticeIndexScopeApiTests("test_legacy_empty_get_still_echoes_authenticated_owner_with_two_selects")
fixture.setUp()
scenarios = []
errors = []
details = []
attempts = []
try:
    original_context = fixture.context
    original_repository = fixture.container.practice_service.repository
    original_base = fixture.base

    def request_metadata(response, parameters):
        return {"method": response.request.method, "path": response.request.url.path,
            "query": {} if parameters is None else parameters,
            "query_string": response.request.url.query.decode("ascii"),
            "authenticated_scope": {"workspace_id": fixture.context.workspace_id, "actor_id": fixture.context.actor_id}}

    def capture(name, parameters=None):
        response, statements = fixture.get(parameters)
        payload = fixture.assert_success(response, statements)
        value = {"name": name, **request_metadata(response, parameters), "status": response.status_code,
            "response": payload, "select_count": len(statements)}
        scenarios.append(value)
        return value

    def capture_exact(name, practice, attempt=None):
        target = fixture.base + "/" + practice.set_id
        if attempt is not None:
            target += "/attempts/" + attempt.attempt_id
        before = fixture.counts()
        with fixture.statements() as statements:
            response = fixture.client.get(target)
        fixture.assertEqual(response.status_code, 200, response.text)
        fixture.assertEqual(fixture.counts(), before)
        fixture.assertTrue(all(statement.lstrip().upper().startswith("SELECT") for statement in statements))
        value = {"name": name, **request_metadata(response, None), "status": response.status_code,
            "response": response.json(), "select_count": len(statements)}
        (attempts if attempt is not None else details).append(value)
        return value

    def capture_error(name, parameters, status, code=None):
        with patch("backend.api.routes.practice._repository",
                side_effect=AssertionError("Rejected index owners cannot access the repository.")) as access:
            response, statements = fixture.get(parameters)
        access.assert_not_called()
        fixture.assertEqual(response.status_code, status, response.text)
        fixture.assertEqual(statements, [])
        if code is not None:
            fixture.assertEqual(response.json()["detail"]["code"], code)
        errors.append({"name": name, **request_metadata(response, parameters), "status": status,
            "body": response.json(), "select_count": len(statements)})

    capture("empty-legacy")
    capture("empty-matched", fixture.expected())
    succeeded = fixture.fixture.add_set()
    original_attempt = fixture.fixture.add_attempt(succeeded)
    capture("success-with-attempt", fixture.expected())
    capture_exact("succeeded", succeeded)
    capture_exact("original-attempt", succeeded, original_attempt)
    failed = fixture.fixture.add_set(status="failed", questions=[])
    historical = fixture.fixture.add_set(source_version=2)
    capture("populated", fixture.expected())
    capture_exact("failed", failed)
    capture_exact("historical", historical)
    active = fixture.fixture.add_set(status="running", questions=[])
    foreign = fixture.fixture.add_set(status="running", actor_id="other-student")
    capture("active", fixture.expected())
    capture_exact("active", active)

    fixture.context = WorkspaceContext("workspace-1", "different-student", "foreign-authenticated-context")
    capture("foreign-owner", fixture.expected())
    unicode_actor = "😀" * 128
    unicode_practice = fixture.fixture.add_set(actor_id=unicode_actor)
    fixture.context = WorkspaceContext("workspace-1", unicode_actor, "unicode-actor-authenticated-context")
    capture("unicode-actor", fixture.expected())
    capture_exact("unicode-actor", unicode_practice)

    unicode_workspace = "😀" * 26
    with fixture.fixture.sessions.begin() as session:
        session.add(Workspace(id=unicode_workspace, owner_scope_id="unicode-owner", title="Unicode 工作区"))
        session.flush()
        session.add(Series(id="unicode-series", workspace_id=unicode_workspace, title="Unicode 课程", position=0))
        session.flush()
        session.add(Video(id="unicode-video", series_id="unicode-series", title="Unicode 课节", source_kind="video", content_version=1))
    fixture.context = WorkspaceContext(unicode_workspace, unicode_actor, "unicode-boundary-authenticated-context")
    fixture.container.practice_service.repository = SqlPracticeRepository(fixture.fixture.sessions,
        workspace_id=unicode_workspace, job_repository=None)
    fixture.base = "/api/videos/unicode-series/unicode-video/practice"
    capture("unicode-boundary-owner", fixture.expected())

    fixture.context = original_context
    fixture.container.practice_service.repository = original_repository
    fixture.base = original_base
    with fixture.fixture.sessions.begin() as session:
        row = session.get(PracticeSet, succeeded.set_id)
        row.options = {**row.options, "scope": {"workspace_id": "forged-workspace", "actor_id": "forged-actor"}}
        row.questions = [{**question, "scope": {"workspace_id": "forged-workspace", "actor_id": "forged-actor"}}
            for question in row.questions]
    capture("forged-record-owner", fixture.expected())
    expected = fixture.expected()
    capture_error("actor-scope-changed", {**expected, "expected_actor_id": "other-student"}, 409, "practice_scope_changed")
    capture_error("workspace-scope-changed", {**expected, "expected_workspace_id": "workspace-2"}, 409, "practice_scope_changed")
    capture_error("partial-workspace", {"expected_workspace_id": expected["expected_workspace_id"]}, 422)
    capture_error("partial-actor", {"expected_actor_id": expected["expected_actor_id"]}, 422)
    capture_error("duplicate-workspace", [("expected_workspace_id", expected["expected_workspace_id"]),
        ("expected_workspace_id", expected["expected_workspace_id"]), ("expected_actor_id", expected["expected_actor_id"])], 422)
    capture_error("duplicate-actor", [("expected_workspace_id", expected["expected_workspace_id"]),
        ("expected_actor_id", expected["expected_actor_id"]), ("expected_actor_id", expected["expected_actor_id"])], 422)
    capture_error("blank-actor", {**expected, "expected_actor_id": ""}, 422)
    capture_error("boundary-workspace", {**expected, "expected_workspace_id": " " + expected["expected_workspace_id"]}, 422)
    capture_error("control-actor", {**expected, "expected_actor_id": "stu\x00dent"}, 422)
    capture_error("overlong-workspace", {**expected, "expected_workspace_id": "w" * 27}, 422)
    capture_error("overlong-unicode-workspace", {**expected, "expected_workspace_id": "😀" * 27}, 422)
    capture_error("overlong-unicode-actor", {**expected, "expected_actor_id": "😀" * 129}, 422)

    def unauthenticated():
        raise HTTPException(status_code=401, detail="authenticated workspace context required")

    fixture.app.dependency_overrides[get_workspace_context] = unauthenticated
    capture_error("unauthenticated-pair", expected, 401)
    capture_error("unauthenticated-legacy", None, 401)
    fixture.app.dependency_overrides[get_workspace_context] = lambda: fixture.context
    fixture.tearDown()

    root = Path.cwd()
    source_paths = ["src/backend/api/routes/practice.py",
        "src/backend/video_summary/infrastructure/persistence/practice_repository.py",
        "tests/test_practice_index_scope.py", "tests/test_practice_read_queries.py"]
    artifact = {"metadata": {"method": "Native FastAPI TestClient GET practice index/exact detail/exact attempt using SqlPracticeRepository and synthetic in-memory SQLite records",
            "generator": "Embedded backendReplaySource in tests/frontend/workspace-practice-index-contract.test.js",
            "database_url": str(fixture.fixture.engine.url), "network_guard": "Both httpx network transports blocked; TestClient transport only",
            "repository_write_calls": sum(guard.call_count for guard in fixture.write_guards),
            "network_calls": sum(guard.call_count for guard in fixture.network_guards),
            "model_calls": {"generate": fixture.generator.generate.await_count, "grade": fixture.generator.grade.await_count},
            "formatter_sha256": {name: hashlib.sha256((root / name).read_bytes()).hexdigest() for name in source_paths}},
        "original": {"scope": {"workspace_id": original_context.workspace_id, "actor_id": original_context.actor_id},
            "succeeded_set_id": succeeded.set_id, "original_attempt_id": original_attempt.attempt_id,
            "original_attempt_job_id": original_attempt.job_id, "failed_set_id": failed.set_id,
            "historical_set_id": historical.set_id, "historical_source_version": 2, "current_video_version": 3,
            "active_set_id": active.set_id, "active_job_id": active.job_id,
            "foreign_set_id": foreign.set_id, "foreign_job_id": foreign.job_id},
        "scenarios": scenarios, "errors": errors, "details": details, "attempts": attempts}
    print(json.dumps(artifact, ensure_ascii=False, sort_keys=True, separators=(",", ":")))
finally:
    fixture.doCleanups()
`;

let replay;

function scenario(name) {
  const value = replay.scenarios.find(entry => entry.name === name);
  if (!value) throw new Error(`Missing native practice index scenario: ${name}`);
  return value;
}

function errorScenario(name) {
  const value = replay.errors.find(entry => entry.name === name);
  if (!value) throw new Error(`Missing native practice index error: ${name}`);
  return value;
}

function backendError(name) {
  const value = errorScenario(name);
  const detail = structuredClone(value.body.detail);
  const message = typeof detail === "string" ? detail : detail?.message || JSON.stringify(detail);
  return Object.assign(new Error(message), { status: value.status, detail, ...(detail?.code ? { code: detail.code } : {}) });
}

function deferred() {
  let resolve;
  const promise = new Promise(complete => { resolve = complete; });
  return { promise, resolve };
}

function hookFixture(name = "populated") {
  const native = scenario(name);
  const values = new Map();
  const indexQueue = [];
  const exactOverrides = new Map();
  const storage = { values, getItem: vi.fn(key => values.get(key) ?? null), setItem: vi.fn((key, value) => values.set(key, value)),
    removeItem: vi.fn(key => values.delete(key)) };
  const fetchJson = vi.fn(async (url, options) => {
    if ((options?.method || "GET") !== "GET") throw new Error("Native contract transport is read-only.");
    const parsed = new URL(url, "http://practice-contract.invalid");
    if (parsed.pathname === native.path) {
      const response = indexQueue.length ? indexQueue.shift() : structuredClone(native.response);
      if (response instanceof Error) throw response;
      return response;
    }
    const exact = exactOverrides.get(parsed.pathname) ?? [...replay.details, ...replay.attempts].find(entry => entry.path === parsed.pathname
      && entry.authenticated_scope.workspace_id === native.authenticated_scope.workspace_id
      && entry.authenticated_scope.actor_id === native.authenticated_scope.actor_id)?.response;
    if (!exact) throw new Error(`Offline native replay has no exact read: ${parsed.pathname}`);
    return structuredClone(exact);
  });
  const api = { ...createPracticeApi(fetchJson), resourceUrl: address => `http://practice-contract.invalid${address}`,
    loadJob: vi.fn(() => new Promise(() => {})), subscribeDurableJobProgress: vi.fn(() => vi.fn()) };
  for (const method of ["loadVideoPractice", "loadPracticeSet", "loadPracticeAttempt"]) api[method] = vi.fn(api[method]);
  for (const method of mutationMethods) api[method] = vi.fn(() => { throw new Error(`Contract replay cannot invoke ${method}.`); });
  const owner = structuredClone(native.authenticated_scope);
  const segments = native.path.split("/");
  const seriesId = decodeURIComponent(segments[3]);
  const videoId = decodeURIComponent(segments[4]);
  const keys = getVideoPracticeStorageKeys(api, owner, seriesId, videoId);
  return { native, api, storage, indexQueue, exactOverrides, fetchJson, keys, props: { api, storage, owner, seriesId, videoId } };
}

function assertNoMutations(api) {
  for (const method of mutationMethods) expect(api[method]).not.toHaveBeenCalled();
}

function assertNoPrivateAdoption(mounted, fixture) {
  expect(mounted.result.current.indexReady).toBe(false);
  expect(mounted.result.current.sets).toEqual([]);
  expect(mounted.result.current.selectedSet).toBeNull();
  expect(mounted.result.current.attempt).toBeNull();
  expect(mounted.result.current.answers).toEqual({});
  expect(mounted.result.current.job).toBeNull();
  expect(mounted.result.current.supportedQuestionTypes).toEqual(["short_answer"]);
  expect(mounted.result.current.questionTypesSupported).toBe(false);
  expect(mounted.result.current.supportsRequestLookup).toBe(false);
  expect(fixture.api.loadPracticeSet).not.toHaveBeenCalled();
  expect(fixture.api.loadPracticeAttempt).not.toHaveBeenCalled();
  expect(fixture.api.loadJob).not.toHaveBeenCalled();
  expect(fixture.api.subscribeDurableJobProgress).not.toHaveBeenCalled();
  assertNoMutations(fixture.api);
}

function savedActiveOperation(fixture) {
  const operation = { version: 2, scope: fixture.keys.scope, seriesId: fixture.props.seriesId, videoId: fixture.props.videoId,
    kind: "generate", id: replay.original.active_job_id, setId: replay.original.active_set_id, phase: "active" };
  const serialized = JSON.stringify(operation);
  fixture.storage.values.set(fixture.keys.pending, serialized);
  return { operation, serialized };
}

beforeAll(() => {
  const environment = { ...process.env };
  for (const name of Object.keys(environment)) if (name.startsWith("VSUMMARY_") || ["DATABASE_URL", "DB_URL"].includes(name)) delete environment[name];
  const temporary = path.join(workspaceRoot, ".cache", "tmp");
  Object.assign(environment, { TEMP: temporary, TMP: temporary, TMPDIR: temporary, PYTHONPATH: path.join(workspaceRoot, "src"),
    PYTHONDONTWRITEBYTECODE: "1", NPM_CONFIG_CACHE: "D:\\cache\\npm", NODE_DISABLE_COMPILE_CACHE: "1",
    VSUMMARY_DATA: path.join(workspaceRoot, ".cache", "quality-tests", "cookie-practice-inbox-20261122-v1", "index-contract", "unused-data") });
  const stdout = execFileSync(path.join(workspaceRoot, "runtime", "python.exe"), ["-B", "-X", "utf8", "-c", backendReplaySource],
    { cwd: workspaceRoot, env: environment, encoding: "utf8", windowsHide: true, timeout: 60000, maxBuffer: 4 * 1024 * 1024 });
  replay = JSON.parse(stdout);
  const frontendHashes = Object.fromEntries(["practiceApi.js", "useVideoPractice.js", "practiceIssues.js"].map(name => [name,
    createHash("sha256").update(readFileSync(path.join(workspaceRoot, "src/frontend/packages/workspace-ui/src/workspace/model", name))).digest("hex")]));
  console.info("BACKEND_INDEX_CONTRACT_REPLAY", JSON.stringify({ ...replay.metadata,
    payload_sha256: createHash("sha256").update(stdout).digest("hex"), frontend_sha256: frontendHashes,
    scenarios: replay.scenarios.length, errors: replay.errors.length, exact_details: replay.details.length, exact_attempts: replay.attempts.length }));
}, 60000);

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(() => { throw new Error("Native practice contract cannot perform a real browser fetch."); }));
});

afterEach(() => {
  cleanup();
  expect(globalThis.fetch).not.toHaveBeenCalled();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("native SQLite practice index wire contract", () => {
  it("uses real FastAPI and repository output without a persistent database, network, model, or application writes", () => {
    expect(replay.metadata.database_url).toBe("sqlite://");
    expect(replay.metadata.method).toContain("Native FastAPI TestClient GET");
    expect(replay.metadata.method).toContain("SqlPracticeRepository");
    expect(replay.metadata.network_guard).toContain("Both httpx network transports blocked");
    expect(replay.metadata.model_calls).toEqual({ generate: 0, grade: 0 });
    expect(replay.metadata.repository_write_calls).toBe(0);
    expect(replay.metadata.network_calls).toBe(0);
    expect(Object.values(replay.metadata.formatter_sha256).every(value => /^[a-f0-9]{64}$/.test(value))).toBe(true);
    expect(replay.details.every(value => value.method === "GET" && value.select_count === 5)).toBe(true);
    expect(replay.attempts.every(value => value.method === "GET" && value.select_count > 0)).toBe(true);
  });

  it.each(successNames)("preserves the authenticated %s index envelope and two-SELECT budget", name => {
    const native = scenario(name);
    expect(native.method).toBe("GET");
    expect(native.status).toBe(200);
    expect(native.select_count).toBe(2);
    expect(Object.keys(native.response).sort()).toEqual([...envelopeKeys].sort());
    expect(Object.keys(native.response.scope).sort()).toEqual(["actor_id", "workspace_id"]);
    expect(native.response.scope).toEqual(native.authenticated_scope);
    for (const entry of native.response.sets) expect(Object.keys(entry).sort()).toEqual([...summaryKeys].sort());
    for (const hidden of ["PRIVATE_SOURCE_REFERENCE_RUBRIC_OR_ANSWER", "source_snapshot", "reference_answer", "correct_option_ids",
      "rubric_scores", "private_metadata", '"attempts"', '"attempt_id"', '"question_id"', '"questions"']) {
      expect(JSON.stringify(native.response)).not.toContain(hidden);
    }
  });

  it.each(errorNames)("rejects the native %s request before any private repository SELECT", name => {
    const native = errorScenario(name);
    expect(native.method).toBe("GET");
    expect(native.select_count).toBe(0);
    expect(native.body).not.toHaveProperty("scope");
    expect([401, 409, 422]).toContain(native.status);
    if (native.status === 409) expect(native.body.detail).toEqual({ code: "practice_scope_changed",
      message: "账号或工作区已变化，请重新确认身份后读取练习记录。" });
  });

  it("keeps original saved source versions, native failure diagnostics, and exact attempt reads outside the index", () => {
    const entries = scenario("populated").response.sets;
    expect(entries.map(entry => entry.id)).toEqual([replay.original.historical_set_id, replay.original.failed_set_id, replay.original.succeeded_set_id]);
    expect(entries[0]).toMatchObject({ source_version: 2, stale: true, status: "succeeded", error: null });
    expect(replay.original.current_video_version).toBe(3);
    expect(entries[1]).toMatchObject({ status: "failed", question_count: 3, error: "生成失败" });
    expect(entries[2]).toMatchObject({ source_version: 3, stale: false, status: "succeeded", error: null });
    const detail = replay.details.find(entry => entry.name === "succeeded").response;
    const attempt = replay.attempts[0].response;
    expect(detail.attempts[0].id).toBe(replay.original.original_attempt_id);
    expect(attempt).toMatchObject({ id: replay.original.original_attempt_id, attempt_id: replay.original.original_attempt_id,
      set_id: replay.original.succeeded_set_id, scope: replay.original.scope });
    expect(attempt).not.toHaveProperty("source_version");
  });

  it("excludes a foreign actor's running job and ignores forged saved scope fields", () => {
    const active = scenario("active").response;
    expect(active.active_job_id).toBe(replay.original.active_job_id);
    expect(active.sets[0].id).toBe(replay.original.active_set_id);
    expect(JSON.stringify(active)).not.toContain(replay.original.foreign_job_id);
    expect(JSON.stringify(active)).not.toContain(replay.original.foreign_set_id);
    expect(scenario("foreign-owner").response).toMatchObject({ sets: [], active_job_id: null,
      scope: { workspace_id: "workspace-1", actor_id: "different-student" } });
    expect(scenario("forged-record-owner").response.scope).toEqual(replay.original.scope);
    expect(JSON.stringify(scenario("forged-record-owner").response)).not.toContain("forged-");
  });

  it("accepts maximum Unicode codepoint identities without trimming or UTF-16 truncation", () => {
    const boundary = scenario("unicode-boundary-owner").response.scope;
    expect(Array.from(boundary.workspace_id)).toHaveLength(26);
    expect(Array.from(boundary.actor_id)).toHaveLength(128);
    expect(boundary.workspace_id.length).toBe(52);
    expect(boundary.actor_id.length).toBe(256);
    expect(scenario("unicode-actor").response.sets).toHaveLength(1);
    expect(scenario("unicode-actor").response.scope.actor_id).toBe(boundary.actor_id);
  });
});

describe("native practice index API adapter replay", () => {
  it.each(successNames)("sends the exact %s expected owner pair once with the original AbortSignal and read-only GET", async name => {
    const native = scenario(name);
    const fetchJson = vi.fn().mockResolvedValue(native.response);
    const adapter = createPracticeApi(fetchJson);
    const signal = new AbortController().signal;
    const headers = { Accept: "application/json" };
    const segments = native.path.split("/");
    const options = { method: "POST", signal, headers };
    const query = { ...native.query, actor_id: "forged-url-actor", workspace_id: "forged-url-workspace" };
    expect(await adapter.loadVideoPractice(segments[3], segments[4], query, options)).toBe(native.response);
    const [url, forwarded] = fetchJson.mock.calls[0];
    const parsed = new URL(url, "http://practice-contract.invalid");
    expect(parsed.pathname).toBe(native.path);
    for (const name of ["expected_workspace_id", "expected_actor_id"]) {
      expect(parsed.searchParams.getAll(name)).toEqual(native.query[name] === undefined ? [] : [native.query[name]]);
    }
    expect([...parsed.searchParams.keys()].every(name => ["expected_workspace_id", "expected_actor_id"].includes(name))).toBe(true);
    expect(forwarded.method).toBe("GET");
    expect(forwarded.signal).toBe(signal);
    expect(forwarded.headers).toBe(headers);
    expect(options.method).toBe("POST");
    expect(fetchJson).toHaveBeenCalledTimes(1);
  });

  it("keeps a legacy omitted owner query readable while preserving the native authenticated response scope", async () => {
    const native = scenario("empty-legacy");
    const fetchJson = vi.fn().mockResolvedValue(native.response);
    expect(await createPracticeApi(fetchJson).loadVideoPractice("series-1", "video-1")).toBe(native.response);
    const [url, options] = fetchJson.mock.calls[0];
    expect(url).toBe(native.path);
    expect(options?.method || "GET").toBe("GET");
    expect(native.response.scope).toEqual(replay.original.scope);
  });

  it.each(errorNames.filter(name => !name.startsWith("duplicate-")))("preserves the native %s error identity and detail shape", async name => {
    const native = errorScenario(name);
    const failure = backendError(name);
    const fetchJson = vi.fn().mockRejectedValue(failure);
    const signal = new AbortController().signal;
    await expect(createPracticeApi(fetchJson).loadVideoPractice("series-1", "video-1", native.query, { signal })).rejects.toBe(failure);
    expect(failure.detail).toEqual(native.body.detail);
    expect(failure.status).toBe(native.status);
    const [url, options] = fetchJson.mock.calls[0];
    const parsed = new URL(url, "http://practice-contract.invalid");
    for (const [field, value] of Object.entries(native.query)) expect(parsed.searchParams.getAll(field)).toEqual([value]);
    expect(options.method).toBe("GET");
    expect(options.signal).toBe(signal);
    expect(fetchJson).toHaveBeenCalledTimes(1);
  });
});

describe("native practice index hook authority replay", () => {
  it.each(["empty-matched", "populated", "success-with-attempt", "foreign-owner", "unicode-actor", "unicode-boundary-owner"])(
    "adopts the native %s index only under its exact authenticated owner and performs only necessary exact GET reads", async name => {
      const fixture = hookFixture(name);
      const mounted = renderHook(useVideoPractice, { initialProps: fixture.props });
      await waitFor(() => expect(mounted.result.current.loading).toBe(false));
      expect(mounted.result.current.error).toBe("");
      expect(mounted.result.current.scope).toEqual(fixture.native.authenticated_scope);
      expect(mounted.result.current.indexReady).toBe(true);
      expect(mounted.result.current.scopeBlocked).toBe(false);
      expect(mounted.result.current.sets).toEqual(fixture.native.response.sets);
      expect(mounted.result.current.supportedQuestionTypes).toEqual(fixture.native.response.supported_question_types);
      expect(mounted.result.current.supportsRequestLookup).toBe(true);
      expect(fixture.api.loadVideoPractice).toHaveBeenCalledExactlyOnceWith(fixture.props.seriesId, fixture.props.videoId, {
        expected_workspace_id: fixture.props.owner.workspace_id, expected_actor_id: fixture.props.owner.actor_id,
      });
      if (fixture.native.response.sets.length) {
        expect(mounted.result.current.selectedSet.id).toBe(fixture.native.response.sets[0].id);
        expect(mounted.result.current.selectedSet.scope).toEqual(fixture.props.owner);
        expect(fixture.api.loadPracticeSet).toHaveBeenCalledExactlyOnceWith(fixture.props.seriesId, fixture.props.videoId, fixture.native.response.sets[0].id);
      } else {
        expect(mounted.result.current.selectedSet).toBeNull();
        expect(fixture.api.loadPracticeSet).not.toHaveBeenCalled();
      }
      if (name === "success-with-attempt") {
        expect(mounted.result.current.attempt.id).toBe(replay.original.original_attempt_id);
        expect(fixture.api.loadPracticeAttempt).toHaveBeenCalledExactlyOnceWith("series-1", "video-1", replay.original.succeeded_set_id,
          replay.original.original_attempt_id);
      } else expect(fixture.api.loadPracticeAttempt).not.toHaveBeenCalled();
      expect(fixture.api.loadJob).not.toHaveBeenCalled();
      expect(fixture.api.subscribeDurableJobProgress).not.toHaveBeenCalled();
      assertNoMutations(fixture.api);
    });

  it("does not adopt, poll, subscribe, or submit a saved active job until the native index scope is verified", async () => {
    const fixture = hookFixture("active");
    const original = savedActiveOperation(fixture);
    const pendingIndex = deferred();
    fixture.indexQueue.push(pendingIndex.promise);
    const mounted = renderHook(useVideoPractice, { initialProps: fixture.props });
    await waitFor(() => expect(fixture.api.loadVideoPractice).toHaveBeenCalledTimes(1));
    assertNoPrivateAdoption(mounted, fixture);
    expect(fixture.storage.values.get(fixture.keys.pending)).toBe(original.serialized);
    await act(async () => { await mounted.result.current.generate({ question_count: 3 }); });
    assertNoMutations(fixture.api);
    await act(async () => { pendingIndex.resolve(structuredClone(fixture.native.response)); });
    await waitFor(() => expect(mounted.result.current.loading).toBe(false));
    expect(mounted.result.current.indexReady).toBe(true);
    expect(mounted.result.current.job).toMatchObject({ id: replay.original.active_job_id, scope: fixture.keys.scope });
    expect(fixture.api.loadJob).toHaveBeenCalledExactlyOnceWith(replay.original.active_job_id);
    expect(fixture.api.subscribeDurableJobProgress).toHaveBeenCalledWith(replay.original.active_job_id, expect.any(Function));
    expect(JSON.parse(fixture.storage.values.get(fixture.keys.pending))).toMatchObject(original.operation);
    assertNoMutations(fixture.api);
  });

  it.each(["missing", "foreign-actor", "foreign-workspace", "extra-field"])(
    "blocks a native-derived %s response before adopting capabilities, cached selection, details, or saved jobs", async mode => {
      const fixture = hookFixture("active");
      const original = savedActiveOperation(fixture);
      fixture.storage.values.set(fixture.keys.selection, JSON.stringify(replay.original.historical_set_id));
      const changed = structuredClone(fixture.native.response);
      if (mode === "missing") delete changed.scope;
      else if (mode === "foreign-actor") changed.scope.actor_id = "different-student";
      else if (mode === "foreign-workspace") changed.scope.workspace_id = "workspace-2";
      else changed.scope.expected_actor_id = changed.scope.actor_id;
      fixture.indexQueue.push(changed);
      const mounted = renderHook(useVideoPractice, { initialProps: fixture.props });
      await waitFor(() => expect(mounted.result.current.loading).toBe(false));
      expect(mounted.result.current.scopeBlocked).toBe(true);
      expect(mounted.result.current.scopeConfirmed).toBe(false);
      assertNoPrivateAdoption(mounted, fixture);
      await act(async () => {
        await mounted.result.current.generate({ question_count: 3 });
        await mounted.result.current.generateVariant({ focus_points: [{ question_id: "question-1", point_id: "point-1" }] });
        await mounted.result.current.submit();
        await mounted.result.current.cancelJob(replay.original.active_job_id);
        await mounted.result.current.checkOriginalRequest();
        await mounted.result.current.replayOriginalRequest();
        await mounted.result.current.selectSet(replay.original.historical_set_id);
        await mounted.result.current.deleteSelectedSet();
      });
      assertNoPrivateAdoption(mounted, fixture);
      expect(fixture.storage.values.get(fixture.keys.pending)).toBe(original.serialized);
      expect(fixture.storage.getItem.mock.calls.every(([key]) => key === fixture.keys.pending)).toBe(true);
      expect(fixture.storage.setItem).not.toHaveBeenCalled();
      expect(fixture.storage.removeItem).not.toHaveBeenCalled();
    });

  it.each(["unauthenticated-pair", "actor-scope-changed", "workspace-scope-changed", "partial-actor"])(
    "does not revive private records or saved polling after native %s and only recovers through another scoped GET", async name => {
      const fixture = hookFixture("active");
      const original = savedActiveOperation(fixture);
      fixture.indexQueue.push(backendError(name));
      const mounted = renderHook(useVideoPractice, { initialProps: fixture.props });
      await waitFor(() => expect(mounted.result.current.loading).toBe(false));
      assertNoPrivateAdoption(mounted, fixture);
      if (errorScenario(name).status !== 422) expect(mounted.result.current.scopeBlocked).toBe(true);
      expect(fixture.storage.values.get(fixture.keys.pending)).toBe(original.serialized);
      await act(async () => { await mounted.result.current.refresh(); });
      await waitFor(() => expect(fixture.api.loadJob).toHaveBeenCalledWith(replay.original.active_job_id));
      expect(mounted.result.current.indexReady).toBe(true);
      expect(mounted.result.current.scopeBlocked).toBe(false);
      for (const call of fixture.api.loadVideoPractice.mock.calls) expect(call).toEqual(["series-1", "video-1", {
        expected_workspace_id: fixture.props.owner.workspace_id, expected_actor_id: fixture.props.owner.actor_id,
      }]);
      assertNoMutations(fixture.api);
    });

  it("unlocks only the same native original detail while preserving the loaded editor and draft identities", async () => {
    const fixture = hookFixture();
    const mounted = renderHook(useVideoPractice, { initialProps: fixture.props });
    await waitFor(() => expect(mounted.result.current.loading).toBe(false));
    act(() => mounted.result.current.updateAnswer("question-1", "A"));
    const originalSet = mounted.result.current.selectedSet;
    const originalAnswers = mounted.result.current.answers;
    const originalSets = mounted.result.current.sets;
    const savedDraft = fixture.storage.values.get(fixture.keys.draft(originalSet.id));
    fixture.indexQueue.push(backendError("actor-scope-changed"));
    await act(async () => { await mounted.result.current.refresh({ ownerOnly: true }); });
    expect(mounted.result.current.scopeBlocked).toBe(true);
    expect(mounted.result.current.selectedSet).toBeNull();
    expect(mounted.result.current.retainedContext.selectedSet).toBe(originalSet);
    expect(mounted.result.current.retainedContext.answers).toBe(originalAnswers);
    await act(async () => { expect(await mounted.result.current.refresh({ ownerOnly: true })).toBe(true); });
    expect(mounted.result.current.scopeBlocked).toBe(false);
    expect(mounted.result.current.indexReady).toBe(true);
    expect(mounted.result.current.selectedSet).toBe(originalSet);
    expect(mounted.result.current.answers).toBe(originalAnswers);
    expect(mounted.result.current.sets).toBe(originalSets);
    expect(mounted.result.current.answers["question-1"]).toBe("A");
    expect(fixture.storage.values.get(fixture.keys.draft(originalSet.id))).toBe(savedDraft);
    expect(fixture.api.loadPracticeSet).toHaveBeenCalledTimes(2);
    for (const call of fixture.api.loadPracticeSet.mock.calls) expect(call[2]).toBe(replay.original.historical_set_id);
    assertNoMutations(fixture.api);
  });

  it("rechecks the exact native original attempt without inventing a missing source_version or replacing history objects", async () => {
    const fixture = hookFixture("success-with-attempt");
    const mounted = renderHook(useVideoPractice, { initialProps: fixture.props });
    await waitFor(() => expect(mounted.result.current.loading).toBe(false));
    const originalSet = mounted.result.current.selectedSet;
    const originalAttempt = mounted.result.current.attempt;
    expect(originalAttempt).not.toHaveProperty("source_version");
    fixture.indexQueue.push(backendError("workspace-scope-changed"));
    await act(async () => { await mounted.result.current.refresh({ ownerOnly: true }); });
    expect(mounted.result.current.retainedContext.attempt).toBe(originalAttempt);
    await act(async () => { expect(await mounted.result.current.refresh({ ownerOnly: true })).toBe(true); });
    expect(mounted.result.current.scopeBlocked).toBe(false);
    expect(mounted.result.current.selectedSet).toBe(originalSet);
    expect(mounted.result.current.attempt).toBe(originalAttempt);
    expect(fixture.api.loadPracticeAttempt).toHaveBeenCalledTimes(2);
    for (const call of fixture.api.loadPracticeAttempt.mock.calls) expect(call).toEqual(["series-1", "video-1", originalSet.id, originalAttempt.id]);
    assertNoMutations(fixture.api);
  });

  it.each(["source-version", "questions", "staleness", "attempt-identity"])(
    "keeps the native original editor read-only when owner-only verification sees changed %s", async mode => {
      const fixture = hookFixture(mode === "attempt-identity" ? "success-with-attempt" : "populated");
      const mounted = renderHook(useVideoPractice, { initialProps: fixture.props });
      await waitFor(() => expect(mounted.result.current.loading).toBe(false));
      const originalSet = mounted.result.current.selectedSet;
      const originalAttempt = mounted.result.current.attempt;
      const originalAnswers = mounted.result.current.answers;
      fixture.indexQueue.push(backendError("actor-scope-changed"));
      await act(async () => { await mounted.result.current.refresh({ ownerOnly: true }); });
      if (mode === "source-version" || mode === "staleness") {
        const changed = structuredClone(fixture.native.response);
        const original = changed.sets.find(entry => entry.id === originalSet.id);
        if (mode === "source-version") original.source_version += 1;
        else original.stale = !original.stale;
        fixture.indexQueue.push(changed);
      } else if (mode === "questions") {
        const changed = structuredClone(originalSet);
        changed.questions[0].prompt = "Changed native-derived question must not replace the original draft.";
        fixture.exactOverrides.set(`${fixture.native.path}/${originalSet.id}`, changed);
      } else {
        const changed = structuredClone(originalAttempt);
        changed.attempt_id = "00000000-0000-4000-8000-000000000000";
        fixture.exactOverrides.set(`${fixture.native.path}/${originalSet.id}/attempts/${originalAttempt.id}`, changed);
      }
      await act(async () => { await mounted.result.current.refresh({ ownerOnly: true }); });
      expect(mounted.result.current.scopeBlocked).toBe(true);
      expect(mounted.result.current.indexReady).toBe(false);
      expect(mounted.result.current.selectedSet).toBeNull();
      expect(mounted.result.current.retainedContext.selectedSet).toBe(originalSet);
      expect(mounted.result.current.retainedContext.attempt).toBe(originalAttempt);
      expect(mounted.result.current.retainedContext.answers).toBe(originalAnswers);
      for (const call of fixture.api.loadPracticeSet.mock.calls) expect(call[2]).toBe(originalSet.id);
      assertNoMutations(fixture.api);
    });

  it("discards a late native active index after the authenticated actor binding changes", async () => {
    const fixture = hookFixture("active");
    const pendingIndex = deferred();
    fixture.indexQueue.push(pendingIndex.promise, structuredClone(scenario("foreign-owner").response));
    const mounted = renderHook(useVideoPractice, { initialProps: fixture.props });
    await waitFor(() => expect(fixture.api.loadVideoPractice).toHaveBeenCalledTimes(1));
    const foreignOwner = scenario("foreign-owner").authenticated_scope;
    mounted.rerender({ ...fixture.props, owner: foreignOwner });
    await waitFor(() => expect(mounted.result.current.loading).toBe(false));
    await act(async () => { pendingIndex.resolve(structuredClone(fixture.native.response)); });
    expect(mounted.result.current.scope).toEqual(foreignOwner);
    expect(mounted.result.current.sets).toEqual([]);
    expect(mounted.result.current.selectedSet).toBeNull();
    expect(mounted.result.current.job).toBeNull();
    expect(mounted.result.current.indexReady).toBe(true);
    expect(fixture.api.loadVideoPractice.mock.calls).toEqual([["series-1", "video-1", {
      expected_workspace_id: fixture.props.owner.workspace_id, expected_actor_id: fixture.props.owner.actor_id,
    }], ["series-1", "video-1", { expected_workspace_id: foreignOwner.workspace_id, expected_actor_id: foreignOwner.actor_id }]]);
    expect(fixture.api.loadPracticeSet).not.toHaveBeenCalled();
    expect(fixture.api.loadJob).not.toHaveBeenCalled();
    expect(fixture.api.subscribeDurableJobProgress).not.toHaveBeenCalled();
    assertNoMutations(fixture.api);
  });

  it("does not read a native index or local drafts before the authenticated owner is confirmed", () => {
    const fixture = hookFixture();
    const mounted = renderHook(useVideoPractice, { initialProps: { ...fixture.props, owner: null } });
    expect(mounted.result.current.loading).toBe(false);
    expect(mounted.result.current.scopeConfirmed).toBe(false);
    expect(fixture.api.loadVideoPractice).not.toHaveBeenCalled();
    expect(fixture.storage.getItem).not.toHaveBeenCalled();
    expect(fixture.storage.setItem).not.toHaveBeenCalled();
    assertNoPrivateAdoption(mounted, fixture);
  });
});
