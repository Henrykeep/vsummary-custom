import { act, render } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { workspaceReducer } from "@workspace/workspace/model/workspaceReducer";
import { createLocalWorkspaceEffects } from "../../src/frontend/src/local-features/workspace/model/LocalWorkspaceEffects";
import { createWorkspaceSettingsActions } from "../../src/frontend/src/local-features/workspace/model/workspaceSettingsActions";

const provider = "faster_whisper";
const oldJob = "01OLD";
const newJob = "02NEW";
const initialState = () => ({
  backendReady: true,
  ui: { asrProvider: provider, asrModelQuality: "small" },
  fasterWhisperModels: [{ id: "small", status: "idle", downloaded: false }],
  modelDownloadsById: {},
  ragModels: [{ key: "embedding", status: "idle", downloaded: false }],
  downloadingRagModelKeys: [],
  generationProgress: 63,
  generatingVideoKey: "course/video",
});

function asrAction(state, type, values = {}) {
  return workspaceReducer(state, { type: `faster_whisper_${type}`, provider, modelId: "small", ...values });
}

function startedState() {
  const started = asrAction(initialState(), "model_download_started");
  return asrAction(started, "model_download_job_attached", { jobId: newJob });
}

describe("model status reconciliation", () => {
  it("keeps a pending submission through a racing old idle or failed poll", () => {
    const started = asrAction(initialState(), "model_download_started");
    for (const status of ["idle", "failed", "running"]) {
      const updated = asrAction(started, "models_loaded", { models: [{ id: "small", status, job_id: oldJob }] });
      expect(updated.modelDownloadsById.small.pendingSubmission).toBe(true);
      expect(updated.modelDownloadsById.small.status).toBe("running");
    }
  });

  it.each(["idle", "completed", "cancelled", "failed"])("clears the live download on an authoritative %s poll", (status) => {
    const updated = asrAction(startedState(), "models_loaded", {
      models: [{ id: "small", status, job_id: newJob, downloaded: status === "completed" }],
    });
    expect(updated.downloadingModelId).toBeNull();
    expect(updated.modelDownloadsById.small?.status).not.toBe("running");
    expect(updated.fasterWhisperModels[0].status).toBe(status);
  });

  it("rejects previous-job events and polls while accepting newer jobs without old progress", () => {
    const live = asrAction(startedState(), "model_download_progress_updated", { jobId: newJob, status: "running", progress: 82 });
    expect(asrAction(live, "model_download_failed", { jobId: oldJob, message: "old error" })).toBe(live);
    expect(asrAction(live, "model_download_progress_updated", { jobId: oldJob, status: "completed" })).toBe(live);
    const stalePoll = asrAction(live, "models_loaded", { models: [{ id: "small", status: "failed", job_id: oldJob }] });
    expect(stalePoll.modelDownloadsById.small.progress).toBe(82);
    const newer = asrAction(live, "models_loaded", { models: [{ id: "small", status: "running", job_id: "03NEXT", progress: 4 }] });
    expect(newer.modelDownloadsById.small.progress).toBe(4);
  });

  it("does not resurrect terminal jobs from late live events or polls", () => {
    const completed = asrAction(startedState(), "model_download_progress_updated", { jobId: newJob, status: "completed" });
    expect(completed.modelDownloadsById.small).toBeUndefined();
    expect(completed.fasterWhisperModels[0].downloaded).toBe(true);
    expect(asrAction(completed, "model_download_progress_updated", { jobId: newJob, status: "running", progress: 90 })).toBe(completed);
    const polled = asrAction(completed, "models_loaded", { models: [{ id: "small", status: "running", job_id: newJob }] });
    expect(polled.fasterWhisperModels[0].status).toBe("completed");
  });

  it("keeps cancelling status on a lost progress connection", () => {
    const cancelling = asrAction(startedState(), "model_download_cancel_requested");
    const lost = asrAction(cancelling, "model_download_progress_updated", { jobId: newJob, detail: "正在恢复连接" });
    expect(lost.modelDownloadsById.small.status).toBe("cancelling");
  });

  it("isolates provider changes and discards late previous-provider responses", () => {
    const switched = workspaceReducer(startedState(), { type: "workspace_settings_loaded", settings: { asrProvider: "whisper_cpp" } });
    expect(switched.modelDownloadsById).toEqual({});
    expect(switched.fasterWhisperModels).toEqual([]);
    expect(asrAction(switched, "model_download_failed", { jobId: newJob, message: "old provider failed" })).toBe(switched);
    expect(asrAction(switched, "models_loaded", { models: [{ id: "small", status: "running" }] })).toBe(switched);
  });

  it("does not clear unrelated generation state when model polling fails", () => {
    const failed = asrAction(startedState(), "models_load_failed", { message: "正在自动重试" });
    expect(failed.generatingVideoKey).toBe("course/video");
    expect(failed.generationProgress).toBe(63);
    expect(failed.modelDownloadsById.small.status).toBe("running");
    expect(failed.fasterWhisperModelsError).toBe("正在自动重试");
  });

  it("recovers RAG cancellation from same-job idle without accepting pre-submit idle", () => {
    const started = workspaceReducer(initialState(), { type: "rag_model_download_started", modelKey: "embedding" });
    const oldPoll = workspaceReducer(started, { type: "rag_models_loaded", models: [{ key: "embedding", status: "idle", job_id: oldJob }] });
    expect(oldPoll.downloadingRagModelKeys).toEqual(["embedding"]);
    const attached = workspaceReducer(oldPoll, { type: "rag_model_download_job_attached", modelKey: "embedding", jobId: newJob });
    const idle = workspaceReducer(attached, { type: "rag_models_loaded", models: [{ key: "embedding", status: "idle", job_id: newJob, downloaded: false }] });
    expect(idle.downloadingRagModelKeys).toEqual([]);
  });

  it("keeps a queued RAG submission visibly active until a terminal snapshot", () => {
    const started = workspaceReducer(initialState(), { type: "rag_model_download_started", modelKey: "embedding" });
    const attached = workspaceReducer(started, { type: "rag_model_download_job_attached", modelKey: "embedding", jobId: newJob, status: "queued" });
    expect(attached.ragModels[0].status).toBe("running");
    expect(attached.downloadingRagModelKeys).toEqual(["embedding"]);
    const completed = workspaceReducer(attached, {
      type: "rag_model_download_progress_updated", modelKey: "embedding", jobId: newJob, status: "completed", progress: 100,
    });
    expect(completed.ragModels[0].downloaded).toBe(true);
    expect(completed.downloadingRagModelKeys).toEqual([]);
  });
});

