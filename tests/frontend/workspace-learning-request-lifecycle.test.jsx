import { StrictMode } from "react";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLearningProgressApi } from "@workspace/workspace/model/learningProgressApi";
import { createLearningProgressController } from "@workspace/workspace/model/learningProgressController";
import { useLearningProgress } from "@workspace/workspace/model/useLearningProgress";

const WORKSPACE = "workspace-1";
const RESOURCE = "series-1/video-1";
const OWNER = { workspace_id: WORKSPACE, actor_id: "student-A" };
const STUDIED_AT = "2026-11-22T03:00:00Z";
const controllers = [];
let networkGuard;

const progress = (changes = {}) => ({
  series_id: "series-1", video_id: "video-1", series_title: "机器人入门", video_title: "DDS",
  version: 0, current_source_version: 3, source_version: 3, position_seconds: 0, reading: {},
  last_tool: "ai-summary", completed: false, last_studied_at: null, updated_at: null, ...changes,
});
const envelope = (value, scope = OWNER) => ({ scope: { ...scope }, progress: value && structuredClone(value) });
const pendingKey = (scope = OWNER) => `vsummary.learning.pending.v1:${encodeURIComponent(scope.workspace_id)}:${encodeURIComponent(scope.actor_id)}`;
const entry = (controller) => controller.getSnapshot().entries[RESOURCE];
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => { resolve = resolvePromise; reject = rejectPromise; });
  return { promise, resolve, reject };
};
const abortError = () => Object.assign(new Error("Fake resume cancelled"), { name: "AbortError" });
const memoryStorage = () => {
  const values = new Map();
  return { values, getItem: vi.fn((key) => values.get(key) ?? null),
    setItem: vi.fn((key, value) => values.set(key, value)), removeItem: vi.fn((key) => values.delete(key)) };
};

async function drain() {
  for (let iteration = 0; iteration < 16; iteration += 1) await Promise.resolve();
}

async function settleHook() {
  await act(async () => { await drain(); });
}

