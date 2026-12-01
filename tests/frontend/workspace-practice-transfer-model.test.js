import { describe, expect, it } from "vitest";
import { describePracticeTransferComparison, getPracticeTransferOrigin, practiceTransferScopeKey } from "@workspace/workspace/model/practiceTransferComparison";
import { createPracticeTransferFixture } from "../fixtures/practiceTransferComparison";

const view = (fixture) => describePracticeTransferComparison(fixture);

describe("learning transfer comparison records", () => {
  it("maps every new question by saved focus ids and fixes the exact original attempt", () => {
    const fixture = createPracticeTransferFixture();
    const before = structuredClone(fixture);
    const comparison = view(fixture);
    expect(comparison.state).toBe("ready");
    expect(getPracticeTransferOrigin(fixture.practiceSet, fixture.attempt, fixture.owner)).toEqual({ setId: "origin-set", attemptId: "origin-attempt" });
    expect(comparison.focuses[0].original.answer).toBe(fixture.originAttempt.answers[0].answer);
    expect(comparison.focuses[0].variants.map((question) => question.questionId)).toEqual(fixture.practiceSet.questions.map((question) => question.id));
    expect(comparison.sourceNote).toContain("不替换成最新作答");
    expect(comparison.notice).toContain("不比较分数");
    expect(comparison.notice).toContain("不自动判断已经掌握");
    expect(fixture).toEqual(before);
  });

  it("never exposes scores as a comparison metric", () => {
    const comparison = view(createPracticeTransferFixture());
    for (const side of [comparison.focuses[0].original, ...comparison.focuses[0].variants]) {
      expect(side).not.toHaveProperty("score");
      expect(side.review.state).toBe("agreed");
      expect(side.review.points.every((point) => point.initial.scoreLabel === null && point.independent.scoreLabel === null)).toBe(true);
    }
  });

  it("keeps full long answers including the tail without inferring semantic progress", () => {
    const fixture = createPracticeTransferFixture();
    fixture.originAttempt.answers[0].answer = `${"原解释的完整步骤。".repeat(1500)}原回答末尾`;
    fixture.attempt.answers[0].answer = `${"新解释的完整步骤。".repeat(1500)}变式回答末尾`;
    const comparison = view(fixture);
    expect(comparison.focuses[0].original.answer).toBe(fixture.originAttempt.answers[0].answer);
    expect(comparison.focuses[0].variants[0].answer).toBe(fixture.attempt.answers[0].answer);
    expect(comparison.focuses[0]).not.toHaveProperty("improved");
    expect(comparison).not.toHaveProperty("mastery");
  });

  it("pairs independently of new question and answer ordering", () => {
    const fixture = createPracticeTransferFixture();
    fixture.practiceSet.questions.reverse();
    fixture.attempt.answers.reverse();
    fixture.originSet.attempts.reverse();
    const comparison = view(fixture);
    expect(comparison.state).toBe("ready");
    expect(comparison.focuses[0].variants[0].questionId).toBe("variant-question-3");
    expect(comparison.focuses[0].variants[0].answer).toBe(fixture.attempt.answers.find((answer) => answer.question_id === "variant-question-3").answer);
  });

  it("handles many-to-many focus relationships without duplicating or guessing targets", () => {
    const fixture = createPracticeTransferFixture();
    const secondQuestion = { ...fixture.originSet.questions[0], id: "second-origin-question", prompt: "给定普通整数列表 numbers，解释循环结束后的返回步骤。" };
    const secondAnswer = { ...structuredClone(fixture.originAttempt.answers[0]), question_id: secondQuestion.id, answer: "返回总和。" };
    delete secondAnswer.grading_review;
    fixture.originSet.questions.push(secondQuestion);
    fixture.originAttempt.answers.push(secondAnswer);
    const secondPoint = { ...fixture.practiceSet.variant_origin.points[0], focus_id: `${secondQuestion.id}:point-1`,
      question_id: secondQuestion.id, original_prompt: secondQuestion.prompt };
    fixture.practiceSet.variant_origin.points.push(secondPoint);
    fixture.practiceSet.questions[1].variant.focus_ids = [secondPoint.focus_id];
    fixture.practiceSet.questions[2].variant.focus_ids.push(secondPoint.focus_id);
    const comparison = view(fixture);
    expect(comparison.state).toBe("ready");
    expect(comparison.focuses.map((focus) => focus.id)).toEqual(["origin-question:point-1", "second-origin-question:point-1"]);
    expect(comparison.focuses[0].variants.map((question) => question.questionId)).toEqual(["variant-question-1", "variant-question-3"]);
    expect(comparison.focuses[1].variants.map((question) => question.questionId)).toEqual(["variant-question-2", "variant-question-3"]);
    expect(comparison.focuses[1].original.answer).toBe("返回总和。");
  });

  it("does not label a partially covered set as a complete transfer comparison", () => {
    const fixture = createPracticeTransferFixture();
    fixture.practiceSet.variant_origin.points.push({ ...fixture.practiceSet.variant_origin.points[0],
      focus_id: "another-question:point-1", question_id: "another-question" });
    expect(view(fixture).state).toBe("unavailable");
    expect(view(fixture).reason).toContain("没有可核对");
  });

  it("accepts the full 1500-character scenario but does not publish a longer scenario", () => {
    const fixture = createPracticeTransferFixture();
    const question = fixture.practiceSet.questions[0];
    question.variant.scenario = "情".repeat(1500);
    question.prompt = `${question.variant.scenario}，解释初始化与返回步骤。`;
    expect(view(fixture).state).toBe("ready");
    question.variant.scenario += "境";
    question.prompt = `${question.variant.scenario}，解释初始化与返回步骤。`;
    expect(view(fixture).state).toBe("unavailable");
  });

  it("uses a new rubric only for its own question, never the original rubric's identity", () => {
    const fixture = createPracticeTransferFixture();
    for (const result of fixture.attempt.answers) {
      result.rubric_scores[0].rubric_id = "point-7";
      result.grading_review.initial_judgment.rubric_scores[0].rubric_id = "point-7";
      result.grading_review.independent_judgments[0].rubric_scores[0].rubric_id = "point-7";
      result.grading_review.initial_validated_judgment.rubric_scores[0].rubric_id = "point-7";
      result.grading_review.independent_validated_judgment.rubric_scores[0].rubric_id = "point-7";
    }
    const comparison = view(fixture);
    expect(comparison.state).toBe("ready");
    expect(comparison.focuses[0].original.review.points[0].id).toBe("point-1");
    expect(comparison.focuses[0].variants[0].review.points[0].id).toBe("point-7");
  });

  it.each(["practiceSet", "attempt", "originSet", "originAttempt"])("keeps %s staleness as historical without claiming current weakness", (key) => {
    const fixture = createPracticeTransferFixture();
    fixture[key].stale = true;
    const comparison = view(fixture);
    expect(comparison.state).toBe("historical");
    expect(comparison.focuses[0].original.answerStatus).toBe("historical");
    expect(comparison.focuses[0].variants[0].answerStatus).toBe("historical");
    expect(comparison.focuses[0].targetNotice).toContain("不等于你当前仍有");
    expect(comparison.focuses[0].original.review.state).toBe("historical");
  });

  it.each(["failed", "cancelled", "running", "retrying"])("shows preserved submitted answers after %s without showing unfinished judgments", (status) => {
    const fixture = createPracticeTransferFixture();
    fixture.attempt.status = status;
    const comparison = view(fixture);
    expect(comparison.state).toBe("ready");
    expect(comparison.focuses[0].variants[0].answerStatus).toBe("submitted");
    expect(comparison.focuses[0].variants[0].review).toBeNull();
  });

  it("distinguishes an explicitly empty answer from a missing answer record", () => {
    const fixture = createPracticeTransferFixture();
    fixture.attempt.answers[0].answer = " \n ";
    fixture.attempt.answers.splice(1, 1);
    const comparison = view(fixture);
    expect(comparison.focuses[0].variants[0].answerStatus).toBe("unanswered");
    expect(comparison.focuses[0].variants[1].answerStatus).toBe("missing");
    expect(comparison.focuses[0].variants[1].answer).toBe("");
  });

  it("does not relabel pending review as a wrong answer", () => {
    const fixture = createPracticeTransferFixture();
    fixture.attempt.answers[0].needs_review = true;
    fixture.attempt.answers[0].grading_review.status = "missing";
    expect(view(fixture).focuses[0].variants[0].answerStatus).toBe("needs_review");
    expect(view(fixture).focuses[0].variants[0].answer).toBe(fixture.attempt.answers[0].answer);
  });

  it("keeps raw explanations when a saved legacy review has no detailed rubric", () => {
    const fixture = createPracticeTransferFixture();
    delete fixture.originAttempt.answers[0].rubric_scores;
    delete fixture.originAttempt.answers[0].grading_review;
    const comparison = view(fixture);
    expect(comparison.state).toBe("ready");
    expect(comparison.focuses[0].original.review).toBeNull();
    expect(comparison.focuses[0].targetNotice).toContain("细则不完整");
  });

  it("formats only the selected letters of an original choice question", () => {
    const fixture = createPracticeTransferFixture();
    const question = fixture.originSet.questions[0];
    question.type = "single_choice";
    question.options = [{ id: "A", text: "循环后返回" }, { id: "B", text: "循环内返回" }];
    fixture.originAttempt.answers[0].answer = "B";
    fixture.practiceSet.variant_origin.points[0].point_id = "objective";
    fixture.practiceSet.variant_origin.points[0].focus_id = `${question.id}:objective`;
    fixture.practiceSet.variant_origin.points[0].description = question.learning_objective;
    fixture.practiceSet.questions.forEach((variant) => { variant.variant.focus_ids = [`${question.id}:objective`]; });
    const comparison = view(fixture);
    expect(comparison.state).toBe("ready");
    expect(comparison.focuses[0].original.answer).toBe("B");
    expect(comparison.focuses[0].original.answerOptions).toContain("循环内返回");
    expect(comparison.focuses[0].original.review).toBeNull();
  });

  it("preserves the exact original short-answer whitespace rather than normalizing a record", () => {
    const fixture = createPracticeTransferFixture();
    fixture.originAttempt.answers[0].answer = "  第一行。\n  第二行。  \n";
    expect(view(fixture).focuses[0].original.answer).toBe("  第一行。\n  第二行。  \n");
  });

  it.each(["Z", "A,A", "A,B", "b", "A，B"])("preserves malformed original choice %s without calling it unanswered", (answer) => {
    const fixture = createPracticeTransferFixture();
    const question = fixture.originSet.questions[0];
    question.type = "single_choice";
    question.options = [{ id: "A", text: "循环后返回" }, { id: "B", text: "循环内返回" }];
    fixture.originAttempt.answers[0].answer = answer;
    fixture.practiceSet.variant_origin.points[0].point_id = "objective";
    fixture.practiceSet.variant_origin.points[0].focus_id = `${question.id}:objective`;
    fixture.practiceSet.variant_origin.points[0].description = question.learning_objective;
    fixture.practiceSet.questions.forEach((variant) => { variant.variant.focus_ids = [`${question.id}:objective`]; });
    const original = view(fixture).focuses[0].original;
    expect(original.answer).toBe(answer);
    expect(original.answerOptions).toBeNull();
    expect(original.answerStatus).toBe("invalid");
    expect(original.answerNotice).toContain("不当作未作答");
  });

  const mutations = [
    ["origin id", (fixture) => { fixture.originSet.id = "other-set"; }],
    ["origin attempt id", (fixture) => { fixture.originAttempt.id = "newer-origin-attempt"; }],
    ["origin attempt echo", (fixture) => { fixture.originAttempt.attempt_id = "other-attempt"; }],
    ["origin parent set", (fixture) => { fixture.originAttempt.set_id = "other-set"; }],
    ["current attempt echo", (fixture) => { fixture.attempt.attempt_id = "other-attempt"; }],
    ["current parent set", (fixture) => { fixture.attempt.set_id = "other-set"; }],
    ["origin version", (fixture) => { fixture.originSet.source_version = 4; }],
    ["variant version", (fixture) => { fixture.practiceSet.source_version = 4; }],
    ["boolean version", (fixture) => { fixture.practiceSet.variant_origin.source_version = true; }],
    ["numeric string version", (fixture) => { fixture.originSet.source_version = "3"; }],
    ["deleted original attempt", (fixture) => { fixture.originSet.attempts.pop(); }],
    ["changed attempt status", (fixture) => { fixture.originSet.attempts[1].status = "running"; }],
    ["duplicate attempt summaries", (fixture) => { fixture.originSet.attempts.push(structuredClone(fixture.originSet.attempts[1])); }],
    ["changed original prompt", (fixture) => { fixture.originSet.questions[0].prompt += "不同题目"; }],
    ["changed original rubric description", (fixture) => { fixture.originAttempt.answers[0].rubric_scores[0].description = "另一个目标"; }],
    ["changed original rubric id", (fixture) => { fixture.originAttempt.answers[0].rubric_scores[0].rubric_id = "other-point"; }],
    ["changed original rubric maximum", (fixture) => { fixture.originAttempt.answers[0].rubric_scores[0].max_points = 9; }],
    ["duplicate original rubric", (fixture) => { fixture.originAttempt.answers[0].rubric_scores.push(structuredClone(fixture.originAttempt.answers[0].rubric_scores[0])); }],
    ["missing variant links", (fixture) => { delete fixture.practiceSet.questions[0].variant; }],
    ["unknown variant focus", (fixture) => { fixture.practiceSet.questions[0].variant.focus_ids = ["unknown"]; }],
    ["partially unknown variant focus", (fixture) => { fixture.practiceSet.questions[0].variant.focus_ids.push("unknown"); }],
    ["duplicate variant focus", (fixture) => { fixture.practiceSet.questions[0].variant.focus_ids.push(fixture.practiceSet.questions[0].variant.focus_ids[0]); }],
    ["missing scenario text", (fixture) => { fixture.practiceSet.questions[0].variant.scenario = "不是题面中的情景"; }],
    ["malformed variant focus", (fixture) => { fixture.practiceSet.questions[0].variant.focus_ids = [42]; }],
    ["self referential origin", (fixture) => { fixture.practiceSet.variant_origin.set_id = fixture.practiceSet.id; }],
    ["invalid canonical focus", (fixture) => { fixture.practiceSet.variant_origin.points[0].focus_id = "fake-focus"; }],
    ["duplicate targets", (fixture) => { fixture.practiceSet.variant_origin.points.push(structuredClone(fixture.practiceSet.variant_origin.points[0])); }],
    ["duplicate new questions", (fixture) => { fixture.practiceSet.questions[1].id = fixture.practiceSet.questions[0].id; }],
    ["duplicate original questions", (fixture) => { fixture.originSet.questions.push(structuredClone(fixture.originSet.questions[0])); }],
    ["duplicate new answers", (fixture) => { fixture.attempt.answers.push(structuredClone(fixture.attempt.answers[0])); }],
    ["duplicate original answers", (fixture) => { fixture.originAttempt.answers.push(structuredClone(fixture.originAttempt.answers[0])); }],
    ["answers outside new set", (fixture) => { fixture.attempt.answers[0].question_id = "outside"; }],
    ["answers outside original set", (fixture) => { fixture.originAttempt.answers[0].question_id = "outside"; }],
    ["original question absent", (fixture) => { fixture.originSet.questions = []; }],
    ["missing owner", (fixture) => { fixture.owner = null; }],
    ["missing series", (fixture) => { fixture.seriesId = ""; }],
    ["missing video", (fixture) => { fixture.videoId = ""; }],
  ];
  it.each(mutations)("fails closed for %s without guessing replacements", (_label, mutate) => {
    const fixture = createPracticeTransferFixture();
    mutate(fixture);
    const comparison = view(fixture);
    expect(comparison.state).toBe("unavailable");
    expect(comparison.focuses).toEqual([]);
    expect(comparison.reason).not.toBe("");
  });

  it.each(["practiceSet", "attempt", "originSet", "originAttempt"])("binds %s to the same explicit actor and workspace", (key) => {
    for (const field of ["actor_id", "workspace_id"]) {
      const fixture = createPracticeTransferFixture();
      fixture[key].scope[field] = "another-owner";
      expect(view(fixture).state).toBe("unavailable");
    }
  });

  it("returns no new panel for ordinary exercises", () => {
    const fixture = createPracticeTransferFixture();
    delete fixture.practiceSet.variant_origin;
    expect(view(fixture)).toBeNull();
    expect(getPracticeTransferOrigin(fixture.practiceSet, fixture.attempt, fixture.owner)).toBeNull();
  });

  it("does not confuse actor/workspace pairs containing separators", () => {
    expect(practiceTransferScopeKey({ workspace_id: "a:b", actor_id: "c" })).not.toBe(practiceTransferScopeKey({ workspace_id: "a", actor_id: "b:c" }));
  });
});
