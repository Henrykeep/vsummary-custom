import { readerScopeKey } from "./readerPreferencesApi";

function checkedScope(value, expected) {
  if (!readerScopeKey(expected) || readerScopeKey(value?.scope) !== readerScopeKey(expected)) {
    throw Object.assign(new Error("复习记录的账号或工作区无法确认，已停止操作；请重新确认账号后读取。"), { code: "review_scope_changed" });
  }
  return { workspace_id: value.scope.workspace_id, actor_id: value.scope.actor_id };
}

function scheduledDate(value) {
  return typeof value === "string" && /(?:Z|[+-]\d{2}:\d{2})$/.test(value) && Number.isFinite(Date.parse(value));
}

export function reviewPurpose(item) {
  return item?.purpose === undefined ? "remediation" : item.purpose;
}

function reviewMetadata(value, queued) {
  if (!["remediation", "retention"].includes(value.purpose) || typeof value.schedule_active !== "boolean"
    || !Number.isSafeInteger(value.source_version) || value.source_version < 1
    || (queued ? typeof value.origin_attempt_id !== "string" || !value.origin_attempt_id : value.origin_attempt_id !== null)) {
    throw new Error("复习用途、作答基线或来源版本无法确认，请重新读取；不会猜测安排状态。");
  }
}

export function normalizeReviewQueue(value, scope, filters = {}) {
  const confirmed = checkedScope(value, scope);
  if (!Array.isArray(value.items) || !Array.isArray(value.courses) || !Number.isSafeInteger(value.total) || value.total < 0
    || typeof value.has_more !== "boolean" || value.items.length > value.total) throw new Error("复习队列格式不完整，请重新读取。");
  for (const item of value.items) {
    if (!item || !["key", "set_id", "question_id", "series_id", "video_id"].every((key) => typeof item[key] === "string" && item[key])
      || !["series_title", "video_title"].every((key) => typeof item[key] === "string")
      || typeof item.question?.prompt !== "string" || !Array.isArray(item.weak_points) || !Array.isArray(item.citations)
      || typeof item.queued !== "boolean" || typeof item.is_due !== "boolean"
      || item.queued && (typeof item.id !== "string" || !item.id || !Number.isSafeInteger(item.version) || item.version < 1 || !scheduledDate(item.due_at))) {
      throw new Error("复习题目的身份、版本或时间无法确认，请重新读取。");
    }
    if (item.purpose !== undefined) {
      reviewMetadata(item, item.queued);
      const hasLatestAttempt = typeof item.attempt_id === "string" && Boolean(item.attempt_id.trim());
      if (item.attempt_id !== null && !hasLatestAttempt || item.question.id !== item.question_id
        || typeof item.retention_eligible !== "boolean"
        || !["weak", "consolidated", "needs_review", "unanswered", "pending", "stale"].includes(item.assessment_status)
        || (item.schedule_active || item.retention_eligible || ["weak", "consolidated"].includes(item.assessment_status)) && !hasLatestAttempt
        || item.retention_eligible && item.assessment_status !== "consolidated"
        || (item.queued ? !Number.isSafeInteger(item.schedule_source_version) || item.schedule_source_version < 1
          : item.schedule_source_version !== null || item.schedule_active || item.is_due)
        || item.schedule_active && (!item.queued || item.schedule_source_version !== item.source_version
          || (item.purpose === "retention" ? !item.retention_eligible || item.assessment_status !== "consolidated" || item.origin_attempt_id !== item.attempt_id
            : item.assessment_status !== "weak")) || item.is_due && !item.schedule_active) {
        throw new Error("复习安排与最新作答不一致，请重新读取；暂停的安排不会当作已到期或已掌握。");
      }
    } else if (["schedule_active", "source_version", "origin_attempt_id", "schedule_source_version", "retention_eligible"].some((key) => item[key] !== undefined)) {
      throw new Error("复习安排缺少明确用途，请重新读取；不会把不完整的新记录当作旧队列。");
    }
    if (filters.set_id && item.set_id !== filters.set_id || filters.series_id && item.series_id !== filters.series_id
      || filters.view === "retention" && (item.purpose === undefined
        || (!item.retention_eligible || item.assessment_status !== "consolidated") && !(item.queued && item.purpose === "retention"))) {
      throw new Error("读取结果与指定的练习范围或隔天检验用途不一致，请重新读取。");
    }
  }
  if (new Set(value.items.map((item) => item.key)).size !== value.items.length
    || value.courses.some((course) => typeof course?.id !== "string" || !course.id || typeof course.title !== "string")) {
    throw new Error("复习队列包含重复或无效记录，请重新读取。");
  }
  return { ...value, scope: confirmed };
}

