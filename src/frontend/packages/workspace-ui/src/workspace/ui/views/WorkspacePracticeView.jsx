import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { ArrowRight, BookOpen, CheckCircle2, ChevronDown, FileX, GraduationCap, Info, LoaderCircle, RefreshCw, Send, Trash2 } from "lucide-react";
import { useWorkspaceRuntime } from "../../../runtime/WorkspaceProvider";
import { useVideoPractice } from "../../model/useVideoPractice";
import { usePracticeIssues } from "../../model/usePracticeIssues";
import { normalizePracticeCitations } from "../../model/practiceCitations";
import { WorkspaceConfirmDialog } from "../shared/WorkspaceConfirmDialog";
import { WorkspaceMarkdownMessage } from "../shared/WorkspaceLazyMarkdownMessage";
import { WorkspaceStateBlock } from "../shared/WorkspaceStateBlock";
import { WorkspaceDisclosure } from "../shared/WorkspaceDisclosure";
import { hasPendingWorkspaceEdits, hasUnsavedWorkspaceEdits, useWorkspaceNavigationGuard } from "../shared/useWorkspaceNavigationGuard";
import { PracticeSourceReferences } from "./PracticeSourceReferences";
import { describePracticeResult } from "../../model/practiceResultStatus";
import { PracticeRubricFeedback } from "./PracticeRubricFeedback";
import { PracticeFeedbackPoints } from "./PracticeFeedbackPoints";
import { PracticeQuestionAnswer } from "./PracticeQuestionAnswer";
import { PracticeChoiceFeedback } from "./PracticeChoiceFeedback";
import { PracticeNextSteps } from "./PracticeNextSteps";
import { PracticeGradingReview } from "./PracticeGradingReview";
import { PracticeTransferComparison } from "./PracticeTransferComparison";
import { PracticeIssuePanel } from "./PracticeIssuePanel";
import "./workspacePractice.css";
import { buildPracticeQuestionPlan, CHOICE_SCORING_RULE, DEFAULT_PRACTICE_QUESTION_TYPES, formatPracticeAnswer, getPracticeQuestionType, getPracticeQuestionTypeLabel, PRACTICE_QUESTION_TYPES, serializePracticeAnswer } from "../../model/practiceQuestionTypes";
import { formatPracticeSubmissionTime, PRACTICE_SUBMISSION_TIME_NOTE } from "../../model/practiceSubmissionTime";
import { formatPracticeTimestamp, getDefaultPracticeRangeEnd, getPracticeDurationSeconds, getPracticeRangeError } from "../../model/practiceTimeRange";

function formatPracticeSetOption(entry) {
  const title = entry.title || "学习检验";
  const suffix = entry.stale ? " · 来源已更新" : "";
  if (entry.status === "failed") return `${title} · 出题未完成${suffix}`;
  if (entry.status === "cancelled") return `${title} · 已取消${suffix}`;
  if (["queued", "running", "retrying"].includes(entry.status)) return `${title} · 生成中${suffix}`;
  return `${title} · ${entry.question_count ?? ""}题${suffix}`;
}

const FOCUS_OUTLINE_CLASS = "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent";
const CONTROL_CLASS = `min-h-10 w-full rounded-xl border border-line/85 bg-surface px-3.5 py-2 text-[15px] text-body shadow-[0_1px_2px_rgb(24_23_21/0.03)] outline-none transition hover:border-line-strong focus:border-accent/45 disabled:opacity-50 dark:shadow-none ${FOCUS_OUTLINE_CLASS}`;
const SELECT_CLASS = `${CONTROL_CLASS} appearance-none pr-9 cursor-pointer`;
const BUTTON_CLASS = `inline-flex min-h-10 items-center justify-center gap-2 rounded-xl border border-line/85 bg-surface px-3.5 py-2 text-[13px] font-medium text-body shadow-[0_1px_2px_rgb(24_23_21/0.03)] transition hover:border-line-strong hover:bg-sunken hover:text-strong disabled:cursor-not-allowed disabled:opacity-50 dark:shadow-none ${FOCUS_OUTLINE_CLASS}`;

