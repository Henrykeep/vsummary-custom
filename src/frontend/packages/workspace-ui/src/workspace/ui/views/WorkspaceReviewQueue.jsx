import { useEffect, useRef, useState } from "react";
import { ArrowRight, BookOpen, CalendarClock, RefreshCw, Undo2 } from "lucide-react";
import { useWorkspaceRuntime } from "../../../runtime/WorkspaceProvider";
import { useReviewQueue } from "../../model/useReviewQueue";
import { describeReviewDate } from "../../model/reviewDates";
import { reviewPurpose } from "../../model/reviewApi";
import { WorkspaceDisclosure } from "../shared/WorkspaceDisclosure";
import { WorkspaceFeatureGuide } from "../shared/WorkspaceFeatureGuide";
import { WorkspaceMarkdownMessage } from "../shared/WorkspaceMarkdownMessage";
import { WorkspaceStateBlock } from "../shared/WorkspaceStateBlock";
import { getCourseDisplayTitle } from "../shared/courseDisplayTitle";
import { PracticeSourceReferences } from "./PracticeSourceReferences";
import { canRetainReviewItem, ReviewScheduleControls } from "./ReviewScheduleControls";
import { ReviewRecallPanel } from "./ReviewRecallPanel";
import "./workspaceReviewQueue.css";

const BUTTON = "inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-sm text-body transition hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/25 disabled:opacity-50";
const CONTROL = "min-h-10 rounded-lg border border-line bg-surface px-3 py-2 text-sm text-body focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/25";
const STATUS_LABELS = { weak: "待巩固", consolidated: "本次要点完整", needs_review: "需要复核", unanswered: "最新作答未完成", pending: "评阅尚未完成", stale: "来源已更新" };
const VIEWS = [
  { view: "queue", label: "已安排复习", description: "按自己选的时间，回来把这些题再练一次。" },
  { view: "weak", label: "需要巩固", description: "从反馈中已确认需要补充的题开始练，待复核的反馈不会被当成答错。" },
  { view: "retention", label: "过几天再练", description: "这次已答完整的题，也可以选个时间再回忆一次；答对一次不等于长期记住。" },
];
const REVIEW_STEPS = [
  { title: "先完成一次课程练习", description: "在课节底部的「练习」里作答并查看反馈。待复核的题不会被当成答错。" },
  { title: "挑题并选择时间", description: "在「需要巩固」点「加入复习队列」，再按需调整日期；答完整的题，可在「过几天再练」里选择时间。" },
  { title: "到时间再回来", description: "从「已安排复习」打开原练习，先回忆再看解释；需要时可以改期。只查看或跳转不会提交答案或生成新题。" },
];

function ReviewRecallDisclosure({ item, owner, onOpenCitationReference }) {
  const [recallOpen, setRecallOpen] = useState(false);
  const [recallStarted, setRecallStarted] = useState(false);
  return <WorkspaceDisclosure label="不看解释，先回忆一次" className="mt-4" open={recallOpen} onOpenChange={(open) => { setRecallOpen(open); if (open) setRecallStarted(true); }}>
    {recallStarted ? <ReviewRecallPanel item={item} owner={owner} onOpenCitationReference={onOpenCitationReference} /> : null}
  </WorkspaceDisclosure>;
}

