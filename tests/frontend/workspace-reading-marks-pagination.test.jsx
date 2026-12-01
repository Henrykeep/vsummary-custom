import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { useReadingMarks } from "@workspace/workspace/model/useReadingMarks";

const scope = { workspace_id: "workspace-1", actor_id: "student" };
const reference = { source_kind: "ai_summary", source_version: 3, content_version: `sha256:${"a".repeat(64)}`,
  note_id: null, anchor: "document-start", anchor_label: "DDS", ordinal: null, start_seconds: null, end_seconds: null };
const recordsFrom = (count) => Array.from({ length: count }, (value, index) => ({
  id: `00000000-0000-4000-8000-${String(index + 1).padStart(12, "0")}`, series_id: "series-a", video_id: "video-a",
  series_title: "机器人", video_title: "DDS", kind: "excerpt", title: `记录 ${index + 1}`, quote: `完整选段 ${index + 1}`,
  version: 1, source_status: "current", reference,
}));
const pageFrom = (records, page = 1, owner = scope) => ({ scope: owner, items: records.slice((page - 1) * 20, page * 20),
  total: records.length, page, page_size: 20, has_more: page * 20 < records.length,
  facets: { series: records.length ? [{ series_id: "series-a", series_title: "机器人", total: records.length }] : [],
    sources: records.length ? [{ source_kind: "ai_summary", total: records.length }] : [] } });
const deferred = () => {
  let resolve;
  const promise = new Promise((complete) => { resolve = complete; });
  return { promise, resolve };
};
const fixture = (count, { loseDeleteResponse = false } = {}) => {
  let records = recordsFrom(count);
  const api = { fetchJson: vi.fn(async (path, options = {}) => {
    const url = new URL(path, "http://fixture");
    if (options.method === "DELETE") {
      const identifier = url.pathname.split("/").at(-1);
      records = records.filter((record) => record.id !== identifier);
      if (loseDeleteResponse) throw new TypeError("删除响应丢失，请重新读取列表核对。");
      return { scope, deleted_id: identifier };
    }
    return pageFrom(records, Number(url.searchParams.get("page") || 1));
  }) };
  return { api, records: () => records };
};
const readPages = (api) => api.fetchJson.mock.calls.filter(([, options]) => options.method !== "DELETE")
  .map(([path]) => Number(new URL(path, "http://fixture").searchParams.get("page")));

beforeEach(() => vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("Unexpected real network request in reading pagination tests")))));
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("confirmed deletion rebases every loaded offset page", () => {
  it.each([[20, 21], [40, 41]])("fills the shifted tail after deleting from %i loaded of %i records", async (loaded, total) => {
    const runtime = fixture(total);
    const hook = renderHook(() => useReadingMarks({ api: runtime.api }));
    await waitFor(() => expect(hook.result.current.items).toHaveLength(20));
    if (loaded === 40) await act(() => hook.result.current.loadMore());
    const target = hook.result.current.items[0];
    const tail = runtime.records().at(-1);
    runtime.api.fetchJson.mockClear();

    await act(async () => expect(await hook.result.current.remove(target)).toBe(true));

    expect(readPages(runtime.api)).toEqual(loaded === 20 ? [1] : [1, 2]);
    expect(hook.result.current.items).toEqual(runtime.records());
    expect(hook.result.current.items.at(-1)).toEqual(tail);
    expect(hook.result.current.total).toBe(total - 1);
    expect(hook.result.current.page).toBe(loaded / 20);
    expect(hook.result.current.hasMore).toBe(false);
    expect(hook.result.current.facets.sources[0].total).toBe(total - 1);
    expect(hook.result.current.removing).toBeNull();
    expect(fetch).not.toHaveBeenCalled();
  });

  it.each([[20, 22], [40, 42]])("does not skip the next offset after refilling %i loaded of %i records", async (loaded, total) => {
    const runtime = fixture(total);
    const hook = renderHook(() => useReadingMarks({ api: runtime.api }));
    await waitFor(() => expect(hook.result.current.items).toHaveLength(20));
    if (loaded === 40) await act(() => hook.result.current.loadMore());

    await act(() => hook.result.current.remove(hook.result.current.items[0]));
    expect(hook.result.current.items).toEqual(runtime.records().slice(0, loaded));
    expect(hook.result.current.hasMore).toBe(true);
    await act(() => hook.result.current.loadMore());

    expect(hook.result.current.items).toEqual(runtime.records());
    expect(hook.result.current.hasMore).toBe(false);
    expect(new Set(hook.result.current.items.map((record) => record.id)).size).toBe(total - 1);
  });

  it("stops at the earlier final page when a fully loaded second page becomes empty", async () => {
    const runtime = fixture(21);
    const hook = renderHook(() => useReadingMarks({ api: runtime.api }));
    await waitFor(() => expect(hook.result.current.items).toHaveLength(20));
    await act(() => hook.result.current.loadMore());
    expect(hook.result.current.items).toHaveLength(21);
    runtime.api.fetchJson.mockClear();

    await act(() => hook.result.current.remove(hook.result.current.items[0]));

    expect(readPages(runtime.api)).toEqual([1]);
    expect(hook.result.current.items).toEqual(runtime.records());
    expect(hook.result.current.page).toBe(1);
    expect(hook.result.current.hasMore).toBe(false);
  });
});

