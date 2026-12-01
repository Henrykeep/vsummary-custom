const STAGE_LABELS = {
  ai_summary: "AI 概括",
  mindmap: "思维导图",
  knowledge_cards: "知识卡片",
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
  const weights = { ai_summary: 0.6, mindmap: 0.2, knowledge_cards: 0.2 };
  const totalWeight = stages.reduce((sum, item) => sum + (weights[item.id] ?? 0.2), 0) || 1;
  const rawOverall = Math.round(
    stages.reduce((sum, item) => sum + clampPercent(item.progress) * (weights[item.id] ?? 0.2), 0) / totalWeight,
  );
  const activeStage = stages.find((item) => ["running", "retrying", "queued", "cancelling"].includes(item.status))?.id ?? null;
  const complete = stages.every((item) => TERMINAL_STATUSES.has(item.status));
  const hasFailedStage = stages.some((item) => item.status === "failed");
  const currentStage = activeStage ?? (hasFailedStage ? "failed" : complete ? "completed" : "ai_summary");
  const aiSummaryStage = stages.find((item) => item.id === "ai_summary");
  const overallProgress = complete && !hasFailedStage && aiSummaryStage?.status === "succeeded" ? 100 : clampPercent(rawOverall);
  return {
    parentJobId,
    stages,
    currentStage,
    overallProgress,
    complete,
    hasFailedStage,
  };
}

export function normalizeAiSummaryPipeline(snapshot, previous = null) {
  if (!snapshot || typeof snapshot !== "object") return previous;
  const rawPipeline = snapshot.pipeline;
  const parentJobId = snapshot.job_id ?? snapshot.jobId ?? previous?.parentJobId ?? null;
  if (rawPipeline && Array.isArray(rawPipeline.stages) && rawPipeline.stages.length > 0) {
    const stages = rawPipeline.stages.map((item) => {
      const id = item.id;
      const detail = typeof item.detail === "string" ? item.detail : "";
      const parsedFromDetail = id === "ai_summary" ? extractChapterProgress(detail) : null;
      const rawCheckpoint = item.checkpoint;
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
        label: item.label || STAGE_LABELS[id] || id,
        jobId: item.job_id ?? item.jobId ?? null,
        status: normalizeStatus(item.status),
        progress: clampPercent(item.progress),
        stage: typeof item.stage === "string" ? item.stage : normalizeStatus(item.status),
        detail,
        error: typeof item.error === "string" && item.error.trim() ? item.error.trim() : null,
        checkpoint,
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
  const existingStages = previous?.stages?.length ? previous.stages : [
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
    stage.id === stageId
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
