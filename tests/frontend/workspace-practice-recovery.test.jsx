import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getVideoPracticeStorageKeys, useVideoPractice } from "@workspace/workspace/model/useVideoPractice";
import { WorkspacePracticeView } from "@workspace/workspace/ui/views/WorkspacePracticeView";
import { createPracticeApi } from "@workspace/workspace/model/practiceApi";
import { readPracticeOperation, removePracticeOperation, writePracticeOperation } from "@workspace/workspace/model/practiceRequests";

const runtime = vi.hoisted(() => ({ api: {}, host: {}, readerPreferences: {} }));
vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => runtime }));
vi.mock("@workspace/workspace/ui/shared/WorkspaceMarkdownMessage", () => ({ WorkspaceMarkdownMessage: ({ content }) => <span>{content}</span> }));
const OWNER = { workspace_id: "workspace", actor_id: "student" };
const endpoint = { resourceUrl: (path) => `http://recovery.test${path}` };
const keys = getVideoPracticeStorageKeys(endpoint, OWNER, "series", "video");
const pendingKey = keys.pending;
const originalId = "5783c535-0201-4fdb-956a-e486f0adb098";
const question = { id: "question-1", type: "short_answer", prompt: "解释原理", max_score: 10 };
const detail = { id: "set-1", scope: OWNER, source_version: 1, status: "succeeded", title: "原题保留", questions: [question], attempts: [] };
const generation = { question_count: 5, difficulty: "intermediate", question_types: ["single_choice", "short_answer", "multiple_choice"] };
const storedGeneration = { version: 2, scope: keys.scope, seriesId: "series", videoId: "video", kind: "generate", requestId: originalId, payload: { ...generation, request_id: originalId }, phase: "uncertain" };
const httpError = (status) => Object.assign(new Error(`HTTP ${status}`), { status });
let storage;
let listeners;

beforeEach(() => {
  const values = new Map();
  storage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: (key) => values.delete(key) };
  listeners = new Map();
  runtime.host = { storage };
  runtime.readerPreferences = { scope: OWNER };
  runtime.api = {
    resourceUrl: endpoint.resourceUrl,
    loadVideoPractice: vi.fn().mockResolvedValue({ scope: OWNER, sets: [{ id: detail.id, title: detail.title, source_version: detail.source_version }], supports_request_lookup: true, supported_question_types: generation.question_types }),
    loadPracticeSet: vi.fn().mockResolvedValue(detail),
    loadPracticeAttempt: vi.fn().mockResolvedValue({ id: "attempt-1", attempt_id: "attempt-1", set_id: detail.id, scope: OWNER, status: "succeeded", score: 8, max_score: 10, answers: [{ question_id: question.id, answer: "原作答", score: 8, max_score: 10 }] }),
    generateVideoPractice: vi.fn().mockResolvedValue({ job_id: "generate-job", set_id: "generated-set" }),
    submitPracticeAttempt: vi.fn().mockResolvedValue({ job_id: "grade-job", set_id: detail.id, attempt_id: "attempt-1" }),
    lookupPracticeRequest: vi.fn().mockResolvedValue({ job_id: "generate-job", set_id: "generated-set" }),
    loadJob: vi.fn().mockResolvedValue({ status: "running" }),
    subscribeDurableJobProgress: vi.fn((id, listener) => { listeners.set(id, listener); return vi.fn(); }),
    deletePracticeSet: vi.fn(),
  };
});
afterEach(() => vi.useRealTimers());
const mount = () => renderHook(() => useVideoPractice({ api: runtime.api, storage, owner: OWNER, seriesId: "series", videoId: "video" }));

