import { waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createLocalImportActions } from "@src/local-features/workspace/model/localImportActions";
import { createWorkspaceContentActionFactory } from "@workspace/workspace/model/workspaceContentActions";
import { createWorkspaceApi } from "@workspace/workspace/model/workspaceApi";
import { workspaceReducer } from "@workspace/workspace/model/workspaceReducer";

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => { resolve = resolvePromise; reject = rejectPromise; });
  return { promise, resolve, reject };
}

function fixture(coreOverrides = {}) {
  let receive;
  const task = { jobId: "import-job", seriesId: "series" };
  const series = { id: "series", title: "采样课程", videos: [{ id: "sampling" }] };
  const unsubscribe = vi.fn();
  const dispatch = vi.fn();
  const api = {
    importChaoxingCourse: vi.fn().mockResolvedValue(task),
    cancelChaoxingImport: vi.fn().mockResolvedValue({ status: "cancelled", job_id: task.jobId }),
  };
  const coreApi = {
    subscribeDurableJobProgress: vi.fn((_jobId, listener) => { receive = listener; return unsubscribe; }),
    loadJob: vi.fn().mockResolvedValue({ job_id: task.jobId, status: "running", cancel_requested: false, failure_detail: null }),
    toProgressSnapshot: createWorkspaceApi({}).toProgressSnapshot,
    ...coreOverrides,
  };
  const contentActions = { reloadWorkspaceLibrary: vi.fn().mockResolvedValue({ series: [series] }) };
  const actions = createLocalImportActions({ state: {}, dispatch, api, coreApi, contentActions });
  return { actions, api, coreApi, contentActions, dispatch, unsubscribe, task, series, receive: (snapshot) => receive(snapshot) };
}

