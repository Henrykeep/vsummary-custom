import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, resolve } from "node:path";
import {
  createReviewApi,
  normalizePracticeReviewFocus,
  normalizeReviewQueue,
  normalizeReviewRemoval,
  normalizeReviewSchedule,
} from "../src/frontend/packages/workspace-ui/src/workspace/model/reviewApi.js";
import {
  encodeReviewRecallDraft,
  normalizeReviewRecall,
  readReviewRecallDraft,
  reviewRecallIdentity,
} from "../src/frontend/packages/workspace-ui/src/workspace/model/reviewRecall.js";

const inputPath = resolve(process.argv[2] || "");
const outputPath = resolve(process.argv[3] || "");
assert.ok(isAbsolute(process.argv[2] || "") && isAbsolute(process.argv[3] || ""));
assert.equal(dirname(inputPath), dirname(outputPath));
assert.ok(/^d:/i.test(inputPath) && /^d:/i.test(outputPath));
const payload = JSON.parse(readFileSync(inputPath, "utf8"));
assert.equal(payload.fixture_kind, "synthetic_engineering_contract_only");
assert.equal(payload.schema_version, 1);
const fingerprint = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const initialFingerprint = fingerprint(payload);
const checks = [];

async function check(name, operation) {
  try {
    await operation();
    checks.push({ name, passed: true });
  } catch (error) {
    checks.push({ name, passed: false, error: { name: error.name, message: error.message, stack: error.stack } });
  }
}

function body(name) {
  assert.ok(Object.hasOwn(payload.responses, name));
  return payload.responses[name].body;
}

function apiFor(name, conflict = false) {
  const recorded = payload.responses[name];
  const api = createReviewApi(async (path, options = {}) => {
    assert.equal(path, recorded.path, `Actual API wrapper path for ${name}`);
    assert.equal(options.method || "GET", recorded.method);
    assert.deepEqual(options.body === undefined ? null : JSON.parse(options.body), recorded.request);
    if (recorded.request !== null) assert.equal(options.headers?.["Content-Type"], "application/json");
    if (conflict) {
      const error = Object.assign(new Error(recorded.body.detail.message), {
        status: recorded.status, detail: recorded.body.detail,
      });
      throw error;
    }
    assert.ok(recorded.status >= 200 && recorded.status < 300);
    return recorded.body;
  });
  return api;
}

for (const contract of payload.cases.queues) {
  await check(`real GET queue: ${contract.name}`, async () => {
    const raw = await apiFor(contract.response).loadReviewQueue(contract.filters);
    assert.deepEqual(normalizeReviewQueue(raw, contract.scope, contract.filters), raw);
  });
}

for (const contract of payload.cases.schedules) {
  await check(`real mutation receipt: ${contract.name}`, async () => {
    const recorded = payload.responses[contract.response];
    const api = apiFor(contract.response, contract.current_conflict);
    const invoke = () => recorded.method === "POST"
      ? api.addReviewItem(recorded.request)
      : api.scheduleReviewItem(contract.item.id, recorded.request);
    let raw;
    if (contract.current_conflict) {
      const error = await invoke().then(() => assert.fail("Conflict must remain rejected"), (value) => value);
      assert.equal(error.status, 409);
      assert.equal(error.detail.code, "review_version_conflict");
      raw = error.detail.current;
    } else {
      raw = await invoke();
    }
    assert.equal(Object.hasOwn(raw, "attempt_id"), false, "Actual receipt is not a queue item or a guessed latest attempt");
    assert.deepEqual(normalizeReviewSchedule(raw, contract.item, contract.scope, contract.expected), raw);
  });
}

for (const contract of payload.cases.focuses) {
  await check(`real GET review focus: ${contract.name}`, () => {
    const raw = body(contract.response);
    assert.equal(normalizePracticeReviewFocus(raw, body(contract.set_response), body(contract.attempt_response), contract.scope), raw);
    for (const point of raw.points) {
      if (point.queued) {
        assert.ok(["remediation", "retention"].includes(point.queued_purpose));
        assert.ok(point.queued_origin_attempt_id);
      } else {
        assert.equal(point.queued_purpose, null);
        assert.equal(point.queued_origin_attempt_id, null);
      }
    }
  });
}

