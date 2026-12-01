const TASK_TOOLS = {
  generate_summary: "ai-summary",
  generate_transcript: "overview",
  process_agent_video: "ai-summary",
  download_linked_video: "preview",
  generate_video_ai_summary: "ai-summary",
  generate_ai_summary: "ai-summary",
  generate_video_practice: "practice",
  grade_video_practice: "practice",
  generate_mindmap: "mindmap",
  generate_video_mindmap: "mindmap",
  generate_knowledge_cards: "knowledge-cards",
  generate_video_knowledge_cards: "knowledge-cards",
};

export function savedTaskNavigation(resource, mediaPreviewEnabled = true) {
  const task = resource.task ?? {};
  if (!resource.videoId) return { ...resource, toolId: task.operation === "generate_series_mindmap" ? "series-mindmap" : "series-overview" };
  let toolId = TASK_TOOLS[task.operation] ?? "overview";
  if (toolId === "preview" && !mediaPreviewEnabled) toolId = "overview";
  const reference = task.result_reference;
  const practiceEntry = toolId === "practice" && task.status === "succeeded" && reference?.set_id
    ? { setId: reference.set_id, attemptId: reference.attempt_id ?? null, mode: reference.attempt_id ? "history" : "draft" }
    : null;
  return { ...resource, toolId, practiceEntry };
}

export function savedSearchNavigation(result, query = "") {
  const sourceKind = result.source_kind;
  const toolId = sourceKind === "ai_summary" ? "ai-summary" : sourceKind === "manual_note" ? "notes" : "overview";
  const startSeconds = Number.isFinite(result.start_ms) && result.start_ms >= 0 ? result.start_ms / 1000 : null;
  const endSeconds = Number.isFinite(result.end_ms) && result.end_ms >= result.start_ms ? result.end_ms / 1000 : null;
  const readingReference = { sourceKind, anchor: result.anchor ?? null, startSeconds, endSeconds,
    noteId: result.note_id ?? null, sourceVersion: result.source_version ?? null, matchedText: result.excerpt ?? "",
    field: result.reference?.field ?? null, ordinal: result.reference?.ordinal ?? null,
    segmentId: result.reference?.segment_id ?? null, matchOffset: result.reference?.match_offset ?? null,
    excerptOffset: result.reference?.excerpt_offset ?? null, partId: result.reference?.part_id ?? null,
    searchResult: result, searchQuery: query };
  return { seriesId: result.series_id, videoId: result.video_id ?? null, toolId: result.video_id ? toolId : "series-overview",
    readingReference,
    reference: sourceKind === "transcript" && startSeconds !== null
      ? { videoId: result.video_id, seconds: startSeconds, endSeconds, matchedText: result.excerpt ?? "" } : null };
}

export function savedReadingMarkNavigation(reference) {
  const toolId = reference.sourceKind === "ai_summary" ? "ai-summary" : reference.sourceKind === "manual_note" ? "notes" : "overview";
  return { seriesId: reference.seriesId, videoId: reference.videoId, toolId, readingReference: reference,
    reference: reference.sourceKind === "transcript" && Number.isFinite(reference.startSeconds)
      ? { videoId: reference.videoId, seconds: reference.startSeconds, endSeconds: reference.endSeconds, matchedText: reference.matchedText } : null };
}

export function findSavedNavigationTarget(library, target) {
  const series = target?.seriesId ? library?.series?.find((course) => course.id === target.seriesId)
    : library?.series?.find((course) => target?.videoId && course.videos?.some(lesson => lesson.id === target.videoId));
  if (!series) return null;
  const video = target.videoId ? series.videos?.find((lesson) => lesson.id === target.videoId) : null;
  return target.videoId && !video ? null : { series, video };
}
