import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getVideoPracticeStorageKeys, useVideoPractice } from "@workspace/workspace/model/useVideoPractice";
import { WorkspacePracticeView } from "@workspace/workspace/ui/views/WorkspacePracticeView";

const runtime = vi.hoisted(() => ({ api: {}, host: {}, readerPreferences: {} }));
vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => runtime }));
vi.mock("@workspace/workspace/ui/shared/WorkspaceMarkdownMessage", () => ({ WorkspaceMarkdownMessage: ({ content }) => <span>{content}</span> }));
const OWNER = { workspace_id: "workspace", actor_id: "student" };
const endpoint = { resourceUrl: (path) => `http://cancel.test${path}` };
const keys = getVideoPracticeStorageKeys(endpoint, OWNER, "series", "video");
const pendingKey = keys.pending;
const draftKey = keys.draft("set-1");
const operation = { id: "grade-job", kind: "grade", scope: keys.scope, setId: "set-1", attemptId: "attempt-1" };
const question = { id: "question-1", type: "short_answer", prompt: "解释原理", max_score: 10 };
const detail = { id: "set-1", scope: OWNER, source_version: 1, status: "succeeded", title: "原题", questions: [question], attempts: [] };
let storage;
let listener;
let status;
const snapshot = () => ({ job_id: "grade-job", status, resource: { type: "video", id: "video" }, operation: "grade_video_practice", cancel_requested: status === "cancelling" });
const mount = () => renderHook(() => useVideoPractice({ api: runtime.api, storage, owner: OWNER, seriesId: "series", videoId: "video" }));

beforeEach(() => {
  const values = new Map();
  storage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: (key) => values.delete(key) };
  storage.setItem(pendingKey, JSON.stringify(operation));
  storage.setItem(draftKey, JSON.stringify({ "question-1": "原始草稿" }));
  status = "running";
  runtime.host = { storage };
  runtime.readerPreferences = { scope: OWNER };
  runtime.api = {
    resourceUrl: endpoint.resourceUrl,
    loadVideoPractice: vi.fn().mockResolvedValue({ scope: OWNER, sets: [{ id: "set-1", source_version: detail.source_version }], supported_question_types: ["short_answer"] }),
    loadPracticeSet: vi.fn().mockResolvedValue(detail),
    loadPracticeAttempt: vi.fn(async () => ({ id: "attempt-1", attempt_id: "attempt-1", set_id: detail.id, scope: OWNER, job_id: "grade-job", status, answers: [{ question_id: question.id, answer: "原始草稿" }] })),
    loadJob: vi.fn(async () => snapshot()),
    subscribeDurableJobProgress: vi.fn((_id, receive) => { listener = receive; return vi.fn(); }),
    cancelDurableJob: vi.fn(async () => { status = "cancelling"; return snapshot(); }),
    generateVideoPractice: vi.fn(), submitPracticeAttempt: vi.fn(),
  };
});

