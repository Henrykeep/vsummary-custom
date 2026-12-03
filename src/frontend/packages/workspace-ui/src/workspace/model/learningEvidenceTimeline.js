import { normalizePracticeIssueId, normalizePracticeIssueScope } from "./practiceIssues";
import { practiceIssueLocalDateRange, practiceIssueTimestamp } from "./practiceIssueInbox";
import { savedReadingMarkNavigation } from "./savedContentNavigation";

export const LEARNING_EVIDENCE_STATE_ORDER = [
  "read",
  "explained_once",
  "applied_in_new_scenario",
  "retained_next_day",
  "pending_review",
];

export const LEARNING_EVIDENCE_STATE_LABELS = {
  all: "全部目标",
  read: "读过",
  explained_once: "一次讲清",
  applied_in_new_scenario: "换情景仍能运用",
  retained_next_day: "隔天仍能讲清",
  pending_review: "等待核对",
};

export const LEARNING_EVIDENCE_STATE_META = {
  read: {
    id: "read",
    label: "读过",
    category: "reading",
    countsAsMastery: false,
    description: "已有逐字稿摘录或视频阅读位置覆盖该知识目标锚点；仅表示读过，不代表掌握。",
  },
  explained_once: {
    id: "explained_once",
    label: "一次讲清",
    category: "mastery",
    countsAsMastery: true,
    description: "当前来源版本下的简答题独立作答已通过可靠评阅，且不存在待核对记录。",
  },
  applied_in_new_scenario: {
    id: "applied_in_new_scenario",
    label: "换情景仍能运用",
    category: "mastery",
    countsAsMastery: true,
    description: "换情景变式题已通过可靠评阅，且可追溯回原知识目标与评分点。",
  },
  retained_next_day: {
    id: "retained_next_day",
    label: "隔天仍能讲清",
    category: "mastery",
    countsAsMastery: true,
    description: "同一知识目标至少有两次间隔不少于 24 小时的可靠简答作答记录。",
  },
  pending_review: {
    id: "pending_review",
    label: "等待核对",
    category: "caution",
    countsAsMastery: false,
    description: "存在本人待核对记录或需人工复核的评阅，不计作可靠掌握。",
  },
};

export const LEARNING_EVIDENCE_SOURCE_STATUS_LABELS = {
  current: "当前版本",
  mixed: "部分来源过期",
  stale: "来源过期",
};

export const LEARNING_EVIDENCE_ASSESSMENT_LABELS = {
  consolidated: "已讲清",
  weak: "仍薄弱",
  needs_review: "需人工复核",
  stale: "来源已过期",
  pending: "待评阅",
  unanswered: "未作答",
};

export const LEARNING_EVIDENCE_ISSUE_TARGET_LABELS = {
  question: "题目表达",
  reference: "参考回答",
  grading: "评阅意见",
};

const QUERY_KEYS = new Set([
  "expected_workspace_id",
  "expected_actor_id",
  "state",
  "series_id",
  "created_from",
  "created_to",
  "limit",
  "cursor",
]);

const ITEM_KEYS = [
  "target_id",
  "family_id",
  "link_status",
  "objective",
  "question_excerpt",
  "series_id",
  "series_title",
  "video_id",
  "video_title",
  "source_version",
  "source_versions",
  "current_source_version",
  "source_status",
  "first_seen_at",
  "last_evidence_at",
  "anchors",
  "states",
  "stale_evidence",
  "practice_evidence",
  "superseded",
  "superseded_by",
  "changes_to_successor",
  "changes_from_predecessor",
  "same_anchor_targets",
];

const STATE_KEYS = [...LEARNING_EVIDENCE_STATE_ORDER];
const PAGE_KEYS = ["scope", "items", "limit", "has_more", "next_cursor"];
const ANCHOR_KEYS = ["start_seconds", "end_seconds", "quote_excerpt", "quote_sha256"];
const ANCHOR_PEER_KEYS = ["target_id", "objective_excerpt", "first_seen_at", "source_version"];
const DIFF_KEYS = [
  "from_target_id",
  "to_target_id",
  "source_version",
  "objective_changed",
  "added_anchors",
  "removed_anchors",
  "changed_anchors",
];

