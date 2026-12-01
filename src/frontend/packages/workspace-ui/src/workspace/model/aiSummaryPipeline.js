const STAGE_LABELS = {
  summary: "AI 概括",
  ai_summary: "AI 概括",
  mindmap: "思维导图",
  knowledge_cards: "知识卡片",
};

const STAGE_ORDER = ["summary", "mindmap", "knowledge_cards"];
const LEGACY_STAGE_ORDER = ["ai_summary", "mindmap", "knowledge_cards"];
const STAGE_WEIGHTS = {
  summary: 0.6,
  ai_summary: 0.6,
  mindmap: 0.2,
  knowledge_cards: 0.2,
};

const TERMINAL_STATUSES = new Set(["succeeded", "completed", "failed", "cancelled", "skipped"]);

function normalizeStatus(status) {
  if (status === "completed") return "succeeded";
  if (typeof status === "string" && status.trim()) return status.trim();
  return "pending";
}

function clampPercent(value) {
  if (typeof value !== "number" || !Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(100, Math.round(value)));
}

export function extractChapterProgress(text) {
  if (typeof text !== "string" || !text.trim()) return null;
  const completedMatch = text.match(/(?:已完成|已从断点恢复)\s*第?\s*(\d+)\s*\/\s*(\d+)\s*(?:章节|部分)/);
  if (completedMatch) {
    const completedParts = Number(completedMatch[1]);
    const totalParts = Number(completedMatch[2]);
    if (Number.isInteger(completedParts) && Number.isInteger(totalParts) && totalParts > 0 && completedParts <= totalParts) {
      return { completedParts, totalParts };
    }
  }
  const writingMatch = text.match(/正在编写第\s*(\d+)\s*\/\s*(\d+)\s*(?:章节|部分)/);
  if (writingMatch) {
    const current = Number(writingMatch[1]);
    const totalParts = Number(writingMatch[2]);
    if (Number.isInteger(current) && Number.isInteger(totalParts) && totalParts > 0 && current >= 1 && current <= totalParts) {
      return { completedParts: current - 1, totalParts };
    }
  }
  return null;
}

export function formatCheckpointProgressLabel(checkpoint) {
  if (!checkpoint) return "";
  const completedParts = Number(checkpoint.completedParts ?? checkpoint.completed_parts ?? 0);
  const totalParts = Number(checkpoint.totalParts ?? checkpoint.total_parts ?? 0);
  if (totalParts > 0) {
    return `已完成 ${Math.min(completedParts, totalParts)}/${totalParts} 章节`;
  }
  const completedVisual = Number(checkpoint.completedVisualBatches ?? checkpoint.completed_visual_batches ?? 0);
  const totalVisual = Number(checkpoint.totalVisualBatches ?? checkpoint.total_visual_batches ?? 0);
  if (totalVisual > 0) {
    return `已识别 ${Math.min(completedVisual, totalVisual)}/${totalVisual} 组画面`;
  }
  return "";
}

export function normalizeAiSummaryCheckpoint(payload) {
  if (!payload || typeof payload !== "object") return null;
  const completedParts = Math.max(0, Number(payload.completed_parts ?? payload.completedParts ?? 0) || 0);
  const totalParts = Math.max(completedParts, Number(payload.total_parts ?? payload.totalParts ?? 0) || 0);
  const completedVisualBatches = Math.max(0, Number(payload.completed_visual_batches ?? payload.completedVisualBatches ?? 0) || 0);
  const totalVisualBatches = Math.max(completedVisualBatches, Number(payload.total_visual_batches ?? payload.totalVisualBatches ?? 0) || 0);
  return {
    hasActiveJob: payload.has_active_job === true,
    activeJobId: typeof payload.active_job_id === "string" && payload.active_job_id ? payload.active_job_id : null,
    status: typeof payload.status === "string" ? payload.status : null,
    resumable: payload.resumable === true,
    checkpointJobId: typeof payload.checkpoint_job_id === "string" ? payload.checkpoint_job_id : null,
    template: typeof payload.template === "string" && payload.template ? payload.template : null,
    stage: typeof payload.stage === "string" ? payload.stage : "generate_ai_summary",
    completedParts,
    totalParts,
    completedVisualBatches,
    totalVisualBatches,
    detail: typeof payload.detail === "string" ? payload.detail : "",
    pipeline: payload.pipeline ? normalizeAiSummaryPipeline({ pipeline: payload.pipeline }) : null,
  };
}

