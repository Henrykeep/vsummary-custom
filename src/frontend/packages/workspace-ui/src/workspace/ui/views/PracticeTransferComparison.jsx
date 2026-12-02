import { useLayoutEffect, useState } from "react";
import { useWorkspaceRuntime } from "../../../runtime/WorkspaceProvider";
import { usePracticeTransferComparison } from "../../model/usePracticeTransferComparison";
import { WorkspaceDisclosure } from "../shared/WorkspaceDisclosure";
import { WorkspaceMarkdownMessage } from "../shared/WorkspaceLazyMarkdownMessage";
import "./practiceTransferComparison.css";

const ANSWER_STATUS_LABELS = {
  missing: "记录中缺少这题作答",
  unanswered: "这次未作答",
  historical: "历史作答 · 来源已变化",
  submitted: "答案已提交，评阅未完成",
  needs_review: "需要复核，不作确定判断",
  invalid: "选择格式待核对，不判断对错",
  saved: "已保存作答",
};

function savedSourceTime(seconds) {
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}

function TransferReviewStage({ stage, label, historical, onOpenCitationReference }) {
  if (!stage?.available) return stage?.notice ? <p className="mt-2 text-xs leading-relaxed text-faint">{stage.notice}</p> : null;
  const slots = stage.citations.flatMap((citation) => citation.slots ?? []);
  return <section className="mt-3 min-w-0 border-l border-line pl-3" aria-label={label}>
    <h6 className="text-xs font-medium text-subtle">{label}</h6>
    {stage.comment ? <div className="mt-2 text-[14px] leading-relaxed text-body"><WorkspaceMarkdownMessage content={stage.comment} /></div> : null}
    {stage.conditions.length ? <div className="mt-3">
      <p className="text-xs text-faint">评阅提取的题面条件（含义仍需核对）</p>
      <ul className="mt-1.5 list-disc space-y-1 pl-4 text-[14px] leading-relaxed text-subtle">{stage.conditions.map((condition) => <li key={condition}><WorkspaceMarkdownMessage content={condition} /></li>)}</ul>
    </div> : null}
    {stage.groundingLabel ? <p className="mt-3 text-xs leading-relaxed text-subtle">{stage.groundingLabel}</p> : null}
    {stage.groundingReason ? <p className="mt-1 whitespace-pre-wrap text-[14px] leading-relaxed text-subtle">{stage.groundingReason}</p> : null}
    {stage.quotes.length ? <div className="mt-3"><p className="text-xs text-faint">该评阅使用的课程摘录</p>{stage.quotes.map((quote) => <blockquote key={quote} className="mt-1.5 whitespace-pre-wrap text-[14px] leading-relaxed text-body">{quote}</blockquote>)}</div> : null}
    {onOpenCitationReference && slots.length ? <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1">{slots.map((slot, index) => <button key={`${slot.video_id}-${slot.start_seconds}-${index}`} type="button"
      onClick={() => onOpenCitationReference({ videoId: slot.video_id, chapterId: slot.chapter_id, seconds: slot.start_seconds, endSeconds: slot.end_seconds, matchedText: slot.text })}
      className="min-h-10 rounded-md py-1 text-xs font-medium text-accent hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/25">
      {historical ? "历史记录定位（内容可能已更新）" : "保存记录出处"} · {savedSourceTime(slot.start_seconds)}
    </button>)}</div> : null}
    {stage.notice ? <p className="mt-2 text-xs leading-relaxed text-faint">{stage.notice}</p> : null}
  </section>;
}

function TransferSavedReview({ review, onOpenCitationReference }) {
  if (!review) return null;
  return <WorkspaceDisclosure label="保存的评阅意见与条件" className="mt-3 border-t border-line-soft pt-1">
    <p className="text-xs leading-relaxed text-subtle">{review.summary}</p>
    <p className="mt-1 text-xs leading-relaxed text-faint">仅作解释对照，不是最终结论。</p>
    <ol className="mt-3 divide-y divide-line-soft">{review.points.map((point) => <li key={point.id} className="py-3 first:pt-0 last:pb-0">
      <p className="text-[14px] font-medium leading-relaxed text-strong">{point.description}</p>
      <TransferReviewStage stage={point.initial} label="初评保存意见" historical={review.historical} onOpenCitationReference={onOpenCitationReference} />
      <TransferReviewStage stage={point.independent} label="独立复核保存意见" historical={review.historical} onOpenCitationReference={onOpenCitationReference} />
    </li>)}</ol>
  </WorkspaceDisclosure>;
}

