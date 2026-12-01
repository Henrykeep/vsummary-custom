import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { encodeReviewRecallDraft, normalizeReviewRecall, readReviewRecallDraft, reviewRecallIdentity } from "@workspace/workspace/model/reviewRecall";
import { useReviewRecall } from "@workspace/workspace/model/useReviewRecall";

const OWNER = { workspace_id: "workspace-1", actor_id: "student-1" };
const OTHER_OWNER = { workspace_id: "workspace-1", actor_id: "student-2" };
const SET_ID = "11111111-1111-4111-8111-111111111111";
const QUESTION_ID = "22222222-2222-4222-8222-222222222222";
const ORIGIN_ID = "33333333-3333-4333-8333-333333333333";
const OTHER_ORIGIN = "44444444-4444-4444-8444-444444444444";
const REVIEW_ID = "55555555-5555-4555-8555-555555555555";
const OTHER_QUESTION = "66666666-6666-4666-8666-666666666666";
const clone = (value) => JSON.parse(JSON.stringify(value));

function storedItem(changes = {}) {
  return { id: REVIEW_ID, key: `${SET_ID}:${QUESTION_ID}`, version: 3, queued: true,
    purpose: "retention", schedule_active: true, retention_eligible: true, assessment_status: "consolidated",
    series_id: "course-1", video_id: "lesson-1", set_id: SET_ID, question_id: QUESTION_ID,
    attempt_id: ORIGIN_ID, origin_attempt_id: ORIGIN_ID, source_version: 1, schedule_source_version: 1,
    due_at: "2026-11-24T01:00:00+00:00",
    question: { id: QUESTION_ID, prompt: "合成接口检查：说明情景中的比较步骤。", type: "short_answer" }, ...changes };
}

function fixture(item = storedItem(), owner = OWNER) {
  const questionType = item.question.type ?? item.question.question_type ?? "short_answer";
  const practiceSet = { id: item.set_id, status: "succeeded", source_version: item.schedule_source_version,
    scope: clone(owner), stale: false, questions: [clone(item.question), { id: OTHER_QUESTION, prompt: "另一道合成题。", type: "short_answer" }],
    attempts: [{ id: item.origin_attempt_id, status: "succeeded" }] };
  const attempt = { id: item.origin_attempt_id, attempt_id: item.origin_attempt_id, set_id: item.set_id,
    status: "succeeded", scope: clone(owner), stale: false, answers: [
      { question_id: item.question_id, question_type: questionType, answer: "SYNTHETIC saved answer, not semantic gold.",
        feedback: "合成传输记录；不是对内容正确性的认证。", reference_answer: "SYNTHETIC reference, not approved gold.",
        citations: [{ id: "1", label: "合成引用", slots: [{ text: "Synthetic source text." }] }] },
      { question_id: OTHER_QUESTION, question_type: "short_answer", answer: "Other private synthetic answer." },
    ] };
  return { item: clone(item), owner: clone(owner), practiceSet, attempt };
}

function memoryStorage(entries = []) {
  const data = new Map(entries);
  return { data, getItem: vi.fn((key) => data.get(key) ?? null), setItem: vi.fn((key, value) => data.set(key, value)),
    removeItem: vi.fn((key) => data.delete(key)), clear: vi.fn(() => data.clear()) };
}

function setup(item = storedItem(), owner = OWNER) {
  const data = fixture(item, owner);
  const storage = memoryStorage();
  const api = { loadPracticeSet: vi.fn().mockResolvedValue(data.practiceSet), loadPracticeAttempt: vi.fn().mockResolvedValue(data.attempt),
    addReviewItem: vi.fn(), scheduleReviewItem: vi.fn(), removeReviewItem: vi.fn(),
    generatePractice: vi.fn(), gradePractice: vi.fn(), submitPracticeAttempt: vi.fn() };
  return { data, api, storage, props: { api, storage, item: data.item, owner: data.owner } };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((complete, fail) => { resolve = complete; reject = fail; });
  return { promise, resolve, reject };
}

