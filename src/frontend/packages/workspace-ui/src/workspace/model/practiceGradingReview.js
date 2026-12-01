import { normalizePracticeCitations } from "./practiceCitations";
import { getPracticeQuestionType } from "./practiceQuestionTypes";

const REVIEW_STATUSES = new Set(["agreed", "disagreed", "needs_review", "missing", "failed"]);
const CONSISTENCIES = new Set(["consistent", "contradictory", "uncertain"]);
const GROUNDING_LABELS = {
  supported: "该评阅认为课程支持这一条件",
  contradicted: "该评阅认为课程与这一条件存在冲突",
  insufficient: "该评阅未找到充分课程依据，不能据此判定对错",
};
const GROUNDING_FIELDS = new Set(["assessment", "reason", "sources", "given_assumptions"]);
const SOURCE_FIELDS = new Set(["segment_id", "quote"]);

const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value) => typeof value === "string" && value.trim() ? value : null;
const integer = (value, minimum, maximum = Number.MAX_SAFE_INTEGER) => Number.isSafeInteger(value)
  && value >= minimum && value <= maximum;
const confidence = (value) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1;
const sameMembers = (left, right) => left.length === right.length && left.every((value) => right.includes(value));
const boundedText = (value, minimum, maximum) => text(value) !== null
  && Array.from(value).length >= minimum && Array.from(value).length <= maximum;

function groundingShape(grounding, validated = false) {
  return record(grounding) && typeof grounding.assessment === "string"
    && Object.keys(grounding).every((key) => GROUNDING_FIELDS.has(key) || validated && key === "citations")
    && Object.hasOwn(GROUNDING_LABELS, grounding.assessment) && boundedText(grounding.reason, 3, 4000)
    && Array.isArray(grounding.sources) && grounding.sources.length <= 8
    && grounding.sources.every((source) => record(source) && Object.keys(source).every((key) => SOURCE_FIELDS.has(key))
      && boundedText(source.segment_id, 1, 128)
      && boundedText(source.quote, 3, 4000))
    && Array.isArray(grounding.given_assumptions) && grounding.given_assumptions.length <= 10
    && grounding.given_assumptions.every((condition) => boundedText(condition, 3, 2000));
}

function emptyStage() {
  return { available: false, scoreLabel: null, evidenceQuote: null, comment: null, groundingLabel: null,
    groundingReason: null, conditions: [], quotes: [], citations: [], notice: "尚无绑定本题版本的校验后意见" };
}

function pointMap(points, key) {
  if (!Array.isArray(points) || !points.length || points.length > 10) return null;
  const entries = new Map();
  for (const point of points) {
    if (!record(point) || !text(point[key]) || entries.has(point[key])) return null;
    entries.set(point[key], point);
  }
  return entries;
}

function displayRows(result) {
  const rows = pointMap(result.rubric_scores, "rubric_id");
  if (!rows || [...rows.values()].some((point) => !text(point.description) || !integer(point.max_points, 1, 10))) return null;
  if (!integer(result.max_score, 1, 10)
    || [...rows.values()].reduce((total, point) => total + point.max_points, 0) !== result.max_score) return null;
  return rows;
}

function sourceEvidence(grounding, rawGrounding, question, context) {
  if (!groundingShape(grounding, true) || !groundingShape(rawGrounding)) return null;
  const downgraded = rawGrounding.assessment === "supported" && grounding.assessment === "insufficient";
  if ((grounding.assessment !== rawGrounding.assessment && !downgraded)
    || (!downgraded && grounding.reason !== rawGrounding.reason)) return null;
  const sources = grounding.sources;
  if (sources.some((source) => !rawGrounding.sources.some((original) =>
    original.segment_id === source.segment_id && original.quote === source.quote))) return null;
  const conditions = grounding.given_assumptions;
  if (new Set(conditions).size !== conditions.length
    || conditions.some((condition) => typeof question.prompt !== "string"
      || !question.prompt.includes(condition)
      || !rawGrounding.given_assumptions.includes(condition))) return null;
  if (grounding.assessment === "supported" && (sources.length !== rawGrounding.sources.length
    || sources.some((source, index) => source.segment_id !== rawGrounding.sources[index].segment_id
      || source.quote !== rawGrounding.sources[index].quote)
    || conditions.length !== rawGrounding.given_assumptions.length
    || conditions.some((condition, index) => condition !== rawGrounding.given_assumptions[index]))) return null;
  const quotes = [...new Set(sources.map((source) => source.quote))];
  const { citations } = normalizePracticeCitations(grounding.citations);
  const located = citations.flatMap((citation) => {
    const slots = Array.isArray(citation.slots) ? citation.slots.filter((slot) => record(slot)
      && (slot.target_type == null || slot.target_type === "video")
      && text(context.seriesId) && text(context.videoId) && slot.series_id === context.seriesId
      && slot.video_id === context.videoId && typeof slot.start_seconds === "number"
      && Number.isFinite(slot.start_seconds) && slot.start_seconds >= 0
      && typeof slot.end_seconds === "number" && Number.isFinite(slot.end_seconds)
      && slot.end_seconds >= slot.start_seconds && quotes.includes(slot.text)) : [];
    return slots.length ? [{ ...citation, slots }] : [];
  });
  return { assessment: Object.hasOwn(GROUNDING_LABELS, grounding.assessment) ? grounding.assessment : null,
    label: GROUNDING_LABELS[grounding.assessment], reason: text(grounding.reason),
    conditions: [...conditions], quotes, citations: located };
}

