import { useId, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, LoaderCircle, MessageSquareText } from "lucide-react";
import { useWorkspaceRuntime } from "../../../runtime/WorkspaceProvider";
import { usePracticeIssues } from "../../model/usePracticeIssues";
import { useWorkspaceNavigationGuard } from "../shared/useWorkspaceNavigationGuard";
import { practiceIssueActions, practiceIssueReasonError } from "../../model/practiceIssues";
import { WorkspaceDisclosure } from "../shared/WorkspaceDisclosure";
import { WorkspaceMarkdownMessage } from "../shared/WorkspaceLazyMarkdownMessage";
import { SavedSourceSnapshotProjection } from "./SavedSourceSnapshotProjection";

const TARGET_LABELS = { question: "题目表达", reference: "参考回答", grading: "评阅意见" };
const STATE_LABELS = { pending: "待核对", confirmed: "本人已确认", dismissed: "本人暂不采纳" };
const ACTION_LABELS = { report: "记录疑问", comment: "补充依据", confirm: "本人确认", dismiss: "本人暂不采纳", reopen: "重新核对" };
const STRICT_ACTION_LABELS = { comment: "添加依据", confirm: "本人已确认", dismiss: "暂不采纳", reopen: "重新核对" };
const CONTROL_CLASS = "min-h-10 w-full rounded-xl border border-line/85 bg-surface px-3 py-2 text-[14px] text-body outline-none transition focus:border-accent/45 focus:ring-2 focus:ring-accent/10 disabled:opacity-50";
const BUTTON_CLASS = "inline-flex min-h-10 items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-[13px] text-subtle transition hover:bg-muted hover:text-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/25 disabled:cursor-not-allowed disabled:opacity-50";

