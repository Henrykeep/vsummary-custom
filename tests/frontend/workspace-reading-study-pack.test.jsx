import { act, cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { normalizeReadingMarkFilters, normalizeReadingMarksFacets, normalizeReadingStudyPack } from "@workspace/workspace/model/readingMarksApi";
import { useReadingMarks } from "@workspace/workspace/model/useReadingMarks";
import { WorkspaceReadingMarksPanel } from "@workspace/workspace/ui/views/WorkspaceReadingMarksPanel";

const runtime = vi.hoisted(() => ({ api: { fetchJson: vi.fn(), resourceUrl: (path) => path }, host: { features: {} }, copyText: vi.fn() }));
vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => runtime }));
vi.mock("@workspace/workspace/ui/shared/clipboard", () => ({ copyText: runtime.copyText }));

const scope = { workspace_id: "workspace-1", actor_id: "student" };
const filters = { series_id: null, video_id: null, kind: null, source_kind: null, q: "" };
const reference = { source_kind: "ai_summary", source_version: 3, content_version: `sha256:${"a".repeat(64)}`,
  note_id: null, anchor: "document-start", anchor_label: "DDS", ordinal: null, start_seconds: null, end_seconds: null };
const mark = { id: "5ef4ac9b-745d-43e8-8c7b-7bb4755e31b5", series_id: "series-a", video_id: "video-a", series_title: "机器人", video_title: "DDS",
  kind: "excerpt", title: "DDS摘录", quote: "保存选段的最后一行", version: 1, source_status: "current", reference };
const facets = { series: [{ series_id: "series-a", series_title: "机器人", total: 25 }, { series_id: "series-b", series_title: "网络", total: 20 }],
  sources: [{ source_kind: "ai_summary", total: 25 }, { source_kind: "manual_note", total: 20 }] };
const page = (changes = {}) => ({ scope, items: [mark], total: 45, page: 1, page_size: 20, has_more: true, facets, ...changes });
const deferred = () => {
  let resolve;
  const promise = new Promise((complete) => { resolve = complete; });
  return { promise, resolve };
};
const pack = (changes = {}) => {
  const id = "43e049b1-a2ca-4764-9a75-7d94df840ba0";
  const directory = `D:\\event\\vsummary\\data\\exports\\study-packs\\study-pack-20261122-020000-${id.replaceAll("-", "")}`;
  return { scope, export: { id, format_version: 1, created_at: "2026-11-22T02:00:00.123456+00:00", total: 45, complete: true, filters,
    directory, files: Object.fromEntries([["markdown", "study-pack.md"], ["json", "study-pack.json"], ["manifest", "manifest.json"]]
      .map(([kind, name]) => [kind, { name, path: `${directory}\\${name}`, bytes: 100, sha256: "b".repeat(64) }])), ...changes } };
};