const FORBIDDEN_METRIC_KEYS = [
  "mastery_percent",
  "mastery_percentage",
  "mastery_score",
  "progress_percent",
  "completion_percent",
  "reliability_score",
];

const TARGET_ID_PATTERN = /^ktq?_[a-f0-9]{16,64}$/;
const FAMILY_ID_PATTERN = /^kf_[a-f0-9]{16,64}$/;
const SHA256_PATTERN = /^[a-f0-9]{64}$/;

const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const exactKeys = (value, keys) =>
  record(value) && Object.keys(value).length === keys.length && keys.every((key) => Object.hasOwn(value, key));
const finiteNumber = (value) => typeof value === "number" && Number.isFinite(value);
const positiveInt = (value) => Number.isSafeInteger(value) && value >= 1;
const identityText = (value, maximum) =>
  typeof value === "string"
  && Boolean(value)
  && value === value.trim()
  && Array.from(value).length <= maximum
  && !/[\x00-\x1f\x7f]/.test(value);

function invalid(message = "学习证据的格式或关联不完整，请重新读取；未展示猜测状态。", code = "learning_evidence_invalid_response") {
  const failure = new Error(message);
  failure.code = code;
  throw failure;
}

function cursorValue(value) {
  if (typeof value !== "string" || !value || value.length > 2048 || !/^[A-Za-z0-9._~-]+$/.test(value)) {
    invalid("学习证据的分页游标无效，请重新加载第一页。", "learning_evidence_cursor_invalid");
  }
  return value;
}

function normalizeTargetId(value) {
  if (typeof value !== "string" || !TARGET_ID_PATTERN.test(value)) invalid("知识目标编号格式不正确，请重新读取。");
  return value;
}

function normalizeFamilyId(value) {
  if (value === null) return null;
  if (typeof value !== "string" || !FAMILY_ID_PATTERN.test(value)) invalid("知识目标演进分组编号格式不正确，请重新读取。");
  return value;
}

function normalizeOptionalTimestamp(value) {
  return value === null || value === undefined ? null : practiceIssueTimestamp(value);
}

function normalizeAnchor(value) {
  if (!exactKeys(value, ANCHOR_KEYS)) invalid();
  if (!finiteNumber(value.start_seconds) || !finiteNumber(value.end_seconds)
    || value.start_seconds < 0 || value.end_seconds < value.start_seconds
    || typeof value.quote_excerpt !== "string" || !value.quote_excerpt.trim()
    || typeof value.quote_sha256 !== "string" || !SHA256_PATTERN.test(value.quote_sha256)) {
    invalid();
  }
  return {
    start_seconds: value.start_seconds,
    end_seconds: value.end_seconds,
    quote_excerpt: value.quote_excerpt,
    quote_sha256: value.quote_sha256,
  };
}

function normalizeAnchorDiff(value) {
  if (value === null) return null;
  if (!exactKeys(value, DIFF_KEYS)) invalid();
  if (!record(value.source_version) || !exactKeys(value.source_version, ["from", "to"])
    || !positiveInt(value.source_version.from) || !positiveInt(value.source_version.to)
    || typeof value.objective_changed !== "boolean"
    || !Array.isArray(value.added_anchors) || !Array.isArray(value.removed_anchors) || !Array.isArray(value.changed_anchors)) {
    invalid();
  }
  const changed = value.changed_anchors.map((entry) => {
    if (!exactKeys(entry, ["start_seconds", "end_seconds", "before", "after"])
      || !finiteNumber(entry.start_seconds) || !finiteNumber(entry.end_seconds)
      || entry.start_seconds < 0 || entry.end_seconds < entry.start_seconds) {
      invalid();
    }
    return {
      start_seconds: entry.start_seconds,
      end_seconds: entry.end_seconds,
      before: normalizeAnchor(entry.before),
      after: normalizeAnchor(entry.after),
    };
  });
  return {
    from_target_id: normalizeTargetId(value.from_target_id),
    to_target_id: normalizeTargetId(value.to_target_id),
    source_version: { from: value.source_version.from, to: value.source_version.to },
    objective_changed: value.objective_changed,
    added_anchors: value.added_anchors.map(normalizeAnchor),
    removed_anchors: value.removed_anchors.map(normalizeAnchor),
    changed_anchors: changed,
  };
}