describe("local import job lifetime", () => {
  it("never submits a job for an already aborted operation", async () => {
    const context = fixture();
    const controller = new AbortController();
    controller.abort();
    const outcome = context.actions.onImportChaoxingCourse("course", null, { signal: controller.signal });
    await expect(outcome).rejects.toMatchObject({ name: "AbortError" });
    expect(context.api.importChaoxingCourse).not.toHaveBeenCalled();
    expect(context.dispatch).not.toHaveBeenCalled();
  });

  it("settles UI waiting immediately and cancels a task whose identifier arrives after abort", async () => {
    const context = fixture();
    const creation = deferred();
    context.api.importChaoxingCourse.mockReturnValue(creation.promise);
    const controller = new AbortController();
    let failure;
    const outcome = context.actions.onImportChaoxingCourse("course", null, { signal: controller.signal }).catch((error) => { failure = error; });
    controller.abort();
    try {
      await waitFor(() => expect(failure).toMatchObject({ name: "AbortError" }), { timeout: 300 });
    } finally {
      creation.resolve(context.task);
    }
    await outcome;
    await waitFor(() => expect(context.api.cancelChaoxingImport).toHaveBeenCalledExactlyOnceWith(context.task.jobId));
    expect(context.coreApi.subscribeDurableJobProgress).not.toHaveBeenCalled();
    expect(context.dispatch).not.toHaveBeenCalled();
  });

  it("cleans an active subscription once and does not call an accepted cancellation a completed import", async () => {
    const context = fixture();
    context.api.cancelChaoxingImport.mockResolvedValue({ status: "running", job_id: context.task.jobId });
    const controller = new AbortController();
    let failure;
    const outcome = context.actions.onImportChaoxingCourse("course", null, { signal: controller.signal }).catch((error) => { failure = error; });
    await waitFor(() => expect(context.coreApi.subscribeDurableJobProgress).toHaveBeenCalledOnce());
    controller.abort();
    controller.abort();

    await waitFor(() => expect(failure).toMatchObject({ name: "AbortError" }), { timeout: 300 });
    await outcome;
    expect(context.api.cancelChaoxingImport).toHaveBeenCalledExactlyOnceWith(context.task.jobId);
    expect(context.unsubscribe).toHaveBeenCalledOnce();
    context.receive({ status: "completed" });
    expect(context.contentActions.reloadWorkspaceLibrary).not.toHaveBeenCalled();
  });

  it("closes the subscription even if its first terminal arrives synchronously", async () => {
    const context = fixture();
    context.coreApi.subscribeDurableJobProgress.mockImplementation((_jobId, receive) => {
      receive({ status: "completed", progress: 100 });
      return context.unsubscribe;
    });

    await expect(context.actions.onImportChaoxingCourse("course")).resolves.toEqual(context.series);
    expect(context.unsubscribe).toHaveBeenCalledOnce();
    expect(context.contentActions.reloadWorkspaceLibrary).toHaveBeenCalledOnce();
  });

  it("claims a terminal only once while its library refresh is pending", async () => {
    const context = fixture();
    const library = deferred();
    context.contentActions.reloadWorkspaceLibrary.mockReturnValue(library.promise);
    const outcome = context.actions.onImportChaoxingCourse("course");
    await waitFor(() => expect(context.coreApi.subscribeDurableJobProgress).toHaveBeenCalledOnce());
    context.receive({ status: "completed", progress: 100 });
    context.receive({ status: "completed", progress: 100 });
    library.resolve({ series: [context.series] });

    await expect(outcome).resolves.toEqual(context.series);
    expect(context.contentActions.reloadWorkspaceLibrary).toHaveBeenCalledOnce();
    expect(context.unsubscribe).toHaveBeenCalledOnce();
  });

  it("settles and reports a library refresh failure instead of leaving the import promise pending", async () => {
    const context = fixture();
    const error = new Error("library unavailable");
    context.contentActions.reloadWorkspaceLibrary.mockRejectedValue(error);
    let failure;
    const outcome = context.actions.onImportChaoxingCourse("course").catch((caught) => { failure = caught; });
    await waitFor(() => expect(context.coreApi.subscribeDurableJobProgress).toHaveBeenCalledOnce());
    const callback = context.receive({ status: "completed" });
    await callback?.catch?.(() => {});

    await waitFor(() => expect(failure).toBe(error), { timeout: 300 });
    await outcome;
    expect(context.unsubscribe).toHaveBeenCalledOnce();
    expect(context.dispatch).toHaveBeenCalledExactlyOnceWith({ type: "load_failed", message: error.message });
  });

  it("treats a confirmed cancellation as a cancelled wait, not a global import error", async () => {
    const context = fixture();
    const outcome = context.actions.onImportChaoxingCourse("course");
    await waitFor(() => expect(context.coreApi.subscribeDurableJobProgress).toHaveBeenCalledOnce());
    context.receive({ status: "cancelled", detail: "任务已取消" });

    await expect(outcome).rejects.toMatchObject({ name: "AbortError" });
    expect(context.unsubscribe).toHaveBeenCalledOnce();
    expect(context.dispatch).not.toHaveBeenCalled();
  });

  it("returns the actual server cancellation acknowledgement", async () => {
    const context = fixture();
    await expect(context.actions.onCancelChaoxingImport(context.task.jobId)).resolves.toEqual({ status: "cancelled", job_id: context.task.jobId });
  });

  it("settles an aborted wait even if its cancellation request fails", async () => {
    const context = fixture();
    context.api.cancelChaoxingImport.mockRejectedValue(new Error("cancel request lost"));
    const controller = new AbortController();
    const outcome = context.actions.onImportChaoxingCourse("course", null, { signal: controller.signal });
    await waitFor(() => expect(context.coreApi.subscribeDurableJobProgress).toHaveBeenCalledOnce());
    controller.abort();

    await expect(outcome).rejects.toMatchObject({ name: "AbortError" });
    await waitFor(() => expect(context.dispatch).toHaveBeenCalledExactlyOnceWith({ type: "load_failed", message: "cancel request lost" }));
    expect(context.unsubscribe).toHaveBeenCalledOnce();
    expect(context.api.cancelChaoxingImport).toHaveBeenCalledOnce();
  });

  it("stops waiting during a completed job's refresh without cancelling completed backend work", async () => {
    const context = fixture();
    const library = deferred();
    context.contentActions.reloadWorkspaceLibrary.mockReturnValue(library.promise);
    const controller = new AbortController();
    const outcome = context.actions.onImportChaoxingCourse("course", null, { signal: controller.signal });
    await waitFor(() => expect(context.coreApi.subscribeDurableJobProgress).toHaveBeenCalledOnce());
    context.receive({ status: "completed", progress: 100 });
    controller.abort();

    await expect(outcome).rejects.toMatchObject({ name: "AbortError" });
    expect(context.api.cancelChaoxingImport).not.toHaveBeenCalled();
    library.resolve({ series: [context.series] });
    expect(context.unsubscribe).toHaveBeenCalledOnce();
  });

  it("cleans a failed job's subscription and reports the original failure once", async () => {
    const context = fixture();
    const outcome = context.actions.onImportChaoxingCourse("course");
    await waitFor(() => expect(context.coreApi.subscribeDurableJobProgress).toHaveBeenCalledOnce());
    context.receive({ status: "failed", error: "download failed" });
    context.receive({ status: "completed" });

    await expect(outcome).rejects.toThrow("download failed");
    expect(context.dispatch).toHaveBeenCalledExactlyOnceWith({ type: "load_failed", message: "download failed" });
    expect(context.contentActions.reloadWorkspaceLibrary).not.toHaveBeenCalled();
    expect(context.unsubscribe).toHaveBeenCalledOnce();
  });

  it("ignores another job and older sequences without fabricating monotonic percentages", async () => {
    const context = fixture();
    const onProgress = vi.fn();
    const outcome = context.actions.onImportChaoxingCourse("course", onProgress);
    await waitFor(() => expect(context.coreApi.subscribeDurableJobProgress).toHaveBeenCalledOnce());
    const current = { jobId: context.task.jobId, status: "running", sequence: 4, progress: 50 };
    context.receive(current);
    context.receive({ ...current, sequence: 2, progress: 10 });
    context.receive({ ...current, jobId: "unrelated", sequence: 5, progress: 90 });
    const next = { ...current, sequence: 5, progress: 45 };
    context.receive(next);
    expect(onProgress.mock.calls).toEqual([[current], [next]]);
    context.receive({ ...current, status: "completed", sequence: 6, progress: 100 });
    await expect(outcome).resolves.toEqual(context.series);
  });
});

