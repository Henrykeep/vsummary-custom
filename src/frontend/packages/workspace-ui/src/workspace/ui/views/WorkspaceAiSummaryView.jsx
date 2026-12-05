import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { ChevronDown, FileText, LoaderCircle, PencilLine, Printer, RefreshCw, Save, SlidersHorizontal, Sparkles } from "lucide-react";

import { WorkspaceMarkdownMessage } from "../shared/WorkspaceMarkdownMessage";
import { WorkspaceStateBlock } from "../shared/WorkspaceStateBlock";
import { WorkspaceConfirmDialog } from "../shared/WorkspaceConfirmDialog";
import { WorkspaceDisclosure } from "../shared/WorkspaceDisclosure";
import { useWorkspaceNavigationGuard } from "../shared/useWorkspaceNavigationGuard";
import { findContentScrollContainer, WorkspaceContentOutline } from "../shared/WorkspaceContentOutline";
import { buildMarkdownOutline } from "../../model/markdownOutline";
import { AI_SUMMARY_TEMPLATES, DEFAULT_AI_SUMMARY_TEMPLATE, getAiSummaryTemplate, isAiSummaryTemplateSelectable } from "../../model/aiSummaryTemplates";
import { formatCheckpointProgressLabel } from "../../model/aiSummaryPipeline";
import { WorkspacePipelineProgressBar } from "../shared/WorkspacePipelineProgressBar";
import { useLearningReadingPosition } from "../../model/useLearningReadingPosition";
import { useReadingTarget } from "../../model/useReadingTarget";
import { useReadingSourceVersion } from "../shared/WorkspaceReadingSource";
import "./workspaceReadingControls.css";