function expectNoWrites(api) {
  for (const name of ["addReviewItem", "scheduleReviewItem", "removeReviewItem", "generatePractice", "gradePractice", "submitPracticeAttempt"]) {
    expect(api[name]).not.toHaveBeenCalled();
  }
}

describe("synthetic recall identities and drafts — not semantic correctness", () => {
  it("binds only active, eligible retention to the saved row, exact origin, source and paired owner", () => {
    const identity = reviewRecallIdentity(storedItem(), OWNER);
    expect(identity).toMatchObject({ owner: OWNER, question: { id: QUESTION_ID, type: "short_answer" } });
    expect(JSON.parse(identity.key)).toEqual([OWNER.workspace_id, OWNER.actor_id, "retention", "course-1", "lesson-1",
      SET_ID, QUESTION_ID, ORIGIN_ID, 1]);
    expect(identity.storageKey).toBe(`vsummary.practice.recall:${identity.key}`);
    expect(reviewRecallIdentity(storedItem({ version: 4, due_at: "2026-12-01T01:00:00Z" }), OWNER).fingerprint).toBe(identity.fingerprint);
  });

  it.each([
    ["not queued", { queued: false }], ["string queued", { queued: "false" }], ["numeric queued", { queued: 1 }],
    ["missing row", { id: null }], ["blank row", { id: " " }], ["zero row version", { version: 0 }],
    ["string row version", { version: "3" }], ["fractional row version", { version: 1.5 }],
    ["remediation", { purpose: "remediation" }], ["unknown purpose", { purpose: "automatic" }],
    ["inactive", { schedule_active: false }], ["string active", { schedule_active: "true" }],
    ["ineligible", { retention_eligible: false }], ["numeric eligibility", { retention_eligible: 1 }],
    ["needs review", { assessment_status: "needs_review" }], ["pending", { assessment_status: "pending" }],
    ["wrong latest", { attempt_id: OTHER_ORIGIN }], ["missing origin", { origin_attempt_id: null }],
    ["zero source", { source_version: 0 }], ["boolean source", { source_version: true }],
    ["string source", { source_version: "1" }], ["different saved source", { schedule_source_version: 2 }],
    ["blank set", { set_id: " " }], ["question mismatch", { question_id: OTHER_QUESTION }],
  ])("refuses an invalid recall identity: %s", (_label, changes) => {
    expect(reviewRecallIdentity(storedItem(changes), OWNER)).toBeNull();
  });

  it.each([null, {}, { workspace_id: "", actor_id: "student-1" }, { workspace_id: "workspace-1", actor_id: " " }])
    ("does not infer an owner from an incomplete scope %j", (owner) => {
      expect(reviewRecallIdentity(storedItem(), owner)).toBeNull();
    });

  it.each([
    { type: "unknown" }, { type: "" }, { type: "short_answer", question_type: "unknown" },
    { type: "single_choice", question_type: "short_answer", options: [{ id: "A", text: "甲" }, { id: "B", text: "乙" }, { id: "C", text: "丙" }] },
  ])("refuses unknown or contradictory question type fields %j", (changes) => {
    expect(reviewRecallIdentity(storedItem({ question: { ...storedItem().question, ...changes } }), OWNER)).toBeNull();
  });

  it.each([
    null, {}, [], [{ id: "A", text: "只有一个选项" }],
    [{ id: "A", text: "甲" }, { id: "A", text: "重复" }, { id: "B", text: "乙" }],
    [{ id: "A", text: "甲" }, { id: "G", text: "未知编号" }, { id: "C", text: "丙" }],
    [{ id: "A", text: "甲" }, { id: "B", text: " " }, { id: "C", text: "丙" }],
    [{ id: "A", text: "甲" }, null, { id: "C", text: "丙" }],
  ].map((options) => [options]))("refuses malformed options without filtering them into a different valid question %j", (options) => {
    const item = storedItem({ question: { ...storedItem().question, type: "single_choice", options } });
    expect(reviewRecallIdentity(item, OWNER)).toBeNull();
  });

  it("accepts a consistent known type alias and neutral choice text without exposing answer keys", () => {
    const question = { id: QUESTION_ID, prompt: "合成选择题。", question_type: "single_choice",
      options: [{ id: "A", text: "甲" }, { id: "B", text: "乙" }, { id: "C", text: "丙" }],
      correct_option_ids: ["A"], reference_answer: "PRIVATE_SYNTHETIC_REFERENCE" };
    const identity = reviewRecallIdentity(storedItem({ question }), OWNER);
    expect(identity.question).toEqual({ id: QUESTION_ID, prompt: "合成选择题。", type: "single_choice", options: question.options });
    expect(JSON.stringify(identity)).not.toContain("correct_option_ids");
    expect(JSON.stringify(identity)).not.toContain("PRIVATE_SYNTHETIC_REFERENCE");
  });

  it("isolates draft keys by owner, set, question, origin, source, course and lesson", () => {
    const original = reviewRecallIdentity(storedItem(), OWNER);
    const alternatives = [reviewRecallIdentity(storedItem(), OTHER_OWNER),
      reviewRecallIdentity(storedItem(), { ...OWNER, workspace_id: "workspace-2" }),
      reviewRecallIdentity(storedItem({ set_id: "other-set" }), OWNER),
      reviewRecallIdentity(storedItem({ question_id: OTHER_QUESTION, question: { ...storedItem().question, id: OTHER_QUESTION } }), OWNER),
      reviewRecallIdentity(storedItem({ attempt_id: OTHER_ORIGIN, origin_attempt_id: OTHER_ORIGIN }), OWNER),
      reviewRecallIdentity(storedItem({ source_version: 2, schedule_source_version: 2 }), OWNER),
      reviewRecallIdentity(storedItem({ series_id: "other-course" }), OWNER),
      reviewRecallIdentity(storedItem({ video_id: "other-lesson" }), OWNER)];
    expect(new Set([original, ...alternatives].map((identity) => identity.storageKey)).size).toBe(9);
    const storage = memoryStorage([[original.storageKey, encodeReviewRecallDraft(original, "Only owner A and original baseline.")]]);
    for (const identity of alternatives) expect(readReviewRecallDraft(storage, identity)).toEqual({ answer: "", error: "" });
    expect(readReviewRecallDraft(storage, original).answer).toBe("Only owner A and original baseline.");
    expect(reviewRecallIdentity(storedItem(), { workspace_id: "a:b", actor_id: "c" }).storageKey)
      .not.toBe(reviewRecallIdentity(storedItem(), { workspace_id: "a", actor_id: "b:c" }).storageKey);
  });

  it("preserves exact recall Unicode and code without consuming or overwriting an ordinary practice draft", () => {
    const identity = reviewRecallIdentity(storedItem(), OWNER);
    const ordinaryKey = `vsummary.practice.draft:course-1:lesson-1:${SET_ID}`;
    const ordinary = JSON.stringify({ [QUESTION_ID]: "Ordinary private practice draft." });
    const storage = memoryStorage([[ordinaryKey, ordinary]]);
    expect(readReviewRecallDraft(storage, identity)).toEqual({ answer: "", error: "" });
    const answer = "  重新回忆：汉字 👩🏽‍💻 e\u0301\r\n```python\r\n    result = '完整\t文本'\r\n```\r\n尾部不裁切  ";
    storage.setItem(identity.storageKey, encodeReviewRecallDraft(identity, answer));
    expect(readReviewRecallDraft(storage, identity).answer).toBe(answer);
    expect(storage.data.get(ordinaryKey)).toBe(ordinary);
    expect(storage.removeItem).not.toHaveBeenCalled();
  });

  it.each(["invalid JSON", "wrong identity", "extra field", "too long", "wrong schema"])
    ("preserves but does not adopt a malformed saved recall draft: %s", (kind) => {
      const identity = reviewRecallIdentity(storedItem(), OWNER);
      const value = { schema_version: 1, identity: identity.fingerprint, answer: "Synthetic previous recall." };
      if (kind === "wrong identity") value.identity = "another-owner-or-question";
      if (kind === "extra field") value.reference_answer = "PRIVATE_SYNTHETIC_REFERENCE";
      if (kind === "too long") value.answer = "长".repeat(10001);
      if (kind === "wrong schema") value.schema_version = 2;
      const raw = kind === "invalid JSON" ? "{broken" : JSON.stringify(value);
      const storage = memoryStorage([[identity.storageKey, raw]]);
      expect(readReviewRecallDraft(storage, identity)).toMatchObject({ answer: "", error: expect.any(String) });
      expect(readReviewRecallDraft(storage, identity).error).not.toBe("");
      expect(storage.data.get(identity.storageKey)).toBe(raw);
      expect(storage.setItem).not.toHaveBeenCalled();
      expect(storage.removeItem).not.toHaveBeenCalled();
    });

  it("does not adopt a prior draft after the exact question changes under the same storage key", () => {
    const original = reviewRecallIdentity(storedItem(), OWNER);
    const changed = reviewRecallIdentity(storedItem({ question: { ...storedItem().question, prompt: "不同题干，不猜同义。" } }), OWNER);
    expect(changed.storageKey).toBe(original.storageKey);
    expect(changed.fingerprint).not.toBe(original.fingerprint);
    const raw = encodeReviewRecallDraft(original, "Old question recall.");
    const storage = memoryStorage([[original.storageKey, raw]]);
    expect(readReviewRecallDraft(storage, changed).answer).toBe("");
    expect(storage.data.get(original.storageKey)).toBe(raw);
    expect(() => encodeReviewRecallDraft(original, "长".repeat(10001))).toThrow();
  });
});