const recallIdentities = new Map();
for (const contract of payload.cases.recalls) {
  await check(`real GET original recall: ${contract.name}`, () => {
    const identity = reviewRecallIdentity(contract.item, contract.scope);
    assert.ok(identity);
    const normalized = normalizeReviewRecall(body(contract.set_response), body(contract.attempt_response), contract.item, contract.scope);
    assert.equal(normalized.answer, contract.expected.answer);
    assert.equal(normalized.referenceAnswer, contract.expected.reference_answer);
    assert.equal(normalized.feedback, contract.expected.feedback);
    assert.deepEqual(normalized.citations, contract.expected.citations);
    assert.equal(normalized.historical, contract.historical);
    assert.equal(normalized.attemptId, contract.item.origin_attempt_id);
    assert.equal(normalized.sourceVersion, contract.item.schedule_source_version);
    assert.ok(normalized.notice.includes(contract.historical ? "没有重新绑定、重新评分" : "不证明"));
    const encoded = encodeReviewRecallDraft(identity, normalized.answer);
    const storage = { getItem: (key) => key === identity.storageKey ? encoded : null };
    assert.deepEqual(readReviewRecallDraft(storage, identity), { answer: normalized.answer, error: "" });
    const previouslySeen = recallIdentities.get(identity.key);
    if (previouslySeen) assert.equal(previouslySeen, normalized.answer);
    recallIdentities.set(identity.key, normalized.answer);
  });
}

for (const contract of payload.cases.removals) {
  await check(`real DELETE confirmation: ${contract.name}`, async () => {
    const raw = await apiFor(contract.response).removeReviewItem(contract.item.id, contract.item.version, contract.scope);
    assert.equal(normalizeReviewRemoval(raw, contract.item, contract.scope), raw);
  });
}

await check("actual rolling remediation receipt accepts old origin and latest weak evidence", () => {
  const contract = payload.cases.schedules.find((item) => item.name === "rolling_remediation_date_only");
  const raw = body(contract.response);
  const item = contract.item;
  assert.equal(item.purpose, "remediation");
  assert.equal(item.assessment_status, "weak");
  assert.notEqual(item.origin_attempt_id, item.attempt_id);
  assert.equal(item.schedule_active, true);
  assert.equal(raw.schedule_active, true);
  assert.equal(raw.origin_attempt_id, item.origin_attempt_id);
  assert.equal(raw.version, item.version + 1);
  assert.deepEqual(normalizeReviewSchedule(raw, item, contract.scope, contract.expected), raw);
  assert.equal(reviewRecallIdentity(item, contract.scope), null);
});

for (const contract of payload.cases.presentation_refusals) {
  await check(`actual damaged-presentation GET and explicit write refusal: ${contract.name}`, () => {
    for (const name of [contract.queue_response, contract.retention_response]) {
      const raw = body(name);
      assert.deepEqual(normalizeReviewQueue(raw, contract.scope, { set_id: contract.item.set_id }), raw);
      assert.equal(raw.items.some((item) => contract.question_ids.includes(item.question_id)), false);
    }
    for (const name of [contract.post_response, contract.patch_response]) {
      const raw = body(name);
      assert.equal(payload.responses[name].status, 409);
      assert.equal(Object.hasOwn(raw.detail || {}, "current"), false);
      assert.throws(() => normalizeReviewSchedule(raw, contract.item, contract.scope));
    }
    if (contract.recall_presentation_rejected) {
      assert.throws(() => normalizeReviewRecall(body(contract.set_response), body(contract.attempt_response), contract.item, contract.scope));
    }
  });
}

await check("active receipts cannot adopt a suspended or contradictory current evidence baseline", () => {
  const rolling = payload.cases.schedules.find((item) => item.name === "rolling_remediation_date_only");
  const active = body(rolling.response);
  for (const properties of [{ attempt_id: null }, { assessment_status: "pending" }, { source_version: 2 }]) {
    assert.throws(() => normalizeReviewSchedule(active, { ...rolling.item, ...properties }, rolling.scope));
  }
  const retained = payload.cases.schedules.find((item) => item.name === "new_complete_explicit_rebind");
  for (const properties of [{ retention_eligible: false }, { assessment_status: "weak" }, { attempt_id: null },
    { attempt_id: body("original_attempt_graded").id }]) {
    assert.throws(() => normalizeReviewSchedule(body(retained.response), { ...retained.item, ...properties }, retained.scope));
  }
});

await check("actual null latest survives queue normalization only as paused", () => {
  const raw = body("null_latest_queue");
  const normalized = normalizeReviewQueue(raw, payload.scope);
  assert.equal(normalized.items.length, 2);
  for (const item of normalized.items) {
    assert.equal(item.attempt_id, null);
    assert.equal(item.assessment_status, "pending");
    assert.equal(item.schedule_active, false);
    assert.equal(item.retention_eligible, false);
    assert.equal(item.is_due, false);
    assert.equal(reviewRecallIdentity(item, payload.scope), null);
  }
});

for (const invalidLatest of [undefined, "", " ", false, 0, []]) {
  await check(`derived malformed latest never masquerades as actual null: ${JSON.stringify(invalidLatest)}`, () => {
    const raw = structuredClone(body("null_latest_queue"));
    raw.items[0].attempt_id = invalidLatest;
    assert.throws(() => normalizeReviewQueue(raw, payload.scope));
  });
}

