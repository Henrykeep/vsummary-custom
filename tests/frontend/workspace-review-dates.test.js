import { afterEach, describe, expect, it, vi } from "vitest";
import { describeReviewDate, localReviewDateTime, localReviewTimeZone, parseLocalReviewDate, quickReviewDate } from "@workspace/workspace/model/reviewDates";

afterEach(() => vi.unstubAllEnvs());

describe("calendar-based review dates", () => {
  it("keeps 09:00 local time across month and year boundaries instead of adding a fixed millisecond day", () => {
    expect(localReviewDateTime(quickReviewDate(1, parseLocalReviewDate("2026-12-31T22:15")))).toBe("2027-01-01T09:00");
    expect(localReviewDateTime(quickReviewDate(3, parseLocalReviewDate("2028-02-27T23:30")))).toBe("2028-03-01T09:00");
    expect(localReviewDateTime(quickReviewDate(7, parseLocalReviewDate("2026-11-29T00:15")))).toBe("2026-12-06T09:00");
  });

  it("rejects invalid dates, ambiguous input formats and impossible clock values", () => {
    for (const value of ["", "2026-02-30T09:00", "2026-13-01T09:00", "2026-11-24T25:00", "2026-11-24T09:60", "2026-11-24", "0000-01-01T09:00"]) {
      expect(() => parseLocalReviewDate(value)).toThrow();
    }
    expect(() => quickReviewDate(0)).toThrow();
    expect(() => quickReviewDate(1, "invalid")).toThrow();
  });

  it("uses the machine's real local timezone for transport round trips and displays the zone explicitly", () => {
    const date = parseLocalReviewDate("2026-11-24T09:00");
    expect(localReviewDateTime(date.toISOString())).toBe("2026-11-24T09:00");
    expect(localReviewTimeZone()).toBeTruthy();
    expect(describeReviewDate(date)).toContain("2026");
    expect(describeReviewDate(date)).toContain("09:00");
    expect(describeReviewDate("invalid")).toBe("时间尚未确认");
  });

  it("rejects a missing DST clock time and schedules the next calendar morning at 09:00", () => {
    vi.stubEnv("TZ", "America/New_York");
    expect(new Date("2026-03-08T12:00:00Z").getTimezoneOffset()).toBe(240);
    expect(() => parseLocalReviewDate("2026-03-08T02:30")).toThrow(/本地时间不存在/);
    const before = parseLocalReviewDate("2026-03-07T09:00");
    const after = quickReviewDate(1, before);
    expect(localReviewDateTime(after)).toBe("2026-03-08T09:00");
    expect((after.getTime() - before.getTime()) / 3600000).toBe(23);
  });
});
