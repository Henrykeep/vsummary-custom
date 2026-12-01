import { describePracticeGradingReview } from "./practiceGradingReview";
import { formatPracticeAnswer, getPracticeOptions, getPracticeQuestionType } from "./practiceQuestionTypes";

const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const text = (value) => typeof value === "string" && value.trim().length > 0;
const version = (value) => Number.isSafeInteger(value) && value >= 1;
const boundedText = (value, minimum, maximum) => text(value)
  && Array.from(value).length >= minimum && Array.from(value).length <= maximum;

export function practiceTransferScopeKey(owner) {
  return record(owner) && text(owner.workspace_id) && text(owner.actor_id)
    ? JSON.stringify([owner.workspace_id, owner.actor_id]) : null;
}

const sameOwner = (value, owner) => practiceTransferScopeKey(owner) !== null
  && practiceTransferScopeKey(value) === practiceTransferScopeKey(owner);

function unavailable(reason) {
  return { state: "unavailable", historical: false, reason, focuses: [], notice: "不会按题号、文字相似度或分数猜测对应关系。" };
}

function keyedRecords(values, key, maximum = 10) {
  if (!Array.isArray(values) || !values.length || values.length > maximum) return null;
  const entries = new Map();
  for (const value of values) {
    if (!record(value) || !text(value[key]) || entries.has(value[key])) return null;
    entries.set(value[key], value);
  }
  return entries;
}

function transferPlan(practiceSet, attempt, owner) {
  if (practiceSet?.variant_origin == null) return { comparison: null, request: null };
  const origin = practiceSet.variant_origin;
  const reject = (reason) => ({ comparison: unavailable(reason), request: null });
  if (!practiceTransferScopeKey(owner)) return reject("账号或工作区身份尚未确认，确认后才能读取原作答。");
  if (!sameOwner(practiceSet.scope, owner) || !sameOwner(attempt?.scope, owner)) {
    return reject("当前题目与作答缺少同一账号、工作区的确认；请重新读取当前练习记录后再对照。");
  }
  if (!record(origin) || !text(practiceSet.id) || !text(origin.set_id) || !text(origin.attempt_id)
    || origin.set_id === practiceSet.id || !version(practiceSet.source_version)
    || origin.source_version !== practiceSet.source_version || !version(origin.source_version)) {
    return reject("这份练习的原作答关联或来源版本不完整，暂不能建立对照。");
  }
  if (!record(attempt) || !text(attempt.id) || attempt.attempt_id !== attempt.id || attempt.set_id !== practiceSet.id) {
    return reject("请先读取这份变式练习的具体提交记录；草稿不会作为已提交答案参与对照。");
  }
  const focuses = keyedRecords(origin.points, "focus_id", 3);
  const questions = keyedRecords(practiceSet.questions, "id");
  if (!focuses || !questions || [...focuses.values()].some((point) => !text(point.question_id)
    || !text(point.point_id) || point.focus_id !== `${point.question_id}:${point.point_id}`
    || !boundedText(point.focus_id, 1, 64) || !text(point.description) || !text(point.original_prompt))) {
    return reject("生成记录缺少唯一、可对应的练习目标，暂不能建立对照。");
  }
  const covered = new Set();
  for (const question of questions.values()) {
    const variant = question.variant;
    if (!text(question.prompt) || !record(variant) || !Array.isArray(variant.focus_ids)
      || variant.focus_ids.length < 1 || variant.focus_ids.length > 3
      || new Set(variant.focus_ids).size !== variant.focus_ids.length
      || variant.focus_ids.some((identity) => !text(identity) || !focuses.has(identity))
      || !boundedText(variant.scenario, 5, 1500) || !question.prompt.includes(variant.scenario)) {
      return reject("这份旧记录没有完整的题级变式关联，不能把新题按顺序或内容相似度配到原题。");
    }
    variant.focus_ids.forEach((identity) => covered.add(identity));
  }
  if (covered.size !== focuses.size) return reject("部分选定目标没有可核对的变式题关联，暂不能展示完整对照。");
  return { comparison: unavailable("展开后读取生成时选定的原作答，不切换当前练习，也不覆盖草稿。"),
    request: { setId: origin.set_id, attemptId: origin.attempt_id }, origin, focuses, questions };
}

export function getPracticeTransferOrigin(practiceSet, attempt, owner) {
  return transferPlan(practiceSet, attempt, owner).request;
}

function withoutScores(review) {
  return review ? { ...review, points: review.points.map((point) => ({ ...point,
    initial: { ...point.initial, scoreLabel: null }, independent: { ...point.independent, scoreLabel: null } })) } : null;
}