function fixture(initial = progress()) {
  let scope = { ...OWNER };
  let mutationNumber = 0;
  const records = new Map();
  const receipts = new Map();
  const storage = memoryStorage();
  const transport = { resumeActive: 0, resumeMaxActive: 0, appliedUpdates: 0 };
  const recordKey = (recordScope, seriesId, videoId) => `${recordScope.workspace_id}/${recordScope.actor_id}/${seriesId}/${videoId}`;
  const setRecord = (value, recordScope = scope) => records.set(recordKey(recordScope, value.series_id, value.video_id), structuredClone(value));
  const getRecord = (seriesId = "series-1", videoId = "video-1", recordScope = scope) => structuredClone(
    records.get(recordKey(recordScope, seriesId, videoId)) ?? progress({ series_id: seriesId, video_id: videoId }),
  );
  setRecord(initial);
  const defaultResume = () => {
    const value = getRecord();
    return envelope(value.last_studied_at && !value.completed ? value : null, scope);
  };
  const defaultGet = (seriesId, videoId) => envelope(getRecord(seriesId, videoId), scope);
  const commitUpdate = (seriesId, videoId, request) => {
    if (request.expected_workspace_id !== scope.workspace_id || request.expected_actor_id !== scope.actor_id) {
      throw Object.assign(new Error("Fake mutation owner mismatch"), { status: 403 });
    }
    const receiptKey = `${recordKey(scope, seriesId, videoId)}/${request.mutation_id}`;
    const previous = receipts.get(receiptKey);
    if (previous) {
      if (previous.body !== JSON.stringify(request)) throw new Error("Fake UUID reused with a different mutation body");
      return structuredClone(previous.envelope);
    }
    const before = getRecord(seriesId, videoId);
    if (request.expected_version !== before.version) throw Object.assign(new Error("Fake version conflict"), { status: 409 });
    const reading = { ...before.reading };
    for (const [tool, position] of Object.entries(request.reading ?? {})) {
      if (position === null) delete reading[tool];
      else reading[tool] = { ...position, source_version: request.source_version };
    }
    const after = { ...before, version: before.version + 1, reading, last_studied_at: STUDIED_AT, updated_at: STUDIED_AT };
    for (const name of ["position_seconds", "last_tool", "completed"]) {
      if (request[name] !== undefined) after[name] = request[name];
    }
    setRecord(after);
    transport.appliedUpdates += 1;
    const response = envelope(after, scope);
    receipts.set(receiptKey, { body: JSON.stringify(request), envelope: response });
    return structuredClone(response);
  };
  const endpoints = { resume: vi.fn(defaultResume), get: vi.fn(defaultGet), update: vi.fn(commitUpdate) };
  const api = {
    fetchJson: vi.fn(async (path, options = {}) => {
      if (path === "/api/learning/resume") {
        transport.resumeActive += 1;
        transport.resumeMaxActive = Math.max(transport.resumeMaxActive, transport.resumeActive);
        try { return await endpoints.resume(); }
        finally { transport.resumeActive -= 1; }
      }
      const matched = /^\/api\/videos\/([^/]+)\/([^/]+)\/learning-progress$/.exec(path);
      if (!matched) throw new Error(`Unexpected Fake learning route: ${path}`);
      const seriesId = decodeURIComponent(matched[1]);
      const videoId = decodeURIComponent(matched[2]);
      if (options.method === "PUT") return await endpoints.update(seriesId, videoId, JSON.parse(options.body), options);
      if (options.method && options.method !== "GET") throw new Error(`Unexpected Fake method: ${options.method}`);
      return await endpoints.get(seriesId, videoId);
    }),
  };
  const createController = () => {
    const controller = createLearningProgressController({
      api: createLearningProgressApi(api), storage, workspaceId: WORKSPACE, debounceMs: 60000,
      now: () => Date.parse("2026-11-23T04:00:00Z"),
      newMutationId: () => `00000000-0000-4000-8000-${String(++mutationNumber).padStart(12, "0")}`,
    });
    controllers.push(controller);
    return controller;
  };
  return { api, endpoints, transport, storage, createController, defaultResume, defaultGet, commitUpdate, getRecord, setRecord,
    setScope: (value) => { scope = { ...value }; } };
}

const hookProps = (fake, changes = {}) => ({ api: fake.api, storage: fake.storage, workspaceId: WORKSPACE,
  seriesId: null, videoId: null, resourceRevision: 1, ...changes });
const selectedProps = (fake, changes = {}) => hookProps(fake, { seriesId: "series-1", videoId: "video-1", ...changes });
const StrictWrapper = ({ children }) => <StrictMode>{children}</StrictMode>;

async function ready(controller) {
  await controller.refreshResume();
  await controller.load("series-1", "video-1");
}

beforeEach(() => {
  networkGuard = vi.fn(() => { throw new Error("This suite must not perform real HTTP"); });
  vi.stubGlobal("fetch", networkGuard);
});

