import {useWorkspaceRuntime} from "../../runtime/WorkspaceProvider";
import { useEffect, useMemo, useReducer, useRef } from "react";

import { findChapterForNode, findNodeById } from "./workspaceTree";
import {
  createInitialWorkspaceState,
  findSeriesById,
  findVideoById,
  getChatSessionListForScope,
  getGenerationTaskForSelection,
  isGenerationSnapshotActive,
} from "./workspaceState";
import { isPlaygroundSeries, PLAYGROUND_SERIES_ID } from "./workspaceControllerConstants";
import { buildVideoKey } from "./workspaceControllerUtils";
import { workspaceReducer } from "./workspaceReducer";
import { createWorkspaceChatActions } from "./workspaceChatActions";
import { useChatDrafts } from "./useChatDrafts";
import { useChatSessionDirectory } from "./useChatSessionDirectory";
import { useChatSessionRecovery } from "./useChatSessionRecovery";
import { getVideoContentReadRecord, getVideoContentReadScope, readVideoContent } from "./videoContentReads";

export function useWorkspaceController() {
  const {host,api,useDataEffects,createContentActions}=useWorkspaceRuntime();
  const [state, dispatch] = useReducer(workspaceReducer, {storage:host.storage, ui:host.initialUi, processingMode:host.initialProcessingMode}, createInitialWorkspaceState);
  const {getVideoPreviewUrl}=api;
  const chatAbortControllerRef = useRef(null);

  useDataEffects({ ...state, chatRecoveryManaged: true }, dispatch);
  const chatDrafts = useChatDrafts(host.storage, state.chatScopeKey);
  const chatDirectory = useChatSessionDirectory(api, state, dispatch, chatDrafts.draft);
  const chatRecovery = useChatSessionRecovery(api, state, dispatch);

  const activeSeries = findSeriesById(state.library, state.selectedSeriesId)
    ?? (state.selectedContextType === "playground" && state.selectedSeriesId === PLAYGROUND_SERIES_ID
      ? { id: PLAYGROUND_SERIES_ID, title: "Playground", videos: [], kind: "playground" }
      : null);
  const selectedVideo = findVideoById(state.library, state.selectedSeriesId, state.selectedVideoId);
  const summary = state.summary;
  const mindmap = state.mindmap;
  const seriesMindmap = state.seriesMindmap;
  const seriesMindmapLoading = state.seriesMindmapLoading;
  const seriesOverviewSummariesByVideoId = state.seriesOverviewSummariesByVideoId;
  const seriesOverviewLoading = state.seriesOverviewLoading;
  const seriesOverviewStatusByVideoId = state.seriesOverviewStatusByVideoId;
  const generatingSeriesMindmap = state.generatingSeriesMindmap;
  const mindmapGenerationProgress = state.mindmapGenerationProgress;

  const seriesMindmapAvailable = useMemo(() => {
    if (!activeSeries || isPlaygroundSeries(activeSeries)) return false;
    const videos = activeSeries.videos ?? [];
    if (videos.length === 0) return false;
    return videos.some(v => v.processed === true);
  }, [activeSeries]);

  const tools = state.tools;
  const currentGenerationTask = getGenerationTaskForSelection(state);
  const selectedNode = useMemo(
    () => findNodeById(mindmap, state.selectedNodeId),
    [mindmap, state.selectedNodeId],
  );
  const isGeneratingSelectedVideo =
    currentGenerationTask?.mode === "video" &&
    isGenerationSnapshotActive(currentGenerationTask.snapshot);
  const isGeneratingSelectedSeries =
    state.seriesGenerationQueue != null &&
    state.seriesGenerationQueue.seriesId === state.selectedSeriesId &&
    (state.seriesGenerationQueue.status === "running" || state.seriesGenerationQueue.status === "cancelling");
  const isGeneratingMindmapSelectedVideo =
    state.generatingMindmapKey != null &&
    state.generatingMindmapKey === buildVideoKey(state.selectedSeriesId, state.selectedVideoId);
  const selectedVideoIsLinked = selectedVideo?.isLinked === true || selectedVideo?.status === "linked";
  const previewUrl = host.features?.mediaPreview !== false && state.selectedSeriesId && state.selectedVideoId && !selectedVideoIsLinked
    ? getVideoPreviewUrl(state.selectedSeriesId, state.selectedVideoId)
    : null;

  const contentActions = createContentActions({
    state,
    dispatch,
    selectedVideo,
  });
  const chatActions = createWorkspaceChatActions({
    api,
    state,
    dispatch,
    contentActions,
    chatAbortControllerRef,
    chatDrafts,
    refreshChatDirectory: chatDirectory.retry,
  });
  const settingsActions={
    onToggleSettingsPanel:()=>dispatch({type:'settings_panel_toggled'}),
    onOpenSettingsPanel:initialTab=>dispatch({type:'settings_panel_opened',initialTab}),
    onCloseSettingsPanel:()=>dispatch({type:'settings_panel_closed'}),
    onOpenUsagePage:()=>dispatch({type:'usage_page_opened'}),
    onCloseUsagePage:()=>dispatch({type:'usage_page_closed'}),
    onChangeSetting:(key,value)=>dispatch({type:'workspace_setting_edited',key,value}),
  };

  function onSelectSeries(seriesId) {
    const series = findSeriesById(state.library, seriesId);
    if (seriesId === PLAYGROUND_SERIES_ID || isPlaygroundSeries(series)) {
      dispatch({ type: "playground_selected", seriesId });
      return;
    }
    dispatch({ type: "series_selected", seriesId });
  }

  function onEnterLibraryHome() {
    dispatch({ type: "library_home_selected" });
  }

  function onSelectVideo(seriesId, videoId) {
    dispatch({ type: "video_selected", seriesId, videoId });
  }

  function onSelectSeriesContext() {
    if (isPlaygroundSeries(activeSeries)) {
      dispatch({ type: "playground_selected", seriesId: activeSeries.id });
      return;
    }
    dispatch({ type: "series_context_selected" });
  }

  function onFocusNode(node, sourcePanelId = null) {
    const chapterId = findChapterForNode(state.summary?.chapters ?? [], node)?.id ?? null;
    dispatch({
      type: "node_selected",
      nodeId: node.id,
      chapterId,
    });

    if (!Number.isFinite(node?.start_seconds) || !Number.isFinite(node?.end_seconds)
      || node.start_seconds < 0 || node.end_seconds <= node.start_seconds) return;

    // 复用 citation 的定位通道：让已经打开的「AI 概括」卡片滚动到对应章节与转写段落。
    // 仅在视频作用域下发 —— 系列导图的节点时间分属各个视频，用当前视频的概括去匹配会跳错章节。
    if (state.selectedContextType === "video") {
      dispatch({
        type: "citation_focus_requested",
        focus: {
          seconds: node.start_seconds,
          endSeconds: node.end_seconds,
          chapterId,
          ...(sourcePanelId ? { sourcePanelId } : {}),
          requestId: `${Date.now()}-${node.id}`,
        },
      });
    }

    if (host.features?.mediaPreview !== false) {
      onSeekToTime({
        seconds: node.start_seconds,
        endSeconds: node.end_seconds,
        chapterTitle: node.title,
      });
    }

  }

  function onClearError() {
    dispatch({ type: "error_cleared" });
  }

  function onRetryMindmap() {
    dispatch({ type: "mindmap_retry_requested" });
  }

  function onRetryVideoContent(parts) {
    if (state.selectedContextType !== "video" || !state.selectedSeriesId || !state.selectedVideoId) return Promise.resolve();
    return readVideoContent({ api, dispatch, ...getVideoContentReadScope(state, state.selectedSeriesId, state.selectedVideoId), parts });
  }

  function onRetryKnowledgeCards() {
    dispatch({ type: "knowledge_cards_retry_requested" });
  }

  function onRetrySeriesMindmap() {
    dispatch({ type: "series_mindmap_retry_requested" });
  }

  async function onRetrySeriesOverview(videoId) {
    const seriesId = state.selectedSeriesId;
    dispatch({ type: "series_overview_item_loading", seriesId, videoId });
    try {
      const summary = await api.loadVideoSummary(seriesId, videoId);
      dispatch({ type: "series_overview_item_loaded", seriesId, videoId, summary, error: null });
    } catch (error) {
      dispatch({ type: "series_overview_item_loaded", seriesId, videoId, summary: null, error: error instanceof Error ? error.message : "读取视频概括失败" });
    }
  }

  function onSeekToTime({ seconds, endSeconds = null, chapterTitle = "" } = {}) {
    if (!Number.isFinite(seconds)) {
      return;
    }
    if (host.features?.mediaPreview === false) {
      onFocusOverviewAtTime(seconds);
      return;
    }
    dispatch({
      type: "player_seek_requested",
      seconds,
      endSeconds,
      chapterTitle,
      requestId: `${Date.now()}-${seconds}`,
    });
  }

  function onFocusOverviewAtTime(seconds) {
    if (!Number.isFinite(seconds)) {
      return;
    }
    dispatch({
      type: "overview_focus_requested",
      seconds,
      requestId: `${Date.now()}-${seconds}`,
    });
  }

  function onToggleChatDrawer() {
    dispatch({ type: "chat_drawer_toggled" });
  }

  function onOpenChatDrawer() {
    dispatch({ type: "chat_drawer_opened" });
  }

  function onCloseChatDrawer() {
    dispatch({ type: "chat_drawer_closed" });
  }

  const controller = {
    state,
    dispatch,
    processingMode: state.processingMode,
    currentGenerationTask,
    seriesGenerationQueue: state.seriesGenerationQueue,
    ui: state.ui,
    fasterWhisperModels: state.fasterWhisperModels,
    fasterWhisperModelsLoading: state.fasterWhisperModelsLoading,
    fasterWhisperModelsError: state.fasterWhisperModelsError,
    ragModels: state.ragModels,
    ragModelsLoading: state.ragModelsLoading,
    ragModelsError: state.ragModelsError,
    downloadingRagModelKey: state.downloadingRagModelKey,
    downloadingModelId: state.downloadingModelId,
    modelDownloadsById: state.modelDownloadsById,
    modelDownloadStatus: state.modelDownloadStatus,
    modelDownloadProgress: state.modelDownloadProgress,
    modelDownloadErrorModelId: state.modelDownloadErrorModelId,
    modelDownloadError: state.modelDownloadError,
    tools,
    summary,
    videoContentRead: getVideoContentReadRecord(state, state.selectedSeriesId, state.selectedVideoId),
    onRetryVideoContent,
    mindmap,
    mindmapError: state.mindmapError,
    onRetryMindmap,
    seriesMindmap,
    seriesMindmapError: state.seriesMindmapError,
    onRetrySeriesMindmap,
    seriesMindmapAvailable,
    seriesMindmapLoading,
    seriesOverviewSummariesByVideoId,
    seriesOverviewLoading,
    seriesOverviewStatusByVideoId,
    onRetrySeriesOverview,
    generatingSeriesMindmap,
    mindmapGenerationProgress,
    knowledgeCards: state.knowledgeCards,
    knowledgeCardsGenerating: state.knowledgeCardsGenerating,
    knowledgeCardsGenerationProgress: state.knowledgeCardsGenerationProgress,
    knowledgeCardsFeedback: state.knowledgeCardsFeedback,
    knowledgeCardsError: state.knowledgeCardsError,
    knowledgeCardsRecoveryPending: Boolean(state.knowledgeCardsTasksByKey?.[buildVideoKey(state.selectedSeriesId, state.selectedVideoId)]?.syncPaused),
    onRetryKnowledgeCards,
    notes: state.notes,
    activeSeries,
    selectedVideo,
    selectedNode,
    previewUrl,
    playerSeekRequest: state.playerSeekRequest,
    citationFocus: state.citationFocus,
    chatMessages: state.chatMessages,
    chatSessions: getChatSessionListForScope(state.chatSessionListsByScope, state.chatBaseScopeKey),
    activeChatSessionId: state.chatScopeKey,
    chatPending: state.chatPending || chatAbortControllerRef.current != null,
    chatRecoveryLoading: state.chatRecoveryLoading,
    chatDraft: chatDrafts.draft,
    chatDraftError: chatDrafts.error,
    onChangeChatDraft: chatDrafts.setDraft,
    chatDirectoryError: chatDirectory.error,
    onRetryChatDirectory: chatDirectory.retry,
    chatRecoveryError: chatRecovery.error,
    onRetryChatRecovery: chatRecovery.retry,
    chatRequestError: state.chatErrorByScope?.[state.chatScopeKey] ?? "",
    chatDrawerOpen: state.chatDrawerOpen,
    contextUsage: state.contextUsage,
    contextUsageLoading: state.contextUsageLoading,
    isGeneratingMindmapSelectedVideo,
    isGeneratingSelectedVideo,
    isGeneratingSelectedSeries,
    knowledgeCardsLoading: state.knowledgeCardsLoading,
    notesLoading: state.notesLoading,
    aiSummary: state.aiSummary,
    aiSummaryLoading: state.aiSummaryLoading,
    generatingAiSummary: state.generatingAiSummary || Boolean(state.aiSummaryJobsByKey?.[buildVideoKey(state.selectedSeriesId, state.selectedVideoId)]?.jobId
      && [undefined, "confirmed"].includes(state.aiSummaryJobsByKey[buildVideoKey(state.selectedSeriesId, state.selectedVideoId)].phase)),
    aiSummaryNotice: state.aiSummaryNotice,
    aiSummaryOperation: state.aiSummaryJobsByKey?.[buildVideoKey(state.selectedSeriesId, state.selectedVideoId)],
    aiSummaryPipeline: state.aiSummaryPipelineByKey?.[buildVideoKey(state.selectedSeriesId, state.selectedVideoId)] ?? null,
    aiSummaryCheckpoint: state.aiSummaryCheckpointByKey?.[buildVideoKey(state.selectedSeriesId, state.selectedVideoId)] ?? null,
    savingNote: state.savingNote,
    selectedContextType: state.selectedContextType,
    onRefreshLibrary:library=>dispatch({type:"workspace_loaded",library}),
    onSelectSeries,
    onEnterLibraryHome,
    onSelectVideo,
    onSelectSeriesContext,
    onFocusNode,
    onSubmitChat: chatActions.onSubmitChat,
    onCancelChat: chatActions.onCancelChat,
    onStartNewChat: chatActions.onStartNewChat,
    onSelectChatSession: chatActions.onSelectChatSession,
    onOpenSeekReference: chatActions.onOpenSeekReference,
    onOpenCitationReference: chatActions.onOpenCitationReference,
    onClearChat: chatActions.onClearChat,
    onGenerateVideo: contentActions.onGenerateVideo,
    onChangeProcessingMode: contentActions.onChangeProcessingMode,
    onProcessLinkedVideo: contentActions.onProcessLinkedVideo,
    onUploadSrt: contentActions.onUploadSrt,
    onRestoreAutomaticTranscript: contentActions.onRestoreAutomaticTranscript,
    onGenerateMindmap: contentActions.onGenerateMindmap,
    onGenerateSeriesMindmap: contentActions.onGenerateSeriesMindmap,
    onGenerateSeries: contentActions.onGenerateSeries,
    onCancelGeneration: contentActions.onCancelGeneration,
    onGenerateKnowledgeCards: contentActions.onGenerateKnowledgeCards,
    onClearKnowledgeCardsFeedback: contentActions.onClearKnowledgeCardsFeedback,
    onCreateNote: contentActions.onCreateNote,
    onGenerateAiSummary: contentActions.onGenerateAiSummary,
    onRetryPipelineStage: contentActions.onRetryPipelineStage,
    onGenerateImportedSummary: contentActions.onGenerateImportedSummary,
    onResumeAiSummary: contentActions.onResumeAiSummary,
    onForgetAiSummary: contentActions.onForgetAiSummary,
    onUpdateAiSummary: contentActions.onUpdateAiSummary,
    onUpdateNote: contentActions.onUpdateNote,
    onDeleteNote: contentActions.onDeleteNote,
    onLoadTranscriptMarkdown: contentActions.onLoadTranscriptMarkdown,
    onLoadSummaryMarkdown: contentActions.onLoadSummaryMarkdown,
    onUpdateSummary: contentActions.onUpdateSummary,
    onUpdateTranscript: contentActions.onUpdateTranscript,
    onToggleSettingsPanel: settingsActions.onToggleSettingsPanel,
    onOpenSettingsPanel: settingsActions.onOpenSettingsPanel,
    onCloseSettingsPanel: settingsActions.onCloseSettingsPanel,
    onOpenUsagePage: settingsActions.onOpenUsagePage,
    onCloseUsagePage: settingsActions.onCloseUsagePage,










    onChangeSetting: settingsActions.onChangeSetting,













    onClearError,
    onSeekToTime,
    onFocusOverviewAtTime,
    onToggleChatDrawer,
    onOpenChatDrawer,
    onCloseChatDrawer,
    onResolveLinkedSeries: contentActions.onResolveLinkedSeries,
    onResolvePlaygroundVideo: contentActions.onResolvePlaygroundVideo,
    onResolveSeriesVideo: contentActions.onResolveSeriesVideo,
    onResolveBilibiliInboxVideo: contentActions.onResolveBilibiliInboxVideo,
    onDeleteSeries: contentActions.onDeleteSeries,
    onDeleteSeriesByIds: contentActions.onDeleteSeriesByIds,
    onRenameSeries: contentActions.onRenameSeries,
    onDeleteCurrentVideo: contentActions.onDeleteCurrentVideo,
    onRenameCurrentVideo: contentActions.onRenameCurrentVideo,
    onDeleteVideos: contentActions.onDeleteVideos,
    onDownloadImportedVideo: contentActions.onDownloadImportedVideo,
    onDownloadVideo: contentActions.onDownloadVideo,
  };
  // Host actions override defaults. Keep the defaults separate so overrides can delegate to them.
  const hostActions=host.createActions?.({state,dispatch,contentActions,coreApi:api,actions:controller})??{};
  return {...controller,...hostActions};
}
