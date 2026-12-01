import {
  toWorkspaceCards,
  toWorkspaceAiSummary,
  toWorkspaceContextUsage,
  toWorkspaceKnowledgeCards,
  toWorkspaceLibrary,
  toWorkspaceMindmap,
  toWorkspaceNote,
  toWorkspaceNotes,
  toWorkspaceSummary,
  toWorkspaceTools,
} from "./workspaceViewModel";
import { advanceGenerationSteps } from "./generationSteps";
import { createPracticeApi } from "./practiceApi";
// practiceIssueApi and learningEvidenceApi are loaded on demand when their async methods run.



import { DEFAULT_AI_SUMMARY_TEMPLATE } from "./aiSummaryTemplates";
export function createWorkspaceApi(transport){

async function loadWorkspaceLibrary() {
  return toWorkspaceLibrary(await fetchJson("/api/videos"));
}

async function loadProviderUsage(range = "7d") {
  return toProviderUsage(await fetchJson(`/api/provider-settings/usage?range=${encodeURIComponent(range)}`));
}

const loadUserPreferences=()=>fetchJson('/api/preferences');
const updateUserPreferences=values=>fetchJson('/api/preferences',{method:'PUT',headers:{'Content-Type':'application/json'},body:JSON.stringify(values)});
const loadJobs=({status,operation,offset=0,limit=50,scope,view}={})=>{
  const query=new URLSearchParams({offset:String(offset),limit:String(limit)});
  if(status)query.set('status',status);
  if(operation)query.set('operation',operation);
  if(scope)query.set('scope',scope);
  if(view)query.set('view',view);
  return fetchJson(`/api/jobs?${query.toString()}`);
};
const loadJobStatistics=(scope)=>fetchJson(`/api/jobs/stats${scope ? `?scope=${encodeURIComponent(scope)}` : ''}`);
const loadJob=jobId=>fetchJson(`/api/jobs/${encodeURIComponent(jobId)}`);
const cancelChatRequest=requestId=>fetchJson(`/api/chat-requests/${encodeURIComponent(requestId)}/cancel`,{method:'POST'});

async function checkBackendHealth() {
  const response = await transport.fetch("/api/health");
  if (!response.ok) {
    throw new Error(`health check failed: ${response.status}`);
  }
  return response.json();
}

async function loadVideoSummary(seriesId, videoId) {
  return toWorkspaceSummary(await fetchJson(`/api/videos/${encodeURIComponent(seriesId)}/${encodeURIComponent(videoId)}/summary`));
}

async function updateVideoSummary(seriesId, videoId, summary) {
  return toWorkspaceSummary(
    await fetchJson(`/api/videos/${encodeURIComponent(seriesId)}/${encodeURIComponent(videoId)}/summary`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ markdown: summary }),
    }),
  );
}

async function loadVideoSummaryMarkdown(seriesId, videoId) {
  const payload = await fetchJson(`/api/videos/${encodeURIComponent(seriesId)}/${encodeURIComponent(videoId)}/summary/markdown`);
  if (typeof payload.markdown !== "string") {
    throw new Error("summary markdown 不是有效文本。");
  }
  return payload.markdown;
}

async function loadVideoTranscriptMarkdown(seriesId, videoId) {
  const payload = await fetchJson(`/api/videos/${encodeURIComponent(seriesId)}/${encodeURIComponent(videoId)}/transcript/markdown`);
  if (typeof payload.markdown !== "string") {
    throw new Error("transcript markdown 不是有效文本。");
  }
  return payload.markdown;
}

async function updateVideoTranscript(seriesId, videoId, markdown) {
  return fetchJson(`/api/videos/${encodeURIComponent(seriesId)}/${encodeURIComponent(videoId)}/transcript`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ markdown }),
  });
}

async function loadVideoTools(seriesId, videoId) {
  return toWorkspaceTools(await fetchJson(`/api/videos/${encodeURIComponent(seriesId)}/${encodeURIComponent(videoId)}/tools`));
}

async function loadVideoMindmap(seriesId, videoId) {
  return toWorkspaceMindmap(await fetchJson(`/api/videos/${encodeURIComponent(seriesId)}/${encodeURIComponent(videoId)}/mindmap`));
}

async function loadVideoKnowledgeCards(seriesId, videoId) {
  return toWorkspaceKnowledgeCards(
    await fetchJson(`/api/videos/${encodeURIComponent(seriesId)}/${encodeURIComponent(videoId)}/knowledge-cards`),
  );
}

async function generateVideoKnowledgeCards(seriesId, videoId) {
  const payload = await fetchJson(`/api/videos/${encodeURIComponent(seriesId)}/${encodeURIComponent(videoId)}/knowledge-cards/generate`, {
    method: "POST",
  });
  if (typeof payload.job_id !== "string" || !payload.job_id) {
    throw new Error("知识卡片任务未返回 job_id。");
  }
  return { jobId: payload.job_id, status: typeof payload.status === "string" ? payload.status : "queued" };
}

async function loadVideoNotes(seriesId, videoId) {
  return toWorkspaceNotes(await fetchJson(`/api/videos/${encodeURIComponent(seriesId)}/${encodeURIComponent(videoId)}/notes`));
}

async function createVideoNote(seriesId, videoId, note) {
  return toWorkspaceNote(
    await fetchJson(`/api/videos/${encodeURIComponent(seriesId)}/${encodeURIComponent(videoId)}/notes`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        title: note.title,
        content: note.content,
        source: note.source,
      }),
    }),
  );
}

