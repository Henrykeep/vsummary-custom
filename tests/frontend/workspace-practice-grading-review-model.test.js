import { describe, expect, it } from "vitest";
import { describePracticeGradingReview } from "@workspace/workspace/model/practiceGradingReview";

const question = { id: "question-1", type: "short_answer", prompt: "给定普通整数列表 numbers，解释两种求和实现及其作用。", max_score: 10 };
const context = { sourceVersion: 3, seriesId: "series", videoId: "video" };
const sourceQuote = "sum(numbers) 与累加循环都可以求普通整数列表的和。";

function rawPoint(identity, earned, evidence) {
  return { rubric_id: identity, earned_points: earned, evidence_quote: evidence, feedback: "说明了相同的求和作用。",
    grounding: { assessment: "supported", reason: "材料明确解释了两种实现。",
      sources: [{ segment_id: "segment", quote: sourceQuote }], given_assumptions: ["普通整数列表 numbers"] } };
}

function savedResult(status = "agreed", firstScores = [6, 4], secondScores = firstScores) {
  const original = { question_id: question.id, needs_review: false, confidence: 0.9,
    rubric_scores: [rawPoint("point-1", firstScores[0], "sum(numbers)"), rawPoint("point-2", firstScores[1], "累加循环")] };
  const independent = { ...structuredClone(original), answer_consistency: "consistent",
    rubric_scores: [rawPoint("point-1", secondScores[0], "sum(numbers)"), rawPoint("point-2", secondScores[1], "累加循环")] };
  const details = original.rubric_scores.map((point, index) => ({ ...structuredClone(point),
    description: index ? "解释累加循环" : "解释内置求和", max_points: index ? 4 : 6, needs_review: false,
    grounding: { ...structuredClone(point.grounding), citations: [{ id: "source-1", slots: [{ series_id: "series", video_id: "video",
      start_seconds: 4, end_seconds: 9, text: sourceQuote }] }] } }));
  const initialValidated = { question_id: question.id, source_version: 3, needs_review: false, confidence: 0.9,
    score: firstScores.reduce((total, score) => total + score, 0), rubric_scores: structuredClone(details) };
  const independentValidated = { ...structuredClone(initialValidated), score: secondScores.reduce((total, score) => total + score, 0),
    rubric_scores: details.map((point, index) => ({ ...structuredClone(point), earned_points: secondScores[index] })) };
  const reviewed = status !== "agreed";
  return { question_id: question.id, question_type: "short_answer", answer: "可以用 sum(numbers)，也可以用累加循环。",
    max_score: 10, score: reviewed ? null : initialValidated.score, needs_review: reviewed,
    assessment_status: reviewed ? "needs_review" : "graded", grading_version: "practice-grounded-v5-independent",
    rubric_scores: details.map((point) => ({ ...point, earned_points: reviewed ? null : point.earned_points, needs_review: reviewed })),
    grading_review: { status, reason: "后台保存的原因说明。", source_version: 3, agreement_is_correctness_proof: false,
      review_error: null, initial_judgment: original, independent_judgments: [independent],
      initial_validated_judgment: initialValidated, independent_validated_judgment: independentValidated } };
}

const view = (result = savedResult(), override = {}) => describePracticeGradingReview(question, result, { ...context, ...override });

