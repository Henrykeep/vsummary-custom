import { BookOpen, ListChecks } from "lucide-react";
import { normalizePracticeCitations } from "../../model/practiceCitations";
import { WorkspaceDisclosure } from "../shared/WorkspaceDisclosure";

const REVIEW_DIFFERENCE_LABELS = {
  missing_premise: "缺少前提",
  insufficient_evidence: "证据不足",
  rubric_conflict: "与评分点冲突",
};
const REVIEW_DIFFERENCE_FIELDS = new Set(["kind", "rubric_id", "summary", "observed_by", "missing_from",
  "required_premise", "evidence_gap", "conflicting_rubric", "sources", "citations"]);
const SOURCE_FIELDS = new Set(["segment_id", "quote"]);
const OBSERVERS = { initial: "初评", independent: "独立复核", both: "双方" };

const record = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const boundedText = (value, minimum, maximum) => typeof value === "string"
  && Array.from(value).length >= minimum && Array.from(value).length <= maximum;

function normalizeReviewDifferences(result) {
  const rawDifferences = Array.isArray(result?.review_differences) ? result.review_differences
    : Array.isArray(result?.grading_review?.review_differences) ? result.grading_review.review_differences : [];
  const rubricIds = new Set((Array.isArray(result?.rubric_scores) ? result.rubric_scores : [])
    .map((point) => point?.rubric_id).filter((identity) => typeof identity === "string"));
  const seen = new Set();
  return rawDifferences.slice(0, 60).flatMap((difference) => {
    if (!record(difference) || Object.keys(difference).some((key) => !REVIEW_DIFFERENCE_FIELDS.has(key))
      || !Object.hasOwn(REVIEW_DIFFERENCE_LABELS, difference.kind)
      || typeof difference.rubric_id !== "string" || !rubricIds.has(difference.rubric_id)
      || !boundedText(difference.summary, 1, 5000)
      || !Object.hasOwn(OBSERVERS, difference.observed_by)
      || !Array.isArray(difference.sources) || difference.sources.length > 8
      || !Array.isArray(difference.citations) || difference.citations.length > 8) return [];
    if (difference.kind === "missing_premise"
      && (!boundedText(difference.required_premise, 1, 2000)
        || !["initial", "independent"].includes(difference.missing_from))) return [];
    if (difference.kind !== "missing_premise"
      && (Object.hasOwn(difference, "required_premise") || Object.hasOwn(difference, "missing_from"))) return [];
    if (difference.kind === "insufficient_evidence" && !boundedText(difference.evidence_gap, 1, 5000)) return [];
    if (difference.kind !== "insufficient_evidence" && Object.hasOwn(difference, "evidence_gap")) return [];
    if (difference.kind === "rubric_conflict" && !boundedText(difference.conflicting_rubric, 1, 1000)) return [];
    if (difference.kind !== "rubric_conflict" && Object.hasOwn(difference, "conflicting_rubric")) return [];
    const sources = difference.sources.filter((source) => record(source)
      && Object.keys(source).every((key) => SOURCE_FIELDS.has(key))
      && boundedText(source.segment_id, 1, 128) && boundedText(source.quote, 3, 4000));
    if (sources.length !== difference.sources.length) return [];
    const sourceQuotes = new Set(sources.map((source) => source.quote));
    const { citations } = normalizePracticeCitations(difference.citations);
    const verifiedCitations = citations.flatMap((citation) => {
      if (!record(citation) || !Array.isArray(citation.slots)) return [];
      const slots = citation.slots.filter((slot) => record(slot)
        && (slot.target_type == null || slot.target_type === "video")
        && boundedText(slot.video_id, 1, 256)
        && typeof slot.start_seconds === "number" && Number.isFinite(slot.start_seconds) && slot.start_seconds >= 0
        && typeof slot.end_seconds === "number" && Number.isFinite(slot.end_seconds)
        && slot.end_seconds >= slot.start_seconds && sourceQuotes.has(slot.text));
      return slots.length ? [{ ...citation, slots }] : [];
    });
    const key = JSON.stringify([difference.rubric_id, difference.kind, difference.required_premise,
      difference.evidence_gap, difference.conflicting_rubric, difference.missing_from]);
    if (seen.has(key)) return [];
    seen.add(key);
    return [{ ...difference, sources, citations: verifiedCitations }];
  });
}

