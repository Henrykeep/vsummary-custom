export function localReviewTimeZone() {
  return Intl.DateTimeFormat().resolvedOptions().timeZone || "系统本地时区";
}

export function localReviewDateTime(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "";
  const pad = (number) => String(number).padStart(2, "0");
  return `${String(date.getFullYear()).padStart(4, "0")}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

export function parseLocalReviewDate(value) {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match) throw new Error("请选择完整的本地日期与时间。");
  const [year, month, day, hour, minute] = match.slice(1).map(Number);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) {
    throw new Error("日期或时间超出有效范围，请重新选择。");
  }
  const date = new Date(0);
  date.setFullYear(year, month - 1, day);
  date.setHours(hour, minute, 0, 0);
  if (!Number.isFinite(date.getTime()) || localReviewDateTime(date) !== value) {
    throw new Error("这个本地时间不存在，可能遇到夏令时切换或无效日期，请重新选择。");
  }
  return date;
}

export function quickReviewDate(days, now = new Date()) {
  const current = new Date(now);
  if (!Number.isSafeInteger(days) || days < 1 || days > 366 || !Number.isFinite(current.getTime())) {
    throw new Error("无法确定快捷复习日期，请手动选择时间。");
  }
  const calendar = new Date(0);
  calendar.setUTCFullYear(current.getFullYear(), current.getMonth(), current.getDate() + days);
  const pad = (number) => String(number).padStart(2, "0");
  return parseLocalReviewDate(`${String(calendar.getUTCFullYear()).padStart(4, "0")}-${pad(calendar.getUTCMonth() + 1)}-${pad(calendar.getUTCDate())}T09:00`);
}

export function describeReviewDate(value) {
  const date = new Date(value);
  if (!Number.isFinite(date.getTime())) return "时间尚未确认";
  return new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false, timeZoneName: "shortOffset" }).format(date);
}
