import { afterEach, describe, expect, it, vi } from "vitest";
import { createLearningProgressController } from "@workspace/workspace/model/learningProgressController";
import { normalizeStoredLearningEntry } from "@workspace/workspace/model/learningPendingValidation";

const owner = { workspace_id: "workspace", actor_id: "student" };
const resource = "course/lesson";
const pendingKey = "vsummary.learning.pending.v1:workspace:student";
const controllers = [];
const reading = { anchor_id: "topic-1", anchor_label: "模块化", ordinal: 1, offset_ratio: 0.2,
  content_version: "sha256:body-1", source_version: 2 };
const progress = (changes = {}) => ({ series_id: "course", video_id: "lesson", version: 0, current_source_version: 2,
  source_version: 2, reading: {}, position_seconds: 0, last_tool: "preview", completed: false,
  last_studied_at: null, updated_at: null, ...changes });

function storedEntry() {
  return { seriesId: "course", videoId: "lesson", pending: { position_seconds: 42 }, revisions: { position_seconds: 1 },
    baseVersion: 0, sequence: 1, localStudiedAt: "2026-11-26T01:00:00Z", conflict: null,
    inflight: { payload: { mutation_id: "00000000-0000-4000-8000-000000000001", expected_workspace_id: owner.workspace_id,
      expected_actor_id: owner.actor_id, expected_version: 0, source_version: 2, position_seconds: 42 }, revisions: { position_seconds: 1 } } };
}

function fixture(stored) {
  const values = new Map([[pendingKey, JSON.stringify({ version: 1, owner, entries: stored })]]);
  let server = progress();
  const storage = { getItem: key => values.get(key) ?? null, setItem: vi.fn((key, value) => values.set(key, value)),
    removeItem: vi.fn(key => values.delete(key)) };
  const api = { resume: vi.fn(async () => ({ scope: owner, progress: null })),
    get: vi.fn(async () => ({ scope: owner, progress: server })),
    update: vi.fn(async (_series, _video, payload) => {
      server = { ...server, version: server.version + 1 };
      for (const name of ["position_seconds", "completed", "last_tool"]) if (payload[name] !== undefined) server[name] = payload[name];
      for (const [tool, value] of Object.entries(payload.reading ?? {})) server.reading[tool] = value && { ...value, source_version: payload.source_version };
      return { scope: owner, progress: server };
    }) };
  const controller = createLearningProgressController({ api, storage, workspaceId: owner.workspace_id, debounceMs: 60000,
    newMutationId: () => "00000000-0000-4000-8000-000000000002" });
  controllers.push(controller);
  return { controller, api, storage, values, ready: async () => { await controller.refreshResume(); await controller.load("course", "lesson"); } };
}

afterEach(() => controllers.splice(0).forEach(controller => controller.dispose()));

