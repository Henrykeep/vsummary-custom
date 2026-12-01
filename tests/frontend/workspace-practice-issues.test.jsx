import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createPracticeIssueApi } from "@workspace/workspace/model/practiceIssueApi";
import { createWorkspaceApi } from "@workspace/workspace/model/workspaceApi";
import { getPracticeIssueContext, normalizePracticeIssue, normalizePracticeIssueEnvelope, normalizePracticeIssueRequest,
  normalizePracticeIssueScope, normalizePracticeIssuesPage, practiceIssueQuery, practiceIssueStorageKey } from "@workspace/workspace/model/practiceIssues";
import { usePracticeIssues } from "@workspace/workspace/model/usePracticeIssues";
import { useVideoPractice } from "@workspace/workspace/model/useVideoPractice";
import { PracticeIssuePanel } from "@workspace/workspace/ui/views/PracticeIssuePanel";
import { WorkspacePracticeView } from "@workspace/workspace/ui/views/WorkspacePracticeView";

const runtime = vi.hoisted(() => ({ api: {}, host: {}, readerPreferences: {} }));
vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => runtime }));
vi.mock("@workspace/workspace/model/useVideoPractice", () => ({ useVideoPractice: vi.fn() }));
vi.mock("@workspace/workspace/ui/shared/WorkspaceMarkdownMessage", () => ({ WorkspaceMarkdownMessage: ({ content }) => <span>{content}</span> }));

const SET_ID = "10000000-0000-4000-8000-000000000001";
const QUESTION_ID = "20000000-0000-4000-8000-000000000001";
const ATTEMPT_ID = "30000000-0000-4000-8000-000000000001";
const ISSUE_ID = "40000000-0000-4000-8000-000000000001";
const REQUEST_ID = "50000000-0000-4000-8000-000000000001";
const CREATED_AT = "2026-11-22T09:00:00+00:00";

function makeStorage() {
  const values = new Map();
  return { values, getItem: vi.fn((key) => values.get(key) ?? null), setItem: vi.fn((key, value) => values.set(key, value)),
    removeItem: vi.fn((key) => values.delete(key)) };
}

function fixture({ answered = true, status = "succeeded", historical = false } = {}) {
  const owner = { workspace_id: "workspace", actor_id: "student" };
  const question = { id: QUESTION_ID, type: "short_answer", prompt: "给定普通整数列表，解释求和的适用条件。", max_score: 5, learning_objective: "核对输入条件" };
  const result = { question_id: QUESTION_ID, answer: "只对普通整数列表进行求和。", score: historical ? null : 2, max_score: 5,
    feedback: "原评阅意见，仍可回看课程核对。", reference_answer: "REFERENCE_ANSWER_PRIVATE_TAIL", needs_review: historical,
    assessment_status: historical ? "needs_review" : "graded", rubric_scores: [{ rubric_id: "point-1", description: "解释条件", earned_points: 2, max_points: 5 }] };
  const attempt = answered ? { id: ATTEMPT_ID, attempt_id: ATTEMPT_ID, set_id: SET_ID, scope: owner, status,
    needs_review: historical, stale: historical, grading_version: "practice-grounded-v4", answers: [result] } : null;
  const practiceSet = { id: SET_ID, scope: owner, status: "succeeded", title: "已保存练习", source_version: 3, stale: historical,
    questions: [question], attempts: answered ? [{ id: ATTEMPT_ID, status }] : [] };
  return { owner, seriesId: "series", videoId: "video", practiceSet, question, attempt, result };
}

function makeIssue(props, { target = "question", reason = "我想核对这道题的条件。", referenceVisible = props.attempt?.status === "succeeded" && Boolean(props.attempt?.answers[0]?.answer.trim()), id = ISSUE_ID } = {}) {
  const question = referenceVisible ? { ...props.question, reference_answer: props.result.reference_answer,
    rubric: [{ id: "point-1", points: 5, description: "解释输入条件" }], sources: [{ segment_id: "segment-1", quote: "课程原始依据。" }] } : { ...props.question };
  return { id, set_id: SET_ID, series_id: props.seriesId, video_id: props.videoId, question_id: props.question.id,
    attempt_id: props.attempt?.id ?? null, source_version: props.practiceSet.source_version, target, state: "pending", version: 1,
    reason, created_at: CREATED_AT, updated_at: CREATED_AT, resolution_authority: "self", reference_visible: referenceVisible,
    snapshot: { schema_version: 1, captured_at: CREATED_AT, reference_visible: referenceVisible,
      practice: { id: SET_ID, title: props.practiceSet.title, source_version: props.practiceSet.source_version }, question,
      source_snapshot: referenceVisible ? { series_id: props.seriesId, video_id: props.videoId, source_version: props.practiceSet.source_version,
        content_version: 3, segments: [{ id: "segment-1", text: "课程原始依据。" }] } : null,
      attempt: props.attempt ? { id: ATTEMPT_ID, status: props.attempt.status, answer: props.attempt.answers[0].answer,
        result: referenceVisible ? structuredClone(props.attempt.answers[0]) : null, grading_version: props.attempt.grading_version } : null },
    events: [{ id: "60000000-0000-4000-8000-000000000001", version: 1, action: "report", state: "pending", reason,
      actor_id: props.owner.actor_id, created_at: CREATED_AT }] };
}

