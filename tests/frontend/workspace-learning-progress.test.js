import { afterEach, describe, expect, it, vi } from "vitest";
import { createLearningProgressController } from "@workspace/workspace/model/learningProgressController";
import { createLearningProgressApi, normalizeLearningEnvelope } from "@workspace/workspace/model/learningProgressApi";
import { createWorkspaceApi } from "@workspace/workspace/model/workspaceApi";

const owner = { workspace_id: "workspace-1", actor_id: "student" };
const reading = (label = "DDS") => ({ anchor_id: "section-2", anchor_label: label, ordinal: 1,
  offset_ratio: 0.25, content_version: "sha256:body-1", source_version: 3 });
const progress = (changes = {}) => ({ series_id: "series-1", video_id: "video-1", video_title: "DDS", series_title: "机器人入门",
  version: 0, current_source_version: 3, source_version: 3, position_seconds: 0, reading: {}, last_tool: "ai-summary",
  completed: false, last_studied_at: null, updated_at: null, ...changes });
const envelope = (value, scope = owner) => ({ scope, progress: value });
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => { resolve = resolvePromise; reject = rejectPromise; });
  return { promise, resolve, reject };
};
const memoryStorage = () => {
  const values = new Map();
  return { values, getItem: vi.fn((key) => values.get(key) ?? null), setItem: vi.fn((key, value) => values.set(key, value)),
    removeItem: vi.fn((key) => values.delete(key)) };
};
const controllers = [];
function fixture(initial = progress()) {
  let server = structuredClone(initial);
  let number = 0;
  const storage = memoryStorage();
  const api = {
    resume: vi.fn(async () => envelope(server.last_studied_at && !server.completed ? server : null)),
    get: vi.fn(async () => envelope(structuredClone(server))),
    update: vi.fn(async (_seriesId, _videoId, request) => {
      const { reading: changes, position_seconds: seconds, last_tool: tool, completed } = request;
      server = { ...server, version: server.version + 1, last_studied_at: "2026-11-22T02:00:00+00:00",
        reading: { ...server.reading, ...Object.fromEntries(Object.entries(changes ?? {}).map(([kind, value]) => [kind, value && { ...value, source_version: request.source_version }])) } };
      if (seconds !== undefined) server.position_seconds = seconds;
      if (tool !== undefined) server.last_tool = tool;
      if (completed !== undefined) server.completed = completed;
      return envelope(structuredClone(server));
    }),
  };
  const create = (otherStorage = storage) => {
    const controller = createLearningProgressController({ api, storage: otherStorage, workspaceId: "workspace-1",
      newMutationId: () => `00000000-0000-4000-8000-${String(++number).padStart(12, "0")}`, now: () => Date.parse("2026-11-22T02:00:00Z") });
    controllers.push(controller);
    return controller;
  };
  const controller = create();
  return { controller, create, storage, api, setServer: (value) => { server = value; }, getServer: () => server };
}
const current = (controller, key = "series-1/video-1") => controller.getSnapshot().entries[key];
async function load(controller) {
  await controller.refreshResume();
  await controller.load("series-1", "video-1");
}
afterEach(() => { controllers.splice(0).forEach((controller) => controller.dispose()); vi.useRealTimers(); });

