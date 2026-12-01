import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceReviewQueue } from "@workspace/workspace/ui/views/WorkspaceReviewQueue";

const runtime = vi.hoisted(() => ({ api: {}, readerPreferences: {} }));
vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => runtime }));
vi.mock("@workspace/workspace/ui/shared/WorkspaceMarkdownMessage", () => ({ WorkspaceMarkdownMessage: ({ content }) => <span>{content}</span> }));

const owner = { workspace_id: "onboarding-workspace", actor_id: "onboarding-student" };
const courses = [{ id: "control", title: "控制课程" }, { id: "network", title: "网络课程" }];
const item = { id: "review", key: "set:question", version: 2, queued: true, due_at: "2026-12-01T01:00:00Z", is_due: false,
  set_id: "set", set_title: "控制练习", question_id: "question", series_id: "control", series_title: "控制课程", video_id: "video", video_title: "闭环控制",
  question: { id: "question", prompt: "为什么需要比较目标和实际输出？" }, attempt_id: "attempt", assessment_status: "weak",
  weak_points: [{ focus_id: "question:condition", description: "说明比较成立的条件" }], citations: [] };
const empty = { scope: owner, items: [], courses, total: 0, has_more: false };

function expectNoMutations() {
  for (const method of ["addReviewItem", "scheduleReviewItem", "removeReviewItem", "generatePracticeVariants", "generatePractice"]) {
    expect(runtime.api[method]).not.toHaveBeenCalled();
  }
}

beforeEach(() => {
  runtime.readerPreferences = { scope: owner };
  runtime.api = {
    loadReviewQueue: vi.fn().mockResolvedValue(empty),
    addReviewItem: vi.fn(),
    scheduleReviewItem: vi.fn(),
    removeReviewItem: vi.fn(),
    generatePracticeVariants: vi.fn(),
    generatePractice: vi.fn(),
  };
});