function summarizePipeline(stages, parentJobId = null) {
  const totalWeight = stages.reduce((sum, item) => sum + (STAGE_WEIGHTS[item.id] ?? 0.2), 0) || 1;
  const rawOverall = Math.round(
    stages.reduce((sum, item) => sum + clampPercent(item.progress) * (STAGE_WEIGHTS[item.id] ?? 0.2), 0) / totalWeight,
  );
  const activeStage = stages.find((item) => ["running", "retrying", "queued", "cancelling"].includes(item.status))?.id ?? null;
  const complete = stages.every((item) => TERMINAL_STATUSES.has(item.status));
  const hasFailedStage = stages.some((item) => item.status === "failed");
  const primaryStageId = stages.some((item) => item.id === "summary") ? "summary" : "ai_summary";
  const currentStage = activeStage ?? (hasFailedStage ? "failed" : complete ? "completed" : primaryStageId);
  const summaryStage = stages.find((item) => item.id === "summary" || item.id === "ai_summary");
  const overallProgress = complete && !hasFailedStage && summaryStage?.status === "succeeded" ? 100 : clampPercent(rawOverall);
  return {
    parentJobId,
    stages,
    currentStage,
    overallProgress,
    complete,
    hasFailedStage,
  };
}

function normalizeStage(key, item, legacy) {
  const source = item && typeof item === "object" ? item : {};
  const id = legacy
    ? (typeof source.id === "string" && source.id ? source.id : key)
    : key;
  const detail = typeof source.detail === "string" ? source.detail : "";
  const parsedFromDetail = id === "summary" || id === "ai_summary" ? extractChapterProgress(detail) : null;
  const rawCheckpoint = source.checkpoint;
  const checkpoint = rawCheckpoint
    ? {
        completedParts: Math.max(0, Number(rawCheckpoint.completed_parts ?? rawCheckpoint.completedParts ?? 0) || 0),
        totalParts: Math.max(0, Number(rawCheckpoint.total_parts ?? rawCheckpoint.totalParts ?? 0) || 0),
        completedVisualBatches: Math.max(0, Number(rawCheckpoint.completed_visual_batches ?? rawCheckpoint.completedVisualBatches ?? 0) || 0),
        totalVisualBatches: Math.max(0, Number(rawCheckpoint.total_visual_batches ?? rawCheckpoint.totalVisualBatches ?? 0) || 0),
      }
    : parsedFromDetail;
  return {
    id,
    label: source.label || STAGE_LABELS[id] || id,
    jobId: source.job_id ?? source.jobId ?? null,
    status: normalizeStatus(source.status),
    progress: clampPercent(source.progress),
    stage: typeof source.stage === "string" ? source.stage : normalizeStatus(source.status),
    detail,
    error: typeof source.error === "string" && source.error.trim() ? source.error.trim() : null,
    checkpoint,
  };
}

function normalizeStages(rawStages) {
  if (Array.isArray(rawStages)) {
    return rawStages.map((item, index) => normalizeStage(
      item?.id ?? LEGACY_STAGE_ORDER[index] ?? `stage-${index}`,
      item,
      true,
    ));
  }
  if (!rawStages || typeof rawStages !== "object") return [];
  const keys = Object.keys(rawStages);
  const known = STAGE_ORDER.filter((key) => key in rawStages);
  const extras = keys.filter((key) => !STAGE_ORDER.includes(key));
  return [...known, ...extras].map((key) => normalizeStage(key, rawStages[key], false));
}