describe("persisted learning mutation validation", () => {
  it("keeps the original pending request intact", () => {
    const stored = storedEntry();
    const original = structuredClone(stored);
    const restored = normalizeStoredLearningEntry(resource, stored, owner);
    expect(restored).toEqual(original);
    expect(restored.inflight.payload).toBe(stored.inflight.payload);
    expect(stored).toEqual(original);
  });

  it.each([
    ["invalid revision type", value => { value.revisions = "bad"; }],
    ["null revisions", value => { value.revisions = null; }],
    ["array revisions", value => { value.revisions = []; }],
    ["missing pending revision", value => { value.revisions = {}; }],
    ["phantom pending revision", value => { value.revisions.completed = 1; }],
    ["zero revision", value => { value.revisions.position_seconds = 0; }],
    ["negative revision", value => { value.revisions.position_seconds = -1; }],
    ["fractional revision", value => { value.revisions.position_seconds = 0.5; }],
    ["unsafe revision", value => { value.revisions.position_seconds = Number.MAX_SAFE_INTEGER + 1; }],
    ["revision beyond sequence", value => { value.revisions.position_seconds = 2; }],
    ["missing operation revisions", value => { delete value.inflight.revisions; }],
    ["string operation revisions", value => { value.inflight.revisions = "bad"; }],
    ["untransmitted operation field", value => { value.pending.completed = true; value.revisions.completed = 1; value.inflight.revisions.completed = 1; }],
    ["same revision but different value", value => { value.pending.position_seconds = 84; }],
    ["operation newer than pending", value => { value.sequence = 2; value.inflight.revisions.position_seconds = 2; }],
    ["added field not newer than sent", value => { value.pending.completed = true; value.revisions.completed = 1; }],
    ["unknown payload field", value => { value.inflight.payload.admin = true; }],
    ["empty operation", value => { delete value.inflight.payload.position_seconds; value.inflight.revisions = {}; }],
    ["null scalar", value => { value.inflight.payload.position_seconds = null; }],
    ["invalid tool", value => { value.inflight.payload.last_tool = "bad"; }],
    ["negative source version", value => { value.inflight.payload.source_version = -1; }],
    ["wrong base version", value => { value.inflight.payload.expected_version = 4; }],
    ["wrong identity", value => { value.inflight.payload.expected_actor_id = "another"; }],
    ["bad mutation identifier", value => { value.inflight.payload.mutation_id = true; }],
    ["empty mutation identifier", value => { value.inflight.payload.mutation_id = ""; }],
    ["unknown conflict fields", value => { value.conflict = { code: "learning_progress_conflict", fields: [42] }; }],
    ["invalid study timestamp", value => { value.localStudiedAt = { toString: null }; }],
  ])("rejects %s instead of acknowledging or altering the stored request", (_label, alter) => {
    const stored = storedEntry();
    alter(stored);
    const original = structuredClone(stored);
    expect(() => normalizeStoredLearningEntry(resource, stored, owner)).toThrow();
    expect(stored).toEqual(original);
  });

  it("accepts a newer pending field and extra changes made after the original send", () => {
    const stored = storedEntry();
    stored.pending = { position_seconds: 84, completed: true };
    stored.revisions = { position_seconds: 2, completed: 3 };
    stored.sequence = 3;
    expect(normalizeStoredLearningEntry(resource, stored, owner)).toEqual(stored);
  });

  it.each([null, reading])("accepts original reading changes without depending on JSON property order (%j)", position => {
    const stored = storedEntry();
    stored.pending = { "reading.overview": position };
    stored.revisions = { "reading.overview": 1 };
    stored.inflight.revisions = { "reading.overview": 1 };
    delete stored.inflight.payload.position_seconds;
    const reversed = position && Object.fromEntries(Object.entries(position).filter(([name]) => name !== "source_version").reverse());
    stored.inflight.payload.reading = { overview: reversed };
    expect(normalizeStoredLearningEntry(resource, stored, owner)).toEqual(stored);
    if (position) {
      stored.pending = { "reading.overview": { ...position, source_version: 3 } };
      expect(() => normalizeStoredLearningEntry(resource, stored, owner)).toThrow();
      stored.revisions["reading.overview"] = 2;
      stored.sequence = 2;
      expect(normalizeStoredLearningEntry(resource, stored, owner)).toEqual(stored);
    }
  });

  it("rebuilds truly absent local revisions only when no request has been sent", () => {
    const stored = storedEntry();
    delete stored.revisions;
    stored.inflight = null;
    stored.pending.completed = true;
    const restored = normalizeStoredLearningEntry(resource, stored, owner);
    expect(Object.keys(restored.revisions).sort()).toEqual(["completed", "position_seconds"]);
    expect(new Set(Object.values(restored.revisions)).size).toBe(2);
    expect(Math.min(...Object.values(restored.revisions))).toBeGreaterThan(stored.sequence);
    expect(restored.sequence).toBe(Math.max(...Object.values(restored.revisions)));
    expect(stored).not.toHaveProperty("revisions");
    stored.sequence = Number.MAX_SAFE_INTEGER;
    expect(() => normalizeStoredLearningEntry(resource, stored, owner)).toThrow();
  });

  it("recovers absent top-level revisions only from provably identical original request fields", () => {
    const stored = storedEntry();
    delete stored.revisions;
    expect(normalizeStoredLearningEntry(resource, stored, owner).revisions).toEqual(stored.inflight.revisions);
    stored.pending.position_seconds = 84;
    expect(() => normalizeStoredLearningEntry(resource, stored, owner)).toThrow();
    stored.pending.position_seconds = 42;
    stored.pending.completed = true;
    expect(() => normalizeStoredLearningEntry(resource, stored, owner)).toThrow();
  });

  it("counts reading text limits by Unicode characters like the server contract", () => {
    const stored = storedEntry();
    stored.inflight = null;
    stored.pending = { "reading.overview": { ...reading, anchor_id: "😀".repeat(256), anchor_label: "😀".repeat(512) } };
    stored.revisions = { "reading.overview": 1 };
    expect(normalizeStoredLearningEntry(resource, stored, owner).pending).toEqual(stored.pending);
    stored.pending["reading.overview"].anchor_label += "😀";
    expect(() => normalizeStoredLearningEntry(resource, stored, owner)).toThrow();
  });
});