describe("download action recovery", () => {
  function setup({ rag = false, failRefresh = false } = {}) {
    const dispatch = vi.fn();
    let listener;
    const unsubscribe = vi.fn();
    const loadModels = failRefresh
      ? vi.fn().mockRejectedValue(new Error("temporary status error"))
      : vi.fn().mockResolvedValue([]);
    const api = {
      downloadFasterWhisperModel: vi.fn().mockResolvedValue({ jobId: newJob }),
      downloadRagModel: vi.fn().mockResolvedValue({ jobId: newJob }),
      loadFasterWhisperModels: loadModels,
      loadRagModels: loadModels,
      updateWorkspaceSettings: vi.fn(),
    };
    const coreApi = { subscribeDurableJobProgress: vi.fn((jobId, callback) => { listener = callback; return unsubscribe; }) };
    const actions = createWorkspaceSettingsActions({ state: initialState(), dispatch, api, coreApi });
    const pending = rag ? actions.onDownloadRagModel("embedding") : actions.onDownloadFasterWhisperModel("small");
    return { dispatch, api, unsubscribe, pending, emit: (snapshot) => listener(snapshot) };
  }

  it.each([false, true])("hands connection loss to polling without false failure or settings writes (RAG=%s)", async (rag) => {
    const test = setup({ rag, failRefresh: true });
    await Promise.resolve();
    test.emit({ connectionLost: true, progress: 30 });
    await test.pending;
    const actions = test.dispatch.mock.calls.map(([action]) => action);
    expect(actions.some((action) => action.type.endsWith("_job_attached") && action.jobId === newJob)).toBe(true);
    expect(actions.some((action) => action.type.endsWith("models_load_failed"))).toBe(true);
    expect(actions.some((action) => action.type === "load_failed" || action.type.endsWith("model_download_failed"))).toBe(false);
    expect(test.api.updateWorkspaceSettings).not.toHaveBeenCalled();
    expect(test.unsubscribe).toHaveBeenCalledOnce();
  });

  it("does not turn a completed download into failure if the refresh fails", async () => {
    const test = setup({ failRefresh: true });
    await Promise.resolve();
    test.emit({ status: "completed", progress: 100 });
    await test.pending;
    expect(test.dispatch.mock.calls.some(([action]) => action.type === "faster_whisper_model_download_failed")).toBe(false);
    expect(test.api.updateWorkspaceSettings).not.toHaveBeenCalled();
  });

  it("reports a genuine failed task locally with provider and job identity", async () => {
    const test = setup();
    await Promise.resolve();
    test.emit({ status: "failed", error: "disk full" });
    await test.pending;
    expect(test.dispatch).toHaveBeenCalledWith(expect.objectContaining({
      type: "faster_whisper_model_download_failed", provider, jobId: newJob, message: "disk full",
    }));
    expect(test.dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "load_failed" }));
  });
});

