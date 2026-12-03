import {
  buildVideoGenerationTaskKey,
  createMindmapLoadedState,
  createSummaryLoadedState,
  isGenerationSnapshotActive,
} from "../workspaceState";
import { buildVideoKey } from "../workspaceControllerUtils";
import { loadAiSummaryJobs, matchesAiSummaryOperation, persistAiSummaryJobChange } from "../aiSummaryJobs";
import { applyPipelineStageUpdate } from "../aiSummaryPipeline";
import { isCurrentVideo, knowledgeCardsForSelection, matchesKnowledgeCardsTask, updateKnowledgeCardsTask } from "../knowledgeCardsState";
import { mergeVideoContentLibrary } from "../videoContentReads";
import { createRunningSnapshot } from "./reducerShared";

function matchesMindmapRead(state, action, seriesScope = false) {
  if (action.seriesId != null && (state.selectedSeriesId !== action.seriesId
    || state.selectedContextType !== (seriesScope ? "series" : "video"))) return false;
  if (!seriesScope && action.videoId != null && state.selectedVideoId !== action.videoId) return false;
  if (action.requestId == null || action.type.endsWith("loading_started")) return true;
  return state[seriesScope ? "seriesMindmapReadRequestId" : "mindmapReadRequestId"] === action.requestId;
}

export function reduceContentAction(state, action) {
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
        || action.seriesId !== state.selectedSeriesId || action.videoId !== state.selectedVideoId)) {
    return state;
  }

  switch (action.type) {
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
      const isCurrent =
        state.selectedContextType === "video" &&
        state.selectedSeriesId === action.seriesId &&
        state.selectedVideoId === action.videoId;
      const next = {
        ...state,
        library: action.library ? mergeVideoContentLibrary(state.library, action.library, action.seriesId, action.videoId) : state.library,
        tools: isCurrent && action.tools !== undefined ? action.tools : state.tools,
        toolsLoading: isCurrent ? false : state.toolsLoading,
        summary: isCurrent && action.summary !== undefined ? action.summary : state.summary,
        summaryLoading: isCurrent ? false : state.summaryLoading,
        aiSummary: isCurrent && action.aiSummary !== undefined && !state.aiSummaryJobsByKey?.[buildVideoKey(action.seriesId, action.videoId)] ? action.aiSummary : state.aiSummary,
        aiSummaryLoading: isCurrent ? false : state.aiSummaryLoading,
      };
      return isCurrent && action.summary !== undefined ? createSummaryLoadedState(action.summary, next) : next;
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
    default:
      return null;
  }
}
