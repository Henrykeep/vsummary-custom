const PLACEHOLDER_TITLES = /^(?:source|video|summary|title|untitled|视频标题|课程标题|未命名|无标题)(?:\.[a-z0-9]+)?$/i;

export function meaningfulSummaryTitle(summaryTitle, videoTitle) {
  const title = typeof summaryTitle === "string" ? summaryTitle.trim() : "";
  if (!title || PLACEHOLDER_TITLES.test(title) || title === String(videoTitle ?? "").trim()) return "";
  return title;
}
