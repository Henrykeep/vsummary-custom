import { useRef, useState } from "react";
import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createWorkspaceSearchApi, normalizeWorkspaceSearchQuery } from "@workspace/workspace/model/workspaceSearchApi";
import { useWorkspaceSearch } from "@workspace/workspace/model/useWorkspaceSearch";
import { WorkspaceSearchDialog } from "@workspace/workspace/ui/WorkspaceSearchDialog";

function deferred() {
  let resolve, reject;
  const promise = new Promise((accept, decline) => { resolve = accept; reject = decline; });
  return { promise, resolve, reject };
}

function match(id = "one", excerpt = "真实原文片段", sourceKind = "transcript") {
  return { id, source_kind: sourceKind, title: `来源 ${id}`, series_id: "series-1", series_title: "中文课程",
    video_id: "video-1", video_title: "课程视频", excerpt, anchor: "chapter-1", start_ms: 100000, end_ms: 120000,
    note_id: sourceKind === "manual_note" ? id : null, source_version: 3,
    reference: { field: sourceKind === "transcript" ? "segments.text" : "content", ordinal: sourceKind === "transcript" ? 1 : null,
      segment_id: sourceKind === "transcript" ? "segment-1" : null, part_id: sourceKind === "transcript" ? "segment-1" : "content",
      match_offset: 100, excerpt_offset: 36 } };
}

function response(query, { page = 1, pageSize = 20, results = [match()], total = results.length, hasMore = page * pageSize < total } = {}) {
  return { workspace_id: "workspace-1", actor_id: "student", query: normalizeWorkspaceSearchQuery(query),
    page, page_size: pageSize, total, has_more: hasMore, results };
}

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(function () {
    return this.hidden || this.closest("[hidden]") ? null : this.parentElement;
  });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe("full-text search transport", () => {
  it("normalizes multi-keyword queries and forwards encoded literal text, pagination and AbortSignal", async () => {
    const controller = new AbortController();
    const fetchJson = vi.fn().mockResolvedValue(response("中文 100%_safe!", { page: 2, pageSize: 7 }));
    const api = createWorkspaceSearchApi(fetchJson);
    await api.searchWorkspace({ query: " 中文\n 100%_safe! ", page: 2, pageSize: 7, signal: controller.signal });
    const [url, options] = fetchJson.mock.calls[0];
    const parsed = new URL(url, "http://localhost");
    expect(parsed.pathname).toBe("/api/workspace/search");
    expect(parsed.searchParams.get("q")).toBe("中文 100%_safe!");
    expect(parsed.searchParams.get("page")).toBe("2");
    expect(parsed.searchParams.get("page_size")).toBe("7");
    expect(options.signal).toBe(controller.signal);
  });

  it("rejects malformed or mismatched responses instead of fabricating empty success", async () => {
    for (const payload of [null, response("旧查询"), { ...response("新查询"), total: -1 },
      { ...response("新查询"), results: [{ ...match(), source_kind: "agent_private_note" }] }]) {
      const api = createWorkspaceSearchApi(vi.fn().mockResolvedValue(payload));
      await expect(api.searchWorkspace({ query: "新查询" })).rejects.toThrow("检索响应");
    }
  });

  it("preserves aborted and unavailable HTTP failures without any AI fallback", async () => {
    const failure = Object.assign(new Error("Aborted"), { name: "AbortError" });
    const fetchJson = vi.fn().mockRejectedValue(failure);
    await expect(createWorkspaceSearchApi(fetchJson).searchWorkspace({ query: "字幕" })).rejects.toBe(failure);
    expect(fetchJson).toHaveBeenCalledOnce();
  });
});

