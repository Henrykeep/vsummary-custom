import { lazy, Suspense } from "react";

const WorkspaceReadingPane = lazy(() =>
  import("./WorkspaceReadingPane").then((module) => ({ default: module.WorkspaceReadingPane })),
);

export function WorkspaceVideoScopePane({
  page,
  learning = null,
  aiSummaryTemplate,
  onAiSummaryTemplateChange,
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
  playbackTime = null,
  followOverviewPlayback = false,
  onFollowOverviewPlaybackChange = () => {},
  onProcessLinkedVideo = null,
  onExternalSeek = null,
  onOpenSeekReference = null,
  onOpenCitationSeek = null,
  onOpenVideoSummary = null,
  onOpenPracticeVideo = null,
  sourcePanelId = null,
  panelToolId = "studio",
  onPanelSelectTool = null,
  embeddedInStudioPanel = false,
}) {
  const { shell, generation, actions, chat } = page;

  function openReference(reference) {
    if (!reference) {
      return;
    }
    chat.openCitationReference?.({ ...reference, ...(sourcePanelId ? { sourcePanelId } : {}) });
    if (
      Number.isFinite(reference.seconds)
      && (!reference.videoId || reference.videoId === shell.selectedVideo?.id)
    ) {
      onExternalSeek?.(reference);
    }
  }

  function openCitationSeek(reference) {
    if (!reference || typeof reference.seconds !== "number" || !Number.isFinite(reference.seconds) || reference.seconds < 0) {
      return;
    }
    if (onOpenCitationSeek) {
      onOpenCitationSeek(reference);
      return;
    }
    if (onOpenSeekReference) {
      onOpenSeekReference(reference);
      return;
    }
    if (
      (!reference.seriesId || reference.seriesId === shell.activeSeries?.id)
      && (!reference.videoId || reference.videoId === shell.selectedVideo?.id)
    ) {
      chat.openSeekReference?.(reference);
      onExternalSeek?.(reference);
    }
  }

  return (
    <Suspense fallback={<div className="flex h-full items-center justify-center p-6 text-xs text-subtle" aria-busy="true">正在载入学习内容…</div>}>
    <WorkspaceReadingPane
      ui={shell.ui}
      learning={learning}
      showLearningProgress={showLearningProgress}
      practiceEntry={practiceEntry}
      linkedPracticeRecordId={linkedPracticeRecordId}
      onSelectedPracticeRecordChange={onSelectedPracticeRecordChange}
      onActivePracticeRecordChange={onActivePracticeRecordChange}
      onDismissMissingPracticeRecord={onDismissMissingPracticeRecord}
      onOpenPracticeIssueEntry={actions.openPracticeIssueEntry}
      readingTarget={readingTarget}
      onSelectedNoteChange={onSelectedNoteChange}
      onDismissMissingNote={onDismissMissingNote}
      readingReturn={readingReturn}
      onReadingReturnConsumed={onReadingReturnConsumed}
      readingGuideRequest={readingGuideRequest}
      onPrepareQuestion={onPrepareQuestion}
      onOpenReadingMarks={onOpenReadingMarks}
      onOpenReadingReference={onOpenReadingReference}
      onOpenSearchSourcePreview={onOpenSearchSourcePreview}
      tools={shell.tools}
      library={shell.library}
      chat={chat}
      summary={shell.summary}
      videoContentRead={shell.videoContentRead}
      onRetryVideoContent={actions.retryVideoContent}
      playbackTime={playbackTime}
      followOverviewPlayback={followOverviewPlayback}
      onFollowOverviewPlaybackChange={onFollowOverviewPlaybackChange}
      mindmap={shell.mindmap}
      mindmapError={shell.mindmapError}
      seriesMindmap={shell.seriesMindmap}
      seriesMindmapError={shell.seriesMindmapError}
      seriesMindmapAvailable={shell.seriesMindmapAvailable}
      seriesMindmapLoading={generation.seriesMindmapLoading}
      seriesOverviewSummariesByVideoId={shell.seriesOverviewSummariesByVideoId}
      seriesOverviewLoading={generation.seriesOverviewLoading}
      seriesOverviewStatusByVideoId={shell.seriesOverviewStatusByVideoId}
      onRetrySeriesOverview={shell.retrySeriesOverview}
      generatingSeriesMindmap={generation.generatingSeriesMindmap}
      mindmapGenerationProgress={generation.mindmapGenerationProgress}
      knowledgeCards={shell.knowledgeCards}
      knowledgeCardsGenerating={shell.knowledgeCardsGenerating}
      knowledgeCardsGenerationProgress={shell.knowledgeCardsGenerationProgress}
      knowledgeCardsFeedback={shell.knowledgeCardsFeedback}
      knowledgeCardsError={shell.knowledgeCardsError}
      knowledgeCardsRecoveryPending={shell.knowledgeCardsRecoveryPending}
      onRetryKnowledgeCards={actions.retryKnowledgeCards}
      notes={shell.notes}
      activeSeries={shell.activeSeries}
      selectedVideo={shell.selectedVideo}
      selectedContextType={shell.selectedContextType}
      selectedNode={shell.selectedNode}
      previewUrl={shell.previewUrl}
      playerSeekRequest={shell.playerSeekRequest}
      citationFocus={shell.citationFocus}
      onSeek={(request) => {
        if (shell.selectedVideo?.id && Number.isFinite(request?.seconds)) {
          const reference = {
            videoId: shell.selectedVideo.id,
            seconds: request.seconds,
            endSeconds: request.endSeconds ?? request.seconds,
            chapterTitle: request.chapterTitle ?? "",
            ...(request.readingReturn ? { readingReturn: request.readingReturn } : {}),
          };
          if (onOpenSeekReference) onOpenSeekReference(reference);
          else openReference(reference);
        } else {
          shell.player.seekToTime(request);
          onExternalSeek?.(request);
        }
      }}
      toolId={panelToolId}
      embeddedInStudioPanel={embeddedInStudioPanel}
      selectedChapterId={shell.state.selectedChapterId}
      summaryLoading={shell.state.summaryLoading}
      mindmapLoading={shell.state.mindmapLoading}
      knowledgeCardsLoading={generation.knowledgeCardsLoading}
      notesLoading={generation.notesLoading}
      savingNote={generation.savingNote}
      aiSummary={shell.aiSummary}
      aiSummaryTemplate={aiSummaryTemplate}
      onAiSummaryTemplateChange={onAiSummaryTemplateChange}
      aiSummaryLoading={generation.aiSummaryLoading}
      generatingAiSummary={generation.generatingAiSummary}
      aiSummaryNotice={generation.aiSummaryNotice}
      aiSummaryOperation={generation.aiSummaryOperation}
      aiSummaryPipeline={generation.aiSummaryPipeline}
      aiSummaryCheckpoint={generation.aiSummaryCheckpoint}
      onRetryPipelineStage={actions.retryPipelineStage}
      isGeneratingMindmapSelectedVideo={generation.isGeneratingMindmap}
      isGeneratingSelectedVideo={generation.isGeneratingSummary}
      onSelectTool={(toolId) => onPanelSelectTool?.(toolId)}
      onSelectVideo={actions.selectVideo}
      onOpenVideoSummary={onOpenVideoSummary}
      onOpenPracticeVideo={onOpenPracticeVideo}
      onFocusNode={(node) => {
        actions.focusNode(node, sourcePanelId);
        if (Number.isFinite(node?.start_seconds)) {
          onExternalSeek?.({
            seconds: node.start_seconds,
            endSeconds: node.end_seconds,
            chapterTitle: node.title,
          });
        }
      }}
      onGenerateMindmap={actions.generateMindmap}
      onRetryMindmap={actions.retryMindmap}
      onGenerateSeriesMindmap={actions.generateSeriesMindmap}
      onRetrySeriesMindmap={actions.retrySeriesMindmap}
      onGenerateKnowledgeCards={actions.generateKnowledgeCards}
      onClearKnowledgeCardsFeedback={actions.clearKnowledgeCardsFeedback}
      onGenerateAiSummary={actions.generateAiSummary}
      onResumeAiSummary={actions.resumeAiSummary}
      onForgetAiSummary={actions.forgetAiSummary}
      onUpdateAiSummary={actions.updateAiSummary}
      onCreateNote={actions.createNote}
      onUpdateNote={actions.updateNote}
      onDeleteNote={actions.deleteNote}
      onLoadTranscriptMarkdown={actions.loadTranscriptMarkdown}
      onLoadSummaryMarkdown={actions.loadSummaryMarkdown}
      onUpdateSummary={actions.updateSummary}
      onUpdateTranscript={actions.updateTranscript}
      onUploadSrt={actions.uploadSrt}
      onRestoreAutomaticTranscript={actions.restoreAutomaticTranscript}
      onOpenCitationSeek={openCitationSeek}
      onOpenCitationReference={openReference}
    />
    </Suspense>
  );
}
