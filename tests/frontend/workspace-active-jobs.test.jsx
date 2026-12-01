import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useActiveVideoJobs } from "@workspace/workspace/model/useActiveVideoJobs";

const job = (id, status = "running") => ({ job_id: id, status, resource: { type: "video", id } });
const flush = async () => { await act(async () => { await Promise.resolve(); }); };
const advance = async (milliseconds = 5000) => { await act(async () => { await vi.advanceTimersByTimeAsync(milliseconds); }); };
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("active video tasks", () => {
  it("queries supported statuses, follows every total page and deduplicates status transitions", async () => {
    const entries = Array.from({ length: 57 }, (_, index) => job(`active-${index}`));
    const api = { loadJobs: vi.fn(async ({ status, offset, limit }) => status === "running"
      ? { total: entries.length, items: entries.slice(offset, offset + limit) }
      : { total: status === "cancelling" ? 1 : 0, items: status === "cancelling" ? [job("active-0", "cancelling")] : [] }) };
    const { result } = renderHook(() => useActiveVideoJobs(api, true));
    await flush();
    expect(result.current.jobs).toHaveLength(57);
    expect(result.current.jobs.find((item) => item.job_id === "active-0").status).toBe("cancelling");
    expect(api.loadJobs).toHaveBeenCalledWith({ status: "running", offset: 50, limit: 50 });
    expect(new Set(api.loadJobs.mock.calls.map(([query]) => query.status))).toEqual(new Set(["queued", "running", "retrying", "cancelling"]));
    expect(result.current.syncing).toBe(false);
  });

  it("keeps absent active tasks until GET confirms terminal and never trusts absence or stale list replay", async () => {
    let listed = true;
    let snapshot = job("old-active");
    const finished = vi.fn();
    const api = { loadJobs: vi.fn(async ({ status }) => ({ total: listed && status === "running" ? 1 : 0, items: listed && status === "running" ? [job("old-active")] : [] })), loadJob: vi.fn(async () => snapshot) };
    const { result } = renderHook(() => useActiveVideoJobs(api, true, finished));
    await flush();
    listed = false;
    await advance();
    expect(result.current.jobs).toHaveLength(1);
    expect(finished).not.toHaveBeenCalled();
    snapshot = job("old-active", "succeeded");
    await advance();
    expect(result.current.jobs).toEqual([]);
    expect(finished).toHaveBeenCalledOnce();
    listed = true;
    await advance(20000);
    expect(result.current.jobs).toEqual([]);
    expect(finished).toHaveBeenCalledOnce();
  });

  it("preserves tasks on missing-job 404 and partial pagination failure with an honest notice", async () => {
    let phase = 0;
    const finished = vi.fn();
    const api = { loadJobs: vi.fn(async ({ status, offset }) => {
      if (phase === 2 && status === "running" && offset) throw new Error("offline page");
      const items = status === "running" && phase !== 1 ? [job("retained")] : [];
      return { total: phase === 2 && status === "running" ? 70 : items.length, items };
    }), loadJob: vi.fn().mockRejectedValue(Object.assign(new Error("not visible"), { status: 404 })) };
    const { result } = renderHook(() => useActiveVideoJobs(api, true, finished));
    await flush();
    phase = 1;
    await advance();
    expect(result.current.jobs[0].verificationPending).toBe(true);
    expect(result.current.notice).toContain("暂不可核验");
    phase = 2;
    await advance(10000);
    expect(result.current.jobs).toHaveLength(1);
    expect(result.current.notice).toContain("尚未完整同步");
    expect(finished).not.toHaveBeenCalled();
  });

  it("ignores a late response after the workspace client changes", async () => {
    let resolveOld;
    const oldApi = { loadJobs: vi.fn(() => new Promise((resolve) => { resolveOld = resolve; })) };
    const newApi = { loadJobs: vi.fn(async ({ status }) => ({ total: status === "running" ? 1 : 0, items: status === "running" ? [job("new-job")] : [] })) };
    const { result, rerender } = renderHook(({ api }) => useActiveVideoJobs(api, true), { initialProps: { api: oldApi } });
    rerender({ api: newApi });
    await flush();
    await act(async () => resolveOld({ total: 1, items: [job("old-job")] }));
    expect(result.current.jobs.map((item) => item.job_id)).toEqual(["new-job"]);
  });
});