async function loadVideoAiSummary(seriesId, videoId) {
  return toWorkspaceAiSummary(
    await fetchJson(`/api/videos/${encodeURIComponent(seriesId)}/${encodeURIComponent(videoId)}/ai-summary`),
  );
}

async function loadVideoAiSummaryCheckpoint(seriesId, videoId) {
  return fetchJson(`/api/videos/${encodeURIComponent(seriesId)}/${encodeURIComponent(videoId)}/ai-summary/checkpoint`);
}

async function generateVideoAiSummary(seriesId, videoId, template = DEFAULT_AI_SUMMARY_TEMPLATE, requestId) {
  const payload = await fetchJson(`/api/videos/${encodeURIComponent(seriesId)}/${encodeURIComponent(videoId)}/ai-summary/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ template, ...(requestId ? { request_id: requestId } : {}) }),
  });
  if (typeof payload?.job_id !== "string" || !payload.job_id) {
    throw new Error("AI 概括任务未返回 job_id。");
  }
  return { jobId: payload.job_id, status: typeof payload.status === "string" ? payload.status : "queued" };
}

async function updateVideoAiSummary(seriesId, videoId, summary) {
  return toWorkspaceAiSummary(
    await fetchJson(`/api/videos/${encodeURIComponent(seriesId)}/${encodeURIComponent(videoId)}/ai-summary`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ title: summary.title, content: summary.content }),
    }),
  );
}

async function updateVideoNote(seriesId, videoId, noteId, note) {
  if (!Number.isSafeInteger(note.expectedVersion) || note.expectedVersion < 1) {
    throw new Error("无法核对笔记版本，请重新读取笔记后再编辑；当前草稿仍保留。");
  }
  try {
    return toWorkspaceNote(
      await fetchJson(`/api/videos/${encodeURIComponent(seriesId)}/${encodeURIComponent(videoId)}/notes/${encodeURIComponent(noteId)}`, {
        method: "PUT",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          title: note.title,
          content: note.content,
          expected_version: note.expectedVersion,
        }),
      }),
    );
  } catch (error) {
    if (error?.status === 409 && error?.code === "note_version_conflict") {
      error.currentNote = null;
      try {
        const currentNote = toWorkspaceNote(error.detail?.current_note);
        if (currentNote.id === noteId && currentNote.version !== null) error.currentNote = currentNote;
      } catch {
        error.currentNote = null;
      }
    }
    throw error;
  }
}

async function deleteVideoNote(seriesId, videoId, noteId) {
  return fetchJson(`/api/videos/${encodeURIComponent(seriesId)}/${encodeURIComponent(videoId)}/notes/${encodeURIComponent(noteId)}`, {
    method: "DELETE",
  });
}

async function generateVideoSummary(seriesId, videoId, options = {}) {
  return toVideoGenerationSubmission(await fetchJson(`/api/videos/${encodeURIComponent(seriesId)}/${encodeURIComponent(videoId)}/generate`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        transcript_enhancement_enabled:
          typeof options.transcriptEnhancementEnabled === "boolean"
            ? options.transcriptEnhancementEnabled
            : undefined,
        processing_mode: options.processingMode === "transcript" ? "transcript" : "summary",
        ai_summary_template: typeof options.aiSummaryTemplate === "string" ? options.aiSummaryTemplate : DEFAULT_AI_SUMMARY_TEMPLATE,
      }),
    }));
}

async function processAgentVideo(seriesId, videoId, options = {}) {
  const payload = await fetchJson(`/api/agent/series/${encodeURIComponent(seriesId)}/process`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      video_ids: [videoId],
      processing_mode: options.processingMode === "transcript" ? "transcript" : "summary",
      ai_summary_template: options.aiSummaryTemplate ?? DEFAULT_AI_SUMMARY_TEMPLATE,
    }),
  });
  const job = payload.jobs?.find((item) => item.resource?.type === "video" && item.resource.id === videoId);
  if (!job) {
    throw new Error("视频处理响应中没有当前视频的任务。");
  }
  return toVideoGenerationSubmission(job);
}

async function cancelVideoSummary(seriesId, videoId) {
  return fetchJson(`/api/videos/${encodeURIComponent(seriesId)}/${encodeURIComponent(videoId)}/generate/cancel`, {
    method: "POST",
  });
}

async function loadVideoGenerationStatus(seriesId, videoId) {
  const payload = await fetchJson(`/api/videos/${encodeURIComponent(seriesId)}/${encodeURIComponent(videoId)}/generate/status`);
  return {
    taskId: typeof payload.task_id === "string" ? payload.task_id : `${seriesId}/${videoId}`,
    jobId: typeof payload.job_id === "string" ? payload.job_id : null,
    snapshot: payload.job_id ? toDurableGenerationSnapshot(payload.snapshot ?? {}) : toProgressSnapshot(payload.snapshot ?? {}),
  };
}

async function generateSeriesSummaries(seriesId, options = {}) {
  const payload = await fetchJson(`/api/series/${encodeURIComponent(seriesId)}/generate`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      transcript_enhancement_enabled:
        typeof options.transcriptEnhancementEnabled === "boolean"
          ? options.transcriptEnhancementEnabled
          : undefined,
      run_id: typeof options.runId === "string" ? options.runId : undefined,
      processing_mode: options.processingMode === "transcript" ? "transcript" : "summary",
      ai_summary_template: options.aiSummaryTemplate ?? DEFAULT_AI_SUMMARY_TEMPLATE,
    }),
  });
  return toVideoGenerationSubmission(payload);
}

async function cancelSeriesSummaries(seriesId, options = {}) {
  return fetchJson(`/api/series/${encodeURIComponent(seriesId)}/generate/cancel`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      run_id: typeof options.runId === "string" ? options.runId : undefined,
    }),
  });
}

async function loadSeriesGenerationStatus(seriesId) {
  const payload = await fetchJson(`/api/series/${encodeURIComponent(seriesId)}/generate/status`);
  return {
    taskId: typeof payload.task_id === "string" ? payload.task_id : `series/${seriesId}`,
    jobId: typeof payload.job_id === "string" ? payload.job_id : null,
    snapshot: payload.job_id
      ? toDurableGenerationSnapshot(payload.snapshot ?? {})
      : toProgressSnapshot(payload.snapshot ?? {}),
  };
}

async function generateVideoMindmap(seriesId, videoId, maxDepth = null) {
  const payload = await fetchJson(`/api/videos/${encodeURIComponent(seriesId)}/${encodeURIComponent(videoId)}/mindmap/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ max_depth: maxDepth }),
  });
  if (typeof payload.job_id !== "string" || !payload.job_id) {
    throw new Error("思维导图任务未返回 job_id。");
  }
  return { jobId: payload.job_id, status: typeof payload.status === "string" ? payload.status : "queued" };
}

