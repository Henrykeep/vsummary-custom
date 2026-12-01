import { useReducer } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { createInitialWorkspaceState, workspaceReducer } from "@workspace/workspace/model/workspaceReducer";
import { createWorkspaceDataEffects } from "@workspace/workspace/model/useWorkspaceDataEffects";
import { createWorkspaceApi } from "@workspace/workspace/model/workspaceApi";

const storage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
const mindmap = { id: "root", title: "已经生成的知识地图", children: [{ id: "child", title: "核心机制", children: [] }] };
const tools = { overview: { generated: false }, aiSummary: { generated: false }, mindmap: { generated: true, available: true }, knowledgeCards: { generated: false }, notes: { generated: false } };
const library = { workspace: { id: "workspace", title: "学习工作区" }, series: [
  { id: "series-1", title: "第一门课", videos: [{ id: "video-1", processed: true }, { id: "video-2", processed: true }] },
  { id: "series-2", title: "第二门课", videos: [{ id: "video-3", processed: true }] },
] };

function selectedState(scope = "video") {
  return { ...createInitialWorkspaceState({ storage }), library, selectedSeriesId: "series-1", selectedVideoId: scope === "video" ? "video-1" : null,
    selectedContextType: scope, tools, mindmap, seriesMindmap: mindmap,
    error: "另一个请求的错误", knowledgeCardsGenerating: true, knowledgeCardsLoading: true,
    knowledgeCardsGenerationProgress: { status: "running", progress: 40 }, generatingVideoKey: "video:series-1/video-1",
    generationSnapshot: { status: "running", progress: 60 }, downloadingVideoKey: "series-1/video-2", videoDownloadProgress: { progress: 80 },
    notesLoading: true, savingNote: true, generatingSeriesMindmap: true, ragModelsLoading: true };
}

function readAction(scope, operation, requestId = 1, extra = {}) {
  return { type: `${scope === "series" ? "series_" : ""}mindmap_${operation}`, seriesId: "series-1", ...(scope === "video" ? { videoId: "video-1" } : {}), requestId, ...extra };
}

