import { useReducer } from "react";
import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createWorkspaceDataEffects } from "@workspace/workspace/model/useWorkspaceDataEffects";
import { workspaceReducer } from "@workspace/workspace/model/workspaceReducer";
import { buildVideoGenerationTaskKey, createGenerationTaskRecord, createInitialWorkspaceState } from "@workspace/workspace/model/workspaceState";
import { getVideoContentReadRecord, getVideoContentReadScope, readVideoContent } from "@workspace/workspace/model/videoContentReads";
import { WorkspaceContentReadNotice } from "@workspace/workspace/ui/shared/WorkspaceContentReadNotice";

const seriesId = "series";
const videoId = "video";
const jobId = "new-generation";
const videoKey = "series/video";
const tools = {
  overview: { generated: true, available: true, status: "ready" },
  aiSummary: { generated: true, available: true, status: "ready" },
  mindmap: { generated: false }, knowledgeCards: { generated: false }, notes: { generated: false },
  preview: { available: true }, aiTodo: "old tools",
};
const oldSummary = { title: "上一次概览", chapters: [{ id: "first" }, { id: "second" }] };
const freshSummary = { title: "新生成的概览", chapters: [{ id: "first" }, { id: "second" }] };
const oldAiSummary = { title: "上一次 AI 概括", content: "旧内容" };
const freshAiSummary = { title: "新生成的 AI 概括", content: "新内容" };
const oldLibrary = { series: [{ id: seriesId, title: "课程", videos: [{ id: videoId, title: "课节", processed: true, updatedAt: "old" }] }] };
const freshLibrary = { series: [{ id: seriesId, title: "课程", videos: [{ id: videoId, title: "课节", processed: true, updatedAt: "new" }] }] };

function selectedState() {
  const storage = { getItem: () => null, setItem: vi.fn(), removeItem: vi.fn() };
  return {
    ...createInitialWorkspaceState({ storage }),
    backendReady: false,
    chatRecoveryManaged: true,
    library: oldLibrary,
    selectedSeriesId: seriesId,
    selectedVideoId: videoId,
    selectedContextType: "video",
    selectedChapterId: "second",
    tools,
    summary: oldSummary,
    aiSummary: oldAiSummary,
    generationTasksByKey: {
      [buildVideoGenerationTaskKey(seriesId, videoId)]: createGenerationTaskRecord({
        taskKey: buildVideoGenerationTaskKey(seriesId, videoId), seriesId, videoId,
        mode: "video", jobId, snapshot: { status: "running", progress: 60 },
      }),
    },
  };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => { resolve = resolvePromise; reject = rejectPromise; });
  return { promise, resolve, reject };
}

function readerHarness(initial = selectedState()) {
  let state = initial;
  const dispatch = (action) => { state = workspaceReducer(state, action); };
  return { dispatch, get state() { return state; }, replace: (next) => { state = next; },
    read: (api, options = {}) => readVideoContent({ api, dispatch, ...getVideoContentReadScope(state, seriesId, videoId), ...options }) };
}