describe("ASR polling lifecycle", () => {
  afterEach(() => vi.useRealTimers());

  function setup(loadModels = vi.fn().mockResolvedValue([])) {
    vi.useFakeTimers();
    const dispatch = vi.fn();
    const api = {
      loadFasterWhisperModels: loadModels,
      loadRagModels: vi.fn().mockResolvedValue([]),
      loadWorkspaceSettings: vi.fn().mockResolvedValue({ asrProvider: provider }),
      loadProviderSettings: vi.fn().mockResolvedValue({}),
      loadProviderUsage: vi.fn().mockResolvedValue({}),
    };
    const Effects = createLocalWorkspaceEffects(api);
    const view = render(<Effects state={{ ...initialState(), settingsPanelOpen: true }} dispatch={dispatch} />);
    return { ...view, api, dispatch, Effects };
  }

  it("keeps polling idle models and recovers after status errors", async () => {
    const loadModels = vi.fn().mockResolvedValueOnce([]).mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValue([{ id: "small", status: "cancelled", job_id: newJob }]);
    const test = setup(loadModels);
    await act(async () => {});
    await act(() => vi.advanceTimersByTimeAsync(5000));
    expect(loadModels).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(55000));
    expect(loadModels).toHaveBeenCalledTimes(2);
    expect(test.dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "faster_whisper_models_load_failed", provider }));
    await act(() => vi.advanceTimersByTimeAsync(15000));
    expect(loadModels).toHaveBeenCalledTimes(3);
    test.unmount();
    await act(() => vi.advanceTimersByTimeAsync(15000));
    expect(loadModels).toHaveBeenCalledTimes(3);
  });

  it("restarts immediately after a new submission and polls cancelling jobs each second", async () => {
    const test = setup();
    await act(async () => {});
    test.rerender(<test.Effects state={startedState()} dispatch={test.dispatch} />);
    await act(async () => {});
    expect(test.api.loadFasterWhisperModels).toHaveBeenCalledTimes(2);
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(test.api.loadFasterWhisperModels).toHaveBeenCalledTimes(3);
    test.unmount();
    const cancelling = setup(vi.fn().mockResolvedValue([{ id: "small", status: "cancelling", job_id: newJob }]));
    await act(async () => {});
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(cancelling.api.loadFasterWhisperModels).toHaveBeenCalledTimes(2);
  });

  it("discards a late poll after switching ASR providers", async () => {
    let resolveOld;
    const loadModels = vi.fn().mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }))
      .mockResolvedValue([{ id: "small", status: "idle" }]);
    const test = setup(loadModels);
    await act(async () => {});
    test.rerender(<test.Effects state={{ ...initialState(), settingsPanelOpen: true, ui: { asrProvider: "whisper_cpp" } }} dispatch={test.dispatch} />);
    await act(async () => resolveOld([{ id: "small", status: "running" }]));
    const loaded = test.dispatch.mock.calls.map(([action]) => action).filter((action) => action.type === "faster_whisper_models_loaded");
    expect(loaded).toHaveLength(1);
    expect(loaded[0].provider).toBe("whisper_cpp");
  });
});
