import { useReducer } from "react";
import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createInitialWorkspaceState, workspaceReducer } from "@workspace/workspace/model/workspaceReducer";
import { createWorkspaceContentActionFactory } from "@workspace/workspace/model/workspaceContentActions";
import { useKnowledgeCardsJob } from "@workspace/workspace/model/useKnowledgeCardsJob";
import { WorkspaceKnowledgeCardsView } from "@workspace/workspace/ui/views/WorkspaceKnowledgeCardsView";

const storage = { getItem: () => null, setItem: () => {}, removeItem: () => {} };
const cardsA = { videoId: "video-a", cards: [{ id: "card-a", title: "A 的知识卡片" }] };
const cardsB = { videoId: "video-b", cards: [{ id: "card-b", title: "B 的知识卡片" }] };
const scope = { seriesId: "series-a", videoId: "video-a", operationId: "operation-a", jobId: "job-a" };
const tools = { knowledgeCards: { available: true, generated: true } };
function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((accept, decline) => { resolve = accept; reject = decline; });
  return { promise, resolve, reject };
}
function initial() {
  return { ...createInitialWorkspaceState({ storage }), selectedContextType: "video", selectedSeriesId: "series-a", selectedVideoId: "video-a", tools,
    library: { series: [{ id: "series-a", videos: [{ id: "video-a", processed: true }, { id: "video-b", processed: true }] }] },
    error: "其他任务的提示", generatingSeriesMindmap: true, savingNote: true, knowledgeCardsByVideoKey: { "series-a/video-b": cardsB } };
}
function submitted(state = initial(), selectedScope = scope) {
  return workspaceReducer(workspaceReducer(state, { type: "knowledge_cards_generation_started", ...selectedScope, startedAt: 10 }),
    { type: "knowledge_cards_generation_submitted", ...selectedScope, snapshot: { status: "queued" } });
}
afterEach(cleanup);

