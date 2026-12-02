const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value) => typeof value === "string" && Boolean(value.trim());
const integer = (value, minimum = 1) => Number.isSafeInteger(value) && value >= minimum;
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
  return {
    scope,
    series_id: value.series_id,
    video_id: value.video_id,
    set_id: normalizePracticeIssueId(value.set_id),
    question_id: normalizePracticeIssueId(value.question_id),
    attempt_id: value.attempt_id === null ? null : normalizePracticeIssueId(value.attempt_id),
    source_version: value.source_version,
  };
}
