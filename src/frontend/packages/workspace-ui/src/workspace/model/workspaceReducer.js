import {
  appendChatSessionForScope,
  buildSeriesGenerationTaskKey,
  buildChatScopeKey,
  buildChatSessionTitleFromMessage,
  buildVideoGenerationTaskKey,
  createGenerationTaskRecord,
  createInitialWorkspaceState,
  createLibraryHomeState,
  createMindmapLoadedState,
  createNextChatSessionMeta,
  createSummaryLoadedState,
  createWelcomeChatMessages,
  createWorkspaceLoadedState,
  getChatMessagesForScope,
  getChatSessionMetaForScope,
  getContextUsageForScope,
  getGenerationTaskForKey,
  hasRecoveredChatScope,
  isGenerationSnapshotActive,
  markVideoAsReady,
  mergeChatSessionDirectory,
  normalizeUiSettings,
  persistChatSessionIdsByScope,
  persistProcessingMode,
  removeChatSessionForScope,
  removeScopedValue,
  resolveChatSessionsForScope,
  setChatMessagesForScope,
  setChatSessionIdForScope,
  setContextUsageForScope,
  setGenerationTaskForKey,
  setRecoveredChatScope,
  updateChatSessionMetaForScope,
} from "./workspaceState";
import { applyChatStreamEvent, appendChatThreadMessage } from "./workspaceChatState";
import { PLAYGROUND_SERIES_ID } from "./workspaceControllerConstants";
import { buildVideoKey, updateVideoCardInLibrary } from "./workspaceControllerUtils";
import { loadAiSummaryJobs, matchesAiSummaryOperation, persistAiSummaryJobChange } from "./aiSummaryJobs";
import { applyPipelineStageUpdate } from "./aiSummaryPipeline";
import { isCurrentVideo, knowledgeCardsForSelection, matchesKnowledgeCardsTask, updateKnowledgeCardsTask } from "./knowledgeCardsState";
import { mergeVideoContentLibrary, reduceVideoContentRead } from "./videoContentReads";

function matchesMindmapRead(state, action, seriesScope = false) {
  if (action.seriesId != null && (state.selectedSeriesId !== action.seriesId
    || state.selectedContextType !== (seriesScope ? "series" : "video"))) return false;
  if (!seriesScope && action.videoId != null && state.selectedVideoId !== action.videoId) return false;
  if (action.requestId == null || action.type.endsWith("loading_started")) return true;
  return state[seriesScope ? "seriesMindmapReadRequestId" : "mindmapReadRequestId"] === action.requestId;
}

function resolveNextSessionTitle(chatSessionListsByScope, chatBaseScopeKey, sessionId, message) {
  const currentMeta = getChatSessionMetaForScope(chatSessionListsByScope, chatBaseScopeKey, sessionId);
  const currentTitle = currentMeta?.title ?? "";
  if (
    currentTitle &&
    currentTitle !== "当前对话" &&
    !currentTitle.startsWith("新对话")
  ) {
    return currentTitle;
  }
  return buildChatSessionTitleFromMessage(message);
}

function createRunningSnapshot(detail) {
  return {
    status: "running",
    stage: "prepare",
    progress: 0,
    detail,
    error: null,
    startedAt: null,
    stageStartedAt: null,
    elapsedSeconds: 0,
    stageElapsedSeconds: 0,
    estimatedTotalSeconds: null,
    remainingSeconds: null,
  };
}

function addDownloadingKey(keys, key) {
  const nextKeys = Array.isArray(keys) ? keys : [];
  return nextKeys.includes(key) ? nextKeys : [...nextKeys, key];
}

function removeDownloadingKey(keys, key) {
  return Array.isArray(keys) ? keys.filter((item) => item !== key) : [];
}

function resolveDownloadingKey(keys) {
  return Array.isArray(keys) && keys.length ? keys[0] : null;
}

function isTerminalDownloadStatus(status) {
  return status === "completed" || status === "failed" || status === "cancelled";
}

function isActiveDownloadStatus(status) {
  return status === "running" || status === "cancelling";
}

function mergeModelsAfterStatusPoll(currentModels, incomingModels, keyField = "key") {
  const currentByKey = new Map(
    (Array.isArray(currentModels) ? currentModels : []).map((model) => [model[keyField], model]),
  );
  return (Array.isArray(incomingModels) ? incomingModels : []).map((incoming) => {
    const existing = currentByKey.get(incoming[keyField]);
    if (!existing) {
      return incoming;
    }
    const existingJobId = existing.jobId ?? existing.job_id ?? null;
    const incomingJobId = incoming.jobId ?? incoming.job_id ?? null;
    const incomingSameJob = Boolean(incomingJobId && incomingJobId === existingJobId);
    const incomingNewerJob = Boolean(incomingJobId && existingJobId && incomingJobId > existingJobId);
    if (existing.pendingSubmission) return existing;
    if (existingJobId && incomingJobId && !incomingSameJob && !incomingNewerJob) return existing;
    if (incomingSameJob && isTerminalDownloadStatus(existing.status) && isActiveDownloadStatus(incoming.status)) return existing;
    if (
      isActiveDownloadStatus(existing.status) &&
      incomingJobId &&
      !existingJobId &&
      isTerminalDownloadStatus(incoming.status)
    ) {
      return existing;
    }
    if (isActiveDownloadStatus(existing.status) && !incomingSameJob && !incomingNewerJob) {
      // A late poll can still return the previous failed job. Job identity is
      // the only reliable way to distinguish it from the newly submitted one.
      return existing;
    }
    if (
      isActiveDownloadStatus(existing.status) &&
      !incoming.downloaded &&
      incoming.status === "idle" &&
      !incomingSameJob
    ) {
      // A status poll can race the durable job submission or read a stale
      // in-memory snapshot. Do not let it erase a live SSE download.
      return existing;
    }
    if (!incomingNewerJob && isActiveDownloadStatus(existing.status) && isActiveDownloadStatus(incoming.status)) {
      const existingProgress = normalizeProgressPercent(existing.progress);
      const incomingProgress = normalizeProgressPercent(incoming.progress);
      return {
        ...existing,
        ...incoming,
        jobId: incomingJobId ?? existingJobId,
        progress:
          existingProgress == null
            ? incomingProgress
            : incomingProgress == null
              ? existingProgress
              : Math.max(existingProgress, incomingProgress),
      };
    }
    if (isActiveDownloadStatus(existing.status) && incoming.status === "failed" && !incomingSameJob) {
      return existing;
    }
    return incoming;
  });
}

function getAsrModel(state, modelId) {
  return {
    ...(state.fasterWhisperModels?.find((model) => model.id === modelId) ?? { id: modelId }),
    ...(state.modelDownloadsById?.[modelId] ?? {}),
  };
}

function asrDownloadState(models) {
  const active = models.find((model) => isActiveDownloadStatus(model.status));
  const failed = models.find((model) => model.status === "failed");
  return {
    fasterWhisperModels: models,
    modelDownloadsById: Object.fromEntries(models
      .filter((model) => isActiveDownloadStatus(model.status) || model.status === "failed")
      .map((model) => [model.id, model])),
    downloadingModelId: active?.id ?? null,
    modelDownloadStatus: active?.status ?? (failed ? "failed" : null),
    modelDownloadProgress: active?.progress ?? null,
    modelDownloadErrorModelId: failed?.id ?? null,
    modelDownloadError: failed?.error ?? null,
  };
}

function applyAsrDownload(state, modelId, changes) {
  const download = { ...getAsrModel(state, modelId), ...changes };
  const models = [...(state.fasterWhisperModels ?? [])];
  const modelIndex = models.findIndex((model) => model.id === modelId);
  if (modelIndex < 0) models.push(download);
  else models[modelIndex] = download;
  return { ...state, ...asrDownloadState(models) };
}

function isStaleAsrDownloadAction(state, action) {
  const current = getAsrModel(state, action.modelId);
  const currentJobId = current.jobId ?? current.job_id;
  return Boolean(action.jobId && (
    current.pendingSubmission || (currentJobId && currentJobId !== action.jobId)
  ));
}

function restoreLinkedDownloadStatus(video) {
  return {
    ...video,
    status: video.isLinked || video.status === "downloading" ? "linked" : video.status,
  };
}

function resolveSeriesQueueStatus(snapshotStatus, currentStatus) {
  if (snapshotStatus === "cancelling") {
    return "cancelling";
  }
  if (snapshotStatus === "completed" || snapshotStatus === "failed" || snapshotStatus === "cancelled") {
    return snapshotStatus;
  }
  return currentStatus;
}

function parseSeriesCompletedCount(detail) {
  if (typeof detail !== "string") {
    return null;
  }
  const match = detail.match(/(?:已结束|已完成)\s+(\d+)\s*\/\s*\d+/);
  return match ? Number.parseInt(match[1], 10) : null;
}

function normalizeProgressPercent(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return null;
  }
  return Math.max(0, Math.min(100, value));
}

function readSnapshotCount(snapshot, camelKey, snakeKey = camelKey) {
  const value = snapshot?.[camelKey] ?? snapshot?.[snakeKey];
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : null;
}

function readSnapshotJobs(snapshot) {
  if (Array.isArray(snapshot?.activeJobs)) return snapshot.activeJobs;
  if (Array.isArray(snapshot?.active_jobs)) return snapshot.active_jobs;
  return null;
}

function createRestoredSeriesQueue(action, snapshot) {
  const total = readSnapshotCount(snapshot, "total") ?? 0;
  return {
    runId: action.runId ?? null,
    seriesId: action.seriesId,
    total,
    completed: 0,
    finished: 0,
    succeeded: null,
    failed: null,
    cancelled: null,
    running: null,
    queued: null,
    activeJobs: null,
    focusVideo: null,
    eventsJobId: null,
    progress: normalizeProgressPercent(snapshot?.progress),
    currentIndex: 0,
    currentVideoId: null,
    currentVideoTitle: null,
    activeVideos: [],
    downloadVideoId: null,
    downloadVideoTitle: null,
    detail: snapshot?.detail ?? `已结束 0/${total}`,
    status: "running",
  };
}

