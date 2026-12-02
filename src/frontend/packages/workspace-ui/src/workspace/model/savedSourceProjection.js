import { formatRange, formatTimestamp } from "../../shared/lib/time";

function isPlainRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function nonEmptyText(value) {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function validInteger(value) {
  return typeof value === "number" && Number.isSafeInteger(value) ? value : null;
}

function readTimestampSeconds(segment, secondsKey, msKey) {
  const seconds = segment[secondsKey];
  if (typeof seconds === "number" && Number.isFinite(seconds) && seconds >= 0) {
    return seconds;
  }
  const milliseconds = segment[msKey];
  if (typeof milliseconds === "number" && Number.isFinite(milliseconds) && milliseconds >= 0) {
    return milliseconds / 1000;
  }
  return null;
}

function formatTimeSpan(startSeconds, endSeconds) {
  if (startSeconds === null) return null;
  if (endSeconds !== null && endSeconds > startSeconds) {
    return formatRange(startSeconds, endSeconds);
  }
  return formatTimestamp(startSeconds);
}

/**
 * Pure read-only reading projection of a frozen practice `source_snapshot`.
 *
 * Guarantees:
 * - Never mutates `sourceSnapshot` or any nested segment/property.
 * - Returns `null` whenever `referenceVisible !== true` (never breaks unanswered masking).
 * - Produces inert display metadata only (never emits navigation/seek URLs or callbacks).
 */
export function projectSavedSourceSnapshot(sourceSnapshot, { referenceVisible = false, fallbackCourseTitle = "" } = {}) {
  if (referenceVisible !== true || !isPlainRecord(sourceSnapshot)) {
    return null;
  }

  const snapshotTitle = nonEmptyText(sourceSnapshot.title)
    ?? nonEmptyText(sourceSnapshot.video_title)
    ?? nonEmptyText(sourceSnapshot.series_title);
  const fallbackTitle = nonEmptyText(fallbackCourseTitle);
  const courseTitle = snapshotTitle ?? fallbackTitle ?? null;
  const courseTitleSource = snapshotTitle ? "snapshot" : fallbackTitle ? "practice_fallback" : "missing";

  const rawSeriesTitle = nonEmptyText(sourceSnapshot.series_title);
  const seriesTitle = rawSeriesTitle && rawSeriesTitle !== courseTitle ? rawSeriesTitle : null;

  const sourceVersion = validInteger(sourceSnapshot.source_version);
  const transcriptVersion = validInteger(sourceSnapshot.transcript_version);
  const contentVersion = validInteger(sourceSnapshot.content_version);
  const rangeIncludesBoundarySegments = sourceSnapshot.range_includes_boundary_segments === true;

  const rawSegments = Array.isArray(sourceSnapshot.segments) ? sourceSnapshot.segments : [];
  const segments = [];
  let skippedSegmentCount = 0;
  let earliestStart = null;
  let latestEnd = null;

  for (let index = 0; index < rawSegments.length; index += 1) {
    const entry = rawSegments[index];
    if (!isPlainRecord(entry) || typeof entry.text !== "string") {
      skippedSegmentCount += 1;
      continue;
    }
    const startSeconds = readTimestampSeconds(entry, "start_seconds", "start_ms");
    const rawEndSeconds = readTimestampSeconds(entry, "end_seconds", "end_ms");
    const endSeconds = startSeconds !== null && rawEndSeconds !== null && rawEndSeconds >= startSeconds
      ? rawEndSeconds
      : null;

    if (startSeconds !== null) {
      earliestStart = earliestStart === null ? startSeconds : Math.min(earliestStart, startSeconds);
      const effectiveEnd = endSeconds ?? startSeconds;
      latestEnd = latestEnd === null ? effectiveEnd : Math.max(latestEnd, effectiveEnd);
    }

    segments.push({
      key: `${nonEmptyText(entry.id) ?? "segment"}-${index}`,
      index: segments.length + 1,
      id: nonEmptyText(entry.id),
      text: entry.text,
      startSeconds,
      endSeconds,
      timeLabel: formatTimeSpan(startSeconds, endSeconds),
    });
  }

  const timeRange = earliestStart !== null
    ? {
        startSeconds: earliestStart,
        endSeconds: latestEnd,
        label: formatTimeSpan(earliestStart, latestEnd),
      }
    : null;

  return {
    courseTitle,
    courseTitleSource,
    seriesTitle,
    sourceVersion,
    transcriptVersion,
    contentVersion,
    rangeIncludesBoundarySegments,
    timeRange,
    segments,
    segmentCount: segments.length,
    skippedSegmentCount,
    degraded: segments.length === 0,
  };
}