function normalizeAnchorPeer(value) {
  if (!exactKeys(value, ANCHOR_PEER_KEYS)
    || typeof value.objective_excerpt !== "string" || !value.objective_excerpt.trim()
    || !positiveInt(value.source_version)) {
    invalid();
  }
  return {
    target_id: normalizeTargetId(value.target_id),
    objective_excerpt: value.objective_excerpt,
    first_seen_at: practiceIssueTimestamp(value.first_seen_at),
    source_version: value.source_version,
  };
}

function normalizeAttemptNavigation(value) {
  if (!exactKeys(value, ["set_id", "question_id", "attempt_id", "source_version"])
    || !positiveInt(value.source_version)) {
    invalid();
  }
  return {
    set_id: normalizePracticeIssueId(value.set_id),
    question_id: normalizePracticeIssueId(value.question_id),
    attempt_id: normalizePracticeIssueId(value.attempt_id),
    source_version: value.source_version,
  };
}

function normalizeAttemptEvidence(value, expectedKind = "attempt") {
  if (!record(value) || value.kind !== expectedKind) invalid();
  if (FORBIDDEN_METRIC_KEYS.some((key) => Object.hasOwn(value, key))) invalid();
  const navigation = normalizeAttemptNavigation(value.navigation);
  const setId = normalizePracticeIssueId(value.set_id);
  const questionId = normalizePracticeIssueId(value.question_id);
  const attemptId = normalizePracticeIssueId(value.attempt_id);
  if (setId !== navigation.set_id || questionId !== navigation.question_id
    || attemptId !== navigation.attempt_id || value.source_version !== navigation.source_version) {
    invalid();
  }
  if (!["short_answer", "single_choice", "multiple_choice"].includes(value.question_type)
    || !Object.hasOwn(LEARNING_EVIDENCE_ASSESSMENT_LABELS, value.assessment_status)
    || (value.score !== null && value.score !== undefined && !finiteNumber(value.score))
    || (value.max_score !== null && value.max_score !== undefined && !finiteNumber(value.max_score))
    || typeof value.stale !== "boolean" || typeof value.reliable !== "boolean"
    || !Array.isArray(value.anchors)) {
    invalid();
  }
  if (value.question_number !== undefined && !positiveInt(value.question_number)) invalid();
  const base = {
    kind: expectedKind,
    set_id: setId,
    question_id: questionId,
    attempt_id: attemptId,
    job_id: value.job_id == null ? null : String(value.job_id),
    source_version: value.source_version,
    question_type: value.question_type,
    question_number: value.question_number ?? null,
    created_at: normalizeOptionalTimestamp(value.created_at),
    assessment_status: value.assessment_status,
    score: value.score ?? null,
    max_score: value.max_score ?? null,
    anchors: value.anchors.map(normalizeAnchor),
    stale: value.stale,
    reliable: value.reliable,
    reason: typeof value.reason === "string" ? value.reason : null,
    counts_as_explanation: value.counts_as_explanation === false ? false : undefined,
    navigation,
  };
  if (expectedKind === "applied") {
    if (typeof value.focus_id !== "string" || !value.focus_id.trim()) invalid();
    return {
      ...base,
      origin_set_id: value.origin_set_id ? normalizePracticeIssueId(value.origin_set_id) : null,
      origin_question_id: value.origin_question_id ? normalizePracticeIssueId(value.origin_question_id) : null,
      focus_id: value.focus_id,
      scenario: typeof value.scenario === "string" ? value.scenario : "",
    };
  }
  return base;
}

