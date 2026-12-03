import {
  buildChatScopeKey,
  createInitialWorkspaceState,
  createLibraryHomeState,
  createWorkspaceLoadedState,
  getChatMessagesForScope,
  getContextUsageForScope,
  normalizeUiSettings,
  persistChatSessionIdsByScope,
  persistProcessingMode,
  resolveChatSessionsForScope,
} from "./workspaceState";
import { PLAYGROUND_SERIES_ID } from "./workspaceControllerConstants";
import { knowledgeCardsForSelection } from "./knowledgeCardsState";
import { reduceVideoContentRead } from "./videoContentReads";
import { asrDownloadState, reduceModelDownloadsAction } from "./reducers/modelDownloadsReducer";
import { reduceContentAction } from "./reducers/contentReducer";
import { reduceGenerationAction } from "./reducers/generationReducer";
import { reduceChatAction } from "./reducers/chatReducer";

export { createInitialWorkspaceState };

export function workspaceReducer(state, action) {
  const next = reduceWorkspaceAction(state, action);
  return next.selectedContextType === state.selectedContextType && next.selectedSeriesId === state.selectedSeriesId
    && next.selectedVideoId === state.selectedVideoId ? next
    : { ...next, videoContentReadSelectionId: (state.videoContentReadSelectionId ?? 0) + 1 };
}

