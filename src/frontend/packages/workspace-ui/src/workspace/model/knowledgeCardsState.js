import { buildVideoKey } from "./workspaceControllerUtils";

export function knowledgeCardsForSelection(state, seriesId, videoId) {
  const videoKey = buildVideoKey(seriesId, videoId);
  const task = state.knowledgeCardsTasksByKey?.[videoKey];
  const generating = Boolean(task && !task.syncPaused && (task.pendingSubmission
    || ["queued", "running", "retrying", "cancelling"].includes(task.snapshot?.status)));
  return {
    knowledgeCards: state.knowledgeCardsByVideoKey?.[videoKey] ?? null,
    knowledgeCardsLoading: generating || Boolean(task?.resultPending && !task.error),
    knowledgeCardsGenerating: generating,
    knowledgeCardsGenerationProgress: generating ? task.snapshot : null,
    knowledgeCardsFeedback: null,
    knowledgeCardsError: task?.error ?? "",
    knowledgeCardsReadRequestId: null,
  };
}

export function isCurrentVideo(state, action) {
  return state.selectedContextType === "video"
    && (action.seriesId == null || state.selectedSeriesId === action.seriesId)
    && (action.videoId == null || state.selectedVideoId === action.videoId);
}

export function matchesKnowledgeCardsTask(state, action) {
  const task = state.knowledgeCardsTasksByKey?.[buildVideoKey(action.seriesId, action.videoId)];
  return Boolean(task && task.operationId === action.operationId
    && (action.jobId == null || task.jobId == null || task.jobId === action.jobId));
}

export function updateKnowledgeCardsTask(state, action, patch) {
  const videoKey = buildVideoKey(action.seriesId, action.videoId);
  return {
    ...state,
    knowledgeCardsTasksByKey: {
      ...state.knowledgeCardsTasksByKey,
      [videoKey]: { ...state.knowledgeCardsTasksByKey?.[videoKey], ...patch },
    },
  };
}
