import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { PracticeRubricFeedback } from "@workspace/workspace/ui/views/PracticeRubricFeedback";

const result = {
  score: 3, max_score: 5, needs_review: false, answer: "回到原文验证适用条件，而不是只背术语。",
  citations: [{ id: "1", slots: [{ video_id: "video", chapter_id: "chapter", start_seconds: 65, end_seconds: 80, text: "需要结合适用条件" }] }],
  rubric_scores: [{ rubric_id: "point-1", description: "解释为什么要验证适用条件", earned_points: 3, max_points: 5, evidence_quote: "回到原文验证适用条件", feedback: "已解释验证方式，还需补充反例。", needs_review: false, citation_ids: ["1"], acceptable_equivalents: ["检查结论成立的前提"] }],
};

describe("explainable practice feedback", () => {
  it.each(["historical", "contradicted", "insufficient"])("does not display saved numeric marks as valid for %s evidence", mode => {
    render(<PracticeRubricFeedback historical={mode === "historical"} result={{ ...result,
      rubric_scores: [{ ...result.rubric_scores[0], grounding: { assessment: mode === "historical" ? "supported" : mode, sources: [] } }] }} />);
    fireEvent.click(screen.getByRole("button", { name: "逐项评分依据 · 1 个要点" }));
    expect(screen.queryByText("3 / 5")).not.toBeInTheDocument();
    expect(screen.getByText("需复核 / 未评估")).toBeVisible();
  });

  it("shows point evidence, nonexclusive equivalents and a working source link", () => {
    const onOpenCitationReference = vi.fn();
    const { container } = render(<PracticeRubricFeedback result={result} onOpenCitationReference={onOpenCitationReference} />);
    const disclosure = screen.getByRole("button", { name: "逐项评分依据 · 1 个要点", expanded: false });
    expect(container.querySelector("details, summary")).toBeNull();
    expect(document.getElementById(disclosure.getAttribute("aria-controls"))).not.toBeVisible();
    fireEvent.click(disclosure);
    expect(disclosure).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByText("3 / 5")).toBeVisible();
    expect(screen.getByText("回到原文验证适用条件")).toBeVisible();
    expect(screen.getByText(/非唯一答案/)).toBeVisible();
    expect(screen.getByText("检查结论成立的前提")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "原评分点出处 · 1:05" }));
    expect(onOpenCitationReference).toHaveBeenCalledWith({ videoId: "video", chapterId: "chapter", seconds: 65, endSeconds: 80, matchedText: "需要结合适用条件" });
  });

  it("never displays a numeric point score for an uncertain result", () => {
    render(<PracticeRubricFeedback result={{ ...result, needs_review: true, score: null }} />);
    fireEvent.click(screen.getByText("逐项评分依据 · 1 个要点"));
    expect(screen.getByText("需复核 / 未评估")).toBeVisible();
    expect(screen.queryByText("3 / 5")).not.toBeInTheDocument();
    expect(screen.getByText("原题给出的表达（待复核，非正确答案）")).toBeVisible();
    expect(screen.getByText("检查结论成立的前提")).not.toBeVisible();
    expect(screen.queryByText(/可接受的等价表达举例/)).not.toBeInTheDocument();
  });

  it.each(["contradicted", "insufficient"])("folds %s examples without presenting them as correct even if old numeric fields remain", (assessment) => {
    render(<PracticeRubricFeedback result={{ ...result, rubric_scores: [{ ...result.rubric_scores[0], acceptable_equivalents: ["使用中位数计算结果"], grounding: { assessment, sources: [] } }] }} />);
    fireEvent.click(screen.getByText("逐项评分依据 · 1 个要点"));
    const disclosure = screen.getByText("原题给出的表达（待复核，非正确答案）");
    expect(disclosure).toBeVisible();
    expect(screen.getByText("使用中位数计算结果")).not.toBeVisible();
    expect(screen.queryByText(/可接受的等价表达举例/)).not.toBeInTheDocument();
    fireEvent.click(disclosure);
    expect(screen.getByText("使用中位数计算结果")).toBeVisible();
    expect(screen.getByText(/不应作为标准答案或背诵依据/)).toBeVisible();
  });

  it("keeps verified supported equivalents visible with their original learning label", () => {
    render(<PracticeRubricFeedback result={{ ...result, rubric_scores: [{ ...result.rubric_scores[0], grounding: { assessment: "supported", sources: [{ quote: "课程支持适用条件" }] } }] }} />);
    fireEvent.click(screen.getByText("逐项评分依据 · 1 个要点"));
    expect(screen.getByText("可接受的等价表达举例（非唯一答案，需满足原有条件）")).toBeVisible();
    expect(screen.getByText("检查结论成立的前提")).toBeVisible();
    expect(screen.queryByText(/原题给出的表达/)).not.toBeInTheDocument();
  });

  it("does not show invented evidence or unknown citation buttons", () => {
    render(<PracticeRubricFeedback result={{ ...result, rubric_scores: [{ ...result.rubric_scores[0], evidence_quote: "我没有这么说", citation_ids: ["missing"] }] }} onOpenCitationReference={vi.fn()} />);
    fireEvent.click(screen.getByText("逐项评分依据 · 1 个要点"));
    expect(screen.queryByText("我没有这么说")).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /原评分点出处|复核原文/ })).not.toBeInTheDocument();
  });

  it("supports legacy source aliases without inventing new sources", () => {
    render(<PracticeRubricFeedback result={{ ...result, citations: [{ ...result.citations[0], id: "source-1" }], rubric_scores: [{ ...result.rubric_scores[0], citation_ids: ["source-1"] }] }} onOpenCitationReference={vi.fn()} />);
    fireEvent.click(screen.getByText("逐项评分依据 · 1 个要点"));
    expect(screen.getByRole("button", { name: "原评分点出处 · 1:05" })).toBeVisible();
  });

  it("leaves legacy results without point details unchanged", () => {
    const { container } = render(<PracticeRubricFeedback result={{ answer: "旧作答", score: 3 }} />);
    expect(container).toBeEmptyDOMElement();
  });

  it("keeps contradicted review evidence separate from the original rubric source", () => {
    const onOpenCitationReference = vi.fn();
    const counterQuote = "本课程使用均值，不使用中位数。";
    const grounding = { assessment: "contradicted", reason: "原评分条件与课程冲突，不能据此扣分。", sources: [{ segment_id: "counter", quote: counterQuote }], citations: [
      { id: "1", slots: [{ series_id: "series", video_id: "video", start_seconds: 40, end_seconds: 50, text: counterQuote }] },
    ] };
    render(<PracticeRubricFeedback result={{ ...result, score: null, needs_review: true, citations: [{ id: "1", slots: [{ video_id: "video", start_seconds: 0, text: "原题来源" }] }], rubric_scores: [{ ...result.rubric_scores[0], earned_points: null, grounding }] }} onOpenCitationReference={onOpenCitationReference} />);
    fireEvent.click(screen.getByText("逐项评分依据 · 1 个要点"));
    expect(screen.getByRole("region", { name: "本次复核依据" })).toHaveTextContent(counterQuote);
    expect(screen.getByRole("button", { name: "原评分点出处 · 0:00" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "复核原文 · 0:40" }));
    expect(onOpenCitationReference).toHaveBeenCalledWith({ videoId: "video", chapterId: undefined, seconds: 40, endSeconds: 50, matchedText: counterQuote });
    expect(screen.queryByText("3 / 5")).not.toBeInTheDocument();
  });

  it.each([undefined, null, -1, "40", Number.NaN])("retains the verified quote but does not invent a jump for time %s", (startSeconds) => {
    const grounding = { assessment: "insufficient", sources: [{ segment_id: "source", quote: "没有可信定位时间的原文" }], citations: [{ id: "1", slots: [{ series_id: "series", video_id: "video", start_seconds: startSeconds, end_seconds: 50, text: "没有可信定位时间的原文" }] }] };
    render(<PracticeRubricFeedback result={{ ...result, rubric_scores: [{ ...result.rubric_scores[0], citation_ids: [], grounding }] }} onOpenCitationReference={vi.fn()} />);
    fireEvent.click(screen.getByText("逐项评分依据 · 1 个要点"));
    expect(screen.getByText("没有可信定位时间的原文")).toBeVisible();
    expect(screen.getByText(/没有可核验的定位时间/)).toBeVisible();
    expect(screen.queryByRole("button", { name: /原评分点出处|复核原文/ })).not.toBeInTheDocument();
  });

  it("labels outdated grounding as historical rather than current evidence", () => {
    render(<PracticeRubricFeedback historical result={{ ...result, rubric_scores: [{ ...result.rubric_scores[0], grounding: { assessment: "supported", sources: [{ quote: "当时的原文" }], citations: [] } }] }} />);
    fireEvent.click(screen.getByText("逐项评分依据 · 1 个要点"));
    expect(screen.getByRole("region", { name: "历史复核依据" })).toHaveTextContent("不能代表更新后的课程结论");
    expect(screen.queryByRole("region", { name: "本次复核依据" })).not.toBeInTheDocument();
    expect(screen.getByText("历史原题给出的表达（待复核，非正确答案）")).toBeVisible();
    expect(screen.getByText("检查结论成立的前提")).not.toBeVisible();
  });
});