describe("server learning positions and pending recovery", () => {
  it("only reads on initialization and never converts generation or selection into learning", async () => {
    const { controller, storage, api } = fixture();
    await load(controller);
    expect(api.update).not.toHaveBeenCalled();
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(controller.getSnapshot().resume).toBeNull();
    expect(current(controller).progress.completed).toBe(false);
  });

  it("restores SQL state in another browser with empty local storage", async () => {
    const { controller, create, storage, api } = fixture(progress({ version: 2, position_seconds: 390,
      reading: { "ai-summary": reading() }, last_studied_at: "2026-11-21T03:00:00Z" }));
    await load(controller);
    const emptyBrowser = memoryStorage();
    const other = create(emptyBrowser);
    await load(other);
    expect(current(other).progress.position_seconds).toBe(390);
    expect(current(other).progress.reading["ai-summary"].anchor_label).toBe("DDS");
    expect(other.getSnapshot().resume.video_id).toBe("video-1");
    expect(emptyBrowser.setItem).not.toHaveBeenCalled();
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(api.update).not.toHaveBeenCalled();
  });

  it("debounces actual activity and does not mark a video-end position completed", async () => {
    vi.useFakeTimers();
    const { controller, api } = fixture();
    await load(controller);
    controller.change("series-1", "video-1", { position_seconds: 380, last_tool: "preview" });
    controller.change("series-1", "video-1", { position_seconds: 390, last_tool: "preview" });
    expect(api.update).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(2100);
    expect(api.update).toHaveBeenCalledTimes(1);
    expect(api.update.mock.calls[0][2]).toMatchObject({ position_seconds: 390, expected_actor_id: "student", expected_workspace_id: "workspace-1" });
    expect(api.update.mock.calls[0][2]).not.toHaveProperty("completed");
    controller.change("series-1", "video-1", { position_seconds: 600 });
    await controller.flush("series-1", "video-1");
    expect(current(controller).progress.completed).toBe(false);
    expect(controller.getSnapshot().resume.video_id).toBe("video-1");
  });

  it("preserves an offline pending request through reopening and retries the same mutation", async () => {
    const { controller, create, api, storage } = fixture();
    await load(controller);
    api.update.mockRejectedValueOnce(new TypeError("offline"));
    controller.change("series-1", "video-1", { position_seconds: 390, last_tool: "preview" });
    expect(await controller.flush("series-1", "video-1")).toBe(false);
    const firstRequest = api.update.mock.calls[0][2];
    expect(current(controller).pending).toBe(true);
    expect(storage.values.size).toBe(1);
    controller.dispose();
    const reopened = create();
    await load(reopened);
    expect(current(reopened).progress.position_seconds).toBe(390);
    expect(current(reopened).pending).toBe(true);
    await reopened.retry("series-1", "video-1");
    expect(api.update.mock.calls[1][2]).toEqual(firstRequest);
    expect(current(reopened).pending).toBe(false);
    expect(storage.values.size).toBe(0);
  });

  it("keeps newer positions pending while an older save is in flight", async () => {
    const { controller, api, setServer } = fixture();
    await load(controller);
    const response = deferred();
    api.update.mockImplementationOnce(() => response.promise);
    controller.change("series-1", "video-1", { position_seconds: 42 });
    const first = controller.flush("series-1", "video-1");
    controller.change("series-1", "video-1", { position_seconds: 84 });
    setServer(progress({ version: 1, position_seconds: 42, last_studied_at: "2026-11-22T02:00:00Z" }));
    response.resolve(envelope(progress({ version: 1, position_seconds: 42 })));
    await first;
    expect(current(controller).progress.position_seconds).toBe(84);
    expect(current(controller).pending).toBe(true);
    await controller.flush("series-1", "video-1");
    expect(api.update.mock.calls[1][2]).toMatchObject({ position_seconds: 84, expected_version: 1 });
    expect(current(controller).pending).toBe(false);
  });

  it("does not let a delayed GET roll back a newer acknowledged save", async () => {
    const { controller, api } = fixture();
    await load(controller);
    controller.change("series-1", "video-1", { position_seconds: 390 });
    await controller.flush("series-1", "video-1");
    const delayed = deferred();
    api.get.mockImplementationOnce(() => delayed.promise);
    const pendingGet = controller.load("series-1", "video-1");
    delayed.resolve(envelope(progress({ version: 0, position_seconds: 0 })));
    await pendingGet;
    expect(current(controller).progress.version).toBe(1);
    expect(current(controller).progress.position_seconds).toBe(390);
  });

  it("requires an explicit conflict choice and never auto-overwrites the other browser", async () => {
    vi.useFakeTimers();
    const { controller, api, setServer } = fixture();
    await load(controller);
    controller.change("series-1", "video-1", { position_seconds: 84 });
    const latest = progress({ version: 1, position_seconds: 390 });
    setServer(latest);
    api.update.mockRejectedValueOnce(Object.assign(new Error("同一位置已变化"), { status: 409, code: "learning_progress_conflict",
      detail: { conflict_fields: ["position_seconds"], current: envelope(latest) } }));
    await controller.flush("series-1", "video-1");
    expect(current(controller).progress.position_seconds).toBe(84);
    expect(current(controller).conflict.current.progress.position_seconds).toBe(390);
    await vi.advanceTimersByTimeAsync(10000);
    await controller.retry("series-1", "video-1");
    expect(api.update).toHaveBeenCalledTimes(1);
    expect(await controller.resolveConflict("series-1", "video-1", "mine")).toBe(true);
    expect(api.update.mock.calls[1][2]).toMatchObject({ expected_version: 1, position_seconds: 84 });
    expect(current(controller).conflict).toBeNull();
  });

  it("does not resolve conflicts using an old snapshot when the comparison GET fails", async () => {
    const { controller, api } = fixture();
    await load(controller);
    controller.change("series-1", "video-1", { position_seconds: 84 });
    api.update.mockRejectedValueOnce(Object.assign(new Error("conflict"), { status: 409, code: "learning_progress_conflict",
      detail: { conflict_fields: ["position_seconds"], current: envelope(progress({ version: 1, position_seconds: 390 })) } }));
    await controller.flush("series-1", "video-1");
    api.get.mockRejectedValueOnce(new TypeError("offline comparison"));
    expect(await controller.resolveConflict("series-1", "video-1", "mine")).toBe(false);
    expect(api.update).toHaveBeenCalledTimes(1);
    expect(current(controller).pending).toBe(true);
  });

  it("adopts the server only on request and exposes a restoration revision without writing", async () => {
    const { controller, api, setServer } = fixture();
    await load(controller);
    controller.change("series-1", "video-1", { position_seconds: 84, completed: true });
    const server = progress({ version: 1, position_seconds: 390, completed: false });
    setServer(server);
    api.update.mockRejectedValueOnce(Object.assign(new Error("conflict"), { status: 409, code: "learning_progress_conflict",
      detail: { conflict_fields: ["position_seconds"], current: envelope(server) } }));
    await controller.flush("series-1", "video-1");
    expect(await controller.resolveConflict("series-1", "video-1", "server")).toBe(true);
    expect(current(controller).progress.position_seconds).toBe(390);
    expect(current(controller).progress.completed).toBe(false);
    expect(current(controller).restoreRevision).toBe(1);
    expect(current(controller).pending).toBe(false);
    expect(api.update).toHaveBeenCalledTimes(1);
  });

  it("refuses to force an old reading anchor into a changed source version", async () => {
    const { controller, api, setServer } = fixture();
    await load(controller);
    controller.change("series-1", "video-1", { reading: { "ai-summary": reading() }, last_tool: "ai-summary" });
    setServer(progress({ current_source_version: 4 }));
    await controller.load("series-1", "video-1");
    expect(await controller.flush("series-1", "video-1")).toBe(false);
    expect(current(controller).conflict.code).toBe("learning_content_changed");
    expect(current(controller).pendingFields["reading.ai-summary"].source_version).toBe(3);
    expect(await controller.resolveConflict("series-1", "video-1", "mine")).toBe(false);
    expect(api.update).not.toHaveBeenCalled();
  });

  it("isolates queue restoration by authenticated actor even on one reused host storage", async () => {
    const { controller, create, api, storage } = fixture();
    await load(controller);
    controller.change("series-1", "video-1", { position_seconds: 390 });
    api.update.mockRejectedValueOnce(new Error("offline"));
    await controller.flush("series-1", "video-1");
    controller.dispose();
    const newOwner = { ...owner, actor_id: "another-student" };
    api.resume.mockResolvedValue(envelope(null, newOwner));
    api.get.mockResolvedValue(envelope(progress(), newOwner));
    const otherAccount = create();
    await load(otherAccount);
    expect(current(otherAccount).progress.position_seconds).toBe(0);
    expect(current(otherAccount).pending).toBe(false);
    expect(storage.values.size).toBe(1);
    expect(api.update).toHaveBeenCalledTimes(1);
  });

  it("keeps A and B reading and playback requests attached to their own resource", async () => {
    const { controller, api } = fixture();
    await load(controller);
    api.get.mockResolvedValueOnce(envelope(progress({ series_id: "series-2", video_id: "video-2", current_source_version: 1 })));
    await controller.load("series-2", "video-2");
    controller.change("series-1", "video-1", { position_seconds: 390 });
    controller.change("series-2", "video-2", { reading: { overview: { ...reading("第二门课"), source_version: 1 } } });
    api.update.mockImplementation(async (seriesId, videoId, request) => envelope(progress({ series_id: seriesId, video_id: videoId,
      version: 1, current_source_version: request.source_version, position_seconds: request.position_seconds ?? 0,
      reading: request.reading ? { overview: { ...request.reading.overview, source_version: 1 } } : {} })));
    await controller.flushAll();
    expect(api.update.mock.calls.map((call) => call.slice(0, 2))).toEqual([["series-1", "video-1"], ["series-2", "video-2"]]);
    expect(current(controller).progress.position_seconds).toBe(390);
    expect(current(controller, "series-2/video-2").progress.reading.overview.anchor_label).toBe("第二门课");
  });

  it("excludes manually completed entries from the single resume candidate without selecting anything", async () => {
    const { controller } = fixture(progress({ version: 1, position_seconds: 390, last_studied_at: "2026-11-22T01:00:00Z" }));
    await load(controller);
    expect(controller.getSnapshot().resume.video_id).toBe("video-1");
    controller.change("series-1", "video-1", { completed: true });
    expect(controller.getSnapshot().resume).toBeNull();
    await controller.flush("series-1", "video-1");
    expect(controller.getSnapshot().resume).toBeNull();
  });

  it("warns when pending storage fails while preserving the in-memory update", async () => {
    const { controller, storage, api } = fixture();
    await load(controller);
    storage.setItem.mockImplementation(() => { throw new Error("quota exceeded"); });
    controller.change("series-1", "video-1", { position_seconds: 390 });
    expect(controller.getSnapshot().storageError).toMatch(/保持此页/);
    expect(current(controller).progress.position_seconds).toBe(390);
    await controller.flush("series-1", "video-1");
    expect(api.update).toHaveBeenCalledTimes(1);
    expect(current(controller).pending).toBe(false);
  });
});

describe("learning API contracts", () => {
  it("preserves structured learning conflicts from the real shared fetch helper", async () => {
    const conflict = { code: "learning_progress_conflict", message: "请比较学习记录", current: envelope(progress({ version: 4 })), conflict_fields: ["completed"] };
    const transport = { fetch: vi.fn().mockResolvedValue(new Response(JSON.stringify({ detail: conflict }), { status: 409 })), resourceUrl: (value) => value, dispose: vi.fn() };
    const api = createLearningProgressApi(createWorkspaceApi(transport));
    await expect(api.update("series-1", "video-1", {})).rejects.toMatchObject({ status: 409, code: "learning_progress_conflict", detail: conflict });
  });

  it("refuses malformed server pointers and versions before restoring them", () => {
    for (const value of [envelope(progress({ current_source_version: -1 })), envelope(progress({ reading: { overview: { ...reading(), ordinal: -2 } } })),
      envelope(progress(), { workspace_id: "workspace-1", actor_id: "" }), envelope(progress({ completed: "yes" }))]) {
      expect(() => normalizeLearningEnvelope(value)).toThrow();
    }
  });
});
