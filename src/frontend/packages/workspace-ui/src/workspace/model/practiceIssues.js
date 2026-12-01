const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const STATES = new Set(["pending", "confirmed", "dismissed"]);
const TARGETS = new Set(["question", "reference", "grading"]);
const ACTIONS = new Set(["comment", "confirm", "dismiss", "reopen"]);
const ATTEMPT_STATUSES = new Set(["queued", "running", "retrying", "cancelling", "pending", "grading", "succeeded", "failed", "cancelled"]);
const PUBLIC_QUESTION_KEYS = new Set(["id", "prompt", "learning_objective", "max_score", "type", "options", "variant"]);
const apiIdentities = new WeakMap();
let nextApiIdentity = 0;
let apiSessionIdentity = null;

const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value) => typeof value === "string" && Boolean(value.trim());
const integer = (value, minimum = 1) => Number.isSafeInteger(value) && value >= minimum;
const timestamp = (value) => typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|\+00:00)$/.test(value)
  && Number.isFinite(Date.parse(value));
const identityText = (value, maximum) => text(value) && value === value.trim() && Array.from(value).length <= maximum && !/[\x00-\x1f\x7f]/.test(value);

function invalid(message = "核对记录格式或关联不完整，请重新读取；当前理由仍保留。", code = "practice_issue_invalid_response") {
  const failure = new Error(message);
  failure.code = code;
  throw failure;
}

