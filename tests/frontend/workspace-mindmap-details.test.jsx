import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { MindmapNodeDetails } from "@workspace/workspace/ui/shared/MindmapNodeDetails";
import { toWorkspaceMindmap } from "@workspace/workspace/model/workspaceViewModel";
import { findChapterForNode } from "@workspace/workspace/model/workspaceTree";

const node = {
  id: "qos", title: "可靠性策略", summary: "Reliable 尽量保证数据完整；Best effort 优先流畅，可能丢失数据。",
  start_seconds: 414.84, end_seconds: 438.2, children: [],
};

describe("mindmap learning details", () => {
  it("shows the full explanation and opens the exact selected node only on explicit source action", () => {
    const open = vi.fn();
    render(<MindmapNodeDetails node={node} onOpenSource={open} />);
    expect(screen.getByRole("region", { name: node.title })).toHaveTextContent(node.summary);
    expect(screen.getByText("06:54 – 07:18")).toBeVisible();
    expect(open).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "查看对应原文" }));
    expect(open).toHaveBeenCalledExactlyOnceWith(node);
  });

  it("allows a real source range beginning at zero", () => {
    const mapped = toWorkspaceMindmap({ ...node, start_seconds: 0, end_seconds: 49 });
    expect(mapped.start_seconds).toBe(0);
    render(<MindmapNodeDetails node={mapped} onOpenSource={vi.fn()} />);
    expect(screen.getByText("00:00 – 00:49")).toBeVisible();
    expect(screen.getByRole("button", { name: "查看对应原文" })).toBeEnabled();
  });

  it("keeps a missing start unknown even when the API provides an end time", () => {
    const { start_seconds, ...withoutStart } = node;
    const mapped = toWorkspaceMindmap(withoutStart);
    expect(mapped.start_seconds).toBeNull();
    expect(findChapterForNode([{ start_seconds: 0, end_seconds: 500 }], mapped)).toBeNull();
    render(<MindmapNodeDetails node={mapped} onOpenSource={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "查看对应原文" })).not.toBeInTheDocument();
  });

  it.each([
    {}, { start_seconds: 0, end_seconds: 0 }, { start_seconds: 45, end_seconds: 22 },
    { start_seconds: -1, end_seconds: 2 }, { start_seconds: NaN, end_seconds: 4 },
    { start_seconds: 2, end_seconds: Infinity },
  ])("does not turn an unknown or invalid source range into a zero-second jump: %j", (range) => {
    const { start_seconds, end_seconds, ...untimed } = node;
    render(<MindmapNodeDetails node={{ ...untimed, ...range }} onOpenSource={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "查看对应原文" })).not.toBeInTheDocument();
    expect(screen.getByText("这个知识点没有可用的原文时间定位。")).toBeVisible();
  });

  it("does not use a series map timestamp as if it belonged to the current video", () => {
    render(<MindmapNodeDetails node={node} onOpenSource={vi.fn()} sourceNavigation={false} />);
    expect(screen.getByText(node.summary)).toBeVisible();
    expect(screen.queryByRole("button", { name: "查看对应原文" })).not.toBeInTheDocument();
    expect(screen.queryByText("06:54 – 07:18")).not.toBeInTheDocument();
    expect(screen.getByText("系列知识点跨越多个课节，请进入对应课节查看原文。")).toBeVisible();
  });

  it("replaces the previous explanation when the course or node changes", () => {
    const { rerender } = render(<MindmapNodeDetails node={node} onOpenSource={vi.fn()} />);
    rerender(<MindmapNodeDetails node={{ id: "new", title: "新课程", summary: "另一节课的原理" }} onOpenSource={vi.fn()} />);
    expect(screen.queryByText(node.summary)).not.toBeInTheDocument();
    expect(screen.getByRole("region", { name: "新课程" })).toHaveTextContent("另一节课的原理");
  });
});
