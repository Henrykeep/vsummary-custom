const TOOLS = new Set(["ai-summary", "overview", "preview", "mindmap", "practice", "notes", "knowledge-cards", "ai-chat", "studio"]);

export function normalizeLearningEnvelope(value) {
  if (!value?.scope || typeof value.scope.workspace_id !== "string" || !value.scope.workspace_id
    || typeof value.scope.actor_id !== "string" || !value.scope.actor_id) throw new Error("无法确认学习记录所属账号，请重新读取。");
  if (value.progress === null) return { scope: value.scope, progress: null };
  const progress = value.progress;
  if (!progress || typeof progress.series_id !== "string" || !progress.series_id || typeof progress.video_id !== "string" || !progress.video_id
    || !Number.isSafeInteger(progress.version) || progress.version < 0 || !Number.isSafeInteger(progress.current_source_version) || progress.current_source_version < 0
    || !Number.isFinite(progress.position_seconds) || progress.position_seconds < 0 || typeof progress.completed !== "boolean"
    || !TOOLS.has(progress.last_tool) || !progress.reading || typeof progress.reading !== "object" || Array.isArray(progress.reading)) {
    throw new Error("学习记录格式不正确，当前待保存记录仍保留。");
  }
  for (const [tool, position] of Object.entries(progress.reading)) {
    if (!["ai-summary", "overview"].includes(tool) || !position || typeof position.anchor_id !== "string" || !position.anchor_id
      || typeof position.anchor_label !== "string" || !Number.isSafeInteger(position.ordinal) || position.ordinal < 0
      || !Number.isFinite(position.offset_ratio) || position.offset_ratio < 0 || position.offset_ratio > 1
      || typeof position.content_version !== "string" || !position.content_version
      || !Number.isSafeInteger(position.source_version) || position.source_version < 0) throw new Error("阅读位置格式不正确，已保留本机待保存记录。");
  }
  return { scope: value.scope, progress };
}

export function createLearningProgressApi(api) {
  const path = (seriesId, videoId) => `/api/videos/${encodeURIComponent(seriesId)}/${encodeURIComponent(videoId)}/learning-progress`;
  return {
    resume: async () => normalizeLearningEnvelope(await api.fetchJson("/api/learning/resume")),
    get: async (seriesId, videoId) => normalizeLearningEnvelope(await api.fetchJson(path(seriesId, videoId))),
    update: async (seriesId, videoId, request, options = {}) => normalizeLearningEnvelope(await api.fetchJson(path(seriesId, videoId), {
      method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify(request), ...options,
    })),
  };
}
