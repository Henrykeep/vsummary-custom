import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ArrowLeft, ArrowRight, CalendarDays, MessageSquareText, RefreshCw, SlidersHorizontal, X } from "lucide-react";
import { usePracticeIssueInbox } from "../../model/usePracticeIssueInbox";
import { PRACTICE_ISSUE_STATE_LABELS, PRACTICE_ISSUE_TARGET_LABELS, practiceIssueLocalDateRange,
  practiceIssueNavigation } from "../../model/practiceIssueInbox";
import { getPracticeQuestionTypeLabel } from "../../model/practiceQuestionTypes";
import { WorkspaceDialog } from "../shared/WorkspaceDialog";
import { WorkspaceFeatureGuide } from "../shared/WorkspaceFeatureGuide";
import "./workspacePracticeIssueInbox.css";

const PRACTICE_ISSUE_GUIDE_STEPS = [
  { title: "打开一节课的练习", description: "进入课节，点击底部的「练习」（学习检验）。" },
  { title: "在题目下点击“有疑问”", description: "题目表达、参考回答或评阅意见不清楚时，从对应题目发起。" },
  { title: "写下并保存问题", description: "选择疑问对象，写明需要核对的内容，再保存记录。" },
  { title: "回到原题核对", description: "在这里点击记录，回到当时的题目、作答与依据；核对后更新状态。" },
];

function savedTime(value) {
  return new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hour12: false }).format(new Date(value));
}

