import { act, fireEvent, render, renderHook, screen, waitFor, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createReviewApi } from "@workspace/workspace/model/reviewApi";
import { createPracticeApi } from "@workspace/workspace/model/practiceApi";
import { useReviewQueue } from "@workspace/workspace/model/useReviewQueue";
import { WorkspaceReviewQueue } from "@workspace/workspace/ui/views/WorkspaceReviewQueue";
import { PracticeReviewActions } from "@workspace/workspace/ui/views/PracticeReviewActions";
import { getVideoPracticeStorageKeys, useVideoPractice } from "@workspace/workspace/model/useVideoPractice";

const runtime = vi.hoisted(() => ({ api: {}, host: {}, apiFactory: null }));
vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => runtime.apiFactory ? { ...runtime, api: runtime.apiFactory() } : runtime }));
vi.mock("@workspace/workspace/ui/shared/WorkspaceMarkdownMessage", () => ({ WorkspaceMarkdownMessage: ({ content }) => <span>{content}</span> }));

const point = { focus_id: "question:point-1", question_id: "question", point_id: "point-1", description: "解释测量与比较的关系", question_number: 1, queued: false,
  queued_purpose: null, queued_origin_attempt_id: null };
const owner = { workspace_id: "workspace-1", actor_id: "student-1" };
const item = { id: "review", key: "set:question", version: 2, queued: true, due_at: "2026-11-23T01:30:00+00:00", is_due: false,
  set_id: "set", set_title: "控制练习", question_id: "question", series_id: "series", series_title: "控制课程", video_id: "video", video_title: "闭环控制",
  question: { id: "question", prompt: "为何需要比较实际输出和目标值？" }, attempt_id: "attempt", assessment_status: "weak", weak_points: [point], citations: [] };
const response = { scope: owner, items: [item], courses: [{ id: "series", title: "控制课程" }, { id: "other", title: "另一门课程" }], total: 1, has_more: false };
const scheduleReceipt = (saved) => ({ scope: owner, id: saved.id, set_id: saved.set_id, question_id: saved.question_id, due_at: saved.due_at, version: saved.version });
const focusEnvelope = (points, setId = "set", attemptId = "attempt") => ({ points, scope: owner, set_id: setId, attempt_id: attemptId, source_version: 1 });
const focusSet = (id = "set") => ({ id, scope: owner, source_version: 1, questions: [item.question] });
const focusAttempt = (id = "attempt", setId = "set") => ({ id, attempt_id: id, set_id: setId, scope: owner });
let storage;

beforeEach(() => {
  runtime.apiFactory = null;
  const values = new Map();
  storage = { getItem: (key) => values.get(key) ?? null, setItem: (key, value) => values.set(key, value), removeItem: (key) => values.delete(key) };
  runtime.host = { storage };
  runtime.readerPreferences = { scope: owner };
  let saved = { ...item };
  let queued = true;
  runtime.api = {
    loadReviewQueue: vi.fn().mockImplementation(() => Promise.resolve({ ...response, items: queued ? [{ ...saved }] : [], total: queued ? 1 : 0 })),
    addReviewItem: vi.fn().mockResolvedValue({ ...scheduleReceipt({ ...item, version: 1 }), purpose: "remediation",
      origin_attempt_id: "attempt", source_version: 1, schedule_active: true }),
    scheduleReviewItem: vi.fn().mockImplementation((_reviewId, request) => {
      saved = { ...saved, due_at: request.due_at, version: request.expected_version + 1 };
      return Promise.resolve(scheduleReceipt(saved));
    }),
    removeReviewItem: vi.fn().mockImplementation((reviewId, expectedVersion) => {
      queued = false;
      return Promise.resolve({ scope: owner, id: reviewId, removed: true, version: expectedVersion });
    }),
    generatePracticeVariants: vi.fn().mockResolvedValue({ job_id: "variant-job", set_id: "variant-set", status: "queued" }),
    loadPracticeReviewFocus: vi.fn().mockImplementation((_series, _video, setId, attemptId) => Promise.resolve(focusEnvelope([point], setId, attemptId))),
  };
});

