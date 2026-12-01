import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { PracticeGradingReview } from "@workspace/workspace/ui/views/PracticeGradingReview";
import { WorkspacePracticeView } from "@workspace/workspace/ui/views/WorkspacePracticeView";
import { useVideoPractice } from "@workspace/workspace/model/useVideoPractice";

const runtime = vi.hoisted(() => ({ api: {}, host: {} }));
vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => runtime }));
vi.mock("@workspace/workspace/model/useVideoPractice", () => ({ useVideoPractice: vi.fn() }));

const question = { id: "question-1", type: "short_answer", prompt: "给定普通整数列表 numbers，解释 sum(numbers) 与累加循环的作用。", max_score: 10 };
const context = { sourceVersion: 3, seriesId: "series", videoId: "video" };
const sourceQuote = "sum(numbers) 与累加循环都可以求普通整数列表的和。";
const descriptions = ["说明内置求和的作用", "说明累加循环的作用"];

function savedResult(status = "agreed", initialScores = [4, 4], independentScores = initialScores) {
  const rawPoint = (index, score, stage) => ({ rubric_id: `point-${index + 1}`, earned_points: score,
    evidence_quote: index ? "累加循环" : "sum(numbers)", feedback: `${stage}保存意见：核对求和作用与输入条件。`,
    grounding: { assessment: "supported", reason: "材料保留了两种实现。", given_assumptions: ["普通整数列表 numbers"],
      sources: [{ segment_id: "source-1", quote: sourceQuote }] } });
  const rawInitial = { question_id: question.id, needs_review: false, confidence: 0.9, score: 987654,
    feedback: "RAW_UNVALIDATED_BATCH", rubric_scores: initialScores.map((score, index) => rawPoint(index, score, "初评")) };
  const rawIndependent = { ...structuredClone(rawInitial), answer_consistency: "consistent",
    rubric_scores: independentScores.map((score, index) => rawPoint(index, score, "独立复核")) };
  const validatedPoint = (raw, index) => ({ ...structuredClone(raw), description: descriptions[index], max_points: 5,
    needs_review: false,
    grounding: { ...structuredClone(raw.grounding), citations: [{ id: "source-1", slots: [{ series_id: "series", video_id: "video",
      start_seconds: 4, end_seconds: 9, text: sourceQuote }] }] } });
  const initial = { question_id: question.id, source_version: 3, needs_review: false, confidence: 0.9,
    score: initialScores.reduce((sum, score) => sum + score, 0), rubric_scores: rawInitial.rubric_scores.map((point, index) => validatedPoint(point, index)) };
  const independent = { ...structuredClone(initial), score: independentScores.reduce((sum, score) => sum + score, 0),
    rubric_scores: rawIndependent.rubric_scores.map((point, index) => validatedPoint(point, index)) };
  const review = status !== "agreed";
  return { question_id: question.id, question_type: "short_answer", answer: "可以用 sum(numbers)，也可以用累加循环。",
    score: review ? null : initial.score, max_score: 10, needs_review: review,
    assessment_status: review ? "needs_review" : "graded", feedback: "本题保留复核记录，请对照已有课程。",
    reference_answer: "REFERENCE_ANSWER_MUST_STAY_FOLDED", citations: [], correct_points: [], missing_points: [],
    rubric_scores: initial.rubric_scores.map((point) => ({ ...structuredClone(point), earned_points: review ? null : point.earned_points, needs_review: review })),
    grading_review: { status, reason: "保存说明仅供追溯，不作为最终结论。", source_version: 3, agreement_is_correctness_proof: false,
      review_error: null, initial_judgment: rawInitial, independent_judgments: [rawIndependent],
      initial_validated_judgment: initial, independent_validated_judgment: independent } };
}

function renderCard(result = savedResult(), props = {}) {
  return render(<PracticeGradingReview question={question} result={result} {...context} {...props} />);
}

function openCard() {
  const card = screen.getByRole("region", { name: /复核意见对照/ });
  const trigger = within(card).getByRole("button", { expanded: false });
  fireEvent.click(trigger);
  return { card, trigger };
}

