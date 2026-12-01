import { fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspacePracticeView } from "@workspace/workspace/ui/views/WorkspacePracticeView";
import { describePracticeResult } from "@workspace/workspace/model/practiceResultStatus";
import { useVideoPractice } from "@workspace/workspace/model/useVideoPractice";

vi.mock("@workspace/workspace/model/useVideoPractice", () => ({ useVideoPractice: vi.fn() }));
vi.mock("@workspace/runtime/WorkspaceProvider", () => {
  const runtime = { api: {}, host: {} };
  return { useWorkspaceRuntime: () => runtime };
});
vi.mock("@workspace/workspace/ui/shared/WorkspaceMarkdownMessage", () => ({ WorkspaceMarkdownMessage: ({ content }) => <span>{content}</span> }));

const questions = [
  { id: "short", type: "short_answer", prompt: "解释节点发现的适用条件。", max_score: 5 },
  { id: "choice", type: "single_choice", prompt: "哪一种发现机制不依赖中心节点？", options: [{ id: "A", text: "DDS" }, { id: "B", text: "Master" }], max_score: 5 },
];
const graded = (answer) => ({ question_id: "short", answer, score: 5, max_score: 5, needs_review: false, feedback: "回答完整。", reference_answer: "参考解释", citations: [] });

function renderResult(answer, extra = {}) {
  const attempt = { id: "attempt", status: "succeeded", score: 5, max_score: 10, answers: [graded("有效回答"), answer], ...extra };
  useVideoPractice.mockReturnValue({
    sets: [{ id: "set", title: "练习", question_count: questions.length }],
    selectedSet: { id: "set", title: "练习", questions, attempts: [{ id: "attempt", status: "succeeded" }] },
    attempt, viewMode: "history", answers: {}, supportedQuestionTypes: ["single_choice", "short_answer", "multiple_choice"],
    supportedQuestionTypesForGeneration: [], questionTypesSupported: true,
  });
  return render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video", title: "课程" }} />);
}

beforeEach(() => vi.clearAllMocks());