function applySeriesSnapshotToQueue(queue, snapshot) {
  if (!queue) {
    return queue;
  }
  const snapshotTotal = readSnapshotCount(snapshot, "total");
  // 子任务尚未创建时后端可能短暂返回 0；保留启动时已知的批量总数，避免退化成单视频界面。
  const total = snapshotTotal == null || snapshotTotal === 0
    ? queue.total ?? snapshotTotal ?? 0
    : snapshotTotal;
  const finished = readSnapshotCount(snapshot, "finished")
    ?? parseSeriesCompletedCount(snapshot?.detail)
    ?? queue.finished
    ?? queue.completed
    ?? 0;
  const boundedFinished = total > 0
    ? Math.min(total, Math.max(0, finished))
    : Math.max(0, finished);
  const activeJobs = readSnapshotJobs(snapshot);
  const focusVideo = snapshot?.focusVideo ?? snapshot?.focus_video ?? null;
  const previousProgress = normalizeProgressPercent(queue.progress);
  const incomingProgress = normalizeProgressPercent(snapshot?.progress);
  return {
    ...queue,
    total,
    completed: boundedFinished,
    finished: boundedFinished,
    succeeded: readSnapshotCount(snapshot, "succeeded") ?? queue.succeeded ?? null,
    failed: readSnapshotCount(snapshot, "failed") ?? queue.failed ?? null,
    cancelled: readSnapshotCount(snapshot, "cancelled") ?? queue.cancelled ?? null,
    running: readSnapshotCount(snapshot, "running") ?? queue.running ?? null,
    queued: readSnapshotCount(snapshot, "queued") ?? queue.queued ?? null,
    activeJobs: activeJobs ?? queue.activeJobs ?? null,
    focusVideo: focusVideo ?? queue.focusVideo ?? null,
    eventsJobId: snapshot?.eventsJobId ?? snapshot?.events_job_id ?? queue.eventsJobId ?? null,
    progress:
      previousProgress == null
        ? incomingProgress
        : incomingProgress == null
          ? previousProgress
          : Math.max(previousProgress, incomingProgress),
    detail: snapshot?.detail ?? queue.detail,
  };
}

function resolveRestoredSeriesQueueStatus(status) {
  if (status === "cancelling") {
    return "cancelling";
  }
  if (isTerminalGenerationStatus(status)) {
    return status;
  }
  return "running";
}

function matchesCurrentGenerationSelection(state, action) {
  if (action.mode === "video") {
    return (
      state.selectedContextType === "video" &&
      state.selectedSeriesId === action.seriesId &&
      state.selectedVideoId === action.videoId
    );
  }
  if (action.mode === "series") {
    return (
      state.selectedContextType === "series" &&
      state.selectedSeriesId === action.seriesId
    );
  }
  return false;
}

function isTerminalGenerationStatus(status) {
  return status === "completed" || status === "failed" || status === "cancelled";
}

function matchesSeriesQueueRun(queue, action) {
  if (queue?.seriesId !== action.seriesId) {
    return false;
  }
  if (queue.runId != null) {
    return action.runId === queue.runId;
  }
  return action.runId == null;
}

function isStaleSeriesRunAction(state, action) {
  return (
    action.mode === "series" &&
    state.seriesGenerationQueue?.seriesId === action.seriesId &&
    state.seriesGenerationQueue.runId != null &&
    action.runId !== state.seriesGenerationQueue.runId
  );
}

export { createInitialWorkspaceState };

function reconcileDurableProgress(state, action) {
  const existing = state.generationTasksByKey?.[action.taskKey];
  if (!action.jobId || action.jobId !== existing?.jobId) return action;
  const previous = existing.snapshot;
  const incoming = action.snapshot;
  if (Number.isInteger(previous?.sequence) && Number.isInteger(incoming?.sequence)
      && incoming.sequence < previous.sequence) return null;
  if (isTerminalGenerationStatus(previous?.status) && isGenerationSnapshotActive(incoming)) return null;
  const previousProgress = normalizeProgressPercent(previous?.progress);
  const incomingProgress = normalizeProgressPercent(incoming?.progress);
  const progress = previousProgress == null
    ? incomingProgress
    : incomingProgress == null
      ? previousProgress
      : Math.max(previousProgress, incomingProgress);
  return {...action, progress, snapshot: {...incoming, progress,
    startedAt: incoming?.startedAt ?? previous?.startedAt}};
}

export function workspaceReducer(state, action) {
  const next = reduceWorkspaceAction(state, action);
  return next.selectedContextType === state.selectedContextType && next.selectedSeriesId === state.selectedSeriesId
    && next.selectedVideoId === state.selectedVideoId ? next
    : { ...next, videoContentReadSelectionId: (state.videoContentReadSelectionId ?? 0) + 1 };
}