describe("practice safe cancellation", () => {
  it("requires confirmation, sends one cancel, retains answers and waits for a confirmed terminal", async () => {
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    const cancel = await screen.findByRole("button", { name: "停止当前练习任务" });
    fireEvent.click(cancel);
    expect(runtime.api.cancelDurableJob).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog")).toHaveTextContent("不保证退费");
    fireEvent.click(screen.getByRole("button", { name: "确认停止任务" }));
    await waitFor(() => expect(runtime.api.cancelDurableJob).toHaveBeenCalledOnce());
    expect(JSON.parse(storage.getItem(pendingKey)).cancelRequested).toBe(true);
    expect(JSON.parse(storage.getItem(draftKey))["question-1"]).toBe("原始草稿");
    expect(screen.getByRole("textbox", { name: "第 1 题的回答" })).toBeDisabled();
    await act(async () => { listener({ status: "failed", sequence: 3 }); });
    expect(storage.getItem(pendingKey)).not.toBeNull();
    status = "cancelled";
    await act(async () => { listener({ status: "cancelled", sequence: 4 }); listener({ status: "running", sequence: 2 }); });
    await waitFor(() => expect(storage.getItem(pendingKey)).toBeNull());
    expect(await screen.findByText("这次评阅已取消")).toBeVisible();
    expect(runtime.api.generateVideoPractice).not.toHaveBeenCalled();
    expect(runtime.api.submitPracticeAttempt).not.toHaveBeenCalled();
  });

  it("does not cancel unconfirmed or synthetic attempt identifiers", async () => {
    storage.setItem(pendingKey, JSON.stringify({ ...operation, id: "attempt:attempt-1", phase: "invalid" }));
    const { result } = mount();
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.cancellableJobId).toBeNull();
    await act(async () => result.current.cancelJob("attempt:attempt-1"));
    expect(runtime.api.cancelDurableJob).not.toHaveBeenCalled();
  });

  it("accepts a queued cancellation immediately and keeps the cancelled attempt's draft", async () => {
    status = "queued";
    runtime.api.cancelDurableJob.mockImplementation(async () => { status = "cancelled"; return snapshot(); });
    const { result } = mount();
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => result.current.cancelJob("grade-job"));
    expect(result.current.job).toBeNull();
    expect(result.current.attempt.status).toBe("cancelled");
    expect(JSON.parse(storage.getItem(draftKey))["question-1"]).toBe("原始草稿");
    expect(runtime.api.cancelDurableJob).toHaveBeenCalledOnce();
  });

  it("verifies a paused real job before cancelling and refuses another video's job", async () => {
    storage.setItem(pendingKey, JSON.stringify({ ...operation, phase: "invalid" }));
    runtime.api.loadJob.mockResolvedValue({ ...snapshot(), resource: { type: "video", id: "other" } });
    const { result } = mount();
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.cancellableJobId).toBe("grade-job");
    await act(async () => result.current.cancelJob("grade-job"));
    expect(result.current.error).toContain("未发送停止请求");
    expect(runtime.api.cancelDurableJob).not.toHaveBeenCalled();
    runtime.api.loadJob.mockImplementation(async () => snapshot());
    await act(async () => result.current.cancelJob("grade-job"));
    expect(runtime.api.cancelDurableJob).toHaveBeenCalledOnce();
  });

  it("does not POST cancel when verification finds the job already succeeded", async () => {
    storage.setItem(pendingKey, JSON.stringify({ ...operation, phase: "invalid" }));
    const { result } = mount();
    await waitFor(() => expect(result.current.loading).toBe(false));
    status = "succeeded";
    await act(async () => result.current.cancelJob("grade-job"));
    expect(result.current.attempt.status).toBe("succeeded");
    expect(runtime.api.cancelDurableJob).not.toHaveBeenCalled();
  });

  it("does not overwrite cancellation recorded by another mounted client", async () => {
    const { result } = mount();
    await waitFor(() => expect(result.current.loading).toBe(false));
    storage.setItem(pendingKey, JSON.stringify({ ...operation, cancelRequested: true, phase: "active" }));
    await act(async () => result.current.cancelJob("grade-job"));
    expect(result.current.cancelRequested).toBe(true);
    expect(runtime.api.cancelDurableJob).not.toHaveBeenCalled();
  });

  it("preserves a lost cancellation response across remount and never repeats its POST", async () => {
    runtime.api.cancelDurableJob.mockRejectedValue(new Error("lost response"));
    const first = mount();
    await waitFor(() => expect(first.result.current.loading).toBe(false));
    await act(async () => first.result.current.cancelJob("grade-job"));
    expect(first.result.current.error).toContain("结果尚未确认");
    expect(first.result.current.job.id).toBe("grade-job");
    first.unmount();
    const next = mount();
    await waitFor(() => expect(next.result.current.loading).toBe(false));
    expect(next.result.current.cancellableJobId).toBeNull();
    await act(async () => next.result.current.cancelJob("grade-job"));
    expect(runtime.api.cancelDurableJob).toHaveBeenCalledOnce();
    expect(next.result.current.answers["question-1"]).toBe("原始草稿");
  });

  it("allows an explicit same-job retry only after GET confirms the first cancel never arrived", async () => {
    runtime.api.cancelDurableJob.mockRejectedValueOnce(new Error("offline before send"));
    const { result } = mount();
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => result.current.cancelJob("grade-job"));
    expect(runtime.api.cancelDurableJob).toHaveBeenCalledOnce();
    await act(async () => { listener({ status: "failed", sequence: 9 }); });
    await waitFor(() => expect(result.current.retryCancelJobId).toBe("grade-job"));
    expect(runtime.api.cancelDurableJob).toHaveBeenCalledOnce();
    await act(async () => result.current.cancelJob("grade-job", true));
    expect(runtime.api.cancelDurableJob).toHaveBeenCalledTimes(2);
    expect(runtime.api.cancelDurableJob.mock.calls).toEqual([["grade-job"], ["grade-job"]]);
    expect(result.current.retryCancelJobId).toBeNull();
    expect(runtime.api.submitPracticeAttempt).not.toHaveBeenCalled();
    expect(runtime.api.generateVideoPractice).not.toHaveBeenCalled();
  });

  it("lets completed results win a cancellation race and ignores a late cancelling response", async () => {
    let resolveCancel;
    runtime.api.cancelDurableJob.mockImplementation(() => new Promise((resolve) => { resolveCancel = resolve; }));
    const { result } = mount();
    await waitFor(() => expect(result.current.loading).toBe(false));
    let cancellation;
    act(() => { cancellation = result.current.cancelJob("grade-job"); });
    await waitFor(() => expect(resolveCancel).toBeTypeOf("function"));
    status = "succeeded";
    await act(async () => { listener({ status: "completed", sequence: 2 }); });
    await waitFor(() => expect(result.current.job).toBeNull());
    await act(async () => { resolveCancel({ job_id: "grade-job", status: "cancelling" }); await cancellation; });
    expect(result.current.attempt.status).toBe("succeeded");
    expect(result.current.job).toBeNull();
    expect(storage.getItem(pendingKey)).toBeNull();
  });

  it("does not send cancel after scope changes while its verification GET is pending", async () => {
    const { result, rerender } = renderHook(({ videoId }) => useVideoPractice({ api: runtime.api, storage, owner: OWNER, seriesId: "series", videoId }), { initialProps: { videoId: "video" } });
    await waitFor(() => expect(result.current.loading).toBe(false));
    let resolveCheck;
    runtime.api.loadJob.mockImplementationOnce(() => new Promise((resolve) => { resolveCheck = resolve; }));
    let cancellation;
    act(() => { cancellation = result.current.cancelJob("grade-job"); });
    rerender({ videoId: "other" });
    await act(async () => { resolveCheck(snapshot()); await cancellation; });
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(runtime.api.cancelDurableJob).not.toHaveBeenCalled();
    expect(result.current.job).toBeNull();
    expect(storage.getItem(pendingKey)).not.toBeNull();
  });
});
