import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkspaceToolbar } from "@workspace/workspace/ui/WorkspaceToolbar";

afterEach(cleanup);

describe("learning menu guidance", () => {
  it("explains each learning tool without changing its accessible name or invoking it on open", async () => {
    const callbacks = { onOpenReviews: vi.fn(), onOpenReadingMarks: vi.fn(), onOpenPracticeIssues: vi.fn(), onOpenTasks: vi.fn() };
    render(<WorkspaceToolbar {...callbacks} />);
    fireEvent.click(screen.getByRole("button", { name: "更多应用操作" }));
    const menu = await screen.findByRole("menu", { name: "更多应用操作" });
    for (const [name, description] of [
      ["复习安排", "回顾薄弱点，安排下次练习"],
      ["摘录与书签", "保存重点，随时回到原文"],
      ["练习疑问", "记录题目或反馈疑问，回看依据"],
      ["下载与生成任务", "查看进度、失败原因和完成结果"],
    ]) {
      expect(within(menu).getByRole("menuitem", { name, exact: true })).toHaveAccessibleDescription(description);
      expect(within(menu).getByText(description)).toBeVisible();
    }
    Object.values(callbacks).forEach(callback => expect(callback).not.toHaveBeenCalled());
    fireEvent.click(within(menu).getByRole("menuitem", { name: "练习疑问", exact: true }));
    expect(callbacks.onOpenPracticeIssues).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
  });

  it("keeps arrow navigation and escape focus return working with descriptive entries", async () => {
    render(<WorkspaceToolbar onOpenReviews={vi.fn()} onOpenReadingMarks={vi.fn()} onOpenPracticeIssues={vi.fn()} onOpenTasks={vi.fn()} />);
    const trigger = screen.getByRole("button", { name: "更多应用操作" });
    fireEvent.keyDown(trigger, { key: "ArrowDown" });
    const first = await screen.findByRole("menuitem", { name: "复习安排", exact: true });
    await waitFor(() => expect(first).toHaveFocus());
    fireEvent.keyDown(first, { key: "ArrowDown" });
    expect(screen.getByRole("menuitem", { name: "摘录与书签", exact: true })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "End" });
    expect(screen.getByRole("menuitem", { name: "下载与生成任务", exact: true })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole("menu"), { key: "Escape" });
    expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it.each([
    ["复习安排", "onOpenReviews"], ["摘录与书签", "onOpenReadingMarks"], ["练习疑问", "onOpenPracticeIssues"],
    ["下载与生成任务", "onOpenTasks"], ["设置", "onToggleSettingsPanel"], ["用量统计", "onOpenUsagePage"],
  ])("gives %s a persistent return-focus target before opening its dialog", async (label, property) => {
    const callback = vi.fn(() => expect(screen.getByRole("button", { name: "更多应用操作" })).toHaveFocus());
    render(<WorkspaceToolbar {...{ [property]: callback }} />);
    fireEvent.click(screen.getByRole("button", { name: "更多应用操作" }));
    const item = await screen.findByRole("menuitem", { name: label, exact: true });
    item.focus();
    fireEvent.click(item);
    expect(callback).toHaveBeenCalledTimes(1);
  });
});
