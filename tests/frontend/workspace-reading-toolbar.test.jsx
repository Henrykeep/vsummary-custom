import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceReadingToolbar } from "@workspace/workspace/ui/shared/WorkspaceReadingToolbar";

afterEach(cleanup);

function setup(overrides = {}) {
  const props = { learning: { enabled: true, ready: true, progress: { completed: false, last_studied_at: "2026-11-23T00:00:00Z" }, save: vi.fn(), setCompleted: vi.fn(), retry: vi.fn() },
    selectionState: {}, onOpenGuide: vi.fn(), onOpenMarks: vi.fn(), onOpenPreferences: vi.fn(), ...overrides };
  const mounted = render(<WorkspaceReadingToolbar {...props} />);
  return { props, ...mounted };
}

describe("compact reading controls", () => {
  it("shares one row with learning status instead of repeating the explanation", () => {
    const { props } = setup();
    const row = screen.getByRole("status").closest(".workspace-learning-progress-row");
    expect(within(row).getByRole("group", { name: "阅读操作" })).toBeVisible();
    expect(within(row).getByRole("button", { name: "标记已学完" })).toBeVisible();
    expect(screen.getByText(/资料生成或视频播完不会自动标记/)).toHaveClass("sr-only");
    expect(screen.queryByText("想留住重点？选中文字，再点「保存摘录」。")).not.toBeInTheDocument();
    expect(props.learning.save).not.toHaveBeenCalled();
  });

  it("keeps all reading actions independently reachable", () => {
    const { props } = setup();
    fireEvent.click(screen.getByRole("button", { name: "摘录与书签" }));
    fireEvent.click(screen.getByRole("button", { name: "阅读设置" }));
    fireEvent.click(screen.getByRole("button", { name: "第一次摘录？带我保存一次" }));
    expect(props.onOpenMarks).toHaveBeenCalledTimes(1);
    expect(props.onOpenPreferences).toHaveBeenCalledTimes(1);
    expect(props.onOpenGuide).toHaveBeenCalledTimes(1);
    expect(props.learning.save).not.toHaveBeenCalled();
  });

  it("shows guide state without auto-opening help or saving completion", () => {
    const { props, rerender } = setup();
    expect(screen.getByRole("button", { name: "第一次摘录？带我保存一次" })).toHaveAttribute("aria-expanded", "false");
    rerender(<WorkspaceReadingToolbar {...props} guideOpen />);
    expect(screen.getByRole("button", { name: "第一次摘录？带我保存一次" })).toHaveAttribute("aria-expanded", "true");
    expect(props.onOpenGuide).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "标记已学完" }));
    expect(props.learning.setCompleted).toHaveBeenCalledExactlyOnceWith(true);
    expect(props.learning.save).toHaveBeenCalledTimes(1);
  });

  it("retains pending, storage errors and retry rather than hiding them with help", () => {
    const learning = { enabled: true, ready: true, pending: true, error: "连接断开，请重试", storageError: "本机暂存失败", retry: vi.fn() };
    setup({ learning });
    expect(screen.getByRole("status")).toHaveTextContent("有待同步的学习记录");
    expect(screen.getAllByRole("alert")).toHaveLength(2);
    fireEvent.click(screen.getByRole("button", { name: "重试同步" }));
    expect(learning.retry).toHaveBeenCalledTimes(1);
  });

  it("works in split panels without duplicating lesson progress", () => {
    setup({ learning: null, onOpenMarks: null });
    expect(screen.getByRole("region", { name: "阅读工具" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "标记已学完" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "摘录与书签" })).not.toBeInTheDocument();
    expect(screen.getByRole("button", { name: "阅读设置" })).toBeVisible();
  });

  it("does not lose selection errors or prepared-question feedback", () => {
    const { props, rerender } = setup({ selectionState: { error: "选段出处发生变化" } });
    expect(screen.getByRole("alert")).toHaveTextContent("选段出处发生变化");
    rerender(<WorkspaceReadingToolbar {...props} selectionState={{ noticeKind: "question", notice: "问题已放入草稿，没有发送" }} />);
    expect(screen.getByText("问题已放入草稿，没有发送")).toHaveAttribute("role", "status");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });
});