function ReviewQueueItem({ item, queue, position, onOpenPractice, onOpenCitationReference }) {
  const article = useRef(null);
  useEffect(() => {
    if (queue.focusRequest?.key !== item.key) return;
    article.current?.focus({ preventScroll: true });
    article.current?.scrollIntoView?.({ block: "start", behavior: "auto" });
  }, [queue.focusRequest, item.key]);
  const pending = queue.pending.includes(item.key);
  const uncertain = Boolean(queue.uncertain[item.key]);
  const disabled = pending || uncertain || queue.loading || queue.scopeBlocked || !queue.scopeConfirmed;
  const weak = item.assessment_status === "weak";
  const purpose = reviewPurpose(item);
  const retentionCandidate = canRetainReviewItem(item);
  const retentionActive = item.queued && purpose === "retention" && item.schedule_active === true && retentionCandidate;
  const courseTitle = getCourseDisplayTitle({ title: item.series_title });
  const scheduleLabel = item.schedule_active === false ? "提醒已暂停" : item.is_due ? "已到期" : "已安排";
  const openPractice = (mode, savedOrigin = false) => onOpenPractice?.({ seriesId: item.series_id, videoId: item.video_id,
    setId: item.set_id, attemptId: mode === "history" ? savedOrigin ? item.origin_attempt_id ?? item.attempt_id : item.attempt_id : null,
    questionId: item.question_id, mode });
  const openCitation = onOpenCitationReference ? (reference) => onOpenCitationReference({ ...reference, seriesId: item.series_id }) : undefined;
  return <article ref={article} tabIndex={-1} aria-label={`${item.video_title}的复习题`} className="review-queue-item scroll-mt-5 outline-none focus-visible:rounded-xl focus-visible:ring-2 focus-visible:ring-accent/25">
    <div className="review-queue-item-heading">
      <div className="review-queue-source"><span className="review-queue-ordinal">第 {queue.filters.offset + position + 1} 题</span><span title={courseTitle.fullTitle}>{courseTitle.title}</span><strong>{item.video_title}</strong></div>
      <span className={`review-queue-assessment ${weak || retentionCandidate ? "text-accent" : "text-warning"}`}>{STATUS_LABELS[item.assessment_status] ?? "待确认"}</span>
    </div>
    {item.queued ? <div className="review-queue-schedule-summary" aria-label="当前复习安排"><CalendarClock size={15} aria-hidden="true" /><div><span className="review-queue-date-label">复习时间</span><time dateTime={item.due_at}>{describeReviewDate(item.due_at)}</time><span className="review-queue-purpose">{purpose === "retention" ? "过几天再练" : "巩固练习"}</span></div><span className={`review-queue-due ${item.schedule_active === false || item.is_due ? "text-warning" : "text-subtle"}`}>{scheduleLabel}</span></div> : null}
    <div className="review-queue-question"><WorkspaceMarkdownMessage content={item.question.prompt} /></div>
    {weak ? <ul className="review-queue-points list-disc space-y-1 pl-5 text-sm leading-relaxed text-subtle">{item.weak_points.map((point) => <li key={point.focus_id}>{point.description}</li>)}</ul>
      : <p className="mt-3 text-sm leading-relaxed text-subtle">{retentionCandidate ? "这次已答完整，过几天再试试还能否讲清楚。" : "原安排仍保留。请先查看最新反馈与原文，暂不把这题当作答错或已答完整。"}</p>}
    {item.citations?.length ? <PracticeSourceReferences citations={item.citations} onOpenCitationReference={openCitation} /> : null}
    <div className="review-queue-item-actions">
      {onOpenPractice ? <button type="button" className={`${BUTTON} review-queue-primary`} disabled={queue.scopeBlocked} aria-label={weak ? "重新回答这组练习" : purpose === "retention" && item.queued ? "查看安排时的原作答" : "查看原练习"} onClick={() => openPractice(weak ? "draft" : "history", purpose === "retention")}><BookOpen size={14} />{weak ? "重新作答" : purpose === "retention" && item.queued ? "查看原作答" : "查看原练习"}</button> : null}
      {weak && onOpenPractice ? <button type="button" className={`${BUTTON} review-queue-secondary`} disabled={queue.scopeBlocked} aria-label="查看反馈，选择加练内容" onClick={() => openPractice("history")}>查看反馈</button> : null}
      {!item.queued && weak ? <button type="button" className={BUTTON} disabled={disabled} onClick={() => queue.add(item)}><CalendarClock size={14} />{pending ? "正在加入…" : "加入复习队列"}</button> : null}
      <button type="button" className={`${BUTTON} review-queue-next`} disabled={queue.loading || disabled || position === queue.items.length - 1 && !queue.has_more}
        onClick={() => queue.nextQuestion(item)}><ArrowRight size={14} />下一题</button>
    </div>
    {retentionActive ? <ReviewRecallDisclosure key={JSON.stringify([queue.scope?.workspace_id, queue.scope?.actor_id, item.set_id, item.question_id, item.purpose, item.origin_attempt_id, item.source_version])}
      item={item} owner={queue.scope} onOpenCitationReference={openCitation} /> : null}
    {item.queued ? <div className="review-queue-schedule-controls">
      <WorkspaceDisclosure label="调整原复习安排"><ReviewScheduleControls item={item} queue={queue} /></WorkspaceDisclosure>
    </div> : null}
    {retentionCandidate && !retentionActive ? <WorkspaceDisclosure label={item.queued ? "按这次作答重新安排" : "选择下次练习时间"} className="mt-3">
      <ReviewScheduleControls item={item} queue={queue} intent="retention" />
    </WorkspaceDisclosure> : null}
    {weak && item.queued && item.purpose !== undefined && (purpose !== "remediation" || item.origin_attempt_id !== item.attempt_id) ? <WorkspaceDisclosure label="按这次反馈安排巩固练习" className="mt-3">
      <ReviewScheduleControls item={item} queue={queue} intent="remediation" />
    </WorkspaceDisclosure> : null}
  </article>;
}

