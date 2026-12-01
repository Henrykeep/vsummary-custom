import { useLayoutEffect, useRef } from "react";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceTaskCenter } from "@workspace/workspace/ui/views/WorkspaceTaskCenter";
import { safeTaskDetail, taskRecoveryAdvice, validateTaskList } from "@workspace/workspace/model/taskCenter";
import { savedTaskNavigation } from "@workspace/workspace/model/savedContentNavigation";

const mocks = vi.hoisted(() => ({ api: { loadJobs: vi.fn(), cancelDurableJob: vi.fn() }, onDialogLayout: vi.fn(), onConfirmLayout: vi.fn() }));
vi.mock("@workspace/runtime/WorkspaceProvider", () => ({ useWorkspaceRuntime: () => ({ api: mocks.api }) }));
vi.mock("@workspace/workspace/ui/shared/WorkspaceDialog", () => ({ WorkspaceDialog: ({ open, title, description, children }) => {
  const root = useRef(null);
  useLayoutEffect(() => { if (open && root.current) mocks.onDialogLayout(root.current); });
  return open ? <section ref={root} aria-label={title}><h3>{title}</h3><p>{description}</p>{children}</section> : null;
} }));
vi.mock("@workspace/workspace/ui/shared/WorkspaceConfirmDialog", () => ({ WorkspaceConfirmDialog: ({ open, onConfirm, onCancel }) => {
  useLayoutEffect(() => { mocks.onConfirmLayout({ open, onConfirm }); });
  return open ? <div><button onClick={onConfirm}>请求取消</button><button onClick={onCancel}>继续执行</button></div> : null;
} }));

const library = { series: [{ id: "course", title: "ROS课程", videos: [{ id: "video", title: "节点通信" }] }] };
function task(overrides = {}) { return { job_id: "job", operation: "generate_summary", status: "succeeded", resource: { type: "video", id: "video" }, created_at: "2026-11-22T00:00:00Z", ...overrides }; }
beforeEach(() => {
  vi.clearAllMocks();
  mocks.onDialogLayout.mockReset();
  mocks.onConfirmLayout.mockReset();
  mocks.api.loadJobs.mockResolvedValue({ total: 0, items: [] });
  mocks.api.cancelDurableJob.mockResolvedValue({ status: "cancelling" });
});