function reduceWorkspaceAction(state, action) {
  if (action.type.startsWith("video_content_read_")) return reduceVideoContentRead(state, action);
  if (action.type === "ai_summary_operation_registered") {
    const remembered = loadAiSummaryJobs(state.preferenceStorage);
    const jobs = { ...state.aiSummaryJobsByKey, ...remembered, [action.videoKey]: remembered[action.videoKey] ?? action.operation };
    return { ...state, aiSummaryJobsByKey: jobs };
  }
  if (action.type === "ai_summary_operation_updated") {
    const current = state.aiSummaryJobsByKey?.[action.videoKey];
    if (!matchesAiSummaryOperation(current, action.expected)) return state;
    const updated = persistAiSummaryJobChange(state.preferenceStorage, action.videoKey, { ...current, ...action.patch }, action.expected);
    const jobs = { ...state.aiSummaryJobsByKey, ...updated.jobs };
    return { ...state, aiSummaryJobsByKey: jobs };
  }
  if (action.type === "ai_summary_operation_forgotten") {
    if (!matchesAiSummaryOperation(state.aiSummaryJobsByKey?.[action.videoKey], action.expected)) return state;
    const jobs = { ...state.aiSummaryJobsByKey };
    delete jobs[action.videoKey];
    return { ...state, aiSummaryJobsByKey: jobs, ...(action.videoKey === buildVideoKey(state.selectedSeriesId, state.selectedVideoId)
      ? { generatingAiSummary: false, aiSummaryLoading: false, aiSummaryNotice: "", error: "" } : {}) };
  }
  if (action.type === "ai_summary_pipeline_updated") {
    const next = { ...(state.aiSummaryPipelineByKey ?? {}) };
    if (action.pipeline) next[action.videoKey] = action.pipeline;
    else delete next[action.videoKey];
    return { ...state, aiSummaryPipelineByKey: next };
  }
  if (action.type === "ai_summary_pipeline_stage_updated") {
    const existing = state.aiSummaryPipelineByKey?.[action.videoKey];
    if (!existing) return state;
    return {
      ...state,
      aiSummaryPipelineByKey: {
        ...state.aiSummaryPipelineByKey,
        [action.videoKey]: applyPipelineStageUpdate(existing, action.stageId, action.patch),
      },
    };
  }
  if (action.type === "ai_summary_checkpoint_loaded") {
    const next = { ...(state.aiSummaryCheckpointByKey ?? {}) };
    if (action.checkpoint?.resumable) next[action.videoKey] = action.checkpoint;
    else delete next[action.videoKey];
    return { ...state, aiSummaryCheckpointByKey: next };
  }
  if (action.type === "ai_summary_job_registered") {
    const operation = {
      seriesId: action.seriesId, videoId: action.videoId, jobId: action.jobId,
      ...(action.template ? { template: action.template } : {}),
    };
    const updated = persistAiSummaryJobChange(state.preferenceStorage, action.videoKey, operation, operation);
    const jobs = { ...state.aiSummaryJobsByKey, ...updated.jobs };
    return { ...state, aiSummaryJobsByKey: jobs };
  }
  if (action.type === "ai_summary_job_finished") {
    const current = state.aiSummaryJobsByKey?.[action.videoKey];
    if (!current || !action.jobId || current.jobId !== action.jobId || (action.requestId && current.requestId !== action.requestId)) return state;
    const updated = persistAiSummaryJobChange(state.preferenceStorage, action.videoKey, null, current);
    const jobs = { ...state.aiSummaryJobsByKey, ...updated.jobs };
    if (!updated.matched) return { ...state, aiSummaryJobsByKey: jobs };
    delete jobs[action.videoKey];
    if (!updated.saved) {
      jobs[action.videoKey] = { ...current, phase: "invalid", message: "任务已经结束，但本地恢复记录未能清除。请恢复浏览器存储后重新检查或手动清除记录；不要重复生成。" };
    }
    return { ...state, aiSummaryJobsByKey: jobs };
  }
  if ((action.type.startsWith("ai_summary_") || action.type.startsWith("summary_") || action.type.startsWith("tools_"))
      && action.seriesId && action.videoId && (state.selectedContextType !== "video"
        || action.seriesId !== state.selectedSeriesId || action.videoId !== state.selectedVideoId)) return state;
  if (action.type.startsWith("faster_whisper_") && action.provider && state.ui?.asrProvider
      && action.provider !== state.ui.asrProvider) return state;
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
    case "faster_whisper_models_loading_started":
      return {
        ...state,
        fasterWhisperModelsLoading: true,
      };
    case "faster_whisper_models_load_failed":
      return {
        ...state,
        fasterWhisperModelsLoading: false,
        fasterWhisperModelsError: action.message || "语音模型状态读取失败，正在自动重试。",
      };
    case "faster_whisper_model_download_started":
      return {
        ...applyAsrDownload(state, action.modelId, {
          status: "running",
          progress: null,
          detail: null,
          error: null,
          jobId: null,
          job_id: null,
          pendingSubmission: true,
        }),
        fasterWhisperModelsLoading: false,
        fasterWhisperModelsError: "",
      };
    case "faster_whisper_model_download_job_attached":
      return applyAsrDownload(state, action.modelId, { jobId: action.jobId, pendingSubmission: false });
    case "faster_whisper_model_download_cancel_requested":
      return applyAsrDownload(state, action.modelId, {
          status: "cancelling",
          error: null,
        });
    case "faster_whisper_model_download_progress_updated":
      {
        if (isStaleAsrDownloadAction(state, action)) return state;
        const current = getAsrModel(state, action.modelId);
        const status = action.status ?? current.status ?? "running";
        if (isTerminalDownloadStatus(current.status) && isActiveDownloadStatus(status)) return state;
        const isTerminal = isTerminalDownloadStatus(status);
        const previousProgress = normalizeProgressPercent(current.progress);
        const incomingProgress = normalizeProgressPercent(action.progress);
        const progress = isTerminal
          ? null
          : previousProgress == null
            ? incomingProgress
            : incomingProgress == null
              ? previousProgress
              : Math.max(previousProgress, incomingProgress);
        return applyAsrDownload(state, action.modelId, {
          status,
          progress,
          jobId: action.jobId ?? current.jobId ?? current.job_id ?? null,
          detail: action.detail ?? current.detail ?? null,
          downloaded: status === "completed" ? true : current.downloaded,
          error: null,
        });
      }
    case "faster_whisper_model_download_failed":
      {
        if (isStaleAsrDownloadAction(state, action)) return state;
        return {
          ...applyAsrDownload(state, action.modelId, {
            status: "failed", progress: null, error: action.message, pendingSubmission: false,
          }),
          fasterWhisperModelsLoading: false,
        };
      }
    case "faster_whisper_model_download_failure_cleared":
      {
        if (getAsrModel(state, action.modelId).status !== "failed") return state;
        return applyAsrDownload(state, action.modelId, { status: "idle", progress: null, error: null, detail: null });
      }
    case "faster_whisper_models_loaded":
      {
        const models = mergeModelsAfterStatusPoll(state.fasterWhisperModels, action.models, "id");
      return {
        ...state,
        ...asrDownloadState(models),
        fasterWhisperModelsLoading: false,
        fasterWhisperModelsError: "",
      };
      }
    case "rag_models_loading_started":
      return {
        ...state,
        ragModelsLoading: true,
        ragModelsError: "",
      };
    case "rag_models_load_failed":
      return {
        ...state,
        ragModelsLoading: false,
        ragModelsError: action.message || "RAG 模型状态读取失败，正在自动重试。",
      };
    case "rag_model_download_started":
      {
        const downloadingRagModelKeys = addDownloadingKey(state.downloadingRagModelKeys, action.modelKey);
        return {
        ...state,
        downloadingRagModelKeys,
        downloadingRagModelKey: resolveDownloadingKey(downloadingRagModelKeys),
        ragModelsLoading: true,
        ragModelsError: "",
        ragModels: state.ragModels.map((model) => model.key === action.modelKey
          ? {
            ...model,
            status: "running",
            progress: 0,
            jobId: null,
            job_id: null,
            pendingSubmission: true,
            error: null,
          }
          : model),
        error: "",
      };
      }
    case "rag_model_download_job_attached":
      return {
        ...state,
        ragModels: state.ragModels.map((model) => model.key === action.modelKey
          ? {
            ...model,
            jobId: action.jobId ?? model.jobId ?? null,
            pendingSubmission: false,
            status: isTerminalDownloadStatus(action.status)
              ? action.status
              : action.status === "cancelling" ? "cancelling" : "running",
          }
          : model),
      };
    case "rag_model_download_progress_updated":
      {
        const currentModel = state.ragModels.find((model) => model.key === action.modelKey);
        const currentJobId = currentModel?.jobId ?? currentModel?.job_id ?? null;
        const eventJobId = action.jobId ?? action.job_id ?? null;
        const isStaleJob = Boolean(
          currentJobId &&
          eventJobId &&
          eventJobId !== currentJobId,
        );
        if (isStaleJob) {
          return state;
        }
        const nextModelStatus = action.status ?? currentModel?.status;
        if (currentModel?.pendingSubmission || (
          isTerminalDownloadStatus(currentModel?.status) && isActiveDownloadStatus(nextModelStatus)
        )) return state;
        const downloadingRagModelKeys = isTerminalDownloadStatus(nextModelStatus)
          ? removeDownloadingKey(state.downloadingRagModelKeys, action.modelKey)
          : addDownloadingKey(state.downloadingRagModelKeys, action.modelKey);
        return {
        ...state,
        downloadingRagModelKeys,
        downloadingRagModelKey: resolveDownloadingKey(downloadingRagModelKeys),
        ragModelsLoading: false,
        ragModelsError: "",
        ragModels: state.ragModels.map((model) => {
          if (model.key !== action.modelKey) {
            return model;
          }
          const nextStatus = action.status ?? model.status;
          const existingProgress = normalizeProgressPercent(model.progress);
          const incomingProgress = normalizeProgressPercent(action.progress);
          const progress = nextStatus === "completed"
            ? 100
            : isActiveDownloadStatus(nextStatus) && existingProgress != null && incomingProgress != null
              ? Math.max(existingProgress, incomingProgress)
              : incomingProgress ?? existingProgress;
          return {
            ...model,
            status: nextStatus,
            downloaded: nextStatus === "completed" ? true : model.downloaded,
            jobId: eventJobId ?? model.jobId ?? model.job_id ?? null,
            progress,
            detail: action.detail ?? model.detail,
            error: action.error ?? model.error,
          };
        }),
      };
      }
    case "rag_model_download_cancel_requested":
      return {
        ...state,
        ragModels: state.ragModels.map((model) => model.key === action.modelKey
          ? {
            ...model,
            status: "cancelling",
            error: null,
          }
          : model),
      };
    case "rag_model_download_failed":
      {
        const currentModel = state.ragModels.find((model) => model.key === action.modelKey);
        const currentJobId = currentModel?.jobId ?? currentModel?.job_id ?? null;
        const failureJobId = action.jobId ?? action.job_id ?? null;
        if (
          failureJobId &&
          isActiveDownloadStatus(currentModel?.status) &&
          (!currentJobId || failureJobId !== currentJobId)
        ) {
          return state;
        }
        const downloadingRagModelKeys = removeDownloadingKey(state.downloadingRagModelKeys, action.modelKey);
        return {
        ...state,
        downloadingRagModelKeys,
        downloadingRagModelKey: resolveDownloadingKey(downloadingRagModelKeys),
        ragModelsLoading: false,
        ragModelsError: "",
        ragModels: state.ragModels.map((model) => model.key === action.modelKey
          ? {
            ...model,
            status: "failed",
            progress: null,
            jobId: failureJobId ?? model.jobId ?? model.job_id ?? null,
            pendingSubmission: false,
            error: action.message,
          }
          : model),
      };
      }
    case "rag_model_download_failure_cleared":
      return {
        ...state,
        ragModels: state.ragModels.map((model) => model.key === action.modelKey && model.status === "failed"
          ? {
              ...model,
              status: "idle",
              progress: null,
              detail: null,
              error: null,
            }
          : model),
      };
    case "rag_models_loaded":
      {
        const models = mergeModelsAfterStatusPoll(state.ragModels, action.models);
        const downloadingRagModelKeys = models
          .filter((model) => isActiveDownloadStatus(model.status))
          .map((model) => model.key);
      return {
        ...state,
        ragModels: models,
        ragModelsLoading: false,
        ragModelsError: "",
        downloadingRagModelKeys,
        downloadingRagModelKey: resolveDownloadingKey(downloadingRagModelKeys),
      };
      }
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
    case "tools_loading_started":
      return {
        ...state,
        toolsLoading: true,
        error: "",
      };
    case "tools_loaded":
      return {
        ...state,
        tools: action.tools,
        toolsLoading: false,
        error: "",
      };
    case "video_generation_content_refreshed": {
      if (action.generationJobId != null && state.generationTasksByKey?.[buildVideoGenerationTaskKey(action.seriesId, action.videoId)]?.jobId !== action.generationJobId) return state;
      const isCurrentVideo =
        state.selectedContextType === "video" &&
        state.selectedSeriesId === action.seriesId &&
        state.selectedVideoId === action.videoId;
      const next = {
        ...state,
        library: action.library ? mergeVideoContentLibrary(state.library, action.library, action.seriesId, action.videoId) : state.library,
        tools: isCurrentVideo && action.tools !== undefined ? action.tools : state.tools,
        toolsLoading: isCurrentVideo ? false : state.toolsLoading,
        summary: isCurrentVideo && action.summary !== undefined ? action.summary : state.summary,
        summaryLoading: isCurrentVideo ? false : state.summaryLoading,
        aiSummary: isCurrentVideo && action.aiSummary !== undefined && !state.aiSummaryJobsByKey?.[buildVideoKey(action.seriesId, action.videoId)] ? action.aiSummary : state.aiSummary,
        aiSummaryLoading: isCurrentVideo ? false : state.aiSummaryLoading,
      };
      return isCurrentVideo && action.summary !== undefined ? createSummaryLoadedState(action.summary, next) : next;
    }
    case "summary_loading_started":
      return {
        ...state,
        summaryLoading: true,
        error: "",
      };
    case "summary_loaded":
      return createSummaryLoadedState(action.summary, {
        ...state,
        error: "",
      });
    case "summary_cleared":
      return {
        ...state,
        summary: null,
        summaryLoading: false,
        selectedChapterId: null,
      };
    case "series_overview_loading_started":
      if (action.seriesId !== state.selectedSeriesId) return state;
      return {
        ...state,
        seriesOverviewSummariesByVideoId: {},
        seriesOverviewStatusByVideoId: Object.fromEntries(action.videoIds.map((videoId) => [videoId, { status: "loading" }])),
        seriesOverviewLoading: true,
        error: "",
      };
    case "series_overview_item_loading":
      if (action.seriesId !== state.selectedSeriesId) return state;
      return {
        ...state,
        seriesOverviewStatusByVideoId: { ...state.seriesOverviewStatusByVideoId, [action.videoId]: { status: "loading" } },
      };
    case "series_overview_item_loaded":
      if (action.seriesId !== state.selectedSeriesId) return state;
      return {
        ...state,
        seriesOverviewSummariesByVideoId: { ...state.seriesOverviewSummariesByVideoId, [action.videoId]: action.summary },
        seriesOverviewStatusByVideoId: { ...state.seriesOverviewStatusByVideoId, [action.videoId]: { status: action.error ? "failed" : "ready", error: action.error } },
      };
    case "series_overview_loading_finished":
      if (action.seriesId !== state.selectedSeriesId) return state;
      return { ...state, seriesOverviewLoading: false };
    case "series_overview_loaded":
      return {
        ...state,
        seriesOverviewSummariesByVideoId: action.summariesByVideoId,
        seriesOverviewLoading: false,
        error: "",
      };
    case "series_overview_cleared":
      return {
        ...state,
        seriesOverviewSummariesByVideoId: {},
        seriesOverviewStatusByVideoId: {},
        seriesOverviewLoading: false,
      };
    case "mindmap_loading_started":
      if (!matchesMindmapRead(state, action)) return state;
      return {
        ...state,
        mindmapLoading: true,
        mindmapError: "",
        mindmapReadRequestId: action.requestId ?? null,
      };
    case "mindmap_loaded":
      if (!matchesMindmapRead(state, action)) return state;
      return createMindmapLoadedState(action.mindmap, state);
    case "mindmap_load_failed":
      if (!matchesMindmapRead(state, action)) return state;
      return { ...state, mindmapLoading: false, mindmapError: action.message, mindmapReadRequestId: null };
    case "mindmap_retry_requested":
      if (state.selectedContextType !== "video" || !state.selectedSeriesId || !state.selectedVideoId
        || !state.tools?.mindmap?.generated || state.mindmapLoading) return state;
      return { ...state, mindmapReadRevision: (state.mindmapReadRevision ?? 0) + 1 };
    case "mindmap_cleared":
      return {
        ...state,
        mindmap: null,
        mindmapLoading: false,
        mindmapError: "",
        mindmapReadRequestId: null,
        selectedNodeId: null,
      };
    case "knowledge_cards_loading_started":
      if (!isCurrentVideo(state, action)) return state;
      return {
        ...state,
        knowledgeCardsLoading: true,
        knowledgeCardsError: "",
        knowledgeCardsReadRequestId: action.requestId ?? null,
      };
    case "knowledge_cards_generation_started": {
      const kcVideoKey = buildVideoKey(action.seriesId, action.videoId);
      const existingPipeline = state.aiSummaryPipelineByKey?.[kcVideoKey];
      const baseState = existingPipeline ? {
        ...state,
        aiSummaryPipelineByKey: {
          ...state.aiSummaryPipelineByKey,
          [kcVideoKey]: applyPipelineStageUpdate(existingPipeline, "knowledge_cards", { status: "running", progress: 10, error: null, detail: "正在重试生成知识卡片…" }),
        },
      } : state;
      const next = updateKnowledgeCardsTask(baseState, action, { seriesId: action.seriesId, videoId: action.videoId, operationId: action.operationId, pendingSubmission: true,
        jobId: null, resultPending: false, syncPaused: false, error: "", readRevision: 0,
        snapshot: { ...createRunningSnapshot("正在准备生成知识卡片"), status: "queued", startedAt: action.startedAt } });
      return isCurrentVideo(state, action) ? { ...next, ...knowledgeCardsForSelection(next, action.seriesId, action.videoId) } : next;
    }
    case "knowledge_cards_generation_submitted":
    case "knowledge_cards_generation_progress_updated": {
      if (!matchesKnowledgeCardsTask(state, action)) return state;
      const existing = state.knowledgeCardsTasksByKey[buildVideoKey(action.seriesId, action.videoId)];
      const snapshot = {
          ...existing.snapshot,
          ...action.snapshot,
          startedAt: action.snapshot?.startedAt ?? existing.snapshot?.startedAt,
      };
      if (["completed", "failed", "cancelled"].includes(existing.snapshot?.status)
        && isGenerationSnapshotActive(snapshot)) return state;
      const next = updateKnowledgeCardsTask(state, action, { snapshot, jobId: action.jobId ?? existing.jobId,
        pendingSubmission: false, resultPending: snapshot.status === "completed", error: "" });
      return isCurrentVideo(state, action) ? { ...next, ...knowledgeCardsForSelection(next, action.seriesId, action.videoId) } : next;
    }
    case "knowledge_cards_generation_failed":
    case "knowledge_cards_sync_paused": {
      if (!matchesKnowledgeCardsTask(state, action)) return state;
      const paused = action.type === "knowledge_cards_sync_paused";
      const kcVideoKey = buildVideoKey(action.seriesId ?? state.selectedSeriesId, action.videoId ?? state.selectedVideoId);
      const existingPipeline = state.aiSummaryPipelineByKey?.[kcVideoKey];
      const pipelinePatch = !paused && existingPipeline ? {
        aiSummaryPipelineByKey: {
          ...state.aiSummaryPipelineByKey,
          [kcVideoKey]: applyPipelineStageUpdate(existingPipeline, "knowledge_cards", { status: action.status === "cancelled" ? "cancelled" : "failed", error: action.message || "知识卡片生成失败" }),
        },
      } : {};
      const next = updateKnowledgeCardsTask({ ...state, ...pipelinePatch }, action, { pendingSubmission: false, syncPaused: paused,
        resultPending: paused && Boolean(action.completed), error: action.message,
        ...(paused ? {} : { snapshot: { status: action.status ?? "failed", error: action.message } }) });
      return isCurrentVideo(state, action) ? { ...next, ...knowledgeCardsForSelection(next, action.seriesId, action.videoId) } : next;
    }
    case "knowledge_cards_load_failed":
      if (!isCurrentVideo(state, action) || (action.requestId != null && action.requestId !== state.knowledgeCardsReadRequestId)) return state;
      return { ...state, knowledgeCardsLoading: false, knowledgeCardsError: action.message, knowledgeCardsReadRequestId: null };
    case "knowledge_cards_retry_requested": {
      if (state.selectedContextType !== "video" || state.knowledgeCardsLoading || !state.knowledgeCardsError) return state;
      const scope = { seriesId: state.selectedSeriesId, videoId: state.selectedVideoId };
      const task = state.knowledgeCardsTasksByKey?.[buildVideoKey(scope.seriesId, scope.videoId)];
      const next = task?.syncPaused ? updateKnowledgeCardsTask(state, scope, { syncPaused: false, error: "", readRevision: (task.readRevision ?? 0) + 1 }) : state;
      return { ...next, knowledgeCardsError: "", knowledgeCardsReadRevision: (state.knowledgeCardsReadRevision ?? 0) + 1,
        ...(task?.syncPaused ? knowledgeCardsForSelection(next, scope.seriesId, scope.videoId) : {}) };
    }
    case "knowledge_cards_loaded": {
      const kcVideoKey = buildVideoKey(action.seriesId ?? state.selectedSeriesId, action.videoId ?? state.selectedVideoId);
      const existingPipeline = state.aiSummaryPipelineByKey?.[kcVideoKey];
      let next = existingPipeline ? {
        ...state,
        aiSummaryPipelineByKey: {
          ...state.aiSummaryPipelineByKey,
          [kcVideoKey]: applyPipelineStageUpdate(existingPipeline, "knowledge_cards", { status: "succeeded", progress: 100, error: null, detail: "知识卡片已生成" }),
        },
      } : state;
      if (action.operationId != null) {
        if (!matchesKnowledgeCardsTask(state, action)) return state;
        next = updateKnowledgeCardsTask(state, action, { pendingSubmission: false, resultPending: false, syncPaused: false, error: "",
          snapshot: { status: "completed", progress: 100 } });
      } else {
        if (!isCurrentVideo(state, action) || (action.requestId != null && action.requestId !== state.knowledgeCardsReadRequestId)) return state;
        const task = state.knowledgeCardsTasksByKey?.[buildVideoKey(action.seriesId, action.videoId)];
        if (action.generationId !== undefined && action.generationId !== (task?.operationId ?? null)) return state;
      }
      const videoKey = buildVideoKey(action.seriesId ?? state.selectedSeriesId, action.videoId ?? state.selectedVideoId);
      next = { ...next, knowledgeCardsByVideoKey: { ...next.knowledgeCardsByVideoKey, [videoKey]: action.cards } };
      if (!isCurrentVideo(state, action)) return next;
      return {
        ...next,
        knowledgeCards: action.cards,
        knowledgeCardsLoading: false,
        knowledgeCardsGenerating: false,
        knowledgeCardsGenerationProgress: null,
        knowledgeCardsReadRequestId: null,
        knowledgeCardsError: "",
        knowledgeCardsFeedback:
          action.feedbackMessage == null
            ? state.knowledgeCardsFeedback
            : {
              tone: action.feedbackTone ?? "success",
              message: action.feedbackMessage,
            },
        tools: state.tools == null
          ? state.tools
          : {
            ...state.tools,
            knowledgeCards: {
              ...state.tools.knowledgeCards,
              available: true,
              generated: true,
              status: "ready",
            },
          },
      };
    }
    case "knowledge_cards_cleared":
      return {
        ...state,
        ...knowledgeCardsForSelection(state, state.selectedContextType === "video" ? state.selectedSeriesId : null,
          state.selectedContextType === "video" ? state.selectedVideoId : null),
        knowledgeCards: null,
      };
    case "knowledge_cards_feedback_cleared":
      return {
        ...state,
        knowledgeCardsFeedback: null,
      };
    case "notes_loading_started":
      return {
        ...state,
        notesLoading: true,
        error: "",
      };
    case "notes_loaded":
      return {
        ...state,
        notes: action.notes,
        notesLoading: false,
        error: "",
      };
    case "notes_cleared":
      return {
        ...state,
        notes: null,
        notesLoading: false,
      };
    case "note_save_started":
      if (action.seriesId != null && (state.selectedSeriesId !== action.seriesId || state.selectedVideoId !== action.videoId)) return state;
      return {
        ...state,
        savingNote: true,
      };
    case "note_update_failed":
      if (state.selectedSeriesId !== action.seriesId || state.selectedVideoId !== action.videoId) return state;
      return { ...state, savingNote: false };
    case "ai_summary_loading_started":
      return { ...state, aiSummaryLoading: true, error: "" };
    case "ai_summary_loaded": {
      const videoKey = buildVideoKey(action.seriesId ?? state.selectedSeriesId, action.videoId ?? state.selectedVideoId);
      const checkpoints = { ...(state.aiSummaryCheckpointByKey ?? {}) };
      delete checkpoints[videoKey];
      return { ...state, aiSummary: action.summary, aiSummaryLoading: false, generatingAiSummary: false, aiSummaryNotice: "", error: "",
        aiSummaryCheckpointByKey: checkpoints,
        tools: state.tools && action.summary ? { ...state.tools, aiSummary: { ...state.tools.aiSummary, generated: true, status: "ready" } } : state.tools };
    }
    case "ai_summary_existing_loaded":
      if (!matchesAiSummaryOperation(state.aiSummaryJobsByKey?.[buildVideoKey(action.seriesId, action.videoId)], action.expected)) return state;
      return { ...state, aiSummary: action.summary, aiSummaryLoading: false };
    case "ai_summary_loading_finished":
      return { ...state, aiSummaryLoading: false };
    case "ai_summary_cleared":
      return { ...state, aiSummary: null, aiSummaryLoading: false, generatingAiSummary: false };
    case "ai_summary_generation_started":
      return { ...state, aiSummaryLoading: false, generatingAiSummary: true, aiSummaryNotice: "", error: "" };
    case "ai_summary_generation_paused":
      return { ...state, aiSummaryLoading: false, generatingAiSummary: false, aiSummaryNotice: "", error: "" };
    case "ai_summary_sync_pending":
      return state.aiSummaryNotice === action.message ? state : { ...state, aiSummaryLoading: false, aiSummaryNotice: action.message };
    case "ai_summary_generation_failed":
      return { ...state, aiSummaryLoading: false, generatingAiSummary: false, aiSummaryNotice: "", error: action.message };
    case "note_created":
      return {
        ...state,
        savingNote: false,
        notes: state.notes == null
          ? {
            seriesId: action.seriesId,
            videoId: action.videoId,
            title: action.videoTitle,
            notes: [action.note],
          }
          : {
            ...state.notes,
            notes: [action.note, ...state.notes.notes],
          },
      };
    case "note_update_conflicted":
    case "note_updated": {
      if (action.seriesId != null && (state.selectedSeriesId !== action.seriesId || state.selectedVideoId !== action.videoId)) return state;
      const previousNote = state.notes?.notes?.find((note) => note.id === action.note?.id);
      const canReplace = previousNote && Number.isSafeInteger(action.note?.version) && action.note.version > 0
        && (!Number.isSafeInteger(previousNote.version) || action.note.version >= previousNote.version);
      return {
        ...state,
        savingNote: false,
        notes: canReplace ? {
            ...state.notes,
            notes: state.notes.notes.map((note) => (note.id === action.note.id ? action.note : note)),
          } : state.notes,
      };
    }
    case "note_deleted":
      return {
        ...state,
        savingNote: false,
        notes: state.notes == null
          ? state.notes
          : {
            ...state.notes,
            notes: state.notes.notes.filter((note) => note.id !== action.noteId),
          },
      };
    case "chapter_selected":
      return {
        ...state,
        selectedChapterId: action.chapterId,
      };
    case "node_selected":
      return {
        ...state,
        selectedNodeId: action.nodeId,
        selectedChapterId: action.chapterId ?? state.selectedChapterId,
      };
    case "player_seek_requested":
      if (action.chatScopeKey && (action.chatScopeKey !== state.chatScopeKey
          || action.contextType !== state.selectedContextType || action.seriesId !== state.selectedSeriesId
          || action.videoId !== state.selectedVideoId)) return state;
      return {
        ...state,
        playerSeekRequest: {
          seconds: action.seconds,
          endSeconds: action.endSeconds ?? null,
          query: action.query ?? "",
          matchedText: action.matchedText ?? "",
          chapterTitle: action.chapterTitle ?? "",
          requestId: action.requestId,
        },
      };
    case "chat_drawer_toggled":
      return { ...state, chatDrawerOpen: !state.chatDrawerOpen };
    case "chat_drawer_opened":
      return { ...state, chatDrawerOpen: true };
    case "chat_drawer_closed":
      return { ...state, chatDrawerOpen: false };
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
    case "chat_request_started": {
      const nextState = appendChatThreadMessage(state, action.chatScopeKey, {
        id: action.userMessageId,
        role: "user",
        content: action.message,
        meta: "你 • 刚刚",
      }, true);
      const nextSessionListsByScope = updateChatSessionMetaForScope(
        nextState.chatSessionListsByScope,
        action.chatBaseScopeKey ?? nextState.chatBaseScopeKey,
        action.chatScopeKey,
        {
          title: resolveNextSessionTitle(nextState.chatSessionListsByScope, action.chatBaseScopeKey ?? nextState.chatBaseScopeKey, action.chatScopeKey, action.message),
          updatedAt: Date.now(),
          temporary: false,
        },
      );
      persistChatSessionIdsByScope(nextState.chatSessionIdsByScope, nextSessionListsByScope, state.preferenceStorage);
      return {
        ...nextState,
        chatSessionListsByScope: nextSessionListsByScope,
        chatRecoveryByScope: setRecoveredChatScope(nextState.chatRecoveryByScope, action.chatScopeKey, true),
        chatErrorByScope: { ...nextState.chatErrorByScope, [action.chatScopeKey]: "" },
      };
    }
    case "chat_stream_event_received":
      return applyChatStreamEvent(state, action.chatScopeKey, action.requestId, action.event);
    case "chat_response_received":
      return appendChatThreadMessage(state, action.chatScopeKey, {
        id: action.assistantMessageId,
        role: "assistant",
        content: action.message,
        meta: action.meta ?? "助手 • 刚刚",
      }, false);
    case "chat_tool_trace_recorded":
      return appendChatThreadMessage(state, action.chatScopeKey, {
        id: action.messageId,
        role: "assistant",
        kind: "tool-trace",
        content: action.summary,
        toolTrace: {
          steps: action.steps,
          durationMs: action.durationMs,
        },
        meta: action.meta ?? "助手 • 工具调用",
      }, true);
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
    case "generation_started":
      return {
        ...state,
        generatingVideoKey: action.videoKey,
        generatingSeriesId: null,
        generationMode: "video",
        generationProgress: 0,
        generationSnapshot: createRunningSnapshot("任务已开始"),
        generationTasksByKey: setGenerationTaskForKey(
          state.generationTasksByKey,
          createGenerationTaskRecord({
            taskKey: buildVideoGenerationTaskKey(action.seriesId, action.videoId),
            mode: "video",
            seriesId: action.seriesId,
            videoId: action.videoId,
            snapshot: createRunningSnapshot("任务已开始"),
          }),
        ),
        error: "",
      };
    case "video_generation_cancelling": {
      const taskKey = buildVideoGenerationTaskKey(action.seriesId, action.videoId);
      const existing = state.generationTasksByKey?.[taskKey];
      if (!existing) return state;
      return {
        ...state,
        generationTasksByKey: setGenerationTaskForKey(
          state.generationTasksByKey,
          createGenerationTaskRecord({
            ...existing,
            snapshot: { ...(existing.snapshot ?? {}), status: "cancelling", detail: "正在停止当前任务" },
          }),
        ),
      };
    }
    case "series_generation_queue_started":
      return {
        ...state,
        seriesGenerationQueue: {
          runId: action.runId ?? null,
          seriesId: action.seriesId,
          total: action.total,
          completed: 0,
          finished: 0,
          succeeded: 0,
          failed: 0,
          cancelled: 0,
          running: 0,
          queued: action.total,
          activeJobs: [],
          focusVideo: null,
          eventsJobId: null,
          progress: 0,
          currentIndex: 0,
          currentVideoId: null,
          currentVideoTitle: null,
          activeVideos: [],
          downloadVideoId: null,
          downloadVideoTitle: null,
          detail: `已结束 0/${action.total}`,
          status: "running",
        },
        error: "",
      };
    case "series_generation_queue_item_started":
      return {
        ...state,
        seriesGenerationQueue:
          !matchesSeriesQueueRun(state.seriesGenerationQueue, action)
            ? state.seriesGenerationQueue
            : {
                ...state.seriesGenerationQueue,
                currentIndex: action.currentIndex,
                currentVideoId: action.videoId,
                currentVideoTitle: action.videoTitle,
                activeVideos: [
                  ...(state.seriesGenerationQueue.activeVideos ?? []).filter((video) => video.id !== action.videoId),
                  { id: action.videoId, title: action.videoTitle, index: action.currentIndex },
                ],
                status: "running",
              },
      };
    case "series_generation_queue_item_finished":
      return {
        ...state,
        seriesGenerationQueue:
          !matchesSeriesQueueRun(state.seriesGenerationQueue, action)
            ? state.seriesGenerationQueue
            : {
                ...state.seriesGenerationQueue,
                activeVideos: (state.seriesGenerationQueue.activeVideos ?? []).filter(
                  (video) => video.id !== action.videoId,
                ),
              },
      };
    case "series_generation_queue_item_completed":
      return {
        ...state,
        seriesGenerationQueue:
          !matchesSeriesQueueRun(state.seriesGenerationQueue, action)
            ? state.seriesGenerationQueue
            : {
                ...state.seriesGenerationQueue,
                completed: Math.min(state.seriesGenerationQueue.total, state.seriesGenerationQueue.completed + 1),
                finished: Math.min(
                  state.seriesGenerationQueue.total,
                  (state.seriesGenerationQueue.finished ?? state.seriesGenerationQueue.completed) + 1,
                ),
              },
      };
    case "series_generation_queue_detail_updated":
      return {
        ...state,
        seriesGenerationQueue:
          !matchesSeriesQueueRun(state.seriesGenerationQueue, action)
            ? state.seriesGenerationQueue
            : {
                ...state.seriesGenerationQueue,
                detail: action.detail,
              },
      };
    case "series_generation_queue_download_started":
      return {
        ...state,
        seriesGenerationQueue:
          !matchesSeriesQueueRun(state.seriesGenerationQueue, action)
            ? state.seriesGenerationQueue
            : {
                ...state.seriesGenerationQueue,
                downloadVideoId: action.videoId,
                downloadVideoTitle: action.videoTitle,
                detail: action.detail,
              },
      };
    case "series_generation_queue_download_finished":
      return {
        ...state,
        seriesGenerationQueue:
          !matchesSeriesQueueRun(state.seriesGenerationQueue, action)
            ? state.seriesGenerationQueue
            : {
                ...state.seriesGenerationQueue,
                downloadVideoId:
                  state.seriesGenerationQueue.downloadVideoId === action.videoId
                    ? null
                    : state.seriesGenerationQueue.downloadVideoId,
                downloadVideoTitle:
                  state.seriesGenerationQueue.downloadVideoId === action.videoId
                    ? null
                    : state.seriesGenerationQueue.downloadVideoTitle,
              },
      };
    case "series_generation_queue_cancelling":
      return {
        ...state,
        seriesGenerationQueue:
          !matchesSeriesQueueRun(state.seriesGenerationQueue, action)
            ? state.seriesGenerationQueue
            : {
                ...state.seriesGenerationQueue,
                status: "cancelling",
              },
      };
    case "series_generation_queue_finished":
      {
        const downloadVideoId = state.seriesGenerationQueue?.downloadVideoId ?? null;
        const clearDownloadState =
          matchesSeriesQueueRun(state.seriesGenerationQueue, action) &&
          action.status === "cancelled" &&
          downloadVideoId != null;
        return {
        ...state,
        downloadingVideoKey: clearDownloadState ? null : state.downloadingVideoKey,
        videoDownloadProgress: clearDownloadState ? null : state.videoDownloadProgress,
        library: clearDownloadState
          ? updateVideoCardInLibrary(
              state.library,
              action.seriesId,
              downloadVideoId,
              (video) => ({
                ...video,
                status: video.isLinked ? "linked" : video.status,
              }),
            )
          : state.library,
        seriesGenerationQueue:
          !matchesSeriesQueueRun(state.seriesGenerationQueue, action)
            ? state.seriesGenerationQueue
            : {
                ...state.seriesGenerationQueue,
                status: action.status ?? "completed",
                currentVideoId: null,
                currentVideoTitle: null,
                downloadVideoId: null,
                downloadVideoTitle: null,
                detail: action.detail ?? state.seriesGenerationQueue.detail,
              },
        };
      }
    case "series_generation_started":
      return {
        ...state,
        generatingSeriesId: action.seriesId,
        generatingVideoKey: null,
        generationMode: "series",
        generationProgress: 0,
        generationSnapshot: createRunningSnapshot("系列任务已开始"),
        generationTasksByKey: setGenerationTaskForKey(
          state.generationTasksByKey,
          createGenerationTaskRecord({
            taskKey: buildSeriesGenerationTaskKey(action.seriesId),
            mode: "series",
            seriesId: action.seriesId,
            runId: action.runId ?? null,
            snapshot: createRunningSnapshot("系列任务已开始"),
          }),
        ),
        error: "",
      };
    case "generation_progress_updated":
      {
        action = reconcileDurableProgress(state, action);
        if (!action) return state;
        const boundedProgress = normalizeProgressPercent(action.progress);
        const isCurrentSelection = matchesCurrentGenerationSelection(state, action);
        const isTerminal = isTerminalGenerationStatus(action.snapshot?.status);
        if (isStaleSeriesRunAction(state, action)) {
          return state;
        }
        const nextState = {
          ...state,
          generatingVideoKey:
            isCurrentSelection && isTerminal && action.mode === "video"
              ? null
              : state.generatingVideoKey,
          generatingSeriesId:
            isCurrentSelection && isTerminal && action.mode === "series"
              ? null
              : state.generatingSeriesId,
          generationMode:
            isCurrentSelection && isTerminal
              ? null
              : state.generationMode,
          generationProgress:
            isCurrentSelection && isTerminal ? null : boundedProgress,
          generationSnapshot:
            isCurrentSelection && isTerminal ? null : action.snapshot,
          generationTasksByKey: setGenerationTaskForKey(
            state.generationTasksByKey,
            createGenerationTaskRecord({
              taskKey: action.taskKey,
              mode: action.mode,
              seriesId: action.seriesId,
              videoId: action.videoId ?? null,
              runId: action.runId ?? null,
              jobId: action.jobId ?? null,
              snapshot: action.snapshot,
              subscriptionActive: action.subscriptionActive ?? false,
            }),
          ),
        };
        if (action.mode !== "series" || !matchesSeriesQueueRun(state.seriesGenerationQueue, action)) {
          return nextState;
        }
        const queue = applySeriesSnapshotToQueue(state.seriesGenerationQueue, action.snapshot);
        const currentVideoId = queue.focusVideo?.videoId ?? queue.currentVideoId;
        const currentVideoTitle = queue.focusVideo?.videoTitle ?? queue.currentVideoTitle;
        return {
          ...nextState,
          seriesGenerationQueue: {
            ...queue,
            status: resolveSeriesQueueStatus(action.snapshot?.status, state.seriesGenerationQueue.status),
            currentVideoId: isTerminal ? null : currentVideoId,
            currentVideoTitle: isTerminal ? null : currentVideoTitle,
            activeVideos: isTerminal
              ? []
              : Array.isArray(queue.activeJobs)
                ? queue.activeJobs.map((job, index) => ({
                    id: job.videoId,
                    title: job.videoTitle ?? job.videoId,
                    index,
                  })).filter((video) => video.id)
                : queue.activeVideos,
          },
        };
      }
    case "generation_status_loaded":
      {
        action = reconcileDurableProgress(state, action);
        if (!action) return state;
        const existing = state.generationTasksByKey?.[action.taskKey];
        if (existing?.snapshot?.status === "failed" && action.snapshot?.status === "idle") {
          return state;
        }
        if (isGenerationSnapshotActive(existing?.snapshot) && action.snapshot?.status === "idle" && !action.jobId) {
          return state;
        }
        const isTerminal = isTerminalGenerationStatus(action.snapshot?.status);
        const isCurrentSelection = matchesCurrentGenerationSelection(state, action);
        if (isStaleSeriesRunAction(state, action)) {
          return state;
        }
        const queueMatches = matchesSeriesQueueRun(state.seriesGenerationQueue, action);
        const restoredTotal = readSnapshotCount(action.snapshot, "total");
        const restoredActiveJobs = readSnapshotJobs(action.snapshot);
        const shouldRestoreQueue =
          action.mode === "series" &&
          state.seriesGenerationQueue == null &&
          isGenerationSnapshotActive(action.snapshot) &&
          ((restoredTotal ?? 0) > 1 || (restoredActiveJobs?.length ?? 0) > 1);
        let seriesGenerationQueue = state.seriesGenerationQueue;
        if (action.mode === "series" && (queueMatches || shouldRestoreQueue)) {
          const baseQueue = queueMatches
            ? state.seriesGenerationQueue
            : createRestoredSeriesQueue(action, action.snapshot);
          const queue = applySeriesSnapshotToQueue(baseQueue, action.snapshot);
          const currentVideoId = queue.focusVideo?.videoId ?? queue.currentVideoId;
          const currentVideoTitle = queue.focusVideo?.videoTitle ?? queue.currentVideoTitle;
          seriesGenerationQueue = {
            ...queue,
            status: queueMatches
              ? resolveSeriesQueueStatus(action.snapshot?.status, queue.status)
              : resolveRestoredSeriesQueueStatus(action.snapshot?.status),
            currentVideoId: isTerminal ? null : currentVideoId,
            currentVideoTitle: isTerminal ? null : currentVideoTitle,
            activeVideos: isTerminal
              ? []
              : Array.isArray(queue.activeJobs)
                ? queue.activeJobs.map((job, index) => ({
                    id: job.videoId,
                    title: job.videoTitle ?? job.videoId,
                    index,
                  })).filter((video) => video.id)
                : queue.activeVideos,
          };
        }
        return {
          ...state,
          generatingVideoKey:
            isTerminal && isCurrentSelection && action.mode === "video"
              ? null
              : state.generatingVideoKey,
          generatingSeriesId:
            isTerminal && isCurrentSelection && action.mode === "series"
              ? null
              : state.generatingSeriesId,
          generationMode:
            isTerminal && isCurrentSelection ? null : state.generationMode,
          generationProgress:
            isTerminal && isCurrentSelection
              ? null
              : isCurrentSelection && isGenerationSnapshotActive(action.snapshot)
                ? normalizeProgressPercent(action.snapshot?.progress)
                : state.generationProgress,
          generationSnapshot:
            isTerminal && isCurrentSelection ? null : state.generationSnapshot,
          seriesGenerationQueue,
          generationTasksByKey: setGenerationTaskForKey(
            state.generationTasksByKey,
            createGenerationTaskRecord({
              taskKey: action.taskKey,
              mode: action.mode,
              seriesId: action.seriesId,
              videoId: action.videoId ?? null,
              runId: action.runId ?? null,
              jobId: action.jobId ?? existing?.jobId ?? null,
              snapshot: action.snapshot,
              subscriptionActive: Boolean(action.subscriptionActive),
            }),
          ),
        };
      }
    case "generation_cancelled":
      if (isStaleSeriesRunAction(state, action)) {
        return state;
      }
      return {
        ...state,
        generatingVideoKey: null,
        generatingSeriesId: null,
        generationMode: null,
        generationProgress: null,
        generationSnapshot: null,
        seriesGenerationQueue:
          action.mode === "series" && state.seriesGenerationQueue?.seriesId === action.seriesId
            ? {
                ...state.seriesGenerationQueue,
                status: "cancelled",
                currentVideoId: null,
                currentVideoTitle: null,
              }
            : state.seriesGenerationQueue,
        generationTasksByKey: setGenerationTaskForKey(
          state.generationTasksByKey,
          createGenerationTaskRecord({
            taskKey: action.taskKey,
            mode: action.mode,
            seriesId: action.seriesId,
            videoId: action.videoId ?? null,
            runId: action.runId ?? null,
            snapshot: action.snapshot ?? { status: "cancelled", stage: "cancelled", progress: null, detail: "任务已取消", error: null },
            subscriptionActive: false,
          }),
        ),
      };
    case "generation_succeeded":
      {
        const isCurrentVideo =
          state.selectedContextType === "video" &&
          state.selectedSeriesId === action.seriesId &&
          state.selectedVideoId === action.videoId;
        const transcriptOnly = action.processingMode === "transcript";
        const nextState = {
          ...state,
          library: action.library ?? markVideoAsReady(state.library, action.seriesId, action.videoId),
          tools: transcriptOnly || !isCurrentVideo || state.tools == null
            ? state.tools
            : {
              ...state.tools,
              overview: {
                ...state.tools.overview,
                generated: true,
                status: "ready",
              },
              mindmap: {
                ...state.tools.mindmap,
                available: true,
                generated: false,
                status: "available",
              },
              knowledgeCards: {
                ...state.tools.knowledgeCards,
                available: true,
                generated: false,
                status: "available",
              },
            },
          generatingVideoKey: null,
          generatingSeriesId: null,
          generationMode: null,
          generationProgress: null,
          generationSnapshot: null,
          generationTasksByKey: setGenerationTaskForKey(
            state.generationTasksByKey,
            createGenerationTaskRecord({
              taskKey: action.taskKey ?? buildVideoGenerationTaskKey(action.seriesId, action.videoId),
              mode: "video",
              seriesId: action.seriesId,
              videoId: action.videoId,
              snapshot: {
                status: "completed",
                stage: "completed",
                progress: 100,
                detail: transcriptOnly ? "字幕已获取" : "AI 概括已生成",
                error: null,
              },
              subscriptionActive: false,
            }),
          ),
        };
        return isCurrentVideo && !transcriptOnly ? createSummaryLoadedState(action.summary, nextState) : nextState;
      }
    case "series_generation_succeeded":
      if (isStaleSeriesRunAction(state, { ...action, mode: "series" })) {
        return state;
      }
      return {
        ...state,
        library: action.library ?? state.library,
        generatingSeriesId: null,
        generatingVideoKey: null,
        generationMode: null,
        generationProgress: null,
        generationSnapshot: null,
        generationTasksByKey: setGenerationTaskForKey(
          state.generationTasksByKey,
          createGenerationTaskRecord({
            taskKey: action.taskKey ?? buildSeriesGenerationTaskKey(action.seriesId),
            mode: "series",
            jobId: action.jobId ?? state.generationTasksByKey[buildSeriesGenerationTaskKey(action.seriesId)]?.jobId ?? null,
            seriesId: action.seriesId,
            runId: action.runId ?? null,
            snapshot: {
              status: "completed",
              stage: "completed",
              progress: 100,
              detail: "系列任务已完成",
              error: null,
            },
            subscriptionActive: false,
          }),
        ),
      };
    case "video_download_started":
      return {
        ...state,
        downloadingVideoKey: buildVideoKey(action.seriesId, action.videoId),
        videoDownloadProgress: null,
        videoDownloadError: null,
        videoDownloadErrorKey: null,
        library: updateVideoCardInLibrary(
          state.library,
          action.seriesId,
          action.videoId,
          (video) => ({
            ...video,
            status: "downloading",
          }),
        ),
        error: "",
      };
    case "video_download_progress_updated":
      return state.downloadingVideoKey !== buildVideoKey(action.seriesId, action.videoId)
        ? state
        : {
            ...state,
            videoDownloadProgress:
              action.progress == null
                ? state.videoDownloadProgress
                : Math.max(
                    state.videoDownloadProgress ?? 0,
                    Math.max(0, Math.min(100, action.progress)),
                  ),
          };
    case "video_download_completed":
      return {
        ...state,
        downloadingVideoKey: null,
        videoDownloadProgress: null,
        videoDownloadError: null,
        videoDownloadErrorKey: null,
        library: action.library ?? updateVideoCardInLibrary(
          state.library,
          action.seriesId,
          action.videoId,
          (video) => ({
            ...video,
            isLinked: false,
            is_linked: false,
            status: video.processed ? "ready" : "pending",
          }),
        ),
      };
    case "video_download_failed":
      return {
        ...state,
        downloadingVideoKey: null,
        videoDownloadProgress: null,
        videoDownloadError: action.error ?? null,
        videoDownloadErrorKey: buildVideoKey(action.seriesId, action.videoId),
        library: updateVideoCardInLibrary(
          state.library,
          action.seriesId,
          action.videoId,
          restoreLinkedDownloadStatus,
        ),
      };
    case "video_download_cancel_requested":
      return state.downloadingVideoKey !== buildVideoKey(action.seriesId, action.videoId)
        ? state
        : {
            ...state,
            videoDownloadProgress: null,
          };
    case "video_download_cancelled":
      return {
        ...state,
        downloadingVideoKey: null,
        videoDownloadProgress: null,
        videoDownloadError: null,
        videoDownloadErrorKey: null,
        library: updateVideoCardInLibrary(
          state.library,
          action.seriesId,
          action.videoId,
          restoreLinkedDownloadStatus,
        ),
      };
    case "mindmap_generation_started":
      return {
        ...state,
        generatingMindmapKey: action.videoKey,
        mindmapGenerationProgress: { ...createRunningSnapshot("正在准备生成思维导图"), startedAt: action.startedAt },
        error: "",
      };
    case "mindmap_generation_succeeded": {
      const mmVideoKey = buildVideoKey(action.seriesId ?? state.selectedSeriesId, action.videoId ?? state.selectedVideoId);
      const existingPipeline = state.aiSummaryPipelineByKey?.[mmVideoKey];
      return createMindmapLoadedState(action.mindmap, {
        ...state,
        ...(existingPipeline ? {
          aiSummaryPipelineByKey: {
            ...state.aiSummaryPipelineByKey,
            [mmVideoKey]: applyPipelineStageUpdate(existingPipeline, "mindmap", { status: "succeeded", progress: 100, error: null, detail: "思维导图已生成" }),
          },
        } : {}),
        tools: state.tools == null
          ? state.tools
          : {
            ...state.tools,
            mindmap: {
              ...state.tools.mindmap,
              available: true,
              generated: true,
              status: "ready",
            },
          },
        generatingMindmapKey: null,
      });
    }
    case "chat_directory_loading_started":
      return { ...state, chatDirectoryByScope: { ...state.chatDirectoryByScope,
        [action.scopeKey]: { ...state.chatDirectoryByScope?.[action.scopeKey], loading: true, error: "", requestId: action.requestId } } };
    case "chat_directory_loaded": {
      const directory = state.chatDirectoryByScope?.[action.scopeKey];
      if (action.requestId != null && directory?.requestId !== action.requestId) return state;
      let nextLists = mergeChatSessionDirectory(state.chatSessionListsByScope, action.scopeKey, action.sessions,
        state.chatRemovedSessionIdsByScope?.[action.scopeKey]);
      const sessions = nextLists[action.scopeKey] ?? [];
      const hasInteraction = state.chatPending || (state.chatThreads[state.chatScopeKey] ?? []).some((message) => message.role === "user");
      const canChoose = !action.preserveSelection && !hasInteraction && state.chatBaseScopeKey === action.scopeKey
        && state.chatScopeKey === action.requestedSessionId;
      const preferredId = sessions.some((entry) => entry.id === action.preferredSessionId) ? action.preferredSessionId
        : action.sessions.find((entry) => sessions.some((candidate) => candidate.id === entry.id))?.id;
      const sessionId = canChoose && preferredId ? preferredId : state.chatScopeKey;
      const switched = sessionId !== state.chatScopeKey;
      if (switched && nextLists[action.scopeKey]?.some((entry) => entry.id === state.chatScopeKey && entry.temporary)) {
        nextLists = removeChatSessionForScope(nextLists, action.scopeKey, state.chatScopeKey);
      }
      const nextIds = switched ? setChatSessionIdForScope(state.chatSessionIdsByScope, action.scopeKey, sessionId) : state.chatSessionIdsByScope;
      const stored = persistChatSessionIdsByScope(nextIds, nextLists, state.preferenceStorage);
      return { ...state, chatSessionIdsByScope: nextIds, chatSessionListsByScope: nextLists,
        chatDirectoryByScope: { ...state.chatDirectoryByScope, [action.scopeKey]: {
          ...directory, loaded: true, loading: false, error: stored === false ? "会话已从服务读取，但浏览器索引未能缓存；历史仍保存在服务中。" : "" } },
        ...(switched ? { chatScopeKey: sessionId, chatMessages: getChatMessagesForScope(state.chatThreads, sessionId),
          chatRecoveryLoading: false, chatRecoveryRequestId: null,
          contextUsage: getContextUsageForScope(state.contextUsageByScope, sessionId), contextUsageLoading: false } : {}) };
    }
    case "chat_directory_failed": {
      const directory = state.chatDirectoryByScope?.[action.scopeKey];
      if (action.requestId != null && directory?.requestId !== action.requestId) return state;
      return { ...state, chatDirectoryByScope: { ...state.chatDirectoryByScope,
        [action.scopeKey]: { ...directory, loading: false, error: action.message } } };
    }
    case "chat_request_failed":
      return { ...state, chatPending: state.chatScopeKey === action.chatScopeKey ? false : state.chatPending,
        chatErrorByScope: { ...state.chatErrorByScope, [action.chatScopeKey]: action.message } };
    case "chat_usage_failed":
      return { ...state, contextUsageLoading: state.chatScopeKey === action.chatScopeKey ? false : state.contextUsageLoading,
        chatErrorByScope: { ...state.chatErrorByScope, [action.chatScopeKey]: action.message } };
    case "chat_pending_cleared":
      return {
        ...state,
        chatPending: action.chatScopeKey == null || action.chatScopeKey === state.chatScopeKey ? false : state.chatPending,
      };
    case "chat_recovery_started":
      if (action.chatScopeKey != null && action.chatScopeKey !== state.chatScopeKey) return state;
      return {
        ...state,
        chatRecoveryLoading: true,
        chatRecoveryRequestId: action.requestId ?? null,
        chatRecoveryErrorByScope: { ...state.chatRecoveryErrorByScope, [state.chatScopeKey]: "" },
      };
    case "chat_recovery_failed":
      if (action.chatScopeKey !== state.chatScopeKey || action.requestId !== state.chatRecoveryRequestId) return state;
      return { ...state, chatRecoveryLoading: false, chatRecoveryRequestId: null,
        chatRecoveryErrorByScope: { ...state.chatRecoveryErrorByScope, [action.chatScopeKey]: action.message } };
    case "chat_recovery_loaded": {
      if (action.requestId != null && (action.chatScopeKey !== state.chatScopeKey || action.requestId !== state.chatRecoveryRequestId)) return state;
      if (!action.replaceExisting && (state.chatThreads[action.chatScopeKey] ?? []).some((message) => message.role === "user")) {
        return { ...state, chatRecoveryLoading: false, chatRecoveryRequestId: null,
          chatRecoveryByScope: setRecoveredChatScope(state.chatRecoveryByScope, action.chatScopeKey, true) };
      }
      const nextMessages =
        action.restored && action.messages.length ? action.messages : getChatMessagesForScope(state.chatThreads, action.chatScopeKey);
      return {
        ...state,
        chatRecoveryLoading: false,
        chatRecoveryRequestId: null,
        chatRecoveryErrorByScope: { ...state.chatRecoveryErrorByScope, [action.chatScopeKey]: "" },
        chatErrorByScope: { ...state.chatErrorByScope, [action.chatScopeKey]: "" },
        chatRecoveryByScope: setRecoveredChatScope(state.chatRecoveryByScope, action.chatScopeKey, true),
        chatThreads: action.restored && action.messages.length
          ? setChatMessagesForScope(state.chatThreads, action.chatScopeKey, action.messages)
          : state.chatThreads,
        chatMessages: state.chatScopeKey === action.chatScopeKey ? nextMessages : state.chatMessages,
      };
    }
    case "chat_session_started": {
      const chatSessionIdsByScope = setChatSessionIdForScope(
        state.chatSessionIdsByScope,
        action.chatBaseScopeKey,
        action.sessionId,
      );
      const chatSessionListsByScope = appendChatSessionForScope(
        state.chatSessionListsByScope,
        action.chatBaseScopeKey,
        action.sessionMeta,
      );
      persistChatSessionIdsByScope(chatSessionIdsByScope, chatSessionListsByScope, state.preferenceStorage);
      return {
        ...state,
        chatSessionIdsByScope,
        chatSessionListsByScope,
        chatBaseScopeKey: action.chatBaseScopeKey,
        chatScopeKey: action.sessionId,
        chatMessages: createWelcomeChatMessages(),
        chatThreads: setChatMessagesForScope(state.chatThreads, action.sessionId, createWelcomeChatMessages()),
        chatRecoveryByScope: setRecoveredChatScope(state.chatRecoveryByScope, action.sessionId, true),
        chatPending: false,
        chatRecoveryLoading: false,
        chatRecoveryRequestId: null,
        contextUsage: null,
        contextUsageLoading: false,
        error: "",
      };
    }
    case "chat_session_selected": {
      if (!getChatSessionMetaForScope(state.chatSessionListsByScope, action.chatBaseScopeKey, action.sessionId)) return state;
      const chatSessionIdsByScope = setChatSessionIdForScope(
        state.chatSessionIdsByScope,
        action.chatBaseScopeKey,
        action.sessionId,
      );
      persistChatSessionIdsByScope(chatSessionIdsByScope, state.chatSessionListsByScope, state.preferenceStorage);
      return {
        ...state,
        chatSessionIdsByScope,
        chatBaseScopeKey: action.chatBaseScopeKey,
        chatScopeKey: action.sessionId,
        chatMessages: getChatMessagesForScope(state.chatThreads, action.sessionId),
        chatPending: false,
        chatRecoveryLoading: false,
        chatRecoveryRequestId: null,
        contextUsage: getContextUsageForScope(state.contextUsageByScope, action.sessionId),
        contextUsageLoading: false,
      };
    }
    case "chat_session_removed": {
      const nextSessionListsByScope = removeChatSessionForScope(
        state.chatSessionListsByScope,
        action.chatBaseScopeKey,
        action.sessionId,
      );
      const nextChatThreads = removeScopedValue(state.chatThreads, action.sessionId);
      const nextChatRecoveryByScope = removeScopedValue(state.chatRecoveryByScope, action.sessionId);
      const nextContextUsageByScope = removeScopedValue(state.contextUsageByScope, action.sessionId);
      const remainingIds = { ...state.chatSessionIdsByScope };
      if (remainingIds[action.chatBaseScopeKey] === action.sessionId) delete remainingIds[action.chatBaseScopeKey];
      const resolvedSessions = resolveChatSessionsForScope(
        remainingIds,
        nextSessionListsByScope,
        action.chatBaseScopeKey,
      );
      persistChatSessionIdsByScope(resolvedSessions.chatSessionIdsByScope, resolvedSessions.chatSessionListsByScope, state.preferenceStorage);
      const currentRemoved = state.chatBaseScopeKey === action.chatBaseScopeKey && state.chatScopeKey === action.sessionId;
      return {
        ...state,
        chatPending: currentRemoved ? false : state.chatPending,
        chatRemovedSessionIdsByScope: { ...state.chatRemovedSessionIdsByScope, [action.chatBaseScopeKey]: [
          ...(state.chatRemovedSessionIdsByScope?.[action.chatBaseScopeKey] ?? []), action.sessionId] },
        chatRecoveryErrorByScope: removeScopedValue(state.chatRecoveryErrorByScope, action.sessionId),
        chatErrorByScope: removeScopedValue(state.chatErrorByScope, action.sessionId),
        chatSessionIdsByScope: resolvedSessions.chatSessionIdsByScope,
        chatSessionListsByScope: resolvedSessions.chatSessionListsByScope,
        chatScopeKey: currentRemoved ? resolvedSessions.activeSessionId : state.chatScopeKey,
        chatMessages: currentRemoved ? getChatMessagesForScope(nextChatThreads, resolvedSessions.activeSessionId) : state.chatMessages,
        chatThreads: nextChatThreads,
        chatRecoveryByScope: nextChatRecoveryByScope,
        contextUsageByScope: nextContextUsageByScope,
        ...(currentRemoved ? { contextUsage: getContextUsageForScope(nextContextUsageByScope, resolvedSessions.activeSessionId),
          contextUsageLoading: false, chatRecoveryLoading: false, chatRecoveryRequestId: null, error: "" } : {}),
      };
    }
    case "context_usage_loading_started":
      return {
        ...state,
        contextUsageLoading: state.chatScopeKey != null,
      };
    case "context_usage_loaded":
      return {
        ...state,
        contextUsageLoading: state.chatScopeKey === action.chatScopeKey ? false : state.contextUsageLoading,
        contextUsage:
          state.chatScopeKey === action.chatScopeKey
            ? action.usage
            : state.contextUsage,
        contextUsageByScope: setContextUsageForScope(state.contextUsageByScope, action.chatScopeKey, action.usage),
      };
    case "knowledge_memory_status_loaded":
      return {
        ...state,
        knowledgeMemorySnapshot: action.snapshot,
      };
    case "series_mindmap_loading_started":
      if (!matchesMindmapRead(state, action, true)) return state;
      return { ...state, seriesMindmapLoading: true, seriesMindmapError: "", seriesMindmapReadRequestId: action.requestId ?? null };

    case "series_mindmap_loaded":
      if (!matchesMindmapRead(state, action, true)) return state;
      return {
        ...state,
        seriesMindmap: action.mindmap,
        seriesMindmapLoading: false,
        seriesMindmapError: "",
        seriesMindmapReadRequestId: null,
        seriesSelectedNodeId: action.mindmap?.children?.[0]?.id ?? action.mindmap?.id ?? null,
      };

    case "series_mindmap_load_failed":
      if (!matchesMindmapRead(state, action, true)) return state;
      return { ...state, seriesMindmapLoading: false, seriesMindmapError: action.message, seriesMindmapReadRequestId: null };

    case "series_mindmap_retry_requested":
      if (state.selectedContextType !== "series" || !state.selectedSeriesId || state.seriesMindmapLoading) return state;
      return { ...state, seriesMindmapReadRevision: (state.seriesMindmapReadRevision ?? 0) + 1 };

    case "series_mindmap_cleared":
      return {
        ...state,
        seriesMindmap: null,
        seriesMindmapLoading: false,
        seriesMindmapError: "",
        seriesMindmapReadRequestId: null,
        seriesSelectedNodeId: null,
      };

    case "series_mindmap_generation_started":
      return {
        ...state,
        generatingSeriesMindmap: true,
        mindmapGenerationProgress: { ...createRunningSnapshot("正在准备生成系列思维导图"), startedAt: action.startedAt },
        error: "",
      };

    case "series_mindmap_generation_succeeded":
      return {
        ...state,
        seriesMindmap: action.mindmap,
        seriesMindmapError: "",
        seriesMindmapReadRequestId: null,
        seriesMindmapLoading: false,
        generatingSeriesMindmap: false,
        seriesSelectedNodeId: action.mindmap?.children?.[0]?.id ?? action.mindmap?.id ?? null,
      };
    case "mindmap_generation_progress_updated":
      return {
        ...state,
        mindmapGenerationProgress: {
          ...action.snapshot,
          startedAt: action.snapshot.startedAt ?? state.mindmapGenerationProgress?.startedAt,
        },
      };

    case "mindmap_generation_progress_cleared":
      return { ...state, mindmapGenerationProgress: null };
    default:
      return state;
  }
}