export function WorkspaceAiSummaryView({
  aiSummary,
  learning = null,
  readingTarget = null,
  onOpenSearchSourcePreview = null,
  loading,
  generating,
  statusMessage,
  operation,
  pipeline = null,
  checkpoint = null,
  onRetryPipelineStage = null,
  canGenerate = true,
  canEdit = true,
  onGenerate,
  onResume,
  onForget,
  compactHeader = false,
  // Hosts that discard the source video after processing (Cloud) cannot rewrite a finished summary.
  canRegenerate = true,
  onUpdate,
  onEditingChange,
  noteImageContext,
  onSeek,
  onOpenCitationSeek = null,
  onOpenCitationReference,
  onOpenTranscriptAtTime,
  aiSummaryTemplate,
  onAiSummaryTemplateChange,
}) {
  const [editing, setEditing] = useState(false);
  const [title, setTitle] = useState("");
  const [content, setContent] = useState("");
  const [localTemplate, setLocalTemplate] = useState(DEFAULT_AI_SUMMARY_TEMPLATE);
  const template = aiSummaryTemplate ?? localTemplate;
  const setTemplate = onAiSummaryTemplateChange ?? setLocalTemplate;
  const [confirmRegenerate, setConfirmRegenerate] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [recovering, setRecovering] = useState(false);
  const [confirmForget, setConfirmForget] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const actionPending = useRef(false);
  const mounted = useRef(true);
  const templateHintId = useId();
  const paused = Boolean(operation?.phase && operation.phase !== "confirmed");
  const busy = Boolean(loading || generating || saving || submitting || operation || recovering);
  const visibleTemplate = operation?.template ?? template;
  const outline = useMemo(() => buildMarkdownOutline(aiSummary?.content, "ai-summary-outline"), [aiSummary?.content]);
  const contentRef = useRef(null);
  const readingItems = useMemo(() => outline.items.length ? outline.items : aiSummary
    ? [{ id: "document-start", label: aiSummary.title, depth: 2 }] : [], [outline.items, aiSummary?.title]);
  const readingContent = useMemo(() => aiSummary ? JSON.stringify({ title: aiSummary.title, content: aiSummary.content }) : null,
    [aiSummary?.title, aiSummary?.content]);
  const elementForReading = useCallback((id) => id === "document-start" ? contentRef.current?.querySelector("[data-learning-document]")
    : [...(contentRef.current?.querySelectorAll("[id]") ?? [])].find((element) => element.id === id), []);
  const reading = useLearningReadingPosition({ learning, tool: "ai-summary", content: readingContent, items: readingItems,
    getElement: elementForReading, active: !editing && !loading && !generating,
    navigationRevision: readingTarget ? readingTarget.revision ?? "explicit-reading" : null });
  const sourceVersion = useReadingSourceVersion("ai_summary", aiSummary);
  const targetNotice = useReadingTarget({ containerRef: contentRef, request: readingTarget, content: readingContent,
    contentVersion: sourceVersion, items: readingItems, getElement: elementForReading, active: !editing && !loading });
  const readingRef = useRef(reading);
  readingRef.current = reading;
  const [activeOutlineId, setActiveOutlineId] = useState(null);
  const [readProgress, setReadProgress] = useState(0);
  const dirty = editing && (title !== (aiSummary?.title ?? "") || content !== (aiSummary?.content ?? ""));
  const navigationGuardProps = useWorkspaceNavigationGuard(dirty, { pending: saving });

  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);

  useEffect(() => {
    onEditingChange?.(editing);
    return () => onEditingChange?.(false);
  }, [editing, onEditingChange]);

  useEffect(() => {
    setActiveOutlineId(outline.items[0]?.id ?? null);
    setReadProgress(0);
  }, [outline.items]);

  useEffect(() => {
    if (!readingItems.length || typeof window === "undefined") {
      return undefined;
    }
    const headings = readingItems.map((item) => elementForReading(item.id)).filter(Boolean);
    if (!headings.length) return undefined;
    const container = findContentScrollContainer(headings[0]);
    const scrollTarget = container ?? window;
    let frame = null;
    let shouldRecord = false;
    const updateActiveHeading = () => {
      frame = null;
      const scrollElement = container ?? document.scrollingElement;
      const viewportHeight = container?.clientHeight ?? window.innerHeight;
      const maxScroll = scrollElement ? Math.max(0, scrollElement.scrollHeight - viewportHeight) : 0;
      setReadProgress(maxScroll > 20 ? Math.max(0, Math.min(100, Math.round((scrollElement.scrollTop / maxScroll) * 100))) : 0);
      const atEnd = scrollElement && scrollElement.scrollHeight > viewportHeight
        && scrollElement.scrollTop + viewportHeight >= scrollElement.scrollHeight - 2;
      const headingInset = Number.parseFloat(window.getComputedStyle(headings[0]).scrollMarginTop) || 0;
      const threshold = (container?.getBoundingClientRect().top ?? 0) + Math.max(viewportHeight * 0.2, headingInset + 1);
      const current = atEnd ? headings.at(-1) : [...headings].reverse().find((heading) => heading.getBoundingClientRect().top <= threshold) ?? headings[0];
      setActiveOutlineId(current.id);
      if (shouldRecord) readingRef.current.record(current.id || "document-start");
      shouldRecord = false;
    };
    const schedule = (event) => {
      if (event?.type === "scroll") shouldRecord = true;
      if (frame === null) frame = window.requestAnimationFrame(updateActiveHeading);
    };
    scrollTarget.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    schedule();
    return () => {
      scrollTarget.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, [readingItems, elementForReading, editing]);

  function startEditing() {
    if (!aiSummary) return;
    setTitle(aiSummary.title);
    setContent(aiSummary.content);
    setSaveError("");
    setEditing(true);
  }

  function discardEditing() {
    if (saving) return;
    setEditing(false);
    setSaveError("");
    setConfirmDiscard(false);
  }

  async function save() {
    if (!title.trim() || !content.trim() || busy || actionPending.current || !onUpdate) return;
    actionPending.current = true;
    setSaving(true);
    setSaveError("");
    try {
      const saved = await onUpdate({ title: title.trim(), content: content.trim() });
      if (mounted.current) {
        if (saved === false) setSaveError("保存未成功，你的编辑仍保留在这里，请重试。");
        else setEditing(false);
      }
    } catch (error) {
      if (mounted.current) setSaveError(error instanceof Error ? `${error.message}；编辑内容仍保留，可重试。` : "保存失败，编辑内容仍保留，可重试。");
    } finally {
      actionPending.current = false;
      if (mounted.current) setSaving(false);
    }
  }

  async function generate(overrideTemplate = null) {
    if (busy || actionPending.current || !canGenerate || !onGenerate) return;
    const chosenTemplate = typeof overrideTemplate === "string" && overrideTemplate ? overrideTemplate : template;
    actionPending.current = true;
    setSubmitting(true);
    setConfirmRegenerate(false);
    setSaveError("");
    try {
      await onGenerate(chosenTemplate);
    } catch (error) {
      if (mounted.current) setSaveError(error instanceof Error ? error.message : "提交生成请求失败，请检查任务状态后再试。");
    } finally {
      actionPending.current = false;
      if (mounted.current) setSubmitting(false);
    }
  }

  async function recover(forget = false) {
    const handler = forget ? onForget : onResume;
    if (!handler || actionPending.current) return;
    actionPending.current = true;
    setRecovering(true);
    setSaveError("");
    try {
      const recovered = await handler();
      if (mounted.current && recovered !== false) setConfirmForget(false);
    } catch (error) {
      if (mounted.current) setSaveError(error instanceof Error ? error.message : "恢复未成功，本地记录仍保留。");
    } finally {
      actionPending.current = false;
      if (mounted.current) setRecovering(false);
    }
  }

  const recovery = paused ? <section aria-label="AI 概括恢复" className="rounded-2xl border border-accent/25 bg-accent/5 p-4 text-left">
    <h3 className="text-sm font-semibold text-strong">{operation.phase === "uncertain" ? "生成请求待确认" : operation.phase === "forbidden" ? "等待恢复访问权限" : operation.phase === "rejected" ? "生成请求未获确认" : "任务同步已暂停"}</h3>
    <p role="status" className="mt-2 text-sm leading-relaxed text-subtle">{operation.message || "本地恢复记录仍保留，请先检查原任务，不要重复生成。"}</p>
    {operation.template ? <p className="mt-2 text-xs text-faint">原生成模式：{getAiSummaryTemplate(operation.template).label}。恢复不会更换参数或创建新请求标识。</p> : null}
    <div className="mt-3 flex flex-wrap gap-2">
      {operation.phase !== "rejected" ? <button type="button" onClick={() => recover()} disabled={recovering || submitting} className="rounded-xl bg-accent px-3 py-2 text-sm font-semibold text-on-accent disabled:opacity-50">{recovering || submitting ? "正在恢复" : operation.jobId ? "重新检查任务" : "使用原请求恢复"}</button> : null}
      {["invalid", "rejected"].includes(operation.phase) ? <button type="button" onClick={() => setConfirmForget(true)} disabled={recovering} className="rounded-xl border border-line px-3 py-2 text-sm text-subtle disabled:opacity-50">清除本地恢复记录</button> : null}
    </div>
    <WorkspaceConfirmDialog open={confirmForget} title="仅清除本地恢复记录？" description="这不会取消或删除服务器任务，也不会发起新的生成请求。若服务器任务仍存在，重新生成仍可能被拒绝；请先确认旧任务状态。确认后才会解锁生成入口。" confirmLabel="确认清除本地记录" destructive pending={recovering} onConfirm={() => recover(true)} onCancel={() => setConfirmForget(false)} />
  </section> : null;

  const templatePicker = <div className="workspace-summary-template-picker">
    <label className="workspace-summary-template-field">生成模式
      <span className="workspace-summary-template-select">
        <select aria-label="AI 概括生成模式" aria-describedby={templateHintId} value={visibleTemplate} onChange={(event) => setTemplate(event.target.value)} disabled={busy || editing}>
          {!isAiSummaryTemplateSelectable(visibleTemplate) ? <option value={visibleTemplate} disabled>{getAiSummaryTemplate(visibleTemplate).label}（原任务）</option> : null}
          {AI_SUMMARY_TEMPLATES.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
        </select>
        <ChevronDown size={14} aria-hidden="true" />
      </span>
    </label>
    <p id={templateHintId} className="workspace-summary-template-description">{getAiSummaryTemplate(visibleTemplate).description}</p>
    <p className="workspace-summary-template-note">只影响下一次生成；切换模式不会调用 AI，也不会修改现有内容。</p>
  </div>;

  function selectOutlineItem(id) {
    setActiveOutlineId(id);
    const heading = elementForReading(id);
    // A direct jump stays aligned when lazy images earlier in the document load.
    heading?.scrollIntoView?.({ behavior: "instant", block: "start" });
    if (heading) {
      heading.setAttribute("tabindex", "-1");
      heading.focus({ preventScroll: true });
    }
    reading.record(id, true);
  }

  if (loading && !aiSummary && !editing) {
    return <WorkspaceStateBlock title="载入 AI 概括" description="正在读取当前视频的 AI 概括。" loading />;
  }

  if (!aiSummary && !editing) {
    const resumeLabel = checkpoint?.resumable ? formatCheckpointProgressLabel(checkpoint) : "";
    return (
      <WorkspaceStateBlock
        title="尚未生成 AI 概括"
        description="点击生成将依次完成 AI 概括、思维导图与知识卡片；如遇中断，再次点击将从已保存的章节检查点继续。"
      >
        {templatePicker}
        <div className="mt-3 w-full max-w-2xl">
          <WorkspacePipelineProgressBar
            pipeline={pipeline}
            checkpoint={!paused ? checkpoint : null}
            onRetryStage={onRetryPipelineStage}
            onResumeCheckpoint={(savedTemplate) => void generate(savedTemplate || checkpoint?.template)}
            busy={busy || !canGenerate}
          />
        </div>
        {recovery ? <div className="mt-3">{recovery}</div> : null}
        {statusMessage && !paused && !pipeline ? <p role="status" className="mt-3 text-sm text-subtle">{statusMessage}</p> : null}
        {saveError ? <p role="alert" className="mt-3 text-sm text-danger">{saveError}</p> : null}
        <button type="button" onClick={() => void generate(checkpoint?.resumable ? checkpoint.template : null)} disabled={busy || !canGenerate} className="mt-4 inline-flex items-center gap-2 rounded-xl bg-accent px-4 py-2.5 text-sm font-semibold text-on-accent disabled:opacity-50">
          {(generating || submitting) && !paused ? <LoaderCircle size={16} className="animate-spin" /> : <FileText size={16} />}
          {paused ? "请先恢复原请求" : generating || submitting ? "正在生成" : resumeLabel ? `继续生成（${resumeLabel}）` : "生成 AI 概括"}
        </button>
      </WorkspaceStateBlock>
    );
  }

  const hasOutline = outline.items.length > 0 && !editing;

  return (
    <div ref={contentRef} {...navigationGuardProps} className={`workspace-summary-view mx-auto flex min-h-full w-full flex-col gap-3 ${hasOutline ? "workspace-summary-view--with-outline max-w-[66rem]" : "max-w-[740px]"}`}>
      <div className={`workspace-summary-controls${editing ? " is-editing" : ""}`}>
      <div className="workspace-summary-reading-toolbar" role="group" aria-label="概括阅读操作">
        <div className="workspace-summary-provenance" title={compactHeader ? "课程阅读" : "AI 概括"}>
          <Sparkles size={12} strokeWidth={1.6} aria-hidden="true" />
          <h2 className="sr-only">AI 概括</h2>
          <span>{editing ? "编辑概括" : "AI 生成"}</span>
        </div>
        <div className="workspace-summary-reading-actions">
          {editing ? (
            <>
              <button type="button" onClick={() => dirty ? setConfirmDiscard(true) : discardEditing()} disabled={saving} className="workspace-summary-edit-action rounded-lg border border-line bg-surface px-3 py-1.5 text-[13px] font-medium text-subtle transition-colors hover:bg-soft hover:text-strong disabled:opacity-50">取消</button>
              <button type="button" onClick={save} disabled={busy || !title.trim() || !content.trim()} className="workspace-summary-edit-action inline-flex items-center gap-1.5 rounded-lg bg-inverse px-3.5 py-1.5 text-[13px] font-semibold text-on-inverse transition-opacity hover:opacity-90 disabled:opacity-50">{saving ? <LoaderCircle size={14} className="animate-spin" /> : <Save size={14} />}{saving ? "正在保存" : "保存"}</button>
            </>
          ) : (
            <>
              {canRegenerate ? <WorkspaceDisclosure label="生成偏好" icon={SlidersHorizontal} variant="popover" className="workspace-summary-preferences">{templatePicker}</WorkspaceDisclosure> : null}
              <button type="button" onClick={() => window.print?.()} aria-label="打印或导出 PDF" className="workspace-summary-reading-action" title="打印或导出 PDF"><Printer size={14} aria-hidden="true" /><span className="workspace-summary-reading-action-label">打印</span></button>
              {canEdit ? <button type="button" onClick={startEditing} disabled={busy} aria-label="编辑 AI 概括" className="workspace-summary-reading-action" title="编辑 AI 概括"><PencilLine size={14} aria-hidden="true" /><span className="workspace-summary-reading-action-label">编辑</span></button> : null}
              {canRegenerate ? <button type="button" onClick={() => setConfirmRegenerate(true)} disabled={busy || !canGenerate} aria-label="重新生成 AI 概括" className="workspace-summary-reading-action workspace-summary-reading-action--generate" title="重新生成 AI 概括">{(generating || submitting) && !paused ? <LoaderCircle size={14} className="animate-spin" aria-hidden="true" /> : <RefreshCw size={14} aria-hidden="true" />}<span className="workspace-summary-reading-action-label">重新生成</span></button> : null}
            </>
          )}
        </div>
      </div>
      {editing && saveError ? <p role="alert" className="workspace-summary-edit-error rounded-lg border border-danger/25 bg-danger-subtle px-3 py-2 text-sm text-danger">{saveError}</p> : null}
      </div>
      <WorkspacePipelineProgressBar
        pipeline={pipeline}
        checkpoint={!paused ? checkpoint : null}
        onRetryStage={onRetryPipelineStage}
        onResumeCheckpoint={(savedTemplate) => void generate(savedTemplate || checkpoint?.template)}
        busy={busy || !canGenerate}
      />
      {recovery}
      {statusMessage && !paused && !pipeline ? <p role="status" className="rounded-xl bg-muted px-4 py-3 text-sm text-subtle">{statusMessage}</p> : null}
      {!editing && saveError ? <p role="alert" className="rounded-xl border border-danger/25 bg-danger-subtle px-4 py-3 text-sm text-danger">{saveError}</p> : null}
      {reading.notice ? <p role="status" className="text-xs leading-relaxed text-subtle">{reading.notice}</p> : null}
      {targetNotice ? <div className="space-y-1 text-xs leading-relaxed text-subtle"><p role="status">{targetNotice}</p>
        {readingTarget?.searchResult && onOpenSearchSourcePreview ? <button type="button" className="workspace-learning-small-action"
          onClick={() => onOpenSearchSourcePreview(readingTarget.searchResult, readingTarget.searchQuery)}>查看保存的命中原文</button> : null}</div> : null}
      {editing ? (
        <article className="workspace-document workspace-summary-editor py-2">
          <label className="workspace-summary-edit-field"><span>标题</span>
            <input aria-label="AI 概括标题" value={title} onChange={(event) => setTitle(event.target.value)} disabled={saving} className="w-full rounded-lg border border-line bg-surface px-4 py-3 text-base font-medium text-strong outline-none focus:border-accent disabled:opacity-50" />
          </label>
          <label className="workspace-summary-edit-field"><span>正文 <small>支持 Markdown</small></span>
            <textarea aria-label="AI 概括正文" value={content} onChange={(event) => setContent(event.target.value)} disabled={saving} className="min-h-[360px] w-full resize-y rounded-lg border border-line bg-surface px-4 py-3 text-sm leading-relaxed text-body outline-none focus:border-accent disabled:opacity-50" />
          </label>
        </article>
      ) : (
        <WorkspaceContentOutline
          label="概括目录"
          items={outline.items}
          activeItemId={activeOutlineId}
          progress={readProgress}
          onSelect={selectOutlineItem}
        >
          <article data-learning-document data-reading-source-kind="ai_summary" data-reading-content-version={sourceVersion ?? undefined}
            data-reading-title={aiSummary.title} className="workspace-document workspace-summary-document pb-16">
            <h1 data-reading-field="title" className="mb-6 text-[24px] font-semibold leading-snug tracking-tight text-strong @[600px]:text-[30px]">{aiSummary.title}</h1>
            <div data-reading-text data-reading-field="content" className="markdown-body text-[15.5px] text-body"><WorkspaceMarkdownMessage content={aiSummary.content} citations={aiSummary.citations} headingIds={outline.headingIds} noteImageContext={noteImageContext} onSeek={onSeek} onOpenCitationSeek={onOpenCitationSeek} onOpenCitationReference={onOpenCitationReference} onOpenTranscriptAtTime={onOpenTranscriptAtTime} /></div>
          </article>
        </WorkspaceContentOutline>
      )}
      <WorkspaceConfirmDialog open={confirmRegenerate && !generating} title="重新生成 AI 概括？" description={`将调用 AI 生成“${getAiSummaryTemplate(template).label}”，并在完成后自动更新思维导图与知识卡片。成功后会替换当前概括，包括你的手动编辑；如需保留，请先导出。切换模式本身不会改写内容。`} confirmLabel={`确认生成${getAiSummaryTemplate(template).label}`} pending={submitting} onConfirm={() => void generate()} onCancel={() => setConfirmRegenerate(false)} />
      <WorkspaceConfirmDialog open={confirmDiscard} title="放弃未保存的概括修改？" description="尚未保存的编辑会丢失，已保存的概括不会改变。可以返回继续编辑并保存。" confirmLabel="放弃修改" cancelLabel="继续编辑" destructive pending={saving} onConfirm={discardEditing} onCancel={() => setConfirmDiscard(false)} />
    </div>
  );
}
