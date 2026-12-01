import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createLearningProgressController } from "@workspace/workspace/model/learningProgressController";
import { useLearningProgress } from "@workspace/workspace/model/useLearningProgress";

const owner = { workspace_id: "learning-scheduling-workspace", actor_id: "learner" };
const progress = (changes = {}) => ({ series_id: "course-1", video_id: "lesson-1", version: 0,
  current_source_version: 1, source_version: 1, position_seconds: 0, reading: {}, last_tool: "ai-summary",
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
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key) };
};
const controllers = [];

function hookFixture(initial = {}) {
  const api = { fetchJson: vi.fn(async (path) => path === "/api/learning/resume" ? envelope(null)
    : envelope(progress({ series_id: path.split("/")[3], video_id: path.split("/")[4] }))) };
  const storage = memoryStorage();
  const hook = renderHook((selection) => useLearningProgress({ api, storage, workspaceId: owner.workspace_id, ...selection }),
    { initialProps: initial });
  const resumeReads = () => api.fetchJson.mock.calls.filter(([path]) => path === "/api/learning/resume").length;
  const lessonReads = () => api.fetchJson.mock.calls.filter(([path, options]) => path.endsWith("/learning-progress") && !options?.method).length;
  return { api, hook, resumeReads, lessonReads };
}

function controllerFixture() {
  const api = { resume: vi.fn(async () => envelope(null)), get: vi.fn(async () => envelope(progress())),
    update: vi.fn(async () => envelope(progress({ version: 1, position_seconds: 240, last_studied_at: "2026-11-23T02:00:00Z" }))) };
  const controller = createLearningProgressController({ api, storage: memoryStorage(), workspaceId: owner.workspace_id,
    debounceMs: 60000, newMutationId: () => "00000000-0000-4000-8000-000000000023" });
  controllers.push(controller);
  return { controller, api };
}

async function settleHook() {
  await act(async () => { await Promise.resolve(); await Promise.resolve(); });
}

afterEach(() => {
  cleanup();
  controllers.splice(0).forEach((controller) => controller.dispose());
  vi.restoreAllMocks();
});