function normalizeIssueEvidence(value) {
  if (!record(value) || value.kind !== "issue") invalid();
  if (!record(value.navigation) || !exactKeys(value.navigation, ["issue_id", "set_id", "question_id", "attempt_id"])) invalid();
  const issueId = normalizePracticeIssueId(value.issue_id);
  const setId = normalizePracticeIssueId(value.set_id);
  const questionId = normalizePracticeIssueId(value.question_id);
  const attemptId = value.attempt_id === null ? null : normalizePracticeIssueId(value.attempt_id);
  if (normalizePracticeIssueId(value.navigation.issue_id) !== issueId
    || normalizePracticeIssueId(value.navigation.set_id) !== setId
    || normalizePracticeIssueId(value.navigation.question_id) !== questionId
    || (value.navigation.attempt_id === null ? null : normalizePracticeIssueId(value.navigation.attempt_id)) !== attemptId
    || !positiveInt(value.source_version)
    || value.reliable !== false) {
    invalid();
  }
  if (value.target !== null && value.target !== undefined && !Object.hasOwn(LEARNING_EVIDENCE_ISSUE_TARGET_LABELS, value.target)) {
    invalid();
  }
  return {
    kind: "issue",
    issue_id: issueId,
    set_id: setId,
    question_id: questionId,
    attempt_id: attemptId,
    target: value.target ?? "question",
    state: typeof value.state === "string" ? value.state : "pending",
    source_version: value.source_version,
    created_at: normalizeOptionalTimestamp(value.created_at),
    reliable: false,
    navigation: {
      issue_id: issueId,
      set_id: setId,
      question_id: questionId,
      attempt_id: attemptId,
    },
  };
}

function normalizeReadEvidence(value) {
  if (!record(value)) invalid();
  if (value.kind === "reading_mark") {
    if (!record(value.navigation) || typeof value.mark_id !== "string" || !value.mark_id.trim()
      || !identityText(value.video_id, 26)) {
      invalid();
    }
    if (value.start_seconds !== null && value.start_seconds !== undefined && (!finiteNumber(value.start_seconds) || value.start_seconds < 0)) invalid();
    if (value.end_seconds !== null && value.end_seconds !== undefined && (!finiteNumber(value.end_seconds) || value.end_seconds < 0)) invalid();
    return {
      kind: "reading_mark",
      mark_id: value.mark_id,
      mark_kind: typeof value.mark_kind === "string" ? value.mark_kind : "excerpt",
      video_id: value.video_id,
      title: typeof value.title === "string" ? value.title : "",
      source_kind: typeof value.source_kind === "string" ? value.source_kind : "transcript",
      source_version: positiveInt(value.source_version) ? value.source_version : null,
      quote_excerpt: typeof value.quote_excerpt === "string" ? value.quote_excerpt : "",
      start_seconds: value.start_seconds ?? null,
      end_seconds: value.end_seconds ?? null,
      created_at: normalizeOptionalTimestamp(value.created_at),
      reliable: Boolean(value.reliable),
      navigation: {
        mark_id: value.mark_id,
        video_id: value.video_id,
        start_seconds: value.navigation.start_seconds ?? value.start_seconds ?? null,
        end_seconds: value.navigation.end_seconds ?? value.end_seconds ?? null,
      },
    };
  }
  if (value.kind === "learning_progress") {
    if (!record(value.navigation) || !identityText(value.video_id, 26)
      || typeof value.completed !== "boolean" || typeof value.source_current !== "boolean") {
      invalid();
    }
    if (value.position_seconds !== null && value.position_seconds !== undefined
      && (!finiteNumber(value.position_seconds) || value.position_seconds < 0)) {
      invalid();
    }
    return {
      kind: "learning_progress",
      video_id: value.video_id,
      position_seconds: value.position_seconds ?? null,
      completed: value.completed,
      last_studied_at: normalizeOptionalTimestamp(value.last_studied_at),
      source_version: positiveInt(value.source_version) ? value.source_version : null,
      source_current: value.source_current,
      reliable: Boolean(value.reliable),
      navigation: {
        video_id: value.video_id,
        position_seconds: value.navigation.position_seconds ?? value.position_seconds ?? null,
      },
    };
  }
  invalid();
}

