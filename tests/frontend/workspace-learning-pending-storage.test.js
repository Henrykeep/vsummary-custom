import { afterEach, describe, expect, it, vi } from "vitest";
import { createLearningProgressController } from "@workspace/workspace/model/learningProgressController";

const owner = { workspace_id: "storage-workspace", actor_id: "learner" };
const pendingKey = (scope = owner) => `vsummary.learning.pending.v1:${scope.workspace_id}:${scope.actor_id}`;
const resource = "course/lesson";
const controllers = [];
const envelope = (progress, scope = owner) => ({ scope, progress });
const progress = (changes = {}) => ({ series_id: "course", video_id: "lesson", version: 0, current_source_version: 1,
  source_version: 1, position_seconds: 0, reading: {}, last_tool: "preview", completed: false,
  last_studied_at: null, updated_at: null, ...changes });

function fixture() {
  let scope = owner;
  let sequence = 0;
  const records = new Map();
  const values = new Map();
  const receipts = new Map();
  const storage = { getItem: vi.fn(key => values.get(key) ?? null), setItem: vi.fn((key, value) => values.set(key, value)),
    removeItem: vi.fn(key => values.delete(key)) };
  const current = (videoId) => records.get(`${scope.actor_id}/${videoId}`) ?? progress({ video_id: videoId });
  const api = { resume: vi.fn(async () => envelope(null, scope)), get: vi.fn(async (_series, videoId) => envelope(current(videoId), scope)),
    update: vi.fn(async (_series, videoId, payload) => {
      if (receipts.has(payload.mutation_id)) return receipts.get(payload.mutation_id);
      const before = current(videoId);
      if (before.version !== payload.expected_version) throw Object.assign(new Error("version conflict"), {
        status: 409, detail: { conflict_fields: ["position_seconds"], current: envelope(before, scope) },
      });
      const next = { ...before, version: before.version + 1 };
      for (const name of ["position_seconds", "completed", "last_tool"]) if (payload[name] !== undefined) next[name] = payload[name];
      records.set(`${scope.actor_id}/${videoId}`, next);
      const response = envelope(next, scope);
      receipts.set(payload.mutation_id, response);
      return response;
    }) };
  const create = () => {
    const controller = createLearningProgressController({ api, storage, workspaceId: owner.workspace_id, debounceMs: 60000,
      newMutationId: () => `00000000-0000-4000-8000-${String(++sequence).padStart(12, "0")}` });
    controllers.push(controller);
    return controller;
  };
  const ready = async (controller, videoId = "lesson") => { await controller.refreshResume(); await controller.load("course", videoId); };
  const offline = async (controller, videoId = "lesson", seconds = 8) => {
    api.update.mockRejectedValueOnce(new TypeError("offline"));
    controller.change("course", videoId, { position_seconds: seconds });
    await controller.flush("course", videoId);
  };
  return { create, ready, offline, storage, values, api, setScope: next => { scope = next; } };
}

afterEach(() => { controllers.splice(0).forEach(controller => controller.dispose()); vi.restoreAllMocks(); });

