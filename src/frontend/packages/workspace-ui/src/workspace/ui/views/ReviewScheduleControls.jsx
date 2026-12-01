import { useEffect, useRef, useState } from "react";
import { Trash2 } from "lucide-react";
import { describeReviewDate, localReviewDateTime, localReviewTimeZone, parseLocalReviewDate, quickReviewDate } from "../../model/reviewDates";
import { reviewPurpose } from "../../model/reviewApi";

const BUTTON = "inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border border-line bg-surface px-3 py-2 text-sm text-body transition hover:bg-muted focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/25 disabled:opacity-50";
const CONTROL = "min-h-10 rounded-lg border border-line bg-surface px-3 py-2 text-sm text-body focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/25";
const PURPOSE_LABELS = { remediation: "巩固练习", retention: "过几天再练" };

export function canRetainReviewItem(item) {
  return item.retention_eligible === true && item.assessment_status === "consolidated";
}

function currentSchedule(item, purpose) {
  return item.queued && item.purpose === purpose && item.schedule_active === true
    && item.origin_attempt_id === item.attempt_id && item.schedule_source_version === item.source_version;
}

function initialDate(item) {
  if (item.due_at) return localReviewDateTime(item.due_at);
  try { return localReviewDateTime(quickReviewDate(1)); } catch { return ""; }
}

