const sourceQuote = "先把总和初始化为0，再逐项累加，循环结束后返回总和。";
const description = "说明总和的初始值与循环结束后的返回时机";

function reviewedAnswer(questionId, answer, earned = 10) {
  const rawPoint = { rubric_id: "point-1", earned_points: earned, evidence_quote: answer,
    feedback: "核对了初始化与返回步骤。", grounding: { assessment: "supported", reason: "材料给出了累加循环的执行步骤。",
      sources: [{ segment_id: "segment-1", quote: sourceQuote }], given_assumptions: ["普通整数列表 numbers"] } };
  const raw = { question_id: questionId, needs_review: false, confidence: 0.9, rubric_scores: [rawPoint] };
  const row = { ...structuredClone(rawPoint), description, max_points: 10, needs_review: false,
    grounding: { ...structuredClone(rawPoint.grounding), citations: [{ id: "source-1", slots: [{ target_type: "video",
      series_id: "series", video_id: "video", start_seconds: 4, end_seconds: 10, text: sourceQuote }] }] } };
  const validated = { question_id: questionId, source_version: 3, needs_review: false, confidence: 0.9,
    score: earned, rubric_scores: [row] };
  return { question_id: questionId, question_type: "short_answer", answer, score: earned, max_score: 10, confidence: 0.9,
    needs_review: false, assessment_status: "graded", feedback: "这是用于界面验证的合成评阅，不是模型语义验收。",
    rubric_scores: [structuredClone(row)], grading_version: "practice-grounded-v5-independent",
    grading_review: { status: "agreed", source_version: 3, agreement_is_correctness_proof: false, reason: "逐点保存意见一致。",
      review_error: null, initial_judgment: raw, independent_judgments: [{ ...structuredClone(raw), answer_consistency: "consistent" }],
      initial_validated_judgment: validated, independent_validated_judgment: structuredClone(validated) } };
}

export function createPracticeTransferFixture() {
  const owner = { workspace_id: "workspace", actor_id: "student" };
  const originalQuestion = { id: "origin-question", type: "short_answer", max_score: 10,
    prompt: "给定普通整数列表 numbers，解释累加循环的初始值与返回时机。", learning_objective: "解释完整的循环求和过程" };
  const focusId = `${originalQuestion.id}:point-1`;
  const scenarios = ["给定空的普通整数列表 numbers", "给定普通整数列表 numbers=[2,3]", "给定含负数的普通整数列表 numbers=[-2,3]"];
  const questions = scenarios.map((scenario, index) => ({ id: `variant-question-${index + 1}`, type: "short_answer", max_score: 10,
    prompt: `${scenario}，说明累加循环的初始值、返回时机及结果。`, learning_objective: "在新情景中解释初始化与返回步骤",
    variant: { focus_ids: [focusId], scenario } }));
  const originAttemptId = "origin-attempt";
  const attemptId = "variant-attempt";
  const originSet = { id: "origin-set", scope: { ...owner }, source_version: 3, stale: false, status: "succeeded",
    questions: [originalQuestion], attempts: [{ id: "newer-origin-attempt", status: "succeeded" }, { id: originAttemptId, status: "succeeded" }] };
  const originAttempt = { id: originAttemptId, attempt_id: originAttemptId, set_id: originSet.id, scope: { ...owner },
    status: "succeeded", stale: false, needs_review: false, answers: [reviewedAnswer(originalQuestion.id, "先设总和为0，再逐项累加。", 4)] };
  const practiceSet = { id: "variant-set", scope: { ...owner }, source_version: 3, stale: false, status: "succeeded", questions,
    variant_origin: { set_id: originSet.id, attempt_id: originAttemptId, title: "原练习", source_version: 3,
      points: [{ focus_id: focusId, question_id: originalQuestion.id, point_id: "point-1", description,
        learning_objective: originalQuestion.learning_objective, max_points: 10, earned_points: 4, original_prompt: originalQuestion.prompt }] },
    attempts: [{ id: attemptId, status: "succeeded" }] };
  const attempt = { id: attemptId, attempt_id: attemptId, set_id: practiceSet.id, scope: { ...owner },
    status: "succeeded", stale: false, needs_review: false,
    answers: questions.map((question) => reviewedAnswer(question.id, "先令总和为0，逐项累加；循环结束后才返回总和，空列表仍返回0。")) };
  return { seriesId: "series", videoId: "video", owner, practiceSet, attempt, originSet, originAttempt };
}
