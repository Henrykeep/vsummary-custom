import { act, renderHook, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { createReviewApi, normalizeReviewQueue, normalizeReviewSchedule } from "@workspace/workspace/model/reviewApi";
import { useReviewQueue } from "@workspace/workspace/model/useReviewQueue";

const OWNER = { workspace_id: "workspace-1", actor_id: "student-1" };
const OTHER_OWNER = { workspace_id: "workspace-1", actor_id: "student-2" };
const SET_ID = "11111111-1111-4111-8111-111111111111";
const QUESTION_ID = "22222222-2222-4222-8222-222222222222";
const ATTEMPT_A = "33333333-3333-4333-8333-333333333333";
const ATTEMPT_B = "44444444-4444-4444-8444-444444444444";
const ORIGINAL_ATTEMPT = "55555555-5555-4555-8555-555555555555";
const REVIEW_ID = "66666666-6666-4666-8666-666666666666";
const ORIGINAL_DATE = "2026-11-24T01:00:00+00:00";
const NEW_DATE = "2026-11-25T01:00:00+00:00";
const RETENTION_FILTERS = { view: "retention", set_id: SET_ID };
const clone = (value) => JSON.parse(JSON.stringify(value));

function candidate(changes = {}) {
  return { id: null, key: `${SET_ID}:${QUESTION_ID}`, set_id: SET_ID, question_id: QUESTION_ID,
    set_title: "Synthetic transport fixture — not semantic gold", series_id: "course-1", series_title: "合成课程",
    video_id: "lesson-1", video_title: "合成课时", version: null, due_at: null, queued: false, is_due: false,
    purpose: "retention", schedule_active: false, source_version: 1, schedule_source_version: null,
    attempt_id: ATTEMPT_A, origin_attempt_id: null, assessment_status: "consolidated", retention_eligible: true,
    question: { id: QUESTION_ID, prompt: "解释合成情景中的比较步骤。", type: "short_answer", max_score: 10,
      learning_objective: "合成接口字段检查，不代表真实学习判断" }, weak_points: [], citations: [], score: 10, max_score: 10,
    ...changes };
}

function saved(changes = {}) {
  return candidate({ id: REVIEW_ID, version: 3, due_at: ORIGINAL_DATE, queued: true,
    origin_attempt_id: ATTEMPT_A, schedule_source_version: 1, schedule_active: true, ...changes });
}

function receipt(item, owner = OWNER) {
  return { scope: clone(owner), id: item.id, set_id: item.set_id, question_id: item.question_id,
    version: item.version, due_at: item.due_at, purpose: item.purpose, origin_attempt_id: item.origin_attempt_id,
    source_version: item.schedule_source_version, schedule_active: item.schedule_active };
}

function queueResponse(items, owner = OWNER) {
  return { scope: clone(owner), items: clone(items), courses: [{ id: "course-1", title: "合成课程" }],
    total: items.length, has_more: false, offset: 0, limit: 20 };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((complete, fail) => { resolve = complete; reject = fail; });
  return { promise, resolve, reject };
}

function apiHarness(initialItems = [candidate()]) {
  let items = clone(initialItems);
  let owner = clone(OWNER);
  const api = {
    loadReviewQueue: vi.fn(async (filters = {}) => {
      const selected = items.filter((item) => (!filters.set_id || item.set_id === filters.set_id)
        && (!filters.series_id || item.series_id === filters.series_id)
        && (filters.view === "retention" ? item.retention_eligible || item.queued && item.purpose === "retention"
          : filters.view === "weak" ? item.assessment_status === "weak" : item.queued));
      return queueResponse(selected, owner);
    }),
    addReviewItem: vi.fn(async (body) => {
      const original = items.find((item) => item.set_id === body.set_id && item.question_id === body.question_id);
      const updated = { ...original, id: REVIEW_ID, queued: true, version: 1, due_at: body.due_at ?? ORIGINAL_DATE,
        purpose: body.purpose ?? "remediation", origin_attempt_id: body.attempt_id,
        schedule_source_version: original.source_version, schedule_active: true, is_due: false };
      items = items.map((item) => item.key === updated.key ? updated : item);
      return receipt(updated, owner);
    }),
    scheduleReviewItem: vi.fn(async (id, body) => {
      const original = items.find((item) => item.id === id);
      const updated = { ...original, version: original.version + 1, due_at: body.due_at,
        ...(body.purpose ? { purpose: body.purpose, origin_attempt_id: body.attempt_id,
          schedule_source_version: original.source_version, schedule_active: true } : {}) };
      items = items.map((item) => item.id === id ? updated : item);
      return receipt(updated, owner);
    }),
    removeReviewItem: vi.fn(), generatePractice: vi.fn(), gradePractice: vi.fn(),
    loadPracticeSet: vi.fn(), loadPracticeAttempt: vi.fn(),
  };
  return { api, setItems: (next) => { items = clone(next); }, setOwner: (next) => { owner = clone(next); } };
}

async function ready(harness, options = {}) {
  const mounted = renderHook(() => useReviewQueue({ api: harness.api, scope: OWNER,
    initialFilters: RETENTION_FILTERS, ...options }));
  await waitFor(() => expect(mounted.result.current.scopeConfirmed).toBe(true));
  return mounted;
}

describe("synthetic retention transport contracts — not semantic correctness", () => {
  it("encodes retention, exact set, paired owner, date and conversion CAS without adding an answer", async () => {
    const fetchJson = vi.fn().mockResolvedValue({});
    const api = createReviewApi(fetchJson);
    const owner = { expected_workspace_id: OWNER.workspace_id, expected_actor_id: OWNER.actor_id };
    await api.loadReviewQueue({ view: "retention", set_id: SET_ID, series_id: "course/one" });
    await api.addReviewItem({ set_id: SET_ID, question_id: QUESTION_ID, attempt_id: ATTEMPT_A,
      purpose: "retention", due_at: NEW_DATE, ...owner });
    await api.scheduleReviewItem(REVIEW_ID, { purpose: "retention", attempt_id: ATTEMPT_A,
      due_at: NEW_DATE, expected_version: 3, ...owner });
    const query = new URL(fetchJson.mock.calls[0][0], "http://fixture.invalid").searchParams;
    expect(query.get("view")).toBe("retention");
    expect(query.get("set_id")).toBe(SET_ID);
    expect(query.get("series_id")).toBe("course/one");
    expect(JSON.parse(fetchJson.mock.calls[1][1].body)).toEqual({ set_id: SET_ID, question_id: QUESTION_ID,
      attempt_id: ATTEMPT_A, purpose: "retention", due_at: NEW_DATE, ...owner });
    expect(JSON.parse(fetchJson.mock.calls[2][1].body)).toEqual({ purpose: "retention", attempt_id: ATTEMPT_A,
      due_at: NEW_DATE, expected_version: 3, ...owner });
    expect(fetchJson.mock.calls[1][1].method).toBe("POST");
    expect(fetchJson.mock.calls[2][1].method).toBe("PATCH");
    expect(JSON.stringify(fetchJson.mock.calls)).not.toContain("reference_answer");
  });

  it("accepts full neutral queue metadata and receipts with origin but no attempt_id", () => {
    expect(normalizeReviewQueue(queueResponse([candidate()]), OWNER, RETENTION_FILTERS).items[0]).toEqual(candidate());
    const expected = { purpose: "retention", origin_attempt_id: ATTEMPT_A, source_version: 1 };
    expect(normalizeReviewSchedule(receipt(saved()), candidate(), OWNER, expected)).toEqual(receipt(saved()));
    expect(receipt(saved())).not.toHaveProperty("attempt_id");
    expect(receipt(saved())).not.toHaveProperty("schedule_source_version");
  });

  it.each([
    ["no latest", { attempt_id: null, assessment_status: "pending", retention_eligible: false }],
    ["other latest", { attempt_id: ATTEMPT_B }],
    ["other source", { source_version: 2 }],
    ["needs review", { assessment_status: "needs_review", retention_eligible: false }],
    ["not eligible", { retention_eligible: false }],
    ["not consolidated", { assessment_status: "weak", retention_eligible: false }],
  ])("refuses an active receipt inconsistent with known evidence: %s", (_label, changes) => {
    const inactive = saved({ schedule_active: false, ...changes });
    expect(() => normalizeReviewSchedule(receipt(saved()), inactive, OWNER,
      { purpose: "retention", origin_attempt_id: ATTEMPT_A, source_version: 1 })).toThrow(/生效状态|可靠作答/);
    expect(normalizeReviewSchedule(receipt({ ...inactive, schedule_active: false }), inactive, OWNER).schedule_active).toBe(false);
  });

  it("does not permanently clamp inactive when a newly confirmed active receipt matches current evidence", () => {
    const inactive = saved({ schedule_active: false });
    expect(normalizeReviewSchedule(receipt(saved()), inactive, OWNER).schedule_active).toBe(true);
    const weak = saved({ purpose: "remediation", assessment_status: "weak", retention_eligible: false });
    expect(normalizeReviewSchedule(receipt(weak), weak, OWNER).schedule_active).toBe(true);
    const rollingWeakness = { ...weak, origin_attempt_id: ORIGINAL_ATTEMPT };
    expect(normalizeReviewSchedule(receipt(rollingWeakness), rollingWeakness, OWNER).schedule_active).toBe(true);
  });

  it.each(["queue", "receipt"])("refuses a wrong-owner %s before adopting private state", (kind) => {
    const wrong = kind === "queue" ? queueResponse([saved()], OTHER_OWNER) : receipt(saved(), OTHER_OWNER);
    expect(() => kind === "queue" ? normalizeReviewQueue(wrong, OWNER) : normalizeReviewSchedule(wrong, saved(), OWNER))
      .toThrow(/账号|工作区/);
  });

  it.each(["future-purpose", "", null])("refuses unknown purpose %s instead of defaulting it to remediation", (purpose) => {
    expect(() => normalizeReviewQueue(queueResponse([saved({ purpose })]), OWNER)).toThrow();
    expect(() => normalizeReviewSchedule(receipt(saved({ purpose })), saved(), OWNER)).toThrow();
  });

  it.each(["purpose", "schedule_active", "source_version", "schedule_source_version", "origin_attempt_id", "retention_eligible"])
    ("refuses a new saved queue record missing %s", (field) => {
      const item = saved();
      delete item[field];
      expect(() => normalizeReviewQueue(queueResponse([item]), OWNER)).toThrow();
    });

  it.each(["purpose", "schedule_active", "source_version", "origin_attempt_id"])
    ("refuses a full-protocol receipt missing %s", (field) => {
      const value = receipt(saved());
      delete value[field];
      expect(() => normalizeReviewSchedule(value, saved(), OWNER)).toThrow();
    });

  it.each([
    ["not enrolled", candidate({ schedule_active: true })],
    ["source changed", saved({ source_version: 2 })],
    ["different latest attempt", saved({ attempt_id: ATTEMPT_B })],
    ["not eligible", saved({ retention_eligible: false })],
    ["not consolidated", saved({ assessment_status: "needs_review", retention_eligible: false })],
    ["inactive but due", saved({ schedule_active: false, is_due: true })],
    ["remediation but no weakness", saved({ purpose: "remediation" })],
  ])("refuses false active or due claims: %s", (_label, item) => {
    expect(() => normalizeReviewQueue(queueResponse([item]), OWNER)).toThrow();
  });

  it("preserves a suspended saved retention item but rejects a new ineligible candidate", () => {
    const paused = saved({ schedule_active: false, retention_eligible: false, assessment_status: "needs_review" });
    expect(normalizeReviewQueue(queueResponse([paused]), OWNER, RETENTION_FILTERS).items).toEqual([paused]);
    expect(() => normalizeReviewQueue(queueResponse([candidate({ retention_eligible: false })]), OWNER, RETENTION_FILTERS)).toThrow();
  });

  it.each(["pending", "unanswered", "needs_review", "stale"])("preserves a paused %s reminder with no valid latest attempt", (assessment_status) => {
    const paused = saved({ attempt_id: null, schedule_active: false, retention_eligible: false, assessment_status });
    expect(normalizeReviewQueue(queueResponse([paused]), OWNER, RETENTION_FILTERS).items).toEqual([paused]);
  });

  it.each([undefined, "", "  ", false, 0, {}])("rejects a malformed latest attempt %s rather than treating it as an explicit null", (attempt_id) => {
    const paused = saved({ attempt_id, schedule_active: false, retention_eligible: false, assessment_status: "pending" });
    expect(() => normalizeReviewQueue(queueResponse([paused]), OWNER, RETENTION_FILTERS)).toThrow();
  });

  it.each([
    ["active", { schedule_active: true, retention_eligible: false, assessment_status: "pending" }],
    ["eligible", { schedule_active: false, retention_eligible: true, assessment_status: "pending" }],
    ["weak", { purpose: "remediation", schedule_active: false, retention_eligible: false, assessment_status: "weak" }],
    ["consolidated", { schedule_active: false, retention_eligible: false, assessment_status: "consolidated" }],
  ])("rejects a missing latest attempt for an asserted %s result", (_name, changes) => {
    expect(() => normalizeReviewQueue(queueResponse([saved({ attempt_id: null, ...changes })]), OWNER)).toThrow();
  });

  it.each([
    ["set", { ...RETENTION_FILTERS, set_id: "another-set" }],
    ["series", { ...RETENTION_FILTERS, series_id: "another-course" }],
  ])("refuses a response for another requested %s", (_label, filters) => {
    expect(() => normalizeReviewQueue(queueResponse([candidate()]), OWNER, filters)).toThrow();
  });

  it.each([
    ["purpose", "remediation"], ["origin_attempt_id", ATTEMPT_B], ["source_version", 2],
  ])("refuses a receipt that silently changes the proposed %s", (field, value) => {
    expect(() => normalizeReviewSchedule({ ...receipt(saved()), [field]: value }, candidate(), OWNER,
      { purpose: "retention", origin_attempt_id: ATTEMPT_A, source_version: 1 })).toThrow();
  });
});

describe("synthetic retention mutations and read recovery", () => {
  it("blocks mutation during an in-flight GET and leaves read-only recovery available after a later lost response", async () => {
    const harness = apiHarness([saved()]);
    const mounted = await ready(harness);
    const pending = deferred();
    harness.api.loadReviewQueue.mockReturnValueOnce(pending.promise);
    let refreshing;
    act(() => { refreshing = mounted.result.current.refresh(); });
    expect(mounted.result.current.loading).toBe(true);
    await act(async () => expect(await mounted.result.current.schedule(mounted.result.current.items[0], NEW_DATE)).toBe(false));
    expect(harness.api.scheduleReviewItem).not.toHaveBeenCalled();
    await act(async () => { pending.resolve(queueResponse([saved()])); await refreshing; });
    expect(mounted.result.current.loading).toBe(false);
    harness.api.scheduleReviewItem.mockRejectedValueOnce(new Error("lost response"));
    await act(async () => expect(await mounted.result.current.schedule(mounted.result.current.items[0], NEW_DATE)).toBe(false));
    expect(mounted.result.current.loading).toBe(false);
    expect(mounted.result.current.uncertain).toHaveProperty(saved().key);
    await act(async () => expect(await mounted.result.current.refresh()).toBe(true));
    expect(mounted.result.current.loading).toBe(false);
    expect(mounted.result.current.uncertain).toEqual({});
    expect(harness.api.scheduleReviewItem).toHaveBeenCalledOnce();
  });

  it("creates retention only after an explicit call with both owner fields, exact latest and selected date", async () => {
    const harness = apiHarness();
    const mounted = await ready(harness);
    expect(harness.api.addReviewItem).not.toHaveBeenCalled();
    expect(harness.api.scheduleReviewItem).not.toHaveBeenCalled();
    await act(async () => expect(await mounted.result.current.retain(mounted.result.current.items[0], NEW_DATE)).toBe(true));
    expect(harness.api.addReviewItem).toHaveBeenCalledExactlyOnceWith({ set_id: SET_ID, question_id: QUESTION_ID,
      attempt_id: ATTEMPT_A, purpose: "retention", due_at: NEW_DATE,
      expected_workspace_id: OWNER.workspace_id, expected_actor_id: OWNER.actor_id });
    expect(mounted.result.current.items[0]).toMatchObject({ queued: true, purpose: "retention", origin_attempt_id: ATTEMPT_A,
      schedule_source_version: 1, schedule_active: true });
    expect(mounted.result.current.undo).toBeNull();
    expect(harness.api.generatePractice).not.toHaveBeenCalled();
    expect(harness.api.gradePractice).not.toHaveBeenCalled();
    expect(harness.api.loadPracticeSet).not.toHaveBeenCalled();
    expect(harness.api.loadPracticeAttempt).not.toHaveBeenCalled();
  });

  it("does not silently reuse an old retention conflict against a changed course source", async () => {
    const original = saved({ purpose: "remediation", origin_attempt_id: ORIGINAL_ATTEMPT, schedule_active: false });
    const harness = apiHarness([original]);
    const mounted = await ready(harness);
    const current = { ...original, version: 4 };
    harness.api.scheduleReviewItem.mockRejectedValueOnce(Object.assign(new Error("stale version"),
      { status: 409, code: "review_version_conflict", detail: { current: receipt(current) } }));
    await act(async () => expect(await mounted.result.current.retain(mounted.result.current.items[0], NEW_DATE)).toBe(false));
    expect(mounted.result.current.conflicts[original.key]).toMatchObject({ proposedAttemptId: ATTEMPT_A, proposedSourceVersion: 1 });
    harness.setItems([{ ...current, source_version: 2 }]);
    await act(async () => expect(await mounted.result.current.refresh()).toBe(true));
    await act(async () => expect(await mounted.result.current.reapplyRetention(mounted.result.current.items[0], NEW_DATE)).toBe(false));
    expect(harness.api.scheduleReviewItem).toHaveBeenCalledOnce();
    act(() => mounted.result.current.useCurrent(mounted.result.current.items[0]));
    await act(async () => expect(await mounted.result.current.retain(mounted.result.current.items[0], NEW_DATE)).toBe(true));
    expect(harness.api.scheduleReviewItem).toHaveBeenCalledTimes(2);
    expect(mounted.result.current.items[0]).toMatchObject({ source_version: 2, schedule_source_version: 2, origin_attempt_id: ATTEMPT_A, purpose: "retention" });
  });

  it("converts an old remedial schedule with fresh CAS and paired baseline, without a date-only conversion undo", async () => {
    const harness = apiHarness([saved({ purpose: "remediation", origin_attempt_id: ORIGINAL_ATTEMPT, schedule_active: false })]);
    const mounted = await ready(harness);
    await act(async () => expect(await mounted.result.current.retain(mounted.result.current.items[0], NEW_DATE)).toBe(true));
    expect(harness.api.addReviewItem).not.toHaveBeenCalled();
    expect(harness.api.scheduleReviewItem).toHaveBeenCalledExactlyOnceWith(REVIEW_ID, { due_at: NEW_DATE, expected_version: 3,
      purpose: "retention", attempt_id: ATTEMPT_A,
      expected_workspace_id: OWNER.workspace_id, expected_actor_id: OWNER.actor_id });
    expect(mounted.result.current.items[0]).toMatchObject({ version: 4, purpose: "retention", origin_attempt_id: ATTEMPT_A });
    expect(mounted.result.current.undo).toBeNull();
    await act(async () => expect(await mounted.result.current.undoLastSchedule()).toBe(false));
    expect(harness.api.scheduleReviewItem).toHaveBeenCalledOnce();
  });

  it("allows date-only correction and undo with a null latest without restoring a paused baseline", async () => {
    const inactive = saved({ attempt_id: null, schedule_active: false, retention_eligible: false, assessment_status: "pending" });
    const harness = apiHarness([inactive]);
    const mounted = await ready(harness);
    await act(async () => expect(await mounted.result.current.retain(mounted.result.current.items[0], NEW_DATE)).toBe(false));
    expect(harness.api.addReviewItem).not.toHaveBeenCalled();
    expect(harness.api.scheduleReviewItem).not.toHaveBeenCalled();
    await act(async () => expect(await mounted.result.current.schedule(mounted.result.current.items[0], NEW_DATE)).toBe(true));
    expect(harness.api.scheduleReviewItem).toHaveBeenLastCalledWith(REVIEW_ID, { due_at: NEW_DATE, expected_version: 3,
      expected_workspace_id: OWNER.workspace_id, expected_actor_id: OWNER.actor_id });
    expect(mounted.result.current.items[0]).toMatchObject({ attempt_id: null, origin_attempt_id: ATTEMPT_A,
      schedule_active: false, schedule_source_version: 1, purpose: "retention" });
    await act(async () => expect(await mounted.result.current.undoLastSchedule()).toBe(true));
    expect(harness.api.scheduleReviewItem).toHaveBeenCalledTimes(2);
    expect(mounted.result.current.items[0]).toMatchObject({ attempt_id: null, due_at: ORIGINAL_DATE, schedule_active: false });
  });

  it("changes only the date of an inactive schedule and its date undo cannot restore an old baseline", async () => {
    const inactive = saved({ attempt_id: ATTEMPT_B, schedule_active: false });
    const harness = apiHarness([inactive]);
    const mounted = await ready(harness);
    await act(async () => expect(await mounted.result.current.schedule(mounted.result.current.items[0], NEW_DATE)).toBe(true));
    expect(harness.api.scheduleReviewItem).toHaveBeenLastCalledWith(REVIEW_ID, { due_at: NEW_DATE, expected_version: 3,
      expected_workspace_id: OWNER.workspace_id, expected_actor_id: OWNER.actor_id });
    expect(mounted.result.current.items[0]).toMatchObject({ schedule_active: false, origin_attempt_id: ATTEMPT_A,
      attempt_id: ATTEMPT_B, schedule_source_version: 1, purpose: "retention" });
    await act(async () => expect(await mounted.result.current.undoLastSchedule()).toBe(true));
    expect(harness.api.scheduleReviewItem).toHaveBeenLastCalledWith(REVIEW_ID, { due_at: ORIGINAL_DATE, expected_version: 4,
      expected_workspace_id: OWNER.workspace_id, expected_actor_id: OWNER.actor_id });
    expect(mounted.result.current.items[0]).toMatchObject({ schedule_active: false, origin_attempt_id: ATTEMPT_A,
      attempt_id: ATTEMPT_B, due_at: ORIGINAL_DATE, purpose: "retention" });
  });

  it("refuses ineligible and uncertain records at the hook boundary without calling a write", async () => {
    const harness = apiHarness([saved({ schedule_active: false, retention_eligible: false, assessment_status: "needs_review" })]);
    const mounted = await ready(harness);
    await act(async () => expect(await mounted.result.current.retain(mounted.result.current.items[0], NEW_DATE)).toBe(false));
    expect(harness.api.addReviewItem).not.toHaveBeenCalled();
    expect(harness.api.scheduleReviewItem).not.toHaveBeenCalled();
    expect(mounted.result.current.error).toMatch(/待复核|可靠/);
  });

  it("keeps an unknown create result frozen and recovers by GET only, not a second POST or undo", async () => {
    const harness = apiHarness();
    const mounted = await ready(harness);
    const actualAdd = harness.api.addReviewItem.getMockImplementation();
    harness.api.addReviewItem.mockImplementationOnce(async (body) => {
      await actualAdd(body);
      throw Object.assign(new Error("synthetic lost response after commit"), { status: 503 });
    });
    const original = mounted.result.current.items[0];
    await act(async () => expect(await mounted.result.current.retain(original, NEW_DATE)).toBe(false));
    expect(mounted.result.current.uncertain[original.key]).toMatchObject({ operation: "retain", proposedDueAt: NEW_DATE });
    expect(mounted.result.current.undo).toBeNull();
    await act(async () => expect(await mounted.result.current.retain(original, NEW_DATE)).toBe(false));
    expect(harness.api.addReviewItem).toHaveBeenCalledOnce();
    await act(async () => expect(await mounted.result.current.refresh()).toBe(true));
    expect(harness.api.addReviewItem).toHaveBeenCalledOnce();
    expect(harness.api.scheduleReviewItem).not.toHaveBeenCalled();
    expect(mounted.result.current.uncertain).toEqual({});
    expect(mounted.result.current.items[0]).toMatchObject({ queued: true, due_at: NEW_DATE, origin_attempt_id: ATTEMPT_A });
    expect(mounted.result.current.undo).toBeNull();
  });

  it("keeps an acknowledged retention receipt when its follow-up read fails and retries only that read", async () => {
    const harness = apiHarness();
    const mounted = await ready(harness);
    harness.api.loadReviewQueue.mockRejectedValueOnce(new Error("synthetic read unavailable"));
    await act(async () => expect(await mounted.result.current.retain(mounted.result.current.items[0], NEW_DATE)).toBe(true));
    expect(mounted.result.current.items[0]).toMatchObject({ queued: true, version: 1, purpose: "retention" });
    expect(mounted.result.current.error).toContain("read unavailable");
    await act(async () => expect(await mounted.result.current.refresh()).toBe(true));
    expect(harness.api.addReviewItem).toHaveBeenCalledOnce();
    expect(harness.api.scheduleReviewItem).not.toHaveBeenCalled();
    expect(mounted.result.current.undo).toBeNull();
  });

  it("blocks a wrong-owner write acknowledgment without adopting it or enabling undo", async () => {
    const harness = apiHarness();
    const mounted = await ready(harness);
    harness.api.addReviewItem.mockResolvedValueOnce(receipt(saved({ version: 1, due_at: NEW_DATE }), OTHER_OWNER));
    await act(async () => expect(await mounted.result.current.retain(mounted.result.current.items[0], NEW_DATE)).toBe(false));
    expect(mounted.result.current.scopeBlocked).toBe(true);
    expect(mounted.result.current.scopeConfirmed).toBe(false);
    expect(mounted.result.current.items).toEqual([]);
    expect(mounted.result.current.undo).toBeNull();
    expect(harness.api.addReviewItem).toHaveBeenCalledOnce();
  });

  it("does not silently replace conflict proposal A with newly read latest B", async () => {
    const harness = apiHarness();
    const mounted = await ready(harness);
    const current = saved({ purpose: "remediation", origin_attempt_id: ORIGINAL_ATTEMPT, schedule_active: false });
    harness.api.addReviewItem.mockRejectedValueOnce(Object.assign(new Error("synthetic existing schedule"),
      { status: 409, code: "review_version_conflict", detail: { current: receipt(current) } }));
    await act(async () => expect(await mounted.result.current.retain(mounted.result.current.items[0], NEW_DATE)).toBe(false));
    expect(mounted.result.current.conflicts[current.key]).toMatchObject({ proposedAttemptId: ATTEMPT_A });
    harness.setItems([{ ...current, attempt_id: ATTEMPT_B }]);
    await act(async () => expect(await mounted.result.current.refresh()).toBe(true));
    expect(mounted.result.current.items[0].attempt_id).toBe(ATTEMPT_B);
    expect(mounted.result.current.conflicts[current.key].proposedAttemptId).toBe(ATTEMPT_A);
    await act(async () => expect(await mounted.result.current.reapplyRetention(mounted.result.current.items[0], NEW_DATE)).toBe(false));
    expect(harness.api.scheduleReviewItem).not.toHaveBeenCalled();
    expect(harness.api.addReviewItem).toHaveBeenCalledOnce();
    expect(mounted.result.current.undo).toBeNull();
  });

  it("explicitly retries an unchanged A conflict using current version but preserving the original A proposal", async () => {
    const current = saved({ purpose: "remediation", origin_attempt_id: ORIGINAL_ATTEMPT, schedule_active: false });
    const harness = apiHarness([current]);
    const mounted = await ready(harness);
    harness.api.scheduleReviewItem.mockRejectedValueOnce(Object.assign(new Error("synthetic stale version"),
      { status: 409, code: "review_version_conflict", detail: { current: receipt({ ...current, version: 4 }) } }));
    await act(async () => expect(await mounted.result.current.retain(mounted.result.current.items[0], NEW_DATE)).toBe(false));
    harness.setItems([{ ...current, version: 4 }]);
    await act(async () => expect(await mounted.result.current.reapplyRetention(mounted.result.current.items[0], NEW_DATE)).toBe(true));
    expect(harness.api.scheduleReviewItem).toHaveBeenLastCalledWith(REVIEW_ID, { due_at: NEW_DATE, expected_version: 4,
      purpose: "retention", attempt_id: ATTEMPT_A,
      expected_workspace_id: OWNER.workspace_id, expected_actor_id: OWNER.actor_id });
    expect(mounted.result.current.undo).toBeNull();
  });
});

describe("synthetic retention API and actor A → B → A fences", () => {
  it("discards an old API A read even after returning from B to the same API A object", async () => {
    const oldRead = deferred();
    const first = apiHarness();
    const second = apiHarness([candidate({ video_title: "API B" })]);
    first.api.loadReviewQueue.mockImplementationOnce(() => oldRead.promise);
    const mounted = renderHook(({ api }) => useReviewQueue({ api, scope: OWNER, initialFilters: RETENTION_FILTERS }),
      { initialProps: { api: first.api } });
    await waitFor(() => expect(first.api.loadReviewQueue).toHaveBeenCalledOnce());
    mounted.rerender({ api: second.api });
    await waitFor(() => expect(mounted.result.current.items[0]?.video_title).toBe("API B"));
    first.setItems([candidate({ video_title: "New API A" })]);
    mounted.rerender({ api: first.api });
    await waitFor(() => expect(mounted.result.current.items[0]?.video_title).toBe("New API A"));
    await act(async () => { oldRead.resolve(queueResponse([candidate({ video_title: "Old API A" })])); await oldRead.promise; });
    expect(mounted.result.current.items[0].video_title).toBe("New API A");
    expect(mounted.result.current.scopeBlocked).toBe(false);
    expect(first.api.addReviewItem).not.toHaveBeenCalled();
  });

  it("does not attach or refresh from an old API A mutation after A → B → A", async () => {
    const oldWrite = deferred();
    const first = apiHarness();
    const second = apiHarness();
    const mounted = renderHook(({ api }) => useReviewQueue({ api, scope: OWNER, initialFilters: RETENTION_FILTERS }),
      { initialProps: { api: first.api } });
    await waitFor(() => expect(mounted.result.current.scopeConfirmed).toBe(true));
    first.api.addReviewItem.mockImplementationOnce(() => oldWrite.promise);
    let operation;
    act(() => { operation = mounted.result.current.retain(mounted.result.current.items[0], NEW_DATE); });
    await waitFor(() => expect(first.api.addReviewItem).toHaveBeenCalledOnce());
    mounted.rerender({ api: second.api });
    await waitFor(() => expect(second.api.loadReviewQueue).toHaveBeenCalledOnce());
    mounted.rerender({ api: first.api });
    await waitFor(() => expect(first.api.loadReviewQueue).toHaveBeenCalledTimes(2));
    await waitFor(() => expect(mounted.result.current.scopeConfirmed).toBe(true));
    await act(async () => { oldWrite.resolve(receipt(saved({ version: 1, due_at: NEW_DATE }))); expect(await operation).toBe(false); });
    expect(mounted.result.current.items[0].queued).toBe(false);
    expect(mounted.result.current.pending).toEqual([]);
    expect(mounted.result.current.undo).toBeNull();
    expect(first.api.loadReviewQueue).toHaveBeenCalledTimes(2);
  });

  it("discards an old actor A read after A → B → A on the same API object", async () => {
    const oldRead = deferred();
    const harness = apiHarness();
    harness.api.loadReviewQueue.mockImplementationOnce(() => oldRead.promise);
    const mounted = renderHook(({ scope }) => useReviewQueue({ api: harness.api, scope, initialFilters: RETENTION_FILTERS }),
      { initialProps: { scope: OWNER } });
    await waitFor(() => expect(harness.api.loadReviewQueue).toHaveBeenCalledOnce());
    harness.setOwner(OTHER_OWNER);
    harness.setItems([candidate({ video_title: "Actor B" })]);
    mounted.rerender({ scope: OTHER_OWNER });
    await waitFor(() => expect(mounted.result.current.items[0]?.video_title).toBe("Actor B"));
    harness.setOwner(OWNER);
    harness.setItems([candidate({ video_title: "New actor A" })]);
    mounted.rerender({ scope: OWNER });
    await waitFor(() => expect(mounted.result.current.items[0]?.video_title).toBe("New actor A"));
    await act(async () => { oldRead.resolve(queueResponse([candidate({ video_title: "Old actor A" })])); await oldRead.promise; });
    expect(mounted.result.current.items[0].video_title).toBe("New actor A");
    expect(mounted.result.current.scope).toEqual(OWNER);
    expect(mounted.result.current.scopeBlocked).toBe(false);
  });

  it("discards an old actor A mutation after A → B → A without bringing back undo or private receipts", async () => {
    const oldWrite = deferred();
    const harness = apiHarness();
    const mounted = renderHook(({ scope }) => useReviewQueue({ api: harness.api, scope, initialFilters: RETENTION_FILTERS }),
      { initialProps: { scope: OWNER } });
    await waitFor(() => expect(mounted.result.current.scopeConfirmed).toBe(true));
    harness.api.addReviewItem.mockImplementationOnce(() => oldWrite.promise);
    let operation;
    act(() => { operation = mounted.result.current.retain(mounted.result.current.items[0], NEW_DATE); });
    harness.setOwner(OTHER_OWNER);
    mounted.rerender({ scope: OTHER_OWNER });
    await waitFor(() => expect(mounted.result.current.scope).toEqual(OTHER_OWNER));
    await waitFor(() => expect(mounted.result.current.scopeConfirmed).toBe(true));
    harness.setOwner(OWNER);
    mounted.rerender({ scope: OWNER });
    await waitFor(() => expect(harness.api.loadReviewQueue).toHaveBeenCalledTimes(3));
    await waitFor(() => expect(mounted.result.current.scopeConfirmed).toBe(true));
    await act(async () => { oldWrite.resolve(receipt(saved({ version: 1, due_at: NEW_DATE }))); expect(await operation).toBe(false); });
    expect(mounted.result.current.items[0].queued).toBe(false);
    expect(mounted.result.current.undo).toBeNull();
    expect(mounted.result.current.pending).toEqual([]);
    expect(harness.api.loadReviewQueue).toHaveBeenCalledTimes(3);
  });
});