describe("full-text search request ownership", () => {
  it("never requests an empty query or a closed/unavailable scope", async () => {
    const api = { searchWorkspace: vi.fn() };
    const hook = renderHook(({ open }) => useWorkspaceSearch({ api, open, debounceMs: 0 }), { initialProps: { open: false } });
    act(() => hook.result.current.setQuery("关键词"));
    expect(api.searchWorkspace).not.toHaveBeenCalled();
    hook.rerender({ open: true });
    expect(hook.result.current.query).toBe("");
    expect(api.searchWorkspace).not.toHaveBeenCalled();
    const unavailableApi = {};
    const unavailable = renderHook(() => useWorkspaceSearch({ api: unavailableApi, debounceMs: 0 }));
    act(() => unavailable.result.current.setQuery("关键词"));
    expect(unavailable.result.current.available).toBe(false);
    expect(unavailable.result.current.loading).toBe(false);
  });

  it("a fast later response wins even if the earlier transport ignores abort", async () => {
    const earlier = deferred(), later = deferred();
    const api = { searchWorkspace: vi.fn(({ query }) => query === "旧词" ? earlier.promise : later.promise) };
    const hook = renderHook(() => useWorkspaceSearch({ api, debounceMs: 0 }));
    act(() => hook.result.current.setQuery("旧词"));
    await waitFor(() => expect(api.searchWorkspace).toHaveBeenCalledOnce());
    const earlierSignal = api.searchWorkspace.mock.calls[0][0].signal;
    act(() => hook.result.current.setQuery("新词"));
    expect(earlierSignal.aborted).toBe(true);
    await act(async () => later.resolve(response("新词", { results: [match("new", "新词原文")] })));
    expect(hook.result.current.results[0].id).toBe("new");
    await act(async () => earlier.resolve(response("旧词", { results: [match("old", "旧词原文")] })));
    expect(hook.result.current.results[0].id).toBe("new");
    expect(hook.result.current.loading).toBe(false);
  });

  it("invalidates immediately on edits so a response resolved in the same turn cannot become visible", async () => {
    const request = deferred();
    const api = { searchWorkspace: vi.fn().mockReturnValue(request.promise) };
    const hook = renderHook(() => useWorkspaceSearch({ api, debounceMs: 0 }));
    act(() => hook.result.current.setQuery("旧词"));
    await act(async () => { hook.result.current.setQuery("新词"); request.resolve(response("旧词")); });
    expect(hook.result.current.results).toEqual([]);
    expect(hook.result.current.query).toBe("新词");
  });

  it("clears and aborts in-flight results without resurrecting them", async () => {
    const request = deferred();
    const api = { searchWorkspace: vi.fn().mockReturnValue(request.promise) };
    const hook = renderHook(() => useWorkspaceSearch({ api, debounceMs: 0 }));
    act(() => hook.result.current.setQuery("关键词"));
    const signal = api.searchWorkspace.mock.calls[0][0].signal;
    act(() => hook.result.current.clear());
    expect(signal.aborted).toBe(true);
    await act(async () => request.resolve(response("关键词")));
    expect(hook.result.current.query).toBe("");
    expect(hook.result.current.results).toEqual([]);
    expect(hook.result.current.status).toBe("idle");
  });

  it("cancels debounce and requires an explicit retry rather than silently restarting", async () => {
    vi.useFakeTimers();
    const api = { searchWorkspace: vi.fn(({ query }) => Promise.resolve(response(query))) };
    const hook = renderHook(() => useWorkspaceSearch({ api, debounceMs: 250 }));
    act(() => hook.result.current.setQuery("关键词"));
    expect(hook.result.current.loading).toBe(true);
    act(() => hook.result.current.cancel());
    await act(async () => { vi.advanceTimersByTime(1000); });
    expect(api.searchWorkspace).not.toHaveBeenCalled();
    expect(hook.result.current.status).toBe("cancelled");
    await act(async () => { hook.result.current.run(); });
    expect(api.searchWorkspace).toHaveBeenCalledOnce();
    expect(hook.result.current.status).toBe("success");
  });

  it("aborts active requests on cancellation and ignores late errors", async () => {
    const request = deferred();
    const api = { searchWorkspace: vi.fn().mockReturnValue(request.promise) };
    const hook = renderHook(() => useWorkspaceSearch({ api, debounceMs: 0 }));
    act(() => hook.result.current.setQuery("关键词"));
    const signal = api.searchWorkspace.mock.calls[0][0].signal;
    act(() => hook.result.current.cancel());
    await act(async () => request.reject(new Error("旧查询网络错误")));
    expect(signal.aborted).toBe(true);
    expect(hook.result.current.error).toBe("");
    expect(hook.result.current.status).toBe("cancelled");
  });

  it("resets query and results on workspace/actor scope changes even with an identical API object", async () => {
    const request = deferred();
    const api = { searchWorkspace: vi.fn().mockReturnValue(request.promise) };
    const hook = renderHook(({ scopeKey }) => useWorkspaceSearch({ api, scopeKey, debounceMs: 0 }),
      { initialProps: { scopeKey: "workspace-1:student" } });
    act(() => hook.result.current.setQuery("私有关键词"));
    const signal = api.searchWorkspace.mock.calls[0][0].signal;
    hook.rerender({ scopeKey: "workspace-2:other-student" });
    await act(async () => request.resolve(response("私有关键词")));
    expect(signal.aborted).toBe(true);
    expect(hook.result.current.query).toBe("");
    expect(hook.result.current.results).toEqual([]);
  });

  it("restores a query/page seed once, ignores later seed changes and clears it on an identity switch", async () => {
    const api = { searchWorkspace: vi.fn(({ query, page, pageSize }) => Promise.resolve(response(query, { page, pageSize }))) };
    const hook = renderHook(({ scopeKey, initialQuery, initialPage }) => useWorkspaceSearch({ api, scopeKey, initialQuery, initialPage, debounceMs: 0 }),
      { initialProps: { scopeKey: "workspace-1", initialQuery: "旧检索条件", initialPage: 3 } });
    await waitFor(() => expect(hook.result.current.status).toBe("success"));
    expect(api.searchWorkspace.mock.calls[0][0]).toMatchObject({ query: "旧检索条件", page: 3 });
    hook.rerender({ scopeKey: "workspace-1", initialQuery: "不能重新施加的种子", initialPage: 2 });
    expect(hook.result.current.query).toBe("旧检索条件");
    expect(hook.result.current.page).toBe(3);
    expect(api.searchWorkspace).toHaveBeenCalledOnce();
    hook.rerender({ scopeKey: "workspace-2", initialQuery: "旧检索条件", initialPage: 3 });
    expect(hook.result.current.query).toBe("");
    expect(hook.result.current.page).toBe(1);
    expect(hook.result.current.results).toEqual([]);
    expect(api.searchWorkspace).toHaveBeenCalledOnce();
  });

  it("clears when closing and reopening and on API replacement", async () => {
    const request = deferred();
    const api = { searchWorkspace: vi.fn().mockReturnValue(request.promise) };
    const nextApi = { searchWorkspace: vi.fn() };
    const hook = renderHook(({ activeApi, open }) => useWorkspaceSearch({ api: activeApi, open, debounceMs: 0 }),
      { initialProps: { activeApi: api, open: true } });
    act(() => hook.result.current.setQuery("关键词"));
    hook.rerender({ activeApi: api, open: false });
    hook.rerender({ activeApi: nextApi, open: true });
    await act(async () => request.resolve(response("关键词")));
    expect(hook.result.current.query).toBe("");
    expect(hook.result.current.results).toEqual([]);
    expect(nextApi.searchWorkspace).not.toHaveBeenCalled();
  });

  it("aborts on unmount without updating a replacement instance", async () => {
    const request = deferred();
    const api = { searchWorkspace: vi.fn().mockReturnValue(request.promise) };
    const hook = renderHook(() => useWorkspaceSearch({ api, debounceMs: 0 }));
    act(() => hook.result.current.setQuery("关键词"));
    const signal = api.searchWorkspace.mock.calls[0][0].signal;
    hook.unmount();
    await act(async () => request.resolve(response("关键词")));
    expect(signal.aborted).toBe(true);
  });

  it("uses deterministic page parameters and resets to page one for a new query", async () => {
    const api = { searchWorkspace: vi.fn(({ query, page, pageSize }) => Promise.resolve(response(query,
      { page, pageSize, results: [match(`page-${page}`)], total: 5 }))) };
    const hook = renderHook(() => useWorkspaceSearch({ api, pageSize: 2, debounceMs: 0 }));
    await act(async () => hook.result.current.setQuery("关键词"));
    await act(async () => hook.result.current.nextPage());
    expect(api.searchWorkspace.mock.calls.at(-1)[0]).toMatchObject({ query: "关键词", page: 2, pageSize: 2 });
    await act(async () => hook.result.current.previousPage());
    expect(hook.result.current.page).toBe(1);
    await act(async () => hook.result.current.nextPage());
    await act(async () => hook.result.current.setQuery("新词"));
    expect(api.searchWorkspace.mock.calls.at(-1)[0]).toMatchObject({ query: "新词", page: 1 });
  });

  it("shows real errors and reissues exactly once when retried", async () => {
    const api = { searchWorkspace: vi.fn().mockRejectedValueOnce(new Error("数据库暂不可用"))
      .mockResolvedValueOnce(response("关键词")) };
    const hook = renderHook(() => useWorkspaceSearch({ api, debounceMs: 0 }));
    await act(async () => hook.result.current.setQuery("关键词"));
    expect(hook.result.current.error).toBe("数据库暂不可用");
    expect(hook.result.current.results).toEqual([]);
    await act(async () => hook.result.current.run());
    expect(api.searchWorkspace).toHaveBeenCalledTimes(2);
    expect(hook.result.current.error).toBe("");
    expect(hook.result.current.status).toBe("success");
  });

  it("refuses a stale query/page echo even when a custom transport bypasses API validation", async () => {
    const api = { searchWorkspace: vi.fn().mockResolvedValue(response("旧词", { page: 2 })) };
    const hook = renderHook(() => useWorkspaceSearch({ api, debounceMs: 0 }));
    await act(async () => hook.result.current.setQuery("新词"));
    expect(hook.result.current.results).toEqual([]);
    expect(hook.result.current.error).toContain("过期");
  });
});