for (const state of ["weak", "consolidated", "active", "eligible", "due"]) {
  await check(`derived null latest cannot claim ${state}`, () => {
    const raw = structuredClone(body("null_latest_queue"));
    if (state === "active") raw.items[0].schedule_active = true;
    else if (state === "eligible") raw.items[0].retention_eligible = true;
    else if (state === "due") raw.items[0].is_due = true;
    else raw.items[0].assessment_status = state;
    assert.throws(() => normalizeReviewQueue(raw, payload.scope));
  });
}

for (const name of ["pending_retention", "new_complete_queue", "third_weak_retention", "null_latest_retention", "stale_source_retention"]) {
  for (const item of body(name).items) {
    await check(`actual paused queue cannot open an active recall: ${name}/${item.question_id}`, () => {
      assert.equal(reviewRecallIdentity(item, payload.scope), null);
      assert.throws(() => normalizeReviewRecall(body("original_set_graded"), body("original_attempt_graded"), item, payload.scope));
    });
  }
}

await check("actual owner mismatch is rejected for queues and receipts", () => {
  assert.throws(() => normalizeReviewQueue(body("both_active_queue"), payload.other_scope), { code: "review_scope_changed" });
  assert.throws(() => normalizeReviewQueue(body("other_owner_empty_queue"), payload.scope), { code: "review_scope_changed" });
  const scheduled = payload.cases.schedules.find((contract) => contract.name === "add_retention");
  assert.throws(() => normalizeReviewSchedule(body(scheduled.response), scheduled.item, payload.other_scope), { code: "review_scope_changed" });
});

await check("actual focus cannot be paired with another saved attempt or owner", () => {
  assert.throws(() => normalizePracticeReviewFocus(body("original_focus_remediation"), body("pending_set"), body("pending_attempt"), payload.scope));
  assert.throws(() => normalizePracticeReviewFocus(body("original_focus_remediation"), body("original_set_graded"), body("original_attempt_graded"), payload.other_scope), { code: "review_scope_changed" });
});

await check("actual original recall rejects newer attempt, other source set and other owner", () => {
  const contract = payload.cases.recalls.find((item) => item.name === "original_active_recall");
  assert.throws(() => normalizeReviewRecall(body("new_complete_set"), body("new_complete_attempt"), contract.item, payload.scope));
  assert.throws(() => normalizeReviewRecall(body("choice_v2_set"), body("choice_v2_attempt"), contract.item, payload.scope));
  assert.throws(() => normalizeReviewRecall(body(contract.set_response), body(contract.attempt_response), contract.item, payload.other_scope));
});

await check("actual access and scope refusal bodies cannot be mistaken for receipts", () => {
  const contract = payload.cases.schedules.find((item) => item.name === "add_retention");
  for (const name of ["changed_owner_post_refused", "changed_owner_patch_refused", "other_owner_receipt_refused"]) {
    assert.throws(() => normalizeReviewSchedule(body(name), contract.item, payload.scope));
    assert.equal(Object.hasOwn(body(name).detail || {}, "current"), false);
  }
});

await check("normalization and original-history comparisons never mutate captured data", () => {
  assert.equal(fingerprint(payload), initialFingerprint);
  for (const [attemptId, saved] of Object.entries(payload.materials.attempts)) {
    for (const recorded of Object.values(payload.responses)) {
      if (recorded.status !== 200 || recorded.body?.attempt_id !== attemptId || !Array.isArray(recorded.body?.answers)) continue;
      for (const expected of saved.answers) {
        const actual = recorded.body.answers.find((answer) => answer.question_id === expected.question_id);
        assert.equal(actual?.answer, expected.answer);
      }
    }
  }
});

const failed = checks.filter((result) => !result.passed);
const report = {
  schema_version: 1,
  fixture_kind: payload.fixture_kind,
  counts: { passed: checks.length - failed.length, failed: failed.length, total: checks.length,
    actual_queue_cases: payload.cases.queues.length, actual_receipt_cases: payload.cases.schedules.length,
    actual_focus_cases: payload.cases.focuses.length, actual_recall_cases: payload.cases.recalls.length,
    actual_presentation_refusal_cases: payload.cases.presentation_refusals.length,
    distinct_recall_identities: recallIdentities.size, real_network_requests: 0, real_model_calls: 0 },
  checks,
  limitations: ["Synthetic in-memory real-route engineering contract, not human-reviewed semantic correctness.",
    "Malformed latest and contradictory-state tests are explicitly derived negative mutations, not backend responses."],
};
writeFileSync(outputPath, `${JSON.stringify(report, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
console.log(JSON.stringify({ fixture_kind: report.fixture_kind, counts: report.counts }));
if (failed.length) process.exitCode = 1;
