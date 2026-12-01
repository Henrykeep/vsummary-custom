export const PRACTICE_QUESTION_TYPES = [
  { id: "single_choice", label: "单选题", description: "从选项中选择一个答案" },
  { id: "short_answer", label: "简答题", description: "用自己的话解释与推理" },
  { id: "multiple_choice", label: "多选题", description: "选择所有符合条件的选项" },
];

export const DEFAULT_PRACTICE_QUESTION_TYPES = PRACTICE_QUESTION_TYPES.map((type) => type.id);
export const CHOICE_SCORING_RULE = "单选选对才得分；多选必须全部选对，漏选或错选均为 0 分。不设部分分。";

export function getPracticeQuestionType(question) {
  const value = question?.question_type ?? question?.type;
  return PRACTICE_QUESTION_TYPES.some((type) => type.id === value) ? value : "short_answer";
}

export function getPracticeQuestionTypeLabel(question) {
  return PRACTICE_QUESTION_TYPES.find((type) => type.id === getPracticeQuestionType(question)).label;
}

export function getPracticeOptions(question) {
  const seen = new Set();
  return (Array.isArray(question?.options) ? question.options : []).filter((option) => {
    if (!option || !/^[A-F]$/.test(option.id) || typeof option.text !== "string" || !option.text.trim() || seen.has(option.id)) return false;
    seen.add(option.id);
    return true;
  }).map(({ id, text }) => ({ id, text }));
}

export function getPracticeSelectedOptionIds(question, answer) {
  if (typeof answer !== "string" || getPracticeQuestionType(question) === "short_answer") return [];
  const requested = [...new Set(answer.split(",").map((value) => value.trim()).filter(Boolean))];
  const options = getPracticeOptions(question);
  if (requested.some((id) => !options.some((option) => option.id === id))) return [];
  if (getPracticeQuestionType(question) === "single_choice" && requested.length !== 1) return [];
  return options.filter((option) => requested.includes(option.id)).map((option) => option.id);
}

export function normalizePracticeAnswer(question, answer) {
  if (typeof answer !== "string") return "";
  return getPracticeQuestionType(question) === "short_answer" ? answer : getPracticeSelectedOptionIds(question, answer).join(",");
}

export function serializePracticeAnswer(question, answer) {
  return normalizePracticeAnswer(question, answer).trim();
}

export function normalizePracticeDraft(questions, value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries((questions ?? []).filter((question) => typeof value[question.id] === "string")
    .map((question) => [question.id, normalizePracticeAnswer(question, value[question.id])]));
}

export function hasInvalidPracticeDraft(questions, value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return true;
  return (questions ?? []).some((question) => Object.prototype.hasOwnProperty.call(value, question.id)
    && (typeof value[question.id] !== "string" || Boolean(value[question.id].trim() && !normalizePracticeAnswer(question, value[question.id]))));
}

export function formatPracticeAnswer(question, answer) {
  if (getPracticeQuestionType(question) === "short_answer") return serializePracticeAnswer(question, answer) || "未作答";
  const selected = getPracticeSelectedOptionIds(question, answer);
  return getPracticeOptions(question).filter((option) => selected.includes(option.id)).map((option) => `${option.id}. ${option.text}`).join("\n") || "未作答";
}

export function normalizePracticeQuestionTypes(types) {
  return PRACTICE_QUESTION_TYPES.filter((type) => Array.isArray(types) && types.includes(type.id)).map((type) => type.id);
}

export function buildPracticeQuestionPlan(types, count) {
  const selected = normalizePracticeQuestionTypes(types);
  if (!selected.length) return [];
  return Array.from({ length: count }, (_, index) => selected[index % selected.length]);
}
