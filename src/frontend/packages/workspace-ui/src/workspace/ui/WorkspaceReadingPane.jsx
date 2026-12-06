import {useWorkspaceRuntime} from "../../runtime/WorkspaceProvider";
import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from "react";

import { WorkspaceStateBlock } from "./shared/WorkspaceStateBlock";
import { WorkspaceToolGrid } from "./shared/WorkspaceToolGrid";
import { WorkspaceToolHeader } from "./shared/WorkspaceToolHeader";
import { WorkspaceContentReadNotice } from "./shared/WorkspaceContentReadNotice";
import { buildWorkspaceToolExportActions } from "./workspaceToolExports";
import { isPlaygroundSeries } from "../model/workspaceControllerConstants";
import { useReadingSelection } from "../model/useReadingSelection";
import { WorkspaceReadingSelectionToolbar } from "./shared/WorkspaceReadingSelectionToolbar";
import { WorkspaceReadingGuide } from "./shared/WorkspaceReadingGuide";
import { WorkspaceReadingToolbar } from "./shared/WorkspaceReadingToolbar";
import { WorkspaceReaderPreferencesControls } from "./WorkspaceLazyExports";
import { WorkspaceReadingLayoutSwitcher } from "./shared/WorkspaceReadingLayoutSwitcher";
import { WorkspaceDialog } from "./shared/WorkspaceDialog";
import { SERIES_LEARNING_TOOLS, VIDEO_LEARNING_TOOLS } from "./workspaceLearningTools";
import {
  SERIES_TOOL_TILES,
  SERIES_STUDIO_TOOL_TILES,
  SOURCE_MISSING_STATUS,
  TOOL_TILES,
  describeToolState,
  getToolState,
  resolveToolMeta,
} from "./workspaceToolMeta";

const WorkspaceKnowledgeCardsView = lazy(() =>
  import("./views/WorkspaceKnowledgeCardsView").then((module) => ({
    default: module.WorkspaceKnowledgeCardsView,
  })),
);
const WorkspaceMindmapView = lazy(() =>
  import("./views/WorkspaceMindmapView").then((module) => ({
    default: module.WorkspaceMindmapView,
  })),
);
const WorkspaceNotesView = lazy(() =>
  import("./views/WorkspaceNotesView").then((module) => ({
    default: module.WorkspaceNotesView,
  })),
);
const WorkspaceAiSummaryView = lazy(() =>
  import("./views/WorkspaceAiSummaryView").then((module) => ({ default: module.WorkspaceAiSummaryView })),
);
const WorkspaceOverviewView = lazy(() =>
  import("./views/WorkspaceOverviewView").then((module) => ({
    default: module.WorkspaceOverviewView,
  })),
);
const WorkspacePreviewView = lazy(() =>
  import("./views/WorkspacePreviewView").then((module) => ({
    default: module.WorkspacePreviewView,
  })),
);
const WorkspaceSeriesHomeView = lazy(() =>
  import("./views/WorkspaceSeriesHomeView").then((module) => ({
    default: module.WorkspaceSeriesHomeView,
  })),
);
const WorkspaceSeriesMindmapView = lazy(() =>
  import("./views/WorkspaceSeriesMindmapView").then((module) => ({
    default: module.WorkspaceSeriesMindmapView,
  })),
);
const WorkspaceSeriesOverviewView = lazy(() =>
  import("./views/WorkspaceSeriesOverviewView").then((module) => ({
    default: module.WorkspaceSeriesOverviewView,
  })),
);
const WorkspacePracticeView = lazy(() => import("./views/WorkspacePracticeView").then((module) => ({ default: module.WorkspacePracticeView })));

const WorkspaceStudioHomeView = lazy(() =>
  import("./views/WorkspaceStudioHomeView").then((module) => ({
    default: module.WorkspaceStudioHomeView,
  })),
);