function mockPracticeResult(result, { historical = false, practiceQuestion = question } = {}) {
  useVideoPractice.mockReturnValue({
    sets: [{ id: "set-1", title: "已保存的练习", question_count: 1 }],
    selectedSet: { id: "set-1", title: "已保存的练习", source_version: 3, stale: historical, questions: [practiceQuestion],
      attempts: [{ id: "attempt-1", status: "succeeded" }] },
    attempt: { id: "attempt-1", status: "succeeded", score: result.score, max_score: 10, needs_review: result.needs_review, answers: [result] },
    viewMode: "history", answers: {}, supportedQuestionTypes: ["short_answer", "single_choice", "multiple_choice"],
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  runtime.api = { generateVideoPractice: vi.fn(), submitPracticeAttempt: vi.fn(), saveReaderPreferences: vi.fn() };
});

describe("saved grading review presentation", () => {
  it("uses a short folded cause before optional evidence and labels agreement as non-proof", () => {
    expect(question.rubric).toBeUndefined();
    const { container } = renderCard();
    const card = screen.getByRole("region", { name: "复核意见对照" });
    const trigger = within(card).getByRole("button", { name: /两次逐点评阅一致/, expanded: false });
    expect(card).toHaveAttribute("data-review-state", "agreed");
    expect(within(card).getByText("保存意见，非确认成绩 · 查看不调用 AI")).toBeVisible();
    expect(within(card).getByText(/两次一致都不证明判断正确/)).not.toBeVisible();
    expect(within(card).getByText(descriptions[0])).not.toBeVisible();
    expect(container.querySelector("details, summary")).toBeNull();
    fireEvent.click(trigger);
    expect(within(card).getByText(/两次一致都不证明判断正确/)).toBeVisible();
    expect(within(card).getByText(descriptions[0])).toBeVisible();
    expect(within(card).getByText("保存说明仅供追溯，不作为最终结论。")).toBeVisible();
    expect(card).not.toHaveTextContent("RAW_UNVALIDATED");
    expect(card).not.toHaveTextContent("987654");
    expect(card).not.toHaveTextContent("REFERENCE_ANSWER");
  });

  it("compares two different point opinions even when both totals are six", () => {
    renderCard(savedResult("disagreed", [3, 3], [2, 4]));
    const { card } = openCard();
    expect(card).toHaveAttribute("data-review-state", "disagreed");
    expect(within(card).getByText("2 个要点的评分意见不同，暂不确认分数")).toBeVisible();
    const firstInitial = within(card).getByRole("region", { name: `初评意见 · ${descriptions[0]}` });
    const firstIndependent = within(card).getByRole("region", { name: `独立复核意见 · ${descriptions[0]}` });
    expect(firstInitial).toHaveTextContent("3 / 5 · 评阅意见");
    expect(firstIndependent).toHaveTextContent("2 / 5 · 评阅意见");
    expect(within(card).getAllByText("保存的评阅意见（非最终结论）")).toHaveLength(4);
    expect(within(card).getAllByText("评阅提取的题面条件（不代表含义已确认）")).toHaveLength(4);
    expect(card).not.toHaveTextContent("确认得分 6");
  });

  it("retains a validated zero candidate without interpreting it as a missing stage", () => {
    renderCard(savedResult("disagreed", [0, 4], [1, 4]));
    const { card } = openCard();
    expect(within(card).getByRole("region", { name: `初评意见 · ${descriptions[0]}` })).toHaveTextContent("0 / 5 · 评阅意见");
  });

  it("does not present a replaced supported comment as a bound saved opinion", () => {
    const result = savedResult();
    result.grading_review.initial_validated_judgment.rubric_scores[0].feedback = "UNBOUND_VALIDATED_OPINION_MUST_NOT_RENDER";
    renderCard(result);
    const { card } = openCard();
    expect(card).toHaveAttribute("data-review-state", "unverified");
    expect(card).not.toHaveTextContent("UNBOUND_VALIDATED_OPINION_MUST_NOT_RENDER");
    expect(card).not.toHaveTextContent(/\d+ \/ 5 · 评阅意见/);
    expect(within(card).getByRole("region", { name: `初评意见 · ${descriptions[0]}` })).toHaveTextContent("尚无绑定本题版本的校验后意见");
  });

  it.each(["failed", "missing", "needs_review"])("does not revive numeric candidates in %s records", (status) => {
    const result = savedResult(status);
    if (status === "failed") result.grading_review.review_error = "unavailable";
    renderCard(result);
    const { card } = openCard();
    expect(card).toHaveAttribute("data-review-state", status);
    expect(card).not.toHaveTextContent(/\d+ \/ 5 · 评阅意见/);
    expect(within(card).getAllByText("初评保存意见：核对求和作用与输入条件。")).toHaveLength(2);
    expect(card).not.toHaveTextContent("答错");
  });

  it("explains an invalid review response without treating it as a wrong student answer", () => {
    const result = savedResult("failed");
    result.grading_review.review_error = "invalid_response";
    renderCard(result);
    expect(screen.getByText("复核输出未通过结构校验，暂不确认分数")).toBeVisible();
    expect(screen.queryByText("答错")).not.toBeInTheDocument();
  });

  it("shows the absence of a second bound opinion instead of fabricating a comparison", () => {
    const result = savedResult("missing");
    result.grading_review.independent_judgments = [];
    result.grading_review.independent_validated_judgment = null;
    renderCard(result);
    const { card } = openCard();
    const stage = within(card).getByRole("region", { name: `独立复核意见 · ${descriptions[0]}` });
    expect(stage).toHaveTextContent("尚无绑定本题版本的校验后意见");
    expect(stage).not.toHaveTextContent("保存的评阅意见");
    expect(card).not.toHaveTextContent(/\d+ \/ 5 · 评阅意见/);
  });

  it.each(["insufficient", "contradicted"])("attributes %s grounding to the saved reviewer rather than stating a fact", (assessment) => {
    const result = savedResult("needs_review");
    const raw = result.grading_review.independent_judgments[0];
    const validated = result.grading_review.independent_validated_judgment;
    raw.needs_review = true;
    raw.rubric_scores[0].grounding.assessment = assessment;
    validated.needs_review = true;
    validated.score = null;
    validated.rubric_scores[0].earned_points = null;
    validated.rubric_scores[0].needs_review = true;
    validated.rubric_scores[0].grounding.assessment = assessment;
    renderCard(result);
    const { card } = openCard();
    const stage = within(card).getByRole("region", { name: `独立复核意见 · ${descriptions[0]}` });
    expect(stage).toHaveTextContent(assessment === "insufficient" ? "该评阅未找到充分课程依据，不能据此判定对错" : "该评阅认为课程与这一条件存在冲突");
    expect(card).not.toHaveTextContent("课程反驳了你的回答");
    expect(card).not.toHaveTextContent(/\d+ \/ 5 · 评阅意见/);
  });

  it("labels stale evidence as historical and never restores old candidates as current scores", () => {
    renderCard(savedResult(), { historical: true });
    const { card } = openCard();
    expect(card).toHaveAttribute("data-review-state", "historical");
    expect(within(card).getByText("复核记录对应历史来源版本 3")).toBeVisible();
    expect(within(card).getAllByText("历史初评意见")).toHaveLength(2);
    expect(within(card).getAllByText("历史独立复核意见")).toHaveLength(2);
    expect(card).not.toHaveTextContent(/\d+ \/ 5 · 评阅意见/);
  });

  it("renders only filtered source buttons and does not call generation or save operations", () => {
    const open = vi.fn();
    renderCard(savedResult(), { onOpenCitationReference: open });
    const { card, trigger } = openCard();
    fireEvent.click(within(card).getAllByRole("button", { name: "复核原文 · 0:04" })[0]);
    expect(open).toHaveBeenCalledExactlyOnceWith({ videoId: "video", chapterId: undefined, seconds: 4, endSeconds: 9, matchedText: sourceQuote });
    fireEvent.keyDown(trigger, { key: "Escape" });
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(trigger).toHaveFocus();
    expect(runtime.api.generateVideoPractice).not.toHaveBeenCalled();
    expect(runtime.api.submitPracticeAttempt).not.toHaveBeenCalled();
    expect(runtime.api.saveReaderPreferences).not.toHaveBeenCalled();
  });

  it("keeps a source quote without inventing a jump when its timestamp is missing", () => {
    const result = savedResult();
    for (const judgment of [result.grading_review.initial_validated_judgment, result.grading_review.independent_validated_judgment]) {
      for (const point of judgment.rubric_scores) delete point.grounding.citations[0].slots[0].start_seconds;
    }
    renderCard(result, { onOpenCitationReference: vi.fn() });
    const { card } = openCard();
    expect(within(card).getAllByText(sourceQuote)).toHaveLength(4);
    expect(within(card).getAllByText("课程摘录已保留，暂无可核验的时间定位")).toHaveLength(4);
    expect(within(card).queryByRole("button", { name: /复核原文/ })).not.toBeInTheDocument();
  });

  it("rejects unbound traces and does not expose poison raw evidence or candidates", () => {
    const result = savedResult();
    result.grading_review.initial_judgment.question_id = "other-question";
    result.grading_review.initial_judgment.rubric_scores[0].evidence_quote = "POISON_RAW_EVIDENCE";
    renderCard(result);
    const { card } = openCard();
    expect(card).toHaveAttribute("data-review-state", "unverified");
    expect(card).not.toHaveTextContent("POISON_RAW_EVIDENCE");
    expect(card).not.toHaveTextContent("RAW_UNVALIDATED");
    expect(card).not.toHaveTextContent(/\d+ \/ 5 · 评阅意见/);
  });

  it("does not use a different source version for score candidates or source navigation", () => {
    renderCard(savedResult(), { sourceVersion: 4, onOpenCitationReference: vi.fn() });
    const { card } = openCard();
    expect(card).toHaveAttribute("data-review-state", "unverified");
    expect(card).toHaveTextContent("复核记录与本题来源版本暂无法对应");
    expect(within(card).queryByRole("button", { name: /复核原文/ })).not.toBeInTheDocument();
    expect(card).not.toHaveTextContent(/\d+ \/ 5 · 评阅意见/);
  });

  it.each(["empty", "no_trace", "choice", "no_result"])("leaves %s records outside the double-review card", (kind) => {
    let result = savedResult();
    if (kind === "empty") result.answer = " \n ";
    if (kind === "no_trace") delete result.grading_review;
    if (kind === "choice") result.question_type = "single_choice";
    if (kind === "no_result") result = null;
    const { container } = renderCard(result);
    expect(container).toBeEmptyDOMElement();
    expect(screen.queryByText("REFERENCE_ANSWER_MUST_STAY_FOLDED")).not.toBeInTheDocument();
  });

  it("resets expanded evidence when a new saved result replaces the previous record", () => {
    const result = savedResult();
    const mounted = renderCard(result);
    openCard();
    mounted.rerender(<PracticeGradingReview question={question} result={savedResult("failed")} {...context} />);
    const card = screen.getByRole("region", { name: "复核意见对照" });
    expect(within(card).getByRole("button", { expanded: false })).toBeVisible();
    expect(within(card).getByText(descriptions[0])).not.toBeVisible();
  });
});

describe("practice feedback card integration", () => {
  it("places the saved review after the submitted answer while leaving published scoring gates unchanged", () => {
    const result = savedResult("disagreed", [3, 3], [2, 4]);
    mockPracticeResult(result);
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video", title: "课程" }} />);
    const article = screen.getByRole("article", { name: "第 1 题反馈 · 简答题" });
    const card = within(article).getByRole("region", { name: "复核意见对照" });
    const answer = within(article).getByText(result.answer);
    const feedback = within(article).getByText(result.feedback);
    expect(answer.compareDocumentPosition(card) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(card.compareDocumentPosition(feedback) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(article).toHaveTextContent("需要复核");
    expect(article).not.toHaveTextContent("6 / 10");
    expect(within(article).getByRole("button", { name: "参考回答（待复核）", expanded: false })).toBeVisible();
    expect(within(article).getByText(result.reference_answer)).not.toBeVisible();
  });

  it("keeps a stale agreed trace historical rather than reintroducing a score", () => {
    mockPracticeResult(savedResult(), { historical: true });
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    const article = screen.getByRole("article");
    expect(within(article).getByRole("region", { name: "历史复核意见对照" })).toHaveAttribute("data-review-state", "historical");
    expect(article).toHaveTextContent("历史作答");
    expect(article).not.toHaveTextContent("8 / 10");
  });

  it("does not reveal a stored reference or review trace for an unanswered question", () => {
    const result = savedResult();
    result.answer = " \n ";
    mockPracticeResult(result);
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    const article = screen.getByRole("article");
    expect(article).toHaveTextContent("未作答");
    expect(within(article).queryByRole("region", { name: /复核意见对照/ })).not.toBeInTheDocument();
    expect(article).not.toHaveTextContent(result.reference_answer);
    expect(article).not.toHaveTextContent("8 / 10");
  });

  it("preserves a legacy graded result without inventing a missing independent review", () => {
    const result = savedResult();
    delete result.grading_review;
    mockPracticeResult(result);
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    const article = screen.getByRole("article");
    expect(article).toHaveTextContent("8 / 10");
    expect(within(article).queryByRole("region", { name: /复核意见对照/ })).not.toBeInTheDocument();
    expect(article).not.toHaveTextContent("缺少完整的独立复核");
  });
});