function recordedTime(value) {
  return new Date(value).toLocaleString("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

function CompleteSnapshot({ label, value }) {
  const [open, setOpen] = useState(false);
  return <WorkspaceDisclosure label={label} open={open} onOpenChange={setOpen} className="mt-3">
    {open ? <pre className="max-w-full overflow-x-auto whitespace-pre-wrap break-words rounded-lg border border-line-soft bg-surface p-3 text-[12px] leading-relaxed text-subtle">{JSON.stringify(value, null, 2)}</pre> : null}
  </WorkspaceDisclosure>;
}

function PracticeIssueSnapshot({ issue }) {
  const [open, setOpen] = useState(false);
  const saved = issue.snapshot;
  const result = saved.attempt?.result;
  const reference = result?.reference_answer ?? saved.question.reference_answer;
  const score = typeof result?.score === "number" && Number.isFinite(result.score) ? result.score : null;
  const maximum = typeof result?.max_score === "number" && Number.isFinite(result.max_score) ? result.max_score : null;
  const inconsistentScore = score !== null && (score < 0 || score > saved.question.max_score || maximum !== null && score > maximum)
    || maximum !== null && (maximum !== saved.question.max_score || maximum <= 0);
  return <WorkspaceDisclosure label="查看当时原题、作答与原始成绩" open={open} onOpenChange={setOpen} className="mt-3">
    {open ? <div className="min-w-0 border-l border-line pl-3">
      <p className="text-xs leading-relaxed text-faint">{saved.practice.title} · 来源版本 {saved.practice.source_version} · 快照保留记录时的内容</p>
      <h5 className="mt-3 text-[13px] font-medium text-subtle">保存时的原题</h5>
      <div className="mt-1.5 text-[15px] leading-relaxed text-body"><WorkspaceMarkdownMessage content={saved.question.prompt} /></div>
      {saved.question.options?.length ? <ul className="mt-2 space-y-1 text-[14px] leading-relaxed text-body">{saved.question.options.map((option) => <li key={option.id} className="whitespace-pre-wrap">{option.id}. {option.text}</li>)}</ul> : null}
      {saved.attempt ? <>
        <h5 className="mt-4 text-[13px] font-medium text-subtle">当时提交的原始作答</h5>
        <p className="mt-1.5 whitespace-pre-wrap break-words text-[15px] leading-relaxed text-body">{saved.attempt.answer || "当时未作答"}</p>
        {saved.reference_visible ? <><p className="mt-3 text-[13px] leading-relaxed text-subtle">原始成绩（仅供追溯）：{score === null ? "原评阅未给出分数" : `${score}${maximum === null ? "" : ` / ${maximum}`}`}。核对状态不会替换当前成绩。</p>
          {inconsistentScore ? <p className="mt-2 text-[13px] leading-relaxed text-warning">原始评分字段存在不一致，已原样保留供核对；不会作为当前成绩。</p> : null}</> : <p className="mt-3 text-xs leading-relaxed text-faint">记录时本题尚无已显示的完整评阅，快照只保留题面和原作答。</p>}
      </> : <p className="mt-3 text-xs leading-relaxed text-faint">记录时本题尚未提交作答，只保留公开题面。</p>}
      {saved.reference_visible && reference ? <div className="mt-4"><h5 className="text-[13px] font-medium text-subtle">当时的参考回答</h5><div className="mt-1.5 text-[15px] leading-relaxed text-body"><WorkspaceMarkdownMessage content={reference} /></div></div> : null}
      <CompleteSnapshot label="完整原题快照" value={saved.question} />
      {saved.reference_visible && result ? <CompleteSnapshot label="完整原始批改记录（不作为当前成绩）" value={result} /> : null}
      {saved.reference_visible && saved.source_snapshot ? (
        <SavedSourceSnapshotProjection
          label="完整来源快照"
          sourceSnapshot={saved.source_snapshot}
          referenceVisible={saved.reference_visible}
          practiceTitle={saved.practice.title}
        />
      ) : null}
    </div> : null}
  </WorkspaceDisclosure>;
}

function PracticeIssueDetail({ issue }) {
  return <div className="min-w-0">
    <div className="flex flex-wrap items-baseline justify-between gap-2"><h5 className="text-[14px] font-medium text-strong">{TARGET_LABELS[issue.target]} · {STATE_LABELS[issue.state]}</h5><span className="text-xs tabular-nums text-faint">记录版本 {issue.version}</span></div>
    <p className="mt-2 text-xs text-faint">初始疑问 · {recordedTime(issue.created_at)}</p>
    <p className="mt-1.5 whitespace-pre-wrap break-words text-[15px] leading-relaxed text-body">{issue.reason}</p>
    <PracticeIssueSnapshot key={issue.id} issue={issue} />
    <WorkspaceDisclosure label={`查看完整核对历史 · ${issue.events.length} 条`} className="mt-3">
      <ol className="space-y-3 border-l border-line pl-3">{issue.events.map((event) => <li key={event.id} className="min-w-0">
        <p className="text-xs leading-relaxed text-faint">{ACTION_LABELS[event.action]} · {STATE_LABELS[event.state]} · {recordedTime(event.created_at)}</p>
        <p className="mt-1 whitespace-pre-wrap break-words text-[14px] leading-relaxed text-body">{event.reason}</p>
      </li>)}</ol>
    </WorkspaceDisclosure>
  </div>;
}

export function PracticeIssuePanel(props) {
  const { api, host, readerPreferences } = useWorkspaceRuntime();
  if (!["loadPracticeIssues", "loadPracticeIssue", "createPracticeIssue", "appendPracticeIssueEvent", "lookupPracticeIssueRequest"]
    .every((method) => typeof api?.[method] === "function")) return null;
  return props.controller ? <AvailablePracticeIssuePanel {...props} issues={props.controller} />
    : <ManagedPracticeIssuePanel {...props} api={api} storage={host?.storage} owner={readerPreferences?.scope} />;
}

function ManagedPracticeIssuePanel({ api, storage, owner, seriesId, videoId, practiceSet, question, index = 0, attempt = null, onOpenPracticeIssueEntry, onCheckpoint, ...entry }) {
  const issues = usePracticeIssues({ api, storage, owner, seriesId, videoId, practiceSet, question, attempt, ...entry });
  return <AvailablePracticeIssuePanel issues={issues} index={index} onOpenPracticeIssueEntry={onOpenPracticeIssueEntry} onCheckpoint={onCheckpoint} />;
}

function AvailablePracticeIssuePanel({ issues, index = 0, onOpenPracticeIssueEntry, onCheckpoint }) {
  const panelId = useId();
  const triggerRef = useRef(null);
  const guardProps = useWorkspaceNavigationGuard(issues.draftDirty, { pending: issues.navigationPending });
  useLayoutEffect(() => {
    onCheckpoint?.(issues);
    return () => onCheckpoint?.(null, issues.binding);
  }, [issues, onCheckpoint]);
  if (!issues.supported) return null;
  const pending = issues.pending;
  const busy = issues.saving || issues.checking;
  const blocked = busy || Boolean(pending) || Boolean(issues.foreignPending) || issues.scopeBlocked || issues.mutationsBlocked;
  const selected = issues.selected;
  const actionLabels = issues.strictEntry ? STRICT_ACTION_LABELS : ACTION_LABELS;
  const action = selected ? issues.draft.action : "create";
  const actions = selected ? practiceIssueActions(selected.state) : [];
  const actionValid = selected ? actions.includes(action) : issues.targets.includes(issues.draft.target);
  return <section {...guardProps} aria-label={`第 ${index + 1} 题本人核对记录`} className="practice-issue-panel mt-3 min-w-0" onKeyDown={(event) => {
    if (event.key !== "Escape" || !issues.opened) return;
    event.preventDefault();
    event.stopPropagation();
    issues.setOpened(false);
    triggerRef.current?.focus();
  }}>
    <button ref={triggerRef} type="button" aria-label={`有疑问 · 第 ${index + 1} 题`} aria-expanded={issues.opened} aria-controls={panelId}
      onClick={() => issues.setOpened(!issues.opened)} disabled={issues.scopeBlocked}
      className="inline-flex min-h-10 items-center gap-1.5 rounded-lg px-1.5 py-2 text-[12px] text-faint transition hover:bg-sunken hover:text-body focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/25 disabled:opacity-50">
      <MessageSquareText size={13} aria-hidden="true" /><span>有疑问</span><ChevronDown size={12} aria-hidden="true" className={issues.opened ? "rotate-180 transition-transform" : "transition-transform"} />
    </button>
    {issues.scopeBlocked ? <p role="status" className="mt-1 text-xs leading-relaxed text-faint">{issues.error}</p> : null}
    <div id={panelId} hidden={!issues.opened}>
      {issues.opened ? <div className="mt-1 rounded-xl border border-line/75 bg-sunken/45 p-4 @[600px]:p-5">
        <h4 style={{ fontFamily: "var(--font-editorial)" }} className="text-[17px] font-semibold text-strong">本人核对记录</h4>
        <p className="mt-1.5 text-xs leading-relaxed text-faint">仅你自己可见。保存和查看不调用 AI，不自动改成绩或复习资格；核对状态只记录你的判断。</p>
        {!issues.confirmed ? <p role="status" className="mt-3 text-[13px] leading-relaxed text-subtle">请先确认当前账号、题目和保存作答的关联，再打开核对记录。</p> : <>
          {issues.storageError ? <p role="alert" className="mt-3 text-[13px] leading-relaxed text-warning">{issues.storageError}</p> : null}
          {issues.error ? <p role="alert" className="mt-3 text-[13px] leading-relaxed text-warning">{issues.error}</p> : null}
          {issues.notice ? <p role="status" className="mt-3 text-[13px] leading-relaxed text-subtle">{issues.notice}</p> : null}
          {issues.foreignPending ? <section className="mt-4 border-l-2 border-line-strong pl-3" aria-label="这道题的另一笔原提交">
            <p className="text-[13px] leading-relaxed text-body">{issues.foreignPending.operation === "create" ? "这次原提交是尚待确认的新疑问。先只读检查它，确认对应记录后再打开。" : "这次原提交属于同题的另一条核对记录，不会转交给当前记录。"}</p>
            <p className="mt-2 break-all text-xs text-faint">原提交标识：{issues.foreignPending.request_id}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <button type="button" onClick={() => void issues.checkForeignPending()} disabled={busy} className={BUTTON_CLASS}>检查这次原提交（只读）</button>
              {issues.foreignEntry && onOpenPracticeIssueEntry ? <button type="button" onClick={() => onOpenPracticeIssueEntry(issues.foreignEntry)} disabled={busy} className={BUTTON_CLASS}>打开原提交对应的核对记录</button>
                : issues.foreignEntry ? <p className="text-xs leading-relaxed text-faint">可回到练习疑问，打开记录 {issues.foreignEntry.issueId} 继续处理原提交。</p> : null}
            </div>
          </section> : null}
          {pending ? <div className="mt-4 border-l-2 border-line-strong pl-3">
            <p className="text-[13px] leading-relaxed text-body">{pending.phase === "rejected" ? "原提交已被拒绝，理由仍保留。" : "有一次提交尚待核对，原理由和提交标识已保留。"}</p>
            <WorkspaceDisclosure label="查看这次原提交" className="mt-1"><p className="whitespace-pre-wrap break-words text-[14px] leading-relaxed text-body">{pending.payload.reason}</p><p className="mt-2 break-all text-xs text-faint">原提交标识：{pending.request_id}</p></WorkspaceDisclosure>
            <div className="mt-2 flex flex-wrap gap-1.5"><button type="button" onClick={() => void issues.checkPending()} disabled={busy} className={BUTTON_CLASS}>{issues.checking ? <LoaderCircle size={13} className="animate-spin" /> : null}检查原提交</button>
              {pending.phase === "rejected" ? <button type="button" onClick={issues.continueEditing} disabled={busy} className={`${BUTTON_CLASS} border border-line/85 bg-surface font-medium text-strong`}>保留理由并继续编辑</button>
                : <button type="button" onClick={() => void issues.retryPending()} disabled={busy} className={`${BUTTON_CLASS} border border-line/85 bg-surface font-medium text-strong`}>{issues.saving ? <LoaderCircle size={13} className="animate-spin" /> : null}用原提交再试</button>}
            </div>
          </div> : null}
          {issues.conflict ? <WorkspaceDisclosure label="查看另一窗口保存的最新记录" className="mt-4"><PracticeIssueDetail issue={issues.conflict} /></WorkspaceDisclosure> : null}
          {!issues.strictEntry ? <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-line-soft pt-3"><p className="text-xs text-faint">这道题的核对记录 · {issues.total}</p><button type="button" onClick={() => void issues.refresh()} disabled={busy || issues.loading} className={BUTTON_CLASS}>重新读取记录</button></div> : null}
          {issues.loading ? <p role="status" className="mt-1 text-xs text-faint">正在读取这道题的记录…</p> : null}
          {issues.items.length ? <ul className="mt-1 divide-y divide-line-soft">{issues.items.map((item, itemIndex) => <li key={item.id}><button type="button" onClick={() => void issues.inspect(item.id)} disabled={busy}
            aria-label={`查看核对记录 ${itemIndex + 1} · ${TARGET_LABELS[item.target]} · ${STATE_LABELS[item.state]}`}
            className={`${BUTTON_CLASS} w-full justify-between px-1 text-left`}><span>{TARGET_LABELS[item.target]} · {STATE_LABELS[item.state]}</span><span className="text-xs tabular-nums text-faint">{recordedTime(item.updated_at)}</span></button></li>)}</ul>
            : !issues.strictEntry && !issues.loading && !issues.error ? <p className="mt-2 text-xs leading-relaxed text-faint">这道题尚无核对记录，可以写下具体疑问。</p> : null}
          {issues.hasMore ? <button type="button" onClick={() => void issues.refresh(true)} disabled={busy || issues.loading} className={`${BUTTON_CLASS} mt-1`}>继续读取这道题的记录</button> : null}
          {issues.mode === "detail" ? <div className="mt-4 border-t border-line-soft pt-4">
            {!issues.strictEntry ? <button type="button" onClick={issues.startNew} disabled={busy} className={`${BUTTON_CLASS} mb-2 px-0`}>记一条新的疑问</button> : null}
            {issues.detailLoading ? <p role="status" className="text-xs text-faint">正在读取完整核对记录…</p> : selected ? <PracticeIssueDetail issue={selected} /> : issues.selectedId ? <button type="button" onClick={() => void issues.inspect(issues.selectedId)} className={BUTTON_CLASS}>重新读取这条记录</button> : null}
          </div> : null}
          {issues.strictEntry && selected && !issues.editing ? <div className="mt-4 flex flex-wrap gap-2 border-t border-line-soft pt-3" aria-label="继续本人核对">
            {actions.map((value) => <button key={value} type="button" onClick={() => issues.beginEdit(value)} disabled={busy || issues.scopeBlocked} className={BUTTON_CLASS}>{actionLabels[value]}</button>)}
          </div> : null}
          {issues.editing && (issues.mode === "new" || selected) ? <form className="mt-4 border-t border-line-soft pt-4" onSubmit={(event) => { event.preventDefault(); void issues.submit(); }}>
            {selected ? <label className="block text-[13px] text-subtle">这次核对操作<select aria-label={`第 ${index + 1} 题的核对操作`} value={actionValid ? action : ""} disabled={blocked} onChange={(event) => issues.editDraft({ action: event.target.value })} className={`${CONTROL_CLASS} mt-1.5`}>{!actionValid ? <option value="">请按当前记录重新选择操作</option> : null}{actions.map((value) => <option key={value} value={value}>{actionLabels[value]}</option>)}</select></label>
              : <label className="block text-[13px] text-subtle">疑问针对什么<select aria-label={`第 ${index + 1} 题的疑问对象`} value={actionValid ? issues.draft.target : ""} disabled={blocked} onChange={(event) => issues.editDraft({ target: event.target.value })} className={`${CONTROL_CLASS} mt-1.5`}>{!actionValid ? <option value="">请重新选择当前可核对的对象</option> : null}{issues.targets.map((value) => <option key={value} value={value}>{TARGET_LABELS[value]}</option>)}</select></label>}
            {issues.targets.length === 1 && !selected ? <p className="mt-1.5 text-xs leading-relaxed text-faint">本题尚无已显示的完整评阅，目前可以记录题目表达的疑问。</p> : null}
            <label className="mt-3 block text-[13px] text-subtle">{selected ? "这次核对的理由与依据" : "疑问与依据"}<textarea aria-label={`第 ${index + 1} 题的核对理由`} rows={4} value={issues.draft.reason} disabled={blocked}
              placeholder="例如：题目没有说明适用条件，我在原文中找到了一种不同的情况。" onChange={(event) => issues.editDraft({ reason: event.target.value })} className={`${CONTROL_CLASS} mt-1.5 resize-y leading-relaxed`} /></label>
            <div className="mt-2 flex flex-wrap items-center justify-between gap-2"><p className="text-xs tabular-nums text-faint">{Array.from(issues.draft.reason.trim()).length} / 6000 字 · 草稿保留在当前浏览器</p>
              {issues.draftDirty && !pending ? <button type="button" onClick={issues.saveDraft} disabled={busy} className={BUTTON_CLASS}>重试保存理由草稿</button> : null}
              {!pending ? <button type="submit" disabled={blocked || !actionValid || Boolean(practiceIssueReasonError(issues.draft.reason))} className={`${BUTTON_CLASS} border border-line/85 bg-surface font-medium text-strong`}>{issues.saving ? <LoaderCircle size={13} className="animate-spin" /> : null}{selected ? `保存${actionLabels[action] ?? "核对意见"}` : "保存本人核对记录"}</button> : null}
            </div>
          </form> : null}
        </>}
      </div> : null}
    </div>
  </section>;
}