describe("learning request scheduling", () => {
  it("reads resume once on the bookshelf and does not repeat after initial owner confirmation", async () => {
    const { hook, resumeReads, lessonReads, api } = hookFixture();
    await waitFor(() => expect(hook.result.current.owner).toEqual(owner));
    await settleHook();
    expect(resumeReads()).toBe(1);
    expect(lessonReads()).toBe(0);
    expect(api.fetchJson.mock.calls.some(([, options]) => options?.method)).toBe(false);
  });

  it("does not refresh the bookshelf for unrelated rerenders or resource revision changes", async () => {
    const { hook, resumeReads } = hookFixture({ resourceRevision: 1 });
    await waitFor(() => expect(hook.result.current.owner).toEqual(owner));
    hook.rerender({ resourceRevision: 2 });
    hook.rerender({ resourceRevision: 3 });
    await settleHook();
    expect(resumeReads()).toBe(1);
  });

  it("refreshes once when returning from a course to the bookshelf", async () => {
    const { hook, resumeReads } = hookFixture({ seriesId: "course-1" });
    await waitFor(() => expect(hook.result.current.owner).toEqual(owner));
    hook.rerender({});
    await settleHook();
    expect(resumeReads()).toBe(2);
    hook.rerender({ resourceRevision: 2 });
    await settleHook();
    expect(resumeReads()).toBe(2);
  });

  it("loads the selected lesson once but still reloads a revised or different lesson", async () => {
    const { hook, resumeReads, lessonReads } = hookFixture({ seriesId: "course-1", videoId: "lesson-1", resourceRevision: 1 });
    await waitFor(() => expect(hook.result.current.current?.ready).toBe(true));
    await settleHook();
    expect(resumeReads()).toBe(1);
    expect(lessonReads()).toBe(1);
    hook.rerender({ seriesId: "course-1", videoId: "lesson-1", resourceRevision: 2 });
    await waitFor(() => expect(lessonReads()).toBe(2));
    hook.rerender({ seriesId: "course-1", videoId: "lesson-2", resourceRevision: 2 });
    await waitFor(() => expect(hook.result.current.current?.progress?.video_id).toBe("lesson-2"));
    expect(lessonReads()).toBe(3);
    hook.rerender({});
    await settleHook();
    expect(resumeReads()).toBe(2);
  });

  it("shares an in-flight resume read without caching a completed response", async () => {
    const { controller, api } = controllerFixture();
    const response = deferred();
    api.resume.mockImplementationOnce(() => response.promise);
    const first = controller.refreshResume();
    const second = controller.refreshResume();
    await Promise.resolve();
    expect(api.resume).toHaveBeenCalledTimes(1);
    response.resolve(envelope(null));
    await Promise.all([first, second]);
    expect(controller.getSnapshot().resumeLoading).toBe(false);
    await controller.refreshResume();
    expect(api.resume).toHaveBeenCalledTimes(2);
  });

  it("clears a failed shared read and allows an actual retry", async () => {
    const { controller, api } = controllerFixture();
    const response = deferred();
    api.resume.mockImplementationOnce(() => response.promise);
    const first = controller.refreshResume();
    const second = controller.refreshResume();
    await Promise.resolve();
    response.reject(new TypeError("offline scheduling test"));
    await Promise.all([first, second]);
    expect(api.resume).toHaveBeenCalledTimes(1);
    expect(controller.getSnapshot()).toMatchObject({ resumeLoading: false, resumeError: "offline scheduling test" });
    await controller.refreshResume();
    expect(api.resume).toHaveBeenCalledTimes(2);
    expect(controller.getSnapshot()).toMatchObject({ owner, resumeLoading: false, resumeError: "" });
  });

  it("coalesces fresh requests into one follow-up after an already dispatched read", async () => {
    const { controller, api } = controllerFixture();
    const response = deferred();
    api.resume.mockImplementationOnce(() => response.promise);
    const initial = controller.refreshResume();
    await Promise.resolve();
    const second = controller.refreshResume({ fresh: true });
    const third = controller.refreshResume({ fresh: true });
    expect(api.resume).toHaveBeenCalledTimes(1);
    response.resolve(envelope(null));
    await Promise.all([initial, second, third]);
    expect(api.resume).toHaveBeenCalledTimes(2);
    expect(controller.getSnapshot().resumeLoading).toBe(false);
  });

  it("does not schedule an extra follow-up when the first read has not been sent yet", async () => {
    const { controller, api } = controllerFixture();
    await Promise.all([controller.refreshResume(), controller.refreshResume({ fresh: true })]);
    expect(api.resume).toHaveBeenCalledTimes(1);
  });

  it("reads fresh resume state after a save even when an earlier read is still pending", async () => {
    const { controller, api } = controllerFixture();
    await controller.refreshResume();
    await controller.load("course-1", "lesson-1");
    const staleResponse = deferred();
    api.resume.mockImplementationOnce(() => staleResponse.promise).mockResolvedValue(envelope(progress({
      series_id: "course-2", video_id: "lesson-2", last_studied_at: "2026-11-23T03:00:00Z", version: 4,
    })));
    const oldRead = controller.refreshResume();
    await Promise.resolve();
    controller.change("course-1", "lesson-1", { position_seconds: 240 });
    expect(await controller.flush("course-1", "lesson-1")).toBe(true);
    staleResponse.resolve(envelope(progress({ series_id: "course-3", video_id: "lesson-3", last_studied_at: "2026-11-22T01:00:00Z" })));
    await oldRead;
    await waitFor(() => expect(controller.getSnapshot().resume?.video_id).toBe("lesson-2"));
    expect(api.resume).toHaveBeenCalledTimes(3);
    expect(controller.getSnapshot().entries["course-1/lesson-1"].progress.position_seconds).toBe(240);
    expect(controller.getSnapshot().entries["course-1/lesson-1"].pending).toBe(false);
  });

  it("retries an initially unbound lesson read once after resume confirms a different actor", async () => {
    const { controller, api } = controllerFixture();
    const currentOwner = { ...owner, actor_id: "current-learner" };
    const oldResponse = deferred();
    api.get.mockImplementationOnce(() => oldResponse.promise).mockResolvedValue(envelope(progress({ version: 2, position_seconds: 120 }), currentOwner));
    api.resume.mockResolvedValue(envelope(null, currentOwner));
    const initialRead = controller.load("course-1", "lesson-1");
    await Promise.resolve();
    expect(api.get).toHaveBeenCalledTimes(1);
    await controller.refreshResume();
    oldResponse.resolve(envelope(progress({ version: 999, position_seconds: 999 }), owner));
    expect(await initialRead).toBe(true);
    expect(api.get).toHaveBeenCalledTimes(2);
    expect(controller.getSnapshot().owner).toEqual(currentOwner);
    expect(controller.getSnapshot().entries["course-1/lesson-1"]).toMatchObject({ loading: false, error: "",
      progress: { version: 2, position_seconds: 120 } });
    expect(api.update).not.toHaveBeenCalled();
  });

  it("does not repeatedly retry an actor mismatch after the request is already owner-bound", async () => {
    const { controller, api } = controllerFixture();
    await controller.refreshResume();
    api.get.mockResolvedValue(envelope(progress({ version: 999 }), { ...owner, actor_id: "other-learner" }));
    expect(await controller.load("course-1", "lesson-1")).toBe(false);
    expect(api.get).toHaveBeenCalledTimes(1);
    expect(controller.getSnapshot().owner).toEqual(owner);
    expect(controller.getSnapshot().entries["course-1/lesson-1"]).toMatchObject({ loading: false, progress: null });
    expect(controller.getSnapshot().entries["course-1/lesson-1"].error).toContain("学习账号已变化");
    expect(api.update).not.toHaveBeenCalled();
  });
});