async function loadAgentContextUsage(sessionId, context) {
  return toWorkspaceContextUsage(
    await fetchJson("/api/agent/context/usage", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        session_id: sessionId,
        context: context ?? null,
      }),
    }),
  );
}

async function loadAgentMemoryStatus(seriesId = null) {
  const query = seriesId ? `?${new URLSearchParams({ series_id: seriesId })}` : "";
  const payload = await fetchJson(`/api/workspace/index/status${query}`);
  if (typeof payload.index_state !== "string" || !payload.video_states) {
    throw new Error("后端未返回索引健康状态，请重启更新后的后端。");
  }
  const snapshot = toProgressSnapshot(payload);
  return {
    ...snapshot,
    status: ["queued", "retrying", "cancelling"].includes(payload.status) ? "running" : snapshot.status,
    indexState: payload.index_state,
    indexError: payload.index_error,
    videoStates: payload.video_states,
    seriesId: payload.series_id,
    requestedRevision: payload.requested_revision,
    completedRevision: payload.completed_revision,
  };
}

function toAgentSessionDirectory(payload) {
  if (typeof payload?.scope_key !== "string" || !Array.isArray(payload.sessions)) {
    throw new Error("会话目录响应格式错误，已有浏览器索引仍保留。");
  }
  return { scopeKey: payload.scope_key, sessions: payload.sessions.map((entry) => {
    const createdAt = Date.parse(entry.created_at);
    const updatedAt = Date.parse(entry.updated_at);
    if (typeof entry.session_id !== "string" || !entry.session_id || !Number.isFinite(createdAt) || !Number.isFinite(updatedAt)) {
      throw new Error("会话目录条目格式错误，已有浏览器索引仍保留。");
    }
    return { id: entry.session_id, title: typeof entry.title === "string" ? entry.title : "当前对话",
      createdAt, updatedAt, messageCount: typeof entry.message_count === "number" ? entry.message_count : 0 };
  }) };
}

async function loadAgentSessionDirectory(context, { signal } = {}) {
  const query = new URLSearchParams({ scope_type: context.scope_type, series_id: context.series_id });
  if (context.scope_type === "video" && context.video_id) query.set("video_id", context.video_id);
  return toAgentSessionDirectory(await fetchJson(`/api/agent/sessions?${query}`, { signal }));
}

async function importAgentSessionDirectory(context, sessions, { signal } = {}) {
  return toAgentSessionDirectory(await fetchJson("/api/agent/sessions/import", {
    method: "POST", headers: { "Content-Type": "application/json" }, signal,
    body: JSON.stringify({ context, sessions: sessions.map((entry) => ({ session_id: entry.id, title: entry.title,
      ...(Number.isFinite(entry.createdAt) ? { created_at: new Date(entry.createdAt).toISOString() } : {}),
      ...(Number.isFinite(entry.updatedAt) ? { updated_at: new Date(entry.updatedAt).toISOString() } : {}) })) }),
  }));
}

async function loadAgentSessionRecovery(sessionId, context, { signal } = {}) {
  const payload = await fetchJson("/api/agent/session/recover", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      session_id: sessionId,
      context: context ?? null,
    }),
    signal,
  });
  return {
    sessionId: payload.session_id,
    restored: Boolean(payload.restored),
    memoryKey: typeof payload.memory_key === "string" ? payload.memory_key : null,
    updatedAt: typeof payload.updated_at === "string" ? payload.updated_at : null,
    messageCount: typeof payload.message_count === "number" ? payload.message_count : 0,
    messages: Array.isArray(payload.messages)
      ? payload.messages.map((message, index) => ({
        id: `recovered-${payload.session_id}-${index}`,
        role: typeof message.role === "string" ? message.role : "assistant",
        content: typeof message.content === "string" ? message.content : "",
        citations: Array.isArray(message.citations) ? message.citations : null,
        meta: buildRecoveredMeta(
          typeof message.role === "string" ? message.role : "assistant",
          typeof message.created_at === "string" ? message.created_at : "",
        ),
      }))
      : [],
  };
}