describe("practice request durability", () => {
  it("saves the frozen generation body before POST and restores it unchanged after reload", async () => {
    runtime.api.generateVideoPractice.mockImplementationOnce(async (_series, _video, body) => {
      expect(JSON.parse(storage.getItem(pendingKey))).toMatchObject({ kind: "generate", requestId: body.request_id, payload: body, phase: "uncertain" });
      throw new Error("lost response");
    });
    const first = mount();
    await waitFor(() => expect(first.result.current.loading).toBe(false));
    await act(async () => first.result.current.generate(generation));
    const body = runtime.api.generateVideoPractice.mock.calls[0][2];
    expect(first.result.current.requestRecovery.phase).toBe("uncertain");
    await act(async () => first.result.current.generate({ ...generation, difficulty: "advanced" }));
    expect(runtime.api.generateVideoPractice).toHaveBeenCalledTimes(1);
    first.unmount();
    const restored = mount();
    await waitFor(() => expect(restored.result.current.loading).toBe(false));
    expect(restored.result.current.requestRecovery.payload).toEqual(body);
    await act(async () => restored.result.current.replayOriginalRequest());
    expect(runtime.api.generateVideoPractice.mock.calls[1][2]).toEqual(body);
    expect(restored.result.current.job.id).toBe("generate-job");
  });

  it("keeps submitted answers frozen and disables edits and deletion while the response is uncertain", async () => {
    runtime.api.submitPracticeAttempt.mockRejectedValue(new Error("offline"));
    const { result } = mount();
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => result.current.updateAnswer(question.id, "原作答"));
    await act(async () => result.current.submit());
    act(() => result.current.updateAnswer(question.id, "不应覆盖"));
    await act(async () => result.current.deleteSelectedSet());
    await act(async () => result.current.submit());
    expect(result.current.answers[question.id]).toBe("原作答");
    expect(result.current.requestRecovery.payload.answers).toEqual([{ question_id: question.id, answer: "原作答" }]);
    expect(runtime.api.deletePracticeSet).not.toHaveBeenCalled();
    expect(runtime.api.submitPracticeAttempt).toHaveBeenCalledTimes(1);
    runtime.api.submitPracticeAttempt.mockResolvedValue({ job_id: "grade-job", attempt_id: "attempt-1" });
    await act(async () => result.current.replayOriginalRequest());
    expect(runtime.api.submitPracticeAttempt.mock.calls[1][3]).toEqual(runtime.api.submitPracticeAttempt.mock.calls[0][3]);
  });

  it.each(["throws", "drops"])("does not POST when recovery storage %s and keeps the draft editable", async (mode) => {
    const originalWrite = storage.setItem;
    storage.setItem = (key, value) => { if (key === pendingKey) { if (mode === "throws") throw new Error("full"); return; } originalWrite(key, value); };
    const { result } = mount();
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => result.current.updateAnswer(question.id, "草稿"));
    await act(async () => result.current.submit());
    expect(runtime.api.submitPracticeAttempt).not.toHaveBeenCalled();
    expect(result.current.error).toContain("尚未发送请求");
    expect(result.current.requestRecovery).toBeNull();
    act(() => result.current.updateAnswer(question.id, "仍可编辑"));
    expect(result.current.answers[question.id]).toBe("仍可编辑");
  });

  it("warns honestly when draft storage fails without preventing local editing", async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.loading).toBe(false));
    storage.setItem = () => { throw new Error("quota"); };
    act(() => result.current.updateAnswer(question.id, "未可靠保存的文字"));
    expect(result.current.answers[question.id]).toBe("未可靠保存的文字");
    expect(result.current.draftNotice).toContain("草稿尚未可靠保存");
  });

  it.each([503, "missing-id"])("retains unknown submission for %s without unlocking a new UUID", async (failure) => {
    runtime.api.generateVideoPractice = failure === "missing-id" ? vi.fn().mockResolvedValue({}) : vi.fn().mockRejectedValue(httpError(failure));
    const { result } = mount();
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => result.current.generate(generation));
    expect(result.current.requestRecovery.phase).toBe("uncertain");
    expect(result.current.clearRejectedRequest()).toBe(false);
    expect(JSON.parse(storage.getItem(pendingKey)).payload).toEqual(runtime.api.generateVideoPractice.mock.calls[0][2]);
  });

  it("uses lookup GET after a lost grading response and never posts again after finding the job", async () => {
    runtime.api.submitPracticeAttempt.mockRejectedValue(new Error("response lost"));
    runtime.api.lookupPracticeRequest.mockResolvedValue({ job_id: "grade-job", set_id: "set-1", attempt_id: "attempt-1" });
    const { result } = mount();
    await waitFor(() => expect(result.current.loading).toBe(false));
    act(() => result.current.updateAnswer(question.id, "原作答"));
    await act(async () => result.current.submit());
    const requestId = result.current.requestRecovery.requestId;
    await act(async () => result.current.checkOriginalRequest());
    expect(runtime.api.lookupPracticeRequest).toHaveBeenCalledExactlyOnceWith("series", "video", requestId, "grade");
    expect(result.current.job.id).toBe("grade-job");
    await act(async () => result.current.replayOriginalRequest());
    expect(runtime.api.submitPracticeAttempt).toHaveBeenCalledTimes(1);
  });

  it.each([404, 403, 503, 422])("lookup HTTP %s never discards the unknown request or automatically replays it", async (status) => {
    storage.setItem(pendingKey, JSON.stringify(storedGeneration));
    runtime.api.lookupPracticeRequest.mockRejectedValue(httpError(status));
    const { result } = mount();
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => result.current.checkOriginalRequest());
    expect(result.current.requestRecovery.requestId).toBe(originalId);
    expect(result.current.requestRecovery.phase).toBe(status === 403 ? "forbidden" : "uncertain");
    expect(result.current.clearRejectedRequest()).toBe(false);
    expect(runtime.api.generateVideoPractice).not.toHaveBeenCalled();
  });

  it("does not call unsupported lookup on legacy backends and explicitly replays the same body", async () => {
    storage.setItem(pendingKey, JSON.stringify({ ...storedGeneration, payload: { question_count: 5, request_id: originalId } }));
    runtime.api.loadVideoPractice.mockResolvedValue({ scope: OWNER, sets: [] });
    const { result } = mount();
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => result.current.checkOriginalRequest());
    expect(runtime.api.lookupPracticeRequest).not.toHaveBeenCalled();
    await act(async () => result.current.replayOriginalRequest());
    expect(runtime.api.generateVideoPractice).toHaveBeenCalledExactlyOnceWith("series", "video", { question_count: 5, request_id: originalId });
  });

  it.each([400, 409, 422])("requires confirmation to clear POST rejection HTTP %s without losing the draft", async (status) => {
    runtime.api.submitPracticeAttempt.mockRejectedValue(httpError(status));
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    fireEvent.change(await screen.findByRole("textbox", { name: "第 1 题的回答" }), { target: { value: "草稿仍在" } });
    fireEvent.click(screen.getByRole("button", { name: "提交并查看反馈" }));
    await screen.findByText("原请求已被拒绝");
    expect(screen.getByRole("textbox")).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "清除本地请求记录" }));
    await waitFor(() => expect(screen.getByRole("dialog")).toBeVisible());
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(storage.getItem(pendingKey)).not.toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "清除本地请求记录" }));
    fireEvent.click(screen.getByRole("button", { name: "确认清除本地请求" }));
    await waitFor(() => expect(screen.getByRole("textbox")).toBeEnabled());
    expect(screen.getByRole("textbox")).toHaveValue("草稿仍在");
    expect(storage.getItem(pendingKey)).toBeNull();
    expect(runtime.api.submitPracticeAttempt).toHaveBeenCalledTimes(1);
  });

  it.each([401, 403, 404])("pauses confirmed job HTTP %s and resumes using only GET", async (status) => {
    storage.setItem(pendingKey, JSON.stringify({ id: "old-job", kind: "generate", scope: keys.scope }));
    runtime.api.loadJob.mockRejectedValue(httpError(status));
    const { result } = mount();
    await waitFor(() => expect(result.current.requestRecovery?.phase).toBe(status === 404 ? "invalid" : "forbidden"));
    vi.useFakeTimers();
    await act(async () => vi.advanceTimersByTimeAsync(12000));
    expect(runtime.api.loadJob).toHaveBeenCalledTimes(1);
    runtime.api.loadJob.mockResolvedValue({ status: "running" });
    await act(async () => result.current.checkOriginalRequest());
    expect(runtime.api.loadJob).toHaveBeenCalledTimes(2);
    expect(runtime.api.generateVideoPractice).not.toHaveBeenCalled();
    expect(result.current.job.id).toBe("old-job");
  });

  it("does not overwrite a fresh same-scope request from another tab", async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.loading).toBe(false));
    storage.setItem(pendingKey, JSON.stringify(storedGeneration));
    await act(async () => result.current.generate({ ...generation, difficulty: "advanced" }));
    expect(runtime.api.generateVideoPractice).not.toHaveBeenCalled();
    expect(result.current.requestRecovery.requestId).toBe(originalId);
    const newer = { ...storedGeneration, requestId: "new-request", payload: { request_id: "new-request" } };
    storage.setItem(pendingKey, JSON.stringify(newer));
    expect(writePracticeOperation(storage, pendingKey, { ...storedGeneration, phase: "rejected" }, storedGeneration).conflict).toBe(true);
    expect(removePracticeOperation(storage, pendingKey, storedGeneration).conflict).toBe(true);
    expect(readPracticeOperation(storage, pendingKey, keys.scope).operation).toEqual(newer);
  });

  it("normalizes legacy or missing phases without silently locking recovery and rejects broken grade identity", () => {
    storage.setItem(pendingKey, JSON.stringify({ ...storedGeneration, phase: "unknown" }));
    expect(readPracticeOperation(storage, pendingKey, keys.scope).operation.phase).toBe("uncertain");
    storage.setItem(pendingKey, JSON.stringify({ id: "legacy-job", kind: "generate", scope: keys.scope }));
    expect(readPracticeOperation(storage, pendingKey, keys.scope).operation.phase).toBe("active");
    storage.setItem(pendingKey, JSON.stringify({ id: "legacy-job", kind: "grade", scope: keys.scope }));
    expect(readPracticeOperation(storage, pendingKey, keys.scope).error).toContain("无法可靠读取");
  });

  it("pauses a missing completed result and retries only reads without submitting again", async () => {
    const accepted = { ...storedGeneration, id: "grade-job", kind: "grade", setId: "set-1", attemptId: "attempt-1", phase: "result", status: "succeeded",
      payload: { request_id: originalId, answers: [{ question_id: question.id, answer: "原作答" }] }, submittedAnswers: { [question.id]: "原作答" } };
    storage.setItem(pendingKey, JSON.stringify(accepted));
    runtime.api.loadPracticeAttempt.mockRejectedValueOnce(httpError(404));
    const { result } = mount();
    await waitFor(() => expect(result.current.requestRecovery?.phase).toBe("invalid"));
    expect(result.current.requestRecovery.resumeTarget).toBe("result");
    await act(async () => result.current.checkOriginalRequest());
    expect(result.current.attempt.id).toBe("attempt-1");
    expect(result.current.requestRecovery).toBeNull();
    expect(runtime.api.loadPracticeAttempt).toHaveBeenCalledTimes(2);
    expect(runtime.api.generateVideoPractice).not.toHaveBeenCalled();
    expect(runtime.api.submitPracticeAttempt).not.toHaveBeenCalled();
  });

  it("keeps the frozen result recovery untouched and GET-inert until the index confirms its actual owner", async () => {
    const accepted = { version: 2, scope: keys.scope, seriesId: "series", videoId: "video", kind: "grade", requestId: originalId,
      id: "grade-job", setId: "set-1", attemptId: "attempt-1", phase: "result", status: "succeeded",
      payload: { request_id: originalId, answers: [{ question_id: question.id, answer: "原作答" }] }, submittedAnswers: { [question.id]: "原作答" } };
    storage.setItem(pendingKey, JSON.stringify(accepted));
    let resolveIndex;
    runtime.api.loadVideoPractice.mockReturnValueOnce(new Promise((resolve) => { resolveIndex = resolve; }));
    runtime.api.loadPracticeAttempt.mockRejectedValueOnce(httpError(503));
    const { result } = mount();
    await waitFor(() => expect(runtime.api.loadVideoPractice).toHaveBeenCalledOnce());
    expect(result.current.loading).toBe(true);
    expect(result.current.indexReady).toBe(false);
    expect(result.current.resultRecovery).toBeNull();
    expect(result.current.requestRecovery).toBeNull();
    expect(result.current.job).toBeNull();
    expect(JSON.parse(storage.getItem(pendingKey))).toEqual(accepted);
    expect(runtime.api.loadVideoPractice).toHaveBeenCalledWith("series", "video",
      { expected_workspace_id: OWNER.workspace_id, expected_actor_id: OWNER.actor_id });
    await act(async () => expect(await result.current.retryResult()).toBe(false));
    expect(runtime.api.loadPracticeAttempt).not.toHaveBeenCalled();
    expect(runtime.api.loadJob).not.toHaveBeenCalled();
    expect(result.current.recoveringResult).toBe(false);
    await act(async () => resolveIndex({ scope: OWNER, sets: [{ id: detail.id, title: detail.title, source_version: detail.source_version }], supports_request_lookup: true }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.recoveringResult).toBe(false);
    expect(result.current.error).toBe("HTTP 503");
    expect(result.current.resultRecovery.submittedAnswers).toEqual(accepted.submittedAnswers);
    expect(runtime.api.loadPracticeAttempt).toHaveBeenCalledTimes(1);
    expect(JSON.parse(storage.getItem(pendingKey))).toMatchObject(accepted);
    await act(async () => result.current.retryResult());
    expect(result.current.attempt.id).toBe("attempt-1");
    expect(result.current.resultRecovery).toBeNull();
    expect(storage.getItem(pendingKey)).toBeNull();
    expect(runtime.api.loadPracticeAttempt).toHaveBeenCalledTimes(2);
    expect(runtime.api.generateVideoPractice).not.toHaveBeenCalled();
    expect(runtime.api.submitPracticeAttempt).not.toHaveBeenCalled();
  });

  it("survives an unavailable event stream by polling the confirmed job", async () => {
    storage.setItem(pendingKey, JSON.stringify({ id: "old-job", kind: "generate", scope: keys.scope }));
    runtime.api.subscribeDurableJobProgress.mockImplementation(() => { throw new Error("stream unavailable"); });
    const { result } = mount();
    await waitFor(() => expect(runtime.api.loadJob).toHaveBeenCalled());
    expect(result.current.job.id).toBe("old-job");
    expect(runtime.api.generateVideoPractice).not.toHaveBeenCalled();
  });

  it("restores frozen submitted answers even when a different draft was written by another tab", async () => {
    storage.setItem(pendingKey, JSON.stringify({ ...storedGeneration, kind: "grade", setId: "set-1", payload: { request_id: originalId, answers: [{ question_id: question.id, answer: "原作答" }] }, submittedAnswers: { [question.id]: "原作答" } }));
    storage.setItem(keys.draft(detail.id), JSON.stringify({ [question.id]: "另一标签页的新草稿" }));
    const { result } = mount();
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.answers[question.id]).toBe("原作答");
    expect(JSON.parse(storage.getItem(keys.draft(detail.id)))[question.id]).toBe("另一标签页的新草稿");
    expect(runtime.api.submitPracticeAttempt).not.toHaveBeenCalled();
  });

  it("keeps the frozen original-video request durable and ignores a late accepted response after changing video", async () => {
    let resolveResponse;
    runtime.api.generateVideoPractice.mockImplementation(() => new Promise((resolve) => { resolveResponse = resolve; }));
    const mounted = renderHook(({ videoId }) => useVideoPractice({ api: runtime.api, storage, owner: OWNER, seriesId: "series", videoId }), { initialProps: { videoId: "video" } });
    await waitFor(() => expect(mounted.result.current.loading).toBe(false));
    let submission;
    act(() => { submission = mounted.result.current.generate(generation); });
    await waitFor(() => expect(runtime.api.generateVideoPractice).toHaveBeenCalledOnce());
    const originalRequest = JSON.parse(storage.getItem(pendingKey));
    mounted.rerender({ videoId: "next-video" });
    await waitFor(() => expect(mounted.result.current.loading).toBe(false));
    await act(async () => { resolveResponse({ job_id: "old-job", set_id: "old-set" }); await submission; });
    expect(mounted.result.current.job).toBeNull();
    expect(mounted.result.current.requestRecovery).toBeNull();
    expect(JSON.parse(storage.getItem(pendingKey))).toEqual(originalRequest);
    expect(originalRequest).toMatchObject({ requestId: originalRequest.payload.request_id, phase: "uncertain",
      payload: runtime.api.generateVideoPractice.mock.calls[0][2] });
    expect(originalRequest.id).toBeUndefined();
    expect(storage.getItem(getVideoPracticeStorageKeys(endpoint, OWNER, "series", "next-video").pending)).toBeNull();
    expect(runtime.api.loadJob).not.toHaveBeenCalled();
  });

  it("encodes the read-only request lookup path", async () => {
    const fetchJson = vi.fn();
    await createPracticeApi(fetchJson).lookupPracticeRequest("series/a", "video b", originalId, "grade");
    expect(fetchJson).toHaveBeenCalledExactlyOnceWith(`/api/videos/series%2Fa/video%20b/practice/requests/${originalId}?kind=grade`);
  });

  it("clears pending recovery and surfaces failure_detail when a failed generation leaves no persisted set", async () => {
    runtime.api.loadVideoPractice.mockResolvedValue({ scope: OWNER, sets: [], supports_request_lookup: true, supported_question_types: generation.question_types });
    runtime.api.generateVideoPractice.mockResolvedValueOnce({ job_id: "failed-job" });
    const { result } = mount();
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => result.current.generate(generation));
    await waitFor(() => expect(listeners.has("failed-job")).toBe(true));
    runtime.api.loadJob.mockResolvedValue({ job_id: "failed-job", status: "failed", failure_detail: "模型校验未通过，未保存题目" });
    await act(async () => { listeners.get("failed-job")({ status: "failed" }); });
    await waitFor(() => expect(result.current.job).toBeNull());
    expect(result.current.resultRecovery).toBeNull();
    expect(storage.getItem(pendingKey)).toBeNull();
    expect(result.current.error).toBe("模型校验未通过，未保存题目");
    runtime.api.generateVideoPractice.mockResolvedValueOnce({ job_id: "retry-job" });
    await act(async () => result.current.generate(generation));
    expect(runtime.api.generateVideoPractice).toHaveBeenCalledTimes(2);
    expect(result.current.job?.id).toBe("retry-job");
  });

  it("does not mis-select an unrelated older set when a cancelled generation saves no set, while still locking missing succeeded sets", async () => {
    runtime.api.generateVideoPractice.mockResolvedValueOnce({ job_id: "cancelled-job" });
    const { result } = mount();
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => result.current.generate(generation));
    await waitFor(() => expect(listeners.has("cancelled-job")).toBe(true));
    runtime.api.loadJob.mockResolvedValue({ job_id: "cancelled-job", status: "cancelled" });
    await act(async () => { listeners.get("cancelled-job")({ status: "cancelled" }); });
    await waitFor(() => expect(result.current.job).toBeNull());
    expect(result.current.resultRecovery).toBeNull();
    expect(storage.getItem(pendingKey)).toBeNull();
    expect(result.current.notice).toContain("这次出题已取消");
    expect(result.current.error).toBe("");

    runtime.api.loadVideoPractice.mockResolvedValue({ scope: OWNER, sets: [], supports_request_lookup: true, supported_question_types: generation.question_types });
    runtime.api.generateVideoPractice.mockResolvedValueOnce({ job_id: "succeeded-missing-job", set_id: "missing-set" });
    await act(async () => result.current.generate(generation));
    await waitFor(() => expect(listeners.has("succeeded-missing-job")).toBe(true));
    runtime.api.loadJob.mockResolvedValue({ job_id: "succeeded-missing-job", status: "succeeded" });
    await act(async () => { listeners.get("succeeded-missing-job")({ status: "completed" }); });
    await waitFor(() => expect(result.current.resultRecovery?.id).toBe("succeeded-missing-job"));
    expect(storage.getItem(pendingKey)).not.toBeNull();
    expect(result.current.error).toContain("暂未读取到");
  });
});
