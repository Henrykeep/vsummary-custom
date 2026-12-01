const SOURCE_LABELS = { transcript: "逐字稿", structured_summary: "课程概览", ai_summary: "AI 概括", manual_note: "笔记" };

function timeLabel(seconds) {
  if (!Number.isFinite(seconds) || seconds < 0) return "";
  const minutes = Math.floor(seconds / 60);
  return `${minutes}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}

export function readingQuestionDraft(draft, selection, { seriesTitle, videoTitle }) {
  if (!selection?.quote || !SOURCE_LABELS[selection.sourceKind]) throw new Error("选段来源不完整，请重新选择正文。");
  const position = selection.sourceKind === "transcript"
    ? [timeLabel(selection.startSeconds), timeLabel(selection.endSeconds)].filter(Boolean).join("–")
    : selection.anchorLabel || selection.title || "正文";
  const block = ["请解释以下选段的关键概念和适用条件，并举一个例子。",
    `课程：${seriesTitle || selection.seriesId}`, `课节：${videoTitle || selection.videoId}`,
    `来源：${SOURCE_LABELS[selection.sourceKind]}${position ? ` · ${position}` : ""}`,
    "选段：", selection.quote].join("\n");
  const current = typeof draft === "string" ? draft : "";
  return current.includes(block) ? current : current ? `${current}\n\n${block}` : block;
}