async function clearAgentSession(sessionId, context) {
  return fetchJson("/api/agent/session/clear", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      session_id: sessionId,
      context: context ?? null,
    }),
  });
}

async function streamAgentChat(sessionId, message, context, listener, { signal } = {}) {
  const response = await transport.fetch("/api/agent/chat/stream", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      session_id: sessionId,
      message,
      context: context ?? null,
    }),
    signal,
  });
  if (!response.ok) {
    let detail = "";
    try {
      const payload = await response.json();
      detail = typeof payload.detail === "string" ? payload.detail : "";
    } catch {
      detail = "";
    }
    throw new Error(detail ? `${response.status} ${detail}` : "AI 对话失败");
  }
  if (response.body == null) {
    throw new Error("AI 对话流未返回内容。");
  }

  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8");
  let buffer = "";

  try {
    while (true) {
      const { done, value } = await reader.read();
      buffer += decoder.decode(value ?? new Uint8Array(), { stream: !done });

      let boundary = buffer.indexOf("\n\n");
      while (boundary !== -1) {
        const rawEvent = buffer.slice(0, boundary);
        buffer = buffer.slice(boundary + 2);
        const event = parseSseEvent(rawEvent);
        if (event != null) {
          if (event.type === "error") {
            listener(event);
            const error = new Error(typeof event.payload?.message === "string" ? event.payload.message : "AI 对话失败");
            error.streamErrorDispatched = true;
            throw error;
          }
          listener(event);
        }
        boundary = buffer.indexOf("\n\n");
      }

      if (done) {
        break;
      }
    }
  } finally {
    reader.releaseLock();
  }
}

async function uploadSrtAndGenerateVideoSummary(seriesId, videoId, file, options = {}) {
  const formData = new FormData();
  formData.append("file", file);
  return toVideoGenerationSubmission(
    await fetchJson(`/api/videos/${encodeURIComponent(seriesId)}/${encodeURIComponent(videoId)}/transcript/srt-and-generate?${new URLSearchParams({ ai_summary_template: options.aiSummaryTemplate ?? DEFAULT_AI_SUMMARY_TEMPLATE })}`, {
      method: "POST",
      body: formData,
    }),
  );
}

async function restoreAutomaticTranscriptAndGenerateVideoSummary(seriesId, videoId, options = {}) {
  return toVideoGenerationSubmission(
    await fetchJson(`/api/videos/${encodeURIComponent(seriesId)}/${encodeURIComponent(videoId)}/transcript/restore-auto-and-generate?${new URLSearchParams({ ai_summary_template: options.aiSummaryTemplate ?? DEFAULT_AI_SUMMARY_TEMPLATE })}`, {
      method: "POST",
    }),
  );
}

function toVideoGenerationSubmission(payload) {
  const jobId = typeof payload?.job_id === "string" ? payload.job_id.trim() : "";
  const status = typeof payload?.status === "string" ? payload.status.trim() : "";
  if (!jobId || !status) {
    throw new Error("生成任务提交响应缺少 job_id 或 status。");
  }
  return { jobId, status };
}

function toDurableGenerationSnapshot(payload) {
  const status = payload?.status === "succeeded" ? "completed" : payload?.status;
  const detail = typeof payload?.detail === "string" ? payload.detail : null;
  const error = typeof payload?.error === "string" ? payload.error : status === "failed" ? detail : null;
  const stageProgress = normalizeProgress(
    payload?.stage_progress !== undefined ? payload.stage_progress
      : payload?.stageProgress !== undefined ? payload.stageProgress : payload?.progress,
  );
  const jobProgress = normalizeProgress(payload?.job_progress ?? payload?.jobProgress);
  const startedAt = toEpochSeconds(payload?.started_at);
  const elapsedSeconds = typeof payload?.elapsed_seconds === "number"
    ? payload.elapsed_seconds
    : startedAt == null
      ? null
      : Math.max(0, Date.now() / 1000 - startedAt);
  return {
    status: typeof status === "string" ? status : "failed",
    jobId: toOptionalString(payload?.job_id ?? payload?.jobId),
    sequence: Number.isInteger(payload?.sequence) ? payload.sequence : null,
    stage: typeof payload?.stage === "string" ? payload.stage : null,
    progress: jobProgress ?? stageProgress,
    stageProgress,
    jobProgress,
    detail,
    error,
    attemptCount: Number.isSafeInteger(payload?.attempt_count) ? payload.attempt_count : null,
    maxAttempts: Number.isSafeInteger(payload?.max_attempts) ? payload.max_attempts : null,
    cancelRequested: payload?.cancel_requested === true,
    resultContentVersion: Number.isSafeInteger(payload?.result_content_version)
      ? payload.result_content_version
      : null,
    startedAt,
    elapsedSeconds,
    estimatedTotalSeconds: null,
    remainingSeconds: null,
    connectionLost: payload?.connectionLost === true,
    ...toGenerationStructure(payload),
    steps: restoreGenerationSteps(payload),
  };
}

function normalizeProgress(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return null;
  }
  return Math.max(0, Math.min(100, value));
}

