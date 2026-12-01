import { getPracticeOptions, getPracticeQuestionType } from "./practiceQuestionTypes";
import { readerScopeKey } from "./readerPreferencesApi";

const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value) => typeof value === "string" && Boolean(value.trim());
const version = (value) => Number.isSafeInteger(value) && value > 0;

function publicQuestion(value) {
  if (!record(value) || !text(value.id) || !text(value.prompt)) return null;
  const rawTypes = [value.type, value.question_type].filter((type) => type !== undefined);
  if (rawTypes.some((type) => !["short_answer", "single_choice", "multiple_choice"].includes(type)) || new Set(rawTypes).size > 1) return null;
  const type = getPracticeQuestionType(value);
  const options = getPracticeOptions(value);
  if (type !== "short_answer" && (!Array.isArray(value.options) || options.length !== value.options.length || options.length < 2
    || options.length > 6 || options.some((option) => !/^[A-F]$/.test(option.id) || !text(option.text))
    || new Set(options.map((option) => option.id)).size !== options.length)) return null;
  return { id: value.id, prompt: value.prompt, type, options: options.map(({ id, text: content }) => ({ id, text: content })) };
}

function sameQuestion(left, right) {
  const first = publicQuestion(left);
  const second = publicQuestion(right);
  return first && second && JSON.stringify(first) === JSON.stringify(second);
}

export function reviewRecallIdentity(item, owner) {
  const ownerKey = readerScopeKey(owner);
  const question = publicQuestion(item?.question);
  if (!ownerKey || !question || item.question_id !== question.id || item.purpose !== "retention" || item.queued !== true
    || item.schedule_active !== true || item.retention_eligible !== true || item.assessment_status !== "consolidated"
    || !text(item.id) || !version(item.version)
    || !["set_id", "question_id", "series_id", "video_id", "origin_attempt_id"].every((key) => text(item[key]))
    || item.origin_attempt_id !== item.attempt_id || !version(item.source_version)
    || item.schedule_source_version !== item.source_version) return null;
  const key = JSON.stringify([owner.workspace_id, owner.actor_id, "retention", item.series_id, item.video_id,
    item.set_id, item.question_id, item.origin_attempt_id, item.schedule_source_version]);
  return { key, storageKey: `vsummary.practice.recall:${key}`, question,
    fingerprint: JSON.stringify([key, question]), owner: { workspace_id: owner.workspace_id, actor_id: owner.actor_id } };
}

function indexed(values, key) {
  if (!Array.isArray(values) || !values.length) return null;
  const result = new Map();
  for (const value of values) {
    if (!record(value) || !text(value[key]) || result.has(value[key])) return null;
    result.set(value[key], value);
  }
  return result;
}

export function normalizeReviewRecall(practiceSet, attempt, item, owner) {
  const identity = reviewRecallIdentity(item, owner);
  const reject = () => { throw new Error("保存的题目、作答或所属账号与这次安排不匹配。已保留你的回忆草稿，请重新读取；不会猜测对照关系。"); };
  if (!identity || !record(practiceSet) || !record(attempt) || practiceSet.id !== item.set_id || practiceSet.status !== "succeeded"
    || practiceSet.source_version !== item.schedule_source_version || readerScopeKey(practiceSet.scope) !== readerScopeKey(owner)
    || attempt.id !== item.origin_attempt_id || attempt.attempt_id !== item.origin_attempt_id || attempt.set_id !== item.set_id
    || attempt.status !== "succeeded" || readerScopeKey(attempt.scope) !== readerScopeKey(owner)) return reject();
  const questions = indexed(practiceSet.questions, "id");
  const summaries = indexed(practiceSet.attempts, "id");
  const answers = indexed(attempt.answers, "question_id");
  const question = questions?.get(item.question_id);
  const result = answers?.get(item.question_id);
  if (!question || !sameQuestion(question, item.question) || !summaries?.has(attempt.id)
    || summaries.get(attempt.id).status !== attempt.status || !answers
    || [...answers.keys()].some((questionId) => !questions.has(questionId))
    || !record(result) || typeof result.answer !== "string" || !result.answer.trim()
    || result.question_type != null && result.question_type !== getPracticeQuestionType(question)) return reject();
  const historical = practiceSet.stale === true || attempt.stale === true || practiceSet.attempts[0]?.id !== attempt.id;
  return { answer: result.answer, feedback: typeof result.feedback === "string" ? result.feedback : "",
    referenceAnswer: typeof result.reference_answer === "string" ? result.reference_answer : "",
    citations: Array.isArray(result.citations) ? result.citations : [], historical,
    sourceVersion: item.schedule_source_version, attemptId: attempt.id,
    notice: historical ? "来源或最新作答已经变化。这里只对照安排时的原记录，提醒可能已暂停；没有重新绑定、重新评分或标记掌握。"
      : "这里只对照安排时保存的解释，不评分，也不证明已经长期记住。检查自己是否讲清了条件、理由和推理步骤。" };
}

export function readReviewRecallDraft(storage, identity) {
  if (!identity) return { answer: "", error: "" };
  try {
    const raw = storage?.getItem?.(identity.storageKey);
    if (raw == null) return { answer: "", error: "" };
    if (typeof raw !== "string" || raw.length > 80000) throw new Error();
    const saved = JSON.parse(raw);
    if (!record(saved) || saved.schema_version !== 1 || saved.identity !== identity.fingerprint
      || typeof saved.answer !== "string" || saved.answer.length > 10000
      || Object.keys(saved).some((key) => !["schema_version", "identity", "answer"].includes(key))) throw new Error();
    return { answer: saved.answer, error: "" };
  } catch {
    return { answer: "", error: "旧回忆草稿的格式或身份无法确认，暂未采用，也没有删除。可以重新写，原练习草稿不受影响。" };
  }
}

export function encodeReviewRecallDraft(identity, answer) {
  if (!identity || typeof answer !== "string" || answer.length > 10000) throw new Error("回忆草稿格式不正确，暂未保存。");
  return JSON.stringify({ schema_version: 1, identity: identity.fingerprint, answer });
}