function normalizeRetentionEvidence(value) {
  if (!record(value) || value.kind !== "retention"
    || !finiteNumber(value.elapsed_hours) || value.elapsed_hours < 24
    || !Array.isArray(value.question_ids) || value.question_ids.length !== 2
    || value.reliable !== true) {
    invalid();
  }
  return {
    kind: "retention",
    elapsed_hours: value.elapsed_hours,
    first_attempt: normalizeAttemptNavigation(value.first_attempt),
    later_attempt: normalizeAttemptNavigation(value.later_attempt),
    question_ids: value.question_ids.map(normalizePracticeIssueId),
    reliable: true,
  };
}

export function normalizeLearningEvidenceQuery(value) {
  if (!record(value) || Object.keys(value).some((key) => !QUERY_KEYS.has(key))) {
    invalid("学习证据的筛选参数不正确，请重新选择。");
  }
  const scope = normalizePracticeIssueScope({
    workspace_id: value.expected_workspace_id,
    actor_id: value.expected_actor_id,
  });
  const state = value.state === undefined ? "all" : value.state;
  const limit = value.limit === undefined ? 20 : value.limit;
  if (typeof state !== "string" || !Object.hasOwn(LEARNING_EVIDENCE_STATE_LABELS, state)
    || !Number.isSafeInteger(limit) || limit < 1 || limit > 50) {
    invalid("学习证据的状态筛选或分页大小不正确，请重新选择。");
  }
  const query = {
    expected_workspace_id: scope.workspace_id,
    expected_actor_id: scope.actor_id,
    state,
    limit,
  };
  if (value.series_id !== undefined) {
    if (!identityText(value.series_id, 26)) invalid("课程筛选缺少有效编号，请重新选择。");
    query.series_id = value.series_id;
  }
  for (const field of ["created_from", "created_to"]) {
    if (value[field] !== undefined) query[field] = practiceIssueTimestamp(value[field]);
  }
  if (query.created_from && query.created_to && query.created_from >= query.created_to) {
    invalid("结束日期必须晚于开始日期，请重新选择。");
  }
  if (value.cursor !== undefined) query.cursor = cursorValue(value.cursor);
  return query;
}

export function normalizeLearningEvidenceItem(value) {
  if (!exactKeys(value, ITEM_KEYS)) invalid();
  if (FORBIDDEN_METRIC_KEYS.some((key) => Object.hasOwn(value, key))) invalid();
  const targetId = normalizeTargetId(value.target_id);
  const familyId = normalizeFamilyId(value.family_id);
  if (!["source", "question_only"].includes(value.link_status)
    || (value.link_status === "source" && !familyId)
    || typeof value.objective !== "string"
    || typeof value.question_excerpt !== "string"
    || !identityText(value.series_id, 26)
    || !identityText(value.video_id, 26)
    || typeof value.series_title !== "string"
    || typeof value.video_title !== "string"
    || !positiveInt(value.source_version)
    || !positiveInt(value.current_source_version)
    || !Array.isArray(value.source_versions) || value.source_versions.length === 0
    || !value.source_versions.every(positiveInt)
    || !Object.hasOwn(LEARNING_EVIDENCE_SOURCE_STATUS_LABELS, value.source_status)
    || !Array.isArray(value.anchors)
    || !exactKeys(value.states, STATE_KEYS)
    || !Array.isArray(value.stale_evidence)
    || !Array.isArray(value.practice_evidence)
    || !Array.isArray(value.same_anchor_targets)
    || typeof value.superseded !== "boolean"
    || (value.superseded_by !== null && !TARGET_ID_PATTERN.test(value.superseded_by))) {
    invalid();
  }
  const firstSeenAt = practiceIssueTimestamp(value.first_seen_at);
  const lastEvidenceAt = normalizeOptionalTimestamp(value.last_evidence_at);
  const read = value.states.read.map(normalizeReadEvidence);
  const explainedOnce = value.states.explained_once.map((entry) => normalizeAttemptEvidence(entry, "attempt"));
  const applied = value.states.applied_in_new_scenario.map((entry) => normalizeAttemptEvidence(entry, "applied"));
  const retained = value.states.retained_next_day.map(normalizeRetentionEvidence);
  const pendingReview = value.states.pending_review.map((entry) =>
    record(entry) && entry.kind === "issue" ? normalizeIssueEvidence(entry) : normalizeAttemptEvidence(entry, "attempt"));
  const staleEvidence = value.stale_evidence.map((entry) => normalizeAttemptEvidence(entry, "attempt"));
  const practiceEvidence = value.practice_evidence.map((entry) => normalizeAttemptEvidence(entry, "attempt"));
  // Guardrail: pending review & stale evidence must never leak into reliable mastery states.
  if (explainedOnce.some((entry) => entry.stale || !entry.reliable || entry.question_type !== "short_answer")
    || applied.some((entry) => entry.stale || !entry.reliable)
    || staleEvidence.some((entry) => !entry.stale || entry.reliable)) {
    invalid("学习证据的状态归类存在冲突（待核对或来源过期记录混入了掌握状态），请重新读取。");
  }
  return {
    target_id: targetId,
    family_id: familyId,
    link_status: value.link_status,
    objective: value.objective,
    question_excerpt: value.question_excerpt,
    series_id: value.series_id,
    series_title: value.series_title,
    video_id: value.video_id,
    video_title: value.video_title,
    source_version: value.source_version,
    source_versions: [...value.source_versions],
    current_source_version: value.current_source_version,
    source_status: value.source_status,
    first_seen_at: firstSeenAt,
    last_evidence_at: lastEvidenceAt,
    anchors: value.anchors.map(normalizeAnchor),
    states: {
      read,
      explained_once: explainedOnce,
      applied_in_new_scenario: applied,
      retained_next_day: retained,
      pending_review: pendingReview,
    },
    stale_evidence: staleEvidence,
    practice_evidence: practiceEvidence,
    superseded: value.superseded,
    superseded_by: value.superseded_by,
    changes_to_successor: normalizeAnchorDiff(value.changes_to_successor),
    changes_from_predecessor: normalizeAnchorDiff(value.changes_from_predecessor),
    same_anchor_targets: value.same_anchor_targets.map(normalizeAnchorPeer),
  };
}

