import {useWorkspaceRuntime} from "../../../runtime/WorkspaceProvider";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useVirtualizer } from "@tanstack/react-virtual";
import { AlertTriangle, Captions, ChevronUp, Maximize2 } from "lucide-react";

import { formatRange, formatTimestamp } from "../../../shared/lib/time";
import { findContentScrollContainer, WorkspaceContentOutline } from "../shared/WorkspaceContentOutline";
import { WorkspaceDisclosure } from "../shared/WorkspaceDisclosure";
import { WorkspaceImagePreview } from "../shared/WorkspaceImagePreview";
import { useLearningReadingPosition } from "../../model/useLearningReadingPosition";
import { useReadingTarget } from "../../model/useReadingTarget";
import { normalizeReadingTargetText } from "../../model/readingTarget";
import { captureOverviewReadingReturn } from "../../model/overviewReadingReturn";
import { useOverviewReadingReturn } from "../../model/useOverviewReadingReturn";
import { useOverviewCitationScroll } from "../../model/useOverviewCitationScroll";
import { useReadingSourceVersion, WorkspaceReadingTranscriptText } from "../shared/WorkspaceReadingSource";
import "./workspaceOverview.css";

export function WorkspaceOverviewContent({
  ui,
  summary,
  learning = null,
  readingTarget = null,
  readingReturn = null,
  onReadingReturnConsumed = null,
  onOpenSearchSourcePreview = null,
  playbackTime = null,
  followOverviewPlayback = false,
  onFollowOverviewPlaybackChange,
  selectedChapterId = null,
  citationFocus = null,
  onSeek,
  sectionHeadingLevel = 2,
  contentScopeId = null,
}) {
  const [expandedTranscriptChapters, setExpandedTranscriptChapters] = useState(() => new Set());
  const [selectedOutlineChapterId, setSelectedOutlineChapterId] = useState(null);
  const [pendingCitationScroll, setPendingCitationScroll] = useState(null);
  const handledCitationRequest = useRef(null);
  const transcriptListRefs = useRef(new Map());
  const canSeek = typeof onSeek === "function";
  const SectionHeading = `h${sectionHeadingLevel}`;
  const ChapterHeading = `h${Math.min(sectionHeadingLevel + 1, 6)}`;
  const displaySummary = useMemo(() => withUnassignedTranscript(summary), [summary]);
  const requestedCitation = useMemo(() => readingTarget?.sourceKind === "transcript" ? {
    seconds: readingTarget.startSeconds, endSeconds: readingTarget.endSeconds, matchedText: readingTarget.matchedText,
    requestId: readingTarget.revision ?? "explicit-reading-reference", sourceStatus: readingTarget.sourceStatus,
  } : citationFocus, [readingTarget, citationFocus]);
  const citationTarget = useMemo(
    () => resolveCitationTarget(displaySummary, requestedCitation),
    [displaySummary, requestedCitation],
  );
  const citationRequestId = requestedCitation?.requestId ?? (
    citationTarget ? `${citationTarget.chapterId}:${citationTarget.segmentIndex ?? "chapter"}` : null
  );
  const playbackTarget = useMemo(
    () => findPlaybackTarget(displaySummary, playbackTime),
    [displaySummary, playbackTime],
  );
  const hasPlaybackTime = Number.isFinite(playbackTime);
  const showPlaybackTarget = hasPlaybackTime && (followOverviewPlayback || !citationTarget);
  const activeTarget = showPlaybackTarget ? playbackTarget : citationTarget;
  const activeChapterId = showPlaybackTarget
    ? playbackTarget?.chapterId ?? null
    : citationTarget?.chapterId ?? selectedChapterId;
  const outlineActiveChapterId = selectedOutlineChapterId ?? activeChapterId;
  const playbackChapterId = playbackTarget?.chapterId;
  const playbackSegmentIndex = playbackTarget?.segmentIndex;
  const outlineItems = useMemo(
    () => (displaySummary?.chapters ?? []).map((chapter) => ({ id: chapter.id, label: chapter.title, depth: 2 })),
    [displaySummary],
  );
  const documentRef = useRef(null);
  const chaptersHeadingRef = useRef(null);
  const readingContent = useMemo(() => summary ? JSON.stringify(summary) : null, [summary]);
  const returning = useOverviewReadingReturn({ intent: readingReturn, content: readingContent, chapters: displaySummary?.chapters,
    documentRef, listsRef: transcriptListRefs, setExpanded: setExpandedTranscriptChapters, setSelected: setSelectedOutlineChapterId,
    onConsumed: onReadingReturnConsumed, onFollowChange: onFollowOverviewPlaybackChange });
  const elementForReading = useCallback((id) => [...(documentRef.current?.querySelectorAll("[data-outline-chapter-id]") ?? [])]
    .find((element) => element.getAttribute("data-outline-chapter-id") === id), []);
  const reading = useLearningReadingPosition({ learning, tool: "overview", content: readingContent,
    items: outlineItems, getElement: elementForReading, navigationRevision: returning.navigationRevision ?? (readingTarget ? readingTarget.revision ?? "explicit-reading" : citationRequestId) });
  const sourceVersion = useReadingSourceVersion("structured_summary", summary);
  const targetNotice = useReadingTarget({ containerRef: documentRef, request: readingTarget, content: readingContent,
    contentVersion: readingTarget?.sourceKind === "structured_summary" ? sourceVersion : null,
    items: outlineItems, getElement: elementForReading, active: !readingReturn });
  const readingRef = useRef(reading);
  readingRef.current = reading;
  const registerTranscriptList = useCallback((chapterId, list) => {
    if (list) {
      transcriptListRefs.current.set(chapterId, list);
      return;
    }
    transcriptListRefs.current.delete(chapterId);
  }, []);

  useEffect(() => {
    if (readingReturn) {
      handledCitationRequest.current = citationRequestId;
      setPendingCitationScroll(null);
      return;
    }
    if (!citationTarget || !citationRequestId || handledCitationRequest.current === citationRequestId) {
      return;
    }
    handledCitationRequest.current = citationRequestId;
    onFollowOverviewPlaybackChange?.(false);
    setSelectedOutlineChapterId(citationTarget.chapterId);
    setExpandedTranscriptChapters((current) => {
      if (current.has(citationTarget.chapterId)) {
        return current;
      }
      const next = new Set(current);
      next.add(citationTarget.chapterId);
      return next;
    });
    setPendingCitationScroll({ requestId: citationRequestId, target: citationTarget });
  }, [citationRequestId, citationTarget, onFollowOverviewPlaybackChange, readingReturn]);

  useEffect(() => {
    const chapters = displaySummary?.chapters ?? [];
    if (!chapters.length || typeof window === "undefined") {
      return undefined;
    }
    const elements = chapters.map((chapter) => document.getElementById(chapterElementId(contentScopeId, chapter.id))).filter(Boolean);
    if (!elements.length) return undefined;
    const container = findContentScrollContainer(elements[0]);
    const scrollTarget = container ?? window;
    let frame = null;
    const updateCurrentChapter = () => {
      frame = null;
      const viewportHeight = container?.clientHeight ?? window.innerHeight;
      // Match explicit chapter jumps below the sticky outline, including short panes.
      const headingInset = Number.parseFloat(window.getComputedStyle(elements[0]).scrollMarginTop) || 0;
      const threshold = (container?.getBoundingClientRect().top ?? 0) + Math.max(viewportHeight * 0.2, headingInset + 1);
      const current = [...elements].reverse().find((element) => element.getBoundingClientRect().top <= threshold) ?? elements[0];
      setSelectedOutlineChapterId(current.getAttribute("data-outline-chapter-id"));
    };
    const schedule = () => { if (frame === null) frame = window.requestAnimationFrame(updateCurrentChapter); };
    scrollTarget.addEventListener("scroll", schedule, { passive: true });
    window.addEventListener("resize", schedule);
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(schedule);
    if (container) observer?.observe(container);
    schedule();
    return () => {
      scrollTarget.removeEventListener("scroll", schedule);
      window.removeEventListener("resize", schedule);
      observer?.disconnect();
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, [contentScopeId, displaySummary]);

  useEffect(() => {
    if (!learning?.enabled || !outlineItems.length) return;
    const first = elementForReading(outlineItems[0].id);
    if (!first) return;
    const container = findContentScrollContainer(first);
    const scrollTarget = container ?? window;
    let frame = null;
    const update = () => {
      frame = null;
      if (returning.restoring.current) return;
      const headingInset = Number.parseFloat(window.getComputedStyle(first).scrollMarginTop) || 0;
      const threshold = (container?.getBoundingClientRect().top ?? 0) + Math.max((container?.clientHeight ?? window.innerHeight) * 0.2, headingInset + 1);
      const item = [...outlineItems].reverse().find((entry) => elementForReading(entry.id)?.getBoundingClientRect().top <= threshold) ?? outlineItems[0];
      readingRef.current.record(item.id);
    };
    const schedule = () => { if (frame === null) frame = window.requestAnimationFrame(update); };
    scrollTarget.addEventListener("scroll", schedule, { passive: true });
    return () => {
      scrollTarget.removeEventListener("scroll", schedule);
      if (frame !== null) window.cancelAnimationFrame(frame);
    };
  }, [learning?.enabled, outlineItems, elementForReading]);

  useOverviewCitationScroll({ pending: pendingCitationScroll, documentRef,
    listsRef: transcriptListRefs, setPending: setPendingCitationScroll });

  useEffect(() => {
    if (!followOverviewPlayback || !playbackChapterId) {
      return undefined;
    }
    setSelectedOutlineChapterId(playbackChapterId);
    const frameId = window.requestAnimationFrame(() => {
      const transcriptList = transcriptListRefs.current.get(playbackChapterId);
      const elementId = transcriptList
        ? transcriptElementId(contentScopeId, playbackChapterId)
        : chapterElementId(contentScopeId, playbackChapterId);
      document.getElementById(elementId)?.scrollIntoView?.({
        behavior: "smooth",
        block: "center",
      });
      if (Number.isInteger(playbackSegmentIndex)) transcriptList?.scrollToIndex(playbackSegmentIndex);
    });
    return () => window.cancelAnimationFrame(frameId);
  }, [contentScopeId, followOverviewPlayback, playbackChapterId, playbackSegmentIndex]);

  if (!summary) {
    return null;
  }

  function selectOutlineChapter(chapterId) {
    onFollowOverviewPlaybackChange?.(false);
    setSelectedOutlineChapterId(chapterId);
    const chapter = document.getElementById(chapterElementId(contentScopeId, chapterId));
    chapter?.scrollIntoView?.({ behavior: "instant", block: "start" });
    chapter?.querySelector("[data-overview-chapter-title]")?.focus({ preventScroll: true });
    reading.record(chapterId, true);
  }

  function toggleTranscript(chapterId) {
    onFollowOverviewPlaybackChange?.(false);
    setPendingCitationScroll(null);
    setExpandedTranscriptChapters((current) => {
      const next = new Set(current);
      if (next.has(chapterId)) next.delete(chapterId);
      else next.add(chapterId);
      return next;
    });
  }

  function seekFromReading(request, chapterId, segmentIndex = null) {
    const document = documentRef.current;
    onSeek?.({ ...request, readingReturn: captureOverviewReadingReturn({ document,
      container: findContentScrollContainer(document), content: readingContent, chapterId, segmentIndex,
      expanded: expandedTranscriptChapters, lists: transcriptListRefs.current }) });
  }

  return (
    <WorkspaceContentOutline
      label="章节导读目录"
      items={outlineItems}
      activeItemId={outlineActiveChapterId}
      onSelect={selectOutlineChapter}
    >
      <div ref={documentRef} data-learning-document data-reading-source-kind="structured_summary"
        data-reading-content-version={sourceVersion ?? undefined} data-reading-title={summary.title ?? "章节导读与原文"} className="workspace-overview-document">
      <p data-reading-ui className="workspace-overview-provenance">AI 整理导读，非逐字稿；原文与时间点见各章下方。</p>
      {reading.notice ? <p role="status" className="text-xs leading-relaxed text-subtle">{reading.notice}</p> : null}
      {targetNotice ? <div data-reading-ui className="space-y-1 text-xs leading-relaxed text-subtle"><p role="status">{targetNotice}</p>
        {readingTarget?.searchResult && onOpenSearchSourcePreview ? <button type="button" className="workspace-learning-small-action"
          onClick={() => onOpenSearchSourcePreview(readingTarget.searchResult, readingTarget.searchQuery)}>查看保存的命中原文</button> : null}</div> : null}
      <article className="workspace-overview-intro">
        <p className="workspace-overview-section-label">核心问题</p>
        <p data-reading-text={summary.core_problem?.trim() ? true : undefined} data-reading-field="core_problem" className="workspace-overview-core-problem">
          {summary.core_problem ?? "无核心问题描述。"}
        </p>
      </article>

      {summary.generationWarnings?.length ? (
        <div role="alert" className="flex items-start gap-3 rounded-xl border border-warning-border bg-warning-subtle px-4 py-3 text-sm text-body">
          <AlertTriangle size={17} className="mt-0.5 shrink-0 text-warning" aria-hidden="true" />
          <div className="space-y-1">
            {summary.generationWarnings.map((warning) => <p key={warning}>{warning}</p>)}
          </div>
        </div>
      ) : null}

      <div className="workspace-overview-chapters">
        <SectionHeading ref={chaptersHeadingRef} tabIndex={-1} className="workspace-overview-section-heading">章节导读</SectionHeading>
        {(displaySummary.chapters ?? []).map((chapter, index) => (
          <article
            key={chapter.id}
            id={chapterElementId(contentScopeId, chapter.id)}
            data-outline-chapter-id={chapter.id}
            data-reading-anchor={chapter.id}
            data-reading-anchor-label={chapter.title}
            data-reading-ordinal={index}
            aria-current={chapter.id === activeChapterId && !expandedTranscriptChapters.has(chapter.id) ? "time" : undefined}
            className={`workspace-overview-chapter ${
              chapter.id === activeChapterId && !expandedTranscriptChapters.has(chapter.id)
                  ? "is-current"
                : ""
            }`}
          >
            <button
              type="button"
              disabled={!canSeek}
              onClick={() => seekFromReading({
                seconds: chapter.start_seconds,
                endSeconds: chapter.end_seconds,
                chapterTitle: chapter.title,
              }, chapter.id)}
              className={`workspace-overview-chapter-heading ${
                canSeek ? "hover:bg-sunken" : "cursor-default"
              }`}
            >
              <div className="workspace-overview-chapter-title">
                <span className="workspace-overview-chapter-number">{chapter.unassignedTranscript ? "原文补充" : String(index + 1).padStart(2, "0")}</span>
                <ChapterHeading data-overview-chapter-title tabIndex={-1} data-reading-text={chapter.unassignedTranscript ? undefined : true} data-reading-field={chapter.unassignedTranscript ? undefined : "chapters.title"} className="text-[17px] font-semibold leading-snug text-strong">{chapter.title}</ChapterHeading>
              </div>
              <span className="workspace-overview-chapter-time">
                {formatRange(chapter.start_seconds, chapter.end_seconds)}
              </span>
            </button>

            <p data-reading-text={chapter.unassignedTranscript ? undefined : true} data-reading-field={chapter.unassignedTranscript ? undefined : "chapters.summary"} className="text-sm leading-relaxed text-subtle">{chapter.summary}</p>

            {chapter.image_url ? (
              <WorkspaceOverviewChapterImage chapter={chapter} summary={summary} contentScopeId={contentScopeId}
                onSeek={canSeek ? request => seekFromReading(request, chapter.id) : undefined} />
            ) : null}

            <div className="mt-2 flex flex-col gap-2.5">
              {chapter.key_points.map((point) => (
                <div key={point} className="flex items-start gap-3">
                  <span className="mt-2 h-1.5 w-1.5 shrink-0 rounded-full bg-accent"></span>
                  <p data-reading-text data-reading-field="chapters.key_points" className="text-sm leading-relaxed text-body">{point}</p>
                </div>
              ))}
            </div>

            {chapter.transcript_segments.length ? (
              <div id={transcriptElementId(contentScopeId, chapter.id)} data-reading-transcript-disclosure>
                <WorkspaceDisclosure
                  open={expandedTranscriptChapters.has(chapter.id)}
                  onOpenChange={() => toggleTranscript(chapter.id)}
                  className="mt-1 rounded-lg bg-sunken/45 [&>.workspace-disclosure-trigger]:flex [&>.workspace-disclosure-trigger]:w-full [&>.workspace-disclosure-trigger]:gap-3 [&>.workspace-disclosure-trigger]:px-3 [&>.workspace-disclosure-trigger]:py-2.5 [&>.workspace-disclosure-trigger>span]:min-w-0 [&>.workspace-disclosure-trigger>span]:flex-1 [&>.workspace-disclosure-panel]:pt-0"
                  label={
                    <span className="flex flex-wrap items-center justify-between gap-2">
                      <span className="flex items-center gap-3">
                        <span className="flex h-6 w-6 items-center justify-center text-subtle">
                          <Captions size={16} aria-hidden="true" />
                        </span>
                        <span>
                          <span className="block text-sm font-semibold text-strong">{chapter.unassignedTranscript ? "查看未分章原文" : "查看本章原文"}</span>
                          <span className="block text-xs font-normal text-subtle">{chapter.transcript_segments.length} 段转写</span>
                        </span>
                      </span>
                      <span className="font-mono text-[11px] font-medium tabular-nums text-faint">{formatRange(chapter.start_seconds, chapter.end_seconds)}</span>
                    </span>
                  }
                >

                {expandedTranscriptChapters.has(chapter.id) ? (
                  <WorkspaceTranscriptList
                    chapterId={chapter.id}
                    chapterTitle={chapter.title}
                    contentScopeId={contentScopeId}
                    segments={chapter.transcript_segments}
                    canSeek={canSeek}
                    highlightedSegmentIndex={
                      activeTarget?.chapterId === chapter.id ? activeTarget.segmentIndex : null
                    }
                    onSeek={(request, segmentIndex) => seekFromReading(request, chapter.id, segmentIndex)}
                    onRegister={registerTranscriptList}
                    onManualScroll={() => onFollowOverviewPlaybackChange?.(false)}
                    onCollapse={() => toggleTranscript(chapter.id)}
                    collapseLabel={chapter.unassignedTranscript ? "收起未分章原文" : "收起本章原文"}
                  />
                ) : null}
                </WorkspaceDisclosure>
              </div>
            ) : null}
          </article>
        ))}
      </div>
      {ui.showTakeaways && summary.key_takeaways.length ? (
        <section data-overview-takeaways className="workspace-overview-takeaways">
          <div className="workspace-overview-takeaways-header">
            <SectionHeading data-overview-takeaways-heading tabIndex={-1} className="workspace-overview-section-heading">关键收获</SectionHeading>
            {(displaySummary.chapters ?? []).length ? <button type="button" className="workspace-overview-return" onClick={() => {
              onFollowOverviewPlaybackChange?.(false);
              setSelectedOutlineChapterId(displaySummary.chapters[0].id);
              chaptersHeadingRef.current?.scrollIntoView?.({ behavior: "instant", block: "start" });
              chaptersHeadingRef.current?.focus({ preventScroll: true });
            }}><ChevronUp size={14} aria-hidden="true" />回到章节开头</button> : null}
          </div>
          <ul className="workspace-overview-takeaway-list">
            {summary.key_takeaways.map((takeaway) => <li key={takeaway}>
              <p data-reading-text data-reading-field="key_takeaways">{takeaway}</p>
            </li>)}
          </ul>
        </section>
      ) : null}
      </div>
    </WorkspaceContentOutline>
  );
}

function WorkspaceOverviewChapterImage({ chapter, summary, contentScopeId, onSeek }) {
  const { api } = useWorkspaceRuntime();
  const triggerRef = useRef(null);
  const src = useMemo(() => api.resourceUrl(chapter.image_url), [api.resourceUrl, chapter.image_url]);
  const alt = `${chapter.title} 视频截图`;
  const timestamp = chapter.image_timestamp_seconds;
  // A new summary or resource must not inherit an open preview's zoom, failure, or source target.
  const imageScope = useMemo(() => ({ src, summary, contentScopeId, alt, timestamp }), [src, summary, contentScopeId, alt, timestamp]);
  const [previewScope, setPreviewScope] = useState(null);
  const canOpenSource = typeof onSeek === "function" && Number.isFinite(timestamp) && timestamp >= 0;

  useEffect(() => setPreviewScope(null), [imageScope]);

  function openSource() {
    if (canOpenSource) onSeek({ seconds: timestamp, endSeconds: timestamp, chapterTitle: chapter.title });
  }

  return <div data-reading-ui className="space-y-2" onClick={(event) => event.stopPropagation()}>
    <button ref={triggerRef} type="button" aria-label={`放大图片：${alt}`} title="放大查看章节截图"
      onClick={(event) => { event.preventDefault(); setPreviewScope(imageScope); }}
      className="workspace-markdown-image-trigger group block w-full overflow-hidden rounded-lg border border-line bg-soft text-left">
      <img src={src} alt={alt} loading="lazy" decoding="async"
        className="h-auto w-full object-contain" />
      <span className="workspace-markdown-image-hint" aria-hidden="true"><Maximize2 size={12} />放大</span>
    </button>
    {canOpenSource ? <div className="flex flex-wrap items-center gap-2 text-xs text-subtle">
      <span className="font-mono tabular-nums">{formatTimestamp(timestamp)}</span>
      <button type="button" className="workspace-learning-small-action" onClick={openSource}>回看对应片段</button>
    </div> : null}
    {previewScope === imageScope ? <WorkspaceImagePreview src={src} alt={alt} returnFocusRef={triggerRef}
      onClose={() => setPreviewScope(null)} onOpenSource={canOpenSource ? openSource : null}
      sourceLabel={`回看 ${formatTimestamp(timestamp)} 对应片段`} /> : null}
  </div>;
}

function WorkspaceTranscriptList({
  chapterId,
  chapterTitle,
  contentScopeId,
  segments,
  canSeek,
  highlightedSegmentIndex,
  onSeek,
  onRegister,
  onManualScroll,
  onCollapse,
  collapseLabel = "收起本章原文",
}) {
  const scrollRef = useRef(null);
  const virtualizer = useVirtualizer({
    count: segments.length,
    // Measuring a newly mounted source row can adjust scroll during React's
    // commit. Defer the virtual range render instead of nesting flushSync.
    useFlushSync: false,
    getScrollElement: () => scrollRef.current,
    estimateSize: () => 84,
    overscan: 8,
    initialRect: { width: 0, height: 480 },
    getItemKey: (index) => `${index}-${segments[index].start_seconds}-${segments[index].end_seconds}`,
  });
  const virtualRows = virtualizer.getVirtualItems();
  const visibleRows = virtualRows.length > 0
    ? virtualRows
    : Array.from({ length: Math.min(segments.length, 10) }, (_, index) => ({
      index,
      key: `initial-${index}`,
      start: index * 84,
    }));
  const totalSize = Math.max(virtualizer.getTotalSize(), segments.length * 84);

  useEffect(() => {
    onRegister(chapterId, {
      scrollToIndex(index) {
        virtualizer.scrollToIndex(index, { align: "center" });
      },
      getScrollTop: () => scrollRef.current?.scrollTop ?? 0,
      restoreScrollTop: top => { if (scrollRef.current && Number.isFinite(top)) scrollRef.current.scrollTop = top; },
    });
    return () => onRegister(chapterId, null);
  }, [chapterId, onRegister, virtualizer]);

  return (
    <div className="border-t border-line/80 px-4 py-4">
      <div ref={scrollRef} onWheel={onManualScroll} onTouchMove={onManualScroll} className="max-h-[min(60dvh,42rem)] overflow-y-auto pr-1">
        <div className="relative w-full" style={{ height: `${totalSize}px` }}>
          {visibleRows.map((virtualRow) => {
            const segment = segments[virtualRow.index];
            const isHighlighted = highlightedSegmentIndex === virtualRow.index;
            return (
              <div
                key={virtualRow.key}
                ref={virtualizer.measureElement}
                data-index={virtualRow.index}
                className="absolute left-0 top-0 w-full pb-3"
                style={{ transform: `translateY(${virtualRow.start}px)` }}
              >
                <button
                  id={transcriptSegmentElementId(contentScopeId, chapterId, virtualRow.index)}
                  data-overview-segment-index={virtualRow.index}
                  type="button"
                  aria-current={isHighlighted ? "time" : undefined}
                  disabled={!canSeek}
                  onClick={() => onSeek?.({
                    seconds: segment.start_seconds,
                    endSeconds: segment.end_seconds,
                    chapterTitle,
                  }, virtualRow.index)}
                  className={`block w-full scroll-mt-6 rounded-xl bg-surface/90 px-3.5 py-3 text-left transition-colors ${
                    isHighlighted ? "border border-accent/60 bg-accent/[0.06] ring-1 ring-accent/20" : "border border-transparent"
                  } ${canSeek ? "hover:bg-sunken" : "cursor-default"}`}
                >
                  <p className="font-mono text-[11px] font-medium tabular-nums text-faint">
                    {formatTimestamp(segment.start_seconds)} – {formatTimestamp(segment.end_seconds)}
                  </p>
                  <WorkspaceReadingTranscriptText segment={segment} chapterTitle={chapterTitle} ordinal={virtualRow.index}
                    className="mt-1.5 text-sm leading-relaxed text-body" />
                </button>
              </div>
            );
          })}
        </div>
      </div>

      <div className="mt-4 flex justify-center border-t border-line/80 pt-3">
        <button
          type="button"
          onClick={onCollapse}
          className="flex h-9 w-9 items-center justify-center rounded-full border border-line bg-surface text-subtle transition-colors hover:border-accent/30 hover:bg-accent/5 hover:text-accent dark:hover:border-accent/40 dark:hover:bg-accent/10"
          aria-label={collapseLabel}
          title={collapseLabel}
        >
          <ChevronUp size={18} />
        </button>
      </div>
    </div>
  );
}

function transcriptElementId(contentScopeId, chapterId) {
  return `overview-transcript-${contentScopeId ? `${contentScopeId}-` : ""}${chapterId}`;
}

function withUnassignedTranscript(summary) {
  const segments = summary?.unassigned_transcript_segments ?? [];
  if (!segments.length) return summary;
  const chapters = summary.chapters ?? [];
  const existingIds = new Set(chapters.map((chapter) => chapter.id));
  let id = "unassigned-transcript";
  while (existingIds.has(id)) id += "-source";
  return { ...summary, chapters: [...chapters, {
    id, title: "未分章原文", unassignedTranscript: true,
    summary: "这些原文不在现有章节时间范围内，已单独保留；不会推测它们属于哪个章节。",
    start_seconds: segments.reduce((start, segment) => Math.min(start, segment.start_seconds), Infinity),
    end_seconds: segments.reduce((end, segment) => Math.max(end, segment.end_seconds), -Infinity),
    key_points: [], transcript_segments: segments,
  }] };
}

function chapterElementId(contentScopeId, chapterId) {
  return `overview-chapter-${contentScopeId ? `${contentScopeId}-` : ""}${chapterId}`;
}

function transcriptSegmentElementId(contentScopeId, chapterId, segmentIndex) {
  return `overview-transcript-segment-${contentScopeId ? `${contentScopeId}-` : ""}${chapterId}-${segmentIndex}`;
}

function findPlaybackTarget(summary, playbackTime) {
  if (!summary || !Number.isFinite(playbackTime)) {
    return null;
  }
  const chapters = Array.isArray(summary.chapters) ? summary.chapters : [];
  let matchingSegment = null;
  let latestStart = -Infinity;
  for (const chapter of chapters) {
    // ASR segment timestamps determine the spoken position, independently of AI chapter boundaries.
    (chapter.transcript_segments ?? []).forEach((segment, segmentIndex) => {
      if (playbackTime >= segment.start_seconds && playbackTime < segment.end_seconds && segment.start_seconds > latestStart) {
        latestStart = segment.start_seconds;
        matchingSegment = { chapterId: chapter.id, segmentIndex };
      }
    });
  }
  if (matchingSegment) return matchingSegment;
  const chapter = chapters.find((item) => playbackTime >= item.start_seconds && playbackTime < item.end_seconds);
  return chapter ? { chapterId: chapter.id, segmentIndex: null } : null;
}

function resolveCitationTarget(summary, citationFocus) {
  if (!summary || !citationFocus) {
    return null;
  }
  const chapters = Array.isArray(summary.chapters) ? summary.chapters : [];
  const chapterById = citationFocus.chapterId
    ? chapters.find((chapter) => chapter.id === citationFocus.chapterId)
    : null;
  const chapterByTime = typeof citationFocus.seconds === "number"
    ? chapters.find((chapter) => citationFocus.seconds >= chapter.start_seconds && citationFocus.seconds < chapter.end_seconds)
    : null;
  const segmentMatch = findNearestTranscriptSegment(chapterById ? [chapterById] : chapters, citationFocus);
  const chapter = chapterById ?? segmentMatch?.chapter ?? chapterByTime;
  if (!chapter) {
    return null;
  }
  const segmentIndex = segmentMatch?.chapter.id === chapter.id ? segmentMatch.index : -1;
  return {
    chapterId: chapter.id,
    segmentId: segmentIndex >= 0 ? `overview-transcript-segment-${chapter.id}-${segmentIndex}` : null,
    segmentIndex: segmentIndex >= 0 ? segmentIndex : null,
  };
}

function findNearestTranscriptSegment(chapters, citationFocus) {
  const matchedText = normalizeReadingTargetText(citationFocus.matchedText);
  if (matchedText) {
    for (const chapter of chapters) {
      const index = (chapter.transcript_segments ?? []).findIndex((segment) => normalizeReadingTargetText(segment.text).includes(matchedText));
      if (index >= 0) return { chapter, index };
    }
  }
  if (typeof citationFocus.seconds !== "number") {
    return null;
  }
  const citationStart = citationFocus.seconds;
  const citationEnd = typeof citationFocus.endSeconds === "number" ? citationFocus.endSeconds : citationStart;
  const playbackTarget = findPlaybackTarget({ chapters }, citationStart);
  if (Number.isInteger(playbackTarget?.segmentIndex)) {
    return {
      chapter: chapters.find((chapter) => chapter.id === playbackTarget.chapterId),
      index: playbackTarget.segmentIndex,
    };
  }
  let closest = null;

  chapters.forEach((chapter) => {
    const segments = Array.isArray(chapter.transcript_segments) ? chapter.transcript_segments : [];
    segments.forEach((segment, index) => {
      const distance = intervalDistance(
        citationStart,
        citationEnd,
        segment.start_seconds,
        segment.end_seconds,
      );
      if (closest === null || distance < closest.distance) {
        closest = { chapter, index, distance };
      }
    });
  });
  return closest;
}

function intervalDistance(start, end, candidateStart, candidateEnd) {
  if (end < candidateStart) {
    return candidateStart - end;
  }
  if (start > candidateEnd) {
    return start - candidateEnd;
  }
  return 0;
}