function PracticeReviewDifferences({ differences, historical, onOpenCitationReference }) {
  if (!differences.length) return null;
  return <section aria-label={historical ? "历史复核差异" : "具体复核差异"} className="mt-3 border-l-2 border-warning-border bg-warning-subtle/45 px-3 py-2.5">
    <p className="text-[13px] font-medium text-strong">{historical ? "历史复核差异（课程已更新）" : "具体复核差异"}</p>
    <p className="mt-1 text-xs leading-relaxed text-subtle">这些是两次保存评阅之间的具体差异，只用于核对，不表示答错；候选分值不作为成绩。</p>
    <ul className="mt-3 space-y-3">
      {differences.map((difference, index) => {
        const slots = difference.citations.flatMap((citation) => citation.slots ?? []);
        const quotes = [...new Set(difference.sources.map((source) => source.quote))];
        return <li key={`${difference.kind}-${index}`} className="border-t border-warning-border/40 pt-3 first:border-t-0 first:pt-0">
          <div className="flex flex-wrap items-center gap-2">
            <span className="rounded-md bg-warning-subtle px-2 py-1 text-xs font-medium text-warning">{REVIEW_DIFFERENCE_LABELS[difference.kind]}</span>
            <span className="text-xs text-faint">提出方：{OBSERVERS[difference.observed_by]}</span>
          </div>
          <p className="mt-2 whitespace-pre-wrap text-[15px] leading-relaxed text-body">{difference.summary}</p>
          {difference.required_premise ? <div className="mt-2">
            <p className="text-xs font-medium text-faint">所用前提</p>
            <blockquote className="mt-1 border-l-2 border-accent/30 pl-3 whitespace-pre-wrap text-[15px] leading-relaxed text-body">{difference.required_premise}</blockquote>
            <p className="mt-1 text-xs text-faint">未采用方：{OBSERVERS[difference.missing_from]}</p>
          </div> : null}
          {difference.evidence_gap ? <div className="mt-2">
            <p className="text-xs font-medium text-faint">依据不足</p>
            <p className="mt-1 whitespace-pre-wrap text-[15px] leading-relaxed text-subtle">{difference.evidence_gap}</p>
          </div> : null}
          {difference.conflicting_rubric ? <div className="mt-2">
            <p className="text-xs font-medium text-faint">涉及评分点</p>
            <p className="mt-1 whitespace-pre-wrap text-[15px] leading-relaxed text-subtle">{difference.conflicting_rubric}</p>
          </div> : null}
          {quotes.map((quote) => <blockquote key={quote} className="mt-2 border-l-2 border-line px-3 whitespace-pre-wrap text-[15px] leading-relaxed text-body">{quote}</blockquote>)}
          {onOpenCitationReference && slots.length ? <div className="mt-2 flex flex-wrap gap-2">{slots.map((slot, slotIndex) => <button key={`${slot.video_id}-${slot.start_seconds}-${slotIndex}`} type="button" onClick={() => onOpenCitationReference({ videoId: slot.video_id, chapterId: slot.chapter_id, seconds: slot.start_seconds, endSeconds: slot.end_seconds, matchedText: slot.text ?? "" })} className="inline-flex min-h-10 items-center gap-1.5 rounded-md px-1 py-1 text-xs font-medium text-accent transition hover:bg-accent/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/25"><BookOpen size={13} />{historical ? "历史差异出处" : "差异原文"} · {Math.floor(slot.start_seconds / 60)}:{String(Math.floor(slot.start_seconds % 60)).padStart(2, "0")}</button>)}</div> : null}
          {quotes.length && !slots.length ? <p className="mt-2 text-xs leading-relaxed text-faint">原文摘录已保留，但没有可核验的定位时间，暂不提供跳转。</p> : null}
        </li>;
      })}
    </ul>
  </section>;
}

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
  if (typeof result?.answer !== "string" || !result.answer.trim()
    || !Array.isArray(result?.rubric_scores) || !result.rubric_scores.length) return null;
  const { citations, aliases } = normalizePracticeCitations(result.citations);
  const citationsById = new Map(citations.map((citation) => [citation.id, citation]));
  const differencesRelevant = historical || result.needs_review || result.score == null
    || result.rubric_scores.some((point) => point?.needs_review || point?.earned_points == null
      || ["contradicted", "insufficient"].includes(point?.grounding?.assessment));
  const reviewDifferences = differencesRelevant ? normalizeReviewDifferences(result) : [];
  const reviewDifferencesByRubric = new Map();
  for (const difference of reviewDifferences) {
    const entries = reviewDifferencesByRubric.get(difference.rubric_id) ?? [];
    entries.push(difference);
    reviewDifferencesByRubric.set(difference.rubric_id, entries);
  }
  const disclosureLabel = `逐项评分依据 · ${result.rubric_scores.length} 个要点${reviewDifferences.length ? ` · ${reviewDifferences.length} 项复核差异` : ""}`;
  return <WorkspaceDisclosure label={disclosureLabel} icon={ListChecks} className="mt-4 border-t border-line/70 pt-3">
    <p className="mt-2 text-[13px] leading-relaxed text-subtle">对照你的原话与课程出处理解反馈。在已核验的评分条件下，等价表达也可以得分；AI 仍可能判断有误。</p>
    <ol className="mt-4 divide-y divide-line/70">
      {result.rubric_scores.map((point, index) => {
        const review = historical || result.needs_review || result.score == null || point.needs_review || point.earned_points == null
          || ["contradicted", "insufficient"].includes(point.grounding?.assessment);
        const pointReviewDifferences = reviewDifferencesByRubric.get(point.rubric_id) ?? [];
        const examplesNeedReview = review;
        const equivalents = point.acceptable_equivalents?.length ? <ul className="mt-2 list-disc space-y-1 pl-4 text-[15px] leading-relaxed text-subtle">{point.acceptable_equivalents.map((equivalent, equivalentIndex) => <li key={equivalentIndex}>{equivalent}</li>)}</ul> : null;
        const quote = typeof point.evidence_quote === "string" && point.evidence_quote.trim()
          && typeof result.answer === "string" && result.answer.includes(point.evidence_quote) ? point.evidence_quote : "";
        const sources = [...new Set(point.citation_ids ?? [])].map((citationId) => citationsById.get(aliases[citationId] ?? citationId)).filter(Boolean);
        return <li key={point.rubric_id || index} className="py-4 first:pt-0 last:pb-0">
          <div className="flex items-start justify-between gap-3"><p className="min-w-0 flex-1 text-[15px] font-medium leading-relaxed text-strong">{index + 1}. {point.description}</p><span className={`shrink-0 rounded-md px-2 py-1 text-xs font-medium tabular-nums ${review ? "bg-warning-subtle text-warning" : "bg-muted text-subtle"}`}>{review ? pointReviewDifferences.length ? `复核差异 · ${pointReviewDifferences.length} 项` : "需复核 / 未评估" : `${point.earned_points} / ${point.max_points}`}</span></div>
          {quote ? <div className="mt-3"><p className="text-[13px] font-medium text-faint">你的作答依据（原话）</p><blockquote className="mt-2 border-l-2 border-accent/30 pl-3 text-[15px] leading-relaxed text-body whitespace-pre-wrap">{quote}</blockquote></div> : <p className="mt-3 text-[13px] text-faint">{review ? "暂未确认有效作答依据，请结合原文复核。" : "未定位到支持这个要点的作答原话。"}</p>}
          <PracticeReviewDifferences differences={pointReviewDifferences} historical={historical} onOpenCitationReference={onOpenCitationReference} />
          {point.feedback ? <p className="mt-2 whitespace-pre-wrap text-[15px] leading-relaxed text-subtle">{point.feedback}</p> : null}
          <PracticeGroundingEvidence grounding={point.grounding} historical={historical} onOpenCitationReference={onOpenCitationReference} />
          {equivalents ? examplesNeedReview ? <WorkspaceDisclosure label={historical ? "历史原题给出的表达（待复核，非正确答案）" : "原题给出的表达（待复核，非正确答案）"} className="workspace-disclosure--warning mt-3 border-l-2 border-warning-border pl-3"><p className="text-[13px] leading-relaxed text-subtle">仅保留原题材料供核对，不应作为标准答案或背诵依据。</p>{equivalents}</WorkspaceDisclosure> : <div className="mt-3 border-l-2 border-line pl-3"><p className="text-[13px] font-medium text-faint">可接受的等价表达举例（非唯一答案，需满足原有条件）</p>{equivalents}</div> : null}
          {onOpenCitationReference ? <div className="mt-3 flex flex-wrap gap-2">{sources.flatMap((citation) => (citation.slots ?? []).filter((slot) => Number.isFinite(slot.start_seconds) && slot.start_seconds >= 0).map((slot, slotIndex) => <button key={`${citation.id}-${slotIndex}`} type="button" onClick={() => onOpenCitationReference({ videoId: slot.video_id, chapterId: slot.chapter_id, seconds: slot.start_seconds, endSeconds: slot.end_seconds, matchedText: slot.text ?? "" })} className="inline-flex min-h-10 items-center gap-1.5 rounded-md px-1 py-1 text-xs font-medium text-accent transition hover:bg-accent/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/25"><BookOpen size={13} />原评分点出处{historical ? "（历史）" : ""} · {Math.floor(slot.start_seconds / 60)}:{String(Math.floor(slot.start_seconds % 60)).padStart(2, "0")}</button>))}</div> : null}
        </li>;
      })}
    </ol>
  </WorkspaceDisclosure>;
}
