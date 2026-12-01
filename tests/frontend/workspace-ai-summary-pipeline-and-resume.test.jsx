import { cleanup, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyPipelineStageUpdate,
  formatCheckpointProgressLabel,
  normalizeAiSummaryCheckpoint,
  normalizeAiSummaryPipeline,
} from "@workspace/workspace/model/aiSummaryPipeline";
import { useAiSummaryJob } from "@workspace/workspace/model/useAiSummaryJob";
import { WorkspaceAiSummaryView } from "@workspace/workspace/ui/views/WorkspaceAiSummaryView";
import { WorkspaceMindmapView } from "@workspace/workspace/ui/views/WorkspaceMindmapView";
import { WorkspaceKnowledgeCardsView } from "@workspace/workspace/ui/views/WorkspaceKnowledgeCardsView";
import { WorkspaceMarkdownMessage } from "@workspace/workspace/ui/shared/WorkspaceMarkdownMessage";

vi.mock("@workspace/runtime/WorkspaceProvider", () => ({
  useWorkspaceRuntime: () => ({ api: { fetchJson: vi.fn(), resourceUrl: (path) => path } }),
}));

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("unified AI summary pipeline, class_notes rendering, and checkpoint resume", () => {
  it("normalizes unified 3-stage pipeline progress and retries only the failed stage", () => {
    const pipeline = normalizeAiSummaryPipeline({
      job_id: "job-parent",
      status: "succeeded",
      pipeline: {
        stages: [
          { id: "ai_summary", label: "AI 概括", job_id: "job-parent", status: "succeeded", progress: 100, detail: "AI 概括已完成" },
          { id: "mindmap", label: "思维导图", job_id: "job-mm", status: "failed", progress: 35, error: "导图超时" },
          { id: "knowledge_cards", label: "知识卡片", job_id: "job-kc", status: "succeeded", progress: 100, detail: "知识卡片已保存" },
        ],
        current_stage: "failed",
        overall_progress: 87,
        complete: true,
        has_failed_stage: true,
      },
    });
    expect(pipeline.currentStage).toBe("failed");
    expect(pipeline.hasFailedStage).toBe(true);
    expect(pipeline.complete).toBe(true);

    const onRetryPipelineStage = vi.fn();
    render(
      <WorkspaceAiSummaryView
        aiSummary={{ title: "线性代数课堂笔记", content: "## 1. 核心定义\n\n==特征向量不能为零向量==。" }}
        pipeline={pipeline}
        onRetryPipelineStage={onRetryPipelineStage}
      />,
    );

    const progressRegion = screen.getByRole("status", { name: "统一生成进度" });
    expect(progressRegion).toHaveTextContent("部分阶段失败，可单独重试失败步骤");
    expect(progressRegion).toHaveTextContent("1. AI 概括");
    expect(progressRegion).toHaveTextContent("2. 思维导图");
    expect(progressRegion).toHaveTextContent("3. 知识卡片");

    // Only the failed stage (mindmap) gets a retry button; completed stages do not
    expect(screen.queryByRole("button", { name: "重试AI 概括" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "重试知识卡片" })).not.toBeInTheDocument();
    const retryMindmap = screen.getByRole("button", { name: "重试思维导图" });
    fireEvent.click(retryMindmap);
    expect(onRetryPipelineStage).toHaveBeenCalledExactlyOnceWith("mindmap");

    // Updating only the retried stage leaves completed stages intact
    const retried = applyPipelineStageUpdate(pipeline, "mindmap", { status: "running", progress: 20, error: null });
    expect(retried.stages.find((item) => item.id === "ai_summary").status).toBe("succeeded");
    expect(retried.stages.find((item) => item.id === "knowledge_cards").status).toBe("succeeded");
    expect(retried.stages.find((item) => item.id === "mindmap").status).toBe("running");
  });

  it("loads AI summary immediately while polling child mindmap and knowledge cards to completion", async () => {
    const dispatched = [];
    const dispatch = vi.fn((action) => dispatched.push(action));
    const loadJob = vi.fn()
      .mockResolvedValueOnce({
        job_id: "job-1",
        status: "succeeded",
        pipeline: {
          stages: [
            { id: "ai_summary", label: "AI 概括", job_id: "job-1", status: "succeeded", progress: 100 },
            { id: "mindmap", label: "思维导图", job_id: "job-mm", status: "succeeded", progress: 100 },
            { id: "knowledge_cards", label: "知识卡片", job_id: "job-kc", status: "succeeded", progress: 100 },
          ],
          current_stage: "completed",
          overall_progress: 100,
          complete: true,
          has_failed_stage: false,
        },
      });
    const api = {
      loadJob,
      loadVideoAiSummary: vi.fn().mockResolvedValue({ title: "课堂笔记", content: "# 课堂笔记" }),
      loadVideoMindmap: vi.fn().mockResolvedValue({ title: "导图", nodes: [] }),
      loadVideoKnowledgeCards: vi.fn().mockResolvedValue({ cards: [{ title: "概念卡" }] }),
      loadVideoTools: vi.fn().mockResolvedValue({ aiSummary: { generated: true } }),
      subscribeDurableJobProgress: vi.fn(() => () => {}),
    };

    renderHook(() => useAiSummaryJob({
      api,
      dispatch,
      job: { seriesId: "series-1", videoId: "video-1", jobId: "job-1", phase: "confirmed" },
      contentReadScope: {},
    }));

    await waitFor(() => expect(dispatched.some((a) => a.type === "ai_summary_job_finished")).toBe(true));
    expect(api.loadVideoAiSummary).toHaveBeenCalledExactlyOnceWith("series-1", "video-1");
    expect(api.loadVideoMindmap).toHaveBeenCalledExactlyOnceWith("series-1", "video-1");
    expect(api.loadVideoKnowledgeCards).toHaveBeenCalledExactlyOnceWith("series-1", "video-1");
    expect(dispatched.some((a) => a.type === "ai_summary_loaded")).toBe(true);
    expect(dispatched.some((a) => a.type === "mindmap_generation_succeeded")).toBe(true);
    expect(dispatched.some((a) => a.type === "knowledge_cards_loaded")).toBe(true);
  });

  it("displays persisted x/y chapter checkpoint progress and resumes with the saved template", async () => {
    const checkpoint = normalizeAiSummaryCheckpoint({
      has_active_job: false,
      resumable: true,
      checkpoint_job_id: "interrupted-job-1",
      template: "class_notes",
      stage: "generate_ai_summary",
      completed_parts: 2,
      total_parts: 5,
      detail: "已完成 2/5 章节",
    });
    expect(formatCheckpointProgressLabel(checkpoint)).toBe("已完成 2/5 章节");

    const onGenerate = vi.fn().mockResolvedValue(true);
    render(
      <WorkspaceAiSummaryView
        checkpoint={checkpoint}
        onGenerate={onGenerate}
      />,
    );

    expect(screen.getByRole("status", { name: "断点续跑提示" })).toHaveTextContent("已完成 2/5 章节");
    const resumeButtons = screen.getAllByRole("button", { name: /继续生成（已完成 2\/5 章节）/ });
    expect(resumeButtons.length).toBeGreaterThanOrEqual(1);
    fireEvent.click(resumeButtons[0]);
    await waitFor(() => expect(onGenerate).toHaveBeenCalledExactlyOnceWith("class_notes"));
  });

  it("renders class_notes ==highlight== safely outside code blocks and provides print button", () => {
    const printSpy = vi.spyOn(window, "print").mockImplementation(() => {});
    const markdown = [
      "## 1. 矩阵特征值",
      "",
      "当 ==矩阵 A 可对角化== 时，计算高次幂非常简单。",
      "",
      "> **重点**：特征向量不能为零向量。",
      "",
      "```python",
      "if a == b:",
      "    print('keep code untouched')",
      "```",
    ].join("\n");

    const { container } = render(
      <WorkspaceAiSummaryView
        aiSummary={{ title: "线性代数课堂笔记", content: markdown }}
      />,
    );

    const marks = container.querySelectorAll("mark.workspace-md-highlight");
    expect(marks).toHaveLength(1);
    expect(marks[0]).toHaveTextContent("矩阵 A 可对角化");
    expect(container.querySelector("pre")).toHaveTextContent("if a == b:");
    expect(container.querySelector("blockquote")).toHaveTextContent("重点");

    fireEvent.click(screen.getByRole("button", { name: "打印或导出 PDF" }));
    expect(printSpy).toHaveBeenCalledOnce();
  });

  it("shows unified pipeline progress in Mindmap and Knowledge Cards views", () => {
    const pipeline = normalizeAiSummaryPipeline({
      job_id: "job-1",
      status: "succeeded",
      pipeline: {
        stages: [
          { id: "ai_summary", label: "AI 概括", status: "succeeded", progress: 100 },
          { id: "mindmap", label: "思维导图", status: "running", progress: 45, detail: "正在梳理导图节点…" },
          { id: "knowledge_cards", label: "知识卡片", status: "queued", progress: 0 },
        ],
        current_stage: "mindmap",
        overall_progress: 69,
        complete: false,
        has_failed_stage: false,
      },
    });

    const mindmapView = render(
      <WorkspaceMindmapView
        tools={{ mindmap: { available: true, generated: false } }}
        mindmap={null}
        pipeline={pipeline}
      />,
    );
    expect(screen.getByRole("status", { name: "统一生成进度" })).toHaveTextContent("当前阶段：思维导图");
    mindmapView.unmount();

    render(
      <WorkspaceKnowledgeCardsView
        tools={{ knowledgeCards: { available: true, generated: false } }}
        knowledgeCards={null}
        pipeline={pipeline}
      />,
    );
    expect(screen.getByRole("status", { name: "统一生成进度" })).toHaveTextContent("69%");
  });

  it("supports inline ==highlight== in standalone WorkspaceMarkdownMessage", () => {
    const { container } = render(
      <WorkspaceMarkdownMessage content="关键公式 ==E = mc^2== 且保留 `x == y` 原样。" />,
    );
    const marks = container.querySelectorAll("mark.workspace-md-highlight");
    expect(marks).toHaveLength(1);
    expect(marks[0]).toHaveTextContent("E = mc^2");
    expect(container.querySelector("code")).toHaveTextContent("x == y");
  });
});