describe("synthetic exact saved explanation normalization", () => {
  it("preserves the entire original answer, reference and feedback including long Unicode and code", () => {
    const data = fixture();
    const longAnswer = "  \r\n```python\r\ndef combine(values):\r\n    return sum(values)\r\n```\r\n"
      + "汉字，条件与推理；👩🏽‍💻 e\u0301 零宽\u200d连接\t\r\n".repeat(700) + "完整原回答尾部 END-OF-SYNTHETIC-ANSWER  ";
    expect(longAnswer.length).toBeGreaterThan(10000);
    data.attempt.answers[0].answer = longAnswer;
    data.attempt.answers[0].reference_answer = `Full reference\r\n${longAnswer}`;
    data.attempt.answers[0].feedback = `Full feedback\r\n${longAnswer}`;
    const result = normalizeReviewRecall(data.practiceSet, data.attempt, data.item, data.owner);
    expect(result.answer).toBe(longAnswer);
    expect(result.referenceAnswer).toBe(data.attempt.answers[0].reference_answer);
    expect(result.feedback).toBe(data.attempt.answers[0].feedback);
    expect(result.citations).toEqual(data.attempt.answers[0].citations);
    expect(result).toMatchObject({ attemptId: ORIGIN_ID, sourceVersion: 1, historical: false });
    expect(result).not.toHaveProperty("score");
    expect(result).not.toHaveProperty("mastery");
    expect(JSON.stringify(result)).not.toContain("Other private synthetic answer.");
  });

  it.each([
    ["foreign set", (data) => { data.practiceSet.id = "other-set"; }],
    ["unfinished set", (data) => { data.practiceSet.status = "running"; }],
    ["different source", (data) => { data.practiceSet.source_version = 2; }],
    ["missing source", (data) => { delete data.practiceSet.source_version; }],
    ["foreign set owner", (data) => { data.practiceSet.scope = OTHER_OWNER; }],
    ["foreign set workspace", (data) => { data.practiceSet.scope.workspace_id = "other-workspace"; }],
    ["foreign attempt owner", (data) => { data.attempt.scope = OTHER_OWNER; }],
    ["foreign attempt workspace", (data) => { data.attempt.scope.workspace_id = "other-workspace"; }],
    ["different attempt", (data) => { data.attempt.id = OTHER_ORIGIN; }],
    ["different origin echo", (data) => { data.attempt.attempt_id = OTHER_ORIGIN; }],
    ["different attempt set", (data) => { data.attempt.set_id = "other-set"; }],
    ["unfinished attempt", (data) => { data.attempt.status = "running"; }],
    ["origin not in set", (data) => { data.practiceSet.attempts[0].id = OTHER_ORIGIN; }],
    ["origin summary status differs", (data) => { data.practiceSet.attempts[0].status = "failed"; }],
    ["duplicate questions", (data) => { data.practiceSet.questions.push(clone(data.practiceSet.questions[0])); }],
    ["duplicate answers", (data) => { data.attempt.answers.push(clone(data.attempt.answers[0])); }],
    ["duplicate summaries", (data) => { data.practiceSet.attempts.push(clone(data.practiceSet.attempts[0])); }],
    ["missing target question", (data) => { data.practiceSet.questions.shift(); }],
    ["missing target answer", (data) => { data.attempt.answers.shift(); }],
    ["unknown extra answer", (data) => { data.attempt.answers.push({ question_id: "unrelated", answer: "Not a member." }); }],
    ["changed question", (data) => { data.practiceSet.questions[0].prompt = "Another prompt with the same ID."; }],
    ["wrong result question type", (data) => { data.attempt.answers[0].question_type = "single_choice"; }],
    ["blank answer", (data) => { data.attempt.answers[0].answer = " \r\n "; }],
    ["non-text answer", (data) => { data.attempt.answers[0].answer = {}; }],
    ["invalid questions container", (data) => { data.practiceSet.questions = {}; }],
    ["invalid answers container", (data) => { data.attempt.answers = {}; }],
    ["invalid summaries container", (data) => { data.practiceSet.attempts = {}; }],
  ])("rejects mismatched membership or saved identity: %s", (_label, mutate) => {
    const data = fixture();
    mutate(data);
    expect(() => normalizeReviewRecall(data.practiceSet, data.attempt, data.item, data.owner)).toThrow(/不匹配|不猜/);
  });

  it("returns the fixed original record with a historical notice when a later attempt or source now exists", () => {
    const data = fixture();
    data.practiceSet.stale = true;
    data.practiceSet.attempts.unshift({ id: OTHER_ORIGIN, status: "succeeded" });
    const result = normalizeReviewRecall(data.practiceSet, data.attempt, data.item, data.owner);
    expect(result.historical).toBe(true);
    expect(result.attemptId).toBe(ORIGIN_ID);
    expect(result.answer).toBe(data.attempt.answers[0].answer);
    expect(result.notice).toMatch(/原记录|没有重新绑定/);
    expect(data.item.origin_attempt_id).toBe(ORIGIN_ID);
  });
});

