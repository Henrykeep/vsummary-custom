import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceGenerationOverlay } from "@workspace/workspace/ui/WorkspaceGenerationOverlay";

afterEach(cleanup);

const running = {
  status: "running",
  stage: "enhance_transcript",
  progress: 55,
  stageProgress: null,
  detail: "正在校正第 1/11 段字幕，已完成 0/11 段",
};

describe("generation progress presentation", () => {
  it.each([null, undefined])("separates whole-job progress from an unknown stage progress (%s)", async (stageProgress) => {
    render(<WorkspaceGenerationOverlay generationProgress={55} generationSnapshot={{ ...running, stageProgress }} />);

    await waitFor(() => expect(screen.getByText("整体进度 55%")).toBeVisible());
    expect(screen.getByText("当前步骤：结合上下文校正术语与错字")).toBeVisible();
    expect(screen.queryByText(/步骤进度 \d/)).not.toBeInTheDocument();
    expect(screen.getAllByText(running.detail).length).toBeGreaterThan(0);
    expect(screen.getByRole("progressbar", { name: "生成流程进度" })).toHaveAttribute("aria-valuenow", "55");
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuetext", "整体进度 55%");
  });

  it("shows only the backend's actual stage percentage and keeps new detail intact", async () => {
    const { rerender } = render(<WorkspaceGenerationOverlay generationSnapshot={running} />);
    const detail = "正在校正第 5/11 段字幕，已完成 4/11 段；本段正在等待模型回复";
    rerender(<WorkspaceGenerationOverlay generationSnapshot={{ ...running, progress: 56.82, stageProgress: 36.36, detail }} />);

    await waitFor(() => expect(screen.getByText("整体进度 57%")).toBeVisible());
    expect(screen.getByText("当前步骤：结合上下文校正术语与错字 · 步骤进度 36%")).toBeVisible();
    expect(screen.getAllByText(detail).length).toBeGreaterThan(0);
    expect(screen.queryByText(running.detail)).not.toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "56.82");
  });

  it("marks disconnected progress as last received, without claiming a live running stage or cancelling", async () => {
    const onCancel = vi.fn();
    const disconnected = {
      ...running,
      connectionLost: true,
      stage: "reconnecting",
      detail: "正在同步生成进度...",
      steps: [{ id: "organize", label: "结合上下文校正术语与错字", status: "running", detail: running.detail }],
    };
    const { rerender } = render(<WorkspaceGenerationOverlay generationSnapshot={disconnected} onCancel={onCancel} />);

    expect(screen.getByRole("status")).toHaveTextContent("进度连接中断，正在确认任务状态。");
    await waitFor(() => expect(screen.getByText("上次收到的整体进度 55%")).toBeVisible());
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuetext", "上次收到的整体进度 55%");
    expect(screen.queryByText(/^当前步骤：/)).not.toBeInTheDocument();
    const steps = screen.getByRole("list", { name: "处理步骤" });
    expect(within(steps).getByText("上次进度")).toBeVisible();
    expect(within(steps).queryByText("进行中")).not.toBeInTheDocument();
    expect(within(steps).getByText(running.detail)).toBeVisible();
    expect(screen.getByRole("button", { name: "取消", exact: true })).toBeEnabled();
    expect(onCancel).not.toHaveBeenCalled();

    rerender(<WorkspaceGenerationOverlay generationSnapshot={{ ...running, progress: 57, stageProgress: 40, connectionLost: false }} onCancel={onCancel} />);
    expect(screen.queryByRole("status")).not.toBeInTheDocument();
    expect(screen.getByText("整体进度 57%")).toBeVisible();
    expect(screen.getByText("当前步骤：结合上下文校正术语与错字 · 步骤进度 40%")).toBeVisible();
    expect(within(screen.getByRole("list", { name: "处理步骤" })).getByText("进行中")).toBeVisible();
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("keeps preparation indeterminate and the existing stopping control disabled", async () => {
    render(<WorkspaceGenerationOverlay generationSnapshot={{ status: "cancelling", stage: "prepare", progress: 0, stageProgress: 0 }} onCancel={vi.fn()} />);
    await waitFor(() => expect(screen.getByText("整体进度 准备中")).toBeVisible());
    expect(screen.getByRole("progressbar")).not.toHaveAttribute("aria-valuenow");
    expect(screen.queryByText(/步骤进度/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "正在停止..." })).toBeDisabled();
  });

  it.each(["retrying", "running"])("shows a retry stage honestly when the snapshot status is %s", async (status) => {
    const onCancel = vi.fn();
    const detail = "本次请求超时，将自动重试当前任务。";
    render(<WorkspaceGenerationOverlay generationSnapshot={{
      ...running, status, stage: "retrying", stageProgress: 40, detail, elapsedSeconds: 600,
      attemptCount: 2, maxAttempts: 3,
      steps: [{ id: "organize", label: "结合上下文校正术语与错字", status: "running", detail: running.detail }],
    }} onCancel={onCancel} />);
    await waitFor(() => expect(screen.getByText("当前步骤：等待重试")).toBeVisible());
    expect(screen.getByText(detail)).toBeVisible();
    expect(screen.getByText("整体进度 55%")).toBeVisible();
    expect(screen.queryByText(/步骤进度/)).not.toBeInTheDocument();
    expect(screen.getByText(/已耗时/).parentElement).toHaveTextContent("10分0秒");
    expect(screen.getByText("第 2/3 次执行")).toBeVisible();
    const steps = screen.getByRole("list", { name: "处理步骤" });
    expect(within(steps).getByText("等待重试")).toBeVisible();
    expect(within(steps).queryByText("已完成")).not.toBeInTheDocument();
    expect(within(steps).queryByText("进行中")).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "取消", exact: true })).toBeEnabled();
    expect(onCancel).not.toHaveBeenCalled();
  });

  it("keeps existing processing steps and cancel available while the model is queued", async () => {
    const onCancel = vi.fn();
    const steps = [{ id: "organize", label: "字幕校正", status: "running" }];
    const queued = { ...running, steps, stage: "llm_queue_wait", detail: "有模型请求正在排队，等待可用名额。" };
    const { rerender } = render(<WorkspaceGenerationOverlay generationSnapshot={queued} onCancel={onCancel} />);
    await waitFor(() => expect(screen.getByText("当前步骤：等待模型名额")).toBeVisible());
    expect(screen.getByText(queued.detail)).toBeVisible();
    expect(screen.getByText("字幕校正")).toBeVisible();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "55");
    expect(screen.queryByText(/步骤进度/)).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "取消", exact: true })).toBeEnabled();

    rerender(<WorkspaceGenerationOverlay generationSnapshot={{ ...queued, stage: "llm_queue_ready", detail: "排队请求已获模型名额，正在等待响应。" }} onCancel={onCancel} />);
    expect(screen.getByText("当前步骤：等待模型响应")).toBeVisible();
    expect(screen.queryByText(queued.detail)).not.toBeInTheDocument();
    expect(screen.getByRole("progressbar")).toHaveAttribute("aria-valuenow", "55");
    expect(screen.getByText("字幕校正")).toBeVisible();

    rerender(<WorkspaceGenerationOverlay generationSnapshot={{ ...queued, stage: "llm_queue_requeued", detail: "等待名额超时，将按任务重试策略重新排队。" }} onCancel={onCancel} />);
    expect(screen.getByText("当前步骤：上游等待超时，正在重新排队")).toBeVisible();
    expect(screen.getByText("等待名额超时，将按任务重试策略重新排队。")).toBeVisible();
    expect(screen.queryByText(/已取消/)).not.toBeInTheDocument();
  });

  it("keeps batch completion distinct from a focused video's step and overall progress", async () => {
    render(<WorkspaceGenerationOverlay generationSnapshot={{
      status: "running", stage: "enhance_transcript", total: 3, finished: 1, succeeded: 1, running: 2, progress: 33,
      focusVideo: { videoTitle: "课程 2", stage: "enhance_transcript", stageProgress: 20, jobProgress: 56, detail: "校正第 2 段字幕" },
    }} />);
    await waitFor(() => expect(screen.getByText("系列完成度 33%")).toBeVisible());
    expect(screen.getByText(/当前步骤 20% · 视频进度 56%/)).toBeVisible();
    expect(screen.getByText("校正第 2 段字幕")).toBeVisible();
    expect(screen.queryByText(/^当前步骤：/)).not.toBeInTheDocument();
  });
});