describe("saved independent grading review adapter", () => {
  it("uses the answer's public result rows rather than a private question rubric", () => {
    expect(question.rubric).toBeUndefined();
    const result = view();
    expect(result.state).toBe("agreed");
    expect(result.points.map((point) => point.id)).toEqual(["point-1", "point-2"]);
    expect(result.points[0].initial.scoreLabel).toBe("6 / 6 · 评阅意见");
    expect(result.notice).toContain("不是确认成绩");
    expect(result.notice).toContain("不证明判断正确");
  });

  it("pairs by rubric id despite reversed independent point order", () => {
    const result = savedResult("disagreed", [3, 3], [2, 4]);
    result.grading_review.independent_judgments[0].rubric_scores.reverse();
    result.grading_review.independent_validated_judgment.rubric_scores.reverse();
    const output = view(result);
    expect(output.state).toBe("disagreed");
    expect(output.summary).toBe("2 个要点的评分意见不同，暂不确认分数");
    expect(output.points[0].initial.scoreLabel).toBe("3 / 6 · 评阅意见");
    expect(output.points[0].independent.scoreLabel).toBe("2 / 6 · 评阅意见");
    expect(result.score).toBeNull();
  });

  it("shows a valid zero candidate rather than treating zero as missing", () => {
    const output = view(savedResult("disagreed", [0, 4], [1, 4]));
    expect(output.points[0].initial.scoreLabel).toBe("0 / 6 · 评阅意见");
  });

  it("accepts empty but matching student evidence only for a zero candidate", () => {
    const result = savedResult("disagreed", [0, 4], [1, 4]);
    result.grading_review.initial_judgment.rubric_scores[0].evidence_quote = "";
    result.grading_review.initial_validated_judgment.rubric_scores[0].evidence_quote = "";
    const output = view(result);
    expect(output.state).toBe("disagreed");
    expect(output.points[0].initial.scoreLabel).toBe("0 / 6 · 评阅意见");
    expect(output.points[0].initial.evidenceQuote).toBeNull();
  });

  it.each([null, undefined, 42, ["sum(numbers)"], "没有出现在完整作答中的原话"])(
    "rejects invalid raw student evidence even when the validated zero quote was cleared: %s", (quote) => {
      const result = savedResult("agreed", [0, 4]);
      result.grading_review.initial_judgment.rubric_scores[0].evidence_quote = quote;
      result.grading_review.initial_validated_judgment.rubric_scores[0].evidence_quote = "";
      result.rubric_scores[0].evidence_quote = "";
      const output = view(result);
      expect(output.state).toBe("unverified");
      expect(output.points[0].initial.available).toBe(false);
      expect(output.points.every((point) => point.initial.scoreLabel === null && point.independent.scoreLabel === null)).toBe(true);
    });

  it("does not treat whitespace-only student evidence as reliable positive credit", () => {
    const result = savedResult();
    result.grading_review.initial_judgment.rubric_scores[0].evidence_quote = " ";
    result.grading_review.initial_validated_judgment.rubric_scores[0].evidence_quote = " ";
    result.rubric_scores[0].evidence_quote = " ";
    expect(view(result).state).toBe("unverified");
    expect(view(result).points[0].initial.scoreLabel).toBeNull();
  });

  it.each([null, undefined, false, ["说明作用"], "", "  ", "x".repeat(2001)])("rejects malformed raw point feedback %s", (feedback) => {
    const result = savedResult();
    result.grading_review.independent_judgments[0].rubric_scores[0].feedback = feedback;
    const output = view(result);
    expect(output.state).toBe("unverified");
    expect(output.points[0].independent.available).toBe(false);
    expect(output.points[0].independent.scoreLabel).toBeNull();
  });

  it("does not display a new feedback reason injected into a reliable validated opinion", () => {
    const result = savedResult();
    result.grading_review.independent_validated_judgment.rubric_scores[0].feedback = "原评阅没有说过的扣分理由。";
    const output = view(result);
    expect(output.state).toBe("unverified");
    expect(output.points[0].independent.available).toBe(false);
    expect(output.points[0].independent.comment).toBeNull();
  });

  it("preserves the real backend diagnosis prefix and full long raw feedback for unsupported evidence", () => {
    const result = savedResult("needs_review");
    const raw = result.grading_review.independent_judgments[0].rubric_scores[0];
    const stage = result.grading_review.independent_validated_judgment;
    raw.feedback = "完整原意见。".repeat(250);
    raw.grounding.assessment = "insufficient";
    raw.grounding.reason = "缺少可确认的条件。".repeat(350);
    stage.needs_review = true;
    stage.score = null;
    stage.rubric_scores.forEach((point) => { point.needs_review = true; point.earned_points = null; });
    const point = stage.rubric_scores[0];
    point.grounding.assessment = raw.grounding.assessment;
    point.grounding.reason = raw.grounding.reason;
    point.feedback = `课程依据待复核：${point.grounding.reason}\n模型原意见（非可靠扣分依据）：${raw.feedback}`;
    expect(point.feedback.length).toBeGreaterThan(2000);
    const output = view(result);
    expect(output.state).toBe("needs_review");
    expect(output.points[0].independent.available).toBe(true);
    expect(output.points[0].independent.comment).toBe(point.feedback);
    expect(output.points[0].independent.scoreLabel).toBeNull();
  });

  it.each(["failed", "missing", "needs_review"])("never reveals candidate numbers in %s", (status) => {
    const result = savedResult(status);
    if (status === "failed") result.grading_review.review_error = "unavailable";
    const output = view(result);
    expect(output.state).toBe(status);
    expect(output.points.every((point) => point.initial.scoreLabel === null && point.independent.scoreLabel === null)).toBe(true);
    expect(result.score).toBeNull();
  });

  it("distinguishes an invalid review output from a service that did not complete", () => {
    const result = savedResult("failed");
    result.grading_review.review_error = "invalid_response";
    expect(view(result).summary).toContain("结构校验");
    result.grading_review.review_error = "unavailable";
    expect(view(result).summary).toContain("未完成");
    expect(view(result).summary).not.toContain("答错");
  });

  it.each(["contradictory", "uncertain"])("keeps %s consistency separate from equal point scores", (consistency) => {
    const result = savedResult("needs_review");
    result.grading_review.independent_judgments[0].answer_consistency = consistency;
    expect(view(result).summary).toContain("一致性风险");
    expect(view(result).points[0].independent.scoreLabel).toBeNull();
  });

  it("does not turn insufficient evidence into a contradiction", () => {
    const result = savedResult("needs_review");
    const stage = result.grading_review.independent_validated_judgment;
    stage.needs_review = true;
    stage.score = null;
    for (const point of stage.rubric_scores) {
      point.needs_review = true;
      point.earned_points = null;
      point.grounding.assessment = "insufficient";
    }
    result.grading_review.independent_judgments[0].rubric_scores.forEach((point) => { point.grounding.assessment = "insufficient"; });
    const output = view(result);
    expect(output.summary).toContain("课程依据不足");
    expect(output.summary).not.toContain("反驳");
    expect(output.points[0].independent.groundingLabel).toContain("不能据此判定对错");
  });

  it("labels a contradiction assessment as that reviewer's opinion rather than a fact", () => {
    const result = savedResult("needs_review");
    const stage = result.grading_review.independent_validated_judgment;
    stage.needs_review = true;
    stage.score = null;
    stage.rubric_scores[0].earned_points = null;
    stage.rubric_scores[0].needs_review = true;
    stage.rubric_scores[0].grounding.assessment = "contradicted";
    result.grading_review.independent_judgments[0].rubric_scores[0].grounding.assessment = "contradicted";
    const output = view(result);
    expect(output.points[0].independent.groundingLabel).toContain("该评阅认为");
    expect(output.points[0].differenceLabel).toBe("课程依据判断不同");
  });

  it.each(["answer", "point", "raw_point"])("rejects duplicate %s without making an arbitrary pair", (kind) => {
    const result = savedResult();
    if (kind === "answer") result.grading_review.independent_judgments.push(structuredClone(result.grading_review.independent_judgments[0]));
    if (kind === "point") result.grading_review.independent_validated_judgment.rubric_scores[1] = structuredClone(result.grading_review.independent_validated_judgment.rubric_scores[0]);
    if (kind === "raw_point") result.grading_review.independent_judgments[0].rubric_scores[1] = structuredClone(result.grading_review.independent_judgments[0].rubric_scores[0]);
    const output = view(result);
    expect(output.state).toBe("unverified");
    expect(output.points[0].independent.available).toBe(false);
    expect(output.points.every((point) => point.initial.scoreLabel === null && point.independent.scoreLabel === null)).toBe(true);
  });

  it.each(["raw_id", "validated_id", "result_id", "source", "state", "error", "proof", "version"])("does not certify an invalid %s trace", (kind) => {
    const result = savedResult();
    if (kind === "raw_id") result.grading_review.independent_judgments[0].question_id = "other";
    if (kind === "validated_id") result.grading_review.independent_validated_judgment.question_id = "other";
    if (kind === "result_id") result.question_id = "other";
    if (kind === "source") result.grading_review.source_version = 4;
    if (kind === "state") result.grading_review.status = "done";
    if (kind === "error") result.grading_review.review_error = "new_unknown_error";
    if (kind === "proof") result.grading_review.agreement_is_correctness_proof = true;
    if (kind === "version") result.grading_version = "practice-grounded-v4";
    const output = view(result);
    expect(output.state).toBe("unverified");
    expect(output.points.every((point) => point.initial.scoreLabel === null && point.independent.scoreLabel === null)).toBe(true);
  });

  it.each([null, undefined, NaN, Infinity, true, "3", -1, 11])("withholds malformed candidate point score %s", (earned) => {
    const result = savedResult();
    result.grading_review.independent_validated_judgment.rubric_scores[0].earned_points = earned;
    expect(view(result).state).toBe("unverified");
    expect(view(result).points[0].independent.scoreLabel).toBeNull();
  });

  it("does not certify inconsistent result, question or per-stage totals", () => {
    for (const change of [
      (result) => { result.max_score = 9; },
      (result) => { result.grading_review.independent_validated_judgment.score = 9; },
      (result) => { result.score = 9; },
      (result) => { result.needs_review = true; },
      (result) => { result.assessment_status = "needs_review"; },
    ]) {
      const result = savedResult();
      change(result);
      expect(view(result).state).toBe("unverified");
    }
    expect(describePracticeGradingReview({ ...question, max_score: 9 }, savedResult(), context).state).toBe("unverified");
  });

  it.each([null, undefined, NaN, Infinity, true, "6", -1, 7])("rejects a malformed published point score %s", (earned) => {
    const result = savedResult();
    result.rubric_scores[0].earned_points = earned;
    const output = view(result);
    expect(output.state).toBe("unverified");
    expect(output.points.every((point) => point.initial.scoreLabel === null && point.independent.scoreLabel === null)).toBe(true);
  });

  it.each([true, null, undefined, "false"])("requires strictly false published point needs_review rather than %s", (needsReview) => {
    const result = savedResult();
    result.rubric_scores[0].needs_review = needsReview;
    expect(view(result).state).toBe("unverified");
    expect(view(result).points[0].initial.scoreLabel).toBeNull();
  });

  it("does not certify published point disagreement even when the published total matches both opinions", () => {
    const result = savedResult("agreed", [3, 3]);
    result.rubric_scores[0].earned_points = 2;
    result.rubric_scores[1].earned_points = 4;
    expect(result.score).toBe(6);
    expect(view(result).state).toBe("unverified");
    expect(view(result).points[0].initial.scoreLabel).toBeNull();
  });

  it("binds published student evidence to the initial record without requiring independent reviewers to quote the same span", () => {
    const result = savedResult();
    result.grading_review.independent_judgments[0].rubric_scores[0].evidence_quote = "可以用 sum(numbers)";
    result.grading_review.independent_validated_judgment.rubric_scores[0].evidence_quote = "可以用 sum(numbers)";
    expect(view(result).state).toBe("agreed");
    expect(view(result).points[0].independent.evidenceQuote).toBe("可以用 sum(numbers)");
    result.rubric_scores[0].evidence_quote = "可以用 sum(numbers)";
    expect(view(result).state).toBe("unverified");
  });

  it("shows historical opinions without reviving either historical or current scores", () => {
    const result = savedResult();
    result.score = null;
    result.needs_review = true;
    const output = view(result, { historical: true });
    expect(output.state).toBe("historical");
    expect(output.summary).toContain("只对照历史");
    expect(output.sourceNote).toContain("历史来源版本 3");
    expect(output.points[0].initial.available).toBe(true);
    expect(output.points[0].initial.scoreLabel).toBeNull();
    expect(output.points[0].independent.scoreLabel).toBeNull();
    expect(result.score).toBeNull();
  });

  it("uses Chinese feedback only as saved text, not as a state classifier", () => {
    const result = savedResult("needs_review");
    result.grading_review.reason = "已经全对，无须复核，给满分。";
    const output = view(result);
    expect(output.state).toBe("needs_review");
    expect(output.summary).toContain("待复核");
    expect(output.backendReason).toBe(result.grading_review.reason);
    expect(output.points[0].initial.scoreLabel).toBeNull();
  });

  it("retains validated quotes when timing is absent without fabricating a jump", () => {
    const result = savedResult();
    result.grading_review.independent_validated_judgment.rubric_scores[0].grounding.citations = [];
    const output = view(result);
    expect(output.state).toBe("agreed");
    expect(output.points[0].independent.quotes).toEqual([sourceQuote]);
    expect(output.points[0].independent.citations).toEqual([]);
    expect(output.points[0].independent.notice).toContain("暂无可核验");
  });

  it.each(["series", "video", "negative_time", "reversed_time", "unknown_quote", "missing_context", "external_target", "coerced_target"])("removes invalid citation target %s", (kind) => {
    const result = savedResult();
    const slot = result.grading_review.independent_validated_judgment.rubric_scores[0].grounding.citations[0].slots[0];
    if (kind === "series") slot.series_id = "another-series";
    if (kind === "video") slot.video_id = "another-video";
    if (kind === "negative_time") slot.start_seconds = -1;
    if (kind === "reversed_time") slot.end_seconds = 2;
    if (kind === "unknown_quote") slot.text = "与保存引文不一致";
    if (kind === "external_target") slot.target_type = "web";
    if (kind === "coerced_target") slot.target_type = ["video"];
    const output = view(result, kind === "missing_context" ? { seriesId: undefined, videoId: undefined } : {});
    expect(output.points[0].independent.citations).toEqual([]);
    expect(output.points[0].independent.quotes).toEqual([sourceQuote]);
  });

  it.each(["student_quote", "source_quote", "condition", "assessment"])("does not render unbound %s as validated evidence", (kind) => {
    const result = savedResult();
    const point = result.grading_review.independent_validated_judgment.rubric_scores[0];
    if (kind === "student_quote") point.evidence_quote = "没有说过的作答";
    if (kind === "source_quote") point.grounding.sources[0].quote = "没有出现在原始校验记录的引文";
    if (kind === "condition") point.grounding.given_assumptions = ["未给定的非负条件"];
    if (kind === "assessment") point.grounding.assessment = "__proto__";
    const output = view(result);
    expect(output.state).toBe("unverified");
    expect(output.points[0].independent.available).toBe(false);
    expect(output.points[0].independent.quotes).toEqual([]);
  });

  it.each(["assessment_array", "assessment_upgrade", "assessment_conflict", "reason_null", "reason_short", "reason_long",
    "sources_null", "sources_object", "source_null", "source_id_array", "source_id_long", "source_quote_short",
    "source_quote_long", "source_quote_number", "sources_excess", "conditions_null", "condition_number", "condition_array",
    "condition_short", "condition_long", "conditions_excess", "extra_field", "source_extra_field"])("rejects the full malformed raw grounding record: %s", (kind) => {
    const result = savedResult();
    const grounding = result.grading_review.independent_judgments[0].rubric_scores[0].grounding;
    if (kind === "assessment_array") grounding.assessment = ["supported"];
    if (kind === "assessment_upgrade") grounding.assessment = "insufficient";
    if (kind === "assessment_conflict") grounding.assessment = "contradicted";
    if (kind === "reason_null") grounding.reason = null;
    if (kind === "reason_short") grounding.reason = "ab";
    if (kind === "reason_long") grounding.reason = "a".repeat(4001);
    if (kind === "sources_null") grounding.sources = null;
    if (kind === "sources_object") grounding.sources = {};
    if (kind === "source_null") grounding.sources.push(null);
    if (kind === "source_id_array") grounding.sources[0].segment_id = ["segment"];
    if (kind === "source_id_long") grounding.sources[0].segment_id = "a".repeat(129);
    if (kind === "source_quote_short") grounding.sources[0].quote = "ab";
    if (kind === "source_quote_long") grounding.sources[0].quote = "a".repeat(4001);
    if (kind === "source_quote_number") grounding.sources[0].quote = 42;
    if (kind === "sources_excess") grounding.sources = Array.from({ length: 9 }, () => structuredClone(grounding.sources[0]));
    if (kind === "conditions_null") grounding.given_assumptions = null;
    if (kind === "condition_number") grounding.given_assumptions.push(42);
    if (kind === "condition_array") grounding.given_assumptions.push(["普通整数列表 numbers"]);
    if (kind === "condition_short") grounding.given_assumptions.push("ab");
    if (kind === "condition_long") grounding.given_assumptions.push("a".repeat(2001));
    if (kind === "conditions_excess") grounding.given_assumptions = Array.from({ length: 11 }, () => "给定条件");
    if (kind === "extra_field") grounding.unrecognized_assessment = "supported";
    if (kind === "source_extra_field") grounding.sources[0].unexpected_source = "unverified";
    const output = view(result);
    expect(output.state).toBe("unverified");
    expect(output.points[0].independent.available).toBe(false);
    expect(output.points[0].independent.quotes).toEqual([]);
    expect(output.points[0].independent.citations).toEqual([]);
  });

  it("preserves a real backend supported-to-insufficient downgrade and filtered evidence without restoring credit", () => {
    const result = savedResult("needs_review");
    const raw = result.grading_review.independent_judgments[0];
    const validated = result.grading_review.independent_validated_judgment;
    raw.rubric_scores[0].grounding.sources.push({ segment_id: "unknown", quote: "原材料中无法核验的引文。" });
    raw.rubric_scores[0].grounding.given_assumptions.push("题面中没有给出的条件");
    validated.needs_review = true;
    validated.score = null;
    validated.rubric_scores.forEach((point) => { point.needs_review = true; point.earned_points = null; });
    validated.rubric_scores[0].grounding.assessment = "insufficient";
    validated.rubric_scores[0].grounding.reason = "课程依据或题面条件无法核验，不能据此确认分数。";
    const output = view(result);
    expect(output.state).toBe("needs_review");
    expect(output.summary).toContain("课程依据不足");
    expect(output.points[0].independent.available).toBe(true);
    expect(output.points[0].independent.quotes).toEqual([sourceQuote]);
    expect(output.points[0].independent.conditions).toEqual(["普通整数列表 numbers"]);
    expect(output.points[0].independent.scoreLabel).toBeNull();
  });

  it.each(["raw", "validated"])("does not bind a one-sided null %s grounding to a supported record", (side) => {
    const result = savedResult();
    const trace = result.grading_review;
    if (side === "raw") trace.independent_judgments[0].rubric_scores[0].grounding = null;
    if (side === "validated") trace.independent_validated_judgment.rubric_scores[0].grounding = null;
    expect(view(result).state).toBe("unverified");
    expect(view(result).points[0].independent.available).toBe(false);
  });

  it("retains a legitimate pair of null grounding opinions as unverified text without candidate scores", () => {
    const result = savedResult("needs_review");
    result.grading_review.independent_judgments[0].rubric_scores[0].grounding = null;
    const validated = result.grading_review.independent_validated_judgment;
    validated.needs_review = true;
    validated.score = null;
    validated.rubric_scores.forEach((point) => { point.needs_review = true; point.earned_points = null; });
    validated.rubric_scores[0].grounding = null;
    const output = view(result);
    expect(output.state).toBe("needs_review");
    expect(output.points[0].independent.available).toBe(true);
    expect(output.points[0].independent.groundingLabel).toBe("尚无可核对的课程依据");
    expect(output.points[0].independent.scoreLabel).toBeNull();
  });

  it("labels different extracted conditions without calling either set a proven premise", () => {
    const result = savedResult();
    result.grading_review.independent_judgments[0].rubric_scores[0].grounding.given_assumptions = [];
    result.grading_review.independent_validated_judgment.rubric_scores[0].grounding.given_assumptions = [];
    const output = view(result);
    expect(output.points[0].differenceLabel).toBe("提取的条件不同");
    expect(output.points[0].initial.conditions).toEqual(["普通整数列表 numbers"]);
  });

  it("does not reveal a legacy, unanswered, choice or attempt-level review as this question's independent grade", () => {
    const result = savedResult();
    expect(view({ ...result, answer: "  " })).toBeNull();
    expect(view({ ...result, grading_review: undefined })).toBeNull();
    expect(view({ ...result, question_type: "single_choice" })).toBeNull();
    expect(view(null)).toBeNull();
    expect(describePracticeGradingReview(question, { ...result, grading_review: undefined }, context)).toBeNull();
  });

  it("does not change the stored result while constructing a view", () => {
    const result = savedResult("disagreed", [3, 3], [2, 4]);
    const original = structuredClone(result);
    view(result);
    expect(result).toEqual(original);
  });
});