describe("synthetic lazy recall reads and optional storage", () => {
  it("starts empty without automatic GET or prefilled ordinary practice answers", async () => {
    const current = setup();
    const ordinaryKey = `vsummary.practice.draft:course-1:lesson-1:${SET_ID}`;
    const ordinary = JSON.stringify({ [QUESTION_ID]: "Ordinary draft must not prefill recall." });
    current.storage.data.set(ordinaryKey, ordinary);
    const mounted = renderHook(useReviewRecall, { initialProps: current.props });
    expect(mounted.result.current.answer).toBe("");
    expect(mounted.result.current.comparison).toBeNull();
    expect(mounted.result.current.status).toBe("idle");
    expect(current.api.loadPracticeSet).not.toHaveBeenCalled();
    expect(current.api.loadPracticeAttempt).not.toHaveBeenCalled();
    act(() => mounted.result.current.updateAnswer(" \r\n "));
    await act(async () => expect(await mounted.result.current.reveal()).toBe(false));
    expect(current.api.loadPracticeSet).not.toHaveBeenCalled();
    expect(current.storage.getItem.mock.calls.every(([key]) => key.startsWith("vsummary.practice.recall:"))).toBe(true);
    expect(current.storage.data.get(ordinaryKey)).toBe(ordinary);
    expectNoWrites(current.api);
  });

  it("starts exactly two parallel GETs after nonempty explicit reveal, coalesces clicks and caches a successful explanation", async () => {
    const current = setup();
    const setRead = deferred();
    const attemptRead = deferred();
    current.api.loadPracticeSet.mockImplementationOnce(() => setRead.promise);
    current.api.loadPracticeAttempt.mockImplementationOnce(() => attemptRead.promise);
    const mounted = renderHook(useReviewRecall, { initialProps: current.props });
    act(() => mounted.result.current.updateAnswer("My independent recalled reasoning."));
    expect(current.api.loadPracticeSet).not.toHaveBeenCalled();
    let operation;
    act(() => { operation = mounted.result.current.reveal(); });
    expect(current.api.loadPracticeSet).toHaveBeenCalledExactlyOnceWith("course-1", "lesson-1", SET_ID);
    expect(current.api.loadPracticeAttempt).toHaveBeenCalledExactlyOnceWith("course-1", "lesson-1", SET_ID, ORIGIN_ID);
    expect(mounted.result.current.status).toBe("loading");
    await act(async () => expect(await mounted.result.current.reveal()).toBe(false));
    await act(async () => { setRead.resolve(current.data.practiceSet); await setRead.promise; });
    expect(mounted.result.current.status).toBe("loading");
    expect(mounted.result.current.comparison).toBeNull();
    await act(async () => { attemptRead.resolve(current.data.attempt); expect(await operation).toBe(true); });
    expect(mounted.result.current.status).toBe("ready");
    expect(mounted.result.current.answer).toBe("My independent recalled reasoning.");
    expect(mounted.result.current.comparison.answer).toBe(current.data.attempt.answers[0].answer);
    act(() => mounted.result.current.updateAnswer("A revised independent recall, not a new grade."));
    await act(async () => expect(await mounted.result.current.reveal()).toBe(true));
    expect(current.api.loadPracticeSet).toHaveBeenCalledOnce();
    expect(current.api.loadPracticeAttempt).toHaveBeenCalledOnce();
    expectNoWrites(current.api);
  });

  it("keeps inactive recall unavailable without reading, saving, or creating substitute explanations", async () => {
    const current = setup(storedItem({ schedule_active: false }));
    const mounted = renderHook(useReviewRecall, { initialProps: current.props });
    expect(mounted.result.current.available).toBe(false);
    act(() => mounted.result.current.updateAnswer("Must not attach to an inactive baseline."));
    await act(async () => expect(await mounted.result.current.reveal()).toBe(false));
    expect(mounted.result.current.answer).toBe("");
    expect(current.api.loadPracticeSet).not.toHaveBeenCalled();
    expect(current.storage.setItem).not.toHaveBeenCalled();
    expectNoWrites(current.api);
  });

  it.each([401, 403, 404, 500])("keeps a %s read failure recoverable by GET only while preserving independent input", async (status) => {
    const current = setup();
    current.api.loadPracticeSet.mockRejectedValueOnce({ status, message: "Synthetic read unavailable." });
    const mounted = renderHook(useReviewRecall, { initialProps: current.props });
    act(() => mounted.result.current.updateAnswer("Preserve my recalled explanation."));
    await act(async () => expect(await mounted.result.current.reveal()).toBe(false));
    expect(mounted.result.current.status).toBe("error");
    expect(mounted.result.current.comparison).toBeNull();
    expect(mounted.result.current.answer).toBe("Preserve my recalled explanation.");
    if ([401, 403].includes(status)) expect(mounted.result.current.error).toMatch(/账号|权限/);
    if (status === 404) expect(mounted.result.current.error).toMatch(/已删除|不可访问/);
    await act(async () => expect(await mounted.result.current.reveal()).toBe(true));
    expect(current.api.loadPracticeSet).toHaveBeenCalledTimes(2);
    expect(current.api.loadPracticeAttempt).toHaveBeenCalledTimes(2);
    expect(mounted.result.current.answer).toBe("Preserve my recalled explanation.");
    expectNoWrites(current.api);
  });

  it("refuses wrong-owner GET data, preserves the draft and only retries the exact original record", async () => {
    const current = setup();
    current.api.loadPracticeAttempt.mockResolvedValueOnce({ ...current.data.attempt, scope: OTHER_OWNER });
    const mounted = renderHook(useReviewRecall, { initialProps: current.props });
    act(() => mounted.result.current.updateAnswer("Do not replace this with another owner's answer."));
    await act(async () => expect(await mounted.result.current.reveal()).toBe(false));
    expect(mounted.result.current.comparison).toBeNull();
    expect(mounted.result.current.status).toBe("error");
    expect(mounted.result.current.answer).toBe("Do not replace this with another owner's answer.");
    await act(async () => expect(await mounted.result.current.reveal()).toBe(true));
    expect(current.api.loadPracticeAttempt.mock.calls.every((arguments_) => arguments_[3] === ORIGIN_ID)).toBe(true);
    expectNoWrites(current.api);
  });

  it("preserves page input after a storage quota failure without overwriting the old saved draft", async () => {
    const current = setup();
    const identity = reviewRecallIdentity(current.data.item, OWNER);
    const original = encodeReviewRecallDraft(identity, "Previously stored recall.");
    current.storage.data.set(identity.storageKey, original);
    current.storage.setItem.mockImplementation(() => { throw Object.assign(new Error("Synthetic quota exceeded."), { name: "QuotaExceededError" }); });
    const mounted = renderHook(useReviewRecall, { initialProps: current.props });
    act(() => mounted.result.current.updateAnswer("Current text must remain visible after quota failure 👩🏽‍💻."));
    expect(mounted.result.current.answer).toBe("Current text must remain visible after quota failure 👩🏽‍💻.");
    expect(mounted.result.current.storageError).toMatch(/复制|保留/);
    expect(current.storage.data.get(identity.storageKey)).toBe(original);
    await act(async () => expect(await mounted.result.current.reveal()).toBe(true));
    expect(mounted.result.current.answer).toBe("Current text must remain visible after quota failure 👩🏽‍💻.");
    expect(current.storage.removeItem).not.toHaveBeenCalled();
    expectNoWrites(current.api);
  });

  it("does not truncate an oversized edit or silently replace the current valid input", () => {
    const current = setup();
    const mounted = renderHook(useReviewRecall, { initialProps: current.props });
    act(() => mounted.result.current.updateAnswer("Keep this complete valid draft."));
    const writes = current.storage.setItem.mock.calls.length;
    act(() => mounted.result.current.updateAnswer("长".repeat(10001)));
    expect(mounted.result.current.answer).toBe("Keep this complete valid draft.");
    expect(current.storage.setItem).toHaveBeenCalledTimes(writes);
    expect(current.api.loadPracticeSet).not.toHaveBeenCalled();
  });
});