function exactKeys(value, keys) {
  return record(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
}

export function normalizePracticeIssueId(value) {
  if (typeof value !== "string" || !UUID.test(value)) invalid("核对记录缺少有效的唯一编号，请重新读取。");
  return value.toLowerCase();
}

export function normalizePracticeIssueScope(value, expected = null) {
  if (!exactKeys(value, ["workspace_id", "actor_id"]) || !identityText(value.workspace_id, 26) || !identityText(value.actor_id, 128)) {
    invalid("无法确认核对记录所属的账号和工作区，请重新确认身份。");
  }
  const scope = { workspace_id: value.workspace_id, actor_id: value.actor_id };
  if (expected && (scope.workspace_id !== expected.workspace_id || scope.actor_id !== expected.actor_id)) {
    invalid("账号或工作区已变化，请重新确认身份后打开记录。", "practice_issue_scope_changed");
  }
  return scope;
}

export function normalizePracticeIssueBinding(value) {
  const scope = normalizePracticeIssueScope(value?.scope);
  if (!identityText(value.series_id, 26) || !identityText(value.video_id, 26) || !integer(value.source_version)) invalid();
  return { scope, series_id: value.series_id, video_id: value.video_id, set_id: normalizePracticeIssueId(value.set_id),
    question_id: normalizePracticeIssueId(value.question_id), attempt_id: value.attempt_id === null ? null : normalizePracticeIssueId(value.attempt_id),
    source_version: value.source_version };
}

export function getPracticeIssueApiIdentity(api) {
  try {
    const address = api?.resourceUrl?.("/api/learning/reader-preferences");
    if (typeof address === "string" && address.trim()) {
      const url = new URL(address, globalThis.location?.href || "http://localhost/");
      if (["http:", "https:"].includes(url.protocol)) return url.href;
    }
  } catch {
    // An unavailable endpoint never shares recovery records with another API object.
  }
  if (!api || typeof api !== "object") return "";
  if (!apiSessionIdentity) apiSessionIdentity = `${Date.now()}-${globalThis.performance?.timeOrigin ?? 0}`;
  if (!apiIdentities.has(api)) apiIdentities.set(api, `session-api-${apiSessionIdentity}-${++nextApiIdentity}`);
  return apiIdentities.get(api);
}

export function practiceIssueStorageKey(apiIdentity, binding) {
  const value = normalizePracticeIssueBinding(binding);
  if (!text(apiIdentity)) invalid();
  return `vsummary.practice.issues:${JSON.stringify([apiIdentity, value.scope.workspace_id, value.scope.actor_id,
    value.series_id, value.video_id, value.set_id, value.question_id, value.attempt_id, value.source_version])}`;
}

export function practiceIssueReasonError(value) {
  if (typeof value !== "string") return "请用文字说明疑问和依据。";
  const length = Array.from(value.trim()).length;
  return length < 3 ? "请至少写 3 个字，说明疑问或核对依据。" : length > 6000 ? "理由最多 6000 个字；超出的草稿仍保留，请整理后再提交。" : "";
}

export function practiceIssueActions(state) {
  return state === "pending" ? ["comment", "confirm", "dismiss"] : STATES.has(state) ? ["comment", "reopen"] : [];
}

export function hasPracticeIssueGrading(result) {
  return record(result) && (text(result.reference_answer) || text(result.feedback)
    || Array.isArray(result.rubric_scores) && result.rubric_scores.length > 0
    || record(result.rubric_scores) && Object.keys(result.rubric_scores).length > 0
    || Array.isArray(result.choice_feedback) && result.choice_feedback.length > 0
    || record(result.choice_feedback) && Object.keys(result.choice_feedback).length > 0
    || typeof result.score === "number" && Number.isFinite(result.score) && result.score >= 0
    || ["semantic_rubric", "answer_key"].includes(result.grading_method));
}

export function getPracticeIssueContext({ owner, seriesId, videoId, practiceSet, question, attempt = null }) {
  try {
    const scope = normalizePracticeIssueScope(owner);
    normalizePracticeIssueScope(practiceSet?.scope, scope);
    if (!Array.isArray(practiceSet.questions) || practiceSet.questions.filter((entry) => entry?.id === question?.id).length !== 1
      || !text(question?.prompt)) return null;
    const binding = normalizePracticeIssueBinding({ scope, series_id: seriesId, video_id: videoId, set_id: practiceSet.id,
      question_id: question.id, attempt_id: attempt === null ? null : attempt.id, source_version: practiceSet.source_version });
    if (attempt !== null) {
      normalizePracticeIssueScope(attempt.scope, scope);
      if (normalizePracticeIssueId(attempt.attempt_id) !== binding.attempt_id || normalizePracticeIssueId(attempt.set_id) !== binding.set_id
        || !ATTEMPT_STATUSES.has(attempt.status) || attempt.source_version !== undefined && attempt.source_version !== binding.source_version
        || Array.isArray(practiceSet.attempts) && practiceSet.attempts.filter((entry) => entry?.id === attempt.id).length > 1) return null;
    }
    const answers = Array.isArray(attempt?.answers) ? attempt.answers.filter((answer) => answer?.question_id === question.id) : [];
    const result = answers.length === 1 ? answers[0] : null;
    const referenceVisible = attempt?.status === "succeeded" && text(result?.answer) && hasPracticeIssueGrading(result);
    return { ...binding, reference_visible: Boolean(referenceVisible), question,
      targets: ["question", ...(referenceVisible && text(result.reference_answer) ? ["reference"] : []), ...(referenceVisible ? ["grading"] : [])] };
  } catch {
    return null;
  }
}

export function practiceIssueQuery(binding) {
  const value = normalizePracticeIssueBinding(binding);
  return { expected_workspace_id: value.scope.workspace_id, expected_actor_id: value.scope.actor_id,
    question_id: value.question_id, source_version: value.source_version, attempt_id: value.attempt_id };
}

export function normalizePracticeIssueRequest(value, binding, operation = "create") {
  const expected = normalizePracticeIssueBinding(binding);
  const fields = ["request_id", "expected_workspace_id", "expected_actor_id", "question_id", "source_version", "attempt_id", "reason",
    ...(operation === "create" ? ["target"] : ["expected_version", "action"])];
  if (!exactKeys(value, fields) || value.expected_workspace_id !== expected.scope.workspace_id || value.expected_actor_id !== expected.scope.actor_id
    || normalizePracticeIssueId(value.question_id) !== expected.question_id || value.source_version !== expected.source_version
    || (value.attempt_id === null ? null : normalizePracticeIssueId(value.attempt_id)) !== expected.attempt_id || practiceIssueReasonError(value.reason)) invalid();
  const request = { ...value, request_id: normalizePracticeIssueId(value.request_id), question_id: expected.question_id,
    attempt_id: expected.attempt_id, reason: value.reason.trim() };
  if (operation === "create") {
    if (!TARGETS.has(value.target) || value.target !== "question" && expected.attempt_id === null) invalid();
  } else if (!ACTIONS.has(operation) || value.action !== operation || !integer(value.expected_version)) invalid();
  return request;
}

function copyJson(value, depth = 0) {
  if (depth > 40) invalid();
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (Array.isArray(value)) return value.map((entry) => copyJson(entry, depth + 1));
  if (!record(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) invalid();
  return Object.fromEntries(Object.entries(value).map(([key, entry]) => {
    if (["__proto__", "prototype", "constructor"].includes(key)) invalid();
    return [key, copyJson(entry, depth + 1)];
  }));
}

function normalizeSnapshot(snapshot, issue, expected) {
  if (!exactKeys(snapshot, ["schema_version", "captured_at", "reference_visible", "practice", "question", "source_snapshot", "attempt"])
    || snapshot.schema_version !== 1 || snapshot.reference_visible !== issue.reference_visible
    || !timestamp(snapshot.captured_at) || Date.parse(snapshot.captured_at) !== Date.parse(issue.created_at)
    || !exactKeys(snapshot.practice, ["id", "title", "source_version"]) || normalizePracticeIssueId(snapshot.practice.id) !== issue.set_id
    || typeof snapshot.practice.title !== "string" || snapshot.practice.source_version !== issue.source_version
    || !record(snapshot.question) || normalizePracticeIssueId(snapshot.question.id) !== issue.question_id || !text(snapshot.question.prompt)
    || !["short_answer", "single_choice", "multiple_choice"].includes(snapshot.question.type === undefined ? "short_answer" : snapshot.question.type)
    || !integer(snapshot.question.max_score) || snapshot.question.learning_objective !== undefined && typeof snapshot.question.learning_objective !== "string"
    || snapshot.question.reference_answer !== undefined && typeof snapshot.question.reference_answer !== "string"
    || snapshot.question.options !== undefined && (!Array.isArray(snapshot.question.options)
      || snapshot.question.options.some((option) => !record(option) || !/^[A-F]$/.test(option.id) || !text(option.text))
      || new Set(snapshot.question.options.map((option) => option.id)).size !== snapshot.question.options.length)
    || expected?.question && (snapshot.question.prompt !== expected.question.prompt
      || snapshot.question.max_score !== expected.question.max_score)) invalid();
  if (issue.attempt_id === null) {
    if (snapshot.attempt !== null) invalid();
  } else if (!exactKeys(snapshot.attempt, ["id", "status", "answer", "result", "grading_version"])
    || normalizePracticeIssueId(snapshot.attempt.id) !== issue.attempt_id || !ATTEMPT_STATUSES.has(snapshot.attempt.status)
    || typeof snapshot.attempt.answer !== "string" || !(snapshot.attempt.grading_version === null || text(snapshot.attempt.grading_version))) invalid();
  if (!issue.reference_visible) {
    if (snapshot.source_snapshot !== null || snapshot.attempt?.result != null
      || Object.keys(snapshot.question).some((key) => !PUBLIC_QUESTION_KEYS.has(key))
      || snapshot.question.options !== undefined && (!Array.isArray(snapshot.question.options)
        || snapshot.question.options.some((option) => !exactKeys(option, ["id", "text"]) || !/^[A-F]$/.test(option.id) || !text(option.text)))
      || snapshot.question.variant !== undefined && (!exactKeys(snapshot.question.variant, ["focus_ids", "scenario"])
        || !Array.isArray(snapshot.question.variant.focus_ids) || snapshot.question.variant.focus_ids.some((identity) => !text(identity))
        || !text(snapshot.question.variant.scenario))) invalid("核对记录包含尚未显示的答案信息，已停止展示；请重新读取。");
  } else {
    const saved = snapshot.attempt;
    if (!record(snapshot.source_snapshot) || snapshot.source_snapshot.series_id !== issue.series_id
      || snapshot.source_snapshot.video_id !== issue.video_id || snapshot.source_snapshot.source_version !== issue.source_version
      || !Array.isArray(snapshot.source_snapshot.segments) || snapshot.source_snapshot.segments.length === 0) {
      invalid("核对依据不完整或来源版本不一致，请重新读取；原理由仍保留。");
    }
    if (!saved || saved.status !== "succeeded" || !text(saved.answer) || !record(saved.result)
      || normalizePracticeIssueId(saved.result.question_id) !== issue.question_id || saved.result.answer !== saved.answer
      || !hasPracticeIssueGrading(saved.result)
      || ["reference_answer", "feedback"].some((field) => saved.result[field] !== undefined && typeof saved.result[field] !== "string")
      || saved.result.score !== undefined && saved.result.score !== null && (typeof saved.result.score !== "number" || !Number.isFinite(saved.result.score))
      || saved.result.max_score !== undefined && saved.result.max_score !== null && (typeof saved.result.max_score !== "number" || !Number.isFinite(saved.result.max_score))
      || issue.target === "reference" && !text(saved.result.reference_answer)) invalid();
  }
  return copyJson(snapshot);
}

export function normalizePracticeIssueSummary(value, expected) {
  const binding = normalizePracticeIssueBinding(expected);
  if (!record(value) || !TARGETS.has(value.target) || !STATES.has(value.state) || !integer(value.version)
    || !timestamp(value.created_at) || !timestamp(value.updated_at) || Date.parse(value.updated_at) < Date.parse(value.created_at)
    || practiceIssueReasonError(value.reason) || value.resolution_authority !== "self" || typeof value.reference_visible !== "boolean") invalid();
  const ids = { id: normalizePracticeIssueId(value.id), set_id: normalizePracticeIssueId(value.set_id),
    question_id: normalizePracticeIssueId(value.question_id), attempt_id: value.attempt_id === null ? null : normalizePracticeIssueId(value.attempt_id) };
  if (ids.set_id !== binding.set_id || ids.question_id !== binding.question_id || ids.attempt_id !== binding.attempt_id
    || value.series_id !== binding.series_id || value.video_id !== binding.video_id || value.source_version !== binding.source_version
    || value.reference_visible && (binding.attempt_id === null || expected.reference_visible === false)
    || value.target !== "question" && !value.reference_visible) invalid();
  return { ...ids, series_id: value.series_id, video_id: value.video_id, source_version: value.source_version,
    target: value.target, state: value.state, version: value.version, reason: value.reason,
    created_at: value.created_at, updated_at: value.updated_at, resolution_authority: "self", reference_visible: value.reference_visible };
}

export function normalizePracticeIssue(value, expected) {
  const issue = normalizePracticeIssueSummary(value, expected);
  const snapshot = normalizeSnapshot(value.snapshot, issue, expected);
  if (!Array.isArray(value.events) || value.events.length !== issue.version) invalid();
  const seen = new Set();
  let state = "pending";
  const events = value.events.map((event, index) => {
    if (!exactKeys(event, ["id", "version", "action", "state", "reason", "actor_id", "created_at"]) || event.version !== index + 1
      || practiceIssueReasonError(event.reason) || event.actor_id !== expected.scope.actor_id || !timestamp(event.created_at)) invalid();
    const id = normalizePracticeIssueId(event.id);
    if (seen.has(id)) invalid();
    seen.add(id);
    if (index === 0) {
      if (event.action !== "report" || event.state !== "pending" || event.reason !== issue.reason) invalid();
    } else {
      if (!practiceIssueActions(state).includes(event.action)) invalid();
      state = event.action === "confirm" ? "confirmed" : event.action === "dismiss" ? "dismissed" : event.action === "reopen" ? "pending" : state;
      if (event.state !== state || Date.parse(event.created_at) < Date.parse(value.events[index - 1].created_at)) invalid();
    }
    return { id, version: event.version, action: event.action, state: event.state, reason: event.reason,
      actor_id: event.actor_id, created_at: event.created_at };
  });
  if (state !== issue.state || Date.parse(events[0].created_at) !== Date.parse(issue.created_at)
    || Date.parse(events.at(-1).created_at) !== Date.parse(issue.updated_at)) invalid();
  return { ...issue, snapshot, events };
}

export function normalizePracticeIssueEnvelope(value, expected, request = null, operation = null, issueId = null) {
  if (!record(value)) invalid();
  const scope = normalizePracticeIssueScope(value.scope, expected.scope);
  const issue = normalizePracticeIssue(value.issue, expected);
  if (issueId && issue.id !== normalizePracticeIssueId(issueId)) invalid();
  if (!request) return { scope, issue };
  const receipt = value.receipt;
  const normalized = normalizePracticeIssueRequest(request, expected, operation);
  if (!exactKeys(receipt, ["request_id", "operation", "version"]) || normalizePracticeIssueId(receipt.request_id) !== normalized.request_id
    || receipt.operation !== operation || !integer(receipt.version) || receipt.version > issue.version
    || receipt.version !== (operation === "create" ? 1 : normalized.expected_version + 1)) invalid("原提交收据与这次请求不一致，尚未确认保存结果；请检查原提交。");
  const event = issue.events[receipt.version - 1];
  if (event.action !== (operation === "create" ? "report" : operation) || event.reason !== normalized.reason
    || operation === "create" && issue.target !== normalized.target) invalid();
  return { scope, issue, receipt: { request_id: normalized.request_id, operation, version: receipt.version } };
}

export function normalizePracticeIssueLookup(value, expected, requestId, operation, issueId = null) {
  const response = normalizePracticeIssueEnvelope(value, expected, null, null, issueId);
  const id = normalizePracticeIssueId(requestId);
  const receipt = value.receipt;
  if (!exactKeys(receipt, ["request_id", "operation", "version"]) || normalizePracticeIssueId(receipt.request_id) !== id
    || receipt.operation !== operation || !["create", ...ACTIONS].includes(operation) || !integer(receipt.version)
    || receipt.version > response.issue.version || operation === "create" && receipt.version !== 1
    || operation !== "create" && receipt.version < 2
    || response.issue.events[receipt.version - 1].action !== (operation === "create" ? "report" : operation)) {
    invalid("原提交收据与记录历史不一致，尚未确认保存结果；请重新检查原提交。");
  }
  return { ...response, receipt: { request_id: id, operation, version: receipt.version } };
}

export function normalizePracticeIssuesPage(value, expected, { offset = 0, limit = 20 } = {}) {
  if (!record(value)) invalid();
  const scope = normalizePracticeIssueScope(value.scope, expected.scope);
  if (!integer(offset, 0) || !integer(limit) || limit > 50 || value.offset !== offset || value.limit !== limit
    || !Array.isArray(value.items) || value.items.length > limit || !integer(value.total, 0)
    || value.total < value.items.length || typeof value.has_more !== "boolean"
    || value.has_more !== (offset + value.items.length < value.total) || value.has_more && value.items.length === 0) invalid();
  const items = value.items.map((item) => normalizePracticeIssueSummary(item, expected));
  if (new Set(items.map((item) => item.id)).size !== items.length) invalid();
  return { scope, items, total: value.total, offset, limit, has_more: value.has_more };
}

export function emptyPracticeIssueLocal(identity) {
  return { schema_version: 1, identity, drafts: { new: { target: "question", reason: "" } }, pending: null, receipt: null };
}

function normalizeLocal(value, identity, binding) {
  if (!exactKeys(value, ["schema_version", "identity", "drafts", "pending", "receipt"]) || value.schema_version !== 1
    || value.identity !== identity || !record(value.drafts)) invalid();
  for (const [key, draft] of Object.entries(value.drafts)) {
    if (key !== "new") normalizePracticeIssueId(key);
    if (!exactKeys(draft, [key === "new" ? "target" : "action", "reason"]) || typeof draft.reason !== "string"
      || !(key === "new" ? TARGETS.has(draft.target) : ACTIONS.has(draft.action))) invalid();
  }
  if (value.pending !== null) {
    const pending = value.pending;
    if (!exactKeys(pending, ["request_id", "operation", "issue_id", "payload", "phase"])
      || !["uncertain", "rejected", "forbidden"].includes(pending.phase)
      || pending.request_id !== normalizePracticeIssueId(pending.request_id)
      || pending.operation === "create" && pending.issue_id !== null
      || pending.operation !== "create" && normalizePracticeIssueId(pending.issue_id) !== pending.issue_id) invalid();
    const request = normalizePracticeIssueRequest(pending.payload, binding, pending.operation);
    if (request.request_id !== pending.request_id || request.reason !== pending.payload.reason) invalid();
  }
  if (value.receipt !== null && (!exactKeys(value.receipt, ["request_id", "operation", "issue_id", "version"])
    || normalizePracticeIssueId(value.receipt.request_id) !== value.receipt.request_id
    || !["create", ...ACTIONS].includes(value.receipt.operation) || !integer(value.receipt.version)
    || normalizePracticeIssueId(value.receipt.issue_id) !== value.receipt.issue_id)) invalid();
  return value;
}

export function readPracticeIssueLocal(storage, identity, binding) {
  try {
    const serialized = storage.getItem(identity);
    return { local: serialized === null ? emptyPracticeIssueLocal(identity) : normalizeLocal(JSON.parse(serialized), identity, binding), error: "" };
  } catch {
    return { local: null, error: "无法可靠读取本地核对草稿和原提交记录。请恢复浏览器存储或检查记录；尚未发送新请求。" };
  }
}

export function writePracticeIssueLocal(storage, identity, binding, local, expectedRequestId, expectedLocal = null) {
  const latest = readPracticeIssueLocal(storage, identity, binding);
  if (latest.error) return { ...latest, saved: false };
  // Receipt merges must also reject draft changes that keep the same pending request UUID.
  if ((latest.local.pending?.request_id ?? null) !== expectedRequestId
    || expectedLocal && JSON.stringify(latest.local) !== JSON.stringify(expectedLocal)) return { ...latest, saved: false, conflict: true };
  try {
    normalizeLocal(local, identity, binding);
    const serialized = JSON.stringify(local);
    storage.setItem(identity, serialized);
    if (storage.getItem(identity) !== serialized) throw new Error("unconfirmed storage write");
    return { local, saved: true, error: "" };
  } catch {
    return { ...latest, saved: false, error: "核对草稿和原提交记录暂未可靠保存。请保持此页并恢复浏览器存储；尚未发送新的请求。" };
  }
}