export function WorkspaceReviewQueue({ scope, onOpenPractice, onOpenCitationReference, onStartPractice, startPracticeLabel = "去课程做一次练习" }) {
  const runtime = useWorkspaceRuntime();
  const queue = useReviewQueue({ api: runtime.api, scope: scope === undefined ? runtime.readerPreferences?.scope : scope });
  const guideOwner = JSON.stringify([queue.scope?.workspace_id, queue.scope?.actor_id]);
  if (!queue.available) return <WorkspaceStateBlock title="复习队列尚未启用" description="当前连接暂不提供复习记录，请稍后重新读取。" />;
  if (!queue.scope) return <WorkspaceStateBlock title="正在确认复习记录所属账号" description="工作区与账号确认前，不读取旧队列，也不提交安排。" />;
  const selectedCourse = queue.courses.find((course) => course.id === queue.filters.series_id);
  const selectedCourseTitle = selectedCourse ? getCourseDisplayTitle(selectedCourse) : null;
  const activeView = VIEWS.find((tab) => tab.view === queue.filters.view) ?? VIEWS[0];
  const filtered = Boolean(queue.filters.series_id || queue.filters.due !== "all");
  const empty = queue.scopeConfirmed && !queue.loading && !queue.error && !queue.items.length;
  const startDisabled = queue.loading || !queue.scopeConfirmed || queue.scopeBlocked || queue.pending.length > 0;
  const startPractice = typeof onStartPractice === "function" ? () => { if (!startDisabled) onStartPractice(); } : undefined;
  const emptyTitle = filtered ? "当前筛选没有题目" : queue.filters.view === "weak" ? "暂时没有需要巩固的题"
    : queue.filters.view === "retention" ? "暂时没有可再次练习的题" : "还没有复习安排";
  const emptyDescription = filtered ? "试试其他课程或时间，也可以清除筛选查看当前分类的全部题目。"
    : queue.filters.view === "weak" ? "练习反馈确认需要补充的题会出现在这里，未完成或待复核的题暂不列入。"
      : queue.filters.view === "retention" ? "完成练习后，反馈已确认答完整的题可以安排下次回忆。"
        : "从「需要巩固」加入题目，或给「过几天再练」里的题选择时间，确认后会出现在这里。";
  return <section aria-label="跨课程复习队列" className="workspace-review-queue @container mx-auto w-full max-w-3xl pb-2 pt-5">
    <div className="grid grid-cols-3 border-b border-line" role="group" aria-label="复习分类">
      {VIEWS.map((tab) => <button key={tab.view} type="button" aria-pressed={queue.filters.view === tab.view}
        className={`min-h-11 border-b-2 px-1 py-2 text-[13px] transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent/25 ${queue.filters.view === tab.view ? "border-accent font-semibold text-accent" : "border-transparent text-subtle hover:bg-sunken"}`}
        onClick={() => queue.changeFilters({ view: tab.view, due: "all" })}>{tab.label}</button>)}
    </div>
    <div className="review-queue-filters">
      <label className="grid min-w-0 gap-1.5 text-xs text-subtle"><span>课程</span><select aria-label="筛选复习课程" className={`${CONTROL} min-w-0 w-full`} value={queue.filters.series_id} title={selectedCourseTitle?.fullTitle} onChange={(event) => queue.changeFilters({ series_id: event.target.value })}>
        <option value="">全部课程</option>{queue.courses.map((course) => {
          const display = getCourseDisplayTitle(course);
          return <option key={course.id} value={course.id} title={display.fullTitle}>{display.title}</option>;
        })}
      </select></label>
      {queue.filters.view === "queue" ? <label className="grid min-w-0 gap-1.5 text-xs text-subtle"><span>时间</span><select aria-label="筛选复习到期时间" className={`${CONTROL} min-w-0 w-full`} value={queue.filters.due} onChange={(event) => queue.changeFilters({ due: event.target.value })}><option value="all">全部安排</option><option value="due">已到期</option><option value="upcoming">尚未到期</option></select></label> : null}
    </div>
    <div className="review-queue-context"><p>{activeView.description}</p><button type="button" className={`${BUTTON} review-queue-refresh`} onClick={queue.refresh} disabled={queue.loading || queue.pending.length > 0}><RefreshCw size={14} />重新读取</button></div>
    {selectedCourseTitle ? <WorkspaceDisclosure key={selectedCourse.id} label="查看所选课程完整名称" className="mt-3">
      <p className="whitespace-pre-wrap text-xs leading-relaxed text-faint [overflow-wrap:anywhere]">{selectedCourseTitle.fullTitle}</p>
    </WorkspaceDisclosure> : null}
    {queue.error ? <p role="alert" className="mt-4 rounded-lg border border-warning-border bg-warning-subtle p-3 text-sm text-warning">{queue.error} 可重新读取确认安排，读取不会再次提交。</p> : null}
    {queue.notice ? <p role="status" className="mt-3 text-xs leading-relaxed text-subtle">{queue.notice}</p> : null}
    {queue.undo ? <div className="mt-3 flex flex-wrap items-center gap-2 rounded-xl border border-line bg-sunken/60 p-3 text-xs text-subtle">
      <span>上次确认的改期：{describeReviewDate(queue.undo.confirmedDueAt)}</span><button type="button" className={BUTTON}
        disabled={queue.loading || queue.pending.includes(queue.undo.item.key) || queue.scopeBlocked} onClick={queue.undoLastSchedule}><Undo2 size={14} />撤销上次改期</button>
      <span>只恢复这题原来的时间，不改变作答结果；其他窗口已改期时不会覆盖。</span>
    </div> : null}
    {queue.loading ? <p role="status" className="mt-4 text-sm text-faint">正在读取复习记录…</p> : null}
    {empty ? <div className="review-queue-empty">
      <h2 className="text-base font-medium text-strong">{emptyTitle}</h2>
      <p className="mt-2 max-w-xl text-sm leading-relaxed text-subtle">{emptyDescription}</p>
      {filtered ? <button type="button" className={`${BUTTON} mt-4`} onClick={() => queue.changeFilters({ series_id: "", due: "all" })}>清除筛选</button> : null}
    </div> : null}
    {startPractice ? <button type="button" className={`${BUTTON} review-queue-start ${empty ? "review-queue-primary" : ""}`} onClick={startPractice} disabled={startDisabled}><BookOpen size={14} className="shrink-0" />{startPracticeLabel}<ArrowRight size={14} className="shrink-0" /></button> : null}
    <div className="review-queue-items">{queue.items.map((item, position) => <ReviewQueueItem key={item.key} item={item} queue={queue} position={position} onOpenPractice={onOpenPractice} onOpenCitationReference={onOpenCitationReference} />)}</div>
    {queue.total ? <nav aria-label="复习队列分页" className="mt-5 flex items-center justify-between gap-3 text-sm text-subtle"><button type="button" className={BUTTON} disabled={queue.loading || !queue.filters.offset} onClick={queue.previousPage}>上一页</button><span>{queue.filters.offset + 1}–{queue.filters.offset + queue.items.length} / {queue.total}</span><button type="button" className={BUTTON} disabled={queue.loading || !queue.has_more} onClick={queue.nextPage}>下一页</button></nav> : null}
    <div className="mt-6"><WorkspaceFeatureGuide key={guideOwner} title="复习怎么开始" description="做过的题，选个时间再练一遍。" steps={REVIEW_STEPS} /></div>
  </section>;
}
