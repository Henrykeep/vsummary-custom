import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  BookOpen,
  CalendarDays,
  ChevronDown,
  ChevronUp,
  ClipboardCheck,
  Clock,
  FileSearch,
  RefreshCw,
  SlidersHorizontal,
  X,
} from "lucide-react";
import { useLearningEvidenceTimeline } from "../../model/useLearningEvidenceTimeline";
import {
  LEARNING_EVIDENCE_ASSESSMENT_LABELS,
  LEARNING_EVIDENCE_ISSUE_TARGET_LABELS,
  LEARNING_EVIDENCE_SOURCE_STATUS_LABELS,
  LEARNING_EVIDENCE_STATE_LABELS,
  LEARNING_EVIDENCE_STATE_META,
  groupLearningEvidenceByCourse,
  learningEvidenceAnchorNavigation,
  learningEvidenceAttemptNavigation,
  learningEvidenceIssueNavigation,
  learningEvidenceLocalDateRange,
  learningEvidenceReadNavigation,
} from "../../model/learningEvidenceTimeline";
import { getPracticeQuestionTypeLabel } from "../../model/practiceQuestionTypes";
import { WorkspaceDialog } from "../shared/WorkspaceDialog";
import "./workspaceLearningEvidence.css";

const RELIABLE_AND_READ_STATES = ["read", "explained_once", "applied_in_new_scenario", "retained_next_day"];

