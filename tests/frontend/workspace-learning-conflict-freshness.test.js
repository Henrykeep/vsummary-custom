import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLearningProgressController } from "@workspace/workspace/model/learningProgressController";

const owner = { workspace_id: "freshness-workspace", actor_id: "freshness-learner" };
const resource = "course/lesson";
const storageKey = `vsummary.learning.pending.v1:${owner.workspace_id}:${owner.actor_id}`;
const controllers = [];
let forbiddenFetch;

function reading(changes = {}) {
  return { anchor_id: "server-section", anchor_label: "服务器小节", ordinal: 2, offset_ratio: 0.3,
    content_version: "body-1", source_version: 1, ...changes };
}

function progress(changes = {}) {
  return { series_id: "course", video_id: "lesson", version: 0, current_source_version: 1, source_version: 1,
    position_seconds: 0, reading: {}, last_tool: "preview", completed: false, last_studied_at: null, updated_at: null, ...changes };
}

function envelope(value, scope = owner) {
  return { scope: { ...scope }, progress: structuredClone(value) };
}

function deferred() {
  let resolve;
  const promise = new Promise((complete) => { resolve = complete; });
  return { promise, resolve };
}

function fixture() {
  let server = progress();
  let mutation = 0;
  const values = new Map();
  const storage = { getItem: vi.fn((key) => values.get(key) ?? null),
    setItem: vi.fn((key, value) => values.set(key, value)), removeItem: vi.fn((key) => values.delete(key)) };
  const api = {
    resume: vi.fn(async () => envelope(null)),
    get: vi.fn(async () => envelope(server)),
    update: vi.fn(async (_series, _video, request) => {
      server = { ...server, version: server.version + 1 };
      for (const name of ["position_seconds", "last_tool", "completed"]) {
        if (request[name] !== undefined) server[name] = request[name];
      }
      for (const [tool, position] of Object.entries(request.reading ?? {})) {
        if (position) server.reading[tool] = { ...position, source_version: request.source_version };
        else delete server.reading[tool];
      }
      return envelope(server);
    }),
  };
  const create = () => {
    const controller = createLearningProgressController({ api, storage, workspaceId: owner.workspace_id, debounceMs: 60000,
      newMutationId: () => `00000000-0000-4000-8000-${String(++mutation).padStart(12, "0")}` });
    controllers.push(controller);
    return controller;
  };
  const controller = create();
  const entry = (target = controller) => target.getSnapshot().entries[resource];
  const stored = () => JSON.parse(values.get(storageKey)).entries[resource];
  const startConflict = async () => {
    await controller.refreshResume();
    await controller.load("course", "lesson");
    controller.change("course", "lesson", { position_seconds: 8, completed: true,
      reading: { "ai-summary": reading({ anchor_id: "local-section", anchor_label: "我的小节", offset_ratio: 0.1 }) } });
    server = progress({ version: 1, position_seconds: 90, reading: { "ai-summary": reading() } });
    api.update.mockRejectedValueOnce(Object.assign(new Error("另一窗口更新了相同学习位置"), {
      status: 409, code: "learning_progress_conflict", detail: { conflict_fields: ["position_seconds"], current: envelope(server) },
    }));
    await controller.flush("course", "lesson");
    api.update.mockClear();
    api.get.mockClear();
    api.resume.mockClear();
  };
  return { api, storage, values, controller, create, entry, stored, startConflict,
    server: () => structuredClone(server), setServer: (value) => { server = structuredClone(value); } };
}

beforeEach(() => {
  forbiddenFetch = vi.fn(() => { throw new Error("Conflict freshness tests cannot access real data"); });
  vi.stubGlobal("fetch", forbiddenFetch);
});