export function compareLearningEvidencePositions(first, second) {
  const firstTime = practiceIssueTimestamp(first.first_seen_at);
  const secondTime = practiceIssueTimestamp(second.first_seen_at);
  if (firstTime !== secondTime) return firstTime > secondTime ? -1 : 1;
  const firstId = normalizeTargetId(first.target_id);
  const secondId = normalizeTargetId(second.target_id);
  return firstId === secondId ? 0 : firstId > secondId ? -1 : 1;
}

export function normalizeLearningEvidencePage(value, expectedQuery) {
  const query = normalizeLearningEvidenceQuery(expectedQuery);
  if (!exactKeys(value, PAGE_KEYS)) invalid();
  if (FORBIDDEN_METRIC_KEYS.some((key) => Object.hasOwn(value, key))) invalid();
  const scope = normalizePracticeIssueScope(value.scope, {
    workspace_id: query.expected_workspace_id,
    actor_id: query.expected_actor_id,
  });
  if (value.limit !== query.limit || !Array.isArray(value.items) || value.items.length > query.limit
    || typeof value.has_more !== "boolean"
    || (value.has_more && value.items.length !== query.limit)
    || (!value.has_more && value.next_cursor !== null)) {
    invalid();
  }
  const nextCursor = value.has_more ? cursorValue(value.next_cursor) : null;
  if (nextCursor !== null && nextCursor === query.cursor) {
    invalid("学习证据返回了重复的分页位置，请重新加载。", "learning_evidence_cursor_invalid");
  }
  const items = value.items.map(normalizeLearningEvidenceItem);
  const seen = new Set();
  for (const [index, item] of items.entries()) {
    const firstSeen = practiceIssueTimestamp(item.first_seen_at);
    if (seen.has(item.target_id)
      || (index > 0 && compareLearningEvidencePositions(items[index - 1], item) >= 0)
      || (query.state !== "all" && item.states[query.state].length === 0)
      || (query.series_id && item.series_id !== query.series_id)
      || (query.created_from && firstSeen < query.created_from)
      || (query.created_to && firstSeen >= query.created_to)) {
      invalid();
    }
    seen.add(item.target_id);
  }
  return { scope, items, limit: query.limit, has_more: value.has_more, next_cursor: nextCursor };
}

