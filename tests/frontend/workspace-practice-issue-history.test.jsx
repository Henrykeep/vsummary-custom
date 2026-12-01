import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { useState } from "react";
import { createPortal } from "react-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getVideoPracticeStorageKeys, useVideoPractice } from "@workspace/workspace/model/useVideoPractice";
import { usePracticeIssues } from "@workspace/workspace/model/usePracticeIssues";
import { emptyPracticeIssueLocal, getPracticeIssueApiIdentity, normalizePracticeIssueBinding, normalizePracticeIssueScope, practiceIssueStorageKey } from "@workspace/workspace/model/practiceIssues";
import { WorkspacePracticeView } from "@workspace/workspace/ui/views/WorkspacePracticeView";
import { hasPendingWorkspaceEdits, hasUnsavedWorkspaceEdits, useWorkspaceNavigationGuard } from "@workspace/workspace/ui/shared/useWorkspaceNavigationGuard";
import { WorkspaceNavigationScope } from "@workspace/workspace/ui/shared/WorkspaceNavigationScope";

const runtime = vi.hoisted(() => ({ api: {}, host: {}, readerPreferences: {} }));
vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => runtime }));
vi.mock("@workspace/workspace/ui/shared/WorkspaceMarkdownMessage", () => ({ WorkspaceMarkdownMessage: ({ content }) => <span>{content}</span> }));

const OWNER = { workspace_id: "workspace", actor_id: "student" };
const OTHER_OWNER = { workspace_id: "workspace", actor_id: "another-student" };
const SET_ID = "10000000-0000-4000-8000-000000000001";
const QUESTION_ID = "20000000-0000-4000-8000-000000000001";
const OTHER_QUESTION_ID = "20000000-0000-4000-8000-000000000002";
const ATTEMPT_ID = "30000000-0000-4000-8000-000000000001";
const ACTIVE_ATTEMPT_ID = "30000000-0000-4000-8000-000000000002";
const ISSUE_ID = "40000000-0000-4000-8000-000000000031";
const FOREIGN_ISSUE_ID = "40000000-0000-4000-8000-000000000032";
const FOREIGN_REQUEST_ID = "50000000-0000-4000-8000-000000000032";
const CREATED_AT = "2026-11-22T09:00:00+00:00";

function makeStorage() {
  const values = new Map();
  return { values, getItem: vi.fn((key) => values.get(key) ?? null), setItem: vi.fn((key, value) => values.set(key, value)),
    removeItem: vi.fn((key) => values.delete(key)) };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((onResolve, onReject) => { resolve = onResolve; reject = onReject; });
  return { promise, resolve, reject };
}

function appendEvent(issue, payload) {
  const version = issue.version + 1;
  const state = payload.action === "confirm" ? "confirmed" : payload.action === "dismiss" ? "dismissed" : payload.action === "reopen" ? "pending" : issue.state;
  const createdAt = `2026-11-22T09:${String(version).padStart(2, "0")}:00+00:00`;
  return { ...issue, state, version, updated_at: createdAt, events: [...issue.events,
    { id: `60000000-0000-4000-8000-${String(version).padStart(12, "0")}`, version, action: payload.action, state,
      reason: payload.reason, actor_id: OWNER.actor_id, created_at: createdAt }] };
}

function fixture({ attemptId = ATTEMPT_ID, referenceVisible = false } = {}) {
  const storage = makeStorage();
  const question = { id: QUESTION_ID, type: "short_answer", prompt: "给定普通整数列表，解释求和的适用条件。", max_score: 5 };
  const practiceSet = { id: SET_ID, scope: OWNER, source_version: 3, status: "succeeded", title: "旧来源的原题集", stale: true,
    questions: [{ ...question, id: OTHER_QUESTION_ID, prompt: "另一道题，不应代替原记录。" }, question],
    attempts: [{ id: ACTIVE_ATTEMPT_ID, status: "running", job_id: "active-job" }, { id: ATTEMPT_ID, status: "failed" }] };
  const attempt = { id: ATTEMPT_ID, attempt_id: ATTEMPT_ID, set_id: SET_ID, scope: OWNER, source_version: 3, status: "succeeded",
    score: 5, max_score: 5, answers: [{ question_id: QUESTION_ID, answer: "后来得到的新作答，不是记录时的作答。", score: 5, max_score: 5,
      feedback: "LATER_GRADING_SHOULD_NOT_SHOW", reference_answer: "LATER_REFERENCE_SHOULD_NOT_SHOW" }] };
  const savedResult = { question_id: QUESTION_ID, answer: "记录时提交的原作答。", feedback: "保存时的原评阅意见。",
    reference_answer: "保存时已显示的参考回答。", score: 11, max_score: 9, grading_method: "semantic_rubric" };
  let issue = { id: ISSUE_ID, set_id: SET_ID, series_id: "series", video_id: "video", question_id: QUESTION_ID, attempt_id: attemptId,
    source_version: 3, target: "question", state: "pending", version: 1, reason: "需要核对这道题的适用条件。",
    created_at: CREATED_AT, updated_at: CREATED_AT, resolution_authority: "self", reference_visible: referenceVisible,
    snapshot: { schema_version: 1, captured_at: CREATED_AT, reference_visible: referenceVisible,
      practice: { id: SET_ID, title: practiceSet.title, source_version: 3 }, question,
      source_snapshot: referenceVisible ? { series_id: "series", video_id: "video", source_version: 3, content_version: 3,
        segments: [{ id: "segment-1", text: "原来源中的输入条件。" }] } : null,
      attempt: attemptId === null ? null : { id: ATTEMPT_ID, status: referenceVisible ? "succeeded" : "running",
        answer: savedResult.answer, result: referenceVisible ? savedResult : null, grading_version: referenceVisible ? "practice-v4" : null } },
    events: [{ id: "60000000-0000-4000-8000-000000000001", version: 1, action: "report", state: "pending",
      reason: "需要核对这道题的适用条件。", actor_id: OWNER.actor_id, created_at: CREATED_AT }] };
  const api = { resourceUrl: (path) => `http://history.test${path}`,
    loadVideoPractice: vi.fn().mockResolvedValue({ scope: OWNER, sets: [practiceSet], active_job_id: "active-job" }),
    loadPracticeSet: vi.fn().mockResolvedValue(practiceSet), loadPracticeAttempt: vi.fn().mockResolvedValue(attempt),
    loadPracticeIssues: vi.fn().mockResolvedValue({ scope: OWNER, items: [], total: 31, offset: 0, limit: 20, has_more: true }),
    loadPracticeIssue: vi.fn().mockImplementation(async () => ({ scope: OWNER, issue })),
    createPracticeIssue: vi.fn(), appendPracticeIssueEvent: vi.fn().mockImplementation(async (_series, _video, _set, _issueId, payload) => {
      issue = appendEvent(issue, payload);
      return { scope: OWNER, issue, receipt: { request_id: payload.request_id, operation: payload.action, version: issue.version } };
    }), lookupPracticeIssueRequest: vi.fn().mockRejectedValue({ status: 404 }),
    loadJob: vi.fn(), subscribeDurableJobProgress: vi.fn(), generateVideoPractice: vi.fn(), submitPracticeAttempt: vi.fn(),
    generatePracticeVariants: vi.fn(), deletePracticeSet: vi.fn(), cancelDurableJob: vi.fn() };
  const entry = { seriesId: "series", selectedVideo: { id: "video" }, initialSetId: SET_ID, initialAttemptId: attemptId,
    initialQuestionId: QUESTION_ID, initialScope: OWNER, initialSourceVersion: 3, initialIssueId: ISSUE_ID,
    initialMode: "history", strictEntry: true, entryRevision: 1 };
  const hookProps = { ...entry, videoId: "video", api, storage, owner: OWNER };
  const issueProps = { api, storage, owner: OWNER, seriesId: "series", videoId: "video", practiceSet, question,
    attempt: attemptId === null ? null : attempt, strictEntry: true, initialIssueId: ISSUE_ID, initialScope: OWNER,
    initialSourceVersion: 3, entryRevision: 1 };
  runtime.api = api;
  runtime.host = { storage };
  runtime.readerPreferences = { scope: OWNER };
  return { api, storage, practiceSet, question, attempt, issue, entry, hookProps, issueProps };
}

function expectNoAutomaticEffects(api, storage) {
  for (const method of ["loadVideoPractice", "loadPracticeIssues", "loadJob", "subscribeDurableJobProgress", "generateVideoPractice",
    "submitPracticeAttempt", "generatePracticeVariants", "createPracticeIssue", "appendPracticeIssueEvent", "lookupPracticeIssueRequest",
    "deletePracticeSet", "cancelDurableJob"]) expect(api[method]).not.toHaveBeenCalled();
  expect(storage.getItem).not.toHaveBeenCalled();
  expect(storage.setItem).not.toHaveBeenCalled();
  expect(storage.removeItem).not.toHaveBeenCalled();
}

function seedForeignPending(setup, operation = "comment") {
  const { api, storage } = setup;
  const binding = { scope: OWNER, series_id: "series", video_id: "video", set_id: SET_ID, question_id: QUESTION_ID,
    attempt_id: ATTEMPT_ID, source_version: 3 };
  const key = practiceIssueStorageKey(getPracticeIssueApiIdentity(api), binding);
  const local = emptyPracticeIssueLocal(key);
  const payload = { request_id: FOREIGN_REQUEST_ID, expected_workspace_id: OWNER.workspace_id, expected_actor_id: OWNER.actor_id,
    question_id: QUESTION_ID, attempt_id: ATTEMPT_ID, source_version: 3, reason: "另一条原提交中的完整理由。",
    ...(operation === "create" ? { target: "question" } : { action: operation, expected_version: 1 }) };
  local.pending = { request_id: FOREIGN_REQUEST_ID, operation, issue_id: operation === "create" ? null : FOREIGN_ISSUE_ID,
    payload, phase: "uncertain" };
  local.drafts[operation === "create" ? "new" : FOREIGN_ISSUE_ID] = operation === "create"
    ? { target: "question", reason: payload.reason } : { action: operation, reason: payload.reason };
  storage.values.set(key, JSON.stringify(local));
  return { key, original: JSON.stringify(local), payload };
}

