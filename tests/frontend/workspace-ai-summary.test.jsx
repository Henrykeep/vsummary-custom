import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceAiSummaryView } from "@workspace/workspace/ui/views/WorkspaceAiSummaryView";
import { useAiSummaryJob } from "@workspace/workspace/model/useAiSummaryJob";
import { createWorkspaceContentActionFactory } from "@workspace/workspace/model/workspaceContentActions";
import { createInitialWorkspaceState, workspaceReducer } from "@workspace/workspace/model/workspaceReducer";
import { buildVideoKey } from "@workspace/workspace/model/workspaceControllerUtils";
import { loadAiSummaryJobs, persistAiSummaryJobs } from "@workspace/workspace/model/aiSummaryJobs";
import { createWorkspaceApi } from "@workspace/workspace/model/workspaceApi";

vi.mock("@workspace/workspace/ui/shared/WorkspaceMarkdownMessage", () => ({ WorkspaceMarkdownMessage: ({ content }) => <span>{content}</span> }));
const summary = { title: "原概括", content: "原始课程内容" };
const scope = { seriesId: "series", videoId: "video" };
const job = { ...scope, jobId: "job-1" };
const videoKey = buildVideoKey(scope.seriesId, scope.videoId);
const deferred = () => {
  let resolve;
  let reject;
  const promise = new Promise((resolvePromise, rejectPromise) => { resolve = resolvePromise; reject = rejectPromise; });
  return { promise, resolve, reject };
};
const memoryStorage = () => {
  const values = new Map();
  return { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: (key) => values.delete(key) };
};
const stateFor = () => ({ ...createInitialWorkspaceState({ storage: memoryStorage() }), selectedSeriesId: scope.seriesId, selectedVideoId: scope.videoId, selectedContextType: "video" });
const requestId = "5ef4ac9b-745d-43e8-8c7b-7bb4755e31b5";
const uncertain = { ...scope, requestId, template: "detailed", phase: "uncertain" };

afterEach(() => vi.useRealTimers());

