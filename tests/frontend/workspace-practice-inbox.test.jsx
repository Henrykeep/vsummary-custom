import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { usePracticeIssueInbox } from "@workspace/workspace/model/usePracticeIssueInbox";
import { practiceIssueLocalDateRange } from "@workspace/workspace/model/practiceIssueInbox";
import { WorkspacePracticeIssueInbox } from "@workspace/workspace/ui/views/WorkspacePracticeIssueInbox";

const owner = { workspace_id: "workspace", actor_id: "student" };
const uuid = value => `10000000-0000-4000-8000-${String(value).padStart(12, "0")}`;

function issue(index = 0, changes = {}) {
  const savedAt = new Date(Date.parse("2026-11-22T10:00:00Z") - index * 1000).toISOString();
  return { id: uuid(index + 1), set_id: uuid(100), question_id: uuid(200 + index), attempt_id: null,
    series_id: "course", video_id: "lesson", source_version: 3, target: "question", state: "pending", version: 1,
    reason: "我想核对题目中的适用条件。", created_at: savedAt, updated_at: savedAt, resolution_authority: "self",
    reference_visible: false, series_title: "算法课程", video_title: "输入条件", practice_title: "原练习",
    question_excerpt: `原题内容 ${index + 1}`, question_type: "short_answer", question_number: index + 1, ...changes };
}

function page(items, { scope = owner, limit = 2, cursor = null } = {}) {
  return { scope, items, limit, has_more: cursor !== null, next_cursor: cursor };
}

function memoryStorage() {
  const values = new Map();
  return { getItem: vi.fn(key => values.get(key) ?? null), setItem: vi.fn((key, value) => values.set(key, value)),
    removeItem: vi.fn(key => values.delete(key)) };
}

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((onResolve, onReject) => { resolve = onResolve; reject = onReject; });
  return { promise, resolve, reject };
}

function setupHook(changes = {}) {
  const api = { loadPracticeIssueInbox: vi.fn().mockResolvedValue(page([issue()])) };
  const storage = memoryStorage();
  const props = { api, owner, storage, open: true, pageSize: 2, ...changes };
  const hook = renderHook(value => usePracticeIssueInbox(value), { initialProps: props });
  return { ...hook, api: props.api, storage: props.storage, props,
    update: update => hook.rerender({ ...props, ...update }) };
}

const loaded = result => waitFor(() => expect(result.current.status).toBe("success"));

