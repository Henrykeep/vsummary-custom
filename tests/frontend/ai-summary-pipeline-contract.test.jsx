import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  applyPipelineStageUpdate,
  normalizeAiSummaryPipeline,
} from "@workspace/workspace/model/aiSummaryPipeline";
import { WorkspacePipelineProgressBar } from "@workspace/workspace/ui/shared/WorkspacePipelineProgressBar";

afterEach(() => {
  cleanup();
});

function stage(id, overrides = {}) {
  return {
    id,
    label: id === "summary" || id === "ai_summary" ? "AI 概括" : id === "mindmap" ? "思维导图" : "知识卡片",
    status: "pending",
    progress: 0,
    detail: "",
    error: null,
    ...overrides,
  };
}

describe("AI summary pipeline backend contract", () => {
  it("normalizes the new object-keyed stages and flat status payloads", () => {
    const pipeline = normalizeAiSummaryPipeline({
      job_id: "job-new",
      status: "running",
      pipeline: {
        stages: {
          summary: stage("summary", { status: "running", progress: 42, detail: "正在生成 AI 概括。" }),
          mindmap: stage("mindmap"),
          knowledge_cards: stage("knowledge_cards"),
        },
        current_stage: "summary",
        progress: 25.2,
        complete: false,
        has_failed_stage: false,
      },
    });

    expect(pipeline.parentJobId).toBe("job-new");
    expect(pipeline.stages.map((item) => item.id)).toEqual(["summary", "mindmap", "knowledge_cards"]);
    expect(pipeline.stages[0].label).toBe("AI 概括");
    expect(pipeline.currentStage).toBe("summary");
    expect(pipeline.overallProgress).toBe(25);

    const flat = normalizeAiSummaryPipeline({
      job_id: "job-flat",
      status: "running",
      stages: {
        summary: stage("summary", { status: "running", progress: 18 }),
        mindmap: stage("mindmap"),
        knowledge_cards: stage("knowledge_cards"),
      },
    });
    expect(flat.stages.map((item) => item.id)).toEqual(["summary", "mindmap", "knowledge_cards"]);
    expect(flat.currentStage).toBe("summary");
  });

  it("keeps the legacy array pipeline contract working", () => {
    const pipeline = normalizeAiSummaryPipeline({
      job_id: "job-old",
      status: "running",
      pipeline: {
        stages: [
          {
            id: "ai_summary",
            label: "AI 概括",
            job_id: "job-old",
            status: "running",
            progress: 30,
            detail: "正在编写第 2/5 章节",
          },
          { id: "mindmap", label: "思维导图", status: "pending", progress: 0 },
          { id: "knowledge_cards", label: "知识卡片", status: "pending", progress: 0 },
        ],
      },
    });

    expect(pipeline.stages.map((item) => item.id)).toEqual(["ai_summary", "mindmap", "knowledge_cards"]);
    expect(pipeline.stages[0].jobId).toBe("job-old");
    expect(pipeline.stages[0].checkpoint).toEqual({ completedParts: 1, totalParts: 5 });
    expect(pipeline.currentStage).toBe("ai_summary");
  });

  it("keeps partial-stage failure state and only exposes retry for the failed stage", () => {
    const pipeline = normalizeAiSummaryPipeline({
      job_id: "job-partial",
      status: "partial",
      pipeline: {
        stages: {
          summary: stage("summary", { status: "succeeded", progress: 100 }),
          mindmap: stage("mindmap", { status: "failed", progress: 35, error: "导图阶段失败" }),
          knowledge_cards: stage("knowledge_cards"),
        },
      },
    });

    expect(pipeline.hasFailedStage).toBe(true);
    expect(pipeline.currentStage).toBe("failed");
    expect(pipeline.complete).toBe(false);
    expect(pipeline.stages.find((item) => item.id === "summary").status).toBe("succeeded");
    expect(pipeline.stages.find((item) => item.id === "mindmap").error).toBe("导图阶段失败");

    render(<WorkspacePipelineProgressBar pipeline={pipeline} onRetryStage={() => {}} />);
    expect(screen.getByRole("status", { name: "统一生成进度" })).toHaveTextContent("部分阶段失败，可单独重试失败步骤");
    expect(screen.queryByRole("button", { name: "重试AI 概括" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "重试思维导图" })).toBeInTheDocument();
  });

  it("retries a single stage using the new backend stage id", () => {
    const pipeline = normalizeAiSummaryPipeline({
      job_id: "job-retry",
      status: "failed",
      pipeline: {
        stages: {
          summary: stage("summary", { status: "failed", progress: 20, error: "概括阶段失败" }),
          mindmap: stage("mindmap"),
          knowledge_cards: stage("knowledge_cards"),
        },
      },
    });
    const retryStage = vi.fn();

    render(<WorkspacePipelineProgressBar pipeline={pipeline} onRetryStage={retryStage} />);
    fireEvent.click(screen.getByRole("button", { name: "重试AI 概括" }));
    expect(retryStage).toHaveBeenCalledExactlyOnceWith("summary");

    const updated = applyPipelineStageUpdate(pipeline, "summary", {
      status: "retrying",
      progress: 10,
      error: null,
    });
    expect(updated.stages.find((item) => item.id === "summary").status).toBe("retrying");
    expect(updated.stages.find((item) => item.id === "mindmap").status).toBe("pending");
    expect(updated.currentStage).toBe("summary");
  });
});