function appendEvent(issue, action, reason) {
  const version = issue.version + 1;
  const state = action === "confirm" ? "confirmed" : action === "dismiss" ? "dismissed" : action === "reopen" ? "pending" : issue.state;
  const createdAt = `2026-11-22T09:${String(version).padStart(2, "0")}:00+00:00`;
  return { ...issue, version, state, updated_at: createdAt, events: [...issue.events,
    { id: `60000000-0000-4000-8000-${String(version).padStart(12, "0")}`, version, action, state, reason,
      actor_id: issue.events[0].actor_id, created_at: createdAt }] };
}

function summary(issue) {
  const { snapshot, events, ...value } = issue;
  return value;
}

function setup(options = {}) {
  const props = fixture(options);
  const storage = makeStorage();
  let saved = makeIssue(props);
  const api = { resourceUrl: (path) => `http://workspace.test${path}`,
    loadPracticeIssues: vi.fn().mockResolvedValue({ scope: props.owner, items: [], total: 0, offset: 0, limit: 20, has_more: false }),
    loadPracticeIssue: vi.fn().mockImplementation(async () => ({ scope: props.owner, issue: saved })),
    createPracticeIssue: vi.fn().mockImplementation(async (seriesId, videoId, setId, payload) => {
      saved = makeIssue(props, { target: payload.target, reason: payload.reason });
      return { scope: props.owner, issue: saved, receipt: { request_id: payload.request_id, operation: "create", version: 1 } };
    }),
    appendPracticeIssueEvent: vi.fn().mockImplementation(async (seriesId, videoId, setId, issueId, payload) => {
      saved = appendEvent(saved, payload.action, payload.reason);
      return { scope: props.owner, issue: saved, receipt: { request_id: payload.request_id, operation: payload.action, version: saved.version } };
    }),
    lookupPracticeIssueRequest: vi.fn().mockRejectedValue({ status: 404 }), generateVideoPractice: vi.fn(), submitPracticeAttempt: vi.fn() };
  return { props: { ...props, api, storage }, issue: saved, storage, api };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((onResolve, onReject) => { resolve = onResolve; reject = onReject; });
  return { promise, resolve, reject };
}

async function openHook(result) {
  await act(async () => { result.current.setOpened(true); });
}

function payloadFor(props, values = {}) {
  return { ...practiceIssueQuery(getPracticeIssueContext(props)), request_id: REQUEST_ID, target: "question", reason: "核对题目中的适用条件。", ...values };
}

beforeEach(() => {
  vi.clearAllMocks();
  const { props } = setup();
  runtime.api = props.api;
  runtime.host = { storage: props.storage };
  runtime.readerPreferences = { scope: props.owner };
});