describe("private inbox requests and cursor state", () => {
  it("does not read private records, mint UUIDs or write local data before identity is confirmed", () => {
    const random = vi.spyOn(crypto, "randomUUID");
    const hook = setupHook({ owner: null });
    expect(hook.api.loadPracticeIssueInbox).not.toHaveBeenCalled();
    expect(hook.result.current.items).toEqual([]);
    expect(hook.result.current.confirmed).toBe(false);
    expect(random).not.toHaveBeenCalled();
    expect(hook.storage.setItem).not.toHaveBeenCalled();
    random.mockRestore();
  });

  it("loads only a scoped GET summary and passes an abort signal", async () => {
    const hook = setupHook();
    await loaded(hook.result);
    expect(hook.api.loadPracticeIssueInbox).toHaveBeenCalledExactlyOnceWith({ expected_workspace_id: "workspace",
      expected_actor_id: "student", state: "pending", limit: 2 }, { signal: expect.any(AbortSignal) });
    expect(hook.result.current.items[0].question_number).toBe(1);
    expect(hook.storage.setItem).not.toHaveBeenCalled();
  });

  it("reports unsupported services without trying a per-question fallback", () => {
    const loadPracticeIssues = vi.fn();
    const hook = setupHook({ api: { loadPracticeIssues } });
    expect(hook.result.current.supported).toBe(false);
    expect(loadPracticeIssues).not.toHaveBeenCalled();
  });

  it("uses real cursors and preserves the previous page trail", async () => {
    const api = { loadPracticeIssueInbox: vi.fn().mockResolvedValueOnce(page([issue(0), issue(1)], { cursor: "page-two" }))
      .mockResolvedValueOnce(page([issue(2), issue(3)]))
      .mockResolvedValueOnce(page([issue(0), issue(1)], { cursor: "page-two" })) };
    const hook = setupHook({ api });
    await loaded(hook.result);
    act(() => expect(hook.result.current.nextPage()).toBe(true));
    await loaded(hook.result);
    expect(hook.result.current.page).toBe(2);
    expect(api.loadPracticeIssueInbox.mock.calls[1][0].cursor).toBe("page-two");
    expect(hook.result.current.getSession()).toMatchObject({ page: 2, cursor: "page-two",
      anchor: { id: issue(1).id }, trail: [{ cursor: null, anchor: null }] });
    act(() => expect(hook.result.current.previousPage()).toBe(true));
    await loaded(hook.result);
    expect(hook.result.current.page).toBe(1);
    expect(api.loadPracticeIssueInbox.mock.calls[2][0]).not.toHaveProperty("cursor");
  });

  it("restores exact filters, the page and its anchor rather than silently starting over", async () => {
    const session = { scope: owner, filters: { state: "all", series_id: "course", target: "question" },
      cursor: "page-two", anchor: { id: issue(1).id, created_at: issue(1).created_at },
      trail: [{ cursor: null, anchor: null }], page: 2 };
    const api = { loadPracticeIssueInbox: vi.fn().mockResolvedValue(page([issue(2)])) };
    const hook = setupHook({ api, initialSession: session });
    await loaded(hook.result);
    expect(api.loadPracticeIssueInbox.mock.calls[0][0]).toMatchObject({ state: "all", series_id: "course", target: "question", cursor: "page-two" });
    expect(hook.result.current.page).toBe(2);
  });

  it("shows an empty later page and still permits returning to the previous page", async () => {
    const api = { loadPracticeIssueInbox: vi.fn().mockResolvedValueOnce(page([issue(0), issue(1)], { cursor: "page-two" }))
      .mockResolvedValueOnce(page([])).mockResolvedValueOnce(page([issue(0), issue(1)], { cursor: "page-two" })) };
    const hook = setupHook({ api });
    await loaded(hook.result);
    act(() => hook.result.current.nextPage());
    await loaded(hook.result);
    expect(hook.result.current.page).toBe(2);
    expect(hook.result.current.items).toEqual([]);
    act(() => hook.result.current.previousPage());
    await loaded(hook.result);
    expect(hook.result.current.page).toBe(1);
  });

  it("does not auto-reset an invalid cursor and reloads only after an explicit action", async () => {
    const api = { loadPracticeIssueInbox: vi.fn().mockResolvedValueOnce(page([issue(0), issue(1)], { cursor: "page-two" }))
      .mockRejectedValueOnce({ status: 409, code: "practice_issue_cursor_invalid", message: "分页位置已失效" })
      .mockResolvedValueOnce(page([issue()])) };
    const hook = setupHook({ api });
    await loaded(hook.result);
    act(() => hook.result.current.nextPage());
    await waitFor(() => expect(hook.result.current.cursorInvalid).toBe(true));
    expect(api.loadPracticeIssueInbox).toHaveBeenCalledTimes(2);
    expect(hook.result.current.items).toEqual([]);
    expect(hook.result.current.page).toBe(2);
    act(() => hook.result.current.reload());
    await loaded(hook.result);
    expect(hook.result.current.page).toBe(1);
    expect(api.loadPracticeIssueInbox.mock.calls[2][0]).not.toHaveProperty("cursor");
  });

  it("rejects another owner's response and malformed return sessions before display", async () => {
    const api = { loadPracticeIssueInbox: vi.fn().mockResolvedValue(page([issue()], { scope: { ...owner, actor_id: "other" } })) };
    const hook = setupHook({ api });
    await waitFor(() => expect(hook.result.current.status).toBe("error"));
    expect(hook.result.current.items).toEqual([]);
    hook.update({ initialSession: { scope: owner, filters: { state: "pending" }, cursor: "page-two", trail: [], anchor: null, page: 2 } });
    expect(hook.result.current.error).toBeTruthy();
  });

  it("rejects a next page that repeats the previous anchor", async () => {
    const api = { loadPracticeIssueInbox: vi.fn().mockResolvedValueOnce(page([issue(0), issue(1)], { cursor: "page-two" }))
      .mockResolvedValueOnce(page([issue(1)])) };
    const hook = setupHook({ api });
    await loaded(hook.result);
    act(() => hook.result.current.nextPage());
    await waitFor(() => expect(hook.result.current.status).toBe("error"));
    expect(hook.result.current.cursorInvalid).toBe(true);
    expect(hook.result.current.items).toEqual([]);
  });

  it("ignores a held response even if the API ignores AbortSignal during a filter change", async () => {
    const original = deferred();
    const api = { loadPracticeIssueInbox: vi.fn().mockReturnValueOnce(original.promise)
      .mockResolvedValueOnce(page([issue(1, { state: "confirmed" })])) };
    const hook = setupHook({ api });
    act(() => hook.result.current.setFilters({ state: "confirmed" }));
    await loaded(hook.result);
    expect(api.loadPracticeIssueInbox.mock.calls[0][1].signal.aborted).toBe(true);
    await act(async () => original.resolve(page([issue()])));
    expect(hook.result.current.items[0].state).toBe("confirmed");
  });

  it.each(["owner", "storage", "open", "api"])("isolates held requests across %s A-to-B-to-A", async field => {
    const original = deferred();
    const api = { loadPracticeIssueInbox: vi.fn().mockReturnValueOnce(original.promise)
      .mockResolvedValue(page([issue(3)])) };
    const hook = setupHook({ api });
    const initialValue = hook.props[field];
    const replacement = field === "owner" ? { ...owner, actor_id: "other" }
      : field === "storage" ? memoryStorage() : field === "open" ? false
        : { loadPracticeIssueInbox: vi.fn().mockResolvedValue(page([issue(2)])) };
    hook.update({ [field]: replacement });
    expect(hook.result.current.items).toEqual([]);
    hook.update({ [field]: initialValue });
    await loaded(hook.result);
    await act(async () => original.resolve(page([issue()])));
    expect(hook.result.current.items[0].id).toBe(issue(3).id);
    expect(api.loadPracticeIssueInbox.mock.calls[0][1].signal.aborted).toBe(true);
  });

  it("rejects a stale pagination callback after the filters change", async () => {
    const api = { loadPracticeIssueInbox: vi.fn().mockResolvedValueOnce(page([issue(0), issue(1)], { cursor: "old-filter-page" }))
      .mockResolvedValue(page([issue(2, { state: "confirmed" })])) };
    const hook = setupHook({ api });
    await loaded(hook.result);
    const oldNext = hook.result.current.nextPage;
    act(() => hook.result.current.setFilters({ state: "confirmed" }));
    await loaded(hook.result);
    act(() => expect(oldNext()).toBe(false));
    expect(hook.result.current.filters.state).toBe("confirmed");
    expect(hook.result.current.page).toBe(1);
    expect(api.loadPracticeIssueInbox).toHaveBeenCalledTimes(2);
  });

  it("does not export a captured session after owner replacement or unmount", async () => {
    const hook = setupHook();
    await loaded(hook.result);
    const previousSession = hook.result.current.getSession;
    hook.update({ owner: null });
    expect(() => previousSession()).toThrow();
    hook.update({ owner });
    await loaded(hook.result);
    const currentSession = hook.result.current.getSession;
    hook.unmount();
    expect(() => currentSession()).toThrow();
  });
});