function normalFixture() {
  const setup = fixture();
  const { api, practiceSet, attempt } = setup;
  const detail = { ...practiceSet, stale: false, attempts: [{ id: ATTEMPT_ID, status: "succeeded" }, { id: ACTIVE_ATTEMPT_ID, status: "succeeded" }] };
  const result = { ...attempt, score: 7, max_score: 10, answers: [{ question_id: OTHER_QUESTION_ID, answer: "另一题已讲清。", score: 5, max_score: 5 },
    { ...attempt.answers[0], score: 2, feedback: "本题还有遗漏要点。" }] };
  api.loadVideoPractice.mockResolvedValue({ scope: OWNER, sets: [detail, { id: "10000000-0000-4000-8000-000000000002", title: "另一组练习" }] });
  api.loadPracticeSet.mockImplementation(async (_series, _video, id) => ({ ...detail, id }));
  api.loadPracticeAttempt.mockImplementation(async (_series, _video, setId, attemptId) => ({ ...result, id: attemptId, attempt_id: attemptId, set_id: setId }));
  api.loadPracticeIssues.mockResolvedValue({ scope: OWNER, items: [], total: 0, offset: 0, limit: 20, has_more: false });
  return setup;
}

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.restoreAllMocks());

describe("strict historical practice issue entry", () => {
  it.each(["unsupported", "unconfirmed-owner", "unsupported-and-unconfirmed"])("keeps a fresh %s API inert without an initialization render loop", async (mode) => {
    const { api, storage, issueProps } = fixture();
    let renders = 0;
    const mounted = renderHook(() => {
      renders += 1;
      if (renders > 10) throw new Error("inert issue initialization rendered repeatedly");
      return usePracticeIssues({ ...issueProps, strictEntry: false,
        api: mode === "unconfirmed-owner" ? { ...api } : {},
        owner: mode === "unsupported" ? OWNER : null });
    });
    expect(renders).toBe(1);
    expect(mounted.result.current.selected).toBeNull();
    expect(mounted.result.current.navigationPending).toBe(false);
    expect(mounted.result.current.draftDirty).toBe(false);
    mounted.rerender();
    expect(renders).toBe(2);
    await act(async () => { await mounted.result.current.submit(); await mounted.result.current.refresh(); });
    expectNoAutomaticEffects(api, storage);
  });

  it.each(["missing", "throwing"])("never mints a request UUID when a strict read-only API has a %s resource URL", async (mode) => {
    const { api, storage, entry } = fixture();
    if (mode === "missing") delete api.resourceUrl;
    else api.resourceUrl = () => { throw new Error("endpoint unavailable"); };
    const identifiers = vi.spyOn(crypto, "randomUUID");
    render(<WorkspacePracticeView {...entry} />);
    await screen.findByRole("article", { name: "第 2 题原记录 · 简答题" });
    expect(identifiers).not.toHaveBeenCalled();
    expectNoAutomaticEffects(api, storage);
  });

  it("uses Unicode codepoint limits for scope and resource identities, matching the backend domain", () => {
    const scope = { workspace_id: "😀".repeat(26), actor_id: "😀".repeat(128) };
    expect(normalizePracticeIssueScope(scope)).toEqual(scope);
    expect(() => normalizePracticeIssueScope({ ...scope, actor_id: "😀".repeat(129) })).toThrow();
    expect(() => normalizePracticeIssueScope({ ...scope, workspace_id: "😀".repeat(27) })).toThrow();
    expect(normalizePracticeIssueBinding({ scope, series_id: "😀".repeat(26), video_id: "😀".repeat(26),
      set_id: SET_ID, question_id: QUESTION_ID, attempt_id: null, source_version: 3 }).scope).toEqual(scope);
    expect(() => normalizePracticeIssueBinding({ scope, series_id: "😀".repeat(27), video_id: "video",
      set_id: SET_ID, question_id: QUESTION_ID, attempt_id: null, source_version: 3 })).toThrow();
  });

  it("reads the exact old set, question and attempt without selecting active, saved or newest records", async () => {
    const { api, storage, entry } = fixture();
    const keys = getVideoPracticeStorageKeys(api, OWNER, "series", "video");
    storage.values.set(keys.selection, "latest-set");
    storage.values.set(keys.view(SET_ID), JSON.stringify({ mode: "history", attemptId: ACTIVE_ATTEMPT_ID }));
    storage.values.set(keys.draft(SET_ID), JSON.stringify({ [QUESTION_ID]: "浏览器中的作答草稿，不应读取。" }));
    storage.values.set(keys.pending, JSON.stringify({ id: "active-job", scope: keys.scope, kind: "grade" }));
    render(<WorkspacePracticeView {...entry} />);
    expect(await screen.findByRole("article", { name: "第 2 题原记录 · 简答题" })).toBeVisible();
    expect(api.loadPracticeSet).toHaveBeenCalledExactlyOnceWith("series", "video", SET_ID, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(api.loadPracticeAttempt).toHaveBeenCalledExactlyOnceWith("series", "video", SET_ID, ATTEMPT_ID, expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(api.loadPracticeIssue).toHaveBeenCalledExactlyOnceWith("series", "video", SET_ID, ISSUE_ID,
      expect.objectContaining({ attempt_id: ATTEMPT_ID, question_id: QUESTION_ID, source_version: 3 }), expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expectNoAutomaticEffects(api, storage);
    expect(screen.queryByRole("combobox", { name: "选择作答记录" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "生成练习题" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "提交并查看反馈" })).not.toBeInTheDocument();
    expect(screen.queryByRole("textbox", { name: "第 2 题的回答" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "添加依据" })).toBeVisible();
    expect(screen.getByRole("button", { name: "本人已确认" })).toBeVisible();
    expect(screen.getByRole("button", { name: "暂不采纳" })).toBeVisible();
  });

  it("keeps an explicit null attempt empty even when the original set has later answers", async () => {
    const { api, storage, entry } = fixture({ attemptId: null });
    storage.getItem.mockImplementation(() => { throw new Error("strict entry must never read local storage"); });
    render(<WorkspacePracticeView {...entry} />);
    expect(await screen.findByText("记录时尚未提交作答")).toBeVisible();
    expect(api.loadPracticeAttempt).not.toHaveBeenCalled();
    expect(api.loadPracticeIssue.mock.calls[0][4].attempt_id).toBeNull();
    expectNoAutomaticEffects(api, storage);
    expect(screen.queryByText("后来得到的新作答，不是记录时的作答。")).not.toBeInTheDocument();
  });

  it("uses captured answer and visibility rather than a later successful attempt", async () => {
    const { api, storage, entry } = fixture();
    render(<WorkspacePracticeView {...entry} />);
    expect(await screen.findByText("记录时提交的原作答。")).toBeVisible();
    expect(screen.queryByText("后来得到的新作答，不是记录时的作答。")).not.toBeInTheDocument();
    expect(screen.queryByText(/LATER_REFERENCE|LATER_GRADING/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "当时的参考回答" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "查看当时原题、作答与原始成绩" }));
    fireEvent.click(screen.getByRole("button", { name: "完整原题快照" }));
    expect(screen.queryByText(/reference_answer/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "完整原始批改记录（不作为当前成绩）" })).not.toBeInTheDocument();
    expectNoAutomaticEffects(api, storage);
  });

  it("preserves historical reference and inconsistent raw scores without clamping or updating the current score", async () => {
    const { api, storage, entry, attempt } = fixture({ referenceVisible: true });
    render(<WorkspacePracticeView {...entry} />);
    expect(await screen.findByText("保存时的原评阅意见。")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "当时的参考回答" }));
    expect(screen.getByText("保存时已显示的参考回答。")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "查看当时原题、作答与原始成绩" }));
    expect(screen.getByText(/11 \/ 9/)).toBeVisible();
    expect(screen.getByText(/原始评分字段存在不一致/)).toBeVisible();
    expect(attempt.score).toBe(5);
    expectNoAutomaticEffects(api, storage);
  });

  it.each([
    ["unconfirmed owner", { owner: null }], ["different owner", { owner: OTHER_OWNER }],
    ["missing attempt field", { initialAttemptId: undefined }], ["missing issue", { initialIssueId: undefined }],
    ["missing question", { initialQuestionId: undefined }], ["missing source", { initialSourceVersion: undefined }],
    ["non-historical mode", { initialMode: "draft" }],
  ])("fails closed before any request for %s", async (_label, changes) => {
    const { api, storage, hookProps } = fixture();
    const { result } = renderHook(() => useVideoPractice({ ...hookProps, ...changes }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBeTruthy();
    expect(result.current.selectedSet).toBeNull();
    expect(api.loadPracticeSet).not.toHaveBeenCalled();
    expect(api.loadPracticeAttempt).not.toHaveBeenCalled();
    expectNoAutomaticEffects(api, storage);
  });

  it.each(["scope", "id", "source", "question", "duplicate-question", "status", "deleted"])("does not fall back when the original set has a %s failure", async (failure) => {
    const { api, storage, hookProps, practiceSet } = fixture();
    const invalid = structuredClone(practiceSet);
    if (failure === "scope") invalid.scope = OTHER_OWNER;
    if (failure === "id") invalid.id = ISSUE_ID;
    if (failure === "source") invalid.source_version = 4;
    if (failure === "question") invalid.questions = [];
    if (failure === "duplicate-question") invalid.questions.push(invalid.questions[1]);
    if (failure === "status") invalid.status = "running";
    if (failure === "deleted") api.loadPracticeSet.mockRejectedValue({ status: 404 });
    else api.loadPracticeSet.mockResolvedValue(invalid);
    const { result } = renderHook(() => useVideoPractice(hookProps));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBeTruthy();
    expect(result.current.selectedSet).toBeNull();
    expect(result.current.attempt).toBeNull();
    expect(api.loadPracticeAttempt).not.toHaveBeenCalled();
    expectNoAutomaticEffects(api, storage);
  });

  it.each(["scope", "id", "attempt-id", "set-id", "source", "answer", "duplicate-answer", "deleted"])("does not substitute another answer after an original attempt %s failure", async (failure) => {
    const { api, storage, hookProps, attempt } = fixture();
    const invalid = structuredClone(attempt);
    if (failure === "scope") invalid.scope = OTHER_OWNER;
    if (failure === "id") invalid.id = ACTIVE_ATTEMPT_ID;
    if (failure === "attempt-id") delete invalid.attempt_id;
    if (failure === "set-id") invalid.set_id = ISSUE_ID;
    if (failure === "source") invalid.source_version = 4;
    if (failure === "answer") invalid.answers = [];
    if (failure === "duplicate-answer") invalid.answers.push(invalid.answers[0]);
    if (failure === "deleted") api.loadPracticeAttempt.mockRejectedValue({ status: 404 });
    else api.loadPracticeAttempt.mockResolvedValue(invalid);
    const { result } = renderHook(() => useVideoPractice(hookProps));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.error).toBeTruthy();
    expect(result.current.selectedSet).toBeNull();
    expect(result.current.attempt).toBeNull();
    expectNoAutomaticEffects(api, storage);
  });

  it("drops both stale success and failure across an A→B→A owner round trip", async () => {
    const { api, storage, hookProps, practiceSet } = fixture();
    const oldRead = deferred();
    api.loadPracticeSet.mockReturnValueOnce(oldRead.promise);
    const mounted = renderHook(({ owner }) => useVideoPractice({ ...hookProps, owner }), { initialProps: { owner: OWNER } });
    await waitFor(() => expect(api.loadPracticeSet).toHaveBeenCalledTimes(1));
    const oldActions = mounted.result.current;
    mounted.rerender({ owner: OTHER_OWNER });
    expect(mounted.result.current.selectedSet).toBeNull();
    mounted.rerender({ owner: OWNER });
    await waitFor(() => expect(mounted.result.current.selectedSet?.title).toBe(practiceSet.title));
    await act(async () => { oldRead.resolve({ ...practiceSet, title: "A 的旧响应不应复活" }); });
    expect(mounted.result.current.selectedSet.title).toBe(practiceSet.title);
    await act(async () => { await oldActions.refresh(); await oldActions.generate({ question_count: 5 }); });
    expect(api.loadPracticeSet).toHaveBeenCalledTimes(2);
    expectNoAutomaticEffects(api, storage);
    const staleFailure = deferred();
    api.loadPracticeSet.mockReturnValueOnce(staleFailure.promise);
    await act(async () => { void mounted.result.current.refresh(); });
    mounted.rerender({ owner: OTHER_OWNER });
    mounted.rerender({ owner: OWNER });
    await waitFor(() => expect(mounted.result.current.selectedSet?.title).toBe(practiceSet.title));
    await act(async () => { staleFailure.reject(new Error("迟到的旧账号错误")); });
    expect(mounted.result.current.error).toBe("");
  });

  it("drops stale direct-issue responses and old action closures after an owner round trip", async () => {
    const { api, storage, issueProps, issue } = fixture();
    const oldRead = deferred();
    api.loadPracticeIssue.mockReturnValueOnce(oldRead.promise);
    const mounted = renderHook(({ owner }) => usePracticeIssues({ ...issueProps, owner }), { initialProps: { owner: OWNER } });
    await waitFor(() => expect(api.loadPracticeIssue).toHaveBeenCalledTimes(1));
    const oldActions = mounted.result.current;
    mounted.rerender({ owner: OTHER_OWNER });
    mounted.rerender({ owner: OWNER });
    await waitFor(() => expect(mounted.result.current.selected?.reason).toBe(issue.reason));
    await act(async () => { oldRead.resolve({ scope: OWNER, issue: { ...issue, reason: "旧理由不应复活" } }); });
    act(() => { oldActions.beginEdit("confirm"); oldActions.editDraft({ reason: "旧回调不应写入草稿" }); });
    await act(async () => { await oldActions.submit(); });
    expect(mounted.result.current.selected.reason).toBe(issue.reason);
    expect(mounted.result.current.editing).toBe(false);
    expectNoAutomaticEffects(api, storage);
  });

  it.each(["api", "storage"])("drops strict set reads and old action closures across an A→B→A %s switch", async (field) => {
    const { api, storage, hookProps, practiceSet } = fixture();
    const otherStorage = makeStorage();
    const otherApi = { ...api, resourceUrl: (path) => `http://another-history.test${path}`,
      loadPracticeSet: vi.fn().mockResolvedValue(practiceSet) };
    const staleRead = deferred();
    api.loadPracticeSet.mockReturnValueOnce(staleRead.promise);
    const values = field === "api" ? [api, otherApi] : [storage, otherStorage];
    const mounted = renderHook(({ value }) => useVideoPractice({ ...hookProps, [field]: value }), { initialProps: { value: values[0] } });
    await waitFor(() => expect(api.loadPracticeSet).toHaveBeenCalledTimes(1));
    const staleActions = mounted.result.current;
    mounted.rerender({ value: values[1] });
    mounted.rerender({ value: values[0] });
    await waitFor(() => expect(mounted.result.current.selectedSet?.title).toBe(practiceSet.title));
    await act(async () => { staleRead.reject(new Error("A 的旧接口或存储错误不得复活")); await staleActions.refresh(); await staleActions.submit(); });
    expect(mounted.result.current.error).toBe("");
    expect(mounted.result.current.selectedSet.title).toBe(practiceSet.title);
    expectNoAutomaticEffects(api, storage);
    expect(otherStorage.getItem).not.toHaveBeenCalled();
    expect(otherStorage.setItem).not.toHaveBeenCalled();
  });

  it.each(["api", "storage"])("drops strict direct-issue reads and mutation closures across an A→B→A %s switch", async (field) => {
    const { api, storage, issueProps, issue } = fixture();
    const otherStorage = makeStorage();
    const otherApi = { ...api, resourceUrl: (path) => `http://another-history.test${path}`,
      loadPracticeIssue: vi.fn().mockResolvedValue({ scope: OWNER, issue }) };
    const staleRead = deferred();
    api.loadPracticeIssue.mockReturnValueOnce(staleRead.promise);
    const values = field === "api" ? [api, otherApi] : [storage, otherStorage];
    const mounted = renderHook(({ value }) => usePracticeIssues({ ...issueProps, [field]: value }), { initialProps: { value: values[0] } });
    await waitFor(() => expect(api.loadPracticeIssue).toHaveBeenCalledTimes(1));
    const staleActions = mounted.result.current;
    mounted.rerender({ value: values[1] });
    mounted.rerender({ value: values[0] });
    await waitFor(() => expect(mounted.result.current.selected?.reason).toBe(issue.reason));
    await act(async () => { staleRead.resolve({ scope: OWNER, issue: { ...issue, reason: "旧存储或接口的迟到私有记录" } });
      staleActions.beginEdit("confirm"); staleActions.editDraft({ reason: "旧操作不得写入当前草稿" }); await staleActions.submit(); });
    expect(mounted.result.current.selected.reason).toBe(issue.reason);
    expect(mounted.result.current.editing).toBe(false);
    expectNoAutomaticEffects(api, storage);
    expect(otherStorage.getItem).not.toHaveBeenCalled();
    expect(otherStorage.setItem).not.toHaveBeenCalled();
  });

  it("does not run a stale question-focus callback after A→B→A navigation", async () => {
    const { entry } = fixture();
    const frames = [];
    const animation = vi.spyOn(window, "requestAnimationFrame").mockImplementation((callback) => { frames.push(callback); return frames.length; });
    const mounted = render(<WorkspacePracticeView {...entry} />);
    await screen.findByRole("article", { name: "第 2 题原记录 · 简答题" });
    await waitFor(() => expect(frames).toHaveLength(1));
    const staleFrame = frames[0];
    runtime.readerPreferences = { scope: OTHER_OWNER };
    mounted.rerender(<WorkspacePracticeView {...entry} />);
    runtime.readerPreferences = { scope: OWNER };
    mounted.rerender(<WorkspacePracticeView {...entry} />);
    const article = await screen.findByRole("article", { name: "第 2 题原记录 · 简答题" });
    act(() => staleFrame(0));
    expect(article).not.toHaveFocus();
    await waitFor(() => expect(frames).toHaveLength(2));
    act(() => frames[1](0));
    expect(article).toHaveFocus();
    animation.mockRestore();
  });
});

