import { normalizePracticeIssueBinding, normalizePracticeIssueId, normalizePracticeIssueScope,
  normalizePracticeIssueSummary } from "./practiceIssues";

export const PRACTICE_ISSUE_STATE_LABELS = { pending: "待核对", confirmed: "本人已确认", dismissed: "本人暂不采纳", all: "全部记录" };
export const PRACTICE_ISSUE_TARGET_LABELS = { question: "题目表达", reference: "参考回答", grading: "评阅意见" };
const QUERY_KEYS = new Set(["expected_workspace_id", "expected_actor_id", "state", "series_id", "target", "created_from", "created_to", "limit", "cursor"]);
const BASE_SUMMARY_KEYS = ["id", "set_id", "question_id", "attempt_id", "series_id", "video_id", "source_version", "target", "state", "version", "reason",
  "created_at", "updated_at", "resolution_authority", "reference_visible"];
const NAVIGATION_DETAIL_KEYS = ["series_title", "video_title", "practice_title", "question_excerpt", "question_type", "question_number"];
const STATUS_KEYS = ["navigation_status", "answer_status"];
const LEGACY_SUMMARY_KEYS = [...BASE_SUMMARY_KEYS, ...NAVIGATION_DETAIL_KEYS];
const AVAILABLE_SUMMARY_KEYS = [...BASE_SUMMARY_KEYS, ...STATUS_KEYS, ...NAVIGATION_DETAIL_KEYS];
const UNAVAILABLE_SUMMARY_KEYS = [...BASE_SUMMARY_KEYS, ...STATUS_KEYS];
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
const exactKeys = (value, keys) => record(value) && Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));

function invalid(message = "核对清单的格式或关联不完整，请重新读取；没有切换到其他题目。", code = "practice_issue_inbox_invalid_response") {
  const failure = new Error(message);
  failure.code = code;
  throw failure;
}

export function practiceIssueTimestamp(value) {
  const match = typeof value === "string" && /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(?:Z|\+00:00)$/.exec(value);
  if (!match || match[1].startsWith("0000")) invalid("核对记录的保存时间不完整，请重新读取。");
  const fraction = (match[2] ?? "").padEnd(6, "0");
  const milliseconds = new Date(`${match[1]}.${fraction.slice(0, 3)}Z`);
  if (!Number.isFinite(milliseconds.getTime()) || milliseconds.toISOString().slice(0, 19) !== match[1]) invalid("核对记录包含无效的保存日期，请重新读取。");
  return `${match[1]}.${fraction}Z`;
}

function cursorValue(value) {
  if (typeof value !== "string" || !value || value.length > 2048 || !/^[A-Za-z0-9._~-]+$/.test(value)) {
    invalid("核对列表的分页位置无效，请重新加载清单。", "practice_issue_cursor_invalid");
  }
  return value;
}

export function normalizePracticeIssueInboxQuery(value) {
  if (!record(value) || Object.keys(value).some(key => !QUERY_KEYS.has(key))) invalid("核对清单的筛选参数不正确，请重新选择。");
  const scope = normalizePracticeIssueScope({ workspace_id: value.expected_workspace_id, actor_id: value.expected_actor_id });
  const state = value.state === undefined ? "pending" : value.state;
  const limit = value.limit === undefined ? 20 : value.limit;
  if (typeof state !== "string" || !Object.hasOwn(PRACTICE_ISSUE_STATE_LABELS, state) || !Number.isSafeInteger(limit) || limit < 1 || limit > 50) invalid("核对状态或分页大小不正确，请重新选择。");
  const query = { expected_workspace_id: scope.workspace_id, expected_actor_id: scope.actor_id, state, limit };
  if (value.series_id !== undefined) {
    if (typeof value.series_id !== "string" || !value.series_id || value.series_id !== value.series_id.trim()
      || Array.from(value.series_id).length > 26 || /[\x00-\x1f\x7f]/.test(value.series_id)) invalid("课程筛选缺少有效编号，请重新选择。");
    query.series_id = value.series_id;
  }
  if (value.target !== undefined) {
    if (typeof value.target !== "string" || !Object.hasOwn(PRACTICE_ISSUE_TARGET_LABELS, value.target)) invalid("疑问对象筛选不正确，请重新选择。");
    query.target = value.target;
  }
  for (const field of ["created_from", "created_to"]) if (value[field] !== undefined) query[field] = practiceIssueTimestamp(value[field]);
  if (query.created_from && query.created_to && query.created_from >= query.created_to) invalid("结束日期必须晚于开始日期，请重新选择。");
  if (value.cursor !== undefined) query.cursor = cursorValue(value.cursor);
  return query;
}