describe("private practice issue contracts", () => {
  it("requires a concrete account and exact set, question, attempt and source binding", () => {
    const props = fixture();
    expect(getPracticeIssueContext(props).targets).toEqual(["question", "reference", "grading"]);
    expect(getPracticeIssueContext({ ...props, owner: null })).toBeNull();
    expect(getPracticeIssueContext({ ...props, owner: { ...props.owner, actor_id: "another" } })).toBeNull();
    expect(getPracticeIssueContext({ ...props, attempt: { ...props.attempt, set_id: QUESTION_ID } })).toBeNull();
    expect(getPracticeIssueContext({ ...props, attempt: { ...props.attempt, source_version: 4 } })).toBeNull();
    expect(getPracticeIssueContext({ ...props, practiceSet: { ...props.practiceSet, questions: [props.question, props.question] } })).toBeNull();
    expect(() => normalizePracticeIssueScope({ workspace_id: " workspace ", actor_id: "student" })).toThrow();
    expect(() => normalizePracticeIssueScope({ ...props.owner, guessed: true })).toThrow();
  });

  it("accepts historical reviewed answers when the earlier attempt listing has an old status", () => {
    const props = fixture({ historical: true });
    props.practiceSet.attempts[0].status = "running";
    expect(getPracticeIssueContext(props).targets).toEqual(["question", "reference", "grading"]);
    expect(normalizePracticeIssue(makeIssue(props), getPracticeIssueContext(props)).snapshot.attempt.result.score).toBeNull();
  });

  it("keeps unanswered, pending and ungraded records restricted to the public question", () => {
    expect(getPracticeIssueContext(fixture({ answered: false })).targets).toEqual(["question"]);
    expect(getPracticeIssueContext(fixture({ status: "running" })).targets).toEqual(["question"]);
    const empty = fixture();
    empty.attempt.answers[0].answer = "   ";
    expect(getPracticeIssueContext(empty).targets).toEqual(["question"]);
    const submitted = fixture();
    submitted.attempt.answers = [{ question_id: QUESTION_ID, answer: "原始提交。" }];
    expect(getPracticeIssueContext(submitted).targets).toEqual(["question"]);
    const legacy = fixture();
    legacy.attempt.answers = [{ question_id: QUESTION_ID, answer: "旧作答。", score: 0 }];
    expect(getPracticeIssueContext(legacy).targets).toEqual(["question", "grading"]);
  });

  it.each(["set_id", "question_id", "attempt_id", "source_version", "target", "state", "version", "resolution_authority"])("rejects an invalid %s rather than guessing a record", (key) => {
    const props = fixture();
    const issue = makeIssue(props);
    issue[key] = key === "source_version" ? "3" : key === "version" ? true : key === "resolution_authority" ? "ai" : "different";
    expect(() => normalizePracticeIssue(issue, getPracticeIssueContext(props))).toThrow();
  });

  it("never accepts hidden reference fields, option explanations or source snapshots", () => {
    const props = fixture({ answered: false });
    const binding = getPracticeIssueContext(props);
    const issue = makeIssue(props);
    expect(normalizePracticeIssue(issue, binding).reference_visible).toBe(false);
    const hidden = structuredClone(issue);
    hidden.snapshot.question.reference_answer = "HIDDEN_REFERENCE";
    expect(() => normalizePracticeIssue(hidden, binding)).toThrow(/尚未显示/);
    const choices = structuredClone(issue);
    choices.snapshot.question.options = [{ id: "A", text: "普通选项", explanation: "HIDDEN_EXPLANATION" }];
    expect(() => normalizePracticeIssue(choices, binding)).toThrow();
    const source = structuredClone(issue);
    source.snapshot.source_snapshot = { text: "HIDDEN_SOURCE" };
    expect(() => normalizePracticeIssue(source, binding)).toThrow();
    const forged = makeIssue(fixture());
    forged.attempt_id = null;
    expect(() => normalizePracticeIssue(forged, binding)).toThrow();
  });

  it("preserves full original text and does not convert a private confirmation into a grade", () => {
    const props = fixture();
    props.attempt.answers[0].answer = `${"完整原作答。".repeat(4000)}ANSWER_END`;
    const issue = makeIssue(props, { reason: `${"理".repeat(5995)}理由末尾。` });
    issue.snapshot.source_snapshot.segments[0].text = `${"来源全文。".repeat(6000)}SOURCE_END`;
    const confirmed = appendEvent(issue, "confirm", "本人已对照课程，确认疑问成立。");
    const normalized = normalizePracticeIssue(confirmed, getPracticeIssueContext(props));
    expect(normalized.reason).toBe(issue.reason);
    expect(normalized.snapshot.attempt.answer).toContain("ANSWER_END");
    expect(normalized.snapshot.source_snapshot.segments[0].text).toContain("SOURCE_END");
    expect(normalized.snapshot.attempt.result.score).toBe(2);
    expect(normalized).not.toHaveProperty("corrected_score");
    expect(normalized.state).toBe("confirmed");
  });

  it.each([{ score: -1, max_score: 5 }, { score: 6, max_score: 5 }, { score: 2, max_score: 4 },
    { score: 2, max_score: 0 }, { score: 2, max_score: -1 }, { score: 5, max_score: 4 }])("preserves raw business grade anomalies without changing the binding: %j", (raw) => {
    const props = fixture();
    Object.assign(props.result, raw);
    const issue = makeIssue(props);
    const normalized = normalizePracticeIssue(issue, getPracticeIssueContext(props));
    expect(normalized.snapshot.attempt.result).toEqual(issue.snapshot.attempt.result);
    expect(normalized.snapshot.attempt.result.score).toBe(raw.score);
    expect(normalized.snapshot.attempt.result.max_score).toBe(raw.max_score);
    expect(normalized.snapshot.question.max_score).toBe(5);
    expect(normalized.question_id).toBe(QUESTION_ID);
    expect(normalized).not.toHaveProperty("corrected_score");
  });

  it.each(["score", "max_score"])("rejects malformed or non-finite raw %s values rather than inventing a grade", (field) => {
    const props = fixture();
    for (const value of ["2", true, NaN, Infinity, -Infinity]) {
      const issue = makeIssue(props);
      issue.snapshot.attempt.result[field] = value;
      expect(() => normalizePracticeIssue(issue, getPracticeIssueContext(props))).toThrow();
    }
    for (const value of [null, undefined]) {
      const issue = makeIssue(props);
      issue.snapshot.attempt.result[field] = value;
      if (value === undefined) delete issue.snapshot.attempt.result[field];
      expect(normalizePracticeIssue(issue, getPracticeIssueContext(props)).snapshot.attempt.result[field]).toBe(value);
    }
  });

  it.each(["missing", "series_id", "video_id", "source_version", "segments"])("rejects %s source evidence for a visible saved reference", (field) => {
    const props = fixture();
    const issue = makeIssue(props);
    if (field === "missing") issue.snapshot.source_snapshot = null;
    else issue.snapshot.source_snapshot[field] = field === "source_version" ? 4 : field === "segments" ? [] : "another";
    expect(() => normalizePracticeIssue(issue, getPracticeIssueContext(props))).toThrow(/核对依据不完整/);
  });

  it("requires the captured time to identify the original creation and rejects unknown grading methods", () => {
    const props = fixture();
    const issue = makeIssue(props);
    issue.snapshot.captured_at = "2026-11-22T09:01:00+00:00";
    expect(() => normalizePracticeIssue(issue, getPracticeIssueContext(props))).toThrow();
    issue.snapshot.captured_at = "invalid";
    expect(() => normalizePracticeIssue(issue, getPracticeIssueContext(props))).toThrow();
    props.attempt.answers = [{ question_id: QUESTION_ID, answer: "旧版已提交回答。", grading_method: "unknown_method" }];
    expect(getPracticeIssueContext(props).targets).toEqual(["question"]);
    props.attempt.answers[0].grading_method = "semantic_rubric";
    expect(getPracticeIssueContext(props).targets).toEqual(["question", "grading"]);
  });

  it("validates append-only event order and the private state transitions", () => {
    const props = fixture();
    const issue = appendEvent(appendEvent(appendEvent(makeIssue(props), "dismiss", "目前证据不足，暂不采纳。"), "comment", "补充找到的原文依据。"), "reopen", "新材料需要再次核对。");
    expect(normalizePracticeIssue(issue, getPracticeIssueContext(props)).state).toBe("pending");
    const invalid = appendEvent(appendEvent(makeIssue(props), "confirm", "本人核对后确认。"), "confirm", "不能重复确认已关闭的记录。");
    expect(() => normalizePracticeIssue(invalid, getPracticeIssueContext(props))).toThrow();
    issue.events[2].actor_id = "another-student";
    expect(() => normalizePracticeIssue(issue, getPracticeIssueContext(props))).toThrow();
  });

  it("binds a replay receipt to the original request even when later comments exist", () => {
    const props = fixture();
    const binding = getPracticeIssueContext(props);
    const payload = payloadFor(props);
    const issue = appendEvent(makeIssue(props, { reason: payload.reason }), "comment", "较晚保存的补充依据。");
    const response = { scope: props.owner, issue, receipt: { request_id: REQUEST_ID, operation: "create", version: 1 } };
    expect(normalizePracticeIssueEnvelope(response, binding, payload, "create").issue.version).toBe(2);
    expect(() => normalizePracticeIssueEnvelope(response, binding, { ...payload, reason: "同标识但不同理由。" }, "create")).toThrow();
    expect(() => normalizePracticeIssueEnvelope({ ...response, scope: { ...props.owner, actor_id: "another" } }, binding)).toThrow(/账号或工作区/);
  });

  it("rejects malformed pagination and freezes strict mutation inputs", () => {
    const props = fixture();
    const binding = getPracticeIssueContext(props);
    const page = { scope: props.owner, items: [summary(makeIssue(props))], offset: 0, limit: 20, total: 1, has_more: false };
    expect(normalizePracticeIssuesPage(page, binding).items).toHaveLength(1);
    expect(() => normalizePracticeIssuesPage({ ...page, offset: "0" }, binding)).toThrow();
    expect(() => normalizePracticeIssuesPage({ ...page, limit: 51 }, binding, { offset: 0, limit: 51 })).toThrow();
    expect(() => normalizePracticeIssuesPage({ ...page, items: [page.items[0], page.items[0]], total: 2 }, binding)).toThrow();
    expect(() => normalizePracticeIssueRequest(payloadFor(props, { source_version: true }), binding)).toThrow();
    expect(() => normalizePracticeIssueRequest(payloadFor(props, { target: "auto_fix" }), binding)).toThrow();
  });
});