describe("review API boundaries", () => {
  it("uses read-only list requests and explicit versioned mutations", async () => {
    const fetchJson = vi.fn().mockResolvedValue({});
    const api = createReviewApi(fetchJson);
    await api.loadReviewQueue({ view: "weak", series_id: "课程/一", due: "all", offset: 20, limit: 20 });
    expect(fetchJson.mock.calls[0]).toHaveLength(1);
    expect(fetchJson.mock.calls[0][0]).toContain("series_id=%E8%AF%BE%E7%A8%8B%2F%E4%B8%80");
    await api.scheduleReviewItem("review/id", { due_at: "2026-11-23T01:30:00Z", expected_version: 2 });
    expect(fetchJson.mock.calls[1][0]).toBe("/api/reviews/review%2Fid");
    expect(fetchJson.mock.calls[1][1].method).toBe("PATCH");
    await api.removeReviewItem("review/id", 3);
    expect(fetchJson.mock.calls[2][0]).toBe("/api/reviews/review%2Fid?expected_version=3");
    expect(fetchJson.mock.calls[2][1].method).toBe("DELETE");
    const practice = createPracticeApi(fetchJson);
    await practice.generatePracticeVariants("series", "video", { request_id: "request", origin_set_id: "set" });
    expect(fetchJson.mock.calls[3][0]).toBe("/api/videos/series/video/practice/variants");
    expect(fetchJson.mock.calls[3][1].method).toBe("POST");
  });
});