function TransferAnswer({ record, label, focusDescription, onOpenCitationReference }) {
  const hasAnswer = !["missing", "unanswered"].includes(record.answerStatus) && typeof record.answer === "string" && record.answer.trim();
  return <section aria-label={`${label} · 第 ${record.questionNumber} 题 · ${focusDescription}`} className="practice-transfer-answer">
    <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <h5 className="text-[13px] font-medium text-subtle">{label} · 第 {record.questionNumber} 题</h5>
      <span className="text-xs leading-relaxed text-faint">{ANSWER_STATUS_LABELS[record.answerStatus] ?? "尚无可用作答记录"}</span>
    </div>
    {record.scenario ? <p className="mt-2 text-xs text-faint">新情景中的题目</p> : null}
    <div className="mt-2 text-[15px] leading-relaxed text-strong"><WorkspaceMarkdownMessage content={record.prompt} /></div>
    {hasAnswer ? <div className="mt-3 border-l-2 border-line pl-3"><p className="text-xs text-faint">当时提交的原话</p><p className="mt-1.5 whitespace-pre-wrap text-[15px] leading-relaxed text-body">{record.answer}</p></div> : null}
    {hasAnswer && record.answerOptions ? <div className="mt-3"><p className="text-xs text-faint">所选选项（对应记录）</p><p className="mt-1.5 whitespace-pre-wrap text-[14px] leading-relaxed text-body">{record.answerOptions}</p></div> : null}
    {hasAnswer && record.answerNotice ? <p className="mt-2 text-xs leading-relaxed text-subtle">{record.answerNotice}</p> : null}
    {hasAnswer && record.review ? <TransferSavedReview review={record.review} onOpenCitationReference={onOpenCitationReference} /> : null}
  </section>;
}

function TransferFocus({ focus, onOpenCitationReference }) {
  const [selectedQuestionId, setSelectedQuestionId] = useState(focus.variants[0]?.questionId);
  const selected = focus.variants.find((variant) => variant.questionId === selectedQuestionId) ?? focus.variants[0];
  return <li className="py-4 first:pt-0 last:pb-1">
    <h4 className="text-[16px] font-medium leading-relaxed text-strong">{focus.description}</h4>
    {focus.learningObjective ? <div className="mt-1 text-[13px] leading-relaxed text-subtle"><WorkspaceMarkdownMessage content={focus.learningObjective} /></div> : null}
    {focus.targetNotice ? <p className="mt-1.5 text-xs leading-relaxed text-faint">{focus.targetNotice}</p> : null}
    {focus.variants.length > 1 ? <div role="group" aria-label={`选择对照情景 · ${focus.description}`} className="practice-transfer-scenarios mt-3">
      <span className="text-xs text-faint">选择新情景</span>
      {focus.variants.map((variant, index) => <button key={variant.questionId} type="button" aria-pressed={selected?.questionId === variant.questionId}
        onClick={() => setSelectedQuestionId(variant.questionId)} className="practice-transfer-scenario">情景 {index + 1}</button>)}
    </div> : null}
    <div className="practice-transfer-pair mt-4">
      <TransferAnswer record={focus.original} label="生成时的原作答" focusDescription={focus.description} onOpenCitationReference={onOpenCitationReference} />
      {selected ? <TransferAnswer key={selected.questionId} record={selected} label="这次变式作答" focusDescription={focus.description} onOpenCitationReference={onOpenCitationReference} /> : null}
    </div>
  </li>;
}

export function PracticeTransferComparison({ practiceSet, attempt, seriesId, videoId, onOpenCitationReference }) {
  const { api, readerPreferences } = useWorkspaceRuntime();
  const owner = readerPreferences?.scope;
  const transfer = usePracticeTransferComparison({ api, owner, seriesId, videoId, practiceSet, attempt });
  const [expanded, setExpanded] = useState(false);
  useLayoutEffect(() => { setExpanded(false); }, [api, owner?.workspace_id, owner?.actor_id, seriesId, videoId, practiceSet, attempt]);
  const comparison = transfer.comparison;
  if (!comparison) return null;
  const changeExpanded = (open) => {
    setExpanded(open);
    if (open && transfer.status === "idle" && transfer.canLoad) void transfer.load();
  };
  return <section className="practice-transfer-comparison border-y border-line-soft py-2" aria-label="学习迁移对照" data-transfer-state={comparison.state}>
    <WorkspaceDisclosure open={expanded} onOpenChange={changeExpanded} className="practice-transfer-disclosure"
      label={<><span className="practice-transfer-summary">学习迁移对照</span><span className="practice-transfer-caption">原解释与新情景 · 展开只读，不调用 AI</span></>}>
      {expanded ? <>
        {transfer.status === "loading" ? <p role="status" className="text-[13px] leading-relaxed text-subtle">正在读取生成时选定的原作答…</p> : null}
        {transfer.status === "error" ? <div role="alert" className="text-[13px] leading-relaxed text-subtle"><p>{transfer.error || comparison.reason}</p>{transfer.canLoad ? <button type="button" onClick={() => void transfer.load()} className="mt-2 min-h-10 rounded-md py-1 text-xs font-medium text-accent underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/25">重新读取原作答</button> : null}</div> : null}
        {transfer.status === "idle" && !transfer.canLoad ? <p className="text-[13px] leading-relaxed text-subtle">{!transfer.supported ? "当前服务暂未提供可核对的只读原作答记录。" : comparison.reason}</p> : null}
        {transfer.status === "ready" && comparison.focuses.length ? <>
          <p className="text-[13px] leading-relaxed text-subtle">{comparison.notice}</p>
          <p className="mt-2 text-xs leading-relaxed text-faint">{comparison.sourceNote}</p>
          <ol className="mt-4 divide-y divide-line-soft">{comparison.focuses.map((focus) => <TransferFocus key={focus.id} focus={focus} onOpenCitationReference={onOpenCitationReference} />)}</ol>
        </> : null}
      </> : null}
    </WorkspaceDisclosure>
  </section>;
}