describe("explicit continuation of the original issue", () => {
  it.each(["edit", "local-save", "submit", "between-read-and-write"])("does not adopt a post-edit foreign pending during %s and can save only the current draft without replacing its UUID", async (mode) => {
    const setup = fixture();
    const { api, storage, issueProps } = setup;
    const identifiers = vi.spyOn(crypto, "randomUUID");
    const mounted = renderHook(() => usePracticeIssues(issueProps));
    await waitFor(() => expect(mounted.result.current.selected?.id).toBe(ISSUE_ID));
    act(() => { mounted.result.current.beginEdit("comment"); mounted.result.current.editDraft({ reason: "当前记录的原理由，必须独立保存。" }); });
    const saved = storage.values.get(mounted.result.current.binding.key);
    const foreign = seedForeignPending(setup);
    if (mode === "between-read-and-write") {
      storage.values.set(foreign.key, saved);
      const read = storage.getItem.getMockImplementation();
      let reads = 0;
      storage.getItem.mockImplementation((key) => {
        if (key === foreign.key && ++reads === 2) storage.values.set(foreign.key, foreign.original);
        return read(key);
      });
    }
    if (mode === "edit" || mode === "between-read-and-write") {
      act(() => mounted.result.current.editDraft({ reason: "当前新增的完整依据不得丢失或转交。" }));
    } else if (mode === "local-save") act(() => mounted.result.current.saveDraft());
    else await act(async () => { await mounted.result.current.submit(); });
    const reason = mode === "edit" || mode === "between-read-and-write" ? "当前新增的完整依据不得丢失或转交。" : "当前记录的原理由，必须独立保存。";
    expect(mounted.result.current.draft.reason).toBe(reason);
    expect(mounted.result.current.pending).toBeNull();
    expect(mounted.result.current.navigationPending).toBe(false);
    expect(mounted.result.current.draftDirty).toBe(true);
    expect(mounted.result.current.foreignPending.request_id).toBe(FOREIGN_REQUEST_ID);
    expect(storage.values.get(foreign.key)).toBe(foreign.original);
    act(() => expect(mounted.result.current.saveDraft()).toBe(true));
    const durable = JSON.parse(storage.values.get(foreign.key));
    expect(durable.pending).toEqual(JSON.parse(foreign.original).pending);
    expect(durable.drafts[FOREIGN_ISSUE_ID]).toEqual(JSON.parse(foreign.original).drafts[FOREIGN_ISSUE_ID]);
    expect(durable.drafts[ISSUE_ID]).toEqual({ action: "comment", reason });
    expect(mounted.result.current.pending).toBeNull();
    expect(mounted.result.current.draftDirty).toBe(false);
    expect(mounted.result.current.foreignEntry.issueId).toBe(FOREIGN_ISSUE_ID);
    expect(identifiers).not.toHaveBeenCalled();
    expect(api.appendPracticeIssueEvent).not.toHaveBeenCalled();
    expect(api.createPracticeIssue).not.toHaveBeenCalled();
  });

  it("keeps the active original UUID when a later tab stores a different request and resolves only its own GET receipt without clearing the other pending", async () => {
    const setup = fixture();
    const { api, storage, issueProps, issue } = setup;
    api.appendPracticeIssueEvent.mockRejectedValueOnce(new Error("lost response"));
    const mounted = renderHook(() => usePracticeIssues(issueProps));
    await waitFor(() => expect(mounted.result.current.selected?.id).toBe(ISSUE_ID));
    act(() => { mounted.result.current.beginEdit("comment"); mounted.result.current.editDraft({ reason: "当前已冻结的原提交理由。" }); });
    await act(async () => { await mounted.result.current.submit(); });
    const original = structuredClone(mounted.result.current.pending);
    const foreign = seedForeignPending(setup);
    await act(async () => { await mounted.result.current.retryPending(); });
    expect(mounted.result.current.pending).toEqual(original);
    expect(mounted.result.current.foreignPending.request_id).toBe(FOREIGN_REQUEST_ID);
    expect(mounted.result.current.navigationPending).toBe(true);
    expect(storage.values.get(foreign.key)).toBe(foreign.original);
    expect(api.appendPracticeIssueEvent).toHaveBeenCalledTimes(1);
    const accepted = appendEvent(issue, original.payload);
    api.lookupPracticeIssueRequest.mockResolvedValue({ scope: OWNER, issue: accepted,
      receipt: { request_id: original.request_id, operation: original.operation, version: accepted.version } });
    await act(async () => { await mounted.result.current.checkPending(); });
    expect(api.lookupPracticeIssueRequest).toHaveBeenCalledExactlyOnceWith("series", "video", SET_ID, original.request_id,
      expect.objectContaining({ operation: "comment", issue_id: ISSUE_ID, question_id: QUESTION_ID, attempt_id: ATTEMPT_ID, source_version: 3 }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }));
    const durable = JSON.parse(storage.values.get(foreign.key));
    expect(durable.pending).toEqual(JSON.parse(foreign.original).pending);
    expect(durable.receipt).toMatchObject({ request_id: original.request_id, issue_id: ISSUE_ID, operation: "comment", version: 2 });
    expect(mounted.result.current.pending).toBeNull();
    expect(mounted.result.current.navigationPending).toBe(false);
    expect(mounted.result.current.draftDirty).toBe(false);
    expect(mounted.result.current.selected.id).toBe(ISSUE_ID);
    expect(mounted.result.current.foreignPending.request_id).toBe(FOREIGN_REQUEST_ID);
    expect(api.appendPracticeIssueEvent).toHaveBeenCalledTimes(1);
  });

  it.each([
    { label: "strict GET with another issue pending", strictEntry: true, foreign: true, completion: "get", change: "reason" },
    { label: "strict POST with another issue pending", strictEntry: true, foreign: true, completion: "post", change: "reason" },
    { label: "strict GET with a newer action and another issue pending", strictEntry: true, foreign: true, completion: "get", change: "action" },
    { label: "strict GET with the original pending", strictEntry: true, foreign: false, completion: "get", change: "reason" },
    { label: "strict POST with the original pending", strictEntry: true, foreign: false, completion: "post", change: "reason" },
    { label: "normal GET with the original pending", strictEntry: false, foreign: false, completion: "get", change: "reason" },
    { label: "normal POST with a newer action", strictEntry: false, foreign: false, completion: "post", change: "action" },
  ])("preserves a separately saved newer current-issue draft after $label", async ({ strictEntry, foreign, completion, change }) => {
    const setup = fixture();
    const { api, storage, issueProps, issue } = setup;
    const submission = deferred();
    const identifiers = vi.spyOn(crypto, "randomUUID");
    api.loadPracticeIssues.mockResolvedValue({ scope: OWNER, items: [issue], total: 1, offset: 0, limit: 20, has_more: false });
    if (completion === "post") api.appendPracticeIssueEvent.mockReturnValueOnce(submission.promise);
    else api.appendPracticeIssueEvent.mockRejectedValueOnce(new Error("lost original response"));
    const mounted = renderHook(() => usePracticeIssues({ ...issueProps, strictEntry }));
    if (!strictEntry) {
      await act(async () => { mounted.result.current.setOpened(true); });
      await act(async () => { await mounted.result.current.inspect(ISSUE_ID); });
    }
    await waitFor(() => expect(mounted.result.current.selected?.id).toBe(ISSUE_ID));
    act(() => { mounted.result.current.beginEdit("comment"); mounted.result.current.editDraft({ reason: "  已冻结的原提交理由。  " }); });
    let submitted;
    if (completion === "post") act(() => { submitted = mounted.result.current.submit(); });
    else await act(async () => { await mounted.result.current.submit(); });
    await waitFor(() => expect(api.appendPracticeIssueEvent).toHaveBeenCalledTimes(1));
    const original = structuredClone(mounted.result.current.pending);
    const key = mounted.result.current.binding.key;
    const foreignRecord = foreign ? seedForeignPending(setup) : null;
    const latest = JSON.parse(storage.values.get(key));
    const newerDraft = change === "action" ? { action: "confirm", reason: original.payload.reason }
      : { action: "comment", reason: "另一窗口已可靠保存的新依据，不能由旧回执清除。" };
    latest.drafts[ISSUE_ID] = newerDraft;
    storage.values.set(key, JSON.stringify(latest));
    const accepted = appendEvent(issue, original.payload);
    const response = { scope: OWNER, issue: accepted,
      receipt: { request_id: original.request_id, operation: original.operation, version: accepted.version } };
    if (completion === "post") await act(async () => { submission.resolve(response); await submitted; });
    else {
      api.lookupPracticeIssueRequest.mockResolvedValue(response);
      await act(async () => { expect(await mounted.result.current.checkPending()).toBe(true); });
    }
    const durable = JSON.parse(storage.values.get(key));
    expect(durable.drafts[ISSUE_ID]).toEqual(newerDraft);
    expect(mounted.result.current.draft).toEqual(newerDraft);
    expect(durable.pending).toEqual(foreignRecord ? JSON.parse(foreignRecord.original).pending : null);
    if (foreignRecord) expect(durable.drafts[FOREIGN_ISSUE_ID]).toEqual(JSON.parse(foreignRecord.original).drafts[FOREIGN_ISSUE_ID]);
    expect(durable.receipt).toMatchObject({ request_id: original.request_id, issue_id: ISSUE_ID, operation: "comment", version: 2 });
    expect(mounted.result.current.pending).toBeNull();
    expect(mounted.result.current.navigationPending).toBe(false);
    expect(mounted.result.current.draftDirty).toBe(false);
    expect(mounted.result.current.selected.events[1].reason).toBe(original.payload.reason);
    expect(api.appendPracticeIssueEvent.mock.calls[0][4]).toEqual(original.payload);
    expect(api.appendPracticeIssueEvent).toHaveBeenCalledTimes(1);
    expect(api.lookupPracticeIssueRequest).toHaveBeenCalledTimes(completion === "get" ? 1 : 0);
    expect(identifiers).toHaveBeenCalledTimes(1);
    expect(api.createPracticeIssue).not.toHaveBeenCalled();
  });

  it.each([
    { label: "strict original pending", strictEntry: true, foreign: false, action: "comment" },
    { label: "strict foreign pending", strictEntry: true, foreign: true, action: "confirm" },
    { label: "normal original pending", strictEntry: false, foreign: false, action: "comment" },
  ])("keeps a newer same-UUID draft that appears at the receipt writer's second read for $label", async ({ strictEntry, foreign, action }) => {
    const setup = fixture();
    const { api, storage, issueProps, issue } = setup;
    const identifiers = vi.spyOn(crypto, "randomUUID");
    api.loadPracticeIssues.mockResolvedValue({ scope: OWNER, items: [issue], total: 1, offset: 0, limit: 20, has_more: false });
    api.appendPracticeIssueEvent.mockRejectedValueOnce(new Error("lost original response"));
    const mounted = renderHook(() => usePracticeIssues({ ...issueProps, strictEntry }));
    if (!strictEntry) {
      await act(async () => { mounted.result.current.setOpened(true); });
      await act(async () => { await mounted.result.current.inspect(ISSUE_ID); });
    }
    await waitFor(() => expect(mounted.result.current.selected?.id).toBe(ISSUE_ID));
    act(() => { mounted.result.current.beginEdit("comment"); mounted.result.current.editDraft({ reason: "首读仍匹配的已冻结原依据。" }); });
    await act(async () => { await mounted.result.current.submit(); });
    const original = structuredClone(mounted.result.current.pending);
    const key = mounted.result.current.binding.key;
    if (foreign) seedForeignPending(setup);
    const firstRecord = JSON.parse(storage.values.get(key));
    firstRecord.drafts[ISSUE_ID] = { action: "comment", reason: original.payload.reason };
    storage.values.set(key, JSON.stringify(firstRecord));
    const newerRecord = structuredClone(firstRecord);
    const newerDraft = action === "confirm" ? { action, reason: original.payload.reason }
      : { action, reason: "第二次读取前由另一窗口可靠保存的新理由。" };
    newerRecord.drafts[ISSUE_ID] = newerDraft;
    const read = storage.getItem.getMockImplementation();
    let reads = 0;
    storage.getItem.mockImplementation((storageKey) => {
      if (storageKey === key && ++reads === 2) storage.values.set(key, JSON.stringify(newerRecord));
      return read(storageKey);
    });
    storage.setItem.mockClear();
    const accepted = appendEvent(issue, original.payload);
    api.lookupPracticeIssueRequest.mockResolvedValue({ scope: OWNER, issue: accepted,
      receipt: { request_id: original.request_id, operation: original.operation, version: accepted.version } });
    let firstCheck;
    await act(async () => { firstCheck = await mounted.result.current.checkPending(); });
    expect(JSON.parse(storage.values.get(key))).toEqual(newerRecord);
    expect(firstCheck).toBe(false);
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(mounted.result.current.pending).toEqual(original);
    expect(mounted.result.current.draft).toEqual(strictEntry ? firstRecord.drafts[ISSUE_ID] : newerDraft);
    expect(mounted.result.current.navigationPending).toBe(true);
    expect(mounted.result.current.draftDirty).toBe(true);
    expect(mounted.result.current.storageError).not.toBe("");
    storage.getItem.mockImplementation(read);
    await act(async () => { expect(await mounted.result.current.checkPending()).toBe(true); });
    const durable = JSON.parse(storage.values.get(key));
    expect(durable.drafts[ISSUE_ID]).toEqual(newerDraft);
    expect(durable.pending).toEqual(foreign ? newerRecord.pending : null);
    expect(durable.receipt).toMatchObject({ request_id: original.request_id, issue_id: ISSUE_ID, operation: "comment", version: 2 });
    expect(mounted.result.current.draft).toEqual(newerDraft);
    expect(mounted.result.current.pending).toBeNull();
    expect(mounted.result.current.draftDirty).toBe(false);
    expect(mounted.result.current.navigationPending).toBe(false);
    expect(api.appendPracticeIssueEvent.mock.calls[0][4]).toEqual(original.payload);
    expect(api.appendPracticeIssueEvent).toHaveBeenCalledTimes(1);
    expect(api.lookupPracticeIssueRequest).toHaveBeenCalledTimes(2);
    expect(identifiers).toHaveBeenCalledTimes(1);
  });

  it.each([true, false])("clears only the matching submitted current-issue draft, including surrounding whitespace, for strict=%s", async (strictEntry) => {
    const { api, storage, issueProps, issue } = fixture();
    const submission = deferred();
    api.loadPracticeIssues.mockResolvedValue({ scope: OWNER, items: [issue], total: 1, offset: 0, limit: 20, has_more: false });
    api.appendPracticeIssueEvent.mockReturnValueOnce(submission.promise);
    const mounted = renderHook(() => usePracticeIssues({ ...issueProps, strictEntry }));
    if (!strictEntry) {
      await act(async () => { mounted.result.current.setOpened(true); });
      await act(async () => { await mounted.result.current.inspect(ISSUE_ID); });
    }
    await waitFor(() => expect(mounted.result.current.selected?.id).toBe(ISSUE_ID));
    act(() => { mounted.result.current.beginEdit("comment"); mounted.result.current.editDraft({ reason: "  已发送且仍匹配的原依据。  " }); });
    let submitted;
    act(() => { submitted = mounted.result.current.submit(); });
    await waitFor(() => expect(api.appendPracticeIssueEvent).toHaveBeenCalledTimes(1));
    const original = structuredClone(mounted.result.current.pending);
    const accepted = appendEvent(issue, original.payload);
    await act(async () => { submission.resolve({ scope: OWNER, issue: accepted,
      receipt: { request_id: original.request_id, operation: original.operation, version: accepted.version } }); await submitted; });
    expect(JSON.parse(storage.values.get(mounted.result.current.binding.key)).drafts[ISSUE_ID]).toEqual({ action: "comment", reason: "" });
    expect(mounted.result.current.draft.reason).toBe("");
    expect(mounted.result.current.pending).toBeNull();
    expect(mounted.result.current.draftDirty).toBe(false);
  });

  it.each(["target", "reason"])("preserves a newer normal creation draft with a different %s after its original POST receipt", async (change) => {
    const { api, storage, issueProps, issue } = fixture({ referenceVisible: true });
    const submission = deferred();
    api.createPracticeIssue.mockReturnValueOnce(submission.promise);
    const mounted = renderHook(() => usePracticeIssues({ ...issueProps, strictEntry: false }));
    await act(async () => { mounted.result.current.setOpened(true); });
    act(() => mounted.result.current.editDraft({ target: "question", reason: "原创建理由，不能用于新目标。" }));
    let submitted;
    act(() => { submitted = mounted.result.current.submit(); });
    await waitFor(() => expect(api.createPracticeIssue).toHaveBeenCalledTimes(1));
    const original = structuredClone(mounted.result.current.pending);
    const key = mounted.result.current.binding.key;
    const latest = JSON.parse(storage.values.get(key));
    const newerDraft = change === "target" ? { target: "reference", reason: original.payload.reason }
      : { target: "question", reason: "另一窗口已保存的下一条创建理由。" };
    latest.drafts.new = newerDraft;
    storage.values.set(key, JSON.stringify(latest));
    const accepted = { ...issue, reason: original.payload.reason, events: [{ ...issue.events[0], reason: original.payload.reason }] };
    await act(async () => { submission.resolve({ scope: OWNER, issue: accepted,
      receipt: { request_id: original.request_id, operation: "create", version: 1 } }); await submitted; });
    const durable = JSON.parse(storage.values.get(key));
    expect(durable.drafts.new).toEqual(newerDraft);
    expect(durable.pending).toBeNull();
    expect(durable.receipt).toMatchObject({ request_id: original.request_id, issue_id: ISSUE_ID, operation: "create", version: 1 });
    expect(mounted.result.current.local.drafts.new).toEqual(newerDraft);
    act(() => mounted.result.current.startNew());
    expect(mounted.result.current.draft).toEqual(newerDraft);
    expect(mounted.result.current.draftDirty).toBe(false);
    expect(api.createPracticeIssue.mock.calls[0][3]).toEqual(original.payload);
    expect(api.createPracticeIssue).toHaveBeenCalledTimes(1);
    expect(api.appendPracticeIssueEvent).not.toHaveBeenCalled();
  });

  it("can explicitly continue a rejected original request after a foreign tab changed storage without erasing its pending payload", async () => {
    const setup = fixture();
    const { api, storage, issueProps } = setup;
    const submission = deferred();
    api.appendPracticeIssueEvent.mockReturnValueOnce(submission.promise);
    const mounted = renderHook(() => usePracticeIssues(issueProps));
    await waitFor(() => expect(mounted.result.current.selected?.id).toBe(ISSUE_ID));
    act(() => { mounted.result.current.beginEdit("comment"); mounted.result.current.editDraft({ reason: "明确被拒绝但不能丢失的原理由。" }); });
    let saved;
    act(() => { saved = mounted.result.current.submit(); });
    await waitFor(() => expect(api.appendPracticeIssueEvent).toHaveBeenCalledTimes(1));
    const original = structuredClone(mounted.result.current.pending);
    const foreign = seedForeignPending(setup);
    await act(async () => { submission.reject({ status: 422 }); await saved; });
    expect(mounted.result.current.pending).toMatchObject({ ...original, phase: "rejected" });
    expect(storage.values.get(foreign.key)).toBe(foreign.original);
    act(() => expect(mounted.result.current.continueEditing()).toBe(true));
    expect(mounted.result.current.pending).toBeNull();
    expect(mounted.result.current.draft.reason).toBe(original.payload.reason);
    expect(mounted.result.current.navigationPending).toBe(false);
    expect(mounted.result.current.draftDirty).toBe(false);
    expect(JSON.parse(storage.values.get(foreign.key)).pending).toEqual(JSON.parse(foreign.original).pending);
    expect(api.appendPracticeIssueEvent).toHaveBeenCalledTimes(1);
  });

  it("does not self-lock a foreign pending issue and can explicitly open its exact original recovery entry", async () => {
    const setup = fixture();
    const { api, storage, entry, issue } = setup;
    const stored = seedForeignPending(setup);
    api.loadPracticeIssue.mockImplementation(async (_series, _video, _set, issueId) => ({ scope: OWNER, issue: { ...issue, id: issueId } }));
    let navigated;
    function RecoverableView() {
      const [currentEntry, setCurrentEntry] = useState(entry);
      return <WorkspacePracticeView {...currentEntry} onOpenPracticeIssueEntry={(target) => {
        navigated = target;
        setCurrentEntry({ ...entry, initialIssueId: target.issueId, entryRevision: currentEntry.entryRevision + 1 });
        return true;
      }} />;
    }
    const mounted = render(<RecoverableView />);
    fireEvent.click(await screen.findByRole("button", { name: "添加依据" }));
    expect(screen.getByRole("region", { name: "这道题的另一笔原提交" })).toBeVisible();
    expect(screen.queryByRole("textbox", { name: "第 2 题的核对理由" })).not.toBeInTheDocument();
    expect(hasPendingWorkspaceEdits(mounted.container)).toBe(false);
    expect(hasUnsavedWorkspaceEdits(mounted.container)).toBe(false);
    expect(storage.values.get(stored.key)).toBe(stored.original);
    fireEvent.click(screen.getByRole("button", { name: "打开原提交对应的核对记录" }));
    await waitFor(() => expect(api.loadPracticeIssue).toHaveBeenCalledTimes(2));
    expect(navigated).toMatchObject({ strict: true, scope: OWNER, seriesId: "series", videoId: "video", setId: SET_ID,
      questionId: QUESTION_ID, attemptId: ATTEMPT_ID, sourceVersion: 3, issueId: FOREIGN_ISSUE_ID, mode: "history" });
    fireEvent.click(await screen.findByRole("button", { name: "添加依据" }));
    expect(screen.getByRole("button", { name: "检查原提交" })).toBeVisible();
    expect(hasPendingWorkspaceEdits(mounted.container)).toBe(true);
    expect(storage.values.get(stored.key)).toBe(stored.original);
    expect(api.appendPracticeIssueEvent).not.toHaveBeenCalled();
    expect(api.createPracticeIssue).not.toHaveBeenCalled();
  });

  it("checks a foreign creation using only its original UUID GET before exposing the exact saved issue entry", async () => {
    const setup = fixture();
    const { api, storage, entry, issue } = setup;
    const stored = seedForeignPending(setup, "create");
    const accepted = { ...issue, id: FOREIGN_ISSUE_ID, reason: stored.payload.reason,
      events: [{ ...issue.events[0], reason: stored.payload.reason }] };
    api.lookupPracticeIssueRequest.mockResolvedValue({ scope: OWNER, issue: accepted,
      receipt: { request_id: FOREIGN_REQUEST_ID, operation: "create", version: 1 } });
    const navigate = vi.fn();
    const identifiers = vi.spyOn(crypto, "randomUUID");
    const mounted = render(<WorkspacePracticeView {...entry} onOpenPracticeIssueEntry={navigate} />);
    fireEvent.click(await screen.findByRole("button", { name: "添加依据" }));
    expect(screen.queryByRole("button", { name: "打开原提交对应的核对记录" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "检查这次原提交（只读）" }));
    const open = await screen.findByRole("button", { name: "打开原提交对应的核对记录" });
    fireEvent.click(open);
    expect(api.lookupPracticeIssueRequest).toHaveBeenCalledExactlyOnceWith("series", "video", SET_ID, FOREIGN_REQUEST_ID,
      expect.objectContaining({ operation: "create", question_id: QUESTION_ID, attempt_id: ATTEMPT_ID, source_version: 3 }),
      expect.objectContaining({ signal: expect.any(AbortSignal) }));
    expect(navigate).toHaveBeenCalledWith(expect.objectContaining({ issueId: FOREIGN_ISSUE_ID, scope: OWNER, setId: SET_ID, questionId: QUESTION_ID }));
    expect(storage.values.get(stored.key)).toBe(stored.original);
    expect(hasPendingWorkspaceEdits(mounted.container)).toBe(false);
    expect(identifiers).not.toHaveBeenCalled();
    expect(api.appendPracticeIssueEvent).not.toHaveBeenCalled();
    expect(api.createPracticeIssue).not.toHaveBeenCalled();
  });

  it("keeps original UUID and payload through unknown save, remount, GET check and explicit replay", async () => {
    const { api, storage, entry, issueProps } = fixture();
    api.appendPracticeIssueEvent.mockRejectedValueOnce(new Error("lost response"));
    const mounted = render(<WorkspacePracticeView {...entry} />);
    fireEvent.click(await screen.findByRole("button", { name: "添加依据" }));
    const reason = screen.getByRole("textbox", { name: "第 2 题的核对理由" });
    fireEvent.change(reason, { target: { value: "我在原文找到完整条件，请继续核对。" } });
    expect(hasUnsavedWorkspaceEdits(mounted.container)).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: "保存添加依据" }));
    await waitFor(() => expect(api.appendPracticeIssueEvent).toHaveBeenCalledTimes(1));
    await screen.findByRole("button", { name: "检查原提交" });
    const original = structuredClone(api.appendPracticeIssueEvent.mock.calls[0][4]);
    const key = practiceIssueStorageKey(getPracticeIssueApiIdentity(api), { scope: OWNER, series_id: "series", video_id: "video",
      set_id: SET_ID, question_id: QUESTION_ID, attempt_id: ATTEMPT_ID, source_version: 3 });
    expect(JSON.parse(storage.values.get(key)).pending).toMatchObject({ request_id: original.request_id, issue_id: ISSUE_ID,
      operation: "comment", payload: original });
    expect(original).toMatchObject({ expected_workspace_id: OWNER.workspace_id, expected_actor_id: OWNER.actor_id,
      question_id: QUESTION_ID, source_version: 3, attempt_id: ATTEMPT_ID, expected_version: 1, action: "comment" });
    expect(hasPendingWorkspaceEdits(mounted.container)).toBe(true);
    expect(hasUnsavedWorkspaceEdits(mounted.container)).toBe(true);
    fireEvent.change(reason, { target: { value: "不应替换原请求中的理由" } });
    mounted.unmount();
    storage.getItem.mockClear(); storage.setItem.mockClear(); storage.removeItem.mockClear();
    const restored = render(<WorkspacePracticeView {...entry} />);
    await screen.findByRole("button", { name: "添加依据" });
    expect(storage.getItem).not.toHaveBeenCalled();
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(api.appendPracticeIssueEvent).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "添加依据" }));
    fireEvent.click(screen.getByRole("button", { name: "检查原提交" }));
    await screen.findByText(/尚未查到原提交/);
    expect(JSON.parse(storage.values.get(key)).pending.payload).toEqual(original);
    expect(hasPendingWorkspaceEdits(restored.container)).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "用原提交再试" }));
    await waitFor(() => expect(api.appendPracticeIssueEvent).toHaveBeenCalledTimes(2));
    expect(api.appendPracticeIssueEvent.mock.calls[1][4]).toEqual(original);
    await screen.findByText("已保存本人核对记录；成绩和复习资格保持原值。");
    expect(hasPendingWorkspaceEdits(restored.container)).toBe(false);
    expect(hasUnsavedWorkspaceEdits(restored.container)).toBe(false);
    expect(JSON.parse(storage.values.get(key)).pending).toBeNull();
    expect(api.createPracticeIssue).not.toHaveBeenCalled();
    expect(api.generateVideoPractice).not.toHaveBeenCalled();
    expect(api.submitPracticeAttempt).not.toHaveBeenCalled();
    expect(issueProps.attempt.score).toBe(5);
  });

  it("keeps a failed draft readback guarded until an explicit save is reliably read back", async () => {
    const { api, storage, entry } = fixture();
    const write = storage.setItem.getMockImplementation();
    const mounted = render(<WorkspacePracticeView {...entry} />);
    fireEvent.click(await screen.findByRole("button", { name: "添加依据" }));
    storage.setItem.mockImplementation(() => {});
    fireEvent.change(screen.getByRole("textbox", { name: "第 2 题的核对理由" }), { target: { value: "尚未可靠写入本地的原文依据。" } });
    expect(hasUnsavedWorkspaceEdits(mounted.container)).toBe(true);
    expect(screen.getByRole("textbox", { name: "第 2 题的核对理由" })).toHaveValue("尚未可靠写入本地的原文依据。");
    storage.setItem.mockImplementation(write);
    fireEvent.click(screen.getByRole("button", { name: "重试保存理由草稿" }));
    expect(hasUnsavedWorkspaceEdits(mounted.container)).toBe(false);
    expect(api.appendPracticeIssueEvent).not.toHaveBeenCalled();
  });

  it("separately guards ordinary answer drafts by successful storage readback, never by text emptiness", async () => {
    const { api, storage, entry, practiceSet } = fixture();
    api.loadVideoPractice.mockResolvedValue({ scope: OWNER, sets: [practiceSet] });
    api.loadPracticeSet.mockResolvedValue({ ...practiceSet, attempts: [] });
    const mounted = render(<WorkspacePracticeView seriesId={entry.seriesId} selectedVideo={entry.selectedVideo} />);
    const answer = await screen.findByRole("textbox", { name: "第 2 题的回答" });
    const write = storage.setItem.getMockImplementation();
    storage.setItem.mockImplementation(() => {});
    fireEvent.change(answer, { target: { value: "未可靠保存的普通回答。" } });
    expect(hasUnsavedWorkspaceEdits(mounted.container)).toBe(true);
    fireEvent.change(answer, { target: { value: "" } });
    expect(hasUnsavedWorkspaceEdits(mounted.container)).toBe(true);
    storage.setItem.mockImplementation(write);
    fireEvent.click(screen.getByRole("button", { name: "重试保存作答草稿" }));
    expect(hasUnsavedWorkspaceEdits(mounted.container)).toBe(false);
    expect(api.submitPracticeAttempt).not.toHaveBeenCalled();
  });

  it("does not claim, read or migrate an old unowned ordinary practice key", async () => {
    const { api, storage, practiceSet, hookProps } = fixture();
    const legacyKey = `vsummary.practice.draft:series:video:${SET_ID}`;
    const legacy = JSON.stringify({ [QUESTION_ID]: "旧的无主草稿，不得归给当前账号。" });
    storage.values.set(legacyKey, legacy);
    api.loadVideoPractice.mockResolvedValue({ scope: OWNER, sets: [practiceSet] });
    api.loadPracticeSet.mockResolvedValue({ ...practiceSet, attempts: [] });
    const { result } = renderHook(() => useVideoPractice({ ...hookProps, strictEntry: false }));
    await waitFor(() => expect(result.current.selectedSet).not.toBeNull());
    expect(result.current.answers).toEqual({});
    expect(storage.getItem.mock.calls.some(([key]) => key === legacyKey)).toBe(false);
    act(() => result.current.updateAnswer(QUESTION_ID, "当前账号的新草稿。"));
    const keys = getVideoPracticeStorageKeys(api, OWNER, "series", "video");
    expect(JSON.parse(storage.values.get(keys.draft(SET_ID)))[QUESTION_ID]).toBe("当前账号的新草稿。");
    expect(storage.values.get(legacyKey)).toBe(legacy);
  });
});

