import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

import { WorkspaceBackButton } from "@workspace/workspace/ui/shared/WorkspaceBackButton";
import { WorkspaceToolGrid } from "@workspace/workspace/ui/shared/WorkspaceToolGrid";
import { WorkspaceToolHeader } from "@workspace/workspace/ui/shared/WorkspaceToolHeader";
import { WorkspaceSeriesOverviewView } from "@workspace/workspace/ui/views/WorkspaceSeriesOverviewView";
import { describeToolState, getToolState, TOOL_TILES } from "@workspace/workspace/ui/workspaceToolMeta";

function TestIcon() {
  return null;
}

describe("workspace tool navigation", () => {
  it("derives video chat readiness from the same processed flag as the composer", () => {
    expect(describeToolState("ai-chat", getToolState({}, "ai-chat", { processed: true })))
      .toEqual({ label: "可提问", tone: "ready" });
    expect(describeToolState("ai-chat", getToolState({}, "ai-chat", { processed: false })))
      .toEqual({ label: "需先生成 AI 概括", tone: "blocked" });
    expect(describeToolState("ai-chat", getToolState({}, "ai-chat", { processed: true, status: "source_missing" })))
      .toEqual({ label: "需先链接媒体", tone: "blocked" });
    expect(getToolState({}, "ai-chat")).toBeNull();
  });

  it("renders the focused tool index and keeps blocked tools inert", () => {
    const onSelect = vi.fn();

    render(
      <WorkspaceToolGrid
        title="系列工具"
        contextTitle="ROS 2 入门系列"
        focusTarget
        onSelect={onSelect}
        items={[
          {
            id: "series-overview",
            meta: {
              label: "全局 AI 概括",
              description: "汇总全部视频的 AI 概括",
              icon: TestIcon,
            },
            status: { label: "已处理 21 / 21 视频", tone: "ready" },
          },
          {
            id: "series-mindmap",
            meta: {
              label: "全局思维导图",
              description: "梳理系列知识脉络",
              icon: TestIcon,
            },
            status: { label: "已生成", tone: "ready" },
          },
          {
            id: "knowledge-cards",
            meta: {
              label: "知识卡片",
              description: "等待概括生成后可查看",
              icon: TestIcon,
            },
            disabled: true,
          },
        ]}
      />,
    );

    const heading = screen.getByRole("heading", { name: "系列工具" });
    expect(heading).toHaveAttribute("tabindex", "-1");
    expect(heading).toHaveAttribute("data-workspace-tool-index-heading");
    expect(screen.getByText("ROS 2 入门系列")).toBeInTheDocument();

    const mindmap = screen.getByRole("button", { name: "全局思维导图" });
    expect(mindmap).toHaveAttribute("data-workspace-tool", "series-mindmap");
    expect(mindmap).toHaveAttribute("data-workspace-tool-status", "ready");
    fireEvent.click(mindmap);
    expect(onSelect).toHaveBeenCalledWith("series-mindmap");

    const blocked = screen.getByRole("button", { name: "知识卡片" });
    expect(blocked).toBeDisabled();
    fireEvent.click(blocked);
    expect(onSelect).toHaveBeenCalledTimes(1);
  });

  it("describes missing preview media instead of claiming a disabled preview is ready", () => {
    expect(describeToolState("preview", { available: false, generated: false, status: "unavailable" }))
      .toEqual({ label: "暂无可预览媒体", tone: "blocked" });
    expect(describeToolState("preview", { available: false }))
      .toEqual({ label: "暂无可预览媒体", tone: "blocked" });
    expect(describeToolState("preview", { available: true, generated: true, status: "ready" }))
      .toEqual({ label: "随时可查看", tone: "ready" });
    expect(describeToolState("preview", null)).toEqual({ label: "读取中", tone: "loading" });
    expect(describeToolState("preview", { status: "source_missing" }))
      .toEqual({ label: "需先链接媒体", tone: "blocked" });
  });

  it("lists every tool in order with its own action and availability", () => {
    const onSelect = vi.fn();
    render(<WorkspaceToolGrid title="视频工具" onSelect={onSelect} items={[
      { id: "overview", meta: TOOL_TILES.overview, status: { label: "已生成", tone: "ready" } },
      { id: "ai-summary", meta: TOOL_TILES["ai-summary"], status: { label: "已生成", tone: "ready" } },
      { id: "practice", meta: TOOL_TILES.practice, status: { label: "自主练习 · AI 反馈", tone: "ready" } },
      { id: "mindmap", meta: TOOL_TILES.mindmap, disabled: true, status: { label: "需先生成 AI 概括", tone: "blocked" } },
    ]} />);
    const tools = within(screen.getByRole("list", { name: "学习工具" }));
    expect(tools.getAllByRole("button").map((button) => button.getAttribute("data-workspace-tool")))
      .toEqual(["overview", "ai-summary", "practice", "mindmap"]);
    const practice = tools.getByRole("button", { name: "学习检验" });
    expect(practice).toHaveAccessibleDescription("通过练习检验理解，对照课程补齐遗漏 自主练习 · AI 反馈");
    fireEvent.click(practice);
    fireEvent.click(tools.getByRole("button", { name: "逐字稿阅览" }));
    const blocked = tools.getByRole("button", { name: "思维导图" });
    expect(blocked).toBeDisabled();
    expect(blocked).toHaveAccessibleDescription("梳理知识结构与章节关系 需先生成 AI 概括");
    fireEvent.click(blocked);
    expect(onSelect.mock.calls).toEqual([["practice"], ["overview"]]);
    const ids = [...document.querySelectorAll(".workspace-tool-index [id]")].map((element) => element.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it("keeps a small or custom tool collection in one readable index", () => {
    render(<WorkspaceToolGrid title="课程工具" onSelect={vi.fn()} items={[
      { id: "ai-summary", meta: TOOL_TILES["ai-summary"], status: { label: "已生成", tone: "ready" } },
      { id: "mindmap", meta: TOOL_TILES.mindmap, status: { label: "读取中", tone: "loading" } },
    ]} />);
    expect(screen.getAllByRole("list")).toHaveLength(1);
    expect(screen.queryByRole("region", { name: "更多学习工具" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "思维导图" })).toHaveAccessibleDescription("梳理知识结构与章节关系 读取中");
  });

  it("uses one accessible breadcrumb name while adapting the visible label", () => {
    const onBack = vi.fn();

    render(
      <WorkspaceBackButton
        variant="breadcrumb"
        label="返回系列工具"
        visibleLabel="系列工具"
        compactLabel="系列"
        onClick={onBack}
      />,
    );

    const back = screen.getByRole("button", { name: "返回系列工具" });
    expect(back).toHaveClass("workspace-back-button--breadcrumb");
    expect(screen.getByText("系列工具")).toBeInTheDocument();
    expect(screen.getByText("系列")).toBeInTheDocument();
    fireEvent.click(back);
    expect(onBack).toHaveBeenCalledTimes(1);
  });

  it("keeps the tool breadcrumb separate from an accessible export menu", () => {
    const onBack = vi.fn();

    render(
      <WorkspaceToolHeader
        meta={{ label: "全局思维导图", description: "梳理系列知识脉络" }}
        parentLabel="系列工具"
        parentShortLabel="系列"
        onBack={onBack}
        exportActions={[
          { href: "/api/export/global-mindmap.md", label: "导出 MD", enabled: true },
        ]}
      />,
    );

    expect(screen.getByRole("heading", { name: "全局思维导图" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "返回系列工具" })).toBeInTheDocument();

    const exportButton = screen.getByRole("button", { name: "导出当前内容" });
    expect(exportButton).toHaveAttribute("aria-expanded", "false");
    fireEvent.click(exportButton);

    expect(exportButton).toHaveAttribute("aria-expanded", "true");
    expect(screen.getByRole("menu", { name: "导出选项" })).toBeInTheDocument();
    expect(screen.getByRole("menuitem", { name: "导出 MD" })).toHaveAttribute(
      "href",
      "/api/export/global-mindmap.md",
    );
  });

  it("opens the video summary target instead of the transcript for a missing summary", () => {
    const onOpenVideoSummary = vi.fn();
    const video = { id: "video-1", title: "1. ROS 与 ROS 2 是什么" };

    render(
      <WorkspaceSeriesOverviewView
        activeSeries={{ id: "series-1", videos: [video] }}
        ui={{}}
        summariesByVideoId={{}}
        loading={false}
        citationFocus={null}
        onOpenVideoSummary={onOpenVideoSummary}
      />,
    );

    fireEvent.click(screen.getByRole("button", { name: "去生成概括" }));
    expect(onOpenVideoSummary).toHaveBeenCalledWith("video-1");
  });
});