function SearchHarness({ api, onSelect = () => true, scopeKey = "workspace-1" }) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef(null);
  return <>
    <button ref={triggerRef} onClick={() => setOpen(true)}>打开全文检索</button>
    <WorkspaceSearchDialog open={open} onClose={() => setOpen(false)} api={api} onSelect={onSelect}
      returnFocusRef={triggerRef} scopeKey={scopeKey} debounceMs={0} />
  </>;
}

describe("paper search dialog", () => {
  it("shows each title once while preserving different source text and the original destination", async () => {
    const series = { ...match("series", "机器人入门", "series_title"), title: "机器人入门", series_title: "机器人入门", video_title: "" };
    const video = { ...match("video", "发布订阅", "video_title"), title: "发布订阅", series_title: "机器人入门", video_title: "发布订阅" };
    const transcript = { ...match("body", "发布订阅需要匹配主题。"), title: "发布订阅", series_title: "机器人入门", video_title: "发布订阅" };
    const api = { searchWorkspace: vi.fn(({ query }) => Promise.resolve(response(query, { results: [series, video, transcript] }))) };
    const onSelect = vi.fn().mockResolvedValue(false);
    render(<SearchHarness api={api} onSelect={onSelect} />);
    fireEvent.click(screen.getByRole("button", { name: "打开全文检索" }));
    fireEvent.change(screen.getByRole("textbox", { name: "搜索关键词" }), { target: { value: "机器人" } });
    const seriesAction = await screen.findByRole("button", { name: /课程标题.*打开课程.*机器人入门/ });
    expect(within(seriesAction).getAllByText("机器人入门", { exact: true })).toHaveLength(1);
    const videoAction = screen.getByRole("button", { name: /视频标题.*打开课节.*发布订阅/ });
    expect(within(videoAction).getAllByText("发布订阅", { exact: true })).toHaveLength(1);
    expect(within(videoAction).getByText("机器人入门", { exact: true })).toBeVisible();
    expect(screen.getByText("发布订阅需要匹配主题。", { exact: true })).toBeVisible();
    fireEvent.click(videoAction);
    await waitFor(() => expect(onSelect).toHaveBeenCalledExactlyOnceWith(video, { query: "机器人", page: 1 }));
  });

  it("provides named search, autofocus, focus trapping and Escape restoration while an active request is cancelled", async () => {
    const request = deferred();
    const api = { searchWorkspace: vi.fn().mockReturnValue(request.promise) };
    render(<SearchHarness api={api} />);
    const trigger = screen.getByRole("button", { name: "打开全文检索" });
    trigger.focus();
    fireEvent.click(trigger);
    const input = screen.getByRole("textbox", { name: "搜索关键词" });
    expect(input).toHaveFocus();
    const dialog = screen.getByRole("dialog", { name: "搜索课程全文" });
    expect(dialog).toHaveAccessibleDescription("从课程、字幕、概括和笔记中查找。");
    expect(dialog).toHaveClass("workspace-search-dialog");
    fireEvent.change(input, { target: { value: "关键词" } });
    const signal = api.searchWorkspace.mock.calls[0][0].signal;
    expect(screen.getByRole("button", { name: "取消检索" })).toBeEnabled();
    fireEvent.keyDown(input, { key: "Escape" });
    expect(trigger).toHaveFocus();
    expect(signal.aborted).toBe(true);
    await act(async () => request.resolve(response("关键词")));
    fireEvent.click(trigger);
    expect(screen.getByRole("textbox", { name: "搜索关键词" })).toHaveValue("");
    expect(screen.getByRole("list", { name: "全文检索结果" })).toBeEmptyDOMElement();
  });

  it("moves through result buttons with arrow keys and delivers the full original-source target on Enter", async () => {
    const matches = [match("one", "第一条中文原文"), match("two", "第二条中文原文", "manual_note")];
    const api = { searchWorkspace: vi.fn(({ query }) => Promise.resolve(response(query, { results: matches }))) };
    const onSelect = vi.fn().mockResolvedValue(true);
    render(<SearchHarness api={api} onSelect={onSelect} />);
    fireEvent.click(screen.getByRole("button", { name: "打开全文检索" }));
    const input = screen.getByRole("textbox", { name: "搜索关键词" });
    fireEvent.change(input, { target: { value: "中文" } });
    await screen.findByText("第一条中文原文");
    const buttons = within(screen.getByRole("list", { name: "全文检索结果" })).getAllByRole("button");
    fireEvent.keyDown(input, { key: "ArrowDown" });
    expect(buttons[0]).toHaveFocus();
    fireEvent.keyDown(buttons[0], { key: "ArrowDown" });
    expect(buttons[1]).toHaveFocus();
    fireEvent.keyDown(buttons[1], { key: "ArrowUp" });
    expect(buttons[0]).toHaveFocus();
    fireEvent.keyDown(buttons[0], { key: "ArrowUp" });
    expect(input).toHaveFocus();
    buttons[1].focus();
    fireEvent.keyDown(buttons[1], { key: "Enter" });
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith(matches[1], { query: "中文", page: 1 }));
    expect(onSelect).toHaveBeenCalledOnce();
    await waitFor(() => expect(screen.getByRole("button", { name: "打开全文检索" })).toHaveFocus());
  });

  it("wraps Tab inside the dialog and never focuses the background", async () => {
    const api = { searchWorkspace: vi.fn(({ query }) => Promise.resolve(response(query))) };
    render(<SearchHarness api={api} />);
    fireEvent.click(screen.getByRole("button", { name: "打开全文检索" }));
    fireEvent.change(screen.getByRole("textbox", { name: "搜索关键词" }), { target: { value: "关键词" } });
    await screen.findByText("真实原文片段");
    const close = screen.getByRole("button", { name: "关闭", exact: true });
    const last = within(screen.getByRole("list", { name: "全文检索结果" })).getByRole("button");
    last.focus();
    fireEvent.keyDown(last, { key: "Tab" });
    expect(close).toHaveFocus();
    fireEvent.keyDown(close, { key: "Tab", shiftKey: true });
    expect(last).toHaveFocus();
  });

  it("keeps the dialog when a navigation guard declines and shows opening failures without discarding hits", async () => {
    const api = { searchWorkspace: vi.fn(({ query }) => Promise.resolve(response(query))) };
    const onSelect = vi.fn().mockResolvedValueOnce(false).mockRejectedValueOnce(new Error("原文已删除"));
    render(<SearchHarness api={api} onSelect={onSelect} />);
    fireEvent.click(screen.getByRole("button", { name: "打开全文检索" }));
    fireEvent.change(screen.getByRole("textbox", { name: "搜索关键词" }), { target: { value: "关键词" } });
    await screen.findByText("真实原文片段");
    const hit = within(screen.getByRole("list", { name: "全文检索结果" })).getByRole("button");
    fireEvent.click(hit);
    await waitFor(() => expect(hit).toBeEnabled());
    expect(screen.getByRole("dialog", { name: "搜索课程全文" })).toBeInTheDocument();
    fireEvent.click(hit);
    expect(await screen.findByRole("alert")).toHaveTextContent("原文已删除");
    expect(hit).toBeInTheDocument();
  });

  it("clears results from a reset button and safely renders Markdown/HTML excerpts as text", async () => {
    const excerpt = '<script>alert("not executed")</script> **原文**';
    const api = { searchWorkspace: vi.fn(({ query }) => Promise.resolve(response(query, { results: [match("literal", excerpt)] }))) };
    render(<SearchHarness api={api} />);
    fireEvent.click(screen.getByRole("button", { name: "打开全文检索" }));
    const input = screen.getByRole("textbox", { name: "搜索关键词" });
    fireEvent.change(input, { target: { value: "原文" } });
    await screen.findByText(excerpt);
    expect(document.querySelector("script")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "清空关键词" }));
    expect(input).toHaveValue("");
    expect(input).toHaveFocus();
    expect(screen.getByRole("list", { name: "全文检索结果" })).toBeEmptyDOMElement();
  });

  it("ignores a pending selection completion after the workspace changes", async () => {
    const selection = deferred();
    const api = { searchWorkspace: vi.fn(({ query }) => Promise.resolve(response(query))) };
    const onClose = vi.fn();
    const view = render(<WorkspaceSearchDialog open api={api} scopeKey="workspace-1" onClose={onClose}
      onSelect={() => selection.promise} debounceMs={0} />);
    fireEvent.change(screen.getByRole("textbox", { name: "搜索关键词" }), { target: { value: "关键词" } });
    await screen.findByText("真实原文片段");
    fireEvent.click(within(screen.getByRole("list", { name: "全文检索结果" })).getByRole("button"));
    view.rerender(<WorkspaceSearchDialog open api={api} scopeKey="workspace-2" onClose={onClose}
      onSelect={() => selection.promise} debounceMs={0} />);
    await act(async () => selection.resolve(true));
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("textbox", { name: "搜索关键词" })).toHaveValue("");
    expect(screen.getByRole("list", { name: "全文检索结果" })).toBeEmptyDOMElement();
  });

  it("restores a selected search page on remount and returns its query metadata without browser persistence", async () => {
    const api = { searchWorkspace: vi.fn(({ query, page, pageSize }) => Promise.resolve(response(query, { page, pageSize }))) };
    const onSelect = vi.fn().mockResolvedValue(false);
    render(<WorkspaceSearchDialog open api={api} onClose={() => {}} onSelect={onSelect} initialQuery="返回的关键词"
      initialPage={4} debounceMs={0} />);
    expect(screen.getByRole("textbox", { name: "搜索关键词" })).toHaveValue("返回的关键词");
    await screen.findByText("真实原文片段");
    expect(screen.getByText("第 4 页")).toBeInTheDocument();
    fireEvent.click(within(screen.getByRole("list", { name: "全文检索结果" })).getByRole("button"));
    await waitFor(() => expect(onSelect).toHaveBeenCalledWith(match(), { query: "返回的关键词", page: 4 }));
  });
});