describe("durable recovery acknowledgement safety", () => {
  it.each([
    value => { value.revisions = "bad"; },
    value => { delete value.inflight.revisions; },
    value => { value.pending.completed = true; value.revisions.completed = 1; value.inflight.revisions.completed = 1; },
    value => { value.pending.position_seconds = 84; },
    value => { value.localStudiedAt = { toString: null }; },
  ])("rejects an invalid entry before restoring any other lesson or sending a request", async alter => {
    const broken = storedEntry();
    alter(broken);
    const valid = { ...storedEntry(), seriesId: "another-course", inflight: null };
    const fake = fixture({ "another-course/lesson": valid, [resource]: broken });
    const original = fake.values.get(pendingKey);
    await fake.ready();
    expect(fake.controller.getSnapshot().storageError).toContain("未能读取或校验");
    expect(fake.controller.getSnapshot().entries["another-course/lesson"]).toBeUndefined();
    expect(fake.controller.getSnapshot().entries[resource].pending).toBe(false);
    await fake.controller.flushAll();
    expect(fake.api.update).not.toHaveBeenCalled();
    expect(fake.values.get(pendingKey)).toBe(original);
    expect(() => fake.controller.change("course", "lesson", { completed: true })).not.toThrow();
    await fake.controller.flush("course", "lesson");
    expect(fake.values.get(pendingKey)).toBe(original);
  });

  it("replays the original payload and only clears sent fields at the original revision", async () => {
    const stored = storedEntry();
    stored.pending = { position_seconds: 84, completed: true };
    stored.revisions = { position_seconds: 2, completed: 3 };
    stored.sequence = 3;
    const originalPayload = JSON.stringify(stored.inflight.payload);
    const fake = fixture({ [resource]: stored });
    await fake.ready();
    expect(await fake.controller.flush("course", "lesson")).toBe(true);
    expect(JSON.stringify(fake.api.update.mock.calls[0][2])).toBe(originalPayload);
    expect(fake.controller.getSnapshot().entries[resource].pendingFields).toEqual({ position_seconds: 84, completed: true });
    expect(await fake.controller.flush("course", "lesson")).toBe(true);
    expect(fake.controller.getSnapshot().entries[resource].pending).toBe(false);
    expect(fake.values.has(pendingKey)).toBe(false);
  });

  it("keeps an older source-version request unchanged for server-side idempotent resolution", async () => {
    const stored = storedEntry();
    stored.inflight.payload.source_version = 1;
    const fake = fixture({ [resource]: stored });
    await fake.ready();
    await fake.controller.flush("course", "lesson");
    expect(fake.api.update).toHaveBeenCalledWith("course", "lesson", stored.inflight.payload, {});
  });

  it("does not partly apply an edit that would overflow the local revision counter", async () => {
    const stored = storedEntry();
    stored.inflight = null;
    stored.sequence = Number.MAX_SAFE_INTEGER - 1;
    stored.revisions.position_seconds = stored.sequence;
    const fake = fixture({ [resource]: stored });
    await fake.ready();
    const before = fake.values.get(pendingKey);
    expect(fake.controller.change("course", "lesson", { position_seconds: 84, completed: true })).toBe(false);
    expect(fake.controller.getSnapshot().entries[resource].pendingFields).toEqual({ position_seconds: 42 });
    expect(fake.controller.getSnapshot().entries[resource].error).toContain("本机学习记录编号");
    expect(fake.values.get(pendingKey)).toBe(before);
    expect(fake.api.update).not.toHaveBeenCalled();
  });
});