describe("private practice issue HTTP client", () => {
  it("sends all identity fields on list, detail and lookup GETs", async () => {
    const props = fixture();
    const issue = makeIssue(props);
    const fetchJson = vi.fn().mockResolvedValueOnce({ scope: props.owner, items: [], total: 0, offset: 0, limit: 20, has_more: false })
      .mockResolvedValueOnce({ scope: props.owner, issue }).mockResolvedValueOnce({ scope: props.owner, issue: appendEvent(issue, "comment", "追加原始课程依据。"),
        receipt: { request_id: REQUEST_ID, operation: "comment", version: 2 } });
    const api = createPracticeIssueApi(fetchJson);
    const query = practiceIssueQuery(getPracticeIssueContext(props));
    await api.loadPracticeIssues("series", "video", SET_ID, query);
    await api.loadPracticeIssue("series", "video", SET_ID, ISSUE_ID, query);
    await api.lookupPracticeIssueRequest("series", "video", SET_ID, REQUEST_ID, { ...query, operation: "comment", issue_id: ISSUE_ID });
    for (const [address] of fetchJson.mock.calls) {
      const url = new URL(address, "http://mock.test");
      expect(url.searchParams.get("expected_workspace_id")).toBe("workspace");
      expect(url.searchParams.get("expected_actor_id")).toBe("student");
      expect(url.searchParams.get("question_id")).toBe(QUESTION_ID);
      expect(url.searchParams.get("source_version")).toBe("3");
      expect(url.searchParams.get("attempt_id")).toBe(ATTEMPT_ID);
    }
    expect(fetchJson.mock.calls[2][0]).toContain(`/issues/requests/${REQUEST_ID}`);
    expect(fetchJson.mock.calls[2][0]).toContain(`issue_id=${ISSUE_ID}`);
  });

  it("posts only one strict target or action request and keeps structured version errors", async () => {
    const props = fixture();
    const payload = payloadFor(props);
    const issue = makeIssue(props, { reason: payload.reason });
    const fetchJson = vi.fn().mockResolvedValue({ scope: props.owner, issue, receipt: { request_id: REQUEST_ID, operation: "create", version: 1 } });
    const api = createPracticeIssueApi(fetchJson);
    await api.createPracticeIssue("series", "video", SET_ID, payload);
    expect(JSON.parse(fetchJson.mock.calls[0][1].body)).toEqual(payload);
    expect(fetchJson.mock.calls[0][1].method).toBe("POST");
    await expect(api.createPracticeIssue("series", "video", SET_ID, { ...payload, target: "auto_fix" })).rejects.toThrow();
    expect(fetchJson).toHaveBeenCalledTimes(1);
    const detail = { code: "practice_issue_version_conflict", message: "记录已更新。", current: issue };
    const transport = { fetch: vi.fn().mockResolvedValue({ ok: false, status: 409, json: async () => ({ detail }) }) };
    const workspaceApi = createWorkspaceApi(transport);
    await expect(workspaceApi.appendPracticeIssueEvent("series", "video", SET_ID, ISSUE_ID,
      { ...practiceIssueQuery(getPracticeIssueContext(props)), request_id: REQUEST_ID, expected_version: 1, action: "comment", reason: "新增课程依据。" }))
      .rejects.toMatchObject({ status: 409, code: "practice_issue_version_conflict", detail });
    const event = JSON.parse(transport.fetch.mock.calls[0][1].body);
    expect(event).not.toHaveProperty("target");
  });
});