describe("Chaoxing import progress recovery", () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => { vi.clearAllTimers(); vi.useRealTimers(); });

  const rawJob = (context, status, values = {}) => ({ job_id: context.task.jobId, status, cancel_requested: false, failure_detail: null, ...values });
  const disconnected = (context, values = {}) => ({ jobId: context.task.jobId, status: "running", sequence: 4, progress: 10, connectionLost: true, ...values });

  async function startImport(context, onProgress = vi.fn(), options = {}) {
    const result = {};
    const outcome = context.actions.onImportChaoxingCourse("course", onProgress, options)
      .then((value) => { result.resolved = value; }, (error) => { result.rejected = error; });
    await vi.advanceTimersByTimeAsync(0);
    return { result, outcome, onProgress };
  }

  it("recovers a closed stream from the actual raw job endpoint and settles succeeded once", async () => {
    const context = fixture();
    context.coreApi.loadJob.mockResolvedValue(rawJob(context, "succeeded"));
    const { result, outcome, onProgress } = await startImport(context);
    context.receive(disconnected(context));
    await vi.advanceTimersByTimeAsync(0);

    expect(context.coreApi.loadJob).toHaveBeenCalledExactlyOnceWith(context.task.jobId);
    expect(result.resolved).toEqual(context.series);
    expect(onProgress).toHaveBeenLastCalledWith(expect.objectContaining({ jobId: context.task.jobId, status: "completed", progress: null }));
    expect(context.contentActions.reloadWorkspaceLibrary).toHaveBeenCalledOnce();
    expect(context.unsubscribe).toHaveBeenCalledOnce();
    expect(context.api.importChaoxingCourse).toHaveBeenCalledOnce();
    expect(context.api.cancelChaoxingImport).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    await outcome;
  });

  it.each(["failed", "cancelled"])("recovers the %s terminal without losing the server failure detail", async (status) => {
    const context = fixture();
    context.coreApi.loadJob.mockResolvedValue(rawJob(context, status, { failure_detail: "原任务的终态说明" }));
    const { result, outcome, onProgress } = await startImport(context);
    context.receive(disconnected(context));
    await vi.advanceTimersByTimeAsync(0);

    expect(context.coreApi.loadJob).toHaveBeenCalledOnce();
    expect(result.rejected).toMatchObject({ name: status === "cancelled" ? "AbortError" : "Error", message: "原任务的终态说明" });
    expect(onProgress).toHaveBeenLastCalledWith(expect.objectContaining({ status, detail: "原任务的终态说明" }));
    expect(context.contentActions.reloadWorkspaceLibrary).not.toHaveBeenCalled();
    if (status === "cancelled") expect(context.dispatch).not.toHaveBeenCalled();
    else expect(context.dispatch).toHaveBeenCalledExactlyOnceWith({ type: "load_failed", message: "原任务的终态说明" });
    expect(context.unsubscribe).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    await outcome;
  });

  it("explains the confirmed cancellation when the raw GET has no live detail", async () => {
    const context = fixture();
    context.coreApi.loadJob.mockResolvedValue(rawJob(context, "cancelled", { cancel_requested: true }));
    const { result, outcome, onProgress } = await startImport(context);
    context.receive(disconnected(context));
    await vi.advanceTimersByTimeAsync(0);

    expect(result.rejected).toMatchObject({ name: "AbortError", message: "后台已确认取消超星导入。" });
    expect(onProgress).toHaveBeenLastCalledWith(expect.objectContaining({ status: "cancelled", detail: "后台已确认取消超星导入。" }));
    expect(context.dispatch).not.toHaveBeenCalled();
    expect(context.contentActions.reloadWorkspaceLibrary).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    await outcome;
  });

  it("polls one GET at a time and never calls a running cancellation a terminal", async () => {
    const context = fixture();
    const pending = deferred();
    context.coreApi.loadJob.mockReturnValueOnce(pending.promise)
      .mockResolvedValueOnce(rawJob(context, "cancelling", { cancel_requested: true }))
      .mockResolvedValueOnce(rawJob(context, "cancelled"));
    const { result, outcome, onProgress } = await startImport(context);
    context.receive(disconnected(context));
    context.receive(disconnected(context));
    await vi.advanceTimersByTimeAsync(12000);

    expect(context.coreApi.loadJob).toHaveBeenCalledOnce();
    pending.resolve(rawJob(context, "running"));
    await vi.advanceTimersByTimeAsync(0);
    expect(onProgress).toHaveBeenLastCalledWith(expect.objectContaining({ status: "running", progress: null }));
    await vi.advanceTimersByTimeAsync(3999);
    expect(context.coreApi.loadJob).toHaveBeenCalledOnce();
    await vi.advanceTimersByTimeAsync(1);
    expect(context.coreApi.loadJob).toHaveBeenCalledTimes(2);
    expect(onProgress).toHaveBeenLastCalledWith(expect.objectContaining({ status: "cancelling" }));
    expect(result).toEqual({});
    await vi.advanceTimersByTimeAsync(4000);
    expect(result.rejected).toMatchObject({ name: "AbortError" });
    expect(context.api.importChaoxingCourse).toHaveBeenCalledOnce();
    expect(context.contentActions.reloadWorkspaceLibrary).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    await outcome;
  });

  it.each(["succeeded", "failed", "cancelled"])("ignores a late %s GET after abort and never revives the import", async (status) => {
    const context = fixture();
    const pending = deferred();
    context.coreApi.loadJob.mockReturnValue(pending.promise);
    context.api.cancelChaoxingImport.mockResolvedValue(rawJob(context, "cancelling", { cancel_requested: true }));
    const controller = new AbortController();
    const { result, outcome, onProgress } = await startImport(context, vi.fn(), { signal: controller.signal });
    context.receive(disconnected(context));
    await vi.advanceTimersByTimeAsync(0);
    expect(context.coreApi.loadJob).toHaveBeenCalledOnce();
    const progressCalls = onProgress.mock.calls.length;
    controller.abort();
    await outcome;
    pending.resolve(rawJob(context, status, { failure_detail: "不属于当前等待的结果" }));
    await vi.advanceTimersByTimeAsync(12000);

    expect(result.rejected).toMatchObject({ name: "AbortError" });
    expect(onProgress).toHaveBeenCalledTimes(progressCalls);
    expect(context.contentActions.reloadWorkspaceLibrary).not.toHaveBeenCalled();
    expect(context.dispatch).not.toHaveBeenCalled();
    expect(context.api.cancelChaoxingImport).toHaveBeenCalledExactlyOnceWith(context.task.jobId);
    expect(context.unsubscribe).toHaveBeenCalledOnce();
    expect(context.coreApi.loadJob).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("clears a scheduled recovery read when the user stops waiting", async () => {
    const context = fixture();
    const controller = new AbortController();
    const { result, outcome } = await startImport(context, vi.fn(), { signal: controller.signal });
    context.receive(disconnected(context));
    await vi.advanceTimersByTimeAsync(0);
    expect(context.coreApi.loadJob).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(1);
    controller.abort();
    await outcome;
    await vi.advanceTimersByTimeAsync(12000);

    expect(result.rejected).toMatchObject({ name: "AbortError" });
    expect(context.coreApi.loadJob).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("keeps a stream terminal authoritative over an already pending status read", async () => {
    const context = fixture();
    const pending = deferred();
    context.coreApi.loadJob.mockReturnValue(pending.promise);
    const { result, outcome } = await startImport(context);
    context.receive(disconnected(context));
    await vi.advanceTimersByTimeAsync(0);
    expect(context.coreApi.loadJob).toHaveBeenCalledOnce();
    context.receive({ jobId: context.task.jobId, status: "completed", sequence: 5, progress: 100 });
    await outcome;
    pending.resolve(rawJob(context, "failed", { failure_detail: "迟到的状态读" }));
    await vi.advanceTimersByTimeAsync(12000);

    expect(result.resolved).toEqual(context.series);
    expect(context.contentActions.reloadWorkspaceLibrary).toHaveBeenCalledOnce();
    expect(context.dispatch).not.toHaveBeenCalled();
    expect(context.unsubscribe).toHaveBeenCalledOnce();
    expect(context.coreApi.loadJob).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("starts recovery even if the closed stream reports an older event sequence", async () => {
    const context = fixture();
    context.coreApi.loadJob.mockResolvedValue(rawJob(context, "succeeded"));
    const { result, outcome, onProgress } = await startImport(context);
    context.receive({ jobId: context.task.jobId, status: "running", sequence: 6, progress: 50 });
    context.receive(disconnected(context, { sequence: 2 }));
    await vi.advanceTimersByTimeAsync(0);

    expect(context.coreApi.loadJob).toHaveBeenCalledOnce();
    expect(onProgress.mock.calls.some(([snapshot]) => snapshot.sequence === 2)).toBe(false);
    expect(result.resolved).toEqual(context.series);
    await outcome;
  });

  it("does not replace newer streamed progress with a status read started before that progress", async () => {
    const context = fixture();
    const pending = deferred();
    context.coreApi.loadJob.mockReturnValueOnce(pending.promise).mockResolvedValueOnce(rawJob(context, "succeeded"));
    const { result, outcome, onProgress } = await startImport(context);
    context.receive(disconnected(context));
    await vi.advanceTimersByTimeAsync(0);
    expect(context.coreApi.loadJob).toHaveBeenCalledOnce();
    const latest = { jobId: context.task.jobId, status: "running", sequence: 6, progress: 50 };
    context.receive(latest);
    pending.resolve(rawJob(context, "running"));
    await vi.advanceTimersByTimeAsync(0);

    expect(onProgress).toHaveBeenLastCalledWith(latest);
    expect(result).toEqual({});
    await vi.advanceTimersByTimeAsync(4000);
    expect(result.resolved).toEqual(context.series);
    await outcome;
  });

  it("retries a transient GET failure without creating or cancelling another import task", async () => {
    const context = fixture();
    context.coreApi.loadJob.mockRejectedValueOnce(Object.assign(new Error("临时连接故障"), { status: 503 }))
      .mockResolvedValueOnce(rawJob(context, "succeeded"));
    const { result, outcome, onProgress } = await startImport(context);
    context.receive(disconnected(context));
    await vi.advanceTimersByTimeAsync(0);

    expect(context.coreApi.loadJob).toHaveBeenCalledOnce();
    expect(result).toEqual({});
    expect(onProgress).toHaveBeenLastCalledWith(expect.objectContaining({ connectionLost: true, progress: null }));
    expect(context.dispatch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(4000);
    expect(result.resolved).toEqual(context.series);
    expect(context.api.importChaoxingCourse).toHaveBeenCalledOnce();
    expect(context.api.cancelChaoxingImport).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    await outcome;
  });

  it.each([401, 403, 404])("stops recovery on HTTP %s without claiming the backend import failed or stopped", async (status) => {
    const context = fixture();
    context.coreApi.loadJob.mockRejectedValue(Object.assign(new Error("状态不可读取"), { status }));
    const { result, outcome } = await startImport(context);
    context.receive(disconnected(context));
    await vi.advanceTimersByTimeAsync(0);

    expect(context.coreApi.loadJob).toHaveBeenCalledOnce();
    expect(result.rejected).toMatchObject({ name: "Error" });
    expect(result.rejected.message).toContain("无法同步");
    expect(result.rejected.message).toContain("不要重复导入");
    expect(context.contentActions.reloadWorkspaceLibrary).not.toHaveBeenCalled();
    expect(context.api.cancelChaoxingImport).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    await outcome;
  });

  it("falls back to job reads if the progress subscription cannot be opened", async () => {
    const context = fixture();
    context.coreApi.subscribeDurableJobProgress.mockImplementation(() => { throw new Error("无法建立进度连接"); });
    context.coreApi.loadJob.mockResolvedValue(rawJob(context, "succeeded"));
    const { result, outcome } = await startImport(context);

    expect(context.coreApi.loadJob).toHaveBeenCalledExactlyOnceWith(context.task.jobId);
    expect(result.resolved).toEqual(context.series);
    expect(context.dispatch).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    await outcome;
  });

  it("reports a missing recovery API instead of leaving an undefined callback pending forever", async () => {
    const context = fixture({ loadJob: undefined });
    const { result, outcome } = await startImport(context);
    context.receive(disconnected(context));
    await vi.advanceTimersByTimeAsync(0);

    expect(result.rejected).toMatchObject({ name: "Error" });
    expect(result.rejected.message).toContain("无法同步");
    expect(result.rejected.message).toContain("不要重复导入");
    expect(context.unsubscribe).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    await outcome;
  });

  it("does not poll a healthy stream or start recovery for another job", async () => {
    const context = fixture();
    const { result, outcome } = await startImport(context);
    context.receive({ jobId: context.task.jobId, status: "running", sequence: 1, progress: 10 });
    context.receive(disconnected(context, { jobId: "unrelated-job" }));
    await vi.advanceTimersByTimeAsync(12000);

    expect(context.coreApi.loadJob).not.toHaveBeenCalled();
    expect(result).toEqual({});
    context.receive({ jobId: context.task.jobId, status: "completed", sequence: 2, progress: 100 });
    await outcome;
    expect(result.resolved).toEqual(context.series);
    expect(vi.getTimerCount()).toBe(0);
  });

  it.each([{ job_id: "unrelated-job" }, { sequence: 2 }])("ignores a terminal recovery snapshot outside the current job or event boundary: %j", async (values) => {
    const context = fixture();
    context.coreApi.loadJob.mockResolvedValueOnce(rawJob(context, "succeeded", values))
      .mockResolvedValueOnce(rawJob(context, "succeeded"));
    const { result, outcome, onProgress } = await startImport(context);
    context.receive(disconnected(context));
    await vi.advanceTimersByTimeAsync(0);

    expect(context.coreApi.loadJob).toHaveBeenCalledOnce();
    expect(result).toEqual({});
    expect(onProgress).toHaveBeenCalledOnce();
    expect(context.contentActions.reloadWorkspaceLibrary).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(4000);
    expect(result.resolved).toEqual(context.series);
    expect(context.contentActions.reloadWorkspaceLibrary).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    await outcome;
  });

  it.each([null, { status: "running" }, { job_id: "import-job", status: "unknown" }])("stops an invalid job response with an honest sync error: %j", async (response) => {
    const context = fixture();
    context.coreApi.loadJob.mockResolvedValue(response);
    const { result, outcome } = await startImport(context);
    context.receive(disconnected(context));
    await vi.advanceTimersByTimeAsync(0);

    expect(context.coreApi.loadJob).toHaveBeenCalledOnce();
    expect(result.rejected).toMatchObject({ name: "Error" });
    expect(result.rejected.message).toContain("状态响应无效");
    expect(result.rejected.message).toContain("不要重复导入");
    expect(context.api.cancelChaoxingImport).not.toHaveBeenCalled();
    expect(context.contentActions.reloadWorkspaceLibrary).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
    await outcome;
  });

  it("ignores a status request that rejects after abort without emitting a stale error", async () => {
    const context = fixture();
    const pending = deferred();
    context.coreApi.loadJob.mockReturnValue(pending.promise);
    const controller = new AbortController();
    const { result, outcome, onProgress } = await startImport(context, vi.fn(), { signal: controller.signal });
    context.receive(disconnected(context));
    await vi.advanceTimersByTimeAsync(0);
    const progressCalls = onProgress.mock.calls.length;
    controller.abort();
    await outcome;
    pending.reject(Object.assign(new Error("迟到的权限错误"), { status: 403 }));
    await vi.advanceTimersByTimeAsync(12000);

    expect(result.rejected).toMatchObject({ name: "AbortError" });
    expect(context.dispatch).not.toHaveBeenCalled();
    expect(onProgress).toHaveBeenCalledTimes(progressCalls);
    expect(context.coreApi.loadJob).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("imported linked-video download completion", () => {
  it("falls back to a locally downloaded card when no refreshed library is available", () => {
    const state = {
      library: {
        series: [{
          id: "series",
          videos: [{
            id: "sampling",
            status: "downloading",
            isLinked: true,
            is_linked: true,
            processed: false,
          }],
        }],
      },
    };
    const updated = workspaceReducer(state, {
      type: "video_download_completed",
      seriesId: "series",
      videoId: "sampling",
      library: null,
    });

    expect(updated.library.series[0].videos[0]).toMatchObject({
      status: "pending",
      isLinked: false,
      is_linked: false,
    });
  });

  it("keeps a completed download successful when only the course-library refresh fails", async () => {
    let receive;
    const dispatch = vi.fn();
    const unsubscribe = vi.fn();
    const api = {
      startVideoDownload: vi.fn().mockResolvedValue({ jobId: "download-job", status: "queued" }),
      subscribeDurableJobProgress: vi.fn((_jobId, listener) => {
        receive = listener;
        return unsubscribe;
      }),
      cancelVideoDownload: vi.fn().mockResolvedValue({ status: "cancelled" }),
      loadWorkspaceLibrary: vi.fn().mockRejectedValue(new Error("课程列表暂不可用")),
    };
    const actions = createWorkspaceContentActionFactory(api)({
      state: { library: { series: [{ id: "series", videos: [{ id: "sampling", status: "linked" }] }] } },
      dispatch,
    });

    const outcome = actions.onDownloadImportedVideo({ seriesId: "series", videoId: "sampling" });
    await waitFor(() => expect(api.subscribeDurableJobProgress).toHaveBeenCalledOnce());
    receive({ status: "completed", progress: 100 });
    const result = await outcome;

    expect(result).toEqual({
      status: "completed",
      seriesId: "series",
      videoId: "sampling",
      refreshWarning: expect.stringContaining("课程列表暂时未能同步"),
    });
    expect(dispatch).toHaveBeenCalledWith({
      type: "video_download_completed",
      seriesId: "series",
      videoId: "sampling",
      library: null,
    });
    expect(dispatch.mock.calls.some(([action]) => (
      action.type === "video_download_failed" || action.type === "load_failed"
    ))).toBe(false);
    expect(unsubscribe).toHaveBeenCalledOnce();
  });
});