export function normalizePracticeIssueInboxItem(value, scope) {
  const isAvailable = exactKeys(value, AVAILABLE_SUMMARY_KEYS);
  const isUnavailable = !isAvailable && exactKeys(value, UNAVAILABLE_SUMMARY_KEYS);
  const isLegacy = !isAvailable && !isUnavailable && exactKeys(value, LEGACY_SUMMARY_KEYS);
  if (!isAvailable && !isUnavailable && !isLegacy) invalid();
  const binding = normalizePracticeIssueBinding({ ...value, scope });
  const summary = normalizePracticeIssueSummary(value, binding);
  if (practiceIssueTimestamp(value.updated_at) < practiceIssueTimestamp(value.created_at)) invalid();
  if (isUnavailable) {
    const expectedAnswerStatus = binding.attempt_id === null ? "unsubmitted" : "unavailable";
    if (value.navigation_status !== "unavailable" || value.answer_status !== expectedAnswerStatus) invalid();
    return { ...summary, navigation_status: "unavailable", answer_status: value.answer_status };
  }
  if (isAvailable) {
    const expectedAnswerStatus = binding.attempt_id === null ? "unsubmitted" : "submitted";
    if (value.navigation_status !== "available" || value.answer_status !== expectedAnswerStatus) invalid();
  }
  if ([["series_title", 512], ["video_title", 1024], ["practice_title", 512]].some(([key, maximum]) => typeof value[key] !== "string" || Array.from(value[key]).length > maximum)
    || typeof value.question_excerpt !== "string" || !value.question_excerpt.trim() || Array.from(value.question_excerpt).length > 240
    || !["short_answer", "single_choice", "multiple_choice"].includes(value.question_type)
    || !Number.isSafeInteger(value.question_number) || value.question_number < 1) invalid();
  const details = { series_title: value.series_title, video_title: value.video_title, practice_title: value.practice_title,
    question_excerpt: value.question_excerpt, question_type: value.question_type, question_number: value.question_number };
  return isAvailable
    ? { ...summary, navigation_status: "available", answer_status: value.answer_status, ...details }
    : { ...summary, ...details };
}

export function comparePracticeIssuePositions(first, second) {
  const firstTime = practiceIssueTimestamp(first.created_at);
  const secondTime = practiceIssueTimestamp(second.created_at);
  if (firstTime !== secondTime) return firstTime > secondTime ? -1 : 1;
  const firstId = normalizePracticeIssueId(first.id);
  const secondId = normalizePracticeIssueId(second.id);
  return firstId === secondId ? 0 : firstId > secondId ? -1 : 1;
}

export function normalizePracticeIssueInboxPage(value, expectedQuery) {
  const query = normalizePracticeIssueInboxQuery(expectedQuery);
  if (!exactKeys(value, ["scope", "items", "limit", "has_more", "next_cursor"])) invalid();
  const scope = normalizePracticeIssueScope(value.scope, { workspace_id: query.expected_workspace_id, actor_id: query.expected_actor_id });
  if (value.limit !== query.limit || !Array.isArray(value.items) || value.items.length > query.limit || typeof value.has_more !== "boolean"
    || value.has_more && value.items.length !== query.limit || !value.has_more && value.next_cursor !== null) invalid();
  const nextCursor = value.has_more ? cursorValue(value.next_cursor) : null;
  if (nextCursor !== null && nextCursor === query.cursor) invalid("核对清单返回了重复的分页位置，请重新加载。", "practice_issue_cursor_invalid");
  const items = value.items.map(item => normalizePracticeIssueInboxItem(item, scope));
  const seen = new Set();
  for (const [index, item] of items.entries()) {
    const savedAt = practiceIssueTimestamp(item.created_at);
    if (seen.has(item.id) || index > 0 && comparePracticeIssuePositions(items[index - 1], item) >= 0
      || query.state !== "all" && item.state !== query.state || query.series_id && item.series_id !== query.series_id
      || query.target && item.target !== query.target || query.created_from && savedAt < query.created_from
      || query.created_to && savedAt >= query.created_to) invalid();
    seen.add(item.id);
  }
  return { scope, items, limit: query.limit, has_more: value.has_more, next_cursor: nextCursor };
}

export function practiceIssueNavigation(item, scope) {
  const expected = normalizePracticeIssueScope(scope);
  const issue = normalizePracticeIssueInboxItem(item, expected);
  if (issue.navigation_status === "unavailable") {
    invalid("原题或作答记录已不可访问，无法跳转到原题；仍保留该记录的原始编号与理由。", "practice_issue_navigation_unavailable");
  }
  return { seriesId: issue.series_id, videoId: issue.video_id, toolId: "practice", practiceEntry: {
    strict: true, scope: expected, seriesId: issue.series_id, videoId: issue.video_id, setId: issue.set_id,
    questionId: issue.question_id, attemptId: issue.attempt_id, sourceVersion: issue.source_version,
    issueId: issue.id, mode: "history",
  } };
}

export function practiceIssueLocalDateRange(startValue, endValue) {
  function calendar(value, followingDay = false) {
    const match = typeof value === "string" && /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
    if (!match) invalid("请选择完整的开始和结束日期。");
    const [year, month, day] = match.slice(1).map(Number);
    const date = new Date(0);
    date.setFullYear(year, month - 1, day);
    date.setHours(0, 0, 0, 0);
    if (year < 1 || year > 9999 || date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) invalid("日期无效，请重新选择。");
    if (followingDay) date.setDate(date.getDate() + 1);
    if (date.getFullYear() > 9999) invalid("结束日期超出有效范围。");
    return practiceIssueTimestamp(date.toISOString());
  }
  const createdFrom = calendar(startValue);
  const createdTo = calendar(endValue, true);
  if (createdFrom >= createdTo) invalid("结束日期不能早于开始日期。");
  return { created_from: createdFrom, created_to: createdTo };
}
