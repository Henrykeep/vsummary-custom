export function getPracticeDurationSeconds(durationSeconds) {
  return Number.isFinite(durationSeconds) && durationSeconds > 0 ? durationSeconds : null;
}

export function getDefaultPracticeRangeEnd(durationSeconds) {
  return Math.min(300, getPracticeDurationSeconds(durationSeconds) ?? 300);
}

function parseRangeSeconds(value) {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return null;
  const seconds = Number(value);
  return Number.isFinite(seconds) ? seconds : null;
}

export function formatPracticeTimestamp(value) {
  const seconds = parseRangeSeconds(value);
  if (seconds == null || seconds < 0) return null;
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const remainder = total % 60;
  const pad = (part) => String(part).padStart(2, "0");
  return hours > 0 ? `${hours}:${pad(minutes)}:${pad(remainder)}` : `${pad(minutes)}:${pad(remainder)}`;
}

export function getPracticeRangeError(options, durationSeconds) {
  const hasStart = options.start_seconds != null;
  const hasEnd = options.end_seconds != null;
  if (!hasStart && !hasEnd) return "";
  const start = hasStart ? parseRangeSeconds(options.start_seconds) : 0;
  const end = hasEnd ? parseRangeSeconds(options.end_seconds) : null;
  if (start == null || hasEnd && end == null) return "请输入有效的开始和结束时间。";
  if (start < 0) return "开始时间不能为负数。";
  if (end != null && end <= start) return "结束时间需要大于开始时间。";
  const duration = getPracticeDurationSeconds(durationSeconds);
  if (duration != null && start >= duration) return `开始时间必须小于视频总时长（${duration} 秒）。`;
  if (duration != null && end != null && end > duration) return `结束时间不能超过视频总时长（${duration} 秒）。`;
  return "";
}
