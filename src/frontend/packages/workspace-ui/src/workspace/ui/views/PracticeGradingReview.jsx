import { useLayoutEffect, useState } from "react";
import { describePracticeGradingReview } from "../../model/practiceGradingReview";
import { WorkspaceDisclosure } from "../shared/WorkspaceDisclosure";
import { WorkspaceMarkdownMessage } from "../shared/WorkspaceMarkdownMessage";
import "./practiceGradingReview.css";

function reviewTime(seconds) {
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}

function PracticeGradingStage({ label, description, stage, historical, onOpenCitationReference }) {
  const sources = stage.citations.flatMap((citation) => citation.slots ?? []);
  return <section aria-label={`${label} · ${description}`} className="mt-3 min-w-0 border-l border-line pl-3">
    <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
      <h5 className="text-[13px] font-medium text-subtle">{historical ? `历史${label}` : label}</h5>
      {stage.available && stage.scoreLabel ? <span className="text-xs tabular-nums text-faint">{stage.scoreLabel}</span> : null}
    </div>
    {!stage.available ? <p className="mt-2 text-[13px] leading-relaxed text-faint">{stage.notice}</p> : <>
      {stage.evidenceQuote ? <div className="mt-3">
        <p className="text-xs text-faint">作答原话（供核对）</p>
        <blockquote className="mt-1.5 whitespace-pre-wrap text-[15px] leading-relaxed text-body">{stage.evidenceQuote}</blockquote>
      </div> : null}
      {stage.comment ? <div className="mt-3">
        <p className="text-xs text-faint">保存的评阅意见（非最终结论）</p>
        <div className="mt-1.5 text-[15px] leading-relaxed text-subtle"><WorkspaceMarkdownMessage content={stage.comment} /></div>
      </div> : null}
      {stage.groundingLabel ? <p className="mt-3 text-[13px] leading-relaxed text-subtle">{stage.groundingLabel}</p> : null}
      {stage.groundingReason ? <p className="mt-1 whitespace-pre-wrap text-[15px] leading-relaxed text-subtle">{stage.groundingReason}</p> : null}
      {stage.conditions.length ? <div className="mt-3">
        <p className="text-xs text-faint">评阅提取的题面条件（不代表含义已确认）</p>
        <ul className="mt-1.5 list-disc space-y-1 pl-4 text-[15px] leading-relaxed text-subtle">{stage.conditions.map((condition) => <li key={condition}><WorkspaceMarkdownMessage content={condition} /></li>)}</ul>
      </div> : null}
      {stage.quotes.length ? <div className="mt-3">
        <p className="text-xs text-faint">该评阅使用的课程摘录</p>
        {stage.quotes.map((quote) => <blockquote key={quote} className="mt-1.5 whitespace-pre-wrap text-[15px] leading-relaxed text-body">{quote}</blockquote>)}
      </div> : null}
      {sources.length && onOpenCitationReference ? <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1">{sources.map((slot, index) => <button key={`${slot.video_id}-${slot.start_seconds}-${index}`} type="button"
        onClick={() => onOpenCitationReference({ videoId: slot.video_id, chapterId: slot.chapter_id, seconds: slot.start_seconds, endSeconds: slot.end_seconds, matchedText: slot.text })}
        className="min-h-10 rounded-md py-1 text-xs font-medium text-accent transition hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/25">
        {historical ? "历史复核出处" : "复核原文"} · {reviewTime(slot.start_seconds)}
      </button>)}</div> : null}
      {stage.notice ? <p className="mt-2 text-xs leading-relaxed text-faint">{stage.notice}</p> : null}
    </>}
  </section>;
}

export function PracticeGradingReview({ question, result, sourceVersion, historical = false, seriesId, videoId, onOpenCitationReference }) {
  const [expanded, setExpanded] = useState(false);
  useLayoutEffect(() => { setExpanded(false); }, [question?.id, result, sourceVersion, historical, seriesId, videoId]);
  const review = describePracticeGradingReview(question, result, { sourceVersion, historical, seriesId, videoId });
  if (!review) return null;
  return <section aria-label={review.historical ? "历史复核意见对照" : "复核意见对照"} data-review-state={review.state} className="practice-grading-review mt-4 border-t border-line-soft pt-2">
    <WorkspaceDisclosure open={expanded} onOpenChange={setExpanded} className="practice-grading-review-disclosure"
      label={<><span className="practice-grading-review-summary">{review.summary}</span><span className="practice-grading-review-notice">保存意见，非确认成绩 · 查看不调用 AI</span></>}>
      <p className="text-[13px] leading-relaxed text-subtle">{review.notice}</p>
      <p className="mt-2 text-xs leading-relaxed text-faint">{review.sourceNote}</p>
      {review.backendReason ? <div className="mt-3">
        <p className="text-xs text-faint">保存的复核说明（非最终结论）</p>
        <p className="mt-1.5 whitespace-pre-wrap text-[13px] leading-relaxed text-subtle">{review.backendReason}</p>
      </div> : null}
      <ol className="mt-4 divide-y divide-line-soft">{review.points.map((point) => <li key={point.id} className="py-4 first:pt-0 last:pb-1">
        <h4 className="text-[15px] font-medium leading-relaxed text-strong">{point.description}</h4>
        <p className="mt-1 text-xs leading-relaxed text-faint">{point.differenceLabel}</p>
        <PracticeGradingStage label="初评意见" description={point.description} stage={point.initial} historical={review.historical} onOpenCitationReference={onOpenCitationReference} />
        <PracticeGradingStage label="独立复核意见" description={point.description} stage={point.independent} historical={review.historical} onOpenCitationReference={onOpenCitationReference} />
      </li>)}</ol>
    </WorkspaceDisclosure>
  </section>;
}
