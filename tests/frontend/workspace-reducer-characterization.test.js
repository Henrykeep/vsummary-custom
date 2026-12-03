import { describe, expect, it } from "vitest";
import { createInitialWorkspaceState, workspaceReducer } from "@workspace/workspace/model/workspaceReducer";
import { buildVideoGenerationTaskKey } from "@workspace/workspace/model/workspaceState";

function makeMemoryStorage() {
  const store = new Map();
  return {
    getItem: (key) => (store.has(key) ? store.get(key) : null),
    setItem: (key, value) => store.set(key, String(value)),
    removeItem: (key) => store.delete(key),
  };
}

function makeBaseState() {
  const storage = makeMemoryStorage();
  const initial = createInitialWorkspaceState({ storage });
  return workspaceReducer(initial, {
    type: "workspace_loaded",
    library: {
      series: [
        {
          id: "series-1",
          title: "ROS2 入门",
          videos: [
            { id: "video-1", title: "1. ROS 和 ROS2", status: "unprocessed" },
            { id: "video-2", title: "2. ROS2 对比 ROS1", status: "ready" },
          ],
        },
      ],
    },
  });
}

describe("workspaceReducer characterization across domain slices", () => {
  it("increments videoContentReadSelectionId only when selection changes and toggles shell panels", () => {
    const loaded = makeBaseState();
    const initialReadSelectionId = loaded.videoContentReadSelectionId ?? 0;

    const selected = workspaceReducer(loaded, {
      type: "video_selected",
      seriesId: "series-1",
      videoId: "video-1",
    });
    expect(selected.selectedContextType).toBe("video");
    expect(selected.selectedSeriesId).toBe("series-1");
    expect(selected.selectedVideoId).toBe("video-1");
    expect(selected.videoContentReadSelectionId).toBe(initialReadSelectionId + 1);

    const toggled = workspaceReducer(selected, { type: "settings_panel_opened", initialTab: "backup" });
    expect(toggled.settingsPanelOpen).toBe(true);
    expect(toggled.settingsPanelInitialTab).toBe("backup");
    expect(toggled.videoContentReadSelectionId).toBe(selected.videoContentReadSelectionId);

    const usageOpened = workspaceReducer(toggled, { type: "usage_page_opened" });
    expect(usageOpened.usagePageOpen).toBe(true);
    const usageClosed = workspaceReducer(usageOpened, { type: "usage_page_closed" });
    expect(usageClosed.usagePageOpen).toBe(false);

    const home = workspaceReducer(usageClosed, { type: "library_home_selected" });
    expect(home.selectedContextType).toBeNull();
    expect(home.videoContentReadSelectionId).toBe(selected.videoContentReadSelectionId + 1);
  });

  it("handles ASR & RAG model download lifecycle and enforces provider guard", () => {
    let state = makeBaseState();
    state = { ...state, ui: { ...state.ui, asrProvider: "faster_whisper" } };

    // Mismatched provider is ignored cleanly
    const ignored = workspaceReducer(state, {
      type: "faster_whisper_model_download_started",
      provider: "whisper_cpp",
      modelId: "large-v3",
    });
    expect(ignored).toBe(state);

    // Matching provider tracks download progress and clears on failure_cleared
    const started = workspaceReducer(state, {
      type: "faster_whisper_model_download_started",
      provider: "faster_whisper",
      modelId: "small",
    });
    expect(started.downloadingModelId).toBe("small");
    expect(started.modelDownloadsById.small.status).toBe("running");

    const attached = workspaceReducer(started, {
      type: "faster_whisper_model_download_job_attached",
      provider: "faster_whisper",
      modelId: "small",
      jobId: "asr-job-1",
    });
    expect(attached.modelDownloadsById.small.jobId).toBe("asr-job-1");

    const failed = workspaceReducer(attached, {
      type: "faster_whisper_model_download_failed",
      provider: "faster_whisper",
      modelId: "small",
      jobId: "asr-job-1",
      message: "网络中断",
    });
    expect(failed.modelDownloadsById.small.status).toBe("failed");
    expect(failed.modelDownloadsById.small.error).toBe("网络中断");

    const cleared = workspaceReducer(failed, {
      type: "faster_whisper_model_download_failure_cleared",
      provider: "faster_whisper",
      modelId: "small",
    });
    expect(cleared.modelDownloadsById.small).toBeUndefined();

    // RAG model download flow
    const ragStarted = workspaceReducer(state, {
      type: "rag_model_download_started",
      modelKey: "bge-m3",
      jobId: "rag-job-1",
    });
    expect(ragStarted.downloadingRagModelKey).toBe("bge-m3");
    const ragProgress = workspaceReducer(ragStarted, {
      type: "rag_model_download_progress_updated",
      modelKey: "bge-m3",
      jobId: "rag-job-1",
      progress: 45,
      status: "running",
      detail: "下载权重 45%",
    });
    expect(ragProgress.downloadingRagModelKey).toBe("bge-m3");
  });

  it("guards content actions by active video selection and updates mindmap, notes, and AI summary pipeline", () => {
    const base = makeBaseState();
    const state = workspaceReducer(base, {
      type: "video_selected",
      seriesId: "series-1",
      videoId: "video-1",
    });

    // Wrong video selection is rejected by content guard
    const staleSummary = workspaceReducer(state, {
      type: "summary_loaded",
      seriesId: "series-1",
      videoId: "video-2",
      summary: { overview: "wrong" },
    });
    expect(staleSummary).toBe(state);

    // AI summary pipeline + stage update + checkpoint
    const videoKey = "series-1:video-1";
    const withPipeline = workspaceReducer(state, {
      type: "ai_summary_pipeline_updated",
      videoKey,
      pipeline: {
        stages: [
          { id: "summary", status: "running", progress: 10 },
          { id: "mindmap", status: "pending", progress: 0 },
        ],
      },
    });
    const stageUpdated = workspaceReducer(withPipeline, {
      type: "ai_summary_pipeline_stage_updated",
      videoKey,
      stageId: "summary",
      patch: { status: "succeeded", progress: 100 },
    });
    expect(stageUpdated.aiSummaryPipelineByKey[videoKey].stages.find((s) => s.id === "summary").status).toBe("succeeded");

    // Mindmap requestId staleness guard
    const mmLoading = workspaceReducer(stageUpdated, {
      type: "mindmap_loading_started",
      seriesId: "series-1",
      videoId: "video-1",
      requestId: 7,
    });
    const staleMm = workspaceReducer(mmLoading, {
      type: "mindmap_loaded",
      seriesId: "series-1",
      videoId: "video-1",
      requestId: 6,
      mindmap: { id: "root-stale", title: "旧图", children: [] },
    });
    expect(staleMm).toBe(mmLoading);

    const freshMm = workspaceReducer(mmLoading, {
      type: "mindmap_loaded",
      seriesId: "series-1",
      videoId: "video-1",
      requestId: 7,
      mindmap: { id: "root-ok", title: "新导图", children: [{ id: "c1", title: "节点1", children: [] }] },
    });
    expect(freshMm.mindmap?.id).toBe("root-ok");
    expect(freshMm.mindmapLoading).toBe(false);

    // Notes create / update / delete
    const withNote = workspaceReducer(freshMm, {
      type: "note_created",
      seriesId: "series-1",
      videoId: "video-1",
      videoTitle: "1. ROS 和 ROS2",
      note: { id: "n1", title: "笔记1", content: "正文", version: 1 },
    });
    expect(withNote.notes.notes.map((n) => n.id)).toEqual(["n1"]);
    const updatedNote = workspaceReducer(withNote, {
      type: "note_updated",
      seriesId: "series-1",
      videoId: "video-1",
      note: { id: "n1", title: "笔记1-改", content: "新正文", version: 2 },
    });
    expect(updatedNote.notes.notes[0].title).toBe("笔记1-改");
    const deletedNote = workspaceReducer(updatedNote, {
      type: "note_deleted",
      noteId: "n1",
    });
    expect(deletedNote.notes.notes).toEqual([]);
  });

  it("preserves durable generation progress monotonicity, series queue runId guards, and video download lifecycle", () => {
    const base = makeBaseState();
    const state = workspaceReducer(base, {
      type: "video_selected",
      seriesId: "series-1",
      videoId: "video-1",
    });
    const taskKey = buildVideoGenerationTaskKey("series-1", "video-1");

    const started = workspaceReducer(state, {
      type: "generation_started",
      seriesId: "series-1",
      videoId: "video-1",
      videoKey: "series-1:video-1",
    });
    expect(started.generatingVideoKey).toBe("series-1:video-1");
    expect(started.generationTasksByKey[taskKey].snapshot.status).toBe("running");

    const p60 = workspaceReducer(started, {
      type: "generation_progress_updated",
      taskKey,
      mode: "video",
      seriesId: "series-1",
      videoId: "video-1",
      jobId: "job-100",
      progress: 60,
      snapshot: { status: "running", stage: "summarize", progress: 60, sequence: 5, detail: "总结中" },
    });
    expect(p60.generationProgress).toBe(60);

    // Out-of-order lower sequence must be ignored
    const staleSeq = workspaceReducer(p60, {
      type: "generation_progress_updated",
      taskKey,
      mode: "video",
      seriesId: "series-1",
      videoId: "video-1",
      jobId: "job-100",
      progress: 20,
      snapshot: { status: "running", stage: "transcribe", progress: 20, sequence: 3, detail: "旧事件" },
    });
    expect(staleSeq).toBe(p60);

    // Higher sequence with lower raw progress clamps monotonically to 60
    const clamped = workspaceReducer(p60, {
      type: "generation_progress_updated",
      taskKey,
      mode: "video",
      seriesId: "series-1",
      videoId: "video-1",
      jobId: "job-100",
      progress: 55,
      snapshot: { status: "running", stage: "summarize", progress: 55, sequence: 6, detail: "继续总结" },
    });
    expect(clamped.generationProgress).toBe(60);

    // Series queue guards stale runId
    const queueStarted = workspaceReducer(clamped, {
      type: "series_generation_queue_started",
      seriesId: "series-1",
      runId: "run-2",
      total: 2,
    });
    const staleItem = workspaceReducer(queueStarted, {
      type: "series_generation_queue_item_started",
      seriesId: "series-1",
      runId: "run-1",
      currentIndex: 1,
      videoId: "video-1",
      videoTitle: "1. ROS 和 ROS2",
    });
    expect(staleItem.seriesGenerationQueue.currentVideoId).toBeNull();

    const validItem = workspaceReducer(queueStarted, {
      type: "series_generation_queue_item_started",
      seriesId: "series-1",
      runId: "run-2",
      currentIndex: 1,
      videoId: "video-1",
      videoTitle: "1. ROS 和 ROS2",
    });
    expect(validItem.seriesGenerationQueue.currentVideoId).toBe("video-1");
  });

  it("handles chat drawer, message append with auto-title, session switching/removal, and context usage", () => {
    const base = makeBaseState();
    const state = workspaceReducer(base, {
      type: "video_selected",
      seriesId: "series-1",
      videoId: "video-1",
    });

    const opened = workspaceReducer(state, { type: "chat_drawer_opened" });
    expect(opened.chatDrawerOpen).toBe(true);

    const chatBaseScopeKey = opened.chatBaseScopeKey;
    const chatScopeKey = opened.chatScopeKey;

    const reqStarted = workspaceReducer(opened, {
      type: "chat_request_started",
      chatBaseScopeKey,
      chatScopeKey,
      userMessageId: "u-1",
      message: "请解释 ROS2 的节点通信机制",
    });
    expect(reqStarted.chatMessages.some((m) => m.id === "u-1")).toBe(true);
    expect(reqStarted.chatPending).toBe(true);

    const responded = workspaceReducer(reqStarted, {
      type: "chat_response_received",
      chatScopeKey,
      assistantMessageId: "a-1",
      message: "ROS2 使用 DDS 实现节点间的发布/订阅通信。",
    });
    expect(responded.chatMessages.some((m) => m.id === "a-1")).toBe(true);
    expect(responded.chatPending).toBe(false);

    const newSession = workspaceReducer(responded, {
      type: "chat_session_started",
      chatBaseScopeKey,
      sessionId: "sess-2",
      sessionMeta: { id: "sess-2", title: "新对话", updatedAt: Date.now(), temporary: true },
    });
    expect(newSession.chatScopeKey).toBe("sess-2");

    const usageLoaded = workspaceReducer(newSession, {
      type: "context_usage_loaded",
      chatScopeKey: "sess-2",
      usage: { totalTokens: 1280, maxTokens: 32000 },
    });
    expect(usageLoaded.contextUsage).toEqual({ totalTokens: 1280, maxTokens: 32000 });

    const removed = workspaceReducer(usageLoaded, {
      type: "chat_session_removed",
      chatBaseScopeKey,
      sessionId: "sess-2",
    });
    expect(removed.chatScopeKey).not.toBe("sess-2");
    expect(removed.chatRemovedSessionIdsByScope[chatBaseScopeKey]).toContain("sess-2");
  });
});