function dateLabel(value) {
  const date = new Date(value);
  const pad = number => String(number).padStart(2, "0");
  return `${String(date.getFullYear()).padStart(4, "0")}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function initialDateInputs(session) {
  if (session?.dateInputs) return session.dateInputs;
  const start = session?.filters?.created_from;
  const finish = session?.filters?.created_to;
  if (!start || !finish) return { start: "", end: "" };
  const lastIncluded = new Date(finish);
  lastIncluded.setDate(lastIncluded.getDate() - 1);
  return { start: dateLabel(start), end: dateLabel(lastIncluded) };
}

export function WorkspacePracticeIssueInbox({ open, api, owner, storage = null, library, onClose, onOpenIssue,
  onStartPractice, startPracticeLabel = "去课程做一次练习", initialSession = null, returnFocusRef = null }) {
  const inbox = usePracticeIssueInbox({ api, owner, storage, open, initialSession });
  const id = useId();
  const listRef = useRef(null);
  const currentView = useRef(inbox.viewIdentity);
  currentView.current = inbox.viewIdentity;
  const [dateState, setDateState] = useState(() => ({ binding: inbox.binding, inputs: initialDateInputs(initialSession),
    expanded: Boolean(initialSession?.filters?.created_from || initialSession?.filters?.created_to), error: "" }));
  const [filterState, setFilterState] = useState(() => ({ binding: inbox.binding,
    expanded: Boolean(initialSession?.filters?.target || initialSession?.filters?.created_from || initialSession?.filters?.created_to) }));
  const [navigation, setNavigation] = useState({ identity: inbox.viewIdentity, issueId: null, error: "" });
  const date = dateState.binding === inbox.binding ? dateState : { inputs: { start: "", end: "" }, expanded: false, error: "" };
  const currentNavigation = navigation.identity === inbox.viewIdentity ? navigation : { issueId: null, error: "" };
  const focusRestored = useRef(null);
  const courses = library?.series ?? [];
  const appliedDates = initialDateInputs({ filters: inbox.filters });
  const disabled = !inbox.confirmed || !inbox.supported;
  const filtered = inbox.filters.state !== "pending" || Boolean(inbox.filters.series_id || inbox.filters.target || inbox.filters.created_from || inbox.filters.created_to);
  const expandedFilters = filterState.binding === inbox.binding && filterState.expanded;
  const extraFilterCount = Number(Boolean(inbox.filters.target)) + Number(Boolean(inbox.filters.created_from || inbox.filters.created_to));
  const navigationPending = Boolean(currentNavigation.issueId || currentNavigation.startingPractice);
  const appliedFilters = [
    inbox.filters.state !== "pending" ? `状态：${PRACTICE_ISSUE_STATE_LABELS[inbox.filters.state]}` : null,
    inbox.filters.series_id ? `课程：${courses.find(course => course.id === inbox.filters.series_id)?.title || "原筛选课程"}` : null,
    inbox.filters.target ? `疑问对象：${PRACTICE_ISSUE_TARGET_LABELS[inbox.filters.target]}` : null,
    inbox.filters.created_from || inbox.filters.created_to ? `保存日期：${appliedDates.start} — ${appliedDates.end}` : null,
  ].filter(Boolean);

  useEffect(() => {
    currentView.current = inbox.viewIdentity;
    setNavigation({ identity: inbox.viewIdentity, issueId: null, error: "" });
    return () => { if (currentView.current === inbox.viewIdentity) currentView.current = null; };
  }, [inbox.viewIdentity]);

  useLayoutEffect(() => {
    if (!initialSession?.focusId || inbox.status !== "success" || focusRestored.current === inbox.binding) return;
    const row = [...(listRef.current?.querySelectorAll("[data-practice-issue-id]") ?? [])]
      .find(element => element.dataset.practiceIssueId === initialSession.focusId);
    if (row) {
      row.focus({ preventScroll: true });
      row.scrollIntoView?.({ block: "nearest" });
    }
    focusRestored.current = inbox.binding;
  }, [initialSession?.focusId, inbox.status, inbox.binding]);

  function changeFilters(change) {
    setNavigation({ identity: inbox.viewIdentity, issueId: null, error: "" });
    try { inbox.setFilters({ ...inbox.filters, ...change }); }
    catch (failure) { setNavigation({ identity: inbox.viewIdentity, issueId: null, error: failure.message }); }
  }

  function applyDates(event) {
    event.preventDefault();
    try {
      const range = practiceIssueLocalDateRange(date.inputs.start, date.inputs.end);
      inbox.setFilters({ ...inbox.filters, ...range });
      setDateState({ binding: inbox.binding, inputs: date.inputs, expanded: false, error: "" });
    } catch (failure) {
      setDateState({ binding: inbox.binding, inputs: date.inputs, expanded: true, error: failure.message });
    }
  }

  function clearFilters() {
    inbox.setFilters({ state: "pending" });
    setDateState({ binding: inbox.binding, inputs: { start: "", end: "" }, expanded: false, error: "" });
    setFilterState({ binding: inbox.binding, expanded: false });
  }

  async function startPractice() {
    const identity = inbox.viewIdentity;
    if (!onStartPractice || !open || disabled || navigationPending || currentView.current !== identity) return;
    setNavigation({ identity, issueId: null, startingPractice: true, error: "" });
    try {
      await onStartPractice();
    } catch (failure) {
      if (currentView.current === identity) setNavigation({ identity, issueId: null, error: failure.message || "练习暂时无法打开，请稍后重试。" });
    } finally {
      if (currentView.current === identity) setNavigation(previous => previous.identity === identity ? { ...previous, startingPractice: false } : previous);
    }
  }

  function renderGuide(defaultOpen = false) {
    return <WorkspaceFeatureGuide title="怎样记录和跟进一个疑问？" description="疑问只由你主动记录，不会自动改分。"
      steps={PRACTICE_ISSUE_GUIDE_STEPS} defaultOpen={defaultOpen}
      actionLabel={startPracticeLabel} onAction={onStartPractice ? startPractice : undefined} disabled={disabled || navigationPending} />;
  }

  async function openIssue(item) {
    const binding = inbox.binding;
    const identity = inbox.viewIdentity;
    if (!onOpenIssue || navigationPending || currentView.current !== identity || !binding.scope) return;
    setNavigation({ identity, issueId: item.id, error: "" });
    try {
      const target = practiceIssueNavigation(item, binding.scope);
      await onOpenIssue(target, { ...inbox.getSession(), focusId: item.id, dateInputs: date.inputs },
        { isCurrent: () => currentView.current === identity });
    } catch (failure) {
      if (currentView.current === identity) setNavigation({ identity, issueId: null, error: failure.message || "原题暂时无法打开，请重新读取清单。" });
    } finally {
      if (currentView.current === identity) setNavigation(previous => previous.identity === identity ? { ...previous, issueId: null } : previous);
    }
  }

  return <WorkspaceDialog open={open} title="练习疑问" description="对题目或评分有疑问？在这里跟进。记录与核对状态不会自动改分。" onClose={onClose}
    returnFocusRef={returnFocusRef} focusFirstField={false} className="practice-inbox-dialog" header={
      <div className="practice-inbox-heading"><span className="practice-inbox-eyebrow">练习疑问</span>
        <h2>对题目或评分有疑问？在这里跟进</h2>
        <p>保存问题，再回到原题、作答和依据核对。记录与核对状态不会自动改分。</p>
      </div>
    } bodyClassName="practice-inbox-body">
    <section aria-label="练习疑问内容" className="practice-inbox" ref={listRef}>
      {inbox.status === "success" && inbox.items.length > 0 ? <div className="practice-inbox-guide">{renderGuide()}</div> : null}
      <div className="practice-inbox-toolbar">
        <div role="group" aria-label="核对状态筛选" className="practice-inbox-states">
          {Object.entries(PRACTICE_ISSUE_STATE_LABELS).map(([value, label]) => <button key={value} type="button" aria-pressed={inbox.filters.state === value}
            disabled={disabled} onClick={() => changeFilters({ state: value })}>{label}</button>)}
        </div>
        <button type="button" className="practice-inbox-icon-action" aria-label="重新读取练习疑问" title="从第一页重新读取" disabled={disabled || inbox.loading}
          onClick={inbox.reload}><RefreshCw size={15} strokeWidth={1.65} aria-hidden="true" /></button>
      </div>
      <div className="practice-inbox-filters">
        <div className="practice-inbox-field">
          <label htmlFor={`${id}-course`}>课程</label>
          <select id={`${id}-course`} value={inbox.filters.series_id ?? ""} disabled={disabled}
            onChange={event => changeFilters({ series_id: event.target.value })}>
            <option value="">全部课程</option>
            {inbox.filters.series_id && !courses.some(course => course.id === inbox.filters.series_id) ? <option value={inbox.filters.series_id}>原筛选课程（暂不在课程库）</option> : null}
            {courses.map(course => <option key={course.id} value={course.id}>{course.title || "未命名课程"}</option>)}
          </select>
        </div>
        <button type="button" className="practice-inbox-filter-trigger" aria-expanded={expandedFilters} aria-controls={`${id}-filters`} disabled={disabled}
          onClick={() => setFilterState({ binding: inbox.binding, expanded: !expandedFilters })}>
          <SlidersHorizontal size={14} strokeWidth={1.65} aria-hidden="true" />更多筛选{extraFilterCount ? <span aria-label={`已应用 ${extraFilterCount} 项更多筛选`}>{extraFilterCount}</span> : null}
        </button>
      </div>
      {expandedFilters ? <div id={`${id}-filters`} className="practice-inbox-more-filters">
        <div className="practice-inbox-field">
          <label htmlFor={`${id}-target`}>疑问对象</label>
          <select id={`${id}-target`} value={inbox.filters.target ?? ""} disabled={disabled}
            onChange={event => changeFilters({ target: event.target.value })}>
            <option value="">全部对象</option>{Object.entries(PRACTICE_ISSUE_TARGET_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
        </div>
        <button type="button" className="practice-inbox-date-trigger" aria-expanded={date.expanded} aria-controls={`${id}-dates`} disabled={disabled}
          onClick={() => setDateState({ binding: inbox.binding, inputs: date.inputs, expanded: !date.expanded, error: "" })}>
          <CalendarDays size={14} strokeWidth={1.65} aria-hidden="true" />{inbox.filters.created_from ? `${appliedDates.start} — ${appliedDates.end}` : "保存日期"}
        </button>
      </div> : null}
      {filtered ? <div className="practice-inbox-applied-filters"><ul aria-label="已应用筛选">{appliedFilters.map(label => <li key={label}>{label}</li>)}</ul>
        <button type="button" className="practice-inbox-reset" disabled={disabled} onClick={clearFilters}>清空筛选</button></div> : null}
      {expandedFilters && date.expanded ? <form id={`${id}-dates`} aria-label="核对保存日期筛选" className="practice-inbox-date-form" onSubmit={applyDates}>
        <label htmlFor={`${id}-start`}>开始日期<input id={`${id}-start`} type="date" value={date.inputs.start} disabled={disabled}
          onChange={event => setDateState({ binding: inbox.binding, inputs: { ...date.inputs, start: event.target.value }, expanded: true, error: "" })} /></label>
        <label htmlFor={`${id}-end`}>结束日期<input id={`${id}-end`} type="date" value={date.inputs.end} disabled={disabled}
          onChange={event => setDateState({ binding: inbox.binding, inputs: { ...date.inputs, end: event.target.value }, expanded: true, error: "" })} /></label>
        <button type="submit" disabled={disabled}>应用日期</button>
        <button type="button" aria-label="取消日期筛选编辑" onClick={() => setDateState({ binding: inbox.binding, inputs: date.inputs, expanded: false, error: "" })}><X size={14} aria-hidden="true" /></button>
        <p>按系统本地日期，包含结束日期当天；只用于筛选保存时间。</p>
        {date.error ? <p role="alert" className="practice-inbox-error">{date.error}</p> : null}
      </form> : null}
      {!inbox.confirmed ? <div className="practice-inbox-empty" role="status"><MessageSquareText size={22} strokeWidth={1.3} aria-hidden="true" />
        <h3>先确认当前账号</h3><p>本人核对记录是私有资料，身份未确认时不会读取或展示旧记录。</p></div>
        : !inbox.supported ? <div className="practice-inbox-empty" role="status"><h3>当前服务还没有提供清单</h3><p>请确认前后端已更新；已有单题核对记录仍保留。</p></div>
        : inbox.loading ? <div className="practice-inbox-loading" role="status" aria-label="正在读取练习疑问">
          {[1, 2, 3].map(index => <div key={index}><span /><span /><span /></div>)}<p>正在读取本人记录…</p>
        </div> : inbox.error ? <div className="practice-inbox-empty"><h3>{inbox.cursorInvalid ? "这次分页位置已失效" : "暂时没能读取清单"}</h3>
          <p role="alert">{inbox.error}</p><button type="button" onClick={inbox.cursorInvalid ? inbox.reload : inbox.refresh}>
            {inbox.cursorInvalid ? "从第一页重新加载" : "重试读取"}</button></div>
        : !inbox.items.length ? <div className={`practice-inbox-empty${!filtered && inbox.page === 1 ? " practice-inbox-empty-onboarding" : ""}`}><div role="status"><MessageSquareText size={24} strokeWidth={1.25} aria-hidden="true" />
          <h3>{filtered || inbox.page > 1 ? "这里暂时没有匹配的记录" : "还没有待核对的疑问"}</h3>
          <p>{filtered || inbox.page > 1 ? "可以清空筛选或返回上一页，查看其他记录。" : "遇到不清楚的题目或评分时，记下问题，再回来核对。"}</p></div>
          {!filtered && inbox.page === 1 ? <div className="practice-inbox-empty-guide">{renderGuide(true)}</div> : null}</div>
        : <ol className="practice-inbox-list" aria-label="练习疑问记录列表">{inbox.items.map(item => {
          const unavailable = item.navigation_status === "unavailable";
          return <li key={item.id}>
          <button type="button" className="practice-inbox-row" data-practice-issue-id={item.id} onClick={() => void openIssue(item)} disabled={!onOpenIssue || navigationPending || unavailable}
            aria-label={unavailable ? `原题暂不可访问的核对记录：${PRACTICE_ISSUE_TARGET_LABELS[item.target]}` : `查看第 ${item.question_number} 题核对记录：${item.video_title || "未命名课节"}`}>
            <div className="practice-inbox-row-top"><span className="practice-inbox-state" data-state={item.state}>{PRACTICE_ISSUE_STATE_LABELS[item.state]}</span>
              <span className="practice-inbox-row-position">{unavailable ? `原题不可访问 · ${PRACTICE_ISSUE_TARGET_LABELS[item.target]}` : `第 ${item.question_number} 题 · ${getPracticeQuestionTypeLabel({ type: item.question_type })} · ${PRACTICE_ISSUE_TARGET_LABELS[item.target]}`}</span>
              <time dateTime={item.created_at}>{savedTime(item.created_at)}</time></div>
            <h3>{unavailable ? "原题、作答或关联版本已不可访问" : item.question_excerpt}</h3>
            <p className="practice-inbox-location">{unavailable
              ? `来源版本 v${item.source_version} · 仅保留原记录编号与理由`
              : <>{item.series_title || "未命名课程"}<span aria-hidden="true"> / </span>{item.video_title || "未命名课节"}
              <span aria-hidden="true"> / </span>{item.practice_title || "原练习"}</>}
            </p>
            <p className="practice-inbox-reason"><span>我的疑问</span>{item.reason}</p>
            <span className="practice-inbox-open">{unavailable ? "原题暂不可跳转" : currentNavigation.issueId === item.id ? "正在确认原记录…" : "回到原题与依据"}{unavailable ? null : <ArrowRight size={14} strokeWidth={1.65} aria-hidden="true" />}</span>
          </button>
        </li>;
        })}</ol>}
      {currentNavigation.error ? <p role="alert" className="practice-inbox-error">{currentNavigation.error}</p> : null}
      {inbox.confirmed && inbox.supported && !inbox.error ? <footer className="practice-inbox-footer">
        <p>第 {inbox.page} 页{!inbox.loading ? ` · 本页 ${inbox.items.length} 条` : ""}<span>保存时间由新到旧；状态以重新读取的结果为准。</span></p>
        <nav aria-label="核对清单分页"><button type="button" onClick={inbox.previousPage} disabled={inbox.page <= 1 || inbox.loading}><ArrowLeft size={13} aria-hidden="true" />上一页</button>
          <button type="button" onClick={inbox.nextPage} disabled={!inbox.hasMore || inbox.loading}>下一页<ArrowRight size={13} aria-hidden="true" /></button></nav>
      </footer> : null}
    </section>
  </WorkspaceDialog>;
}