describe("workspace task center", () => {
  it.each([
    ["download_linked_video", "下载视频", "preview", "video"],
    ["generate_series_mindmap", "课程导图", "series-mindmap", "series"],
    ["generate_summary", "整理课节", "ai-summary", "video"],
    ["generate_video_knowledge_cards", "知识卡片", "knowledge-cards", "video"],
    ["generate_video_mindmap", "思维导图", "mindmap", "video"],
  ])("names stored %s tasks and opens the matching saved tool", async (operation, label, toolId, resourceType) => {
    const resource = { type: resourceType, id: resourceType === "series" ? "course" : "video" };
    mocks.api.loadJobs.mockResolvedValue({ total: 1, items: [task({ operation, resource })] });
    const onOpenResult = vi.fn();
    render(<WorkspaceTaskCenter open library={library} onOpenResource={result => onOpenResult(savedTaskNavigation(result))} />);
    expect(await screen.findByText(resourceType === "series" ? label : `${label} · ROS课程`)).toBeVisible();
    expect(screen.queryByText(/后台任务/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "打开结果" }));
    expect(onOpenResult).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ seriesId: "course", toolId }));
    expect(mocks.api.cancelDurableJob).not.toHaveBeenCalled();
  });

  it("names index refresh tasks and opens retrieval settings rather than a video tool", async () => {
    mocks.api.loadJobs.mockResolvedValue({ total: 1, items: [task({ operation: "refresh_rag_index", resource: { type: "workspace", id: "workspace" } })] });
    const onOpenSettings = vi.fn();
    const onOpenResource = vi.fn();
    render(<WorkspaceTaskCenter open library={library} onOpenSettings={onOpenSettings} onOpenResource={onOpenResource} />);
    expect(await screen.findByText("更新检索")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "检查检索设置" }));
    expect(onOpenSettings).toHaveBeenCalledExactlyOnceWith("network");
    expect(onOpenResource).not.toHaveBeenCalled();
    expect(mocks.api.cancelDurableJob).not.toHaveBeenCalled();
  });

  it("loads shared workspace tasks and opens saved results without a mutation", async () => {
    mocks.api.loadJobs.mockResolvedValue({ total: 1, items: [task()] });
    const onOpenResource = vi.fn();
    render(<WorkspaceTaskCenter open library={library} onOpenResource={onOpenResource} />);
    fireEvent.click(await screen.findByRole("button", { name: "打开结果" }));
    expect(onOpenResource).toHaveBeenCalledWith(expect.objectContaining({ seriesId: "course", videoId: "video" }));
    expect(mocks.api.loadJobs).toHaveBeenCalledWith({ scope: "workspace", view: "active", offset: 0, limit: 20 });
    expect(mocks.api.cancelDurableJob).not.toHaveBeenCalled();
  });

  it("requires explicit confirmation to cancel a task", async () => {
    mocks.api.loadJobs.mockResolvedValue({ total: 1, items: [task({ status: "running", latest_event: { stage: "transcribe", stage_progress: 55, detail: "正在识别" } })] });
    render(<WorkspaceTaskCenter open library={library} />);
    expect(await screen.findByText(/本阶段 55%/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "取消", exact: true }));
    expect(mocks.api.cancelDurableJob).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "请求取消" }));
    await waitFor(() => expect(mocks.api.cancelDurableJob).toHaveBeenCalledExactlyOnceWith("job"));
  });

  it("labels numeric progress as the current stage even when a stage detail is absent", async () => {
    mocks.api.loadJobs.mockResolvedValue({ total: 1, items: [task({ status: "running", latest_event: { stage: "transcribe", stage_progress: 55 } })] });
    render(<WorkspaceTaskCenter open library={library} />);
    const progress = await screen.findByRole("progressbar", { name: "节点通信的本阶段进度" });
    expect(progress).toHaveAttribute("value", "55");
    expect(progress).toHaveAttribute("max", "100");
    expect(screen.getByText("本阶段 55%")).toBeVisible();
    expect(screen.getByText("当前阶段")).toBeVisible();
  });

  it.each([
    ["running", undefined], ["running", "55"], ["waiting_children", 75], ["succeeded", 100],
  ])("does not invent a whole-task percentage for %s with %s", async (status, stage_progress) => {
    mocks.api.loadJobs.mockResolvedValue({ total: 1, items: [task({ status, latest_event: { stage: "download", detail: "真实阶段说明", stage_progress } })] });
    render(<WorkspaceTaskCenter open library={library} />);
    await screen.findByText("节点通信");
    expect(screen.queryByRole("progressbar")).not.toBeInTheDocument();
    expect(screen.queryByText(/本阶段 \d+%/)).not.toBeInTheDocument();
    if (status !== "succeeded") expect(screen.getByText("真实阶段说明", { selector: "p" })).toBeVisible();
  });

  it("keeps recovery actions before a long readable error and preserves redaction", async () => {
    const failure = `第一行故障说明\n${"NoWhitespaceDiagnostic".repeat(30)}\n诊断结尾\napi_key=private-secret`;
    mocks.api.loadJobs.mockResolvedValue({ total: 1, items: [task({ status: "failed", failure_detail: failure })] });
    render(<WorkspaceTaskCenter open library={library} onOpenResource={vi.fn()} />);
    const action = await screen.findByRole("button", { name: "回到原课程" });
    const detail = screen.getByText(text => text.includes("诊断结尾"));
    expect(detail).toBeVisible();
    expect(detail.textContent).toBe(safeTaskDetail(failure));
    expect(action.compareDocumentPosition(detail) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(screen.queryByText(/private-secret/)).not.toBeInTheDocument();
  });

  it("rejects late reads after switching outcome filters", async () => {
    let resolve;
    mocks.api.loadJobs.mockImplementationOnce(() => new Promise(complete => { resolve = complete; })).mockResolvedValue({ total: 1, items: [task({ status: "failed", failure_code: "bilibili_risk_control" })] });
    render(<WorkspaceTaskCenter open library={library} />);
    fireEvent.click(screen.getByRole("button", { name: "需要处理" }));
    expect(await screen.findByText(/B站限制了当前请求/)).toBeInTheDocument();
    resolve({ total: 1, items: [task({ job_id: "stale", status: "running", latest_event: { detail: "旧任务不应显示" } })] });
    await waitFor(() => expect(screen.queryByText("旧任务不应显示")).not.toBeInTheDocument());
    expect(screen.getByText(/B站限制了当前请求/)).toBeInTheDocument();
  });

  it("does not paint a completed task under the attention filter before its read effect runs", async () => {
    mocks.api.loadJobs.mockImplementation(({ view }) => view === "attention" ? new Promise(() => {})
      : Promise.resolve(view === "completed" ? { total: 1, items: [task()] } : { total: 0, items: [] }));
    render(<WorkspaceTaskCenter open library={library} />);
    fireEvent.click(screen.getByRole("button", { name: "最近完成", exact: true }));
    await screen.findByText("节点通信");
    const frames = [];
    mocks.onDialogLayout.mockImplementation(root => {
      if (root.querySelector('[aria-pressed="true"]')?.textContent === "需要处理") frames.push({
        hasTask: Boolean(root.querySelector("article")), loading: root.querySelector('[role="status"]')?.textContent,
      });
    });
    fireEvent.click(screen.getByRole("button", { name: "需要处理", exact: true }));
    expect(frames.length).toBeGreaterThan(0);
    expect(frames[0]).toEqual({ hasTask: false, loading: "正在读取任务…" });
    expect(frames.every(frame => !frame.hasTask)).toBe(true);
  });

  it("does not paint a previous page while the next page read is still pending", async () => {
    mocks.api.loadJobs.mockImplementation(({ offset }) => offset ? new Promise(() => {}) : Promise.resolve({ total: 21, items: [task()] }));
    render(<WorkspaceTaskCenter open library={library} />);
    await screen.findByText("节点通信");
    const frames = [];
    mocks.onDialogLayout.mockImplementation(root => frames.push({
      hasTask: Boolean(root.querySelector("article")), loading: root.querySelector('[role="status"]')?.textContent,
    }));
    fireEvent.click(screen.getByRole("button", { name: "下一页", exact: true }));
    expect(frames.length).toBeGreaterThan(0);
    expect(frames[0]).toEqual({ hasTask: false, loading: "正在读取任务…" });
  });

  it("does not paint old results on the first reopened frame", async () => {
    mocks.api.loadJobs.mockResolvedValueOnce({ total: 1, items: [task()] }).mockImplementation(() => new Promise(() => {}));
    const mounted = render(<WorkspaceTaskCenter open library={library} />);
    await screen.findByText("节点通信");
    mounted.rerender(<WorkspaceTaskCenter open={false} library={library} />);
    const frames = [];
    mocks.onDialogLayout.mockImplementation(root => frames.push({
      hasTask: Boolean(root.querySelector("article")), loading: root.querySelector('[role="status"]')?.textContent,
    }));
    mounted.rerender(<WorkspaceTaskCenter open library={library} />);
    expect(frames.length).toBeGreaterThan(0);
    expect(frames[0]).toEqual({ hasTask: false, loading: "正在读取任务…" });
  });

  it("does not paint another API's results before replacement read effects run", async () => {
    const originalApi = mocks.api;
    originalApi.loadJobs.mockResolvedValue({ total: 1, items: [task()] });
    const mounted = render(<WorkspaceTaskCenter open library={library} />);
    await screen.findByText("节点通信");
    const frames = [];
    mocks.onDialogLayout.mockImplementation(root => frames.push({
      hasTask: Boolean(root.querySelector("article")), loading: root.querySelector('[role="status"]')?.textContent,
    }));
    try {
      mocks.api = { loadJobs: vi.fn(() => new Promise(() => {})), cancelDurableJob: vi.fn() };
      mounted.rerender(<WorkspaceTaskCenter open library={library} />);
      expect(frames.length).toBeGreaterThan(0);
      expect(frames[0]).toEqual({ hasTask: false, loading: "正在读取任务…" });
    } finally {
      mocks.api = originalApi;
    }
  });

  it("hides an old cancellation and rejects its retained callback on the first workspace-switch frame", async () => {
    const firstLibrary = { ...library, workspace: { id: "workspace-a" } };
    const nextLibrary = { ...library, workspace: { id: "workspace-b" } };
    mocks.api.loadJobs.mockResolvedValueOnce({ total: 1, items: [task({ job_id: "job-a", status: "running" })] })
      .mockResolvedValue({ total: 1, items: [task({ job_id: "job-b", status: "running" })] });
    const mounted = render(<WorkspaceTaskCenter open library={firstLibrary} />);
    fireEvent.click(await screen.findByRole("button", { name: "取消", exact: true }));
    const heldConfirm = mocks.onConfirmLayout.mock.calls.at(-1)[0].onConfirm;
    const frames = [];
    let checkedBeforePassiveEffects = false;
    mocks.onConfirmLayout.mockImplementation(frame => {
      frames.push(frame.open);
      if (!checkedBeforePassiveEffects) {
        checkedBeforePassiveEffects = true;
        void heldConfirm();
      }
    });
    mounted.rerender(<WorkspaceTaskCenter open library={nextLibrary} />);
    await screen.findByRole("button", { name: "取消", exact: true });
    expect(frames.length).toBeGreaterThan(0);
    expect(frames[0]).toBe(false);
    expect(screen.queryByRole("button", { name: "请求取消" })).not.toBeInTheDocument();
    expect(mocks.api.cancelDurableJob).not.toHaveBeenCalled();
    await act(async () => { await heldConfirm(); });
    expect(mocks.api.cancelDurableJob).not.toHaveBeenCalled();
  });

  it("discards an old cancellation completion without blocking or refreshing the new workspace", async () => {
    const firstLibrary = { ...library, workspace: { id: "workspace-a" } };
    const nextLibrary = { ...library, workspace: { id: "workspace-b" } };
    let resolveFirst;
    let resolveNext;
    mocks.api.loadJobs.mockResolvedValueOnce({ total: 1, items: [task({ job_id: "job-a", status: "running" })] })
      .mockResolvedValue({ total: 1, items: [task({ job_id: "job-b", status: "running" })] });
    mocks.api.cancelDurableJob.mockImplementationOnce(() => new Promise(resolve => { resolveFirst = resolve; }))
      .mockImplementationOnce(() => new Promise(resolve => { resolveNext = resolve; }));
    const mounted = render(<WorkspaceTaskCenter open library={firstLibrary} />);
    fireEvent.click(await screen.findByRole("button", { name: "取消", exact: true }));
    fireEvent.click(screen.getByRole("button", { name: "请求取消" }));
    mounted.rerender(<WorkspaceTaskCenter open library={nextLibrary} />);
    const nextCancel = await screen.findByRole("button", { name: "取消", exact: true });
    expect(nextCancel).toBeEnabled();
    fireEvent.click(nextCancel);
    fireEvent.click(screen.getByRole("button", { name: "请求取消" }));
    expect(mocks.api.cancelDurableJob.mock.calls).toEqual([["job-a"], ["job-b"]]);
    const readsBefore = mocks.api.loadJobs.mock.calls.length;
    await act(async () => { resolveFirst({ status: "cancelling" }); });
    expect(mocks.api.loadJobs).toHaveBeenCalledTimes(readsBefore);
    expect(screen.getByRole("button", { name: "请求取消" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "取消", exact: true })).toBeDisabled();
    await act(async () => { resolveNext({ status: "cancelling" }); });
    expect(screen.queryByRole("button", { name: "请求取消" })).not.toBeInTheDocument();
    expect(mocks.api.loadJobs).toHaveBeenCalledTimes(readsBefore + 1);
  });

  it("keeps a same-workspace cancellation valid across task-view changes", async () => {
    mocks.api.loadJobs.mockResolvedValue({ total: 1, items: [task({ job_id: "same-job", status: "running" })] });
    render(<WorkspaceTaskCenter open library={{ ...library, workspace: { id: "workspace-a" } }} />);
    fireEvent.click(await screen.findByRole("button", { name: "取消", exact: true }));
    fireEvent.click(screen.getByRole("button", { name: "需要处理", exact: true }));
    await screen.findByText("节点通信");
    expect(screen.getByRole("button", { name: "请求取消" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "请求取消" }));
    await waitFor(() => expect(mocks.api.cancelDurableJob).toHaveBeenCalledExactlyOnceWith("same-job"));
  });

  it("provides pagination and local model recovery without restarting downloads", async () => {
    mocks.api.loadJobs.mockResolvedValue({ total: 21, items: [task({ operation: "prepare_rag_model", resource: { type: "model", id: "embedding" }, status: "failed" })] });
    const onOpenSettings = vi.fn();
    render(<WorkspaceTaskCenter open library={library} onOpenSettings={onOpenSettings} />);
    fireEvent.click(await screen.findByRole("button", { name: "检查模型设置" }));
    expect(onOpenSettings).toHaveBeenCalledWith("ai");
    fireEvent.click(screen.getByRole("button", { name: "下一页" }));
    await waitFor(() => expect(mocks.api.loadJobs).toHaveBeenLastCalledWith({ scope: "workspace", view: "active", offset: 20, limit: 20 }));
    expect(mocks.api.cancelDurableJob).not.toHaveBeenCalled();
  });

  it("redacts signed addresses and secrets and distinguishes read recovery from generation", () => {
    expect(safeTaskDetail("https://host.test/video?token=secret")).not.toContain("secret");
    expect(safeTaskDetail("api_key=super-secret\n下一条")).not.toContain("super-secret");
    expect(taskRecoveryAdvice(task())).toContain("不需要重新生成");
    expect(taskRecoveryAdvice(task({ status: "failed", failure_code: "practice_choice_review_rejected" }))).toContain("未作为有效题集发布");
  });

  it("explains the entry and offers a useful first action without submitting a task", async () => {
    const onStartLearning = vi.fn();
    render(<WorkspaceTaskCenter open library={library} onStartLearning={onStartLearning} />);
    expect(screen.getByRole("heading", { name: "下载与生成任务" })).toBeInTheDocument();
    expect(screen.getByText(/查看视频下载、转写和生成进度/)).toBeInTheDocument();
    expect(await screen.findByText("当前没有进行中的任务")).toBeInTheDocument();
    expect(screen.getByRole("group", { name: "任务筛选" })).toBeVisible();
    expect(screen.getByRole("button", { name: "如何使用" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByRole("button", { name: "去课程库添加视频" })).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "如何使用" }));
    expect(screen.getByText("先添加视频")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "去课程库添加视频" }));
    expect(onStartLearning).toHaveBeenCalledOnce();
    expect(mocks.api.loadJobs).toHaveBeenCalledTimes(1);
    expect(mocks.api.cancelDurableJob).not.toHaveBeenCalled();
  });

  it("lets an empty active view find saved results without inventing another tab's count", async () => {
    mocks.api.loadJobs.mockImplementation(({ view }) => Promise.resolve(view === "completed"
      ? { total: 1, items: [task()] } : { total: 0, items: [] }));
    const onOpenResource = vi.fn();
    render(<WorkspaceTaskCenter open library={library} onOpenResource={onOpenResource} />);
    fireEvent.click(await screen.findByRole("button", { name: "查看最近完成" }));
    fireEvent.click(await screen.findByRole("button", { name: "打开结果" }));
    expect(onOpenResource).toHaveBeenCalledWith(expect.objectContaining({ videoId: "video" }));
    expect(screen.getByRole("button", { name: "最近完成", exact: true })).toHaveAttribute("aria-pressed", "true");
    expect(mocks.api.cancelDurableJob).not.toHaveBeenCalled();
  });

  it("gives each empty outcome view a clear next step and supports the host action label", async () => {
    const onStartLearning = vi.fn();
    render(<WorkspaceTaskCenter open library={library} onStartLearning={onStartLearning} startLearningLabel="打开我的课程" />);
    await screen.findByText("当前没有进行中的任务");
    fireEvent.click(screen.getByRole("button", { name: "需要处理", exact: true }));
    expect(await screen.findByText("当前没有需要处理的任务")).toBeInTheDocument();
    expect(screen.getByText(/没有失败或取消的任务需要处理/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "最近完成", exact: true }));
    expect(await screen.findByText("暂无完成记录")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "查看进行中" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "打开我的课程" }));
    expect(onStartLearning).toHaveBeenCalledOnce();
    expect(mocks.api.cancelDurableJob).not.toHaveBeenCalled();
  });

  it("keeps the date and failure readable while hiding technical identifiers until requested", async () => {
    mocks.api.loadJobs.mockResolvedValue({ total: 1, items: [task({ job_id: "internal-task-42", status: "failed",
      failure_code: "llm_output_invalid", failure_detail: "内容格式未通过校验", attempt_count: 2 })] });
    render(<WorkspaceTaskCenter open library={library} />);
    expect(await screen.findByText("内容格式未通过校验")).toBeVisible();
    expect(screen.getByText(/2026/)).toBeVisible();
    expect(screen.getByText("internal-task-42")).not.toBeVisible();
    expect(screen.getByText("llm_output_invalid")).not.toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "任务详情" }));
    expect(screen.getByText("internal-task-42")).toBeVisible();
    expect(screen.getByText("llm_output_invalid")).toBeVisible();
    expect(screen.getByText("第 2 次尝试")).toBeVisible();
  });

  it("rejects malformed task payloads instead of silently replacing them with an empty list", () => {
    for (const payload of [null, {}, { total: 1, items: null }, { total: "1", items: [] },
      { total: 0, items: [task()] }, { total: 1, items: [null] }, { total: 1, items: [task({ operation: null })] },
      { total: 1, items: [task({ failure_code: {} })] }, { total: 2, items: [task(), task()] }]) {
      expect(() => validateTaskList(payload)).toThrow("任务列表格式异常");
    }
    const valid = { total: 1, items: [task()] };
    expect(validateTaskList(valid)).toBe(valid);
  });

  it("offers recovery for an invalid server response without crashing or claiming there are no jobs", async () => {
    mocks.api.loadJobs.mockResolvedValueOnce({ total: 1, items: [task({ operation: null })] })
      .mockResolvedValue({ total: 1, items: [task()] });
    render(<WorkspaceTaskCenter open library={library} />);
    expect(await screen.findByRole("alert")).toHaveTextContent("任务列表格式异常");
    expect(screen.queryByText("当前没有进行中的任务")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "重新读取" }));
    expect(await screen.findByText("节点通信")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("returns to an available page when live tasks leave the current page", async () => {
    mocks.api.loadJobs.mockResolvedValueOnce({ total: 21, items: [task()] })
      .mockResolvedValueOnce({ total: 1, items: [] })
      .mockResolvedValue({ total: 1, items: [task({ job_id: "remaining", operation: "generate_transcript" })] });
    render(<WorkspaceTaskCenter open library={library} />);
    fireEvent.click(await screen.findByRole("button", { name: "下一页" }));
    expect(await screen.findByText(/转写原文/)).toBeInTheDocument();
    expect(mocks.api.loadJobs).toHaveBeenLastCalledWith({ scope: "workspace", view: "active", offset: 0, limit: 20 });
    expect(screen.queryByText("当前没有进行中的任务")).not.toBeInTheDocument();
  });

  it("does not leave a stale cancel confirmation open after closing and reopening", async () => {
    mocks.api.loadJobs.mockResolvedValue({ total: 1, items: [task({ status: "running" })] });
    const { rerender } = render(<WorkspaceTaskCenter open library={library} />);
    fireEvent.click(await screen.findByRole("button", { name: "取消", exact: true }));
    expect(screen.getByRole("button", { name: "请求取消" })).toBeInTheDocument();
    rerender(<WorkspaceTaskCenter open={false} library={library} />);
    expect(screen.queryByRole("button", { name: "请求取消" })).not.toBeInTheDocument();
    rerender(<WorkspaceTaskCenter open library={library} />);
    await screen.findByText("节点通信");
    expect(screen.queryByRole("button", { name: "请求取消" })).not.toBeInTheDocument();
    expect(mocks.api.cancelDurableJob).not.toHaveBeenCalled();
  });

  it("ignores an old cancellation failure after a new task-center session opens", async () => {
    let rejectCancellation;
    mocks.api.loadJobs.mockResolvedValue({ total: 1, items: [task({ status: "running" })] });
    mocks.api.cancelDurableJob.mockImplementationOnce(() => new Promise((_, reject) => { rejectCancellation = reject; }));
    const { rerender } = render(<WorkspaceTaskCenter open library={library} />);
    fireEvent.click(await screen.findByRole("button", { name: "取消", exact: true }));
    fireEvent.click(screen.getByRole("button", { name: "请求取消" }));
    rerender(<WorkspaceTaskCenter open={false} library={library} />);
    rerender(<WorkspaceTaskCenter open library={library} />);
    await screen.findByText("节点通信");
    await act(async () => { rejectCancellation(new Error("上一窗口的取消失败")); });
    expect(screen.queryByText(/上一窗口的取消失败/)).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "请求取消" })).not.toBeInTheDocument();
    expect(mocks.api.cancelDurableJob).toHaveBeenCalledOnce();
  });

  it("keeps the guide available but folded when tasks already exist", async () => {
    mocks.api.loadJobs.mockResolvedValue({ total: 1, items: [task()] });
    const onStartLearning = vi.fn();
    render(<WorkspaceTaskCenter open library={library} onStartLearning={onStartLearning} />);
    await screen.findByText("节点通信");
    expect(screen.getByRole("button", { name: "如何使用" })).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("先添加视频")).not.toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "如何使用" }));
    expect(screen.getByText("先添加视频")).toBeVisible();
    fireEvent.click(screen.getByRole("button", { name: "去课程库添加视频" }));
    expect(onStartLearning).toHaveBeenCalledOnce();
  });

  it("keeps an existing task visible if a refresh is malformed", async () => {
    mocks.api.loadJobs.mockResolvedValueOnce({ total: 1, items: [task()] }).mockResolvedValue({ total: 1, items: null });
    render(<WorkspaceTaskCenter open library={library} />);
    await screen.findByText("节点通信");
    fireEvent.click(screen.getByRole("button", { name: "刷新", exact: true }));
    expect(await screen.findByRole("alert")).toHaveTextContent("任务列表格式异常");
    expect(screen.getByText("节点通信")).toBeInTheDocument();
    expect(screen.queryByText("当前没有进行中的任务")).not.toBeInTheDocument();
  });

  it("sends only one cancellation while confirmation is pending", async () => {
    let resolveCancellation;
    mocks.api.loadJobs.mockResolvedValue({ total: 1, items: [task({ status: "running" })] });
    mocks.api.cancelDurableJob.mockImplementationOnce(() => new Promise(resolve => { resolveCancellation = resolve; }));
    render(<WorkspaceTaskCenter open library={library} />);
    fireEvent.click(await screen.findByRole("button", { name: "取消", exact: true }));
    fireEvent.click(screen.getByRole("button", { name: "请求取消" }));
    fireEvent.click(screen.getByRole("button", { name: "请求取消" }));
    expect(mocks.api.cancelDurableJob).toHaveBeenCalledOnce();
    await act(async () => { resolveCancellation({ status: "cancelling" }); });
    expect(screen.queryByRole("button", { name: "请求取消" })).not.toBeInTheDocument();
  });

  it("describes retrying as background work without changing recovery policy", () => {
    expect(taskRecoveryAdvice(task({ status: "retrying", failure_code: "network_timeout" }))).toContain("后台正在按原任务安排重试");
    expect(taskRecoveryAdvice(task({ status: "cancelling", failure_code: "network_timeout" }))).toContain("无需再次点击取消");
    expect(taskRecoveryAdvice(task({ status: "failed", failure_code: "llm_output_invalid" }))).toContain("再决定是否重新生成");
    expect(taskRecoveryAdvice(task({ status: "failed", failure_code: "llm_output_invalid" }))).not.toContain("参数");
  });
});