describe("unconfirmed deletion and failed range reads", () => {
  it("never guesses success or repeats a DELETE after losing its response", async () => {
    const runtime = fixture(41, { loseDeleteResponse: true });
    const hook = renderHook(() => useReadingMarks({ api: runtime.api }));
    await waitFor(() => expect(hook.result.current.items).toHaveLength(20));
    await act(() => hook.result.current.loadMore());
    const saved = hook.result.current;
    runtime.api.fetchJson.mockClear();

    await act(async () => expect(await hook.result.current.remove(saved.items[0])).toBe(false));

    expect(hook.result.current.items).toEqual(saved.items);
    expect(hook.result.current.total).toBe(41);
    expect(hook.result.current.facets).toEqual(saved.facets);
    expect(hook.result.current.error).toMatch(/删除响应丢失/);
    expect(hook.result.current.removing).toBeNull();
    expect(runtime.api.fetchJson).toHaveBeenCalledTimes(1);
    await act(async () => expect(await hook.result.current.loadMore()).toBe(false));
    expect(runtime.api.fetchJson).toHaveBeenCalledTimes(1);

    await act(() => hook.result.current.refresh());
    await act(() => hook.result.current.loadMore());
    expect(hook.result.current.items).toEqual(runtime.records());
    expect(hook.result.current.total).toBe(40);
    expect(runtime.api.fetchJson.mock.calls.filter(([, options]) => options.method === "DELETE")).toHaveLength(1);
  });

  it("keeps a confirmed deletion but blocks stale offsets until a failed refill is explicitly reread", async () => {
    const runtime = fixture(21);
    const hook = renderHook(() => useReadingMarks({ api: runtime.api }));
    await waitFor(() => expect(hook.result.current.items).toHaveLength(20));
    const target = hook.result.current.items[0];
    runtime.api.fetchJson.mockResolvedValueOnce({ scope, deleted_id: target.id }).mockRejectedValueOnce(new TypeError("列表响应丢失"));

    await act(async () => expect(await hook.result.current.remove(target)).toBe(true));

    expect(hook.result.current.items).toHaveLength(19);
    expect(hook.result.current.items.some((record) => record.id === target.id)).toBe(false);
    expect(hook.result.current.error).toMatch(/摘录已删除，但列表尚未重新读取.*列表响应丢失/);
    const attempts = runtime.api.fetchJson.mock.calls.length;
    await act(async () => expect(await hook.result.current.loadMore()).toBe(false));
    expect(runtime.api.fetchJson).toHaveBeenCalledTimes(attempts);
    runtime.api.fetchJson.mockResolvedValue(pageFrom(runtime.records().filter((record) => record.id !== target.id)));
    await act(() => hook.result.current.refresh());
    expect(hook.result.current.items).toHaveLength(20);
    expect(hook.result.current.total).toBe(20);
    expect(hook.result.current.hasMore).toBe(false);
    expect(hook.result.current.error).toBe("");
  });

  it("does not merge a different actor returned while refilling the deleted owner's pages", async () => {
    const runtime = fixture(21);
    const hook = renderHook(() => useReadingMarks({ api: runtime.api }));
    await waitFor(() => expect(hook.result.current.items).toHaveLength(20));
    const target = hook.result.current.items[0];
    const foreign = pageFrom([{ ...target, id: "foreign-mark", title: "别人的摘录" }], 1, { ...scope, actor_id: "another" });
    runtime.api.fetchJson.mockResolvedValueOnce({ scope, deleted_id: target.id }).mockResolvedValueOnce(foreign);

    await act(() => hook.result.current.remove(target));

    expect(hook.result.current.scope).toEqual(scope);
    expect(hook.result.current.items.every((record) => record.id !== "foreign-mark")).toBe(true);
    expect(hook.result.current.error).toMatch(/当前账号已变化/);
    await act(async () => expect(await hook.result.current.loadMore()).toBe(false));
  });
});