export function WorkspaceReadingPane({
  ui,
  learning = null,
  showLearningProgress = false,
  practiceEntry = null,
  linkedPracticeRecordId = null,
  onSelectedPracticeRecordChange = null,
  onActivePracticeRecordChange = null,
  onDismissMissingPracticeRecord = null,
  readingTarget = null,
  onSelectedNoteChange = null,
  onDismissMissingNote = null,
  readingReturn = null,
  onReadingReturnConsumed = null,
  onPrepareQuestion = null,
  onOpenReadingMarks = null,
  onOpenReadingReference = null,
  onOpenSearchSourcePreview = null,
  readingGuideRequest = null,
  tools,
  chat,
  summary,
  aiSummary,
  aiSummaryTemplate,
  onAiSummaryTemplateChange,
  videoContentRead,
  onRetryVideoContent,
  playbackTime,
  followOverviewPlayback,
  onFollowOverviewPlaybackChange,
  mindmap,
  knowledgeCards,
  knowledgeCardsGenerating,
  knowledgeCardsGenerationProgress,
  knowledgeCardsFeedback,
  knowledgeCardsError,
  knowledgeCardsRecoveryPending,
  onRetryKnowledgeCards,
  notes,
  activeSeries,
  selectedVideo,
  selectedContextType,
  selectedNode,
  previewUrl,
  playerSeekRequest,
  citationFocus,
  toolId,
  selectedChapterId,
  summaryLoading,
  aiSummaryLoading,
  generatingAiSummary,
  aiSummaryNotice,
  aiSummaryOperation,
  aiSummaryPipeline = null,
  aiSummaryCheckpoint = null,
  onRetryPipelineStage = null,
  mindmapLoading,
  mindmapError,
  onRetryMindmap,
  knowledgeCardsLoading,
  notesLoading,
  savingNote,
  isGeneratingMindmapSelectedVideo,
  isGeneratingSelectedVideo,
  seriesMindmap,
  seriesMindmapAvailable,
  seriesMindmapLoading,
  seriesMindmapError,
  onRetrySeriesMindmap,
  seriesOverviewSummariesByVideoId,
  seriesOverviewLoading,
  seriesOverviewStatusByVideoId,
  onRetrySeriesOverview,
  generatingSeriesMindmap,
  onGenerateSeriesMindmap,
  onSelectVideo,
  onOpenVideoSummary,
  onOpenPracticeVideo,
  onOpenPracticeIssueEntry = null,
  mindmapGenerationProgress,
  onSelectTool,
  onFocusNode,
  onSeek,
  onGenerateMindmap,
  onGenerateKnowledgeCards,
  onClearKnowledgeCardsFeedback,
  onGenerateAiSummary,
  onResumeAiSummary,
  onForgetAiSummary,
  onUpdateAiSummary,
  onCreateNote,
  onUpdateNote,
  onDeleteNote,
  onLoadTranscriptMarkdown,
  onLoadSummaryMarkdown,
  onUpdateSummary,
  onUpdateTranscript,
  onUploadSrt,
  onRestoreAutomaticTranscript,
  onOpenCitationSeek = null,
  onOpenCitationReference,
  onPanelSelectTool = null,
  embeddedInStudioPanel = false,
}) {
 const {api,host,readerPreferences}=useWorkspaceRuntime();
  const isStudioHome = toolId === "studio";
  const isSeriesHome = toolId === "series-home";
  const isMindmapTool = toolId === "mindmap" || toolId === "series-mindmap";
  const isPlaygroundHome = isPlaygroundSeries(activeSeries) && !selectedVideo;
  const seriesVideos = activeSeries?.videos ?? [];
  const processedSeriesCount = seriesVideos.filter((video) => video.processed).length;
  const toolParentLabel = selectedContextType === "series" ? "系列工具" : "视频工具";
  const toolParentShortLabel = selectedContextType === "series" ? "系列" : "视频";
  const currentToolMeta = resolveToolMeta(toolId);
  const rawPreviewSource = tools?.preview?.previewUrl ?? previewUrl;
  const previewSource = rawPreviewSource ? api.resourceUrl(rawPreviewSource) : undefined;
  const previewSubtitleSource = tools?.preview?.subtitleUrl ?? null;
  const toolHeaderBadge = resolveSeriesOverviewBadge({
    toolId,
    activeSeries,
    seriesOverviewSummariesByVideoId,
    seriesOverviewLoading,
  });
  const sourceMissing = selectedContextType === "video" && selectedVideo?.status === "source_missing";
  const overviewRead = videoContentRead?.parts?.summary;
  const aiSummaryRead = videoContentRead?.parts?.aiSummary;
  const overviewTools = summary || overviewRead?.status === "loading"
    ? { ...tools, overview: { ...tools?.overview, generated: true } } : tools;
  const overviewReadBlocked = !summary && Boolean(overviewRead?.error);
  const aiSummaryReadBlocked = !aiSummary && !aiSummaryOperation && Boolean(aiSummaryRead?.error);
  const bodyRef = useRef(null);
  const readerPreferencesTrigger = useRef(null);
  const [readerPreferencesOpen, setReaderPreferencesOpen] = useState(false);
  const [noteReading, setNoteReading] = useState(false);
  const summaryEditIdentity = JSON.stringify([activeSeries?.id, selectedVideo?.id]);
  const [summaryEditing, setSummaryEditing] = useState(null);
  const onSummaryEditingChange = useCallback((editing) => setSummaryEditing(editing ? summaryEditIdentity : null), [summaryEditIdentity]);
  const supportsSelection = selectedContextType === "video" && Boolean(selectedVideo)
    && (toolId === "ai-summary" && Boolean(aiSummary) && summaryEditing !== summaryEditIdentity || toolId === "overview" && Boolean(summary) || toolId === "notes" && noteReading);
  const sourceIdentity = useMemo(() => JSON.stringify([learning?.scope?.workspace_id, learning?.scope?.actor_id,
    toolId === "ai-summary" ? [toolId, aiSummary?.title, aiSummary?.content]
      : toolId === "overview" ? [toolId, summary] : [toolId, notes?.notes?.map((note) => [note.id, note.title, note.content, note.version])]]),
    [learning?.scope?.workspace_id, learning?.scope?.actor_id, toolId, aiSummary?.title, aiSummary?.content, summary, notes]);
  const selectionState = useReadingSelection({ api, containerRef: bodyRef, seriesId: activeSeries?.id, videoId: selectedVideo?.id,
    enabled: supportsSelection, sourceIdentity, onPrepareQuestion });
  const [readingGuideOpen, setReadingGuideOpen] = useState(false);
  useEffect(() => { setReadingGuideOpen(Boolean(readingGuideRequest)); }, [readingGuideRequest, activeSeries?.id, selectedVideo?.id, toolId, api]);
  const safeReadingTarget = readingTarget && readingTarget.seriesId === activeSeries?.id && readingTarget.videoId === selectedVideo?.id ? readingTarget : null;

  function openAiSummaryTranscript(reference) {
    if (!reference || !Number.isFinite(reference.seconds)) {
      return;
    }
    onOpenCitationReference?.({
      ...reference,
      videoId: reference.videoId || selectedVideo?.id,
    });
  }

  function openCitationSeek(reference) {
    if (!reference || typeof reference.seconds !== "number" || !Number.isFinite(reference.seconds) || reference.seconds < 0) {
      return;
    }
    const defaultSeriesId = !reference.seriesId && (!reference.videoId || reference.videoId === selectedVideo?.id)
      ? activeSeries?.id
      : null;
    const defaultVideoId = !reference.videoId ? selectedVideo?.id : null;
    onOpenCitationSeek?.({
      ...reference,
      ...(defaultSeriesId ? { seriesId: defaultSeriesId } : {}),
      ...(defaultVideoId ? { videoId: defaultVideoId } : {}),
    });
  }

  return (
    <section className="workspace-reading-pane @container relative flex h-full min-h-0 w-full min-w-0 flex-col bg-transparent">
      {/* 面板宽度是拖拽的（最小 320px），字号与间距都比视口更早到临界点：
          这里按容器宽度整体收一档，否则窄面板下每层留白叠加起来要拉很长才换行。 */}
      <div className={`flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden ${isMindmapTool ? "p-0" : "gap-3 p-4 @[480px]:gap-4 @[480px]:px-5 @[480px]:py-4"}`}>
        {!activeSeries ? (
          <WorkspaceStateBlock
            title="等待系列"
            description="从左侧打开一个系列，这里会显示它的工具。"
            dashed
          />
        ) : (
          <div key={`${selectedContextType}:${toolId}:${selectedVideo?.id ?? activeSeries.id}`} className="motion-fade-scale flex h-full min-h-0 min-w-0 flex-col">
            {!embeddedInStudioPanel && !(isStudioHome && onPanelSelectTool) ? (
              <header className="mb-4 flex shrink-0 flex-col gap-3 @[480px]:gap-4">
              {isStudioHome ? (
                <WorkspaceHomeHeader
                  title={isPlaygroundHome
                    ? activeSeries.title
                    : selectedContextType === "series"
                      ? activeSeries?.title
                      : selectedVideo?.title ?? "视频工具"}
                  description={isPlaygroundHome ? "从左侧选择一个媒体文件，进入对应的单项工具页。" : "选择一个工具开始整理、阅读或提问。"}
                />
              ) : isSeriesHome ? (
                <WorkspaceHomeHeader
                  title={activeSeries.title}
                  description="可以在对话栏里问整个系列的内容。"
                >
                </WorkspaceHomeHeader>
              ) : (
                <WorkspaceToolHeader
                  meta={currentToolMeta}
                  badge={toolHeaderBadge}
                  aiGenerated={toolId !== "notes"}
                  onBack={() => onSelectTool("studio")}
                  parentLabel={toolParentLabel}
                  parentShortLabel={toolParentShortLabel}
                  exportActions={buildWorkspaceToolExportActions({
                    activeSeries,
                    notes,
                    summary,
                    mindmap,
                    seriesMindmap,
                    toolId,
                    selectedVideo,
                    tools,
                  })}
                />
              )}
              </header>
            ) : null}

            {selectedContextType === "video" ? <WorkspaceContentReadNotice record={videoContentRead} toolId={toolId}
              generated={Boolean(selectedVideo?.processed || summary || aiSummary)} onRetry={onRetryVideoContent} /> : null}
            <div ref={bodyRef} data-reader-preferences={supportsSelection ? "true" : undefined}
              style={supportsSelection && readerPreferences ? { "--reader-font-size": `${readerPreferences.applied.font_size}px`,
                "--reader-line-height": readerPreferences.applied.line_height, "--reader-line-width": `${readerPreferences.applied.line_width_px}px` } : undefined}
              className={`workspace-reading-body relative min-h-0 min-w-0 flex-1 ${isMindmapTool ? "overflow-hidden" : "overflow-y-auto"}`}>
              {supportsSelection && readingGuideOpen ? <WorkspaceReadingGuide key={`${activeSeries.id}:${selectedVideo.id}:${toolId}`} containerRef={bodyRef}
                selectionState={selectionState} toolId={toolId} onClose={() => setReadingGuideOpen(false)}
                loading={toolId === "ai-summary" ? aiSummaryLoading : toolId === "overview" ? summaryLoading : notesLoading}
                readError={toolId === "ai-summary" ? aiSummaryRead?.error : toolId === "overview" ? overviewRead?.error : ""}
                onOpenReadingMarks={onOpenReadingMarks ? () => { setReadingGuideOpen(false); selectionState.dismissNotice(); onOpenReadingMarks({ seriesId: activeSeries.id, videoId: selectedVideo.id }); } : null} /> : null}
              <Suspense fallback={<WorkspaceToolLoadingState toolName={currentToolMeta.label} />}>
                  {isSeriesHome ? (
                    <div className="flex flex-col gap-6">
                      <WorkspaceToolGrid
                        title="系列工具"
                        contextTitle={activeSeries?.title}
                        items={buildSeriesToolItems({
                          activeSeries,
                          seriesMindmapAvailable,
                          seriesMindmapGenerated: Boolean(seriesMindmap),
                        })}
                        onSelect={onSelectTool}
                        focusTarget
                      />
                      <WorkspaceSeriesHomeView activeSeries={activeSeries} />
                    </div>
                  ) : null}
                  {toolId === "series-mindmap" ? (
                    <WorkspaceSeriesMindmapView
                      seriesId={activeSeries.id}
                      seriesMindmap={seriesMindmap}
                      seriesMindmapAvailable={seriesMindmapAvailable}
                      seriesMindmapLoading={seriesMindmapLoading}
                      seriesMindmapError={seriesMindmapError}
                      onRetrySeriesMindmap={onRetrySeriesMindmap}
                      generatingSeriesMindmap={generatingSeriesMindmap}
                      selectedNode={selectedNode}
                      onFocusNode={onFocusNode}
                      onGenerateSeriesMindmap={onGenerateSeriesMindmap}
                      mindmapGenerationProgress={mindmapGenerationProgress}
                      pipeline={aiSummaryPipeline}
                      onRetryPipelineStage={onRetryPipelineStage}
                      theme={ui?.theme}
                    />
                  ) : null}
                  {toolId === "series-overview" ? (
                    <WorkspaceSeriesOverviewView
                      activeSeries={activeSeries}
                      ui={ui}
                      summariesByVideoId={seriesOverviewSummariesByVideoId}
                      loading={seriesOverviewLoading}
                      statusByVideoId={seriesOverviewStatusByVideoId}
                      onRetry={onRetrySeriesOverview}
                      citationFocus={citationFocus}
                      onOpenVideoSummary={(videoId) => {
                        if (onOpenVideoSummary) {
                          onOpenVideoSummary(videoId);
                          return;
                        }
                        onSelectVideo(activeSeries.id, videoId);
                        onSelectTool("overview");
                      }}
                    />
                  ) : null}
                  {isStudioHome ? (
                    <div className="pb-8 pt-2">
                      {isPlaygroundHome ? (
                        <WorkspaceStateBlock
                          title="选择要处理的视频文件"
                          description=""
                          dashed
                        />
                      ) : (
                        <WorkspaceToolGrid
                          title={toolParentLabel}
                          contextTitle={selectedContextType === "series"
                            ? activeSeries?.title
                            : selectedVideo?.title ?? "选择一个工具继续处理当前视频。"}
                          items={(selectedContextType === "series" ? SERIES_LEARNING_TOOLS : VIDEO_LEARNING_TOOLS)
                            .filter(({ id }) => id !== "studio" && (id !== "preview" || host.features?.mediaPreview !== false))
                            .map(({ id }) => [id, (selectedContextType === "series" ? SERIES_STUDIO_TOOL_TILES : TOOL_TILES)[id]])
                            .map(([toolId, meta]) => ({
                              id: toolId,
                              meta,
                              // Series tools have no per-video `tools` snapshot; without this branch every
                              // tile fell back to describeToolState(null) and showed 读取中 forever.
                              description: selectedContextType === "series" && toolId === "ai-chat" ? "询问整个系列的内容" : undefined,
                              disabled: selectedContextType === "series"
                                ? toolId === "ai-chat" && processedSeriesCount === 0
                                : sourceMissing || getToolState(tools, toolId, selectedVideo)?.available === false,
                              status: sourceMissing
                                ? SOURCE_MISSING_STATUS
                                : selectedContextType === "series"
                                  ? resolveSeriesToolStatus({
                                      toolId,
                                      processedVideoCount: processedSeriesCount,
                                      totalVideoCount: seriesVideos.length,
                                      seriesMindmapAvailable,
                                      seriesMindmapGenerated: Boolean(seriesMindmap),
                                    })
                                  : describeToolState(toolId, getToolState(tools, toolId, selectedVideo)),
                            }))}
                          onSelect={onSelectTool}
                          focusTarget
                        />
                      )}
                    </div>
                  ) : null}
                  {toolId === "overview" && !overviewReadBlocked ? (
                    <WorkspaceOverviewView
                      ui={ui}
                      learning={learning}
                      readingTarget={safeReadingTarget}
                      readingReturn={readingReturn}
                      onReadingReturnConsumed={onReadingReturnConsumed}
                      onOpenSearchSourcePreview={onOpenSearchSourcePreview}
                      tools={overviewTools}
                      summary={summary}
                      playbackTime={playbackTime}
                      followOverviewPlayback={followOverviewPlayback}
                      onFollowOverviewPlaybackChange={onFollowOverviewPlaybackChange}
                      selectedVideo={selectedVideo}
                      selectedChapterId={selectedChapterId}
                      citationFocus={citationFocus}
                      summaryLoading={summaryLoading && !summary}
                      canEdit={host.features?.contentEditing !== false}
                      isGeneratingSelectedVideo={isGeneratingSelectedVideo}
                      onSeek={onSeek}
                      onLoadTranscriptMarkdown={onLoadTranscriptMarkdown}
                      onLoadSummaryMarkdown={onLoadSummaryMarkdown}
                      onUpdateSummary={onUpdateSummary}
                      onUpdateTranscript={onUpdateTranscript}
                      onOpenAiSummary={() => onSelectTool("ai-summary")}
                      onUploadSrt={onUploadSrt}
                      onRestoreAutomaticTranscript={onRestoreAutomaticTranscript}
                    />
                  ) : null}
                  {toolId === "ai-summary" && !aiSummaryReadBlocked ? (
                    <WorkspaceAiSummaryView
                      styleContext={{ title: selectedVideo?.title, courseTitle: activeSeries?.title, summary }}
                      key={`${activeSeries?.id}:${selectedVideo?.id}`}
                      aiSummary={aiSummary}
                      aiSummaryTemplate={aiSummaryTemplate}
                      onAiSummaryTemplateChange={onAiSummaryTemplateChange}
                      learning={learning}
                      readingTarget={safeReadingTarget?.sourceKind === "ai_summary" ? safeReadingTarget : null}
                      onOpenSearchSourcePreview={onOpenSearchSourcePreview}
                      loading={aiSummaryLoading}
                      generating={generatingAiSummary || tools?.aiSummary?.status === "running"}
                      statusMessage={aiSummaryNotice}
                      operation={aiSummaryOperation}
                      pipeline={aiSummaryPipeline}
                      checkpoint={aiSummaryCheckpoint}
                      onRetryPipelineStage={onRetryPipelineStage}
                      canGenerate={!(selectedVideo?.isLinked === true || selectedVideo?.status === "linked")}
                      canEdit={host.features?.aiSummaryEditing !== false}
                      canRegenerate={host.features?.sourceRegeneration !== false}
                      compactHeader={embeddedInStudioPanel}
                      onGenerate={onGenerateAiSummary}
                      onResume={onResumeAiSummary}
                      onForget={onForgetAiSummary}
                      onUpdate={onUpdateAiSummary}
                      onEditingChange={onSummaryEditingChange}
                      noteImageContext={activeSeries && selectedVideo ? { seriesId: activeSeries.id, videoId: selectedVideo.id, durationSeconds: Number.POSITIVE_INFINITY } : null}
                      onSeek={onSeek}
                      onOpenCitationSeek={onOpenCitationSeek ? openCitationSeek : null}
                      onOpenCitationReference={openAiSummaryTranscript}
                      onOpenPracticeIssueEntry={onOpenPracticeIssueEntry}
                      onOpenTranscriptAtTime={openAiSummaryTranscript}
                    />
                  ) : null}
                  {toolId === "mindmap" ? (
                    <WorkspaceMindmapView
                      tools={tools}
                      mindmap={mindmap}
                      selectedNode={selectedNode}
                      mindmapLoading={mindmapLoading}
                      mindmapError={mindmapError}
                      onRetryMindmap={onRetryMindmap}
                      isGeneratingMindmapSelectedVideo={isGeneratingMindmapSelectedVideo}
                      onFocusNode={onFocusNode}
                      onGenerateMindmap={onGenerateMindmap}
                      seriesId={activeSeries?.id}
                      videoId={selectedVideo?.id}
                      mindmapGenerationProgress={mindmapGenerationProgress}
                      theme={ui?.theme}
                    />
                  ) : null}
                  {toolId === "knowledge-cards" ? (
                    <WorkspaceKnowledgeCardsView
                      tools={tools}
                      knowledgeCards={knowledgeCards}
                      knowledgeCardsGenerating={knowledgeCardsGenerating}
                      knowledgeCardsGenerationProgress={knowledgeCardsGenerationProgress}
                      knowledgeCardsFeedback={knowledgeCardsFeedback}
                      knowledgeCardsError={knowledgeCardsError}
                      knowledgeCardsRecoveryPending={knowledgeCardsRecoveryPending}
                      onRetryKnowledgeCards={onRetryKnowledgeCards}
                      knowledgeCardsLoading={knowledgeCardsLoading}
                      onGenerateKnowledgeCards={onGenerateKnowledgeCards}
                      onClearKnowledgeCardsFeedback={onClearKnowledgeCardsFeedback}
                      onOpenCitationSeek={onOpenCitationSeek ? openCitationSeek : null}
                      onOpenCitationReference={openAiSummaryTranscript}
                      pipeline={aiSummaryPipeline}
                      onRetryPipelineStage={onRetryPipelineStage}
                    />
                  ) : null}
                  {toolId === "practice" ? (
                    <WorkspacePracticeView
                      key={`${activeSeries.id}:${selectedVideo?.id ?? "series"}`}
                      seriesId={activeSeries.id}
                      selectedVideo={selectedVideo}
                      videos={seriesVideos}
                      onOpenVideo={onOpenPracticeVideo ?? ((videoId) => { onSelectVideo(activeSeries.id, videoId); onSelectTool("practice"); })}
                      onOpenCitationSeek={onOpenCitationSeek ? openCitationSeek : null}
                      onOpenCitationReference={openAiSummaryTranscript}
                      initialSetId={practiceEntry?.setId}
                      initialAttemptId={practiceEntry?.attemptId}
                      initialMode={practiceEntry?.mode}
                      initialQuestionId={practiceEntry?.questionId}
                      strictEntry={practiceEntry?.strict === true}
                      linkedRecordId={practiceEntry?.strict === true ? null : linkedPracticeRecordId}
                      onSelectedSetChange={onSelectedPracticeRecordChange}
                      onActiveSetChange={onActivePracticeRecordChange}
                      onDismissMissingPracticeRecord={onDismissMissingPracticeRecord}
                      initialScope={practiceEntry?.scope}
                      initialSourceVersion={practiceEntry?.sourceVersion}
                      initialIssueId={practiceEntry?.issueId}
                      entryRevision={practiceEntry?.revision}
                    />
                  ) : null}
                  {toolId === "notes" ? (
                    <WorkspaceNotesView
                      onReadingModeChange={setNoteReading}
                      notes={notes}
                      readingTarget={safeReadingTarget?.sourceKind === "manual_note" ? safeReadingTarget : null}
                      onOpenSearchSourcePreview={onOpenSearchSourcePreview}
                      onSelectedNoteChange={onSelectedNoteChange}
                      onDismissMissingNote={onDismissMissingNote}
                      notesLoading={notesLoading}
                      savingNote={savingNote}
                      onCreateNote={onCreateNote}
                      onUpdateNote={onUpdateNote}
                      onDeleteNote={onDeleteNote}
                      noteImageContext={activeSeries && selectedVideo ? {
                        seriesId: activeSeries.id,
                        videoId: selectedVideo.id,
                        durationSeconds: Array.isArray(summary?.chapters)
                          ? Math.max(0, ...summary.chapters.map((chapter) => Number.isFinite(chapter.end_seconds) ? chapter.end_seconds : 0))
                          : Number.POSITIVE_INFINITY,
                      } : null}
                      onSeek={onSeek}
                    />
                  ) : null}
                  {toolId === "preview" ? (
                    <WorkspacePreviewView previewSource={previewSource} previewSubtitleSource={previewSubtitleSource} previewSeekRequest={playerSeekRequest} />
                  ) : null}
              </Suspense>
            </div>
            {supportsSelection ? <WorkspaceReadingToolbar footer learning={showLearningProgress ? learning : null} selectionState={selectionState}
              onRetryContent={onRetryVideoContent} guideOpen={readingGuideOpen} onOpenGuide={() => setReadingGuideOpen(value => !value)}
              preferencesTrigger={readerPreferencesTrigger} onOpenPreferences={() => { selectionState.clear(); setReaderPreferencesOpen(true); }}
              onOpenMarks={onOpenReadingMarks ? () => {
                const open = () => onOpenReadingMarks({ seriesId: activeSeries.id, videoId: selectedVideo.id });
                if (selectionState.saveConflict) return selectionState.viewSaved(open);
                selectionState.clear();
                return open();
              } : null} /> : null}
          </div>
        )}
      </div>
      <WorkspaceReadingSelectionToolbar selectionState={selectionState} canPrepareQuestion={Boolean(onPrepareQuestion)}
        onOpenReadingMarks={onOpenReadingMarks ? () => onOpenReadingMarks({ seriesId: activeSeries.id, videoId: selectedVideo.id }) : null} />
      <WorkspaceDialog open={readerPreferencesOpen} title="阅读设置" onClose={() => setReaderPreferencesOpen(false)}
        returnFocusRef={readerPreferencesTrigger} className="max-h-full max-w-lg">
        <WorkspaceReadingLayoutSwitcher variant="cards" />
        <WorkspaceReaderPreferencesControls compact />
      </WorkspaceDialog>
    </section>
  );
}