describe("review onboarding and navigation", () => {
  it("keeps filters and one real practice action available before opening optional help", async () => {
    const start = vi.fn();
    render(<WorkspaceReviewQueue onStartPractice={start} />);
    await screen.findByRole("heading", { name: "还没有复习安排" });
    const guide = screen.getByRole("button", { name: "如何使用" });
    expect(guide).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("group", { name: "复习分类" })).toBeVisible();
    expect(screen.getByRole("combobox", { name: "筛选复习课程" })).toBeVisible();
    expect(screen.getByRole("button", { name: "去课程做一次练习" })).toBeVisible();
    fireEvent.click(guide);
    expect(screen.getByText("先完成一次课程练习")).toBeVisible();
    expect(screen.getByText("挑题并选择时间")).toBeVisible();
    expect(screen.getByText("到时间再回来")).toBeVisible();
    expect(screen.queryByRole("heading", { level: 1 })).not.toBeInTheDocument();
    const actions = screen.getAllByRole("button", { name: "去课程做一次练习" });
    expect(actions).toHaveLength(1);
    fireEvent.click(actions[0]);
    expect(start).toHaveBeenCalledOnce();
    expect(runtime.api.loadReviewQueue).toHaveBeenCalledOnce();
    expectNoMutations();
  });

  it("uses the supplied action label and never shows a dead practice button", async () => {
    const mounted = render(<WorkspaceReviewQueue />);
    await screen.findByRole("heading", { name: "还没有复习安排" });
    expect(screen.queryByRole("button", { name: "去课程做一次练习" })).not.toBeInTheDocument();
    const start = vi.fn();
    mounted.rerender(<WorkspaceReviewQueue onStartPractice={start} startPracticeLabel="选择一门课开始" />);
    fireEvent.click(screen.getByRole("button", { name: "选择一门课开始" }));
    expect(start).toHaveBeenCalledOnce();
    expectNoMutations();
  });

  it("keeps a manually closed guide closed after another empty read", async () => {
    render(<WorkspaceReviewQueue onStartPractice={vi.fn()} />);
    const guide = screen.getByRole("button", { name: "如何使用" });
    await screen.findByRole("heading", { name: "还没有复习安排" });
    fireEvent.click(guide);
    expect(guide).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(guide);
    fireEvent.click(screen.getByRole("button", { name: "重新读取", exact: true }));
    await screen.findByRole("heading", { name: "还没有复习安排" });
    expect(guide).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: "去课程做一次练习" })).toBeVisible();
    expectNoMutations();
  });

  it("blocks the practice navigation when a refresh cannot verify the owner", async () => {
    const start = vi.fn();
    render(<WorkspaceReviewQueue onStartPractice={start} />);
    const action = await screen.findByRole("button", { name: "去课程做一次练习" });
    runtime.api.loadReviewQueue.mockResolvedValueOnce({ ...empty, scope: { ...owner, actor_id: "different-student" } });
    fireEvent.click(screen.getByRole("button", { name: "重新读取", exact: true }));
    await screen.findByRole("alert");
    expect(action).toBeDisabled();
    fireEvent.click(action);
    expect(start).not.toHaveBeenCalled();
    expect(screen.queryByRole("heading", { name: "还没有复习安排" })).not.toBeInTheDocument();
    expectNoMutations();
  });

  it("explains a filtered empty result without implying there are no saved arrangements", async () => {
    runtime.api.loadReviewQueue.mockImplementation((filters) => Promise.resolve(filters.series_id
      ? empty : { ...empty, items: [item], total: 1 }));
    render(<WorkspaceReviewQueue onStartPractice={vi.fn()} />);
    await screen.findByRole("article");
    fireEvent.change(screen.getByRole("combobox", { name: "筛选复习课程" }), { target: { value: "network" } });
    await screen.findByRole("heading", { name: "当前筛选没有题目" });
    expect(screen.queryByRole("heading", { name: "还没有复习安排" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "如何使用" })).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(screen.getByRole("button", { name: "清除筛选" }));
    await screen.findByRole("article");
    expect(screen.getByRole("combobox", { name: "筛选复习课程" })).toHaveValue("");
    expect(runtime.api.loadReviewQueue).toHaveBeenLastCalledWith(expect.objectContaining({ series_id: "", due: "all", offset: 0 }));
    expectNoMutations();
  });

  it("keeps the reliable weak and retention queries behind understandable labels", async () => {
    render(<WorkspaceReviewQueue />);
    await screen.findByRole("heading", { name: "还没有复习安排" });
    fireEvent.click(screen.getByRole("button", { name: "需要巩固", exact: true }));
    await screen.findByRole("heading", { name: "暂时没有需要巩固的题" });
    expect(runtime.api.loadReviewQueue).toHaveBeenLastCalledWith(expect.objectContaining({ view: "weak", due: "all", offset: 0 }));
    expect(screen.getByText(/待复核的反馈不会被当成答错/)).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "过几天再练", exact: true }));
    await screen.findByRole("heading", { name: "暂时没有可再次练习的题" });
    expect(runtime.api.loadReviewQueue).toHaveBeenLastCalledWith(expect.objectContaining({ view: "retention", due: "all", offset: 0 }));
    expectNoMutations();
  });

  it("keeps saved arrangements and scheduling drafts through guide changes and a failed refresh", async () => {
    runtime.api.loadReviewQueue.mockResolvedValue({ ...empty, items: [item], total: 1 });
    render(<WorkspaceReviewQueue onStartPractice={vi.fn()} />);
    const article = await screen.findByRole("article");
    const guide = screen.getByRole("button", { name: "如何使用" });
    expect(guide).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(within(article).getByRole("button", { name: "调整原复习安排" }));
    const date = screen.getByLabelText("下次复习时间（本地时区）");
    fireEvent.change(date, { target: { value: "2026-12-03T10:00" } });
    fireEvent.click(guide);
    expect(guide).toHaveAttribute("aria-expanded", "true");
    fireEvent.click(guide);
    expect(date).toHaveValue("2026-12-03T10:00");
    runtime.api.loadReviewQueue.mockRejectedValueOnce(new Error("暂时无法连接"));
    fireEvent.click(screen.getByRole("button", { name: "重新读取", exact: true }));
    await screen.findByRole("alert");
    expect(screen.getByRole("article")).toBe(article);
    expect(date).toHaveValue("2026-12-03T10:00");
    expect(guide).toHaveAttribute("aria-expanded", "false");
    expectNoMutations();
  });

  it("does not present an unconfirmed or failed read as a first-use empty state", async () => {
    let rejectRead;
    runtime.api.loadReviewQueue.mockImplementation(() => new Promise((_resolve, reject) => { rejectRead = reject; }));
    render(<WorkspaceReviewQueue onStartPractice={vi.fn()} />);
    expect(screen.queryByRole("heading", { name: "还没有复习安排" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "如何使用" })).toHaveAttribute("aria-expanded", "false");
    await act(async () => { rejectRead(new Error("读取失败")); });
    expect(screen.getByRole("alert")).toHaveTextContent("读取失败");
    expect(screen.queryByRole("heading", { name: "还没有复习安排" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "如何使用" }));
    expect(screen.getByRole("button", { name: "去课程做一次练习" })).toBeDisabled();
    expectNoMutations();
  });

  it("does not read or navigate to practice before the owner is known", () => {
    runtime.readerPreferences = { scope: null };
    const start = vi.fn();
    render(<WorkspaceReviewQueue onStartPractice={start} />);
    expect(runtime.api.loadReviewQueue).not.toHaveBeenCalled();
    expect(screen.queryByRole("button", { name: "去课程做一次练习" })).not.toBeInTheDocument();
    expect(start).not.toHaveBeenCalled();
    expectNoMutations();
  });
});