export function ReviewScheduleControls({ item, queue, intent = "date" }) {
  const [scheduled, setScheduled] = useState(() => initialDate(item));
  const [dirty, setDirty] = useState(false);
  const [dateError, setDateError] = useState("");
  const draftBase = useRef(item);
  const resetRevision = queue.resetDraftRevision[item.key] ?? 0;
  const previousResetRevision = useRef(resetRevision);
  useEffect(() => {
    if (!dirty || previousResetRevision.current !== resetRevision) {
      draftBase.current = item;
      setScheduled(initialDate(item));
      setDirty(false);
      previousResetRevision.current = resetRevision;
    }
  }, [item.due_at, item.version, item.purpose, item.origin_attempt_id, item.schedule_source_version,
    item.attempt_id, item.source_version, item.retention_eligible, item.assessment_status, item.schedule_active, dirty, resetRevision]);
  const pending = queue.pending.includes(item.key);
  const uncertain = Boolean(queue.uncertain[item.key]);
  const retention = intent === "retention";
  const rebinding = retention || intent === "remediation";
  const disabled = pending || uncertain || queue.loading || queue.scopeBlocked || !queue.scopeConfirmed
    || rebinding && (retention ? !canRetainReviewItem(item) : item.assessment_status !== "weak");
  const changedSinceDraft = dirty && (draftBase.current.version !== item.version || draftBase.current.due_at !== item.due_at
    || draftBase.current.purpose !== item.purpose || draftBase.current.origin_attempt_id !== item.origin_attempt_id
    || draftBase.current.schedule_source_version !== item.schedule_source_version
    || rebinding && (draftBase.current.attempt_id !== item.attempt_id || draftBase.current.source_version !== item.source_version
      || draftBase.current.retention_eligible !== item.retention_eligible || draftBase.current.assessment_status !== item.assessment_status
      || draftBase.current.schedule_active !== item.schedule_active));
  const conflict = queue.conflicts[item.key] ?? (changedSinceDraft ? { current: item,
    operation: retention ? "retain" : intent === "remediation" ? "remediate" : "schedule",
    proposedAttemptId: rebinding ? draftBase.current.attempt_id : null,
    proposedSourceVersion: rebinding ? draftBase.current.source_version : null,
    message: "安排已更新，你填写的时间还在。请比较后选择。" } : null);
  const baselineChanged = Boolean(conflict?.proposedAttemptId && conflict.proposedAttemptId !== item.attempt_id
    || conflict?.proposedSourceVersion && conflict.proposedSourceVersion !== item.source_version);
  const save = async (date, base, reapply = false) => {
    const rebind = rebinding && (!currentSchedule(base, intent) || ["retain", "remediate"].includes(conflict?.operation));
    const submit = reapply ? rebind ? retention ? queue.reapplyRetention : queue.reapplyRemediation : queue.reapply
      : rebind ? retention ? queue.retain : queue.remediate : queue.schedule;
    const saved = await submit(reapply ? item : base, date.toISOString());
    if (saved) setDirty(false);
  };
  const saveSchedule = async (reapply = false) => {
    try {
      const date = parseLocalReviewDate(scheduled);
      setDateError("");
      await save(date, dirty ? draftBase.current : item, reapply);
    } catch (failure) { setDateError(failure.message); }
  };
  const quickSchedule = async (days) => {
    try {
      const date = quickReviewDate(days);
      draftBase.current = item;
      setScheduled(localReviewDateTime(date));
      setDirty(true);
      setDateError("");
      await save(date, item);
    } catch (failure) { setDateError(failure.message); }
  };
  const useCurrent = () => {
    if (queue.conflicts[item.key] && queue.useCurrent(item) === false) return;
    const current = conflict?.current ?? item;
    draftBase.current = { ...item, ...current, source_version: item.source_version,
      schedule_source_version: current.schedule_source_version ?? current.source_version ?? item.schedule_source_version };
    setScheduled(initialDate(current));
    setDirty(false);
    setDateError("");
  };
  return <div className="space-y-3 pt-2">
    {rebinding ? <p className="text-xs leading-relaxed text-subtle">{currentSchedule(item, intent) ? "只调整这次练习的时间，原作答和反馈不变。"
      : retention ? "为这次已答完整的题选个时间再练。确认后采用这次作答，原作答不变。" : "根据这次反馈安排巩固练习。确认后采用这次作答，原作答不变。"}</p>
      : item.schedule_active === false ? <p className="text-xs leading-relaxed text-warning">提醒已暂停。这里只改原安排的时间，不恢复提醒，也不更换对应作答。</p> : null}
    <div className="flex flex-wrap gap-2" role="group" aria-label="快捷安排复习时间">
      {[{ days: 1, label: "明天" }, { days: 3, label: "3 天后" }, { days: 7, label: "7 天后" }].map((choice) => <button key={choice.days} type="button"
        className={BUTTON} disabled={disabled || Boolean(conflict)} onClick={() => quickSchedule(choice.days)}>安排到{choice.label} 09:00</button>)}
    </div>
    <div className="flex flex-wrap items-end gap-2">
      <label className="flex min-w-0 flex-col gap-1.5 text-xs text-faint">下次复习时间（本地时区）<input type="datetime-local" value={scheduled} onChange={(event) => {
        if (!dirty) draftBase.current = item;
        setScheduled(event.target.value); setDirty(true); setDateError("");
      }} disabled={disabled} className={`${CONTROL} max-w-full`} /></label>
      <button type="button" className={BUTTON} disabled={disabled || Boolean(conflict)} onClick={() => saveSchedule()}>{pending ? "正在保存…" : rebinding && !currentSchedule(item, intent) ? retention ? "确认安排下次练习" : "确认安排巩固练习" : "保存安排"}</button>
      {item.queued ? <button type="button" className={BUTTON} disabled={disabled || Boolean(conflict)} onClick={() => queue.remove(item)}><Trash2 size={13} />移出队列</button> : null}
    </div>
    <p className="text-xs leading-relaxed text-faint">点击快捷时间会立即保存；使用本机时区 {localReviewTimeZone()}。</p>
    {conflict ? <div role="alert" className="space-y-2 border-l-2 border-line-strong bg-sunken/50 p-3 text-xs leading-relaxed text-body">
      <p>{conflict.message}</p>{conflict.current.id ? <p>已保存：{PURPOSE_LABELS[reviewPurpose(conflict.current)] ?? "练习类型待确认"} · {describeReviewDate(conflict.current.due_at)}</p> : <p>尚未保存复习安排。</p>}
      <p>我填写的时间：{scheduled.replace("T", " ")} · {localReviewTimeZone()}</p>
      <div className="flex flex-wrap gap-2"><button type="button" className={BUTTON} disabled={disabled} onClick={useCurrent}>{conflict.current.id ? "保留已保存的安排" : "放弃本次时间输入"}</button>
        {conflict.operation !== "remove" && conflict.operation !== "undo" ? <button type="button" className={BUTTON} disabled={disabled || baselineChanged} onClick={() => saveSchedule(true)}>{rebinding && (!currentSchedule(item, intent) || ["retain", "remediate"].includes(conflict.operation)) ? "确认采用这次作答和时间" : "确认改为我填写的时间"}</button> : null}</div>
      {baselineChanged ? <p>作答或课程内容已更新，不会自动改用其他作答。{conflict.current.id ? "先保留已保存的安排" : "先放弃本次时间输入"}，再查看新反馈并确认是否重新安排。</p> : null}
    </div> : null}
    {uncertain ? <p role="status" className="text-xs leading-relaxed text-warning">填写的时间已保留；先点「重新读取」确认保存结果。</p> : null}
    {dateError ? <p role="alert" className="text-xs text-warning">{dateError}</p> : null}
  </div>;
}