function reduceWorkspaceAction(state, action) {
  if (action.type.startsWith("video_content_read_")) return reduceVideoContentRead(state, action);

  const modelDownloads = reduceModelDownloadsAction(state, action);
  if (modelDownloads !== null) return modelDownloads;

  const content = reduceContentAction(state, action);
  if (content !== null) return content;

  const generation = reduceGenerationAction(state, action);
  if (generation !== null) return generation;

  const chat = reduceChatAction(state, action);
  if (chat !== null) return chat;

  switch (action.type) {
    case "processing_mode_changed":
      persistProcessingMode(action.mode, state.preferenceStorage);
      return {
        ...state,
        processingMode: action.mode,
      };
    case "workspace_loaded":
      return createWorkspaceLoadedState(action.library, state);
    case "backend_health_ready":
      return {
        ...state,
        backendReady: true,
        error: "",
      };
    case "library_home_selected":
      return createLibraryHomeState(state.library, state);
    case "workspace_settings_loaded":
      return {
        ...state,
        ...(action.settings.asrProvider && action.settings.asrProvider !== state.ui?.asrProvider
          ? { ...asrDownloadState([]), fasterWhisperModelsError: "", fasterWhisperModelsLoading: false }
          : {}),
        ui: normalizeUiSettings({
          ...state.ui,
          ...action.settings,
        }),
      };
    case "workspace_setting_edited":
      return {
        ...state,
        ui: {
          ...state.ui,
          [action.key]: action.value,
        },
      };
    case "provider_settings_loaded":
      return {
        ...state,
        ui: normalizeUiSettings({
          ...state.ui,
          ...action.settings,
        }),
      };
    case "provider_usage_loading_started":
      return {
        ...state,
        providerUsageRange: action.range,
        providerUsageLoading: true,
        providerUsageError: "",
      };
    case "provider_usage_range_changed":
      return {
        ...state,
        providerUsageRange: action.range,
      };
    case "provider_usage_loaded":
      return {
        ...state,
        providerUsageRange: action.range,
        providerUsage: action.usage,
        providerUsageLoading: false,
        providerUsageError: "",
      };
    case "provider_usage_load_failed":
      return {
        ...state,
        providerUsageLoading: false,
        providerUsageError: action.message,
      };
    case "load_failed":
      return {
        ...state,
        loading: false,
        toolsLoading: false,
        summaryLoading: false,
        mindmapLoading: false,
        knowledgeCardsLoading: false,
        knowledgeCardsGenerating: false,
        knowledgeCardsGenerationProgress: null,
        notesLoading: false,
        savingNote: false,
        generatingVideoKey: null,
        generatingSeriesId: null,
        generationMode: null,
        generatingMindmapKey: null,
        seriesMindmapLoading: false,
        seriesOverviewLoading: false,
        generatingSeriesMindmap: false,
        generationProgress: null,
        generationSnapshot: null,
        downloadingVideoKey: null,
        videoDownloadProgress: null,
        contextUsageLoading: false,
        aiSummaryLoading: false,
        error: action.message,
        fasterWhisperModelsLoading: false,
        ragModelsLoading: false,
      };
    case "error_cleared":
      return {
        ...state,
        error: "",
        videoDownloadError: null,
        videoDownloadErrorKey: null,
      };
    case "series_selected": {
      if (state.selectedContextType === "series" && state.selectedSeriesId === action.seriesId) return state;
      const chatBaseScopeKey = buildChatScopeKey("series", action.seriesId, null);
      const chatSessionScope = resolveChatSessionsForScope(
        state.chatSessionIdsByScope,
        state.chatSessionListsByScope,
        chatBaseScopeKey,
      );
      persistChatSessionIdsByScope(chatSessionScope.chatSessionIdsByScope, chatSessionScope.chatSessionListsByScope, state.preferenceStorage);
      const chatScopeKey = chatSessionScope.activeSessionId;
      return {
        ...state,
        tools: null,
        selectedSeriesId: action.seriesId,
        selectedVideoId: null,
        selectedContextType: "series",
        summary: null,
        mindmap: null,
        mindmapError: "",
        mindmapReadRequestId: null,
        seriesMindmap: null,
        seriesMindmapError: "",
        seriesMindmapReadRequestId: null,
        ...knowledgeCardsForSelection(state, null, null),
        notes: null,
        selectedChapterId: null,
        selectedNodeId: null,
        playerSeekRequest: null,
        // A transcript jump belongs to the scope it was requested in, not the next one opened.
        citationFocus: null,
        generationProgress: null,
        generationSnapshot: null,
        generatingSeriesId: null,
        generationMode: null,
        chatBaseScopeKey,
        chatScopeKey,
        chatSessionIdsByScope: chatSessionScope.chatSessionIdsByScope,
        chatSessionListsByScope: chatSessionScope.chatSessionListsByScope,
        chatMessages: getChatMessagesForScope(state.chatThreads, chatScopeKey),
        chatPending: false,
        contextUsage: getContextUsageForScope(state.contextUsageByScope, chatScopeKey),
        contextUsageLoading: false,
      };
    }
    case "playground_selected":
      return {
        ...state,
        error: "",
        selectedSeriesId: action.seriesId ?? PLAYGROUND_SERIES_ID,
        selectedVideoId: null,
        selectedContextType: "playground",
        tools: null,
        summary: null,
        mindmap: null,
        mindmapError: "",
        mindmapReadRequestId: null,
        seriesMindmap: null,
        seriesMindmapError: "",
        seriesMindmapReadRequestId: null,
        ...knowledgeCardsForSelection(state, null, null),
        notes: null,
        selectedChapterId: null,
        selectedNodeId: null,
        playerSeekRequest: null,
        // A transcript jump belongs to the scope it was requested in, not the next one opened.
        citationFocus: null,
        generationProgress: null,
        generationSnapshot: null,
        generatingSeriesId: null,
        generationMode: null,
        downloadingVideoKey: null,
        videoDownloadProgress: null,
        chatBaseScopeKey: null,
        chatScopeKey: null,
        chatMessages: [],
        chatPending: false,
        chatRecoveryLoading: false,
        contextUsage: null,
        contextUsageLoading: false,
      };
    case "video_selected": {
      if (
        state.selectedContextType === "video" &&
        state.selectedSeriesId === action.seriesId &&
        state.selectedVideoId === action.videoId
      ) {
        return state;
      }
      const chatBaseScopeKey = buildChatScopeKey("video", action.seriesId, action.videoId);
      const chatSessionScope = resolveChatSessionsForScope(
        state.chatSessionIdsByScope,
        state.chatSessionListsByScope,
        chatBaseScopeKey,
      );
      persistChatSessionIdsByScope(chatSessionScope.chatSessionIdsByScope, chatSessionScope.chatSessionListsByScope, state.preferenceStorage);
      const chatScopeKey = chatSessionScope.activeSessionId;
      return {
        ...state,
        selectedSeriesId: action.seriesId,
        selectedVideoId: action.videoId,
        selectedContextType: "video",
        tools: null,
        aiSummary: null,
        generatingAiSummary: false,
        aiSummaryLoading: false,
        aiSummaryNotice: "",
        summary: null,
        mindmap: null,
        mindmapError: "",
        mindmapReadRequestId: null,
        seriesMindmapError: "",
        seriesMindmapReadRequestId: null,
        ...knowledgeCardsForSelection(state, action.seriesId, action.videoId),
        notes: null,
        selectedChapterId: null,
        selectedNodeId: null,
        playerSeekRequest: null,
        // A transcript jump belongs to the scope it was requested in, not the next one opened.
        citationFocus: null,
        generationProgress: null,
        generationSnapshot: null,
        generatingSeriesId: null,
        generationMode: null,
        downloadingVideoKey: null,
        videoDownloadProgress: null,
        chatBaseScopeKey,
        chatScopeKey,
        chatSessionIdsByScope: chatSessionScope.chatSessionIdsByScope,
        chatSessionListsByScope: chatSessionScope.chatSessionListsByScope,
        chatMessages: getChatMessagesForScope(state.chatThreads, chatScopeKey),
        chatPending: false,
        contextUsage: getContextUsageForScope(state.contextUsageByScope, chatScopeKey),
        contextUsageLoading: false,
      };
    }
    case "citation_focus_requested":
      return {
        ...state,
        citationFocus: action.focus,
      };
    case "overview_focus_requested":
      return {
        ...state,
        citationFocus: {
          seconds: action.seconds,
          requestId: action.requestId,
        },
        error: "",
      };
    case "series_context_selected": {
      if (state.selectedContextType === "series") return state;
      const chatBaseScopeKey = buildChatScopeKey("series", state.selectedSeriesId, null);
      const chatSessionScope = resolveChatSessionsForScope(
        state.chatSessionIdsByScope,
        state.chatSessionListsByScope,
        chatBaseScopeKey,
      );
      persistChatSessionIdsByScope(chatSessionScope.chatSessionIdsByScope, chatSessionScope.chatSessionListsByScope, state.preferenceStorage);
      const chatScopeKey = chatSessionScope.activeSessionId;
      return {
        ...state,
        selectedContextType: "series",
        selectedVideoId: null,
        tools: null,
        summary: null,
        mindmap: null,
        mindmapError: "",
        mindmapReadRequestId: null,
        seriesMindmapError: "",
        seriesMindmapReadRequestId: null,
        ...knowledgeCardsForSelection(state, null, null),
        notes: null,
        selectedChapterId: null,
        selectedNodeId: null,
        playerSeekRequest: null,
        // A transcript jump belongs to the scope it was requested in, not the next one opened.
        citationFocus: null,
        generationProgress: null,
        generationSnapshot: null,
        downloadingVideoKey: null,
        videoDownloadProgress: null,
        chatBaseScopeKey,
        chatScopeKey,
        chatSessionIdsByScope: chatSessionScope.chatSessionIdsByScope,
        chatSessionListsByScope: chatSessionScope.chatSessionListsByScope,
        chatMessages: getChatMessagesForScope(state.chatThreads, chatScopeKey),
        chatPending: false,
        contextUsage: getContextUsageForScope(state.contextUsageByScope, chatScopeKey),
        contextUsageLoading: false,
      };
    }
    case "settings_panel_toggled":
      return {
        ...state,
        settingsPanelOpen: !state.settingsPanelOpen,
        settingsPanelInitialTab: "general",
      };
    case "settings_panel_opened":
      return {
        ...state,
        settingsPanelOpen: true,
        settingsPanelInitialTab: action.initialTab ?? "general",
      };
    case "settings_panel_closed":
      return {
        ...state,
        settingsPanelOpen: false,
      };
    case "usage_page_opened":
      return {
        ...state,
        usagePageOpen: true,
      };
    case "usage_page_closed":
      return {
        ...state,
        usagePageOpen: false,
      };
    default:
      return state;
  }
}