describe("practice result state boundaries", () => {
  it.each([{ stale: true }, { needs_review: true, score: null }])("labels unverified saved suggestions as records to check, not current advice (%j)", extra => {
    renderResult({ ...graded("一段已提交回答"), question_id: "choice", question_type: "short_answer", needs_review: true,
      correct_points: ["已经说明适用条件。"], missing_points: ["补充原材料中的反例。"] }, extra);
    const article = screen.getByRole("article", { name: "第 2 题反馈 · 简答题" });
    expect(within(article).queryByText("建议补充", { exact: true })).not.toBeInTheDocument();
    expect(within(article).getByText("原评阅记录的遗漏（待核对）")).toBeVisible();
    expect(within(article).getByText("原评阅记录的要点（待核对）")).toBeVisible();
    expect(article).toHaveTextContent("补充原材料中的反例。");
    expect(article).toHaveTextContent("不能直接作为当前补课要求或扣分依据");
  });

  it("explains a saved rubric ID while leaving the original feedback available", () => {
    const original = "point-1：未说明模块化设计。";
    renderResult({ ...graded("我的原回答"), question_id: "choice", question_type: "short_answer", score: 3,
      missing_points: [original], rubric_scores: [{ rubric_id: "point-1", description: "说明模块化设计的作用", earned_points: 3, max_points: 5 }] });
    const article = screen.getByRole("article", { name: "第 2 题反馈 · 简答题" });
    expect(within(article).getByText("说明模块化设计的作用", { exact: true })).toBeVisible();
    expect(within(article).getByText("未说明模块化设计。", { exact: true })).toBeVisible();
    const disclosure = within(article).getByRole("button", { name: "保存的原始反馈", exact: true });
    expect(within(article).getByText(original)).not.toBeVisible();
    fireEvent.click(disclosure);
    expect(within(article).getByText(original)).toBeVisible();
  });

  it.each([{ grounding: { assessment: "contradicted" } }, { grounding: { assessment: "insufficient" } },
    { needs_review: true }, { earned_points: null }])("does not present unverified rubric feedback as established advice (%j)", point => {
    renderResult({ ...graded("我的原回答"), question_id: "choice", question_type: "short_answer", score: 3,
      correct_points: ["point-1：已有说明。"], missing_points: ["point-1：未说明限制。"],
      rubric_scores: [{ rubric_id: "point-1", description: "说明适用限制", earned_points: 3, max_points: 5, ...point }] });
    const article = screen.getByRole("article", { name: "第 2 题反馈 · 简答题" });
    expect(within(article).queryByText("建议补充", { exact: true })).not.toBeInTheDocument();
    expect(within(article).getByText("原评阅记录的遗漏（待核对）")).toBeVisible();
    expect(within(article).getByText("原评阅记录的要点（待核对）")).toBeVisible();
  });

  it("keeps the two original feedback disclosures independent and accessible", () => {
    renderResult({ ...graded("我的原回答"), question_id: "choice", question_type: "short_answer", score: 3,
      correct_points: ["point-1：已说明概念。"], missing_points: ["point-1：未说明限制。"],
      rubric_scores: [{ rubric_id: "point-1", description: "说明适用限制", earned_points: 3, max_points: 5 }] });
    const article = screen.getByRole("article", { name: "第 2 题反馈 · 简答题" });
    const buttons = within(article).getAllByRole("button", { name: "保存的原始反馈", exact: true });
    expect(buttons).toHaveLength(2);
    expect(buttons[0].getAttribute("aria-controls")).not.toBe(buttons[1].getAttribute("aria-controls"));
    fireEvent.click(buttons[0]);
    expect(within(article).getByText("point-1：已说明概念。")).toBeVisible();
    expect(within(article).getByText("point-1：未说明限制。")).not.toBeVisible();
    fireEvent.click(buttons[1]);
    expect(within(article).getByText("point-1：未说明限制。")).toBeVisible();
  });

  it("presents the submitted answer and learning feedback before optional reference material", () => {
    renderResult({
      ...graded("我的原始回答"), question_id: "choice", question_type: "short_answer",
      feedback: "先指出回答中的推理。", correct_points: ["已经解释发现方式。"], missing_points: ["补充适用条件。"],
      reference_answer: "完整的参考回答。",
      rubric_scores: [{ rubric_id: "condition", description: "解释适用条件", earned_points: 3, max_points: 5 }],
    });
    const article = screen.getByRole("article", { name: "第 2 题反馈 · 简答题" });
    const content = within(article);
    const answer = content.getByText("我的原始回答");
    const feedback = content.getByText("先指出回答中的推理。");
    const missingPoint = content.getByText("补充适用条件。");
    const reference = content.getByRole("button", { name: "参考回答", expanded: false });
    const rubric = content.getByRole("button", { name: "逐项评分依据 · 1 个要点", expanded: false });
    expect(answer.compareDocumentPosition(feedback) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(feedback.compareDocumentPosition(missingPoint) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(missingPoint.compareDocumentPosition(reference) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(reference.compareDocumentPosition(rubric) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(content.getByText("完整的参考回答。")).not.toBeVisible();
    fireEvent.click(reference);
    expect(content.getByText("完整的参考回答。")).toBeVisible();
    fireEvent.click(rubric);
    expect(content.getByText("1. 解释适用条件")).toBeVisible();
  });

  it("does not present an explicitly empty answer as a failed assessment or reveal its answer key", () => {
    renderResult({ question_id: "choice", question_type: "single_choice", answer: "", score: null, needs_review: true, feedback: "未作答，尚未评估。", reference_answer: "A", correct_option_ids: ["A"], options: questions[1].options, missing_points: ["不应展示"] });
    const article = screen.getByRole("article", { name: "第 2 题反馈 · 单选题" });
    expect(article).toHaveTextContent("未作答");
    expect(article).not.toHaveTextContent("需要复核");
    expect(article).not.toHaveTextContent("正确选项");
    expect(article).not.toHaveTextContent("不应展示");
    expect(screen.queryByRole("region", { name: "选项反馈" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: /待巩固\s*1/ })).toBeVisible();
  });

  it("keeps a reliable zero score graded rather than calling it review-required", () => {
    renderResult({ ...graded("不完整回答"), question_id: "choice", question_type: "short_answer", score: 0, feedback: "回答没有覆盖要点。" });
    const article = screen.getByRole("article", { name: "第 2 题反馈 · 简答题" });
    expect(article).toHaveTextContent("0 / 5");
    expect(article).not.toHaveTextContent("需要复核");
  });

  it("requires review for malformed non-empty answers without a reliable score", () => {
    renderResult({ question_id: "choice", question_type: "single_choice", answer: "A,B", score: null, needs_review: true, feedback: "选项答案格式无法核验。" });
    const article = screen.getByRole("article", { name: "第 2 题反馈 · 单选题" });
    expect(article).toHaveTextContent("需要复核");
    expect(article).toHaveTextContent("选项答案格式无法核验");
    expect(article).not.toHaveTextContent("暂无完整得分");
  });

  it("keeps source staleness independent of an unanswered state", () => {
    renderResult({ question_id: "choice", answer: "", score: 5, needs_review: true }, { stale: true });
    const article = screen.getByRole("article", { name: "第 2 题反馈 · 单选题" });
    expect(article).toHaveTextContent("未作答");
    expect(article).not.toHaveTextContent("5 / 5");
    const changedSource = screen.getByRole("button", { name: "课程内容已更新", exact: true, expanded: false });
    fireEvent.click(changedSource);
    expect(changedSource).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText(/这份练习使用的课程内容已更新/)).toBeVisible();
    expect(describePracticeResult({ answer: "", score: 5 }, { stale: true }).status).toBe("stale");
  });

  it("does not expose a stored reference answer when a result is missing", () => {
    const question = { ...questions[0], reference_answer: "不应提前展示" };
    useVideoPractice.mockReturnValue({ sets: [{ id: "set", question_count: 1 }], selectedSet: { id: "set", questions: [question], attempts: [{ id: "attempt" }] }, attempt: { id: "attempt", status: "succeeded", score: null, max_score: 5, answers: [] }, viewMode: "history", answers: {}, supportedQuestionTypes: ["short_answer"] });
    render(<WorkspacePracticeView seriesId="series" selectedVideo={{ id: "video" }} />);
    expect(screen.getByRole("article")).toHaveTextContent("评阅未完成");
    expect(screen.queryByText("不应提前展示")).not.toBeInTheDocument();
  });

  it("keeps independently graded legacy answers when another answer needs review", () => {
    renderResult({ question_id: "choice", answer: "", score: null, needs_review: true }, { needs_review: true, score: null });
    expect(screen.getByRole("article", { name: "第 1 题反馈 · 简答题" })).toHaveTextContent("5 / 5");
    expect(screen.getByRole("article", { name: "第 2 题反馈 · 单选题" })).toHaveTextContent("未作答");
    expect(screen.queryByRole("button", { name: /需要复核/ })).not.toBeInTheDocument();
  });

  it("keeps history behind the shared keyboard-accessible disclosure", () => {
    renderResult(graded("另一题的回答"));
    expect(screen.getByRole("combobox", { name: "选择练习记录" })).toBeVisible();
    const history = screen.getByRole("button", { name: "作答记录 · 1", expanded: false });
    expect(history.closest("details")).toBeNull();
    expect(screen.getByRole("combobox", { name: "选择作答记录", hidden: true })).not.toBeVisible();
    fireEvent.click(history);
    expect(screen.getByRole("combobox", { name: "选择作答记录" })).toBeVisible();
  });
});