describe("cross-course review queue", () => {
  it("separates the saved review date from the assessment and never calls a paused reminder due", async () => {
    const paused = { ...item, assessment_status: "stale", weak_points: [], purpose: "remediation", source_version: 2,
      schedule_source_version: 1, origin_attempt_id: "attempt", schedule_active: false, retention_eligible: false, is_due: false };
    runtime.api.loadReviewQueue.mockResolvedValue({ ...response, items: [paused] });
    render(<WorkspaceReviewQueue onOpenPractice={vi.fn()} />);
    const article = await screen.findByRole("article");
    expect(within(article).getByText("来源已更新")).toBeVisible();
    expect(within(article).getByText("提醒已暂停")).toBeVisible();
    expect(within(article).queryByText("已到期")).not.toBeInTheDocument();
    expect(article.querySelector("time")).toHaveAttribute("dateTime", paused.due_at);
    expect(article.querySelector(".review-queue-schedule-summary").compareDocumentPosition(article.querySelector(".review-queue-question")) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(runtime.api.scheduleReviewItem).not.toHaveBeenCalled();
    expect(runtime.api.removeReviewItem).not.toHaveBeenCalled();
  });

  it("loads without writes or AI and opens the exact draft or original history", async () => {
    const open = vi.fn();
    render(<WorkspaceReviewQueue onOpenPractice={open} />);
    await screen.findByRole("article", { name: "闭环控制的复习题" });
    expect(runtime.api.addReviewItem).not.toHaveBeenCalled();
    expect(runtime.api.scheduleReviewItem).not.toHaveBeenCalled();
    expect(runtime.api.generatePracticeVariants).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "重新回答这组练习" }));
    expect(open).toHaveBeenLastCalledWith({ seriesId: "series", videoId: "video", setId: "set", attemptId: null, questionId: "question", mode: "draft" });
    fireEvent.click(screen.getByRole("button", { name: "查看反馈，选择加练内容" }));
    expect(open).toHaveBeenLastCalledWith({ seriesId: "series", videoId: "video", setId: "set", attemptId: "attempt", questionId: "question", mode: "history" });
  });

  it("passes course and due filters then versioned explicit scheduling and removal", async () => {
    render(<WorkspaceReviewQueue />);
    await screen.findByRole("article");
    fireEvent.change(screen.getByRole("combobox", { name: "筛选复习课程" }), { target: { value: "series" } });
    await waitFor(() => expect(runtime.api.loadReviewQueue).toHaveBeenLastCalledWith(expect.objectContaining({ series_id: "series", offset: 0 })));
    fireEvent.change(screen.getByRole("combobox", { name: "筛选复习到期时间" }), { target: { value: "due" } });
    await waitFor(() => expect(runtime.api.loadReviewQueue).toHaveBeenLastCalledWith(expect.objectContaining({ due: "due" })));
    fireEvent.click(screen.getByRole("button", { name: "调整原复习安排" }));
    fireEvent.change(screen.getByLabelText("下次复习时间（本地时区）"), { target: { value: "2026-11-24T10:00" } });
    fireEvent.click(screen.getByRole("button", { name: "保存安排" }));
    await waitFor(() => expect(runtime.api.scheduleReviewItem).toHaveBeenCalledOnce());
    expect(runtime.api.scheduleReviewItem).toHaveBeenCalledWith("review", { due_at: new Date("2026-11-24T10:00").toISOString(), expected_version: 2,
      expected_workspace_id: owner.workspace_id, expected_actor_id: owner.actor_id });
    await waitFor(() => expect(screen.getByRole("button", { name: "移出队列" })).toBeEnabled());
    fireEvent.click(screen.getByRole("button", { name: "移出队列" }));
    await waitFor(() => expect(runtime.api.removeReviewItem).toHaveBeenCalledWith("review", 3, owner));
    expect(runtime.api.generatePracticeVariants).not.toHaveBeenCalled();
  });

  it("adds a candidate only after an explicit click and never treats uncertain feedback as wrong", async () => {
    runtime.api.loadReviewQueue.mockResolvedValue({ ...response, items: [{ ...item, id: null, queued: false }] });
    render(<WorkspaceReviewQueue />);
    const add = await screen.findByRole("button", { name: "加入复习队列" });
    expect(runtime.api.addReviewItem).not.toHaveBeenCalled();
    fireEvent.click(add);
    await waitFor(() => expect(runtime.api.addReviewItem).toHaveBeenCalledWith({ set_id: "set", question_id: "question", attempt_id: "attempt",
      expected_workspace_id: owner.workspace_id, expected_actor_id: owner.actor_id }));
  });

  it("shows stale schedules as historical and prevents a variant action", async () => {
    runtime.api.loadReviewQueue.mockResolvedValue({ ...response, items: [{ ...item, assessment_status: "stale", weak_points: [], is_due: false }] });
    render(<WorkspaceReviewQueue onOpenPractice={vi.fn()} />);
    await screen.findByText("来源已更新");
    expect(screen.queryByRole("button", { name: "查看反馈，选择加练内容" })).not.toBeInTheDocument();
    expect(screen.queryByText("待巩固")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "查看原练习" })).toBeVisible();
  });

  it("rejects delayed reads from a previous filter", async () => {
    let resolveFirst;
    runtime.api.loadReviewQueue.mockImplementationOnce(() => new Promise((resolve) => { resolveFirst = resolve; })).mockResolvedValue({ ...response, items: [{ ...item, series_id: "other", video_title: "新课程结果" }] });
    const { result } = renderHook(() => useReviewQueue({ api: runtime.api, scope: owner }));
    await waitFor(() => expect(runtime.api.loadReviewQueue).toHaveBeenCalledOnce());
    act(() => result.current.changeFilters({ series_id: "other" }));
    await waitFor(() => expect(result.current.items[0]?.video_title).toBe("新课程结果"));
    await act(async () => { resolveFirst(response); });
    expect(result.current.items[0].video_title).toBe("新课程结果");
  });

  it("retries a failed post-mutation read without submitting the arrangement again", async () => {
    const { result } = renderHook(() => useReviewQueue({ api: runtime.api, scope: owner }));
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    runtime.api.loadReviewQueue.mockRejectedValueOnce(new Error("读取失败"));
    await act(async () => { await result.current.schedule(item, "2026-11-24T01:00:00Z"); });
    expect(result.current.items).toHaveLength(1);
    expect(result.current.error).toBe("读取失败");
    await act(async () => { await result.current.refresh(); });
    expect(runtime.api.scheduleReviewItem).toHaveBeenCalledOnce();
    expect(result.current.error).toBe("");
  });

  it("does not refresh another host when an earlier mutation finishes late", async () => {
    let resolveMutation;
    const firstApi = runtime.api;
    firstApi.scheduleReviewItem.mockImplementation(() => new Promise((resolve) => { resolveMutation = resolve; }));
    const secondApi = { ...firstApi, loadReviewQueue: vi.fn().mockResolvedValue({ ...response, items: [{ ...item, video_title: "另一个工作区" }] }) };
    const mounted = renderHook(({ api }) => useReviewQueue({ api, scope: owner }), { initialProps: { api: firstApi } });
    await waitFor(() => expect(mounted.result.current.items).toHaveLength(1));
    let mutation;
    act(() => { mutation = mounted.result.current.schedule(item, "2026-11-24T01:00:00Z"); });
    mounted.rerender({ api: secondApi });
    await waitFor(() => expect(mounted.result.current.items[0]?.video_title).toBe("另一个工作区"));
    await act(async () => { resolveMutation({ version: 3 }); await mutation; });
    expect(secondApi.loadReviewQueue).toHaveBeenCalledOnce();
    expect(mounted.result.current.items[0].video_title).toBe("另一个工作区");
  });

  it("returns to a valid page when removing the last record of a later page", async () => {
    let removed = false;
    runtime.api.loadReviewQueue.mockImplementation((filters) => Promise.resolve({ ...response,
      total: removed ? 20 : 21, items: filters.offset ? removed ? [] : [item] : [item], has_more: !removed && filters.offset === 0 }));
    runtime.api.removeReviewItem.mockImplementation(() => { removed = true; return Promise.resolve({ scope: owner, id: item.id, removed: true, version: item.version }); });
    const mounted = renderHook(() => useReviewQueue({ api: runtime.api, scope: owner }));
    await waitFor(() => expect(mounted.result.current.total).toBe(21));
    act(() => mounted.result.current.nextPage());
    await waitFor(() => expect(runtime.api.loadReviewQueue).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 20 })));
    await act(async () => { await mounted.result.current.remove(item); });
    await waitFor(() => expect(mounted.result.current.filters.offset).toBe(0));
    await waitFor(() => expect(mounted.result.current.items).toHaveLength(1));
    expect(runtime.api.removeReviewItem).toHaveBeenCalledOnce();
  });

  it("waits for a verified owner and refuses a mismatching scope echo", async () => {
    const mounted = renderHook(({ scope }) => useReviewQueue({ api: runtime.api, scope }), { initialProps: { scope: null } });
    expect(runtime.api.loadReviewQueue).not.toHaveBeenCalled();
    await act(async () => { await mounted.result.current.schedule(item, "2026-11-24T01:00:00Z"); });
    expect(runtime.api.scheduleReviewItem).not.toHaveBeenCalled();
    runtime.api.loadReviewQueue.mockResolvedValueOnce({ ...response, scope: { ...owner, actor_id: "other" } });
    mounted.rerender({ scope: owner });
    await waitFor(() => expect(mounted.result.current.scopeBlocked).toBe(true));
    expect(mounted.result.current.items).toHaveLength(0);
    expect(mounted.result.current.undo).toBeNull();
    expect(mounted.result.current.scopeConfirmed).toBe(false);
  });

  it("undoes only the last confirmed reschedule using the acknowledged version and scope", async () => {
    const { result } = renderHook(() => useReviewQueue({ api: runtime.api, scope: owner }));
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    await act(async () => { await result.current.schedule(item, "2026-11-24T01:00:00Z"); });
    expect(result.current.undo.previousDueAt).toBe(item.due_at);
    expect(result.current.undo.item.version).toBe(3);
    await act(async () => { await result.current.undoLastSchedule(); });
    expect(runtime.api.scheduleReviewItem).toHaveBeenLastCalledWith("review", { due_at: item.due_at, expected_version: 3,
      expected_workspace_id: owner.workspace_id, expected_actor_id: owner.actor_id });
    expect(result.current.undo).toBeNull();
    expect(result.current.items[0].version).toBe(4);
    expect(result.current.items[0].due_at).toBe(item.due_at);
    expect(runtime.api.generatePracticeVariants).not.toHaveBeenCalled();
  });

  it("does not blindly undo over a newer server schedule and exposes only a same-owner current value", async () => {
    const { result } = renderHook(() => useReviewQueue({ api: runtime.api, scope: owner }));
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    await act(async () => { await result.current.schedule(item, "2026-11-24T01:00:00Z"); });
    const current = scheduleReceipt({ ...item, version: 4, due_at: "2026-12-01T01:00:00Z" });
    runtime.api.scheduleReviewItem.mockRejectedValueOnce(Object.assign(new Error("另一窗口已改期"), { status: 409,
      code: "review_version_conflict", detail: { current } }));
    await act(async () => { await result.current.undoLastSchedule(); });
    expect(result.current.undo).toBeNull();
    expect(result.current.conflicts[item.key].current).toEqual(current);
    expect(runtime.api.scheduleReviewItem).toHaveBeenCalledTimes(2);
    act(() => result.current.useCurrent(item));
    expect(result.current.items[0].due_at).toBe(current.due_at);
    expect(runtime.api.scheduleReviewItem).toHaveBeenCalledTimes(2);
  });

  it("retains a lost-response draft, offers no undo, and retries only the read", async () => {
    const { result } = renderHook(() => useReviewQueue({ api: runtime.api, scope: owner }));
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    runtime.api.scheduleReviewItem.mockRejectedValueOnce(new Error("改期响应丢失"));
    await act(async () => { await result.current.schedule(item, "2026-11-24T01:00:00Z"); });
    expect(result.current.uncertain[item.key]).toBeDefined();
    expect(result.current.undo).toBeNull();
    expect(runtime.api.loadReviewQueue).toHaveBeenCalledOnce();
    await act(async () => { await result.current.schedule(item, "2026-11-25T01:00:00Z"); });
    expect(runtime.api.scheduleReviewItem).toHaveBeenCalledOnce();
    await act(async () => { await result.current.refresh(); });
    expect(result.current.uncertain).toEqual({});
    expect(result.current.undo).toBeNull();
    expect(runtime.api.scheduleReviewItem).toHaveBeenCalledOnce();
  });

  it("preserves typed scheduling input after a newer read and requires an explicit comparison choice", async () => {
    render(<WorkspaceReviewQueue />);
    fireEvent.click(await screen.findByRole("button", { name: "调整原复习安排" }));
    const date = await screen.findByLabelText("下次复习时间（本地时区）");
    fireEvent.change(date, { target: { value: "2026-11-24T10:00" } });
    runtime.api.loadReviewQueue.mockResolvedValueOnce({ ...response, items: [{ ...item, version: 4, due_at: "2026-11-25T01:00:00Z" }] });
    fireEvent.click(screen.getByRole("button", { name: "重新读取", exact: true }));
    await screen.findByText("安排已更新，你填写的时间还在。请比较后选择。");
    expect(date).toHaveValue("2026-11-24T10:00");
    expect(screen.getByRole("button", { name: "保存安排" })).toBeDisabled();
    expect(runtime.api.scheduleReviewItem).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "保留已保存的安排" }));
    expect(date.value).not.toBe("2026-11-24T10:00");
    expect(runtime.api.scheduleReviewItem).not.toHaveBeenCalled();
  });

  it("freezes repeated quick-date clicks and shows undo only after the exact save is acknowledged", async () => {
    render(<WorkspaceReviewQueue />);
    fireEvent.click(await screen.findByRole("button", { name: "调整原复习安排" }));
    const quick = await screen.findByRole("button", { name: "安排到明天 09:00" });
    let resolveSave;
    runtime.api.scheduleReviewItem.mockImplementationOnce(() => new Promise((resolve) => { resolveSave = resolve; }));
    fireEvent.click(quick);
    fireEvent.click(quick);
    expect(runtime.api.scheduleReviewItem).toHaveBeenCalledOnce();
    expect(screen.queryByRole("button", { name: "撤销上次改期" })).not.toBeInTheDocument();
    const request = runtime.api.scheduleReviewItem.mock.calls[0][1];
    const local = new Date(request.due_at);
    expect(local.getHours()).toBe(9);
    expect(local.getMinutes()).toBe(0);
    const saved = { ...item, due_at: request.due_at, version: 3 };
    runtime.api.loadReviewQueue.mockResolvedValueOnce({ ...response, items: [saved] });
    await act(async () => { resolveSave(scheduleReceipt(saved)); });
    expect(await screen.findByRole("button", { name: "撤销上次改期" })).toBeEnabled();
  });

  it("moves focus to the next visible question without writes, AI or mastery updates", async () => {
    const second = { ...item, id: "review-2", key: "set:question-2", question_id: "question-2", video_title: "下一节课程" };
    runtime.api.loadReviewQueue.mockResolvedValueOnce({ ...response, items: [item, second], total: 2 });
    render(<WorkspaceReviewQueue />);
    const first = await screen.findByRole("article", { name: "闭环控制的复习题" });
    fireEvent.click(within(first).getByRole("button", { name: "下一题" }));
    expect(screen.getByRole("article", { name: "下一节课程的复习题" })).toHaveFocus();
    expect(runtime.api.loadReviewQueue).toHaveBeenCalledOnce();
    expect(runtime.api.scheduleReviewItem).not.toHaveBeenCalled();
    expect(runtime.api.addReviewItem).not.toHaveBeenCalled();
    expect(runtime.api.generatePracticeVariants).not.toHaveBeenCalled();
  });

  it("reads at most the next bounded page for next question and cancels its focus after a filter switch", async () => {
    const second = { ...item, id: "review-2", key: "set:question-2", question_id: "question-2", video_title: "下一页" };
    runtime.api.loadReviewQueue.mockImplementation((filters) => Promise.resolve({ ...response,
      items: filters.offset ? [second] : [item], total: 2, has_more: !filters.offset }));
    const { result } = renderHook(() => useReviewQueue({ api: runtime.api, scope: owner, pageSize: 1 }));
    await waitFor(() => expect(result.current.items).toHaveLength(1));
    act(() => result.current.nextQuestion(item));
    await waitFor(() => expect(result.current.focusRequest?.key).toBe(second.key));
    expect(runtime.api.loadReviewQueue).toHaveBeenLastCalledWith(expect.objectContaining({ offset: 1, limit: 1 }));
    expect(runtime.api.loadReviewQueue).toHaveBeenCalledTimes(2);
    act(() => result.current.changeFilters({ series_id: "other" }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.focusRequest).toBeNull();
    expect(runtime.api.scheduleReviewItem).not.toHaveBeenCalled();
  });

  it("clears queues, pending mutations and undo when the actor changes on the same API object", async () => {
    const mounted = renderHook(({ scope }) => useReviewQueue({ api: runtime.api, scope }), { initialProps: { scope: owner } });
    await waitFor(() => expect(mounted.result.current.items).toHaveLength(1));
    await act(async () => { await mounted.result.current.schedule(item, "2026-11-24T01:00:00Z"); });
    expect(mounted.result.current.undo).not.toBeNull();
    let resolveOld;
    runtime.api.scheduleReviewItem.mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }));
    let updating;
    act(() => { updating = mounted.result.current.schedule(mounted.result.current.items[0], "2026-11-25T01:00:00Z"); });
    const other = { ...owner, actor_id: "other" };
    runtime.api.loadReviewQueue.mockResolvedValueOnce({ ...response, scope: other, items: [], total: 0 });
    mounted.rerender({ scope: other });
    await waitFor(() => expect(mounted.result.current.scopeConfirmed).toBe(true));
    expect(mounted.result.current.undo).toBeNull();
    expect(mounted.result.current.pending).toEqual([]);
    expect(mounted.result.current.items).toHaveLength(0);
    await act(async () => { resolveOld(scheduleReceipt({ ...item, version: 4, due_at: "2026-11-25T01:00:00Z" })); await updating; });
    expect(mounted.result.current.items).toHaveLength(0);
    expect(mounted.result.current.scope.actor_id).toBe("other");
  });
});