function formatSavedTime(value) {
  if (!value) return "";
  return new Intl.DateTimeFormat("zh-CN", {
    year: "numeric",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(new Date(value));
}

function formatSeconds(seconds) {
  if (typeof seconds !== "number" || !Number.isFinite(seconds) || seconds < 0) return "";
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const pad = (n) => String(n).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(secs)}` : `${pad(minutes)}:${pad(secs)}`;
}

function formatDateInput(value) {
  const date = new Date(value);
  const pad = (n) => String(n).padStart(2, "0");
  return `${String(date.getFullYear()).padStart(4, "0")}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

function initialDateInputs(session) {
  if (session?.dateInputs) return session.dateInputs;
  const start = session?.filters?.created_from;
  const finish = session?.filters?.created_to;
  if (!start || !finish) return { start: "", end: "" };
  const lastIncluded = new Date(finish);
  lastIncluded.setDate(lastIncluded.getDate() - 1);
  return { start: formatDateInput(start), end: formatDateInput(lastIncluded) };
}

function formatVersionDiffSummary(diff, direction) {
  if (!diff) return "";
  const parts = [`来源版本 v${diff.source_version.from} → v${diff.source_version.to}`];
  if (diff.added_anchors.length) parts.push(`新增 ${diff.added_anchors.length} 处锚点`);
  if (diff.removed_anchors.length) parts.push(`移除 ${diff.removed_anchors.length} 处锚点`);
  if (diff.changed_anchors.length) parts.push(`引文变更 ${diff.changed_anchors.length} 处`);
  const prefix = direction === "successor" ? "已有新版本目标" : "较上一版本变化";
  return `${prefix}（${parts.join(" · ")}）`;
}

function formatSameAnchorTargets(targets) {
  const shown = targets.slice(0, 3);
  const remaining = targets.length > shown.length ? `（另有 ${targets.length - shown.length} 个未展开）` : "";
  return `同一来源片段上还有 ${targets.length} 个目标：${shown.map((target) => target.objective_excerpt).join("；")}${remaining}。目标不同，不判断是否同义。`;
}

function shortTargetCode(targetId) {
  if (typeof targetId !== "string") return "";
  return targetId.length > 16 ? `${targetId.slice(0, 14)}…` : targetId;
}

export function WorkspaceLearningEvidenceTimeline({
  open,
  api,
  owner,
  library,
  onClose,
  onOpenEvidence,
  onStartPractice,
  startPracticeLabel = "去课程做一次练习",
  initialSession = null,
  returnFocusRef = null,
  pageSize = 20,
}) {
  const timeline = useLearningEvidenceTimeline({ api, owner, open, initialSession, pageSize });
  const id = useId();
  const listRef = useRef(null);
  const currentView = useRef(timeline.viewIdentity);
  currentView.current = timeline.viewIdentity;

  const [dateState, setDateState] = useState(() => ({
    binding: timeline.binding,
    inputs: initialDateInputs(initialSession),
    expanded: Boolean(initialSession?.filters?.created_from || initialSession?.filters?.created_to),
    error: "",
  }));
  const [filterState, setFilterState] = useState(() => ({
    binding: timeline.binding,
    expanded: Boolean(initialSession?.filters?.created_from || initialSession?.filters?.created_to),
  }));
  const [expandedPanels, setExpandedPanels] = useState({});
  const [navigation, setNavigation] = useState({
    identity: timeline.viewIdentity,
    busyKey: null,
    startingPractice: false,
    error: "",
  });

  const date = dateState.binding === timeline.binding
    ? dateState
    : { inputs: { start: "", end: "" }, expanded: false, error: "" };
  const currentNavigation = navigation.identity === timeline.viewIdentity
    ? navigation
    : { busyKey: null, startingPractice: false, error: "" };
  const focusRestored = useRef(null);

  const courses = library?.series ?? [];
  const appliedDates = initialDateInputs({ filters: timeline.filters });
  const disabled = !timeline.confirmed || !timeline.supported;
  const filtered = timeline.filters.state !== "all"
    || Boolean(timeline.filters.series_id || timeline.filters.created_from || timeline.filters.created_to);
  const expandedFilters = filterState.binding === timeline.binding && filterState.expanded;
  const extraFilterCount = Number(Boolean(timeline.filters.created_from || timeline.filters.created_to));
  const navigationPending = Boolean(currentNavigation.busyKey || currentNavigation.startingPractice);

  const appliedFilters = [
    timeline.filters.state !== "all" ? `状态：${LEARNING_EVIDENCE_STATE_LABELS[timeline.filters.state]}` : null,
    timeline.filters.series_id
      ? `课程：${courses.find((course) => course.id === timeline.filters.series_id)?.title || "原筛选课程"}`
      : null,
    timeline.filters.created_from || timeline.filters.created_to
      ? `首次出现：${appliedDates.start} — ${appliedDates.end}`
      : null,
  ].filter(Boolean);

  const courseGroups = useMemo(() => groupLearningEvidenceByCourse(timeline.items), [timeline.items]);

  useEffect(() => {
    currentView.current = timeline.viewIdentity;
    setNavigation({ identity: timeline.viewIdentity, busyKey: null, startingPractice: false, error: "" });
    return () => {
      if (currentView.current === timeline.viewIdentity) currentView.current = null;
    };
  }, [timeline.viewIdentity]);

  useLayoutEffect(() => {
    if (!initialSession?.focusId || timeline.status !== "success" || focusRestored.current === timeline.binding) return;
    const card = [...(listRef.current?.querySelectorAll("[data-evidence-target-id]") ?? [])]
      .find((element) => element.dataset.evidenceTargetId === initialSession.focusId);
    if (card) {
      card.focus({ preventScroll: true });
      card.scrollIntoView?.({ block: "nearest" });
    }
    focusRestored.current = timeline.binding;
  }, [initialSession?.focusId, timeline.status, timeline.binding]);

  function changeFilters(change) {
    setNavigation({ identity: timeline.viewIdentity, busyKey: null, startingPractice: false, error: "" });
    try {
      timeline.setFilters({ ...timeline.filters, ...change });
    } catch (failure) {
      setNavigation({ identity: timeline.viewIdentity, busyKey: null, startingPractice: false, error: failure.message });
    }
  }

  function applyDates(event) {
    event.preventDefault();
    try {
      const range = learningEvidenceLocalDateRange(date.inputs.start, date.inputs.end);
      timeline.setFilters({ ...timeline.filters, ...range });
      setDateState({ binding: timeline.binding, inputs: date.inputs, expanded: false, error: "" });
    } catch (failure) {
      setDateState({ binding: timeline.binding, inputs: date.inputs, expanded: true, error: failure.message });
    }
  }

  function clearFilters() {
    timeline.setFilters({ state: "all" });
    setDateState({ binding: timeline.binding, inputs: { start: "", end: "" }, expanded: false, error: "" });
    setFilterState({ binding: timeline.binding, expanded: false });
  }

  function toggleEvidencePanel(targetId, sectionKey) {
    setExpandedPanels((previous) => ({
      ...previous,
      [targetId]: previous[targetId] === sectionKey ? null : sectionKey,
    }));
  }

  async function openTargetNavigation(busyKey, targetId, buildCandidate) {
    const identity = timeline.viewIdentity;
    if (!onOpenEvidence || navigationPending || currentView.current !== identity || !timeline.scope) return;
    setNavigation({ identity, busyKey, startingPractice: false, error: "" });
    try {
      const candidate = buildCandidate();
      await onOpenEvidence(
        candidate,
        { ...timeline.getSession(), focusId: targetId, dateInputs: date.inputs },
        { isCurrent: () => currentView.current === identity },
      );
    } catch (failure) {
      if (currentView.current === identity) {
        setNavigation({
          identity,
          busyKey: null,
          startingPractice: false,
          error: failure.message || "原证据暂时无法打开，请重新读取学习证据。",
        });
      }
    } finally {
      if (currentView.current === identity) {
        setNavigation((previous) => (previous.identity === identity ? { ...previous, busyKey: null } : previous));
      }
    }
  }

  async function startPractice() {
    const identity = timeline.viewIdentity;
    if (!onStartPractice || !open || disabled || navigationPending || currentView.current !== identity) return;
    setNavigation({ identity, busyKey: null, startingPractice: true, error: "" });
    try {
      await onStartPractice();
    } catch (failure) {
      if (currentView.current === identity) {
        setNavigation({
          identity,
          busyKey: null,
          startingPractice: false,
          error: failure.message || "练习暂时无法打开，请稍后重试。",
        });
      }
    } finally {
      if (currentView.current === identity) {
        setNavigation((previous) => (previous.identity === identity ? { ...previous, startingPractice: false } : previous));
      }
    }
  }

  function renderEvidenceSection(target, activeSection) {
    if (!activeSection) return null;

    if (activeSection === "read") {
      const entries = target.states.read;
      return (
        <div className="learning-evidence-drawer" role="region" aria-label="读过原始证据">
          <p className="learning-evidence-drawer-note">
            {LEARNING_EVIDENCE_STATE_META.read.description}
          </p>
          <ul className="learning-evidence-records">
            {entries.map((entry, index) => {
              const key = entry.kind === "reading_mark" ? `mark:${entry.mark_id}` : `progress:${entry.video_id}:${index}`;
              const rangeLabel = entry.kind === "reading_mark" && entry.start_seconds != null
                ? `${formatSeconds(entry.start_seconds)}${entry.end_seconds != null ? `–${formatSeconds(entry.end_seconds)}` : ""}`
                : entry.kind === "learning_progress" && entry.position_seconds != null
                  ? `已读至 ${formatSeconds(entry.position_seconds)}`
                  : "";
              return (
                <li key={key} className="learning-evidence-record">
                  <div className="learning-evidence-record-meta">
                    <span>{entry.kind === "reading_mark" ? "逐字稿/笔记摘录" : "课节阅读位置"}</span>
                    {entry.source_version ? <span>来源版本 v{entry.source_version}</span> : null}
                    {entry.kind === "learning_progress" && !entry.source_current ? (
                      <span className="learning-evidence-inline-caution">来源已更新</span>
                    ) : null}
                    {rangeLabel ? <span className="learning-evidence-tabular">{rangeLabel}</span> : null}
                    {entry.kind === "learning_progress" && entry.completed ? <span>已标记完成</span> : null}
                    {(entry.created_at || entry.last_studied_at) ? (
                      <time dateTime={entry.created_at || entry.last_studied_at}>
                        {formatSavedTime(entry.created_at || entry.last_studied_at)}
                      </time>
                    ) : null}
                  </div>
                  {entry.kind === "reading_mark" && (entry.title || entry.quote_excerpt) ? (
                    <p className="learning-evidence-record-excerpt">
                      {entry.title ? <strong>{entry.title}：</strong> : null}
                      {entry.quote_excerpt}
                    </p>
                  ) : null}
                  <button
                    type="button"
                    className="learning-evidence-open-btn"
                    disabled={!onOpenEvidence || navigationPending}
                    onClick={() => void openTargetNavigation(`${target.target_id}:${key}`, target.target_id, () =>
                      learningEvidenceReadNavigation(target, entry),
                    )}
                  >
                    {entry.kind === "reading_mark" ? "打开原摘录" : "回到视频位置"}
                    <ArrowRight size={13} strokeWidth={1.65} aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      );
    }

    if (activeSection === "explained_once" || activeSection === "applied_in_new_scenario"
      || activeSection === "stale_evidence" || activeSection === "practice_evidence") {
      const entries = activeSection === "stale_evidence"
        ? target.stale_evidence
        : activeSection === "practice_evidence"
          ? target.practice_evidence
          : target.states[activeSection];
      const sectionNote = activeSection === "stale_evidence"
        ? `这些作答基于旧来源版本，与当前课节版本 v${target.current_source_version} 不一致，不计作当前掌握，但仍可回看原题与原作答。`
        : activeSection === "practice_evidence"
          ? "选择题选对或薄弱作答仅作练习参考，不等同于能够独立讲清。"
          : LEARNING_EVIDENCE_STATE_META[activeSection].description;
      const ariaLabel = activeSection === "stale_evidence"
        ? "来源过期原始证据"
        : activeSection === "practice_evidence"
          ? "一般练习原始记录"
          : `${LEARNING_EVIDENCE_STATE_LABELS[activeSection]}原始证据`;

      return (
        <div className="learning-evidence-drawer" role="region" aria-label={ariaLabel}>
          <p className="learning-evidence-drawer-note">{sectionNote}</p>
          <ul className="learning-evidence-records">
            {entries.map((entry, index) => {
              const key = `${activeSection}:${entry.attempt_id}:${entry.focus_id ?? index}`;
              return (
                <li key={key} className="learning-evidence-record">
                  <div className="learning-evidence-record-meta">
                    <span>
                      {entry.question_number ? `第 ${entry.question_number} 题 · ` : ""}
                      {getPracticeQuestionTypeLabel({ type: entry.question_type })}
                    </span>
                    <span className="learning-evidence-tabular">
                      来源版本 v{entry.source_version}
                      {entry.stale ? `（当前 v${target.current_source_version}，已过期）` : ""}
                    </span>
                    <span>
                      {LEARNING_EVIDENCE_ASSESSMENT_LABELS[entry.assessment_status] || entry.assessment_status}
                      {entry.score !== null && entry.max_score !== null ? ` · ${entry.score}/${entry.max_score}` : ""}
                    </span>
                    {entry.created_at ? (
                      <time dateTime={entry.created_at}>{formatSavedTime(entry.created_at)}</time>
                    ) : null}
                  </div>
                  {entry.kind === "applied" && entry.scenario ? (
                    <p className="learning-evidence-record-excerpt">
                      <strong>新情景：</strong>
                      {entry.scenario}
                    </p>
                  ) : null}
                  {entry.anchors?.length ? (
                    <p className="learning-evidence-record-excerpt">
                      <strong>出处依据：</strong>
                      {entry.anchors[0].quote_excerpt}
                      <span className="learning-evidence-tabular">
                        {" "}({formatSeconds(entry.anchors[0].start_seconds)}–{formatSeconds(entry.anchors[0].end_seconds)})
                      </span>
                    </p>
                  ) : null}
                  <button
                    type="button"
                    className="learning-evidence-open-btn"
                    disabled={!onOpenEvidence || navigationPending}
                    onClick={() => void openTargetNavigation(`${target.target_id}:${key}`, target.target_id, () =>
                      learningEvidenceAttemptNavigation(target, entry),
                    )}
                  >
                    {entry.kind === "applied" ? "查看变式题与作答" : "查看原题与作答"}
                    <ArrowRight size={13} strokeWidth={1.65} aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      );
    }

    if (activeSection === "retained_next_day") {
      const entries = target.states.retained_next_day;
      return (
        <div className="learning-evidence-drawer" role="region" aria-label="隔天仍能讲清原始证据">
          <p className="learning-evidence-drawer-note">
            {LEARNING_EVIDENCE_STATE_META.retained_next_day.description}
          </p>
          <ul className="learning-evidence-records">
            {entries.map((entry, index) => (
              <li key={`retention:${index}`} className="learning-evidence-record">
                <div className="learning-evidence-record-meta">
                  <span>两次可靠简答复测</span>
                  <span className="learning-evidence-tabular">相隔 {entry.elapsed_hours} 小时</span>
                  <span className="learning-evidence-tabular">
                    来源版本 v{entry.first_attempt.source_version}
                    {entry.later_attempt.source_version !== entry.first_attempt.source_version
                      ? ` → v${entry.later_attempt.source_version}`
                      : ""}
                  </span>
                </div>
                <div className="learning-evidence-record-actions">
                  <button
                    type="button"
                    className="learning-evidence-open-btn"
                    disabled={!onOpenEvidence || navigationPending}
                    onClick={() => void openTargetNavigation(`${target.target_id}:ret-first:${index}`, target.target_id, () =>
                      learningEvidenceAttemptNavigation(target, entry.first_attempt),
                    )}
                  >
                    查看首次作答
                    <ArrowRight size={13} strokeWidth={1.65} aria-hidden="true" />
                  </button>
                  <button
                    type="button"
                    className="learning-evidence-open-btn"
                    disabled={!onOpenEvidence || navigationPending}
                    onClick={() => void openTargetNavigation(`${target.target_id}:ret-later:${index}`, target.target_id, () =>
                      learningEvidenceAttemptNavigation(target, entry.later_attempt),
                    )}
                  >
                    查看复测作答
                    <ArrowRight size={13} strokeWidth={1.65} aria-hidden="true" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </div>
      );
    }

    if (activeSection === "pending_review") {
      const entries = target.states.pending_review;
      return (
        <div className="learning-evidence-drawer is-caution" role="region" aria-label="等待核对原始证据">
          <p className="learning-evidence-drawer-note">
            {LEARNING_EVIDENCE_STATE_META.pending_review.description}
          </p>
          <ul className="learning-evidence-records">
            {entries.map((entry, index) => {
              if (entry.kind === "issue") {
                return (
                  <li key={`issue:${entry.issue_id}`} className="learning-evidence-record">
                    <div className="learning-evidence-record-meta">
                      <span className="learning-evidence-inline-caution">本人核对记录 · 待核对</span>
                      <span>疑问对象：{LEARNING_EVIDENCE_ISSUE_TARGET_LABELS[entry.target] || entry.target}</span>
                      <span className="learning-evidence-tabular">来源版本 v{entry.source_version}</span>
                      {entry.created_at ? (
                        <time dateTime={entry.created_at}>{formatSavedTime(entry.created_at)}</time>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      className="learning-evidence-open-btn"
                      disabled={!onOpenEvidence || navigationPending}
                      onClick={() => void openTargetNavigation(`${target.target_id}:issue:${entry.issue_id}`, target.target_id, () =>
                        learningEvidenceIssueNavigation(target, entry, timeline.scope),
                      )}
                    >
                      打开本人核对记录
                      <ArrowRight size={13} strokeWidth={1.65} aria-hidden="true" />
                    </button>
                  </li>
                );
              }
              return (
                <li key={`pending-attempt:${entry.attempt_id}:${index}`} className="learning-evidence-record">
                  <div className="learning-evidence-record-meta">
                    <span className="learning-evidence-inline-caution">
                      {entry.reason === "pending_review" ? "存在待核对记录（已抑制掌握判定）" : "评阅需人工复核"}
                    </span>
                    <span>
                      {entry.question_number ? `第 ${entry.question_number} 题 · ` : ""}
                      {getPracticeQuestionTypeLabel({ type: entry.question_type })}
                    </span>
                    <span className="learning-evidence-tabular">来源版本 v{entry.source_version}</span>
                    {entry.score !== null && entry.max_score !== null ? (
                      <span className="learning-evidence-tabular">
                        原评分 {entry.score}/{entry.max_score}
                      </span>
                    ) : null}
                    {entry.created_at ? (
                      <time dateTime={entry.created_at}>{formatSavedTime(entry.created_at)}</time>
                    ) : null}
                  </div>
                  <button
                    type="button"
                    className="learning-evidence-open-btn"
                    disabled={!onOpenEvidence || navigationPending}
                    onClick={() => void openTargetNavigation(`${target.target_id}:pa:${entry.attempt_id}`, target.target_id, () =>
                      learningEvidenceAttemptNavigation(target, entry),
                    )}
                  >
                    查看原题与作答
                    <ArrowRight size={13} strokeWidth={1.65} aria-hidden="true" />
                  </button>
                </li>
              );
            })}
          </ul>
        </div>
      );
    }

    if (activeSection === "anchors") {
      return (
        <div className="learning-evidence-drawer" role="region" aria-label="来源锚点原文">
          <p className="learning-evidence-drawer-note">
            知识目标由课节来源锚点与学习目标共同定位；以下为当前目标绑定的原始出处片段。
          </p>
          <ul className="learning-evidence-records">
            {target.anchors.map((anchor) => (
              <li key={`${anchor.start_seconds}-${anchor.end_seconds}-${anchor.quote_sha256}`} className="learning-evidence-record">
                <div className="learning-evidence-record-meta">
                  <span className="learning-evidence-tabular">
                    {formatSeconds(anchor.start_seconds)}–{formatSeconds(anchor.end_seconds)}
                  </span>
                  <span className="learning-evidence-tabular">来源版本 v{target.source_version}</span>
                </div>
                <p className="learning-evidence-record-excerpt">{anchor.quote_excerpt}</p>
                <button
                  type="button"
                  className="learning-evidence-open-btn"
                  disabled={!onOpenEvidence || navigationPending}
                  onClick={() => void openTargetNavigation(`${target.target_id}:anchor:${anchor.start_seconds}`, target.target_id, () =>
                    learningEvidenceAnchorNavigation(target, anchor),
                  )}
                >
                  查看原文出处
                  <ArrowRight size={13} strokeWidth={1.65} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      );
    }

    return null;
  }

  return (
    <WorkspaceDialog
      open={open}
      title="学习证据"
      description="按课程查看知识目标的状态与原始依据；待核对与来源过期单独标注，不换算掌握百分比。"
      onClose={onClose}
      returnFocusRef={returnFocusRef}
      focusFirstField={false}
      className="learning-evidence-dialog"
      header={
        <div className="learning-evidence-heading">
          <span className="learning-evidence-eyebrow">学习记录 · 学习证据</span>
          <h2>现在真正会什么，依据是什么</h2>
          <p>
            基于已保存的摘录、阅读位置、简答评阅、变式运用与核对记录汇总。不换算掌握百分比，待核对与来源过期单独标注。
          </p>
        </div>
      }
      bodyClassName="learning-evidence-body"
    >
      <section aria-label="学习证据内容" className="learning-evidence" ref={listRef}>
        <div className="learning-evidence-toolbar">
          <div role="group" aria-label="证据状态筛选" className="learning-evidence-states">
            {Object.entries(LEARNING_EVIDENCE_STATE_LABELS).map(([value, label]) => (
              <button
                key={value}
                type="button"
                aria-pressed={timeline.filters.state === value}
                disabled={disabled}
                onClick={() => changeFilters({ state: value })}
              >
                {label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className="learning-evidence-icon-action"
            aria-label="重新读取学习证据"
            title="从第一页重新读取"
            disabled={disabled || timeline.loading}
            onClick={timeline.reload}
          >
            <RefreshCw size={15} strokeWidth={1.65} aria-hidden="true" />
          </button>
        </div>

        <div className="learning-evidence-filters">
          <label htmlFor={`${id}-course`}>
            课程
            <select
              id={`${id}-course`}
              value={timeline.filters.series_id ?? ""}
              disabled={disabled}
              onChange={(event) => changeFilters({ series_id: event.target.value })}
            >
              <option value="">全部课程</option>
              {timeline.filters.series_id && !courses.some((course) => course.id === timeline.filters.series_id) ? (
                <option value={timeline.filters.series_id}>原筛选课程（暂不在课程库）</option>
              ) : null}
              {courses.map((course) => (
                <option key={course.id} value={course.id}>
                  {course.title || "未命名课程"}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            className="learning-evidence-filter-trigger"
            aria-expanded={expandedFilters}
            aria-controls={`${id}-filters`}
            disabled={disabled}
            onClick={() => setFilterState({ binding: timeline.binding, expanded: !expandedFilters })}
          >
            <SlidersHorizontal size={14} strokeWidth={1.65} aria-hidden="true" />
            更多筛选
            {extraFilterCount ? (
              <span aria-label={`已应用 ${extraFilterCount} 项更多筛选`}>{extraFilterCount}</span>
            ) : null}
          </button>
        </div>

        {expandedFilters ? (
          <div id={`${id}-filters`} className="learning-evidence-more-filters">
            <button
              type="button"
              className="learning-evidence-date-trigger"
              aria-expanded={date.expanded}
              aria-controls={`${id}-dates`}
              disabled={disabled}
              onClick={() =>
                setDateState({ binding: timeline.binding, inputs: date.inputs, expanded: !date.expanded, error: "" })
              }
            >
              <CalendarDays size={14} strokeWidth={1.65} aria-hidden="true" />
              {timeline.filters.created_from ? `${appliedDates.start} — ${appliedDates.end}` : "首次出现日期"}
            </button>
          </div>
        ) : null}

        {filtered ? (
          <div className="learning-evidence-applied-filters">
            <ul aria-label="已应用筛选">
              {appliedFilters.map((label) => (
                <li key={label}>{label}</li>
              ))}
            </ul>
            <button type="button" className="learning-evidence-reset" disabled={disabled} onClick={clearFilters}>
              清空筛选
            </button>
          </div>
        ) : null}

        {expandedFilters && date.expanded ? (
          <form
            id={`${id}-dates`}
            aria-label="知识目标首次出现日期筛选"
            className="learning-evidence-date-form"
            onSubmit={applyDates}
          >
            <label htmlFor={`${id}-start`}>
              开始日期
              <input
                id={`${id}-start`}
                type="date"
                value={date.inputs.start}
                disabled={disabled}
                onChange={(event) =>
                  setDateState({
                    binding: timeline.binding,
                    inputs: { ...date.inputs, start: event.target.value },
                    expanded: true,
                    error: "",
                  })
                }
              />
            </label>
            <label htmlFor={`${id}-end`}>
              结束日期
              <input
                id={`${id}-end`}
                type="date"
                value={date.inputs.end}
                disabled={disabled}
                onChange={(event) =>
                  setDateState({
                    binding: timeline.binding,
                    inputs: { ...date.inputs, end: event.target.value },
                    expanded: true,
                    error: "",
                  })
                }
              />
            </label>
            <button type="submit" disabled={disabled}>
              应用日期
            </button>
            <button
              type="button"
              aria-label="取消日期筛选编辑"
              onClick={() =>
                setDateState({ binding: timeline.binding, inputs: date.inputs, expanded: false, error: "" })
              }
            >
              <X size={14} aria-hidden="true" />
            </button>
            <p>按系统本地日期，包含结束日期当天；只用于筛选知识目标首次出现时间。</p>
            {date.error ? (
              <p role="alert" className="learning-evidence-error">
                {date.error}
              </p>
            ) : null}
          </form>
        ) : null}

        {!timeline.confirmed ? (
          <div className="learning-evidence-empty" role="status">
            <ClipboardCheck size={20} strokeWidth={1.5} aria-hidden="true" />
            <h3>先确认当前账号</h3>
            <p>学习证据按本人账号隔离聚合，身份未确认前不会读取或展示旧记录。</p>
          </div>
        ) : !timeline.supported ? (
          <div className="learning-evidence-empty" role="status">
            <FileSearch size={20} strokeWidth={1.5} aria-hidden="true" />
            <h3>学习证据时间线接口尚未就绪</h3>
            <p>当前服务尚未提供学习证据聚合接口；已有练习、摘录与核对记录不受影响。</p>
          </div>
        ) : timeline.loading ? (
          <div className="learning-evidence-loading" role="status" aria-label="正在读取学习证据">
            {[1, 2, 3].map((index) => (
              <div key={index}>
                <span />
                <span />
                <span />
              </div>
            ))}
            <p>正在汇总已保存的学习证据…</p>
          </div>
        ) : timeline.error ? (
          <div className="learning-evidence-empty">
            <AlertTriangle size={20} strokeWidth={1.5} aria-hidden="true" />
            <h3>
              {timeline.backendUnavailable
                ? "学习证据时间线接口尚未就绪"
                : timeline.cursorInvalid
                  ? "这次分页位置已失效"
                  : "暂时没能读取学习证据"}
            </h3>
            <p role="alert">{timeline.error}</p>
            <button type="button" onClick={timeline.cursorInvalid ? timeline.reload : timeline.refresh}>
              {timeline.cursorInvalid ? "从第一页重新加载" : "重试读取"}
            </button>
          </div>
        ) : !timeline.items.length ? (
          <div className="learning-evidence-empty" role="status">
            <BookOpen size={20} strokeWidth={1.5} aria-hidden="true" />
            <h3>{filtered || timeline.page > 1 ? "当前筛选下没有可核对的证据" : "还没有可核对的证据"}</h3>
            <p>
              {filtered || timeline.page > 1
                ? "可以清空筛选或返回上一页，查看其他课程或状态的知识目标。"
                : "完成课节阅读、简答题作答或记录核对疑问后，这里会按课程列出每个知识目标的状态与原始依据。"}
            </p>
            {!filtered && timeline.page === 1 && onStartPractice ? (
              <button type="button" disabled={disabled || navigationPending} onClick={() => void startPractice()}>
                {startPracticeLabel}
              </button>
            ) : null}
          </div>
        ) : (
          <div className="learning-evidence-groups" aria-label="按课程分组的学习证据">
            {courseGroups.map((group) => (
              <section
                key={group.series_id}
                className="learning-evidence-course-group"
                aria-label={`课程：${group.series_title}`}
              >
                <header className="learning-evidence-course-header">
                  <h3>{group.series_title}</h3>
                  <div className="learning-evidence-course-meta">
                    <span className="learning-evidence-tabular">本页 {group.items.length} 个知识目标</span>
                    {group.pendingCount > 0 ? (
                      <span className="learning-evidence-course-caution learning-evidence-tabular">
                        含 {group.pendingCount} 项待核对
                      </span>
                    ) : null}
                    {group.staleCount > 0 ? (
                      <span className="learning-evidence-course-caution learning-evidence-tabular">
                        含 {group.staleCount} 项来源过期
                      </span>
                    ) : null}
                  </div>
                </header>

                <ol className="learning-evidence-list" aria-label={`${group.series_title}知识目标列表`}>
                  {group.items.map((item) => {
                    const activeSection = expandedPanels[item.target_id] ?? null;
                    const hasMastery = item.states.explained_once.length > 0
                      || item.states.applied_in_new_scenario.length > 0
                      || item.states.retained_next_day.length > 0;
                    const hasPending = item.states.pending_review.length > 0;
                    const hasStale = item.source_status !== "current" || item.stale_evidence.length > 0;
                    const hasPracticeOnly = item.practice_evidence.length > 0;
                    const primaryHeading = item.objective || item.question_excerpt || "未命名知识目标";
                    const secondaryExcerpt = item.objective && item.question_excerpt && item.question_excerpt !== item.objective
                      ? item.question_excerpt
                      : "";

                    return (
                      <li key={item.target_id} className="learning-evidence-item">
                        <article
                          className="learning-evidence-card"
                          tabIndex={-1}
                          data-evidence-target-id={item.target_id}
                          data-source-status={item.source_status}
                        >
                          <div className="learning-evidence-card-top">
                            <span className="learning-evidence-video-title">
                              {item.video_title || "未命名课节"}
                            </span>
                            <span className="learning-evidence-version learning-evidence-tabular">
                              来源版本 v{item.source_version}
                              {item.source_status !== "current" ? ` / 当前 v${item.current_source_version}` : ""}
                            </span>
                            <span className="learning-evidence-target-code learning-evidence-tabular" title={item.target_id}>
                              {shortTargetCode(item.target_id)}
                            </span>
                            <time dateTime={item.first_seen_at} className="learning-evidence-tabular">
                              首次出现 {formatSavedTime(item.first_seen_at)}
                            </time>
                          </div>

                          <h4 className="learning-evidence-objective">{primaryHeading}</h4>
                          {secondaryExcerpt ? (
                            <p className="learning-evidence-excerpt">{secondaryExcerpt}</p>
                          ) : null}

                          {item.link_status === "question_only" ? (
                            <p className="learning-evidence-notice">
                              仅题目级关联（缺少来源锚点），不计入讲清、运用或隔天掌握状态。
                            </p>
                          ) : null}
                          {item.superseded && item.changes_to_successor ? (
                            <p className="learning-evidence-notice">
                              {formatVersionDiffSummary(item.changes_to_successor, "successor")} · 旧证据保持独立可查。
                            </p>
                          ) : null}
                          {!item.superseded && item.changes_from_predecessor ? (
                            <p className="learning-evidence-notice">
                              {formatVersionDiffSummary(item.changes_from_predecessor, "predecessor")}
                            </p>
                          ) : null}
                          {item.same_anchor_targets.length > 0 ? (
                            <p className="learning-evidence-notice">
                              {formatSameAnchorTargets(item.same_anchor_targets)}
                            </p>
                          ) : null}

                          <div className="learning-evidence-band" aria-label="可核对状态">
                            {RELIABLE_AND_READ_STATES.map((stateKey) => {
                              const entries = item.states[stateKey];
                              if (!entries.length) return null;
                              const isExpanded = activeSection === stateKey;
                              const countText = stateKey === "retained_next_day"
                                ? `${entries[0].elapsed_hours}h`
                                : `${entries.length} 条`;
                              return (
                                <button
                                  key={stateKey}
                                  type="button"
                                  className={`learning-evidence-chip is-${stateKey}${isExpanded ? " is-active" : ""}`}
                                  aria-expanded={isExpanded}
                                  onClick={() => toggleEvidencePanel(item.target_id, stateKey)}
                                >
                                  <span>{LEARNING_EVIDENCE_STATE_LABELS[stateKey]}</span>
                                  <span className="learning-evidence-chip-count learning-evidence-tabular">{countText}</span>
                                  {isExpanded ? <ChevronUp size={13} aria-hidden="true" /> : <ChevronDown size={13} aria-hidden="true" />}
                                </button>
                              );
                            })}
                            {!hasMastery ? (
                              <span className="learning-evidence-unproven-note">
                                尚未形成可靠掌握证据
                              </span>
                            ) : null}
                            {item.anchors.length > 0 ? (
                              <button
                                type="button"
                                className={`learning-evidence-anchor-btn${activeSection === "anchors" ? " is-active" : ""}`}
                                aria-expanded={activeSection === "anchors"}
                                onClick={() => toggleEvidencePanel(item.target_id, "anchors")}
                              >
                                <Clock size={12} aria-hidden="true" />
                                原文锚点
                                <span className="learning-evidence-tabular">{item.anchors.length}</span>
                              </button>
                            ) : null}
                          </div>

                          {hasPending || hasStale || hasPracticeOnly ? (
                            <div className="learning-evidence-caution-band" aria-label="不计作已掌握的独立标注">
                              {hasPending ? (
                                <button
                                  type="button"
                                  className={`learning-evidence-caution-chip is-pending${activeSection === "pending_review" ? " is-active" : ""}`}
                                  aria-expanded={activeSection === "pending_review"}
                                  onClick={() => toggleEvidencePanel(item.target_id, "pending_review")}
                                >
                                  <span>等待核对 · 不计作掌握</span>
                                  <span className="learning-evidence-chip-count learning-evidence-tabular">
                                    {item.states.pending_review.length} 条
                                  </span>
                                  {activeSection === "pending_review"
                                    ? <ChevronUp size={13} aria-hidden="true" />
                                    : <ChevronDown size={13} aria-hidden="true" />}
                                </button>
                              ) : null}
                              {hasStale ? (
                                item.stale_evidence.length > 0 ? (
                                  <button
                                    type="button"
                                    className={`learning-evidence-caution-chip is-stale${activeSection === "stale_evidence" ? " is-active" : ""}`}
                                    aria-expanded={activeSection === "stale_evidence"}
                                    onClick={() => toggleEvidencePanel(item.target_id, "stale_evidence")}
                                  >
                                    <span>
                                      {LEARNING_EVIDENCE_SOURCE_STATUS_LABELS[item.source_status]} · 不计作掌握
                                    </span>
                                    <span className="learning-evidence-chip-count learning-evidence-tabular">
                                      {item.stale_evidence.length} 条
                                    </span>
                                    {activeSection === "stale_evidence"
                                      ? <ChevronUp size={13} aria-hidden="true" />
                                      : <ChevronDown size={13} aria-hidden="true" />}
                                  </button>
                                ) : (
                                  <span className="learning-evidence-caution-tag">
                                    {LEARNING_EVIDENCE_SOURCE_STATUS_LABELS[item.source_status]} · 不计作掌握
                                  </span>
                                )
                              ) : null}
                              {hasPracticeOnly ? (
                                <button
                                  type="button"
                                  className={`learning-evidence-caution-chip is-practice-only${activeSection === "practice_evidence" ? " is-active" : ""}`}
                                  aria-expanded={activeSection === "practice_evidence"}
                                  onClick={() => toggleEvidencePanel(item.target_id, "practice_evidence")}
                                >
                                  <span>练习记录 · 不计作独立讲清</span>
                                  <span className="learning-evidence-chip-count learning-evidence-tabular">
                                    {item.practice_evidence.length} 条
                                  </span>
                                  {activeSection === "practice_evidence"
                                    ? <ChevronUp size={13} aria-hidden="true" />
                                    : <ChevronDown size={13} aria-hidden="true" />}
                                </button>
                              ) : null}
                            </div>
                          ) : null}

                          {renderEvidenceSection(item, activeSection)}
                        </article>
                      </li>
                    );
                  })}
                </ol>
              </section>
            ))}
          </div>
        )}

        {currentNavigation.error ? (
          <p role="alert" className="learning-evidence-error">
            {currentNavigation.error}
          </p>
        ) : null}

        {timeline.confirmed && timeline.supported && !timeline.error ? (
          <footer className="learning-evidence-footer">
            <p className="learning-evidence-tabular">
              第 {timeline.page} 页{!timeline.loading ? ` · 本页 ${timeline.items.length} 个知识目标` : ""}
              <span>按首次出现时间由新到旧；状态以重新读取的结果为准，不换算掌握百分比。</span>
            </p>
            <nav aria-label="学习证据分页">
              <button type="button" onClick={timeline.previousPage} disabled={timeline.page <= 1 || timeline.loading}>
                <ArrowLeft size={13} aria-hidden="true" />
                上一页
              </button>
              <button type="button" onClick={timeline.nextPage} disabled={!timeline.hasMore || timeline.loading}>
                下一页
                <ArrowRight size={13} aria-hidden="true" />
              </button>
            </nav>
          </footer>
        ) : null}
      </section>
    </WorkspaceDialog>
  );
}
