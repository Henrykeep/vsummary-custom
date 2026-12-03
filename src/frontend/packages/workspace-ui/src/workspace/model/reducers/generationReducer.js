import {
  buildSeriesGenerationTaskKey,
  buildVideoGenerationTaskKey,
  createGenerationTaskRecord,
  createSummaryLoadedState,
  isGenerationSnapshotActive,
  markVideoAsReady,
  setGenerationTaskForKey,
} from "../workspaceState";
import { buildVideoKey, updateVideoCardInLibrary } from "../workspaceControllerUtils";
import { createRunningSnapshot, normalizeProgressPercent } from "./reducerShared";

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
  return {
    ...action,
    progress,
    snapshot: {
      ...incoming,
      progress,
      startedAt: incoming?.startedAt ?? previous?.startedAt,
    },
  };
}

export function reduceGenerationAction(state, action) {
  switch (action.type) {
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
    case "series_generation_queue_finished": {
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
    case "generation_progress_updated": {
      const reconciled = reconcileDurableProgress(state, action);
      if (!reconciled) return state;
      const boundedProgress = normalizeProgressPercent(reconciled.progress);
      const isCurrentSelection = matchesCurrentGenerationSelection(state, reconciled);
      const isTerminal = isTerminalGenerationStatus(reconciled.snapshot?.status);
      if (isStaleSeriesRunAction(state, reconciled)) {
        return state;
      }
      const nextState = {
        ...state,
        generatingVideoKey:
          isCurrentSelection && isTerminal && reconciled.mode === "video"
            ? null
            : state.generatingVideoKey,
        generatingSeriesId:
          isCurrentSelection && isTerminal && reconciled.mode === "series"
            ? null
            : state.generatingSeriesId,
        generationMode:
          isCurrentSelection && isTerminal
            ? null
            : state.generationMode,
        generationProgress:
          isCurrentSelection && isTerminal ? null : boundedProgress,
        generationSnapshot:
          isCurrentSelection && isTerminal ? null : reconciled.snapshot,
        generationTasksByKey: setGenerationTaskForKey(
          state.generationTasksByKey,
          createGenerationTaskRecord({
            taskKey: reconciled.taskKey,
            mode: reconciled.mode,
            seriesId: reconciled.seriesId,
            videoId: reconciled.videoId ?? null,
            runId: reconciled.runId ?? null,
            jobId: reconciled.jobId ?? null,
            snapshot: reconciled.snapshot,
            subscriptionActive: reconciled.subscriptionActive ?? false,
          }),
        ),
      };
      if (reconciled.mode !== "series" || !matchesSeriesQueueRun(state.seriesGenerationQueue, reconciled)) {
        return nextState;
      }
      const queue = applySeriesSnapshotToQueue(state.seriesGenerationQueue, reconciled.snapshot);
      const currentVideoId = queue.focusVideo?.videoId ?? queue.currentVideoId;
      const currentVideoTitle = queue.focusVideo?.videoTitle ?? queue.currentVideoTitle;
      return {
        ...nextState,
        seriesGenerationQueue: {
          ...queue,
          status: resolveSeriesQueueStatus(reconciled.snapshot?.status, state.seriesGenerationQueue.status),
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
    case "generation_status_loaded": {
      const reconciled = reconcileDurableProgress(state, action);
      if (!reconciled) return state;
      const existing = state.generationTasksByKey?.[reconciled.taskKey];
      if (existing?.snapshot?.status === "failed" && reconciled.snapshot?.status === "idle") {
        return state;
      }
      if (isGenerationSnapshotActive(existing?.snapshot) && reconciled.snapshot?.status === "idle" && !reconciled.jobId) {
        return state;
      }
      const isTerminal = isTerminalGenerationStatus(reconciled.snapshot?.status);
      const isCurrentSelection = matchesCurrentGenerationSelection(state, reconciled);
      if (isStaleSeriesRunAction(state, reconciled)) {
        return state;
      }
      const queueMatches = matchesSeriesQueueRun(state.seriesGenerationQueue, reconciled);
      const restoredTotal = readSnapshotCount(reconciled.snapshot, "total");
      const restoredActiveJobs = readSnapshotJobs(reconciled.snapshot);
      const shouldRestoreQueue =
        reconciled.mode === "series" &&
        state.seriesGenerationQueue == null &&
        isGenerationSnapshotActive(reconciled.snapshot) &&
        ((restoredTotal ?? 0) > 1 || (restoredActiveJobs?.length ?? 0) > 1);
      let seriesGenerationQueue = state.seriesGenerationQueue;
      if (reconciled.mode === "series" && (queueMatches || shouldRestoreQueue)) {
        const baseQueue = queueMatches
          ? state.seriesGenerationQueue
          : createRestoredSeriesQueue(reconciled, reconciled.snapshot);
        const queue = applySeriesSnapshotToQueue(baseQueue, reconciled.snapshot);
        const currentVideoId = queue.focusVideo?.videoId ?? queue.currentVideoId;
        const currentVideoTitle = queue.focusVideo?.videoTitle ?? queue.currentVideoTitle;
        seriesGenerationQueue = {
          ...queue,
          status: queueMatches
            ? resolveSeriesQueueStatus(reconciled.snapshot?.status, queue.status)
            : resolveRestoredSeriesQueueStatus(reconciled.snapshot?.status),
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
          isTerminal && isCurrentSelection && reconciled.mode === "video"
            ? null
            : state.generatingVideoKey,
        generatingSeriesId:
          isTerminal && isCurrentSelection && reconciled.mode === "series"
            ? null
            : state.generatingSeriesId,
        generationMode:
          isTerminal && isCurrentSelection ? null : state.generationMode,
        generationProgress:
          isTerminal && isCurrentSelection
            ? null
            : isCurrentSelection && isGenerationSnapshotActive(reconciled.snapshot)
              ? normalizeProgressPercent(reconciled.snapshot?.progress)
              : state.generationProgress,
        generationSnapshot:
          isTerminal && isCurrentSelection ? null : state.generationSnapshot,
        seriesGenerationQueue,
        generationTasksByKey: setGenerationTaskForKey(
          state.generationTasksByKey,
          createGenerationTaskRecord({
            taskKey: reconciled.taskKey,
            mode: reconciled.mode,
            seriesId: reconciled.seriesId,
            videoId: reconciled.videoId ?? null,
            runId: reconciled.runId ?? null,
            jobId: reconciled.jobId ?? existing?.jobId ?? null,
            snapshot: reconciled.snapshot,
            subscriptionActive: Boolean(reconciled.subscriptionActive),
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
    case "generation_succeeded": {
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
    default:
      return null;
  }
}