describe("synthetic recall A → B → A and unmount fences", () => {
  it.each(["success", "error"])("does not publish an old API A %s after returning from B to the same API A object", async (outcome) => {
    const first = setup();
    const second = setup();
    const oldSet = deferred();
    const oldAttempt = deferred();
    first.api.loadPracticeSet.mockImplementationOnce(() => oldSet.promise);
    first.api.loadPracticeAttempt.mockImplementationOnce(() => oldAttempt.promise);
    const mounted = renderHook(useReviewRecall, { initialProps: first.props });
    act(() => mounted.result.current.updateAnswer("Independent recall before changing API."));
    let oldOperation;
    act(() => { oldOperation = mounted.result.current.reveal(); });
    mounted.rerender({ ...first.props, api: second.api });
    expect(mounted.result.current.comparison).toBeNull();
    expect(second.api.loadPracticeSet).not.toHaveBeenCalled();
    mounted.rerender(first.props);
    expect(mounted.result.current.comparison).toBeNull();
    await act(async () => expect(await mounted.result.current.reveal()).toBe(true));
    const correct = mounted.result.current.comparison;
    await act(async () => {
      oldSet.resolve(first.data.practiceSet);
      if (outcome === "error") oldAttempt.reject({ status: 403, message: "Old private API error." });
      else oldAttempt.resolve({ ...first.data.attempt, answers: [{ ...first.data.attempt.answers[0], answer: "Old API A private explanation." }] });
      expect(await oldOperation).toBe(false);
    });
    expect(mounted.result.current.comparison).toBe(correct);
    expect(mounted.result.current.error).toBe("");
    expect(mounted.result.current.status).toBe("ready");
    expect(first.api.loadPracticeSet).toHaveBeenCalledTimes(2);
    expect(first.api.loadPracticeAttempt).toHaveBeenCalledTimes(2);
    expectNoWrites(first.api);
  });

  it.each(["success", "error"])("does not publish an old actor A %s after A → B → A on the same API", async (outcome) => {
    const current = setup();
    const oldSet = deferred();
    const oldAttempt = deferred();
    current.api.loadPracticeSet.mockImplementationOnce(() => oldSet.promise);
    current.api.loadPracticeAttempt.mockImplementationOnce(() => oldAttempt.promise);
    const mounted = renderHook(useReviewRecall, { initialProps: current.props });
    act(() => mounted.result.current.updateAnswer("Only actor A's independent recall."));
    let oldOperation;
    act(() => { oldOperation = mounted.result.current.reveal(); });
    mounted.rerender({ ...current.props, owner: OTHER_OWNER });
    expect(mounted.result.current.answer).toBe("");
    expect(mounted.result.current.comparison).toBeNull();
    mounted.rerender(current.props);
    expect(mounted.result.current.answer).toBe("Only actor A's independent recall.");
    await act(async () => expect(await mounted.result.current.reveal()).toBe(true));
    const correct = mounted.result.current.comparison;
    await act(async () => {
      oldSet.resolve(current.data.practiceSet);
      if (outcome === "error") oldAttempt.reject({ status: 401, message: "Old actor A authentication error." });
      else oldAttempt.resolve({ ...current.data.attempt, answers: [{ ...current.data.attempt.answers[0], answer: "Late private actor A answer." }] });
      expect(await oldOperation).toBe(false);
    });
    expect(mounted.result.current.comparison).toBe(correct);
    expect(mounted.result.current.answer).toBe("Only actor A's independent recall.");
    expect(mounted.result.current.error).toBe("");
    expectNoWrites(current.api);
  });

  it("does not let a callback captured for old A write after A → B → A", () => {
    const current = setup();
    const mounted = renderHook(useReviewRecall, { initialProps: current.props });
    act(() => mounted.result.current.updateAnswer("Keep current A draft."));
    const oldUpdate = mounted.result.current.updateAnswer;
    mounted.rerender({ ...current.props, owner: OTHER_OWNER });
    mounted.rerender(current.props);
    const writes = current.storage.setItem.mock.calls.length;
    act(() => oldUpdate("Stale captured callback must not overwrite A."));
    expect(mounted.result.current.answer).toBe("Keep current A draft.");
    expect(current.storage.setItem).toHaveBeenCalledTimes(writes);
  });

  it("keeps exact origin and source drafts isolated when the baseline changes and later returns", () => {
    const current = setup();
    const mounted = renderHook(useReviewRecall, { initialProps: current.props });
    act(() => mounted.result.current.updateAnswer("Origin A, source 1 recall."));
    const changed = storedItem({ origin_attempt_id: OTHER_ORIGIN, attempt_id: OTHER_ORIGIN, source_version: 2, schedule_source_version: 2 });
    mounted.rerender({ ...current.props, item: changed });
    expect(mounted.result.current.answer).toBe("");
    act(() => mounted.result.current.updateAnswer("Origin B, source 2 recall."));
    mounted.rerender(current.props);
    expect(mounted.result.current.answer).toBe("Origin A, source 1 recall.");
    expect(current.api.loadPracticeSet).not.toHaveBeenCalled();
    expect(current.api.loadPracticeAttempt).not.toHaveBeenCalled();
    expect(current.storage.data.size).toBe(2);
  });

  it("does not publish a late read after unmount or delete the independent local draft", async () => {
    const current = setup();
    const oldSet = deferred();
    current.api.loadPracticeSet.mockImplementationOnce(() => oldSet.promise);
    const mounted = renderHook(useReviewRecall, { initialProps: current.props });
    act(() => mounted.result.current.updateAnswer("Saved before unmount."));
    let operation;
    act(() => { operation = mounted.result.current.reveal(); });
    mounted.unmount();
    await act(async () => { oldSet.resolve(current.data.practiceSet); expect(await operation).toBe(false); });
    expect(current.storage.removeItem).not.toHaveBeenCalled();
    expect(readReviewRecallDraft(current.storage, reviewRecallIdentity(current.data.item, OWNER)).answer).toBe("Saved before unmount.");
    expectNoWrites(current.api);
  });
});