function setupView(changes = {}) {
  const api = { loadPracticeIssueInbox: vi.fn(query => Promise.resolve(page([issue(20, { state: query.state === "all" ? "pending" : query.state })], { limit: 20 }))) };
  const storage = memoryStorage();
  const onOpenIssue = vi.fn();
  const onClose = vi.fn();
  const props = { open: true, api, owner, storage, library: { series: [{ id: "course", title: "算法课程" }] }, onOpenIssue, onClose, ...changes };
  const view = render(<WorkspacePracticeIssueInbox {...props} />);
  return { ...view, props, api: props.api, storage: props.storage, onOpenIssue: props.onOpenIssue,
    onClose: props.onClose, update: update => view.rerender(<WorkspacePracticeIssueInbox {...props} {...update} />) };
}

describe("inbox reading and return experience", () => {
  it("explains practice issues with a compact purpose and no automatic score changes", async () => {
    setupView();
    await screen.findByText("原题内容 21");
    await waitFor(() => expect(screen.getByRole("dialog", { name: "练习疑问", exact: true })).toBeVisible());
    expect(screen.getByRole("heading", { name: "对题目或评分有疑问？在这里跟进" })).toBeVisible();
    expect(screen.getByText("保存问题，再回到原题、作答和依据核对。记录与核对状态不会自动改分。")).toBeVisible();
    expect(screen.queryByText(/留一个问号/)).not.toBeInTheDocument();
  });

  it("guides the first empty view through the real four-step loop and opens practice", async () => {
    const api = { loadPracticeIssueInbox: vi.fn().mockResolvedValue(page([], { limit: 20 })) };
    const onStartPractice = vi.fn();
    const view = setupView({ api, onStartPractice });
    await screen.findByText("还没有待核对的疑问");
    await waitFor(() => expect(screen.getByRole("dialog", { name: "练习疑问", exact: true })).toBeVisible());
    for (const step of ["打开一节课的练习", "在题目下点击“有疑问”", "写下并保存问题", "回到原题核对"]) {
      expect(screen.getByText(step)).toBeVisible();
    }
    expect(screen.getByText("疑问只由你主动记录，不会自动改分。")).toBeVisible();
    await act(async () => fireEvent.click(screen.getByRole("button", { name: "去课程做一次练习" })));
    expect(onStartPractice).toHaveBeenCalledExactlyOnceWith();
    expect(api.loadPracticeIssueInbox).toHaveBeenCalledTimes(1);
    expect(view.storage.setItem).not.toHaveBeenCalled();
  });

  it("keeps the guide usable without a dead action when navigation is unavailable", async () => {
    setupView({ api: { loadPracticeIssueInbox: vi.fn().mockResolvedValue(page([], { limit: 20 })) } });
    await screen.findByText("还没有待核对的疑问");
    await waitFor(() => expect(screen.getByText("在题目下点击“有疑问”")).toBeVisible());
    expect(screen.queryByRole("button", { name: "去课程做一次练习" })).not.toBeInTheDocument();
  });

  it("uses the host's practice label and reports navigation failures without stale backfill", async () => {
    const held = deferred();
    const onStartPractice = vi.fn().mockRejectedValueOnce(new Error("练习暂不可用")).mockReturnValueOnce(held.promise);
    const view = setupView({ api: { loadPracticeIssueInbox: vi.fn().mockResolvedValue(page([], { limit: 20 })) },
      onStartPractice, startPracticeLabel: "打开当前课节练习" });
    fireEvent.click(await screen.findByRole("button", { name: "打开当前课节练习" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("练习暂不可用");
    fireEvent.click(screen.getByRole("button", { name: "打开当前课节练习" }));
    expect(screen.getByRole("button", { name: "打开当前课节练习" })).toBeDisabled();
    view.update({ owner: null });
    expect(screen.queryByRole("button", { name: "打开当前课节练习" })).not.toBeInTheDocument();
    await act(async () => held.reject(new Error("OLD_PRACTICE_OPENING_FAILURE")));
    expect(screen.queryByText("OLD_PRACTICE_OPENING_FAILURE")).not.toBeInTheDocument();
    expect(onStartPractice).toHaveBeenCalledTimes(2);
  });

  it("starts with essential filters and exposes applied extra filters even when collapsed", async () => {
    const view = setupView();
    await screen.findByText("原题内容 21");
    expect(screen.getByRole("combobox", { name: "课程" })).toBeVisible();
    expect(screen.queryByRole("combobox", { name: "疑问对象" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "保存日期" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "更多筛选" })).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(screen.getByRole("button", { name: "更多筛选" }));
    fireEvent.change(screen.getByRole("combobox", { name: "疑问对象" }), { target: { value: "question" } });
    await waitFor(() => expect(view.api.loadPracticeIssueInbox.mock.lastCall[0].target).toBe("question"));
    fireEvent.click(screen.getByRole("button", { name: /更多筛选/ }));
    expect(screen.queryByRole("combobox", { name: "疑问对象" })).not.toBeInTheDocument();
    expect(screen.getByRole("list", { name: "已应用筛选" })).toHaveTextContent("疑问对象：题目表达");
    expect(screen.getByRole("button", { name: /更多筛选/ })).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(screen.getByRole("button", { name: "清空筛选" }));
    await waitFor(() => expect(view.api.loadPracticeIssueInbox.mock.lastCall[0]).toEqual({
      expected_workspace_id: "workspace", expected_actor_id: "student", state: "pending", limit: 20,
    }));
    expect(screen.queryByRole("list", { name: "已应用筛选" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "待核对", exact: true })).toHaveAttribute("aria-pressed", "true");
  });

  it("does not treat filtered empty results as a first visit and makes recovery explicit", async () => {
    const view = setupView({ api: { loadPracticeIssueInbox: vi.fn().mockResolvedValue(page([], { limit: 20 })) }, onStartPractice: vi.fn() });
    await screen.findByText("还没有待核对的疑问");
    fireEvent.change(screen.getByRole("combobox", { name: "课程" }), { target: { value: "course" } });
    expect(await screen.findByText("这里暂时没有匹配的记录")).toBeVisible();
    expect(screen.getByRole("list", { name: "已应用筛选" })).toHaveTextContent("课程：算法课程");
    expect(screen.queryByRole("button", { name: "去课程做一次练习" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "清空筛选" }));
    expect(await screen.findByRole("button", { name: "去课程做一次练习" })).toBeVisible();
    expect(view.api.loadPracticeIssueInbox.mock.lastCall[0]).not.toHaveProperty("series_id");
  });

  it("clears restored filters, dates and page together without changing the private scope", async () => {
    const initialSession = { scope: owner, filters: { state: "all", series_id: "course", target: "question",
      ...practiceIssueLocalDateRange("2026-11-21", "2026-11-22") }, cursor: "second-page",
      anchor: { id: issue(1).id, created_at: issue(1).created_at }, trail: [{ cursor: null, anchor: null }], page: 2 };
    const view = setupView({ initialSession });
    await screen.findByText("原题内容 21");
    const applied = screen.getByRole("list", { name: "已应用筛选" });
    for (const label of ["状态：全部记录", "课程：算法课程", "疑问对象：题目表达", "保存日期：2026-11-21 — 2026-11-22"]) {
      expect(applied).toHaveTextContent(label);
    }
    expect(screen.getByLabelText("开始日期")).toHaveValue("2026-11-21");
    fireEvent.click(screen.getByRole("button", { name: "清空筛选" }));
    await waitFor(() => expect(view.api.loadPracticeIssueInbox.mock.lastCall[0]).toEqual({
      expected_workspace_id: "workspace", expected_actor_id: "student", state: "pending", limit: 20,
    }));
    await screen.findByText("原题内容 21");
    expect(screen.getByRole("button", { name: "上一页" })).toBeDisabled();
    expect(screen.queryByRole("list", { name: "已应用筛选" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "更多筛选" }));
    fireEvent.click(screen.getByRole("button", { name: "保存日期" }));
    expect(screen.getByLabelText("开始日期")).toHaveValue("");
    expect(screen.getByLabelText("结束日期")).toHaveValue("");
    expect(view.storage.setItem).not.toHaveBeenCalled();
  });

  it("hides a previous account's applied filters and guide action immediately", async () => {
    const onStartPractice = vi.fn();
    const view = setupView({ onStartPractice });
    await screen.findByText("原题内容 21");
    fireEvent.change(screen.getByRole("combobox", { name: "课程" }), { target: { value: "course" } });
    await screen.findByRole("list", { name: "已应用筛选" });
    view.update({ owner: null });
    expect(screen.queryByRole("list", { name: "已应用筛选" })).not.toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "怎样记录和跟进一个疑问？" })).not.toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "课程" })).toHaveValue("");
    expect(screen.getByRole("button", { name: "更多筛选" })).toBeDisabled();
    expect(onStartPractice).not.toHaveBeenCalled();
  });

  it("opens an exact twenty-first unanswered record without revealing an answer or writing local data", async () => {
    const random = vi.spyOn(crypto, "randomUUID");
    const view = setupView();
    const row = await screen.findByRole("button", { name: "查看第 21 题核对记录：输入条件" });
    await act(async () => fireEvent.click(row));
    expect(view.onOpenIssue).toHaveBeenCalledExactlyOnceWith({ seriesId: "course", videoId: "lesson", toolId: "practice", practiceEntry: {
      strict: true, scope: owner, seriesId: "course", videoId: "lesson", setId: uuid(100), questionId: uuid(220),
      attemptId: null, sourceVersion: 3, issueId: uuid(21), mode: "history",
    } }, expect.objectContaining({ scope: owner, page: 1, focusId: uuid(21) }), { isCurrent: expect.any(Function) });
    expect(view.storage.setItem).not.toHaveBeenCalled();
    expect(random).not.toHaveBeenCalled();
    random.mockRestore();
  });

  it("provides state and course filters without a misleading frozen total", async () => {
    const view = setupView();
    await screen.findByText("原题内容 21");
    fireEvent.click(screen.getByRole("button", { name: "本人已确认" }));
    await waitFor(() => expect(view.api.loadPracticeIssueInbox.mock.lastCall[0].state).toBe("confirmed"));
    fireEvent.change(screen.getByRole("combobox", { name: "课程" }), { target: { value: "course" } });
    await waitFor(() => expect(view.api.loadPracticeIssueInbox.mock.lastCall[0].series_id).toBe("course"));
    expect(screen.queryByText(/总共.*条/)).not.toBeInTheDocument();
  });

  it("applies local calendar dates including the end date and keeps failed input editable", async () => {
    const view = setupView();
    await screen.findByText("原题内容 21");
    fireEvent.click(screen.getByRole("button", { name: "更多筛选" }));
    fireEvent.click(screen.getByRole("button", { name: "保存日期" }));
    fireEvent.change(screen.getByLabelText("开始日期"), { target: { value: "2026-11-23" } });
    fireEvent.change(screen.getByLabelText("结束日期"), { target: { value: "2026-11-22" } });
    fireEvent.click(screen.getByRole("button", { name: "应用日期" }));
    expect(await screen.findByRole("alert")).toHaveTextContent("结束日期");
    fireEvent.change(screen.getByLabelText("开始日期"), { target: { value: "2026-11-21" } });
    fireEvent.click(screen.getByRole("button", { name: "应用日期" }));
    await waitFor(() => expect(view.api.loadPracticeIssueInbox.mock.lastCall[0]).toMatchObject(practiceIssueLocalDateRange("2026-11-21", "2026-11-22")));
  });

  it("labels the applied date range rather than an edited or cancelled date draft", async () => {
    const view = setupView();
    await screen.findByText("原题内容 21");
    fireEvent.click(screen.getByRole("button", { name: "更多筛选" }));
    fireEvent.click(screen.getByRole("button", { name: "保存日期" }));
    fireEvent.change(screen.getByLabelText("开始日期"), { target: { value: "2026-11-21" } });
    fireEvent.change(screen.getByLabelText("结束日期"), { target: { value: "2026-11-22" } });
    fireEvent.click(screen.getByRole("button", { name: "应用日期" }));
    await waitFor(() => expect(view.api.loadPracticeIssueInbox.mock.lastCall[0]).toMatchObject(practiceIssueLocalDateRange("2026-11-21", "2026-11-22")));
    const readCount = view.api.loadPracticeIssueInbox.mock.calls.length;
    fireEvent.click(screen.getByRole("button", { name: "2026-11-21 — 2026-11-22" }));
    fireEvent.change(screen.getByLabelText("开始日期"), { target: { value: "2026-10-01" } });
    fireEvent.change(screen.getByLabelText("结束日期"), { target: { value: "2026-10-02" } });
    expect(screen.getByRole("button", { name: "2026-11-21 — 2026-11-22" })).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(screen.getByRole("button", { name: "取消日期筛选编辑" }));
    expect(screen.getByRole("button", { name: "2026-11-21 — 2026-11-22" })).toHaveAttribute("aria-expanded", "false");
    expect(view.api.loadPracticeIssueInbox).toHaveBeenCalledTimes(readCount);
    fireEvent.click(screen.getByRole("button", { name: "2026-11-21 — 2026-11-22" }));
    expect(screen.getByLabelText("开始日期")).toHaveValue("2026-10-01");
    expect(screen.getByLabelText("结束日期")).toHaveValue("2026-10-02");
  });

  it("keeps the actual saved filter label when returning with a different date draft", async () => {
    const initialSession = { scope: owner, filters: { state: "pending", ...practiceIssueLocalDateRange("2026-11-21", "2026-11-22") },
      cursor: null, anchor: null, trail: [], page: 1, dateInputs: { start: "2026-10-01", end: "2026-10-02" } };
    const view = setupView({ initialSession });
    await screen.findByText("原题内容 21");
    expect(screen.getByRole("button", { name: "2026-11-21 — 2026-11-22" })).toBeInTheDocument();
    expect(screen.getByLabelText("开始日期")).toHaveValue("2026-10-01");
    expect(view.api.loadPracticeIssueInbox.mock.lastCall[0]).toMatchObject(practiceIssueLocalDateRange("2026-11-21", "2026-11-22"));
  });

  it("hides private reasons in the owner-unconfirmed render", async () => {
    const view = setupView();
    await screen.findByText("我想核对题目中的适用条件。");
    view.update({ owner: null });
    expect(screen.queryByText("我想核对题目中的适用条件。")).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByText("先确认当前账号")).toBeVisible());
  });

  it("does not backfill an old opening error after changing list criteria", async () => {
    const held = deferred();
    const view = setupView({ onOpenIssue: vi.fn(() => held.promise) });
    fireEvent.click(await screen.findByRole("button", { name: "查看第 21 题核对记录：输入条件" }));
    fireEvent.click(screen.getByRole("button", { name: "全部记录" }));
    await screen.findByText("原题内容 21");
    await act(async () => held.reject(new Error("OLD_OPENING_FAILURE")));
    expect(screen.queryByText("OLD_OPENING_FAILURE")).not.toBeInTheDocument();
  });

  it("restores keyboard focus to the exact originating record", async () => {
    setupView({ initialSession: { scope: owner, filters: { state: "pending" }, cursor: null, anchor: null,
      trail: [], page: 1, focusId: uuid(21) } });
    const row = await screen.findByRole("button", { name: "查看第 21 题核对记录：输入条件" });
    await waitFor(() => expect(row).toHaveFocus());
  });

  it("offers an explicit first-page reload on a cursor failure", async () => {
    const api = { loadPracticeIssueInbox: vi.fn().mockRejectedValueOnce({ status: 409, code: "practice_issue_cursor_invalid", message: "游标已过期" })
      .mockResolvedValueOnce(page([issue()], { limit: 20 })) };
    setupView({ api });
    expect(await screen.findByRole("alert")).toHaveTextContent("游标已过期");
    expect(api.loadPracticeIssueInbox).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole("button", { name: "从第一页重新加载" }));
    expect(await screen.findByText("原题内容 1")).toBeVisible();
    expect(api.loadPracticeIssueInbox.mock.lastCall[0]).not.toHaveProperty("cursor");
  });

  it("renders unavailable practice issue anchors without falling back or triggering navigation", async () => {
    const onOpenIssue = vi.fn();
    const unavailableAnchor = {
      id: uuid(77), set_id: uuid(100), question_id: uuid(277), attempt_id: uuid(377),
      series_id: "course", video_id: "lesson", source_version: 2, target: "question", state: "pending", version: 1,
      reason: "原始题集删除后仍应保留这条记录。", created_at: "2026-11-22T10:00:00.000000Z", updated_at: "2026-11-22T10:00:00.000000Z",
      resolution_authority: "self", reference_visible: false, navigation_status: "unavailable", answer_status: "unavailable",
    };
    const api = { loadPracticeIssueInbox: vi.fn().mockResolvedValue(page([unavailableAnchor], { limit: 20 })) };
    setupView({ api, onOpenIssue });
    const row = await screen.findByRole("button", { name: "原题暂不可访问的核对记录：题目表达" });
    expect(row).toBeDisabled();
    expect(screen.getByText("原题、作答或关联版本已不可访问")).toBeInTheDocument();
    expect(screen.getByText("原始题集删除后仍应保留这条记录。")).toBeInTheDocument();
    fireEvent.click(row);
    expect(onOpenIssue).not.toHaveBeenCalled();
  });
});