beforeEach(() => {
  runtime.api.fetchJson.mockReset().mockResolvedValue(page());
  runtime.copyText.mockReset().mockResolvedValue(undefined);
  runtime.host = { features: {} };
  vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new Error("Unexpected real network request in reading-pack tests"))));
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe("strict private facets and complete study-pack response", () => {
  it("accepts full, bound, D-drive metadata without changing stored filter characters", () => {
    const expectedFilters = { ...filters, q: "100% path_a D:\\notes\\尾部" };
    expect(normalizeReadingStudyPack(pack({ filters: expectedFilters }), { scope, filters: expectedFilters }).export.total).toBe(45);
    expect(normalizeReadingMarkFilters({ q: "  中文尾部  " }).q).toBe("中文尾部");
    expect(normalizeReadingMarksFacets(facets)).toBe(facets);
  });

  it("rejects partial, foreign, oversized or malformed responses before showing paths", () => {
    for (const changes of [{ complete: false }, { complete: 1 }, { total: true }, { total: 50001 }, { format_version: true },
      { directory: "C:\\Users\\student\\Downloads" }, { created_at: "2026-11-22T02:00:00+08:00" }, { created_at: "2026-02-30T02:00:00Z" },
      { filters: { ...filters, page: 1 } }, { filters: { ...filters, q: " x " } }, { filters: { ...filters, q: null } }])
      expect(() => normalizeReadingStudyPack(pack(changes))).toThrow();
    expect(() => normalizeReadingStudyPack({ ...pack(), scope: { ...scope, actor_id: "another" } }, { scope })).toThrow();
    expect(() => normalizeReadingStudyPack(pack(), { filters: { ...filters, q: "different" } })).toThrow();
    expect(() => normalizeReadingStudyPack({ ...pack(), unexpected: true })).toThrow();
    for (const changes of [{ name: "other.json" }, { path: "D:\\event\\vsummary\\elsewhere.json" }, { bytes: true }, { bytes: 64 * 1024 ** 2 }, { sha256: "bad" }]) {
      const value = pack();
      value.export.files.json = { ...value.export.files.json, ...changes };
      expect(() => normalizeReadingStudyPack(value)).toThrow();
    }
    const missing = pack();
    delete missing.export.files.manifest;
    expect(() => normalizeReadingStudyPack(missing)).toThrow();
  });

  it("rejects duplicate or cross-contract facets and private request overrides", () => {
    for (const value of [{ ...facets, series: [...facets.series, facets.series[0]] }, { ...facets, sources: [{ source_kind: "agent_note", total: 1 }] },
      { ...facets, series: [{ ...facets.series[0], total: true }] }, { ...facets, actor_id: "another" }])
      expect(() => normalizeReadingMarksFacets(value)).toThrow();
    for (const value of [{ actor_id: "another" }, { page_size: 20 }, { source_kind: "agent_note" }, { q: true }, { q: "x".repeat(257) }])
      expect(() => normalizeReadingMarkFilters(value)).toThrow();
  });
});

