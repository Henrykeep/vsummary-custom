import { BookOpen, ListChecks } from "lucide-react";
import { normalizePracticeCitations } from "../../model/practiceCitations";
import { WorkspaceDisclosure } from "../shared/WorkspaceDisclosure";

function PracticeGroundingEvidence({ grounding, historical, onOpenCitationReference }) {
  if (!grounding || typeof grounding !== "object") return null;
  const { citations } = normalizePracticeCitations(grounding.citations);
  const slots = citations.flatMap((citation) => Array.isArray(citation.slots) ? citation.slots.filter(Boolean) : []);
  const quotes = [...new Set([
    ...(Array.isArray(grounding.sources) ? grounding.sources.map((source) => source?.quote) : []),
    ...slots.map((slot) => slot.text),
  ].filter((quote) => typeof quote === "string" && quote.trim()))];
  const navigable = slots.filter((slot) => typeof slot.series_id === "string" && slot.series_id
    && typeof slot.video_id === "string" && slot.video_id && Number.isFinite(slot.start_seconds) && slot.start_seconds >= 0
    && Number.isFinite(slot.end_seconds) && slot.end_seconds >= slot.start_seconds);
  const assessment = { supported: "原文支持这一评分条件", contradicted: "原文与这一评分条件存在冲突", insufficient: "课程依据不足，尚不能确认这一评分条件" }[grounding.assessment];
  return <section aria-label={historical ? "历史复核依据" : "本次复核依据"} className="mt-3 border-l-2 border-accent/25 bg-muted/30 px-3 py-2.5">
    <p className="text-[13px] font-medium text-strong">{historical ? "历史复核依据（课程已更新）" : "本次复核依据"}</p>
    {historical ? <p className="mt-1 text-[13px] text-warning">以下为当时复核使用的原文，不能代表更新后的课程结论。</p> : null}
    {assessment ? <p className="mt-2 text-[13px] leading-relaxed text-subtle">{assessment}</p> : null}
    {typeof grounding.reason === "string" && grounding.reason.trim() ? <p className="mt-1 whitespace-pre-wrap text-[15px] leading-relaxed text-subtle">{grounding.reason}</p> : null}
    {quotes.map((quote) => <blockquote key={quote} className="mt-2 whitespace-pre-wrap text-[15px] leading-relaxed text-body">{quote}</blockquote>)}
    {onOpenCitationReference ? <div className="mt-2 flex flex-wrap gap-2">{navigable.map((slot, index) => <button key={`${slot.video_id}-${slot.start_seconds}-${index}`} type="button" onClick={() => onOpenCitationReference({ videoId: slot.video_id, chapterId: slot.chapter_id, seconds: slot.start_seconds, endSeconds: slot.end_seconds, matchedText: slot.text ?? "" })} className="inline-flex min-h-10 items-center gap-1.5 rounded-md px-1 py-1 text-xs font-medium text-accent transition hover:bg-accent/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/25"><BookOpen size={13} />{historical ? "历史复核出处" : "复核原文"} · {Math.floor(slot.start_seconds / 60)}:{String(Math.floor(slot.start_seconds % 60)).padStart(2, "0")}</button>)}</div> : null}
    {quotes.length && !navigable.length ? <p className="mt-2 text-xs leading-relaxed text-faint">原文摘录已保留，但没有可核验的定位时间，暂不提供跳转。</p> : null}
  </section>;
}