function boundStage(raw, validated, question, result, rows, context) {
  if (!record(raw) || !record(validated) || raw.question_id !== question.id || validated.question_id !== question.id
    || validated.source_version !== context.sourceVersion || typeof raw.needs_review !== "boolean"
    || typeof validated.needs_review !== "boolean" || !confidence(raw.confidence)
    || raw.confidence !== validated.confidence || !integer(validated.source_version, 1)) return null;
  const rawPoints = pointMap(raw.rubric_scores, "rubric_id");
  const validatedPoints = pointMap(validated.rubric_scores, "rubric_id");
  const ids = [...rows.keys()];
  if (!rawPoints || !validatedPoints || !sameMembers(ids, [...rawPoints.keys()])
    || !sameMembers(ids, [...validatedPoints.keys()])) return null;
  const points = new Map();
  let sum = 0;
  let reliable = raw.needs_review === false && validated.needs_review === false && raw.confidence >= 0.75;
  for (const [identity, row] of rows) {
    const original = rawPoints.get(identity);
    const point = validatedPoints.get(identity);
    if (!integer(original.earned_points, 0, row.max_points) || point.max_points !== row.max_points
      || point.description !== row.description || typeof point.needs_review !== "boolean"
      || typeof original.evidence_quote !== "string" || Array.from(original.evidence_quote).length > 2000
      || (original.evidence_quote && !result.answer.includes(original.evidence_quote))
      || typeof point.evidence_quote !== "string" || point.evidence_quote !== original.evidence_quote
      || !boundedText(original.feedback, 1, 2000) || !text(point.feedback)) return null;
    if (point.earned_points !== null && (!integer(point.earned_points, 0, row.max_points)
      || point.earned_points !== original.earned_points)) return null;
    const missingGrounding = point.grounding === null && original.grounding === null;
    const evidence = missingGrounding ? null : sourceEvidence(point.grounding, original.grounding, question, context);
    if (!missingGrounding && !evidence) return null;
    const quote = point.evidence_quote;
    const pointReliable = point.needs_review === false && integer(point.earned_points, 0, row.max_points)
      && evidence?.assessment === "supported" && evidence.quotes.length > 0
      && (point.earned_points === 0 || Boolean(text(quote)));
    const diagnosticFeedback = `课程依据待复核：${evidence?.reason ?? "未提供可核验的课程依据。"}\n模型原意见（非可靠扣分依据）：${original.feedback}`;
    if (point.feedback !== original.feedback && (evidence?.assessment === "supported"
      || point.feedback !== diagnosticFeedback)) return null;
    reliable &&= pointReliable;
    if (integer(point.earned_points, 0, row.max_points)) sum += point.earned_points;
    points.set(identity, { point, evidence, quote: quote || null, reliable: pointReliable });
  }
  const maximum = [...rows.values()].reduce((total, point) => total + point.max_points, 0);
  if (validated.score !== null && !integer(validated.score, 0, maximum)) return null;
  reliable &&= validated.score === sum;
  return { points, reliable };
}

function renderStage(stage, identity, showScores) {
  if (!stage) return emptyStage();
  const { point, evidence, quote } = stage.points.get(identity);
  return { available: true,
    scoreLabel: showScores ? `${point.earned_points} / ${point.max_points} · 评阅意见` : null,
    evidenceQuote: quote, comment: text(point.feedback), groundingLabel: evidence?.label ?? "尚无可核对的课程依据",
    groundingReason: evidence?.reason ?? null, conditions: evidence?.conditions ?? [], quotes: evidence?.quotes ?? [],
    citations: evidence?.citations ?? [], notice: evidence?.quotes.length && !evidence.citations.length
      ? "课程摘录已保留，暂无可核验的时间定位" : null };
}

function difference(initial, independent, identity) {
  if (!initial || !independent) return { kind: "incomplete", label: "缺少一方可核对意见" };
  const first = initial.points.get(identity);
  const second = independent.points.get(identity);
  if (integer(first.point.earned_points, 0) && integer(second.point.earned_points, 0)
    && first.point.earned_points !== second.point.earned_points) return { kind: "score", label: "评分意见不同" };
  if (first.evidence?.assessment !== second.evidence?.assessment) return { kind: "grounding", label: "课程依据判断不同" };
  if (!sameMembers(first.evidence?.conditions ?? [], second.evidence?.conditions ?? [])) return { kind: "conditions", label: "提取的条件不同" };
  if (!first.reliable || !second.reliable) return { kind: "unverified", label: "依据或作答证据待复核" };
  return { kind: "same", label: "逐点意见一致，仍需核对含义" };
}