function answerRecord(question, result, attempt, context, questionNumber) {
  const saved = record(result) && typeof result.answer === "string";
  const answer = saved ? result.answer : "";
  const questionType = getPracticeQuestionType(question);
  const choice = questionType !== "short_answer";
  const selected = saved && choice ? answer.trim().split(",").map((identity) => identity.trim()) : [];
  const optionIds = getPracticeOptions(question).map((option) => option.id);
  const validChoice = choice && Boolean(answer.trim()) && /^[A-F](?:\s*,\s*[A-F])*$/.test(answer.trim())
    && new Set(selected).size === selected.length && selected.every((identity) => optionIds.includes(identity))
    && (questionType !== "single_choice" || selected.length === 1);
  const invalidChoice = choice && Boolean(answer.trim()) && !validChoice;
  const review = saved && questionType === "short_answer" && attempt.status === "succeeded"
    && (result.question_type == null || result.question_type === questionType)
    ? withoutScores(describePracticeGradingReview(question, result, context)) : null;
  const answerStatus = !saved ? "missing" : !result.answer.trim() ? "unanswered" : context.historical ? "historical" : invalidChoice ? "invalid"
    : attempt.status !== "succeeded" ? "submitted" : result.needs_review === true
      || attempt.needs_review === true && result.needs_review !== false || review && review.state !== "agreed"
      ? "needs_review" : "saved";
  return { questionId: question.id, questionNumber, prompt: question.prompt, answer, answerStatus, review,
    answerOptions: validChoice ? formatPracticeAnswer(question, answer) : null,
    answerNotice: invalidChoice ? "保存的答案格式无法对应本题选项，只展示原始字符串；不当作未作答，也不据此判断对错。" : null };
}

export function describePracticeTransferComparison({ practiceSet, attempt, originSet, originAttempt, seriesId, videoId, owner }) {
  const plan = transferPlan(practiceSet, attempt, owner);
  if (!plan.request || !originSet || !originAttempt) return plan.comparison;
  const { origin, focuses, questions } = plan;
  if (!text(seriesId) || !text(videoId) || originSet.id !== origin.set_id
    || originAttempt.id !== origin.attempt_id || originAttempt.attempt_id !== origin.attempt_id
    || originAttempt.set_id !== origin.set_id || originSet.source_version !== origin.source_version
    || !sameOwner(originSet.scope, owner) || !sameOwner(originAttempt.scope, owner)) {
    return unavailable("读取到的原题、原作答或来源版本与生成记录不匹配，请重新读取。");
  }
  const summaries = keyedRecords(originSet.attempts, "id", Number.MAX_SAFE_INTEGER);
  if (!summaries?.has(origin.attempt_id) || summaries.get(origin.attempt_id).status !== originAttempt.status) {
    return unavailable("这次原作答不在当前可访问的原题记录中，或读取期间状态发生了变化，请重新读取。");
  }
  const originalQuestions = keyedRecords(originSet.questions, "id");
  const originalAnswers = keyedRecords(originAttempt.answers, "question_id");
  const currentAnswers = keyedRecords(attempt.answers, "question_id");
  if (!originalQuestions || !originalAnswers || !currentAnswers
    || [...originalAnswers.keys()].some((identity) => !originalQuestions.has(identity))
    || [...currentAnswers.keys()].some((identity) => !questions.has(identity))) {
    return unavailable("题目或作答记录缺少唯一编号，暂不能安全地对应两次解释。");
  }
  const historical = practiceSet.stale === true || attempt.stale === true || originSet.stale === true || originAttempt.stale === true;
  const context = { sourceVersion: origin.source_version, historical, seriesId, videoId };
  const output = [];
  for (const point of focuses.values()) {
    const originalQuestion = originalQuestions.get(point.question_id);
    if (!originalQuestion || originalQuestion.prompt !== point.original_prompt) {
      return unavailable("目标记录中的原题题面与可读取原题不一致，暂不能建立对照。");
    }
    const originalResult = originalAnswers.get(point.question_id);
    let targetNotice = "目标来自生成时选定的原作答，不等于你当前仍有这个薄弱点。";
    if (getPracticeQuestionType(originalQuestion) === "short_answer" && Array.isArray(originalResult?.rubric_scores)
      && originalResult.rubric_scores.length) {
      const rubric = keyedRecords(originalResult.rubric_scores, "rubric_id");
      const detail = rubric?.get(point.point_id);
      if (!detail || detail.description !== point.description || detail.max_points !== point.max_points) {
        return unavailable("原作答中的目标细则与生成记录不一致，暂不能把这些解释关联到同一目标。");
      }
    } else if (getPracticeQuestionType(originalQuestion) !== "short_answer") {
      if (point.point_id !== "objective" || point.description !== (originalQuestion.learning_objective || originalQuestion.prompt)) {
        return unavailable("原选择题的学习目标与生成记录不一致，暂不能建立对照。");
      }
    } else {
      targetNotice += " 原评阅细则不完整，这里只保留生成目标与原始解释。";
    }
    const originalNumber = [...originalQuestions.keys()].indexOf(point.question_id) + 1;
    output.push({ id: point.focus_id, description: point.description,
      learningObjective: typeof point.learning_objective === "string" ? point.learning_objective : "", targetNotice,
      original: answerRecord(originalQuestion, originalResult, originAttempt, context, originalNumber),
      variants: [...questions.values()].flatMap((question, index) => question.variant.focus_ids.includes(point.focus_id)
        ? [{ ...answerRecord(question, currentAnswers.get(question.id), attempt, context, index + 1), scenario: question.variant.scenario }] : []) });
  }
  return { state: historical ? "historical" : "ready", historical, reason: "", focuses: output,
    notice: "两道题的情景与评分尺度不同，这里不比较分数，也不自动判断已经掌握。请核对自己是否解释了适用条件和推理步骤；查看保存记录不调用 AI。",
    sourceNote: `关联记录对应${historical ? "历史" : "课程"}来源版本 ${origin.source_version}；原回答固定为生成时选定的那次作答，不替换成最新作答。` };
}