describe("conservative pending snapshot ownership", () => {
  it.each(["lesson", "other-lesson"])("preserves an offline snapshot when another controller saves %s", async videoId => {
    const fake = fixture();
    const first = fake.create();
    const second = fake.create();
    await fake.ready(first);
    await fake.ready(second, videoId);
    await fake.offline(first);
    const original = fake.values.get(pendingKey());
    second.change("course", videoId, { completed: true });
    expect(second.getSnapshot().storageError).toContain("另一份待同步记录");
    await second.flush("course", videoId);
    expect(fake.values.get(pendingKey())).toBe(original);
    expect(second.getSnapshot().storageError).toBe("");
    const reopened = fake.create();
    await fake.ready(reopened);
    expect(reopened.getSnapshot().entries[resource].pendingFields.position_seconds).toBe(8);
    expect(fake.values.get(pendingKey())).toBe(original);
  });

  it("keeps both in-memory edits and the first durable snapshot when both requests fail", async () => {
    const fake = fixture();
    const first = fake.create();
    const second = fake.create();
    await fake.ready(first);
    await fake.ready(second);
    await fake.offline(first);
    const original = fake.values.get(pendingKey());
    await fake.offline(second, "lesson", 24);
    expect(fake.values.get(pendingKey())).toBe(original);
    expect(second.getSnapshot().entries[resource].pendingFields.position_seconds).toBe(24);
    expect(second.getSnapshot().storageError).toContain("请保持页面并重试保存");
    const originalRequest = fake.api.update.mock.calls[1][2];
    await second.retry("course", "lesson");
    expect(fake.api.update.mock.calls[2][2]).toEqual(originalRequest);
    expect(fake.values.get(pendingKey())).toBe(original);
    expect(second.getSnapshot().storageError).toBe("");
  });

  it("does not delete a newer snapshot after restoring and acknowledging the same older mutation", async () => {
    const fake = fixture();
    const first = fake.create();
    await fake.ready(first);
    await fake.offline(first);
    const second = fake.create();
    await fake.ready(second);
    first.change("course", "lesson", { position_seconds: 20 });
    const newer = fake.values.get(pendingKey());
    await second.flush("course", "lesson");
    expect(fake.values.get(pendingKey())).toBe(newer);
    expect(second.getSnapshot().entries[resource].pending).toBe(false);
    expect(second.getSnapshot().storageError).toBe("");
    await first.flush("course", "lesson");
    expect(first.getSnapshot().entries[resource].pendingFields.position_seconds).toBe(20);
    await first.flush("course", "lesson");
    expect(fake.values.has(pendingKey())).toBe(false);
  });

  it("can preserve new pending work after the previous owner safely empties storage", async () => {
    const fake = fixture();
    const first = fake.create();
    const second = fake.create();
    await fake.ready(first);
    await fake.ready(second, "other-lesson");
    await fake.offline(first);
    await fake.offline(second, "other-lesson", 30);
    expect(second.getSnapshot().storageError).not.toBe("");
    await first.retry("course", "lesson");
    expect(fake.values.has(pendingKey())).toBe(false);
    second.change("course", "other-lesson", { position_seconds: 40 });
    expect(second.getSnapshot().storageError).toBe("");
    expect(JSON.parse(fake.values.get(pendingKey())).entries["course/other-lesson"].pending.position_seconds).toBe(40);
  });

  it.each(["malformed", "mixed"])("does not claim or partly restore a %s snapshot", async kind => {
    const fake = fixture();
    const first = fake.create();
    await fake.ready(first);
    await fake.offline(first);
    const saved = JSON.parse(fake.values.get(pendingKey()));
    saved.entries["course/broken"] = { ...saved.entries[resource], videoId: "broken", baseVersion: -1 };
    const original = kind === "malformed" ? "not json" : JSON.stringify(saved);
    fake.values.set(pendingKey(), original);
    first.dispose();
    const second = fake.create();
    await fake.ready(second);
    expect(second.getSnapshot().entries[resource].pending).toBe(false);
    expect(second.getSnapshot().storageError).toContain("未能读取或校验");
    second.change("course", "lesson", { completed: true });
    await second.flush("course", "lesson");
    expect(fake.values.get(pendingKey())).toBe(original);
  });

  it("does not treat a storage read failure as permission to overwrite", async () => {
    const fake = fixture();
    const first = fake.create();
    const second = fake.create();
    await fake.ready(first);
    await fake.ready(second, "other-lesson");
    await fake.offline(first);
    const original = fake.values.get(pendingKey());
    fake.storage.getItem.mockImplementationOnce(() => { throw new Error("blocked"); });
    second.change("course", "other-lesson", { completed: true });
    expect(second.getSnapshot().storageError).toContain("请保持此页");
    expect(fake.values.get(pendingKey())).toBe(original);
    await second.flush("course", "other-lesson");
    expect(fake.values.get(pendingKey())).toBe(original);
  });

  it("does not claim a replaced snapshot when write verification fails", async () => {
    const fake = fixture();
    const controller = fake.create();
    await fake.ready(controller);
    const foreign = JSON.stringify({ version: 1, owner, entries: {} });
    fake.storage.setItem.mockImplementationOnce(key => fake.values.set(key, foreign));
    controller.change("course", "lesson", { position_seconds: 8 });
    expect(controller.getSnapshot().storageError).toContain("请保持此页");
    await controller.flush("course", "lesson");
    expect(fake.values.get(pendingKey())).toBe(foreign);
    expect(controller.getSnapshot().entries[resource].pending).toBe(false);
  });

  it("does not retain stale ownership when a new durable edit follows a clean foreign acknowledgement", async () => {
    const fake = fixture();
    const first = fake.create();
    const second = fake.create();
    await fake.ready(first);
    await fake.ready(second, "other-lesson");
    await fake.offline(first);
    await fake.offline(second, "other-lesson", 24);
    await second.retry("course", "other-lesson");
    expect(second.getSnapshot().storageError).toBe("");
    await first.retry("course", "lesson");
    expect(fake.values.has(pendingKey())).toBe(false);
    second.change("course", "other-lesson", { position_seconds: 32 });
    expect(second.getSnapshot().storageError).toBe("");
    expect(JSON.parse(fake.values.get(pendingKey())).entries["course/other-lesson"].pending.position_seconds).toBe(32);
  });

  it("keeps server version conflicts and original mutation payloads instead of merging local writers", async () => {
    const fake = fixture();
    const first = fake.create();
    const second = fake.create();
    await fake.ready(first);
    await fake.ready(second);
    await fake.offline(first);
    await fake.offline(second, "lesson", 24);
    const originalRequest = fake.api.update.mock.calls[1][2];
    await first.retry("course", "lesson");
    await second.retry("course", "lesson");
    expect(second.getSnapshot().entries[resource].conflict).toBeTruthy();
    expect(second.getSnapshot().entries[resource].pendingFields.position_seconds).toBe(24);
    expect(fake.api.update.mock.calls.at(-1)[2]).toEqual(originalRequest);
    expect(JSON.parse(fake.values.get(pendingKey())).entries[resource].inflight.payload).toEqual(originalRequest);
  });

  it("restores storage ownership separately when the authenticated actor changes and returns", async () => {
    const fake = fixture();
    const controller = fake.create();
    await fake.ready(controller);
    await fake.offline(controller);
    const firstSnapshot = fake.values.get(pendingKey());
    const otherOwner = { ...owner, actor_id: "other-learner" };
    fake.setScope(otherOwner);
    await fake.ready(controller);
    await fake.offline(controller, "lesson", 32);
    const secondSnapshot = fake.values.get(pendingKey(otherOwner));
    expect(fake.values.get(pendingKey())).toBe(firstSnapshot);
    fake.setScope(owner);
    await fake.ready(controller);
    await controller.retry("course", "lesson");
    expect(fake.values.has(pendingKey())).toBe(false);
    expect(fake.values.get(pendingKey(otherOwner))).toBe(secondSnapshot);
  });
});