export function WorkspacePracticeView({ seriesId, selectedVideo, videos = [], onOpenVideo, onOpenCitationReference, onOpenCitationSeek = null, onOpenPracticeIssueEntry, initialSetId, initialAttemptId, initialMode, initialQuestionId, initialScope, initialSourceVersion, initialIssueId, strictEntry = false, linkedRecordId = null, onSelectedSetChange = null, onActiveSetChange = null, onDismissMissingPracticeRecord = null, entryRevision }) {
  const { api, host, readerPreferences } = useWorkspaceRuntime();
  const owner = readerPreferences?.scope;
  const durationSeconds = getPracticeDurationSeconds(selectedVideo?.durationSeconds);
  const practiceState = useVideoPractice({ api, storage: host.storage, owner, seriesId, videoId: selectedVideo?.id, durationSeconds,
    initialSetId, initialAttemptId, initialMode, initialQuestionId, initialScope, initialSourceVersion, initialIssueId, strictEntry, linkedRecordId, entryRevision });
  const practice = practiceState.scopeBlocked && practiceState.retainedContext ? { ...practiceState, ...practiceState.retainedContext } : practiceState;
  const originalQuestion = strictEntry ? practice.selectedSet?.questions?.find((question) => question.id === initialQuestionId) : null;
  const originalIssues = usePracticeIssues({ api, storage: host.storage, owner, seriesId, videoId: selectedVideo?.id,
    practiceSet: strictEntry ? practice.selectedSet : null, question: originalQuestion, attempt: strictEntry ? practice.attempt : null,
    strictEntry, initialIssueId, initialScope, initialSourceVersion, entryRevision });
  const guardProps = useWorkspaceNavigationGuard(practice.draftDirty || strictEntry && originalIssues.draftDirty,
    { pending: practice.navigationPending || strictEntry && originalIssues.navigationPending });
  const focusKey = JSON.stringify([owner, seriesId, selectedVideo?.id, strictEntry, initialSetId, initialAttemptId, initialQuestionId,
    initialScope, initialSourceVersion, initialIssueId, entryRevision]);
  const focusIdentity = useRef(null);
  if (!focusIdentity.current || focusIdentity.current.api !== api || focusIdentity.current.storage !== host.storage || focusIdentity.current.key !== focusKey) {
    focusIdentity.current = { api, storage: host.storage, key: focusKey };
  }
  const focusBinding = focusIdentity.current;
  const issueCheckpoints = useRef(null);
  if (issueCheckpoints.current?.binding !== focusBinding) issueCheckpoints.current = { binding: focusBinding, controllers: new Map() };
  const registerIssueCheckpoint = useCallback((controller, previousBinding) => {
    if (focusIdentity.current !== focusBinding || issueCheckpoints.current.binding !== focusBinding) return;
    const key = controller?.binding.key ?? previousBinding?.key;
    if (!key) return;
    if (controller) issueCheckpoints.current.controllers.set(key, controller);
    else if (issueCheckpoints.current.controllers.get(key)?.binding === previousBinding) issueCheckpoints.current.controllers.delete(key);
  }, [focusBinding]);
  const [difficulty, setDifficulty] = useState("intermediate");
  const [questionCount, setQuestionCount] = useState(5);
  const [questionTypes, setQuestionTypes] = useState(DEFAULT_PRACTICE_QUESTION_TYPES);
  const [rangeEnabled, setRangeEnabled] = useState(false);
  const [startSeconds, setStartSeconds] = useState(0);
  const [endSeconds, setEndSeconds] = useState(() => getDefaultPracticeRangeEnd(durationSeconds));
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [confirmClearRequest, setConfirmClearRequest] = useState(false);
  const [confirmCancelJob, setConfirmCancelJob] = useState(null);
  const [feedbackFilter, setFeedbackFilter] = useState("all");
  const [activeQuestionId, setActiveQuestionId] = useState(null);
  const [navigationNotice, setNavigationNotice] = useState("");
  const navigationId = useId();
  const contentRef = useRef(null);
  const settingsRef = useRef(null);
  const settingsToggleRef = useRef(null);
  const settingsReturnRef = useRef(null);
  const settingsFocusRef = useRef(null);
  const generationSetupRef = useRef(null);
  const rangeStartRef = useRef(null);
  const blocked = practice.scopeConfirmed === false || practice.indexReady === false || practice.busy || practice.loading || Boolean(practice.job) || Boolean(practice.resultRecovery) || Boolean(practice.requestRecovery);
  const questions = practice.selectedSet?.questions ?? [];
  const answeredCount = questions.filter((question) => serializePracticeAnswer(question, practice.answers[question.id])).length;
  const submittedCount = questions.filter((question) => serializePracticeAnswer(question, practice.attempt?.answers?.find((answer) => answer.question_id === question.id)?.answer)).length;
  const rangeError = rangeEnabled ? getPracticeRangeError({ start_seconds: startSeconds, end_seconds: endSeconds }, durationSeconds) : "";
  const rangeValid = !rangeError;
  const stale = practice.selectedSet?.stale || practice.attempt?.stale;
  const reviewRequired = Boolean(stale || practice.attempt?.needs_review);
  const hasChoiceQuestions = questions.some((question) => getPracticeQuestionType(question) !== "short_answer");
  const availableQuestionTypes = questionTypes.filter((type) => (practice.supportedQuestionTypes ?? ["short_answer"]).includes(type));
  const questionPlan = buildPracticeQuestionPlan(availableQuestionTypes, questionCount);
  const questionTypePlan = PRACTICE_QUESTION_TYPES.map((type) => ({ ...type, count: questionPlan.filter((value) => value === type.id).length }))
    .filter((type) => type.count);
  const planLabel = questionTypePlan.map((type) => `${type.count} 道${type.label}`).join(" · ");
  const includesChoiceTypes = availableQuestionTypes.some((type) => type !== "short_answer");
  const showResults = practice.attempt && ["succeeded", "completed", "ready", "graded"].includes(practice.attempt.status);
  const historyOnly = practice.viewMode === "history" && !showResults;
  const feedbackById = new Map((practice.attempt?.answers ?? []).map((answer) => [answer.question_id, answer]));
  const resultStatus = (question) => {
    const feedback = feedbackById.get(question.id);
    return describePracticeResult(feedback, { stale, needsReview: practice.attempt?.needs_review && feedback?.needs_review !== false });
  };
  const needsReview = (question) => ["needs_review", "stale", "not_ready"].includes(resultStatus(question).status);
  const needsPractice = (question) => {
    const feedback = feedbackById.get(question.id);
    const status = resultStatus(question);
    return status.unanswered || status.status === "graded" && (feedback.score < (feedback.max_score ?? question.max_score) || feedback.missing_points?.length > 0);
  };
  const reviewCount = showResults ? questions.filter(needsReview).length : 0;
  const practiceCount = showResults ? questions.filter((question) => !needsReview(question) && needsPractice(question)).length : 0;
  const weakCount = showResults ? questions.filter((question) => !needsReview(question) && resultStatus(question).status === "graded" && needsPractice(question)).length : 0;
  const completeCount = showResults ? questions.filter((question) => !needsReview(question) && !needsPractice(question)).length : 0;
  const visibleFeedback = questions.map((question, index) => ({ question, index }))
    .filter(({ question }) => feedbackFilter === "all" || (feedbackFilter === "review" ? needsReview(question) : feedbackFilter === "practice" ? !needsReview(question) && needsPractice(question) : !needsReview(question) && !needsPractice(question)));
  useLayoutEffect(() => {
    setFeedbackFilter("all");
    setActiveQuestionId(null);
  }, [seriesId, selectedVideo?.id, practice.selectedSet?.id, practice.attempt?.id]);
  useLayoutEffect(() => {
    setConfirmDelete(false);
    setConfirmClearRequest(false);
    setConfirmCancelJob(null);
    setNavigationNotice("");
    setSettingsOpen(false);
    settingsReturnRef.current = null;
    settingsFocusRef.current = null;
    generationSetupRef.current = null;
  }, [focusBinding]);
  useLayoutEffect(() => {
    const pending = generationSetupRef.current;
    if (!pending || pending.binding !== focusBinding || blocked || practice.operationStorageBlocked
      || !practice.selectedSet || practice.selectedSet.id === pending.previousSetId
      || !["succeeded", "completed", "ready"].includes(practice.selectedSet.status)) return;
    generationSetupRef.current = null;
    settingsReturnRef.current = null;
    settingsFocusRef.current = null;
    setSettingsOpen(false);
    const frame = window.requestAnimationFrame(() => {
      if (focusIdentity.current !== focusBinding) return;
      const target = contentRef.current?.querySelector("article[id]");
      if (target?.closest("[hidden]")) return;
      target?.focus({ preventScroll: true });
      target?.scrollIntoView?.({ block: "start", behavior: "instant" });
    });
    return () => window.cancelAnimationFrame(frame);
  }, [focusBinding, blocked, practice.operationStorageBlocked, practice.selectedSet]);
  useLayoutEffect(() => {
    const pending = settingsFocusRef.current;
    if (!pending || pending.binding !== focusBinding || pending.open !== settingsOpen) return;
    settingsFocusRef.current = null;
    const previous = settingsReturnRef.current;
    const target = settingsOpen ? settingsRef.current
      : previous?.isConnected && !previous.closest("[hidden]") ? previous : settingsToggleRef.current;
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ block: "nearest", behavior: "instant" });
    if (!settingsOpen) settingsReturnRef.current = null;
  }, [settingsOpen, focusBinding]);
  useLayoutEffect(() => {
    setStartSeconds(0);
    setEndSeconds(getDefaultPracticeRangeEnd(durationSeconds));
  }, [seriesId, selectedVideo?.id, durationSeconds]);
  const changePracticeContext = (change) => {
    if (focusIdentity.current !== focusBinding) return false;
    if (hasPendingWorkspaceEdits(contentRef.current)) {
      setNavigationNotice("有一笔原提交尚待核对，请先在对应题目的核对记录中检查原提交或用原请求再试，再切换记录。原理由和标识仍保留。");
      return false;
    }
    if (hasUnsavedWorkspaceEdits(contentRef.current)) {
      setNavigationNotice("作答或核对理由尚未可靠保存，请先重试保存草稿，再切换记录或反馈分类。当前文字仍保留。");
      return false;
    }
    setNavigationNotice("");
    return change();
  };
  const openPracticeSettings = (event) => {
    if (blocked) return false;
    const trigger = event?.currentTarget;
    return changePracticeContext(() => {
      generationSetupRef.current = null;
      settingsReturnRef.current = trigger ?? settingsToggleRef.current;
      settingsFocusRef.current = { binding: focusBinding, open: true };
      setSettingsOpen(true);
      return true;
    });
  };
  const closePracticeSettings = () => {
    if (focusIdentity.current !== focusBinding || blocked) return false;
    generationSetupRef.current = null;
    settingsFocusRef.current = { binding: focusBinding, open: false };
    setSettingsOpen(false);
    return true;
  };
  const selectPracticeRecord = (setId) => changePracticeContext(async () => {
    const selected = await practice.selectSet(setId);
    if (selected === true && focusIdentity.current === focusBinding) {
      generationSetupRef.current = null;
      settingsReturnRef.current = null;
      settingsFocusRef.current = null;
      setSettingsOpen(false);
      onSelectedSetChange?.(setId);
    }
    return selected;
  });
  useEffect(() => {
    if (strictEntry) return;
    onActiveSetChange?.(practice.selectedSet?.id ?? null);
  }, [strictEntry, practice.selectedSet?.id, onActiveSetChange]);
  const saveProtectedDrafts = () => {
    if (focusIdentity.current !== focusBinding || issueCheckpoints.current.binding !== focusBinding) return false;
    let saved = true;
    if (practice.draftDirty) saved = practice.saveDraft() && saved;
    for (const controller of issueCheckpoints.current.controllers.values()) {
      if (controller.draftDirty) saved = controller.saveDraft() && saved;
    }
    setNavigationNotice(saved ? "原账号草稿已可靠保存在本机；仍需只读核对账号与原记录关联，没有向服务器提交。"
      : "原草稿尚未可靠读回，请恢复浏览器存储后再试；当前文字和原提交标识仍保留。没有向服务器提交。");
    return saved;
  };
  const jumpToQuestion = (questionId, filter = "all") => {
    if (focusIdentity.current !== focusBinding) return;
    if (filter !== feedbackFilter && changePracticeContext(() => true) === false) return;
    setActiveQuestionId(questionId);
    setFeedbackFilter(filter);
    window.requestAnimationFrame(() => {
      if (focusIdentity.current !== focusBinding) return;
      const target = Array.from(contentRef.current?.querySelectorAll("article[id]") ?? []).find((element) => element.id === `practice-question-${questionId}`);
      target?.focus({ preventScroll: true });
      target?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    });
  };
  useLayoutEffect(() => {
    if (initialQuestionId && questions.some((question) => question.id === initialQuestionId) && !practice.loading
      && (!strictEntry || originalIssues.selected?.id === initialIssueId)) jumpToQuestion(initialQuestionId);
  }, [focusBinding, initialQuestionId, practice.selectedSet?.id, practice.loading, originalIssues.selected?.id, strictEntry]);

  if (strictEntry) {
    const issue = originalIssues.selected;
    const saved = issue?.snapshot;
    const index = questions.findIndex((question) => question.id === initialQuestionId);
    const result = saved?.reference_visible ? saved.attempt?.result : null;
    const reference = saved?.reference_visible ? result?.reference_answer ?? saved.question.reference_answer : null;
    const failure = practice.error || (!issue ? originalIssues.error : "") || (!originalIssues.supported ? "当前接口不支持读取原核对记录，没有打开其他练习。" : "");
    const reading = practice.loading || originalIssues.detailLoading;
    return <div ref={contentRef} {...guardProps} className="workspace-practice @container mx-auto flex w-full max-w-3xl flex-col gap-5 pb-16 pt-2 @[600px]:gap-6">
      <header className="flex flex-col gap-2">
        <h2 style={{ fontFamily: "var(--font-editorial)" }} className="text-[24px] font-semibold leading-snug tracking-[-0.02em] text-strong @[600px]:text-[28px]">回到当时的疑问</h2>
        <p className="text-[13px] leading-relaxed text-subtle">这里查看记录时的原题、原作答和已显示的评阅。历史练习保持只读；你仍可明确选择操作，继续核对这一条疑问。</p>
        <p className="text-xs leading-relaxed text-faint">不会读取或覆盖作答草稿，不恢复任务，不调用 AI，也不改变成绩或复习资格。</p>
      </header>
      {failure ? <div role="alert" className="rounded-xl border border-warning-border bg-warning-subtle p-4 text-sm leading-relaxed text-warning"><p>{failure}</p>
        <button type="button" onClick={() => practice.selectedSet && originalIssues.confirmed ? void originalIssues.inspect(initialIssueId) : void practice.refresh()}
          disabled={reading || originalIssues.navigationPending || originalIssues.draftDirty} className={`${BUTTON_CLASS} mt-3`}>重新读取原记录</button>
      </div> : null}
      {reading ? <p role="status" className="flex items-center gap-2 text-sm text-subtle"><LoaderCircle size={16} className="animate-spin" />正在读取原题、原作答与核对记录…</p> : null}
      {!failure && !reading && practice.selectedSet && !originalIssues.confirmed ? <p role="alert" className="text-sm leading-relaxed text-warning">原记录的账号、题目或来源关联尚未确认，没有显示其他作答。</p> : null}
      {saved && !failure ? <article id={`practice-question-${saved.question.id}`} tabIndex={-1} aria-label={`第 ${index + 1} 题原记录 · ${getPracticeQuestionTypeLabel(saved.question)}`}
        className="scroll-mt-4 border-t border-line-soft py-5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30">
        <p className="text-[13px] font-medium text-faint">第 {index + 1} 题 · {getPracticeQuestionTypeLabel(saved.question)} · 来源版本 {saved.practice.source_version}</p>
        <div className="mt-2.5 text-[18px] font-medium leading-relaxed text-strong @[600px]:text-[20px]"><WorkspaceMarkdownMessage content={saved.question.prompt} /></div>
        {saved.question.options?.length ? <ul className="mt-3 space-y-2 text-[15px] leading-relaxed text-body">{saved.question.options.map((option) => <li key={option.id} className="whitespace-pre-wrap">{option.id}. {option.text}</li>)}</ul> : null}
        <div className="mt-5 rounded-xl border border-line-soft bg-sunken/65 px-4 py-3.5"><p className="text-[13px] font-medium text-faint">当时提交的回答</p>
          <p className="mt-2 whitespace-pre-wrap break-words text-[15px] leading-relaxed text-body">{saved.attempt ? formatPracticeAnswer(saved.question, saved.attempt.answer) : "记录时尚未提交作答"}</p>
        </div>
        {result ? <div className="mt-5"><p className="text-[13px] font-medium text-faint">当时已显示的评阅（仅供追溯）</p><div className="mt-2 text-[15px] leading-relaxed text-body"><WorkspaceMarkdownMessage content={result.feedback || "原评阅未提供文字反馈"} /></div></div>
          : <p className="mt-4 text-xs leading-relaxed text-faint">记录时尚无已显示的完整评阅，不会用后来生成的答案或评阅补上。</p>}
        {reference ? <WorkspaceDisclosure label="当时的参考回答" icon={BookOpen} variant="reference" className="mt-4 rounded-xl border border-line-soft bg-accent/[0.03] px-4 py-3"><div className="text-[15px] leading-relaxed text-subtle"><WorkspaceMarkdownMessage content={reference} /></div></WorkspaceDisclosure> : null}
        {result?.citations?.length ? <PracticeSourceReferences citations={result.citations} onOpenCitationReference={onOpenCitationReference} /> : null}
        <PracticeIssuePanel controller={originalIssues} index={index} onOpenPracticeIssueEntry={onOpenPracticeIssueEntry ? (entry) => {
          if (focusIdentity.current === focusBinding) return onOpenPracticeIssueEntry?.(entry);
          return false;
        } : undefined} />
      </article> : null}
    </div>;
  }

  if (!selectedVideo) {
    return <div className="mx-auto flex w-full max-w-3xl flex-col gap-4 pb-16">
      <WorkspaceStateBlock title="先选择一个视频" description="学习检验会根据这个视频的内容出题，并提供可回看的来源。目前不混合多个视频评分。" dashed />
      {videos.map((video) => <button key={video.id} type="button" onClick={() => onOpenVideo?.(video.id)} className={`${BUTTON_CLASS} justify-between text-left`}><span>{video.title}</span><GraduationCap size={16} /></button>)}
    </div>;
  }

  if (!strictEntry && practice.missingLinkedRecordId && !practice.loading) {
    return <div ref={contentRef} {...guardProps} className="workspace-practice @container mx-auto flex w-full max-w-3xl flex-col gap-5 pb-16 pt-2">
      <section role="status" aria-label="未找到链接指向的练习记录" className="flex flex-col items-center gap-3 rounded-[10px] border border-line bg-surface px-6 py-12 text-center">
        <FileX size={20} strokeWidth={1.6} aria-hidden="true" className="text-faint" />
        <div className="space-y-1">
          <h2 className="text-[15px] font-medium text-strong">这条练习记录已删除或不在当前课节</h2>
          <p className="text-[13px] leading-relaxed text-subtle">链接指向的练习记录已删除或不属于当前课节，没有自动打开其他练习或写入其他课程。</p>
        </div>
        <button
          type="button"
          onClick={() => onDismissMissingPracticeRecord?.()}
          className="mt-1 inline-flex min-h-9 items-center justify-center rounded-lg border border-line px-3.5 py-1.5 text-[13px] font-medium text-strong transition-colors duration-150 hover:border-line-strong hover:bg-sunken focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/40"
        >
          查看当前课节练习
        </button>
      </section>
    </div>;
  }

  const generate = () => {
    if (blocked || !rangeValid || !availableQuestionTypes.length) return;
    return changePracticeContext(() => {
      if (!practice.selectedSet) setSettingsOpen(true);
      generationSetupRef.current = { binding: focusBinding, previousSetId: practice.selectedSet?.id ?? null };
      return practice.generate({
        question_count: questionCount,
        question_types: availableQuestionTypes,
        difficulty,
        ...(rangeEnabled ? { start_seconds: Number(startSeconds), end_seconds: Number(endSeconds) } : {}),
      });
    });
  };

  const settingsVisible = !practice.selectedSet || settingsOpen;
  const setFailed = practice.selectedSet?.status === "failed";
  const setCancelled = practice.selectedSet?.status === "cancelled";
  const emptySet = Boolean(practice.selectedSet) && !questions.length;
  const formattedStart = formatPracticeTimestamp(startSeconds);
  const formattedEnd = formatPracticeTimestamp(endSeconds);
  const formattedDuration = formatPracticeTimestamp(durationSeconds);
  const hasRecordNavigation = practice.sets.length > 0 || Boolean(practice.selectedSet);
  const setupHeading = practice.selectedSet ? "创建新练习" : "创建练习";
  const setupDescription = practice.selectedSet
    ? "设置下一组题目；上一组练习、作答与反馈会保留。"
    : "根据当前视频生成一组练习题，完成后可查看反馈与原文出处。";
  const sectionHeading = settingsVisible ? setupHeading : showResults ? "练习回顾" : historyOnly ? "查看已提交的作答"
    : setFailed ? "出题未完成" : setCancelled ? "出题已取消" : emptySet ? "暂无可作答题目" : "试着讲清楚";
  const sectionDescription = settingsVisible ? setupDescription : showResults ? "从需要巩固的题目开始，回到原文，再讲一次。" : historyOnly ? "这里保留当时提交的原始答案，不会覆盖当前草稿。" : "先按自己的理解回答，再通过反馈和原文出处查漏补缺。";
  const returnPracticeLabel = showResults ? "返回练习回顾" : historyOnly ? "返回提交记录" : setFailed || setCancelled ? "返回记录详情" : "返回当前练习";
  const generatedSetStopped = generationSetupRef.current?.binding === focusBinding && practice.selectedSet
    && practice.selectedSet.id !== generationSetupRef.current.previousSetId && ["failed", "cancelled"].includes(practice.selectedSet.status);
  const selectedSetError = practice.selectedSet?.error || (generatedSetStopped && practice.selectedSet.status === "failed" ? "这次出题未完成。设置已保留，可重新生成。" : "");
  const questionNavigation = <section className="workspace-practice-navigation flex min-w-0 flex-col gap-2 border-b border-line-soft pb-3 @[600px]:flex-row @[600px]:items-center @[600px]:justify-between @[600px]:gap-4" aria-label="练习导航">
    <div className={showResults && feedbackFilter === "all" ? "sr-only" : "flex min-w-0 flex-wrap items-center gap-2.5 text-[13px] text-subtle"}>
      <h3 className="font-medium">{showResults ? feedbackFilter === "all" ? "逐题回顾" : feedbackFilter === "review" ? "需要复核的题目" : feedbackFilter === "practice" ? "值得再练的题目" : "要点完整的题目" : historyOnly ? "提交记录" : "作答进度"}</h3>
      <span className="tabular-nums text-strong">{showResults ? `${visibleFeedback.length} 题` : `${historyOnly ? submittedCount : answeredCount} / ${questions.length}`}</span>
      {showResults && feedbackFilter !== "all" ? <button type="button" className={`min-h-10 text-accent hover:underline ${FOCUS_OUTLINE_CLASS}`} onClick={() => changePracticeContext(() => setFeedbackFilter("all"))}>显示全部</button> : null}
    </div>
    <nav className="practice-question-navigation flex min-w-0 flex-wrap items-center gap-1.5" aria-label="题号导航">{questions.map((question, index) => {
      const result = feedbackById.get(question.id);
      const answerStatus = showResults ? resultStatus(question) : null;
      const complete = answerStatus ? answerStatus.status === "graded" : historyOnly ? Boolean(serializePracticeAnswer(question, result?.answer)) : Boolean(serializePracticeAnswer(question, practice.answers[question.id]));
      const status = answerStatus ? ({ unanswered: "未作答", graded: needsPractice(question) ? "已评阅 · 待巩固" : "要点完整", needs_review: "需要复核", stale: "课程已更新", not_ready: "评阅未完成" })[answerStatus.status] : complete ? "已作答" : "未作答";
      const resultState = !showResults ? undefined : answerStatus.status === "unanswered" ? "unanswered"
        : ["needs_review", "stale", "not_ready"].includes(answerStatus.status) ? "review"
          : needsPractice(question) ? "practice" : "complete";
      const statusId = `${navigationId}-question-${index}-status`;
      return <button key={question.id} type="button" onClick={() => jumpToQuestion(question.id)} aria-label={`跳到第 ${index + 1} 题`} aria-describedby={statusId} aria-current={activeQuestionId === question.id ? "step" : undefined} title={`第 ${index + 1} 题 · ${status}`} data-answered={complete} data-result-state={resultState} className={`practice-question-index inline-flex min-h-10 min-w-10 shrink-0 items-center justify-center rounded-lg px-2.5 py-1.5 text-[13px] transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30 ${activeQuestionId === question.id ? "bg-muted font-medium text-strong" : "text-subtle hover:bg-sunken hover:text-strong"}`}>
        <span className={`shrink-0 tabular-nums ${complete ? "font-medium text-strong" : ""}`}>{index + 1}</span><span id={statusId} className="sr-only">{status}</span>
      </button>;
    })}</nav>
  </section>;
  return <div ref={contentRef} {...guardProps} data-practice-view={settingsVisible ? "setup" : showResults ? "review" : "answer"} className="workspace-practice @container mx-auto flex w-full max-w-3xl flex-col gap-5 pb-16 pt-2 @[600px]:gap-6">
    <header className="practice-page-header">
      <h2 className="text-[24px] font-semibold leading-snug tracking-[-0.02em] text-strong @[600px]:text-[28px]">{sectionHeading}</h2>
      <div className="practice-page-actions">
        {practice.selectedSet && (settingsOpen || !showResults) ? <button ref={settingsToggleRef} type="button" onClick={settingsOpen ? closePracticeSettings : openPracticeSettings} disabled={blocked} aria-expanded={settingsOpen} aria-controls={settingsVisible ? `${navigationId}-practice-setup` : undefined} className={`practice-text-action ${FOCUS_OUTLINE_CLASS}`}>{settingsOpen ? returnPracticeLabel : "换题练习"}</button> : null}
      </div>
      {settingsVisible ? <p className="practice-page-description">{sectionDescription}</p> : null}
      {!settingsVisible ? <div className="practice-header-help">
        <WorkspaceDisclosure label={<><span aria-hidden="true">说明</span><span className="sr-only">练习说明与 AI 使用</span></>} icon={Info} className="practice-help-disclosure practice-intro-help min-w-0">
          <div className="max-w-2xl border-l-2 border-line pl-3">
            <p>{showResults ? "从需要巩固的题目开始，回到原文，再用自己的话解释一次。" : historyOnly ? "这里保留当时提交的原始答案，不会覆盖你正在写的草稿。" : "先不看答案，完成选择或用自己的话作答。提交后再查看反馈、遗漏要点和原文出处。"}</p>
            <p className="mt-2">练习反馈用于辅助复习，不代表考试成绩或精确掌握程度。出题和简答评阅会调用你配置的 AI 服务；选择题按答案规则评分。</p>
          </div>
        </WorkspaceDisclosure>
      </div> : null}
    </header>
    {navigationNotice ? <p role="status" className="rounded-xl border border-warning-border bg-warning-subtle px-4 py-3 text-[13px] leading-relaxed text-warning">{navigationNotice}</p> : null}
    {practice.scopeBlocked ? <section role="alert" aria-label="原练习的账号关联待核对" className="rounded-xl border border-warning-border bg-warning-subtle p-4 text-sm leading-relaxed text-warning">
      <p>{practice.error || "当前接口的账号或工作区关联尚未确认。"}</p>
      <p className="mt-2 text-xs">原编辑页暂时隐藏，草稿和原提交标识仍保留。这里只读核对原账号、原题集与原作答，不会切换题目、恢复其他请求或调用 AI。</p>
      <div className="mt-3 flex flex-wrap gap-2"><button type="button" disabled={practice.loading || practice.busy} onClick={() => void practice.refresh({ ownerOnly: true })} className={BUTTON_CLASS}>只读核对账号与原练习</button>
        <button type="button" disabled={practice.busy} onClick={saveProtectedDrafts} className={BUTTON_CLASS}>重试保存原草稿（仅本地）</button></div>
    </section> : null}
    <div hidden={practice.scopeBlocked} className="practice-content flex min-w-0 flex-col gap-5 @[600px]:gap-6">

    <div className="practice-content-main flex min-w-0 flex-col gap-5 @[600px]:gap-6">

    {hasRecordNavigation ? <div id={`${navigationId}-records`} className="practice-records min-w-0">
      <label className="practice-records-select flex min-w-0 items-center gap-2">
        <span className="practice-records-label shrink-0 text-xs font-medium text-subtle">练习记录</span>
        <span className="practice-records-control relative min-w-0 flex-1">
          <select aria-label="选择练习记录" value={practice.selectedSet?.id ?? ""} disabled={blocked || practice.loading} onChange={(event) => void selectPracticeRecord(event.target.value)} className={`h-9 w-full min-w-0 appearance-none rounded-lg border border-line-soft bg-surface px-3 pr-8 text-[13px] text-body outline-none transition hover:border-line focus:border-accent/35 disabled:opacity-50 ${FOCUS_OUTLINE_CLASS}`}>
            {practice.sets.map((entry) => <option key={entry.id} value={entry.id}>{formatPracticeSetOption(entry)}</option>)}
          </select>
          <ChevronDown size={14} strokeWidth={1.7} aria-hidden="true" className="pointer-events-none absolute right-2.5 top-1/2 -translate-y-1/2 text-faint" />
        </span>
      </label>
      <button type="button" onClick={() => changePracticeContext(() => practice.refresh())} disabled={blocked || practice.loading} className={`practice-records-refresh inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-lg text-faint transition hover:bg-sunken hover:text-body disabled:opacity-50 ${FOCUS_OUTLINE_CLASS}`} aria-label="刷新练习记录"><RefreshCw size={14} /></button>
      {practice.selectedSet?.attempts?.length ? <WorkspaceDisclosure label={`作答记录 · ${practice.selectedSet.attempts.length}`} className={`practice-records-history ${settingsVisible ? "practice-records-history--hidden" : ""}`}><label className="mt-1 flex min-w-0 flex-wrap items-center gap-2 text-xs text-subtle"><span className="shrink-0">历史作答</span><span className="relative min-w-0 flex-1 max-w-full"><select aria-label="选择作答记录" aria-describedby={`${navigationId}-history-time`} value={practice.attempt?.id ?? ""} disabled={blocked || practice.loading} onChange={(event) => changePracticeContext(() => event.target.value ? practice.showAttempt(event.target.value) : practice.continueDraft())} className={`${SELECT_CLASS} min-w-0 overflow-hidden text-ellipsis text-[13px]`}><option value="">{practice.hasDraft ? "继续草稿" : "新一轮作答"}</option>{practice.selectedSet.attempts.map((item, index) => <option key={item.id} value={item.id}>{formatPracticeSubmissionTime(item, index)} · {item.status === "failed" ? "评阅失败 · 答案已保留" : item.status === "cancelled" ? "已取消 · 答案已保留" : ["queued", "running", "retrying"].includes(item.status) ? "评阅中" : item.score == null ? "未完整评分" : `${item.score}/${item.max_score}`}</option>)}</select><ChevronDown size={14} strokeWidth={1.7} aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-faint" /></span></label><p id={`${navigationId}-history-time`} className="mt-2 text-xs leading-relaxed text-faint">{PRACTICE_SUBMISSION_TIME_NOTE}</p></WorkspaceDisclosure> : null}
    </div> : null}

    {settingsVisible ? <section ref={settingsRef} tabIndex={-1} id={`${navigationId}-practice-setup`} className={`practice-setup scroll-mt-4 ${FOCUS_OUTLINE_CLASS}`} aria-label="出题设置">
      {!practice.questionTypesSupported ? <p role="status" className="mb-6 rounded-xl border border-warning-border bg-warning-subtle p-3 text-xs leading-relaxed text-warning">当前后端服务尚未启用混合题型，本次只能生成简答题。升级并重启后端后可选择单选、多选；已有练习与草稿不受影响。</p> : null}
      <div className="practice-config">
        <div className="grid grid-cols-[minmax(0,1.2fr)_minmax(0,0.8fr)] gap-4">
          <label className="text-sm font-medium text-body">难度<span className="relative mt-2.5 block"><select value={difficulty} onChange={(event) => setDifficulty(event.target.value)} disabled={blocked} className={SELECT_CLASS}><option value="basic">基础 · 概念</option><option value="intermediate">进阶 · 解释</option><option value="advanced">挑战 · 应用</option></select><ChevronDown size={14} aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-faint" /></span></label>
          <label className="text-sm font-medium text-body">题数<span className="relative mt-2.5 block"><select value={questionCount} onChange={(event) => setQuestionCount(Number(event.target.value))} disabled={blocked} className={SELECT_CLASS}>{Array.from({ length: 8 }, (_, index) => index + 3).map((count) => <option key={count} value={count}>{count} 道题</option>)}</select><ChevronDown size={14} aria-hidden="true" className="pointer-events-none absolute right-3 top-1/2 -translate-y-1/2 text-faint" /></span></label>
        </div>
        <fieldset disabled={blocked}><legend className="text-sm font-medium text-body">题型 <span className="ml-2 text-xs font-normal text-faint">至少选 1 种</span></legend><div className="practice-type-options">{PRACTICE_QUESTION_TYPES.map((type) => {
          const selected = availableQuestionTypes.includes(type.id);
          const typeDisabled = blocked || !practice.supportedQuestionTypes.includes(type.id) || availableQuestionTypes.length === 1 && selected;
          return <label key={type.id} className={`practice-type-option ${typeDisabled ? "cursor-not-allowed opacity-55" : "cursor-pointer"}`}><input type="checkbox" aria-label={type.label} checked={selected} disabled={typeDisabled} onChange={(event) => setQuestionTypes((previous) => DEFAULT_PRACTICE_QUESTION_TYPES.filter((value) => value === type.id ? event.target.checked : previous.includes(value)))} className={`h-4 w-4 shrink-0 accent-accent ${FOCUS_OUTLINE_CLASS}`} /><span className="whitespace-nowrap">{type.label}</span>{selected ? <span className="practice-type-count" aria-hidden="true">{questionTypePlan.find(item => item.id === type.id)?.count ?? 0}</span> : null}</label>;
        })}</div></fieldset>
        <div className="practice-range">
          <label className="flex min-h-10 cursor-pointer items-center gap-3 text-sm text-subtle"><input type="checkbox" aria-label="只练习一段视频" checked={rangeEnabled} onChange={(event) => setRangeEnabled(event.target.checked)} disabled={blocked} className={`h-4 w-4 shrink-0 accent-accent ${FOCUS_OUTLINE_CLASS}`} /><span>只练习一段视频</span></label>
          {rangeEnabled ? <>
            <div className="mt-3 grid grid-cols-2 gap-3"><label className="text-xs font-medium text-subtle">开始时间（秒）<input ref={rangeStartRef} type="number" min="0" max={durationSeconds ?? undefined} step="any" value={startSeconds} onChange={(event) => setStartSeconds(event.target.value)} disabled={blocked} aria-invalid={rangeError ? true : undefined} aria-describedby={rangeError ? `${navigationId}-range-error` : undefined} className={`${CONTROL_CLASS} mt-1.5`} /></label><label className="text-xs font-medium text-subtle">结束时间（秒）<input type="number" min="0" max={durationSeconds ?? undefined} step="any" value={endSeconds} onChange={(event) => setEndSeconds(event.target.value)} disabled={blocked} aria-invalid={rangeError ? true : undefined} aria-describedby={rangeError ? `${navigationId}-range-error` : undefined} className={`${CONTROL_CLASS} mt-1.5`} /></label></div>
            <p className="mt-2 text-xs leading-relaxed text-subtle">{durationSeconds != null ? `视频总时长：${durationSeconds} 秒。练习范围不能超出视频。` : "视频时长暂未知，请按实际内容选择范围；服务会在出题前按实际时长再次校验。"}</p>
            {!rangeError && formattedStart && formattedEnd ? <p className="mt-1 text-xs tabular-nums text-faint">已选片段：{formattedStart} – {formattedEnd}{formattedDuration ? `（总长 ${formattedDuration}）` : ""}</p> : null}
          </> : null}
        </div>
      </div>
      {rangeError ? <p id={`${navigationId}-range-error`} role="alert" className="mb-4 text-sm leading-relaxed text-danger">{rangeError}</p> : null}
      <div className="practice-setup-actions">
        <WorkspaceDisclosure label="出题与评分说明" className="practice-help-disclosure min-w-0">
          <p className="mb-2">{planLabel}</p>
          <p>{includesChoiceTypes ? "出题和简答评阅会调用你配置的 AI 服务；选择题按本组答案规则评分。" : "出题和简答评阅会调用你配置的 AI 服务。"}</p>
          {includesChoiceTypes ? <><p className="mt-2">{CHOICE_SCORING_RULE}</p><p className="mt-1">选择题生成后会校验答案与出处。</p></> : null}
        </WorkspaceDisclosure>
        <button type="button" onClick={() => void generate()} disabled={blocked || !rangeValid || !availableQuestionTypes.length} className={`inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-accent px-5 py-2.5 text-sm font-semibold text-on-accent transition hover:brightness-95 disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS_OUTLINE_CLASS}`}><span>{practice.selectedSet ? "生成一组新题" : "生成练习题"}</span><ArrowRight size={15} aria-hidden="true" /></button>
      </div>
    </section> : null}

    {practice.error ? <div role="alert" className="rounded-xl border border-danger/25 bg-danger-subtle px-4 py-3 text-sm text-danger"><p>{practice.error}</p>{!hasRecordNavigation && !practice.requestRecovery && !practice.resultRecovery && !practice.job ? <button type="button" onClick={() => void practice.refresh()} disabled={practice.loading || practice.busy} className={`${BUTTON_CLASS} mt-3`}>重新读取练习</button> : null}</div> : null}
    {practice.notice ? <p role="status" className="rounded-xl border border-line bg-muted px-4 py-3 text-sm text-subtle">{practice.notice}</p> : null}
    {practice.operationStorageBlocked ? <div role="status" className="rounded-xl border border-warning-border bg-warning-subtle px-4 py-3 text-xs leading-relaxed text-warning"><p>原恢复记录尚未可靠读回。恢复浏览器存储后可核对或重试保存同一记录；不会重新出题、评阅或更换原提交标识。</p>
      <button type="button" onClick={practice.recheckOperationStorage} disabled={practice.busy || practice.loading || practice.cancellingJob || practice.recoveringResult} className={`${BUTTON_CLASS} mt-2`}>重新核对本地恢复记录</button>
    </div> : null}
    {practice.draftNotice && practice.viewMode === "draft" ? <div role="status" className="rounded-xl border border-warning-border bg-warning-subtle px-4 py-3 text-xs leading-relaxed text-warning"><p>{practice.draftNotice}</p>
      {practice.draftDirty ? <button type="button" onClick={practice.saveDraft} disabled={blocked} className={`${BUTTON_CLASS} mt-2`}>重试保存作答草稿</button> : null}
    </div> : null}
    {practice.requestRecovery ? <section aria-label="恢复原练习请求" className="rounded-2xl border border-warning-border bg-warning-subtle p-4 text-sm text-body">
      <h3 className="font-semibold">{practice.requestRecovery.id ? "原任务同步已暂停" : practice.requestRecovery.phase === "rejected" ? "原请求已被拒绝" : "原请求等待确认"}</h3>
      <p role="status" className="mt-2 text-xs leading-relaxed text-subtle">{practice.requestRecovery.message || "原请求和作答仍保留。请先恢复，不要再次出题或提交新答案。"}</p>
      <p className="mt-2 text-xs leading-relaxed text-faint">{practice.requestRecovery.kind === "generate" ? "原出题设置" : "原作答内容"}已冻结。恢复不会更换请求标识或使用当前页面的新设置。</p>
      {practice.requestRecovery.payload ? <p className="mt-2 text-xs leading-relaxed text-subtle">{practice.requestRecovery.kind === "generate"
        ? `原请求：${practice.requestRecovery.payload.question_count ?? "—"} 道题 · ${(practice.requestRecovery.payload.question_types ?? ["short_answer"]).map((type) => getPracticeQuestionTypeLabel({ type })).join("、")} · ${{ basic: "基础", intermediate: "进阶", advanced: "挑战" }[practice.requestRecovery.payload.difficulty] ?? "原定难度"}`
        : `原提交：${practice.requestRecovery.payload.answers?.filter((answer) => typeof answer.answer === "string" && answer.answer.trim()).length ?? 0} 题已作答，所有原始答案均已保留。`}</p> : null}
      {!practice.requestRecovery.id && !practice.supportsRequestLookup ? <p className="mt-2 text-xs leading-relaxed text-faint">当前服务不支持只读请求查询；可显式重发同一标识与原内容，由服务端核对原请求。</p> : null}
      <div className="mt-3 flex flex-wrap gap-2">
        {practice.requestRecovery.phase !== "rejected" && (practice.requestRecovery.id || practice.supportsRequestLookup) ? <button type="button" onClick={practice.checkOriginalRequest} disabled={practice.busy || practice.loading} className={BUTTON_CLASS}>{practice.busy ? "正在检查…" : practice.requestRecovery.id ? "重新检查原任务" : "检查原请求"}</button> : null}
        {!practice.requestRecovery.id && practice.requestRecovery.phase !== "rejected" ? <button type="button" onClick={practice.replayOriginalRequest} disabled={practice.busy || practice.loading} className={BUTTON_CLASS}>使用原请求恢复</button> : null}
        {practice.requestRecovery.phase === "rejected" ? <button type="button" onClick={() => setConfirmClearRequest(true)} disabled={practice.busy} className={BUTTON_CLASS}>清除本地请求记录</button> : null}
      </div>
    </section> : null}
    {practice.resultRecovery ? <section role="status" aria-label="恢复已提交结果" className="rounded-2xl border border-warning-border bg-warning-subtle p-4 text-sm text-body"><p className="font-semibold">{practice.resultRecovery.kind === "grade" ? "正在恢复已提交的评阅记录" : "正在恢复已提交的练习记录"}</p><p className="mt-2 text-xs leading-relaxed text-subtle">请求已经提交，只需要重新读取结果。作答和任务编号已保留；恢复期间不会再次调用 AI 评阅或出题。</p><button type="button" onClick={practice.retryResult} disabled={practice.recoveringResult} className={`${BUTTON_CLASS} mt-3`}>{practice.recoveringResult ? <LoaderCircle size={15} className="animate-spin" /> : <RefreshCw size={15} />}{practice.recoveringResult ? "正在读取…" : "重新读取反馈"}</button></section> : null}
    {(!settingsVisible || generatedSetStopped) && selectedSetError ? <p role="alert" className="rounded-xl border border-warning-border bg-warning-subtle px-4 py-3 text-sm text-warning">{selectedSetError}</p> : null}
    {(!settingsVisible || generatedSetStopped) && practice.selectedSet?.status === "cancelled" ? <p role="status" className="rounded-xl border border-line bg-muted px-4 py-3 text-sm text-subtle">{settingsVisible ? "这次出题已取消，设置、已有练习和草稿仍保留。需要继续时，可选择“生成一组新题”。" : "这次出题已取消，已有练习和草稿仍保留。需要重新出题时，请明确选择“换题练习”。"}</p> : null}
    {!settingsVisible && practice.attempt?.error ? <p role="alert" className="rounded-xl border border-warning-border bg-warning-subtle px-4 py-3 text-sm text-warning">{practice.attempt.error}；已保留作答，不会自动重新提交。</p> : null}
    {!settingsVisible && stale && !showResults ? <div role="status" className="practice-source-notice flex flex-wrap items-center justify-between gap-3 py-1 text-sm text-warning"><p className="min-w-0 flex-1 leading-relaxed">这份练习使用的课程内容已更新，旧题已停止评阅。草稿和历史反馈仍保留，请生成一组新题，不要将新旧得分直接比较。</p><button type="button" onClick={openPracticeSettings} disabled={blocked} className={`${BUTTON_CLASS} shrink-0 text-xs`}>去生成新题</button></div> : null}
    {practice.job && !practice.resultRecovery ? <div role="status" className="workspace-muted-panel flex flex-col gap-3 rounded-xl border px-4 py-3 text-sm text-subtle @[600px]:flex-row @[600px]:items-center @[600px]:justify-between"><div className="flex min-w-0 items-start gap-3"><LoaderCircle size={17} className="mt-0.5 shrink-0 animate-spin" /><div className="min-w-0"><p className="font-medium text-strong">{practice.jobDetail || (practice.job.kind === "generate" ? "正在生成练习题…" : "正在逐题评阅…")}</p><p className="mt-1 text-xs text-faint">{practice.navigationPending ? "原提交、停止请求或恢复记录尚待确认，请保持此页并核对原记录。不会自动再次提交。" : "可以离开页面，稍后回来会按原任务编号恢复记录。请勿重复提交。"}</p></div></div>{practice.cancellableJobId ? <button type="button" onClick={() => setConfirmCancelJob({ id: practice.cancellableJobId, retry: false })} disabled={practice.cancellingJob} className={`${BUTTON_CLASS} shrink-0 self-start @[600px]:self-center`}>{practice.cancellingJob ? "正在核验停止请求…" : "停止当前练习任务"}</button> : null}</div> : practice.cancellableJobId ? <button type="button" onClick={() => setConfirmCancelJob({ id: practice.cancellableJobId, retry: false })} disabled={practice.cancellingJob} className={`${BUTTON_CLASS} self-start`}>{practice.cancellingJob ? "正在核验停止请求…" : "停止当前练习任务"}</button> : null}
    {practice.retryCancelJobId ? <div className="rounded-xl border border-warning-border bg-warning-subtle p-3 text-xs text-subtle"><p>服务器当前确认原任务仍在运行且尚未收到停止请求。可以明确再次停止同一任务，不会重新出题或评阅。</p><button type="button" onClick={() => setConfirmCancelJob({ id: practice.retryCancelJobId, retry: true })} disabled={practice.cancellingJob} className={`${BUTTON_CLASS} mt-2`}>再次请求停止</button></div> : null}
    {practice.cancelRequested ? <p role="status" className="text-xs leading-relaxed text-subtle">停止请求已记录，正在核验最终状态；原作答和请求编号仍保留。已送达模型的调用不一定能中断，也不保证退费。</p> : null}
    {practice.loading ? <p role="status" className="flex items-center gap-2 text-sm text-subtle"><LoaderCircle size={16} className="animate-spin" />正在读取练习…</p> : null}

    {practice.selectedSet ? <div hidden={settingsVisible} className={`flex min-w-0 flex-col gap-5 @[600px]:gap-6 ${showResults ? "practice-review-body" : ""}`}>
      {Array.isArray(practice.selectedSet.variant_origin?.points) ? <div className="rounded-lg border-l-2 border-accent/25 bg-sunken/40 px-3 py-2 text-xs leading-relaxed text-faint"><p>这组变式关联“{practice.selectedSet.variant_origin.title}”的 {practice.selectedSet.variant_origin.points.length} 个薄弱点；原题与原作答分别保留。</p>{practice.sets.some((item) => item.id === practice.selectedSet.variant_origin.set_id) ? <button type="button" disabled={blocked} onClick={() => changePracticeContext(() => practice.selectSet(practice.selectedSet.variant_origin.set_id, { attemptId: practice.selectedSet.variant_origin.attempt_id, mode: "history" }))} className="mt-1 min-h-10 text-accent underline disabled:opacity-50">查看关联的原作答</button> : <p className="mt-1">原题已不在当前可用记录中，关联编号仍保留。</p>}</div> : null}
      {(showResults || historyOnly) && practice.attempt ? <PracticeTransferComparison practiceSet={practice.selectedSet} attempt={practice.attempt} seriesId={seriesId} videoId={selectedVideo.id} onOpenCitationReference={onOpenCitationReference} /> : null}
      {historyOnly && practice.attempt ? <section aria-label="已提交作答" className="border-l-2 border-line-strong bg-muted/30 px-4 py-3"><h3 className="text-sm font-semibold text-strong">{practice.attempt.status === "failed" ? "这次评阅未完成" : practice.attempt.status === "cancelled" ? "这次评阅已取消" : "这次作答已提交"}</h3><p className="mt-2 text-xs leading-relaxed text-subtle">下面展示的是该次提交的原始答案，只读保存。要继续修改，请回到独立草稿；重新提交会再次调用 AI。</p><button type="button" onClick={() => changePracticeContext(practice.continueDraft)} disabled={blocked} className={`${BUTTON_CLASS} mt-3`}>{practice.hasDraft ? "继续草稿" : "开始新作答"}</button></section> : null}
      {showResults ? <>
        <section className="practice-result-summary" aria-label="评阅结果">
          <div className="practice-result-heading"><h3 className="font-medium leading-relaxed text-strong">{reviewCount ? `${reviewCount} 题需要复核` : practiceCount ? `${practiceCount} 题值得再练一次` : "本次要点完整"}</h3><span className={stale || reviewCount ? "sr-only" : "text-[13px] tabular-nums text-subtle"}>{stale || reviewCount ? "先核对逐题反馈" : practice.attempt.score == null ? "暂无完整得分" : `参考得分 ${practice.attempt.score} / ${practice.attempt.max_score}`}</span>
          {stale ? <WorkspaceDisclosure label="课程内容已更新" className="practice-source-notice"><p role="status">这份练习使用的课程内容已更新，旧题已停止评阅。草稿和历史反馈仍保留，请生成一组新题，不要将新旧得分直接比较。历史反馈不作确定判断，请以逐题记录与原文为准。</p></WorkspaceDisclosure> : reviewRequired ? <p className="text-xs leading-relaxed text-warning">有题目证据不足或需要人工复核，请以逐题记录与原文为准。</p> : practice.attempt.score == null ? <p className="text-xs leading-relaxed text-subtle">还有题目未完成评阅，因此暂不显示总分。</p> : null}
          </div>
          <PracticeNextSteps seriesId={seriesId} videoId={selectedVideo.id} practiceSet={practice.selectedSet} attempt={practice.attempt}
            reviewCount={reviewCount} weakCount={weakCount} completeCount={completeCount} unansweredCount={practiceCount - weakCount} disabled={blocked} hasDraft={practice.hasDraft} compact
            onInspectReview={() => { const question = questions.find(needsReview); if (question) jumpToQuestion(question.id, "review"); }}
            onPracticeAgain={() => changePracticeContext(() => { practice.practiceAgain(); setFeedbackFilter("all"); })} onNewSet={openPracticeSettings} onGenerateVariant={(options) => changePracticeContext(() => practice.generateVariant(options))} />
        </section>
        <div>
        <div className="practice-review-tools">
          <div className="practice-feedback-filters">
            {practiceCount ? <button type="button" aria-pressed={feedbackFilter === "practice"} onClick={() => changePracticeContext(() => setFeedbackFilter(feedbackFilter === "practice" ? "all" : "practice"))} className={`min-h-10 flex-1 rounded-lg border px-3 py-2 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/25 ${feedbackFilter === "practice" ? "border-line bg-surface text-strong shadow-sm" : "border-transparent text-subtle hover:bg-surface/60"}`}><p className="flex items-center justify-between gap-2 text-[13px] font-medium"><span>待巩固</span><span className="font-semibold tabular-nums text-accent">{practiceCount}</span></p><p className="sr-only">包含未作答或仍有知识点可以补充的题目</p></button> : null}
            {reviewCount ? <button type="button" aria-pressed={feedbackFilter === "review"} onClick={() => changePracticeContext(() => setFeedbackFilter(feedbackFilter === "review" ? "all" : "review"))} className={`min-h-10 flex-1 rounded-lg border px-3 py-2 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/25 ${feedbackFilter === "review" ? "border-line bg-surface text-strong shadow-sm" : "border-transparent text-subtle hover:bg-surface/60"}`}><p className="flex items-center justify-between gap-2 text-[13px] font-medium"><span>需要复核</span><span className="font-semibold tabular-nums text-warning">{reviewCount}</span></p><p className="sr-only">只包含依据不足、来源变化或需要人工判断的题目</p></button> : null}
            <button type="button" aria-pressed={feedbackFilter === "complete"} onClick={() => changePracticeContext(() => setFeedbackFilter(feedbackFilter === "complete" ? "all" : "complete"))} className={`min-h-10 flex-1 rounded-lg border px-3 py-2 text-left transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/25 ${feedbackFilter === "complete" ? "border-line bg-surface text-strong shadow-sm" : "border-transparent text-subtle hover:bg-surface/60"}`}><p className="flex items-center justify-between gap-2 text-[13px] font-medium"><span>本次要点完整</span><span className="font-semibold tabular-nums text-accent">{completeCount}</span></p><p className="sr-only">保留已经讲清的思路与依据</p></button>
          </div>
        {questionNavigation}
        </div>
        {!visibleFeedback.length && feedbackFilter !== "all" ? <p role="status" className="rounded-xl border border-line-soft bg-sunken p-4 text-sm text-subtle">这一分类暂无题目。选择“显示全部”可查看本次全部反馈。</p> : null}
        <div className="divide-y divide-line-soft">
          {visibleFeedback.map(({ question, index }) => <PracticeFeedback key={question.id} question={question} index={index} result={feedbackById.get(question.id)} historical={Boolean(stale)} reviewRequired={stale || (practice.attempt?.needs_review && feedbackById.get(question.id)?.needs_review !== false)} sourceVersion={practice.selectedSet.source_version} seriesId={seriesId} videoId={selectedVideo.id} attemptId={practice.attempt?.id} practiceSet={practice.selectedSet} attempt={practice.attempt} onOpenCitationReference={onOpenCitationReference} onOpenCitationSeek={onOpenCitationSeek} mutationsBlocked={practice.scopeBlocked} onIssueCheckpoint={registerIssueCheckpoint} />)}
        </div>
        </div>
      </> : !questions.length ? <section aria-label={setFailed ? "出题未完成说明" : setCancelled ? "出题已取消说明" : "练习题目为空"} className="flex flex-col items-start gap-3 rounded-xl border border-line bg-surface px-5 py-6">
        <div className="space-y-1.5">
          <h3 className="text-[15px] font-medium text-strong">{setFailed ? "这组练习未能成功生成题目" : setCancelled ? "这组出题任务已取消" : "这组练习目前没有可作答的题目"}</h3>
          <p className="max-w-xl text-[13px] leading-relaxed text-subtle">{setFailed ? "可以调整题数、题型或选择更聚焦的视频片段后重新出题；如有其他练习记录，也可以在上方切换。" : setCancelled ? "未生成完整题目，已有其他练习与草稿不受影响。需要时可调整设置重新出题。" : "请刷新练习记录，或重新生成一组练习题。"}</p>
        </div>
        <button type="button" onClick={openPracticeSettings} disabled={blocked} className={`inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-inverse px-4 py-2 text-[13px] font-medium text-on-inverse transition hover:opacity-90 disabled:cursor-not-allowed disabled:opacity-50 ${FOCUS_OUTLINE_CLASS}`}>调整设置并重新出题<ArrowRight size={14} aria-hidden="true" /></button>
      </section> : <div>{questionNavigation}<div className="divide-y divide-line-soft">{questions.map((question, index) => <article id={`practice-question-${question.id}`} key={question.id} tabIndex={-1} aria-label={`第 ${index + 1} 题 · ${getPracticeQuestionTypeLabel(question)}`} className="scroll-mt-4 py-6 first:pt-5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30 @[600px]:py-7">
        <p className="text-[13px] font-medium text-faint">第 {index + 1} 题 · {getPracticeQuestionTypeLabel(question)} · {question.max_score ?? "—"} 分</p>
        <div className="mt-2.5 text-[18px] font-medium leading-relaxed text-strong @[600px]:text-[20px]"><WorkspaceMarkdownMessage content={question.prompt} /></div>
        {question.learning_objective ? <p className="mt-2 text-[13px] leading-relaxed text-faint">检验重点：{question.learning_objective}</p> : null}
        {historyOnly ? <div className="mt-4 border-l-2 border-line pl-3"><p className="text-[13px] text-faint">当时提交的回答</p><p className="mt-2 break-words whitespace-pre-wrap text-[15px] leading-relaxed text-body">{formatPracticeAnswer(question, feedbackById.get(question.id)?.answer)}</p></div> : <PracticeQuestionAnswer question={question} index={index} value={practice.answers[question.id]} onChange={(answer) => practice.updateAnswer(question.id, answer)} disabled={blocked} controlClass={CONTROL_CLASS} />}
        <PracticeIssuePanel seriesId={seriesId} videoId={selectedVideo.id} practiceSet={practice.selectedSet} question={question} index={index} attempt={historyOnly ? practice.attempt : null} mutationsBlocked={practice.scopeBlocked} onCheckpoint={registerIssueCheckpoint} />
      </article>)}</div></div>}
      {!showResults && !historyOnly && questions.length ? <div className="flex flex-col gap-4 border-t border-line py-5 @[600px]:flex-row @[600px]:items-center @[600px]:justify-between"><div className="min-w-0 flex-1"><p className="text-sm font-medium tabular-nums text-body">已作答 {answeredCount} / {questions.length} 题</p><p className="mt-1 text-xs text-faint">草稿保存在当前浏览器；未作答计未完成。</p><p className="mt-1 text-xs leading-relaxed text-faint">简答评阅会调用已配置 AI 服务；选择题按规则评分。</p>{hasChoiceQuestions ? <p className="mt-2 max-w-xl text-xs leading-relaxed text-subtle">{CHOICE_SCORING_RULE}</p> : null}{stale ? <p className="mt-1.5 text-xs leading-relaxed text-warning">当前题集对应旧版内容，无法再次提交评阅；可点击上方“去生成新题”重新出题。</p> : !answeredCount && !blocked && !practice.loading ? <p className="mt-1.5 text-xs leading-relaxed text-subtle">请至少完成 1 题后再提交查看反馈。</p> : null}</div><button type="button" onClick={() => changePracticeContext(practice.submit)} disabled={blocked || practice.loading || !answeredCount || stale} className="inline-flex min-h-10 shrink-0 items-center justify-center gap-2 rounded-lg bg-inverse px-5 py-2.5 text-sm font-medium text-on-inverse transition hover:opacity-88 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30 focus-visible:ring-offset-2 disabled:opacity-45"><Send size={15} />提交并查看反馈</button></div> : null}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line/70 pt-3"><h3 className="min-w-0 max-w-full break-words text-xs font-medium text-faint">{practice.selectedSet.title || "理解检验"}</h3><button type="button" onClick={() => changePracticeContext(() => setConfirmDelete(true))} disabled={blocked} className="inline-flex min-h-10 items-center gap-1.5 rounded-lg px-2 py-1 text-xs text-faint transition hover:bg-danger-subtle hover:text-danger focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/25 disabled:opacity-50"><Trash2 size={12} />删除这组练习</button></div>
    </div> : null}
    </div>
    <WorkspaceConfirmDialog open={confirmDelete} title="删除这组学习检验？" description="将删除题目和这组练习的作答记录，不会删除视频、概括或笔记。此操作不可撤销。" confirmLabel="删除练习" destructive pending={practice.busy} onConfirm={async () => { await changePracticeContext(practice.deleteSelectedSet); if (focusIdentity.current === focusBinding) { setConfirmDelete(false); onSelectedSetChange?.(null); } }} onCancel={() => setConfirmDelete(false)} />
    <WorkspaceConfirmDialog open={confirmClearRequest} title="清除被拒绝的本地请求记录？" description="仅清除本机保存的请求恢复记录，不会删除草稿、题目或服务器任务，也不会立即发起新请求。未知是否受理的请求不能这样清除。" confirmLabel="确认清除本地请求" pending={practice.busy} onConfirm={() => { if (practice.clearRejectedRequest()) setConfirmClearRequest(false); }} onCancel={() => setConfirmClearRequest(false)} />
    <WorkspaceConfirmDialog open={Boolean(confirmCancelJob)} title={confirmCancelJob?.retry ? "再次请求停止原任务？" : "停止当前练习任务？"} description="会先核验原任务，再请求停止。原作答和恢复记录会保留，确认服务器任务结束后才能继续。已发送给模型的调用可能无法立即中断，也不保证退费；如果任务刚好完成，将保留已完成结果。" confirmLabel="确认停止任务" pending={practice.cancellingJob} onConfirm={async () => { const target = confirmCancelJob; await practice.cancelJob(target?.id, target?.retry); if (focusIdentity.current === focusBinding) setConfirmCancelJob((current) => current === target ? null : current); }} onCancel={() => setConfirmCancelJob(null)} />
    </div>
  </div>;
}

