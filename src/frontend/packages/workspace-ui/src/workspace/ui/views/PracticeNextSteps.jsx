import { lazy, Suspense, useMemo, useState } from "react";
import { BookOpen, CalendarClock, RefreshCw, Sparkles } from "lucide-react";
import { useWorkspaceRuntime } from "../../../runtime/WorkspaceProvider";
import { readerScopeKey } from "../../model/readerPreferencesApi";

const PracticeRetentionActions = lazy(() => import("./PracticeRetentionActions").then((module) => ({ default: module.PracticeRetentionActions })));
const PracticeReviewActions = lazy(() => import("./PracticeReviewActions").then((module) => ({ default: module.PracticeReviewActions })));

const PRIMARY = "inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-inverse px-4 py-2 text-[13px] font-medium text-on-inverse transition hover:opacity-90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30 focus-visible:ring-offset-2 disabled:opacity-50";
const SECONDARY = "inline-flex min-h-10 items-center gap-2 px-1 py-2 text-[13px] text-subtle transition hover:text-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/25 disabled:opacity-50";

export function PracticeNextSteps({ seriesId, videoId, practiceSet, attempt, reviewCount, weakCount, completeCount, unansweredCount = 0,
  disabled, hasDraft, onInspectReview, onPracticeAgain, onNewSet, onGenerateVariant, compact = false }) {
  const runtime = useWorkspaceRuntime();
  const { api } = runtime;
  const ownerKey = readerScopeKey(runtime.readerPreferences?.scope);
  const binding = useMemo(() => ({}), [api, ownerKey, seriesId, videoId, practiceSet.id, practiceSet.source_version, attempt.id]);
  const [state, setState] = useState({ binding, panel: null, seen: {} });
  const current = state.binding === binding ? state : { binding, panel: null, seen: {} };
  const remediationSupported = typeof api?.loadPracticeReviewFocus === "function" && typeof api?.generatePracticeVariants === "function";
  const retentionSupported = typeof api?.loadReviewQueue === "function" && typeof api?.addReviewItem === "function"
    && typeof api?.scheduleReviewItem === "function";
  const primary = reviewCount ? "review" : weakCount && remediationSupported ? "remediation"
    : !weakCount && !unansweredCount && completeCount && retentionSupported ? "retention" : "draft";
  const choosePanel = (panel) => setState({ ...current, panel: current.panel === panel ? null : panel,
    seen: { ...current.seen, [panel]: true } });
  const primaryAction = () => primary === "review" ? onInspectReview() : primary === "draft" ? onPracticeAgain() : choosePanel(primary);
  const PrimaryIcon = primary === "review" ? BookOpen : primary === "remediation" ? Sparkles : primary === "retention" ? CalendarClock : RefreshCw;
  const label = primary === "review" ? "先核对需要复核的题目" : primary === "remediation" ? "换个情景再解释"
    : primary === "retention" ? "安排下次练习" : hasDraft ? "继续草稿" : "再答一次";
  const compactLabel = primary === "review" ? "核对反馈" : primary === "remediation" ? "巩固薄弱点" : primary === "retention" ? "安排复习" : label;
  const note = primary === "review" ? "先核对出处与评分依据，不急着重复提交。" : primary === "remediation" ? "先选出需要补充的要点，再换个具体情景解释。"
    : primary === "retention" ? "先选题，再安排下次练习；答完整一次不等于长期记住。" : "继续完成作答，草稿和每次提交分别保留。";
  return <section aria-label="按本次反馈选择下一步" className={compact ? "practice-next-compact" : "mt-4 border-t border-line-soft pt-4"}>
    {!compact ? <p className="mb-3 text-[13px] leading-relaxed text-subtle">{note}</p> : null}
    <div className="practice-next-actions">
      <button type="button" disabled={disabled} onClick={primaryAction} className={PRIMARY}
        aria-expanded={primary === "remediation" || primary === "retention" ? current.panel === primary : undefined}><PrimaryIcon size={14} />{compact ? compactLabel : label}</button>
        <div className="practice-next-secondary flex flex-wrap items-center gap-x-5 gap-y-1">
          {primary !== "draft" ? <button type="button" disabled={disabled} className={SECONDARY} onClick={onPracticeAgain}><RefreshCw size={13} />{hasDraft ? "继续草稿" : "再答一次"}</button> : null}
          {weakCount > 0 && remediationSupported && primary !== "remediation" ? <button type="button" disabled={disabled} className={SECONDARY} onClick={() => choosePanel("remediation")}><Sparkles size={13} />选择需要巩固的内容</button> : null}
          {completeCount > 0 && retentionSupported && primary !== "retention" ? <button type="button" disabled={disabled} className={SECONDARY} onClick={() => choosePanel("retention")}><CalendarClock size={13} />为已答完整的题安排下次练习</button> : null}
          <button type="button" disabled={disabled} className={SECONDARY} onClick={onNewSet}>换一组题</button>
        </div>
    </div>
    {current.seen.remediation ? <div hidden={current.panel !== "remediation"}><Suspense fallback={<p role="status" className="mt-3 text-xs text-subtle">正在载入巩固选项…</p>}><PracticeReviewActions seriesId={seriesId} videoId={videoId} practiceSet={practiceSet} attempt={attempt} disabled={disabled} onGenerateVariant={onGenerateVariant} /></Suspense></div> : null}
    {current.seen.retention ? <div hidden={current.panel !== "retention"}><Suspense fallback={<p role="status" className="mt-3 text-xs text-subtle">正在载入复习安排…</p>}><PracticeRetentionActions seriesId={seriesId} videoId={videoId} practiceSet={practiceSet} attempt={attempt} /></Suspense></div> : null}
  </section>;
}