function toOptionalCount(value) {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : null;
}

function toOptionalString(value) {
  return typeof value === "string" && value ? value : null;
}

function toGenerationJobSnapshot(value) {
  if (!value || typeof value !== "object") {
    return null;
  }
  const snapshot = {
    jobId: toOptionalString(value.job_id ?? value.jobId),
    videoId: toOptionalString(value.video_id ?? value.videoId),
    videoTitle: toOptionalString(value.video_title ?? value.videoTitle ?? value.title),
    stage: toOptionalString(value.stage),
    stageProgress: normalizeProgress(value.stage_progress ?? value.stageProgress),
    jobProgress: normalizeProgress(value.job_progress ?? value.jobProgress),
    detail: toOptionalString(value.detail),
  };
  return Object.values(snapshot).some((item) => item != null) ? snapshot : null;
}

function toGenerationStructure(payload) {
  const rawActiveJobs = Array.isArray(payload?.active_jobs)
    ? payload.active_jobs
    : Array.isArray(payload?.activeJobs)
      ? payload.activeJobs
      : null;
  const activeJobs = rawActiveJobs
    ?.map(toGenerationJobSnapshot)
    .filter(Boolean) ?? null;
  const eventsJobId = toOptionalString(payload?.events_job_id ?? payload?.eventsJobId);
  const explicitFocusVideo = toGenerationJobSnapshot(payload?.focus_video ?? payload?.focusVideo);
  return {
    total: toOptionalCount(payload?.total),
    finished: toOptionalCount(payload?.finished),
    succeeded: toOptionalCount(payload?.succeeded),
    failed: toOptionalCount(payload?.failed),
    cancelled: toOptionalCount(payload?.cancelled),
    running: toOptionalCount(payload?.running),
    queued: toOptionalCount(payload?.queued),
    activeJobs,
    focusVideo: explicitFocusVideo
      ?? activeJobs?.find((job) => job.jobId === eventsJobId)
      ?? activeJobs?.[0]
      ?? null,
    eventsJobId,
  };
}

function toEpochSeconds(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    return value;
  }
  if (typeof value !== "string") {
    return null;
  }
  const milliseconds = Date.parse(value);
  return Number.isNaN(milliseconds) ? null : milliseconds / 1000;
}

function subscribeDurableJobProgress(jobId, listener) {
  const eventSource = transport.subscribe(`/api/jobs/${encodeURIComponent(jobId)}/events`);
  let terminal = false;
  let steps = [];
  let progress = null;
  let latestSnapshot = null;

  eventSource.addEventListener("progress", (event) => {
    let payload;
    try {
      payload = JSON.parse(event.data);
    } catch {
      listener({ status: "failed", stage: "failed", progress: null, detail: null, error: "生成进度数据格式错误" });
      terminal = true;
      eventSource.close();
      return;
    }
    const snapshot = toDurableGenerationSnapshot(payload);
    steps = advanceGenerationSteps(steps, snapshot);
    progress = snapshot.progress;
    snapshot.steps = steps;
    snapshot.progress = progress;
    latestSnapshot = snapshot;
    listener(snapshot);
    if (snapshot.status === "completed" || snapshot.status === "failed" || snapshot.status === "cancelled") {
      terminal = true;
      eventSource.close();
    }
  });

  eventSource.onerror = () => {
    if (terminal) return;
    if (eventSource.readyState === transport.CLOSED) {
      terminal = true;
      listener({
        ...latestSnapshot,
        status: latestSnapshot?.status === "queued" ? "queued" : "running",
        stage: "reconnecting",
        progress,
        steps,
        detail: "生成进度连接已关闭，正在通过状态接口恢复...",
        error: null,
        connectionLost: true,
      });
      eventSource.close();
      return;
    }
    listener({ ...latestSnapshot, status: "running", stage: "reconnecting", progress, steps,
      detail: "正在同步生成进度...", error: null, connectionLost: true });
  };

  return () => {
    terminal = true;
    eventSource.close();
  };
}

function subscribeVideoGenerationProgress(seriesId, videoId, listener) {
  const eventSource = transport.subscribe(
    `/api/videos/${encodeURIComponent(seriesId)}/${encodeURIComponent(videoId)}/generate/progress`,
  );
  let terminal = false;

  eventSource.addEventListener("progress", (event) => {
    const snapshot = parseProgressMessage(event.data);
    listener(snapshot);
    if (snapshot.status === "completed" || snapshot.status === "failed" || snapshot.status === "cancelled") {
      terminal = true;
      eventSource.close();
    }
  });

  eventSource.onerror = () => {
    if (terminal) {
      return;
    }
    listener({
      status: "running",
      stage: "reconnecting",
      progress: null,
      detail: "生成进度连接已中断，正在通过状态接口恢复...",
      error: null,
      connectionLost: true,
    });
    eventSource.close();
  };

  return () => {
    terminal = true;
    eventSource.close();
  };
}

