export function overviewReturnElement(document, chapterId, segmentIndex = null) {
  const chapter = [...(document?.querySelectorAll("[data-outline-chapter-id]") ?? [])]
    .find(element => element.dataset.outlineChapterId === chapterId);
  return Number.isInteger(segmentIndex)
    ? chapter?.querySelector(`[data-overview-segment-index="${segmentIndex}"]`) ?? null
    : chapter?.querySelector("[data-overview-chapter-title]") ?? null;
}

export function validOverviewReadingReturn(intent, content, chapters) {
  if (!intent || intent.kind !== "overview-reading-return" || intent.content !== content
    || !Array.isArray(intent.expandedChapterIds) || !Array.isArray(intent.transcriptScrollPositions)) return false;
  const chapter = chapters?.find(item => item.id === intent.chapterId);
  return Boolean(chapter && (intent.segmentIndex === null || Number.isInteger(intent.segmentIndex)
    && intent.segmentIndex >= 0 && intent.segmentIndex < chapter.transcript_segments.length));
}

export function captureOverviewReadingReturn({ document, container, content, chapterId, segmentIndex = null, expanded, lists }) {
  const target = overviewReturnElement(document, chapterId, segmentIndex);
  return {
    kind: "overview-reading-return", content, chapterId, segmentIndex,
    expandedChapterIds: [...expanded],
    scrollTop: container?.scrollTop ?? 0,
    targetOffset: target ? target.getBoundingClientRect().top - (container?.getBoundingClientRect().top ?? 0) : null,
    transcriptScrollPositions: [...lists.entries()].map(([id, list]) => [id, list.getScrollTop()]),
  };
}
