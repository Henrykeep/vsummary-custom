import { matchesAiSummaryOperation } from "./aiSummaryJobs";
import { buildVideoKey, updateVideoCardInLibrary } from "./workspaceControllerUtils";
import { buildSeriesGenerationTaskKey, buildVideoGenerationTaskKey, createSummaryLoadedState } from "./workspaceState";

export const VIDEO_CONTENT_PARTS = ["library", "tools", "summary", "aiSummary"];
let readSequence = 0;

export function getVideoContentReadScope(state, seriesId, videoId) {
  const videoTask = state.generationTasksByKey?.[buildVideoGenerationTaskKey(seriesId, videoId)];
  const seriesTask = state.generationTasksByKey?.[buildSeriesGenerationTaskKey(seriesId)];
  return {
    seriesId, videoId,
    generationJobId: videoTask?.jobId ?? null,
    seriesGenerationJobId: seriesTask?.jobId ?? null,
    generationCompleted: videoTask?.snapshot?.status === "completed" || seriesTask?.snapshot?.status === "completed",
    selectionId: state.videoContentReadSelectionId ?? 0,
    expectedAiSummaryOperation: state.aiSummaryJobsByKey?.[buildVideoKey(seriesId, videoId)] ?? null,
  };
}

function matchesGeneration(state, scope) {
  const current = getVideoContentReadScope(state, scope.seriesId, scope.videoId);
  return current.generationJobId === (scope.generationJobId ?? null)
    && current.seriesGenerationJobId === (scope.seriesGenerationJobId ?? null);
}

export function getVideoContentReadRecord(state, seriesId, videoId) {
  const record = state.videoContentReadsByKey?.[buildVideoKey(seriesId, videoId)];
  return record && matchesGeneration(state, { ...record, seriesId, videoId }) ? record : null;
}

export function mergeVideoContentLibrary(current, incoming, seriesId, videoId) {
  if (!current) return incoming;
  const video = incoming?.series?.find((series) => series.id === seriesId)?.videos?.find((item) => item.id === videoId);
  return video ? updateVideoCardInLibrary(current, seriesId, videoId, (previous) => ({ ...previous, ...video })) : current;
}

export function reduceVideoContentRead(state, action) {
  const videoKey = buildVideoKey(action.seriesId, action.videoId);
  if (!videoKey || !VIDEO_CONTENT_PARTS.includes(action.part) || !matchesGeneration(state, action)) return state;
  const operation = state.aiSummaryJobsByKey?.[videoKey];
  if (action.part === "aiSummary" && (action.expectedAiSummaryOperation
    ? !matchesAiSummaryOperation(operation, action.expectedAiSummaryOperation) : Boolean(operation))) return state;
  const previous = getVideoContentReadRecord(state, action.seriesId, action.videoId);
  const previousPart = previous?.parts?.[action.part];
  const starting = action.type === "video_content_read_started";
  if (starting ? previousPart?.requestId >= action.requestId : previousPart?.requestId !== action.requestId) return state;
  const selectedResource = state.selectedContextType === "video" && state.selectedSeriesId === action.seriesId && state.selectedVideoId === action.videoId;
  if (selectedResource && (state.videoContentReadSelectionId ?? 0) !== action.selectionId) return state;
  const status = starting ? "loading" : action.type === "video_content_read_failed" ? "failed"
    : action.type === "video_content_read_absent" ? "absent" : "ready";
  const record = {
    generationJobId: action.generationJobId ?? null,
    seriesGenerationJobId: action.seriesGenerationJobId ?? null,
    generationCompleted: Boolean(previous?.generationCompleted || action.generationCompleted),
    parts: {
      ...previous?.parts,
      [action.part]: {
        requestId: action.requestId, selectionId: action.selectionId,
        status, error: starting ? previousPart?.error ?? "" : status === "failed" ? action.message : "",
      },
    },
  };
  let next = { ...state, videoContentReadsByKey: { ...state.videoContentReadsByKey, [videoKey]: record } };
  const isSelected = selectedResource;
  if (action.part === "library") {
    return status === "ready" ? { ...next, library: mergeVideoContentLibrary(state.library, action.value, action.seriesId, action.videoId) } : next;
  }
  if (!isSelected) return next;
  const loadingField = { tools: "toolsLoading", summary: "summaryLoading", aiSummary: "aiSummaryLoading" }[action.part];
  next = { ...next, [loadingField]: starting };
  if (status !== "ready") return next;
  if (action.part === "summary") return createSummaryLoadedState(action.value, next);
  if (action.part === "tools") return { ...next, tools: action.value };
  return { ...next, aiSummary: action.value, ...(!operation ? { generatingAiSummary: false, aiSummaryNotice: "" } : {}) };
}

export async function readVideoContent({ api, dispatch, seriesId, videoId, generationJobId = null,
  seriesGenerationJobId = null, generationCompleted = false, selectionId = 0, expectedAiSummaryOperation = null,
  parts = VIDEO_CONTENT_PARTS, isCancelled = () => false }) {
  const scope = { seriesId, videoId, generationJobId, seriesGenerationJobId, generationCompleted, selectionId, expectedAiSummaryOperation };
  const loaders = {
    library: () => api.loadWorkspaceLibrary(), tools: () => api.loadVideoTools(seriesId, videoId),
    summary: () => api.loadVideoSummary(seriesId, videoId), aiSummary: () => api.loadVideoAiSummary(seriesId, videoId),
  };
  const selectedParts = [...new Set(parts)].filter((part) => VIDEO_CONTENT_PARTS.includes(part));
  const missing = new Map();
  let freshTools = null;
  const isAbsent = (part) => part === "summary" ? freshTools?.overview?.generated === false
    : part === "aiSummary" && freshTools?.aiSummary?.generated === false;
  const publish = (action) => { if (!isCancelled()) dispatch({ ...scope, ...action }); };
  return Promise.all(selectedParts.map(async (part) => {
    const requestId = ++readSequence;
    publish({ type: "video_content_read_started", part, requestId });
    try {
      const value = await loaders[part]();
      if (value == null) throw new Error("暂未读取到已保存的结果，请重新读取。");
      publish({ type: "video_content_read_succeeded", part, requestId, value });
      if (part === "tools") {
        freshTools = value;
        for (const [missingPart, missingRequestId] of missing) {
          if (isAbsent(missingPart)) publish({ type: "video_content_read_absent", part: missingPart, requestId: missingRequestId });
        }
      }
      return { part, status: "ready" };
    } catch (error) {
      if (error?.status === 404 && ["summary", "aiSummary"].includes(part)) {
        missing.set(part, requestId);
        if (isAbsent(part)) {
          publish({ type: "video_content_read_absent", part, requestId });
          return { part, status: "absent" };
        }
      }
      publish({ type: "video_content_read_failed", part, requestId, message: error instanceof Error ? error.message : "读取失败，请检查连接后重试。" });
      return { part, status: "failed" };
    }
  }));
}