describe("generated video content read recovery", () => {
  it.each(["library", "tools", "summary", "aiSummary"])("preserves other successful results when the %s GET fails", async (failedPart) => {
    let generated = false;
    let emit;
    const unusedRequest = vi.fn(() => new Promise(() => {}));
    const read = (part, oldValue, newValue) => vi.fn(async () => {
      if (generated && failedPart === part) throw new Error(`${part} offline`);
      return generated ? newValue : oldValue;
    });
    const api = new Proxy({
      loadWorkspaceLibrary: read("library", oldLibrary, freshLibrary),
      loadVideoTools: read("tools", tools, { ...tools, aiTodo: "fresh tools" }),
      loadVideoSummary: read("summary", oldSummary, freshSummary),
      loadVideoAiSummary: read("aiSummary", oldAiSummary, freshAiSummary),
      generateVideoSummary: vi.fn(), generateVideoAiSummary: vi.fn(), processAgentVideo: vi.fn(),
      subscribeDurableJobProgress: vi.fn((_jobId, listener) => { emit = listener; return vi.fn(); }),
    }, { get: (target, name) => target[name] ?? unusedRequest });
    const useDataEffects = createWorkspaceDataEffects(api);
    const { result, unmount } = renderHook(() => {
      const [state, dispatch] = useReducer(workspaceReducer, undefined, selectedState);
      useDataEffects(state, dispatch);
      return state;
    });
    await waitFor(() => expect(result.current.summaryLoading).toBe(false));
    expect(typeof emit).toBe("function");
    generated = true;
    await act(async () => emit({ status: "completed", progress: 100 }));
    await waitFor(() => expect(result.current.videoContentReadsByKey?.[videoKey]?.parts?.[failedPart]?.status).toBe("failed"));
    expect(result.current.videoContentReadsByKey[videoKey].parts[failedPart].error).toContain(`${failedPart} offline`);
    expect(result.current.summary).toEqual(failedPart === "summary" ? oldSummary : freshSummary);
    expect(result.current.aiSummary).toEqual(failedPart === "aiSummary" ? oldAiSummary : freshAiSummary);
    expect(result.current.tools.aiTodo).toBe(failedPart === "tools" ? "old tools" : "fresh tools");
    expect(result.current.library.series[0].videos[0].updatedAt).toBe(failedPart === "library" ? "old" : "new");
    expect(result.current.selectedChapterId).toBe("second");
    expect(result.current.generationTasksByKey[buildVideoGenerationTaskKey(seriesId, videoId)].snapshot.status).toBe("completed");
    expect(api.generateVideoSummary).not.toHaveBeenCalled();
    expect(api.generateVideoAiSummary).not.toHaveBeenCalled();
    expect(api.processAgentVideo).not.toHaveBeenCalled();
    unmount();
  });

  it("keeps the current chapter when reloading the same overview", () => {
    const state = workspaceReducer(selectedState(), { type: "summary_loaded", summary: freshSummary });
    expect(state.selectedChapterId).toBe("second");
    const removedChapter = workspaceReducer(state, { type: "summary_loaded", summary: { title: "新目录", chapters: [{ id: "replacement" }] } });
    expect(removedChapter.selectedChapterId).toBe("replacement");
  });

  it("does not accept a scoped ordinary summary result for another video", () => {
    const state = { ...selectedState(), selectedVideoId: "other-video", summary: { title: "另一个课节" } };
    expect(workspaceReducer(state, { type: "summary_loaded", seriesId, videoId, summary: freshSummary })).toBe(state);
  });

  it("publishes successful artifacts immediately while the library GET is still pending", async () => {
    const pendingLibrary = deferred();
    const harness = readerHarness();
    const api = { loadWorkspaceLibrary: vi.fn(() => pendingLibrary.promise), loadVideoTools: vi.fn().mockResolvedValue({ ...tools, aiTodo: "fresh tools" }),
      loadVideoSummary: vi.fn().mockResolvedValue(freshSummary), loadVideoAiSummary: vi.fn().mockResolvedValue(freshAiSummary) };
    const request = harness.read(api);
    await waitFor(() => expect(harness.state.summary).toEqual(freshSummary));
    expect(harness.state.aiSummary).toEqual(freshAiSummary);
    expect(harness.state.tools.aiTodo).toBe("fresh tools");
    expect(harness.state.videoContentReadsByKey[videoKey].parts.library.status).toBe("loading");
    pendingLibrary.resolve(freshLibrary);
    await request;
    expect(harness.state.library.series[0].videos[0].updatedAt).toBe("new");
  });

  it("publishes successful artifacts without waiting for the tools GET", async () => {
    const pendingTools = deferred();
    const harness = readerHarness();
    const api = { loadWorkspaceLibrary: vi.fn().mockResolvedValue(freshLibrary), loadVideoTools: vi.fn(() => pendingTools.promise),
      loadVideoSummary: vi.fn().mockResolvedValue(freshSummary), loadVideoAiSummary: vi.fn().mockResolvedValue(freshAiSummary) };
    const request = harness.read(api);
    await waitFor(() => expect(harness.state.aiSummary).toEqual(freshAiSummary));
    expect(harness.state.summary).toEqual(freshSummary);
    expect(harness.state.videoContentReadsByKey[videoKey].parts.tools.status).toBe("loading");
    pendingTools.reject(new Error("tools disconnected"));
    await request;
    expect(harness.state.summary).toEqual(freshSummary);
    expect(harness.state.videoContentReadsByKey[videoKey].parts.tools.error).toBe("tools disconnected");
  });

  it("keeps the local failure and old content during a read-only retry until it succeeds", async () => {
    const pendingRetry = deferred();
    const harness = readerHarness();
    const api = { loadVideoSummary: vi.fn().mockRejectedValueOnce(new Error("summary offline")).mockImplementationOnce(() => pendingRetry.promise),
      generateVideoSummary: vi.fn(), generateVideoAiSummary: vi.fn(), generateVideoPractice: vi.fn(), gradeVideoPractice: vi.fn(), processAgentVideo: vi.fn() };
    await harness.read(api, { parts: ["summary"] });
    harness.dispatch({ type: "workspace_loaded", library: freshLibrary });
    harness.dispatch({ type: "error_cleared" });
    expect(harness.state.videoContentReadsByKey[videoKey].parts.summary.error).toBe("summary offline");
    const retry = harness.read(api, { parts: ["summary"] });
    expect(harness.state.videoContentReadsByKey[videoKey].parts.summary).toMatchObject({ status: "loading", error: "summary offline" });
    expect(harness.state.summary).toEqual(oldSummary);
    pendingRetry.resolve(freshSummary);
    await retry;
    expect(harness.state.videoContentReadsByKey[videoKey].parts.summary).toMatchObject({ status: "ready", error: "" });
    expect(harness.state.selectedChapterId).toBe("second");
    for (const name of ["generateVideoSummary", "generateVideoAiSummary", "generateVideoPractice", "gradeVideoPractice", "processAgentVideo"]) expect(api[name]).not.toHaveBeenCalled();
  });

  it.each(["resolve", "reject"])("ignores an older rapid retry that later %ss", async (settlement) => {
    const older = deferred();
    const harness = readerHarness();
    const api = { loadVideoSummary: vi.fn().mockImplementationOnce(() => older.promise).mockResolvedValueOnce(freshSummary) };
    const previousRequest = harness.read(api, { parts: ["summary"] });
    await harness.read(api, { parts: ["summary"] });
    const ready = harness.state;
    older[settlement](settlement === "resolve" ? oldSummary : new Error("older failure"));
    await previousRequest;
    expect(harness.state).toBe(ready);
    expect(harness.state.summary).toEqual(freshSummary);
    expect(harness.state.videoContentReadsByKey[videoKey].parts.summary.error).toBe("");
  });

  it.each(["resolve", "reject"])("rejects an old A read after switching A → B → A when it %ss", async (settlement) => {
    const oldRead = deferred();
    const harness = readerHarness();
    const request = harness.read({ loadVideoSummary: vi.fn(() => oldRead.promise) }, { parts: ["summary"] });
    harness.dispatch({ type: "video_selected", seriesId, videoId: "other-video" });
    harness.dispatch({ type: "video_selected", seriesId, videoId });
    const reopened = harness.state;
    oldRead[settlement](settlement === "resolve" ? oldSummary : new Error("old A failed"));
    await request;
    expect(harness.state).toBe(reopened);
    expect(harness.state.summary).toBeNull();
  });

  it("rejects an old generation result even when its video is still selected", async () => {
    const oldRead = deferred();
    const harness = readerHarness();
    const request = harness.read({ loadVideoSummary: vi.fn(() => oldRead.promise) }, { parts: ["summary"] });
    const taskKey = buildVideoGenerationTaskKey(seriesId, videoId);
    harness.replace({ ...harness.state, generationTasksByKey: { ...harness.state.generationTasksByKey,
      [taskKey]: { ...harness.state.generationTasksByKey[taskKey], jobId: "newer-generation", snapshot: { status: "running", progress: 20 } } } });
    const newer = harness.state;
    oldRead.resolve(freshSummary);
    await request;
    expect(harness.state).toBe(newer);
    expect(getVideoContentReadRecord(harness.state, seriesId, videoId)).toBeNull();
    expect(harness.state.generationTasksByKey[taskKey].snapshot.status).toBe("running");
  });

  it("merges only the target video from a library result", async () => {
    const harness = readerHarness({ ...selectedState(), library: { series: [{ ...oldLibrary.series[0],
      videos: [...oldLibrary.series[0].videos, { id: "unrelated", title: "用户刚改的新名字", updatedAt: "latest" }] }] } });
    const incoming = { series: [{ ...freshLibrary.series[0], videos: [...freshLibrary.series[0].videos, { id: "unrelated", title: "旧名字", updatedAt: "old" }] }] };
    await harness.read({ loadWorkspaceLibrary: vi.fn().mockResolvedValue(incoming) }, { parts: ["library"] });
    expect(harness.state.library.series[0].videos[0].updatedAt).toBe("new");
    expect(harness.state.library.series[0].videos[1]).toEqual({ id: "unrelated", title: "用户刚改的新名字", updatedAt: "latest" });
  });

  it("does not treat an ungenerated optional AI artifact's 404 as a failed result", async () => {
    const harness = readerHarness({ ...selectedState(), aiSummary: null });
    await harness.read({ loadVideoTools: vi.fn().mockResolvedValue({ ...tools, aiSummary: { generated: false } }),
      loadVideoAiSummary: vi.fn().mockRejectedValue(Object.assign(new Error("not generated"), { status: 404 })) }, { parts: ["aiSummary", "tools"] });
    expect(harness.state.videoContentReadsByKey[videoKey].parts.aiSummary).toMatchObject({ status: "absent", error: "" });
    expect(harness.state.aiSummary).toBeNull();
  });

  it("does not hide a real AI GET failure behind ungenerated tools metadata", async () => {
    const harness = readerHarness();
    await harness.read({ loadVideoTools: vi.fn().mockResolvedValue({ ...tools, aiSummary: { generated: false } }),
      loadVideoAiSummary: vi.fn().mockRejectedValue(Object.assign(new Error("storage offline"), { status: 500 })) }, { parts: ["aiSummary", "tools"] });
    expect(harness.state.videoContentReadsByKey[videoKey].parts.aiSummary).toMatchObject({ status: "failed", error: "storage offline" });
    expect(harness.state.aiSummary).toEqual(oldAiSummary);
  });

  it("does not let a generic AI read overwrite a newer active AI operation", async () => {
    const pending = deferred();
    const harness = readerHarness();
    const request = harness.read({ loadVideoAiSummary: vi.fn(() => pending.promise) }, { parts: ["aiSummary"] });
    harness.replace({ ...harness.state, generatingAiSummary: true, aiSummaryJobsByKey: { [videoKey]: { seriesId, videoId, jobId: "new-ai-job" } } });
    const generating = harness.state;
    pending.resolve(freshAiSummary);
    await request;
    expect(harness.state).toBe(generating);
    expect(harness.state.generatingAiSummary).toBe(true);
  });

  it("can read an existing AI artifact without stopping the matching active operation", async () => {
    const operation = { seriesId, videoId, jobId: "active-ai-job" };
    const harness = readerHarness({ ...selectedState(), generatingAiSummary: true, aiSummaryJobsByKey: { [videoKey]: operation } });
    await harness.read({ loadVideoAiSummary: vi.fn().mockResolvedValue(freshAiSummary) }, { parts: ["aiSummary"] });
    expect(harness.state.aiSummary).toEqual(freshAiSummary);
    expect(harness.state.generatingAiSummary).toBe(true);
    expect(harness.state.aiSummaryJobsByKey[videoKey]).toEqual(operation);
  });

  it("shows only relevant failures and passes only failed parts to its local retry", () => {
    const onRetry = vi.fn();
    const record = { generationCompleted: true, parts: {
      library: { status: "ready", error: "" }, tools: { status: "failed", error: "工具离线" },
      summary: { status: "failed", error: "逐字稿离线" }, aiSummary: { status: "failed", error: "概括离线" },
    } };
    const mounted = render(<WorkspaceContentReadNotice record={record} toolId="overview" onRetry={onRetry} />);
    expect(screen.getByText("已生成，但部分结果读取失败")).toBeInTheDocument();
    expect(screen.getByText(/只重新读取，不会重新生成或调用 AI/)).toBeInTheDocument();
    expect(screen.queryByText(/概括离线/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重新读取" }));
    expect(onRetry).toHaveBeenCalledWith(["tools", "summary"]);
    mounted.rerender(<WorkspaceContentReadNotice record={{ ...record, parts: { ...record.parts,
      summary: { status: "loading", error: "逐字稿离线" } } }} toolId="overview" onRetry={onRetry} />);
    expect(screen.getByRole("button", { name: "正在重新读取" })).toBeDisabled();
    expect(screen.getByText(/逐字稿离线/)).toBeInTheDocument();
  });
});