describe("AI summary editing and generation", () => {
  it("reports editing state so the host can show writing controls instead of reading tools", () => {
    const onEditingChange = vi.fn();
    const mounted = render(<WorkspaceAiSummaryView aiSummary={summary} onEditingChange={onEditingChange} />);
    expect(onEditingChange).toHaveBeenLastCalledWith(false);
    fireEvent.click(screen.getByRole("button", { name: "编辑 AI 概括" }));
    expect(onEditingChange).toHaveBeenLastCalledWith(true);
    fireEvent.click(screen.getByRole("button", { name: "取消", exact: true }));
    expect(onEditingChange).toHaveBeenLastCalledWith(false);
    fireEvent.click(screen.getByRole("button", { name: "编辑 AI 概括" }));
    mounted.unmount();
    expect(onEditingChange).toHaveBeenLastCalledWith(false);
  });

  it("changes style without an AI call and submits the selected style explicitly", async () => {
    const onGenerate = vi.fn().mockResolvedValue(true);
    render(<WorkspaceAiSummaryView onGenerate={onGenerate} />);
    fireEvent.change(screen.getByRole("combobox", { name: "AI 概括生成模式" }), { target: { value: "detailed" } });
    expect(onGenerate).not.toHaveBeenCalled();
    expect(screen.getByText(/不补造原文没有的内容/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "生成 AI 概括" }));
    await waitFor(() => expect(onGenerate).toHaveBeenCalledExactlyOnceWith("detailed"));
  });

  it("requires confirmation before replacing the current content", async () => {
    const pending = deferred();
    const onGenerate = vi.fn(() => pending.promise);
    render(<WorkspaceAiSummaryView aiSummary={summary} onGenerate={onGenerate} />);
    fireEvent.click(screen.getByRole("button", { name: "生成偏好", expanded: false }));
    fireEvent.change(screen.getByRole("combobox"), { target: { value: "minimal" } });
    fireEvent.click(screen.getByRole("button", { name: "重新生成 AI 概括" }));
    await waitFor(() => expect(screen.getByRole("dialog", { name: "重新生成 AI 概括？" })).toBeVisible());
    expect(screen.getByText(/包括你的手动编辑/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    expect(onGenerate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "重新生成 AI 概括" }));
    fireEvent.click(screen.getByRole("button", { name: "确认生成快速回顾" }));
    expect(onGenerate).toHaveBeenCalledExactlyOnceWith("minimal");
    expect(screen.getByRole("button", { name: "重新生成 AI 概括" })).toBeDisabled();
    await act(async () => pending.resolve(true));
  });

  it("prioritizes the saved document and only reveals next-generation controls on demand", () => {
    const onGenerate = vi.fn();
    const { container } = render(<WorkspaceAiSummaryView aiSummary={summary} onGenerate={onGenerate} compactHeader />);
    expect(screen.getByRole("heading", { name: summary.title })).toBeVisible();
    expect(screen.getByText(summary.content)).toBeVisible();
    expect(screen.queryByRole("combobox", { name: "AI 概括生成模式" })).not.toBeInTheDocument();
    expect(container.querySelector("details, summary")).toBeNull();
    const preferences = screen.getByRole("button", { name: "生成偏好", expanded: false });
    expect(screen.getByRole("group", { name: "概括阅读操作" })).toContainElement(preferences);
    expect(screen.getByRole("group", { name: "概括阅读操作" })).toContainElement(screen.getByRole("button", { name: "编辑 AI 概括" }));
    expect(document.getElementById(preferences.getAttribute("aria-controls"))).not.toBeVisible();
    fireEvent.click(preferences);
    expect(screen.getByRole("combobox", { name: "AI 概括生成模式" })).toBeVisible();
    expect(preferences).toHaveAttribute("aria-expanded", "true");
    expect(onGenerate).not.toHaveBeenCalled();
  });

  it("keeps recovery and its frozen configuration visible without opening generation preferences", () => {
    render(<WorkspaceAiSummaryView aiSummary={summary} operation={uncertain} />);
    expect(screen.getByRole("region", { name: "AI 概括恢复" })).toBeVisible();
    expect(screen.getByText(/原生成模式：课程讲义/)).toBeVisible();
    expect(screen.queryByRole("combobox", { name: "AI 概括生成模式" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "生成偏好", expanded: false }));
    const picker = screen.getByRole("combobox", { name: "AI 概括生成模式" });
    expect(picker).toBeVisible();
    expect(picker).toHaveValue("detailed");
    expect(picker).toBeDisabled();
    expect(screen.getByRole("region", { name: "AI 概括恢复" })).toBeVisible();
  });

  it("closes preferences on Escape and restores focus without losing the selected style", () => {
    const onGenerate = vi.fn();
    render(<WorkspaceAiSummaryView aiSummary={summary} onGenerate={onGenerate} />);
    const preferences = screen.getByRole("button", { name: "生成偏好" });
    fireEvent.click(preferences);
    const picker = screen.getByRole("combobox", { name: "AI 概括生成模式" });
    fireEvent.change(picker, { target: { value: "minimal" } });
    picker.focus();
    fireEvent.keyDown(picker, { key: "Escape" });
    expect(preferences).toHaveFocus();
    expect(preferences).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(preferences);
    expect(screen.getByRole("combobox", { name: "AI 概括生成模式" })).toHaveValue("minimal");
    expect(onGenerate).not.toHaveBeenCalled();
  });

  it("keeps manual edits on save failure and awaits successful retry", async () => {
    const pending = deferred();
    const onUpdate = vi.fn().mockResolvedValueOnce(false).mockImplementationOnce(() => pending.promise);
    render(<WorkspaceAiSummaryView aiSummary={summary} onUpdate={onUpdate} />);
    fireEvent.click(screen.getByRole("button", { name: "编辑 AI 概括" }));
    fireEvent.change(screen.getByRole("textbox", { name: "AI 概括正文" }), { target: { value: "补充了我的详细推导" } });
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("你的编辑仍保留");
    expect(screen.getByRole("textbox", { name: "AI 概括正文" })).toHaveValue("补充了我的详细推导");
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(screen.getByRole("textbox", { name: "AI 概括正文" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "取消" })).toBeDisabled();
    expect(onUpdate).toHaveBeenLastCalledWith({ title: summary.title, content: "补充了我的详细推导" });
    await act(async () => pending.resolve(true));
    expect(screen.queryByRole("textbox")).not.toBeInTheDocument();
  });

  it("keeps edits when the save handler throws", async () => {
    render(<WorkspaceAiSummaryView aiSummary={summary} onUpdate={vi.fn().mockRejectedValue(new Error("服务离线"))} />);
    fireEvent.click(screen.getByRole("button", { name: "编辑 AI 概括" }));
    fireEvent.click(screen.getByRole("button", { name: "保存" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("服务离线");
    expect(screen.getByRole("textbox", { name: "AI 概括正文" })).toHaveValue(summary.content);
  });

  it("respects host restrictions and shows recovery without an available paid action", () => {
    const mounted = render(<WorkspaceAiSummaryView aiSummary={summary} canRegenerate={false} canEdit={false} />);
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "重新生成 AI 概括" })).not.toBeInTheDocument();
    mounted.rerender(<WorkspaceAiSummaryView generating statusMessage="任务已完成，正在重新读取概括" />);
    expect(screen.getByRole("status")).toHaveTextContent("重新读取概括");
    expect(screen.getByRole("button", { name: "正在生成" })).toBeDisabled();
  });
});