describe("knowledge cards stay with their source video", () => {
  it("caches A's late completion without replacing B's existing cards or tools", () => {
    const selectedB = workspaceReducer(submitted(), { type: "video_selected", seriesId: "series-a", videoId: "video-b" });
    const readyB = { ...selectedB, tools, knowledgeCards: cardsB };
    const next = workspaceReducer(readyB, { type: "knowledge_cards_loaded", ...scope, cards: cardsA, feedbackMessage: "A 已完成" });
    expect(next.knowledgeCards).toBe(cardsB);
    expect(next.tools).toBe(tools);
    expect(next.knowledgeCardsFeedback).toBeNull();
    expect(next.knowledgeCardsByVideoKey["series-a/video-a"]).toBe(cardsA);
    const returned = workspaceReducer(next, { type: "video_selected", seriesId: "series-a", videoId: "video-a" });
    expect(returned.knowledgeCards).toBe(cardsA);
    expect(returned.knowledgeCardsGenerating).toBe(false);
  });

  it("restores A's ongoing job after navigating away and back", () => {
    const selectedB = workspaceReducer(submitted(), { type: "video_selected", seriesId: "series-a", videoId: "video-b" });
    expect(selectedB.knowledgeCardsGenerating).toBe(false);
    const returned = workspaceReducer(selectedB, { type: "video_selected", seriesId: "series-a", videoId: "video-a" });
    expect(returned.knowledgeCardsGenerating).toBe(true);
    expect(returned.knowledgeCardsTasksByKey["series-a/video-a"].jobId).toBe("job-a");
  });

  it("rejects an old operation's success, progress and error after a new generation starts", () => {
    const latest = submitted(submitted(), { ...scope, operationId: "operation-new", jobId: "job-new" });
    for (const action of [
      { type: "knowledge_cards_loaded", ...scope, cards: cardsA },
      { type: "knowledge_cards_generation_progress_updated", ...scope, snapshot: { status: "running", progress: 80 } },
      { type: "knowledge_cards_generation_failed", ...scope, message: "旧任务错误" },
    ]) expect(workspaceReducer(latest, action)).toBe(latest);
  });

  it("rejects obsolete reads, including a read started before regeneration", () => {
    const reading = workspaceReducer(initial(), { type: "knowledge_cards_loading_started", seriesId: "series-a", videoId: "video-a", requestId: 1 });
    const latest = workspaceReducer(reading, { type: "knowledge_cards_loading_started", seriesId: "series-a", videoId: "video-a", requestId: 2 });
    expect(workspaceReducer(latest, { type: "knowledge_cards_loaded", seriesId: "series-a", videoId: "video-a", requestId: 1, cards: cardsA })).toBe(latest);
    const generating = submitted(latest);
    expect(workspaceReducer(generating, { type: "knowledge_cards_loaded", seriesId: "series-a", videoId: "video-a", requestId: 2, generationId: null, cards: cardsA })).toBe(generating);
  });

  it("limits failures to cards and does not clear another task's loading state", () => {
    const next = workspaceReducer(submitted(), { type: "knowledge_cards_generation_failed", ...scope, status: "failed", message: "提炼失败" });
    expect(next.knowledgeCardsError).toBe("提炼失败");
    expect(next.savingNote).toBe(true);
    expect(next.generatingSeriesMindmap).toBe(true);
    expect(next.error).toBe("其他任务的提示");
    const selectedB = workspaceReducer(submitted(), { type: "video_selected", seriesId: "series-a", videoId: "video-b" });
    const failedA = workspaceReducer(selectedB, { type: "knowledge_cards_generation_failed", ...scope, message: "A 失败" });
    expect(failedA.knowledgeCardsError).toBe("");
    expect(failedA.knowledgeCards).toBe(cardsB);
  });

  it("submits once under rapid duplicate clicks and carries operation identity", async () => {
    let resolveSubmission;
    const generateVideoKnowledgeCards = vi.fn(() => new Promise((resolve) => { resolveSubmission = resolve; }));
    const dispatch = vi.fn();
    const actions = createWorkspaceContentActionFactory({ generateVideoKnowledgeCards })({ state: initial(), dispatch });
    const first = actions.onGenerateKnowledgeCards();
    await actions.onGenerateKnowledgeCards();
    expect(generateVideoKnowledgeCards).toHaveBeenCalledTimes(1);
    resolveSubmission({ jobId: "job-a", status: "queued" });
    await first;
    const started = dispatch.mock.calls[0][0];
    expect(started).toMatchObject({ type: "knowledge_cards_generation_started", seriesId: "series-a", videoId: "video-a" });
    expect(dispatch.mock.calls[1][0]).toMatchObject({ type: "knowledge_cards_generation_submitted", operationId: started.operationId, jobId: "job-a" });
  });

  it("recovers a completed job and retries only its result GET after a read failure", async () => {
    const api = { loadJob: vi.fn().mockResolvedValue({ status: "succeeded" }),
      loadVideoKnowledgeCards: vi.fn().mockRejectedValueOnce(new Error("网络中断")).mockResolvedValue(cardsA),
      subscribeDurableJobProgress: vi.fn(() => vi.fn()), generateVideoKnowledgeCards: vi.fn() };
    const { result, unmount } = renderHook(() => {
      const [state, dispatch] = useReducer(workspaceReducer, submitted());
      useKnowledgeCardsJob({ api, dispatch, job: state.knowledgeCardsTasksByKey["series-a/video-a"] });
      return { state, retry: () => dispatch({ type: "knowledge_cards_retry_requested" }) };
    });
    await waitFor(() => expect(result.current.state.knowledgeCardsError).toContain("已生成，但结果暂时无法读取"));
    act(() => result.current.retry());
    await waitFor(() => expect(result.current.state.knowledgeCards).toBe(cardsA));
    expect(api.loadVideoKnowledgeCards).toHaveBeenCalledTimes(2);
    expect(api.loadJob).toHaveBeenCalledTimes(1);
    expect(api.generateVideoKnowledgeCards).not.toHaveBeenCalled();
    unmount();
  });

  it.each(["queued", "running", "failed", "cancelled"])("keeps an SSE-confirmed completion ahead of a late %s status response", async (status) => {
    const pending = deferred();
    let emit;
    const unsubscribe = vi.fn();
    const api = { loadJob: vi.fn(() => pending.promise), loadVideoKnowledgeCards: vi.fn().mockResolvedValue(cardsA),
      subscribeDurableJobProgress: vi.fn((_jobId, listener) => { emit = listener; return unsubscribe; }),
      generateVideoKnowledgeCards: vi.fn() };
    const { result, unmount } = renderHook(() => {
      const [state, dispatch] = useReducer(workspaceReducer, submitted());
      useKnowledgeCardsJob({ api, dispatch, job: state.knowledgeCardsTasksByKey["series-a/video-a"] });
      return state;
    });
    expect(api.loadJob).toHaveBeenCalledTimes(1);
    act(() => emit({ status: "completed", progress: 100 }));
    await act(async () => { pending.resolve({ status, error: "旧响应不能覆盖已完成事件" }); await pending.promise; });
    await waitFor(() => expect(result.current.knowledgeCards).toBe(cardsA));
    expect(result.current.knowledgeCardsTasksByKey["series-a/video-a"].snapshot.status).toBe("completed");
    expect(result.current.knowledgeCardsError).toBe("");
    expect(api.loadVideoKnowledgeCards).toHaveBeenCalledExactlyOnceWith("series-a", "video-a");
    expect(api.loadJob).toHaveBeenCalledTimes(1);
    expect(api.generateVideoKnowledgeCards).not.toHaveBeenCalled();
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    unmount();
  });

  it.each([503, 401, 403, 404])("reads the SSE-confirmed result even when the older status GET fails with %s", async (status) => {
    const pending = deferred();
    let emit;
    const api = { loadJob: vi.fn(() => pending.promise), loadVideoKnowledgeCards: vi.fn().mockResolvedValue(cardsA),
      subscribeDurableJobProgress: vi.fn((_jobId, listener) => { emit = listener; return vi.fn(); }),
      generateVideoKnowledgeCards: vi.fn() };
    const { result, unmount } = renderHook(() => {
      const [state, dispatch] = useReducer(workspaceReducer, submitted());
      useKnowledgeCardsJob({ api, dispatch, job: state.knowledgeCardsTasksByKey["series-a/video-a"] });
      return state;
    });
    act(() => emit({ status: "completed", progress: 100 }));
    await act(async () => {
      pending.reject(Object.assign(new Error("旧状态查询失败"), { status }));
      await pending.promise.catch(() => {});
    });
    await waitFor(() => expect(result.current.knowledgeCards).toBe(cardsA));
    expect(result.current.knowledgeCardsError).toBe("");
    expect(result.current.knowledgeCardsTasksByKey["series-a/video-a"].syncPaused).toBe(false);
    expect(api.loadJob).toHaveBeenCalledTimes(1);
    expect(api.loadVideoKnowledgeCards).toHaveBeenCalledExactlyOnceWith("series-a", "video-a");
    expect(api.generateVideoKnowledgeCards).not.toHaveBeenCalled();
    unmount();
  });

  it("ignores late running and failure events while reading an already confirmed completed result", async () => {
    const pendingStatus = deferred();
    const pendingCards = deferred();
    let emit;
    const api = { loadJob: vi.fn(() => pendingStatus.promise), loadVideoKnowledgeCards: vi.fn(() => pendingCards.promise),
      subscribeDurableJobProgress: vi.fn((_jobId, listener) => { emit = listener; return vi.fn(); }) };
    const { result, unmount } = renderHook(() => {
      const [state, dispatch] = useReducer(workspaceReducer, submitted());
      useKnowledgeCardsJob({ api, dispatch, job: state.knowledgeCardsTasksByKey["series-a/video-a"] });
      return state;
    });
    act(() => emit({ status: "completed", progress: 100 }));
    await act(async () => { pendingStatus.resolve({ status: "running" }); await pendingStatus.promise; });
    await waitFor(() => expect(api.loadVideoKnowledgeCards).toHaveBeenCalledTimes(1));
    act(() => {
      for (const status of ["running", "failed", "cancelled"]) emit({ status, error: "迟到事件" });
    });
    expect(result.current.knowledgeCardsError).toBe("");
    expect(result.current.knowledgeCardsTasksByKey["series-a/video-a"].snapshot.status).toBe("completed");
    await act(async () => { pendingCards.resolve(cardsA); await pendingCards.promise; });
    await waitFor(() => expect(result.current.knowledgeCards).toBe(cardsA));
    expect(api.loadVideoKnowledgeCards).toHaveBeenCalledTimes(1);
    unmount();
  });

  it("unsubscribes on navigation and ignores a late old-scope response", async () => {
    let resolveStatus;
    const unsubscribe = vi.fn();
    const api = { loadJob: vi.fn(() => new Promise((resolve) => { resolveStatus = resolve; })),
      subscribeDurableJobProgress: vi.fn(() => unsubscribe), loadVideoKnowledgeCards: vi.fn().mockResolvedValue(cardsA) };
    const dispatch = vi.fn();
    const { rerender, unmount } = renderHook(({ job }) => useKnowledgeCardsJob({ api, dispatch, job }), {
      initialProps: { job: submitted().knowledgeCardsTasksByKey["series-a/video-a"] },
    });
    rerender({ job: null });
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    await act(async () => resolveStatus({ status: "succeeded" }));
    expect(api.loadVideoKnowledgeCards).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
    unmount();
  });

  it("handles synchronous terminal notifications without leaking a subscription", () => {
    const unsubscribe = vi.fn();
    const api = { subscribeDurableJobProgress: vi.fn((_jobId, callback) => { callback({ status: "failed", error: "服务拒绝" }); return unsubscribe; }), loadJob: vi.fn() };
    const dispatch = vi.fn();
    const { unmount } = renderHook(() => useKnowledgeCardsJob({ api, dispatch, job: submitted().knowledgeCardsTasksByKey["series-a/video-a"] }));
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "knowledge_cards_generation_failed", jobId: "job-a", message: "服务拒绝" }));
    expect(unsubscribe).toHaveBeenCalledTimes(1);
    expect(api.loadJob).not.toHaveBeenCalled();
    unmount();
  });

  it("offers a read-only recovery action and blocks duplicate generation while pending", () => {
    const onRetryKnowledgeCards = vi.fn();
    const onGenerateKnowledgeCards = vi.fn();
    render(<WorkspaceKnowledgeCardsView tools={tools} knowledgeCardsError="已生成，结果读取中断" knowledgeCardsRecoveryPending onRetryKnowledgeCards={onRetryKnowledgeCards} onGenerateKnowledgeCards={onGenerateKnowledgeCards} />);
    fireEvent.click(screen.getByRole("button", { name: "重新检查任务或读取结果" }));
    expect(onRetryKnowledgeCards).toHaveBeenCalledTimes(1);
    expect(onGenerateKnowledgeCards).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "重新生成知识卡片" })).not.toBeInTheDocument();
  });
});