describe("private practice issue binding and recovery", () => {
  it("does not read until opened and loads full details only when selected", async () => {
    const { props, api, issue } = setup();
    api.loadPracticeIssues.mockResolvedValue({ scope: props.owner, items: [summary(issue)], total: 1, offset: 0, limit: 20, has_more: false });
    const { result } = renderHook(usePracticeIssues, { initialProps: props });
    expect(result.current.opened).toBe(false);
    expect(api.loadPracticeIssues).not.toHaveBeenCalled();
    await openHook(result);
    expect(api.loadPracticeIssues).toHaveBeenCalledTimes(1);
    expect(api.loadPracticeIssue).not.toHaveBeenCalled();
    await act(async () => { await result.current.inspect(ISSUE_ID); });
    expect(result.current.selected.snapshot.attempt.result.reference_answer).toBe("REFERENCE_ANSWER_PRIVATE_TAIL");
    expect(api.createPracticeIssue).not.toHaveBeenCalled();
    expect(api.generateVideoPractice).not.toHaveBeenCalled();
    expect(api.submitPracticeAttempt).not.toHaveBeenCalled();
  });

  it("keeps separate drafts for each question, attempt, source, account and endpoint", async () => {
    const { props } = setup();
    const { result, rerender, unmount } = renderHook(usePracticeIssues, { initialProps: props });
    await openHook(result);
    act(() => { result.current.editDraft({ reason: "A账号原题草稿末尾。" }); });
    const secondQuestion = { ...props.question, id: "20000000-0000-4000-8000-000000000002" };
    rerender({ ...props, question: secondQuestion, practiceSet: { ...props.practiceSet, questions: [secondQuestion] } });
    expect(result.current.opened).toBe(false);
    expect(result.current.draft.reason).toBe("");
    rerender(props);
    expect(result.current.draft.reason).toBe("A账号原题草稿末尾。");
    for (const next of [
      { ...props, attempt: null }, { ...props, practiceSet: { ...props.practiceSet, source_version: 4 } },
      { ...props, api: { ...props.api, resourceUrl: (path) => `http://another.test${path}` } },
      { ...props, owner: { ...props.owner, actor_id: "B" }, practiceSet: { ...props.practiceSet, scope: { ...props.owner, actor_id: "B" } },
        attempt: { ...props.attempt, scope: { ...props.owner, actor_id: "B" } } },
    ]) {
      rerender(next);
      expect(result.current.draft.reason).toBe("");
      rerender(props);
      expect(result.current.draft.reason).toBe("A账号原题草稿末尾。");
    }
    unmount();
    const resumed = renderHook(usePracticeIssues, { initialProps: props });
    expect(resumed.result.current.draft.reason).toBe("A账号原题草稿末尾。");
    expect(resumed.result.current.opened).toBe(false);
  });

  it.each(["api", "storage", "owner", "videoId", "seriesId", "source"])("discards A-to-B-to-A late list data after %s switches", async (key) => {
    const { props, api, issue } = setup();
    const response = deferred();
    api.loadPracticeIssues.mockReturnValue(response.promise);
    const { result, rerender } = renderHook(usePracticeIssues, { initialProps: props });
    act(() => { result.current.setOpened(true); });
    const next = key === "api" ? { ...props, api: { ...api } } : key === "storage" ? { ...props, storage: makeStorage() }
      : key === "owner" ? { ...props, owner: { ...props.owner, actor_id: "another" } }
        : key === "source" ? { ...props, practiceSet: { ...props.practiceSet, source_version: 4 } } : { ...props, [key]: "another" };
    rerender(next);
    expect(result.current.opened).toBe(false);
    expect(result.current.items).toEqual([]);
    rerender(props);
    await act(async () => { response.resolve({ scope: props.owner, items: [summary(issue)], total: 1, offset: 0, limit: 20, has_more: false }); });
    expect(result.current.items).toEqual([]);
    expect(result.current.opened).toBe(false);
  });

  it("hides already loaded private content immediately when the account changes", async () => {
    const { props, api, issue } = setup();
    api.loadPracticeIssues.mockResolvedValue({ scope: props.owner, items: [summary(issue)], total: 1, offset: 0, limit: 20, has_more: false });
    const { result, rerender } = renderHook(usePracticeIssues, { initialProps: props });
    await openHook(result);
    await act(async () => { await result.current.inspect(ISSUE_ID); });
    expect(result.current.selected).not.toBeNull();
    rerender({ ...props, owner: { ...props.owner, actor_id: "another" } });
    expect(result.current.selected).toBeNull();
    expect(result.current.items).toEqual([]);
    expect(result.current.opened).toBe(false);
    expect(result.current.confirmed).toBe(false);
  });

  it("looks up unknown submissions and retries the exact original UUID and payload", async () => {
    const { props, api } = setup({ answered: false });
    api.createPracticeIssue.mockRejectedValueOnce(new TypeError("network interrupted"));
    const { result } = renderHook(usePracticeIssues, { initialProps: props });
    await openHook(result);
    act(() => { result.current.editDraft({ reason: "原提交完整理由。" }); });
    await act(async () => { expect(await result.current.submit()).toBe(false); });
    const pending = structuredClone(result.current.pending);
    expect(pending.phase).toBe("uncertain");
    act(() => { expect(result.current.editDraft({ reason: "不得替换未知原提交。" })).toBe(false); });
    await act(async () => { await result.current.submit(); });
    expect(api.createPracticeIssue).toHaveBeenCalledTimes(1);
    await act(async () => { await result.current.checkPending(); });
    expect(api.lookupPracticeIssueRequest.mock.calls[0][3]).toBe(pending.request_id);
    expect(api.lookupPracticeIssueRequest.mock.calls[0][4]).toMatchObject({ operation: "create", attempt_id: null });
    expect(result.current.notice).toContain("尚未查到原提交");
    await act(async () => { expect(await result.current.retryPending()).toBe(true); });
    expect(api.createPracticeIssue.mock.calls[1][3]).toEqual(api.createPracticeIssue.mock.calls[0][3]);
    expect(result.current.pending).toBeNull();
    expect(result.current.selected.reason).toBe("原提交完整理由。");
    expect(api.generateVideoPractice).not.toHaveBeenCalled();
  });

  it("recovers an accepted unknown request after remount without sending another POST", async () => {
    const { props, api } = setup();
    api.createPracticeIssue.mockRejectedValueOnce(new Error("response lost"));
    const mounted = renderHook(usePracticeIssues, { initialProps: props });
    await openHook(mounted.result);
    act(() => { mounted.result.current.editDraft({ reason: "服务器可能已收到的理由。" }); });
    await act(async () => { await mounted.result.current.submit(); });
    const pending = mounted.result.current.pending;
    mounted.unmount();
    const resumed = renderHook(usePracticeIssues, { initialProps: props });
    expect(resumed.result.current.pending.request_id).toBe(pending.request_id);
    expect(api.lookupPracticeIssueRequest).not.toHaveBeenCalled();
    await openHook(resumed.result);
    api.lookupPracticeIssueRequest.mockResolvedValue({ scope: props.owner, issue: makeIssue(props, { reason: pending.payload.reason }),
      receipt: { request_id: pending.request_id, operation: "create", version: 1 } });
    await act(async () => { expect(await resumed.result.current.checkPending()).toBe(true); });
    expect(resumed.result.current.pending).toBeNull();
    expect(api.createPracticeIssue).toHaveBeenCalledTimes(1);
  });

  it("retains the old pending request and draft when a mutation finishes after navigating away", async () => {
    const { props, api, storage } = setup({ answered: false });
    const response = deferred();
    api.createPracticeIssue.mockReturnValue(response.promise);
    const { result, rerender } = renderHook(usePracticeIssues, { initialProps: props });
    await openHook(result);
    act(() => { result.current.editDraft({ reason: "离开之前的原草稿。" }); });
    let sending;
    act(() => { sending = result.current.submit(); });
    const payload = api.createPracticeIssue.mock.calls[0][3];
    const oldKey = practiceIssueStorageKey("http://workspace.test/api/learning/reader-preferences", getPracticeIssueContext(props));
    rerender({ ...props, owner: { ...props.owner, actor_id: "another" } });
    await act(async () => { response.resolve({ scope: props.owner, issue: makeIssue(props, { reason: payload.reason }),
      receipt: { request_id: payload.request_id, operation: "create", version: 1 } }); expect(await sending).toBe(false); });
    expect(result.current.selected).toBeNull();
    expect(JSON.parse(storage.values.get(oldKey)).pending.request_id).toBe(payload.request_id);
    expect(JSON.parse(storage.values.get(oldKey)).drafts.new.reason).toBe("离开之前的原草稿。");
    rerender(props);
    expect(result.current.pending.request_id).toBe(payload.request_id);
    expect(result.current.selected).toBeNull();
  });

  it("requires durable request storage before POST and keeps the current draft after a storage error", async () => {
    const { props, api, storage } = setup({ answered: false });
    const { result } = renderHook(usePracticeIssues, { initialProps: props });
    await openHook(result);
    storage.setItem.mockImplementation(() => { throw new Error("quota exceeded"); });
    act(() => { result.current.editDraft({ reason: "不能丢失的未保存草稿。" }); });
    await act(async () => { expect(await result.current.submit()).toBe(false); });
    expect(api.createPracticeIssue).not.toHaveBeenCalled();
    expect(result.current.draft.reason).toBe("不能丢失的未保存草稿。");
    expect(result.current.pending).toBeNull();
    expect(result.current.storageError).toContain("可靠保存");
    storage.setItem.mockImplementation((key, value) => storage.values.set(key, value));
    await act(async () => { expect(await result.current.submit()).toBe(true); });
    expect(result.current.selected.reason).toBe("不能丢失的未保存草稿。");
  });

  it("shows version conflicts without silently posting against the latest version", async () => {
    const { props, api, issue } = setup();
    api.loadPracticeIssues.mockResolvedValue({ scope: props.owner, items: [summary(issue)], total: 1, offset: 0, limit: 20, has_more: false });
    const latest = appendEvent(issue, "comment", "另一窗口补充的依据。");
    api.appendPracticeIssueEvent.mockRejectedValueOnce(Object.assign(new Error("记录已更新。"), { status: 409, code: "practice_issue_version_conflict", detail: { current: latest } }));
    const { result } = renderHook(usePracticeIssues, { initialProps: props });
    await openHook(result);
    await act(async () => { await result.current.inspect(ISSUE_ID); });
    act(() => { result.current.editDraft({ action: "confirm", reason: "本人核对后的完整理由。" }); });
    await act(async () => { await result.current.submit(); });
    expect(result.current.pending.phase).toBe("rejected");
    expect(result.current.conflict.version).toBe(2);
    expect(result.current.selected.version).toBe(1);
    expect(api.appendPracticeIssueEvent).toHaveBeenCalledTimes(1);
    await act(async () => { expect(await result.current.retryPending()).toBe(false); });
    act(() => { expect(result.current.continueEditing()).toBe(true); });
    expect(result.current.selected.version).toBe(2);
    expect(result.current.draft.reason).toBe("本人核对后的完整理由。");
    expect(api.appendPracticeIssueEvent).toHaveBeenCalledTimes(1);
  });

  it("appends personal decisions and comments while preserving the original grade and snapshot", async () => {
    const { props, api, issue } = setup();
    api.loadPracticeIssues.mockResolvedValue({ scope: props.owner, items: [summary(issue)], total: 1, offset: 0, limit: 20, has_more: false });
    const { result } = renderHook(usePracticeIssues, { initialProps: props });
    await openHook(result);
    await act(async () => { await result.current.inspect(ISSUE_ID); });
    for (const [action, state] of [["confirm", "confirmed"], ["comment", "confirmed"], ["reopen", "pending"], ["dismiss", "dismissed"]]) {
      act(() => { result.current.editDraft({ action, reason: `本人${action}时补充课程依据。` }); });
      await act(async () => { expect(await result.current.submit()).toBe(true); });
      expect(result.current.selected.state).toBe(state);
      expect(result.current.selected.snapshot).toEqual(issue.snapshot);
      expect(result.current.selected.snapshot.attempt.result.score).toBe(2);
    }
    expect(api.appendPracticeIssueEvent.mock.calls.map((values) => values[4].expected_version)).toEqual([1, 2, 3, 4]);
    expect(api.appendPracticeIssueEvent.mock.calls.every((values) => !Object.hasOwn(values[4], "target"))).toBe(true);
    expect(result.current.selected.events).toHaveLength(5);
    expect(api.generateVideoPractice).not.toHaveBeenCalled();
    expect(api.submitPracticeAttempt).not.toHaveBeenCalled();
  });

  it("stops showing data on a server scope conflict and never replaces the request identity", async () => {
    const { props, api } = setup({ answered: false });
    api.createPracticeIssue.mockRejectedValueOnce(Object.assign(new Error("owner changed"), { status: 409, code: "practice_issue_scope_changed" }));
    const { result } = renderHook(usePracticeIssues, { initialProps: props });
    await openHook(result);
    act(() => { result.current.editDraft({ reason: "账号变化前的完整理由。" }); });
    await act(async () => { await result.current.submit(); });
    expect(result.current.scopeBlocked).toBe(true);
    expect(result.current.opened).toBe(false);
    expect(result.current.items).toEqual([]);
    expect(result.current.selected).toBeNull();
    expect(result.current.draft.reason).toBe("");
    expect(api.createPracticeIssue).toHaveBeenCalledTimes(1);
  });
});