function subscribeSeriesGenerationProgress(seriesId, jobId, listener) {
  const eventSource = transport.subscribe(
    `/api/series/${encodeURIComponent(seriesId)}/generate/progress?job_id=${encodeURIComponent(jobId)}`,
  );
  let terminal = false;
  let latestSnapshot = null;

  eventSource.addEventListener("progress", (event) => {
    let payload;
    try {
      payload = JSON.parse(event.data);
    } catch {
      listener({ status: "failed", stage: "failed", progress: null, detail: null, error: "系列生成进度数据格式错误" });
      terminal = true;
      eventSource.close();
      return;
    }
    const snapshot = toDurableGenerationSnapshot(payload);
    latestSnapshot = snapshot;
    listener(snapshot);
    if (snapshot.status === "completed" || snapshot.status === "failed" || snapshot.status === "cancelled") {
      terminal = true;
      eventSource.close();
    }
  });

  eventSource.onerror = () => {
    if (terminal) {
      return;
    }
    if (eventSource.readyState === transport.CLOSED) {
      terminal = true;
      listener({
        ...latestSnapshot,
        status: latestSnapshot?.status === "queued" ? "queued" : "running",
        stage: "reconnecting",
        detail: "系列生成进度连接已关闭，正在通过状态接口恢复...",
        error: null,
        connectionLost: true,
      });
      eventSource.close();
      return;
    }
    listener({ ...latestSnapshot, status: latestSnapshot?.status ?? "running",
      stage: "reconnecting", detail: "正在同步系列生成进度...", error: null });
  };

  return () => {
    terminal = true;
    eventSource.close();
  };
}

function getVideoPreviewUrl(seriesId, videoId) {
  return transport.resourceUrl(`/api/videos/${encodeURIComponent(seriesId)}/${encodeURIComponent(videoId)}/preview`);
}

async function fetchJson(path, init, options = {}) {
  const response = await transport.fetch(path, init);
  if (response.status === 404 && Object.prototype.hasOwnProperty.call(options, "notFoundValue")) {
    return options.notFoundValue;
  }
  if (!response.ok) {
    let detail = null;
    let code = null;
    let structuredDetail = null;
    try {
      const payload = await response.json();
      detail = extractErrorMessage(payload);
      code = payload?.detail?.code ?? payload?.code;
      structuredDetail = payload?.detail;
    } catch {
      detail = null;
    }
    const error = new Error(detail || "请求失败，请稍后重试。");
    error.status = response.status;
    if (typeof code === "string") error.code = code;
    if (["note_version_conflict", "learning_progress_conflict", "learning_content_changed", "learning_scope_changed", "review_version_conflict", "review_scope_changed", "reader_preferences_conflict", "reader_preferences_mutation_reused", "reader_preferences_scope_changed", "reading_source_changed", "reading_mark_conflict", "reading_scope_changed", "practice_issue_scope_changed", "practice_issue_version_conflict"].includes(code)) error.detail = structuredDetail;
    throw error;
  }
  return response.status === 204 ? null : response.json();
}

function extractErrorMessage(payload) {
  if (!payload || typeof payload !== "object") {
    return null;
  }
  for (const key of ["detail", "message", "error"]) {
    const value = payload[key];
    if (typeof value === "string" && value.trim()) {
      return value.trim();
    }
  }
  if (payload.detail && typeof payload.detail === "object" && !Array.isArray(payload.detail)) {
    const nested = extractErrorMessage(payload.detail);
    if (nested) return nested;
  }
  if (Array.isArray(payload.detail) && payload.detail.length > 0) {
    return payload.detail
      .map((item) => {
        if (typeof item === "string") {
          return item;
        }
        if (item && typeof item === "object") {
          const location = Array.isArray(item.loc) ? item.loc.join(".") : "";
          const message = typeof item.msg === "string" ? item.msg : JSON.stringify(item);
          return location ? `${location}: ${message}` : message;
        }
        return String(item);
      })
      .join("; ");
  }
  return null;
}

function parseProgressMessage(rawValue) {
  return toProgressSnapshot(JSON.parse(rawValue));
}

function toProviderUsage(payload) {
  const record = payload && typeof payload === "object" ? payload : {};
  return {
    range: typeof record.range === "string" ? record.range : "7d",
    total: toTokenTotals(record.total),
    byCategory: Array.isArray(record.by_category)
      ? record.by_category.map(toUsageCategory)
      : [],
    byProvider: Array.isArray(record.by_provider)
      ? record.by_provider.map(toUsageProvider)
      : [],
    recent: Array.isArray(record.recent)
      ? record.recent.map(toUsageRecord)
      : [],
    timelineGranularity: typeof record.timeline_granularity === "string" ? record.timeline_granularity : "day",
    timeline: Array.isArray(record.timeline)
      ? record.timeline.map(toUsageTimelineBucket)
      : [],
  };
}

function toUsageCategory(item) {
  const record = item && typeof item === "object" ? item : {};
  return {
    category: typeof record.category === "string" ? record.category : "",
    ...toTokenTotals(record),
  };
}

function toUsageProvider(item) {
  const record = item && typeof item === "object" ? item : {};
  return {
    provider: typeof record.provider === "string" ? record.provider : "",
    baseUrl: typeof record.base_url === "string" ? record.base_url : "",
    model: typeof record.model === "string" ? record.model : "",
    ...toTokenTotals(record),
  };
}

function toUsageRecord(item) {
  const record = item && typeof item === "object" ? item : {};
  return {
    createdAt: typeof record.created_at === "string" ? record.created_at : "",
    category: typeof record.category === "string" ? record.category : "",
    provider: typeof record.provider === "string" ? record.provider : "",
    baseUrl: typeof record.base_url === "string" ? record.base_url : "",
    model: typeof record.model === "string" ? record.model : "",
    ...toTokenTotals(record),
  };
}