describe("late deletion and refill responses remain owner-bound", () => {
  it.each(["actor", "filter", "api"])("discards a late DELETE after the %s changes without starting an old refill", async (change) => {
    const runtime = fixture(21);
    const pending = deferred();
    const hook = renderHook(({ api, scopeKey }) => useReadingMarks({ api, scopeKey }),
      { initialProps: { api: runtime.api, scopeKey: "workspace-1:student" } });
    await waitFor(() => expect(hook.result.current.items).toHaveLength(20));
    const target = hook.result.current.items[0];
    runtime.api.fetchJson.mockImplementationOnce(() => pending.promise);
    let removing;
    act(() => { removing = hook.result.current.remove(target); });
    const deletionSignal = runtime.api.fetchJson.mock.calls.at(-1)[1].signal;
    const nextScope = change === "actor" ? { ...scope, actor_id: "another" } : scope;
    const next = pageFrom([{ ...target, id: "new-mark", title: "新视图" }], 1, nextScope);
    const nextApi = change === "api" ? { fetchJson: vi.fn().mockResolvedValue(next) } : runtime.api;
    runtime.api.fetchJson.mockResolvedValue(next);
    if (change === "filter") act(() => hook.result.current.setQuery("新筛选"));
    else hook.rerender({ api: nextApi, scopeKey: change === "actor" ? "workspace-1:another" : "workspace-1:student" });
    expect(deletionSignal.aborted).toBe(true);
    await waitFor(() => expect(hook.result.current.items[0]?.id).toBe("new-mark"));
    const attempts = runtime.api.fetchJson.mock.calls.length;

    await act(async () => { pending.resolve({ scope, deleted_id: target.id }); expect(await removing).toBe(false); });

    expect(runtime.api.fetchJson).toHaveBeenCalledTimes(attempts);
    expect(hook.result.current.items).toEqual(next.items);
    expect(hook.result.current.scope).toEqual(nextScope);
    expect(hook.result.current.error).toBe("");
    expect(hook.result.current.removing).toBeNull();
  });

  it.each(["actor", "filter", "api"])("aborts a pending loaded-range refill after the %s changes", async (change) => {
    const runtime = fixture(41);
    const pending = deferred();
    const hook = renderHook(({ api, scopeKey }) => useReadingMarks({ api, scopeKey }),
      { initialProps: { api: runtime.api, scopeKey: "workspace-1:student" } });
    await waitFor(() => expect(hook.result.current.items).toHaveLength(20));
    await act(() => hook.result.current.loadMore());
    const target = hook.result.current.items[0];
    runtime.api.fetchJson.mockResolvedValueOnce({ scope, deleted_id: target.id }).mockImplementationOnce(() => pending.promise);
    let removing;
    act(() => { removing = hook.result.current.remove(target); });
    await waitFor(() => expect(hook.result.current.loading).toBe(true));
    const refillSignal = runtime.api.fetchJson.mock.calls.at(-1)[1].signal;
    await act(async () => {
      expect(await hook.result.current.remove(hook.result.current.items[0])).toBe(false);
      expect(await hook.result.current.loadMore()).toBe(false);
      expect(await hook.result.current.refresh()).toBe(false);
    });
    const nextScope = change === "actor" ? { ...scope, actor_id: "another" } : scope;
    const next = pageFrom([{ ...target, id: "new-mark", title: "新视图" }], 1, nextScope);
    const nextApi = change === "api" ? { fetchJson: vi.fn().mockResolvedValue(next) } : runtime.api;
    runtime.api.fetchJson.mockResolvedValue(next);
    if (change === "filter") act(() => hook.result.current.setQuery("新筛选"));
    else hook.rerender({ api: nextApi, scopeKey: change === "actor" ? "workspace-1:another" : "workspace-1:student" });
    expect(refillSignal.aborted).toBe(true);
    await waitFor(() => expect(hook.result.current.items[0]?.id).toBe("new-mark"));
    const attempts = runtime.api.fetchJson.mock.calls.length;

    await act(async () => { pending.resolve(pageFrom(runtime.records())); expect(await removing).toBe(false); });

    expect(runtime.api.fetchJson).toHaveBeenCalledTimes(attempts);
    expect(hook.result.current.items).toEqual(next.items);
    expect(hook.result.current.scope).toEqual(nextScope);
    expect(hook.result.current.error).toBe("");
    expect(hook.result.current.removing).toBeNull();
    expect(hook.result.current.q).toBe(change === "filter" ? "新筛选" : "");
  });
});