afterEach(async () => {
  cleanup();
  controllers.splice(0).forEach((controller) => controller.dispose());
  await drain();
  expect(networkGuard).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("independent resume request admission and lifecycle invalidation", () => {
  it("joins concurrent reads but does not reuse a settled read forever", async () => {
    const fake = fixture(progress({ version: 1, last_studied_at: STUDIED_AT }));
    const controller = fake.createController();
    const held = deferred();
    fake.endpoints.resume.mockImplementation(() => held.promise);
    const reads = [controller.refreshResume(), controller.refreshResume(), controller.refreshResume()];
    await drain();
    const callsWhilePending = fake.endpoints.resume.mock.calls.length;
    const maxWhilePending = fake.transport.resumeMaxActive;
    fake.endpoints.resume.mockImplementation(fake.defaultResume);
    held.resolve(envelope(fake.getRecord()));
    await Promise.all(reads);
    await controller.refreshResume();
    expect(callsWhilePending).toBe(1);
    expect(maxWhilePending).toBe(1);
    expect(fake.endpoints.resume).toHaveBeenCalledTimes(2);
    expect(controller.getSnapshot().resumeLoading).toBe(false);
    expect(controller.getSnapshot().resume.version).toBe(1);
  });

  it("releases a failed read so a later explicit read can recover", async () => {
    const fake = fixture(progress({ version: 2, last_studied_at: STUDIED_AT }));
    const controller = fake.createController();
    fake.endpoints.resume.mockRejectedValueOnce(new Error("Fake offline read"));
    await controller.refreshResume();
    expect(controller.getSnapshot().resumeLoading).toBe(false);
    expect(controller.getSnapshot().resumeError).toContain("Fake offline read");
    await controller.refreshResume();
    expect(fake.endpoints.resume).toHaveBeenCalledTimes(2);
    expect(controller.getSnapshot().resume.version).toBe(2);
    expect(controller.getSnapshot().resumeError).toBe("");
  });

  it("releases an aborted active read without blocking a later read", async () => {
    const fake = fixture(progress({ version: 2, last_studied_at: STUDIED_AT }));
    const controller = fake.createController();
    fake.endpoints.resume.mockRejectedValueOnce(abortError());
    await controller.refreshResume();
    expect(controller.getSnapshot().resumeLoading).toBe(false);
    await controller.refreshResume();
    expect(fake.transport.resumeActive).toBe(0);
    expect(fake.endpoints.resume).toHaveBeenCalledTimes(2);
    expect(controller.getSnapshot().resume.version).toBe(2);
  });

  it.each(["success", "error", "abort"])("ignores a disposed read's late %s after activate without another read", async (outcome) => {
    const fake = fixture();
    const controller = fake.createController();
    const held = deferred();
    fake.endpoints.resume.mockImplementationOnce(() => held.promise);
    const oldRead = controller.refreshResume();
    await drain();
    expect(fake.endpoints.resume).toHaveBeenCalledTimes(1);
    controller.dispose();
    controller.activate();
    const stableSnapshot = controller.getSnapshot();
    const listener = vi.fn();
    controller.subscribe(listener);
    const storedBefore = [...fake.storage.values];
    const storageCallsBefore = fake.storage.setItem.mock.calls.length + fake.storage.removeItem.mock.calls.length;
    if (outcome === "success") held.resolve(envelope(progress({ version: 999, last_studied_at: STUDIED_AT })));
    else held.reject(outcome === "abort" ? abortError() : new Error("Fake old failure"));
    await oldRead;
    await drain();
    expect(controller.getSnapshot()).toBe(stableSnapshot);
    expect(listener).not.toHaveBeenCalled();
    expect(controller.getSnapshot().owner).toBeNull();
    expect([...fake.storage.values]).toEqual(storedBefore);
    expect(fake.storage.setItem.mock.calls.length + fake.storage.removeItem.mock.calls.length).toBe(storageCallsBefore);
  });

  it("does not let an old finally release a newer pending read's admission", async () => {
    const fake = fixture();
    const controller = fake.createController();
    const oldHeld = deferred();
    const newHeld = deferred();
    fake.endpoints.resume.mockImplementationOnce(() => oldHeld.promise).mockImplementationOnce(() => newHeld.promise);
    const oldRead = controller.refreshResume();
    await drain();
    controller.dispose();
    controller.activate();
    const newRead = controller.refreshResume();
    await drain();
    const snapshotBeforeOld = controller.getSnapshot();
    oldHeld.resolve(envelope(progress({ version: 999, last_studied_at: STUDIED_AT })));
    await oldRead;
    expect(controller.getSnapshot()).toBe(snapshotBeforeOld);
    expect(controller.getSnapshot().resumeLoading).toBe(true);
    const joinedRead = controller.refreshResume();
    await drain();
    const callsBeforeRelease = fake.endpoints.resume.mock.calls.length;
    newHeld.resolve(envelope(progress({ version: 6, last_studied_at: STUDIED_AT })));
    await Promise.all([newRead, joinedRead]);
    expect(callsBeforeRelease).toBe(2);
    expect(controller.getSnapshot().resume.version).toBe(6);
    expect(controller.getSnapshot().resumeLoading).toBe(false);
  });

  it.each(["success", "error"])("isolates actor A to B to A from an old A video's late %s", async (outcome) => {
    const fake = fixture(progress({ version: 1, last_studied_at: STUDIED_AT }));
    const controller = fake.createController();
    await controller.refreshResume();
    const held = deferred();
    fake.endpoints.get.mockImplementationOnce(() => held.promise);
    const oldLoad = controller.load("series-1", "video-1");
    await drain();
    const secondOwner = { ...OWNER, actor_id: "student-B" };
    fake.setScope(secondOwner);
    fake.setRecord(progress({ version: 2, last_studied_at: STUDIED_AT }));
    await controller.refreshResume({ fresh: true });
    expect(controller.getSnapshot().owner.actor_id).toBe("student-B");
    expect(controller.getSnapshot().resumeLoading).toBe(false);
    fake.setScope(OWNER);
    fake.setRecord(progress({ version: 3, position_seconds: 30, last_studied_at: STUDIED_AT }));
    await controller.refreshResume({ fresh: true });
    await controller.load("series-1", "video-1");
    const stableSnapshot = controller.getSnapshot();
    if (outcome === "success") held.resolve(envelope(progress({ version: 999, position_seconds: 999 })));
    else held.reject(new Error("Fake first-A failure"));
    await oldLoad;
    expect(controller.getSnapshot()).toBe(stableSnapshot);
    expect(controller.getSnapshot().owner).toEqual(OWNER);
    expect(entry(controller).progress.version).toBe(3);
    expect(entry(controller).progress.position_seconds).toBe(30);
    expect(entry(controller).error).toBe("");
    expect(controller.getSnapshot().resumeLoading).toBe(false);
    expect(fake.storage.setItem).not.toHaveBeenCalled();
  });

  it("rejects a foreign workspace before restoring pending storage or adopting its record", async () => {
    const fake = fixture();
    const controller = fake.createController();
    const foreign = { ...OWNER, workspace_id: "workspace-foreign" };
    fake.setScope(foreign);
    fake.setRecord(progress({ version: 7, last_studied_at: STUDIED_AT }));
    fake.storage.values.set(pendingKey(foreign), JSON.stringify({ version: 1, owner: foreign, entries: {} }));
    const storedBefore = [...fake.storage.values];
    await controller.refreshResume();
    expect(controller.getSnapshot().owner).toBeNull();
    expect(controller.getSnapshot().resume).toBeNull();
    expect(controller.getSnapshot().resumeError).toContain("当前工作区");
    expect(controller.getSnapshot().resumeLoading).toBe(false);
    expect(fake.storage.getItem).not.toHaveBeenCalled();
    expect([...fake.storage.values]).toEqual(storedBefore);
    expect(fake.endpoints.update).not.toHaveBeenCalled();
  });

  it("keeps existing resume data and pending activity when a fresh read fails", async () => {
    const fake = fixture(progress({ version: 1, position_seconds: 10, last_studied_at: STUDIED_AT }));
    const controller = fake.createController();
    await ready(controller);
    controller.change("series-1", "video-1", { position_seconds: 200, last_tool: "preview" });
    const storedBefore = fake.storage.values.get(pendingKey());
    fake.endpoints.resume.mockRejectedValueOnce(new Error("Fake fresh read offline"));
    await controller.refreshResume({ fresh: true });
    expect(controller.getSnapshot().resume.position_seconds).toBe(200);
    expect(controller.getSnapshot().resumeError).toContain("Fake fresh read offline");
    expect(entry(controller).pendingFields.position_seconds).toBe(200);
    expect(entry(controller).pending).toBe(true);
    expect(fake.storage.values.get(pendingKey())).toBe(storedBefore);
    expect(fake.endpoints.update).not.toHaveBeenCalled();
  });

  it.each(["success", "error"])("coalesces forced freshness into one serial follow-up after a pending read's %s", async (outcome) => {
    const fake = fixture(progress({ version: 9, last_studied_at: STUDIED_AT }));
    const controller = fake.createController();
    const held = deferred();
    fake.endpoints.resume.mockImplementationOnce(() => held.promise);
    const initialRead = controller.refreshResume();
    await drain();
    const freshReads = [controller.refreshResume({ fresh: true }), controller.refreshResume({ fresh: true }), controller.refreshResume({ fresh: true })];
    await drain();
    const callsBeforeRelease = fake.endpoints.resume.mock.calls.length;
    if (outcome === "success") held.resolve(envelope(progress({ version: 1, last_studied_at: STUDIED_AT })));
    else held.reject(new Error("Fake superseded read failure"));
    await Promise.all([initialRead, ...freshReads]);
    await drain();
    expect(callsBeforeRelease).toBe(1);
    expect(fake.endpoints.resume).toHaveBeenCalledTimes(2);
    expect(fake.transport.resumeMaxActive).toBe(1);
    expect(controller.getSnapshot().resume.version).toBe(9);
    expect(controller.getSnapshot().resumeLoading).toBe(false);
    expect(controller.getSnapshot().resumeError).toBe("");
  });

  it("serializes a post-write fresh read behind an already-sent pre-write read", async () => {
    const fake = fixture(progress({ version: 1, position_seconds: 10, last_studied_at: STUDIED_AT }));
    const controller = fake.createController();
    await ready(controller);
    const staleEnvelope = envelope(fake.getRecord());
    const held = deferred();
    fake.endpoints.resume.mockImplementationOnce(() => held.promise);
    const staleRead = controller.refreshResume();
    await drain();
    controller.change("series-1", "video-1", { position_seconds: 70, last_tool: "preview" });
    expect(entry(controller).pendingFields.position_seconds).toBe(70);
    const saved = await controller.flush("series-1", "video-1");
    await drain();
    const callsBeforeRelease = fake.endpoints.resume.mock.calls.length;
    const activeBeforeRelease = fake.transport.resumeActive;
    const acknowledged = entry(controller).progress.position_seconds;
    held.resolve(staleEnvelope);
    await staleRead;
    await drain();
    expect(saved).toBe(true);
    expect(acknowledged).toBe(70);
    expect(callsBeforeRelease).toBe(2);
    expect(activeBeforeRelease).toBe(1);
    expect(fake.endpoints.resume).toHaveBeenCalledTimes(3);
    expect(fake.transport.resumeMaxActive).toBe(1);
    expect(controller.getSnapshot().resume.position_seconds).toBe(70);
    expect(controller.getSnapshot().resume.version).toBe(2);
    expect(entry(controller).pending).toBe(false);
    expect(fake.transport.appliedUpdates).toBe(1);
    expect(fake.storage.values.has(pendingKey())).toBe(false);
  });

  it("resumes a committed-but-unacknowledged save with the same durable UUID after dispose and activate", async () => {
    const fake = fixture();
    const controller = fake.createController();
    await ready(controller);
    controller.change("series-1", "video-1", { position_seconds: 43, last_tool: "preview" });
    const heldAck = deferred();
    fake.endpoints.update.mockImplementationOnce(async (...args) => {
      const committedReceipt = fake.commitUpdate(...args);
      await heldAck.promise;
      return committedReceipt;
    });
    const oldSave = controller.flush("series-1", "video-1");
    await drain();
    const storedMutation = JSON.parse(fake.storage.values.get(pendingKey())).entries[RESOURCE].inflight.payload;
    expect(fake.transport.appliedUpdates).toBe(1);
    expect(entry(controller).pending).toBe(true);
    controller.dispose();
    controller.activate();
    const savingAfterActivation = entry(controller).saving;
    const listener = vi.fn();
    controller.subscribe(listener);
    await controller.retry("series-1", "video-1");
    await drain();
    const stableSnapshot = controller.getSnapshot();
    const listenerCallsBeforeOldAck = listener.mock.calls.length;
    const storedBeforeOldAck = [...fake.storage.values];
    heldAck.resolve();
    expect(await oldSave).toBe(false);
    await drain();
    expect(savingAfterActivation).toBe(false);
    expect(fake.endpoints.update).toHaveBeenCalledTimes(2);
    expect(fake.endpoints.update.mock.calls[1][2]).toEqual(storedMutation);
    expect(fake.endpoints.update.mock.calls[1][2].mutation_id).toBe(fake.endpoints.update.mock.calls[0][2].mutation_id);
    expect(fake.transport.appliedUpdates).toBe(1);
    expect(entry(controller).progress.position_seconds).toBe(43);
    expect(entry(controller).pending).toBe(false);
    expect(controller.getSnapshot()).toBe(stableSnapshot);
    expect(listener.mock.calls.length).toBe(listenerCallsBeforeOldAck);
    expect([...fake.storage.values]).toEqual(storedBeforeOldAck);
    expect(fake.storage.values.has(pendingKey())).toBe(false);
  });

  it("resets an old video's loading flag on reactivation without accepting its late payload", async () => {
    const fake = fixture(progress({ version: 1, last_studied_at: STUDIED_AT }));
    const controller = fake.createController();
    await controller.refreshResume();
    const held = deferred();
    fake.endpoints.get.mockImplementationOnce(() => held.promise);
    const oldLoad = controller.load("series-1", "video-1");
    await drain();
    controller.dispose();
    controller.activate();
    const loadingAfterActivation = entry(controller).loading;
    const stableSnapshot = controller.getSnapshot();
    const listener = vi.fn();
    controller.subscribe(listener);
    held.resolve(envelope(progress({ version: 999, position_seconds: 999 })));
    await oldLoad;
    expect(controller.getSnapshot()).toBe(stableSnapshot);
    expect(listener).not.toHaveBeenCalled();
    await controller.load("series-1", "video-1");
    expect(loadingAfterActivation).toBe(false);
    expect(entry(controller).loading).toBe(false);
    expect(entry(controller).progress.version).toBe(1);
    expect(entry(controller).progress.position_seconds).toBe(0);
  });
});

describe("independent hook navigation, events and binding lifecycles", () => {
  it("sends one initial home read under StrictMode without manufacturing learning", async () => {
    const fake = fixture();
    const mounted = renderHook((props) => useLearningProgress(props), { initialProps: hookProps(fake), wrapper: StrictWrapper });
    await settleHook();
    await waitFor(() => expect(mounted.result.current.resumeLoading).toBe(false));
    expect(fake.endpoints.resume).toHaveBeenCalledTimes(1);
    expect(fake.transport.resumeMaxActive).toBe(1);
    expect(fake.endpoints.get).not.toHaveBeenCalled();
    expect(fake.endpoints.update).not.toHaveBeenCalled();
    expect(fake.storage.setItem).not.toHaveBeenCalled();
    expect(mounted.result.current.resume).toBeNull();
  });

  it("loads selected resources read-only and refreshes home only on a real return boundary", async () => {
    const fake = fixture();
    const mounted = renderHook((props) => useLearningProgress(props), { initialProps: hookProps(fake) });
    await settleHook();
    const initialHomeCalls = fake.endpoints.resume.mock.calls.length;
    mounted.rerender(selectedProps(fake));
    await settleHook();
    await waitFor(() => expect(mounted.result.current.current.ready).toBe(true));
    const selectedGetCalls = fake.endpoints.get.mock.calls.length;
    expect(fake.endpoints.resume.mock.calls.length).toBe(initialHomeCalls);
    expect(mounted.result.current.current.progress.completed).toBe(false);
    expect(mounted.result.current.current.progress.last_studied_at).toBeNull();
    expect(mounted.result.current.resume).toBeNull();
    mounted.rerender(selectedProps(fake, { resourceRevision: 2 }));
    await settleHook();
    expect(fake.endpoints.get.mock.calls.length).toBe(selectedGetCalls + 1);
    expect(fake.endpoints.resume.mock.calls.length).toBe(initialHomeCalls);
    mounted.rerender(hookProps(fake, { resourceRevision: 2 }));
    await settleHook();
    expect(fake.endpoints.resume.mock.calls.length).toBe(initialHomeCalls + 1);
    expect(fake.endpoints.update).not.toHaveBeenCalled();
    expect(fake.storage.setItem).not.toHaveBeenCalled();
  });

  it("does not send an initial resume request if synchronously unmounted before dispatch", async () => {
    const fake = fixture();
    const mounted = renderHook((props) => useLearningProgress(props), { initialProps: hookProps(fake) });
    mounted.unmount();
    await drain();
    expect(fake.endpoints.resume).not.toHaveBeenCalled();
    expect(fake.endpoints.get).not.toHaveBeenCalled();
    expect(fake.endpoints.update).not.toHaveBeenCalled();
  });

  it("ignores an already-sent old request after unmount and remount with identical bindings", async () => {
    const fake = fixture(progress({ version: 2, position_seconds: 20, last_studied_at: STUDIED_AT }));
    const held = deferred();
    fake.endpoints.resume.mockImplementationOnce(() => held.promise);
    const oldMounted = renderHook((props) => useLearningProgress(props), { initialProps: hookProps(fake) });
    await settleHook();
    expect(fake.endpoints.resume.mock.calls.length).toBeGreaterThanOrEqual(1);
    oldMounted.unmount();
    const mounted = renderHook((props) => useLearningProgress(props), { initialProps: hookProps(fake) });
    await settleHook();
    await waitFor(() => expect(mounted.result.current.resume?.version).toBe(2));
    const stableResume = mounted.result.current.resume;
    held.resolve(envelope(progress({ version: 999, position_seconds: 999, last_studied_at: STUDIED_AT })));
    await settleHook();
    expect(mounted.result.current.resume).toBe(stableResume);
    expect(mounted.result.current.resume.position_seconds).toBe(20);
    expect(fake.storage.setItem).not.toHaveBeenCalled();
    expect(fake.endpoints.update).not.toHaveBeenCalled();
  });

  it("retries a pending save on online with its original mutation UUID", async () => {
    const fake = fixture();
    const mounted = renderHook((props) => useLearningProgress(props), { initialProps: selectedProps(fake) });
    await settleHook();
    await waitFor(() => expect(mounted.result.current.current.ready).toBe(true));
    fake.endpoints.update.mockRejectedValueOnce(new Error("Fake save offline"));
    await act(async () => {
      mounted.result.current.current.trackPlayback(91);
      await mounted.result.current.current.save();
    });
    expect(mounted.result.current.current.pending).toBe(true);
    const originalPayload = fake.endpoints.update.mock.calls[0][2];
    expect(JSON.parse(fake.storage.values.get(pendingKey())).entries[RESOURCE].inflight.payload).toEqual(originalPayload);
    await act(async () => { window.dispatchEvent(new Event("online")); await drain(); });
    await waitFor(() => expect(mounted.result.current.current.pending).toBe(false));
    expect(fake.endpoints.update).toHaveBeenCalledTimes(2);
    expect(fake.endpoints.update.mock.calls[1][2]).toEqual(originalPayload);
    expect(fake.transport.appliedUpdates).toBe(1);
    expect(mounted.result.current.current.progress.position_seconds).toBe(91);
    expect(mounted.result.current.current.progress.completed).toBe(false);
    expect(fake.storage.values.has(pendingKey())).toBe(false);
  });

  it.each(["visibilitychange", "pagehide"])("flushes on %s with keepalive and detaches event handlers after unmount", async (eventName) => {
    const fake = fixture();
    const mounted = renderHook((props) => useLearningProgress(props), { initialProps: selectedProps(fake) });
    await settleHook();
    await waitFor(() => expect(mounted.result.current.current.ready).toBe(true));
    act(() => { mounted.result.current.current.trackPlayback(55); });
    const visibility = vi.spyOn(document, "visibilityState", "get").mockReturnValue("hidden");
    await act(async () => {
      const target = eventName === "pagehide" ? window : document;
      target.dispatchEvent(new Event(eventName));
      await drain();
    });
    await waitFor(() => expect(mounted.result.current.current.pending).toBe(false));
    expect(fake.endpoints.update).toHaveBeenCalledTimes(1);
    const putCall = fake.api.fetchJson.mock.calls.find(([, options]) => options?.method === "PUT");
    expect(putCall[1].keepalive).toBe(true);
    visibility.mockReturnValue("visible");
    const readsBeforeVisible = fake.endpoints.resume.mock.calls.length;
    await act(async () => { document.dispatchEvent(new Event("visibilitychange")); await drain(); });
    expect(fake.endpoints.resume.mock.calls.length).toBe(readsBeforeVisible + 1);
    mounted.unmount();
    const callsAfterUnmount = fake.api.fetchJson.mock.calls.length;
    window.dispatchEvent(new Event("online"));
    window.dispatchEvent(new Event("pagehide"));
    document.dispatchEvent(new Event("visibilitychange"));
    await drain();
    expect(fake.api.fetchJson.mock.calls.length).toBe(callsAfterUnmount);
  });

  it("isolates API object A to B to the same A from the first A's delayed response", async () => {
    const first = fixture(progress({ version: 3, last_studied_at: STUDIED_AT }));
    const second = fixture(progress({ version: 2, last_studied_at: STUDIED_AT }));
    const held = deferred();
    first.endpoints.resume.mockImplementationOnce(() => held.promise);
    const mounted = renderHook((props) => useLearningProgress(props), { initialProps: hookProps(first) });
    await settleHook();
    mounted.rerender(hookProps(first, { api: second.api }));
    await settleHook();
    await waitFor(() => expect(mounted.result.current.resume?.version).toBe(2));
    mounted.rerender(hookProps(first));
    await settleHook();
    await waitFor(() => expect(mounted.result.current.resume?.version).toBe(3));
    const stableResume = mounted.result.current.resume;
    held.resolve(envelope(progress({ version: 999, last_studied_at: STUDIED_AT })));
    await settleHook();
    expect(mounted.result.current.resume).toBe(stableResume);
    expect(first.endpoints.update).not.toHaveBeenCalled();
    expect(second.endpoints.update).not.toHaveBeenCalled();
    expect(first.storage.setItem).not.toHaveBeenCalled();
  });

  it("isolates workspace one to two to one on the same API from the first workspace's delayed response", async () => {
    const fake = fixture(progress({ version: 1, last_studied_at: STUDIED_AT }));
    const held = deferred();
    fake.endpoints.resume.mockImplementationOnce(() => held.promise);
    const mounted = renderHook((props) => useLearningProgress(props), { initialProps: hookProps(fake) });
    await settleHook();
    const secondScope = { ...OWNER, workspace_id: "workspace-2" };
    fake.setScope(secondScope);
    fake.setRecord(progress({ version: 2, last_studied_at: STUDIED_AT }));
    mounted.rerender(hookProps(fake, { workspaceId: secondScope.workspace_id }));
    await settleHook();
    await waitFor(() => expect(mounted.result.current.resume?.version).toBe(2));
    expect(mounted.result.current.owner.workspace_id).toBe("workspace-2");
    fake.setScope(OWNER);
    fake.setRecord(progress({ version: 3, last_studied_at: STUDIED_AT }));
    mounted.rerender(hookProps(fake));
    await settleHook();
    await waitFor(() => expect(mounted.result.current.resume?.version).toBe(3));
    const stableResume = mounted.result.current.resume;
    held.resolve(envelope(progress({ version: 999, last_studied_at: STUDIED_AT })));
    await settleHook();
    expect(mounted.result.current.resume).toBe(stableResume);
    expect(mounted.result.current.owner).toEqual(OWNER);
    expect(fake.endpoints.update).not.toHaveBeenCalled();
    expect(fake.storage.setItem).not.toHaveBeenCalled();
  });
});