function toUsageTimelineBucket(item) {
  const record = item && typeof item === "object" ? item : {};
  return {
    startedAt: typeof record.started_at === "string" ? record.started_at : "",
    generationTokens: typeof record.generation_tokens === "number" ? record.generation_tokens : 0,
    chatTokens: typeof record.chat_tokens === "number" ? record.chat_tokens : 0,
    totalTokens: typeof record.total_tokens === "number" ? record.total_tokens : 0,
  };
}

function toTokenTotals(record) {
  const source = record && typeof record === "object" ? record : {};
  return {
    promptTokens: typeof source.prompt_tokens === "number" ? source.prompt_tokens : 0,
    completionTokens: typeof source.completion_tokens === "number" ? source.completion_tokens : 0,
    totalTokens: typeof source.total_tokens === "number" ? source.total_tokens : 0,
  };
}

function restoreGenerationSteps(payload) {
  if (!Array.isArray(payload.events)) return undefined;
  const batch = toOptionalCount(payload?.total) > 1;
  return payload.events.reduce((steps, event) => advanceGenerationSteps(steps, {
    ...event,
    status: event.status === 'succeeded' ? 'completed' : event.status,
    total: payload.total,
    batch,
  }), []);
}

function toProgressSnapshot(payload) {
  return {
    status: payload.status === "succeeded" ? "completed" : typeof payload.status === "string" ? payload.status : "idle",
    jobId: toOptionalString(payload.job_id ?? payload.jobId),
    stage: typeof payload.stage === "string" ? payload.stage : null,
    progress: normalizeProgress(payload.progress),
    detail: typeof payload.detail === "string" ? payload.detail : null,
    error: typeof payload.error === "string" ? payload.error : null,
    startedAt: typeof payload.started_at === "number" ? payload.started_at : null,
    stageStartedAt: typeof payload.stage_started_at === "number" ? payload.stage_started_at : null,
    elapsedSeconds: typeof payload.elapsed_seconds === "number" ? payload.elapsed_seconds : null,
    stageElapsedSeconds:
      typeof payload.stage_elapsed_seconds === "number" ? payload.stage_elapsed_seconds : null,
    estimatedTotalSeconds:
      typeof payload.estimated_total_seconds === "number" ? payload.estimated_total_seconds : null,
    remainingSeconds: typeof payload.remaining_seconds === "number" ? payload.remaining_seconds : null,
    updatedAt: typeof payload.updated_at === "number" ? payload.updated_at : null,
    connectionLost: payload.connectionLost === true,
    ...toGenerationStructure(payload),
    steps: restoreGenerationSteps(payload),
  };
}

function parseSseEvent(rawValue) {
  const lines = rawValue
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
  if (!lines.length) {
    return null;
  }

  let type = "message";
  const dataLines = [];
  for (const line of lines) {
    if (line.startsWith("event:")) {
      type = line.slice("event:".length).trim() || "message";
      continue;
    }
    if (line.startsWith("data:")) {
      dataLines.push(line.slice("data:".length).trim());
    }
  }

  const rawData = dataLines.join("\n");
  return {
    type,
    payload: rawData ? JSON.parse(rawData) : {},
  };
}

function buildRecoveredMeta(role, createdAt) {
  const actor = role === "user" ? "你" : "助手";
  const suffix = createdAt ? "已恢复" : "恢复记录";
  return `${actor} • ${suffix}`;
}

async function resolveLinkedSeries(provider, url, selection = null) {
  if(selection)return fetchJson(`/api/import/linked/${encodeURIComponent(selection.token)}/commit`,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({selected_video_ids:selection.selectedVideoIds})});
  return fetchJson(`/api/linked/${encodeURIComponent(provider)}/resolve/series`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url }),
  });

}

async function resolveLinkedVideo(provider, url, targetSeriesId = null) {
  return fetchJson(`/api/linked/${encodeURIComponent(provider)}/resolve/video`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url, target_series_id: targetSeriesId }),
  });

}

async function resolveBilibiliInboxVideo(url) {
  return fetchJson("/api/linked/bilibili/inbox/resolve/video", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url }),
  });
}

async function cancelDurableJob(jobId) {
  return fetchJson(`/api/jobs/${encodeURIComponent(jobId)}/cancel`, { method: "POST" });
}

async function deleteSeries(seriesId) {
  return fetchJson(`/api/series/${encodeURIComponent(seriesId)}`, {
    method: "DELETE",
  });
}

async function renameSeries(seriesId, title) {
  return fetchJson(`/api/series/${encodeURIComponent(seriesId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title }),
  });
}

async function deleteVideoSource(seriesId, videoId) {
  return fetchJson(`/api/videos/${encodeURIComponent(seriesId)}/${encodeURIComponent(videoId)}`, {
    method: "DELETE",
  });
}

async function renameVideoSource(seriesId, videoId, title) {
  return fetchJson(`/api/videos/${encodeURIComponent(seriesId)}/${encodeURIComponent(videoId)}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ title }),
  });
}

async function startVideoDownload(seriesId, videoId) {
  const payload = await fetchJson(`/api/videos/${encodeURIComponent(seriesId)}/${encodeURIComponent(videoId)}/download`, {
    method: "POST",
  });
  const jobId = typeof payload?.job_id === "string" ? payload.job_id.trim() : "";
  if (!jobId) {
    throw new Error("视频下载任务未返回 job_id。");
  }
  return { jobId, status: typeof payload.status === "string" ? payload.status : "queued" };
}

