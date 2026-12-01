import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createVisiblePoller } from "@workspace/shared/lib/visiblePoller";

let poller;
let visibility;
beforeEach(() => {
  vi.useFakeTimers();
  visibility = new EventTarget();
  visibility.hidden = false;
});
afterEach(() => {
  poller?.stop();
  vi.useRealTimers();
});

describe("visible adaptive polling", () => {
  it("polls once immediately and waits a full minute while idle", async () => {
    const read = vi.fn().mockResolvedValue({ status: "idle" });
    poller = createVisiblePoller({ read, visibility });
    await vi.advanceTimersByTimeAsync(59000);
    expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1000);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("preserves timely active updates and backs off after completion", async () => {
    const read = vi.fn().mockResolvedValueOnce({ status: "running" }).mockResolvedValue({ status: "idle" });
    poller = createVisiblePoller({ read, visibility, isActive: result => result.status === "running" });
    await vi.advanceTimersByTimeAsync(1000);
    expect(read).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(59000);
    expect(read).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it("pauses hidden pages and refreshes immediately when visible again", async () => {
    const read = vi.fn().mockResolvedValue({ status: "idle" });
    poller = createVisiblePoller({ read, visibility });
    await vi.advanceTimersByTimeAsync(0);
    visibility.hidden = true;
    visibility.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(300000);
    expect(read).toHaveBeenCalledTimes(1);
    visibility.hidden = false;
    visibility.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("does not start in a hidden page or overlap in-flight refreshes", async () => {
    visibility.hidden = true;
    let resolve;
    const read = vi.fn(() => new Promise(complete => { resolve = complete; }));
    poller = createVisiblePoller({ read, visibility });
    expect(read).not.toHaveBeenCalled();
    visibility.hidden = false;
    visibility.dispatchEvent(new Event("visibilitychange"));
    poller.refresh();
    poller.refresh();
    expect(read).toHaveBeenCalledTimes(1);
    resolve({ status: "idle" });
    await vi.advanceTimersByTimeAsync(0);
    expect(read).toHaveBeenCalledTimes(2);
  });

  it("ignores stale reads after disposal and stops retries", async () => {
    let resolve;
    const onResult = vi.fn();
    const read = vi.fn(() => new Promise(complete => { resolve = complete; }));
    poller = createVisiblePoller({ read, onResult, visibility });
    poller.stop();
    resolve({ status: "idle" });
    await vi.advanceTimersByTimeAsync(300000);
    visibility.dispatchEvent(new Event("visibilitychange"));
    expect(onResult).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it("reports failure and uses a bounded retry interval", async () => {
    const error = new Error("offline");
    const onError = vi.fn();
    const read = vi.fn().mockRejectedValueOnce(error).mockResolvedValue({ status: "idle" });
    poller = createVisiblePoller({ read, onError, visibility });
    await vi.advanceTimersByTimeAsync(14999);
    expect(onError).toHaveBeenCalledWith(error);
    expect(read).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(read).toHaveBeenCalledTimes(2);
  });
});