afterEach(() => {
  controllers.splice(0).forEach((controller) => controller.dispose());
  expect(forbiddenFetch).not.toHaveBeenCalled();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const remoteChanges = [
  ["record version", (record) => { record.version += 1; }],
  ["playback position without a version bump", (record) => { record.position_seconds = 180; }],
  ["completion without a version bump", (record) => { record.completed = true; }],
  ["last tool without a version bump", (record) => { record.last_tool = "overview"; }],
  ["current source version", (record) => { record.current_source_version += 1; }],
  ["record source version", (record) => { record.source_version += 1; }],
  ["reading anchor", (record) => { record.reading["ai-summary"].anchor_id = "other-section"; }],
  ["reading label", (record) => { record.reading["ai-summary"].anchor_label = "新的小节名称"; }],
  ["reading ordinal", (record) => { record.reading["ai-summary"].ordinal += 1; }],
  ["reading offset", (record) => { record.reading["ai-summary"].offset_ratio = 0.8; }],
  ["reading content version", (record) => { record.reading["ai-summary"].content_version = "body-2"; }],
  ["reading source version", (record) => { record.reading["ai-summary"].source_version += 1; }],
  ["added reader position", (record) => { record.reading.overview = reading({ anchor_id: "overview-section" }); }],
  ["removed reader position", (record) => { delete record.reading["ai-summary"]; }],
];

describe.each(["mine", "server"])("freshness of an explicit %s conflict decision", (choice) => {
  it.each(remoteChanges)("requires another comparison after the %s changes", async (_label, changeServer) => {
    const fake = fixture();
    await fake.startConflict();
    const before = structuredClone(fake.stored());
    const nextServer = fake.server();
    changeServer(nextServer);
    fake.setServer(nextServer);

    expect(await fake.controller.resolveConflict("course", "lesson", choice)).toBe(false);

    expect(fake.entry().conflict.current.progress).toEqual(nextServer);
    expect(fake.entry().pendingFields).toEqual(before.pending);
    expect(fake.entry().pending).toBe(true);
    expect(fake.entry().restoreRevision).toBe(0);
    expect(fake.entry().error).toContain("服务器学习记录已更新");
    expect(fake.entry().error).toContain("重新比较");
    expect(fake.stored()).toMatchObject({ pending: before.pending, baseVersion: before.baseVersion, inflight: before.inflight });
    expect(fake.api.update).not.toHaveBeenCalled();
    expect(fake.api.resume).not.toHaveBeenCalled();
  });

  it("allows a new explicit decision after the updated comparison has been shown", async () => {
    const fake = fixture();
    await fake.startConflict();
    fake.setServer({ ...fake.server(), version: 2, position_seconds: 180 });

    expect(await fake.controller.resolveConflict("course", "lesson", choice)).toBe(false);
    expect(fake.entry().conflict.current.progress.position_seconds).toBe(180);
    expect(await fake.controller.resolveConflict("course", "lesson", choice)).toBe(true);

    expect(fake.entry().conflict).toBeNull();
    expect(fake.entry().pending).toBe(false);
    if (choice === "mine") {
      expect(fake.api.update).toHaveBeenCalledExactlyOnceWith("course", "lesson", expect.objectContaining({ expected_version: 2, position_seconds: 8, completed: true }), {});
      expect(fake.entry().progress.position_seconds).toBe(8);
    } else {
      expect(fake.api.update).not.toHaveBeenCalled();
      expect(fake.entry().progress.position_seconds).toBe(180);
      expect(fake.entry().restoreRevision).toBe(1);
    }
  });

  it("accepts an unchanged semantic snapshot despite reordered keys or display-only metadata", async () => {
    const fake = fixture();
    await fake.startConflict();
    const unchanged = Object.fromEntries(Object.entries(fake.server()).reverse());
    unchanged.reading["ai-summary"] = Object.fromEntries(Object.entries(unchanged.reading["ai-summary"]).reverse());
    unchanged.video_title = "改名后的课程";
    unchanged.updated_at = "2026-11-26T02:00:00Z";
    fake.setServer(unchanged);

    expect(await fake.controller.resolveConflict("course", "lesson", choice)).toBe(true);
    expect(fake.entry().conflict).toBeNull();
  });

  it("requires restored conflicts without a comparison snapshot to be read before adoption", async () => {
    const fake = fixture();
    await fake.startConflict();
    const pending = structuredClone(fake.stored());
    fake.controller.dispose();
    const reopened = fake.create();
    await reopened.refreshResume();
    expect(fake.entry(reopened).conflict.current).toBeUndefined();

    expect(await reopened.resolveConflict("course", "lesson", choice)).toBe(false);

    expect(fake.entry(reopened).pendingFields).toEqual(pending.pending);
    expect(fake.stored().inflight).toEqual(pending.inflight);
    expect(fake.api.update).not.toHaveBeenCalled();
    await reopened.load("course", "lesson");
    expect(await reopened.resolveConflict("course", "lesson", choice)).toBe(true);
  });

  it("does not use a repeated stale GET to adopt an unreviewed newer resume snapshot", async () => {
    const fake = fixture();
    await fake.startConflict();
    const oldServer = fake.server();
    const newerServer = { ...oldServer, version: 2, position_seconds: 180 };
    const comparison = deferred();
    fake.api.get.mockImplementationOnce(() => comparison.promise);
    const adopting = fake.controller.resolveConflict("course", "lesson", choice);
    await Promise.resolve();
    fake.api.resume.mockResolvedValueOnce(envelope(newerServer));
    await fake.controller.refreshResume();
    comparison.resolve(envelope(oldServer));

    expect(await adopting).toBe(false);
    expect(fake.entry().conflict.current.progress).toEqual(newerServer);
    expect(fake.entry().pending).toBe(true);
    expect(fake.api.update).not.toHaveBeenCalled();
    fake.api.get.mockResolvedValueOnce(envelope(oldServer));
    expect(await fake.controller.resolveConflict("course", "lesson", choice)).toBe(false);
    expect(fake.entry().conflict.current.progress).toEqual(newerServer);
    expect(fake.api.update).not.toHaveBeenCalled();
    fake.setServer(newerServer);
    expect(await fake.controller.resolveConflict("course", "lesson", choice)).toBe(true);
  });

  it.each(["actor", "workspace", "series", "video"])("keeps pending data if the comparison belongs to another %s", async (identity) => {
    const fake = fixture();
    await fake.startConflict();
    const response = envelope(fake.server());
    if (identity === "actor") response.scope.actor_id = "another-learner";
    if (identity === "workspace") response.scope.workspace_id = "another-workspace";
    if (identity === "series") response.progress.series_id = "another-course";
    if (identity === "video") response.progress.video_id = "another-lesson";
    fake.api.get.mockResolvedValueOnce(response);

    expect(await fake.controller.resolveConflict("course", "lesson", choice)).toBe(false);
    expect(fake.entry().pending).toBe(true);
    expect(fake.entry().conflict.current.scope).toEqual(owner);
    expect(fake.entry().conflict.current.progress.series_id).toBe("course");
    expect(fake.entry().conflict.current.progress.video_id).toBe("lesson");
    expect(fake.api.update).not.toHaveBeenCalled();
  });
});

it("keeps a newly rejected server version conflicted after a successful comparison rather than retrying it automatically", async () => {
  const fake = fixture();
  await fake.startConflict();
  const changedDuringWrite = { ...fake.server(), version: 2, position_seconds: 180 };
  fake.api.update.mockRejectedValueOnce(Object.assign(new Error("另一窗口再次更新了学习位置"), {
    status: 409, code: "learning_progress_conflict", detail: { conflict_fields: ["position_seconds"], current: envelope(changedDuringWrite) },
  }));

  expect(await fake.controller.resolveConflict("course", "lesson", "mine")).toBe(false);

  expect(fake.api.update).toHaveBeenCalledExactlyOnceWith("course", "lesson", expect.objectContaining({ expected_version: 1, position_seconds: 8 }), {});
  expect(fake.entry().conflict.current.progress).toEqual(changedDuringWrite);
  expect(fake.entry().pendingFields.position_seconds).toBe(8);
  expect(fake.entry().pending).toBe(true);
});