describe("nested issue navigation checkpoints", () => {
  it.each([
    { mode: "failed-readback", entry: "换一组题" },
    { mode: "unknown-submit", entry: "换一组题" },
  ])("protects a $mode issue through $entry and preserves its open editor after returning", async ({ mode, entry }) => {
    const { api, storage, issue } = normalFixture();
    const mounted = render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    const article = await screen.findByRole("article", { name: "第 2 题反馈 · 简答题" });
    fireEvent.click(screen.getByRole("button", { name: "有疑问 · 第 2 题" }));
    const panel = screen.getByRole("region", { name: "第 2 题本人核对记录" });
    const reason = within(panel).getByRole("textbox", { name: "第 2 题的核对理由" });
    const originalReason = "换题前必须保留的核对理由与原文依据。";
    const write = storage.setItem.getMockImplementation();
    if (mode === "failed-readback") storage.setItem.mockImplementation(() => {});
    fireEvent.change(reason, { target: { value: originalReason } });
    let original;
    if (mode === "unknown-submit") {
      api.createPracticeIssue.mockRejectedValueOnce(new Error("lost response"));
      fireEvent.click(within(panel).getByRole("button", { name: "保存本人核对记录" }));
      await within(panel).findByRole("button", { name: "检查原提交" });
      original = structuredClone(api.createPracticeIssue.mock.calls[0][3]);
    }
    const openSettings = () => {
      fireEvent.click(screen.getByRole("button", { name: entry, exact: true }));
    };

    expect(hasUnsavedWorkspaceEdits(mounted.container)).toBe(true);
    expect(hasPendingWorkspaceEdits(mounted.container)).toBe(mode === "unknown-submit");
    openSettings();
    expect(screen.getByRole("heading", { name: "练习回顾" })).toBeVisible();
    expect(screen.queryByRole("heading", { name: "创建新练习" })).not.toBeInTheDocument();
    expect(article).toBeVisible();
    expect(screen.getByRole("region", { name: "第 2 题本人核对记录" })).toBe(panel);
    expect(within(panel).getByRole("textbox", { name: "第 2 题的核对理由" })).toBe(reason);
    expect(reason).toBeVisible();
    expect(reason).toHaveValue(originalReason);
    expect(hasUnsavedWorkspaceEdits(mounted.container)).toBe(true);
    expect(hasPendingWorkspaceEdits(mounted.container)).toBe(mode === "unknown-submit");
    expect(screen.getByText(mode === "unknown-submit" ? /有一笔原提交尚待核对/ : /作答或核对理由尚未可靠保存/)).toBeVisible();
    expect(api.generateVideoPractice).not.toHaveBeenCalled();
    expect(api.submitPracticeAttempt).not.toHaveBeenCalled();
    expect(api.lookupPracticeIssueRequest).not.toHaveBeenCalled();

    if (mode === "failed-readback") {
      storage.setItem.mockImplementation(write);
      fireEvent.click(within(panel).getByRole("button", { name: "重试保存理由草稿" }));
    } else {
      const key = practiceIssueStorageKey(getPracticeIssueApiIdentity(api), { scope: OWNER, series_id: "series", video_id: "video",
        set_id: SET_ID, question_id: QUESTION_ID, attempt_id: ATTEMPT_ID, source_version: 3 });
      expect(JSON.parse(storage.values.get(key)).pending.payload).toEqual(original);
      api.lookupPracticeIssueRequest.mockResolvedValue({ scope: OWNER, issue: { ...issue, reason: original.reason,
        events: [{ ...issue.events[0], reason: original.reason }] }, receipt: { request_id: original.request_id, operation: "create", version: 1 } });
      fireEvent.click(within(panel).getByRole("button", { name: "检查原提交" }));
      await within(panel).findByText("已保存本人核对记录；成绩和复习资格保持原值。");
      expect(api.lookupPracticeIssueRequest.mock.calls[0][3]).toBe(original.request_id);
      expect(api.createPracticeIssue).toHaveBeenCalledTimes(1);
      expect(JSON.parse(storage.values.get(key)).pending).toBeNull();
      fireEvent.change(within(panel).getByRole("textbox", { name: "第 2 题的核对理由" }),
        { target: { value: "确认原提交后继续补充的依据，也应保留。" } });
    }
    expect(hasUnsavedWorkspaceEdits(mounted.container)).toBe(false);
    expect(hasPendingWorkspaceEdits(mounted.container)).toBe(false);
    const recoveredReason = within(panel).getByRole("textbox", { name: "第 2 题的核对理由" });
    const recoveredValue = recoveredReason.value;
    const issueReads = api.loadPracticeIssues.mock.calls.length;
    openSettings();
    await screen.findByRole("heading", { name: "创建新练习" });
    expect(panel).toBeInTheDocument();
    expect(panel).not.toBeVisible();
    expect(recoveredReason).toBeInTheDocument();
    expect(recoveredReason).not.toBeVisible();
    expect(recoveredReason).toHaveValue(recoveredValue);
    fireEvent.click(screen.getByRole("button", { name: "返回练习回顾" }));
    await waitFor(() => expect(panel).toBeVisible());
    expect(screen.getByRole("region", { name: "第 2 题本人核对记录" })).toBe(panel);
    expect(screen.getByRole("button", { name: "有疑问 · 第 2 题" })).toHaveAttribute("aria-expanded", "true");
    expect(within(panel).getByRole("textbox", { name: "第 2 题的核对理由" })).toBe(recoveredReason);
    expect(recoveredReason).toHaveValue(recoveredValue);
    expect(api.loadPracticeIssues).toHaveBeenCalledTimes(issueReads);
    if (mode === "unknown-submit") expect(panel).toHaveTextContent(originalReason);
    expect(api.createPracticeIssue).toHaveBeenCalledTimes(mode === "unknown-submit" ? 1 : 0);
    expect(api.appendPracticeIssueEvent).not.toHaveBeenCalled();
    expect(api.generateVideoPractice).not.toHaveBeenCalled();
    expect(api.submitPracticeAttempt).not.toHaveBeenCalled();
  });

  it.each(["failed-readback", "unknown-submit"])("keeps a %s nested issue mounted and guarded while a wrong-owner index hides the practice", async (mode) => {
    const { api, storage, issue } = normalFixture();
    const mounted = render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    const article = await screen.findByRole("article", { name: "第 2 题反馈 · 简答题" });
    const refreshRead = deferred();
    api.loadVideoPractice.mockReturnValueOnce(refreshRead.promise);
    expect(screen.getByRole("combobox", { name: "选择练习记录" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "刷新练习记录" }));
    await waitFor(() => expect(api.loadVideoPractice).toHaveBeenCalledTimes(2));
    fireEvent.click(screen.getByRole("button", { name: "有疑问 · 第 2 题" }));
    const reason = screen.getByRole("textbox", { name: "第 2 题的核对理由" });
    const write = storage.setItem.getMockImplementation();
    if (mode === "failed-readback") storage.setItem.mockImplementation(() => {});
    fireEvent.change(reason, { target: { value: "接口账号待确认时必须保留的原理由。" } });
    let original;
    if (mode === "unknown-submit") {
      api.createPracticeIssue.mockRejectedValueOnce(new Error("lost response"));
      fireEvent.click(screen.getByRole("button", { name: "保存本人核对记录" }));
      await screen.findByRole("button", { name: "检查原提交" });
      original = structuredClone(api.createPracticeIssue.mock.calls[0][3]);
    }
    await act(async () => { refreshRead.resolve({ scope: OTHER_OWNER, sets: [{ id: "foreign-set" }], active_job_id: "foreign-job" }); });
    expect(screen.getByRole("alert", { name: "原练习的账号关联待核对" })).toBeVisible();
    expect(article).not.toBeVisible();
    expect(reason).toBeInTheDocument();
    expect(reason).not.toBeVisible();
    expect(reason).toHaveValue("接口账号待确认时必须保留的原理由。");
    expect(hasUnsavedWorkspaceEdits(mounted.container)).toBe(true);
    expect(hasPendingWorkspaceEdits(mounted.container)).toBe(mode === "unknown-submit");
    fireEvent.change(reason, { target: { value: "隐藏页面的迟到事件不得覆盖原理由" } });
    expect(reason).toHaveValue("接口账号待确认时必须保留的原理由。");
    expect(api.loadJob).not.toHaveBeenCalled();
    expect(api.generateVideoPractice).not.toHaveBeenCalled();
    expect(api.submitPracticeAttempt).not.toHaveBeenCalled();
    if (mode === "failed-readback") {
      storage.setItem.mockImplementation(write);
      fireEvent.click(screen.getByRole("button", { name: "重试保存原草稿（仅本地）" }));
      expect(hasUnsavedWorkspaceEdits(mounted.container)).toBe(false);
    } else {
      const hiddenCheck = screen.getByRole("button", { name: "检查原提交", hidden: true });
      fireEvent.click(hiddenCheck);
      expect(api.lookupPracticeIssueRequest).not.toHaveBeenCalled();
      expect(api.createPracticeIssue).toHaveBeenCalledTimes(1);
    }
    fireEvent.click(screen.getByRole("button", { name: "只读核对账号与原练习" }));
    await waitFor(() => expect(article).toBeVisible());
    expect(screen.getByRole("textbox", { name: "第 2 题的核对理由" })).toBe(reason);
    expect(reason).toHaveValue("接口账号待确认时必须保留的原理由。");
    expect(api.loadPracticeSet).toHaveBeenLastCalledWith("series", "video", SET_ID);
    expect(api.loadPracticeAttempt).toHaveBeenLastCalledWith("series", "video", SET_ID, ATTEMPT_ID);
    if (mode === "unknown-submit") {
      expect(hasPendingWorkspaceEdits(mounted.container)).toBe(true);
      api.lookupPracticeIssueRequest.mockResolvedValue({ scope: OWNER, issue: { ...issue, reason: original.reason,
        events: [{ ...issue.events[0], reason: original.reason }] }, receipt: { request_id: original.request_id, operation: "create", version: 1 } });
      fireEvent.click(screen.getByRole("button", { name: "检查原提交" }));
      await screen.findByText("已保存本人核对记录；成绩和复习资格保持原值。");
      expect(hasPendingWorkspaceEdits(mounted.container)).toBe(false);
      expect(api.createPracticeIssue).toHaveBeenCalledTimes(1);
    }
  });

  it.each(["failed-readback", "unknown-submit"])("preserves a %s issue through set, attempt, refresh, filter, practice-again and deletion actions", async (mode) => {
    const { api, storage, issue } = normalFixture();
    const mounted = render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    await screen.findByRole("article", { name: "第 2 题反馈 · 简答题" });
    fireEvent.click(screen.getByRole("button", { name: "有疑问 · 第 2 题" }));
    const reason = screen.getByRole("textbox", { name: "第 2 题的核对理由" });
    const write = storage.setItem.getMockImplementation();
    if (mode === "failed-readback") storage.setItem.mockImplementation(() => {});
    fireEvent.change(reason, { target: { value: "必须保留的核对理由，原题条件还不完整。" } });
    if (mode === "unknown-submit") {
      api.createPracticeIssue.mockRejectedValueOnce(new Error("lost response"));
      fireEvent.click(screen.getByRole("button", { name: "保存本人核对记录" }));
      await screen.findByRole("button", { name: "检查原提交" });
    }
    expect(hasUnsavedWorkspaceEdits(mounted.container)).toBe(true);
    const setReads = api.loadPracticeSet.mock.calls.length;
    const attemptReads = api.loadPracticeAttempt.mock.calls.length;
    const listReads = api.loadVideoPractice.mock.calls.length;
    expect(screen.getByRole("combobox", { name: "选择练习记录" })).toBeVisible();
    fireEvent.change(screen.getByRole("combobox", { name: "选择练习记录" }), { target: { value: "10000000-0000-4000-8000-000000000002" } });
    fireEvent.click(screen.getByRole("button", { name: "刷新练习记录" }));
    fireEvent.click(screen.getByRole("button", { name: "作答记录 · 2" }));
    fireEvent.change(screen.getByRole("combobox", { name: "选择作答记录" }), { target: { value: ACTIVE_ATTEMPT_ID } });
    fireEvent.click(screen.getByRole("button", { name: /本次要点完整\s*1/ }));
    fireEvent.click(screen.getByRole("button", { name: "再答一次", exact: true }));
    fireEvent.click(screen.getByRole("button", { name: "删除这组练习" }));
    expect(api.loadPracticeSet).toHaveBeenCalledTimes(setReads);
    expect(api.loadPracticeAttempt).toHaveBeenCalledTimes(attemptReads);
    expect(api.loadVideoPractice).toHaveBeenCalledTimes(listReads);
    expect(api.deletePracticeSet).not.toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(reason).toHaveValue("必须保留的核对理由，原题条件还不完整。");
    expect(screen.getByRole("article", { name: "第 2 题反馈 · 简答题" })).toBeVisible();
    if (mode === "failed-readback") {
      storage.setItem.mockImplementation(write);
      fireEvent.click(screen.getByRole("button", { name: "重试保存理由草稿" }));
    } else {
      const payload = api.createPracticeIssue.mock.calls[0][3];
      api.lookupPracticeIssueRequest.mockResolvedValue({ scope: OWNER, issue: { ...issue, reason: payload.reason,
        events: [{ ...issue.events[0], reason: payload.reason }] }, receipt: { request_id: payload.request_id, operation: "create", version: 1 } });
      fireEvent.click(screen.getByRole("button", { name: "检查原提交" }));
      await screen.findByText("已保存本人核对记录；成绩和复习资格保持原值。");
      expect(api.createPracticeIssue).toHaveBeenCalledTimes(1);
    }
    expect(hasUnsavedWorkspaceEdits(mounted.container)).toBe(false);
    fireEvent.click(screen.getByRole("button", { name: /本次要点完整\s*1/ }));
    expect(screen.queryByRole("article", { name: "第 2 题反馈 · 简答题" })).not.toBeInTheDocument();
    expect(api.submitPracticeAttempt).not.toHaveBeenCalled();
    expect(api.generateVideoPractice).not.toHaveBeenCalled();
  });

  it.each(["known-durable", "unknown", "failed-job-readback"])("uses a truthful departure checkpoint for a %s generation", async (mode) => {
    const { api, storage, hookProps } = fixture();
    const write = storage.setItem.getMockImplementation();
    api.loadVideoPractice.mockResolvedValue({ scope: OWNER, sets: [] });
    if (mode === "unknown") api.generateVideoPractice.mockRejectedValue(new Error("lost response"));
    else api.generateVideoPractice.mockImplementation(async () => {
      if (mode === "failed-job-readback") storage.setItem.mockImplementation(() => {});
      return { job_id: "known-original-job" };
    });
    api.loadJob.mockResolvedValue({ status: "running" });
    api.subscribeDurableJobProgress.mockReturnValue(() => {});
    const { result } = renderHook(() => useVideoPractice({ ...hookProps, strictEntry: false }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    await act(async () => { await result.current.generate({ question_count: 5 }); });
    expect(result.current.navigationPending).toBe(mode !== "known-durable");
    expect(api.generateVideoPractice).toHaveBeenCalledTimes(1);
    const keys = getVideoPracticeStorageKeys(api, OWNER, "series", "video");
    const pending = JSON.parse(storage.values.get(keys.pending));
    expect(pending.payload.request_id).toBe(api.generateVideoPractice.mock.calls[0][2].request_id);
    if (mode === "known-durable") expect(pending.id).toBe("known-original-job");
    else expect(pending.phase).toBe("uncertain");
    if (mode === "failed-job-readback") {
      storage.setItem.mockImplementation(write);
      act(() => { expect(result.current.recheckOperationStorage()).toBe(true); });
      expect(result.current.navigationPending).toBe(false);
      expect(JSON.parse(storage.values.get(keys.pending))).toMatchObject({ id: "known-original-job", payload: pending.payload });
      expect(api.generateVideoPractice).toHaveBeenCalledTimes(1);
    }
  });

  it("can recheck initially unreadable storage without bypassing or permanently trapping its own pending marker", async () => {
    const { api, storage } = fixture();
    const read = storage.getItem.getMockImplementation();
    api.loadVideoPractice.mockResolvedValue({ scope: OWNER, sets: [] });
    storage.getItem.mockImplementation(() => { throw new Error("storage permission unavailable"); });
    const mounted = render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    const recheck = await screen.findByRole("button", { name: "重新核对本地恢复记录" });
    await waitFor(() => expect(recheck).toBeEnabled());
    expect(hasPendingWorkspaceEdits(mounted.container)).toBe(true);
    const reads = api.loadVideoPractice.mock.calls.length;
    storage.getItem.mockImplementation(read);
    fireEvent.click(recheck);
    expect(hasPendingWorkspaceEdits(mounted.container)).toBe(false);
    expect(screen.getByRole("button", { name: "生成练习题" })).toBeEnabled();
    expect(api.loadVideoPractice).toHaveBeenCalledTimes(reads);
    expect(storage.setItem).not.toHaveBeenCalled();
    expect(api.generateVideoPractice).not.toHaveBeenCalled();
    expect(api.submitPracticeAttempt).not.toHaveBeenCalled();
  });

  it("finds only matching-scope portal markers without globally blocking another workspace", () => {
    const portal = document.createElement("div");
    document.body.appendChild(portal);
    function PortalCheckpoint() {
      const guard = useWorkspaceNavigationGuard(false, { pending: true });
      return createPortal(<section {...guard} />, portal);
    }
    const mounted = render(<WorkspaceNavigationScope value="workspace-a"><main data-workspace-navigation-scope="workspace-a" /><PortalCheckpoint /></WorkspaceNavigationScope>);
    const root = mounted.container.querySelector("main");
    expect(hasPendingWorkspaceEdits(root)).toBe(true);
    expect(hasUnsavedWorkspaceEdits(root)).toBe(true);
    const other = document.createElement("main");
    other.dataset.workspaceNavigationScope = "workspace-b";
    mounted.container.appendChild(other);
    expect(hasPendingWorkspaceEdits(other)).toBe(false);
    expect(hasUnsavedWorkspaceEdits(other)).toBe(false);
    mounted.unmount();
    portal.remove();
  });
});