/**
 * 会话标题由用户/Agent 生成，可能整条只是一个分隔符（例如 "·"），
 * 之前会被原样渲染成卡片上的状态文字。这里先剥掉首尾装饰性标点，
 * 再截断；只有确实没有内容时才回退到"当前对话"。
 */
function buildSeriesToolItems({ activeSeries, seriesMindmapAvailable, seriesMindmapGenerated = false }) {
  const videos = activeSeries?.videos ?? [];
  const processedVideoCount = videos.filter((video) => video.processed).length;

  return Object.entries(SERIES_TOOL_TILES).map(([toolId, meta]) => ({
    id: toolId,
    meta,
    status: resolveSeriesToolStatus({
      toolId,
      processedVideoCount,
      totalVideoCount: videos.length,
      seriesMindmapAvailable,
      seriesMindmapGenerated,
    }),
  }));
}

function resolveSeriesToolStatus({ toolId, processedVideoCount, totalVideoCount, seriesMindmapAvailable, seriesMindmapGenerated = false }) {
  if (toolId === "practice") return { label: "选择视频开始练习", tone: "ready" };
  if (toolId === "ai-chat") return processedVideoCount > 0
    ? { label: "可提问整个系列", tone: "ready" }
    : { label: "需先处理至少一个视频", tone: "blocked" };
  if (toolId === "series-overview") {
    return totalVideoCount === 0
      ? { label: "暂无视频", tone: "pending" }
      : processedVideoCount > 0
        ? { label: `已处理 ${processedVideoCount} / ${totalVideoCount} 视频`, tone: "ready" }
        : { label: "等待视频处理", tone: "pending" };
  }

  if (toolId === "series-mindmap") {
    if (seriesMindmapGenerated) {
      return { label: "已生成", tone: "ready" };
    }
    return seriesMindmapAvailable
      ? { label: "可生成", tone: "pending" }
      : { label: "需先生成 AI 概括", tone: "blocked" };
  }

  return null;
}

function resolveSeriesOverviewBadge({
  toolId,
  activeSeries,
  seriesOverviewSummariesByVideoId,
  seriesOverviewLoading,
}) {
  if (toolId !== "series-overview" || seriesOverviewLoading) {
    return null;
  }
  const videos = activeSeries?.videos ?? [];
  if (!videos.length) {
    return null;
  }
  const generated = videos.filter((video) => seriesOverviewSummariesByVideoId?.[video.id]).length;
  return `${generated} / ${videos.length} 视频概括`;
}

function WorkspaceHomeHeader({ title, description, children }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-[min(100%,20rem)] flex-1">
        <h2 className="break-words text-[28px] font-semibold leading-[1.12] tracking-[-0.03em] text-strong">{title}</h2>
        <p className="mt-2 text-[14px] leading-6 text-subtle">{description}</p>
      </div>
      {children ? <div className="ml-auto shrink-0">{children}</div> : null}
    </div>
  );
}

function WorkspaceToolLoadingState({ toolName }) {
  return (
    <WorkspaceStateBlock
      title={`正在载入${toolName}`}
      loading
    />
  );
}