describe("quiet personal issue panels", () => {
  it("keeps the entry folded, hides reference content and exposes only question reports before submission", async () => {
    const { props, api } = setup({ answered: false });
    runtime.api = api;
    runtime.host = { storage: props.storage };
    runtime.readerPreferences = { scope: props.owner };
    render(<PracticeIssuePanel {...props} />);
    const panel = screen.getByRole("region", { name: "第 1 题本人核对记录" });
    const entry = within(panel).getByRole("button", { name: "有疑问 · 第 1 题", expanded: false });
    expect(api.loadPracticeIssues).not.toHaveBeenCalled();
    expect(screen.queryByText("REFERENCE_ANSWER_PRIVATE_TAIL")).not.toBeInTheDocument();
    fireEvent.click(entry);
    await waitFor(() => expect(api.loadPracticeIssues).toHaveBeenCalledTimes(1));
    expect(within(panel).getByText(/不调用 AI，不自动改成绩或复习资格/)).toBeVisible();
    expect(within(panel).getByRole("combobox", { name: "第 1 题的疑问对象" }).options).toHaveLength(1);
    expect(within(panel).getAllByRole("button").filter((button) => button.type === "submit")).toHaveLength(1);
    const reason = within(panel).getByRole("textbox", { name: "第 1 题的核对理由" });
    fireEvent.change(reason, { target: { value: "键盘关闭后保留草稿。" } });
    fireEvent.keyDown(reason, { key: "Escape" });
    expect(entry).toHaveAttribute("aria-expanded", "false");
    expect(entry).toHaveFocus();
  });

  it("reads each saved snapshot on demand and renders the full source, reason and original grade", async () => {
    const { props, api } = setup();
    const reason = `${"逐项核对理由。".repeat(400)}REASON_END`;
    const issue = makeIssue(props, { reason });
    issue.snapshot.source_snapshot.segments[0].text = `${"完整课程原文。".repeat(3000)}SOURCE_END`;
    api.loadPracticeIssues.mockResolvedValue({ scope: props.owner, items: [summary(issue)], total: 1, offset: 0, limit: 20, has_more: false });
    api.loadPracticeIssue.mockResolvedValue({ scope: props.owner, issue });
    runtime.api = api;
    runtime.host = { storage: props.storage };
    render(<PracticeIssuePanel {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "有疑问 · 第 1 题" }));
    fireEvent.click(await screen.findByRole("button", { name: "查看核对记录 1 · 题目表达 · 待核对" }));
    await waitFor(() => expect(screen.getAllByText(reason).some((element) => !element.closest("[hidden]"))).toBe(true));
    expect(api.loadPracticeIssue).toHaveBeenCalledTimes(1);
    expect(screen.queryByText("REFERENCE_ANSWER_PRIVATE_TAIL")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: /查看当时原题、作答与原始成绩/ }));
    expect(screen.getByText(/原始成绩（仅供追溯）：2 \/ 5/)).toBeVisible();
    expect(screen.getByText("REFERENCE_ANSWER_PRIVATE_TAIL")).toBeVisible();
    expect(screen.queryByText(/SOURCE_END/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "完整来源快照" }));
    expect(screen.getByText(/SOURCE_END/)).toBeVisible();
    expect(screen.queryByText("确认得分 5")).not.toBeInTheDocument();
    expect(screen.queryByText("原始评分字段存在不一致，已原样保留供核对；不会作为当前成绩。")).not.toBeInTheDocument();
  });

  it.each([{ score: -1, max_score: 5 }, { score: 6, max_score: 5 }, { score: 2, max_score: 4 },
    { score: 2, max_score: 0 }, { score: 2, max_score: -1 }, { score: 5, max_score: 4 }])("shows a warning while preserving anomalous original grade fields: %j", async (raw) => {
    const { props, api } = setup();
    Object.assign(props.result, raw);
    const issue = makeIssue(props);
    api.loadPracticeIssues.mockResolvedValue({ scope: props.owner, items: [summary(issue)], total: 1, offset: 0, limit: 20, has_more: false });
    api.loadPracticeIssue.mockResolvedValue({ scope: props.owner, issue });
    runtime.api = api;
    runtime.host = { storage: props.storage };
    render(<PracticeIssuePanel {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "有疑问 · 第 1 题" }));
    fireEvent.click(await screen.findByRole("button", { name: "查看核对记录 1 · 题目表达 · 待核对" }));
    fireEvent.click(await screen.findByRole("button", { name: "查看当时原题、作答与原始成绩" }));
    expect(screen.getByText(`原始成绩（仅供追溯）：${raw.score} / ${raw.max_score}。核对状态不会替换当前成绩。`)).toBeVisible();
    expect(screen.getByText("原始评分字段存在不一致，已原样保留供核对；不会作为当前成绩。")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "完整原始批改记录（不作为当前成绩）" }));
    const savedRaw = JSON.parse(screen.getByText((content, element) => element.tagName === "PRE" && content.includes('"question_id"')).textContent);
    expect(savedRaw.score).toBe(raw.score);
    expect(savedRaw.max_score).toBe(raw.max_score);
    expect(api.appendPracticeIssueEvent).not.toHaveBeenCalled();
  });

  it.each(["draft", "failed", "succeeded"])("adds a question entry in the %s practice view without changing the practice CTA", async (mode) => {
    const { props, api } = setup({ answered: mode !== "draft", status: mode === "failed" ? "failed" : "succeeded", historical: mode === "succeeded" });
    runtime.api = api;
    runtime.host = { storage: props.storage };
    useVideoPractice.mockReturnValue({ selectedSet: props.practiceSet, sets: [props.practiceSet], attempt: props.attempt,
      answers: {}, viewMode: mode === "draft" ? "draft" : "history", supportedQuestionTypes: ["short_answer", "single_choice", "multiple_choice"],
      questionTypesSupported: true, hasDraft: false, busy: false, loading: false, refresh: vi.fn(), updateAnswer: vi.fn() });
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    if (mode === "draft") expect(screen.getByRole("button", { name: "提交并查看反馈" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "有疑问 · 第 1 题" }));
    await waitFor(() => expect(api.loadPracticeIssues).toHaveBeenCalledTimes(1));
    expect(screen.getByRole("combobox", { name: "第 1 题的疑问对象" }).options.length).toBe(mode === "succeeded" ? 3 : 1);
    expect(api.generateVideoPractice).not.toHaveBeenCalled();
    expect(api.submitPracticeAttempt).not.toHaveBeenCalled();
  });
});