export function groupLearningEvidenceByCourse(items) {
  const groups = [];
  const byCourse = new Map();
  for (const item of items) {
    let group = byCourse.get(item.series_id);
    if (!group) {
      group = {
        series_id: item.series_id,
        series_title: item.series_title || "未命名课程",
        items: [],
        pendingCount: 0,
        staleCount: 0,
      };
      byCourse.set(item.series_id, group);
      groups.push(group);
    }
    group.items.push(item);
    if (item.states.pending_review.length > 0) group.pendingCount += 1;
    if (item.source_status !== "current" || item.stale_evidence.length > 0) group.staleCount += 1;
  }
  return groups;
}

export function learningEvidenceLocalDateRange(startValue, endValue) {
  return practiceIssueLocalDateRange(startValue, endValue);
}

export function learningEvidenceAttemptNavigation(target, evidence) {
  const nav = evidence?.navigation ?? evidence;
  if (!target?.series_id || !target?.video_id || !nav?.set_id || !nav?.question_id || !nav?.attempt_id) {
    invalid("这条作答证据缺少完整的题目或作答定位，请重新读取。");
  }
  return {
    seriesId: target.series_id,
    videoId: target.video_id,
    toolId: "practice",
    practiceRecordId: nav.set_id,
    practiceEntry: {
      setId: nav.set_id,
      questionId: nav.question_id,
      attemptId: nav.attempt_id,
      sourceVersion: nav.source_version ?? target.source_version,
      mode: "history",
    },
  };
}

export function learningEvidenceIssueNavigation(target, evidence, scope) {
  const expected = normalizePracticeIssueScope(scope);
  if (!target?.series_id || !target?.video_id || evidence?.kind !== "issue") {
    invalid("这条核对记录缺少完整的定位信息，请重新读取。");
  }
  return {
    seriesId: target.series_id,
    videoId: target.video_id,
    toolId: "practice",
    practiceEntry: {
      strict: true,
      scope: expected,
      seriesId: target.series_id,
      videoId: target.video_id,
      setId: evidence.set_id,
      questionId: evidence.question_id,
      attemptId: evidence.attempt_id,
      sourceVersion: evidence.source_version,
      issueId: evidence.issue_id,
      mode: "history",
    },
  };
}

export function learningEvidenceReadNavigation(target, evidence) {
  if (!target?.series_id || !target?.video_id || !evidence) {
    invalid("这条阅读证据缺少课节定位，请重新读取。");
  }
  if (evidence.kind === "reading_mark") {
    return savedReadingMarkNavigation({
      seriesId: target.series_id,
      videoId: evidence.video_id || target.video_id,
      sourceKind: evidence.source_kind || "transcript",
      markId: evidence.mark_id,
      startSeconds: evidence.start_seconds,
      endSeconds: evidence.end_seconds,
      sourceVersion: evidence.source_version,
      matchedText: evidence.quote_excerpt || "",
    });
  }
  const seconds = finiteNumber(evidence.position_seconds) ? evidence.position_seconds : target.anchors?.[0]?.start_seconds ?? 0;
  return {
    seriesId: target.series_id,
    videoId: evidence.video_id || target.video_id,
    toolId: "overview",
    reference: {
      videoId: evidence.video_id || target.video_id,
      seconds,
      matchedText: target.anchors?.[0]?.quote_excerpt ?? "",
    },
  };
}

export function learningEvidenceAnchorNavigation(target, anchor) {
  if (!target?.series_id || !target?.video_id || !anchor) {
    invalid("这条来源锚点缺少课节定位，请重新读取。");
  }
  return {
    seriesId: target.series_id,
    videoId: target.video_id,
    toolId: "overview",
    reference: {
      videoId: target.video_id,
      seconds: anchor.start_seconds,
      endSeconds: anchor.end_seconds,
      matchedText: anchor.quote_excerpt,
    },
  };
}
