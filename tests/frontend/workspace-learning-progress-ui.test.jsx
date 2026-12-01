import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WorkspaceLearningProgress } from "@workspace/workspace/ui/shared/WorkspaceLearningProgress";
import { WorkspaceResumeLearning } from "@workspace/workspace/ui/shared/WorkspaceResumeLearning";

beforeEach(() => {
  vi.spyOn(HTMLElement.prototype, "offsetParent", "get").mockImplementation(function () {
    return this.hidden || this.closest("[hidden]") ? null : this.parentElement;
  });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); });
const progress = { series_id: "series", video_id: "video", series_title: "机器人课程", video_title: "DDS", completed: false,
  last_tool: "preview", position_seconds: 390, last_studied_at: "2026-11-22T02:00:00Z" };
const learningState = (changes = {}) => ({ enabled: true, ready: true, loading: false, saving: false, progress,
  setCompleted: vi.fn(), save: vi.fn(), retry: vi.fn(), resolveConflict: vi.fn().mockResolvedValue(true), ...changes });

describe("learning completion is a user decision", () => {
  it("does not save on rendering and only marks completion after an explicit click", () => {
    const learning = learningState();
    const mounted = render(<WorkspaceLearningProgress learning={learning} />);
    expect(screen.getByRole("button", { name: "标记已学完" })).toHaveAccessibleDescription("学完由你确认；资料生成或视频播完不会自动标记。");
    expect(screen.getByText(/资料生成或视频播完不会自动标记/)).toHaveClass("sr-only");
    expect(learning.save).not.toHaveBeenCalled();
    expect(learning.setCompleted).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "标记已学完" }));
    expect(learning.setCompleted).toHaveBeenCalledExactlyOnceWith(true);
    expect(learning.save).toHaveBeenCalledTimes(1);
    mounted.rerender(<WorkspaceLearningProgress learning={{ ...learning, progress: { ...progress, completed: true } }} />);
    expect(screen.getByRole("button", { name: "已标记学完", pressed: true })).toBeVisible();
  });

  it("shows pending and storage warnings without silently discarding local activity", () => {
    const learning = learningState({ pending: true, error: "服务离线，稍后同步", storageError: "无法保存本机队列，请保持此页打开" });
    render(<WorkspaceLearningProgress learning={learning} />);
    expect(screen.getByRole("status")).toHaveTextContent("有待同步");
    expect(screen.getAllByRole("alert")).toHaveLength(2);
    expect(learning.retry).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "重试同步" }));
    expect(learning.retry).toHaveBeenCalledTimes(1);
  });

  it("keeps the inline workspace status compact without losing its full accessible state", () => {
    const learning = learningState();
    const { container } = render(<WorkspaceLearningProgress learning={learning} variant="inline" />);
    const status = screen.getByRole("status");
    expect(status).toHaveTextContent("学习位置已保存");
    expect(status).toHaveAttribute("title", "学习位置已保存");
    expect(container.querySelector(".workspace-learning-progress")).toHaveClass("workspace-learning-progress--inline");
    expect(screen.getByRole("button", { name: "标记已学完" })).toHaveTextContent("学完");
    expect(learning.save).not.toHaveBeenCalled();
  });

  it("compares server and pending records and requires confirmation before keeping mine", async () => {
    const learning = learningState({ error: "另一窗口更新了同一位置", pending: true,
      conflict: { code: "learning_progress_conflict", current: { progress: { ...progress, position_seconds: 42 } } } });
    render(<WorkspaceLearningProgress learning={learning} />);
    expect(screen.getByText(/服务器记录：/).closest("p")).toHaveTextContent("00:42");
    expect(screen.getByText(/我的待保存记录：/).closest("p")).toHaveTextContent("06:30");
    fireEvent.click(screen.getByRole("button", { name: "保留我的记录" }));
    await waitFor(() => expect(screen.getByRole("dialog", { name: "保留我的学习记录？" })).toBeVisible());
    expect(learning.resolveConflict).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(learning.resolveConflict).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.queryByRole("dialog")).not.toBeInTheDocument());
    fireEvent.click(screen.getByRole("button", { name: "保留我的记录" }));
    fireEvent.click(screen.getByRole("button", { name: "确认保留我的记录" }));
    await waitFor(() => expect(learning.resolveConflict).toHaveBeenCalledExactlyOnceWith("mine"));
  });

  it("disallows forcing a stale reading pointer while offering read-only server adoption", async () => {
    const learning = learningState({ error: "正文改版", conflict: { code: "learning_content_changed", current: { progress } } });
    render(<WorkspaceLearningProgress learning={learning} />);
    expect(screen.getByRole("button", { name: "保留我的记录" })).toBeDisabled();
    fireEvent.click(screen.getByRole("button", { name: "采用服务器记录" }));
    await waitFor(() => expect(learning.resolveConflict).toHaveBeenCalledExactlyOnceWith("server"));
    expect(learning.save).not.toHaveBeenCalled();
  });

  it("closes inline comparison with Escape without resolving it and restores trigger focus", async () => {
    const learning = learningState({ error: "另一窗口更新了同一位置", pending: true,
      conflict: { code: "learning_progress_conflict", current: { progress: { ...progress, position_seconds: 42 } } } });
    render(<WorkspaceLearningProgress learning={learning} variant="inline" />);
    const trigger = screen.getByRole("button", { name: "比较并处理" });
    trigger.focus();
    fireEvent.click(trigger);
    const dialog = await screen.findByRole("dialog", { name: "比较学习位置" });
    await waitFor(() => expect(dialog).toBeVisible());
    expect(within(dialog).getByRole("button", { name: "采用服务器记录" })).toBeVisible();
    fireEvent.keyDown(dialog, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "比较学习位置" })).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();
    expect(trigger).toHaveAttribute("aria-expanded", "false");
    expect(screen.getByText("学习位置需要确认")).toBeVisible();
    expect(learning.resolveConflict).not.toHaveBeenCalled();
  });

  it("keeps comparison open when cancelling its nested keep-mine confirmation", async () => {
    const learning = learningState({ error: "另一窗口更新了同一位置", pending: true,
      conflict: { code: "learning_progress_conflict", current: { progress: { ...progress, position_seconds: 42 } } } });
    render(<WorkspaceLearningProgress learning={learning} variant="inline" />);
    fireEvent.click(screen.getByRole("button", { name: "比较并处理" }));
    const comparison = await screen.findByRole("dialog", { name: "比较学习位置" });
    const keep = within(comparison).getByRole("button", { name: "保留我的记录" });
    keep.focus();
    fireEvent.click(keep);
    const confirmation = await screen.findByRole("dialog", { name: "保留我的学习记录？" });
    fireEvent.keyDown(confirmation, { key: "Escape" });
    await waitFor(() => expect(screen.queryByRole("dialog", { name: "保留我的学习记录？" })).not.toBeInTheDocument());
    expect(comparison).toBeVisible();
    expect(keep).toHaveFocus();
    expect(learning.resolveConflict).not.toHaveBeenCalled();
  });

  it("does not navigate the bookshelf automatically and uses one explicit resume action", () => {
    const onResume = vi.fn();
    render(<WorkspaceResumeLearning resume={progress} onResume={onResume} />);
    expect(screen.getByText(/上次看到 06:30/)).toBeVisible();
    expect(onResume).not.toHaveBeenCalled();
    expect(screen.getAllByRole("button", { name: "继续学习" })).toHaveLength(1);
    fireEvent.click(screen.getByRole("button", { name: "继续学习" }));
    expect(onResume).toHaveBeenCalledExactlyOnceWith(progress);
  });
});