describe("complete export hook with stale-owner protection", () => {
  it("exports all applied filters through the injected host, never loaded items or pagination", async () => {
    const exportStudyPack = vi.fn(async (request) => pack({ filters: request.filters }));
    const hook = renderHook(() => useReadingMarks({ api: runtime.api, exportAvailable: true, exportStudyPack }));
    await waitFor(() => expect(hook.result.current.scope).toEqual(scope));
    expect(exportStudyPack).not.toHaveBeenCalled();
    act(() => {
      hook.result.current.setKind("excerpt");
      hook.result.current.setCourseId("series-a");
      hook.result.current.setSourceKind("manual_note");
      hook.result.current.setQuery("  尾部  ");
    });
    await waitFor(() => expect(hook.result.current.loading).toBe(false));
    expect(new URL(runtime.api.fetchJson.mock.calls.at(-1)[0], "http://fixture").searchParams.toString())
      .toContain("series_id=series-a&kind=excerpt&source_kind=manual_note&q=%E5%B0%BE%E9%83%A8");
    await act(() => hook.result.current.exportAll());
    expect(exportStudyPack).toHaveBeenCalledExactlyOnceWith({ expected_workspace_id: "workspace-1", expected_actor_id: "student",
      filters: { ...filters, series_id: "series-a", kind: "excerpt", source_kind: "manual_note", q: "尾部" } }, { signal: expect.any(AbortSignal) });
    expect(hook.result.current.exportResult.total).toBe(45);
    expect(hook.result.current.items).toHaveLength(1);
    expect(runtime.api.fetchJson.mock.calls.every(([, options]) => !options?.method)).toBe(true);
    expect(fetch).not.toHaveBeenCalled();
  });

  it("aborts old filters and never displays a late export under new filters", async () => {
    const pending = deferred();
    const exportStudyPack = vi.fn(() => pending.promise);
    const hook = renderHook(() => useReadingMarks({ api: runtime.api, exportAvailable: true, exportStudyPack }));
    await waitFor(() => expect(hook.result.current.loading).toBe(false));
    let exporting;
    act(() => { exporting = hook.result.current.exportAll(); });
    expect(hook.result.current.exportPending).toBe(true);
    act(() => hook.result.current.setQuery("新筛选"));
    expect(exportStudyPack.mock.calls[0][1].signal.aborted).toBe(true);
    await act(async () => { pending.resolve(pack()); await exporting; });
    expect(hook.result.current.exportResult).toBeNull();
    expect(hook.result.current.q).toBe("新筛选");
  });

  it("clears paths and aborts work when the actor, API or host capability changes", async () => {
    const pending = deferred();
    const exportStudyPack = vi.fn().mockResolvedValueOnce(pack()).mockImplementationOnce(() => pending.promise);
    const hook = renderHook(({ scopeKey, exportAvailable, api }) => useReadingMarks({ api, scopeKey, exportAvailable, exportStudyPack }),
      { initialProps: { scopeKey: "workspace-1:student", exportAvailable: true, api: runtime.api } });
    await waitFor(() => expect(hook.result.current.loading).toBe(false));
    await act(() => hook.result.current.exportAll());
    expect(hook.result.current.exportResult).not.toBeNull();
    hook.rerender({ scopeKey: "workspace-1:student", exportAvailable: false, api: runtime.api });
    expect(hook.result.current.exportResult).toBeNull();
    hook.rerender({ scopeKey: "workspace-1:student", exportAvailable: true, api: runtime.api });
    let exporting;
    act(() => { exporting = hook.result.current.exportAll(); });
    const oldActions = hook.result.current;
    runtime.api.fetchJson.mockResolvedValue(page({ scope: { ...scope, actor_id: "another" }, items: [{ ...mark, title: "新账号" }] }));
    hook.rerender({ scopeKey: "workspace-1:another", exportAvailable: true, api: runtime.api });
    expect(hook.result.current.items).toEqual([]);
    expect(exportStudyPack.mock.calls[1][1].signal.aborted).toBe(true);
    await waitFor(() => expect(hook.result.current.scope.actor_id).toBe("another"));
    await act(async () => { pending.resolve(pack()); await exporting; });
    expect(hook.result.current.exportResult).toBeNull();
    await act(async () => {
      expect(await oldActions.exportAll()).toBe(false);
      expect(await oldActions.remove(mark)).toBe(false);
    });
    expect(exportStudyPack).toHaveBeenCalledTimes(2);
    const replacementApi = { fetchJson: vi.fn().mockResolvedValue(page({ scope: { ...scope, actor_id: "another" } })) };
    hook.rerender({ scopeKey: "workspace-1:another", exportAvailable: true, api: replacementApi });
    expect(hook.result.current.items).toEqual([]);
    await waitFor(() => expect(replacementApi.fetchJson).toHaveBeenCalledTimes(1));
  });

  it("requires both capability and callback and does not export before a verified list", async () => {
    const pending = deferred();
    runtime.api.fetchJson.mockReturnValue(pending.promise);
    const exportStudyPack = vi.fn();
    const hook = renderHook(({ exportAvailable, callback }) => useReadingMarks({ api: runtime.api, exportAvailable, exportStudyPack: callback }),
      { initialProps: { exportAvailable: false, callback: exportStudyPack } });
    await act(async () => expect(await hook.result.current.exportAll()).toBe(false));
    hook.rerender({ exportAvailable: true, callback: undefined });
    expect(hook.result.current.canExport).toBe(false);
    hook.rerender({ exportAvailable: true, callback: exportStudyPack });
    await act(async () => expect(await hook.result.current.exportAll()).toBe(false));
    expect(exportStudyPack).not.toHaveBeenCalled();
    await act(async () => pending.resolve(page()));
  });

  it("rejects saved callbacks when host capability or export implementation changes", async () => {
    const first = vi.fn().mockResolvedValue(pack());
    const second = vi.fn().mockResolvedValue(pack());
    const hook = renderHook(({ available, callback }) => useReadingMarks({ api: runtime.api, exportAvailable: available, exportStudyPack: callback }),
      { initialProps: { available: true, callback: first } });
    await waitFor(() => expect(hook.result.current.loading).toBe(false));
    const oldActions = hook.result.current;
    await act(() => oldActions.exportAll());
    hook.rerender({ available: true, callback: second });
    expect(hook.result.current.exportResult).toBeNull();
    await act(async () => expect(await oldActions.exportAll()).toBe(false));
    expect(first).toHaveBeenCalledTimes(1);
    const replacementActions = hook.result.current;
    hook.rerender({ available: false, callback: second });
    await act(async () => expect(await replacementActions.exportAll()).toBe(false));
    expect(second).not.toHaveBeenCalled();
  });

  it("does not use old actions when a refreshed response changes the actor without changing the scope key", async () => {
    const exportStudyPack = vi.fn().mockResolvedValue(pack());
    const hook = renderHook(() => useReadingMarks({ api: runtime.api, exportAvailable: true, exportStudyPack }));
    await waitFor(() => expect(hook.result.current.scope).toEqual(scope));
    const oldActions = hook.result.current;
    runtime.api.fetchJson.mockResolvedValue(page({ scope: { ...scope, actor_id: "another" } }));
    await act(() => hook.result.current.refresh());
    expect(hook.result.current.scope.actor_id).toBe("another");
    await act(async () => {
      expect(await oldActions.remove(mark)).toBe(false);
      expect(await oldActions.exportAll()).toBe(false);
    });
    expect(runtime.api.fetchJson).toHaveBeenCalledTimes(2);
    expect(exportStudyPack).not.toHaveBeenCalled();
  });

  it("guards double clicks and ignores late success after an explicit cancellation", async () => {
    const pending = deferred();
    const exportStudyPack = vi.fn(() => pending.promise);
    const hook = renderHook(() => useReadingMarks({ api: runtime.api, exportAvailable: true, exportStudyPack }));
    await waitFor(() => expect(hook.result.current.loading).toBe(false));
    let exporting;
    act(() => { exporting = hook.result.current.exportAll(); void hook.result.current.exportAll(); });
    expect(exportStudyPack).toHaveBeenCalledTimes(1);
    act(() => hook.result.current.cancelExport());
    expect(exportStudyPack.mock.calls[0][1].signal.aborted).toBe(true);
    expect(hook.result.current.exportError).toContain("已取消");
    await act(async () => { pending.resolve(pack()); await exporting; });
    expect(hook.result.current.exportResult).toBeNull();
  });

  it("does not accept a foreign response and keeps the saved list intact after failure", async () => {
    const exportStudyPack = vi.fn().mockResolvedValue({ ...pack(), scope: { ...scope, actor_id: "foreign" } });
    const hook = renderHook(() => useReadingMarks({ api: runtime.api, exportAvailable: true, exportStudyPack }));
    await waitFor(() => expect(hook.result.current.loading).toBe(false));
    await act(() => hook.result.current.exportAll());
    expect(hook.result.current.exportResult).toBeNull();
    expect(hook.result.current.exportError).toContain("路径不会展示");
    expect(hook.result.current.items).toEqual([mark]);
  });
});

