import { act, renderHook } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { usePracticeTransferComparison } from "@workspace/workspace/model/usePracticeTransferComparison";
import { createPracticeTransferFixture } from "../fixtures/practiceTransferComparison";

function setup() {
  const fixture = createPracticeTransferFixture();
  const api = { loadPracticeSet: vi.fn().mockResolvedValue(fixture.originSet), loadPracticeAttempt: vi.fn().mockResolvedValue(fixture.originAttempt),
    generatePracticeVariants: vi.fn(), submitPracticeAttempt: vi.fn(), selectSet: vi.fn() };
  return { fixture, props: { ...fixture, api } };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((onResolve, onReject) => { resolve = onResolve; reject = onReject; });
  return { promise, resolve, reject };
}

describe("lazy learning transfer origin reads", () => {
  it("does not read until explicitly requested and never invokes a mutation", async () => {
    const { props } = setup();
    const { result } = renderHook(usePracticeTransferComparison, { initialProps: props });
    expect(result.current.status).toBe("idle");
    expect(result.current.canLoad).toBe(true);
    expect(props.api.loadPracticeSet).not.toHaveBeenCalled();
    await act(async () => { expect(await result.current.load()).toBe(true); });
    expect(props.api.loadPracticeSet).toHaveBeenCalledExactlyOnceWith("series", "video", "origin-set");
    expect(props.api.loadPracticeAttempt).toHaveBeenCalledExactlyOnceWith("series", "video", "origin-set", "origin-attempt");
    expect(result.current.status).toBe("ready");
    expect(props.api.generatePracticeVariants).not.toHaveBeenCalled();
    expect(props.api.submitPracticeAttempt).not.toHaveBeenCalled();
    expect(props.api.selectSet).not.toHaveBeenCalled();
  });

  it("coalesces concurrent clicks into one pair of GET reads", async () => {
    const { props, fixture } = setup();
    const response = deferred();
    props.api.loadPracticeSet.mockReturnValue(response.promise);
    const { result } = renderHook(usePracticeTransferComparison, { initialProps: props });
    let loading;
    act(() => { loading = result.current.load(); });
    expect(result.current.status).toBe("loading");
    await act(async () => { expect(await result.current.load()).toBe(false); });
    await act(async () => { response.resolve(fixture.originSet); await loading; });
    expect(props.api.loadPracticeSet).toHaveBeenCalledTimes(1);
    expect(props.api.loadPracticeAttempt).toHaveBeenCalledTimes(1);
    expect(result.current.status).toBe("ready");
  });

  it.each([401, 403, 404, 500, undefined])("keeps %s failures recoverable without generating replacement content", async (status) => {
    const { props } = setup();
    props.api.loadPracticeSet.mockRejectedValueOnce({ status, message: "PRIVATE_SERVER_DETAILS" });
    const { result } = renderHook(usePracticeTransferComparison, { initialProps: props });
    await act(async () => { expect(await result.current.load()).toBe(false); });
    expect(result.current.status).toBe("error");
    expect(result.current.error).not.toContain("PRIVATE_SERVER_DETAILS");
    expect(result.current.error).toContain(status === 404 ? "已删除" : [401, 403].includes(status) ? "权限" : "重新读取");
    await act(async () => { expect(await result.current.load()).toBe(true); });
    expect(result.current.status).toBe("ready");
    expect(props.api.submitPracticeAttempt).not.toHaveBeenCalled();
  });

  it("treats mismatched read responses as unavailable rather than replacing the requested origin", async () => {
    const { props, fixture } = setup();
    props.api.loadPracticeAttempt.mockResolvedValue({ ...fixture.originAttempt, id: "newer-origin-attempt" });
    const { result } = renderHook(usePracticeTransferComparison, { initialProps: props });
    await act(async () => { expect(await result.current.load()).toBe(false); });
    expect(result.current.status).toBe("error");
    expect(result.current.comparison.focuses).toEqual([]);
    expect(props.api.loadPracticeAttempt).toHaveBeenCalledTimes(1);
  });

  it.each(["api", "videoId", "seriesId", "practiceSet", "attempt", "owner"])("discards late successful data after %s changes", async (key) => {
    const { props, fixture } = setup();
    const response = deferred();
    props.api.loadPracticeSet.mockReturnValue(response.promise);
    const { result, rerender } = renderHook(usePracticeTransferComparison, { initialProps: props });
    let reading;
    act(() => { reading = result.current.load(); });
    const next = { ...props, [key]: key === "api" ? { ...props.api } : key === "videoId" || key === "seriesId" ? "another-scope"
      : key === "owner" ? { ...fixture.owner, actor_id: "another-student" } : structuredClone(props[key]) };
    rerender(next);
    expect(result.current.status).toBe("idle");
    await act(async () => { response.resolve(fixture.originSet); expect(await reading).toBe(false); });
    expect(result.current.status).toBe("idle");
    expect(result.current.comparison?.focuses).toEqual([]);
  });

  it.each(["api", "videoId", "owner"])("does not revive an A-to-B-to-A request when %s returns to its old value", async (key) => {
    const { props, fixture } = setup();
    const response = deferred();
    props.api.loadPracticeSet.mockReturnValue(response.promise);
    const { result, rerender } = renderHook(usePracticeTransferComparison, { initialProps: props });
    let reading;
    act(() => { reading = result.current.load(); });
    rerender({ ...props, [key]: key === "api" ? { ...props.api } : key === "owner" ? { ...props.owner, actor_id: "another-student" } : "another-video" });
    rerender(props);
    await act(async () => { response.resolve(fixture.originSet); expect(await reading).toBe(false); });
    expect(result.current.status).toBe("idle");
  });

  it("clears already loaded private answers when the owner changes on the same API", async () => {
    const { props } = setup();
    const { result, rerender } = renderHook(usePracticeTransferComparison, { initialProps: props });
    await act(async () => { await result.current.load(); });
    expect(result.current.comparison.focuses).toHaveLength(1);
    rerender({ ...props, owner: { ...props.owner, workspace_id: "another-workspace" } });
    expect(result.current.status).toBe("idle");
    expect(result.current.comparison.focuses).toEqual([]);
    expect(result.current.canLoad).toBe(false);
  });

  it("ignores late errors on a new scope", async () => {
    const { props } = setup();
    const response = deferred();
    props.api.loadPracticeSet.mockReturnValue(response.promise);
    const { result, rerender } = renderHook(usePracticeTransferComparison, { initialProps: props });
    let reading;
    act(() => { reading = result.current.load(); });
    rerender({ ...props, videoId: "another-video" });
    await act(async () => { response.reject({ status: 500 }); await reading; });
    expect(result.current.status).toBe("idle");
    expect(result.current.error).toBe("");
  });

  it("does not publish a late response after unmount", async () => {
    const { props, fixture } = setup();
    const response = deferred();
    props.api.loadPracticeSet.mockReturnValue(response.promise);
    const { result, unmount } = renderHook(usePracticeTransferComparison, { initialProps: props });
    let reading;
    act(() => { reading = result.current.load(); });
    unmount();
    response.resolve(fixture.originSet);
    expect(await reading).toBe(false);
  });

  it.each(["owner", "api", "currentScope", "links", "draft"])("does not issue any origin request when %s is unavailable", async (kind) => {
    const { props } = setup();
    if (kind === "owner") props.owner = null;
    if (kind === "api") delete props.api.loadPracticeAttempt;
    if (kind === "currentScope") delete props.attempt.scope;
    if (kind === "links") delete props.practiceSet.questions[0].variant;
    if (kind === "draft") props.attempt = null;
    const { result } = renderHook(usePracticeTransferComparison, { initialProps: props });
    expect(result.current.canLoad).toBe(false);
    await act(async () => { expect(await result.current.load()).toBe(false); });
    expect(props.api.loadPracticeSet).not.toHaveBeenCalled();
    expect(result.current.status).toBe("idle");
  });
});