async function cancelVideoDownload(seriesId, videoId) {
  return fetchJson(`/api/videos/${encodeURIComponent(seriesId)}/${encodeURIComponent(videoId)}/download/cancel`, {
    method: "POST",
  });
}

async function loadSeriesMindmap(seriesId) {
  const payload = await fetchJson(
    `/api/series/${encodeURIComponent(seriesId)}/mindmap`,
    undefined,
    { notFoundValue: null },
  );
  if (payload == null) {
    return null;
  }
  return toWorkspaceMindmap(payload);
}

async function generateSeriesMindmap(seriesId, maxDepth = null) {
  const payload = await fetchJson(`/api/series/${encodeURIComponent(seriesId)}/mindmap/generate`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ max_depth: maxDepth }),
  });
  if (typeof payload.job_id !== "string" || !payload.job_id) {
    throw new Error("系列思维导图任务未返回 job_id。");
  }
  return { jobId: payload.job_id, status: typeof payload.status === "string" ? payload.status : "queued" };
}
const lazyPracticeIssueApi = (() => {
  let cached = null;
  const load = () => (cached ??= import("./practiceIssueApi").then((module) => module.createPracticeIssueApi(fetchJson)));
  return {
    loadPracticeIssueInbox: (...args) => load().then((sub) => sub.loadPracticeIssueInbox(...args)),
    loadPracticeIssues: (...args) => load().then((sub) => sub.loadPracticeIssues(...args)),
    loadPracticeIssue: (...args) => load().then((sub) => sub.loadPracticeIssue(...args)),
    createPracticeIssue: (...args) => load().then((sub) => sub.createPracticeIssue(...args)),
    appendPracticeIssueEvent: (...args) => load().then((sub) => sub.appendPracticeIssueEvent(...args)),
    lookupPracticeIssueRequest: (...args) => load().then((sub) => sub.lookupPracticeIssueRequest(...args)),
  };
})();
const lazyLearningEvidenceApi = (() => {
  let cached = null;
  const load = () => (cached ??= import("./learningEvidenceApi").then((module) => module.createLearningEvidenceApi(fetchJson)));
  return {
    loadLearningEvidenceTimeline: (...args) => load().then((sub) => sub.loadLearningEvidenceTimeline(...args)),
  };
})();
const lazyReviewApi = (() => {
  let cached = null;
  const load = () => (cached ??= import("./reviewApi").then((module) => module.createReviewApi(fetchJson)));
  return {
    loadReviewQueue: (...args) => load().then((sub) => sub.loadReviewQueue(...args)),
    addReviewItem: (...args) => load().then((sub) => sub.addReviewItem(...args)),
    scheduleReviewItem: (...args) => load().then((sub) => sub.scheduleReviewItem(...args)),
    removeReviewItem: (...args) => load().then((sub) => sub.removeReviewItem(...args)),
  };
})();
const lazySearchApi = (() => {
  let cached = null;
  const load = () => (cached ??= import("./workspaceSearchApi").then((module) => module.createWorkspaceSearchApi(fetchJson)));
  return {
    searchWorkspace: (...args) => load().then((sub) => sub.searchWorkspace(...args)),
    loadWorkspaceSearchSourcePreview: (...args) => load().then((sub) => sub.loadWorkspaceSearchSourcePreview(...args)),
  };
})();
return {...createPracticeApi(fetchJson),...lazyPracticeIssueApi,...lazyLearningEvidenceApi,...lazyReviewApi,...lazySearchApi,loadAgentSessionDirectory,importAgentSessionDirectory,loadUserPreferences,updateUserPreferences,loadJobs,loadJobStatistics,loadJob,cancelChatRequest,loadWorkspaceLibrary,loadProviderUsage,checkBackendHealth,loadVideoSummary,updateVideoSummary,loadVideoSummaryMarkdown,loadVideoTranscriptMarkdown,updateVideoTranscript,loadVideoTools,loadVideoMindmap,loadVideoKnowledgeCards,generateVideoKnowledgeCards,loadVideoNotes,createVideoNote,loadVideoAiSummary,loadVideoAiSummaryCheckpoint,generateVideoAiSummary,updateVideoAiSummary,updateVideoNote,deleteVideoNote,generateVideoSummary,processAgentVideo,cancelVideoSummary,loadVideoGenerationStatus,generateSeriesSummaries,cancelSeriesSummaries,loadSeriesGenerationStatus,generateVideoMindmap,loadAgentContextUsage,loadAgentMemoryStatus,loadAgentSessionRecovery,clearAgentSession,streamAgentChat,uploadSrtAndGenerateVideoSummary,restoreAutomaticTranscriptAndGenerateVideoSummary,subscribeDurableJobProgress,subscribeVideoGenerationProgress,subscribeSeriesGenerationProgress,getVideoPreviewUrl,fetchJson,toProviderUsage,toProgressSnapshot,resolveLinkedSeries,resolveLinkedVideo,resolveBilibiliInboxVideo,cancelDurableJob,deleteSeries,renameSeries,deleteVideoSource,renameVideoSource,startVideoDownload,cancelVideoDownload,loadSeriesMindmap,generateSeriesMindmap, resourceUrl:transport.resourceUrl, dispose:transport.dispose};
}