function PracticeFeedback({ question, index, result, historical, reviewRequired, sourceVersion, seriesId, videoId, attemptId, practiceSet, attempt, onOpenCitationReference, onOpenCitationSeek, mutationsBlocked, onIssueCheckpoint }) {
  const { citations, aliases } = normalizePracticeCitations(result?.citations);
  const status = describePracticeResult(result, { stale: historical, needsReview: reviewRequired });
  const unanswered = status.unanswered;
  const notReady = status.status === "not_ready";
  const review = status.reviewRequired || notReady;
  const pointsNeedReview = review || (Array.isArray(result?.rubric_scores) && result.rubric_scores.some(point => point.needs_review
    || point.earned_points == null || ["contradicted", "insufficient"].includes(point.grounding?.assessment)));
  const statusLabel = unanswered ? "未作答" : historical ? "课程已更新 · 历史作答" : notReady ? "评阅未完成" : status.reviewRequired ? "需要复核" : status.hasScore ? `${result.score} / ${result.max_score ?? question.max_score}` : "评阅未完成";
  const historyQuestion = { ...question, question_type: result?.question_type ?? question.type, options: result?.options?.length ? result.options : question.options };
  const choice = getPracticeQuestionType(historyQuestion) !== "short_answer";
  return <article id={`practice-question-${question.id}`} tabIndex={-1} aria-label={`第 ${index + 1} 题反馈 · ${getPracticeQuestionTypeLabel(historyQuestion)}`} className="scroll-mt-4 py-6 first:pt-5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/30 @[600px]:py-7">
    <div className="flex flex-wrap items-center justify-between gap-2"><p className="text-[13px] font-medium text-faint">第 {index + 1} 题 · {getPracticeQuestionTypeLabel(historyQuestion)}</p><span className={`text-[13px] font-medium tabular-nums ${review ? "text-warning" : "text-subtle"}`}>{statusLabel}</span></div>
    <div className="mt-2.5 text-[18px] font-medium leading-relaxed text-strong @[600px]:text-[20px]"><WorkspaceMarkdownMessage content={question.prompt} /></div>
    <div className="mt-5 rounded-xl border border-line-soft bg-sunken/65 px-4 py-3.5"><p className="text-[13px] font-medium text-faint">你的回答</p><p className="mt-2 break-words whitespace-pre-wrap text-[15px] leading-relaxed text-body">{formatPracticeAnswer(historyQuestion, result?.answer)}</p></div>
    <PracticeGradingReview key={attemptId} question={historyQuestion} result={result} sourceVersion={sourceVersion} historical={historical} seriesId={seriesId} videoId={videoId} onOpenCitationReference={onOpenCitationReference} />
    {!unanswered ? <div className="mt-5 text-[15px] leading-relaxed text-body"><WorkspaceMarkdownMessage content={notReady ? "评阅尚未完成，请稍后再查看。" : result?.feedback || "评阅尚未完成，请稍后再查看。"} citations={citations} citationAliases={aliases} onOpenCitationReference={onOpenCitationReference} onOpenCitationSeek={onOpenCitationSeek} /></div> : null}
    {result?.correct_points?.length && !choice && !unanswered ? <div className="mt-4"><p className="flex items-center gap-1.5 text-[13px] font-medium text-subtle">{!pointsNeedReview ? <CheckCircle2 size={13} className="text-accent" /> : null}{pointsNeedReview ? "原评阅记录的要点（待核对）" : "已讲清的要点"}</p>
      <PracticeFeedbackPoints points={result.correct_points} rubric={result.rubric_scores} citations={citations} citationAliases={aliases} onOpenCitationReference={onOpenCitationReference} onOpenCitationSeek={onOpenCitationSeek} /></div> : null}
    {result?.missing_points?.length && !unanswered ? <div className="mt-4"><p className="text-[13px] font-medium text-warning">{pointsNeedReview ? "原评阅记录的遗漏（待核对）" : "建议补充"}</p>
      {pointsNeedReview ? <p className="mt-1 text-xs leading-relaxed text-subtle">这些是当时保存的评阅意见，不能直接作为当前补课要求或扣分依据。请先对照原题与课程出处核对。</p> : null}
      <PracticeFeedbackPoints points={result.missing_points} rubric={result.rubric_scores} citations={citations} citationAliases={aliases} onOpenCitationReference={onOpenCitationReference} onOpenCitationSeek={onOpenCitationSeek} /></div> : null}
    {!unanswered && result?.reference_answer ? <WorkspaceDisclosure label={review ? (historical ? "历史参考回答（课程已更新）" : "参考回答（待复核）") : "参考回答"} icon={BookOpen} variant="reference" className={`mt-5 rounded-xl border border-line-soft bg-accent/[0.03] px-4 py-3 ${review ? "workspace-disclosure--historical bg-sunken/50" : ""}`}><div className="text-[15px] leading-relaxed text-subtle"><WorkspaceMarkdownMessage content={result.reference_answer} citations={citations} citationAliases={aliases} onOpenCitationReference={onOpenCitationReference} onOpenCitationSeek={onOpenCitationSeek} /></div></WorkspaceDisclosure> : null}
    {choice && !unanswered ? <PracticeChoiceFeedback question={question} result={result} reviewRequired={review} onOpenCitationReference={onOpenCitationReference} onOpenCitationSeek={onOpenCitationSeek} /> : null}
    {!choice && !unanswered ? <PracticeRubricFeedback result={review && result ? { ...result, needs_review: true } : result} historical={historical} onOpenCitationReference={onOpenCitationReference} /> : null}
    {result?.citations?.length ? <PracticeSourceReferences citations={result.citations} onOpenCitationReference={onOpenCitationReference} /> : null}
    <PracticeIssuePanel seriesId={seriesId} videoId={videoId} practiceSet={practiceSet} question={question} index={index} attempt={attempt} mutationsBlocked={mutationsBlocked} onCheckpoint={onIssueCheckpoint} />
  </article>;
}