export function normalizeReviewSchedule(value, item, scope, expected = null) {
  const confirmed = checkedScope(value, scope);
  if (typeof value.id !== "string" || !value.id || item.id && value.id !== item.id
    || value.set_id !== item.set_id || value.question_id !== item.question_id
    || !Number.isSafeInteger(value.version) || value.version < 1 || !scheduledDate(value.due_at)) {
    throw new Error("复习保存响应无法确认题目、版本或时间，请重新读取检查；不会自动再提交。");
  }
  const metadata = value.purpose !== undefined;
  if (metadata) reviewMetadata(value, true);
  else if (["schedule_active", "source_version", "origin_attempt_id"].some((key) => value[key] !== undefined)) {
    throw new Error("复习保存响应缺少明确用途，请重新读取检查。");
  }
  if ((item.purpose !== undefined || expected?.purpose === "retention") && !metadata
    || expected && metadata && (value.purpose !== expected.purpose || value.origin_attempt_id !== expected.origin_attempt_id
      || value.source_version !== expected.source_version)) {
    throw new Error("保存响应没有确认本次要求的用途、原作答与来源；请重新读取检查，不会自动重复保存。");
  }
  if (metadata && value.schedule_active && (typeof item.attempt_id !== "string" || !item.attempt_id.trim()
    || value.source_version !== item.source_version
    || (value.purpose === "retention" ? value.origin_attempt_id !== item.attempt_id
      || item.retention_eligible !== true || item.assessment_status !== "consolidated"
      : item.assessment_status !== "weak"))) {
    throw new Error("保存响应的生效状态与当前可靠作答无法核对，请重新读取检查；不会把暂停记录当作有效提醒。");
  }
  return { scope: confirmed, id: value.id, set_id: value.set_id, question_id: value.question_id,
    version: value.version, due_at: value.due_at, ...(metadata ? { purpose: value.purpose,
      origin_attempt_id: value.origin_attempt_id, source_version: value.source_version, schedule_active: value.schedule_active } : {}) };
}

export function normalizeReviewRemoval(value, item, scope) {
  checkedScope(value, scope);
  if (value.id !== item.id || value.removed !== true || value.version !== item.version) {
    throw new Error("移出队列的响应尚未确认，请重新读取检查；不会自动再次移出。");
  }
  return value;
}

export function normalizePracticeReviewFocus(value, practiceSet, attempt, scope) {
  checkedScope(practiceSet, scope);
  checkedScope(attempt, scope);
  checkedScope(value, scope);
  const questions = practiceSet.questions;
  if (!Array.isArray(questions) || !questions.every((question) => typeof question?.id === "string" && question.id
    && typeof question.prompt === "string" && question.prompt.trim()) || new Set(questions.map((question) => question.id)).size !== questions.length
    || attempt.id !== attempt.attempt_id || attempt.set_id !== practiceSet.id
    || value.set_id !== practiceSet.id || value.attempt_id !== attempt.id || value.source_version !== practiceSet.source_version
    || !Number.isSafeInteger(value.source_version) || value.source_version < 1 || !Array.isArray(value.points)
    || value.reason !== undefined && typeof value.reason !== "string") throw new Error("薄弱点与这次保存作答的关联无法确认，请重新读取。");
  const identifiers = new Set();
  for (const point of value.points) {
    const position = questions.findIndex((question) => question.id === point?.question_id);
    if (position < 0 || typeof point.point_id !== "string" || !point.point_id
      || point.focus_id !== `${point.question_id}:${point.point_id}` || identifiers.has(point.focus_id)
      || point.question_number !== position + 1 || typeof point.description !== "string" || !point.description.trim()
      || typeof point.queued !== "boolean" || (point.queued ? !["remediation", "retention"].includes(point.queued_purpose)
        || typeof point.queued_origin_attempt_id !== "string" || !point.queued_origin_attempt_id
        : point.queued_purpose !== null || point.queued_origin_attempt_id !== null)) {
      throw new Error("薄弱点的题目、用途或安排基线无法确认，请重新读取；不会猜测已安排补弱。");
    }
    identifiers.add(point.focus_id);
  }
  return value;
}

export function createReviewApi(fetchJson) {
  const json = (method, body) => ({ method, headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  return {
    loadReviewQueue: (filters = {}) => {
      const query = new URLSearchParams();
      for (const [key, value] of Object.entries(filters)) if (value !== undefined && value !== null && value !== "") query.set(key, String(value));
      return fetchJson(`/api/reviews${query.size ? `?${query}` : ""}`);
    },
    addReviewItem: (request) => fetchJson("/api/reviews", json("POST", request)),
    scheduleReviewItem: (reviewId, request) => fetchJson(`/api/reviews/${encodeURIComponent(reviewId)}`, json("PATCH", request)),
    removeReviewItem: (reviewId, expectedVersion, scope) => {
      const query = new URLSearchParams({ expected_version: String(expectedVersion) });
      if (scope) {
        query.set("expected_workspace_id", scope.workspace_id);
        query.set("expected_actor_id", scope.actor_id);
      }
      return fetchJson(`/api/reviews/${encodeURIComponent(reviewId)}?${query}`, { method: "DELETE" });
    },
  };
}