function summarize(state, trace, initial, independent, differences, consistency) {
  if (state === "unverified") return "复核详情暂无法完整核验，不恢复分数";
  if (state === "failed") return trace.review_error === "invalid_response"
    ? "复核输出未通过结构校验，暂不确认分数" : "独立复核未完成，暂不确认分数";
  if (state === "missing") return "本题缺少完整的独立复核，暂不确认分数";
  if (state === "disagreed") {
    const count = differences.filter((item) => item.kind === "score").length;
    return count ? `${count} 个要点的评分意见不同，暂不确认分数` : "两次逐点评阅存在分歧，暂不确认分数";
  }
  if (state === "agreed") return "两次逐点评阅一致，仍可核对依据";
  if (consistency === "contradictory" || consistency === "uncertain") return "独立评阅标记了作答一致性风险，暂不确认分数";
  const evidence = [initial, independent].filter(Boolean).flatMap((stage) => [...stage.points.values()].map((point) => point.evidence));
  if (evidence.some((item) => item?.assessment === "insufficient")) return "至少一个要点的课程依据不足，暂不确认分数";
  if (evidence.some((item) => item?.assessment === "contradicted")) return "至少一个要点的课程依据判断需复核";
  return "依据或作答一致性待复核，暂不确认分数";
}

export function describePracticeGradingReview(question, result, context = {}) {
  if (!record(question) || !record(result) || !text(result.answer) || !record(result.grading_review)
    || getPracticeQuestionType({ ...question, question_type: result.question_type ?? question.type }) !== "short_answer") return null;
  const trace = result.grading_review;
  const historical = Boolean(context.historical);
  const rows = displayRows(result);
  const versionBound = integer(context.sourceVersion, 1) && trace.source_version === context.sourceVersion;
  const identityBound = text(question.id) && result.question_id === question.id;
  const knownState = REVIEW_STATUSES.has(trace.status);
  const explicitError = trace.review_error === null || ["unavailable", "invalid_response"].includes(trace.review_error);
  const validTrace = versionBound && identityBound && knownState && explicitError
    && trace.agreement_is_correctness_proof === false && rows
    && integer(question.max_score, 1, 10) && question.max_score === result.max_score
    && (result.grading_version == null || result.grading_version === "practice-grounded-v5-independent");
  const rawIndependent = Array.isArray(trace.independent_judgments) && trace.independent_judgments.length === 1
    && record(trace.independent_judgments[0]) ? trace.independent_judgments[0] : null;
  const consistency = rawIndependent?.question_id === question.id && CONSISTENCIES.has(rawIndependent.answer_consistency)
    ? rawIndependent.answer_consistency : null;
  const initial = validTrace ? boundStage(trace.initial_judgment, trace.initial_validated_judgment,
    question, result, rows, context) : null;
  const independent = validTrace && consistency ? boundStage(rawIndependent, trace.independent_validated_judgment,
    question, result, rows, context) : null;
  const differences = rows ? [...rows.keys()].map((identity) => difference(initial, independent, identity)) : [];
  let state = validTrace ? trace.status : "unverified";
  if (["agreed", "disagreed"].includes(state) && (!initial?.reliable || !independent?.reliable
    || consistency !== "consistent" || trace.review_error !== null)) state = "unverified";
  if (state === "agreed" && differences.some((item) => item.kind === "score")) state = "unverified";
  if (state === "disagreed" && !differences.some((item) => item.kind === "score")) state = "unverified";
  if (!historical && state === "agreed" && (result.needs_review !== false
    || !integer(result.score, 0, result.max_score)
    || ![null, undefined, "graded"].includes(result.assessment_status)
    || trace.initial_validated_judgment.score !== result.score
    || trace.independent_validated_judgment.score !== result.score
    || [...rows.values()].some((row) => row.needs_review !== false || !integer(row.earned_points, 0, row.max_points)
      || row.earned_points !== initial.points.get(row.rubric_id).point.earned_points
      || row.earned_points !== independent.points.get(row.rubric_id).point.earned_points
      || row.evidence_quote !== initial.points.get(row.rubric_id).point.evidence_quote)
    || [...rows.values()].reduce((total, row) => total + row.earned_points, 0) !== result.score)) state = "unverified";
  // Stage values explain saved opinions; they never replace the published grade.
  const showScores = !historical && ["agreed", "disagreed"].includes(state);
  const points = rows ? [...rows.values()].map((row, index) => ({ id: row.rubric_id, description: row.description,
    differenceLabel: historical ? `历史记录 · ${differences[index].label}` : differences[index].label,
    initial: renderStage(initial, row.rubric_id, showScores), independent: renderStage(independent, row.rubric_id, showScores) })) : [];
  return { state: historical ? "historical" : state, historical,
    summary: historical ? "课程已更新，以下只对照历史复核意见" : summarize(state, trace, initial, independent, differences, consistency),
    notice: "保存的评阅意见用于解释反馈，不是确认成绩；引文存在、两次一致都不证明判断正确。查看这些记录不重新调用 AI。",
    sourceNote: versionBound ? `复核记录对应${historical ? "历史" : "本题"}来源版本 ${trace.source_version}`
      : "复核记录与本题来源版本暂无法对应，不使用其中的候选分值或出处",
    backendReason: text(trace.reason), points };
}
