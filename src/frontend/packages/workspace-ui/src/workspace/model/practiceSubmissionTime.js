export const PRACTICE_SUBMISSION_TIME_NOTE = "时间按服务器创建任务编号的时刻记录，以本机时区显示，并非评阅完成时间。";

export function parsePracticeSubmissionTime(record) {
  if (record?.submission_time_source !== "job_id" || typeof record.submission_started_at !== "string") return null;
  const matched = record.submission_started_at.match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,6})?(Z|([+-])(\d{2}):(\d{2}))$/);
  if (!matched) return null;
  const [, yearText, monthText, dayText, hourText, minuteText, secondText, , , offsetHourText, offsetMinuteText] = matched;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const leap = year % 4 === 0 && (year % 100 !== 0 || year % 400 === 0);
  const daysInMonth = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][month - 1];
  if (!daysInMonth || day < 1 || day > daysInMonth || Number(hourText) > 23 || Number(minuteText) > 59 || Number(secondText) > 59
      || Number(offsetHourText ?? 0) > 23 || Number(offsetMinuteText ?? 0) > 59) return null;
  const instant = new Date(record.submission_started_at);
  return Number.isFinite(instant.getTime()) ? instant : null;
}

export function formatPracticeSubmissionTime(record, index, timeZone) {
  const instant = parsePracticeSubmissionTime(record);
  if (!instant) return `作答 ${index + 1} · 时间待核验`;
  return new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23", ...(timeZone ? { timeZone } : {}) }).format(instant);
}