export function PracticeRubricFeedback({ result, historical = false, onOpenCitationReference }) {
  if (!Array.isArray(result?.rubric_scores) || !result.rubric_scores.length) return null;
  const { citations, aliases } = normalizePracticeCitations(result.citations);
  const citationsById = new Map(citations.map((citation) => [citation.id, citation]));
  return <WorkspaceDisclosure label={`逐项评分依据 · ${result.rubric_scores.length} 个要点`} icon={ListChecks} className="mt-4 border-t border-line/70 pt-3">
    <p className="mt-2 text-[13px] leading-relaxed text-subtle">对照你的原话与课程出处理解反馈。在已核验的评分条件下，等价表达也可以得分；AI 仍可能判断有误。</p>
    <ol className="mt-4 divide-y divide-line/70">
      {result.rubric_scores.map((point, index) => {
        const review = historical || result.needs_review || result.score == null || point.needs_review || point.earned_points == null
          || ["contradicted", "insufficient"].includes(point.grounding?.assessment);
        const examplesNeedReview = review;
        const equivalents = point.acceptable_equivalents?.length ? <ul className="mt-2 list-disc space-y-1 pl-4 text-[15px] leading-relaxed text-subtle">{point.acceptable_equivalents.map((equivalent, equivalentIndex) => <li key={equivalentIndex}>{equivalent}</li>)}</ul> : null;
        const quote = typeof point.evidence_quote === "string" && point.evidence_quote.trim()
          && typeof result.answer === "string" && result.answer.includes(point.evidence_quote) ? point.evidence_quote : "";
        const sources = [...new Set(point.citation_ids ?? [])].map((citationId) => citationsById.get(aliases[citationId] ?? citationId)).filter(Boolean);
        return <li key={point.rubric_id || index} className="py-4 first:pt-0 last:pb-0">
          <div className="flex items-start justify-between gap-3"><p className="min-w-0 flex-1 text-[15px] font-medium leading-relaxed text-strong">{index + 1}. {point.description}</p><span className={`shrink-0 rounded-md px-2 py-1 text-xs font-medium tabular-nums ${review ? "bg-warning-subtle text-warning" : "bg-muted text-subtle"}`}>{review ? "需复核 / 未评估" : `${point.earned_points} / ${point.max_points}`}</span></div>
          {quote ? <div className="mt-3"><p className="text-[13px] font-medium text-faint">你的作答依据（原话）</p><blockquote className="mt-2 border-l-2 border-accent/30 pl-3 text-[15px] leading-relaxed text-body whitespace-pre-wrap">{quote}</blockquote></div> : <p className="mt-3 text-[13px] text-faint">{review ? "暂未确认有效作答依据，请结合原文复核。" : "未定位到支持这个要点的作答原话。"}</p>}
          {point.feedback ? <p className="mt-2 whitespace-pre-wrap text-[15px] leading-relaxed text-subtle">{point.feedback}</p> : null}
          <PracticeGroundingEvidence grounding={point.grounding} historical={historical} onOpenCitationReference={onOpenCitationReference} />
          {equivalents ? examplesNeedReview ? <WorkspaceDisclosure label={historical ? "历史原题给出的表达（待复核，非正确答案）" : "原题给出的表达（待复核，非正确答案）"} className="workspace-disclosure--warning mt-3 border-l-2 border-warning-border pl-3"><p className="text-[13px] leading-relaxed text-subtle">仅保留原题材料供核对，不应作为标准答案或背诵依据。</p>{equivalents}</WorkspaceDisclosure> : <div className="mt-3 border-l-2 border-line pl-3"><p className="text-[13px] font-medium text-faint">可接受的等价表达举例（非唯一答案，需满足原有条件）</p>{equivalents}</div> : null}
          {onOpenCitationReference ? <div className="mt-3 flex flex-wrap gap-2">{sources.flatMap((citation) => (citation.slots ?? []).filter((slot) => Number.isFinite(slot.start_seconds) && slot.start_seconds >= 0).map((slot, slotIndex) => <button key={`${citation.id}-${slotIndex}`} type="button" onClick={() => onOpenCitationReference({ videoId: slot.video_id, chapterId: slot.chapter_id, seconds: slot.start_seconds, endSeconds: slot.end_seconds, matchedText: slot.text ?? "" })} className="inline-flex min-h-10 items-center gap-1.5 rounded-md px-1 py-1 text-xs font-medium text-accent transition hover:bg-accent/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/25"><BookOpen size={13} />原评分点出处{historical ? "（历史）" : ""} · {Math.floor(slot.start_seconds / 60)}:{String(Math.floor(slot.start_seconds % 60)).padStart(2, "0")}</button>))}</div> : null}
        </li>;
      })}
    </ol>
  </WorkspaceDisclosure>;
}