describe("explicit weak point transfer practice", () => {
  it("renders nothing without state-update loops when a legacy host supplies a fresh unsupported API", () => {
    runtime.apiFactory = vi.fn(() => ({}));
    const { container } = render(<PracticeReviewActions seriesId="series" videoId="video" practiceSet={{ id: "set" }} attempt={{ id: "attempt" }} />);
    expect(container).toBeEmptyDOMElement();
    expect(runtime.apiFactory).toHaveBeenCalledOnce();
    expect(runtime.api.loadPracticeReviewFocus).not.toHaveBeenCalled();
  });

  it("requires one to three selected points and does not generate merely by reading or selecting", async () => {
    const points = [1, 2, 3, 4].map((number) => ({ ...point, point_id: `point-${number}`, focus_id: `question:point-${number}`, description: `薄弱评分点 ${number}` }));
    runtime.api.loadPracticeReviewFocus.mockResolvedValue(focusEnvelope(points));
    const generate = vi.fn().mockResolvedValue(true);
    render(<PracticeReviewActions seriesId="series" videoId="video" practiceSet={focusSet()} attempt={focusAttempt()} onGenerateVariant={generate} />);
    await screen.findByLabelText("薄弱评分点 1");
    const button = screen.getByRole("button", { name: "生成所选薄弱点的变式练习（AI）" });
    expect(button).toBeDisabled();
    for (const number of [1, 2, 3]) fireEvent.click(screen.getByLabelText(`薄弱评分点 ${number}`));
    expect(screen.getByLabelText("薄弱评分点 4")).toBeDisabled();
    expect(generate).not.toHaveBeenCalled();
    fireEvent.click(button);
    await waitFor(() => expect(generate).toHaveBeenCalledOnce());
    expect(generate).toHaveBeenCalledWith(expect.objectContaining({ origin_set_id: "set", origin_attempt_id: "attempt", focus_points: [
      { question_id: "question", point_id: "point-1" }, { question_id: "question", point_id: "point-2" }, { question_id: "question", point_id: "point-3" },
    ] }));
  });

  it("freezes repeated explicit generation clicks while the request is pending", async () => {
    let resolveGeneration;
    const generate = vi.fn(() => new Promise((resolve) => { resolveGeneration = resolve; }));
    render(<PracticeReviewActions seriesId="series" videoId="video" practiceSet={focusSet()} attempt={focusAttempt()} onGenerateVariant={generate} />);
    fireEvent.click(await screen.findByLabelText(point.description));
    const button = screen.getByRole("button", { name: "生成所选薄弱点的变式练习（AI）" });
    fireEvent.click(button);
    fireEvent.click(button);
    expect(generate).toHaveBeenCalledOnce();
    expect(button).toBeDisabled();
    await act(async () => { resolveGeneration(true); });
  });

  it("adds a weak question without generating and fences late focus responses after switching video", async () => {
    const generate = vi.fn();
    const mounted = render(<PracticeReviewActions seriesId="series" videoId="video" practiceSet={focusSet()} attempt={focusAttempt()} onGenerateVariant={generate} />);
    await screen.findByRole("button", { name: "加入第 1 题复习" });
    fireEvent.click(screen.getByRole("button", { name: "加入第 1 题复习" }));
    await screen.findByText("已加入复习队列");
    expect(runtime.api.addReviewItem).toHaveBeenCalledOnce();
    expect(generate).not.toHaveBeenCalled();
    let resolveOld;
    runtime.api.loadPracticeReviewFocus.mockImplementationOnce(() => new Promise((resolve) => { resolveOld = resolve; }))
      .mockResolvedValue(focusEnvelope([{ ...point, description: "新视频薄弱点" }], "new-set", "new-attempt"));
    mounted.rerender(<PracticeReviewActions seriesId="series" videoId="old" practiceSet={focusSet("old-set")} attempt={focusAttempt("old-attempt", "old-set")} onGenerateVariant={generate} />);
    await waitFor(() => expect(runtime.api.loadPracticeReviewFocus).toHaveBeenLastCalledWith("series", "old", "old-set", "old-attempt"));
    mounted.rerender(<PracticeReviewActions seriesId="series" videoId="new" practiceSet={focusSet("new-set")} attempt={focusAttempt("new-attempt", "new-set")} onGenerateVariant={generate} />);
    await screen.findByLabelText("新视频薄弱点");
    await act(async () => { resolveOld(focusEnvelope([{ ...point, description: "旧视频迟到薄弱点" }], "old-set", "old-attempt")); });
    expect(screen.queryByLabelText("旧视频迟到薄弱点")).not.toBeInTheDocument();
  });

  it("uses the durable generation receipt and replays the same variant request after an uncertain response", async () => {
    runtime.api.loadVideoPractice = vi.fn().mockResolvedValue({ scope: owner, sets: [{ id: "set" }], supported_question_types: ["short_answer"], supports_request_lookup: true });
    runtime.api.loadPracticeSet = vi.fn().mockResolvedValue({ id: "set", scope: owner, source_version: 1,
      questions: [{ id: "question", prompt: "问题", type: "short_answer" }], attempts: [] });
    runtime.api.subscribeDurableJobProgress = vi.fn(() => vi.fn());
    runtime.api.loadJob = vi.fn().mockResolvedValue({ status: "running" });
    runtime.api.generatePracticeVariants.mockRejectedValueOnce(new Error("受理响应丢失"));
    const { result } = renderHook(() => useVideoPractice({ api: runtime.api, storage, owner, seriesId: "series", videoId: "video" }));
    await waitFor(() => expect(result.current.loading).toBe(false));
    expect(result.current.scopeConfirmed).toBe(true);
    expect(result.current.selectedSet?.id).toBe("set");
    expect(result.current.error).toBe("");
    const request = { origin_set_id: "set", origin_attempt_id: "attempt", focus_points: [{ question_id: "question", point_id: "point-1" }], question_count: 3 };
    await act(async () => { await result.current.generateVariant(request); });
    expect(result.current.requestRecovery.phase).toBe("uncertain");
    const first = runtime.api.generatePracticeVariants.mock.calls[0][2];
    await act(async () => { await result.current.replayOriginalRequest(); });
    expect(runtime.api.generatePracticeVariants.mock.calls[1][2]).toEqual(first);
    expect(result.current.job.id).toBe("variant-job");
  });

  it("opens an externally selected historical set while preserving an independent draft", async () => {
    runtime.api.loadVideoPractice = vi.fn().mockResolvedValue({ scope: owner, sets: [{ id: "newer" }, { id: "set" }] });
    runtime.api.loadPracticeSet = vi.fn().mockImplementation((_series, _video, setId) => Promise.resolve({ id: setId, scope: owner, source_version: 1,
      questions: [{ id: "question", prompt: "问题", type: "short_answer" }], attempts: setId === "set" ? [{ id: "attempt", status: "succeeded" }] : [] }));
    runtime.api.loadPracticeAttempt = vi.fn().mockResolvedValue({ id: "attempt", attempt_id: "attempt", set_id: "set", scope: owner,
      status: "succeeded", answers: [{ question_id: "question", answer: "历史答案" }] });
    const keys = getVideoPracticeStorageKeys(runtime.api, owner, "series", "video");
    storage.setItem(keys.draft("set"), JSON.stringify({ question: "独立草稿" }));
    const { result } = renderHook(() => useVideoPractice({ api: runtime.api, storage, owner, seriesId: "series", videoId: "video",
      initialSetId: "set", initialAttemptId: "attempt", initialMode: "history", entryRevision: 1 }));
    await waitFor(() => expect(result.current.attempt?.id).toBe("attempt"));
    expect(result.current.scopeConfirmed).toBe(true);
    expect(result.current.error).toBe("");
    expect(result.current.selectedSet.id).toBe("set");
    act(() => result.current.continueDraft());
    expect(result.current.answers.question).toBe("独立草稿");
  });
});
