import { useEffect, useRef } from "react";
import { createVisiblePoller } from "../../shared/lib/visiblePoller";
import { buildAgentChatContextPayload } from "./workspaceChatRuntime";
import { BACKEND_HEALTH_RETRY_DELAY_MS } from "./workspaceControllerConstants";
import { loadSeriesOverview } from "./seriesOverviewLoader";
import { useAiSummaryJob } from "./useAiSummaryJob";
import { normalizeAiSummaryCheckpoint } from "./aiSummaryPipeline";
import { useKnowledgeCardsJob } from "./useKnowledgeCardsJob";
import { buildVideoKey } from "./workspaceControllerUtils";
import { getVideoContentReadScope, readVideoContent } from "./videoContentReads";
import {
  buildSeriesGenerationTaskKey,
  buildVideoGenerationTaskKey,
  findVideoById,
  getGenerationTaskForSelection,
  hasRecoveredChatScope,
  isGenerationSnapshotActive,
} from "./workspaceState";
export function createWorkspaceDataEffects(api){
const {checkBackendHealth,loadAgentContextUsage,loadAgentMemoryStatus,loadAgentSessionRecovery,loadSeriesGenerationStatus,loadSeriesMindmap,loadVideoKnowledgeCards,loadVideoGenerationStatus,loadVideoMindmap,loadVideoNotes,loadVideoSummary,loadWorkspaceLibrary,subscribeSeriesGenerationProgress,subscribeDurableJobProgress}=api;
const generationSubscriptions = new Map();

function clearGenerationSubscription(taskKey) {
  const unsubscribe = generationSubscriptions.get(taskKey);
  if (typeof unsubscribe === "function") {
    unsubscribe();
  }
  generationSubscriptions.delete(taskKey);
}

function ensureVideoGenerationSubscription({ seriesId, videoId, jobId, dispatch, getReadScope }) {
  const taskKey = buildVideoGenerationTaskKey(seriesId, videoId);
  const subscriptionKey = `${taskKey}:${jobId}`;
  if (!taskKey || !jobId || generationSubscriptions.has(subscriptionKey)) {
    return;
  }
  for (const key of generationSubscriptions.keys()) {
    if (key.startsWith(`${taskKey}:`)) clearGenerationSubscription(key);
  }
  const subscribedReadScope = getReadScope();
  const unsubscribe = subscribeDurableJobProgress(jobId, (snapshot) => {
    dispatch({
      type: "generation_progress_updated",
      taskKey,
      mode: "video",
      seriesId,
      videoId,
      jobId,
      progress: snapshot.progress,
      snapshot,
      subscriptionActive: isGenerationSnapshotActive(snapshot),
    });
    if (snapshot.status === "completed" || snapshot.status === "failed" || snapshot.status === "cancelled") {
      clearGenerationSubscription(subscriptionKey);
    }
    if (snapshot.status === "completed") {
      void readVideoContent({ api, dispatch, ...getReadScope(), generationJobId: jobId,
        seriesGenerationJobId: subscribedReadScope.seriesGenerationJobId, generationCompleted: true });
    }
    if (snapshot.status === "failed" && snapshot.error) {
      dispatch({ type: "load_failed", message: snapshot.error });
    }
  });
  generationSubscriptions.set(subscriptionKey, unsubscribe);
}

function ensureSeriesGenerationSubscription({ seriesId, runId, jobId, dispatch }) {
  const taskKey = buildSeriesGenerationTaskKey(seriesId);
  const subscriptionKey = `${taskKey}:${jobId}`;
  if (!taskKey || !jobId || generationSubscriptions.has(subscriptionKey)) {
    return;
  }
  const unsubscribe = subscribeSeriesGenerationProgress(seriesId, jobId, (snapshot) => {
    dispatch({
      type: "generation_progress_updated",
      taskKey,
      mode: "series",
      seriesId,
      runId,
      jobId,
      videoId: null,
      progress: snapshot.progress,
      snapshot,
      subscriptionActive: isGenerationSnapshotActive(snapshot),
    });
    if (snapshot.status === "completed" || snapshot.status === "failed" || snapshot.status === "cancelled") {
      clearGenerationSubscription(subscriptionKey);
    }
    if (snapshot.status === "completed") {
      loadWorkspaceLibrary()
        .then((library) => {
          dispatch({
            type: "series_generation_succeeded",
            taskKey,
            seriesId,
            runId,
            jobId,
            library,
          });
          dispatch({
            type: "series_generation_queue_finished",
            seriesId,
            runId,
            status: "completed",
            detail: snapshot.detail ?? undefined,
          });
        })
        .catch((error) => dispatch({ type: "load_failed", message: error.message }));
    }
    if (snapshot.status === "failed" || snapshot.status === "cancelled") {
      dispatch({
        type: "series_generation_queue_finished",
        seriesId,
        runId,
        status: snapshot.status,
        detail: snapshot.detail ?? undefined,
      });
    }
    if (snapshot.status === "failed" && snapshot.error) {
      dispatch({ type: "load_failed", message: snapshot.error });
    }
  });
  generationSubscriptions.set(subscriptionKey, unsubscribe);
}

function useWorkspaceDataEffects(state, dispatch) {
  const latestState = useRef(state);
  latestState.current = state;
  const selectedVideo = findVideoById(state.library, state.selectedSeriesId, state.selectedVideoId);
  const contentReadScope = getVideoContentReadScope(state, state.selectedSeriesId, state.selectedVideoId);
  const completedSeriesContentJob = state.generationTasksByKey[buildSeriesGenerationTaskKey(state.selectedSeriesId)]?.snapshot?.status === "completed"
    ? state.generationTasksByKey[buildSeriesGenerationTaskKey(state.selectedSeriesId)]?.jobId : null;
  const mindmapReadSequence = useRef(0);
  const knowledgeCardsReadSequence = useRef(0);
  const selectedCardsTask = state.selectedContextType === "video"
    ? state.knowledgeCardsTasksByKey?.[buildVideoKey(state.selectedSeriesId, state.selectedVideoId)] : null;
  useKnowledgeCardsJob({ api, dispatch, job: selectedCardsTask?.jobId
    && (isGenerationSnapshotActive(selectedCardsTask.snapshot) || selectedCardsTask.resultPending || selectedCardsTask.syncPaused)
    ? selectedCardsTask : null });
  const aiSummaryOperation = state.aiSummaryJobsByKey?.[buildVideoKey(state.selectedSeriesId, state.selectedVideoId)];
  useAiSummaryJob({ api, dispatch, contentReadScope, job: state.selectedContextType === "video"
    ? state.aiSummaryJobsByKey?.[buildVideoKey(state.selectedSeriesId, state.selectedVideoId)] : null });
  const seriesOverviewVideoIds = JSON.stringify(
    state.library?.series?.find((series) => series.id === state.selectedSeriesId)?.videos?.filter((video) => video.processed).map((video) => video.id) ?? [],
  );
  const completedContentJobs = [
    state.generationTasksByKey[buildVideoGenerationTaskKey(state.selectedSeriesId, state.selectedVideoId)],
    state.generationTasksByKey[buildSeriesGenerationTaskKey(state.selectedSeriesId)],
  ].filter((task) => task?.snapshot?.status === "completed").map((task) => task.jobId).join("|");
  const recoveryTask = getGenerationTaskForSelection(state);
  const shouldRecoverGenerationProgress = Boolean(
    recoveryTask?.snapshot?.connectionLost &&
    isGenerationSnapshotActive(recoveryTask.snapshot),
  );
  useEffect(() => () => {
    for (const taskKey of generationSubscriptions.keys()) {
      clearGenerationSubscription(taskKey);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    let timeoutId = null;

    const pollBackendHealth = async () => {
      try {
        await checkBackendHealth();
        if (!cancelled) {
          dispatch({ type: "backend_health_ready" });
        }
      } catch {
        if (cancelled) {
          return;
        }
        timeoutId = window.setTimeout(pollBackendHealth, BACKEND_HEALTH_RETRY_DELAY_MS);
      }
    };

    pollBackendHealth();

    return () => {
      cancelled = true;
      if (timeoutId != null) {
        window.clearTimeout(timeoutId);
      }
    };
  }, [dispatch]);

  useEffect(() => {
    if (!state.backendReady) {
      return;
    }

    let cancelled = false;

    loadWorkspaceLibrary()
      .then((library) => {
        if (!cancelled) {
          dispatch({ type: "workspace_loaded", library });
        }
      })
      .catch((error) => {
        if (!cancelled) {
          dispatch({
            type: "load_failed",
            message: error instanceof Error ? error.message : "加载失败",
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [dispatch, state.backendReady]);



  useEffect(() => {
    if (!state.backendReady) {
      return;
    }

    const poller = createVisiblePoller({
      read: () => loadAgentMemoryStatus(state.selectedSeriesId),
      onResult(snapshot) {
        dispatch({ type: "knowledge_memory_status_loaded", snapshot });
      },
      isActive: snapshot => ["queued", "running", "retrying", "cancelling"].includes(snapshot.status),
      onError(error) {
          dispatch({ type: "knowledge_memory_status_loaded", snapshot: {
            status: "failed", indexState: "unknown", videoStates: {},
            error: error instanceof Error ? error.message : "无法检查检索索引状态，请确认服务连接。",
          } });
      },
    });
    return () => poller.stop();
  }, [dispatch, state.backendReady, state.selectedSeriesId]);









  useEffect(() => {
    if (typeof document === "undefined") {
      return;
    }
    const root = document.documentElement;
    if (!root.dataset.uiStyle) {
      try {
        const storedStyle = window.localStorage?.getItem("vsummary:ui-style");
        root.dataset.uiStyle = storedStyle === "ios" || storedStyle === "openai" || storedStyle === "studio" || storedStyle === "claude" ? storedStyle : "claude";
      } catch {
        root.dataset.uiStyle = "claude";
      }
    }
    const shouldAnimate = root.dataset.workspaceThemeReady === "true";
    if (shouldAnimate) {
      root.classList.add("theme-transitioning");
    }
    // "system" follows the OS setting and keeps following it while the page is open.
    const systemDark = typeof window.matchMedia === "function" ? window.matchMedia("(prefers-color-scheme: dark)") : null;
    const applyTheme = () => root.classList.toggle("dark", state.ui.theme === "dark" || (state.ui.theme === "system" && Boolean(systemDark?.matches)));
    applyTheme();
    root.dataset.workspaceThemeReady = "true";
    if (state.ui.theme === "system") systemDark?.addEventListener("change", applyTheme);
    const timeoutId = shouldAnimate ? window.setTimeout(() => {
      root.classList.remove("theme-transitioning");
    }, 560) : null;
    return () => {
      systemDark?.removeEventListener("change", applyTheme);
      if (timeoutId !== null) {
        window.clearTimeout(timeoutId);
        root.classList.remove("theme-transitioning");
      }
    };
  }, [state.ui.theme]);

  useEffect(() => {
    if (!state.backendReady) {
      return;
    }
    if (state.selectedContextType === "video" && state.selectedSeriesId && state.selectedVideoId) {
      let cancelled = false;
      loadVideoGenerationStatus(state.selectedSeriesId, state.selectedVideoId)
        .then(({ snapshot, jobId }) => {
          if (cancelled) {
            return;
          }
          dispatch({
            type: "generation_status_loaded",
            taskKey: buildVideoGenerationTaskKey(state.selectedSeriesId, state.selectedVideoId),
            mode: "video",
            seriesId: state.selectedSeriesId,
            videoId: state.selectedVideoId,
            jobId,
            snapshot,
            subscriptionActive: isGenerationSnapshotActive(snapshot),
          });
        })
        .catch(() => {});

      if (typeof api.loadVideoAiSummaryCheckpoint === "function") {
        const seriesId = state.selectedSeriesId;
        const videoId = state.selectedVideoId;
        const videoKey = buildVideoKey(seriesId, videoId);
        api.loadVideoAiSummaryCheckpoint(seriesId, videoId)
          .then((raw) => {
            if (cancelled) return;
            const checkpoint = normalizeAiSummaryCheckpoint(raw);
            if (!checkpoint) return;
            if (checkpoint.hasActiveJob && checkpoint.activeJobId) {
              if (!latestState.current.aiSummaryJobsByKey?.[videoKey]?.jobId) {
                dispatch({
                  type: "ai_summary_job_registered",
                  videoKey,
                  seriesId,
                  videoId,
                  jobId: checkpoint.activeJobId,
                  template: checkpoint.template,
                });
              }
              if (checkpoint.pipeline) {
                dispatch({ type: "ai_summary_pipeline_updated", videoKey, pipeline: checkpoint.pipeline });
              }
            } else {
              dispatch({ type: "ai_summary_checkpoint_loaded", videoKey, checkpoint: checkpoint.resumable ? checkpoint : null });
            }
          })
          .catch(() => {});
      }

      return () => {
        cancelled = true;
      };
    }

    if (state.selectedContextType === "series" && state.selectedSeriesId) {
      let cancelled = false;
      loadSeriesGenerationStatus(state.selectedSeriesId)
        .then(({ snapshot, jobId }) => {
          if (cancelled) {
            return;
          }
          dispatch({
            type: "generation_status_loaded",
            taskKey: buildSeriesGenerationTaskKey(state.selectedSeriesId),
            mode: "series",
            jobId,
            seriesId: state.selectedSeriesId,
            runId: state.seriesGenerationQueue?.seriesId === state.selectedSeriesId
              ? state.seriesGenerationQueue.runId
              : null,
            videoId: null,
            snapshot,
            subscriptionActive: isGenerationSnapshotActive(snapshot),
          });
        })
        .catch(() => {});

      return () => {
        cancelled = true;
      };
    }
  }, [
    dispatch,
    state.backendReady,
    state.library,
    state.selectedContextType,
    state.selectedSeriesId,
    state.selectedVideoId,
  ]);

  useEffect(() => {
    const currentTask = getGenerationTaskForSelection(state);
    if (!currentTask) {
      return;
    }

    if (currentTask.mode === "video" && currentTask.seriesId && currentTask.videoId) {
      if (isGenerationSnapshotActive(currentTask.snapshot)) {
        ensureVideoGenerationSubscription({
          seriesId: currentTask.seriesId,
          videoId: currentTask.videoId,
          jobId: currentTask.jobId,
          dispatch,
          getReadScope: () => getVideoContentReadScope(latestState.current, currentTask.seriesId, currentTask.videoId),
        });
      } else {
        clearGenerationSubscription(`${currentTask.taskKey}:${currentTask.jobId}`);
      }
      return;
    }

    if (currentTask.mode === "series" && currentTask.seriesId) {
      if (isGenerationSnapshotActive(currentTask.snapshot)) {
        ensureSeriesGenerationSubscription({
          seriesId: currentTask.seriesId,
          jobId: currentTask.jobId,
          runId: state.seriesGenerationQueue?.seriesId === currentTask.seriesId
            ? state.seriesGenerationQueue.runId
            : null,
          dispatch,
        });
      } else {
        clearGenerationSubscription(`${currentTask.taskKey}:${currentTask.jobId}`);
      }
    }
  }, [dispatch, state]);

  useEffect(() => {
    if (!shouldRecoverGenerationProgress || !recoveryTask?.taskKey) {
      return undefined;
    }

    let cancelled = false;
    let timeoutId = null;
    const mode = recoveryTask.mode;
    const seriesId = recoveryTask.seriesId;
    const videoId = recoveryTask.videoId;
    const runId = recoveryTask.runId;
    const fallbackJobId = recoveryTask.jobId;
    const recoveredSeriesGenerationJobId = contentReadScope.seriesGenerationJobId;

    const pollGenerationStatus = async () => {
      try {
        const payload = mode === "video"
          ? await loadVideoGenerationStatus(seriesId, videoId)
          : await loadSeriesGenerationStatus(seriesId);
        if (cancelled) {
          return;
        }
        const isActive = isGenerationSnapshotActive(payload.snapshot);
        dispatch({
          type: "generation_status_loaded",
          taskKey: recoveryTask.taskKey,
          mode,
          seriesId,
          videoId: videoId ?? null,
          runId: runId ?? null,
          jobId: payload.jobId ?? fallbackJobId,
          snapshot: isActive
            ? {
                ...payload.snapshot,
                connectionLost: true,
                stage: "reconnecting",
                detail: "进度连接已中断，正在通过状态接口同步...",
              }
            : payload.snapshot,
          subscriptionActive: isActive,
        });
        if (isActive) {
          timeoutId = window.setTimeout(pollGenerationStatus, 1500);
          return;
        }
        if (payload.snapshot?.status === "completed") {
          if (mode === "video" && seriesId && videoId) {
            void readVideoContent({ api, dispatch, ...getVideoContentReadScope(latestState.current, seriesId, videoId),
              generationJobId: payload.jobId ?? fallbackJobId, seriesGenerationJobId: recoveredSeriesGenerationJobId,
              generationCompleted: true });
          } else if (mode === "series") {
            loadWorkspaceLibrary()
              .then((library) => {
                dispatch({
                  type: "series_generation_succeeded",
                  taskKey: recoveryTask.taskKey,
                  seriesId,
                  runId: runId ?? null,
                  jobId: payload.jobId ?? fallbackJobId,
                  library,
                });
                dispatch({
                  type: "series_generation_queue_finished",
                  seriesId,
                  runId: runId ?? null,
                  status: "completed",
                  detail: payload.snapshot.detail ?? undefined,
                });
              })
              .catch(() => {});
          }
        }
        if (mode === "series" && ["failed", "cancelled"].includes(payload.snapshot?.status)) {
          dispatch({
            type: "series_generation_queue_finished",
            seriesId,
            runId: runId ?? null,
            status: payload.snapshot.status,
            detail: payload.snapshot.detail ?? undefined,
          });
        }
      } catch {
        if (!cancelled) {
          timeoutId = window.setTimeout(pollGenerationStatus, 3000);
        }
      }
    };

    pollGenerationStatus();
    return () => {
      cancelled = true;
      if (timeoutId != null) {
        window.clearTimeout(timeoutId);
      }
    };
  }, [
    dispatch,
    recoveryTask?.jobId,
    recoveryTask?.mode,
    recoveryTask?.runId,
    recoveryTask?.seriesId,
    recoveryTask?.taskKey,
    recoveryTask?.videoId,
    shouldRecoverGenerationProgress,
  ]);

  useEffect(() => {
    if (state.chatRecoveryManaged) return;
    if (!state.library || !state.chatScopeKey || !state.chatBaseScopeKey) {
      return;
    }
    const sessionId = state.chatScopeKey;
    if (hasRecoveredChatScope(state.chatRecoveryByScope, sessionId)) {
      return;
    }
    const context = buildAgentChatContextPayload(
      state.library,
      state.selectedContextType,
      state.selectedSeriesId,
      state.selectedVideoId,
    );

    let cancelled = false;
    dispatch({ type: "chat_recovery_started" });
    loadAgentSessionRecovery(sessionId, context)
      .then((recovery) => {
        if (!cancelled) {
          dispatch({
            type: "chat_recovery_loaded",
            chatScopeKey: sessionId,
            restored: recovery.restored,
            messages: recovery.messages,
          });
        }
      })
      .catch((error) => {
        if (!cancelled) {
          dispatch({
            type: "load_failed",
            message: error instanceof Error ? error.message : "会话恢复失败",
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    dispatch,
    state.library,
    state.chatScopeKey,
    state.chatBaseScopeKey,
    state.selectedContextType,
    state.selectedSeriesId,
    state.selectedVideoId,
    state.chatRecoveryByScope,
    state.chatRecoveryManaged,
  ]);

  useEffect(() => {
    if (!state.library || !state.chatScopeKey || !state.chatBaseScopeKey) {
      return;
    }
    const sessionId = state.chatScopeKey;
    const context = buildAgentChatContextPayload(
      state.library,
      state.selectedContextType,
      state.selectedSeriesId,
      state.selectedVideoId,
    );

    let cancelled = false;
    dispatch({ type: "context_usage_loading_started" });
    loadAgentContextUsage(sessionId, context)
      .then((usage) => {
        if (!cancelled) {
          dispatch({
            type: "context_usage_loaded",
            chatScopeKey: sessionId,
            currentScopeKey: state.chatScopeKey,
            usage,
          });
        }
      })
      .catch((error) => {
        if (!cancelled) {
          dispatch({
            type: "chat_usage_failed",
            chatScopeKey: sessionId,
            message: error instanceof Error ? error.message : "上下文预算加载失败",
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [
    dispatch,
    state.library,
    state.chatScopeKey,
    state.chatBaseScopeKey,
    state.selectedContextType,
    state.selectedSeriesId,
    state.selectedVideoId,
  ]);

  useEffect(() => {
    if (!selectedVideo || state.selectedContextType !== "video") {
      dispatch({ type: "tools_loaded", tools: null });
      dispatch({ type: "summary_cleared" });
      dispatch({ type: "ai_summary_cleared" });
      return;
    }
    let cancelled = false;
    void readVideoContent({ api, dispatch, ...contentReadScope, parts: ["tools", "summary", "aiSummary"], isCancelled: () => cancelled });
    return () => { cancelled = true; };
  }, [dispatch, Boolean(selectedVideo), selectedVideo?.processed, state.selectedSeriesId, state.selectedVideoId, state.selectedContextType,
    contentReadScope.selectionId, contentReadScope.generationJobId, contentReadScope.seriesGenerationJobId, completedSeriesContentJob,
    aiSummaryOperation?.jobId, aiSummaryOperation?.requestId]);

  useEffect(() => {
    const selectedVideo = findVideoById(state.library, state.selectedSeriesId, state.selectedVideoId);
    if (
      !selectedVideo ||
      state.selectedContextType !== "video" ||
      !state.tools?.mindmap.generated
    ) {
      dispatch({ type: "mindmap_cleared" });
      return;
    }

    let cancelled = false;
    const seriesId = state.selectedSeriesId;
    const videoId = state.selectedVideoId;
    const requestId = ++mindmapReadSequence.current;
    dispatch({ type: "mindmap_loading_started", seriesId, videoId, requestId });
    loadVideoMindmap(seriesId, videoId)
      .then((mindmap) => {
        if (!cancelled) {
          dispatch({ type: "mindmap_loaded", mindmap, seriesId, videoId, requestId });
        }
      })
      .catch((error) => {
        if (!cancelled) {
          dispatch({
            type: "mindmap_load_failed",
            seriesId, videoId, requestId,
            message: error instanceof Error ? error.message : "读取思维导图失败",
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [dispatch, state.library, state.selectedSeriesId, state.selectedVideoId, state.selectedContextType, state.tools?.mindmap.generated, state.mindmapReadRevision]);

  useEffect(() => {
    if (state.selectedContextType !== "series" || !state.selectedSeriesId) {
      dispatch({ type: "series_mindmap_cleared" });
      return;
    }

    let cancelled = false;
    const seriesId = state.selectedSeriesId;
    const requestId = ++mindmapReadSequence.current;
    dispatch({ type: "series_mindmap_loading_started", seriesId, requestId });
    loadSeriesMindmap(seriesId)
      .then((mindmap) => {
        if (!cancelled) dispatch({ type: "series_mindmap_loaded", mindmap, seriesId, requestId });
      })
      .catch((error) => {
        if (!cancelled) dispatch({ type: "series_mindmap_load_failed", seriesId, requestId, message: error instanceof Error ? error.message : "读取系列导图失败" });
      });

    return () => { cancelled = true; };
  }, [dispatch, state.selectedSeriesId, state.selectedContextType, state.seriesMindmapReadRevision]);

  useEffect(() => {
    if (state.selectedContextType !== "series") {
      dispatch({ type: "series_overview_cleared" });
      return;
    }

    let cancelled = false;
    const seriesId = state.selectedSeriesId;
    const videoIds = JSON.parse(seriesOverviewVideoIds);
    dispatch({ type: "series_overview_loading_started", seriesId, videoIds });
    loadSeriesOverview({
      seriesId,
      videoIds,
      loadSummary: loadVideoSummary,
      isCancelled: () => cancelled,
      onResult: (result) => dispatch({ type: "series_overview_item_loaded", seriesId, ...result }),
    }).then(() => {
      if (!cancelled) dispatch({ type: "series_overview_loading_finished", seriesId });
    });

    return () => { cancelled = true; };
  }, [dispatch, seriesOverviewVideoIds, completedContentJobs, state.selectedSeriesId, state.selectedContextType]);

  useEffect(() => {
    const selectedVideo = findVideoById(state.library, state.selectedSeriesId, state.selectedVideoId);
    if (selectedCardsTask?.pendingSubmission || selectedCardsTask?.syncPaused || selectedCardsTask?.resultPending
      || isGenerationSnapshotActive(selectedCardsTask?.snapshot)) return;
    if (
      !selectedVideo ||
      state.selectedContextType !== "video" ||
      !state.tools?.knowledgeCards.generated
    ) {
      dispatch({ type: "knowledge_cards_cleared" });
      return;
    }

    let cancelled = false;
    const seriesId = state.selectedSeriesId;
    const videoId = state.selectedVideoId;
    const requestId = ++knowledgeCardsReadSequence.current;
    const generationId = selectedCardsTask?.operationId ?? null;
    dispatch({ type: "knowledge_cards_loading_started", seriesId, videoId, requestId });
    loadVideoKnowledgeCards(seriesId, videoId)
      .then((cards) => {
        if (!cancelled) {
          dispatch({ type: "knowledge_cards_loaded", cards, seriesId, videoId, requestId, generationId });
        }
      })
      .catch((error) => {
        if (!cancelled) {
          dispatch({
            type: "knowledge_cards_load_failed",
            seriesId, videoId, requestId,
            message: error instanceof Error ? error.message : "知识卡片加载失败",
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [dispatch, state.library, state.selectedSeriesId, state.selectedVideoId, state.selectedContextType, state.tools?.knowledgeCards.generated,
    state.knowledgeCardsReadRevision, selectedCardsTask?.operationId, selectedCardsTask?.pendingSubmission, selectedCardsTask?.syncPaused, selectedCardsTask?.resultPending,
    selectedCardsTask?.snapshot?.status]);

  useEffect(() => {
    if (
      state.selectedContextType !== "video" ||
      !state.selectedSeriesId ||
      !state.selectedVideoId ||
      state.tools?.aiSummary?.status !== "running"
    ) {
      return undefined;
    }
    let cancelled = false;
    const refresh = () => {
      void readVideoContent({ api, dispatch, ...contentReadScope, parts: ["tools"], isCancelled: () => cancelled });
    };
    const intervalId = window.setInterval(refresh, 2500);
    return () => {
      cancelled = true;
      window.clearInterval(intervalId);
    };
  }, [dispatch, state.selectedContextType, state.selectedSeriesId, state.selectedVideoId, state.tools?.aiSummary?.status,
    contentReadScope.selectionId, contentReadScope.generationJobId, contentReadScope.seriesGenerationJobId]);

  useEffect(() => {
    const selectedVideo = findVideoById(state.library, state.selectedSeriesId, state.selectedVideoId);
    if (
      !selectedVideo ||
      state.selectedContextType !== "video"
    ) {
      dispatch({ type: "notes_cleared" });
      return;
    }
    let cancelled = false;
    dispatch({ type: "notes_loading_started" });
    loadVideoNotes(state.selectedSeriesId, state.selectedVideoId)
      .then((notes) => {
        if (!cancelled) {
          dispatch({ type: "notes_loaded", notes });
        }
      })
      .catch((error) => {
        if (!cancelled) {
          dispatch({
            type: "load_failed",
            message: error instanceof Error ? error.message : "笔记加载失败",
          });
        }
      });

    return () => {
      cancelled = true;
    };
  }, [dispatch, state.library, state.selectedSeriesId, state.selectedVideoId, state.selectedContextType]);
}
return useWorkspaceDataEffects;
}