describe("private reading organization and host-file export UI", () => {
  it("submits full-quote search explicitly and groups loaded records without extra reads", async () => {
    const tail = "原选段" + "正文".repeat(1000) + " 尾部关键词";
    const other = { ...mark, id: "another-mark", series_id: "series-b", series_title: "网络", video_id: "video-b", title: "网络摘录", quote: "手动笔记选段",
      reference: { ...reference, source_kind: "manual_note", note_id: "note-1" } };
    runtime.api.fetchJson.mockResolvedValue(page({ items: [{ ...mark, quote: tail }, other] }));
    render(<WorkspaceReadingMarksPanel />);
    await screen.findByText(tail);
    expect(screen.queryByRole("button", { name: /导出全部筛选/ })).not.toBeInTheDocument();
    fireEvent.change(screen.getByRole("textbox", { name: "搜索摘录标题和全文" }), { target: { value: "尾部关键词" } });
    expect(runtime.api.fetchJson).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    await waitFor(() => expect(runtime.api.fetchJson).toHaveBeenCalledTimes(2));
    expect(new URL(runtime.api.fetchJson.mock.calls[1][0], "http://fixture").searchParams.get("q")).toBe("尾部关键词");
    await screen.findByText(tail);
    fireEvent.click(screen.getByRole("button", { name: "筛选与整理" }));
    fireEvent.change(screen.getByLabelText("整理方式"), { target: { value: "course" } });
    expect(screen.getByRole("heading", { name: /机器人.*条已加载/ })).toBeVisible();
    expect(screen.getByRole("heading", { name: /网络.*条已加载/ })).toBeVisible();
    fireEvent.change(screen.getByLabelText("整理方式"), { target: { value: "source" } });
    expect(screen.getByRole("heading", { name: /AI 概括.*条已加载/ })).toBeVisible();
    expect(screen.getByRole("heading", { name: /手动笔记.*条已加载/ })).toBeVisible();
    expect(runtime.api.fetchJson).toHaveBeenCalledTimes(2);
    fireEvent.change(screen.getByLabelText("课程"), { target: { value: "series-b" } });
    await waitFor(() => expect(runtime.api.fetchJson).toHaveBeenCalledTimes(3));
    fireEvent.change(screen.getByLabelText("来源"), { target: { value: "manual_note" } });
    await waitFor(() => expect(runtime.api.fetchJson).toHaveBeenCalledTimes(4));
    const applied = new URL(runtime.api.fetchJson.mock.calls.at(-1)[0], "http://fixture").searchParams;
    expect(applied.get("series_id")).toBe("series-b");
    expect(applied.get("source_kind")).toBe("manual_note");
    expect(applied.get("q")).toBe("尾部关键词");
  });

  it("shows real project paths only after complete export and copies the full path", async () => {
    const exportStudyPack = vi.fn().mockResolvedValue(pack());
    runtime.host = { features: { studyPackExport: true }, exportStudyPack };
    render(<WorkspaceReadingMarksPanel />);
    await screen.findByText(mark.quote);
    expect(exportStudyPack).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "导出为文件" }));
    fireEvent.click(screen.getByRole("button", { name: /导出全部筛选结果/ }));
    expect(await screen.findByText(/已完整保存 45 条私有记录/)).toBeVisible();
    expect(screen.getByText(pack().export.files.json.path)).toBeVisible();
    expect(exportStudyPack.mock.calls[0][0]).toEqual({ expected_workspace_id: "workspace-1", expected_actor_id: "student", filters });
    fireEvent.click(screen.getByRole("button", { name: "复制JSON文件路径" }));
    await waitFor(() => expect(runtime.copyText).toHaveBeenCalledExactlyOnceWith(pack().export.files.json.path));
    expect(document.querySelector("a[download]")).toBeNull();
    fireEvent.change(screen.getByRole("textbox", { name: "搜索摘录标题和全文" }), { target: { value: "尚未提交" } });
    expect(screen.getByRole("button", { name: /导出全部筛选结果/ })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "搜索" }));
    await waitFor(() => expect(screen.queryByText(pack().export.directory)).not.toBeInTheDocument());
  });

  it("hides the export surface from Common or hosts missing the required callback", async () => {
    runtime.host = { features: { studyPackExport: true } };
    const mounted = render(<WorkspaceReadingMarksPanel />);
    await screen.findByText(mark.quote);
    expect(screen.queryByRole("button", { name: /导出全部筛选/ })).not.toBeInTheDocument();
    runtime.host = { features: {}, exportStudyPack: vi.fn() };
    mounted.rerender(<WorkspaceReadingMarksPanel />);
    expect(screen.queryByRole("button", { name: /导出全部筛选/ })).not.toBeInTheDocument();
    expect(runtime.host.exportStudyPack).not.toHaveBeenCalled();
  });
});
