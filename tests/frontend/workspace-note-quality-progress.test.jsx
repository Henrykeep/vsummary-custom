import { act, cleanup, renderHook } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { advanceGenerationSteps, generationStageLabel } from "@workspace/workspace/model/generationSteps";
import { useAiSummaryJob } from "@workspace/workspace/model/useAiSummaryJob";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("note quality review remains an active generation step", () => {
  it("keeps review and recheck in the same running AI lane without finishing other work", () => {
    let steps = advanceGenerationSteps([], { status: "running", stage: "summarize", detail: "章节处理中" });
    steps = advanceGenerationSteps(steps, { status: "running", stage: "generate_ai_summary", detail: "生成中" });
    for (const stage of ["reviewing_ai_summary", "rechecking_ai_summary"]) {
      steps = advanceGenerationSteps(steps, { status: "running", stage, detail: "正在核验原文" });
      expect(steps).toHaveLength(2);
      expect(steps.find((step) => step.id === "ai_summary")).toMatchObject({ status: "running", detail: "正在核验原文", label: generationStageLabel(stage) });
      expect(steps.find((step) => step.id === "summarize").status).toBe("running");
    }
    expect(generationStageLabel("reviewing_ai_summary")).toBe("对照原文检查讲义完整性");
    expect(generationStageLabel("rechecking_ai_summary")).toBe("补齐要点并复核讲义");
    expect(generationStageLabel("auto_artifacts")).toBe("安排后台生成内容");
    expect(generationStageLabel("auto_mindmap")).toBe("安排后台生成思维导图");
    expect(generationStageLabel("auto_knowledge_cards")).toBe("安排后台生成知识卡片");
  });

  it("shows review immediately and rejects older polling text or late events after unmount", async () => {
    let resolvePoll;
    let receive;
    const dispatch = vi.fn();
    const api = {
      loadJob: vi.fn(() => new Promise((resolve) => { resolvePoll = resolve; })),
      subscribeDurableJobProgress: vi.fn((_jobId, listener) => { receive = listener; return vi.fn(); }),
      loadVideoAiSummary: vi.fn(),
    };
    const job = { seriesId: "series", videoId: "video", jobId: "job" };
    const mounted = renderHook(() => useAiSummaryJob({ api, dispatch, job }));
    await act(async () => receive({ status: "running", stage: "reviewing_ai_summary", detail: "正在对照原文检查讲义完整性" }));
    expect(dispatch).toHaveBeenLastCalledWith({ type: "ai_summary_sync_pending", seriesId: "series", videoId: "video", message: "正在对照原文检查讲义完整性" });
    await act(async () => resolvePoll({ status: "running", detail: "旧生成步骤" }));
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ message: "旧生成步骤" }));
    expect(api.loadVideoAiSummary).not.toHaveBeenCalled();
    mounted.unmount();
    const calls = dispatch.mock.calls.length;
    receive({ status: "running", stage: "rechecking_ai_summary", detail: "过时任务" });
    expect(dispatch).toHaveBeenCalledTimes(calls);
  });

  it("keeps real API review detail through later polls and ignores replayed SSE history", async () => {
    vi.useFakeTimers();
    let receive;
    const dispatch = vi.fn();
    const api = {
      loadJob: vi.fn().mockResolvedValue({ status: "running", latest_event: { sequence: 2, detail: "生成初稿" } }),
      subscribeDurableJobProgress: vi.fn((_jobId, listener) => { receive = listener; return vi.fn(); }),
      loadVideoAiSummary: vi.fn(),
    };
    renderHook(() => useAiSummaryJob({ api, dispatch, job: { seriesId: "series", videoId: "video", jobId: "job" } }));
    await act(async () => {});
    await act(async () => receive({ status: "running", sequence: 8, stage: "rechecking_ai_summary", detail: "正在补齐并复核讲义" }));
    api.loadJob.mockResolvedValue({ status: "running", latest_event: { sequence: 8, stage: "rechecking_ai_summary", detail: "正在补齐并复核讲义" } });
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ message: "正在补齐并复核讲义" }));
    const calls = dispatch.mock.calls.length;
    await act(async () => receive({ status: "running", sequence: 2, detail: "回放旧初稿" }));
    api.loadJob.mockResolvedValue({ status: "running", latest_event: { sequence: 4, detail: "旧轮询事件" } });
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(dispatch).toHaveBeenCalledTimes(calls);
    api.loadJob.mockResolvedValue({ status: "running", latest_event: { sequence: 9, detail: "复核完成，正在保存" } });
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ message: "复核完成，正在保存" }));
    expect(api.loadVideoAiSummary).not.toHaveBeenCalled();
  });

  it("does not replace live review progress with an older poll connection error", async () => {
    let rejectPoll;
    let receive;
    const dispatch = vi.fn();
    const api = {
      loadJob: vi.fn(() => new Promise((_resolve, reject) => { rejectPoll = reject; })),
      subscribeDurableJobProgress: vi.fn((_jobId, listener) => { receive = listener; return vi.fn(); }),
    };
    renderHook(() => useAiSummaryJob({ api, dispatch, job: { seriesId: "series", videoId: "video", jobId: "job" } }));
    await act(async () => receive({ status: "running", sequence: 8, detail: "正在补齐并复核讲义" }));
    await act(async () => rejectPoll(new Error("old request disconnected")));
    expect(dispatch).toHaveBeenCalledTimes(1);
    expect(dispatch).toHaveBeenLastCalledWith(expect.objectContaining({ message: "正在补齐并复核讲义" }));
  });
});