export function normalizeAiSummaryPipeline(snapshot, previous = null) {
  if (!snapshot || typeof snapshot !== "object") return previous;
  const flatStages = snapshot.pipeline == null && (Array.isArray(snapshot.stages) || (
    snapshot.stages && typeof snapshot.stages === "object"
  ));
  const rawPipeline = snapshot.pipeline ?? (flatStages ? snapshot : null);
  const parentJobId = snapshot.job_id ?? snapshot.jobId ?? rawPipeline?.job_id ?? previous?.parentJobId ?? null;
  if (rawPipeline && rawPipeline.stages && (
    Array.isArray(rawPipeline.stages) ? rawPipeline.stages.length > 0 : Object.keys(rawPipeline.stages).length > 0
  )) {
    const stages = normalizeStages(rawPipeline.stages);
    if (stages.length > 0) return summarizePipeline(stages, parentJobId);
  }

  if (previous?.stages?.length) {
    const status = normalizeStatus(snapshot.status ?? "running");
    const event = snapshot.latest_event ?? snapshot;
    const detail = typeof event.detail === "string" ? event.detail.trim() : "";
    const progress = status === "succeeded"
      ? 100
      : clampPercent(event.stage_progress ?? event.progress ?? snapshot.job_progress ?? (status === "running" ? 15 : 0));
    const stages = previous.stages.map((item) => {
      if (item.id !== "summary" && item.id !== "ai_summary") return item;
      return {
        ...item,
        jobId: parentJobId ?? item.jobId,
        status,
        progress: Math.max(item.progress, progress),
        stage: typeof event.stage === "string" ? event.stage : status,
        detail: detail || item.detail,
        error: status === "failed" ? (snapshot.failure_detail || snapshot.error || detail || "生成失败") : null,
        checkpoint: extractChapterProgress(detail) ?? item.checkpoint,
      };
    });
    return summarizePipeline(stages, parentJobId);
  }

  // Fallback for SSE events or mock snapshots without structured `pipeline`
  const status = normalizeStatus(snapshot.status ?? "running");
  const event = snapshot.latest_event ?? snapshot;
  const detail = typeof event.detail === "string" ? event.detail.trim() : "";
  const progress = status === "succeeded"
    ? 100
    : clampPercent(event.stage_progress ?? event.progress ?? snapshot.job_progress ?? (status === "running" ? 15 : 0));
  const chapterProgress = extractChapterProgress(detail);
  const existingStages = [
    { id: "ai_summary", label: STAGE_LABELS.ai_summary, jobId: parentJobId, status: "running", progress: 0, stage: "running", detail: "", error: null, checkpoint: null },
    { id: "mindmap", label: STAGE_LABELS.mindmap, jobId: null, status: "pending", progress: 0, stage: "pending", detail: "等待 AI 概括完成后自动生成", error: null, checkpoint: null },
    { id: "knowledge_cards", label: STAGE_LABELS.knowledge_cards, jobId: null, status: "pending", progress: 0, stage: "pending", detail: "等待 AI 概括完成后自动生成", error: null, checkpoint: null },
  ];
  const stages = existingStages.map((item) => {
    if (item.id !== "ai_summary") return item;
    return {
      ...item,
      jobId: parentJobId ?? item.jobId,
      status,
      progress: Math.max(item.progress, progress),
      stage: typeof event.stage === "string" ? event.stage : status,
      detail: detail || item.detail,
      error: status === "failed" ? (snapshot.failure_detail || snapshot.error || detail || "生成失败") : null,
      checkpoint: chapterProgress ?? item.checkpoint,
    };
  });
  return summarizePipeline(stages, parentJobId);
}

export function applyPipelineStageUpdate(pipeline, stageId, patch) {
  if (!pipeline || !Array.isArray(pipeline.stages)) return pipeline;
  const stages = pipeline.stages.map((stage) => (
    stage.id === stageId || (stageId === "summary" && stage.id === "ai_summary") || (stageId === "ai_summary" && stage.id === "summary")
      ? {
          ...stage,
          ...patch,
          status: normalizeStatus(patch.status ?? stage.status),
          progress: patch.progress !== undefined ? clampPercent(patch.progress) : stage.progress,
        }
      : stage
  ));
  return summarizePipeline(stages, pipeline.parentJobId);
}
