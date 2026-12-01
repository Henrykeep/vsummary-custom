import { describe, expect, it } from "vitest";
import { formatPracticeSubmissionTime, parsePracticeSubmissionTime } from "@workspace/workspace/model/practiceSubmissionTime";

const trusted = (value) => ({ submission_time_source: "job_id", submission_started_at: value });

describe("practice submission time", () => {
  it("converts a trusted offset timestamp into the requested local zone without reinterpreting legacy creation time", () => {
    const record = { ...trusted("2026-11-20T03:04:05.123000+00:00"), created_at: "2026-11-20T11:04:05" };
    expect(parsePracticeSubmissionTime(record).toISOString()).toBe("2026-11-20T03:04:05.123Z");
    expect(formatPracticeSubmissionTime(record, 0, "Asia/Shanghai")).toBe("2026/11/20 11:04:05");
    expect(formatPracticeSubmissionTime(record, 0, "America/Los_Angeles")).toBe("2026/11/19 19:04:05");
    expect(formatPracticeSubmissionTime(trusted("2026-11-20T11:04:05+08:00"), 0, "UTC")).toBe("2026/11/20 03:04:05");
  });

  it("uses the machine timezone by default", () => {
    const record = trusted("2026-11-20T03:04:05Z");
    const local = new Intl.DateTimeFormat("zh-CN", { year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit", hourCycle: "h23" }).format(new Date(record.submission_started_at));
    expect(formatPracticeSubmissionTime(record, 0)).toBe(local);
  });

  it.each([null, "", "invalid", "2026-11-20T03:04:05", "2026-02-30T03:04:05+00:00", "2026-11-20T24:00:00+00:00", "2026-11-20T03:04:05+25:00"])("labels invalid or timezone-less time %s for verification instead of guessing", (value) => {
    expect(parsePracticeSubmissionTime(trusted(value))).toBeNull();
    expect(formatPracticeSubmissionTime(trusted(value), 2, "Asia/Shanghai")).toBe("作答 3 · 时间待核验");
  });

  it("never trusts old API creation time or missing provenance", () => {
    for (const record of [{ created_at: "2026-11-20T11:04:05Z" }, { submission_started_at: "2026-11-20T03:04:05Z" }, { ...trusted("2026-11-20T03:04:05Z"), submission_time_source: "unknown" }]) {
      expect(formatPracticeSubmissionTime(record, 0, "Asia/Shanghai")).toBe("作答 1 · 时间待核验");
    }
  });
});