describe("AI summary scope and job recovery", () => {
  it("persists confirmed job identities through reload and removes only a matching job", () => {
    const values = new Map();
    const storage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: (key) => values.delete(key) };
    const original = { ...stateFor(), preferenceStorage: storage };
    workspaceReducer(original, { type: "ai_summary_job_registered", ...scope, videoKey, jobId: job.jobId });
    const reloaded = createInitialWorkspaceState({ storage });
    expect(reloaded.aiSummaryJobsByKey[videoKey]).toEqual(job);
    workspaceReducer(reloaded, { type: "ai_summary_job_finished", videoKey, jobId: "unrelated" });
    expect(loadAiSummaryJobs(storage)[videoKey]).toEqual(job);
    workspaceReducer(reloaded, { type: "ai_summary_job_finished", videoKey, jobId: job.jobId });
    expect(loadAiSummaryJobs(storage)).toEqual({});
  });

  it("validates stored identities and tolerates unavailable browser storage", () => {
    expect(loadAiSummaryJobs({ getItem: () => JSON.stringify({ wrong: job, [videoKey]: job }) })).toEqual({ [videoKey]: job });
    expect(loadAiSummaryJobs({ getItem: () => "{" })).toEqual({});
    const unavailable = { getItem: () => { throw new Error("disabled"); }, setItem: () => { throw new Error("full"); } };
    expect(loadAiSummaryJobs(unavailable)).toEqual({});
    expect(persistAiSummaryJobs(unavailable, { [videoKey]: job })).toBe(false);
  });

  it("marks known content ready before a slower tools refresh can clear it", () => {
    const loaded = workspaceReducer({ ...stateFor(), tools: { aiSummary: { generated: false, status: "available" }, preview: { available: true } } }, { type: "ai_summary_loaded", ...scope, summary });
    expect(loaded.aiSummary).toBe(summary);
    expect(loaded.tools.aiSummary).toEqual({ generated: true, status: "ready" });
    expect(loaded.tools.preview).toEqual({ available: true });
  });

  it("guards rapid submissions before state updates and records one durable job", async () => {
    const pending = deferred();
    const api = { generateVideoAiSummary: vi.fn(() => pending.promise) };
    const dispatch = vi.fn();
    const actions = createWorkspaceContentActionFactory(api)({ state: stateFor(), dispatch });
    const first = actions.onGenerateAiSummary("detailed");
    expect(await actions.onGenerateAiSummary("detailed")).toBe(false);
    pending.resolve({ jobId: job.jobId });
    await first;
    expect(api.generateVideoAiSummary).toHaveBeenCalledExactlyOnceWith("series", "video", "detailed", expect.any(String));
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "ai_summary_operation_updated", videoKey, patch: { jobId: job.jobId, phase: "confirmed", message: "" } }));
  });

  it("blocks another paid generation while the result is being recovered", async () => {
    const api = { generateVideoAiSummary: vi.fn() };
    const actions = createWorkspaceContentActionFactory(api)({ state: { ...stateFor(), aiSummaryJobsByKey: { [videoKey]: job } }, dispatch: vi.fn() });
    expect(await actions.onGenerateAiSummary()).toBe(false);
    expect(api.generateVideoAiSummary).not.toHaveBeenCalled();
  });

  it("reports a failed save without leaving the page in loading state", async () => {
    let state = stateFor();
    const dispatch = (action) => { state = workspaceReducer(state, action); };
    const actions = createWorkspaceContentActionFactory({ updateVideoAiSummary: vi.fn().mockRejectedValue(new Error("保存断线")) })({ state, dispatch });
    expect(await actions.onUpdateAiSummary(summary)).toBe(false);
    expect(state.aiSummaryLoading).toBe(false);
    expect(state.error).toBe("保存断线");
  });

  it("does not put late content or an error onto another video", () => {
    const state = { ...stateFor(), selectedVideoId: "next-video", error: "next-state" };
    for (const action of [
      { type: "ai_summary_loaded", summary },
      { type: "ai_summary_generation_failed", message: "old error" },
      { type: "ai_summary_sync_pending", message: "old message" },
      { type: "tools_loaded", tools: {} },
    ]) expect(workspaceReducer(state, { ...action, ...scope })).toBe(state);
    const registered = workspaceReducer(state, { type: "ai_summary_job_registered", ...scope, videoKey, jobId: job.jobId });
    expect(registered.aiSummaryJobsByKey[videoKey]).toEqual(job);
    expect(registered.selectedVideoId).toBe("next-video");
    expect(workspaceReducer(registered, { type: "ai_summary_job_finished", videoKey, jobId: "old-job" })).toBe(registered);
  });

  it("recovers a completed job by reads only after a transient result failure", async () => {
    vi.useFakeTimers();
    const dispatch = vi.fn();
    const unsubscribe = vi.fn();
    const api = {
      loadJob: vi.fn().mockResolvedValue({ status: "succeeded" }),
      loadVideoAiSummary: vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue(summary),
      loadVideoTools: vi.fn().mockResolvedValue({ aiSummary: { generated: true } }),
      subscribeDurableJobProgress: vi.fn(() => unsubscribe),
      generateVideoAiSummary: vi.fn(),
    };
    const mounted = renderHook(() => useAiSummaryJob({ api, dispatch, job }));
    await act(async () => {});
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "ai_summary_sync_pending", message: expect.stringContaining("不会重复调用 AI") }));
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "ai_summary_job_finished" }));
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(api.loadJob).toHaveBeenCalledTimes(1);
    expect(api.loadVideoAiSummary).toHaveBeenCalledTimes(2);
    expect(api.generateVideoAiSummary).not.toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith({ type: "ai_summary_loaded", ...scope, summary });
    expect(unsubscribe).toHaveBeenCalled();
    mounted.unmount();
  });

  it("continues polling even when the event subscription cannot connect", async () => {
    vi.useFakeTimers();
    const dispatch = vi.fn();
    const api = { loadJob: vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ status: "failed", error: "模型不可用" }), subscribeDurableJobProgress: vi.fn(() => { throw new Error("SSE offline"); }) };
    const mounted = renderHook(() => useAiSummaryJob({ api, dispatch, job }));
    await act(async () => {});
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "ai_summary_job_finished" }));
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(dispatch).toHaveBeenCalledWith({ type: "ai_summary_generation_failed", ...scope, message: "模型不可用" });
    expect(dispatch).toHaveBeenCalledWith({ type: "ai_summary_job_finished", ...scope, videoKey, jobId: job.jobId });
    mounted.unmount();
  });

  it("cancels reads and subscriptions on scope change without clearing the old durable job", async () => {
    const pending = deferred();
    const dispatch = vi.fn();
    const unsubscribe = vi.fn();
    const api = { loadJob: vi.fn(() => pending.promise), loadVideoAiSummary: vi.fn(), subscribeDurableJobProgress: vi.fn(() => unsubscribe) };
    const mounted = renderHook(({ currentJob }) => useAiSummaryJob({ api, dispatch, job: currentJob }), { initialProps: { currentJob: job } });
    mounted.rerender({ currentJob: null });
    await act(async () => pending.resolve({ status: "succeeded" }));
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(api.loadVideoAiSummary).not.toHaveBeenCalled();
    expect(dispatch).not.toHaveBeenCalled();
  });

  it("stores the original request before POST and replays it after a lost response and reload", async () => {
    let state = stateFor();
    const storage = state.preferenceStorage;
    const api = { generateVideoAiSummary: vi.fn(async (_seriesId, _videoId, template, submittedId) => {
      expect(loadAiSummaryJobs(storage)[videoKey]).toMatchObject({ ...scope, requestId: submittedId, template, phase: "uncertain" });
      if (api.generateVideoAiSummary.mock.calls.length === 1) throw new Error("response lost");
      return { jobId: "original-job" };
    }) };
    const factory = createWorkspaceContentActionFactory(api);
    const dispatch = (action) => { state = workspaceReducer(state, action); };
    const originalActions = factory({ state, dispatch });
    expect(await originalActions.onGenerateAiSummary("detailed")).toBe(false);
    const originalId = state.aiSummaryJobsByKey[videoKey].requestId;
    expect(await originalActions.onGenerateAiSummary("minimal")).toBe(false);
    expect(api.generateVideoAiSummary).toHaveBeenCalledTimes(1);
    state = { ...stateFor(), preferenceStorage: storage, aiSummaryJobsByKey: loadAiSummaryJobs(storage) };
    expect(await factory({ state, dispatch }).onResumeAiSummary()).toBe(true);
    expect(api.generateVideoAiSummary.mock.calls).toEqual([
      ["series", "video", "detailed", originalId], ["series", "video", "detailed", originalId],
    ]);
    expect(state.aiSummaryJobsByKey[videoKey]).toMatchObject({ requestId: originalId, phase: "confirmed", jobId: "original-job" });
  });

  it.each([undefined, 503])("retains uncertainty for missing job id or HTTP %s", async (status) => {
    let state = stateFor();
    const api = { generateVideoAiSummary: status ? vi.fn().mockRejectedValue(Object.assign(new Error("unavailable"), { status })) : vi.fn().mockResolvedValue({}) };
    const dispatch = (action) => { state = workspaceReducer(state, action); };
    expect(await createWorkspaceContentActionFactory(api)({ state, dispatch }).onGenerateAiSummary()).toBe(false);
    expect(state.aiSummaryJobsByKey[videoKey]).toMatchObject({ phase: "uncertain", template: "detailed" });
    expect(loadAiSummaryJobs(state.preferenceStorage)[videoKey].requestId).toBe(state.aiSummaryJobsByKey[videoKey].requestId);
  });

  it.each([401, 403, 409, 422])("retains a rejected request without automatic retry for HTTP %s", async (status) => {
    let state = stateFor();
    const api = { generateVideoAiSummary: vi.fn().mockRejectedValue(Object.assign(new Error("请求冲突"), { status })) };
    const dispatch = (action) => { state = workspaceReducer(state, action); };
    const factory = createWorkspaceContentActionFactory(api);
    await factory({ state, dispatch }).onGenerateAiSummary("detailed");
    expect(state.aiSummaryJobsByKey[videoKey].phase).toBe(status === 401 || status === 403 ? "forbidden" : "rejected");
    expect(await factory({ state, dispatch }).onGenerateAiSummary("minimal")).toBe(false);
    expect(api.generateVideoAiSummary).toHaveBeenCalledTimes(1);
  });

  it("sends no paid request when durable browser storage is unavailable or silently drops writes", async () => {
    for (const storage of [{ getItem: () => null, setItem: () => { throw new Error("full"); } }, { getItem: () => null, setItem: () => {} }]) {
      let state = { ...stateFor(), preferenceStorage: storage };
      const api = { generateVideoAiSummary: vi.fn() };
      const dispatch = (action) => { state = workspaceReducer(state, action); };
      expect(await createWorkspaceContentActionFactory(api)({ state, dispatch }).onGenerateAiSummary()).toBe(false);
      expect(api.generateVideoAiSummary).not.toHaveBeenCalled();
      expect(state.error).toContain("尚未发送生成请求");
      expect(state.error).toContain("不能保证刷新后恢复");
    }
  });

  it.each([401, 403, 404])("stops automatic reads for HTTP %s and retries a confirmed job only via GET", async (status) => {
    vi.useFakeTimers();
    const dispatch = vi.fn();
    const unsubscribe = vi.fn();
    const confirmed = { ...uncertain, jobId: job.jobId, phase: "confirmed" };
    const api = { loadJob: vi.fn().mockRejectedValue(Object.assign(new Error("unavailable"), { status })), generateVideoAiSummary: vi.fn(), subscribeDurableJobProgress: vi.fn(() => unsubscribe) };
    const mounted = renderHook(() => useAiSummaryJob({ api, dispatch, job: confirmed }));
    await act(async () => {});
    await act(async () => vi.advanceTimersByTimeAsync(20000));
    expect(api.loadJob).toHaveBeenCalledTimes(1);
    expect(unsubscribe).toHaveBeenCalled();
    expect(dispatch).toHaveBeenCalledWith(expect.objectContaining({ type: "ai_summary_operation_updated", patch: expect.objectContaining({ phase: status === 404 ? "invalid" : "forbidden" }) }));
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "ai_summary_job_finished" }));
    let state = { ...stateFor(), aiSummaryJobsByKey: { [videoKey]: { ...confirmed, phase: "invalid" } } };
    const actions = createWorkspaceContentActionFactory(api)({ state, dispatch: (action) => { state = workspaceReducer(state, action); } });
    expect(await actions.onResumeAiSummary()).toBe(true);
    expect(state.aiSummaryJobsByKey[videoKey].phase).toBe("confirmed");
    expect(api.generateVideoAiSummary).not.toHaveBeenCalled();
    mounted.unmount();
  });

  it("does not clear an uncertain operation or a newer request via an old completion", () => {
    let state = { ...stateFor(), aiSummaryJobsByKey: { [videoKey]: uncertain } };
    const actions = createWorkspaceContentActionFactory({})({ state, dispatch: (action) => { state = workspaceReducer(state, action); } });
    expect(actions.onForgetAiSummary()).toBe(false);
    const stale = { ...uncertain, requestId: "fbe3064b-ff52-48e2-b4fd-93667614c953" };
    expect(workspaceReducer(state, { type: "ai_summary_operation_updated", videoKey, expected: stale, patch: { phase: "confirmed" } })).toBe(state);
    expect(workspaceReducer(state, { type: "ai_summary_operation_forgotten", videoKey, expected: stale })).toBe(state);
    expect(workspaceReducer(state, { type: "ai_summary_job_finished", videoKey })).toBe(state);
    expect(workspaceReducer(state, { type: "ai_summary_existing_loaded", ...scope, expected: stale, summary })).toBe(state);
  });

  it("stores a late accepted request for its original video without changing the newly selected video", async () => {
    const pending = deferred();
    let state = stateFor();
    const dispatch = (action) => { state = workspaceReducer(state, action); };
    const api = { generateVideoAiSummary: vi.fn(() => pending.promise) };
    const factory = createWorkspaceContentActionFactory(api);
    const submitted = factory({ state, dispatch }).onGenerateAiSummary("detailed");
    const originalId = state.aiSummaryJobsByKey[videoKey].requestId;
    state = { ...state, selectedVideoId: "next-video", aiSummary: summary, error: "new-scope" };
    pending.resolve({ jobId: "original-job" });
    expect(await submitted).toBe(true);
    expect(state.aiSummaryJobsByKey[videoKey]).toMatchObject({ ...scope, requestId: originalId, template: "detailed", jobId: "original-job", phase: "confirmed" });
    expect(state.aiSummary).toBe(summary);
    expect(state.error).toBe("new-scope");
    expect(loadAiSummaryJobs(state.preferenceStorage)[videoKey].jobId).toBe("original-job");
  });

  it("preserves another tab's uncertain operation through registration, completion and local cleanup", async () => {
    const storage = memoryStorage();
    let firstState = { ...stateFor(), preferenceStorage: storage };
    let secondState = { ...stateFor(), preferenceStorage: storage, selectedVideoId: "video-2" };
    const nextKey = buildVideoKey(scope.seriesId, "video-2");
    const firstApi = { generateVideoAiSummary: vi.fn().mockRejectedValue(new Error("lost response")) };
    const secondApi = { generateVideoAiSummary: vi.fn().mockResolvedValue({ jobId: "job-2" }) };
    const firstDispatch = (action) => { firstState = workspaceReducer(firstState, action); };
    const secondDispatch = (action) => { secondState = workspaceReducer(secondState, action); };
    await createWorkspaceContentActionFactory(firstApi)({ state: firstState, dispatch: firstDispatch }).onGenerateAiSummary("detailed");
    const original = loadAiSummaryJobs(storage)[videoKey];
    await createWorkspaceContentActionFactory(secondApi)({ state: secondState, dispatch: secondDispatch }).onGenerateAiSummary("minimal");
    expect(loadAiSummaryJobs(storage)[videoKey]).toEqual(original);
    expect(loadAiSummaryJobs(storage)[nextKey]).toMatchObject({ phase: "confirmed", jobId: "job-2" });
    secondDispatch({ type: "ai_summary_job_finished", videoKey: nextKey, jobId: "job-2" });
    expect(loadAiSummaryJobs(storage)).toEqual({ [videoKey]: original });
    firstDispatch({ type: "ai_summary_operation_updated", videoKey, expected: original, patch: { phase: "rejected" } });
    const newer = { ...original, videoId: "video-2", requestId: "df876ca0-2aae-4a34-8291-fbd8962c4cb9" };
    persistAiSummaryJobs(storage, { ...loadAiSummaryJobs(storage), [nextKey]: newer });
    const firstActions = createWorkspaceContentActionFactory(firstApi)({ state: firstState, dispatch: firstDispatch });
    expect(firstActions.onForgetAiSummary()).toBe(true);
    expect(loadAiSummaryJobs(storage)).toEqual({ [nextKey]: newer });
  });

  it("does not overwrite or forget a newer same-video request from another tab", () => {
    const storage = memoryStorage();
    const original = { ...uncertain, phase: "invalid", jobId: "job-1" };
    const newer = { ...uncertain, requestId: "df876ca0-2aae-4a34-8291-fbd8962c4cb9" };
    let state = { ...stateFor(), preferenceStorage: storage, aiSummaryJobsByKey: { [videoKey]: original } };
    persistAiSummaryJobs(storage, { [videoKey]: newer });
    const staleUpdate = workspaceReducer(state, { type: "ai_summary_operation_updated", videoKey, expected: original, patch: { phase: "confirmed" } });
    expect(staleUpdate.aiSummaryJobsByKey[videoKey]).toEqual(newer);
    expect(loadAiSummaryJobs(storage)[videoKey]).toEqual(newer);
    const staleFinish = workspaceReducer(state, { type: "ai_summary_job_finished", videoKey, jobId: "job-1" });
    expect(staleFinish.aiSummaryJobsByKey[videoKey]).toEqual(newer);
    expect(loadAiSummaryJobs(storage)[videoKey]).toEqual(newer);
    const actions = createWorkspaceContentActionFactory({})({ state, dispatch: (action) => { state = workspaceReducer(state, action); } });
    expect(actions.onForgetAiSummary()).toBe(false);
    expect(state.aiSummaryJobsByKey[videoKey]).toEqual(newer);
    expect(loadAiSummaryJobs(storage)[videoKey]).toEqual(newer);
  });

  it("continues GET polling after a transient HTTP 503 without resubmission", async () => {
    vi.useFakeTimers();
    const dispatch = vi.fn();
    const api = { loadJob: vi.fn().mockRejectedValueOnce(Object.assign(new Error("unavailable"), { status: 503 })).mockResolvedValue({ status: "failed", error: "任务已结束" }), generateVideoAiSummary: vi.fn() };
    const mounted = renderHook(() => useAiSummaryJob({ api, dispatch, job }));
    await act(async () => {});
    expect(dispatch).not.toHaveBeenCalledWith(expect.objectContaining({ type: "ai_summary_operation_updated" }));
    await act(async () => vi.advanceTimersByTimeAsync(4000));
    expect(api.loadJob).toHaveBeenCalledTimes(2);
    expect(api.generateVideoAiSummary).not.toHaveBeenCalled();
    mounted.unmount();
  });

  it("keeps the original style and requires confirmation before removing an invalid record", async () => {
    const onForget = vi.fn().mockResolvedValue(true);
    const onGenerate = vi.fn();
    const onResume = vi.fn();
    render(<WorkspaceAiSummaryView aiSummary={summary} operation={{ ...uncertain, jobId: job.jobId, phase: "invalid", message: "任务不存在，自动同步已暂停。" }} onForget={onForget} onResume={onResume} onGenerate={onGenerate} />);
    expect(screen.getByText(/原生成模式：课程讲义/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "生成偏好" }));
    expect(screen.getByRole("combobox")).toHaveValue("detailed");
    expect(screen.getByRole("combobox")).toBeDisabled();
    expect(screen.getByText(summary.content)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "重新检查任务" }));
    await waitFor(() => expect(onResume).toHaveBeenCalledTimes(1));
    await waitFor(() => expect(screen.getByRole("button", { name: "清除本地恢复记录" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "清除本地恢复记录" }));
    await waitFor(() => expect(screen.getByRole("dialog", { name: "仅清除本地恢复记录？" })).toBeVisible());
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(onForget).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "清除本地恢复记录" }));
    fireEvent.click(screen.getByRole("button", { name: "确认清除本地记录" }));
    await waitFor(() => expect(onForget).toHaveBeenCalledTimes(1));
    expect(onGenerate).not.toHaveBeenCalled();
  });

  it("blocks local record removal until an in-flight task check finishes and still requires confirmation", async () => {
    const pending = deferred();
    const onResume = vi.fn(() => pending.promise);
    const onForget = vi.fn().mockResolvedValue(true);
    const onGenerate = vi.fn();
    render(<WorkspaceAiSummaryView aiSummary={summary} operation={{ ...uncertain, jobId: job.jobId, phase: "invalid" }} onForget={onForget} onResume={onResume} onGenerate={onGenerate} />);
    const clearButton = screen.getByRole("button", { name: "清除本地恢复记录" });
    expect(clearButton).toBeEnabled();
    fireEvent.click(screen.getByRole("button", { name: "重新检查任务" }));
    expect(onResume).toHaveBeenCalledTimes(1);
    expect(screen.getByRole("button", { name: "正在恢复" })).toBeDisabled();
    expect(clearButton).toBeDisabled();
    fireEvent.click(clearButton);
    expect(screen.queryByRole("dialog", { name: "仅清除本地恢复记录？" })).not.toBeInTheDocument();
    expect(onForget).not.toHaveBeenCalled();
    expect(onGenerate).not.toHaveBeenCalled();

    await act(async () => pending.resolve(true));
    await waitFor(() => expect(clearButton).toBeEnabled());
    expect(screen.getByRole("button", { name: "重新检查任务" })).toBeEnabled();
    expect(screen.getByText(summary.content)).toBeVisible();
    fireEvent.click(clearButton);
    await waitFor(() => expect(screen.getByRole("dialog", { name: "仅清除本地恢复记录？" })).toBeVisible());
    expect(onForget).not.toHaveBeenCalled();
    expect(onGenerate).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "确认清除本地记录" }));
    await waitFor(() => expect(onForget).toHaveBeenCalledTimes(1));
    expect(onGenerate).not.toHaveBeenCalled();
  });

  it("preserves HTTP status and the structured conflict code in the API error", async () => {
    const transport = { fetch: vi.fn().mockResolvedValue({ ok: false, status: 409, json: async () => ({ detail: { code: "ai_summary_request_conflict", message: "请求标识冲突" } }) }) };
    const api = createWorkspaceApi(transport);
    await expect(api.generateVideoAiSummary("series", "video", "detailed", requestId)).rejects.toMatchObject({ status: 409, code: "ai_summary_request_conflict", message: "请求标识冲突" });
    expect(JSON.parse(transport.fetch.mock.calls[0][1].body)).toEqual({ template: "detailed", request_id: requestId });
  });
});
