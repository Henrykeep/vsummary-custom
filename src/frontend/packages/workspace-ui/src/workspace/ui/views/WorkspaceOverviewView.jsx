import { useRef, useState } from "react";
import { LoaderCircle, Pencil } from "lucide-react";

import { WorkspaceStateBlock } from "../shared/WorkspaceStateBlock";
import { WorkspaceContentEditorModal } from "./WorkspaceContentEditorModal";
import { WorkspaceOverviewContent } from "./WorkspaceOverviewContent";
import "./workspaceReadingControls.css";
import "./workspaceOverview.css";

export function WorkspaceOverviewView({
  ui,
  learning = null,
  readingTarget = null,
  readingReturn = null,
  onReadingReturnConsumed = null,
  onOpenSearchSourcePreview = null,
  tools,
  summary,
  playbackTime,
  followOverviewPlayback,
  onFollowOverviewPlaybackChange,
  selectedVideo,
  selectedChapterId,
  citationFocus,
  summaryLoading,
  canEdit = true,
  isGeneratingSelectedVideo,
  onSeek,
  onLoadTranscriptMarkdown,
  onLoadSummaryMarkdown,
  onUpdateSummary,
  onUpdateTranscript,
  onOpenAiSummary,
}) {
  const [editorOpen, setEditorOpen] = useState(false);
  const contentRef = useRef(null);
  const hasSummary = Boolean(summary);
  const overviewTitle = summary?.title ?? selectedVideo?.title ?? "章节导读与原文";

  if (!selectedVideo) {
    return (
      <WorkspaceStateBlock
        title="等待视频"
        description="在左侧选一个视频，这里会显示章节导读，以及可按章展开的完整原文。"
        dashed
      />
    );
  }

  if (!tools?.overview.generated) {
    return (
      <WorkspaceStateBlock
        title={overviewTitle}
        description="章节导读会在生成 AI 概括时一起整理好；原文逐字稿按章节保留，并带有时间点。"
        actionLabel="前往 AI 概括"
        onAction={onOpenAiSummary}
      >
        {isGeneratingSelectedVideo ? (
          <div className="motion-fade-up mt-6 w-full max-w-xl">
            <div className="motion-busy-button inline-flex items-center gap-2 rounded-full border border-line bg-surface px-4 py-2 text-sm text-subtle shadow-sm">
              <LoaderCircle size={16} strokeWidth={2.2} className="animate-spin text-accent" />
              正在整理章节导读与原文...
            </div>
            <div className="workspace-elevated-panel mt-6 rounded-3xl border p-6">
              <div className="motion-shimmer h-3 w-24 rounded-full bg-soft"></div>
              <div className="motion-shimmer mt-5 h-7 w-3/4 rounded-2xl bg-soft"></div>
              <div className="motion-shimmer mt-4 h-4 w-full rounded-full bg-soft"></div>
              <div className="motion-shimmer mt-3 h-4 w-5/6 rounded-full bg-soft"></div>
              <div className="motion-shimmer mt-8 h-24 w-full rounded-2xl bg-soft"></div>
            </div>
          </div>
        ) : null}
      </WorkspaceStateBlock>
    );
  }

  if (summaryLoading) {
    return (
      <WorkspaceStateBlock
        title={overviewTitle}
        description="正在读取已生成的章节导读与原文。"
        loading
      />
    );
  }

  if (!hasSummary) {
    return null;
  }

  return (
    <div ref={contentRef} className="workspace-overview-view mx-auto flex w-full max-w-[960px] flex-col gap-4 pb-12">
      {isGeneratingSelectedVideo ? (
        <div className="flex items-center gap-2 rounded-lg border border-accent/25 bg-accent/5 px-3 py-2 text-sm text-body">
          <LoaderCircle size={16} className="animate-spin text-accent" />
          正在整理章节导读与原文，当前仍显示上一次结果。
        </div>
      ) : null}
      <div className="workspace-overview-toolbar">
        <h2>章节与原文</h2>
        <div className="workspace-overview-actions">
          {ui.showTakeaways && summary.key_takeaways.length ? <button type="button" className="workspace-summary-reading-action" onClick={() => {
            onFollowOverviewPlaybackChange?.(false);
            const takeaways = contentRef.current?.querySelector("[data-overview-takeaways]");
            // Jump directly so lazy chapter images cannot move the target during an animation.
            takeaways?.scrollIntoView?.({ behavior: "instant", block: "start" });
            takeaways?.querySelector("[data-overview-takeaways-heading]")?.focus({ preventScroll: true });
          }}>关键收获 <span className="tabular-nums">{summary.key_takeaways.length}</span></button> : null}
          {canEdit ? <button type="button" onClick={() => setEditorOpen(true)} className="workspace-summary-reading-action"><Pencil size={14} strokeWidth={1.8} />编辑内容</button> : null}
        </div>
      </div>
      <WorkspaceOverviewContent
        key={selectedVideo.id}
        ui={ui}
        summary={summary}
        learning={learning}
        readingTarget={readingTarget}
        readingReturn={readingReturn}
        onReadingReturnConsumed={onReadingReturnConsumed}
        onOpenSearchSourcePreview={onOpenSearchSourcePreview}
        playbackTime={playbackTime}
        followOverviewPlayback={followOverviewPlayback}
        onFollowOverviewPlaybackChange={onFollowOverviewPlaybackChange}
        selectedChapterId={selectedChapterId}
        citationFocus={citationFocus}
        onSeek={onSeek}
      />
      {canEdit && editorOpen ? <WorkspaceContentEditorModal onClose={() => setEditorOpen(false)} onLoadSummaryMarkdown={onLoadSummaryMarkdown} onLoadTranscriptMarkdown={onLoadTranscriptMarkdown} onUpdateSummary={onUpdateSummary} onUpdateTranscript={onUpdateTranscript} /> : null}
    </div>
  );
}