describe("isolated mindmap reads", () => {
  it.each(["video", "series"])("limits a %s read failure to its own loading and error fields", (scope) => {
    const initial = selectedState(scope);
    const reading = workspaceReducer(initial, readAction(scope, "loading_started"));
    const failed = workspaceReducer(reading, readAction(scope, "load_failed", 1, { message: "临时无法读取导图" }));
    const localPrefix = scope === "series" ? "seriesMindmap" : "mindmap";
    expect(failed[`${localPrefix}Loading`]).toBe(false);
    expect(failed[`${localPrefix}Error`]).toBe("临时无法读取导图");
    expect(failed[localPrefix]).toBe(mindmap);
    for (const property of ["error", "knowledgeCardsGenerating", "knowledgeCardsLoading", "knowledgeCardsGenerationProgress", "generatingVideoKey", "generationSnapshot", "downloadingVideoKey", "videoDownloadProgress", "notesLoading", "savingNote", "generatingSeriesMindmap", "ragModelsLoading"]) {
      expect(failed[property], property).toBe(initial[property]);
    }
  });

  it.each(["video", "series"])("rejects stale %s failures and successful results after a newer read starts", (scope) => {
    const first = workspaceReducer(selectedState(scope), readAction(scope, "loading_started", 1));
    const latest = workspaceReducer(first, readAction(scope, "loading_started", 2));
    expect(workspaceReducer(latest, readAction(scope, "load_failed", 1, { message: "旧请求的错误" }))).toBe(latest);
    expect(workspaceReducer(latest, readAction(scope, "loaded", 1, { mindmap: { id: "stale", title: "旧内容" } }))).toBe(latest);
    const complete = workspaceReducer(latest, readAction(scope, "loaded", 2, { mindmap }));
    expect(complete[scope === "series" ? "seriesMindmapLoading" : "mindmapLoading"]).toBe(false);
    expect(complete.error).toBe("另一个请求的错误");
    expect(workspaceReducer(complete, readAction(scope, "load_failed", 2, { message: "迟到的重复错误" }))).toBe(complete);
  });

  it.each(["video", "series"])("ignores a %s response for a different selection", (scope) => {
    const reading = workspaceReducer(selectedState(scope), readAction(scope, "loading_started", 1));
    const next = { ...reading, selectedSeriesId: "series-2", selectedVideoId: scope === "video" ? "video-3" : null };
    expect(workspaceReducer(next, readAction(scope, "loaded", 1, { mindmap }))).toBe(next);
    expect(workspaceReducer(next, readAction(scope, "load_failed", 1, { message: "上一门课的错误" }))).toBe(next);
    expect(workspaceReducer(next, readAction(scope, "loading_started", 3))).toBe(next);
  });

  it.each([{ type: "series_context_selected" }, { type: "series_selected", seriesId: "series-1" }])("retains a pending read when the same series is selected with $type", (action) => {
    const reading = workspaceReducer(selectedState("series"), readAction("series", "loading_started", 1));
    const repeated = workspaceReducer(reading, action);
    expect(repeated).toBe(reading);
    const complete = workspaceReducer(repeated, readAction("series", "loaded", 1, { mindmap }));
    expect(complete.seriesMindmapLoading).toBe(false);
    expect(complete.seriesMindmap).toBe(mindmap);
  });

  it.each(["video", "series"])("retries a %s read only when idle and in the matching scope", (scope) => {
    const initial = selectedState(scope);
    const prefix = scope === "series" ? "seriesMindmap" : "mindmap";
    const action = { type: `${scope === "series" ? "series_" : ""}mindmap_retry_requested` };
    const requested = workspaceReducer(initial, action);
    expect(requested[`${prefix}ReadRevision`]).toBe((initial[`${prefix}ReadRevision`] ?? 0) + 1);
    expect(requested[`${prefix}Loading`]).toBe(initial[`${prefix}Loading`]);
    const busy = { ...initial, [`${prefix}Loading`]: true };
    expect(workspaceReducer(busy, action)).toBe(busy);
    const wrongScope = { ...initial, selectedContextType: scope === "series" ? "video" : "series" };
    expect(workspaceReducer(wrongScope, action)).toBe(wrongScope);
  });

  it.each([
    { type: "video_selected", seriesId: "series-1", videoId: "video-2" },
    { type: "series_selected", seriesId: "series-2" },
    { type: "series_context_selected" },
    { type: "playground_selected" },
    { type: "library_home_selected" },
  ])("clears local read errors immediately during $type", (action) => {
    const initial = { ...selectedState(), mindmapError: "旧视频读取失败", seriesMindmapError: "旧课程读取失败", mindmapReadRequestId: 1, seriesMindmapReadRequestId: 2 };
    const next = workspaceReducer(initial, action);
    expect(next.mindmapError).toBe("");
    expect(next.seriesMindmapError).toBe("");
    expect(next.mindmapReadRequestId).toBeNull();
    expect(next.seriesMindmapReadRequestId).toBeNull();
  });

  it.each(["video", "series"])("retries failed %s reads through the existing effect without paid generation", async (scope) => {
    const reads = vi.fn().mockRejectedValueOnce(new Error("网络暂时中断")).mockResolvedValue(mindmap);
    const unusedRequest = vi.fn(() => new Promise(() => {}));
    const api = new Proxy({ [scope === "series" ? "loadSeriesMindmap" : "loadVideoMindmap"]: reads }, {
      get: (target, name) => target[name] ?? unusedRequest,
    });
    const useDataEffects = createWorkspaceDataEffects(api);
    const prefix = scope === "series" ? "seriesMindmap" : "mindmap";
    const { result, unmount } = renderHook(() => {
      const [state, dispatch] = useReducer(workspaceReducer, { ...selectedState(scope), [prefix]: null });
      useDataEffects(state, dispatch);
      return { state, retry: () => dispatch({ type: `${scope === "series" ? "series_" : ""}mindmap_retry_requested` }) };
    });
    await waitFor(() => expect(result.current.state[`${prefix}Error`]).toBe("网络暂时中断"));
    expect(reads).toHaveBeenCalledTimes(1);
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.state[prefix]).toEqual(mindmap));
    expect(result.current.state[`${prefix}Error`]).toBe("");
    expect(reads).toHaveBeenCalledTimes(2);
    expect(reads).toHaveBeenLastCalledWith(...(scope === "series" ? ["series-1"] : ["series-1", "video-1"]));
    unmount();
  });

  it("keeps a newer video read when a cancelled old request rejects after navigation", async () => {
    let rejectFirst;
    const loadVideoMindmap = vi.fn().mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectFirst = reject; }))
      .mockResolvedValue({ ...mindmap, id: "new-video" });
    const api = new Proxy({ loadVideoMindmap }, { get: (target, name) => target[name] ?? (() => new Promise(() => {})) });
    const useDataEffects = createWorkspaceDataEffects(api);
    const { result, unmount } = renderHook(() => {
      const [state, dispatch] = useReducer(workspaceReducer, selectedState());
      useDataEffects(state, dispatch);
      return { state, select: () => { dispatch({ type: "video_selected", seriesId: "series-1", videoId: "video-2" }); dispatch({ type: "tools_loaded", tools }); } };
    });
    expect(loadVideoMindmap).toHaveBeenCalledTimes(1);
    act(() => result.current.select());
    await waitFor(() => expect(result.current.state.mindmap?.id).toBe("new-video"));
    await act(async () => { rejectFirst(new Error("旧视频请求中断")); });
    expect(result.current.state.mindmap?.id).toBe("new-video");
    expect(result.current.state.mindmapError).toBe("");
    unmount();
  });

  it("uses GET for both existing mindmap endpoints and treats a missing series map as ungenerated", async () => {
    const fetch = vi.fn().mockResolvedValueOnce({ ok: true, json: async () => mindmap }).mockResolvedValueOnce({ ok: false, status: 404 });
    const api = createWorkspaceApi({ fetch });
    expect(await api.loadVideoMindmap("series/one", "video?one")).toEqual(expect.objectContaining({ id: "root" }));
    expect(await api.loadSeriesMindmap("series/one")).toBeNull();
    expect(fetch.mock.calls.map(([address]) => address)).toEqual([
      "/api/videos/series%2Fone/video%3Fone/mindmap", "/api/series/series%2Fone/mindmap",
    ]);
    for (const [, options] of fetch.mock.calls) expect(options?.method ?? "GET").toBe("GET");
  });
});
